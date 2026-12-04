'use strict';
// 调度预算与几何缓存验收（specs/pixel-mascot.md「调度预算与几何缓存（v587）」）：
// 物理 rAF 环按需拉起 + 30 步/秒预算、舞台几何缓存（RO/1s 兜底）、外层节拍对隐藏舞台降频、dispose 归零。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pixel-mascot.js');
// Pet 3.0：物理纯函数层（zuPetPhys*）与 mascot 同处一个生产闭包（overlay.js 字典序拼接在 mascot 之前），
// 夹具须按真实拼接序先载入，否则步进 / 拖拽里的 zuPetPhys* 调用在沙箱内无定义（同 tests/overlay-pixel-mascot.test.cjs）。
const PHYS = readOverlayPart('05-pet-physics-core.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: 1,
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    style: {},
    children: [],
    childNodes: [],
    clientWidth: opts.clientWidth || 320,
    isConnected: true,
    _listeners: [],
    addEventListener(type, fn, cap) { this._listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = this._listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) this._listeners.splice(i, 1);
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    closest() { return null; },
    appendChild(child) {
      Object.defineProperty(child, 'parentNode', { value: this, writable: true, configurable: true });
      Object.defineProperty(child, 'parentElement', { value: this, writable: true, configurable: true });
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      if (child.parentNode === this) child.parentNode = null;
      if (child.parentElement === this) child.parentElement = null;
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      this.isConnected = false;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  Object.defineProperty(el, 'parentNode', { value: null, writable: true, configurable: true });
  Object.defineProperty(el, 'parentElement', { value: null, writable: true, configurable: true });
  return el;
}

function createHarness() {
  let nowMs = 1000000;
  const clock = () => nowMs;
  const FDate = function (arg) {
    return arg === undefined ? new Date(clock()) : new Date(arg);
  };
  FDate.now = clock;
  FDate.prototype = Date.prototype;

  const timers = [];
  let timerSeq = 1;
  const setTimeoutFake = (fn, ms) => {
    const t = { id: timerSeq++, fn, at: clock() + (ms || 0), cancelled: false, delay: ms || 0, unref() {} };
    timers.push(t);
    return t;
  };
  const clearTimeoutFake = (t) => { if (t) t.cancelled = true; };

  const rafs = [];
  let rafSeq = 1;
  const rafFake = (fn) => {
    const r = { id: rafSeq++, fn, cancelled: false };
    rafs.push(r);
    return r;
  };
  const cancelRafFake = (r) => { if (r) r.cancelled = true; };

  const ros = [];
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = new Set(); this.disconnected = false; ros.push(this); }
    observe(t) { this.targets.add(t); }
    unobserve(t) { this.targets.delete(t); }
    disconnect() { this.disconnected = true; this.targets.clear(); }
    fire() { this.cb([...this.targets].map((t) => ({ target: t, contentRect: { width: t.clientWidth || 0 } })), this); }
  }

  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const doc = {
    head,
    body,
    documentElement: makeEl('HTML'),
    createElement: (t) => makeEl(t),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = {
    MY_GEN: 'gen-tick-budget',
    mobileMode: false,
    state: { mascotEnabled: 1, mascotMode: 'quad_crabs', lang: 'zh' },
    stale: () => false,
    zuDocHidden: () => false,
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    Map,
    Date: FDate,
    Math,
    String,
    Object,
    Array,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    requestAnimationFrame: rafFake,
    cancelAnimationFrame: cancelRafFake,
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: () => ({}),
  };
  vm.createContext(ctx);
  vm.runInContext(PHYS, ctx, { filename: '05-pet-physics-core.js' });
  vm.runInContext(SRC, ctx);
  return {
    ctx,
    clock,
    ros,
    timers,
    rafs,
    advance(ms) { nowMs += ms; },
    advanceAndRun(ms) { nowMs += ms; return this.runDueTimers(); },
    runDueTimers() {
      const due = timers.filter((t) => !t.cancelled && t.at <= clock()).sort((a, b) => a.at - b.at);
      for (const t of due) { t.cancelled = true; t.fn(); }
      return due.length;
    },
    pumpFrames(frames, stepMs = 16.6) {
      for (let i = 0; i < frames; i++) {
        nowMs += stepMs;
        const live = rafs.filter((r) => !r.cancelled);
        rafs.length = 0;
        for (const r of live) r.fn(nowMs);
      }
    },
  };
}

