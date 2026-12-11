'use strict';
// D+2 W-B（统一场景收集器多区域下发）：zuMascotEnvSceneSync local 作用域多演员区域几何。
// 合同：废除 min/max 聚合包围盒（G02）——每演员独立局部矩形（cx±108、feet−104..+8，与单演员
// 同规格），逐矩形钳视口，相交矩形迭代合并至稳定，按 (x,y) 排序；恰 1 块发单矩形 {x,y,w,h}
// （单演员逐字节现状），≥2 块发 {regions:[…]}（host 本地坐标=减 hostO，负坐标合法现状）；
// 0 演员 → null；window 作用域 → 全视口现状逐字节不动；P2-1 每拍无条件下发通道不变。
// 驱动走真实链：zuMascotBoot→Notify→zuMascotTick（总拍末统一场景 reconcile），
// pc4CreateEnvFx 打桩捕获 setRegion 载荷（fx 侧多区域实现属 W-A，此处只断言收集器产出）。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pixel-mascot.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');

/* ---------- DOM 桩（同 tests/overlay-pet-env-dplus1-owner.test.cjs 惯例） ---------- */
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
    compareDocumentPosition() { return 0; },   // 桩不区分文档序：宿主选择退化为注册序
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
  const ctx = {
    MY_GEN: 'gen-dplus2-owner',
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

const CITY_A = { placeId: 'a', city: '北京', admin1: '', countryCode: 'CN' };

function addPane(h, name, opts = {}) {
  const root = makeEl('DIV');
  const pane = makeEl('DIV', { attrs: { 'data-pane-id': name } });
  const surface = makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: opts.clientWidth || 400 });
  const composer = makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  if (opts.hostRect) surface._rect = rectOf(opts.hostRect);
  surface.appendChild(composer);
  pane.appendChild(surface);
  root.appendChild(pane);
  h.body.appendChild(root);
  return { root, pane, surface, composer };
}

// 只定 scope、不回快照（区域几何路径驱动）
// v764 天气总开关默认关：夹具显式 enabled=true——本套件钉的是总开关打开后的多区域几何
function makeScopeClient(scope) {
  return {
    pc4View() { return { environment: { weather: { enabled: true, effectScope: scope, consent: true, city: CITY_A } } }; },
    pc4WeatherGet() {},
    get() { return { probed: true, pc4Revision: 1 }; },
    probe() {},
  };
}

function bootPane(h, composer, phase) {
  const before = new Set(h.ctx.zuMascotStages.keys());
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(composer, phase === undefined ? 'idle' : phase);
  for (const [k, rec] of h.ctx.zuMascotStages) {
    if (!before.has(k)) return rec;
  }
  return h.ctx.zuMascotStages.get(h.ctx.zuMascotHostOf(composer));
}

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

