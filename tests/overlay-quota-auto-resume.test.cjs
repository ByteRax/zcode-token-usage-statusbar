'use strict';
const test = require('node:test');
const afterEach = require('node:test').afterEach;
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

/* 套餐限额恢复自动续跑分片：
 * 横幅文案解析、region/sid 归属、记录与去重/改口、冷却、sid 缺失 fail-closed、
 * 开关关零足迹、恢复确认三态（恢复放行/未恢复重试+强刷/无数据按宿主时间放行）、
 * 发送链与各拒绝分支（草稿/流式/发送键/桥未就绪/会话切换）、3 次放弃、
 * tooltip 状态行、localStorage 读回只采纳可见横幅、01 分片接缝源码锁、
 * v627 两阶段发送（宿主 v4 发送键 disabled=!canSend、canSend 必要条件是草稿非空）、
 * v627 跨会话识别 / 到点即办 / 自动切会话（空闲门、认领、发完切回）；第二轮参数定案（2026-12-05）：
 * 发送成功后可抢视图一律切回、切回等宿主清空草稿（就绪驱动）、切换在途续拍到桥就绪、放弃后 10 分钟再一轮。
 * 全部用注入的桩 DOM / 桥 / localStorage，真实时钟只做相对运算（无 Date mock）。 */

const SRC = readOverlayPart('05-quota-auto-resume.js');
const BANNER_TEXT = '已达到 5 小时的使用上限。您的限额将在 2026-12-04 15:00:38 重置。';
/* 动态未来时刻横幅：写死日期的夹具到点即腐烂（第 4 轮审查 MINOR），一律用相对时刻生成 */
function futureBannerText(minAhead) {
  const d = new Date(Date.now() + minAhead * 60000);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return '您的限额将在 ' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) +
    ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) + ' 重置。';
}

/* ---------- 极简 DOM 桩（回链字段不可枚举，防差分炸弹） ---------- */
const SEL_RE = /^\[([a-zA-Z-]+)(?:="([^"]*)")?\]$/;
function matchSel(el, sel) {
  const m = SEL_RE.exec(sel);
  if (!m) return false;
  const v = el.getAttribute(m[1]);
  if (m[2] === undefined) return v != null && v !== '';
  return v === m[2];
}
function makeEl(name) {
  const el = {
    tagName: name || 'div',
    attrs: Object.create(null),
    children: [],
    _clicked: 0,
    _text: '',
    api: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    /* 宿主把变更落到 DOM 的通知入口：appendChild/remove 通知子节点变更，disabled 赋值通知属性变更 */
    appendChild(c) { c._parent = this; this.children.push(c); notifyChild(this); return c; },
    remove() {
      const p = this._parent;
      if (p) p.children = p.children.filter((x) => x !== this);
      this._parent = null;
      if (p) notifyChild(p);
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
/* 桩里只有「同时观察属性与子节点」的观察器（分片的发送等待观察器）会收到送达；body 观察器
 * （childList+subtree、不观察属性）保持静默，既有用例的时序不变。 */
function moDeliver(owner, record) {
  for (const mo of MoStub.all) {
    if (mo.disconnected || !mo.target || !mo.opts || !mo.opts.attributes || !mo.opts.childList) continue;
    const f = mo.opts.attributeFilter;
    if (record.type === 'attributes' && f && f.indexOf('disabled') < 0) continue;
    if (mo.target === owner || (mo.target.contains && mo.target.contains(owner))) mo.cb([record]);
  }
}
function notifyChild(host) { moDeliver(host, { type: 'childList' }); }
function notifyDisabled(el) { moDeliver(el, { type: 'attributes', attributeName: 'disabled' }); }

/* 会话夹具：pane[data-session-id] > region > (banner, card > (input, send))；chip 挂 pane 下。
 * 发送键按宿主 v4 事实建模：disabled = !canSend，canSend 的必要条件是草稿去空白非空（空草稿即禁用）；
 * 文案写入后的翻转时机由 opts.reactDelayMs 控制——0 同步（既有用例只测门控不测时序）、>0 定时器异步、
 * 'manual' 由用例调 sess.reactFlip() 模拟 React 提交、Infinity 宿主永不启用。
 * opts.textLag 建模真机实测（2026-12-05 探针）：宿主的 Lexical 写入延迟生效——setText 返回时 getText 仍是
 * 旧值，reactFlip() 时才按序生效并翻转发送键；sess.onSetText 可在写入瞬间注入事件。
 * opts.mountless（v627 跨会话夹具）：会话区不挂进文档（没在前台的中断会话）。 */
function buildSession(opts) {
  opts = opts || {};
  const body = makeEl('body');
  if (!opts.mountless) roots.add(body);
  const pane = makeEl('pane');
  if (opts.sid !== null) pane.setAttribute('data-session-id', opts.sid || 'session_aaa');
  const region = makeEl('region');
  const banner = makeEl('banner');
  banner.setAttribute('data-testid', 'v4-session-quota-banner');
  banner.textContent = opts.bannerText || BANNER_TEXT;
  const card = makeEl('card');
  const input = makeEl('input');
  input.setAttribute('data-testid', 'v4-composer-input');
  if (opts.bridge !== false) input.setAttribute('data-e2e-lexical-bridge', 'ready');
  const sess = { body, pane, region, banner, card, input, send: null, chip: null, reactDelayMs: opts.reactDelayMs === undefined ? 0 : opts.reactDelayMs, textLag: !!opts.textLag, onSetText: null };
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
  sess.send = send;
  card.appendChild(input);
  card.appendChild(send);
  region.appendChild(banner);
  region.appendChild(card);
  pane.appendChild(region);
  const chip = makeEl('chip');
  region.appendChild(chip);   // 额度 chip 实际挂在输入卡工具行（region 内），tooltip 状态行按 contains 归属
  sess.chip = chip;
  if (!opts.mountless) body.appendChild(pane);
  reactFlip();   // 初始按草稿推导（空草稿 = 发送键禁用）
  return sess;
}

/* document 桩：v627 的输入监听（keydown/pointerdown/wheel/input 捕获）记在 _listeners，用例据此模拟用户输入 */
function docStub(body) {
  const listeners = Object.create(null);
  return {
    body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    _listeners: listeners,
  };
}

/* 每例收尾停掉本例沙箱：分片的 30 秒对账链、唤醒与切回都是真实定时器，留着会串进后面的用例
 * （MoStub.all 是全文件共享的，迟到的对账会新建发送等待观察器，lastObs() 就指错对象）。 */
const liveSandboxes = [];
afterEach(() => { for (const sb of liveSandboxes.splice(0)) { try { sb.zuQarStop(); } catch (e) { } } });

function makeSandbox(sess) {
  const store = new Map();
  const doc = docStub(sess ? sess.body : makeEl('body'));
  const sb = {
    L: (zh) => zh,
    state: { data: {} },
    stale: () => false,
    FATAL: {},
    MY_GEN: 1,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      _store: store,
    },
    document: doc,
    __listeners: doc._listeners,
    MutationObserver: MoStub,
    /* 真实定时器 + 记账：用例按 ms 找到分片挂的 deadline 并断言结算后已清 */
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); sb.__scheduled.push({ id, ms }); return id; },
    clearTimeout: (id) => { sb.__cleared.push(id); clearTimeout(id); },
    __scheduled: [],
    __cleared: [],
    pluginRequest: (action, payload) => { sb.__reqs.push({ action, payload }); return undefined; },
    __reqs: [],
  };
  liveSandboxes.push(sb);
  vm.runInNewContext(SRC, sb, { filename: '05-quota-auto-resume.js' });
  return sb;
}

/* 跨会话夹具（v627）：cur 是前台会话，它的 pane 兼作主窗格（真机上 v4-session-pane-workspace-main 与
 * data-session-id 同节点）；goal 是没在前台的中断会话（会话区不在文档里）。侧栏 li[data-testid="task-item-<sid>"]
 * 的 click() 模拟宿主切会话：主窗格改 data-session-id、换上目标会话区。opts.deadClick 点了不切；opts.noItem 不建 goal 的侧栏项；
 * opts.flipDelayMs 点击后过这么久才换会话（真机约 0.15 秒，缺省同步）；opts.goalReact 是 goal 会话的 reactDelayMs。 */
function buildWorld(opts) {
  opts = opts || {};
  const curSid = opts.curSid || 'session_cur';
  const goalSid = opts.goalSid || 'session_goal';
  const cur = buildSession({ sid: curSid, draft: opts.curDraft });
  cur.banner.remove();   // 前台会话没有限额横幅
  const goal = buildSession({ sid: goalSid, mountless: true, bridge: opts.bridge, reactDelayMs: opts.goalReact });
  if (opts.banner === false) goal.banner.remove();
  const main = cur.pane;
  main.setAttribute('data-testid', 'v4-session-pane-workspace-main');
  const sessions = { [curSid]: cur, [goalSid]: goal };
  for (const sid of opts.extra || []) sessions[sid] = buildSession({ sid, mountless: true });   // 更多不在场的中断会话
  const items = {};
  const world = { cur, goal, main, items, sessions, switched: [] };
  function switchTo(sid) {
    world.switched.push(sid);
    main.setAttribute('data-session-id', sid);
    for (const c of main.children.slice()) c.remove();
    main.appendChild(sessions[sid].region);
  }
  for (const sid of Object.keys(sessions)) {
    if (sid === goalSid && opts.noItem) continue;
    const li = makeEl('li');
    li.setAttribute('data-testid', 'task-item-' + sid);
    li.click = function () {
      this._clicked++;
      if (opts.deadClick) return;
      if (opts.flipDelayMs) setTimeout(() => switchTo(sid), opts.flipDelayMs); else switchTo(sid);
    };
    cur.body.appendChild(li);
    items[sid] = li;
  }
  return world;
}
const idle = (sb) => { sb.zuQarLastInput = Date.now() - sb.ZU_QR_IDLE_MS - 1000; };
const dbListOf = (sid, resetAt) => ({ quota_interrupted: [{ sid, reset_at: resetAt, at: Date.now() - 3600000 }] });
const wakes = (sb) => sb.__scheduled.filter((t) => t.ms === sb.ZU_QR_SETTLE_MS);

const bannerSel = '[data-testid="v4-session-quota-banner"]';
const inputSel = '[data-testid="v4-composer-input"]';
const sendSel = '[data-testid="v4-composer-send"]';

test('分片纪律：顶层无 setInterval、无 DOM/定时器副作用（statusRotator 切片区段契约）', () => {
  assert.ok(SRC.indexOf('setInterval(') < 0, '禁止 interval 类定时器（statusRotator 具名切片恰 2 处契约）');
  const sb = makeSandbox(null);
  assert.equal(sb.document.querySelectorAll(bannerSel).length, 0);
  assert.equal(MoStub.all.length, 0, '仅求值不启动：不产生观察器');
});

test('横幅文案解析：宿主 v4 文案按本地时区折毫秒；改版文案返回 0', () => {
  const sb = makeSandbox(null);
  const want = new Date(2026, 11, 4, 15, 0, 38).getTime();
  assert.equal(sb.zuQarParseReset(BANNER_TEXT), want);
  assert.equal(sb.zuQarParseReset('限额将在 2026-12-04T15:00:38 重置'), want);
  assert.equal(sb.zuQarParseReset('usage limit reached'), 0);
  assert.equal(sb.zuQarParseReset(''), 0);
});

test('记录与去重：横幅+composer 记为挂起；重复扫描不翻倍；改口覆盖重置时刻', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 1);
  const e = sb.zuQarEntries[0];
  assert.equal(e.sid, 'session_aaa');
  assert.equal(e.st, 'armed');
  assert.ok(e.region === sess.region);
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1, '去重');
  // 改口：宿主更新重置时刻 → 覆盖并重排尝试
  const t2 = sb.zuQarParseReset('您的限额将在 2026-12-04 16:30:00 重置。');
  assert.ok(t2 > 0);
  sess.banner.textContent = '您的限额将在 2026-12-04 16:30:00 重置。';
  e.attempts = 2;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0].resetAt, t2);
  assert.equal(sb.zuQarEntries[0].attempts, 0, '改口后尝试数重排');
});

test('fail-closed：无 data-session-id、region 无输入框、解析不出重置时刻都不记录', () => {
  const noSid = buildSession({ sid: null });
  const sb1 = makeSandbox(noSid);
  sb1.localStorage.setItem('zusage3.autoResume', '1');
  sb1.zuQarBoot();
  assert.equal(sb1.zuQarEntries.length, 0, '无 sid 不武装');

  const noInput = buildSession();
  noInput.input.remove();
  const sb2 = makeSandbox(noInput);
  sb2.localStorage.setItem('zusage3.autoResume', '1');
  sb2.zuQarBoot();
  assert.equal(sb2.zuQarEntries.length, 0, 'region 无输入框不记录');

  const bad = buildSession({ bannerText: 'quota exhausted' });
  const sb3 = makeSandbox(bad);
  sb3.localStorage.setItem('zusage3.autoResume', '1');
  sb3.zuQarBoot();
  assert.equal(sb3.zuQarEntries.length, 0, '解析不出重置时刻不记录');
});

