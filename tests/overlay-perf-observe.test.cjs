'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 只读性能观测分片：
 * 帧统计 30s 裁剪/hidden 暂停、LoAF 分类与明细、滚动 200ms 窗与 mismatch、输入代理、
 * 多会话 5 桶 LRU、会话切换 2s/30s、浏览器三态、T1 记录、zuPerfMark、启停幂等与 dispose
 * 无残留、stale 守卫、移动模式不启动、样本形状。全部用注入的假 PerformanceObserver /
 * rAF / 时钟 / DOM，不测真实耗时。 */

const SRC = readOverlayPart('05-perf-observe.js');

/* ---------- 桩 ---------- */
class MoStub {
  constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; MoStub.all.push(this); }
  observe(t, opts) { this.disconnected = false; this.targets.push({ t, opts }); }  /* 同实例可 disconnect 后再 observe（真 MO 语义） */
  disconnect() { this.disconnected = true; this.targets = []; }
}
MoStub.all = [];
class PoStub {
  constructor(cb) { this.cb = cb; this.types = []; this.disconnected = false; PoStub.all.push(this); }
  observe(opts) {
    if (PoStub.supported.indexOf(opts.type) < 0) throw new TypeError('unsupported entry type');
    this.types.push(opts.type);
  }
  disconnect() { this.disconnected = true; }
  fire(entries) { if (!this.disconnected) this.cb({ getEntries: () => entries }); }
}
PoStub.all = [];
PoStub.supported = ['longtask', 'long-animation-frame'];
/* A4（2026-12-04）：侧栏宽度 ResizeObserver 桩——按需在用例里挂 sandbox.ResizeObserver（缺省缺席 = 回退轮询路径） */
class RoStub {
  constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; RoStub.all.push(this); }
  observe(t) { this.targets.push(t); this.disconnected = false; }
  unobserve(t) { this.targets = this.targets.filter((x) => x !== t); }
  disconnect() { this.disconnected = true; this.targets = []; }
  fire(w) { if (!this.disconnected) this.cb([{ borderBoxSize: [{ inlineSize: w }] }]); }
}
RoStub.all = [];

function makeEl(opts = {}) {
  const el = {
    nodeType: opts.nodeType || 1,
    attrs: opts.attrs || {},
    scrollTop: opts.scrollTop || 0,
    rect: opts.rect || { width: 300, height: 40 },
    closestSels: opts.closestSels || [],
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getBoundingClientRect() { return this.rect; },
    getElementsByTagName() { return { length: opts.domCount != null ? opts.domCount : 0 }; },
    getClientRects() { return opts.clientRects || []; },
    checkVisibility() { return opts.visible !== false; },
    closest(sel) { return this.closestSels.indexOf(sel) >= 0 ? this : null; },
    querySelector(sel) {
      if (sel === '[data-row-id]' && opts.firstRowId != null) return makeEl({ attrs: { 'data-row-id': opts.firstRowId } });
      return null;
    }
  };
  return el;
}

