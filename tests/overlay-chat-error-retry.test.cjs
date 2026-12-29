'use strict';
const test = require('node:test');
const afterEach = require('node:test').afterEach;
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 聊天报错自动重试分片：
 * 1302 横幅识别与武装身份门、非 1302 不武装、倒计时 chip 注入位与取消表、
 * 原文读回（epilogueStart 截断/附件与引用 fail-closed/guided/歧义/远端）、
 * 发送门控（草稿非空/生成中/桥未就绪/发送键缺席）、v625 两阶段发送（异步提交、
 * textLag、deadline 清回空）、滚动预算、多窗口认领、限额续跑互斥、
 * 停火清理零足迹、间隔偏好与非法值回退、06/09/12 接线源码锁。
 * 全部用注入的桩 DOM / 桥 / localStorage，真实时钟只做相对运算（无 Date mock）。 */

const SRC = readOverlayPart('05-chat-error-retry.js');
const SID = 'session_err';
const WP = '/tmp/ws-err';
const MSG = '帮我跑一遍测试并修复失败项';

/* ---------- 极简 DOM 桩（回链字段不可枚举，防差分炸弹） ---------- */
const ATTR_RE = /^\[([a-zA-Z-]+)(?:="([^"]*)")?\]$/;
const SEL_RE = /^(?:\*|[a-zA-Z][\w-]*)?((?:\[[a-zA-Z-]+(?:="[^"]*")?\])+)$/;
function matchSel(el, sel) {
  const m = SEL_RE.exec(sel);
  if (!m) return false;
  if (m.index === 0 && /^[a-zA-Z][\w-]*\[/y.test(sel)) {   // 带标签前缀：先对 tagName
    const tag = sel.slice(0, sel.indexOf('[')).toLowerCase();
    if (String(el.tagName || '').toLowerCase() !== tag) return false;
  }
  const attrs = m[1].match(/\[[a-zA-Z-]+(?:="[^"]*")?\]/g) || [];
  for (const a of attrs) {
    const am = ATTR_RE.exec(a);
    const v = el.getAttribute(am[1]);
    if (am[2] === undefined) { if (v == null || v === '') return false; }
    else if (v !== am[2]) return false;
  }
  return true;
}
function makeEl(name) {
  const el = {
    nodeType: 1,
    tagName: name || 'div',
    attrs: Object.create(null),
    children: [],
    _clicked: 0,
    _text: '',
    api: null,
    _ev: Object.create(null),
    style: { cssText: '' },
    matches(sel) { return matchSel(this, sel); },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) {
      if (c._parent) c._parent.children = c._parent.children.filter((x) => x !== c);   // DOM 语义：重挂即移动
      c._parent = this;
      this.children.push(c);
      notifyChild(this);
      return c;
    },
    insertBefore(c, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx < 0) return this.appendChild(c);
      if (c._parent) c._parent.children = c._parent.children.filter((x) => x !== c);
      c._parent = this;
      this.children.splice(idx, 0, c);
      notifyChild(this);
      return c;
    },
    removeChild(c) {
      this.children = this.children.filter((x) => x !== c);
      c._parent = null;
      notifyChild(this);
      return c;
    },
    remove() {
      const p = this._parent;
      if (p) p.removeChild(this);
    },
    get isConnected() { return roots.has(rootOf(this)); },
    contains(x) { while (x) { if (x === this) return true; x = x._parent; } return false; },
    closest(sel) { let n = this; while (n) { if (matchSel(n, sel)) return n; n = n._parent; } return null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      (function walk(n) { for (const c of n.children) { if (matchSel(c, sel)) out.push(c); walk(c); } })(this);
      return out;
    },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); },
    getBoundingClientRect() { return this._rect || { width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }; },
    click() { this._clicked++; },
    addEventListener(type, fn) { (this._ev[type] = this._ev[type] || []).push(fn); },
    get parentNode() { return this._parent; },
    get nextElementSibling() {
      const p = this._parent;
      if (!p) return null;
      return p.children[p.children.indexOf(this) + 1] || null;
    },
  };
  Object.defineProperty(el, '_parent', { value: null, writable: true, enumerable: false, configurable: true });
  Object.defineProperty(el, 'parentElement', { get() { return this._parent; }, enumerable: false, configurable: true });
  /* disabled 是赋值即通知的属性（宿主经 React 提交以属性增删反映 disabled） */
  let _disabled = false;
  Object.defineProperty(el, 'disabled', {
    get() { return _disabled; },
    set(v) { const nv = !!v; if (nv !== _disabled) { _disabled = nv; notifyDisabled(el); } },
    enumerable: true, configurable: true,
  });
  return el;
}
const roots = new Set();
function rootOf(el) { let n = el; while (n._parent) n = n._parent; return n; }

class MoStub {
  constructor(cb) { this.cb = cb; this.disconnected = false; this.target = null; this.opts = null; MoStub.all.push(this); }
  observe(target, opts) { this.disconnected = false; this.target = target || null; this.opts = opts || {}; }
  disconnect() { this.disconnected = true; }
}
MoStub.all = [];
/* 与 quota 夹具同款分发：只有「同时观察属性与子节点」的观察器收到送达；attributeFilter
 * 不含记录里的属性名时跳过（body 观察器只认 data-error-code，发送等待观察器只认 disabled）。 */
function moDeliver(owner, record) {
  for (const mo of MoStub.all) {
    if (mo.disconnected || !mo.target || !mo.opts || !mo.opts.attributes || !mo.opts.childList) continue;
    const f = mo.opts.attributeFilter;
    if (record.type === 'attributes') { if (!f || f.indexOf(record.attributeName) < 0) continue; }
    if (mo.target === owner || (mo.target.contains && mo.target.contains(owner))) mo.cb([record]);
  }
}
function notifyChild(host) { moDeliver(host, { type: 'childList' }); }
function notifyDisabled(el) { moDeliver(el, { type: 'attributes', attributeName: 'disabled' }); }

/* 会话夹具：pane[data-session-id + data-zusage-*] > region > (banner(msg, details), card > (input, send))。
 * banner 结构按宿主 P0t 组件建模：横幅 flex 行内 [消息区, 展开详情按钮, …]；发送键与输入桥
 * 行为同 quota 夹具（disabled=!canSend、reactDelayMs 控制 React 提交时机、textLag 建模写入延迟）。 */
function buildSession(opts) {
  opts = opts || {};
  const body = makeEl('body');
  if (!opts.mountless) roots.add(body);
  const pane = makeEl('pane');
  if (opts.sid !== null) pane.setAttribute('data-session-id', opts.sid || SID);
  if (opts.wp !== null) pane.setAttribute('data-zusage-workspace-path', opts.wp || WP);
  if (opts.identity) pane.setAttribute('data-zusage-workspace-identity', opts.identity);
  if (opts.remote) pane.setAttribute('data-zusage-remote-session-id', opts.remote);
  const region = makeEl('region');
  const banner = makeEl('banner');
  banner.setAttribute('data-testid', 'chat-error-banner');
  banner.setAttribute('data-error-code', opts.code === undefined ? '1302' : opts.code);
  banner.textContent = '[1302][您的账户已达到速率限制，请您控制请求频率][trace-1]';
  const msg = makeEl('msg');
  const details = makeEl('button');
  details.setAttribute('data-testid', 'chat-error-details-button');
  banner.appendChild(msg);
  banner.appendChild(details);
  const card = makeEl('card');
  const input = makeEl('input');
  input.setAttribute('data-testid', 'v4-composer-input');
  if (opts.bridge !== false) input.setAttribute('data-e2e-lexical-bridge', 'ready');
  const sess = { body, pane, region, banner, msg, details, card, input, send: null, chip: null, reactDelayMs: opts.reactDelayMs === undefined ? 0 : opts.reactDelayMs, textLag: !!opts.textLag, onSetText: null };
  function reactFlip() { input.api.applyPending(); sess.send.disabled = !String(input.api.text || '').trim(); }
  sess.reactFlip = reactFlip;
  function react() {
    if (sess.reactDelayMs === 'manual' || sess.reactDelayMs === Infinity) return;
    if (sess.reactDelayMs > 0) setTimeout(reactFlip, sess.reactDelayMs); else reactFlip();
  }
  input.api = {
    text: opts.draft || '',
    pending: null,
    setCalls: [],
    getText() { return this.text; },
    setText(t) {
      this.setCalls.push(t);
      if (sess.textLag) this.pending = t; else this.text = t;
      if (typeof sess.onSetText === 'function') sess.onSetText(t);
      react();
    },
    applyPending() { if (this.pending !== null) { this.text = this.pending; this.pending = null; } },
  };
  Object.defineProperty(input, '__zcodeLexicalInputE2E', { value: input.api, enumerable: false, configurable: true });
  const send = makeEl('send');
  send.setAttribute('data-testid', 'v4-composer-send');
  send.click = function () { this._clicked++; input.api.text = ''; };   // 宿主语义：提交被接纳即清空草稿
  sess.send = send;
  card.appendChild(input);
  card.appendChild(send);
  if (opts.stopVisible) {
    const stop = makeEl('stop');
    stop.setAttribute('data-testid', 'v4-stop');
    stop._rect = { width: 24, height: 24, left: 0, top: 0, right: 24, bottom: 24 };
    card.appendChild(stop);
    sess.stop = stop;
  }
  region.appendChild(banner);
  region.appendChild(card);
  pane.appendChild(region);
  if (!opts.mountless) body.appendChild(pane);
  reactFlip();   // 初始按草稿推导（空草稿 = 发送键禁用）
  return sess;
}

/* 只读 store 桩：rows 即 snapshot.rows.window；diagnostics 按 topic+key 唯一匹配（与渲染桥一致） */
function makeBridgeStub(sess, rows, opts) {
  opts = opts || {};
  const calls = { getState: 0, off: 0, get: 0 };
  const store = {
    getState() {
      calls.getState++;
      return { snapshot: { sessionId: opts.snapSid === undefined ? SID : opts.snapSid, seq: 1, logEpoch: 'e1', rows: { firstRowId: rows.length ? rows[0].rowId : null, window: rows } } };
    },
    off() { calls.off++; },
  };
  const key = '__base__ ' + ((opts.identity || '') || WP);
  const matches = opts.matches === undefined ? 1 : opts.matches;
  const win = {
    __zusageConversationDiagnostics() {
      const sessions = [];
      for (let i = 0; i < matches; i++) sessions.push({ topic: 'conversation/' + SID, key });
      return { sessions };
    },
    __zusageGetExistingConversationStore(scope) {
      calls.get++;
      return scope.sessionId === SID && scope.workspacePath === WP ? store : null;
    },
  };
  return { win, calls };
}

const userRow = (extra) => Object.assign({ kind: 'userInput', origin: 'realUser', rowId: 7, entityId: 'ent1', text: MSG, actions: { canEdit: true } }, extra || {});

/* document 桩（含 createElement：chip 由分片创建） */
function docStub(body) {
  const listeners = Object.create(null);
  return {
    body,
    createElement: (tag) => makeEl(String(tag || 'div').toUpperCase()),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    _listeners: listeners,
  };
}

const liveSandboxes = [];
afterEach(() => { for (const sb of liveSandboxes.splice(0)) { try { sb.zuCerStop(); } catch (e) { } } });

function makeSandbox(sess, bridge) {
  const store = new Map();
  const body = sess ? sess.body : makeEl('body');
  const doc = docStub(body);
  const sb = {
    L: (zh) => zh,
    state: {},
    stale: () => false,
    FATAL: {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      _store: store,
    },
    document: doc,
    window: bridge ? bridge.win : {},
    MutationObserver: MoStub,
    /* 真实定时器 + 记账：用例按 ms 找到分片挂的 deadline 并断言结算后已清 */
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); sb.__scheduled.push({ id, ms }); return id; },
    clearTimeout: (id) => { sb.__cleared.push(id); clearTimeout(id); },
    __scheduled: [],
    __cleared: [],
  };
  liveSandboxes.push(sb);
  vm.runInNewContext(SRC, sb, { filename: '05-chat-error-retry.js' });
  return sb;
}

