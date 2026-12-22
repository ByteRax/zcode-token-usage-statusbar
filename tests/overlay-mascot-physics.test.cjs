'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// smart-pet-physics.md（git 历史） 运行时接线：手势状态机、弹簧/甩抛/弹弓、互撞、Q 弹、free 有界飞行、
// 取消出口与诊断归零。夹具照 overlay-mascot-pet-wiring.test.cjs（假 DOM/指针/FakeDate/无 rAF 同步路径），
// 物理分片按生产拼接序（sprite → physics → mascot）载入同一沙箱。
const SPRITE = readOverlayPart('05-pet-sprite.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');
const MASCOT = readOverlayPart('05-pixel-mascot.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: 1,
    nodeName: String(tag || 'DIV').toUpperCase(),
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    style: { setProperty(k, v) { this[k] = v; } },
    children: [],
    childNodes: [],
    clientWidth: opts.clientWidth || 320,
    isConnected: true,
    _listeners: [],
    addEventListener(type, fn) { this._listeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = this._listeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) this._listeners.splice(i, 1);
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    closest(sel) {
      if (sel === '.chat-composer-input-surface' && this.className.includes('chat-composer-input-surface')) return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    },
    getContext() {
      return {
        fillStyle: '', imageSmoothingEnabled: undefined,
        clearRect: () => {}, fillRect: () => {}, drawImage: () => {},
        getImageData: () => ({ data: new Uint8Array(192 * 208 * 4) }),
      };
    },
    appendChild(child) {
      Object.defineProperty(child, 'parentNode', { value: this, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(child, 'parentElement', { value: this, writable: true, configurable: true, enumerable: false });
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
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matches(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
  };
  Object.defineProperty(el, 'parentNode', { value: null, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(el, 'parentElement', { value: null, writable: true, configurable: true, enumerable: false });
  return el;
}

function matches(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const cls = el.className.split(/\s+/);
  if (sel === '.zu-mascot-stage' && cls.includes('zu-mascot-stage')) return true;
  if (sel === '.zu-mascot-free' && cls.includes('zu-mascot-free')) return true;
  if (sel === '.zu-mascot-actor' && cls.includes('zu-mascot-actor')) return true;
  if (sel === '.zu-mascot-canvas' && cls.includes('zu-mascot-canvas')) return true;
  if (sel === '.zu-pet3-sling-line' && cls.includes('zu-pet3-sling-line')) return true;
  if (sel === '.zu-pet3-sling-dot' && cls.includes('zu-pet3-sling-dot')) return true;
  if (sel === 'style.zu-mascot-style' && el.tagName === 'STYLE' && cls.includes('zu-mascot-style')) return true;
  return false;
}

const DEMO_PKG = {
  key: 'local-demo', provider: 'local', id: 'demo', displayName: 'Demo Pet',
  format: 2, atlas: { sha256: 'a'.repeat(64) }, manifest: { sha256: 'b'.repeat(64) },
};

function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);
  const surface = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  surface.appendChild(composer);
  body.appendChild(surface);

  const docListeners = [];
  const winListeners = [];
  const setConfigCalls = [];
  const rafQ = [];
  let now = opts.now === undefined ? 1000 : opts.now;
  let focused = true;

  const client = {
    get() { return { supported: true, packages: opts.packages || [], config: opts.config || {}, cfgRevision: 1, pc4HandshakeOk: true }; },
    /* V2 物理配置面（P7/X14：V1 zuPetBhv.cfg().physics 已废）：interaction 段，physicsPreset=off 即禁用 */
    pc4View: () => (opts.interaction ? { interaction: opts.interaction } : null),
    enabledKeys() { return ((opts.config || {}).enabledCustomIds || []).filter((k) => (opts.packages || []).some((p) => p.key === k)); },
    subscribe() { return () => {}; },
    probe() {},
    setConfig(patch, done) { setConfigCalls.push(patch); Object.assign(opts.config || {}, patch); if (done) done({ ok: true }); },
    loadAsset(key, sha, done) { done({ ok: true, blob: { width: 1536, height: 2288 }, cached: false }); },
  };

  const doc = {
    head, body, documentElement: docEl,
    createElement: (t) => makeEl(t),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) docListeners.splice(i, 1);
    },
    hasFocus: () => focused,
  };
  const win = {
    innerWidth: opts.winW || 1024,
    innerHeight: opts.winH || 768,
    __zusageDiag: {},
    __zusagePluginState: { petLibrary: true },
    addEventListener(type, fn) { winListeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) winListeners.splice(i, 1);
    },
    matchMedia: () => ({ matches: !!opts.reduced, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  };

  class FakeDate extends Date {}
  FakeDate.now = () => now;

  const ctx = {
    MY_GEN: 'gen-phys-1',
    mobileMode: false,
    state: { mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled, mascotMode: opts.mascotMode || 'off', mascotRoster: opts.roster, lang: 'zh', mascotHabitat: 0 },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    zuPetClient: client,
    L: (zh) => zh,
    persist: () => {},
    onVisibilityResume: () => {},
    perfMs: () => now,
    document: doc,
    window: win,
    Map, Set, Promise, Date: FakeDate, Math, JSON, String, Number, Object, Array, Boolean,
    isFinite, setTimeout, clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  if (opts.raf) {
    ctx.requestAnimationFrame = (fn) => { rafQ.push(fn); return rafQ.length; };
    ctx.cancelAnimationFrame = () => {};
  }
  vm.createContext(ctx);
  vm.runInContext(SPRITE, ctx);
  vm.runInContext(PHYS, ctx);
  vm.runInContext(MASCOT, ctx);
  return {
    ctx, head, body, surface, composer, docListeners, winListeners, rafQ, setConfigCalls, client, opts,
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
    setFocused(v) { focused = !!v; },
    pumpPhys(ts) {
      let guard = 0;
      let t = ts;
      while (rafQ.length && guard++ < 80) {
        const q = rafQ.splice(0);
        for (const fn of q) fn(t);
        t += 16.6;   // 每帧推进时间轴，避免同一 ts 连跑造成 dt=4ms 的假帧串
      }
      return rafQ.length;
    },
    pumpOnce(ts) {
      const q = rafQ.splice(0);
      for (const fn of q) fn(ts);
      return rafQ.length;
    },
  };
}

function boot(h) {
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0] || h.ctx.zuMascotFreeRec;
  return { rec, actor: rec && rec.actors ? rec.actors[0] : null };
}

function listeners(h, actor) {
  // window 指针对（move/up）在按下进入拖拽后才挂、手势结束即解（空闲 actor 零 window 监听）：调用时再取
  const win = (type) => h.winListeners.find((e) => e.type === type).fn;
  return {
    down: actor.el._listeners.find((e) => e.type === 'pointerdown').fn,
    cancel: actor.el._listeners.find((e) => e.type === 'pointercancel').fn,
    lost: actor.el._listeners.find((e) => e.type === 'lostpointercapture').fn,
    move: (ev) => win('pointermove')(ev),
    up: (ev) => win('pointerup')(ev),
    blur: h.winListeners.find((e) => e.type === 'blur'),
  };
}

test('gesture: first pure click keeps poke counting; 4 clicks tickle; 6-streak angers; nothing flies', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { rec, actor } = boot(h);
  const { down, up } = listeners(h, actor);
  const tap = () => { down({ button: 0, pointerId: 1, clientX: 5, clientY: 5, preventDefault() {} }); up({ clientX: 5, clientY: 5 }); };
  assert.equal(actor.dragging, false, 'tap does not leave a drag state');
  tap(); tap(); tap();
  assert.equal(actor.tickleUntil, 0);
  tap();
  assert.ok(actor.tickleUntil > 0 && actor.sym === 'heart', 'four pure clicks trigger the tickle easter egg');
  assert.equal(actor.flying, false);
  assert.equal(h.setConfigCalls.length, 0);
  // 6 连生气：点击窗 450ms 会先触发 4 连 tickle，因此戳点间隔拉开到 500ms（pokeStreak 窗 3s）
  actor.tickleUntil = 0; actor.clicks = []; actor.pokeStreak = 0; actor.angryUntil = 0;
  for (let i = 0; i < 6; i++) {
    h.setNow(3000 + i * 500);
    tap();
  }
  assert.ok(actor.angryUntil > 0, 'six-streak pokes trigger angry');
  assert.equal(rec.actors.length, 1);
  h.ctx.zuMascotDispose();
});

test('gesture: slow drag past 5px settles on the ground (no throw); sub-threshold jiggle stays a click', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  move({ clientX: 12, clientY: 11 });
  up({ clientX: 12, clientY: 11 });
  assert.equal(actor.dragMoved, false, '2px jiggle stays below the unified 5px threshold');
  assert.ok(actor.clicks.length === 1, 'sub-threshold release still counts as a click');

  down({ button: 0, pointerId: 2, clientX: 10, clientY: 10, preventDefault() {} });
  move({ clientX: 60, clientY: 12 });
  up({ clientX: 60, clientY: 12 });
  assert.equal(actor.dragMoved, true, '50px drag crosses the threshold');
  assert.equal(actor.userPlaced, true);
  assert.equal(actor.flying, false, 'a slow drag never throws');
  assert.equal(actor.y, 0, 'composer ground settle');
  assert.ok(String(actor.el.style.transform).includes('translate3d'), 'settled transform written');
  h.ctx.zuMascotDispose();
});

