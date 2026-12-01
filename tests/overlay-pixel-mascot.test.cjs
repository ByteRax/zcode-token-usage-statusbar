'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const PART = '05-pixel-mascot.js';
const SRC = readOverlayPart(PART);

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const drawCalls = [];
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
        clearRect: () => {},
        fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h, fill: el._lastFill }),
      };
    },
    _drawCalls: drawCalls,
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
    if (p === '.zu-mascot-actor' && el.className.split(/\s+/).includes('zu-mascot-actor')) return true;
    if (p === '.zu-mascot-crab' && el.className.split(/\s+/).includes('zu-mascot-crab')) return true;
    if (p === '.zu-mascot-canvas' && el.className.split(/\s+/).includes('zu-mascot-canvas')) return true;
    if (p === 'style.zu-mascot-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-mascot-style')) return true;
    if (p === '[role="listbox"]' && el.getAttribute('role') === 'listbox') return true;
  }
  return false;
}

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

  const listeners = [];
  const winListeners = [];
  const doc = {
    head,
    body,
    documentElement: docEl,
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };
  const win = {
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  const ctx = {
    MY_GEN: 'gen-mascot-1',
    mobileMode: !!opts.mobileMode,
    state: {
      mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled,
      mascotMode: opts.mascotMode || 'quad_crabs',
      mascotRoster: opts.mascotRoster,
      lang: opts.lang || 'zh',
    },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    document: doc,
    window: win,
    Map,
    Date,
    Math,
    String,
    Object,
    Array,
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, head, surface, composer, listeners, winListeners };
}

test('top-level evaluation has zero side effects', () => {
  const ctx = { MY_GEN: '1', stale: () => false, zuDocHidden: () => false };
  vm.createContext(ctx);
  assert.doesNotThrow(() => vm.runInContext(SRC, ctx));
  assert.equal(typeof ctx.zuMascotBoot, 'function');
  assert.equal(typeof ctx.zuMascotDispose, 'function');
  assert.equal(typeof ctx.zuMascotNotify, 'function');
});

test('default state is off without mounting stage or timers', () => {
  const ctx = {
    MY_GEN: 'gen-mascot-default',
    mobileMode: false,
    state: { mascotEnabled: 0, mascotMode: 'off' },
    stale: () => false,
    zuDocHidden: () => false,
    document: { head: makeEl('HEAD'), body: makeEl('BODY'), documentElement: makeEl('HTML'), createElement: makeEl, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    Map, Date, Math, String, Object, Array, setTimeout, clearTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  ctx.zuMascotBoot();
  const comp = makeEl('DIV');
  ctx.zuMascotNotify(comp, false, false);
  assert.equal(ctx.zuMascotIsEnabled(), false);
  assert.ok(!ctx.document.body.querySelector('.zu-mascot-stage'), 'off must not mount a stage');
  assert.ok(!ctx.zuMascotTimer, 'off must not schedule the tick timer');
});

test('mounts stage on composer surface with quad_crabs (7 actors) and switches modes', () => {
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);

  const stage = h.surface.querySelector('.zu-mascot-stage');
  assert.ok(stage, 'mascot stage should mount on composer surface');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 7, 'default quad_crabs should mount 4 pets + 3 mini crabs');
  const cvs = stage.querySelectorAll('.zu-mascot-canvas');
  assert.equal(cvs.length, 7, 'all 7 pets should render via unified pixel canvas');
  assert.ok(cvs[0]._drawCalls.length > 0, 'clawd should draw pixel rects');
  assert.ok(cvs[4]._drawCalls.length > 0, 'cowboy mini crab should draw pixel rects');
  assert.ok(cvs[5]._drawCalls.length > 0, 'shades mini crab should draw pixel rects');
  assert.ok(cvs[6]._drawCalls.length > 0, 'wizard mini crab should draw pixel rects');

  assert.equal(h.ctx.zuMascotDisplayName('clawd'), 'Claude 蟹');
  assert.equal(h.ctx.zuMascotDisplayName('cat'), 'Gemini 猫');
  assert.equal(h.ctx.zuMascotDisplayName('dragon'), 'GPT 白龙');
  assert.equal(h.ctx.zuMascotDisplayName('whale'), 'DeepSeek 蓝鲸');
  assert.equal(h.ctx.zuMascotDisplayName('minicrab'), '迷你小蟹角');

  // 11 habitat props & toggleable disable
  assert.equal(h.ctx.ZU_MASCOT_HABITATS.length, 11, 'all 11 day/night habitat props should be defined');
  const habEl = stage.children.find((ch) => ch.className === 'zu-mascot-hab-wrap');
  assert.ok(habEl, 'habitat prop wrap should mount on stage');
  h.ctx.state.mascotHabitat = 0;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(!stage.children.find((ch) => ch.className === 'zu-mascot-hab-wrap'), 'disabling habitat removes prop wrap');
  h.ctx.state.mascotHabitat = 1;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(stage.children.find((ch) => ch.className === 'zu-mascot-hab-wrap'), 're-enabling habitat restores prop wrap');

  const actors = stage.children.filter((ch) => ch.className.includes('zu-mascot-actor'));
  assert.equal(actors.length, 7);
  // Simulate 5-tier stack via internal helper
  const stageRec = { actors: [] };
  const fakeActors = Array.from({ length: 6 }, (_, i) => ({
    id: i, kind: i === 1 ? 'cat' : 'clawd', w: 72, x: i * 100, y: 0, stackedOn: null, dragging: false,
  }));
  for (let i = 1; i < 6; i++) {
    fakeActors[i].x = 0;
    const t = h.ctx.zuMascotFindStackTarget(fakeActors, fakeActors[i]);
    if (i < 5) {
      assert.ok(t, `tier ${i + 1} should stack on tower`);
      fakeActors[i].stackedOn = t;
    } else {
      assert.equal(t, null, '6th pet should not stack beyond 5-tier tower limit');
    }
  }
  assert.equal(h.ctx.zuMascotStackDepth(fakeActors[4]), 5, 'max tower depth should be 5');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'angry', 0, {}).length > 0, 'angry pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashPlan', 0, {}).length > 0, 'slashPlan pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashLearnBulb', 0, {}).length > 0, 'slashLearnBulb pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashTeam', 0, {}).length > 0, 'slashTeam pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'peek', 0, {}).length > 0, 'peek pose builds layers');

  h.ctx.state.mascotMode = 'quad';
  h.ctx.zuMascotSyncEnabled();
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 4, 'quad mode should mount 4 pets');

  h.ctx.state.mascotMode = 'duo';
  h.ctx.zuMascotSyncEnabled();
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 2, 'duo mode should mount 2 pets');

  const listbox = makeEl('DIV', { attrs: { role: 'listbox' } });
  h.surface.appendChild(listbox);
  h.ctx.zuMascotNotify(h.composer, false, false);
  assert.equal(stage.getAttribute('data-polite'), 'hide', 'stage should politely hide when popup listbox is open');
  listbox.remove();
  h.ctx.zuMascotNotify(h.composer, false, false);
  assert.equal(stage.getAttribute('data-polite'), null, 'stage should reappear after popup closes');

  h.ctx.zuMascotDispose();
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'));
  assert.ok(!h.head.querySelector('style.zu-mascot-style'));
  assert.equal(h.listeners.length, 0);
  assert.equal(h.winListeners.length, 0);
});

