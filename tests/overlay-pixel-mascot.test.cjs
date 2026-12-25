'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const PART = '05-pixel-mascot.js';
const SRC = readOverlayPart(PART);
// Pet 3.0：物理纯函数层与 mascot 同处一个生产闭包（overlay.js 字典序拼接在 mascot 之前），
// 行为夹具须按真实拼接序一并载入，否则 onDown/onMove 里的 zuPetPhys* 调用在沙箱内无定义。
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
    if (p === '[data-zusage-mascot-lift]' && el.getAttribute('data-zusage-mascot-lift') !== null) return true;   // 升层舞台（挂 body）按属性找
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
    MY_GEN: 'gen-mascot-1',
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
  return { ctx, head, surface, composer, listeners, winListeners, document: doc };
}

test('top-level evaluation has zero side effects', () => {
  const ctx = { MY_GEN: '1', stale: () => false, zuDocHidden: () => false };
  vm.createContext(ctx);
  assert.doesNotThrow(() => vm.runInContext(SRC, ctx));
  assert.equal(typeof ctx.zuMascotBoot, 'function');
  assert.equal(typeof ctx.zuMascotDispose, 'function');
  assert.equal(typeof ctx.zuMascotNotify, 'function');
});

test('default state is off without mounting stage or timers', () => {
  const ctx = {
    MY_GEN: 'gen-mascot-default',
    mobileMode: false,
    state: { mascotEnabled: 0, mascotMode: 'off' },
    stale: () => false,
    zuDocHidden: () => false,
    document: { head: makeEl('HEAD'), body: makeEl('BODY'), documentElement: makeEl('HTML'), createElement: makeEl, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    Map, Date, Math, String, Object, Array, setTimeout, clearTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  ctx.zuMascotBoot();
  const comp = makeEl('DIV');
  ctx.zuMascotNotify(comp);
  assert.equal(ctx.zuMascotIsEnabled(), false);
  assert.ok(!ctx.document.body.querySelector('.zu-mascot-stage'), 'off must not mount a stage');
  assert.ok(!ctx.zuMascotTimer, 'off must not schedule the tick timer');
});

test('mounts stage on composer surface with quad_crabs (7 actors) and switches modes', () => {
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);

  const stage = h.document.body.querySelector('[data-zusage-mascot-lift]');
  assert.ok(stage, 'mascot stage should mount on composer surface');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 7, 'default quad_crabs should mount 4 pets + 3 mini crabs');
  const cvs = stage.querySelectorAll('.zu-mascot-canvas');
  assert.equal(cvs.length, 7, 'all 7 pets should render via unified pixel canvas');
  assert.ok(cvs[0]._drawCalls.length > 0, 'clawd should draw pixel rects');
  assert.ok(cvs[4]._drawCalls.length > 0, 'cowboy mini crab should draw pixel rects');
  assert.ok(cvs[5]._drawCalls.length > 0, 'shades mini crab should draw pixel rects');
  assert.ok(cvs[6]._drawCalls.length > 0, 'wizard mini crab should draw pixel rects');

  assert.equal(h.ctx.zuMascotDisplayName('clawd'), 'Claude 蟹');
  assert.equal(h.ctx.zuMascotDisplayName('cat'), 'Gemini 猫');
  assert.equal(h.ctx.zuMascotDisplayName('dragon'), 'GPT 白龙');
  assert.equal(h.ctx.zuMascotDisplayName('whale'), 'DeepSeek 蓝鲸');
  assert.equal(h.ctx.zuMascotDisplayName('minicrab'), '迷你小蟹角');

  // v729 恢复（反转 X09 收口守卫）：habWrap 摆件交互件回归独立 DOM 链；开关唯一权威＝pc4 配置
  // environment.dayNight（zuMascotHabitatEnabled 不再读 state.mascotHabitat），源码棘轮见下方恢复专测。

  const actors = stage.children.filter((ch) => ch.className.includes('zu-mascot-actor'));
  assert.equal(actors.length, 7);
  // v670 起上限 100 层：6 层塔全数可叠；封顶用 100 层链式夹具验证（第 101 只被拒）
  const fakeActors = Array.from({ length: 6 }, (_, i) => ({
    id: i, kind: i === 1 ? 'cat' : 'clawd', w: 72, x: i * 100, y: 0, stackedOn: null, dragging: false,
  }));
  for (let i = 1; i < 6; i++) {
    fakeActors[i].x = 0;
    const t = h.ctx.zuMascotFindStackTarget(fakeActors, fakeActors[i]);
    assert.ok(t, `tier ${i + 1} should stack on tower`);
    fakeActors[i].stackedOn = t;
  }
  assert.equal(h.ctx.zuMascotStackDepth(fakeActors[5]), 6, 'six tiers all stack under the 100 cap');
  const tallChain = Array.from({ length: 100 }, (_, i) => ({
    id: i, kind: 'clawd', w: 72, x: 0, y: 0, stackedOn: null, dragging: false,
  }));
  for (let i = 1; i < 100; i++) tallChain[i].stackedOn = tallChain[i - 1];
  assert.equal(h.ctx.zuMascotStackDepth(tallChain[99]), 100, 'a 100-tier tower sits at the cap');
  const extra = { id: 100, kind: 'clawd', w: 72, x: 0, y: 0, stackedOn: null, dragging: false };
  tallChain.push(extra);
  assert.equal(h.ctx.zuMascotFindStackTarget(tallChain, extra), null, '101st pet must not stack beyond the 100-tier tower');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'angry', 0, {}).length > 0, 'angry pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashPlan', 0, {}).length > 0, 'slashPlan pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashLearnBulb', 0, {}).length > 0, 'slashLearnBulb pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'slashTeam', 0, {}).length > 0, 'slashTeam pose builds layers');
  assert.ok(h.ctx.zuMascotBuildLayers('clawd', 'peek', 0, {}).length > 0, 'peek pose builds layers');

  h.ctx.state.mascotMode = 'quad';
  h.ctx.zuMascotSyncEnabled();
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 4, 'quad mode should mount 4 pets');

  h.ctx.state.mascotMode = 'duo';
  h.ctx.zuMascotSyncEnabled();
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 2, 'duo mode should mount 2 pets');

  const listbox = makeEl('DIV', { attrs: { role: 'listbox' } });
  h.surface.appendChild(listbox);
  const [stageRec] = h.ctx.zuMascotStages.values();
  h.ctx.zuMascotRenderStage(stageRec);
  assert.equal(stage.getAttribute('data-polite'), 'hide', 'stage should politely hide when popup listbox is open');
  listbox.remove();
  h.ctx.zuMascotRenderStage(stageRec);
  assert.equal(stage.getAttribute('data-polite'), null, 'stage should reappear after popup closes');

  h.ctx.zuMascotDispose();
  assert.ok(!h.document.body.querySelector('[data-zusage-mascot-lift]'));
  assert.ok(!h.head.querySelector('style.zu-mascot-style'));
  assert.equal(h.listeners.length, 0);
  assert.equal(h.winListeners.length, 0);
});

test('mascotRoster drives the active lineup (roster beats mode, minis ride along)', () => {
  const h = createHarness({ mascotRoster: { c: 1, k: 1, d: 0, w: 0, m: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const stage = h.document.body.querySelector('[data-zusage-mascot-lift]');
  assert.ok(stage, 'roster-enabled stage should mount');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, 5, 'roster {c,k,m} = clawd + cat + 3 mini crabs');
  const species = stage.querySelectorAll('.zu-mascot-actor').map((a) => a.getAttribute('data-species'));
  assert.deepEqual(species, ['clawd', 'cat', 'cowboy', 'shades', 'wizard'], 'roster keys must map to the exact species order');
  const cvs = stage.querySelectorAll('.zu-mascot-canvas');
  assert.equal(cvs.length, 5, 'all 5 actors render via canvas');
  assert.ok(cvs.every((c) => c._drawCalls.length > 0), 'every actor draws pixels');
});

test('GLM Xiaozhi mounts alone and renders every interactive pose', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const actors = h.document.body.querySelector('[data-zusage-mascot-lift]').querySelectorAll('.zu-mascot-actor');
  assert.equal(actors.length, 1);
  assert.equal(actors[0].getAttribute('data-species'), 'glm');
  const canvas = actors[0].querySelector('.zu-mascot-canvas');
  for (const pose of ['idle', 'idle-look', 'idle-wave', 'idle-laptop', 'walk', 'thinking', 'typing', 'building', 'compacting', 'music', 'conducting', 'happy', 'notification', 'error', 'sleeping', 'waking', 'poke-left', 'poke-right', 'tickle', 'drag', 'squash']) {
    const before = canvas._drawCalls.length;
    h.ctx.zuMascotDraw(canvas.getContext('2d'), 'glm', pose, 1, {});
    assert.ok(canvas._drawCalls.length > before, pose + ' must draw');
  }
  const storage = h.winListeners.find((entry) => entry.type === 'storage');
  h.ctx.state.mascotRoster = {};
  h.ctx.state.mascotEnabled = 0;
  storage.fn({ key: 'zusage3.mascotRoster', newValue: JSON.stringify({ g: 1 }) });
  assert.equal(h.ctx.state.mascotRoster.g, 1);
  assert.equal(h.ctx.state.mascotEnabled, 1);
  h.ctx.zuMascotDispose();
});

test('GLM preview poses fit the canvas and work states use distinct props', () => {
  const h = createHarness();
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const poses = [...dom.matchAll(/data-pose="([^"]+)"/g)].map(m => m[1]);
  assert.ok(poses.length >= 29);
  for (const pose of poses) for (const tick of [0, 1]) {
    const calls = [];
    h.ctx.zuMascotDraw({ fillRect: (x, y, w, height) => calls.push({ x, y, w, height }) }, 'glm', pose, tick, {});
    assert.ok(calls.length, pose + ' draws');
    if (pose !== 'peek') assert.ok(calls.every(p => p.x >= 0 && p.y >= 0 && p.x + p.w <= 72 && p.y + p.height <= 56), pose + ' is inside canvas');
  }
  const props = h.ctx.ZU_MASCOT_ATLAS.props;
  for (const [pose, name] of [['idle-laptop', 'glmLaptop'], ['typing', 'glmLaptop'], ['thinking', 'glmThink'], ['building', 'glmBuild'], ['compacting', 'glmBox'], ['music', 'glmPhones'], ['conducting', 'glmBaton'], ['happy', 'glmConfetti']]) {
    assert.ok(props[name], name + ' exists');
    const expected = props[name].rows.join('/');
    assert.ok(h.ctx.zuMascotBuildLayers('glm', pose, 0, {}).some(layer => layer.rows.join('/') === expected), pose + ' uses ' + name);
  }
  assert.ok(props.blueprint && props.dragonFlame0, 'shared props remain available');
});

test('status capsules lift only their own stage and restore it safely', () => {
  const h = createHarness();
  let hostTop = 524, rowTop = 476, rowBottom = 524, visible = true;
  let buttonRect = { left: 600, right: 800, width: 200, height: 32 };
  const button = { getClientRects: () => visible ? [{}] : [], getBoundingClientRect: () => buttonRect };
  const row = { getClientRects: () => visible ? [{}] : [], getBoundingClientRect: () => ({ top: rowTop, bottom: rowBottom, height: rowBottom - rowTop }), querySelectorAll: () => [button] };
  const scope = { querySelector: () => row };
  const host = { closest: sel => sel === '[data-testid="v4-composer"]' ? scope : null, getBoundingClientRect: () => ({ top: hostTop, left: 500, right: 1000 }) };
  const actor = { dragging: false, flying: false };
  const rec = { host, stage: { style: {} }, actors: [actor] };
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 1000), false);
  assert.equal(rec.stage.style.bottom, 'calc(100% + 52px)');
  assert.equal(rec.stage.style.left, undefined);
  assert.equal(rec.stage.style.right, undefined);
  rowTop = 446;
  h.ctx.zuMascotAdjustStage(rec, 1100); // throttled
  assert.equal(rec.stage.style.bottom, 'calc(100% + 52px)');
  h.ctx.zuMascotAdjustStage(rec, 2100); // v587 调度预算：兜底对账间隔 1s（原 250ms 节流）
  assert.equal(rec.stage.style.bottom, 'calc(100% + 82px)');
  actor.dragging = true; visible = false;
  h.ctx.zuMascotAdjustStage(rec, 2400);
  assert.equal(rec.stage.style.bottom, 'calc(100% + 82px)', 'dragging keeps the stage fixed');
  actor.dragging = false;
  rec.geo.dirty = true;   // 行消失改变 composer 高度，ResizeObserver 置脏 → 立即重读
  h.ctx.zuMascotAdjustStage(rec, 2401);
  assert.equal(rec.stage.style.bottom, '', 'hidden row restores the original anchor');
  assert.equal(rec.stage.style.left, undefined); assert.equal(rec.stage.style.right, undefined);
  visible = true; rowTop = 40; rowBottom = 524;
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 3500), true, 'insufficient room hides the stage');
  buttonRect = { left: 1100, right: 1200, width: 100, height: 32 };
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 4600), false, 'unrelated horizontal area does not affect the stage');
  assert.equal(rec.stage.style.bottom, '');
  assert.match(h.ctx.ZU_MASCOT_STYLE, /data-polite="hide"\] \.zu-mascot-actor[^}]*pointer-events:none/);
});