test('开关关：零足迹——boot 不挂观察器、scan 不产生条目', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  const before = MoStub.all.length;
  sb.zuQarBoot();
  assert.equal(MoStub.all.length, before, '不挂 MutationObserver');
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 0);
  // 显式 "0" 同样关闭
  sb.zuQarSetPref(false);
  assert.equal(sb.localStorage.getItem('zusage3.autoResume'), '0');
});

test('boot 幂等：重复启动只挂一个观察器，不重复武装', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  const before = MoStub.all.length;
  sb.zuQarBoot();
  sb.zuQarBoot();
  sb.zuQarBoot();
  assert.equal(MoStub.all.length, before + 1);
  assert.equal(sb.zuQarEntries.length, 1);
});

test('发送成功链：到点后 setText(继续文案)+send.click，条目终结并记 lastFire；无额度数据不发刷新请求', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.resetAt = Date.now() - 600000;   // 已过重置时刻+缓冲
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。']);
  assert.equal(sess.send._clicked, 1);
  assert.equal(sb.zuQarEntries.length, 0, '发送后条目移除');
  assert.ok(sb.zuQarLastFire.session_aaa > 0, 'lastFire 记账');
  const pend = JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]');
  assert.equal(pend.length, 0, '镜像同步清空');
  assert.equal(sb.__reqs.length, 0, '无额度数据按宿主时间放行，不发 quota-refresh');
});

test('拒绝分支：草稿非空不覆盖直接终结', () => {
  const sess = buildSession({ draft: '用户自己的草稿' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, []);
  assert.equal(sess.send._clicked, 0);
  assert.equal(sb.zuQarEntries.length, 0, '终结不重试');
  assert.ok(!sb.zuQarLastFire.session_aaa, '未发送不记 lastFire');
});

test('拒绝分支：正在生成（v4-stop 在场）= 用户已手动续跑，静默终结', () => {
  const sess = buildSession();
  const stop = makeEl('stop');
  stop.setAttribute('data-testid', 'v4-stop');
  sess.card.appendChild(stop);
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, []);
  assert.equal(sb.zuQarEntries.length, 0);
});

test('重试分支：桥未就绪 / 发送键节点缺失 → +2min 重试；第 3 次放弃', () => {
  for (const mode of ['nobridge', 'nosend']) {
    const opts = mode === 'nobridge' ? { bridge: false } : {};
    const sess = buildSession(opts);
    if (mode === 'nosend') sess.send.remove();   // 发送键节点缺席（生成中由 v4-stop 顶替、远端不可发送等）；disabled 本身不是写前闸门（见两阶段发送用例）
    const sb = makeSandbox(sess);
    sb.localStorage.setItem('zusage3.autoResume', '1');
    sb.zuQarBoot();
    const e = sb.zuQarEntries[0];
    e.nextTryAt = Date.now() - 1;
    sb.zuQarProcess(Date.now());
    assert.equal(e.attempts, 1);
    assert.equal(e.st, 'armed');
    assert.ok(e.nextTryAt > Date.now(), '排程重试');
    assert.equal(sess.input.api.setCalls.length, 0);
    const pend1 = JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]');
    assert.equal(pend1.length, 1);
    assert.equal(pend1[0].attempts, 1, '尝试预算随排程落盘（跨热重载成立）');
    // 第二次仍失败
    e.nextTryAt = Date.now() - 1;
    sb.zuQarProcess(Date.now());
    assert.equal(e.attempts, 2);
    assert.equal(e.st, 'armed');
    // 第三次失败 → 放弃
    e.nextTryAt = Date.now() - 1;
    sb.zuQarProcess(Date.now());
    assert.equal(e.attempts, 3);
    assert.equal(e.st, 'gaveup');
  }
});

test('拒绝分支：会话已切换（data-session-id 变化）直接终结，不跨会话发送', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  sess.pane.setAttribute('data-session-id', 'session_other');
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, []);
  assert.equal(sb.zuQarEntries.length, 0);
});

test('恢复确认：fiveHour 窗口未恢复则强刷+重试；percent 回落或重置时刻前移即放行；无匹配窗口按宿主时间放行', () => {
  const mk = () => {
    const sess = buildSession();
    const sb = makeSandbox(sess);
    sb.localStorage.setItem('zusage3.autoResume', '1');
    sb.zuQarBoot();
    const e = sb.zuQarEntries[0];
    e.nextTryAt = Date.now() - 1;
    return { sess, sb, e };
  };
  // 未恢复：percent=100 → 强刷 + 重试
  let f = mk();
  f.sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt } } } } } };
  f.sb.zuQarProcess(Date.now());
  assert.deepEqual(f.sb.__reqs.map((r) => r.action), ['quota-refresh']);
  assert.equal(f.e.st, 'armed');
  assert.equal(f.sess.input.api.setCalls.length, 0);
  // 秒/毫秒自适应：resetsAt 以秒写入同样匹配
  f = mk();
  f.sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 100, resetsAt: Math.round(f.e.resetAt / 1000) } } } } } };
  f.sb.zuQarProcess(Date.now());
  assert.deepEqual(f.sb.__reqs.map((r) => r.action), ['quota-refresh']);
  assert.equal(f.e.st, 'armed');
  // 恢复：percent=0 → 发送，不再强刷
  f = mk();
  f.sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: f.e.resetAt } } } } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sb.__reqs.length, 0);
  assert.equal(f.sess.input.api.setCalls.length, 1);
  // 恢复：重置时刻前移 >5 分钟 → 发送
  f = mk();
  f.sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt + 600000 } } } } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sess.input.api.setCalls.length, 1);
  // 窗口重置时刻与记录差 >15 分钟 → 不算匹配 → 按宿主时间放行
  f = mk();
  f.sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt + 3600000 } } } } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sb.__reqs.length, 0);
  assert.equal(f.sess.input.api.setCalls.length, 1);
});

test('冷却：发送后 30 分钟内同会话再出横幅只记录不武装', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.ok(sb.zuQarLastFire.session_aaa, '已发送');
  // 续跑任务立刻再次打满：宿主换新横幅
  sess.banner.textContent = '您的限额将在 2026-12-04 20:30:00 重置。';
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.filter((x) => x.st === 'armed').length, 0, '冷却期内不武装');
  // 冷却过后恢复武装
  sb.zuQarLastFire.session_aaa = Date.now() - 3100000;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.filter((x) => x.st === 'armed').length, 1);
});

test('扫描清理：横幅消失但 region 在场挂起保留；region 断连且重查不到则丢弃', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 1);
  // 用户点掉横幅：region 仍连接 → 挂起保留
  sess.banner.remove();
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1, '关闭提醒不等于放弃任务');
  // 会话区整个销毁且页面里再无匹配横幅 → 丢弃
  sess.region.remove();
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 0);
});

test('tooltip 状态行：armed/gaveup/已发送三态与 pane 归属；区外元素为空串', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const armed = sb.zuQarTipStatus(sess.chip);
  assert.ok(armed.indexOf('自动发送') >= 0, '挂起态提示到点自动发送，实际：' + armed);
  // gaveup：放弃后 10 分钟内报下一轮时刻（同一中断会再来一轮），过了这个时刻仍是放弃态才报已停止
  const e = sb.zuQarEntries[0];
  e.st = 'gaveup';
  e.doneAt = Date.now();
  assert.ok(sb.zuQarTipStatus(sess.chip).indexOf('再试') >= 0, '可再一轮：不报已停止');
  e.doneAt = Date.now() - sb.ZU_QR_REROUND_MS - 1000;
  assert.ok(sb.zuQarTipStatus(sess.chip).indexOf('已停止') >= 0);
  // fired：条目已移除，按 lastFire（仅真实发送记账）+pane 显示
  sb.zuQarFinish(e, 'fired');
  assert.equal(sb.zuQarTipStatus(sess.chip), '', '无 lastFire 不显示已发送');
  sb.zuQarLastFire.session_aaa = Date.now() - 60000;
  assert.ok(sb.zuQarTipStatus(sess.chip).indexOf('已自动发送') >= 0);
  // 区外元素
  const outsider = makeEl('outsider');
  assert.equal(sb.zuQarTipStatus(outsider), '');
  assert.equal(sb.zuQarTipStatus(null), '');
});

test('持久化读回：只采纳当前文档可见且 sid+重置时刻匹配的横幅；过期条目丢弃', () => {
  const TEXT = futureBannerText(720);
  const probe = makeSandbox(null);
  const resetAt = probe.zuQarParseReset(TEXT);
  assert.ok(resetAt > Date.now(), '夹具重置时刻应在未来');
  // 可见匹配 → 采纳
  const sess = buildSession({ bannerText: TEXT, sid: 'session_bbb' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([
    { sid: 'session_bbb', resetAt, recordedAt: Date.now() - 60000, attempts: 1 },
  ]));
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0].attempts, 1, '尝试数随镜像保留');
  // 横幅已消失（会话不在场）→ 不采纳也不武装（fail-closed）
  const sess2 = buildSession({ bannerText: TEXT, sid: 'session_bbb' });
  sess2.banner.remove();
  const sb2 = makeSandbox(sess2);
  sb2.localStorage.setItem('zusage3.autoResume', '1');
  sb2.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([{ sid: 'session_bbb', resetAt, recordedAt: Date.now(), attempts: 0 }]));
  sb2.zuQarBoot();
  assert.equal(sb2.zuQarEntries.length, 0);
  // 已过期超过 10 分钟 → 丢弃
  const past = makeSandbox(null);
  past.localStorage.setItem('zusage3.autoResume', '1');
  past.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([{ sid: 'session_bbb', resetAt: Date.now() - 1200000, recordedAt: Date.now() - 7200000, attempts: 0 }]));
  past.zuQarBoot();
  assert.equal(past.zuQarEntries.length, 0);
});

test('镜像形状：localStorage 只存 sid/resetAt/recordedAt/attempts 且 ≤8 条', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const pend = JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]');
  assert.equal(pend.length, 1);
  const keys = Object.keys(pend[0]).sort().join(',');
  assert.equal(keys, 'attempts,nextTryAt,recordedAt,resetAt,sid');
});

test('v4-stop 不可见（display:none 残留）不拦截发送；可见才判手动续跑', () => {
  const sess = buildSession();
  const stop = makeEl('stop');
  stop.setAttribute('data-testid', 'v4-stop');
  stop._rect = { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
  sess.card.appendChild(stop);
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。'], '隐藏 stop 不算生成中');
  assert.equal(sb.zuQarEntries.length, 0);
});

test('额度展示门关（planQuota=false）跳过确认，按宿主横幅时刻放行且不发 quota-refresh', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.zuFeatureEnabled = () => false;   // 渲染端特性门镜像 quota_enabled=false
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 100, resetsAt: e.resetAt } } } } } };
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。']);
  assert.equal(sb.__reqs.length, 0, '门关时不发注定空转的刷新');
});

test('多源窗口同时匹配取 AND：一家未恢复不早发；全部恢复才发送', () => {
  const mk = () => {
    const sess = buildSession();
    const sb = makeSandbox(sess);
    sb.localStorage.setItem('zusage3.autoResume', '1');
    sb.zuQarBoot();
    const e = sb.zuQarEntries[0];
    e.nextTryAt = Date.now() - 1;
    return { sess, sb, e };
  };
  let f = mk();
  f.sb.state.data = { quota: { sources: {
    a: { windows: { fiveHour: { percent: 0, resetsAt: f.e.resetAt } } },
    b: { windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt } } },
  } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.e.st, 'armed', '别家账号先恢复不早发');
  assert.equal(f.sess.input.api.setCalls.length, 0);
  assert.deepEqual(f.sb.__reqs.map((r) => r.action), ['quota-refresh']);
  f.sb.state.data.quota.sources.b.windows.fiveHour.percent = 0;
  f.e.nextTryAt = Date.now() - 1;
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sess.input.api.setCalls.length, 1, '全部恢复才发送');
});

test('region 上溯不越窗格根：首个含输入框祖先在窗格之上时 sid 取空，fail-closed 不武装', () => {
  const body = makeEl('body');
  roots.add(body);
  const wrap = makeEl('wrap');
  const paneA = makeEl('pane');
  paneA.setAttribute('data-session-id', 'session_a');
  const paneB = makeEl('pane');
  paneB.setAttribute('data-session-id', 'session_b');
  for (const pane of [paneA, paneB]) {
    const region = makeEl('region');
    const input = makeEl('input');
    input.setAttribute('data-testid', 'v4-composer-input');
    region.appendChild(input);
    pane.appendChild(region);
    wrap.appendChild(pane);
  }
  const banner = makeEl('banner');
  banner.setAttribute('data-testid', 'v4-session-quota-banner');
  banner.textContent = BANNER_TEXT;
  wrap.appendChild(banner);   // 横幅与两个窗格同级：上溯到的首个含输入框祖先=wrap（越过了 pane 根）
  body.appendChild(wrap);
  const sb = makeSandbox({ body });
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 0, '取不到唯一 sid 不武装（不跨会话发送）');
});

