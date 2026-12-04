'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// C2 行为接线测试：ANIM + SPRITE + PHYS + MASCOT 按生产字典序载入同一沙箱；
// zuPetBhv / zuPetMenu 用假门面注入（角色分片不在沙箱内），断言 mascot 侧真实调用序列
//（C-integration §1-§8 / D-integration §2 / H-integration §3 / B-integration §6）。
const ANIM = readOverlayPart('05-pet-anim-core.js');
const SPRITE = readOverlayPart('05-pet-sprite.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');
const MASCOT = readOverlayPart('05-pixel-mascot.js');
/* 主舞台钩子的声明来自额度分片真代码（产物形态：闭包里只有这一个 var，夹具不预置） */
const HOOK_DECL = /^var zuPetQuotaStageOf = null;$/m.exec(readOverlayPart('05-pet-quota-runtime.js'));
assert.ok(HOOK_DECL, '05-pet-quota-runtime.js 须声明 var zuPetQuotaStageOf = null;（否则 zuMascotBoot 的 typeof 守卫永远不成立）');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const drawCalls = [];
  const ctxDraws = [];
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
    _drawCalls: drawCalls,
    _ctxDraws: ctxDraws,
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
      if (sel === '[data-testid="agent-input-box"]' && this.getAttribute('data-testid') === 'agent-input-box') return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
    },
    focus() { this._focused = true; },
    getContext() {
      return {
        fillStyle: '',
        imageSmoothingEnabled: undefined,
        clearRect: () => {},
        fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h }),
        drawImage: (...a) => ctxDraws.push(a),
        getImageData: () => ({ data: new Uint8Array(192 * 208 * 4) }),
      };
    },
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
    if (p === '.zu-mascot-free' && el.className.split(/\s+/).includes('zu-mascot-free')) return true;
    if (p === '.zu-mascot-actor' && el.className.split(/\s+/).includes('zu-mascot-actor')) return true;
    if (p === '.zu-mascot-canvas' && el.className.split(/\s+/).includes('zu-mascot-canvas')) return true;
    if (p === '.zusage-panel.zu-settings.open') return ['zusage-panel', 'zu-settings', 'open'].every((c) => el.className.split(/\s+/).includes(c));
    if (p === '.zu-compact-dlg' && el.className.split(/\s+/).includes('zu-compact-dlg')) return true;
    if (p === '.zu-pet3-dlg' && el.className.split(/\s+/).includes('zu-pet3-dlg')) return true;
    if (p === 'style.zu-mascot-style' && el.tagName === 'STYLE' && el.className.split(/\s+/).includes('zu-mascot-style')) return true;
    if (p === '[role="listbox"]' && el.getAttribute('role') === 'listbox') return true;
    if (p === '[data-testid="slash-command-menu"]' && el.getAttribute('data-testid') === 'slash-command-menu') return true;
  }
  return false;
}

const DEMO_PKG = {
  key: 'local-demo', provider: 'local', id: 'demo', displayName: 'Demo Pet',
  format: 2, atlas: { sha256: 'a'.repeat(64) }, manifest: { sha256: 'b'.repeat(64) },
};

/* 假 zuPetBhv：记录调用序列；睡眠/一次性动画按可配置状态回答 */
function makeFakeBhv(ctx) {
  const calls = { tick: [], hidden: [], notifyPhase: [], menuOpen: [], setSleep: [], say: [], requestAnim: [], dispose: 0 };
  const sleeps = {};   // petKey -> { asleep, phase }
  const cfgDoc = { sleep: { poseSet: 'default' }, pets: {} };
  let pickAnimId = null;
  let pickAnimSeq = 0;   // 每次设置 = 一次新请求（真实运行时 requestAnim 每次发新的 req.id）
  const bhv = {
    __calls: calls,
    __sleeps: sleeps,
    __cfg: cfgDoc,
    __setPickAnim(v) { pickAnimId = v; pickAnimSeq++; },
    __reRequestAnim() { pickAnimSeq++; },   // 同 animId 再请求一次
    __setSleep(pk, asleep, phase) { sleeps[pk] = { asleep, phase: phase || (asleep ? 'loop' : 'awake') }; },
    cfg() { return cfgDoc; },
    onCfg() { return () => {}; },
    setCfg(patch, done) { Object.assign(cfgDoc, patch || {}); if (done) done({ ok: true }); },
    caps() { return null; },
    sleepState(pk) { const s = sleeps[pk]; return s ? s.phase : 'awake'; },
    isManualAsleep(actor) {
      const pk = ctx.zuMascotActorPetKey ? ctx.zuMascotActorPetKey(actor) : '';
      const s = sleeps[pk];
      return !!(s && s.asleep);
    },
    setSleep(pk, asleep) { calls.setSleep.push({ pk, asleep }); sleeps[pk] = { asleep, phase: asleep ? 'enter' : 'awake' }; },
    setPrimary() {},
    primarySpeaker() { return null; },
    menuOpen(rec, open) { calls.menuOpen.push({ rec, open }); },
    hidden(v) { calls.hidden.push(v); },
    reduced() {},
    notifyPhase(rec, phase, meta) { calls.notifyPhase.push({ phase, sid: meta && meta.sid, turnId: meta && meta.turnId, rawPhase: meta && meta.rawPhase, rec }); },
    say(rec, actor, kind, text, opts) { calls.say.push({ rec, actor, kind, text, opts }); return {}; },
    requestAnim(rec, pk, animId, ttlMs, opts) { calls.requestAnim.push({ rec, pk, animId, ttlMs, opts }); return { cancel() {} }; },
    pickAnim(rec, actor, now) { return pickAnimId; },
    pickAnimReq(rec, actor, now) { return pickAnimId ? { id: pickAnimSeq, animId: pickAnimId, kind: 'manual', createdAt: 0, expiresAt: Infinity } : null; },
    tick(now) { calls.tick.push(now); },
    dispose() { calls.dispose++; },
    previewSet() {},
  };
  return bhv;
}

/* 假 zuPetMenu：记录 open 参数；按真实契约（05-pet-menu-ui zuPetMenuClose）每条关闭路径都同步调一次
 * 该实例的 opts.onClose。simulateInternalClose 走「非 handle」内部路径（模拟 B 的 Esc/外点关闭）。 */
