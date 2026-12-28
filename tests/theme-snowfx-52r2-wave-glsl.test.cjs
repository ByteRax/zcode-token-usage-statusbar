'use strict';
/* SnowFX 5.2 R2 · 二维密度场雪浪着色器的真实编译守卫（26 的两套 GLSL 在真实 WebGL 里编译＋链接）。
 *
 * 与 theme-snowfx-52-glsl-compile.test.cjs 同一套探测与判定：雪浪着色器编译失败时生产静默回退
 * Graphics 等值线（画面「还行」但不报错），Node 侧的文本守卫全绿——只有真编译才能把回退当成失败交付。
 * 起独立临时 profile 的无头 Chrome，不碰用户正在运行的 Chrome／ZCode。
 *
 * SnowFX 5.2 R4.1（P1-01）：判定走 helpers/webgl-validation-result.cjs，不再「没有任何一个 ok 就 t.skip」。 */
const test = require('node:test');
const pack = require('./helpers/theme-pack-load.cjs');
const { evalInChrome, skipReason, browserNote } = require('./helpers/headless-chrome-eval.cjs');
const { assertWebGLValidationResults } = require('./helpers/webgl-validation-result.cjs');

const VARIANTS = ['es300', 'es100'];

test('雪浪 GLSL 真实编译：ES 300 与 ES 100 两套都在真实 WebGL 里编译并链接通过（否则生产静默回退等值线）',
  { skip: skipReason }, async (t) => {
    const source = pack.fragmentSource('25-snow-density') + pack.fragmentSource('26-wave-mesh');
    const expression = `(() => {
      ${source}
      const out = { contexts: { webgl2: false, webgl: false }, results: {} };
      const c2 = document.createElement('canvas'); const gl2 = c2.getContext('webgl2');
      const c1 = document.createElement('canvas'); const gl1 = c1.getContext('webgl');
      out.contexts.webgl2 = !!gl2; out.contexts.webgl = !!gl1;
      const gl = gl2 || gl1;
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        out.renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
      }
      out.results.es300 = gl2 ? raxSnowWaveValidateGlsl(gl2, true) : { skipped: 'no webgl2 context in this headless Chrome' };
      out.results.es100 = gl1 ? raxSnowWaveValidateGlsl(gl1, false) : { skipped: 'no webgl1 context in this headless Chrome' };
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    return assertWebGLValidationResults(t, out, VARIANTS, { label: '雪浪 GLSL', renderer: out && out.renderer, browser: browserNote });
  });
