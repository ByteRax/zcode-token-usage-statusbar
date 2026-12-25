"use strict";
/* SnowFX 5.2 R2 · 雪檐与局部断裂（28-cornice）：形成条件、质量转移（经 takeMass／takeColumns），
 * 渐进损伤与断裂、有界块体落地回填（giveMass／depositBelow）、二次雪崩触发、数量与活动断裂上限、
 * 低节拍维护、确定性、list 复用、两后端绘制。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(exported) {
  return new Function(["39-snow-display", "28-cornice"].map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")();
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const api = load(["raxSnowCorniceCreate", "raxSnowCornicePath", "raxSnowCorniceDraw", "raxSnowCorniceDrawCanvas",
  "RAX_CORNICE_TICK", "RAX_CORNICE_WIND_MIN"]);

/* ── 假 pile（与 29 测试同口径） ── */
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
    shiftMass(i, j, mass) { return 0; },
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
    heights: h, capArr: cap
  };
  return pile;
}
/* 平顶雪丘：cols 30..64 高 40，右缘 65..70 陡降到 0（tan 1.33），右侧平地。 */
function plateauFace(extra) {
  const n = 100, heights = new Array(n).fill(0);
  for (let i = 30; i <= 64; i++) heights[i] = 40;
  for (let i = 65; i <= 70; i++) heights[i] = Math.max(0, 40 - 6.6 * (i - 64));
  return fakePile(Object.assign({ n, x0: 0, x1: 300, heights }, extra || {}));
}
const xAt = (c) => (c + 0.5) * 3;
function makeCtx(piles, extra) {
  const regions = piles.map((p) => ({ x0: p.view().x0, x1: p.view().x1, role: p.view().role, raised: p.view().raised }));
  const calls = { powder: [], depositBelow: [], avalanche: [], impact: [] };
  const ctx = Object.assign({
    time: 0, wind: { x: 90, y: 0 }, tier: 1, piles, regions,
    spawnPowder: (x, y, vx, vy, n) => calls.powder.push([x, y, vx, vy, n]),
    depositBelow: (region, x, mass) => { calls.depositBelow.push([region, x, mass]); return mass; },
    avalanche: (kind, region, x, s) => calls.avalanche.push([kind, region, x, s]),
    impact: (region, x, depth) => calls.impact.push([region, x, depth])
  }, extra);
  ctx.calls = calls;
  return ctx;
}
function run(co, ctx, steps, onStep) {
  const seen = [];
  for (let i = 0; i < steps; i++) {
    ctx.time += 1 / 60;
    const ev = co.step(1 / 60, ctx);
    if (ev.length) seen.push(ev.map((e) => Object.assign({}, e)));
    if (onStep) onStep(i);
  }
  return seen;
}
const eventsFlat = (seen) => seen.reduce((acc, batch) => acc.concat(batch), []);
const blocksOf = (c) => c.blocks.filter((b) => b.r > 0.2);
function dumpList(co) {
  return co.list().map((c) => ({ id: c.id, side: c.side, state: c.state, x: Math.round(c.x * 100) / 100, dir: c.dir,
    length: Math.round(c.length * 1000) / 1000, thickness: c.thickness, mass: Math.round(c.mass * 100000) / 100000,
    density: c.density, strength: c.strength, damage: Math.round(c.damage * 100000) / 100000, age: Math.round(c.age * 1000) / 1000,
    blocks: blocksOf(c).length }));
}

test("常量：维护节拍与起风阈值导出供测试对账", () => {
  assert.equal(api.RAX_CORNICE_TICK, 15, "稳定雪檐每 15 物理步维护一次");
  assert.ok(api.RAX_CORNICE_WIND_MIN > 0 && api.RAX_CORNICE_WIND_MIN < 60, "起风阈值合理：" + api.RAX_CORNICE_WIND_MIN);
});

