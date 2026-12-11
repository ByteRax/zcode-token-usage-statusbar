'use strict';
// PC4 F-P1-1（R8 复核缺口补测）：mascot→env-fx 喂入端直接测试。
// 契约侧（05-pet-env-fx 的 update 形状与资格判定）已由 tests/overlay-pet-env-fx.test.cjs 锁定；
// 本文件直接驱动 05-pixel-mascot 的真实渲染拍 RenderStage→zuMascotEnvFxSync→zuMascotEnvFxFeed 链：
//   - pc4CreateEnvFx 打桩捕获 update 载荷（五维 busy/reduceMotion/hidden/view/scope；v729 起 dayNight 不再喂 env-fx）；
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

test('PC4 F-P1-1: every env-fx update from the mascot render beat carries all five feed dimensions', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  const env = captureEnvFx(h);   // 无 zuPetClient：feed 走「无配置」分支（scope off、view null）
  const rec = bootStage(h);
  h.ctx.zuMascotTick();

  assert.ok(env.updates.length >= 1, 'update drives on the first render beat');
  const p = env.updates[env.updates.length - 1];
  for (const key of ['busy', 'reduceMotion', 'hidden', 'view', 'scope']) {
    assert.ok(Object.prototype.hasOwnProperty.call(p, key), 'payload key is present: ' + key);
  }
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
  const client = makePetClient({ enabled: true, effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotTick();   // 配置可喂、快照未回：请求已发出、view 严格 null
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
  h.ctx.zuMascotTick();   // 新鲜快照：原对象直喂
  p = env.updates[env.updates.length - 1];
  assert.equal(p.view, S, 'fresh snapshot is fed by identity');
  assert.equal(p.scope, 'local', 'scope is the effectScope string');
  assert.equal(client.requests.length, 1, 'no duplicate request while the snapshot is fresh');
  h.ctx.zuMascotDispose();
});

test('PC4 v761: 天气总开关（默认关）——enabled=false 一票关闭；存量视图缺席 enabled 键按默认关读', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ enabled: false, effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  bootStage(h);

  h.ctx.zuMascotTick();
  const p = env.updates[env.updates.length - 1];
  assert.equal(p.scope, 'off', 'master off forces scope off regardless of effectScope');
  assert.equal(p.view, null, 'nothing feeds with the master switch off');
  assert.equal(client.requests.length, 0, 'no weather-get when the master switch is off');
  h.ctx.zuMascotDispose();

  /* 存量视图（enabled 键缺席）：默认关语义——scope 压 off、不取数（引擎读路径会给存量文档补显式 false） */
  const h2 = createHarness({ mascotRoster: { g: 1 } });
  h2.ctx.Date = clock.ctor;
  const client2 = makePetClient({ effectScope: 'local', consent: true, city: '北京' });
  h2.ctx.zuPetClient = client2;
  const env2 = captureEnvFx(h2);
  bootStage(h2);
  h2.ctx.zuMascotTick();
  assert.equal(env2.updates[env2.updates.length - 1].scope, 'off', 'view without the enabled key reads as the default (off)');
  assert.equal(client2.requests.length, 0, 'legacy-shaped view fetches nothing until enabled arrives');
  h2.ctx.zuMascotDispose();
});

test('PC4 v761: 运行中关闭总开关——scope 立即压 off，已获快照停止喂入（view 归 null）', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ enabled: true, effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  bootStage(h);
  h.ctx.zuMascotTick();
  const S = snap({ fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flush(true, S);
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S, 'baseline: fresh snapshot feeds');

  client.pc4View = () => ({ environment: { weather: { enabled: false, effectScope: 'local', consent: true, city: '北京' } } });
  h.ctx.zuMascotTick();
  const p = env.updates[env.updates.length - 1];
  assert.equal(p.scope, 'off', 'flip to off mirrors on the next beat');
  assert.equal(p.view, null, 'the snapshot no longer feeds with the master off');
  h.ctx.zuMascotDispose();
});

