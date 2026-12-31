"use strict";
/* SnowFX v2 · I03「五组设置逐项修改、重载、当前配置持久化、总开关和减少动态效果，值与画面一致」
 * 与 CP3「复核全部旧开关及配置读写，逐项映射字段到可见变化。拒绝虚设控制」。
 * 每个设置字段走真实的 provider.mount 接线（15-snow-pack → 模拟／渲染器），只改这一个字段，
 * 断言它在场景里有可见后果。夹具：窗口左条（ground）＋输入卡片顶沿（ledge＝ZCode 的 Dock）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
/* SnowFX 5.2 起静态首帧（预滚后）可能带雪人，Canvas2D 画围巾要读共享风场 raxSnowSimWind（42-scene）——分片清单补上 42。
 * 整包里它一直都在；此前这个夹具没画到雪人，纯属基线上的随机结果。 */
const context = pack.loadFragments(["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "11-render", "12-snow-audio", "14-snow-input", "15-snow-pack", "39-snow-display", "43-decor-layout", "42-scene"], {
  PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null, ZU_DEBUG: [], ZU_TOKENS: pack.PACK_TOKENS });
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function target() { const events = new Map(); return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); } }; }
const ctx2d = { setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {}, arc() {}, restore() {},
  translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {}, drawImage() {}, globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1,
  createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };   /* 接触阴影（rotate）与雪体渐变走得到 */
function makeDom() {
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() { return Object.assign(target(), { style: {}, isConnected: true, setAttribute() {}, getAttribute() {}, getContext: () => ctx2d, remove() { this.removed = true; },
      setPointerCapture() { }, hasPointerCapture() { return false; }, releasePointerCapture() { }, focus() { this.focused = true; } }); } });
  const frames = new Map(); let frame = 0;
  const win = Object.assign(target(), { devicePixelRatio: 1, requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { fn(); return 0; }, clearTimeout() { }, AudioContext: class { } });
  const root = { children: [], appendChild(n) { this.children.push(n); }, querySelectorAll() { return []; } };
  return { doc, win, frames, root };
}
const defaults = context.zuSnowSettingsContract().defaults();
/* 2026-12-21 起默认配置是暴雪鹅毛强风（维护者定版）；这几条 I03 用例要的是「其余项保持安静、只动被测项」的旧轻雪基线，
 * 显式铺一层 CALM 再叠被测项——不再依赖默认值。 */
const CALM = { density: 340, flakeSize: 1, wind: 0, maxPileDepth: 24, blizzard: false, sweepIntervalMin: 3, plowStyle: "classic", plowSpeed: 1,
  treePlacement: "edges", sleighIntervalMin: 10, gifts: true };
const runCalm = (patch, steps, act, options) => run(Object.assign({}, CALM, patch), steps, act, options);

