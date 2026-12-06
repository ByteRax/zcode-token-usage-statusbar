/* overlay-pet-env-fx.test.cjs —— PC4 Beta 05-pet-env-fx.js（D4 环境渲染器）。
 * vm 加载（05-pet-env-core + 05-pet-env-fx 按字典序拼进同一 context，模拟生产拼接）；
 * canvas/rAF/ResizeObserver/时钟/随机全打桩，零真实 DOM。覆盖：顶层零副作用（无 document
 * 也能加载）、同窗口单层槽位、帧率节流（空闲 30fps/工作 15fps）、粒子预算（local 24/window
 * 64/工作 1/3）、DPR≤2 与 backing≤2M、reduced-motion 恒静态、hidden 停拍与恢复、dispose
 * 全清（rAF/observer/canvas/槽位）、连续长帧降静态 + 30s 迟滞恢复、resize 几何重算、
 * scope off / 无有效快照清层停车。 */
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

/* ---------- 桩 ---------- */

function makeCtx2d() {
  const ctx = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, clears: 0, moves: [] };
  for (const n of ["beginPath", "lineTo", "stroke", "fill", "arc", "ellipse", "quadraticCurveTo", "setTransform", "save", "restore", "rect"]) {
    ctx[n] = function () { };
  }
  ctx.clearRect = function () { ctx.clears++; };
  /* F-P2④ 观测口：雨线每帧逐粒子 moveTo(p.x,p.y)——坐标序列即粒子位置（dt 推进与否的直接证据） */
  ctx.moveTo = function (x, y) { ctx.moves.push([x, y]); };
  return ctx;
}

