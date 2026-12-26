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
const SETTLE_WAIT_MS = 430;   // 稳定窗 350ms + 余量

/* ---------- 极简 DOM 夹具（只实现建议模块真正用到的接口） ---------- */
function matches(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.zu-ghost-overlay' && String(el.className || '').split(/\s+/).includes('zu-ghost-overlay')) return true;
    if (p === 'style.zu-suggest-style' && el.tagName === 'STYLE' && String(el.className || '').split(/\s+/).includes('zu-suggest-style')) return true;
    if (p.startsWith('.')) {
      const cls = String(el.className || '').split(/\s+/);
      return p.slice(1).split('.').every((c) => c && cls.includes(c));
    }
    if (p === '[data-zu-ghost-active]' && el.hasAttribute('data-zu-ghost-active')) return true;
    const attr = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(p);
    if (attr) {
      const v = el.getAttribute(attr[1]);
      if (attr[2] === undefined ? v !== null : v === attr[2]) return true;
    }
  }
  return false;
}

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
    isConnected: true,
    __zcodeLexicalInputE2E: opts.lexicalApi || null,
    _listeners: [],
    focusCalled: false,
    focus() { this.focusCalled = true; },
    addEventListener(type, fn, cap) { this._listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = this._listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) this._listeners.splice(idx, 1);
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    contains(target) {
      if (target === this) return true;
      for (const ch of this.children) if (ch && typeof ch.contains === 'function' && ch.contains(target)) return true;
      return false;
    },
    closest(sel) {
      let node = this;
      while (node) {
        if (matches(node, sel)) return node;
        node = node.parentElement;
      }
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
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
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

function makeStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    closed: false,
    getState: () => state,
    subscribe(cb) { subs.add(cb); return () => subs.delete(cb); },
    off() { subs.clear(); this.closed = true; },
    push(next) { state = next; for (const cb of [...subs]) cb(); },
    subCount: () => subs.size,
  };
}

function snapshot(o = {}) {
  return {
    sessionId: o.sid || 'session_abc',
    logEpoch: o.epoch || 'epoch-1',
    seq: o.seq || 1,
    control: Object.assign({ phase: o.phase || 'running', activeWorks: o.activeWorks || [] }, {}),
    rows: { window: o.rows || [
      { rowId: 1, kind: 'turnHeader', turnId: 't1', productTurnId: 'p1', origin: 'userInput', state: 'completedSuccess' },
      { rowId: 2, kind: 'userInput', turnId: 't1', productTurnId: 'p1', origin: 'realUser', text: '修一下这个 bug' },
      { rowId: 3, kind: 'assistantText', turnId: 't1', productTurnId: 'p1', state: 'complete', text: '已修复，要跑测试吗？' },
    ] },
    queue: o.queue || { items: [], autoDrain: true },
    goal: o.goal === undefined ? null : o.goal,
  };
}

function st(snap, status = 'live') { return { status, snapshot: snap }; }

function groupTurns(rows) {
  const groups = [], by = Object.create(null);
  for (const r of rows || []) {
    const key = String(r.productTurnId || r.turnId || '');
    let g = by[key];
    if (!g) { g = { key, header: null, rows: [] }; by[key] = g; groups.push(g); }
    if (!g.header && r.kind === 'turnHeader') g.header = r;
    g.rows.push(r);
  }
  return groups;
}

function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const panes = [];
  const makePane = (id, sid) => {
    const root = makeEl('DIV', { attrs: { 'data-session-pane-root': '', 'data-session-id': sid } });
    const modelEl = makeEl('SPAN', { attrs: { 'data-testid': 'v4-model-config', 'data-provider': 'prov-a', 'data-model': 'model-a' } });
    const host = makeEl('DIV');
    const draft = { text: '' };
    const ed = makeEl('DIV', {
      attrs: { 'data-testid': 'v4-composer-input', 'data-e2e-lexical-bridge': 'ready' },
      lexicalApi: opts.noBridge ? null : {
        getText: () => draft.text,
        setText: (t) => { draft.text = t; },
      },
    });
    host.appendChild(ed);
    root.appendChild(modelEl);
    root.appendChild(host);
    body.appendChild(root);
    const pane = {
      id, sid, root, modelEl, host, ed, draft,
      inst: {
        getPaneId: () => id,
        getSid: () => sid,
        getScope: () => ({ sid, identity: '', workspacePath: '/p', remoteSessionId: '' }),
        getComposer: () => (pane.composerGone ? null : root),
      },
      composerGone: false,
    };
    panes.push(pane);
    return pane;
  };
  const paneA = makePane(opts.paneId || 'pane-a', opts.sid || 'session_abc');
  const paneB = opts.twoPanes ? makePane('pane-b', opts.sidB || 'session_xyz') : null;

  const listeners = [];
  const requests = [];
  const cancelled = [];
  const forgotten = [];
  let seq = 0;
  let selection = null;   /* 右方向键安全判定用的 window.getSelection() 替身 */
  const doc = {
    head, body, documentElement: docEl,
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  const store = makeStore(st(snapshot({ phase: 'running' })));
  const ctx = {
    MY_GEN: 'gen-suggest-1',
    /* 生产里 rateLine 开启 ⇒ TURN_STATS 桥必然在位（08 共享喂数）。缺它会让模块退回自绑 store，
     * tick 时用 store 里那份过期快照再跑一次 observe，把已完成轮误判成「新一轮开跑」。 */
    TURN_STATS: {},
    mobileMode: !!opts.mobileMode,
    state: {
      suggestEnabled: opts.suggestEnabled !== false,
      lang: 'zh-CN',
      rateLine: opts.rateLine !== false,
      pluginUpdate: {
        enhanceContext: { revision: opts.revision === undefined ? 'rev-1' : opts.revision, enabled: opts.ctxEnabled !== false },
        suggestContext: { autoConsent: true },
      },
    },
    L: (zh, en) => zh || en,
    stale: () => !!ctx.__stale,
    zuDocHidden: () => !!ctx.__hidden,
    zuEcGroupTurns: groupTurns,
    zuEcCollect: (scope, sid, o) => {
      if (opts.collect) return opts.collect(scope, sid, o);
      return {
        state: 'used',
        messages: [
          { role: 'user', content: '修一下这个 bug' },
          { role: 'assistant', content: '已修复，要跑测试吗？' },
        ],
        turnKeys: [o && o.targetTurnKey ? o.targetTurnKey : 'p1'],
        reason: undefined,
      };
    },
    zuTryBindStore: () => (opts.noStore ? null : store),
    pluginRequest: (action, payload, cb) => {
      requests.push({ action, payload, cb });
      if (action === 'prompt-suggest-cancel') { cancelled.push(payload && payload.requestId); return ''; }
      /* 公共层行为：带回调时覆写调用方自造的 requestId，并返回真实 transportRequestId */
      const realId = 'zusage-gen-' + (++seq);
      if (cb) { const p = requests[requests.length - 1]; p.transportId = realId; }
      return realId;
    },
    forgetPluginRequest: (id) => { forgotten.push(id); },
    document: doc,
    window: { getSelection: () => selection },
    Date: opts.now ? { now: opts.now } : Date,
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (t) => { try { globalThis.clearTimeout(t); } catch (e) { /* mock 定时器句柄不兼容真实 clearTimeout 时忽略 */ } },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return {
    ctx, doc, head, body, panes, paneA, paneB, store, listeners, requests, cancelled, forgotten,
    dispatchDoc: (type, ev) => { for (const r of [...listeners]) if (r.type === type) r.fn(ev); },
    lastRequest: () => requests.filter((r) => r.action === 'prompt-suggest').slice(-1)[0] || null,
    suggestRequests: () => requests.filter((r) => r.action === 'prompt-suggest'),
    settle: (ms = SETTLE_WAIT_MS) => new Promise((r) => globalThis.setTimeout(r, ms)),
    setSelection: (s) => { selection = s; },
    ghost: (pane = paneA) => pane.host.querySelector('.zu-ghost-overlay'),
  };
}

/* 完成一次「running → completedSuccess」边沿（共享路径：08 分片喂已读 state） */
function completeTurn(h, pane = h.paneA, extra = {}) {
  h.ctx.zuSuggestObserve(pane.inst, st(snapshot(Object.assign({ sid: pane.sid, phase: 'running' }, extra))));
  h.ctx.zuSuggestObserve(pane.inst, st(snapshot(Object.assign({ sid: pane.sid, phase: 'completedSuccess' }, extra))));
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
  assert.equal(h.store.subCount(), 0, '关闭态零订阅');
});

test('L01/L02: running → completedSuccess issues exactly one request; repeats do not re-request', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  completeTurn(h);   // 重复完成事件
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, '同一轮只发一次初始请求');
  const req = h.lastRequest();
  assert.equal(req.payload.turns[req.payload.turns.length - 1].role, 'assistant');
  assert.equal(req.payload.contextRevision, 'rev-1');
  req.cb({ ok: true, kind: 'suggestion', suggestion: '跑一下测试验证' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'), '幽灵文本已渲染');
  /* 再次完成同一轮（幂等）：不重复请求，建议仍可原地恢复 */
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1);
});

test('L03: the request fires while completion notifications keep arriving (no starvation)', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  let firedAtBeat = -1;
  for (let i = 1; i <= 8; i++) {
    await h.settle(100);
    if (firedAtBeat < 0 && h.suggestRequests().length === 1) firedAtBeat = i;
    h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'completedSuccess' })));
  }
  assert.equal(h.suggestRequests().length, 1, '稳定窗按身份去重，不被心跳重排');
  assert.ok(firedAtBeat > 0 && firedAtBeat < 8, '请求须在通知仍在继续时触发（实测第 ' + firedAtBeat + ' 拍），而非等通知停止才排上');
});

