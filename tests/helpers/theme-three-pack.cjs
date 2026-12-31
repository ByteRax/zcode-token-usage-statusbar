'use strict';
/* 三真包并发夹具（RaxBox 2.1 W1-A09；IF-v1 §1／§2／§3）。
 *
 * 从 src/theme-pack 真实拼装 snowtale／frostrink／obsidian 三个包的工厂源（经 theme-pack-load.cjs
 * 的加法扩展 buildPackFactorySourceFor，拼法与构建器 assemble_package_bytes 同序），加载进
 * 同一个 vm 上下文、共享同一个假 window——对应真实宿主「同窗所有主题包同处隔离世界 1010」的语义
 * （IF-v1 §1：任何 window.__rax* 全局必须按实例区分所有权）。Core 会话（真源码 05-theme-client /
 * 05-theme-stats / 05-theme-session，按 theme-multi-v3 的分片拼法）跑在主世界；两世界只经
 * structuredClone 桥通信（theme-bridge-stack 96–119 的 mkWorld／post 法）。
 *
 * 包世界的激活走真引导头形态：__raxRegister 把包工厂原文登记进模块表，再
 * __raxRequire(entry).pkg.activate({ instance, nonce, themeId, version, lockDigest, lang, tokens,
 * post })（与 domain-theme.cjs bootScript 同型）。依赖：pixi/fx 用与 bridge-stack 同形的桩包；
 * 三个 schema 包用各包 01-config.js 的真 spec 充当（packSettingsSpecOf）。
 *
 * 夹具 API（createThreePackWorld 返回）：
 * - setActive(ids)           发布快照（带锁），Core 自动发 theme-load；answerLoads() 按包激活真工厂并应答
 * - emitTrial({themeId,...}) trial 事件路径挂载（先激活包世界再投事件，hello 不丢）；emitEvent(evt) 直投事件
 * - activateStub({themeId, version, caps}) 旧形状桩包（无 caps 可选），供旧包反证钉
 * - waitAllReady()           等三包 ready＋firstFrame 到达（夹具可用性证据）
 * - diags()/diagRow(id)/diagFn()/diagOwner()   读 window.__raxThemeDiags／按实例取行（函数与纯数据行
 *                              双形态兼容，IF-v1 §3.1 v1.0.1 勘误）／单入口与其归属
 * - envFrames(instance)／eventFrames(instance)／pkgFrames(type)／status()／drops()
 * - envLease                 Core 发出的前景槽 acquire／release／revoke 记录（IF-v1 §4 单租约）
 * - flushMainTimers()／pump()  env 去抖／ai 节拍走主世界手动定时器；包 rAF／定时器随 pump 放行
 *
 * W2-A09 加法扩展（默认不传 opts.clock 时与 W1 行为逐字节一致）：
 * - createThreePackWorld({ clock })        传入 tests/helpers/snowfx-test-clock.cjs 的 createThemeTestClock()
 *                              实例＝拨钟模式：包世界 performance／rAF／定时器、包 1Hz interval、
 *                              Core 会话 nowMs（opts.now 注入）都走同一条可拨时间轴——Core 的
 *                              linkReport ≤4Hz 速率门与包的闲置／结冰时长由此确定性可测。
 * - advance(ms, {step})        拨钟模式专用：按 step 步进推进时钟（每步跑一批 rAF 帧＋到期定时器＋主世界手动定时器）。
 * - mountStubLive({themeId, version, caps})  旧形状桩包走 theme-load 真挂载为 live（可声明 caps.link 等）——
 *                              W2 的真 SnowTale 尚未落地（A03/A4 未集成），link 消费者用它顶位断言「收到帧」。
 * - activeIds()                最近一次发布快照的 activeThemeIds。
 * - session.policyChanged()    透传 zuThemeSession.policyChanged（link／policy 偏好沿触发，IF-v1.1 §B.1/§C）。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pack = require('./theme-pack-load.cjs');

const OVERLAY_DIR = path.join(pack.ROOT, 'src', 'overlay');
const SESSION_FILES = ['05-theme-client.js', '05-theme-stats.js', '05-theme-session.js'];

const THEME_IDS = ['snowtale', 'frostrink', 'obsidian'];
const HEX = '0123456789abcdef';
/* 实例身份按主题固定（与挂载顺序无关，跨六个顺序可对账）：live 1/2/3、trial 4/5/6、桩包 8/9。 */
const LIVE_ID = { snowtale: '1', frostrink: '2', obsidian: '3' };
const TRIAL_ID = { snowtale: '4', frostrink: '5', obsidian: '6' };
const NONCE_OF = { snowtale: 'a', frostrink: 'b', obsidian: 'c', stub: 'd', stubTrial: 'e' };
const repeat32 = (c) => c.repeat(32);
const digest64 = (c) => (c + '0').repeat(32);   /* c 必须是十六进制字符，产 64 位小写 hex */

