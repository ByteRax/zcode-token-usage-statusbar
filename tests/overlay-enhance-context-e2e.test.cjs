const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

/* v521 会话上下文 —— A09 独立整链端到端（T11）：整份 overlay.js IIFE 夹具，**不打桩
 * zuEcCollect/zuEcBridgePresent**（区别于 overlay-enhance-context.test.cjs 的编排测试），
 * 在沙箱 window 上提供假桥 __zusageConversationDiagnostics / __zusageGetExistingConversationStore
 * （宿主真实 schema 的合成 store，形状依据 goal-run 的 a02-fixture.json），主进程回执经
 * __zusagePluginResult 注入。断言对象是排进 window.__zusagePluginRequests 的实际载荷。
 *
 * 审查记录（finding ledger，A09-review）——两项 BLOCKER 已由主 agent 修复：
 *   B-01 渲染端 sendContext 调 zuEcCollect 不传 opts.sid，而 zuEcBuild 要求 sid(必填)
 *        → 真实链恒 unavailable/bad_snapshot。修复：zuEcCollect 把入参 sid 注入 zuEcBuild 的 opts。
 *   B-02 夹具按 a02-fixture 写成「turnHeader 的 productTurnId 与正文行 turnId 不同」，
 *        zuEcGroupTurns（productTurnId||turnId）把一轮拆成两组。宿主生产方 rowBase 实证：
 *        每行 turnId === productTurnId，生产实现无误；夹具已改正（见下方 row()）。 */

const INPUT_SEL = '[data-testid="v4-composer-input"]';

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this.classes = new Set(); this.queries = new Map();
    this.classList = { contains: k => this.classes.has(k), add: k => this.classes.add(k), remove: k => this.classes.delete(k),
      toggle: (k, on) => { if (on) this.classes.add(k); else this.classes.delete(k); } };
    this.textContent = ''; this.innerHTML = ''; this._className = ''; this.isConnected = true;
  }
  set className(v) { this._className = String(v); this.classes.clear(); this._className.split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c)); }
  get className() { return this._className; }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return this.parentElement.children[i + 1] || null;
  }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  appendChild(el) { this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    if (el.parentElement) el.remove();
    const idx = this.children.indexOf(ref);
    this.children.splice(idx, 0, el); el.parentElement = this; el.isConnected = true; return el;
  }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  matches(sel) { return sel === '.zu-sr-only' && this.classList.contains('zu-sr-only'); }
  querySelector(k) {
    if (k.startsWith('[data-testid="')) {
      const tid = k.slice('[data-testid="'.length, -2);
      for (const c of this.children) {
        if (c.dataset && c.dataset['data-testid'] === tid) return c;
        const hit = c.querySelector && c.querySelector(k);
        if (hit) return hit;
      }
      return null;
    }
    return this.queries.has(k) ? this.queries.get(k) : (this.queries.set(k, new Element()), this.queries.get(k));
  }
  querySelectorAll(sel) {
    if (sel === '[data-testid="v4-model-config"]') {
      return this.children.filter(e => e.getAttribute('data-testid') === 'v4-model-config').concat(
        ...this.children.map(e => e.querySelectorAll(sel)));
    }
    if (sel === INPUT_SEL || sel === '[contenteditable="true"]') {
      const byTestid = sel === INPUT_SEL;
      const matches = c => c.getAttribute && (byTestid ? c.getAttribute('data-testid') === 'v4-composer-input' : c.getAttribute('contenteditable') === 'true');
      const out = [];
      for (const c of this.children) {
        if (matches(c)) out.push(c);
        if (c.querySelectorAll) out.push(...c.querySelectorAll(sel));
      }
      return out;
    }
    return [];
  }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return this.dataset[k] !== undefined ? this.dataset[k] : null; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
  focus() {}
  click() { (this.listeners.get('click') || []).slice().forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); }
}

const CTX_VIEW = (over = {}) => Object.assign({ capability: 1, readable: true, enabled: true, turns: 3, maxChars: 12000, allowFallback: false, revision: 'rev1', grantCount: 0 }, over);
const TARGETS_OK = (authorized = true, over = {}) => Object.assign({ ok: true, mode: 'default',
  targets: [{ id: 'account:bigmodel-start-plan', route: 'primary', account: 'plan:account:bigmodel-start-plan', protocol: 'anthropic-messages', base: 'https://open.bigmodel.cn', url: 'https://open.bigmodel.cn/api/anthropic', label: 'BigModel Start Plan', authorized }],
  capacityTokens: 200000, fixedTokens: 900, revision: 'rev1', maxChars: 12000 }, over);

/* ---------- 宿主真实 schema 的合成 store ----------
 * 行身份按宿主生产方实证（apps/zcode-cli …/zcode-protocol-v4/product-projection.ts 的 rowBase）：
 * 经 rowBase 构造的每一行都同时带 turnId 与 productTurnId 且二者相等（都取 product turn id），
 * userInput 行与 turnHeader 同源（4586/4720 行）。a02-fixture.json 里「仅 turnHeader 带
 * productTurnId 且与正文行 turnId 不同」的写法与生产方不符，本夹具不采用。 */
