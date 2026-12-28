const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* F-01 渲染端可见性门控、观察器收窄、诊断门控与推送去重消费
 * （specs/perf-lag-reduction.md 规则 21、22、24、26、27；验收 15、16、17、18 的渲染端部分）。
 *
 * 整源 VM 夹具（思路同 overlay-lifecycle.test.cjs）：假定时器表记录每个 interval/timeout 的创建、
 * 类型与周期；假 rAF 队列按浏览器语义「取走即出队」，runFrame 返回本帧执行的回调数；MutationObserver
 * 替身记录 observe(target, opts)，用例经 mutate(target) 按 DOM 匹配规则（target 命中，或开 subtree
 * 且被观察节点包含 target）手动投递。沙箱暴露 Element 类（缺它时 track 几何段的 instanceof 抛错会被
 * 循环的 catch 吞掉，tests/rules §2）。
 *
 * 「rule 21: while hidden」覆盖 heavy / subRate / 药丸过渡 / track / 协调器 / 回退态 rate 与 det 扫描
 * （本夹具不加载 turn-stats.js、也没有消息流容器：桥心跳链不建立，由 overlay-message-observer 的规则 25
 * 用例以真实实现覆盖；轮播定时器只在显式开启后建立，见「rule 21/30」用例）。
 *
 * 资源与性能中心自 v500 起总开关默认开：观测器自带一条模块级 rAF 链与 5 秒采集拍，整源夹具的帧计数因此恒多一帧。
 * 数「一实例一条 track 循环」的用例用 RC_OFF 把它关掉；它自己的门控见「rule 21/22 + resource center」用例（RC_ON）。 */

const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');
const COMP_SEL = '[data-row-kind="timelineMarker"][data-marker-type="compact"]';

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this.queries = new Map(); this.classes = new Set(); this.className = '';
    this.classList = { contains: k => this.classes.has(k), add: k => this.classes.add(k), remove: k => this.classes.delete(k),
      toggle: (k, on) => { if (on) this.classes.add(k); else this.classes.delete(k); } };
    this.textContent = ''; this.innerHTML = ''; this.isConnected = true;
  }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  appendChild(el) { this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {   // v80 in-card 挂载依赖；ref 不属于本节点时按真实 DOM 语义退化为 append
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.remove();
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    return el;
  }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  querySelector(k) { if (!this.queries.has(k)) this.queries.set(k, new Element()); return this.queries.get(k); }
  querySelectorAll() { return []; }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  // issue #452：窄宽探针克隆条面（clientWidth 为 undefined 的夹具恒跳过）
  cloneNode() { const c = new Element(this.tagName); c.className = this.className; return c; }
  hasAttribute(k) { return k === 'data-pane-id' ? !!this.pid : k === 'data-session-id' ? !!this.sid : Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return k === 'data-pane-id' ? this.pid : k === 'data-session-id' ? this.sid : this.dataset[k] ?? null; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}

/* RC_OFF：资源中心总开关显式关（其余键缺省）；RC_ON：全新配置，资源中心按默认开 */
const RC_OFF = key => key === 'zusage3.sysmonCfg' ? JSON.stringify({ schemaVersion: 2, enabled: false }) : null;
const RC_ON = () => null;
function harness(ls = null) {
  /* 关闭 smooth-caret：它自带 visibilitychange 监听与 0ms 定时器，与本组 F-01 门控的精确计数无关。
   * 用显式 getItem 包装，保留调用方传入的 RC_OFF/RC_ON 配置语义。 */
  const base = ls || { getItem: RC_OFF, setItem() {} };
  ls = { getItem: k => (k === 'zusage3.smoothCaret' ? '0' : base.getItem(k)), setItem: (...a) => base.setItem(...a) };
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  let panes = [], compRows = [], compQueries = 0, scanQueries = 0;
  const document = new Element();
  document.hidden = false;
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => {
      if (selector === COMP_SEL) { compQueries++; return compRows; }
      if (!selector.startsWith('textarea,')) scanQueries++;   // 非 composer 的全文档查询（扫描任务体的代理指标）
      return selector.startsWith('textarea,') ? panes : [];
    },
    elementFromPoint: () => panes[0] || body });
  const timers = new Map(), frames = new Map(), observers = [], createdMs = []; let id = 0;
  const sandbox = vm.createContext({ window, document, console, Element, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' }, localStorage: ls,
    performance: { now: () => 0 },
    getComputedStyle: el => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: el.style.opacity ?? '1', display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible' }),
    setTimeout: (fn, ms) => { createdMs.push(ms); timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { createdMs.push(ms); timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; this.connected = false; this.watched = []; observers.push(this); }
      observe(target, opts) { this.connected = true; this.watched.push([target, opts || {}]); }
      disconnect() { this.connected = false; this.watched = []; }
    },
  });
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.visTest = { state: function () { return state; }, setBarTheme: function (t) { setBarTheme(t); },'
    + ' cleanup: function () { zuVisibilityCleanup(); }, resume: function (fn, ms) { onVisibilityResume(fn, ms); },'
    + ' registrySize: function () { return visResume.length; }, slots: function () { return visResume.map(function (e) { return e.ms; }); }, listener: function () { return visListener; }, instances: function () { return instances; }, visInterval: function (fn, ms) { return createVisibleInterval(fn, ms); },'
    + ' perf: function () { return zuPerfS; }, perfRaf: function () { return zuPerfRafHandle; } };})();');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); }
  const intervals = ms => [...timers.values()].filter(t => t.interval && t.ms === ms);
  const timeouts = ms => [...timers.values()].filter(t => !t.interval && t.ms === ms);
  // 门控包装器（createVisibleInterval 的 wrapped）是匿名函数、函数源含 zuDocHidden；协调器与 heavy 的两个
  // 600ms 定时器、回退态两个 500ms 扫描、subRate、药丸过渡与开启后的轮播定时器在合流树里全部经门控。
  const gated = t => /zuDocHidden/.test(String(t.fn));
  const gatedIntervals = ms => intervals(ms).filter(gated);
  function runIntervals(ms, n) { for (let k = 0; k < n; k++) for (const t of intervals(ms)) t.fn(); }
  function runGatedIntervals(ms, n) { for (let k = 0; k < n; k++) for (const t of gatedIntervals(ms)) t.fn(); }
  function runTimeouts(ms) {   // 到点执行并出队（浏览器语义），返回执行个数
    const due = [...timers].filter(([, t]) => !t.interval && t.ms === ms);
    for (const [n, t] of due) { timers.delete(n); t.fn(); }
    return due.length;
  }
  function runFrame() { const queued = [...frames]; frames.clear(); for (const [, fn] of queued) fn(); return queued.length; }
  function runOtherTimeouts(exceptMs) {   // 执行全部一次性定时器（到点出队），但不碰指定周期的——返回执行个数
    const due = [...timers].filter(([, t]) => !t.interval && t.ms !== exceptMs);
    for (const [n, t] of due) { timers.delete(n); t.fn(); }
    return due.length;
  }
  function boot() { runTimeouts(0); }
  const vis = () => document.listeners.get('visibilitychange') || [];
  function setHidden(on) { document.hidden = on; for (const fn of [...vis()]) fn(); }
  function setPanes(keys, opts = {}) {
    panes = keys.map(k => { const card = body.appendChild(new Element()); card.style.marginBottom = k + 'px';
      const e = card.appendChild(new Element('textarea')); e.pid = k; e.sid = 'sid_' + k;
      if (opts.toolbar) {   // v80 in-card 夹具：宿主卡片最后一个子块是 group/toolbar 工具行
        const row = card.appendChild(new Element());
        row.className = 'group/toolbar flex items-end gap-3';
      }
      return e; });
    return panes.map(e => e.parentElement);
  }
  function mutate(target) {   // 投递一条「target 的子节点列表发生变化」（target 是被改动的父节点）：按 MutationObserver 匹配规则命中已连接的观察器
    let hits = 0;
    for (const o of observers) {
      if (o.connected && o.watched.some(([t, opts]) => t === target || (opts.subtree && typeof t.contains === 'function' && t.contains(target)))) { hits++; o.fn([]); }
    }
    return hits;
  }
  return { window, document, root, body, timers, frames, observers, createdMs, sandbox, inject, intervals, timeouts, runIntervals, runTimeouts,
    runFrame, boot, vis, setHidden, setPanes, mutate, gated, gatedIntervals, runGatedIntervals, runOtherTimeouts,
    get panes() { return panes; }, get compQueries() { return compQueries; }, get scanQueries() { return scanQueries; }, set compRows(v) { compRows = v; } };
}
function fakeClock(h, start) {
  vm.runInContext(`var __zuNow = { v: ${start} }; Date.now = function () { return __zuNow.v; }; var performance = { now: function () { return __zuNow.v; } };`, h.sandbox);
  return h.sandbox.__zuNow;
}
/* heavy 每实跑一拍在尾部写一次 FATAL.heavyCost——以访问器属性计写入次数，即任务回调执行次数。 */
function spyHeavy(h) {
  let runs = 0, val;
  Object.defineProperty(h.window.__zusageDiag, 'heavyCost', { get: () => val, set: x => { val = x; runs++; }, configurable: true, enumerable: true });
  return () => runs;
}
/* 协调器每实跑一拍在尾部写一次 FATAL.coordCost——同 heavyCost 的计写入次数。 */
function spyCoord(h) {
  let runs = 0, val;
  Object.defineProperty(h.window.__zusageDiag, 'coordCost', { get: () => val, set: x => { val = x; runs++; }, configurable: true, enumerable: true });
  return () => runs;
}
/* 子代理浮层速率刷新每拍查一次 .subrate 跨度——以实例上的查询计次。 */
function spySub(h) {
  const subPanel = h.document.body.children.find(e => /\bzu-sub-pop\b/.test(e.className || ''));
  assert.ok(subPanel, 'harness sanity: 子代理浮层已挂 body');
  let runs = 0; const real = subPanel.querySelectorAll;
  subPanel.querySelectorAll = function (sel) { if (/subrate/.test(sel)) runs++; return real.call(this, sel); };
  return () => runs;
}
function openSubPop(h, card) {   // 默认样式下条在卡片内；点 .zu-sub 入格固定浮层 → 建 800ms 刷新定时器
  const bar = card.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(bar, 'harness sanity: 条已挂进卡片');
  const entry = new Element();
  const ev = { target: { closest: sel => (sel === '.zu-sub' ? entry : null) }, stopPropagation() {}, preventDefault() {} };
  for (const fn of [...(bar.listeners.get('click') || [])]) fn(ev);
}
function fireTransition(h, target) {   // 文档捕获阶段的 transitionrun：目标须包含输入框
  const fns = [...(h.document.listeners.get('transitionrun') || [])];
  for (const fn of fns) fn({ type: 'transitionrun', target, propertyName: 'opacity' });
  return fns.length;
}
const pillObservers = h => h.observers.filter(o => o.watched.some(([, opts]) => Array.isArray(opts.attributeFilter) && opts.attributeFilter.includes('data-phase')));
const wakes = h => h.window.__zusagePluginRequests.filter(r => r && r.action === 'stats-wake');
const needs = h => h.window.__zusagePluginRequests.filter(r => r && r.action === 'need-full-snapshot');
const SLOT_MS = [0, 50, 150, 300];   // 规则 22 的四个时隙：track 重启 / 桥心跳 / 补扫 / stats-wake
const slotTimers = h => SLOT_MS.reduce((n, ms) => n + h.timeouts(ms).length, 0);

