const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

/* v521 会话上下文（issue #553，specs/prompt-enhance.md「会话上下文」）：整 IIFE 行为夹具
 * （overlay-prompt-enhance 同款）+ zuEcCollect/zuEcBridgePresent VM 桩（05 分片归 A03/A04，
 * 本文件只锁渲染端编排）。另含 09 分片切片夹具：会话上下文设置卡（E02）与测试区 source:"test"（C12）。 */

const {
  sliceOverlay,
} = require(path.join(__dirname, 'helpers', 'overlay-extract.cjs'));

test('contract: context click-flow anchors live in the renderer shards', () => {
  assert.match(source, /function enhanceCtxReady\(\)/);
  assert.match(source, /zuEcCollect\(enhanceScopeObj, enhanceSid, \{/);   // 同步采集入参形状
  assert.match(source, /pluginRequest\("enhance-context-targets"/);
  assert.match(source, /pluginRequest\("enhance-context-grant"/);
  assert.match(source, /pluginRequest\("enhance-context-save", \{ policy: values \}/);
  assert.match(source, /res\.contextMeta/);   // 回执 meta 全等校验
  assert.match(source, /meta_missing/);
  assert.match(source, /source: "test"/);   // 测试区请求标记（永不带 context）
  assert.match(source, /zu-ec-toggle/);   // 设置卡
  assert.match(source, /function enhanceCtxTick\(\)/);   // 策略代际变化取消
});

test('contract: enhance-context settings indent and consent button stay legible', () => {
  /* 设置卡的 .zu-ep-field{padding:0} 会盖掉卡片行内边距，子块须自带 padding 才不贴卡缘；
   * 授权对话框直挂 body、不在 .zu-settings 作用域，长 URL 下按钮须 nowrap 才不竖排。 */
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '06-instance-dom-and-styles.js'), 'utf8');
  assert.match(html, /\.zu-settings \.zu-ec-body\{[^}]*padding:12px 14px/);
  assert.match(html, /\.zu-ec-dlg-act\{flex:0 0 auto;white-space:nowrap/);
  /* 历史轮数与上下文长度上限并排：两列自适应网格，窄屏自动落回单列 */
  assert.match(html, /\.zu-settings \.zu-ec-fields\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,240px\),1fr\)\)/);
  assert.match(html, /class="zu-ec-fields"[\s\S]*?zu-ec-turns[\s\S]*?zu-ec-chars/);
  /* 授权管理按钮是状态行伴随操作：文字链接样式，不套表单方框 */
  assert.match(html, /\.zu-settings \.zu-ec-grant-manage\{border:0;background:none/);
  assert.match(html, /text-decoration:underline;text-underline-offset:2px/);
  assert.doesNotMatch(html.slice(html.indexOf('class="zu-ec-grant"'), html.indexOf('class="zu-ec-grant"') + 220), /zu-ep-secondary/);
});

test('contract: authorized state must not stick at "checking consent"', () => {
  /* 授权成功后 revision 变化令缓存 key 失效；若节流窗口内直接返回 null，状态行会永远显示
   * 「授权状态确认中…」。两处协同修复：有查询许可时缓存失效即重查，回包成功后刷新设置页状态行。 */
  const src11 = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '11-instance-toolbar-chips.js'), 'utf8');
  assert.match(src11, /if \(cached && Date\.now\(\) - enhanceCtxTargetsAt <= 30000\) return cached/);
  assert.match(src11, /if \(allowQuery !== true\) return null;[\s\S]{0,260}enhanceCtxTargetsQuery\(null\)/);
  assert.match(src11, /if \(ok && typeof activeSettingsSec === "function" && typeof syncEnhanceCtx === "function"\)/);
  assert.match(src11, /activeSettingsSec\(\) === "enhance-provider"\) syncEnhanceCtx\(\)/);
});