const ENC = new TextEncoder();
function row(o) {
  if (o.turnId !== undefined && o.productTurnId === undefined) o = Object.assign({ productTurnId: o.turnId }, o);
  return Object.assign({ createdAt: '2026-11-30T01:00:00Z', createdAtSeq: 100 }, o);
}
function turn(pt, { origin = 'userInput', state = 'completedSuccess', user, assistant, extra = [], guided } = {}) {
  const rows = [row({ rowId: pt.rid, turnId: pt.turn, kind: 'turnHeader', origin, executionKind: 'agent', state })];
  if (user !== undefined) rows.push(row({ rowId: pt.rid + 1, turnId: pt.turn, kind: 'userInput', origin: 'realUser', guided, text: user }));
  rows.push(...extra);
  if (assistant !== undefined) rows.push(row({ rowId: pt.rid + 2 + extra.length, turnId: pt.turn, kind: 'assistantText', text: assistant, state: 'complete' }));   // 行号排在 extra 之后：此前与 extra 行撞 rowId 被去重丢掉
  return rows;
}
/* storeStateA：2 个完成轮（其一含 reasoning/toolCall 行）+ running 尾轮 + 顶部 timelineMarker（无轮头组） */
function snapshotA(sid, over = {}) {
  return Object.assign({
    sessionId: sid, logEpoch: 'epoch-synth-1', seq: 108, revision: 3,
    meta: { title: 'SYNTH_TITLE_A', titleSource: 'default' },
    control: { phase: 'idle' },
    rows: {
      totalCount: 12, firstRowId: 40,   // 全序首行 = 窗口首行：整段会话都在窗口里（used 而非 partial）
      window: [
        row({ rowId: 40, turnId: 'turn-0', kind: 'timelineMarker', lane: 'assistantWork', marker: { type: 'compact', origin: 'auto', status: 'success', tokensBefore: 90000, tokensAfter: 12000, summaryRef: 'SYNTH_SUMMARY_REF_DENY' } }),
        ...turn({ rid: 41, turn: 'turn-1' }, { user: 'SYNTH_A_VISIBLE 请把主按钮改成蓝色，布局不变。', assistant: '已确认仅改主按钮颜色为蓝色。',
          extra: [row({ rowId: 43, turnId: 'turn-1', kind: 'reasoning', text: 'SYNTH_REASONING_DENY', state: 'complete' }),
            row({ rowId: 44, turnId: 'turn-1', kind: 'toolCall', toolName: 'Read', status: 'success', inputText: 'SYNTH_TOOL_INPUT_DENY', input: { file_path: 'SYNTH_TOOL_PATH_DENY' } })] }),
        ...turn({ rid: 50, turn: 'turn-2' }, { origin: 'editRerun', user: '改成绿色，布局仍不变。', assistant: '已按绿色方案执行。' }),
        ...turn({ rid: 60, turn: 'turn-3' }, { state: 'running', user: 'SYNTH_PENDING_DENY 再加个圆角。',
          extra: [row({ rowId: 62, turnId: 'turn-3', kind: 'assistantText', text: 'SYNTH_STREAM_DENY', state: 'streaming' })] }),
      ],
    },
  }, over);
}
function snapshotB(sid) {
  return {
    sessionId: sid, logEpoch: 'epoch-synth-2', seq: 12,
    meta: { title: 'SYNTH_TITLE_B', titleSource: 'default' }, control: { phase: 'idle' },
    rows: { totalCount: 3, firstRowId: 1, window: turn({ rid: 1, turn: 'turn-b1' }, { user: 'SYNTH_B_VISIBLE 检查一下构建脚本。', assistant: '处理 B 完成。' }) },
  };
}

