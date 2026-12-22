'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const turnStats = require('../turn-stats.js');

// G 的接线测试：05-pet-sprite.js + 05-pixel-mascot.js 载入同一沙箱，zuPetClient 用注入替身
//（specs/pet-library.md §9/§11；zuMascotMasterOf/CapCheck/ActiveList/Notify meta/EndDrag/自由停放）。
const SPRITE = readOverlayPart('05-pet-sprite.js');
// Pet 3.0：物理纯函数层在生产 overlay.js 里按字典序拼在 sprite/mascot 之间，沙箱按同序载入。
const PHYS = readOverlayPart('05-pet-physics-core.js');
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
      if (sel === '[data-testid="agent-input-box"]' && this.getAttribute('data-testid') === 'agent-input-box') return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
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
    if (p === '[data-zusage-mascot-lift]' && el.getAttribute('data-zusage-mascot-lift') !== null) return true;   // 升层舞台（挂 body）按属性找
    if (p === '.zu-mascot-free' && el.className.split(/\s+/).includes('zu-mascot-free')) return true;
    if (p === '.zu-mascot-actor' && el.className.split(/\s+/).includes('zu-mascot-actor')) return true;
    if (p === '.zu-mascot-canvas' && el.className.split(/\s+/).includes('zu-mascot-canvas')) return true;
    if (p === 'style.zu-mascot-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-mascot-style')) return true;
    if (p === '[role="listbox"]' && el.getAttribute('role') === 'listbox') return true;
    if (p === '[data-testid="slash-command-menu"]' && el.getAttribute('data-testid') === 'slash-command-menu') return true;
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

  let focused = opts.focused !== undefined ? !!opts.focused : true;
  let activeEl = null;
  const doc = {
    head, body, documentElement: docEl,
    get activeElement() { return activeEl; },
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) docListeners.splice(i, 1);
    },
    hasFocus: () => focused,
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
  vm.runInContext(PHYS, ctx);
  vm.runInContext(MASCOT, ctx);
  return {
    ctx, head, body, surface, composer, docListeners, winListeners,
    probeCalls, setConfigCalls, loadCalls, persistCalls, subs, client, clientConfig,
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
    setFocused(v) { focused = !!v; },
    setActiveElement(el) { activeEl = el; },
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

test('cap: native m counts 3, boundary 15/16/17 and bilingual msg (v557 cap 16)', () => {
  const second = Object.assign({}, DEMO_PKG, { key: 'petdex-two', id: 'two' });
  const extras2 = [];
  for (let i = 0; i < 8; i++) extras2.push(Object.assign({}, DEMO_PKG, { key: 'local-x' + i, id: 'x' + i }));
  const h = createHarness({ roster: { c: 1, k: 1, d: 1, w: 1, m: 1 }, packages: [DEMO_PKG, second].concat(extras2), config: { enabledCustomIds: [] } });
  let cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count, cap.max], [true, 7, 16]);
  // 补足到 15 只原生当量（m 一个键计 3）：再加 8 个仅计数的花名册键不现实，用两批第三方把计数推到边界
  const extras = [];
  for (let i = 0; i < 8; i++) extras.push(Object.assign({}, DEMO_PKG, { key: 'local-x' + i, id: 'x' + i }));
  h.clientConfig.enabledCustomIds = ['local-demo'].concat(extras.map((p) => p.key));   // 7 原生当量 + 9 第三方 = 16
  cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count], [true, 16]);
  h.clientConfig.enabledCustomIds = ['local-demo', 'petdex-two'].concat(extras.map((p) => p.key));   // 17 → 拒
  cap = h.ctx.zuMascotCapCheck();
  assert.deepEqual([cap.ok, cap.count, cap.max], [false, 17, 16]);
  assert.ok(cap.msg && cap.msg.indexOf('16') >= 0, 'over-cap message mentions the limit');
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
  // window 指针对在按下进入拖拽后才挂（空闲 actor 零 window 监听）：调用时再取
  const up = { fn: (ev) => h.winListeners.find((e) => e.type === 'pointerup').fn(ev) };
  const move = { fn: (ev) => h.winListeners.find((e) => e.type === 'pointermove').fn(ev) };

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
  assert.ok(!h.body.querySelector('[data-zusage-mascot-lift]'), 'composer stage stays empty in free mode');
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
  // window 指针对在按下进入拖拽后才挂（空闲 actor 零 window 监听）：调用时取当前在册的那一对
  const move = { fn: (ev) => h.winListeners.find((e) => e.type === 'pointermove').fn(ev) };
  const up = { fn: (ev) => h.winListeners.find((e) => e.type === 'pointerup').fn(ev) };
  const dragPair = () => h.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup').length;
  assert.equal(dragPair(), 0, 'idle sprite actor carries no window drag pair');
  spriteActor.el._listeners.find((e) => e.type === 'pointerdown').fn({ button: 0, pointerId: 3, clientX: 100, clientY: 100, preventDefault() {} });
  assert.equal(dragPair(), 2, 'sprite actor binds its own window drag pair on drag start');
  move.fn({ clientX: 160, clientY: 120 });
  up.fn({ clientX: 160, clientY: 120 });
  assert.equal(spriteActor.dragging, false);
  assert.equal(dragPair(), 0, 'drag end unbinds the pair');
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
  const stage = h.body.querySelector('[data-zusage-mascot-lift]');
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
  assert.ok(!h.body.querySelector('[data-zusage-mascot-lift]'), 'master off mounts nothing');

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
  assert.ok(!h.body.querySelector('[data-zusage-mascot-lift]'));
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
  assert.equal(h.winListeners.length - before, 2, 'only storage/focus: idle actors carry no window drag pair');
  h.ctx.zuMascotDispose();
  assert.equal(h.winListeners.length, 0);
});

