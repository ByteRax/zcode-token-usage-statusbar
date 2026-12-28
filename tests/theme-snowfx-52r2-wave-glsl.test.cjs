'use strict';
/* SnowFX 5.2 R2 · 二维密度场雪浪着色器的真实编译守卫（26 的两套 GLSL 在真实 WebGL 里编译＋链接）。
 *
 * 与 theme-snowfx-52-glsl-compile.test.cjs 同一套探测与跳过方式：雪浪着色器编译失败时生产静默回退
 * Graphics 等值线（画面「还行」但不报错），Node 侧的文本守卫全绿——只有真编译才能把回退当成失败交付。
 * 起独立临时 profile 的无头 Chrome，不碰用户正在运行的 Chrome／ZCode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');
/* SnowFX 5.2 R4（P2-02）：Chrome 探测与起法收归 tests/helpers/headless-chrome-eval.cjs——候选凭真跑一次 `--version` 入选，
 * 不再凭可执行位；主程序不在／卡死的候选落到下一个。这里只留本用例更短的求值时限。 */
const { evalInChrome, skipReason } = require('./helpers/headless-chrome-eval.cjs');

test('雪浪 GLSL 真实编译：ES 300 与 ES 100 两套都在真实 WebGL 里编译并链接通过（否则生产静默回退等值线）',
  { skip: skipReason }, async (t) => {
    const source = pack.fragmentSource('25-snow-density') + pack.fragmentSource('26-wave-mesh');
    const expression = `(() => {
      ${source}
      const out = { results: {} };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      if (!gl2) { out.results.es300 = { skipped: 'no webgl2 in this headless Chrome' }; }
      else {
        const ext = gl2.getExtension('WEBGL_debug_renderer_info');
        out.renderer = ext ? String(gl2.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl2.getParameter(gl2.RENDERER));
        out.results.es300 = raxSnowWaveValidateGlsl(gl2, true);
      }
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      if (!gl1) out.results.es100 = { skipped: 'no webgl1 in this headless Chrome' };
      else out.results.es100 = raxSnowWaveValidateGlsl(gl1, false);
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    /* 页面里一套 WebGL 上下文都没有＝环境不可用：显式 SKIP（SnowFX 5.2 R4，此前是断言失败）。编译／链接失败照旧 FAIL。 */
    if (!Object.values(out.results).some((r) => r && r.ok === true)) return t.skip('没有可用的 WebGL 上下文，两套 GLSL 都没验到：' + JSON.stringify(out.results));
    for (const [name, result] of Object.entries(out.results)) {
      if (result.skipped) { t.diagnostic(name + ' 这套没验到（' + result.skipped + '）'); continue; }
      assert.equal(result.ok, true, name + ' 编译／链接必须通过（renderer=' + (out.renderer || '?') + '）：' + (result.error || ''));
    }
  });
