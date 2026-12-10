/* overlay-pet-env-dplus2-fx.test.cjs —— D+2 专项 fx 生产核心扩展（W-A）。
 * 覆盖：AC-D2-02/M-D2-3 own 实例槽位豁免；§1.1 o.canvas 自带画布 + setCanvasSize(w,h,d)
 * （语义同 applyGeometry：同值零写零重建零重画、变值补帧）；§1.2 demoCat 演示类目（own 消费、
 * 资格门跳过、值比较进 changed、生产实例 classify 路径优先）；AC-D2-04/05/06 多区域 setRegion
 * （并集盒几何、逐区域 clip+平移绘制、每区域专属粒子、regionMax 确定性截取、幂等早退、
 * F02 三分类多区域版、单元素数组等价单区域、全空等价 setRegion(null)）；AC-D2-08/M-D2-6
 * 昼夜时相墙钟源（单调注入不改变桶判定）；AC-D2-10/M-D2-4 frost 生产侧停车（稳态 rAF=0、
 * 变更恰一帧、fog 不受影响）；AC-D2-12 多区域合计受控（regionMax×local、union backing ≤2M）。
 * 加载方式与 overlay-pet-env-fx.test.cjs 同：vm 拼接 core+fx 源码，全桩零 DOM 零联网。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");

const T0 = 1700000000000;
const SRC = readOverlayPart("05-pet-env-core.js") + "\n" + readOverlayPart("05-pet-env-fx.js");

const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt };
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-env-core+fx.js" });
const pc4CreateEnvFx = sandbox.pc4CreateEnvFx;
const BUDGET = sandbox.ZU_PC4_ENV_BUDGET;

/* 时相观测调色板（M-D2-6 杀手面）：只提供 env-sun 正午变体，dawn/dusk 变体缺席——
 * day 桶画出 (w-21,22,6.5) 太阳椭圆；错桶（dawn/night）画不出该椭圆。 */
sandbox.ZU_TOKENS = { scene: { "env-sun": "#f59e0b", "env-moon": "#e2e8f0", "env-star": "#ffffff" } };

/* ---------- 桩（与既有 fx 测试同款 + 区域记录变体） ---------- */

function makeCtx2d() {
  const ctx = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, clears: 0, moves: [] };
  for (const n of ["beginPath", "lineTo", "stroke", "fill", "arc", "ellipse", "quadraticCurveTo", "setTransform", "save", "restore", "rect"]) {
    ctx[n] = function () { };
  }
  ctx.clearRect = function () { ctx.clears++; };
  ctx.moveTo = function (x, y) { ctx.moves.push([x, y]); };
  return ctx;
}

/* 区域记录版 ctx：clip/rect/translate 留痕（多区域逐区域 clip+平移绘制的直接证据） */
function makeRegionCtx2d() {
  const ctx = makeCtx2d();
  ctx.rects = [];
  ctx.txs = [];
  ctx.clips = 0;
  ctx.rect = function (x, y, w, h) { ctx.rects.push([x, y, w, h]); };
  ctx.translate = function (x, y) { ctx.txs.push([x, y]); };
  ctx.clip = function () { ctx.clips++; };
  return ctx;
}

/* 含 fillRect/ellipse/arc 记录的 ctx（昼夜时相观测用） */
function makeDayNightCtx2d() {
  const ctx = makeCtx2d();
  ctx.rects = [];
  ctx.ellipses = [];
  ctx.arcs = [];
  ctx.fills = [];
  ctx.rect = function (x, y, w, h) { ctx.rects.push([x, y, w, h]); };
  ctx.ellipse = function (x, y, rx, ry) { ctx.ellipses.push([x, y, rx, ry]); };
  ctx.arc = function (x, y, r) { ctx.arcs.push([x, y, r]); };
  ctx.fillRect = function (x, y, w, h) { ctx.fills.push([x, y, w, h]); };
  return ctx;
}

function makeCanvasFactory() {
  const made = [];
  return { made, create() {
    const el = { className: "", style: {}, width: 0, height: 0, attrs: {}, _ctx: null };
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    made.push(el);
    return el;
  } };
}

/* backing 写入计数 canvas（PE-010/PE-014 同款 defineProperty 计数器） */
function makeCountingCanvasFactory() {
  const made = [];
  const writes = { n: 0 };
  return { made, writes, create() {
    const el = { className: "", style: {}, attrs: {}, _ctx: null };
    Object.defineProperty(el, "width", { get() { return el._w || 0; }, set(v) { writes.n++; el._w = v; } });
    Object.defineProperty(el, "height", { get() { return el._h || 0; }, set(v) { writes.n++; el._h = v; } });
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    made.push(el);
    return el;
  } };
}

