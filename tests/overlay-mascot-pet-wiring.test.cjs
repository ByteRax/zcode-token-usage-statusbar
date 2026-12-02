'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const turnStats = require('../turn-stats.js');

// G 的接线测试：05-pet-sprite.js + 05-pixel-mascot.js 载入同一沙箱，zuPetClient 用注入替身
//（specs/pet-library.md §9/§11；zuMascotMasterOf/CapCheck/ActiveList/Notify meta/EndDrag/自由停放）。
const SPRITE = readOverlayPart('05-pet-sprite.js');
const MASCOT = readOverlayPart('05-pixel-mascot.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const drawCalls = [];
  const ctxDraws = [];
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
    _drawCalls: drawCalls,
    _ctxDraws: ctxDraws,
    addEventListener(type, fn, cap) { this._listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = this._listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) this._listeners.splice(idx, 1);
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
        fillStyle: '',
        imageSmoothingEnabled: undefined,
        clearRect: () => {},
        fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h }),
        drawImage: (...a) => ctxDraws.push(a),
        getImageData: () => ({ data: new Uint8Array(192 * 208 * 4) }),
      };
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      Object.defineProperty(child, 'parentNode', { value: this, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(child, 'parentElement', { value: this, writable: true, configurable: true, enumerable: false });
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      const j = this.childNodes.indexOf(child);
      if (j >= 0) this.childNodes.splice(j, 1);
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
  const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.zu-mascot-stage' && el.className.split(/\s+/).includes('zu-mascot-stage')) return true;
    if (p === '.zu-mascot-free' && el.className.split(/\s+/).includes('zu-mascot-free')) return true;
    if (p === '.zu-mascot-actor' && el.className.split(/\s+/).includes('zu-mascot-actor')) return true;
    if (p === '.zu-mascot-canvas' && el.className.split(/\s+/).includes('zu-mascot-canvas')) return true;
    if (p === 'style.zu-mascot-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-mascot-style')) return true;
  }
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
  const probeCalls = [];
  const setConfigCalls = [];
  const loadCalls = [];
  const persistCalls = [];
  const subs = [];
  let now = opts.now === undefined ? 1000 : opts.now;
  const packages = opts.packages || [];
  const clientConfig = opts.config || {};
  const asset = opts.asset || { width: 1536, height: 2288 };

  const client = {
    get() {
      return {
        supported: true, probed: probeCalls.length > 0,
        packages, config: clientConfig, cfgRevision: 1,
      };
    },
    enabledKeys() {
      const keys = clientConfig.enabledCustomIds || [];
      return keys.filter((k) => packages.some((p) => p.key === k));
    },
    subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
    probe() { probeCalls.push(1); },
    setConfig(patch, done) {
      setConfigCalls.push(patch);
      Object.assign(clientConfig, patch);
      if (done) done({ ok: true });
    },
    loadAsset(key, sha, done) {
      loadCalls.push({ key, sha });
      // 05-pet-client 的真实回执形状：{ok:true, blob, cached} / {ok:false, error}
      if (opts.loadFails) done({ ok: false, error: 'io_error' });
      else done({ ok: true, blob: asset, cached: false });
    },
  };

  const doc = {
    head, body, documentElement: docEl,
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) docListeners.splice(i, 1);
    },
    hasFocus: () => true,
  };
  const win = {
    innerWidth: opts.winW || 1024,
    innerHeight: opts.winH || 768,
    __zusageDiag: {},
    __zusagePluginState: opts.pluginState === false ? undefined : { petLibrary: true },
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) winListeners.splice(i, 1);
    },
    matchMedia: () => ({ matches: !!opts.reduced, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  };
  if (opts.pluginState === false) delete win.__zusagePluginState;

  class FakeDate extends Date {}
  FakeDate.now = () => now;

  const ctx = {
    MY_GEN: 'gen-wire-1',
    mobileMode: false,
    state: {
      mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled,
      mascotMode: opts.mascotMode || 'off',
      mascotRoster: opts.roster,
      lang: 'zh',
      mascotHabitat: 1,
    },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    zuPetClient: opts.noClient ? undefined : client,
    L: (zh, en) => (ctx.state && ctx.state.lang === 'en' ? en : zh),
    persist: () => { persistCalls.push(1); },
    onVisibilityResume: () => {},
    perfMs: () => now,
    document: doc,
    window: win,
    Map, Set, Promise, Date: FakeDate, Math, JSON, String, Number, Object, Array, Boolean,
    isFinite, setTimeout, clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  vm.createContext(ctx);
  vm.runInContext(SPRITE, ctx);
  vm.runInContext(MASCOT, ctx);
  return {
    ctx, head, body, surface, composer, docListeners, winListeners,
    probeCalls, setConfigCalls, loadCalls, persistCalls, subs, client, clientConfig,
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
  };
}

function spriteOf(actor) { return actor && actor.adapter ? actor.adapter : null; }

test('master: native-only, custom-only, both and empty', () => {
  const native = createHarness({ roster: { g: 1 }, noClient: true });
  assert.equal(native.ctx.zuMascotMasterOf(), true);
  const empty = createHarness({ roster: {}, noClient: true });
  assert.equal(empty.ctx.zuMascotMasterOf(), false);
  const custom = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  assert.equal(custom.ctx.zuMascotMasterOf(), true);
  const both = createHarness({ roster: { c: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  assert.equal(both.ctx.zuMascotMasterOf(), true);
  const off = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: [] } });
  assert.equal(off.ctx.zuMascotMasterOf(), false);
});

test('cap: native m counts 3, boundary 7/8/9 and bilingual msg', () => {
  const second = Object.assign({}, DEMO_PKG, { key: 'petdex-two', id: 'two' });
  const h = createHarness({ roster: { c: 1, k: 1, d: 1, w: 1, m: 1 }, packages: [DEMO_PKG, second], config: { enabledCustomIds: [] } });
  let cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count, cap.max], [true, 7, 8]);
  h.clientConfig.enabledCustomIds = ['local-demo'];
  cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count], [true, 8]);
  h.clientConfig.enabledCustomIds = ['local-demo', 'petdex-two'];
  cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count, cap.max], [false, 9, 8]);
  assert.ok(cap.msg && cap.msg.indexOf('8') >= 0, 'over-cap message mentions the limit');
  assert.equal(h.ctx.zuMascotCapCheck().msg.length > 0, true);
});