test('stale 换代：tick 下一拍自停并断开观察器、清挂起', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 1);
  const obs = MoStub.all[MoStub.all.length - 1];
  sb.stale = () => true;   // 新代已注入，本代守卫翻转
  sb.zuQarTick();
  assert.equal(obs.disconnected, true, '观察器断开');
  assert.equal(sb.zuQarEntries.length, 0);
});

test('stale/非 ok 源不参与确认也不否决：陈旧 percent=100 不再拖成 gaveup；全 stale 按宿主时刻放行', () => {
  const mk = () => {
    const sess = buildSession();
    const sb = makeSandbox(sess);
    sb.localStorage.setItem('zusage3.autoResume', '1');
    sb.zuQarBoot();
    const e = sb.zuQarEntries[0];
    e.nextTryAt = Date.now() - 1;
    return { sess, sb, e };
  };
  // 一家 ok 已恢复 + 一家 stale（陈旧 percent=100）：stale 不否决 → 发送
  let f = mk();
  f.sb.state.data = { quota: { sources: {
    a: { windows: { fiveHour: { percent: 0, resetsAt: f.e.resetAt } } },
    b: { stale: true, windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt } } },
  } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sess.input.api.setCalls.length, 1, 'stale 源不否决');
  // 非 ok（error）源同理
  f = mk();
  f.sb.state.data = { quota: { sources: {
    a: { windows: { fiveHour: { percent: 0, resetsAt: f.e.resetAt } } },
    b: { status: 'error', windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt } } },
  } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sess.input.api.setCalls.length, 1);
  // 全部 stale → 无匹配 → 按宿主横幅时间放行且不发刷新
  f = mk();
  f.sb.state.data = { quota: { sources: {
    a: { stale: true, windows: { fiveHour: { percent: 100, resetsAt: f.e.resetAt } } },
  } } };
  f.sb.zuQarProcess(Date.now());
  assert.equal(f.sess.input.api.setCalls.length, 1);
  assert.equal(f.sb.__reqs.length, 0);
});

test('ok 且未 stale 的未恢复源仍然否决（AND 语义不受 stale 过滤削弱）', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.state.data = { quota: { sources: {
    a: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } },
    b: { windows: { fiveHour: { percent: 100, resetsAt: e.resetAt } } },
  } } };
  sb.zuQarProcess(Date.now());
  assert.equal(e.st, 'armed');
  assert.deepEqual(sb.__reqs.map((r) => r.action), ['quota-refresh']);
});

test('nextTryAt 随镜像落盘并在读回时保留（热重载不提前烧重试预算）', () => {
  const TEXT = futureBannerText(240);
  const probe = makeSandbox(null);
  const resetAt = probe.zuQarParseReset(TEXT);
  const sess = buildSession({ bannerText: TEXT, sid: 'session_ntr' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  const due = Date.now() - 1;
  const retryAt = Date.now() + 60000;
  sb.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([
    { sid: 'session_ntr', resetAt, recordedAt: Date.now() - 60000, attempts: 1, nextTryAt: retryAt },
  ]));
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0].attempts, 1);
  assert.equal(sb.zuQarEntries[0].nextTryAt, retryAt, '重试时刻保留，不按缓冲时刻重置');
  assert.ok(sb.zuQarEntries[0].nextTryAt > due);
});

test('提前恢复检测：挂起满 5 分钟且额度数据已恢复 → 不等横幅时刻提前发送；不新增任何请求', () => {
  const sess = buildSession({ bannerText: futureBannerText(120), sid: 'session_early' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  assert.ok(e.nextTryAt > Date.now(), '夹具：横幅时刻在未来，条目未到期');
  e.recordedAt = Date.now() - 360000;   // 挂起 6 分钟（>PROBE/EARLY）
  // nextTryAt 仍在未来（resetAt 未到）——到点前
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。'], '重置卡提前恢复即提前续跑');
  assert.equal(sb.zuQarEntries.length, 0);
  assert.deepEqual(sb.__reqs, [], '早发不新增任何请求（检测依托既有低频轮询，v603 撤 poke）');
});

test('提前恢复的门：挂起不足 5 分钟不早发；数据 stale 不早发；额度门关不早发', () => {
  const FUTURE = futureBannerText(180);
  // 挂起 1 分钟 + 已恢复 → 不早发
  let sess = buildSession({ bannerText: FUTURE, sid: 'session_gate1' });
  let sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  let e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 60000;
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [], '数据管道至少一轮刷新前不早发');
  assert.equal(e.st, 'armed');
  // 挂起 6 分钟 + stale 数据 → 不早发
  sess = buildSession({ bannerText: FUTURE, sid: 'session_gate2' });
  sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 360000;
  sb.state.data = { quota: { sources: { s1: { stale: true, windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [], 'stale 数据不构成提前恢复');
  assert.equal(e.st, 'armed');
  // 挂起 6 分钟 + 门关 → 不早发（无数据通道，照旧等横幅时刻）
  sess = buildSession({ bannerText: FUTURE, sid: 'session_gate3' });
  sb = makeSandbox(sess);
  sb.zuFeatureEnabled = () => false;
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 360000;
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [], '门关时无早发路径');
  assert.deepEqual(sb.__reqs, [], '门关不发任何请求');
  assert.equal(e.st, 'armed');
});

test('数据整体缺席（无 quota 键）不早发：到点路径才按宿主时刻放行', () => {
  const sess = buildSession({ bannerText: futureBannerText(120), sid: 'session_absent' });
  const sb = makeSandbox(sess);
  sb.state.data = {};   // quota_enabled 关 + 无重置徽标链：主进程从不推 quota（第 4 轮审查 MAJOR-1 现场）
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 360000;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [], '零证据不构成明确恢复');
  assert.equal(e.st, 'armed');
});

test('早发预算独立：早发 defer 三次只停早发（earlyDone），不烧到点预算，到点仍可正常发送', () => {
  const sess = buildSession({ bannerText: futureBannerText(120), sid: 'session_eb', bridge: false });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 360000;
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };   // 额度已恢复，仅通道未就绪
  for (let k = 0; k < 3; k++) {
    e.earlyNext = Date.now() - 1;   // 模拟时间流逝越过早发重试间隔
    sb.zuQarProcess(Date.now());
  }
  assert.equal(e.st, 'armed', '早发耗尽不 gaveup');
  assert.equal(e.earlyDone, true);
  assert.equal(e.attempts, 0, '到点预算未被早发预烧');
  assert.deepEqual(sess.input.api.setCalls, []);
  sess.input.setAttribute('data-e2e-lexical-bridge', 'ready');   // 桥就绪 + 到点
  e.resetAt = Date.now() - 600000;
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。'], '到点路径预算重新计');
});

test('宿主改口出新重置时刻：早发三字段归零，新窗早发可再试', () => {
  const sess = buildSession({ bannerText: futureBannerText(120), sid: 'session_rearm', bridge: false });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - 360000;
  sb.state.data = { quota: { sources: { s1: { windows: { fiveHour: { percent: 0, resetsAt: e.resetAt } } } } } };
  for (let k = 0; k < 3; k++) {
    e.earlyNext = Date.now() - 1;
    sb.zuQarProcess(Date.now());
  }
  assert.equal(e.earlyDone, true, '旧窗早发预算耗尽');
  const NEW = futureBannerText(600);
  sess.banner.textContent = NEW;
  sb.zuQarScan();
  assert.equal(e.attempts, 0);
  assert.equal(e.earlyDone, false, '改口归零早发预算（v610）');
  assert.ok(e.earlyAttempts === 0 || e.earlyAttempts == null);
  sess.input.setAttribute('data-e2e-lexical-bridge', 'ready');
  sb.state.data.quota.sources.s1.windows.fiveHour.resetsAt = sb.zuQarParseReset(NEW);   // 新窗数据
  e.earlyNext = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, ['继续刚才因套餐额度用尽而中断的任务。'], '新窗早发可再试');
});

/* ---------- v627 两阶段发送：宿主 v4 发送键 disabled = !canSend，canSend 的必要条件是草稿非空 ----------
 * 空草稿时发送键恒 disabled；本功能又要求草稿为空才允许发送——写前判定 send.disabled 让三次尝试
 * 全部走「+2min 重试」直到放弃（2026-12-05 真机事故：Goal 会话 05:49 触限、06:03 重置后未续跑）。 */
const RESUME_TEXT = '继续刚才因套餐额度用尽而中断的任务。';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 等条件成立即返回（上限内轮询）：多步定时器链的用例不靠固定 sleep 估时，负载高时不假红 */
async function until(cond, maxMs = 2000, step = 10) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < maxMs) await sleep(step);
  return cond();
}
function armedSandbox(opts) {
  const sess = buildSession(opts);
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  return { sess, sb, e: sb.zuQarEntries[0] };
}
const lastObs = () => MoStub.all[MoStub.all.length - 1];
const deadlineOf = (sb) => sb.__scheduled.filter((t) => t.ms === sb.ZU_QR_SEND_WAIT_MS);

test('真机事故复现：空草稿时发送键 disabled 不再挡在写前——写入文案后等宿主启用再点击', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  assert.equal(sess.send.disabled, true, '夹具前提：空草稿时宿主发送键禁用');
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '写前门控全过即写入文案');
  assert.equal(sess.send._clicked, 0, '宿主尚未启用发送键：不点');
  assert.equal(e.sending, true, '等待期间标记 sending');
  assert.equal(e.st, 'armed');
  sess.reactFlip();   // React 提交：移除 disabled 属性
  assert.equal(sess.send._clicked, 1, 'disabled 属性变更驱动点击');
  assert.equal(sb.zuQarEntries.length, 0, '已发送：条目移除');
  assert.ok(sb.zuQarLastFire.session_aaa > 0, 'lastFire 记账');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]').length, 0, '镜像同步清空');
  assert.equal(lastObs().disconnected, true, '等待观察器结算后断开');
});

test('宿主异步提交（定时器时延）同样由属性变更驱动点击；deadline 定时器结算后清理', async () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 20 });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(sess.send._clicked, 0);
  const dl = deadlineOf(sb);
  assert.equal(dl.length, 1, '挂了 deadline 兜底');
  assert.ok(await until(() => sess.send._clicked === 1 && sb.__cleared.includes(dl[0].id) && lastObs().disconnected, 1000),
    '宿主提交后自动点击，deadline 结算与观察器断开随后到位');
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '已发送不清草稿（宿主自行清空）');
  assert.equal(sb.zuQarEntries.length, 0);
  assert.ok(sb.__cleared.includes(dl[0].id), 'deadline 定时器已清');
  assert.equal(lastObs().disconnected, true, '等待观察器已断开');
});

test('宿主始终不启用发送键：每次超时后清回空、+2min 重试，第 3 次放弃，全程零点击', async () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: Infinity });
  sb.ZU_QR_SEND_WAIT_MS = 15;
  for (let n = 1; n <= 3; n++) {
    e.nextTryAt = Date.now() - 1;
    sb.zuQarProcess(Date.now());
    assert.equal(sess.input.api.setCalls.length, 2 * n - 1, '第 ' + n + ' 次：已写入文案');
    assert.equal(sess.input.api.text, RESUME_TEXT);
    assert.equal(e.sending, true);
    assert.ok(await until(() => sess.input.api.setCalls.length === 2 * n && e.sending === false && e.attempts === n, 1000),
      '第 ' + n + ' 次：超时后清回空、等待结算并计一次尝试');
    assert.equal(sess.input.api.text, '');
    assert.equal(e.sending, false, '第 ' + n + ' 次：等待已结算');
    assert.equal(sess.send._clicked, 0);
    assert.equal(e.attempts, n);
    if (n < 3) {
      assert.equal(e.st, 'armed');
      assert.ok(e.nextTryAt > Date.now(), '排程重试');
      assert.equal(sb.zuQarEntries.length, 1);
    }
  }
  assert.equal(e.st, 'gaveup');
  assert.ok(e.doneAt > 0, '异步放弃也落定 doneAt（tooltip 保留 30 分钟）');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]').length, 0, '放弃条目不进镜像');
  assert.equal(lastObs().disconnected, true, '等待观察器已断开');
  sess.reactFlip();   // 宿主此后才提交：观察器已断、deadline 已清
  assert.equal(sess.send._clicked, 0, '迟到的启用不再点击');
});

test('等待期间用户改动草稿：不发送、不清用户输入、条目终结', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  sess.input.api.text = RESUME_TEXT + '（用户补充）';   // 等待窗口内用户接着输入
  sess.reactFlip();
  assert.equal(sess.send._clicked, 0, '草稿已不是本次写入：不发');
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '用户已改动：不清草稿');
  assert.equal(sess.input.api.text, RESUME_TEXT + '（用户补充）');
  assert.equal(sb.zuQarEntries.length, 0, '条目终结（用户在场接管）');
  assert.ok(!sb.zuQarLastFire.session_aaa);
});

test('等待期间会话切换：不跨会话发送、清回本次文案、条目终结', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  sess.pane.setAttribute('data-session-id', 'session_other');
  sess.reactFlip();
  assert.equal(sess.send._clicked, 0);
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, ''], '草稿仍是本次文案：清回空');
  assert.equal(sb.zuQarEntries.length, 0);
  assert.ok(!sb.zuQarLastFire.session_aaa);
});

