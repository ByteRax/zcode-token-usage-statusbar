'use strict';
/* 读风暴调速器回归（2026-12-19 活体事故定案）：AI 流式期宿主投影以 ~98 次/s 提交，DOM 变更帧率级
 * 到达；scroll/resize 走「每帧一读」、structure/text 走 100/150ms 基线窗，全量宿主重读
 * （每节点爬 128 层祖先做 getComputedStyle）背靠背把渲染主线程打满——帧 P95 204ms、Renderer
 * CPU ~90%、整窗卡顿。修复三件套：geometry 槽吸收 scroll/resize 每帧标记；读成本 EWMA 抬窗
 * （33/66/99ms → 250/500/1000ms）；连续廉价读带迟滞降档＋静默 30s 回零档。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pack = require('./helpers/theme-pack-load.cjs');
const core = (function () {
  const vm = require('node:vm');
  const ctx = vm.createContext({});
  vm.runInContext(require('node:fs').readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/06-host-watch.js'), 'utf8'), ctx);
  return ctx;
})();

function makeWatch() {
  let visibility = 'visible';
  function targeted() { const events = new Map(); return { events, addEventListener(n, fn) { events.set(n, fn); }, removeEventListener(n) { events.delete(n); } }; }
  const doc = Object.assign(targeted(), { defaultView: null });
  Object.defineProperty(doc, 'visibilityState', { get: () => visibility });
  const timers = new Map(); let timerId = 0; const timerDelays = [];
  let clock = 1000, readCost = 0;
  const win = Object.assign(targeted(), {
    setTimeout(fn, ms) { timers.set(++timerId, fn); timerDelays.push(ms); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    performance: { now: () => clock },
  });
  doc.defaultView = win;
  const frames = new Map(); let nextFrame = 0;
  win.requestAnimationFrame = fn => { frames.set(++nextFrame, fn); return nextFrame; };
  win.cancelAnimationFrame = id => frames.delete(id);
  const root = { isConnected: true, parentElement: { parentElement: null } };
  let reads = 0;
  const reader = { read: () => { reads++; clock += readCost; return { ok: true }; }, invalidate: () => { } };
  class MO { constructor(fn) { this.fn = fn; } observe() { } disconnect() { } }
  const roInstances = [];
  class RO { constructor(fn) { this.fn = fn; roInstances.push(this); } observe() { } disconnect() { } }
  const watch = core.zuThemeCreateHostWatch({ document: doc, window: win, reader, roots: [root],
    MutationObserver: MO, ResizeObserver: RO, onUnsafe() { }, onStopped() { }, onSnapshot() { } });
  const flushFrames = () => { const f = [...frames.values()]; frames.clear(); f.forEach(fn => fn()); };
  const fireTimers = () => { const pending = [...timers.entries()]; timers.clear(); for (const [, fn] of pending) fn(); };
  return { watch, timerDelays, timers, flushFrames, fireTimers, roInstances,
    reads: { get n() { return reads; } },
    cost(v) { readCost = v; },
    advance(ms) { clock += ms; },
    scroll() { win.events.get('scroll')(); },
    resize() { win.events.get('resize')(); },
    text() { watch.invalidate('text', false); } };
}

test('scroll 风暴被 geometry 槽吸收：20 个滚动标记只读两次＋窗口届满合并补读一次', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  assert.equal(t.reads.n, 1);
  t.scroll(); t.flushFrames();                       // 第一个滚动标记：通过并读
  assert.equal(t.reads.n, 2);
  for (let i = 0; i < 19; i++) { t.scroll(); t.flushFrames(); }   // 窗口内其余标记：吸收
  assert.equal(t.reads.n, 2, '风暴期不再每帧一读（修复前这里会 +19）');
  assert.ok(t.timers.size >= 1, '吸收路径 arm 了合并 timer');
  t.fireTimers();
  assert.equal(t.reads.n, 3, '窗口届满合并补读一次');
  t.watch.dispose();
});

test('resize 风暴同样被 geometry 槽吸收', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.resize(); t.flushFrames();
  assert.equal(t.reads.n, 2);
  for (let i = 0; i < 9; i++) { t.resize(); t.flushFrames(); }
  assert.equal(t.reads.n, 2, '拖拽缩放期间的连续 resize 标记只保留一次在途读');
  t.fireTimers();
  assert.equal(t.reads.n, 3);
  t.watch.dispose();
});

test('ResizeObserver 风暴同样被 geometry 槽吸收（拖拽缩放期逐帧回调）', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  assert.equal(t.reads.n, 1);
  assert.ok(t.roInstances.length >= 1, 'RO 实例已建');
  const ro = t.roInstances[0];
  ro.fn(); t.flushFrames();                          // 第一个 RO 回调：通过并读
  assert.equal(t.reads.n, 2);
  for (let i = 0; i < 19; i++) { ro.fn(); t.flushFrames(); }
  assert.equal(t.reads.n, 2, 'RO 逐帧回调不再每帧一读');
  t.fireTimers();
  assert.equal(t.reads.n, 3, '窗口届满合并补读一次');
  t.watch.dispose();
});

test('读成本高时调速器抬窗：text 吸收 timer 的 delay 用抬升后的 250ms 窗（而非基线 150ms）', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.cost(40);                                        // 假钟下每次全量重读烧 40ms
  t.text(); t.flushFrames();                         // 首个 text：通过并读 → 成本 40 → 升 1 档
  assert.equal(t.reads.n, 2);
  t.text();                                          // 被吸收，arm timer
  assert.ok(t.timers.size >= 1, '吸收路径 arm timer');
  assert.equal(t.timerDelays[t.timerDelays.length - 1], 210, 'delay=250ms 抬升窗减去已流逝 40ms（基线只有 150）');
  t.fireTimers(); t.flushFrames();
  t.watch.dispose();
});

test('读变便宜后带迟滞降档：连续 8 次廉价读回基线 150ms，单次廉价读不降档', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.cost(40);
  t.text(); t.flushFrames();                         // 读#2 → 1 档
  t.text(); t.fireTimers(); t.flushFrames();         // 读#3（timer fire 同样过 govTimeRead）
  assert.equal(t.reads.n, 3);
  t.cost(0);
  for (let i = 0; i < 7; i++) { t.text(); t.fireTimers(); t.flushFrames(); }
  assert.equal(t.reads.n, 10);
  t.text();
  assert.equal(t.timerDelays[t.timerDelays.length - 1], 250, '7 次廉价读仍不降档（迟滞）');
  t.fireTimers(); t.flushFrames();                   // 第 8 次廉价读 → 降回 0 档
  t.text();
  assert.equal(t.timerDelays[t.timerDelays.length - 1], 150, '8 次廉价读后回基线窗 150ms');
  t.fireTimers(); t.flushFrames();
  t.watch.dispose();
});

test('EWMA 仍贵时不因单次读偏廉而降档（升档比较含等号）', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.cost(40);
  t.text(); t.flushFrames();                         // 读#2 → 1 档
  t.text(); t.fireTimers(); t.flushFrames();         // 读#3
  assert.equal(t.reads.n, 3);
  t.cost(32);                                        // 单读 32ms：<33 但 EWMA 从 40 缓降仍 ≥33
  for (let i = 0; i < 8; i++) { t.text(); t.fireTimers(); t.flushFrames(); }
  t.text();
  assert.equal(t.timerDelays[t.timerDelays.length - 1], 218, '8 次 32ms 读后仍在 1 档：250ms 窗减去已流逝 32ms（降档变体会得 118）');
  t.fireTimers(); t.flushFrames();
  t.watch.dispose();
});

test('静默 30s 后调速器回零档：昂贵度骤降的第一读按新成本定档', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.cost(120);                                       // 一读 120ms → EWMA 120 → 直升 3 档
  t.text(); t.flushFrames();
  assert.equal(t.reads.n, 2);
  t.advance(31000);                                  // 静默 31s
  t.cost(34);                                        // 风暴性质已变：读成本骤降
  t.text(); t.flushFrames();                         // 经静默重置后按 34ms 定档 → 1 档
  t.text();
  assert.equal(t.timerDelays[t.timerDelays.length - 1], 216, '有效窗为 1 档 250ms（无重置会停在 3 档 → 966ms）');
  t.fireTimers(); t.flushFrames();
  t.watch.dispose();
});

/* ---- measure 单趟布局缓存 ---- */
function makeReaderHarness() {
  const ctx = pack.loadFragments(['external', '05a-host-gate', '05-host'], {});
  const dom = pack.makeThemeDom({});
  const counts = { styles: 0, styleEls: new Set(), boxes: 0, boxEls: new Set() };
  const origStyle = dom.win.getComputedStyle;
  dom.win.getComputedStyle = (el) => { counts.styles++; counts.styleEls.add(el); return origStyle(el); };
  const wrapBox = (el) => { if (!el || typeof el.getBoundingClientRect !== 'function') return; const orig = el.getBoundingClientRect.bind(el); el.getBoundingClientRect = () => { counts.boxes++; counts.boxEls.add(el); return orig(); }; };
  [dom.root, dom.shell, dom.frame, dom.timeline, dom.composer, dom.card, dom.root.parentElement].forEach(wrapBox);
  const reader = ctx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => ctx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false) });
  return { ctx, dom, reader, counts };
}
const pickGeometry = (r) => JSON.stringify({ s: r.snapshot.surfaces, p: r.snapshot.protectedRects, h: r.snapshot.hardZones, z: r.snapshot.readingZones });

