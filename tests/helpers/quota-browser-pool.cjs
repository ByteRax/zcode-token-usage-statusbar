'use strict';
/* 多来源额度浏览器测试共用的单 Chrome 多隔离上下文池＋可快进混合时钟（仅测试夹具，不进生产产物）。
 * 复用 pill-theme-fixture 的 Chrome 探测 / 隔离环境 / 清理 / 传输层，不另起炉灶：
 *   - 整文件只启 1 个 headless Chrome，经 Browser 级 WebSocket 用 Target.createBrowserContext 开隔离上下文
 *     （类似隐身窗口，localStorage / 缓存互不串），每个上下文配独立 flattened sessionId 与 Emulation.setFocusEmulationEnabled，
 *     并发跑多条用例而不再启停数十个 Chrome 进程。
 *   - openPrefs 用 Page.addScriptToEvaluateOnNewDocument 在文档脚本执行前写入 localStorage（省掉空白页导航）。
 *   - 可选混合时钟（virtualClock:true）：保留真实 requestAnimationFrame / ResizeObserver / MutationObserver 与
 *     自然定时器（readyLoop、waitFor 不挂起），同时允许 advanceClock(ms) 把 Date.now / performance.now 与到期
 *     setTimeout / setInterval 快进到目标时刻，打穿固定 sleep 等待。 */
const assert = require('node:assert/strict');
const pill = require('./pill-theme-fixture.cjs');

const VIRTUAL_CLOCK_SCRIPT = `(() => {
  if (window.__zuClockInstalled) return;
  window.__zuClockInstalled = true;
  const realDateNow = Date.now.bind(Date);
  const realPerfNow = performance.now.bind(performance);
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);
  const realSetInterval = window.setInterval.bind(window);
  const realClearInterval = window.clearInterval.bind(window);
  let offset = 0;
  let nextId = 1000000;
  const timers = new Map();
  let frozenPerf = null;
  let frozenDate = null;
  const vNow = () => (frozenPerf !== null ? frozenPerf : realPerfNow()) + offset;
  Date.now = () => (frozenDate !== null ? frozenDate : realDateNow()) + offset;
  performance.now = () => (frozenPerf !== null ? frozenPerf : realPerfNow()) + offset;

  function clearAny(id) {
    const entry = timers.get(id);
    if (!entry) { realClearTimeout(id); realClearInterval(id); return; }
    entry.cancelled = true;
    timers.delete(id);
    if (entry.realId !== null) {
      realClearTimeout(entry.realId);
      entry.realId = null;
    }
  }

  function armReal(entry) {
    if (entry.cancelled) return;
    if (entry.realId !== null) {
      realClearTimeout(entry.realId);
      entry.realId = null;
    }
    const wait = Math.max(0, entry.due - vNow());
    if (entry.interval === null) {
      entry.realId = realSetTimeout(() => {
        if (entry.cancelled) return;
        entry.cancelled = true;
        timers.delete(entry.id);
        entry.fn.apply(null, entry.args);
      }, wait);
    } else {
      entry.realId = realSetTimeout(function tick() {
        if (entry.cancelled) return;
        entry.due = vNow() + entry.interval;
        entry.fn.apply(null, entry.args);
        if (!entry.cancelled) armReal(entry);
      }, wait);
    }
  }

  function schedule(fn, ms, args, isInterval) {
    if (typeof fn !== 'function') return isInterval ? realSetInterval(fn, ms, ...args) : realSetTimeout(fn, ms, ...args);
    const delay = isInterval ? Math.max(1, Number(ms) || 1) : Math.max(0, Number(ms) || 0);
    const id = nextId++;
    const entry = { id, fn, args, due: vNow() + delay, interval: isInterval ? delay : null, cancelled: false, realId: null };
    timers.set(id, entry);
    armReal(entry);
    return id;
  }

  window.setTimeout = function (fn, ms) { return schedule(fn, ms, Array.prototype.slice.call(arguments, 2), false); };
  window.clearTimeout = clearAny;
  window.setInterval = function (fn, ms) { return schedule(fn, ms, Array.prototype.slice.call(arguments, 2), true); };
  window.clearInterval = clearAny;

  window.__zuAdvanceClock = function (ms, maxFires = 2000) {
    const step = Math.max(0, Number(ms) || 0);
    const target = vNow() + step;
    let fires = 0;
    const touched = new Set();
    while (fires < maxFires) {
      let best = null;
      for (const entry of timers.values()) {
        if (entry.cancelled || entry.due > target) continue;
        if (!best || entry.due < best.due || (entry.due === best.due && entry.id < best.id)) best = entry;
      }
      if (!best) break;
      const cur = vNow();
      if (best.due > cur) offset += best.due - cur;
      if (best.realId !== null) {
        realClearTimeout(best.realId);
        best.realId = null;
      }
      if (best.interval === null) {
        best.cancelled = true;
        timers.delete(best.id);
      } else {
        best.due += best.interval;
        touched.add(best);
      }
      fires++;
      try { best.fn.apply(null, best.args); } catch (e) { realSetTimeout(() => { throw e; }, 0); }
    }
    const cur = vNow();
    if (target > cur) offset += target - cur;
    for (const entry of touched) if (!entry.cancelled) armReal(entry);
    return fires;
  };
  window.__zuClockFreeze = function (on) {
    if (on && frozenPerf === null) {
      frozenPerf = realPerfNow();
      frozenDate = realDateNow();
    } else if (!on && frozenPerf !== null) {
      frozenPerf = null;
      frozenDate = null;
    }
    return frozenPerf !== null;
  };
  window.__zuClockOffset = () => offset;
})();`;

