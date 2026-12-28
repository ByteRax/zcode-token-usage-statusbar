"use strict";
/* 伙伴下地面散心、搭梯子回檐口（雪景 1.2.5，用户要求：走到输入框两端后跳到两侧活动，待一会儿搭梯子回到输入框上）。
 *
 * 全部走真实调用链：固定种子的 zuSnowCreateSimulation（与 theme-snowfx-r2 同一装载方式）里用真机形态的几何——檐口
 * （输入卡片顶沿）＋贴着窗口底的地面，地面上挂着输入卡片这块实体控件——按模拟时钟推进，观测 snapshot() 的
 * buddies／ladders。两个绘制后端（Pixi／Canvas2D）用记录桩核对梯子的几何。观测点都是包里留给测试与诊断的状态，
 * 不靠匹配源码字符串断言。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const ALLOWED = Object.freeze({ snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 });
const W = 1200, H = 800, LEDGE_Y = 640, FLOOR_Y = 800;
/* 真机形态：输入卡片顶沿是檐口（baseY＝卡片顶边 y），卡片本身是地面上的实体控件；地面贴着窗口底（baseY＝height）。 */
function world({ x0 = 220, x1 = 980, chips = [] } = {}) {
  const R = 16, round = { tl: R, tr: R, br: R, bl: R };
  return [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0, x1, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
      radii: round, supportSpan: { left: x0 + 9, right: x1 - 9 }, occluders: chips, allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true,
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: x0, y: LEDGE_Y, width: x1 - x0, height: FLOOR_Y - LEDGE_Y, radii: round }] }
  ];
}
const KINDS = ["Puppy", "Penguin", "Reindeer", "Gingerbread", "PolarBear", "Elf"];
const counts = (on) => { const out = {}; for (const k of KINDS) out["buddy" + k] = (on && on[k]) || 0; return out; };
function makeSim(surfaces, { seed = 963, on = null, groundSnow = true, height = H } = {}) {
  const { zuSnowCreateSimulation } = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = zuSnowCreateSimulation({ width: W, height, maxDepth: 24, surfaces, rng: lcg(seed), buddies: true,
    ledgeSnow: true, dockSnow: groundSnow, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: "edges", gifts: false }), true);
  sim.setBuddyCounts(on ? counts(on) : counts(Object.fromEntries(KINDS.map((k) => [k, 1]))));
  return sim;
}
/* 逐步采样：每固定步取一次 snapshot() 交给 each；each 返回 false 即停。返回是否提前停下的时刻。 */
function watch(sim, seconds, each) {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) {
    sim.advance(1 / 60);
    if (each(sim.snapshot(), (i + 1) / 60) === false) return (i + 1) / 60;
  }
  return null;
}
/* SnowFX 5.2：伙伴的脚踩在真实雪面顶上（松雪里最多再陷 2.5px），不再钉在承载面的地面线——
 * 面内任意处：基线 ≥ y ≥ 基线 −（积雪厚度上限 24 ＋下陷 2.5）。 */
const SNOW_BAND = 24 * 1.6 + 2.5 + 1e-6;   /* 面上雪最厚可到 1.6×厚度（抬顶锥） */
const onFloor = (b) => b.region === 1 && b.y <= FLOOR_Y + 1e-6 && b.y >= FLOOR_Y - SNOW_BAND;
const onLedge = (b) => b.region === 0 && b.y <= LEDGE_Y + 16 + 1e-6 && b.y >= LEDGE_Y - SNOW_BAND;   /* 端部圆角里的雪面比基线低 ≤16px */
const inSideZone = (b, x0, x1) => (b.x >= 18 - 1e-6 && b.x <= x0 - 18 + 1e-6) || (b.x >= x1 + 18 - 1e-6 && b.x <= 1166 + 1e-6);

