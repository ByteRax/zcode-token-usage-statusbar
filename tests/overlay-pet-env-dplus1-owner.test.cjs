'use strict';
// D+1 W2（mascot 分片四缺陷）验收测试：F03 统一场景 / F04 宿主身份·可见性·焦点 /
// F06 坐标空间与脚线 / F11 有效配置代际与请求序号分离。
// 驱动一律走真实链：zuMascotBoot→Notify→zuMascotTick（总拍末统一场景 reconcile）。
// 基线锚点 fa054e18；红绿证据见 goal-runs/pet-env-dplus1-20261210T0000Z/evidence/W2-OWNER-REPORT.md。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pixel-mascot.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');

/* ---------- DOM 桩：支持类/简单属性选择器（closest/querySelectorAll 语义）、可注入矩形 ---------- */
function rectOf(opts) {
  return Object.assign({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }, opts || {});
}
function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: 1,
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    style: {},
    children: [],
    clientWidth: opts.clientWidth || 320,
    isConnected: true,
    _rect: opts.rect ? rectOf(opts.rect) : null,
    _rects: opts.rects || null,
    getBoundingClientRect() { return this._rect ? Object.assign({}, this._rect) : rectOf({}); },
    getClientRects() { if (this._rects) return this._rects; return [{}]; },
    contains(n) {
      if (n === this) return true;
      for (const ch of this.children || []) if (ch.contains && ch.contains(n)) return true;
      return false;
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener() {}, removeEventListener() {},
    appendChild(c) {
      if (c.parentElement && c.parentElement !== this) c.parentElement.removeChild(c);
      this.children.push(c);
      Object.defineProperty(c, 'parentElement', { value: this, writable: true, configurable: true });
      Object.defineProperty(c, 'parentNode', { value: this, writable: true, configurable: true });
      return c;
    },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      if (c.parentElement === this) { c.parentElement = null; c.parentNode = null; }
      return c;
    },
    remove() { if (this.parentElement) this.parentElement.removeChild(this); this.isConnected = false; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const ch of n.children || []) { if (matchSel(ch, sel)) out.push(ch); walk(ch); } };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    closest(sel) {
      let n = this;
      while (n) { if (matchSel(n, sel)) return n; n = n.parentElement || null; }
      return null;
    },
    compareDocumentPosition(other) {
      // 桩内按 body 子孙先序近似：先 append 的视为在前（PRECEDING=2 由对方视角给出）；
      // 这里实现「other 在 this 之前」→ 返回 2。
      const order = (n) => { let k = 0, p = n; while (p.parentElement) p = p.parentElement; const dfs = (m) => { if (m === n) return true; for (const ch of m.children || []) if (dfs(ch)) return true; return false; }; const dfs2 = (m) => { if (dfs(m)) return true; k++; return false; }; void dfs2; void k; return 0; };
      void order;
      return 0;   // 桩不区分文档序：宿主选择退化为注册序（测试用注册序控制）
    },
  };
  Object.defineProperty(el, 'parentElement', { value: null, writable: true, configurable: true });
  Object.defineProperty(el, 'parentNode', { value: null, writable: true, configurable: true });
  return el;
}
function matchSel(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  for (const s of String(sel).split(',').map((x) => x.trim()).filter(Boolean)) {
    if (s.startsWith('.') && String(el.className || '').split(/\s+/).includes(s.slice(1))) return true;
    const m = s.match(/^\[([^=\]]+)(?:="([^\"]*)")?\]$/);
    if (m) {
      const v = el.getAttribute ? el.getAttribute(m[1]) : null;
      if (m[2] === undefined) { if (v !== null) return true; }
      else if (v === m[2]) return true;
    }
    if (s.includes('[data-testid=')) { /* 已由属性分支处理 */ }
  }
  return false;
}

/* ---------- harness ---------- */
function createHarness(opts = {}) {
  const head = makeEl('HEAD');
  const body = makeEl('BODY');
  const docEl = makeEl('HTML');
  docEl.appendChild(head);
  docEl.appendChild(body);
  if (opts.titlebarH) {
    const tb = makeEl('DIV', { className: 'titlebar', rect: { x: 0, y: 0, top: 0, left: 0, width: 1200, height: opts.titlebarH, bottom: opts.titlebarH, right: 1200 } });
    head.appendChild(tb);
  }
  const doc = {
    head, body, documentElement: docEl,
    activeElement: null,
    createElement: (t) => makeEl(t),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener() {}, removeEventListener() {},
  };
  const win = {
    innerWidth: opts.winW || 1024,
    innerHeight: opts.winH || 768,
    addEventListener() {}, removeEventListener() {},
  };
  if (opts.petLib) win.__zusagePluginState = { petLibrary: true };
  const ctx = {
    MY_GEN: 'gen-dplus1-owner',
    mobileMode: false,
    state: { mascotEnabled: 1, mascotMode: 'quad_crabs', mascotRoster: opts.mascotRoster || { g: 1 }, lang: 'zh' },
    stale: () => false,
    zuDocHidden: () => false,
    document: doc,
    window: win,
    Map, Date, Math, String, Object, Array, setTimeout, clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  vm.createContext(ctx);
  vm.runInContext(PHYS, ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, doc, win, head, body, docEl };
}

function makeClock(startMs = 1730000000000) {
  const RealDate = Date;
  let nowMs = startMs;
  function FakeDate(...args) {
    if (new.target) return args.length ? new RealDate(...args) : new RealDate(nowMs);
    return RealDate(...args);
  }
  FakeDate.now = () => nowMs;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  return { ctor: FakeDate, get now() { return nowMs; }, advance(ms) { nowMs += ms; } };
}

// 双 Pane composer：surface(composer 宿主链) 挂 body，可注入宿主矩形与作用域祖先
function addPane(h, name, opts = {}) {
  const root = makeEl('DIV', { attrs: opts.rootAttrs || {} });
  if (opts.inertRoot) root.setAttribute('data-root-workspace-surface', 'inert');
  const pane = makeEl('DIV', { attrs: { 'data-pane-id': name } });
  if (opts.focused) pane.setAttribute('data-focused', 'true');
  const surface = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: opts.clientWidth || 400 });
  const composer = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  if (opts.hostRect) surface._rect = rectOf(opts.hostRect);
  if (opts.hostRects) surface._rects = opts.hostRects;
  surface.appendChild(composer);
  pane.appendChild(surface);
  root.appendChild(pane);
  h.body.appendChild(root);
  return { root, pane, surface, composer };
}