test('activeList appends sprite entries after the native lineup; mode string stays compatible', () => {
  const native = createHarness({ roster: { g: 1, c: 1 }, noClient: true });
  assert.deepEqual([...native.ctx.zuMascotActiveList()], ['glm', 'clawd']);
  assert.equal(native.ctx.zuMascotMode(), 'glm,clawd');

  const customOnly = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  const list = customOnly.ctx.zuMascotActiveList();
  assert.equal(list.length, 1);
  assert.deepEqual(
    { kind: list[0].kind, key: list[0].key, format: list[0].format },
    { kind: 'sprite', key: 'local-demo', format: 2 },
  );
  assert.equal(list[0].pkg.displayName, 'Demo Pet');
  assert.equal(customOnly.ctx.zuMascotMode(), 'custom');

  const both = createHarness({ roster: { g: 1 }, packages: [DEMO_PKG, Object.assign({}, DEMO_PKG, { key: 'petdex-x', format: 1 })], config: { enabledCustomIds: ['local-demo', 'petdex-x'] } });
  const mixed = both.ctx.zuMascotActiveList();
  assert.equal(mixed[0], 'glm');
  assert.equal(mixed[1].kind, 'sprite');
  assert.equal(mixed[1].key, 'local-demo');
  assert.equal(mixed[2].format, 1, 'format comes from the package manifest');
  assert.equal(both.ctx.zuMascotMode(), 'custom');
});

