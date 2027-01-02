'use strict';
/* P1 回归（G7 审查 2）＋R2 零自唤醒（03-ZERO-WAKE §4）：hidden 窗口里不得有任何节流定时器被 arm 或 fire。
 * 旧缺陷两层：① 节流 timer 在窗口已隐藏时 fire → reader.read() 被 gate 拒为 unverified_view →
 * coordinator 视为 fatal（transient 名单不含）→ runtime.shutdown → geometryState 抹掉，还原窗口后雪景从零重建；
 * ② 节流入队先于隐藏门——hidden 期间流式标记仍被吸进 100/150ms 窗口反复 arm/fire 定时器，渲染器被持续唤醒。
 * 修复后：mark() 在节流入队之前判 hidden，撤销未决延迟任务与票据；timer fire 处保留可见性短路作双保险。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const core = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/06-host-watch.js'), 'utf8'), core);

function makeWatch() {
  let visibility = 'visible';
  function targeted() {
    const events = new Map();
    return { events, addEventListener(n, fn) { events.set(n, fn); }, removeEventListener(n) { events.delete(n); } };
  }
  const doc = Object.assign(targeted(), { defaultView: null });
  Object.defineProperty(doc, 'visibilityState', { get: () => visibility });
  const timers = new Map();
  let timerId = 0;
  const win = Object.assign(targeted(), {
    setTimeout(fn, ms) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    performance: { now: () => Date.now() },
  });
  doc.defaultView = win;
  const frames = new Map(); let nextFrame = 0;
  win.requestAnimationFrame = fn => { frames.set(++nextFrame, fn); return nextFrame; };
  win.cancelAnimationFrame = id => frames.delete(id);
  const root = { isConnected: true, parentElement: { parentElement: null } };
  let reads = 0, invalidations = 0;
  const reader = { read: () => { reads++; return { ok: true }; }, invalidate: () => { invalidations++; } };
  class MO { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} }
  class RO { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} }
  const unsafe = [], snapshots = [];
  const watch = core.zuThemeCreateHostWatch({ document: doc, window: win, reader, roots: [root],
    MutationObserver: MO, ResizeObserver: RO,
    onUnsafe: reason => unsafe.push(reason), onSnapshot: r => snapshots.push(r) });
  const flushFrames = () => { const f = [...frames.values()]; frames.clear(); f.forEach(fn => fn()); };
  const flushTimers = () => { const pending = [...timers.entries()]; timers.clear(); for (const [, fn] of pending) fn(); };
  return { watch, doc, win, readerState: { get reads() { return reads; }, get invalidations() { return invalidations; } },
    unsafe, snapshots, timers, flushFrames, flushTimers,
    setVisibility(v) { visibility = v; } };
}

test('hidden 期间标记在节流入队前短路：零定时器、零读、零 snapshot；可见期遗留定时器被撤销（P1 回归＋R2 零自唤醒）', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();                                  // 初始 mark("start") 读
  assert.equal(t.readerState.reads, 1);
  t.snapshots.length = 0;                           // 清初始快照，只考察 hidden 行为

  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);          // 真实可见性事件：hidden 直接早退
  t.watch.invalidate('text', false);                // 第一个 text mark：hidden 期间不进节流窗口
  t.watch.invalidate('text', false);                // 第二个 text mark：同样不 arm（旧实现这里吸收进 150ms 窗口并 arm timer）
  assert.equal(t.timers.size, 0, 'R2 零自唤醒：hidden 期间节流入队前短路，不 arm 定时器（旧实现 ≥1）');
  assert.equal(t.readerState.reads, 1, 'hidden 期间即时路径不读');
  t.flushTimers();                                  // 没有定时器可 fire
  assert.equal(t.readerState.reads, 1, '修复后：hidden 时零定时器 fire、不读（旧实现 timer 在 hidden 里 fire 后靠可见性短路兜底）');
  assert.equal(t.snapshots.length, 0, 'hidden 时零 snapshot');

  t.setVisibility('visible');
  t.watch.invalidate('visibility', false);          // 恢复：即时路径补读
  t.flushFrames();
  t.snapshots.length = 0;
  t.watch.invalidate('text', false);
  t.watch.invalidate('text', false);
  assert.equal(t.timers.size, 1, '可见时吸收路径照常 arm timer');
  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);          // 可见期 arm 的定时器随转 hidden 撤销（票据换代）
  assert.equal(t.timers.size, 0, '转 hidden 撤销未决节流定时器（旧实现留着它，隐藏期照 fire）');
  t.flushTimers();
  assert.equal(t.readerState.reads, 2, '撤销后的定时器不产生读（恢复读 1 ＋ 可见即时读 1）');
  assert.equal(t.snapshots.length, 0, '撤销后的定时器不产生 snapshot');
  t.watch.dispose();
});

test('恢复可见后节流照常工作：恢复读恰一次、窗口吸收照常 arm 与 fire', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.snapshots.length = 0;                           // 清初始快照
  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);
  t.watch.invalidate('text', false);                // hidden：入队前短路，节流窗口不被隐藏期标记污染
  assert.equal(t.timers.size, 0);
  t.setVisibility('visible');
  t.watch.invalidate('visibility', false);          // 恢复可见：即时路径读
  t.flushFrames();
  t.snapshots.length = 0;                           // 只考察恢复后的节流行为
  t.watch.invalidate('text', false);                // 窗口干净：走即时路径
  t.flushFrames();
  t.snapshots.length = 0;
  t.watch.invalidate('text', false);
  t.watch.invalidate('text', false);                // 第二个被吸收 → timer
  assert.equal(t.timers.size, 1, '可见时吸收路径 arm timer');
  t.flushTimers();
  assert.ok(t.readerState.reads >= 3, '可见恢复后读恢复正常');
  assert.equal(t.snapshots.length, 1, '可见时 timer fire 送一次 snapshot');
  t.watch.dispose();
});

test('A03-02 兜底：img load（捕获相）按 structure 标记触达几何（无 mutation 布局变化）', () => {
  const t = makeWatch();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  const onImgLoad = t.doc.events.get('load');
  assert.equal(typeof onImgLoad, 'function', 'doc load 捕获监听已注册');
  const unsafeBefore = t.unsafe.length, invBefore = t.readerState.invalidations, readsBefore = t.readerState.reads;
  onImgLoad({ target: { tagName: 'IMG' } });   // 图片解码完成换尺寸：与 DOM 结构变更同通道
  t.flushFrames();
  const touched = t.unsafe.length > unsafeBefore || t.readerState.invalidations > invBefore;
  assert.ok(touched, 'IMG load 触发 structure 标记（onUnsafe 或 reader 失效）');
  assert.ok(t.readerState.reads > readsBefore || t.unsafe.length > unsafeBefore, '几何重读或 unsafe 通道触达');
  const invSnapshot = t.readerState.invalidations, unsafeSnapshot = t.unsafe.length;
  onImgLoad({ target: { tagName: 'SCRIPT' } });   // 非 IMG 的 load 不标记
  assert.equal(t.readerState.invalidations, invSnapshot, 'SCRIPT load 不触发失效');
  assert.equal(t.unsafe.length, unsafeSnapshot, 'SCRIPT load 不触发 unsafe');
  t.watch.dispose();
});

test('A03-03 ancestry 链观察带 subtree：portal 深层弹窗开合触达几何', () => {
  // MO 记录 observe 目标与选项；root.parentElement（链上节点）的观察必须带 subtree:true
  const t = makeWatch();
  const observed = [];
  const OrigMO = t.watch.MutationObserver || null;
  t.watch.dispose();
  // 重建夹具：MO 记录 observe 选项
  const seen = [];
  const doc2Events = new Map();
  const doc2 = Object.assign({ defaultView: null }, {
    addEventListener(n, fn) { doc2Events.set(n, fn); }, removeEventListener(n) { doc2Events.delete(n); },
    documentElement: { classList: { contains: () => false } }, head: {}, getElementById: () => null,
  });
  Object.defineProperty(doc2, 'visibilityState', { get: () => 'visible' });
  const win2 = { setTimeout(fn) { return 1; }, clearTimeout() {}, performance: { now: () => Date.now() },
    requestAnimationFrame(fn) { return 1; }, cancelAnimationFrame() {}, addEventListener() {}, removeEventListener() {} };
  doc2.defaultView = win2;
  const root2 = { isConnected: true, parentElement: { parentElement: null } };
  class RecMO { constructor(fn) {} observe(target, options) { seen.push({ target, options }); } disconnect() {} }
  class RecRO { constructor(fn) {} observe() {} disconnect() {} }
  const reads = { n: 0 };
  const watch2 = core.zuThemeCreateHostWatch({ document: doc2, window: win2,
    reader: { read: () => { reads.n++; return { ok: true }; }, invalidate() {} }, roots: [root2],
    MutationObserver: RecMO, ResizeObserver: RecRO,
    onUnsafe() {}, onSnapshot() {} });
  assert.equal(watch2.start(), true);
  const ancestryObservations = seen.filter((s) => s.target === root2.parentElement);
  assert.ok(ancestryObservations.length >= 1, '链上节点被观察');
  assert.ok(ancestryObservations.every((s) => s.options.subtree === true),
    '链上观察带 subtree（portal 深层弹窗开合可触达；A03-03 反例：旧实现无 subtree，弹窗挂在链上节点的孙代时零 mark）');
  watch2.dispose();
});