test('等待期间会话区断连：不发、清回本次文案、条目终结', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  sess.region.remove();
  sess.reactFlip();
  assert.equal(sess.send._clicked, 0);
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, '']);
  assert.equal(sb.zuQarEntries.length, 0);
});

test('等待期间用户手动发送（发送键被 v4-stop 顶替、composer 被宿主清空）：不重复发送、条目终结', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  sess.input.api.text = '';   // 宿主提交后清空 composer
  sess.send.remove();         // React 提交：发送键换成 v4-stop（子节点变更送达 → 立即收尾）
  assert.equal(sess.send._clicked, 0, '发送键已不在：不发');
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '草稿已被宿主清空：不再写');
  assert.equal(sb.zuQarEntries.length, 0, '用户已手动续跑：条目终结');
  assert.ok(!sb.zuQarLastFire.session_aaa);
  const stop = makeEl('stop');
  stop.setAttribute('data-testid', 'v4-stop');
  sess.card.appendChild(stop);
  assert.equal(lastObs().disconnected, true, '等待观察器已断开');
});

test('等待期间换代（stale）：本代不发、清回空并丢弃，旧代不把条目写回镜像', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  sb.stale = () => true;
  sess.reactFlip();
  assert.equal(sess.send._clicked, 0);
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, '']);
  assert.equal(sb.zuQarEntries.length, 0);
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]').length, 0);
});

test('等待期间关闭开关：zuQarStop 立即中止等待（清回空、断观察器、清 deadline）', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  const dl = deadlineOf(sb);
  assert.equal(dl.length, 1);
  sb.zuQarSetPref(false);
  assert.equal(sess.send._clicked, 0);
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, ''], '关闭即清回空');
  assert.equal(e.sending, false);
  assert.equal(lastObs().disconnected, true);
  assert.ok(sb.__cleared.includes(dl[0].id), 'deadline 定时器已清');
  sess.reactFlip();   // 关闭后宿主才提交：不再有任何动作
  assert.equal(sess.send._clicked, 0);
  assert.equal(sess.input.api.setCalls.length, 2);
});

test('等待期间对账拍不重复尝试', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual' });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(e.attempts, 1, 'sending 条目跳过');
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT]);
  sess.reactFlip();
  assert.equal(sess.send._clicked, 1);
});

test('setText 抛错：计一次尝试重试、不点击', () => {
  const { sess, sb, e } = armedSandbox();
  sess.input.api.setText = () => { throw new Error('bridge gone'); };
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(e.attempts, 1);
  assert.equal(e.st, 'armed');
  assert.equal(e.sending, false);
  assert.equal(sess.send._clicked, 0);
  assert.equal(sb.FATAL.qrErr, 1);
});

test('send.click 抛错：清回空草稿并计一次尝试重试', () => {
  const { sess, sb, e } = armedSandbox();
  sess.send.click = () => { throw new Error('detached'); };
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, ''], '点击失败不留残迹');
  assert.equal(e.st, 'armed');
  assert.equal(e.attempts, 1);
  assert.ok(e.nextTryAt > Date.now(), '排程重试');
  assert.ok(!sb.zuQarLastFire.session_aaa, '未发送不记 lastFire');
  assert.equal(sb.FATAL.qrErr, 1);
  assert.equal(deadlineOf(sb).length, 0, '同步收尾不挂 deadline');
});

/* ---------- 真机实测建模（2026-12-05 探针，ZCode 4.1.2）：Lexical 写入延迟生效 + React 异步提交 ----------
 * setText 返回时 getText 仍是旧值、发送键仍 disabled；约 13ms 后 React 提交移除 disabled 属性（同一节点）。 */
test('真机时序：写后立即查仍是 disabled 且 getText 为旧值；宿主提交后经 disabled 属性变更点击', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual', textLag: true });
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '写前门控全过即写入文案');
  assert.equal(sess.send.disabled, true, '写后立即：宿主尚未提交，发送键仍禁用');
  assert.equal(sess.input.api.getText(), '', '写后立即：getText 仍是旧值（Lexical 延迟生效）');
  assert.equal(sess.send._clicked, 0, '不等宿主提交不点');
  assert.equal(e.sending, true);
  sess.reactFlip();   // 宿主提交：写入按序生效 → 发送键启用
  assert.equal(sess.input.api.getText(), RESUME_TEXT);
  assert.equal(sess.send._clicked, 1, 'disabled 属性变更驱动点击');
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT], '已发送不清草稿');
  assert.equal(sb.zuQarEntries.length, 0);
  assert.ok(sb.zuQarLastFire.session_aaa > 0);
});

test('写入未生效窗口内的同步收尾不留残迹：按空草稿放行清空，宿主按序生效后草稿为空', () => {
  const { sess, sb, e } = armedSandbox({ reactDelayMs: 'manual', textLag: true });
  sess.onSetText = () => { sess.send.remove(); };   // 写入瞬间发送键被顶替 → 写后立即查同步收尾
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(sess.send._clicked, 0);
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT, ''], 'getText 读到的是未生效的旧值，仍按本次写入清空（排在写入之后）');
  assert.equal(sb.zuQarEntries.length, 0, '条目丢弃');
  sess.reactFlip();   // 宿主提交：两次写入按序生效
  assert.equal(sess.input.api.getText(), '', '不留残迹');
  assert.equal(sess.input.api.text, '');
});

test('设置行位置锁（源码）：开关在「ZCode 增强」分区首位，不在「套餐额度」分区、不受 planQuota 白名单拦截', () => {
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  const iEnh = s06.indexOf('data-sec="zcode-enhance"');
  const iQr = s06.indexOf('class="zu-qresume"');
  const iAut = s06.indexOf('class="zu-q-autorun"');
  const iQuota = s06.indexOf('data-sec="quota"');
  assert.ok(iEnh >= 0 && iQr >= 0 && iAut >= 0 && iQuota >= 0);
  assert.ok(iEnh < iQr && iQr < iAut, '开关是「ZCode 增强」分区首行（q-autorun 之前）');
  assert.ok(iQr < iQuota, '开关在「套餐额度」分区开头之前（不在该分区内）');
  const s09 = readOverlayPart('09-instance-settings-and-notes.js');
  assert.ok((s09.match(/zu-qresume/g) || []).length === 2, '09 只剩 change 分支与回填两处');
  assert.ok(!/planQuota"[^\n]*zu-qresume/.test(s09), '不再受 planQuota 特性白名单拦截');
});

test('01 分片接缝（源码锁）：quotaTipHTML 双参与 showQuotaTip 传 el、状态行走 typeof 守卫', () => {
  const s01 = readOverlaySource();
  assert.ok(s01.indexOf('function quotaTipHTML(d, el)') > 0, '签名带 el');
  assert.ok(s01.indexOf('quotaTipHTML(el.__zuQ, el)') > 0, 'showQuotaTip 传 chip');
  assert.ok(/\bel && typeof zuQarTipStatus === "function"\) \? zuQarTipStatus\(el\)/.test(s01), '状态行 typeof 守卫');
});

/* ---------- v627 跨会话识别 / 到点即办 / 自动切会话 ----------
 * 2026-12-05 真机：两阶段发送修好后，用户三次点开中断会话各只停留 3～6 秒，30 秒对账拍没等到就已切走；
 * 中断会话不在前台时插件更是无从动作。 */
const PAST = () => Date.now() - 2 * 3600000;   // 早已过重置时刻的中断
function worldSandbox(opts, resetAt) {
  const w = buildWorld(opts);
  const sb = makeSandbox(w.cur);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.state.data = dbListOf('session_goal', resetAt === undefined ? PAST() : resetAt);
  sb.zuQarBoot();
  return { w, sb };
}

test('跨会话识别：快照 quota_interrupted 里的中断会话被武装并打 db 标记；未空闲不切、不计尝试', () => {
  const { w, sb } = worldSandbox();
  assert.equal(sb.zuQarEntries.length, 0, '启动只扫横幅：跨会话条目由对账拍武装');
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  assert.equal(e.sid, 'session_goal');
  assert.equal(e.st, 'armed');
  assert.equal(e.db, true);
  assert.equal(w.items.session_goal._clicked, 0, '启动时刻视作刚有输入：不抢视图');
  assert.equal(e.attempts, 0, '等空闲不计尝试');
  assert.deepEqual(w.goal.input.api.setCalls, []);
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]').length, 1, '挂起条目照常落镜像');
});

test('自动切会话：空闲后点侧栏项，会话区挂出即走发送链，发完切回原会话；库滞后仍列出也不重复武装', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 10;
  sb.ZU_QR_RESTORE_MS = 10;
  idle(sb);
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  assert.equal(w.items.session_goal._clicked, 1, '点侧栏项把中断会话换到前台');
  assert.equal(w.main.getAttribute('data-session-id'), 'session_goal');
  assert.equal(e.navPrev, 'session_cur');
  assert.equal(e.attempts, 0, '切换本身不计尝试');
  assert.equal(wakes(sb).length, 1, '点完挂唤醒，不等 30 秒拍');
  assert.deepEqual(w.goal.input.api.setCalls, [], '会话区挂出前不写');
  assert.ok(await until(() => w.goal.input.api.setCalls.length === 1 && w.goal.input.api.setCalls[0] === RESUME_TEXT
    && w.goal.send._clicked === 1 && sb.zuQarEntries.length === 0
    && w.switched.length === 2 && w.switched[1] === 'session_cur', 1000),
    '挂出「继续」，发完切回原会话');
  assert.equal(w.goal.send._clicked, 1);
  assert.ok(sb.zuQarLastFire.session_goal > 0);
  assert.equal(sb.zuQarEntries.length, 0, '已发送：条目移除');
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '发完切回原会话');
  assert.equal(w.main.getAttribute('data-session-id'), 'session_cur');
  assert.equal(sb.zuQarBackT, 0, '切回定时器结算后清');
  sb.zuQarProcess(Date.now());   // 会话库还没来得及落新消息，快照仍列出它
  assert.equal(sb.zuQarEntries.length, 0, '冷却期内不重新武装（库滞后不等于再次中断）');
});

test('切换后用户在中断会话里打了字：不发、不清用户输入，没发成立即切回原会话', () => {
  const { w, sb } = worldSandbox();
  idle(sb);
  sb.zuQarProcess(Date.now());
  assert.deepEqual(w.switched, ['session_goal']);
  for (const fn of sb.__listeners.keydown.slice()) fn();   // 用户按键
  w.goal.input.api.text = '用户自己写的';
  w.goal.reactFlip();
  sb.zuQarProcess(Date.now());   // 唤醒拍
  assert.deepEqual(w.goal.input.api.setCalls, [], '草稿非空：不覆盖');
  assert.equal(w.goal.send._clicked, 0);
  assert.equal(sb.zuQarEntries.length, 0, '条目丢弃');
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '没发成且视图仍停在目标会话：切回原会话');
  assert.equal(w.goal.input.api.text, '用户自己写的');
});

test('发送成功后、切回之前用户自己切到别的会话：仍切回原会话（可抢视图）', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 10;
  sb.ZU_QR_RESTORE_MS = 20;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.zuQarProcess(Date.now());   // 唤醒拍：发送成功 → 20ms 后切回
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.notEqual(sb.zuQarBackT, 0, '切回定时器在途');
  w.main.setAttribute('data-session-id', 'session_other');   // 用户此刻点了别的会话
  assert.ok(await until(() => w.switched.length >= 2, 1500), '切回原会话');
  assert.equal(sb.zuQarBackT, 0, '切回定时器结算后清');
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '发送成功：一律切回原会话，不管用户此刻在哪儿');
  assert.equal(w.main.getAttribute('data-session-id'), 'session_cur');
});

test('切换在途窗口内桥一直不就绪：窗口到期才计一次尝试、+2min，并点回原会话', () => {
  const { w, sb } = worldSandbox({ bridge: false });
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  const e = sb.zuQarEntries[0];
  sb.zuQarProcess(Date.now());   // 唤醒拍：在途窗口内，桥未就绪 → 等就绪，不计尝试
  assert.equal(e.attempts, 0, '在途窗口内不计尝试');
  assert.deepEqual(w.switched, ['session_goal'], '还没切回');
  e.navAt = Date.now() - sb.ZU_QR_NAV_WAIT_MS - 1;   // 窗口到期
  sb.zuQarProcess(Date.now());
  assert.equal(e.attempts, 1);
  assert.equal(e.attempts, 1);
  assert.equal(e.st, 'armed');
  assert.ok(e.nextTryAt > Date.now(), '排程重试');
  assert.deepEqual(w.goal.input.api.setCalls, []);
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '没发成：立即切回');
  assert.equal(e.navPrev, '', '切回信息已清');
});