/* ---------- 整 IIFE 行为夹具（overlay-prompt-enhance 同款，另注入 zuEcCollect 桩） ---------- */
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
const SNAP_USED = (over = {}) => Object.assign({ state: 'used', requestedTurns: 3, actualTurns: 1, truncated: false,
  messages: [{ role: 'user', content: '把主按钮改蓝' }, { role: 'assistant', content: '已改蓝。' }], reason: undefined,
  contextChars: 24, contextBytes: 24, scannedRows: 4 }, over);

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
  /* zuEcCollect/zuEcBridgePresent 桩（A03/A04 分片不在本工作树；合同 §3 名字与形状） */
  const collect = { calls: [], ret: null, bridge: true };
  const zuEcCollect = (scope, sid, opts) => { collect.calls.push({ scope, sid, opts }); return collect.ret; };
  const sandbox = vm.createContext({ window, document, console, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' },
    zuEcCollect, zuEcBridgePresent: () => collect.bridge,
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
  /* 集成后 05 分片已在产物里：IIFE 内 zuEcCollect/zuEcBridgePresent 的真声明会遮蔽沙箱桩。本夹具只锁
   * 渲染端编排，故把真声明改名（调用点按名解析落到沙箱桩）；真采集链路由 overlay-enhance-context-collect/
   * -core 与整链端到端用例（overlay-enhance-context-e2e）覆盖。 */
  const executable = source
    .replace(/function zuEcCollect\(/g, 'function zuEcCollect__real(')
    .replace(/function zuEcBridgePresent\(/g, 'function zuEcBridgePresent__real(')
    .replace(/\}\)\(\);\s*$/, 'window.enhanceTest = { instances: function() { return instances; }, state: function() { return state; } };})();');
  function inject(ctxView) { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); window.enhanceTest.state().pluginUpdate = { enhanceEnabled: true, enhanceProvider: { capability: 1, available: true, mode: 'default', revision: 0 } }; if (ctxView !== null) window.enhanceTest.state().pluginUpdate.enhanceContext = CTX_VIEW(ctxView === true ? {} : ctxView); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function tick() { for (const t of [...timers.values()]) if (t.interval && (t.ms === 600 || t.ms === 500)) t.fn(); }
  function buildComposer(pid, sid, { provider = 'account:bigmodel-individual-coding-plan', model = 'GLM-5.3-FlashX', draft = '' } = {}) {
    const pane = body.appendChild(new Element());
    pane.setAttribute('data-testid', 'v4-session-pane-' + pid);
    pane.setAttribute('data-pane-id', pid);
    pane.setAttribute('data-session-id', sid);
    pane.setAttribute('data-zusage-scope-version', '1');
    pane.setAttribute('data-zusage-pane-id', pid);
    pane.setAttribute('data-zusage-workspace-path', '/fixture');
    pane.setAttribute('data-zusage-workspace-identity', '');
    pane.setAttribute('data-zusage-remote-session-id', '');
    pane.sid = sid;
    const card = pane.appendChild(new Element());
    const marker = card.appendChild(new Element('span'));
    marker.setAttribute('data-testid', 'v4-model-config');
    marker.setAttribute('data-provider', provider);
    marker.setAttribute('data-model', model);
    const row = card.appendChild(new Element());
    row.className = 'group/toolbar flex items-end gap-3';
    const wrap = row.appendChild(new Element('span'));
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
    editor.setAttribute('data-zusage-workspace-path', '/fixture');
    editor.setAttribute('data-zusage-workspace-identity', '');
    editor.setAttribute('data-zusage-remote-session-id', '');
    editor.closest = selector => selector === '.chat-composer-input-surface' || selector === '[data-composer-layout]' ? card : null;
    editor.pid = pid; editor.setAttribute('data-session-id', sid);
    editor.__zcodeLexicalInputE2E = {
      getText: () => editor.__zuDraft,
      setText: t => { editor.__zuDraft = String(t); editor.setTextCalls = (editor.setTextCalls || 0) + 1; },
      getEditorState: () => editor.__zuState || null,
      /* 结构化写回桩：与宿主 setEditorState 同语义更新草稿文本（text 节点拼接，引用换回 markdown），
       * 供写回后的读回比对走真实路径 */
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
    return { card, row, wrap, ctxBtn, modelChip, editor, pane, marker };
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
    runPending(timers, 0);
  }
  function coordAttach(el, sid, instIndex = 0) {
    if (!window.enhanceTest) return;
    const inst = window.enhanceTest.instances()[instIndex];
    if (inst) { el.parentElement.parentElement.setAttribute('data-zusage-pane-id', inst.pid); el.setAttribute('data-zusage-pane-id', inst.pid); inst.attach(el, sid); }
  }
  const enhOf = wrap => wrap.children.find(e => e.classList.contains('zu-enhance'));
  const ofAction = (list, action) => list.filter(r => r.action === action);
  /* 完整上下文点击链：点击 → 回 targets → 回增强成功（带 contextMeta） */
  function clickWithContext(h, ui, { snap = SNAP_USED(), meta = true, targets = TARGETS_OK(true), reply } = {}) {
    h.collect.ret = snap;
    const enh = h.enhOf(ui.wrap);
    enh.listeners.get('click')[0]();
    respondTargets(h, targets);
    const sent = ofAction(h.takeRequests(), 'prompt-enhance');
    assert.equal(sent.length, 1, 'enhance request sent after targets');
    const okMeta = meta === true ? { state: snap.state, requestedTurns: snap.requestedTurns, actualTurns: snap.actualTurns, messageCount: snap.messages.length, contextChars: snap.contextChars, truncated: !!snap.truncated, route: 'primary' } : meta;
    h.respond(sent[0].requestId, reply || { ok: true, text: '增强后的草稿', contextMeta: okMeta, usage: { total_tokens: 12 } });
    return sent[0];
  }
  return { window, body, inject, boot, tick, buildComposer, payload, takeRequests, respond, enhOf, coordAttach, timers, candidates: panes, document, collect, ofAction };
}

function runPending(timers, ms) {
  for (const [n, t] of [...timers]) if (!t.interval && t.ms === ms) { timers.delete(n); t.fn(); }
}
const clickButton = enh => enh.listeners.get('click')[0]();
/* 真实广播入口：主进程 pushPluginState 推整帧插件状态 → window.__zusagePluginUpdate → 各实例 syncUpdate（→ enhanceCtxTick）。
 * 直接改 state 再对账并不会驱动 enhanceCtxTick（第三轮变异审查 M16/M20 存活的盲区），广播类用例一律走这里。 */
function broadcastContext(h, view, extra) {
  const cur = h.window.enhanceTest.state().pluginUpdate || {};
  h.window.__zusagePluginUpdate(Object.assign({}, cur, extra || {}, { enhanceContext: view }));
}
/* targets 查询应答：悬停节流查询与点击查询共用队列，全部应答（代际门丢弃无关回调） */
function respondTargets(h, targets) {
  const all = h.takeRequests();
  const tgt = all.filter(r => r.action === 'enhance-context-targets');
  h.window.__zusagePluginRequests.push(...all.filter(r => r.action !== 'enhance-context-targets'));   // 其余请求放回，不吞并发在途
  assert.ok(tgt.length >= 1, 'a targets query is pending');
  tgt.forEach(r => h.respond(r.requestId, targets));
  return tgt;
}

/* ---------- A01：上下文关闭/旧主进程 —— 0 次采集，请求无 context，行为与现状等价 ---------- */
test('A01: context off collects nothing and the request carries no context field', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '帮我改写这句话' });
  h.inject(CTX_VIEW({ enabled: false })); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  const enh = h.enhOf(ui.wrap);
  assert.equal(enh.getAttribute('aria-label'), '仅当前草稿');   // off 文案（合同 §6）
  clickButton(enh);
  assert.equal(h.collect.calls.length, 0);
  const reqs = h.ofAction(h.takeRequests(), 'prompt-enhance');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].context, undefined);
  assert.equal(reqs[0].source, 'chat');   // 新事实：聊天请求恒带来源标记
  assert.equal(reqs[0].text, '帮我改写这句话');
  h.respond(reqs[0].requestId, { ok: true, text: '改写好了' });
  assert.equal(ui.editor.__zuDraft, '改写好了');
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add');
  assert.equal(hist.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(hist[0].record.context)), { mode: 'draft', state: 'disabled', requestedTurns: 0, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false });
});

/* E04（集成修正）：空闲对账不得产生任何 enhance-context-targets 轮询——授权文案的查询只在悬停/聚焦入口
 * 与设置卡可见时按 30s 节流发出。旧实现对账拍每 30s 自动重发一次 IPC（每个 pane 实例一路）。 */
