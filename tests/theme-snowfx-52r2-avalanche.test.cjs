"use strict";
/* SnowFX 5.2 R2 · 局部雪崩与坡面滑移（29-avalanche）：唤醒集合、稳定角／动态角滞回、
 * 带动量的列间质量通量（shiftMass）、硬边界、有界活动数、静止零更新、两后端绘制。
 * 假 pile 与 10-snow-physics.js 的雪堆适配层同接口（内部就是几条 Float64Array）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(exported) {
  return new Function(["39-snow-display", "29-avalanche"].map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")();
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const api = load(["raxSnowAvalancheCreate", "raxSnowAvalanchePath", "raxSnowAvalancheDraw", "raxSnowAvalancheDrawCanvas",
  "RAX_AVALANCHE_STATIC_TAN", "RAX_AVALANCHE_DYNAMIC_TAN"]);

/* ── 假 pile：与 10 的适配层同接口、同口径（shiftMass 密度混合、takeColumns 成比例） ── */
function fakePile(opt) {
  const o = Object.assign({ x0: 0, x1: 300, n: 100, baseY: 200, role: "ground", top: 0 }, opt);
  const w = (o.x1 - o.x0) / o.n;
  const bins = Array.from({ length: o.n }, (_, i) => ({ left: o.x0 + i * w, right: o.x0 + (i + 1) * w }));
  const h = Float64Array.from(o.heights);
  const cap = Float64Array.from(o.cap || o.heights.map(() => 160));
  const base = Float64Array.from(o.base || o.heights.map(() => o.baseY));
  const dens = o.density ? Float64Array.from(o.density) : null;
  const binW = new Float64Array(o.n).fill(w);
  const view = { id: "f" + o.x0, role: o.role, count: o.n, bins, binW, heights: h, density: dens, cap, base, raised: o.raised || null, zone: o.zone || null, x0: o.x0, x1: o.x1, top: o.top, baseY: o.baseY };
  const col = (x) => Math.max(0, Math.min(o.n - 1, Math.floor((x - o.x0) / w)));
  const pile = {
    view: () => view, colMass: (i) => h[i] * (dens ? dens[i] : 1) * binW[i],
    takeColumns(i0, i1, mass) {
      if (!(mass > 0)) return 0;
      i0 = Math.max(0, i0 | 0); i1 = Math.min(o.n, i1 | 0);
      let avail = 0; for (let i = i0; i < i1; i++) avail += pile.colMass(i);
      if (!(avail > 0)) return 0;
      const frac = Math.min(1, mass / avail); let taken = 0;
      for (let i = i0; i < i1; i++) { const b = h[i]; h[i] = b - b * frac; taken += (b - h[i]) * (dens ? dens[i] : 1) * binW[i]; }
      return taken;
    },
    takeMass(x, radius, mass) { return pile.takeColumns(col(x - radius), col(x + radius) + 1, mass); },
    shiftMass(i, j, mass) {
      if (!(mass > 0) || i === j || i < 0 || j < 0 || i >= o.n || j >= o.n) return 0;
      const room = Math.max(0, (cap[j] - h[j]) * binW[j]);
      const move = Math.min(mass, pile.colMass(i), room);
      if (!(move > 0)) return 0;
      const rhoI = dens ? dens[i] : 1;
      h[i] = Math.max(0, h[i] - move / (rhoI * binW[i]));
      if (dens) { const low = h[j] * dens[j] * binW[j]; h[j] = Math.min(cap[j], h[j] + move / binW[j]); if (h[j] > 1e-12) dens[j] = Math.min(3.5, (low + move) / (h[j] * binW[j])); }
      else h[j] = Math.min(cap[j], h[j] + move / binW[j]);
      return move;
    },
    giveMass(x, mass) {
      const i = col(x); const move = Math.min(mass, Math.max(0, (cap[i] - h[i]) * binW[i]));
      if (!(move > 0)) return 0;
      if (dens) { const low = h[i] * dens[i] * binW[i]; h[i] += move / binW[i]; dens[i] = Math.min(3.5, (low + move) / (h[i] * binW[i])); }
      else h[i] += move / binW[i];
      return move;
    },
    markCut() {}, stamp() { return false; },
    topAt(x) { const i = col(x); return base[i] - h[i]; },
    capAt(x) { return cap[col(x)]; }, floorAt(x) { return base[col(x)]; }, densityAt(x) { return dens ? dens[col(x)] : 1; }, duneAt(x) { return 0; },
    sum() { let s = 0; for (let i = 0; i < o.n; i++) s += pile.colMass(i); return s; },
    heights: h, capArr: cap, baseArr: base
  };
  return pile;
}
/* 迎风缓坡升到顶、背风陡坡（每列降 4px／列宽 3px＝tan 1.33 > 静止角）、下游平地接坡脚。 */
function steepFace(extra) {
  const n = 100, heights = new Array(n).fill(0);
  for (let i = 10; i <= 50; i++) heights[i] = 40 * (i - 10) / 40;          /* 缓坡 0→40（tan≈0.27） */
  for (let i = 51; i <= 62; i++) heights[i] = Math.max(0, 40 - 4 * (i - 50)); /* 陡坡 40→0（tan 1.33） */
  return fakePile(Object.assign({ n, x0: 0, x1: 300, heights }, extra || {}));
}
const xAt = (c) => (c + 0.5) * 3;
function makeCtx(piles, extra) {
  const regions = piles.map((p) => ({ x0: p.view().x0, x1: p.view().x1, role: p.view().role, raised: p.view().raised }));
  const calls = { powder: [], depositBelow: [], avalanche: [], impact: [] };
  const ctx = Object.assign({
    time: 0, wind: { x: 0, y: 0 }, tier: 1, piles, regions,
    spawnPowder: (x, y, vx, vy, n) => calls.powder.push([x, y, vx, vy, n]),
    depositBelow: (region, x, mass) => { calls.depositBelow.push([region, x, mass]); return mass; },
    avalanche: (kind, region, x, s) => calls.avalanche.push([kind, region, x, s]),
    impact: (region, x, depth) => calls.impact.push([region, x, depth])
  }, extra);
  ctx.calls = calls;
  return ctx;
}
function run(av, ctx, steps) {
  const seen = [];
  for (let i = 0; i < steps; i++) { ctx.time += 1 / 60; const ev = av.step(1 / 60, ctx); if (ev.length) seen.push(ev.map((e) => Object.assign({}, e))); }
  return seen;
}