test('用户自己点开了中断会话（横幅已被点掉、只停留一两秒）：扫描即挂唤醒并当场发送，不涉及切换与切回', async () => {
  const { w, sb } = worldSandbox({ banner: false });
  sb.ZU_QR_SETTLE_MS = 10;
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1, '未空闲：只武装不切');
  w.items.session_goal.click();   // 用户点的
  sb.zuQarScan();                 // DOM 变更 → 去抖扫描
  assert.equal(wakes(sb).length, 1, '会话区一在场就挂唤醒（按窗格找，不依赖横幅）');
  assert.ok(await until(() => w.goal.input.api.setCalls.length === 1 && w.goal.input.api.setCalls[0] === RESUME_TEXT
    && w.goal.send._clicked === 1, 1000), '挂出「继续」并由宿主发出');
  assert.equal(w.goal.send._clicked, 1);
  assert.deepEqual(w.switched, ['session_goal'], '不是插件切过去的：不切回');
});

test('侧栏没有该会话项：不切，按尝试预算 +2min 重试，第 3 次放弃', () => {
  const { w, sb } = worldSandbox({ noItem: true });
  idle(sb);
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  for (let n = 1; n <= 3; n++) {
    assert.equal(e.attempts, n, '第 ' + n + ' 次尝试');
    if (n < 3) {
      assert.equal(e.st, 'armed');
      assert.ok(e.nextTryAt > Date.now(), '排程重试');
      e.nextTryAt = Date.now() - 1;
      sb.zuQarProcess(Date.now());
    }
  }
  assert.equal(e.st, 'gaveup');
  assert.equal(w.items.session_cur._clicked, 0, '全程不点任何会话项');
  assert.deepEqual(w.goal.input.api.setCalls, []);
});

test('点了没反应：在途不重复点，同一条目最多点 3 次，用尽后走尝试预算', () => {
  const { w, sb } = worldSandbox({ deadClick: true });
  idle(sb);
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  assert.equal(w.items.session_goal._clicked, 1);
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked, 1, '在途（10 秒内）不重复点击');
  for (let n = 2; n <= 3; n++) {
    e.navAt = Date.now() - sb.ZU_QR_NAV_WAIT_MS - 1;
    sb.zuQarProcess(Date.now());
    assert.equal(w.items.session_goal._clicked, n);
    assert.equal(e.attempts, 0, '等待与切换本身不计尝试');
  }
  e.navAt = Date.now() - sb.ZU_QR_NAV_WAIT_MS - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked, 3, '次数用尽不再点');
  assert.equal(e.attempts, 1, '用尽按一次尝试处理');
  assert.ok(e.nextTryAt > Date.now());
});

test('点侧栏项抛错：计一次尝试重试，不中断对账', () => {
  const { w, sb } = worldSandbox();
  w.items.session_goal.click = () => { throw new Error('detached'); };
  idle(sb);
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  assert.equal(e.attempts, 1);
  assert.equal(e.st, 'armed');
  assert.ok(e.nextTryAt > Date.now());
  assert.equal(sb.FATAL.qrErr, 1);
});

test('认领互斥：另一窗口 90 秒内认领过同一会话则让位；过期认领与自己的认领不拦', () => {
  const { w, sb } = worldSandbox();
  const claim = (at, who) => sb.localStorage.setItem('zusage3.autoResumeClaim', JSON.stringify({ sid: 'session_goal', at, who }));
  idle(sb);
  claim(Date.now(), 'other-window');
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked, 0, '另一窗口在处理：让位');
  assert.equal(sb.zuQarEntries[0].attempts, 0, '让位不计尝试');
  claim(Date.now() - sb.ZU_QR_CLAIM_MS - 1000, 'other-window');
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked, 1, '认领过期即解除');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumeClaim')).who, sb.zuQarWho, '认领改记本窗口');
  const second = worldSandbox();
  idle(second.sb);
  second.sb.localStorage.setItem('zusage3.autoResumeClaim', JSON.stringify({ sid: 'session_goal', at: Date.now(), who: second.sb.zuQarWho }));
  second.sb.zuQarProcess(Date.now());
  assert.equal(second.w.items.session_goal._clicked, 1, '自己的认领不拦自己');
  const third = worldSandbox();
  idle(third.sb);
  third.sb.localStorage.setItem('zusage3.autoResumeClaim', JSON.stringify({ sid: 'session_other', at: Date.now(), who: 'other-window' }));
  third.sb.zuQarProcess(Date.now());
  assert.equal(third.w.items.session_goal._clicked, 1, '别的会话的认领不拦（认领在 third 自己的 store 里）');
});

test('对账撤下：库里不再列为中断且会话不在场 → 移除；扫描不再因横幅不在场丢弃 db 条目', () => {
  const { w, sb } = worldSandbox();
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1);
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1, 'db 条目的去留只由对账决定');
  sb.state.data = { quota_interrupted: [] };
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 0, '用户已手动续跑：撤下');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend') || '[]').length, 0);
});

test('库里已不列为中断但横幅仍在场：退回纯横幅条目，按既有规则保留', () => {
  const sess = buildSession({ sid: 'session_goal' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() + 60000;
  sb.state.data = dbListOf('session_goal', e.resetAt);
  sb.zuQarProcess(Date.now());
  assert.equal(e.db, true, '库与横幅都认：打 db 标记');
  sb.state.data = { quota_interrupted: [] };
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(e.db, false, '退回纯横幅条目');
  sess.banner.remove();
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1, '会话区还在：挂起保留（关闭提醒不等于放弃任务）');
});

test('冷却：刚自动发过的会话即使库里仍列出也不武装', () => {
  const { w, sb } = worldSandbox();
  sb.zuQarLastFire.session_goal = Date.now() - 60000;
  idle(sb);
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 0);
  assert.equal(w.items.session_goal._clicked, 0);
});

test('镜像读回预算：不在场的中断会话经对账武装时读回镜像里的尝试数与未来重试时刻，且只读一次', () => {
  const w = buildWorld();
  const sb = makeSandbox(w.cur);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  const R = PAST();
  const retryAt = Date.now() + 60000;
  sb.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([
    { sid: 'session_goal', resetAt: R, recordedAt: Date.now() - 60000, attempts: 2, nextTryAt: retryAt },
  ]));
  sb.state.data = dbListOf('session_goal', R);
  sb.zuQarBoot();
  assert.equal(sb.zuQarEntries.length, 0, '会话不在场：读回阶段不采纳（fail-closed）');
  idle(sb);
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  assert.equal(e.attempts, 2, '尝试数随镜像保留');
  assert.equal(e.nextTryAt, retryAt, '重试时刻保留');
  assert.equal(w.items.session_goal._clicked, 0, '未到重试时刻不切');
  sb.zuQarFinish(e, '');
  sb.zuQarDropped = {};
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries[0].attempts, 0, '镜像读回一次性：重新武装从 0 起');
});

test('字段缺席与畸形项不动条目：旧 zusage.py / WorkBuddy / 非数组 / 非法 sid / 非数字 reset_at', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() + 60000;
  for (const data of [{}, { quota_interrupted: null }, { quota_interrupted: 'x' }, { quota_interrupted: {} }]) {
    sb.state.data = data;
    sb.zuQarProcess(Date.now());
    assert.equal(sb.zuQarEntries.length, 1, '来源不可用：横幅条目原样');
    assert.equal(sb.zuQarEntries[0], e);
  }
  sb.state.data = { quota_interrupted: [null, 'x', 7, { sid: 'a b', reset_at: 1 }, { sid: 'ok', reset_at: 'abc' },
    { sid: 'ok', reset_at: 0 }, { sid: 'ok', reset_at: NaN }, { sid: '', reset_at: 1 }, { reset_at: 1 }] };
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1, '畸形项一律不武装');
});

test('改口与顶替：reset_at 变化即重排；已终结条目同一中断不被对账或同一张横幅顶替，新中断才顶替', () => {
  const { w, sb } = worldSandbox();
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  e.attempts = 2;
  const R2 = Date.now() - 3600000;
  sb.state.data = dbListOf('session_goal', R2);
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries[0], e);
  assert.equal(e.resetAt, R2, '宿主改口：按新重置时刻');
  assert.equal(e.attempts, 0, '改口即新窗：尝试数重排');
  e.st = 'gaveup';
  e.doneAt = Date.now();
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries[0], e, '同一中断已放弃：对账不顶替');
  assert.equal(e.st, 'gaveup');
  assert.equal(w.items.session_goal._clicked, 0);
  // 横幅侧
  const sess = buildSession({ sid: 'session_bbb' });
  const sb2 = makeSandbox(sess);
  sb2.localStorage.setItem('zusage3.autoResume', '1');
  sb2.zuQarBoot();
  const e2 = sb2.zuQarEntries[0];
  e2.st = 'gaveup';
  e2.doneAt = Date.now();
  sb2.zuQarScan();
  assert.equal(sb2.zuQarEntries.length, 1, '同一张横幅持续在场：不再把放弃态换回挂起');
  assert.equal(sb2.zuQarEntries[0].st, 'gaveup');
  sess.banner.textContent = futureBannerText(60);
  sb2.zuQarScan();
  assert.equal(sb2.zuQarEntries.length, 1);
  assert.notEqual(sb2.zuQarEntries[0], e2, '新中断（重置时刻变了）顶替旧条目');
  assert.equal(sb2.zuQarEntries[0].st, 'armed');
});

test('再武装间隔：静默丢弃后 2 分钟内同一张横幅与对账都不再武装，过后可再来一轮', () => {
  const sess = buildSession({ draft: '用户自己的草稿' });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 0, '草稿非空：丢弃');
  const n = sb.__scheduled.length;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 0, '横幅还在也不再武装（紧循环消除）');
  assert.equal(sb.__scheduled.length, n, '也就不会再挂唤醒');
  const key = 'session_aaa|' + e.resetAt;
  assert.equal(typeof sb.zuQarDropped[key], 'number', '丢弃时刻按 (sid, resetAt) 记账');
  sb.zuQarDropped[key] = Date.now() - sb.ZU_QR_REARM_MS - 1;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1, '间隔过后允许再来一轮');
  assert.equal(sb.zuQarEntries[0].attempts, 0);
  // 对账侧同理
  const w = buildWorld({ curDraft: '' });
  const sb2 = makeSandbox(w.cur);
  sb2.localStorage.setItem('zusage3.autoResume', '1');
  sb2.state.data = dbListOf('session_goal', PAST());
  sb2.zuQarBoot();
  w.goal.input.api.text = '草稿';
  w.goal.reactFlip();
  idle(sb2);
  sb2.zuQarProcess(Date.now());   // 切
  sb2.zuQarProcess(Date.now());   // 唤醒拍：草稿非空 → 丢弃
  assert.equal(sb2.zuQarEntries.length, 0);
  sb2.zuQarProcess(Date.now());
  assert.equal(sb2.zuQarEntries.length, 0, '2 分钟内对账不再武装');
  for (const k of Object.keys(sb2.zuQarDropped)) sb2.zuQarDropped[k] = Date.now() - sb2.ZU_QR_REARM_MS - 1;
  sb2.zuQarProcess(Date.now());
  assert.equal(sb2.zuQarEntries.length, 1, '间隔过后对账再武装');
});

test('到点即办：扫描到已到点的横幅即挂唤醒，唤醒后当场发送（不等 30 秒拍）', async () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.ZU_QR_SETTLE_MS = 10;
  sb.zuQarBoot();
  assert.deepEqual(sess.input.api.setCalls, [], '唤醒前不动');
  assert.equal(wakes(sb).length, 1, '启动扫描见已到点条目：挂唤醒');
  assert.ok(await until(() => sess.input.api.setCalls.length === 1 && sess.input.api.setCalls[0] === RESUME_TEXT
    && sess.send._clicked === 1 && sb.zuQarEntries.length === 0 && sb.zuQarWakeT === 0, 1000),
    '启动扫描挂出「继续」并发送收尾');
  assert.equal(sess.send._clicked, 1);
  assert.equal(sb.zuQarEntries.length, 0);
  assert.equal(sb.zuQarWakeT, 0, '唤醒结算后清');
});

test('到点即办的门：未到点 / 处在重试间隔 / 正等宿主启用发送键 的条目不挂唤醒；zuQarStop 清掉在途唤醒', () => {
  // 未到点
  let sess = buildSession({ bannerText: futureBannerText(120) });
  let sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  assert.equal(wakes(sb).length, 0, '未到点不挂唤醒');
  // 重试间隔内
  sess = buildSession();
  sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const pending = wakes(sb);
  assert.equal(pending.length, 1);
  sb.zuQarWakeT = 0;
  sb.clearTimeout(pending[0].id);
  sb.zuQarEntries[0].nextTryAt = Date.now() + 60000;
  sb.zuQarScan();
  assert.equal(wakes(sb).length, 1, '处在重试间隔内：不再挂');
  // 正等宿主启用发送键
  sess = buildSession({ reactDelayMs: 'manual' });
  sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  sb.zuQarWakeT = 0;
  sb.clearTimeout(wakes(sb)[0].id);
  sb.zuQarEntries[0].nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries[0].sending, true);
  sb.zuQarScan();
  assert.equal(wakes(sb).length, 1, '等待发送中的条目不重复唤醒');
  sess.reactFlip();
  // zuQarStop
  sess = buildSession();
  sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const inflight = wakes(sb);
  assert.equal(inflight.length, 1);
  sb.zuQarStop();
  assert.equal(sb.zuQarWakeT, 0, '在途唤醒已清');
  assert.ok(sb.__cleared.includes(inflight[0].id));
});

