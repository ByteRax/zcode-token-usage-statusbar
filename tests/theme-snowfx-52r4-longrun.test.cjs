"use strict";
/* SnowFX 5.2 R4 · 长时间运行与多轮铲车的固定步回归（纯 Node，真实仿真分片；模拟时间与真实运行时间分开记）。
 *
 * 用户通常长期开着 ZCode。这里按 1/60 固定步长把维护者本机的真实设置（密度 845、风 1、厚度 48、自动铲雪 3 分钟一趟）快进到
 * T+1／5／10／30／60 分钟（模拟），每个时刻量：总雪量、左右雪丘峰高、中央长条平均高度、连续满容量列长度、最大相邻高度差、
 * 孤立雪柱数、活动任务（铲车／雪崩）、树根是否贴雪面（角色悬浮）、进程堆、账本误差。钉住的是长期不变量，不是逐位金值：
 *   ① 账本全程闭合（|误差|／累计输入 ≤ 1e-9）；
 *   ② 雪丘不无限长高：T+60 的峰高不超过 T+10 的峰高＋8px；也不被铲平（≥ 厚度）；
 *   ③ 没有孤立雪柱、没有垂直断崖（最大相邻落差 ≤ 12px）、活动雪崩同时 ≤ 2；
 *   ④ 铲车车道没有被侧丘侵占：车道列（卡片两侧、丘脚之外）的均高在 60 分钟里至少有一次被压到厚度的 70% 以下（铲车在干活）；
 *   ⑤ 自动铲车 60 分钟 ≥ 10 趟；
 *   ⑥ 地面上的树不悬空（树根不高出雪面 4px 以上；T+5 秒树刚种下时就核一次）、也没被雪没顶（埋深 < 40px）——
 *      树种在落位时的雪面上，之后只会被雪慢慢埋；
 *   ⑦ 连续 10 趟点名地面路线的手动铲车：每趟收场（雪崩停稳）后账本闭合、无孤立雪柱、卸雪不在卡片旁立竖直雪壁（最大相邻落差 ≤ 12px）、丘体还在。
 * 性质：同种子可复现（ lcgs(520252) ）；跑一遍约 1 分钟（真实时间），模拟时间 60 分钟＋。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
  "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
function load(names, exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const USER = { accumulation: true, autoClear: true, bell: false, blizzard: false, buddyElf: 1, buddyGingerbread: 1, buddyPenguin: 1, buddyPolarBear: 1, buddyPuppy: 1,
  buddyReindeer: 1, cornerSnow: true, density: 845, dockSnow: true, flakeSize: 1.65, gifts: true, maxPileDepth: 48, meteors: true, plowSpeed: 1.2, plowStyle: "christmas",
  santa: true, sleigh: true, sleighIntervalMin: 5, sleighRelease: true, snowballs: true, snowmen: true, sweepIntervalMin: 3, treePlacement: "both", trees: true,
  wind: 1, windowSnow: true, pointerWindEnabled: true };
/* 仿 ZCode 页面几何：1440×900、输入卡片居中（宽 664）、卡片顶 724、离窗底 28 */
function makeSim(api, settings) {
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const SV = { x: 0, y: 0, width: W, height: H - 28 };
  const surfaces = [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
      occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: H - TOP - 28, radii: ROUND }], allowed: ALLOWED }
  ];
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: settings.maxPileDepth, rng: lcg(520252), snowBody: true, surfaces, snowViewport: SV });
  sim.setGeometry(surfaces, { width: W, height: H }, SV);
  sim.setSnowToggles({ ledgeSnow: true, dockSnow: true, cornerSnow: true });
  sim.configure({ density: settings.density, flakeSize: settings.flakeSize, wind: settings.wind, busy: false });
  sim.setAccumulationEnabled(true);
  sim.setSnowballsEnabled(settings.snowballs); sim.setSnowmenEnabled(settings.snowmen);
  sim.setBuddyCounts(settings);
  sim.configurePlow({ autoClear: settings.autoClear, intervalMin: settings.sweepIntervalMin, speed: settings.plowSpeed, style: settings.plowStyle });
  sim.configureTrees({ enabled: settings.trees, placement: settings.treePlacement, gifts: settings.gifts });
  sim.configureSleigh({ enabled: settings.sleigh, autoRelease: true, intervalMin: settings.sleighIntervalMin, santa: settings.santa });
  sim.configureMeteors(settings.meteors);
  sim.seedStatic();
  return { sim, W, H, surfaces };
}
/* 地形指标（与证据工具 snap-render 同口径） */
function metrics(sim, geo) {
  const snap = sim.drawSnapshot(0), ground = snap.piles[1], n = ground.heights.length, w = geo.W / n, edges = ground.binEdges, h = ground.heights, cap = ground.capProfile;
  let maxJump = 0, towers = 0, run = 0, runMax = 0, capped = 0, peakL = 0, peakR = 0, laneSum = 0, laneN = 0, stripSum = 0, stripN = 0, laneMin = Infinity;
  for (let i = 0; i < n; i++) {
    const cx = (edges[i][0] + edges[i][1]) * 0.5;
    if (i) maxJump = Math.max(maxJump, Math.abs(h[i] - h[i - 1]));
    if (i > 0 && i + 1 < n && h[i] - Math.max(h[i - 1], h[i + 1]) >= 8) towers++;
    const full = cap[i] > 0 && h[i] >= cap[i] - 0.05;
    if (full) { capped++; run++; runMax = Math.max(runMax, run); } else run = 0;
    if (cx < geo.W / 2) peakL = Math.max(peakL, h[i]); else peakR = Math.max(peakR, h[i]);
    const inCard = cx > 388 + 40 && cx < 1052 - 40, inDune = cx < 388 - 100 || cx > 1052 + 100;   /* 车道＝卡片两侧 100px 的裙带（丘脚之外、含卸雪带） */
    if (inCard) { stripSum += h[i]; stripN++; }
    else if (!inDune) { laneSum += h[i]; laneN++; laneMin = Math.min(laneMin, h[i]); }
  }
  /* 树（地面上的）：种在落位时的雪面上（根埋 1.5px），之后雪继续积——只能被埋，不能悬空。悬浮＝树根高出雪面 4px 以上。 */
  let floating = 0, treesChecked = 0, buried = 0;
  for (const tr of snap.trees || []) {
    if (tr.region !== 1 || !Number.isFinite(tr.baseY)) continue;
    const i = Math.max(0, Math.min(n - 1, Math.floor((tr.x - edges[0][0]) / w))), topY = geo.H - h[i];
    treesChecked++;
    if (topY - tr.baseY > 4) floating++;
    buried = Math.max(buried, tr.baseY - topY);
  }
  const l = sim.ledger();
  return { mass: l.pile, peakL, peakR, stripMean: stripSum / Math.max(1, stripN), cappedRunPx: runMax * w, maxJump, towers, capped,
    laneMean: laneN ? laneSum / laneN : NaN, laneMin: laneN ? laneMin : NaN, avalanches: (snap.avalanches || []).length, plow: !!snap.plow,
    trees: treesChecked, floating, buried, input: l.input, ledgerError: Math.abs(l.error) / Math.max(1, l.input), heapMB: process.memoryUsage().heapUsed / 1048576 };
}
const fmt = (m) => `雪量 ${m.mass.toFixed(0)} 左丘 ${m.peakL.toFixed(1)} 右丘 ${m.peakR.toFixed(1)} 长条 ${m.stripMean.toFixed(1)} 满容量连段 ${m.cappedRunPx.toFixed(0)}px 最大相邻落差 ${m.maxJump.toFixed(1)} 孤立雪柱 ${m.towers} 车道均高 ${m.laneMean.toFixed(1)} 雪崩 ${m.avalanches} 树悬浮 ${m.floating}/${m.trees}（最深埋 ${m.buried.toFixed(0)}）账本误差 ${m.ledgerError.toExponential(1)} 堆 ${m.heapMB.toFixed(0)}MB`;

