"use strict";
/* SnowFX 4.1 · F15（装饰与玩法）：a＝冰棱／路灯／可点灭篝火／fox／rabbit 访客＋伙伴脚印，b＝六种草稿预设。
 * 固定种子、真实分片；夹具沿用 theme-snowfx-41-integration 的 load()/makeSim()、theme-snowfx-layout 的
 * 装饰布局断言与 theme-pack-settings-ui 的 TEl 表单夹具；渲染对拍用 theme-snowfx-41-render 的
 * miniPixi／recordingCtx 形态。每组先在未改源码上证明失败与原因（实现前人工核对）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { TEl } = require("./helpers/mini-dom.cjs");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];

function makeSim(opts) {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const surfaces = (opts && opts.surfaces) || [{ id: "ledge", epoch: 0, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true }];
  const rest = Object.assign({}, opts || {});
  delete rest.surfaces;
  return api.zuSnowCreateSimulation(Object.assign({ width: 600, height: 400, maxDepth: 24, rng: lcg(963), snowBody: true, surfaces }, rest));
}
function settle(sim, seconds) { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); }

/* ---------- F15-a 冰棱（accumulation＋dockSnow 才出现、每端 ≤3、面消失/变窄收回） ---------- */
test("F15-a 冰棱：檐口积雪后两端各挂一串（每端 ≤3、长度 0.3–1.0 缩放）；关 Dock 积雪／关积雪没有；面消失或变窄随之收回", () => {
  const sim = makeSim();
  sim.configure({ density: 950, flakeSize: 1, wind: 0, busy: false });
  sim.setAccumulationEnabled(true);
  settle(sim, 60);
  const ic = sim.drawSnapshot().icicles;
  assert.ok(ic.length > 0, "檐口积雪后出现冰棱：" + ic.length + " 枚");
  const spans = sim.drawSnapshot().piles[0].supportSpan;
  const ends = [{ x: spans.left + 6, n: 0 }, { x: spans.right - 6, n: 0 }];
  for (const item of ic) {
    assert.equal(item.region, 0);
    assert.ok(item.len > 0 && item.len <= 22 + 1e-9, "针长在 (0, 22]：" + item.len.toFixed(2));
    assert.ok(item.k >= 0 && item.k <= 2, "串内下标 0..2");
    const end = Math.abs(item.x - ends[0].x) < Math.abs(item.x - ends[1].x) ? ends[0] : ends[1];
    end.n++;
  }
  assert.ok(ends[0].n >= 1 && ends[0].n <= 3, "左端 ≤3 枚：" + ends[0].n);
  assert.ok(ends[1].n >= 1 && ends[1].n <= 3, "右端 ≤3 枚：" + ends[1].n);

  const noDock = makeSim({ ledgeSnow: false });
  noDock.configure({ density: 950, flakeSize: 1, wind: 0, busy: false });
  noDock.setAccumulationEnabled(true);
  settle(noDock, 30);
  assert.equal(noDock.drawSnapshot().icicles.length, 0, "「Dock 积雪」关：檐口不积雪也就没有冰棱");

  const noAcc = makeSim();
  noAcc.configure({ density: 950, flakeSize: 1, wind: 0, busy: false });
  noAcc.setAccumulationEnabled(false);
  settle(noAcc, 30);
  assert.equal(noAcc.drawSnapshot().icicles.length, 0, "「积雪」总开关关：没有冰棱");

  assert.equal(sim.setGeometry([{ id: "ground", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }], { width: 600, height: 400 }), true);
  assert.equal(sim.drawSnapshot().icicles.length, 0, "檐面消失：冰棱随之收回");
  assert.equal(sim.setGeometry([{ id: "ledge2", epoch: 2, kind: "ledge", role: "composer", x0: 100, x1: 138, top: 300, baseY: 400, legal: true }], { width: 600, height: 400 }), true);
  settle(sim, 20);
  assert.equal(sim.drawSnapshot().icicles.length, 0, "檐面窄于 48px：挂不下，收回");
});

