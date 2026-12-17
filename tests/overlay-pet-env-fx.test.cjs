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

test("theme lease transfers the real PC4 slot and releases its canvas and frame", t => {
  vm.runInNewContext(readOverlayPart("05-theme-env-lease.js"), sandbox);
  sandbox.MY_GEN = 1;
  sandbox.stale = () => false;
  const pet = makeFx(), host = makeHost(300, 200);
  t.after(() => { pet.fx.dispose(); sandbox.zuThemeEnvDispose(); sandbox.PC4_ENV_FX_SLOT.holder = null; });
  assert.equal(pet.fx.mount(host).ok, true);
  pet.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.ok(pet.rafh.st.queue.length > 0);
  sandbox.zuMascotEnvFx = pet.fx;
  sandbox.zuMascotEnvFxDispose = () => { pet.fx.dispose(); sandbox.zuMascotEnvFx = null; };
  const lease = sandbox.zuThemeEnvAcquire("snow", 1, () => {});
  assert.equal(lease.ok, true);
  assert.equal(host.children.length, 0);
  assert.equal(pet.rafh.st.queue.length, 0);
  assert.equal(pet.ro.instances[0].disconnected, true);
  const competing = makeFx({ freshSlot: false });
  assert.equal(competing.fx.mount(makeHost(300, 200)).reason, "layer-busy");
  assert.equal(sandbox.zuThemeEnvRelease(lease.token), true);
  assert.equal(competing.fx.mount(makeHost(300, 200)).ok, true);
  competing.fx.dispose();
  sandbox.zuThemeEnvDispose();
});

test("theme lease dispose takes the token back itself: slot freed, session revoke notified once, lease can be borrowed again", (t) => {
  /* 2026-12-17 PR #976 审查：zuThemeEnvDispose 曾依赖会话的 revoke 回调去清租约，而会话按约定不重复归还守卫收回的
   * 令牌（见 overlay-theme-session 用例）——两边互相等，租约与前景槽位一直被死令牌占着，dispose 恒返回 false。 */
  vm.runInNewContext(readOverlayPart("05-theme-env-lease.js"), sandbox);
  sandbox.MY_GEN = 1;
  sandbox.stale = () => false;
  const reasons = [];
  const lease = sandbox.zuThemeEnvAcquire("snow", 1, (reason) => reasons.push(reason));
  t.after(() => { try { sandbox.zuThemeEnvDispose(); } catch (e) { } sandbox.PC4_ENV_FX_SLOT.holder = null; });   // 槽位是文件级共享的：断言失败中断时不把死令牌留给下一条用例
  assert.equal(lease.ok, true);
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder, lease.token);
  assert.equal(sandbox.zuThemeEnvOwnsSlot(), true);
  assert.equal(sandbox.zuThemeEnvDispose(), true, "收回成功");
  assert.deepEqual(reasons, ["dispose"], "会话收到一次撤销通知");
  assert.equal(sandbox.PC4_ENV_FX_SLOT.holder, null, "前景槽位释放");
  assert.equal(sandbox.zuThemeEnvOwnsSlot(), false);
  assert.equal(sandbox.zuThemeEnvRelease(lease.token), false, "会话事后不重复归还：守卫已收回");
  const again = sandbox.zuThemeEnvAcquire("snow", 1, () => {});
  assert.equal(again.ok, true, "槽位可再借");
  assert.equal(sandbox.zuThemeEnvRelease(again.token), true);
  assert.equal(sandbox.zuThemeEnvDispose(), true, "无租约时同样成功");
});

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
  idle.fx.update({ view: RAIN_VIEW, scope: "local" });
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