test('L04: works with answer statistics off (self-bound store, no shared feed)', async () => {
  const h = createHarness({ rateLine: false });
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestTick(h.paneA.inst);   // 心跳维护绑定
  assert.equal(h.store.subCount(), 1, '速度统计关闭时由建议模块自绑 store');
  h.store.push(st(snapshot({ sid: h.paneA.sid, phase: 'running' })));
  h.store.push(st(snapshot({ sid: h.paneA.sid, phase: 'completedSuccess' })));
  await h.settle();
  assert.equal(h.suggestRequests().length, 1);
});

function budgetHarness() {
  const h = createHarness({ rateLine: false });
  const ts = require('../turn-stats.js');
  let now = 0, reads = 0, tail = null;
  const read = h.store.getState;
  h.store.getState = () => { reads++; now += 10; return read(); };
  h.ctx.TURN_STATS = { createBudgetRunner: (run, opts) => ts.createBudgetRunner(run, {
    ...opts, now: () => now, setTimeout(fn) { tail = fn; return 1; }, clearTimeout() { tail = null; },
  }) };
  const push = (phase, status) => {
    const snap = snapshot({ sid: h.paneA.sid, phase });
    snap.rows.window.unshift(...Array(400).fill({ kind: 'other' }));
    h.store.push(st(snap, status));
  };
  push('running');
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestTick(h.paneA.inst);
  return { h, push, reads: () => reads, pending: () => !!tail,
    flush() { const fn = tail; tail = null; now += 90; fn(); } };
}

test('自绑建议：昂贵大窗突发只补读最新状态，单次完成仍触发，摘除取消尾读', async () => {
  const b = budgetHarness();
  for (let i = 0; i < 10; i++) b.push('running');
  assert.equal(b.reads(), 1);
  b.flush();
  assert.equal(b.reads(), 2);
  b.push('completedSuccess');
  b.flush();
  await b.h.settle();
  assert.equal(b.h.suggestRequests().length, 1);
  b.push('running');
  assert.ok(b.pending());
  b.h.ctx.zuSuggestDetachPane(b.h.paneA.inst);
  assert.equal(b.pending(), false);
  assert.equal(b.h.store.subCount(), 0);
});

/* 合并窗口里的完成边沿与共享路径（08 分片经 subscribeStore 喂数）同口径：照常认，不因合并抑制。
 * 一轮结束时末帧、完成与后续通知几乎总挨在一起，按合并抑制等于大窗会话里吞掉几乎每一轮的建议。 */
test('自绑建议：末帧与完成同落一个合并窗口，照常触发且只触发一次', async () => {
  const b = budgetHarness();
  b.push('running');            /* 本轮最后一个流式帧：排尾部，不读 */
  b.push('completedSuccess');   /* 完成：与末帧合并 */
  assert.equal(b.reads(), 1);
  b.flush();
  await b.h.settle();
  assert.equal(b.h.suggestRequests().length, 1, '合并窗口里的完成边沿不得被抑制');
  b.push('completedSuccess');   /* 完成后的后续通知：同一轮不重复请求 */
  b.flush();
  await b.h.settle();
  assert.equal(b.h.suggestRequests().length, 1);
});

test('自绑建议：完成通知先到、合并窗口内又来后续通知，也照常触发', async () => {
  const b = budgetHarness();
  b.push('completedSuccess');   /* 窗口内第一条：排尾部 */
  b.push('completedSuccess');   /* 后续通知（用量回写等）：被合并 */
  b.flush();
  await b.h.settle();
  assert.equal(b.h.suggestRequests().length, 1);
});

test('L05/L06: first mount and reconnect never fake a completion', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'completedSuccess' })));   // 首次挂载即完成态
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' }), 'connecting'));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'completedSuccess' }), 'live'));   // 重连后落到完成态
  await h.settle();
  assert.equal(h.suggestRequests().length, 0);
});

test('L07/L08: failed and interrupted turns never trigger', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' })));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'error' })));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' })));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'completedInterrupted' })));
  await h.settle();
  assert.equal(h.suggestRequests().length, 0);
});

test('L09/L10: goal continuation and pending queue block the request', async () => {
  const goal = createHarness();
  goal.ctx.zuSuggestBoot();
  completeTurn(goal, goal.paneA, { activeWorks: [{ kind: 'goalContinuation' }] });
  await goal.settle();
  assert.equal(goal.suggestRequests().length, 0, 'Goal 自动继续不触发');

  const queue = createHarness();
  queue.ctx.zuSuggestBoot();
  completeTurn(queue, queue.paneA, { queue: { items: [{ id: 'q1' }], autoDrain: true } });
  await queue.settle();
  assert.equal(queue.suggestRequests().length, 0, '待消费队列不触发');

  /* goal.status：active/verifying 阻塞；paused 与终态不阻塞 */
  for (const status of ['active', 'verifying']) {
    const g = createHarness();
    g.ctx.zuSuggestBoot();
    completeTurn(g, g.paneA, { goal: { status } });
    await g.settle();
    assert.equal(g.suggestRequests().length, 0, 'Goal ' + status + ' 不触发');
  }
  for (const status of ['paused', 'verified', 'notSatisfied', 'failed']) {
    const g = createHarness();
    g.ctx.zuSuggestBoot();
    completeTurn(g, g.paneA, { goal: { status } });
    await g.settle();
    assert.equal(g.suggestRequests().length, 1, 'Goal ' + status + ' 不阻塞');
  }
});

test('L13: a log-epoch change invalidates the in-flight request', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running', epoch: 'e1' })));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'completedSuccess', epoch: 'e1' })));
  await h.settle();
  const req = h.lastRequest();
  assert.ok(req);
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'completedSuccess', epoch: 'e2' })));
  assert.deepEqual(h.cancelled, [req.transportId], '换代用真实 transportRequestId 取消');
  req.cb({ ok: true, kind: 'suggestion', suggestion: '过期的建议' });
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '迟到回执不污染当前状态');
});

test('I01/I06: cancel and dispose use the real transport id', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  const req = h.lastRequest();
  assert.ok(req.payload.requestId.startsWith('sg_'), '载荷仍带内部 ID');
  assert.notEqual(req.transportId, req.payload.requestId, '公共层覆写后的 ID 才是真值');
  h.ctx.zuSuggestDispose();
  assert.deepEqual(h.cancelled, [req.transportId]);
  assert.ok(h.forgotten.includes(req.transportId), '回调表槽位被释放');
  assert.equal(h.listeners.length, 0);
});

test('I02: admission failure releases inflight and reports ipc_rejected', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  const orig = h.ctx.pluginRequest;
  h.ctx.pluginRequest = (action, payload, cb) => { if (action === 'prompt-suggest') { h.requests.push({ action, payload, cb }); return ''; } return orig(action, payload, cb); };
  completeTurn(h);
  await h.settle();
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, false, '入队失败后无残留 inflight');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'ipc_rejected');
});

test('I03: a missing receipt times out and releases inflight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  t.mock.timers.tick(400);   // 稳定窗
  assert.equal(h.suggestRequests().length, 1);
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, true);
  t.mock.timers.tick(46000);   // 越过渲染端总 deadline
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, false, '超时后 inflight 释放');
  assert.deepEqual(h.cancelled.length, 1);
});

test('I05: a late receipt never pollutes a newer turn', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  const first = h.lastRequest();
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' })));   // 新一轮开始 → 取消旧的
  first.cb({ ok: true, kind: 'suggestion', suggestion: '旧建议' });
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'));
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, false);
});

test('L11: a blocked gate is re-evaluated when the draft clears (never lost for the turn)', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.paneA.draft.text = '用户正在打字';
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 0, '草稿非空时不发请求');
  h.paneA.draft.text = '';
  h.dispatchDoc('input', { target: h.paneA.ed });
  await h.settle(20);   // 重评的重活已挪出事件分发（下一个宏任务）
  assert.equal(h.suggestRequests().length, 1, '阻塞解除后重评，本轮仍只发一次');
  h.dispatchDoc('input', { target: h.paneA.ed });
  await h.settle(20);
  assert.equal(h.suggestRequests().length, 1, '在途期间不重复请求');
});

test('U13: a ghost detached by a host re-render is restored from cache without a new model call', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '跑一下测试验证' });
  const ov = h.paneA.host.querySelector('.zu-ghost-overlay');
  assert.ok(ov, '幽灵文本已渲染');
  ov.remove();
  ov.isConnected = false;   // 模拟宿主重渲染把节点摘掉
  h.store.push(st(snapshot({ sid: h.paneA.sid, phase: 'completedSuccess' })));   // 本轮仍是完成态（无新一轮在跑）
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'), '从缓存原地恢复');
  assert.equal(h.suggestRequests().length, 1, '恢复不重新调用模型');
});