test('输入监听：只在开启时挂（四类事件各一条、重复 boot 不叠加），用户输入后重新计时，关闭即摘', () => {
  const off = makeSandbox(buildSession());
  off.zuQarBoot();
  assert.equal(Object.keys(off.__listeners).length, 0, '关闭态不挂输入监听（零足迹）');
  const { w, sb } = worldSandbox();
  sb.zuQarBoot();
  for (const type of ['keydown', 'pointerdown', 'wheel', 'input']) {
    assert.equal((sb.__listeners[type] || []).length, 1, type + ' 恰一条');
  }
  idle(sb);
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked, 1, '空闲后对账即切');
  const { w: w2, sb: sb2 } = worldSandbox();
  idle(sb2);
  for (const fn of sb2.__listeners.keydown.slice()) fn();   // 用户按键
  assert.ok(Date.now() - sb2.zuQarLastInput < 2000, '输入时刻更新');
  sb2.zuQarProcess(Date.now());
  assert.equal(w2.items.session_goal._clicked, 0, '刚有输入：重新计时，不切');
  sb2.zuQarSetPref(false);
  for (const type of ['keydown', 'pointerdown', 'wheel', 'input']) {
    assert.equal((sb2.__listeners[type] || []).length, 0, '关闭即摘：' + type);
  }
});

test('换代后不切回：stale 置真后 zuQarBackTo 不点任何会话项', () => {
  const { w, sb } = worldSandbox();
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.stale = () => true;
  sb.zuQarBackTo('session_cur', 'session_goal', true);
  assert.deepEqual(w.switched, ['session_goal'], '换代后不切回');
});

test('tooltip：其它会话待续跑报数量与最早到点时刻（不带标题）；在场会话仍走原状态行', () => {
  const w = buildWorld();
  const sb = makeSandbox(w.cur);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  const R = PAST();
  sb.state.data = { quota_interrupted: [
    { sid: 'session_goal', reset_at: R, at: Date.now() },
    { sid: 'session_zzz', reset_at: R + 60000, at: Date.now() },
  ] };
  sb.zuQarBoot();
  assert.equal(sb.zuQarTipStatus(w.cur.chip), '', '没有条目时零输出');
  sb.zuQarProcess(Date.now());
  const two = sb.zuQarTipStatus(w.cur.chip);
  assert.ok(two.indexOf('另有 2 个中断会话待自动续跑，最早 ') === 0, '实际：' + two);
  assert.ok(!/RaxBox|session_/.test(two), '不带会话标识或标题');
  sb.state.data = dbListOf('session_goal', R);
  sb.zuQarProcess(Date.now());
  const one = sb.zuQarTipStatus(w.cur.chip);
  assert.ok(one.indexOf('另有 1 个中断会话将于 ') === 0, '实际：' + one);
  w.items.session_goal.click();
  sb.zuQarScan();
  const here = sb.zuQarTipStatus(w.goal.chip);
  assert.ok(here.indexOf('自动发送') >= 0, '会话在场：原状态行，实际：' + here);
  assert.equal(sb.zuQarTipStatus(w.cur.chip), '', '没有不在场的待续跑条目：零输出');
});

/* ---------- 独立审查后的加固（2026-12-05）：横幅为准、冷却先于顶替、同一时刻只切一条 ---------- */
test('横幅在场时横幅为准：库值与横幅重置时刻不一致时对账不改口，横幅不在场后才按库值改口', () => {
  /* 动态过去时刻横幅（2h 前重置）：写死日期的 BANNER_TEXT 会让 later=resetAt+48h 在 2026-12-06 15:00 后
   * 跨入过去，改口后的条目立即到点、到点路径合法烧掉一次尝试（attempts=1），用例前提「改口后不到点」腐烂。 */
  const sess = buildSession({ sid: 'session_goal', bannerText: futureBannerText(-120) });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.nextTryAt = Date.now() + 60000;
  e.attempts = 2;
  sb.state.data = dbListOf('session_goal', e.resetAt);
  sb.zuQarProcess(Date.now());
  assert.equal(e.db, true);
  const later = e.resetAt + 48 * 3600000;   // 新中断：重置时刻在未来，改口后不到点
  assert.ok(later > Date.now() + 3600000, '夹具防腐：改口后的重置时刻须仍在未来');
  sb.state.data = dbListOf('session_goal', later);
  sb.zuQarProcess(Date.now());
  assert.equal(e.resetAt, later - 48 * 3600000, '横幅还显示着重置时刻：库值（滞后）不覆盖');
  assert.equal(e.attempts, 2, '也就不会把尝试数清零');
  sess.banner.remove();
  sb.zuQarScan();   // 会话区还在：挂起保留
  assert.equal(sb.zuQarEntries[0], e);
  sb.zuQarProcess(Date.now());
  assert.equal(e.resetAt, later, '横幅不在场：按库值改口');
  assert.equal(e.attempts, 0, '改口清零尝试预算，且因未到点不被到点路径回填');
});

test('冷却先于顶替：冷却期内同会话的新中断既不武装也不抹掉已终结条目，冷却期满才顶替', () => {
  const { w, sb } = worldSandbox();
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  e.st = 'gaveup';
  e.doneAt = Date.now();
  sb.zuQarLastFire.session_goal = Date.now() - 60000;   // 半小时前刚自动发过
  sb.state.data = dbListOf('session_goal', PAST() + 60000);
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0], e, '已终结条目留到保留期');
  assert.equal(e.st, 'gaveup');
  sb.zuQarLastFire.session_goal = Date.now() - sb.ZU_QR_COOLDOWN_MS - 1000;
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1);
  assert.notEqual(sb.zuQarEntries[0], e, '冷却期满：新中断顶替');
  assert.equal(sb.zuQarEntries[0].st, 'armed');
  assert.equal(w.items.session_goal._clicked, 0, '未空闲：不切');
});

test('冷却期内对账不动已武装条目：库仍列出时不撤下重建，身份与尝试数保持', () => {
  const { sb } = worldSandbox();
  sb.zuQarProcess(Date.now());
  const e = sb.zuQarEntries[0];
  e.attempts = 2;
  sb.zuQarLastFire.session_goal = Date.now() - 60000;   // 冷却先于一切：已武装条目同样原样保留
  sb.zuQarProcess(Date.now());
  sb.zuQarProcess(Date.now());
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0], e, '同一条目，不撤下重建');
  assert.equal(e.attempts, 2);
  assert.equal(e.db, true);
});

test('多个中断会话同时到点：同一时刻只切一条，上一条切回后唤醒接续下一条', async () => {
  const w = buildWorld({ extra: ['session_goal2'] });
  const sb = makeSandbox(w.cur);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.ZU_QR_SETTLE_MS = 10;
  sb.ZU_QR_RESTORE_MS = 10;
  const R = PAST();
  sb.state.data = { quota_interrupted: [
    { sid: 'session_goal', reset_at: R, at: Date.now() },
    { sid: 'session_goal2', reset_at: R, at: Date.now() + 1 },
  ] };
  sb.zuQarBoot();
  idle(sb);
  sb.zuQarProcess(Date.now());
  assert.equal(w.items.session_goal._clicked + w.items.session_goal2._clicked, 1, '第一条在途：第二条等');
  assert.equal(w.switched.length, 1);
  const first = w.switched[0];
  const second = first === 'session_goal' ? 'session_goal2' : 'session_goal';
  assert.ok(await until(() => w.switched.length >= 4, 2000), '唤醒 → 发送 → 切回 → 唤醒 → 第二条切 → 发送 → 切回（每步 10ms），实际：' + JSON.stringify(w.switched));
  assert.deepEqual(w.sessions[first].input.api.setCalls, [RESUME_TEXT]);
  assert.deepEqual(w.sessions[second].input.api.setCalls, [RESUME_TEXT]);
  assert.deepEqual(w.switched, [first, 'session_cur', second, 'session_cur']);
  assert.equal(w.main.getAttribute('data-session-id'), 'session_cur');
  assert.ok(sb.zuQarLastFire[first] > 0 && sb.zuQarLastFire[second] > 0);
  assert.equal(sb.zuQarEntries.length, 0);
  assert.equal(sb.zuQarBackT, 0);
});

test('切换后用户有过输入但唤醒拍草稿为空：照常发送（空闲门只管切换），发完照样切回（可抢视图）', () => {
  const { w, sb } = worldSandbox();
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  for (const fn of sb.__listeners.keydown.slice()) fn();   // 用户敲了一下又删掉
  sb.zuQarProcess(Date.now());   // 唤醒拍
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT], '草稿为空即发');
  assert.equal(w.goal.send._clicked, 1);
  assert.deepEqual(w.switched, ['session_goal'], '发送成功：等宿主接纳');
  assert.notEqual(sb.zuQarBackT, 0, '兜底切回定时器在途');
  w.goal.input.api.text = '';   // 宿主接纳：清空输入框（发送键随之回到 disabled，触发接纳观察器）
  w.goal.reactFlip();
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '用户在场也切回原会话');
  assert.equal(sb.zuQarBackT, 0, '切回后清定时器');
});

/* ---------- 第二轮（维护者参数定案 2026-12-05）：可抢切回、就绪驱动、10 分钟再一轮 ---------- */
/* 宿主接纳模型（渲染包 4.1.2 submit 收尾）：点击发送后命令被接纳，宿主才清空输入框——发送键随之回 disabled，
 * 经属性变更通知送达观察器。acceptMs=Infinity 表示宿主一直没接纳（被拦 / 需确认 / 失败回填草稿）。 */
function hostAccepts(goal, acceptMs) {
  const orig = goal.send.click.bind(goal.send);
  goal.send.click = function () {
    orig();
    if (isFinite(acceptMs)) setTimeout(() => { goal.input.api.text = ''; goal.reactFlip(); }, acceptMs);
  };
}
const observersOn = (el, since) => MoStub.all.slice(since).filter((m) => m.target && (m.target === el || m.target.contains(el)));

test('参数定案：空闲门 30 秒、放弃后再一轮 10 分钟、切回兜底上限 1.5 秒、唤醒间隔 200ms', () => {
  const { w, sb } = worldSandbox();
  assert.equal(sb.ZU_QR_IDLE_MS, 30000);
  assert.equal(sb.ZU_QR_REROUND_MS, 600000);
  assert.equal(sb.ZU_QR_RESTORE_MS, 1500);
  assert.equal(sb.ZU_QR_SETTLE_MS, 200);
  const now = Date.now();
  sb.zuQarLastInput = now - 29000;
  sb.zuQarProcess(now);
  assert.equal(w.items.session_goal._clicked, 0, '空闲 29 秒：还不切');
  sb.zuQarLastInput = now - sb.ZU_QR_IDLE_MS;
  sb.zuQarProcess(now);
  assert.equal(w.items.session_goal._clicked, 1, '满 30 秒即切');
});

test('切换在途等就绪：会话区已挂出但输入桥未就绪 → 按唤醒间隔续拍、不计尝试；桥就绪后当场发送', async () => {
  const { w, sb } = worldSandbox({ bridge: false });
  sb.ZU_QR_SETTLE_MS = 5;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  assert.equal(w.items.session_goal._clicked, 1);
  assert.ok(await until(() => wakes(sb).length >= 3, 2000), '在途期间按唤醒间隔续拍，实际唤醒次数：' + wakes(sb).length);
  const e = sb.zuQarEntries[0];
  assert.equal(e.attempts, 0, '桥未就绪不计尝试');
  assert.deepEqual(w.goal.input.api.setCalls, []);
  assert.deepEqual(w.switched, ['session_goal'], '还在等：不切回');
  w.goal.input.setAttribute('data-e2e-lexical-bridge', 'ready');   // 宿主把桥挂好
  assert.ok(await until(() => w.goal.input.api.setCalls.length > 0, 2000), '就绪即发');
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.equal(w.goal.send._clicked, 1);
  assert.equal(sb.zuQarEntries.length, 0, '已发送：条目终结');
  assert.equal(e.attempts, 1, '等待没烧尝试：这是本轮唯一的一次');
});

test('会话区还没挂出：在途窗口内按唤醒间隔续拍，挂出后当场发送，不重复点击', async () => {
  const { w, sb } = worldSandbox({ flipDelayMs: 40 });   // 真机：点击后约 0.15 秒会话区才挂出
  sb.ZU_QR_SETTLE_MS = 5;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 点了，会话区还没换过来
  assert.equal(w.items.session_goal._clicked, 1);
  assert.ok(await until(() => wakes(sb).length >= 3, 2000), '在途期间续挂唤醒，实际唤醒次数：' + wakes(sb).length);
  assert.equal(w.items.session_goal._clicked, 1, '在途：不重复点击');
  assert.equal(sb.zuQarEntries[0].attempts, 0, '等待不计尝试');
  assert.deepEqual(w.goal.input.api.setCalls, []);
  assert.ok(await until(() => w.goal.input.api.setCalls.length > 0, 2000), '挂出即发，不等固定延时');
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.equal(w.goal.send._clicked, 1);
});