/* ---------- F15-a 路灯（trees 开才进分配器；35% 预算；每 pane ≤2；窄 pane 先藏路灯再藏树） ---------- */
test("F15-a 路灯：随「圣诞树」开关进 43 分配器（35% 严格预算、不豁免）、每 pane ≤2 盏、让位给礼物；树关灯收回", () => {
  const wide = makeSim({ surfaces: [{ id: "ground", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }] });
  wide.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  wide.configureTrees({ enabled: true, placement: "floor", gifts: true });
  let lamps = wide.drawSnapshot().lamps;
  assert.equal(lamps.length, 2, "600px 地面：落两盏（每 pane ≤2）：" + lamps.length);
  const stats = wide.decorStats();
  assert.ok(stats.auto.maxPaneRatio <= 0.35 + 1e-9, "路灯计入 35% 严格总预算：" + stats.auto.maxPaneRatio.toFixed(3));
  const lampItem = wide.decorItem(lamps[0].id);
  assert.ok(lampItem && lampItem.kind === "lamp" && lampItem.user === false, "分配器里的自动立件：" + JSON.stringify(lampItem));
  wide.configureTrees({ enabled: false, placement: "floor", gifts: true });
  assert.equal(wide.drawSnapshot().lamps.length, 0, "「圣诞树」关：路灯收回（schema 不加键，trees 是它的既有开关映射）");

  /* 窄 pane（预算 70px：树 50.88 落位后剩 19.12 < 16+18）：路灯先被隐藏，树与礼物的既有契约不动。 */
  const narrow = makeSim({ surfaces: [{ id: "floor.n", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 200, top: 0, baseY: 400, legal: true }] });
  narrow.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  narrow.configureTrees({ enabled: true, placement: "floor", gifts: true });
  assert.equal(narrow.drawSnapshot().lamps.length, 0, "窄 pane：路灯隐藏");
  assert.ok(narrow.snapshot().trees.length >= 1, "窄 pane：树仍在（先藏路灯再藏树）");
  narrow.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true });
  assert.equal(narrow.requestSleigh("manual", 0), true, "雪橇起飞撒礼物");
  settle(narrow, 8);
  const giftSeen = narrow.snapshot().gifts.length + narrow.snapshot().flyingGifts.length + narrow.snapshot().giftQueue.pending;
  assert.ok(giftSeen >= 1, "窄 pane：礼物照常落位或在途/排队（" + giftSeen + "）——路灯没有挤掉礼物的位");

  /* 两条地面同一 pane（显式 paneKey）：灯的 pane 上限仍是 2（不是每面 2）。 */
  const twin = makeSim({ surfaces: [{ id: "f1", epoch: 0, kind: "floor", role: "ground", paneKey: "p", x0: 0, x1: 300, top: 0, baseY: 400, legal: true },
    { id: "f2", epoch: 0, kind: "floor", role: "ground", paneKey: "p", x0: 300, x1: 600, top: 0, baseY: 400, legal: true }] });
  twin.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  twin.configureTrees({ enabled: true, placement: "floor", gifts: true });
  assert.ok(twin.drawSnapshot().lamps.length <= 2, "同 pane 两条面：路灯仍 ≤2（实测 " + twin.drawSnapshot().lamps.length + "）");
});