/* 自带画布（D+2 §1.1 o.canvas）：引擎外创建，可选写入计数与区域记录 ctx */
function makeExtCanvas(over) {
  const o = over || {};
  const el = { className: "", style: {}, attrs: {}, parentNode: null, _ctx: null };
  if (o.writes) {
    Object.defineProperty(el, "width", { get() { return el._w || 0; }, set(v) { o.writes.n++; el._w = v; } });
    Object.defineProperty(el, "height", { get() { return el._h || 0; }, set(v) { o.writes.n++; el._h = v; } });
  } else {
    el.width = 0;
    el.height = 0;
  }
  el.getContext = function () { if (!this._ctx) this._ctx = o.rec ? makeRegionCtx2d() : makeCtx2d(); return this._ctx; };
  el.setAttribute = function (k, v) { el.attrs[k] = v; };
  return el;
}

function makeHost(w, h) {
  return {
    children: [],
    getBoundingClientRect() { return { width: w, height: h }; },
    appendChild(c) { this.children.push(c); c.parentNode = this; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; },
  };
}

function makeRO() {
  const instances = [];
  class FakeRO {
    constructor(cb) { this.cb = cb; this.observed = []; this.disconnected = false; instances.push(this); }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
    fire(w, h) { this.cb([{ contentRect: { width: w, height: h } }]); }
  }
  return { FakeRO, instances };
}

function makeRaf() {
  const st = { queue: [], cancelled: [] };
  return {
    st,
    raf(cb) { const h = { cb }; st.queue.push(h); return h; },
    caf(h) { st.cancelled.push(h); const i = st.queue.indexOf(h); if (i >= 0) st.queue.splice(i, 1); },
    pump() { const q = st.queue.splice(0, st.queue.length); for (const hh of q) hh.cb(); },
  };
}

function makeClock(init) {
  let nowMs = init === undefined ? T0 : init;
  let scripted = [];
  return {
    now() { return scripted.length ? scripted.shift() : nowMs; },
    get value() { return nowMs; },
    set value(v) { nowMs = v; },
    advance(ms) { nowMs += ms; },
    script(arr) { scripted = arr.slice(); },
  };
}

const RAIN_VIEW = {
  placeId: "1", city: "北京", admin1: "北京市", countryCode: "CN",
  weatherCode: 61, temperatureC: 8, apparentC: 6, windKph: 10, humidityPercent: 40,
  observedAt: "2026-12-03T12:00", fetchedAt: T0, expiresAt: T0 + 3600 * 1000,
  stale: false, timezone: "x", placeEpoch: 1,
};
const frostView = () => Object.assign(JSON.parse(JSON.stringify(RAIN_VIEW)), { weatherCode: 48 });
const fogView = () => Object.assign(JSON.parse(JSON.stringify(RAIN_VIEW)), { weatherCode: 45 });

/* 生产实例夹具（vm 无 performance → monoNow 缺省回退 now，单钟即单调钟） */
function makeFx(over) {
  const o = over || {};
  if (o.freshSlot !== false) sandbox.PC4_ENV_FX_SLOT.holder = null;
  const clock = o.clock || makeClock();
  const rafh = o.raf || makeRaf();
  const ro = o.ro || makeRO();
  const cf = o.cf || makeCanvasFactory();
  let rngI = 0;
  const fx = pc4CreateEnvFx({
    now: clock.now,
    raf: rafh.raf,
    caf: rafh.caf,
    resizeObserver: function (cb) { return new ro.FakeRO(cb); },
    canvasFactory: cf.create,
    hidden: function () { return false; },
    dpr: o.dpr || function () { return 1; },
    rng: function () { rngI = (rngI * 9301 + 49297) % 233280; return rngI / 233280; },
  });
  return { fx, clock, rafh, ro, cf };
}

/* own 独立实例夹具（D+2 §1.1：own+canvas；不占槽位、不建 RO、不量测、不 appendChild） */
function makeOwnFx(over) {
  const o = over || {};
  const clock = o.clock || makeClock();
  const rafh = o.raf || makeRaf();
  const ro = o.ro || makeRO();
  const cf = o.cf || makeCanvasFactory();
  const ext = o.canvas || makeExtCanvas({ writes: o.writes, rec: o.rec });
  let rngI = 0;
  const fx = pc4CreateEnvFx({
    own: true,
    canvas: ext,
    now: clock.now,
    raf: rafh.raf,
    caf: rafh.caf,
    resizeObserver: function (cb) { return new ro.FakeRO(cb); },
    canvasFactory: cf.create,
    hidden: function () { return false; },
    dpr: o.dpr || function () { return 1; },
    rng: function () { rngI = (rngI * 9301 + 49297) % 233280; return rngI / 233280; },
  });
  return { fx, clock, rafh, ro, cf, ext };
}

