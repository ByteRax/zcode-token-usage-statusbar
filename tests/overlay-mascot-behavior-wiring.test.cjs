'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// PC4 行为接线测试：ANIM + SPRITE + PHYS + MASCOT 按生产字典序载入同一沙箱。
// P7/X14：V1 门面 zuPetBhv 已删——睡眠走 ZU_MASCOT_PC4_API（setSleepPhase 投影 /
// requestSleepIntent 经 setSleepIntentHook 捕获），菜单中性短句走 zuMascotPc4FactSay 真实 DOM
//（stage 内 .zu-pc4-bubble），配置经 zuPetClient.pc4View/pc4Patch/pc4Get 桩，天气经 pc4WeatherRefresh 桩。
const ANIM = readOverlayPart('05-pet-anim-core.js');
const SPRITE = readOverlayPart('05-pet-sprite.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');
const MASCOT = readOverlayPart('05-pixel-mascot.js');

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

  const pc4 = {
    viewDoc: opts.pc4View || { schemaVersion: 2, revision: 0, sleep: { defaultPose: 'random' }, pets: {},
      environment: { weather: { city: null, consent: false } }, roster: { primaryPetKey: null, enabledKeys: ['native:g'] }, companion: { workMode: 'chatty' } },
    patches: [], gets: 0, weatherRefresh: [],
  };
  const client = {
    get() {
      return { supported: true, probed: probeCalls.length > 0, packages, config: clientConfig, cfgRevision: 1, pc4HandshakeOk: true };
    },
    /* PC4 V2 桩（P7/X14：V1 zuPetBhv.cfg/setPrimary/say/requestAnim 已删——配置/主伙伴/中性提示/动画全走 V2） */
    pc4View: () => pc4.viewDoc,
    pc4Patch: (rev, patch, done) => { pc4.patches.push({ rev, patch }); Object.assign(pc4.viewDoc, { revision: (rev || 0) + 1 }); if (done) done({ ok: true, revision: (rev || 0) + 1 }); },
    pc4Get: (done) => { pc4.gets++; if (done) done({ ok: true, revision: pc4.viewDoc.revision, view: pc4.viewDoc }); },
    pc4WeatherRefresh: (payload, done) => { pc4.weatherRefresh.push(payload); const r = opts.weatherReply || { ok: true, snapshot: { city: '北京', country: '中国', temperatureC: 8.4, windKph: 12.3 } }; if (done) done(r); },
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
    // PC4 接线替身（真代码 ZU_MASCOT_PC4_API 由 MASCOT 分片提供）：额度门面 / 聊天门面按需注入
    zuPetMenu: opts.noMenu ? undefined : makeFakeMenu(),
    instances: opts.instances || [],
  };
  ctx.__pc4 = pc4;
  vm.createContext(ctx);
  vm.runInContext(ANIM, ctx);
  vm.runInContext(SPRITE, ctx);
  vm.runInContext(PHYS, ctx);
  vm.runInContext(MASCOT, ctx);
  return {
    ctx, head, body, surface, composer, docListeners, winListeners, win,
    probeCalls, setConfigCalls, persistCalls, subs, client, clientConfig, pc4,
    /* V2 睡眠驱动（镜像真实链路）：requestSleepIntent 写 manual 意图 + 乐观相位，setSleepPhase
     * 对齐里程碑（物理门读 intent==='manual' × 非 awake，单 setSleepPhase 不构成手动睡眠）。 */
    setSleepPhase(pk, phase) {
      const api = ctx.ZU_MASCOT_PC4_API;
      if (phase === 'awake' || phase === 'doze') {
        api.requestSleepIntent(pk, 'auto', false, 'test');
        api.setSleepPhase(pk, phase);
      } else {
        api.requestSleepIntent(pk, 'manual', true, 'test');
        api.setSleepPhase(pk, phase);   // enter 也显式对齐（manual&&on 对已睡相位的乐观改写是 no-op）
      }
    },
    /* 睡眠意图捕获：登记真实转发钩子（08-bridge 生产接线同款） */
    captureSleepIntents() {
      const got = [];
      ctx.ZU_MASCOT_PC4_API.setSleepIntentHook((pk, intent, on, source) => got.push({ pk, intent, on, source }));
      return got;
    },
    /* 事实气泡读取：stage 内 .zu-pc4-bubble 的 textContent（zuMascotPc4FactSay 真实 DOM） */
    factSays(recArg) {
      const rec = recArg || [...ctx.zuMascotStages.values()][0];
      if (!rec || !rec.stage) return [];
      return rec.stage.children
        .filter((c) => String(c.className || '').split(/\s+/).includes('zu-pc4-bubble'))
        .map((c) => String(c.title !== undefined ? c.title : (c.children[0] ? c.children[0].textContent : '')));
    },
    setNow(v) { now = v; },
    getNow() { return now; },
    setHidden(v) { opts.hidden = v; },
    setFocused(v) { focused = !!v; },
    setActiveElement(el) { activeEl = el; },
  };
}