function makeFakeMenu() {
  const opens = [];
  let openNow = false;
  let cur = null;
  const shut = () => {
    openNow = false;
    const cb = cur && typeof cur.onClose === 'function' ? cur.onClose : null;
    cur = null;
    if (cb) cb();
  };
  const menu = {
    __opens: opens,
    __isOpen: () => openNow,
    open(opts) {
      opens.push(opts);
      shut();   // 单例：先关旧的（同真实 zuPetMenuOpen）
      openNow = true;
      cur = opts;
      return { close() { shut(); } };
    },
    close() { shut(); },
    isOpen() { return openNow; },
    simulateInternalClose() { shut(); },
  };
  return menu;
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

  const docListeners = [];
  const winListeners = [];
  const probeCalls = [];
  const setConfigCalls = [];
  const persistCalls = [];
  const subs = [];
  let now = opts.now === undefined ? 1000 : opts.now;
  const packages = opts.packages || [];
  const clientConfig = opts.config || {};

  const client = {
    get() {
      return { supported: true, probed: probeCalls.length > 0, packages, config: clientConfig, cfgRevision: 1 };
    },
    enabledKeys() {
      const keys = clientConfig.enabledCustomIds || [];
      return keys.filter((k) => packages.some((p) => p.key === k));
    },
    subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
    probe() { probeCalls.push(1); },
    setConfig(patch, done) {
      setConfigCalls.push(patch);
      Object.assign(clientConfig, patch);
      if (done) done({ ok: true });
    },
    loadAsset(key, sha, done) {
      if (opts.loadFails) done({ ok: false, error: 'io_error' });
      else done({ ok: true, blob: { width: 1536, height: 2288 }, cached: false });
    },
  };

  let focused = opts.focused !== undefined ? !!opts.focused : true;
  let activeEl = null;
  const doc = {
    head, body, documentElement: docEl,
    get activeElement() { return activeEl; },
    createElement(tag) { return makeEl(tag); },
    querySelector(sel) { return docEl.querySelector(sel); },
    querySelectorAll(sel) { return docEl.querySelectorAll(sel); },
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) docListeners.splice(i, 1);
    },
    hasFocus: () => focused,
  };
  const win = {
    innerWidth: opts.winW || 1024,
    innerHeight: opts.winH || 768,
    __zusageDiag: {},
    __zusagePluginState: opts.pluginState === false ? undefined : { petLibrary: true },
    addEventListener(type, fn, cap) { winListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) winListeners.splice(i, 1);
    },
    matchMedia: () => ({ matches: !!opts.reduced, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  };
  if (opts.pluginState === false) delete win.__zusagePluginState;

  class FakeDate extends Date {}
  FakeDate.now = () => now;

  const ctx = {
    MY_GEN: 'gen-bhv-1',
    mobileMode: false,
    state: {
      mascotEnabled: opts.mascotEnabled === undefined ? 1 : opts.mascotEnabled,
      mascotMode: opts.mascotMode || 'off',
      mascotRoster: opts.roster,
      lang: 'zh',
      mascotHabitat: 1,
    },
    stale: () => false,
    zuDocHidden: () => !!opts.hidden,
    zuPetClient: opts.noClient ? undefined : client,
    L: (zh, en) => (ctx.state && ctx.state.lang === 'en' ? en : zh),
    persist: () => { persistCalls.push(1); },
    onVisibilityResume: () => {},
    perfMs: () => now,
    document: doc,
    window: win,
    Map, Set, Promise, Date: FakeDate, Math, JSON, String, Number, Object, Array, Boolean,
    isFinite, setTimeout, clearTimeout,
    getComputedStyle: () => ({ position: 'relative' }),
    // Pet 3.0 接线假门面（未加载行为/菜单分片，职责对齐冻结接口 §5）
    zuPetBhv: opts.noBhv ? undefined : makeFakeBhv(null),
    zuPetMenu: opts.noMenu ? undefined : makeFakeMenu(),
    instances: opts.instances || [],
    zuPetQuotaStageOf: null,
    // 键盘 T 台词依赖的 core 侧符号（05-pet-behavior-core.js 不在沙箱，用最小替身）
    ZU_PET_BHV_LINES: opts.noLines ? undefined : { idle: { zh: ['碎碎念一句', '再来一句'], en: ['a whisper', 'another'] } },
    zuPetBhvLinePick: (pool, salt) => (pool && pool.length ? pool[Math.abs(salt) % pool.length] : null),
  };
  ctx.zuPetBhv && (ctx.zuPetBhv.__ctx = ctx);
  if (opts.noStageHook) { /* 产物形态：钩子只由额度分片声明（下面按真代码补），夹具不预置 */ delete ctx.zuPetQuotaStageOf; }
  if (ctx.zuPetBhv) { /* isManualAsleep 需要读 ctx 里的 zuMascotActorPetKey，加载后再补桩 */ }
  vm.createContext(ctx);
  vm.runInContext(ANIM, ctx);
  vm.runInContext(SPRITE, ctx);
  vm.runInContext(PHYS, ctx);
  if (opts.noStageHook && !opts.noHookDecl) vm.runInContext(HOOK_DECL[0], ctx);
  vm.runInContext(MASCOT, ctx);
  if (ctx.zuPetBhv) {
    // 加载后 zuMascotActorPetKey 可用：把假门面的 actor→key 解析接到真实实现
    const realKey = ctx.zuMascotActorPetKey;
    ctx.zuPetBhv.isManualAsleep = function (actor) {
      const pk = realKey(actor);
      const s = ctx.zuPetBhv.__sleeps[pk];
      return !!(s && s.asleep);
    };
  }
  return {
    ctx, head, body, surface, composer, docListeners, winListeners, win,
    probeCalls, setConfigCalls, persistCalls, subs, client, clientConfig,
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
    setFocused(v) { focused = !!v; },
    setActiveElement(el) { activeEl = el; },
  };
}

function spriteOf(actor) { return actor && actor.adapter ? actor.adapter : null; }

/* ---------- §1 tick / hidden / onVisible ---------- */
test('wiring §1: tick 每拍调 zuPetBhv.tick(Date.now())，隐藏收 hidden(true)，恢复可见 hidden(false)', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  const bhv = h.ctx.zuPetBhv;
  h.setNow(12345);
  h.ctx.zuMascotTick();
  assert.deepEqual(bhv.__calls.tick, [12345], '每拍一次 tick，透传 Date.now()');

  h.setHidden(true);
  h.ctx.zuMascotTick();
  assert.deepEqual(bhv.__calls.hidden, [true], '隐藏分支立即 hidden(true) 收泡');
  assert.equal(bhv.__calls.tick.length, 1, '隐藏分支不再推进行为总拍');

  h.setHidden(false);
  h.ctx.zuMascotOnVisible();
  assert.deepEqual(bhv.__calls.hidden, [true, false], '恢复可见 hidden(false)，不补播');
  h.ctx.zuMascotDispose();
});

/* ---------- §2 notifyPhase 投影 ---------- */
test('wiring §2: ApplyPhase 主路径与 sprite-only 原始相位路径都投 notifyPhase（sid/turnId/rawPhase 透传）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1', rawPhase: '' });
  const bhv = h.ctx.zuPetBhv;
  const rec = [...h.ctx.zuMascotStages.values()][0];
  // 首个 notify = 挂载注册（undefined）+ 相位投影，两条
  assert.equal(bhv.__calls.notifyPhase.length, 2, '注册 + 相位投影各一条');
  assert.equal(bhv.__calls.notifyPhase[0].phase, undefined, '第一条是挂载注册');
  assert.deepEqual(
    { phase: bhv.__calls.notifyPhase[1].phase, sid: bhv.__calls.notifyPhase[1].sid, turnId: bhv.__calls.notifyPhase[1].turnId },
    { phase: 'thinking', sid: 's1', turnId: 't1' });

  // 同相位只有 rawPhase 变化（pendingApproval 出现）走 sprite-only 早退路径，也要投影
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1', rawPhase: 'pendingApproval' });
  assert.equal(bhv.__calls.notifyPhase.length, 3);
  assert.equal(bhv.__calls.notifyPhase[2].rawPhase, 'pendingApproval');
  assert.equal(bhv.__calls.notifyPhase[2].rec, rec, '投影的是舞台 rec');

  // 完全相同的相位+轮：不重复投影（ApplyPhase 直接 return false）
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1', rawPhase: 'pendingApproval' });
  assert.equal(bhv.__calls.notifyPhase.length, 3);
  h.ctx.zuMascotDispose();
});

test('wiring §2b: 挂载（phase=undefined）注册舞台视图：composer 新建与 free 舞台各注册一次', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  const bhv = h.ctx.zuPetBhv;
  h.ctx.zuMascotNotify(h.composer);
  const reg1 = bhv.__calls.notifyPhase.filter((c) => c.phase === undefined);
  assert.equal(reg1.length, 1, 'composer 新舞台经注册路径投一次 undefined 相位');
  assert.equal(reg1[0].sid, '', '注册投影带空 sid（门面按 idle+注册处理）');

  h.clientConfig.placement = 'free';
  h.subs[0]({ kind: 'config' });
  h.ctx.zuMascotNotify(h.composer);
  assert.ok(h.ctx.zuMascotFreeRec, 'free 舞台已挂');
  assert.ok(h.ctx.zuMascotFreeRec.bhvRegistered, 'free 舞台登记 bhvRegistered');
  const reg2 = bhv.__calls.notifyPhase.filter((c) => c.phase === undefined);
  assert.equal(reg2.length, 2);
  // 重复 notify 不重复注册（rec.bhvRegistered 门）
  h.ctx.zuMascotNotify(h.composer);
  assert.equal(bhv.__calls.notifyPhase.filter((c) => c.phase === undefined).length, 2);
  h.ctx.zuMascotDispose();
});