test("连续长帧自动降静态；30s 迟滞后由持方既有拍恢复（PE-019：降级无 rAF 巡检，恢复走 update 拍）", () => {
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
  assert.equal(st.armed, false, "降级循环停车（PE-019：无 rAF 巡检）");
  const cStatic = ctxOf(m).clears;
  /* 迟滞期内：持方拍 update 同值不重画、不恢复（25s < 30s 迟滞阈值） */
  for (let i = 0; i < 25; i++) { m.clock.advance(1000); m.fx.update({ view: RAIN_VIEW, scope: "local" }); }
  assert.equal(m.fx.status().static, true, "迟滞期内不恢复");
  assert.equal(ctxOf(m).clears, cStatic, "迟滞期内零重画");
  assert.equal(m.fx.status().armed, false, "迟滞期内循环仍停车");
  /* 稳定 30s 后由持方拍（update）恢复：就地补动态帧并重新武装 */
  m.clock.advance(30001);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.equal(m.fx.status().static, false, "迟滞恢复（update 拍驱动）");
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

test("纯天气层：scope off 不进循环；有类目才 armed（v729 起摆件回归独立 DOM 链，日月退役）", () => {
  const m = makeFx();
  const host = makeHost(300, 200);
  m.fx.mount(host);
  m.fx.update({ scope: "off" });
  assert.equal(m.fx.status().category, null, "off 禁天气层");
  /* D7 硬门「关天气动态循环 0」：无类目不进 rAF 循环 */
  assert.equal(m.fx.status().armed, false, "无天气类目循环停车");
  const m2 = makeFx();
  m2.fx.mount(makeHost(300, 200));
  m2.fx.update({ view: RAIN_VIEW, scope: "local" });
  assert.equal(m2.fx.status().category, "rain", "rain view classifies");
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
  const beat = { view: RAIN_VIEW, scope: "local", busy: false, reduceMotion: false, hidden: false };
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
  assert.equal(st.armed, false, "降级循环停车（PE-019：恢复走持方拍）");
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
  /* 降级期换语义更新的视图（新 fetchedAt/expiresAt，PE-009 语义比较判 changed；粒子数不变不重建）：
   * 补帧必须 dt=0——坐标与上一动态帧逐项相同 */
  ctx.moves.length = 0;
  m.clock.advance(50);
  m.fx.update({ view: snap(Object.assign({}, RAIN_VIEW, { fetchedAt: T0 + 5000, expiresAt: T0 + 3600 * 1000 + 5000 })) });
  assert.deepEqual(ctx.moves, movesA, "降级补帧走静态路径：粒子坐标零推进");
  assert.equal(m.fx.status().armed, false, "降级循环停车（PE-019：恢复走 update 拍，无 rAF 巡检）");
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
  m.fx.update({ view: snap(Object.assign({}, RAIN_VIEW, { fetchedAt: T0 + 5000, expiresAt: T0 + 3600 * 1000 + 5000 })) });   // 语义更新（新观测时刻）触发静态补帧
  assert.deepEqual(ctx.moves, movesA, "59s 后的静态补帧坐标与首帧逐项相同（dt 恒 0）");
  /* 解除 reduced-motion：动态恢复且粒子真实推进（反向证明记录器测的是 dt 推进） */
  m.fx.update({ reduceMotion: false });
  assert.equal(m.fx.status().armed, true, "解除后循环恢复");
  m.clock.value += 100;
  m.rafh.pump();
  assert.notDeepEqual(ctx.moves, movesA, "动态帧粒子推进");
  m.fx.dispose();
});


/* ---------- P1 缺陷修正批（PE-005~010 + 零几何停车；先红后绿证据见 evidence P1-RED-GREEN.md） ---------- */

function makeCountingArcCtx() {
  const ctx = makeCtx2d();
  ctx.arcs = [];
  ctx.arc = function (x, y, r, a0, a1) { ctx.arcs.push([x, y, r, a0, a1]); };
  return ctx;
}

test("PE-005 等数量类型切换必须重建：rain→snow 同为 24 也换 schema（雪帧逐粒子 arc、零雨线 moveTo）", () => {
  // 固定 rng=0.5：雪 sr=1.85 无 big 星芒（零星芒 moveTo）；雨 near=0.5≥0.45 全远批（零溅弧）。
  // 两帧判别面干净：雨帧=24 moveTo/0 arc；雪帧=0 moveTo/24 arc。
  const cf = { made: [] };
  cf.create = function () {
    const el = { className: "", style: {}, attrs: {}, _ctx: null };
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    cf.made.push(el);
    return el;
  };
  const clock = makeClock();
  const rafh = makeRaf();
  const ro = makeRO();
  sandbox.PC4_ENV_FX_SLOT.holder = null;   // 直建实例：清共享沙箱槽位（makeFx 内部同款前置）
  const fx = pc4CreateEnvFx({
    now: clock.now, raf: rafh.raf, caf: rafh.caf,
    resizeObserver: function (cb) { return new ro.FakeRO(cb); },
    canvasFactory: cf.create,
    hidden: () => false, dpr: () => 1, rng: () => 0.5,
  });
  const mres = fx.mount(makeHost(300, 200));
  assert.deepEqual(snap(mres), { ok: true }, "槽位清空后可挂");
  fx.update({ view: RAIN_VIEW, scope: "local" });
  rafh.pump();
  const ctx = cf.made[0]._ctx;
  const snowView = snap(Object.assign({}, RAIN_VIEW, { weatherCode: 71 }));
  ctx.arcs = [];
  ctx.arc = function (x, y, r, a0, a1) { ctx.arcs.push([x, y, r, a0, a1]); };   // 记录版 arc（makeCtx2d 的 arc 是 no-op）
  ctx.moves.length = 0;
  fx.update({ view: snowView });   // 同预算 24 换类（旧实现按数量守卫复用雨 schema）；update 立即帧即雪帧
  assert.equal(fx.status().category, "snow");
  assert.equal(fx.status().particles, 24);
  assert.equal(ctx.arcs.length, 24, "雪帧 24 粒子各一 arc（旧 schema 复用时此处画出的是雨线无 arc）");
  assert.equal(ctx.moves.length, 0, "雪帧零雨线 moveTo（rng 0.5 无 big 星芒）");
  // 动态雪帧（dt>0）：旧 schema 的雨粒子在雪分支 phase+=dt→NaN，坐标被污染；新 schema 坐标恒有限
  ctx.arcs = [];
  clock.advance(100);
  clock.script([clock.value, clock.value, clock.value]);
  rafh.pump();
  assert.ok(ctx.arcs.length >= 24, "动态雪帧有绘制");
  for (const a of ctx.arcs) {
    assert.ok(Number.isFinite(a[0]) && Number.isFinite(a[1]), "雪帧坐标有限（旧 schema 复用时雨粒子无 phase/vy，雪分支推进产出 NaN 坐标）");
  }
  fx.dispose();
});

test("PE-006 雾零重建：进雾一次进场重建，稳态同值拍零构建调用", () => {
  const builds = { n: 0 };
  const realBuild = sandbox.pc4EnvFxBuildParticles;
  sandbox.pc4EnvFxBuildParticles = function (cat, w, h, n, rng) {
    builds.n++;
    return realBuild(cat, w, h, n, rng);
  };
  try {
    const m = makeFx();
    m.fx.mount(makeHost(300, 200));
    m.fx.update({ view: RAIN_VIEW, scope: "local" });   // 构建1（rain:24）
    const fogView = snap(Object.assign({}, RAIN_VIEW, { weatherCode: 45 }));
    m.fx.update({ view: fogView });                      // 构建2（fog:0 进场重建一次）
    const afterFog = builds.n;
    for (let i = 0; i < 10; i++) m.fx.update({ view: fogView, scope: "local" });
    assert.equal(builds.n, afterFog, "雾稳态零重建（旧实现 expected=want≠0 每拍重建空数组）");
    assert.equal(m.fx.status().particles, 0);
    m.fx.dispose();
  } finally {
    sandbox.pc4EnvFxBuildParticles = realBuild;
  }
});

test("PE-007 溅落事件：落地横越在真实落点出弧（h-2），wrap 不携带旧落点，寿命有界，静态帧零新事件", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const ctx = ctxOf(m);
  ctx.arcs = [];
  ctx.arcs = [];
  ctx.ellipses = [];
  ctx.arc = function (x, y, r, a0, a1) { ctx.arcs.push([x, y, r, a0, a1]); };
  ctx.ellipse = function (x, y, rx, ry) { ctx.ellipses.push([x, y, rx, ry]); };   // 记录版 ellipse（溅环走椭圆环）
  for (let i = 0; i < 120; i++) { m.clock.advance(50); m.rafh.pump(); }   // 6s 动态，必有落地
  const groundY = 200 - Math.max(8, Math.round(200 * 0.07));   // 186
  const splashRings = ctx.ellipses.filter((a) => a[1] === groundY && a[2] >= 2 && a[2] <= 8);
  assert.ok(splashRings.length > 0, "溅环出现在真实落点地面线（旧实现 wrap 后 y=-12 恒不可见）");
  // 静态帧不推进溅落（reduce 后补帧）：无新弧、无新 moveTo
  m.fx.update({ reduceMotion: true });
  const staticArcs = ctx.arcs.length;
  const staticMoves = ctx.moves.length;
  m.clock.value = T0 + 600000;
  m.fx.update({ view: snap(Object.assign({}, RAIN_VIEW, { fetchedAt: T0 + 8000, expiresAt: T0 + 3600 * 1000 + 8000 })) });
  assert.equal(ctx.arcs.length, staticArcs, "静态补帧零新溅弧事件");
  assert.ok(ctx.moves.length <= staticMoves + 24, "静态补帧只有粒子坐标冻结重画");
  m.fx.dispose();
});

test("PE-008 静态纯度：dt=0 坐标冻结；非有限几何（NaN 视口）守卫归零停车不崩溃", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const ctx = ctxOf(m);
  ctx.moves.length = 0;   // 排掉 update 立即帧：只取下一拍动态帧做基准
  m.clock.advance(100);
  m.clock.script([m.clock.value, m.clock.value, m.clock.value]);
  m.rafh.pump();
  const movesA = ctx.moves.slice();
  assert.ok(movesA.length > 0);
  m.fx.update({ reduceMotion: true });
  ctx.moves.length = 0;
  m.clock.value = T0 + 300000;
  m.fx.update({ view: snap(Object.assign({}, RAIN_VIEW, { fetchedAt: T0 + 8000, expiresAt: T0 + 3600 * 1000 + 8000 })) });
  assert.deepEqual(ctx.moves, movesA, "静态补帧坐标零推进");
  m.fx.update({ reduceMotion: false });
  const c = ctx.clears;
  assert.doesNotThrow(() => m.ro.instances[0].fire(NaN, NaN));
  m.rafh.pump();   // 排掉在途帧（零几何 schedule 门生效后不再重排）
  assert.equal(m.fx.status().armed, false, "零几何停车");
  assert.equal(m.fx.status().width, 0);
  assert.equal(ctx.clears, c, "零几何不产生绘制帧");
  m.fx.dispose();
});

