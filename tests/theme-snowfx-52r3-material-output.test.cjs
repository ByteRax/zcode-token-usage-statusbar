"use strict";
/* SnowFX 5.2 R3 · 纯净新雪——真实材质输出的数值回归（浏览器用例；没有 Chrome 的机器显式跳过）。
 *
 * 文本守卫（theme-snowfx-52r3-clean-material）钉的是着色器「写了什么」；这里钉的是它「画出来是什么」：在无头 Chrome 的真实
 * WebGL2 里用生产片元着色器（raxSnowGlslVariant，ES 300 原文）画一块 600px 宽、56–86px 厚、顶面带三处雪包与细起伏的雪板，
 * 读回像素，在「雪体内部」（距顶 30–60px、距底 ≥12px——避开顶缘亮边、接触阴影、颗粒表皮）量：
 *   · 低频亮度波动（8px 盒式滤波后的标准差）——随机大面积 AO（macroRaw）在这里就是一片灰斑；
 *   · 竖向暗纹（逐列均值去掉 65px 滑动平均后的残差）——坡向明暗走全高时每段坡就是一根竖向色柱；
 *   · 局部灰斑（滤波后最低亮度比均值低多少）；
 *   · 冷色偏向（B−R 均值）、顶部与内部的亮度关系、过曝像素占比（不得靠整座变白来压波动）。
 * 判据按 2026-12-27 基线（c888b384）与本轮改动的实测夹在两者之间：基线红、改动后绿。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { evalInChrome, skipReason, browserNote } = require("./helpers/headless-chrome-eval.cjs");
const { assertPixelMeasurement } = require("./helpers/pixel-validation-result.cjs");

const source = ["39-snow-display", "46-snow-material", "41-scene-pile-mesh"].map((n) => pack.fragmentSource(n)).join("\n");
const expression = `(() => {
  ${source}
  const W = 600, H = 160, DX = 3, N = 200, BASE = 150;
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true, alpha: true });
  /* SnowFX 5.2 R4.2（P2-01）：上下文事实如实报给判定——拿不到 WebGL2 是 { contexts: { webgl2: false }, results: {} }，不是一句 skipped */
  if (!gl) return { contexts: { webgl2: false }, results: {} };
  const v = raxSnowGlslVariant(true, true);
  function sh(type, text) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(String(gl.getShaderInfoLog(s))); return s; }
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, v.vertex)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, v.fragment)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(String(gl.getProgramInfoLog(prog)));
  gl.useProgram(prog);
  /* 顶面：62px 的雪体上三处雪包（+20／+14／+24）、一处浅凹、两层细起伏——坡向、曲率都非零，像一座真实丘的顶 */
  const prof = (x) => 62 + 20 * Math.exp(-0.5 * ((x - 130) / 46) ** 2) + 14 * Math.exp(-0.5 * ((x - 300) / 34) ** 2) + 24 * Math.exp(-0.5 * ((x - 480) / 52) ** 2)
    - 6 * Math.exp(-0.5 * ((x - 390) / 9) ** 2) + 1.6 * Math.sin(x / 19) + 0.9 * Math.sin(x / 7.3 + 1.1);
  const h = new Float64Array(N), slope = new Float64Array(N), curv = new Float64Array(N), e = 0.5;
  for (let i = 0; i < N; i++) { const x = i * DX; h[i] = prof(x); slope[i] = (prof(x + e) - prof(x - e)) / (2 * e); curv[i] = (prof(x + e) - 2 * prof(x) + prof(x - e)) / (e * e); }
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
  const pal = RAX_SNOW_PILE_PALETTES.dark, look = RAX_SNOW_MESH_LOOK.dark, mat = RAX_SNOW_MAT, u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform3fv(u('uTopColor'), pal.top); gl.uniform3fv(u('uMidColor'), pal.mid); gl.uniform3fv(u('uBotColor'), pal.bot); gl.uniform3fv(u('uContactColor'), pal.contact);
  gl.uniform4f(u('uParams'), 0.5, pal.contactStrength, pal.grainStrength, 0);
  gl.uniform4f(u('uLook'), look.edgePx, look.edgeStrength, look.thinAlpha, look.glow);
  gl.uniform1f(u('uTime'), 3.2); gl.uniform1f(u('uWind'), 0); gl.uniform3fv(u('uLightDir'), mat.lightDir); gl.uniform4f(u('uLayer'), 0, 1, 0, 1);
  gl.uniformMatrix3fv(u('uProjectionMatrix'), false, [2 / W, 0, 0, 0, -2 / H, 0, -1, 1, 1]);
  gl.uniformMatrix3fv(u('uWorldTransformMatrix'), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  gl.uniformMatrix3fv(u('uTransformMatrix'), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.BLEND);
  gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
  const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  /* readPixels 的行序自底向上：世界 y（向下，与雪面坐标一致）＝H−1−行号 */
  const chan = (x, y, c) => { const o = ((H - 1 - y) * W + x) * 4, a = px[o + 3] / 255; return a < 0.5 ? NaN : px[o + c] / 255 / a; };
  const lum = (x, y) => 0.2126 * chan(x, y, 0) + 0.7152 * chan(x, y, 1) + 0.0722 * chan(x, y, 2);
  /* 雪体内部带：距顶 30px 起、到 60px 或距底 12px 为止；k＝带内行号（相对距顶深度），各列按自己的雪面顶取行 */
  const K = 30, X0 = 12, X1 = W - 12, band = [];
  for (let k = 0; k < K; k++) { band.push(new Float64Array(W).fill(NaN)); }
  for (let x = X0; x < X1; x++) {
    const i = Math.min(N - 1, Math.round(x / DX)), top = Math.round(BASE - h[i]), rows = Math.min(K, Math.floor(h[i] - 12 - 30));
    for (let k = 0; k < rows; k++) band[k][x] = lum(x, top + 30 + k);
  }
  const box = 8, blurred = band.map((row) => new Float64Array(W).fill(NaN));
  for (let k = 0; k < K; k++) for (let x = X0 + box; x < X1 - box; x++) {
    let s = 0, n = 0;
    for (let kk = Math.max(0, k - box / 2); kk <= Math.min(K - 1, k + box / 2); kk++) for (let xx = x - box / 2; xx <= x + box / 2; xx++) { const val = band[kk][xx]; if (val === val) { s += val; n++; } }
    blurred[k][x] = n ? s / n : NaN;
  }
  /* 逐行（同一距顶深度）统计再合并：带内 30–60px 的深度渐变（顶亮、底偏冰蓝）是要保留的体积关系，不算污斑——
   * 污斑与竖纹都表现为「同一深度上逐列的亮度差」。rowStats 返回每一行去均值后的标准差、均值与最低值。 */
  const rowStats = (rows, x0, x1) => rows.map((row) => {
    let sum = 0, n = 0;
    for (let x = x0; x < x1; x++) if (row[x] === row[x]) { sum += row[x]; n++; }
    const mean = sum / n; let s2 = 0, min = Infinity;
    for (let x = x0; x < x1; x++) if (row[x] === row[x]) { s2 += (row[x] - mean) ** 2; if (row[x] < min) min = row[x]; }
    return { n, mean, std: Math.sqrt(s2 / n), min };
  });
  const pooled = (rs) => { let s2 = 0, n = 0, sum = 0; for (const r of rs) { s2 += r.n * r.std * r.std; n += r.n; sum += r.n * r.mean; } return { mean: sum / n, std: Math.sqrt(s2 / n), n }; };
  const innerRows = rowStats(band, X0 + 12, X1 - 12), inner = pooled(innerRows);
  const smoothRows = rowStats(blurred, X0 + box, X1 - box), smooth = pooled(smoothRows), blotch = Math.max(...smoothRows.map((r) => r.mean - r.min));
  /* 竖向暗纹：逐列带内均值 → 去 65px 滑动平均 → 残差标准差 */
  const colMean = new Float64Array(W).fill(NaN);
  for (let x = X0 + 12; x < X1 - 12; x++) { let s = 0, n = 0; for (let k = 0; k < K; k++) { const val = band[k][x]; if (val === val) { s += val; n++; } } if (n >= 12) colMean[x] = s / n; }
  const half = 32, resid = [];
  for (let x = X0 + 12 + half; x < X1 - 12 - half; x++) { let s = 0, n = 0; for (let xx = x - half; xx <= x + half; xx++) if (colMean[xx] === colMean[xx]) { s += colMean[xx]; n++; } if (colMean[x] === colMean[x]) resid.push(colMean[x] - s / n); }
  const rMean = resid.reduce((a, b) => a + b, 0) / resid.length, streak = Math.sqrt(resid.reduce((a, b) => a + (b - rMean) ** 2, 0) / resid.length);
  /* 顶部（距顶 1–4px，避开 1px 亮边）、冷色、过曝 */
  let topS = 0, topN = 0, coolS = 0, coolN = 0, white = 0, snowN = 0;
  for (let x = X0; x < X1; x++) {
    const i = Math.min(N - 1, Math.round(x / DX)), top = Math.round(BASE - h[i]);
    for (let y = top + 1; y <= top + 4; y++) { const l = lum(x, y); if (l === l) { topS += l; topN++; } }
    for (let k = 0; k < K; k++) { const b = chan(x, top + 30 + k, 2), r = chan(x, top + 30 + k, 0); if (b === b) { coolS += b - r; coolN++; } }
    for (let y = top; y < BASE; y++) { const o = ((H - 1 - y) * W + x) * 4; if (px[o + 3] > 128) { snowN++; if (px[o] >= 254 && px[o + 1] >= 254 && px[o + 2] >= 254) white++; } }
  }
  return { contexts: { webgl2: true }, results: { gl2: { interiorMean: inner.mean, interiorStd: inner.std, lowFreqStd: smooth.std, blotch, streak, topMean: topS / topN, topMinusInner: topS / topN - inner.mean,
    cool: coolS / coolN, whiteFrac: white / snowN, samples: inner.n, renderer: String(gl.getParameter(gl.RENDERER)) } } };
})()`;

test("纯净新雪的真实输出：厚雪内部低频亮度波动 ≤ 0.004、无竖向暗纹、无局部灰斑、保持冷色与顶亮底暗（基线 c888b384 三项都超）",
  { skip: skipReason }, async (t) => {
    const out = await evalInChrome(expression);
    /* SnowFX 5.2 R4（P2-02）：页面里没有 WebGL2 是「环境不可用」——用 t.skip 把本用例本身标成 SKIP（此前模块级 test.skip() 只登记一条
     * 被跳过的合成子测试，父用例被记成 pass）。SnowFX 5.2 R4.2（P2-01）：结果语义走 pixel-validation-result——页面没返回结果、
     * 没报上下文事实、测量字段 NaN／缺失都是 FAIL，只有页面明确报 webgl2:false 才跳过。 */
    assertPixelMeasurement(t, out, { backends: { gl2: "webgl2" }, fields: ["interiorMean", "interiorStd", "lowFreqStd", "blotch", "streak", "topMean", "topMinusInner", "cool", "whiteFrac"], counts: ["samples"], minSamples: 10000 }, { label: "纯净新雪的真实输出", browser: browserNote });
    if (!out.results.gl2) return;   /* 跳过路径（判定已 t.skip） */
    const m = out.results.gl2;
    const show = JSON.stringify(m, (k, v) => typeof v === "number" ? +v.toFixed(5) : v);
    assert.ok(m.samples > 10000, "量到了足够的内部样本：" + show);
    assert.ok(m.lowFreqStd <= 0.004, "低频亮度波动（8px 滤波后标准差）≤ 0.004：" + show);
    assert.ok(m.streak <= 0.0035, "竖向暗纹（逐列均值去滑动平均的残差标准差）≤ 0.0035：" + show);
    assert.ok(m.blotch <= 0.03, "没有局部灰斑（滤波后最低亮度不低于均值 0.03）：" + show);
    assert.ok(m.interiorStd <= 0.02, "内部亮度标准差（含细颗粒）≤ 0.02：" + show);
    assert.ok(m.cool >= 0.0 && m.cool <= 0.14, "内部保持轻微冷色偏向（B−R 在 0–0.14）：" + show);
    assert.ok(m.topMinusInner >= -0.02 && m.topMinusInner <= 0.12, "顶部与内部的亮度关系保留（顶部不比内部暗、也不刷白）：" + show);
    assert.ok(m.whiteFrac <= 0.08, "没有大面积过曝（纯白像素 ≤ 8%）：" + show);
    assert.ok(m.interiorMean >= 0.78, "内部亮度保持在洁净新雪的量级：" + show);
  });
