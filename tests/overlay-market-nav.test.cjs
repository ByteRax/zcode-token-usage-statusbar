'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 左栏「市场行情」入口（渲染端注入）：05-market-nav 分片的锚点注入、身份属性剥离、
 * 幂等与旧代替换、位置漂移自愈、开关门控（含已有节点显隐）、mobileMode 摘除、
 * 锚点缺席摘除、点击走 open-ext-view 通道、语言跟随与 dispose。 */

const SRC = readOverlayPart('05-market-nav.js');
const ANCHOR_SEL = '[data-testid="nav-primary-slot-item"]';
const ATTR = 'data-zusage-market-nav';
const BUSY_ATTR = 'data-zusage-market-nav-busy';
const GEN_ATTR = 'data-zusage-market-nav-gen';
const MY_GEN = 7;

/* 极小 DOM 桩：只实现本分片用到的面（deep cloneNode，防克隆与本体共享子节点） */
class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.style = {};
    this.textContent = '';
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get isConnected() {   // 本桩所有在树节点都挂在 body 下：链到 body 即视为已连接
    let p = this;
    while (p.parentNode) p = p.parentNode;
    return p.tag === 'body';
  }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return p.children[i + 1] || null;
  }
  get previousElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    for (let j = i - 1; j >= 0; j--) if (p.children[j].tag !== '#text') return p.children[j];
    return null;
  }
  set innerHTML(v) {
    this._html = v;
    const c = new FakeEl('svg');
    c._html = v;   // 产物节点携带同串，供产物链断言
    this.children = [c];
    c.parentNode = this;
  }
  get innerHTML() { return this._html || ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);   // 真实 DOM 语义：先脱离旧父，防同一节点两份引用
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    return c;
  }
  replaceChild(nw, old) {
    const i = this.children.indexOf(old);
    assert.ok(i >= 0, 'replaceChild: 旧节点不在场');
    this.children.splice(i, 1, nw);
    nw.parentNode = this;
    old.parentNode = null;
    return old;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  cloneNode() {
    const c = new FakeEl(this.tag);
    c.attrs = Object.assign({}, this.attrs);
    for (const k of Object.keys(this.listeners)) c.listeners[k] = this.listeners[k].slice();
    for (const ch of this.children) c.appendChild(ch.cloneNode());
    return c;
  }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() {
    const ev = { type: 'click', stopPropagation() {}, preventDefault() {} };
    (this.listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return ev;
  }
  _matchSel(sel) {
    const attr = sel.match(/^\[([A-Za-z-]+)(?:="([^"]*)")?\]$/);
    if (attr) {
      const [, k, want] = attr;
      if (want === undefined) return Object.prototype.hasOwnProperty.call(this.attrs, k);
      return this.attrs[k] === want;
    }
    assert.ok(/^[a-z]+$/.test(sel), '不支持的选择器: ' + sel);
    return this.tag === sel;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (c._matchSel(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

/* 宿主左栏形态：body → group div → [锚点按钮 [svg, span「上下文洞察」]]（4.1.2 真机 DOM） */
function makeSidebar() {
  const body = new FakeEl('body');
  const group = new FakeEl('div');
  const anchor = new FakeEl('button');
  anchor.attrs['data-testid'] = 'nav-primary-slot-item';
  anchor.attrs['data-extension-item'] = 'zcode-token-usage-statusbar@zusage-marketplace/insights';
  anchor.attrs['data-extension-target'] = 'view';
  anchor.attrs['data-extension-host-stopped'] = 'false';
  anchor.attrs['data-extension-badge'] = '';
  anchor.attrs['id'] = 'radix-x';
  anchor.attrs['title'] = '上下文洞察';
  const svg = new FakeEl('svg');
  const span = new FakeEl('span');
  span.textContent = '上下文洞察';
  anchor.appendChild(svg);
  anchor.appendChild(span);
  group.appendChild(anchor);
  body.appendChild(group);
  return { body, group, anchor, span };
}

function makeCtx(opts) {
  opts = opts || {};
  const ctx = {
    calls: [],
    timers: [],
    rafCbs: [],
    observers: [],
    FATAL: {},
    MY_GEN,
    mobileMode: !!opts.mobileMode,
    stale: opts.stale || (() => false),
    L: opts.L || ((zh) => zh),
    state: { marketSettings: opts.cfg === undefined ? null : { config: opts.cfg } },
    zuDocHidden: () => false,
    zuIcon: (name, size, cls) => '<svg class="zu-ico ' + cls + '" data-icon="' + name + '"></svg>',
    requestHostAction(feature, action, payload) { ctx.calls.push({ feature, action, payload }); },
    setTimeout(fn) { ctx.timers.push(fn); return ctx.timers.length; },
    clearTimeout() {},
    requestAnimationFrame(fn) { ctx.rafCbs.push(fn); return ctx.rafCbs.length; },
    cancelAnimationFrame() {},
    MutationObserver: class {
      constructor(cb) { this.cb = cb; ctx.observers.push(this); }
      observe(target, o) { this.target = target; this.options = o; }
      disconnect() { this.disconnected = true; }
    },
  };
  const sb = makeSidebar();
  ctx.body = sb.body;
  ctx.group = sb.group;
  ctx.anchor = sb.anchor;
  ctx.document = {
    body: sb.body,
    createElement(t) { return new FakeEl(t); },
    createTextNode(s) { const n = new FakeEl('#text'); n.textContent = s; return n; },
    querySelector(sel) {
      if (sel === '.mkt-tab') return ctx.mktShell || null;   // v678 busy 链探测行情页壳
      throw new Error('unexpected document.querySelector: ' + sel);
    },
    querySelectorAll(sel) {
      if (sel === ANCHOR_SEL || sel === '[' + ATTR + ']') return sb.body.querySelectorAll(sel);
      throw new Error('unexpected document.querySelectorAll: ' + sel);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: '05-market-nav.js' });
  return ctx;
}

const mine = (ctx) => ctx.group.querySelectorAll('[' + ATTR + ']');

test('默认（无配置数据）：注入到锚点之后，剥宿主身份属性，带图标与本代代际', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  const ms = mine(ctx);
  assert.equal(ms.length, 1);
  const b = ms[0];
  assert.equal(b.previousElementSibling, ctx.anchor, '位置=锚点后');
  assert.equal(b.attrs[ATTR], '1');
  assert.equal(b.attrs[GEN_ATTR], String(MY_GEN));
  for (const k of ['data-testid', 'data-extension-item', 'data-extension-target', 'data-extension-host-stopped', 'data-extension-badge', 'id']) {
    assert.equal(b.getAttribute(k), null, '宿主身份属性已剥: ' + k);
  }
  assert.equal(b.getAttribute('title'), '市场行情');
  assert.equal(b.getAttribute('aria-label'), '市场行情');
  const svg = b.querySelector('svg');
  assert.ok(svg && svg._html.indexOf('data-icon="activity"') >= 0, '图标已换成 activity');
  const span = b.querySelector('span');
  assert.equal(span && span.textContent, '市场行情', '文案已换');
});

test('幂等：重复 sync 不重复注入；旧代残留按代际识别替换', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  /* 伪造上一代残留（热重载清理链未跑到的自愈路径） */
  const old = ctx.anchor.cloneNode();
  old.attrs[ATTR] = '1';
  old.attrs[GEN_ATTR] = String(MY_GEN - 1);
  ctx.group.appendChild(old);
  ctx.zuMktNavSync();
  const ms = mine(ctx);
  assert.equal(ms.length, 1, '旧代已摘、本代唯一');
  assert.equal(ms[0].attrs[GEN_ATTR], String(MY_GEN));
  assert.ok(old.parentNode === null, '旧代节点已摘除');
});

test('位置漂移自愈：节点被 React 重排挪走后 sync 挪回锚点后', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  const b = mine(ctx)[0];
  ctx.group.insertBefore(b, ctx.anchor);   // 被挪到锚点前
  ctx.zuMktNavSync();
  assert.equal(b.previousElementSibling, ctx.anchor, '已挪回锚点后');
});

test('开关门控：market_enabled=false 不注入；已注入的节点隐藏，重开恢复', () => {
  const off = makeCtx({ cfg: { market_enabled: false, market_nav_enabled: true } });
  off.zuMktNavSync();
  assert.equal(mine(off).length, 0, '总开关关=不注入');

  const navOff = makeCtx({ cfg: { market_enabled: true, market_nav_enabled: false } });
  navOff.zuMktNavSync();
  assert.equal(mine(navOff).length, 0, '侧栏开关关=不注入');

  const ctx = makeCtx({ cfg: { market_enabled: true, market_nav_enabled: true } });
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 1);
  ctx.state.marketSettings.config = { market_enabled: false, market_nav_enabled: true };
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 1, '已注入节点保留（隐藏而非摘除）');
  assert.equal(mine(ctx)[0].style.display, 'none', '配置关闭=隐藏');
  ctx.state.marketSettings.config = { market_enabled: true, market_nav_enabled: true };
  ctx.zuMktNavSync();
  assert.equal(mine(ctx)[0].style.display, '', '配置重开=恢复显示');
});

test('点击走 open-ext-view 通道打开 market 视图（与行情芯片同款）', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  mine(ctx)[0].click();
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].feature, 'nativeContext');
  assert.equal(ctx.calls[0].action, 'open-ext-view');
  assert.equal(JSON.stringify(ctx.calls[0].payload), JSON.stringify({ viewId: 'market' }));   // 跨 realm 对象先序列化再比
});

