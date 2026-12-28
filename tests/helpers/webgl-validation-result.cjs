'use strict';
/* SnowFX 5.2 R4.1（P1-01）· WebGL 真实验证结果的判定——三份 GLSL 真编译守卫共用的那一个口径。
 *
 * 页面里的预编译函数（41 的 raxSnowValidateSnowGlsl、26 的 raxSnowWaveValidateGlsl）返回 { ok: true } 或 { ok: false, error }，
 * 测试页面把各变体（es300／es100…）的结果收进 out.results 交回 Node。R4 时三份用例各写了一份「没有任何一个 ok === true 就
 * t.skip（没有可用的 WebGL 上下文）」——两套着色器全都编译失败时同样没有 ok === true，真失败被记成 SKIP（历史审查以
 * { es300: { ok: false, error: "simulated compile failure" }, es100: { ok: false, error: "simulated compile failure" } } 复现，三份全 SKIP）。
 *
 * 这里把判定收成一个纯函数 classifyWebGLValidation，顺序固定：
 *   ① 结构——页面返回、out.results 必须是对象，预期变体一个不少（空对象／数组／null／undefined 一律 FAIL）；
 *   ② 明确失败——ok === false 是真跑过的编译／链接失败，带原文 FAIL；
 *   ③ 缺失或异常返回——既没有 ok 也没有 skipped、ok 不是布尔值、ok === true 却同时带 skipped／error（状态冲突）→ FAIL；
 *   ④ 实际执行的变体——ok === true 记 PASS；
 *   ⑤ 明确缺失的环境能力——只有「这一套 WebGL 上下文建不出来」（页面写 { skipped: '…' }，且与页面报告的上下文事实
 *      out.contexts 一致）才把该变体记成环境缺失；
 *   ⑥ 有一个真失败就是 FAIL；全部变体都环境缺失才是 SKIP；其余 PASS（缺的变体以「部分覆盖」记明细）。
 * 不按「有没有成功结果」推断 WebGL 在不在，不按 error 字符串模糊匹配后跳过，浏览器没起来／CDP 超时／页面异常是
 * headless-chrome-eval 抛的执行失败（带错误码），根本到不了这里。 */

/* 变体名 → 它需要哪一套上下文（按名字里的 es300／es100 认；别的名字不与上下文事实交叉核对）。 */
function variantContext(name) {
  return /es300/i.test(name) ? 'webgl2' : /es100/i.test(name) ? 'webgl' : null;
}
function show(value) {
  const text = (() => { try { return JSON.stringify(value); } catch (e) { return String(value); } })();
  return text === undefined ? String(value) : text.length > 160 ? text.slice(0, 157) + '…' : text;
}
/* 单个变体的结果 → { state: 'pass' | 'fail' | 'env-missing', reason }。 */
function classifyVariant(entry, name, contexts) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { state: 'fail', reason: '结果不是对象：' + show(entry) };
  const hasOk = Object.prototype.hasOwnProperty.call(entry, 'ok') && entry.ok !== undefined;
  const skipMark = entry.skipped !== undefined ? entry.skipped : entry.skip;
  if (hasOk) {
    if (entry.ok !== true && entry.ok !== false) return { state: 'fail', reason: 'ok 不是布尔值：' + show(entry) };
    if (entry.ok === false) return { state: 'fail', reason: String(entry.error || entry.message || '（没有错误原文）') };
    if (skipMark) return { state: 'fail', reason: '状态冲突：ok === true 却带 skipped：' + show(entry) };
    if (entry.error) return { state: 'fail', reason: '状态冲突：ok === true 却带 error：' + show(entry) };
    return { state: 'pass', reason: '' };
  }
  const explicit = typeof skipMark === 'string' ? skipMark : skipMark === true ? 'skipped' : '';
  if (explicit) {
    const kind = variantContext(name);
    /* 变体级 skipped 必须有页面报的上下文事实对账：没有 out.contexts 时「没上下文」与「失败被吞成跳过」分不开 → FAIL。
     * （旧式顶层 results.skipped 是老页面的整轮标记，没有 contexts 可对，仍按环境缺失——R4.1 对抗审查 P2。） */
    if (!contexts) return { state: 'fail', reason: '声称没有' + (kind === null ? '' : ' ' + kind) + ' 上下文，页面却没有报 out.contexts：' + show(entry) };
    if (kind !== null && contexts[kind] !== false) {
      return { state: 'fail', reason: '声称没有 ' + kind + ' 上下文，页面报告的上下文事实却不是明确的 false：' + show(contexts[kind]) };
    }
    return { state: 'env-missing', reason: explicit };
  }
  return { state: 'fail', reason: '既没有 ok 也没有 skipped：' + show(entry) };
}