test("PE-009 语义同值不重画：不同引用同语义逐拍 update 零重画；语义一变立即补帧", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const ctx = ctxOf(m);
  m.rafh.pump();   // 排掉在途帧
  const c0 = ctx.clears;
  for (let i = 0; i < 10; i++) m.fx.update({ view: snap(RAIN_VIEW), scope: "local" });
  assert.equal(ctx.clears, c0, "同语义同值拍零重画（旧实现按引用比较每拍重画）");
  m.fx.update({ view: snap(Object.assign({}, RAIN_VIEW, { weatherCode: 63 })) });
  assert.equal(ctx.clears, c0 + 1, "语义变化立即补帧");
  m.fx.dispose();
});

test("PE-010 同尺寸 resize 零写入：同 rect 同 DPR 回调不写 backing；真实尺寸正常写入", () => {
  const writes = { n: 0 };
  const cf = { made: [] };
  cf.create = function () {
    const el = { className: "", style: {}, attrs: {}, _ctx: null };
    Object.defineProperty(el, "width", { get() { return el._w || 0; }, set(v) { writes.n++; el._w = v; } });
    Object.defineProperty(el, "height", { get() { return el._h || 0; }, set(v) { writes.n++; el._h = v; } });
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    cf.made.push(el);
    return el;
  };
  const m = makeFx({ cf });
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const w0 = writes.n;
  assert.ok(w0 >= 2, "挂载量测有真实写入");
  m.ro.instances[0].fire(300, 200);   // 同尺寸同 DPR
  assert.equal(writes.n, w0, "同值 resize 零 backing 写入（旧实现每次重写+重建）");
  m.ro.instances[0].fire(360, 240);   // 真实变化
  assert.ok(writes.n > w0, "真实尺寸变化写 backing");
  m.fx.dispose();
});