/* ---------- 规则 21：三个模块级工具在无 document 的切片沙箱里按可见处理 ---------- */
test('rule 21: createVisibleInterval / onVisibilityResume / zuVisibilityCleanup keep working without a usable document', () => {
  const block = sliceOverlay('  /* ---------- F-01 渲染端可见性门控', '  /* F-01（规则 26）');
  function run(extra, doc) {
    const ctx = vm.createContext(Object.assign({ setInterval: fn => { ctx.wrap = fn; return 7; }, created: [], visListener: null }, extra));
    if (doc) ctx.document = doc;
    vm.runInContext(block + '\nthis.api = { vis: createVisibleInterval, on: onVisibilityResume, clean: zuVisibilityCleanup };', ctx);
    return ctx;
  }
  // 完全没有 document
  let ctx = run({});
  let ran = 0;
  assert.equal(ctx.api.vis(() => { ran++; }, 600), 7, 'returns the native interval id');
  ctx.wrap(); ctx.wrap();
  assert.equal(ran, 2, 'no document → treated as visible');
  assert.doesNotThrow(() => ctx.api.on(() => {}, 0), 'registration without a document does not throw');
  assert.doesNotThrow(() => ctx.api.clean());
  // 有 document 但读 hidden 抛错
  ctx = run({});
  Object.defineProperty(ctx, 'document', { get() { throw new Error('blocked'); } });
  ran = 0; ctx.api.vis(() => { ran++; }, 600); ctx.wrap();
  assert.equal(ran, 1, 'a throwing document getter → treated as visible');
  // 有 document、hidden 正常可读：隐藏即不调任务回调；visible 事件才补拍且重复 visible 不重复
  ctx = run({ setTimeout: (fn, ms) => { ctx.pending.push({ fn, ms }); return ctx.pending.length; }, clearTimeout: n => { ctx.cleared.push(n); } },
    { hidden: true, addEventListener(type, fn) { assert.equal(type, 'visibilitychange'); ctx.added++; ctx.visListener = fn; },
      removeEventListener(type, fn) { assert.equal(type, 'visibilitychange'); assert.equal(fn, ctx.visListener); ctx.removed++; ctx.visListener = null; } });
  ctx.pending = []; ctx.cleared = []; ctx.added = 0; ctx.removed = 0;
  ran = 0; ctx.api.vis(() => { ran++; }, 600); ctx.wrap(); ctx.wrap();
  assert.equal(ran, 0, 'hidden → the task callback is skipped');
  assert.equal(ctx.visListener, null, 'listener is attached lazily on the first registration');
  let fired = 0;
  const f50 = () => { fired += 1; };
  ctx.api.on(f50, 50); ctx.api.on(f50, 50);   // 同一函数重复登记幂等
  ctx.api.on(() => { fired += 100; }, 0);
  assert.equal(ctx.added, 1, 'exactly one listener on document');
  ctx.visListener();   // 仍是 hidden：只记转变，不补拍
  assert.equal(ctx.pending.length, 0, 'a hidden event schedules nothing');
  ctx.document.hidden = false; ctx.visListener();   // hidden→visible
  assert.deepEqual(ctx.pending.map(p => p.ms), [50, 0], 'each registered entry fires once at its own slot');
  ctx.visListener();   // 重复的 visible 事件
  assert.equal(ctx.pending.length, 2, 'a duplicate visible event does not schedule again');
  ctx.pending[1].fn(); ctx.pending[0].fn();
  assert.equal(fired, 101, 'the duplicate registration fired once (idempotent), the 0ms slot once');
  ctx.document.hidden = true; ctx.visListener(); ctx.document.hidden = false; ctx.visListener();
  ctx.document.hidden = true;   // 补拍未到点又转隐藏
  const before = fired; ctx.pending[2].fn(); ctx.pending[3].fn();
  assert.equal(fired, before, 'a slot that comes due while hidden again is inert');
  assert.deepEqual(ctx.cleared, [], 'a slot timer removes itself from the pending list when it comes due');
  ctx.visListener(); ctx.document.hidden = false; ctx.visListener();   // 再来一轮，这次让补拍留在未触发态
  assert.equal(ctx.pending.length, 6);
  ctx.api.clean();
  assert.equal(ctx.visListener, null, 'cleanup removes the listener');
  assert.equal(ctx.removed, 1);
  assert.deepEqual(ctx.cleared, [5, 6], 'cleanup clears the slot timers that have not fired');
});