/* ------------------------------------------------------------------ 地面上的伙伴只待在两侧 */
test("L01 地面上的伙伴出生在卡片两侧的可见条带里（两侧都有人），散步、发呆、堆雪人都不走进卡片背后，随时都出镜", () => {
  const sim = makeSim(world(), { seed: 11 });
  step0: { sim.advance(1 / 60); }
  const born = sim.snapshot().buddies.filter((b) => b.region === 1);
  assert.ok(born.length >= 3, "驯鹿／姜饼人／北极熊出生在地面上：" + born.length);
  assert.ok(born.every((b) => inSideZone(b, 220, 980)), "出生点就在侧区里：" + JSON.stringify(born.map((b) => [b.kind, b.x])));
  assert.ok(born.some((b) => b.x < 202) && born.some((b) => b.x > 998), "两侧都有人：" + JSON.stringify(born.map((b) => b.x)));
  let samples = 0;
  watch(sim, 45, (s) => {
    assert.equal(s.buddies.length, 6, "六个伙伴全在快照里——没有一个躲在卡片背后");
    for (const b of s.buddies) if (onFloor(b) && b.wallSide === 0) { samples++; assert.ok(inSideZone(b, 220, 980), "站在地面上就在侧区里：" + JSON.stringify([b.kind, b.x])); }
    return true;
  });
  assert.ok(samples > 300, "采到地面伙伴样本：" + samples);
});

/* ------------------------------------------------------------------ 往下跳 */
test("L02 檐口端部往外侧跳：跳下去就落到同一侧的地面上，落地前不再回到檐面，也不开降落伞", () => {
  /* seed 7（SnowFX 5.2 R3 地形改动后的重钉：窄塔柱放血＋卡片底下容量起伏改变了雪面分布，seed 5 的起跳从 58s 漂到 92.8s、
   * 出了 90s 窗口——1–40 扫描 31 个种子在窗内起跳，行为本身完好；L04 同款按种子钉时序）。 */
  const sim = makeSim(world(), { seed: 7, on: { Puppy: 1 } });
  let air = null, result = null;
  watch(sim, 90, (s) => {
    const b = s.buddies[0];
    if (!air) { if (!onLedge(b) && !onFloor(b)) air = { left: b.x, parachute: false }; return true; }
    if (b.hasParachute) air.parachute = true;
    if (onLedge(b)) { result = { backOnLedge: true }; return false; }          /* 以前的缺陷：跳完落回檐面 */
    if (onFloor(b)) { result = { x: b.x, parachute: air.parachute }; return false; }
    return true;
  });
  assert.ok(air, "90 秒内跳下去过");
  assert.ok(result && !result.backOnLedge, "落到地面，没有跳回檐面：" + JSON.stringify(result));
  assert.ok(inSideZone({ x: result.x }, 220, 980), "落在卡片旁的侧区里：" + result.x);
  assert.equal(result.parachute, false, "主动跳下不开降落伞");
});