test('mobileMode：sync 摘除本代节点，boot 早退不挂观察器', () => {
  const ctx = makeCtx({ mobileMode: true });
  ctx.group.appendChild((() => { const b = ctx.anchor.cloneNode(); b.attrs[ATTR] = '1'; b.attrs[GEN_ATTR] = String(MY_GEN); return b; })());
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 0, '远控页 sync 摘除本代节点');
  ctx.zuMktNavBoot();
  assert.equal(ctx.observers.length, 0, '远控页不挂观察器');
});

test('锚点缺席（洞察入口被关/宿主改版）：摘本代节点，fail-closed 不注入', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 1);
  ctx.anchor.removeAttribute('data-testid');
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 0, '锚点没了就摘，不留孤儿');
});

test('语言切换跟随：L 改变后 sync 刷新 title/aria/文案', () => {
  let lang = 'zh';
  const ctx = makeCtx({ L: (zh, en) => (lang === 'en' ? en : zh) });
  ctx.zuMktNavSync();
  lang = 'en';
  ctx.zuMktNavSync();
  const b = mine(ctx)[0];
  assert.equal(b.getAttribute('title'), 'Market');
  assert.equal(b.getAttribute('aria-label'), 'Market');
  assert.equal(b.querySelector('span').textContent, 'Market');
});