test("形成条件：无风／无雪／坡缓不出现；风＋陡肩＋有雪出现 4–10px 自然雪舌；输入框端成 ledge 檐", () => {
  /* 无风：同一个陡肩，calm 风不形成 */
  const calm = plateauFace();
  const coC = api.raxSnowCorniceCreate({ rng: lcg(11) });
  const ctxC = makeCtx([calm], { wind: null });
  coC.notify("mouse-fast", 0, xAt(62), 0.3);
  run(coC, ctxC, 90);
  assert.equal(coC.list().length, 0, "无风不形成");
  assert.equal(coC.totalMass(), 0, "无风没有质量被转移");
  /* 无雪：风有、坡上没雪 */
  const bare = plateauFace();
  for (let i = 0; i < 100; i++) bare.heights[i] = 0;
  const coB = api.raxSnowCorniceCreate({ rng: lcg(12) });
  const ctxB = makeCtx([bare]);
  coB.notify("mouse-fast", 0, xAt(62), 0.3);
  run(coB, ctxB, 90);
  assert.equal(coB.list().length, 0, "无雪不形成");
  /* 坡缓：只有 tan 0.3 的缓坡 */
  const soft = fakePile({ n: 100, x0: 0, x1: 300, heights: new Array(100).fill(0).map((_, i) => 12 * i / 100) });
  const coS = api.raxSnowCorniceCreate({ rng: lcg(13) });
  const ctxS = makeCtx([soft]);
  coS.notify("mouse-fast", 0, xAt(70), 0.3);
  run(coS, ctxS, 90);
  assert.equal(coS.list().length, 0, "坡缓不形成");
  /* 风＋陡肩＋有雪：出现短雪舌 */
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(14) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 12);   /* 只走到第一次维护拍之前：长度＝初始雪舌，还没长过 */
  const list = co.list();
  assert.equal(list.length, 1, "形成了 1 个雪檐");
  assert.equal(list[0].side, "right", "背风侧（风向东）在右肩");
  assert.equal(list[0].dir, 1);
  assert.ok(list[0].length >= 4 && list[0].length <= 10, "初期 4–10px：" + list[0].length.toFixed(2));
  assert.equal(list[0].state, "attached");
  assert.ok(list[0].thickness >= 2.5 && list[0].thickness <= 12, "厚度取自当地雪厚");
  assert.ok(list[0].y < 200 && list[0].y > 150, "锚点在雪面顶附近（base−h）：" + list[0].y.toFixed(1));
  /* 输入框（composer）端部：风沿卡片吹向端头，端头最后一段有雪 → ledge 檐 */
  const card = fakePile({ n: 100, x0: 0, x1: 300, role: "composer", heights: (() => {
    const h = new Array(100).fill(0);
    for (let i = 20; i <= 94; i++) h[i] = 12;
    return h;
  })() });
  const coL = api.raxSnowCorniceCreate({ rng: lcg(15) });
  const ctxL = makeCtx([card]);
  coL.notify("mouse-fast", 0, xAt(90), 0.3);
  run(coL, ctxL, 12);
  const ll = coL.list();
  assert.equal(ll.length, 1, "输入框端形成檐");
  assert.equal(ll[0].side, "ledge", "composer 上的檐记为 ledge");
  assert.equal(ll[0].dir, 1, "风向东、檐悬出右端");
  assert.ok(ll[0].length >= 2.5 && ll[0].length <= 10, "长度合理：" + ll[0].length.toFixed(2));
});

test("质量转移：支撑列质量减少量＝雪檐质量（totalMass 对账到 1e-9）", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(21) });
  const ctx = makeCtx([pile]);
  const sum0 = pile.sum();
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 12);
  assert.equal(co.list().length, 1);
  assert.ok(Math.abs((sum0 - pile.sum()) - co.totalMass()) < 1e-9,
    "pile 少了 " + (sum0 - pile.sum()).toFixed(6) + "，雪檐记了 " + co.totalMass().toFixed(6));
});