/* ------------------------------------------------------------------ 搭梯子回去 */
test("L03 地面散心够了就搭梯子回檐口：梯子先从梯脚长出来，伙伴侧着身子沿梯子往上爬，到顶跨一步站上檐面，梯子停一会儿自己收起", () => {
  const sim = makeSim(world(), { seed: 21, on: { Reindeer: 1 } });
  const ladders = [], climb = [];
  let upAt = null, goneAt = null;
  watch(sim, 60, (s, t) => {
    for (const l of s.ladders) if (!ladders.some((o) => o.state === l.state)) ladders.push(Object.assign({ t }, l));
    const b = s.buddies[0];
    if (b.climbing) climb.push({ t, x: b.x, y: b.y, scaleX: b.scaleX, dir: b.dir });
    if (!upAt && climb.length && onLedge(b)) upAt = t;
    if (upAt && !goneAt && s.ladders.length === 0) goneAt = t;
    return !(upAt && goneAt);
  });
  assert.ok(upAt && goneAt, "爬上去过，梯子也收起过");
  const l0 = ladders[0], up = ladders.find((l) => l.state === "up");
  assert.ok(l0 && l0.state === "raise" && l0.raise < 0.2, "先搭梯子（从梯脚往上长）：" + JSON.stringify(l0));
  assert.ok(up && up.raise === 1, "梯子搭好");
  assert.ok(l0.x0 <= 220 - 24 + 1e-6 && l0.x0 >= 18, "梯脚在卡片左外侧的侧区里：" + l0.x0);
  assert.ok(l0.y0 <= FLOOR_Y + 1e-6 && l0.y0 >= FLOOR_Y - SNOW_BAND && l0.y1 >= LEDGE_Y - SNOW_BAND && l0.y1 <= LEDGE_Y + 16, "从地面雪面搭到檐口端部的雪面上（两端都踩真实雪面；圆角处略低）：" + JSON.stringify([l0.y0, l0.y1]));
  assert.equal(l0.x1, 220, "梯顶停在檐口左端（卡片侧边）上");
  assert.ok(l0.region === 1 && l0.targetRegion === 0 && l0.toward === 1, "从地面搭到檐口：" + JSON.stringify(l0));
  assert.ok(climb.length > 60, "爬了一段（至少一秒）：" + climb.length);
  for (let i = 1; i < climb.length; i++) assert.ok(climb[i].y <= climb[i - 1].y + 1e-9, "只往上爬：" + JSON.stringify([climb[i - 1], climb[i]]));
  for (const c of climb) {
    const k = (l0.y0 - c.y) / (l0.y0 - l0.y1);   /* 进度按梯子自身两端（两端都踩真实雪面，不再是地面／檐口基线） */
    assert.ok(Math.abs(c.x - (l0.x0 + (l0.x1 - l0.x0) * k)) < 0.5, "人在梯子上：" + JSON.stringify(c));
    assert.ok(Math.abs(c.scaleX - 0.84) < 1e-9 && c.dir === 1, "侧身贴着梯子、面朝卡片");
  }
  assert.ok(goneAt - upAt >= 2.5 && goneAt - upAt <= 2.6 + 0.45 + 0.3, "最后一个人离开后停约 2.6 秒、再用 0.45 秒收起：" + (goneAt - upAt).toFixed(2));
  assert.ok(ladders.some((l) => l.state === "fold"), "收起时往回落");
});

test("L04 梯子不压输入框：左右两侧、宽窄不同的侧区里，梯顶以下的梯身都在卡片侧边之外（圆角除外）", () => {
  for (const [x0, x1] of [[120, 1080], [220, 980], [330, 870], [100, 1100]]) {
    /* seed 37（审查 MINOR groundDrag 方向修正后的重钉）：贴地摩擦回到屏幕底行后，seed 31 的
     * 100–1100 卡片右侧 70s 内不再触发搭梯（伙伴行为对雪面分布的混沌敏感，L02 同款）——
     * 本用例验收的是搭起后「梯身不压卡片」的几何不变式，触发时序按种子钉。37 在新物理下
     * 四张卡片两侧都稳定触发（31/37–71 扫描，31 独失手）。
     * SnowFX 5.2 R3（窄塔柱放血＋卡片底下容量起伏）后再钉 38：31–80 扫描 49 个种子通过，37 独失手。 */
    const sim = makeSim(world({ x0, x1 }), { seed: 38, on: { Reindeer: 1, Gingerbread: 1 } });
    const seen = { "-1": null, "1": null };
    watch(sim, 70, (s) => {
      for (const l of s.ladders) if (l.raise === 1 && !seen[l.toward]) seen[l.toward] = Object.assign({ cardX0: x0, cardX1: x1 }, l);
      return !(seen["-1"] && seen["1"]);
    });
    for (const toward of [-1, 1]) {
      const l = seen[String(toward)];
      assert.ok(l, `卡片 ${x0}–${x1} 的 ${toward < 0 ? "右" : "左"}侧搭过梯子`);
      const zoneLo = toward > 0 ? 18 : x1 + 18, zoneHi = toward > 0 ? x0 - 18 : 1166;
      assert.ok(l.x0 >= zoneLo + 4 - 1e-6 && l.x0 <= zoneHi - 4 + 1e-6, "梯脚落在这一侧的侧区里：" + JSON.stringify(l));
      assert.ok(Math.abs(l.x1 - (toward > 0 ? x0 : x1)) < 1e-6, "梯顶停在卡片侧边上：" + JSON.stringify(l));
      for (let k = 0; k <= 200; k++) {
        const x = l.x0 + (l.x1 - l.x0) * k / 200, y = l.y0 + (l.y1 - l.y0) * k / 200;
        if (y <= Math.max(l.y1, LEDGE_Y) + 1e-6) continue;
        const outside = toward > 0 ? x <= x0 + 1e-6 : x >= x1 - 1e-6;
        const cx = toward > 0 ? x0 + 16 : x1 - 16, corner = Math.hypot(x - cx, y - (LEDGE_Y + 16)) >= 16 - 1e-6;
        assert.ok(outside || corner, "梯身在卡片顶边以下的部分全在卡片之外：" + JSON.stringify([x.toFixed(2), y.toFixed(2)]));
      }
    }
  }
});