/* ---------- 规则 21：隐藏 60 秒，heavy / subRate / pill 过渡 / track 的任务回调执行次数为 0 ---------- */
test('rule 21: while document.hidden the heavy, coordinator, fallback-scan, subRate, pill-transition and track task callbacks never run', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, 1000000);
  assert.ok(h.runFrame() >= 1, 'harness sanity: track 已武装');
  openSubPop(h, card);
  assert.equal(h.intervals(800).length, 1, 'harness sanity: 子代理浮层速率定时器已建立');
  h.window.visTest.setBarTheme('pill');
  assert.equal(fireTransition(h, card), 1, 'harness sanity: 药丸过渡监听已挂');
  assert.equal(h.gatedIntervals(600).length, 2, 'harness sanity: heavy 与协调器两个 600ms 定时器均经可见性门控');
  assert.equal(h.gatedIntervals(500).length, 2, 'harness sanity: 回退态 rate / det 两个 500ms 扫描均经可见性门控');
  assert.equal(h.gated(h.intervals(800)[0]) && h.gated(h.intervals(80)[0]), true, 'harness sanity: subRate 与药丸过渡定时器均经门控');
  assert.equal(h.intervals(80).length, 1, 'harness sanity: 药丸过渡定时器已建立');
  h.runFrame();   // 排空隐藏前已排队的帧
  const heavyRuns = spyHeavy(h), subRuns = spySub(h), coordRuns = spyCoord(h);
  const scans0 = h.scanQueries;
  h.setHidden(true);
  assert.equal(h.runFrame(), 1, '已排队的那一帧照常执行一次并早退（此后不再自调度）');
  assert.equal(h.frames.size, 0, '隐藏帧后 track 循环未武装');
  for (let i = 0; i < 100; i++) {   // 假时钟 60 秒：heavy/协调器各 100 拍、回退扫描各 200 拍、subRate 100 拍、药丸过渡 700 拍
    now.v += 600;
    h.runIntervals(600, 1); h.runIntervals(500, 2); h.runIntervals(800, 1); h.runIntervals(80, 7);
  }
  assert.equal(now.v, 1060000, 'harness sanity: 假时钟推进了 60 秒');
  assert.equal(heavyRuns(), 0, 'heavy 任务回调执行次数');
  assert.equal(coordRuns(), 0, '协调器任务回调执行次数');
  assert.equal(h.scanQueries, scans0, 'rate / det 回退扫描任务回调执行次数（隐藏期零全文档查询）');
  assert.equal(subRuns(), 0, 'subRate 任务回调执行次数');
  assert.equal(h.runFrame(), 0, 'track 回调执行次数（无帧排队）');
  assert.equal(h.frames.size, 0, '药丸过渡定时器未排任何同步帧（任务回调执行次数为 0）');
  // 变异自证：同一批定时器在可见时照常执行任务回调（计数器确实数得到）
  h.document.hidden = false;
  h.runIntervals(80, 1);
  assert.equal(h.frames.size, 1, '可见后药丸过渡定时器恢复排队同步帧');
  h.runIntervals(600, 1); h.runIntervals(500, 2);
  assert.ok(heavyRuns() >= 1, '可见后 heavy 恢复执行');
  assert.ok(coordRuns() >= 1, '可见后协调器恢复执行');
  assert.ok(h.scanQueries > scans0, '可见后回退扫描恢复执行（计数器确实数得到）');
  h.runIntervals(800, 1);
  assert.equal(subRuns(), 1, '可见后 subRate 恢复执行');
  h.window.__zusageDispose();
});

/* ---------- 规则 21 + 30：轮播定时器只在显式开启后建立，且同样经可见性门控 ---------- */
test('rule 21/30: the rotator timer exists only once the rotator is enabled and is visibility-gated', () => {
  const rotatorLs = key => key === 'zusage3.rotator2' ? JSON.stringify({ enabled: true }) : null;
  const off = harness({ getItem: RC_OFF, setItem() {} }); off.setPanes(['a']); off.inject(); off.boot();
  assert.equal(off.intervals(65).length, 0, '关闭态（缺省）不建 rotatorTimer');
  assert.equal(off.gatedIntervals(600).length, 2, '协调器与 heavy 照常运行并经门控');
  off.window.__zusageDispose();
  const h = harness({ getItem: key => rotatorLs(key) ?? RC_OFF(key), setItem() {} }); h.setPanes(['a']); h.inject(); h.boot();
  assert.equal(h.gatedIntervals(65).length, 1, '开启后 rotatorTimer 建立且经 createVisibleInterval');
  h.setHidden(true);
  const q0 = h.scanQueries;
  for (let i = 0; i < 100; i++) h.runIntervals(65, 9);   // 假时钟约 60 秒的轮播拍
  assert.equal(h.scanQueries, q0, '隐藏期轮播任务回调执行次数（零查询）');
  h.document.hidden = false;
  h.runIntervals(65, 1);
  assert.ok(h.scanQueries > q0, '可见后轮播恢复对账（计数器确实数得到）');
  h.window.__zusageDispose();
  assert.equal(h.intervals(65).length, 0, 'dispose 后轮播定时器清理');
});

/* ---------- 规则 22：hidden→visible 的 0ms 与 300ms 时隙 ---------- */
test('rule 22: hidden→visible fires the 0ms and 300ms slots once each, staggered and shared by every instance', () => {
  const h = harness(); h.setPanes(['a', 'b'], { toolbar: true }); h.inject(); h.boot();
  assert.equal(h.vis().filter(fn => fn === h.window.visTest.listener()).length, 1, '补拍登记表整代只挂一个 visibilitychange 监听（多实例共享）');
  assert.equal(h.window.visTest.instances().length, 2, 'harness sanity: 两个实例');
  assert.equal(h.window.visTest.registrySize(), 5, '登记表只有五个模块级回调（多实例共享）');
  assert.deepEqual([...h.window.visTest.slots()].sort((a, b) => a - b), [0, 50, 150, 150, 300], '0ms track 重启、50ms 桥心跳、150ms 补扫与像素伙伴、300ms stats-wake');
  h.runFrame();
  assert.equal(h.frames.size, 2, 'harness sanity: 两个实例各一条 track 循环');
  h.setHidden(true);
  assert.equal(h.runFrame(), 2);
  assert.equal(h.frames.size, 0);
  h.setHidden(false);
  assert.equal(h.timeouts(0).length, 1, '0ms 槽登记一个定时器（不是每实例一个）');
  assert.equal(h.timeouts(300).length, 1, '300ms 槽登记一个定时器');
  assert.equal(h.timeouts(50).length, 1, '50ms 槽登记一个定时器');
  assert.equal(h.timeouts(150).length, 2, '150ms 时隙为补扫和像素伙伴各登记一个定时器');
  assert.equal(h.frames.size, 0, '0ms 槽未到点：track 未重启');
  assert.equal(wakes(h).length, 0, '300ms 槽未到点：未发 stats-wake');
  assert.equal(h.runTimeouts(0), 1);
  assert.equal(h.frames.size, 2, '0ms 槽：每个实例的 track 循环重启恰一次');
  assert.equal(wakes(h).length, 0, '0ms 槽不发 stats-wake');
  assert.equal(h.runTimeouts(50), 1, '50ms 槽：恰一次');
  assert.equal(h.runTimeouts(150), 2, '150ms 时隙：两个模块各执行一次');
  assert.equal(h.runTimeouts(300), 1);
  assert.equal(wakes(h).length, 1, '300ms 槽：stats-wake 恰一次（两实例共享单槽）');
  assert.match(String(wakes(h)[0].requestId), /^zusage-\d+-\d+$/, 'stats-wake 带请求身份');
  h.runFrame();
  assert.equal(h.frames.size, 2, '重启后循环自续，仍是一实例一循环');
  for (const fn of [...h.vis()]) fn();   // 重复的 visible 事件
  assert.equal(slotTimers(h), 0, '重复 visible 事件不重复补拍');
  h.setHidden(true); h.runFrame();
  h.setHidden(false);   // 第二次转变：各再来一次
  h.runTimeouts(0); h.runTimeouts(50); h.runTimeouts(150); h.runTimeouts(300);
  assert.equal(h.frames.size, 2);
  assert.equal(wakes(h).length, 2);
  assert.equal(h.window.__zusageDiag.trackErr, undefined, 'track 循环无异常');
  h.window.__zusageDispose();
});