const bannerSel = '[data-testid="chat-error-banner"][data-error-code="1302"]';
const detailsSel = '[data-testid="chat-error-details-button"]';
const inputSel = '[data-testid="v4-composer-input"]';
const sendSel = '[data-testid="v4-composer-send"]';
const stopSel = '[data-testid="v4-stop"]';
const entryOf = (sb) => sb.zuCerEntries[0] || null;
const chipIn = (root) => (root && root.children ? root.children.find((c) => c.getAttribute && c.getAttribute('data-zusage-err-retry') === '1') || null : null);
const deadlineOf = (sb) => sb.__scheduled.filter((t) => t.ms === sb.ZU_CER_SEND_WAIT_MS);
const fireNow = (sb, en) => { en.fireAt = Date.now() - 1; sb.zuCerFire(en, Date.now()); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const enable = (sb) => sb.localStorage.setItem('zusage3.errRetry', '1');

/* ---------- 纪律与零足迹 ---------- */

test('分片纪律：顶层无 setInterval、仅求值零副作用（statusRotator 切片区段契约）', () => {
  assert.ok(SRC.indexOf('setInterval(') < 0, '禁止 interval 类定时器（statusRotator 具名切片恰 2 处契约）');
  assert.ok(/\bvar\s+ZU_CER_BANNER_SEL/.test(SRC), '常量按分片惯例 var 声明');
  const sb = makeSandbox(null);
  assert.equal(sb.zuCerEntries.length, 0, '仅求值不武装');
  assert.equal(MoStub.all.length, 0, '仅求值不产生观察器');
  assert.equal(sb.__scheduled.length, 0, '仅求值不挂定时器');
});

test('默认关：boot 零足迹（无观察器、无定时器、无 chip），直调扫描自守卫', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.zuCerBoot();
  assert.equal(MoStub.all.length, 0, '关闭态不挂观察器');
  assert.equal(sb.__scheduled.length, 0, '关闭态不挂定时器');
  sb.zuCerScan();
  assert.equal(sb.zuCerEntries.length, 0, '关闭态扫描不武装');
  assert.equal(chipIn(sess.banner), null, '关闭态无 chip');
});