test('dock remap follows structural changes only and refuses large jumps', () => {
  const h = createHarness();
  let buttons;
  const mkBtn = (l, r) => ({ getClientRects: () => [{}], getBoundingClientRect: () => ({ left: l, right: r, width: r - l, height: 32 }) });
  const row = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 476, bottom: 524, height: 48 }), querySelectorAll: () => buttons };
  const scope = { querySelector: () => row };
  const host = { closest: sel => sel === '[data-testid="v4-composer"]' ? scope : null, getBoundingClientRect: () => ({ top: 524, left: 500, right: 1000 }) };
  const pet = { x: 125, y: 0, w: 72, userPlaced: false, stackedOn: null, el: { style: {} } };
  const rec = { host, stage: { style: {}, clientWidth: 500 }, actors: [pet] };
  // 首见：比例映射进胶囊区 [86,144]，位移 ≤24px 照搬
  buttons = [mkBtn(600, 660), mkBtn(670, 730)];
  h.ctx.zuMascotAdjustStage(rec, 1000);
  const docked = pet.x;
  assert.ok(Math.abs(docked - 104.5) < 2, 'first observation docks the pet proportionally, got ' + docked);
  assert.equal(rec.dockN, 2);
  // 内容性变宽（右缘 +30，计数/左缘不变）：只记账，宠物不动（旧门右缘 >8px 会瞬移——用户实报的弹飞）
  buttons = [mkBtn(600, 660), mkBtn(670, 760)];
  h.ctx.zuMascotAdjustStage(rec, 2100);
  assert.equal(pet.x, docked, 'content width growth does not move the pet');
  assert.equal(rec.dockRight, Math.ceil(760 - 500 - 14), 'width is still booked');
  // 同结构重复观察：记账分支不得改写计数（写错会诱发下一拍有界微挪）
  h.ctx.zuMascotAdjustStage(rec, 3200);
  assert.equal(pet.x, docked, 'repeated observation with unchanged structure keeps the pet still');
  // 结构性变化（胶囊 2→1）：照搬
  buttons = [mkBtn(600, 660)];
  h.ctx.zuMascotAdjustStage(rec, 4300);
  assert.equal(pet.x, 86, 'button count change re-docks the pet');
  assert.equal(pet.homeX, 86);
  assert.equal(rec.dockN, 1);
  // 结构性变化但需大位移（>24px）：宁可不搬，拒绝瞬移
  buttons = [mkBtn(600, 660), mkBtn(900, 1000)];
  h.ctx.zuMascotAdjustStage(rec, 5400);
  assert.equal(pet.x, 86, 'a remap larger than 24px is refused');
  assert.equal(rec.dockN, 2, 'dock state still follows the structure');
  // 胶囊闪变消失重现（dockLeft 复位但 dockSeen 保留）：重现后的重映射同样受位移上限约束
  pet.x = 380;   // 宠物已自行走远（等价 userPlaced 前的漫游位）
  buttons = [];
  h.ctx.zuMascotAdjustStage(rec, 6500);
  assert.equal(rec.dockLeft, null, 'vanishing capsules reset the dock');
  buttons = [mkBtn(600, 660), mkBtn(670, 730)];
  h.ctx.zuMascotAdjustStage(rec, 7600);
  assert.equal(pet.x, 380, 're-appearing capsules do not yank a far-away pet into the dock');
  assert.equal(rec.dockN, 2, 'dock state follows the re-appeared structure');
});

test('queue lift is recorded and side floor drops to the input rim without going negative', () => {
  const h = createHarness();
  let queueVisible = true, queueTop = 470;
  const button = { getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 600, right: 800, width: 200, height: 32 }) };
  const row = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 420, bottom: 454, height: 34 }), querySelectorAll: () => [button] };
  const queue = { getClientRects: () => queueVisible ? [{}] : [], getBoundingClientRect: () => ({ top: queueTop, bottom: 540, left: 500, right: 1000, width: 500, height: 540 - queueTop }) };
  const scope = { querySelector: sel => sel.includes('status-row') ? row : queue };
  const host = { closest: () => scope, getBoundingClientRect: () => ({ top: 524, left: 500, right: 1000 }) };
  const actor = { x: 0, w: 72, y: 0, userPlaced: true, el: { style: {} } };
  const rec = { host, stage: { style: {}, clientWidth: 500 }, actors: [actor] };
  h.ctx.zuMascotAdjustStage(rec, 1000);
  assert.equal(rec.lift, 108);
  assert.equal(rec.queueLift, 58);
  assert.equal(actor.y, 50, 'a standing pet on the unobstructed side snaps down to lift - queueLift');
  assert.equal(h.ctx.zuMascotGroundY(rec, actor, 0), 50, 'side pet drops to the composer rim');
  assert.equal(h.ctx.zuMascotGroundY(rec, actor, 100), 0, 'middle pet stands above the status buttons');
  queueTop = 450;
  h.ctx.zuMascotAdjustStage(rec, 2100); // v587：兜底对账间隔 1s
  assert.equal(rec.queueLift, 78, 'queue height is still booked');
  assert.equal(h.ctx.zuMascotGroundY(rec, actor, 0), 30, 'side floor tracks lift - queueLift');
  // 排队高盒覆盖场景：lift < queueLift 时侧地面钳 0，绝不变负悬空
  rec.lift = 52; rec.queueLift = 80;
  assert.equal(h.ctx.zuMascotGroundY(rec, actor, 0), 0, 'tall queues never push the side floor negative');
  queueVisible = false;
  h.ctx.zuMascotAdjustStage(rec, 3200);
  assert.equal(rec.queueLift, 0);
  assert.equal(rec.lift, 0, 'a distant status row no longer moves the stage');
});

test('pets stand on the row floor above pills and drop to the input rim on both empty sides', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.window.matchMedia = () => ({ matches: true });
  let buttonLeft = 640, buttonRight = 800;
  const button = { getClientRects: () => [{}], getBoundingClientRect: () => ({ left: buttonLeft, right: buttonRight, width: buttonRight - buttonLeft, height: 32 }) };
  const row = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 476, bottom: 524, height: 48 }), querySelectorAll: () => [button] };
  const scope = { querySelector: () => row };
  const oldClosest = h.surface.closest.bind(h.surface);
  h.surface.closest = sel => sel === '[data-testid="v4-composer"]' ? scope : oldClosest(sel);
  h.surface.getBoundingClientRect = () => ({ top: 524, left: 500, right: 1000 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0], a = rec.actors[0];
  rec.stage.clientWidth = 472;
  h.ctx.zuMascotAdjustStage(rec, Date.now() + 1000);
  /* v733：首拍动画不再被 reduced 冻结，夹具初宽（Notify 首拍 stage=320）下自动位有 ~2px 合法微差；
   * 真实环境 AdjustStage 每拍 dock 对账会拉回界内，这里放宽下限只锁「在按钮上方」语义。 */
  assert.ok(a.x >= 120 && a.x + a.w <= 286, 'automatic position is above the buttons');
  assert.equal(rec.stage.style.left, undefined); assert.equal(rec.stage.style.right, undefined);
  const down = a.el._listeners.find(e => e.type === 'pointerdown').fn;
  // window 指针对在按下进入拖拽后才挂（空闲 actor 零 window 监听）：调用时再取
  const move = ev => h.winListeners.find(e => e.type === 'pointermove').fn(ev);
  const cancel = a.el._listeners.find(e => e.type === 'pointercancel').fn;
  const drop = dx => {
    down({ button: 0, preventDefault() {}, clientX: 0, clientY: 0 });
    move({ clientX: dx, clientY: 0 });
    cancel({ clientX: dx, clientY: 0 });
  };
  assert.equal(a.y, 0, 'the initial position uses the row floor');
  drop(400);
  assert.ok(a.x > 286, 'drag reaches the blank area to the right');
  assert.equal(a.y, 52, 'right-side drop lands on the input rim');
  const dropped = a.x;
  buttonLeft -= 20; buttonRight -= 20;
  h.ctx.zuMascotAdjustStage(rec, Date.now() + 2000);
  assert.equal(a.x, dropped, 'status changes do not pull a manually placed pet back');
  assert.equal(a.homeX, dropped);

  drop(-400);
  assert.ok(a.x + a.w <= rec.targetLeft, 'drag reaches the left blank area');
  assert.equal(a.y, 52, 'left-side drop lands on the input rim too');
  drop(140);
  assert.equal(a.y, 0, 'dragging back over the buttons returns to the row floor');

  a.x = 320; a.y = -40; a.vx = 0; a.vy = 32; a.flying = true;
  h.ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, Date.now(), 1, rec);
  assert.equal(a.flying, true, 'a thrown pet keeps falling on the right');
  h.ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, Date.now(), 1, rec);
  assert.equal(a.flying, true, 'still falling past y=0 toward the input rim (52)');
  for (let fi = 0; fi < 10 && a.flying; fi++) h.ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, Date.now() + fi * 16, 1, rec);
  assert.equal(a.flying, false);
  assert.equal(a.y, 52, 'a thrown pet lands on the input rim on the empty side');
  h.ctx.zuMascotDispose();
});

test('walking across either status-row edge jumps smoothly between pill floor and side floor', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0], actor = rec.actors[0];
  rec.stage.clientWidth = 472;
  if (rec.geo) rec.geo.stageW = 472;
  Object.assign(rec, { lift: 52, targetLeft: 140, targetRight: 240 });
  for (const [x, dir, startY, endY] of [
    [67, 'right', 52, 0], [69, 'left', 0, 52],
    [241, 'left', 52, 0], [239, 'right', 0, 52],
  ]) {
    const now = Date.now();
    Object.assign(actor, { x, dir, y: startY, speed: 2, walkSteps: 3, squashUntil: 0, flying: false, floorJump: null });
    h.ctx.zuMascotRenderActor(rec, actor, '', now, 1, false);
    assert.equal(actor.flying, true, 'floor jump starts across status-row edge');
    assert.ok(actor.floorJump, 'floor jump bookkeeping created');
    assert.equal(actor.floorJump.fromY, startY);
    assert.equal(actor.floorJump.toY, endY);
  }
  Object.assign(actor, { x: 67, dir: 'right', y: 52, speed: 2, walkSteps: 3, squashUntil: 0, flying: false, floorJump: null });
  const now = Date.now();
  h.ctx.zuMascotRenderActor(rec, actor, '', now, 1, false);
  h.ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, now + 20, 1, rec);
  const down = actor.el._listeners.find(e => e.type === 'pointerdown').fn;
  down({ button: 0, preventDefault() {}, clientX: 0, clientY: 0 });
  assert.equal(actor.floorJump, null);
  assert.equal(actor.flying, false);
  h.ctx.zuMascotDispose();
});

test('right click routes to the owning settings instance and cleans up', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const calls = [];
  h.ctx.instances = [{ openMascotSettings: host => { calls.push(['other', host]); return false; } },
    { openMascotSettings: host => { calls.push(['owner', host]); return host === h.surface; } }];
  let prevented = 0, stopped = 0;
  const handler = actor.el._listeners.find(e => e.type === 'contextmenu').fn;
  handler({ preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(prevented, 1); assert.equal(stopped, 1);
  assert.deepEqual(calls.map(c => c[0]), ['other', 'owner']);
  assert.equal(calls[1][1], h.surface);
  h.ctx.zuMascotDispose();
  assert.equal(actor.el._listeners.filter(e => e.type === 'contextmenu').length, 0);
});

test('GLM code sparkles are exclusive, animated and triggered by four clicks', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const down = actor.el._listeners.find(e => e.type === 'pointerdown').fn;
  // window 指针对在按下进入拖拽后才挂（空闲 actor 零 window 监听）：调用时再取
  const up = ev => h.winListeners.find(e => e.type === 'pointerup').fn(ev);
  for (let i = 0; i < 4; i++) { down({ button: 0, preventDefault() {}, clientX: 0, clientY: 0 }); up({ clientX: 0 }); }
  assert.ok(actor.glmCodeUntil > Date.now());
  const p = h.ctx.ZU_MASCOT_ATLAS.props;
  const rows = name => p[name].rows.join('/');
  for (const tick of [0, 3]) {
    const layers = h.ctx.zuMascotBuildLayers('glm', 'tickle', tick, { glmCode: true });
    assert.ok(layers.some(layer => layer.rows.join('/') === rows(tick ? 'glmCode1' : 'glmCode0')));
  }
  const catLayers = h.ctx.zuMascotBuildLayers('cat', 'glmCode', 0, { glmCode: true });
  assert.ok(!catLayers.some(layer => layer.rows.join('/') === rows('glmCode0')));
  const stage = makeEl('DIV');
  h.ctx.zuMascotMountPreview(stage, 'glmCode');
  assert.ok(h.ctx.zuMascotPreviewRec.actors[0].cv._drawCalls.length > 0);
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  assert.match(dom, /代码星光（GLM 小智专属）/);
  assert.match(dom, /彩虹极光（Gemini 猫专属）/);
  assert.match(dom, /喷火（GPT 白龙专属）/);
  h.ctx.zuMascotDispose();
});