function spriteOf(actor) { return actor && actor.adapter ? actor.adapter : null; }

/* ---------- §3 睡眠姿态 gating（原生，PC4 V2 投影驱动） ---------- */
test('wiring §3: 手动睡眠 enter/loop/exit 走睡姿三段（H sleepPose），拖拽优先级高于睡眠（PC4 V2 投影驱动）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  h.pc4.viewDoc.sleep = { defaultPose: 'crouch' };   // V2：sleep.defaultPose（pets.<key>.sleepPose inherit 回退它）

  // 姿态侦：zuMascotDraw 第 3 参是姿态名
  let lastPose = '';
  const realDraw = h.ctx.zuMascotDraw;
  h.ctx.zuMascotDraw = function (cctx, kind, pose) { lastPose = pose; return realDraw.apply(this, arguments); };

  h.setSleepPhase('native:g', 'loop');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouch', 'loop 段按 defaultPose=crouch 走 zuPetAnim.sleepPose');

  h.setSleepPhase('native:g', 'enter');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouchStart', 'enter 段');

  h.setSleepPhase('native:g', 'exit');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(lastPose, 'sleepCrouchEnd', 'exit 段（唤醒动画，物理已不钉睡着也要出）');

  // 拖拽/飞行压过睡眠：直接调 RenderActor（绕开 RenderStage 的同步物理步会把飞行体落定）
  h.setSleepPhase('native:g', 'loop');
  const nowR = h.ctx.Date.now();
  actor.dragging = true;
  h.ctx.zuMascotRenderActor(rec, actor, "", nowR, 1, false);
  assert.equal(lastPose, 'drag', '拖拽之下睡眠不生效');
  actor.dragging = false;
  actor.flying = true;
  h.ctx.zuMascotRenderActor(rec, actor, "", nowR, 1, false);
  assert.equal(lastPose, 'drag');
  actor.flying = false;

  // V2 表无记录 = 没睡着（X14：V1 门面兜底已删；60s 自动打盹已删，X06）
  const h2 = createHarness({ roster: { g: 1 } });
  h2.ctx.zuMascotBoot();
  h2.ctx.zuMascotNotify(h2.composer);
  const rec2 = [...h2.ctx.zuMascotStages.values()][0];
  let lastPose2 = '';
  const realDraw2 = h2.ctx.zuMascotDraw;
  h2.ctx.zuMascotDraw = function (cctx, kind, pose) { lastPose2 = pose; return realDraw2.apply(this, arguments); };
  h2.ctx.zuMascotRenderStage(rec2);
  assert.notEqual(lastPose2, 'sleeping', 'V2 表无记录即醒着（睡眠唯一权威是 runtime 投影）');
  h.ctx.zuMascotDispose();
  h2.ctx.zuMascotDispose();
});