test("静止角／动态角常量：滞回两阈值分开且动态角更小", () => {
  assert.ok(api.RAX_AVALANCHE_STATIC_TAN >= 0.99 && api.RAX_AVALANCHE_STATIC_TAN <= 1.45, "静止角在 tan 45°–55°：" + api.RAX_AVALANCHE_STATIC_TAN);
  assert.ok(api.RAX_AVALANCHE_DYNAMIC_TAN >= Math.tan(30 * Math.PI / 180) - 0.01 && api.RAX_AVALANCHE_DYNAMIC_TAN <= Math.tan(36 * Math.PI / 180) + 0.01, "动态停止角在 tan 30°–36°：" + api.RAX_AVALANCHE_DYNAMIC_TAN);
  assert.ok(api.RAX_AVALANCHE_DYNAMIC_TAN < api.RAX_AVALANCHE_STATIC_TAN, "滞回：动态 < 静止");
});

test("陡坡触发：notify 后接管区间出现、质量滑向下坡、坡脚堆高、触发点上游缓坡不动", () => {
  const pile = steepFace();
  const av = api.raxSnowAvalancheCreate({ rng: lcg(11) });
  const before = Float64Array.from(pile.heights), sum0 = pile.sum();
  av.notify("plow-dump", 0, xAt(55), 0.9);
  const ctx = makeCtx([pile]);
  const seen = run(av, ctx, 12);
  assert.ok(av.ranges(0) !== null, "接管后 ranges 非空");
  const r = av.ranges(0);
  assert.ok(r.length >= 2 && r[1] > r[0] && r[0] <= 55 && r[1] >= 56, "窗口盖住触发点附近：" + Array.from(r).join(","));
  assert.ok(av.list().length >= 1, "list 有活动雪崩");
  assert.equal(seen.some((batch) => batch.some((e) => e.type === "start")), true, "发了 start 事件");
  const seen2 = run(av, ctx, 800);
  seen.push(...seen2);
  assert.equal(av.activeCount(), 0, "有限步内 settle 退出活跃队列");
  assert.equal(av.ranges(0), null);
  assert.ok(seen.some((batch) => batch.some((e) => e.type === "settle")), "发了 settle 事件");
  /* 质量：守恒＋下坡＋坡脚 */
  assert.ok(Math.abs(pile.sum() - sum0) / Math.max(1, sum0) < 1e-9, "Σ列质量守恒：" + (pile.sum() - sum0));
  assert.ok(pile.heights[51] < before[51] - 5, "陡坡上的雪滑走了：" + before[51] + "→" + pile.heights[51]);
  let toe = 0; for (let i = 63; i <= 75; i++) toe += pile.heights[i];
  assert.ok(toe > 4, "坡脚堆高：" + toe.toFixed(1));
  for (let i = 0; i <= 45; i++) assert.ok(Math.abs(pile.heights[i] - before[i]) < 1e-9, "上游缓坡列 " + i + " 不动");
});

