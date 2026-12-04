const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
/* 远端徽标的「未同步」警示态（issue #670）：远端查询未成功（remote_missing 且非 stale）时，
 * 条面 ☁ 徽标从「远端」升为「远端未同步」，tooltip 首行通告「下面的 0 不是真实用量」并带原因；
 * 未配置任何远端目标（remote_enabled=false）时补部署/配置指引。成功、远端空数据（remote_empty）、
 * 显示最后成功快照（remote_stale）三种形态保持「远端」原样。夹具与 overlay-stats-error 同款
 * （DOM 桩 + 源码接缝取 tips 与条面 HTML）。 */
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this.queries = new Map(); this.classes = new Set();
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
  removeEventListener(type, fn) { const a = this.listeners.get(type) || []; this.listeners.set(type, a.filter(f => f !== fn)); }
  appendChild(el) { this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {
    if (!ref || !ref.parentElement) return this.appendChild(el);
    if (el.parentElement) el.remove();
    const idx = this.children.indexOf(ref);
    this.children.splice(idx, 0, el); el.parentElement = this; el.isConnected = true; return el;
  }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  matches(sel) { return sel === '.zu-sr-only' && this.classList.contains('zu-sr-only'); }
  querySelector(k) {
    if (k.startsWith('.')) { const all = this.querySelectorAll(k); if (all.length) return all[0]; }
    if (k === '[data-testid="chat-context-usage-trigger"]') {
      for (const c of this.children) {
        if (c.dataset && c.dataset['data-testid'] === 'chat-context-usage-trigger') return c;
        const hit = c.querySelector && c.querySelector(k);
        if (hit) return hit;
      }
      return null;
    }
    if (!this.queries.has(k)) this.queries.set(k, new Element());
    return this.queries.get(k);
  }
  querySelectorAll(sel) {
    if (sel === '[data-testid="v4-model-config"]') {
      return this.children.filter(e => e.getAttribute('data-testid') === 'v4-model-config').concat(
        ...this.children.map(e => e.querySelectorAll(sel)));
    }
    if (sel === 'circle') return this.children.filter(e => e.tagName === 'CIRCLE').concat(
      ...this.children.filter(e => e.querySelectorAll).map(e => e.querySelectorAll(sel)));
    if (sel === '.zu-sr-only') return this.children.filter(e => e.classList.contains('zu-sr-only')).concat(
      ...this.children.filter(e => e.querySelectorAll).map(e => e.querySelectorAll(sel)));
    return [];
  }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  hasAttribute(k) { return k === 'data-pane-id' ? !!this.pid : k === 'data-session-id' ? !!this.sid : Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return k === 'data-pane-id' ? (this.pid || null) : k === 'data-session-id' ? (this.sid || null) : (this.dataset[k] !== undefined ? this.dataset[k] : null); }
  get offsetWidth() { return 200; }
  get offsetHeight() { return 60; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}

const IDENT = 'remote:ssh:host1:22:alice:/work';
function harness({ lang = null, mobile = false } = {}) {
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  window.__zusagePluginState = {};
  const store = new Map();
  if (lang) store.set('zusage3.lang', lang);
  const panes = [];
  const document = new Element();
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => selector.startsWith('textarea,') ? panes : [],
    elementFromPoint: () => panes[0] || body });
  if (mobile) {
    window.__zusageMobileMode = true;
    document.currentScript = { __zusagePlatformApi: { apiVersion: 1, functions: {
      supportsFeature: id => id === 'mobileScriptLink',
      prepareFrame: frame => frame,
      selectView: frame => frame?.mobile ? {
        state: frame.mobile.state, scopeKey: frame.mobile.binding, session: frame.recent[0],
        today: frame.today, mobile: frame.mobile, pickedSid: frame.mine,
      } : null,
      publishPaneDemand() { },
      startLiveSpeed: () => () => { },
      onDisplayPrefsChanged() { },
    } } };
  }
  const timers = new Map(), frames = new Map(); let id = 0;
  const sandbox = vm.createContext({ window, document, console, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    getComputedStyle: () => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: '1', display: 'block', visibility: 'visible' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    performance: { now: () => 0 },   // 冻结 perf 时钟：heavy() 的跳拍门（v349）不吃墙钟，见 tests/test_fixture_portability.py
    requestAnimationFrame: fn => { timers.set(++id, { fn, ms: 0, interval: false }); return id; },
    cancelAnimationFrame: n => { timers.delete(n); frames.delete(n); },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe() { } disconnect() { }
    },
  });
  const executable = source
    .replace('for (var i = 0; i < els.length; i++) els[i].__tip = h.tips[i] || null;',
      'window.__zuTips = h.tips;\n      for (var i = 0; i < els.length; i++) els[i].__tip = h.tips[i] || null;')
    .replace('main.innerHTML = h.s;', 'main.innerHTML = h.s; window.__zuBarHtml = h.s;');
  function inject() { vm.runInContext(executable, sandbox); }
  function tick() { for (const t of [...timers.values()]) if (t.interval && (t.ms === 600 || t.ms === 500)) t.fn(); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function buildComposer(pid, sid) {
    const card = body.appendChild(new Element());
    const row = card.appendChild(new Element());
    row.className = 'group/toolbar flex items-end gap-3';
    const editor = card.appendChild(new Element('textarea'));
    editor.pid = pid; editor.sid = sid;
    panes.push(editor);
  }
  return { window, body, inject, tick, boot, buildComposer, panes, store };
}
function setup(h) {
  h.buildComposer('workspace-main', 'sid_main');
  /* 桩 pane 元素带渲染桥身份属性（version=1 + pane-id 匹配）：refreshWants 重写
   * paneScopes 时从这里读出远端身份，否则被重写为 {sid} 触发 sessionFor fail-closed、
   * 徽标不渲染。「DOM 身份 → 载荷 → 行匹配」全链的行为断言归属 overlay-remote-scope
   * （切片直调）与 inject-remote-recovery（主进程）套件，本套件只锁徽标/tooltip 呈现。 */
  const pane = h.panes[0];
  pane.setAttribute('data-zusage-scope-version', '1');
  pane.setAttribute('data-zusage-pane-id', 'workspace-main');
  pane.setAttribute('data-zusage-workspace-path', '/work');
  pane.setAttribute('data-zusage-workspace-identity', IDENT);
  pane.setAttribute('data-zusage-remote-session-id', '');
  h.inject(); h.boot(); h.tick();
}
const BINDINGS = { 'workspace-main': IDENT };
/* 远端行基座：成功态（有数据）。missing/empty 场景在其上覆盖字段。 */
function remoteRow(over) {
  const NOW = Date.now();
  return Object.assign({ sid: 'sid_main', workspace_identity: IDENT, remote: true, remote_host: 'host1',
    remote_target: 'k1', requests: 3, total: 1200, turns: 1, started: NOW - 60000, last_at: NOW - 1000,
    last_turn: { requests: 1, total: 400, started: NOW - 5000, ended: NOW - 4000 } }, over);
}
function remoteFrame(row, top) {
  return Object.assign({ remote_evidence: true, scope_bindings: BINDINGS, recent: [row], session: row,
    last: row.last_turn, today: {}, remote_today: { k1: { requests: 2, total: 500 } },
    remote_enabled: true, not_local: [] }, top);
}
/* 条面 ☁ 远端徽标：按 dim 文字在 html 里定位（「远端」是「远端未同步」的前缀，用带尖括号的精确串） */
function remoteBadge(h) {
  const html = h.window.__zuBarHtml || '';
  const unsynced = html.includes('<span class="dim">' + (langOf(h) === 'en' ? 'remote not synced' : '远端未同步') + '</span>');
  const plain = html.includes('<span class="dim">' + (langOf(h) === 'en' ? 'remote' : '远端') + '</span>');
  const head = langOf(h) === 'en' ? 'Data source: remote server over SSH' : '数据源：SSH 远程服务器';
  const tips = h.window.__zuTips || [];
  const tip = tips.find(t => typeof t === 'string' && (t.indexOf(head) === 0 ||
    t.indexOf(langOf(h) === 'en' ? 'The remote query has not succeeded' : '远端查询未成功') === 0));
  return { html, unsynced, plain, tip: tip || null };
}
function langOf(h) { return h.store.get('zusage3.lang'); }