test("零几何停车：RO 报 0×0 不写 backing、不进循环；真实尺寸恢复拉起", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const wBefore = m.cf.made[0].width;
  m.ro.instances[0].fire(0, 0);
  m.rafh.pump();   // 排掉在途帧（schedule 零几何门生效后不再重排）
  const st = m.fx.status();
  assert.equal(st.armed, false, "零几何不进循环");
  assert.equal(m.cf.made[0].width, wBefore, "零几何不写 backing");
  assert.equal(st.particles, 0, "零几何粒子清空");
  m.rafh.pump();   // 排掉在途帧
  const c = ctxOf(m).clears;
  for (let i = 0; i < 10; i++) { m.clock.advance(16); m.rafh.pump(); }
  assert.equal(ctxOf(m).clears, c, "零几何零绘制");
  m.ro.instances[0].fire(320, 200);   // 恢复真实尺寸
  assert.equal(m.fx.status().armed, true, "真实尺寸恢复拉起");
  assert.equal(m.cf.made[0].width, 320);
  m.fx.dispose();
});

/* ---------- P2 调度权威批（PE-019/PE-020/PE-014/PE-016） ---------- */

test("PE-020 漂移校正 cadence：60Hz 泵 1s 实得 ~30fps（旧 ceil 只得 20）；工作档 ~15fps；恢复无 burst", () => {
  const pump = (m, hz, seconds) => {
    const gap = 1000 / hz;
    for (let i = 0; i < hz * seconds; i++) { m.clock.advance(gap); m.rafh.pump(); }
  };
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = ctxOf(m);
  ctx.clears = 0;
  pump(m, 60, 1);
  const idle = ctx.clears;
  assert.ok(idle >= 28 && idle <= 31, "60Hz 空闲档实得 30fps：实际 " + idle);
  m.fx.update({ busy: true });
  ctx.clears = 0;
  pump(m, 60, 1);
  const work = ctx.clears;
  assert.ok(work >= 14 && work <= 16, "60Hz 工作档实得 15fps：实际 " + work);
  // 144Hz 泵：~30fps 且不超预算
  m.fx.update({ busy: false });
  ctx.clears = 0;
  pump(m, 144, 1);
  const hi = ctx.clears;
  assert.ok(hi >= 28 && hi <= 31, "144Hz 空闲档实得 ~30fps：实际 " + hi);
  // 长暂停后恢复：首帧只补一帧，不 burst
  m.fx.update({ hidden: true });
  m.rafh.pump();
  m.clock.advance(10000);
  m.fx.update({ hidden: false });
  ctx.clears = 0;
  pump(m, 60, 1);
  assert.ok(ctx.clears <= 31, "恢复 1s 内无 burst：实际 " + ctx.clears);
  m.fx.dispose();
});