/* ---------- 武装与 chip ---------- */

test('开启 + 1302 横幅：武装出 chip（「展开详情」左侧、aria 与倒计时文案=间隔）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  assert.ok(en, '已武装');
  assert.equal(en.sid, SID);
  const chip = chipIn(sess.banner);
  assert.ok(chip, 'chip 已注入横幅');
  assert.equal(chip.nextElementSibling, sess.details, 'chip 紧跟在「展开详情」左侧');
  assert.match(String(chip.textContent), /^重试 (1:00|0:59)$/, '倒计时文案=默认 1 分钟');
  assert.ok(String(chip.getAttribute('aria-label')).indexOf('立即重试') >= 0, 'aria 说明点击立即重试');
  assert.equal(en.text, '', '武装期不预读原文（到点再取）');
});

test('非 1302 横幅（无 code / 1308 / 429）不武装；sid 缺失与远端/无工作区身份不武装', () => {
  for (const opts of [{ code: '' }, { code: '1308' }, { code: '429' }, { sid: null }, { wp: null }, { remote: 'remote_x' }]) {
    const sess = buildSession(opts);
    const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
    enable(sb);
    sb.zuCerScan();
    assert.equal(sb.zuCerEntries.length, 0, '不武装: ' + JSON.stringify(opts));
    assert.equal(chipIn(sess.banner), null, '无 chip: ' + JSON.stringify(opts));
  }
});

test('横幅被 React 换新节点：同会话条目刷新引用、倒计时锚定不变；横幅消失即清理', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  const fireAt0 = en.fireAt;
  const chip0 = chipIn(sess.banner);
  const banner2 = makeEl('banner');
  banner2.setAttribute('data-testid', 'chat-error-banner');
  banner2.setAttribute('data-error-code', '1302');
  const msg2 = makeEl('msg');
  const details2 = makeEl('button');
  details2.setAttribute('data-testid', 'chat-error-details-button');
  banner2.appendChild(msg2);
  banner2.appendChild(details2);
  sess.region.insertBefore(banner2, sess.banner);
  sess.banner.remove();   // React 换新横幅节点
  sb.zuCerScan();
  assert.equal(sb.zuCerEntries.length, 1, '条目存续不重复武装');
  assert.equal(entryOf(sb), en, '同一会话沿用条目');
  assert.equal(en.banner, banner2, '横幅引用已刷新');
  assert.equal(en.fireAt, fireAt0, '倒计时锚定不变');
  assert.equal(chipIn(banner2), chip0, '同一个 chip 原位重插到新横幅（移动语义）');
  assert.equal(chipIn(banner2).nextElementSibling, details2, 'chip 紧跟「展开详情」左侧');
  banner2.remove();
  sb.zuCerScan();
  assert.equal(sb.zuCerEntries.length, 0, '横幅没了条目清理');
});

/* ---------- 原文读回 ---------- */

test('到点发送成功：重发原文（epilogueStart 截断）、预算落盘、下一轮排在发送时刻+间隔', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [
    { kind: 'turnHeader', rowId: 6, turnId: 't1' },
    userRow({ rowId: 7, text: MSG + '\n\n<system-epilogue>', epilogueStart: MSG.length }),
    { kind: 'assistantText', rowId: 8, text: '' },
  ]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  const mins = sb.zuCerMins();
  fireNow(sb, en);
  assert.deepEqual(sess.input.api.setCalls, [MSG], '只写入截断后的原文');
  assert.equal(sess.send._clicked, 1, '发送键点击一次');
  assert.ok(!en.sending, '发送等待已结算');
  const budget = JSON.parse(sb.localStorage.getItem('zusage3.errRetryBudget'));
  assert.equal(budget[SID].length, 1, '预算记一次');
  assert.ok(Math.abs(en.fireAt - (budget[SID][0] + mins * 60000)) < 50, '下一轮=发送时刻+间隔');
  const claim = JSON.parse(sb.localStorage.getItem('zusage3.errRetryClaim'));
  assert.equal(claim.sid, SID, '发送成功认领落盘');
  assert.equal(claim.who, sb.zuCerWho, '认领 who=本窗');
  assert.match(String(chipIn(sess.banner).textContent), /^重试 (1:00|0:59)$/, 'chip 继续倒计时下一轮');
  assert.equal(sb.FATAL.cerErr || 0, 0, '无异常计数');
});