/* 挂载并推进 `steps` 帧，逐步采样；`act(sim)` 在推进前执行一次用户动作，返回值记在 out.act。 */
function run(settingsPatch, steps, act, options) {
  const dom = makeDom(), rings = { count: 0 };
  /* 铃铛换成计数桩：音频要用户手势解锁，这里只验证「设置 → 摇铃调用」的接线（桩只在挂载期间顶替）。 */
  const realBell = context.zuSnowCreateBell;
  const provider = context.zuThemeSnowProvider({ document: dom.doc, window: dom.win, root: dom.root, rng: lcg(963), now: () => 0, isCurrent: () => true,
    enableInteraction: !!(options && options.interaction), subscribeInteractionInvalidation: () => () => { } });
  const run0 = provider.create(), controller = new AbortController();
  const host = { visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark", viewport: { width: 400, height: 200 },
    surfaces: (options && options.surfaces) || [{ id: "floor.l", epoch: 1, kind: "floor", rect: { x: 0, y: 0, width: 24, height: 200 } },
      { id: "composer", epoch: 1, kind: "ledge", rect: { x: 40, y: 176, width: 340, height: 24 }, raised: { left: 60, right: 340, y: 160 } }],
    capabilities: provider.manifest.capabilities.slice() };
  const settings = Object.assign({}, defaults, settingsPatch);
  assert.equal(context.zuSnowSettingsContract().validateSettings(settings), true, "合法设置：" + JSON.stringify(settingsPatch));
  if (options && options.reduceMotion) host.reduceMotion = true;
  const ctx = { scope: context.zuThemeResourceScope(), generation: 1, signal: controller.signal, host, runtime: { quality: (options && options.quality) || "adaptive" }, revoke() { }, degrade() { }, geometryState: null };
  run0.prepare(ctx, settings, controller.signal);
  if (options && options.interaction) context.zuSnowCreateBell = () => ({ enable() { return Promise.resolve(true); }, ring() { rings.count++; }, ringSanta() { rings.count++; }, mute() { }, dispose() { } });
  try { run0.mount(ctx); } finally { context.zuSnowCreateBell = realBell; }
  const sim = run0.geometryState();
  const out = { maxFlakes: 0, meteorsSeen: 0, plowFirst: null, plowStyles: new Set(), sleighs: 0, sleighSanta: new Set(), rings, act: undefined,
    radiusSum: 0, radiusN: 0, radiusMax: 0, vxSum: 0, vxN: 0, vxEarly: 0, giftsSeen: 0, bornN: 0, bornEdgeN: 0 };
  if (act) out.act = act(sim);
  let sleighWas = false;
  for (let i = 0; i < steps; i++) {
    sim.advance(1 / 60);
    const snap = sim.snapshot();
    /* 逐帧累计粒子可见半径、水平速度与窗口地面面上的落点（ corners 比例）——比只看末帧稳。 */
    for (const f of snap.flakes) {
      out.radiusSum += f.visualRadius; out.radiusN++; out.radiusMax = Math.max(out.radiusMax, f.visualRadius);
      out.vxSum += f.vx; out.vxN++;
      if (i < 120) out.vxEarly += Math.abs(f.vx);   /* 头两秒：暴雪爆发期（阵风 ×2.2） */
      /* 刚出生（贴着面顶 3px 内）的雪花：位置＝出生分布，还没被阵风、涡流与松弛改写 */
      if (options && options.bornTop !== undefined && f.region === 0 && f.y < options.bornTop + 3) {
        out.bornN++; if (f.x < 400 * 0.12 || f.x > 400 * 0.88) out.bornEdgeN++;
      }
    }
    out.giftsSeen = Math.max(out.giftsSeen, snap.gifts.length + snap.flyingGifts.length + snap.trees.reduce((a, tr) => a + (tr.hungGifts || []).length, 0));
    out.maxFlakes = Math.max(out.maxFlakes, snap.flakes.length);
    out.meteorsSeen = Math.max(out.meteorsSeen, snap.meteors.length);
    if (snap.plow) { if (out.plowFirst === null) out.plowFirst = i; out.plowStyles.add(snap.plow.style); }
    if (snap.sleigh && !sleighWas) out.sleighs++;
    sleighWas = !!snap.sleigh;
    if (snap.sleigh) out.sleighSanta.add(!!snap.sleigh.santa);
  }
  out.snap = sim.snapshot(); out.ledger = sim.ledger();
  run0.dispose();
  return out;
}
function pileSum(snap, i) { const h = snap.piles[i].heights; return h.reduce((a, b) => a + b, 0); }
const maxH = (r) => Math.max(...r.snap.piles.flatMap((p) => Array.from(p.heights)));

