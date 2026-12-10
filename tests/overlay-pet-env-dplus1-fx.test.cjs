/* overlay-pet-env-dplus1-fx.test.cjs —— D+1 专项 fx 分片 6 缺陷反例（W1）。
 * 覆盖：F01 单调钟/墙钟纪元混用（双独立时钟夹具）；F02 setRegion 纯平移误判（几何变更前分类、
 * 原子补帧）；F12 区域模式 DPR 阶梯；F13 活跃长暂停追帧（逐帧间隔断言）；F14 雨滴落点线性插值
 * （wrap 前运动区间）；F15 零几何重复构建 + clearLayer 全入口守卫。
 * 加载方式与 overlay-pet-env-fx.test.cjs 同：vm 拼接 core+fx 源码，全桩零 DOM 零联网。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");

const T0 = 1700000000000;
const W0 = 1800000000000;   // F01 双钟夹具：墙钟起点（与单调钟 1000 完全独立）
const SRC = readOverlayPart("05-pet-env-core.js") + "\n" + readOverlayPart("05-pet-env-fx.js");

const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt };
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-env-core+fx.js" });
const pc4CreateEnvFx = sandbox.pc4CreateEnvFx;
const BUDGET = sandbox.ZU_PC4_ENV_BUDGET;

/* ---------- 桩（与既有 fx 测试同款 + 计数变体） ---------- */

function makeCtx2d() {
  const ctx = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, clears: 0, moves: [] };
  for (const n of ["beginPath", "lineTo", "stroke", "fill", "arc", "ellipse", "quadraticCurveTo", "setTransform", "save", "restore", "rect"]) {
    ctx[n] = function () { };
  }
  ctx.clearRect = function () { ctx.clears++; };
  ctx.moveTo = function (x, y) { ctx.moves.push([x, y]); };
  return ctx;
}

function makeCountingCtx2d() {
  const ctx = makeCtx2d();
  ctx.ellipses = [];
  ctx.ellipse = function (x, y, rx, ry) { ctx.ellipses.push([x, y, rx, ry]); };
  return ctx;
}

/* backing 写入计数 canvas（与既有 PE-010/PE-014 用例同款 defineProperty 计数器） */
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
/* F01 双钟夹具专用视图：TTL 相对墙钟起点（survives 墙钟 ±1h 摆动） */
const RAIN_DUAL = Object.assign({}, RAIN_VIEW, { fetchedAt: W0, expiresAt: W0 + 4 * 3600 * 1000 });

const near = (a, b, eps) => Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps);
const snow = () => Object.assign(JSON.parse(JSON.stringify(RAIN_VIEW)), { weatherCode: 71 });
const frostView = () => Object.assign(JSON.parse(JSON.stringify(RAIN_VIEW)), { weatherCode: 48 });

/* 单钟夹具（vm 无 performance → monoNow 缺省回退 now，单钟即单调钟） */
function makeFx(over) {
  const o = over || {};
  sandbox.PC4_ENV_FX_SLOT.holder = null;
  const clock = o.clock || makeClock(o.t0);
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
    hidden: o.hidden || function () { return false; },
    dpr: o.dpr || function () { return 1; },
    rng: function () { rngI = (rngI * 9301 + 49297) % 233280; return rngI / 233280; },
  });
  return { fx, clock, rafh, ro, cf };
}

/* F01 双独立时钟夹具：wallNow=1800000000000 / monotonicNow=1000，两钟各自推进、禁止同源回退 */
function makeDualFx(over) {
  const o = over || {};
  sandbox.PC4_ENV_FX_SLOT.holder = null;
  const wall = makeClock(W0);
  const mono = makeClock(1000);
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
    dpr: o.dpr || function () { return 1; },
    rng: function () { rngI = (rngI * 9301 + 49297) % 233280; return rngI / 233280; },
  });
  return { fx, wall, mono, clock: mono, rafh, ro, cf };
}

function ctxOf(m) { return m.cf.made[0]._ctx; }

/* 逐帧时间戳记录：clearRect 即一次真实 paint（活跃场景无 clearLayer 入口，1:1 对应） */
function recordPaints(m) {
  const ctx = ctxOf(m);
  ctx.ts = [];
  ctx.clearRect = function () { ctx.clears++; ctx.ts.push(m.clock.value); };
  return ctx;
}

function pumpN(m, gap, count) {
  for (let i = 0; i < count; i++) { m.clock.advance(gap); m.rafh.pump(); }
}

