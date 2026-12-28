'use strict';
/* SnowFX 5.2 R4.1 · P1-01：GLSL 真实编译结果的 PASS／FAIL／SKIP 语义（三份 GLSL 真编译守卫共用的判定）。
 *
 * 历史缺陷（2026-12-28 审查复现）：三份守卫各自写的是
 *   if (!Object.values(out.results).some((r) => r && r.ok === true)) return t.skip('没有可用的 WebGL 上下文');
 * 两套着色器全都编译失败时同样没有 ok === true——真失败被记成 SKIP：
 *   { es300: { ok: false, error: 'simulated compile failure' }, es100: { ok: false, error: 'simulated compile failure' } } → 三份全 SKIP。
 * 现在判定只有一份（helpers/webgl-validation-result.cjs），三份守卫都调它；这里直接调那份生产测试助手把矩阵钉死。
 *
 * 三层验证：
 *   ① 纯判定矩阵（不依赖浏览器）：全过／部分覆盖／任一失败／全缺上下文／缺结果／空对象／null／undefined／状态冲突／类型错误；
 *   ② assertWebGLValidationResults：失败抛断言错误并保留错误原文、全缺上下文才 t.skip、部分覆盖写诊断；
 *   ③ 真 GPU 故障注入（没有 Chrome 时显式跳过）：在真实 WebGL2／WebGL1 里给生产预编译函数（41 的 raxSnowValidateSnowGlsl、
 *      26 的 raxSnowWaveValidateGlsl）套一层 gl 代理，把交给驱动的着色器源码改坏——非法语法、缺声明、顶点输出改名（接口不匹配）、
 *      重复 #version（版本冲突）——驱动真编译／真链接失败，判定必须 FAIL；同一页面里未改坏的生产着色器作对照必须 PASS。
 *      故意损坏的源码只存在于这条用例里，不进生产主题包。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');
const { evalInChrome, skipReason, browserNote } = require('./helpers/headless-chrome-eval.cjs');
const { classifyWebGLValidation, assertWebGLValidationResults } = require('./helpers/webgl-validation-result.cjs');

const BOTH = ['es300', 'es100'];
const page = (results, contexts) => ({ contexts: contexts === undefined ? { webgl2: true, webgl: true } : contexts, results });
const noCtx = (webgl2, webgl) => ({ webgl2: webgl2, webgl: webgl });
const PASS = { ok: true }, FAIL = { ok: false, error: 'simulated compile failure' };
const MISS300 = { skipped: 'no webgl2 context in this headless Chrome' }, MISS100 = { skipped: 'no webgl1 context in this headless Chrome' };

/* ① 严格结果矩阵（goal §5.2 逐行）。 */
const MATRIX = [
  ['ES300 PASS + ES100 PASS → PASS', page({ es300: PASS, es100: PASS }), 'pass', ['es300', 'es100'], []],
  ['ES300 PASS + ES100 明确无上下文 → PASS，记录部分覆盖', page({ es300: PASS, es100: MISS100 }, noCtx(true, false)), 'pass', ['es300'], ['es100']],
  ['ES300 明确无上下文 + ES100 PASS → PASS，记录部分覆盖', page({ es300: MISS300, es100: PASS }, noCtx(false, true)), 'pass', ['es100'], ['es300']],
  ['ES300 FAIL + ES100 PASS → FAIL', page({ es300: FAIL, es100: PASS }), 'fail', [], []],
  ['ES300 PASS + ES100 FAIL → FAIL', page({ es300: PASS, es100: FAIL }), 'fail', [], []],
  ['ES300 FAIL + ES100 FAIL → FAIL（历史缺陷：旧逻辑在这一格 SKIP）', page({ es300: FAIL, es100: FAIL }), 'fail', [], []],
  ['ES300 FAIL + ES100 明确无上下文 → FAIL', page({ es300: FAIL, es100: MISS100 }, noCtx(true, false)), 'fail', [], []],
  ['ES300 明确无上下文 + ES100 FAIL → FAIL', page({ es300: MISS300, es100: FAIL }, noCtx(false, true)), 'fail', [], []],
  ['ES300 和 ES100 均明确无上下文 → SKIP', page({ es300: MISS300, es100: MISS100 }, noCtx(false, false)), 'skip', [], ['es300', 'es100']],
  ['仅缺少部分预期结果（es100 没返回）→ FAIL', page({ es300: PASS }), 'fail', [], []],
  ['空对象 → FAIL', page({}), 'fail', [], []],
  ['null → FAIL', null, 'fail', [], []],
  ['undefined → FAIL', undefined, 'fail', [], []],
  ['数组 → FAIL', [PASS, PASS], 'fail', [], []],
  ['out.results 是数组 → FAIL', { results: [PASS, PASS] }, 'fail', [], []],
  ['out.results 缺失 → FAIL', {}, 'fail', [], []],
  ['{ ok: false } 且缺另一变体 → FAIL', page({ es300: { ok: false } }), 'fail', [], []],
  ['{ ok: true, skipped: true } → FAIL，状态冲突', page({ es300: { ok: true, skipped: true }, es100: PASS }), 'fail', [], []],
  ['{ ok: true, error: "…" } → FAIL，状态冲突', page({ es300: { ok: true, error: 'late error' }, es100: PASS }), 'fail', [], []],
  ['{ ok: "true" } → FAIL，类型错误', page({ es300: { ok: 'true' }, es100: PASS }), 'fail', [], []],
  ['{ ok: 1 } → FAIL，类型错误', page({ es300: { ok: 1 }, es100: PASS }), 'fail', [], []],
  ['{ ok: null } → FAIL，类型错误', page({ es300: { ok: null }, es100: PASS }), 'fail', [], []],
  ['{ ok: false, skipped: "…" } → FAIL（明确失败优先于环境缺失）', page({ es300: { ok: false, skipped: 'x' }, es100: PASS }), 'fail', [], []],
  ['既没有 ok 也没有 skipped → FAIL', page({ es300: {}, es100: PASS }), 'fail', [], []],
  ['变体结果是 null → FAIL', page({ es300: null, es100: PASS }), 'fail', [], []],
  ['变体结果是数组 → FAIL', page({ es300: [PASS], es100: PASS }), 'fail', [], []],
  ['skipped 是数字 → FAIL（不是明确的环境缺失标记）', page({ es300: { skipped: 1 }, es100: PASS }), 'fail', [], []],
  ['声称没有 webgl2 上下文，但上下文事实是 true → FAIL', page({ es300: MISS300, es100: PASS }, noCtx(true, true)), 'fail', [], []],
  ['变体声称 skipped 但页面没报 out.contexts → FAIL（分不清「没上下文」与「失败被吞成跳过」）', { results: { es300: MISS300, es100: MISS100 } }, 'fail', [], []],
  ['变体 skipped ＋ 页面如实报没有上下文 → 环境缺失', page({ es300: MISS300, es100: MISS100 }, noCtx(false, false)), 'skip', [], ['es300', 'es100']],
  ['旧式顶层 skipped（页面里一套上下文都没有）→ 全部环境缺失 → SKIP', { results: { skipped: 'no webgl contexts in this headless Chrome' } }, 'skip', [], ['es300', 'es100']],
  ['旧式顶层 skipped 与上下文事实矛盾（webgl2 其实有）→ FAIL', { contexts: noCtx(true, false), results: { skipped: 'no webgl contexts' } }, 'fail', [], []],
  ['顶层 skipped 只给缺结果的变体补环境缺失，不盖掉已有条目', { results: { skipped: 'no webgl contexts', es300: PASS } }, 'pass', ['es300'], ['es100']],
  ['顶层 skipped + 一个真失败 → FAIL', { results: { skipped: 'no webgl contexts', es300: FAIL } }, 'fail', [], []],
  ['链接失败 → FAIL，原文保留', page({ es300: { ok: false, error: 'link: varying v_uv …' }, es100: PASS }), 'fail', [], []],
  ['上下文事实不是布尔 → FAIL', page({ es300: PASS, es100: PASS }, { webgl2: 1, webgl: 1 }), 'fail', [], []],
  ['预期之外的结果键不参与判定（PASS＋诊断）', page({ es300: PASS, es100: PASS, es30: FAIL }), 'pass', ['es300', 'es100'], []],
];
for (const [title, out, status, executed, envMissing] of MATRIX) {
  test('矩阵：' + title, () => {
    const v = classifyWebGLValidation(out, BOTH);
    assert.equal(v.status, status, 'status：' + JSON.stringify(v));
    if (status === 'fail') { assert.ok(v.failures.length > 0 && v.reason.indexOf('GLSL 真实验证失败——') === 0, '失败原因：' + v.reason); return; }
    assert.deepEqual(v.executed, executed, '实际通过的变体');
    assert.equal(v.envMissing.length, envMissing.length, '环境缺失的变体数：' + v.envMissing.join('、'));
    for (const name of envMissing) assert.ok(v.envMissing.some((e) => e.startsWith(name + '（')), '环境缺失应记为 ' + name + '：' + v.envMissing.join('、'));
  });
}
test('矩阵补充：全失败的原因里保留错误原文与变体名；全部环境缺失的原因点名变体；预期变体为空是判定错误', () => {
  const v = classifyWebGLValidation(page({ es300: FAIL, es100: { ok: false, error: 'link: mismatch' } }), BOTH);
  assert.equal(v.status, 'fail');
  assert.match(v.reason, /es300：simulated compile failure/);
  assert.match(v.reason, /es100：link: mismatch/);
  const s = classifyWebGLValidation(page({ es300: MISS300, es100: MISS100 }, noCtx(false, false)), BOTH);
  assert.equal(s.status, 'skip');
  assert.match(s.reason, /没有可用的 WebGL 上下文/);
  assert.match(s.reason, /es300/);
  assert.equal(classifyWebGLValidation(page({ es300: PASS }), []).status, 'fail');
  assert.equal(classifyWebGLValidation(null, ['with46:es300']).status, 'fail', 'out 为 null');
  assert.equal(classifyWebGLValidation({ contexts: noCtx(true, true), results: { 'with46:es300': PASS, 'fallback:es300': PASS, 'with46:es100': PASS, 'fallback:es100': PASS } },
    ['with46:es300', 'with46:es100', 'fallback:es300', 'fallback:es100']).status, 'pass', '四变体全过');
  assert.equal(classifyWebGLValidation({ contexts: noCtx(true, true), results: { 'with46:es300': PASS, 'with46:es100': PASS, 'fallback:es300': { ok: false, error: 'compile: x' }, 'fallback:es100': PASS } },
    ['with46:es300', 'with46:es100', 'fallback:es300', 'fallback:es100']).status, 'fail', '四变体里一个失败');
});