/* ---------- 规则 21、22：补拍自卫与清理 ---------- */
test('rule 21/22: zuVisibilityCleanup leaves no listener, slot timer or registry entry, and a disposed generation never fires again', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot(); h.runFrame();
  // 补拍未到点又转隐藏：两个槽作废
  h.setHidden(true); h.runFrame();
  h.setHidden(false);
  assert.equal(slotTimers(h), 5, '四个时隙共排五个模块级补拍定时器');
  h.setHidden(true);
  h.runTimeouts(0); h.runTimeouts(300);
  assert.equal(h.frames.size, 0, '又转隐藏后 0ms 槽不重启 track');
  assert.equal(wakes(h).length, 0, '又转隐藏后 300ms 槽不发 stats-wake');
  // 同一函数重复登记幂等
  let fired = 0;
  const probe = () => { fired++; };
  h.window.visTest.resume(probe, 0); h.window.visTest.resume(probe, 0); h.window.visTest.resume(probe, 300);
  assert.equal(h.window.visTest.registrySize(), 6, '同一函数登记三次只占一项（五个模块级回调 + probe）');
  h.setHidden(false);
  const regListener = h.window.visTest.listener();
  assert.equal(h.vis().filter(fn => fn === regListener).length, 1, 'harness sanity: 登记表的监听在位');
  assert.equal(h.timeouts(0).length, 2, 'probe 以首次登记的 0ms 槽排程（与模块级 0ms 槽并列；后两次登记不覆盖）');
  h.window.visTest.cleanup();
  assert.equal(h.vis().includes(regListener), false, '监听已摘');
  assert.equal(h.timeouts(0).length, 0, '未触发的补拍定时器已清');
  assert.equal(h.window.visTest.registrySize(), 0, '登记表已清');
  assert.equal(h.frames.size, 0, '清理后 0ms 槽没有重启 track');
  assert.equal(wakes(h).length, 0);
  h.document.hidden = true;
  for (const fn of [...h.vis()]) fn();   // 已无监听：什么都不发生
  h.document.hidden = false;
  assert.equal(slotTimers(h), 0);
  // 清理后再登记会惰性重挂监听；换代 dispose 之后旧代不再补拍
  const probe2 = () => { fired += 100; };
  h.window.visTest.resume(probe2, 0);
  assert.equal(h.vis().filter(fn => fn === h.window.visTest.listener()).length, 1, '清理后再登记：监听惰性重挂');
  const regListener2 = h.window.visTest.listener();
  h.setHidden(true); h.runFrame();
  h.setHidden(false);
  assert.ok(slotTimers(h) >= 1);
  h.window.__zusageDispose();
  // disposeOverlay() 调 zuVisibilityCleanup()（03 分片）：监听、补拍定时器、登记表同步清空
  assert.equal(h.vis().length, 0, 'dispose 后无残留 visibilitychange 监听');
  assert.equal(slotTimers(h), 0, 'dispose 后无残留补拍定时器');
  assert.equal(h.window.visTest.registrySize(), 0, 'dispose 后登记表为空');
  h.runTimeouts(0); h.runTimeouts(300);
  assert.equal(fired, 0, '已 dispose 的代际：补拍不执行');
  assert.equal(wakes(h).length, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0, 'dispose 后无残留定时器');
  h.document.hidden = true;
  for (const fn of [...h.vis()]) fn();
  assert.equal(h.vis().includes(regListener2), false, '已 dispose 的代际在下一个事件自摘监听');
  h.document.hidden = false;
  assert.equal(slotTimers(h), 0);
});

/* ---------- 规则 21：track 隐藏后不再武装、恢复后重新武装、heavy 兜底自愈 ---------- */
test('rule 21: track stops arming after a hidden frame, resumes on the 0ms slot, and heavy rescues an unarmed loop', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  fakeClock(h, Date.now());
  assert.equal(h.runFrame(), 1, 'harness sanity: 单实例恰一条 track 循环');
  assert.equal(h.frames.size, 1);
  // 隐藏帧：执行一次后早退，不再自调度
  h.setHidden(true);
  assert.equal(h.runFrame(), 1, '隐藏的那一帧执行并早退');
  assert.equal(h.frames.size, 0, '早退后不再武装');
  for (let i = 0; i < 20; i++) assert.equal(h.runFrame(), 0);
  // visibilitychange 丢失（只翻 hidden 不派事件）：循环保持熄火，heavy 拍把它救回
  h.document.hidden = false;
  assert.equal(h.frames.size, 0, '事件丢失时 track 不会自己醒来');
  h.runIntervals(600, 1);
  assert.equal(h.frames.size, 1, 'heavy 拍兜底：文档可见且循环未武装 → 重新武装');
  // 常规路径：切回可见经 0ms 槽重启，且只重启一条循环
  h.setHidden(true); h.runFrame();
  assert.equal(h.frames.size, 0);
  h.setHidden(false);
  assert.equal(h.frames.size, 0, '0ms 槽未到点');
  h.runIntervals(600, 1);
  assert.equal(h.frames.size, 1, '已由 heavy 救回');
  h.runTimeouts(0);
  assert.equal(h.frames.size, 1, '0ms 槽对已武装的循环幂等（不叠出第二条循环）');
  h.runFrame();
  assert.equal(h.frames.size, 1);
  // 隐藏中 heavy 不武装（trackKick 自拒）
  h.setHidden(true); h.runFrame();
  h.runIntervals(600, 1);
  assert.equal(h.frames.size, 0, '隐藏中 heavy 不武装 track');
  assert.equal(card.children.filter(e => /zusage-root/.test(e.className || '')).length, 1, '条仍在位（自愈不重复挂载）');
  assert.equal(h.window.__zusageDiag.trackErr, undefined, 'track 循环无异常');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0);
});