test('原文读回 fail-closed：带附件 / 带引用 / guided / 无 realUser 行 / 歧义 / 快照会话不符 → 放弃不发', () => {
  const cases = [
    ['带附件', [userRow({ attachments: [{ ref: 'a' }] })]],
    ['带引用', [userRow({ conversationQuotes: [{ text: 'q' }] })]],
    ['guided 行', [userRow({ guided: true })]],
    ['无 realUser 行', [{ kind: 'assistantText', rowId: 8, text: 'x' }]],
    ['文本缺失', [userRow({ text: 42 })]],
    ['纯空白文本', [userRow({ text: '   ' })]],
  ];
  for (const [name, rows] of cases) {
    const sess = buildSession();
    const sb = makeSandbox(sess, makeBridgeStub(sess, rows));
    enable(sb);
    sb.zuCerScan();
    const en = entryOf(sb);
    fireNow(sb, en);
    assert.equal(sess.input.api.setCalls.length, 0, '不写入: ' + name);
    assert.equal(sess.send._clicked, 0, '不发送: ' + name);
    assert.equal(sb.zuCerEntries.length, 0, '条目放弃: ' + name);
    assert.equal(chipIn(sess.banner), null, 'chip 移除: ' + name);
  }
  for (const [name, matches, snapSid] of [['registry 歧义', 2, SID], ['registry 缺席', 0, SID], ['快照会话不符', 1, 'session_other']]) {
    const sess = buildSession();
    const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()], { matches, snapSid }));
    enable(sb);
    sb.zuCerScan();
    const en = entryOf(sb);
    fireNow(sb, en);
    assert.equal(sess.input.api.setCalls.length, 0, '不写入: ' + name);
    assert.equal(sb.zuCerEntries.length, 0, '条目放弃: ' + name);
  }
});

test('原文读回一次性：getState 至多一次、finally 幂等 off；取到后到点不再重读', () => {
  const sess = buildSession();
  const bridge = makeBridgeStub(sess, [userRow()]);
  const sb = makeSandbox(sess, bridge);
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  assert.equal(bridge.calls.getState, 1, '一次 getState');
  assert.equal(bridge.calls.off, 1, '读后 off 恰一次（finally 幂等，不重复登记）');
  assert.equal(en.text, MSG, '原文缓存到条目');
  en.fireAt = Date.now() - 1;   // 下一轮：不再重读
  sb.zuCerFire(en, Date.now());
  assert.equal(bridge.calls.getState, 1, '缓存生效不重读');
  assert.equal(sess.send._clicked, 2, '第二发送次照常');
});

/* ---------- 发送门控 ---------- */

test('门控顺延：草稿非空 / 生成中 / 桥未就绪 / 发送键缺席 → 不写不发、fireAt 顺延 60s、条目保留', () => {
  const cases = [
    ['草稿非空', (s) => { s.input.api.text = '用户正在手写'; s.reactFlip(); }],
    ['生成中', (s) => { const stop = makeEl('stop'); stop.setAttribute('data-testid', 'v4-stop'); s.card.appendChild(stop); }],
    ['桥未就绪', (s) => { s.input.removeAttribute('data-e2e-lexical-bridge'); }],
    ['发送键缺席', (s) => { s.send.remove(); }],
  ];
  for (const [name, mutate] of cases) {
    const sess = buildSession();
    const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
    enable(sb);
    sb.zuCerScan();
    const en = entryOf(sb);
    mutate(sess);
    const before = Date.now();
    fireNow(sb, en);
    assert.equal(sess.input.api.setCalls.length, 0, '不写入: ' + name);
    assert.equal(sess.send._clicked, 0, '不发送: ' + name);
    assert.ok(sb.zuCerEntries.indexOf(en) >= 0, '条目保留: ' + name);
    assert.ok(en.fireAt >= before + 55000 && en.fireAt <= before + 65000, '顺延约 60s: ' + name);
    assert.ok(chipIn(sess.banner), 'chip 保留: ' + name);
    assert.equal(sb.localStorage.getItem('zusage3.errRetryClaim'), null, '顺延不占认领（认领放最后，v628 路③ M7）: ' + name);
  }
});

test('与限额恢复自动续跑互斥：同 sid 的 zuQarEntries sending 窗口内顺延（typeof 守卫）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  sb.zuQarEntries = [{ sid: SID, sending: true }];
  fireNow(sb, en);
  assert.equal(sess.input.api.setCalls.length, 0, '续跑在途不写入');
  assert.ok(en.fireAt > Date.now() + 50000, '顺延');
  sb.zuQarEntries = [{ sid: 'session_other', sending: true }];
  fireNow(sb, en);
  assert.deepEqual(sess.input.api.setCalls, [MSG], '别家会话的续跑不拦截');
});

/* ---------- 两阶段发送 ---------- */

test('两阶段发送：写入后等宿主 React 提交翻可用再点击；textLag 下写入延迟生效', async () => {
  for (const textLag of [false, true]) {
    const sess = buildSession({ reactDelayMs: 'manual', textLag });
    const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
    enable(sb);
    sb.zuCerScan();
    const en = entryOf(sb);
    fireNow(sb, en);
    assert.equal(sess.send._clicked, 0, '发送键仍禁用不点击（textLag=' + textLag + '）');
    assert.ok(en.sending, '等待宿主启用');
    sess.reactFlip();   // 宿主此后才提交：应用 pending 文案并翻可用
    assert.equal(sess.send._clicked, 1, '属性变更送达后点击（textLag=' + textLag + '）');
    assert.ok(!en.sending, '结算');
    const budget = JSON.parse(sb.localStorage.getItem('zusage3.errRetryBudget'));
    assert.equal(budget[SID].length, 1, '预算记一次（textLag=' + textLag + '）');
  }
});

test('deadline 兜底：宿主始终未启用 → 超时清回空草稿（不误删用户改动）、fireAt 顺延、定时器清理', async () => {
  const sess = buildSession({ reactDelayMs: Infinity });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.ZU_CER_SEND_WAIT_MS = 15;   // 缩短 deadline：真实定时器等 15ms
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  const dl = deadlineOf(sb);
  assert.equal(dl.length, 1, '挂了 deadline 兜底');
  assert.equal(sess.send._clicked, 0, '未点击');
  await delay(40);
  assert.deepEqual(sess.input.api.text, '', '超时清回空草稿');
  assert.ok(!en.sending, '等待结算');
  assert.ok(en.fireAt > Date.now() + 50000, '顺延下一轮');
  assert.ok(en.text, '条目保留原文等下一轮');
});