/* F01 双独立时钟夹具（M-D2-6：墙钟钉本地正午，单调钟钉纪元 0） */
function makeDualFx(over) {
  const o = over || {};
  sandbox.PC4_ENV_FX_SLOT.holder = null;
  const wall = makeClock(o.wall === undefined ? T0 : o.wall);
  const mono = makeClock(o.mono === undefined ? 0 : o.mono);
  const rafh = makeRaf();
  const ro = makeRO();
  const cf = o.cf || makeCanvasFactory();
  let rngI = 0;
  const fx = pc4CreateEnvFx({
    now: wall.now,
    monotonicNow: mono.now,
    raf: rafh.raf,
    caf: rafh.caf,
    resizeObserver: function (cb) { return new ro.FakeRO(cb); },
    canvasFactory: cf.create,
    hidden: function () { return false; },
    dpr: function () { return 1; },
    rng: function () { rngI = (rngI * 9301 + 49297) % 233280; return rngI / 233280; },
  });
  return { fx, wall, mono, clock: mono, rafh, ro, cf };
}

function ctxOf(m) { return m.cf.made[0]._ctx; }
function extCtxOf(m) { return m.ext._ctx; }

const snap = (v) => JSON.parse(JSON.stringify(v));   // vm 产物跨 realm，deepEqual 前先落回本 realm

/* 自定义 ctx 的 canvas 工厂（区域记录版/昼夜记录版挂进生产实例） */
function makeFactoryWith(makeCtx) {
  const made = [];
  return { made, create() {
    const el = { className: "", style: {}, width: 0, height: 0, attrs: {}, _ctx: null };
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    made.push(el);
    return el;
  } };
}

/* vm 全局函数包装（构建/绘制调用留痕；用毕必须 restore） */
function wrapSandboxFn(name) {
  const calls = [];
  const real = sandbox[name];
  sandbox[name] = function () {
    calls.push(Array.prototype.slice.call(arguments));
    return real.apply(this, arguments);
  };
  return { calls, restore() { sandbox[name] = real; } };
}

function pumpN(m, gap, count) {
  for (let i = 0; i < count; i++) { m.clock.advance(gap); m.rafh.pump(); }
}

/* =========================================================================
 * AC-D2-02 / M-D2-3：own 实例不占 PC4_ENV_FX_SLOT（生产同窗并存；非 own layer-busy 仍生效）
 * ========================================================================= */

test("AC-D2-02 own 槽位豁免：生产持槽后 own 同窗可挂、零 DOM/RO/工厂痕迹；非 own 仍 layer-busy；own dispose 不清槽", () => {
  const prod = makeFx();
  const hostP = makeHost(300, 200);
  assert.deepEqual(snap(prod.fx.mount(hostP)), { ok: true }, "生产实例挂载");
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder != null, true, "生产实例持槽");

  const own = makeOwnFx();
  const hostO = makeHost(200, 150);
  assert.deepEqual(snap(own.fx.mount(hostO)), { ok: true }, "own 实例同窗挂载不受槽位阻断（M-D2-3）");
  assert.equal(hostO.children.length, 0, "own 自带画布：不 appendChild");
  assert.equal(own.ro.instances.length, 0, "own 自带画布：不建 ResizeObserver");
  assert.equal(own.cf.made.length, 0, "own 自带画布：工厂未被使用");
  assert.equal(own.ext._ctx != null, true, "仍取 ctx");
  assert.equal(own.ext.width, 0, "own 自带画布：跳过 measureFromHost（挂载零量测）");
  assert.equal(extCtxOf(own).clears, 0, "零几何首帧无绘制");

  const second = makeFx({ freshSlot: false });   // 不清槽位：第二个生产实例
  assert.deepEqual(snap(second.fx.mount(makeHost(300, 200))), { ok: false, reason: "layer-busy" }, "非 own layer-busy 仍生效");
  second.fx.dispose();

  own.fx.dispose();
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder != null, true, "own dispose 不清槽位（生产层不受扰）");
  const third = makeFx({ freshSlot: false });
  assert.deepEqual(snap(third.fx.mount(makeHost(300, 200))), { ok: false, reason: "layer-busy" }, "生产槽位仍被持有");
  third.fx.dispose();
  prod.fx.dispose();
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder, null, "生产 dispose 正常释放");
});

/* =========================================================================
 * §1.1 o.canvas + setCanvasSize(w,h,d)：语义同 applyGeometry（同值零写零重建零重画/变值补帧）
 * ========================================================================= */