test('notify meta: sprite success celebrates once per turnKey, no replay on remount, no turnId no party, interrupt consumes the turn', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.setNow(1000);
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const ad = spriteOf(actor);
  assert.ok(ad, 'sprite adapter attached synchronously via the stubbed loadAsset');
  assert.equal(ad.slot.state, 'ready');
  assert.equal(ad.animator.turn, null);

  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1' });
  assert.equal(ad.animator.phase, 'thinking');
  assert.equal(ad.animator.turn, 's1:t1');
  h.ctx.zuMascotRenderStage(rec);
  assert.ok(actor.cv._ctxDraws.length > 0, 'sprite draws through the adapter');

  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's1', turnId: 't1' });
  assert.equal(ad.animator.name, 'review', 'first success celebrates');
  const frame = ad.animator.idx;
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's1', turnId: 't1' });
  assert.equal(ad.animator.name, 'review');
  assert.equal(ad.animator.idx, frame, 'same-turn success replay does not restart the celebration');

  // 会话切换清场后，同一 turnKey 的迟到成功不补庆祝
  h.ctx.zuMascotNotify(h.composer, null);
  assert.equal(ad.animator.name, 'idle');
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's1', turnId: 't1' });
  assert.equal(ad.animator.name, 'idle', 'remount/replay never re-celebrates a known turnKey');

  // 缺 turnId 的成功对 sprite 不庆祝
  h.ctx.zuMascotNotify(h.composer, 'thinking');
  h.ctx.zuMascotNotify(h.composer, 'success');
  assert.equal(ad.animator.name, 'idle', 'missing turnId suppresses the sprite celebration');

  // completedInterrupted 消费该轮：乱序的同轮 success 不再庆祝
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's2', turnId: 't2' });
  h.ctx.zuMascotNotify(h.composer, 'completedInterrupted', { sid: 's2', turnId: 't2' });
  assert.equal(ad.animator.turnSeen('s2:t2'), true, 'abort consumes the turn inside the animator');
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's2', turnId: 't2' });
  assert.notEqual(ad.animator.name, 'review', 'interrupted turn never celebrates afterwards');

  h.ctx.zuMascotDispose();
});