test('用户改动草稿后超时：原样保留用户输入，不误清', async () => {
  const sess = buildSession({ reactDelayMs: Infinity });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.ZU_CER_SEND_WAIT_MS = 15;
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  sess.input.api.text = '用户超时前手写的内容';   // 用户在等待期改动
  await delay(40);
  assert.equal(sess.input.api.text, '用户超时前手写的内容', '用户输入原样保留');
  assert.equal(sess.send._clicked, 0, '未发送');
});

test('等待期间发送键被 v4-stop 顶替（用户手动发送）→ 不发不误清', () => {
  const sess = buildSession({ reactDelayMs: 'manual' });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  assert.ok(en.sending, '进入等待');
  sess.input.api.applyPending();   // 撤掉写入的文案
  sess.send.remove();              // v4-stop 顶替发送键
  assert.ok(!en.sending, '立即结算');
  assert.deepEqual(sess.input.api.text, '', '文案已清回空');
  assert.equal(sess.send._clicked, 0, '未点击');
});

/* ---------- 防循环与并发 ---------- */

test('滚动预算：窗口内 10 次封顶——耗尽不武装、在途到点自弃；过窗时间戳剪枝', () => {
  const now = Date.now();
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.localStorage.setItem('zusage3.errRetryBudget', JSON.stringify({ [SID]: Array.from({ length: 10 }, () => now - 1000) }));
  enable(sb);
  sb.zuCerScan();
  assert.equal(sb.zuCerEntries.length, 0, '预算耗尽不武装');
  assert.equal(chipIn(sess.banner), null, '无 chip');
  sb.localStorage.setItem('zusage3.errRetryBudget', JSON.stringify({ [SID]: [now - 3700000].concat(Array.from({ length: 9 }, () => now - 1000)), session_b: [now - 3700000] }));
  sb.zuCerScan();
  const en = entryOf(sb);
  assert.ok(en, '过窗时间戳剪枝后名额恢复');
  fireNow(sb, en);
  const budget = JSON.parse(sb.localStorage.getItem('zusage3.errRetryBudget'));
  assert.equal(budget[SID].length, 10, '记一次后仍在窗内');
  assert.equal(budget.session_b, undefined, '其它会话的过期键剪除');
  en.fireAt = Date.now() - 1;   // 长驻条目的第 11 次到点：fire 期预算门兜底（scan 门只管新武装）
  sb.zuCerFire(en, Date.now());
  assert.equal(sess.send._clicked, 1, '第 11 次不发送');
  assert.equal(sb.zuCerEntries.length, 0, '条目自弃');
  assert.equal(chipIn(sess.banner), null, 'chip 移除');
});

test('点击前复核：会话在发送等待期被切走 → 不点击、文案清回空', () => {
  const sess = buildSession({ reactDelayMs: 'manual' });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  assert.ok(en.sending, '等待宿主启用');
  sess.pane.setAttribute('data-session-id', 'session_switched');   // 等待期用户切走
  sess.reactFlip();   // 宿主提交翻可用：复核会话身份不过
  assert.equal(sess.send._clicked, 0, '不跨会话点击');
  assert.ok(!en.sending, '结算');
  assert.deepEqual(sess.input.api.text, '', '写入清回空');
});

test('多窗口认领：他窗 10s 内认领过同一会话则本窗放弃；过期或别会话不拦截', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.localStorage.setItem('zusage3.errRetryClaim', JSON.stringify({ sid: SID, at: Date.now() - 1000, who: 'other-window' }));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  fireNow(sb, en);
  assert.equal(sess.input.api.setCalls.length, 0, '他窗在办，不重复发送');
  assert.equal(sb.zuCerEntries.length, 0, '本窗放弃');
  sb.zuCerScan();   // 认领失败不记取消表（v628 路② MINOR-2）：他窗失败时本窗下次扫描可接手
  assert.ok(entryOf(sb), '同一横幅可再武装，下次到点重新认领');
  sb.localStorage.setItem('zusage3.errRetryClaim', JSON.stringify({ sid: SID, at: Date.now() - 20000, who: 'other-window' }));
  const banner2 = makeEl('banner');
  banner2.setAttribute('data-testid', 'chat-error-banner');
  banner2.setAttribute('data-error-code', '1302');
  banner2.appendChild(makeEl('msg'));
  const d2 = makeEl('button');
  d2.setAttribute('data-testid', 'chat-error-details-button');
  banner2.appendChild(d2);
  sess.region.insertBefore(banner2, sess.banner);
  sess.banner.remove();
  sb.zuCerScan();
  const en2 = entryOf(sb);
  assert.ok(en2, '新横幅重新武装（认领已过期）');
  fireNow(sb, en2);
  assert.deepEqual(sess.input.api.setCalls, [MSG], '过期认领不拦截');
});

test('点击 chip=立即重试（v653）：即时走发送门控重发原文；条目与 chip 保留续跑下一轮', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const chip = chipIn(sess.banner);
  assert.ok(chip, 'chip 在');
  for (const fn of chip._ev.click || []) fn({ stopPropagation() { } });   // 模拟用户点击=立即重试
  assert.equal(sess.send._clicked, 1, '点击即发送（未等到点；v628 原为取消）');
  assert.deepEqual(sess.input.api.setCalls, [MSG], '重发的是原文');
  const en = entryOf(sb);
  assert.ok(en, '条目保留（循环续跑）');
  assert.ok(en.fireAt > Date.now(), '下一轮按间隔重排');
  assert.ok(chipIn(sess.banner), 'chip 保留（下一轮倒计时）');
  const budget = JSON.parse(sb.localStorage._store.get('zusage3.errRetryBudget') || '{}');
  assert.equal((budget[SID] || []).length, 1, '预算入账一次');
});