function intervals(ts) {
  const out = [];
  for (let i = 1; i < ts.length; i++) out.push(ts[i] - ts[i - 1]);
  return out;
}

function countBuilds() {
  const box = { n: 0 };
  const real = sandbox.pc4EnvFxBuildParticles;
  sandbox.pc4EnvFxBuildParticles = function (c, w, h, n2, rng) { box.n++; return real(c, w, h, n2, rng); };
  return { box, restore() { sandbox.pc4EnvFxBuildParticles = real; } };
}

/* =========================================================================
 * F01 单调钟/墙钟纪元混用（双独立时钟夹具）
 * ========================================================================= */

test("F01-a 双钟：3 连长帧降级→降级期无动态 rAF→29999ms 不提前恢复→30000ms 正常恢复；墙钟 ±1h 不影响迟滞判定", () => {
  const m = makeDualFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  /* 每 painting tick 消耗单调值 ×2（tick 时刻、paint 测量），降级当拍再多 1 个（degradedSince）；
   * 墙钟只被新鲜度复核消耗（不脚本化）。80ms > 50ms 长帧阈。 */
  const t = m.mono.value;
  m.mono.script([t + 100, t + 180, t + 300, t + 380, t + 500, t + 580, t + 580]);
  m.rafh.pump(); m.rafh.pump(); m.rafh.pump();
  assert.equal(m.fx.status().static, true, "3 连长帧 → 降级");
  assert.equal(m.fx.status().armed, false, "降级期无动态 rAF");
  /* 墙钟前跳 1h：不得影响单调迟滞判定（degradedSince = t+580 单调值） */
  m.wall.advance(3600 * 1000);
  m.mono.value = t + 580 + 29999;
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  assert.equal(m.fx.status().static, true, "29999ms 不提前恢复");
  assert.equal(m.fx.status().armed, false, "迟滞期内不重新武装");
  m.mono.advance(1);       // 恰 30000ms
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  assert.equal(m.fx.status().static, false, "30000ms 正常恢复（旧实现 degradedSince=墙钟 → 单调差为巨负、永不恢复）");
  assert.equal(m.fx.status().armed, true, "恢复后重新武装");
  /* 二次降级 + 墙钟回拨 1h：仍按单调迟滞恢复 */
  m.mono.advance(100);     // 越过恢复帧后的下一帧期限，保证后续 pump 真实绘制
  const u = m.mono.value;
  m.mono.script([u, u + 80, u + 200, u + 280, u + 400, u + 480, u + 480]);
  m.rafh.pump(); m.rafh.pump(); m.rafh.pump();
  assert.equal(m.fx.status().static, true, "二次降级成立");
  m.wall.advance(-3600 * 1000);   // 墙钟回拨 1h
  m.mono.value = u + 480 + 30000;
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  assert.equal(m.fx.status().static, false, "墙钟回拨后恢复判定不受扰");
  assert.equal(m.fx.status().armed, true);
  m.fx.dispose();
});

test("F01-b 双钟：RM 切换的静态补帧走单调钟——lastPaint 不被墙钟污染（解除后 dt 真实推进）", () => {
  const m = makeDualFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  m.rafh.pump();
  const ctx = ctxOf(m);
  m.fx.update({ reduceMotion: true });   // 静态补帧（旧实现 paint(now()=墙钟) 污染 lastPaint）
  const movesA = ctx.moves.slice(-24);
  assert.ok(movesA.length > 0, "记录器有效");
  m.mono.advance(500);                    // 单调 +0.5s，墙钟不动
  m.fx.update({ reduceMotion: false });   // 解除后动态帧 dt 应 = 0.5s
  const movesB = ctx.moves.slice(-24);
  assert.notDeepEqual(movesB, movesA, "RM 解除后粒子真实推进（旧实现 lastPaint=墙钟 → dt 为巨负 → 恒 0 冻结）");
  m.fx.dispose();
});