function makeCanvasFactory() {
  const made = [];
  return {
    made,
    create() {
      const el = { className: "", style: {}, width: 0, height: 0, attrs: {}, _ctx: null };
      el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
      el.setAttribute = function (k, v) { this.attrs[k] = v; };
      made.push(el);
      return el;
    },
  };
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

function makeClock() {
  let nowMs = T0;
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

const snap = (v) => JSON.parse(JSON.stringify(v));   // vm 产物跨 realm，deepEqual 前先落回本 realm

function makeFx(over) {
  const o = over || {};
  if (o.freshSlot !== false) sandbox.PC4_ENV_FX_SLOT.holder = null;   // 每用例独立槽位（单实例用例自带断言不受影响）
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

function ctxOf(instance) {
  return instance.cf.made[0]._ctx;
}

/* ---------- 用例 ---------- */

test("顶层零副作用：分片拼接（core+fx）在无 document/window 的裸 sandbox 可加载，只取符号", () => {
  assert.equal(typeof pc4CreateEnvFx, "function");
  assert.equal(typeof sandbox.PC4_ENV_FX_SLOT, "object");
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder, null);
});

test("单实例约束：同窗口至多 1 层——第二实例 mount 拒 layer-busy，首个 dispose 后放行", () => {
  const a = makeFx();
  const b = makeFx({ freshSlot: false });
  const hostA = makeHost(300, 200);
  const hostB = makeHost(300, 200);
  const r1 = a.fx.mount(hostA);
  assert.deepEqual(snap(r1), { ok: true });
  const r2 = b.fx.mount(hostB);
  assert.deepEqual(snap(r2), { ok: false, reason: "layer-busy" });
  assert.equal(hostB.children.length, 0, "被拒实例不落 DOM");
  a.fx.dispose();
  const r3 = b.fx.mount(hostB);
  assert.deepEqual(snap(r3), { ok: true }, "释放槽位后可挂");
  assert.equal(hostB.children.length, 1);
  b.fx.dispose();
});

test("mount 生命周期：canvas 注入宿主、pointer-events:none、aria-hidden、 ResizeObserver 观察宿主；重复 mount 幂等；非法宿主拒绝", () => {
  const { fx, ro, cf } = makeFx();
  const bad = fx.mount(null);
  assert.equal(bad.ok, false, "非法宿主拒绝");
  const host = makeHost(300, 200);
  assert.deepEqual(snap(fx.mount(host)), { ok: true });
  assert.deepEqual(snap(fx.mount(host)), { ok: true }, "幂等");
  const canvas = cf.made[0];
  assert.equal(host.children[0], canvas);
  assert.equal(canvas.style.pointerEvents, "none");
  assert.equal(canvas.style.position, "absolute");
  assert.equal(canvas.attrs["aria-hidden"], "true");
  assert.equal(canvas.className, "zu-pc4-env-fx-layer");
  assert.equal(ro.instances.length, 1, "单 ResizeObserver");
  assert.equal(ro.instances[0].observed[0], host);
  assert.equal(canvas.width, 300, "挂载时一次量测（dpr=1）");
  assert.equal(canvas.height, 200);
  fx.dispose();
});

test("帧率节流：空闲 ≤30fps、工作 ≤15fps（rAF 自调度，无定时器）", () => {
  const idle = makeFx();
  const hostI = makeHost(300, 200);
  idle.fx.mount(hostI);
  idle.fx.update({ view: RAIN_VIEW, scope: "local", dayNight: false });
  const cI = ctxOf(idle).clears;
  for (let i = 0; i < 30; i++) { idle.clock.advance(10); idle.rafh.pump(); }   // 300ms
  const idlePaints = ctxOf(idle).clears - cI;
  assert.ok(idlePaints > 0, "空闲档有动态帧");
  assert.ok(idlePaints <= Math.ceil(300 / (1000 / BUDGET.fpsIdle)) + 1, "空闲 ≤30fps：实际 " + idlePaints);

  const work = makeFx();
  const hostW = makeHost(300, 200);
  work.fx.mount(hostW);
  work.fx.update({ view: RAIN_VIEW, scope: "local", busy: true });
  const cW = ctxOf(work).clears;
  for (let i = 0; i < 30; i++) { work.clock.advance(10); work.rafh.pump(); }
  const workPaints = ctxOf(work).clears - cW;
  assert.ok(workPaints > 0);
  assert.ok(workPaints <= Math.ceil(300 / (1000 / BUDGET.fpsWork)) + 1, "工作 ≤15fps：实际 " + workPaints);
  assert.ok(workPaints < idlePaints, "工作档帧数严格更少 " + workPaints + " < " + idlePaints);
  idle.fx.dispose();
  work.fx.dispose();
});

test("粒子预算：local ≤24 / window ≤64 / 工作 ≤1/3；thunder 稀疏、frost 贴边封顶、fog 零粒子", () => {
  const mk = (over) => {
    const m = makeFx();
    m.fx.mount(makeHost(300, 200));
    m.fx.update(Object.assign({ view: RAIN_VIEW, scope: "local" }, over));
    return m;
  };
  const rainLocal = mk({});
  assert.equal(rainLocal.fx.status().particles, 24, "雨 local=24");
  const rainWindow = mk({ scope: "window" });
  assert.equal(rainWindow.fx.status().particles, 64, "雨 window=64");
  const rainWork = mk({ busy: true });
  assert.equal(rainWork.fx.status().particles, Math.floor(24 * BUDGET.workScale), "工作 ≤1/3");
  const windowWork = mk({ scope: "window", busy: true });
  assert.ok(windowWork.fx.status().particles <= Math.floor(64 * BUDGET.workScale));
  const thunder = mk({ view: Object.assign({}, RAIN_VIEW, { weatherCode: 95 }) });
  assert.equal(thunder.fx.status().category, "thunder");
  assert.ok(thunder.fx.status().particles <= 12 && thunder.fx.status().particles >= 1, "雷雨粒子减半且不为零");
  const frost = mk({ view: Object.assign({}, RAIN_VIEW, { weatherCode: 48 }) });
  assert.equal(frost.fx.status().particles, 16, "霜雾晶粒贴边封顶");
  const fog = mk({ view: Object.assign({}, RAIN_VIEW, { weatherCode: 45 }) });
  assert.equal(fog.fx.status().particles, 0, "雾层不用粒子");
  for (const m of [rainLocal, rainWindow, rainWork, windowWork, thunder, frost, fog]) m.fx.dispose();
});

test("DPR ≤2、backing pixels ≤2M（越界宿主自动缩）", () => {
  const hi = makeFx({ dpr: function () { return 3; } });
  const hostHi = makeHost(300, 200);
  hi.fx.mount(hostHi);
  assert.equal(hi.fx.status().dpr, 2, "DPR 钳到 2");
  assert.equal(hi.cf.made[0].width, 600);
  assert.equal(hi.cf.made[0].height, 400);
  hi.fx.dispose();

  const big = makeFx({ dpr: function () { return 2; } });
  const hostBig = makeHost(4000, 3000);
  big.fx.mount(hostBig);
  const st = big.fx.status();
  assert.ok(st.backingPixels <= BUDGET.backingPixelsMax, "backing ≤2M：实际 " + st.backingPixels);
  assert.ok(st.dpr < 2, "大宿主降采样");
  big.fx.dispose();
});

test("reduced-motion 恒静态：只画静态帧、循环停车、不随时间恢复；解除后恢复动态", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local", reduceMotion: true });
  m.rafh.pump();   // 排掉 mount/update 前已排队的在途帧
  const st = m.fx.status();
  assert.equal(st.static, true, "静态态");
  assert.equal(st.armed, false, "循环停车");
  const c = ctxOf(m).clears;
  for (let i = 0; i < 20; i++) { m.clock.advance(50); m.rafh.pump(); }
  assert.equal(ctxOf(m).clears, c, "恒静态：不随时间重画");
  m.fx.update({ reduceMotion: false });
  assert.equal(m.fx.status().armed, true, "解除后循环恢复");
  m.clock.advance(100);
  m.rafh.pump();
  assert.ok(ctxOf(m).clears > c, "恢复动态");
  m.fx.dispose();
});

test("hidden 停拍：rAF 停车不空转；恢复可见由下一次 update 拉起", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.equal(m.fx.status().armed, true);
  m.fx.update({ hidden: true });
  assert.equal(m.fx.status().parked, true);
  m.rafh.pump();   // 排掉在途帧：此后停车
  assert.equal(m.fx.status().armed, false);
  const c = ctxOf(m).clears;
  for (let i = 0; i < 20; i++) { m.clock.advance(16); m.rafh.pump(); }
  assert.equal(ctxOf(m).clears, c, "停拍：零重画");
  m.fx.update({ hidden: false });
  assert.equal(m.fx.status().parked, false);
  m.clock.advance(100);
  m.rafh.pump();
  assert.ok(ctxOf(m).clears > c, "恢复动态");
  m.fx.dispose();
});