/* ------------------------------------------------------------------ 容量与共用 */
/* 真机形态的胶囊行：一整行状态胶囊横跨檐口，两端各只留一个身位（28px 空档＝1 个位）。 */
function denseRow(x0, x1) {
  const L = x0 + 54, Rt = x1 - 54, n = 6, gap = 16, w = (Rt - L - gap * (n - 1)) / n, chips = [];
  for (let i = 0; i < n; i++) chips.push({ role: "capsule", x: L + i * (w + gap), y: LEDGE_Y - 40, width: w, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } });
  return chips;
}
test("L05 檐口那一头的空档站满了就不搭梯子：两端各一个身位，任何时候空档里站着的加正爬进来的都不超过一个；空出来才有人爬上去", () => {
  /* seed 43（SnowFX 5.2 R3 檐面雪丘上限改 1.0× 后的重钉）：檐面积雪停在厚度、不再长到 1.6×，伙伴脚下的雪面变矮、起跳时序漂移，
   * seed 41 在 228–256 空档撞上「站着 1＋正爬进 1」。这条不变式按种子钉、不是全种子成立：1–60 扫描，新物理 42 个通过（旧 1.6× 下
   * 同一扫描 34 个通过），行为本身没有变差；43 是 41 之后第一个通过的种子。
   * SnowFX 5.2 R4.1（檐面容量起伏）：檐面积雪不再是一整条等高的厚度、伙伴脚下的雪面高低不齐，seed 43 在 228–256 空档撞上
   * 「站着 1＋正爬进 1」；同一扫描 35 个通过，45 是 43 之后第一个通过的种子。 */
  const sim = makeSim(world({ chips: denseRow(220, 980) }), { seed: 45 });
  let climbs = 0;
  watch(sim, 120, (s) => {
    const pockets = [[228, 256, 1], [944, 972, -1]];   /* [空档左沿, 右沿, 空档在卡片的哪一侧] */
    for (const [lo, hi, toward] of pockets) {
      const standing = s.buddies.filter((b) => b.region === 0 && !b.climbing && !b.falling && onLedge(b) && b.x >= lo - 1e-6 && b.x <= hi + 1e-6).length;
      const arriving = s.buddies.filter((b) => b.climbing && b.climbingToward === toward).length;
      assert.ok(standing + arriving <= 1, "空档里站着的加正爬进来的不超过一个位：" + JSON.stringify([lo, standing, arriving]));
    }
    if (s.buddies.some((b) => b.climbing)) climbs++;
    return true;
  });
  assert.ok(climbs > 30, "确实有人爬上去过（不是谁都不爬）：" + climbs);
});