test("F01-c 双钟：隐藏恢复 / resize 补帧同一单调纪元（恢复帧后动画不冻结、无债务爆发）", () => {
  const m = makeDualFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  m.rafh.pump();
  m.fx.update({ hidden: true });
  m.rafh.pump();                          // 在途帧排掉 → 停拍
  assert.equal(m.fx.status().armed, false);
  m.mono.advance(5000);
  m.fx.update({ hidden: false });         // 恢复帧走单调钟
  const ctx = ctxOf(m);
  const before = ctx.moves.slice(-24);
  m.mono.advance(100);
  m.rafh.pump();
  const after = ctx.moves.slice(-24);
  assert.notDeepEqual(after, before, "隐藏恢复后动画推进（单调纪元未被墙钟污染）");
  /* resize 补帧（降级/静态路径同源） */
  m.ro.instances[0].fire(360, 240);
  assert.deepEqual([m.fx.status().width, m.fx.status().height], [360, 240]);
  const c = ctx.clears;
  m.ro.instances[0].fire(360, 241);
  assert.equal(ctx.clears, c + 1, "resize 恰补一帧");
  m.fx.dispose();
});

test("F01-d 双钟：strikeIn 诊断读单调钟（雷闪窗口内 strikeIn=true，旧实现拿墙钟比较恒 false）", () => {
  const m = makeDualFx();
  m.fx.mount(makeHost(300, 200));
  const tv = Object.assign(JSON.parse(JSON.stringify(RAIN_DUAL)), { weatherCode: 95 });
  m.fx.update({ view: tv, scope: "local" });
  assert.equal(m.fx.status().category, "thunder");
  m.mono.advance(10000);   // 越过首次闪排期上界 8.6s
  m.rafh.pump();           // 动态帧：n >= strikeNextAt → strikeUntil = n+500（单调）
  assert.equal(m.fx.status().strikeIn, true, "闪窗内 strikeIn 为真（strikeUntil 与比较钟同纪元）");
  m.mono.advance(600);     // 出窗
  m.rafh.pump();
  assert.equal(m.fx.status().strikeIn, false, "出窗后 strikeIn 为假");
  m.fx.dispose();
});

test("F01-e 双钟：墙钟回拨/前进 1h 动画不冻结、不追帧（帧率保持 ~30fps）", () => {
  const m = makeDualFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_DUAL, scope: "local" });
  m.rafh.pump();
  const ctx = recordPaints(m);
  m.wall.advance(-3600 * 1000);           // 墙钟回拨 1h
  ctx.ts.length = 0;
  const before = ctxOf(m).moves.slice(-24);
  pumpN(m, 1000 / 60, 60);
  assert.ok(ctx.ts.length >= 28 && ctx.ts.length <= 31, "回拨后仍 ~30fps：实际 " + ctx.ts.length);
  assert.notDeepEqual(ctxOf(m).moves.slice(-24), before, "回拨后动画仍推进");
  m.wall.advance(2 * 3600 * 1000);        // 墙钟前进（净 +1h）
  ctx.ts.length = 0;
  pumpN(m, 1000 / 60, 60);
  assert.ok(ctx.ts.length >= 28 && ctx.ts.length <= 31, "前进后无追帧爆发：实际 " + ctx.ts.length);
  m.fx.dispose();
});

/* =========================================================================
 * F02 setRegion 纯平移误判 → 几何变更前分类 + 原子补帧
 * ========================================================================= */

test("F02-a 动态雨：region 尺寸变化 216→432 原子补帧（backing/画面/粒子/补帧数四证），尺寸变化+天气切换各恰一帧", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  const builds = countBuilds();
  try {
    m.fx.mount(makeHost(0, 0));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });
    m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
    m.rafh.pump();   // 排掉在途帧
    const ctx = ctxOf(m);
    ctx.clears = 0; ctx.moves.length = 0;
    builds.box.n = 0;
    m.fx.setRegion({ x: 0, y: 0, w: 432, h: 112 });
    assert.equal(m.cf.made[0].width, 432, "backing 真实尺寸 432");
    assert.equal(m.cf.made[0].height, 112);
    assert.equal(ctx.clears, 1, "尺寸变化恰补一帧（旧实现误判纯平移 0 帧 → backing 清空）");
    assert.ok(ctx.moves.length >= 24, "画面非空（雨线逐粒子 moveTo）");
    assert.equal(m.fx.status().particles, 24, "粒子数合法");
    assert.equal(builds.box.n, 1, "恰一次重建");
    assert.equal(m.cf.made[0].style.width, "432px");
    assert.equal(m.fx.status().armed, true, "动态循环保持");
    /* 尺寸稳定后天气切换：各事件各恰一帧（无旧状态/新状态双画） */
    ctx.clears = 0;
    builds.box.n = 0;
    m.fx.update({ view: snow() });
    assert.equal(m.fx.status().category, "snow");
    assert.equal(ctx.clears, 1, "天气切换恰一帧");
    assert.equal(builds.box.n, 1, "换类恰一次重建");
    assert.equal(m.cf.made[0].width, 432, "backing 不被二次改写");
    m.fx.dispose();
  } finally { builds.restore(); }
});