function countSteps(h) {
  const orig = h.ctx.zuMascotStepPhysics;
  let n = 0;
  h.ctx.zuMascotStepPhysics = function () { n++; return orig.apply(this, arguments); };
  return () => n;
}

test('phys loop refuses to arm when every actor is at rest (120 frames, 0 steps)', () => {
  const h = createHarness();
  const actor = { dragging: false, flying: false };
  const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 400 }), actors: [actor] };
  h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
  const steps = countSteps(h);
  h.ctx.zuMascotArmPhys();
  h.pumpFrames(120);
  assert.equal(steps(), 0, 'at-rest roster must not step physics at all');
  assert.equal(h.ctx.zuMascotPhysRaf, 0, 'no rAF may stay registered');
  h.ctx.zuMascotDispose();
});

test('moving actors step at most 30 times per second; dragging keeps every frame', () => {
  const h = createHarness();
  const flyer = { x: 10, y: -300, vx: 2, vy: -8, w: 72, flying: true, el: { style: {} } };
  const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [flyer] };
  h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
  const steps = countSteps(h);
  h.ctx.zuMascotArmPhys();
  h.pumpFrames(60, 16.6);   // ~1s of display frames
  const n = steps();
  assert.ok(n > 0, 'a moving actor must step');
  assert.ok(n <= 31, 'moving physics is capped at 30 steps/s, got ' + n);
  h.ctx.zuMascotDispose();

  const h2 = createHarness();
  const dragActor = { dragging: true, flying: false };
  const flyer2 = { x: 10, y: -300, vx: 2, vy: -8, w: 72, flying: true, el: { style: {} } };
  const rec2 = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [dragActor, flyer2] };
  h2.ctx.zuMascotStages = new Map([[rec2.host, rec2]]);
  const steps2 = countSteps(h2);
  h2.ctx.zuMascotArmPhys();
  h2.pumpFrames(60, 16.6);
  assert.ok(steps2() > 40, 'an active drag keeps the full frame rate, got ' + steps2());
  h2.ctx.zuMascotDispose();
});

test('jump and thinking-move timelines land at the same wall-clock moments regardless of step rate', () => {
  const h = createHarness();
  const t0 = h.clock() + 5;
  const jumper = { x: 0, y: 52, w: 72, flying: true, el: { style: {} }, floorJump: { fromX: 0, fromY: 52, toX: 24, toY: 0, started: t0 } };
  const mover = { x: 0, w: 72, el: { style: {} }, thinkingMove: { dx: 0, start: t0, duration: 520, x: 0, y: 0 } };
  const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [jumper, mover] };
  h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
  h.ctx.zuMascotArmPhys();
  // 中途采样：位置只由 (now - started) 决定（进度公式），与步进次数无关
  h.advance(140); h.pumpFrames(1);
  const midProgress = (h.clock() - t0) / 340;
  assert.ok(midProgress > 0 && midProgress < 0.5, 'sample lands in the ascent half');
  const apex = Math.min(52, -9);
  const expectedY = apex + (52 - apex) * Math.pow(1 - 2 * midProgress, 2);
  assert.ok(Math.abs(jumper.y - expectedY) <= 1, 'ascent y follows the jump formula at wall-clock t, y=' + jumper.y + ' expected ' + expectedY);
  h.pumpFrames(80, 16.6);
  assert.equal(jumper.flying, false, 'floorJump lands at started+340 regardless of skipped frames');
  assert.equal(jumper.floorJump, null);
  assert.equal(jumper.x, 24, 'landing x is the jump target');
  assert.equal(jumper.y, 0);
  assert.equal(mover.thinkingMove, null, 'thinkingMove ends at start+duration on the wall clock');
  assert.ok(mover.squashUntil > t0 + 520, 'settling move schedules the squash pose right after it ends');
  h.ctx.zuMascotDispose();
});