test('E04: idle reconcile ticks never poll enhance-context-targets; focus triggers one throttled query', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '继续' });
  h.inject(CTX_VIEW()); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  const enh = h.enhOf(ui.wrap);
  assert.ok(enh, 'enhance button mounted');
  for (let i = 0; i < 60; i++) h.tick();   // 60 拍重对账（约 36 秒的 600ms 心跳）
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-context-targets').length, 0, 'idle ticks must not query targets');
  assert.equal(enh.getAttribute('aria-label'), '上下文感知 · 最近 3 轮');   // 无有效缓存时不冒充「待授权」
  try { (enh.listeners.get('focus') || [])[0](); } catch (e) { /* 悬停卡外壳不在本夹具范围：只验查询 */ }
  const first = h.ofAction(h.takeRequests(), 'enhance-context-targets');
  assert.equal(first.length, 1, 'focus entry issues exactly one targets query');
  h.respond(first[0].requestId, TARGETS_OK(false));   // 未授权 → 文案转「历史发送待授权」
  for (let i = 0; i < 60; i++) h.tick();
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-context-targets').length, 0, '30s 节流窗内重对账不重发');
  assert.equal(enh.getAttribute('aria-label'), '历史发送待授权');
  h.window.enhanceTest.state().pluginUpdate.enhanceContext = CTX_VIEW({ revision: 'rev2', grantCount: 1 });   // 策略代际变化（他窗授权）
  h.tick();
  assert.equal(enh.getAttribute('aria-label'), '上下文感知 · 最近 3 轮', '策略代际变化后旧授权缓存立即失效');
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-context-targets').length, 0, '代际失效也不自动重查（下次悬停/聚焦才查）');
});

test('A01b: old main without the enhanceContext view keeps the legacy label and draft-only path', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '旧主进程草稿' });
  h.inject(null); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  const enh = h.enhOf(ui.wrap);
  assert.equal(enh.getAttribute('aria-label'), '增强提示词');   // 无视图完全现状（含文案）
  clickButton(enh);
  assert.equal(h.collect.calls.length, 0);
  const reqs = h.ofAction(h.takeRequests(), 'prompt-enhance');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].context, undefined);
  h.respond(reqs[0].requestId, { ok: true, text: '好了' });
  assert.equal(ui.editor.__zuDraft, '好了');
});

test('A01c: capability 0 shows the unsupported label and never collects', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '草稿' });
  h.inject(CTX_VIEW({ capability: 0 })); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  const enh = h.enhOf(ui.wrap);
  assert.equal(enh.getAttribute('aria-label'), '上下文增强需更新或重启后可用');
  clickButton(enh);
  assert.equal(h.collect.calls.length, 0);
  const all = h.takeRequests();
  assert.equal(all.filter(r => r.action === 'enhance-context-targets').length, 0);
  const reqs = all.filter(r => r.action === 'prompt-enhance');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].context, undefined);
  h.respond(reqs[0].requestId, { ok: true, text: '好了' });
  assert.equal(ui.editor.__zuDraft, '好了');
});

/* ---------- A02：draft pane —— scope 对象传入、draftSession:true，空历史走旧形状 ---------- */
test('A02: draft pane passes its own scope with draftSession and empty history stays draft-shaped', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'draft', { draft: '新会话的草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'draft');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = { state: 'empty', requestedTurns: 3, actualTurns: 0, truncated: false, reason: 'draft_session', messages: [], contextChars: 0, contextBytes: 0, scannedRows: 0 };
  const enh = h.enhOf(ui.wrap);
  assert.match(enh.getAttribute('aria-label'), /上下文感知 · 最近 3 轮/);
  clickButton(enh);
  respondTargets(h, TARGETS_OK(true));
  assert.equal(h.collect.calls.length, 1);
  const call = h.collect.calls[0];
  assert.equal(call.sid, 'draft');
  assert.equal(call.opts.draftSession, true);
  assert.equal(call.opts.requestedTurns, 3);
  assert.ok(call.scope && call.scope.sid === 'draft' && call.scope.workspacePath === '/fixture', 'scope object is passed through');
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(req.context, undefined);   // 空历史：旧形状请求
  h.respond(req.requestId, { ok: true, text: '增强好了' });
  assert.equal(ui.editor.__zuDraft, '增强好了');
  assert.match(enh.getAttribute('aria-label'), /无可用历史，本次仅增强草稿/);   // note empty（4s 自愈）
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.equal(hist.record.context.mode, 'draft');
  assert.equal(hist.record.context.state, 'empty');
  assert.equal(hist.record.context.requestedTurns, 3);
});

/* ---------- used 快照成功链 + 回执 meta 全等 ---------- */
test('context flow sends the collected payload and records context history on matched meta', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '按刚才说的改一下' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  const enh = h.enhOf(ui.wrap);
  clickButton(enh);
  assert.equal(enh.getAttribute('aria-label'), '正在读取当前会话…');   // collecting 子态
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(enh.getAttribute('aria-label'), '正在增强…');   // sending 子态
  assert.deepEqual(JSON.parse(JSON.stringify(req.context)), { version: 1, requestedTurns: 3, state: 'used', actualTurns: 1, truncated: false, messages: [{ role: 'user', content: '把主按钮改蓝' }, { role: 'assistant', content: '已改蓝。' }] });
  assert.equal(req.source, 'chat');
  assert.equal(req.contextRevision, 'rev1');
  assert.equal(req.capacityTokens, 200000);
  h.respond(req.requestId, { ok: true, text: '改写结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false, route: 'primary' } });
  assert.equal(ui.editor.__zuDraft, '改写结果');
  assert.match(enh.getAttribute('aria-label'), /已结合 1 轮上下文/);
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.deepEqual(JSON.parse(JSON.stringify(hist.record.context)), { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false });
});

/* ---------- A04/A15：unavailable —— 默认零请求；allowFallback 才走旧形状且载荷零历史 canary ---------- */
test('A04: unavailable collection sends nothing by default and shows the honest note', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = { state: 'unavailable', requestedTurns: 3, actualTurns: 0, truncated: false, reason: 'store_missing', messages: [], contextChars: 0, contextBytes: 0, scannedRows: 0 };
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  assert.equal(h.collect.calls.length, 1);
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'no enhance request without fallback allowance');
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /无法确认近期上下文，本次未发送历史/);
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 0);
  // 提示 4s 自愈后必须回到 idle：隔离实例真机验收缺陷 #2——settleIdle 未重置相位，提示消失后按钮按残留的
  // "enhancing" 重新进入忙态「增强中…」，且点击被 settled 门忽略，只能刷新恢复。假时钟推进到提示过期再断言。
  runPending(h.timers, 4000);
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-label'), '上下文感知 · 最近 3 轮', 'note expiry returns to the idle label, never back to busy');
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-busy'), 'false');
  h.collect.ret = SNAP_USED();   // 下一次点击必须能重新发起（旧实现被 settled 门吞掉）
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  assert.equal(h.collect.calls.length, 2, 'a later click starts a fresh flow after the note');
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 1);
});