test('v733/v746: 宠物系统忽略系统减少动态——adapter 全量动效照常，runtime setReduced 仍可手动降档', () => {
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] },
    mascotEnabled: 1, reduced: true,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const ad = spriteOf(rec.actors[0]);
  /* v733/v746：系统减少动态被宠物系统忽略——adapter 不再收 reduced 标志（素材动画是伙伴表现力）；
   * runtime 层保留 setReduced 手动降档接口（非系统偏好驱动）。 */
  assert.equal(ad.animator.reduced, false, 'adapter not gated by OS reduced motion');

  ad.hover(true, 1000);
  assert.ok(ad.animator.tick(1500).row >= 0, 'hover waving works under OS reduced motion');
  ad.setPointer(120, 0, 1600);
  ad.dragStart(2000);
  ad.dragMove(30, 0, 2100);
  assert.equal(ad.animator.name, 'running-right', 'drag direction animation works under OS reduced motion');
  ad.setReduced(true, 2500);   // runtime 手动降档接口仍在（非系统偏好通道）
  ad.dragMove(30, 0, 2600);
  assert.equal(ad.animator.name, 'idle', 'manual setReduced still downgrades the adapter');
  ad.setReduced(false, 2700);
  ad.dragMove(30, 0, 2800);
  assert.equal(ad.animator.name, 'running-right', 'manual setReduced restore works');
  ad.dragEnd(2900, { cancel: false });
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
test('R1-10a: zuMascotCapCheck(delta) rejects adding 17th pet when 16 are already visible (v557 cap 16)', () => {
  const extras = [];
  for (let i = 0; i < 8; i++) extras.push(Object.assign({}, DEMO_PKG, { key: 'local-x' + i, id: 'x' + i }));
  const h = createHarness({ roster: { c: 1, k: 1, d: 1, w: 1, m: 1 }, packages: [DEMO_PKG].concat(extras), config: { enabledCustomIds: ['local-demo'].concat(extras.map((p) => p.key)) } });
  assert.deepEqual([h.ctx.zuMascotCapCheck().ok, h.ctx.zuMascotCapCheck().count], [true, 16]);
  const cap = h.ctx.zuMascotCapCheck(1);
  assert.equal(cap.ok, false);
  assert.equal(cap.count, 17);
  assert.ok(cap.msg.includes('16'));
});