/* ---------- §3 sprite 侧：扩展睡姿 + 巡逻让位（V2 投影驱动；一次性动画消费链已删 X14） ---------- */
test('wiring §3c: sprite 手动睡眠钉静态 idle/扩展睡姿，醒来归还状态机；巡逻让位', () => {
  const h = createHarness({ roster: {}, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  h.setNow(20000);

  h.setSleepPhase('local-demo', 'loop');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepStatic, true, '无扩展睡姿时钉静态 idle');
  assert.equal(ad.animator.name, 'idle');
  actor.patrol.nextAt = 1000;
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.patrol.until, 0, '睡着不巡逻');

  // 有扩展睡姿：defaultPose=crouch → sleepCrouch 走 enterExt loop
  ad.animator.attachExtActions({ sleepCrouch: [[0, 0, 120], [1, 0, 120]], sleepCrouchEnd: [[2, 0, 140]] });
  h.pc4.viewDoc.sleep = { defaultPose: 'crouch' };
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleepCrouch', '扩展睡姿经 enterExt');
  assert.equal(ad.animator.ext.loop, true, 'loop 段循环');
  assert.equal(actor.bhvSleepExt, 'sleepCrouch');

  h.setSleepPhase('local-demo', 'exit');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleepCrouchEnd', 'exit 段 end 一次性播放');

  h.setSleepPhase('local-demo', 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepStatic, false, '醒来归还 animator 状态机');
  assert.equal(actor.bhvSleepExt, '');
  h.ctx.zuMascotDispose();
});

/* ---------- §4 睡眠单击只唤醒（PC4：唤醒意图经 requestSleepIntent 上报，hook 捕获） ---------- */
test('wiring §4: 手动睡眠单击只唤醒——requestSleepIntent(manual,false,drag)、不进入拖拽、连击计数不受污染', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  h.setSleepPhase('native:g', 'loop');
  const intents = h.captureSleepIntents();

  const down = actor.el._listeners.find((e) => e.type === 'pointerdown').fn;
  down({ button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  assert.deepEqual(intents, [{ pk: 'native:g', intent: 'manual', on: false, source: 'drag' }], '显式唤醒带 drag 来源标注（V2 唯一路径，X14 V1 setSleep 兜底已删）');
  assert.equal(actor.dragging, false, '不进入拖拽（因此 EndDrag 连击分支不可达，无需补过滤）');
  assert.equal(actor.clicks.length, 0, '连击串零污染');
  assert.ok(actor.wakeUntil > 0, '本地 wakeUntil 短唤醒窗口');

  // 唤醒 exit 段过窗（1000ms 里程碑自推进）后单击照旧进拖拽（对照）
  h.setNow(h.getNow() + 1100);
  h.ctx.zuMascotTick();
  down({ button: 0, pointerId: 2, clientX: 10, clientY: 10, preventDefault() {} });
  assert.equal(actor.dragging, true);
  const up = h.winListeners.find((e) => e.type === 'pointerup').fn;
  up({ clientX: 10, clientY: 10 });
  assert.equal(actor.clicks.length, 1, '非睡眠单击照常进连击串');
  h.ctx.zuMascotDispose();
});

/* ---------- §5 右键菜单 ---------- */
test('wiring §5: 右键打开 zuPetMenu 全集——让位、取消拖拽、菜单项与睡眠禁用集（D5：碎碎念入口已删）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(menu.__opens.length, 1, 'zuPetMenu.open 一次');
  const opts = menu.__opens[0];
  assert.equal(opts.title, 'GLM 小智', '原生宠菜单标题用显示名');
  assert.equal(opts.subtitle, 'native:g');
  const ids = opts.items.map((it) => it.id).join(',');
  assert.equal(ids, 'chat,say,quota,weather,anim,sleep,pause,home,reload,settings,primary,exit', '菜单项全集（D5：含说句话/暂停陪伴；X01/X14：碎碎念项已删）');
  assert.equal(opts.items.every((it) => !it.disabled), true, '醒着时无禁用项');
  assert.equal(rec.menuYield, true, '舞台让位置位');

  // 打开即取消在途拖拽（D §2）
  actor.dragging = true;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  assert.equal(actor.dragging, false, '菜单打开取消在途拖拽');
  assert.equal(menu.__opens.length, 2);

  // 睡眠态：除 起来/回原位/设置/下场 外全部禁用且带 reason
  h.setSleepPhase('native:g', 'loop');
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const asleepOpts = menu.__opens[2];
  assert.equal(asleepOpts.subtitle, '睡觉中');
  const byId = {};
  asleepOpts.items.forEach((it) => { byId[it.id] = it; });
  for (const disId of ['chat', 'quota', 'weather', 'anim', 'reload', 'primary']) {
    assert.equal(byId[disId].disabled, true, disId + ' 睡眠禁用');
    assert.ok(byId[disId].reason, disId + ' 带 reason');
  }
  for (const enId of ['sleep', 'home', 'settings', 'exit']) {
    assert.equal(!byId[enId].disabled, true, enId + ' 睡眠仍可用');
  }
  assert.equal(byId.sleep.label.indexOf('起来') >= 0, true, '睡眠时按钮变「起来(S)」');
  h.ctx.zuMascotDispose();
});

