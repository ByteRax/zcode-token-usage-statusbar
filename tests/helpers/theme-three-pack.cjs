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
 *
 * W2-FX6 加法扩展（默认不传 opts.workerHarness 时与既有行为逐字节一致）：
 * - createThreePackWorld({ workerHarness })  tests/helpers/three-pack-worker-harness.cjs 的实例＝
 *                              给包世界装上 Worker／Blob／URL.createObjectURL（只进 packBase，
 *                              主世界不给 Worker 全局），包画布补 transferControlToOffscreen——
 *                              Obsidian 两 Worker（horizon／ripple）走真实执行替身：worker 主函数
 *                              原文在独立 vm 上下文执行，rAF/定时器挂同一测试时钟，stats.ct 合并
 *                              进 wakesWorkers（六生产者 fixture 口径的正对照与验停协议用）。
 * - createThreePackWorld({ workerSurface })   不装 Worker 只补最小 DOM 面（makeThemeDom 元素缺
 *                              insertBefore＝Obsidian 背景层挂载点，此前 horizon／ripple 在夹具里
 *                              从不挂载）——「无 Worker 全局＝全回退」负向观察用；workerHarness
 *                              隐含开启。缺省（两开关都不传）＝包世界无背景层、两效果不挂载，与
 *                              既有行为逐字节一致。
 *
 * R2 稳定性专项（A01，IF-R2.0 §1/§2/§4a）：拨钟模式时钟纪律＋逐实例唤醒计量。
 * - pump()                     拨钟模式不再推进时间：只排空微任务＋主世界手动定时器（与非拨钟口径一致）。
 * - advance(ms, {step})        唯一推时入口：重入（上一次未 settle 即再调）抛 Error('clock reentry')；
 *                              结束自检 clock.now() 恰好推进 ms 并返回实际推进量。
 * - wakeRows()/wakeRow(id)/liveWakeRow(themeId)  夹具台账逐实例计量：rAF 登记/触发/撤销/在队、定时器 tick
 *                              （含 interval tick）、ctx 桩绘制、自发 ipc。归因机制＝「当前实例」上下文
 *                              （包激活／rAF 回调／定时器回调／message 与 document 监听执行期间）。
 * - wakeAs(themeId, fn)        把一段注入工作归因到该主题 live 实例（clock-guard 反例注入／正对照用）。
 * - wakes()                    IF-R2.0 §4a/§4b 契约采集器：读 diagRow(instance).wakes／wakesWorkers 与
 *                              rawSession.status().wakes，缺失字段抛 producer X wakes unavailable，绝不填 0
 *                              （A02/A03/A04/A05 的集成门）。injectCoreWakes(row) 仅为反例注入开关。
 * - hiddenSilence(before, after, opts)（模块级）  隐藏静默判据（soak／hidden-windows／clock-guard 共用）。
 * - fixtureWakeLine(...)（模块级）  组装 fixture 口径 wakes.jsonl 行（wakes.py 校验兼容）。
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

/* R2-A01（IF-R2.0 §4a/§4b）：wakes 计数字段（diagRow(instance).wakes／wakesWorkers 与 status().wakes 的契约键）。 */
const WAKE_COUNTER_FIELDS = ['scheduled', 'fired', 'draw', 'layout', 'workerTicks', 'audio', 'ipc'];
/* 夹具侧 ctx 桩上计 draw 的绘制方法（缺省桩没有的方法自动跳过，不改共享 makeCtxStub）。 */
const WAKE_CTX_PAINTS = ['fillRect', 'strokeRect', 'stroke', 'fill', 'arc', 'ellipse', 'roundRect'];

/* 隐藏静默判据（夹具侧，soak／hidden-windows／clock-guard 共用）：两份 wakeRows 快照逐实例比对，
 * 任一 rAF 触发／绘制／定时器 tick／自发 ipc 增量非 0 即违规；给 clockTimers 端点则同时要求隐藏期
 * 时钟级定时器触发总数为 0（拦截未归因的残留 interval——「漏掉一个 interval」反例）。
 * 返回 null（静默）或违规描述串；调用方决定 assert 方向。 */