test('Pet 3.0 integration: zuMascotActorPetKey is the single identity mapper (interfaces §1) — natives single letter, minis m0/m1/m2, sprite = package key', () => {
  const h = createHarness({ roster: { c: 1, k: 1 } });
  // 主进程（petBhvPetKeyValid）与渲染端（zuPetBhvPetKeyValid）同款校验正则
  const KEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
  const key = (kind) => h.ctx.zuMascotActorPetKey({ kind });
  assert.deepEqual(
    ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard'].map(key),
    ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2']);
  const all = ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard', 'minicrab'].map(key);
  assert.ok(all.every((k) => KEY_RE.test(k)), 'every native key passes the shared validation regex (species names like native:glm do not)');
  assert.equal(new Set(all).size, all.length, 'keys are unique per species (迷你三只各计 1)');
  const entry = { kind: 'sprite', key: 'local-demo', pkg: DEMO_PKG, format: 2 };
  assert.equal(h.ctx.zuMascotActorPetKey({ kind: 'sprite', entry }), 'local-demo', 'third-party pets use the package key as is');
  assert.equal(h.ctx.zuMascotActorPetKey(null), '');
  assert.equal(h.ctx.zuMascotActorPetKey({ kind: 'constructor' }), '', 'unknown species → empty (own-key lookup only)');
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
  // window 指针对在按下进入拖拽后才挂：调用时再取
  const move = (ev) => h.winListeners.find((e) => e.type === 'pointermove').fn(ev);
  const up = (ev) => h.winListeners.find((e) => e.type === 'pointerup').fn(ev);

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

// ---------- R2 对抗审查回归用例（J-R2-RENDER-01/02/03/04/05/08 + DOC-02） ----------
test('R2-01 (R1-16): switching composer -> free carries host, avoids composer rect and polite menu, and updates reused rec host', () => {
  const composerRect = { left: 100, top: 520, right: 700, bottom: 680, width: 600, height: 160 };
  const h = createHarness({
    roster: { g: 1 },
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'composer', freePositions: {} },
    winW: 800, winH: 700,
    mascotEnabled: 1,
  });
  h.surface.getBoundingClientRect = () => composerRect;
  const slashMenu = makeEl('DIV', { attrs: { 'data-testid': 'slash-command-menu' } });
  h.surface.appendChild(slashMenu);
  h.ctx.zuMascotBoot();
  // 在默认 composer 模式下先经历 Notify，再切到 free
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 'S1', turnId: 'T1' });
  h.clientConfig.placement = 'free';
  h.subs[0]({ kind: 'config' });

  const frec = h.ctx.zuMascotFreeRec;
  assert.ok(frec, 'free stage mounted on placement push');
  assert.equal(frec.host, h.surface, 'free stage inherits composer host immediately on switch');
  assert.equal(frec.stage.getAttribute('data-polite'), 'hide', 'polite menu avoidance applies immediately before next Notify');
  for (const a of frec.actors) {
    const boxH = a.boxH || 56;
    const overlaps = a.y + boxH > composerRect.top && a.y < composerRect.bottom &&
      a.x + a.w > composerRect.left && a.x < composerRect.right;
    assert.equal(overlaps, false, `${a.kind} avoids composer rect immediately after composer->free switch`);
  }

  // 复用已有 rec 且初始 host 为空，随后获得新 host 时必须更新 rec.host 并重跑落点避让
  slashMenu.remove();
  frec.host = null;
  h.ctx.zuMascotFreeHost = null;
  for (const a of frec.actors) h.ctx.zuMascotFreeApplyPos(frec, a);
  const surface2 = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer2 = makeEl('DIV');
  surface2.appendChild(composer2);
  surface2.getBoundingClientRect = () => composerRect;
  h.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'thinking', { sid: 'S1', turnId: 'T1' });
  assert.equal(frec.host, surface2, 'reused free rec updates host when zuMascotFreeHost changes');
  for (const a of frec.actors) {
    const boxH = a.boxH || 56;
    const overlaps = a.y + boxH > composerRect.top && a.y < composerRect.bottom &&
      a.x + a.w > composerRect.left && a.x < composerRect.right;
    assert.equal(overlaps, false, `${a.kind} re-avoids composer rect when reused rec acquires host`);
  }
  h.ctx.zuMascotDispose();
});