test("F02-b 回缩 432→216（RM 静态霜）：backing 清空后静态补帧非空、不进持续循环", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: frostView(), scope: "local", reduceMotion: true });
  m.fx.setRegion({ x: 0, y: 0, w: 432, h: 112 });
  const ctx = ctxOf(m);
  assert.equal(m.fx.status().armed, false, "RM 恒静态无循环");
  let c = ctx.clears;
  ctx.moves.length = 0;
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });   // 回缩（旧实现被误判纯平移 → 0 帧 → 永久空白）
  assert.equal(m.cf.made[0].width, 216, "backing 216");
  assert.equal(ctx.clears, c + 1, "回缩补帧恰一");
  assert.ok(ctx.moves.length > 0, "静态霜帧非空");
  assert.equal(m.fx.status().armed, false, "补帧后仍不进循环");
  m.rafh.pump(); m.rafh.pump(); m.rafh.pump();
  assert.equal(ctx.clears, c + 1, "静态模式无持续重画");
  m.fx.dispose();
});

test("F02-c 仅昼夜模式：region 尺寸变化补帧恰一、不进循环（旧实现 0 帧 → 摆件永久空白）", () => {
  const m = makeFx();
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ scope: "off", dayNight: true });
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
  assert.equal(m.fx.status().armed, false, "昼夜装饰无天气不进循环");
  const ctx = ctxOf(m);
  const c = ctx.clears;
  m.fx.setRegion({ x: 0, y: 0, w: 432, h: 112 });
  assert.equal(ctx.clears, c + 1, "尺寸变化补帧恰一");
  assert.equal(m.cf.made[0].width, 432);
  m.rafh.pump(); m.rafh.pump();
  assert.equal(ctx.clears, c + 1, "无持续循环重画");
  m.fx.dispose();
});

test("F02-d 0×0 → 216×112 恢复：恰一次初始化 + 恰一次补帧 + 循环拉起（旧实现恢复 0 帧）", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  const builds = countBuilds();
  try {
    m.fx.mount(makeHost(0, 0));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });
    m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
    m.rafh.pump();
    const w0 = m.cf.writes.n;
    m.fx.setRegion(null);   // → 0×0
    m.rafh.pump();
    assert.equal(m.fx.status().armed, false, "零面积停车");
    assert.equal(m.fx.status().particles, 0, "零面积粒子清空");
    assert.equal(m.cf.writes.n, w0, "零面积不写 backing");
    builds.box.n = 0;
    const ctx = ctxOf(m);
    ctx.clears = 0; ctx.moves.length = 0;
    m.fx.setRegion({ x: 5, y: 5, w: 216, h: 112 });   // 恢复有效面积
    assert.equal(builds.box.n, 1, "恢复恰一次初始化");
    assert.equal(ctx.clears, 1, "恢复恰一次补帧");
    assert.ok(ctx.moves.length > 0, "画面非空");
    assert.equal(m.cf.made[0].width, 216);
    assert.equal(m.fx.status().armed, true, "循环拉起");
    m.fx.dispose();
  } finally { builds.restore(); }
});

test("F02-e 隐藏期 region 尺寸变化：停拍期不画、解除后恰一帧（新几何、非空）", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
  m.rafh.pump();
  m.fx.update({ hidden: true });
  m.rafh.pump();
  const ctx = ctxOf(m);
  const c = ctx.clears;
  m.fx.setRegion({ x: 0, y: 0, w: 432, h: 112 });
  assert.equal(ctx.clears, c, "停拍期零绘制");
  assert.equal(m.cf.made[0].width, 432, "backing 已按新区域写入（清空待补）");
  m.fx.update({ hidden: false });
  assert.equal(ctx.clears, c + 1, "解除隐藏恰补一帧");
  assert.ok(ctx.moves.length > 0, "恢复帧非空");
  assert.equal(m.fx.status().armed, true);
  m.fx.dispose();
});

/* =========================================================================
 * F12 区域模式 DPR 阶梯
 * ========================================================================= */

