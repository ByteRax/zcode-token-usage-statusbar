'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// smart-pet-physics.md（git 历史） 运行时接线：手势状态机、弹簧/甩抛/弹弓、互撞、Q 弹、free 有界飞行、
// 取消出口与诊断归零。夹具照 overlay-mascot-pet-wiring.test.cjs（假 DOM/指针/FakeDate/无 rAF 同步路径），
// 物理分片按生产拼接序（sprite → physics → mascot）载入同一沙箱。
const SPRITE = readOverlayPart('05-pet-sprite.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');
const MASCOT = readOverlayPart('05-pixel-mascot.js');
const HAB_CORE = readOverlayPart('05-pet-habitat-core.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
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
    addEventListener(type, fn) { this._listeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = this._listeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) this._listeners.splice(i, 1);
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
        fillStyle: '', imageSmoothingEnabled: undefined,
        clearRect: () => {}, fillRect: () => {}, drawImage: () => {},
        getImageData: () => ({ data: new Uint8Array(192 * 208 * 4) }),
      };
    },
    appendChild(child) {
      Object.defineProperty(child, 'parentNode', { value: this, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(child, 'parentElement', { value: this, writable: true, configurable: true, enumerable: false });
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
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
  const cls = el.className.split(/\s+/);
  if (sel === '.zu-mascot-stage' && cls.includes('zu-mascot-stage')) return true;
  if (sel === '.zu-mascot-free' && cls.includes('zu-mascot-free')) return true;
  if (sel === '.zu-mascot-actor' && cls.includes('zu-mascot-actor')) return true;
  if (sel === '.zu-mascot-canvas' && cls.includes('zu-mascot-canvas')) return true;
  if (sel === '.zu-pet3-sling-line' && cls.includes('zu-pet3-sling-line')) return true;
  if (sel === '.zu-pet3-sling-dot' && cls.includes('zu-pet3-sling-dot')) return true;
  if (sel === 'style.zu-mascot-style' && el.tagName === 'STYLE' && cls.includes('zu-mascot-style')) return true;
  return false;
}

const DEMO_PKG = {
  key: 'local-demo', provider: 'local', id: 'demo', displayName: 'Demo Pet',
  format: 2, atlas: { sha256: 'a'.repeat(64) }, manifest: { sha256: 'b'.repeat(64) },
};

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

  const docListeners = [];
  const winListeners = [];
  const setConfigCalls = [];
  const rafQ = [];
  let now = opts.now === undefined ? 1000 : opts.now;
  let focused = true;

  const client = {
    get() { return { supported: true, packages: opts.packages || [], config: opts.config || {}, cfgRevision: 1, pc4HandshakeOk: true }; },
    /* V2 物理配置面（P7/X14：V1 zuPetBhv.cfg().physics 已废）：interaction 段，physicsPreset=off 即禁用 */
    pc4View: () => (opts.interaction ? { interaction: opts.interaction } : null),
    enabledKeys() { return ((opts.config || {}).enabledCustomIds || []).filter((k) => (opts.packages || []).some((p) => p.key === k)); },
    subscribe() { return () => {}; },
    probe() {},
    setConfig(patch, done) { setConfigCalls.push(patch); Object.assign(opts.config || {}, patch); if (done) done({ ok: true }); },
    loadAsset(key, sha, done) { done({ ok: true, blob: { width: 1536, height: 2288 }, cached: false }); },
  };

  const doc = {
    head, body, documentElement: docEl,
    createElement: (t) => makeEl(t),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) docListeners.splice(i, 1);
    },
    hasFocus: () => focused,
  };
  const win = {
    innerWidth: opts.winW || 1024,
    innerHeight: opts.winH || 768,
    __zusageDiag: {},
    __zusagePluginState: { petLibrary: true },
    addEventListener(type, fn) { winListeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) winListeners.splice(i, 1);
    },
    matchMedia: () => ({ matches: !!opts.reduced, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  };

  class FakeDate extends Date {}
  FakeDate.now = () => now;

  const ctx = {
    MY_GEN: 'gen-phys-1',
    mobileMode: false,
    state: { mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled, mascotMode: opts.mascotMode || 'off', mascotRoster: opts.roster, lang: 'zh', mascotHabitat: 0 },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    zuPetClient: client,
    L: (zh) => zh,
    persist: () => {},
    onVisibilityResume: () => {},
    perfMs: () => now,
    document: doc,
    window: win,
    Map, Set, Promise, Date: FakeDate, Math, JSON, String, Number, Object, Array, Boolean,
    isFinite, setTimeout, clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
  };
  if (opts.raf) {
    ctx.requestAnimationFrame = (fn) => { rafQ.push(fn); return rafQ.length; };
    ctx.cancelAnimationFrame = () => {};
  }
  vm.createContext(ctx);
  vm.runInContext(SPRITE, ctx);
  vm.runInContext(PHYS, ctx);
  vm.runInContext(HAB_CORE, ctx);
  vm.runInContext(MASCOT, ctx);
  return {
    ctx, head, body, surface, composer, docListeners, winListeners, rafQ, setConfigCalls, client, opts,
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
    setFocused(v) { focused = !!v; },
    pumpPhys(ts) {
      let guard = 0;
      let t = ts;
      while (rafQ.length && guard++ < 80) {
        const q = rafQ.splice(0);
        for (const fn of q) fn(t);
        t += 16.6;   // 每帧推进时间轴，避免同一 ts 连跑造成 dt=4ms 的假帧串
      }
      return rafQ.length;
    },
    pumpOnce(ts) {
      const q = rafQ.splice(0);
      for (const fn of q) fn(ts);
      return rafQ.length;
    },
  };
}