test('throw: fast flick launches with the trail model (px/s), flies inside the stage and lands with squash', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  // 先慢拖抬到空中（释放点必须离地，地面释放与旧版同款语义=落步即落地）
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 60, clientY: -60 });
  // 快甩：25px/16ms ≈ 1560px/s，只取最近 150ms 窗
  for (let i = 1; i <= 4; i++) {
    h.setNow(1000 + i * 16);
    move({ clientX: 60 + i * 25, clientY: -60 });
  }
  up({ clientX: 160, clientY: -60 });
  assert.equal(actor.flying, true, 'fast flick throws');
  assert.ok(actor.vx > 10, `throw velocity converted to px/tick (${actor.vx})`);
  assert.ok(Math.abs(actor.vx) <= 27, 'velocity clamped to the small-stage cap');
  const maxX = Math.max(60, 320 - 36) - actor.w;
  let now = 1100;
  for (let i = 0; i < 200 && actor.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(recActors(h), 320, now, 1, recOf(h));
  }
  assert.equal(actor.flying, false, 'flight ends');
  assert.ok(actor.x >= 0 && actor.x <= maxX, 'landed inside the stage');
  assert.ok(actor.squashUntil > 0, 'landing squash pose');
  h.ctx.zuMascotDispose();
});

function recOf(h) { return [...h.ctx.zuMascotStages.values()][0]; }
function recActors(h) { return recOf(h).actors; }