test("I03 天气：强度、大小、风向、厚度逐项有可见后果", () => {
  const low = run({ density: 115 }, 600), high = run({ density: 950 }, 600);
  assert.ok(high.maxFlakes > low.maxFlakes * 2, `强度：粒子数 ${low.maxFlakes} → ${high.maxFlakes}`);
  const small = run({ flakeSize: 0.55 }, 600), big = run({ flakeSize: 1.65 }, 600);
  const rSmall = small.radiusSum / small.radiusN, rBig = big.radiusSum / big.radiusN;
  /* 同一随机序列下每片雪的可见半径严格 ×3；存活样本的平均因大雪花更早触雪而略低于 3× */
  assert.ok(big.radiusMax > small.radiusMax * 2 && big.radiusMax < small.radiusMax * 3.6, `大小 0.55 → 1.65（3×）：最大可见半径 ${small.radiusMax.toFixed(2)} → ${big.radiusMax.toFixed(2)}`);
  assert.ok(rBig > rSmall * 2, `全程平均可见半径 ${rSmall.toFixed(2)} → ${rBig.toFixed(2)}`);
  const west = run({ wind: -1 }, 600), east = run({ wind: 1 }, 600);
  assert.ok(west.vxSum < 0 && east.vxSum > 0, "风向：水平速度随设置反向");
  const thin = run({ maxPileDepth: 10, autoClear: false }, 2400), thick = run({ maxPileDepth: 48, autoClear: false }, 2400);
  assert.ok(maxH(thin) > 7 && maxH(thin) <= 10 * 1.6 + 1e-6, `厚度 10：丘顶 ${maxH(thin).toFixed(1)}（封顶 ≤1.6×10）`);
  assert.ok(maxH(thick) > maxH(thin) * 1.8 && maxH(thick) <= 48 * 1.6 + 1e-6, `厚度 48：丘顶 ${maxH(thick).toFixed(1)}（高于厚度 10，封顶 ≤1.6×48）`);
});

test("I03 积雪：总开关、窗口／Dock／角落各管各的面（V1 的窗口与 Dock 接反已纠正）", () => {
  const still = { autoClear: false };
  /* SnowFX 5.2 R2 复核二：对照也铺 CALM。缺省设置是暴雪＋风 0.7（向右）： flakes 下落途中横漂一两百像素，贴着窗口左缘的
   * 24px 窄条基本在风的背风侧——四分钟能不能接到雪全看随机流（地形演化一变就翻）。这条用例要验的是「总开关开时两面都积雪」，
   * 前提不该挂在风向上；下面的关／只关一项各条本来就是 runCalm。 */
  const on = runCalm(still, 2400);
  assert.ok(pileSum(on.snap, 0) > 0 && pileSum(on.snap, 1) > 0, "对照：窗口地面与输入卡片顶沿都有雪");
  const off = runCalm(Object.assign({ accumulation: false }, still), 2400);
  assert.equal(Math.max(pileSum(off.snap, 0), pileSum(off.snap, 1)), 0, "总开关关：不积雪");
  assert.ok(off.maxFlakes > 0, "总开关关：雪照下");
  const noDock = runCalm(Object.assign({ dockSnow: false }, still), 2400);
  assert.equal(pileSum(noDock.snap, 1), 0, "「Dock 积雪」关：输入卡片顶沿（ZCode 的 Dock）不积雪");
  assert.ok(pileSum(noDock.snap, 0) > 0, "「Dock 积雪」关：窗口地面照常积雪");
  const noWindow = runCalm(Object.assign({ windowSnow: false }, still), 2400);
  assert.equal(pileSum(noWindow.snap, 0), 0, "「窗口积雪」关：窗口地面不积雪");
  assert.ok(pileSum(noWindow.snap, 1) > 0, "「窗口积雪」关：输入卡片顶沿照常积雪");
  /* 角落：单独一条整宽窗口地面（无遮挡、无角色），看刚出生雪花的横向分布——18% 的雪花被偏置到两侧 12%，
   * 于是两侧 24% 的出生占比从 24% 升到约 38%（雪面上的落差随后被相邻列守恒转移摊开，所以不量成型雪面）。 */
  const wideFloor = { surfaces: [{ id: "floor.w", epoch: 1, kind: "floor", rect: { x: 0, y: 190, width: 400, height: 10 } }], bornTop: 190 };
  const bare = Object.assign({ trees: false, sleigh: false, meteors: false, snowballs: false, snowmen: false }, still);
  const bornShare = (r) => (r.bornN ? r.bornEdgeN / r.bornN : 0);
  const corners = runCalm(bare, 600, null, wideFloor), noCorners = runCalm(Object.assign({ cornerSnow: false }, bare), 600, null, wideFloor);
  assert.ok(noCorners.bornN > 500 && Math.abs(bornShare(noCorners) - 0.24) < 0.03 && Math.abs(bornShare(corners) - 0.377) < 0.04,
    `角落：出生在两侧 24% 的雪花占比 ${bornShare(noCorners).toFixed(3)} → ${bornShare(corners).toFixed(3)}（样本 ${noCorners.bornN}／${corners.bornN}；无偏 0.24，有偏 0.82×0.24＋0.18≈0.38）`);
});