test('发送在途点击忽略；预算耗尽后点击走取消（chip 移除、横幅不再武装）', () => {
  const sess = buildSession({ reactDelayMs: 'manual' });   // 宿主不自动提交：发送键保持禁用，发送等待在途
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const chip = chipIn(sess.banner);
  assert.ok(chip, 'chip 在');
  for (const fn of chip._ev.click || []) fn({ stopPropagation() { } });
  assert.equal(sess.send._clicked, 0, '宿主未启用不点击（在途）');
  assert.equal(entryOf(sb).sending, true, '发送等待中');
  for (const fn of chip._ev.click || []) fn({ stopPropagation() { } });   // 在途点击忽略
  assert.equal(sess.send._clicked, 0, '在途重复点击忽略');
  assert.equal(entryOf(sb).sending, true, '仍在途');
  sb.zuCerStop();   // 清场：中止在途等待、清回空草稿
  assert.equal(sess.send._clicked, 0, '停火不补发');
  assert.deepEqual(sess.input.api.text, '', '在途草稿清回空');
  // 预算耗尽路径：武装后填满预算，点击时 zuCerFire 预算门取消本轮
  const sess2 = buildSession();
  const sb2 = makeSandbox(sess2, makeBridgeStub(sess2, [userRow()]));
  enable(sb2);
  sb2.zuCerScan();
  const now = Date.now();
  const fills = []; for (let i = 0; i < 10; i++) fills.push(now - i * 1000);
  sb2.localStorage.setItem('zusage3.errRetryBudget', JSON.stringify({ [SID]: fills }));
  const en2 = entryOf(sb2);
  assert.ok(en2, '预算写满前已武装（写满不触发重扫）');
  const chip2 = chipIn(sess2.banner);
  for (const fn of chip2._ev.click || []) fn({ stopPropagation() { } });
  assert.equal(sess2.send._clicked, 0, '预算耗尽不发送');
  assert.equal(sb2.zuCerEntries.length, 0, '条目移除（取消本轮）');
  assert.equal(chipIn(sess2.banner), null, 'chip 移除');
  sb2.zuCerScan();
  assert.equal(sb2.zuCerEntries.length, 0, '同张横幅不再武装（取消表）');
  // 剪掉预算后重扫：隔离取消表路径（预算门不再先挡），锁「预算取消 memo 记表」本身
  sb2.localStorage.setItem('zusage3.errRetryBudget', '{}');
  sb2.zuCerScan();
  assert.equal(sb2.zuCerEntries.length, 0, '预算恢复后同张横幅仍不再武装（取消表记表，v653 review M6）');
  assert.equal(chipIn(sess2.banner), null, '取消表的横幅不出新 chip');
});

test('点击时门控异常：catch 兜底顺延 60s、条目与 chip 保留（v653 review M5）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  assert.ok(en, '已武装');
  const origFire = sb.zuCerFire;
  sb.zuCerFire = function () { throw new Error('synthetic gate crash'); };   // handler 经沙盒全局解析到此处
  const before = Date.now();
  const chip = chipIn(sess.banner);
  for (const fn of chip._ev.click || []) fn({ stopPropagation() { } });
  sb.zuCerFire = origFire;
  assert.equal(entryOf(sb), en, '条目保留（不丢条目）');
  assert.ok(chipIn(sess.banner), 'chip 保留');
  assert.equal(en.sending, false, '未进入发送等待');
  assert.ok(en.fireAt >= before + sb.ZU_CER_BLOCK_DEFER_MS - 50, 'catch 顺延约 60s');
});

test('换代后点击残余 chip：清场、不发送（v653 review MINOR-2）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  assert.ok(entryOf(sb), '已武装');
  sb.stale = () => true;   // 换代：旧链残余 chip 仍在 DOM 可点
  const chip = chipIn(sess.banner);
  for (const fn of chip._ev.click || []) fn({ stopPropagation() { } });
  assert.equal(sb.zuCerEntries.length, 0, '换代点击清场');
  assert.equal(chipIn(sess.banner), null, 'chip 移除');
  assert.equal(sess.send._clicked, 0, '换代后点击不发送');
});

test('扫描 miss 清理不毒化取消表：瞬时身份缺失恢复后同一横幅仍可再武装（v628 审查 MINOR-3）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  assert.ok(entryOf(sb), '已武装');
  sess.pane.removeAttribute('data-zusage-workspace-path');   // 身份暂缺（如切换瞬间属性未写回）
  sb.zuCerScan();
  assert.equal(sb.zuCerEntries.length, 0, 'miss 清理');
  sess.pane.setAttribute('data-zusage-workspace-path', WP);   // 属性恢复
  sb.zuCerScan();
  assert.ok(entryOf(sb), '同一横幅重新武装（取消表未被毒化）');
  assert.ok(chipIn(sess.banner), 'chip 回来了');
});

test('chip 保活：锚点不在横幅直接层时已挂载即在位，不逐拍移动自激观察器（v628 审查 MINOR-7）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const chip = chipIn(sess.banner);
  assert.ok(chip, '已注入');
  const wrap = makeEl('wrap');
  sess.banner.insertBefore(wrap, sess.details);   // 宿主把按钮嵌进子容器（锚点不再直接属于横幅）
  wrap.appendChild(sess.details);
  const tail = makeEl('tail');
  sess.banner.appendChild(tail);                  // 横幅尾部再进来一个宿主节点
  sb.zuCerScan();
  sb.zuCerScan();                                 // 两拍扫描：chip 不应被反复搬动
  assert.equal(chip.nextElementSibling, wrap, 'chip 原位未动（旧实现会逐拍 appendChild 自激）');
});

/* ---------- tick 链与停火 ---------- */

test('tick 链驱动到点：条目到期由自续约拍发送；无条目时链熄火', async () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.ZU_CER_TICK_MS = 5;
  enable(sb);
  sb.zuCerBoot();
  const en = entryOf(sb);
  assert.ok(en, 'boot 扫描武装');
  const ticks = sb.__scheduled.filter((t) => t.ms === 5);
  assert.ok(ticks.length >= 1, 'tick 链已挂');
  en.fireAt = Date.now() - 1;
  await delay(30);
  assert.equal(sess.send._clicked, 1, '到点由 tick 发送');
  sb.zuCerStop();
  sb.zuCerEntries.push({ sid: 'x', region: null, banner: null, chip: null, fireAt: 0, text: '', sending: false, abort: null });
  sb.zuCerArm();
  const after = sb.__scheduled.filter((t) => t.ms === 5).length;
  sb.zuCerEntries = [];
  sb.zuCerArm();   // 空表：不新增 tick
  assert.equal(sb.__scheduled.filter((t) => t.ms === 5).length, after, '空表不空转');
});