test("setCanvasSize 几何接缝：变值重量测+重建+补帧；同值零写零重建零重画（PE-010）；零几何停车", () => {
  const writes = { n: 0 };
  const own = makeOwnFx({ writes, rec: true });
  own.fx.mount(makeHost(0, 0));
  own.fx.update({ demoCat: "rain" });
  assert.equal(own.fx.status().armed, false, "零几何不进循环");
  assert.equal(extCtxOf(own).clears, 0, "零几何零绘制");

  own.fx.setCanvasSize(300, 200, 1);
  let st = own.fx.status();
  assert.deepEqual([st.width, st.height, st.dpr], [300, 200, 1], "几何生效");
  assert.equal(own.ext.width, 300, "backing 写入");
  assert.equal(extCtxOf(own).clears, 1, "变值补帧恰一");
  assert.equal(st.armed, true, "动态循环拉起");
  assert.equal(st.particles, 24, "粒子按新几何重建");

  const w0 = writes.n;
  const c0 = extCtxOf(own).clears;
  own.fx.setCanvasSize(300, 200, 1);   // 同值：零写零重建零重画
  assert.equal(writes.n, w0, "同值零 backing 写入");
  assert.equal(extCtxOf(own).clears, c0, "同值零重画");

  own.fx.setCanvasSize(320, 200, 1);
  assert.ok(writes.n > w0, "变值写 backing");
  assert.equal(extCtxOf(own).clears, c0 + 1, "变值补帧恰一");
  assert.deepEqual([own.fx.status().width, own.fx.status().height], [320, 200]);

  pumpN(own, 33, 5);
  const cRun = extCtxOf(own).clears;
  own.fx.setCanvasSize(0, 0);   // 零几何：停排（既有约定：不产生绘制帧，在途帧排空后停车）
  assert.equal(own.fx.status().width, 0);
  assert.equal(extCtxOf(own).clears, cRun, "零几何不产生绘制帧");
  own.rafh.pump();   // 排掉在途帧
  assert.equal(own.fx.status().armed, false, "零几何停车");
  pumpN(own, 33, 5);
  assert.equal(extCtxOf(own).clears, cRun, "零几何零绘制");
  own.fx.dispose();
});

/* =========================================================================
 * §1.2 demoCat：own 消费（资格门跳过、值比较进 changed、null 回正常语义）；生产 classify 优先
 * ========================================================================= */

test("demoCat own 演示：无 view/scope off 直取类目；同值零重画；换值补帧；null 回正常语义；demo frost 停车", () => {
  const own = makeOwnFx();
  own.fx.mount(makeHost(0, 0));
  own.fx.update({ demoCat: "rain", scope: "off" });   // 资格门（scope/view/classify）全部跳过
  assert.equal(own.fx.status().category, "rain", "demoCat 非 null → 类目直取（M-D2-6 配套演示语义）");
  own.fx.setCanvasSize(300, 200, 1);
  assert.equal(own.fx.status().armed, true, "演示雨进动态循环");
  assert.equal(own.fx.status().particles, 24, "演示雨粒子 local 档");

  const ctx = extCtxOf(own);
  pumpN(own, 33, 3);
  const c0 = ctx.clears;
  for (let i = 0; i < 5; i++) own.fx.update({ demoCat: "rain", scope: "off" });
  assert.equal(ctx.clears, c0, "同值 demoCat 零重画（PE-009 同族值比较）");

  own.fx.update({ demoCat: "snow", scope: "off" });
  assert.equal(own.fx.status().category, "snow", "换值切类目");
  assert.equal(ctx.clears, c0 + 1, "换值恰补一帧");

  own.fx.update({ demoCat: null, scope: "off" });   // null → 正常语义：无 view → 资格撤销
  assert.equal(own.fx.status().category, null, "demoCat null 回正常 view 语义（view 缺席 → 无类目）");
  own.rafh.pump();
  assert.equal(own.fx.status().armed, false, "无场景停车");

  own.fx.update({ demoCat: "frost", scope: "off" });
  assert.equal(own.fx.status().category, "frost", "演示霜成立");
  assert.equal(own.fx.status().armed, false, "demo frost 停车（G04 同规则）");
  pumpN(own, 33, 5);
  own.fx.dispose();
});

test("demoCat 生产实例安全：按值存储但 classify 正常路径优先（类目不被 demoCat 覆盖）", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.equal(m.fx.status().category, "rain");
  const c0 = ctxOf(m).clears;
  m.fx.update({ demoCat: "snow", view: RAIN_VIEW, scope: "local" });
  assert.equal(m.fx.status().category, "rain", "生产实例 classify 路径优先");
  assert.equal(ctxOf(m).clears, c0 + 1, "demoCat 值变进 changed（恰好一帧）");
  m.fx.dispose();
});

/* =========================================================================
 * AC-D2-04：setRegion({regions}) 并集盒几何 + 逐区域 clip+平移绘制 + 每区域专属粒子
 * ========================================================================= */