function harness() {
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  window.__zusagePluginState = { enhanceEnabled: true };
  let panes = [];
  const isInputSelector = selector => selector.includes('v4-composer-input') || selector.includes('contenteditable');
  const document = new Element();
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => (selector.startsWith('textarea,') || isInputSelector(selector)) ? panes : [],
    querySelector: selector => isInputSelector(selector) ? (panes[0] || null) : Element.prototype.querySelector.call(document, selector),
    elementFromPoint: () => panes[0] || body });
  const timers = new Map(), frames = new Map(), observers = []; let id = 0;
  const lsStore = new Map();
  lsStore.set('zcode-v4-last-session:v1:ws', 'sid_main');
  lsStore.set('zusage3.tipHoverMs', '0');
  /* 假桥（真采集消费的 window 全局）：sessions/records 可按用例改写；acquire 一旦被调即记录
   * （A08：上下文采集绝不 acquire）。store.getState 返回深拷贝，off 幂等。 */
  const bridge = { sessions: [], acquireCalls: 0, diagCalls: 0, getReqs: [] };
  window.__zusageConversationDiagnostics = function () { bridge.diagCalls++; return { keys: [], sessions: bridge.sessions.map(s => Object.assign({}, s)) }; };
  window.__zusageGetExistingConversationStore = function (req) {
    bridge.getReqs.push(req);
    const hit = bridge.sessions.find(s => s.topic === 'conversation/' + req.sessionId &&
      s.key === '__base__ ' + ((req.workspaceIdentity && String(req.workspaceIdentity).trim()) || req.workspacePath));
    return hit && hit.store ? hit.store : null;
  };
  window.__zusageAcquireConversationStore = function () { bridge.acquireCalls++; return null; };
  function addStore(sid, ws, snapshot) {
    const store = { getStateCalls: 0, offCalls: 0, snap: snapshot,
      getState() { this.getStateCalls++; return { snapshot: JSON.parse(JSON.stringify(this.snap)) }; },
      off() { this.offCalls++; }, subscribe() { return () => {}; } };
    bridge.sessions.push({ key: '__base__ ' + ws, topic: 'conversation/' + sid, status: 'live', seq: snapshot ? snapshot.seq : 0, store });
    return store;
  }
  const sandbox = vm.createContext({ window, document, console, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' },
    localStorage: (() => {
      const api = { getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
        setItem: (k, v) => { lsStore.set(String(k), String(v)); api[k] = String(v); },
        removeItem: k => { lsStore.delete(k); delete api[k]; } };
      for (const [k, v] of lsStore) api[k] = v;
      return api;
    })(),
    getComputedStyle: () => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: '1', display: 'block', visibility: 'visible' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    performance: { now: () => 0 },   // 冻结 perf 时钟：heavy() 的跳拍门（v349）不吃墙钟，见 tests/test_fixture_portability.py
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); }
      observe(target, options) { this.target = target; this.options = options; this.connected = true; }
      disconnect() { this.connected = false; }
    },
  });
  /* 整份产物 IIFE，只开一个测试出口；zuEcCollect/zuEcBridgePresent 保持真实现（本文件与
   * overlay-enhance-context.test.cjs 的编排桩互补）。 */
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.enhanceTest = { instances: function() { return instances; }, state: function() { return state; } };})();');
  function inject(ctxView) { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); window.enhanceTest.state().pluginUpdate = { enhanceEnabled: true, enhanceProvider: { capability: 1, available: true, mode: 'default', revision: 0 } }; if (ctxView !== null) window.enhanceTest.state().pluginUpdate.enhanceContext = CTX_VIEW(ctxView === true ? {} : ctxView); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function tick() { for (const t of [...timers.values()]) if (t.interval && (t.ms === 600 || t.ms === 500)) t.fn(); }
  function buildComposer(pid, sid, { provider = 'account:bigmodel-individual-coding-plan', model = 'GLM-5.3-FlashX', draft = '', ws = '/fixture', remote = '' } = {}) {
    const identity = remote ? 'remote:ssh:' + remote : '';   // readPaneScope：远端会话必须带合法 workspaceIdentity
    const pane = body.appendChild(new Element());
    pane.setAttribute('data-testid', 'v4-session-pane-' + pid);
    pane.setAttribute('data-pane-id', pid);
    pane.setAttribute('data-session-id', sid);
    pane.setAttribute('data-zusage-scope-version', '1');
    pane.setAttribute('data-zusage-pane-id', pid);
    pane.setAttribute('data-zusage-workspace-path', ws);
    pane.setAttribute('data-zusage-workspace-identity', identity);
    pane.setAttribute('data-zusage-remote-session-id', remote);
    pane.sid = sid;
    const card = pane.appendChild(new Element());
    const marker = card.appendChild(new Element('span'));
    marker.setAttribute('data-testid', 'v4-model-config');
    marker.setAttribute('data-provider', provider);
    marker.setAttribute('data-model', model);
    const rowEl = card.appendChild(new Element());
    rowEl.className = 'group/toolbar flex items-end gap-3';
    const wrap = rowEl.appendChild(new Element('span'));
    wrap.className = 'inline-flex shrink-0';
    const ctxBtn = wrap.appendChild(new Element('button'));
    ctxBtn.setAttribute('data-testid', 'chat-context-usage-trigger');
    const modelChip = wrap.appendChild(new Element('button'));
    modelChip.setAttribute('data-testid', 'chat-model-select-trigger');
    const editor = card.appendChild(new Element());
    editor.setAttribute('data-testid', 'v4-composer-input');
    editor.setAttribute('contenteditable', 'true');
    editor.setAttribute('data-e2e-lexical-bridge', 'ready');
    editor.setAttribute('data-zusage-scope-version', '1');
    editor.setAttribute('data-zusage-workspace-path', ws);
    editor.setAttribute('data-zusage-workspace-identity', identity);
    editor.setAttribute('data-zusage-remote-session-id', remote);
    editor.closest = selector => selector === '.chat-composer-input-surface' || selector === '[data-composer-layout]' ? card : null;
    editor.pid = pid; editor.setAttribute('data-session-id', sid);
    editor.__zcodeLexicalInputE2E = {
      getText: () => editor.__zuDraft,
      setText: t => { editor.__zuDraft = String(t); editor.setTextCalls = (editor.setTextCalls || 0) + 1; },
      getEditorState: () => editor.__zuState || null,
      setEditorStateJson: j => {
        editor.__zuState = String(j); editor.setJsonCalls = (editor.setJsonCalls || 0) + 1;
        try {
          const st = JSON.parse(j); const out = [];
          for (const b of (st.root && st.root.children) || []) {
            for (const n of (b.children) || []) {
              if (n.type === 'text') out.push(String(n.text == null ? '' : n.text));
              else if (n.type === 'linebreak') out.push('\n');
              else if (n.type === 'tab') out.push('\t');
              else if (n.type === 'prompt-mention') out.push(String(n.markdown == null ? '' : n.markdown));
            }
            out.push('\n\n');
          }
          editor.__zuDraft = out.join('').replace(/\n\n$/, '');
        } catch (e) { }
      },
    };
    editor.__zuDraft = draft;
    panes.push(editor);
    return { card, row: rowEl, wrap, ctxBtn, modelChip, editor, pane, marker };
  }
  function payload() {
    return { remote_evidence: false, today: {}, not_local: [],
      recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: Date.now(), ctx_exc: 0,
        last: { provider_id: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3-FlashX' } }] };
  }
  function takeRequests() {
    const q = window.__zusagePluginRequests || [];
    return q.splice(0, q.length);
  }
  function respond(requestId, result) {
    window.__zusagePluginResult && window.__zusagePluginResult(Object.assign({ id: requestId }, result));
    for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); }
  }
  function coordAttach(el, sid, instIndex = 0) {
    if (!window.enhanceTest) return;
    const inst = window.enhanceTest.instances()[instIndex];
    if (inst) { el.parentElement.parentElement.setAttribute('data-zusage-pane-id', inst.pid); el.setAttribute('data-zusage-pane-id', inst.pid); inst.attach(el, sid); }
  }
  const enhOf = wrap => wrap.children.find(e => e.classList.contains('zu-enhance'));
  const ofAction = (list, action) => list.filter(r => r.action === action);
  function respondTargets(h, targets) {
    const all = h.takeRequests();
    const tgt = all.filter(r => r.action === 'enhance-context-targets');
    h.window.__zusagePluginRequests.push(...all.filter(r => r.action !== 'enhance-context-targets'));
    assert.ok(tgt.length >= 1, 'a targets query is pending');
    tgt.forEach(r => h.respond(r.requestId, targets));
    return tgt;
  }
  return { window, body, inject, boot, tick, buildComposer, payload, takeRequests, respond, enhOf, coordAttach, timers, candidates: panes, document, bridge, ofAction, respondTargets, addStore };
}
const clickButton = enh => enh.listeners.get('click')[0]();