/* ② 用例入口的行为。 */
function fakeT() {
  const calls = { skip: [], diagnostic: [] };
  return { calls, skip(msg) { calls.skip.push(String(msg)); }, diagnostic(msg) { calls.diagnostic.push(String(msg)); } };
}
test('assertWebGLValidationResults：任一变体失败 → 抛断言错误，信息里保留变体名与错误原文，绝不 t.skip', () => {
  const t = fakeT();
  for (const out of [page({ es300: FAIL, es100: FAIL }), page({ es300: FAIL, es100: PASS }), page({ es300: PASS, es100: { ok: false, error: 'compile: ERROR: 0:12: \'zu\' : syntax error' } }), page({}), null, undefined]) {
    assert.throws(() => assertWebGLValidationResults(t, out, BOTH, { label: '雪堆 GLSL', renderer: 'ANGLE Metal' }), (e) => e.code === 'ERR_ASSERTION' && /雪堆 GLSL/.test(e.message) && /ANGLE Metal/.test(e.message), 'out=' + JSON.stringify(out));
  }
  assert.deepEqual(t.calls.skip, [], '失败路径一次都不能调 t.skip');
  assert.throws(() => assertWebGLValidationResults(t, page({ es300: PASS, es100: { ok: false, error: 'compile: undeclared zu_fault' } }), BOTH), /compile: undeclared zu_fault/, '错误原文进断言信息');
});
test('assertWebGLValidationResults：两套上下文都建不出来 → t.skip 一次（原因点名变体）；部分覆盖 → PASS 并写「部分覆盖」诊断', () => {
  const t = fakeT();
  const skipped = assertWebGLValidationResults(t, page({ es300: MISS300, es100: MISS100 }, noCtx(false, false)), BOTH, { browser: browserNote });
  assert.equal(t.calls.skip.length, 1);
  assert.match(t.calls.skip[0], /没有可用的 WebGL 上下文/);
  const t2 = fakeT();
  const v = assertWebGLValidationResults(t2, page({ es300: PASS, es100: MISS100 }, noCtx(true, false)), BOTH, { browser: 'X（1）' });
  assert.equal(v.status, 'pass');
  assert.equal(t2.calls.skip.length, 0, '有一个变体验过就不是跳过');
  assert.ok(t2.calls.diagnostic.some((d) => /部分覆盖/.test(d) && /es100/.test(d)), '诊断：' + t2.calls.diagnostic.join(' | '));
  assert.ok(t2.calls.diagnostic.some((d) => /浏览器：X（1）/.test(d)), '浏览器身份进诊断');
});
test('三份 GLSL 真编译守卫都走共享判定，不再各写一份「没有 ok 就跳过」', () => {
  const fs = require('node:fs'), path = require('node:path');
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  for (const rel of ['theme-snowfx-52-glsl-compile.test.cjs', 'theme-snowfx-52r2-material-glsl.test.cjs', 'theme-snowfx-52r2-wave-glsl.test.cjs']) {
    const code = strip(fs.readFileSync(path.join(__dirname, rel), 'utf8'));
    assert.match(code, /require\(["']\.\/helpers\/webgl-validation-result\.cjs["']\)/, rel + ' 引入共享判定');
    assert.match(code, /return assertWebGLValidationResults\(t, out, VARIANTS,/, rel + ' 判定交给共享函数');
    assert.match(code, /contexts: \{ webgl2: false, webgl: false \}/, rel + ' 页面如实报上下文事实');
    assert.match(code, /out\.contexts\.webgl2 = !!gl2;\s*out\.contexts\.webgl = !!gl1;/, rel + ' 上下文事实在拿到上下文后如实回写（否则恒为「没有」，与变体级 skipped 自洽成全跳过）');
    assert.doesNotMatch(code, /\.ok\s*(?:===?|!==)\s*(?:true|false)/, rel + ' 不再按「有没有成功结果」推断 WebGL 在不在');
    assert.doesNotMatch(code, /t\s*\??\.\s*\[?["']?skip\b/, rel + ' 跳过只由共享判定在全部变体都缺上下文时给出');
  }
});

/* ③ 真 GPU 故障注入。fn 是页面里执行的改坏规则（源码串）：(isVertex, 源码) → 改坏后的源码；返回 null＝这条规则不落在这一级着色器上。
 * stage＝这条故障应该卡在哪个阶段（错误原文的前缀），钉住「真走到了编译／链接」。 */
const FAULTS = {
  syntax: { what: '非法 GLSL 语法', stage: 'compile', fn: '(isVertex, src) => src + "\\nfloat zu_fault = ;\\n"' },
  undeclared: { what: '缺少必要声明', stage: 'compile', fn: '(isVertex, src) => src + "\\nzu_fault_var = 1.0;\\n"' },
  interface: { what: '顶点输出整体改名（顶点与片元接口不匹配）', stage: 'link', fn: '(isVertex, src) => {\n' +
    '        if (!isVertex) return null;\n' +
    '        const m = /^[ \\t]*(out|varying)[ \\t]+\\w+[ \\t]+(\\w+)[ \\t]*;/m.exec(src);\n' +
    '        return m ? src.replace(new RegExp("\\\\b" + m[2] + "\\\\b", "g"), "zu_fault_" + m[2]) : null;\n' +
    '      }' },
  version: { what: '重复 #version（GLSL 版本指令冲突）', stage: 'compile', fn: '(isVertex, src) => /^#version 300 es/.test(src)\n' +
    '        ? src.replace("#version 300 es", "#version 300 es\\n#version 300 es") : "#version 100\\n#version 100\\n" + src' },
};
const FAULT_TABLE = '{ ' + Object.entries(FAULTS).map(([kind, f]) => kind + ': ' + f.fn).join(', ') + ' }';
test('真 GPU 故障注入：生产预编译函数在真实 WebGL2／WebGL1 里编译被改坏的着色器 → 真失败 → 判定 FAIL；同页未改坏的生产着色器 PASS',
  { skip: skipReason }, async (t) => {
    const source = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh') + pack.fragmentSource('25-snow-density') + pack.fragmentSource('26-wave-mesh');
    const expression = `(() => {
      ${source}
      const FAULTS = ${JSON.stringify(Object.keys(FAULTS))};
      const out = { contexts: { webgl2: false, webgl: false }, control: {}, faults: {}, renderer: '' };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      out.contexts.webgl2 = !!gl2; out.contexts.webgl = !!gl1;
      const gl = gl2 || gl1;
      if (gl) { const ext = gl.getExtension('WEBGL_debug_renderer_info'); out.renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)); }
      const rules = ${FAULT_TABLE};
      const corrupt = (kind, isVertex, src) => rules[kind](isVertex, src);
      for (const kind of FAULTS) out.faults[kind] = { injected: {}, results: {} };
      const sets = [['snow', raxSnowValidateSnowGlsl], ['wave', raxSnowWaveValidateGlsl]];
      const targets = [['es300', gl2, true], ['es100', gl1, false]];
      const faultGl = (base, kind, label) => new Proxy(base, { get(target, key) {
        if (key === 'shaderSource') return (shader, text) => {
          const isVertex = target.getShaderParameter(shader, target.SHADER_TYPE) === target.VERTEX_SHADER;
          const bad = corrupt(kind, isVertex, String(text));
          out.faults[kind].injected[label + (isVertex ? ':vertex' : ':fragment')] = bad !== null;
          target.shaderSource(shader, bad === null ? String(text) : bad);
        };
        const v = target[key];
        return typeof v === 'function' ? v.bind(target) : v;
      } });
      for (const [name, validate] of sets) for (const [variant, ctx, es300] of targets) {
        const label = name + ':' + variant;
        if (!ctx) { out.control[label] = { skipped: 'no ' + (es300 ? 'webgl2' : 'webgl1') + ' context in this headless Chrome' }; continue; }
        out.control[label] = validate(ctx, es300);
        for (const kind of FAULTS) out.faults[kind].results[label] = validate(faultGl(ctx, kind, label), es300);
      }
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 60000 });
    const info = { label: '故障注入对照', renderer: out && out.renderer, browser: browserNote };
    const variants = ['snow:es300', 'snow:es100', 'wave:es300', 'wave:es100'];
    /* 对照：同一页面、未改坏的生产着色器必须过——否则这一页的失败说明不了故障注入。 */
    const control = assertWebGLValidationResults(t, { contexts: out.contexts, results: out.control }, variants, info);
    assert.ok(control.executed.length > 0, '至少有一套上下文真跑过');
    for (const [kind, fault] of Object.entries(FAULTS)) {
      const run = out.faults[kind];
      const verdict = classifyWebGLValidation({ contexts: out.contexts, results: run.results }, variants);
      assert.equal(verdict.status, 'fail', kind + '（' + fault.what + '）必须判 FAIL：' + JSON.stringify(verdict));
      const touched = [];
      for (const name of control.executed) {
        const entry = run.results[name];
        assert.equal(entry && entry.ok, false, kind + ' 在 ' + name + ' 上应真失败：' + JSON.stringify(entry));
        assert.equal(String(entry.error || '').slice(0, fault.stage.length + 2), fault.stage + ': ', kind + ' 在 ' + name + ' 上卡在 ' + fault.stage + ' 阶段（真编译／真链接失败，不是别处报错）：' + JSON.stringify(entry));
        touched.push(name + ' → ' + String(entry.error).slice(0, 90).replace(/\s+/g, ' '));
      }
      const missingInjection = Object.keys(run.injected).filter((k) => run.injected[k] === false && !(kind === 'interface' && /:fragment$/.test(k)));
      assert.deepEqual(missingInjection, [], kind + ' 的改坏没有落到这些着色器上（改写规则没匹配到）：' + missingInjection.join('、'));
      assert.throws(() => assertWebGLValidationResults(null, { contexts: out.contexts, results: run.results }, variants, info), /GLSL 真实验证失败/, kind + ' 走用例入口同样抛断言错误');
      for (const line of touched) t.diagnostic(kind + '（' + fault.what + '）' + line);
    }
  });
