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

test('U15: Escape is consumed only while a ghost is shown and the host is idle', async () => {
  const h = createHarness();
  h.ctx.zuSuggestBoot();
  completeTurn(h);
  await h.settle();
  h.lastRequest().cb({ ok: true, kind: 'suggestion', suggestion: '继续' });
  assert.ok(h.paneA.host.querySelector('.zu-ghost-overlay'));
  const mk = () => ({ key: 'Escape', target: h.paneA.ed, prevented: false, stopPropagation() {}, preventDefault() { this.prevented = true; } });
  /* 空闲完成态 + 有幽灵层：吞键忽略 */
  let ev = mk();
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, true, '空闲态忽略建议');
  assert.ok(!h.paneA.host.querySelector('.zu-ghost-overlay'));
  /* 没有幽灵层：Escape 永远让位宿主（它是宿主的停止键） */
  ev = mk();
  h.dispatchDoc('keydown', ev);
  assert.equal(ev.prevented, false, '无幽灵层时不吞 Escape');
  /* 宿主进入运行态：模块立刻撤掉幽灵层，Esc 不可能被吞 */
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