test("PE-020 时钟回拨不加速：n < nextPaintAt 时零重画", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  const ctx = ctxOf(m);
  ctx.clears = 0;
  for (let i = 0; i < 20; i++) { m.clock.advance(-33); m.rafh.pump(); }   // 回拨泵
  assert.equal(ctx.clears, 0, "回拨不产生帧（dt 与期限双守卫）");
  m.fx.dispose();
});

test("PE-014/016 区域模式：setRegion 同尺寸移动零重建零 backing 写入；尺寸变化恰重建一次；零面积停车", () => {
  const writes = { n: 0 };
  const cf = { made: [] };
  cf.create = function () {
    const el = { className: "", style: {}, attrs: {}, _ctx: null };
    Object.defineProperty(el, "width", { get() { return el._w || 0; }, set(v) { writes.n++; el._w = v; } });
    Object.defineProperty(el, "height", { get() { return el._h || 0; }, set(v) { writes.n++; el._h = v; } });
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    cf.made.push(el);
    return el;
  };
  const m = makeFx({ cf });
  const host = makeHost(0, 0);   // 自由舞台：宿主 0 高，区域由持方下发
  sandbox.PC4_ENV_FX_SLOT.holder = null;
  m.fx.mount(host);
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.fx.setRegion({ x: 100, y: 20, w: 216, h: 112 });
  const st = m.fx.status();
  assert.deepEqual([st.width, st.height], [216, 112], "区域尺寸生效");
  assert.equal(m.cf.made[0].style.left, "100px", "区域原点下发到 canvas 偏移");
  assert.equal(m.cf.made[0].style.top, "20px");
  const w0 = writes.n;
  m.rafh.pump();   // 排掉在途帧
  // 同尺寸移动（PE-016 局部移动）：只改偏移，零 backing 写入、零重建（构建计数不增）
  const builds = { n: 0 };
  const realBuild = sandbox.pc4EnvFxBuildParticles;
  sandbox.pc4EnvFxBuildParticles = function (c, w, h, n, rng) { builds.n++; return realBuild(c, w, h, n, rng); };
  try {
    const clearsBefore = ctxOf(m).clears;
    m.fx.setRegion({ x: 130, y: 26, w: 216, h: 112 });
    assert.equal(writes.n, w0, "同尺寸移动零 backing 写入");
    assert.equal(m.cf.made[0].style.left, "130px", "偏移已更新");
    assert.equal(builds.n, 0, "移动零粒子重建");
    assert.equal(ctxOf(m).clears, clearsBefore, "同尺寸移动零新 paint（M13 强制重画变异被杀）");
  } finally {
    sandbox.pc4EnvFxBuildParticles = realBuild;
  }
  // 尺寸变化：恰一次 backing 写入 + 重建
  const w1 = writes.n;
  const b1 = builds.n;
  m.fx.setRegion({ x: 130, y: 26, w: 432, h: 112 });
  assert.equal(writes.n, w1 + 2, "尺寸变化写 backing 一次（宽+高）");
  // 零面积：停车
  m.fx.setRegion(null);
  m.rafh.pump();
  assert.equal(m.fx.status().armed, false, "零区域停车");
  m.fx.dispose();
});