test("生长走低节拍：稳定雪檐的长度只在 tick（每 15 步）变化，其余步不动", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(31) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 45);
  assert.equal(co.list().length, 1, "雪檐在场");
  const lens = [];
  run(co, ctx, 32, () => { const l = co.list(); lens.push(l.length ? l[0].length : -1); });
  let changes = 0;
  for (let i = 1; i < lens.length; i++) if (lens[i] !== lens[i - 1]) changes++;
  assert.equal(changes, Math.floor(32 / api.RAX_CORNICE_TICK), "32 步恰推进 " + Math.floor(32 / api.RAX_CORNICE_TICK) + " 次，实际 " + changes);
});

test("load 过高断裂：长过安全长度后渐进断裂（damage 渐进，不瞬间塌）", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(41) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  const dmgTrace = [];
  let states = new Set();
  run(co, ctx, 700, () => {
    const l = co.list();
    if (l.length) { dmgTrace.push(l[0].damage); states.add(l[0].state); }
  });
  assert.ok(states.has("falling") || states.has("breaking") || states.has("detaching"), "走到了断裂：" + [...states].join(","));
  assert.ok(states.has("stressed") || states.has("cracking"), "中间有 stressed／cracking 过渡：" + [...states].join(","));
  /* 渐进：相邻两个 tick 的 damage 增量有界（不能一拍跳满） */
  let maxJump = 0;
  for (let i = 1; i < dmgTrace.length; i++) maxJump = Math.max(maxJump, dmgTrace[i] - dmgTrace[i - 1]);
  assert.ok(maxJump <= 0.55, "damage 渐进（每拍 ≤0.55）：" + maxJump.toFixed(2));
  run(co, ctx, 400);
  assert.ok(co.totalMass() < 1e-6, "断裂落地后雪檐账归零：" + co.totalMass());
});

test("支撑被侵蚀断裂：支撑列的雪被取走后雪檐跟进垮落", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(51) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 45);
  const entry = co.list()[0];
  assert.ok(entry.supportRange && entry.supportRange[1] > entry.supportRange[0], "list 带 supportRange");
  pile.takeColumns(entry.supportRange[0], entry.supportRange[1] + 1, 1e9);   /* 掏空支撑 */
  const seen = run(co, ctx, 600);
  const types = eventsFlat(seen).map((e) => e.type);
  assert.ok(types.includes("break"), "发了 break 事件");
  run(co, ctx, 400);
  assert.ok(co.totalMass() < 1e-6, "垮落质量全部落地");
});

test("触发类型：mouse-fast／landing／plow-impact 都能把 damage 推到断裂", () => {
  for (const kind of ["mouse-fast", "landing", "plow-impact"]) {
    const pile = plateauFace();
    const co = api.raxSnowCorniceCreate({ rng: lcg(61) });
    const ctx = makeCtx([pile]);
    co.notify("mouse-fast", 0, xAt(62), 0.3);
    run(co, ctx, 45);
    for (let k = 0; k < 8; k++) { co.notify(kind, 0, xAt(63), 1); run(co, ctx, 15); }
    run(co, ctx, 500);
    assert.ok(co.list().length === 0 || co.list().every((c) => c.state === "deposited" || c.damage >= 1),
      kind + " 触发了断裂链（剩余：" + dumpList(co).map((c) => c.state).join(",") + "）");
  }
});

test("小雪檐断裂：blocks ≤4、tier0 少量雪粉、落地回填（giveMass 接受量＝块体质量、无 lost）", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(71) });
  const ctx = makeCtx([pile]);
  ctx.tier = 0;
  const sum0 = pile.sum();
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 12);
  const m0 = co.totalMass();
  assert.ok(m0 > 0 && m0 < 120, "小雪檐质量：" + m0.toFixed(1));
  ctx.wind = null;   /* 关风：不再生长、断裂后也不自动重建，场景收干净 */
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 6);   /* 维护拍结算 0.35 → stressed */
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 2);   /* stressed 每步结算 → 0.70 */
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 2);   /* → 1.05，断裂 */
  let maxBlocks = 0;
  run(co, ctx, 900, () => { for (const c of co.list()) maxBlocks = Math.max(maxBlocks, blocksOf(c).length); });
  assert.ok(maxBlocks >= 1 && maxBlocks <= 4, "块体有界：" + maxBlocks);
  assert.ok(ctx.calls.powder.length >= 1 && ctx.calls.powder.length <= 12, "tier0 雪粉有界：" + ctx.calls.powder.length);
  assert.ok(co.totalMass() < 1e-6, "全部落地");
  assert.ok(Math.abs(pile.sum() - sum0) / sum0 < 1e-9, "质量守恒：雪檐取走的质量全数回到 pile（" + (pile.sum() - sum0).toFixed(9) + "）");
  assert.equal(ctx.calls.avalanche.length, 0, "小雪檐不触发二次雪崩");
});