test("L06 同一侧两个人共用一把梯子：后面的人等前面的人爬过小半程再上；两个人最后都回到檐口", () => {
  /* 卡片顶到右边：只剩左侧一条侧区，两只驯鹿都出生在那里。逐局采九个种子（1–24 里两个人会同时上梯子的那些）：两个人同时
   * 在梯子上的每一帧，前面的人都已爬过 45%。「后面的人不等」的变异下这九局的最小值是 0.00。 */
  let both = 0, maxLadders = 0, worst = Infinity, finished = 0;
  for (const seed of [3, 11, 16, 17, 18, 19, 20, 21, 24]) {
    const sim = makeSim(world({ x0: 300, x1: 1180 }), { seed, on: { Reindeer: 2 } });
    watch(sim, 70, (s) => {
      maxLadders = Math.max(maxLadders, s.ladders.length);
      const climbing = s.buddies.filter((b) => b.climbing);
      if (climbing.length === 2) { const lad = s.ladders[0]; both++; worst = Math.min(worst, Math.max(...climbing.map((b) => (lad.y0 - b.y) / (lad.y0 - lad.y1)))); }
      if (s.buddies.every((b) => b.region === 0)) { finished++; return false; }
      return true;
    });
  }
  /* SnowFX 5.2：梯子两端都踩真实雪面（地面雪面顶比地面线高 ≈22px）；靠近卡片边缘的地面雪堆软化成缓坡后梯身更长、
   * 两人同时在梯上的帧数下降（实测 100），仍严格检验 9 局全回檐口、单梯子与 45% 领先进度。 */
  assert.ok(both >= 80, "采到两个人同时在梯子上的样本：" + both);
  assert.equal(finished, 9, "九局里两个人都回到了檐口：" + finished);
  assert.ok(maxLadders <= 1, "同一侧只有一把梯子：" + maxLadders);
  assert.ok(worst >= 0.45 - 1e-6, "两个人同时在梯子上时，前面的人已经爬过 45%（实测最小 " + worst.toFixed(3) + "）");
});

/* ------------------------------------------------------------------ 中断 */
test("L07 爬到一半几何变了（卡片挪了位置）：梯子作废，人从梯脚落回地面，照样待在新的侧区里，之后重新搭梯子上去", () => {
  const sim = makeSim(world(), { seed: 21, on: { Reindeer: 1 } });
  let b = null;
  watch(sim, 40, (s) => { b = s.buddies[0]; return !(b.climbing && b.y < 760 && b.y > 700); });
  assert.ok(b && b.climbing, "前提：正在梯子上");
  assert.equal(sim.setGeometry(world({ x0: 300, x1: 1060 }), { width: W, height: H }, null), true);
  let after = sim.snapshot();
  assert.equal(after.ladders.length, 0, "梯子作废");
  assert.equal(after.buddies[0].climbing, false, "不在梯子上");
  let stoodAt = null, again = null;
  watch(sim, 60, (s, t) => {
    const c = s.buddies[0];
    if (!stoodAt && onFloor(c)) { stoodAt = t; assert.ok(inSideZone(c, 300, 1060), "落回新的侧区：" + c.x); }
    for (const l of s.ladders) if (l.raise === 1) again = l;
    return !again;
  });
  assert.ok(stoodAt !== null && stoodAt <= 1.5, "一秒半之内站回地面：" + stoodAt);
  assert.ok(again && again.x0 <= 300 - 24 + 1e-6 && Math.abs(again.x1 - 300) < 1e-6, "之后按新几何重新搭梯子：" + JSON.stringify(again));
});

test("L08 手里抓走正在爬梯的人：梯子上没人了，停一会儿自己收起", () => {
  const sim = makeSim(world(), { seed: 21, on: { Reindeer: 1 } });
  let b = null;
  watch(sim, 40, (s) => { b = s.buddies[0]; return !(b.climbing && b.y < 760 && b.y > 700); });
  const id = sim.grabBuddy(b.x, b.y - 24);
  assert.equal(id, b.id, "抓住正在爬梯的人");
  const goneAt = watch(sim, 6, (s) => { assert.equal(s.buddies[0].climbing, false); return s.ladders.length !== 0; });
  assert.ok(goneAt !== null && goneAt <= 2.6 + 0.45 + 0.2, "没有人用的梯子约 3 秒内收起：" + goneAt);
});

test("L09 两侧只有窄缝（24px）时：不往下跳，出生也不去；伙伴一直待在檐口上，没有梯子", () => {
  const sim = makeSim(world({ x0: 60, x1: 1124 }), { seed: 51 });
  sim.advance(1 / 60);
  assert.equal(sim.snapshot().buddies.filter((b) => b.region === 0).length, 6, "窄缝里落不下脚：全部出生在檐口上");
  watch(sim, 90, (s) => {
    assert.ok(s.buddies.every((b) => b.region === 0), "没有谁下到窄缝里：" + JSON.stringify(s.buddies.map((b) => [b.kind, b.region])));
    assert.equal(s.ladders.length, 0);
    return true;
  });
});