test("I03 清扫：自动清扫、间隔（最长相隔，雪满 80% 提前出车）、四款样式、速度", () => {
  /* 低强度＋薄雪花＋厚雪层＋一条 400px 宽的地面：70 秒内雪面撑不到 80%，出车时刻只由间隔决定
   * （缺省夹具里 24px 宽的窄条容量很小，低强度也会在一分钟内积满，不能用来量间隔）。
   * SnowFX 5.2 R2 复核：六种走兽关掉——「只靠降雪填充」的前提不能挂在走兽 AI 上。走兽滚雪球、堆雪人、把雪带回车道，
   * 70 秒里让这条地面的雪量翻倍（填充率 0.40 → 0.79+），正好卡在 80% 阈值上：R2 把脚印深度上限收到 2.5px×体型后
   * 走兽每步带走的雪变少，65.9 秒就越过 80% 提前出车（旧写法停在 0.786，擦线不过——同一条用例两种结论，全看走兽怎么踩雪）。
   * 关掉走兽后基线与 R2 的 70 秒末态逐位相同（雪量 7730.9、填充率 0.403），下面把前提也断言出来。 */
  const gentle = { autoClear: true, density: 40, flakeSize: 0.55, maxPileDepth: 48, buddyPuppy: 0, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 };
  const wide = { surfaces: [{ id: "floor.w", epoch: 1, kind: "floor", rect: { x: 0, y: 190, width: 400, height: 10 } }] };
  /* 雪面填充率＝雪量／容量（capTotal 同式：Σ 上限×列宽），自动清扫的 80% 门读的就是它。 */
  const fillOf = (r) => { const p = r.snap.piles[0]; let mass = 0, cap = 0; for (let i = 0; i < p.heights.length; i++) { const w = p.binEdges ? p.binEdges[i][1] - p.binEdges[i][0] : p.binWidth; mass += p.heights[i] * p.density[i] * w; cap += p.capProfile[i] * w; } return cap > 0 ? mass / cap : 0; };
  /* 注意合并顺序：后一个源的 autoClear 会覆盖前一个——曾经写成 Object.assign({ autoClear: false }, gentle) 实际传的是 true */
  assert.equal(runCalm(Object.assign({}, gentle, { autoClear: false }), 4200, null, wide).plowFirst, null, "自动清扫关：70 秒内不出车");
  const soon = runCalm(Object.assign({ sweepIntervalMin: 1 }, gentle), 4200, null, wide), later = runCalm(Object.assign({ sweepIntervalMin: 5 }, gentle), 4200, null, wide);
  assert.ok(later.snap.piles[0].heights.length > 50, "前提：量的是整条宽地面");
  assert.ok(fillOf(later) < 0.6, `前提：70 秒末雪面填充率 ${fillOf(later).toFixed(3)}，离 80% 的提前出车门有余量`);
  assert.ok(soon.plowFirst !== null && soon.plowFirst >= 3550, `间隔 1 分钟：整分钟后出车（第 ${soon.plowFirst} 帧）`);
  assert.equal(later.plowFirst, null, "间隔 5 分钟：70 秒内不出车");
  const full = runCalm({ autoClear: true, sweepIntervalMin: 5 }, 1200);
  assert.ok(full.plowFirst !== null && full.plowFirst < 3550, `雪面积到 80% 时不必等到间隔（第 ${full.plowFirst} 帧出车）`);
  for (const style of ["classic", "christmas", "gingerbread", "ice"]) {
    const r = runCalm({ autoClear: false, plowStyle: style }, 1, (sim) => sim.requestPlow("manual", 1));
    assert.equal(r.act, true, "手动出车被受理"); assert.deepEqual([...r.plowStyles], [style], "样式：" + style);
  }
  const slow = runCalm({ autoClear: false, plowSpeed: 0.5 }, 90, (sim) => sim.requestPlow("manual", 1)), fast = runCalm({ autoClear: false, plowSpeed: 2.2 }, 90, (sim) => sim.requestPlow("manual", 1));
  const travel = (r) => r.snap.plow ? Math.abs(r.snap.plow.x - (r.snap.plow.dir > 0 ? 40 : 380)) : Infinity;
  assert.ok(travel(fast) > travel(slow) * 1.5, `速度：1.5 秒行程 ${travel(slow).toFixed(1)} → ${travel(fast).toFixed(1)}`);
});