test("大雪檐断裂：2–5 块、落地回填、impact 压实、ctx.avalanche 二次触发", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(81) });
  const ctx = makeCtx([pile]);
  const sum0 = pile.sum();   /* 形成前记账：断裂落地后 Σ列质量应还原 */
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  let entry = null;
  for (let i = 0; i < 600 && !entry; i++) {
    ctx.time += 1 / 60; co.step(1 / 60, ctx);
    const l = co.list();
    if (l.length && l[0].mass >= 200) entry = l[0];
  }
  assert.ok(entry, "长成了大雪檐（质量 ≥ 200）");
  assert.ok(entry.state === "attached" || entry.state === "stressed", "在它垮掉之前逮到了：" + entry.state);
  ctx.wind = null;   /* 关风：断裂后不自动重建 */
  co.notify("mouse-fast", 0, xAt(63), 1);   /* 一记重击＋超载推进，送它断 */
  let maxBlocks = 0;
  run(co, ctx, 900, () => { for (const c of co.list()) maxBlocks = Math.max(maxBlocks, blocksOf(c).length); });
  assert.ok(maxBlocks >= 2 && maxBlocks <= 5, "大块 2–5 块：" + maxBlocks);
  assert.ok(co.totalMass() < 1e-6, "全部落地");
  assert.ok(Math.abs(pile.sum() - sum0) / sum0 < 1e-9, "质量守恒");
  assert.ok(ctx.calls.impact.length >= 2, "落地冲击压实被调用：" + ctx.calls.impact.length);
  assert.equal(ctx.calls.avalanche.length, 1, "二次雪崩触发一次");
  assert.equal(ctx.calls.avalanche[0][0], "cornice-break");
  assert.equal(ctx.calls.avalanche[0][1], 0, "region 对");
});

test("接不住的质量：giveMass／depositBelow 全拒收 → lost 事件如报、质量不凭空消失", () => {
  /* 容量钉死＝现有雪厚：giveMass 一口接不住；下层面也满（depositBelow 拒收）→ 全部记 lost */
  const n = 100, hs = new Array(n).fill(0);
  for (let i = 30; i <= 64; i++) hs[i] = 40;
  for (let i = 65; i <= 70; i++) hs[i] = Math.max(0, 40 - 6.6 * (i - 64));
  const pile = fakePile({ n, x0: 0, x1: 300, heights: hs, cap: hs.slice() });
  const co = api.raxSnowCorniceCreate({ rng: lcg(91) });
  const ctx = makeCtx([pile]);
  ctx.depositBelow = (region, x, mass) => { ctx.calls.depositBelow.push([region, x, mass]); return 0; };   /* 下层面满：全拒收 */
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 12);
  const m0 = co.totalMass();
  assert.ok(m0 > 0, "雪檐已形成");
  ctx.wind = null;   /* 关风：只断这一次 */
  /* SnowFX 5.2 R2 复核二：生长取雪改成迎风宽窗的风蚀后，锚点下风向几列也被削出余量，块体落回时 giveMass 会接到一部分。
   * 本用例要验的是「giveMass／depositBelow 全拒收时质量如报 lost、不凭空消失」——按标题把拒收钉死。 */
  pile.giveMass = () => 0;
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 6);
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 2);
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 2);
  const seen = run(co, ctx, 900);
  const lost = eventsFlat(seen).filter((e) => e.type === "lost");
  assert.ok(lost.length >= 1, "有 lost 事件");
  const lostSum = lost.reduce((s, e) => s + e.mass, 0);
  assert.ok(Math.abs(lostSum - m0) / m0 < 1e-6, "lost 总量＝雪檐质量：" + lostSum.toFixed(3) + " vs " + m0.toFixed(3));
  assert.ok(co.totalMass() < 1e-6, "雪檐账清零（主代理把 lost 记 retired）");
});