/* ---------- §3 睡眠姿态 gating（原生） ---------- */
test('wiring §3: 手动睡眠 enter/loop/exit 走睡姿三段（H sleepPose），拖拽优先级高于睡眠', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;

  // 姿态侦：zuMascotDraw 第 3 参是姿态名
  let lastPose = '';
  const realDraw = h.ctx.zuMascotDraw;
  h.ctx.zuMascotDraw = function (cctx, kind, pose) { lastPose = pose; return realDraw.apply(this, arguments); };

  bhv.__setSleep('native:g', true, 'loop');
  bhv.__cfg.sleep.poseSet = 'crouch';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouch', 'loop 段按 poseSet=crouch 走 zuPetAnim.sleepPose');

  bhv.__sleeps['native:g'].phase = 'enter';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouchStart', 'enter 段');

  bhv.__sleeps['native:g'].phase = 'exit';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouchEnd', 'exit 段（唤醒动画，isManualAsleep 已 false 也要出）');

  // 拖拽/飞行压过睡眠
  bhv.__sleeps['native:g'].phase = 'loop';
  // 拖拽/飞行压过睡眠：直接调 RenderActor（绕开 RenderStage 的同步物理步会把飞行体落定）
  const nowR = h.ctx.Date.now();
  actor.dragging = true;
  h.ctx.zuMascotRenderActor(rec, actor, "", nowR, 1, false);
  assert.equal(lastPose, 'drag', '拖拽之下睡眠不生效');
  actor.dragging = false;
  actor.flying = true;
  h.ctx.zuMascotRenderActor(rec, actor, "", nowR, 1, false);
  assert.equal(lastPose, 'drag');
  actor.flying = false;

  // 门面缺席回落 sleeping/waking（§3 回落路径）
  const h2 = createHarness({ roster: { g: 1 }, noBhv: true });
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  const rec2 = [...h2.ctx.zuMascotStages.values()][0];
  let lastPose2 = '';
  const realDraw2 = h2.ctx.zuMascotDraw;
  h2.ctx.zuMascotDraw = function (cctx, kind, pose) { lastPose2 = pose; return realDraw2.apply(this, arguments); };
  h2.ctx.zuMascotRenderStage(rec2);
  assert.notEqual(lastPose2, 'sleeping', '无门面时无手动睡眠（自动打盹另有阈值）');
  h.ctx.zuMascotDispose();
  h2.ctx.zuMascotDispose();
});

test('wiring §3b: 睡眠期间一次性动画被抑制，醒着时消费为原生姿态', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  let lastPose = '';
  const realDraw = h.ctx.zuMascotDraw;
  h.ctx.zuMascotDraw = function (cctx, kind, pose) { lastPose = pose; return realDraw.apply(this, arguments); };

  bhv.__setPickAnim('happy');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'happy', '一次性动画消费为原生姿态（resolve native）');

  bhv.__setSleep('native:g', true, 'loop');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleeping', '睡眠压过一次性动画（usable 门 + 级联双保险）');
  assert.equal(actor.kind, 'glm');
  h.ctx.zuMascotDispose();
});

/* ---------- §3 sprite 侧：扩展睡姿 + 一次性动画 + 巡逻让位 ---------- */
test('wiring §3c: sprite 手动睡眠钉静态 idle/扩展睡姿，醒来归还状态机；巡逻让位', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  const bhv = h.ctx.zuPetBhv;
  h.setNow(20000);

  bhv.__setSleep('local-demo', true, 'loop');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepStatic, true, '无扩展睡姿时钉静态 idle');
  assert.equal(ad.animator.name, 'idle');
  actor.patrol.nextAt = 1000;
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.patrol.until, 0, '睡着不巡逻');

  // 有扩展睡姿：poseSet=crouch → sleepCrouch 走 enterExt loop
  ad.animator.attachExtActions({ sleepCrouch: [[0, 0, 120], [1, 0, 120]], sleepCrouchEnd: [[2, 0, 140]] });
  bhv.__cfg.sleep.poseSet = 'crouch';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleepCrouch', '扩展睡姿经 enterExt');
  assert.equal(ad.animator.ext.loop, true, 'loop 段循环');
  assert.equal(actor.bhvSleepExt, 'sleepCrouch');

  bhv.__sleeps['local-demo'].phase = 'exit';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleepCrouchEnd', 'exit 段 end 一次性播放');

  bhv.__setSleep('local-demo', false, 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepStatic, false, '醒来归还 animator 状态机');
  assert.equal(actor.bhvSleepExt, '');
  h.ctx.zuMascotDispose();
});

test('wiring H §3: sprite 一次性动画——标准行 enter 一次、扩展动作 enterExt、同 id 不重入场', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  const bhv = h.ctx.zuPetBhv;

  bhv.__setPickAnim('thinking');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'running', '标准行走规格回退行（resolve thinking→running）');
  assert.equal(ad.animator.once, true, '一次性播放');

  bhv.__setPickAnim('wave-hello');
  ad.animator.attachExtActions({ 'wave-hello': [[0, 0, 120], [1, 0, 120]] });
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'wave-hello', '扩展动作走 enterExt');
  assert.equal(ad.animator.ext.loop, false);

  // 同 id 在 TTL 内不重入场（帧序号不被重置）
  const idx0 = ad.animator.idx;
  ad.animator.idx = 1;
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.idx, 1, '同 id 不重复 enterExt（消费记忆）');

  // id 变化 → 新请求重入场（标准行进入清扩展态）
  bhv.__setPickAnim('waiting');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'waiting');
  assert.equal(ad.animator.ext, null, '标准行进入即打断扩展态');
  h.ctx.zuMascotDispose();
});

/* ---------- §4 睡眠单击只唤醒 ---------- */
test('wiring §4: 手动睡眠单击只唤醒——setSleep(false)、不进入拖拽、连击计数不受污染', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  bhv.__setSleep('native:g', true, 'loop');

  const down = actor.el._listeners.find((e) => e.type === 'pointerdown').fn;
  down({ button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  assert.deepEqual(bhv.__calls.setSleep, [{ pk: 'native:g', asleep: false }], 'D 已接的唤醒链路');
  assert.equal(actor.dragging, false, '不进入拖拽（因此 EndDrag 连击分支不可达，无需补过滤）');
  assert.equal(actor.clicks.length, 0, '连击串零污染');
  assert.ok(actor.wakeUntil > 0, '本地 wakeUntil 短唤醒窗口');

  // 醒着时单击照旧计数（对照）
  down({ button: 0, pointerId: 2, clientX: 10, clientY: 10, preventDefault() {} });
  assert.equal(actor.dragging, true);
  const up = h.winListeners.find((e) => e.type === 'pointerup').fn;
  up({ clientX: 10, clientY: 10 });
  assert.equal(actor.clicks.length, 1, '非睡眠单击照常进连击串');
  h.ctx.zuMascotDispose();
});

/* ---------- §5 右键菜单 ---------- */
test('wiring §5: 右键打开 zuPetMenu 全集——让位、取消拖拽、菜单项与睡眠禁用集', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(menu.__opens.length, 1, 'zuPetMenu.open 一次');
  const opts = menu.__opens[0];
  assert.equal(opts.title, 'GLM 小智', '原生宠菜单标题用显示名');
  assert.equal(opts.subtitle, 'native:g');
  const ids = opts.items.map((it) => it.id).join(',');
  assert.equal(ids, 'chat,whisper,quota,weather,anim,sleep,home,reload,settings,primary,exit', '菜单项全集');
  assert.equal(opts.items.every((it) => !it.disabled), true, '醒着时无禁用项');
  assert.equal(rec.menuYield, true, '舞台让位置位');
  assert.equal(bhv.__calls.menuOpen[0].open, true, 'bhv.menuOpen(rec,true)');
  assert.equal(bhv.__calls.menuOpen[0].rec, rec);

  // 打开即取消在途拖拽（D §2）
  actor.dragging = true;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(actor.dragging, false, '菜单打开取消在途拖拽');
  assert.equal(menu.__opens.length, 2);

  // 睡眠态：除 起来/回原位/设置/下场 外全部禁用且带 reason
  bhv.__setSleep('native:g', true, 'loop');
  bhv.__calls.menuOpen.length = 0;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const asleepOpts = menu.__opens[2];
  assert.equal(asleepOpts.subtitle, '睡觉中');
  const byId = {};
  asleepOpts.items.forEach((it) => { byId[it.id] = it; });
  for (const disId of ['chat', 'whisper', 'quota', 'weather', 'anim', 'reload', 'primary']) {
    assert.equal(byId[disId].disabled, true, disId + ' 睡眠禁用');
    assert.ok(byId[disId].reason, disId + ' 带 reason');
  }
  for (const enId of ['sleep', 'home', 'settings', 'exit']) {
    assert.equal(!byId[enId].disabled, true, enId + ' 睡眠仍可用');
  }
  assert.equal(byId.sleep.label.indexOf('起来') >= 0, true, '睡眠时按钮变「起来(S)」');
  h.ctx.zuMascotDispose();
});