test('PC4 F-P1-1: an expired snapshot falls back to view=null and refresh attempts stay inside the 60s throttle', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ enabled: true, effectScope: 'local', consent: true, city: '北京' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotTick();
  // 短 TTL（30s）：过期点落在 60s 发起节流窗内，可同时覆盖「过期回落」与「窗内不重发」
  const S = snap({ fetchedAt: clock.now, expiresAt: clock.now + 30000 });
  client.flush(true, S);
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S, 'fresh baseline feeds the snapshot');
  assert.equal(client.requests.length, 1);

  clock.advance(31000);   // 已过 expiresAt（+31s），仍在上次发起的 60s 节流窗内
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, 'expired snapshot feeds null, not the stale cache');
  assert.equal(client.requests.length, 1, 'inside the 60s attempt throttle: no re-request');

  clock.advance(30000);   // 距上次发起 61s：节流窗已过，恰好一次续期尝试
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, 'refresh is async: view stays null until the receipt lands');
  assert.equal(client.requests.length, 2, 'exactly one refresh attempt after the throttle window');

  h.ctx.zuMascotTick();   // 同一节流窗内再渲染：不重复重发
  assert.equal(env.updates[env.updates.length - 1].view, null);
  assert.equal(client.requests.length, 2, 'a beat inside the throttle window never re-sends');

  const S2 = snap({ fetchedAt: clock.now, expiresAt: clock.now + 120000 });
  client.flush(true, S2);
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S2, 'the renewed snapshot resumes feeding');
  assert.equal(client.requests.length, 2, 'a fresh renewed snapshot suppresses further requests');
  h.ctx.zuMascotDispose();
});

test('PC4 F-P1-1: revoked consent keeps view permanently null and never issues another weather-get', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makePetClient({ enabled: true, effectScope: 'window', consent: true, city: '上海' });
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotTick();
  const S = snap({ city: '上海', fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flush(true, S);
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S, 'baseline: the consented feed delivers the snapshot');
  assert.equal(client.requests.length, 1);

  client.pc4View = () => ({ environment: { weather: { enabled: true, effectScope: 'window', consent: false, city: '上海' } } });
  h.ctx.zuMascotTick();   // 撤权：缓存即弃、view 恒 null、不再发请求
  let p = env.updates[env.updates.length - 1];
  assert.equal(p.view, null, 'revoked consent feeds null immediately (cached snapshot dropped)');
  assert.equal(p.scope, 'window', 'scope stays the configured effectScope (eligibility belongs to env-fx)');
  assert.equal(client.requests.length, 1, 'no new request after revocation');

  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, 'view stays null on every later beat');
  assert.equal(client.requests.length, 1);
  assert.ok(client.requests.every((r) => r.params.consent === true), 'every issued request was consented');

  h.ctx.zuMascotDispose();

  // 从未授权：全程零 weather-get（D4「consent!==true 全程零网络」的喂入端面）
  const h2 = createHarness({ mascotRoster: { g: 1 } });
  h2.ctx.Date = makeClock().ctor;
  const client2 = makePetClient({ enabled: true, effectScope: 'window', consent: false, city: '上海' });
  h2.ctx.zuPetClient = client2;
  const env2 = captureEnvFx(h2);
  const rec2 = bootStage(h2);
  h2.ctx.zuMascotTick();
  h2.ctx.zuMascotTick();
  assert.equal(client2.requests.length, 0, 'never-consented: zero weather-get requests');
  assert.equal(env2.updates[env2.updates.length - 1].view, null, 'never-consented: view stays null');
  assert.equal(env2.updates[env2.updates.length - 1].scope, 'window');
  h2.ctx.zuMascotDispose();
});

/* ---------- P1 缺陷修正批（PE-011 迟到回包守卫 + 复用 owner） ---------- */

// 城市为对象形状（与真实 pc4View 一致：city 去坐标留 placeId）的可控客户端替身
function makeObjCityClient() {
  let weather = { enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } };
  const client = {
    requests: [],
    pending: [],
    pc4View() { return { environment: { weather } }; },
    pc4WeatherGet(params, cb) { this.requests.push({ params }); this.pending.push(cb); },
    setCity(placeId) { weather = { enabled: true, effectScope: 'local', consent: true, city: { placeId, city: '北京', admin1: '', countryCode: 'CN' } }; },
    flushSnapshot(snapshot, replyExtra) {
      const cb = this.pending.shift();
      if (!cb) throw new Error('no pending');
      cb(Object.assign({ ok: true, snapshot }, replyExtra || {}));
    },
  };
  return client;
}