test("F12-a 区域模式 DPR 1→1.25→1.5→2→1：同 rect 下 backing 逐级重算、CSS 不变、画面恢复、同值不重写", () => {
  let dprNow = 1;
  const m = makeFx({ cf: makeCountingCanvasFactory(), dpr: () => dprNow });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.fx.setRegion({ x: 10, y: 5, w: 216, h: 112 });
  const el = m.cf.made[0];
  const ctx = ctxOf(m);
  assert.deepEqual([el.width, el.height], [216, 112], "DPR1 基线");
  const ladder = [[1.25, 270, 140], [1.5, 324, 168], [2, 432, 224], [1, 216, 112]];
  for (const [d, bw, bh] of ladder) {
    dprNow = d;
    const w0 = m.cf.writes.n;
    const c0 = ctx.clears;
    ctx.moves.length = 0;
    m.fx.setRegion({ x: 10, y: 5, w: 216, h: 112 });
    assert.deepEqual([el.width, el.height], [bw, bh], "DPR " + d + " backing " + bw + "×" + bh);
    assert.equal(m.cf.writes.n, w0 + 2, "DPR 变化重写 backing 一次（旧实现同值早退 0 写入）");
    assert.equal(ctx.clears, c0 + 1, "DPR 变化补帧（画面恢复）");
    assert.ok(ctx.moves.length > 0, "DPR 变化后画面非空");
    assert.equal(el.style.width, "216px", "CSS 尺寸不随 DPR 变");
    assert.equal(el.style.height, "112px");
  }
  assert.ok(el.width * el.height <= BUDGET.backingPixelsMax, "backing 合预算");
  /* 同值（含同 DPR）不重复写不重复画 */
  dprNow = 1;
  const wSame = m.cf.writes.n;
  const cSame = ctx.clears;
  m.fx.setRegion({ x: 10, y: 5, w: 216, h: 112 });
  assert.equal(m.cf.writes.n, wSame, "同值 DPR 零重写");
  assert.equal(ctx.clears, cSame, "同值零重画");
  m.fx.dispose();
});

test("F12-b 区域模式 DPR 阶梯（RM 静态）：每级静态补帧一帧、内容不丢、不进循环", () => {
  let dprNow = 1;
  const m = makeFx({ dpr: () => dprNow });
  m.fx.mount(makeHost(0, 0));
  m.fx.update({ view: frostView(), scope: "local", reduceMotion: true });
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
  const ctx = ctxOf(m);
  assert.ok(ctx.moves.length > 0, "记录器有效");
  for (const d of [1.25, 2, 1]) {
    dprNow = d;
    const c0 = ctx.clears;
    const mv0 = ctx.moves.length;
    m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
    assert.equal(ctx.clears, c0 + 1, "DPR " + d + " 静态补帧恰一");
    assert.ok(ctx.moves.length > mv0, "DPR " + d + " 静态帧重画（内容不丢）");
    assert.equal(m.fx.status().armed, false, "静态不进循环");
  }
  m.fx.dispose();
});

/* =========================================================================
 * F13 活跃长暂停追帧
 * ========================================================================= */

test("F13-a 60Hz 活跃长任务 100/500/1000/10000ms：恢复只交当前帧，恢复后逐帧间隔无追赶", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = recordPaints(m);
  const iv = 1000 / BUDGET.fpsIdle;
  pumpN(m, 1000 / 60, 60);   // 基线 cadence
  ctx.ts.length = 0;
  pumpN(m, 1000 / 60, 60);
  assert.ok(ctx.ts.length >= 28 && ctx.ts.length <= 31, "基线 ~30fps");
  for (const stall of [100, 500, 1000, 10000]) {
    ctx.ts.length = 0;
    m.clock.advance(stall);   // 活跃长任务：rAF 不触发（不经 hidden 路径）
    m.rafh.pump();
    assert.equal(ctx.ts.length, 1, "stall " + stall + "ms 恢复只交当前帧");
    pumpN(m, 1000 / 60, 60);
    assert.ok(ctx.ts.length <= 32, "stall " + stall + "ms 后 1s 无爆发：实际 " + ctx.ts.length);
    const ivs = intervals(ctx.ts);
    const mn = Math.min.apply(null, ivs);
    assert.ok(mn >= iv * 0.8, "stall " + stall + "ms 恢复后最小帧距 " + mn.toFixed(2) + " ≥ " + (iv * 0.8).toFixed(2) + "（旧实现保留过期 deadline → 16.7ms 追赶帧）");
  }
  m.fx.dispose();
});