test('state changes, external forces and visibility resume re-arm the physics loop next frame', () => {
  const h = createHarness();
  const actor = { x: 0, y: 0, w: 72, dragging: false, flying: false, el: { style: {} } };
  const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [actor] };
  h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
  h.ctx.zuMascotArmPhys();
  assert.equal(h.ctx.zuMascotPhysRaf, 0, 'rest state does not arm the loop');
  // 相位变化：thinkingMove 出现
  actor.thinkingMove = { dx: 0, start: h.clock(), duration: 520, x: 0, y: 0 };
  h.ctx.zuMascotArmPhys();
  assert.ok(h.ctx.zuMascotPhysRaf, 'phase change re-arms the loop');
  h.pumpFrames(60, 16.6);
  assert.equal(h.ctx.zuMascotPhysRaf, 0, 'loop settles again after the move ends');
  // 受外力：抛掷（flying + 速度）
  actor.flying = true; actor.vx = 4; actor.vy = -6;
  h.ctx.zuMascotArmPhys();
  assert.ok(h.ctx.zuMascotPhysRaf, 'external impulse re-arms the loop');
  h.pumpFrames(60, 16.6);
  assert.equal(h.ctx.zuMascotPhysRaf, 0);
  // 切回可见：空中运动残留时补拉；静止时不空拉
  actor.flying = true; actor.vx = 0; actor.vy = 30; actor.y = -10;
  h.ctx.zuMascotOnVisible();
  assert.ok(h.ctx.zuMascotPhysRaf, 'OnVisible resumes pending motion');
  h.pumpFrames(40, 16.6);
  assert.equal(h.ctx.zuMascotPhysRaf, 0);
  h.ctx.zuMascotOnVisible();
  assert.equal(h.ctx.zuMascotPhysRaf, 0, 'OnVisible does not arm an idle loop');
  h.ctx.zuMascotDispose();
});

test('Pet 3.0 运动态也过静止门：弹簧拖拽 / 挤压 / 残余速度都应拉起物理环（合并主线 v587 的 pending 门时的并集，specs/smart-pet-physics.md）', () => {
  const cases = [
    ['弹簧拖拽', { dragging: true, springMode: true, vx: 0, vy: 0 }],
    ['挤压', { dragging: false, flying: false, squashAt: 1, vx: 0, vy: 0 }],
    ['残余速度', { dragging: false, flying: false, vx: 0.5, vy: 0 }],
  ];
  for (const [name, motion] of cases) {
    const h = createHarness();
    const actor = Object.assign({ x: 0, y: 0, w: 72, flying: false, dragging: false, el: { style: {} } }, motion);
    const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [actor] };
    h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
    assert.equal(h.ctx.zuMascotPhysPending(), true, name + ' 算运动中');
    h.ctx.zuMascotArmPhys();
    assert.ok(h.ctx.zuMascotPhysRaf, name + ' 拉起物理环（挡在环外 = 这类动画一帧都不走）');
    h.ctx.zuMascotDispose();
  }
  const h0 = createHarness();
  assert.equal(h0.ctx.zuMascotPhysPending(), false, '没有舞台 / 演员时不算运动中');
});