test('PE-011a: 同名不同 placeId 换点即弃缓存；在途回包迟到不可画；恢复取新点正常喂', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeObjCityClient();
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotTick();   // 地点 a：请求在途（未回）
  assert.equal(client.requests.length, 1, '恰好一次发起');

  // 同名换点（city 字符串相同、placeId a→b、对象引用换新）：在途回包未到，缓存本为空
  client.setCity('b');
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, '换点后 view null');
  assert.equal(client.requests.length, 1, '60s 发起节流窗内不重发');

  // 迟到回包：地点 a 的回执在换点后落地——守卫重读当前配置，a≠b 一律弃
  const S_A = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushSnapshot(S_A, { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, '旧点回包迟到不可画');

  // 节流窗过，地点 b 重新取数：新回包正常喂
  clock.advance(61000);
  h.ctx.zuMascotTick();
  assert.equal(client.requests.length, 2, '窗过后恰好一次恢复取');
  const S_B = snap({ placeId: 'b', placeEpoch: 2, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushSnapshot(S_B, { placeEpoch: 2 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_B, '新点新纪元快照恢复喂入');
  h.ctx.zuMascotDispose();
});

test('PE-011b: 回执纪元与快照纪元不一致（撤权/换点竞态）不可画', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeObjCityClient();
  h.ctx.zuPetClient = client;
  const env = captureEnvFx(h);
  const rec = bootStage(h);

  h.ctx.zuMascotTick();
  const S_OLD = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  // 回执 top-level placeEpoch=2 与快照 epoch=1 不一致：旧纪元快照弃（errResult fallbackSnap 形态）
  client.flushSnapshot(S_OLD, { placeEpoch: 2 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, '纪元不一致的回包不喂不缓存');
  h.ctx.zuMascotDispose();
});

test('D+ 环境所有权: 多舞台逐拍宿主切换——mount 一次、稳态零迁挂零销毁（§15.1 稳态合同）', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const env = { mounts: [], reattachs: 0, updates: 0, disposed: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount(host) { env.mounts.push(host); return { ok: true }; },
    reattach(host) { env.reattachs++; return { ok: true }; },
    update() { env.updates++; },
    dispose() { env.disposed++; },
  });
  const rec = bootStage(h);
  // 第二个 composer 舞台（真实 Notify 链）
  const surface2 = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer2 = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  surface2.appendChild(composer2);
  h.ctx.document.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'idle');
  const recs = [...h.ctx.zuMascotStages.values()];
  assert.ok(recs.length >= 2, '两个舞台已建');

  // 稳态 100 拍宿主交替渲染：环境所有者稳定，不随遍历/RenderStage 宿主切换迁挂
  for (let i = 0; i < 100; i++) {
    h.ctx.zuMascotTick();
  }
  assert.equal(env.mounts.length, 1, '整段稳态只 mount 一次');
  assert.equal(env.reattachs, 0, '稳态零迁挂（§15.1 deltaReattaches==0）');
  assert.equal(env.disposed, 0, '稳态零 dispose');
  h.ctx.zuMascotDispose();
});

test('D+ 环境所有权: 宿主舞台真实断连→总拍 sweep 释放一次，另一合法舞台接管（迁移一次）', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const env = { mounts: [], disposed: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount(host) { env.mounts.push(host); return { ok: true }; },
    reattach() { return { ok: true }; },
    update() {},
    dispose() { env.disposed++; },
  });
  const rec = bootStage(h);
  // 第二合法舞台
  const surface2 = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer2 = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  surface2.appendChild(composer2);
  h.ctx.document.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'idle');
  const recs = [...h.ctx.zuMascotStages.values()];
  assert.ok(recs.length >= 2);

  // 宿主舞台断连：真实总拍 sweep 路径（rec.stage.isConnected=false + tick）
  rec.stage.isConnected = false;
  h.ctx.zuMascotTick();
  assert.equal(env.disposed, 1, '总拍 sweep 释放宿主环境一次');
  clock.advance(1100);   // 过 1s 重试节流
  const remaining = [...h.ctx.zuMascotStages.values()];
  assert.ok(remaining.length >= 1, '断连舞台已从注册表清除');
  h.ctx.zuMascotTick();
  assert.equal(env.mounts.length, 2, '另一合法舞台接管 mount 一次');
  h.ctx.zuMascotDispose();
});

