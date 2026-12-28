'use strict';
/* SnowFX 5.2 R4.1 · 铲车前的程序化卷浪不再是「平顶整块」（39 的 raxSnowPlowWaveShape／raxSnowPlowWaveDraw）。
 *
 * R2 的卷浪是一段光滑穹顶：铲斗→波峰、波峰→唇部两段二次曲线，重载（93×53px）时波峰之后的控制点几乎水平——顶上是一段平台，
 * 贴铲斗一面是直壁。现在轮廓是「铲斗→背肩→波峰→前鼓包→唇部→前坡脚」五段，并叠三个慢变频的起伏（波峰高度与位置、唇部伸缩、
 * 背肩鼓包；幅度随负载 2%→8%）。这里钉住：
 *   ① 体的路径签名 m q q q q q l z、轮廓闭合、横坐标单调向前、全在 x0…footX 与 0…1.1×wh 之内；
 *   ② 顶部不是一段平台：波峰之后到唇部之间 steepness 先增后减再增（两个肩：波峰、前鼓包）；
 *   ③ 起伏只依赖 t（同一 t 形状唯一）、相邻帧连续（1/60 秒内控制点移动 ≤2px）、t 缺省 0；
 *   ④ 重载起伏幅度大于轻载；两条后端都把动画钟传进来、且同源（42 用 animTime，11 的铲车在场与驶离残影两处都用 snapshot.clock——
 *      都是模拟钟；只有设置预览这种没有模拟钟的调用方才回退墙钟）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./helpers/theme-pack-load.cjs");

const api = new Function('"use strict";\n' + pack.fragmentSource("39-snow-display") + "\nreturn { raxSnowPlowWaveShape, raxSnowPlowWaveDraw };")();
/* 记录适配器：收集体（第一笔填充之前）的路径指令。 */
function bodyPath(shape, fade) {
  const ops = [];
  const a = { begin() { ops.length = 0; }, mv(u, h) { ops.push(["m", u, h]); }, l(u, h) { ops.push(["l", u, h]); }, q(cu, ch, u, h) { ops.push(["q", cu, ch, u, h]); }, close() { ops.push(["z"]); },
    fill() { ops.filled = (ops.filled || 0) + 1; }, stroke() { ops.stroked = (ops.stroked || 0) + 1; }, dot() { ops.dots = (ops.dots || 0) + 1; } };
  api.raxSnowPlowWaveDraw(a, shape, fade === undefined ? 1 : fade);
  return ops;
}
/* 沿上缘（m 之后到 l 之前）采样 [u, h]：每段二次曲线取 n 个点。 */
function outline(ops, n, maxSegs) {
  const pts = [];
  let cur = null, segs = 0;
  for (const o of ops) {
    if (o[0] === "m") { cur = [o[1], o[2]]; pts.push(cur); }
    else if (o[0] === "q") {
      if (maxSegs !== undefined && segs >= maxSegs) break;
      segs++;
      const c = [o[1], o[2]], p = [o[3], o[4]];
      for (let k = 1; k <= n; k++) { const t = k / n, a0 = (1 - t) * (1 - t), a1 = 2 * (1 - t) * t, a2 = t * t; pts.push([a0 * cur[0] + a1 * c[0] + a2 * p[0], a0 * cur[1] + a1 * c[1] + a2 * p[1]]); }
      cur = p;
    } else if (o[0] === "l") break;
  }
  return pts;
}