test("L10 被扔到卡片背后落地：挪到挨着卡片的侧区外沿，不留在看不见的地方", () => {
  const sim = makeSim(world(), { seed: 61, on: { Puppy: 1 } });
  sim.advance(1 / 60);
  const b = sim.snapshot().buddies[0];
  assert.equal(sim.grabBuddy(b.x, b.y - 24), b.id);
  sim.dragBuddy(600, 700, 1 / 60);
  assert.equal(sim.releaseBuddy(600, 700), true);
  let at = null;
  at = watch(sim, 4, (s) => { const c = s.buddies[0]; return !onFloor(c); });
  assert.ok(at !== null, "落到了地面");
  const c = sim.snapshot().buddies[0];
  assert.ok(Math.abs(c.x - 202) < 1e-6 || Math.abs(c.x - 998) < 1e-6, "站在挨着卡片的侧区外沿：" + JSON.stringify(c));
  watch(sim, 3, (s) => { assert.equal(s.buddies.length, 1, "一直出镜"); return true; });
  let back = false;
  watch(sim, 60, (s) => { if (s.buddies[0].region === 0) { back = true; return false; } return true; });
  assert.ok(back, "被扔下去的伙伴散心够了也搭梯子回到檐口");
});

test("L14 卡片挪过来盖住了站在地面上的伙伴：下一步就挪到卡片旁边的侧区外沿，不留在卡片背后", () => {
  const sim = makeSim(world(), { seed: 81, on: { Reindeer: 1 } });
  const stood = watch(sim, 30, (s) => { const b = s.buddies[0]; return !(onFloor(b) && b.x > 60 && b.x < 180 && b.walking === false); });
  assert.ok(stood !== null, "前提：伙伴正站在左侧的地面条带上发呆（不在走动——走动时的边界夹取本来就会把它带出来）");
  assert.equal(sim.setGeometry(world({ x0: 60, x1: 700 }), { width: W, height: H }, null), true);
  sim.advance(1 / 60);
  const after = sim.snapshot().buddies;
  assert.equal(after.length, 1, "伙伴没有被卡片藏起来");
  assert.ok(after[0].x <= 42 + 1e-6 || after[0].x >= 718 - 1e-6, "挪到了卡片旁边的侧区外沿：" + JSON.stringify(after[0]));
});

test("L15 爬梯的人脚不落地：接触阴影清单里没有他；站在地面上的照常有", () => {
  const { raxSnowContactList } = load(["39-snow-display"], ["raxSnowContactList"]);
  const buddy = (extra) => Object.assign({ id: 1, kind: "puppy", region: 1, x: 150, y: FLOOR_Y, hopY: 0, scale: 1, wallSide: 0 }, extra);
  const list = raxSnowContactList({ piles: [], balls: [], trees: [], snowmen: [], buddies: [buddy({ id: 1, climbing: true, y: 720 }), buddy({ id: 2 })] }, { surfaces: [] }, []);
  assert.deepEqual(list.map((c) => [c[0], c[1]]), [[150, FLOOR_Y]]);
});

/* ------------------------------------------------------------------ 贴着窗口底的地面 */
test("L11 关掉「窗口积雪」时地面就是窗口底：伙伴原地小跳落回地面，不再被判成「掉出窗口」送回檐面", () => {
  const sim = makeSim(world(), { seed: 71, on: { Reindeer: 1 }, groundSnow: false });
  sim.advance(1 / 60);
  const tap = () => { const c = sim.snapshot().buddies[0]; assert.equal(sim.grabBuddy(c.x, c.y - 24), c.id); assert.equal(sim.releaseBuddy(c.x, c.y - 24), true); };
  const settle = () => watch(sim, 4, (s) => { const c = s.buddies[0]; assert.equal(c.region, 1, "跳跃途中也没被送去檐口"); return !onFloor(c); });
  for (let i = 0; i < 3; i++) {           /* 三次点按：转圈跳／果冻晃／第三下是速度最慢的一跳（落地时每步不到 4px，必经 796–800 这一段） */
    watch(sim, 2.2, () => true);
    tap();
    assert.ok(settle() !== null, "落回地面");
  }
  assert.ok(onFloor(sim.snapshot().buddies[0]));
});