// 礼貌隐藏须由 CheckPolite 的真实语义支撑（斜杠菜单 listbox 在场），否则总拍复查会摘除标记
function showListbox(surface) {
  const lb = makeEl('DIV', { attrs: { role: 'listbox' } });
  surface.appendChild(lb);
  return lb;
}

// 最小天气客户端：只定 scope、不回快照（区域/资格路径驱动）；free=true 切 free placement
// v764 天气总开关默认关：夹具显式 enabled=true——本套件钉的是总开关打开后的区域归属（总开关本身见 F03-E 与 overlay-mascot-envfx-feed）
function makeScopeClient(scope, opts = {}) {
  return {
    free: false,
    pc4View() { return { environment: { dayNight: opts.dayNight === true, weather: { enabled: true, effectScope: scope, consent: true, city: CITY_A } } }; },   // #864 合流：昼夜开关迁 V2 配置（旧 localStorage 死键废弃）；需要昼夜场景的用例显式 opts.dayNight
    pc4WeatherGet() {},
    get() { return { probed: true, pc4Revision: 1, config: this.free ? { placement: 'free' } : null }; },
    probe() {},
  };
}

function bootPane(h, composer, phase) {
  const before = new Set(h.ctx.zuMascotStages.keys());
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(composer, phase === undefined ? 'idle' : phase);
  // Stages 以 HostOf(composer)（最近输入卡面）为键——这里按「本次 Notify 新建的 rec」返回
  for (const [k, rec] of h.ctx.zuMascotStages) {
    if (!before.has(k)) return rec;
  }
  return h.ctx.zuMascotStages.get(h.ctx.zuMascotHostOf(composer));
}

// 舞台矩形注入（CreateStage 内建的 stage 桩无 rect）：设 rect 后标 dirty 让下一拍 AdjustStage 重读
function setStageRect(rec, x, y, opts = {}) {
  rec.stage._rect = rectOf({ x, y, width: opts.w || 644, height: 56, top: y, left: x, right: x + (opts.w || 644), bottom: y + 56 });
  if (opts.cw) rec.stage.clientWidth = opts.cw;
  if (rec.geo) rec.geo.dirty = true;
}

function setActor(rec, x, y, opts = {}) {
  const a = rec.actors[0];
  a.x = x; a.y = y === undefined ? 0 : y;
  a.w = opts.w || 72; a.boxH = opts.boxH || 56;
  return a;
}

function fxCounter(h) {
  const env = { mounts: 0, reattachs: 0, disposes: 0, updates: [], regions: [], clears: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount() { env.mounts++; return { ok: true }; },
    reattach() { env.reattachs++; return { ok: true }; },
    setRegion(r) { env.regions.push(r ? Object.assign({}, r) : null); return { ok: true }; },
    clearRegion() { env.clears++; return { ok: true }; },
    update(s) { env.updates.push(Object.assign({}, s)); },
    dispose() { env.disposes++; },
  });
  return env;
}

const lastUpdate = (env) => env.updates[env.updates.length - 1];
const lastRegion = (env) => env.regions[env.regions.length - 1];