test("长时间运行（模拟 T+1／5／10／30／60 分钟，维护者真实设置）：账本闭合、雪丘不无限长高也不被铲平、无孤立雪柱与断崖、车道没被侵占、树不悬空",
  { timeout: 600000 }, () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const { sim } = makeSim(api, USER);
  const wall0 = Date.now();
  let trips = 0, wasPlow = !!sim.drawSnapshot(0).plow, t = 0;
  const samples = [];
  const row = [];
  for (const target of [5, 60, 300, 600, 1800, 3600]) {
    while (t < target - 1e-9) {
      sim.advance(1 / 60); t += 1 / 60;
      const has = !!sim.drawSnapshot(0).plow;
      if (has && !wasPlow) trips++;
      wasPlow = has;
    }
    const m = metrics(sim, { W: 1440, H: 900 });
    m.t = target; m.trips = trips; m.wallMs = Date.now() - wall0;
    samples.push(m);
    row.push(target < 60 ? `T+${target}s（模拟）：${fmt(m)}` : `T+${target / 60}min（模拟，真实 ${(m.wallMs / 1000).toFixed(1)}s）：${fmt(m)} 铲车 ${trips} 趟`);
  }
  process.stderr.write("\n" + row.join("\n") + "\n");
  for (const m of samples) {
    const at = m.t < 60 ? `T+${m.t}s` : `T+${m.t / 60}min`;
    if (m.t < 60) {   /* 树刚种下几秒：树根埋 1.5px，雪面还没来得及被落雪抬高（丘体自身在头几秒里摊开，树只会被埋得更深）——这一刻能把「种树时就不贴雪面」揪出来 */
      assert.ok(m.trees >= 1, at + " 夹具成立：地面上有树（" + m.trees + " 棵）");
      assert.equal(m.floating, 0, at + " 树种下时树根就在雪面上（悬浮 " + m.floating + "/" + m.trees + "）");
      continue;
    }
    assert.ok(m.ledgerError <= 1e-9, at + " 账本闭合（相对误差 " + m.ledgerError.toExponential(2) + "）");
    assert.equal(m.towers, 0, at + " 没有孤立雪柱");
    assert.ok(m.maxJump <= 12, at + " 没有垂直断崖（最大相邻落差 " + m.maxJump.toFixed(1) + "px ≤ 12）");
    assert.ok(m.avalanches <= 2, at + " 活动雪崩 ≤ 2：" + m.avalanches);
    assert.equal(m.floating, 0, at + " 树不悬空（树根高出雪面 4px 以上的：" + m.floating + "/" + m.trees + "）");
    assert.ok(m.buried < 40, at + " 树没被雪没顶（埋得最深 " + m.buried.toFixed(1) + "px < 40）");
    assert.ok(m.stripMean > 8 && m.stripMean <= USER.maxPileDepth + 1, at + " 中央长条均高 " + m.stripMean.toFixed(1) + " 在合理范围");
  }
  const s10 = samples[3], s60 = samples[5];
  assert.ok(s60.peakL <= s10.peakL + 8 && s60.peakR <= s10.peakR + 8, "T+60 的雪丘峰高不比 T+10 高出 8px 以上（" + s10.peakL.toFixed(1) + "/" + s10.peakR.toFixed(1) + " → " + s60.peakL.toFixed(1) + "/" + s60.peakR.toFixed(1) + "）——不无限长高");
  assert.ok(s60.peakL >= USER.maxPileDepth && s60.peakR >= USER.maxPileDepth, "雪丘没被铲平（峰高 ≥ 厚度）");
  assert.ok(samples.some((m) => m.laneMean < USER.maxPileDepth * 0.7), "60 分钟里车道至少有一次被压到厚度的 70% 以下（铲车在干活，车道没被侧丘侵占）：" + samples.map((m) => m.laneMean.toFixed(1)).join(","));
  assert.ok(trips >= 10, "自动铲车 60 分钟 ≥ 10 趟：" + trips);
  assert.ok(s60.heapMB - samples[1].heapMB < 300, "进程堆从 T+1 到 T+60 的增长 < 300MB（" + samples[1].heapMB.toFixed(0) + " → " + s60.heapMB.toFixed(0) + "MB）");
});