test('A15: allowFallback sends the legacy draft shape and never leaks history canaries', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '只发草稿' });
  h.inject(CTX_VIEW({ allowFallback: true })); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = { state: 'unavailable', requestedTurns: 3, actualTurns: 0, truncated: false, reason: 'bridge_missing', messages: [{ role: 'user', content: 'canary-secret-history' }], contextChars: 9, contextBytes: 9, scannedRows: 1 };
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(req.context, undefined);
  assert.equal(req.text, '只发草稿');
  assert.ok(!JSON.stringify(req).includes('canary'), 'no history canary in the payload');
  h.respond(req.requestId, { ok: true, text: '完成' });
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /本次仅增强草稿，未使用历史/);
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.equal(hist.record.context.state, 'fallback');
});

/* ---------- A05：两实例不同 SID —— 各自只采集自己的 scope ---------- */
test('A05: two panes with different sids each collect exactly their own scope', () => {
  const h = harness();
  const uiA = h.buildComposer('workspace-main', 'sid_main', { draft: '甲的草稿' });
  const uiB = h.buildComposer('workspace-right', 'sid_other', { draft: '乙的草稿' });
  h.inject(true); h.boot();
  h.coordAttach(uiA.editor, 'sid_main', 0);
  h.coordAttach(uiB.editor, 'sid_other', 1);
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(uiA.wrap));
  respondTargets(h, TARGETS_OK(true));
  clickButton(h.enhOf(uiB.wrap));
  respondTargets(h, TARGETS_OK(true));
  assert.equal(h.collect.calls.length, 2);
  assert.equal(h.collect.calls.map(c => c.sid).join('|'), 'sid_main|sid_other');
  assert.ok(h.collect.calls.every(c => c.scope && (c.scope.sid === c.sid)), 'each collect gets its own scope object');
  const reqs = h.ofAction(h.takeRequests(), 'prompt-enhance');
  assert.equal(reqs.map(r => r.text).join('|'), '甲的草稿|乙的草稿');
  h.respond(reqs[0].requestId, { ok: true, text: '甲结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(uiA.editor.__zuDraft, '甲结果');
  assert.equal(uiB.editor.__zuDraft, '乙的草稿');
});

/* ---------- C01：primary 未授权 → 授权对话框三分支 ---------- */
test('C01: unauthorized primary opens the consent dialog; cancel sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '待授权草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  assert.ok(dlg, 'consent dialog opens');
  assert.match(dlg.children[0].children[0].textContent, /发送近期会话上下文/);
  const dlgRows = dlg.children[0].children[2].children;
  assert.ok(dlgRows.length >= 1, 'targets listed');
  assert.match(dlgRows[0].children[1].textContent, /未授权/);
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'no enhance before consent');
  const cancel = dlg.children[0].children[3].children[0];
  cancel.listeners.get('click')[0]();
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'cancel → zero requests');
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-context-grant').length, 0);
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-busy'), 'false', 'back to idle');
});

test('C01b: draft-just-this-once sends the legacy shape after consent decline', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '只发这次' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  const once = dlg.children[0].children[3].children[1];
  once.listeners.get('click')[0]();
  const onceAll = h.takeRequests();
  assert.equal(onceAll.filter(r => r.action === 'enhance-context-grant').length, 0);
  const req = onceAll.filter(r => r.action === 'prompt-enhance')[0];
  assert.equal(req.context, undefined);   // 旧形状
  h.respond(req.requestId, { ok: true, text: '完成' });
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /本次仅增强草稿，未使用历史/);
});

test('C01c: authorize-and-enhance grants first, then sends the context request', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '授权后发送' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  const grant = dlg.children[0].children[3].children[2];
  grant.listeners.get('click')[0]();
  const grantReq = h.ofAction(h.takeRequests(), 'enhance-context-grant')[0];
  assert.equal(grantReq.revoke, false);
  assert.equal(grantReq.providerId, 'account:bigmodel-individual-coding-plan');
  assert.equal(grantReq.url, undefined, 'grant actions never carry URLs');
  assert.equal(h.takeRequests().filter(r => r.action === 'prompt-enhance').length, 0, 'enhance waits for the grant receipt');
  // 真实时序（第二轮审查 MAJOR）：授权写入必然推高策略 revision（哈希含 grants），主进程先广播新视图再回执。
  // 旧实现拿点击时的 rev1 比对，「授权并增强」恒判「会话或草稿已变化」零发送；旧用例用固定 rev1 的存根掩盖了它。
  const pushed = CTX_VIEW({ revision: 'rev2', grantCount: 1 });
  broadcastContext(h, pushed);                                           // 广播先到：本次授权在途，enhanceCtxTick 不得自取消
  h.tick();
  assert.equal(h.takeRequests().filter(r => r.action === 'prompt-enhance').length, 0, 'still waits for the grant receipt');
  assert.doesNotMatch(h.enhOf(ui.wrap).getAttribute('aria-label'), /已变化|已撤销/, 'own grant broadcast must not cancel the flow');
  h.respond(grantReq.requestId, { ok: true, context: pushed, targets: TARGETS_OK(true).targets });
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req.context && req.context.state === 'used');
  assert.equal(req.contextRevision, 'rev2', 'payload carries the post-grant policy revision (main rejects stale revisions)');
  h.respond(req.requestId, { ok: true, text: '授权增强结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '授权增强结果');
  assert.equal(h.window.__zusageDiag && h.window.__zusageDiag.pluginResultErr, undefined, 'no swallowed handler error on the happy path');
});