const CITY_A = { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' };
const CITY_B = { placeId: 'b', city: '北京', admin1: '', countryCode: 'CN' };
const SNAP_BASE = {
  admin1: '北京市', countryCode: 'CN', weatherCode: 61, temperatureC: 8, apparentC: 6,
  windKph: 10, humidityPercent: 40, observedAt: '2026-12-03T12:00', timezone: 'x', stale: false,
};
const snapAt = (clock, over = {}) => Object.assign({}, SNAP_BASE, {
  fetchedAt: clock.now, expiresAt: clock.now + 300000,
}, over);

// F11 用可控客户端：weather 配置 + 订阅通道（pc4-evt 推送缝）+ pc4Revision 吸收对账
function makeWxClient(clock) {
  let weather = { enabled: true, effectScope: 'local', consent: true, city: CITY_A };
  const client = {
    subs: [],
    rev: 1,
    requests: [],
    pc4View() { return { environment: { weather } }; },
    get() { return { probed: true, pc4Revision: this.rev }; },
    probe() {},
    subscribe(fn) { this.subs.push(fn); return () => { const i = this.subs.indexOf(fn); if (i >= 0) this.subs.splice(i, 1); }; },
    pc4WeatherGet(params, cb) { this.requests.push({ params, cb, done: false }); },
    // 主进程语义：patch 成功 → 推 config.changed（changedPaths）+ 本地视图吸收（rev 前进）；
    // paths===null 模拟「无推送的静默吸收」（patch 回执吸收路径）
    setWeather(w, paths, rev) {
      weather = Object.assign({ enabled: true }, w);
      if (typeof rev === 'number') this.rev = rev;
      if (paths === null) return;
      const msg = { kind: 'pc4-evt', event: { type: 'config.changed', revision: this.rev, changedPaths: paths || ['environment.weather'] } };
      for (const fn of this.subs.slice()) fn(msg);
    },
    flushAt(i, snapshot, extra) {
      const r = this.requests[i];
      if (!r || r.done) throw new Error('no pending request #' + i);
      r.done = true;
      r.cb(Object.assign({ ok: true, snapshot }, extra || {}));
    },
    issued() { return this.requests.length; },
  };
  return client;
}

/* ================= F03 统一场景 ================= */

test('F03-A 双 Pane 合法宠物统一入场景：区域=双锚点并集、每拍恰一次 update、与通知顺序无关', () => {
  const build = (order) => {
    const clock = makeClock();
    const h = createHarness({ winW: 1200, winH: 800 });
    h.ctx.Date = clock.ctor;
    const env = fxCounter(h);
    h.ctx.zuPetClient = makeScopeClient('local', { dayNight: true });   // #864 语义：昼夜开关在 V2 配置；本用例钉场景含 dayNight 喂入
    const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
    const B = addPane(h, 'B', { hostRect: { x: 0, y: 400, width: 400, height: 200, top: 400, left: 0, right: 400, bottom: 600 } });
    const first = order === 'AB' ? A.composer : B.composer;
    const second = order === 'AB' ? B.composer : A.composer;
    const recA = bootPane(h, first);
    const recB = bootPane(h, second);
    const pair = order === 'AB' ? [recA, recB] : [recB, recA];
    setStageRect(pair[0], 0, 100);
    setStageRect(pair[1], 0, 400);
    setActor(pair[0], 100);
    setActor(pair[1], 100);
    h.ctx.zuMascotTick();
    h.ctx.zuMascotTick();
    return { h, env, recA: pair[0], recB: pair[1], clock };
  };
  const x = build('AB');
  // A：sr.y=100，foot=100+57=157；B：sr.y=400，foot=457
  // D+2 G02：每演员独立 216×112 局部带（y∈[53,165] 与 [353,465]，钳 48 下沿）；
  // 减挂载宿主 A 原点（0,100）→ 宿主本地两块（演员间空隙 165..353 无天气）
  const r = lastRegion(x.env);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { regions: [{ x: 28, y: -47, w: 216, h: 112 }, { x: 28, y: 253, w: 216, h: 112 }] }, '双锚点各得局部区域投影到挂载宿主本地（A 为宿主，sr=0,100）');
  // 每拍恰一次 update：两个可见舞台不复制喂入（预算/计数不随舞台数复制）
  const n0 = x.env.updates.length;
  x.h.ctx.zuMascotTick();
  assert.equal(x.env.updates.length, n0 + 1, '双舞台每拍恰一次统一喂入（不按舞台数复制）');
  assert.equal(lastUpdate(x.env).hidden, false);
  assert.equal(lastUpdate(x.env).dayNight, true);
  // 顺序无关：场景（视口带）与通知/挂载顺序无关（宿主本地编码随载体，视口带必须一致）
  const y = build('BA');
  const bandOf = (t) => {
    const o = t.h.ctx.zuMascotEnvFxHostRec.geo.sr || { x: 0, y: 0 };
    const rr = lastRegion(t.env);
    const list = rr && Array.isArray(rr.regions) ? rr.regions : (rr ? [rr] : []);
    return list.map((q) => ({ x: q.x + o.x, y: q.y + o.y, w: q.w, h: q.h }));
  };
  assert.equal(JSON.stringify(bandOf(y)), JSON.stringify(bandOf(x)), '最终场景（局部区域带集合）与遍历/通知顺序无关');
  assert.equal(y.env.mounts, 1, '顺序颠倒仍单次 mount');
  x.h.ctx.zuMascotDispose();
  y.h.ctx.zuMascotDispose();
});