test('R2-02 (R1-15a): free multi-pane projects only anchor sid, isolates secondary panes, switches anchor on focus, and caps bySid at 32', () => {
  const h = createHarness({
    roster: { g: 1 },
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free' },
    mascotEnabled: 1,
  });
  const surfaceB = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composerB = makeEl('DIV');
  surfaceB.appendChild(composerB);
  h.body.appendChild(surfaceB);

  h.ctx.zuMascotBoot();
  // 主分栏 A (S1:T1) 进入 thinking
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 'S1', turnId: 'T1', rawPhase: '' });
  const frec = h.ctx.zuMascotFreeRec;
  const ad = spriteOf(frec.actors.find((a) => a.entry));
  assert.equal(ad.animator.base, 'running');
  assert.equal(frec.taskPose, 'thinking');

  // 次要分栏 B (S2:T2) 历史 success 对账：只写 bySid[S2]，不踩踏主分栏 thinking
  h.ctx.zuMascotNotify(composerB, 'success', { sid: 'S2', turnId: 'T2', rawPhase: '' });
  assert.equal(ad.animator.base, 'running', 'secondary pane historical success must not stomp primary thinking');
  assert.equal(frec.taskPose, 'thinking', 'shared stage taskPose stays on anchor session');
  assert.equal(frec.bySid.S2.taskPose, 'success', 'secondary pane updates its own bySid slot');

  // 主分栏 A (S1:T1) 完成庆祝 -> 次要分栏 B (S2:T3) 空闲对账不得掐断 review
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 'S1', turnId: 'T1', rawPhase: '' });
  assert.equal(ad.animator.name, 'review', 'anchor session completion celebrates');
  h.ctx.zuMascotNotify(composerB, '', { sid: 'S2', turnId: 'T3', rawPhase: '' });
  assert.equal(ad.animator.name, 'review', 'secondary pane idle must not abort anchor celebration');

  // 焦点切到分栏 B 后，B 成为锚定分栏并投射自身姿态
  h.ctx.zuMascotNotify(composerB, 'building', { sid: 'S2', turnId: 'T4', rawPhase: '' });
  assert.equal(ad.animator.name, 'review', 'unfocused secondary pane still does not take over');
  h.setActiveElement(composerB);
  h.ctx.zuMascotNotify(composerB, 'building', { sid: 'S2', turnId: 'T4', rawPhase: '' });
  assert.equal(frec.host, surfaceB, 'focused pane becomes anchor host');
  assert.equal(frec.taskPose, 'building', 'stage projects newly focused anchor session pose');
  assert.equal(ad.animator.base, 'running', 'sprite reflects newly focused anchor session');

  // bySid 上限 32：写入 40 个不同 sid 后最多保留 32 个且淘汰最旧，不淘汰当前锚定 sid
  for (let i = 0; i < 40; i++) {
    h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 'SID-' + i, turnId: 'T1', rawPhase: '' });
  }
  const sidKeys = Object.keys(frec.bySid);
  assert.ok(sidKeys.length <= 32, 'bySid map capped at 32 entries');
  assert.equal(frec.bySid['SID-0'], undefined, 'oldest sid evicted beyond cap 32');
  assert.ok(frec.bySid['SID-39'], 'newest sid retained');
  assert.ok(frec.bySid.S2, 'active anchor sid protected from eviction');
  h.ctx.zuMascotDispose();
});

test('R2-03 (R1-15b): same-session success(T1) -> success(T2) never celebrates in composer or free mode', () => {
  for (const placement of ['composer', 'free']) {
    const h = createHarness({
      roster: { g: 1 },
      packages: [DEMO_PKG],
      config: { enabledCustomIds: ['local-demo'], placement },
      mascotEnabled: 1,
    });
    h.ctx.zuMascotBoot();
    h.setNow(10000);
    h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 'S1', turnId: 'T1', rawPhase: '' });
    h.ctx.zuMascotNotify(h.composer, 'success', { sid: 'S1', turnId: 'T1', rawPhase: '' });
    const rec = placement === 'free' ? h.ctx.zuMascotFreeRec : [...h.ctx.zuMascotStages.values()][0];
    const nativeActor = rec.actors.find((a) => !a.entry);
    const ad = spriteOf(rec.actors.find((a) => a.entry));
    assert.equal(ad.animator.name, 'review', `${placement}: T1 celebrates`);
    assert.ok(nativeActor.happyUntil > 10000, `${placement}: native celebrates T1`);
    // 跳过 review 动画播放完
    ad.frameAt(15000);
    assert.equal(ad.animator.name, 'idle');
    // 直接收到同会话已完成轮 T2（未亲历活跃态）：原生与 sprite 均不得庆祝
    h.setNow(15100);
    h.ctx.zuMascotNotify(h.composer, 'success', { sid: 'S1', turnId: 'T2', rawPhase: '' });
    assert.notEqual(ad.animator.name, 'review', `${placement}: sprite must not celebrate success(T1)->success(T2)`);
    assert.equal(nativeActor.happyUntil, 0, `${placement}: native must not celebrate success(T1)->success(T2)`);
    h.ctx.zuMascotDispose();
  }
});