/* 依赖桩包（与 theme-bridge-stack.test.cjs 同形）：pixi 给 11 名；fx 运行时桩让 snowtale GPU 挂载成功。 */
const FACTORY = (body) => '(function (__raxRequire, __raxExports) {\n"use strict";\n' + body + '\n})\n';
const PIXI_STUB = FACTORY('\n'.concat(['Application', 'Container', 'Sprite', 'Graphics', 'Texture', 'CanvasSource', 'Shader', 'RendererType', 'Rectangle', 'Mesh', 'Geometry']
  .map((n) => '__raxExports.' + n + ' = class ' + n + ' {};').join('\n')));
const FX_STUB = FACTORY(`
__raxExports.raxCreateShaderLayer = function () { return {}; };
__raxExports.raxCreateSurfaceRegistry = function () { return { replace: function () { return 0; }, findLedge: function () { return null; }, floors: function () { return []; }, list: function () { return []; }, dispose: function () {} }; };
__raxExports.raxCreateThemeFxRuntime = function (opts) {
  var runtime = { opts: opts, scene: null, mounted: false, disposed: false, events: { on: function () { return function () {}; } },
    setScene: function (scene) { this.scene = scene; },
    mount: function () { this.mounted = true; if (this.scene && typeof this.scene.mount === "function") this.scene.mount({ stage: { addChild: function () {} }, app: { renderer: { resolution: 2 } } }); return Promise.resolve(true); },
    getStatus: function () { return { renderer: this.mounted ? "pixi" : "none", frames: 0 }; },
    pause: function () {}, resume: function () {},
    dispose: function () { this.disposed = true; if (this.scene && typeof this.scene.dispose === "function") this.scene.dispose(); } };
  return runtime;
};`);

/* 工厂源与 schema 模块按包备忘（字符串拼接一次；vm 求值仍随世界重跑，世界间不共享状态）。 */
const sourceMemo = new Map();
function packFactorySource(packId) {
  if (!sourceMemo.has(packId)) sourceMemo.set(packId, pack.buildPackFactorySourceFor(packId));
  return sourceMemo.get(packId);
}
function packMeta(packId) {
  return { entryKey: packId + '@' + pack.packEntryVersionOf(packId), schemaKey: pack.packSchemaKeyOf(packId), version: pack.packEntryVersionOf(packId), spec: pack.packSettingsSpecOf(packId) };
}

/* 旧形状桩包（反证钉用）：hello→ready（版本自报；声明了 caps 就随 ready 上报，IF §2.1）、
 * mount→firstFrame，信封校验与真包同口径；与真包一样自登记 window message 监听（真引导不代收入站帧）。
 * W2-A09：ready 帧此前不带 caps——link 能力顶位桩（mountStubLive）需要 caps 真正参与协商。 */
function stubFactorySource(themeId, version, caps) {
  const readyExtra = caps ? ', caps: ' + JSON.stringify(caps) : '';
  return FACTORY('__raxExports.pkg = { hostApi: 1, id: ' + JSON.stringify(themeId) + ', version: ' + JSON.stringify(version) + (caps ? ', caps: ' + JSON.stringify(caps) : '') + ',\n' +
    'activate: function (boot) {\n' +
    '  var inst = { handle: function (m) {\n' +
    '    if (!m || m.__raxTheme !== boot.nonce || m.dir !== "host" || m.instance !== boot.instance) return false;\n' +
    '    if (m.type === "hello") { boot.post({ __raxTheme: boot.nonce, dir: "pkg", instance: boot.instance, type: "ready", hostApi: 1, version: ' + JSON.stringify(version) + readyExtra + ' }); return true; }\n' +
    '    if (m.type === "mount") { boot.post({ __raxTheme: boot.nonce, dir: "pkg", instance: boot.instance, type: "firstFrame", t: 1 }); return true; }\n' +
    '    return true; }, dispose: function () {} };\n' +
    '  window.addEventListener("message", function (ev) { try { inst.handle(ev.data); } catch (e) {} });\n' +
    '  return inst;\n' +
    '} };');
}