test('endDrag: pointerup, pointercancel, lostpointercapture, blur, hidden and dispose all release capture', () => {
  const h = createHarness({ roster: { g: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const glm = rec.actors[0];
  const released = [];
  let captured = null;
  glm.el.setPointerCapture = (id) => { captured = id; };
  glm.el.releasePointerCapture = (id) => { released.push(id); };
  const down = (pid) => glm.el._listeners.find((e) => e.type === 'pointerdown').fn({ button: 0, pointerId: pid, clientX: 0, clientY: 0, preventDefault() {} });
  const up = h.winListeners.find((e) => e.type === 'pointerup');
  const move = h.winListeners.find((e) => e.type === 'pointermove');

  down(5);
  assert.equal(glm.dragging, true);
  assert.equal(captured, 5);
  up.fn({ clientX: 0, clientY: 0 });
  assert.equal(glm.dragging, false, 'pointerup ends the drag');
  assert.deepEqual(released, [5]);

  const cancel = glm.el._listeners.find((e) => e.type === 'pointercancel').fn;
  down(6); cancel();
  assert.equal(glm.dragging, false);
  assert.deepEqual(released, [5, 6]);

  const lost = glm.el._listeners.find((e) => e.type === 'lostpointercapture').fn;
  down(7); lost();
  assert.equal(glm.dragging, false);
  assert.deepEqual(released, [5, 6, 7]);

  const blur = h.winListeners.find((e) => e.type === 'blur');
  assert.ok(blur, 'window blur listener is mounted while sprite actors exist');
  down(8); blur.fn();
  assert.equal(glm.dragging, false);
  assert.deepEqual(released, [5, 6, 7, 8]);

  down(9); move.fn({ clientX: 20, clientY: 0 });
  h.setHidden(true);
  h.ctx.zuMascotTick();
  assert.equal(glm.dragging, false, 'page hidden cancels the drag');
  assert.deepEqual(released, [5, 6, 7, 8, 9]);
  h.setHidden(false);

  down(10);
  h.ctx.zuMascotDispose();
  assert.equal(glm.dragging, false, 'dispose cancels the drag');
  assert.deepEqual(released, [5, 6, 7, 8, 9, 10]);
  assert.equal(h.winListeners.length, 0, 'dispose strips every window listener');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'));
});

test('free placement: one window stage for all keys, clamped, avoids composer, arms tick, disposes cleanly in active free state', () => {
  const composerRect = { left: 100, top: 300, right: 450, bottom: 390, width: 350, height: 90 };
  const h = createHarness({
    roster: { g: 1, c: 1 },
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: { 'local-demo': { nx: 5, ny: -3 } } },
    winW: 500, winH: 400,
    mascotEnabled: 1,
  });
  h.surface.getBoundingClientRect = () => composerRect;
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const frec = h.ctx.zuMascotFreeRec;
  assert.ok(frec, 'free stage exists');
  assert.ok(frec.className ? frec.className.includes('zu-mascot-free') : frec.stage.className.includes('zu-mascot-free'));
  assert.equal(frec.stage.getAttribute('data-zusage-free'), '1');
  assert.equal(frec.actors.length, 3, 'one actor per enabled key (2 native + 1 custom)');
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'), 'composer stage stays empty in free mode');
  assert.equal(h.ctx.zuMascotStages.size, 0, 'stages map empty in free mode');
  // J-R1-RENDER-06：free 模式下 stages 为空时主节拍必须正常武装
  assert.ok(h.ctx.zuMascotTimer, 'free mode arms main tick timer even when stages map is empty');
  const spriteActor = frec.actors.find((a) => a.entry);
  assert.ok(spriteActor, 'sprite actor present');
  assert.equal(spriteActor.x, 500 - spriteActor.w, 'nx=5 clamps to the right edge');
  assert.ok(spriteActor.y >= 48, 'ny=-3 clamps below the 48px title bar');
  for (const a of frec.actors) {
    assert.ok(a.y >= 48, 'every actor sits below the title-bar drag region');
    // J-R1-RENDER-16：初始布局不得与活动输入卡矩形重叠
    const boxH = a.boxH || 56;
    const overlaps = a.y + boxH > composerRect.top && a.y < composerRect.bottom &&
      a.x + a.w > composerRect.left && a.x < composerRect.right;
    assert.equal(overlaps, false, 'initial free placement avoids the active composer rect');
  }

  h.ctx.zuMascotNotify(h.composer);
  assert.equal(h.ctx.zuMascotFreeRec.actors.length, 3, 'repeated notify does not duplicate actors');

  // 拖拽结束：至多一次 setConfig，位置写回 freePositions（sprite 是第三个 actor，取它自己的窗口级句柄）
  const moves = h.winListeners.filter((e) => e.type === 'pointermove');
  const ups = h.winListeners.filter((e) => e.type === 'pointerup');
  const move = moves[2];
  const up = ups[2];
  assert.ok(move && up, 'sprite actor has its own window drag handlers');
  spriteActor.el._listeners.find((e) => e.type === 'pointerdown').fn({ button: 0, pointerId: 3, clientX: 100, clientY: 100, preventDefault() {} });
  move.fn({ clientX: 160, clientY: 120 });
  up.fn({ clientX: 160, clientY: 120 });
  assert.equal(spriteActor.dragging, false);
  assert.equal(h.setConfigCalls.length, 1, 'exactly one config write per drag');
  const patch = h.setConfigCalls[0];
  assert.equal(patch.freePositions['local-demo'].nx >= 0 && patch.freePositions['local-demo'].nx <= 1, true);
  assert.ok(h.clientConfig.freePositions['local-demo'], 'merged into the live config snapshot');

  // J-R1-RENDER-03：free 激活态直接 dispose，必须走 zuMascotFreeRemove 释放全部 window 监听与 sprite adapter
  const adBeforeDispose = spriteOf(spriteActor);
  assert.equal(adBeforeDispose.disposed, false);
  h.ctx.zuMascotDispose();
  assert.equal(h.ctx.zuMascotFreeRec, null, 'free stage cleared on direct dispose');
  assert.equal(adBeforeDispose.disposed, true, 'sprite adapter disposed on direct free-mode dispose');
  assert.equal(h.winListeners.length, 0, 'zero window listeners leaked after direct free-mode dispose');

  // 重新开启并切回 composer：恢复输入卡舞台并回收窗口级舞台
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  h.clientConfig.placement = 'composer';
  h.ctx.zuMascotNotify(h.composer);
  const stage = h.surface.querySelector('.zu-mascot-stage');
  assert.ok(stage, 'composer stage restored');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 3);
  h.ctx.zuMascotTick();
  assert.equal(h.ctx.zuMascotFreeRec, null, 'free stage removed');
  assert.ok(!h.body.children.find((ch) => ch.className && String(ch.className).includes('zu-mascot-free')));
  h.ctx.zuMascotDispose();
});

test('config push recomputes master, mounts sprite actors and rebuilds adapters on scale change', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: [] },
    mascotEnabled: 0,
  });
  h.ctx.zuMascotBoot();
  assert.equal(h.probeCalls.length, 1, 'capability gate passed, probed once');
  assert.equal(h.subs.length, 1, 'exactly one config subscription');
  h.ctx.zuMascotNotify(h.composer);
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'), 'master off mounts nothing');

  h.clientConfig.enabledCustomIds = ['local-demo'];
  h.subs[0]({ kind: 'config' });
  assert.equal(h.ctx.state.mascotEnabled, 1, 'master recomputed from the push');
  assert.ok(h.persistCalls.length >= 1, 'master flip persists');
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const ad1 = spriteOf(rec.actors[0]);
  assert.ok(ad1 && ad1.slot.state === 'ready');
  assert.equal(h.ctx.window.__zusageDiag.pet.actorCount, 1, 'diag actorCount maintained');

  h.clientConfig.scalePercent = 150;
  h.subs[0]({ kind: 'config' });
  const ad2 = spriteOf(rec.actors[0]);
  assert.notEqual(ad2, ad1, 'scale change rebuilds the adapter');
  assert.equal(ad1.disposed, true, 'old adapter disposed (decode refs released)');
  assert.equal(ad2.scalePercent, 150);
  assert.equal(h.ctx.window.__zusageDiag.pet.actorCount, 1);

  h.clientConfig.enabledCustomIds = [];
  h.subs[0]({ kind: 'config' });
  assert.equal(h.ctx.state.mascotEnabled, 0, 'disabling the last pet turns master off');
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'));
  assert.equal(h.subs.length, 1, 'subscription survives the off transition (wake-on-push)');
  assert.equal(h.probeCalls.length, 1, 'no re-probe');
  h.subs[0]({ kind: 'config', });
  h.clientConfig.enabledCustomIds = ['local-demo'];
  h.subs[0]({ kind: 'config' });
  assert.equal(h.ctx.state.mascotEnabled, 1, 're-enable push wakes the mascot back up');
  h.ctx.zuMascotDispose();
});