test("连续 10 趟点名地面路线的手动铲车（厚雪车道）：每趟收场后账本闭合、无孤立雪柱、卸雪不在卡片旁立竖直雪壁、左右丘体还在", { timeout: 600000 }, () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const { sim } = makeSim(api, Object.assign({}, USER, { autoClear: false }));
  const wall0 = Date.now();
  const run = (seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); };
  run(120);   /* 先让车道积厚 */
  const rows = [];
  for (let trip = 1; trip <= 10; trip++) {
    /* 等上一趟收场再点下一趟：每轮请求一次并推进 1 秒看车出没出（请求可能被拒，最多等 180 轮＝180 秒模拟） */
    let seen = false;
    for (let wait = 0; wait < 180 && !seen; wait += 2) { sim.requestPlow("manual", 1); for (let k = 0; k < 12; k++) { run(1 / 60 * 5); if (sim.drawSnapshot(0).plow) { seen = true; break; } } }
    assert.ok(seen, "第 " + trip + " 趟：车出场了");
    for (let wait = 0; wait < 240 && sim.drawSnapshot(0).plow; wait += 1) run(1);
    assert.ok(!sim.drawSnapshot(0).plow, "第 " + trip + " 趟：车收场了");
    /* 等这趟触发的雪崩停稳（雪崩进行中的头部陡坎是活动地形，不是卸雪堆的形状） */
    let settle = 0;
    for (; settle < 180 && (sim.drawSnapshot(0).avalanches || []).length; settle += 1) run(1);
    assert.equal((sim.drawSnapshot(0).avalanches || []).length, 0, "第 " + trip + " 趟：雪崩在 3 分钟内停稳");
    const m = metrics(sim, { W: 1440, H: 900 });
    rows.push("第 " + trip + " 趟后（真实 " + ((Date.now() - wall0) / 1000).toFixed(1) + "s，雪崩停稳 " + settle + "s）：" + fmt(m));
    assert.ok(m.ledgerError <= 1e-9, "第 " + trip + " 趟后账本闭合（" + m.ledgerError.toExponential(2) + "）");
    assert.equal(m.towers, 0, "第 " + trip + " 趟后没有孤立雪柱");
    /* SnowFX 5.2 R4：卸雪带落在丘脚（＝卡片侧沿）起 2–60px。旧写法在紧贴卡片的头几列把容量顶到硬顶 134.4、锥形只往外放低 0.25px/px——
     * 厚雪车道连铲几趟后卡片两侧各立起一个平顶方块，贴卡片那面是竖直雪壁（本夹具原版最大相邻落差 84–111px）。 */
    assert.ok(m.maxJump <= 12, "第 " + trip + " 趟后卸雪没有制造竖直雪壁（最大相邻落差 " + m.maxJump.toFixed(1) + "px ≤ 12）");
  }
  process.stderr.write("\n" + rows.join("\n") + "\n");
  const last = metrics(sim, { W: 1440, H: 900 });
  assert.ok(last.peakL >= 30 && last.peakR >= 30, "十趟之后左右丘体还在（" + last.peakL.toFixed(1) + "/" + last.peakR.toFixed(1) + "）");
});