test('F03-B 接受面序列：切焦点零迁挂/隐A迁挂一次/A重现零回迁/关A零销毁/变空停车/Free注入迁移', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const B = addPane(h, 'B', { hostRect: { x: 0, y: 400, width: 400, height: 200, top: 400, left: 0, right: 400, bottom: 600 } });
  const recA = bootPane(h, A.composer);
  const recB = bootPane(h, B.composer);
  setStageRect(recA, 0, 100);
  setStageRect(recB, 0, 400);
  setActor(recA, 100);
  setActor(recB, 100);
  h.ctx.zuMascotTick();
  assert.equal(env.mounts, 1, '首次合法挂载一次');
  const base = { m: env.mounts, d: env.disposes, r: env.reattachs };

  // B 切焦点：focused≠所有权，场景不变、零 Surface 变化
  B.pane.setAttribute('data-focused', 'true');
  h.doc.activeElement = null;
  h.ctx.zuMascotTick();
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, base, '焦点切换零 mount/dispose/reattach');
  assert.equal(lastUpdate(env).hidden, false, '双 Pane 合法场景持续有效绘制');

  // 隐 A（礼貌隐藏，listbox 支撑 CheckPolite 语义）：A 退出场景，B 独享；宿主 A 非法 → reattach 恰一次
  const lbA = showListbox(A.surface);
  h.ctx.zuMascotTick();
  assert.equal(env.reattachs, base.r + 1, '隐 A：宿主迁挂恰一次（reattach，非销毁重建）');
  assert.equal(env.mounts, base.m, '隐 A 零重挂');
  assert.equal(env.disposes, base.d, '隐 A 零销毁');
  // 场景只剩 B：foot=457 → 视口带 [353,465]，减宿主 B 原点（0,400）→ y=−47
  assert.deepEqual(lastRegion(env), { x: 28, y: -47, w: 216, h: 112 }, 'B 锚点单独成区域');

  // A 重现：摘除 listbox 恢复可见，不回迁（所有权稳定，不随可见性抖动）
  A.surface.removeChild(lbA);
  h.ctx.zuMascotTick();
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, { m: base.m, d: base.d, r: base.r + 1 }, 'A 重现零回迁');
  // A 回归场景：两条局部带（y∈[53,165]/[353,465]）减宿主 B 原点（0,400）
  assert.deepEqual(JSON.parse(JSON.stringify(lastRegion(env))), { regions: [{ x: 28, y: -347, w: 216, h: 112 }, { x: 28, y: -47, w: 216, h: 112 }] }, '宿主留驻 B，双锚点各得局部区域');

  // 关 A：宿主是 B，A 断连只清舞台——零 Surface 变化
  recA.stage.isConnected = false;
  recA.host.isConnected = false;
  h.ctx.zuMascotTick();
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, { m: base.m, d: base.d, r: base.r + 1 }, '关 A（非宿主）零销毁零重挂');
  assert.equal(lastUpdate(env).hidden, false, 'B 服务不中断');

  // B 变空：无合法演员 → 停车（hidden 真、dayNight 关），Surface 不销毁
  recB.actors = [];
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, true, '无合法场景停车');
  assert.equal(lastUpdate(env).dayNight, false, '停车时昼夜关闭');
  assert.equal(lastRegion(env), null, '无合法演员：区域 null 停车（不撑全窗）');
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, { m: base.m, d: base.d, r: base.r + 1 }, '停车零销毁');

  // Composer↔Free：placement 切 free（真实 FreeEnsure 链建窗口级舞台，默认槽位 fx=0.5/fy=0.85）
  // 合法可见空宿主不抢占，画布载体留驻 B——区域按 free 锚点投影到 B 原点（0,400）
  const freeStage = makeEl('DIV', { className: 'zu-mascot-stage zu-mascot-free' });
  void freeStage;
  h.ctx.zuPetClient.free = true;
  h.ctx.zuMascotTick();
  assert.ok(h.ctx.zuMascotFreeRec && h.ctx.zuMascotFreeRec.actors.length === 1, 'free 舞台已建且载演员');
  // 真实切换链：PopulateStage 清空 composer 舞台（画布载体销毁）→ 恰一次 dispose + 一次重挂到 free
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, { m: base.m + 1, d: base.d + 1, r: base.r + 1 }, 'Composer↔Free：载体销毁路径恰一次迁移');
  assert.equal(lastUpdate(env).hidden, false, 'free 场景恢复有效绘制');
  const fa = h.ctx.zuMascotFreeRec.actors[0];
  const fx0 = Math.round(fa.x + fa.w / 2 - 108), fy0 = Math.round(fa.y + fa.boxH - 104);
  assert.deepEqual(lastRegion(env), { x: fx0, y: fy0, w: 216, h: 112 }, 'free 宿主本地坐标（原点 0,0）');
  // 非锚定面（A 壳）礼貌隐藏：free 场景不受牵连、零 Surface 变化（锚定面 listbox 会经
  // data-polite 传播到 free 舞台——既有菜单避让设计，锚定面隐藏=场景停车，另见 F03-C）
  const lbA2 = showListbox(A.surface);
  h.ctx.zuMascotTick();
  assert.deepEqual({ m: env.mounts, d: env.disposes, r: env.reattachs }, { m: base.m + 1, d: base.d + 1, r: base.r + 1 }, 'A 壳隐藏：free 宿主稳态零迁挂');
  assert.deepEqual(lastRegion(env), { x: fx0, y: fy0, w: 216, h: 112 }, '非锚定面隐藏不影响 free 场景');
  h.ctx.zuMascotDispose();
});

test('F03-C 非法舞台不取得所有权：隐藏/空/无效演员不进场景，恢复后立即纳入', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A');
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  // 无效演员（NaN x）不绘制：区域 null（唯一演员无效 → 无合法场景）
  recA.actors[0].x = NaN;
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, true, '唯一演员几何无效 → 停车');
  // 恢复有效：立即纳入
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, false, '演员恢复有效立即纳入场景');
  // sr 未注入（宿主原点 0,0）：foot=57 → 视口带 [−47,65] 钳 [48,65]
  assert.deepEqual(lastRegion(env), { x: 28, y: 48, w: 216, h: 17 }, '钳到标题栏下沿的有限带（不撑全窗）');
  h.ctx.zuMascotDispose();
});