test('mascotRoster drives the active lineup (roster beats mode, minis ride along)', () => {
  const h = createHarness({ mascotRoster: { c: 1, k: 1, d: 0, w: 0, m: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  const stage = h.surface.querySelector('.zu-mascot-stage');
  assert.ok(stage, 'roster-enabled stage should mount');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 5, 'roster {c,k,m} = clawd + cat + 3 mini crabs');
  const species = stage.querySelectorAll('.zu-mascot-actor').map((a) => a.getAttribute('data-species'));
  assert.deepEqual(species, ['clawd', 'cat', 'cowboy', 'shades', 'wizard'], 'roster keys must map to the exact species order');
  const cvs = stage.querySelectorAll('.zu-mascot-canvas');
  assert.equal(cvs.length, 5, 'all 5 actors render via canvas');
  assert.ok(cvs.every((c) => c._drawCalls.length > 0), 'every actor draws pixels');
});

test('dispose clears the pending mascot tick timer (mutation d guard)', () => {
  const live = new Set();
  const h = createHarness();
  h.ctx.setTimeout = (fn, ms) => { const id = setTimeout(() => { live.delete(id); fn(); }, ms); live.add(id); return id; };
  h.ctx.clearTimeout = (id) => { live.delete(id); clearTimeout(id); };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  assert.equal(h.ctx.zuMascotStages.size, 1, 'stage mounted');
  assert.ok(live.size >= 1, 'tick timer is pending before dispose');
  h.ctx.zuMascotDispose();
  assert.equal(live.size, 0, 'dispose must clear the pending tick timer');
});

test('hidden document stops the tick; becoming visible resumes it (F-01 background budget)', () => {
  // specs/pixel-mascot.md: "document.hidden 时立即停拍，切回可见后自然恢复"
  const live = new Set();
  let hidden = false;
  const h = createHarness();
  h.ctx.zuDocHidden = () => hidden;
  h.ctx.setTimeout = (fn, ms) => { const id = setTimeout(() => { live.delete(id); fn(); }, ms); live.add(id); return id; };
  h.ctx.clearTimeout = (id) => { live.delete(id); clearTimeout(id); };
  const resumed = [];
  h.ctx.onVisibilityResume = (fn, ms) => { resumed.push({ fn, ms }); };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  assert.ok(live.size >= 1, 'tick timer pending while visible');
  assert.equal(resumed.length, 1, 'mascot registers exactly one visible-resume hook');

  // The page goes hidden: the in-flight tick fires, skips rendering and must NOT re-arm.
  hidden = true;
  for (const id of [...live]) { clearTimeout(id); live.delete(id); }
  h.ctx.zuMascotTimer = 0;
  h.ctx.zuMascotTick();   // a tick that fires while hidden (the finally block is the re-arm point)
  assert.equal(live.size, 0, 'no tick timer may be armed while the document is hidden');
  h.ctx.zuMascotArm();
  assert.equal(live.size, 0, 'zuMascotArm is a no-op while hidden');

  // Back to visible: the registered hook re-arms the tick.
  hidden = false;
  assert.equal(resumed[0].ms, 150, 'resume hook uses the bounded re-scan slot');
  resumed[0].fn();
  assert.ok(live.size >= 1, 'tick timer re-armed after visible resume');
  h.ctx.zuMascotDispose();
  assert.equal(live.size, 0);
});

test('disabling removes stage, styles and listeners; mobileMode does not boot', () => {
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, true, false);
  assert.ok(h.surface.querySelector('.zu-mascot-stage'));

  h.ctx.state.mascotMode = 'off';
  h.ctx.state.mascotEnabled = 0;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'));
  assert.ok(!h.head.querySelector('style.zu-mascot-style'));
  assert.equal(h.listeners.length, 0);

  const hm = createHarness({ mobileMode: true });
  hm.ctx.zuMascotBoot();
  hm.ctx.zuMascotNotify(hm.composer, false, false);
  assert.ok(!hm.surface.querySelector('.zu-mascot-stage'));
});

test('turning the mascot off from its settings section leaves no style sheet behind (preview stage live)', () => {
  // Windows live repro (ZCode 4.1.2, v530): the user is on the「像素伙伴」section, so the panel's
  // preview stage is mounted; clicking「全员休息」runs zuMascotSyncEnabled -> zuMascotDispose
  // (style removed) and then 09 re-calls zuMascotMountPreview, which re-inserts the style sheet
  // for the sample roster. Closing the panel stops the preview but never returned that style sheet.
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'preview stage is mounted');
  assert.ok(h.head.querySelector('style.zu-mascot-style'), 'style sheet is mounted while the preview lives');

  h.ctx.state.mascotMode = 'off';
  h.ctx.state.mascotEnabled = 0;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'), 'stage is gone');
  // 09-instance-settings-and-notes.js: the roster/preset click handler refreshes the preview right after
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'sample roster keeps the preview alive while the panel is open');

  // The user closes the panel: 09 activateSettingsSec -> zuMascotStopPreview
  h.ctx.zuMascotStopPreview();
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'preview is stopped');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'style sheet must be returned once the preview stops with the feature off');
});