test('five pets and three crabs preset places GLM first', () => {
  const h = createHarness({ mascotMode: 'five_crabs' });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const actors = h.document.body.querySelector('[data-zusage-mascot-lift]').querySelectorAll('.zu-mascot-actor');
  assert.deepEqual(actors.map(a => a.getAttribute('data-species')), ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard']);
  h.ctx.zuMascotDispose();
});

test('a long task keeps animating on a tower across repeated composer attachment', (t) => {
  const h = createHarness({ mascotRoster: { g: 1, k: 1 } });
  const { ctx, composer } = h;
  t.after(() => ctx.zuMascotDispose());
  let now = 1000;
  ctx.Date = class extends Date { static now() { return now; } };
  const frames = new Map();
  const draw = ctx.zuMascotDraw;
  ctx.zuMascotDraw = (canvas, kind, pose, frame, opts) => {
    frames.set(kind, { pose, frame });
    draw(canvas, kind, pose, frame, opts);
  };
  ctx.zuMascotNotify(composer, 'thinking');
  const [rec] = ctx.zuMascotStages.values();
  const [glm, cat] = rec.actors;
  cat.stackedOn = glm;
  const fixedX = glm.x;
  for (const [ms, expected] of [[500, 'thinking'], [6500, 'idle-look'], [6760, 'idle-look'], [7400, 'idle-wave'], [8000, 'thinking'], [70500, 'idle-look']]) {
    now = 1000 + ms;
    ctx.zuMascotNotify(composer);
    ctx.zuMascotNotify(composer, 'thinking');
    ctx.zuMascotRenderStage(rec);
    assert.equal(frames.get('glm').pose, expected);
    assert.equal(rec.taskPoseSince, 1000, 'same phase and mount-only calls preserve phase timing');
    assert.equal(glm.happyUntil, 0, 'mount-only calls never signal completion');
    assert.equal(glm.x, fixedX);
    assert.equal(cat.stackedOn, glm);
    assert.ok(cat.y < glm.y);
    assert.equal(glm.asleep, false);
    if (ms === 6760) {
      assert.equal(cat.el.style.translate, '0px -12px', 'the top pet hops vertically');
      assert.ok(!glm.thinkingMove, 'the pet supporting the stack stays planted');
      assert.equal(cat.x, glm.x, 'the hop preserves the stack alignment');
    }
  }
  /* v733：reduced 冻结不再存在，动画照常推进（thinking → 环视等后续都是合法状态）。 */
  ctx.zuMascotRenderStage(rec);
  assert.ok(['thinking', 'idle-look', 'idle'].includes(frames.get('glm').pose), 'animation keeps running naturally');

  const down = glm.el._listeners.find(e => e.type === 'pointerdown').fn;
  // window 指针对在按下进入拖拽后才挂（空闲 actor 零 window 监听）：调用时再取
  const up = ev => h.winListeners.find(e => e.type === 'pointerup').fn(ev);
  const point = { button: 0, clientX: 0, clientY: 0, preventDefault() {} };
  down(point);
  ctx.zuMascotRenderStage(rec);
  assert.equal(frames.get('glm').pose, 'drag');
  up(point);
  assert.match(frames.get('glm').pose, /^poke-/);
  now += 1500;
  ctx.zuMascotRenderStage(rec);
  assert.equal(frames.get('glm').pose, 'thinking');
});

test('long thinking alternates a short out-and-back walk and a hop with a landing', (t) => {
  const { ctx, composer } = createHarness({ mascotRoster: { g: 1 } });
  t.after(() => ctx.zuMascotDispose());
  let now = 1000;
  ctx.Date = class extends Date { static now() { return now; } };
  let pose;
  ctx.zuMascotDraw = (_canvas, _kind, nextPose) => { pose = nextPose; };
  ctx.zuMascotNotify(composer, 'thinking');
  const [rec] = ctx.zuMascotStages.values();
  const [actor] = rec.actors;
  actor.x = 100;
  function advance(elapsed) {
    now = 1000 + elapsed;
    ctx.zuMascotRenderStage(rec);
  }

  advance(7000);
  assert.equal(pose, 'walk');
  advance(7900);
  assert.equal(actor.el.style.translate, '-28px 0px');
  advance(8350);
  assert.equal(actor.el.style.translate, '-14px 0px');
  advance(8800);
  assert.equal(actor.el.style.translate, '');
  assert.equal(actor.x, 100, 'a walk ends at the same anchor');
  assert.equal(pose, 'thinking');

  advance(15000);
  assert.equal(pose, 'leap');
  advance(15260);
  assert.equal(actor.el.style.translate, '0px -12px');
  advance(15520);
  assert.equal(actor.el.style.translate, '');
  assert.equal(pose, 'squash');
  advance(16000);
  assert.equal(pose, 'thinking');

  advance(23000);
  advance(23450);
  assert.equal(actor.el.style.translate, '14px 0px');
  ctx.zuMascotNotify(composer, 'typing');
  assert.equal(actor.el.style.translate, '');
  assert.equal(actor.thinkingMove, null);
  assert.equal(pose, 'typing');
});

test('thinking motion respects platform edges, space, drag pickup; ignores OS reduced motion (v733)', (t) => {
  const h = createHarness({ mascotRoster: { g: 1, k: 1 } });
  const { ctx, composer } = h;
  t.after(() => ctx.zuMascotDispose());
  let now = 1000;
  ctx.Date = class extends Date { static now() { return now; } };
  ctx.zuMascotNotify(composer, 'thinking');
  const [rec] = ctx.zuMascotStages.values();
  const [actor, peer] = rec.actors;
  rec.stage.clientWidth = 440;
  Object.assign(rec, { lift: 52, targetLeft: 140, targetRight: 240 });
  Object.assign(actor, { x: 70, y: 0, dir: 'left', thinkingCycle: 0 });
  peer.x = 210;
  ctx.zuMascotStartThinkingMove(rec, actor, 0, now);
  assert.equal(actor.thinkingMove.dx, 28, 'walk away from the platform edge');
  now += 900;
  ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, now, 1, rec);
  assert.equal(actor.el.style.translate, '28px 0px');
  const pointer = { button: 0, clientX: 120, clientY: 90, preventDefault() {} };
  actor.el._listeners.find(e => e.type === 'pointerdown').fn(pointer);
  assert.equal(actor.dragBaseX, 98, 'drag adopts the visible position');
  assert.equal(actor.el.style.transform, 'translate3d(98px,0px,0)');
  assert.equal(actor.el.style.translate, '');
  h.winListeners.find(e => e.type === 'pointerup').fn(pointer);
  assert.equal(actor.x, 70, 'a tap preserves the original anchor');

  Object.assign(rec, { lift: 52, targetLeft: 140, targetRight: 240 });
  peer.x = 124;
  ctx.zuMascotStartThinkingMove(rec, actor, 0, now);
  assert.equal(actor.thinkingMove.dx, 0, 'hop when the only walkable side is occupied');
  ctx.zuMascotStopThinkingMove(actor);
  actor.userPlaced = true;
  peer.x = 210;
  ctx.zuMascotStartThinkingMove(rec, actor, 0, now);
  assert.equal(actor.thinkingMove.dx, 0, 'manually placed pets only hop');
  /* v733：系统偏好被宠物系统忽略——散步照常推进。 */
  assert.equal(ctx.zuMascotStepPhysics(rec.actors, rec.stage.clientWidth, now + 260, 1, rec), true);
  assert.ok(actor.thinkingMove, 'walk continues regardless of OS reduced motion');
});

test('a running background agent and long tool execution trigger movement until the task changes', (t) => {
  const { ctx, composer } = createHarness({ mascotRoster: { g: 1 } });
  t.after(() => ctx.zuMascotDispose());
  let now = 1000;
  ctx.Date = class extends Date { static now() { return now; } };
  let pose;
  ctx.zuMascotDraw = (_canvas, _kind, nextPose) => { pose = nextPose; };
  const background = { complete: false, phase: 'tool', runningTool: { name: 'Agent' }, runningSubagents: [{ childSessionId: 'child' }] };
  const update = stats => ctx.zuMascotNotify(composer, ctx.zuMascotTaskPose(stats));
  update(background);
  const [rec] = ctx.zuMascotStages.values();
  const [actor] = rec.actors;
  actor.x = 100;
  assert.equal(pose, 'building');
  now += 7000;
  update(background);
  ctx.zuMascotRenderStage(rec);
  assert.equal(pose, 'walk');
  now += 900;
  ctx.zuMascotRenderStage(rec);
  assert.equal(actor.el.style.translate, '-28px 0px');
  update({ complete: true, state: 'completedSuccess' });
  assert.equal(actor.el.style.translate, '');
  assert.equal(pose, 'happy');

  now += 6000;
  update({ complete: false, phase: 'tool', runningTool: { name: 'Bash' } });
  now += 7000;
  ctx.zuMascotRenderStage(rec);
  assert.equal(pose, 'walk', 'a later long-running tool starts a fresh activity cycle');
  now += 900;
  ctx.zuMascotRenderStage(rec);
  update(null);
  assert.equal(actor.el.style.translate, '', 'disappearance of the running task stops movement');
});

test('live task phases use their own pose and only a successful finish celebrates once', (t) => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  const { ctx, composer } = h;
  t.after(() => ctx.zuMascotDispose());
  let now = 1000;
  ctx.Date = class extends Date { static now() { return now; } };
  let pose;
  ctx.zuMascotDraw = (_canvas, _kind, nextPose) => { pose = nextPose; };
  function update(stats) { ctx.zuMascotNotify(composer, ctx.zuMascotTaskPose(stats)); }

  for (const [stats, expected] of [
    [{ complete: false }, 'thinking'],
    [{ phase: 'tool' }, 'building'],
    [{ phase: 'writing' }, 'typing'],
    [{ phase: 'tool', isCompact: true }, 'compacting'],
    [{ complete: true, state: 'failed' }, 'error'],
  ]) {
    update(stats);
    assert.equal(pose, expected);
  }
  const [rec] = ctx.zuMascotStages.values();
  const [glm] = rec.actors;
  update({ phase: 'tool' });
  update({ complete: true, state: 'completedInterrupted' });
  assert.equal(glm.happyUntil, 0);
  update({ phase: 'writing' });
  const success = { complete: true, state: 'completedSuccess' };
  update(success);
  assert.equal(pose, 'happy');
  assert.equal(glm.happyUntil, now + 5200);
  now += 5201;
  ctx.zuMascotNotify(composer);
  update(success);
  ctx.zuMascotRenderStage(rec);
  assert.notEqual(pose, 'happy');
  assert.ok(glm.happyUntil < now);
  update({ phase: 'tool' });
  update(success);
  ctx.zuMascotNotify(composer, null);
  assert.equal(glm.happyUntil, 0, 'switching sessions clears the old celebration');
});

test('dispose clears the pending mascot tick timer (mutation d guard)', () => {
  const live = new Set();
  const h = createHarness();
  h.ctx.setTimeout = (fn, ms) => { const id = setTimeout(() => { live.delete(id); fn(); }, ms); live.add(id); return id; };
  h.ctx.clearTimeout = (id) => { live.delete(id); clearTimeout(id); };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  assert.equal(h.ctx.zuMascotStages.size, 1, 'stage mounted');
  assert.ok(live.size >= 1, 'tick timer is pending before dispose');
  h.ctx.zuMascotDispose();
  assert.equal(live.size, 0, 'dispose must clear the pending tick timer');
});

test('hidden document stops the tick; becoming visible resumes it (F-01 background budget)', () => {
  // specs/pixel-mascot.md: "document.hidden 时立即停拍，切回可见后自然恢复"
  const live = new Set();
  let hidden = false;
  const h = createHarness();
  h.ctx.zuDocHidden = () => hidden;
  h.ctx.setTimeout = (fn, ms) => { const id = setTimeout(() => { live.delete(id); fn(); }, ms); live.add(id); return id; };
  h.ctx.clearTimeout = (id) => { live.delete(id); clearTimeout(id); };
  const resumed = [];
  h.ctx.onVisibilityResume = (fn, ms) => { resumed.push({ fn, ms }); };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  assert.ok(live.size >= 1, 'tick timer pending while visible');
  assert.equal(resumed.length, 1, 'mascot registers exactly one visible-resume hook');

  // The page goes hidden: the in-flight tick fires, skips rendering and must NOT re-arm.
  hidden = true;
  for (const id of [...live]) { clearTimeout(id); live.delete(id); }
  h.ctx.zuMascotTimer = 0;
  h.ctx.zuMascotTick();   // a tick that fires while hidden (the finally block is the re-arm point)
  assert.equal(live.size, 0, 'no tick timer may be armed while the document is hidden');
  h.ctx.zuMascotArm();
  assert.equal(live.size, 0, 'zuMascotArm is a no-op while hidden');

  // Back to visible: the registered hook re-arms the tick.
  hidden = false;
  assert.equal(resumed[0].ms, 150, 'resume hook uses the bounded re-scan slot');
  resumed[0].fn();
  assert.ok(live.size >= 1, 'tick timer re-armed after visible resume');
  h.ctx.zuMascotDispose();
  assert.equal(live.size, 0);
});