test("I03 圣诞：树、位置、礼物、流星", () => {
  const noTrees = run({ trees: false }, 1, (sim) => sim.addTree());
  assert.equal(noTrees.act, false); assert.equal(noTrees.snap.trees.length, 0, "圣诞树关：不出树");
  const trees = run({ trees: true }, 1, (sim) => sim.addTree());
  assert.equal(trees.act, true); assert.ok(trees.snap.trees.length >= 2, "开：自动种树＋手动加树");
  /* SnowFX v2.1 R2（严格总预算）：缺省夹具的窗口地面只有 24px 宽（预算 8.4px），放不下一棵 50.88px 的树——窄面优先
   * 延迟自动件（theme-snowfx-r2 D01）。「底部／两者」两档要验的是位置开关，给它们一条 200px 宽的地面。 */
  const roomy = { surfaces: [{ id: "floor.l", epoch: 1, kind: "floor", rect: { x: 0, y: 0, width: 200, height: 200 } },
    { id: "composer", epoch: 1, kind: "ledge", rect: { x: 240, y: 176, width: 160, height: 24 }, raised: { left: 260, right: 340, y: 160 } }] };
  const edges = run({ trees: true, treePlacement: "edges" }, 120), floor = run({ trees: true, treePlacement: "floor" }, 120, null, roomy), both = run({ trees: true, treePlacement: "both" }, 120, null, roomy);
  assert.deepEqual([...new Set(edges.snap.trees.map((t) => t.region))], [1], "边缘：树落在输入卡片顶沿");
  assert.ok(floor.snap.trees.length > 0 && floor.snap.trees.every((t) => t.region !== 1), "底部：树落在窗口地面（不上输入卡片顶沿）");
  assert.deepEqual([...new Set(both.snap.trees.map((t) => t.region))].sort(), [0, 1], "两者：两类面都落");
  assert.deepEqual([...new Set(edges.snap.trees.map((t) => t.region))], [1], "边缘：只上输入卡片顶沿");
  /* 礼物：雪橇沿途撒礼盒受「礼物」开关控制；关着时已有礼物清空、树不再生长 */
  const fly = (sim) => sim.requestSleigh("manual", 1);
  const g = run({ sleigh: true, santa: true, gifts: true, autoClear: false }, 400, fly);
  const ng = run({ sleigh: true, santa: true, gifts: false, autoClear: false }, 400, fly);
  assert.equal(g.act, true);
  assert.ok(g.giftsSeen > 0, `礼物开：雪橇飞过撒下礼盒（最多 ${g.giftsSeen} 件）`);
  assert.equal(ng.giftsSeen, 0, "礼物关：同样的雪橇不撒礼盒");
  assert.ok(ng.snap.trees.every((t) => t.growth === 0), "礼物关：树不再生长");
  const meteors = run({ meteors: true }, 30, (sim) => sim.requestMeteor(1)), noMeteors = run({ meteors: false }, 30, (sim) => sim.requestMeteor(1));
  assert.equal(meteors.act, true); assert.equal(meteors.meteorsSeen, 1, "流星开：出现流星");
  assert.equal(noMeteors.act, false); assert.equal(noMeteors.meteorsSeen, 0, "流星关：不受理、不出现");
});