test('a static stage reads host geometry at most once per second', () => {
  const h = createHarness();
  let hostRects = 0;
  const host = {
    closest: () => null,
    getBoundingClientRect() { hostRects++; return { top: 524, left: 500, right: 1000 }; },
  };
  const actor = { x: 0, y: 0, w: 72, userPlaced: false, stackedOn: null, el: { style: {} } };
  const rec = { host, stage: makeEl('DIV', { clientWidth: 500 }), actors: [actor] };
  assert.equal(h.ctx.zuMascotAdjustStage(rec, h.clock()), false);
  const first = hostRects;
  assert.ok(first >= 1, 'the first call measures the host');
  for (let i = 1; i <= 30; i++) h.ctx.zuMascotAdjustStage(rec, h.clock() + i * 100);
  assert.ok(hostRects - first <= 3, 'static stage re-reads at most once per second, got ' + (hostRects - first) + ' extra reads over 3s');
});

test('ResizeObserver dirt re-reads immediately and the next tick re-clamps docked actors', () => {
  const h = createHarness();
  let hostRects = 0;
  const button = { getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 600, right: 800, width: 200, height: 32 }) };
  const row = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 476, bottom: 524, height: 48 }), querySelectorAll: () => [button] };
  const scope = { querySelector: () => row };
  const host = {
    closest: (sel) => (sel === '[data-testid="v4-composer"]' ? scope : null),
    getBoundingClientRect() { hostRects++; return { top: 524, left: 500, right: 1000 }; },
  };
  const actor = { x: 0, y: 0, w: 72, userPlaced: false, stackedOn: null, el: { style: {} } };
  const rec = { host, stage: makeEl('DIV', { clientWidth: 500 }), actors: [actor] };
  h.ctx.zuMascotAdjustStage(rec, h.clock());
  assert.equal(rec.lift, 52, 'status row lifts the stage');
  assert.ok(rec.geo, 'a stage geo cache is attached');
  assert.equal(rec.geo.dirty, false, 'the cache starts clean after a re-read');
  const afterFirst = hostRects;
  h.ctx.zuMascotAdjustStage(rec, h.clock() + 100);
  assert.equal(hostRects, afterFirst, 'inside the window the cache is consumed, no re-read');
  // 舞台尺寸变化（RO 触发）→ 立即重读并按新宽度重新钳位
  const ro = h.ros[h.ros.length - 1];
  assert.ok(ro && ro.targets.has(rec.stage) && ro.targets.has(rec.host), 'stage and host are observed');
  rec.stage.clientWidth = 200;
  ro.fire();
  assert.equal(rec.geo.dirty, true, 'RO marks the cache dirty');
  h.ctx.zuMascotAdjustStage(rec, h.clock() + 150);
  assert.equal(hostRects, afterFirst + 1, 'dirty cache re-reads immediately');
  assert.equal(rec.geo.dirty, false);
  assert.ok(actor.x >= 0 && actor.x + actor.w <= 200 - 36, 'actor re-clamped into the narrower stage, x=' + actor.x);
  h.ctx.zuMascotDispose();
});

test('geometry-hidden stages skip full renders and the whole tick drops to 1Hz with beat-aligned debt', () => {
  const h = createHarness();
  const host = makeEl('DIV');
  const stage = makeEl('DIV', { clientWidth: 400 });
  stage.setAttribute('data-polite', 'hide');
  const rec = { host, stage, actors: [], liftHidden: true, lastRenderAt: h.clock() - 100, isFree: false };
  h.ctx.zuMascotStages = new Map([[host, rec]]);
  let renders = 0;
  const origRender = h.ctx.zuMascotRenderStage;
  h.ctx.zuMascotRenderStage = function (r) { renders++; return origRender.call(this, r); };
  h.ctx.zuMascotArm();
  let fired = 0;
  for (let i = 0; i < 6; i++) {
    fired += h.advanceAndRun(500);
  }
  assert.ok(renders >= 1 && renders <= 4, 'hidden stage renders at ~1Hz, got ' + renders + ' renders in 3s');
  const longTimers = h.timers.filter((t) => t.delay >= 900);
  assert.ok(longTimers.length >= 1, 'the outer tick schedules a 1000ms quiet beat');
  // RO 失效 → 长拍在途时提前唤醒
  rec.lastRenderAt = h.clock() - 50;
  rec.geo = { dirty: true, hr: null, hrAt: 0, scopeEl: null, stageW: null, ro: null };
  h.ctx.zuMascotNudgeTick();
  assert.equal(h.ctx.zuMascotTickDebt, 0, 'nudge clears the beat debt');
  assert.ok(h.ctx.zuMascotTimer, 'nudge re-arms the tick');
  const nextDelay = h.timers.filter((t) => !t.cancelled).slice(-1)[0].delay;
  assert.equal(nextDelay, 100, 'the nudged tick runs on the base beat');
  h.advanceAndRun(150);
  assert.ok(renders >= 2, 'dirty geo forces a full render on the nudged tick');
  h.ctx.zuMascotDispose();
});

