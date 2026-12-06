'use strict';
/* tests/helpers/assets-view-harness.cjs —— 会话资源中心视图页的离线夹具。
 * 取产物页的 <script> 段在 vm 里跑，配 assets-view-dom.cjs 的 DOM 桩、假时钟与假的 window.zcode。
 * 页面内部模块都在 IIFE 闭包里，产物不暴露任何调试钩子：夹具在载入前把启动分片末尾的
 * `saBoot.start();` 改写成「先导出模块对象、再启动」，测试经 view.mods 读状态、打桩。
 * 假的宿主桥按真机形状回包（MCP 调用结果：structuredContent + 文本 content），isError / 畸形应答可由用例指定。 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const assert = require('node:assert/strict');
const nodeTest = require('node:test');

const { makeDocument } = require('./assets-view-dom.cjs');

const PAGE_PATH = path.join(__dirname, '..', '..', 'plugins', 'zcode-token-usage-statusbar', 'extension-view-assets.js');
const STATE_URI = 'ui://zusage/session-assets/state';
const BOOT_TAIL = '    saBoot.start();\n  })();\n';
const MODULES = ['saStore', 'saActions', 'saShell', 'saSkeleton', 'saItems', 'saDetail', 'saThumbs', 'saLightbox', 'saApi', 'saUtil', 'saFilters', 'saI18n', 'saBoot'];

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
/* 每个用例限时：假时钟下「永不回包」是合法夹具，没有时限的话一个漏结算的 Promise 会让整个文件挂死 */
const test = (name, fn) => nodeTest(name, { timeout: 20000 }, fn);

/* ---------- 合成数据（形状照 specs/session-assets.md §7 与界面分册 §4，各测试文件共用）---------- */
const T0 = 1760000000000;
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
function snap(overrides) {
  return Object.assign({
    status: 'ready',
    scope: { kind: 'project', label: 'demo-project', sessions: 6, membersComplete: true },
    generation: 7,
    capabilities: { actions: false, preview: true, manualScope: true },
    entry: { contextMenu: true },
    progress: { state: 'complete', doneSessions: 6, totalSessions: 6, discoveredAssets: 3 },
    counts: { assets: 3, byType: { doc: 3 }, byAvailability: { available: 3 } },
  }, overrides || {});
}
function asset(index, overrides) {
  return Object.assign({
    assetId: 'a' + index, type: 'doc', name: 'notes-' + index + '.md', storageKind: 'local', source: 'upload',
    integrity: 'saved', availability: 'available', firstSeenAt: T0 + index, lastSeenAt: T0 + index,
    referenceCount: 1, hasContent: true, mime: 'text/markdown', sizeBytes: 1000 + index,
    sessionId: 's1', sessionTitle: 'Session One',
  }, overrides || {});
}
function assets(count, overrides) {
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(asset(i, overrides));
  return out;
}
function page(items, nextCursor, overrides) {
  return Object.assign({
    generation: 7, items, nextCursor: nextCursor || null, filteredCount: items.length,
    counts: { assets: items.length, byType: { doc: items.length }, byAvailability: { available: items.length } },
    complete: true, progress: { state: 'complete' }, revision: 1,
  }, overrides || {});
}
const NO_SESSIONS = { items: [], complete: true, nextCursor: null };
function readyTools(items) {
  return {
    assets_snapshot: () => snap(),
    assets_list: () => page(items || assets(3)),
    assets_sessions: () => NO_SESSIONS,
  };
}
/* ---------- 小工具 ---------- */
async function boot(tools, opts) {
  const view = loadView(Object.assign({ tools }, opts || {}));
  await flush();
  return view;
}
function callsOf(view, name) {
  return view.calls.filter((call) => call.name === name);
}
function lastCall(view, name) {
  const list = callsOf(view, name);
  return list.length ? list[list.length - 1] : null;
}
function overlayActions(view) {
  const box = view.el('sa-overlay');
  const actions = box.children[box.children.length - 1];
  assert.ok(actions.classList.contains('sa-overlay-actions'), '状态层最后一个节点是动作区');
  return actions.children.map((node) => node.getAttribute('data-sa-action'));
}
function setViewport(view, width) {
  view.doc.getElementById('sa-app').setGeometry({ clientWidth: width });
  view.viewport(width, 743);
}

/* 假时钟：setTimeout 登记到期时刻，advance(ms) 按到期顺序执行；不真等 */
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const clock = {
    setTimeout(fn, ms) {
      seq += 1;
      timers.set(seq, { at: now + Math.max(0, Number(ms) || 0), fn });
      return seq;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) { if (t.at <= target && (!next || t.at < next.t.at || (t.at === next.t.at && id < next.id))) next = { id, t }; }
        if (!next) break;
        timers.delete(next.id);
        now = next.t.at;
        next.t.fn();
      }
      now = target;
    },
    pending() { return timers.size; },
    now() { return now; },
  };
  return clock;
}