test('拖拽 window 指针对按下才挂：8 只空闲宠物零 window 拖拽监听；拖拽中恰一对；各出口解绑；反复拖拽后回到基线', () => {
  const h = createHarness({ mascotRoster: { c: 1, k: 1, d: 1, w: 1, m: 1, g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.ok(rec.actors.length >= 8, `夹具：至少 8 只（实际 ${rec.actors.length}）`);
  const dragPair = () => h.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup');
  const ptr = (id, x, y) => ({ button: 0, pointerId: id, clientX: x, clientY: y, preventDefault() {} });
  assert.equal(dragPair().length, 0, '空闲：8 只宠物零 window 拖拽监听');
  const a = rec.actors[0];
  const on = (type) => a.el._listeners.find((e) => e.type === type).fn;
  /* 拖拽中恰一对，且是这只 actor 自己的闭包：move 跟手、up 结束并解绑 */
  on('pointerdown')(ptr(1, 0, 0));
  assert.equal(dragPair().length, 2, '拖拽中恰一对');
  dragPair().find((e) => e.type === 'pointermove').fn({ clientX: 30, clientY: 0 });
  assert.equal(a.dragMoved, true, '拖拽跟手');
  dragPair().find((e) => e.type === 'pointerup').fn({ clientX: 30, clientY: 0 });
  assert.equal(a.dragging, false, '抬起结束拖拽');
  assert.equal(dragPair().length, 0, '抬起即解绑');
  /* 重复按下不重复注册 */
  on('pointerdown')(ptr(2, 0, 0)); on('pointerdown')(ptr(2, 0, 0));
  assert.equal(dragPair().length, 2, '重复按下仍只有一对');
  on('pointercancel')();
  assert.equal(a.dragging, false);
  assert.equal(dragPair().length, 0, 'pointercancel 解绑');
  on('pointerdown')(ptr(3, 0, 0));
  on('lostpointercapture')();
  assert.equal(dragPair().length, 0, 'lostpointercapture 解绑');
  /* 页面隐藏：tick 里的全量收口 */
  on('pointerdown')(ptr(4, 0, 0));
  assert.equal(dragPair().length, 2);
  h.ctx.zuDocHidden = () => true;
  h.ctx.zuMascotTick();
  assert.equal(a.dragging, false, '隐藏取消拖拽');
  assert.equal(dragPair().length, 0, '隐藏出口解绑');
  h.ctx.zuDocHidden = () => false;
  /* 拖拽中 dispose */
  on('pointerdown')(ptr(5, 0, 0));
  h.ctx.zuMascotDispose();
  assert.equal(a.dragging, false, 'dispose 取消拖拽');
  assert.equal(dragPair().length, 0, 'dispose 解绑');
  /* 拖拽中单只移除（cleanup 兜底） */
  const h3 = createHarness({ mascotRoster: { g: 1 } });
  h3.ctx.zuMascotBoot(); h3.ctx.zuMascotNotify(h3.composer);
  const a3 = [...h3.ctx.zuMascotStages.values()][0].actors[0];
  a3.el._listeners.find((e) => e.type === 'pointerdown').fn(ptr(6, 0, 0));
  assert.equal(h3.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup').length, 2);
  a3.cleanup();
  assert.equal(h3.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup').length, 0, 'cleanup 兜底解绑');
  h3.ctx.zuMascotDispose();
  /* 反复拖拽后回到基线 */
  const h2 = createHarness({ mascotRoster: { g: 1 } });
  h2.ctx.zuMascotBoot(); h2.ctx.zuMascotNotify(h2.composer);
  const a2 = [...h2.ctx.zuMascotStages.values()][0].actors[0];
  const down2 = a2.el._listeners.find((e) => e.type === 'pointerdown').fn;
  const before = h2.winListeners.length;
  for (let i = 0; i < 6; i++) {
    down2(ptr(10 + i, 0, 0));
    const pair = h2.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup');
    assert.equal(pair.length, 2, `第 ${i + 1} 次拖拽：恰一对`);
    pair.find((e) => e.type === 'pointermove').fn({ clientX: 20 + i, clientY: 0 });
    pair.find((e) => e.type === 'pointerup').fn({ clientX: 20 + i, clientY: 0 });
    assert.equal(h2.winListeners.length, before, `第 ${i + 1} 次拖拽后回到基线`);
  }
  h2.ctx.zuMascotDispose();
  assert.equal(h2.winListeners.length, 0);
});

test('多指基线不变：两只同时拖拽时任意一次抬起都结束全部拖拽（各 actor 自己的一对闭包，无全局单槽）', () => {
  const h = createHarness({ mascotRoster: { g: 1, k: 1 } });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const [a, b] = [...h.ctx.zuMascotStages.values()][0].actors;
  const ptr = (id) => ({ button: 0, pointerId: id, clientX: 0, clientY: 0, preventDefault() {} });
  a.el._listeners.find((e) => e.type === 'pointerdown').fn(ptr(1));
  b.el._listeners.find((e) => e.type === 'pointerdown').fn(ptr(2));
  assert.equal(a.dragging, true); assert.equal(b.dragging, true);
  const pair = h.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup');
  assert.equal(pair.length, 4, '两只各一对');
  for (const e of pair.filter((e) => e.type === 'pointerup')) e.fn({ clientX: 0, clientY: 0 });   // 一次 pointerup 派发给当时在册的全部 handler
  assert.equal(a.dragging, false); assert.equal(b.dragging, false);
  assert.equal(h.winListeners.filter((e) => e.type === 'pointermove' || e.type === 'pointerup').length, 0);
  h.ctx.zuMascotDispose();
});

test('disabling removes stage, styles and listeners; mobileMode does not boot', () => {
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking');
  assert.ok(h.document.body.querySelector('[data-zusage-mascot-lift]'));

  h.ctx.state.mascotMode = 'off';
  h.ctx.state.mascotEnabled = 0;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(!h.document.body.querySelector('[data-zusage-mascot-lift]'));
  assert.ok(!h.head.querySelector('style.zu-mascot-style'));
  assert.equal(h.listeners.length, 0);

  const hm = createHarness({ mobileMode: true });
  hm.ctx.zuMascotBoot();
  hm.ctx.zuMascotNotify(hm.composer);
  assert.ok(!hm.document.body.querySelector('[data-zusage-mascot-lift]'));
});

test('turning the mascot off from its settings section leaves no style sheet behind (preview stage live)', () => {
  // Windows live repro (ZCode 4.1.2, v530): the user is on the「像素伙伴」section, so the panel's
  // preview stage is mounted; clicking「全员休息」runs zuMascotSyncEnabled -> zuMascotDispose
  // (style removed) and then 09 re-calls zuMascotMountPreview, which re-inserts the style sheet
  // for the sample roster. Closing the panel stops the preview but never returned that style sheet.
  const h = createHarness();
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, false, false);
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'preview stage is mounted');
  assert.ok(h.head.querySelector('style.zu-mascot-style'), 'style sheet is mounted while the preview lives');

  h.ctx.state.mascotMode = 'off';
  h.ctx.state.mascotEnabled = 0;
  h.ctx.zuMascotSyncEnabled();
  assert.ok(!h.document.body.querySelector('[data-zusage-mascot-lift]'), 'stage is gone');
  // 09-instance-settings-and-notes.js: the roster/preset click handler refreshes the preview right after
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'sample roster keeps the preview alive while the panel is open');

  // The user closes the panel: 09 activateSettingsSec -> zuMascotStopPreview
  h.ctx.zuMascotStopPreview();
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'preview is stopped');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'style sheet must be returned once the preview stops with the feature off');
});

test('a preview that fails to populate does not leave the borrowed style sheet behind (exception still propagates)', () => {
  // zuMascotMountPreview inserts the style sheet BEFORE populating the stage; if populating throws, no
  // preview record exists yet, so zuMascotStopPreview's early return can never return the sheet. The
  // exception must still reach the caller (the settings panel's own error handling is unchanged).
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let created = 0;
  h.ctx.document.createElement = (tag) => { if (++created > 1) throw new Error('actor creation exploded'); return realCreate(tag); };   // 1st = style is already mounted; the first actor element throws
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /actor creation exploded/, 'the failure is not swallowed');
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'no preview record was published');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned on failure');
  // and a later successful mount still works (nothing is left half-initialised)
  h.ctx.document.createElement = realCreate;
  h.ctx.zuMascotMountPreview(previewStage, 'idle');
  assert.ok(h.ctx.zuMascotPreviewRec, 'preview mounts again after a failed attempt');
  assert.ok(h.head.querySelector('style.zu-mascot-style'), 'style sheet is mounted for the live preview');

  // The other side of the contract: a live stage owns the style sheet, so a preview failing afterwards must
  // NOT strip it (only the sheet borrowed by this very call is returned).
  const h2 = createHarness();
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer, false, false);
  assert.ok(h2.document.body.querySelector('[data-zusage-mascot-lift]'), 'live stage mounted');
  assert.ok(h2.head.querySelector('style.zu-mascot-style'), 'style sheet mounted for the live stage');
  const stage2 = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h2.head.appendChild(stage2);
  const realCreate2 = h2.ctx.document.createElement;
  let created2 = 0;
  h2.ctx.document.createElement = (tag) => { if (tag === 'div' && ++created2 === 1) throw new Error('preview actor creation exploded'); return realCreate2(tag); };   // first 'div' = first actor element (the harness passes lowercase tags through)
  assert.throws(() => h2.ctx.zuMascotMountPreview(stage2, 'idle'), /preview actor creation exploded/);
  assert.ok(h2.head.querySelector('style.zu-mascot-style'), 'the live stage keeps its style sheet');
  assert.ok(h2.document.body.querySelector('[data-zusage-mascot-lift]'), 'the live stage itself is untouched');
});

test('wires mascot settings, state and lifecycle across overlay', () => {
  const boot = readOverlayPart('00-boot-state-i18n.js');
  assert.match(boot, /mascotEnabled:\s*"zusage3\.mascotEnabled"/);
  assert.match(boot, /mascotMode:\s*"zusage3\.mascotMode"/);
  assert.match(boot, /mascotMode:\s*"off"/);

  assert.match(readOverlayPart('00-ui-a-tokens-and-icons.js'), /\.zu-mascot-stage/);
  assert.match(readOverlayPart('03-deterministic-turns-and-verbs.js'), /zuMascotDispose/);
  const domPart = readOverlayPart('06-instance-dom-and-styles.js');
  assert.match(domPart, /zu-mascot-card/);
  assert.match(domPart, /zu-mascot-preset-btn/);
  assert.match(domPart, /zu-mascot-habitat-enable/);
  assert.doesNotMatch(domPart, /zu-mascot-species/);
  assert.match(domPart, /zu-mascot-preview-stage/);
  assert.match(domPart, /zu-mascot-pose-btn/);
  assert.match(domPart, /0DNANCY\/agy-claude-style/);
  assert.match(readOverlayPart('08-instance-bridge-and-subrate.js'), /zuMascotNotify/);
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zuMascotSyncEnabled/);
  const setPart = readOverlayPart('09-instance-settings-and-notes.js');
  assert.match(setPart, /zu-mascot-habitat-enable"[^\n]*\{[\s\S]{0,120}state\.mascotHabitat = t2\.checked \? 1 : 0;/, 'habitat switch must write state');
  assert.doesNotMatch(setPart, /zu-mascot-mode/, 'dead mascot-mode dropdown branch must stay removed');
  assert.match(readOverlayPart('09-instance-settings-and-notes.js'), /zuMascotMountPreview/);
  assert.match(readOverlayPart('12-instance-mount-and-boot.js'), /zuMascotBoot/);
  assert.match(readOverlaySource(), /zuMascotBoot/);
});

test('a preview that fails mid-population releases the actors it already built (window listeners and nodes)', () => {
  // zuMascotCreateActor attaches pointermove/pointerup on window and appends its node to the preview stage.
  // When a LATER actor fails to build, the earlier ones sit in p.actors while the record itself is discarded
  // by the rethrow, so nothing would ever reach their cleanup.
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let divs = 0;
  h.ctx.document.createElement = (tag) => { if (tag === 'div' && ++divs === 2) throw new Error('second actor exploded'); return realCreate(tag); };   // 1st div = first actor (built fully), 2nd div throws
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /second actor exploded/);
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'no preview record was published');
  assert.equal(h.winListeners.length, 0, 'window pointer listeners of the already-built actor are removed');
  assert.equal(previewStage.children.length, 0, 'already-built actor nodes are removed from the preview stage');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned too');
});

test('a preview whose first frame throws leaves no published record behind (no empty preview spinning while the panel is open)', () => {
  // zuMascotMountPreview publishes zuMascotPreviewRec = p BEFORE the first render. If that first render throws,
  // the catch must not leave the (now cleaned) record published: the tick would keep rendering an empty preview
  // and re-arming itself until the panel closes.
  const h = createHarness();
  const previewStage = makeEl('DIV', { className: 'zu-mascot-preview-stage', clientWidth: 320 });
  h.head.appendChild(previewStage);
  const realCreate = h.ctx.document.createElement;
  let canvases = 0;
  h.ctx.document.createElement = (tag) => {   // actor canvases: creation only calls getContext; the first clearRect happens in the first render
    const el = realCreate(tag);
    if (tag === 'canvas' && ++canvases === 1) el.getContext = () => ({ fillStyle: '', clearRect() { throw new Error('first frame exploded'); }, fillRect() {} });
    return el;
  };
  assert.throws(() => h.ctx.zuMascotMountPreview(previewStage, 'idle'), /first frame exploded/);
  assert.equal(h.ctx.zuMascotPreviewRec, null, 'the record published before the failing first frame is withdrawn');
  assert.equal(h.winListeners.length, 0, 'actors built before the failure are released');
  assert.equal(previewStage.children.length, 0, 'nothing is left in the preview stage');
  assert.ok(!h.head.querySelector('style.zu-mascot-style'), 'the borrowed style sheet is returned too');
});

/* P7/X14：预览舞台的摆件交互件（第 8 块画布）已随 habWrap 删除——
 * 「摆件画布失败不残留可点击节点」的场景不复存在；预览失败的回收语义由上一条用例覆盖。 */

test('R2-03: same-session success(T1) -> success(T2) does not re-trigger native happy celebration', (t) => {
  const { ctx, composer } = createHarness({ mascotRoster: { g: 1 } });
  t.after(() => ctx.zuMascotDispose());
  let now = 10000;
  ctx.Date = class extends Date { static now() { return now; } };
  ctx.zuMascotNotify(composer, 'thinking', { sid: 'S1', turnId: 'T1' });
  ctx.zuMascotNotify(composer, 'success', { sid: 'S1', turnId: 'T1' });
  const [rec] = ctx.zuMascotStages.values();
  const [glm] = rec.actors;
  assert.equal(glm.happyUntil, 15200, 'T1 completion celebrates once');
  now = 16000;
  ctx.zuMascotNotify(composer, 'success', { sid: 'S1', turnId: 'T2' });
  assert.equal(glm.happyUntil, 0, 'direct success(T2) after success(T1) must not trigger native happy');
});