test("I03 雪橇：开关、圣诞老人、间隔、定时附带、铃铛；伙伴数量逐项生效", () => {
  const off = run({ sleigh: false }, 1, (sim) => sim.requestSleigh("manual", 1));
  assert.equal(off.act, false, "雪橇关：不受理");
  const noSanta = run({ sleigh: true, santa: false, autoClear: false }, 60, (sim) => sim.requestSleigh("manual", 1)), santa = run({ sleigh: true, santa: true, autoClear: false }, 60, (sim) => sim.requestSleigh("manual", 1));
  assert.equal(noSanta.act, true); assert.equal(santa.act, true);
  assert.deepEqual([...santa.sleighSanta], [true]); assert.deepEqual([...noSanta.sleighSanta], [false]);
  /* 欢迎雪橇（5.5 秒）两种间隔都有；之后按间隔自动出橇——1 分钟的 100 秒内再出至少一次，30 分钟的不再出 */
  const soon = run({ sleighIntervalMin: 1, autoClear: false }, 6000), later = run({ sleighIntervalMin: 30, autoClear: false }, 6000);
  assert.ok(soon.sleighs >= 2, `间隔 1 分钟：100 秒内出橇 ${soon.sleighs} 次`);
  assert.equal(later.sleighs, 1, `间隔 30 分钟：只有欢迎雪橇（${later.sleighs} 次）`);
  const auto = run({ sleighRelease: true, autoClear: false }, 600), keep = run({ sleighRelease: false, autoClear: false }, 600);
  assert.ok(auto.sleighs >= 1, "定时附带开：10 秒内自动出橇（欢迎雪橇）");
  assert.equal(keep.sleighs, 0, "定时附带关：不手动点就不出橇");
  const none = run({ buddyPuppy: 0, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 }, 600);
  assert.equal(none.snap.buddies.length, 0, "全部 0：没有伙伴");
  const only = run({ buddyPuppy: 0, buddyPenguin: 2, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 }, 600);
  assert.deepEqual([...new Set(only.snap.buddies.map((b) => b.kind))], ["penguin"], "只有企鹅数量为 2：只出现企鹅");
  assert.ok(only.snap.buddies.length >= 1 && only.snap.buddies.length <= 2, "数量上限生效（" + only.snap.buddies.length + "）");
  const one = run({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 }, 600);
  assert.equal(one.snap.buddies.filter((b) => b.kind === "puppy").length, 1, "小狗 1：恰一只");
  /* 铃铛：开启后堆雪人会摇铃（音频上下文需用户手势解锁，这里只验证接线） */
  const bellOn = run({ bell: true, snowmen: true, sleigh: false, autoClear: false }, 1, (sim) => sim.spawnSnowmanNow(0), { interaction: true });
  const bellOff = run({ bell: false, snowmen: true, sleigh: false, autoClear: false }, 1, (sim) => sim.spawnSnowmanNow(0), { interaction: true });
  assert.equal(bellOn.act, true);
  assert.ok(bellOn.rings.count >= 1, "铃铛开：堆雪人触发一次摇铃");
  assert.equal(bellOff.rings.count, 0, "铃铛关：同样动作不响");
});