test('a quiet long beat interrupted by document hidden drops its debt: the first visible beat advances exactly one tick', () => {
  const h = createHarness();
  const host = makeEl('DIV');
  const stage = makeEl('DIV', { clientWidth: 400 });
  stage.setAttribute('data-polite', 'hide');
  const rec = { host, stage, actors: [], liftHidden: true, lastRenderAt: h.clock() - 100, isFree: false };
  h.ctx.zuMascotStages = new Map([[host, rec]]);
  let hidden = false;
  h.ctx.zuDocHidden = () => hidden;
  h.ctx.zuMascotArm();
  let guard = 0;
  while (h.ctx.zuMascotTickDebt === 0 && guard++ < 20) h.advanceAndRun(500);
  assert.equal(h.ctx.zuMascotTickDebt, 9, 'precondition: a quiet long beat is in flight (debt 9)');
  const idxBefore = h.ctx.zuMascotTickIdx;
  hidden = true;
  h.advanceAndRun(1100);   // 长拍定时器在隐藏期间触发：走隐藏早退
  assert.equal(h.ctx.zuMascotTickIdx, idxBefore, 'a hidden tick never advances the phase');
  assert.equal(h.ctx.zuMascotTickDebt, 0, 'the hidden early-return drops the quiet-beat debt (visibility resume schedules afresh)');
  hidden = false;
  h.ctx.zuMascotArm();     // OnVisible 补拍重新 arm（基拍）
  h.advanceAndRun(100);
  assert.equal(h.ctx.zuMascotTickIdx, idxBefore + 1, 'the first visible beat advances exactly one tick (no 10-tick phase jump)');
  h.ctx.zuMascotDispose();
});

test('a nudge during a quiet long beat drops its debt: the re-armed base beat advances exactly one tick', () => {
  const h = createHarness();
  const host = makeEl('DIV');
  const stage = makeEl('DIV', { clientWidth: 400 });
  stage.setAttribute('data-polite', 'hide');
  const rec = { host, stage, actors: [], liftHidden: true, lastRenderAt: h.clock() - 100, isFree: false };
  h.ctx.zuMascotStages = new Map([[host, rec]]);
  h.ctx.zuMascotArm();
  let guard = 0;
  while (h.ctx.zuMascotTickDebt === 0 && guard++ < 20) h.advanceAndRun(500);
  assert.equal(h.ctx.zuMascotTickDebt, 9, 'precondition: a quiet long beat is in flight (debt 9)');
  const idxBefore = h.ctx.zuMascotTickIdx;
  h.ctx.zuMascotNudgeTick();   // RO 失效 / 事件想让隐藏舞台下一拍就重读整帧
  assert.equal(h.ctx.zuMascotTickDebt, 0, 'the nudge drops the quiet-beat debt');
  const next = h.timers.filter((t) => !t.cancelled).slice(-1)[0];
  assert.equal(next.delay, 100, 'the nudged tick is re-armed on the base beat');
  h.advanceAndRun(100);
  assert.equal(h.ctx.zuMascotTickIdx, idxBefore + 1, 'the nudged tick advances exactly one tick (no 10-tick phase jump)');
  h.ctx.zuMascotDispose();
});