test('sling: second press within 280ms and 12px arms the candidate; crossing the threshold converts and clears combos', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  const downEv = (pid) => ({ button: 0, pointerId: pid, clientX: 10, clientY: 10, preventDefault() {} });
  // 第一次纯点击
  down(downEv(1)); up({ clientX: 10, clientY: 10 });
  assert.equal(actor.clicks.length, 1);
  // 第二次按下（50ms 内同位置）→ 候选；拖远并抬到空中 → 转正
  h.setNow(1050);
  down(downEv(2));
  assert.equal(actor.slingCandidate, true, 'double press arms the sling candidate');
  h.setNow(1100);
  move({ clientX: 130, clientY: -50 });
  assert.equal(actor.slingPull, true, 'crossing the drag threshold converts to sling');
  assert.equal(actor.clicks.length, 0, 'sling clears the click combo');
  assert.ok(actor.stage.querySelectorAll('.zu-pet3-sling-line').length === 1, 'pull line drawn while sling is active');
  assert.ok(actor.stage.querySelectorAll('.zu-pet3-sling-dot').length > 0, 'prediction dots drawn');
  up({ clientX: 130, clientY: -50 });
  assert.equal(actor.flying, true, 'sling releases into flight');
  assert.ok(actor.vx < 0 && actor.vy > 0, 'launch direction is opposite to the pull (pull up-right -> launch down-left)');
  assert.equal(actor.tickleUntil, 0, 'sling never triggers tickle');
  assert.ok(!actor.stage.querySelector('.zu-pet3-sling-line'), 'sling UI removed on release');
  h.ctx.zuMascotDispose();
});

test('sling: pure double click (no drag) stays two clicks, no sling UI, combos intact', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  const { down, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  up({ clientX: 10, clientY: 10 });
  h.setNow(1050);
  down({ button: 0, pointerId: 2, clientX: 12, clientY: 10, preventDefault() {} });
  assert.equal(actor.slingCandidate, true);
  up({ clientX: 12, clientY: 10 });
  assert.equal(actor.clicks.length, 2, 'unconverted candidate still counts as a click');
  assert.equal(actor.slingPull, false);
  assert.ok(!actor.stage.querySelector('.zu-pet3-sling-line'), 'no sling UI without the conversion');
  h.ctx.zuMascotDispose();
});

test('manual sleep: tap only wakes (requestSleepIntent) and never starts a drag or counts combos', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  h.ctx.ZU_MASCOT_PC4_API.requestSleepIntent('native:g', 'manual', true, 'test');   // 入睡（乐观投影 intent=manual × enter）
  const intents = [];
  h.ctx.ZU_MASCOT_PC4_API.setSleepIntentHook((pk, intent, on, source) => intents.push([pk, intent, on, source]));
  const { down } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 5, clientY: 5, preventDefault() {} });
  assert.equal(actor.dragging, false, 'manual-asleep press does not start a drag');
  assert.deepEqual(intents, [['native:g', 'manual', false, 'drag']], 'tap wakes via requestSleepIntent（petKey 是 V2 身份键，带 drag 来源标注）');
  // 没进拖拽就没挂 window 指针对：抬起时无监听可触发，比「监听空转」更直接地保证不计数
  assert.equal(h.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup').length, 0, 'waking tap binds no window drag pair');
  assert.equal(actor.clicks.length, 0, 'waking tap does not count');
  h.ctx.zuMascotDispose();
});

function stubBody(id, x, y, vx, vy, extra) {
  return Object.assign({
    el: makeEl('DIV'), x, y, w: 40, boxH: 40, vx, vy,
    asleep: false, dragging: false, flying: false, stackedOn: null,
    physId: id, squashAt: 0, squashAmp: 0, squashDur: 0, physBusyUntil: 0,
    floorJump: null, thinkingMove: null, walkSteps: 0, entry: null, kind: 'g', idx: id,
    springMode: false, flightStart: 0, userPlaced: false,
  }, extra || {});
}