/* ---------- 规则 21、22 + 资源与性能中心（总开关默认开）：观测链与采集拍隐藏期任务回调为 0 ---------- */
test('rule 21/22 + resource center (on by default): the observation rAF chain and the 5s collect tick do no work while hidden, and resume as one module-level chain', () => {
  const h = harness({ getItem: RC_ON, setItem() {} }); h.setPanes(['a', 'b'], { toolbar: true }); h.inject(); h.boot();
  assert.equal(h.window.__zusageRc.master(), true, 'harness sanity: 全新配置下资源中心默认开；master() 不传参数只读，不会把开关改掉');
  assert.equal(h.frames.size, 3, 'harness sanity: 两条 track 循环 + 观测链恰一帧（模块级单链，不随实例数增长）');
  assert.equal(h.timeouts(5000).length, 1, 'harness sanity: 5s 采集拍链已建立');
  const regListener = h.window.visTest.listener();
  assert.equal(h.window.visTest.registrySize(), 5, '观测链不占补拍登记表（仍只有五个模块级回调）');
  assert.deepEqual([...h.window.visTest.slots()].sort((a, b) => a - b), [0, 50, 150, 150, 300]);
  /* 只数 F-01 门控与 v361/观测器的监听：smooth-caret 等其它分片各有自己的 visibilitychange，
   * 不属本组规则范畴；用它们的存在与否判断门控泄漏会误报。 */
  assert.equal(h.vis().length, 4, '补拍登记表 1 + 每实例 v361 重置卡 2 + 观测器自己的 visibilitychange 监听 1');
  h.runFrame();   // 排空隐藏前已排队的帧
  const epoch0 = h.window.visTest.perf().timer.epoch;   // 采集体每实跑一拍 +1（周期口径清零），即任务回调执行次数
  h.setHidden(true);
  assert.equal(h.runFrame(), 3, '已排队的帧（track ×2 + 观测链）照常各执行一次并早退');
  assert.equal(h.frames.size, 0, 'track 循环与观测链都不再武装');
  for (let i = 0; i < 100; i++) {   // 假时钟 60 秒：600ms 拍 100 次、采集拍链 12 次
    h.runIntervals(600, 1);
    if (i % 8 === 7) h.runTimeouts(5000);
  }
  assert.equal(h.window.visTest.perf().timer.epoch, epoch0, '隐藏期采集体任务回调执行次数（宿主契约探测 / DOM 探测 / 会话桶对账全不做）');
  assert.equal(h.timeouts(5000).length, 1, '采集拍链只续链：定时器拓扑不变（周期仍是 5s），dispose 语义照旧');
  assert.equal(h.frames.size, 0, '隐藏期 heavy 拍与采集拍兜底都不武装任何帧');
  // 切回可见：观测链经自己的监听立即重启（模块级一帧）；track 仍走登记表的 0ms 槽
  h.setHidden(false);
  assert.equal(h.frames.size, 1, '切回可见：观测链恰重启一帧（不是每实例一条）');
  assert.equal(h.timeouts(0).length, 1, '登记表的 0ms 槽照常排一个定时器');
  h.runTimeouts(0);
  assert.equal(h.frames.size, 3, '0ms 槽：两条 track 循环重启，观测链不叠出第二条');
  h.runFrame();
  assert.equal(h.frames.size, 3, '重启后循环自续：仍是一实例一条 + 观测链一帧');
  h.runTimeouts(5000);
  assert.equal(h.window.visTest.perf().timer.epoch, epoch0 + 1, '可见后采集拍恢复执行');
  // visibilitychange 丢失（只翻 hidden 不派事件）：观测链不会自己醒来，heavy 只救 track，采集拍兜底补排一帧
  h.document.hidden = true; h.runFrame();
  h.document.hidden = false;
  assert.equal(h.frames.size, 0, '事件丢失时观测链不会自己醒来');
  h.runIntervals(600, 1);
  assert.equal(h.frames.size, 2, 'heavy 拍只救 track（两条循环）');
  h.runTimeouts(5000);
  assert.equal(h.frames.size, 3, '采集拍兜底：文档可见且未挂帧 → 补排一帧');
  h.runTimeouts(5000);
  assert.equal(h.frames.size, 3, '已挂帧时不叠第二条链');
  assert.equal(h.window.__zusageDiag.trackErr, undefined, 'track 循环无异常');
  assert.equal(h.window.__zusageDiag.rcTickErr, undefined, '对账拍无异常');
  h.window.__zusageDispose();   // dispose 链：观测器先停（摘自己的监听、清采集拍、取消帧），再走旧链
  assert.equal(h.vis().length, 0, 'dispose 后无残留 visibilitychange 监听（含观测器自己的）');
  assert.equal(h.timers.size, 0, 'dispose 后无残留定时器（含 5s 采集拍链）');
  assert.equal(h.frames.size, 0);
  assert.equal(h.window.visTest.perf(), null, '观测器已停');
});

/* ---------- 规则 24：hcObserver 只观察 body 直系子节点 ---------- */
test('rule 24: hcObserver watches only the direct children of document.body; 200 nodes in the chat area never trigger it', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const hcList = h.observers.filter(o => o.connected && o.watched.some(([t, opts]) => t === h.document.body && opts.childList === true && opts.subtree === false));
  assert.equal(hcList.length, 1, '恰一个观察 body 直属子节点的观察器');
  const hc = hcList[0];
  assert.equal(hc.watched.length, 1, '只观察 document.body 一处');
  assert.deepEqual(Object.keys(hc.watched[0][1]).sort(), ['childList', 'subtree'], '选项只有 childList 与 subtree');
  let calls = 0;
  const realFn = hc.fn;
  hc.fn = () => { calls++; };
  const chat = card.appendChild(new Element('div'));   // 聊天区容器：body 的后代、非直属
  for (let i = 0; i < 200; i++) { chat.appendChild(new Element('div')); h.mutate(chat); }   // 变更目标是聊天区容器
  assert.equal(calls, 0, '向聊天区容器插入 200 节点：hcObserver 回调 0 次');
  const direct = h.document.body.appendChild(new Element('div'));
  h.mutate(h.document.body);
  assert.equal(calls, 1, 'body 直属插入才触发');
  direct.remove();
  h.mutate(h.document.body);
  assert.equal(calls, 2, 'body 直属移除同样触发');
  // 真实回调仍工作：rAF 去抖后只做弹层按钮与模型徽标对账（不再驱动压缩分隔线标注）
  hc.fn = realFn;
  const framesBefore = h.frames.size;
  h.document.body.appendChild(new Element('div'));
  h.mutate(h.document.body);
  assert.equal(h.frames.size, framesBefore + 1, '回调经 rAF 去抖排队');
  const compBefore = h.compQueries;
  h.runFrame();
  assert.equal(h.compQueries, compBefore, 'hcObserver 回调不再触发 syncCompactionRows');
  h.window.__zusageDispose();
});