test('menu-hidden stages keep the cheap politeness re-check every beat and restore within one beat', () => {
  const h = createHarness();
  const host = makeEl('DIV');
  const stage = makeEl('DIV', { clientWidth: 400 });
  stage.setAttribute('data-polite', 'hide');
  const rec = { host, stage, actors: [], liftHidden: false, lastRenderAt: h.clock() - 50, isFree: false };
  h.ctx.zuMascotStages = new Map([[host, rec]]);
  let renders = 0;
  const origRender = h.ctx.zuMascotRenderStage;
  h.ctx.zuMascotRenderStage = function (r) { renders++; return origRender.call(this, r); };
  const realQSA = h.ctx.document.querySelectorAll;
  let cards = [];
  h.ctx.document.querySelectorAll = (sel) => (sel === '[data-elicitation-dialog-card]' ? cards : realQSA(sel));
  // 贴顶面板仍在：polite 保持 hide，每拍只做廉价复查（不整帧渲染）
  cards = [{ getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 40, bottom: 700, left: 400, right: 1100, width: 700, height: 660 }) }];
  h.ctx.zuMascotArm();
  h.advanceAndRun(100);
  h.advanceAndRun(100);
  assert.equal(stage.getAttribute('data-polite'), 'hide');
  assert.equal(renders, 0, 'menu-hidden stage does not full-render while the card persists');
  const base = h.timers.filter((t) => !t.cancelled).slice(-1)[0].delay;
  assert.equal(base, 100, 'menu-hidden keeps the base beat for a fast restore');
  // 面板消失：下一拍 polite 摘除并整帧恢复
  cards = [];
  h.advanceAndRun(100);
  assert.equal(stage.getAttribute('data-polite'), null, 'polite attr cleared within one beat');
  assert.ok(renders >= 1, 'stage fully renders as soon as it is visible again');
  h.ctx.document.querySelectorAll = realQSA;
  h.ctx.zuMascotDispose();
});

test('dispose tears down geo observers, rAF and timers; re-boot works', () => {
  const h = createHarness();
  const flyer = { x: 0, y: -50, vx: 1, vy: -4, w: 72, flying: false, el: { style: {} } };
  const rec = { host: makeEl('DIV'), stage: makeEl('DIV', { clientWidth: 320 }), actors: [flyer] };
  h.ctx.zuMascotStages = new Map([[rec.host, rec]]);
  h.ctx.zuMascotAdjustStage(rec, h.clock());
  flyer.flying = true;   // 先落缓存再起飞：AdjustStage 对空中演员提前返回是既有契约
  const ro = h.ros[h.ros.length - 1];
  assert.ok(ro && !ro.disconnected, 'geo RO attached');
  h.ctx.zuMascotArmPhys();
  h.ctx.zuMascotArm();
  assert.ok(h.ctx.zuMascotPhysRaf, 'phys loop armed before dispose');
  assert.ok(h.ctx.zuMascotTimer, 'tick timer armed before dispose');
  h.ctx.zuMascotDispose();
  assert.equal(ro.disconnected, true, 'geo RO disconnected on dispose');
  assert.equal(rec.geo, null, 'geo cache released');
  assert.equal(h.ctx.zuMascotPhysRaf, 0, 'no rAF survives dispose');
  assert.equal(h.ctx.zuMascotTimer, 0, 'no timer survives dispose');
  assert.equal(h.ctx.zuMascotStages.size, 0, 'stages cleared');
  h.ctx.zuMascotBoot();
  assert.equal(typeof h.ctx.zuMascotTick, 'function', 're-boot after dispose stays usable');
});
