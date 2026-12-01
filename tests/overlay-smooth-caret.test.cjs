'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const PART = '05-z-smooth-caret.js';
const SRC = readOverlayPart(PART);

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: opts.nodeType || 1,
    nodeName: String(tag || 'DIV').toUpperCase(),
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    textContent: opts.textContent || '',
    isContentEditable: !!opts.isContentEditable,
    isConnected: true,
    scrollLeft: opts.scrollLeft || 0,
    scrollTop: opts.scrollTop || 0,
    scrollHeight: opts.scrollHeight || 40,
    clientHeight: opts.clientHeight || 40,
    clientLeft: 0,
    clientTop: 0,
    style: {},
    children: [],
    childNodes: [],
    _rect: opts.rect || { left: 100, top: 200, right: 400, bottom: 240, width: 300, height: 40 },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    getBoundingClientRect() { return this._rect; },
    getClientRects() { return [this._rect]; },
    contains(target) {
      if (target === this) return true;
      for (const ch of this.children) {
        if (ch && typeof ch.contains === 'function' && ch.contains(target)) return true;
      }
      return false;
    },
    closest(sel) {
      if (sel.indexOf('contenteditable="false"') >= 0 && attrs.contenteditable === 'false') return this;
      return null;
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
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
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
    if (p === '.zu-smooth-caret' && el.className.split(/\s+/).includes('zu-smooth-caret')) return true;
    if (p === 'style.zu-caret-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-caret-style')) return true;
    if (p === '[data-testid="v4-composer-input"]' && el.getAttribute('data-testid') === 'v4-composer-input') return true;
    if (p === '[data-zusage-smooth-caret]' && el.hasAttribute('data-zusage-smooth-caret')) return true;
    if (p === '[data-zusage-caret-host]' && el.hasAttribute('data-zusage-caret-host')) return true;
    if (p === '.zu-smooth-caret[data-zusage-caret-visible="1"]' &&
        el.className.split(/\s+/).includes('zu-smooth-caret') &&
        el.getAttribute('data-zusage-caret-visible') === '1') return true;
  }
  return false;
}

function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const host = makeEl('DIV', { rect: { left: 100, top: 200, right: 420, bottom: 260, width: 320, height: 60 } });
  const editor = makeEl('DIV', {
    isContentEditable: true,
    attrs: { 'data-testid': 'v4-composer-input', contenteditable: 'true' },
    rect: { left: 108, top: 208, right: 412, bottom: 252, width: 304, height: 44 },
  });
  host.appendChild(editor);
  body.appendChild(host);

  const listeners = [];
  const winListeners = [];
  let hidden = !!opts.hidden;
  let selection = opts.selection || {
    rangeCount: 1,
    isCollapsed: true,
    focusNode: editor,
    focusOffset: 0,
    getRangeAt() {
      return {
        collapsed: true,
        startContainer: editor,
        startOffset: 0,
        endContainer: editor,
        endOffset: 0,
        getClientRects() {
          return [{ left: 116.25, top: 214.5, right: 116.25, bottom: 232.5, width: 0, height: 18 }];
        },
        getBoundingClientRect() {
          return { left: 116.25, top: 214.5, right: 116.25, bottom: 232.5, width: 0, height: 18 };
        },
      };
    },
  };

  const doc = {
    head,
    body,
    documentElement: docEl,
    activeElement: opts.focused === false ? body : editor,
    get hidden() { return hidden; },
    createElement(tag) { return makeEl(tag); },
    getSelection() { return selection; },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  const win = {
    devicePixelRatio: opts.dpr || 2,
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  let isStale = false;
  const ctx = {
    MY_GEN: 'gen-test-1',
    mobileMode: !!opts.mobileMode,
    state: { smoothCaret: opts.smoothCaret === undefined ? 1 : opts.smoothCaret },
    stale: () => isStale,
    zuDocHidden: () => hidden,
    document: doc,
    window: win,
    WeakMap,
    Math,
    Date,
    Number,
    String,
    Object,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ fontSize: '14px', lineHeight: '21px', paddingLeft: '8px', paddingTop: '8px' }),
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return {
    ctx,
    doc,
    head,
    body,
    host,
    editor,
    listeners,
    winListeners,
    setHidden: (v) => { hidden = !!v; },
    setSelection: (s) => { selection = s; },
    setActive: (el) => { doc.activeElement = el; },
    setStale: (v) => { isStale = !!v; },
  };
}

test('top-level evaluation has zero side effects', () => {
  const ctx = { MY_GEN: '1', stale: () => false, zuDocHidden: () => false };
  vm.createContext(ctx);
  assert.doesNotThrow(() => vm.runInContext(SRC, ctx));
  assert.equal(typeof ctx.zuCaretBoot, 'function');
  assert.equal(typeof ctx.zuCaretDispose, 'function');
  assert.equal(typeof ctx.zuCaretSyncEnabled, 'function');
});

