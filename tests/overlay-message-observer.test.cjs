const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* F-01（perf-lag-reduction.md（git 历史） 规则 22、23、25）行为级回归：两个 500ms 全文档扫描改消息流观察、
 * 桥心跳自适应 setTimeout 链、切回可见的 50ms 与 150ms 时隙。
 *
 * 夹具：完整跑 turn-stats.js + overlay.js（VM 同上下文），最小 DOM 复刻 ZCode 4.0 实测结构——
 * shell[data-pane-id] > root[data-session-id] > timeline[data-testid="v4-timeline"] > turn 单元与 composer，
 * MutationObserver 桩登记 observe 目标并可由用例投递 addedNodes，定时器是带假时钟的真实到期队列
 * （interval 与 timeout 同一张表，advance 按到期时刻依次执行），断言全部落在可观测副作用上：
 * 定时器表、观察器连接态、文档级查询日志、统计行与速率行绑定、store 注册表探测次数。
 * 00 分片的跨分片契约（createVisibleInterval、onVisibilityResume、zuVisibilityCleanup）在沙箱里注入替身。 */

const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');
const turnStatsSource = fs.readFileSync(path.join(__dirname, '..', 'turn-stats.js'), 'utf8');

const TL_SEL = '[data-testid="v4-timeline"]';
/* 旧全文档扫描用到的选择器：观察态与关闭态不得再在 document 级出现。 */
const DOC_SCAN_SELS = ['blockquote strong', 'blockquote p, blockquote, p', 'section[data-turn-id]',
  '[data-v4-turn-unit][data-turn-id]', '[data-zusage-deterministic]'];

const MAINS = [];   // per-harness reset in harness()
function camel(attribute) { return attribute.replace(/-(.)/g, (_, c) => c.toUpperCase()); }
function datasetKey(attribute) { return attribute.startsWith('data-') ? camel(attribute.slice(5)) : null; }
/* 最小选择器匹配：标签、.class、[attr]、[attr="v"]、[attr^="v"] 的复合，后代组合与逗号列表。 */
function matchSimple(el, sel) {
  const m = /^([a-z]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/.exec(sel);
  if (!m) return false;
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const parts = m[2].match(/\.[\w-]+|\[[^\]]+\]/g) || [];
  return parts.every((p) => {
    if (p[0] === '.') return String(el.className || '').split(/\s+/).includes(p.slice(1));
    const q = /^\[\s*([\w-]+)\s*(?:(\^?=)\s*"([^"]*)"\s*)?\]$/.exec(p);
    if (!q) return false;
    const v = el.getAttribute(q[1]);
    if (v === null) return false;
    if (!q[2]) return true;
    return q[2] === '=' ? v === q[3] : v.startsWith(q[3]);
  });
}
function matchAlt(el, alt) {
  const parts = alt.split(/\s+/).filter(Boolean);
  if (!parts.length || !matchSimple(el, parts[parts.length - 1])) return false;
  let node = el;
  for (let i = parts.length - 2; i >= 0; i--) {
    node = node.parentElement;
    while (node && !matchSimple(node, parts[i])) node = node.parentElement;
    if (!node) return false;
  }
  return true;
}
function matches(el, selector) {
  for (const alt of String(selector).split(',')) if (matchAlt(el, alt.trim())) return true;
  return false;
}

class Element {
  constructor(tag = 'div') {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null;
    this.dataset = {}; this.attrs = {}; this.style = {}; this.className = ''; this.id = ''; this._text = '';
    this.innerHTML = '';
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this._lazy = new Map();
    const classes = new Set();
    this.classList = {
      contains: k => classes.has(k),
      add: (k) => { classes.add(k); this.className = [...classes].join(' '); },
      remove: (k) => { classes.delete(k); this.className = [...classes].join(' '); },
      toggle: (k, on) => { if (on) classes.add(k); else classes.delete(k); this.className = [...classes].join(' '); },
    };
  }
  get textContent() { return this._text + this.children.map(c => (c.nodeType === 1 ? c.textContent : '')).join(''); }
  set textContent(v) { this._text = String(v); }
  setAttribute(name, value) {
    const key = datasetKey(name);
    if (key) this.dataset[key] = String(value); else this.attrs[name] = String(value);
  }
  getAttribute(name) {
    const key = datasetKey(name);
    if (key) return key in this.dataset ? this.dataset[key] : null;
    return name in this.attrs ? this.attrs[name] : null;
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  removeAttribute(name) {
    const key = datasetKey(name);
    if (key) delete this.dataset[key]; else delete this.attrs[name];
  }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  count(type) { return (this.listeners.get(type) || []).length; }
  appendChild(el) { if (el.parentElement) el.remove(); this.children.push(el); el.parentElement = this; return el; }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    if (el.parentElement) el.remove();
    const idx = this.children.indexOf(ref);
    this.children.splice(idx, 0, el); el.parentElement = this; return el;
  }
  get nextSibling() {
    const p = this.parentElement;
    return p ? (p.children[p.children.indexOf(this) + 1] || null) : null;
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this);
    this.parentElement = null;
  }
  contains(el) { for (let p = el; p; p = p.parentElement) if (p === this) return true; return false; }
  matches(selector) { return matches(this, selector); }
  closest(selector) { for (let p = this; p; p = p.parentElement) if (matches(p, selector)) return p; return null; }
  collect(selector, out) {
    for (const child of this.children) {
      if (matches(child, selector)) out.push(child);
      child.collect(selector, out);
    }
    return out;
  }
  querySelectorAll(selector) { return this.collect(selector, []); }
  querySelector(selector) {
    if (selector === '.zu-live') {
      /* 实时段不在 children 树（render 走 innerHTML 串）：从 innerHTML 回放（同 overlay-bridge 夹具）。 */
      const m = this.innerHTML.match(/class="(zu-live[^"]*)"[^>]*>([\s\S]*?)<\/span><\/span><\/span>/);
      if (m) {
        if (!this.__liveEl) {
          this.__liveEl = new Element('span');
          let liveHtml = '';
          Object.defineProperty(this.__liveEl, 'innerHTML', {
            set: (v) => { liveHtml = String(v); this.__liveEl.textContent = liveHtml.replace(/<[^>]*>/g, ''); },
            get: () => liveHtml,
          });
        }
        this.__liveEl.className = m[1];
        this.__liveEl.textContent = m[2].replace(/<[^>]*>/g, '');
        return this.__liveEl;
      }
      return null;
    }
    const hit = this.querySelectorAll(selector)[0];
    if (hit) return hit;
    // 无值与带值属性选择器按真实 DOM 语义 miss 判定返回 null（确定性历史行扫描、容器定位都依赖 miss）
    if (/^\[[\w-]+(?:[\^$]?="[^"]*")?\]$/.test(selector.trim())) return null;
    // 面板内部控件等未建树查询：惰性创建保持实例装配可运行（与 overlay-bridge、lifecycle 夹具一致）
    if (!this._lazy.has(selector)) this._lazy.set(selector, new Element('div'));
    if (selector === '.zu-main' && MAINS.push) MAINS.push(this._lazy.get(selector));   // the status bar main element (listeners live on it)
    return this._lazy.get(selector);
  }
  get isConnected() {
    let p = this;
    while (p && p.parentElement) p = p.parentElement;
    return !!(p && p.__zuConnectedRoot);
  }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}