test("F13-b 多刷新率 60/90/120/144Hz 活跃 stall：恢复后帧距仅含刷新量化、无追帧；目标帧率不因调度退化", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = recordPaints(m);
  const iv = 1000 / BUDGET.fpsIdle;
  for (const hz of [60, 90, 120, 144]) {
    const gap = 1000 / hz;
    ctx.ts.length = 0;
    pumpN(m, gap, hz);   // 1s 稳态
    const steady = ctx.ts.length;
    assert.ok(steady >= 28 && steady <= 31, hz + "Hz 稳态 ~30fps：实际 " + steady);
    ctx.ts.length = 0;
    m.clock.advance(100);
    m.rafh.pump();
    assert.equal(ctx.ts.length, 1, hz + "Hz stall 恢复恰一帧");
    pumpN(m, gap, hz);
    const ivs = intervals(ctx.ts);
    const mn = Math.min.apply(null, ivs);
    assert.ok(mn >= iv * 0.8, hz + "Hz 恢复后最小帧距 " + mn.toFixed(2) + "（无追帧）");
  }
  m.fx.dispose();
});

test("F13-c 不均匀 rAF 间隔（16/17ms 与 10/21ms）：恢复后帧距 ≥ 量化下界，追赶帧被杀", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = recordPaints(m);
  const iv = 1000 / BUDGET.fpsIdle;
  const runUneven = (gaps, cycles, minIv) => {
    ctx.ts.length = 0;
    m.clock.advance(300); m.rafh.pump();   // 长闲置后恢复帧（过期债务须弃）
    for (let i = 0; i < cycles; i++) {
      for (const g of gaps) { m.clock.advance(g); m.rafh.pump(); }
    }
    const ivs = intervals(ctx.ts);
    assert.ok(ivs.length >= 30, "采样有效：实际 " + ivs.length);
    const mn = Math.min.apply(null, ivs);
    assert.ok(mn >= minIv, "gaps " + gaps.join("/") + " 最小帧距 " + mn.toFixed(2) + " ≥ " + minIv.toFixed(2) + "（旧实现保留过期 deadline → 追赶帧低于量化下界）");
    const total = cycles * (gaps[0] + gaps[1]);
    assert.ok(ctx.ts.length <= Math.ceil(total / iv) + 5, "帧数合预算：实际 " + ctx.ts.length);
  };
  runUneven([16, 17], 40, iv * 0.9);        // 轻抖动：量化下界 ~32.3
  runUneven([10, 21], 40, iv - 21 - 1);     // 重抖动：量化下界 11.3（追赶帧 10ms 被杀）
  m.fx.dispose();
});

test("F13-d 工作/空闲档切换后活跃 stall：恢复后按新档帧距稳定（15fps / 30fps），无追赶", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = recordPaints(m);
  m.fx.update({ busy: true });
  m.rafh.pump();
  ctx.ts.length = 0;
  pumpN(m, 1000 / 60, 60);
  const workIv = 1000 / BUDGET.fpsWork;
  assert.ok(ctx.ts.length >= 14 && ctx.ts.length <= 16, "工作档 ~15fps：实际 " + ctx.ts.length);
  ctx.ts.length = 0;
  m.clock.advance(500);
  m.rafh.pump();
  assert.equal(ctx.ts.length, 1, "工作档 stall 恢复恰一帧");
  pumpN(m, 1000 / 60, 120);
  const mnW = Math.min.apply(null, intervals(ctx.ts));
  assert.ok(mnW >= workIv * 0.8, "工作档恢复后最小帧距 " + mnW.toFixed(2) + " ≥ " + (workIv * 0.8).toFixed(2));
  m.fx.update({ busy: false });   // 空闲切换
  ctx.ts.length = 0;
  m.clock.advance(300);
  m.rafh.pump();
  assert.equal(ctx.ts.length, 1, "空闲切换 stall 恢复恰一帧");
  pumpN(m, 1000 / 60, 60);
  const mnI = Math.min.apply(null, intervals(ctx.ts));
  assert.ok(mnI >= (1000 / BUDGET.fpsIdle) * 0.8, "空闲档恢复后最小帧距 " + mnI.toFixed(2));
  m.fx.dispose();
});

/* =========================================================================
 * F14 雨滴落点（直接驱动共享绘制核心 pc4EnvFxDrawCategory，坐标全确定）
 * ========================================================================= */

function splashScene() {
  const ctx = makeCountingCtx2d();
  const splashes = [];
  return { ctx, splashes };
}