function hiddenSilence(before, after, opts = {}) {
  const byId = new Map(before.map((r) => [r.instance, r]));
  for (const b of after) {
    const was = byId.get(b.instance);
    if (!was) continue;
    for (const f of ['rafFired', 'draws', 'timerTicks', 'ipc']) {
      const delta = b[f] - was[f];
      if (delta !== 0) return 'hidden silence violated: ' + (b.themeId || b.instance.slice(0, 8)) + ' ' + f + ' +' + delta + '（隐藏期主题自发工作必须为 0）';
    }
  }
  if (opts.clockTimersBefore !== undefined) {
    const d = opts.clockTimersAfter - opts.clockTimersBefore;
    if (d !== 0) return 'hidden silence violated: 时钟级定时器触发 +' + d + '（隐藏期残留 interval／timeout，含未归因注入）';
  }
  return null;
}

/* fixture 口径 wakes.jsonl 行组装（wakes.py 校验兼容；字段见包根 wakes.py 顶部文档串）。
 * start/end＝wakes() 快照（隐藏区间两端；隐藏稳态计数取差照实产出，非 0 由 wakes.py 判失败）；
 * before/resumed/chains＝独立正对照段的实测工作次数与恢复后并行链峰值（必须正整数，拒绝填 0）；
 * pendingStart/pendingEnd＝区间两端存量（非负整数）。fixture 口径要求 elapsedMs === targetMs。 */
function fixtureWakeLine({ run, candidate, targetMs, elapsedMs, start, end, before, resumed, chains, pendingStart = {}, pendingEnd = {} }) {
  const pick = (map, key) => (map instanceof Map ? map.get(key) : map ? map[key] : undefined);
  const numOf = (map, key, what) => {
    const v = pick(map, key);
    if (!Number.isInteger(v) || v <= 0) throw new Error('fixtureWakeLine: ' + key + ' ' + what + ' 必须是正整数实测值（got ' + v + '）');
    return v;
  };
  const numOf0 = (map, key, what) => {
    const v = pick(map, key);
    if (!Number.isInteger(v) || v < 0) throw new Error('fixtureWakeLine: ' + key + ' ' + what + ' 必须是非负整数实测值（got ' + v + '）');
    return v;
  };
  if (typeof run !== 'string' || !run) throw new Error('fixtureWakeLine: run 必须是非空串（唯一试验标识）');
  if (!/^[0-9a-f]{64}$/.test(String(candidate))) throw new Error('fixtureWakeLine: candidate 必须是 64 位 hex 指纹');
  if (!Number.isInteger(targetMs) || targetMs <= 0) throw new Error('fixtureWakeLine: targetMs 必须是正整数');
  if (elapsedMs !== targetMs) throw new Error('fixtureWakeLine: fixture 口径要求 elapsedMs === targetMs（got ' + elapsedMs + ' ≠ ' + targetMs + '）');
  const endBy = new Map((end || []).map((r) => [r.producer, r]));
  const rows = (start || []).map((s) => {
    const e = endBy.get(s.producer);
    if (!e) throw new Error('fixtureWakeLine: end 快照缺 producer ' + s.producer);
    const row = {
      producer: s.producer,
      before: numOf(before, s.producer, 'before'), resumed: numOf(resumed, s.producer, 'resumed'), chains: numOf(chains, s.producer, 'chains'),
      pendingStart: numOf0(pendingStart, s.producer, 'pendingStart'), pendingEnd: numOf0(pendingEnd, s.producer, 'pendingEnd'),
    };
    for (const f of WAKE_COUNTER_FIELDS) {
      const d = e[f] - s[f];
      if (!Number.isInteger(d) || d < 0) throw new Error('fixtureWakeLine: producer ' + s.producer + ' 的隐藏期 ' + f + ' 增量非法（' + s[f] + ' → ' + e[f] + '）');
      row[f] = d;
    }
    return row;
  });
  return { run, candidate, kind: 'fixture', targetMs, elapsedMs, rows };
}