test("AC-D2-04 多区域：并集盒几何与 backing；逐区域 clip+平移；drawDayNight/drawCategory 收到区域专属 w/h/粒子；动态循环", () => {
  const m = makeFx({ cf: makeFactoryWith(makeRegionCtx2d) });
  const builds = wrapSandboxFn("pc4EnvFxBuildParticles");
  const draws = wrapSandboxFn("pc4EnvFxDrawCategory");
  const dnDraws = wrapSandboxFn("pc4EnvFxDrawDayNight");
  try {
    m.fx.mount(makeHost(0, 0));
    m.fx.update({ view: RAIN_VIEW, scope: "local", dayNight: true });
    m.rafh.pump();
    builds.calls.length = 0; draws.calls.length = 0; dnDraws.calls.length = 0;
    /* 乱序下发两个相交区域：规整排序后 [(50,20,120,80),(100,50,216,112)]；并集 (50,20) 266×142 */
    m.fx.setRegion({ regions: [{ x: 100, y: 50, w: 216, h: 112 }, { x: 50, y: 20, w: 120, h: 80 }] });
    const st = m.fx.status();
    assert.equal(st.regions, 2, "regions=规整后个数");
    assert.equal(st.particlesTotal, 48, "particlesTotal=Σ各区域（24+24）");
    assert.deepEqual([st.width, st.height], [266, 142], "并集盒尺寸");
    const el = m.cf.made[0];
    assert.equal(el.style.left, "50px", "canvas 定位=并集原点");
    assert.equal(el.style.top, "20px");
    assert.equal(el.style.width, "266px");
    assert.equal(el.style.height, "142px");
    assert.deepEqual([el.width, el.height], [266, 142], "backing=并集盒");

    const ctx = ctxOf(m);
    assert.equal(ctx.clips, 2, "逐区域 clip");
    assert.deepEqual(ctx.rects, [[0, 0, 120, 80], [50, 30, 216, 112]], "clip 矩形=各区域画布本地坐标（区域外零绘制由 clip 保证）");
    assert.deepEqual(ctx.txs, [[0, 0], [50, 30]], "逐区域平移到区域原点");

    assert.equal(builds.calls.length, 2, "每区域各建一次");
    assert.deepEqual(builds.calls.map((c) => [c[0], c[1], c[2], c[3]]),
      [["rain", 120, 80, 24], ["rain", 216, 112, 24]], "每区域按该区域 w×h、local 档预算构建");
    assert.equal(draws.calls.length, 2, "逐区域绘制");
    assert.deepEqual(draws.calls.map((c) => [c[1], c[2]]), [[120, 80], [216, 112]], "drawCategory 收到该区域 w/h");
    assert.notEqual(draws.calls[0][4], draws.calls[1][4], "每区域专属粒子集（不同引用）");
    assert.deepEqual(dnDraws.calls.map((c) => [c[1], c[2]]), [[120, 80], [216, 112]], "drawDayNight 逐区域右上（区域 w/h）");

    assert.equal(st.armed, true, "多区域动态循环");
    const c0 = ctx.clears;
    pumpN(m, 33, 3);
    assert.ok(ctx.clears > c0, "多区域动态帧推进");
    m.fx.dispose();
  } finally { builds.restore(); draws.restore(); dnDraws.restore(); }
});

/* =========================================================================
 * AC-D2-05 / M-D2-1：regionMax 确定性截取（floor/丢非法/排序/去重/取前 N）+ status 上报
 * ========================================================================= */