test("稳定缓坡不触发：有 notify 也不接管；陡坡没被触发也不自燃", () => {
  const n = 80, gentle = new Array(n).fill(0);
  for (let i = 0; i < n; i++) gentle[i] = 18 * i / n;   /* tan 0.225 缓坡 */
  const pile = fakePile({ n, x0: 0, x1: 240, heights: gentle });
  const av = api.raxSnowAvalancheCreate({ rng: lcg(5) });
  av.notify("snowfall", 0, xAt(40), 0.5);
  const ctx = makeCtx([pile]);
  const before = Float64Array.from(pile.heights);
  run(av, ctx, 60);
  assert.equal(av.ranges(0), null, "缓坡不接管");
  assert.equal(av.list().length, 0);
  assert.equal(av.activeCount(), 0);
  for (let i = 0; i < n; i++) assert.equal(pile.heights[i], before[i], "缓坡列不动");
  /* 陡坡但没被触发：不接管（不能自发雪崩） */
  const steep = steepFace();
  const av2 = api.raxSnowAvalancheCreate({ rng: lcg(6) });
  const ctx2 = makeCtx([steep]);
  const b2 = Float64Array.from(steep.heights);
  run(av2, ctx2, 120);
  assert.equal(av2.ranges(0), null, "陡坡无触发也不接管");
  for (let i = 0; i < steep.heights.length; i++) assert.equal(steep.heights[i], b2[i], "无触发时列不动");
});

test("局部传递：只有触发点附近的列变化，远处的雪原样", () => {
  const pile = steepFace();
  for (let i = 0; i <= 9; i++) pile.heights[i] = 6;
  for (let i = 90; i < 100; i++) pile.heights[i] = 6;
  const av = api.raxSnowAvalancheCreate({ rng: lcg(3) });
  av.notify("landing", 0, xAt(56), 1);
  const ctx = makeCtx([pile]);
  const before = Float64Array.from(pile.heights);
  run(av, ctx, 800);
  for (let i = 0; i <= 20; i++) assert.equal(pile.heights[i], before[i], "远处左列 " + i + " 不动");
  for (let i = 90; i < 100; i++) assert.equal(pile.heights[i], before[i], "远处右列 " + i + " 不动");
  assert.ok(pile.heights[55] < before[55], "触发点附近滑了");
});

test("左右镜像无方向偏置：镜像初值＋镜像触发得到逐列镜像的终态", () => {
  const a = steepFace(), b = fakePile({ n: 100, x0: 0, x1: 300, heights: steepFace().heights.slice().reverse() });
  const avA = api.raxSnowAvalancheCreate({ rng: lcg(21) }), avB = api.raxSnowAvalancheCreate({ rng: lcg(21) });
  avA.notify("plow-impact", 0, xAt(55), 0.9);
  avB.notify("plow-impact", 0, xAt(100 - 1 - 55), 0.9);
  const ctxA = makeCtx([a]), ctxB = makeCtx([b]);
  run(avA, ctxA, 900); run(avB, ctxB, 900);
  for (let i = 0; i < 100; i++) {
    assert.ok(Math.abs(a.heights[i] - b.heights[99 - i]) < 1e-9,
      "镜像列 " + i + "：" + a.heights[i].toFixed(6) + " vs " + b.heights[99 - i].toFixed(6));
  }
});