test("F14-a 普通横越：溅落出现在前后坐标与地面线的线性插值点（旧实现取 wrap 后 x）", () => {
  const { ctx, splashes } = splashScene();
  const h = 112, groundY = h - Math.max(8, Math.round(h * 0.07));   // 104
  const particles = [{ x: 100, y: groundY - 1, vy: 100, vx: 40, len: 10, seed: 0.5, near: true }];
  sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.05, 0, splashes);
  assert.equal(splashes.length, 1, "落地横越产事件");
  // tt = (104-103)/(108-103) = 0.2 → x = 100 + (102-100)*0.2 = 100.4
  assert.ok(near(splashes[0].x, 100.4), "落点 x=100.4（插值）：实际 " + splashes[0].x);
  assert.ok(near(splashes[0].y, groundY), "落点 y=地面线 " + groundY);
  const ring = ctx.ellipses.find((e) => near(e[1], groundY));
  assert.ok(ring && near(ring[0], 100.4), "溅环画在插值落点：实际 " + (ring && ring[0]));
});

test("F14-b 纵向 wrap（同帧落地+重生）：溅落取 wrap 前运动区间插值点，不落到重生位置", () => {
  const { ctx, splashes } = splashScene();
  const h = 112, groundY = 104;
  const particles = [{ x: 100, y: groundY - 1, vy: 1000, vx: 40, len: 10, seed: 0.5, near: true }];
  sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.05, 0, splashes);
  assert.equal(splashes.length, 1);
  // dt=0.05: y 103→153（>h+12 触发纵向 wrap）；tt=(104-103)/50=0.02 → x = 100+2*0.02 = 100.04
  assert.ok(near(splashes[0].x, 100.04), "落点 x=100.04（wrap 前插值）：实际 " + splashes[0].x + "（旧实现=重生点 seed*w=108）");
  assert.equal(particles[0].y, -12, "粒子已按 wrap 逻辑重生");
});

test("F14-c 横向 wrap / 同帧双 wrap：落点恒为 wrap 前插值坐标", () => {
  const h = 112, groundY = 104;
  { // 横向 wrap：x 225→235（>w+12=228 → wrap -12），y 同帧横越
    const { ctx, splashes } = splashScene();
    const particles = [{ x: 225, y: groundY - 1, vy: 100, vx: 200, len: 10, seed: 0.5, near: true }];
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.05, 0, splashes);
    assert.equal(splashes.length, 1);
    assert.ok(near(splashes[0].x, 227), "落点 x=227（wrap 前插值）：实际 " + splashes[0].x + "（旧实现=wrap 后 -12）");
    assert.equal(particles[0].x, -12, "粒子已横向 wrap");
    assert.equal(ctx.ellipses.length, 0, "落点在可见区外（>left+span+8）不渲染");
  }
  { // 同帧双 wrap：x 225→245 横向 wrap 后又被纵向 wrap 重写为 seed*w=108
    const { ctx, splashes } = splashScene();
    const particles = [{ x: 225, y: groundY - 1, vy: 1000, vx: 400, len: 10, seed: 0.5, near: true }];
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.05, 0, splashes);
    assert.equal(splashes.length, 1);
    // tt=(104-103)/50=0.02 → x = 225 + 20*0.02 = 225.4
    assert.ok(near(splashes[0].x, 225.4), "双 wrap 落点 x=225.4（wrap 前插值）：实际 " + splashes[0].x + "（旧实现=重生点 108）");
  }
});

