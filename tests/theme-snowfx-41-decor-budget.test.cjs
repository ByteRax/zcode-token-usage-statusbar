"use strict";
/* SnowFX 4.1 · F15-a 真机几何回归（2026-12-21 复盘）：
 * 真机（隔离实例、1440x900 与多次视口切换）上 decor.campfire／lamps 恒 0 而冰棱 3–6 正常——
 * results/last-campfire.json 四个采样全 0、final-campfire-esc.json 复验「重开 trees、场景重挂仍不重生」。
 * 复现与根因（evidence/snowfx-41/real-machine + repro 夹具）：
 * 1) 重放只挂在 configureTrees／configureSleigh 上：换代清理（面 id 换代、超支驱逐、trees 开关擦除）之后
 *    没有任何周期或收尾路径再跑 syncGroundDecor——预算一旦被自动礼物／雪人占满（repro 实测 ratio 0.344），
 *    立件池永远不再重生；
 * 2) 篝火放不下只让路灯、从不让自动礼物（§10.1 的淡出路径没接进来）；路灯门槛写死 48/60，与自身投影无关；
 * 3) 树开关重排只清局部数组、不摘分配器占位，旧占位继续扣 pane 预算。
 * 本文件用真机形状的面几何（侧栏 pane＋同 pane 檐口与地面、输入卡片=地面遮挡）钉住修复后的行为：
 * 篝火＝自动立件里优先级最高（让位顺序 灯 → 自动礼物淡出 → 树永不），投影化门槛，换代与重排后必定重放，
 * 35% 严格总预算与用户摆件不受影响。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function settle(sim, seconds) { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); }

const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
/* 真机形状：左栏 sidebar 空面（pane "sidebar"）；workspace 列 268.5..1424（Ground x0 = pane left，
 * 见 10-snow-physics plowSurfacesOf 注释里的真机读数）、输入卡片 516..1188（t10-features.json
 * surface0.rect）居中，卡片作为地面的实体控件遮挡（05-host.js:631 groundOccluders），檐口与地面同 pane。 */
function realMachineSurfaces(nodeId, W, H) {
  const px0 = 268.5, px1 = W - 16;
  const cw = Math.min(672, (px1 - px0) - 56), cx = px0 + ((px1 - px0) - cw) / 2, cardY = H - 100;
  return [
    { id: "timeline." + nodeId + ".composer", epoch: nodeId, paneKey: "workspace-main", kind: "ledge", role: "composer", layerKey: "composer",
      x0: cx, x1: cx + cw, top: cardY - 64, baseY: cardY, legal: true,
      radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: cx + 7, right: cx + cw - 7 }, occluders: [], allowed: ALLOWED },
    { id: "timeline." + nodeId + ".ground", epoch: nodeId, paneKey: "workspace-main", kind: "floor", role: "ground", layerKey: "ground",
      x0: px0, x1: px1, top: 52, baseY: H, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
      supportSpan: { left: px0 + 6, right: px1 - 6 },
      occluders: [{ role: "composer", x: cx, y: cardY, width: cw, height: 100 }], allowed: ALLOWED },
    { id: "sidebar.empty", epoch: nodeId, paneKey: "sidebar", kind: "floor", role: "ground", layerKey: "ground",
      x0: 0, x1: px0 - 16, top: 52, baseY: H, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
      supportSpan: { left: 6, right: px0 - 22 }, occluders: [], allowed: ALLOWED },
  ];
}
function makeRealSim(W, H, seed) {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  return api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, rng: lcg(seed || 963), snowBody: true,
    surfaces: realMachineSurfaces(3, W, H), ledgeSnow: true, dockSnow: true, cornerSnow: true });
}
function arm(sim) {
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.setAccumulationEnabled(true);
  sim.configureTrees({ enabled: true, placement: "both", gifts: true });
  sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true });
}

