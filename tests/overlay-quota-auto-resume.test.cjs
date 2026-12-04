'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

/* 套餐限额恢复自动续跑分片（specs/quota-auto-resume.md）：
 * 横幅文案解析、region/sid 归属、记录与去重/改口、冷却、sid 缺失 fail-closed、
 * 开关关零足迹、恢复确认三态（恢复放行/未恢复重试+强刷/无数据按宿主时间放行）、
 * 发送链与各拒绝分支（草稿/流式/发送键/桥未就绪/会话切换）、3 次放弃、
 * tooltip 状态行、localStorage 读回只采纳可见横幅、01 分片接缝源码锁。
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
    disabled: false,
    _clicked: 0,
    _text: '',
    api: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) { c._parent = this; this.children.push(c); return c; },
    remove() {
      const p = this._parent;
      if (p) p.children = p.children.filter((x) => x !== this);
      this._parent = null;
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
  return el;
}
const roots = new Set();
function rootOf(el) { let n = el; while (n._parent) n = n._parent; return n; }

class MoStub {
  constructor(cb) { this.cb = cb; this.disconnected = false; MoStub.all.push(this); }
  observe() { this.disconnected = false; }
  disconnect() { this.disconnected = true; }
}
MoStub.all = [];

/* 会话夹具：pane[data-session-id] > region > (banner, card > (input, send))；chip 挂 pane 下 */
function buildSession(opts) {
  opts = opts || {};
  const body = makeEl('body');
  roots.add(body);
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
  input.api = {
    text: opts.draft || '',
    setCalls: [],
    getText() { return this.text; },
    setText(t) { this.setCalls.push(t); },
  };
  Object.defineProperty(input, '__zcodeLexicalInputE2E', { value: input.api, enumerable: false, configurable: true });
  const send = makeEl('send');
  send.setAttribute('data-testid', 'v4-composer-send');
  card.appendChild(input);
  card.appendChild(send);
  region.appendChild(banner);
  region.appendChild(card);
  pane.appendChild(region);
  const chip = makeEl('chip');
  region.appendChild(chip);   // 额度 chip 实际挂在输入卡工具行（region 内），tooltip 状态行按 contains 归属
  body.appendChild(pane);
  return { body, pane, region, banner, card, input, send, chip };
}

function makeSandbox(sess) {
  const store = new Map();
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
    document: sess ? { body: sess.body, querySelectorAll: (sel) => sess.body.querySelectorAll(sel) } : { body: makeEl('body'), querySelectorAll: () => [] },
    MutationObserver: MoStub,
    setTimeout,
    clearTimeout,
    pluginRequest: (action, payload) => { sb.__reqs.push({ action, payload }); return undefined; },
    __reqs: [],
  };
  vm.runInNewContext(SRC, sb, { filename: '05-quota-auto-resume.js' });
  return sb;
}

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

test('重试分支：桥未就绪 / 发送键不可用 → +2min 重试；第 3 次放弃', () => {
  for (const mode of ['nobridge', 'nosend']) {
    const opts = mode === 'nobridge' ? { bridge: false } : {};
    const sess = buildSession(opts);
    if (mode === 'nosend') sess.send.disabled = true;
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
  // gaveup
  const e = sb.zuQarEntries[0];
  e.st = 'gaveup';
  e.doneAt = Date.now();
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
