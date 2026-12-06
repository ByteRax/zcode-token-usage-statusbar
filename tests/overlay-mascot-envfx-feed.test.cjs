'use strict';
// PC4 F-P1-1（R8 复核缺口补测）：mascot→env-fx 喂入端直接测试。
// 契约侧（05-pet-env-fx 的 update 形状与资格判定）已由 tests/overlay-pet-env-fx.test.cjs 锁定；
// 本文件直接驱动 05-pixel-mascot 的真实渲染拍 RenderStage→zuMascotEnvFxSync→zuMascotEnvFxFeed 链：
//   - pc4CreateEnvFx 打桩捕获 update 载荷（六维 dayNight/busy/reduceMotion/hidden/view/scope）；
//   - zuPetClient 打桩（pc4View 出 environment.weather 配置 + pc4WeatherGet 记录请求、手动投放回执），
//     验证 view/scope 喂入：无快照严格 null、新鲜快照原对象直喂、过期回落 null 且 60s 发起节流、
//     撤权（consent!==true）恒 null 且零 weather-get。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const PART = '05-pixel-mascot.js';
const SRC = readOverlayPart(PART);
// Pet 3.0：物理纯函数层与 mascot 同处一个生产闭包（overlay.js 字典序拼接在 mascot 之前），
// 行为夹具须按真实拼接序一并载入，否则渲染拍内的 zuPetPhys* 调用在沙箱内无定义。
const PHYS = readOverlayPart('05-pet-physics-core.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const drawCalls = [];
  const el = {
    nodeType: 1,
    nodeName: String(tag || 'DIV').toUpperCase(),
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    style: { setProperty(k, v) { this[k] = v; } },
    children: [],
    childNodes: [],
    clientWidth: opts.clientWidth || 320,
    isConnected: true,
    _listeners: [],
    addEventListener(type, fn, cap) { this._listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = this._listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) this._listeners.splice(idx, 1);
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    closest(sel) {
      if (sel === '.chat-composer-input-surface' && this.className.includes('chat-composer-input-surface')) return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    },
    getContext() {
      return {
        fillStyle: '',
        clearRect: () => {},
        fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h, fill: el._lastFill }),
      };
    },
    _drawCalls: drawCalls,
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
      if (child.parentNode === this) child.parentNode = null;
      if (child.parentElement === this) child.parentElement = null;
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      this.isConnected = false;
    },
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

function matches(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.zu-mascot-stage' && el.className.split(/\s+/).includes('zu-mascot-stage')) return true;
    if (p === '.zu-mascot-actor' && el.className.split(/\s+/).includes('zu-mascot-actor')) return true;
    if (p === '.zu-mascot-crab' && el.className.split(/\s+/).includes('zu-mascot-crab')) return true;
    if (p === '.zu-mascot-canvas' && el.className.split(/\s+/).includes('zu-mascot-canvas')) return true;
    if (p === 'style.zu-mascot-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-mascot-style')) return true;
    if (p === '[role="listbox"]' && el.getAttribute('role') === 'listbox') return true;
  }
  return false;
}