test("dispose 全清：rAF 句柄取消、observer 断开、canvas 移出宿主、槽位释放", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.ok(m.rafh.st.queue.length > 0, "循环在排");
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder != null, true);
  m.fx.dispose();
  const st = m.fx.status();
  assert.equal(st.disposed, true);
  assert.equal(m.rafh.st.queue.length, 0, "rAF 清空");
  assert.ok(m.rafh.st.cancelled.length >= 1, "句柄显式取消");
  assert.equal(m.ro.instances[0].disconnected, true, "observer 断开");
  assert.equal(host.children.length, 0, "canvas 移出宿主");
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder, null, "槽位释放");
});

test("连续长帧自动降静态，稳定 30s 迟滞恢复（防振荡）", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const base = ctxOf(m).clears;
  /* 三次连续长帧（>50ms）：scripted now 让每次 paint 的测量耗时 80ms */
  /* 每个 painting tick 消耗三个 scripted 值：tick 时刻、新鲜度复核、paint 结束（测长帧） */
  m.clock.script([T0 + 100, T0 + 100, T0 + 180, T0 + 300, T0 + 300, T0 + 380, T0 + 500, T0 + 500, T0 + 580]);
  m.rafh.pump();
  m.rafh.pump();
  m.rafh.pump();
  const st = m.fx.status();
  assert.equal(st.static, true, "3 连长帧 → 降静态");
  assert.equal(st.armed, true, "降级保留巡检循环");
  const cStatic = ctxOf(m).clears;
  /* 迟滞期内：巡检不重画（25s < 30s 迟滞阈值，不触发恢复） */
  for (let i = 0; i < 25; i++) { m.clock.advance(1000); m.rafh.pump(); }
  assert.equal(ctxOf(m).clears, cStatic, "迟滞期内零重画");
  /* 稳定 30s 后恢复 */
  m.clock.advance(30001);
  m.rafh.pump();
  assert.equal(m.fx.status().static, false, "迟滞恢复");
  assert.ok(ctxOf(m).clears > cStatic, "恢复时重画");
  assert.equal(m.fx.status().armed, true);
  m.fx.dispose();
});