test('consent: a foreign policy change during the grant wait cancels with changed and sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '授权期间被改' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  dlg.children[0].children[3].children[2].listeners.get('click')[0]();
  const grantReq = h.ofAction(h.takeRequests(), 'enhance-context-grant')[0];
  // 等待期间另一窗口又改了策略：当前视图（rev9）已不是本次授权的结果（rev2）；授权在途时 tick 只延后、不自取消，由回执门判定
  broadcastContext(h, CTX_VIEW({ revision: 'rev9', grantCount: 1, turns: 5 }));
  h.tick();
  assert.doesNotMatch(h.enhOf(ui.wrap).getAttribute('aria-label'), /已变化|已撤销/, 'deferred until the grant receipt');
  h.respond(grantReq.requestId, { ok: true, context: CTX_VIEW({ revision: 'rev2', grantCount: 1 }), targets: TARGETS_OK(true).targets });
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'foreign change: zero enhance requests');
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /会话或草稿已变化/);
  // 等待期间策略被关闭 → revoked
  const h2 = harness();
  const ui2 = h2.buildComposer('workspace-main', 'sid_main', { draft: '授权期间被关' });
  h2.inject(true); h2.boot(); h2.coordAttach(ui2.editor, 'sid_main');
  h2.window.__zusageUpdate(h2.payload()); h2.tick();
  h2.collect.ret = SNAP_USED();
  clickButton(h2.enhOf(ui2.wrap));
  respondTargets(h2, TARGETS_OK(false));
  h2.body.children.find(e => e.classList.contains('zu-compact-dlg')).children[0].children[3].children[2].listeners.get('click')[0]();
  const grantReq2 = h2.ofAction(h2.takeRequests(), 'enhance-context-grant')[0];
  const offView = CTX_VIEW({ revision: 'rev7', enabled: false, grantCount: 1 });
  broadcastContext(h2, offView);
  h2.tick();
  h2.respond(grantReq2.requestId, { ok: true, context: CTX_VIEW({ revision: 'rev2', grantCount: 1 }), targets: TARGETS_OK(true).targets });   // 回执与当前视图代际不同且策略已关 → revoked（先于代际比对）
  assert.equal(h2.ofAction(h2.takeRequests(), 'prompt-enhance').length, 0, 'disabled during grant: zero enhance requests');
  assert.match(h2.enhOf(ui2.wrap).getAttribute('aria-label'), /上下文授权已撤销/);
});

/* 回执先于广播（推送被去重/窗口节流而晚到）：当前视图仍是本次流程起点的代际 → 以回执为准；迟到的同一视图广播不取消在途、不重发 */
test('consent: a grant receipt arriving before the broadcast still proceeds and the late broadcast is a no-op', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '回执先到' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  h.body.children.find(e => e.classList.contains('zu-compact-dlg')).children[0].children[3].children[2].listeners.get('click')[0]();
  const grantReq = h.ofAction(h.takeRequests(), 'enhance-context-grant')[0];
  const receipt = CTX_VIEW({ revision: 'rev2', grantCount: 1 });
  h.respond(grantReq.requestId, { ok: true, context: receipt, targets: TARGETS_OK(true).targets });   // 广播还没到
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.ok(req && req.context && req.context.state === 'used', 'receipt alone is sufficient');
  assert.equal(req.contextRevision, 'rev2', 'payload carries the post-grant revision');
  broadcastContext(h, receipt);   // 迟到的广播
  const after = h.takeRequests();
  assert.equal(after.filter(r => r.action === 'prompt-enhance-cancel').length, 0, 'late broadcast of the same view must not cancel');
  assert.equal(after.filter(r => r.action === 'prompt-enhance').length, 0, 'and must not resend');
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-busy'), 'true', 'request still in flight');
  h.respond(req.requestId, { ok: true, text: '回执先到结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '回执先到结果');
});

/* 第三轮审查 MINOR：75s 兜底必须结算——超时后才到的授权回执不得再触发发送 */
test('consent: the 75s fallback settles the flow, so a late grant receipt sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '超时后迟到' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  h.body.children.find(e => e.classList.contains('zu-compact-dlg')).children[0].children[3].children[2].listeners.get('click')[0]();
  const grantReq = h.ofAction(h.takeRequests(), 'enhance-context-grant')[0];
  runPending(h.timers, 75000);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /增强超时/);
  assert.equal(h.body.children.filter(e => e.classList.contains('zu-compact-dlg')).length, 0, 'dialog closed by the timeout');
  const receipt = CTX_VIEW({ revision: 'rev2', grantCount: 1 });
  broadcastContext(h, receipt);
  h.respond(grantReq.requestId, { ok: true, context: receipt, targets: TARGETS_OK(true).targets });
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'late grant receipt after the timeout sends nothing');
  assert.equal(h.collect.calls.length, 0, 'no collection after the timeout');
  // 结果分发器会吞掉回调异常（FATAL.pluginResultErr）：必须是被 settled 门拦下，而不是回调里撞到已清空的在途状态崩掉
  assert.equal(h.window.__zusageDiag && h.window.__zusageDiag.pluginResultErr, undefined, 'late receipt is dropped by the gate, not a crashed handler');
  assert.doesNotMatch(h.enhOf(ui.wrap).getAttribute('aria-label'), /已变化|已撤销/);
  runPending(h.timers, 4000);   // 警示 4s 自愈
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-label'), '上下文感知 · 最近 3 轮', 'back to idle, never stuck busy');
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-busy'), 'false');
});

/* 第二轮变异审查 M15：revalidated() 的编辑器快照比对（发送前门）——文本不变但编辑器结构变了，零发送 */
test('consent: editor structure changed (same text) during the dialog sends nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '结构变了' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(false));
  const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
  ui.editor.__zuState = { root: { children: [{ type: 'paragraph', children: [{ type: 'text', text: '结构变了' }, { type: 'prompt-mention', markdown: '@x', text: 'x' }] }] } };   // getText 仍等于草稿，结构不同
  dlg.children[0].children[3].children[1].listeners.get('click')[0]();   // 仅本次仅草稿
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, 'structure change during await: zero enhance requests');
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /会话或草稿已变化/);
});

/* ---------- D08：回执缺/不等 meta → 不写回、不记历史、note meta_missing ---------- */
test('D08: missing or mismatched contextMeta blocks write-back and history', () => {
  for (const [name, replyMeta] of Object.entries({ missing: undefined, mismatch: { state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 2, contextChars: 24, truncated: false } })) {
    const h = harness();
    const ui = h.buildComposer('workspace-main', 'sid_main', { draft: 'meta 校验草稿' });
    h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
    h.window.__zusageUpdate(h.payload()); h.tick();
    const req = (() => { h.collect.ret = SNAP_USED(); clickButton(h.enhOf(ui.wrap));
      respondTargets(h, TARGETS_OK(true));
      return h.ofAction(h.takeRequests(), 'prompt-enhance')[0]; })();
    h.respond(req.requestId, replyMeta === undefined ? { ok: true, text: '不该写入' } : { ok: true, text: '不该写入', contextMeta: replyMeta });
    assert.equal(ui.editor.__zuDraft, 'meta 校验草稿', name + ': draft untouched');
    assert.equal(ui.editor.setTextCalls || 0, 0, name);
    assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 0, name + ': no history');
    assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /增强回执缺少上下文确认/, name);
  }
});