test("硬边界：滑到面端停住不越界；raised 台阶是挡墙（impact 事件、下层列不动）", () => {
  /* 面端：陡坡一直延伸到 x1，最后几列接住全部质量 */
  const n = 40, heights = new Array(n).fill(0);
  for (let i = 20; i < n; i++) heights[i] = Math.max(0, 60 - 3.2 * (i - 20));
  const end = fakePile({ n, x0: 0, x1: 120, heights });
  const avE = api.raxSnowAvalancheCreate({ rng: lcg(9) });
  avE.notify("plow-dump", 0, xAt(30), 0.9);
  const ctxE = makeCtx([end]);
  const sumE = end.sum();
  run(avE, ctxE, 900);
  assert.ok(Math.abs(end.sum() - sumE) / sumE < 1e-9, "面端场景质量守恒");
  assert.ok(end.heights[39] > 0.5, "质量堆在最末列：" + end.heights[39].toFixed(2));
  assert.equal(avE.activeCount(), 0, "到边界后停住并 settle");
  /* raised 台阶：base 在 col 60 抬升（挡墙），陡坡滑到台阶前停住 */
  const base = new Array(100).fill(260);
  for (let i = 0; i < 60; i++) base[i] = 200;
  const sh = new Array(100).fill(0);
  for (let i = 45; i <= 59; i++) sh[i] = Math.max(0, 44 - 3.2 * (i - 45));
  const shelf = fakePile({ n: 100, x0: 0, x1: 300, heights: sh, base, raised: { left: 180, right: 300, y: 200 } });
  const avS = api.raxSnowAvalancheCreate({ rng: lcg(10) });
  avS.notify("mouse-fast", 0, xAt(52), 1);
  const ctxS = makeCtx([shelf]);
  const b60 = Float64Array.from(shelf.heights.subarray(60));
  const seen = run(avS, ctxS, 900);
  for (let i = 60; i < 100; i++) assert.equal(shelf.heights[i], b60[i - 60], "台阶下层列 " + i + " 不动（雪体不穿承载面边界）");
  assert.equal(avS.activeCount(), 0, "撞墙后有限步 settle");
  void seen;
});

test("触发种类：雪檐脱落（cornice-break）与铲车卸雪（plow-dump）都能唤醒滑移", () => {
  for (const kind of ["cornice-break", "plow-dump", "landing", "snowfall", "mouse-fast", "plow-impact"]) {
    const pile = steepFace();
    const av = api.raxSnowAvalancheCreate({ rng: lcg(31) });
    av.notify(kind, 0, xAt(56), 0.8);
    const ctx = makeCtx([pile]);
    run(av, ctx, 30);
    assert.ok(av.ranges(0) !== null, kind + " 触发了滑移");
    run(av, ctx, 900);
    assert.equal(av.activeCount(), 0, kind + " 最终 settle");
  }
});

test("重复触发不叠加成风暴：同面活跃区不超过 maxActivePerSide（缺省 1）", () => {
  const pile = steepFace();
  const av = api.raxSnowAvalancheCreate({ rng: lcg(41) });
  const ctx = makeCtx([pile]);
  av.notify("plow-dump", 0, xAt(54), 0.9);
  run(av, ctx, 20);
  assert.equal(av.activeCount(), 1);
  for (let k = 0; k < 6; k++) { av.notify("mouse-fast", 0, xAt(56 + k), 1); run(av, ctx, 10); }
  assert.ok(av.activeCount() <= 1, "活跃区有界：" + av.activeCount());
  run(av, ctx, 900);
  assert.equal(av.activeCount(), 0, "最终全部 settle");
});

test("极端窄面：2 列／6 列的陡坡不崩不抛、质量守恒、能 settle", () => {
  for (const [n, hs] of [[2, [12, 0]], [6, [20, 16, 12, 8, 4, 0]]]) {
    const pile = fakePile({ n, x0: 0, x1: n * 3, heights: hs });
    const av = api.raxSnowAvalancheCreate({ rng: lcg(51) });
    av.notify("plow-dump", 0, (n / 2) * 3, 0.9);
    const ctx = makeCtx([pile]);
    const sum0 = pile.sum();
    let threw = null;
    try { run(av, ctx, 900); } catch (e) { threw = e; }
    assert.equal(threw, null, "n=" + n + " 不抛错" + (threw ? "：" + threw.message : ""));
    assert.ok(Math.abs(pile.sum() - sum0) / Math.max(1, sum0) < 1e-9, "n=" + n + " 质量守恒");
    assert.equal(av.activeCount(), 0, "n=" + n + " settle");
  }
});