test('boot：挂 body 直属 childList 观察器、首拍注入、排对账拍；stale 后对账拍停', () => {
  const ctx = makeCtx();
  ctx.zuMktNavBoot();
  assert.equal(ctx.observers.length, 1);
  assert.equal(ctx.observers[0].target, ctx.body);
  assert.equal(JSON.stringify(ctx.observers[0].options), JSON.stringify({ childList: true }));   // 跨 realm 对象先序列化再比
  assert.equal(mine(ctx).length, 1, '首拍已注入');
  assert.equal(ctx.timers.length, 1, '对账拍已排');
  assert.equal(mine(ctx).length, 1);
});

test('dispose：摘本代节点、断观察器、清对账拍；旧代 stale 后 sync 不复活', () => {
  const flag = { dead: false };
  const ctx = makeCtx({ stale: () => flag.dead });
  ctx.zuMktNavBoot();
  assert.equal(mine(ctx).length, 1);
  ctx.zuMktNavDispose();
  assert.equal(mine(ctx).length, 0, '本代节点已摘');
  assert.equal(ctx.observers[0].disconnected, true);
  assert.equal(ctx.timers.length, 1, 'dispose 前只排过一拍（未续约=隐藏窗口分支没跑）');
  flag.dead = true;   // 真实时序：旧代 dispose 时 disposed 已置真
  ctx.zuMktNavSync();
  assert.equal(mine(ctx).length, 0, '旧代 stale 后不再注入');
});

test('v678 busy：点击即切「打开中…」防连点，sync 不覆盖 busy 文案；.mkt-tab 进 DOM 后还原', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  const b = mine(ctx)[0];
  b.click();
  assert.equal(b.getAttribute(BUSY_ATTR), '1', 'busy 已置');
  assert.equal(b.getAttribute('title'), '打开中…');
  assert.equal(b.querySelector('span').textContent, '打开中…');
  const callsAfterFirst = ctx.calls.length;
  b.click();
  assert.equal(ctx.calls.length, callsAfterFirst, '打开中忽略连点');
  ctx.zuMktNavSync();   // 对账拍不覆盖 busy 文案
  assert.equal(b.getAttribute('title'), '打开中…');
  ctx.mktShell = new FakeEl('div');   // 行情页壳进 DOM
  ctx.timers.splice(0).forEach((fn) => fn());   // 跑一拍 busy 探测
  assert.equal(b.getAttribute(BUSY_ATTR), null, '壳进 DOM 即还原');
  assert.equal(b.getAttribute('title'), '市场行情');
  assert.equal(b.querySelector('span').textContent, '市场行情');
});

test('v678 busy 兜底：壳一直不出现，6 秒（20 拍）到点还原；dispose 清 busy 定时器', () => {
  const ctx = makeCtx();
  ctx.zuMktNavSync();
  const b = mine(ctx)[0];
  b.click();
  assert.equal(b.getAttribute(BUSY_ATTR), '1');
  for (let i = 0; i < 25; i++) ctx.timers.splice(0).forEach((fn) => fn());
  assert.equal(b.getAttribute(BUSY_ATTR), null, '20 拍到点兜底还原');
  assert.equal(b.getAttribute('title'), '市场行情');
  ctx.zuMktNavSync();
  ctx.zuMktNavDispose();
  const before = ctx.timers.length;
  ctx.timers.splice(0).forEach((fn) => fn());
  assert.equal(ctx.timers.length, before, 'dispose 后无 busy 定时器残留');
});