test('wiring §5b: 菜单分发——sleep/home/anim/primary/reload/settings 与中性降级、F 缺席提示', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  const settingsCalls = [];
  h.ctx.instances = [{ openMascotSettings: (host) => { settingsCalls.push(host); return true; } }];
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const onSelect = menu.__opens[menu.__opens.length - 1].onSelect;

  onSelect('sleep');
  assert.deepEqual(bhv.__calls.setSleep, [{ pk: 'native:g', asleep: true }], '睡觉项 → setSleep(true)');

  onSelect('anim:happy');
  assert.equal(bhv.__calls.requestAnim.length, 1, '播放动画经 requestAnim 消费');
  const ra = bhv.__calls.requestAnim[0];
  assert.equal(ra.pk, 'native:g');
  assert.equal(ra.animId, 'happy');
  assert.equal(ra.ttlMs, 6000);
  assert.equal(ra.opts && ra.opts.kind, 'manual');
  assert.equal(ra.rec, rec);

  onSelect('chat');
  assert.ok(bhv.__calls.say[0].text.indexOf('更新主进程') >= 0, 'F 的 zuPetChat 缺席 → 中性提示泡');

  onSelect('primary');
  assert.equal(bhv.__calls.setPrimary, undefined);
  h.ctx.zuPetBhv.setPrimary = function (pk) { bhv.__primary = pk; };
  onSelect('primary');
  assert.equal(bhv.__primary, 'native:g');

  onSelect('home');
  assert.equal(actor.x, actor.homeX, '回到原位');
  assert.equal(actor.userPlaced, false);

  onSelect('settings');
  assert.deepEqual(settingsCalls, [rec.host], '宠物设置走既有 openMascotSettings 链');

  onSelect('reload');
  assert.equal(bhv.__calls.dispose, 1, '重载配置 = dispose + 复活拉配置');

  // 内部关闭路径（Esc/外点/选中都走 B 内部 close）→ onClose 钩子即时还原让位，不必等下一拍对账
  const openCallsBefore = bhv.__calls.menuOpen.length;
  menu.simulateInternalClose();
  assert.equal(rec.menuYield, false, '菜单已关 → 让位即时还原（onClose）');
  assert.equal(bhv.__calls.menuOpen.length, openCallsBefore + 1, '恰好一次 menuOpen(rec,false)');
  assert.equal(bhv.__calls.menuOpen[bhv.__calls.menuOpen.length - 1].open, false, 'menuOpen(rec,false) 还原');
  h.ctx.zuMascotTick();
  assert.equal(bhv.__calls.menuOpen.length, openCallsBefore + 1, '对账拍不重复发 menuOpen(false)');
  h.ctx.zuMascotDispose();
});

