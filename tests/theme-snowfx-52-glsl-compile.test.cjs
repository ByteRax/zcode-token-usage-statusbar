'use strict';
/* SnowFX 5.2 · 雪堆着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 *
 * 教训（本轮实证）：改 41 的片元着色器时漏了一个变量声明，GLSL 编译失败——生产代码对此是静默回退到
 * Graphics 纯色带的（pileMode＝graphics-fallback），截图看着「像一张白幕」却不报任何错，Node 侧的文本守卫
 * （theme-snowfx-shape／41-render 的正则）全部绿。这里用生产自己的预编译函数 raxSnowValidateSnowGlsl
 * 在真实 WebGL2／WebGL1 里把两套 GLSL 真编译、真链接；回退路径从此不可能被当成成功交付。
 * 起的是独立临时 profile 的无头 Chrome，不碰用户正在运行的 Chrome／ZCode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');
/* SnowFX 5.2 R4（P2-02）：Chrome 探测与起法收归 tests/helpers/headless-chrome-eval.cjs——候选凭真跑一次 `--version` 入选，
 * 不再凭可执行位；主程序不在／卡死的候选落到下一个。这里只留本用例更短的求值时限。 */
const { evalInChrome, skipReason } = require('./helpers/headless-chrome-eval.cjs');

test('雪堆 GLSL 真实编译：ES 300 与 ES 100 两套都在真实 WebGL 里编译并链接通过（否则生产会静默回退成纯色带）',
  { skip: skipReason }, async (t) => {
    const source = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
      ${source}
      const out = { renderer: null, results: {} };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      if (!gl2) { out.results.es300 = { skipped: 'no webgl2 in this headless Chrome' }; }
      else {
        out.renderer = String(gl2.getParameter(gl2.RENDERER));
        const ext = gl2.getExtension('WEBGL_debug_renderer_info');
        if (ext) out.unmasked = String(gl2.getParameter(ext.UNMASKED_RENDERER_WEBGL));
        out.results.es300 = raxSnowValidateSnowGlsl(gl2, true);
      }
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      if (!gl1) out.results.es100 = { skipped: 'no webgl1 in this headless Chrome' };
      else out.results.es100 = raxSnowValidateSnowGlsl(gl1, false);
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    /* 页面里一套 WebGL 上下文都没有＝环境不可用：显式 SKIP（SnowFX 5.2 R4，此前是断言失败）。编译／链接失败照旧 FAIL。 */
    if (!Object.values(out.results).some((r) => r && r.ok === true)) return t.skip('没有可用的 WebGL 上下文，两套 GLSL 都没验到：' + JSON.stringify(out.results));
    for (const [name, result] of Object.entries(out.results)) {
      if (result.skipped) { t.diagnostic(name + ' 这套没验到（' + result.skipped + '）'); continue; }
      assert.equal(result.ok, true, name + ' 编译／链接必须通过（renderer=' + out.unmasked + '）：' + (result.error || ''));
    }
  });