function makeStore(snapshot) {
  const subs = new Set();
  return {
    state: snapshot,
    getState() { return this.state === null ? null : { snapshot: this.state, status: 'live' }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    notify() { for (const fn of [...subs]) fn(); },
    off() {},
    set(snapshot) { this.state = snapshot; this.notify(); },
  };
}
const snap = (seq, rows, sessionId = 'sid_a') => ({ sessionId, logEpoch: 'e1', seq, rows: { window: rows } });
const header = (state, extra = {}) => ({ rowId: 1, turnId: 't1', productTurnId: 'pt1', kind: 'turnHeader', state, ...extra });
const text = value => ({ rowId: 2, turnId: 't1', productTurnId: 'pt1', kind: 'assistantText', text: value });
const ROW = () => ({ sid: 'sid_a', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0, last_turn: { total: 5200, requests: 2 }, last: { provider_id: 'account:x', model: 'M', tps: 87.3 } });
const FRAME = () => ({ remote_evidence: false, scope_bindings: {}, recent: [ROW()], session: { sid: 'sid_a', workspace_identity: '' } });

/* harness(opts)：rateLine=answer_rate_line 初值（缺省开）；timeline=是否建 v4 消息流容器；vis=注入 00 分片契约替身；
 * bridge=提供宿主 store 注册表（绑定桥用；未命中时每个心跳拍探测一次注册表，用例以此计心跳任务体的执行次数）。 */
function harness(opts = {}) {
  MAINS.length = 0;
  const clock = { now: 0 };
  const dateBase = Date.now();
  class FixtureDate extends Date { static now() { return dateBase + clock.now; } }
  const window = new Element('window');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800, __zusagePluginState: { rateLine: opts.rateLine !== false } });
  const body = new Element('body');
  body.__zuConnectedRoot = true;
  const textareas = [];
  const log = { docQsa: [], observers: [] };
  const document = new Element('document');
  Object.assign(document, { body, documentElement: new Element('html'), hidden: false,
    createElement: tag => new Element(tag),
    getElementById: () => null,
    addEventListener() {}, removeEventListener() {},
    elementFromPoint: () => null,
  });
  document.querySelectorAll = (selector) => {
    if (selector.startsWith('textarea,')) return textareas;
    log.docQsa.push(selector);
    return body.collect(selector, []);
  };
  const diagSessions = [];
  const h = { clock, beats: 0 };
  if (opts.bridge) {
    window.__zusageConversationDiagnostics = () => { h.beats++; return { keys: diagSessions.map(s => s.key), sessions: diagSessions }; };
    window.__zusageGetExistingConversationStore = (scope) => {
      if (!scope || typeof scope.sessionId !== 'string') return null;
      const entry = diagSessions.find(s => s.topic === 'conversation/' + scope.sessionId && s.key === '__base__ ' + scope.workspacePath);
      return entry && entry.store || null;
    };
  }
  const timers = new Map();
  let id = 0;
  const frames = new Map();
  const timersOf = ms => [...timers.values()].filter(t => t.ms === ms);
  h.intervals = ms => timersOf(ms).filter(t => t.interval);
  h.timeouts = ms => timersOf(ms).filter(t => !t.interval);
  /* 按到期时刻推进假时钟：interval 周期重排，timeout 出队后执行。 */
  h.advance = (ms) => {
    const target = clock.now + ms;
    for (;;) {
      let next = null;
      for (const [n, t] of timers) if (t.at <= target && (!next || t.at < next.t.at)) next = { n, t };
      if (!next) break;
      clock.now = Math.max(clock.now, next.t.at);
      if (next.t.interval) next.t.at += next.t.every; else timers.delete(next.n);
      next.t.fn();
    }
    clock.now = target;
  };
  h.runDue = () => {
    for (const [n, t] of [...timers]) if (!t.interval && t.at <= clock.now && timers.has(n)) { timers.delete(n); t.fn(); }
  };
  const sandbox = vm.createContext({
    window, document, console, innerHeight: 800, innerWidth: 1000,
    Date: FixtureDate,
    location: { href: 'file:///fixture' },
    localStorage: { getItem: () => null, setItem() {} },
    performance: { now: () => clock.now },
    getComputedStyle: () => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: '1', display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms: ms || 0, at: clock.now + (ms || 0), interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, at: clock.now + ms, every: ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: (fn) => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; this.connected = false; this.target = null; this.opts = null; log.observers.push(this); }
      observe(target, o) { this.target = target; this.opts = o; this.connected = true; }
      disconnect() { this.connected = false; }
      deliver(records) { if (this.connected) this.fn(records); }
    },
  });
  /* 00 分片的跨分片契约（createVisibleInterval / onVisibilityResume / zuVisibilityCleanup）在本夹具里是
   * 真实实现：IIFE 内的函数声明会遮蔽沙箱全局，替身拦截不到，所以一律对真实行为断言——补拍登记表经
   * window.msgTest 的 slot / slots / visClean 读取，门控用「隐藏期任务回调不执行」验证。 */
  vm.runInContext(turnStatsSource, sandbox);
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.msgTest = { mode: function () { return zuScanModeCur; },' +
    ' scans: function () { return FATAL.streamScans | 0; }, instances: function () { return instances; },' +
    ' detScope: function () { return zuDetScope; },' +
    /* 让下一次 scanDeterministicLines 抛错一次（只影响那一次调用），用于验证限界集合的释放 */
    ' throwScanOnce: function () { var orig = scanDeterministicLines; scanDeterministicLines = function () { scanDeterministicLines = orig; throw new Error("boom-in-scan"); }; },' +
    ' slots: function () { return visResume.map(function (e) { return e.ms; }); },' +
    ' slot: function (ms) { for (var i = 0; i < visResume.length; i++) if (visResume[i].ms === ms) return visResume[i].fn; return null; },' +
    ' visClean: function () { return visResume.length === 0 && visListener === null; },' +
    /* 替身计数（定点修复用例）：重绑 IIFE 顶层的函数声明绑定——调用点按名解析，换绑后即走包装 */
    ' spyPrune: function () { var n = { calls: 0 }, orig = zuRatePrune; zuRatePrune = function () { n.calls++; return orig.apply(this, arguments); }; return n; },' +
    ' spyDetach: function () { var n = { calls: 0 }, orig = zuTipDetachCheck; zuTipDetachCheck = function () { n.calls++; return orig.apply(this, arguments); }; return n; } };})();');
  const inject = () => { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); };
  /* ZCode 4.0 实测结构：shell 带 pane 标记，会话根带 data-session-id，timeline 在根内，composer 以 sticky 悬浮其内。 */
  const buildPane = (key, withTimeline = true) => {
    const shell = body.appendChild(new Element('div'));
    shell.setAttribute('data-testid', 'v4-pane-shell-' + key); shell.dataset.paneId = key;
    const rootEl = shell.appendChild(new Element('div'));
    rootEl.setAttribute('data-session-id', 'sid_' + key);
    let tl = null;
    const holder = withTimeline ? (tl = rootEl.appendChild(new Element('div')), tl.setAttribute('data-testid', 'v4-timeline'), tl) : rootEl;
    const ta = holder.appendChild(new Element('div')).appendChild(new Element('textarea'));
    textareas.push(ta);
    return { shell, root: rootEl, tl, ta };
  };
  h.streamObserver = tl => log.observers.find(o => o.connected && o.target === tl) || null;
  h.docScans = () => log.docQsa.filter(s => DOC_SCAN_SELS.includes(s));
  h.markDoc = () => { log.docQsa.length = 0; };
  h.slot = (ms) => { const fn = window.msgTest && window.msgTest.slot(ms); return fn || null; };   // 真实登记表（00 分片）里的补拍函数
  h.diagSessions = diagSessions;
  h.window = window; h.body = body; h.document = document; h.timers = timers; h.inject = inject; h.buildPane = buildPane;
  h.sandbox = sandbox;
  h.coordinator = () => { h.runDue(); h.runDue(); };   // 引导定时器 → 协调器派生实例并 attach；随后兑现 0ms 的首挂补扫
  return h;
}
const instancesOf = h => h.window.msgTest.instances();
const turnUnit = (tl, tid) => {
  const unit = tl.appendChild(new Element('div'));
  unit.setAttribute('data-v4-turn-unit', ''); unit.setAttribute('data-turn-id', tid);
  const section = unit.appendChild(new Element('section'));
  section.setAttribute('data-turn-id', tid);
  return { unit, section };
};
const detLines = tl => tl.querySelectorAll('[data-zusage-deterministic]').filter(el => el.tagName === 'BLOCKQUOTE');
const spyScan = (el) => {   // 统计 scanDeterministicLines 是否扫过该 box（每 box 恰一次 querySelector）
  const orig = el.querySelector.bind(el);
  el.__scans = 0;
  el.querySelector = (sel) => { if (sel === '[data-zusage-deterministic]') el.__scans++; return orig(sel); };
};