test('collision: 1/8/16 bodies stay stable; asleep actors are immovable obstacles; stack pairs exempt; no energy growth', () => {
  const h = createHarness({ roster: {} });
  const rec = { lift: 0, pairCool: undefined };
  const now = 1000;
  // 1 只：无 crash、无 keep
  const one = [stubBody(1, 10, 0, 0, 0)];
  assert.equal(h.ctx.zuMascotStepPhysics(one, 400, now, 1, rec), false);
  // 8 只：相向两簇（左簇 +150 / 右簇 -150），对撞、分离、耗散
  const eight = [];
  for (let i = 0; i < 8; i++) eight.push(stubBody(i + 1, i < 4 ? 40 + i * 24 : 200 + (i - 4) * 24, 0, i < 4 ? 150 : -150, 0));
  // 单趟解算：全部有限、速度有界（等质量冲量分配不放大任何一体越过参与速度之和）
  h.ctx.zuMascotStepPhysics(eight, 400, now, 1, rec);
  for (const a of eight) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.vx), 'finite body state');
    assert.ok(Math.abs(a.vx) <= 400 + 1e-6, `velocity bounded (vx=${a.vx})`);
  }
  // 16 只：极小舞台 + NaN 邻居也不炸
  const sixteen = [];
  for (let i = 0; i < 16; i++) sixteen.push(stubBody(i + 1, i * 6, 0, 0, 0, i === 7 ? { x: NaN } : {}));
  h.ctx.zuMascotStepPhysics(sixteen, 120, now, 1, rec);
  assert.ok(sixteen.every((a) => a === sixteen[7] || Number.isFinite(a.x)), 'finite bodies survive a NaN neighbor');
  // 睡眠 actor = 静止障碍：不位移、不获得速度、不被碰撞改写 transform 位置
  const obst = stubBody(1, 0, 0, 0, 0, { asleep: true });
  const striker = stubBody(2, 39, 0, -500, 0);
  const pair = [obst, striker];
  h.ctx.zuMascotStepPhysics(pair, 400, now, 1, rec);
  assert.deepEqual([obst.x, obst.vx], [0, 0], 'sleeping obstacle immovable');
  assert.ok(striker.vx > 0, 'striker bounces off');
  assert.ok(obst.squashUntil === undefined || !obst.squashAt, 'sleeping obstacle is not squashed by the impact');
  // 叠塔 pair 豁免：支持关系不被冲量拆散
  const base = stubBody(1, 0, 0, 0, 0);
  const rider = stubBody(2, 20, -26, 100, 0, { stackedOn: base });
  const tower = [base, rider];
  h.ctx.zuMascotStepPhysics(tower, 400, now, 1, rec);
  assert.equal(rider.stackedOn, base, 'tower link intact');
  assert.equal(rider.x, 20, 'exempt pair position untouched');
  assert.ok(Math.abs(rider.vx - 100) < 1e-6, `exempt pair velocity untouched (vx=${rider.vx})`);
  h.ctx.zuMascotDispose();
});

test('tower: 5-layer stack survives dragging a member and the collision pass keeps support relations', () => {
  const h = createHarness({ roster: { g: 1, c: 1, k: 1, d: 1, w: 1 } });
  const { rec } = boot(h);
  assert.equal(rec.actors.length, 5);
  // 逐层叠塔（模拟 EndDrag 的 FindStackTarget 结果链）
  for (let i = 1; i < rec.actors.length; i++) rec.actors[i].stackedOn = rec.actors[i - 1];
  // 塔身上放一个飞行体掠过：叠塔 pair 不互撞、链不变
  const flyer = rec.actors[0];
  flyer.flying = true; flyer.vx = 8; flyer.vy = 4; flyer.flightStart = h.getNow();
  let now = h.getNow();
  for (let i = 0; i < 60 && flyer.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(rec.actors, 320, now, 1, rec);
  }
  assert.equal(flyer.flying, false, 'flyer landed');
  for (let i = 1; i < rec.actors.length; i++) {
    assert.equal(rec.actors[i].stackedOn, rec.actors[i - 1], `stack link ${i} intact`);
  }
  h.ctx.zuMascotDispose();
});

test('free off (default): fast flick places in place and saves once; cancelled exits never save', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: {} },
    mascotEnabled: 1,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const actor = h.ctx.zuMascotFreeRec.actors.find((a) => a.entry);
  const { down, move, up, cancel, blur } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  for (let i = 1; i <= 3; i++) { h.setNow(1000 + i * 16); move({ clientX: 100 + i * 30, clientY: 100 }); }
  up({ clientX: 190, clientY: 100 });
  assert.equal(actor.flying, false, 'freeThrow off: no bounded flight');
  assert.equal(h.setConfigCalls.length, 1, 'normal drop saves freePositions once');
  // 取消不落盘
  down({ button: 0, pointerId: 2, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 200, clientY: 120 });
  blur.fn();
  assert.equal(h.setConfigCalls.length, 1, 'blur cancel does not save');
  down({ button: 0, pointerId: 3, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 210, clientY: 120 });
  cancel();
  assert.equal(h.setConfigCalls.length, 1, 'pointercancel does not save');
  h.ctx.zuMascotDispose();
  assert.equal(h.setConfigCalls.length, 1, 'dispose does not save');
});