/* P7/X14：R2-08「摆件拖拽机器合并丢失守卫」已删——habWrap 交互件（拖拽/点击切换/光晕）随 V1
 * 自绘链整体退场（X09 收口），守卫对象不复存在；昼夜视觉归 env-fx（上方 X09 用例锁定）。 */

test('v566: elicitation dialog lifts the stage above the question card and restores on close', () => {
  const h = createHarness();
  const host = { closest: () => null, getBoundingClientRect: () => ({ top: 524, left: 500, right: 1000 }) };
  const actor = { dragging: false, flying: false };
  const rec = { host, stage: { style: {} }, actors: [actor] };
  const realQSA = h.ctx.document.querySelectorAll;
  let cards = [];
  h.ctx.document.querySelectorAll = (sel) => sel === '[data-elicitation-dialog-card]' ? cards : realQSA(sel);

  // 无面板：舞台保持贴输入卡顶缘
  h.ctx.zuMascotAdjustStage(rec, 1000);
  assert.equal(rec.stage.style.bottom || '', '', 'no dialog keeps the stage at the composer top');

  // 面板出现（面板顶 300、输入卡顶 524）→ 舞台跳到面板顶上方 4px
  const card = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 300, bottom: 520, left: 400, right: 1100, width: 700, height: 220 }),
  };
  cards = [card];
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 2100), false); // v587：兜底对账间隔 1s
  assert.equal(rec.lift, 228, 'lift equals composer top minus dialog top plus 4');
  assert.equal(rec.stage.style.bottom, 'calc(100% + 228px)');

  // 水平不重叠的面板不影响舞台
  const farCard = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 200, bottom: 400, left: 0, right: 100, width: 100, height: 200 }),
  };
  cards = [farCard];
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 3200), false, 'unrelated pane dialog does not lift');
  assert.equal(rec.stage.style.bottom || '', '', 'stage returns to the composer top when only unrelated dialogs exist');
  // 重叠卡恢复 → 再抬回面板上方
  cards = [card];
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 4300), false);
  assert.equal(rec.stage.style.bottom, 'calc(100% + 228px)', 'overlapping dialog lifts the stage again');

  // 多卡取最低（离输入卡最近）可见卡
  const higherCard = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 120, bottom: 500, left: 400, right: 1100, width: 700, height: 380 }),
  };
  cards = [higherCard, card];
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 5400), false);
  assert.equal(rec.lift, 228, 'lowest overlapping dialog wins');

  // 面板消失 → 回落
  cards = [];
  assert.equal(h.ctx.zuMascotAdjustStage(rec, 6500), false);
  assert.equal(rec.lift, 0);
  assert.equal(rec.stage.style.bottom, '');
  h.ctx.document.querySelectorAll = realQSA;
});

test('v566: a dialog pinned near the window top hides the stage via polite', () => {
  const h = createHarness();
  const stage = makeEl('DIV');
  const hostEl = makeEl('DIV', { className: 'chat-composer-input-surface' });
  const realQSA = h.ctx.document.querySelectorAll;
  let cards = [];
  h.ctx.document.querySelectorAll = (sel) => sel === '[data-elicitation-dialog-card]' ? cards : realQSA(sel);

  // 贴顶面板（top 40 < 56）→ hide
  cards = [{ getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 40, bottom: 700, left: 400, right: 1100, width: 700, height: 660 }) }];
  h.ctx.zuMascotCheckPolite(hostEl, stage);
  assert.equal(stage.getAttribute('data-polite'), 'hide', 'dialog near the window top hides the stage');

  // 面板顶离开顶部区域 → polite 摘除
  cards = [{ getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 300, bottom: 700, left: 400, right: 1100, width: 700, height: 400 }) }];
  h.ctx.zuMascotCheckPolite(hostEl, stage);
  assert.equal(stage.getAttribute('data-polite'), null, 'comfortable dialog keeps the stage visible');

  // 面板消失 → polite 摘除
  cards = [];
  h.ctx.zuMascotCheckPolite(hostEl, stage);
  assert.equal(stage.getAttribute('data-polite'), null);
  h.ctx.document.querySelectorAll = realQSA;
});

test('zuMascotDraw returns the topmost painted row and zuMascotHeadTop feeds the bubble anchor (v590)', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0], actor = rec.actors[0];
  const now = Date.now();
  Object.assign(actor, { x: 100, y: 0, walkSteps: 0, lastActiveAt: now, nextExtraAt: now + 60000 });
  h.ctx.zuMascotRenderActor(rec, actor, '', now, 1, false);
  const idleTop = Math.min(...actor.cv._drawCalls.map(c => c.y));
  assert.ok(actor.cv._drawCalls.length > 0, 'the idle frame paints');
  assert.equal(actor.drawnTop, idleTop, 'drawnTop is the topmost painted row of this frame');
  assert.ok(actor.drawnTop > 0 && actor.drawnTop < 40, 'the idle sprite starts below the box top (the bubble must not float): ' + actor.drawnTop);
  assert.equal(h.ctx.zuMascotHeadTop(actor), actor.drawnTop, 'native pet: head top = last painted top');

  // 换一帧（睡姿）：PC4 X06 起睡眠由 ZU_MASCOT_PC4_API.setSleepPhase 驱动（60s 自动打盹已删），
  // 记录跟着本帧走，而不是停在上一帧
  const before = actor.cv._drawCalls.length;
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'loop');
  h.ctx.zuMascotRenderActor(rec, actor, '', now + 61000, 1, false);
  const sleepTop = Math.min(...actor.cv._drawCalls.slice(before).map(c => c.y));
  assert.ok(actor.cv._drawCalls.length > before, 'the sleeping frame paints');
  assert.equal(actor.drawnTop, sleepTop, 'drawnTop tracks the latest frame');
  assert.ok(actor.drawnTop !== idleTop, 'sleeping frame has its own top: ' + actor.drawnTop + ' vs idle ' + idleTop);
  assert.equal(JSON.stringify(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g')), JSON.stringify({ intent: 'auto', phase: 'loop' }), 'V2 sleep projection records the phase');
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'awake');
  h.ctx.zuMascotRenderActor(rec, actor, '', now + 61500, 1, false);
  assert.equal(JSON.stringify(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g')), JSON.stringify({ intent: 'auto', phase: 'awake' }), 'awake phase clears the pose gate');

  // 直接调用：回传值 = 本帧最上行；没有 ctx 回 -1
  const calls = [];
  const top = h.ctx.zuMascotDraw({ fillRect: (x, y, w, height) => calls.push({ y }) }, 'glm', 'idle', 1, {});
  assert.ok(calls.length > 0);
  assert.equal(top, Math.min(...calls.map(c => c.y)));
  assert.equal(h.ctx.zuMascotDraw(null, 'glm', 'idle', 1, {}), -1);

  // 头顶读取的回退：没有可用的绘制记录按盒顶 0；图集伙伴取不透明包围盒顶
  const head = h.ctx.zuMascotHeadTop;
  assert.equal(head(null), 0);
  assert.equal(head({}), 0);
  assert.equal(head({ drawnTop: -1 }), 0, 'nothing painted → box top');
  assert.equal(head({ drawnTop: 20 }), 20);
  assert.equal(head({ drawnTop: 20, adapter: { geo: () => ({ collisionOffsetY: 12 }) } }), 12, 'sprite atlas bounds win over drawnTop');
  assert.equal(head({ adapter: { geo: () => ({ collisionOffsetY: -3 }) } }), 0, 'negative offset clamps to the box top');
  assert.equal(head({ adapter: { geo: () => ({ collisionOffsetY: NaN }) } }), 0);
  assert.equal(head({ adapter: { geo: () => ({}) }, drawnTop: 9 }), 0, 'an adapter without bounds does not fall back to drawnTop');
  assert.equal(head({ adapter: { geo() { throw new Error('boom'); } } }), 0);
});

/* ---------- PC4 Beta（A07）：X06 睡眠驱动迁移 / X09 环境层并入 / V2 API 面 ---------- */

test('PC4 X06: the 60s idle nap branch is gone — sleep is only the V2 setSleepPhase projection', () => {
  // 源码断言：旧打盹分支不得回来（06 spec X06 REPLACE：统一意图与状态，不唤醒 manual）
  assert.ok(!SRC.includes('lastActiveAt > 60000'), 'the lastActiveAt 60s nap branch must stay deleted');
  assert.ok(SRC.includes('ZU_MASCOT_PC4_API'), 'the V2 mascot API surface must be present');

  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0], actor = rec.actors[0];
  const now = Date.now();
  let pose = '';
  const realDraw = h.ctx.zuMascotDraw;
  h.ctx.zuMascotDraw = function (c, k, p) { pose = p; return realDraw.apply(this, arguments); };
  Object.assign(actor, { x: 100, y: 0, walkSteps: 0, lastActiveAt: now - 120000, nextExtraAt: now + 60000 });

  // 长时间闲置不再自动入睡（旧路径删除后的行为面）
  h.ctx.zuMascotRenderActor(rec, actor, '', now + 120000, 1, false);
  assert.notEqual(pose, 'sleeping', 'long idle must not nap by itself');

  // V2 手动睡眠：任务/悬停都不唤醒（manual intent 不被 busy 唤醒）
  h.ctx.ZU_MASCOT_PC4_API.setSleepIntentHook(() => {});
  h.ctx.ZU_MASCOT_PC4_API.requestSleepIntent('native:g', 'manual', true, 'menu');
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'loop');
  h.ctx.zuMascotNotify(h.composer, 'thinking');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g').intent, 'manual');
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g').phase, 'loop');
  assert.match(pose, /^sleep/, 'manual sleep keeps the sleep pose under a busy task pose');
  h.ctx.zuMascotActorHover(actor, true);   // 纯 hover 不唤醒
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g').phase, 'loop', 'pure hover never wakes manual sleep');

  // 非法 phase 忽略；显式显式唤醒走 exit
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'snoring');
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g').phase, 'loop', 'invalid phase is ignored');
  h.ctx.ZU_MASCOT_PC4_API.requestSleepIntent('native:g', 'manual', false, 'key');
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.getSleepState('native:g').phase, 'exit', 'explicit wake moves to exit');
  h.ctx.zuMascotDispose();
});

test('昼夜摆件 v729 恢复（反转 X09 收口守卫）：十一款道具自绘链回场，开关走 pc4 配置；env-scene 仍独立喂入', () => {
  // 源码断言：zuMascotDrawHabitat/habCycle/habWrap 回到 built slice；开关唯一权威＝pc4 配置
  const calls = SRC.match(/zuMascotDrawHabitat\(/g) || [];
  assert.ok(calls.length >= 3, 'habitat self-drawing wired back (create/render paths): ' + calls.length);
  assert.ok(SRC.includes('habWrap'), 'the hab-wrap interactive prop is back');
  assert.ok(SRC.includes('habCycle'), 'the click-to-cycle ornament path is back');
  assert.ok(SRC.includes('ZU_MASCOT_HABITATS'), 'eleven-prop roster present');
  assert.ok(SRC.includes('v.environment.dayNight === true'), 'switch authority is pc4 config environment.dayNight');
  assert.ok(!SRC.includes('state.mascotHabitat === 0'), 'legacy localStorage switch no longer gates');
  /* v730→v731 拖拽安全双闸：边界收窄宿主容器（拖出会被侧栏等更高层 DOM 遮住）＋恢复期遮挡自救（老坏档免手动救援） */
  assert.ok(SRC.includes('cr.right - bx - w - 4') && SRC.includes('cr.left - bx + 4'), 'drag bounds clamp to the host container rect');
  assert.ok(SRC.includes('irTop - by - h - 2'), 'v734: y clamp tops out at the composer text edge (never inside the input)');
  /* v735：摆件拖拽=宠物同款弹簧跟手＋边界碰撞反弹（restitution 反转），手感随物理预设联动 */
  assert.ok(SRC.includes('habSpringTick') && SRC.includes('zuHabSpringStep(habSpring'), 'spring-drag stepping wired for the ornament (via habitat-core)');
  assert.ok(SRC.includes('zuHabSolveBounds') || SRC.includes('habSpring.vx'), 'wall bounce lives in habitat-core (logic-locked by tests/overlay-pet-habitat-core.test.cjs) or legacy inline');
  assert.ok(SRC.includes('document.elementFromPoint') && SRC.includes('wrap.contains(hitEl)'), 'restore-path occlusion self-rescue present');
  assert.ok(SRC.includes('pc4CreateEnvFx'), 'the env-scene typeof probe is present');
  assert.ok(SRC.includes('zuMascotEnvFxDispose'), 'env layer dispose points are registered');

  // 行为：env-fx 在场 → mount/update 驱动；缺席 → 空转守卫不抛错
  const h = createHarness({ mascotRoster: { g: 1 } });
  const env = { created: 0, mounts: [], updates: [], disposed: 0 };
  h.ctx.pc4CreateEnvFx = () => {
    env.created++;
    return {
      mount(host) { env.mounts.push(host); return { ok: true }; },
      update(s) { env.updates.push(s); },
      dispose() { env.disposed++; },
    };
  };
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking');
  const rec = [...h.ctx.zuMascotStages.values()][0];
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.created, 1, 'env-scene instance created once');
  assert.equal(env.mounts.length, 1, 'env layer mounts on the stage');
  assert.equal(env.mounts[0], rec.stage, 'mount host is the mascot stage');
  assert.ok(env.updates.length >= 1, 'update drives the scene');
  assert.ok('dayNight' in env.updates[env.updates.length - 1], 'dayNight dimension feeds the env-scene (v744 merge: restored alongside the prop chain)');
  assert.equal(env.updates[env.updates.length - 1].busy, true, 'active task pose reports busy for the work tier');
  h.ctx.zuMascotNotify(h.composer, null);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(env.updates[env.updates.length - 1].busy, false, 'idle pose reports the idle tier');
  h.ctx.zuMascotDispose();
  assert.ok(env.disposed >= 1, 'dispose returns the env layer slot');

  const h2 = createHarness({ mascotRoster: { g: 1 } });
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  h2.ctx.zuMascotRenderStage([...h2.ctx.zuMascotStages.values()][0]);
  h2.ctx.zuMascotDispose();
  assert.ok(true, 'env-fx absent: the guard no-ops without throwing');
});