test('missing frame: the badge turns "not synced" and the tip explains the zeros with the reason', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0, remote_host: '', remote_target: '',
    remote_missing: true, remote_error: 'remote target not configured' }), { remote_enabled: false, remote_today: {} }));
  const b = remoteBadge(h);
  assert.ok(b.unsynced, 'badge must read 远端未同步 while the remote query never succeeded');
  assert.ok(!b.plain, 'plain 远端 badge must be replaced');
  assert.ok(b.tip, 'remote badge tip rendered');
  assert.ok(b.tip.includes('数据源：SSH 远程服务器'), 'unsynced tip still names the data source line');
  assert.match(b.tip, /下面的 0 不是真实用量/);
  assert.ok(b.tip.includes('remote target not configured'), 'tip must carry the reason verbatim');
});

test('missing frame without a configured remote shows the deployment/config guidance', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0, remote_host: '', remote_target: '',
    remote_missing: true, remote_error: 'remote target not configured' }), { remote_enabled: false, remote_today: {} }));
  const b = remoteBadge(h);
  assert.ok(b.tip);
  assert.match(b.tip, /zusage\.py/);
  assert.match(b.tip, /config\.json/);
});

test('missing frame with a configured remote carries the ssh failure but no config guidance', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0, remote_host: '', remote_target: '',
    remote_missing: true, remote_error: 'ssh rc=255: Permission denied (publickey)' })));
  const b = remoteBadge(h);
  assert.ok(b.unsynced);
  assert.ok(b.tip.includes('ssh rc=255: Permission denied (publickey)'));
  assert.doesNotMatch(b.tip, /config\.json/);
});