test('boot renders DPR-snapped smooth caret when focused and collapsed', () => {
  const h = createHarness({ dpr: 2 });
  h.ctx.zuCaretBoot();
  const caret = h.host.querySelector('.zu-smooth-caret');
  assert.ok(caret, 'caret node should be appended to editor host');
  assert.equal(caret.getAttribute('data-zusage-caret-visible'), '1');
  assert.equal(h.editor.getAttribute('data-zusage-smooth-caret'), '1');
  assert.equal(h.host.getAttribute('data-zusage-caret-host'), '1');
  assert.equal(caret.style.transform, 'translate3d(16.5px, 14.5px, 0)');
  assert.equal(caret.style.height, '18px');
  assert.ok(h.head.querySelector('style.zu-caret-style'), 'style element should be injected');
  h.ctx.zuCaretDispose();
});

test('hides caret when selection is non-collapsed or editor loses focus', () => {
  const h = createHarness();
  h.ctx.zuCaretBoot();
  const caret = h.host.querySelector('.zu-smooth-caret');
  assert.equal(caret.getAttribute('data-zusage-caret-visible'), '1');

  h.setSelection({
    rangeCount: 1,
    isCollapsed: false,
    focusNode: h.editor,
    focusOffset: 1,
    getRangeAt: () => ({ collapsed: false, startContainer: h.editor, startOffset: 0, endContainer: h.editor, endOffset: 1 }),
  });
  h.ctx.zuCaretSyncEnabled();
  assert.equal(caret.getAttribute('data-zusage-caret-visible'), null);
  assert.equal(h.editor.getAttribute('data-zusage-smooth-caret'), null);

  h.setSelection({
    rangeCount: 1,
    isCollapsed: true,
    focusNode: h.editor,
    focusOffset: 0,
    getRangeAt: () => ({
      collapsed: true,
      startContainer: h.editor,
      startOffset: 0,
      endContainer: h.editor,
      endOffset: 0,
      getClientRects: () => [{ left: 120, top: 215, right: 120, bottom: 233, width: 0, height: 18 }],
      getBoundingClientRect: () => ({ left: 120, top: 215, right: 120, bottom: 233, width: 0, height: 18 }),
    }),
  });
  h.setActive(h.body);
  h.ctx.zuCaretSyncEnabled();
  assert.equal(caret.getAttribute('data-zusage-caret-visible'), null);
  h.ctx.zuCaretDispose();
});

test('disabling or disposing removes caret DOM, attributes, styles and listeners', () => {
  const h = createHarness();
  h.ctx.zuCaretBoot();
  assert.ok(h.listeners.length > 0);
  assert.ok(h.winListeners.length > 0);
  assert.ok(h.host.querySelector('.zu-smooth-caret'));

  h.ctx.state.smoothCaret = 0;
  h.ctx.zuCaretSyncEnabled();
  assert.ok(!h.host.querySelector('.zu-smooth-caret'));
  assert.ok(!h.head.querySelector('style.zu-caret-style'));
  assert.equal(h.editor.hasAttribute('data-zusage-smooth-caret'), false);
  assert.equal(h.host.hasAttribute('data-zusage-caret-host'), false);
  assert.equal(h.listeners.length, 0);
  assert.equal(h.winListeners.length, 0);
});

test('does not boot in mobileMode', () => {
  const h = createHarness({ mobileMode: true });
  h.ctx.zuCaretBoot();
  assert.ok(!h.host.querySelector('.zu-smooth-caret'));
  assert.ok(!h.head.querySelector('style.zu-caret-style'));
  assert.equal(h.listeners.length, 0);
});

test('boot-state defaults smoothCaret to 1 and wires settings + cleanup across overlay', () => {
  const bootSrc = readOverlayPart('00-boot-state-i18n.js');
  assert.match(bootSrc, /smoothCaret:\s*"zusage3\.smoothCaret"/);
  assert.match(bootSrc, /smoothCaret:\s*1/);
  assert.match(bootSrc, /if\s*\(ls\(LS\.smoothCaret,\s*""\)\s*===\s*"0"\)\s*state\.smoothCaret\s*=\s*0/);

  const tokensSrc = readOverlayPart('00-ui-a-tokens-and-icons.js');
  assert.match(tokensSrc, /\.zu-smooth-caret/);

  const detSrc = readOverlayPart('03-deterministic-turns-and-verbs.js');
  assert.match(detSrc, /zuCaretDispose/);

  const settingsSrc = readOverlayPart('09-instance-settings-and-notes.js');
  assert.match(settingsSrc, /zu-smooth-caret-cfg/);
  assert.match(settingsSrc, /zuCaretSyncEnabled/);

  const mountSrc = readOverlayPart('12-instance-mount-and-boot.js');
  assert.match(mountSrc, /zuCaretBoot/);

  const built = readOverlaySource();
  assert.match(built, /zuCaretBoot/);
});