/* 纯判定。out＝页面返回的整个对象（读 out.results，可带 out.contexts＝{ webgl2, webgl } 上下文事实）；
 * expectedVariants＝必须逐个交代的变体名。返回 { status: 'pass' | 'fail' | 'skip', reason, failures, executed, envMissing, notes }。
 * results 顶层的 skipped 字段（旧式整轮标记：页面里一套上下文都没有）只给缺结果的变体补「环境缺失」，不盖掉任何已有条目。 */
function classifyWebGLValidation(out, expectedVariants) {
  const verdict = { status: 'fail', reason: '', failures: [], executed: [], envMissing: [], notes: [] };
  const fail = (reason) => { verdict.status = 'fail'; verdict.failures.push(reason); verdict.reason = 'GLSL 真实验证失败——' + verdict.failures.join('；'); return verdict; };
  if (!Array.isArray(expectedVariants) || expectedVariants.length === 0) return fail('没有给出预期变体');
  if (!out || typeof out !== 'object' || Array.isArray(out)) return fail('页面返回的不是对象：' + show(out));
  const results = out.results;
  if (!results || typeof results !== 'object' || Array.isArray(results)) return fail('out.results 不是对象：' + show(results));
  let contexts = null;
  if (out.contexts !== undefined) {
    if (!out.contexts || typeof out.contexts !== 'object' || Array.isArray(out.contexts)) return fail('out.contexts 不是对象：' + show(out.contexts));
    contexts = out.contexts;
  }
  const keys = Object.keys(results);
  const wholeSkip = typeof results.skipped === 'string' ? results.skipped : results.skipped === true ? 'skipped' : '';
  if (!wholeSkip && keys.length === 0) return fail('out.results 是空对象');
  const bogusContexts = contexts ? Object.keys(contexts).filter((k) => typeof contexts[k] !== 'boolean') : [];
  if (bogusContexts.length) return fail('out.contexts 的值不是布尔：' + bogusContexts.join('、'));
  for (const name of expectedVariants) {
    if (!Object.prototype.hasOwnProperty.call(results, name)) {
      if (wholeSkip) {
        const kind = variantContext(name);
        if (contexts && kind !== null && contexts[kind] !== false) { fail(name + '：顶层 skipped 说没有上下文，' + kind + ' 的事实却是 ' + show(contexts[kind])); continue; }
        verdict.envMissing.push(name + '（' + wholeSkip + '）');
      } else fail(name + '：缺这一变体的结果（页面只返回了 ' + (keys.length ? keys.join('、') : '空') + '）');
      continue;
    }
    const one = classifyVariant(results[name], name, contexts);
    if (one.state === 'fail') fail(name + '：' + one.reason);
    else if (one.state === 'env-missing') verdict.envMissing.push(name + '（' + one.reason + '）');
    else verdict.executed.push(name);
  }
  const unexpected = keys.filter((k) => k !== 'skipped' && !expectedVariants.includes(k));
  if (unexpected.length) verdict.notes.push('预期之外的结果键（未参与判定）：' + unexpected.join('、'));
  if (verdict.failures.length) return verdict;   /* reason 已随每一次 fail() 写好 */
  if (verdict.executed.length === 0) {
    verdict.status = 'skip';
    verdict.reason = '没有可用的 WebGL 上下文，' + expectedVariants.length + ' 个变体一个都没验到：' + verdict.envMissing.join('、');
    return verdict;
  }
  verdict.status = 'pass';
  if (verdict.envMissing.length) verdict.notes.push('部分覆盖：' + verdict.envMissing.join('、') + ' 没验到；验过的是 ' + verdict.executed.join('、'));
  return verdict;
}

/* 用例里的入口：FAIL 抛断言错误（node:test 记成失败）；SKIP 调 t.skip；PASS 返回判定（部分覆盖与浏览器身份写进 t.diagnostic）。
 * info＝{ label, renderer, browser }，只进报错原文与诊断行。t 可省（只要判定的纯测试）。 */
function assertWebGLValidationResults(t, out, expectedVariants, info) {
  const verdict = classifyWebGLValidation(out, expectedVariants);
  const meta = info || {};
  const head = (meta.label ? meta.label + '：' : '') + (meta.renderer ? '（renderer=' + meta.renderer + '）' : '');
  if (verdict.status === 'fail') {
    throw new (require('node:assert').AssertionError)({ message: head + verdict.reason + (meta.browser ? '［浏览器 ' + meta.browser + '］' : ''),
      actual: out, expected: expectedVariants.map((v) => v + ' → ok === true') });
  }
  if (t && typeof t.diagnostic === 'function') {
    if (meta.browser) t.diagnostic('浏览器：' + meta.browser);
    for (const note of verdict.notes) t.diagnostic(note);
  }
  if (verdict.status === 'skip' && t && typeof t.skip === 'function') return t.skip(head + verdict.reason);
  return verdict;
}

module.exports = { classifyWebGLValidation, assertWebGLValidationResults, classifyVariant, variantContext };