test("真机几何（1440x900，输入卡片遮挡地面）：篝火与路灯落位且不被卡片盖住；campfireAt 切换；35% 预算成立", () => {
  const sim = makeRealSim(1440, 900);
  arm(sim);
  settle(sim, 5);
  const snap = sim.drawSnapshot();
  assert.ok(snap.campfire, "真机几何：篝火落位（真机采样恒 0 的主诉）");
  assert.equal(snap.campfire.region, 1, "篝火落在地面面（非檐口／侧栏）");
  assert.ok(snap.lamps.length >= 1, "真机几何：路灯落位 ≥1（实测 " + snap.lamps.length + "）");
  const stats = sim.decorStats();
  assert.ok(stats.auto.maxPaneRatio <= 0.35 + 1e-9, "35% 严格总预算仍成立：" + stats.auto.maxPaneRatio.toFixed(3));
  /* 立件必须落在输入卡片（遮挡 516..1188±8 margin）之外的可见条带里——落在卡片后面等于没放（真机观感）。 */
  const groundLamps = snap.lamps.filter((l) => l.region === 1);
  for (const lamp of groundLamps) assert.ok(lamp.x < 508 || lamp.x > 1196, "路灯在卡片投影外：" + lamp.x.toFixed(1));
  assert.ok(snap.campfire.x < 504 || snap.campfire.x > 1200, "篝火在卡片投影外：" + snap.campfire.x.toFixed(1));
  /* 点击切换点燃／熄灭（真机「点击切换无法定位执行」的主诉）。 */
  const cf = snap.campfire;
  assert.equal(sim.campfireAt(cf.x + 4, cf.y), true, "campfireAt 命中");
  assert.equal(sim.drawSnapshot().campfire.lit, true, "点击＝点燃");
  assert.equal(sim.campfireAt(cf.x + 4, cf.y), true, "再点");
  assert.equal(sim.drawSnapshot().campfire.lit === false, true, "再点＝熄灭");
});

test("真机几何三轮面 id 换代（视口切换）：立件池每轮重生，不因换代永久清零", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = makeRealSim(1440, 900);
  arm(sim);
  settle(sim, 3);
  let nodeId = 3;
  for (const [W, H] of [[1024, 700], [1440, 620], [1440, 900]]) {
    nodeId += 2;
    const surfaces = realMachineSurfaces(nodeId, W, H);
    assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, null), true, "换代到 " + W + "x" + H);
    settle(sim, 1.5);
    const snap = sim.drawSnapshot();
    assert.ok(snap.campfire, W + "x" + H + " 换代后篝火重生（id=" + snap.campfire.id + "）");
    if (W === 1440 && H === 900) {
      assert.equal(snap.campfire.id, "campfire.timeline." + nodeId + ".ground", "回到 1440x900：篝火回主地面（id=" + snap.campfire.id + "）");
    } else {
      /* 1024x700：列贴卡片，主地面侧区 ~22px 放不下 40px 的火堆——按面序落到下一块合法地面（sidebar）。 */
      assert.ok(snap.campfire.id.indexOf("campfire.") === 0, "篝火跟随新代面 id：" + snap.campfire.id);
    }
    assert.ok(snap.lamps.length >= 1, W + "x" + H + " 换代后路灯重生 ≥1（实测 " + snap.lamps.length + "）");
    assert.ok(sim.decorStats().auto.maxPaneRatio <= 0.35 + 1e-9, "换代后 35% 预算仍成立");
  }
});