test('free on (freeThrow): bounded flight stays inside the safe region, settles with exactly one save', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  h.opts.interaction = { physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: true, freeGravity: false };   // V2 interaction 段
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const frec = h.ctx.zuMascotFreeRec;
  const actor = frec.actors.find((a) => a.entry);
  const { down, move, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 100 + i * 30, clientY: 100 }); }
  up({ clientX: 220, clientY: 100 });
  assert.equal(actor.flying, true, 'freeThrow enables bounded flight');
  assert.equal(h.setConfigCalls.length, 0, 'no save while flying');
  let now = h.getNow();
  const fb0 = { x0: 0, y0: 48, x1: 640 - actor.w, y1: 480 - (actor.boxH || 56) };
  for (let i = 0; i < 400 && actor.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(frec.actors, frec.stage.clientWidth, now, 1, frec);
    assert.ok(actor.x >= fb0.x0 - 0.6 && actor.x <= fb0.x1 + 0.6, 'in-bounds while flying');
    assert.ok(actor.y >= fb0.y0 - 0.6 && actor.y <= fb0.y1 + 0.6, 'below the title bar while flying');
  }
  assert.equal(actor.flying, false, 'flight settles');
  assert.equal(h.setConfigCalls.length, 1, 'exactly one CAS save on settle');
  assert.ok(Number.isFinite(actor.fx) && Number.isFinite(actor.fy) && actor.fx >= 0 && actor.fx <= 1, 'fx renormalized');
  // 隐藏中不提交迟到位置：再飞一次，中途 hidden 取消，不保存
  down({ button: 0, pointerId: 2, clientX: 100, clientY: 100, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h.setNow(now + i * 16); move({ clientX: 100 + i * 30, clientY: 100 }); }
  up({ clientX: 220, clientY: 100 });
  assert.equal(actor.flying, true);
  const savesBefore = h.setConfigCalls.length;
  h.setHidden(true);
  h.ctx.zuMascotTick();
  h.setHidden(false);
  assert.equal(actor.flying, false, 'hidden cancels the flight');
  assert.equal(h.setConfigCalls.length, savesBefore, 'hidden never commits a late position');
  h.ctx.zuMascotDispose();
});

test('free flight respects a shrunk window (resize clamp) and tiny stages forbid the launch', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  h.opts.interaction = { physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: true, freeGravity: true };   // V2 interaction 段
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const frec = h.ctx.zuMascotFreeRec;
  const actor = frec.actors.find((a) => a.entry);
  const { down, move, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 100 + i * 30, clientY: 100 }); }
  h.ctx.window.innerWidth = 300;   // 飞行中缩窗：下一帧按新边界钳制
  up({ clientX: 220, clientY: 100 });
  assert.equal(actor.flying, true);
  let now = h.getNow();
  for (let i = 0; i < 400 && actor.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(frec.actors, frec.stage.clientWidth, now, 1, frec);
    assert.ok(actor.x <= 300 - actor.w + 0.6, 'clamped to the shrunk window');
  }
  assert.equal(actor.flying, false);
  h.ctx.zuMascotDispose();

  // 可用空间太小：禁飞（回原位落点）
  const h2 = createHarness({
    roster: {}, packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: {} },
    winW: 90, winH: 120, mascotEnabled: 1,
  });
  h2.opts.interaction = { physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: true, freeGravity: false };   // V2 interaction 段
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  const a2 = h2.ctx.zuMascotFreeRec.actors.find((a) => a.entry);
  const l2 = listeners(h2, a2);
  l2.down({ button: 0, pointerId: 1, clientX: 20, clientY: 80, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h2.setNow(1000 + i * 16); l2.move({ clientX: 20 + i * 30, clientY: 80 }); }
  l2.up({ clientX: 140, clientY: 80 });
  assert.equal(a2.flying, false, 'space smaller than 1.5x actor forbids the launch');
  h2.ctx.zuMascotDispose();
});

test('cancel exits: pointercancel / lostcapture / blur / hidden / dispose / stage-detach all settle safely without throwing', () => {
  for (const exit of ['pointercancel', 'lostpointercapture', 'blur', 'hidden', 'dispose', 'detach']) {
    // 带 sprite（blur/hidden 监听随 sprite actor 挂载，PetUiSync）
    const h = createHarness({
      roster: {}, packages: [DEMO_PKG],
      config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1,
    });
    const { actor } = boot(h);
    const released = [];
    actor.el.setPointerCapture = () => {};
    actor.el.releasePointerCapture = (id) => released.push(id);
    const { down, move } = listeners(h, actor);
    down({ button: 0, pointerId: 9, clientX: 0, clientY: 0, preventDefault() {} });
    move({ clientX: 30, clientY: 0 });
    if (exit === 'pointercancel') listeners(h, actor).cancel();
    else if (exit === 'lostpointercapture') listeners(h, actor).lost();
    else if (exit === 'blur') listeners(h, actor).blur.fn();
    else if (exit === 'hidden') { h.setHidden(true); h.ctx.zuMascotTick(); h.setHidden(false); }
    else if (exit === 'dispose') h.ctx.zuMascotDispose();
    else if (exit === 'detach') { actor.stage.isConnected = false; h.ctx.zuMascotTick(); }
    assert.equal(actor.dragging, false, `${exit}: drag ended`);
    assert.deepEqual(released, [9], `${exit}: capture released`);
    assert.equal(actor.flying, false, `${exit}: no throw`);
    assert.deepEqual(h.setConfigCalls, [], `${exit}: nothing saved`);
    if (exit !== 'dispose' && exit !== 'detach') {
      // 再次按下可重新起手：轨迹/候选重置
      const l2 = listeners(h, actor);
      l2.down({ button: 0, pointerId: 10, clientX: 40, clientY: 40, preventDefault() {} });
      assert.equal(actor.dragging, true, `${exit}: gesture reusable`);
      assert.equal(actor.slingCandidate, false, `${exit}: sling candidate reset`);
      assert.ok(actor.moveSamples.length >= 1, `${exit}: trail restarted`);
    }
    h.ctx.zuMascotDispose();   // 每种出口后都收口主循环定时器
  }
});