test('no capability flag: zero probes, zero subscriptions, zero extra window listeners', () => {
  const h = createHarness({ roster: { g: 1 }, pluginState: false, noClient: false });
  const before = h.winListeners.length;
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  assert.equal(h.probeCalls.length, 0, 'capability gate keeps the client cold');
  assert.equal(h.subs.length, 0);
  assert.equal(h.winListeners.filter((e) => e.type === 'blur').length, 0, 'no pet UI listeners without sprite actors');
  assert.equal(h.winListeners.length - before, 4, 'only the pre-existing per-actor pair plus storage/focus');
  h.ctx.zuMascotDispose();
  assert.equal(h.winListeners.length, 0);
});

test('reduced motion gates hover, gaze and drag direction but keeps dragging usable', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] },
    mascotEnabled: 1, reduced: true,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const ad = spriteOf(rec.actors[0]);
  assert.equal(ad.animator.reduced, true, 'adapter created with the reduced flag');

  ad.hover(true, 1000);
  assert.equal(ad.animator.tick(1500).row, 0, 'no hover waving under reduced motion');
  ad.setPointer(120, 0, 1600);
  assert.equal(ad.animator.gaze, null, 'no gaze under reduced motion');
  ad.dragStart(2000);
  ad.dragMove(30, 0, 2100);
  assert.equal(ad.animator.name, 'idle', 'no drag direction animation under reduced motion');
  ad.setReduced(false, 2500);
  ad.dragMove(30, 0, 2600);
  assert.equal(ad.animator.name, 'running-right', 'drag direction animation returns once reduced is off');
  ad.dragEnd(2700, { cancel: false });
  h.ctx.zuMascotDispose();
});