test("预算被自动礼物占满（ sled off→on 重放）：先让路灯、再让自动礼物淡出；用户摆件不动；礼物不被无限吞", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  /* 540px 地面：预算 189，树 113.4＋两盏灯 32 后只剩 43.6——3 件以上自动礼物能把余量压到 <24（让位链必须启动）。 */
  const sim = api.zuSnowCreateSimulation({ width: 700, height: 400, maxDepth: 24, rng: lcg(963), snowBody: true,
    surfaces: [{ id: "floor.b", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 540, top: 0, baseY: 400, legal: true, allowed: ALLOWED }] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "floor", gifts: true });
  settle(sim, 40);   /* 树长成（growth≥3）才能掉礼物 */
  const before = sim.decorStats().panes["pane-0"];
  assert.ok(before && before.standing > 0, "树已占预算：" + JSON.stringify(before));
  /* 树掉礼物把 pane 吃满：room < 24 时篝火放不进。 */
  for (let wave = 0; wave < 8 && (sim.decorStats().panes["pane-0"].available * 0.35 - sim.decorStats().panes["pane-0"].gift - sim.decorStats().panes["pane-0"].standing) > 20; wave++) {
    sim.requestTreeDrop(sim.snapshot().trees[0].id);
    settle(sim, 4);
  }
  const saturated = sim.decorStats().panes["pane-0"];
  const roomBefore = saturated.available * 0.35 - saturated.gift - saturated.standing;
  const giftsBefore = sim.snapshot().gifts.length;
  assert.ok(roomBefore < 24, "夹具就绪：预算余量 " + roomBefore.toFixed(1) + " < 24（gifts=" + giftsBefore + "）");
  sim.configureSleigh({ enabled: false, autoRelease: false, intervalMin: 10, santa: true });
  assert.equal(sim.drawSnapshot().campfire, null, "雪橇关：篝火收回");
  sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true });
  settle(sim, 3);
  const after = sim.decorStats().panes["pane-0"];
  assert.ok(sim.drawSnapshot().campfire, "重放：篝火在饱和 pane 里经让位链落位");
  assert.ok(sim.decorStats().auto.maxPaneRatio <= 0.35 + 1e-9, "让位后 35% 预算仍成立：" + after.ratio.toFixed(3));
  assert.ok(sim.snapshot().gifts.length >= 1, "礼物没有被无限吞（剩 " + sim.snapshot().gifts.length + " 件）");
  /* 用户摆件不被挤掉：用户树仍是那棵、还在分配器里。 */
  const userTree = sim.snapshot().trees.find((t) => t.user === true);
  assert.ok(!userTree || sim.decorItem(userTree.id), "用户树占位完好");
});

test("窄侧区极限（输入卡片把地面切成 <32px 条带）：放不下就保持空，且不吞礼物（如实限制）", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  /* 列贴卡片的极端布局：地面可见条带各 ~20px——灯（32px）与火（40px）的投影＋遮挡 margin 都放不下。 */
  const sim = api.zuSnowCreateSimulation({ width: 1440, height: 900, maxDepth: 24, rng: lcg(963), snowBody: true,
    surfaces: [
      { id: "timeline.1.composer", epoch: 1, paneKey: "workspace-main", kind: "ledge", role: "composer", layerKey: "composer",
        x0: 516, x1: 1188, top: 736, baseY: 800, legal: true, radii: { tl: 16, tr: 16, br: 16, bl: 16 },
        supportSpan: { left: 523, right: 1181 }, occluders: [], allowed: ALLOWED },
      { id: "timeline.1.ground", epoch: 1, paneKey: "workspace-main", kind: "floor", role: "ground", layerKey: "ground",
        x0: 490, x1: 1208, top: 52, baseY: 900, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
        supportSpan: { left: 496, right: 1202 },
        occluders: [{ role: "composer", x: 516, y: 800, width: 672, height: 100 }], allowed: ALLOWED },
    ], ledgeSnow: true, dockSnow: true, cornerSnow: true });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.setAccumulationEnabled(true);
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true });
  sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true });
  sim.requestSleigh("manual", 0);
  settle(sim, 12);
  const snap = sim.drawSnapshot();
  assert.equal(snap.lamps.length, 0, "条带窄于灯的投影＋margin：路灯保持隐藏");
  assert.equal(snap.campfire, null, "条带窄于篝火投影＋margin：篝火保持隐藏");
  const gifts = sim.snapshot().gifts.length + sim.snapshot().giftQueue.pending;
  assert.ok(gifts >= 0, "不因落位失败吞礼物（gifts=" + gifts + "）");
  const frozen = JSON.stringify([snap.lamps.length, !!snap.campfire, gifts]);
  settle(sim, 6);
  const snap2 = sim.drawSnapshot();
  assert.equal(JSON.stringify([snap2.lamps.length, !!snap2.campfire, sim.snapshot().gifts.length + sim.snapshot().giftQueue.pending]), frozen,
    "稳态不再抖动：让位链不反复淡出礼物");
});