function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const surface = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  surface.appendChild(composer);
  body.appendChild(surface);

  const listeners = [];
  const winListeners = [];
  const doc = {
    head,
    body,
    documentElement: docEl,
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { listeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = listeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };
  const win = {
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const idx = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  const ctx = {
    MY_GEN: 'gen-mascot-envfx-feed-1',
    mobileMode: !!opts.mobileMode,
    state: {
      mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled,
      mascotMode: opts.mascotMode || 'quad_crabs',
      mascotRoster: opts.mascotRoster,
      lang: opts.lang || 'zh',
    },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    document: doc,
    window: win,
    Map,
    Date,
    Math,
    String,
    Object,
    Array,
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  vm.createContext(ctx);
  vm.runInContext(PHYS, ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, head, surface, composer, listeners, winListeners };
}

// 可推时针：mascot 闭包内全部时间读数走 ctx.Date.now()（源内无 new Date 构造），
// harness 装载完成（顶层零副作用）后替换 ctx.Date 即对整条链生效。
function makeClock(startMs = Date.now()) {
  const RealDate = Date;
  let nowMs = startMs;
  function FakeDate(...args) {
    if (new.target) return args.length ? new RealDate(...args) : new RealDate(nowMs);
    return RealDate(...args);
  }
  FakeDate.now = () => nowMs;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  return {
    ctor: FakeDate,
    get now() { return nowMs; },
    advance(ms) { nowMs += ms; },
  };
}

// zuPetClient 替身：pc4View 出视图配置（feed 只消费 environment.weather）；
// pc4WeatherGet 只记录请求、不自动回执——快照经 flush 显式投放（主进程异步语义：发起与到达不同步）。
function makePetClient(weather) {
  const requests = [];
  const pending = [];
  return {
    pc4View() { return { environment: { weather } }; },
    pc4WeatherGet(params, cb) { requests.push({ params }); pending.push(cb); },
    requests,
    flush(ok, snapshot) {
      const cb = pending.shift();
      if (!cb) throw new Error('no pending weather-get callback');
      cb(ok ? { ok: true, snapshot } : { ok: false });
    },
  };
}

// D4 snapshot 形状（同 tests/overlay-pet-env-fx.test.cjs 的 RAIN_VIEW 基形）
const SNAPSHOT = {
  placeId: '1', city: '北京', admin1: '北京市', countryCode: 'CN',
  weatherCode: 61, temperatureC: 8, apparentC: 6, windKph: 10, humidityPercent: 40,
  observedAt: '2026-12-03T12:00', fetchedAt: 0, expiresAt: 0,
  stale: false, timezone: 'x', placeEpoch: 1,
};
const snap = (over) => Object.assign({}, SNAPSHOT, over);

function captureEnvFx(h) {
  const env = { mounts: [], updates: [], disposed: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount(host) { env.mounts.push(host); return { ok: true }; },
    update(s) { env.updates.push(s); },
    dispose() { env.disposed++; },
  });
  return env;
}

function bootStage(h, phase) {
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, phase);
  return [...h.ctx.zuMascotStages.values()][0];
}

test('PC4 F-P1-1: every env-fx update from the mascot render beat carries all six feed dimensions', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  const env = captureEnvFx(h);   // 无 zuPetClient：feed 走「无配置」分支（scope off、view null）
  const rec = bootStage(h);
  h.ctx.zuMascotRenderStage(rec);

  assert.ok(env.updates.length >= 1, 'update drives on the first render beat');
  const p = env.updates[env.updates.length - 1];
  for (const key of ['dayNight', 'busy', 'reduceMotion', 'hidden', 'view', 'scope']) {
    assert.ok(Object.prototype.hasOwnProperty.call(p, key), 'payload key is present: ' + key);
  }
  assert.equal(p.dayNight, true, 'dayNight is on with habitat enabled and actors on stage');
  assert.equal(p.busy, false, 'idle phase reports the idle tier');
  assert.equal(p.reduceMotion, false);
  assert.equal(p.hidden, false);
  assert.equal(p.view, null, 'no client: view is strictly null');
  assert.equal(p.scope, 'off', 'no weather config: scope is off');
  h.ctx.zuMascotDispose();
});