test("PE-026 非周期雷闪：间隔 ∈[4.3s,13.1s] 且非恒定间隔（旧 6s 固定窗被杀）", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  const thunderView = snap(Object.assign({}, RAIN_VIEW, { weatherCode: 95 }));
  m.fx.update({ view: thunderView, scope: "local" });
  assert.equal(m.fx.status().category, "thunder");
  m.rafh.pump();
  // 推进 30s 动态帧，采样 strikeIn 上升沿（闪窗开始）
  const strikes = [];
  let prev = false;
  for (let i = 0; i < 300; i++) {
    m.clock.advance(100);
    m.rafh.pump();
    const s = m.fx.status().strikeIn === true;
    if (s && !prev) strikes.push(m.clock.value);
    prev = s;
  }
  assert.ok(strikes.length >= 2, "30s 内至少两次闪（首次 2.6~8.6s 后）: " + strikes.length);
  const gaps = [];
  for (let i = 1; i < strikes.length; i++) gaps.push(strikes[i] - strikes[i - 1]);
  for (const g of gaps) assert.ok(g >= 4300 && g <= 13100, "闪间隔 ∈[4.35s,13.05s]：实际 " + g);
  const unique = new Set(gaps);
  assert.ok(unique.size >= 2, "间隔非恒定（周期窗变异被杀）: " + JSON.stringify(gaps));
  m.fx.dispose();
});