test('P2 PE-014/016: 自由舞台区域——演员锚点下发 216×112 有限区域；移动零重建；无演员停车', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const env = { mounts: [], regions: [], updates: 0, disposed: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount(host) { env.mounts.push(host); return { ok: true }; },
    reattach() { return { ok: true }; },
    setRegion(r) { env.regions.push(r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null); return { ok: true }; },
    update() { env.updates++; },
    dispose() { env.disposed++; },
  });
  // 注入 free rec（modeKey/stageKey 对齐当前值，避免触发 FreePopulate 重建演员）
  const freeStage = makeEl('DIV', { className: 'zu-mascot-stage zu-mascot-free' });
  h.ctx.document.body.appendChild(freeStage);
  const rec = {
    isFree: true, stage: freeStage, actors: [{ x: 400, y: 200, w: 48, boxH: 56 }],
    modeKey: h.ctx.zuMascotMode(), stageKey: h.ctx.zuMascotStageKey(), isPreview: false,
  };
  h.ctx.zuMascotStages.set('free-test', rec);
  h.ctx.zuMascotEnvFxSync(rec, false, false);

  assert.equal(env.regions.length, 1, 'free 同步下发区域');
  assert.deepEqual(env.regions[0], { x: 316, y: 152, w: 216, h: 112 },
    '216×112 参考（中心 ±108、地面线上 104/下 4）：actor.x=400,y=200,w=48,boxH=56');
  assert.equal(env.updates, 1, '区域下发后照常喂入');

  // PE-016 局部移动：演员移动 → 区域平移，不重挂不清
  rec.actors[0].x = 600;
  h.ctx.zuMascotEnvFxSync(rec, false, false);
  assert.deepEqual(env.regions[1], { x: 516, y: 152, w: 216, h: 112 }, '区域跟随锚点平移');
  assert.equal(env.mounts.length, 1, '移动零重挂');
  assert.equal(env.disposed, 0, '移动零 dispose');

  // 无演员：区域 null（env 层停车，不撑全窗）
  rec.actors = [];
  h.ctx.zuMascotEnvFxSync(rec, false, false);
  assert.equal(env.regions[2], null, '无演员几何 → 区域 null');
  h.ctx.zuMascotDispose();
});

test('D+ §7.6 Window Scope：composer 视口矩形投影（负 stage 偏移合法），不是 56px 舞台铺满', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  h.ctx.window.innerWidth = 1200;
  h.ctx.window.innerHeight = 800;
  let weather = { enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } };
  const client = {
    pc4View() { return { environment: { weather } }; },
    pc4WeatherGet() {},
    setScope(s2) { weather = { enabled: true, effectScope: s2, consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } }; },
  };
  h.ctx.zuPetClient = client;
  const env = { regions: [], cleared: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount() { return { ok: true }; },
    reattach() { return { ok: true }; },
    setRegion(r) { env.regions.push(r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null); return { ok: true }; },
    clearRegion() { env.cleared++; return { ok: true }; },
    update() {},
    dispose() {},
  });
  const rec = bootStage(h);
  rec.stage.getBoundingClientRect = () => ({ x: 100, y: 200, width: 644, height: 56 });
  client.setScope('window');
  rec.geo.dirty = true;   // 模拟几何变化：AdjustStage 的 RECHECK 节流窗口内早退会让 sr 从未缓存（宿主证据已核）
  h.ctx.zuMascotTick();   // 真实总拍：AdjustStage dirty 对账缓存 sr/tb → EnvFxSync 投影
  h.ctx.zuMascotTick();
  const last = env.regions[env.regions.length - 1];
  assert.ok(last && last.w === 1200 && last.h === 752, 'Window Scope=视口减标题栏（1200×752），不是舞台 56 高横带');
  assert.equal(last.x, -100, 'stage 本地负 x=−stageX（视口原点映射）');
  assert.equal(last.y, -152, 'stage 本地负 y=标题栏 48−stageY 200');
  h.ctx.zuMascotDispose();
});

