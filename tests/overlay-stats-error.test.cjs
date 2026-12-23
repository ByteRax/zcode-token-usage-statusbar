const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
/* 统计查询失败徽标：整份 overlay.js 求值，
 * 喂带 stats_error 的帧后条面置顶出现「用量查询失败」系统徽标、悬停说明是纯文本并带原因；
 * 成功帧不带该字段即消失。夹具与 overlay-cost-tip 同款（DOM 桩 + 源码接缝取 tips 与条面 HTML）。 */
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
  /* 两个测试接缝：tips（逐格悬停内容）与条面 HTML */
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
  return { window, body, inject, tick, boot, buildComposer, store };
}
function setup(h) { h.buildComposer('workspace-main', 'sid_main'); h.inject(); h.boot(); h.tick(); }
const REASON = 'boom <img src=x onerror=1> & "quoted"';
/* 注册表 warning 图标的 path（00-ui-a 分片）：测试侧按源码读出，锁住「徽标用注册表图标」 */
const ZU_ICONS_WARNING = (fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '00-ui-a-tokens-and-icons.js'), 'utf8').match(/warning: '([^']*)',\n/) || [])[1];
assert.ok(ZU_ICONS_WARNING && ZU_ICONS_WARNING.includes('<path'), 'ZU_ICONS.warning not found in the registry shard');
function goodFrame() {
  const NOW = Date.now();
  const row = { sid: 'sid_main', workspace_identity: '', requests: 3, total: 1200, turns: 1, started: NOW - 60000, last_at: NOW - 1000,
    last_turn: { requests: 1, total: 400, started: NOW - 5000, ended: NOW - 4000 } };
  return { remote_evidence: false, recent: [row], session: row, last: row.last_turn, today: { requests: 10, total: 9000 } };
}
function failedFrame(message, base) {
  return Object.assign({}, base || { recent: [], session: {}, last_turn: {}, today: {} }, { remote_evidence: false, stats_error: { message, at: 1 } });
}
/* 失败徽标 = tips 里以说明首句开头的那一项（纯文本，无 \x01 前缀） */
function badge(h, en) {
  const head = en ? 'The usage query failed' : '用量统计查询失败';
  const tips = h.window.__zuTips || [];
  const i = tips.findIndex(t => typeof t === 'string' && t.indexOf(head) === 0);
  return i < 0 ? null : { tip: tips[i], html: h.window.__zuBarHtml || '' };
}

test('a failed frame shows the system badge with a plain-text explanation carrying the reason', () => {
  const h = harness(); setup(h);
  assert.equal(badge(h), null);   // 旧主进程的帧没有该字段
  h.window.__zusageUpdate(failedFrame(REASON));
  const b = badge(h);
  assert.ok(b, 'badge tip rendered');
  assert.equal(b.tip.charCodeAt(0) !== 1, true);                 // 纯文本：经 textContent 写入，原因原文不是 HTML
  assert.match(b.tip, /下面的 0 不是真实用量/);
  assert.ok(b.tip.includes('原因：' + REASON));                   // 原因原样、不转义成 HTML
  assert.match(b.tip, /\/zusage-doctor/);
  assert.match(b.html, /^<span tabindex="0" class="it" data-zu-key="system"><svg[^]*?<\/svg><span class="dim">用量查询失败<\/span><\/span>/);   // 置顶系统徽标
  // 图标 body 取自公共图标注册表，不新增内联图标字面量
  assert.ok(b.html.indexOf('<svg class="ico" viewBox="0 0 24 24"') === '<span tabindex="0" class="it" data-zu-key="system">'.length
    && b.html.includes('>' + ZU_ICONS_WARNING + '</svg>'), 'badge icon must come from the ZU_ICONS.warning registry entry');
});

test('the empty-shell failure frame renders the badge and the zeros are explained, not hidden', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(failedFrame('no response'));
  const b = badge(h);
  assert.ok(b);
  assert.match(b.tip, /原因：no response/);
  assert.match(b.html, /用量查询失败/);
});

