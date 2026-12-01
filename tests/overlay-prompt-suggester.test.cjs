'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');
const { parseSingleSuggestion } = require('../model-puller.cjs');

const PART = '05-prompt-suggester.js';
const SRC = readOverlayPart(PART);

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: 1,
    nodeName: String(tag || 'DIV').toUpperCase(),
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    textContent: opts.textContent || '',
    style: {},
    children: [],
    childNodes: [],
    __zcodeLexicalInputE2E: opts.lexicalApi || null,
    _listeners: [],
    focusCalled: false,
    focus() { this.focusCalled = true; },
    addEventListener(type, fn, cap) { this._listeners.push({ type, fn, cap: !!cap }); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    contains(target) {
      if (target === this) return true;
      for (const ch of this.children) {
        if (ch && typeof ch.contains === 'function' && ch.contains(target)) return true;
      }
      return false;
    },
    closest() { return null; },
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
    if (p === '.zu-ghost-overlay' && el.className.split(/\s+/).includes('zu-ghost-overlay')) return true;
    if (p === 'style.zu-suggest-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-suggest-style')) return true;
    if (p === '[data-zu-ghost-active]' && el.hasAttribute('data-zu-ghost-active')) return true;
    if (p === '[data-testid="v4-composer-input"]' && el.getAttribute('data-testid') === 'v4-composer-input') return true;
    if (p === '[data-testid="v4-model-config"]' && el.getAttribute('data-testid') === 'v4-model-config') return true;
  }
  return false;
}

function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);

  let writtenText = '';
  let draftText = opts.draftText || '';
  const ed = makeEl('DIV', {
    attrs: { 'data-testid': 'v4-composer-input', 'data-e2e-lexical-bridge': 'ready' },
    lexicalApi: {
      getText: () => draftText,
      setText: (t) => { writtenText = t; draftText = t; },
    },
  });
  const host = makeEl('DIV');
  host.appendChild(ed);
  body.appendChild(host);

  const listeners = [];
  const requests = [];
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

  const ctx = {
    MY_GEN: 'gen-suggest-1',
    mobileMode: !!opts.mobileMode,
    state: { suggestEnabled: !!opts.suggestEnabled, lang: 'zh-CN' },
    L: (zh, en) => zh || en,
    stale: () => false,
    zuDocHidden: () => false,
    zuEcCollect: () => ({
      messages: [
        { role: 'user', content: '修一下这个 bug' },
        { role: 'assistant', content: '我已经修复了，要帮你跑一下测试吗？' },
      ],
    }),
    pluginRequest: (action, payload, cb) => {
      requests.push({ action, payload, cb });
      return payload && payload.requestId ? payload.requestId : 'req-1';
    },
    document: doc,
    Map,
    Date,
    Math,
    String,
    Object,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return {
    ctx,
    doc,
    head,
    host,
    ed,
    listeners,
    requests,
    getWritten: () => writtenText,
    setDraft: (t) => { draftText = t; },
    dispatchDoc: (type, ev) => {
      for (const r of [...listeners]) {
        if (r.type === type) r.fn(ev);
      }
    },
  };
}

test('parseSingleSuggestion cleans think tags, markdown, flattery and rejects silence/self-narration', () => {
  assert.equal(parseSingleSuggestion('<think>hmm</think>\n"好的，跑一下测试验证。"'), '跑一下测试验证');
  assert.equal(parseSingleSuggestion('NOTHING'), '');
  assert.equal(parseSingleSuggestion('我去看看设置'), '');
  assert.equal(parseSingleSuggestion('1. **继续重构第二期**'), '继续重构第二期');
  assert.equal(parseSingleSuggestion('{"suggestion":"谢谢，帮我提交代码"}'), '帮我提交代码');
});

test('top-level evaluation has zero side effects and disabled state mounts nothing', () => {
  const h = createHarness({ suggestEnabled: false });
  h.ctx.zuSuggestBoot();
  assert.equal(h.listeners.length, 0);
  assert.ok(!h.head.querySelector('style.zu-suggest-style'));
});

test('suggests ghost overlay on completed turn and accepts via Tab', () => {
  const h = createHarness({ suggestEnabled: true });
  h.ctx.zuSuggestBoot();
  assert.ok(h.listeners.length > 0);
  const inst = {
    getSid: () => 'session_abc',
    getScope: () => ({ sid: 'session_abc', remoteSessionId: '', workspacePath: '/p' }),
    getComposer: () => h.ed,
  };
  h.ctx.zuSuggestRequestFor(inst, null);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].action, 'prompt-suggest');
  h.requests[0].cb({ ok: true, suggestion: '跑一下测试验证' });

  const ov = h.host.querySelector('.zu-ghost-overlay');
  assert.ok(ov, 'ghost overlay should be rendered');
  assert.equal(h.host.getAttribute('data-zu-ghost-active'), '1');

  let prevented = false;
  h.dispatchDoc('keydown', {
    key: 'Tab',
    target: h.ed,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => {},
  });
  assert.equal(prevented, true);
  assert.equal(h.getWritten(), '跑一下测试验证');
  assert.equal(h.ed.focusCalled, true);
  assert.ok(!h.host.querySelector('.zu-ghost-overlay'));

  h.ctx.zuSuggestDispose();
  assert.equal(h.listeners.length, 0);
  assert.ok(!h.head.querySelector('style.zu-suggest-style'));
});