test("AC-D2-05 regionMax 截取：非法/零面积丢弃、(x,y) 排序、去重、取前 regionMax（第 N+1 矩形零几何零绘制）；乱序输入同结果", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  const draws = wrapSandboxFn("pc4EnvFxDrawCategory");
  try {
    m.fx.mount(makeHost(0, 0));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });
    m.rafh.pump();
    draws.calls.length = 0;
    m.fx.setRegion({ regions: [
      { x: 300, y: 0, w: 100, h: 50 },        // 排序第 5 → 被截取（M-D2-1 第 N+1 矩形）
      { x: 100, y: 0, w: 80, h: 60 },
      { x: 100, y: 0, w: 80, h: 60 },         // 全等重复 → 去重
      { x: NaN, y: 0, w: 50, h: 40 },         // 非有限坐标 → 丢弃
      { x: 0, y: 0, w: 0, h: 40 },            // 零面积 → 丢弃
      { x: 200, y: 0, w: 70, h: 40 },
      { x: 0, y: 100, w: 60, h: 50 },
      { x: 250, y: 20, w: 90, h: 30 },
    ] });
    const st = m.fx.status();
    assert.equal(st.regions, 4, "regionMax=4（B.regionMax 缺席回退）");
    assert.equal(st.particlesTotal, 4 * 24, "合计=4×local 档");
    assert.deepEqual([st.width, st.height], [340, 150], "并集盒只含保留区域（被截矩形 x≥300 不扩边）");
    assert.equal(m.cf.made[0].width, 340, "backing 不含被截矩形");
    assert.equal(m.cf.made[0].style.width, "340px");
    assert.equal(draws.calls.length, 4, "只绘制保留区域");
    assert.deepEqual(draws.calls.map((c) => [c[1], c[2]]),
      [[60, 50], [80, 60], [70, 40], [90, 30]], "按 (x asc,y asc) 确定性顺序绘制");
    assert.equal(draws.calls.some((c) => c[1] === 100 && c[2] === 50), false, "被截矩形（100×50）零绘制（M-D2-1）");

    /* 确定性：同集合乱序重发 → 同规整形（同值幂等，零动作） */
    const c0 = ctxOf(m).clears;
    const w0 = m.cf.writes.n;
    m.fx.setRegion({ regions: [
      { x: 250, y: 20, w: 90, h: 30 },
      { x: 0, y: 100, w: 60, h: 50 },
      { x: 200, y: 0, w: 70, h: 40 },
      { x: 100, y: 0, w: 80, h: 60 },
      { x: 300, y: 0, w: 100, h: 50 },
    ] });
    assert.deepEqual([m.fx.status().width, m.fx.status().height], [340, 150], "乱序输入同规整形");
    assert.equal(ctxOf(m).clears, c0, "同形零重画");
    assert.equal(m.cf.writes.n, w0, "同形零 backing 写入");
    m.fx.dispose();
  } finally { draws.restore(); }
});

/* =========================================================================
 * AC-D2-06 / M-D2-2：多区域幂等早退 + F02 三分类（同值零动作/纯平移零 paint/变值原子重建）
 * ========================================================================= */

test("AC-D2-06 多区域 F02：同形两次 setRegion 第二次零动作（M-D2-2）；纯平移只改投影零 paint；重排/尺寸变原子重建恰一帧", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  const builds = wrapSandboxFn("pc4EnvFxBuildParticles");
  try {
    m.fx.mount(makeHost(0, 0));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });
    m.rafh.pump();
    builds.calls.length = 0;
    const base = [{ x: 0, y: 0, w: 120, h: 80 }, { x: 130, y: 50, w: 120, h: 80 }];   // 并集 250×130
    m.fx.setRegion({ regions: base });
    const el = m.cf.made[0];
    assert.deepEqual([m.fx.status().width, m.fx.status().height], [250, 130]);

    /* 同形第二次：零动作（M-D2-2 幂等早退删去 → 二次重建/重画 → 红） */
    const ctx = ctxOf(m);
    let w0 = m.cf.writes.n, c0 = ctx.clears, b0 = builds.calls.length;
    m.fx.setRegion({ regions: [{ x: 130, y: 50, w: 120, h: 80 }, { x: 0, y: 0, w: 120, h: 80 }] });   // 乱序同形
    assert.equal(m.cf.writes.n, w0, "同形零 backing 写入");
    assert.equal(ctx.clears, c0, "同形零重画");
    assert.equal(builds.calls.length, b0, "同形零重建");

    /* 纯平移（刚体平移：并集与各矩形尺寸、局部排布不变）：只改 style.left/top，零 paint 零重建零写入 */
    m.fx.setRegion({ regions: [{ x: 50, y: 30, w: 120, h: 80 }, { x: 180, y: 80, w: 120, h: 80 }] });
    assert.equal(el.style.left, "50px", "纯平移更新投影");
    assert.equal(el.style.top, "30px");
    w0 = m.cf.writes.n; c0 = ctx.clears; b0 = builds.calls.length;
    m.fx.setRegion({ regions: [{ x: 80, y: 10, w: 120, h: 80 }, { x: 210, y: 60, w: 120, h: 80 }] });
    assert.equal(el.style.left, "80px", "再次纯平移只改投影");
    assert.equal(m.cf.writes.n, w0, "纯平移零 backing 写入");
    assert.equal(ctx.clears, c0, "纯平移零 paint（F02 语义多区域版）");
    assert.equal(builds.calls.length, b0, "纯平移零重建");
    assert.equal(m.fx.status().armed, true, "纯平移不破坏循环");

    /* 局部重排（同并集同尺寸、局部排布变）：非纯平移 → 原子重建+补帧恰一次（backing 不改写） */
    w0 = m.cf.writes.n; c0 = ctx.clears; b0 = builds.calls.length;
    m.fx.setRegion({ regions: [{ x: 0, y: 50, w: 120, h: 80 }, { x: 130, y: 0, w: 120, h: 80 }] });
    assert.deepEqual([m.fx.status().width, m.fx.status().height], [250, 130], "重排并集不变");
    assert.equal(m.cf.writes.n, w0, "重排 backing 尺寸同 → 零改写");
    assert.equal(ctx.clears, c0 + 1, "重排原子补帧恰一");
    assert.equal(builds.calls.length, b0 + 2, "重排全区域重建恰一次（2 区域各一）");

    /* 尺寸变：原子提交（backing 写入 + 重建 + 补帧各恰一次） */
    w0 = m.cf.writes.n; c0 = ctx.clears; b0 = builds.calls.length;
    m.fx.setRegion({ regions: [{ x: 0, y: 0, w: 200, h: 80 }, { x: 130, y: 50, w: 190, h: 80 }] });
    assert.deepEqual([m.fx.status().width, m.fx.status().height], [320, 130], "尺寸变并集");
    assert.equal(m.cf.writes.n, w0 + 2, "尺寸变写 backing 一次（宽+高）");
    assert.equal(ctx.clears, c0 + 1, "尺寸变补帧恰一");
    assert.equal(builds.calls.length, b0 + 2, "尺寸变全区域重建恰一次");
    m.fx.dispose();
  } finally { builds.restore(); }
});