/* ---------- A05：两 pane 不同 SID + 唯一 canary，各自只含自己、回填各写各的 composer ---------- */
test('A05e2e: two panes with distinct sids each send only their own canary and write back their own composer', () => {
  const h = harness();
  const uiA = h.buildComposer('workspace-main', 'sess_synth_a', { draft: '甲的草稿', ws: '/synth/ws-a' });
  const uiB = h.buildComposer('workspace-right', 'sess_synth_b', { draft: '乙的草稿', ws: '/synth/ws-b' });
  h.addStore('sess_synth_a', '/synth/ws-a', snapshotA('sess_synth_a'));
  h.addStore('sess_synth_b', '/synth/ws-b', snapshotB('sess_synth_b'));
  h.inject(true); h.boot();
  h.coordAttach(uiA.editor, 'sess_synth_a', 0);
  h.coordAttach(uiB.editor, 'sess_synth_b', 1);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(uiA.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const reqA = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(reqA, 'A sends an enhance request with context');
  assert.ok(reqA.context && reqA.context.state === 'used', 'A collects used history');
  const sA = JSON.stringify(reqA);
  assert.ok(sA.includes('SYNTH_A_VISIBLE'), 'A carries its own canary');
  assert.ok(!sA.includes('SYNTH_B_VISIBLE') && !sA.includes('SYNTH_REMOTE_DENY'), 'A never carries B canary');
  clickButton(h.enhOf(uiB.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const reqB = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(reqB && reqB.context, 'B sends its own context request');
  const sB = JSON.stringify(reqB);
  assert.ok(sB.includes('SYNTH_B_VISIBLE'), 'B carries its own canary');
  assert.ok(!sB.includes('SYNTH_A_VISIBLE'), 'B never carries A canary');
  h.respond(reqA.requestId, { ok: true, text: '甲结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: reqA.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
  assert.equal(uiA.editor.__zuDraft, '甲结果');
  assert.equal(uiB.editor.__zuDraft, '乙的草稿', 'B composer untouched by A write-back');
  h.respond(reqB.requestId, { ok: true, text: '乙结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: reqB.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
  assert.equal(uiB.editor.__zuDraft, '乙结果');
  assert.equal(uiA.editor.__zuDraft, '甲结果', 'A composer untouched by B write-back');
});

/* ---------- A06：同 SID 不同 workspace（owner_ambiguous）与远端 scope ---------- */
test('A06e2e: same sid in two workspaces reads only the exact-identity store; an unregistered workspace reads nothing', () => {
  // 归属按完整可信身份匹配：registry key = "__base__ <本 pane 工作区>" + topic 精确且恰 1 个。另一工作区的同 sid 会话
  // 是不同 scope：既不阻断本 pane，也绝不被读取（合同 §3 第 6 步；矩阵 A06「只匹配完整可信身份」）。
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_a', { draft: '歧义草稿', ws: '/synth/ws-a' });
  const own = h.addStore('sess_synth_a', '/synth/ws-a', snapshotA('sess_synth_a'));
  const other = h.addStore('sess_synth_a', '/synth/ws-other', snapshotB('sess_synth_a'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_synth_a', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req && req.context && req.context.state === 'used', 'own-identity store is used');
  assert.equal(own.getStateCalls, 1, 'own store read exactly once');
  assert.equal(other.getStateCalls, 0, 'other-workspace store never read');
  const body = JSON.stringify(req);
  assert.ok(body.includes('SYNTH_A_VISIBLE') && !body.includes('SYNTH_B_VISIBLE'), 'never the other workspace conversation');
  // 本 pane 工作区在 registry 没有精确登记（0 个匹配）→ owner_ambiguous：默认零请求、零读取
  const h2 = harness();
  const ui2 = h2.buildComposer('workspace-main', 'sess_synth_a', { draft: '未登记工作区', ws: '/synth/ws-missing' });
  const a1 = h2.addStore('sess_synth_a', '/synth/ws-a', snapshotA('sess_synth_a'));
  const a2 = h2.addStore('sess_synth_a', '/synth/ws-other', snapshotB('sess_synth_a'));
  h2.inject(true); h2.boot(); h2.coordAttach(ui2.editor, 'sess_synth_a', 0);
  h2.window.__zusageUpdate(h2.payload()); h2.tick();
  clickButton(h2.enhOf(ui2.wrap));
  h2.respondTargets(h2, TARGETS_OK(true));
  assert.equal(h2.ofAction(h2.takeRequests(), 'prompt-enhance').length, 0, 'no exact identity match: zero enhance requests');
  assert.equal(h2.bridge.getReqs.length, 0, 'store never read');
  assert.equal(a1.getStateCalls + a2.getStateCalls, 0);
  assert.equal(h.bridge.acquireCalls + h2.bridge.acquireCalls, 0);
});

test('A06be2e: remote scope pane never reads the store and sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_remote_a', { draft: '远端草稿', ws: '/synth/ws-a', remote: 'srv-1' });
  h.addStore('sess_remote_a', '/synth/ws-a', snapshotA('sess_remote_a'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_remote_a', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'remote: zero requests');
  assert.equal(h.bridge.getReqs.length, 0, 'remote: store never read');
});

/* ---------- A08：子代理窗格 unavailable，acquire 零调用 ---------- */
test('A08e2e: subagent pane is unavailable and never acquires a store', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_subagent_x1', { draft: '子代理草稿', ws: '/synth/ws-a' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_subagent_x1', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0);
  assert.equal(h.bridge.acquireCalls, 0, 'acquire forbidden');
  assert.equal(h.bridge.getReqs.length, 0, 'store never read for subagent');
});

/* ---------- A10/A11/A16：被替代/流式/失败/reasoning/tool 的 DENY 不在载荷 ---------- */
test('A10/A11/A16e2e: denied rows never reach the payload; only completed visible turns do', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_a', { draft: '按刚才说的改一下', ws: '/synth/ws-a' });
  const store = h.addStore('sess_synth_a', '/synth/ws-a', snapshotA('sess_synth_a'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_synth_a', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req, 'request sent for a qualified snapshot');
  const body = JSON.stringify(req);
  for (const deny of ['SYNTH_REASONING_DENY', 'SYNTH_TOOL_INPUT_DENY', 'SYNTH_TOOL_PATH_DENY', 'SYNTH_PENDING_DENY', 'SYNTH_STREAM_DENY', 'SYNTH_SUMMARY_REF_DENY', 'SYNTH_TITLE_A']) {
    assert.ok(!body.includes(deny), 'payload excludes ' + deny);
  }
  assert.ok(body.includes('SYNTH_A_VISIBLE'), 'completed user text is included');
  assert.ok(body.includes('改成绿色'), 'editRerun completed turn is included');
  assert.equal(store.getStateCalls, 1, 'exactly one getState per click');
  assert.equal(store.offCalls, 1, 'off called exactly once');
  h.respond(req.requestId, { ok: true, text: '结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: req.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
  assert.equal(ui.editor.__zuDraft, '结果');
});

/* ---------- A15：缓存无关——两次点击两次真实读取，快照更新即时生效 ---------- */
test('A15e2e: two clicks re-read the store; no statistics-cache staleness', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_b', { draft: '第一次', ws: '/synth/ws-b' });
  const store = h.addStore('sess_synth_b', '/synth/ws-b', snapshotB('sess_synth_b'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_synth_b', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const r1 = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(r1 && r1.context, 'first click sends context');
  h.respond(r1.requestId, { ok: true, text: '一', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: r1.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
  /* 会话推进：快照换新（seq+内容变化），编辑器草稿恢复后第二次点击 */
  ui.editor.__zuDraft = '第二次';
  store.snap = snapshotB('sess_synth_b');
  store.snap.seq = 13;
  store.snap.rows.window[1].text = 'SYNTH_B_UPDATED 第二版需求';
  store.snap.rows.window[2].text = '第二版回答';
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const r2 = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(r2 && r2.context, 'second click sends context');
  const s2 = JSON.stringify(r2);
  assert.ok(s2.includes('SYNTH_B_UPDATED'), 'second click sees the fresh snapshot (no cache)');
  assert.equal(store.getStateCalls, 2, 'one getState per click, no shared cache');
  h.respond(r2.requestId, { ok: true, text: '二', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: r2.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
});

/* ---------- A17：attachments/conversationQuotes/内部引用不外发；非 http 链接只留 label ---------- */
test('A17e2e: attachments, conversation quotes and non-http link targets never reach the payload', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_quote', { draft: '继续这个', ws: '/synth/ws-q' });
  const snap = {
    sessionId: 'sess_quote', logEpoch: 'e3', seq: 5, meta: {}, control: { phase: 'idle' },
    rows: { totalCount: 4, firstRowId: 1, window: turn({ rid: 1, turn: 'turn-q' }, {
      user: '看下 [设计稿](file:///synth/SYNTH_LINK_TARGET_DENY) 和 ⟦1:old.ts⟧，再加 [官网](https://example.com/synth-ok)。',
      assistant: '设计稿已确认。',
      extra: [row({ rowId: 2, turnId: 'turn-q', kind: 'userInput', origin: 'realUser', text: '带引用的行', conversationQuotes: [{ text: 'SYNTH_QUOTE_DENY 片段', path: '/synth/quote.ts', comment: 'SYNTH_QUOTE_COMMENT_DENY' }], attachments: [{ ref: 'SYNTH_ATTACHMENT_REF_DENY', fileName: 'notes.png', mime: 'image/png', bytes: 1 }], text2: 'ignored' })],
    }) },
  };
  h.addStore('sess_quote', '/synth/ws-q', snap);
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_quote', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req, 'request sent');
  const body = JSON.stringify(req);
  for (const deny of ['SYNTH_LINK_TARGET_DENY', 'SYNTH_QUOTE_DENY', 'SYNTH_QUOTE_COMMENT_DENY', 'SYNTH_ATTACHMENT_REF_DENY', 'file:///synth']) {
    assert.ok(!body.includes(deny), 'payload excludes ' + deny);
  }
  assert.ok(body.includes('设计稿'), 'non-http link keeps only its label');
  assert.ok(body.includes('https://example.com/synth-ok'), 'http link target stays (user-visible text)');
  assert.ok(body.includes('［1:old.ts］'), 'historical placeholder brackets are neutralized');
  assert.ok(!body.includes('⟦'), 'no raw placeholder tokens from history');
  h.respond(req.requestId, { ok: true, text: '结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: req.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
});

/* ---------- B01：预算从旧舍弃整轮；B06：预算不足零历史 ---------- */
test('B01e2e: budget drops whole oldest turns first and marks truncated/budget', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_budget', { draft: '预算改写', ws: '/synth/ws-budget' });
  const rows = [];
  for (let i = 0; i < 5; i++) rows.push(...turn({ rid: 10 + i * 10, turn: 'turn-b' + i }, { user: 'U' + i + 'x'.repeat(560), assistant: 'A' + i + 'y'.repeat(560) }));
  h.addStore('sess_budget', '/synth/ws-budget', { sessionId: 'sess_budget', logEpoch: 'e', seq: 1, meta: {}, control: { phase: 'idle' }, rows: { totalCount: rows.length, firstRowId: rows[0].rowId, window: rows } });
  h.inject(CTX_VIEW({ maxChars: 4000, turns: 5 })); h.boot(); h.coordAttach(ui.editor, 'sess_budget', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true, { maxChars: 4000 }));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req && req.context, 'request carries reduced context');
  // 每轮 1124 字符（用户 562 + 助手 562）：最新 3 轮 3372 ≤ 4000，第 4 轮 4496 > 4000 → 整轮纳入止于 3 轮，不向更旧找替代
  assert.equal(req.context.messages.length, 6, 'exactly 3 whole turns kept (chars budget)');
  assert.equal(req.context.actualTurns, 3);
  assert.equal(req.context.state, 'used');
  assert.equal(req.context.truncated, true, 'budget truncation flagged');
  assert.equal(req.context.reason, 'budget', 'used+truncated requires reason budget');
  assert.ok(!JSON.stringify(req).includes('U0x') && !JSON.stringify(req).includes('U1x'), 'oldest turns dropped first');
  assert.ok(JSON.stringify(req).includes('U4x') && JSON.stringify(req).includes('U2x'), 'newest turns kept');
  h.respond(req.requestId, { ok: true, text: '预算结果', contextMeta: { state: 'used', requestedTurns: 5, actualTurns: 3, messageCount: 6, contextChars: req.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: true } });
  assert.equal(ui.editor.__zuDraft, '预算结果');
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /上下文超出预算，已减少历史/);   // used + 截断未取满 → budget 档
});

test('B06e2e: an oversized newest turn sends the draft shape with zero history', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_big', { draft: '超大轮', ws: '/synth/ws-big' });
  // 最新轮自身超预算且保不住双方有意义内容：用户正文 3000 > floor(4000×0.6)=2400 → budget_exhausted、0 历史（合同 §2 第 6 条）
  const big = 'B'.repeat(3000), bigA = 'A'.repeat(3000);
  h.addStore('sess_big', '/synth/ws-big', { sessionId: 'sess_big', logEpoch: 'e', seq: 1, meta: {}, control: { phase: 'idle' },
    rows: { totalCount: 3, firstRowId: 1, window: turn({ rid: 1, turn: 'turn-big' }, { user: big, assistant: bigA }) } });
  h.inject(CTX_VIEW({ maxChars: 4000 })); h.boot(); h.coordAttach(ui.editor, 'sess_big', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true, { maxChars: 4000 }));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req, 'draft-shaped request still sent');
  assert.equal(req.context, undefined, 'budget_exhausted sends zero history');
  assert.ok(!JSON.stringify(req).includes(big) && !JSON.stringify(req).includes(bigA), 'oversized history never leaks');
  h.respond(req.requestId, { ok: true, text: '草稿结果' });
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /上下文超出预算，本次仅增强草稿/);
});

/* ---------- B08：历史 ⟦1:old.ts⟧ 中性化（并入 A17 之外单锁一轮） ---------- */
test('B08e2e: historical placeholder brackets are neutralized to fullwidth brackets', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_ph', { draft: '处理 ⟦1:new.ts⟧', ws: '/synth/ws-ph' });
  h.addStore('sess_ph', '/synth/ws-ph', { sessionId: 'sess_ph', logEpoch: 'e', seq: 1, meta: {}, control: { phase: 'idle' },
    rows: { totalCount: 3, firstRowId: 1, window: turn({ rid: 1, turn: 'turn-ph' }, { user: '旧的引用 ⟦1:old.ts⟧ 与 ⟦2:x⟧', assistant: '好' }) } });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_ph', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req && req.context, 'request sent');
  const body = JSON.stringify(req);
  assert.ok(body.includes('［1:old.ts］'), 'history placeholder neutralized');
  assert.ok(!body.includes('⟦1:old.ts⟧'), 'raw token never sent');
  h.respond(req.requestId, { ok: true, text: '保留 ⟦1:new.ts⟧', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: req.context.messages.reduce((n, m) => n + m.content.length, 0), truncated: false } });
  assert.equal(ui.editor.__zuDraft, '保留 ⟦1:new.ts⟧', 'current-draft mention survives via the mention channel');
});

/* ---------- D05：旧主进程（无 enhanceContext 视图）——零桥调用、旧形状 ---------- */
test('D05e2e: without the enhanceContext view the legacy path never touches the bridge', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_a', { draft: '旧主进程', ws: '/synth/ws-a' });
  h.addStore('sess_synth_a', '/synth/ws-a', snapshotA('sess_synth_a'));
  h.inject(null); h.boot(); h.coordAttach(ui.editor, 'sess_synth_a', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  const all = h.takeRequests();
  assert.equal(all.filter(r => r.action === 'enhance-context-targets').length, 0, 'no targets query on old main');
  const req = all.filter(r => r.action === 'prompt-enhance')[0];
  assert.ok(req, 'legacy enhance request sent');
  assert.equal(req.context, undefined, 'no context field');
  assert.equal(h.bridge.diagCalls, 0, 'diagnostics never called');
  assert.equal(h.bridge.getReqs.length, 0, 'store never read');
  h.respond(req.requestId, { ok: true, text: '旧结果' });
  assert.equal(ui.editor.__zuDraft, '旧结果');
});

/* ---------- D08：contextMeta 缺/不等 → 不写回不记历史（真实采集链） ---------- */
test('D08e2e: mismatched contextMeta blocks write-back and history', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_b', { draft: 'meta 草稿', ws: '/synth/ws-b' });
  h.addStore('sess_synth_b', '/synth/ws-b', snapshotB('sess_synth_b'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_synth_b', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  h.respond(req.requestId, { ok: true, text: '不该写回', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 9, messageCount: 2, contextChars: 10, truncated: false } });
  assert.equal(ui.editor.__zuDraft, 'meta 草稿', 'draft untouched');
  assert.equal(ui.editor.setTextCalls, undefined, 'setText never called');
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 0, 'no history recorded');
});

/* ---------- D11：授权对话框期间改草稿 → 零 prompt-enhance 请求 ---------- */
test('D11e2e: editing the draft while the consent dialog is open sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sess_synth_b', { draft: '对话框前的草稿', ws: '/synth/ws-b' });
  h.addStore('sess_synth_b', '/synth/ws-b', snapshotB('sess_synth_b'));
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sess_synth_b', 0);
  h.window.__zusageUpdate(h.payload()); h.tick();
  clickButton(h.enhOf(ui.wrap));
  h.respondTargets(h, TARGETS_OK(false));   // 未授权 → 对话框
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  assert.ok(dlg, 'consent dialog opens');
  ui.editor.__zuDraft = '对话框期间的新编辑';   // D11：授权等待期间草稿变化
  const once = dlg.children[0].children[3].children[1];
  once.listeners.get('click')[0]();
  const all = h.takeRequests();
  assert.equal(all.filter(r => r.action === 'prompt-enhance').length, 0, 'draft changed during await: zero enhance requests');
  assert.equal(all.filter(r => r.action === 'enhance-context-grant').length, 0);
});

/* ---------- C12：设置卡测试区请求带 source:"test" 且无 context（09 分片切片） ---------- */
const { sliceOverlay } = require(path.join(__dirname, 'helpers', 'overlay-extract.cjs'));
const testAreaSource = sliceOverlay('    function canStartEnhanceTest() {', '    function epRisk(', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const epTestSource = sliceOverlay('    var epTest =', '    function epRisk(', { file: 'src/overlay/09-instance-settings-and-notes.js' });
test('C12e2e: the settings test area sends source "test" and never collects context', () => {
  const fields = Object.fromEntries(['draft', 'result', 'empty', 'status', 'run', 'cancel'].map(n => ['.zu-ep-test-' + n, { value: '', textContent: '', hidden: false, disabled: false, classList: { toggle() {} } }]));
  fields['.zu-ep-mode'] = { value: 'default' };
  fields['.zu-ec-toggle'] = { value: '', textContent: '', checked: false, disabled: false };
  const requests = [], callbacks = {}, timers = new Map(); let seq = 0;
  const context = { panel: { querySelector: s => fields[s] },
    state: { pluginUpdate: { enhanceProvider: { capability: 1, available: true, revision: 2, mode: 'default' }, enhanceContext: CTX_VIEW() }, enhanceEnabled: true },
    epSaving: false, epConflict: false, epEditVersion: 0, epCleanVersion: 0, epSavedRevision: 2,
    epValue: s => fields[s] ? fields[s].value : '',
    epForm: () => ({ mode: 'default', source: 'default', providerId: '', baseUrl: '', protocol: '', model: '' }),
    quotaSelection: { providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.3-FlashX' }, readQuotaSelection: () => false, enhanceCurrentScope: () => 'scope', inactive: () => false, L: zh => zh,
    mobileMode: false, enhancePending: null,
    syncEnhanceCtx: () => {},
    pluginRequest(action, opts, cb) { const id2 = cb ? 'r' + (++seq) : ''; requests.push({ action, opts, id: id2 }); if (cb) callbacks[id2] = cb; return id2; },
    forgetPluginRequest() {}, setTimeout(fn) { timers.set(++seq, fn); return seq; }, clearTimeout(id2) { timers.delete(id2); }, Date, JSON };
  vm.runInNewContext(testAreaSource + '\n' + epTestSource + '\nthis.api={state:epTest,start:epTestStart};', context);
  context.api.state.draft = 'SYNTH_TEST_DRAFT';
  context.api.start();
  const req = requests.find(r => r.action === 'prompt-enhance');
  assert.ok(req, 'test request fires');
  assert.equal(req.opts.source, 'test');
  assert.equal(req.opts.context, undefined, 'never carries context');
  assert.ok(!JSON.stringify(req.opts).includes('SYNTH_A'), 'no history canary in test request');
});