test('wiring §5e: 菜单 onClose——单例替换时旧实例的 rec 也还原；门面 close 与 handle.close 各通知一次；对账兜底仍在', () => {
  const h = createHarness({ roster: { g: 1, c: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const [gActor, cActor] = rec.actors;   // 两只都在场：g 与 c
  assert.ok(gActor && cActor && gActor !== cActor, '前置：两只伙伴各一个 actor');
  const bhv = h.ctx.zuPetBhv;
  const menu = h.ctx.zuPetMenu;
  const cmOf = (a) => a.el._listeners.find((e) => e.type === 'contextmenu').fn;
  const openEv = { preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 };
  assert.equal(menu.__opens.length, 0, '前置：尚未打开');

  cmOf(gActor)(openEv);
  assert.equal(typeof menu.__opens[0].onClose, 'function', '打开时登记 onClose');
  assert.equal(rec.menuYield, true);
  let n = bhv.__calls.menuOpen.length;
  cmOf(cActor)(openEv);   // 换一只伙伴开菜单：先把旧菜单关掉（旧实例 onClose 还原），新实例随后才让位
  assert.equal(menu.__isOpen(), true, '新菜单开着');
  assert.deepEqual(bhv.__calls.menuOpen.slice(n).map((c) => c.open), [false, true], '先 旧 false 再 新 true（反过来会把新让位冲掉）');
  assert.equal(rec.menuYield, true, '新菜单仍让位');
  n = bhv.__calls.menuOpen.length;
  h.ctx.zuMascotTick();
  assert.equal(bhv.__calls.menuOpen.length, n, '菜单开着：对账拍不发 menuOpen(false)');
  menu.close(false);
  assert.equal(rec.menuYield, false, '门面 close → onClose 还原');
  assert.deepEqual(bhv.__calls.menuOpen.slice(n).map((c) => c.open), [false]);

  // 无 onClose 的门面（旧代/假门面）：对账兜底仍然还原
  const realOpen = menu.open;
  menu.open = (o) => { const oo = Object.assign({}, o); delete oo.onClose; return realOpen(oo); };
  cmOf(gActor)(openEv);
  assert.equal(rec.menuYield, true);
  n = bhv.__calls.menuOpen.length;
  menu.simulateInternalClose();
  assert.equal(rec.menuYield, true, '没有钩子：关闭当下未还原');
  h.ctx.zuMascotTick();
  assert.equal(rec.menuYield, false, '下一拍对账兜底还原');
  assert.deepEqual(bhv.__calls.menuOpen.slice(n).map((c) => c.open), [false]);
  menu.open = realOpen;
  h.ctx.zuMascotDispose();
});

test('wiring §5c: 下场走既有 roster 关闭链（persist+SyncEnabled+master 派生），迷你三只禁用并给 reason', () => {
  const h = createHarness({ roster: { g: 1, c: 1, k: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const glm = rec.actors.find((a) => a.kind === 'glm');
  const menu = h.ctx.zuPetMenu;
  const cm = glm.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  menu.__opens[menu.__opens.length - 1].onSelect('exit');
  assert.equal(h.ctx.state.mascotRoster.g, 0, 'roster 键置 0');
  assert.equal(h.ctx.state.mascotMode, 'duo', 'mode 由同一条派生式重算（g,c,k → c,k）');
  assert.ok(h.persistCalls.length >= 1, 'persist 走既有链');
  assert.equal(h.ctx.state.mascotEnabled, 1, '还有 c/k 在场，master 保持');

  // 最后一只下场 → master off，舞台整体关闭（复用 SyncEnabled 链）
  const cat = [...h.ctx.zuMascotStages.values()][0] && [...h.ctx.zuMascotStages.values()][0].actors.find((a) => a.kind === 'cat');
  const cm2 = cat.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm2({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  menu.__opens[menu.__opens.length - 1].onSelect('exit');
  const cm3 = [...h.ctx.zuMascotStages.values()][0].actors.find((a) => a.kind === 'clawd').el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm3({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  menu.__opens[menu.__opens.length - 1].onSelect('exit');
  assert.equal(h.ctx.state.mascotEnabled, 0, '最后一只下场 master 关');
  assert.equal(h.ctx.state.mascotMode, 'off');
  h.ctx.zuMascotDispose();

  // 迷你：三只一组，单项禁用
  const h3 = createHarness({ roster: { m: 1 } });
  h3.ctx.zuMascotBoot();
  h3.ctx.zuMascotNotify(h3.composer);
  const rec3 = [...h3.ctx.zuMascotStages.values()][0];
  const mini = rec3.actors.find((a) => a.kind === 'cowboy');
  const cmM = mini.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cmM({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const menu3 = h3.ctx.zuPetMenu;
  const exitItem = menu3.__opens[menu3.__opens.length - 1].items.find((it) => it.id === 'exit');
  assert.equal(exitItem.disabled, true, '迷你下场禁用');
  assert.ok(exitItem.reason.indexOf('迷你小蟹角') >= 0, 'reason 说明三只同进退');
  h3.ctx.zuMascotDispose();
});

test('wiring §5d: sprite 下场走 petLibToggleKey，缺链时禁用；zuPetMenu 缺席回落旧打开设置行为', () => {
  const toggleCalls = [];
  const h = createHarness({
    roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] },
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const sprite = rec.actors.find((a) => a.entry);
  const menu = h.ctx.zuPetMenu;
  const cm = sprite.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  let exitItem = menu.__opens[menu.__opens.length - 1].items.find((it) => it.id === 'exit');
  assert.equal(exitItem.disabled, true, '沙箱无 petLibToggleKey → 禁用+reason');
  assert.ok(exitItem.reason.indexOf('更新主进程') >= 0);
  // 注入库开关链后可选
  h.ctx.petLibToggleKey = (key) => { toggleCalls.push(key); };
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  exitItem = menu.__opens[menu.__opens.length - 1].items.find((it) => it.id === 'exit');
  assert.equal(exitItem.disabled, false, '有开关链则可用');
  menu.__opens[menu.__opens.length - 1].onSelect('exit');
  assert.deepEqual(toggleCalls, ['local-demo'], 'sprite 下场走既有启用开关链');
  h.ctx.zuMascotDispose();

  // zuPetMenu 缺席：回落旧路径（打开宠物设置）
  const h2 = createHarness({ roster: { g: 1 }, noMenu: true });
  const settingsCalls = [];
  h2.ctx.instances = [{ openMascotSettings: (host) => { settingsCalls.push(host); return true; } }];
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  const rec2 = [...h2.ctx.zuMascotStages.values()][0];
  const actor2 = rec2.actors.find((a) => !a.entry);
  const cm2 = actor2.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm2({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.deepEqual(settingsCalls, [rec2.host], '回落旧行为：openMascotSettings');
  h2.ctx.zuMascotDispose();
});

/* ---------- §6 键盘 T/S ---------- */
test('wiring §6: 键盘门——悬停才生效、文本输入/修饰键/IME/modal 全拦、不 preventDefault', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const leave = actor.el._listeners.find((e) => e.type === 'pointerleave').fn;
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  const mk = (over) => Object.assign({ key: 's', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'BODY' }, preventDefault() { this.pd = true; } }, over);

  // 无悬停不触发
  kd(mk({ key: 's' }));
  assert.equal(bhv.__calls.setSleep.length, 0, '无悬停不触发');

  enter();
  assert.equal(h.ctx.zuMascotHoverActor, actor, 'enter 维护悬停 actor');
  kd(mk({ key: 's' }));
  assert.deepEqual(bhv.__calls.setSleep, [{ pk: 'native:g', asleep: true }], 'S 睡觉');
  assert.equal(bhv.__calls.setSleep[0].asleep === true, true);

  bhv.__setSleep('native:g', true, 'loop');
  kd(mk({ key: 'S' }));
  assert.deepEqual(bhv.__calls.setSleep[1], { pk: 'native:g', asleep: false }, '大写 S 起来');

  // T：台词库在 → whisper say
  kd(mk({ key: 't' }));
  assert.equal(bhv.__calls.say.length, 1, 'T 出碎碎念泡');
  assert.equal(bhv.__calls.say[0].kind, 'whisper');
  assert.ok(bhv.__calls.say[0].rec === rec);

  // 门：文本输入、修饰键、IME、modal、无悬停
  kd(mk({ target: { tagName: 'TEXTAREA' } }));
  kd(mk({ target: { tagName: 'INPUT' } }));
  kd(mk({ target: { isContentEditable: true } }));
  kd(mk({ ctrlKey: true }));
  kd(mk({ metaKey: true }));
  kd(mk({ shiftKey: true }));
  kd(mk({ isComposing: true }));
  // modal 门只认打开态：设置面板开过一次后节点常驻 DOM（关闭只摘 .open），关闭态不得挡 T/S（真机回归）
  bhv.__setSleep('native:g', false, 'awake');
  const closed = makeEl('DIV', { className: 'panel zu-settings zusage-panel' });
  h.body.appendChild(closed);
  kd(mk({}));
  assert.deepEqual(bhv.__calls.setSleep[2], { pk: 'native:g', asleep: true }, '关闭态设置面板留在 DOM：S 照常生效');
  bhv.__setSleep('native:g', false, 'awake');
  kd(mk({ key: 't' }));
  assert.equal(bhv.__calls.say.length, 2, '关闭态设置面板留在 DOM：T 照常出碎碎念泡');
  const dlg = makeEl('DIV', { className: 'panel zu-settings zusage-panel open' });
  h.body.appendChild(dlg);
  kd(mk({}));
  kd(mk({ key: 't' }));
  h.body.removeChild(dlg);
  assert.equal(bhv.__calls.setSleep.length, 3, '打开态设置面板在场：S 不生效');
  assert.equal(bhv.__calls.say.length, 2, '打开态设置面板在场：T 不生效');
  h.body.removeChild(closed);
  const dlg2 = makeEl('DIV', { className: 'zu-compact-dlg' });
  h.body.appendChild(dlg2);
  kd(mk({}));
  kd(mk({ key: 't' }));
  h.body.removeChild(dlg2);
  const dlg3 = makeEl('DIV', { className: 'zu-pet3-dlg' });
  h.body.appendChild(dlg3);
  kd(mk({}));
  kd(mk({ key: 't' }));
  h.body.removeChild(dlg3);
  assert.equal(bhv.__calls.setSleep.length, 3, '以上门全部拦截');
  assert.equal(bhv.__calls.say.length, 2, '紧凑弹窗 / 宠物对话框在场：T 不生效');

  leave();
  assert.equal(h.ctx.zuMascotHoverActor, null, 'leave 清空悬停 actor');
  kd(mk({}));
  assert.equal(bhv.__calls.setSleep.length, 3);
  assert.equal(bhv.__calls.say.length, 2, '离开后 T 不生效');

  // Enter 既有路径不受影响（onInput 消费斜杠姿态）
  kd(mk({ key: 'Enter', target: { tagName: 'BODY', textContent: '/compact' } }));
  h.ctx.zuMascotDispose();
});

test('wiring §6b: 键盘打开菜单（ContextMenu 键 / Shift+F10）走文档级、仅悬停时生效，opener 传打开前焦点元素', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const menu = h.ctx.zuPetMenu;
  // 伙伴节点不可聚焦：不再把 keydown 绑在节点上（真机上永远收不到按键），改由文档级监听按悬停 actor 分发
  assert.equal(actor.el._listeners.some((e) => e.type === 'keydown'), false, 'actor 不再自挂 keydown');
  assert.equal(typeof actor.menuKeyOpen, 'function', 'actor 登记键盘开菜单入口');
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const leave = actor.el._listeners.find((e) => e.type === 'pointerleave').fn;
  const mk = (over) => Object.assign({ key: 'ContextMenu', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, target: { tagName: 'BODY' }, pd: false, sd: false, preventDefault() { this.pd = true; }, stopPropagation() { this.sd = true; } }, over);
  const openerEl = makeEl('DIV');
  h.ctx.document.body.appendChild(openerEl);
  h.setActiveElement(openerEl);

  kd(mk({})); kd(mk({ key: 'F10', shiftKey: true }));
  assert.equal(menu.__opens.length, 0, '未悬停：不打开、不消费');

  enter();
  const ev1 = mk({});
  kd(ev1);
  assert.equal(menu.__opens.length, 1, '悬停时 ContextMenu 键打开');
  assert.equal(menu.__opens[0].opener, openerEl, 'opener 是打开前焦点元素');
  assert.equal(rec.menuYield, true);
  assert.equal(ev1.pd && ev1.sd, true, '命中才消费');

  // 门：文本输入、修饰键、IME、modal 不开
  kd(mk({ target: { tagName: 'TEXTAREA' } }));
  kd(mk({ target: { isContentEditable: true } }));
  kd(mk({ ctrlKey: true }));
  kd(mk({ isComposing: true }));
  const dlg = makeEl('DIV', { className: 'panel zu-settings zusage-panel open' });
  h.body.appendChild(dlg);
  kd(mk({ key: 'F10', shiftKey: true }));
  h.body.removeChild(dlg);
  assert.equal(menu.__opens.length, 1, '文本输入/修饰键/IME/设置面板在场：不开');

  const ev2 = mk({ key: 'F10', shiftKey: true });
  kd(ev2);
  assert.equal(menu.__opens.length, 2, 'Shift+F10 也打开（单例自动关旧）');
  assert.equal(ev2.pd && ev2.sd, true);

  const ev3 = mk({ key: 'F10', shiftKey: false });
  kd(ev3);
  assert.equal(menu.__opens.length, 2, '裸 F10 不打开');
  assert.equal(ev3.pd || ev3.sd, false, '非开菜单键不消费');

  // 关闭态设置面板常驻 DOM：不挡
  const closed = makeEl('DIV', { className: 'panel zu-settings zusage-panel' });
  h.body.appendChild(closed);
  kd(mk({}));
  assert.equal(menu.__opens.length, 3, '关闭态设置面板留在 DOM：照常打开');
  h.body.removeChild(closed);

  leave();
  kd(mk({}));
  assert.equal(menu.__opens.length, 3, '离开后不再响应');

  // 生命周期：actor cleanup 摘登记
  enter();
  h.ctx.zuMascotDispose();
  assert.equal(actor.menuKeyOpen, null, 'cleanup 清掉键盘开菜单登记');
});

/* ---------- §6c 悬停引用与 §7 生命周期 ---------- */
test('主舞台钩子登记不靠夹具预置（v591 实机缺陷：额度分片没声明 zuPetQuotaStageOf，Boot 的 typeof 守卫永远不成立）', () => {
  const on = createHarness({ roster: { g: 1 }, noStageHook: true });
  assert.equal(on.ctx.zuPetQuotaStageOf, null, '只有额度分片的声明：尚未登记');
  on.ctx.zuMascotBoot();
  assert.equal(on.ctx.zuPetQuotaStageOf, on.ctx.zuMascotQuotaStageOfImpl, '只靠额度分片的 var 声明就能登记');
  on.ctx.zuMascotNotify(on.composer);
  assert.equal(on.ctx.zuPetQuotaStageOf(), [...on.ctx.zuMascotStages.values()][0], '解析为 composer 舞台 rec');
  on.ctx.zuMascotDispose();
  assert.equal(on.ctx.zuPetQuotaStageOf, null, '归还');
  /* 对照：连声明都没有（修复前的产物形态）→ 登记不上，这就是余额气泡与通知演出找不到舞台的机制 */
  const off = createHarness({ roster: { g: 1 }, noStageHook: true, noHookDecl: true });
  off.ctx.zuMascotBoot();
  assert.equal(off.ctx.zuPetQuotaStageOf, undefined, '对照：未声明时 Boot 不登记');
  off.ctx.zuMascotDispose();
});
test('wiring §7: dispose 调 zuPetBhv.dispose、摘键盘监听、清悬停/菜单引用、还额 E 钩子', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  enter();
  assert.equal(h.ctx.zuPetQuotaStageOf, h.ctx.zuMascotQuotaStageOfImpl, 'Boot 登记 E 额度钩子');
  assert.equal(typeof h.ctx.zuPetQuotaStageOf, 'function');
  assert.equal(h.ctx.zuPetQuotaStageOf(), rec, '主舞台解析为 composer 舞台 rec');

  assert.equal(h.docListeners.filter((e) => e.type === 'keydown').length, 1, '在世时键盘监听在');
  h.ctx.zuMascotDispose();
  assert.equal(bhv.__calls.dispose, 1, 'zuPetBhv.dispose 幂等调用一次');
  assert.equal(h.ctx.zuMascotHoverActor, null, '悬停引用清空');
  assert.equal(h.docListeners.filter((e) => e.type === 'keydown').length, 0, 'dispose 摘全局键盘监听（T/S 失效）');
  assert.equal(h.ctx.zuPetQuotaStageOf, null, 'owned 钩子归还');

  // actor cleanup 清悬停引用（防悬空）
  const h2 = createHarness({ roster: { g: 1 } });
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  const rec2 = [...h2.ctx.zuMascotStages.values()][0];
  const actor2 = rec2.actors.find((a) => !a.entry);
  actor2.el._listeners.find((e) => e.type === 'pointerenter').fn();
  assert.equal(h2.ctx.zuMascotHoverActor, actor2);
  actor2.cleanup();
  assert.equal(h2.ctx.zuMascotHoverActor, null, 'actor.cleanup 同步清空悬停引用');
  h2.ctx.zuMascotDispose();
});

test('wiring §7b: 菜单打开期间 actor 被销毁 → 代为 close 并还原让位', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(rec.menuYield, true);
  actor.cleanup();   // 模拟菜单打开期间 actor 被销毁（面板重建/阵容变化）
  assert.equal(menu.__isOpen(), false, '菜单被代为关闭（B-integration §6 要点 4）');
  assert.equal(rec.menuYield, false, '让位还原');
  assert.equal(bhv.__calls.menuOpen[bhv.__calls.menuOpen.length - 1].open, false);
  h.ctx.zuMascotDispose();
});

/* ---------- D §1 FreeTick 飞行体跳过重钳 ---------- */
test('wiring D §1: FreeTick 缩窗重钳跳过 flying actor，落定后恢复钳位', () => {
  const h = createHarness({
    roster: { g: 1 },
    config: { placement: 'free', freePositions: {} },
    winW: 600, winH: 500,
  });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const frec = h.ctx.zuMascotFreeRec;
  const actor = frec.actors[0];
  actor.flying = true;
  actor.x = 234;   // 模拟飞行中的物理位置
  actor.y = 120;
  h.win.innerWidth = 300;   // 触发 resized
  h.ctx.zuMascotFreeTick();
  assert.equal(actor.x, 234, '飞行体不被 FreeApplyPos 双写（缩窗不闪跳）');
  actor.flying = false;
  h.win.innerWidth = 500;   // 落定后再缩窗：重钳恢复
  h.ctx.zuMascotFreeTick();
  assert.notEqual(actor.x, 234, '落定后按归一化位置重新钳位');
  h.ctx.zuMascotDispose();
});

/* ---------- §9 E 额度钩子（free 舞台优先） ---------- */
test('wiring §9: zuPetQuotaStageOf 在 free 模式返回 free rec，dispose 归还', () => {
  const h = createHarness({ roster: { g: 1 }, config: { placement: 'free' } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  assert.equal(h.ctx.zuPetQuotaStageOf(), h.ctx.zuMascotFreeRec, 'free 舞台是窗口唯一舞台');
  h.ctx.zuMascotDispose();
  assert.equal(h.ctx.zuPetQuotaStageOf, null, 'dispose 归还钩子');
});

/* ---------- §1 补充：无门面/缺方法全程零抛错 ---------- */
test('wiring §8: 门面缺席或方法缺失时 tick/notify/菜单/键盘零抛错零行为', () => {
  const h = createHarness({ roster: { g: 1 }, noBhv: true, noMenu: true, noLines: true });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, 'thinking', { sid: 's1', turnId: 't1' });
  h.ctx.zuMascotTick();
  h.ctx.zuMascotOnVisible();
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  kd({ key: 's', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'BODY' }, preventDefault() {} });
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(rec.menuYield, undefined, '无菜单组件不让位');
  h.ctx.zuMascotDispose();
  assert.ok(true, '全程未抛错');
});

/* ---------- 集成期补锁（主 Agent）：智谱娘专属扩展的真实 id 方案 ---------- */
/* 真实扩展的动作 id 是 ext-think / bag-* / sleep-crouch-start 这类，与语义动作（thinking / balance-low /
 * sleepCrouchStart）不同名；映射随 pet-lib-anim-list 的 animations 下发，渲染端经 extActionFor 翻译。
 * C2 原用例的假扩展按姿态名/同名 id 挂（无映射信息时的直通路径，仍然成立），这里锁真实方案。 */
const GLM_EXT = {
  petKey: 'local-glm-girl',
  actions: ['ext-think', 'ext-win', 'bag-full', 'bag-hollow', 'bag-gone', 'sleep-crouch-start', 'sleep-crouch-loop', 'sleep-crouch-end'],
  actionFrames: {
    'ext-think': [[0, 0, 420], [0, 1, 380]], 'ext-win': [[0, 2, 300]], 'bag-full': [[0, 3, 300]], 'bag-hollow': [[0, 4, 300]], 'bag-gone': [[0, 5, 300]],
    'sleep-crouch-start': [[0, 6, 200]], 'sleep-crouch-loop': [[0, 7, 400], [1, 0, 400]], 'sleep-crouch-end': [[1, 1, 220]],
  },
  sleepSets: ['crouch'],
  animations: {
    sleep: [{ id: 'crouch', start: ['sleep-crouch-start'], loop: ['sleep-crouch-loop'], end: ['sleep-crouch-end'] }],
    balance: ['bag-full', 'bag-full', 'bag-full', 'bag-full', 'bag-hollow', 'bag-gone'],
    events: { thinking: 'ext-think', typing: 'ext-think', building: 'ext-think', compacting: 'ext-think', subagent: 'ext-think', result: 'ext-think', waiting: 'ext-think', success: 'ext-win', error: 'ext-win' },
  },
};

test('integration: 智谱娘专属——语义动画经 animations 映射播扩展帧（thinking→ext-think、balance-low→bag-hollow）', () => {
  const pkg = Object.assign({}, DEMO_PKG, { key: 'local-glm-girl', id: 'glm-girl', displayName: '智谱娘' });
  const h = createHarness({ roster: {}, packages: [pkg], config: { enabledCustomIds: ['local-glm-girl'] } });
  h.ctx.zuPetAnimRtExtFor = (pk) => (pk === 'local-glm-girl' ? GLM_EXT : null);   // H 运行时的 TTL 缓存读取
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  const bhv = h.ctx.zuPetBhv;
  ad.animator.attachExtActions(GLM_EXT.actionFrames);
  bhv.__setPickAnim('thinking');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'ext-think', '语义 thinking → 扩展 ext-think（此前只会回落通用 running 行）');
  assert.equal(ad.animator.once, true, '一次性播放');
  bhv.__setPickAnim('balance-low');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'bag-hollow', '余额档4 → bag-hollow');
  bhv.__setPickAnim(null);
  h.ctx.zuMascotDispose();
});

test('integration: 智谱娘专属睡姿——sleepCrouch 三段 → sleep-crouch-start/loop/end', () => {
  const pkg = Object.assign({}, DEMO_PKG, { key: 'local-glm-girl', id: 'glm-girl', displayName: '智谱娘' });
  const h = createHarness({ roster: {}, packages: [pkg], config: { enabledCustomIds: ['local-glm-girl'] } });
  h.ctx.zuPetAnimRtExtFor = (pk) => (pk === 'local-glm-girl' ? GLM_EXT : null);
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  const bhv = h.ctx.zuPetBhv;
  h.setNow(20000);
  ad.animator.attachExtActions(GLM_EXT.actionFrames);
  bhv.__cfg.sleep.poseSet = 'crouch';
  bhv.__setSleep('local-glm-girl', true, 'enter');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-start', 'enter 段（此前姿态名 sleepCrouchStart 永远对不上扩展 id，只能钉静态 idle）');
  bhv.__sleeps['local-glm-girl'].phase = 'loop';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-loop', 'loop 段循环');
  assert.equal(ad.animator.ext.loop, true);
  bhv.__sleeps['local-glm-girl'].phase = 'exit';
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-end', 'exit 段 end 一次性播放');
  assert.equal(actor.bhvSleepExt, 'sleep-crouch-end');
  bhv.__setSleep('local-glm-girl', false, 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepExt, '', '醒来归还');
  h.ctx.zuMascotDispose();
});

test('integration: 同一动画再次请求（TTL 内连点）照常重播——按请求身份记忆，不按 animId', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const an = spriteOf(actor).animator;
  const bhv = h.ctx.zuPetBhv;
  let enters = 0, extEnters = 0;
  const enter0 = an.enter.bind(an), enterExt0 = an.enterExt.bind(an);
  an.enter = function () { enters++; return enter0.apply(null, arguments); };
  an.enterExt = function () { extEnters++; return enterExt0.apply(null, arguments); };
  an.attachExtActions({ 'wave-hello': [[0, 0, 120], [1, 0, 120]] });

  bhv.__setPickAnim('wave-hello');
  h.ctx.zuMascotRenderStage(rec);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(extEnters, 1, '同一请求只入场一次（不每拍重入场）');
  bhv.__reRequestAnim();   // 菜单里再点一次同一动作 = 同 animId 的新请求
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(extEnters, 2, '同 animId 的新请求重播扩展动作');
  assert.equal(an.name, 'wave-hello');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(extEnters, 2, '新请求同样只入场一次');

  bhv.__setPickAnim('thinking');
  h.ctx.zuMascotRenderStage(rec);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(enters, 1, '标准行：同一请求只入场一次');
  bhv.__reRequestAnim();
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(enters, 2, '标准行：同 animId 的新请求重播');
  assert.equal(an.name, 'running');
  assert.equal(actor.bhvAnimSeen.anim, 'thinking', '记忆里保留 animId 便于诊断');
  h.ctx.zuMascotDispose();
});

test('integration: 门面只有 pickAnim（无 pickAnimReq）时退回按 animId 记忆，不抛错', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const an = spriteOf(actor).animator;
  const bhv = h.ctx.zuPetBhv;
  delete bhv.pickAnimReq;
  bhv.__setPickAnim('thinking');
  h.ctx.zuMascotRenderStage(rec);
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(an.name, 'running');
  assert.deepEqual({ id: actor.bhvAnimSeen.id, anim: actor.bhvAnimSeen.anim }, { id: 'thinking', anim: 'thinking' }, '无请求身份时按 animId 记忆');
  h.ctx.zuMascotDispose();
});

test('integration: 睡姿——映射命中但扩展动作尚未挂载（位图未就绪）时钉静态 idle，不调 enterExt；挂载后下一拍切到扩展睡姿', () => {
  const pkg = Object.assign({}, DEMO_PKG, { key: 'local-glm-girl', id: 'glm-girl', displayName: '智谱娘' });
  const h = createHarness({ roster: {}, packages: [pkg], config: { enabledCustomIds: ['local-glm-girl'] } });
  h.ctx.zuPetAnimRtExtFor = (pk) => (pk === 'local-glm-girl' ? GLM_EXT : null);
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  const an = ad.animator;
  const bhv = h.ctx.zuPetBhv;
  h.setNow(20000);
  let extCalls = 0;
  const enterExt0 = an.enterExt.bind(an);
  an.enterExt = function () { extCalls++; return enterExt0.apply(null, arguments); };
  bhv.__cfg.sleep.poseSet = 'crouch';
  bhv.__setSleep('local-glm-girl', true, 'loop');
  an.enter('running', 1000, true);   // 先让动画处于非 idle，确认静态分支确实把它钉回 idle
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(extCalls, 0, '映射到了 sleep-crouch-loop 但扩展动作未挂载：不调 enterExt');
  assert.equal(an.name, 'idle', '钉静态 idle');
  assert.equal(actor.bhvSleepStatic, true, '静态标记置位（醒来归还的依据）');
  assert.ok(!actor.bhvSleepExt, '未占用扩展睡姿');
  an.attachExtActions(GLM_EXT.actionFrames);   // 位图就绪
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(extCalls, 1, '挂载后下一拍切到扩展睡姿');
  assert.equal(an.name, 'sleep-crouch-loop');
  assert.equal(actor.bhvSleepExt, 'sleep-crouch-loop');
  bhv.__setSleep('local-glm-girl', false, 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepExt, '');
  assert.equal(actor.bhvSleepStatic, false);
  h.ctx.zuMascotDispose();
});

test('integration: 键盘 T 与菜单「和我聊天(T)」同义——打开聊天浮窗（带 actor 锚点），不出碎碎念；睡着不响应；门面缺席才退回碎碎念', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  const press = (key) => kd(Object.assign({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'BODY' }, preventDefault() { this.pd = true; } }));
  const opens = [];
  h.ctx.zuPetChat = { open(pk, anchor) { opens.push({ pk, anchor }); return {}; } };
  enter();
  press('t');
  assert.deepEqual(opens.map((o) => o.pk), ['native:g'], 'T 打开聊天，petKey = 悬停 actor 的键');
  assert.ok(opens[0].anchor && typeof opens[0].anchor === 'object', '带 actor 锚点矩形（与菜单路径同款）');
  assert.equal(bhv.__calls.say.length, 0, '不再出碎碎念泡');
  press('T');
  assert.equal(opens.length, 2, '大写 T 同义');
  // 睡着不响应（菜单里「和我聊天」在睡眠态同样禁用）
  bhv.__setSleep('native:g', true, 'loop');
  press('t');
  assert.equal(opens.length, 2, '睡着不聊天');
  assert.equal(bhv.__calls.say.length, 0);
  // 门面缺席：退回本地碎碎念（零抛错）
  bhv.__setSleep('native:g', false, 'awake');
  h.ctx.zuPetChat = undefined;
  press('t');
  assert.equal(bhv.__calls.say.length, 1, '无聊天门面时 T 出碎碎念泡');
  assert.equal(bhv.__calls.say[0].kind, 'whisper');
  h.ctx.zuMascotDispose();
});

test('integration: 菜单「查看额度」无可查来源、「查询天气」未授权 / 已授权 —— 都有可见反馈，不静默无动作', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const bhv = h.ctx.zuPetBhv;
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const onSelect = menu.__opens[menu.__opens.length - 1].onSelect;
  const lastSay = () => bhv.__calls.say[bhv.__calls.say.length - 1];

  // 查看额度：manualQuery 回 false → 中性提示；回 true → 明细泡由 zuPetQuota 自己出（v600：点了就要看得到），菜单不叠第二条
  let qRet = false;
  let qArgs = null;
  h.ctx.zuPetQuota = { manualQuery(r, a) { qArgs = { rec: r, actor: a }; return qRet; } };
  onSelect('quota');
  assert.equal(bhv.__calls.say.length, 1, '无可查来源时给提示泡');
  assert.ok(/额度来源/.test(lastSay().text), lastSay().text);
  assert.equal(lastSay().rec, rec);
  assert.equal(qArgs.rec, rec, '把点击的舞台传给 manualQuery');
  assert.equal(qArgs.actor, actor, '把点击的宠物传给 manualQuery（明细泡出在它头上）');
  qRet = true;
  onSelect('quota');
  assert.equal(bhv.__calls.say.length, 1, '有来源时明细泡由 zuPetQuota 出，菜单不叠第二条');

  // 查询天气：未授权 → 指引去设置，零请求
  const env = { calls: [], cached: () => null };
  env.status = () => ({ ready: false });
  env.query = (mode, city, cb, pick) => { const rec = { mode, city }; if (pick) rec.pick = pick; env.calls.push(rec); env.pend = cb; };
  env.showBubble = (r, pk, view) => { env.calls.push({ bubble: pk, temp: view && view.temp }); };
  h.ctx.zuPetEnv = env;
  onSelect('weather');
  assert.equal(env.calls.length, 0, '未授权不发起任何查询');
  assert.ok(/天气查询授权/.test(lastSay().text), lastSay().text);

  // 已授权 + 有缓存：直接出天气泡
  env.cached = () => ({ temp: 21 });
  onSelect('weather');
  assert.deepEqual(env.calls, [{ bubble: 'native:g', temp: 21 }], '有缓存直接出泡');
  assert.equal(bhv.__calls.say.length, 2, '有缓存不出提示泡');

  // 已授权 + 无缓存：按配置发起一次查询；成功出天气泡，失败给中性提示
  env.status = () => ({ ready: true });
  let view = null;
  env.cached = () => view;
  bhv.__cfg.weather = { mode: 'city', city: '北京' };
  onSelect('weather');
  assert.deepEqual(env.calls[1], { mode: 'city', city: '北京' }, '按 sidecar 配置发起');
  view = { temp: 8 };
  env.pend({ ok: true });
  assert.deepEqual(env.calls[2], { bubble: 'native:g', temp: 8 }, '成功后出天气泡');
  assert.equal(bhv.__calls.say.length, 2, '查询成功不出提示');
  view = null;
  onSelect('weather');
  env.pend({ ok: false });
  assert.ok(/天气暂时查不到/.test(lastSay().text), lastSay().text);
  bhv.__cfg.weather = { mode: 'ip', city: null };
  onSelect('weather');
  assert.deepEqual(env.calls[env.calls.length - 1], { mode: 'ip', city: '' }, 'ip 模式不带城市');
  env.pend({ ok: false });
  // v594：手动模式没设城市 → 指引去设置填城市（真实门面本地拦截后回 no_city，不出查询）
  bhv.__cfg.weather = { mode: 'city', city: null };
  env.pickFor = () => ({ latitude: 1, longitude: 2 });
  onSelect('weather');
  assert.deepEqual(env.calls[env.calls.length - 1], { mode: 'city', city: '' }, '没城市时不带点选坐标');
  env.pend({ ok: false, error: 'no_city' });
  assert.ok(/还没有设置城市/.test(lastSay().text), lastSay().text);
  assert.ok(/天气与隐私/.test(lastSay().text), '指明去哪儿填');
  // 同名地点未选定 → 指引去设置里选，不说「天气暂时查不到」
  bhv.__cfg.weather = { mode: 'city', city: '北京' };
  env.pickFor = () => null;
  onSelect('weather');
  assert.deepEqual(env.calls[env.calls.length - 1], { mode: 'city', city: '北京' }, '没有点选记忆：只带城市名');
  env.pend({ ok: false, error: 'ambiguous' });
  assert.ok(/「北京」有多个同名地点/.test(lastSay().text), lastSay().text);
  assert.doesNotMatch(lastSay().text, /暂时查不到/);
  // 以前点选过候选：带上那次的坐标（主进程重启后也不用再选）
  env.pickFor = (city) => (city === '北京' ? { latitude: 39.9, longitude: 116.4 } : null);
  onSelect('weather');
  assert.deepEqual(env.calls[env.calls.length - 1], { mode: 'city', city: '北京', pick: { latitude: 39.9, longitude: 116.4 } }, '带点选记忆');
  env.pend({ ok: false });
  // v594：IP 粗定位档但 IP 授权没开（联网授权已开）→ 门面回 consent_required：指引去设置勾 IP 授权，不落「天气暂时查不到」
  bhv.__cfg.weather = { mode: 'ip', city: null };
  onSelect('weather');
  env.pend({ ok: false, error: 'consent_required' });
  assert.ok(/IP 粗定位/.test(lastSay().text), lastSay().text);
  assert.ok(/天气与隐私/.test(lastSay().text), '指明去哪儿勾');
  assert.doesNotMatch(lastSay().text, /暂时查不到/);
  // 英文界面（菜单打开时取语言）：五种回执的指引都是英文串
  h.ctx.state.lang = 'en';
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const onSelectEn = menu.__opens[menu.__opens.length - 1].onSelect;
  env.status = () => ({ ready: false });
  onSelectEn('weather');
  assert.ok(/turn on weather query consent/.test(lastSay().text), lastSay().text);
  env.status = () => ({ ready: true });
  bhv.__cfg.weather = { mode: 'city', city: null };
  env.pickFor = () => null;
  onSelectEn('weather');
  env.pend({ ok: false, error: 'no_city' });
  assert.ok(/No city set yet/.test(lastSay().text), lastSay().text);
  bhv.__cfg.weather = { mode: 'city', city: '北京' };
  onSelectEn('weather');
  env.pend({ ok: false, error: 'ambiguous' });
  assert.ok(/Several places share this name/.test(lastSay().text), lastSay().text);
  onSelectEn('weather');
  env.pend({ ok: false });
  assert.ok(/Weather is unavailable right now/.test(lastSay().text), lastSay().text);
  bhv.__cfg.weather = { mode: 'ip', city: null };
  onSelectEn('weather');
  env.pend({ ok: false, error: 'consent_required' });
  assert.ok(/IP locate/.test(lastSay().text), lastSay().text);
  assert.ok(/Weather & privacy/.test(lastSay().text), '英文指引指明去哪儿勾');
  h.ctx.zuMascotDispose();
});

test('wiring §5f: 播放动画子菜单显示动作名（中文 / 英文界面），不再显示内部 id（specs/smart-pet-animations.md §9）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  const openAnim = () => {
    menu.__opens.length = 0;
    cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
    return menu.__opens[menu.__opens.length - 1].items.find((it) => it.id === 'anim');
  };
  const ids = [...h.ctx.zuPetAnim.ids];
  const names = h.ctx.ZU_PET_ANIM_NAMES;

  // 中文界面：每条都是名表里的 zh 名；id、顺序、禁用态都不变
  const animZh = openAnim();
  const entriesZh = animZh.children.filter((it) => !it.sep);
  assert.equal(entriesZh.map((it) => it.id).join(','), ids.map((id) => 'anim:' + id).join(','), '子条目 id 与顺序不变');
  const zhById = {};
  entriesZh.forEach((it) => { zhById[it.id.slice(5)] = it; });
  assert.equal(zhById['balance-full'].label, '额度满溢');
  assert.equal(zhById.sleepCrouchStart.label, '蹲睡·入睡');
  assert.equal(zhById.running.label, '努力运行中');
  assert.equal(zhById.idle.label, '待机呼吸', '与预览页姿态按钮同一个叫法');
  for (const id of ids) {
    assert.equal(zhById[id].label, names[id].zh, id + ' 显示 zh 名');
    assert.notEqual(zhById[id].label, id, id + ' 不再显示内部 id');
  }

  // 英文界面：菜单打开时取语言，显示 en 名
  h.ctx.state.lang = 'en';
  const animEn = openAnim();
  const entriesEn = animEn.children.filter((it) => !it.sep);
  const enById = {};
  entriesEn.forEach((it) => { enById[it.id.slice(5)] = it; });
  assert.equal(enById['balance-full'].label, 'Quota full');
  assert.equal(enById.idle.label, 'Idle');
  for (const id of ids) assert.equal(enById[id].label, names[id].en, id + ' 显示 en 名');
  h.ctx.zuMascotDispose();

  // 第三方 sprite 宠（无受信扩展）：素材不可用的条目仍禁用并带原因，label 同样是动作名
  const s = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  s.ctx.zuMascotBoot();
  s.ctx.zuMascotNotify(s.composer);
  const srec = [...s.ctx.zuMascotStages.values()][0];
  const sactor = srec.actors.find((a) => a.entry);
  sactor.el._listeners.find((e) => e.type === 'contextmenu').fn({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const animS = s.ctx.zuPetMenu.__opens[s.ctx.zuPetMenu.__opens.length - 1].items.find((it) => it.id === 'anim');
  const disabledS = animS.children.filter((it) => it.disabled);
  assert.ok(disabledS.length > 0, '无扩展的 sprite 宠有素材不可用的条目');
  for (const it of disabledS) {
    assert.equal(it.label, names[it.id.slice(5)].zh, it.id + ' 禁用条目同样显示动作名');
    assert.equal(it.reason, '该伙伴当前素材不可用', it.id + ' 禁用原因不变');
  }
  s.ctx.zuMascotDispose();
});