function createThreePackWorld(opts = {}) {
  const clock = opts.clock || null;   /* 拨钟模式（W2-A09 加法）：同一条时间轴喂包世界与 Core 会话 */
  const workerHarness = opts.workerHarness || null;   /* W2-FX6 加法：真实执行 Worker 替身（缺省 null＝行为不变） */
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

  /* 1.5) R2-A01（IF-R2.0 §1/§2/§4a）：拨钟模式逐实例唤醒计量。归因＝「当前实例」上下文：包激活、
   * rAF 回调、定时器（含 interval tick）回调、message／document／window 监听执行期间，新登记的
   * rAF／定时器／画布与回调自身的触发都归到该实例；归因为空（夹具外部登记）只进时钟级总量
   * （clock.stats），不填实例账——无法归属的计数不得伪造归属。非拨钟模式零开销不装钩子。 */
  const wakeRecs = new Map();      /* instance → 计量行（挂载即建账，销毁不清零：旧代迟到可观测） */
  const wakeRafOwner = new Map();  /* rAF id → 归因（配对 cancel 与「在队链」查询） */
  const wakeListenerWrap = new Map();  /* 原监听 fn → 包裹 fn（登记归因带进派发；身份 1:1，台账语义不变） */
  let wakeAttr = null;             /* 当前归因 { instance, themeId, mode, rec } | null */
  const wakeRecFor = (instance, themeId, mode) => {
    let rec = wakeRecs.get(instance);
    if (!rec) wakeRecs.set(instance, rec = { instance, themeId, mode, rafScheduled: 0, rafFired: 0, rafCancelled: 0, timerTicks: 0, draws: 0, canvases: 0, ipc: 0 });
    return rec;
  };
  const wakeEnter = (instance, themeId, mode, fn) => {
    const rec = wakeRecFor(instance, themeId, mode);
    const prev = wakeAttr;
    wakeAttr = { instance, themeId, mode, rec };
    try { return fn(rec); } finally { wakeAttr = prev; }
  };
  /* 监听包裹：包在归因上下文里登记的 document／window／message 监听，派发执行期带同一归因
   * （visibilitychange 恢复、mount 帧等宿主驱动的包侧自主动作因此可归属）。 */
  const wakeWrapListener = (fn) => {
    if (!clock || typeof fn !== 'function' || !wakeAttr) return fn;
    let wrapped = wakeListenerWrap.get(fn);
    if (wrapped) return wrapped;
    const owner = wakeAttr;
    wrapped = function (...a) {
      const prev = wakeAttr;
      wakeAttr = owner;
      try { return fn.apply(this, a); } finally { wakeAttr = prev; }
    };
    wakeListenerWrap.set(fn, wrapped);
    return wrapped;
  };
  const wakeUnwrapListener = (fn) => wakeListenerWrap.get(fn) || fn;
  let wakeTimeout = null;          /* 拨钟模式的 setTimeout 包装（ctxB 裸全局与 window 同用一份） */
  if (clock) {
    const rafRaw = dom.win.requestAnimationFrame, cafRaw = dom.win.cancelAnimationFrame;
    dom.win.requestAnimationFrame = (fn) => {
      const owner = wakeAttr;
      const id = rafRaw.call(dom.win, function (ts) {
        if (!owner) return fn.call(this, ts);
        const prev = wakeAttr;
        wakeAttr = owner;
        owner.rec.rafFired++;
        try { return fn.call(this, ts); } finally { wakeAttr = prev; }
      });
      if (owner) { owner.rec.rafScheduled++; wakeRafOwner.set(id, owner); }
      return id;
    };
    dom.win.cancelAnimationFrame = (id) => {
      const owner = wakeRafOwner.get(id);
      if (owner) { owner.rec.rafCancelled++; wakeRafOwner.delete(id); }
      return cafRaw.call(dom.win, id);
    };
    wakeTimeout = (fn, ms) => {
      const owner = wakeAttr;
      return clock.setTimeout(function (...a) {
        if (!owner) return fn.apply(this, a);
        const prev = wakeAttr;
        wakeAttr = owner;
        owner.rec.timerTicks++;
        try { return fn.apply(this, a); } finally { wakeAttr = prev; }
      }, ms);
    };
    dom.win.setTimeout = wakeTimeout;   /* window.setTimeout 与 ctxB 裸 setTimeout 同口径 */
    const docAdd = dom.doc.addEventListener, docRemove = dom.doc.removeEventListener;
    const winAdd = dom.win.addEventListener, winRemove = dom.win.removeEventListener;
    dom.doc.addEventListener = (type, fn, capture) => docAdd.call(dom.doc, type, wakeWrapListener(fn), capture);
    dom.doc.removeEventListener = (type, fn, capture) => docRemove.call(dom.doc, type, wakeUnwrapListener(fn), capture);
    dom.win.addEventListener = (type, fn, capture) => winAdd.call(dom.win, type, wakeWrapListener(fn), capture);
    dom.win.removeEventListener = (type, fn, capture) => winRemove.call(dom.win, type, wakeUnwrapListener(fn), capture);
  }
  /* 画布：包世界创建的每块画布换装计数 ctx（首次 getContext 起 1:1 记账，绘制按执行期归因计 draws）。 */
  const wakeTrackCanvas = (c) => {
    const owner = wakeAttr;
    if (owner) owner.rec.canvases++;
    let ctx = null;
    c.getContext = () => {
      if (!ctx) {
        ctx = pack.makeCtxStub();
        for (const name of WAKE_CTX_PAINTS) {
          const raw = ctx[name];
          if (typeof raw !== 'function') continue;
          ctx[name] = function (...a) { if (wakeAttr) wakeAttr.rec.draws++; return raw.apply(this, a); };
        }
      }
      return ctx;
    };
  };

  const made = [];
  const origCreate = dom.doc.createElement;
  dom.doc.createElement = (tag) => {
    if (String(tag).toLowerCase() === 'canvas') {
      const c = origCreate(tag);
      if (clock) wakeTrackCanvas(c);
      if (workerHarness) c.transferControlToOffscreen = () => workerHarness.makeOffscreen();   /* W2-FX6 加法：worker-webgl2 路径的最小 OffscreenCanvas 面 */
      return c;
    }
    const node = dom.makeLayer();
    delete node._attrs['data-zu-theme-layer'];
    node.setAttribute = (name, v) => { node._attrs[name] = String(v); };
    node.hasAttribute = (name) => Object.hasOwn(node._attrs, name);
    node.removeAttribute = (name) => { delete node._attrs[name]; };
    node.style = { cssText: '', visibility: '' };
    if (workerSurface) addInsertBefore(node);   /* W2-FX6 加法：bgLayer 等包建节点同样可被插入 */
    made.push(node);
    return node;
  };
  const origQuery = dom.doc.querySelector;
  dom.doc.querySelector = (sel) => {
    const m = /^\[data-zu-theme-(instance|slot)="([0-9a-f]{32})"\]$/.exec(sel);
    if (m) return made.find((n) => n.getAttribute('data-zu-theme-' + m[1]) === m[2]) || null;
    return origQuery(sel);
  };

  /* W2-FX6 加法（workerHarness／workerSurface 开启才生效；缺省＝零改动）：makeThemeDom 的元素没有
   * insertBefore，Obsidian ensureBgLayer 依它建背景层（horizon／ripple 的挂载点）——补最小插入面，
   * 两效果控制器才能在夹具里挂载（Worker 模式与全回退负向观察都以此为前提）。 */
  const workerSurface = !!workerHarness || opts.workerSurface === true;
  const addInsertBefore = (el) => {
    if (!el || typeof el.insertBefore === 'function') return;
    el.insertBefore = (child, ref) => {
      if (child.parent) child.parent.children = child.parent.children.filter((x) => x !== child);
      child.parent = el; child.parentElement = el;
      const i = ref ? el.children.indexOf(ref) : -1;
      if (i >= 0) el.children.splice(i, 0, child); else el.children.push(child);
      if (Array.isArray(el.childNodes)) el.childNodes.push(child);
      return child;
    };
  };
  if (workerSurface) {
    for (const el of [dom.doc.body, dom.doc.head, dom.root, dom.shell, dom.frame, dom.timeline, dom.composer, dom.card]) addInsertBefore(el);
  }

  /* 2) 双世界桥：出站消息一律 structuredClone 后派发给两个世界的 message 监听。 */
  const worlds = [];
  const traffic = [];
  const post = (from, msg) => {
    const data = structuredClone(msg);
    traffic.push({ dir: data.dir, instance: data.instance, type: data.type, data });
    if (clock && data.dir === 'pkg' && data.instance) { const rec = wakeRecs.get(data.instance); if (rec) rec.ipc++; }
    for (const w of worlds) for (const fn of w.listeners) fn({ source: w.win, data });
  };
  const mkWorld = (base) => {
    const w = { listeners: [], win: base };
    w.win.addEventListener = (type, fn) => { if (type === 'message') w.listeners.push(wakeWrapListener(fn)); };
    w.win.removeEventListener = (type, fn) => { if (type === 'message') w.listeners = w.listeners.filter((x) => x !== wakeUnwrapListener(fn)); };
    w.win.postMessage = (msg) => post(w.win, msg);
    worlds.push(w);
    return w;
  };

  /* 3) 包世界：一个 vm 上下文、一个共享 window；frostrink 的 1Hz 轮询用 setInterval（补最小面）。
   * 拨钟模式下 interval 挂到时钟时间轴上自续（到期即触发）；非拨钟模式维持 W1 语义（收集不自动触发）。
   * R2-A01：interval 按登记时归因记账（tick 计 timerTicks，tick 内的 rAF／定时器／画布继承归因）。 */
  const packIntervals = new Map();
  let packIntervalSeq = 0;
  const packBase = Object.create(dom.win);
  packBase.setInterval = (fn, ms) => {
    const id = ++packIntervalSeq;
    const owner = wakeAttr;
    const rec = { fn, ms, h: null };
    packIntervals.set(id, rec);
    if (clock) {
      const tick = () => {
        if (!packIntervals.has(id)) return;
        rec.h = clock.setTimeout(tick, rec.ms);
        if (owner) {
          const prev = wakeAttr;
          wakeAttr = owner;
          owner.rec.timerTicks++;
          try { rec.fn(); } finally { wakeAttr = prev; }
        } else rec.fn();
      };
      rec.h = clock.setTimeout(tick, rec.ms);
    }
    return id;
  };
  packBase.clearInterval = (id) => {
    const rec = packIntervals.get(id);
    if (rec && rec.h !== null && clock) clock.clearTimeout(rec.h);
    packIntervals.delete(id);
  };
  /* W2-FX6 加法：Worker/Blob/URL 只进包世界（tryInitWorker 的 win 查找链＝packBase→dom.win）。
   * 主世界（mainBase）不给 Worker 全局——「无 Worker 全局＝全回退」的负向口径就是缺省不传本替身。 */
  if (workerHarness) workerHarness.install(packBase);
  const packWorld = mkWorld(packBase);
  const ctxB = vm.createContext({
    window: packWorld.win, document: dom.doc, performance: dom.win.performance, console,
    setTimeout: clock ? wakeTimeout : setTimeout,   /* 拨钟模式：包的裸 setTimeout 走时钟＋归因 */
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
    /* R2-A01：激活期归因——包在 activate 里登记的 rAF／定时器／监听／画布都记到该实例账上。 */
    const inst = wakeEnter(instance, themeId, mode, () => vm.runInContext('__raxActivate(' + JSON.stringify(entry) + ', { instance: ' + JSON.stringify(instance) + ', nonce: ' + JSON.stringify(nonce) +
      ', themeId: ' + JSON.stringify(themeId) + ', version: ' + JSON.stringify(version) + ', lockDigest: ' + JSON.stringify(lockDigest) +
      ', lang: "zh", tokens: __raxTokens, post: function (m) { window.postMessage(m, "*"); } })', ctxB, { filename: (entry || themeId) + '@' + instance.slice(0, 4), timeout: 30000 }));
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
    const inst = wakeEnter(instance, themeId, mode, () => vm.runInContext('__raxActivate(' + JSON.stringify(key) + ', { instance: ' + JSON.stringify(instance) + ', nonce: ' + JSON.stringify(nonce) +
      ', themeId: ' + JSON.stringify(themeId) + ', version: ' + JSON.stringify(version) + ', lockDigest: ' + JSON.stringify(lockDigest) +
      ', lang: "zh", tokens: __raxTokens, post: function (m) { window.postMessage(m, "*"); } })', ctxB, { filename: key, timeout: 10000 }));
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
  let advancing = false;   /* IF-R2.0 §1：advance 重入守卫（上一次未 settle 即再调＝并发拨钟编程错误） */
  /* 拨钟模式专用（IF-R2.0 §1 唯一推时入口）：按 step 步进把时钟推进 ms 毫秒——每步一批 rAF 帧
   * （时间戳单调）＋到期定时器＋主世界手动定时器；结束自检 clock.now() 恰好推进 ms，返回实际推进量。
   * 重入（上一次未 settle 即再调）抛 Error('clock reentry')。 */
  async function advance(ms, { step = 50 } = {}) {
    if (!clock) throw new Error('advance() 仅在拨钟模式（createThreePackWorld({ clock })）可用');
    if (advancing) throw new Error('clock reentry: 上一次 advance 尚未 settle（IF-R2.0 §1 唯一时钟纪律，必须严格串行 await）');
    advancing = true;
    try {
      const start = clock.now();
      const end = start + ms;
      while (clock.now() < end) {
        clock.advanceFrame(Math.min(step, end - clock.now()));
        for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
        flushMainTimers();
        if (clock.now() < end && clock.pendingFrames === 0 && clock.pendingTimers === 0) clock.advanceTime(end - clock.now());
      }
      clock.runDueTimers();   /* 到期时刻恰为 end 的定时器也属于这个窗口（不推进时间） */
      flushMainTimers();
      if (clock.now() !== end) throw new Error('clock advance self-check failed: now=' + clock.now() + ' end=' + end);
      return end - start;
    } finally { advancing = false; }
  }
  /* pump（IF-R2.0 §1，两种模式一致）：只排空微任务＋主世界手动定时器，不推进时钟。
   * 拨钟模式不再 advance(rounds*50)（旧实现 pump≡推时＝隐藏窗口假绿根因）；包世界 rAF／定时器
   * 只能由 advance 驱动。非拨钟模式行为不变。 */
  async function pump(rounds = 8) {
    if (!clock) {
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
      return;
    }
    for (let round = 0; round < Math.max(1, rounds); round++) {
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      flushMainTimers();
    }
  }
  async function waitUntil(ok, { rounds = 24, label = 'condition' } = {}) {
    for (let i = 0; i < rounds; i++) {
      if (ok()) return true;
      /* R2 时钟纪律：拨钟模式经 advance 时间驱动等待（pump 已不再推时，rAF 首帧等只能靠推时到达）；
       * 非拨钟模式维持 pump 排空。 */
      if (clock) await advance(50);
      else await pump(4);
    }
    throw new Error('three-pack fixture timed out waiting for ' + label + '\nstatus=' + JSON.stringify(session.status()) + '\ntraffic=' +
      traffic.slice(-12).map((t) => (t.dir === 'host' ? '→包 ' : '包→ ') + t.type + ' ' + String(t.instance || '').slice(0, 4)).join(' | '));
  }
  const waitAllReady = () => waitUntil(() => THEME_IDS.every((id) => {
    const rec = instanceOfTheme(id, 'live');
    return rec && readyFrames(rec.instance).length >= 1 && firstFrames(rec.instance).length >= 1;
  }), { label: 'three packs ready+firstFrame' });

  /* 7) R2-A01 观测面：夹具台账逐实例唤醒计量（快照一律深拷贝冻结）。 */
  const wakePendingOf = (rec) => rec.rafScheduled - rec.rafFired - rec.rafCancelled;
  const wakeRowClone = (rec) => Object.assign({}, rec, { rafPending: wakePendingOf(rec) });
  const wakeRows = () => [...wakeRecs.values()].map(wakeRowClone);
  const wakeRow = (instance) => { const rec = wakeRecs.get(instance); return rec ? wakeRowClone(rec) : null; };
  const liveWakeRow = (themeId) => { const r = instanceOfTheme(themeId, 'live'); return r ? wakeRow(r.instance) : null; };
  const wakeAs = (themeId, fn) => {
    const r = instanceOfTheme(themeId, 'live');
    if (!r) throw new Error('wakeAs: 没有 ' + themeId + ' 的 live 实例');
    if (!clock) throw new Error('wakeAs 仅在拨钟模式可用');
    return wakeEnter(r.instance, themeId, 'live', fn);
  };
  /* IF-R2.0 §4a/§4b 契约采集器：六生产者的 wakes 计数快照（累计整数）。任一生产者／字段缺失抛
   * producer X wakes unavailable，绝不填 0——这是 A02（frostrink）/A03（snowtale）/A04（obsidian
   * 两 Worker）/A05（core）的集成门。injectCoreWakes 仅作反例注入开关（clock-guard／替身集成预演）。 */
  let coreWakesInject = null;
  const injectCoreWakes = (row) => { coreWakesInject = row; };
  const wakesProducerRow = (producer, src) => {
    const row = { producer };
    for (const f of WAKE_COUNTER_FIELDS) {
      const v = src ? src[f] : undefined;
      if (!Number.isInteger(v) || v < 0) throw new Error('producer ' + producer + ' wakes unavailable' + (src ? ' (field ' + f + ' missing/invalid)' : ''));
      row[f] = v;
    }
    return row;
  };
  const wakes = () => {
    const rows = [wakesProducerRow('core', coreWakesInject || rawSession.status().wakes)];
    for (const id of THEME_IDS) {
      const rec = instanceOfTheme(id, 'live');
      const drow = rec && diagRow(rec.instance);
      rows.push(wakesProducerRow(id, drow && drow.wakes));
      if (id === 'obsidian') {
        const ww = drow && drow.wakesWorkers;
        for (const k of ['horizonWorker', 'rippleWorker']) rows.push(wakesProducerRow(k, ww && ww[k]));
      }
    }
    return rows;
  };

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
    wakeRows, wakeRow, liveWakeRow, wakeAs, wakes, injectCoreWakes,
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

module.exports = { createThreePackWorld, MOUNT_ORDERS, stubFactorySource, THEME_IDS, hiddenSilence, fixtureWakeLine, WAKE_COUNTER_FIELDS };
