'use strict';
/* SnowFX 5.2 R2 · 升级后雪面着色器的真实编译守卫（浏览器用例；没有 Chrome 的机器显式跳过）。
 * 照 theme-snowfx-52-glsl-compile.test.cjs 的 Chrome 探测与临时 profile 写法：材质升级后的模板
 * （曲率 AO／新鲜断面／风纹／层 uniform）必须在真实 WebGL2 与 WebGL1 里编译并链接通过；
 * 同时验证 46-snow-material 缺席（旧夹具形态）时 41 的内建回退表产出的同构文本也能编译。
 *
 * SnowFX 5.2 R4.1（P1-01）：判定走 helpers/webgl-validation-result.cjs——ES 100 两套在没有 WebGL1 上下文、
 * 只有 WebGL2 时照旧在 WebGL2 上验（真跑过就按结果算），编译／链接失败一律 FAIL，不再「没有 ok 就跳过」。 */
const test = require('node:test');
const pack = require('./helpers/theme-pack-load.cjs');
const { evalInChrome, skipReason, browserNote } = require('./helpers/headless-chrome-eval.cjs');
const { assertWebGLValidationResults } = require('./helpers/webgl-validation-result.cjs');

const VARIANTS = ['with46:es300', 'with46:es100', 'fallback:es300', 'fallback:es100'];

test('升级后的雪面 GLSL 真实编译：ES 300 与 ES 100 两套（含 46 在场与缺席回退两种文本）在真实 WebGL 里编译链接通过',
  { skip: skipReason }, async (t) => {
    const withMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh') + pack.fragmentSource('46-snow-material');
    const withoutMat = pack.fragmentSource('39-snow-display') + pack.fragmentSource('41-scene-pile-mesh');
    const expression = `(() => {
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
      const validate = (tag, source) => {
        const api = new Function(source + '\\nreturn { v300: (g) => raxSnowValidateSnowGlsl(g, true), v100: (g) => raxSnowValidateSnowGlsl(g, false) };')();
        out.results[tag + ':es300'] = gl2 ? api.v300(gl2) : { skipped: 'no webgl2 context in this headless Chrome' };
        out.results[tag + ':es100'] = (gl1 || gl2) ? api.v100(gl1 || gl2) : { skipped: 'no webgl context in this headless Chrome' };
      };
      validate('with46', ${JSON.stringify(withMat)});
      validate('fallback', ${JSON.stringify(withoutMat)});
      return out;
    })()`;
    const out = await evalInChrome(expression, { timeoutMs: 30000 });
    return assertWebGLValidationResults(t, out, VARIANTS, { label: '雪面 GLSL（46 在场／缺席）', renderer: out && out.unmasked, browser: browserNote });
  });