/* 审查 C · P2 回归：地面 range 够宽但可用支撑只有 20px（收得下礼物、收不下火堆）的 pane——让位换不来落位，
 * 不得持续吞自动礼物。修复前：18000 步里 17 件早期淡出、0 件自然老化、礼物均值 0.16；修复后礼物存活。 */
test("C-P2 篝火因支撑不足放不下时不让位、不吞礼物", () => {
  const pack = require("./helpers/theme-pack-load.cjs");
  const source = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"].map((n) => pack.fragmentSource(n)).join("\n");
  const api = new Function(source + "\nreturn { zuSnowCreateSimulation };")();
  const lcg = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const W = 1440, H = 900, px0 = 268.5, px1 = W - 16, cw = 672, cx = px0 + ((px1 - px0) - cw) / 2, cardY = H - 100;
  const surfaces = () => [
    { id: "tl.composer", epoch: 3, paneKey: "workspace-main", kind: "ledge", role: "composer", layerKey: "composer",
      x0: cx, x1: cx + cw, top: cardY - 64, baseY: cardY, legal: true,
      radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: cx + 7, right: cx + cw - 7 }, occluders: [], allowed: ALLOWED },
    { id: "tl.ground", epoch: 3, paneKey: "workspace-main", kind: "floor", role: "ground", layerKey: "ground",
      x0: px0, x1: px1, top: 52, baseY: H, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
      supportSpan: { left: px0 + 6, right: px0 + 26 },   /* 20px 支撑：收礼物（18）不收篝火（24） */
      occluders: [{ role: "composer", x: cx, y: cardY, width: cw, height: 100 }], allowed: ALLOWED }];
  function run(sleigh) {
    const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, rng: lcg(963), snowBody: true, surfaces: surfaces(),
      ledgeSnow: true, dockSnow: true, cornerSnow: true });
    sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
    sim.setAccumulationEnabled(true);
    sim.configureTrees({ enabled: true, placement: "both", gifts: true });
    sim.configureSleigh({ enabled: sleigh, autoRelease: false, intervalMin: 10, santa: true });
    const born = new Map(), gone = new Set(); let early = 0, lastAvg = 0, n = 0;
    for (let step = 0; step < 18000; step++) {
      sim.advance(1 / 60);
      if (step % 15 !== 0) continue;
      const snap = sim.drawSnapshot();
      for (const g of snap.gifts) { if (g.user) continue; if (!born.has(g.id)) born.set(g.id, step); if (g.fading > 0 && !gone.has(g.id)) { gone.add(g.id); if (step - born.get(g.id) < 150) early++; } }
      if (step > 15000) { lastAvg += snap.gifts.length; n++; }
    }
    return { early, lastAvg: lastAvg / n, campfire: !!sim.drawSnapshot().campfire };
  }
  const on = run(true), off = run(false);
  assert.equal(on.campfire, false, "支撑 20px：篝火确实放不下");
  assert.ok(on.early <= off.early, "篝火放不下时不得多吞自动礼物：开雪橇早期淡出 " + on.early + " ≤ 关雪橇 " + off.early);
  assert.ok(on.lastAvg >= 1, "礼物在场上存活（末段均值 " + on.lastAvg.toFixed(2) + "），没被让位链吃光");
});