test("数量上限与活动断裂上限：maxPerSide 卡同侧个数，maxActiveBreaks 卡同时垮落数", () => {
  /* 两个陡肩（左肩 + 右肩）＋ maxPerSide=1：只能形成 1 个 */
  const two = fakePile({ n: 120, x0: 0, x1: 360, heights: (() => {
    const h = new Array(120).fill(0);
    for (let i = 20; i <= 44; i++) h[i] = 40;
    for (let i = 45; i <= 50; i++) h[i] = Math.max(0, 40 - 6.6 * (i - 44));
    for (let i = 70; i <= 94; i++) h[i] = 40;
    for (let i = 95; i <= 100; i++) h[i] = Math.max(0, 40 - 6.6 * (i - 94));
    return h;
  })() });
  const co1 = api.raxSnowCorniceCreate({ rng: lcg(101), maxPerSide: 1 });
  const ctx1 = makeCtx([two]);
  co1.notify("mouse-fast", 0, xAt(48), 0.3);
  co1.notify("mouse-fast", 0, xAt(98), 0.3);
  run(co1, ctx1, 45);
  assert.equal(co1.list().length, 1, "maxPerSide=1 只留 1 个");
  /* 活动断裂上限：两个雪檐同时打满 damage，只有 1 个先进 falling */
  const two2 = fakePile({ n: 120, x0: 0, x1: 360, heights: (() => {
    const h = new Array(120).fill(0);
    for (let i = 20; i <= 44; i++) h[i] = 40;
    for (let i = 45; i <= 50; i++) h[i] = Math.max(0, 40 - 6.6 * (i - 44));
    for (let i = 70; i <= 94; i++) h[i] = 40;
    for (let i = 95; i <= 100; i++) h[i] = Math.max(0, 40 - 6.6 * (i - 94));
    return h;
  })() });
  const co2 = api.raxSnowCorniceCreate({ rng: lcg(102), maxPerSide: 2, maxActiveBreaks: 1 });
  const ctx2 = makeCtx([two2]);
  co2.notify("mouse-fast", 0, xAt(48), 0.3);
  co2.notify("mouse-fast", 0, xAt(98), 0.3);
  run(co2, ctx2, 45);
  assert.equal(co2.list().length, 2, "maxPerSide=2 两个都在");
  let fallingWhileOtherWaiting = false;
  run(co2, ctx2, 900, () => {
    const l = co2.list();
    const act = l.filter((c) => c.state === "detaching" || c.state === "falling" || c.state === "breaking");
    if (act.length > 1) fallingWhileOtherWaiting = true;
  });
  assert.equal(fallingWhileOtherWaiting, false, "活动断裂数从不超过 1");
  ctx2.wind = null;   /* 关风排水：不再形成新的檐，等在途的全部落地 */
  run(co2, ctx2, 400);
  assert.ok(co2.totalMass() < 1e-6, "最终全部落地");
});

test("确定性：同种子两次运行的 list 轨迹完全一致", () => {
  const play = (seed) => {
    const pile = plateauFace();
    const co = api.raxSnowCorniceCreate({ rng: lcg(seed) });
    const ctx = makeCtx([pile]);
    const trace = [];
    co.notify("mouse-fast", 0, xAt(62), 0.3);
    for (let i = 0; i < 600; i++) {
      ctx.time += 1 / 60;
      const ev = co.step(1 / 60, ctx);
      if (i % 30 === 0) trace.push(JSON.stringify(dumpList(co)) + "|" + ev.map((e) => e.type).join(","));
    }
    return { trace, total: co.totalMass(), sums: pile.sum() };
  };
  const a = play(111), b = play(111);
  assert.deepEqual(a.trace, b.trace, "轨迹一致");
  assert.equal(a.total, b.total, "totalMass 一致");
  assert.equal(a.sums, b.sums, "pile 终态一致");
});