test('切换在途等就绪：发送键还没挂出同样等（不计尝试），挂出即发', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 5;
  w.goal.send.remove();   // 会话区已挂出，但发送键还没挂出来（输入卡还在装配 / 生成中由 v4-stop 顶替）
  idle(sb);
  sb.zuQarProcess(Date.now());
  assert.ok(await until(() => wakes(sb).length >= 3, 2000), '发送键未挂出：续拍等待');
  assert.equal(sb.zuQarEntries[0].attempts, 0, '发送键未就绪不计尝试');
  assert.deepEqual(w.goal.input.api.setCalls, []);
  w.goal.card.appendChild(w.goal.send);
  assert.ok(await until(() => w.goal.input.api.setCalls.length > 0, 2000), '发送键挂出即发');
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.equal(w.goal.send._clicked, 1);
});

test('zuQarStop 清掉切回在途标记：重开后不残留等待', () => {
  const { sb } = worldSandbox();
  sb.zuQarBackFrom = 'session_goal';
  sb.zuQarBackAt = Date.now();
  sb.zuQarStop();
  assert.equal(sb.zuQarBackFrom, '');
});

test('发送成功后草稿一被宿主清空就切回：不等兜底上限；接纳观察器结算后断开', async () => {
  const { w, sb } = worldSandbox();
  const obsFrom = MoStub.all.length;
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 5000;   // 兜底上限放长：靠它切回的话下面的等待就会超时
  hostAccepts(w.goal, 40);     // 点击后 40ms 宿主接纳
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.zuQarProcess(Date.now());   // 唤醒拍：发送成功
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.equal(w.goal.send._clicked, 1);
  assert.notEqual(sb.zuQarBackT, 0, '兜底上限在途');
  assert.ok(sb.zuQarBackObs, '接纳观察器已挂');
  assert.ok(await until(() => w.switched.length >= 2, 2000), '宿主接纳即切回，没有等兜底上限');
  assert.deepEqual(w.switched, ['session_goal', 'session_cur']);
  assert.equal(sb.zuQarBackT, 0, '切回后清兜底定时器');
  assert.equal(sb.zuQarBackObs, null, '接纳观察器已断开');
  for (const m of observersOn(w.goal.send, obsFrom)) assert.equal(m.disconnected, true, '会话区上的观察器全部断开');
});

test('宿主没接纳（草稿一直在）：会话区里的其它变更不触发切回，到兜底上限照常切回', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 80;
  hostAccepts(w.goal, Infinity);
  idle(sb);
  sb.zuQarProcess(Date.now());
  sb.zuQarProcess(Date.now());
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.deepEqual(w.switched, ['session_goal'], '没接纳：还没切回');
  w.goal.card.appendChild(makeEl('row'));   // DOM 有变更（如时间线追加），但草稿没清
  await until(() => w.switched.length !== 1, 30);   // 宽限期内错误行为一现形就快速失败
  assert.deepEqual(w.switched, ['session_goal'], '草稿没清不切回');
  assert.ok(await until(() => w.switched.length >= 2, 1500), '兜底上限到点照常切回');
  assert.deepEqual(w.switched, ['session_goal', 'session_cur']);
  assert.equal(sb.zuQarBackObs, null);
});

test('等发送键期间用户切到别的会话：不发、清回空、不切回（没发成的路径不抢）', () => {
  const { w, sb } = worldSandbox({ goalReact: 'manual' });
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.zuQarProcess(Date.now());   // 唤醒拍：文案已写入，等宿主启用发送键
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.equal(w.goal.send._clicked, 0);
  w.main.setAttribute('data-session-id', 'session_other');   // 用户此刻切到别的会话
  w.goal.reactFlip();                                         // 发送键这时才启用
  assert.equal(w.goal.send._clicked, 0, '不跨会话发送');
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT, ''], '清回空');
  assert.equal(sb.zuQarEntries.length, 0, '条目丢弃');
  assert.deepEqual(w.switched, ['session_goal'], '用户已自行切走：不抢');
  assert.equal(sb.zuQarBackObs, null);
  assert.equal(sb.zuQarBackT, 0);
});

test('zuQarStop 清掉在途的接纳等待：断观察器、清兜底定时器', () => {
  const { w, sb } = worldSandbox();
  const obsFrom = MoStub.all.length;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.zuQarProcess(Date.now());   // 唤醒拍：发送成功，接纳等待在途
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  assert.notEqual(sb.zuQarBackT, 0);
  assert.ok(sb.zuQarBackObs);
  const timer = sb.zuQarBackT;
  sb.zuQarStop();
  assert.equal(sb.zuQarBackT, 0);
  assert.equal(sb.zuQarBackObs, null);
  assert.ok(sb.__cleared.includes(timer), '兜底定时器已清');
  for (const m of observersOn(w.goal.send, obsFrom)) assert.equal(m.disconnected, true);
});

test('切回在途：主窗格换回原会话之前不切下一条（不把被切回的会话当「原会话」）', async () => {
  const w = buildWorld({ extra: ['session_goal2'], flipDelayMs: 60 });   // 真机：点击后约 0.15 秒才换会话
  const sb = makeSandbox(w.cur);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 10;
  hostAccepts(w.goal, 20);
  hostAccepts(w.sessions.session_goal2, 20);
  const R = PAST();
  sb.state.data = { quota_interrupted: [
    { sid: 'session_goal', reset_at: R, at: Date.now() },
    { sid: 'session_goal2', reset_at: R, at: Date.now() + 1 },
  ] };
  sb.zuQarBoot();
  idle(sb);
  sb.zuQarProcess(Date.now());
  const first = w.items.session_goal._clicked ? 'session_goal' : 'session_goal2';   // 点击是延迟生效的：按被点的项判断顺序
  const second = first === 'session_goal' ? 'session_goal2' : 'session_goal';
  assert.ok(await until(() => w.switched.length >= 4, 3000), '两条各切各的并切回，实际：' + JSON.stringify(w.switched));
  assert.deepEqual(w.sessions[first].input.api.setCalls, [RESUME_TEXT]);
  assert.deepEqual(w.sessions[second].input.api.setCalls, [RESUME_TEXT]);
  assert.deepEqual(w.switched, [first, 'session_cur', second, 'session_cur'], '两条各切各的，最后都回到原会话');
  assert.equal(w.main.getAttribute('data-session-id'), 'session_cur');
  assert.equal(sb.zuQarEntries.length, 0);
});

test('放弃后再一轮（对账路径）：放弃满 10 分钟原条目重新武装——尝试与切换预算归零，立即到期', () => {
  const { w, sb } = worldSandbox();
  sb.zuQarProcess(Date.now());   // 用户在场：只武装不切
  const e = sb.zuQarEntries[0];
  e.attempts = 2;
  e.navN = sb.ZU_QR_MAX_NAV;   // 本轮的切换次数已用尽
  idle(sb);
  e.nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());
  assert.equal(e.st, 'gaveup', '第 3 次尝试够不着：放弃');
  assert.equal(e.attempts, 3);
  assert.equal(w.items.session_goal._clicked, 0);
  e.doneAt = Date.now() - sb.ZU_QR_REROUND_MS + 1000;
  sb.zuQarProcess(Date.now());
  assert.equal(e.st, 'gaveup', '未满 10 分钟：不动');
  assert.equal(e.attempts, 3);
  assert.equal(w.items.session_goal._clicked, 0);
  e.doneAt = Date.now() - sb.ZU_QR_REROUND_MS;
  sb.zuQarProcess(Date.now());
  assert.equal(e.st, 'armed', '满 10 分钟：同一中断再来一轮');
  assert.equal(sb.zuQarEntries[0], e, '原条目重新武装，不重建');
  assert.equal(e.attempts, 0, '尝试预算归零');
  assert.equal(w.items.session_goal._clicked, 1, '新的一轮立即到期且切换预算已归零：空闲即切');
  assert.equal(e.navN, 1, '这是新预算里的第一次切换');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend'))[0].attempts, 0, '镜像同步');
});

test('放弃后再一轮（扫描路径）：横幅在场的会话放弃满 10 分钟，同一张横幅把它重新武装', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.st = 'gaveup';
  e.attempts = 3;
  e.doneAt = Date.now() - 1000;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries[0], e);
  assert.equal(e.st, 'gaveup', '未满 10 分钟：同一张横幅不把它换回挂起');
  e.doneAt = Date.now() - sb.ZU_QR_REROUND_MS;
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries[0], e, '原条目重新武装，不重建');
  assert.equal(e.st, 'armed');
  assert.equal(e.attempts, 0);
});

test('放弃 tooltip：10 分钟内报下一轮时刻，过了这个时刻仍是放弃态才报已停止', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  const e = sb.zuQarEntries[0];
  e.st = 'gaveup';
  e.attempts = 3;
  e.doneAt = Date.now() - 1000;
  const d = new Date(e.doneAt + sb.ZU_QR_REROUND_MS);
  const hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  const line = sb.zuQarTipStatus(sess.chip);
  assert.ok(line.indexOf('再试') >= 0 && line.indexOf(hh) >= 0, '报下一轮时刻，实际：' + line);
  e.doneAt = Date.now() - sb.ZU_QR_REROUND_MS - 1000;
  assert.ok(sb.zuQarTipStatus(sess.chip).indexOf('已停止') >= 0);
});

test('接纳等待期间宿主换掉输入节点：不拿旧桥判空，新桥里草稿被清空才切回', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 5000;   // 兜底放长：提前切回只能来自误判
  hostAccepts(w.goal, Infinity);
  idle(sb);
  sb.zuQarProcess(Date.now());
  sb.zuQarProcess(Date.now());
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  w.goal.input.api.getText = () => '';   // 旧编辑器作废后读成空
  const fresh = makeEl('input');          // 宿主重渲染换上的新输入节点（新桥里仍是续跑文案）
  fresh.setAttribute('data-testid', 'v4-composer-input');
  fresh.setAttribute('data-e2e-lexical-bridge', 'ready');
  fresh.api = { text: RESUME_TEXT, getText() { return this.text; }, setText(t) { this.text = t; } };
  Object.defineProperty(fresh, '__zcodeLexicalInputE2E', { value: fresh.api, enumerable: false, configurable: true });
  w.goal.input.remove();
  w.goal.card.appendChild(fresh);
  await until(() => w.switched.length !== 1, 40);
  assert.deepEqual(w.switched, ['session_goal'], '新桥里草稿还在：旧桥读成空也不切回');
  fresh.api.text = '';                    // 新桥被宿主清空
  w.goal.card.appendChild(makeEl('row'));
  assert.deepEqual(w.switched, ['session_goal', 'session_cur'], '新桥清空即切回');
});

test('接纳等待期间读草稿抛错：不当成已清空，交给兜底上限', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 5000;
  hostAccepts(w.goal, Infinity);
  idle(sb);
  sb.zuQarProcess(Date.now());
  sb.zuQarProcess(Date.now());
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  w.goal.input.api.getText = () => { throw new Error('detached'); };
  w.goal.card.appendChild(makeEl('row'));
  await until(() => w.switched.length !== 1, 40);
  assert.deepEqual(w.switched, ['session_goal'], '读不到草稿不切回');
});

/* ---------- 第三轮审查补锁（2026-12-05，候选 PR 审查三路发现） ---------- */
test('等待期间宿主换掉输入节点：超时收尾清的是在场节点的草稿，不是已脱离的旧节点', async () => {
  const sess = buildSession({ reactDelayMs: Infinity });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.ZU_QR_SEND_WAIT_MS = 20;
  sb.zuQarBoot();
  sb.zuQarEntries[0].nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());   // 写入文案，等宿主启用发送键
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT]);
  const fresh = makeEl('input');   // 宿主重渲染换上的新输入节点，草稿已被搬到新桥
  fresh.setAttribute('data-testid', 'v4-composer-input');
  fresh.setAttribute('data-e2e-lexical-bridge', 'ready');
  fresh.api = { text: RESUME_TEXT, setCalls: [], getText() { return this.text; }, setText(t) { this.setCalls.push(t); this.text = t; } };
  Object.defineProperty(fresh, '__zcodeLexicalInputE2E', { value: fresh.api, enumerable: false, configurable: true });
  sess.input.remove();
  sess.card.appendChild(fresh);
  assert.ok(await until(() => fresh.api.setCalls.length > 0, 1500), '超时收尾要清在场节点的草稿');
  assert.deepEqual(fresh.api.setCalls, ['']);
  assert.equal(sb.zuQarEntries[0].st, 'armed', '计一次尝试重试');
});

test('横幅路径武装同样读回镜像预算：重载时横幅不在场、横幅出现后 attempts 与重试时刻接上', () => {
  const sess = buildSession();
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  const resetAt = new Date(2026, 11, 4, 15, 0, 38).getTime();   // BANNER_TEXT 里的时刻
  sb.localStorage.setItem('zusage3.autoResumePend', JSON.stringify([
    { sid: 'session_aaa', resetAt: resetAt, recordedAt: Date.now() - 2000, attempts: 2, nextTryAt: Date.now() + 60000 },
  ]));
  sess.banner.remove();
  sb.zuQarBoot();   // 读回：横幅不在场 → 条目留在镜像
  assert.equal(sb.zuQarEntries.length, 0);
  sess.region.appendChild(sess.banner);
  sb.zuQarScan();
  assert.equal(sb.zuQarEntries.length, 1);
  assert.equal(sb.zuQarEntries[0].attempts, 2, '镜像里的尝试预算读回（不重新烧 3 次）');
  assert.ok(sb.zuQarEntries[0].nextTryAt > Date.now(), '镜像里的重试时刻读回');
  assert.equal(JSON.parse(sb.localStorage.getItem('zusage3.autoResumePend'))[0].attempts, 2);
});