test('sprite load failure removes the actor and keeps the stage sane', () => {
  const h = createHarness({
    roster: { g: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] },
    mascotEnabled: 1, loadFails: true,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.equal(rec.actors.length, 1, 'failed sprite actor removed');
  assert.equal(rec.actors[0].entry, null, 'only the native actor remains');
  assert.equal(rec.actors[0].kind, 'glm');
  h.ctx.zuMascotDispose();
});

// ---------- 主 Agent 集成用例（跨分片契约：真实回执形状、宿主原始相位） ----------
test('integration: raw host phase reaches sprite actors (pendingApproval / completedInterrupted) without re-running native transitions', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const ad = spriteOf(rec.actors[0]);
  assert.ok(ad, 'sprite adapter attached');
  const meta = (rawPhase) => ({ sid: 's1', turnId: 't1', rawPhase });
  assert.equal(h.ctx.zuMascotApplyPhase(rec, 'building', meta('')), true);
  assert.equal(ad.animator.phase, 'building');
  const since = rec.taskPoseSince;
  assert.equal(h.ctx.zuMascotApplyPhase(rec, 'building', meta('pendingApproval')), true, 'approval wait redraws');
  assert.equal(ad.animator.phase, 'pendingApproval');
  assert.deepEqual([rec.taskPose, rec.taskPoseSince], ['building', since], 'native pose bookkeeping untouched by a sprite-only change');
  assert.equal(h.ctx.zuMascotApplyPhase(rec, 'building', meta('pendingApproval')), false, 'same raw phase → no redraw');
  assert.equal(h.ctx.zuMascotApplyPhase(rec, 'building', meta('')), true, 'approval resolved → back to the mapped pose');
  assert.equal(ad.animator.phase, 'building');
  h.ctx.zuMascotApplyPhase(rec, '', Object.assign(meta('completedInterrupted'), { turnId: 't2' }));
  assert.equal(ad.animator.phase, 'completedInterrupted');
  assert.equal(h.ctx.zuMascotApplyPhase(rec, 'success', Object.assign(meta(''), { turnId: 't2' })), true);
  assert.notEqual(ad.animator.name, 'review', 'success after an interrupt of the same turn does not celebrate');
  // J-R1-RENDER-05：用真实 turn-stats.js createTracker 构造快照（非手写 stub），验证 pendingApproval 透出
  const tr = turnStats.createTracker({ now: () => 2000 });
  tr.ingest({
    sessionId: 's1', logEpoch: 'e1', seq: 1,
    rows: { window: [
      { rowId: 1, turnId: 't1', kind: 'turnHeader', state: 'running', startedAt: 1000 },
      { rowId: 2, turnId: 't1', kind: 'toolCall', toolName: 'Bash', status: 'pendingApproval', startedAt: 1100, inputText: '{}' },
    ] },
  });
  const realSnap = tr.get('t1');
  assert.equal(realSnap.runningTool.status, 'pendingApproval', 'turn-stats exposes act.status on runningTool');
  assert.equal(h.ctx.zuMascotRawPhaseOf(realSnap), 'pendingApproval');
  assert.equal(h.ctx.zuMascotRawPhaseOf({ complete: true, state: 'completedInterrupted' }), 'completedInterrupted');
  assert.equal(h.ctx.zuMascotRawPhaseOf({ complete: true, state: 'completedSuccess', runningTool: { status: 'pendingApproval' } }), '');
  assert.equal(h.ctx.zuMascotRawPhaseOf(null), '');
  h.ctx.zuMascotDispose();
});