test('R2-04 (R1-13): blurred window blocks sprite hover waving and gaze re-entry, and recovers after focus', () => {
  const h = createHarness({
    roster: {},
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'composer' },
    mascotEnabled: 1,
  });
  h.ctx.zuMascotBoot();
  h.setNow(20000);
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const ad = spriteOf(actor);
  actor.el.getBoundingClientRect = () => ({ left: 200, top: 200, width: 72, height: 68, right: 272, bottom: 268 });
  const onEnter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const onBlur = h.winListeners.find((e) => e.type === 'blur').fn;
  const onFocus = h.winListeners.find((e) => e.type === 'focus').fn;

  // 失焦后鼠标移入/划过：不得重获环视，不得 300ms 后挥手
  h.setFocused(false);
  onBlur();
  const moveEntry = h.docListeners.find((e) => e.type === 'pointermove');
  if (moveEntry) moveEntry.fn({ clientX: 300, clientY: 234 });
  assert.equal(ad.animator.gaze, null, 'gaze stays null while window is blurred');
  onEnter();
  assert.equal(ad.animator.entered, null, 'hover dwell refused while window is blurred');
  h.setNow(20400);
  ad.frameAt(20400);
  assert.notEqual(ad.animator.name, 'waving', 'no waving triggered while window is blurred');

  // 恢复焦点后悬停与环视均恢复正常
  h.setFocused(true);
  onFocus();
  h.setNow(21000);
  const moveAfterFocus = h.docListeners.find((e) => e.type === 'pointermove');
  assert.ok(moveAfterFocus, 'look listener armed after focus');
  moveAfterFocus.fn({ clientX: 300, clientY: 234 });
  assert.ok(ad.animator.gaze !== null, 'gaze works again after focus');
  onEnter();
  assert.equal(ad.animator.entered, 21000, 'hover dwell accepted after focus');
  h.setNow(21350);
  ad.frameAt(21350);
  assert.equal(ad.animator.name, 'waving', 'waving works again after focus');
  h.ctx.zuMascotDispose();
});

test('R2-05: zuMascotActiveList hard-caps visible actors at 16 (v557, was 8) by truncating overflow custom pets while keeping native lineup', () => {
  const many = [];
  for (let i = 0; i < 10; i++) many.push(Object.assign({}, DEMO_PKG, { key: 'local-' + i, id: 'p' + i }));
  const keys = many.map((p) => p.key);
  // 原生 8 只（five_crabs）+ 第三方 10 只（跨窗合流超限）→ 截断多出的第三方，保留全部 8 只原生 = 16
  const h1 = createHarness({
    roster: { g: 1, c: 1, k: 1, d: 1, w: 1, m: 1 },
    packages: many,
    config: { enabledCustomIds: keys },
    mascotEnabled: 1,
  });
  const list1 = h1.ctx.zuMascotActiveList();
  assert.equal(list1.length, 16, 'total visible capped at 16');
  assert.deepEqual([...list1].slice(0, 8), ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard'], 'native lineup preserved intact');
  assert.equal(list1[15].kind, 'sprite');
  assert.equal(list1[15].key, 'local-7', 'overflow tail custom pets truncated');

  // 原生 7 只 + 第三方 10 只 → 保留 7 原生 + 前 9 只第三方 = 16
  const h2 = createHarness({
    roster: { g: 0, c: 1, k: 1, d: 1, w: 1, m: 1 },
    packages: many,
    config: { enabledCustomIds: keys },
    mascotEnabled: 1,
  });
  const list2 = h2.ctx.zuMascotActiveList();
  assert.equal(list2.length, 16, '7 native + 10 custom capped at 16');
  assert.equal(list2[15].kind, 'sprite');
  assert.equal(list2[15].key, 'local-8', 'overflow tail custom pet truncated');
});

test('R2-07: sprite idle patrol (v557) walks the composer stage and yields to session phases', () => {
  const h = createHarness({ roster: { g: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] }, mascotEnabled: 1 });
  h.ctx.zuMascotBoot();
  h.setNow(1000);
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  assert.ok(actor && actor.adapter, 'sprite actor mounted on the composer stage');
  assert.equal(actor.adapter.animator.name, 'idle', 'idle by default before patrol');
  actor.patrol.nextAt = 500;
  h.setNow(2000);
  h.ctx.zuMascotRenderStage(rec);
  assert.ok(actor.patrol.until > 0, 'patrol starts when the schedule is due');
  assert.ok(['running-right', 'running-left'].includes(actor.adapter.animator.name), 'walk anim entered');
  const x1 = actor.x;
  h.setNow(2200);
  h.ctx.zuMascotRenderStage(rec);
  assert.ok(actor.x !== x1 || actor.patrol.until === 0, 'position advances (or walk already finished)');
  // 会话相位让位：thinking → base running，巡逻计时清零、不再强制回 idle
  h.setNow(2400);
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1' });
  assert.equal(actor.adapter.animator.base, 'running');
  assert.equal(actor.patrol.until, 0, 'patrol yields to the session phase');
  // 自由停放/预览不巡逻
  actor.patrol.nextAt = 1;
  h.setNow(3000);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.patrol.until, 0, 'session active keeps patrol off');
});