test('mid-flight cancel (blur) settles at ground without saving', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  const blur = h.winListeners.find((e) => e.type === 'blur');
  assert.ok(!blur, 'no blur listener without sprite actors (PetUiSync stays cold)');
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 60, clientY: -60 });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 60 + i * 25, clientY: -60 }); }
  up({ clientX: 160, clientY: -60 });
  assert.equal(actor.flying, true);
  // window blur 的全量收口由 CancelAllDrags 承担：飞行安全落定、不投掷不落盘
  h.ctx.zuMascotCancelAllDrags(true);
  assert.equal(actor.flying, false, 'cancel settles the flight');
  assert.equal(actor.y, 0, 'settled on the ground');
  h.ctx.zuMascotDispose();
});

test('v733: 宠物系统整体忽略系统减少动态——OS reduce 开着，弹簧/甩抛/弹弓全照常', () => {
  const h = createHarness({ roster: { g: 1 }, reduced: true, raf: true });
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  assert.equal(actor.springMode, true, 'spring drag armed even with OS reduced motion (ignored)');
  move({ clientX: 60, clientY: 0 });
  assert.notEqual(actor.x, 60, 'spring target-only write (not direct follow)');
  // 斜上甩：撞墙回弹本就发生在滞空段（贴地横甩 vy=0 起飞即落地，两版物理同构，非回归）
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 60 + i * 30, clientY: -20 - i * 10 }); }
  up({ clientX: 150, clientY: -60 });
  assert.equal(actor.flying, true, 'throw fires under OS reduced motion');
  assert.ok(actor.vy < 0, 'upward component kept (flight can reach walls): vy=' + actor.vy);
  assert.equal(actor.dragMoved, true);
  // 第二次按下 280ms 内且 ≤12px（弹弓双按容差）→ 候选照常形成
  h.setNow(1200);
  down({ button: 0, pointerId: 2, clientX: 5, clientY: 0, preventDefault() {} });
  assert.equal(actor.slingCandidate, true, 'sling candidate forms under OS reduced motion');
  up({ clientX: 205, clientY: 0 });
  h.ctx.zuMascotDispose();
});

test('physics disabled: legacy px/tick flick preserved (|vx|<=14), no sling, no spring', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.opts.interaction = { physicsPreset: 'off', slingshot: true, collide: true, freeThrow: false, freeGravity: false };   // V2：physicsPreset=off 即物理禁用
  const { actor } = boot(h);
  const { down, move, up } = listeners(h, actor);
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 60, clientY: -60 });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 60 + i * 25, clientY: -60 }); }
  up({ clientX: 160, clientY: -60 });
  assert.equal(actor.flying, true, 'legacy throw still fires when physics is off');
  assert.ok(Math.abs(actor.vx) <= 14, `legacy velocity clamp kept (vx=${actor.vx})`);
  h.setNow(1200);
  down({ button: 0, pointerId: 2, clientX: 0, clientY: 0, preventDefault() {} });
  assert.equal(actor.slingCandidate, false, 'no sling candidate when physics is off');
  h.ctx.zuMascotDispose();
});