/* 包世界引导头（与 domain-theme.cjs bootScript 的主脚本同型）：模块表＋require/register＋激活。 */
const BOOT_HEAD = [
  'var M = Object.create(null);',
  'function __raxRequire(k) { var m = M[k]; if (!m) throw new Error("rax theme: missing package " + k); return m; }',
  'function __raxRegister(k, f) { var e = {}; f(__raxRequire, e); M[k] = Object.freeze(e); }',
  'function __raxActivate(entry, boot) { var p = __raxRequire(entry).pkg; if (!p || typeof p.activate !== "function") throw new Error("rax theme: entry missing pkg.activate"); return p.activate(boot); }',
].join('\n');

function createThreePackWorld(opts = {}) {
  const clock = opts.clock || null;   /* 拨钟模式（W2-A09 加法）：同一条时间轴喂包世界与 Core 会话 */
  const meta = {};
  for (const id of THEME_IDS) meta[id] = packMeta(id);

  /* 1) 共享 DOM（三包同窗同文档）；Core 建的图层要有完整属性面，包按实例 id 查回（bridge-stack 法）。 */
  const dom = pack.makeThemeDom(opts.rects || {}, Object.assign({ make2dContext: pack.makeCtxStub, clock }, opts.dom || {}));
  /* 共享 DOM 补面（夹具侧，只加不改）：obsidian 的调色板把属性写在 documentElement 上，makeThemeDom
   * 的 documentElement 只有 classList/getAttribute——补最小属性面（读回仍走原 getAttribute）。 */
  if (typeof dom.doc.documentElement.setAttribute !== 'function') {
    const docElAttrs = new Map();
    dom.doc.documentElement.setAttribute = (k, v) => { docElAttrs.set(k, String(v)); };
    dom.doc.documentElement.removeAttribute = (k) => { docElAttrs.delete(k); };
  }
  const made = [];
  const origCreate = dom.doc.createElement;
  dom.doc.createElement = (tag) => {
    if (String(tag).toLowerCase() === 'canvas') return origCreate(tag);
    const node = dom.makeLayer();
    delete node._attrs['data-zu-theme-layer'];
    node.setAttribute = (name, v) => { node._attrs[name] = String(v); };
    node.hasAttribute = (name) => Object.hasOwn(node._attrs, name);
    node.removeAttribute = (name) => { delete node._attrs[name]; };
    node.style = { cssText: '', visibility: '' };
    made.push(node);
    return node;
  };
  const origQuery = dom.doc.querySelector;
  dom.doc.querySelector = (sel) => {
    const m = /^\[data-zu-theme-(instance|slot)="([0-9a-f]{32})"\]$/.exec(sel);
    if (m) return made.find((n) => n.getAttribute('data-zu-theme-' + m[1]) === m[2]) || null;
    return origQuery(sel);
  };

  /* 2) 双世界桥：出站消息一律 structuredClone 后派发给两个世界的 message 监听。 */
  const worlds = [];
  const traffic = [];
  const post = (from, msg) => {
    const data = structuredClone(msg);
    traffic.push({ dir: data.dir, instance: data.instance, type: data.type, data });
    for (const w of worlds) for (const fn of w.listeners) fn({ source: w.win, data });
  };
  const mkWorld = (base) => {
    const w = { listeners: [], win: base };
    w.win.addEventListener = (type, fn) => { if (type === 'message') w.listeners.push(fn); };
    w.win.removeEventListener = (type, fn) => { if (type === 'message') w.listeners = w.listeners.filter((x) => x !== fn); };
    w.win.postMessage = (msg) => post(w.win, msg);
    worlds.push(w);
    return w;
  };

  /* 3) 包世界：一个 vm 上下文、一个共享 window；frostrink 的 1Hz 轮询用 setInterval（补最小面）。
   * 拨钟模式下 interval 挂到时钟时间轴上自续（到期即触发）；非拨钟模式维持 W1 语义（收集不自动触发）。 */
  const packIntervals = new Map();
  let packIntervalSeq = 0;
  const packBase = Object.create(dom.win);
  packBase.setInterval = (fn, ms) => {
    const id = ++packIntervalSeq;
    const rec = { fn, ms, h: null };
    packIntervals.set(id, rec);
    if (clock) {
      const tick = () => { if (!packIntervals.has(id)) return; rec.h = clock.setTimeout(tick, rec.ms); rec.fn(); };
      rec.h = clock.setTimeout(tick, rec.ms);
    }
    return id;
  };
  packBase.clearInterval = (id) => {
    const rec = packIntervals.get(id);
    if (rec && rec.h !== null && clock) clock.clearTimeout(rec.h);
    packIntervals.delete(id);
  };
  const packWorld = mkWorld(packBase);
  const ctxB = vm.createContext({
    window: packWorld.win, document: dom.doc, performance: dom.win.performance, console,
    setTimeout: clock ? clock.setTimeout : setTimeout,   /* 拨钟模式：包的裸 setTimeout 也走时钟 */
    clearTimeout: clock ? clock.clearTimeout : clearTimeout,
  });
  ctxB.__raxTokens = pack.PACK_TOKENS;
  vm.runInContext(BOOT_HEAD, ctxB, { filename: 'zusage-theme://three-pack-boot' });
  const registerFactory = (key, source) => vm.runInContext('__raxRegister(' + JSON.stringify(key) + ', (' + source + '))', ctxB, { filename: key, timeout: 30000 });
  const registerModule = (key, value) => {
    ctxB.__raxModule = value;
    vm.runInContext('__raxRegister(' + JSON.stringify(key) + ', (function (__raxRequire, __raxExports) { "use strict"; __raxExports.schema = __raxModule.schema; }))', ctxB, { filename: key });
  };
  registerFactory('pixi@8.23.0', PIXI_STUB);
  registerFactory('fx@1.1.0', FX_STUB);
  for (const id of THEME_IDS) registerModule(meta[id].schemaKey, { schema: meta[id].spec });   /* 依赖先登记（真引导按 topo 序） */
  for (const id of THEME_IDS) registerFactory(meta[id].entryKey, packFactorySource(id));
  const stubSeq = { n: 0 };
  const activateInPackWorld = (themeId, instance, nonce, { mode = 'live', lockDigest = digest64('1'), version } = {}) => {
    const m = meta[themeId];
    const entry = m ? m.entryKey : null;
    if (entry && !version) version = m.version;
    const inst = vm.runInContext('__raxActivate(' + JSON.stringify(entry) + ', { instance: ' + JSON.stringify(instance) + ', nonce: ' + JSON.stringify(nonce) +
      ', themeId: ' + JSON.stringify(themeId) + ', version: ' + JSON.stringify(version) + ', lockDigest: ' + JSON.stringify(lockDigest) +
      ', lang: "zh", tokens: __raxTokens, post: function (m) { window.postMessage(m, "*"); } })', ctxB, { filename: (entry || themeId) + '@' + instance.slice(0, 4), timeout: 30000 });
    instances.set(instance, { themeId, instance, nonce, mode, lockDigest, version, inst });
    return inst;
  };

  /* 4) 主世界：真会话分片＋client 桩＋手动定时器（env 去抖／ai 节拍／槽位重试都可确定性放行）。 */
  const mainTimers = new Map();
  let mainTimerSeq = 0;
  const mainBase = {
    setTimeout: (fn, ms) => { mainTimers.set(++mainTimerSeq, { fn, ms }); return mainTimerSeq; },
    clearTimeout: (id) => { mainTimers.delete(id); },
    performance: dom.win.performance,
  };
  /* X20（低电量策略集成用例）：可选 BatteryManager 注入口——会话构造时即惰性探测 navigator.getBattery()，
   * 必须在 zuThemeCreateSession 之前就位，故挂在主世界 window 上。用例侧在全部挂载完成后切换
   * charging 才能让「变化帧」发给已认 generation（mount 帧学习）的真包：ready 协商即发的 policy 帧
   * 先于 mount 到达，按包侧 generation 纪律被丢弃（既有协议行为）。 */
  if (opts.battery) mainBase.navigator = { getBattery: function () { return Promise.resolve(opts.battery); } };
  const mainWorld = mkWorld(mainBase);
  const ctxA = vm.createContext({ window: mainWorld.win, document: dom.doc, setTimeout, clearTimeout });
  for (const name of SESSION_FILES) vm.runInContext(fs.readFileSync(path.join(OVERLAY_DIR, name), 'utf8'), ctxA, { filename: name });

  let doc = { schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: 'adaptive' }, settings: {} };
  const requests = [];
  const subs = [];
  const evtSubs = [];
  const client = {
    current: doc,
    snapshot: () => JSON.parse(JSON.stringify(client.current)),
    subscribe: (fn) => { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
    onEvent: (fn) => { evtSubs.push(fn); return () => { const i = evtSubs.indexOf(fn); if (i >= 0) evtSubs.splice(i, 1); }; },
    request: (action, payload, done) => { requests.push({ action, payload, done }); return 'r' + requests.length; },
    lang: () => 'zh',
    tokens: () => pack.PACK_TOKENS,
    loadError: () => null,
  };
  const envLease = { acquires: [], releases: [], revokes: [], busy: false };
  ctxA.zuThemeEnvAcquire = (owner, generation, revoke) => {
    envLease.acquires.push({ owner, generation, revoke });
    envLease.revokes.push(revoke);
    if (envLease.busy) return { ok: false, code: 'lease_busy' };
    return { ok: true, token: { owner, n: envLease.acquires.length } };
  };
  ctxA.zuThemeEnvRelease = (token) => { envLease.releases.push(token); return true; };
  const statistics = { recorded: [], record(k, v) { statistics.recorded.push([k, v]); }, query(clear, done) { done({ ok: true, today: {}, total: {} }); } };
  const rawSession = ctxA.zuThemeCreateSession({
    client, document: dom.doc, window: mainWorld.win, generation: opts.generation || 1, lang: 'zh', statistics,
    now: clock ? (() => clock.now()) : undefined,   /* 拨钟模式：Core 的 nowMs（4Hz linkReport 门／冷却／TTL）走测试时钟 */
  });

  const instances = new Map();

  /* 5) 会话出口（vm 跨界，deepEqual 前先落主上下文）。 */
  const session = {
    status: () => JSON.parse(JSON.stringify(rawSession.status())),
    drops: () => JSON.parse(JSON.stringify(rawSession.drops())),
    workChanged: (v) => rawSession.workChanged(v),
    aiUpdate: (s) => rawSession.aiUpdate(s),
    themeEvent: (k) => rawSession.themeEvent(k),
    openSettings: (el, id) => rawSession.openSettings(el, id),
    closeSettings: () => rawSession.closeSettings(),
    applySettingsEdit: (done) => rawSession.applySettingsEdit(done),
    retry: (id) => rawSession.retry(id),
    policyChanged: () => rawSession.policyChanged(),   /* W2：link／policy 偏好沿（IF-v1.1 §B.1/§C） */
    dispose: () => rawSession.dispose(),
    raw: rawSession,
  };

  let currentIds = [];   /* 最近一次发布快照的 activeThemeIds（mountStubLive 增量挂载用） */
  let currentSettings = null;   /* 同上的 settings：增量挂载必须原样带回，否则 mountLiveInOrder 的
                                   自定义 settings（如 frostrink 的短 idleSeconds）会被目录默认值冲掉，
                                   会话发 settings 帧改写包侧行为（W2-A09 集成钉实测踩中） */
  function publish(next) {
    const clone = JSON.parse(JSON.stringify(next));
    client.current = clone;
    if (clone && Array.isArray(clone.activeThemeIds)) currentIds = clone.activeThemeIds.slice();
    if (clone && clone.settings && typeof clone.settings === 'object') currentSettings = clone.settings;
    for (const fn of subs.slice()) fn();
  }
  function snapshotWith(ids, opts2 = {}) {
    const locks = {};
    for (const id of ids) locks[id] = { themeId: id, version: meta[id].version, digest: digest64(LIVE_ID[id]) };
    /* 包侧 mount 走严格校验（snowtale/frostrink 的 validateSettings 拒绝缺键）：settings 一律给真 spec
     * defaults——真实链路首次提交落盘的就是 schema defaults（bridge-stack 同款前置）。 */
    const settings = {};
    for (const id of THEME_IDS) settings[id] = meta[id].spec.defaults;
    Object.assign(settings, opts2.settings || {});
    return { schemaVersion: 3, revision: opts2.revision || (client.current.revision || 0) + 1, activeThemeIds: ids.slice(), locks, previousLocks: opts2.previousLocks || {}, runtime: { quality: 'adaptive' }, settings };
  }
  /* 按给定顺序逐包挂载为 live：每步发布快照→应答该包 theme-load（先激活包世界再回执）。
   * settings（W2 加法）：透传 snapshotWith 的 settings 覆盖（如 frostrink 的 idleSeconds 取短档）。 */
  async function mountLiveInOrder(order, { pump: doPump = true, settings } = {}) {
    const mounted = [];
    const active = [];
    for (const themeId of order) {
      active.push(themeId);
      publish(snapshotWith(active, settings ? { settings } : {}));
      const [one] = answerLoads(themeId);
      if (doPump) await pump();
      mounted.push(one);
    }
    return mounted;
  }
  function answerLoads(filterThemeId) {
    const out = [];
    for (const req of requests) {
      if (req.action !== 'theme-load' || req.done === null) continue;
      if (filterThemeId && req.payload.themeId !== filterThemeId) continue;
      const themeId = req.payload.themeId;
      const instance = repeat32(LIVE_ID[themeId]), nonce = repeat32(NONCE_OF[themeId]);
      const lockDigest = digest64(LIVE_ID[themeId]);
      activateInPackWorld(themeId, instance, nonce, { mode: 'live', lockDigest });
      const done = req.done;
      req.done = null;
      done({ ok: true, instance, nonce, lockDigest, version: meta[themeId].version });
      out.push({ themeId, instance, nonce, lockDigest });
    }
    return out;
  }
  /* 桩包实例按序取十六进制位（同世界可并多个旧形状桩，互不撞 id）。 */
  let stubIdSeq = 7;
  const nextStubId = () => repeat32(HEX[(stubIdSeq = (stubIdSeq + 1) % HEX.length)]);
  function emitTrial({ themeId, operationId, lockDigest = digest64('4'), settings, runtime = { quality: 'adaptive' }, stub = false, stubVersion = '1.0.7', stubCaps }) {
    const instance = stub ? nextStubId() : repeat32(TRIAL_ID[themeId]);
    const nonce = stub ? nextStubId() : repeat32(NONCE_OF[themeId]);
    if (stub) activateStubInPackWorld(themeId, instance, nonce, lockDigest, stubVersion, stubCaps);
    else activateInPackWorld(themeId, instance, nonce, { mode: 'trial', lockDigest });
    const evt = { type: 'trial', operationId: operationId || ('op-' + themeId), themeId, lockDigest, instance, nonce, token: 'tok-' + instance.slice(0, 4),
      settings: settings || (meta[themeId] ? meta[themeId].spec.defaults : {}), runtime };
    for (const fn of evtSubs.slice()) fn(JSON.parse(JSON.stringify(evt)));
    return { themeId, instance, nonce, operationId: evt.operationId };
  }
  /* progress 事件（试用终态仲裁／取消／失败走 session.onEvent 的同一入口）。 */
  function emitEvent(evt) {
    for (const fn of evtSubs.slice()) fn(JSON.parse(JSON.stringify(evt)));
  }
  function activateStubInPackWorld(themeId, instance, nonce, lockDigest, version = '1.0.7', caps, mode = 'trial') {
    const key = 'stub.' + themeId + '@' + version + ':' + (caps ? JSON.stringify(caps) : 'legacy') + ':' + (stubSeq.n++);
    registerFactory(key, stubFactorySource(themeId, version, caps));
    const inst = vm.runInContext('__raxActivate(' + JSON.stringify(key) + ', { instance: ' + JSON.stringify(instance) + ', nonce: ' + JSON.stringify(nonce) +
      ', themeId: ' + JSON.stringify(themeId) + ', version: ' + JSON.stringify(version) + ', lockDigest: ' + JSON.stringify(lockDigest) +
      ', lang: "zh", tokens: __raxTokens, post: function (m) { window.postMessage(m, "*"); } })', ctxB, { filename: key, timeout: 10000 });
    instances.set(instance, { themeId, instance, nonce, mode, lockDigest, version, inst, stub: true });
    return inst;
  }
  function activateStub({ themeId, version = '1.0.7', caps }) {
    const instance = nextStubId(), nonce = nextStubId();
    activateStubInPackWorld(themeId, instance, nonce, digest64('9'), version, caps);
    return { themeId, instance, nonce };
  }
  /* W2 加法：旧形状桩包走 theme-load 真链挂载为 live（Core 记 live 实例、caps 生效）。
   * 用途：真 SnowTale 尚未落地时顶位「caps.link 消费者」，只断言收到 Core 的 link 帧。 */
  function mountStubLive({ themeId, version = '9.9.9', caps } = {}) {
    const ids = currentIds.slice();
    if (!ids.includes(themeId)) ids.push(themeId);
    publish(snapshotWith(ids, currentSettings ? { settings: currentSettings } : {}));
    let req = null;
    for (let i = requests.length - 1; i >= 0; i--) {
      if (requests[i].action === 'theme-load' && requests[i].payload.themeId === themeId && requests[i].done !== null) { req = requests[i]; break; }
    }
    if (!req) throw new Error('mountStubLive: 发布后没有出现 ' + themeId + ' 的 theme-load 请求');
    const instance = nextStubId(), nonce = nextStubId();
    const lockDigest = digest64(LIVE_ID[themeId] || '7');   /* 与 snapshotWith 的锁同源，避免发布下一名单时被判换代 */
    activateStubInPackWorld(themeId, instance, nonce, lockDigest, version, caps, 'live');
    const done = req.done;
    req.done = null;
    done({ ok: true, instance, nonce, lockDigest, version });
    return { themeId, instance, nonce, lockDigest };
  }

  /* 6) 观测面。 */
  const hostFrames = (instance, type) => traffic.filter((t) => t.dir === 'host' && t.instance === instance && (!type || t.type === type)).map((t) => t.data);
  const pkgFrames = (type) => traffic.filter((t) => t.dir === 'pkg' && (!type || t.type === type)).map((t) => t.data);
  const readyFrames = (instance) => pkgFrames('ready').filter((f) => f.instance === instance);
  const firstFrames = (instance) => pkgFrames('firstFrame').filter((f) => f.instance === instance);
  const statusOf = (instance) => instances.get(instance) || null;
  const instanceOfTheme = (themeId, mode) => {
    for (const rec of instances.values()) if (rec.themeId === themeId && rec.mode === mode) return rec;
    return null;
  };
  const diags = () => {
    const d = packWorld.win.__raxThemeDiags;
    return d && typeof d === 'object' ? d : null;
  };
  /* IF-v1 §3.1（v1.0.1 勘误）：instance 键的登记值优先是函数（读取时现算 row），读方必须同时接受
   * 「函数（调用取返回值）」与「纯数据行」两种形态；缺失／原始形态／抛错一律返回 null。 */
  const diagRow = (instance) => {
    const table = packWorld.win.__raxThemeDiags;
    const v = table ? table[instance] : undefined;
    try {
      if (typeof v === 'function') { const row = v(); return row && typeof row === 'object' ? row : null; }
      if (v && typeof v === 'object') return v;
    } catch (e) { return null; }
    return null;
  };
  const diagFn = () => packWorld.win.__raxThemeDiag;
  const diagOwner = () => {
    const fn = packWorld.win.__raxThemeDiag;
    return fn && typeof fn === 'object' ? (fn.__zuInstance || fn.instance || null) : (typeof fn === 'function' ? (fn.__zuInstance || null) : null);
  };
  /* 主世界直投一帧（信封由调用方构造；session 只认 source === 自己窗口）。 */
  const pkgToMain = (frame) => { for (const fn of mainWorld.listeners.slice()) fn({ source: mainWorld.win, data: structuredClone(frame) }); };
  const flushMainTimers = () => { const pending = [...mainTimers.values()]; mainTimers.clear(); for (const t of pending) t.fn(); };
  const mainTimerCount = () => mainTimers.size;

  let packTimerCursor = 1;
  /* 拨钟模式专用：按 step 步进把时钟推进 ms 毫秒——每步一批 rAF 帧（时间戳单调）＋到期定时器＋主世界手动定时器。 */
  async function advance(ms, { step = 50 } = {}) {
    if (!clock) throw new Error('advance() 仅在拨钟模式（createThreePackWorld({ clock })）可用');
    const end = clock.now() + ms;
    while (clock.now() < end) {
      clock.advanceFrame(Math.min(step, end - clock.now()));
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
      flushMainTimers();
      if (clock.now() < end && clock.pendingFrames === 0 && clock.pendingTimers === 0) clock.advanceTime(end - clock.now());
    }
    flushMainTimers();
  }
  async function pump(rounds = 8) {
    if (clock) { await advance(rounds * 50); return; }   /* 拨钟模式：pump 等价推进 rounds*50ms（帧与定时器同轴） */
    const fireTimers = () => { for (let id = packTimerCursor; id <= packTimerCursor + 128; id++) dom.win.fireTimer(id); packTimerCursor += 129; };
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
        const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
        for (const [, fn] of list) fn(i * 50);
      }
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      flushMainTimers();
      for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
        const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
        for (const [, fn] of list) fn(500 + i * 50);
      }
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      fireTimers();
      flushMainTimers();
    }
  }
  async function waitUntil(ok, { rounds = 24, label = 'condition' } = {}) {
    for (let i = 0; i < rounds; i++) {
      if (ok()) return true;
      await pump(4);
    }
    throw new Error('three-pack fixture timed out waiting for ' + label + '\nstatus=' + JSON.stringify(session.status()) + '\ntraffic=' +
      traffic.slice(-12).map((t) => (t.dir === 'host' ? '→包 ' : '包→ ') + t.type + ' ' + String(t.instance || '').slice(0, 4)).join(' | '));
  }
  const waitAllReady = () => waitUntil(() => THEME_IDS.every((id) => {
    const rec = instanceOfTheme(id, 'live');
    return rec && readyFrames(rec.instance).length >= 1 && firstFrames(rec.instance).length >= 1;
  }), { label: 'three packs ready+firstFrame' });

  return {
    dom, made, ctxA, ctxB, mainWorld, packWorld, packWorldWindow: packWorld.win,
    client, requests, session, rawSession, statistics, envLease,
    meta, instances, themeIds: THEME_IDS, clock,
    publish, snapshotWith, mountLiveInOrder, answerLoads, emitTrial, emitEvent, activateStub, activateInPackWorld, mountStubLive,
    activeIds: () => currentIds.slice(),
    hostFrames, pkgFrames, readyFrames, firstFrames, envFrames: (i) => hostFrames(i, 'env'), eventFrames: (i) => hostFrames(i, 'event'),
    trafficOrder: () => traffic.slice(),   /* 全局按到达序的桥帧（跨实例排序断言用；只读副本） */
    statusOf, instanceOfTheme, diags, diagRow, diagFn, diagOwner, pkgToMain,
    flushMainTimers, mainTimerCount, pump, advance, waitUntil, waitAllReady,
    status: session.status, drops: session.drops,
    disposeSession: () => rawSession.dispose(),
  };
}

/* 六种挂载顺序（M02）：S＝snowtale，F＝frostrink，O＝obsidian。 */
const MOUNT_ORDERS = [
  ['snowtale', 'frostrink', 'obsidian'],
  ['snowtale', 'obsidian', 'frostrink'],
  ['frostrink', 'snowtale', 'obsidian'],
  ['frostrink', 'obsidian', 'snowtale'],
  ['obsidian', 'snowtale', 'frostrink'],
  ['obsidian', 'frostrink', 'snowtale'],
];

module.exports = { createThreePackWorld, MOUNT_ORDERS, stubFactorySource, THEME_IDS };