test('R2-06: 全状态实时预览在原生阵容之后追加已启用的第三方宠物（v557），姿态按钮按会话状态映射', () => {
  const pkgs = [];
  for (let i = 0; i < 3; i++) pkgs.push(Object.assign({}, DEMO_PKG, { key: 'local-' + i, id: 'p' + i }));
  const h = createHarness({
    roster: { g: 1, c: 1 },
    packages: pkgs,
    config: { enabledCustomIds: ['local-0', 'local-1'] },   // local-2 在库未启用
    mascotEnabled: 1,
  });
  const stage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(stage);
  h.ctx.zuMascotMountPreview(stage, 'idle');
  const rec = h.ctx.zuMascotPreviewRec;
  assert.ok(rec, 'preview stage is mounted');
  const sprites = rec.actors.filter((a) => a.entry);
  assert.equal(sprites.length, 2, 'enabled custom pets join the preview, disabled ones do not');
  assert.ok(sprites.every((a) => a.adapter), 'sprite adapters attached via the stubbed loadAsset');
  h.setNow(5000);
  sprites[0].adapter.frameAt(5000);
  assert.equal(sprites[0].adapter.animator.name, 'idle', 'preview sprites idle by default');
  // v557 巡逻对预览舞台排除（specs/pixel-mascot.md「预览舞台」）：时钟推过 nextAt 也不得起走
  h.setNow(20000);
  h.ctx.zuMascotRenderPreview();
  sprites[0].adapter.frameAt(20000);
  assert.equal(sprites[0].adapter.animator.name, 'idle', 'preview never patrols (isPreview excluded)');
  assert.ok(!sprites[0].patrol || sprites[0].patrol.until === 0, 'no patrol scheduled in preview');

  // 姿态按钮切到 thinking：sprite 走会话状态映射（thinking → running）
  h.ctx.zuMascotMountPreview(stage, 'thinking');
  sprites[0].adapter.frameAt(5000);
  assert.equal(sprites[0].adapter.animator.name, 'running', 'pose buttons drive the sprite phase mapping');
  assert.equal(sprites[0].lastPreviewPhase, 'thinking');

  // 启用集变化（停用 local-1）→ 预览按签名重建，sprite 只剩 1 只
  h.ctx.zuMascotPreviewRec.modeKey = '';
  h.clientConfig.enabledCustomIds = ['local-0'];
  h.ctx.zuMascotMountPreview(stage, 'idle');
  const sprites2 = h.ctx.zuMascotPreviewRec.actors.filter((a) => a.entry);
  assert.equal(sprites2.length, 1, 'preview repopulates when the enabled set changes');
});

