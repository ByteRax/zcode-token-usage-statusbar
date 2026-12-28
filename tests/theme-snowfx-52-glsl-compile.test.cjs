'use strict';
/* SnowFX 5.2 · 雪堆着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 *
 * 教训（本轮实证）：改 41 的片元着色器时漏了一个变量声明，GLSL 编译失败——生产代码对此是静默回退到
 * Graphics 纯色带的（pileMode＝graphics-fallback），截图看着「像一张白幕」却不报任何错，Node 侧的文本守卫
 * （theme-snowfx-shape／41-render 的正则）全部绿。这里用生产自己的预编译函数 raxSnowValidateSnowGlsl
 * 在真实 WebGL2／WebGL1 里把两套 GLSL 真编译、真链接；回退路径从此不可能被当成成功交付。
 * 起的是独立临时 profile 的无头 Chrome，不碰用户正在运行的 Chrome／ZCode。
 *
 * SnowFX 5.2 R4.1（P1-01）：PASS／FAIL／SKIP 的判定不再写在这里——R4 那份「没有任何一个 ok === true 就 t.skip」会把
 * 「两套着色器全都编译失败」也记成 SKIP。现在页面如实报上下文事实（out.contexts）与逐变体结果，判定走
 * helpers/webgl-validation-result.cjs（只有上下文建不出来才是环境缺失；真跑过的编译／链接失败一律 FAIL）。 */
const test = require('node:test');
const pack = require('./helpers/theme-pack-load.cjs');
const { evalInChrome, skipReason, browserNote } = require('./helpers/headless-chrome-eval.cjs');
const { assertWebGLValidationResults } = require('./helpers/webgl-validation-result.cjs');

const VARIANTS = ['es300', 'es100'];

test('雪堆 GLSL 真实编译：ES 300 与 ES 100 两套都在真实 WebGL 里编译并链接通过（否则生产会静默回退成纯色带）',
  { skip: skipReason }, async (t) => {
    const source = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
      ${source}
      const out = { contexts: { webgl2: false, webgl: false }, results: {} };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      out.contexts.webgl2 = !!gl2; out.contexts.webgl = !!gl1;
      const gl = gl2 || gl1;
      if (gl) {
        out.renderer = String(gl.getParameter(gl.RENDERER));
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) out.unmasked = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      }
      out.results.es300 = gl2 ? raxSnowValidateSnowGlsl(gl2, true) : { skipped: 'no webgl2 context in this headless Chrome' };
      out.results.es100 = gl1 ? raxSnowValidateSnowGlsl(gl1, false) : { skipped: 'no webgl1 context in this headless Chrome' };
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    return assertWebGLValidationResults(t, out, VARIANTS, { label: '雪堆 GLSL', renderer: out && out.unmasked, browser: browserNote });
  });