test('integration: a sprite attaching mid-turn starts from the phase the stage already sent', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  // 先让舞台进入「等待确认」，再模拟一次重挂（PopulateStage 重建 actor）
  h.ctx.zuMascotNotify(h.composer, 'building', { sid: 's1', turnId: 't1', rawPhase: 'pendingApproval' });
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.equal(rec.sentSpritePhase, 'pendingApproval');
  h.ctx.zuMascotPopulateStage(rec);
  assert.equal(spriteOf(rec.actors[0]).animator.phase, 'pendingApproval');
  h.ctx.zuMascotDispose();
});

// ---------- R1 对抗审查回归用例（J-R1-RENDER-04/10/11/12/13/14/15/19） ----------
test('R1-10a: zuMascotCapCheck(delta) rejects adding 9th pet when 8 are already visible', () => {
  const h = createHarness({ roster: { c: 1, k: 1, d: 1, w: 1, m: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  assert.deepEqual([h.ctx.zuMascotCapCheck().ok, h.ctx.zuMascotCapCheck().count], [true, 8]);
  const cap = h.ctx.zuMascotCapCheck(1);
  assert.equal(cap.ok, false);
  assert.equal(cap.count, 9);
  assert.ok(cap.msg.includes('8'));
});

test('R1-10b & R1-11b: preset click enforces cap and off-preset keeps master enabled while rest-all CAS is pending', () => {
  const src09 = readOverlayPart('09-instance-settings-and-notes.js');
  const start = src09.indexOf('var mPresetBtn = e.target.closest');
  const end = src09.indexOf('var poseBtn = e.target.closest', start);
  assert.ok(start > 0 && end > start, 'preset click block located in 09');
  const block = src09.slice(start, end);
  assert.ok(block.includes('zuMascotCapCheck'), 'preset click calls zuMascotCapCheck');
  assert.ok(block.includes('zuPetLibNotice'), 'preset click notifies on cap reject');
  assert.ok(block.includes('restSent'), 'off preset tracks whether rest-all CAS is in flight');
});

test('R1-11a: cross-window storage event keeps custom pet alive via zuMascotMasterOf', () => {
  const h = createHarness({ roster: { c: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  const onStorage = h.winListeners.find((e) => e.type === 'storage');
  assert.ok(onStorage, 'storage listener mounted');
  onStorage.fn({ key: 'zusage3.mascotRoster', newValue: JSON.stringify({ c: 0, k: 0, d: 0, w: 0, m: 0, g: 0 }) });
  assert.equal(h.ctx.state.mascotEnabled, 1, 'custom pet keeps master enabled after native roster cleared');
  assert.equal(h.ctx.zuMascotMode(), 'custom');
  h.ctx.zuMascotDispose();
});

test('R1-12: dragLastCX/CY reset on pointerdown and endDrag prevents false reverse direction on 2nd drag', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const ad = spriteOf(actor);
  const down = actor.el._listeners.find((e) => e.type === 'pointerdown').fn;
  const move = h.winListeners.find((e) => e.type === 'pointermove').fn;
  const up = h.winListeners.find((e) => e.type === 'pointerup').fn;

  down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 500, clientY: 100 });
  up({ clientX: 500, clientY: 100 });
  assert.equal(actor.dragLastCX, null, 'dragLastCX cleared on endDrag');

  // 第二次从 200 开始仅向右移动 1px：不得与上次 500 作差触发 running-left
  down({ button: 0, pointerId: 2, clientX: 200, clientY: 100, preventDefault() {} });
  assert.equal(actor.dragLastCX, 200);
  move({ clientX: 201, clientY: 100 });
  assert.notEqual(ad.animator.name, 'running-left');
  up({ clientX: 201, clientY: 100 });
  h.ctx.zuMascotDispose();
});

test('R1-13: hidden sets sprite adapters hidden & disarms look listener; blur clears hover & gaze', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const ad = spriteOf(actor);

  // blur 清除悬停与环视
  h.setNow(20000);
  ad.hover(true, 20000);
  ad.setPointer(100, 0, 20000);
  assert.ok(ad.animator.entered !== null);
  assert.ok(ad.animator.gaze !== null);
  const blur = h.winListeners.find((e) => e.type === 'blur');
  blur.fn();
  assert.equal(ad.animator.entered, null, 'blur clears hover entered');
  assert.equal(ad.animator.gaze, null, 'blur clears gaze');

  // document.hidden 时 tick 必须 setHidden(true) 并摘除 document pointermove
  ad.hover(true, 21000);
  assert.equal(h.docListeners.filter((e) => e.type === 'pointermove').length, 1);
  h.setHidden(true);
  h.ctx.zuMascotTick();
  assert.equal(ad.animator.hidden, true, 'hidden tick marks adapter hidden');
  assert.equal(ad.animator.entered, null, 'hidden tick clears hover entered');
  assert.equal(h.docListeners.filter((e) => e.type === 'pointermove').length, 0, 'hidden tick disarms document pointermove');
  h.ctx.zuMascotDispose();
});

test('R1-14: late sprite attach on completed turn does not retroactively celebrate and remembers turnKey', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1' });
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's1', turnId: 't1' });
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.equal(rec.sentSpritePhase, 'success');
  // 模拟缩放/延迟加载重建舞台
  h.ctx.zuMascotPopulateStage(rec);
  const ad2 = spriteOf(rec.actors[0]);
  assert.notEqual(ad2.animator.name, 'review', 're-attached adapter does not retroactively celebrate');
  assert.equal(ad2.animator.turnSeen('s1:t1'), true, 're-attached adapter remembers completed turnKey');
  h.ctx.zuMascotDispose();
});