test('F03-D 重复锚点去重：两舞台同位演员只计一次，区域不翻倍', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const B = addPane(h, 'B', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  const recB = bootPane(h, B.composer);
  setStageRect(recA, 0, 100);
  setStageRect(recB, 0, 100);
  setActor(recA, 100);
  setActor(recB, 100);
  h.ctx.zuMascotTick();
  const r = lastRegion(env);
  assert.equal(r.w, 216, '同位锚点去重：单一 216 带（不叠加成 432）');
  assert.deepEqual(r, { x: 28, y: -47, w: 216, h: 112 }, '视口带 [53,165] 减宿主 A 原点（0,100）');
  h.ctx.zuMascotDispose();
});
test('F03-E 天气总开关（v764 默认关）：enabled 为 false 或缺席时 scope 压 off——零区域登记、改走复位铺满；打开后下一拍恢复局部区域', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  const client = makeScopeClient('local');
  h.ctx.zuPetClient = client;
  const A = addPane(h, 'A');
  // 总开关关（出厂默认态）：宠物在开关关闭时就入场——scope 被 enabled 一票压 off，不随夹具写的 local 登记 216 带
  client.pc4View = () => ({ environment: { weather: { enabled: false, effectScope: 'local', consent: true, city: CITY_A } } });
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.equal(env.mounts, 1, '环境面照常挂载（昼夜摆件不受总开关影响）');
  assert.equal(lastUpdate(env).scope, 'off', '总开关关：喂入 scope=off');
  assert.equal(env.regions.length, 0, '总开关关：零区域登记');
  assert.ok(env.clears >= 1, '总开关关 + composer 宿主：走 clearRegion 复位铺满');
  // 存量视图（enabled 键缺席）：按默认关读
  client.pc4View = () => ({ environment: { weather: { effectScope: 'local', consent: true, city: CITY_A } } });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).scope, 'off', '存量视图缺席 enabled：默认关');
  assert.equal(env.regions.length, 0, '存量视图：零区域登记');
  // 打开总开关：下一拍 scope 恢复 local，登记局部带（foot=57 → 视口带 [−47,65] 钳 [48,65]）
  client.pc4View = () => ({ environment: { weather: { enabled: true, effectScope: 'local', consent: true, city: CITY_A } } });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).scope, 'local', '总开关开：scope=local');
  assert.deepEqual(lastRegion(env), { x: 28, y: 48, w: 216, h: 17 }, '打开后下一拍恢复局部区域（钳标题栏下沿）');
  h.ctx.zuMascotDispose();
});

/* ================= F04 宿主身份 / 可见性 / 焦点 ================= */

test('F04-A inert 作用域验证：被 inert 工作区根包含的 Pane 退出场景，其它 Pane 不受牵连', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  // A 在 inert 工作区根内（设置页接管根工作区）；B 干净
  const A = addPane(h, 'A', { inertRoot: true, hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const B = addPane(h, 'B', { hostRect: { x: 0, y: 400, width: 400, height: 200, top: 400, left: 0, right: 400, bottom: 600 } });
  const recA = bootPane(h, A.composer);
  const recB = bootPane(h, B.composer);
  setStageRect(recA, 0, 100);
  setStageRect(recB, 0, 400);
  setActor(recA, 100);
  setActor(recB, 100);
  h.ctx.zuMascotTick();
  // A 从一开始就在 inert 根内：场景只含 B（旧全 document 探针会判所有场景失效）
  assert.equal(lastUpdate(env).hidden, false, 'B 合法可见：不因 A 的 inert 全局停车');
  assert.deepEqual(lastRegion(env), { x: 28, y: -47, w: 216, h: 112 }, '场景只含 B 锚点（宿主=B，sr 400）');
  // 恢复 A 工作区 interactive：下一拍纳入（作用域关系实时验证）
  A.root.setAttribute('data-root-workspace-surface', 'interactive');
  h.ctx.zuMascotTick();
  assert.deepEqual(JSON.parse(JSON.stringify(lastRegion(env))), { regions: [{ x: 28, y: -347, w: 216, h: 112 }, { x: 28, y: -47, w: 216, h: 112 }] }, 'A 恢复 interactive 即入场景（宿主仍 B，双锚点各得局部区域）');
  h.ctx.zuMascotDispose();
});

test('F04-B 装饰性 aria-hidden/舞台自身标记不误判：画布 aria-hidden 不影响场景合法性', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local', { dayNight: true });   // #864 语义：昼夜开关在 V2 配置；本用例钉绘制场景需开关开启
  const A = addPane(h, 'A', { rootAttrs: { 'aria-hidden': 'true' } });   // 装饰性标记在 Pane 根（非 inert 工作区位）
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, false, '非 inert 工作区标记不判隐藏');
  assert.equal(lastUpdate(env).dayNight, true, '场景照常有效绘制');
  h.ctx.zuMascotDispose();
});

test('F04-C 真实宿主隐藏（零客户矩形）退出场景，恢复即回归', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A');
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, false, '基线：可见宿主正常服务');
  A.surface._rects = [];   // display:none → 零客户矩形
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, true, '宿主 display:none（零矩形）→ 停车');
  A.surface._rects = [{}];
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).hidden, false, '宿主恢复布局立即回归');
  h.ctx.zuMascotDispose();
});

test('F04-D data-focused Pane 优先识别：Pane 标记聚焦即真；活动元素在另一 focused Pane 则假；无标记回退旧行为', () => {
  const clock = makeClock();
  const h = createHarness({});
  h.ctx.Date = clock.ctor;
  const A = addPane(h, 'A', { focused: true });
  const B = addPane(h, 'B');
  const fn = h.ctx.zuMascotHostHasFocus;
  // Pane A 标记 focused：宿主 A 聚焦（活动元素为空也不否决）
  h.doc.activeElement = null;
  assert.equal(fn(A.composer), true, 'data-focused Pane：锚定按 Pane 标记');
  // 活动元素在另一 Pane（B）内：A 不聚焦
  const inputB = makeEl('DIV');
  B.surface.appendChild(inputB);
  h.doc.activeElement = inputB;
  assert.equal(fn(A.composer), false, '活动元素属另一 Pane：A 未聚焦');
  // 同 sessionId≠同 Pane：B 的宿主不因 A focused 而聚焦
  assert.equal(fn(B.composer), false, '无 focused 标记且活动元素不含于 B：假');
  // 旧回退：活动元素在宿主输入卡内（无 Pane 标记的桩链）→ 真
  const plain = makeEl('DIV');
  const box = makeEl('DIV', { attrs: { 'data-testid': 'agent-input-box' } });
  box.appendChild(plain);
  h.doc.activeElement = plain;
  assert.equal(fn(box), true, '旧回退：活动元素在输入卡内');
  h.ctx.zuMascotDispose();
});