function ghostShownHarness() {
  const h = createHarness({ suggestEnabled: true });
  h.ctx.zuSuggestBoot();
  const inst = {
    getSid: () => 'session_abc',
    getScope: () => ({ sid: 'session_abc', remoteSessionId: '', workspacePath: '/p' }),
    getComposer: () => h.ed,
  };
  h.ctx.zuSuggestRequestFor(inst, null);
  h.requests[0].cb({ ok: true, suggestion: '跑一下测试验证' });
  assert.ok(h.host.querySelector('.zu-ghost-overlay'), 'ghost overlay should be rendered');
  return { h, inst };
}

function keyEv(h, key) {
  const ev = { key, target: h.ed, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  h.dispatchDoc('keydown', ev);
  return ev;
}

test('Escape is never swallowed while the turn is running (host stop key must reach the host)', () => {
  // The ghost is shown; the user presses Enter (not handled here, the host sends the message) and the
  // running-state notify is still in flight. Escape is the host's "stop generation" key: the suggester
  // must let it through instead of swallowing it to dismiss a suggestion that is already obsolete.
  const { h, inst } = ghostShownHarness();
  const evEnter = keyEv(h, 'Enter');
  assert.equal(evEnter.prevented, false, 'Enter is never handled by the suggester');
  // Window 1: running notify reached the map but the overlay is still mounted (e.g. re-rendered by a late reply)
  h.ctx.zuSuggestNotify(inst, null, true);
  assert.ok(!h.host.querySelector('.zu-ghost-overlay'), 'running notify removes the ghost');
  h.ctx.zuSuggestRequestFor(inst, null);
  h.requests[h.requests.length - 1].cb({ ok: true, suggestion: '继续' });
  const st1 = keyEv(h, 'Escape');
  assert.equal(st1.prevented, false, 'Escape must not be prevented while running');
  assert.equal(st1.stopped, false, 'Escape must not be stopped while running');

  // Window 2: idle ghost shown, user hits Enter to send; the draft stays empty (host clears it) so no
  // input event follows. The ghost must be dropped on the send key so the next Escape is the host's.
  const g2 = ghostShownHarness();
  keyEv(g2.h, 'Enter');
  assert.ok(!g2.h.host.querySelector('.zu-ghost-overlay'), 'Enter (send) drops the idle ghost');
  const st2 = keyEv(g2.h, 'Escape');
  assert.equal(st2.prevented, false, 'after sending, Escape belongs to the host');
  assert.equal(st2.stopped, false);
  // Idle ghost (no send): Escape dismisses it as specified
  const g3 = ghostShownHarness();
  const st3 = keyEv(g3.h, 'Escape');
  assert.equal(st3.prevented, true, 'idle ghost: Escape is consumed to dismiss');
  assert.ok(!g3.h.host.querySelector('.zu-ghost-overlay'));
});

test('wires suggest controls and lifecycle across overlay and inject-main', () => {
  const injectSrc = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(injectSrc, /prompt-suggest/);
  assert.match(injectSrc, /suggest_enabled !== false/);

  assert.match(readOverlayPart('00-boot-state-i18n.js'), /suggestEnabled: !\(window\.__zusagePluginState && window\.__zusagePluginState\.suggestEnabled === false\)/);
  assert.match(readOverlayPart('00-ui-a-tokens-and-icons.js'), /\.zu-ghost-overlay/);
  assert.match(readOverlayPart('01-git-and-doc-tooltips.js'), /zuSuggestSyncEnabled/);
  assert.match(readOverlayPart('03-deterministic-turns-and-verbs.js'), /zuSuggestDispose/);
  assert.match(readOverlayPart('08-instance-bridge-and-subrate.js'), /zuSuggestNotify/);
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zu-suggest-enable/);
  assert.match(readOverlayPart('12-instance-mount-and-boot.js'), /zuSuggestBoot/);
  assert.match(readOverlaySource(), /zuSuggestBoot/);
  // Ghost line box follows the editor: a hard-coded px line-height misaligns the ghost baseline against the
  // real text on hosts whose editor line-height differs (Windows ZCode 4.1.2: 20px vs the old 22px literal).
  // The rule text is string-concatenated (class name via a constant), so lock the ZU_SUGGEST_STYLE declaration.
  const styleDecl = SRC.slice(SRC.indexOf('var ZU_SUGGEST_STYLE ='), SRC.indexOf('var zuSuggestStyleEl'));
  assert.ok(styleDecl.length > 200, 'ZU_SUGGEST_STYLE declaration located');
  assert.match(styleDecl, /line-height:inherit;/);
  assert.doesNotMatch(styleDecl, /line-height:\s*\d+px/);
});