test("静止零更新：无触发无活跃时 step 不改列、不叫 spawnPowder、事件与列表复用同一数组", () => {
  const pile = steepFace();
  const av = api.raxSnowAvalancheCreate({ rng: lcg(61) });
  const ctx = makeCtx([pile]);
  const before = Float64Array.from(pile.heights);
  const ev1 = av.step(1 / 60, ctx), ev2 = av.step(1 / 60, ctx);
  assert.equal(ev1, ev2, "事件数组复用");
  assert.equal(ev1.length, 0, "无事件");
  const l1 = av.list(), l2 = av.list();
  assert.equal(l1, l2, "列表数组复用");
  for (let i = 0; i < 240; i++) av.step(1 / 60, ctx);
  for (let i = 0; i < pile.heights.length; i++) assert.equal(pile.heights[i], before[i], "列 " + i + " 不动");
  assert.equal(ctx.calls.powder.length, 0, "不出粉雪");
  assert.equal(ctx.calls.avalanche.length, 0);
});

test("tier≥1 不出粉雪；tier 0 粉雪调用有界", () => {
  const t1 = steepFace(), t0 = steepFace();
  const av1 = api.raxSnowAvalancheCreate({ rng: lcg(71) });
  av1.notify("plow-dump", 0, xAt(55), 0.9);
  const ctx1 = makeCtx([t1]); ctx1.tier = 1;
  run(av1, ctx1, 900);
  assert.equal(ctx1.calls.powder.length, 0, "tier 1 全程无粉雪");
  const av0 = api.raxSnowAvalancheCreate({ rng: lcg(71) });
  av0.notify("plow-dump", 0, xAt(55), 0.9);
  const ctx0 = makeCtx([t0]); ctx0.tier = 0;
  run(av0, ctx0, 900);
  let grains = 0;
  for (const p of ctx0.calls.powder) grains += p[4];
  assert.ok(ctx0.calls.powder.length > 0 && grains <= 40, "tier 0 出粉雪但有界：" + ctx0.calls.powder.length + " 次／" + grains + " 粒");
});

test("确定性：同种子两次运行的列终态与事件序列完全一致", () => {
  const play = (seed) => {
    const pile = steepFace();
    const av = api.raxSnowAvalancheCreate({ rng: lcg(seed) });
    const ctx = makeCtx([pile]);
    const trace = [];
    av.notify("plow-dump", 0, xAt(55), 0.9);
    for (let i = 0; i < 600; i++) { ctx.time += 1 / 60; const ev = av.step(1 / 60, ctx); if (ev.length) trace.push(ev.map((e) => e.type + ":" + e.x.toFixed(2)).join("|")); }
    return { heights: Float64Array.from(pile.heights), trace, ranges: av.ranges(0) === null ? null : Array.from(av.ranges(0)) };
  };
  const a = play(81), b = play(81);
  for (let i = 0; i < 100; i++) assert.equal(a.heights[i], b.heights[i], "列 " + i + " 一致");
  assert.deepEqual(a.trace, b.trace, "事件序列一致");
  assert.deepEqual(a.ranges, b.ranges);
});

test("滑移过程可见：list 里 phase 演进 start→slide→settle，slabs 带 vx 移动、cracks 有裂口", () => {
  const pile = steepFace();
  const av = api.raxSnowAvalancheCreate({ rng: lcg(91) });
  av.notify("plow-dump", 0, xAt(55), 0.9);
  const ctx = makeCtx([pile]);
  const phases = new Set();
  let sawMovingSlab = false, sawCracks = false;
  for (let i = 0; i < 240; i++) {
    ctx.time += 1 / 60; av.step(1 / 60, ctx);
    if (i > 30 && av.activeCount() === 0) break;
    for (const a of av.list()) {
      phases.add(a.phase);
      assert.equal(typeof a.region, "number");
      assert.ok(a.intensity >= 0 && a.intensity <= 1, "intensity ∈ 0..1");
      if (a.cracks && a.cracks.n > 0) sawCracks = true;
      for (const s of a.slabs) if (Math.abs(s.vx) > 8 && s.h > 0.5) sawMovingSlab = true;
    }
  }
  assert.ok(phases.has("start") || phases.has("slide"), "看到 start／slide 相位：" + [...phases].join(","));
  assert.ok(sawMovingSlab, "有带速度的雪块");
  assert.ok(sawCracks, "有裂口标记");
  run(av, ctx, 900);
  assert.equal(av.list().length, 0, "settle 后 list 清空");
});