function createBrowserPool(opts = {}) {
  let starting = null;
  let browserSocket = null;
  let browserTransport = null;
  let pageCleanup = [];
  let rootPage = null;

  async function ensureBrowser() {
    if (starting) return starting;
    starting = (async () => {
      const cleanups = [];
      const fakeT = { after: fn => cleanups.push(fn) };
      try {
        rootPage = await pill.startBrowser(fakeT);
        pageCleanup = cleanups;
        const ver = await pill.getJson(rootPage.port, '/json/version');
        browserSocket = new WebSocket(ver.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          browserSocket.addEventListener('open', resolve, { once: true });
          browserSocket.addEventListener('error', reject, { once: true });
        });
        browserTransport = pill.createCdpTransport(browserSocket);
        return { rootPage, call: browserTransport.call };
      } catch (err) {
        if (browserSocket && browserSocket.readyState < 2) browserSocket.close();
        for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => {});
        pageCleanup = [];
        browserSocket = null;
        browserTransport = null;
        rootPage = null;
        starting = null;
        throw err;
      }
    })();
    return starting;
  }

  async function acquire(t, pageOpts = {}) {
    const { call: rootCall } = await ensureBrowser();
    const useClock = pageOpts.virtualClock !== undefined ? !!pageOpts.virtualClock : !!opts.virtualClock;
    const { browserContextId } = await rootCall('Target.createBrowserContext', { disposeOnDetach: true });
    let targetId = null;
    let sessionId = null;
    let closed = false;
    let initScriptId = null;
    async function close() {
      if (closed) return;
      closed = true;
      if (targetId) await rootCall('Target.closeTarget', { targetId }).catch(() => {});
      await rootCall('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
    if (t && typeof t.after === 'function') t.after(close);
    try {
      ({ targetId } = await rootCall('Target.createTarget', { url: 'about:blank', browserContextId }));
      ({ sessionId } = await rootCall('Target.attachToTarget', { targetId, flatten: true }));
      const call = (method, params = {}) => rootCall(method, params, sessionId);
      async function evaluate(expression) {
        const out = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
        return out.result.value;
      }
      async function waitFor(expression, message, budget = 160) {
        for (let i = 0; i < budget; i++) {
          if (await evaluate(expression)) return;
          await pill.delay(50);
        }
        assert.fail(message || 'timed out waiting for ' + expression);
      }
      async function setInitPrefs(prefs, targetPrefix) {
        if (initScriptId) {
          await call('Page.removeScriptToEvaluateOnNewDocument', { identifier: initScriptId }).catch(() => {});
          initScriptId = null;
        }
        const prefixLit = JSON.stringify(String(targetPrefix || '').split('?')[0].split('#')[0]);
        const setters = Object.entries(prefs || {})
          .map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(String(v))});`)
          .join(' ');
        const source = `(() => { if (location.href.split('?')[0].split('#')[0] !== ${prefixLit}) return; try { localStorage.clear(); ${setters} } catch (e) {} })();`;
        const res = await call('Page.addScriptToEvaluateOnNewDocument', { source });
        initScriptId = res.identifier;
      }
      async function advanceClock(ms, maxFires = 2000) {
        if (!useClock) { await pill.delay(ms); return 0; }
        return evaluate(`window.__zuAdvanceClock ? window.__zuAdvanceClock(${Number(ms) || 0}, ${Number(maxFires) || 2000}) : 0`);
      }
      await call('Page.enable');
      await call('Runtime.enable');
      await call('Network.enable');
      await call('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
      await call('Emulation.setFocusEmulationEnabled', { enabled: true });
      if (useClock) {
        await call('Page.addScriptToEvaluateOnNewDocument', { source: VIRTUAL_CLOCK_SCRIPT });
      }
      return { call, evaluate, waitFor, setInitPrefs, advanceClock, virtualClock: useClock, url: rootPage.url, close, sessionId };
    } catch (err) {
      await close();
      throw err;
    }
  }

  async function closeAll() {
    if (browserSocket && browserSocket.readyState < 2) browserSocket.close();
    const fns = pageCleanup.splice(0).reverse();
    for (const fn of fns) await fn();
    starting = null;
    browserSocket = null;
    browserTransport = null;
    rootPage = null;
  }

  return { acquire, closeAll };
}

module.exports = { createBrowserPool, VIRTUAL_CLOCK_SCRIPT };