test("resize 几何重算：单一 ResizeObserver 回调驱动，几何缓存更新、粒子重建、不复活已停场景", () => {
  const m = makeFx({ dpr: function () { return 2; } });
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.deepEqual([m.fx.status().width, m.fx.status().height], [300, 200]);
  m.ro.instances[0].fire(500, 400);
  const st = m.fx.status();
  assert.deepEqual([st.width, st.height, st.dpr], [500, 400, 2]);
  assert.equal(m.cf.made[0].width, 1000);
  assert.equal(m.cf.made[0].height, 800);
  /* scope off 后 resize 只清层不重画 */
  m.fx.update({ scope: "off" });
  m.rafh.pump();   // 排掉在途帧：清层并停车
  const c = ctxOf(m).clears;
  assert.equal(m.fx.status().armed, false, "无场景停车");
  m.ro.instances[0].fire(600, 500);
  assert.equal(ctxOf(m).clears, c + 1, "resize 清层一次");
  m.ro.instances[0].fire(700, 500);
  assert.equal(ctxOf(m).clears, c + 2, "停车后 resize 只做清层，无动画帧");
  m.fx.dispose();
});

test("无有效快照清层停车：scope off / 视图过期 / 视图缺失；恢复有效视图重新动态", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.ok(m.fx.status().armed, true);
  const expired = Object.assign({}, RAIN_VIEW, { expiresAt: T0 - 1, stale: true });
  m.fx.update({ view: expired });
  assert.equal(m.fx.status().category, null, "过期视图不驱动特效（历史天气不进特效）");
  m.rafh.pump();   // 排掉在途帧：此后停车
  assert.equal(m.fx.status().armed, false);
  const c = ctxOf(m).clears;
  for (let i = 0; i < 10; i++) { m.clock.advance(16); m.rafh.pump(); }
  assert.equal(ctxOf(m).clears, c, "停车后零重画");
  m.fx.update({ view: RAIN_VIEW });
  assert.equal(m.fx.status().category, "rain");
  m.clock.advance(100);
  m.rafh.pump();
  assert.ok(ctxOf(m).clears > c, "恢复有效视图后动态恢复");
  m.fx.dispose();
});

test("dayNight 与天气独立：scope off / 无快照不禁合法本地昼夜；dayNight=false 不禁天气", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ scope: "off", dayNight: true });
  assert.equal(m.fx.status().category, null, "off 禁天气层");
  /* D7 硬门「关天气动态循环 0」：昼夜摆件静态重画（update/mount/resize/整点翻转路径），不进 rAF 循环 */
  assert.equal(m.fx.status().armed, false, "无天气类目循环停车（昼夜摆件静态）");
  const m2 = makeFx();
  m2.fx.mount(makeHost(300, 200));
  m2.fx.update({ view: RAIN_VIEW, scope: "local", dayNight: false });
  assert.equal(m2.fx.status().category, "rain", "dayNight=false 不禁天气");
  assert.equal(m2.fx.status().armed, true, "有天气类目才进 rAF 循环");
  m.fx.dispose();
  m2.fx.dispose();
});

/* ---------- F-P1-1 喂入契约 + F-P2 三闸（PC4 接线收口修复批，fix/pc4-wiring-closeout） ---------- */

test("F-P1-1 喂入契约：有效 view+scope=local → weatherEligible true（类目非空、循环武装）；喂 null → false", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ view: null, scope: "local" });
  assert.equal(m.fx.status().category, null, "view=null：scope 合法也不 eligible（无快照不推断）");
  assert.equal(m.fx.status().armed, false);
  m.fx.update({ view: snap(RAIN_VIEW), scope: "local" });
  assert.equal(m.fx.status().category, "rain", "有效快照+local → eligible");
  assert.equal(m.fx.status().armed, true, "eligible 后动态循环武装");
  m.fx.update({ view: null });   // 过期/下线如实喂 null → 资格撤销
  m.rafh.pump();                 // 排掉在途帧：清层停车
  assert.equal(m.fx.status().category, null, "喂 null 撤销资格");
  assert.equal(m.fx.status().armed, false, "无场景停车");
  m.fx.dispose();
});

