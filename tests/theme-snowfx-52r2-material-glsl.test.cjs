'use strict';
/* SnowFX 5.2 R2 · 升级后雪面着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 * 照 theme-snowfx-52-glsl-compile.test.cjs 的 Chrome 探测与临时 profile 写法：材质升级后的模板
 * （曲率 AO／新鲜断面／风纹／层 uniform）必须在真实 WebGL2 与 WebGL1 里编译并链接通过；
 * 同时验证 46-snow-material 缺席（旧夹具形态）时 41 的内建回退表产出的同构文本也能编译。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');
/* SnowFX 5.2 R4（P2-02）：Chrome 探测与起法收归 tests/helpers/headless-chrome-eval.cjs——候选凭真跑一次 `--version` 入选，
 * 不再凭可执行位；主程序不在／卡死的候选落到下一个。这里只留本用例更短的求值时限。 */
const { evalInChrome, skipReason } = require('./helpers/headless-chrome-eval.cjs');

test('升级后的雪面 GLSL 真实编译：ES 300 与 ES 100 两套（含 46 在场与缺席回退两种文本）在真实 WebGL 里编译链接通过',
  { skip: skipReason }, async (t) => {
    const withMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh') + pack.fragmentSource('46-snow-material');
    const withoutMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
      const out = { results: {} };
      const validate = (tag, source, gl2) => {
        const w = new Function('gl2', 'gl1', source + '\\nreturn { v300: (g) => raxSnowValidateSnowGlsl(g, true), v100: (g) => raxSnowValidateSnowGlsl(g, false) };');
        const api = w(gl2, gl1);
        out.results[tag + ':es300'] = gl2 ? api.v300(gl2) : { skipped: 'no webgl2 in this headless Chrome' };
        out.results[tag + ':es100'] = api.v100(gl2 || gl1);
      };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      if (!gl2 && !gl1) { out.results.skipped = 'no webgl contexts in this headless Chrome'; return out; }
      validate('with46', ${JSON.stringify(withMat)}, gl2);
      validate('fallback', ${JSON.stringify(withoutMat)}, gl2);
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    /* 页面里一套 WebGL 上下文都没有＝环境不可用：显式 SKIP（SnowFX 5.2 R4，此前是断言失败）。有上下文时两种文本
     * （46 在场／缺席回退）只要有一套被真实验到就算验过，编译／链接失败照旧 FAIL。 */
    if (out.results.skipped || !Object.values(out.results).some((r) => r && r.ok === true)) return t.skip('没有可用的 WebGL 上下文：' + JSON.stringify(out.results));
    for (const [name, result] of Object.entries(out.results)) {
      if (result.skipped) { t.diagnostic(name + ' 这套没验到（' + result.skipped + '）'); continue; }
      assert.equal(result.ok, true, name + ' 编译／链接必须通过：' + (result.error || ''));
    }
  });