/* ---------- 规则 24：压缩分隔线标注由帧到达与切回可见驱动，无变化不写 DOM ---------- */
test('rule 24: compaction annotations follow snapshot frames and visibility resume, not subtree mutations; unchanged data writes no DOM', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot(); h.runFrame();
  const ts = new Date(2026, 10, 21, 23, 13, 46).getTime();
  const rec = { ts, b: 94787, a: 40747, op: 'op1', ref: 'sum1', no: 1 };
  const input = card.children.find(c => c.sid === 'sid_a');
  card.sid = input.sid; card.pid = input.pid; input.sid = '';
  card.setAttribute('data-zusage-scope-version', '1');
  card.setAttribute('data-zusage-pane-id', 'a');
  card.setAttribute('data-zusage-workspace-path', '/fixture');
  card.setAttribute('data-zusage-workspace-identity', '');
  card.setAttribute('data-zusage-remote-session-id', '');
  // 宿主分隔线：线 div + 中央 pill + 线 div；querySelector 从 pill 的真实子节点里找标注
  const mk = tag => ({ tagName: tag, children: [], style: {}, parentNode: null, attrs: null,
    setAttribute(k, v) { (this.attrs = this.attrs || {})[k] = v; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { c.parentNode = null; this.children = this.children.filter(x => x !== c); } });
  const isAnn = c => !!(c.dataset ? c.dataset['data-zusage-cmp'] : c.attrs && c.attrs['data-zusage-cmp']);   // 产品侧 createElement 产物把属性落在 dataset
  const pill = mk('SPAN'), row = mk('DIV');
  row.children = [mk('DIV'), pill, mk('DIV')];
  row.getAttribute = k => ({ 'data-row-id': '12', 'data-status': 'success' })[k];
  row.__reactFiber$fixture = { memoizedProps: { row: { rowId: 12, kind: 'timelineMarker', entityId: rec.op,
    marker: { type: 'compact', status: 'success', summaryRef: rec.ref } } } };
  row.contains = el => el === row || pill.children.includes(el);
  card.appendChild(row);
  const appended = [];
  const realAppend = pill.appendChild;
  pill.appendChild = function (c) { appended.push(c); return realAppend.call(this, c); };
  row.querySelector = sel => {
    if (sel !== 'span[data-zusage-cmp]') throw new Error('unexpected sel ' + sel);
    return pill.children.find(isAnn) || null;
  };
  h.compRows = [row];
  card.querySelectorAll = sel => sel === COMP_SEL ? h.document.querySelectorAll(sel) : [];
  const push = () => h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 128000, compactions: { sid_a: [rec] } });
  const before = h.compQueries;
  push();   // 快照帧到达
  assert.equal(h.compQueries, before + 1, '快照帧到达 → render 尾部执行一次 syncCompactionRows');
  assert.equal(appended.length, 1, '首帧落一处标注');
  const spans = () => pill.children.filter(isAnn);
  assert.equal(spans().length, 1);
  assert.match(spans()[0].innerHTML, /74%\(94,787\)→32%\(40,747\)/);   // 快照窗口 128000 → 水位段带百分比
  push();   // 数据未变的又一帧
  assert.equal(h.compQueries, before + 2, '每帧照常对账');
  assert.equal(appended.length, 1, '签名未变：不重写 DOM');
  // 流式期向聊天区插 200 节点：既不触发 hcObserver，也不驱动标注
  const chat = card.appendChild(new Element('div'));
  for (let i = 0; i < 200; i++) { chat.appendChild(new Element('div')); h.mutate(chat); }
  assert.equal(h.compQueries, before + 2, '子树变更不再驱动 syncCompactionRows');
  // 切回可见：0ms 槽补一次对账，无变化不写 DOM
  h.setHidden(true); h.runFrame();
  h.setHidden(false);
  assert.equal(h.compQueries, before + 2, '0ms 槽未到点');
  h.runTimeouts(0);
  assert.equal(h.compQueries, before + 3, '切回可见 → 对账一次');
  assert.equal(appended.length, 1, '无变化不写 DOM');
  // 历史行滚出再滚回：没有新数据帧，只有对账定时器。宿主复用行时 DOM 指针仍可指向 running 分支。
  h.compRows = [];
  card.children = card.children.filter(c => c !== row);
  h.runIntervals(600, 1);
  assert.equal(spans().length, 0, '卸载后清掉旧标注');
  const root = {};
  root.stateNode = { current: root };
  let parent = root;
  for (let i = 0; i < 160; i++) parent = parent.child = { return: parent };
  const current = parent.child = row.__reactFiber$fixture;
  current.return = parent;
  const running = { ...current.memoizedProps.row, marker: { type: 'compact', status: 'running' } };
  current.alternate = { alternate: current, return: parent, memoizedProps: { row: running } };
  row.__reactFiber$fixture = { return: { return: current.alternate } };
  row.closest = sel => sel === '[data-session-id]' ? card : null;
  card.appendChild(row);
  h.compRows = [row];
  h.runIntervals(600, 1);
  assert.equal(spans().length, 1, '重新挂载后无需新快照即可补回');
  assert.match(spans()[0].innerHTML, /74%\(94,787\)→32%\(40,747\)/);
  assert.equal(h.window.__zusageDiag.cmpErr, undefined);
  h.window.__zusageDispose();
});

/* ---------- 规则 24：非药丸零挂载 ---------- */
test('rule 24: non-pill themes never create the pill observer or the 80ms transition timer; leaving pill tears both down', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot(); h.runFrame();
  assert.equal(pillObservers(h).length, 0, 'theme !== "pill"：pillObserver 未建立');
  assert.equal(h.createdMs.includes(80), false, 'theme !== "pill"：80ms 定时器从未建立');
  assert.equal(fireTransition(h, card), 0, '非药丸不挂过渡监听');
  h.window.visTest.setBarTheme('pill');
  assert.equal(pillObservers(h).length, 1, '切到药丸：建立 pillObserver');
  assert.equal(fireTransition(h, card), 1, '药丸：过渡监听在位');
  assert.equal(h.intervals(80).length, 1, '药丸过渡进行中：80ms 定时器建立');
  h.window.visTest.setBarTheme('default');
  assert.equal(pillObservers(h).filter(o => o.connected).length, 0, '切档离开药丸：pillObserver 立即断开');
  assert.equal(h.intervals(80).length, 0, '切档离开药丸：80ms 定时器立即清理');
  assert.equal(h.createdMs.filter(ms => ms === 80).length, 1, '整段过程只在药丸期建过这一个 80ms 定时器');
  h.window.visTest.setBarTheme('compact');
  assert.equal(pillObservers(h).filter(o => o.connected).length, 0, '精简档同样不挂');
  h.window.__zusageDispose();
});

/* ---------- 规则 24：hcObserver 收窄后，药丸面重挂检测改由逐帧循环承担 ---------- */
test('rule 24: a re-parented pill surface is picked up by the per-frame loop, so a deep insertion is observed without the body subtree', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  h.window.visTest.setBarTheme('pill');
  h.runFrame();
  const po = pillObservers(h)[0];
  assert.ok(po && po.connected, 'harness sanity: 药丸观察器在位');
  // 宿主把输入卡挪进新的外层：body 的深层插入，收窄后的 hcObserver 看不到
  const outer = new Element('div');
  h.document.body.appendChild(outer);
  outer.appendChild(card);
  h.mutate(outer);
  assert.equal(po.watched.some(([t]) => t === outer), false, '插入当下新外层尚未被观察');
  for (let i = 0; i < 4; i++) h.runFrame();   // 只跑 rAF 帧，不跑 600ms 的 heavy
  assert.equal(po.watched.some(([t]) => t === outer), true, '逐帧循环发现重挂 → 新外层已被 pillObserver 接管（不等 heavy）');
  h.window.__zusageDispose();
});

/* ---------- 规则 26：每 5 秒 mount 诊断同步按插件状态 diag 门控，首帧仍写一次 ---------- */
test('rule 26: the 5s mount-diag sync runs only while plugin state diag === true; the first frame of each mount mode still writes once', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, Date.now());
  const diag = h.window.__zusageDiag;
  assert.equal(h.window.__zusagePluginState && h.window.__zusagePluginState.diag, undefined, 'harness sanity: 主进程未推 diag');
  h.runFrame();
  assert.equal(diag.mount.mode, 'in-card', '首帧 mount 诊断照写（diag 缺省按 false）');
  assert.equal(diag.mount.trackFrames, 1);
  // 几何段读计：证明被门控的那一帧确实执行了几何段（不是空转帧造成的假绿）
  const composer = h.panes[0];
  let rects = 0; const realRect = composer.getBoundingClientRect.bind(composer);
  composer.getBoundingClientRect = () => { rects++; return realRect(); };
  let prev = diag.mount;
  for (let i = 0; i < 30; i++) h.runFrame();
  now.v += 5001; h.runFrame();   // 越过 5 秒节流，且兜底节奏到期
  assert.ok(rects > 0, 'harness sanity: 该帧几何段确实执行');
  assert.equal(diag.mount, prev, 'diag 未开：5 秒节流到期不再重写 mount 诊断');
  h.window.__zusagePluginUpdate({ diag: true });
  now.v += 5001; h.runFrame();
  assert.notEqual(diag.mount, prev, 'diag === true：恢复每 5 秒同步');
  assert.equal(diag.mount.trackPasses, 3, '几何段执行次数 = 首帧 + diag 关时的那一帧 + 本次（同步恢复后的内容照旧完整）');
  prev = diag.mount;
  h.window.__zusagePluginUpdate({ diag: false });
  now.v += 5001; h.runFrame();
  assert.equal(diag.mount, prev, 'diag === false：再次停');
  h.window.__zusagePluginUpdate({ diag: 'yes' });
  now.v += 5001; h.runFrame();
  assert.equal(diag.mount, prev, '非布尔值一律按 false');
  // 挂载形态切换后的首帧仍写一次（diag 关）
  h.window.visTest.setBarTheme('compact');
  h.runFrame();
  assert.equal(diag.mount.mode, 'compact', '换形态后的首帧仍写一次');
  prev = diag.mount;
  for (let i = 0; i < 5; i++) { now.v += 5001; h.runFrame(); }
  assert.equal(diag.mount, prev, 'diag 关：精简形态下同样不再周期重写');
  h.window.__zusageDispose();
});