test("list 对象复用：两次 list() 返回同一数组、同一元素对象；reset 清空", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(121) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 45);
  const l1 = co.list(), l2 = co.list();
  assert.equal(l1, l2, "同一数组");
  assert.equal(l1[0], l2[0], "同一元素对象");
  co.notify("mouse-fast", 0, xAt(63), 1);
  run(co, ctx, 16);
  assert.equal(co.list(), l1, "对象仍然复用");
  co.reset();
  assert.equal(co.list().length, 0, "reset 清空");
  assert.equal(co.totalMass(), 0, "reset 清账");
});

/* ── 绘制 ── */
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

test("绘制：空列表 clear 后返回 false；有列表时两后端路径顶点一致、part 0/1/2 各有命令", () => {
  const pile = plateauFace();
  const co = api.raxSnowCorniceCreate({ rng: lcg(131) });
  const ctx = makeCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  run(co, ctx, 45);
  co.notify("mouse-fast", 0, xAt(63), 1);   /* 弄出裂纹 */
  run(co, ctx, 32);
  const list = co.list().slice();
  assert.ok(list.length >= 1, "有雪檐可画");

  const g0 = miniGfx();
  assert.equal(api.raxSnowCorniceDraw(g0, [], { appearance: "dark", light: false, dpr: 2, clock: 0 }), false);
  assert.ok(g0._s.clears >= 1, "空列表也负责 clear");
  assert.equal(g0._s.fills.length + g0._s.strokes.length, 0, "空列表不画");
  const c0 = canvasRecorder();
  assert.equal(api.raxSnowCorniceDrawCanvas(c0.ctx, [], { light: false }), false);
  assert.equal(c0.fills.length + c0.strokes.length, 0);

  const g = miniGfx();
  assert.equal(api.raxSnowCorniceDraw(g, list, { appearance: "dark", light: false, dpr: 2, clock: 1 }), true);
  assert.ok(g._s.fills.length >= 2, "雪檐体＋顶部高光至少两笔填充");
  const gpuVerts = [];
  for (const f of g._s.fills) gpuVerts.push(...f.ops);
  for (const s of g._s.strokes) gpuVerts.push(...s.ops);
  const c = canvasRecorder();
  assert.equal(api.raxSnowCorniceDrawCanvas(c.ctx, list, { light: false }), true);
  const cvsVerts = [];
  for (const f of c.fills) cvsVerts.push(...f.ops);
  for (const s of c.strokes) cvsVerts.push(...s.ops);
  assert.deepEqual(cvsVerts, gpuVerts, "两后端路径顶点一致");
  assert.ok(gpuVerts.length > 6, "有实际路径命令：" + gpuVerts.length);
  /* part 0 是闭合体 */
  const rec = { ops: [] };
  const p = { moveTo(x, y) { rec.ops.push(["m", x, y]); }, lineTo(x, y) { rec.ops.push(["l", x, y]); }, quadraticCurveTo(cx, cy, x, y) { rec.ops.push(["q", cx, cy, x, y]); }, closePath() { rec.ops.push(["z"]); } };
  api.raxSnowCornicePath(p, list[0], 0);
  assert.equal(rec.ops[rec.ops.length - 1][0], "z", "part 0 闭合");
  assert.ok(rec.ops.length >= 4, "part 0 有几何");
  /* 深浅两套外观都画且颜色不同 */
  const gl = miniGfx();
  api.raxSnowCorniceDraw(gl, list, { appearance: "light", light: true, dpr: 2, clock: 1 });
  assert.equal(gl === g, false);
  const darkBody = g._s.fills[0].o.color, lightBody = gl._s.fills[0].o.color;
  assert.notEqual(darkBody, lightBody, "深浅配色不同");
});