/* ---------- D09/D10：采集中取消；R1 取消后 R2 正常，R1 迟到回包不闩死 ---------- */
test('D09: cancelling during collection invalidates the pending targets callback', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '采集即取消' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  const tgt = h.ofAction(h.takeRequests(), 'enhance-context-targets');
  clickButton(h.enhOf(ui.wrap));   // 采集中再点 = 取消
  assert.equal(h.enhOf(ui.wrap).getAttribute('aria-busy'), 'false');
  tgt.forEach(r => h.respond(r.requestId, TARGETS_OK(true)));   // 迟到的 targets：不触发请求
  assert.equal(h.collect.calls.length, 0);
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0);
});

test('D10: R1 cancelled mid-flight, R2 completes, a late R1 reply never applies', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '竞态草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const r1 = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  clickButton(h.enhOf(ui.wrap));   // 发送中再点 = 取消
  const cancels = h.ofAction(h.takeRequests(), 'prompt-enhance-cancel');
  assert.equal(cancels.length, 1);
  assert.equal(cancels[0].requestId, r1.requestId);
  clickButton(h.enhOf(ui.wrap));   // R2
  respondTargets(h, TARGETS_OK(true));
  const r2 = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.notEqual(r2.requestId, r1.requestId);
  h.respond(r2.requestId, { ok: true, text: 'R2 结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, 'R2 结果');
  h.respond(r1.requestId, { ok: true, text: 'R1 迟到', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, 'R2 结果', 'late R1 reply is dropped by the identity gate');
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 1, 'exactly one success record');
});

/* ---------- D11：授权对话框期间改草稿/切会话 → changed 零发送 ---------- */
test('D11: draft edited or session switched while the consent dialog is open blocks the send', () => {
  for (const [name, mutate] of Object.entries({
    'draft edited': ui => { ui.editor.__zuDraft = '对话框期间的新草稿'; },
    'session switched': ui => { ui.editor.setAttribute('data-session-id', 'sid_moved'); ui.pane.setAttribute('data-session-id', 'sid_moved'); },
  })) {
    const h = harness();
    const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '对话框草稿' });
    h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
    h.window.__zusageUpdate(h.payload()); h.tick();
    h.collect.ret = SNAP_USED();
    clickButton(h.enhOf(ui.wrap));
    respondTargets(h, TARGETS_OK(false));
    const dlg = h.body.children.find(e => e.classList.contains('zu-compact-dlg'));
    mutate(ui);
    const grant = dlg.children[0].children[3].children[2];
    grant.listeners.get('click')[0]();
    const grantReq = h.ofAction(h.takeRequests(), 'enhance-context-grant')[0];
    h.respond(grantReq.requestId, { ok: true, context: CTX_VIEW({ grantCount: 1 }), targets: TARGETS_OK(true).targets });
    assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0, name + ': zero enhance after identity change');
    assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /会话或草稿已变化/, name);
  }
});

/* ---------- D14：草稿文字相同但编辑器 JSON 变了 → 不覆盖 ---------- */
test('D14: same text with changed editor JSON is never overwritten', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '同文异构' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  ui.editor.__zuState = '{"root":{"children":[{"type":"paragraph","children":[]}]}';   // 结构变了、文本没变
  h.respond(req.requestId, { ok: true, text: '不该写入', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '同文异构');
  assert.equal(ui.editor.setTextCalls || 0, 0);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /草稿已变化/);
});

/* ---------- D15/D16：含引用草稿在上下文链上的占位符行为 ---------- */
test('D15: mention drafts send placeholder text with context and write back structured nodes', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '按刚才说的改' });
  ui.editor.__zuState = { root: { children: [{ type: 'paragraph', children: [
    { text: '按刚才说的改', type: 'text', detail: 0, format: 0, mode: 'normal', style: '', version: 1 },
    { type: 'prompt-mention', text: 'notes.md', markdown: '@notes.md', data: { path: '/secret/notes.md' }, version: 1 },
  ] }] } };
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(req.text.includes('\u27e61:notes.md\u27e7'), true, 'placeholder text sent');
  assert.ok(!JSON.stringify(req).includes('/secret/notes.md'), 'mention paths never leave');
  assert.ok(req.context, 'context still attached');
  h.respond(req.requestId, { ok: true, text: '参照刚才的要求改写 \u27e61:notes.md\u27e7', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.setTextCalls || 0, 0);
  assert.equal(ui.editor.setJsonCalls, 1, 'structured write-back used');
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.equal(hist.record.enhancedText, '参照刚才的要求改写 @notes.md');
  assert.deepEqual(hist.record.context.mode, 'context');
});

test('D16: a reply that drops a mention placeholder is rejected on the context path too', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '带引用草稿' });
  ui.editor.__zuState = { root: { children: [{ type: 'paragraph', children: [
    { text: '带引用草稿', type: 'text', detail: 0, format: 0, mode: 'normal', style: '', version: 1 },
    { type: 'prompt-mention', text: 'notes.md', markdown: '@notes.md', data: {}, version: 1 },
  ] }] } };
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  h.respond(req.requestId, { ok: true, text: '引用丢了', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.setJsonCalls || 0, 0);
  assert.equal(ui.editor.setTextCalls || 0, 0);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /引用未被完整保留/);
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 0);
});

/* ---------- D17：CRLF 归一 + 读回确认后才记成功 ---------- */
test('D17: CRLF in the reply is normalized on read-back and history records after confirmation', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '换行草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  h.respond(req.requestId, { ok: true, text: '第一行\r\n第二行', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '第一行\r\n第二行');   // setText 原样写入
  assert.equal(ui.editor.setTextCalls, 1);
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add');
  assert.equal(hist.length, 1, 'history only after the read-back confirm');
  assert.equal(hist[0].record.enhancedText, '第一行\r\n第二行');
  assert.equal(hist[0].record.context.state, 'used');
});

/* ---------- D18：空/仅思考回包 → 不回填不记成功 ---------- */
test('D18: empty completions fail with the warn phase and record nothing', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '空回包草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  h.respond(req.requestId, { ok: false, kind: 'empty' });
  assert.equal(ui.editor.__zuDraft, '空回包草稿');
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /模型返回为空/);
  assert.equal(h.ofAction(h.takeRequests(), 'enhance-history-add').length, 0);
});

/* ---------- revision 变化取消（revoked/changed） ---------- */
test('revision change cancels the in-flight context request with revoked when disabled', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '代际变化草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  h.window.enhanceTest.state().pluginUpdate.enhanceContext = CTX_VIEW({ enabled: false, revision: 'rev2', grantCount: 0 });
  h.window.enhanceTest.instances()[0].syncUpdate();
  const cancels = h.ofAction(h.takeRequests(), 'prompt-enhance-cancel');
  assert.equal(cancels.length, 1);
  assert.equal(cancels[0].requestId, req.requestId);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /上下文授权已撤销/);
  h.respond(req.requestId, { ok: true, text: '迟到回包不写', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '代际变化草稿');
});

