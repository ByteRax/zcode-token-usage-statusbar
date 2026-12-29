"use strict";
/* SnowFX 5.2 R4 · 双后端材质一致性的页面与断言（theme-snowfx-52r4-material-parity 的用例体；SnowFX 5.2 R4.2 抽成助手，让
 * theme-snowfx-52r42-pixel-result 能往同一套断言里注入故障）。页面：同一高度场快照分别交给生产片元着色器（41 的 raxSnowGlslVariant，
 * ES 300／ES 100 原文）、生产 Canvas2D 画法（11 的 zuThemePaintSnow → 47）与 11 的内联兼容画法，用 52r3-material-output 的同一套测量
 * （雪体内部距顶 30–60px、距底 ≥12px）量四条后端。页面如实报 out.contexts = { webgl2, webgl, canvas2d }。
 *
 * 结果语义走 helpers/pixel-validation-result（P2-01）：页面没返回结果、上下文可用却缺某条测量、测量字段 NaN／Infinity／缺失——FAIL；
 * 只有页面明确报某个 WebGL 上下文拿不到时，那条后端才算未覆盖（PARTIAL），涉及它的联合比较明确记为未覆盖、其余照常断言；
 * Canvas2D 是宿主必备能力，拿不到 2D 上下文是 FAIL。 */
const assert = require("node:assert/strict");
const pack = require("./theme-pack-load.cjs");
const { assertPixelMeasurement } = require("./pixel-validation-result.cjs");

