'use strict';
/* SnowFX 5.2 R4.2 · 资源台账（测试侧，装进 theme-pack-load 的迷你 DOM）：按浏览器事件语义给 document／window／元素上的监听、
 * MutationObserver／ResizeObserver 与画布记账（rAF 与定时器的计数由 snowfx-test-clock 提供，汇总时并入）。
 *
 * 监听身份＝(target, type, callback, capture)：
 *   - 同一身份重复注册：requests＋1、duplicateRequests＋1，不新增活跃资源（浏览器语义：重复注册被忽略）；
 *   - 移除没登记过的身份：removeRequests＋1、invalidRemoves＋1，活跃数不动——不用 Math.max(0, active−1) 掩盖错误释放或重复释放；
 *   - capture 不同＝不同身份；同一函数绑不同事件／不同目标＝不同资源；
 *   - once 监听触发后自动移除（autoRemoved）；带 AbortSignal 的监听在 abort 时自动移除；对象形式监听（handleEvent）按对象身份计；
 *   - 活跃数、峰值（peak）按身份集合的规模计。
 * Observer：created／disconnected／repeatedDisconnect（已断开再断开，浏览器里无害但说明释放路径重复了）／observe／unobserve。
 * 画布：createElement('canvas') 计 created，remove() 计 removed。 */

function createResourceLedger() {
  const listeners = new Map();          /* key → { target, type, fn, capture, once, signal, abort } */
  const targetIds = new WeakMap(), callbackIds = new WeakMap();
  let nextId = 1;
  const stats = {
    listeners: { requests: 0, adds: 0, duplicateRequests: 0, removeRequests: 0, removes: 0, invalidRemoves: 0, autoRemoved: 0, peak: 0, byType: Object.create(null) },
    observers: { created: 0, disconnected: 0, repeatedDisconnect: 0, observe: 0, unobserve: 0 },
    canvases: { created: 0, removed: 0 },
  };
  const observers = new Set();          /* 活着的 observer 实例 */
  const canvases = new Set();
  function id(map, value) { let v = map.get(value); if (v === undefined) { v = nextId++; map.set(value, v); } return v; }
  function normalize(opts) {
    if (opts && typeof opts === 'object') return { capture: opts.capture === true, once: opts.once === true, signal: opts.signal || null };
    return { capture: opts === true, once: false, signal: null };
  }
  function key(target, type, fn, capture) { return id(targetIds, target) + '|' + type + '|' + (capture ? 1 : 0) + '|' + id(callbackIds, fn); }
  function listen(target, type, fn, opts) {
    const s = stats.listeners;
    s.requests++;
    if (fn === null || fn === undefined) return;
    const o = normalize(opts), k = key(target, type, fn, o.capture);
    if (listeners.has(k)) { s.duplicateRequests++; return; }
    const entry = { target, type, fn, capture: o.capture, once: o.once, signal: o.signal, abort: null };
    if (o.signal && typeof o.signal.addEventListener === 'function') {
      entry.abort = function () { if (listeners.delete(k)) { s.autoRemoved++; s.removes++; if (o.signal.removeEventListener) o.signal.removeEventListener('abort', entry.abort); } };
      try { o.signal.addEventListener('abort', entry.abort); } catch (e) { entry.abort = null; }
    }
    listeners.set(k, entry);
    s.adds++;
    s.byType[type] = (s.byType[type] || 0) + 1;
    if (listeners.size > s.peak) s.peak = listeners.size;
  }
  function unlisten(target, type, fn, opts) {
    const s = stats.listeners;
    s.removeRequests++;
    if (fn === null || fn === undefined) return false;
    const k = key(target, type, fn, normalize(opts).capture), entry = listeners.get(k);
    if (!entry) { s.invalidRemoves++; return false; }
    listeners.delete(k);
    s.removes++;
    if (entry.abort && entry.signal && entry.signal.removeEventListener) entry.signal.removeEventListener('abort', entry.abort);
    return true;
  }
  /* 派发：该目标该类型的全部监听（捕获与非捕获，登记先后）各调一次；once 触发后自动移除。返回调用数。 */
  function dispatch(target, type, event) {
    let calls = 0;
    const tid = targetIds.get(target);
    if (tid === undefined) return 0;
    for (const [k, entry] of [...listeners.entries()]) {
      if (entry.target !== target || entry.type !== type) continue;
      calls++;
      if (entry.once) { listeners.delete(k); stats.listeners.autoRemoved++; }
      if (typeof entry.fn === 'function') entry.fn.call(target, event);
      else if (entry.fn && typeof entry.fn.handleEvent === 'function') entry.fn.handleEvent(event);
    }
    return calls;
  }
  function listenersFor(target, type, capture) {
    return [...listeners.values()].filter((e) => e.target === target && e.type === type && e.capture === !!capture);
  }
  function observerCreated() { stats.observers.created++; }
  function observerConnected(instance) { observers.add(instance); }
  function observerDisconnected(instance) { stats.observers.disconnected++; observers.delete(instance); }
  function canvasCreated(canvas) {
    stats.canvases.created++;
    canvases.add(canvas);
    const remove = canvas.remove;
    canvas.remove = function () { if (canvases.delete(canvas)) stats.canvases.removed++; return remove.apply(this, arguments); };
  }
  function summary(clock) {
    const s = stats.listeners;
    return {
      listeners: { requests: s.requests, adds: s.adds, duplicateRequests: s.duplicateRequests, removeRequests: s.removeRequests, removes: s.removes,
        invalidRemoves: s.invalidRemoves, autoRemoved: s.autoRemoved, active: listeners.size, peak: s.peak, byType: Object.assign({}, s.byType) },
      observers: Object.assign({}, stats.observers, { active: observers.size }),
      canvases: Object.assign({}, stats.canvases, { live: canvases.size }),
      raf: clock ? { scheduled: clock.stats.callbacksRun + clock.stats.callbacksCancelled + clock.pendingFrames, executed: clock.stats.callbacksRun, cancelled: clock.stats.callbacksCancelled, pending: clock.pendingFrames, peak: clock.peakPending } : null,
      timers: clock ? { set: clock.stats.timersSet, fired: clock.stats.timersRun, cleared: clock.stats.timersCleared, pending: clock.pendingTimers } : null,
    };
  }
  return { listen, unlisten, dispatch, listenersFor, observerCreated, observerConnected, observerDisconnected, canvasCreated,
    get listeners() { return listeners; }, get observers() { return observers; }, get canvases() { return canvases; }, stats,
    summary };
}

module.exports = { createResourceLedger };