test('a preview that fails to populate does not leave the borrowed style sheet behind (exception still propagates)', () => {
  // zuMascotMountPreview inserts the style sheet BEFORE populating the stage; if populating throws, no
  // preview record exists yet, so zuMascotStopPreview's early return can never return the sheet. The
  // exception must still reach the caller (the settings panel's own error handling is unchanged).
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let created = 0;
  h.ctx.document.createElement = (tag) => { if (++created > 1) throw new Error('actor creation exploded'); return realCreate(tag); };   // 1st = style is already mounted; the first actor element throws
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /actor creation exploded/, 'the failure is not swallowed');
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'no preview record was published');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned on failure');
  // and a later successful mount still works (nothing is left half-initialised)
  h.ctx.document.createElement = realCreate;
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'preview mounts again after a failed attempt');
  assert.ok(h.head.querySelector('style.zu-mascot-style'), 'style sheet is mounted for the live preview');

  // The other side of the contract: a live stage owns the style sheet, so a preview failing afterwards must
  // NOT strip it (only the sheet borrowed by this very call is returned).
  const h2 = createHarness();
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer, false, false);
  assert.ok(h2.surface.querySelector('.zu-mascot-stage'), 'live stage mounted');
  assert.ok(h2.head.querySelector('style.zu-mascot-style'), 'style sheet mounted for the live stage');
  const stage2 = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h2.head.appendChild(stage2);
  const realCreate2 = h2.ctx.document.createElement;
  let created2 = 0;
  h2.ctx.document.createElement = (tag) => { if (tag === 'div' && ++created2 === 1) throw new Error('preview actor creation exploded'); return realCreate2(tag); };   // first 'div' = first actor element (the harness passes lowercase tags through)
  assert.throws(() => h2.ctx.zuMascotMountPreview(stage2, 'idle'), /preview actor creation exploded/);
  assert.ok(h2.head.querySelector('style.zu-mascot-style'), 'the live stage keeps its style sheet');
  assert.ok(h2.surface.querySelector('.zu-mascot-stage'), 'the live stage itself is untouched');
});