test('R2-08: cancelled free-mode drag (blur / pointercancel / hidden / dispose) does not call setConfig while normal drop saves once', () => {
  const h = createHarness({
    roster: {},
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: {} },
    mascotEnabled: 1,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const actor = h.ctx.zuMascotFreeRec.actors[0];
  const down = actor.el._listeners.find((e) => e.type === 'pointerdown').fn;
  const cancel = actor.el._listeners.find((e) => e.type === 'pointercancel').fn;
  // window 指针对在按下进入拖拽后才挂：调用时再取
  const move = (ev) => h.winListeners.find((e) => e.type === 'pointermove').fn(ev);
  const up = (ev) => h.winListeners.find((e) => e.type === 'pointerup').fn(ev);
  const blur = h.winListeners.find((e) => e.type === 'blur').fn;

  // blur 取消不落盘
  down({ button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 200, clientY: 150 });
  blur();
  assert.equal(h.setConfigCalls.length, 0, 'blur cancel must not write freePositions');

  // pointercancel 取消不落盘
  down({ button: 0, pointerId: 2, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 220, clientY: 160 });
  cancel();
  assert.equal(h.setConfigCalls.length, 0, 'pointercancel must not write freePositions');

  // hidden 取消不落盘
  down({ button: 0, pointerId: 3, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 240, clientY: 170 });
  h.setHidden(true);
  h.ctx.zuMascotTick();
  h.setHidden(false);
  assert.equal(h.setConfigCalls.length, 0, 'hidden cancel must not write freePositions');

  // 正常 pointerup 落盘一次
  down({ button: 0, pointerId: 4, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 260, clientY: 180 });
  up({ clientX: 260, clientY: 180 });
  assert.equal(h.setConfigCalls.length, 1, 'normal drop saves freePositions once');

  // dispose 中途取消不落盘
  down({ button: 0, pointerId: 5, clientX: 100, clientY: 100, preventDefault() {} });
  move({ clientX: 280, clientY: 190 });
  h.ctx.zuMascotDispose();
  assert.equal(h.setConfigCalls.length, 1, 'dispose mid-drag must not emit spurious setConfig');
});

test('DOC-02: zuMascotFreeReset re-lays out native and custom actors on next tick and cross-window freePositions clear triggers re-layout', () => {
  const h = createHarness({
    roster: { g: 1 },
    packages: [DEMO_PKG],
    config: { enabledCustomIds: ['local-demo'], placement: 'free', freePositions: { 'local-demo': { nx: 0.1, ny: 0.2 } } },
    winW: 800, winH: 700,
    mascotEnabled: 1,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const frec = h.ctx.zuMascotFreeRec;
  const nativeA = frec.actors[0];
  const customA = frec.actors[1];
  const defaultNativeFx = nativeA.fx;
  const defaultNativeFy = nativeA.fy;

  // 移动原生宠物偏离默认位，第三方宠物起初位于 saved (0.1, 0.2)
  nativeA.fx = 0.9; nativeA.fy = 0.1; h.ctx.zuMascotFreeApplyPos(frec, nativeA);
  assert.equal(customA.fx, 0.1);
  assert.equal(nativeA.fx, 0.9);

  // 调用全局 zuMascotFreeReset：清掉磁盘 freePositions 后下一拍原生与第三方均回到默认槽位
  assert.equal(typeof h.ctx.zuMascotFreeReset, 'function', 'zuMascotFreeReset exposed in mascot scope');
  h.clientConfig.freePositions = {};
  h.ctx.zuMascotFreeReset();
  h.ctx.zuMascotTick();
  assert.equal(nativeA.fx, defaultNativeFx, 'native actor returns to default slot x');
  assert.equal(nativeA.fy, defaultNativeFy, 'native actor returns to default slot y');
  assert.equal(customA.fx, 0.75, 'custom actor returns to default slot x (idx 1 of 2 -> 0.75)');
  assert.equal(customA.fy, 0.85, 'custom actor returns to default slot y (0.85)');

  // 跨窗重置：先经配置推送写入非空 freePositions，拖动后由另一窗口推送空 freePositions -> 自动重铺
  h.clientConfig.freePositions = { 'local-demo': { nx: 0.15, ny: 0.25 } };
  h.subs[0]({ kind: 'config' });
  customA.fx = 0.15; customA.fy = 0.25; h.ctx.zuMascotFreeApplyPos(frec, customA);
  nativeA.fx = 0.05; nativeA.fy = 0.15; h.ctx.zuMascotFreeApplyPos(frec, nativeA);
  h.clientConfig.freePositions = {};
  h.subs[0]({ kind: 'config' });
  assert.equal(nativeA.fx, defaultNativeFx, 'cross-window freePositions clear re-lays out native actor');
  assert.equal(customA.fx, 0.75, 'cross-window freePositions clear re-lays out custom actor');
  assert.equal(customA.fy, 0.85);
  h.ctx.zuMascotDispose();
});