/* ---------- 规则 27：_ref 指纹帧的消费 ---------- */
test('rule 27: unchanged-ref frames reuse the cached object reference; a missing cache sends need-full-snapshot once per field and fakes nothing', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const data = () => h.window.visTest.state().data;
  const ref = rev => ({ _ref: 'unchanged', rev });
  // 缓存缺失：字段删除、每字段回发一次，按缺失降级（不粘、不伪造）
  const miss = () => ({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_history: ref('r1'), all_projects: ref('p1') });
  h.window.__zusageUpdate(miss());
  assert.equal('speed_history' in data(), false, '缓存缺失的 _ref 帧不带 speed_history');
  assert.equal('all_projects' in data(), false, '缓存缺失的 _ref 帧不带 all_projects');
  assert.equal(h.window.__zusageDiag.spdFrame.has, 0);
  assert.equal(h.window.__zusageDiag.spdFrame.sticky, 0, '无缓存可粘：不伪造粘性命中');
  assert.deepEqual([...needs(h).map(r => r.field)], ['speed_history', 'all_projects'], '同一帧两个字段各回发一次');
  assert.ok(needs(h).every(r => /^zusage-\d+-\d+$/.test(String(r.requestId))), 'need-full-snapshot 带请求身份');
  h.window.__zusageUpdate(miss());
  assert.equal(needs(h).length, 2, '同一代同一字段至多回发一次');
  // 全量到达：缓存建立、回发标复位
  const hist = { turns: [{ t: 1, out: 10, ms: 100 }], sids: ['s1'], snames: ['a'], pids: [['p', 'P']], mnames: [] };
  const proj = { totals: { input: 1 }, projects: [] };
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_history: hist, all_projects: proj });
  assert.equal(data().speed_history, hist);
  assert.equal(data().all_projects, proj);
  assert.equal(h.window.__zusageSpdSticky, hist);
  assert.equal(h.window.__zusageAllProjSticky, proj, 'all_projects 与轮表同款 window 级粘性');
  // _ref 命中：复用同一对象引用
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_history: ref('r2'), all_projects: ref('p2') });
  assert.equal(data().speed_history, hist, 'speed_history 沿用 lastSpeedHistory（同一引用）');
  assert.equal(data().all_projects, proj, 'all_projects 沿用 lastAllProjects（同一引用）');
  assert.equal(needs(h).length, 2, '命中不发 need-full-snapshot');
  assert.equal(h.window.__zusageDiag.spdFrame.has, 1);
  assert.equal(h.window.__zusageDiag.spdFrame.sticky, 0, '_ref 命中走还原路径，不记作粘性补帧');
  // 未知 _ref 变体按缺失降级，不喂给消费端
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, all_projects: { _ref: 'future', rev: 'x' } });
  assert.equal('all_projects' in data(), false, '未知 _ref 变体按字段缺失处理');
  h.window.__zusageDispose();
});

/* ---------- 规则 27（WP6 扩展）：speed_days 的 _ref 指纹帧消费 ---------- */
test('rule 27 (WP6): speed_days _ref frames reuse lastSpeedDays by reference; a missing cache sends need-full-snapshot once and fakes nothing', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const data = () => h.window.visTest.state().data;
  const ref = rev => ({ _ref: 'unchanged', rev });
  // 缓存缺失：字段删除、同代回发一次，按缺失降级（不粘、不伪造）
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: ref('r1') });
  assert.equal('speed_days' in data(), false, '缓存缺失的 _ref 帧不带 speed_days');
  assert.equal(needs(h).filter(r => r.field === 'speed_days').length, 1, 'speed_days 回发一次');
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: ref('r1') });
  assert.equal(needs(h).filter(r => r.field === 'speed_days').length, 1, '同一代同一字段至多回发一次');
  // 全量到达：捕获进 window 级粘性；_ref 命中复用同一对象引用（spd3SdCanon 同引用快速路径）
  const sd = { v: 1, source: 'local', start: new Date(2026, 10, 1).getTime(),
    days: [[0, 0, 0, 0, 0, 0], [1000, 10000, 3, 2, 0, [0, 600, 7000, 2, 1]]],
    mnames: ['glm'], mkeys: ['p\u001fglm'], truncated: 0 };
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: sd });
  assert.equal(data().speed_days, sd);
  assert.equal(h.window.__zusageSpdDaysSticky, sd, 'speed_days 与轮表同款 window 级粘性');
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: ref('r2') });
  assert.equal(data().speed_days, sd, 'speed_days 沿用 lastSpeedDays（同一引用）');
  assert.equal(needs(h).filter(r => r.field === 'speed_days').length, 1, '命中不发 need-full-snapshot');
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: { _ref: 'future', rev: 'x' } });
  assert.equal(data().speed_days, sd, '未知 _ref 变体按字段缺失处理：粘性链回填上一份真实帧');
  h.window.__zusageDispose();
});

test('rule 27 (WP6): mobile frames never reuse speed_days via _ref and never send need-full-snapshot for it', () => {
  const h = harness(); h.window.__zusageMobileMode = true;
  h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const ref = rev => ({ _ref: 'unchanged', rev });
  const sd = { v: 1, source: 'local', start: new Date(2026, 10, 1).getTime(),
    days: [[1000, 10000, 3, 2, 0, [0, 600, 7000, 2, 1]]], mnames: ['glm'], truncated: 0 };
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: sd });
  h.window.__zusageUpdate({ session: {}, last_turn: {}, today: {}, context_window: 0, speed_days: ref('r1') });
  assert.equal(h.window.__zusageSpdDaysSticky, undefined, '移动模式不建 speed_days 粘性（全量帧也不捕获）');
  assert.equal(needs(h).filter(r => r.field === 'speed_days').length, 0, '移动模式不发 need-full-snapshot');
  h.window.__zusageDispose();
});