test('revision bump with the policy still enabled cancels with changed', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '代际草稿二' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  h.ofAction(h.takeRequests(), 'prompt-enhance');
  h.window.enhanceTest.state().pluginUpdate.enhanceContext = CTX_VIEW({ turns: 5, revision: 'rev3', grantCount: 1 });
  h.window.enhanceTest.instances()[0].syncUpdate();
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance-cancel').length, 1);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /会话或草稿已变化/);
});

/* ---------- partial 快照：reason 只带 window_truncated，note limited ---------- */
test('partial snapshots carry window_truncated reason and note limited on success', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '部分历史' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED({ state: 'partial', actualTurns: 1, truncated: true, reason: 'window_truncated', messages: SNAP_USED().messages });
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(req.context.reason, 'window_truncated');
  h.respond(req.requestId, { ok: true, text: '部分结果', contextMeta: { state: 'partial', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: true } });
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /已结合 1 轮（部分历史不可用）/);
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.equal(hist.record.context.state, 'partial');
});

/* ---------- budget_exhausted：旧形状 + budget_none note + disabled canary ---------- */
test('budget_exhausted sends the draft shape and never leaks the oversized history', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '预算草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = { state: 'budget_exhausted', requestedTurns: 3, actualTurns: 0, truncated: true, reason: 'budget', messages: [], contextChars: 0, contextBytes: 0, scannedRows: 8 };
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance')[0];
  assert.equal(req.context, undefined);
  h.respond(req.requestId, { ok: true, text: '预算完成' });
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /上下文超出预算，本次仅增强草稿/);
  const hist = h.ofAction(h.takeRequests(), 'enhance-history-add')[0];
  assert.equal(hist.record.context.state, 'budget_exhausted');
  assert.ok(!JSON.stringify(hist[0] && hist[0].opts || hist).includes('canary'), 'no canary');
});

/* ---------- custom 模式：请求形状 revision/source/context，无 capacityTokens ---------- */
test('custom saved mode sends prompt-enhance-v2 with context and without capacityTokens', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '自定义模式草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.enhanceTest.state().pluginUpdate.enhanceProvider = { capability: 1, available: true, mode: 'custom', revision: 7, providerId: 'my-relay', model: 'glm-4.7', baseUrl: 'https://relay.test' };
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.ret = SNAP_USED();
  clickButton(h.enhOf(ui.wrap));
  const tgt = h.takeRequests().filter(r => r.action === 'enhance-context-targets');
  assert.equal(tgt[0].providerId, undefined, 'custom mode resolves targets from saved config');
  tgt.forEach(r => h.respond(r.requestId, TARGETS_OK(true)));
  const req = h.ofAction(h.takeRequests(), 'prompt-enhance-v2')[0];
  assert.equal(req.revision, 7);
  assert.equal(req.source, 'chat');
  assert.equal(req.capacityTokens, undefined);
  assert.ok(req.context);
  h.respond(req.requestId, { ok: true, text: '自定义结果', contextMeta: { state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 24, truncated: false } });
  assert.equal(ui.editor.__zuDraft, '自定义结果');
});

/* ---------- 桥缺失：采集判 unavailable（合同 §6：桥缺失不算「不支持」） ---------- */
test('missing conversation bridge is unavailable at click time, not unsupported', () => {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', { draft: '无桥草稿' });
  h.inject(true); h.boot(); h.coordAttach(ui.editor, 'sid_main');
  h.window.__zusageUpdate(h.payload()); h.tick();
  h.collect.bridge = false;
  h.collect.ret = { state: 'unavailable', requestedTurns: 3, actualTurns: 0, truncated: false, reason: 'bridge_missing', messages: [], contextChars: 0, contextBytes: 0, scannedRows: 0 };
  clickButton(h.enhOf(ui.wrap));
  respondTargets(h, TARGETS_OK(true));
  assert.equal(h.collect.calls.length, 1, 'collect is still attempted');
  assert.equal(h.ofAction(h.takeRequests(), 'prompt-enhance').length, 0);
  assert.match(h.enhOf(ui.wrap).getAttribute('aria-label'), /无法确认近期上下文/);
});

/* ---------- 09 分片切片：会话上下文设置卡（E02）与测试区（C12） ---------- */
const settings = fs.readFileSync(path.join(__dirname, '..', 'src/overlay/09-instance-settings-and-notes.js'), 'utf8');
const ecSource = sliceOverlay('    function canStartEnhanceTest() {', '    function epRisk(', { file: 'src/overlay/09-instance-settings-and-notes.js' });
function settingsHarness() {
  const fields = {};
  for (const name of ['toggle', 'turns', 'chars', 'fallback', 'grant-manage', 'grant-state', 'status']) {
    fields['.zu-ec-' + name] = { value: '', textContent: '', checked: false, disabled: false, hidden: true, classList: { toggle() {}, contains() { return false; } } };
  }
  fields['.zu-ec-body'] = { value: '', textContent: '', hidden: true };
  const requests = [], feedback = [], timers = new Map(); let seq = 0;
  const context = {
    panel: { querySelector: s => fields[s] },
    state: { pluginUpdate: { enhanceProvider: { capability: 1, available: true, mode: 'default', revision: 0 }, enhanceContext: CTX_VIEW() }, enhanceEnabled: true },
    L: zh => zh, inactive: () => false, stale: () => false, instances: [],
    showSettingsFeedback: (err) => feedback.push(err),
    pluginRequest(action, opts, cb) { const id2 = cb ? 'q' + (++seq) : ''; requests.push({ action, opts, id: id2 }); if (cb) context.callbacks[id2] = cb; return id2; },
    forgetPluginRequest() {},
    callbacks: {},
    setTimeout: (fn, ms) => { timers.set(++seq, fn); return seq; }, clearTimeout: id2 => timers.delete(id2),
    mobileMode: false, Date, JSON,
  };
  vm.runInNewContext(ecSource + '\nthis.api={sync:syncEnhanceCtx,toggle:ecToggleChanged,change:ecValueChanged,view:ecView,usable:ecUsable};', context);
  return { fields, requests, callbacks: context.callbacks, timers, feedback, api: context.api, context };
}