test('wiring §5b: 菜单分发（PC4 V2）——sleep→意图上报/anim→playAnim/primary→pc4-patch/reload→pc4-get 与中性事实气泡', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  const settingsCalls = [];
  h.ctx.instances = [{ openMascotSettings: (host) => { settingsCalls.push(host); return true; } }];
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  const onSelect = menu.__opens[menu.__opens.length - 1].onSelect;
  const intents = h.captureSleepIntents();

  onSelect('sleep');
  assert.deepEqual(intents, [{ pk: 'native:g', intent: 'manual', on: true, source: 'menu' }], '睡觉项 → requestSleepIntent(manual,true,menu)，V2 唯一路径');
  h.setSleepPhase('native:g', 'loop');   // 乐观投影已被 requestSleepIntent 写入；这里对齐相位供后续用例

  onSelect('anim:happy');
  assert.equal(actor.extraPose, 'happy', '播放动画经 ZU_MASCOT_PC4_API.playAnim 消费（语义 id resolve 到原生姿态）');
  assert.ok(actor.extraUntil > h.ctx.Date.now(), '一次性动画窗口置位');

  h.ctx.zuPetChat = undefined;
  onSelect('chat');
  assert.ok(h.factSays(rec)[0].indexOf('更新主进程') >= 0, 'zuPetChat 缺席 → 中性事实气泡');

  onSelect('primary');
  assert.deepEqual(JSON.parse(JSON.stringify(h.pc4.patches)), [{ rev: 0, patch: { 'roster.primaryPetKey': 'native:g' } }], '设为主伙伴 → V2 pc4-patch（roster.primaryPetKey，期望版本取视图 revision）');

  onSelect('home');
  assert.equal(actor.x, actor.homeX, '回到原位');
  assert.equal(actor.userPlaced, false);

  onSelect('settings');
  assert.deepEqual(settingsCalls, [rec.host], '宠物设置走既有 openMascotSettings 链');

  onSelect('reload');
  assert.equal(h.pc4.gets, 1, '重载配置 = 强制 pc4-get 重读权威配置并刷新视图缓存');

  // 内部关闭路径（Esc/外点/选中都走 B 内部 close）→ onClose 钩子即时还原让位，不必等下一拍对账
  menu.simulateInternalClose();
  assert.equal(rec.menuYield, false, '菜单已关 → 让位即时还原（onClose）');
  h.ctx.zuMascotTick();
  assert.equal(rec.menuYield, false, '对账拍不回滚已还原的让位');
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
  // 观测让位标记与开菜单的操作序列：旧还原必须发生在新让位之前（反过来会把新让位冲掉）
  const seq = [];
  let yv = rec.menuYield;
  Object.defineProperty(rec, 'menuYield', { configurable: true, get: () => yv, set: (v) => { seq.push('yield:' + v); yv = v; } });
  const origOpen = menu.open;
  menu.open = function (o) { seq.push('open'); return origOpen.call(this, o); };
  seq.length = 0;
  cmOf(cActor)(openEv);   // 换一只伙伴开菜单：先把旧菜单关掉（旧实例 onClose 还原），新实例随后才让位
  assert.equal(menu.__isOpen(), true, '新菜单开着');
  assert.deepEqual(seq, ['yield:false', 'yield:true', 'open'], '旧还原先于新让位落位（mascot 先收旧菜单再让位再 open；顺序反了会把新让位冲掉）');
  Object.defineProperty(rec, 'menuYield', { configurable: true, writable: true, value: yv });
  menu.open = origOpen;
  h.ctx.zuMascotTick();
  assert.equal(rec.menuYield, true, '菜单开着：对账拍不误还原');
  menu.close(false);
  assert.equal(rec.menuYield, false, '门面 close → onClose 还原');

  // 无 onClose 的门面（旧代/假门面）：对账兜底仍然还原
  const realOpen = menu.open;
  menu.open = (o) => { const oo = Object.assign({}, o); delete oo.onClose; return realOpen(oo); };
  cmOf(gActor)(openEv);
  assert.equal(rec.menuYield, true);
  menu.simulateInternalClose();
  assert.equal(rec.menuYield, true, '没有钩子：关闭当下未还原');
  h.ctx.zuMascotTick();
  assert.equal(rec.menuYield, false, '下一拍对账兜底还原');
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

test('wiring §5c-2: 第三方在场时原生下场也即时拆演员（v843——mode 坍缩 custom 后重建指纹必须显式含原生阵容）', () => {
  const h = createHarness({ roster: { g: 1 }, packages: [DEMO_PKG], config: { enabledCustomIds: ['local-demo'] } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  assert.ok(rec.actors.some((a) => a.kind === 'glm'), '前置：glm 在场');
  assert.ok(rec.actors.some((a) => a.entry), '前置：第三方 sprite 同台');
  const keyBefore = h.ctx.zuMascotStageKey();
  const menu = h.ctx.zuPetMenu;
  const glm = rec.actors.find((a) => a.kind === 'glm');
  const cm = glm.el._listeners.find((e) => e.type === 'contextmenu').fn;
  cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 });
  menu.__opens[menu.__opens.length - 1].onSelect('exit');
  assert.equal(h.ctx.state.mascotRoster.g, 0, 'roster 键置 0');
  assert.notEqual(h.ctx.zuMascotStageKey(), keyBefore, '原生阵容变化必须改变重建指纹（第三方在场 mode 恒 custom，指纹缺席原生段则舞台不重建、演员滞留台上）');
  assert.equal(rec.actors.some((a) => a.kind === 'glm'), false, 'glm 演员已随 SyncEnabled 重建拆掉');
  assert.equal(rec.actors.some((a) => a.entry), true, '第三方 sprite 仍在场');
  assert.equal(h.ctx.state.mascotEnabled, 1, '第三方在场 master 保持');
  h.ctx.zuMascotDispose();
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
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const leave = actor.el._listeners.find((e) => e.type === 'pointerleave').fn;
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  const mk = (over) => Object.assign({ key: 's', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'BODY' }, preventDefault() { this.pd = true; } }, over);
  const intents = h.captureSleepIntents();   // 捕获器只记录测试内的真实按键意图（相位对齐走 setSleepPhase 直驱，不写意图）

  // 无悬停不触发
  kd(mk({ key: 's' }));
  assert.equal(intents.length, 0, '无悬停不触发');

  enter();
  assert.equal(h.ctx.zuMascotHoverActor, actor, 'enter 维护悬停 actor');
  kd(mk({ key: 's' }));
  assert.deepEqual(intents, [{ pk: 'native:g', intent: 'manual', on: true, source: 'key' }], 'S 睡觉 → requestSleepIntent(manual,true,key)');
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'loop');   // 相位对齐不经 requestSleepIntent（不写意图）

  kd(mk({ key: 'S' }));
  assert.deepEqual(intents[1], { pk: 'native:g', intent: 'manual', on: false, source: 'key' }, '大写 S 起来');

  // T：聊天门面在 → 打开聊天（无碎碎念兜底，X01/X14）
  const opens = [];
  h.ctx.zuPetChat = { open(pk, anchor) { opens.push({ pk, anchor }); return {}; } };
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'awake');
  kd(mk({ key: 't' }));
  assert.deepEqual(opens.map((o) => o.pk), ['native:g'], 'T 打开聊天');
  assert.equal(h.factSays(rec).length, 0, 'T 不再出碎碎念泡');

  // 门：文本输入、修饰键、IME、modal、无悬停
  kd(mk({ target: { tagName: 'TEXTAREA' } }));
  kd(mk({ target: { tagName: 'INPUT' } }));
  kd(mk({ target: { isContentEditable: true } }));
  kd(mk({ ctrlKey: true }));
  kd(mk({ metaKey: true }));
  kd(mk({ shiftKey: true }));
  kd(mk({ isComposing: true }));
  // modal 门只认打开态：设置面板开过一次后节点常驻 DOM（关闭只摘 .open），关闭态不得挡 T/S（真机回归）
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'awake');
  const closed = makeEl('DIV', { className: 'panel zu-settings zusage-panel' });
  h.body.appendChild(closed);
  kd(mk({}));
  assert.equal(intents.length, 3, '关闭态设置面板留在 DOM：S 照常生效');
  h.ctx.ZU_MASCOT_PC4_API.setSleepPhase('native:g', 'awake');   // S 键已把乐观投影置回入睡，显式唤醒再验 T
  kd(mk({ key: 't' }));
  assert.equal(opens.length, 2, '关闭态设置面板留在 DOM：T 照常开聊天');
  const dlg = makeEl('DIV', { className: 'panel zu-settings zusage-panel open' });
  h.body.appendChild(dlg);
  kd(mk({}));
  kd(mk({ key: 't' }));
  h.body.removeChild(dlg);
  assert.equal(intents.length, 3, '打开态设置面板在场：S 不生效');
  assert.equal(opens.length, 2, '打开态设置面板在场：T 不生效');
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
  assert.equal(intents.length, 3, '以上门全部拦截');
  assert.equal(opens.length, 2, '紧凑弹窗 / 宠物对话框在场：T 不生效');

  leave();
  assert.equal(h.ctx.zuMascotHoverActor, null, 'leave 清空悬停 actor');
  kd(mk({}));
  assert.equal(intents.length, 3, '离开后 S 不生效');
  assert.equal(opens.length, 2, '离开后 T 不生效');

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
test('wiring §7: dispose 摘键盘监听、清悬停/菜单引用（X14：V1 门面 dispose 与 E 额度钩子已删）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  actor.el._listeners.find((e) => e.type === 'pointerenter').fn();
  assert.equal(h.ctx.zuMascotHoverActor, actor);

  assert.equal(h.docListeners.filter((e) => e.type === 'keydown').length, 1, '在世时键盘监听在');
  h.ctx.zuMascotDispose();
  assert.equal(h.ctx.zuMascotHoverActor, null, '悬停引用清空');
  assert.equal(h.docListeners.filter((e) => e.type === 'keydown').length, 0, 'dispose 摘全局键盘监听（T/S 失效）');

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

/* ---------- §1 补充：依赖缺席全程零抛错（PC4：钩子缺=无睡眠投影不崩溃，X14） ---------- */
test('wiring §8: 菜单组件缺席时 tick/notify/菜单/键盘零抛错零行为', () => {
  const h = createHarness({ roster: { g: 1 }, noMenu: true });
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

test('integration: 智谱娘专属——V2 playAnim 语义动画经 animations 映射播扩展帧（thinking→ext-think、balance-low→bag-hollow）', () => {
  const pkg = Object.assign({}, DEMO_PKG, { key: 'local-glm-girl', id: 'glm-girl', displayName: '智谱娘' });
  const h = createHarness({ roster: {}, packages: [pkg], config: { enabledCustomIds: ['local-glm-girl'] } });
  h.ctx.zuPetAnimRtExtFor = (pk) => (pk === 'local-glm-girl' ? GLM_EXT : null);   // H 运行时的 TTL 缓存读取
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => a.entry);
  const ad = spriteOf(actor);
  ad.animator.attachExtActions(GLM_EXT.actionFrames);
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.playAnim('local-glm-girl', 'r1', 'thinking'), true, '语义动画命中扩展映射');
  assert.equal(ad.animator.name, 'ext-think', '语义 thinking → 扩展 ext-think（经 extInfo resolve，不会回落通用 running 行）');
  assert.equal(ad.animator.once, true, '一次性播放');
  assert.equal(h.ctx.ZU_MASCOT_PC4_API.playAnim('local-glm-girl', 'r2', 'balance-low'), true);
  assert.equal(ad.animator.name, 'bag-hollow', '余额档4 → bag-hollow');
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
  h.pc4.viewDoc.sleep = { defaultPose: 'crouch' };
  h.setSleepPhase('local-glm-girl', 'enter');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-start', 'enter 段（姿态名经 extActionFor 映射到扩展 id）');
  h.setSleepPhase('local-glm-girl', 'loop');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-loop', 'loop 段循环');
  assert.equal(ad.animator.ext.loop, true);
  h.setSleepPhase('local-glm-girl', 'exit');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(ad.animator.name, 'sleep-crouch-end', 'exit 段 end 一次性播放');
  assert.equal(actor.bhvSleepExt, 'sleep-crouch-end');
  h.setSleepPhase('local-glm-girl', 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepExt, '', '醒来归还');
  h.ctx.zuMascotDispose();
});

/* P7/X14：V1 pickAnimReq「按请求身份记忆重播」的消费链已随 05-pet-behavior-runtime 删除；
 * V2 一次性动画去重（requestId LRU ≤8）锁在表现层 tests/overlay-pet-companion-stage.test.cjs，
 * mascot 侧只保留 playAnim 的执行与降级（FALLBACK_POSE → 无动画不空帧，同见 stage 测试）。 */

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
  h.pc4.viewDoc.sleep = { defaultPose: 'crouch' };
  h.setSleepPhase('local-glm-girl', 'loop');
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
  h.setSleepPhase('local-glm-girl', 'awake');
  h.ctx.zuMascotRenderStage(rec);
  assert.equal(actor.bhvSleepExt, '');
  assert.equal(actor.bhvSleepStatic, false);
  h.ctx.zuMascotDispose();
});