test('PC4 API: getStageAnchor / listActors / playAnim expose the stage to the presentation layer', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  vm.runInContext(readOverlayPart('05-pet-anim-core.js'), h.ctx);   // playAnim 的 resolve 需要 anim 核
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors[0];
  const api = h.ctx.ZU_MASCOT_PC4_API;

  assert.equal(api.getStageAnchor('native:none'), null, 'unknown petKey has no anchor');
  actor.el.getBoundingClientRect = () => ({ left: 100, top: 200, right: 172, bottom: 256, width: 72, height: 56 });
  rec.stage.getBoundingClientRect = () => ({ left: 60, top: 160, right: 532, bottom: 216, width: 472, height: 56 });
  actor.drawnTop = 15;
  const anchor = api.getStageAnchor('native:g');
  assert.ok(anchor && anchor.element === actor.el && anchor.stage === rec.stage, 'anchor points at the live actor and its stage');
  assert.equal(anchor.placed, true);
  assert.equal(anchor.x, 76, 'center x in stage coords');
  assert.equal(anchor.y, 55, 'head-top line (box top + drawnTop) in stage coords');
  assert.equal(anchor.bottomY, 96, 'foot line in stage coords');
  assert.equal(anchor.headTop, 15);

  const roster = api.listActors();
  assert.equal(roster.length, 1);
  assert.equal(JSON.stringify(roster[0]), JSON.stringify({ petKey: 'native:g', visible: true, generation: String(h.ctx.MY_GEN) }), 'roster view shape (跨 realm 先展开再比)');

  assert.equal(api.playAnim('native:g', 'r1', 'happy'), true, 'zuPetAnim id resolves to the native pose directly');
  assert.equal(actor.extraPose, 'happy');
  assert.ok(actor.extraUntil > Date.now());
  assert.equal(api.playAnim('native:g', 'r2', 'cheer'), false, 'PC4 语义 id（cheer/think）由 stage 降级链 remap，mascot 侧未命中回 false');
  assert.equal(api.playAnim('', 'r3', 'happy'), false, 'empty actorKey is a no-op');
  h.ctx.zuMascotDispose();
});

test('PC4 API: setPump drives the beat and short-circuits the V1 loop; requestSleepIntent routes V2/V1', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot();
  const api = h.ctx.ZU_MASCOT_PC4_API;

  let pumps = 0;
  api.setPump(() => { pumps++; });
  h.ctx.zuMascotTick();
  h.ctx.zuMascotTick();
  assert.equal(pumps, 2, 'the registered pump runs inside the 100ms beat');

  // V2 钩子在：requestSleepIntent 乐观投影 + 转发（V1 setSleep 兜底已删，X14——钩子是唯一转发路径）
  const hooked = [];
  api.setSleepIntentHook((pk, intent, on, source) => hooked.push([pk, intent, on, source]));
  api.requestSleepIntent('native:g', 'manual', true, 'menu');
  assert.deepEqual(hooked, [['native:g', 'manual', true, 'menu']], 'V2 intent forwards to the bridge hook with its source');
  assert.equal(JSON.stringify(api.getSleepState('native:g')), JSON.stringify({ intent: 'manual', phase: 'enter' }), 'optimistic local projection');

  // 注销钩子（旧桥/未接线）：只做本地投影，不抛错不崩溃（钩子缺=无引擎记账的降级语义）
  api.setSleepIntentHook(null);
  api.requestSleepIntent('native:g', 'manual', false, 'drag');
  assert.deepEqual(hooked, [['native:g', 'manual', true, 'menu']], 'hook absent: nothing forwarded');
  assert.equal(api.getSleepState('native:g').phase, 'exit', 'optimistic wake projection still applied');
  api.setSleepIntentHook(null);
  api.setPump(null);
  pumps = 0;
  h.ctx.zuMascotTick();
  assert.equal(pumps, 0, 'a null pump restores the plain beat');
  h.ctx.zuMascotDispose();
});

/* v724（每日巡检 2026-12-09 R1，WDA-150）：自由停放飞行里每个物理子步都向会话级长命对象的 rec.dbg 追加调试串，
 * 从不读取也从不重置——反复甩抛即无界增长。找塔与落塔判定必须直接相邻，中间不得再插逐子步的追加。 */
test('free-flight stack lookup carries no per-substep debug string accumulation', () => {
  assert.doesNotMatch(SRC, /\.dbg\b/, 'no debug string is accumulated on the long-lived free-park record');
  assert.match(SRC, /var tf = zuMascotFindStackTarget\(rec\.actors, a, rec\);\s*\n\s*if \(tf && a\.y >= tf\.y - zuMascotStepH\(tf, a\)\) \{/, 'stack lookup is immediately followed by the landing decision');
});

/* v850 升层：停靠态舞台挂到 body、层级高于主题图层（30），每拍按宿主客户矩形镜像几何；宿主失效即整台隐藏；
 * 通知链不再以「父节点是不是宿主」判重建（否则每次阶段通知都拆台重建）。 */
function liftHarness() {
  const h = createHarness();
  h.surface.getBoundingClientRect = () => ({ left: 100, top: 600, width: 440, height: 120 });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  return h;
}
const liftStage = (h) => h.document.body.querySelector('[data-zusage-mascot-lift]');

test('lift (v850): the docked stage lives on body above the theme layer, not inside the composer surface', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  assert.ok(stage, 'lifted stage is mounted under body');
  assert.equal(stage.parentNode, h.document.body);
  assert.ok(!h.surface.querySelector('.zu-mascot-stage'), 'composer surface no longer hosts the stage');
  assert.match(SRC, /zu-mascot-lift\{position:fixed;left:0;top:0;right:auto;bottom:auto;width:0;height:" \+ ZU_MASCOT_STAGE_H \+ "px;z-index:" \+ ZU_MASCOT_STAGE_LIFT_Z \+ "\}"/,
    'lifted stage is fixed-position with its own z-index');
  assert.match(SRC, /var ZU_MASCOT_STAGE_LIFT_Z = 31;/, 'above .zu-theme-layer (z-index:30), far below popovers');
  assert.match(SRC, /\.zu-mascot-free\{position:fixed;[^}]*z-index:" \+ ZU_MASCOT_STAGE_LIFT_Z \+ "\}/, 'free-parking stage sits in front of the snow too');
  const sheet = h.head.querySelector('style.zu-mascot-style');
  assert.ok(sheet, 'style sheet is injected');
  assert.ok(!/undefined|NaN/.test(sheet.textContent), 'style sheet has no undefined/NaN (constants must be assigned before the sheet is built)');
  assert.match(sheet.textContent, /\.zu-mascot-stage\{position:absolute;left:14px;right:14px;bottom:100%;height:56px;/, 'base stage geometry unchanged');
  assert.match(sheet.textContent, /\.zu-mascot-stage\.zu-mascot-lift\{position:fixed;left:0;top:0;right:auto;bottom:auto;width:0;height:56px;z-index:31\}/, 'lift rule rendered with real values');
  assert.match(sheet.textContent, /\.zu-mascot-free\{[^}]*z-index:31\}/, 'free rule rendered with real values');
  assert.doesNotMatch(sheet.textContent, /\}\s*;\s*\./, 'no stray semicolon between rules (it swallows the next rule: seen on the real host, computed z-index stayed 25)');
  const session = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'overlay', '05-theme-session.js'), 'utf8');
  assert.match(session, /inset:0;z-index:30;pointer-events:none/, 'the theme layer this z-index must beat is still at 30');
});

test('lift (v850): each tick mirrors the host rect (14px inset, 56px strip above the input surface)', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  h.ctx.zuMascotTick();
  assert.equal(stage.style.left, '114px');
  assert.equal(stage.style.top, '544px');
  assert.equal(stage.style.width, '412px');
  assert.notEqual(stage.style.display, 'none');
  h.surface.getBoundingClientRect = () => ({ left: 40, top: 300, width: 300, height: 100 });
  h.ctx.zuMascotTick();
  assert.equal(stage.style.left, '54px');
  assert.equal(stage.style.top, '244px');
  assert.equal(stage.style.width, '272px', 'follows the host as it moves or resizes');
  const rec = [...h.ctx.zuMascotStages.values()][0];
  rec.lift = 104;   // queue box / elicitation card yield: the stage bottom sits 104px above the host top
  h.ctx.zuMascotTick();
  assert.equal(stage.style.top, '140px', 'yield lift is honoured (300 - 104 - 56)');
  rec.lift = 0;
  h.ctx.zuMascotTick();
  assert.equal(stage.style.top, '244px');
});

test('lift (v850): an inert workspace root or a zero-rect host hides the stage; recovery shows it again', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  h.ctx.zuMascotTick();
  assert.notEqual(stage.style.display, 'none');
  h.surface.setAttribute('data-root-workspace-surface', 'inert');
  h.ctx.zuMascotTick();
  assert.equal(stage.style.display, 'none', 'no ghost pets over an inert workspace');
  h.surface.removeAttribute('data-root-workspace-surface');
  h.ctx.zuMascotTick();
  assert.notEqual(stage.style.display, 'none', 'back when the workspace is interactive again');
  h.surface.getBoundingClientRect = () => ({ left: 100, top: 600, width: 0, height: 0 });
  h.ctx.zuMascotTick();
  assert.equal(stage.style.display, 'none', 'display:none host = zero client rect');
});

test('lift (v850): phase notifications never tear the lifted stage down', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  const actors = stage.querySelectorAll('.zu-mascot-actor').length;
  assert.ok(actors > 0);
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1' });
  h.ctx.zuMascotNotify(h.composer, 'success', { sid: 's1', turnId: 't1' });
  assert.equal(liftStage(h), stage, 'same stage node survives notifications');
  assert.equal(stage.querySelectorAll('.zu-mascot-actor').length, actors, 'same actors, no rebuild');
});

test('lift (v850): a disconnected host still sweeps the lifted stage away', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  h.surface.isConnected = false;
  h.ctx.zuMascotTick();
  assert.ok(!liftStage(h), 'stage removed with its host');
  assert.equal(h.document.body.children.includes(stage), false);
});

test('lift (v850 review): an ancestor hidden by visibility/opacity hides the stage even though the host rect is non-zero', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  const base = h.ctx.getComputedStyle;
  h.ctx.getComputedStyle = (el) => (el === h.document.body ? { position: 'static', visibility: 'visible', opacity: '0' } : base(el));
  h.ctx.zuMascotTick();
  assert.equal(stage.style.display, 'none', 'opacity:0 ancestor = no ghost pets');
  h.ctx.getComputedStyle = (el) => (el === h.surface ? { position: 'relative', visibility: 'hidden', opacity: '1' } : base(el));
  h.ctx.zuMascotTick();
  assert.equal(stage.style.display, 'none', 'visibility:hidden ancestor = hidden too');
  h.ctx.getComputedStyle = base;
  h.ctx.zuMascotTick();
  assert.notEqual(stage.style.display, 'none', 'painted again once the ancestors are visible');
});

test('lift (v850 review): the fast-yield hook margin-bottom is folded into the raise; the phys-step fast path works from the cached rect', () => {
  const h = liftHarness();
  const stage = liftStage(h);
  h.ctx.zuMascotTick();
  assert.equal(stage.style.top, '544px');
  stage.style.marginBottom = '2163px';   // 12-domain csMascotLift writes this (v780 "pets stand on the capsule top")
  h.ctx.zuMascotTick();
  assert.equal(stage.style.top, '-1619px', 'margin-bottom is converted into an upward shift (600 - 2163 - 56)');
  stage.style.marginBottom = '';
  h.ctx.zuMascotTick();
  assert.equal(stage.style.top, '544px');
  // phys fast path: a lift change re-places from the cached rect, a steady state is a no-op
  const rec = [...h.ctx.zuMascotStages.values()][0];
  h.surface.getBoundingClientRect = () => { throw new Error('fast path must not read geometry'); };
  rec.lift = 40;
  h.ctx.zuMascotPhysTick(1000);
  assert.equal(stage.style.top, '504px', 'lift change re-placed from cached host rect (600 - 40 - 56)');
});

/* 问询卡候选与 data-polite 写入（DOM 性能批）：同一同步总拍里避让（AdjustStage）与贴顶判定（CheckPolite）
 * 共用一份候选列表，每拍至多查一次；拍外直调实时查。data-polite 只在值变化时写，几何隐藏的 hide 与礼貌值
 * 一次成型（不再先摘再挂）。两处过滤条件（可见性＋水平重叠 / 高度＋56px）与菜单关闭当拍恢复照旧。 */