function pageSource() {
  return fs.readFileSync(PAGE_PATH, 'utf8');
}

function extractScript(src) {
  const m = src.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('assets-view-harness: 产物页里找不到 <script> 段');
  return m[1];
}

/* 载入视图页。opts: { theme, locale, styles, tools, width, height, bridge: false, noBoot: true, decode } */
function loadView(opts = {}) {
  const src = pageSource();
  let script = extractScript(src);
  if (script.split(BOOT_TAIL).length !== 2) throw new Error('assets-view-harness: 启动分片末尾的锚点不是恰好一处');
  const exportsCode = '    window.__sa = { ' + MODULES.join(', ') + ' };\n';
  script = script.replace(BOOT_TAIL, opts.noBoot ? '    window.__sa = { ' + MODULES.join(', ') + ' };\n  })();\n' : exportsCode + BOOT_TAIL);

  const doc = makeDocument();
  const clock = makeClock();
  const calls = [];
  const logs = [];
  const urls = { created: 0, revoked: 0, live: new Set() };
  const subs = { context: [], resource: [], resourceSubs: [] };
  const observers = [];
  const tools = Object.assign({}, opts.tools || {});
  let hostContext = Object.assign({ theme: opts.theme === undefined ? 'dark' : opts.theme, locale: opts.locale === undefined ? 'zh-CN' : opts.locale },
    opts.styles ? { styles: { variables: opts.styles } } : {});
  let ready = opts.ready === undefined ? Promise.resolve() : opts.ready;

  const window = {
    innerWidth: opts.width || 415,
    innerHeight: opts.height || 743,
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { const a = this.listeners[type] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
  };
  const zcode = {
    // 真机的桥上这是活的取值器，订阅回调不带参数（宿主 aliasRuntime 的 notify 只逐个调用 listener）
    get hostContext() { return hostContext; },
    ready: () => ready,
    subscribe(fn) { subs.context.push(fn); return () => { const i = subs.context.indexOf(fn); if (i >= 0) subs.context.splice(i, 1); }; },
    onResourceUpdated(fn) { subs.resource.push(fn); return () => { const i = subs.resource.indexOf(fn); if (i >= 0) subs.resource.splice(i, 1); }; },
    subscribeResource(uri) { subs.resourceSubs.push(uri); return Promise.resolve(); },
    callTool(name, input) {
      const record = { name, input: plain(input) };
      calls.push(record);
      const tool = tools[name];
      let out;
      try {
        out = typeof tool === 'function' ? tool(plain(input), record) : tool;
      } catch (e) {
        out = { __throw: e };
      }
      return Promise.resolve(out).then((data) => {
        if (data && data.__throw) return { isError: true, content: [{ type: 'text', text: String(data.__throw && data.__throw.message) }] };
        if (data && data.__raw) return data.__raw;
        return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
      });
    },
  };
  if (opts.bridge !== false) window.zcode = zcode;

  const canvas = { toBlobCalls: [] };
  const decode = Object.assign({ blobSize: 24 * 1024, width: 640, height: 400 }, opts.decode || {});
  class FakeImage {
    constructor() { this.geo = {}; }
    set src(value) {
      this._src = value;
      queueMicrotask(() => {
        if (decode.imageFail) { if (this.onerror) this.onerror(); return; }   // 解不开的图：与真机同走 onerror
        this.naturalWidth = decode.width;
        this.naturalHeight = decode.height;
        if (this.onload) this.onload();
      });
    }
    get src() { return this._src; }
  }
  const created = { canvas: 0 };
  const baseCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    if (tag === 'canvas') {
      created.canvas += 1;
      const node = baseCreate(tag);
      node.getContext = () => ({ drawImage: (image, x, y, w, h) => { canvas.lastDraw = { x, y, w, h }; } });
      node.toBlob = (cb, type, quality) => { canvas.toBlobCalls.push({ type, quality, width: node.width, height: node.height }); cb({ size: decode.blobSize, type }); };
      return node;
    }
    return baseCreate(tag);
  };
  const blobFor = new Map();
  class FakeResizeObserver { constructor(fn) { this.fn = fn; observers.push(this); } observe() { this.observing = true; } disconnect() { this.observing = false; } }
  class FakeIntersectionObserver { observe() {} disconnect() {} }

  const navigator = { clipboard: { writeText: (text) => { navigator.clipboard.lastText = text; return decode.clipboardFail ? Promise.reject(new Error('denied')) : Promise.resolve(); } } };
  const sandbox = {
    window, document: doc, navigator, console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    requestAnimationFrame: (fn) => clock.setTimeout(fn, 16),
    ResizeObserver: FakeResizeObserver, IntersectionObserver: FakeIntersectionObserver,
    URL: { createObjectURL(blob) { urls.created += 1; const url = 'blob:mock-' + urls.created; blobFor.set(url, blob); urls.live.add(url); return url; },
      revokeObjectURL(url) { urls.revoked += 1; urls.live.delete(url); blobFor.delete(url); } },
    /* 照浏览器的 atob：先去掉 ASCII 空白，之后长度不是 4 的倍数、或出现字母表之外的字符，就抛 InvalidCharacterError。
     * Node 的 Buffer.from(s, 'base64') 对坏字符是宽容的，直接用它测不到「工具回包的 base64 不合法」这条路 */
    atob: (s) => {
      const text = String(s).replace(/[\t\n\f\r ]/g, '');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) {
        throw new DOMException('The string to be decoded is not correctly encoded.', 'InvalidCharacterError');
      }
      return Buffer.from(text, 'base64').toString('binary');
    },
    Blob, Image: FakeImage,
    /* decode.noBitmap：宿主没有 createImageBitmap（页面退回 Image 加对象地址）；decode.bitmapFail：字节解不开——
     * Chromium 的 createImageBitmap 这时拒绝的是 DOMException（InvalidStateError），不是字符串错误码。
     * 从已加载的 <img> 铸（预览的解码探针；decode.imageBlank = 文件头完好、数据坏：真机上 <img> 派发的是 load，位图照样拒绝）
     * 另看 decode.imageBlank；decode.bitmapGate(source) 给出时，这一次铸位图由用例决定何时结算 */
    createImageBitmap: (opts.decode || {}).noBitmap ? undefined : (source) => {
      const fromImage = !!(source && source.tagName === 'IMG');
      if (fromImage && typeof decode.bitmapGate === 'function') return decode.bitmapGate(source);
      const bad = fromImage ? !!decode.imageBlank : !!decode.bitmapFail;
      return bad
        ? Promise.reject(new DOMException('The source image could not be decoded.', 'InvalidStateError'))
        : Promise.resolve({ width: decode.width, height: decode.height, closed: false, close() { this.closed = true; } });
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'extension-view-assets.js' });

  const mods = window.__sa;
  const scroll = () => doc.getElementById('sa-scroll');
  const view = {
    doc, window, mods, calls, logs, urls, subs, observers, canvas, created, zcode, clock,
    get hostContext() { return hostContext; },
    plain, flush,
    el: (id) => doc.getElementById(id),
    q: (sel) => doc.body.querySelector(sel),
    qa: (sel) => doc.body.querySelectorAll(sel),
    state: () => plain(mods.saStore.state),
    text: () => doc.body.textContent,
    tool: (name, fn) => { tools[name] = fn; },
    /* 几何：滚动容器的视口尺寸与内容高 */
    viewport(width, height) { scroll().setGeometry({ clientWidth: width, clientHeight: height }); mods.saActions.updateWidth(); },
    contentHeight(height) { scroll().setGeometry({ scrollHeight: height }); },
    scrollTo(top) { scroll().scrollTop = top; scroll().fire('scroll', {}); },
    /* 事件：在给定节点（或选择器）上派发并冒泡 */
    node: (target) => (typeof target === 'string' ? doc.body.querySelector(target) : target),
    click: (target, extra) => view.node(target).fire('click', Object.assign({ clientX: 5, clientY: 5 }, extra || {})),
    dblclick: (target) => view.node(target).fire('dblclick', {}),
    key: (target, key, extra) => view.node(target).fire('keydown', Object.assign({ key }, extra || {})),
    input: (target, value) => { const node = view.node(target); node.value = value; return node.fire('input', {}); },
    change: (target, value) => { const node = view.node(target); if (node.type === 'checkbox') node.checked = !!value; else node.value = value; return node.fire('change', {}); },
    /* 宿主侧动作 */
    notify: (uri) => { subs.resource.slice().forEach((fn) => fn(uri === undefined ? STATE_URI : uri)); },
    setContext: (ctx) => { Object.assign(hostContext, ctx); subs.context.slice().forEach((fn) => fn()); },
    poke: () => { subs.context.slice().forEach((fn) => fn()); },   // 宿主对与主题无关的事件也走同一个回调
    dropContext: () => { hostContext = null; },                    // 握手前 / 上下文暂时拿不到
    advance: (ms) => clock.advance(ms),
    /* 窗口重新获得焦点（文件动作等待的兜底触发之一）；可见性变化直接改 document.visibilityState 再派发 */
    fireWindow: (type) => { (window.listeners[type] || []).slice().forEach((fn) => fn({ type })); },
    visible: (state) => { doc.visibilityState = state; doc.fire('visibilitychange', {}); },
    mounted: () => Object.keys(mods.saItems.mounted).map((k) => mods.saItems.mounted[k]),
    dispose: () => mods.saBoot.dispose(),
  };
  return view;
}

module.exports = {
  loadView, flush, plain, pageSource, extractScript, STATE_URI, PAGE_PATH, test,
  T0, PNG_1X1, snap, asset, assets, page, NO_SESSIONS, readyTools, boot, callsOf, lastCall, overlayActions, setViewport,
};