test('rAF scheduler: arms on dynamic bodies, writes positions single-point, diag raf/physActive return to zero, dt clamp bounds the catch-up', () => {
  const h = createHarness({ roster: { g: 1 }, raf: true });
  const { actor } = boot(h);
  const diag = () => h.ctx.window.__zusageDiag.pet;
  const { down, move, up } = listeners(h, actor);
  // 弹簧拖拽：rAF 存在 + composer + enabled → springMode
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  assert.equal(actor.springMode, true, 'spring drag armed with rAF present');
  assert.equal(diag().raf, 1, 'phys rAF reported armed');
  move({ clientX: 60, clientY: 0 });
  assert.notEqual(actor.x, 60, 'pointer move does not teleport (spring target only)');
  const x0 = actor.x;
  h.pumpPhys(16);
  h.pumpPhys(32);
  assert.ok(actor.x > x0, 'spring advances toward the pointer target');
  assert.ok(actor.x < 60 + 1, 'spring has not overshot the target');
  h.setNow(1100);
  move({ clientX: 70, clientY: 0 });
  up({ clientX: 70, clientY: 0 });
  let guard = 0;
  while (h.pumpPhys(h.getNow() + ++guard * 16) > 0 && guard < 80) {
    if (diag().raf === 0 && diag().physActive === 0) break;
  }
  assert.equal(diag().raf, 0, 'diag raf returns to 0 once everything settles');
  assert.equal(diag().physActive, 0, 'diag physActive returns to 0');
  assert.equal(actor.springMode, false);
  // dt 钳：ts 大跳不追帧（单帧位移 ≤ 27px/tick × 50ms/16.6ms）
  down({ button: 0, pointerId: 2, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 60, clientY: -60 });
  for (let i = 1; i <= 4; i++) { h.setNow(2000 + i * 16); move({ clientX: 60 + i * 25, clientY: -60 }); }
  up({ clientX: 160, clientY: -60 });
  assert.equal(actor.flying, true);
  const bx = actor.x;
  h.pumpOnce(h.getNow() + 60000);   // ts 巨幅前跳，只量单帧
  const jump = Math.abs(actor.x - bx);
  assert.ok(jump <= 27 * (50 / 16.6) + 2, `long dt clamped (${jump.toFixed(1)}px per frame)`);
  // 隐藏停物理并归零
  h.setHidden(true);
  h.ctx.zuMascotTick();
  h.setHidden(false);
  assert.equal(diag().raf, 0, 'hidden zeroes diag raf');
  assert.equal(diag().physActive, 0, 'hidden zeroes diag physActive');
  h.ctx.zuMascotDispose();
});

/* ---------- v670 叠塔上限 100＋自由停放全权参与叠塔 ---------- */

const DEMO_PKG2 = {
  key: 'local-demo2', provider: 'local', id: 'demo2', displayName: 'Demo Pet 2',
  format: 2, atlas: { sha256: 'c'.repeat(64) }, manifest: { sha256: 'd'.repeat(64) },
};

function freeHarness(h, extra) {
  h.opts.interaction = Object.assign({ physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: false, freeGravity: false }, extra || {});
}

function freePair(h) {
  const frec = h.ctx.zuMascotFreeRec;
  const base = frec.actors.find((a) => a.entry && a.entry.key === 'local-demo');
  const rider = frec.actors.find((a) => a.entry && a.entry.key === 'local-demo2');
  return { frec, base, rider };
}

function freeListeners(h, frec, actor) {
  // window 指针对在按下进入拖拽后才挂：同屏只有被拖的那只在册，调用时取当前在册的那一对
  const win = (type) => h.winListeners.find((e) => e.type === type).fn;
  return {
    down: actor.el._listeners.find((e) => e.type === 'pointerdown').fn,
    move: (ev) => win('pointermove')(ev),
    up: (ev) => win('pointerup')(ev),
  };
}

test('tower cap: 100 tiers is the ceiling and the traversal guards survive a 100-deep chain', () => {
  const h = createHarness({ roster: { g: 1 } });
  const { rec } = boot(h);
  const mk = (i) => ({ el: makeEl('DIV'), kind: 'clawd', w: 72, boxH: 56, x: 0, y: 0, stackedOn: null, dragging: false, flying: false, id: i });
  const chain = Array.from({ length: 99 }, (_, i) => mk(i));
  for (let i = 1; i < 99; i++) chain[i].stackedOn = chain[i - 1];
  assert.equal(h.ctx.zuMascotStackDepth(chain[98]), 99, 'depth walks the full 99-deep chain');
  const extra = mk(99);
  chain.push(extra);
  assert.equal(h.ctx.zuMascotFindStackTarget(chain, extra), chain[98], 'the 100th pet can join a 99-tier tower');
  extra.stackedOn = chain[98];
  assert.equal(h.ctx.zuMascotStackDepth(extra), 100, 'a 100-tier tower sits at the cap');
  const over = mk(100);
  chain.push(over);
  assert.equal(h.ctx.zuMascotFindStackTarget(chain, over), null, '101st pet cannot join a 100-tier tower');
  assert.ok(rec.actors.length >= 1);
  h.ctx.zuMascotDispose();
});