test('integration: 键盘 T 与菜单「和我聊天(T)」同义——打开聊天浮窗（带 actor 锚点）；睡着不响应；聊天缺席零抛错零动作（X01/X14：碎碎念兜底已删）', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const enter = actor.el._listeners.find((e) => e.type === 'pointerenter').fn;
  const kd = h.docListeners.find((e) => e.type === 'keydown').fn;
  const press = (key) => kd(Object.assign({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'BODY' }, preventDefault() { this.pd = true; } }));
  const opens = [];
  h.ctx.zuPetChat = { open(pk, anchor) { opens.push({ pk, anchor }); return {}; } };
  enter();
  press('t');
  assert.deepEqual(opens.map((o) => o.pk), ['native:g'], 'T 打开聊天，petKey = 悬停 actor 的键');
  assert.ok(opens[0].anchor && typeof opens[0].anchor === 'object', '带 actor 锚点矩形（与菜单路径同款）');
  assert.equal(h.factSays(rec).length, 0, '不出碎碎念泡');
  press('T');
  assert.equal(opens.length, 2, '大写 T 同义');
  // 睡着不响应（菜单里「和我聊天」在睡眠态同样禁用）
  h.setSleepPhase('native:g', 'loop');
  press('t');
  assert.equal(opens.length, 2, '睡着不聊天');
  // 聊天门面缺席：零动作零抛错（V1 碎碎念回退已删）
  h.setSleepPhase('native:g', 'awake');
  h.ctx.zuPetChat = undefined;
  press('t');
  assert.equal(opens.length, 2, '无聊天门面时零动作');
  assert.equal(h.factSays(rec).length, 0);
  h.ctx.zuMascotDispose();
});