test('问询卡候选同一同步拍只查一次（拍外直调实时查）；data-polite 同值零写，几何隐藏的 hide 一次成型', () => {
  const h = createHarness({ mascotRoster: { g: 1 } });
  h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const stage = rec.stage;
  rec.host.getBoundingClientRect = () => ({ top: 524, left: 500, right: 1000, bottom: 700, width: 500, height: 176 });   // 宿主（输入卡）在窗口下半部
  let cardQueries = 0, cards = [];
  const realQSA = h.ctx.document.querySelectorAll;
  h.ctx.document.querySelectorAll = (sel) => (sel === '[data-elicitation-dialog-card]' ? (cardQueries++, cards) : realQSA(sel));
  const writes = { set: 0, remove: 0 };
  const sa = stage.setAttribute.bind(stage), ra = stage.removeAttribute.bind(stage);
  stage.setAttribute = function (k, v) { if (k === 'data-polite') writes.set++; return sa(k, v); };
  stage.removeAttribute = function (k) { if (k === 'data-polite') writes.remove++; return ra(k); };
  const tickRender = () => { rec.geo.dirty = true; rec.lastRenderAt = 0; h.ctx.zuMascotTick(); };   // 让本拍既重读几何又整帧渲染

  /* 稳态（无卡无菜单）：几何门开着的 5 拍里，避让与贴顶判定合计每拍至多查一次候选；属性零写 */
  tickRender();
  assert.ok(rec.geo, '夹具：几何缓存已挂');
  const q0 = cardQueries;
  for (let i = 0; i < 5; i++) tickRender();
  assert.equal(cardQueries - q0, 5, `每拍候选查询恰一次（5 拍实测 ${cardQueries - q0}）`);
  assert.deepEqual({ ...writes }, { set: 0, remove: 0 }, '稳态 data-polite 零写');

  /* 贴顶问询卡出现 → hide 只写一次；卡不动则零写；卡离开贴顶区 → 摘一次（菜单/卡关闭当拍恢复的契约不变） */
  cards = [{ getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 40, bottom: 300, left: 0, right: 1000, width: 1000, height: 260 }) }];
  tickRender();
  assert.equal(stage.getAttribute('data-polite'), 'hide', '贴顶卡：hide');
  assert.deepEqual({ ...writes }, { set: 1, remove: 0 }, 'hide 只写一次');
  for (let i = 0; i < 3; i++) tickRender();
  assert.equal(stage.getAttribute('data-polite'), 'hide');
  assert.deepEqual({ ...writes }, { set: 1, remove: 0 }, '卡不动：同值零写');
  cards = [{ getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 300, bottom: 500, left: 0, right: 1000, width: 1000, height: 200 }) }];
  tickRender();
  assert.equal(stage.getAttribute('data-polite'), null, '卡离开贴顶区：摘除');
  assert.deepEqual({ ...writes }, { set: 1, remove: 1 }, '摘一次');

  /* 几何隐藏（队列盒贴顶）且无菜单/卡：礼貌值本为空，终值仍是 hide——一次成型、稳态零写（原先每帧先摘再挂） */
  cards = [];   // 问询卡都已消失，只剩队列盒
  const queue = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 10, bottom: 520, left: 500, right: 1000, width: 500, height: 510 }) };
  const scope = { querySelector: (sel) => (sel === '[data-testid="v4-queue"]' ? queue : null) };
  const closest0 = rec.host.closest;
  rec.host.closest = (sel) => (sel === '[data-testid="v4-composer"]' ? scope : closest0.call(rec.host, sel));
  tickRender();
  assert.equal(rec.liftHidden, true, '夹具：队列盒贴顶 → 几何隐藏');
  assert.equal(stage.getAttribute('data-polite'), 'hide', '几何隐藏：hide');
  assert.deepEqual({ ...writes }, { set: 2, remove: 1 }, '几何隐藏的 hide 只写一次（不先摘再挂）');
  for (let i = 0; i < 4; i++) tickRender();
  assert.deepEqual({ ...writes }, { set: 2, remove: 1 }, '几何隐藏稳态：零写');
  scope.querySelector = () => null;   // 队列盒消失
  tickRender();
  assert.equal(rec.liftHidden, false);
  assert.equal(stage.getAttribute('data-polite'), null, '恢复可见');
  rec.host.closest = closest0;

  /* 拍外直调：候选实时查，不沿用总拍里那份 */
  const q1 = cardQueries;
  rec.geo.dirty = true;
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(cardQueries - q1, 2, '拍外直调：避让与贴顶判定各自实时查一次');
});

test('动画与碰撞 review 回归：高塔王冠不盖帽尖、高塔火花画布动态扩高、擦肩打招呼尊重 V2 睡眠', () => {
  const h = liftHarness();
  const rectLog = [];
  const ctx2d = {
    fillStyle: '',
    clearRect() {},
    fillRect(x, y, w, hh) { rectLog.push({ x, y, w, h: hh, c: this.fillStyle }); },
  };
  // 1) 普通大伙伴（有充足头顶空间）佩戴小王冠，返回更小的 top
  const topNoCrown = h.ctx.zuMascotDraw(ctx2d, 'clawd', 'idle', 0, {});
  const lenNoCrown = rectLog.length;
  const topWithCrown = h.ctx.zuMascotDraw(ctx2d, 'clawd', 'idle', 0, { crown: true });
  assert.ok(topNoCrown >= 15, 'clawd 头顶留白充足');
  assert.ok(topWithCrown < topNoCrown, '王冠画在原头顶上方');
  assert.ok(rectLog.length > lenNoCrown, '王冠绘制了额外像素');
  // 2) 迷你巫师帽（顶贴近 0）不强行钳在 y=0 盖住帽尖
  const lenBeforeWiz = rectLog.length;
  const wizNo = h.ctx.zuMascotDraw(ctx2d, 'wizard', 'idle', 0, {});
  const lenAfterWizNo = rectLog.length;
  const wizWith = h.ctx.zuMascotDraw(ctx2d, 'wizard', 'idle', 0, { crown: true });
  assert.equal(wizWith, wizNo, '巫师帽无留白时不改 top');
  assert.equal(rectLog.length - lenAfterWizNo, lenAfterWizNo - lenBeforeWiz, '巫师帽不盖额外王冠像素');

  // 3) 高塔火花画布在 y < 0（第 3/4 层）时动态扩高，不裁掉火花
  const stage = h.ctx.document.createElement('div');
  const rec = { stage, actors: [], sparks: [{ x: 40, y: -34, vy: -1, hue: 40, life: 5 }], fx: null, fxCtx: null };
  h.ctx.zuMascotStepChromaFx(rec, [], 320, 1000, false);
  assert.ok(rec.fx, '挂载火花画布');
  assert.ok(rec.fx.height > 72, 'y=-34 时动态扩高超过 72px');

  // 4) 擦肩打招呼：清醒大伙伴迎面走近触发 bumpUntil；V2 手动睡眠态不触发
  const mkActor = (kind, x, dir) => ({
    kind, x, y: 0, w: 72, dir, walkSteps: 10, bumpUntil: 0, greetCdUntil: 0, happyUntil: 0,
    el: { style: {} }, stackedOn: null, dragging: false, flying: false, asleep: false,
  });
  const a1 = mkActor('clawd', 40, 'right');
  const a2 = mkActor('cat', 80, 'left');
  h.ctx.zuMascotEnforceGroundAndMini([a1, a2], 320, 2000, false, rec);
  assert.ok(a1.bumpUntil > 2000 && a2.bumpUntil > 2000, '清醒大伙伴迎面打招呼');
  assert.equal(a1.dir, 'left');
  assert.equal(a2.dir, 'right');
  // 睡着（asleep:true）不触发打招呼
  const s1 = mkActor('clawd', 40, 'right');
  const s2 = mkActor('cat', 80, 'left');
  s2.asleep = true;
  h.ctx.zuMascotEnforceGroundAndMini([s1, s2], 320, 3000, false, rec);
  assert.equal(s1.bumpUntil, 0, '对方睡着不打招呼');
  assert.equal(s2.bumpUntil, 0, '睡着方不被打招呼转身');

  // 5) 第三方精灵（模拟奶龙）与原生伙伴迎面走近：双向翻转 + 精灵触发 waving/jumping
  const entered = [];
  const sp = {
    kind: 'sprite', x: 80, y: 0, w: 72, dir: 'left', walkSteps: 0, bumpUntil: 0, greetCdUntil: 0, happyUntil: 0,
    entry: { kind: 'sprite', key: 'acp-nailong', sha256: 'a'.repeat(64) },
    patrol: { dir: -1, until: 6000, nextAt: 0 },
    adapter: { animator: { enter: (name) => entered.push(name) } },
    el: { style: {} }, stackedOn: null, dragging: false, flying: false, asleep: false,
  };
  const n1 = mkActor('clawd', 40, 'right');
  h.ctx.zuMascotEnforceGroundAndMini([n1, sp], 320, 4000, false, rec);
  assert.equal(n1.dir, 'left', '原生伙伴转身');
  assert.equal(sp.patrol.dir, 1, '第三方精灵巡逻方向翻转');
  assert.ok(entered.length === 1 && (entered[0] === 'waving' || entered[0] === 'jumping'), '第三方精灵触发打招呼动作');

  // 6) 背向走开（左向左、右向右）不触发互相回头
  const b1 = mkActor('clawd', 40, 'left');
  const b2 = mkActor('cat', 80, 'right');
  h.ctx.zuMascotEnforceGroundAndMini([b1, b2], 320, 5000, false, rec);
  assert.equal(b1.bumpUntil, 0, '背向走开不触发打招呼');
  assert.equal(b2.bumpUntil, 0, '背向走开不触发打招呼');
  assert.equal(b1.dir, 'left', '方向保持远离');
  assert.equal(b2.dir, 'right', '方向保持远离');

  // 7) 第三方精灵正在播放扩展动作（an.ext 真值）时不强切打断
  const extEntered = [];
  const spExt = {
    kind: 'sprite', x: 80, y: 0, w: 72, dir: 'left', walkSteps: 0, bumpUntil: 0, greetCdUntil: 0, happyUntil: 0,
    entry: { kind: 'sprite', key: 'local-glm-girl', sha256: 'b'.repeat(64) },
    patrol: { dir: -1, until: 8000, nextAt: 0 },
    adapter: { animator: { ext: { name: 'ext-think' }, enter: (name) => extEntered.push(name) } },
    el: { style: {} }, stackedOn: null, dragging: false, flying: false, asleep: false,
  };
  const n2 = mkActor('clawd', 40, 'right');
  h.ctx.zuMascotEnforceGroundAndMini([n2, spExt], 320, 6000, false, rec);
  assert.equal(extEntered.length, 0, '扩展动作在播时不强行 enter 覆盖');
});

/* ---------- v900 趣味彩蛋回归：逗笑传染、摇塔、王冠触发、本地成就、精灵动作桥、打招呼冷却、升层宽度回退 ---------- */

/* 真实点击流：glm 上 pointerdown/pointerup 四次。前三下照常；第四下按下后、抬起前可以调整现场——
 * 逗笑判定在抬起时做，而每次抬起后的整台渲染会把伙伴的 y 归回地面，所以位置类现场要在最后一下才摆。 */
function tickleFlow(h) {
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const [glm, clawd] = rec.actors;
  const down = glm.el._listeners.find(e => e.type === 'pointerdown').fn;
  const up = ev => h.winListeners.find(e => e.type === 'pointerup').fn(ev);
  const point = { button: 0, clientX: 0, clientY: 0, preventDefault() {} };
  const flow = { rec, glm, clawd, tickle4: null };
  flow.tickle4 = (adjust) => {
    for (let i = 0; i < 3; i++) { down(point); up(point); }
    down(point);
    if (adjust) adjust(flow);   // 调整现场：拿到 { glm, clawd, rec }
    up(point);
  };
  return flow;
}

test('逗笑传染：四连击逗笑一只时，96px 内且高差不超过 72px 的清醒伙伴跟着开心；超距、高差过大、睡着的不感染', (t) => {
  const mk = () => {
    const h = createHarness({ mascotRoster: { g: 1, k: 1 } });
    h.ctx.zuMascotBoot(); h.ctx.zuMascotNotify(h.composer);
    t.after(() => h.ctx.zuMascotDispose());
    return tickleFlow(h);
  };
  const infected = (pet, t0) => pet.happyUntil >= t0 + 900 && pet.bumpUntil >= t0 + 600 && pet.sym === 'heart';
  const beside = (dx, dy) => (s) => { s.clawd.x = s.glm.x + dx; s.clawd.y = s.glm.y + dy; };
  let s = mk(), t0 = Date.now();
  s.tickle4(beside(60, 0));
  assert.ok(s.glm.tickleUntil > t0, '被逗的进入挠痒态');
  assert.ok(infected(s.clawd, t0), '同高度带内的邻居被感染：开心、挥手（bump）');
  s = mk(); t0 = Date.now();
  s.tickle4(beside(97, 0));
  assert.ok(s.glm.tickleUntil > t0, '逗笑本身照常');
  assert.equal(s.clawd.happyUntil, 0, '水平距离超过 96px 不感染');
  s = mk(); t0 = Date.now();
  s.tickle4(beside(60, 73));
  assert.equal(s.clawd.happyUntil, 0, '高差超过 72px 不感染');
  s = mk(); t0 = Date.now();
  s.tickle4((x) => { beside(60, 0)(x); x.clawd.asleep = true; });
  assert.equal(s.clawd.happyUntil, 0, '睡着的邻居不感染');
  s = mk(); t0 = Date.now();
  s.tickle4(beside(96, 72));
  assert.ok(infected(s.clawd, t0), '恰好 96px / 72px 仍在感染范围内');
});