test('measure 单趟布局缓存：同一元素一趟只取一次样式/盒子，量测量级显著下降', () => {
  const h = makeReaderHarness();
  const r1 = h.reader.read();
  assert.equal(r1.ok, true, '夹具可产出快照');
  assert.equal(h.counts.styles, h.counts.styleEls.size, '样式缓存：同一元素一趟只调一次 getComputedStyle');
  /* readGate（05a）在 reader 之外自做一次根可见性盒子探测（门控自身成本，不经趟缓存）：+1 */
  assert.equal(h.counts.boxes, h.counts.boxEls.size + 1, '盒子缓存：reader 趟内同一元素只取一次');
  assert.ok(h.counts.styleEls.size >= 5, '确实覆盖了祖先链');
  h.reader.invalidate();
  const before = { s: h.counts.styles, b: h.counts.boxes };
  const r2 = h.reader.read();
  assert.equal(r2.ok, true);
  assert.equal(h.counts.styles - before.s, h.counts.styleEls.size, 'invalidate 后缓存被丢弃：第二趟按新链重算');
  assert.equal(h.counts.boxes - before.b, h.counts.boxEls.size + 1, '第二趟盒子同样趟内去重');
  assert.equal(pickGeometry(r2), pickGeometry(r1), '重算几何与第一趟一致（缓存不串味）');
});

test('一次重读只解析一次共享祖先的 CSS 可见性，下次重读重新解析', () => {
  const h = makeReaderHarness();
  const original = h.dom.win.getComputedStyle;
  let reads = 0;
  h.dom.win.getComputedStyle = el => {
    const style = original(el);
    if (el !== h.dom.root) return style;
    return { ...style, get opacity() { reads++; return style.opacity; } };
  };
  assert.equal(h.reader.read().ok, true);
  assert.equal(reads, 1);
  assert.equal(h.reader.read().ok, true);
  assert.equal(reads, 2);
});