test('a busy-lock reason is worded for users: the SQLite text never reaches the badge (v876)', () => {
  for (const message of ['database is locked', 'database table is locked: model_usage', 'Database is busy',
                           'database schema is locked', 'SQLITE_BUSY']) {
    const h = harness(); setup(h);
    h.window.__zusageUpdate(failedFrame(message));
    const b = badge(h);
    assert.ok(b, message);
    assert.match(b.tip, /原因：用量库正忙（宿主正在写入）/, message);
    assert.doesNotMatch(b.tip, /locked|busy/i, '不出 SQLite 原话：' + message);
    assert.match(b.tip, /会自动重试/, '仍说明会自动重试');
  }
  // 常驻 Python 的新版已经回可读文案：原样显示，不重复套话
  const h = harness(); setup(h);
  h.window.__zusageUpdate(failedFrame('用量库正忙（宿主正在写入）'));
  assert.ok(badge(h).tip.includes('原因：用量库正忙（宿主正在写入）'));
  // 其它原因照原文显示——它们是排障线索；报文里恰好带 locked / busy 字样的非忙锁报错也不套话
  h.window.__zusageUpdate(failedFrame(REASON));
  assert.ok(badge(h).tip.includes('原因：' + REASON));
  const PATH_LIKE = 'unable to open database file: /home/u/locked/db.sqlite';
  h.window.__zusageUpdate(failedFrame(PATH_LIKE));
  assert.ok(badge(h).tip.includes('原因：' + PATH_LIKE), '路径里带 locked 的其它报错照原文显示');
  h.window.__zusageUpdate(failedFrame('no such table: busy_rates'));
  assert.ok(badge(h).tip.includes('原因：no such table: busy_rates'));
});

test('English UI words a busy-lock reason too', () => {
  const h = harness({ lang: 'en' }); setup(h);
  h.window.__zusageUpdate(failedFrame('database is locked'));
  const b = badge(h, true);
  assert.ok(b);
  assert.match(b.tip, /Reason: The usage database is busy \(the host is writing\)/);
  assert.doesNotMatch(b.tip, /locked/i);
});

test('a success frame without stats_error removes the badge', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(Object.assign({}, goodFrame(), { stats_error: { message: 'boom', at: 1 } }));
  assert.ok(badge(h));
  h.window.__zusageUpdate(goodFrame());
  assert.equal(badge(h), null);
  assert.doesNotMatch(h.window.__zuBarHtml || '', /用量查询失败/);
  assert.match(h.window.__zuBarHtml || '', /data-zu-key="speed"|data-zu-key="turn"|data-zu-key="today"/);   // 统计格照常渲染
});

test('the badge is placed before the speed cell and is not tied to not_local', () => {
  const h = harness(); setup(h);
  const frame = failedFrame('boom', goodFrame());
  frame.not_local = [];   // 本地库有这个会话：徽标只由 stats_error 驱动
  h.window.__zusageUpdate(frame);
  const html = h.window.__zuBarHtml || '';
  const at = html.indexOf('用量查询失败');
  const speed = html.indexOf('data-zu-key="speed"');
  assert.ok(at > 0);
  assert.ok(speed < 0 || at < speed);
  assert.doesNotMatch(html, /不在本地库/);
});

test('English UI uses the English strings', () => {
  const h = harness({ lang: 'en' }); setup(h);
  h.window.__zusageUpdate(failedFrame(REASON));
  const b = badge(h, true);
  assert.ok(b);
  assert.match(b.tip, /the zeros below are not real usage/);
  assert.ok(b.tip.includes('Reason: ' + REASON));
  assert.match(b.html, /<span class="dim">usage query failed<\/span>/);
});

test('a malformed stats_error is ignored', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(Object.assign({}, goodFrame(), { stats_error: 'boom' }));
  assert.equal(badge(h), null);
  assert.doesNotMatch(h.window.__zuBarHtml || '', /用量查询失败/);
});

test('mobile mode never renders the failure badge, even on a ready mobile frame', () => {
  const h = harness({ mobile: true }); setup(h);
  const row = { sid: 'sid_main', requests: 3, total: 1200 };
  h.window.__zusageUpdate({ remote_evidence: false, mine: 'sid_main', session: { sid: 'sid_main', requests: 3 }, recent: [row],
    mobile: { taskId: 'sid_main', binding: 'b1', scopeKind: 'local', state: 'ready' },
    stats_error: { message: 'boom', at: 1 } });
  assert.ok(h.window.__zuBarHtml.indexOf('等待当前会话数据') < 0, 'mobile frame must be past the waiting early-return');   // 确实走到了徽标分支之后
  assert.equal(badge(h), null);
  assert.doesNotMatch(h.window.__zuBarHtml, /用量查询失败/);
});

test('a stats_error object without a message falls back to a fixed reason, never "undefined"', () => {
  const h = harness(); setup(h);
  h.window.__zusageUpdate(Object.assign({}, goodFrame(), { stats_error: { at: 1 } }));
  const b = badge(h);
  assert.ok(b);
  assert.match(b.tip, /原因：no response/);
  assert.doesNotMatch(b.tip, /undefined/);
});