/* ---------- F15-a 篝火（sleigh 开才落位；点击切换；宿主控件守卫；resetScene 复位） ---------- */
test("F15-a 篝火：随「雪橇」开关落位（最多 1 处）；campfireAt 命中切换点燃／熄灭；resetScene 复位；关雪橇收回", () => {
  const sim = makeSim({ surfaces: [{ id: "ground", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  assert.equal(sim.drawSnapshot().campfire, null, "雪橇关：没有篝火");
  sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true });
  const cf = sim.drawSnapshot().campfire;
  assert.ok(cf && cf.lit === false, "雪橇开：地面上落一处篝火（未点燃）");
  const stats = sim.decorStats();
  assert.ok(stats.auto.maxPaneRatio <= 0.35 + 1e-9, "篝火计入 35% 预算：" + stats.auto.maxPaneRatio.toFixed(3));

  assert.equal(sim.campfireAt(cf.x + 60, cf.y), false, "半径外（≤22px）不命中");
  assert.equal(sim.campfireAt(cf.x, cf.y + 50), false, "纵向远处不命中");
  assert.equal(sim.campfireAt(cf.x + 4, cf.y), true, "命中");
  assert.equal(sim.drawSnapshot().campfire.lit, true, "点击＝点燃");
  assert.equal(sim.campfireAt(cf.x + 4, cf.y), true, "再点");
  assert.equal(sim.drawSnapshot().campfire.lit === false, true, "再点＝熄灭（光与烟随之停）");
  sim.campfireAt(cf.x + 4, cf.y);
  assert.equal(sim.drawSnapshot().campfire.lit, true, "为 resetScene 备好点燃态");
  sim.resetScene();
  assert.equal(sim.drawSnapshot().campfire.lit === false, true, "resetScene 复位点燃状态");
  sim.configureSleigh({ enabled: false, autoRelease: false, intervalMin: 10, santa: true });
  assert.equal(sim.drawSnapshot().campfire, null, "「雪橇」关：篝火收回（schema 不加键，sleigh 是它的既有开关映射）");
});

/* ---------- F15-a 篝火点击走真实输入链（宿主控件守卫在前） ---------- */
test("F15-a 输入链：campfireAt 在「点树」之前命中并切换；宿主控件上的按下不触发", () => {
  const pack14 = pack.loadFragments(["14-snow-input"], {});
  function makeTarget() {
    const events = new Map();
    return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); },
      emit(n, event = {}) { const fn = events.get(n); if (fn) fn(event); } };
  }
  function fixture(simulation) {
    const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
    const doc = Object.assign(makeTarget(), { visibilityState: "visible", createElement() { return Object.assign(makeTarget(), { style: {}, setAttribute() {}, getAttribute: () => null, focus() {}, setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {}, remove() {} }); } });
    const win = makeTarget();
    const input = pack14.zuSnowCreateInput({ document: doc, window: win, root, simulation,
      surfaces: [{ kind: "floor", rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => true, subscribeInvalidation: () => () => {} });
    return { input, doc };
  }
  const calls = [];
  const sim = { grabBuddy: () => null, grabBallAt: () => null, grabGiftAt: () => null, grabTreeAt: () => null, grabSnowmanAt: () => null,
    campfireAt: (x, y) => { calls.push(["fire", x, y]); return true; }, tapTree: () => { calls.push(["tree"]); } };
  const f = fixture(sim);
  assert.ok(f.input.mount());
  f.doc.emit("pointerdown", { pointerId: 1, button: 0, clientX: 30, clientY: 60, timeStamp: 10, cancelable: true, preventDefault() {}, target: {} });
  assert.deepEqual(calls, [["fire", 30, 60]], "按下命中篝火：切换状态、不再走点树");
  assert.equal(calls.some((c) => c[0] === "tree"), false, "「点树」被篝火命中短路");
  const sim2 = { grabBuddy: () => null, grabBallAt: () => null, grabGiftAt: () => null, grabTreeAt: () => null, grabSnowmanAt: () => null,
    campfireAt: () => { calls.push(["fire-host"]); return true; }, tapTree: () => { calls.push(["tree-host"]); } };
  const f2 = fixture(sim2);
  assert.ok(f2.input.mount());
  f2.doc.emit("pointerdown", { pointerId: 1, button: 0, clientX: 30, clientY: 60, timeStamp: 20, cancelable: true, preventDefault() {},
    target: { closest: () => ({ tag: "button" }) } });
  assert.equal(calls.some((c) => c[0] === "fire-host"), false, "宿主控件上的按下：守卫在链首，篝火不切换");
  f.input.dispose(); f2.input.dispose();
});

/* ---------- F15-a fox／rabbit 访客（各 ≤1、总量 ≤ 既有上限＋2、复用行为机） ---------- */
test("F15-a 访客：任一伙伴计数 > 0 才低频到访（90–150s），各自至多 1 只，总在场 ≤14＋2；地面客人不上檐口", () => {
  const sim = makeSim({ buddies: true, surfaces: [
    { id: "ledge", epoch: 0, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true },
    { id: "ground", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  let fox = 0, rabbit = 0, total = 0, foxSeen = 0, rabbitSeen = 0;
  for (let i = 0; i < 200 * 60; i++) {
    sim.advance(1 / 60);
    const snap = sim.snapshot();
    fox = 0; rabbit = 0;
    for (const b of snap.buddies) {
      if (b.kind === "fox") fox++;
      else if (b.kind === "rabbit") rabbit++;
    }
    foxSeen = Math.max(foxSeen, fox); rabbitSeen = Math.max(rabbitSeen, rabbit);
    total = Math.max(total, snap.buddies.length);
    assert.ok(fox <= 1, "fox 同时至多 1 只");
    assert.ok(rabbit <= 1, "rabbit 同时至多 1 只");
    assert.ok(snap.buddies.length <= 16, "总在场上限＝既有 14＋2：" + snap.buddies.length);
  }
  assert.ok(foxSeen >= 1 && rabbitSeen >= 1, "200 秒内 fox／rabbit 各到访过（首访 90–150s）：" + foxSeen + "/" + rabbitSeen);
  assert.ok(total >= 6, "既有六种伙伴照常在场：" + total);
});

/* ---------- F15-a 伙伴脚印（F11 第一个真实消费者：走过雪面留脚印、质量守恒） ---------- */
test("F15-a 脚印：伙伴走过雪面产生 footprints；stampFoot 列内压实守恒（面质量不变）；账本误差不变", () => {
  const sim = makeSim({ buddies: true, surfaces: [
    { id: "ledge", epoch: 0, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true },
    { id: "ground", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }] });
  sim.configure({ density: 950, flakeSize: 1, wind: 0, busy: false });
  sim.setAccumulationEnabled(true);
  settle(sim, 45);
  const before = sim.ledger();
  settle(sim, 20);
  const after = sim.ledger();
  const prints = sim.snapshot().footprints;
  assert.ok(prints.length > 0, "伙伴走过雪面留下脚印：" + prints.length + " 枚");
  for (const fp of prints) {
    assert.deepEqual(Object.keys(fp).sort(), ["dx", "dy", "life", "region", "rx", "ry", "t0", "x"], "记录形状固定八键");
    assert.ok(fp.region === 0 || fp.region === 1);
  }
  /* 脚印跟脚走（1.3.2 后段）：左右脚交替（dx／dy 双符号）、印面按物种脚宽表×scale 折算
   * （本夹具只有地面与檐口伙伴：scale 0.84–1.06、脚宽 22–26 → rx 3.6–5.3）。 */
  assert.ok(prints.every((fp) => fp.rx > 0 && fp.ry > 0 && fp.ry < fp.rx), "伙伴步印全部带印面尺寸");
  assert.ok(prints.some((fp) => fp.dx > 0) && prints.some((fp) => fp.dx < 0), "左右脚交替：dx 双符号都有");
  assert.ok(prints.some((fp) => fp.dy > 0) && prints.some((fp) => fp.dy < 0), "近远脚交替：dy 双符号都有");
  assert.ok(prints.every((fp) => fp.rx >= 3.4 && fp.rx <= 5.5), "印面尺寸落在物种脚宽折算区间：" +
    Math.min(...prints.map((fp) => fp.rx)).toFixed(2) + "–" + Math.max(...prints.map((fp) => fp.rx)).toFixed(2));
  assert.ok(Math.abs(after.error) <= after.input * 0.001, "账本守恒在既有家族容差内（≤0.1% 输入，同 F11 门槛）："
    + after.error.toExponential(2) + " / 输入 " + after.input.toFixed(0));
  /* 手动批量 stampFoot：面质量逐位不变（列内高度↔密度交换）。 */
  const mass0 = sim.ledger().pile;
  for (let k = 0; k < 40; k++) sim.stampFoot(1, 40 + k * 12, 6 + (k % 4), 0.25);
  const mass1 = sim.ledger().pile;
  assert.ok(Math.abs(mass1 - mass0) < 1e-9, "stampFoot 守恒：面质量 " + mass0.toFixed(6) + " → " + mass1.toFixed(6));
});

/* ---------- F15-b 六种草稿预设（21-settings-ui：合并进草稿、只写已有键、validate 通过） ---------- */
function makeUiHarness(appearance) {
  const ctx = pack.loadFragments(["01-config", "21-settings-ui"], { ZU_TOKENS: pack.PACK_TOKENS });
  const slot = new TEl("div");
  const sent = [];
  TEl.prototype.getContext = function () {
    return { setTransform() {}, save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {},
      fillRect() {}, stroke() {}, clearRect() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {},
      createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) };
  };
  const ui = ctx.zuThemeCreateSettingsUi({ slot, post: (type, payload) => sent.push(Object.assign({ type }, payload)),
    contract: ctx.zuSnowSettingsContract(), statsClear: () => {}, status: () => null, appearance: appearance || "dark" });
  function dispatch(type, target, extra = {}) {
    const handler = slot.listeners.find(([t]) => t === type);
    assert.ok(handler, type + " listener bound");
    handler[1]({ target, ...extra });
  }
  return { ctx, slot, sent, ui, dispatch, contract: ctx.zuSnowSettingsContract() };
}
test("F15-b 六预设：按钮在「天气」分区上方、点击合并进当前草稿（只写预设键、其余保留）、emitEdit 过 validateSettings", () => {
  const h = makeUiHarness();
  const draft0 = h.contract.defaults();
  draft0.autoClear = false; draft0.santa = false; draft0.sleighIntervalMin = 30;   /* 用户现值（预设未给出的键） */
  h.ui.open({ settings: draft0, runtime: { quality: "balanced" } });
  const buttons = h.slot.querySelectorAll("[data-theme-preset]");
  assert.equal(buttons.length, 6, "六个预设按钮：" + buttons.length);
  const form = h.slot.querySelector(".zu-theme-form");
  assert.ok(form, "表单容器在场");
  const formHtml = form.innerHTML;
  assert.ok(formHtml.indexOf("zu-theme-presets") >= 0 && formHtml.indexOf("zu-theme-presets") < formHtml.indexOf("zu-theme-section"),
    "预设行在「天气」分区上方");
  h.dispatch("click", buttons[0]);
  const edit = h.sent.filter((m) => m.type === "edit").at(-1);
  assert.ok(edit, "点击预设发出 edit");
  assert.equal(edit.valid, true, "合并后的草稿通过 validateSettings");
  assert.equal(edit.settings.density, 90, "预设键写入草稿（静夜微雪 density 90）");
  assert.equal(edit.settings.flakeSize, 0.75, "预设键写入草稿（flakeSize 0.75）");
  assert.equal(edit.settings.buddyPuppy, 0, "预设给出的键写入（buddyPuppy 0）");
  assert.equal(edit.settings.autoClear, false, "预设未给出的键保留用户现值（autoClear false）");
  assert.equal(edit.settings.santa, false, "其余字段保留（santa false）");
  assert.equal(edit.settings.sleighIntervalMin, 30, "其余字段保留（sleighIntervalMin 30）");
  assert.equal(edit.runtime.quality, "balanced", "runtime.quality 随草稿上送且不被预设改写");
  /* 每个预设都合法：只写 33 个已有键、bell 一律 false、quality 不在预设里、全部值过 schema。 */
  const presets = h.ctx.zuThemeSettingsPresets();
  const keys33 = Object.keys(h.contract.spec.fields);
  assert.equal(Object.keys(presets).length, 6, "六个预设：静夜微雪／漫天飞雪／圣诞雪夜／极地暴雪／摸鱼游乐场／冬日晨光");
  for (const [id, preset] of Object.entries(presets)) {
    for (const key of Object.keys(preset.values)) {
      assert.ok(keys33.includes(key), id + " 只写已有键：" + key);
      assert.notEqual(key, "quality", "quality 不在预设里");
    }
    assert.equal(preset.values.bell, false, id + " bell 一律 false");
    const merged = Object.assign({}, h.contract.defaults(), preset.values);
    assert.equal(h.contract.validateSettings(merged), true, id + " 合并默认草稿后仍是合法设置");
  }
  /* 依赖规则照常：静夜微雪（trees/sleigh 关）点完后 treePlacement 因依赖被禁用。 */
  h.ui.open({ settings: h.contract.defaults(), runtime: { quality: "adaptive" } });
  h.dispatch("click", h.slot.querySelectorAll("[data-theme-preset]")[0]);
  const placement = h.slot.querySelectorAll("[data-theme-field=\"treePlacement\"]")[0];
  assert.equal(placement.disabled, true, "预设把树和雪橇关掉后，treePlacement 的 dependencyOf 禁用规则照常生效");
});

test("F15-b 推荐高亮只是提示：深浅主题只换推荐按钮、不自动写草稿；点字段后按钮组不保持选中态", () => {
  const dark = makeUiHarness("dark"), light = makeUiHarness("light");
  for (const [h, want] of [[dark, "quiet-night"], [light, "morning-light"]]) {
    h.ui.open({ settings: h.contract.defaults(), runtime: { quality: "adaptive" } });
    const marked = h.slot.querySelectorAll("[data-preset-recommended]");
    assert.equal(marked.length, 1, "恰好一个推荐高亮（提示，不写入）：" + marked.length);
    assert.equal(marked[0].getAttribute("data-theme-preset"), want, "外观决定的推荐预设：" + want);
    const before = JSON.stringify(h.sent);
    const density = h.slot.querySelectorAll("[data-theme-field=\"density\"]")[0];
    density.value = "620";
    h.dispatch("input", density);
    assert.notEqual(JSON.stringify(h.sent), before, "点字段发出 edit（草稿语义不变）");
    const edits = h.sent.filter((m) => m.type === "edit");
    assert.equal(edits.at(-1).settings.density, 620, "推荐高亮从未写草稿：只有字段自己的变化");
    assert.equal(edits.at(-1).settings.buddyPuppy, 1, "点字段不会把预设值带进草稿");
  }
});

test("预设选中态：点中的按钮带 data-preset-active（底色跟随）、推荐高亮让位；再改字段／恢复默认／重开面板即摘掉", () => {
  const h = makeUiHarness("dark");
  h.ui.open({ settings: h.contract.defaults(), runtime: { quality: "adaptive" } });
  const button = (id) => h.slot.querySelectorAll("[data-theme-preset]").find((b) => b.getAttribute("data-theme-preset") === id);
  assert.equal(h.slot.querySelectorAll("[data-preset-active]").length, 0, "刚打开：没有选中的预设");
  h.dispatch("click", button("snow-globe"));
  let active = h.slot.querySelectorAll("[data-preset-active]");
  assert.equal(active.length, 1, "点中后恰有一个选中态：" + active.length);
  assert.equal(active[0].getAttribute("data-theme-preset"), "snow-globe", "选中的是被点的那个");
  assert.equal(button("snow-globe").hasAttribute("data-preset-active"), true, "选中态落在被点的按钮上");
  assert.equal(h.slot.querySelectorAll("[data-preset-recommended]").length, 0, "有选中预设时推荐高亮让位（两枚不同亮）");
  h.dispatch("click", button("polar-storm"));
  active = h.slot.querySelectorAll("[data-preset-active]");
  assert.equal(active.length === 1 && active[0].getAttribute("data-theme-preset") === "polar-storm", true, "换点另一个：选中态跟着换");
  const density = h.slot.querySelectorAll("[data-theme-field=\"density\"]")[0];
  density.value = "620";
  h.dispatch("input", density);
  assert.equal(h.slot.querySelectorAll("[data-preset-active]").length, 0, "改字段后不再是「某个预设」：选中态摘掉");
  assert.equal(h.slot.querySelectorAll("[data-preset-recommended]").length, 1, "摘掉后推荐高亮回来");
  h.dispatch("click", button("snow-globe"));
  assert.equal(h.slot.querySelectorAll("[data-preset-active]").length, 1, "再点预设：选中");
  h.dispatch("click", h.slot.querySelector("[data-theme-action=\"reset\"]"));
  assert.equal(h.slot.querySelectorAll("[data-preset-active]").length, 0, "恢复默认草稿：选中态清掉");
  h.dispatch("click", button("snow-globe"));
  h.ui.open({ settings: h.contract.defaults(), runtime: { quality: "adaptive" } });
  assert.equal(h.slot.querySelectorAll("[data-preset-active]").length, 0, "重开面板：不沿用上次的选中态");
  /* 样式：选中态与推荐高亮同一份底色规则；两条新开关的说明独占第二行。 */
  const css = h.ctx.zuThemeSettingsCss();
  assert.ok(css.indexOf(".zu-theme-presets>button[data-preset-recommended],.zu-theme-form .zu-theme-presets>button[data-preset-active]{") >= 0,
    "选中态与推荐高亮共用同一条底色规则");
  assert.ok(css.indexOf(".zu-theme-grid>label>.zu-pnote{flex:0 0 100%;") >= 0, "说明文字独占整行（两行版式）");
  const html = h.ctx.zuThemeSettingsHtml((zh) => zh);
  for (const key of ["aiWeatherEnabled", "pointerWindEnabled"]) {
    const at = html.indexOf('data-theme-field="' + key + '"');
    assert.ok(at >= 0 && html.indexOf("默认关", at - 80) < 0 || html.lastIndexOf("默认关", at) < html.lastIndexOf("<label", at), key + " 标签不带「默认关」");
    assert.ok(new RegExp('<input data-theme-field="' + key + '" type="checkbox" /><span class="pnote zu-pnote">').test(html), key + " 说明紧随开关、带 zu-pnote");
  }
  assert.equal(html.indexOf("默认关）"), -1, "表单里不再有「默认关」括注");
});

/* ---------- F15-a 双后端对拍：同一快照的新装饰数量一致 ---------- */
test("F15-a 对拍：Canvas2D 与 GPU 对同一快照画出的路灯／冰棱／篝火／访客数量一致", () => {
  const snapshot = { viewport: { width: 400, height: 200 }, clock: 2.5, appearance: "dark", visible: true, focused: true, busy: false, reduceMotion: false,
    piles: [], flakes: [], balls: [], snowmen: [], trees: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [],
    clumps: [], glints: [], sparkles: [], bursts: [], auroras: [], meteors: [], ladders: [], footprints: [], buddies: [],
    lamps: [{ id: "lamp.a.0", region: 0, x: 90, y: 180 }, { id: "lamp.a.1", region: 0, x: 290, y: 180 }],
    icicles: [{ region: 0, x: 46, y: 150, len: 18, k: 0 }, { region: 0, x: 56, y: 150, len: 10, k: 1 }, { region: 0, x: 354, y: 150, len: 14, k: 2 }],
    campfire: { id: "campfire.a", region: 0, x: 200, y: 180, lit: true },
    buddies: [{ id: 1, kind: "fox", idx: 6, region: 0, x: 120, y: 178, dir: 1, scale: 1, hopY: 0, tilt: 0, pawSwing: 0, scaleX: 1, scaleY: 1, wallSide: 0, spinT: 0, spinDur: 0, walking: true },
      { id: 2, kind: "puppy", idx: 0, region: 0, x: 320, y: 178, dir: -1, scale: 1, hopY: 0, tilt: 0, pawSwing: 0, scaleX: 1, scaleY: 1, wallSide: 0, spinT: 0, spinDur: 0, walking: true }] };
  /* GPU 侧（miniPixi 桩，同 theme-snowfx-41-render 的形态） */
  function miniPixi() {
    class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.alpha = 1; this.renderable = true; this.destroyed = false;
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } }; }
      addChild(c) { c.parent = this; this.children.push(c); return c; } destroy() { this.children = []; this.destroyed = true; } }
    class Sprite extends Node { constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.rotation = 0; this.tint = 0xffffff; this.blendMode = "normal"; this._w = 0; this._h = 0; }
      set width(v) { this._w = v; } get width() { return this._w; } set height(v) { this._h = v; } get height() { return this._h; } }
    class Graphics extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; }
      closePath() { return this; } fill() { return this; } stroke() { return this; } circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
    class Buffer { constructor(data) { this.data = data; } update() {} }
    class Geometry { constructor(opts) { this.buffers = {}; for (const [name, attribute] of Object.entries(opts.attributes)) this.buffers[name] = new Buffer(attribute.buffer); this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
      addAttribute(name, attr) { this.buffers[name] = attr.buffer instanceof Buffer ? attr.buffer : new Buffer(attr.buffer); } getBuffer(n) { return this.buffers[n]; } getIndex() { return this.index; } }
    class Shader { static from(opts) { const groups = {}; for (const [gk, gv] of Object.entries(opts.resources || {})) { const isGroup = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x); if (!isGroup) { groups[gk] = gv; continue; } const uniforms = {}; for (const [uk, uv] of Object.entries(gv)) uniforms[uk] = uv.value; groups[gk] = { uniforms }; } return new Shader(groups); } constructor(resources) { this.resources = resources; } }
    class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
    class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1; this.pixelWidth = 96; this.pixelHeight = 44; this.width = 48; this.height = 22; } }
    class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
    class Texture { constructor(opts) { this.source = opts && opts.source; this.frame = opts && opts.frame; this.destroyed = false; } static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); } destroy() { this.destroyed = true; } }
    const fakeCtx = () => ({ save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, clip() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) });
    const doc = { createElement: () => ({ width: 0, height: 0, getContext: fakeCtx }) };
    return { Pixi: { Container: Node, Sprite, Graphics, CanvasSource, Texture, Rectangle, Geometry, Shader, Mesh }, doc };
  }
  const gpuApi = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"], ["raxCreateSnowTaleScene"],
    { window: { devicePixelRatio: 2 }, FX: null });
  const { Pixi, doc: gpuDoc } = miniPixi();
  const gpuHost = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 140, width: 400, height: 60 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const stage = new Pixi.Container();
  const gpuScene = gpuApi.raxCreateSnowTaleScene({ Pixi, document: gpuDoc, simulation: { advance() {}, drawSnapshot: () => snapshot, wind: () => ({ x: 0, t: 0 }), activeTime: () => 2.5 }, host: gpuHost, now: () => 0, flakePath: "sprite" });
  gpuScene.mount({ app: { renderer: { resolution: 2, gl: { VERSION: 1, getParameter: () => "WebGL 2.0" } } }, stage });
  gpuScene.render();
  const gpuDecor = gpuScene.getStats().decor;
  gpuScene.dispose();

  /* Canvas2D 侧（recording ctx：画过即记录，drawImage 全参落账） */
  const c2dApi = pack.loadFragments(["00-winter-shapes", "02-core", "01-config", "11-render", "39-snow-display", "43-decor-layout"], { ZU_TOKENS: pack.PACK_TOKENS });
  const draws = [];
  const ctx2d = { canvas: null, globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", lineJoin: "", shadowBlur: 0, shadowColor: "",
    setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, closePath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    fill() {}, stroke() {}, arc() {}, ellipse() {}, roundRect() {}, fillRect() {}, translate() {}, scale() {}, rotate() {},
    createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }),
    drawImage(...args) { draws.push(args); } };
  const target = () => { const events = new Map(); return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); } }; };
  const c2dDoc = Object.assign(target(), { visibilityState: "visible", createElement() { return Object.assign(target(), { style: {}, width: 0, height: 0, getContext: () => ctx2d, remove() {}, setAttribute() {}, getAttribute: () => null }); } });
  const c2dWin = Object.assign(target(), { devicePixelRatio: 1, requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  const renderer = c2dApi.zuThemeCreateRenderer({ document: c2dDoc, window: c2dWin, root: { children: [], appendChild() {} }, scope: { defer() {} },
    simulation: { drawSnapshot: () => snapshot, wind: () => ({ x: 0, t: 0 }), activeTime: () => 2.5 }, now: () => 0, isCurrent: () => true, quality: "eco" });
  const hostSnapshot = Object.assign({}, snapshot, { surfaces: [{ rect: { x: 0, y: 140, width: 400, height: 60 } }] });   /* mount 吃宿主快照：surfaces 带矩形 */
  assert.equal(renderer.mount(hostSnapshot), true, "Canvas2D 挂载（eco：单帧静态绘制）");
  const c2dDecor = renderer.diagnostics().decor;
  const lampCvDraws = draws.filter((a) => a.length === 5 && a[3] === 26 && a[4] === 64).length;   /* 5 参整贴图：宽 26 高 64 */
  /* 两边对象跨 vm realm：按 JSON 往返取纯数据再比对（同 theme-catalog 夹具的口径） */
  assert.deepEqual(JSON.parse(JSON.stringify(c2dDecor)), JSON.parse(JSON.stringify(gpuDecor)),
    "两后端的新装饰计数一致：" + JSON.stringify({ c2d: c2dDecor, gpu: gpuDecor }));
  assert.equal(c2dDecor.lamps, 2, "两盏路灯都画了");
  assert.equal(c2dDecor.icicles, 3, "三枚冰棱都画了（每端 ≤3）");
  assert.equal(c2dDecor.campfire, 1, "篝火画了（点燃：光晕与烟也在同一帧）");
  assert.equal(c2dDecor.visitors, 1, "fox 访客画了（Canvas2D 图纸来自 39 的 RAX_SNOW_BUDDY_SHAPES_EXTRA）");
  assert.ok(lampCvDraws >= 2, "路灯确实经 drawImage 上屏：" + lampCvDraws);
});