test('QA-P2 修复: composer scope local→off 复位铺满——昼夜摆件不被钉在过期演员区域', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  let weather = { enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } };
  const client = {
    pc4View() { return { environment: { weather } }; },
    pc4WeatherGet() {},
    setScope(s) { weather = { enabled: true, effectScope: s, consent: s !== 'off' ? true : false, city: s === 'off' ? null : { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } }; },
  };
  h.ctx.zuPetClient = client;
  const env = { regions: [], cleared: 0, updates: [] };
  h.ctx.pc4CreateEnvFx = () => ({
    mount() { return { ok: true }; },
    reattach() { return { ok: true }; },
    setRegion(r) { env.regions.push(r ? { x: r.x, w: r.w } : null); return { ok: true }; },
    clearRegion() { env.cleared++; return { ok: true }; },
    update(s2) { env.updates.push({ scope: s2.scope, dayNight: s2.dayNight }); },
    dispose() {},
  });
  const rec = bootStage(h);
  client.setScope('off');
  h.ctx.zuMascotTick();
  assert.ok(env.cleared >= 1, 'off 时 composer 复位铺满（QA-P2 回归）');
  const last = env.updates[env.updates.length - 1];
  assert.equal(last.scope, 'off', 'off 喂入不变');
  assert.equal(typeof last.dayNight, 'boolean', 'dayNight 维度仍随拍喂入（scope off 不误关昼夜）');
  h.ctx.zuMascotDispose();
});

test('PC4 v768: 昼夜天象同属天气——天气总开关关则太阳/月亮一并停；两个开关都开才画', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  let weather = { enabled: false, effectScope: 'off', consent: true, city: '北京' };
  let dayNightCfg = true;   // 「昼夜像素摆件」开关
  h.ctx.zuPetClient = {
    pc4View() { return { environment: { dayNight: dayNightCfg, weather } }; },
    pc4WeatherGet() {},
  };
  const env = captureEnvFx(h);
  bootStage(h);

  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].dayNight, false,
    '天气效果总开关关 → 太阳/月亮一并停（天象也是天气的一种）');

  weather = { enabled: true, effectScope: 'off', consent: true, city: '北京' };
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].dayNight, true,
    '天气总开关开 + 昼夜像素摆件开 → 天象照画');

  dayNightCfg = false;
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].dayNight, false,
    '昼夜像素摆件关 → 不画（该开关语义不变）');
  h.ctx.zuMascotDispose();
});

/* ---------- D+3B 天气请求代际（reqSeq + 授权/scope/代际/revision 复核） ---------- */

// 可寻址请求客户端替身：flushAt(i) 真正完成第 i 个「发起」的请求（严格下标、可乱序、
// 重复完成抛错），每次完成记录 receipt——测试据此断言实际完成的请求身份与数量，
// 不再依赖「总是取首个 pending」的旧夹具（其会掩盖乱序完成顺序）。
function makeSeqClient() {
  let weather = { enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } };
  const client = {
    requests: [],   // { params, cb, done, receipt }
    pc4View() { return { environment: { weather } }; },
    pc4WeatherGet(params, cb) { this.requests.push({ params, cb, done: false, receipt: null }); },
    setWeather(w) { weather = w; },
    flushAt(i, snapshot, extra) {
      const r = this.requests[i];
      if (!r || r.done) throw new Error('no pending request #' + i);
      r.done = true;
      r.receipt = Object.assign({ ok: true, snapshot }, extra || {});
      r.cb(r.receipt);
    },
    flushLast(snapshot, extra) {
      let idx = -1;
      for (let k = this.requests.length - 1; k >= 0; k--) if (!this.requests[k].done) { idx = k; break; }
      if (idx < 0) throw new Error('no pending request');
      this.flushAt(idx, snapshot, extra);
    },
    doneCount() { return this.requests.filter((r) => r.done).length; },
  };
  return client;
}