test("AC-D2-06 单元素 regions ≡ 单区域路径：互发幂等零差异；全空/全非法 regions 等价 setRegion(null) 停车", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  m.fx.setRegion({ regions: [{ x: 40, y: 60, w: 216, h: 112 }] });
  const st = m.fx.status();
  assert.equal(st.regions, 1, "单元素数组 → 单区域等价");
  assert.equal(m.cf.made[0].style.left, "40px");
  assert.equal(m.cf.made[0].style.top, "60px");
  assert.deepEqual([st.width, st.height], [216, 112]);
  assert.equal(st.particles, 24);
  /* 双向幂等：单区域矩形 ↔ 单元素 regions 零差异（W-B 收敛通道） */
  let c0 = ctxOf(m).clears, w0 = m.cf.writes.n;
  m.fx.setRegion({ x: 40, y: 60, w: 216, h: 112 });
  assert.equal(ctxOf(m).clears, c0, "矩形→已设单区域：零动作");
  assert.equal(m.cf.writes.n, w0, "零 backing 写入");
  m.fx.setRegion({ regions: [{ x: 40, y: 60, w: 216, h: 112 }] });
  assert.equal(ctxOf(m).clears, c0, "单元素 regions→已设单区域：零动作");
  assert.equal(m.cf.writes.n, w0, "零 backing 写入");
  /* 全空 regions → 等价 setRegion(null)：停车 */
  m.fx.setRegion({ regions: [] });
  m.rafh.pump();
  assert.equal(m.fx.status().armed, false, "全空 regions 停车");
  assert.equal(m.fx.status().regions, 1, "回到单区域模式（零几何）");
  assert.equal(m.fx.status().width, 0, "零几何");
  w0 = m.cf.writes.n;
  m.fx.setRegion({ regions: [{ x: NaN, y: 5, w: 50, h: 40 }] });   // 全非法 → 同停车
  assert.equal(m.fx.status().armed, false, "全非法 regions 停车");
  assert.equal(m.cf.writes.n, w0, "全非法零 backing 写入");
  m.fx.dispose();
});

/* =========================================================================
 * AC-D2-08 / M-D2-6：昼夜时相墙钟源——单调注入不改变桶判定（生产 dnPhaseNow 同源）
 * ========================================================================= */

test("AC-D2-08 双钟时相：墙钟本地正午 → day 桶画太阳（279,22,6.5）；单调钟纪元 0 注入不改变判定", () => {
  const noon = new Date(2026, 11, 10, 12, 0, 0).getTime();   // 本地正午 → getHours()=12 → "day"
  const cf = makeFactoryWith(makeDayNightCtx2d);
  const m = makeDualFx({ wall: noon, mono: 0, cf });         // 单调纪元 0：误用会按 1970 本地钟错桶
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ scope: "off", dayNight: true });
  const ctx = ctxOf(m);
  const cx = 300 - 21, cy = 22;
  assert.ok(ctx.ellipses.some((e) => e[0] === cx && e[1] === cy && e[2] === 6.5 && e[3] === 6.5),
    "墙钟正午 → day 桶太阳椭圆（时相取墙钟 dnPhaseNow=pc4EnvDnPhaseOf(now())；误用单调钟会按 1970 纪元错桶 → 此处无太阳）");
  assert.equal(ctx.fills.length, 0, "day 桶无星点 fillRect（night 桶才有）");
  m.fx.dispose();
});

/* =========================================================================
 * AC-D2-10 / M-D2-4：生产 frost 停车（稳态 rAF=0、变更恰一帧、恢复/fog 不受影响）
 * ========================================================================= */

