'use strict';
/* 主题 Core 隐藏硬停会话级夹具（R2 W1-A05；IF-R2.0 §1／§2／§5）。
 *
 * 与 tests/helpers/theme-core-dom.cjs 的 sessionWorld 同级的更小会话桩，专为「文档隐藏后 Core 零自主
 * 唤醒」用例而设（不牵真包——包侧归 A02/A03/A04）：
 *  - window.setTimeout/clearTimeout 挂到 createThemeTestClock 的同一条时间轴：Core 定时器
 *    （aiExpire／aiTimer／envTimer／slotRetry／xferTimer／统计去抖）可拨、可清点、可断言「零登记」；
 *  - document 带 hidden／visibilityState 与 visibilitychange 派发（宿主硬停最小公共信号）；
 *  - 会话以 now: () => clock.now() 注入（4Hz 门／冷却／TTL 走测试时钟）；
 *  - advance(ms) 是唯一推时入口（IF-R2.0 §1：必须 await、串行；重入抛 clock reentry），
 *    时钟精确推进——用例断言 clock.now() − t0 === targetMs（IF-R2.0 §2 fixture 口径）；
 *  - 出站帧一律记录进 world.frames（Core 自发 postMessage 全量＝wakes.ipc 可对账）。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createThemeTestClock } = require('./snowfx-test-clock.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SESSION_FILES = ['05-theme-client.js', '05-theme-stats.js', '05-theme-session.js'];

function makeNode(tag) {
  return {
    tagName: String(tag).toLowerCase(), attrs: {}, children: [], parent: null, className: '',
    style: { cssText: '' },
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); },
    appendChild(c) { c.parent = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; return c; },
    remove() { if (this.parent) this.parent.removeChild(this); },
  };
}

/* 可见性可控的 document/window 桩。setHidden(true) 改两处读数并派发 visibilitychange（宿主信号）。 */
function createHiddenWorld(opts = {}) {
  const clock = opts.clock || createThemeTestClock();
  const docListeners = new Map();
  const document = {
    visibilityState: 'visible',
    hidden: false,
    body: makeNode('body'),
    documentElement: makeNode('html'),
    createElement: (tag) => makeNode(tag),
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
    removeEventListener(type, fn) { const l = docListeners.get(type); if (l) docListeners.set(type, l.filter((f) => f !== fn)); },
    emit(type, event) {
      const l = (docListeners.get(type) || []).slice();
      for (const fn of l) fn(Object.assign({ type }, event || {}));
      return l.length;
    },
    listenerCount(type) { return (docListeners.get(type) || []).length; },
  };
  if (opts.hasFocus !== undefined) document.hasFocus = () => opts.hasFocus === true;
  const winListeners = new Map();
  const frames = [];   /* Core→包出站帧全量（postMessage 成功投递的记录） */
  const window = {
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clearTimeout(id),
    postMessage(msg) { structuredClone(msg); frames.push(msg); },
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    removeEventListener(type, fn) { const l = winListeners.get(type); if (l) winListeners.set(type, l.filter((f) => f !== fn)); },
  };
  const receive = (data) => {
    const l = winListeners.get('message') || [];
    if (!l.length) throw new Error('session did not register a message listener');
    for (const fn of l.slice()) fn({ source: window, data: structuredClone(data) });
  };
  const setHidden = (hidden) => {
    document.hidden = hidden === true;
    document.visibilityState = hidden ? 'hidden' : 'visible';
    return document.emit('visibilitychange', {});
  };
  const drain = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
  return { clock, document, window, frames, receive, setHidden, drain, winListeners };
}

/* 真会话分片（05-theme-client／05-theme-stats／05-theme-session）跑进 vm 沙箱：
 * client／前景槽位／统计全桩，时钟与可见性可控。 */