test('integration: 菜单「查看额度」「查询天气」（PC4 V2）——都有可见反馈，不静默无动作', () => {
  const h = createHarness({ roster: { g: 1 } });
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer);
  const rec = [...h.ctx.zuMascotStages.values()][0];
  const actor = rec.actors.find((a) => !a.entry);
  const menu = h.ctx.zuPetMenu;
  const cm = actor.el._listeners.find((e) => e.type === 'contextmenu').fn;
  const openMenu = () => { menu.__opens.length = 0; cm({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 }); return menu.__opens[menu.__opens.length - 1].onSelect; };
  const lastFact = () => { const f = h.factSays(rec); return f[f.length - 1] || ''; };

  // 查看额度：manualQuery 回 false → 中性事实气泡；回 true → 明细泡由 zuPetQuota 自己出（v600：点了就要看得到），菜单不叠第二条
  let qRet = false;
  let qArgs = null;
  h.ctx.zuPetQuota = { manualQuery(r, a) { qArgs = { rec: r, actor: a }; return qRet; } };
  let onSelect = openMenu();
  onSelect('quota');
  assert.equal(h.factSays(rec).length, 1, '无可查来源时给事实气泡');
  assert.ok(/额度来源/.test(lastFact()), lastFact());
  assert.equal(qArgs.rec, rec, '把点击的舞台传给 manualQuery');
  assert.equal(qArgs.actor, actor, '把点击的宠物传给 manualQuery（明细泡出在它头上）');
  qRet = true;
  onSelect('quota');
  assert.equal(h.factSays(rec).length, 1, '有来源时明细泡由 zuPetQuota 出，菜单不叠第二条');

  // 查询天气（V2）：未授权/未选城 → 指引去环境区，零请求
  h.pc4.viewDoc.environment = { weather: { city: null, consent: false } };
  onSelect = openMenu();
  onSelect('weather');
  assert.equal(h.pc4.weatherRefresh.length, 0, '未授权不发起任何查询');
  assert.ok(/天气查询授权/.test(lastFact()), lastFact());

  // 已授权 + 已选城：pc4WeatherRefresh(manual) 一次；成功 → 事实气泡带气温与署名
  h.pc4.viewDoc.environment = { weather: { city: { placeId: 'p-x', city: '北京', admin1: '', countryCode: 'CN' }, consent: true } };
  onSelect('weather');
  assert.deepEqual(JSON.parse(JSON.stringify(h.pc4.weatherRefresh)), [{ consent: true, mode: 'manual' }], '按 V2 授权态发起手动刷新');
  assert.ok(/气温/.test(lastFact()) && /Open-Meteo/.test(lastFact()), '成功气泡带气温与 Open-Meteo 署名：' + lastFact());

  // 失败 → 中性提示（cancelled 静默不打扰）
  h.opts_weatherReply = null;
  h.pc4.weatherRefresh.length = 0;
  const origClient = h.ctx.zuPetClient;
  h.ctx.zuPetClient = Object.assign(Object.create(origClient), {
    pc4WeatherRefresh: (payload, done) => { h.pc4.weatherRefresh.push(payload); done({ ok: false, error: 'backoff' }); },
  });
  onSelect('weather');
  assert.ok(/天气暂时查不到/.test(lastFact()), lastFact());
  h.ctx.zuPetClient = Object.assign(Object.create(origClient), {
    pc4WeatherRefresh: (payload, done) => { h.pc4.weatherRefresh.push(payload); done({ ok: false, error: 'cancelled' }); },
  });
  onSelect('weather');
  assert.ok(/天气暂时查不到/.test(lastFact()), 'cancelled 回执不出提示泡（同 petKey 事实气泡顶替制，内容不变）');

  // 英文界面（菜单打开时取语言）：指引与署名都是英文串
  h.ctx.state.lang = 'en';
  h.pc4.viewDoc.environment = { weather: { city: null, consent: false } };
  onSelect = openMenu();
  onSelect('weather');
  assert.ok(/pick a city and allow weather query/.test(lastFact()), lastFact());
  h.ctx.zuMascotDispose();
});

test('wiring §5f: 播放动画子菜单显示动作名（中文 / 英文界面），不再显示内部 id', () => {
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