test('free stack: dropping near a tower head stacks without saving; dropping far above just parks', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG, DEMO_PKG2],
    config: { enabledCustomIds: ['local-demo', 'local-demo2'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  freeHarness(h);
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const { frec, base, rider } = freePair(h);
  assert.ok(base && rider, 'both sprite pets mount on the free stage');
  base.x = 100; base.y = 300;   // 塔基摆进合法停放带（sprite boxH≈107，窗口底 73px 内是区底弹缘）
  const landY = base.y - h.ctx.zuMascotStepH(base, rider);
  const { down, move, up } = freeListeners(h, frec, rider);
  // 贴近塔顶松手：塔顶落点上方 20px（< 48 邻近门）→ 上塔，不落盘
  const startX = rider.x, startY = rider.y;
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 110 - startX, clientY: landY - 20 - startY });
  up({ clientX: 110 - startX, clientY: landY - 20 - startY });
  assert.equal(rider.stackedOn, base, 'near-head drop stacks onto the tower');
  assert.equal(rider.x, 100, 'rider centered on the base');
  assert.equal(rider.y, landY, 'rider sits at the tower head');
  assert.equal(h.setConfigCalls.length, 0, 'stacking never writes freePositions');
  h.ctx.zuMascotRenderStage(frec);
  assert.equal(rider.x, 100, 'tower sync keeps the rider centered');
  assert.equal(rider.y, landY, 'tower sync keeps the rider at the head');
  // 悬在塔顶上方 100px 松手：不吸塔，照常按停放落盘
  rider.stackedOn = null;
  down({ button: 0, pointerId: 2, clientX: 0, clientY: 0, preventDefault() {} });
  move({ clientX: 110 - rider.x, clientY: landY - 100 - rider.y });
  up({ clientX: 110 - rider.x, clientY: landY - 100 - rider.y });
  assert.equal(rider.stackedOn, null, 'a drop far above the head never snaps onto the tower');
  assert.equal(h.setConfigCalls.length, 1, 'plain park still saves freePositions once');
  h.ctx.zuMascotDispose();
});

test('free stack: a downward throw lands on the tower head and never commits a position', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG, DEMO_PKG2],
    config: { enabledCustomIds: ['local-demo', 'local-demo2'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  freeHarness(h, { freeThrow: true });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const { frec, base, rider } = freePair(h);
  base.x = 100; base.y = 300;
  rider.x = 110; rider.y = 150;   // 塔头正上方起甩：样本纯竖直（vx≈0），落点在窗口底钳位缘之上
  const { down, move, up } = freeListeners(h, frec, rider);
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: 0, clientY: i * 40 }); }
  up({ clientX: 0, clientY: 160 });
  assert.equal(rider.flying, true, 'freeThrow launch');
  assert.ok(rider.vy > 0, 'thrown downward');
  let now = h.getNow();
  for (let i = 0; i < 400 && rider.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(frec.actors, 640, now, 1, frec);
  }
  assert.equal(rider.flying, false, 'flight ends on the tower head');
  assert.equal(rider.stackedOn, base, 'downward throw stacks onto the tower');
  assert.equal(rider.y, base.y - h.ctx.zuMascotStepH(base, rider), 'rider rests at the tower head');
  assert.equal(h.setConfigCalls.length, 0, 'tower landing never commits freePositions');
  h.ctx.zuMascotDispose();
});

test('free stack: parked pets are static obstacles (a flyby bounces off, the parked pet never moves)', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG, DEMO_PKG2],
    config: { enabledCustomIds: ['local-demo', 'local-demo2'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  freeHarness(h, { freeThrow: true });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const { frec, base, rider } = freePair(h);
  base.x = 200; base.y = 200;
  const baseX = base.x, baseY = base.y;
  rider.y = 200;   // 与塔基同带：纯水平甩过塔基（窗口样本 y 恒定 → vy=0，绝不触发下落上塔门）
  const dir = rider.x < base.x ? 1 : -1;
  const { down, move, up } = freeListeners(h, frec, rider);
  down({ button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); move({ clientX: dir * (30 + i * 25), clientY: 0 }); }
  up({ clientX: dir * 130, clientY: 0 });
  assert.equal(rider.flying, true, 'horizontal throw');
  assert.equal(rider.vy, 0, 'no vertical component');
  let now = h.getNow();
  for (let i = 0; i < 400 && rider.flying; i++) {
    now += 16;
    h.ctx.zuMascotStepPhysics(frec.actors, 640, now, 1, frec);
  }
  assert.equal(rider.flying, false, 'flyby settles');
  assert.equal(base.x, baseX, 'parked pet is never pushed by collisions');
  assert.equal(base.y, baseY, 'parked pet is never pushed by collisions');
  assert.equal(rider.stackedOn, null, 'a horizontal flyby (vy never positive) does not stack');
  h.ctx.zuMascotDispose();
});

test('free stack: pulling the base away hands the column to the rider and renormalizes fx/fy', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG, DEMO_PKG2],
    config: { enabledCustomIds: ['local-demo', 'local-demo2'], placement: 'free', freePositions: {} },
    winW: 640, winH: 480, mascotEnabled: 1,
  });
  freeHarness(h);
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const { frec, base, rider } = freePair(h);
  base.x = 100; base.y = 300;
  rider.stackedOn = base;
  rider.x = 100; rider.y = base.y - h.ctx.zuMascotStepH(base, rider);
  h.ctx.zuMascotCollapseTowerOnDetach(frec.actors, base, frec);
  assert.equal(rider.stackedOn, null, 'rider becomes the new base');
  assert.ok(Number.isFinite(rider.fx) && rider.fx >= 0 && rider.fx <= 1, 'fx renormalized');
  assert.ok(Number.isFinite(rider.fy) && rider.fy >= 0 && rider.fy <= 1, 'fy renormalized');
  assert.equal(rider.x, Math.round((rider.fx * Math.max(1, (640 - rider.w)))) , 'fx maps back to the clamped x');
  h.ctx.zuMascotDispose();
});