test('切回时原会话项已不在侧栏：不切回也不报错（视图停在中断会话）', async () => {
  const { w, sb } = worldSandbox();
  sb.ZU_QR_SETTLE_MS = 5;
  sb.ZU_QR_RESTORE_MS = 10;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 切
  sb.zuQarProcess(Date.now());   // 唤醒拍：发送成功，10ms 后切回
  assert.deepEqual(w.goal.input.api.setCalls, [RESUME_TEXT]);
  w.items.session_cur.remove();   // 原会话项被宿主移除（会话关闭 / 侧栏折叠）
  await until(() => w.switched.length !== 1, 60);
  assert.deepEqual(w.switched, ['session_goal'], '没有可点的原会话项：不切回');
  assert.equal(sb.FATAL.qrErr, undefined, '静默让过，不算异常');
});

test('切换次数用尽不写认领：用尽后的对账拍不再刷新认领时刻', async () => {
  const { w, sb } = worldSandbox({ deadClick: true });
  idle(sb);
  for (let n = 0; n < 3; n++) {
    sb.zuQarProcess(Date.now());
    sb.zuQarEntries[0].navAt = Date.now() - sb.ZU_QR_NAV_WAIT_MS - 1;   // 让在途过期以允许下一次
  }
  sb.zuQarProcess(Date.now());   // 第 4 拍：次数用尽 → 计一次尝试，不写认领
  assert.equal(sb.zuQarEntries[0].attempts, 1);
  const claim1 = JSON.parse(sb.localStorage.getItem('zusage3.autoResumeClaim'));
  assert.ok(claim1, '前三次点击写过认领');
  await sleep(5);   // 与上一次认领写入拉开真实时间：同毫秒字符串相等的巧合不构成锁定
  sb.zuQarEntries[0].nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());   // 用尽后再到期：同样不写认领
  const claim2 = JSON.parse(sb.localStorage.getItem('zusage3.autoResumeClaim'));
  assert.equal(claim2.at, claim1.at, '认领未被改写（另一窗口的互斥基准不被本窗口搅动）');
  assert.equal(sb.zuQarEntries[0].attempts, 2);
});

test('早发×跨会话：不在场 db 条目早发导航失败只烧早发预算，到点预算不动', () => {
  const { w, sb } = worldSandbox({ noItem: true });
  const R = Date.now() + 3600000;   // 未到点：早发路径
  sb.state.data = { quota_interrupted: [{ sid: 'session_goal', reset_at: R, at: Date.now() - 3600000 }],
    quota: { sources: { s: { status: 'ok', windows: { fiveHour: { resetsAt: R + 360000, percent: 10 } } } } } };   // 明确已恢复
  sb.zuQarProcess(Date.now());   // 对账武装（recordedAt=now，尚未满早发门槛）
  const e = sb.zuQarEntries[0];
  e.recordedAt = Date.now() - sb.ZU_QR_EARLY_MS - 1;
  idle(sb);
  sb.zuQarProcess(Date.now());   // 早发：额度明确恢复，但侧栏无项 → 导航失败
  assert.equal(e.earlyAttempts, 1, '早发预算记账');
  assert.equal(e.attempts, 0, '到点预算不动');
  assert.ok(e.earlyNext > Date.now(), '早发重试排程');
  assert.deepEqual(w.goal.input.api.setCalls, []);
});

test('等待期间用户在换上的新节点里改了草稿：复核读现场桥，不发不误清', async () => {
  const sess = buildSession({ reactDelayMs: Infinity });
  const sb = makeSandbox(sess);
  sb.localStorage.setItem('zusage3.autoResume', '1');
  sb.zuQarBoot();
  sb.zuQarEntries[0].nextTryAt = Date.now() - 1;
  sb.zuQarProcess(Date.now());   // 写入文案，等宿主启用发送键
  assert.deepEqual(sess.input.api.setCalls, [RESUME_TEXT]);
  const fresh = makeEl('input');   // 宿主换上的新输入节点
  fresh.setAttribute('data-testid', 'v4-composer-input');
  fresh.setAttribute('data-e2e-lexical-bridge', 'ready');
  fresh.api = { text: RESUME_TEXT, setCalls: [], getText() { return this.text; }, setText(t) { this.setCalls.push(t); this.text = t; } };
  Object.defineProperty(fresh, '__zcodeLexicalInputE2E', { value: fresh.api, enumerable: false, configurable: true });
  sess.input.remove();
  sess.card.appendChild(fresh);
  fresh.api.text = '用户接着写的';   // 用户先在新节点里改了草稿
  sess.send.disabled = false;     // 宿主随后把发送键翻了上来——这次属性通知带着用户草稿触发复核
  assert.equal(sess.send._clicked, 0, '现场草稿已不是续跑文案：不点击');
  assert.deepEqual(fresh.api.setCalls, [], '用户输入原样保留');
  assert.equal(sb.zuQarEntries.length, 0, '条目丢弃');
});

/* ---------- 冷却跨热重载 / 重注入 / 重启（每日巡检 WDA-107） ----------
 * 已发送标记 lastFire 此前只在进程内：页面重载、热重注入（每次部署浮层都会发生）、客户端重启后清零，
 * 同一张已到点的横幅 / 库里仍列出的中断会以 attempts=0 立即重新武装——额度数据缺席或全 stale 时按宿主
 * 横幅时刻放行，每次重载多一条「继续」，§4「同一重置时刻至多每 30 分钟一条」被打破。 */
const FIRE_KEY = 'zusage3.autoResumeFire';
function shareStore(target, source) {   // 模拟重载 / 重注入：新代与旧代共享同一份 localStorage
  const shared = source.localStorage._store;
  target.localStorage.getItem = (k) => (shared.has(k) ? shared.get(k) : null);
  target.localStorage.setItem = (k, v) => shared.set(k, String(v));
  target.localStorage.removeItem = (k) => shared.delete(k);
}
test('冷却跨重载（横幅路径）：发送后新代读回已发送标记——同一张已到点的横幅不再武装、不再发；冷却期满才恢复', () => {
  const sess = buildSession({ bannerText: futureBannerText(-30) });   // 重置时刻已过：横幅到点
  const gen1 = makeSandbox(sess);
  gen1.localStorage.setItem('zusage3.autoResume', '1');
  gen1.zuQarBoot();
  gen1.zuQarProcess(Date.now());
  assert.equal(sess.send._clicked, 1, '第一代发送一条');
  const fire = JSON.parse(gen1.localStorage.getItem(FIRE_KEY) || '{}');
  assert.ok(fire.session_aaa > 0, '已发送标记落盘：' + JSON.stringify(fire));
  gen1.stale = () => true;   // 热重注入：旧代换代
  const gen2 = makeSandbox(sess);
  shareStore(gen2, gen1);
  gen2.zuQarBoot();
  assert.ok(gen2.zuQarLastFire.session_aaa > 0, '新代读回已发送标记');
  assert.equal(gen2.zuQarEntries.filter((x) => x.st === 'armed').length, 0, '冷却期内：新代不重新武装');
  assert.equal(wakes(gen2).length, 0, '不挂唤醒');
  gen2.zuQarProcess(Date.now());
  gen2.zuQarScan();
  assert.equal(sess.send._clicked, 1, '新代不再发第二条');
  assert.ok(gen2.zuQarTipStatus(sess.chip).indexOf('已自动发送') >= 0, 'tooltip「已发送」行跨重载');
  // 冷却期满：同一张横幅可再武装（续跑任务再次打满属新的一轮）
  gen2.zuQarLastFire.session_aaa = Date.now() - gen2.ZU_QR_COOLDOWN_MS - 1000;
  gen2.zuQarScan();
  assert.equal(gen2.zuQarEntries.filter((x) => x.st === 'armed').length, 1, '冷却期满恢复武装');
});

test('冷却跨重载（对账路径）：刚自动发过的会话即使库里仍列出，新代也不武装、不切会话', async () => {
  const w = buildWorld();
  const gen1 = makeSandbox(w.cur);
  gen1.localStorage.setItem('zusage3.autoResume', '1');
  gen1.state.data = dbListOf('session_goal', PAST());
  gen1.ZU_QR_SETTLE_MS = 10;
  gen1.ZU_QR_RESTORE_MS = 10;
  gen1.zuQarBoot();
  idle(gen1);   // 启动时刻视作刚有输入：先启动再拨空闲
  gen1.zuQarProcess(Date.now());
  await sleep(150);
  assert.equal(w.goal.send._clicked, 1, '第一代切过去发了一条');
  assert.equal(w.switched.length, 2, '发完切回');
  assert.ok(JSON.parse(gen1.localStorage.getItem(FIRE_KEY) || '{}').session_goal > 0, '已发送标记落盘');
  gen1.stale = () => true;
  const gen2 = makeSandbox(w.cur);
  shareStore(gen2, gen1);
  gen2.state.data = dbListOf('session_goal', PAST());   // 会话库还没落新消息：仍列为中断
  gen2.zuQarBoot();
  idle(gen2);
  gen2.zuQarProcess(Date.now());
  assert.equal(gen2.zuQarEntries.length, 0, '冷却期内：新代不按库清单重新武装');
  assert.equal(w.items.session_goal._clicked, 1, '不再切过去');
  assert.equal(w.goal.send._clicked, 1, '不发第二条');
});

test('已发送标记形状：只存 {sid: 发送时刻}、只保留冷却期内的会话且 ≤16 条；读回只认合法条目，形状不对整份丢弃不抛', () => {
  const sb = makeSandbox(null);
  const now = Date.now();
  // 写：只存仍在冷却期内的会话（条数少于上限时单独验证这条规则，不被 ≤16 条的上限掩盖）
  for (let i = 0; i < 3; i++) sb.zuQarLastFire['session_f' + i] = now - 60000 - i * 1000;
  sb.zuQarLastFire.session_expired = now - sb.ZU_QR_COOLDOWN_MS - 1000;
  sb.zuQarPersistFire();
  let saved = JSON.parse(sb.localStorage.getItem(FIRE_KEY) || '{}');
  assert.deepEqual(Object.keys(saved).sort(), ['session_f0', 'session_f1', 'session_f2'], '冷却期外的不存');
  // 写：会话很多时只留最近的 16 条
  for (let i = 3; i < 20; i++) sb.zuQarLastFire['session_f' + i] = now - 60000 - i * 1000;
  sb.zuQarPersistFire();
  saved = JSON.parse(sb.localStorage.getItem(FIRE_KEY) || '{}');
  assert.equal(Object.keys(saved).length, 16, '≤16 条');
  assert.ok(saved.session_f0 > 0 && saved.session_f15 > 0 && saved.session_f16 === undefined, '最近的 16 条');
  assert.equal(saved.session_expired, undefined, '冷却期外的始终不存');
  assert.ok(Object.keys(saved).every((k) => typeof saved[k] === 'number'), '值只有发送时刻');
  // 读：冷却期外、非法 sid、非数值、__proto__ 都不读回；超出当前时刻的（时钟回拨）按当前时刻计
  const keys = Object.keys(sb.zuQarLastFire);
  for (const k of keys) delete sb.zuQarLastFire[k];
  const probe = makeSandbox(null);
  const raw = Object.create(null);
  raw.session_aaa = now - 60000;
  raw.session_old = now - probe.ZU_QR_COOLDOWN_MS - 1000;
  raw.session_bad = 'x';
  raw['bad sid with spaces'] = now - 1000;
  raw.__proto__ = now - 1000;
  raw.session_future = now + 3600000;
  probe.localStorage.setItem('zusage3.autoResume', '1');
  probe.localStorage.setItem(FIRE_KEY, JSON.stringify(raw));
  probe.zuQarBoot();
  assert.deepEqual(Object.keys(probe.zuQarLastFire).sort(), ['session_aaa', 'session_future']);
  assert.ok(probe.zuQarLastFire.session_future <= Date.now(), '未来时刻按当前时刻计（冷却从现在起算）');
  assert.equal(Object.prototype.hasOwnProperty.call(probe.zuQarLastFire, '__proto__'), false, '__proto__ 键不落到标记表');
  // 形状不对：整份丢弃并清键，不抛
  for (const bad of ['[1,2]', '{bad json', '"str"', 'null']) {
    const s2 = makeSandbox(null);
    s2.localStorage.setItem('zusage3.autoResume', '1');
    s2.localStorage.setItem(FIRE_KEY, bad);
    assert.doesNotThrow(() => s2.zuQarBoot());
    assert.deepEqual(Object.keys(s2.zuQarLastFire), [], '形状不对不读回：' + bad);
    assert.equal(s2.localStorage.getItem(FIRE_KEY), null, '坏内容清键：' + bad);
  }
});