test('停火清理：zuCerStop 清条目、移除 chip、断观察器、清 tick 与 deadline；在途等待中止清回空', async () => {
  const sess = buildSession({ reactDelayMs: 'manual' });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerBoot();
  const en = entryOf(sb);
  fireNow(sb, en);
  const dl = deadlineOf(sb);
  assert.equal(dl.length, 1, '在途等待');
  assert.ok(chipIn(sess.banner), 'chip 在');
  sb.zuCerStop();
  assert.equal(sb.zuCerEntries.length, 0, '条目清空');
  assert.equal(chipIn(sess.banner), null, 'chip 移除');
  assert.ok(MoStub.all.every((m) => m.disconnected), '观察器全部断开');
  assert.ok(sb.__cleared.includes(dl[0].id), 'deadline 清理');
  assert.deepEqual(sess.input.api.text, '', '在途写入清回空');
});

test('换代（stale）：check 同步拍自停，不发不写、清回空', () => {
  const sess = buildSession({ reactDelayMs: 'manual' });
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  sb.stale = () => true;   // 换代
  fireNow(sb, en);
  assert.ok(!en.sending, '同步 check 拍即自停');
  assert.equal(sess.send._clicked, 0, '换代后不点击');
  assert.deepEqual(sess.input.api.text, '', '写入清回空');
  assert.equal(deadlineOf(sb).length, 0, '不挂 deadline');
});

/* ---------- 偏好与接线 ---------- */

test('间隔偏好：非法值回退 1；合法值生效并决定武装倒计时与下一轮间隔', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  sb.zuCerSetMins('banana');
  assert.equal(sb.zuCerMins(), 1, '非法回退 1');
  sb.zuCerSetMins(7);
  assert.equal(sb.zuCerMins(), 1, '不在档位表内回退');
  sb.zuCerSetMins('15');
  assert.equal(sb.zuCerMins(), 15, '合法生效');
  assert.equal(sb.localStorage.getItem('zusage3.errRetryMin'), '15', '落盘');
  sb.zuCerScan();
  assert.match(String(chipIn(sess.banner).textContent), /^重试 15:00$/, '倒计时=所选间隔');
});

test('开关偏好：显式 "1" 才开；SetPref(true) 即武装、SetPref(false) 停火', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  sb.zuCerSetPref(true);
  assert.equal(sb.zuCerEnabled(), true, '开');
  assert.ok(MoStub.all.length >= 1, '武装观察器');
  assert.ok(entryOf(sb), '扫描武装');
  sb.zuCerSetPref(false);
  assert.equal(sb.zuCerEnabled(), false, '关');
  assert.equal(sb.zuCerEntries.length, 0, '条目清空');
  assert.equal(chipIn(sess.banner), null, 'chip 移除');
  assert.ok(MoStub.all.every((m) => m.disconnected), '观察器断开');
});

test('接线源码锁：06 分区行在 zu-qresume 之后、09 认领与回填、12 boot 挂载', () => {
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const qres = dom.indexOf('class="zu-qresume"');
  const errRow = dom.indexOf('class="zu-err-retry"');
  const minsSel = dom.indexOf('class="zu-err-mins"');
  assert.ok(qres >= 0 && errRow > qres, '聊天报错自动重试行在限额续跑之后（ZCode 增强·第二项）');
  assert.ok(minsSel > 0 && minsSel < errRow && errRow - minsSel < 800, '间隔下拉与开关同排且在下拉在左、开关在右（v628 用户规格）');
  for (const v of ['1', '3', '5', '10', '15', '30']) assert.ok(dom.indexOf('value="' + v + '"') > 0, '下拉含 ' + v + ' 分钟档');
  assert.match(dom, /\.zu-settings \.zu-err-pair\{order:2;display:flex;align-items:center;gap:6px;min-width:0;flex:0 0 auto;margin-left:auto\}/, 'pair 贴行右缘（无 order 规则时控件组停在标题左侧，v628 用户截图实报）');
  assert.match(dom, /\.zu-settings \.zu-err-pair>input\[type=checkbox\]\{align-self:flex-start\}/, '开关与标题首行对齐（pair 内 center 会让矮开关下沉，其它开关行 offsetTop≈12px）');
  assert.ok(dom.indexOf('.zu-settings .zu-ac-mode,.zu-settings .zu-err-mins,.zu-settings .zu-cm-model,.zu-settings .zu-cm-level{') > 0, '下拉并入 .zu-ac-mode 选择器组（自绘箭头同款外观，零新增字面量；独立压缩模型 v914 起同组并入 .zu-cm-model／.zu-cm-level）');
  const set = readOverlayPart('09-instance-settings-and-notes.js');
  const changeAt = set.indexOf('classList.contains("zu-err-retry")');
  assert.ok(changeAt > 0 && set.indexOf('zuCerSetPref', changeAt) - changeAt < 200, '09 change 认领开关');
  const minsAt = set.indexOf('classList.contains("zu-err-mins")');
  assert.ok(minsAt > 0 && set.indexOf('zuCerSetMins', minsAt) - minsAt < 200, '09 change 认领下拉');
  assert.ok(set.indexOf('zuCerEnabled') > 0 && set.indexOf('zuCerMins') > 0, '09 syncPanel 回填真值');
  const boot = readOverlayPart('12-instance-mount-and-boot.js');
  const qarBoot = boot.indexOf('zuQarBoot');
  const cerBoot = boot.indexOf('zuCerBoot');
  assert.ok(cerBoot > qarBoot && boot.indexOf('if (typeof zuCerBoot === "function") zuCerBoot()') > 0, '12 分片 spawnInstance 末尾幂等启动');
});