function makeEnv(cfgOver) {
  let now = 100000;
  const timers = [];
  let timerSeq = 1;
  let rafQ = [];
  let rafSeq = 1;
  const winL = {};
  const docL = {};

  const tl = makeEl({ attrs: { 'data-testid': 'v4-timeline' }, scrollTop: 10, firstRowId: 'row-100' });
  const composer = makeEl({ closestSels: ['.chat-composer-input-surface'] });
  const sidebar = makeEl({ rect: { width: 280, height: 800 } });
  const btnTerm = makeEl({ attrs: { 'data-state': 'closed' } });
  const btnPane = makeEl({ attrs: { 'data-state': 'closed' } });

  const doc = {
    hidden: false,
    documentElement: makeEl({}),
    listeners: docL,
    allCount: 9000,
    hasFocus() { return doc.focused !== false; },
    addEventListener(type, fn, cap) { (docL[type] = docL[type] || []).push({ fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const arr = docL[type] || [];
      const i = arr.findIndex((x) => x.fn === fn && x.cap === !!cap);
      if (i >= 0) arr.splice(i, 1);
    },
    querySelector(sel) { return doc.q1.hasOwnProperty(sel) ? doc.q1[sel] : null; },
    querySelectorAll(sel) { return doc.qa.hasOwnProperty(sel) ? doc.qa[sel] : []; },
    getElementsByTagName() { return { length: doc.allCount }; },
    q1: {
      '[data-testid="v4-timeline"]': tl,
      '[data-v4-timeline-scroll="true"]': null,
      '.chat-composer-input-surface': composer,
      '[data-testid="v4-composer"]': composer,
      'aside[data-testid="sidebar"]': sidebar,
      '[data-testid="terminal-toggle"]': btnTerm,
      '[data-testid="side-pane-toggle"]': btnPane,
      '[data-browser-use-tab-id]': null,
      '[data-browser-use-tab-id]:not([aria-hidden="true"]) webview': null,
      '[data-side-pane-content-slot] [data-slot="tabs-content"][data-state="active"] webview[data-testid="browser-webview"]': null,
      'webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]': null
    },
    qa: {
      'div[data-session-pane-root][data-session-id]': [],
      '[data-session-id][data-projection-seq]': [],
      '[data-v4-turn-unit="true"]': [],
      '[data-row-kind="turnHeader"]': [],
      '[data-row-id]': [],
      'webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]': []
    }
  };

  const published = [];
  const events = [];
  let cfg = Object.assign({
    observe: true, collectSec: 5,
    thresholds: { warnMs: 50, badMs: 100 },
    observations: {}
  }, cfgOver || {});

  /* 每个环境独立的实例登记：跨环境不串账 */
  const pos = [];
  const mos = [];
  class PoEnv extends PoStub { constructor(cb) { super(cb); pos.push(this); } }
  class MoEnv extends MoStub { constructor(cb) { super(cb); mos.push(this); } }

  const sandbox = {
    __zusageGen: 7,
    perfMs: () => now,
    stale: () => sandbox.__stale === true,
    L: (zh) => zh,
    state: { show: { sysmon: 1 }, lang: 'zh' },
    __rcMaster: true,   // 资源中心总开关（cfg.enabled）的替身：与状态条「系统状态」格的开关 state.show.sysmon 无关
    FATAL: {},
    document: doc,
    MutationObserver: MoEnv,
    PerformanceObserver: PoEnv,
    requestAnimationFrame(fn) { const id = rafSeq++; rafQ.push({ id, fn }); return id; },
    cancelAnimationFrame(id) { rafQ = rafQ.filter((x) => x.id !== id); },
    setTimeout(fn, ms) { const id = timerSeq++; timers.push({ id, fn, at: now + (ms || 0) }); return id; },
    clearTimeout(id) { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    addEventListener(type, fn) { (winL[type] = winL[type] || []).push(fn); },
    removeEventListener(type, fn) { const a = winL[type] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    zuRcStorePublish(key, sample) { published.push({ key, sample }); },
    zuRcStoreEventPush(rec) { events.push(rec); },
    zuRcCfg() { return cfg; },
    zuRcMasterOn() { return sandbox.__rcMaster !== false; }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'src/overlay/05-perf-observe.js' });

  const env = {
    sandbox, doc, tl, composer, sidebar, btnTerm, btnPane, published, events,
    timers, winL,
    nowFn: () => now,
    setCfg(c) { cfg = Object.assign({}, cfg, c); },
    advance(ms) {
      now += ms;
      for (let guard = 0; guard < 100; guard++) {
        const due = timers.filter((x) => x.at <= now);
        if (!due.length) break;
        due.forEach((x) => {
          const i = timers.indexOf(x);
          if (i >= 0) timers.splice(i, 1);
          x.fn();
        });
      }
    },
    pump(dt) {
      now += dt;
      const q = rafQ;
      rafQ = [];
      q.forEach((x) => x.fn());
    },
    rafPending: () => rafQ.length,
    tick() { env.advance(cfg.collectSec * 1000); },
    arm() { env.advance(0); },
    dispatchDoc(type, ev) { (docL[type] || []).slice().forEach((x) => x.fn(ev)); },
    dispatchWin(type, ev) { (winL[type] || []).slice().forEach((fn) => fn(ev)); },
    activeMo() { return mos.filter((m) => !m.disconnected); },
    activePo() { return pos.filter((p) => !p.disconnected); },
    allMo: () => mos,
    allPo: () => pos,
    laf(entry) { env.activePo().forEach((p) => { if (p.types.indexOf('long-animation-frame') >= 0) p.fire([entry]); }); },
    lt(entry) { env.activePo().forEach((p) => { if (p.types.indexOf('longtask') >= 0) p.fire([entry]); }); },
    snap() { return JSON.parse(JSON.stringify(sandbox.zuPerfSnapshot())); }
  };
  return env;
}

function boot(env, opts) {
  env.sandbox.zuPerfStart(opts);
  env.arm();      /* 延迟首挂 PerformanceObserver */
  env.pump(0);    /* rAF 建立基线（rafLast=0 → 首帧只记基线） */
}

/* ---------- 帧统计（P01）---------- */
test('帧统计：P50/P95/max/n 与 30s 真实时间窗裁剪', () => {
  const env = makeEnv();
  boot(env);
  env.pump(16); env.pump(16); env.pump(16); env.pump(16);
  env.pump(200); env.pump(100);
  for (let i = 0; i < 16; i++) env.pump(16);
  const s = env.snap();
  assert.equal(s.started, true);
  assert.equal(s.frame.n, 22);
  assert.equal(s.frame.p50, 16);
  assert.equal(s.frame.max, 200);
  assert.ok(s.frame.p95 === 100 || s.frame.p95 === 200);  /* round((n-1)*.95) 索引口径 */
  assert.equal(s.frame.mean, Math.round((16 * 4 + 200 + 100 + 16 * 16) / 22 * 10) / 10);
  env.advance(31000);
  const s2 = env.snap();
  assert.equal(s2.frame.n, 0);        /* 真实时间窗：>30s 样本不入窗 */
  assert.equal(s2.frame.p95, null);   /* 无有效帧不伪造 0 */
  assert.equal(s2.frame.verdictZh, '空闲');
});

test('帧环封顶 7200（240Hz×30s）且 hidden 暂停清基线、回前台不计后台长帧（P01/P07）', () => {
  const env = makeEnv();
  boot(env);
  for (let i = 0; i < 7300; i++) env.pump(1);   /* 1ms 步进：全部落在 30s 窗内 */
  let s = env.snap();
  assert.ok(s.frame.n <= 7200, '环容量按 240Hz 设计');
  /* hidden：visibilitychange → 清基线；后台期间不入帧 */
  env.doc.hidden = true;
  env.dispatchDoc('visibilitychange', {});
  const nBefore = env.snap().frame.n;
  env.pump(5000); env.pump(5000);
  assert.equal(env.snap().frame.n, nBefore, '后台不算长帧');
  assert.equal(env.snap().frame.paused, 1);
  /* 回前台：hiddenMs 结算 + 首帧从新基线起算 */
  env.doc.hidden = false;
  env.dispatchDoc('visibilitychange', {});
  const s4 = env.snap();
  assert.equal(s4.refocus.flushes, 1);
  assert.ok(s4.refocus.hiddenMs >= 9000);
  env.pump(16);
  s = env.snap();
  assert.equal(s.frame.paused, 0);
  assert.ok(s.frame.max < 100, 'hidden 间隙不得计入帧间隔');
});

test('rAF 单链守卫：重复 start 不产生双链，stop 后无自续链（P01）', () => {
  const env = makeEnv();
  env.sandbox.zuPerfStart();
  env.sandbox.zuPerfStart({ collectSec: 3 });
  env.arm();
  assert.equal(env.rafPending(), 1, 'rafGen 守卫：至多一条链');
  env.pump(16);
  assert.equal(env.rafPending(), 1);
  env.sandbox.zuPerfStop();
  assert.equal(env.rafPending(), 0, 'stop 后无自续链');
});

test('rAF 句柄只清自己的：被 stop 取消的旧回调迟到时不动新链的句柄（否则切回可见 / 采集拍兜底会叠出双链）', () => {
  const env = makeEnv();
  const cbs = [];
  const origRaf = env.sandbox.requestAnimationFrame;
  env.sandbox.requestAnimationFrame = (fn) => { cbs.push(fn); return origRaf(fn); };
  boot(env);                             // 首帧已执行（建基线）并排了下一帧 cbs[1]
  const stale = cbs[1];
  env.sandbox.zuPerfStop();              // cancel 掉 cbs[1]：队列清空
  assert.equal(env.rafPending(), 0);
  env.sandbox.zuPerfStart();             // 新链：另一帧在队（句柄已是新链的）
  assert.equal(env.rafPending(), 1);
  stale();                               // 已出队的旧回调此刻才执行：不得把新链的句柄清成 0
  env.doc.hidden = true; env.dispatchDoc('visibilitychange', {});   // 切回可见：句柄在位 → 不叠帧
  env.doc.hidden = false; env.dispatchDoc('visibilitychange', {});
  assert.equal(env.rafPending(), 1, '切回可见不叠出第二条链');
  env.tick();                            // 采集拍兜底同样看句柄
  assert.equal(env.rafPending(), 1, '采集拍兜底不叠出第二条链');
  env.pump(16);
  assert.equal(env.rafPending(), 1, '链自续仍是单链');
  env.sandbox.zuPerfStop();
  assert.equal(env.rafPending(), 0);
});

/* ---------- LoAF / LongTask（P03）---------- */
test('LoAF：脚本 basename/invoker 截断/前5/styleMs 求和；<100ms 不进明细（P03）', () => {
  const env = makeEnv();
  boot(env);
  const t0 = env.nowFn();
  env.laf({
    entryType: 'long-animation-frame', startTime: t0 - 150, duration: 150,
    scripts: [
      { name: 'https://app.example.com/assets/js/bundle.main.js?latte#x', duration: 90, forcedStyleAndLayoutDuration: 40, invoker: 'renderRow' },
      { name: 'data:text/js,inline', duration: 30, forcedStyleAndLayoutDuration: 8, invoker: 'x'.repeat(300) },
      { name: 'C:\\a\\b\\c.js', duration: 10, forcedStyleAndLayoutDuration: 0, invoker: '' }
    ]
  });
  const s = env.snap();
  assert.equal(s.laf.supported, 1);
  assert.equal(s.laf.detail.length, 1, '≥100ms 才进明细');
  const d = s.laf.detail[0];
  assert.equal(d.ms, 150);
  assert.equal(d.styleMs, 48);
  assert.equal(d.scripts.length, 3);
  assert.equal(d.scripts[0].n, 'bundle.main.js');  /* 去 query/hash、只留 basename */
  assert.equal(d.scripts[1].n, '', 'data: 返回空');
  assert.equal(d.scripts[1].inv.length, 120, 'invoker 硬截 120');
  assert.equal(d.scripts[2].n, 'c.js', '认反斜杠');
  assert.ok(s.laf.detail[0].scripts[0].ms >= s.laf.detail[0].scripts[1].ms, '按耗时降序');
  /* <100ms：计数但不进明细 */
  env.laf({ entryType: 'long-animation-frame', startTime: t0, duration: 60, scripts: [] });
  const s2 = env.snap();
  assert.equal(s2.laf.detail.length, 0, 'version key：明细未变化发 []');
  const again = env.snap();
  assert.equal(again.laf.detail.length, 0);
  env.sandbox.zuPerfStop();
  const env2 = makeEnv();
  boot(env2);
  env2.laf({ entryType: 'long-animation-frame', startTime: env2.nowFn() - 200, duration: 200, scripts: [] });
  assert.equal(env2.snap().laf.detail.length, 1, '新代际明细重新可见');
});

test('LoAF 上下文：notify 信号在帧开始前算滞后、帧内为 0、无支持显示 0 能力（P03）', () => {
  const env = makeEnv();
  boot(env);
  const t = env.nowFn();
  env.sandbox.window.__zuPerfNotify();          /* 集成者注入的 notify 信号 */
  env.pump(100);                                 /* 推进 100ms */
  env.laf({ entryType: 'long-animation-frame', startTime: t + 100, duration: 150, scripts: [] });
  let s = env.snap();
  assert.equal(s.laf.detail[0].src, 'notify');
  assert.equal(s.laf.detail[0].lag, 100);
  assert.equal(s.notify.count, 1);
  /* 帧内（含帧首）= 0 */
  env.laf({ entryType: 'long-animation-frame', startTime: t - 50, duration: 300, scripts: [] });
  s = env.snap();
  assert.equal(s.laf.detail.length, 2);
  assert.equal(s.laf.detail[1].lag, 0);
  assert.equal(s.laf.detail[1].src, 'notify');
});

test('LongTask 周期计数与 collect 清零；PerformanceObserver 不支持 → supported=0（P03）', () => {
  const env = makeEnv();
  boot(env);
  env.lt({ entryType: 'longtask', startTime: 1, duration: 80 });
  env.lt({ entryType: 'longtask', startTime: 2, duration: 120 });
  let s = env.snap();
  assert.equal(s.longTask.supported, 1);
  assert.equal(s.longTask.count, 2);
  assert.equal(s.longTask.max, 120);
  assert.deepEqual(JSON.parse(JSON.stringify(s.longTask.sinceStart)), { count: 2, max: 120, totalMs: 200 }, 'sinceStart：自挂载以来累计（与周期值同源起算）');
  env.tick();
  s = env.snap();
  assert.equal(s.longTask.count, 0, '周期口径 collect 清零');
  assert.equal(s.longTask.sinceStart.count, 2, 'sinceStart 不随采集拍清零：周期值已归零，累计值仍在');
  assert.equal(s.longTask.sinceStart.max, 120);
  assert.equal(s.longTask.sinceStart.totalMs, 200);
  /* 能力探测：observe 抛错 → supported=0，不建第二个实例 */
  PoStub.supported = [];
  const env2 = makeEnv();
  boot(env2);
  assert.equal(env2.activePo().length, 1, '单实例两次 observe，不建探针实例');
  assert.equal(env2.snap().supported.longtask, 0);
  assert.equal(env2.snap().supported.laf, 0);
  PoStub.supported = ['longtask', 'long-animation-frame'];
});

test('事件载荷带起点 st（v728）：长帧与长任务各带 performance.now 口径的起点取整值、长任务缺 startTime 时为 null；计数口径不变', () => {
  const env = makeEnv();
  boot(env);
  const t0 = env.nowFn();
  env.laf({ entryType: 'long-animation-frame', startTime: t0 - 150.4, duration: 150, scripts: [] });
  env.lt({ entryType: 'longtask', startTime: t0 - 140.6, duration: 80 });
  env.lt({ entryType: 'longtask', duration: 60 });   /* 缺 startTime：不猜起点 */
  const ev = env.events.filter((e) => e.k === 'laf' || e.k === 'longtask');
  assert.deepEqual(JSON.parse(JSON.stringify(ev.map((e) => [e.k, e.v.ms, e.v.st]))),
    [['laf', 150, t0 - 150], ['longtask', 80, t0 - 141], ['longtask', 60, null]],
    '起点供诊断时间线判定「长任务落在同一长帧内」（并入该帧，不单列）');
  const s = env.snap();
  assert.equal(s.longTask.sinceStart.count, 2, '长任务计数口径不变');
  assert.equal(s.laf.sinceStart.count, 1, '长帧计数口径不变');
  /* 长帧缺 startTime：内部按「刚结束」兜底，但猜出来的起点不下发（null = 不参与并入判定） */
  env.laf({ entryType: 'long-animation-frame', duration: 60, scripts: [] });
  const guessed = env.events.filter((e) => e.k === 'laf').pop();
  assert.equal(guessed.v.st, null, '缺实测起点的长帧：st 为 null');
  assert.equal(env.snap().laf.sinceStart.count, 2, '缺 startTime 的长帧照常计数');
});

/* ---------- 滚动 / 输入（P04）---------- */
test('滚动：200ms 帧窗、anyEvents/mismatch、自身 UI 排除（P04）', () => {
  const env = makeEnv();
  boot(env);
  env.dispatchDoc('scroll', { target: env.tl });
  env.pump(50); env.pump(50);
  let s = env.snap();
  assert.equal(s.scroll.events, 1);
  assert.ok(s.scroll.p95 != null, '滚动后 200ms 内帧入环');
  env.advance(31000);
  s = env.snap();
  assert.equal(s.scroll.events, 0);
  /* 非时间线滚动只计 anyEvents → mismatch（选择器失配证据） */
  env.dispatchDoc('scroll', { target: { nodeType: 9 } });
  s = env.snap();
  assert.equal(s.scroll.anyEvents, 1);
  assert.equal(s.scroll.mismatch, 1);
  /* 自身 UI 滚动不计 */
  const own = makeEl({ closestSels: ['.zusage-panel'] });
  const evN = env.snap().scroll;
  env.dispatchDoc('scroll', { target: own });
  const evN2 = env.snap().scroll;
  assert.equal(evN2.anyEvents, evN.anyEvents, '插件自身 UI 滚动排除');
});

test('输入代理：只记时间戳、连按只记第一个、非输入框不计、选择器失配不挂 keydown（P04）', () => {
  const env = makeEnv();
  boot(env);
  env.dispatchDoc('keydown', { target: env.composer });   /* 无 key 字段：不读按键内容 */
  env.pump(42);
  let s = env.snap();
  assert.equal(s.input.supported, 1);
  assert.equal(s.input.samples, 1);
  assert.equal(s.input.p95, 42);
  /* 连按只记第一个（最坏等待） */
  env.dispatchDoc('keydown', { target: env.composer });
  env.dispatchDoc('keydown', { target: env.composer });
  env.pump(10);
  s = env.snap();
  assert.equal(s.input.samples, 2, '连按只产生一个待决样本');
  /* 非输入框不计 */
  env.dispatchDoc('keydown', { target: makeEl({}) });
  env.pump(5);
  assert.equal(env.snap().input.samples, 2);
  env.sandbox.zuPerfStop();
  /* 选择器失配：不挂 keydown（输入延迟不可用） */
  const env2 = makeEnv();
  env2.doc.q1['.chat-composer-input-surface'] = null;
  env2.doc.q1['[data-testid="v4-composer"]'] = null;
  env2.sandbox.zuPerfStart();
  env2.tick();
  assert.equal(env2.doc.listeners.keydown.length, 1, '仅 jump 的滚动键监听（输入延迟不可用）');
  assert.equal(env2.snap().input.supported, 0);
  assert.equal(env2.snap().input.p95, null, '不伪造 0');
});

/* ---------- 多会话 / 切换（P05）---------- */
function paneRoot(env, sid, seq, key) {
  const r = makeEl({ attrs: { 'data-session-pane-root': 'true', 'data-testid': key || 'v4-session-pane-workspace-main', 'data-session-id': sid, 'data-projection-seq': seq } });
  return r;
}
function fireSeq(env, root) {
  env.activeMo().forEach((m) => m.cb([{ type: 'attributes', attributeName: 'data-projection-seq', target: root }]));
}
test('多会话：5 桶 LRU、draft 不占名额、sid 截 8 位（P05）', () => {
  const env = makeEnv();
  const root = paneRoot(env, 'sess-aaaaaaaa', '1');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  env.doc.qa['[data-session-id][data-projection-seq]'] = [root];
  boot(env);
  env.tick();                                   /* 发现路径建桶 s1 */
  const sids = ['sess-bbbb-1', 'sess-cccc-22', 'sess-dddd-333', 'sess-eeee-4444', 'sess-ffff-55555'];
  sids.forEach((sid, i) => {
    root.attrs['data-session-id'] = sid;
    root.attrs['data-projection-seq'] = String(i + 10);
    env.advance(100);
    fireSeq(env, root);                          /* 活跃路径：commit 建桶 */
  });
  let s = env.snap();
  assert.equal(s.sessions.length, 5, '有界 5 桶');
  const have = s.sessions.map((x) => x.sid).join(',');
  assert.ok(have.indexOf('sess-aaa') < 0, 'LRU 淘汰最久未活跃桶');
  assert.ok(have.indexOf('sess-eee') >= 0);
  assert.ok(s.sessions.every((x) => x.sid.length <= 8), 'sid 截 8 位');
  /* draft 不占名额 */
  root.attrs['data-session-id'] = 'draft';
  env.tick();
  assert.equal(env.snap().sessions.length, 5);
});

test('会话切换：2s 帧切片、30s LoAF 归并、A→B→A 合并、early 冻结不扫 DOM、指纹 version key（P05）', () => {
  const env = makeEnv();
  const root = paneRoot(env, 'sess-1', '1');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  boot(env);
  root.attrs['data-projection-seq'] = '2';
  root.attrs['data-session-id'] = 'sess-2';
  env.advance(200);
  env.pump(0);           /* advance 间隙在切换前结算，不计入切换帧切片 */
  fireSeq(env, root);
  /* 2s 内帧切片 + 30s 内 LoAF 归并，之后才取首份快照（version key 语义） */
  env.pump(100); env.pump(150);
  env.laf({ entryType: 'long-animation-frame', startTime: env.nowFn() - 120, duration: 120, scripts: [] });
  let s = env.snap();
  assert.equal(s.switch.items.length, 1);
  assert.equal(s.switch.items[0].from, 'sess-1');
  assert.equal(s.switch.items[0].to, 'sess-2');
  assert.equal(s.switch.items[0].f2n, 2);
  assert.equal(s.switch.items[0].f2max, 150);
  assert.equal(s.switch.items[0].lafN30s, 1);
  assert.equal(s.switch.items[0].settled, 0);
  /* 指纹未变发 [] */
  assert.equal(env.snap().switch.items.length, 0, 'version key');
  /* 越过 2s → settled（内容变化 → 指纹前进）；再切产出第二条 */
  env.pump(2200);
  root.attrs['data-session-id'] = 'sess-3';
  root.attrs['data-projection-seq'] = '3';
  env.advance(50);
  fireSeq(env, root);
  s = env.snap();
  assert.equal(s.switch.items.length, 2, '指纹已变，吐出全量');
  assert.equal(s.switch.items[0].settled, 1, '2s 后 settled');
  assert.equal(s.switch.items[1].to, 'sess-3');
  /* early 冻结：2s 内再切，上一条截断（走缓存 domBefore/turnsBefore，绝不现扫 DOM）。
   * 间隔取 200ms > 去重窗 150ms：连续快翻按上游语义并记录更新目标，不算新切换。 */
  root.attrs['data-session-id'] = 'sess-4';
  root.attrs['data-projection-seq'] = '4';
  env.advance(200);
  fireSeq(env, root);
  env.pump(100);
  root.attrs['data-session-id'] = 'sess-5';
  root.attrs['data-projection-seq'] = '5';
  env.advance(200);
  fireSeq(env, root);
  s = env.snap();
  assert.equal(s.switch.items.length, 4);
  assert.equal(s.switch.items[1].settledEarly, 1, 'r2 被 r3 截断');
  assert.equal(s.switch.items[2].settledEarly, 1, 'r3 被 r4 截断');
  assert.equal(s.switch.items[3].from, 'sess-4');
  /* A→B→A 往返合并（150ms 内回跳 → pop，记录数回落） */
  root.attrs['data-session-id'] = 'sess-4';
  root.attrs['data-projection-seq'] = '6';
  env.advance(10);
  fireSeq(env, root);
  const s2 = env.snap();
  assert.equal(s2.switch.items.length, 3, 'A→B→A pop 合并为未切（4→3）');
  assert.equal(s2.switch.items[2].to, 'sess-4', '弹出的是 4→5 往返');
});

/* ---------- 浏览器（P08）---------- */
test('浏览器：三段选择器 1/0/null 三态，绝不回退 0、不读 src（P08）', () => {
  const env = makeEnv();
  boot(env);
  /* 2026-11-30 空载治理：面板确认关闭时 guest 探测短路（另行用例）。本用例验三态本身，面板置开。 */
  env.btnTerm.attrs['data-state'] = 'open';
  env.btnPane.attrs['data-state'] = 'open';
  /* 有 browser-use 标记但都未选中 → 0 */
  env.doc.q1['[data-browser-use-tab-id]'] = makeEl({});
  env.tick();
  assert.equal(env.snap().browser.webview, 0);
  /* 选中 browser-use webview → 1 */
  env.doc.q1['[data-browser-use-tab-id]:not([aria-hidden="true"]) webview'] = makeEl({});
  env.tick();
  assert.equal(env.snap().browser.webview, 1);
  /* 无任何 webview → null（不检测不归因） */
  env.doc.q1['[data-browser-use-tab-id]'] = null;
  env.doc.q1['[data-browser-use-tab-id]:not([aria-hidden="true"]) webview'] = null;
  env.tick();
  assert.equal(env.snap().browser.webview, null);
  /* legacy：有布局盒 → 1；全 hidden（无布局盒）→ 0 */
  env.doc.q1['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [makeEl({ clientRects: [] })];
  env.doc.qa['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [makeEl({ clientRects: [] })];
  env.tick();
  assert.equal(env.snap().browser.webview, 0);
  env.doc.qa['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [makeEl({ clientRects: [{}] })];
  env.tick();
  assert.equal(env.snap().browser.webview, 1);
  /* 无焦点 → focus 0；稳定组排除字段 */
  env.doc.focused = false;
  env.tick();
  const s = env.snap();
  assert.equal(s.browser.focus, 0);
  assert.ok('sinceVisibleMs' in s.browser && 'switchRecent' in s.browser && 'refocusRecent' in s.browser);
});

/* ---------- T1 / 任务插桩（P09 / internal）---------- */
test('zuPerfTimerRecord：最近 10 条、字符串截断、周期计数；timer 关时拒收（P09）', () => {
  const env = makeEnv();
  boot(env, { observations: { timer: true } });
  for (let i = 0; i < 12; i++) {
    env.sandbox.zuPerfTimerRecord({ t: 1000 + i, mt: 900 + i, ms: 50 + i, interval: 120, kind: 'interval', name: 's'.repeat(200) + i, loc: 'i'.repeat(300) + ':' + i });
  }
  let s = env.snap();
  assert.equal(s.timer.detail.length, 10);
  assert.equal(s.timer.detail[0].src.length, 80, 'name → src 硬截 80');
  assert.ok(s.timer.detail[0].src.slice(-1) !== '0' && s.timer.detail[0].src.slice(-1) !== '1', '最早的记录被挤出');
  assert.equal(s.timer.detail[9].invoker.length, 120, 'loc → invoker 硬截 120');
  assert.equal(s.timer.detail[9].kind, 'interval');
  assert.equal(s.timer.count, 12);
  assert.equal(s.timer.max, 61);
  assert.ok(env.events.some((e) => e.k === 'timer' && e.v.ms === 61), 'timer 事件入时间线');
  env.tick();
  assert.equal(env.snap().timer.count, 0, '周期口径清零、epoch 前进');
  assert.equal(env.snap().timer.detail.length, 0, 'version key：明细未变化发 []');
  /* timer 观测关：不收 */
  const env2 = makeEnv({ observations: { timer: false } });
  boot(env2);
  env2.sandbox.zuPerfTimerRecord({ ms: 99, kind: 'timeout', name: 'x', loc: 'y' });
  assert.equal(env2.snap().timer, null, 'timer 观测关：不收且快照整体 null');
});

test('T1 冻结契约（G2）：{t,mt,ms,interval,name,loc} 喂入 → delay/src/invoker 正确落值；interval 缺失为 null 不落 0', () => {
  const env = makeEnv();
  boot(env, { observations: { timer: true } });
  /* 真实发送方形状（05-perf-patches.js zuPatchTimerRecord 的调用实参） */
  env.sandbox.zuPerfTimerRecord({ t: 5000, mt: 4000, ms: 88, interval: 250, kind: 'timeout', name: 'pollHandler', loc: 'vendor.bundle.js:12:34' });
  let s = env.snap();
  const d = s.timer.detail[0];
  assert.equal(d.ms, 88);
  assert.equal(d.delay, 250, 'interval → delay（原定间隔）');
  assert.equal(d.src, 'pollHandler', 'name → src（handler 名）');
  assert.equal(d.invoker, 'vendor.bundle.js:12:34', 'loc → invoker（调用方 basename:line:col）');
  assert.equal(d.kind, 'timeout');
  const ev = env.events.filter((e) => e.k === 'timer').pop();
  assert.equal(ev.v.delay, 250, 'timer 事件 delay 落值');
  assert.equal(ev.v.kind, 'timeout');
  assert.equal(ev.ctx.src, 'pollHandler', '事件 ctx.src');
  assert.equal(ev.ctx.invoker, 'vendor.bundle.js:12:34', '事件 ctx.invoker');
  /* interval 缺失/非有限数 = 未知（null），不得落 0 假值 */
  env.sandbox.zuPerfTimerRecord({ t: 5100, ms: 60 });
  env.sandbox.zuPerfTimerRecord({ t: 5200, ms: 61, interval: NaN });
  s = env.snap();
  assert.equal(s.timer.detail[1].delay, null, 'interval 缺失 → null');
  assert.equal(s.timer.detail[1].src, 'anonymous', 'name 缺失 → anonymous');
  assert.equal(s.timer.detail[1].invoker, '');
  assert.equal(s.timer.detail[2].delay, null, 'interval 非有限数 → null');
  assert.equal(env.events.filter((e) => e.k === 'timer').pop().v.delay, null);
});

test('timer 快照三态（G3）：probe installed/lost 分列；probe 抛错 fail-closed；timer 关整体 null', () => {
  const env = makeEnv();
  boot(env, { observations: { timer: true } });
  env.sandbox.zuPatchTimerProbeState = () => ({ installed: true, lost: false });
  let s = env.snap();
  assert.equal(s.timer.supported, true, '已装上 → supported true');
  assert.equal(s.timer.lost, false);
  assert.deepEqual(Object.keys(s.timer).sort(), ['count', 'detail', 'epoch', 'lost', 'max', 'supported'], '快照补齐 supported/lost/epoch/count/max/detail');
  env.sandbox.zuPatchTimerProbeState = () => ({ installed: false, lost: true });
  s = env.snap();
  assert.equal(s.timer.supported, false, '被宿主替换 → 未装上');
  assert.equal(s.timer.lost, true, 'lost 单列');
  env.sandbox.zuPatchTimerProbeState = () => ({ installed: false, lost: false });
  s = env.snap();
  assert.equal(s.timer.supported, false, '从未装上 → supported false');
  assert.equal(s.timer.lost, false);
  env.sandbox.zuPatchTimerProbeState = () => { throw new Error('probe fault'); };
  s = env.snap();
  assert.equal(s.timer.supported, false, 'probe 抛错 fail-closed 未装上');
  assert.equal(s.timer.lost, false);
  /* timer 观测关（默认）→ timer 整体 null */
  const env2 = makeEnv();
  boot(env2);
  assert.equal(env2.snap().timer, null, 'T1 未启用 → timer null');
});

test('zuPerfMark：count/avg/p95/max、样本 value=各任务 P95 最大值、永不抛（internal）', () => {
  const env = makeEnv();
  boot(env);
  env.sandbox.zuPerfMark('heavy', 10);
  env.sandbox.zuPerfMark('heavy', 30);
  env.sandbox.zuPerfMark('heavy', 2);
  env.sandbox.zuPerfMark(null, -1); zuPerfSafe(env, 'x', 'abc'); zuPerfSafe(env, undefined, 5);
  env.tick();
  const plug = env.published.filter((x) => x.key === 'performance:plugin').pop();
  assert.ok(plug, 'internal 开 → 发布 plugin 样本');
  const task = plug.sample.values.tasks.filter((x) => x.name === 'heavy')[0];
  assert.equal(task.count, 3);
  assert.equal(task.max, 30);
  assert.equal(task.p95, 30);
  assert.equal(plug.sample.value, 30);
  assert.equal(plug.sample.source, 'task-wall');
  assert.equal(plug.sample.unit, 'ms');
  assert.ok(plug.sample.detail.tasks.length >= 1);
  /* 慢任务事件（≥8ms 才进时间线） */
  assert.ok(env.events.some((e) => e.k === 'task' && e.v.ms === 30));
  assert.ok(!env.events.some((e) => e.k === 'task' && e.v.ms === 2));
  /* internal 关：不发布、不记录 */
  const env2 = makeEnv();
  boot(env2, { observations: { internal: false } });
  env2.sandbox.zuPerfMark('heavy', 100);
  env2.tick();
  assert.equal(env2.published.filter((x) => x.key === 'performance:plugin').length, 0, 'internal 关不发布');
  assert.deepEqual(Object.keys(env2.snap().tasks), []);
});
function zuPerfSafe(env, a, b) { env.sandbox.zuPerfMark(a, b); }

/* ---------- 样本形状与门控 ---------- */
test('performance:electron 样本形状逐字符合；frame 关不发布', () => {
  const env = makeEnv();
  boot(env);
  env.pump(16); env.pump(16);
  env.tick();
  const el2 = env.published.filter((x) => x.key === 'performance:electron').pop();
  assert.ok(el2, 'frame 开 → 发布 electron 样本');
  const sm = el2.sample;
  assert.deepEqual(Object.keys(sm).sort(), ['quality', 'sampleIntervalMs', 'sampledAt', 'source', 'state', 'unit', 'value', 'values']);
  assert.equal(sm.unit, 'ms');
  assert.equal(sm.quality, 'measured');
  assert.equal(sm.source, 'raf');
  assert.equal(sm.state, 'ok');
  assert.equal(sm.sampleIntervalMs, 5000);
  assert.deepEqual(Object.keys(sm.values).sort(), ['commitRate', 'longTaskTotalMs', 'longTasks', 'max', 'maxSinceAttach', 'n', 'p50']);
  assert.equal(sm.value, env.snap().frame.p95, 'value = 最近 30s 帧 P95');
  env.sandbox.zuPerfStop();
  const env2 = makeEnv();
  boot(env2, { observations: { frame: false } });
  env2.tick(); env2.tick();
  assert.equal(env2.published.filter((x) => x.key === 'performance:electron').length, 0, 'frame 关不发布');
});

test('zuPerfFrameSeries：30s 逐帧序列旧→新（epoch 锚定）、高刷降采样、未启动 null', () => {
  const env = makeEnv();
  boot(env);
  assert.equal(env.sandbox.zuPerfFrameSeries(), null, '无样本不伪造');
  for (let i = 0; i < 50; i++) env.pump(16);
  const arr = env.sandbox.zuPerfFrameSeries();
  assert.ok(Array.isArray(arr) && arr.length >= 2);
  assert.equal(arr[0].ms, 16, '首个实测帧间隔');
  assert.ok(arr[arr.length - 1].ms === 16);
  assert.ok(arr.every((x, i) => i === 0 || x.t >= arr[i - 1].t), '旧→新');
  const wall0 = arr[0].t;
  assert.ok(wall0 > 1e12, 't 为 epoch ms（startedAt 锚定）');
  /* 降采样：>360 样本时步进抽取且恒含最新 */
  for (let i = 0; i < 600; i++) env.pump(60);
  const arr2 = env.sandbox.zuPerfFrameSeries();
  assert.ok(arr2.length <= 361, '降采样上限');
  env.sandbox.zuPerfStop();
  assert.equal(env.sandbox.zuPerfFrameSeries(), null, '停止后 null');
});

/* ---------- DOM / Heap / 锚点 / 提交速率 ---------- */
test('DOM/Heap 低频 60s、turns 计数、heap 缺席为 null、提交速率与 commit 环', () => {
  const env = makeEnv();
  env.doc.qa['[data-v4-turn-unit="true"]'] = [makeEl({}), makeEl({})];
  const root = paneRoot(env, 'sess-1', '1');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  boot(env);
  env.tick();                       /* 首拍 dom 立即采样（domLastAt=0） */
  let s = env.snap();
  assert.equal(s.dom.count, 9000);
  assert.equal(s.dom.turns, 2);
  assert.equal(s.dom.heapMB, null, 'performance.memory 缺席 → null');
  env.tick();
  env.doc.allCount = 9500;
  s = env.snap();
  assert.equal(s.dom.count, 9000, '60s 内不重复全量计数');
  env.advance(61000);
  env.tick();
  assert.equal(env.snap().dom.count, 9500);
  /* 提交速率：同值 seq 不计、primed 首变不算 */
  root.attrs['data-projection-seq'] = '2';
  fireSeq(env, root);
  root.attrs['data-projection-seq'] = '2';
  fireSeq(env, root);
  root.attrs['data-projection-seq'] = '3';
  env.advance(100);
  fireSeq(env, root);
  assert.equal(env.snap().commit.n, 1, '同值不计 + 首变不算间隔，第二个变更有 1 个间隔');
});

test('锚点观测默认关；开启后只报无滚动期的异常位移', () => {
  const env = makeEnv();
  boot(env);
  env.tl.scrollTop = 500;
  env.tick();
  assert.equal(env.events.filter((e) => e.k === 'anchor').length, 0, '默认关');
  env.sandbox.zuPerfStop();
  const env2 = makeEnv();
  boot(env2, { observations: { anchor: true } });
  env2.tick();
  env2.tl.scrollTop = 700;         /* 200px 跳变、周期内无滚动事件 */
  env2.tick();
  const evs = env2.events.filter((e) => e.k === 'anchor');
  assert.equal(evs.length, 1);
  assert.equal(evs[0].v.d, 690);
  assert.equal(evs[0].q, 'measured');
});

/* ---------- 生命周期 ---------- */
test('启停幂等：stop 撤 observer/rAF/监听/MO/hook/timer，dispose 链先停 perf 再走旧链', () => {
  const env = makeEnv();
  let prevCalled = 0;
  env.sandbox.__zusageDispose = function () { prevCalled++; };
  boot(env);
  env.tick();
  assert.equal(typeof env.sandbox.__zuPerfNotify, 'function');
  assert.ok(env.activePo().length >= 1);
  assert.ok(env.allMo().length >= 1, 'MO 实例已建');
  assert.ok(env.timers.length >= 1);
  const docCount = Object.keys(env.doc.listeners).reduce((n, k) => n + env.doc.listeners[k].length, 0);
  const winCount = Object.keys(env.winL).reduce((n, k) => n + env.winL[k].length, 0);
  assert.ok(docCount > 0 && winCount > 0);
  /* 旧代的八个 window 句柄：观测启动后本环恒为链顶，被包住的旧链不会自删——由本环复刻（2026-11-30，总开关默认开后是默认路径） */
  const HANDLES = ['__zusageDispose', '__zusageUpdate', '__zusagePluginUpdate', '__zusagePluginResult', '__zusageGitState', '__zusageDeliverTurnText', '__zusageSidWs', '__zusagePaneScopes'];
  for (const k of HANDLES.slice(1)) env.sandbox[k] = function staleGenerationHandle() {};
  env.sandbox.__zusageOverlay = true;
  assert.equal(env.sandbox.__zusageDispose.name, 'zuPerfDisposeChain', 'the perf wrapper owns the chain top');
  env.sandbox.__zusageDispose();     /* dispose 链：zuPerfStop → 旧链 */
  assert.equal(prevCalled, 1);
  for (const k of HANDLES) assert.equal(env.sandbox[k], undefined, k + ' removed once the chain has run');
  assert.equal(env.sandbox.__zusageOverlay, false);
  assert.equal(env.snap().started, false);
  assert.equal(env.sandbox.__zuPerfNotify, undefined, '全局 hook 已删除');
  assert.equal(env.rafPending(), 0);
  assert.equal(env.timers.length, 0, 'collect/observer 定时器已清');
  assert.equal(env.activePo().length, 0, 'observer 已 disconnect');
  assert.ok(env.allMo().every((m) => m.disconnected), 'MO 已 disconnect');
  const docCount2 = Object.keys(env.doc.listeners).reduce((n, k) => n + env.doc.listeners[k].length, 0);
  const winCount2 = Object.keys(env.winL).reduce((n, k) => n + env.winL[k].length, 0);
  assert.equal(docCount2, 0, 'document 监听归零');
  assert.equal(winCount2, 0, 'window 监听归零');
  env.sandbox.zuPerfStop();          /* 幂等 */
  env.sandbox.zuPerfStop();
  assert.equal(prevCalled, 1);
  /* keydown 挂载后 dispose 一并撤除 */
  const env3 = makeEnv();
  boot(env3);
  assert.ok(env3.doc.listeners.keydown && env3.doc.listeners.keydown.length === 2, '输入 + jump 滚动键两条 keydown');
  env3.sandbox.zuPerfStop();
  assert.ok(!env3.doc.listeners.keydown || env3.doc.listeners.keydown.length === 0, 'keydown 监听已撤');
});

test('dispose 链自删只在本环占链顶时生效：第三方仍包在本环之上时旧代句柄保留', () => {
  const env = makeEnv();
  let prevCalled = 0;
  env.sandbox.__zusageDispose = function () { prevCalled++; };
  boot(env);
  env.tick();
  const inner = env.sandbox.__zusageDispose;
  assert.equal(inner.name, 'zuPerfDisposeChain', '观测启动后本环在链上');
  env.sandbox.__zusageUpdate = function keep() {};
  env.sandbox.__zusageOverlay = true;
  env.sandbox.__zusageDispose = function () { inner(); };   /* 第三方包在链顶 */
  env.sandbox.__zusageDispose();
  assert.equal(prevCalled, 1);
  assert.equal(typeof env.sandbox.__zusageUpdate, 'function', 'handles kept when another wrapper owns the chain top');
  assert.equal(env.sandbox.__zusageOverlay, true);
});

test('stale 守卫：异步回调直接返回，collect 拍自停；移动模式不启动', () => {
  const env = makeEnv();
  boot(env);
  env.sandbox.__stale = true;
  env.pump(16);
  assert.equal(env.rafPending(), 0, 'rAF 链自灭');
  env.tick();
  assert.equal(env.snap().started, false, 'collect 拍 stale 自停');
  /* 移动远控页 */
  const env2 = makeEnv();
  env2.sandbox.__zusageMobileMode = true;
  assert.equal(env2.sandbox.zuPerfStart(), null);
  env2.sandbox.zuPerfSync();
  assert.equal(env2.snap().started, false);
  assert.equal(env2.rafPending(), 0);
  assert.equal(env2.sandbox.__zuPerfNotify, undefined);
});

test('zuPerfSync：主开关/observe/全观测关/配置缺位 → stop；开关齐全 → 启动并应用最新 opts', () => {
  const env = makeEnv();
  env.sandbox.__rcMaster = false;
  env.sandbox.zuPerfSync();
  assert.equal(env.snap().started, false, '主开关关 → 不启动');
  env.sandbox.__rcMaster = true;
  env.setCfg({ observe: false });
  env.sandbox.zuPerfSync();
  assert.equal(env.snap().started, false, 'observe 关 → stop');
  env.setCfg({ observe: true, observations: { frame: false, longtask: false, laf: false, lafCtx: false, dom: false, scroll: false, input: false, session: false, older: false, switch: false, pane: false, browser: false, internal: false, jump: false, timer: false, anchor: false } });
  env.sandbox.zuPerfSync();
  assert.equal(env.snap().started, false, '15 项全关 → stop');
  env.setCfg({ observe: true, observations: {}, collectSec: 1, thresholds: { warnMs: 30, badMs: 90 } });
  env.sandbox.zuPerfSync();
  let s = env.snap();
  assert.equal(s.started, true);
  assert.equal(s.collectSec, 1);
  assert.equal(s.warnMs, 30);
  assert.equal(s.frame.n, 0);
  env.pump(0);   /* 首拍只建基线 */
  env.pump(16);
  assert.equal(env.snap().frame.n, 1, '启动后 rAF 已挂');
  /* 配置变化：apply 最新 opts（collectSec 变更重排拍） */
  env.setCfg({ collectSec: 3 });
  env.sandbox.zuPerfSync();
  assert.equal(env.snap().collectSec, 3);
  env.sandbox.zuPerfStop();
  /* zuRcCfg 缺席 → 不启动（平行模块未装时不观测） */
  const env2 = makeEnv();
  env2.sandbox.zuRcCfg = undefined;
  env2.sandbox.__rcMaster = true;
  env2.sandbox.zuPerfSync();
  assert.equal(env2.snap().started, false);
});

test('有提交无帧不宣称流畅（G1/MAJ-1）：中性「无帧样本」，颜色 null', () => {
  const env = makeEnv();
  const root = paneRoot(env, 'sess-1', '1');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  boot(env);
  /* 主线程被长任务占死、rAF 一帧不落，store/MO 旁路提交照常到达 */
  root.attrs['data-projection-seq'] = '2';
  fireSeq(env, root);
  root.attrs['data-projection-seq'] = '3';
  env.advance(100);
  fireSeq(env, root);
  env.tick();   /* 重算 commitRate */
  const s = env.snap();
  assert.equal(s.frame.n, 0, '前置：无有效帧');
  assert.ok(s.commit.rate > 0, '前置：提交速率 > 0');
  assert.equal(s.frame.verdictZh, '无帧样本');
  assert.equal(s.frame.verdictEn, 'No frame samples');
  assert.equal(s.frame.verdictColor, null, '中性态不染色，不得宣称流畅');
  /* 完全无信号仍为空闲 */
  const env2 = makeEnv();
  boot(env2);
  assert.equal(env2.snap().frame.verdictZh, '空闲');
});

test('MO attributeFilter 含 data-session-id（MINOR 1）：sid 原地切换不依赖 seq 变更', () => {
  const env = makeEnv();
  const root = paneRoot(env, 'sess-1', '7');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  boot(env);
  const mo = env.activeMo()[0];
  assert.ok(mo.targets.length >= 1 && mo.targets[0].opts.attributeFilter.indexOf('data-session-id') >= 0, '过滤器登记 data-session-id');
  /* 只改 sid、不改 seq：MO 原地改 data-session-id 是切换入口之一（spec §B switch） */
  root.attrs['data-session-id'] = 'sess-2';
  env.advance(200);
  env.activeMo().forEach((x) => x.cb([{ type: 'attributes', attributeName: 'data-session-id', target: root }]));
  const s = env.snap();
  assert.equal(s.switch.items.length, 1, 'sid-only 变更即检出切换');
  assert.equal(s.switch.items[0].from, 'sess-1');
  assert.equal(s.switch.items[0].to, 'sess-2');
  assert.equal(s.commit.n, 0, 'sid 变更不算提交（无 seq 变更）');
});

test('performance:plugin 窗内无有效样本发 value:null/state:loading（MINOR 2），有效 0 保留', () => {
  const env = makeEnv();
  boot(env);
  env.tick();   /* 无任何任务插桩样本 */
  let plug = env.published.filter((x) => x.key === 'performance:plugin').pop();
  assert.ok(plug, 'internal 开 → 照常发布');
  assert.equal(plug.sample.value, null, '无样本 = 未知，不发布 0');
  assert.equal(plug.sample.state, 'loading');
  env.sandbox.zuPerfMark('heavy', 0);   // 有效 0 必须保留
  env.tick();
  plug = env.published.filter((x) => x.key === 'performance:plugin').pop();
  assert.equal(plug.sample.value, 0);
  assert.equal(plug.sample.state, 'ok');
});

test('collect 拍内同步 stop 不重挂孤儿定时器（MINOR 4）', () => {
  const env = makeEnv();
  boot(env);
  env.doc.hasFocus = function () { env.sandbox.zuPerfStop(); return true; };   // 拍体内（browserTick）同步熔断路径
  env.tick();
  assert.equal(env.snap().started, false, '拍内 stop 已生效');
  assert.equal(env.timers.length, 0, 'stop 之后不得重挂 collect 孤儿定时器');
  assert.equal(env.rafPending(), 0);
  assert.ok(env.activePo().length === 0 && env.activeMo().length === 0);
});

/* ---------- 缺口补强：补页差分分类（P06）、稳定组 3s/30s 与 LoAF 不归 guest（P08）---------- */
/* ---------- 补页差分（P06）：虚拟列表替身 ----------
 * 宿主时间线只渲染视口附近的行，DOM 首行跟着滚动走。替身按同一模型工作：rows = [{ id, top, h }]（top 是内容坐标），
 * 「渲染」= [scrollTop − OVERSCAN, scrollTop + clientH + OVERSCAN] 内的行；row.getBoundingClientRect() 给相对视口的位置。 */
function vlist(env, opts = {}) {
  const OVER = 1000, H = 40;
  const tl = {
    nodeType: 1,   // onScroll 的元素/文档过滤要读 nodeType（真实元素恒 1）
    scrollTop: 0, clientHeight: 600, paneSid: opts.sid || null, attrs: { 'data-testid': 'v4-timeline' },
    addEventListener() { }, removeEventListener() { },
    getAttribute(n) { return this.attrs[n] != null ? this.attrs[n] : null; },
    closest() { return this.paneSid ? { getAttribute: () => this.paneSid } : null; },
    getBoundingClientRect() { return { top: 0, height: this.clientHeight, bottom: this.clientHeight }; },
    querySelectorAll() {
      const lo = this.scrollTop - OVER, hi = this.scrollTop + this.clientHeight + OVER;
      return rows.filter((r) => r.top + r.h > lo && r.top < hi).sort((x, y) => x.top - y.top).map((r) => ({
        getAttribute(n) { return n === 'data-row-id' ? String(r.id) : null; },
        getBoundingClientRect() { const top = r.top - tl.scrollTop; return { top, height: r.h, bottom: top + r.h }; },
      }));
    },
  };
  const rows = [];
  const api = {
    tl, rows,
    seed(startId, n, idOf) { rows.length = 0; for (let i = 0; i < n; i++) rows.push({ id: idOf ? idOf(i) : startId + i, top: i * H, h: H }); },
    prepend(n, hEach) {   /* 上方插入 n 行更早的行：所有既有行下移；返回插入高度 */
      const hh = hEach || H, min = Math.min(...rows.map((r) => (typeof r.id === 'number' ? r.id : 0)));
      const base = Number.isFinite(min) ? min : 1;
      rows.forEach((r) => { r.top += n * hh; });
      const add = [];
      for (let i = 0; i < n; i++) add.push({ id: base - (n - i), top: i * hh, h: hh });
      rows.unshift(...add);
      return n * hh;
    },
    append(n) { const topMax = Math.max(...rows.map((r) => r.top + r.h)); for (let i = 0; i < n; i++) rows.push({ id: 100000 + i, top: topMax + i * H, h: H }); return n * H; },
    growAbove(px) { rows.forEach((r) => { r.top += px; }); return px; },   /* 上方内容变高，没有新行 */
    scroll(px) { tl.scrollTop = Math.max(0, tl.scrollTop + px); },
  };
  env.doc.q1['[data-testid="v4-timeline"]'] = tl;
  return api;
}
const olderEvts = (env) => env.events.filter((e) => e.k === 'older');
const NOOP = (x) => x;

test('补页差分（P06）：首拍只建基线；之后没有补页的每一拍都不记', () => {
  const env = makeEnv();
  const v = vlist(env);
  v.seed(1000, 200);
  v.tl.scrollTop = 6000;   /* 视口 [6000, 6600]，渲染 5000–7600 */
  boot(env);
  env.tick();
  assert.equal(olderEvts(env).length, 0, '首拍建基线不记');
  assert.equal(env.snap().older.detected, 1);
  assert.equal(env.snap().older.wrapped, 0, '未装包装时 wrapped 计数为 0');
  for (let i = 0; i < 5; i++) env.tick();
  assert.equal(olderEvts(env).length, 0, '静止不动不记');
});

test('补页差分：上方插入更早的行且锚行在内容里下移才记（推断 px）；滚动锚定与置顶两种落法都认', () => {
  const env = makeEnv();
  const v = vlist(env);
  v.seed(1000, 200);
  v.tl.scrollTop = 300;   /* 视口离已加载窗口的顶部很近（补页就是在滚到顶附近时触发的） */
  boot(env);
  env.tick();
  /* 滚动锚定：上方插入 5 行（200px），scrollTop 同步 +200，锚行屏幕位置不变 */
  let px = v.prepend(5);
  v.tl.scrollTop += px;
  env.tick();
  let evs = olderEvts(env);
  assert.equal(evs.length, 1, '一次补页恰记一条');
  assert.equal(evs[0].v.prepend, 1);
  assert.equal(evs[0].v.px, 200, '推断的插入高度');
  assert.equal(evs[0].v.firstChanged, undefined, '不再用首行变化口径');
  assert.equal(evs[0].q, 'estimated');
  assert.equal(evs[0].ctx, undefined);
  const s = env.snap();
  assert.equal(s.older.events.length, 1);
  assert.equal(s.older.events[0].prepend, 1);
  assert.equal(s.older.events[0].px, 200);
  assert.ok(typeof s.older.events[0].mt === 'number');
  /* 置顶落法：回到已加载窗口顶部，补页后 scrollTop 仍是 0，锚行被整体推下去 */
  v.tl.scrollTop = 0;
  env.tick();   /* 滚动：建新基线 */
  assert.equal(olderEvts(env).length, 1, '向下滚到顶不算补页');
  px = v.prepend(5);
  env.tick();
  evs = olderEvts(env);
  assert.equal(evs.length, 2, '置顶补页也记');
  assert.equal(evs[1].v.px, 200);
  /* 视口远在底部时上方插入：新行不在渲染区里（缓冲之外），没有任何可观测的行变化 → 漏记（宁可漏记） */
  v.tl.scrollTop = 7000;
  env.tick();
  px = v.prepend(5);
  v.tl.scrollTop += px;
  env.tick();
  assert.equal(olderEvts(env).length, 2, '视口离顶太远：上方插入不在渲染区，判不了，不记');
});

test('补页差分：向上滚动、向下滚动、上方内容变高、底部追加都不记；插入太矮（<16px）不记', () => {
  const env = makeEnv();
  const v = vlist(env);
  v.seed(1000, 400);
  v.tl.scrollTop = 8000;
  boot(env);
  env.tick();
  /* 向上滚 1500px：超出缓冲，渲染出的最小行 id 变小，但锚行在内容里的位置没动 */
  v.scroll(-1500);
  env.tick();
  assert.equal(olderEvts(env).length, 0, '向上滚动：更小的行 id 进入渲染区也不算补页');
  v.scroll(900);
  env.tick();
  assert.equal(olderEvts(env).length, 0, '向下滚动不记');
  /* 上方内容变高 300px（没有更小的行 id），scrollTop 随滚动锚定 +300 */
  const g = v.growAbove(300);
  v.tl.scrollTop += g;
  env.tick();
  assert.equal(olderEvts(env).length, 0, '上方内容变高不记（没有更早的行进来）');
  /* 底部追加（流式），跟随到最新 */
  const ap = v.append(10);
  v.tl.scrollTop += ap;
  env.tick();
  assert.equal(olderEvts(env).length, 0, '底部追加不记');
  /* 上方插入一行只有 10px 高：低于 16px 门槛不记 */
  const tiny = v.prepend(1, 10);
  v.tl.scrollTop += tiny;
  env.tick();
  assert.equal(olderEvts(env).length, 0, '插入太矮不记');
});

test('补页差分：锚行被挤出渲染区（补页太高）→ 漏记并重建基线；之后的补页照记', () => {
  const env = makeEnv();
  const v = vlist(env);
  v.seed(1000, 400);
  v.tl.scrollTop = 0;
  boot(env);
  env.tick();
  v.prepend(100);   /* 4000px：旧锚行落到渲染区之外 */
  env.tick();
  assert.equal(olderEvts(env).length, 0, '锚行不在了：判不了，不记（宁可漏记）');
  v.prepend(5);
  env.tick();
  const evs = olderEvts(env);
  assert.equal(evs.length, 1, '基线已重建到新的首行');
  assert.equal(evs[0].v.px, 200);
});

test('补页差分：切会话、换时间线元素、行 id 不是数字串 → 基线作废不记；switch 观测键关着也一样（审查 19 M1）', () => {
  for (const switchOn of [true, false]) {
    const env = makeEnv();
    const v = vlist(env, { sid: 'sess-a' });
    v.seed(1000, 200);
    v.tl.scrollTop = 6000;
    boot(env, { observations: { older: true, switch: switchOn } });
    env.tick();
    /* 切到另一个会话：行 id 与旧会话重叠（新列表里仍有刚才的锚行 id）、位置整体错开、更小的 id 进入渲染区——
       不复位基线的话会误判成「锚行下移 + 更小 id」 */
    const prevAnchor = Number(env.sandbox.zuPerfS.older.anchorId);   // 会话 a 里视口顶下第一行
    v.tl.paneSid = 'sess-b';
    v.seed(900, 300);
    v.tl.scrollTop = (prevAnchor - 900) * 40 - 300;   // 让同一个 id 出现在视口上方 300px
    env.tick();
    assert.equal(olderEvts(env).length, 0, '切会话那一拍只重建基线（switch=' + switchOn + '）');
    v.tl.scrollTop = 250;
    env.tick();
    assert.equal(olderEvts(env).length, 0, '新会话里的滚动不记');
    const px = v.prepend(4);
    v.tl.scrollTop += px;
    env.tick();
    assert.equal(olderEvts(env).length, 1, '新会话里的真实补页照记');
    assert.equal(olderEvts(env)[0].v.px, 160);
    /* 观测的时间线元素换了（分屏重排 / 重挂载）：新元素里也有同一个锚行 id、位置错开、更小的 id 进入渲染区 */
    const anchor2 = Number(env.sandbox.zuPerfS.older.anchorId);
    const v2 = vlist(env, { sid: 'sess-b' });
    v2.seed(anchor2 - 300, 400);
    v2.tl.scrollTop = 300 * 40 - 200;
    env.tick();
    assert.equal(olderEvts(env).length, 1, '换元素：重建基线');
    v2.tl.scrollTop = 300;
    env.tick();
    assert.equal(olderEvts(env).length, 1);
    const px2 = v2.prepend(3);
    v2.tl.scrollTop += px2;
    env.tick();
    assert.equal(olderEvts(env).length, 2, '新元素上的补页照记');
  }
  const env = makeEnv();
  const v = vlist(env, { sid: 'sess-a' });
  v.seed(0, 200, (i) => 'row-' + (1000 - i));
  v.tl.scrollTop = 300;
  boot(env);
  env.tick();
  v.prepend(5);
  v.tl.scrollTop += 200;
  env.tick();
  assert.equal(olderEvts(env).length, 0, '行 id 不是数字串：判不了，不记');
});

test('zuPerfRowIdNum：只认十进制数字串；前导零与超长数字按数值比较（坍缩只会漏记，不会反向误判）', () => {
  const env = makeEnv();
  boot(env);
  const f = env.sandbox.zuPerfRowIdNum;
  assert.equal(f('2065'), 2065);
  assert.equal(f('005'), 5);
  assert.equal(f('9007199254740992'), 9007199254740992);
  assert.equal(f('9007199254740993'), 9007199254740992, '超过 2^53 精度坍缩为相邻值');
  for (const bad of ['', ' ', 'row-1', '12a', '1.5', '-3', null, undefined, '1e3']) assert.equal(f(bad), null, JSON.stringify(bad) + ' → null');
});

test('包装上报 zuPerfOlderWrapped（P06）：记 {ms, ok, rowsBefore, rowsAfter, trigger}、发 measured 的 wrapped 事件、明细有界、观测键关闭或非法输入时忽略', () => {
  const env = makeEnv();
  boot(env);
  env.sandbox.zuPerfOlderWrapped({ t: 1000.4, mt: 500.6, ms: 12.4, ok: true, rowsBefore: 100, rowsAfter: 220, trigger: 'scroll' });
  let evs = olderEvts(env);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].q, 'measured');
  assert.equal(evs[0].v.ms, 12);
  assert.equal(evs[0].v.ok, true);
  assert.equal(evs[0].v.rowsBefore, 100);
  assert.equal(evs[0].v.rowsAfter, 220);
  assert.equal(evs[0].v.prepend, undefined, '包装事件不带差分字段');
  assert.equal(evs[0].ctx.mode, 'wrapped');
  assert.equal(evs[0].ctx.trigger, 'scroll');
  let s = env.snap();
  assert.equal(s.older.wrapped, 1, '快照带包装上报计数');
  const item = s.older.events.at(-1);
  assert.equal(item.ms, 12);
  assert.equal(item.ok, true);
  assert.equal(item.rowsBefore, 100);
  assert.equal(item.rowsAfter, 220);
  assert.equal(item.trigger, 'scroll');
  assert.equal(item.t, 1000);
  assert.equal(item.mt, 501);
  assert.equal(item.prepend, undefined, '包装明细项不带差分标记');
  for (let i = 0; i < 15; i++) env.sandbox.zuPerfOlderWrapped({ ms: 1.4, ok: 'yes', trigger: 'bogus', rowsBefore: 'x' });
  s = env.snap();
  assert.equal(s.older.wrapped, 16);
  assert.equal(s.older.events.length, 10, '明细最近 10 条');
  assert.equal(s.older.events.at(-1).trigger, 'unknown', '非法触发归 unknown');
  assert.equal(s.older.events.at(-1).rowsBefore, null, '非数行数记 null，不显 0');
  assert.equal(s.older.events.at(-1).rowsAfter, null);
  assert.equal(s.older.events.at(-1).ok, false, 'ok 只认真 true');
  assert.equal(s.older.events.at(-1).ms, 1);
  assert.equal(s.older.events.at(-1).t > 1e12, true, '缺 t 取当前时间');
  env.sandbox.zuPerfOlderWrapped(null);
  env.sandbox.zuPerfOlderWrapped('x');
  env.sandbox.zuPerfOlderWrapped(7);
  assert.equal(env.snap().older.wrapped, 16, '非法输入忽略');
  const off = makeEnv();
  boot(off, { observations: { older: false } });
  off.sandbox.zuPerfOlderWrapped({ ms: 5, ok: true });
  assert.equal(off.snap().older.wrapped, 0, '观测键 older 关闭时不上报');
  assert.equal(olderEvts(off).length, 0);
  assert.equal(off.sandbox.zuPerfOlderWanted(), false, '包装器据此跳过上报准备');
  assert.equal(env.sandbox.zuPerfOlderWanted(), true);
});

test('切换后 30 秒补页次数按单调时钟判窗：差分与包装都只计窗内的；失败不计；A→B→A 往返合并后计数不落空', () => {
  const mkSwitched = () => {
    const env = makeEnv();
    const v = vlist(env, { sid: 'sess-1' });
    v.seed(1000, 200);
    v.tl.scrollTop = 300;
    const root = paneRoot(env, 'sess-1', '1');
    env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
    boot(env);
    env.tick();
    root.attrs['data-projection-seq'] = '2';
    root.attrs['data-session-id'] = 'sess-2';
    v.tl.paneSid = 'sess-2';
    env.advance(200);
    env.pump(0);
    fireSeq(env, root);
    return { env, v, active: env.sandbox.zuPerfS.switchActive };   /* 快照里的切换明细带版本键，直接读内部记录 */
  };
  const diffEvts = (env) => olderEvts(env).filter((e) => e.v && e.v.prepend);   /* 只数差分事件（包装上报另发 measured 事件） */
  let { env, v, active } = mkSwitched();
  assert.ok(active && active.to === 'sess-2');
  env.tick();
  assert.equal(active.loN30s, 0, '切会话那一拍不计');
  const px = v.prepend(4);
  v.tl.scrollTop += px;
  env.tick();
  assert.equal(diffEvts(env).length, 1, '切换后的真实补页照记');
  assert.equal(active.loN30s, 1, '只计真实补页');
  env.sandbox.zuPerfOlderWrapped({ ms: 5, ok: false });
  assert.equal(active.loN30s, 1, '失败的补页不计');
  env.sandbox.zuPerfOlderWrapped({ ms: 5, ok: true });
  assert.equal(active.loN30s, 2, '返回即计一次');
  env.advance(31000);   /* 出 30 秒尾随窗（单调时钟） */
  env.tick();
  const px2 = v.prepend(3);
  v.tl.scrollTop += px2;
  env.tick();
  assert.equal(diffEvts(env).length, 2, '出窗后的补页照记事件');
  assert.equal(active.loN30s, 2, '出窗后不再计入这次切换（差分）');
  env.sandbox.zuPerfOlderWrapped({ ms: 5, ok: true });
  assert.equal(active.loN30s, 2, '出窗后不再计入这次切换（包装）');
  /* A→B→A 往返合并：被合并掉的记录退出环，活动记录跟着退回（没有更早的记录就是 null），后续计数不写孤儿 */
  ({ env, v, active } = mkSwitched());
  env.sandbox.zuPerfOlderWrapped({ ms: 5, ok: true });
  assert.equal(active.loN30s, 1);
  assert.equal(env.sandbox.zuPerfS.switchActive, active, '只有一次切换时活动记录不变');
  const S = env.sandbox.zuPerfS;
  const root2 = env.doc.qa['div[data-session-pane-root][data-session-id]'][0];
  v.tl.paneSid = 'sess-1';
  root2.attrs['data-projection-seq'] = '3';
  root2.attrs['data-session-id'] = 'sess-1';   // 在去重窗（150ms）内切回原会话：与上一条合并
  env.advance(100);
  env.pump(0);
  fireSeq(env, root2);
  assert.equal(S.switchRecs.length, 0, '往返被合并，环里不留记录');
  assert.equal(S.switchActive, null, '活动记录跟着退回：不指向已出环的孤儿');
  env.sandbox.zuPerfOlderWrapped({ ms: 5, ok: true });
  assert.equal(active.loN30s, 1, '合并后的计数不写进出环的记录');
});

test('稳定组排除窗（P08）：回前台 3s 翻转 refocusRecent；真实切换 30s 翻转 switchRecent；hidden 样本 null', () => {
  const env = makeEnv();
  const root = paneRoot(env, 'sess-1', '1');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [root];
  boot(env);
  /* 无切换：sinceSwitchMs null、switchRecent 0（无样本不视为「已出窗」，也不冒充排除） */
  let s = env.snap();
  assert.equal(s.browser.sinceSwitchMs, null);
  assert.equal(s.browser.switchRecent, 0);
  /* 真实切换：switchRecent 立即置 1（30s 同窗排除起点） */
  root.attrs['data-projection-seq'] = '2';
  root.attrs['data-session-id'] = 'sess-2';
  env.advance(200);
  env.pump(0);
  fireSeq(env, root);
  s = env.snap();
  assert.equal(s.browser.sinceSwitchMs, 0);
  assert.equal(s.browser.switchRecent, 1, '切换即进 30s 排除窗');
  env.pump(29000);
  s = env.snap();
  assert.equal(s.browser.sinceSwitchMs, 29000);
  assert.equal(s.browser.switchRecent, 1, '29s 仍在 30s 窗内');
  env.pump(2000);
  s = env.snap();
  assert.equal(s.browser.sinceSwitchMs, 31000);
  assert.equal(s.browser.switchRecent, 0, '31s 出窗（同窗切换不再排除）');
  /* 回前台：2.9s / 3.0s（<=3000 含边界）在排除窗、3.1s 翻出 */
  env.doc.hidden = true;
  env.dispatchDoc('visibilitychange', {});
  env.pump(5000);
  env.doc.hidden = false;
  env.dispatchDoc('visibilitychange', {});
  env.pump(2900);
  s = env.snap();
  assert.equal(s.browser.sinceVisibleMs, 2900);
  assert.equal(s.browser.refocusRecent, 1, '2.9s 仍在 3s 排除窗');
  env.pump(100);
  assert.equal(env.snap().browser.sinceVisibleMs, 3000);
  assert.equal(env.snap().browser.refocusRecent, 1, '边界 3.0s 仍排除（<=3000）');
  env.pump(100);
  s = env.snap();
  assert.equal(s.browser.sinceVisibleMs, 3100);
  assert.equal(s.browser.refocusRecent, 0, '3.1s 出窗（稳定组恢复计入）');
  /* hidden 期：sinceVisibleMs null → refocusRecent 0（未知样本丢弃，不视为 false 也不视为排除） */
  env.doc.hidden = true;
  env.dispatchDoc('visibilitychange', {});
  s = env.snap();
  assert.equal(s.browser.sinceVisibleMs, null);
  assert.equal(s.browser.refocusRecent, 0, 'hidden 样本 null 不冒充排除判定');
  assert.equal(typeof s.browser.sinceSwitchMs, 'number', '切换时间戳不受 hidden 影响');
});

test('LoAF 不归 guest（P08）：选中 guest 在场不读 src/标题/partition，laf 明细与事件无 guest 归因字段', () => {
  const env = makeEnv();
  boot(env);
  env.btnTerm.attrs['data-state'] = 'open';   // 面板开：关闭态的短路由专用用例覆盖
  env.btnPane.attrs['data-state'] = 'open';
  /* guest 结构在场（选中 tab 内 webview）；结构存在性之外的读取全部计违例 */
  const reads = [];
  const guest = makeEl({ clientRects: [{}] });
  ['src', 'partition', 'title'].forEach((k) => {
    Object.defineProperty(guest.attrs, k, {
      get() { reads.push(k); return 'webview-content-must-not-be-read'; },
      configurable: true,
    });
  });
  env.doc.q1['[data-browser-use-tab-id]'] = makeEl({});
  env.doc.q1['[data-browser-use-tab-id]:not([aria-hidden="true"]) webview'] = guest;
  env.tick();
  assert.equal(env.snap().browser.webview, 1, '选中 guest 结构存在 → 1');
  /* 喂宿主 renderer 的 LoAF：明细只留 basename，事件 ctx 只有归因信号与 lag */
  env.laf({
    entryType: 'long-animation-frame', startTime: env.nowFn() - 150, duration: 150,
    scripts: [{ name: 'https://cdn.example.com/renderer/app.bundle.js?v=9', duration: 120, invoker: 'app.bundle.js:12:34', forcedStyleAndLayoutDuration: 10 }],
  });
  const ev = env.events.filter((e) => e.k === 'laf').pop();
  assert.ok(ev, 'LoAF 已入时间线');
  assert.deepEqual(Object.keys(ev.ctx).sort(), ['lag', 'src'], 'laf 事件 ctx 无 guest/webview/URL 字段');
  const s = env.snap();
  assert.equal(s.laf.detail.length, 1);
  const item = s.laf.detail[0];
  assert.deepEqual(
    Object.keys(item).sort(),
    ['fn', 'lag', 'ms', 'preMs', 'renderMs', 'scripts', 'sinceCommit', 'sinceFlush', 'sinceNotify', 'sinceScroll', 'src', 'styleMs', 't', 'type'],
    '明细 schema 固定：无 guest/webview 归因字段；v0.4.6 补 fn/type/preMs/renderMs'
  );
  assert.equal(item.scripts.length, 1, '脚本只留 basename+时长+invoker，URL 不入明细');
  assert.equal(item.scripts[0].n, 'app.bundle.js');
  assert.equal(item.scripts[0].ms, 120);
  assert.equal(item.scripts[0].inv, 'app.bundle.js:12:34');
  assert.equal(item.styleMs, 10);
  /* guest 在场不改变 laf 归因域：再喂一条长帧，ctx 字段仍同 schema */
  env.laf({ entryType: 'long-animation-frame', startTime: env.nowFn() - 120, duration: 120, scripts: [] });
  const ev2 = env.events.filter((e) => e.k === 'laf').pop();
  assert.deepEqual(Object.keys(ev2.ctx).sort(), ['lag', 'src']);
  assert.deepEqual(reads.sort(), [], '全程未读 guest 的 src/partition/title');
});

/* ---------- P 组测试缺口补强（case-matrix-P「测试缺口」7/10 条） ---------- */

test('帧间隔四档参数化（P01）：16/8.3/6.9/4.2ms 的 P50 与 30s 窗裁剪一致、逐帧序列不混档', () => {
  for (const tier of [16, 8.3, 6.9, 4.2]) {   // 60/120/144/240Hz
    const env = makeEnv();
    boot(env);
    const K = 90;
    for (let i = 0; i < K; i++) env.pump(tier);
    let s = env.snap();
    assert.equal(s.frame.n, K, tier + 'ms：全部样本入窗');
    assert.ok(Math.abs(s.frame.p50 - tier) < 0.01, tier + 'ms：P50 等于档位');
    assert.ok(Math.abs(s.frame.max - tier) < 0.01, tier + 'ms：max 等于档位（无混入长帧）');
    assert.ok(Math.abs(s.frame.mean - tier) < 0.05, tier + 'ms：mean 等于档位');
    const arr = env.sandbox.zuPerfFrameSeries();
    assert.ok(arr && arr.length >= 2, tier + 'ms：序列在');
    assert.ok(arr.every((x) => Math.abs(x.ms - tier) < 0.01), tier + 'ms：逐帧序列不混档');
    /* 30s 真实时间窗裁剪在各档一致 */
    env.advance(31000);
    s = env.snap();
    assert.equal(s.frame.n, 0, tier + 'ms：>30s 样本全部出窗');
    assert.equal(s.frame.p50, null, tier + 'ms：无帧不伪造 0');
    env.sandbox.zuPerfStop();
  }
});

test('跨 pane / 多窗不串计数（P02/P05）：双 pane 交叉 fireSeq 按会话隔离提交与桶，双窗事件 w 隔离', () => {
  const env = makeEnv();
  const rootA = paneRoot(env, 'sess-aaaa-1111', '1', 'pane-a');
  const rootB = paneRoot(env, 'sess-bbbb-2222', '1', 'pane-b');
  env.doc.qa['div[data-session-pane-root][data-session-id]'] = [rootA, rootB];
  env.doc.qa['[data-session-id][data-projection-seq]'] = [rootA, rootB];
  boot(env);
  env.tick();                       /* 发现路径：两桶建立（发现不算活跃） */
  let s = env.snap();
  assert.equal(s.sessions.length, 2);
  /* 交叉触发：A/B 交替变更，各 pane 自身前后两拍间隔不对称（A 1100ms、B 300ms） */
  rootA.attrs['data-projection-seq'] = '2'; env.advance(300); fireSeq(env, rootA);
  rootB.attrs['data-projection-seq'] = '2'; env.advance(100); fireSeq(env, rootB);
  rootA.attrs['data-projection-seq'] = '3'; env.advance(1000); fireSeq(env, rootA);
  rootB.attrs['data-projection-seq'] = '3'; env.advance(200); fireSeq(env, rootB);
  s = env.snap();
  assert.equal(s.commit.n, 2, '跨 pane 交叉触发不互相配对：各 pane 首变只 prime，共 2 个间隔');
  const ivs = JSON.parse(JSON.stringify(env.sandbox.zuPerfS.commitRing.a.map((e) => e.ms).sort((a, b) => a - b)));
  assert.deepEqual(ivs, [1100, 1200], '间隔只来自各 pane 自身前后两拍（A 1100 / B 1200），交叉拍间值 100/1000/200 不入环');
  const bySid = {};
  s.sessions.forEach((x) => { bySid[x.sid] = x; });
  assert.equal(bySid['sess-aaa'].frames, 2, 'A 桶只记 A pane 的提交');
  assert.equal(bySid['sess-bbb'].frames, 2, 'B 桶只记 B pane 的提交');
  /* 多窗：第二个 env = 独立 renderer 实例；两窗各自切会话，事件按 winId 隔离 */
  const env2 = makeEnv();
  const rootC = paneRoot(env2, 'sess-cccc-3333', '1', 'pane-c');
  env2.doc.qa['div[data-session-pane-root][data-session-id]'] = [rootC];
  boot(env2);
  rootA.attrs['data-session-id'] = 'sess-a2'; rootA.attrs['data-projection-seq'] = '9';
  env.advance(200); env.pump(0); fireSeq(env, rootA);
  rootB.attrs['data-session-id'] = 'sess-b2'; rootB.attrs['data-projection-seq'] = '9';
  env.advance(200); env.pump(0); fireSeq(env, rootB);
  rootC.attrs['data-session-id'] = 'sess-c2'; rootC.attrs['data-projection-seq'] = '9';
  env2.advance(200); env2.pump(0); fireSeq(env2, rootC);
  const sw1 = env.events.filter((e) => e.k === 'switch');
  const sw2 = env2.events.filter((e) => e.k === 'switch');
  assert.equal(sw1.length, 2, '窗 1 只记自己的两次切换');
  assert.equal(sw2.length, 1, '窗 2 只记自己的一次切换');
  assert.notEqual(sw1[0].w, sw2[0].w, '两窗事件 winId 不同（多窗不串）');
  assert.ok(sw1.every((e) => e.w === sw1[0].w), '窗 1 的事件 w 一致');
  assert.notEqual(sw1[0].p, sw1[1].p, '同窗双 pane 的 pane 标识 p 不同（跨 pane 归因分离）');
  assert.notEqual(sw1[0].s, sw1[1].s, '同窗双 pane 的会话标识 s 不同');
  s = env.snap();
  assert.equal(s.switch.items.length, 2);
  assert.equal(s.switch.items[0].from, 'sess-aaa', '窗 1 切换记录一');
  assert.equal(s.switch.items[1].from, 'sess-bbb', '窗 1 切换记录二');
  const s2 = env2.snap();
  assert.equal(s2.switch.items.length, 1, '窗 2 切换记录独立');
  assert.equal(s2.switch.items[0].from, 'sess-ccc');
  assert.equal(s2.switch.items[0].to, 'sess-c2');
  assert.ok(s2.switch.items.every((x) => x.to !== 'sess-a2' && x.to !== 'sess-b2'), '窗 2 不串窗 1 的切换');
});

/* ---------- 2026-11-30 审查：单拍抛错不杀链（AGENTS.md §4：自调度链异常后续拍） ----------
 * 注错方式：把沙箱里的 perfMs 换成抛错函数——帧回调与采集体第一行就取时钟，必在中途抛；
 * zuPerfSnapshot 自己也读时钟，所以断言快照前先把时钟换回来。 */
test('帧回调抛错后链不断：记错后照常续帧，恢复后帧样本照常入环', () => {
  const env = makeEnv();
  boot(env);
  const before = env.snap().frame.n;
  const good = env.sandbox.perfMs;
  env.sandbox.perfMs = () => { throw new Error('clock boom'); };
  for (let i = 0; i < 3; i++) {
    env.pump(16);
    assert.equal(env.rafPending(), 1, '抛错的那一帧执行完仍排了下一帧（否则整条采样链静默死亡，快照还报 started:true）');
  }
  env.sandbox.perfMs = good;
  assert.equal(env.sandbox.FATAL.perf.err, 3, '每帧记一次错');
  assert.equal(env.snap().frame.n, before, '抛错的帧不入环');
  for (let i = 0; i < 6; i++) env.pump(16);
  assert.ok(env.snap().frame.n > before, '恢复后帧间隔重新入环');
  assert.equal(env.rafPending(), 1);
  assert.equal(env.snap().started, true, '未到熔断上限不停');
});

test('采集拍抛错后链不断：记错并照常排下一拍，恢复后照常出样本', () => {
  const env = makeEnv();
  boot(env);
  const published0 = env.published.length;
  const good = env.sandbox.perfMs;
  env.sandbox.perfMs = () => { throw new Error('clock boom'); };
  env.tick();
  env.sandbox.perfMs = good;
  assert.equal(env.sandbox.FATAL.perf.err, 1, '单拍抛错记一次错');
  assert.equal(env.sandbox.zuPerfSnapshot().started, true, '单拍抛错不停用');
  assert.equal(env.timers.filter((x) => x.at - env.nowFn() === 5000).length, 1, '抛错的一拍照常排下一拍（不留空档也不叠拍）');
  assert.equal(env.published.length, published0, '抛错的那拍没有发布样本');
  env.tick();
  assert.ok(env.published.length > published0, '恢复后照常发布');
  assert.equal(env.sandbox.FATAL.perf.err, 1, '恢复后不再记错');
});

/* ---------- 规则 21：整源夹具的对应用例在 overlay-visibility-throttle.test.cjs ---------- */
test('规则 21：文档隐藏时帧链不自调度、采集体不跑只续链；切回可见重启一帧；事件丢失由采集拍兜底', () => {
  const env = makeEnv();
  boot(env);
  assert.equal(env.rafPending(), 1);
  env.doc.hidden = true;
  env.dispatchDoc('visibilitychange', {});
  env.pump(16);
  assert.equal(env.rafPending(), 0, '隐藏帧早退且不再排帧');
  env.pump(16); env.pump(16);
  assert.equal(env.rafPending(), 0);
  const pub0 = env.published.length;
  env.tick();
  assert.equal(env.published.length, pub0, '隐藏期采集拍不发布（采集体不跑）');
  assert.equal(env.timers.filter((x) => x.at - env.nowFn() === 5000).length, 1, '采集拍只续链：定时器拓扑不变');
  env.doc.hidden = false;
  env.dispatchDoc('visibilitychange', {});
  assert.equal(env.rafPending(), 1, '切回可见重启恰一帧');
  env.pump(16);
  assert.equal(env.rafPending(), 1);
  env.doc.hidden = true; env.pump(16);   // 不派事件
  env.doc.hidden = false;
  assert.equal(env.rafPending(), 0, 'visibilitychange 丢失：链不会自己醒来');
  env.tick();
  assert.equal(env.rafPending(), 1, '采集拍兜底：文档可见且未挂帧 → 补排一帧');
  assert.equal(env.snap().frame.paused, 0, '兜底接管可见转变：帧已在采样，快照不再停在「已暂停」');
  env.tick();
  assert.equal(env.rafPending(), 1, '已挂帧不叠第二条链');
  assert.ok(env.published.length > pub0, '可见后采集体恢复发布');
});

/* ---------- 空载退避与消费面门（perf-observe.md（git 历史） §B，2026-11-30 空载治理）---------- */
test('空载退避：无消费者且 5s 无交互时 rAF 停排；交互立即恢复、恢复首帧不记伪长帧', () => {
  const env = makeEnv({ metrics: { cpu: true, memory: true, storage: true, network: true } });
  boot(env);
  assert.equal(env.rafPending(), 0, '默认消费面（performance 关）空载不排帧');
  env.advance(30000);
  assert.equal(env.rafPending(), 0, '静置 30s 链不自续');
  const idle = env.published.filter((p) => p.key === 'performance:electron');
  assert.ok(idle.length > 0, '采集拍照常发布');
  assert.equal(idle[idle.length - 1].sample.state, 'loading', '退避期帧样本如实 loading，不伪造');
  env.dispatchDoc('scroll', { target: env.tl });
  assert.equal(env.rafPending(), 1, '交互立即恢复帧链');
  env.pump(16); env.pump(16);
  assert.ok(env.snap().frame.n >= 1, '恢复后帧照常入环');
  env.advance(6000); env.pump(16);
  assert.equal(env.rafPending(), 0, '交互过期（>5s）后停排');
  env.dispatchDoc('scroll', { target: env.tl });
  env.pump(2000);   /* 若退避时未清 rafLast，这里会记出 2000ms 伪长帧 */
  const f = env.snap().frame;
  assert.ok(f.max == null || f.max <= 200, '恢复首帧只重建基线，退避时长不冒充长帧');
  assert.equal(env.rafPending(), 1);
});

test('消费面门：performance 指标开启或 Tooltip 打开时常驻帧链；关闭后下一拍停', () => {
  const env = makeEnv({ metrics: { cpu: true, memory: true, storage: true, network: true, performance: true } });
  boot(env);
  assert.equal(env.rafPending(), 1, '指标开启 = 有消费者，空载也不退避');
  env.advance(20000); env.pump(16);
  assert.equal(env.rafPending(), 1, '消费面在场持续自续');

  const env2 = makeEnv({ metrics: { cpu: true } });
  env2.sandbox.zuRcTipIsOpen = () => true;
  boot(env2);
  assert.equal(env2.rafPending(), 1, 'Tooltip 打开（详情消费）常驻帧链');
  env2.sandbox.zuRcTipIsOpen = () => false;
  env2.advance(env2.sandbox.zuRcCfg().collectSec * 1000); env2.pump(16);
  assert.equal(env2.rafPending(), 0, 'Tooltip 关闭后由采集拍刷新消费面并停排');
});

test('消费面门：store 通知（Tooltip 打开 → 主进程补帧）立即恢复帧链；stop 解绑', () => {
  const env = makeEnv({ metrics: { cpu: true, memory: true, storage: true, network: true } });
  const subs = [];
  env.sandbox.zuRcStoreSubscribe = (fn) => subs.push(fn);
  env.sandbox.zuRcStoreUnsubscribe = (fn) => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); };
  boot(env);
  assert.equal(env.rafPending(), 0);
  assert.equal(subs.length, 1, 'start 时订阅 store 通知');
  env.sandbox.zuRcTipIsOpen = () => true;   // Tooltip 打开（消费面在场）
  env.advance(300);                          // 越过消费面探测的 250ms 结果缓存
  subs[0]();                                 // 模拟帧到达通知
  assert.equal(env.rafPending(), 1, 'store 通知立即重查消费面并恢复');
  env.sandbox.zuRcTipIsOpen = () => false;
  env.sandbox.zuPerfStop();
  assert.equal(subs.length, 0, 'stop 解绑 store 订阅');
});

/* ---------- A4 空载治理（2026-12-04）：补丁不再是帧链消费方；侧栏采样 RO 驱动 ---------- */
test('A4 消费面收窄：补丁全开不构成帧链消费方——静止期链停排，交互仍立即恢复', () => {
  const env = makeEnv({
    metrics: { cpu: true, memory: true, storage: true, network: true },
    patches: { throttle: true, adaptive: true, switchGuard: true },
  });
  boot(env);
  assert.equal(env.rafPending(), 0, '补丁开 + 指标关 + Tooltip/面板关：空载不排帧');
  env.advance(30000);
  assert.equal(env.rafPending(), 0, '静置 30s 链不自续（此前补丁用户白跑 60Hz，profile 0.57–0.69%）');
  const idle = env.published.filter((p) => p.key === 'performance:electron');
  assert.ok(idle.length > 0 && idle[idle.length - 1].sample.state === 'loading', '退避期帧样本如实 loading');
  env.dispatchDoc('scroll', { target: env.tl });
  assert.equal(env.rafPending(), 1, '交互立即恢复帧链（补丁的 LoAF/longtask 事件链经 PerformanceObserver，不受影响）');
  env.sandbox.zuPerfStop();
});

test('A4 侧栏采样：ResizeObserver 驱动宽度样本与开合计数，采集拍不再逐拍 rect 轮询；元素更换重挂；stop 撤 RO', () => {
  const env = makeEnv();
  env.sandbox.ResizeObserver = RoStub;
  let rects = 0;
  const origRect = env.sidebar.getBoundingClientRect;
  env.sidebar.getBoundingClientRect = function () { rects++; return origRect.apply(this, arguments); };
  env.sandbox.zuPerfStart();
  env.arm();
  assert.equal(RoStub.all.length, 1, 'RO 归属观测器（单实例）');
  const ro = RoStub.all[0];
  assert.ok(ro.targets.indexOf(env.sidebar) >= 0, 'RO 盯当前侧栏元素');
  env.tick(); env.tick();
  assert.equal(rects, 0, '采集拍不读 rect（RO 驱动）');
  assert.equal(env.snap().pane.panelPx, null, '未收到 RO 回调前无宽度样本');
  ro.fire(320);
  let s = env.snap();
  assert.equal(s.pane.panelPx, 320, '宽度样本经 RO 更新');
  assert.equal(s.pane.detected, 1);
  env.advance(200);   // 越过 150ms 开合去重
  ro.fire(200);
  s = env.snap();
  assert.equal(s.pane.switches, 1, '开合计数走 RO 宽度差分');
  assert.equal(s.pane.open, 0, '收窄 = 关');
  const nb = makeEl({ rect: { width: 300, height: 800 } });
  env.sidebar.isConnected = false;   // 宿主重渲染：旧元素出树
  env.doc.q1['aside[data-testid="sidebar"]'] = nb;
  env.tick();
  assert.equal(ro.disconnected, false, 'RO 复用同一实例');
  assert.ok(ro.targets.indexOf(nb) >= 0 && ro.targets.indexOf(env.sidebar) < 0, '侧栏元素被换后 RO 重挂新元素');
  env.sandbox.zuPerfStop();
  assert.equal(ro.disconnected, true, 'stop disconnect RO');
  assert.equal(env.rafPending(), 0);
});

test('A4 RO 缺席回退：250ms 轮询照常采样宽度（旧路径保留给无 RO 宿主 / 切片沙箱）', () => {
  const env = makeEnv();   // 不挂 ResizeObserver
  boot(env);
  env.sidebar.rect = { width: 340, height: 800 };
  env.pump(300);
  env.tick();
  assert.equal(env.snap().pane.panelPx, 340, '回退轮询仍更新样本');
});

test('帧环：Float64Array 双数组定长环形，30s 窗统计与降采样序列语义不变', () => {
  const env = makeEnv({ metrics: { performance: true } });
  boot(env);
  const s = env.sandbox;
  for (let i = 0; i < 30; i++) env.pump(16);
  const st = s.zuPerfSnapshot().frame;
  assert.equal(st.n, 30, 'boot 基线帧之后 30 帧全部入环（首帧记基线不计）');
  assert.equal(st.p50, 16);
  let arr = s.zuPerfFrameSeries();
  assert.ok(arr.length >= 1 && arr.every((x) => typeof x.t === 'number' && typeof x.ms === 'number'));
  assert.equal(arr[arr.length - 1].ms, 16, '恒含最新样本');
  /* 越过容量（7200）后的读序：环形从最旧存活样本起、恒以最新收尾（读序起点错会在此变红） */
  for (let i = 0; i < 7301; i++) env.pump(4);
  arr = s.zuPerfFrameSeries();
  assert.ok(arr.length >= 2);
  for (let i = 1; i < arr.length; i++) assert.ok(arr[i].t >= arr[i - 1].t, '序列旧→新不回序');
  assert.equal(arr[arr.length - 1].ms, 4, '越容后最新样本仍在队尾');
});

/* ---------- 空闲跳拍与 guest 短路（perf-observe.md（git 历史） §B，2026-11-30 空载治理）---------- */
test('补页观测空闲跳拍：滚动/提交信号静默超一个周期后不扫行；基线跨拍保留、恢复活动照常判差', () => {
  const env = makeEnv();
  const v = vlist(env);
  v.seed(1000, 200);
  v.tl.scrollTop = 300;
  /* closest 按选择器区分：自身 UI 判定要 null，pane 归属要返回会话根（否则滚动被当插件自身 UI 滚动排除） */
  v.tl.closest = (sel) => (sel === '[data-session-pane-root]' ? { getAttribute: () => 's-abc' } : null);
  boot(env);
  env.tick();   // 首拍建基线
  v.scroll(10);
  env.dispatchDoc('scroll', { target: v.tl });   // 活动信号：lastScrollAt
  const t0 = env.nowFn();
  env.sandbox.zuPerfCommitHit('s-abc', '7', t0);  // 首变只 primed
  env.sandbox.zuPerfCommitHit('s-abc', '8', t0);  // 第二次起记 lastCommitAt
  env.tick();   // 活动拍：距信号 0 周期，照常扫描并重建基线
  let scans = 0;
  const origQsa = v.tl.querySelectorAll;
  v.tl.querySelectorAll = function () { scans++; return origQsa.apply(this, arguments); };
  env.tick(); env.tick(); env.tick();   // 静置三拍（距滚动/提交 > 1 个采集周期）
  assert.equal(scans, 0, '空闲拍不做时间线行扫描（每拍一次全行查询 + 逐行几何读取省掉）');
  const px = v.prepend(5);
  v.tl.scrollTop += px;
  env.dispatchDoc('scroll', { target: v.tl });
  env.tick();
  assert.equal(olderEvts(env).length, 1, '空闲期基线保留，恢复活动后照常判出补页');
  assert.equal(olderEvts(env)[0].v.px, px);
});

test('浏览器 guest：面板确认关闭时短路——按标记存在性回 0/null，不做逐 webview 布局读取', () => {
  const env = makeEnv();
  boot(env);   // 夹具 toggle 恒 closed → panelOpen 0
  assert.equal(env.snap().pane.panelOpen, 0);
  let rects = 0;
  const wv = makeEl({ clientRects: [{}] });
  const origRects = wv.getClientRects;
  wv.getClientRects = function () { rects++; return origRects.apply(this, arguments); };
  env.doc.q1['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = wv;
  env.doc.qa['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [wv];
  env.tick();
  assert.equal(env.snap().browser.webview, 0, '面板关 + 无标记 + webview 在 DOM → 0');
  assert.equal(rects, 0, '不做 getClientRects 布局读取');
  env.doc.q1['[data-browser-use-tab-id]'] = makeEl({});
  env.tick();
  assert.equal(env.snap().browser.webview, 0, '面板关 + 标记在场 → 0（关闭下不可能有可见 guest）');
  assert.equal(rects, 0);
  env.doc.q1['[data-browser-use-tab-id]'] = null;
  env.doc.q1['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = null;
  env.doc.qa['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [];
  env.tick();
  assert.equal(env.snap().browser.webview, null, '面板关 + 无任何 webview → null（三态语义不变）');
  /* 面板开：恢复既有布局判定路径 */
  env.btnTerm.attrs['data-state'] = 'open';
  env.doc.qa['webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'] = [wv];
  env.tick();
  assert.equal(env.snap().browser.webview, 1, '面板开时照常按可见性判 1');
  assert.ok(rects >= 1, '面板开时恢复布局读取');
});

/* ---------- v0.4.6：画面跳动 / 左栏 / 自身回调 / 宿主版本 / 风暴期 ---------- */
test('画面跳动归因（v0.4.6）：相邻 scroll 位移 ≥120px 且前 200ms 无输入才记；跟随输出/补页/底部/其它分类', () => {
  const env = makeEnv();
  boot(env);
  const tl = env.tl;
  tl.scrollTop = 100;
  env.dispatchDoc('scroll', { target: tl });
  assert.equal(env.snap().jump.n, 0, '首拍只建基线');
  tl.scrollTop = 300;   /* +200 */
  env.dispatchDoc('scroll', { target: tl });
  let s = env.snap();
  assert.equal(s.jump.n, 1, '≥120px 记一次');
  assert.equal(s.jump.other, 1, '无 follow / 补页 / 底部 → other');
  assert.equal(s.jump.max, 200);

  /* 200ms 输入抑制窗：wheel 后 100ms 内的滚动仍算输入（抑制），超过 200ms 才放行 */
  env.dispatchDoc('wheel', {});
  env.advance(100);
  tl.scrollTop = 500;   /* +200 */
  env.dispatchDoc('scroll', { target: tl });
  assert.equal(env.snap().jump.n, 1, '输入窗内（100ms）抑制');
  env.advance(150);     /* 距 wheel 250ms > 200ms */
  tl.scrollTop = 700;   /* +200 */
  env.dispatchDoc('scroll', { target: tl });
  assert.equal(env.snap().jump.n, 2, '超过 200ms 后放行');

  /* 紧跟补页：成功补页后 500ms 内的滚动归 loadOlder */
  env.advance(300);
  env.sandbox.zuPerfOlderWrapped({ ok: true, t: env.nowFn() });
  tl.scrollTop = 900;   /* +200 */
  env.dispatchDoc('scroll', { target: tl });
  s = env.snap();
  assert.equal(s.jump.n, 3);
  assert.equal(s.jump.loadOlder, 1, '补页后 500ms 内 → loadOlder');

  /* 回到底部：向下且距底部 <8px */
  env.advance(600);   /* 超过 500ms 补页窗 */
  tl.scrollHeight = 2000;
  tl.clientHeight = 800;
  tl.scrollTop = 1100;   /* +200，距底 2000-1100-800=100 */
  env.dispatchDoc('scroll', { target: tl });
  s = env.snap();
  assert.equal(s.jump.n, 4);
  assert.equal(s.jump.bottom, 0, '距底 100px 不算底部');
  env.advance(300);
  tl.scrollTop = 1300;   /* +200，距底 2000-1300-800=-100 → 贴底 */
  env.dispatchDoc('scroll', { target: tl });
  s = env.snap();
  assert.equal(s.jump.n, 5);
  assert.equal(s.jump.bottom, 1, '贴底 <8px → bottom');

  /* 跟随输出优先于其它 */
  env.advance(300);
  tl.setAttribute('data-following', 'true');
  tl.scrollTop = 1500;
  env.dispatchDoc('scroll', { target: tl });
  s = env.snap();
  assert.equal(s.jump.n, 6);
  assert.equal(s.jump.follow, 1, 'data-following="true" → follow');

  /* 位移 <120px 不记 */
  env.advance(300);
  tl.scrollTop = 1550;
  env.dispatchDoc('scroll', { target: tl });
  assert.equal(env.snap().jump.n, 6, '小位移不记');
  /* 事件时间线带 jump 类别 */
  assert.ok(env.events.some((e) => e.k === 'jump'), 'jump 事件入时间线');
});

test('画面跳动归因独立于滚动诊断（v0.4.6）：scroll/older/anchor 全关、只开 jump 时仍收时间线滚动', () => {
  /* 规格 §B：两者任一开着都要收时间线滚动事件——门控漏 jump 会让默认开的 jump 静默失效 */
  const env = makeEnv();
  boot(env, { observations: { jump: true, scroll: false, older: false, anchor: false } });
  const tl = env.tl;
  tl.scrollTop = 100;
  env.dispatchDoc('scroll', { target: tl });
  tl.scrollTop = 300;   /* +200 */
  env.dispatchDoc('scroll', { target: tl });
  const s = env.snap();
  assert.equal(s.jump.n, 1, '只开 jump 也记画面跳动');
  assert.equal(s.scroll.events, 0, 'scroll 观测关着时不记 scroll 事件');
});

test('左栏只读观测（v0.4.6）：条目顺序变化记重排，不读标题/项目名', () => {
  const env = makeEnv();
  boot(env);
  const mk = (k) => makeEl({ attrs: { 'data-task-item-key': k } });
  const a = mk('a'), b = mk('b'), c = mk('c');
  env.doc.qa['[data-task-item-key]'] = [a, b, c];
  env.tick();   /* 首拍建基线 */
  assert.equal(env.snap().nav.reorder, 0);
  env.doc.qa['[data-task-item-key]'] = [c, a, b];   /* c 换到最前 */
  env.tick();
  const s = env.snap();
  assert.equal(s.nav.reorder, 1, '顺序变化记一次重排');
  assert.ok(s.nav.moved >= 1, '至少一条换位');
  assert.ok(Array.isArray(s.nav.detail) && s.nav.detail.length === 1);
  assert.ok(!('key' in s.nav.detail[0]) && !('title' in s.nav.detail[0]), '明细不含条目 key / 标题');
});

test('插件自身回调计时（v0.4.6）：单次同步 ≥16ms 记一条 self，函数名沿用原回调', () => {
  const env = makeEnv();
  boot(env);
  const fn = env.sandbox.zuPerfSelfWrap(function myCallback() { env.advance(20); });
  fn();
  const s = env.snap();
  assert.equal(s.self.count, 1);
  assert.equal(s.self.max, 20);
  assert.equal(s.self.detail[0].fn, 'myCallback');
  /* 幂等：同一回调重复包装不叠加计时 */
  const again = env.sandbox.zuPerfSelfWrap(fn);
  assert.equal(again, fn, '已包装的回调原样返回');
  again();
  assert.equal(env.snap().self.count, 2, '重复包装只记一次');
  /* <16ms 不记 */
  const fast = env.sandbox.zuPerfSelfWrap(function fastCallback() { env.advance(5); });
  fast();
  assert.equal(env.snap().self.count, 2, '不足 16ms 不记');
});

test('宿主版本（v0.4.6）：样本带 __zusagePluginState.hostVersion；读不到为 null', () => {
  const env = makeEnv();
  env.sandbox.__zusagePluginState = { hostVersion: '4.1.2' };
  boot(env);
  assert.equal(env.snap().host, '4.1.2');
  const env2 = makeEnv();
  boot(env2);
  assert.equal(env2.snap().host, null, '旧主进程未推送 → null');
});

test('风暴期（v0.4.6 实验）：10 秒内 ≥6 帧 ≥100ms 进入、<3 退出；关闭为 null', () => {
  const env = makeEnv();
  env.sandbox.zuPatchStormWanted = () => true;   /* 补丁分片缺席时由 observe 侧兜底 */
  boot(env);
  assert.equal(env.snap().storm.active, 0);
  const laf = () => env.laf({ entryType: 'long-animation-frame', startTime: env.nowFn() - 150, duration: 150, scripts: [] });
  for (let i = 0; i < 5; i++) laf();
  assert.equal(env.snap().storm.active, 0, '5 帧未进入');
  laf();
  assert.equal(env.snap().storm.active, 1, '6 帧进入风暴期');
  assert.equal(env.snap().storm.hits, 1);
  /* 关闭（补丁开关关）→ storm 为 null */
  env.sandbox.zuPatchStormWanted = () => false;
  assert.equal(env.snap().storm, null, '关闭为 null');
});

test('jump 关再开清「最近一次成功补页」时刻（v0.4.6）：重开后补页窗内的跳动不再误归 loadOlder', () => {
  const env = makeEnv();
  boot(env);
  const tl = env.tl;
  /* 成功补页一次 → jump.lastLoadOlderOkAt = now（旧实现里关再开不清，500ms 窗跨过重开时刻仍生效） */
  env.sandbox.zuPerfOlderWrapped({ ok: true, t: env.nowFn() });
  /* 关 jump：观测仍活着（frame 在），走 zuPerfApplyOpts */
  env.setCfg({ observe: true, observations: { frame: true, longtask: false, laf: false, lafCtx: false, dom: false, scroll: false, input: false, session: false, older: false, switch: false, pane: false, browser: false, internal: false, jump: false, timer: false, anchor: false } });
  env.sandbox.zuPerfSync();
  env.advance(60);
  /* 再开 jump */
  env.setCfg({ observe: true, observations: {} });
  env.sandbox.zuPerfSync();
  /* 重开后仍在旧 500ms 窗内的跳动：时刻已被清 → 不误归 loadOlder */
  tl.scrollTop = 100;
  env.dispatchDoc('scroll', { target: tl });   /* 重开后首拍只重建基线 */
  tl.scrollTop = 300;
  env.dispatchDoc('scroll', { target: tl });
  const s = env.snap();
  assert.equal(s.jump.n, 1, '记一次跳动');
  assert.equal(s.jump.loadOlder, 0, '旧补页时刻已被清 → 不归 loadOlder');
  assert.equal(s.jump.other, 1, '归 other');
});