test('E02: the context settings card toggles save immediately with pending lock and rollback', () => {
  const h = settingsHarness();
  h.api.sync();
  assert.equal(h.fields['.zu-ec-toggle'].checked, true);
  assert.equal(h.fields['.zu-ec-toggle'].disabled, false);
  assert.equal(h.fields['.zu-ec-turns'].value, '3');
  assert.equal(h.fields['.zu-ec-chars'].value, '12000');
  h.fields['.zu-ec-toggle'].checked = false;
  h.api.toggle(h.fields['.zu-ec-toggle']);
  const save = h.requests.find(r => r.action === 'enhance-context-save');
  assert.ok(save, 'toggle change saves immediately');
  assert.deepEqual(save.opts.policy.enabled, false);
  assert.equal(h.fields['.zu-ec-toggle'].disabled, true, 'controls lock while pending');
  assert.equal(h.fields['.zu-ec-turns'].disabled, true, 'sub controls lock too');
  h.callbacks[save.id]({ ok: true, context: CTX_VIEW({ enabled: false }) });
  assert.equal(h.fields['.zu-ec-toggle'].checked, false, 'confirmed value applied');
  assert.equal(h.fields['.zu-ec-toggle'].disabled, false, 'pending released');
});

test('E02b: a failed save rolls back to the last confirmed values with error feedback', () => {
  const h = settingsHarness();
  h.fields['.zu-ec-turns'].value = '10';
  h.api.change();
  const save = h.requests.find(r => r.action === 'enhance-context-save');
  assert.equal(save.opts.policy.turns, 10);
  assert.match(h.fields['.zu-ec-grant-state'].textContent, /保存结果待确认/);
  h.callbacks[save.id]({ ok: false, error: 'invalid' });
  assert.equal(h.fields['.zu-ec-turns'].value, '3', 'rolled back to the confirmed turns');
  assert.equal(h.fields['.zu-ec-toggle'].disabled, false, 'pending released after failure');
});

test('E02c: selectors and fallback save their full policy; pending blocks a second change', () => {
  const h = settingsHarness();
  h.fields['.zu-ec-chars'].value = '8000';
  h.fields['.zu-ec-fallback'].checked = true;
  h.api.change();
  const save = h.requests[0];
  assert.equal(save.opts.policy.enabled, true);
  assert.equal(save.opts.policy.turns, 3);
  assert.equal(save.opts.policy.maxChars, 8000);
  assert.equal(save.opts.policy.allowFallback, true);
  h.fields['.zu-ec-turns'].value = '10';
  h.api.change();   // pending 期间第二次变更被拒
  assert.equal(h.requests.length, 1, 'no second save while pending');
});

test('E02d: the card disables without a usable view or when the main toggle is off', () => {
  const h = settingsHarness();
  h.context.state.pluginUpdate.enhanceContext = CTX_VIEW({ capability: 0 });
  h.api.sync();
  assert.equal(h.api.usable(), false);
  assert.equal(h.fields['.zu-ec-toggle'].disabled, true);
  assert.match(h.fields['.zu-ec-status'].textContent, /需更新或重启/);
  h.context.state.pluginUpdate.enhanceContext = CTX_VIEW();
  h.context.state.enhanceEnabled = false;
  h.api.sync();
  assert.equal(h.fields['.zu-ec-toggle'].disabled, true, 'main enhance off disables the card');
  assert.match(h.fields['.zu-ec-status'].textContent, /已关闭/);
});

/* C12：测试区请求带 source:"test" 且永不带 context（即使全局上下文已开启） */
const testAreaSource = sliceOverlay('    function canStartEnhanceTest() {', '    function epRisk(', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const epTestSource = sliceOverlay('    var epTest =', '    function epRisk(', { file: 'src/overlay/09-instance-settings-and-notes.js' });
function testAreaHarness() {
  const fields = Object.fromEntries(['draft', 'result', 'empty', 'status', 'run', 'cancel'].map(n => ['.zu-ep-test-' + n, { value: '', textContent: '', hidden: false, disabled: false, classList: { toggles: [], toggle(c, on) { this.toggles.push([c, on]); } } }]));
  fields['.zu-ep-mode'] = { value: 'default' };
  fields['.zu-ec-toggle'] = { value: '', textContent: '', checked: false, disabled: false };
  const requests = [], callbacks = {}, timers = new Map(); let seq = 0;
  const context = { panel: { querySelector: s => fields[s] },
    state: { pluginUpdate: { enhanceProvider: { capability: 1, available: true, revision: 2, mode: 'default' }, enhanceContext: CTX_VIEW() }, enhanceEnabled: true },
    epSaving: false, epConflict: false, epEditVersion: 0, epCleanVersion: 0, epSavedRevision: 2,
    epValue: s => fields[s] ? fields[s].value : '',
    epForm: () => ({ mode: 'default', source: 'default', providerId: '', baseUrl: '', protocol: '', model: '' }),
    quotaSelection: { providerId: 'p1', modelId: 'm1' }, readQuotaSelection: () => false, enhanceCurrentScope: () => 'scope', inactive: () => false, L: zh => zh,
    mobileMode: false, enhancePending: null,
    syncEnhanceCtx: () => {},
    pluginRequest(action, opts, cb) { const id2 = cb ? 'r' + (++seq) : ''; requests.push({ action, opts, id: id2 }); if (cb) callbacks[id2] = cb; return id2; },
    forgetPluginRequest() {}, setTimeout(fn) { timers.set(++seq, fn); return seq; }, clearTimeout(id2) { timers.delete(id2); }, Date, JSON };
  vm.runInNewContext(testAreaSource + '\n' + epTestSource + '\nthis.api={start:epTestStart,stop:epTestStop,state:epTest,render:epTestRender};', context);
  return { fields, requests, callbacks, api: context.api };
}
test('C12: the settings test sends source "test" and never carries context', () => {
  const h = testAreaHarness();
  h.api.state.draft = '测试草稿';
  h.api.start();
  const req = h.requests.find(r => r.action === 'prompt-enhance');
  assert.ok(req, 'test request fires');
  assert.equal(req.opts.source, 'test');
  assert.equal(req.opts.context, undefined);
  assert.equal(req.opts.providerId, 'p1');
  assert.equal(req.opts.modelId, 'm1');
  h.callbacks[req.id]({ ok: true, text: '测试结果' });
  assert.match(h.fields['.zu-ep-test-status'].textContent, /测试成功/);
  /* 切片沙箱无 enhanceHistoryAdd（typeof 守卫跳过）：测试记录恒草稿档由主进程白名单保证
   * （source==="test" 恒省略 record.context），此处锁请求标记与成功路径。 */
  assert.equal(h.requests.filter(r => r.action === 'prompt-enhance-v2').length, 0);
});