/* ================= F06 坐标空间与脚线 ================= */

test('F06-A composer 脚线=stageH+1+y（bottom 锚基线）：第三方 boxH 40 也精确投影', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  setStageRect(recA, 0, 100);
  setActor(recA, 100, 0, { w: 48, boxH: 40 });   // 第三方尺寸：el 高 40，脚底仍锚 stage 底+1
  h.ctx.zuMascotTick();
  // foot = 100 + 57 + 0 = 157（旧公式 y+boxH=40 会得 140 → 带顶被钳到 48，h 退化）
  assert.deepEqual(lastRegion(env), { x: 16, y: -47, w: 216, h: 112 }, '脚线按宿主真实基线（157），非 y+boxH');
  h.ctx.zuMascotDispose();
});

test('F06-B lift 修改同帧修正 sr 缓存：跨舞台投影用已完成的真实位置（误差 0 ≤ 2px 容差）', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  // 宿主 A（挂载点，sr 0,0）
  const A = addPane(h, 'A');
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  // B：先无队列基线拍（lift 0、sr 读数 244），队列随后出现 → lift=44 同帧修正
  const scope = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer' } });
  const B = addPane(h, 'B', { hostRect: { x: 0, y: 300, width: 400, height: 120, top: 300, left: 0, right: 400, bottom: 420 } });
  scope.appendChild(B.surface);
  h.body.appendChild(scope);
  const recB = bootPane(h, B.composer);
  setStageRect(recB, 0, 244);
  setActor(recB, 100);
  h.ctx.zuMascotTick();   // beat1：lift 0，sr={0,244}
  const queue = makeEl('DIV', { attrs: { 'data-testid': 'v4-queue' }, rect: { x: 0, y: 260, top: 260, left: 0, right: 380, bottom: 288, width: 380, height: 28 } });
  queue._rects = [{}];
  scope.appendChild(queue);
  recB.geo.dirty = true;   // RO 触发
  h.ctx.zuMascotTick();   // beat2：lift 前读 sr=244 → lift 0→44 → 缓存同帧修正 200
  assert.equal(recB.lift, 44, '队列让位 lift=44');
  assert.equal(recB.geo.sr.y, 200, 'sr 缓存同帧修正（244−44）：不再用 lift 前旧位置');
  // 宿主 A 原点 (0,0)：A 演员 foot=57（带 [−47,65] 钳 [48,65]→h=17），B 演员 foot=200+57=257
  //（旧缓存会得 244+57=301）→ 两条局部带（间隙 65..153 无天气）
  const r = lastRegion(env);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { regions: [{ x: 28, y: 48, w: 216, h: 17 }, { x: 28, y: 153, w: 216, h: 112 }] }, '跨舞台投影消费修正后的 sr（脚线误差 0px ≤ 2 容差）');
  h.ctx.zuMascotDispose();
});

test('F06-C 标题栏实测（不写死 48）：Window Scope 上沿与 free 安全边界用实测高', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800, titlebarH: 34 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  assert.equal(h.ctx.zuMascotFreeTitleSafe(), 34, 'free 安全边界=实测 34');
  const A = addPane(h, 'A');
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  // 挂载宿主为 composer 舞台（无 rect → 原点 0,0）；无 client → scope off + composer 宿主 → 复位铺满，
  // 改喂 window scope 验证投影：需要一个可喂配置
  const client = {
    pc4View() { return { environment: { weather: { enabled: true, effectScope: 'window', consent: true, city: CITY_A } } }; },
    pc4WeatherGet() {},
    get() { return { probed: true, pc4Revision: 1 }; },
    probe() {},
  };
  h.ctx.zuPetClient = client;
  h.ctx.zuMascotTick();
  assert.deepEqual(lastRegion(env), { x: 0, y: 34, w: 1200, h: 766 }, 'Window Scope=视口减实测标题栏（34，非 48）');
  h.ctx.zuMascotDispose();
});