test("QA-RO 竞态修复: 区域模式下宿主 RO 不覆盖区域几何（太阳不再被非均匀拉伸）", () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  m.fx.setRegion({ x: 10, y: 5, w: 216, h: 112 });
  assert.deepEqual([m.fx.status().width, m.fx.status().height], [216, 112], "区域几何生效");
  // 宿主 RO 再报整舞台尺寸：不得覆盖区域 backing/CSS（修复前 backing 变回 300×200 而 CSS 仍是 216×112）
  m.ro.instances[0].fire(644, 56);
  assert.deepEqual([m.fx.status().width, m.fx.status().height], [216, 112], "RO 不覆盖区域模式几何");
  // 复位铺满后 RO 恢复权威
  m.fx.clearRegion();
  m.ro.instances[0].fire(644, 56);
  assert.deepEqual([m.fx.status().width, m.fx.status().height], [644, 56], "铺满模式 RO 恢复权威");
  m.fx.dispose();
});

test('D+ §10.5 失效场景只清屏一次：scope off 连续同值 update 不再连续 clearRect', () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.rafh.pump();
  m.fx.update({ scope: "off" });
  const c0 = ctxOf(m).clears;
  for (let i = 0; i < 10; i++) m.fx.update({ scope: "off" });
  assert.ok(ctxOf(m).clears <= c0 + 1, '失效场景至多清屏一次（旧实现每拍 clearRect）');
  m.fx.dispose();
});


test('D+ §10.6 DPR 变化必须重算 backing：同 rect 下 dpr 1→2 写入新 backing（M14 忽略 DPR 变异被杀）', () => {
  const writes = { n: 0 };
  const cf = { made: [] };
  cf.create = function () {
    const el = { className: "", style: {}, attrs: {}, _ctx: null };
    Object.defineProperty(el, "width", { get() { return el._w || 0; }, set(v) { writes.n++; el._w = v; } });
    Object.defineProperty(el, "height", { get() { return el._h || 0; }, set(v) { writes.n++; el._h = v; } });
    el.getContext = function () { if (!this._ctx) this._ctx = makeCtx2d(); return this._ctx; };
    el.setAttribute = function (k, v) { el.attrs[k] = v; };
    cf.made.push(el);
    return el;
  };
  let dprNow = 1;
  const m = makeFx({ cf, dpr: () => dprNow });
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  const w0 = writes.n;
  dprNow = 2;
  m.ro.instances[0].fire(300, 200);   // 同 rect 但 DPR 变 2：必须重写 backing（300→600）
  assert.ok(writes.n > w0, "DPR 变化写 backing（M14 忽略 DPR 的跳过逻辑被杀）");
  assert.equal(m.cf.made[0].width, 600, "backing 300→600");
  m.fx.dispose();
});

test('D+ §7.2 负坐标合法：setRegion 负 x/y 原样下发（不归零），否则视口投影平移', () => {
  const m = makeFx();
  m.fx.mount(makeHost(300, 200));
  m.fx.update({ view: RAIN_VIEW, scope: "local" });
  m.fx.setRegion({ x: -100, y: -50, w: 216, h: 112 });
  assert.equal(m.cf.made[0].style.left, "-100px", "负 x 不被归零钳制（M04 负坐标错误钳制变异被杀）");
  assert.equal(m.cf.made[0].style.top, "-50px", "负 y 不被归零钳制");
  m.fx.dispose();
});