test("程序化卷浪（重载 50）：体的路径是 铲斗→背肩→波峰→前鼓包→唇部→前坡脚 五段二次曲线（m q q q q q l z），闭合、横坐标单调向前、不出界", () => {
  const s = api.raxSnowPlowWaveShape(50, 0, 1.0);
  const ops = bodyPath(s);
  assert.equal(ops.map((o) => o[0]).join(""), "m" + "q".repeat(5) + "lz", "路径签名");
  assert.deepEqual(ops[0].slice(1), [s.x0, 0], "从铲斗脚起笔");
  assert.deepEqual(ops[ops.length - 2].slice(1), [s.x0, 0], "回到铲斗脚");
  assert.equal(ops.filter((o) => o[0] === "q").length, 5);
  const pts = outline(ops, 24), top = outline(ops, 24, 4);   /* top＝上缘（到唇部为止，不含前坡脚的回卷） */
  for (let i = 1; i < top.length; i++) assert.ok(top[i][0] >= top[i - 1][0] - 1e-9, "上缘横坐标单调向前：" + JSON.stringify(top.slice(i - 1, i + 1)));
  assert.ok(pts[pts.length - 2][0] < pts[pts.length - 3][0] || pts.some((q, i) => i > 1 && q[0] < pts[i - 1][0]), "前坡脚那一段往回卷（唇部悬挑）");
  for (const [u, h] of pts) { assert.ok(u >= s.x0 - 1e-9 && u <= s.footX + 1e-9, "u 在 x0…footX：" + u); assert.ok(h >= -1e-9 && h <= 1.12 * s.wh, "h 在 0…1.12×wh：" + h); }
  assert.ok(Math.abs(pts[pts.length - 1][1]) < 1e-9 && Math.abs(pts[pts.length - 1][0] - s.footX) < 1e-9, "前坡脚落地");
  assert.ok(s.sy > 0.55 * s.cy && s.sy < 0.88 * s.cy, "背肩是贴铲斗的鼓包、但明显低于波峰（55%–88% 波峰，顶不成平台）：" + s.sy.toFixed(1) + " vs " + s.cy.toFixed(1));
  assert.ok(s.lx > s.cx && s.ly < s.cy && s.ly > s.tipY, "前鼓包在波峰之前、低于波峰、高于唇部");
});

test("程序化卷浪顶部不是一段平台：波峰之后先落下一段（≥7% 波峰高）到前鼓包，前鼓包处变缓、再陡着下到唇部（两个肩）", () => {
  for (const t of [0, 0.37, 0.9, 1.6, 2.4, 3.1, 4.4]) {
    const s = api.raxSnowPlowWaveShape(50, 0, t), ops = bodyPath(s), pts = outline(ops, 60, 4);
    const slope = [];
    for (let i = 1; i < pts.length; i++) slope.push([pts[i][0], (pts[i - 1][1] - pts[i][1]) / Math.max(1e-9, pts[i][0] - pts[i - 1][0])]);
    const seg = (lo, hi) => slope.filter(([u]) => u > lo && u < hi).map((x) => x[1]);
    const afterLobe = seg(s.lx, s.lx + 0.12 * s.ww), toLip = seg(s.lx + 0.12 * s.ww, s.tipX - 0.02 * s.ww);
    assert.ok(s.ly <= 0.93 * s.cy, "t=" + t + "：波峰之后到前鼓包落下 ≥7%：" + (s.ly / s.cy).toFixed(3));
    assert.ok(Math.max(...toLip) >= 0.5, "t=" + t + "：前鼓包之后陡着下到唇部：" + Math.max(...toLip).toFixed(2));
    assert.ok(Math.min(...afterLobe) <= 0.4 * Math.max(...toLip), "t=" + t + "：前鼓包处有一段变缓（第二个肩）：" + Math.min(...afterLobe).toFixed(2) + " vs " + Math.max(...toLip).toFixed(2));
  }
});