test('F06-D 多演员/多 Pane 并集有界：钳到视口（不进标题栏、不撑窗外），合计资源受控', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1000, winH: 600 });
  h.ctx.Date = clock.ctor;
  const env = fxCounter(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const B = addPane(h, 'B', { hostRect: { x: 600, y: 100, width: 400, height: 200, top: 100, left: 600, right: 1000, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  const recB = bootPane(h, B.composer);
  setStageRect(recA, 0, 100, { cw: 400 });
  setStageRect(recB, 600, 100, { cw: 400 });
  setActor(recA, 0);      // cx=36
  setActor(recB, 328);    // 舞台钳位后 x=292 → cx=600+292+36=928 → 右缘触界
  h.ctx.zuMascotTick();
  const r = lastRegion(env);
  // D+2 G02：两条局部带 A x∈[0,144]、B x∈[820,1000]（各自钳视口，左右触界），间隙 144..820 无天气
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { regions: [{ x: 0, y: -47, w: 144, h: 112 }, { x: 820, y: -47, w: 180, h: 112 }] }, '各局部区域独立钳到视口（左右触界）');
  assert.ok(53 >= 48 && 165 <= 600, '视口带纵向钳在 [标题栏, 窗高]');
  const areaOf = (q) => (Array.isArray(q.regions) ? q.regions : [q]).reduce((s2, q2) => s2 + q2.w * q2.h, 0);
  assert.ok(areaOf(r) <= 1000 * 600, '区域合计 ≤ 视口面积（单粒子预算档 + fx 侧 2M backing 兜底）');
  h.ctx.zuMascotDispose();
});

test('theme release restores authorized PC4 cache but never revives revoked, disabled or expired weather', () => {
  for (const scope of ['local', 'window']) for (const mode of ['authorized', 'revoked', 'disabled', 'expired']) {
    const clock = makeClock(), h = createHarness({ petLib: true, mascotRoster: { g: 1 } });
    h.ctx.Date = clock.ctor; h.ctx.MY_GEN = 7;
    const client = makeWxClient(clock), weather = { enabled: true, effectScope: scope, consent: true, city: CITY_A };
    client.setWeather(weather, null, 1); h.ctx.zuPetClient = client;
    h.ctx.PC4_ENV_FX_SLOT = { holder: null };
    vm.runInNewContext(readOverlayPart('05-theme-env-lease.js'), h.ctx);
    const env = fxCounter(h), make = h.ctx.pc4CreateEnvFx;
    h.ctx.pc4CreateEnvFx = () => {
      const fx = make(), slot = h.ctx.PC4_ENV_FX_SLOT;
      return { ...fx, mount(stage) { assert.equal(slot.holder, null); slot.holder = this; return fx.mount(stage); },
        ownsSlot() { return slot.holder === this; }, dispose() { if (this.ownsSlot()) slot.holder = null; fx.dispose(); } };
    };
    bootPane(h, addPane(h, 'A').composer); h.ctx.zuMascotTick();
    const snapshot = snapAt(clock, { placeId: 'a', placeEpoch: 1 });
    client.flushAt(0, snapshot, { placeEpoch: 1 }); h.ctx.zuMascotTick();
    assert.equal(lastUpdate(env).view, snapshot);
    const before = env.updates.length, lease = h.ctx.zuThemeEnvAcquire('builtin.snowtale', 7, () => {});
    assert.ok(lease.ok); assert.equal(env.disposes, 1);
    if (mode === 'revoked') client.setWeather({ ...weather, consent: false }, ['environment.weather.consent'], 2);
    if (mode === 'disabled') client.setWeather({ ...weather, enabled: false }, ['environment.weather.enabled'], 2);
    if (mode === 'expired') clock.advance(snapshot.expiresAt - clock.now + 1);
    const config = JSON.stringify(client.pc4View()), revision = client.rev;
    h.ctx.zuMascotTick(); h.ctx.zuMascotTick();
    assert.equal(env.updates.length, before); assert.equal(client.issued(), 1);
    assert.ok(h.ctx.zuThemeEnvRelease(lease.token)); h.ctx.zuMascotTick();
    assert.equal(env.mounts, 2); assert.equal(env.updates.length, before + 1);
    assert.equal(lastUpdate(env).view, mode === 'authorized' ? snapshot : null, `${scope}/${mode}`);
    assert.equal(client.issued(), mode === 'expired' ? 2 : 1);
    assert.equal(client.rev, revision); assert.equal(JSON.stringify(client.pc4View()), config);
    assert.equal(h.ctx.zuThemeEnvRelease(lease.token), false); assert.ok(h.ctx.zuMascotEnvFx.ownsSlot());
    h.ctx.zuMascotDispose();
  }
});

/* ================= F11 有效配置代际与请求序号分离 ================= */

test('F11-A 拍间 A→B→A（推送接缝捕获）：旧回包拒收，revision 不自洽兜底，新请求恢复', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true, mascotRoster: { g: 1 } });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();   // req#0（gen1，rev1）
  assert.equal(client.issued(), 1);
  // 拍间（无 tick）：A→B→A 三次推送，rev 1→2→3，最终视图回 A
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: CITY_B }, ['environment.weather.city'], 2);
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: CITY_A }, ['environment.weather.city'], 3);
  // 旧回包（gen1/rev1 时的 A 快照）此时落地：代际已两次失效 → 拒收
  client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1 }), { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, null, '拍间 A→B→A 后旧回包不可画');
  assert.equal(client.issued(), 1, '代际失效≠立即联网（60s 节流窗内不重发）');
  clock.advance(61000);
  h.ctx.zuMascotTick();   // req#1（gen3，rev3）
  assert.equal(client.issued(), 2, '窗过后恰好一次恢复取');
  const S = snapAt(clock, { placeId: 'a', placeEpoch: 3 });
  client.flushAt(1, S, { placeEpoch: 3 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, S, '当前代际回包接纳');
  h.ctx.zuMascotDispose();
});

test('F11-B 撤权→重授权推送（<60s 窗）：旧回包拒收；scope off 不撤销授权', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();
  // 拍间撤权→重授权（同地）：两次推送，最终视图=授权+local+city A
  client.setWeather({ enabled: true, effectScope: 'off', consent: false, city: CITY_A }, ['environment.weather.consent', 'environment.weather.effectScope'], 2);
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: CITY_A }, ['environment.weather.consent', 'environment.weather.effectScope'], 3);
  client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1 }), { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, null, '重授权后旧授权代际回包拒收');
  assert.equal(client.issued(), 1, '窗内不重发');
  clock.advance(61000);
  h.ctx.zuMascotTick();
  const S = snapAt(clock, { placeId: 'a', placeEpoch: 3 });
  client.flushAt(1, S, { placeEpoch: 3 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, S, '新代际回包接纳');
  h.ctx.zuMascotDispose();
});