test('wires mascot settings, state and lifecycle across overlay', () => {
  const boot = readOverlayPart('00-boot-state-i18n.js');
  assert.match(boot, /mascotEnabled:\s*"zusage3\.mascotEnabled"/);
  assert.match(boot, /mascotMode:\s*"zusage3\.mascotMode"/);
  assert.match(boot, /mascotMode:\s*"off"/);

  assert.match(readOverlayPart('00-ui-a-tokens-and-icons.js'), /\.zu-mascot-stage/);
  assert.match(readOverlayPart('03-deterministic-turns-and-verbs.js'), /zuMascotDispose/);
  const domPart = readOverlayPart('06-instance-dom-and-styles.js');
  assert.match(domPart, /zu-mascot-card/);
  assert.match(domPart, /zu-mascot-preset-btn/);
  assert.match(domPart, /zu-mascot-habitat-enable/);
  assert.doesNotMatch(domPart, /zu-mascot-species/);
  assert.match(domPart, /zu-mascot-preview-stage/);
  assert.match(domPart, /zu-mascot-pose-btn/);
  assert.match(domPart, /0DNANCY\/agy-claude-style/);
  assert.match(readOverlayPart('08-instance-bridge-and-subrate.js'), /zuMascotNotify/);
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zuMascotSyncEnabled/);
  const setPart = readOverlayPart('09-instance-settings-and-notes.js');
  assert.match(setPart, /zu-mascot-habitat-enable"[^\n]*\{[\s\S]{0,120}state\.mascotHabitat = t2\.checked \? 1 : 0;/, 'habitat switch must write state');
  assert.doesNotMatch(setPart, /zu-mascot-mode/, 'dead mascot-mode dropdown branch must stay removed');
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zuMascotMountPreview/);
  assert.match(readOverlayPart('12-instance-mount-and-boot.js'), /zuMascotBoot/);
  assert.match(readOverlaySource(), /zuMascotBoot/);
});

test('a preview that fails mid-population releases the actors it already built (window listeners and nodes)', () => {
  // zuMascotCreateActor attaches pointermove/pointerup on window and appends its node to the preview stage.
  // When a LATER actor fails to build, the earlier ones sit in p.actors while the record itself is discarded
  // by the rethrow, so nothing would ever reach their cleanup.
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let divs = 0;
  h.ctx.document.createElement = (tag) => { if (tag === 'div' && ++divs === 2) throw new Error('second actor exploded'); return realCreate(tag); };   // 1st div = first actor (built fully), 2nd div throws
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /second actor exploded/);
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'no preview record was published');
  assert.equal(h.winListeners.length, 0, 'window pointer listeners of the already-built actor are removed');
  assert.equal(previewStage.children.length, 0, 'already-built actor nodes are removed from the preview stage');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned too');
});

test('a preview whose first frame throws leaves no published record behind (no empty preview spinning while the panel is open)', () => {
  // zuMascotMountPreview publishes zuMascotPreviewRec = p BEFORE the first render. If that first render throws,
  // the catch must not leave the (now cleaned) record published: the tick would keep rendering an empty preview
  // and re-arming itself until the panel closes.
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let canvases = 0;
  h.ctx.document.createElement = (tag) => {   // actor canvases: creation only calls getContext; the first clearRect happens in the first render
    const el = realCreate(tag);
    if (tag === 'canvas' && ++canvases === 1) el.getContext = () => ({ fillStyle: '', clearRect() { throw new Error('first frame exploded'); }, fillRect() {} });
    return el;
  };
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /first frame exploded/);
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'the record published before the failing first frame is withdrawn');
  assert.equal(h.winListeners.length, 0, 'actors built before the failure are released');
  assert.equal(previewStage.children.length, 0, 'nothing is left in the preview stage');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned too');
});

test('a preview that fails while building the habitat prop removes the prop node too', () => {
  // zuMascotCreateHabitatEl appends its wrapper to the preview stage and only then asks the canvas for a context.
  // A failure there must not leave a clickable prop behind in the panel.
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let canvases = 0;
  h.ctx.document.createElement = (tag) => {   // the 7 actor canvases come first; the 8th canvas is the habitat prop
    if (tag === 'canvas' && ++canvases === 8) return Object.assign(realCreate(tag), { getContext() { throw new Error('habitat exploded'); } });
    return realCreate(tag);
  };
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /habitat exploded/);
  assert.equal(h.winListeners.length, 0, 'the seven actors built before the failure are released');
  assert.equal(previewStage.children.length, 0, 'the prop wrapper is removed from the preview stage');
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'no preview record was published');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned too');
});