test('SnowFX 4.1 · F10：自动重试真的发出去的那一刻给雪景一个 retry 事件（只在发送成功时；没有雪景会话时零影响）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess, makeBridgeStub(sess, [
    { kind: 'turnHeader', rowId: 6, turnId: 't1' },
    userRow({ rowId: 7, text: MSG, epilogueStart: MSG.length }),
    { kind: 'assistantText', rowId: 8, text: '' },
  ]));
  enable(sb);
  sb.zuCerScan();
  const en = entryOf(sb);
  const events = [];
  sb.zuThemeSession = { themeEvent(kind) { events.push(kind); } };
  fireNow(sb, en);
  assert.deepEqual(events, ['retry'], '发送成功恰一次 retry 事件');
  assert.equal(sb.FATAL.cerErr || 0, 0, '无异常计数');
});

/* ---------- DOM 性能批：body 观察器按相关性预过滤 ----------
 * 「每 10 拍强制重扫」的 tick 链只在有条目时才点着，零条目时同样只能靠观察器。预过滤只在「完全空闲」
 * （无条目且上次扫描没见到 1302 横幅）时生效：此时一次扫描本就什么都不做。横幅增删、横幅上的错误码改写、
 * 未知记录、有条目时都沿原路径对账。唤醒数＝排出去抖定时器的次数；扫描数＝横幅选择器的查询次数。 */
test('观察器预过滤：完全空闲时无关流式记录与非横幅上的错误码属性不排去抖、不扫页；横幅增删、横幅上错误码改写、未知记录、有条目时照常对账', async () => {
  const sess = buildSession({ mountless: true });   // 窗格未挂进文档：启动即空闲
  roots.add(sess.body);
  const sb = makeSandbox(sess, makeBridgeStub(sess, [userRow()]));
  enable(sb);
  const scans = [];
  const doc = sb.document, orig = doc.querySelectorAll;
  doc.querySelectorAll = function (sel) { if (sel === sb.ZU_CER_BANNER_SEL) scans.push(1); return orig.call(this, sel); };
  sb.zuCerBoot();
  assert.equal(scans.length, 1, '启动首扫一次');
  assert.equal(sb.zuCerEntries.length, 0, '空闲：无条目');
  const bodyObs = MoStub.all.find((m) => !m.disconnected && m.target === doc.body && m.opts && m.opts.subtree);
  assert.ok(bodyObs, 'body 观察器已挂');
  const MS = sb.ZU_CER_DEBOUNCE_MS;
  const settle = () => new Promise((r) => setTimeout(r, MS + 80));
  const debounceT = () => sb.__scheduled.filter((t) => t.ms === MS).length;
  const text = () => ({ nodeType: 3 });
  const attach = (parent, child) => { child._parent = parent; parent.children.push(child); };
  const detach = (parent, child) => { parent.children = parent.children.filter((x) => x !== child); child._parent = null; };
  const timeline = makeEl('div'), other = makeEl('div');
  attach(sess.body, timeline); attach(sess.body, other);
  const idle = scans.length, t0 = debounceT();
  /* 无关流式 + 非横幅元素上的 data-error-code 属性记录 */
  for (let i = 0; i < 50; i++) {
    bodyObs.cb([{ type: 'childList', target: timeline, addedNodes: i % 2 ? [text()] : [makeEl('span')], removedNodes: [] }]);
    if (i % 10 === 0) {
      other.setAttribute('data-error-code', String(i));
      bodyObs.cb([{ type: 'attributes', target: other, attributeName: 'data-error-code', addedNodes: [], removedNodes: [] }]);
    }
  }
  assert.equal(debounceT(), t0, '无关记录不排去抖');
  await settle();
  assert.equal(scans.length, idle, '无关记录不扫页');
  /* 未知形状 → 沿原路径对账 */
  bodyObs.cb([{ type: 'childList' }]);
  assert.equal(debounceT(), t0 + 1, '未知记录照常排去抖');
  await settle();
  assert.equal(scans.length, idle + 1, '未知记录照常扫页');
  /* 带横幅的整棵窗格插入 → 相关：一批只排一次去抖、扫一次并武装 */
  attach(sess.body, sess.pane);
  bodyObs.cb([{ type: 'childList', target: sess.body, addedNodes: [sess.pane], removedNodes: [] },
    { type: 'childList', target: timeline, addedNodes: [text()], removedNodes: [] }]);
  assert.equal(debounceT(), t0 + 2, '批中任一相关：恰排一次去抖');
  await settle();
  assert.equal(scans.length, idle + 2, '恰扫一次');
  assert.equal(sb.zuCerEntries.length, 1, '横幅照常武装');
  /* 有条目：无关记录照常对账 */
  let live = scans.length;
  bodyObs.cb([{ type: 'childList', target: timeline, addedNodes: [text()], removedNodes: [] }]);
  assert.equal(debounceT(), t0 + 3, '有条目：无关记录照常排去抖');
  await settle();
  assert.equal(scans.length, live + 1, '有条目：无关记录照常扫页');
  /* 横幅上错误码原地改写（1302 → 1308）→ 相关：条目清理 */
  sess.banner.setAttribute('data-error-code', '1308');
  bodyObs.cb([{ type: 'attributes', target: sess.banner, attributeName: 'data-error-code', addedNodes: [], removedNodes: [] }]);
  assert.equal(debounceT(), t0 + 4, '横幅上错误码改写排去抖');
  await settle();
  assert.equal(sb.zuCerEntries.length, 0, '错误换了：条目清理');
  await settle();   // 条目清理摘 chip，桩的 removeChild 会给 body 观察器补送一条最小形状记录（未知→对账一次），等它结算完
  /* 回到空闲（横幅在场但非 1302 且无条目：此后无关记录可过滤） */
  const back = scans.length, t1 = debounceT();
  for (let i = 0; i < 20; i++) bodyObs.cb([{ type: 'childList', target: timeline, addedNodes: [text()], removedNodes: [] }]);
  await settle();
  assert.equal(scans.length, back, '回到空闲：无关记录被过滤');
  assert.equal(debounceT(), t1, '回到空闲：不排去抖');
  /* 横幅本体被移除（连窗格一起）→ 相关 */
  detach(sess.body, sess.pane);
  bodyObs.cb([{ type: 'childList', target: sess.body, addedNodes: [], removedNodes: [sess.pane] }]);
  assert.equal(debounceT(), t1 + 1, '横幅移除排去抖');
  await settle();
  assert.equal(scans.length, back + 1, '横幅移除扫页');
  assert.equal(sb.FATAL.cerErr, undefined);
});