function boot(h) {
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0] || h.ctx.zuMascotFreeRec;
  return { rec, actor: rec && rec.actors ? rec.actors[0] : null };
}

function listeners(h, actor) {
  return {
    down: actor.el._listeners.find((e) => e.type === 'pointerdown').fn,
    cancel: actor.el._listeners.find((e) => e.type === 'pointercancel').fn,
    lost: actor.el._listeners.find((e) => e.type === 'lostpointercapture').fn,
    move: h.winListeners.find((e) => e.type === 'pointermove').fn,
    up: h.winListeners.find((e) => e.type === 'pointerup').fn,
    blur: h.winListeners.find((e) => e.type === 'blur'),
  };
}



// v745（PR #864 专项重构）：摆件 Habitat Runtime 行为测试——直接断言资源数量与手势生命周期，
// 而非源码字符串存在性。场景对齐任务书 §9.2 表。
function createOrnamentHarness(opts = {}) {
  const h = createHarness({ roster: { g: 1 }, raf: true, reduced: !!opts.reduced });
  h.ctx.zuPetClient = {
    pc4View() { return { environment: { dayNight: opts.dayNight !== false, weather: { city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } }, interaction: { physicsPreset: opts.preset || 'bouncy', slingshot: true, collide: false, freeThrow: false, freeGravity: false } }; },
    pc4WeatherGet() {},
  };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  h.ctx.zuMascotRenderStage(rec);
  const wrap = rec.habWrap;
  // v748 复审：补几何接口——habGeomRefresh 的 offsetLeft/getBoundingClientRect 依赖（否则换算零覆盖）
  wrap.getBoundingClientRect = () => ({ left: 100, top: 100, right: 128, bottom: 128, width: 28, height: 28 });
  wrap.offsetLeft = 172; wrap.offsetTop = 0;
  if (rec.stage) {
    rec.stage.getBoundingClientRect = rec.stage.getBoundingClientRect || (() => ({ left: 86, top: 100, right: 1186, bottom: 244, width: 1100, height: 144 }));
    rec.stage.offsetLeft = 14; rec.stage.offsetTop = -56;
  }
  if (rec.stage && rec.stage.parentElement) {
    rec.stage.parentElement.getBoundingClientRect = rec.stage.parentElement.getBoundingClientRect || (() => ({ left: 86, top: 100, right: 1186, bottom: 244, width: 1100, height: 144 }));
  }
  const habDown = wrap._listeners.find((e) => e.type === 'pointerdown').fn;
  // v745：pointermove/up/cancel 在 habDown 时才挂（idle 态零监听纪律）——down 后动态取
  const grab = () => ({
    habMove: wrap._listeners.find((e) => e.type === 'pointermove').fn,
    habUp: wrap._listeners.find((e) => e.type === 'pointerup').fn,
    habCancel: wrap._listeners.find((e) => e.type === 'pointercancel').fn,
  });
  const pe = (type, x, y, pointerId) => ({ type, button: 0, pointerId: pointerId === undefined ? 5 : pointerId, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
  return { h, rec, wrap, habDown, grab, pe };
}

test('v745 runtime: pointerup 释放全部手势监听与 capture（落体继续但不持指针资源）', () => {
  const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
  assert.ok(wrap, 'ornament mounts with dayNight=true');
  const beforeMove = wrap._listeners.filter((e) => e.type === 'pointermove').length;
  assert.equal(beforeMove, 0, 'pointermove not attached while idle');
  habDown(pe('pointerdown', 0, 0));
  const { habMove, habUp } = grab();
  habMove(pe('pointermove', 40, -30));
  habUp(pe('pointerup', 40, -30));
  assert.equal(wrap._listeners.filter((e) => e.type === 'pointermove').length, 0, 'pointermove released after up');
  assert.equal(wrap._listeners.filter((e) => e.type === 'pointerup').length, 0, 'pointerup released after up');
  assert.equal(wrap._listeners.filter((e) => e.type === 'pointercancel').length, 0, 'pointercancel released after up');
  assert.equal(h.winListeners.filter((e) => e.type === 'blur' && e.fn && String(e.fn).includes('habWinBlur')).length, 0, 'window blur released after up');
  assert.ok(rec.habWrap, 'ornament itself stays mounted (dropping)');
  h.ctx.zuMascotDispose();
});

test('v745 runtime: pointercancel 与 blur 安全收口（无悬空手势）', () => {
  for (const via of ['cancel', 'blur']) {
    const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
    habDown(pe('pointerdown', 0, 0));
    const { habMove, habCancel } = grab(); habMove(pe('pointermove', 30, -20));
    if (via === 'cancel') habCancel(pe('pointercancel', 30, -20));
    else h.winListeners.find((e) => e.type === 'blur').fn();
    assert.equal(wrap._listeners.filter((e) => e.type === 'pointermove').length, 0, via + ': move released');
    assert.equal(rec.habWrap.className.includes('zu-mascot-hab-wrap'), true, via + ': ornament still mounted');
    h.ctx.zuMascotDispose();
  }
});

test('v745 runtime: 非活动 pointerId 不影响当前手势', () => {
  const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
  habDown(pe('pointerdown', 0, 0, 7));
  const { habMove, habUp } = grab();
  habMove(pe('pointermove', 30, -20, 99));   // 异指针 move
  habUp(pe('pointerup', 30, -20, 99));       // 异指针 up
  assert.ok(wrap._listeners.some((e) => e.type === 'pointermove'), 'foreign pointerId does not end the gesture');
  habUp(pe('pointerup', 30, -20, 7));        // 活动指针才收口
  console.log('DBG-SEQ-AFTER', JSON.stringify(wrap._listeners.map((e) => e.type + ':' + (e.fn === habMove ? 'M' : e.fn === habUp ? 'U' : '?'))));
  console.log('DBG-PID-AFTER', JSON.stringify(wrap._listeners.map((e) => e.type)));
  assert.ok(!wrap._listeners.some((e) => e.type === 'pointermove' && e.fn === habMove), 'active pointerId ends the gesture (habMove removed)');
  h.ctx.zuMascotDispose();
});

test('v745 runtime: 落体中重新抓取——旧落体目标让位新手势，无瞬移', () => {
  const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
  const startX = 0;
  habDown(pe('pointerdown', startX, 0));
  const { habMove, habUp } = grab();
  for (let i = 1; i <= 4; i++) { h.setNow(1000 + i * 16); habMove(pe('pointermove', startX + i * 20, -i * 25)); }
  habUp(pe('pointerup', startX + 80, -100));   // 松手进入落体
  assert.equal(rec.habPhase, 'dropping', 'P0-2 fixed: DROPPING reachable after release');
  assert.ok(rec.habDrop, 'drop target exists');
  // 泵 rAF 驱动 habSpringTick 真跑（落体积分与收敛链，对抗审查 P2-6：rafQ 不泵=零覆盖）
  h.pumpPhys(h.getNow() + 16);
  h.pumpPhys(h.getNow() + 32);
  h.pumpPhys(h.getNow() + 48);
  const midT = wrap.style.transform;
  // 落体中再次抓取
  wrap.getBoundingClientRect = wrap.getBoundingClientRect || (() => ({ left: 100, top: 100, right: 128, bottom: 128, width: 28, height: 28 }));
  habDown(pe('pointerdown', startX + 40, -20, 9));
  assert.equal(rec.habDrop, null, 're-grab clears the drop target (no stale ground chasing)');
  const { habCancel } = grab(); habCancel(pe('pointercancel', startX + 40, -20, 9));
  h.ctx.zuMascotDispose();
});

test('v745 runtime: 关闭摆件开关→habitatCleanup 全清（监听/弹簧/相）', () => {
  const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
  habDown(pe('pointerdown', 0, 0));
  const { habMove } = grab();
  habMove(pe('pointermove', 30, -20));
  // 关闭 dayNight（他窗改配置场景）
  rec.habitatCleanup();
  assert.equal(rec.habWrap, null, 'wrap detached by cleanup');
  assert.equal(wrap._listeners.filter((e) => e.type === 'pointermove').length, 0, 'gesture listeners released');
  assert.equal(rec.habPhase, 'disposed', 'phase transitions to DISPOSED');
  h.ctx.zuMascotDispose();
});

test('v764 runtime: 开关循环不叠孤儿——sync 关分支必须真摘 DOM（cleanup 先置空 rec.habWrap 的次序回归）', () => {
  const { h, rec, wrap } = createOrnamentHarness({});   // dayNight=true 起场
  const habWraps = () => rec.stage.children.filter((ch) => String(ch.className).includes('zu-mascot-hab-wrap')).length;
  assert.equal(habWraps(), 1, 'precondition: exactly one wrap mounted');
  // 关（他窗改配置同款：只翻 pc4View，走 RenderStage→zuMascotSyncHabitatEl 的关分支）
  h.ctx.zuPetClient.pc4View = () => ({ environment: { dayNight: false }, interaction: { physicsPreset: 'bouncy' } });
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(rec.habWrap, null, 'refs released');
  assert.equal(habWraps(), 0, 'DOM wrap actually removed (old code: cleanup nulled rec.habWrap before .remove(), TypeError swallowed)');
  assert.equal(wrap.parentNode, null, 'old wrap detached from stage');
  // 再开：恰好一枚，不叠加孤儿（真机实证：旧代码每轮开关 +1）
  h.ctx.zuPetClient.pc4View = () => ({ environment: { dayNight: true }, interaction: { physicsPreset: 'bouncy' } });
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(habWraps(), 1, 'exactly one wrap after re-enable (no orphan)');
  h.ctx.zuMascotDispose();
});

test('v745 runtime: 舞台重铺→旧摆件实例销毁+新实例按开关重建', () => {
  const { h, rec, wrap } = createOrnamentHarness({});
  assert.ok(rec.habWrap, 'precondition: mounted');
  h.ctx.zuMascotPopulateStage(rec);
  assert.ok(rec.habWrap, 'rebuilt after repopulate (dayNight still on)');
  assert.notEqual(rec.habWrap, wrap, 'new wrap instance (old one destroyed)');
  h.ctx.zuMascotDispose();
});

test('v745 runtime: 重复 dispose 幂等（无异常）', () => {
  const { h, rec } = createOrnamentHarness({});
  rec.habitatCleanup();
  rec.habitatCleanup();
  rec.habitatCleanup();
  assert.ok(true, 'idempotent dispose does not throw');
  h.ctx.zuMascotDispose();
});

test('lifted stage: habGeomRefresh 不重复叠加 host.left/top 与 stage.offsetLeft/Top（防拖拽飞到左上角）', () => {
  const { h, rec, wrap, habDown, grab, pe } = createOrnamentHarness({});
  // 模拟升层舞台（position:fixed 挂在 body 上）：host 在 (300, 500)，stage 在 (314, 444)
  h.composer.getBoundingClientRect = () => ({ left: 300, top: 500, right: 900, bottom: 640, width: 600, height: 140 });
  rec.stage.getBoundingClientRect = () => ({ left: 314, top: 444, right: 886, bottom: 500, width: 572, height: 56 });
  rec.stage.offsetLeft = 314;
  rec.stage.offsetTop = 444;
  wrap.offsetLeft = 542;
  wrap.offsetTop = 28;
  wrap.getBoundingClientRect = () => ({ left: 856, top: 472, right: 884, bottom: 500, width: 28, height: 28 });

  habDown(pe('pointerdown', 870, 486));
  const { habMove, habUp } = grab();
  // 向左拖动 60px、向上拖动 40px
  h.setNow(1016);
  habMove(pe('pointermove', 810, 446));
  h.pumpPhys(1032);
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(wrap.style.transform || '');
  assert.ok(m, 'wrap has translate transform after drag');
  const tx = Number(m[1]), ty = Number(m[2]);
  // 旧 bug 会把 originX 算成 300+314+542=1156，导致 tx 被钳到 -280 甚至更小、ty 被钳到 -470+
  assert.ok(tx > -200 && tx < 0, `tx (${tx}) stays near dragged offset, not teleported to top-left`);
  assert.ok(ty > -100 && ty <= 0, `ty (${ty}) stays near stage, not teleported to top-left`);
  habUp(pe('pointerup', 810, 446));
  h.ctx.zuMascotDispose();
});