test("F14-d 大 dt 线性插值 + 静态帧零事件 + 池容量与寿命有界", () => {
  const h = 112, groundY = 104;
  { // 大 dt：y 4→109，tt=100/105 → x = 100 + 21*(100/105) ≈ 120
    const { splashes } = splashScene();
    const ctx = makeCountingCtx2d();
    const particles = [{ x: 100, y: groundY - 100, vy: 210, vx: 42, len: 10, seed: 0.5, near: true }];
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.5, 0, splashes);
    assert.equal(splashes.length, 1);
    assert.ok(near(splashes[0].x, 100 + 21 * (100 / 105), 1e-6), "大 dt 插值落点：实际 " + splashes[0].x);
  }
  { // 静态帧零事件、现有事件寿命冻结
    const { ctx, splashes } = splashScene();
    splashes.push({ x: 50, y: groundY, t: 0.3 });
    const particles = [{ x: 100, y: groundY - 1, vy: 100, vx: 40, len: 10, seed: 0.5, near: true }];
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0, 0, splashes);
    assert.equal(splashes.length, 1, "静态帧零新事件");
    assert.ok(near(splashes[0].t, 0.3), "静态帧寿命冻结");
  }
  { // 池容量 ≤16（旧事件挤出）与寿命耗尽回收
    const { ctx, splashes } = splashScene();
    const particles = [];
    for (let i = 0; i < 20; i++) particles.push({ x: 100, y: groundY - 1, vy: 100, vx: 40, len: 10, seed: 0.5, near: true });
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.05, 0, splashes);
    assert.equal(splashes.length, 16, "事件池封顶 16");
    for (const sp of splashes) assert.ok(near(sp.x, 100.4), "池内落点全为插值坐标：实际 " + sp.x);
    sandbox.pc4EnvFxDrawCategory(ctx, 216, h, "rain", particles, 0.3, 0, splashes);
    assert.equal(splashes.length, 0, "寿命 0.3s 耗尽全回收");
  }
});

/* =========================================================================
 * F15 零几何重复构建 + clearLayer 全入口守卫
 * ========================================================================= */

test("F15-a 零几何期同值 update 零重建零绘制零武装；恢复有效面积恰一次构建 + 恰一次补帧", () => {
  const m = makeFx();
  const builds = countBuilds();
  try {
    m.fx.mount(makeHost(300, 200));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });
    m.rafh.pump();
    m.ro.instances[0].fire(0, 0);
    m.rafh.pump();
    assert.equal(m.fx.status().armed, false, "零几何停车");
    assert.equal(m.cf.made[0].width, 300, "零几何不写 backing");
    builds.box.n = 0;
    const ctx = ctxOf(m);
    ctx.clears = 0;
    for (let i = 0; i < 10; i++) m.fx.update({ view: RAIN_VIEW, scope: "local" });
    assert.equal(builds.box.n, 0, "零几何期零重建（旧实现 expected=24≠0 每拍重建空数组）");
    assert.equal(ctx.clears, 0, "零几何期零绘制");
    assert.equal(m.fx.status().armed, false, "零几何期不申请 rAF");
    m.ro.instances[0].fire(320, 200);
    assert.equal(builds.box.n, 1, "恢复恰一次构建");
    assert.equal(ctx.clears, 1, "恢复恰一次补帧");
    assert.equal(m.fx.status().armed, true, "恢复拉起循环");
    assert.equal(m.fx.status().particles, 24);
    m.fx.dispose();
  } finally { builds.restore(); }
});

test("F15-b clearLayer 全入口守卫：resize/setRegion/clearRegion 关闭场景各清一次、同值不重复 clearRect", () => {
  const m = makeFx({ cf: makeCountingCanvasFactory() });
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  m.fx.update({ scope: "off" });   // update 入口：清一次（D+ §10.5 既有锁）
  m.rafh.pump();
  const ctx = ctxOf(m);
  /* onResize 入口 */
  let c = ctx.clears;
  m.ro.instances[0].fire(600, 500);   // 真实尺寸变化 → backing 重写 + 清层一次
  assert.equal(ctx.clears, c + 1, "resize 关闭场景清一次");
  c = ctx.clears;
  m.ro.instances[0].fire(600, 500);   // 同值 → 不重复 clearRect
  assert.equal(ctx.clears, c, "同值 resize 不重复清（旧实现再 clearRect 一次）");
  m.ro.instances[0].fire(700, 500);
  assert.equal(ctx.clears, c + 1, "再次真实变化清一次");
  /* setRegion 入口 */
  c = ctx.clears;
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
  assert.equal(ctx.clears, c + 1, "setRegion 关闭场景清一次");
  c = ctx.clears;
  m.fx.setRegion({ x: 0, y: 0, w: 216, h: 112 });
  assert.equal(ctx.clears, c, "setRegion 同值零清");
  m.fx.setRegion({ x: 0, y: 0, w: 300, h: 112 });
  assert.equal(ctx.clears, c + 1, "setRegion 尺寸变化（关闭）清一次");
  /* clearRegion 入口 */
  c = ctx.clears;
  m.fx.clearRegion();
  assert.equal(ctx.clears, c + 1, "clearRegion 关闭场景清一次");
  c = ctx.clears;
  m.fx.clearRegion();
  assert.equal(ctx.clears, c, "clearRegion 幂等（已铺满）零清");
  m.fx.dispose();
});