test('R1-15: free placement isolates prior phase per sid so another pane cannot trigger cross-session celebration', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free' },
    mascotEnabled: 1,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 'S1', turnId: 'T1' });
  const ad = spriteOf(h.ctx.zuMascotFreeRec.actors[0]);
  assert.equal(ad.animator.phase, 'thinking');
  // 分栏 B（S2:T2）直接回报历史 success，未亲历 S2 活动态，不得借 S1 的 thinking 庆祝
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 'S2', turnId: 'T2' });
  assert.notEqual(ad.animator.name, 'review', 'cross-session history success must not celebrate');
  // S1 自己完成才庆祝
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 'S1', turnId: 'T1' });
  assert.equal(ad.animator.name, 'review', 'same-session thinking->success still celebrates');
  h.ctx.zuMascotDispose();
});

test('R1-04 & R1-19: hot-reload hands off window.__zusagePetLib by MY_GEN and mobileMode skips mount/probe', () => {
  const src03 = readOverlayPart('03-deterministic-turns-and-verbs.js');
  const src12 = readOverlayPart('12-instance-mount-and-boot.js');
  assert.ok(src03.includes('zuPetClient.dispose()'), '03 disposeOverlay disposes zuPetClient');
  assert.ok(src03.includes('window.__zusagePetLib._zuGen === MY_GEN'), '03 disposeOverlay only deletes own-gen __zusagePetLib');
  const idx = src12.lastIndexOf('window.__zusagePetLib =');
  assert.ok(idx > 0, '12 mounts window.__zusagePetLib');
  const m12 = src12.slice(idx - 450, idx + 200);
  assert.ok(m12.includes('mobileMode'), '12 guards pet client mount & probe against mobileMode');
  assert.ok(m12.includes('_zuGen = MY_GEN'), '12 stamps MY_GEN on window.__zusagePetLib for hot-reload handoff');
});