test("程序化卷浪的起伏：只依赖 t（同一 t 形状唯一）、相邻帧连续、t 缺省 0；重载幅度大于轻载", () => {
  const keys = ["sx", "sy", "cx", "cy", "lx", "ly", "tipX", "tipY"];
  assert.deepEqual(api.raxSnowPlowWaveShape(50, 0), api.raxSnowPlowWaveShape(50, 0, 0), "t 缺省＝0");
  assert.deepEqual(api.raxSnowPlowWaveShape(50, 0, 1.3), api.raxSnowPlowWaveShape(50, 0, 1.3), "同一 t 形状唯一");
  const spread = (w, n) => { const lo = {}, hi = {}; for (let k = 0; k < n; k++) { const s = api.raxSnowPlowWaveShape(w, 0, k * 0.37); for (const key of keys) { lo[key] = Math.min(lo[key] === undefined ? 1e9 : lo[key], s[key]); hi[key] = Math.max(hi[key] === undefined ? -1e9 : hi[key], s[key]); } } return { lo, hi }; };
  const heavy = spread(50, 24), light = spread(4, 24), heavyRef = api.raxSnowPlowWaveShape(50, 0, 0);
  assert.ok((heavy.hi.cy - heavy.lo.cy) / heavyRef.cy >= 0.06, "重载：波峰高度随时间起伏 ≥6%：" + ((heavy.hi.cy - heavy.lo.cy) / heavyRef.cy).toFixed(3));
  assert.ok((heavy.hi.tipX - heavy.lo.tipX) / heavyRef.ww >= 0.04, "重载：唇部前后伸缩 ≥4% 宽：" + ((heavy.hi.tipX - heavy.lo.tipX) / heavyRef.ww).toFixed(3));
  assert.ok((heavy.hi.sy - heavy.lo.sy) / heavyRef.wh >= 0.03, "重载：背肩鼓包起伏 ≥3% 高：" + ((heavy.hi.sy - heavy.lo.sy) / heavyRef.wh).toFixed(3));
  const lightRef = api.raxSnowPlowWaveShape(4, 0, 0);
  assert.ok((light.hi.cy - light.lo.cy) / lightRef.cy < 0.03, "轻载：几乎不摆（<3%）：" + ((light.hi.cy - light.lo.cy) / lightRef.cy).toFixed(3));
  for (let k = 0; k < 120; k++) {   // 连续：1/60 秒内任一控制点移动 ≤2px
    const a = api.raxSnowPlowWaveShape(50, 0, k / 60), b = api.raxSnowPlowWaveShape(50, 0, (k + 1) / 60);
    for (const key of keys) assert.ok(Math.abs(a[key] - b[key]) <= 2, key + " 在 1/60 秒内移动 " + Math.abs(a[key] - b[key]).toFixed(2) + "px");
  }
});

test("程序化卷浪绘制调用有界（体 1 填 1 描、前坡阴影 1 填、铲斗接触 1 填、波峰亮边 1 描、层理 2 描、雪雾 ≤3 点）；卸雪时唇部更远更低", () => {
  const s = api.raxSnowPlowWaveShape(50, 0, 1.0), ops = bodyPath(s);
  assert.equal(ops.filled, 3); assert.equal(ops.stroked, 4); assert.equal(ops.dots, 3);
  assert.equal(ops.filter((o) => o[0] === "z").length >= 1, true);
  const still = api.raxSnowPlowWaveShape(20, 0, 2), pour = api.raxSnowPlowWaveShape(20, 1, 2);
  assert.ok(pour.tipX > still.tipX && pour.tipY < still.tipY, "卸雪：唇部前伸、下压");
  const light = bodyPath(api.raxSnowPlowWaveShape(5, 0, 0));
  assert.equal(light.dots || 0, 0, "轻载没有雪雾");
  assert.equal(light.filled, 3);
});
test("两条后端都把动画钟传给卷浪且同源：42 用 animTime、11 用 snapshot.clock（模拟钟；缺省才回退墙钟）", () => {
  const dir = path.join(__dirname, "..", "src", "theme-pack", "snowtale");
  const src42 = fs.readFileSync(path.join(dir, "42-scene.js"), "utf8"), src11 = fs.readFileSync(path.join(dir, "11-render.js"), "utf8");
  assert.match(src42, /raxSnowPlowWaveShape\(wm, raxSnowPlowWavePour\(plow\), animTime\)/, "42：第三参 animTime");
  assert.match(src11, /zuThemePaintPlow\(ctx, plow\.style, -1, effWaveMass, waveFade, raxSnowPlowWavePour\(plow\), snapshot\.clock\)/, "11：铲车在场时把 snapshot.clock（模拟钟）传给画法");
  assert.match(src11, /raxSnowPlowWaveShape\(wm, wavePour, waveT\)/, "11：卷浪的第三参是传入的钟");
  assert.match(src11, /var waveT = Number\.isFinite\(waveClock\) \? waveClock : now \/ 1000;/, "11：没有模拟钟才回退墙钟");
  assert.match(src11, /zuThemePaintPlow\(ctx, exit\.style \|\| "classic", -1, exit\.waveMass, undefined, undefined, snapshot\.clock\)/, "11：驶离残影的卷浪也用 snapshot.clock（不再各走各的钟）");
});