/* ── 绘制：两后端同一份几何 ── */
function miniGfx() {
  const opsOf = () => ({ ops: [], fills: [], strokes: [], clears: 0 });
  const gfx = { _s: opsOf(),
    clear() { this._s = opsOf(); this._s.clears++; return this; },
    moveTo(x, y) { this._s.ops.push(["m", x, y]); return this; },
    lineTo(x, y) { this._s.ops.push(["l", x, y]); return this; },
    quadraticCurveTo(cx, cy, x, y) { this._s.ops.push(["q", cx, cy, x, y]); return this; },
    closePath() { this._s.ops.push(["z"]); return this; },
    fill(o) { this._s.fills.push({ ops: this._s.ops.slice(), o }); this._s.ops = []; return this; },
    stroke(o) { this._s.strokes.push({ ops: this._s.ops.slice(), o }); this._s.ops = []; return this; } };
  return gfx;
}
function canvasRecorder() {
  const rec = { path: [], fills: [], strokes: [], clears: 0, globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1 };
  rec.ctx = {
    get globalAlpha() { return rec.globalAlpha; }, set globalAlpha(v) { rec.globalAlpha = v; },
    get fillStyle() { return rec.fillStyle; }, set fillStyle(v) { rec.fillStyle = v; },
    get strokeStyle() { return rec.strokeStyle; }, set strokeStyle(v) { rec.strokeStyle = v; },
    lineWidth: 1, lineCap: "butt",
    clearRect() { rec.clears++; },
    beginPath() { rec.path = []; },
    moveTo(x, y) { rec.path.push(["m", x, y]); }, lineTo(x, y) { rec.path.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { rec.path.push(["q", cx, cy, x, y]); }, closePath() { rec.path.push(["z"]); },
    fill() { rec.fills.push({ ops: rec.path.slice(), alpha: rec.globalAlpha, style: rec.fillStyle }); },
    stroke() { rec.strokes.push({ ops: rec.path.slice(), alpha: rec.globalAlpha, style: rec.strokeStyle }); }
  };
  return rec;
}
function activeList() {
  const pile = steepFace();
  const av = api.raxSnowAvalancheCreate({ rng: lcg(101) });
  av.notify("plow-dump", 0, xAt(55), 0.9);
  const ctx = makeCtx([pile]);
  run(av, ctx, 8);
  const list = av.list().slice();
  av.reset();
  return list;
}

test("绘制：空列表 clear 后返回 false 且不落任何绘图命令；有列表时两后端收到相同顶点", () => {
  const g0 = miniGfx();
  assert.equal(api.raxSnowAvalancheDraw(g0, [], { appearance: "dark", light: false, dpr: 2, clock: 0 }), false);
  assert.ok(g0._s.clears >= 1, "空列表也负责 clear");
  assert.equal(g0._s.fills.length + g0._s.strokes.length, 0, "空列表不画");
  assert.equal(api.raxSnowAvalancheDraw(g0, undefined, { appearance: "dark", light: false, dpr: 2, clock: 0 }), false);
  const c0 = canvasRecorder();
  assert.equal(api.raxSnowAvalancheDrawCanvas(c0.ctx, [], { light: false }), false);
  assert.equal(c0.fills.length + c0.strokes.length, 0, "Canvas 空列表不画");

  const list = activeList();
  const g = miniGfx();
  assert.equal(api.raxSnowAvalancheDraw(g, list, { appearance: "dark", light: false, dpr: 2, clock: 1.2 }), true, "画了返回 true");
  const gpuVerts = [];
  for (const f of g._s.fills) gpuVerts.push(...f.ops);
  for (const s of g._s.strokes) gpuVerts.push(...s.ops);
  assert.ok(g._s.fills.length >= 1, "GPU 有填充");
  const c = canvasRecorder();
  assert.equal(api.raxSnowAvalancheDrawCanvas(c.ctx, list, { light: false }), true, "Canvas 画了返回 true");
  const cvsVerts = [];
  for (const f of c.fills) cvsVerts.push(...f.ops);
  for (const s of c.strokes) cvsVerts.push(...s.ops);
  assert.deepEqual(cvsVerts, gpuVerts, "两后端路径顶点一致");
  assert.ok(gpuVerts.length > 4, "有实际路径命令：" + gpuVerts.length);
  for (const [, x] of gpuVerts.filter((v) => v.length >= 3)) assert.ok(Number.isFinite(x), "顶点有限");
  const pStub = { moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {} };
  assert.equal(api.raxSnowAvalanchePath(pStub, list[0], 0), pStub, "路径函数返回传入的 path（逐句调用、不链式）");
});
