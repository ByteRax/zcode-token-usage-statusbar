"use strict";
/* SnowFX 5.2 R4 · 双后端材质一致性（同一高度场快照：WebGL 的 GLSL 网格 vs Canvas2D 画法）；SnowFX 5.2 R4.1 扩成四条后端、分区对比。
 *
 * P1-01 修复后 Canvas2D 的深度色带与坡向明暗都按 GLSL 同一条曲线画；这里在无头 Chrome 里把同一份雪形分别交给：
 *   · 生产片元着色器（41 的 raxSnowGlslVariant，ES 300 原文，真实 WebGL2）；
 *   · 生产片元着色器（ES 100 原文，真实 WebGL1——生产在 WebGL2 不可用时走这一套）；
 *   · 生产 Canvas2D 画法（11 的 zuThemePaintSnow → 47，真实 2D 上下文）；
 *   · Canvas2D 内联兼容画法（11，47 不在装载集——旧夹具形态）。
 * 用同一套测量（沿用 52r3-material-output 的口径：雪体内部距顶 30–60px、距底 ≥12px）量四条后端，钉住：
 *   ① 有效雪面平均亮度：Canvas2D 各路径与 WebGL2 相差 ≤ 0.025（深浅两套主题）——切到 Canvas2D 不突然变灰、变暗；WebGL1 与 WebGL2 ≤ 0.02；
 *   ② 顶部坡向明暗（顶下 1–5px 受光／背光亮度差）各后端都有（≥0.03）且与 WebGL2 相差不到一倍；
 *   ③ 深处（28px 以下）各后端都不再带坡向明暗；
 *   ④ Canvas2D 的洁净度门槛与 WebGL 相同：内部低频亮度标准差 ≤0.004、纵向暗纹残差 ≤0.0035、局部灰斑差值 ≤0.03、厚雪内部亮度标准差 ≤0.02；
 *   ⑤ 积雪峰顶与底部的明暗关系：各后端都是顶亮、内部比顶暗、贴地接触带最暗；
 *   ⑥ R4.1 分区：距顶 1–5／6–15／16–26／28px 以下、内部平坦雪体、贴地接触带、背光坡、迎光坡、雪丘左右两区——每区 Canvas2D 与 WebGL2
 *      的平均亮度差 ≤0.05，受光坡都比背光坡亮；冷色（蓝−红）与 WebGL2 相差 ≤0.03（没有大面积异常蓝）；
 *   ⑦ R4.1 预算饱和场景（高频锯齿雪面，坡向出笔用满 110）：Canvas2D 两条路径左右两半的顶带受光／背光亮度差都 ≥0.015（预算用尽
 *      不再让右半侧失去光照），深处与内部照旧干净（没有竖向暗柱）。
 * 不要求逐像素相同：WebGL 有颗粒与微晶，Canvas2D 没有。浏览器用例：没有 Chrome 显式跳过；页面里没有 WebGL 上下文时按变体记跳过。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { evalInChrome, skipReason } = require("./helpers/headless-chrome-eval.cjs");
const { classifyWebGLValidation } = require("./helpers/webgl-validation-result.cjs");

function pageExpression(withPilesCanvas) {
  const sources = ["39-snow-display", "46-snow-material", "41-scene-pile-mesh", "02-core", "10-snow-physics", withPilesCanvas ? "47-snow-paint-canvas" : null, "11-render"]
    .filter(Boolean).map((n) => pack.fragmentSource(n)).join("\n");
  return `(() => {
  const ZU_TOKENS = ${JSON.stringify(pack.PACK_TOKENS)}, ZU_DEBUG = [];
  ${sources}
  const W = 600, H = 160, DX = 3, N = 200, BASE = 150;
  /* 同一份雪形：62px 的雪体上三处雪包、一处浅凹、两层细起伏（与 52r3-material-output 同形） */
  const prof = (x) => 62 + 20 * Math.exp(-0.5 * ((x - 130) / 46) ** 2) + 14 * Math.exp(-0.5 * ((x - 300) / 34) ** 2) + 24 * Math.exp(-0.5 * ((x - 480) / 52) ** 2)
    - 6 * Math.exp(-0.5 * ((x - 390) / 9) ** 2) + 1.6 * Math.sin(x / 19) + 0.9 * Math.sin(x / 7.3 + 1.1);
  const h = new Float64Array(N), slope = new Float64Array(N), curv = new Float64Array(N), e = 0.5;
  for (let i = 0; i < N; i++) { const x = i * DX; h[i] = prof(x); slope[i] = (prof(x + e) - prof(x - e)) / (2 * e); curv[i] = (prof(x + 2 * e) - 2 * prof(x) + prof(x - 2 * e)) / (4 * e * e); }
  function renderGL(light, es300) {
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const gl = canvas.getContext(es300 ? 'webgl2' : 'webgl', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true, alpha: true });
    if (!gl) return null;
    const v = raxSnowGlslVariant(es300, true);
    function sh(type, text) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(String(gl.getShaderInfoLog(s))); return s; }
    const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, v.vertex)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, v.fragment)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(String(gl.getProgramInfoLog(prog)));
    gl.useProgram(prog);
    const pos = new Float32Array(N * 2 * 2), data = new Float32Array(N * 2 * 4), extra = new Float32Array(N * 2 * 2), idx = new Uint16Array((N - 1) * 6);
    for (let i = 0; i < N; i++) {
      const x = i * DX, topY = BASE - h[i], matP = Math.round((Math.max(-1.5, Math.min(1.5, curv[i])) + 1.5) * 64) * 256;
      pos.set([x, topY - 1, x, BASE + 1], i * 4);
      data.set([topY, BASE, Math.max(-2.4, Math.min(2.4, slope[i])), matP, topY, BASE, Math.max(-2.4, Math.min(2.4, slope[i])), matP], i * 8);
      extra.set([1, 1.2, 1, 1.2], i * 4);
      if (i + 1 < N) { const a = i * 2; idx.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], i * 6); }
    }
    function attr(name, arr, size) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); const loc = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
    attr('aPosition', pos, 2); attr('aSnowData', data, 4); attr('aSnowExtra', extra, 2);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    const pal = RAX_SNOW_PILE_PALETTES[light ? 'light' : 'dark'], look = RAX_SNOW_MESH_LOOK[light ? 'light' : 'dark'], mat = RAX_SNOW_MAT, u = (n) => gl.getUniformLocation(prog, n);
    gl.uniform3fv(u('uTopColor'), pal.top); gl.uniform3fv(u('uMidColor'), pal.mid); gl.uniform3fv(u('uBotColor'), pal.bot); gl.uniform3fv(u('uContactColor'), pal.contact);
    gl.uniform4f(u('uParams'), 0.5, pal.contactStrength, pal.grainStrength, light ? 1 : 0);
    gl.uniform4f(u('uLook'), look.edgePx, look.edgeStrength, look.thinAlpha, look.glow);
    gl.uniform1f(u('uTime'), 3.2); gl.uniform1f(u('uWind'), 0); gl.uniform3fv(u('uLightDir'), mat.lightDir); gl.uniform4f(u('uLayer'), 0, 1, 0, 1);
    gl.uniformMatrix3fv(u('uProjectionMatrix'), false, [2 / W, 0, 0, 0, -2 / H, 0, -1, 1, 1]);
    gl.uniformMatrix3fv(u('uWorldTransformMatrix'), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniformMatrix3fv(u('uTransformMatrix'), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.BLEND);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    /* readPixels 的行序自底向上：世界 y（向下）＝H−1−行号 */
    return { get: (x, y) => { const o = ((H - 1 - y) * W + x) * 4; return [px[o], px[o + 1], px[o + 2], px[o + 3]]; } };
  }
  function renderC2D(light, heights, n) {
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
    const edges = []; for (let i = 0; i < n; i++) edges.push([i * DX, (i + 1) * DX]);
    const pile = { id: 'G', epoch: 1, paneKey: 'P', kind: 'floor', role: 'ground', x0: 0, x1: n * DX, top: -60, baseY: BASE, binWidth: DX, binEdges: edges, heights: Array.from(heights), density: null, baseProfile: null,
      capProfile: Array.from(heights, (v) => v + 40), raised: null, maxDepth: 120, supportSpan: { left: 3, right: n * DX - 3 }, occluders: [] };
    zuThemePaintSnow(ctx, { piles: [pile], flakes: [], clock: 3.2, viewport: { width: W, height: H } }, light);
    const px = ctx.getImageData(0, 0, W, H).data;
    return { get: (x, y) => { const o = (y * W + x) * 4; return [px[o], px[o + 1], px[o + 2], px[o + 3]]; } };
  }
  /* 同一套测量：lum(x, y)（alpha<0.5 视为空）；列内各深度带的均值。heights／slopes 由调用方给（缺省是上面那份雪形）。 */
  function measure(img, hh, sl, n) {
    const lum = (x, y) => { const p = img.get(x, y); const a = p[3] / 255; return a < 0.5 ? NaN : (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 / a; };
    const colAt = (x) => Math.min(n - 1, Math.max(0, Math.round(x / DX)));
    const band = (d0, d1, x0, x1) => { const v = []; for (let x = x0; x < x1; x++) { const i = colAt(x), top = Math.round(BASE - hh[i]); if (hh[i] < d1 + 12) continue; let s = 0, c = 0; for (let y = top + d0; y <= top + d1; y++) { const l = lum(x, y); if (l === l) { s += l; c++; } } if (c) v.push(s / c); } return v; };
    const X0 = 12, X1 = W - 12, MID = W / 2;
    const range = (v) => v.length ? Math.max(...v) - Math.min(...v) : 0, mean = (v) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
    const top = band(1, 5, X0 + 12, X1 - 12), upper = band(8, 14, X0 + 12, X1 - 12), deep = band(28, Math.min(46, 48), X0 + 12, X1 - 12);
    /* 贴地接触带：距底 3–9px（从承载线往上量） */
    const contact = []; for (let x = X0 + 12; x < X1 - 12; x++) { const i = colAt(x); if (hh[i] < 30) continue; let s = 0, c = 0; for (let y = BASE - 9; y <= BASE - 3; y++) { const l = lum(x, y); if (l === l) { s += l; c++; } } if (c) contact.push(s / c); }
    /* 52r3 的内部洁净度口径：距顶 30–60px、距底 ≥12px 的带，逐行去均值的标准差（低频 8px 盒式滤波后／原始）与局部灰斑、竖向暗纹 */
    const K = 30, rows = [];
    for (let k = 0; k < K; k++) { const row = new Float64Array(W).fill(NaN); for (let x = X0 + 12; x < X1 - 12; x++) { const i = colAt(x), topY = Math.round(BASE - hh[i]), rowsAvail = Math.min(K, Math.floor(hh[i] - 12 - 30)); if (k < rowsAvail) row[x] = lum(x, topY + 30 + k); } rows.push(row); }
    const rowStats = (rs) => { let s2 = 0, n = 0, sum = 0, minD = 0; for (const row of rs) { let s = 0, c = 0; for (let x = X0 + 12; x < X1 - 12; x++) if (row[x] === row[x]) { s += row[x]; c++; } if (!c) continue; const m = s / c; for (let x = X0 + 12; x < X1 - 12; x++) if (row[x] === row[x]) { s2 += (row[x] - m) ** 2; n++; sum += row[x]; minD = Math.max(minD, m - row[x]); } } const meanAll = sum / n; return { mean: meanAll, std: Math.sqrt(s2 / n), blotch: minD, n }; };
    const box = 8, blurred = rows.map((row) => { const out = new Float64Array(W).fill(NaN); for (let x = X0 + 12 + box; x < X1 - 12 - box; x++) { let s = 0, c = 0; for (let xx = x - 4; xx <= x + 4; xx++) if (row[xx] === row[xx]) { s += row[xx]; c++; } if (c) out[x] = s / c; } return out; });
    const inner = rowStats(rows), lowFreq = rowStats(blurred);
    /* 竖向暗纹：逐列带内均值去 65px 滑动平均后的残差标准差 */
    const colMean = []; for (let x = 0; x < W; x++) { let s = 0, c = 0; for (const row of rows) if (row[x] === row[x]) { s += row[x]; c++; } colMean.push(c >= 12 ? s / c : NaN); }
    const resid = []; for (let x = X0 + 12 + 32; x < X1 - 12 - 32; x++) { if (colMean[x] !== colMean[x]) continue; let s = 0, c = 0; for (let xx = x - 32; xx <= x + 32; xx++) if (colMean[xx] === colMean[xx]) { s += colMean[xx]; c++; } resid.push(colMean[x] - s / c); }
    const rMean = resid.length ? resid.reduce((a, b) => a + b, 0) / resid.length : 0, streak = resid.length ? Math.sqrt(resid.reduce((a, b) => a + (b - rMean) ** 2, 0) / resid.length) : 0;
    /* R4.1 分区：6–15／16–26px；迎光坡（slope＞0.25）与背光坡（slope＜−0.25）顶下 2–26px 的亮度；左右两区；内部冷色（蓝−红） */
    const b6 = band(6, 15, X0 + 12, X1 - 12), b16 = band(16, 26, X0 + 12, X1 - 12);
    const slopeBand = (sign) => { const v = []; for (let x = X0 + 12; x < X1 - 12; x++) { const i = colAt(x); if (sign * sl[i] < 0.25 || hh[i] < 38) continue; let s = 0, c = 0; for (let y = Math.round(BASE - hh[i]) + 2; y <= Math.round(BASE - hh[i]) + 26; y++) { const l = lum(x, y); if (l === l) { s += l; c++; } } if (c) v.push(s / c); } return v; };
    const lit = slopeBand(1), lee = slopeBand(-1);
    let coolSum = 0; coolN = 0; for (let k = 0; k < K; k += 3) for (let x = X0 + 12; x < X1 - 12; x += 2) { if (rows[k][x] !== rows[k][x]) continue; const i = colAt(x), p = img.get(x, Math.round(BASE - hh[i]) + 30 + k), a = p[3] / 255; if (a < 0.5) continue; coolSum += (p[2] - p[0]) / 255 / a; coolN++; }
    return { surfaceMean: mean(band(2, 60, X0 + 12, X1 - 12)), topRange: range(top), upperRange: range(upper), deepRange: range(deep), topMean: mean(top), innerMean: inner.mean, contactMean: mean(contact),
      interiorStd: inner.std, lowFreqStd: lowFreq.std, blotch: lowFreq.blotch, streak, samples: inner.n,
      b6Mean: mean(b6), b16Mean: mean(b16), litMean: mean(lit), leeMean: mean(lee), litN: lit.length, leeN: lee.length,
      leftMean: mean(band(2, 60, X0 + 12, MID)), rightMean: mean(band(2, 60, MID, X1 - 12)), cool: coolN ? coolSum / coolN : NaN };
  }
  const out = { contexts: { webgl2: false, webgl: false }, results: {} };
  for (const light of [false, true]) {
    const key = light ? 'light' : 'dark', r = out.results[key] = {};
    const gl2 = renderGL(light, true); if (gl2) { out.contexts.webgl2 = true; r.gl2 = measure(gl2, h, slope, N); } else r.gl2 = { skipped: 'no webgl2 context in this headless Chrome' };
    const gl1 = renderGL(light, false); if (gl1) { out.contexts.webgl = true; r.gl1 = measure(gl1, h, slope, N); } else r.gl1 = { skipped: 'no webgl1 context in this headless Chrome' };
    r.c2d = measure(renderC2D(light, h, N), h, slope, N);
    /* 预算饱和场景：高频锯齿雪面（坡段多到把 110 出笔用满），左右两半各量顶带受光／背光差 */
    const sawH = new Float64Array(N), sawS = new Float64Array(N);
    for (let i = 0; i < N; i++) { const x = i * DX; sawH[i] = 70 + 9 * Math.sin(x / 9) + 4 * Math.sin(x / 37) + 3 * Math.sin(x / 3.1); sawS[i] = (9 * Math.cos(x / 9) / 9 + 4 * Math.cos(x / 37) / 37 + 3 * Math.cos(x / 3.1) / 3.1); }
    const sawImg = renderC2D(light, sawH, N), sat = measure(sawImg, sawH, sawS, N);
    const half = (x0, x1) => { const v = []; for (let x = x0; x < x1; x++) { const i = Math.min(N - 1, Math.round(x / DX)), topY = Math.round(BASE - sawH[i]); let s = 0, c = 0; for (let y = topY + 1; y <= topY + 5; y++) { const p = sawImg.get(x, y), a = p[3] / 255; if (a >= 0.5) { s += (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 / a; c++; } } if (c) v.push(s / c); } return v.length ? Math.max(...v) - Math.min(...v) : 0; };
    sat.leftTop = half(24, W / 2); sat.rightTop = half(W / 2, W - 24);
    /* 深处另量：锯齿雪形的显示轮廓（低通＋PCHIP）与物理列高差好几 px，28px 起的带会蹭到显示顶线下方的坡向明暗——饱和场景的「深处」从 34px 起量 */
    const deep34 = []; for (let x = 24; x < W - 24; x++) { const i = Math.min(N - 1, Math.round(x / DX)), topY = Math.round(BASE - sawH[i]); let s = 0, c = 0; for (let y = topY + 34; y <= topY + 46; y++) { const p = sawImg.get(x, y), a = p[3] / 255; if (a >= 0.5) { s += (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 / a; c++; } } if (c) deep34.push(s / c); }
    sat.deep34 = deep34.length ? Math.max(...deep34) - Math.min(...deep34) : 0;
    r.saturated = sat;
  }
  out.usesPilesCanvas = typeof raxSnowPaintPilesCanvas === 'function';
  out.version = (typeof RAX_SNOW_MAT === 'object' && RAX_SNOW_MAT) ? RAX_SNOW_MAT.slopeShade : null;
  return out;
})()`;
}

const show = (m) => JSON.stringify(m, (k, v) => typeof v === "number" ? +v.toFixed(4) : v);

test("同一高度场快照下 WebGL 与 Canvas2D 的材质一致：有效雪面平均亮度差 ≤0.025、顶部坡向明暗都有且相差不到一倍、深处都干净、Canvas2D 洁净度门槛与 WebGL 相同、顶亮底暗的关系一致",
  { skip: skipReason }, async (t) => {
    const m = await evalInChrome(pageExpression(true));
    if (!m || !m.results) { t.skip("页面没有返回测量结果"); return; }
    assert.equal(m.usesPilesCanvas, true, "Canvas2D 走的是 47 的生产画法");
    assert.equal(m.version, 1, "slopeShade＝1（Canvas2D 坡向明暗与 GLSL 等式同强）");
    for (const theme of ["dark", "light"]) {
      const verdict = classifyWebGLValidation({ contexts: m.contexts, results: { es300: m.results[theme].gl2.skipped ? { skipped: m.results[theme].gl2.skipped } : { ok: true }, es100: m.results[theme].gl1.skipped ? { skipped: m.results[theme].gl1.skipped } : { ok: true } } }, ["es300", "es100"]);
      assert.equal(verdict.status, "pass", "WebGL2 与 WebGL1 上下文都在（缺上下文只允许记跳过，这里两条都要量）：" + JSON.stringify(m.contexts));
      const { gl, c2d } = { gl: m.results[theme].gl2, c2d: m.results[theme].c2d };
      const tag = (theme === "dark" ? "深色" : "浅色") + "：";
      assert.ok(gl.samples > 10000 && c2d.samples > 10000, tag + "两后端都量到了足够的内部样本：" + show(m.results[theme]));
      /* ① 有效雪面平均亮度 */
      assert.ok(Math.abs(gl.surfaceMean - c2d.surfaceMean) <= 0.025, tag + "有效雪面平均亮度 WebGL " + gl.surfaceMean.toFixed(4) + " vs Canvas2D " + c2d.surfaceMean.toFixed(4) + "（差 ≤0.025）");
      assert.ok(c2d.surfaceMean >= 0.78 && gl.surfaceMean >= 0.78, tag + "两后端都保持洁净新雪的量级（≥0.78）：" + show(m.results[theme]));
      /* ② 坡向明暗：两后端在顶下 1–5px 与 8–14px 都有（≥0.03），8–14px 处的量级相差不到一倍
       * （WebGL 的 1–5px 带里亮边压着受光与背光，坡向明暗要到 8–14px 才看全；Canvas2D 按各带深度的基色算目标色，两处的差都要有） */
      for (const [name, b] of [["WebGL", gl], ["Canvas2D", c2d]]) {
        assert.ok(b.topRange >= 0.03, tag + name + " 顶下 1–5px 有坡向明暗（受光／背光亮度差 " + b.topRange.toFixed(4) + "）");
        assert.ok(b.upperRange >= 0.03, tag + name + " 顶下 8–14px 仍有坡向明暗（" + b.upperRange.toFixed(4) + " ≥ 0.03）");
      }
      const ratio = c2d.upperRange / gl.upperRange;
      assert.ok(ratio >= 0.5 && ratio <= 2, tag + "8–14px 处的坡向明暗两后端相差不到一倍（Canvas2D／WebGL＝" + ratio.toFixed(2) + "）");
      /* ③ 深处干净（WebGL 在 28–46px 还有 0.019 的逐列差：颗粒与微晶；坡向明暗的衰减在 canvas-depth 里按 16–24px vs 7–14px 钉住） */
      assert.ok(gl.deepRange <= 0.025, tag + "WebGL 28px 以下的逐列亮度差 " + gl.deepRange.toFixed(4) + " ≤ 0.025");
      assert.ok(c2d.deepRange <= 0.012, tag + "Canvas2D 28px 以下不再带坡向明暗（逐列亮度差 " + c2d.deepRange.toFixed(4) + "）");
      /* ④ 洁净度门槛（与 52r3 相同） */
      for (const [name, b] of [["WebGL", gl], ["Canvas2D", c2d]]) {
        assert.ok(b.lowFreqStd <= 0.004, tag + name + " 内部低频亮度标准差 " + b.lowFreqStd.toFixed(4) + " ≤ 0.004");
        assert.ok(b.streak <= 0.0035, tag + name + " 纵向暗纹残差 " + b.streak.toFixed(4) + " ≤ 0.0035");
        assert.ok(b.blotch <= 0.03, tag + name + " 局部灰斑差值 " + b.blotch.toFixed(4) + " ≤ 0.03");
        assert.ok(b.interiorStd <= 0.02, tag + name + " 内部亮度标准差 " + b.interiorStd.toFixed(4) + " ≤ 0.02");
      }
      /* ⑤ 顶亮、内部次之、贴地接触带最暗 */
      for (const [name, b] of [["WebGL", gl], ["Canvas2D", c2d]]) {
        assert.ok(b.topMean >= b.innerMean - 0.02, tag + name + " 顶部不比内部暗：" + b.topMean.toFixed(4) + " vs " + b.innerMean.toFixed(4));
        assert.ok(b.contactMean <= b.innerMean + 0.005 && b.innerMean - b.contactMean <= 0.14, tag + name + " 贴地接触带比内部暗、但不脏（内部−接触带＝" + (b.innerMean - b.contactMean).toFixed(4) + "，在 0–0.14）");
      }
    }
  });

test("R4.1 四条后端分区一致（WebGL2 ES300／WebGL1 ES100／Canvas2D 正式／Canvas2D 内联）：各深度带、内部、接触带、迎光坡、背光坡、左右两区与 WebGL2 的平均亮度差 ≤0.05，受光坡都比背光坡亮，冷色差 ≤0.03；预算饱和场景左右两半都有坡向明暗",
  { skip: skipReason }, async (t) => {
    const m = await evalInChrome(pageExpression(true));
    const inline = await evalInChrome(pageExpression(false));
    if (!m || !m.results || !inline || !inline.results) { t.skip("页面没有返回测量结果"); return; }
    assert.equal(inline.usesPilesCanvas, false, "第二份求值里 47 不在装载集：走的是 11 的内联画法");
    assert.equal(m.usesPilesCanvas, true);
    for (const theme of ["dark", "light"]) {
      const tag = (theme === "dark" ? "深色" : "浅色") + "：";
      const gl2 = m.results[theme].gl2, gl1 = m.results[theme].gl1, c2d = m.results[theme].c2d, c2i = inline.results[theme].c2d;
      for (const b of [gl2, gl1, c2d, c2i]) assert.equal(b.skipped, undefined, tag + "四条后端都量到了：" + JSON.stringify(m.contexts));
      assert.ok(gl1.litN > 20 && gl1.leeN > 20 && c2d.litN > 20 && c2d.leeN > 20, tag + "夹具成立：迎光坡与背光坡各有足够样本（" + [gl1.litN, gl1.leeN, c2d.litN, c2d.leeN] + "）");
      const REGION = [["顶下 1–5px", "topMean"], ["顶下 6–15px", "b6Mean"], ["顶下 16–26px", "b16Mean"], ["有效雪面（2–60px）", "surfaceMean"], ["内部平坦雪体（距顶 30–60px）", "innerMean"], ["贴地接触带", "contactMean"], ["迎光坡", "litMean"], ["背光坡", "leeMean"], ["左半区", "leftMean"], ["右半区", "rightMean"]];
      for (const [name, b] of [["WebGL1 ES100", gl1], ["Canvas2D 正式", c2d], ["Canvas2D 内联", c2i]]) {
        for (const [region, key] of REGION) assert.ok(Math.abs(b[key] - gl2[key]) <= 0.05, tag + name + " 的「" + region + "」平均亮度 " + b[key].toFixed(4) + " 与 WebGL2 " + gl2[key].toFixed(4) + " 相差 ≤0.05：" + show(b));
        assert.ok(b.litMean > b.leeMean + 0.01, tag + name + " 受光坡比背光坡亮：" + b.litMean.toFixed(4) + " > " + b.leeMean.toFixed(4));
        assert.ok(b.deepRange <= 0.025, tag + name + " 28px 以下不带坡向明暗：" + b.deepRange.toFixed(4));
        assert.ok(b.streak <= 0.0035 && b.blotch <= 0.03 && b.interiorStd <= 0.02 && b.lowFreqStd <= 0.004, tag + name + " 没有竖向暗柱／灰斑：" + show({ streak: b.streak, blotch: b.blotch, interiorStd: b.interiorStd, lowFreqStd: b.lowFreqStd }));
        assert.ok(Math.abs(b.cool - gl2.cool) <= 0.03, tag + name + " 内部冷色（蓝−红）" + b.cool.toFixed(4) + " 与 WebGL2 " + gl2.cool.toFixed(4) + " 相差 ≤0.03（没有大面积异常蓝）");
      }
      assert.ok(Math.abs(gl1.surfaceMean - gl2.surfaceMean) <= 0.02, tag + "WebGL1 与 WebGL2 的有效雪面平均亮度相差 ≤0.02：" + gl1.surfaceMean.toFixed(4) + " vs " + gl2.surfaceMean.toFixed(4));
      /* 预算饱和：左右两半的顶带都有受光／背光明暗（P2-01 之前右半侧会整片失去坡向明暗）；深处与内部照旧干净 */
      for (const [name, s] of [["Canvas2D 正式", m.results[theme].saturated], ["Canvas2D 内联", inline.results[theme].saturated]]) {
        assert.ok(s.leftTop >= 0.015 && s.rightTop >= 0.015, tag + name + " 饱和场景：左半顶带明暗差 " + s.leftTop.toFixed(4) + "、右半 " + s.rightTop.toFixed(4) + "（都 ≥0.015）");
        /* 饱和场景的深处门槛放到 0.016（主雪形仍是 0.012）：锯齿雪形的显示轮廓与物理列高差好几 px，深度带按物理列高取样时边缘会蹭到邻坡的像素 */
        assert.ok(s.deep34 <= 0.016 && s.streak <= 0.0035, tag + name + " 饱和场景：34px 以下干净、没有竖向暗柱：" + show({ deep34: s.deep34, streak: s.streak }));
      }
    }
    for (const d of [["四后端分区（深色）", m.results.dark], ["四后端分区（浅色）", m.results.light], ["内联（深色）", inline.results.dark]]) t.diagnostic(d[0] + "：" + show(d[1]));
  });

test("雪浪两条后端同源：GPU 密度纹理打包的是 3×3 平滑后的密度场（Canvas2D 等值轮廓的同一份），不是原始场——原始场的逐行起伏会把 GPU 雪浪切成一摞叠板", () => {
  const WAVE = ["39-snow-display", "25-snow-density", "26-wave-mesh"];
  const api = new Function(WAVE.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { raxSnowCreateWaveMesh, raxSnowDensityFieldCreate, raxSnowDensityBuild };")();
  /* 迷你 Pixi（与 theme-snowfx-52r2-vis-backend 同款）：2D 上下文带 createImageData／putImageData，后者截获纹理字节 */
  const putImages = [];
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.position = { set() { } }; this.scale = { set() { } }; } addChild(c) { c.parent = this; this.children.push(c); return c; } destroy() { this.children = []; this.destroyed = true; } }
  class Buffer { constructor(d) { this.data = d; } update() { } }
  class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer); this.index = new Buffer(o.indexBuffer); this.indexCount = 0; } }
  class Shader { constructor(r) { this.resources = r; } static from(o) { const g = {}; for (const [gk, gv] of Object.entries(o.resources || {})) g[gk] = gv && typeof gv === 'object' && Object.values(gv).every((x) => x && typeof x === 'object' && "value" in x) ? { uniforms: Object.fromEntries(Object.entries(gv).map(([k, v]) => [k, v.value])) } : gv; return new Shader(g); } destroy() { } }
  class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
  class CanvasSource { constructor(o) { this.resource = o.resource; this.resolution = 1; } update() { } destroy() { } }
  class Texture { constructor(o) { this.source = o && o.source; } destroy() { } }
  class Graphics extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; } closePath() { return this; } fill() { return this; } stroke() { return this; } }
  const doc = { createElement() { return { width: 0, height: 0, getContext() { return { createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }, putImageData(img) { putImages.push(img); } }; } }; } };
  const Pixi = { Container: Node, Graphics, Geometry, Shader, Mesh, CanvasSource, Texture };
  /* 一撮静止重质量点（密铺格）＋一排松散点：原始场在格行之间有起伏，平滑场没有 */
  const count = 46, pos = new Float32Array(count * 2), mass = new Float64Array(count).fill(1), vel = new Float32Array(count * 2);
  for (let i = 0; i < 40; i++) { pos[i * 2] = 46 + (i % 5) * 0.8; pos[i * 2 + 1] = 42 + Math.floor(i / 5) * 0.7; }
  for (let i = 40; i < count; i++) { pos[i * 2] = 30 + i; pos[i * 2 + 1] = 47; }
  const patch = { count, positions: pos, masses: mass, velocities: vel, x0: 0, x1: 96, patchHeight: 50, floorY: 300, dir: 1 };
  const wm = api.raxSnowCreateWaveMesh({ Pixi, parent: new Pixi.Container(), gfx: new Pixi.Graphics(), document: doc, gl: null, appearance: "dark" });
  const r = wm.render(patch, {});
  assert.ok(r.drawn && putImages.length >= 1, "网格路径画了雪浪、纹理已打包");
  const q = wm.stats().quality, field = api.raxSnowDensityFieldCreate();
  assert.ok(api.raxSnowDensityBuild(field, patch, q), "同一补丁按同一质量档重建密度场");
  const img = putImages[putImages.length - 1].data, maxCols = 80;
  let cells = 0, rawMismatch = 0, smoothMismatch = 0;
  for (let row = 0; row < field.rows; row++) for (let c = 0; c < field.cols; c++) {
    const i = row * field.cols + c, z = (row * maxCols + c) * 4, expect = Math.min(255, field.smooth[i] * 127.5), raw = Math.min(255, field.density[i] * 127.5);
    if (expect < 0.5 && raw < 0.5) continue;
    cells++;
    if (Math.abs(img[z] - expect) > 0.51 + 1e-9) smoothMismatch++;
    if (Math.abs(img[z] - raw) > 0.51 + 1e-9) rawMismatch++;
  }
  assert.ok(cells > 50, "夹具成立：场里有实体格（" + cells + " 格）");
  assert.equal(smoothMismatch, 0, "纹理的每一格都等于平滑场×127.5（不一致 " + smoothMismatch + " 格）");
  assert.ok(rawMismatch > 0, "夹具成立：原始场与平滑场在这些格上确实不同（" + rawMismatch + " 格）——旧写法打包原始场时这条会红");
});