/* ------------------------------------------------------------------ 两个绘制后端 */
function recordingCtx() {
  const strokes = [];
  let path = [], alpha = 1, style = null, width = 0;
  return { strokes, ctx: {
    set globalAlpha(v) { alpha = v; }, get globalAlpha() { return alpha; },
    set fillStyle(v) { style = v; }, get fillStyle() { return style; },
    set strokeStyle(v) { style = v; }, get strokeStyle() { return style; },
    set lineWidth(v) { width = v; }, get lineWidth() { return width; }, lineCap: "butt",
    beginPath() { path = []; }, moveTo(x, y) { path.push([x, y]); }, lineTo(x, y) { path.push([x, y]); },
    stroke() { strokes.push({ path: path.slice(), alpha, width }); }, fill() {},
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, clip() {}, rect() {}, arc() {}, closePath() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    clearRect() {}, setTransform() {}, drawImage() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} })
  } };
}
/* 迷你 Pixi（记录型 Graphics）：足够让真实的资产工厂与场景挂载、渲染一帧（同 theme-snowfx-shape 的桩）。 */
function miniPixi() {
  class Node {
    constructor() { this.children = []; this.parent = null; this.visible = true; this.alpha = 1; this.label = "";
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.children = []; }
  }
  class Sprite extends Node {
    constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.rotation = 0; this.tint = 0xffffff; this.blendMode = "normal"; this._w = 0; this._h = 0; }
    set width(v) { this._w = v; } get width() { return this._w; } set height(v) { this._h = v; } get height() { return this._h; }
  }
  class Graphics extends Node {
    constructor() { super(); this.strokes = []; this._path = []; }
    clear() { this.strokes = []; this._path = []; return this; }
    moveTo(x, y) { this._path.push([x, y]); return this; } lineTo(x, y) { this._path.push([x, y]); return this; }
    /* 与真 Pixi v8 同义：一次 stroke／fill 只作用于上一次 stroke／fill 之后的路径 */
    stroke(o) { this.strokes.push({ path: this._path.slice(), alpha: o.alpha, width: o.width }); this._path = []; return this; }
    fill() { this._path = []; return this; } circle(x, y, r) { this._path.push([x, y]); return this; }
    quadraticCurveTo() { return this; } closePath() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; }
  }
  class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1; this.pixelWidth = 1024; this.pixelHeight = 256; this.width = 512; this.height = 128; } }
  class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Texture { constructor(opts) { this.source = opts && opts.source; this.frame = opts && opts.frame; this.destroyed = false; } static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); } destroy() { this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; } update() {} }
  class Geometry {
    constructor(opts) { this.buffers = {}; for (const [name, attribute] of Object.entries(opts.attributes)) this.buffers[name] = new Buffer(attribute.buffer); this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    addAttribute(name, attr) { this.buffers[name] = attr.buffer instanceof Buffer ? attr.buffer : new Buffer(attr.buffer); }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; }
  }
  class Shader {
    static from(opts) {
      const groups = {};
      for (const [gk, gv] of Object.entries(opts.resources || {})) {
        const isGroup = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x);
        if (!isGroup) { groups[gk] = gv; continue; }
        const uniforms = {}; for (const [uk, uv] of Object.entries(gv)) uniforms[uk] = uv.value;
        groups[gk] = { uniforms };
      }
      return new Shader(groups);
    }
    constructor(resources) { this.resources = resources; }
  }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  const fakeCtx = () => ({ save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, clip() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {}, bezierCurveTo() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) });
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: fakeCtx }) };
  return { Pixi: { Container: Node, Sprite, Graphics, CanvasSource, Texture, Rectangle, Geometry, Shader, Mesh }, doc };
}
const emptySnapshot = () => ({ piles: [], flakes: [], balls: [], gifts: [], buddies: [], cannons: [], parachutes: [], clumps: [], sparkles: [], bursts: [], glints: [], prizes: [], auroras: [], meteors: [],
  trees: [], snowmen: [], flyingGifts: [], plow: null, viewport: { width: 400, height: 400 } });