// fx 桩：跨 realm 对象先展开成测试 realm 普通对象（deepStrictEqual 按原型比较）
function captureFx(h) {
  const env = { mounts: 0, regions: [], updates: [], clears: 0 };
  h.ctx.pc4CreateEnvFx = () => ({
    mount() { env.mounts++; return { ok: true }; },
    reattach() { return { ok: true }; },
    setRegion(r) {
      if (!r) { env.regions.push(null); return { ok: true }; }
      if (r.regions) {
        // regions 数组产自沙箱 realm（map 沿用原数组构造器）：显式展开成测试 realm 数组再比
        const out = [];
        for (const q of r.regions) out.push({ x: q.x, y: q.y, w: q.w, h: q.h });
        env.regions.push({ regions: out });
      } else {
        env.regions.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
      return { ok: true };
    },
    clearRegion() { env.clears++; return { ok: true }; },
    update(s) { env.updates.push(Object.assign({}, s)); },
    dispose() {},
  });
  return env;
}

const lastRegion = (env) => env.regions[env.regions.length - 1];

// (x,y) 是否被区域集覆盖（多区域扁平化后判定；单矩形视作单元素）
function rectsOf(r) {
  if (!r) return [];
  return r.regions ? r.regions.slice() : [r];
}
function covers(r, x, y) {
  return rectsOf(r).some((q) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
}

/* ---------- AC-D2-07：多演员局部矩形（非包围盒） ---------- */

test('AC-D2-07a 双远距演员 → setRegion 收到两个局部矩形（216×112 各自独立，间隙无天气，非包围盒）', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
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
  h.ctx.zuMascotTick();
  // 锚点：cx=136、foot 157/457 → 局部带 y[53,165] 与 y[353,465]（x 同 [28,244]），间隙 188px
  const r = lastRegion(env);
  assert.ok(r && r.regions, '多区域协议：payload 带 regions 数组（非聚合单矩形）');
  assert.equal(r.regions.length, 2, '两个远距演员 → 恰两个区域');
  assert.deepEqual(r.regions, [
    { x: 28, y: -47, w: 216, h: 112 },
    { x: 28, y: 253, w: 216, h: 112 },
  ], '各区域 216×112 同单演员规格，host 本地坐标（减宿主 A 原点 0,100，负 y 合法），(x,y) 排序');
  assert.equal(r.x, undefined, '多区域 payload 不携带扁平单矩形键');
  assert.ok(covers(r, 136, 0) && covers(r, 136, 300), '锚点邻域各自被本区域覆盖（助手正向校验）');
  assert.ok(!covers(r, 136, 120) && !covers(r, 136, 250), '两区域间隙（host 本地 y 65..253，视口 165..353）不被任何区域覆盖：间隙无天气');
  h.ctx.zuMascotDispose();
});

test('AC-D2-07b 多区域钳视口：左右触界各自钳（负 host 坐标合法），仍按 (x,y) 排序', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1000, winH: 600 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const B = addPane(h, 'B', { hostRect: { x: 600, y: 100, width: 400, height: 200, top: 100, left: 600, right: 1000, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  const recB = bootPane(h, B.composer);
  setStageRect(recA, 0, 100, { cw: 400 });
  setStageRect(recB, 600, 100, { cw: 400 });
  setActor(recA, 0);      // cx=36 → 带 x[-72,144] 钳 [0,144]
  setActor(recB, 328);    // 舞台钳位后 x=292 → cx=928 → 带 x[820,1036] 钳 [820,1000]
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  const r = lastRegion(env);
  assert.ok(r && r.regions, '多区域协议 payload');
  assert.deepEqual(r.regions, [
    { x: 0, y: -47, w: 144, h: 112 },
    { x: 820, y: -47, w: 180, h: 112 },
  ], '每矩形独立钳视口（左触界 x=0、右触界 x=1000），不撑窗外；y=-47 负 host 坐标合法');
  assert.ok(!covers(r, 500, 109), '中缝（x 144..820）无天气');
  h.ctx.zuMascotDispose();
});

test('AC-D2-07c 相交迭代合并：链式相交（A∩B、B∩C、A∩C 不相交）稳定为一块单矩形', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const mk = (name, sy) => {
    const p = addPane(h, name, { hostRect: { x: 0, y: sy, width: 400, height: 200, top: sy, left: 0, right: 400, bottom: sy + 200 } });
    const rec = bootPane(h, p.composer);
    setStageRect(rec, 0, sy);
    setActor(rec, 100);
    return rec;
  };
  mk('A', 100);   // 带 y[53,165]
  mk('B', 167);   // 带 y[120,236]（∩A）
  mk('C', 237);   // 带 y[190,302]（∩B，∩A 不相交）
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  const r = lastRegion(env);
  assert.deepEqual(r, { x: 28, y: -47, w: 216, h: 249 },
    '链式相交经迭代合并至稳定：一块 [53,302]（宿主 A 原点 0,100），避免重叠区双份粒子');
  assert.equal(r.regions, undefined, '收敛后 1 块 → 单矩形协议（不发单元素 regions）');
  h.ctx.zuMascotDispose();
});

/* ---------- 现状逐字节钉（单/零演员与 window 作用域零差异） ---------- */

test('AC-D2-07d 单演员逐字节现状：单矩形 {x,y,w,h}，无 regions 键', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  setStageRect(recA, 0, 100);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.deepEqual(lastRegion(env), { x: 28, y: -47, w: 216, h: 112 },
    '单演员 = 现状单矩形（cx±108、feet−104..+8，钳视口，减宿主原点）');
  assert.equal(lastRegion(env).regions, undefined, '单矩形协议不变');
  h.ctx.zuMascotDispose();
});

test('AC-D2-07e 零演员 → 区域 null 停车（现状）', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
  h.ctx.zuPetClient = makeScopeClient('local');
  const A = addPane(h, 'A', { hostRect: { x: 0, y: 100, width: 400, height: 200, top: 100, left: 0, right: 400, bottom: 300 } });
  const recA = bootPane(h, A.composer);
  setStageRect(recA, 0, 100);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  recA.actors = [];
  h.ctx.zuMascotTick();
  assert.equal(lastRegion(env), null, '无合法演员：区域 null（env 层不撑全窗）');
  assert.equal(env.updates[env.updates.length - 1].hidden, true, '喂入 hidden 真（六维现状）');
  h.ctx.zuMascotDispose();
});

test('AC-D2-07f window 作用域全视口现状：单矩形投影，逐字节不动', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
  h.ctx.zuPetClient = makeScopeClient('window');
  const A = addPane(h, 'A');
  const recA = bootPane(h, A.composer);
  setActor(recA, 100);
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.deepEqual(lastRegion(env), { x: 0, y: 48, w: 1200, h: 752 },
    'window=视口减标题栏投影（1200×752，宿主原点 0,0），不随多区域协议变形');
  assert.equal(lastRegion(env).regions, undefined, 'window 作用域不发 regions');
  h.ctx.zuMascotDispose();
});

/* ---------- P2-1 通道：多区域稳定后每拍无条件下发 ---------- */

test('P2-1 多区域版：区域稳定后每拍仍下发 setRegion（fx 同值早退兜幂等）', () => {
  const clock = makeClock();
  const h = createHarness({ winW: 1200, winH: 800 });
  h.ctx.Date = clock.ctor;
  const env = captureFx(h);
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
  h.ctx.zuMascotTick();
  const shape = JSON.stringify(lastRegion(env));
  const n0 = env.regions.length;
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.ok(env.regions.length >= n0 + 3, '区域稳定仍每拍无条件下发（P2-1 通道不变）');
  assert.ok(env.regions.slice(n0).every((r) => JSON.stringify(r) === shape), '稳定期每拍载荷逐字节同形（幂等由 fx 侧早退兜底）');
  h.ctx.zuMascotDispose();
});