/* ---------- 规则 23：消息流观察 ---------- */

test('rule 23: answer_rate_line off keeps no observer, no periodic scan and no document-level scan query', () => {
  const h = harness({ rateLine: false, timeline: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  assert.equal(h.streamObserver(p.tl), null, 'no stream observer while the switch is off');
  assert.equal(h.intervals(500).length, 0, 'no 500ms periodic scan timer while the switch is off');
  turnUnit(p.tl, 't1');
  h.advance(60000);
  assert.equal(h.intervals(500).length, 0);
  assert.equal(h.docScans().length, 0, 'no document-level scan query over 60s of fake time');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: with a stream container both 500ms document scans are replaced by one observer per session', () => {
  const h = harness({ timeline: true, vis: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  assert.equal(h.window.msgTest.mode(), 'observer');
  const obs = h.streamObserver(p.tl);
  assert.ok(obs, 'one MutationObserver attached to the session timeline');
  assert.deepEqual({ ...obs.opts }, { childList: true, subtree: true });
  assert.equal(h.intervals(500).length, 0, 'periodic rate-line and deterministic scans are both withdrawn');
  assert.equal(h.docScans().length, 0, 'no document-level scan query once attached');
  h.advance(60000);
  assert.equal(h.docScans().length, 0, 'still none after 60s');
  h.window.__zusageDispose();
  assert.equal(obs.connected, false, 'observer disconnected by disposeOverlay');
  assert.equal(h.timers.size, 0, 'no residual timer after dispose');
  assert.ok(h.window.msgTest.visClean(), 'zuVisibilityCleanup ran from disposeOverlay: no slot entry and no visibilitychange listener left');
});

test('rule 23: addedNodes inside the container drive a scan, throttled 250ms and deduplicated through the WeakSet', () => {
  const h = harness({ timeline: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  const obs = h.streamObserver(p.tl);
  const { unit } = turnUnit(p.tl, 't1');
  const line = unit.appendChild(new Element('p'));
  line.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  const orig = line.querySelectorAll.bind(line);
  let nodeQueries = 0;
  line.querySelectorAll = (sel) => { nodeQueries++; return orig(sel); };
  const scans0 = h.window.msgTest.scans();
  obs.deliver([{ addedNodes: [line] }]);
  h.advance(249);
  assert.equal(line.count('mouseenter'), 0, 'nothing runs before the 250ms throttle window');
  assert.equal(h.window.msgTest.scans(), scans0);
  obs.deliver([{ addedNodes: [line] }]);   // 同一节点重复投递：WeakSet 防重，不再次入队
  h.advance(1);
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'the burst is coalesced into exactly one scan at +250ms');
  assert.equal(line.count('mouseenter'), 1, 'the model-era rate line is bound by the observer-driven scan');
  assert.equal(line.dataset.zusageRateTip, String(h.window.__zusageGen));
  assert.equal(h.docScans().length, 0);
  const seen = nodeQueries;
  assert.equal(seen, 4, 'the duplicate delivery was dropped: exactly one processing (2 box queries + 2 rate-line queries)');
  obs.deliver([{ addedNodes: [line] }]);   // re-delivered after the scan ran
  h.advance(1000);
  assert.equal(nodeQueries, seen, 'a re-delivered node is never processed twice');
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'no new scan for an already-processed node');
  h.window.__zusageDispose();
});

test('rule 23: a burst of addedNodes is merged into one scan per 250ms window', () => {
  const h = harness({ timeline: true });
  const p = h.buildPane('a');
  h.inject();
  h.coordinator();
  const obs = h.streamObserver(p.tl);
  const nodes = [];
  for (let i = 0; i < 6; i++) nodes.push(p.tl.appendChild(new Element('div')));
  const scans0 = h.window.msgTest.scans();
  for (let i = 0; i < 6; i++) { h.advance(40); obs.deliver([{ addedNodes: [nodes[i]] }]); }
  assert.equal(h.window.msgTest.scans(), scans0, 'no scan before the first window elapses');
  h.advance(49);
  assert.equal(h.window.msgTest.scans(), scans0, 'the window counts 250ms from the first delivery (t=40)');
  h.advance(1);
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'six deliveries -> one scan');
  const n7 = p.tl.appendChild(new Element('div'));
  h.advance(100);
  obs.deliver([{ addedNodes: [n7] }]);
  h.advance(249);
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'a new window opens only after the previous scan ran');
  h.advance(1);
  assert.equal(h.window.msgTest.scans(), scans0 + 2);
  h.window.__zusageDispose();
});

test('rule 23: bounded rescans (new turn, 150ms slot) cover only the last 5 turns; a session switch rescans the container once', () => {
  const h = harness({ timeline: true, vis: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  const turns = [];
  for (let i = 0; i < 8; i++) turns.push(turnUnit(p.tl, 't' + i));
  h.streamObserver(p.tl).deliver([{ addedNodes: turns.map(t => t.unit) }]);
  h.advance(250);   // 存量轮经 addedNodes 入队：八轮各处理一次
  turns.forEach(t => spyScan(t.section));
  const slot150 = h.slot(150);
  const slot50 = h.slot(50);
  assert.ok(slot150 && slot50, 'visibility-resume slots registered at 50ms and 150ms (module-level single slot)');
  const expectTail = (why, trigger) => {
    turns.forEach(t => { t.section.__scans = 0; });
    trigger();
    turns.forEach((t, i) => assert.equal(t.section.__scans, i >= 3 ? 1 : 0, why + ': turn ' + i));
  };
  expectTail('150ms slot', () => { slot150(); h.advance(1); });
  expectTail('new turn completed (snapshot frame)', () => {
    h.window.__zusageUpdate({ ...FRAME(), last: { started: 1, ended: 2 } }); h.advance(1);
  });
  /* session switch (same container, new content): the host mounts every turn at once and the addedNodes queue
   * is capped, so the switch records ONE whole-container rescan (still never a document-level query) */
  turns.forEach(t => { t.section.__scans = 0; });
  p.root.setAttribute('data-session-id', 'sid_b');
  h.advance(600);
  turns.forEach((t, i) => assert.equal(t.section.__scans, 1, 'session switch: whole container once, turn ' + i));
  assert.equal(h.docScans().length, 0, 'bounded rescans never fall back to a document-level query');
  h.window.__zusageDispose();
});

test('rule 23: a completed turn gets its deterministic line through the bounded rescan, with no periodic scan', () => {
  const h = harness({ timeline: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  h.window.__zusageUpdate(FRAME());
  const store = makeStore(snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.advance(100);
  assert.ok(instancesOf(h)[0].bridgeInfo().bound, 'bridge bound');
  const obs = h.streamObserver(p.tl);
  const { section } = turnUnit(p.tl, 'pt1');
  obs.deliver([{ addedNodes: [section.parentElement] }]);
  h.advance(250);
  assert.equal(detLines(p.tl).length, 0, 'running turn: no line');
  h.advance(600);
  const scans = h.window.msgTest.scans();
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  h.advance(1);
  assert.equal(detLines(p.tl).length, 1, 'turn-completion notification -> bounded rescan -> line inserted without any periodic tick');
  assert.ok(h.window.msgTest.scans() > scans, 'the line came from an observer-mode scan');
  assert.match(detLines(p.tl)[0].textContent, /^⚡ .*输出 1,000 token/);
  assert.equal(h.intervals(500).length, 0);
  assert.equal(h.docScans().length, 0);
  h.window.__zusageDispose();
});

test("rule 23: rich text arriving for a turn older than the container's last 5 turns still replaces that turn's placeholder", () => {
  /* 合并前审查发现：观察态的补扫只扫各容器末 5 轮；富文本到位时那一轮若已更早，按默认限界扫不到，行会停在
   * 桥接占位文本——而请求侧每个会话只追最新一条未缓存轮，之后不会再有针对它的请求来触发扫描。现把到位的
   * 那一轮并入限界集合再扫（只扫它，不是全文档）。 */
  const h = harness({ timeline: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  h.window.__zusageUpdate(FRAME());
  const store = makeStore(snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.advance(100);
  const obs = h.streamObserver(p.tl);
  const first = turnUnit(p.tl, 'pt1');
  obs.deliver([{ addedNodes: [first.unit] }]);
  h.advance(250);
  h.advance(600);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  h.advance(1);
  assert.equal(detLines(p.tl).length, 1, 'bridge placeholder inserted');
  let reqs = (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text');
  assert.equal(reqs.length, 1, 'one rich-text request for the completed turn');
  assert.equal(reqs[0].sid, 'sid_a');
  const newer = [];
  for (let i = 0; i < 6; i++) newer.push(turnUnit(p.tl, 'n' + i));   // pt1 落到末 5 轮之外
  obs.deliver([{ addedNodes: newer.map(t => t.unit) }]);
  h.advance(250);
  spyScan(first.section);
  h.window.__zusageDeliverTurnText('sid_a', '⚡ RICH-TEXT-FOR-PT1', reqs[0].unitEpoch);
  assert.equal(detLines(p.tl).length, 1, 'turns without statistics still get no line');
  assert.equal(detLines(p.tl)[0].textContent, '⚡ RICH-TEXT-FOR-PT1', 'the arrived turn is rescanned although it is outside the last 5');
  assert.equal(first.section.__scans, 1, 'exactly the arrived turn is scanned (bounded to it)');
  assert.equal(h.window.msgTest.detScope(), null, 'the bounded scope is released after the arrived turn is scanned');
  /* 第二轮审查：限界集合用完必须复位。请求按会话单槽、只追当前活跃轮，所以再来一轮完整流程：新一轮完成时仍是
   * 当前轮（照常拿到请求），随后被更新的轮挤出末 5 轮，富文本才到位——不复位的话这次到位会被上一次的限界
   * 集合挡住，这一轮停在占位文本。 */
  const second = turnUnit(p.tl, 'pt0');
  const row0 = (rowId, kind, extra) => Object.assign({ rowId, turnId: 't0', productTurnId: 'pt0', kind }, extra);
  store.set(snap(4, [row0(11, 'turnHeader', { state: 'running' }), row0(12, 'assistantText', { text: 'p0' })]));   // 与第一轮同款：先 running
  h.advance(100);
  obs.deliver([{ addedNodes: [second.unit] }]);
  h.advance(250);
  store.set(snap(5, [
    row0(11, 'turnHeader', { state: 'completedSuccess', outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }),
    row0(12, 'assistantText', { text: 'p0 done' }),
  ]));
  h.advance(1);
  reqs = (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text');
  assert.equal(reqs.length, 2, 'the next completed turn gets its own rich-text request');
  const newer2 = [];
  for (let i = 0; i < 6; i++) newer2.push(turnUnit(p.tl, 'o' + i));   // pt0 也落到末 5 轮之外
  obs.deliver([{ addedNodes: newer2.map(t => t.unit) }]);
  h.advance(250);
  spyScan(second.section);
  h.window.__zusageDeliverTurnText('sid_a', '⚡ RICH-TEXT-FOR-PT0', reqs[1].unitEpoch);
  assert.equal(detLines(second.unit)[0].textContent, '⚡ RICH-TEXT-FOR-PT0', 'the second older turn is scanned on its own when its rich text arrives');
  assert.equal(second.section.__scans, 1, 'exactly the second arrived turn is scanned');
  assert.equal(first.section.__scans, 1, 'the first turn is not rescanned by the second delivery');
  assert.equal(h.window.msgTest.detScope(), null, 'the bounded scope is released again');
  assert.equal(h.docScans().length, 0);
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: a sub-agent pane is still discovered in observer mode (targeted, event-driven) and gets its turn-text request', () => {
  const h = harness({ timeline: true, vis: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  assert.equal(h.window.msgTest.mode(), 'observer');
  const paneRoot = h.body.appendChild(new Element('div'));
  paneRoot.setAttribute('data-session-id', 'sess_subagent_x1');
  paneRoot.setAttribute('data-zusage-scope-version', '1');
  paneRoot.setAttribute('data-zusage-workspace-path', '/fixture/ws');
  paneRoot.setAttribute('data-zusage-workspace-identity', '');
  paneRoot.setAttribute('data-zusage-remote-session-id', '');
  turnUnit(paneRoot, 'msg_t1');
  turnUnit(paneRoot, 'msg_t2');
  const slot150 = h.slot(150);
  assert.equal(typeof slot150, 'function');
  slot150();   // 切回可见：定向发现子代理窗格根并补扫其末 5 轮
  h.advance(1);
  const reqs = (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text');
  assert.equal(reqs.length, 1, 'only the pane\'s last turn gets a page-turn-ref request');
  assert.equal(reqs[0].sid, 'sess_subagent_x1');
  assert.equal(reqs[0].turnRef, 'msg_t2');
  assert.equal(detLines(paneRoot).length, 0, 'no placeholder before rich text arrives');
  assert.equal(h.docScans().length, 0);
  assert.ok(h.streamObserver(paneRoot), 'the pane root is watched (no timeline inside the pane fixture)');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: a sub-agent pane mounted while the page is visible and idle is discovered by the coordinator tick alone (no frame, no visibility change)', () => {
  /* 合并前审查发现：观察态的定向发现原先只挂在「切到观察态 / 新轮完成 / 切回可见」三个触发点，注册表为空时
   * 巡检定时器也不跑——页面可见且空闲时新开的只读分栏没有任何发现路径，统计行要等下一轮完成才出（基线的
   * 500ms 全文档扫描 1s 内出）。现搭协调器拍（600ms）：只对新窗格立即补扫一次，已发现的窗格不触发扫描。 */
  const h = harness({ timeline: true, vis: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  assert.equal(h.window.msgTest.mode(), 'observer');
  const paneRoot = h.body.appendChild(new Element('div'));
  paneRoot.setAttribute('data-session-id', 'sess_subagent_x1');
  paneRoot.setAttribute('data-zusage-scope-version', '1');
  paneRoot.setAttribute('data-zusage-workspace-path', '/fixture/ws');
  paneRoot.setAttribute('data-zusage-workspace-identity', '');
  paneRoot.setAttribute('data-zusage-remote-session-id', '');
  turnUnit(paneRoot, 'msg_t1');
  turnUnit(paneRoot, 'msg_t2');
  const scans0 = h.window.msgTest.scans();
  h.advance(600);   // 协调器拍：定向发现新窗格，并在下一个宏任务补扫
  h.advance(1);
  assert.ok(h.window.msgTest.scans() > scans0, 'the coordinator tick led to an observer-mode scan of the new pane');
  const reqs = (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text');
  assert.equal(reqs.length, 1, "only the pane's last turn gets a page-turn-ref request");
  assert.equal(reqs[0].sid, 'sess_subagent_x1');
  assert.equal(reqs[0].turnRef, 'msg_t2');
  assert.ok(h.streamObserver(paneRoot), 'the pane root is watched');
  assert.equal(h.docScans().length, 0);
  const scans1 = h.window.msgTest.scans();
  h.advance(1200);   // 后续协调器拍：已发现的窗格不再触发扫描（不等于恢复周期扫描）
  assert.equal(h.window.msgTest.scans(), scans1, 're-discovering a known pane does not schedule a scan');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: a scan caused by another container does not rescan an idle sub-agent pane that the coordinator tick keeps re-discovering', () => {
  /* 第二轮审查发现：协调器每拍重新发现已知窗格时把 rescan 无条件置位，别的容器的新增节点一触发扫描，就顺带把
   * 所有空闲窗格的末 5 轮也扫一遍——不排定时器，却等于周期扫描换了个样子回来。rescan 只在新建 / 换容器时置位。 */
  const h = harness({ timeline: true, vis: true, bridge: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  const paneRoot = h.body.appendChild(new Element('div'));
  paneRoot.setAttribute('data-session-id', 'sess_subagent_x1');
  paneRoot.setAttribute('data-zusage-scope-version', '1');
  paneRoot.setAttribute('data-zusage-workspace-path', '/fixture/ws');
  paneRoot.setAttribute('data-zusage-workspace-identity', '');
  paneRoot.setAttribute('data-zusage-remote-session-id', '');
  const t1 = turnUnit(paneRoot, 'msg_t1'), t2 = turnUnit(paneRoot, 'msg_t2');
  spyScan(t1.section);
  spyScan(t2.section);
  h.advance(600);   // 协调器拍：定向发现新窗格，并在下一个宏任务补扫一次它的末 5 轮
  h.advance(1);
  assert.deepEqual([t1.section.__scans, t2.section.__scans], [1, 1], 'the new pane is scanned once when it is discovered');
  const main = h.streamObserver(p.tl);
  const scans0 = h.window.msgTest.scans();
  for (let round = 0; round < 3; round++) {
    h.advance(600);   // 协调器拍：重新发现已知窗格
    main.deliver([{ addedNodes: [turnUnit(p.tl, 'm' + round).unit] }]);   // 另一个容器来了新节点 → 观察态扫描一次
    h.advance(250);
  }
  assert.equal(h.window.msgTest.scans() - scans0, 3, 'three scans caused by the main container ran');
  assert.deepEqual([t1.section.__scans, t2.section.__scans], [1, 1], 'the idle pane keeps its turn boxes unrescanned');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: a scan that throws inside a stream run still releases the bounded scope', () => {
  /* 限界集合留着的后果比抛错本身大：zuDetScopedBoxes 会一直返回这批旧节点，之后富文本到位时的限界扫描被
   * zuScanDetTurn 开头的守卫挡回、落到旧集合上，新轮的统计行不再更新，直到重载。 */
  const h = harness({ timeline: true, vis: true });
  const p = h.buildPane('a');
  h.inject();
  h.markDoc();
  h.coordinator();
  const obs = h.streamObserver(p.tl);
  obs.deliver([{ addedNodes: [turnUnit(p.tl, 'n0').unit] }]);
  h.window.msgTest.throwScanOnce();
  assert.throws(() => h.advance(250), /boom-in-scan/);
  assert.equal(h.window.msgTest.detScope(), null, 'the bounded scope is released even though the scan threw');
  const scans0 = h.window.msgTest.scans();
  obs.deliver([{ addedNodes: [turnUnit(p.tl, 'n1').unit] }]);
  h.advance(250);
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'stream scans continue after the failed one');
  assert.equal(h.window.msgTest.detScope(), null);
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: without a stream container the 500ms periodic scan stays, gated through createVisibleInterval', () => {
  const h = harness({ timeline: false, vis: true });
  const p = h.buildPane('a', false);
  h.inject();
  h.coordinator();
  assert.equal(h.window.msgTest.mode(), 'fallback');
  assert.equal(h.streamObserver(p.root), null);
  assert.equal(h.intervals(500).length, 2, 'rate-line and deterministic 500ms scans both kept');
  h.markDoc();
  h.advance(500);
  assert.ok(h.docScans().includes('section[data-turn-id]'), 'document-wide deterministic scan still runs each tick');
  h.markDoc();
  h.document.hidden = true;
  h.advance(2000);
  assert.equal(h.docScans().length, 0, 'hidden: the fallback scans are gated (createVisibleInterval) and never run their task');
  h.document.hidden = false;
  h.advance(500);
  assert.ok(h.docScans().length > 0, 'visible again: the fallback scans resume');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: switching the answer_rate_line off withdraws the observer and the periodic scans; on re-arms lazily', () => {
  const h = harness({ timeline: true });
  const p = h.buildPane('a');
  h.inject();
  h.coordinator();
  const obs = h.streamObserver(p.tl);
  assert.ok(obs && obs.connected);
  h.window.__zusagePluginUpdate({ rateLine: false });
  assert.equal(h.window.msgTest.mode(), 'off');
  assert.equal(obs.connected, false, 'observer disconnected on switch-off');
  assert.equal(h.intervals(500).length, 0, 'and no periodic scan takes over');
  turnUnit(p.tl, 't9');
  h.markDoc();
  h.advance(5000);
  assert.equal(h.docScans().length, 0);
  h.window.__zusagePluginUpdate({ rateLine: true });
  h.coordinator();
  h.advance(600);
  assert.equal(h.window.msgTest.mode(), 'observer', 'lazily re-established when switched back on');
  assert.ok(h.streamObserver(p.tl));
  h.window.__zusageDispose();
});

/* ---------- 规则 25：桥心跳自适应（beats=未绑定实例每拍一次的 store 注册表探测） ---------- */

const heartbeatTimeouts = (h, ms) => h.timeouts(ms).filter(t => t.fn.name === "hbTick");

function idleHeartbeat(h) {
  h.buildPane('a');
  h.inject();
  h.coordinator();
  h.window.__zusageUpdate(FRAME());   // 一帧快照：桥状态变化时刻=0，快档自此起算
  h.beats = 0;
}

test('rule 25: active period beats at 100ms, three idle seconds back off to 1000ms', () => {
  const h = harness({ timeline: true, bridge: true });
  idleHeartbeat(h);
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'the heartbeat is a pending 100ms timeout, not an interval');
  assert.equal([...h.timers.values()].filter(t => t.interval && t.ms === 100).length, 0);
  h.advance(1000);
  assert.equal(h.beats, 10, '100ms cadence while the bridge is active');
  h.advance(2000);
  assert.equal(h.beats, 30, 'still fast until the 3s idle window completes');
  h.advance(3000);
  assert.equal(h.beats, 33, 'idle: one beat per second');
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'the pending beat is now the slow 1000ms one');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 25: a new event wakes the backed-off heartbeat within 100ms and restores the fast gear', () => {
  const h = harness({ timeline: true, bridge: true });
  idleHeartbeat(h);
  h.advance(7000);
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'backed off');
  const before = h.beats;
  h.window.__zusageUpdate(FRAME());   // 新快照帧
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'a 100ms beat is armed immediately');
  assert.equal(heartbeatTimeouts(h, 1000).length, 0, 'the slow beat is superseded');
  h.advance(100);
  assert.equal(h.beats - before, 1, 'the beat runs within 100ms');
  const fast = h.beats;
  h.advance(1000);
  assert.equal(h.beats - fast, 10, 'fast gear restored');
  h.window.__zusageDispose();
});

test('rule 25: hidden pauses the chain with zero beats; the 50ms resume slot beats immediately', () => {
  const h = harness({ timeline: true, vis: true, bridge: true });
  idleHeartbeat(h);
  h.advance(300);
  h.document.hidden = true;
  h.advance(1000);
  const paused = h.beats;
  assert.equal(heartbeatTimeouts(h, 100).length + heartbeatTimeouts(h, 1000).length, 0, 'no heartbeat timer armed while hidden');
  h.advance(60000);
  assert.equal(h.beats, paused, 'zero beats during 60s hidden');
  h.window.__zusageUpdate(FRAME());   // 暂停期来事件：保持暂停（规则 21），只为恢复预备快档
  assert.equal(heartbeatTimeouts(h, 100).length + heartbeatTimeouts(h, 1000).length, 0);
  h.document.hidden = false;
  const slot50 = h.slot(50);
  assert.ok(slot50, '50ms slot registered through onVisibilityResume');
  slot50();
  assert.equal(h.beats, paused + 1, 'the resume slot runs one beat immediately');
  const resumed = h.beats;
  h.advance(1000);
  assert.equal(h.beats - resumed, 10, 'back in the fast gear');
  h.window.__zusageDispose();
});

test('rule 25: an open tooltip keeps the heartbeat at 100ms', () => {
  const h = harness({ timeline: true, bridge: true });
  h.buildPane('a');
  const quote = h.body.appendChild(new Element('blockquote'));
  const line = quote.appendChild(new Element('p'));
  line.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  h.inject();
  h.coordinator();
  h.beats = 0;
  h.advance(7000);
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'idle -> slow gear');
  const enter = line.listeners.get('mouseenter');
  assert.ok(enter && enter.length, 'rate line bound by the boot scan');
  enter[0].call(line);
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'tooltip open -> fast beat armed');
  const opened = h.beats;
  h.advance(3000);
  assert.equal(h.beats - opened, 30, '100ms cadence while the tooltip stays open');
  for (const fn of line.listeners.get('mouseleave')) fn.call(line);
  h.advance(6000);
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'closed again -> back off after the idle window');
  h.window.__zusageDispose();
});

test('rule 25: dispose and reinjection leave no heartbeat timer behind', () => {
  const h = harness({ timeline: true, bridge: true });
  h.buildPane('a');
  h.inject();
  h.coordinator();
  assert.equal(heartbeatTimeouts(h, 100).length, 1);
  const old = heartbeatTimeouts(h, 100)[0].fn;
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0, 'dispose clears the chain timer');
  const beats = h.beats;
  h.advance(5000);
  assert.equal(h.beats, beats, 'no beat after dispose');
  h.inject();
  h.coordinator();
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'the new generation arms its own chain');
  assert.notEqual(heartbeatTimeouts(h, 100)[0].fn, old, 'a fresh chain, not the disposed one');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 25: an open bar tooltip keeps the heartbeat at 100ms past the idle window', () => {
  const h = harness({ timeline: true, bridge: true });
  h.buildPane('a');
  h.inject();
  h.coordinator();
  const main = MAINS[MAINS.length - 1];
  assert.ok(main, 'status bar main element');
  const cell = main.appendChild(new Element('div'));
  cell.classList.add('it'); cell.dataset.zuKey = 'turn';
  const focusin = main.listeners.get('focusin');
  assert.ok(focusin && focusin.length, 'focusin handler bound on the bar');
  h.advance(7000);
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'idle -> slow gear');
  /* focusin on a cell runs the real showTipFor path (tip opens); the mini DOM cannot render the tooltip body */
  try { focusin[0].call(main, { target: cell }); } catch (e) { }
  assert.notEqual(cell.getAttribute('aria-describedby'), null, 'showTipFor ran: the tooltip is open');
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'tooltip open -> fast beat armed');
  const opened = h.beats;
  h.advance(6000);   // well past the 3s activity window counted from the open event
  assert.equal(h.beats - opened, 60, 'still one beat per 100ms while the bar tooltip stays open');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

/* ---------- 规则 21/22/23/25 定点修复：心跳链分叉、隐藏中启动、浮层健康检查、修剪次数 ---------- */

test('rule 25: a hide shorter than one slow beat, resumed by the 50ms slot, never forks the heartbeat chain', () => {
  /* zuBridgeWake 直接 hbTick，而 hbTick 首行只清 hbArmed 不清在途定时器：慢档（1000ms 在途拍）下隐藏不足一拍
   * 即恢复，旧慢拍仍在途，两条链并行——10 秒拍数约翻倍（审查复现 38→70），连做 3 次得 4 条链。 */
  const inFlight = h => heartbeatTimeouts(h, 100).length + heartbeatTimeouts(h, 1000).length;
  const tenSeconds = h => { const b = h.beats; h.advance(10000); return h.beats - b; };
  /* 对照：隐藏满一个慢拍（链已暂停）再由 50ms 槽恢复，此后 10 秒的单链拍数。 */
  const ref = harness({ timeline: true, vis: true, bridge: true });
  idleHeartbeat(ref);
  ref.advance(7000);
  ref.document.hidden = true; ref.advance(1000); ref.document.hidden = false;
  ref.slot(50)();
  const single = tenSeconds(ref);
  ref.window.__zusageDispose();
  assert.ok(single > 0 && single < 60, 'harness sanity: single-chain reference counted over 10s, got ' + single);

  const h = harness({ timeline: true, vis: true, bridge: true });
  idleHeartbeat(h);
  h.advance(7000);
  assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'idle: the pending beat is the slow 1000ms one');
  for (let cycle = 1; cycle <= 3; cycle++) {
    h.document.hidden = true;
    h.advance(400);   // shorter than the in-flight slow beat: its timer is still armed when the page is shown again
    h.document.hidden = false;
    h.slot(50)();
    assert.equal(inFlight(h), 1, 'cycle ' + cycle + ': exactly one heartbeat timer in flight right after the resume slot');
    if (cycle < 3) {
      h.advance(5000);   // back to idle: slow gear again, still a single chain
      assert.equal(heartbeatTimeouts(h, 1000).length, 1, 'cycle ' + cycle + ': slow gear again');
      assert.equal(inFlight(h), 1, 'cycle ' + cycle + ': still one chain once idle');
    }
  }
  assert.equal(tenSeconds(h), single, 'three quick hide/resume cycles: the 10s beat count equals the single-chain reference (no fork)');
  assert.equal(inFlight(h), 1, 'one chain left in flight');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 25: a generation booted while hidden is woken by the 50ms slot as soon as the page is visible', () => {
  /* 隐藏中启动：spawn 首拍（hbTick 直调）时 api 尚未赋值（12 分片才建）且隐藏不武装，链一直没起。入口钩子若只在
   * 可见拍内登记，切回可见时 50ms 槽找不到 __zuBridgeWake——没有新帧就 0 拍。 */
  const h = harness({ timeline: true, vis: true, bridge: true });
  h.buildPane('a');
  h.document.hidden = true;
  h.inject();
  h.coordinator();
  const inst = instancesOf(h)[0];
  assert.ok(inst, 'harness sanity: the instance was spawned while hidden');
  assert.equal(heartbeatTimeouts(h, 100).length + heartbeatTimeouts(h, 1000).length, 0, 'hidden boot: no heartbeat timer armed');
  assert.equal(typeof inst.__zuBridgeWake, 'function', 'the 50ms slot entry hook is registered without any visible beat');
  assert.equal(typeof inst.__zuBridgeTouch, 'function', 'the tooltip-open hook likewise');
  h.beats = 0;
  h.document.hidden = false;
  const slot50 = h.slot(50);
  assert.ok(slot50, '50ms slot registered through onVisibilityResume');
  slot50();
  assert.equal(h.beats, 1, 'the resume slot beats immediately');
  h.advance(100);
  assert.ok(h.beats >= 2, 'the chain is running again: ' + h.beats + ' beats within 100ms of becoming visible');
  assert.equal(heartbeatTimeouts(h, 100).length, 1, 'one fast beat armed');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 25: a heartbeat beat that fires while hidden still registers the 50ms slot entry hooks', () => {
  /* hbTick 级守卫：入口钩子的登记先于隐藏判断。整链用例里 mount 首渲染已先登记，区分不出这一处；切片沙箱里
   * api 是沙箱全局，等价于「api 已赋值后的第一个拍落在隐藏期」。 */
  const { sliceOverlay } = require('./helpers/overlay-extract.cjs');
  const hbSource = sliceOverlay('    var ZU_HB_FAST_MS = 100', '    function zuBridgeTurnDone()', { file: 'src/overlay/08-instance-bridge-and-subrate.js' });
  const api = {}, timers = [];
  const ctx = vm.createContext({ api, bridge: { timer: 0 }, perfMs: () => 0, inactive: () => false, bridgeTick() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => { timers.pop(); },
    document: { hidden: true }, console });
  vm.runInContext(hbSource + '\nthis.hbTickNow = hbTick;', ctx);
  ctx.hbTickNow();
  assert.equal(timers.length, 0, 'hidden: the beat neither runs nor re-arms the chain');
  assert.equal(typeof api.__zuBridgeWake, 'function', '__zuBridgeWake registered by the hidden beat');
  assert.equal(typeof api.__zuBridgeTouch, 'function', '__zuBridgeTouch registered by the hidden beat');
});

test('rule 21/22: an open rate tooltip stops re-arming its detach health check while hidden and resumes from the 150ms slot', () => {
  /* zuTipHealthTick 隐藏时原先只跳过检查体、仍每 500ms 重武装。接回路径实测：空容器的补扫没有 root，走不到
   * zuRateScanIn 里的 zuTipHealthArm——由 150ms 槽自己接回（zuResumeStreamRescan）。 */
  const h = harness({ timeline: true, vis: true, bridge: true });
  const p = h.buildPane('a');
  const quote = h.body.appendChild(new Element('blockquote'));
  const line = quote.appendChild(new Element('p'));
  line.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  h.inject();
  h.coordinator();
  const health = () => [...h.timers.values()].filter(t => !t.interval && t.fn && t.fn.name === 'zuTipHealthTick');
  const detach = h.window.msgTest.spyDetach();
  const enter = line.listeners.get('mouseenter');
  assert.ok(enter && enter.length, 'harness sanity: rate line bound by the boot scan');
  enter[0].call(line);
  assert.equal(health().length, 1, 'tooltip open: one 500ms health check armed');
  h.document.hidden = true;
  const detach0 = detach.calls;
  h.advance(60000);   // 60s hidden: the in-flight check fires once and must not re-arm
  assert.equal(health().length, 0, 'hidden: no health-check timer in flight after 60s');
  assert.equal(detach.calls, detach0, 'hidden: the check body never ran');
  h.document.hidden = false;
  const slot150 = h.slot(150);
  assert.ok(slot150, '150ms slot registered through onVisibilityResume');
  slot150();
  assert.equal(health().length, 1, 'visible again: the 150ms slot re-arms the health check while the tooltip is still open');
  h.advance(500);
  assert.equal(detach.calls, detach0 + 1, 'visible again: the check body runs again');
  assert.equal(health().length, 1, 'and keeps re-arming while visible');
  for (const fn of line.listeners.get('mouseleave')) fn.call(line);
  h.advance(500);
  assert.equal(health().length, 0, 'tooltip closed: the chain stops');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: the health chain alone closes an open rate tooltip whose anchor stopped being a rate line (no scan runs)', () => {
  /* 合并前审查发现：速率行 tooltip 的「锚点失效即收起」原先只挂在两次扫描的末尾，而浮层打开期间自武装的健康链
   * 只查其它几种浮层。观察态只有容器里有新增节点才扫描：锚点被移除或文本被改写而又没有新增节点时，速率行
   * tooltip 会一直悬挂（基线 500ms 内收起）。现把该判断并入 zuTipDetachCheck。 */
  const h = harness({ timeline: true, vis: true, bridge: true });
  h.buildPane('a');
  const quote = h.body.appendChild(new Element('blockquote'));
  const line = quote.appendChild(new Element('p'));
  line.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  h.inject();
  h.coordinator();
  h.markDoc();   // 引导期（回退态）的全文档扫描不计：从观察态开始计数
  const rateTip = h.body.children.find(c => String(c.className || '').indexOf('zusage-rate-tip') >= 0);
  assert.ok(rateTip, 'harness sanity: the rate tooltip element exists');
  const shown = () => rateTip.style.display === 'block';
  const enter = line.listeners.get('mouseenter');
  assert.ok(enter && enter.length, 'harness sanity: rate line bound by the boot scan');
  enter[0].call(line);
  assert.ok(shown(), 'tooltip open on hover');
  line.textContent = 'just a plain sentence now';   // 锚点文本被宿主改写：不再是速率行；容器里没有新增节点，不会有扫描
  h.advance(500);
  assert.equal(shown(), false, 'the 500ms health check closes the tooltip without any scan');
  assert.equal(h.docScans().length, 0);
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});

test('rule 23: one stream scan prunes stale rate bindings once, however many nodes were added', () => {
  /* zuRatePrune 是 rateBindings 的整表过滤：原先在 zuRateScanIn 里逐 root 调用，一次扫描新增 N 个节点就是 N × 已绑定行。 */
  const h = harness({ timeline: true });
  const p = h.buildPane('a');
  h.inject();
  h.coordinator();
  h.advance(250);   // 首挂的整容器补扫等一次性定时器全部兑现
  const obs = h.streamObserver(p.tl);
  const nodes = [];
  for (let i = 0; i < 20; i++) nodes.push(p.tl.appendChild(new Element('div')));
  const added = nodes[19].appendChild(new Element('p'));   // 新增节点里的一条速率行：同一次扫描内照常绑定
  added.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  const prune = h.window.msgTest.spyPrune();
  const scans0 = h.window.msgTest.scans();
  obs.deliver([{ addedNodes: nodes }]);
  h.advance(250);
  assert.equal(h.window.msgTest.scans(), scans0 + 1, 'the burst is one scan');
  assert.equal(prune.calls, 1, 'zuRatePrune ran exactly once for 20 added nodes');
  assert.equal(added.count('mouseenter'), 1, 'the rate line inside the added nodes is bound by the same scan');
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0);
});