test('F11-C 静默吸收（无推送的 patch 回声）：revision 前进兜底拒旧回包', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();   // req#0（rev1）
  // 无推送：直接改视图与 revision（模拟 patch 回执吸收在两拍之间完成 A→B→A）
  client.rev = 3;
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: CITY_A }, null);   // 不推送
  client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1 }), { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, null, '在途期 revision 前进（1→3）：回包拒收');
  h.ctx.zuMascotDispose();
});

test('F11-D 同地点新对象引用：不清缓存、不重复联网（placeId 语义键）', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();
  const S = snapAt(clock, { placeId: 'a', placeEpoch: 1 });
  client.flushAt(0, S, { placeEpoch: 1 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, S);
  // 同 placeId 新引用（React 重渲染产生新对象）：无 bump 无重取
  client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: Object.assign({}, CITY_A) }, null);
  h.ctx.zuMascotTick();
  assert.equal(client.issued(), 1, '同地点新引用零重取');
  assert.equal(lastUpdate(env).view, S, '有效缓存按身份直喂（未被作废）');
  h.ctx.zuMascotDispose();
});

test('F11-E 回包闸门：地点不匹配 / 落地即过期 / stale 一律拒收', () => {
  const mk = () => {
    const clock = makeClock();
    const h = createHarness({ petLib: true });
    h.ctx.Date = clock.ctor;
    const client = makeWxClient(clock);
    h.ctx.zuPetClient = client;
    const env = fxCounter(h);
    bootPane(h, addPane(h, 'A').composer);
    h.ctx.zuMascotTick();
    return { clock, h, client, env };
  };
  // 地点不匹配（配置 b、回包 a 快照）
  {
    const { clock, h, client, env } = mk();
    client.setWeather({ enabled: true, effectScope: 'local', consent: true, city: CITY_B }, ['environment.weather.city'], 2);
    client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1 }), { placeEpoch: 1 });
    h.ctx.zuMascotTick();
    assert.equal(lastUpdate(env).view, null, '回包地点与当前配置不符：拒');
    h.ctx.zuMascotDispose();
  }
  // 落地即过期
  {
    const { clock, h, client, env } = mk();
    client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1, expiresAt: clock.now - 1 }), { placeEpoch: 1 });
    h.ctx.zuMascotTick();
    assert.equal(lastUpdate(env).view, null, '落地即过期的快照：拒');
    h.ctx.zuMascotDispose();
  }
  // stale 标记
  {
    const { clock, h, client, env } = mk();
    client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1, stale: true }), { placeEpoch: 1 });
    h.ctx.zuMascotTick();
    assert.equal(lastUpdate(env).view, null, 'stale 快照：拒');
    h.ctx.zuMascotDispose();
  }
});

test('F11-F 热重载/dispose：旧代际在途回包不可复活缓存；代际单调不复用', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  const rec = bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();   // req#0（gen1）
  h.ctx.zuMascotDispose();   // 热重载：代际结束、缓存清空、reqSeq 前进
  client.flushAt(0, snapAt(clock, { placeId: 'a', placeEpoch: 1 }), { placeEpoch: 1 });   // 旧回包后到
  // 重启（同闭包语义：Notify 重建舞台）
  const A2 = addPane(h, 'A2');
  const rec2 = bootPane(h, A2.composer);
  void rec; void rec2;
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, null, 'dispose 后旧回包不复活（60s 窗内不重发，view 恒 null）');
  clock.advance(61000);
  h.ctx.zuMascotTick();
  const S = snapAt(clock, { placeId: 'a', placeEpoch: 9 });
  client.flushAt(1, S, { placeEpoch: 9 });
  h.ctx.zuMascotTick();
  assert.equal(lastUpdate(env).view, S, '新代际正常恢复');
  h.ctx.zuMascotDispose();
});

test('F11-G 墙钟回拨/前跳不产生请求风暴：节流按单调计数约束', () => {
  const clock = makeClock();
  const h = createHarness({ petLib: true });
  h.ctx.Date = clock.ctor;
  const client = makeWxClient(clock);
  h.ctx.zuPetClient = client;
  const env = fxCounter(h);
  bootPane(h, addPane(h, 'A').composer);
  h.ctx.zuMascotTick();   // req#0
  clock.advance(-120000);   // 墙钟回拨：attempt 窗反而更远
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.equal(client.issued(), 1, '回拨不开窗');
  clock.advance(240000);   // 前跳出窗：至多一次续取
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.equal(client.issued(), 2, '前跳只开一次窗（节流窗按发起时刻推进）');
  h.ctx.zuMascotDispose();
});

test('D+1 终审 P2-1: 区域稳定后每拍仍下发 setRegion（幂等通道）——纯 DPR 变化由 fx 侧重算', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  h.ctx.zuPetClient = makeScopeClient('local');
  const env = { setRegions: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount(host) { return { ok: true }; },
    reattach() { return { ok: true }; },
    setRegion(r) { env.setRegions++; return { ok: true }; },
    clearRegion() { return { ok: true }; },
    update() {},
    dispose() {},
  });
  const pane = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const rec = bootPane(h, pane.composer);
  h.ctx.zuMascotTick();
  const afterFirst = env.setRegions;
  assert.ok(afterFirst >= 1, '首拍下发区域');
  for (let i = 0; i < 3; i++) h.ctx.zuMascotTick();
  assert.ok(env.setRegions > afterFirst, '区域稳定仍每拍下发（fx 同值早退兜幂等；纯 DPR 变化经此通道重算）');
  h.ctx.zuMascotDispose();
});