test('successful remote frame keeps the plain badge and the data-source tip', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow()));
  const b = remoteBadge(h);
  assert.ok(b.plain, 'successful frame keeps 远端');
  assert.ok(!b.unsynced);
  assert.ok(b.tip && b.tip.indexOf('数据源：SSH 远程服务器') === 0);
  assert.doesNotMatch(b.tip, /下面的 0 不是真实用量/);
});

test('remote_empty frame keeps the plain badge and the existing all-zeros warning', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0 })));
  const b = remoteBadge(h);
  assert.ok(b.plain);
  assert.ok(!b.unsynced);
  assert.match(b.tip, /各项为 0/);
});

test('stale frame (last successful snapshot) keeps the plain badge and the retry note', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow()));   // 首帧成功：进 remoteCache
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0,
    remote_missing: true, remote_error: 'ssh timeout after 6s' })));   // 同目标失败：stale 合并行
  const b = remoteBadge(h);
  assert.ok(b.plain, 'stale shows last successful data, not zeros — stays 远端');
  assert.ok(!b.unsynced);
  assert.match(b.tip, /最后成功快照/);
});

test('English UI uses the English strings', () => {
  const h = harness({ lang: 'en' }); setup(h);
  h.window.__zusageUpdate(remoteFrame(remoteRow({ requests: 0, total: 0, remote_host: '', remote_target: '',
    remote_missing: true, remote_error: 'remote target not configured' }), { remote_enabled: false, remote_today: {} }));
  const b = remoteBadge(h);
  assert.ok(b.unsynced);
  assert.ok(b.tip && b.tip.indexOf('The remote query has not succeeded') === 0);
  assert.ok(b.tip.includes('Data source: remote server over SSH'), 'unsynced tip still names the data source line');
  assert.match(b.tip, /the zeros below are not real usage/);
  assert.match(b.tip, /config\.json/);
});

/* 纵深防御用例：ready 帧携带 remote_missing 行超出移动端 loader 的帧完整性契约
 * （真实链路 zuMobileSelectView 会把可疑行 fail-closed 降级，校验归 overlay-mobile-context
 * 套件）；这里在裸帧层锁定 08 分片 mobile 分支对 remote_missing 的抑制不被回退。 */
test('mobile ready frame suppresses the unsynced badge even when the remote query never succeeded', () => {
  const h = harness({ mobile: true }); setup(h);
  const row = remoteRow({ requests: 0, total: 0, remote_host: '', remote_target: '',
    remote_missing: true, remote_error: 'remote target not configured' });
  h.window.__zusageUpdate({ remote_evidence: true, scope_bindings: BINDINGS, mine: 'sid_main',
    recent: [row], session: row, last: row.last_turn, today: {}, remote_today: {},
    remote_enabled: false, not_local: [],
    mobile: { taskId: 'sid_main', binding: 'b1', state: 'ready' } });
  assert.ok((h.window.__zuBarHtml || '').indexOf('等待当前会话数据') < 0, 'mobile frame must be past the waiting early-return');
  const b = remoteBadge(h);
  assert.ok(b.plain, 'suppressed view still renders the plain 远端 badge');
  assert.ok(!b.unsynced);
  assert.doesNotMatch(h.window.__zuBarHtml || '', /远端未同步/);
});