test('PC4 F-P1-1: view is strictly null before the receipt, then the fresh snapshot object itself with the configured scope', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotRenderStage(rec);   // 配置可喂、快照未回：请求已发出、view 严格 null
  let p = env.updates[env.updates.length - 1];
  assert.equal(p.view, null, 'no snapshot yet: view is strictly null (never a stale value or undefined)');
  assert.ok(Object.prototype.hasOwnProperty.call(p, 'view'), 'the view key is present even when null');
  assert.equal(p.scope, 'local', 'scope mirrors the configured effectScope before any snapshot');
  assert.equal(client.requests.length, 1, 'one authorized weather-get issued');
  // params 对象产自沙箱 realm（原型不同），按既有约定「跨 realm 先展开再比」逐字段断言
  assert.equal(client.requests[0].params.consent, true, 'the request re-states consent');
  assert.equal(client.requests[0].params.city, '北京', 'the request carries the configured city');
  assert.equal(Object.keys(client.requests[0].params).length, 2, 'the request carries exactly consent and city');

  const S = snap({ fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flush(true, S);
  h.ctx.zuMascotRenderStage(rec);   // 新鲜快照：原对象直喂
  p = env.updates[env.updates.length - 1];
  assert.equal(p.view, S, 'fresh snapshot is fed by identity');
  assert.equal(p.scope, 'local', 'scope is the effectScope string');
  assert.equal(client.requests.length, 1, 'no duplicate request while the snapshot is fresh');
  h.ctx.zuMascotDispose();
});

test('PC4 F-P1-1: an expired snapshot falls back to view=null and refresh attempts stay inside the 60s throttle', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotRenderStage(rec);
  // 短 TTL（30s）：过期点落在 60s 发起节流窗内，可同时覆盖「过期回落」与「窗内不重发」
  const S = snap({ fetchedAt: clock.now, expiresAt: clock.now + 30000 });
  client.flush(true, S);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, S, 'fresh baseline feeds the snapshot');
  assert.equal(client.requests.length, 1);

  clock.advance(31000);   // 已过 expiresAt（+31s），仍在上次发起的 60s 节流窗内
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, null, 'expired snapshot feeds null, not the stale cache');
  assert.equal(client.requests.length, 1, 'inside the 60s attempt throttle: no re-request');

  clock.advance(30000);   // 距上次发起 61s：节流窗已过，恰好一次续期尝试
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, null, 'refresh is async: view stays null until the receipt lands');
  assert.equal(client.requests.length, 2, 'exactly one refresh attempt after the throttle window');

  h.ctx.zuMascotRenderStage(rec);   // 同一节流窗内再渲染：不重复重发
  assert.equal(env.updates[env.updates.length - 1].view, null);
  assert.equal(client.requests.length, 2, 'a beat inside the throttle window never re-sends');

  const S2 = snap({ fetchedAt: clock.now, expiresAt: clock.now + 120000 });
  client.flush(true, S2);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, S2, 'the renewed snapshot resumes feeding');
  assert.equal(client.requests.length, 2, 'a fresh renewed snapshot suppresses further requests');
  h.ctx.zuMascotDispose();
});

test('PC4 F-P1-1: revoked consent keeps view permanently null and never issues another weather-get', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ effectScope: 'window', consent: true, city: '上海' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotRenderStage(rec);
  const S = snap({ city: '上海', fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flush(true, S);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, S, 'baseline: the consented feed delivers the snapshot');
  assert.equal(client.requests.length, 1);

  client.pc4View = () => ({ environment: { weather: { effectScope: 'window', consent: false, city: '上海' } } });
  h.ctx.zuMascotRenderStage(rec);   // 撤权：缓存即弃、view 恒 null、不再发请求
  let p = env.updates[env.updates.length - 1];
  assert.equal(p.view, null, 'revoked consent feeds null immediately (cached snapshot dropped)');
  assert.equal(p.scope, 'window', 'scope stays the configured effectScope (eligibility belongs to env-fx)');
  assert.equal(client.requests.length, 1, 'no new request after revocation');

  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].view, null, 'view stays null on every later beat');
  assert.equal(client.requests.length, 1);
  assert.ok(client.requests.every((r) => r.params.consent === true), 'every issued request was consented');

  h.ctx.zuMascotDispose();

  // 从未授权：全程零 weather-get（D4「consent!==true 全程零网络」的喂入端面）
  const h2 = createHarness({ mascotRoster: { g: 1 } });
  h2.ctx.Date = makeClock().ctor;
  const client2 = makePetClient({ effectScope: 'window', consent: false, city: '上海' });
  h2.ctx.zuPetClient = client2;
  const env2 = captureEnvFx(h2);
  const rec2 = bootStage(h2);
  h2.ctx.zuMascotRenderStage(rec2);
  h2.ctx.zuMascotRenderStage(rec2);
  assert.equal(client2.requests.length, 0, 'never-consented: zero weather-get requests');
  assert.equal(env2.updates[env2.updates.length - 1].view, null, 'never-consented: view stays null');
  assert.equal(env2.updates[env2.updates.length - 1].scope, 'window');
  h2.ctx.zuMascotDispose();
});