test("I03 雪球、雪人、暴雪爆发、作用范围", () => {
  const noBalls = run({ snowballs: false }, 1, (sim) => sim.createBall(0, 12));
  assert.equal(noBalls.act, null, "雪球关：建不了球");
  const balls = run({ snowballs: true }, 1, (sim) => sim.createBall(0, 12));
  assert.equal(typeof balls.act, "number", "雪球开：建球");
  const noMen = runCalm({ snowmen: false }, 1, (sim) => sim.spawnSnowmanNow(0));
  assert.equal(noMen.act, false, "雪人关：堆不了");
  const men = runCalm({ snowmen: true }, 1, (sim) => sim.spawnSnowmanNow(0));
  assert.equal(men.act, true, "雪人开：堆雪人");
  /* 暴雪爆发＝开启即来一阵、之后每 45 秒一阵：4 秒内阵风 ×2.2（横扫更猛），粒子配额上限 ×1.6 */
  const calm = runCalm({ blizzard: false, autoClear: false }, 600), burst = runCalm({ blizzard: true, autoClear: false }, 600);
  assert.ok(burst.vxEarly > calm.vxEarly * 1.4, `暴雪爆发：头两秒横向风速总量 ${calm.vxEarly.toFixed(0)} → ${burst.vxEarly.toFixed(0)}`);
  /* 作用范围经宿主读取器进入 snowViewport／表面集合（05-host gate.scope） */
  const readerCtx = pack.loadFragments(["external", "05a-host-gate", "05-host"], {});
  const dom = pack.makeThemeDom({ card: { x: 160, y: 600, w: 880, h: 180 }, dock: { x: 160, y: 540, w: 880, h: 260 }, timeline: { x: 0, y: 40, w: 1200, h: 760 } });
  const views = {};
  for (const scope of ["composer", "workspace", "window"]) {
    const reader = readerCtx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, scope,
      readGate: () => Object.assign(readerCtx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false), { scope }) });
    const snap = reader.read();
    assert.equal(snap.ok, true, "读取成功：" + scope);
    views[scope] = snap.snapshot;
  }
  const key = (v) => JSON.stringify([v.snowViewport, v.surfaces.map((s) => [s.kind, s.role])]);
  assert.notEqual(key(views.composer), key(views.workspace), "输入框周围 ≠ 工作区");
  assert.ok(views.workspace.snowViewport.width < views.window.snowViewport.width ||
    (views.window.snowViewport.width >= views.workspace.snowViewport.width && key(views.window) !== key(views.composer)), "本窗口安全区域不小于工作区");
  assert.ok(new Set([key(views.composer), key(views.workspace), key(views.window)]).size >= 2, "作用范围三档各给出降雪区域：" + JSON.stringify({ composer: key(views.composer), workspace: key(views.workspace), window: key(views.window) }));
});

test("I03 配置读写：结构描述精确匹配、编辑只触碰草稿里的键、性能模式在 runtime 段", () => {
  const contract = context.zuSnowSettingsContract();
  const doc = contract.defaults();
  assert.equal(contract.validateSettings(doc), true);
  assert.notEqual(contract.validateSettings(Object.assign({ futureKnob: 1 }, doc)), true, "未知字段不进 schema（结构描述精确匹配）");
  const uiFields = ["density", "flakeSize", "wind", "maxPileDepth", "accumulation", "windowSnow", "dockSnow", "cornerSnow", "blizzard", "snowballs", "snowmen", "autoClear",
    "sweepIntervalMin", "plowStyle", "plowSpeed", "trees", "treePlacement", "gifts", "meteors", "sleigh", "santa", "sleighIntervalMin", "sleighRelease", "bell",
    "aiWeatherEnabled", "pointerWindEnabled",
    "buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf", "scope",
    /* W4（IF-v2 §G）：三个新用户默认枚举键（legacy 哨兵只在主进程迁移表，不在 spec.defaults）。 */
    "weatherScene", "buddyAutonomy", "snowDetail"];
  assert.deepEqual(Object.keys(doc).sort(), uiFields.sort(), "设置文档的键＝设置面板的 36 个字段，一个不多一个不少（没有虚设控制）");
  assert.equal(Object.prototype.hasOwnProperty.call(doc, "quality"), false, "性能模式在 runtime 段，不混进设置字段");
});