test("AC-D2-10 frost 停车：稳态续排 rAF=0（M-D2-4）；雨→霜变更恰补一帧且撤销在途帧；fog 动态行为不变", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: frostView(), scope: "local" });
  assert.equal(m.fx.status().category, "frost");
  assert.equal(m.fx.status().armed, false, "frost 不进循环（M-D2-4：停车分支删去 → 续排 rAF>0 → 红）");
  const c0 = ctxOf(m).clears;
  pumpN(m, 33, 20);
  assert.equal(ctxOf(m).clears, c0, "frost 稳态零重画");
  assert.equal(m.rafh.st.queue.length, 0, "frost 稳态零在途帧");

  m.fx.update({ view: RAIN_VIEW, scope: "local" });   // 霜→雨：动态恢复
  assert.equal(m.fx.status().armed, true, "切雨恢复动态循环");
  pumpN(m, 33, 3);
  const c1 = ctxOf(m).clears;

  m.fx.update({ view: frostView(), scope: "local" }); // 雨→霜：变更恰补一帧
  assert.equal(ctxOf(m).clears, c1 + 1, "变更恰一帧（在途帧被撤销，无双画）");
  assert.equal(m.fx.status().armed, false, "回霜停车");
  assert.equal(m.rafh.st.queue.length, 0, "在途帧已撤销");
  pumpN(m, 33, 10);
  assert.equal(ctxOf(m).clears, c1 + 1, "霜稳态无持续重画");

  m.fx.update({ view: fogView(), scope: "local" });   // fog：动态类目不受 frost 停车影响
  assert.equal(m.fx.status().category, "fog");
  assert.equal(m.fx.status().armed, true, "fog 仍进动态循环");
  const c2 = ctxOf(m).clears;
  pumpN(m, 33, 5);
  assert.ok(ctxOf(m).clears > c2, "fog 动态帧推进（雾带漂移）");
  m.fx.dispose();
});

/* =========================================================================
 * AC-D2-12：多区域合计受控——regionMax×local 上限 + union backing ≤2M
 * ========================================================================= */

test("AC-D2-12 多区域预算：合计=regionMax×local 档（工作档×workScale）；并集 backing ≤2M 收敛", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory(), dpr: function () { return 2; } });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.fx.setRegion({ regions: [
    { x: 0, y: 0, w: 80, h: 60 }, { x: 100, y: 0, w: 80, h: 60 },
    { x: 200, y: 0, w: 80, h: 60 }, { x: 300, y: 0, w: 80, h: 60 },
  ] });
  assert.equal(m.fx.status().particlesTotal, 4 * BUDGET.particlesLocal, "合计=regionMax×local 档（G05 窗口合计计数器）");
  assert.ok(m.fx.status().particlesTotal <= 4 * BUDGET.particlesLocal, "合计受 regionMax×local 上限约束");

  m.fx.update({ busy: true });   // 工作档：每区域 ≤1/3
  const workTotal = m.fx.status().particlesTotal;
  assert.equal(workTotal, 4 * Math.floor(BUDGET.particlesLocal * BUDGET.workScale), "工作档合计=regionMax×local×workScale");

  /* 并集 backing ≤2M（既有收敛规则作用于并集盒；dpr 探针 2） */
  m.fx.update({ busy: false });
  m.fx.setRegion({ regions: [{ x: 0, y: 0, w: 1500, h: 1000 }, { x: 1500, y: 1000, w: 1500, h: 1000 }] });
  const st = m.fx.status();
  assert.deepEqual([st.width, st.height], [3000, 2000], "并集 3000×2000");
  assert.ok(st.backingPixels <= BUDGET.backingPixelsMax, "union backing ≤2M：实际 " + st.backingPixels);
  assert.ok(st.dpr < 2, "大并集降采样");
  m.fx.dispose();
});

/* =========================================================================
 * status 语义补充：未挂 regions=0；挂载单区域=1；particlesTotal 单区域=particles
 * ========================================================================= */

test("status regions 语义：未挂=0、挂载铺满=1、particlesTotal 与 particles 同源", () => {
  const m = makeFx();
  assert.equal(m.fx.status().regions, 0, "未挂=0");
  assert.equal(m.fx.status().particlesTotal, 0, "未挂合计=0");
  m.fx.mount(makeHost(300, 200));
  assert.equal(m.fx.status().regions, 1, "挂载单区域=1");
  assert.equal(m.fx.status().particlesTotal, 0, "无类目零粒子");
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.equal(m.fx.status().particlesTotal, m.fx.status().particles, "单区域合计与 particles 同源");
  assert.equal(m.fx.status().particlesTotal, 24);
  m.fx.dispose();
});