test('U02b: markdown-escaped readback still counts as a successful accept', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  /* 宿主 getText 走 markdown 序列化：含 * _ ` 的建议回读会带反斜杠转义 */
  h.paneA.ed.__zcodeLexicalInputE2E = {
    getText: () => h.paneA.draft.text.replace(/([*_`])/g, "\\$1"),
    setText: (t) => { h.paneA.draft.text = t; },
  };
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续修复 _测试_ 与 *配置*' });
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true);
  assert.equal(h.paneA.draft.text, '继续修复 _测试_ 与 *配置*', '写入真实 Lexical state');
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_accepted', '转义差异不得误判为写入失败');
});

test('C07b: a disabled context policy means zero IPC traffic (default install state)', async () => {
  const h = createHarness({ ctxEnabled: false });
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.equal(h.requests.length, 0, '策略未启用时不发任何请求');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'context_policy_disabled');
});

test('U14: a write that commits in a microtask is not misjudged as a failed accept', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  /* 真实宿主：setText 走 editor.update（非 discrete），同步 getText 读到写入前的空状态，
   * 提交落在 microtask——写后校验必须异步做，否则会恒判失败并让建议在删稿后复活。 */
  let committed = '';
  h.paneA.ed.__zcodeLexicalInputE2E = {
    getText: () => committed,
    setText: (t) => { Promise.resolve().then(() => { committed = t; }); },
  };
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续运行测试' });
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '写入后立刻撤浮层');
  await h.settle(20);
  assert.equal(committed, '继续运行测试', '宿主在 microtask 提交');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_accepted');
});

test('P1: switching session never restores the previous session suggestion', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'S1 的建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  /* 同一 pane 切到另一个会话：旧身份必须作废，缓存里的旧建议不得渲染进新输入框 */
  h.paneA.inst.getSid = () => 'session_xyz';
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: 'session_xyz', phase: 'completedSuccess' })), true);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '旧会话建议不得串到新会话');
});

test('U15: Escape 只忽略本轮建议，绝不吞键（宿主停止生成 / 取消审批 / 关菜单语义不受影响）', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  const mk = () => ({ key: 'Escape', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } });
  /* 有幽灵层：进入已忽略态，但绝不 preventDefault——宿主 onKeyDown 带 defaultPrevented 守卫，
   * 我们一吞键「停止生成」就失效了（12-11 真机核查）。 */
  let ev = mk();
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, 'Esc 永不吞键');
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '本轮进入已忽略态');
  /* 删空草稿也不得复活 */
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), 'Esc 忽略后不复活');
  /* 没有幽灵层：Escape 什么都不做 */
  ev = mk();
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '无幽灵层时不吞 Escape');
  /* 宿主进入运行态：模块立刻撤掉幽灵层，Esc 不做任何事 */
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' })), true);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '运行态不留幽灵层');
  ev = mk();
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '运行中不吞 Escape');
});

test('P1: a deferred pane never re-collects while another pane holds the in-flight slot', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  let collects = 0;
  h.ctx.zuEcCollect = (scope, sid, o) => {
    collects++;
    return { state: 'used', messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }], turnKeys: [o.targetTurnKey] };
  };
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, 'A 占用窗口级在途');
  const afterA = collects;
  completeTurn(h, h.paneB);
  await h.settle();
  assert.equal(collects, afterA, 'B 在途占用期间不采集（先延后，不先深拷贝）');
  for (let i = 0; i < 5; i++) h.ctx.zuSuggestTick(h.paneB.inst);
  assert.equal(collects, afterA, '延后期间心跳不重复采集');
});

test('P1: an in-flight request from the previous session never renders into the new session', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);   // session_abc 完成，请求在途
  await h.settle();
  const req = h.lastRequest();
  assert.ok(req, '请求已发出');
  /* pane 切到另一个会话：宿主会推新会话的快照 */
  h.paneA.inst.getSid = () => 'session_xyz';
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: 'session_xyz', phase: 'completedSuccess' })), true);
  req.cb({ ok: true, kind: 'suggestion', suggestion: '旧会话的建议' });
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '旧会话回执不得渲染进新会话输入框');
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '更不得被 Tab 写进新会话草稿');
});

test('P2: when the pane root has switched session but pickedSid lags, Tab must not accept', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '旧会话建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  h.paneA.root.setAttribute('data-session-id', 'session_xyz');   // 宿主已切会话，泵帧（pickedSid）仍滞后
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, 'DOM 真值已换会话：Tab 必须让位宿主');
  assert.equal(h.paneA.draft.text, '', '不得把旧会话建议写进新会话草稿');
});

test('P2: the heartbeat removes a ghost whose pane root has switched session', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '旧会话建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  h.paneA.root.setAttribute('data-session-id', 'session_xyz');   // 宿主已切会话，泵帧与 store 通知都还没到
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), 'tick 复核 pane 根会话后撤掉旧浮层');
});

test('I08: a transient error retries exactly once, then the turn reaches a terminal failed state', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: false, kind: 'network' });   // 第 1 次：瞬时错误 → 有界重试
  await h.settle(1300);
  assert.equal(h.suggestRequests().length, 2, '瞬时错误重试一次');
  h.lastRequest().cb({ ok: false, kind: 'network' });   // 第 2 次：不再重试
  await h.settle(1300);
  assert.equal(h.suggestRequests().length, 2, '重试上限为 1 次，不无限循环');
  const d = h.ctx.zuSuggestDiagnostics();
  assert.equal(d.inflight, false, '终态后 inflight 释放');
  assert.equal(d.code, 'network_error', 'network 类失败落到固定原因码');
});

test('P1b: a deferred pane gets its request once the in-flight slot settles', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuEcCollect = (scope, sid, o) => ({ state: 'used', messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }], turnKeys: [o.targetTurnKey] });
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, 'A 占用在途');
  completeTurn(h, h.paneB);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, 'B 延后不采集不发');
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'A 的建议' });   // A 结算 → 冲刷延后队列
  await h.settle();
  assert.equal(h.suggestRequests().length, 2, 'B 在 A 结算后补发一次');
});

test('P1c: a deferred turn superseded by a new turn never revives after the slot settles', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuEcCollect = (scope, sid, o) => ({ state: 'used', messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }], turnKeys: [o.targetTurnKey] });
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);              // A 完成 → 占用在途
  await h.settle();
  completeTurn(h, h.paneB);              // B 完成 → 被延后
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, 'B 延后不发');
  /* B 的新一轮开跑：abort 作废 B 的 K1（清 pendingKey + 摘除延后条目） */
  h.ctx.zuSuggestObserve(h.paneB.inst, st(snapshot({ sid: h.paneB.sid, phase: 'running' })), true);
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'A 的建议' });   // A 结算 → 冲刷延后队列
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, 'B 的旧轮已被作废：冲刷不得复活它');
  assert.ok(!h.paneB.host.querySelector('.zu-ghost-overlay'), 'B 不显示被作废轮次的建议');
});

test('L14: an interrupted newer turn stops the stale suggestion from being restored', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  const rowsK1 = [
    { rowId: 1, kind: 'turnHeader', turnId: 't1', productTurnId: 'p1', origin: 'userInput', state: 'completedSuccess' },
    { rowId: 2, kind: 'userInput', turnId: 't1', productTurnId: 'p1', origin: 'realUser', text: 'u1' },
    { rowId: 3, kind: 'assistantText', turnId: 't1', productTurnId: 'p1', state: 'complete', text: 'a1' },
  ];
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'running', rows: rowsK1 })));
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'completedSuccess', rows: rowsK1 })));
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'K1 的建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  h.dispatchDoc('keydown', { key: 'Enter', target: h.paneA.ed, preventDefault() {}, stopPropagation() {} });   // 用户发送
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'));
  /* 新一轮 K2 以中断收尾：不产生完成边沿，但 K1 已不是窗口最新轮 */
  const rowsK2 = [
    ...rowsK1,
    { rowId: 4, kind: 'turnHeader', turnId: 't2', productTurnId: 'p2', origin: 'userInput', state: 'completedInterrupted' },
    { rowId: 5, kind: 'userInput', turnId: 't2', productTurnId: 'p2', origin: 'realUser', text: 'u2' },
    { rowId: 6, kind: 'assistantText', turnId: 't2', productTurnId: 'p2', state: 'complete', text: 'a2' },
  ];
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'completedInterrupted', rows: rowsK2 })));
  /* store 先落到 K2 中断态再绑库：绑定基线不是 running，恢复路径才会真正走到「目标轮仍最新」守卫 */
  h.store.push(st(snapshot({ sid: h.paneA.sid, phase: 'completedInterrupted', rows: rowsK2 })));
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), 'K1 被取代后旧建议不得恢复显示');
});

test('C07c: without the purpose consent the renderer skips collect and IPC entirely', async () => {
  const h = createHarness();
  h.state_autoConsent = false;
  h.ctx.state.pluginUpdate.suggestContext = { autoConsent: false };
  let collects = 0;
  h.ctx.zuEcCollect = () => { collects++; return null; };
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.equal(h.requests.length, 0, '未授权零 IPC');
  assert.equal(collects, 0, '未授权连上下文采集都不做');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'context_consent_required');
});

test('SUG21-A01r: the renderer collects with the policy-capped budget', async () => {
  const h = createHarness();
  h.ctx.state.pluginUpdate.enhanceContext = { revision: 'rev-1', enabled: true, turns: 1, maxChars: 4000 };
  let seen = null;
  h.ctx.zuEcCollect = (scope, sid, o) => { seen = o; return null; };
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.ok(seen, '采集已发生');
  assert.equal(seen.requestedTurns, 1, '轮数取 min(默认 3, 策略 1)');
  assert.equal(seen.maxChars, 4000, '字符预算取 min(默认 7200, 策略 4000)');
});

test('SUG21-A02r: a read-only editor never renders or accepts suggestions', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.paneA.ed.isContentEditable = false;   // 真实 DOM 上恒为 boolean；夹具显式置只读
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '只读编辑器不渲染');
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '只读编辑器不拦截 Tab');
});

test('SUG21-P1-02: a context policy revision change invalidates cache, overlay and in-flight', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '旧配置的建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  const before = h.suggestRequests().length;
  h.ctx.state.pluginUpdate.enhanceContext = { revision: 'rev-1', enabled: true, turns: 3, maxChars: 7200 };
  h.ctx.zuSuggestOnConfigChanged();   // 建立基线（生产环境由启动广播完成）
  h.ctx.state.pluginUpdate.enhanceContext = { revision: 'rev-2', enabled: true, turns: 3, maxChars: 7200 };
  h.ctx.zuSuggestOnConfigChanged();
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'), '配置变化撤浮层');
  assert.equal(h.ctx.zuSuggestDiagnostics().cached, 0, '缓存清空');
  completeTurn(h);   // 同一轮完成边沿再现：缓存已失效 → 允许重新请求
  await h.settle();
  assert.equal(h.suggestRequests().length, before + 1, '新配置下可重新请求');
});

test('SUG21-M1: an accepted suggestion stays accepted after LRU eviction (no paid re-request, no revival)', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_abc' });   // 同会话两个 pane
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);   // K1 完成 → 请求 → 采纳
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'K1 的建议' });
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(h.paneA.draft.text, 'K1 的建议', '已采纳写入草稿');
  h.paneA.draft.text = '';   // 用户随后编辑清空草稿（真实场景常态）
  const before = h.suggestRequests().length;
  /* 灌满 24 条内容缓存挤掉 K1：每个新轮各发一次请求并结算为合法无建议 */
  for (let i = 1; i <= 24; i++) {
    const rows = [
      { rowId: 100 + i * 3, kind: 'turnHeader', turnId: 'tx' + i, productTurnId: 'px' + i, origin: 'userInput', state: 'completedSuccess' },
      { rowId: 101 + i * 3, kind: 'userInput', turnId: 'tx' + i, productTurnId: 'px' + i, origin: 'realUser', text: 'u' + i },
      { rowId: 102 + i * 3, kind: 'assistantText', turnId: 'tx' + i, productTurnId: 'px' + i, state: 'complete', text: 'a' + i },
    ];
    completeTurn(h, h.paneA, { rows });
    await h.settle();
    h.lastRequest().cb({ ok: true, kind: 'no_suggestion' });
  }
  assert.equal(h.suggestRequests().length, before + 24);
  /* 同轮 K1 的完成边沿在第二 pane 再现（宿主对同 productTurnId 重发边沿的场景）：不得重发付费请求 */
  h.ctx.zuSuggestObserve(h.paneB.inst, st(snapshot({ sid: h.paneB.sid, phase: 'running', rows: h.paneA ? undefined : undefined })));
  const rowsK1 = [
    { rowId: 1, kind: 'turnHeader', turnId: 't1', productTurnId: 'p1', origin: 'userInput', state: 'completedSuccess' },
    { rowId: 2, kind: 'userInput', turnId: 't1', productTurnId: 'p1', origin: 'realUser', text: '修一下这个 bug' },
    { rowId: 3, kind: 'assistantText', turnId: 't1', productTurnId: 'p1', state: 'complete', text: '已修复，要跑测试吗？' },
  ];
  h.ctx.zuSuggestObserve(h.paneB.inst, st(snapshot({ sid: h.paneB.sid, phase: 'completedSuccess', rows: rowsK1 })));
  await h.settle();
  assert.equal(h.suggestRequests().length, before + 24, '已采纳且被淘汰的轮次不得重发付费请求');
  assert.ok(!h.paneB.host.querySelector('.zu-ghost-overlay'), '不得在其它 pane 复活幽灵');
});

test('C02: context whose newest turn is not the target turn never reaches the network', async () => {
  const h = createHarness({ collect: () => ({ state: 'used', messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }], turnKeys: ['p-other'] }) });
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 0);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'turn_identity_mismatch');
});

test('C07: without a context revision there is zero IPC traffic', async () => {
  const h = createHarness({ revision: '' });
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.equal(h.requests.length, 0, '未授权/策略不可证明时零请求');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'configuration_changed');
});

test('U02/U12: Tab writes real Lexical state; a missing bridge never swallows Tab', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '跑一下测试验证' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  const ev = { key: 'Tab', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true);
  assert.equal(h.paneA.draft.text, '跑一下测试验证', '写入真实 Lexical state');
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'));

  const nb = createHarness({ noBridge: true });
  nb.ctx.zuSuggestBoot();
  completeTurn(nb);
  await nb.settle();
  nb.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  const ev2 = { key: 'Tab', target: nb.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  nb.dispatchDoc('keydown', ev2);
  assert.equal(ev2.prevented, false, '不可写入时 Tab 让位宿主');
});

test('M01/M03: panes stay isolated and one session never requests twice', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuSuggestBoot();
  completeTurn(h, h.paneA);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'A 的建议' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  /* B 会话开始运行：不得清掉 A 的建议 */
  h.ctx.zuSuggestObserve(h.paneB.inst, st(snapshot({ sid: h.paneB.sid, phase: 'running' })));
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'), 'B 的运行通知不清 A 的浮层');

  /* 同一会话在第二个 pane 打开：同一轮不重复请求 */
  const same = createHarness({ twoPanes: true, sidB: 'session_abc' });
  same.ctx.zuSuggestBoot();
  completeTurn(same, same.paneA);
  completeTurn(same, same.paneB);
  await same.settle();
  assert.equal(same.suggestRequests().length, 1, '同会话同轮只发一次模型请求');
});

test('wires suggest controls and lifecycle across overlay and inject-main', () => {
  const injectSrc = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(injectSrc, /prompt-suggest/);
  assert.match(injectSrc, /suggest-context-consent/);
  assert.match(injectSrc, /suggest_enabled !== false/);

  assert.match(readOverlayPart('00-boot-state-i18n.js'), /suggestEnabled: !\(window\.__zusagePluginState && window\.__zusagePluginState\.suggestEnabled === false\)/);
  assert.match(readOverlayPart('00-ui-a-tokens-and-icons.js'), /\.zu-ghost-overlay/);
  assert.match(readOverlayPart('01-git-and-doc-tooltips.js'), /zuSuggestSyncEnabled/);
  assert.match(readOverlayPart('03-deterministic-turns-and-verbs.js'), /zuSuggestDispose/);
  assert.match(readOverlayPart('08-instance-bridge-and-subrate.js'), /zuSuggestObserve/);
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zu-suggest-enable/);
  assert.match(readOverlayPart('12-instance-mount-and-boot.js'), /zuSuggestBoot/);
  assert.match(readOverlaySource(), /zuSuggestBoot/);
  /* Ghost 行盒跟随编辑器：写死 px 行高会在行高不同的宿主上错位（Windows ZCode 4.1.2: 20px vs 旧 22px 字面量）。 */
  const styleDecl = SRC.slice(SRC.indexOf('var ZU_SUGGEST_STYLE ='), SRC.indexOf('var zuSuggestStyleEl'));
  assert.ok(styleDecl.length > 200, 'ZU_SUGGEST_STYLE declaration located');
  assert.match(styleDecl, /line-height:inherit;/);
  assert.doesNotMatch(styleDecl, /line-height:\s*\d+px/);
});

test('宿主阻塞门：关而不卸的 role=dialog 残留不挡建议；可见对话框与开着的插件面板才挡', () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  const dlg = h.doc.createElement('div');
  dlg.setAttribute('role', 'dialog');
  dlg.getClientRects = () => [{}];
  h.doc.body.appendChild(dlg);
  assert.equal(h.ctx.zuSuggestBlockingOpen(h.paneA.inst), true, '可见对话框占用输入框');

  dlg.getClientRects = () => [];
  assert.equal(h.ctx.zuSuggestBlockingOpen(h.paneA.inst), false, 'display:none 残留挂载（自家 zu-sub-pop 同款）不算占用');

  const openPanel = h.doc.createElement('div');
  openPanel.className = 'zusage-panel open';
  h.doc.body.appendChild(openPanel);
  assert.equal(h.ctx.zuSuggestBlockingOpen(h.paneA.inst), true, '.zusage-panel.open 语义不变');

  openPanel.remove();
  dlg.remove();
  assert.equal(h.ctx.zuSuggestBlockingOpen(h.paneA.inst), false, '都收掉后不再挡');
});

/* ================= UX 2.2 交互契约回归（12-11） =================
 * 覆盖验收矩阵 A（采纳）/ B（主动忽略）/ C（临时隐藏）/ D（输入法）/ E（宿主兼容）/ F（多会话）。
 * 每条都走真实事件分发 + 状态变化 + 实际 DOM 浮层，不只断言函数返回值。 */

function keyEv(pane, key, extra = {}) {
  return Object.assign({
    key,
    target: pane.ed,
    defaultPrevented: false,
    isComposing: false,
    shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    prevented: false,
    preventDefault() { this.prevented = true; this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  }, extra);
}

async function readyGhost(h, pane = h.paneA, text = '跑一下测试验证') {
  completeTurn(h, pane);
  await h.settle();
  const req = h.lastRequest();
  req.cb({ ok: true, kind: 'suggestion', suggestion: text });
  return req;
}

function clickTabLabel(h, pane = h.paneA) {
  const btn = h.ghost(pane).querySelector('.zu-ghost-tab-btn');
  const ev = { prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
  for (const r of btn._listeners) if (r.type === 'click') r.fn(ev);
  return ev;
}

function addAttachment(h, pane = h.paneA) {
  const el = makeEl('DIV', { attrs: { 'data-composer-attachment-kind': 'file' } });
  pane.root.appendChild(el);
  return el;
}

function openMenu(h, pane = h.paneA, testid = 'prompt-suggestion-panel') {
  const el = makeEl('DIV', { attrs: { 'data-testid': testid } });
  pane.root.appendChild(el);
  return el;
}

/* ---------- A. 采纳 ---------- */

test('UX22-A01/A04: Tab 采纳写入真实草稿，且不自动发送', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  assert.ok(h.ghost(), '幽灵文本已渲染');
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true, '可写入时拦截 Tab');
  assert.equal(h.paneA.draft.text, '跑一下测试验证', '写入真实 Lexical 草稿');
  assert.ok(!h.ghost(), '采纳后浮层消失');
  const others = h.requests.filter((r) => r.action !== 'prompt-suggest' && r.action !== 'prompt-suggest-cancel');
  assert.equal(others.length, 0, '不自动发送任何请求');
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_accepted');
});

test('UX22-A02: 点击 Tab 标签采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const ev = clickTabLabel(h);
  assert.equal(ev.prevented, true);
  assert.equal(h.paneA.draft.text, '跑一下测试验证');
  assert.ok(!h.ghost());
});

test('UX22-A03: 右方向键在安全条件下采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.setSelection({ isCollapsed: true, anchorNode: h.paneA.ed });
  const ev = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true);
  assert.equal(h.paneA.draft.text, '跑一下测试验证');
});

test('UX22-A03b/E03: 有选区、带修饰键或草稿非空时右方向键保持原生', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.setSelection({ isCollapsed: false, anchorNode: h.paneA.ed });
  let ev = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '有选区：方向键是选区调整，必须让位');
  assert.equal(h.paneA.draft.text, '');

  h.setSelection({ isCollapsed: true, anchorNode: h.paneA.ed });
  ev = keyEv(h.paneA, 'ArrowRight', { altKey: true });
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, 'Alt+ArrowRight 是宿主 mention 跳过键');

  h.setSelection({ isCollapsed: true, anchorNode: h.paneA.ed });
  h.paneA.draft.text = '我自己写的';
  ev = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '草稿非空：普通方向键导航不受影响');
  assert.equal(h.paneA.draft.text, '我自己写的');
});

test('UX22-A05: 删除已采纳正文后建议不恢复', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('keydown', keyEv(h.paneA, 'Tab'));
  await h.settle(20);
  h.paneA.draft.text = '';
  h.dispatchDoc('input', { target: h.paneA.ed });
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '已采纳不得因清空草稿而复活');
  assert.equal(h.suggestRequests().length, 1, '不重新调用模型');
});

test('UX22-A06: 写入同步抛错时不吞键、不标记已采纳、浮层保留可重试', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.paneA.ed.__zcodeLexicalInputE2E = { getText: () => '', setText: () => { throw new Error('boom'); } };
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  assert.ok(h.ghost());
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '写不进去时 Tab 保持宿主原生行为');
  assert.ok(h.ghost(), '浮层保留，用户可重试');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'accept_failed');
});

test('UX22-A06b: 异步写入失败记录真实失败且不复活', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  let committed = '';
  h.paneA.ed.__zcodeLexicalInputE2E = { getText: () => committed, setText: () => { /* 宿主丢弃写入 */ } };
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  h.dispatchDoc('keydown', keyEv(h.paneA, 'Tab'));
  assert.ok(!h.ghost(), '写入已发起即撤浮层');
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'accept_failed', '不得假装已采纳');
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '失败采纳不得恢复');
});

test('UX22-A07/A08: Shift+Tab 与草稿非空时都不采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  let ev = keyEv(h.paneA, 'Tab', { shiftKey: true });
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, 'Shift+Tab 保持原生');
  assert.equal(h.paneA.draft.text, '');
  h.paneA.draft.text = '我自己写的';
  ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '草稿非空不采纳');
  assert.equal(h.paneA.draft.text, '我自己写的');
});

test('UX22-7: 授权撤销或策略换代后不得采纳旧建议', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.ctx.state.pluginUpdate.suggestContext = { autoConsent: false };   /* 授权被撤销（配置广播尚未到） */
  let ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '授权失效：Tab 让位宿主');
  h.ctx.state.pluginUpdate.suggestContext = { autoConsent: true };
  h.ctx.state.pluginUpdate.enhanceContext = { revision: 'rev-2', enabled: true };
  ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '策略换代：不得采纳旧代际建议');
  assert.equal(h.paneA.draft.text, '');
});

/* ---------- B. 主动忽略 ---------- */

test('UX22-B02/B03: 主动输入即忽略，删空草稿后旧建议不恢复', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('beforeinput', { target: h.paneA.ed });
  assert.ok(!h.ghost(), 'beforeinput 阶段立刻隐藏');
  h.paneA.draft.text = '先检查测试结果';
  h.dispatchDoc('input', { target: h.paneA.ed });
  assert.ok(!h.ghost());
  h.paneA.draft.text = '';
  h.dispatchDoc('input', { target: h.paneA.ed });
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿后旧建议不得复活');
  assert.equal(h.suggestRequests().length, 1, '不重新调用模型');
});

test('UX22-B04: 粘贴文本自动忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('paste', { target: h.paneA.ed });
  assert.ok(!h.ghost(), '粘贴开始即隐藏');
  h.paneA.draft.text = '粘贴进来的内容';
  h.dispatchDoc('input', { target: h.paneA.ed });
  h.paneA.draft.text = '';
  h.dispatchDoc('input', { target: h.paneA.ed });
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '粘贴后清空也不得复活');
});

test('UX22-B05: 成功添加附件自动忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const att = addAttachment(h);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '附件增量 → 本轮忽略');
  att.remove();
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '移除附件后也不得复活');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-B07: 拖入文件成功即忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('drop', { target: h.paneA.root });
  assert.ok(!h.ghost(), '拖入开始即隐藏');
  const att = addAttachment(h);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '附件落地 → 本轮忽略');
  att.remove();
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost());
});

test('UX22-B08: 主动输入取消本轮在途请求', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  const req = h.lastRequest();
  assert.ok(req, '请求在途');
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, true);
  h.paneA.draft.text = '我自己写';
  h.dispatchDoc('input', { target: h.paneA.ed });
  assert.equal(h.ctx.zuSuggestDiagnostics().inflight, false, '在途被取消');
  assert.ok(h.cancelled.includes(req.transportId), '用真实 transportRequestId 取消');
});

test('UX22-B09: 忽略后的迟到回执不显示也不写缓存', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  const req = h.lastRequest();
  h.paneA.draft.text = '我自己写';
  h.dispatchDoc('input', { target: h.paneA.ed });
  req.cb({ ok: true, kind: 'suggestion', suggestion: '迟到建议' });
  assert.ok(!h.ghost(), '迟到回执不得显示');
  assert.equal(h.ctx.zuSuggestDiagnostics().cached, 0, '迟到回执不得写缓存');
});

test('UX22-B10: 忽略后心跳不重排同一轮', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.paneA.draft.text = '我自己写';
  h.dispatchDoc('input', { target: h.paneA.ed });
  h.paneA.draft.text = '';
  h.dispatchDoc('input', { target: h.paneA.ed });
  for (let i = 0; i < 5; i++) h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  for (let i = 0; i < 5; i++) h.ctx.zuSuggestTick(h.paneA.inst);
  assert.equal(h.suggestRequests().length, 1, '同一轮不重发');
  assert.ok(!h.ghost());
});

/* ---------- C. 临时隐藏 ---------- */

test('UX22-C01/C02/C05: 宿主菜单暂时隐藏，关闭后恢复且不重新调用模型', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const menu = openMenu(h, h.paneA, 'prompt-suggestion-panel');
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '菜单打开时暂时隐藏');
  menu.remove();
  await h.settle(600);   /* restore 有 500ms 节流 */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '菜单关闭后恢复显示');
  assert.equal(h.suggestRequests().length, 1, '临时隐藏不重新调用模型');
});

test('UX22-C01b: 菜单在场时 Tab / Esc / 右方向键全部让位宿主', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  openMenu(h, h.paneA, 'prompt-suggestion-panel');
  for (const key of ['Tab', 'Escape', 'ArrowRight']) {
    const ev = keyEv(h.paneA, key);
    h.dispatchDoc('keydown', ev);
    assert.equal(ev.prevented, false, key + ' 让位宿主菜单');
  }
  assert.equal(h.paneA.draft.text, '');
});

test('UX22-C03: 失焦不强制永久忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('blur', { target: h.paneA.ed });   /* 模块不监听 blur */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '失焦后建议仍在，可恢复');
});

test('UX22-C04: 浮层被宿主重渲染摘掉后重新判断展示资格', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const ov = h.ghost();
  ov.remove();
  ov.isConnected = false;
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '从缓存原地恢复');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-B06/C06: 未形成真实草稿变化的粘贴不永久忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('paste', { target: h.paneA.ed });   /* 宿主随后阻止，未形成草稿变化 */
  assert.ok(!h.ghost(), '先隐藏');
  await h.settle(200);   /* 手势首次核验：无变化 → 放行恢复 */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '未形成真实变化：恢复显示，不永久忽略');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-5.3b: composer 内其它输入框（模型搜索框等）的输入不构成本 pane 的用户输入', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const search = makeEl('INPUT', { attrs: { 'data-testid': 'composer-model-search' } });
  h.paneA.root.appendChild(search);
  h.dispatchDoc('input', { target: search });
  assert.ok(h.ghost(), '其它输入框的输入不得隐藏或忽略本轮');
  /* 本 pane 草稿非空（宿主回填）时，别人的输入同样不得把本轮判成已忽略 */
  h.paneA.draft.text = '宿主回填的正文';
  h.dispatchDoc('input', { target: search });
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '本轮建议仍可恢复：未被误判成用户主动输入');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-5.3: 程序化写草稿（无 input 事件）不构成用户主动输入', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.paneA.draft.text = '宿主回填的正文';   /* 历史回填 / @ 插入 / 编辑重发预填：不发 input */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '浮层让位非空草稿（HIDE）');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '程序化写入不构成用户主动输入：建议仍可恢复');
});

/* ---------- D. 输入法 ---------- */

test('UX22-D01/D02/D03: 组合开始即隐藏，组合期间不抢占 Tab / Esc', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  assert.ok(!h.ghost(), 'compositionstart 立即隐藏');
  const tab = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, '组合期间不抢占 Tab');
  const esc = keyEv(h.paneA, 'Escape');
  h.dispatchDoc('keydown', esc);
  assert.equal(esc.prevented, false, '组合期间不抢占 Esc');
  assert.equal(h.paneA.draft.text, '');
});

test('UX22-D02b: 事件自带 isComposing 时即使浮层仍在也不得抢占', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  assert.ok(h.ghost());
  const ev = keyEv(h.paneA, 'Tab', { isComposing: true });
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, 'isComposing：让位输入法候选');
  assert.equal(h.paneA.draft.text, '');
});

test('UX22-D04: 长时间组合输入不会错误结束（无固定时长判据）', async () => {
  let now = 1000000;
  const h = createHarness({ now: () => now });
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  assert.ok(!h.ghost());
  now += 60000;   /* 组合持续 60 秒：旧实现的 5 秒判据会误判结束 */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '组合仍未结束：不得恢复幽灵文本');
  h.dispatchDoc('compositionupdate', { target: h.paneA.ed });
  now += 60000;
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '继续组合仍不得恢复');
});

test('UX22-D05: 组合提交正文后立即进入已忽略，之后清空草稿也不复活', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  h.paneA.draft.text = '组合提交的正文';
  h.dispatchDoc('compositionend', { target: h.paneA.ed });
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '正文已随 compositionend 落地：立即判为本轮用户输入');
  /* 让手势窗口整个过去且正文保持不动：不能靠「窗口内草稿又变了」才忽略（那会掩盖基线记错） */
  await h.settle(1400);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost());
  h.paneA.draft.text = '';   /* 之后的清空（含宿主程序化清稿）不得让建议复活 */
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '组合提交后清空草稿也不得复活');
});

test('UX22-D06: 取消组合且草稿仍空时可恢复有效建议', async () => {
  let now = 1000000;   /* 受控时钟：手势年龄与恢复节流不随机器负载漂移 */
  const h = createHarness({ now: () => now });
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  assert.ok(!h.ghost());
  h.dispatchDoc('compositionend', { target: h.paneA.ed });   /* 用户取消组合，草稿仍为空 */
  assert.ok(!h.ghost(), 'compositionend 不会同步恢复');
  now += 60;   /* 手势首次核验（150ms）之前 */
  h.ctx.zuSuggestTick(h.paneA.inst);   /* 这段窗口里的心跳不得把幽灵文本放出来（不闪） */
  assert.ok(!h.ghost(), '首次核验前心跳不得恢复');
  await h.settle(200);   /* 真实 150ms 定时器：首次核验，与组合开始前的草稿一致 → 不忽略 */
  now += 520;   /* 过了恢复节流 */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '取消组合后恢复显示');
  assert.equal(h.suggestRequests().length, 1, '恢复不重新调用模型');
});

test('UX22-D07b: compositionend 先到、正文延帧落下且不发 input 的分支不闪烁且判为本轮提交', async () => {
  let now = 1000000;   /* 受控时钟 */
  const h = createHarness({ now: () => now });
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  h.dispatchDoc('compositionend', { target: h.paneA.ed });   /* WebKit 分支：compositionend 先到 */
  now += 60;
  h.ctx.zuSuggestTick(h.paneA.inst);   /* 正文未落地、手势未首次核验：心跳不得恢复 */
  assert.ok(!h.ghost(), '正文未落地前不恢复：不闪');
  h.paneA.draft.text = '组合提交的正文';   /* 宿主 rAF 延帧发布正文（12-11 真机：不发 input） */
  await h.settle(200);   /* 真实 150ms 定时器：草稿变了 → 本轮 DISMISS */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '延帧正文落地后浮层保持隐藏');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '延帧落下的正文判为本轮用户输入');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '组合提交＝本轮已忽略：删空草稿也不得复活');
});

test('UX22-D07: compositionend 与 input 顺序变化不导致浮层闪烁', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  /* WebKit 分支：compositionend 先到，正文随后由 input 事件提交 */
  h.dispatchDoc('compositionend', { target: h.paneA.ed });
  assert.ok(!h.ghost(), '组合刚结束、裁决未出：浮层保持隐藏');
  h.paneA.draft.text = '组合提交的正文';
  h.dispatchDoc('input', { target: h.paneA.ed });
  await h.settle(20);
  assert.ok(!h.ghost(), '提交后不得闪出旧建议');
  h.paneA.draft.text = '';
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost());
});

/* ---------- E. 宿主兼容性 ---------- */

test('UX22-E01/E02/E04: Backspace / Delete / Enter 保持宿主原生行为且不自动采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  for (const key of ['Backspace', 'Delete']) {
    const ev = keyEv(h.paneA, key);
    h.dispatchDoc('keydown', ev);
    assert.equal(ev.prevented, false, key + ' 保持原生');
  }
  const enter = keyEv(h.paneA, 'Enter');
  h.dispatchDoc('keydown', enter);
  assert.equal(enter.prevented, false, 'Enter 不被吞');
  assert.equal(h.paneA.draft.text, '', '不自动采纳');
  assert.equal(h.suggestRequests().length, 1, '不自动发送');
});

test('UX22-E05: 宿主运行中 Esc 保持「停止生成」语义', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ phase: 'running' })), true);
  const ev = keyEv(h.paneA, 'Escape');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '运行中不吞 Esc');
});

test('UX22-E06/E07: slash 与 mention 补全面板在场时全部让位', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const menu = openMenu(h, h.paneA, 'prompt-suggestion-panel');
  menu.setAttribute('data-trigger', '/');
  const tab = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, 'slash 菜单在场：Tab 让位');
  menu.setAttribute('data-trigger', '@');
  const arrow = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', arrow);
  assert.equal(arrow.prevented, false, 'mention 菜单在场：方向键让位');
});

test('UX22-E08: 编辑器禁用（contenteditable=false）时不采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.paneA.ed.setAttribute('contenteditable', 'false');   /* 宿主把输入框置为禁用 */
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  assert.ok(!h.ghost(), '禁用编辑器不渲染');
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '禁用编辑器不拦截 Tab');
});

test('UX22-E09: 非文本草稿在位时不展示、不采纳，且不发付费请求', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  addAttachment(h);   /* 用户先加了附件 */
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 0, '附件在位：发出去也渲染不了，零 IPC');
  assert.ok(!h.ghost(), '有附件时不展示幽灵文本');
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '有附件时 Tab 让位宿主');
});

/* ---------- F. 多会话 ---------- */

test('UX22-F01: A 会话忽略不影响 B 会话', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'A 的建议');
  completeTurn(h, h.paneB);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'B 的建议' });
  assert.ok(h.ghost(h.paneA) && h.ghost(h.paneB), '两个会话各自展示');
  h.paneA.draft.text = '我自己写';
  h.dispatchDoc('input', { target: h.paneA.ed });
  assert.ok(!h.ghost(h.paneA), 'A 已忽略');
  assert.ok(h.ghost(h.paneB), 'B 不受影响');
});

test('UX22-F02: 同轮多个 pane 同步忽略', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_abc' });   /* 同会话两个 pane */
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'K1 的建议');
  completeTurn(h, h.paneB);   /* B 通过同轮完成边沿从缓存拿到同一条建议 */
  await h.settle();
  assert.ok(h.ghost(h.paneB), 'B 展示同一条建议');
  assert.equal(h.suggestRequests().length, 1, '同轮只发一次请求');
  h.paneA.draft.text = '我自己写';
  h.dispatchDoc('input', { target: h.paneA.ed });
  assert.ok(!h.ghost(h.paneA) && !h.ghost(h.paneB), '同轮同步忽略');
  h.paneA.draft.text = '';
  h.ctx.zuSuggestTick(h.paneB.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneB.inst);
  assert.ok(!h.ghost(h.paneB), 'B 不得复活');
  assert.equal(h.suggestRequests().length, 1, 'B 不得再次自动请求同一轮');
});

test('UX22-F03: 同轮多个 pane 同步采纳终态', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_abc' });
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'K1 的建议');
  completeTurn(h, h.paneB);
  await h.settle();
  assert.ok(h.ghost(h.paneB));
  h.dispatchDoc('keydown', keyEv(h.paneA, 'Tab'));
  assert.ok(!h.ghost(h.paneA), 'A 已采纳');
  assert.ok(!h.ghost(h.paneB), 'B 同轮同步撤除');
  h.paneA.draft.text = '';
  h.ctx.zuSuggestTick(h.paneB.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneB.inst);
  assert.ok(!h.ghost(h.paneB), 'B 不得复活');
});

test('UX22-F04/F05: 会话切换清旧浮层，切回后从缓存恢复且不重新调用模型', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'S1 的建议');
  h.paneA.inst.getSid = () => 'session_xyz';   /* pane 切到另一个会话 */
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: 'session_xyz', phase: 'completedSuccess' })), true);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '切走后旧浮层清除');
  h.paneA.inst.getSid = () => 'session_abc';   /* 切回原会话 */
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: 'session_abc', phase: 'completedSuccess' })), true);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '切回后从缓存恢复');
  assert.equal(h.suggestRequests().length, 1, '切回不重新调用模型');
});

test('UX22-F06: 新轮次开始后旧建议失效', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'K1 的建议');
  const rowsK2 = [
    { rowId: 1, kind: 'turnHeader', turnId: 't1', productTurnId: 'p1', origin: 'userInput', state: 'completedSuccess' },
    { rowId: 2, kind: 'userInput', turnId: 't1', productTurnId: 'p1', origin: 'realUser', text: 'u1' },
    { rowId: 3, kind: 'assistantText', turnId: 't1', productTurnId: 'p1', state: 'complete', text: 'a1' },
    { rowId: 4, kind: 'turnHeader', turnId: 't2', productTurnId: 'p2', origin: 'userInput', state: 'running' },
    { rowId: 5, kind: 'userInput', turnId: 't2', productTurnId: 'p2', origin: 'realUser', text: 'u2' },
  ];
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'running', rows: rowsK2 })), true);
  assert.ok(!h.ghost(), '新一轮开始：旧建议立即失效');
  h.ctx.zuSuggestTick(h.paneA.inst);
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '旧建议不得复活');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-F07: 关闭功能与重复启动后无残留监听、无重复绑定', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  const bound = h.listeners.length;
  assert.ok(bound > 0, '启用态已绑定监听');
  h.ctx.zuSuggestBoot();   /* 幂等：不得重复绑定 */
  assert.equal(h.listeners.length, bound, '重复 boot 不叠加监听');
  h.ctx.zuSuggestDispose();
  assert.equal(h.listeners.length, 0, '关闭后监听清零');
  assert.equal(h.ctx.zuSuggestDiagnostics().cached, 0, '关闭后缓存清零');
  h.dispatchDoc('input', { target: h.paneA.ed });   /* 关闭态派发事件不得抛错 */
  h.dispatchDoc('keydown', keyEv(h.paneA, 'Tab'));
});


/* ---------- R. 12-11 真机归因与两轮 Review 回归 ---------- */

test('UX22-R01: 本宿主键入只发 beforeinput（不发 input）→ 必须进入已忽略态且删空不复活', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  /* 12-11 真机事件流实证：keydown + beforeinput，宿主取消 beforeinput 后走 Lexical update 落字，全程无 input */
  h.dispatchDoc('beforeinput', { target: h.paneA.ed, inputType: 'insertText', data: 'a' });
  h.paneA.draft.text = 'a';
  assert.ok(!h.ghost(), '立刻隐藏');
  await h.settle(200);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '手势 + 草稿变化 → 本轮已忽略');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿不得复活（硬约束）');
  assert.equal(h.suggestRequests().length, 1, '不得重新调用模型');
});

test('UX22-R02: 本宿主粘贴只发 paste（不发 input）→ 必须进入已忽略态且删空不复活', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('paste', { target: h.paneA.ed });
  h.paneA.draft.text = '粘贴测试';   /* Lexical 拦截粘贴：只有 paste 事件，无 beforeinput / input */
  assert.ok(!h.ghost(), '立刻隐藏');
  await h.settle(200);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿不得复活');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-R03: 补全面板 portal 到 body（不在 pane 根内）时 Tab / 右方向键全部让位宿主', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const menu = h.doc.createElement('DIV');
  menu.setAttribute('data-testid', 'prompt-suggestion-panel');   /* 12-11 真机：createPortal 挂在 pane 根之外 */
  h.body.appendChild(menu);
  const tab = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, 'Tab 让位宿主菜单');
  assert.equal(h.paneA.draft.text, '', '不得写入草稿');
  h.setSelection({ isCollapsed: true, anchorNode: h.paneA.ed });
  const arrow = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', arrow);
  assert.equal(arrow.prevented, false, '右方向键让位');
  const esc = { key: 'Escape', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } };
  h.dispatchDoc('keydown', esc);
  assert.equal(esc.prevented, false, 'Esc 永不吞键');
  menu.remove();
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '菜单关闭后恢复显示');
  assert.equal(h.suggestRequests().length, 1, '菜单让位不得重新调用模型');
});

test('UX22-R04: 配置换代后已忽略的轮次不得复活、不得重新付费请求', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestOnConfigChanged();   /* 先建立配置基线：首次调用只建基线、不作废任何东西 */
  await readyGhost(h);
  h.dispatchDoc('beforeinput', { target: h.paneA.ed, inputType: 'insertText' });
  h.paneA.draft.text = 'a';
  await h.settle(200);
  h.paneA.draft.text = '';
  h.ctx.state.pluginUpdate.enhanceContext.revision = 'rev-2';
  h.ctx.zuSuggestOnConfigChanged();   /* 真正的换代：清内容缓存与未决记录，用户已决定的终态必须留下 */
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'configuration_changed', '换代确实执行了');
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, '已忽略的轮次不得因换代重新请求');
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '也不得重新显示');
});

/* 对照：未决的 ready 轮在换代后作废，允许按新上下文重新请求（换代本身不是空操作） */
test('UX22-R04b: 配置换代后未决的 ready 轮作废，可按新上下文重新请求', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestOnConfigChanged();   /* 建立基线 */
  await readyGhost(h);
  assert.ok(h.ghost());
  h.ctx.state.pluginUpdate.enhanceContext.revision = 'rev-2';
  h.ctx.zuSuggestOnConfigChanged();
  assert.ok(!h.ghost(), '换代撤掉旧建议');
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 2, '未决轮按新上下文重新请求');
});

test('UX22-R05: 漏听 compositionend 但宿主自报未组合 → 不永久卡死', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.paneA.ed.__lexicalEditor = { isComposing: () => false };   /* 宿主桥自报：未组合 */
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  assert.ok(!h.ghost());
  /* compositionend 丢失：目标仍在位、我们也没收到事件——去掉固定时长后必须有兜底解除路径 */
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '宿主自报未组合 ⇒ 过期标志被清，浮层可恢复');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-R06: 快照 sessionId 与 pickedSid 瞬时错位不得把本轮打成 parked', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1);
  /* 泵帧滞后：快照说另一个会话，但 pane 根 DOM 真值仍是本会话 */
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: 'session_other', phase: 'completedSuccess' })), true);
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'running' })), true);
  h.ctx.zuSuggestObserve(h.paneA.inst, st(snapshot({ sid: h.paneA.sid, phase: 'completedSuccess' })), true);
  await h.settle();
  assert.equal(h.suggestRequests().length, 2, '瞬时错位不得让本轮再也发不出建议');
});

test('UX22-R07: 采纳后宿主换桥且当前草稿不是这段正文 → 记 accept_failed，不假装已采纳', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true);
  /* 宿主换了桥：复验必须读「此刻」的桥，不能拿采纳时捕获的旧句柄回读（旧句柄会说「写成功了」） */
  h.paneA.ed.__zcodeLexicalInputE2E = { getText: () => '别的东西', setText: () => {} };
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'accept_failed');
});

test('UX22-R07c: 采纳后编辑器被宿主摘除 → 记 accept_failed，哪怕旧句柄回读一致', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(h.paneA.draft.text, '跑一下测试验证', '旧句柄回读是「成功」的');
  h.paneA.ed.isConnected = false;   /* 但编辑器已被宿主重渲染摘掉：写进的不是当前草稿 */
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'accept_failed');
});

test('UX22-R07d: 采纳后宿主换了桥对象、但当前草稿确有这段正文 → 按真实结果记 accepted', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  h.paneA.ed.__zcodeLexicalInputE2E = { getText: () => '跑一下测试验证', setText: () => {} };   /* 新桥读到的就是当前草稿 */
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_accepted');
});

test('UX22-R08: 空草稿上按退格不得隐藏或忽略本轮', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('beforeinput', { target: h.paneA.ed, inputType: 'deleteContentBackward' });
  assert.ok(h.ghost(), '空草稿上的删除不改变内容：不隐藏');
  await h.settle(200);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '也不忽略');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-R09: 配置换代与失效操作都不得改写已结算终态（已采纳不得被改成未决后重发）', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  h.ctx.zuSuggestOnConfigChanged();   /* 先建立配置基线 */
  await readyGhost(h);
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  await h.settle(20);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_accepted');
  h.paneA.draft.text = '';   /* 用户随后删掉了已采纳的正文：草稿为空时「不得重发」才真能被检验 */
  h.ctx.state.pluginUpdate.enhanceContext.revision = 'rev-2';
  h.ctx.zuSuggestOnConfigChanged();   /* 真正的换代：已采纳的终态必须留下 */
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'configuration_changed', '换代确实执行了');
  completeTurn(h);
  await h.settle();
  assert.equal(h.suggestRequests().length, 1, '已采纳的轮次不得因换代重新付费请求');
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '已采纳的轮次不得重新显示');
});

test('UX22-R10: 只打空格的草稿不得被 Tab / 右方向键整段覆盖', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.paneA.draft.text = '   ';   /* 空白也是用户已有内容 */
  const tab = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, 'Tab 让位宿主');
  assert.equal(h.paneA.draft.text, '   ', '不得覆盖用户空白');
  h.setSelection({ isCollapsed: true, anchorNode: h.paneA.ed });
  const arrow = keyEv(h.paneA, 'ArrowRight');
  h.dispatchDoc('keydown', arrow);
  assert.equal(arrow.prevented, false, '右方向键保持原生');
  assert.equal(h.paneA.draft.text, '   ');
});

/* ---------- S. 第一轮审查后的补强（修复本身与被假绿掩盖的分支） ---------- */

test('UX22-D08: 刚键入就紧接着开组合（手势窗口内），那次键入在组合开始的那一刻就裁决', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();   /* 请求在途，尚未回执 */
  assert.equal(h.suggestRequests().length, 1);
  h.dispatchDoc('beforeinput', { target: h.paneA.ed, inputType: 'insertText', data: 'a' });
  h.paneA.draft.text = 'a';   /* 宿主已落字（不发 input），150ms 核验还没到 */
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  assert.equal(h.cancelled.length, 1, '组合开始即裁决：在途请求立刻取消，不等组合结束');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '键入不被组合基线吞掉');
  h.dispatchDoc('compositionend', { target: h.paneA.ed });   /* 用户取消组合，正文仍是那个 a */
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '迟到的建议' });   /* 迟到回执 */
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '真实键入已发生：删空草稿不得复活，迟到回执不得渲染');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-R12: 焦点落在输入框里的可聚焦装饰节点上时，Tab 与右方向键让位宿主', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const chip = makeEl('SPAN', { attrs: { 'data-lexical-decorator': 'true', tabindex: '0' } });   /* 如引用卡 */
  h.paneA.ed.appendChild(chip);
  const tab = keyEv(h.paneA, 'Tab');
  tab.target = chip;
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, 'Tab 是焦点导航：不采纳、不吞键');
  assert.equal(h.paneA.draft.text, '');
  h.setSelection({ isCollapsed: true, anchorNode: chip });
  const arrow = keyEv(h.paneA, 'ArrowRight');
  arrow.target = chip;
  h.dispatchDoc('keydown', arrow);
  assert.equal(arrow.prevented, false, '右方向键同理');
  assert.equal(h.paneA.draft.text, '');
  assert.ok(h.ghost(), '幽灵文本仍在：焦点回到输入框正文后仍可采纳');
});

test('UX22-R13: 手势未决期间 composer 被宿主短暂摘除，不得把这次输入漏判成未忽略', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('beforeinput', { target: h.paneA.ed, inputType: 'insertText' });
  h.paneA.composerGone = true;   /* 宿主重渲染：composer 根暂时被摘掉 */
  h.paneA.draft.text = 'a';      /* 正文已落下（不发 input） */
  h.ctx.zuSuggestTick(h.paneA.inst);   /* 150ms 核验之前的心跳：不得连 pane 带手势一起删掉 */
  await h.settle(200);   /* 150ms 定时器：编辑器解析不到，手势保留不丢 */
  h.paneA.composerGone = false;   /* 重渲染完成，composer 回来 */
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '编辑器回来后补上裁决');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '真实输入已发生：删空草稿不得复活');
});

test('UX22-R14: 关而不卸的 portal 菜单：仍有布局就挡，没有布局就不挡', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  const menu = h.doc.createElement('DIV');
  menu.setAttribute('data-testid', 'composer-model-panel');   /* portal 挂在 pane 根之外 */
  h.body.appendChild(menu);
  menu.getClientRects = () => [{}];   /* 仍可见 */
  const tab = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab);
  assert.equal(tab.prevented, false, '可见的 portal 菜单在场：Tab 让位');
  assert.equal(h.paneA.draft.text, '');
  assert.ok(!h.ghost(), '暂时隐藏');
  menu.getClientRects = () => [];    /* 宿主关而不卸：节点还在，但已没有布局 */
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '残留的隐藏节点不挡：恢复显示');
  const tab2 = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', tab2);
  assert.equal(tab2.prevented, true, '恢复后可采纳');
  assert.equal(h.suggestRequests().length, 1, '让位不重新调用模型');
});

test('UX22-R15: 剪切、撤销真实改变了草稿才算用户输入', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('cut', { target: h.paneA.ed });   /* 被宿主取消的剪切：草稿没变 */
  await h.settle(200);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '未形成变化的剪切不忽略');
  /* 撤销走宿主 Lexical 命令，不发 beforeinput / input：必须靠键入手势 + 草稿基线 */
  h.dispatchDoc('keydown', keyEv(h.paneA, 'z', { ctrlKey: true }));
  h.paneA.draft.text = '撤销回来的正文';
  await h.settle(200);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿不得复活');
});

test('UX22-R17: 撤销 / 重做手势大小写无关——Shift 组合（Ctrl+Shift+Z）与大写 Y 同样记手势，重做落字后删空不复活', async () => {
  /* 每日巡检 WDA-198：Chromium 对 Shift 组合键给出大写 ev.key（Ctrl+Shift+Z 是 Lexical 默认的重做键之一，
   * CapsLock 开着按 Ctrl+Z / Ctrl+Y 同理）。只认小写会让重做落字只隐藏不忽略——删空草稿后同一条建议复活。 */
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('keydown', keyEv(h.paneA, 'Z', { ctrlKey: true, shiftKey: true }));
  h.paneA.draft.text = '重做回来的正文';
  await h.settle(200);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '大写 Z 的重做手势 + 草稿变化 → 本轮已忽略');
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿不得复活');

  const g = createHarness();
  g.ctx.zuSuggestBoot();
  await readyGhost(g);
  g.dispatchDoc('keydown', keyEv(g.paneA, 'Y', { ctrlKey: true }));
  g.paneA.draft.text = '重做 2';
  await g.settle(200);
  assert.equal(g.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '大写 Y 同样记手势');
});

test('UX22-R16: 嵌套分栏里向内层输入框粘贴，忽略的是内层那一轮，不牵连外层', async () => {
  const h = createHarness({ twoPanes: true, sidB: 'session_xyz' });
  h.ctx.zuSuggestBoot();
  await readyGhost(h, h.paneA, 'A 的建议');
  completeTurn(h, h.paneB);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: 'B 的建议' });
  h.paneA.root.appendChild(h.paneB.root);   /* 外层 composer 根把内层分栏整个包住 */
  assert.ok(h.ghost(h.paneA) && h.ghost(h.paneB), '两层各自展示');
  h.dispatchDoc('paste', { target: h.paneB.ed });
  h.paneB.draft.text = '粘贴到内层';
  await h.settle(200);
  assert.ok(!h.ghost(h.paneB), '内层本轮已忽略');
  assert.ok(h.ghost(h.paneA), '外层建议不受牵连');
  h.paneB.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneB.inst);
  assert.ok(!h.ghost(h.paneB), '内层删空草稿不复活');
  const ev = keyEv(h.paneA, 'Tab');
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true, '外层仍可采纳');
  assert.equal(h.paneA.draft.text, 'A 的建议');
});

/* ---------- T. 第二轮审查后的补强 ---------- */

test('UX22-D09: 组合顶替组合（没有 compositionend）时，组合期间的粘贴仍判为本轮用户输入', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  let hostComposing = true;   /* 宿主桥：从现在起一直自报组合中 */
  h.paneA.ed.__lexicalEditor = { isComposing: () => hostComposing };
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });   /* 组合 A */
  h.dispatchDoc('paste', { target: h.paneA.ed });              /* 组合期间粘贴 */
  h.paneA.draft.text = '组合期间粘贴的正文';
  /* 组合 B 直接顶替 A（A 没有 compositionend）：预裁决被宿主自报的组合态拦下，手势基线必须留住 */
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  hostComposing = false;
  h.dispatchDoc('compositionend', { target: h.paneA.ed });     /* B 被取消：正文没有再变 */
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '粘贴不被组合基线吞掉');
  await h.settle(1400);
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '删空草稿不得复活');
});

test('UX22-R15b: 只发 cut 事件且草稿确实变了（宿主拦截剪切）→ 本轮已忽略，删空不复活', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.paneA.draft.text = '宿主程序化回填的正文';   /* 草稿被宿主填上（心跳还来不及撤浮层） */
  h.dispatchDoc('cut', { target: h.paneA.ed });   /* 用户把它剪走：本宿主只有 cut 事件 */
  assert.ok(!h.ghost(), '剪切的那一刻先隐藏浮层');
  h.paneA.draft.text = '';
  await h.settle(200);
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '用户动过草稿：立即判为本轮输入');
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '建议不复活');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-R17: 手势窗口内草稿没变 → 到期作废，不把 pane 钉住', async () => {
  let now = 1000000;   /* 受控时钟：窗口到期判定不随机器负载漂移 */
  const h = createHarness({ now: () => now });
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('paste', { target: h.paneA.ed });   /* 被宿主取消的粘贴：草稿没变 */
  now += 1300;   /* 1.2 秒窗口已过 */
  await h.settle(200);   /* 150ms 定时器照常触发：无变化 → 到期作废 */
  h.paneA.composerGone = true;   /* 宿主随后拆掉了 composer */
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.equal(h.ctx.zuSuggestDiagnostics().panes, 0, '手势已作废：没有 busy 项，pane 被正常回收');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-D09b: 漏听 compositionend 时，顶替式 compositionstart 仍立刻裁决组合期间的输入', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();   /* 请求在途 */
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });   /* 组合 A */
  h.dispatchDoc('paste', { target: h.paneA.ed });              /* 组合期间粘贴 */
  h.paneA.draft.text = '组合期间粘贴的正文';
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });   /* B 顶替 A：我们自己的组合标志还停在 A 上 */
  assert.equal(h.cancelled.length, 1, '自记的组合态已过期：照样立刻裁决，不等 B 结束');
  assert.equal(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed');
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '迟到的建议' });
  h.paneA.draft.text = '';
  await h.settle(600);
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(!h.ghost(), '迟到回执不得渲染，删空草稿不得复活');
  assert.equal(h.suggestRequests().length, 1);
});

test('UX22-D09c: 已核验且无变化的手势在组合开始时作废，其后的宿主程序化写入不被误判成用户输入', async () => {
  let now = 1000000;   /* 受控时钟 */
  const h = createHarness({ now: () => now });
  h.ctx.zuSuggestBoot();
  await readyGhost(h);
  h.dispatchDoc('paste', { target: h.paneA.ed });   /* 被宿主取消的粘贴：草稿没变 */
  await h.settle(200);   /* 150ms 首次核验：无变化（已核验） */
  h.paneA.draft.text = '宿主程序化回填的正文';   /* 核验之后宿主才写入（不发事件） */
  h.dispatchDoc('compositionstart', { target: h.paneA.ed });
  h.dispatchDoc('compositionend', { target: h.paneA.ed });   /* 用户取消组合，正文没再变 */
  assert.notEqual(h.ctx.zuSuggestDiagnostics().code, 'suggestion_dismissed', '程序化写入不算用户输入：本轮没有被忽略');
  now += 1300;   /* 组合手势的窗口过去，正文保持不动：没有可归属的变化 */
  await h.settle(200);
  h.paneA.draft.text = '';   /* 之后草稿被清空（程序化） */
  now += 520;
  h.ctx.zuSuggestTick(h.paneA.inst);
  assert.ok(h.ghost(), '本轮没有被忽略：草稿为空后建议可恢复');
  assert.equal(h.suggestRequests().length, 1, '恢复不重新调用模型');
});