test("I03 静态画面预滚：减少动态效果／节能下首帧就是成型雪景（雪面有积雪、雪花散布整段落程），预滚不记场景统计、不留半路的铲车雪橇", () => {
  /* 模拟层 */
  const metrics = [];
  const mk = (onMetric) => { const s2 = context.zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 24, rng: lcg(963), onMetric,
    surfaces: [{ id: "composer", epoch: 1, kind: "ledge", role: "composer", x0: 40, x1: 380, top: 150, baseY: 176, legal: true },
      { id: "ground", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 400, top: 0, baseY: 200, legal: true, occluders: [{ role: "composer", x: 40, y: 150, width: 340, height: 26 }] }] });
    s2.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); s2.setAccumulationEnabled(true); s2.seedStatic(); return s2; };
  const sim = mk((n) => metrics.push(n));
  assert.equal(sim.preRoll(0), 0); assert.equal(sim.preRoll(-1), 0); assert.equal(sim.preRoll("x"), 0, "非法时长不推进");
  const s0 = sim.snapshot();
  assert.equal(Math.max(pileSum(s0, 0), pileSum(s0, 1)), 0, "刚出生：雪面还没有积雪");
  void s0;
  const t0 = Date.now();
  assert.equal(sim.preRoll(60), 3600, "推进 60 秒＝3600 个定步");
  const ms = Date.now() - t0, s1 = sim.snapshot();
  assert.ok(pileSum(s1, 0) > 200 && pileSum(s1, 1) > 200, "预滚后雪面有积雪：" + [pileSum(s1, 0), pileSum(s1, 1)].map((v) => v.toFixed(0)));
  assert.ok(Math.max(...s1.flakes.map((f) => f.y)) - Math.min(...s1.flakes.map((f) => f.y)) > 60, "雪花散布在整段落程");
  assert.equal(metrics.length, 0, "预滚不记场景统计（落雪计数只算真实看过的雪）");
  assert.equal(s1.plow, null); assert.equal(s1.sleigh, null, "不留半路的铲车／雪橇");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, "质量账本守恒：" + JSON.stringify(sim.ledger()));
  assert.ok(ms < 20000, "一次性预滚在 vm 夹具里也跑得完（本机 " + ms + " ms；主 realm 实测见 results/preRoll-bench.json）");
  assert.ok(s1.landedFlakes > 0, "预滚里的落雪只进场景自身的计数，不进用户统计");
  /* 预滚之后的真实推进照常记账（复审 P0-2 重钉：groundDrag 贴地摩擦回到屏幕底行后，preRoll(5)
   * 的雪量会把这个小世界（400×200、maxDepth 24）的雪面顶到容量上限——满库后落雪全进 capLoss、
   * landedFlakes 计 0 是合法态，base 的 0–3 次本来就是钉在脆弱边缘事件上的。改用 preRoll(2)：
   * 同夹具实测推进期落地计数 81 次、远离 0 边界；「预滚不记统计」断言原样保留。 */
  const metrics2 = [], sim2 = mk((n) => metrics2.push(n));
  sim2.preRoll(2);
  assert.equal(metrics2.length, 0);
  for (let i = 0; i < 900; i++) sim2.advance(1 / 60);
  assert.ok(metrics2.length > 0, "预滚之后的真实推进照常记账（实测 " + metrics2.length + " 次）");
  /* 接线层：减少动态效果（Canvas2D 静态）与节能下，provider 挂载即预滚；动画模式不预滚 */
  const still = run({}, 0, null, { reduceMotion: true }), eco = run({}, 0, null, { quality: "eco" }), live = run({}, 0);
  assert.ok(pileSum(still.snap, 1) > 200 && pileSum(eco.snap, 1) > 200, "静态模式挂载即成型雪景：" + [pileSum(still.snap, 1), pileSum(eco.snap, 1)].map((v) => v.toFixed(0)));
  assert.equal(pileSum(live.snap, 1), 0, "动画模式从空雪面开始（雪是看着落下来的）");
});