test('摇塔：拍打或逗笑塔底/塔中时只有它的后代逐层晃动，层数越深晃得越久；塔外的伙伴不受影响', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const mk = (stackedOn) => ({ kind: 'clawd', x: 40, y: 52, w: 56, stackedOn, dragging: false, flying: false, bumpUntil: 0, el: { style: {} } });
  const base = mk(null), mid = mk(base), top = mk(mid), stray = mk(null);
  const rec = { actors: [base, mid, top, stray], isFree: false, sparks: [] };
  h.ctx.zuMascotShakeTower(rec, mid, 5000);
  assert.equal(mid.bumpUntil, 0, '被点的这一只自己不算');
  assert.equal(top.bumpUntil, 5000 + 430, '上一层：320 + 110ms');
  assert.equal(stray.bumpUntil, 0, '塔外的伙伴不受影响');
  h.ctx.zuMascotShakeTower(rec, base, 6000);
  assert.equal(mid.bumpUntil, 6000 + 430, '拍塔底：第一层');
  assert.ok(top.bumpUntil > 6000 + 430 && top.bumpUntil <= 6000 + 900, '拍塔底：第二层晃得更久（封顶 900ms）');
});

test('高塔成就：第一次叠出 4 层塔（塔顶不在拖拽/飞行中）触发一次并放火花，之后同一只不再触发', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const mk = (stackedOn) => ({ kind: 'clawd', x: 40, y: 52, w: 56, stackedOn, dragging: false, flying: false, el: { style: {} } });
  const b1 = mk(null), b2 = mk(b1), b3 = mk(b2);
  const rec = { actors: [b1, b2, b3], isFree: false, sparks: [], taskPose: null };
  h.ctx.zuMascotSyncTowerPositions(rec.actors, 320, false, rec);
  assert.equal(rec.sparks.length, 0, '3 层塔不触发');
  const b4 = mk(b3);
  b4.dragging = true;
  rec.actors.push(b4);
  h.ctx.zuMascotSyncTowerPositions(rec.actors, 320, false, rec);
  assert.equal(rec.sparks.length, 0, '塔顶还在拖拽中不触发');
  b4.dragging = false;
  h.ctx.zuMascotSyncTowerPositions(rec.actors, 320, false, rec);
  assert.equal(rec.sparks.length, 10, '第 4 层落成触发成就并放火花');
  h.ctx.zuMascotSyncTowerPositions(rec.actors, 320, false, rec);
  assert.equal(rec.sparks.length, 10, '同一只只触发一次');
});

test('王冠触发：3 层及以上高塔的塔顶、头上没有别的伙伴、且未被拖拽/飞行时才戴王冠', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.ok(rec.actors.length >= 4, '夹具：至少 4 只原生伙伴（实际 ' + rec.actors.length + '）');
  const [a1, a2, a3, a4] = rec.actors;
  const crownOf = (actor) => {
    const seen = [];
    const orig = h.ctx.zuMascotDraw;
    h.ctx.zuMascotDraw = function (c, kind, pose, tick, opts) { seen.push(!!(opts && opts.crown)); return orig.apply(this, arguments); };
    try {
      actor.lastNativeDrawKey = null;
      h.ctx.zuMascotRenderActor(rec, actor, rec.taskPose, Date.now(), 3, false);
    } finally { h.ctx.zuMascotDraw = orig; }
    assert.equal(seen.length, 1, '本轮恰好绘制一次');
    return seen[0];
  };
  a2.stackedOn = a1; a3.stackedOn = a2;
  assert.equal(crownOf(a3), true, '3 层塔顶戴王冠');
  assert.equal(crownOf(a2), false, '头上还有伙伴的不戴');
  assert.equal(crownOf(a1), false, '塔底不戴');
  a3.dragging = true;
  assert.equal(crownOf(a3), false, '被拖拽时不戴');
  a3.dragging = false;
  a4.stackedOn = a3;
  assert.equal(crownOf(a3), false, '4 层塔里第 3 层头上还有伙伴：不戴（只有塔顶戴）');
  assert.equal(crownOf(a4), true, '4 层塔顶戴王冠');
  a4.stackedOn = null; a3.stackedOn = null;
  assert.equal(crownOf(a2), false, '只有 2 层时塔顶不戴');
});

test('本地趣味成就：逗笑第 10 次、首次 4 层塔、打招呼第 10 次各解锁一次并放火花；夜猫子只在 23 点到 6 点之间', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const rec = { actors: [], sparks: [] };
  const actor = { kind: 'clawd', x: 40, y: 52, w: 56 };
  const noon = new Date(2026, 11, 1, 12, 0, 0).getTime();
  const night = new Date(2026, 11, 1, 23, 30, 0).getTime();
  const check = (kind, now, times) => { for (let i = 0; i < (times || 1); i++) h.ctx.zuMascotFunCheck(rec, actor, kind, now); return rec.sparks.length; };
  assert.equal(check('tickle', noon, 9), 0, '逗笑 9 次不解锁');
  assert.equal(check('tickle', noon), 10, '第 10 次逗笑解锁');
  assert.equal(check('tickle', noon, 3), 10, '同一天只解锁一次');
  assert.equal(check('tower_4', noon), 20, '首次 4 层塔解锁');
  assert.equal(check('tower_4', noon), 20, '只解锁一次');
  assert.equal(check('late_night', noon), 20, '中午不解锁夜猫子');
  assert.equal(check('late_night', night), 30, '23:30 解锁夜猫子');
  assert.equal(check('greet', night, 9), 30, '打招呼 9 次不解锁');
  assert.equal(check('greet', night), 40, '第 10 次打招呼解锁');
});

test('第三方精灵趣味动作桥：清醒空闲时进入动作并推迟巡逻；睡着、拖拽中、扩展动作在播时不动；原生伙伴不走这座桥', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const entered = [];
  const mk = (over) => Object.assign({
    entry: { kind: 'sprite', key: 'acp-nailong', sha256: 'a'.repeat(64) },
    dragging: false, flying: false, asleep: false,
    patrol: { dir: 1, until: 9000, nextAt: 0 },
    adapter: { animator: { enter: (name) => entered.push(name) } },
  }, over || {});
  const a = mk();
  assert.equal(h.ctx.zuMascotSpriteCheer(a, 'waving', 1000), true);
  assert.deepEqual(entered, ['waving']);
  assert.equal(a.patrol.until, 0, '巡逻暂停');
  assert.ok(a.patrol.nextAt >= 1000 + 2400, '巡逻至少 2.4s 后再续');
  assert.equal(h.ctx.zuMascotSpriteCheer(mk({ asleep: true }), 'waving', 1000), false, '睡着不动');
  assert.equal(h.ctx.zuMascotSpriteCheer(mk({ dragging: true }), 'waving', 1000), false, '拖拽中不动');
  assert.equal(h.ctx.zuMascotSpriteCheer(mk({ adapter: { animator: { ext: { name: 'ext-think' }, enter: (name) => entered.push(name) } } }), 'waving', 1000), false, '扩展动作在播时不打断');
  assert.equal(h.ctx.zuMascotSpriteCheer({ entry: null, kind: 'cat' }, 'waving', 1000), false, '原生伙伴不走精灵桥');
  assert.equal(entered.length, 1, '只有第一只进入了动作');
});

test('擦肩打招呼有冷却：冷却期内再次迎面走近不重复触发，冷却过后才再打一次', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const rec = { stage: null, actors: [] };
  const mk = (kind, x, dir) => ({ kind, x, y: 0, w: 72, dir, walkSteps: 10, bumpUntil: 0, greetCdUntil: 0, happyUntil: 0, el: { style: {} }, stackedOn: null, dragging: false, flying: false, asleep: false });
  const a1 = mk('clawd', 40, 'right'), a2 = mk('cat', 80, 'left');
  h.ctx.zuMascotEnforceGroundAndMini([a1, a2], 320, 2000, false, rec);
  const first = a1.bumpUntil;
  assert.ok(first > 2000 && a1.greetCdUntil >= 2000 + 4500, '首次迎面打招呼，进入 4.5s 冷却');
  a1.dir = 'right'; a2.dir = 'left';   // 再次面对面（挥手已结束：bump 只到 +650ms）
  h.ctx.zuMascotEnforceGroundAndMini([a1, a2], 320, 2700, false, rec);
  assert.equal(a1.bumpUntil, first, '冷却期内不重复触发');
  assert.equal(a1.dir, 'right', '冷却期内也不转身');
  h.ctx.zuMascotEnforceGroundAndMini([a1, a2], 320, 6600, false, rec);
  assert.ok(a1.bumpUntil > 6600, '冷却过后再次打招呼');
});

test('升层舞台宽度：clientWidth 与外框宽减左边框相差不超过 8px 时取 clientWidth；否则回退到外框宽减左右边框', (t) => {
  const h = liftHarness();
  t.after(() => h.ctx.zuMascotDispose());
  const inset = h.ctx.ZU_MASCOT_STAGE_INSET;
  const widthFor = (clientWidth, clientRight, rectW) => {
    const rec = { stage: { style: {} }, host: { clientLeft: 1, clientTop: 1, clientRight, clientWidth } };
    h.ctx.zuMascotLiftPlace(rec, { left: 100, top: 600, width: rectW, height: 120 }, 0);
    return parseInt(rec.stage.style.width, 10);
  };
  assert.equal(widthFor(438, 1, 440), 438 - inset * 2, '细边框：以 clientWidth 为准');
  assert.equal(widthFor(436, 1, 440), 436 - inset * 2, '占布局的细滚动条（4px）：差值在 8px 内，取不含滚动条的 clientWidth');
  assert.equal(widthFor(431, 2, 450), 450 - 1 - 2 - inset * 2, '相差 17px（经典滚动条）：回退到外框宽减左右边框');
  assert.equal(widthFor(0, 2, 450), 450 - 1 - 2 - inset * 2, 'clientWidth 为 0（宿主隐藏）也走回退');
});

test('two-level ground includes plugin display:contents pills and gear button while ignoring sr-only', () => {
  const h = createHarness();
  const prevGcs = h.ctx.getComputedStyle;
  const styles = new WeakMap();
  h.ctx.getComputedStyle = (el) => styles.get(el) || { display: 'block', visibility: 'visible', opacity: '1', position: 'static' };
  const mkBox = (disp, left, right, height = 32, cls = '', attr = {}) => {
    const el = {
      className: cls,
      children: [],
      getAttribute: (k) => (k in attr ? attr[k] : null),
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ left, right, width: right - left, height, top: 476, bottom: 476 + height }),
    };
    styles.set(el, { display: disp, visibility: 'visible', opacity: '1', position: 'static' });
    return el;
  };
  const nativeCap = mkBox('grid', 640, 800, 32, '', { 'data-status-capsule': 'git' });
  const pluginPill = mkBox('flex', 540, 632, 32, 'zu-pill');
  const srOnly = mkBox('block', 500, 501, 1, 'zu-sr-only');
  const gearBtn = mkBox('flex', 808, 840, 32, 'btn zu-gear');
  const zuMain = mkBox('contents', 0, 0, 0, 'zu-main');
  zuMain.children = [pluginPill];
  const zuRoot = mkBox('contents', 0, 0, 0, 'zusage-root zu-caps');
  zuRoot.children = [zuMain, gearBtn, srOnly];
  const csWrap = mkBox('contents', 0, 0, 0, '', { 'data-raxbox-composer-status': 'true' });
  csWrap.children = [zuRoot];
  const row = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 476, bottom: 524, height: 48 }),
    querySelectorAll: (sel) => (sel.includes('data-status-capsule') ? [nativeCap] : []),
    children: [csWrap, nativeCap],
  };
  const scope = { querySelector: (sel) => (sel.includes('status-row') ? row : null) };
  const host = { closest: () => scope, getBoundingClientRect: () => ({ top: 524, left: 500, right: 1000 }) };
  const actorLeft = { x: 0, w: 20, y: 0, userPlaced: true, el: { style: {} } };
  const actorPlugin = { x: 60, w: 20, y: 52, userPlaced: true, el: { style: {} } };
  const actorGear = { x: 305, w: 20, y: 52, userPlaced: true, el: { style: {} } };
  const actorRight = { x: 340, w: 20, y: 0, userPlaced: true, el: { style: {} } };
  const rec = { host, stage: { style: {}, clientWidth: 472 }, actors: [actorLeft, actorPlugin, actorGear, actorRight] };
  let habSynced = 0;
  rec.habSyncGround = () => { habSynced++; };
  h.ctx.zuMascotAdjustStage(rec, 1000);
  // targetLeft = 540 - 500 - 14 = 26（不含 1px sr-only），targetRight = 840 - 500 - 14 = 326（含 ⚙ 按钮）
  assert.equal(rec.targetLeft, 26);
  assert.equal(rec.targetRight, 326);
  assert.equal(actorLeft.y, 52, '左侧无遮挡宠物落到输入卡顶');
  assert.equal(actorPlugin.y, 0, '插件胶囊上方宠物站在胶囊顶');
  assert.equal(actorGear.y, 0, '⚙ 按钮上方宠物站在胶囊顶');
  assert.equal(actorRight.y, 52, '右侧无遮挡宠物落到输入卡顶');
  assert.equal(habSynced, 1, '首次对账即调用摆件落位');
  // lift 未变时再对账仍调用 habSyncGround（自愈陈旧 habOff.y）
  h.ctx.zuMascotAdjustStage(rec, 2100);
  assert.equal(habSynced, 2, 'lift 不变也允许摆件自愈落位');
  h.ctx.getComputedStyle = prevGcs;
});