const THEMES = ["dark", "light"];
const themeName = (theme) => (theme === "dark" ? "深色" : "浅色");
const show = (m) => JSON.stringify(m, (k, v) => typeof v === "number" ? +v.toFixed(4) : v);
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
    if (!ctx) return null;   /* SnowFX 5.2 R4.2：拿不到 2D 上下文如实报给 out.contexts.canvas2d，由判定决定这是失败 */
    out.contexts.canvas2d = true;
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
  const out = { contexts: { webgl2: false, webgl: false, canvas2d: false }, results: {} };
  for (const light of [false, true]) {
    const key = light ? 'light' : 'dark', r = out.results[key] = {};
    const gl2 = renderGL(light, true); if (gl2) { out.contexts.webgl2 = true; r.gl2 = measure(gl2, h, slope, N); } else r.gl2 = { skipped: 'no webgl2 context in this headless Chrome' };
    const gl1 = renderGL(light, false); if (gl1) { out.contexts.webgl = true; r.gl1 = measure(gl1, h, slope, N); } else r.gl1 = { skipped: 'no webgl1 context in this headless Chrome' };
    const c2dImg = renderC2D(light, h, N); if (c2dImg) r.c2d = measure(c2dImg, h, slope, N); else r.c2d = { skipped: 'no 2d context in this headless Chrome' };
    /* 预算饱和场景：高频锯齿雪面（坡段多到把 110 出笔用满），左右两半各量顶带受光／背光差 */
    const sawH = new Float64Array(N), sawS = new Float64Array(N);
    for (let i = 0; i < N; i++) { const x = i * DX; sawH[i] = 70 + 9 * Math.sin(x / 9) + 4 * Math.sin(x / 37) + 3 * Math.sin(x / 3.1); sawS[i] = (9 * Math.cos(x / 9) / 9 + 4 * Math.cos(x / 37) / 37 + 3 * Math.cos(x / 3.1) / 3.1); }
    const sawImg = c2dImg ? renderC2D(light, sawH, N) : null, sat = sawImg ? measure(sawImg, sawH, sawS, N) : { skipped: 'no 2d context in this headless Chrome' };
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


/* Canvas2D 单后端的绝对门槛（WebGL 没覆盖时仍要成立的那部分） */
function assertCanvasAbsolute(c2d, tag) {
  assert.ok(c2d.samples > 10000, tag + "量到了足够的内部样本：" + show(c2d));
  assert.ok(c2d.surfaceMean >= 0.78, tag + "保持洁净新雪的量级（≥0.78）：" + show(c2d));
  assert.ok(c2d.topRange >= 0.03, tag + "顶下 1–5px 有坡向明暗（受光／背光亮度差 " + c2d.topRange.toFixed(4) + "）");
  assert.ok(c2d.upperRange >= 0.03, tag + "顶下 8–14px 仍有坡向明暗（" + c2d.upperRange.toFixed(4) + " ≥ 0.03）");
  assert.ok(c2d.deepRange <= 0.012, tag + "28px 以下不再带坡向明暗（逐列亮度差 " + c2d.deepRange.toFixed(4) + "）");
  assert.ok(c2d.lowFreqStd <= 0.004 && c2d.streak <= 0.0035 && c2d.blotch <= 0.03 && c2d.interiorStd <= 0.02, tag + "没有低频起伏／竖向暗纹／灰斑：" + show({ lowFreqStd: c2d.lowFreqStd, streak: c2d.streak, blotch: c2d.blotch, interiorStd: c2d.interiorStd }));
  assert.ok(c2d.topMean >= c2d.innerMean - 0.02, tag + "顶部不比内部暗：" + c2d.topMean.toFixed(4) + " vs " + c2d.innerMean.toFixed(4));
  assert.ok(c2d.contactMean <= c2d.innerMean + 0.005 && c2d.innerMean - c2d.contactMean <= 0.14, tag + "贴地接触带比内部暗、但不脏（内部−接触带＝" + (c2d.innerMean - c2d.contactMean).toFixed(4) + "，在 0–0.14）");
}

/* 用例一：WebGL2 与 Canvas2D 的材质一致（有效雪面平均亮度差 ≤0.025、坡向明暗都有且相差不到一倍、深处干净、洁净度门槛相同、顶亮底暗）。
 * WebGL2 没覆盖时只跑 Canvas2D 的绝对门槛，并把「与 WebGL2 的一致性」明确记为未覆盖。 */
function assertTwoBackendParity(t, m, info) {
  const v = assertPixelMeasurement(t, m, { backends: { gl2: "webgl2", c2d: "canvas2d" }, themes: THEMES }, Object.assign({ label: "双后端材质一致" }, info || {}));
  if (v.status === "skip") return v;
  assert.equal(m.version, 1, "slopeShade＝1（Canvas2D 坡向明暗与 GLSL 等式同强）");
  assert.equal(m.usesPilesCanvas, true, "Canvas2D 走的是 47 的生产画法");
  for (const theme of THEMES) {
    const tag = themeName(theme) + "：", c2d = m.results[theme].c2d, gl = m.results[theme].gl2;
    if (v.envMissing.some((item) => item.indexOf(tag + "WebGL2") === 0)) {
      t.diagnostic("PARTIAL COVERAGE：" + tag + "WebGL2 没有覆盖（" + m.contexts.webgl2 + "），只验 Canvas2D 的绝对门槛；与 WebGL2 的一致性未验证");
      assertCanvasAbsolute(c2d, tag + "Canvas2D ");
      continue;
    }
    assert.ok(gl.samples > 10000 && c2d.samples > 10000, tag + "两后端都量到了足够的内部样本：" + show(m.results[theme]));
    /* ① 有效雪面平均亮度 */
    assert.ok(Math.abs(gl.surfaceMean - c2d.surfaceMean) <= 0.025, tag + "有效雪面平均亮度 WebGL " + gl.surfaceMean.toFixed(4) + " vs Canvas2D " + c2d.surfaceMean.toFixed(4) + "（差 ≤0.025）");
    assert.ok(c2d.surfaceMean >= 0.78 && gl.surfaceMean >= 0.78, tag + "两后端都保持洁净新雪的量级（≥0.78）：" + show(m.results[theme]));
    /* ② 坡向明暗：两后端在顶下 1–5px 与 8–14px 都有（≥0.03），8–14px 处的量级相差不到一倍 */
    for (const [name, b] of [["WebGL", gl], ["Canvas2D", c2d]]) {
      assert.ok(b.topRange >= 0.03, tag + name + " 顶下 1–5px 有坡向明暗（受光／背光亮度差 " + b.topRange.toFixed(4) + "）");
      assert.ok(b.upperRange >= 0.03, tag + name + " 顶下 8–14px 仍有坡向明暗（" + b.upperRange.toFixed(4) + " ≥ 0.03）");
    }
    const ratio = c2d.upperRange / gl.upperRange;
    assert.ok(ratio >= 0.5 && ratio <= 2, tag + "8–14px 处的坡向明暗两后端相差不到一倍（Canvas2D／WebGL＝" + ratio.toFixed(2) + "）");
    /* ③ 深处干净（WebGL 在 28–46px 还有 0.019 的逐列差：颗粒与微晶） */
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
  return v;
}

/* 用例二：四条后端分区一致。参照后端＝WebGL2（没覆盖时退到 WebGL1）；每条量到的后端与参照的平均亮度差 ≤0.05、受光坡都比背光坡亮、
 * 冷色差 ≤0.03；两条 WebGL 都没覆盖时联合比较全部记为未覆盖，只跑 Canvas2D 的绝对门槛与饱和场景。 */
function assertFourBackendParity(t, m, inline, info) {
  const vMain = assertPixelMeasurement(t, m, { backends: { gl2: "webgl2", gl1: "webgl", c2d: "canvas2d" }, themes: THEMES }, Object.assign({ label: "四后端分区（47 生产画法）" }, info || {}));
  const vInline = assertPixelMeasurement(t, inline, { backends: { c2d: "canvas2d" }, themes: THEMES }, Object.assign({ label: "四后端分区（11 内联画法）" }, info || {}));
  assert.equal(m.usesPilesCanvas, true);
  assert.equal(inline.usesPilesCanvas, false, "第二份求值里 47 不在装载集：走的是 11 的内联画法");
  const REGION = [["顶下 1–5px", "topMean"], ["顶下 6–15px", "b6Mean"], ["顶下 16–26px", "b16Mean"], ["有效雪面（2–60px）", "surfaceMean"], ["内部平坦雪体（距顶 30–60px）", "innerMean"], ["贴地接触带", "contactMean"], ["迎光坡", "litMean"], ["背光坡", "leeMean"], ["左半区", "leftMean"], ["右半区", "rightMean"]];
  for (const theme of THEMES) {
    const tag = themeName(theme) + "：", r = m.results[theme], ri = inline.results[theme];
    const gl2 = vMain.envMissing.some((item) => item.indexOf(tag + "WebGL2") === 0) ? null : r.gl2;
    const gl1 = vMain.envMissing.some((item) => item.indexOf(tag + "WebGL1") === 0) ? null : r.gl1;
    const c2d = r.c2d, c2i = ri.c2d;
    const reference = gl2 ? ["WebGL2", gl2] : gl1 ? ["WebGL1", gl1] : null;
    const uncovered = [];
    for (const [name, b] of [["WebGL2", gl2], ["WebGL1", gl1]]) if (!b) uncovered.push(name + "（" + tag.slice(0, -1) + "）");
    for (const [name, b] of [["WebGL1", gl1], ["Canvas2D 正式", c2d], ["Canvas2D 内联", c2i]]) {
      if (!b) continue;
      assert.ok(b.litN > 20 && b.leeN > 20, tag + name + " 夹具成立：迎光坡与背光坡各有足够样本（" + [b.litN, b.leeN] + "）");
      assert.ok(b.deepRange <= 0.025, tag + name + " 28px 以下不带坡向明暗：" + b.deepRange.toFixed(4));
      assert.ok(b.streak <= 0.0035 && b.blotch <= 0.03 && b.interiorStd <= 0.02 && b.lowFreqStd <= 0.004, tag + name + " 没有竖向暗柱／灰斑：" + show({ streak: b.streak, blotch: b.blotch, interiorStd: b.interiorStd, lowFreqStd: b.lowFreqStd }));
      if (reference && b !== reference[1]) {
        for (const [region, key] of REGION) assert.ok(Math.abs(b[key] - reference[1][key]) <= 0.05, tag + name + " 的「" + region + "」平均亮度 " + b[key].toFixed(4) + " 与" + reference[0] + " " + reference[1][key].toFixed(4) + " 相差 ≤0.05：" + show(b));
        assert.ok(b.litMean > b.leeMean + 0.01, tag + name + " 受光坡比背光坡亮：" + b.litMean.toFixed(4) + " > " + b.leeMean.toFixed(4));
        assert.ok(Math.abs(b.cool - reference[1].cool) <= 0.03, tag + name + " 内部冷色（蓝−红）" + b.cool.toFixed(4) + " 与" + reference[0] + " " + reference[1].cool.toFixed(4) + " 相差 ≤0.03（没有大面积异常蓝）");
      }
      if (b === gl1 && gl2) assert.ok(Math.abs(gl1.surfaceMean - gl2.surfaceMean) <= 0.02, tag + "WebGL1 与 WebGL2 的有效雪面平均亮度相差 ≤0.02：" + gl1.surfaceMean.toFixed(4) + " vs " + gl2.surfaceMean.toFixed(4));
    }
    if (!reference) {
      assertCanvasAbsolute(c2d, tag + "Canvas2D 正式 ");
      assertCanvasAbsolute(c2i, tag + "Canvas2D 内联 ");
      t.diagnostic("PARTIAL COVERAGE：" + tag + "两条 WebGL 都没有覆盖（" + JSON.stringify(m.contexts) + "），与 WebGL 的联合比较未验证；只验了 Canvas2D 的绝对门槛与饱和场景");
    } else if (uncovered.length) t.diagnostic("PARTIAL COVERAGE：" + tag + "没有覆盖：" + uncovered.join("、") + "；参照后端＝" + reference[0]);
    /* 预算饱和：左右两半的顶带都有受光／背光明暗；深处与内部照旧干净（Canvas2D 两条路径，不依赖 WebGL） */
    for (const [name, s] of [["Canvas2D 正式", r.saturated], ["Canvas2D 内联", ri.saturated]]) {
      const satProblems = validateSaturated(s);
      assert.deepEqual(satProblems, [], tag + name + " 饱和场景的测量必须有效：" + show(s));
      assert.ok(s.leftTop >= 0.015 && s.rightTop >= 0.015, tag + name + " 饱和场景：左半顶带明暗差 " + s.leftTop.toFixed(4) + "、右半 " + s.rightTop.toFixed(4) + "（都 ≥0.015）");
      assert.ok(s.deep34 <= 0.016 && s.streak <= 0.0035, tag + name + " 饱和场景：34px 以下干净、没有竖向暗柱：" + show({ deep34: s.deep34, streak: s.streak }));
    }
  }
  for (const d of [["四后端分区（深色）", m.results.dark], ["四后端分区（浅色）", m.results.light], ["内联（深色）", inline.results.dark]]) t.diagnostic(d[0] + "：" + show(d[1]));
  return { main: vMain, inline: vInline };
}
/* 饱和场景的三个数：必须是有限数（页面没画出锯齿雪面时会是 NaN／缺失） */
function validateSaturated(s) {
  const problems = [];
  if (!s || typeof s !== "object") return ["饱和场景测量缺失：" + show(s)];
  for (const key of ["leftTop", "rightTop", "deep34", "streak"]) {
    if (!(key in s)) problems.push("缺 " + key);
    else if (typeof s[key] !== "number" || !Number.isFinite(s[key])) problems.push(key + " 不是有限数：" + show(s[key]));
  }
  if (s.skipped !== undefined) problems.push("带 skipped：" + show(s.skipped));
  return problems;
}

module.exports = { pageExpression, assertTwoBackendParity, assertFourBackendParity, assertCanvasAbsolute, validateSaturated, THEMES, show };