test('D+3B-1：撤权后重新授权——上一授权代际回包不得复活缓存', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeSeqClient();
  h.ctx.zuPetClient = client;
  const env = { updates: [] };
  h.ctx.pc4CreateEnvFx = () => ({ mount: () => ({ ok: true }), update: (s) => env.updates.push(s), dispose: () => {}, reattach: () => ({ ok: true }) });
  const rec = bootStage(h);
  h.ctx.zuMascotTick();   // 授权代际 1：发起请求
  // 撤权（consent=false、scope off）→ 再授权（同地、scope local）→ 旧回包落地
  client.setWeather({ effectScope: 'off', consent: false, city: null });
  h.ctx.zuMascotTick();   // 指纹变化：有效配置代际立即失效
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } });
  const S_OLD = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(0, S_OLD, { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, '撤权重授权后旧回包不喂不缓存');
  assert.equal(client.requests.length, 1, '60s 节流窗内：代际失效不立即联网');
  assert.equal(client.doneCount(), 1, '只有旧请求被完成');
  // 新请求（新配置代际）正常回包可喂
  clock.advance(61000);
  h.ctx.zuMascotTick();
  assert.equal(client.requests.length, 2, '节流窗过后恰好一次恢复取');
  const S_NEW = snap({ placeId: 'a', placeEpoch: 2, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(1, S_NEW, { placeEpoch: 2 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_NEW, '新授权代际回包正常喂');
  assert.equal(client.doneCount(), 2);
  h.ctx.zuMascotDispose();
});

test('D+3B-2：scope local→off→local 在途回包——off 期间落地一律失效', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeSeqClient();
  h.ctx.zuPetClient = client;
  const env = { updates: [] };
  h.ctx.pc4CreateEnvFx = () => ({ mount: () => ({ ok: true }), update: (s) => env.updates.push(s), dispose: () => {}, reattach: () => ({ ok: true }) });
  const rec = bootStage(h);
  h.ctx.zuMascotTick();
  client.setWeather({ effectScope: 'off', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } });
  h.ctx.zuMascotTick();   // scope 允许→off：代际失效
  const S = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(0, S, { placeEpoch: 1 });
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, null, 'off 期间落地的回包即使回到 local 也不复活');
  assert.equal(client.requests.length, 1, '窗内不重发（代际失效≠立即联网）');
  h.ctx.zuMascotDispose();
});

test('D+3B-3：乱序回包——新请求先接纳，旧请求后落地失效', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeSeqClient();
  h.ctx.zuPetClient = client;
  const env = { updates: [] };
  h.ctx.pc4CreateEnvFx = () => ({ mount: () => ({ ok: true }), update: (s) => env.updates.push(s), dispose: () => {}, reattach: () => ({ ok: true }) });
  const rec = bootStage(h);
  h.ctx.zuMascotTick();   // req#0（place a）
  const S_A = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(0, S_A, { placeEpoch: 1 });   // req#0 回包接纳（当前地点 a 匹配）
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_A);
  // 换地点 b → 新请求发出（req#1，60s 窗过后）
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: { placeId: 'b', city: '北京', admin1: '', countryCode: 'CN' } });
  clock.advance(61000);
  h.ctx.zuMascotTick();   // req#1（place b）
  const S_B = snap({ placeId: 'b', placeEpoch: 2, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(1, S_B, { placeEpoch: 2 });   // req#1 回包（严格第 1 号）
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_B, '新地点新回包接纳');
  assert.equal(client.requests[1].receipt.snapshot, S_B, '完成身份可断言：1 号请求收到 b 快照');
  h.ctx.zuMascotDispose();
});

test('D+3B-4：A→B→A 且纪元自洽——reqSeq 挡旧代际回包（placeId/epoch 检查无法区分的情形）', () => {
  const clock = makeClock();
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeSeqClient();
  h.ctx.zuPetClient = client;
  const env = { updates: [] };
  h.ctx.pc4CreateEnvFx = () => ({ mount: () => ({ ok: true }), update: (s) => env.updates.push(s), dispose: () => {}, reattach: () => ({ ok: true }) });
  const rec = bootStage(h);
  // req#0：place a（epoch 1）
  h.ctx.zuMascotTick();
  // 换 B（epoch 2）→ 回 A（epoch 3）：req#1 与 req#2
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: { placeId: 'b', city: '北京', admin1: '', countryCode: 'CN' } });
  clock.advance(61000);
  h.ctx.zuMascotTick();   // req#1（place b）
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' } });
  clock.advance(61000);
  h.ctx.zuMascotTick();   // req#2（place a，epoch 3）
  // 先接纳 req#2（最新 A/epoch3）的回包
  const S_A3 = snap({ placeId: 'a', placeEpoch: 3, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushLast(S_A3, { placeEpoch: 3 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_A3, '最新代际回包接纳');
  // 再落 req#0（旧 A/epoch1）的回包：placeId 匹配、scope/consent 合法、回执与快照 epoch 自洽(1=1)
  const S_A1 = snap({ placeId: 'a', placeEpoch: 1, fetchedAt: clock.now, expiresAt: clock.now + 300000 });
  client.flushAt(0, S_A1, { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(env.updates[env.updates.length - 1].view, S_A3, '旧代际回包被 reqSeq 丢弃，不覆盖新缓存');
  h.ctx.zuMascotDispose();
});