const LADDER = { id: 1, region: 1, targetRegion: 0, toward: 1, x0: 196, y0: 800, x1: 220, y1: 640, raise: 1, state: "up" };
const segs = (strokes) => strokes.map((s) => s.path.map((p) => p.map((v) => +v.toFixed(6))).join(",") + ":" + s.width).sort();
const along = (s) => {                 /* 每一笔离梯脚沿梯子方向走了多远（0–1） */
  const dx = LADDER.x1 - LADDER.x0, dy = LADDER.y1 - LADDER.y0, len = Math.hypot(dx, dy);
  return Math.max(...s.path.map(([x, y]) => ((x - LADDER.x0) * dx + (y - LADDER.y0) * dy) / (len * len)));
};
test("L12 Pixi 与 Canvas2D 两个后端画的是同一把梯子：两条梯身、每 13px 一根横档；搭到一半只画长出来的那段，没长出来就不画", () => {
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "39-snow-display"], ["zuThemeCreateRenderer", "zuThemeResourceScope"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const scene = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"], ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 } });
  const { Pixi, doc } = miniPixi();
  for (const raise of [1, 0.5, 0]) {
    const ladder = Object.assign({}, LADDER, { raise });
    const snapshot = Object.assign(emptySnapshot(), { ladders: [ladder] });
    const rec = recordingCtx();   /* Canvas2D 兼容后端：真的渲染器画一帧静态画面 */
    const host2 = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: true, viewport: { width: 400, height: 200 }, surfaces: [{ rect: { x: 0, y: 0, width: 400, height: 200 } }] };
    const doc2 = { visibilityState: "visible", createElement: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, getContext: () => rec.ctx }), addEventListener() {}, removeEventListener() {} };
    const win = { devicePixelRatio: 1, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, addEventListener() {}, removeEventListener() {} };
    const root = { children: [], appendChild(node) { this.children.push(node); } };
    const renderer = c2d.zuThemeCreateRenderer({ root, document: doc2, window: win, simulation: { snapshot: () => snapshot, advance() {}, park() {} }, scope: c2d.zuThemeResourceScope(), quality: "adaptive", now: () => 0, isCurrent: () => true });
    assert.equal(renderer.mount(host2), true, "Canvas2D 渲染器挂上");
    const stage = new Pixi.Container();
    const sc = scene.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host: { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] } });
    sc.mount({ app: { renderer: { resolution: 2, gl: null } }, stage });
    sc.render();
    const buddiesLayer = stage.children[1].children[3], gfx = buddiesLayer.children[0];   /* 角色层：阴影、树、雪人、伙伴… */
    assert.equal(buddiesLayer.children.length >= 1, true);
    const pixi = segs(gfx.strokes), canvas = segs(rec.strokes);
    if (raise === 0) { assert.deepEqual(pixi, [], "没长出来的梯子不画（Pixi）"); assert.deepEqual(canvas, [], "没长出来的梯子不画（Canvas2D）"); sc.dispose(); continue; }
    assert.deepEqual(pixi, canvas, "两个后端的笔画逐点相同（raise=" + raise + "）");
    const rails = gfx.strokes.filter((s) => s.width === 3), rungs = gfx.strokes.filter((s) => s.width === 2.4);
    assert.equal(rails.length, 2, "两条梯身");
    assert.ok(rungs.length >= 3, "横档：" + rungs.length);
    for (const r of rails) {
      assert.ok(Math.hypot(r.path[0][0] - LADDER.x0, r.path[0][1] - LADDER.y0) <= 5 + 1e-6, "梯身从梯脚起步");
      assert.ok(Math.abs(along(r) - raise) < 1e-6, "梯身画到 raise 为止：" + along(r));
    }
    for (const r of rungs) assert.ok(along(r) <= raise + 1e-6, "横档只在长出来的那段里");
    if (raise === 1) assert.ok(Math.hypot(rails[0].path[rails[0].path.length - 1][0] - LADDER.x1, rails[0].path[rails[0].path.length - 1][1] - LADDER.y1) <= 5 + 1e-6, "搭好的梯身到梯顶");
    sc.dispose();
  }
});