/* ---------- issue 1049：会话重块 heavy_ref 指纹帧的消费 ---------- */
test('issue 1049: heavy_ref rows reuse the cached sub/agentUsage by reference; a missing cache degrades the row and asks for a full frame once', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const data = () => h.window.visTest.state().data;
  const row = (sid, extra) => Object.assign({ sid, title: sid, requests: 3, total: 30, last_turn: {}, last: {} }, extra || {});
  const frame = (...rows) => ({ session: rows[0], recent: rows, today: {}, context_window: 0 });
  const ref = rev => ({ _ref: 'unchanged', rev });
  const heavyNeeds = () => needs(h).filter(r => r.field === 'heavy');
  assert.equal(h.window.__zusageHeavyRef, 1, '能力声明：主进程读到 wants 串里的 h:1 才折 heavy_ref');
  // 带修订号的全量行：建粘性缓存（window 级，跨代际）
  const sub = { requests: 1, total: 11, active: false, list: [{ sid: 'sA_c1', active: false, last: 0 }] };
  const au = { v: 1, session: { status: 'complete', childrenCount: 1 } };
  h.window.__zusageUpdate(frame(row('sA', { heavy_rev: 'H1', sub, agentUsage: au }), row('sB')));
  assert.equal(h.window.__zusageHeavySticky.sA.rev, 'H1');
  assert.equal(h.window.__zusageHeavySticky.sA.sub, sub);
  assert.equal('heavy_rev' in data().recent[1], false, '不带修订号的轻量行原样');
  // _ref 命中：还原成与全量帧逐字相同的完整行（同一对象引用），标记不外泄，不发 need-full-snapshot
  const top = row('sA', { heavy_rev: 'H1', heavy_ref: ref('H1'), requests: 4 });
  const inRecent = row('sA', { heavy_rev: 'H1', heavy_ref: ref('H1'), requests: 4 });
  h.window.__zusageUpdate({ session: top, recent: [inRecent, row('sB')], today: {}, context_window: 0 });
  for (const r of [top, inRecent]) {
    assert.equal(r.sub, sub, 'sub 沿用粘性缓存（同一引用）');
    assert.equal(r.agentUsage, au);
    assert.equal('heavy_ref' in r, false, 'heavy_ref 标记不外泄给消费端');
    assert.equal(r.requests, 4, '行上其它字段是本帧的值');
  }
  assert.equal(heavyNeeds().length, 0, '命中不发 need-full-snapshot');
  // 缓存缺失（新文档 / 回滚后的首帧）：按缺块降级，同一代同一会话至多回发一次
  const missed = row('sZ', { heavy_rev: 'H9', heavy_ref: ref('H9') });
  h.window.__zusageUpdate(frame(missed));
  assert.equal('sub' in missed, false, '缓存缺失不伪造 sub');
  assert.equal('agentUsage' in missed, false);
  assert.equal(h.window.__zusageDiag.heavyRef.miss, 'sZ');
  assert.equal(heavyNeeds().length, 1, '回发一次');
  assert.match(String(heavyNeeds()[0].requestId), /^zusage-\d+-\d+$/, '带请求身份');
  h.window.__zusageUpdate(frame(row('sZ', { heavy_rev: 'H9', heavy_ref: ref('H9') })));
  assert.equal(heavyNeeds().length, 1, '同一代在途期间不重复回发');
  // 在途期间别的会话也缺块：一次全量帧覆盖全部，不再回发
  h.window.__zusageUpdate(frame(row('sY', { heavy_rev: 'H8', heavy_ref: ref('H8') })));
  assert.equal(heavyNeeds().length, 1, '一次 need-full-snapshot 换来的全量帧覆盖所有缺块会话');
  // 全量帧到达（need-full-snapshot 的应答就是整帧全量）：缓存建立、回发标复位；之后照常命中
  const sub9 = { requests: 2, total: 22, active: false, list: [] };
  const sub8 = { requests: 3, total: 33, active: false, list: [] };
  h.window.__zusageUpdate(frame(row('sZ', { heavy_rev: 'H9', sub: sub9 }), row('sY', { heavy_rev: 'H8', sub: sub8 })));
  const again = row('sZ', { heavy_rev: 'H9', heavy_ref: ref('H9') });
  const againY = row('sY', { heavy_rev: 'H8', heavy_ref: ref('H8') });
  h.window.__zusageUpdate({ session: again, recent: [againY], today: {}, context_window: 0 });
  assert.equal(again.sub, sub9, '缓存建立后命中');
  assert.equal(againY.sub, sub8);
  assert.equal(heavyNeeds().length, 1, '全量到达后不再回发');
  // 未知 _ref 变体按缺失降级并照常要全量；修订号对不上同样算缺（回发标已复位：再回发一次）
  const odd = row('sQ', { heavy_ref: { _ref: 'future', rev: 'x' } });
  const stale = row('sA', { heavy_rev: 'H1', heavy_ref: ref('H0') });
  h.window.__zusageUpdate({ session: odd, recent: [stale], today: {}, context_window: 0 });
  assert.equal('sub' in odd, false, '未知 _ref 变体按缺块处理');
  assert.equal('heavy_ref' in odd, false);
  assert.equal('sub' in stale, false, '修订号对不上不拿旧缓存冒充');
  assert.equal(heavyNeeds().length, 2);
  // 没有 Sid 的行（空壳 / 桩）不看
  h.window.__zusageUpdate({ session: {}, recent: [{ sid: '' }, null, 'x'], today: {}, context_window: 0 });
  assert.equal(heavyNeeds().length, 2);
  // 热重载换代：粘性缓存 window 级继承，新代首帧就能还原
  h.window.__zusageUpdate(frame(row('sA', { heavy_rev: 'H1', sub, agentUsage: au }), row('sQ', { heavy_rev: 'Hq', sub: { list: [] } })));
  assert.equal(heavyNeeds().length, 2, '缺块会话的全量行到齐后回发标复位');
  h.window.__zusageDispose();
  h.inject(); h.boot();
  assert.equal(h.window.__zusageHeavyRef, 1, '新代重新声明能力（重注入后主进程按 wants 代际重新认领）');
  const next = row('sA', { heavy_rev: 'H1', heavy_ref: ref('H1') });
  h.window.__zusageUpdate(frame(next));
  assert.equal(next.sub, sub, '换代后 _ref 命中：沿用上一代的粘性缓存');
  h.window.__zusageDispose();
});

test('issue 1049: mobile mode declares no capability and keeps no heavy sticky cache', () => {
  const h = harness(); h.window.__zusageMobileMode = true;
  h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const sub = { requests: 1, total: 11, active: false, list: [] };
  h.window.__zusageUpdate({ session: { sid: 'sA', heavy_rev: 'H1', sub }, recent: [], today: {}, context_window: 0 });
  assert.equal(h.window.__zusageHeavyRef, undefined, '移动页不声明能力');
  assert.equal(h.window.__zusageHeavySticky, undefined, '移动模式不建重块粘性');
  assert.equal(needs(h).filter(r => r.field === 'heavy').length, 0);
  h.window.__zusageDispose();
});

test('issue 1049: a miss whose full row never arrives expires after 60s, so a persistently missing session asks again instead of blocking later requests', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const clock = fakeClock(h, 1000000);
  const ref = rev => ({ _ref: 'unchanged', rev });
  const heavyNeeds = () => needs(h).filter(r => r.field === 'heavy');
  const miss = (sid, rev) => h.window.__zusageUpdate({ session: { sid, heavy_rev: rev, heavy_ref: ref(rev) }, recent: [], today: {}, context_window: 0 });
  miss('sZ', 'H9');
  assert.equal(heavyNeeds().length, 1, '缺块回发一次');
  miss('sZ', 'H9'); miss('sY', 'H8');
  assert.equal(heavyNeeds().length, 1, '在途期间（含别的会话缺块）不重复');
  clock.v += 59000; miss('sZ', 'H9');
  assert.equal(heavyNeeds().length, 1, '60s 内仍算在途');
  clock.v += 2000; miss('sZ', 'H9');           // 首次缺块已满一个寿命：旧记录出表、在途标复位，本帧的缺块随即重新回发
  assert.equal(heavyNeeds().length, 2, '持续缺块的会话满一个寿命后重新回发');
  miss('sZ', 'H9');
  assert.equal(heavyNeeds().length, 2, '新的在途期间仍不重复');
  // 旧记录过期与新一轮缺块落在同一帧：复位之后照常回发，不被还没复位的在途标吞掉
  clock.v += 61000; miss('sQ', 'H5');
  assert.equal(heavyNeeds().length, 3, '过期帧里的新缺块当帧回发');
  miss('sQ', 'H5');
  assert.equal(heavyNeeds().length, 3);
  h.window.__zusageDispose();
});