function createHiddenSession(opts = {}) {
  const world = createHiddenWorld(opts);
  const { clock, document, window, drain } = world;
  const ctx = vm.createContext({ window, document, setTimeout, clearTimeout });
  for (const name of SESSION_FILES) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/overlay', name), 'utf8'), ctx, { filename: name });
  }

  const requests = []; const subs = []; const evtSubs = []; const statsCalls = [];
  const client = {
    current: opts.doc || { schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: 'adaptive' }, settings: {} },
    snapshot() { return this.current && JSON.parse(JSON.stringify(this.current)); },
    subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
    onEvent(fn) { evtSubs.push(fn); return () => { const i = evtSubs.indexOf(fn); if (i >= 0) evtSubs.splice(i, 1); }; },
    publish(next) { this.current = next; subs.slice().forEach((fn) => fn()); },
    emitEvent(evt) { evtSubs.slice().forEach((fn) => fn(evt)); },
    request(action, payload, done) { requests.push({ action, payload, done }); return 'r' + requests.length; },
    stats(action, batch, done) { statsCalls.push({ action, batch }); if (done) done({ ok: true, generation: 7, today: {}, total: {} }); },
    lang: () => 'zh',
    tokens: () => ({ scene: {}, color: {} }),
    loadError: () => null,
  };
  const leaseLog = { acquires: [], releases: [], revokes: [], busy: false };
  ctx.zuThemeEnvAcquire = (owner, generation, revoke) => {
    leaseLog.acquires.push({ owner, generation });
    leaseLog.revokes.push(revoke);
    if (leaseLog.busy) return { ok: false, reason: 'lease_busy' };
    return { ok: true, token: { owner, n: leaseLog.acquires.length } };
  };
  ctx.zuThemeEnvRelease = (token) => { leaseLog.releases.push(token); return true; };
  const statistics = opts.noStats ? undefined
    : { recorded: [], record(k, v) { statistics.recorded.push([k, v]); }, query(clear, done) { done({ ok: true, today: {}, total: {} }); } };
  let cryptoSeed = 0;
  const cryptoStub = { getRandomValues(b) { const s = ++cryptoSeed; for (let i = 0; i < b.length; i++) b[i] = (i * 7 + 3 + s * 13) & 0xff; return b; } };
  const sessionOpts = { client, document, window, generation: opts.generation || 1, now: () => clock.now(), crypto: cryptoStub };
  if (typeof opts.aiTtlMs === 'number') sessionOpts.aiTtlMs = opts.aiTtlMs;
  if (!opts.noStats) sessionOpts.statistics = statistics;
  const raw = ctx.zuThemeCreateSession(sessionOpts);
  const session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    drops: () => JSON.parse(JSON.stringify(raw.drops())),
    workChanged: (v) => raw.workChanged(v),
    aiUpdate: (s) => raw.aiUpdate(s),
    themeEvent: (k) => raw.themeEvent(k),
    policyChanged: () => raw.policyChanged(),
    openSettings: (el, id) => raw.openSettings(el, id),
    closeSettings: () => raw.closeSettings(),
    retry: (id) => raw.retry(id),
    dispose: () => raw.dispose(),
    raw,
  };
  /* IF-R2.0 §1 唯一推时入口：await、串行；重入抛 clock reentry。 */
  let advancing = false;
  async function advance(ms) {
    if (advancing) throw new Error('clock reentry');
    advancing = true;
    try {
      const end = clock.now() + ms;
      while (clock.now() < end) {
        clock.advanceFrame(Math.min(50, end - clock.now()));
        for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
      }
    } finally { advancing = false; }
    return clock.now();
  }
  const framesOf = (type) => world.frames.filter((f) => f.type === type);
  const framesOfInstance = (instance, type) => world.frames.filter((f) => f.type === type && f.instance === instance);
  const countsByType = () => { const out = {}; for (const f of world.frames) out[f.type] = (out[f.type] || 0) + 1; return out; };
  return {
    ctx, clock, world, client, requests, session, raw, leaseLog, statistics, statsCalls,
    advance, drain, framesOf, framesOfInstance, countsByType, cryptoStub,
    dispose: () => raw.dispose(),
  };
}

/* 装饰帧清单（IF-R2.0 §5：隐藏期不投递的 Core→包帧型）。 */
const DECO_TYPES = ['env', 'event', 'link', 'policy', 'settings', 'ui', 'statsView'];
const decoDelta = (h, before) => {
  const after = h.countsByType();
  const out = {};
  for (const t of DECO_TYPES) out[t] = (after[t] || 0) - (before[t] || 0);
  return out;
};

module.exports = { createHiddenWorld, createHiddenSession, DECO_TYPES, decoDelta, makeNode };