test("F-P2②③：持方总拍同值全键 update 不清 longStreak——长帧序列中间夹同值 update 仍降静态", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  const beat = { view: RAIN_VIEW, scope: "local", dayNight: false, busy: false, reduceMotion: false, hidden: false };
  m.fx.update(beat);   // 键全在、值同基线（view 同一对象引用——mascot 每拍喂同一快照对象）
  /* 一次动态长帧 → longStreak=1（每 tick 消耗 3 个 scripted 值：tick 时刻、新鲜度复核、paint 测量） */
  m.clock.script([T0 + 100, T0 + 100, T0 + 180]);
  m.rafh.pump();
  /* 持方总拍同值全键 update：键存在≠变化（F-P2② 值比较），longStreak 不得清零（F-P2③ 清零只随真实动态帧） */
  m.clock.advance(10);
  m.fx.update(beat);
  /* 再两次动态长帧（间隔 >34ms 帧距门）→ 累计 3 连长帧 → 降静态（键存在判定的旧实现会在此被同值 update 清零、永不降级） */
  m.clock.advance(200);
  m.clock.script([m.clock.value, m.clock.value, m.clock.value + 80]);
  m.rafh.pump();
  m.clock.advance(200);
  m.clock.script([m.clock.value, m.clock.value, m.clock.value + 80]);
  m.rafh.pump();
  const st = m.fx.status();
  assert.equal(st.static, true, "3 连长帧跨同值 update 仍降级");
  assert.equal(st.armed, true, "降级保留巡检循环");
  m.fx.dispose();
});

test("F-P2①：降级期 update/resize 补帧走静态路径——update 补帧 dt=0 粒子不推进，resize 恰补一帧", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.clock.advance(100);
  m.clock.script([m.clock.value, m.clock.value, m.clock.value]);   // 一帧健康动态帧（粒子推进、测量归零）
  m.rafh.pump();
  /* 3 连长帧 → 降静态（前两帧全量记录，最后一帧前清零记录器：movesA 即末帧动态帧的粒子坐标） */
  m.clock.advance(100);
  const v0 = m.clock.value;
  m.clock.script([v0, v0, v0 + 80, v0 + 200, v0 + 200, v0 + 280, v0 + 400, v0 + 400, v0 + 480]);
  m.rafh.pump();
  m.rafh.pump();
  const ctx = ctxOf(m);
  ctx.moves.length = 0;
  m.rafh.pump();
  assert.equal(m.fx.status().static, true, "前置：已降级");
  const movesA = ctx.moves.slice();   // 最后一帧动态帧的粒子坐标
  assert.ok(movesA.length > 0, "记录器有效（雨线逐粒子 moveTo）");
  /* 降级期换新视图对象（changed、粒子数不变不重建）：补帧必须 dt=0——坐标与上一动态帧逐项相同 */
  ctx.moves.length = 0;
  m.clock.advance(50);
  m.fx.update({ view: snap(RAIN_VIEW) });
  assert.deepEqual(ctx.moves, movesA, "降级补帧走静态路径：粒子坐标零推进");
  assert.equal(m.fx.status().armed, true, "巡检循环保活");
  /* 降级期 resize：几何重建后恰补一帧（画布换 backing 必须重画；dt 路由同 paint(…,true)） */
  const c = ctx.clears;
  m.ro.instances[0].fire(360, 240);
  assert.equal(ctx.clears, c + 1, "resize 恰补一帧");
  assert.deepEqual(m.fx.status().width, 360);
  m.fx.dispose();
});

test("F-P2④：reduced-motion 静态帧不推进粒子 dt——跨拍/跨分钟补帧坐标逐项不动；解除后动态恢复", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.clock.value = T0 + 1000;   // 与 mount 帧拉开 1s：旧实现首个静态帧会带 dt（0.5s 上限）的隐性推进
  m.fx.update({ view: RAIN_VIEW, scope: "local", reduceMotion: true });
  const ctx = ctxOf(m);
  const movesA = ctx.moves.slice();
  assert.ok(movesA.length > 0, "记录器有效");
  assert.equal(m.fx.status().static, true, "恒静态");
  assert.equal(m.fx.status().armed, false, "循环停车");
  m.clock.value = T0 + 60000;  // 再拉 59s
  ctx.moves.length = 0;
  m.fx.update({ view: snap(RAIN_VIEW) });   // 换新视图对象触发静态补帧
  assert.deepEqual(ctx.moves, movesA, "59s 后的静态补帧坐标与首帧逐项相同（dt 恒 0）");
  /* 解除 reduced-motion：动态恢复且粒子真实推进（反向证明记录器测的是 dt 推进） */
  m.fx.update({ reduceMotion: false });
  assert.equal(m.fx.status().armed, true, "解除后循环恢复");
  m.clock.value += 100;
  m.rafh.pump();
  assert.notDeepEqual(ctx.moves, movesA, "动态帧粒子推进");
  m.fx.dispose();
});
