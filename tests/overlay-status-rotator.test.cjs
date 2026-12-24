const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const test = require('node:test');
const { readOverlaySource, readOverlayPart, getNamedSlice, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const ROOT = path.resolve(__dirname, '..');
const source = readOverlaySource();
const rotatorSlice = getNamedSlice('statusRotator');
// 词包纯数据已拆分至独立分片（拼接产物中位于 statusRotator 切片起点之前），测试环境须显式载入
const packDataSlice = readOverlayPart('04-rotator-builtin-packs.js');
// 实例生命周期协调器（05 末尾，位于 statusRotator 切片之外）：规则 30 要求它与轮播开关无关地常驻
const coordinatorBlock = getNamedSlice('coordinatorBlock');
const sha256 = s => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
/* 规则 30 瘦身后不再随插件分发的 15 个内置词包 id（归档顺序即 docs/rotator-packs/extra-packs.json 的顺序） */
const RETIRED_PACK_IDS = ['chairman-mao', 'reverse-proxy', 'deepseek', 'western-ai', 'china-ai', 'sysadmin', 'math-physics', 'slacking', 'internet-memes', 'daily', 'community', 'ads', 'star-ask', 'star-route', 'programming-pearls'];

function makeFakeElement(tag = 'div') {
  const attrs = {};
  const classes = new Set();
  const children = [];
  const styleProps = {};
  const listeners = {};
  let innerHTMLVal = '';
  let textContentVal = '';

  const el = {
    tagName: String(tag).toUpperCase(),
    parentElement: null,
    isConnected: true,
    checked: false,
    hidden: false,
    value: '',
    title: '',
    style: new Proxy(styleProps, {
      get(target, prop) {
        if (prop === 'setProperty') return (k, v) => { target[k] = v; };
        return target[prop] || '';
      },
      set(target, prop, val) {
        target[prop] = String(val);
        return true;
      }
    }),
    classList: {
      add: (...list) => list.forEach(c => c && classes.add(c)),
      remove: (...list) => list.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      }
    },
    get className() { return Array.from(classes).join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    get textContent() { return textContentVal; },
    set textContent(v) { textContentVal = String(v == null ? '' : v); },
    get innerHTML() { return innerHTMLVal; },
    set innerHTML(v) {
      innerHTMLVal = String(v == null ? '' : v);
      children.length = 0;
      if (innerHTMLVal.includes('zu-whale-tail')) {
        const svg = makeFakeElement('svg');
        svg.className = 'zu-whale-tail';
        const vb = /viewBox="([^"]*)"/.exec(innerHTMLVal);
        if (vb) svg.setAttribute('viewBox', vb[1]);
        const pathEl = makeFakeElement('path');
        const m = /<path d="([^"]*)"/.exec(innerHTMLVal);
        if (m) pathEl.setAttribute('d', m[1]);
        svg.appendChild(pathEl);
        if (el.classList.contains('zu-whale-tail-wrap')) {
          el.appendChild(svg);
        } else {
          const wrap = makeFakeElement('span');
          wrap.className = 'zu-whale-tail-wrap';
          wrap.appendChild(svg);
          el.appendChild(wrap);
        }
      }
      if (innerHTMLVal.includes('zu-rotator-active-label')) {
        const re = /<span class="([^"]*zu-rotator-active-label[^"]*)">([^<]*)<\/span>/g;
        let m2;
        while ((m2 = re.exec(innerHTMLVal))) {
          const lbl = makeFakeElement('span');
          lbl.className = m2[1];
          lbl.textContent = m2[2];
          el.appendChild(lbl);
        }
      }
    },
    get firstChild() { return children[0] || null; },
    children,
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(child) {
      if (!child) return null;
      if (child.parentElement) {
        const oldIdx = child.parentElement.children.indexOf(child);
        if (oldIdx >= 0) child.parentElement.children.splice(oldIdx, 1);
      }
      child.parentElement = el;
      child.isConnected = true;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return null;
      if (child.parentElement) {
        const oldIdx = child.parentElement.children.indexOf(child);
        if (oldIdx >= 0) child.parentElement.children.splice(oldIdx, 1);
      }
      child.parentElement = el;
      child.isConnected = true;
      const idx = children.indexOf(ref);
      if (idx >= 0) children.splice(idx, 0, child);
      else children.unshift(child);
      return child;
    },
    /* v347 附加时长 span 的判位（nextElementSibling）与插入（insertAdjacentElement）走真实兄弟序 */
    get nextElementSibling() {
      const p = el.parentElement;
      if (!p) return null;
      const idx = p.children.indexOf(el);
      if (idx < 0) return null;
      return p.children[idx + 1] || null;
    },
    insertAdjacentElement(pos, node) {
      if (!node) return null;
      const p = el.parentElement;
      if (!p) return null;
      if (node.parentElement) {
        const oldIdx = node.parentElement.children.indexOf(node);
        if (oldIdx >= 0) node.parentElement.children.splice(oldIdx, 1);
      }
      const idx = p.children.indexOf(el);
      if (idx >= 0) p.children.splice(idx + 1, 0, node);
      else p.children.push(node);
      node.parentElement = p;
      node.isConnected = true;
      return node;
    },
    remove() {
      el.isConnected = false;
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
      }
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (sel.startsWith('.') && cur.classList && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    dispatchEvent(type, ev = {}) {
      (listeners[type] || []).forEach(fn => fn(ev));
    },
    getBoundingClientRect() { return { width: 200, height: 100, top: 0, left: 0 }; },
    querySelectorAll(sel) {
      if (activeQueryLog) activeQueryLog.push(String(sel));
      return runQsa(el, sel);
    },
    querySelector(sel) {
      if (activeQueryLog) activeQueryLog.push(String(sel));
      return runQsa(el, sel)[0] || null;
    }
  };
  return el;
}
/* 夹具元素的选择器匹配（不带流水记录）：文档级桩直接调它，避免 body 元素方法把同一选择器记两遍 */
function runQsa(el, sel) {
    const out = [];
      function matchOne(node, s) {
        s = s.trim();
        if (s === 'path') return node.tagName === 'PATH';
        if (s === 'span.grid') return node.tagName === 'SPAN' && node.classList.contains('grid');
        if (s === 'span.animated-gradient-text') return node.tagName === 'SPAN' && node.classList.contains('animated-gradient-text');   // 宿主 3.18.0 新 label
        if (s === '[data-chat-loading-icon]') return node.hasAttribute('data-chat-loading-icon');   // 宿主 3.18.0 新 spinner 图标位
        if (s === 'svg.ico') return node.tagName === 'SVG' && node.classList.contains('ico');
        if (s === '.zu-whale-tail path') return node.tagName === 'PATH';
        if (s === '.zusage-root .zu-main') return node.classList.contains('zu-main');
        if (s === '[data-testid="chat-loading"]') return node.getAttribute('data-testid') === 'chat-loading';
        if (s === '[data-zusage-rotator-slot]') return node.hasAttribute('data-zusage-rotator-slot');
        if (s.startsWith('.')) return node.classList.contains(s.slice(1));
        const attr = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(s);
        if (attr) { const v = node.getAttribute(attr[1]); return attr[2] === undefined ? v != null : v === attr[2]; }   // 通用属性选择器（v524 扩展词包原地刷新用例）
        return false;
      }
      const selectors = String(sel).split(',');
      function walk(node) {
        for (const c of node.children) {
          if (selectors.some(s => matchOne(c, s))) out.push(c);
          walk(c);
        }
      }
      walk(el);
      return out;
}

function makeRotatorEnv(lang = 'zh', savedCfg = null, legacyCfg = null, hooks = {}) {
  const storage = {};
  if (savedCfg) storage['zusage3.rotator2'] = JSON.stringify(savedCfg);
  if (legacyCfg) storage['zusage3.rotator'] = JSON.stringify(legacyCfg);   // 求值前预置，loadRotatorConfig 真实读到
  const body = makeFakeElement('body');
  const docEl = makeFakeElement('html');
  docEl.classList.add('dark');

  let NOW = 1700000000000;
  class FakeDate extends Date {
    constructor(...args) { super(args.length === 0 ? NOW : args[0]); }
    static now() { return NOW; }
  }

  /* 规则 30 观测面（求值前就位，启动引导那一次清理也要计入）：
   * - queryLog：document 级与元素级全部 querySelector(All) 的选择器流水；
   * - observers：MutationObserver 构造计数；
   * - visCalls：经 createVisibleInterval 登记的周期（规则 21 契约桩：记录后委托同一张定时器表，
   *   返回原生 id，调用点照旧 clearInterval）。 */
  const queryLog = [];
  const observers = [];
  const visCalls = [];
  activeQueryLog = queryLog;

  const docListeners = new Map();
  const document = {
    title: 'ZCode Host Title',
    hidden: false,
    body,
    documentElement: docEl,
    createElement: tag => makeFakeElement(tag),
    querySelectorAll: sel => { queryLog.push(String(sel)); return runQsa(body, sel); },
    querySelector: sel => { queryLog.push(String(sel)); return runQsa(body, sel)[0] || null; },
    addEventListener(type, fn, capture) {
      const key = capture ? 'cap:' + type : type;
      (docListeners.get(key) || docListeners.set(key, []).get(key)).push(fn);
    },
    removeEventListener(type, fn, capture) {
      const list = docListeners.get(capture ? 'cap:' + type : type);
      if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
    },
    dispatchDocument(type, ev, capture) {
      (docListeners.get(capture ? 'cap:' + type : type) || []).forEach(fn => fn(ev));
    }
  };
  const window = {
    innerWidth: 1280,
    innerHeight: 800
  };
  const state = { lang, data: { session: { model: 'DeepSeek-V3' } } };
  const instances = [];
  const timers = new Map();
  let tid = 0;
  const ctx = vm.createContext({
    window,
    document,
    navigator: { clipboard: { writeText: () => {} } },
    state,
    instances,
    FATAL: {},
    L: (zh, en) => (state.lang === 'en' ? en : zh),
    ls: (k, d) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : d),
    lsSet: (k, v) => { storage[k] = String(v); },
    stale: () => false,
    zuToolVerb: name => (name === 'Bash' ? '执行命令' : name),
    setInterval: (fn, ms) => { timers.set(++tid, { fn, ms, interval: true }); return tid; },
    clearInterval: n => timers.delete(n),
    setTimeout: (fn, ms) => { timers.set(++tid, { fn, ms, interval: false }); return tid; },
    clearTimeout: n => timers.delete(n),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); }
      observe() { this.connected = true; }
      disconnect() { this.connected = false; }
    },
    Date: FakeDate, Math, JSON, Number, String, Array, Object, RegExp, Infinity, isFinite, parseInt, parseFloat
  });
  if (!hooks.noCreateVisibleInterval) {
    ctx.createVisibleInterval = (fn, ms) => { visCalls.push(ms); return ctx.setInterval(fn, ms); };
  }
  if (hooks.beforeEval) hooks.beforeEval({ body, document, storage, ctx });
  vm.runInContext(packDataSlice, ctx);
  Object.assign(ctx, { URL, mobileMode: false });
  vm.runInContext(sliceOverlay('  function openHelpUrl(', '  function openProjFolder(') + rotatorSlice, ctx);
  return {
    ctx, window, document, body, storage, state, instances, timers, queryLog, observers, visCalls,
    advanceNow: ms => { NOW += ms; },
    now: () => NOW
  };
}

/* 最近一次 makeRotatorEnv 的选择器流水：夹具元素的 querySelector(All) 也记进来（元素级查询同属
 * 「轮播选择器查询」）。makeRotatorEnv 每次重绑；用例内清空即从该时刻起计数。 */
let activeQueryLog = null;
/* 轮播运行时触碰宿主/自身节点所用的全部选择器特征（规则 30 关闭态必须零命中） */
const ROTATOR_SEL_RE = /chat-loading|rotator-slot|zu-rotator|zu-whale|zcode-loading|animated-gradient|font-mono|span\.grid|zu-main/;
function rotatorQueries(log) { return log.filter(sel => ROTATOR_SEL_RE.test(sel)); }
/* statusRotator 具名切片里夹着同前缀的 05-project-open-folder（v486 项目菜单的 body 观察器），它不是轮播的：
 * 按回调源码识别轮播自己的观察器。 */
function rotatorObservers(env) { return env.observers.filter(o => /rotator|chat-loading/i.test(String(o.fn || ''))); }
function liveIntervals(env, ms) { return [...env.timers.values()].filter(t => t.interval && t.ms === ms); }
function countEntries(loc) { return ['thinking', 'running', 'long'].reduce((n, ph) => n + loc[ph].length, 0); }

function buildChatRow(body, labelText = '工作中...') {
  const chatRow = makeFakeElement('div');
  chatRow.setAttribute('data-testid', 'chat-loading');
  const pixelGrid = makeFakeElement('span');
  pixelGrid.className = 'grid';
  const label = makeFakeElement('span');
  label.className = 'zcode-loading-label';
  label.textContent = labelText;
  const clock = makeFakeElement('span');
  clock.className = 'font-mono tabular-nums';
  clock.textContent = '12.3s';
  chatRow.appendChild(pixelGrid);
  chatRow.appendChild(label);
  chatRow.appendChild(clock);
  body.appendChild(chatRow);
  return { chatRow, pixelGrid, label, clock };
}

function buildFakeSpeedBar(body) {
  const barMain = makeFakeElement('div');
  barMain.className = 'zu-main';
  const speedIt = makeFakeElement('span');
  speedIt.className = 'it';
  speedIt.setAttribute('tabindex', '0');
  const ico = makeFakeElement('svg');
  ico.className = 'ico';
  const live = makeFakeElement('span');
  live.className = 'zu-live ok';
  live.textContent = '144.1';
  const dimUnit = makeFakeElement('span');
  dimUnit.className = 'dim';
  dimUnit.textContent = 't/s';
  speedIt.appendChild(ico);
  speedIt.appendChild(live);
  speedIt.appendChild(dimUnit);
  barMain.appendChild(speedIt);
  body.appendChild(barMain);
  return { barMain, speedIt, ico, live };
}

test('compressed whale tail SVG dataset stays strictly under 100 KB and decodes 150 frames for all 4 poses', () => {
  const { window } = makeRotatorEnv();
  const api = window.__zusageStatusRotator;
  assert.ok(api, 'window.__zusageStatusRotator exposed');

  const bytes = api.tailDataBytes();
  assert.ok(bytes > 10000 && bytes < 100 * 1024, `expected < 102400 bytes, got ${bytes}`);

  for (const act of ['wag', 'sway', 'twist', 'official']) {
    const poses = api.decodeWhaleTailPoses(act);
    assert.equal(poses.length, 150, `${act} has 150 frames`);
    assert.match(poses[0], /^M-?\d+(?:\.\d+)? -?\d+(?:\.\d+)?(?: L-?\d+(?:\.\d+)? -?\d+(?:\.\d+)?)+ Z$/);
    assert.match(poses[75], /^M-?\d+(?:\.\d+)? -?\d+(?:\.\d+)?(?: L-?\d+(?:\.\d+)? -?\d+(?:\.\d+)?)+ Z$/);
  }

  const wag0 = api.decodeWhaleTailPoses('wag')[0];
  const twist0 = api.decodeWhaleTailPoses('twist')[0];
  const bridge = api.whaleTailBridgeFrames(wag0, twist0);
  assert.equal(bridge.length, 6, 'bridge transition produces 6 frames');
  assert.equal(bridge[0], wag0);
  assert.equal(bridge[5], twist0);
});

test('custom phrase line parser and 17 live placeholders format accurately', () => {
  const { window } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;

  const parsed = api.parsePhraseLine('正在编译 {model} ({tps} t/s) | 3.5 | when:tool=Bash,retry=1,firstTurn | rarity:0.4');
  assert.equal(parsed.text, '正在编译 {model} ({tps} t/s)');
  assert.equal(parsed.weight, 3.5);
  assert.equal(parsed.rarity, 0.4);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.when)), { tool: 'Bash', retry: 1, firstTurn: true });

  const now = new Date(2026, 3, 20, 9, 5, 8);
  const rendered = api.formatPlaceholders(
    '{elapsed}|{phase}|{phaseLabel}|{model}|{provider}|{tps}|{pending}|{tools}|{running}|{retry}/{retryMax}|{retryProvider}:{retryCode}|{detail}|{locale}|{date}|{time}',
    {
      now,
      elapsedMs: 75000,
      phase: 'thinking',
      model: 'DeepSeek-R1',
      provider: 'BigModel',
      tps: 68.42,
      pendingCount: 2,
      toolsCount: 7,
      runningToolVerb: '读取文件',
      retryCount: 1,
      retryMax: 4,
      retryProvider: 'OpenRouter',
      retryCode: '503',
      detail: 'retry-backoff'
    }
  );
  assert.equal(
    rendered,
    '1m 15s|thinking|深度思考|DeepSeek-R1|BigModel|68.4|2|7|读取文件|1/4|OpenRouter:503|retry-backoff|zh|2026-04-20|09:05:08'
  );
});

test('builtin pack pool flows through the id map (regression: packs were indexed as an object and never reached the pool)', () => {
  const { ctx } = makeRotatorEnv('zh');
  const pool = vm.runInContext('getMergedPhrasePool("running", "zh", new Date())', ctx);
  // 规则 30 后默认包只余 coding：池大小 = 该包 zh/running 条数，且全部带 coding 来源标记（非兜底句）
  const want = vm.runInContext('ZU_ROTATOR_PACK_BY_ID.coding.phrases.zh.running.length', ctx);
  assert.equal(pool.length, want, `default pack feeds the pool, got ${pool.length}`);
  assert.ok(pool.every(p => p.pack === 'coding'), 'builtin phrases present, not just the fallback line');
  const poolLong = vm.runInContext('getMergedPhrasePool("long", "en", new Date())', ctx);
  assert.ok(poolLong.length > 0 && poolLong.every(p => p.pack !== 'fallback'), 'en long pool populated');

  // 保存过词包选择：旧版 `id in 数组` 恒 false 把选择清空，现在必须保留合法 id、丢弃未知 id
  // （已移除词包 id 的丢弃与回退见「规则 30 旧偏好兼容」用例）
  const env2 = makeRotatorEnv('zh', { enabledPacks: ['coding', 'bogus-pack'], mountTarget: 'bar' });
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', env2.ctx)), ['coding'], 'legal id kept, unknown id dropped');
  assert.equal(vm.runInContext('rotatorCfg.mountTarget', env2.ctx), undefined, 'bar mount config is gone');
});

test('new builtin packs are force-enabled for existing configs once, then respect explicit opt-outs (knownPackIds)', () => {
  const env0 = makeRotatorEnv('zh');
  const metaIds = JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_PACK_META.map(function (m) { return m.id; })', env0.ctx)));
  assert.deepEqual(metaIds, ['coding']);

  // 全新安装（无任何配置）：落 META 全集默认
  const fresh = makeRotatorEnv('zh', { enabledPacks: undefined });
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks.slice()', fresh.ctx)), ['coding'], 'fresh install defaults to the full META set');

  // 规则 30 后 META 只剩 coding：合成一个「将来新增」的内置包，走真实重载链验证一次性补开机制仍在——
  // 无 knownPackIds 的旧配置以默认包作 seen 种子（coding 早于该字段就已内置，不被补回），只补新 id，
  // 补开即落盘 knownPackIds
  const FUTURE = 'ZU_ROTATOR_PACK_META.push({ id: "future-pack", zh: "f", en: "f" });' +
    'ZU_ROTATOR_PACK_BY_ID["future-pack"] = { id: "future-pack", phrases: { zh: { running: ["x"] } } };';
  const legacy = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
  vm.runInContext(FUTURE, legacy.ctx);
  vm.runInContext('rotatorCfg = loadRotatorConfig()', legacy.ctx);
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', legacy.ctx)), ['coding', 'future-pack'], 'legacy config without knownPackIds adds only the new id');
  assert.deepEqual(JSON.parse(legacy.storage['zusage3.rotator2']).knownPackIds, ['coding', 'future-pack'], 'merge persists the seen set once');

  // 升级后用户显式关掉新包（knownPackIds 已含全部 META）：不再被补回——显式清空的 [] 同样保持为空
  const optedOut = makeRotatorEnv('zh', { enabledPacks: [], knownPackIds: ['coding', 'future-pack'] });
  vm.runInContext(FUTURE, optedOut.ctx);
  const rawBefore = optedOut.storage['zusage3.rotator2'];
  vm.runInContext('rotatorCfg = loadRotatorConfig()', optedOut.ctx);
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', optedOut.ctx)), [], 'explicit opt-out survives reload');
  assert.equal(optedOut.storage['zusage3.rotator2'], rawBefore, 'nothing re-enabled, nothing persisted');
});

test('merging newly added packs persists only after user fields are merged (regression: defaults overwrite customPhrases/appearance)', () => {
  // 存量配置：knownPackIds 缺新包 id（触发一次性补开 merged=true），同时带全部用户自定义字段。
  // v1.5.30 起 META 含远程扩展包，补开落盘若发生在字段合并中途，这些字段会被默认值永久写掉。
  const legacy = makeRotatorEnv('zh', {
    enabledPacks: ['coding'],
    knownPackIds: ['coding'],
    activePreset: 'work-focus',
    scheduleEnabled: true,
    schedule: [{ days: [1], hours: '10-12', preset: 'late-night' }],
    customPhrases: {
      zh: { thinking: ['自定义思考'], running: ['自定义运行'], long: [] },
      en: { thinking: [], running: [], long: [] }
    },
    appearance: { theme: 'candy', fontSizePx: 18, fontWeight: '700', glow: true, glowColor: 'rgba(1, 2, 3, 0.5)', animation: 'breathe' },
    whaleTail: false,
    whaleTailMotion: { enabled: false, action: 'twist', speedMode: 'fixed', fixedSpeedHz: 1.5 }
  });
  const FUTURE = 'ZU_ROTATOR_PACK_META.push({ id: "future-pack", zh: "f", en: "f" });' +
    'ZU_ROTATOR_PACK_BY_ID["future-pack"] = { id: "future-pack", phrases: { zh: { running: ["x"] } } };';
  vm.runInContext(FUTURE, legacy.ctx);
  vm.runInContext('rotatorCfg = loadRotatorConfig()', legacy.ctx);

  const saved = JSON.parse(legacy.storage['zusage3.rotator2']);
  assert.deepEqual(saved.enabledPacks, ['coding', 'future-pack'], 'new pack still merged into enabledPacks');
  assert.deepEqual(saved.knownPackIds, ['coding', 'future-pack'], 'seen set still persisted');
  assert.deepEqual(saved.customPhrases.zh.thinking, ['自定义思考'], 'customPhrases survive the merge persist');
  assert.deepEqual(saved.customPhrases.zh.running, ['自定义运行'], 'customPhrases.running survives');
  assert.equal(saved.appearance.theme, 'candy', 'appearance.theme survives');
  assert.equal(saved.appearance.fontSizePx, 18, 'appearance.fontSizePx survives');
  assert.equal(saved.whaleTail, false, 'whaleTail survives');
  assert.equal(saved.whaleTailMotion.action, 'twist', 'whaleTailMotion.action survives');
  assert.equal(saved.activePreset, 'work-focus', 'activePreset survives');
  assert.equal(saved.scheduleEnabled, true, 'scheduleEnabled survives');
  assert.deepEqual(saved.schedule, [{ days: [1], hours: '10-12', preset: 'late-night' }], 'schedule survives');
});

test('65ms rotator timer drives the typewriter past the first character (regression: stuck at 「长」)', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, timers, advanceNow, visCalls } = env;

  // 规则 30：缺省关闭态不建定时器；显式开启后的首次对账（惰性启动）才建，并经规则 21 的可见性门控登记
  assert.equal(liveIntervals(env, 65).length, 0, 'no 65ms interval while the rotator is off');
  buildChatRow(body);
  api_typeZero(ctx);
  vm.runInContext('rotatorCfg.enabled = true; rotatorMasterTick();', ctx);   // 设置变更尾部同款：直调 masterTick = 首次对账
  const ivs = liveIntervals(env, 65);
  assert.equal(ivs.length, 1, 'lazy start schedules exactly one 65ms interval');
  assert.deepEqual(visCalls, [65], 'the rotator interval is registered through createVisibleInterval');

  const label = body.querySelector('.zcode-loading-label');
  const first = label.textContent;
  assert.equal(first.length, 1, `starts typing at character 1, got "${first}"`);

  advanceNow(400);
  ivs[0].fn();
  const later = label.textContent;
  assert.ok(later.length > first.length, `typewriter advances across interval ticks, got "${later}"`);

  // 代际失效（热重载后旧代）：定时器下一拍自杀，不留悬挂 interval
  ctx.stale = () => true;
  ivs[0].fn();
  assert.equal(vm.runInContext('rotatorTimer', ctx), null, 'stale generation self-clears its interval');
  assert.equal(liveIntervals(env, 65).length, 0, 'interval gone from the timer table');

  window.__zusageRotatorDispose();
  assert.equal(timers.size, 0, 'dispose leaves no rotator timer');
});

function api_typeZero(ctx) {
  // typeSpeedMs=0 → 整句立即可见；这里保持 28ms 打字机以便验证逐字推进
  vm.runInContext('rotatorCfg.typeSpeedMs = 28; rotatorRuntime.turnStartedAt = 0;', ctx);
}

test('chat mount replaces the label, hides the host elapsed clock in phrases mode, restores everything on disable', () => {
  const { ctx, window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const { chatRow, pixelGrid, label, clock } = buildChatRow(body, '工作中...');

  api.setConfig({ enabled: true, whaleTail: true, typeSpeedMs: 0 });
  assert.equal(chatRow.getAttribute('data-zusage-rotator-slot'), '1');
  assert.equal(label.getAttribute('data-zu-host-label'), '工作中...');
  assert.notEqual(label.textContent, '工作中...');
  assert.equal(pixelGrid.style.display, 'none', 'pixel grid hidden while whale tail is on');
  assert.equal(clock.style.display, 'none', 'host elapsed clock hidden while phrases embed {elapsed}');

  // host 文案模式：耗时格照常显示
  api.setConfig({ labelSource: 'host' });
  assert.equal(label.textContent, '工作中...');
  assert.equal(clock.style.display, '', 'host mode keeps the native clock visible');

  // 关闭还原
  api.setConfig({ enabled: false });
  assert.equal(label.textContent, '工作中...');
  assert.equal(label.hasAttribute('data-zu-host-label'), false);
  assert.equal(label.hasAttribute('data-zu-last-text'), false, 'write-baseline attribute cleaned on restore');
  assert.equal(pixelGrid.style.display, '', 'pixel grid restored');
  assert.equal(clock.style.display, '', 'clock restored');
  assert.equal(chatRow.querySelector('.zu-whale-tail-wrap'), null, 'whale tail removed');
  assert.equal(chatRow.hasAttribute('data-zusage-rotator-slot'), false);
});

/* 宿主 3.18.0 loading 行新结构：label 类 .animated-gradient-text、spinner 图标位带
 * data-chat-loading-icon 属性（.font-mono 耗时格未变）——轮播挂载/还原双兼容（v330）。 */
function buildChatRow3180(body, labelText = '工作中') {
  const chatRow = makeFakeElement('div');
  chatRow.setAttribute('data-testid', 'chat-loading');
  const pixelGrid = makeFakeElement('span');
  pixelGrid.className = 'flex size-4 shrink-0 items-center justify-center';
  pixelGrid.setAttribute('data-chat-loading-icon', 'true');
  const label = makeFakeElement('span');
  label.className = 'animated-gradient-text animated-gradient-text-foreground text-ui-base font-normal';
  label.textContent = labelText;
  const clock = makeFakeElement('span');
  clock.className = 'font-mono text-ui-caption tabular-nums text-foreground-subtle';
  clock.textContent = '1 分 32 秒';
  chatRow.appendChild(pixelGrid);
  chatRow.appendChild(label);
  chatRow.appendChild(clock);
  body.appendChild(chatRow);
  return { chatRow, pixelGrid, label, clock };
}

test('chat mount works on the 3.18.0 loading row structure (label class renamed, v330)', () => {
  const { ctx, window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const { chatRow, pixelGrid, label, clock } = buildChatRow3180(body, '工作中');

  api.setConfig({ enabled: true, whaleTail: true, typeSpeedMs: 0 });
  assert.equal(chatRow.getAttribute('data-zusage-rotator-slot'), '1', 'row claimed as rotator slot');
  assert.equal(label.getAttribute('data-zu-host-label'), '工作中', 'host label snapshotted on the new node');
  assert.notEqual(label.textContent, '工作中', 'phrase replaces the new label text');
  assert.ok(label.classList.contains('zu-rotator-active-label'), 'active label class applied');
  assert.equal(pixelGrid.style.display, 'none', 'new spinner icon slot hidden while whale tail is on');
  assert.equal(clock.style.display, 'none', 'host elapsed clock hidden in phrases mode');

  api.setConfig({ labelSource: 'host' });
  assert.equal(label.textContent, '工作中', 'host mode restores native text on the new node');
  assert.equal(clock.style.display, '', 'host mode keeps the native clock visible');

  api.setConfig({ enabled: false });
  assert.equal(label.textContent, '工作中');
  assert.equal(label.hasAttribute('data-zu-host-label'), false);
  assert.equal(label.hasAttribute('data-zu-last-text'), false, 'write-baseline attribute cleaned on restore');
  assert.equal(pixelGrid.style.display, '', 'new spinner icon slot restored');
  assert.equal(clock.style.display, '', 'clock restored');
  assert.equal(chatRow.querySelector('.zu-whale-tail-wrap'), null, 'whale tail removed');
  assert.equal(chatRow.hasAttribute('data-zusage-rotator-slot'), false);
});

/* v330：多个 loading 行并存（多分栏并发请求）时「我方最后写入」基准挂 label 自身
 * data-zu-last-text，行间互不干扰。基准若是模块级单例，先处理的行每拍改写它，后处理的行
 * 上一拍写入的打字文本就被误判成「宿主改写」而覆盖 data-zu-host-label 快照——只有显示文本
 * 逐拍变化（打字推进/换词）时才暴露，所以必须驱动多拍，单拍整句显示测不出来。 */
function driveConcurrentRows(env, a, b, hostA, hostB) {
  const { window, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;
  api.setConfig({ enabled: true, typeSpeedMs: 28, whaleTail: false });
  const ivs = [...timers.values()].filter(t => t.interval && t.ms === 65);
  const tick = ivs[ivs.length - 1].fn;
  const intact = (when) => {
    assert.equal(a.label.getAttribute('data-zu-host-label'), hostA, `first row snapshot intact ${when}`);
    assert.equal(b.label.getAttribute('data-zu-host-label'), hostB, `second row snapshot intact ${when}`);
  };
  const shown = new Set([b.label.textContent]);
  for (let i = 0; i < 8; i++) { advanceNow(150); tick(); shown.add(b.label.textContent); intact(`at typing beat ${i + 1}`); }
  advanceNow(4000); tick(); advanceNow(150); tick();   // 越过轮换间隔：换下一条词组再打一拍
  shown.add(b.label.textContent);
  intact('after phrase rotation');
  assert.ok(shown.size >= 2, `displayed text really changed across beats (distinct: ${shown.size})`);   // 文本变一次就足以暴露共享基准；短词组 + 换词撞同文时只有 2~3 种
  assert.equal(a.label.textContent, b.label.textContent, 'both rows show the same phrase text');

  api.setConfig({ enabled: false });
  assert.equal(a.label.textContent, hostA, 'first row restored to its own host text');
  assert.equal(b.label.textContent, hostB, 'second row restored to its own host text');
  for (const row of [a, b]) {
    assert.equal(row.label.hasAttribute('data-zu-host-label'), false);
    assert.equal(row.label.hasAttribute('data-zu-last-text'), false, 'write-baseline attribute cleaned on restore');
  }
}

test('two concurrent loading rows keep independent host snapshots across typing beats (legacy + 3.18.0 structure)', () => {
  const env = makeRotatorEnv('zh');
  driveConcurrentRows(env, buildChatRow(env.body, '工作中...'), buildChatRow3180(env.body, 'Thinking'), '工作中...', 'Thinking');
});

test('two concurrent loading rows of the same structure keep independent host snapshots across typing beats', () => {
  const legacy = makeRotatorEnv('zh');
  driveConcurrentRows(legacy, buildChatRow(legacy.body, '工作中...'), buildChatRow(legacy.body, '正在思考...'), '工作中...', '正在思考...');
  const modern = makeRotatorEnv('zh');
  driveConcurrentRows(modern, buildChatRow3180(modern.body, '工作中'), buildChatRow3180(modern.body, 'Working'), '工作中', 'Working');
});

test('legacy selectors win when one row carries both structures (no comma-selector document order)', () => {
  const { window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const chatRow = makeFakeElement('div');
  chatRow.setAttribute('data-testid', 'chat-loading');
  const iconDecoy = makeFakeElement('span');
  iconDecoy.setAttribute('data-chat-loading-icon', 'true');
  const grid = makeFakeElement('span');
  grid.className = 'grid';
  const decoy = makeFakeElement('span');
  decoy.className = 'animated-gradient-text';
  decoy.textContent = 'decoy';
  const legacy = makeFakeElement('span');
  legacy.className = 'zcode-loading-label';
  legacy.textContent = '工作中...';
  chatRow.appendChild(iconDecoy);   // 新结构的节点都排在前面：合并成逗号选择器会先命中它们
  chatRow.appendChild(grid);
  chatRow.appendChild(decoy);
  chatRow.appendChild(legacy);
  body.appendChild(chatRow);

  api.setConfig({ enabled: true, whaleTail: true, typeSpeedMs: 0 });
  assert.equal(legacy.getAttribute('data-zu-host-label'), '工作中...', 'legacy node is the mounted label');
  assert.notEqual(legacy.textContent, '工作中...');
  assert.equal(decoy.textContent, 'decoy', 'later-structure label untouched');
  assert.equal(decoy.hasAttribute('data-zu-host-label'), false);
  assert.equal(grid.style.display, 'none', 'legacy icon slot is the one hidden');
  assert.equal(iconDecoy.style.display, '', 'later-structure icon slot untouched');
  api.setConfig({ enabled: false });
  assert.equal(legacy.textContent, '工作中...');
  assert.equal(grid.style.display, '');
});

test('label not found: the host elapsed clock stays visible instead of losing both phrase and timer', () => {
  const { window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const chatRow = makeFakeElement('div');
  chatRow.setAttribute('data-testid', 'chat-loading');
  const unknownLabel = makeFakeElement('span');
  unknownLabel.className = 'some-future-label-class';
  unknownLabel.textContent = '工作中';
  const clock = makeFakeElement('span');
  clock.className = 'font-mono tabular-nums';
  clock.textContent = '12.3s';
  chatRow.appendChild(unknownLabel);
  chatRow.appendChild(clock);
  body.appendChild(chatRow);

  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  assert.equal(chatRow.getAttribute('data-zusage-rotator-slot'), '1', 'row still claimed');
  assert.equal(unknownLabel.textContent, '工作中', 'unrecognised label left alone');
  assert.equal(clock.style.display, '', 'native clock kept when the phrase cannot be shown');
  api.setConfig({ enabled: false });
  assert.equal(clock.style.display, '');
});

test('speed cell is fully native — no rotator pill, no whale svg, no flow theme (user revert 2026-11-06)', () => {
  const { ctx, window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  buildChatRow(body);   // 激活轮播
  const { barMain, speedIt, ico } = buildFakeSpeedBar(body);

  api.setConfig({ enabled: true, whaleTail: true, typeSpeedMs: 0 });
  assert.equal(barMain.querySelector('.zu-rotator-bar'), null, 'rotator pill never injected into the bar');
  assert.equal(barMain.querySelector('.zu-whale-tail-wrap'), null, 'whale svg never injected into the bar');
  assert.equal(ico.style.display, '', 'native lightning icon untouched');
  // 用户改定（2026-11-06 晚）：速度格不跟随轮播设置——无 zu-flow-num 类、无流光 CSS、档位色保持
  assert.equal(speedIt.classList.contains('zu-flow-num'), false, 'speed .it never carries the flow class');
  assert.ok(!rotatorSlice.includes('syncBarAppearance'), 'bar appearance sync removed');
  assert.ok(!rotatorSlice.includes('.zu-main .it.zu-flow-num .zu-live{'), 'flow CSS on speed cell removed');
  const css = vm.runInContext('rotatorStyleEl.textContent', ctx);
  assert.ok(!css.includes('zu-flow-num') && !css.includes('zuRotIcoFlow'), 'no speed-cell flow CSS in the rotator stylesheet');
  assert.ok(css.includes('.zu-main .it.zu-flow-num .zu-live{') === false, 'flow-num gradient rules gone');
  assert.ok(css.includes(".zu-settings-section[data-sec='rotator'] .zu-rot-prev-fix{position:sticky;bottom:0"), 'preview bar pinned to the bottom of the settings scroll area');

  api.setConfig({ enabled: false });
  assert.equal(speedIt.classList.contains('zu-flow-num'), false, 'still no flow class when rotator disabled');

  // 旧版本遗留注入节点的清理路径仍然可用
  const legacy = makeFakeElement('span');
  legacy.className = 'zu-rotator-bar';
  speedIt.appendChild(legacy);
  speedIt.classList.add('zu-it-rotator', 'zu-flow-num');
  vm.runInContext('restoreBarSpeedCell(document.querySelector(".zu-main"))', ctx);
  assert.equal(speedIt.querySelector('.zu-rotator-bar'), null, 'legacy bar pill cleaned');
  assert.equal(speedIt.classList.contains('zu-it-rotator'), false, 'legacy .it class cleaned');
  assert.equal(speedIt.classList.contains('zu-flow-num'), false, 'flow class cleaned');
});

test('whale tail advances by elapsed frames, not one step per call', () => {
  const { ctx, window, body, advanceNow } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  buildChatRow(body);
  api.setConfig({
    enabled: true, whaleTail: true, typeSpeedMs: 0,
    whaleTailMotion: { enabled: true, action: 'twist', speedMode: 'fixed', fixedSpeedHz: 1 }
  });
  // twist 150 帧 @1Hz → 帧间隔 max(12, round(1000/150))=12ms
  vm.runInContext('currentWhaleTailPath(Date.now(), 0)', ctx);   // 初始化 lastTailStepAt
  assert.equal(vm.runInContext('rotatorRuntime.tailFrameIndex', ctx), 0);
  advanceNow(120);
  vm.runInContext('currentWhaleTailPath(Date.now(), 0)', ctx);
  assert.equal(vm.runInContext('rotatorRuntime.tailFrameIndex', ctx), 10, '120ms elapsed → 10 frames at 12ms interval');
});

test('danmaku engine is fully removed; settings render pack counts and themeable previews instead', () => {
  const { ctx, window } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;

  assert.equal(api.sendDanmaku, undefined, 'sendDanmaku removed from the public api');
  assert.ok(!rotatorSlice.includes('sendRotatorDanmaku'), 'no danmaku engine in the rotator slice');
  assert.ok(!rotatorSlice.includes('zu-dm-item'), 'no danmaku DOM/CSS in the rotator slice');

  assert.ok(source.includes('zuRotatorSectionHtml(secOpen("rotator") === "")'), 'buildPanel wires zuRotatorSectionHtml');
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.match(html, /data-sec="rotator"/);
  assert.match(html, /zu-rot-whaletail/);
  assert.match(html, /zu-rot-tail-action/);
  assert.doesNotMatch(html, /zu-rot-dm/, 'no danmaku controls');
  assert.doesNotMatch(html, /zu-rot-title-enable/, 'no window-title rotation switch (removed)');
  assert.ok(!rotatorSlice.includes('syncRotatorWindowTitle'), 'window-title engine fully removed');
  assert.doesNotMatch(html, /zu-rot-mount/, 'no mount selector (bar mount removed)');
  assert.doesNotMatch(html, /zu-rot-bar-always/, 'no bar-always switch');
  assert.match(html, /zu-rot-pack-preview/, 'preview container rendered (kept hidden)');
  assert.match(html, /<small>[1-9]/, 'pack phrase counts are real numbers now (were all 0)');
  assert.doesNotMatch(html, /zu-rot-pack-prev"/, 'per-pack preview buttons removed (container name is a prefix, quote-bound the match)');
  assert.doesNotMatch(html, /zu-rot-prev-info/, 'preview info line removed');
  assert.doesNotMatch(html, /zu-rot-prev-next/, 'next-phrase button removed (auto-rotation only)');
});

test('pack view dialog: view buttons precede checkboxes, dialog lists deduped phrases at 500px/80vh, closes on demand', () => {
  const { ctx, window, document } = makeRotatorEnv('zh');
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  // 规则 30：⚙ 词包清单只列保留的包（coding）——每包一个查看按钮，且位于其 checkbox 之后（标题右侧）
  assert.equal(html.split('zu-rot-pack-view').length - 1, 1, 'one view button per pack');
  assert.equal(html.split('zu-rot-pack-cb').length - 1, 1, 'one checkbox per pack');
  assert.ok(html.indexOf('data-pack="coding"') >= 0, 'the retained default pack is listed');
  RETIRED_PACK_IDS.forEach(id => assert.equal(html.indexOf('data-pack="' + id + '"'), -1, id + ' no longer listed'));
  assert.ok(html.indexOf('内置词包与排程预设') > 0 && html.indexOf('16 个内置词包') < 0, 'section caption no longer hardcodes the old pack count');
  const firstItem = html.slice(html.indexOf('zu-rot-pack-item'));
  assert.ok(firstItem.indexOf('zu-rot-pack-cb') < firstItem.indexOf('zu-rot-pack-view'), 'view button follows the pack title (right side)');
  // v651 徽标口径=查看弹框去重数：coding zh 13 条直加、去重且仅字符串条目后 10（3 条 {tps} 加权条目不列）
  assert.equal((firstItem.match(/<small>(\d+)<\/small>/) || [])[1], '10', 'badge matches the deduped dialog count (never the per-phase sum)');
  // 去重行为锁（M4 变异防守）：跨相重复短语只计一次——synthetic 包 5 条直加、去重后 4；删 indexOf 去重本断言变 5 红
  vm.runInContext('zuRotRegisterExtraPacks([{ id: "duppack", label: { zh: "重复包", en: "Dup" }, phrases: { zh: { thinking: ["重复句A", "独有B"], running: ["重复句A", "独有C"], long: ["独有D"] } } }])', ctx);
  const gridAfterDup = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  const dupItem = gridAfterDup.slice(gridAfterDup.indexOf('data-pack="duppack"'));
  assert.equal((dupItem.match(/<small>(\d+)<\/small>/) || [])[1], '4', 'badge counts cross-phase duplicate phrases once (dedup is observable)');

  // 打开 coding 包：界面语言 zh → 该语言三相同池去重平铺。弹框只列字符串条目（带权重的 { text, weight }
  // 对象条目既有逻辑就不列），zh 13 条里 3 条是对象（三相各一条 {tps}）→ 10 条
  vm.runInContext('openRotPackDlg("coding")', ctx);
  assert.ok(document.body.querySelector('.zu-rot-pk-dlg'), 'dialog appended to body');
  assert.equal(vm.runInContext('rotPkDlg.querySelectorAll(".zu-rot-pk-item").length', ctx), 10, 'deduped phrase list');
  assert.equal(vm.runInContext('rotPkDlg.querySelector(".zu-rot-pk-title").textContent', ctx), '程序员搬砖', 'title uses the META label');
  assert.ok(vm.runInContext('rotPkDlg.querySelector(".zu-rot-pk-txt").textContent', ctx).includes('正在输出 Let me'), 'first phrase rendered');
  assert.equal(vm.runInContext('rotPkDlg.querySelector(".zu-rot-pk-no").textContent', ctx), '1.', 'serial number starts at 1');
  const nos = vm.runInContext('rotPkDlg.querySelectorAll(".zu-rot-pk-no")', ctx);
  assert.equal(nos[nos.length - 1].textContent, String(nos.length) + '.', 'last serial equals item count');
  assert.ok(vm.runInContext('rotPkDlg.querySelector(".zu-rot-pk-card").className', ctx).includes('zu-rot-pk-card'), 'card node present');

  // 已移除词包：查看入口不存在，直接调用也不建弹框
  vm.runInContext('closeRotPackDlg(); openRotPackDlg("deepseek")', ctx);
  assert.equal(vm.runInContext('rotPkDlg', ctx), null, 'retired pack has no dialog');
  // 再开同包先关旧的（单例）
  vm.runInContext('openRotPackDlg("coding")', ctx);
  assert.equal(vm.runInContext('rotPkDlg.querySelectorAll(".zu-rot-pk-item").length', ctx), 10, 'singleton: old dialog replaced');

  // Escape keydown 关闭（捕获监听）
  const escapeHandler = vm.runInContext('rotPkKey', ctx);
  assert.equal(typeof escapeHandler, 'function', 'capture keydown handler installed');
  vm.runInContext('rotPkKey({ key: "Escape", preventDefault() {}, stopPropagation() {} })', ctx);
  assert.equal(vm.runInContext('rotPkDlg', ctx), null, 'Escape closes the dialog');

  // dispose 清理
  vm.runInContext('openRotPackDlg("coding")', ctx);
  vm.runInContext('zuRotatorDisposeAll()', ctx);
  assert.equal(vm.runInContext('rotPkDlg', ctx), null, 'dispose removes the dialog');

  // 尺寸规格在样式表：500px 宽 + 80vh 高
  const css = vm.runInContext('rotatorStyleEl.textContent', ctx);
  assert.ok(/\.zu-rot-pk-card\{[^}]*width:600px/.test(css), 'fixed 600px width');
  assert.ok(/\.zu-rot-pk-card\{[^}]*height:80vh/.test(css), '80vh height');
});

test('live preview card: last card of the section, follows every setting, self-cleans its timer', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;

  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('zu-rot-prev-stage') > html.indexOf('zu-rot-custom-long'), 'preview card is the last card of the rotator section');
  assert.ok(html.indexOf('zu-rot-prev-fix') < html.indexOf('zu-rot-prev-stage'), 'sticky wrapper encloses the preview card');
  assert.ok(html.indexOf('zu-rot-pack-grid') < html.indexOf('zu-rot-prev-stage'), 'pack card precedes the bottom preview card');
  assert.equal(html.split('zu-rot-pack-preview').length - 1, 1, 'exactly one preview container, hosted by the bottom card');
  assert.ok(!html.includes('<100KB'), 'whale card title no longer carries the size suffix');
  // 用户 keep-list：钉底卡只保留 stage（鲸鱼+短语）与隐藏定点容器，无按钮/信息行/标题
  const fixIdx = html.indexOf('zu-rot-prev-fix');
  assert.ok(fixIdx >= 0 && html.slice(fixIdx, html.indexOf('</section>')).indexOf('zu-rot-prev-next') < 0, 'no button inside the pinned preview card');

  // 构造带 stage/info 的假面板并接线（面板打开路径）
  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  const strip = makeFakeElement('div'); strip.className = 'zu-rot-pack-preview'; strip.hidden = true;
  panel.appendChild(stage); panel.appendChild(strip);
  panel.classList.add('open');   // 真实面板打开态：closeSettings 只摘 .open，节点常挂 body
  env.state.settingsSec = 'rotator';   // 分区可见性事实源（activateSettingsSec 单一出口维护）
  window.__pvPanel = panel;
  vm.runInContext('zuRotatorSyncPanel(window.__pvPanel)', ctx);

  const iv65 = liveIntervals(env, 65);
  assert.equal(iv65.length, 1, 'rule 30: with the rotator off the panel preview timer is the only 65ms interval');

  advanceNow(1000);
  iv65[iv65.length - 1].fn();   // 预览 tick：立即取第一条短语（来自开启的词包池）
  const label = stage.querySelector('.zu-rotator-active-label');
  assert.ok(label && label.textContent.length >= 1 && label.textContent !== '…', `preview label shows an enabled-pack phrase, got "${label && label.textContent}"`);
  assert.ok(stage.querySelector('.zu-whale-tail path'), 'whale shown in preview while whaleTail is on');

  // 联动：关闭鲸鱼（走真实变更尾部）→ 预览重建为无鲸鱼
  api.setConfig({ whaleTail: false });
  assert.equal(stage.querySelector('.zu-whale-tail'), null, 'preview rebuilds without whale after the change tail');
  api.setConfig({ whaleTail: true });

  // 词包勾选变化联动：全部停用 → 词池只剩兜底句（仍出词，不空白）
  vm.runInContext('rotatorCfg.enabledPacks = []; rotPreview.raw = ""; rotPreview.pickAt = 0;', ctx);
  advanceNow(200);
  iv65[iv65.length - 1].fn();
  assert.ok(stage.querySelector('.zu-rotator-active-label').textContent.length >= 1, 'fallback phrase still shows when every pack is unchecked');
  assert.ok(strip.hidden, 'pack sample strip stays hidden (no pin buttons anymore)');

  // 真实关闭模型：closeSettings 只摘 .open（节点常挂）→ tick 每拍跳过、label 冻结，定时器由 closeSettings/切分区清除
  panel.classList.remove('open');
  advanceNow(200);
  const frozenLabel = stage.querySelector('.zu-rotator-active-label').textContent;
  iv65[iv65.length - 1].fn();
  advanceNow(200);
  iv65[iv65.length - 1].fn();
  assert.equal(stage.querySelector('.zu-rotator-active-label').textContent, frozenLabel, 'closed panel (no .open) freezes the preview');

  // getClientRects 空列表=display:none → 跳过；非空/方法缺失 → 推进（offsetParent 不可用于 fixed 面板后代）
  panel.classList.add('open');
  panel.getClientRects = () => [];
  advanceNow(200);
  iv65[iv65.length - 1].fn();
  assert.equal(stage.querySelector('.zu-rotator-active-label').textContent, frozenLabel, 'empty getClientRects hides the preview');
  panel.getClientRects = () => [{}];
  advanceNow(400);
  iv65[iv65.length - 1].fn();
  assert.notEqual(stage.querySelector('.zu-rotator-active-label').textContent, frozenLabel, 'non-empty getClientRects resumes the preview');
  delete panel.getClientRects;

  // 面板脱离 DOM → 预览定时器下一拍自清
  panel.remove();
  advanceNow(100);
  iv65[iv65.length - 1].fn();
  assert.equal(liveIntervals(env, 65).length, 0, 'preview timer self-clears when the panel detaches (rotator interval was never started)');

  window.__zusageRotatorDispose();
  assert.equal(timers.size, 0, 'dispose clears every rotator timer');
});

test('appearance theme 「无」 disables gradient and whale rainbow; colorful themes restore rainbow', () => {
  const { ctx, window } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;

  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.match(html, /<option value="none">无<\/option>/, 'none theme is the first dropdown option');

  vm.runInContext('applyAppearanceThemePreset("none"); updateRotatorStylesheet()', ctx);   // 真实链路：变更尾部重生成样式表
  const cfgNone = JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg', ctx)));
  assert.equal(cfgNone.appearance.theme, 'none');
  assert.equal(cfgNone.appearance.gradient.enabled, false, 'flowing gradient off');
  assert.equal(cfgNone.whaleTailRainbow, false, 'whale tail rainbow fill off');
  assert.equal(cfgNone.appearance.glow, false, 'no glow');
  assert.equal(cfgNone.appearance.animation, 'none', 'no animation');

  // 样式表：渐变关 → 标签规则不带 background-image 渐变与 zuRotFlow 动画
  const cssNone = vm.runInContext('rotatorStyleEl.textContent', ctx);
  assert.ok(!cssNone.includes('animation:zuRotFlow'), 'no flow animation applied when gradient disabled (static keyframes definition is unconditional)');
  assert.ok(cssNone.includes('.zu-whale-tail path{fill:currentColor!important}'), 'whale tail falls back to currentColor');

  // 彩色主题反向恢复炫彩
  vm.runInContext('applyAppearanceThemePreset("neon"); updateRotatorStylesheet()', ctx);
  const cfgNeon = JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg', ctx)));
  assert.equal(cfgNeon.appearance.gradient.enabled, true, 'colorful theme re-enables gradient');
  assert.equal(cfgNeon.whaleTailRainbow, true, 'colorful theme restores rainbow fill');
  assert.ok(vm.runInContext('rotatorStyleEl.textContent', ctx).includes('zuRotFlow'), 'flow rule back for colorful theme');
});

test('rotator defaults follow the 2026-11-06 user spec (2026-11-09: master switch defaults off); v2 storage key ignores the legacy one', () => {
  const { ctx, storage } = makeRotatorEnv('zh');
  const cfg = JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg', ctx)));
  assert.equal(cfg.enabled, false, 'rotator master switch defaults off for fresh users (2026-11-09 用户规格)');
  assert.equal(cfg.labelSource, 'phrases', 'phrase packs as source');
  assert.equal(cfg.whaleTail, true, 'whale tail icon on');
  assert.equal(cfg.whaleTailRainbow, false, 'rainbow fill off (「无」theme semantics)');
  assert.equal(cfg.whaleTailMotion.action, 'random', 'random tail motion');
  assert.equal(cfg.whaleTailMotion.speedMode, 'tps', 'tps-scaled tail speed');
  assert.equal(cfg.whaleTailMotion.toolSwitchEnabled, true, 'tool switch on');
  assert.equal(cfg.appearance.theme, 'none', 'none theme by default (2026-11-06 晚二次改定)');
  assert.equal(cfg.appearance.animation, 'none', 'no animation by default');
  assert.equal(cfg.appearance.glow, false, 'no glow by default');
  assert.equal(cfg.appearance.gradient.enabled, false, 'no flowing gradient by default');
  assert.deepEqual(cfg.enabledPacks, ['coding'], 'rule 30: the single retained default pack is enabled by default');
  assert.equal(cfg.enabledPacks.slice().sort().join(','), vm.runInContext('ZU_ROTATOR_PACK_META.map(function (m) { return m.id; })', ctx).sort().join(','), 'every listed pack id enabled');
  assert.equal('zusage3.rotator' in storage, false, 'legacy v1 key untouched on fresh load');

  // 旧键内容不再被读取（求值前预置才有真实读路径）；新键保存值照常生效
  const legacy = makeRotatorEnv('zh', null, { appearance: { theme: 'glitch' } });
  assert.equal(vm.runInContext('rotatorCfg.appearance.theme', legacy.ctx), 'none', 'legacy v1 key is ignored');
  const saved = makeRotatorEnv('zh', { appearance: { theme: 'none' } });
  assert.equal(vm.runInContext('rotatorCfg.appearance.theme', saved.ctx), 'none', 'v2 saved config honored');

  // 已显式开启/关闭的存量配置不被默认值翻转（布尔覆盖原样保留）
  const optedIn = makeRotatorEnv('zh', { enabled: true });
  assert.equal(vm.runInContext('rotatorCfg.enabled', optedIn.ctx), true, 'persisted explicit opt-in survives the new default');
  const optedOut = makeRotatorEnv('zh', { enabled: false });
  assert.equal(vm.runInContext('rotatorCfg.enabled', optedOut.ctx), false, 'persisted explicit opt-out survives');
});

test('「换一条」 button is fully removed from the rotator settings (user spec)', () => {
  const { ctx, window } = makeRotatorEnv('zh');
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.doesNotMatch(html, /zu-rot-next-btn/, 'no next-phrase button in card 1');
  assert.ok(!rotatorSlice.includes('zu-rot-next-btn'), 'no button handler branch in the slice');
  assert.ok(rotatorSlice.includes('forceNextRotatorPhrase'), 'phrase picking internals stay (phase change/interval still rotate)');
});

test('preview keeps the whale animating in host-label mode and the fixed Hz input is wired', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;

  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.includes('zu-rot-fixedhz'), 'fixed Hz input rendered');
  assert.ok(!html.includes('另套流光主题') && !html.includes('wears the same flowing theme'), 'enable row copy no longer claims speed-cell theming');

  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  panel.appendChild(stage);
  panel.classList.add('open');
  env.state.settingsSec = 'rotator';
  window.__pvPanel = panel;
  vm.runInContext('zuRotatorSyncPanel(window.__pvPanel)', ctx);

  // host 文案模式：鲸鱼照常摆动（回归 MAJOR-1）
  api.setConfig({ labelSource: 'host', typeSpeedMs: 0, whaleTailMotion: { enabled: true, action: 'twist', speedMode: 'fixed', fixedSpeedHz: 1 } });
  const pathEl = stage.querySelector('.zu-whale-tail path');
  const d1 = pathEl.getAttribute('d');
  advanceNow(200);
  vm.runInContext('rotPreviewTick()', ctx);   // 首拍初始化 lastFrameAt（steps=0，不推进）
  advanceNow(200);
  vm.runInContext('rotPreviewTick()', ctx);   // 第二拍按 elapsed 补帧
  const d2 = pathEl.getAttribute('d');
  assert.notEqual(d2, d1, 'whale tail keeps advancing while labelSource=host');
  assert.equal(stage.querySelector('.zu-rotator-active-label').textContent, '工作中...', 'host label shown');

  // fixedHz 数字输入 → change 委托写入配置
  const input = makeFakeElement('input');
  input.className = 'zu-rot-num zu-rot-fixedhz';
  input.value = '2';
  window.__hzInput = input;   // 跨 realm：元素经 window 引用传入 VM
  vm.runInContext('zuRotatorPanelChange({ target: window.__hzInput }, window.__pvPanel)', ctx);
  const cfg = api.getConfig();
  assert.equal(cfg.whaleTailMotion.fixedSpeedHz, 2, 'fixed Hz change handler writes the config');
  assert.equal(cfg.whaleTailMotion.speedMode, 'fixed', 'speed mode unchanged by Hz input');

  // theme 白名单：手改 LS 脏值回落默认
  const dirty = makeRotatorEnv('zh', { appearance: { theme: 'bogus-theme' } });
  assert.equal(vm.runInContext('rotatorCfg.appearance.theme', dirty.ctx), 'none', 'invalid saved theme falls back to default');
});

test('host label snapshot survives multi-beat typing (regression: snapshot degraded every typing beat)', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;
  const { label } = buildChatRow(body, '正在思考...');

  api.setConfig({ enabled: true, typeSpeedMs: 28, whaleTail: false });
  const ivs = [...timers.values()].filter(t => t.interval && t.ms === 65);
  const tick = ivs[ivs.length - 1].fn;

  // 多拍打字：快照必须始终是宿主原文案，不得退化为部分打字文本
  for (let i = 0; i < 6; i++) { advanceNow(150); tick(); }
  assert.equal(label.getAttribute('data-zu-host-label'), '正在思考...', `snapshot intact across typing beats, got "${label.getAttribute('data-zu-host-label')}"`);
  assert.ok(label.textContent.length > 1, 'typing is actually progressing');

  // 关闭轮播 → 还原宿主原文案（非残句）
  api.setConfig({ enabled: false });
  assert.equal(label.textContent, '正在思考...', 'restore writes the original host text, not a degraded snapshot');
});

test('panel claim follows real open order: closed syncPanel does not claim, .open before syncPanel does', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;
  buildChatRow(body);

  // 关闭态 syncPanel（buildPanel 预构建路径）：不得认领
  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  panel.appendChild(stage);
  env.state.settingsSec = 'rotator';
  window.__pvPanel2 = panel;
  vm.runInContext('zuRotatorSyncPanel(window.__pvPanel2)', ctx);
  assert.equal(vm.runInContext('rotPreview.panelEl === window.__pvPanel2', ctx), false, 'closed panel is not claimed');

  // 真实打开顺序：先 .open 后 syncPanel → 认领并出词
  panel.classList.add('open');
  vm.runInContext('zuRotatorSyncPanel(window.__pvPanel2)', ctx);
  assert.equal(vm.runInContext('rotPreview.panelEl === window.__pvPanel2', ctx), true, 'open panel is claimed');
  const ivs = [...timers.values()].filter(t => t.interval && t.ms === 65);
  advanceNow(500);
  ivs[ivs.length - 1].fn();
  const lbl = stage.querySelector('.zu-rotator-active-label');
  assert.ok(lbl && lbl.textContent !== '…', `first-open preview picks a phrase, got "${lbl && lbl.textContent}"`);

  window.__zusageRotatorDispose();
});

/* ---------- v286+ 自定义短语可视化编辑器 ---------- */

function buildCpRow(ph, i, vals = {}) {
  const row = makeFakeElement('div');
  row.className = 'zu-rot-cp-row';
  row.setAttribute('data-cp-ph', ph);
  row.setAttribute('data-cp-i', String(i));
  const mk = (cls, value) => {
    const c = makeFakeElement('input');
    c.className = cls;
    if (value !== undefined) c.value = value;
    return c;
  };
  const text = mk('zu-rot-cp-text', vals.text || '');
  const weight = mk('zu-rot-cp-weight', vals.weight != null ? vals.weight : '1');
  const rarity = mk('zu-rot-cp-rarity', vals.rarity != null ? vals.rarity : '100');
  const toolcb = mk('zu-rot-cp-cb zu-rot-cp-toolcb'); toolcb.checked = !!vals.tool;
  const toolname = mk('zu-rot-cp-toolname', vals.toolName || '');
  const firstcb = mk('zu-rot-cp-cb zu-rot-cp-firstcb'); firstcb.checked = !!vals.first;
  const retrycb = mk('zu-rot-cp-cb zu-rot-cp-retrycb'); retrycb.checked = !!vals.retry;
  if (vals.retryNum) retrycb.setAttribute('data-num', vals.retryNum);
  [text, weight, rarity, toolcb, toolname, firstcb, retrycb].forEach(c => row.appendChild(c));
  return { row, text, weight, rarity, toolcb, toolname, firstcb, retrycb };
}

test('visual custom-phrase card renders rows, add buttons, chips, and the hidden full placeholder table by default', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  vm.runInContext('rotatorCfg.customPhrases.zh.running.push({ text: "冲鸭 {tps}", weight: 2.5, rarity: 0.5, when: { tool: "Bash" } })', ctx);

  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('zu-rot-cp-card') > 0, 'visual card container present');
  assert.ok(html.indexOf('zu-rot-cp-mode') > 0, 'mode toggle button present');
  assert.ok(html.indexOf('文本编辑（高级）') > 0, 'mode button offers text mode');
  assert.ok(html.indexOf('data-cp-add="thinking"') > 0 && html.indexOf('data-cp-add="running"') > 0 && html.indexOf('data-cp-add="long"') > 0, 'per-phase add buttons');
  assert.ok(html.indexOf('zu-rot-cp-text') > 0 && html.indexOf('冲鸭 {tps}') > 0, 'saved phrase rendered as a row');
  assert.ok(html.indexOf('value="2.5"') > 0, 'weight control mirrors stored weight');
  assert.ok(html.indexOf('value="50"') > 0, 'rarity shown as percent');
  assert.ok(html.indexOf('zu-rot-cp-toolcb" checked') > 0 && html.indexOf('value="Bash"') > 0, 'when.tool mirrored');
  assert.ok(html.indexOf('data-cp-chip="{elapsed}"') > 0 && html.indexOf('data-cp-chip="{tps}"') > 0, 'common placeholder chips present');
  assert.ok(html.indexOf('zu-rot-cp-phall') > 0, 'full placeholder table present');
  for (const k of ['retryMax', 'retryProvider', 'retryCode', 'phaseLabel', 'locale', 'detail']) {
    assert.ok(html.indexOf('{' + k + '}') > 0, `placeholder table lists {${k}}`);
  }
  assert.ok(html.indexOf('zu-rot-textarea') < 0, 'no textarea in default visual mode');

  // 文本模式切回 textarea，双视图同源
  assert.equal(vm.runInContext('rotCpTextMode = true; zuRotatorSectionHtml(true)', ctx).indexOf('zu-rot-custom-running') > 0, true, 'text mode renders textareas');
  const textHtml = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(textHtml.indexOf('返回可视化编辑') > 0, 'mode button flips in text mode');
  assert.ok(textHtml.indexOf('文案 | 权重 | when:tool=Bash | rarity:0.5') > 0, 'line syntax hint moves into text mode');
  assert.ok(textHtml.indexOf('zu-rot-cp-text') < 0, 'no visual rows in text mode');
  vm.runInContext('rotCpTextMode = false', ctx);

  // 预览卡仍是 rotator 分区最后一张卡（既有契约）
  assert.ok(html.indexOf('zu-rot-prev-stage') > html.indexOf('zu-rot-cp-card'), 'preview card stays last');
});

test('rotCpBuildItem maps visual controls to stored objects and round-trips through the line syntax', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;

  const full = vm.runInContext(`rotCpBuildItem({}, {
    text: '  编译中 {model}  ', weight: '2.5', rarity: '50',
    tool: true, toolName: ' Bash ', first: true, retry: true, retryNum: ''
  })`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(full)), {
    text: '编译中 {model}', weight: 2.5, rarity: 0.5,
    when: { tool: 'Bash', retry: true, firstTurn: true }
  });

  // 默认值不写字段；数字 retry 保留；透传键保留
  const minimal = vm.runInContext(`rotCpBuildItem(
    { text: 'x', when: { pending: 2, hour: '9-18', phase: 'thinking', retry: 2 } },
    { text: 'x', weight: '1', rarity: '100', tool: false, toolName: '', first: false, retry: true, retryNum: '2' }
  )`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(minimal)), {
    text: 'x',
    when: { pending: 2, hour: '9-18', phase: 'thinking', retry: 2 }
  }, 'weight 1 / rarity 100 omitted; extra when keys passed through; numeric retry kept');

  // buildItem 产物经行语法序列化再解析，语义无损（文本模式往返）
  const line = vm.runInContext('formatPhraseLines([{ text: "编译中 {model}", weight: 2.5, rarity: 0.5, when: { tool: "Bash", retry: true, firstTurn: true } }])', ctx);
  assert.equal(line, '编译中 {model} | 2.5 | when:tool=Bash,retry=true,firstTurn=true | rarity:0.5');
  const back = vm.runInContext(`parsePhraseLine(${JSON.stringify(line)})`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(back)), JSON.parse(JSON.stringify(full)));
});

test('rotCpSaveRow reads a visual row back into customPhrases', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  vm.runInContext('rotatorCfg.customPhrases.zh.thinking.push({ text: "旧文案", weight: 1 })', ctx);
  const r = buildCpRow('thinking', 0, { text: '新文案 {elapsed}', weight: '3', rarity: '25', tool: true, toolName: 'Read' });
  env.window.__cpRow = r.row;
  const out = vm.runInContext('rotCpSaveRow(window.__cpRow)', ctx);
  assert.ok(out && out.ph === 'thinking' && out.i === 0, 'save reports which row it wrote');
  const item = vm.runInContext('rotatorCfg.customPhrases.zh.thinking[0]', ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(item)), {
    text: '新文案 {elapsed}', weight: 3, rarity: 0.25, when: { tool: 'Read' }
  });
  // 保存写回了存储（rotCpSaveRow 内部直接改 cfg；saveRotatorConfig 由调用方 change 链执行）
});

test('panel click delegates: add appends an empty row, delete splices and clears the preview anchor', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window } = env;
  vm.runInContext('rotatorCfg.customPhrases.zh.running.push({ text: "要被删的", weight: 1 })', ctx);

  const panel = makeFakeElement('div');
  const card = makeFakeElement('div'); card.className = 'zu-rot-cp-card';
  const list = makeFakeElement('div'); list.className = 'zu-rot-cp-list'; list.setAttribute('data-cp-ph', 'running');
  const addBtn = makeFakeElement('button'); addBtn.className = 'zu-rot-btn zu-rot-cp-add'; addBtn.setAttribute('data-cp-add', 'running');
  card.appendChild(addBtn);
  card.appendChild(list);
  const r0 = buildCpRow('running', 0, { text: '要被删的' });
  list.appendChild(r0.row);
  panel.appendChild(card);
  window.__cpPanel = panel;

  // add：push 空草稿行并局部重建列表
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: (function(){ var b = null; return b })() }, null)', ctx), false, 'non-matching click falls through');
  const addTarget = addBtn;
  assert.equal(vm.runInContext(`zuRotatorPanelClick({ target: window.__cpPanel.querySelector('.zu-rot-cp-add') }, window.__cpPanel)`, ctx), true);
  void addTarget;
  assert.equal(vm.runInContext('rotatorCfg.customPhrases.zh.running.length', ctx), 2, 'add appends a draft row');
  assert.equal(vm.runInContext('rotatorCfg.customPhrases.zh.running[1].text', ctx), '', 'draft row starts empty');

  // del：splice + 预览锚清理
  vm.runInContext('rotCpPreview = { ph: "running", i: 0, text: "要被删的" }', ctx);
  const delBtn = makeFakeElement('button'); delBtn.className = 'zu-rot-btn zu-rot-cp-del';
  r0.row.appendChild(delBtn);
  assert.equal(vm.runInContext(`zuRotatorPanelClick({ target: (window.__cpRow0 = window.__cpRow0 || null) }, window.__cpPanel)`, ctx) === undefined, false, 'sanity');
  window.__cpDelBtn = delBtn;
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__cpDelBtn }, window.__cpPanel)', ctx), true);
  assert.equal(vm.runInContext('rotatorCfg.customPhrases.zh.running.length', ctx), 1, 'delete splices the row');
  assert.equal(vm.runInContext('rotCpPreview', ctx), null, 'preview anchor cleared when its row is deleted');
});

test('per-phrase preview: ▶ forces the bottom card to play that phrase and survives the rotation interval', () => {
  const env = makeRotatorEnv('zh', { typeSpeedMs: 0 });
  const { ctx, window, timers, advanceNow } = env;
  vm.runInContext('rotatorCfg.customPhrases.zh.running.push({ text: "冲鸭 {tps} t/s", weight: 1 })', ctx);

  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  panel.appendChild(stage);
  const list = makeFakeElement('div'); list.className = 'zu-rot-cp-list'; list.setAttribute('data-cp-ph', 'running');
  const r0 = buildCpRow('running', 0, { text: '冲鸭 {tps} t/s' });
  const playBtn = makeFakeElement('button'); playBtn.className = 'zu-rot-btn zu-rot-cp-play';
  r0.row.appendChild(playBtn);
  list.appendChild(r0.row);
  panel.appendChild(list);
  window.__cpPrevPanel = panel;
  env.state.settingsSec = 'rotator';
  panel.classList.add('open');
  vm.runInContext('zuRotatorSyncPanel(window.__cpPrevPanel)', ctx);

  // ▶：定向预览立刻接管（打字机 typeSpeedMs=0 → 一拍全显，占位符按预览 ctx 替换）
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: (window.__cpPrevPanel.querySelector(".zu-rot-cp-play")) }, window.__cpPrevPanel)', ctx), true);
  // 跨 realm 对象不能与字面量 deepEqual（原型不同）：逐字段断言
  const anchor = vm.runInContext('rotCpPreview', ctx);
  assert.ok(anchor && anchor.ph === 'running' && anchor.i === 0 && anchor.text === '冲鸭 {tps} t/s', 'preview anchor set');
  advanceNow(200);
  const ivs = [...timers.values()].filter(t => t.interval && t.ms === 65);
  ivs[ivs.length - 1].fn();
  const lbl = stage.querySelector('.zu-rotator-active-label');
  assert.equal(lbl.textContent, '冲鸭 42.5 t/s', `forced preview renders the phrase with live placeholders, got "${lbl.textContent}"`);

  // 驻留：超过轮播间隔也不被随机换条顶掉
  advanceNow(8000);
  ivs[ivs.length - 1].fn();
  assert.equal(stage.querySelector('.zu-rotator-active-label').textContent, '冲鸭 42.5 t/s', 'forced preview persists past the interval');

  // ■：再点同一条恢复随机轮播（按钮符号已翻回 ▶）
  assert.equal(playBtn.textContent, '■', 'playing row shows the stop glyph');
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__cpPrevPanel.querySelector(".zu-rot-cp-play") }, window.__cpPrevPanel)', ctx), true);
  assert.equal(vm.runInContext('rotCpPreview', ctx), null, 'second click stops the forced preview');
  assert.equal(playBtn.textContent, '▶', 'glyph flips back to play');

  // 失配自清：数据被改后锚失效，不再强制
  vm.runInContext('rotCpPreview = { ph: "running", i: 0, text: "冲鸭 {tps} t/s" }; rotatorCfg.customPhrases.zh.running[0].text = "改掉了"', ctx);
  assert.equal(vm.runInContext('rotCpPreviewValid()', ctx), null, 'anchor invalidated when the phrase text no longer matches');
  window.__zusageRotatorDispose();
});

test('clicking a placeholder chip inserts the token into the last edited text box at the cursor', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window } = env;
  const panel = makeFakeElement('div');
  const r0 = buildCpRow('thinking', 0, { text: '思考中 ' });
  r0.text.selectionStart = r0.text.value.length;
  r0.text.selectionEnd = r0.text.value.length;
  const chip = makeFakeElement('button'); chip.className = 'zu-rot-cp-chip'; chip.setAttribute('data-cp-chip', '{elapsed}');
  panel.appendChild(r0.row);
  panel.appendChild(chip);
  window.__cpChipPanel = panel;

  // 未 change 过：兜底取面板内第一个文案框
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__cpChipPanel.querySelector(".zu-rot-cp-chip") }, window.__cpChipPanel)', ctx), true);
  assert.equal(r0.text.value, '思考中 {elapsed}', 'chip token appended to the focused text box');

  // 文本模式切换往返：卡片重渲染后模式按钮与视图同步
  const modeBtn = makeFakeElement('button'); modeBtn.className = 'zu-rot-btn zu-rot-cp-mode';
  const card = makeFakeElement('div'); card.className = 'zu-rot-cp-card';
  panel.appendChild(modeBtn);
  panel.appendChild(card);
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__cpChipPanel.querySelector(".zu-rot-cp-mode") }, window.__cpChipPanel)', ctx), true);
  assert.equal(vm.runInContext('rotCpTextMode', ctx), true, 'mode toggled to text');
  assert.equal(modeBtn.textContent, '返回可视化编辑', 'mode button label flipped');
  assert.ok(card.innerHTML.indexOf('zu-rot-custom-thinking') >= 0, 'card re-rendered as textareas');
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__cpChipPanel.querySelector(".zu-rot-cp-mode") }, window.__cpChipPanel)', ctx), true);
  assert.equal(vm.runInContext('rotCpTextMode', ctx), false, 'mode toggled back to visual');
});

test('visual drafts with empty text never reach the rotation pool', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  vm.runInContext('rotatorCfg.customPhrases.zh.running.push({ text: "", weight: 1 })', ctx);
  const pool = vm.runInContext('getMergedPhrasePool("running", "zh", new Date())', ctx);
  assert.ok(pool.every(p => p.text !== ''), 'empty draft rows are filtered from the pool');
});

test('quick hover tips: pure CSS hover pseudo-element on data-tip targets (host event interception cannot break CSS hover)', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('data-tip=') > 0, 'data-tip attributes present');
  assert.ok(html.indexOf('zu-rot-tipt') > 0, 'tooltip target marks present');
  assert.equal(html.indexOf(' title='), -1, 'no native title attributes left in the section');

  // 纯 CSS 契约：hover 伪元素以 data-tip 为内容源（零事件监听，宿主 stopPropagation 拦不住 CSS hover）
  const css = vm.runInContext('rotatorStyleEl.textContent', ctx);
  assert.ok(css.indexOf('.zu-rot-tipt{position:relative}') >= 0, 'anchor positioning rule present');
  assert.ok(css.indexOf('.zu-rot-tipt:hover::after{content:attr(data-tip)') >= 0, 'hover pseudo-element rule present');
  assert.ok(css.indexOf('bottom:calc(100% + 6px)') >= 0, 'tooltip pops upward (scroll-container bottom clipping)');
  assert.ok(css.indexOf('pointer-events:none') >= 0, 'pseudo-element never traps the pointer');
  assert.ok(css.indexOf('.zu-rot-cp-row .zu-rot-tipt:hover::after') >= 0 && css.indexOf('.zu-settings .cap .zu-rot-tipt:hover::after') >= 0, 'right-aligned variants for row/cap targets');
  // cap 行贴 .zu-settings-body（overflow:auto）顶缘：气泡必须翻到触发元素下方，向上弹被滚动区裁剪（v315 用户实报）
  assert.ok(css.indexOf('.zu-settings .cap .zu-rot-tipt:hover::after{left:auto;right:0;bottom:auto;top:calc(100% + 6px)}') >= 0, 'cap tips flip below the trigger to dodge scroll-container top clipping');
  assert.equal(css.indexOf('.zu-rot-tip{'), -1, 'JS tooltip float layer removed');
  assert.equal(vm.runInContext('typeof rotTipShow', ctx), 'undefined', 'no JS tooltip chain left');
});

test('header credit button: CSS-only hint and upstream repo link via openExternal bridge', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window } = env;
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('class="zu-rot-btn zu-rot-credit zu-rot-tipt"') > 0, 'credit button present in the section header');
  assert.ok(html.indexOf('>原作者<') > 0, 'zh label present');
  assert.ok(html.indexOf('https://github.com/01Virex/dsh-status-rotator') === -1, 'URL not inlined into section HTML');

  window.__creditBtn = { closest: sel => (sel === '.zu-rot-credit' ? window.__creditBtn : null) };
  const seen = [];
  window.zcode = { openExternal: u => { seen.push(u); } };
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__creditBtn }, null)', ctx), true, 'credit click handled');
  assert.deepEqual(seen, ['https://github.com/01Virex/dsh-status-rotator'], 'opens the upstream repo via the openExternal bridge');

  delete window.zcode;
  const opened = [];
  window.open = (u, target, feat) => { opened.push([u, target, feat]); return null; };
  assert.equal(vm.runInContext('zuRotatorPanelClick({ target: window.__creditBtn }, null)', ctx), true, 'credit click handled without bridge');
  assert.deepEqual(opened, [['https://github.com/01Virex/dsh-status-rotator', '_blank', 'noopener']], 'falls back to window.open without the bridge');
});

test('review fix: handwritten explicit-false conditions survive visual-mode save and render unchecked', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  // 显式 false（tool=false=仅无工具时 / firstTurn=false / retry=false）：勾选框不勾，保存保留原值
  const kept = vm.runInContext(`rotCpBuildItem(
    { text: 'x', when: { tool: false, firstTurn: false, retry: false, pending: 1 } },
    { text: 'x', weight: '1', rarity: '100', tool: false, toolName: '', first: false, retry: false, retryNum: '' }
  )`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(kept.when)), { tool: false, firstTurn: false, retry: false, pending: 1 },
    'unchecked visual boxes must NOT flip/delete explicit false conditions (old build silently dropped them)');
  // 勾选态渲染：false 不渲染为已勾选（旧 !== undefined 判定把 tool=false 画成勾选并翻转语义）
  const row = vm.runInContext(`rotCpRowHtml('thinking', 0)`, ctx);
  void row;
  const ctx2 = env.ctx;
  vm.runInContext(`rotatorCfg.customPhrases.zh.thinking = [{ text: 'x', when: { tool: false, retry: false } }]`, ctx2);
  const html = vm.runInContext(`rotCpRowHtml('thinking', 0)`, ctx2);
  assert.ok(!html.includes('zu-rot-cp-toolcb" checked') && !html.includes('zu-rot-cp-toolcb checked'), 'tool=false renders unchecked');
  assert.ok(!html.includes('zu-rot-cp-retrycb" checked') && !html.includes('zu-rot-cp-retrycb checked'), 'retry=false renders unchecked');
  assert.match(html, /tool=false、retry=false|tool=false/, 'false conditions listed in the advanced-conditions note');
});

test('review fix: phrase when: keys are whitelisted and unknown keys never reach the note HTML unescaped', () => {
  const env = makeRotatorEnv('zh');
  const { ctx } = env;
  // 白名单：未知键直接丢弃（matchesPhraseWhen 消费集之外的键无语义，只会经提示行进 innerHTML）
  const parsed = vm.runInContext(`parsePhraseLine('x | when:<img src=x onerror=alert(1)>=1,hour=9-18')`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.when || {})), { hour: '9-18' }, 'unknown when-key dropped by whitelist');
  // 纵深防御：存量畸形键（白名单前已入库）经提示行必须转义，不产生可执行标签
  vm.runInContext(`rotatorCfg.customPhrases.zh.thinking = [{ text: 'x', when: { '<img src=x onerror=alert(1)>': 1 } }]`, ctx);
  const html = vm.runInContext(`rotCpRowHtml('thinking', 0)`, ctx);
  assert.ok(!html.includes('<img src=x'), 'raw tag from stored key never reaches innerHTML');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'stored key is entity-escaped in the note');
});

/* 规则 30（取代原「关闭态 1s 节流」）：关闭态零挂载的用例统一见文末「规则 30」段。 */

/* ---------- 宿主中途改写同节点文案：重拍分支与还原路径（v330 之后补的设防） ---------- */
test('host rewrites the mounted label: snapshot re-takes; host mode A→B→A ends on A; empty beat is not a rewrite', () => {
  const env = makeRotatorEnv('zh');
  const { window, body, timers, advanceNow } = env;
  const api = window.__zusageStatusRotator;
  const { label } = buildChatRow(body, '工作中...');
  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  const tick = [...timers.values()].filter(t => t.interval && t.ms === 65).pop().fn;

  // phrases 模式：宿主改写文案（≠我方最后写入、≠已存快照）→ 快照重拍为新文案，显示仍写回词组
  advanceNow(100); tick();
  label.textContent = '换个说法';
  advanceNow(100); tick();
  assert.equal(label.getAttribute('data-zu-host-label'), '换个说法', 'snapshot follows the host rewrite');
  assert.notEqual(label.textContent, '换个说法', 'phrases mode keeps showing the phrase');
  api.setConfig({ enabled: false });
  assert.equal(label.textContent, '换个说法', 'disable restores the re-taken host text, not the pre-rewrite one');

  // host 模式 A→B→A：每拍重拍，最终快照与显示都是 A（重拍不更新基准时快照会停在 B）
  api.setConfig({ labelSource: 'host', enabled: true, typeSpeedMs: 0 });
  advanceNow(100); tick();
  label.textContent = 'B 文案';
  advanceNow(100); tick();
  assert.equal(label.getAttribute('data-zu-host-label'), 'B 文案');
  assert.equal(label.textContent, 'B 文案', 'host mode shows the latest host text');
  label.textContent = 'A 文案';
  advanceNow(100); tick();
  assert.equal(label.getAttribute('data-zu-host-label'), 'A 文案', 'snapshot follows back to A');
  assert.equal(label.textContent, 'A 文案');
  api.setConfig({ enabled: false });
  assert.equal(label.textContent, 'A 文案');

  // 文本被清空一拍：空串不是宿主改写，快照不变（清空常见于宿主重渲染的中间态）
  api.setConfig({ labelSource: 'host', enabled: true, typeSpeedMs: 0 });
  advanceNow(100); tick();
  label.textContent = '';
  advanceNow(100); tick();
  assert.equal(label.getAttribute('data-zu-host-label'), 'A 文案', 'empty beat does not re-snapshot');
  assert.equal(label.textContent, 'A 文案', 'host text is written back after the empty beat');
});

test('phrases 模式直接关闭（不经 host 模式中转）：耗时格恢复可见、激活类摘除', () => {
  const { window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const { label, clock } = buildChatRow(body, '工作中...');
  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  assert.equal(clock.style.display, 'none');
  assert.ok(label.classList.contains('zu-rotator-active-label'));
  api.setConfig({ enabled: false });
  assert.equal(clock.style.display, '', 'clock restored on direct disable');
  assert.equal(label.classList.contains('zu-rotator-active-label'), false, 'active label class removed');
});

/* ---------- v347 附加工作时长与悬停提示（status-rotator-work-duration.md（git 历史）；
 * 性能预算 specs/perf-lag-reduction.md 规则 17）---------- */

test('v347 defaults: appendWorkDuration defaults on; explicit false survives; dirty value falls back', () => {
  const fresh = makeRotatorEnv('zh');
  assert.equal(vm.runInContext('rotatorCfg.appendWorkDuration', fresh.ctx), true, 'defaults on (2026-11-14 用户规格)');
  const optedOut = makeRotatorEnv('zh', { appendWorkDuration: false });
  assert.equal(vm.runInContext('rotatorCfg.appendWorkDuration', optedOut.ctx), false, 'persisted explicit opt-out survives');
  const dirty = makeRotatorEnv('zh', { appendWorkDuration: 'yes' });
  assert.equal(vm.runInContext('rotatorCfg.appendWorkDuration', dirty.ctx), true, 'non-boolean falls back to the default');
});

test('v347 formatWorkDuration mirrors the host formatConversationWorkDuration across all buckets', () => {
  const { ctx } = makeRotatorEnv('zh');
  const fmt = (lang, ms) => vm.runInContext(`formatWorkDuration(${JSON.stringify(lang)}, ${ms})`, ctx);
  assert.equal(fmt('zh', 125000), '2 分 5 秒');
  assert.equal(fmt('zh', 42000), '42 秒');
  assert.equal(fmt('zh', 3780000), '1 时 3 分');
  assert.equal(fmt('zh', 3723000), '1 时 2 分', 'three non-zero units are capped at the first two (review V2)');
  assert.equal(fmt('zh', 60000), '1 分', 'seconds=0 with a higher unit is not listed');
  assert.equal(fmt('zh', 93600000), '1 天 2 时', 'first two units win across the day boundary');
  assert.equal(fmt('zh', 500), '1 秒', 'sub-second rounds up to the 1s floor');
  assert.equal(fmt('zh', 1500), '2 秒', 'rounds up past the half-second boundary (review V1)');
  assert.equal(fmt('en', 400), '1s', 'sub-second rounds up to the 1s floor (en)');
  assert.equal(fmt('en', 125000), '2m 5s');
  assert.equal(fmt('en', 3780000), '1h 3m');
  assert.equal(fmt('en', 3723000), '1h 2m', 'three non-zero units are capped at the first two (en)');
  assert.equal(fmt('en', 93600000), '1d 2h');
});

test('v347 mount: duration span after the label, tooltip independent of the toggle, restore cleans both', () => {
  const { window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const { chatRow, label } = buildChatRow(body, '工作中...');

  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  const span = label.nextElementSibling;
  assert.ok(span && span.classList.contains('zu-rotator-elapsed'), 'duration span inserted right after the label');
  assert.ok(/^工作中 /.test(span.textContent), `span shows the host-format duration, got "${span.textContent}"`);
  assert.equal(span.textContent, chatRow.getAttribute('data-tip'), 'tooltip shares the same text as the span');
  assert.ok(chatRow.classList.contains('zu-rot-livetip'), 'tooltip class on the row (v349: outside the label filter scope)');
  assert.equal(label.getAttribute('data-tip'), null, 'no legacy tip left on the label');
  assert.equal(label.getAttribute('title'), null, 'no native title on the label');

  // host 模式：span 摘除（宿主耗时格本就显示），tooltip 仍在（独立于开关①）
  api.setConfig({ labelSource: 'host' });
  assert.equal(chatRow.querySelector('.zu-rotator-elapsed'), null, 'span removed in host mode');
  assert.ok(chatRow.hasAttribute('data-tip'), 'tooltip stays in host mode');

  // 关闭还原：span 与 tooltip 一并摘除
  api.setConfig({ enabled: false });
  assert.equal(chatRow.querySelector('.zu-rotator-elapsed'), null, 'span removed on restore');
  assert.equal(chatRow.hasAttribute('data-tip'), false, 'row data-tip cleaned on restore');
  assert.equal(chatRow.classList.contains('zu-rot-livetip'), false, 'tooltip class cleaned on restore');
  assert.equal(label.hasAttribute('data-tip'), false, 'label legacy tip stays clean');
});

test('v347 mount works on the 3.18.0 loading row structure (label renamed; host-client parity)', () => {
  const { window, body } = makeRotatorEnv('zh');
  const api = window.__zusageStatusRotator;
  const { chatRow, label } = buildChatRow3180(body, '工作中');

  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  const span = label.nextElementSibling;
  assert.ok(span && span.classList.contains('zu-rotator-elapsed'), 'duration span inserted after the renamed label');
  assert.ok((chatRow.getAttribute('data-tip') || '').startsWith('工作中'), 'tooltip carried by the row (v349)');
  assert.ok(chatRow.classList.contains('zu-rot-livetip'), 'tooltip class on the row');
  assert.equal(label.getAttribute('data-tip'), null, 'no legacy tip on the renamed label');

  api.setConfig({ appendWorkDuration: false });
  assert.equal(chatRow.querySelector('.zu-rotator-elapsed'), null, 'span removed on toggle off (new structure)');
  assert.ok(chatRow.hasAttribute('data-tip'), 'tooltip independent of the toggle (new structure)');

  api.setConfig({ enabled: false });
  assert.equal(chatRow.querySelector('.zu-rotator-elapsed'), null, 'span removed on restore (new structure)');
  assert.equal(chatRow.hasAttribute('data-tip'), false, 'row tip cleaned on restore (new structure)');
  assert.equal(chatRow.classList.contains('zu-rot-livetip'), false, 'tooltip class cleaned (new structure)');
  assert.equal(label.textContent, '工作中', 'host text restored on the renamed label');
});

test('GitCode #1: switching back to a running session keeps "工作中 X 秒" on the start the instance remembered while the bridge rebinds; stats.startedAt still wins and other panes never lend theirs', () => {
  /* 切走再切回后，桥要到下一拍心跳才重绑：这段时间实例交不出 stats（rotatorStats().stats 为 null），只带着
   * 该会话本轮记下的起点（rotatorStats().startedAt）。轮播此前只认 stats.startedAt 与模块级锚点，锚点又已在
   * 切走时清零，于是从 0 重计。全链路（真实桥合成分支）见 overlay-bridge.test.cjs ㉓c。 */
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, advanceNow, now } = env;
  const api = window.__zusageStatusRotator;
  const { chatRow, label } = buildChatRow(body, '工作中');

  ctx.__tStart = now() - 300000;
  vm.runInContext('instances.length = 0; instances.push({ rotatorStats: function () { return { stats: null, startedAt: __tStart }; } });', ctx);
  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  let span = label.nextElementSibling;
  assert.ok(span && span.classList.contains('zu-rotator-elapsed'), 'duration span mounted');
  assert.equal(span.textContent, '工作中 5 分', '重绑前：时长锚实例记下的本轮起点，不从 0 重计');
  advanceNow(7000);
  api.setConfig({ enabled: true });
  assert.equal(span.textContent, '工作中 5 分 7 秒', '继续累计');

  // 旧宿主形状：重绑后 stats 到位但不带 startedAt（activeWorks 无起点）→ 沿用重绑前已播下的锚点，不回退
  vm.runInContext('instances.length = 0; instances.push({ rotatorStats: function () { return { stats: { complete: false, characterRate: 0 } }; } });', ctx);
  api.setConfig({ enabled: true });
  assert.equal(span.textContent, '工作中 5 分 7 秒', 'stats 不带起点：沿用重绑前已播下的锚点');

  // 重绑后 stats 到位：stats.startedAt 接管，实例带的起点不与之抢
  ctx.__tStats = now() - 100000;
  ctx.__tOther = now() - 900000;
  vm.runInContext('instances.length = 0; instances.push({ rotatorStats: function () { return { stats: { complete: false, characterRate: 0, startedAt: __tStats }, startedAt: __tOther }; } });', ctx);
  api.setConfig({ enabled: true });
  assert.equal(span.textContent, '工作中 1 分 40 秒', 'stats.startedAt 优先于实例带的起点');

  // 多分栏：已有活跃 stats 时，别家窗格实例带的起点不混入（活跃 stats 自己不带起点 → 回落首见起算）
  chatRow.remove();
  api.setConfig({ enabled: false });   // 无 loading 行：模块级锚点复位，下一场景从干净态起算
  body.appendChild(chatRow);
  ctx.__tOtherPane = now() - 500000;
  vm.runInContext('instances.length = 0; instances.push({ rotatorStats: function () { return { stats: null, startedAt: __tOtherPane }; } }, { rotatorStats: function () { return { stats: { complete: false, characterRate: 0 } }; } });', ctx);
  api.setConfig({ enabled: true });
  span = label.nextElementSibling;
  assert.equal(span.textContent, '工作中 1 秒', '不借别家窗格的起点');
});

test('GitCode #1: with several panes each carrying a remembered start and none running, the rotator takes the first one it is given', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, now } = env;
  const api = window.__zusageStatusRotator;
  const { chatRow, label } = buildChatRow(body, '工作中');

  ctx.__tFirst = now() - 300000;   // 首个实例：5 分钟前
  ctx.__tLast = now() - 120000;    // 其后一个实例：2 分钟前
  vm.runInContext('instances.length = 0; instances.push(' +
    '{ rotatorStats: function () { return { stats: null, startedAt: __tFirst }; } },' +
    '{ rotatorStats: function () { return { stats: null, startedAt: __tLast }; } });', ctx);
  api.setConfig({ enabled: true, typeSpeedMs: 0 });
  const span = label.nextElementSibling;
  assert.equal(span.textContent, '工作中 5 分', '取首个给出起点的实例：不被后面的覆盖');
});

test('v347 perf rule 17: same-second ticks write nothing; second rollover writes once; no added document queries', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, timers, advanceNow } = env;
  const doc = env.document;
  const api = window.__zusageStatusRotator;
  const { chatRow, label } = buildChatRow(body, '工作中...');

  let qsaCalls = 0;
  const rawQsa = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = sel => { qsaCalls++; return rawQsa(sel); };

  api.setConfig({ enabled: true, typeSpeedMs: 0, whaleTail: false });
  const tick = [...timers.values()].filter(t => t.interval && t.ms === 65).pop().fn;
  const span = label.nextElementSibling;
  assert.ok(span && span.classList.contains('zu-rotator-elapsed'), 'span mounted before the gating measurements');

  // 写计数探针：textContent 用 defineProperty 覆盖夹具的 get/set 属性后计数
  function spyWrites(el) {
    const counts = { text: 0, attr: 0, cls: 0 };
    const rawSetAttr = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => { counts.attr++; rawSetAttr(k, v); };
    const cls = el.classList;
    const rawAdd = cls.add.bind(cls);
    const rawRemove = cls.remove.bind(cls);
    cls.add = (...a) => { counts.cls++; return rawAdd(...a); };
    cls.remove = (...a) => { counts.cls++; return rawRemove(...a); };
    let tv = el.textContent;
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get: () => tv,
      set: v => { counts.text++; tv = String(v == null ? '' : v); }
    });
    return counts;
  }
  const spanW = spyWrites(span);
  const labelW = spyWrites(label);
  // data-tip 专项计数：行上另有既有代码每拍无条件写的 slot 标记（setAttribute 同值 DOM no-op），
  // 整表 attr 计数会把非本功能写入混进来
  let tipWrites = 0;
  const rawRowSetAttr = chatRow.setAttribute.bind(chatRow);
  chatRow.setAttribute = (k, v) => { if (k === 'data-tip') tipWrites++; return rawRowSetAttr(k, v); };

  advanceNow(70); tick();   // 同一秒内（elapsed ~140ms < 1s）
  advanceNow(70); tick();
  assert.deepEqual(spanW, { text: 0, attr: 0, cls: 0 }, 'same-second ticks write nothing to the span');
  assert.equal(labelW.text, 0, 'same-second ticks write nothing to the label text (static phrase)');
  assert.equal(labelW.attr, 0, 'same-second ticks write nothing to label attributes');
  assert.equal(tipWrites, 0, 'same-second ticks write nothing to the row tooltip');
  const qsaBefore = qsaCalls;
  advanceNow(70); tick();
  assert.equal(qsaCalls - qsaBefore, 1, 'one whole-document rows scan per tick — the duration span adds none');

  advanceNow(1500); tick();   // 秒跨变（宿主 round 进位：elapsed ~1.71s → 「2 秒」）→ 恰各一次写
  assert.equal(spanW.text, 1, 'second rollover writes the span once');
  assert.equal(tipWrites, 1, 'second rollover writes the row tooltip once');
  // 注：labelW.cls 不在此断言——既有代码每拍无条件 classList.add("zu-rotator-active-label")
  // （对已存在类是 DOM no-op，非本功能写入）；本功能的类操作门控由源码契约测试锁定。

  api.setConfig({ appendWorkDuration: false });
  assert.equal(chatRow.querySelector('.zu-rotator-elapsed'), null, 'span removed when the toggle is off');
  assert.ok(chatRow.hasAttribute('data-tip'), 'tooltip independent of the toggle');
});

test('v347 panel: append-duration checkbox rendered, synced and saved through the change chain', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, storage } = env;
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('zu-rot-append-duration') > 0, 'checkbox present in the rotator section');
  assert.ok(html.indexOf('追加工作时长') > 0, 'zh label present');
  assert.equal(html.indexOf(' title='), -1, 'no native title attributes');

  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  panel.appendChild(stage);
  const cb = makeFakeElement('input');
  cb.className = 'zu-rot-append-duration';
  panel.appendChild(cb);
  window.__adPanel = panel;
  vm.runInContext('zuRotatorSyncPanel(window.__adPanel)', ctx);
  assert.equal(cb.checked, true, 'syncPanel checks the box per the default-on config');

  cb.checked = false;
  window.__adCb = cb;
  assert.equal(vm.runInContext('zuRotatorPanelChange({ target: window.__adCb }, window.__adPanel)', ctx), true, 'change handled');
  window.__adCb = null;
  assert.equal(vm.runInContext('rotatorCfg.appendWorkDuration', ctx), false, 'config updated');
  const saved = JSON.parse(storage['zusage3.rotator2'] || '{}');
  assert.equal(saved.appendWorkDuration, false, 'persisted through saveRotatorConfig');
  window.__adPanel = null;
});

/* 实时速度段（status-rotator-work-duration.md（git 历史） 实时速度段）：逐行绑定窗格会话——
 * 子代理行取 subRate 槽位实时估算（3s 新鲜度），主会话行取字符流估算；无会话均值回退
 * （静态 avg 曾让全部行恒显同值，用户实报「一直是 76」已撤）。 */
function pushLiveRotatorInstance(ctx, characterRate, avgTps, slots, mainSid) {
  ctx.__tCharRate = characterRate;
  ctx.__tAvg = avgTps;
  ctx.__tSlots = slots || {};
  ctx.__tMainSid = mainSid || '';
  vm.runInContext('instances.length = 0; instances.push({ rotatorStats: function () { return { stats: { complete: false, characterRate: __tCharRate, startedAt: Date.now() }, session: { sid: __tMainSid, avg_tps: __tAvg } }; }, subRateSlots: function () { return __tSlots; } })', ctx);
}

test('live speed segment binds per pane: sub-agent rows use their slot estimate, main rows use streaming, static avg never shows', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, advanceNow } = env;
  const api = window.__zusageStatusRotator;
  const mainBits = buildChatRow3180(body, '工作中');   // 无窗格祖先 → 按主会话行处理
  const pane = makeFakeElement('div');
  pane.setAttribute('data-session-id', 'sess_subagent_X');
  const subBits = buildChatRow3180(pane, '工作中');
  body.appendChild(pane);

  const tNow = vm.runInContext('Date.now()', ctx);   // VM 假时钟：槽位新鲜度按 VM 时间算
  ctx.tpsBand = function (v) { return v >= 88 ? { cls: 'ok' } : { cls: 'warm' }; };   // tpsBand plumbing 桩（02 分片不在本切片；真实档位映射由 overlay-tps-band 锁）
  pushLiveRotatorInstance(ctx, 137, 76, { sess_subagent_X: { rate: 88.8, at: tNow } }, 'sess_main');
  api.setConfig({ enabled: true, whaleTail: false, typeSpeedMs: 0 });
  assert.equal(mainBits.label.nextElementSibling.className, 'zu-rotator-elapsed', 'elapsed span still first');
  assert.equal(mainBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '68.5 t/s', 'main pane row uses the streaming estimate (characterRate/2)');
  assert.equal(mainBits.label.nextElementSibling.nextElementSibling.firstChild.className, 'warm', 'tpsBand plumbing: stub cls lands on the inner span');
  assert.equal(subBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '88.8 t/s', 'sub-agent row uses its own slot estimate, not the global context');
  assert.equal(subBits.label.nextElementSibling.nextElementSibling.firstChild.className, 'ok', 'tpsBand plumbing: per-row rate drives the stub cls (88.8 ≥ 88)');
  assert.equal(mainBits.label.nextElementSibling.nextElementSibling.classList.contains('zu-light'), false, 'dark theme keeps the deep band colors');
  vm.runInContext('document.documentElement.classList.remove("dark")', ctx);
  api.setConfig({ appendWorkDuration: true });
  assert.equal(mainBits.label.nextElementSibling.nextElementSibling.classList.contains('zu-light'), true, 'light theme adds zu-light for the deepened band group');
  vm.runInContext('document.documentElement.classList.add("dark")', ctx);
  api.setConfig({ appendWorkDuration: true });
  assert.equal(mainBits.label.nextElementSibling.nextElementSibling.classList.contains('zu-light'), false, 'dark toggle removes zu-light (contains-gated writes)');

  /* 串值负向锁（变异②）：主会话在流式 + 该子代理槽位过期——子行必须保持隐藏（不得
   * 回退主会话字符流），主行照显；全文档仅主行一枚速度段 */
  pushLiveRotatorInstance(ctx, 137, 76, { sess_subagent_X: { rate: 88.8, at: tNow - 4000 } }, 'sess_main');
  api.setConfig({ appendWorkDuration: true });
  const spdAll = body.querySelectorAll('.zu-rotator-speed');
  assert.equal(spdAll.length, 1, 'stale sub slot with streaming main: only the main pane row keeps a speed segment');
  assert.equal(spdAll[0], mainBits.label.nextElementSibling.nextElementSibling, 'the surviving segment belongs to the main pane row');
  assert.equal(spdAll[0].firstChild.textContent, '68.5 t/s', 'main row still shows its own streaming estimate');
  assert.equal(subBits.label.nextElementSibling.classList.contains('zu-rotator-speed'), false, 'independent per-row lock: the sub pane carries no speed segment (not folded into the count assertion)');

  /* 静态均值回归锁（变异③）：字符流停、槽位过期（4s 前）——即便会话 avg_tps=76 也不显示 */
  pushLiveRotatorInstance(ctx, 0, 76, { sess_subagent_X: { rate: 88.8, at: tNow - 4000 } }, 'sess_main');
  api.setConfig({ appendWorkDuration: true });
  assert.equal(body.querySelectorAll('.zu-rotator-speed').length, 0, 'no live rate on either row → both segments absent despite session avg_tps=76');

  /* 静态均值回归锁：字符流停、槽位过期（4s 前）——即便会话 avg_tps=76 也不显示 */
  pushLiveRotatorInstance(ctx, 0, 76, { sess_subagent_X: { rate: 88.8, at: tNow - 4000 } }, 'sess_main');
  api.setConfig({ appendWorkDuration: true });
  assert.equal(body.querySelectorAll('.zu-rotator-speed').length, 0, 'no live rate on either row → both segments absent despite session avg_tps=76');

  /* 主会话窗格 sid 行走 liveTps；子代理行新鲜槽位恢复即显示 */
  pushLiveRotatorInstance(ctx, 137, 76, { sess_subagent_X: { rate: 88.8, at: tNow } }, 'sess_main');
  const paneMain = makeFakeElement('div');
  paneMain.setAttribute('data-session-id', 'sess_main');
  const paneMainBits = buildChatRow3180(paneMain, '工作中');
  body.appendChild(paneMain);
  api.setConfig({ appendWorkDuration: true });
  assert.equal(paneMainBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '68.5 t/s', 'pane carrying the main session id falls to the streaming estimate');
  assert.equal(subBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '88.8 t/s', 'fresh slot estimate returns');

  /* 每行至多 1 次写/秒（固定时钟下跨值不重写；门控释放半程：推进 1s 后恰好补写新值） */
  pushLiveRotatorInstance(ctx, 200, 76, { sess_subagent_X: { rate: 88.8, at: tNow } }, 'sess_main');
  api.setConfig({ appendLiveSpeed: true });
  assert.equal(paneMainBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '68.5 t/s', 'value change inside the same second does not rewrite (1 write/s per row)');
  advanceNow(1000);
  api.setConfig({ appendLiveSpeed: true });
  assert.equal(paneMainBits.label.nextElementSibling.nextElementSibling.firstChild.textContent, '100.0 t/s', 'gate releases after 1s and rewrites to the pending value exactly once');

  api.setConfig({ appendLiveSpeed: false });
  assert.equal(body.querySelectorAll('.zu-rotator-speed').length, 0, 'config toggle removes every speed span');

  pushLiveRotatorInstance(ctx, 137, 76, {}, 'sess_main');
  api.setConfig({ appendLiveSpeed: true, labelSource: 'host' });
  assert.equal(body.querySelectorAll('.zu-rotator-speed').length, 0, 'host mode never appends');

  pushLiveRotatorInstance(ctx, 0, 76, { sess_subagent_X: { rate: 11.1, at: tNow } }, 'sess_main');
  api.setConfig({ appendWorkDuration: false, labelSource: 'phrases' });
  assert.equal(subBits.label.nextElementSibling.className, 'zu-rotator-speed', 'speed span falls back to right after the label when the elapsed span is off');

  api.setConfig({ enabled: false });
  assert.equal(body.querySelectorAll('.zu-rotator-speed').length, 0, 'restore clears every speed span');
});

/* v443 词包池覆盖锁：各相×语言至少一条 {tps} 是 16 包时代的全库性质；规则 30 只留默认包 coding 后，
 * running / thinking 相的 {tps} 条目借自归档的摸鱼包（逐字，含权重），所以原断言原样保留并加强——
 * 每相每语言那条 {tps} 必须来自唯一的内置包（防词包整理后某相只剩兜底句或只能靠自定义短语凑数）。 */
test('pack pool carries {tps} phrases in every phase and language', () => {
  const { ctx } = makeRotatorEnv('zh');
  for (const lang of ['zh', 'en']) {
    for (const phase of ['thinking', 'running', 'long']) {
      const pool = vm.runInContext('getMergedPhrasePool(' + JSON.stringify(phase) + ',' + JSON.stringify(lang) + ', new Date())', ctx);
      const builtin = pool.filter(p => p.pack === 'coding');
      assert.ok(builtin.length >= 1, lang + '/' + phase + ' pool carries builtin phrases');
      const tps = pool.filter(p => typeof p.text === 'string' && p.text.indexOf('{tps}') >= 0);
      assert.ok(tps.length >= 1, lang + '/' + phase + ' pool carries at least one {tps} phrase');
      assert.ok(builtin.some(p => typeof p.text === 'string' && p.text.indexOf('{tps}') >= 0),
        lang + '/' + phase + ': the {tps} phrase comes from the single builtin pack (v443 holds with one pack)');
    }
  }
});

test('live speed segment panel: checkbox rendered, synced and saved through the change chain', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, storage } = env;
  const html = vm.runInContext('zuRotatorSectionHtml(true)', ctx);
  assert.ok(html.indexOf('zu-rot-append-speed') > 0, 'checkbox present in the rotator section');
  assert.ok(html.indexOf('追加实时速度') > 0, 'zh label present');
  assert.ok(html.indexOf('zu-rot-append-speed') > html.indexOf('zu-rot-append-duration'), 'speed checkbox follows the duration checkbox');
  assert.equal(html.indexOf(' title='), -1, 'no native title attributes');

  const panel = makeFakeElement('div');
  const stage = makeFakeElement('div'); stage.className = 'zu-rot-prev-stage';
  panel.appendChild(stage);
  const cb = makeFakeElement('input');
  cb.className = 'zu-rot-append-speed';
  panel.appendChild(cb);
  window.__spPanel = panel;
  vm.runInContext('zuRotatorSyncPanel(window.__spPanel)', ctx);
  assert.equal(cb.checked, true, 'syncPanel checks the box per the default-on config');

  cb.checked = false;
  window.__spCb = cb;
  assert.equal(vm.runInContext('zuRotatorPanelChange({ target: window.__spCb }, window.__spPanel)', ctx), true, 'change handled');
  window.__spCb = null;
  assert.equal(vm.runInContext('rotatorCfg.appendLiveSpeed', ctx), false, 'config updated');
  const saved = JSON.parse(storage['zusage3.rotator2'] || '{}');
  assert.equal(saved.appendLiveSpeed, false, 'persisted through saveRotatorConfig');
  window.__spPanel = null;
});

test('v347 source contracts: zero queries/listeners/timers in the surface sync, static CSS bubble, folded restore selector', () => {
  const { ctx } = makeRotatorEnv('zh');
  const fnSrc = rotatorSlice.match(/function syncWorkDurationSurface\([\s\S]*?\n  \}/);
  assert.ok(fnSrc, 'syncWorkDurationSurface present in the shard');
  assert.ok(!/querySelector/.test(fnSrc[0]), 'span locating is nextElementSibling-only (zero document queries)');
  assert.ok(!/addEventListener|setInterval|setTimeout|MutationObserver/.test(fnSrc[0]), 'zero listeners/timers/observers');
  /* v443 实时速度段同款纪律：判位 nextElementSibling、零查询/监听/定时器（rowPaneSid 走
   * parentElement 上行 + contains 复验，不含 document 级调用）——两函数体拼接后统一断言 */
  const fnSpeed = rotatorSlice.match(/function rowPaneSid\([\s\S]*?\n  \}/);
  const fnSpeed2 = rotatorSlice.match(/function syncLiveSpeedSurface\([\s\S]*?\n  \}/);
  assert.ok(fnSpeed && fnSpeed2, 'rowPaneSid and syncLiveSpeedSurface present in the shard');
  assert.ok(!/querySelector|addEventListener|setInterval|setTimeout|MutationObserver/.test(fnSpeed[0] + fnSpeed2[0]), 'live-speed surface: nextElementSibling + parentElement walk only, zero queries/listeners/timers');
  assert.ok(/querySelectorAll\("\.zu-whale-tail-wrap,[^"]*\.zu-rotator-elapsed,\.zu-rotator-speed"\)/.test(rotatorSlice), 'span removal folded into the existing restore selector (elapsed + live speed)');
  assert.ok(!/label\.setAttribute\("data-tip"/.test(rotatorSlice), 'tip never written back onto the gradient label (v349 filter scope)');
  assert.ok(/row\.setAttribute\("data-tip"/.test(fnSrc[0]) && /row\.getAttribute\("data-tip"\) !== text/.test(fnSrc[0]), 'tooltip lives on the row, attr compare-gated');
  assert.ok(/contains\("zu-rot-livetip"\)\) row\.classList\.add/.test(fnSrc[0]) && /contains\("zu-rot-livetip"\)\) row\.classList\.remove/.test(fnSrc[0]), 'tooltip class ops are contains-gated (no unconditional class writes)');
  assert.equal((rotatorSlice.match(/setInterval\(/g) || []).length, 2, 'no new intervals (rotator tick + preview tick only; both behind the createVisibleInterval fallback)');
  assert.equal((rotatorSlice.match(/createVisibleInterval\(/g) || []).length, 4, 'rule 21: rotator-region intervals all go through createVisibleInterval（v508 起含项目图标轻对账拍；v536 起含账号管家胶囊 600ms 挂载对账，未启用零计时器；本分片区间新增周期面时顺延）');
  assert.ok(!/setInterval\([^)]*,\s*1000\)/.test(rotatorSlice), 'rule 30: the retired 1s closed-state throttle interval is gone');

  const css = vm.runInContext('rotatorStyleEl.textContent', ctx);
  assert.ok(css.indexOf('.zu-rot-livetip{position:relative}') >= 0, 'tooltip anchor rule present');
  assert.ok(css.indexOf('.zu-rot-livetip:hover::after{content:attr(data-tip)') >= 0, 'CSS-only tooltip rule present');
  assert.ok(/\.zu-rot-livetip:hover::after\{[^}]*pointer-events:none/.test(css), 'pseudo-element never traps the pointer');
  assert.ok(!/\.zu-rot-livetip[^{]*\{[^}]*animation/.test(css), 'no animation on the bubble (rule 17 ⑤)');
  /* v348 用户实报两连：文字隐形=text-fill-color 透明继承；样式=宿主原生 TooltipContent 规格与宿主变量绑定不变；
   * v509 起三条颜色声明外层包了设计 Token（var(--zu-ui-…, …)），内层宿主变量仍是断言对象——允许一层可选 Token 包装 */
  const TOK = 'var\\((?:--zu-ui-[a-z0-9-]+,)?var\\(';
  assert.ok(new RegExp('\\.zu-rot-livetip:hover::after\\{[^}]*-webkit-text-fill-color:' + TOK + '--color-tooltip-foreground').test(css), 'text-fill-color reset defeats the gradient-label transparent inheritance');
  assert.ok(new RegExp('\\.zu-rot-livetip:hover::after\\{[^}]*background:' + TOK + '--color-tooltip,').test(css), 'system tooltip background (bg-tooltip)');
  assert.ok(new RegExp('\\.zu-rot-livetip:hover::after\\{[^}]*border:1px solid ' + TOK + '--color-border,').test(css), 'system tooltip border (border-border)');
  assert.ok(!/\.zu-rot-livetip:hover::after\{[^}]*box-shadow/.test(css), 'no shadow on the bubble (native TooltipContent has none)');
});

/* ---------- 规则 30（specs/perf-lag-reduction.md，验收 19）：轮播关闭态零挂载 + 内置词包瘦身 ----------
 * 口径：关闭（缺省）时轮播运行时不建 rotatorTimer、不建 MutationObserver、不做任何轮播选择器的
 * querySelector(All)（文档级与元素级都算）；遗留 DOM 还原只剩本代启动时的一次性引导清理。 */

/* 启动前铺好的夹具：两行从未接管的宿主行（新旧结构）+ 一行上一代未及还原的接管痕迹 */
function bootRows(body) {
  const untouched = [buildChatRow(body, '工作中...'), buildChatRow3180(body, 'Thinking')];
  const residue = buildChatRow(body, '工作中...');
  residue.label.textContent = '正在修复修 bug 的 bug…';
  residue.label.setAttribute('data-zu-host-label', '工作中...');
  residue.label.setAttribute('data-zu-last-text', '正在修复修 bug 的 bug…');
  residue.label.classList.add('zu-rotator-active-label');
  residue.chatRow.setAttribute('data-zusage-rotator-slot', '1');
  residue.clock.style.display = 'none';
  residue.pixelGrid.style.display = 'none';
  const elapsed = makeFakeElement('span'); elapsed.className = 'zu-rotator-elapsed';
  const tail = makeFakeElement('span'); tail.className = 'zu-whale-tail-wrap';
  residue.label.insertAdjacentElement('afterend', elapsed);
  residue.chatRow.appendChild(tail);
  return { untouched, residue };
}
function assertUntouched(row, host, when) {
  assert.equal(row.label.textContent, host, 'untouched row keeps its host text ' + when);
  assert.equal(row.chatRow.hasAttribute('data-zusage-rotator-slot'), false, 'no slot marker ' + when);
  assert.equal(row.label.hasAttribute('data-zu-host-label'), false, 'no host snapshot ' + when);
  assert.equal(row.label.classList.contains('zu-rotator-active-label'), false, 'no active class ' + when);
}
function assertRestored(row, host, when) {
  assert.equal(row.label.textContent, host, 'label back to its own host text ' + when);
  assert.equal(row.label.hasAttribute('data-zu-host-label'), false, 'host snapshot removed ' + when);
  assert.equal(row.label.hasAttribute('data-zu-last-text'), false, 'write baseline removed ' + when);
  assert.equal(row.label.classList.contains('zu-rotator-active-label'), false, 'active class removed ' + when);
  assert.equal(row.chatRow.hasAttribute('data-zusage-rotator-slot'), false, 'slot marker removed ' + when);
  assert.equal(row.clock.style.display, '', 'host elapsed clock visible ' + when);
  assert.equal(row.pixelGrid.style.display, '', 'host spinner slot visible ' + when);
  assert.equal(row.chatRow.querySelector('.zu-whale-tail-wrap'), null, 'whale tail removed ' + when);
  assert.equal(row.chatRow.querySelector('.zu-rotator-elapsed'), null, 'duration span removed ' + when);
}
function assertTakenOver(row, host, when) {
  assert.equal(row.chatRow.getAttribute('data-zusage-rotator-slot'), '1', 'row claimed ' + when);
  assert.equal(row.label.getAttribute('data-zu-host-label'), host, 'host label snapshotted ' + when);
  assert.notEqual(row.label.textContent, host, 'phrase replaces the host label ' + when);
}

test('rule 30 zero-mount: rotator off (default) → rotatorTimer null, 0 observers, 0 rotator-selector queries after the one-time boot sweep', () => {
  let rows;
  const env = makeRotatorEnv('zh', null, null, { beforeEval: ({ body }) => { rows = bootRows(body); } });
  const { ctx } = env;

  // 一次性引导：启动时恰好各做一次全文档清理（loading 行 + 状态条速度格），残留行就地还原，从未接管的行不被碰
  const bootDoc = rotatorQueries(env.queryLog).filter(sel => sel.indexOf('[data-testid="chat-loading"]') === 0 || sel === '.zusage-root .zu-main');
  assert.deepEqual(bootDoc, ['[data-testid="chat-loading"],[data-zusage-rotator-slot]', '.zusage-root .zu-main'], 'boot sweep = exactly one whole-document pass per rotator surface');
  assertRestored(rows.residue, '工作中...', 'by the boot sweep');
  rows.untouched.forEach((row, i) => assertUntouched(row, i ? 'Thinking' : '工作中...', 'through the boot sweep'));

  // 引导之后：关闭态的每一个入口都不再触碰轮播选择器
  env.queryLog.length = 0;
  assert.equal(vm.runInContext('rotatorCfg.enabled', ctx), false, 'master switch defaults off');
  assert.equal(vm.runInContext('rotatorTimer', ctx), null, 'rotatorTimer never created while off');
  assert.equal(liveIntervals(env, 65).length, 0, 'no 65ms interval while off');
  assert.equal(rotatorObservers(env).length, 0, 'the rotator builds no MutationObserver');
  assert.deepEqual(env.visCalls, [], 'the rotator registers no interval at all');
  assert.equal(vm.runInContext('rotatorStyleEl.parentElement', ctx), null, 'rotator stylesheet stays unmounted while off');
  // 设置变更尾部 / setConfig / 状态条重建回调（08 分片）都是直调 rotatorMasterTick
  for (let i = 0; i < 6; i++) { env.advanceNow(700); vm.runInContext('rotatorMasterTick()', ctx); }
  env.window.__zusageStatusRotator.setConfig({ intervalMs: 2500 });
  for (let i = 0; i < 6; i++) { env.advanceNow(700); vm.runInContext('rotatorMasterTick()', ctx); }
  assert.deepEqual(rotatorQueries(env.queryLog), [], 'zero rotator-selector queries (document- and element-level) while off');
  assert.equal(vm.runInContext('rotatorTimer', ctx), null);
  assert.equal(liveIntervals(env, 65).length, 0);
  assert.equal(rotatorObservers(env).length, 0, 'still no rotator observer after closed-state ticks');
  assertRestored(rows.residue, '工作中...', 'after further closed-state ticks');
  rows.untouched.forEach((row, i) => assertUntouched(row, i ? 'Thinking' : '工作中...', 'after further closed-state ticks'));
});

test('rule 30: a user who never wrote rotator settings gets nothing persisted by the closed state', () => {
  const env = makeRotatorEnv('zh');
  for (let i = 0; i < 4; i++) { env.advanceNow(1000); vm.runInContext('rotatorMasterTick()', env.ctx); }
  assert.equal('zusage3.rotator2' in env.storage, false, 'closed state never writes the rotator2 key');
  assert.equal('zusage3.rotatorPickMemory' in env.storage, false, 'no pick memory written either');
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', env.ctx)), ['coding'], 'in-memory default = the retained pack');
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.knownPackIds', env.ctx)), ['coding'], 'seen set = META');
});

test('rule 30 lazy start: enabling builds the timer + first reconcile; disabling or dispose() clears it at once and restores taken-over rows', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, window, body, timers, visCalls } = env;
  const api = window.__zusageStatusRotator;
  window.__rotPanel = makeFakeElement('div');
  const row = buildChatRow(body, '工作中...');
  assertUntouched(row, '工作中...', 'before enabling');
  const obsBefore = env.observers.length;

  // ⚙ 面板勾选「启用状态轮播」：真实 change 委托 → 惰性启动（建定时器 + 首次对账）
  const cb = makeFakeElement('input'); cb.className = 'zu-rot-enable'; cb.checked = true;
  window.__rotEnable = cb;
  env.queryLog.length = 0;
  vm.runInContext('zuRotatorPanelChange({ target: window.__rotEnable }, window.__rotPanel)', ctx);
  assert.notEqual(vm.runInContext('rotatorTimer', ctx), null, 'enabling creates the 65ms timer');
  assert.equal(liveIntervals(env, 65).length, 1, 'exactly one rotator interval');
  assert.deepEqual(visCalls, [65], 'registered through createVisibleInterval (rule 21)');
  assert.equal(env.observers.length, obsBefore, 'enabling builds no MutationObserver either (timer-driven only)');
  assertTakenOver(row, '工作中...', 'by the first reconcile (no wait for the next tick)');
  assert.ok(row.chatRow.querySelector('.zu-whale-tail-wrap'), 'whale tail mounted');
  for (let i = 0; i < 5; i++) { env.advanceNow(120); liveIntervals(env, 65)[0].fn(); }
  assertTakenOver(row, '工作中...', 'across interval ticks');

  // 取消勾选：立即停机并还原（同步，不等下一拍）
  cb.checked = false;
  vm.runInContext('zuRotatorPanelChange({ target: window.__rotEnable }, window.__rotPanel)', ctx);
  assert.equal(vm.runInContext('rotatorTimer', ctx), null, 'disabling clears the timer synchronously');
  assert.equal(liveIntervals(env, 65).length, 0, 'interval gone');
  assertRestored(row, '工作中...', 'on disable');
  // 停机还原是一次性的：之后关闭态零查询
  env.queryLog.length = 0;
  for (let i = 0; i < 4; i++) { env.advanceNow(700); vm.runInContext('rotatorMasterTick()', ctx); }
  assert.deepEqual(rotatorQueries(env.queryLog), [], 'no rotator query after the one-time stop restore');

  // 再启用（setConfig 链）→ 再接管；dispose() → 立即清理并还原
  api.setConfig({ enabled: true });
  assert.equal(liveIntervals(env, 65).length, 1, 're-enabled: timer rebuilt');
  assertTakenOver(row, '工作中...', 'after re-enable');
  window.__zusageRotatorDispose();
  assert.equal(vm.runInContext('rotatorTimer', ctx), null, 'dispose clears the timer');
  assert.equal(timers.size, 0, 'no timer survives dispose');
  assertRestored(row, '工作中...', 'on dispose');
  // dispose 之后惰性启动入口不再重建定时器（代际已失效）
  ctx.stale = () => true;
  vm.runInContext('rotatorMasterTick()', ctx);
  assert.equal(liveIntervals(env, 65).length, 0, 'a disposed/stale generation never re-arms the timer');
});

test('rule 30: a saved enabled config starts at boot (timer + first reconcile) instead of waiting for the first tick', () => {
  let row;
  const env = makeRotatorEnv('zh', { enabled: true }, null, { beforeEval: ({ body }) => { row = buildChatRow(body, '工作中...'); } });
  assert.equal(liveIntervals(env, 65).length, 1, 'saved opt-in: timer built during boot');
  assert.deepEqual(env.visCalls, [65], 'registered through createVisibleInterval (rule 21)');
  assert.equal(row.chatRow.getAttribute('data-zusage-rotator-slot'), '1', 'first reconcile ran during boot');
  assert.equal(row.label.getAttribute('data-zu-host-label'), '工作中...');
  // 没有该函数的切片（旧夹具 / 局部分片）回退原生定时器，行为不变
  const plain = makeRotatorEnv('zh', { enabled: true }, null, { noCreateVisibleInterval: true });
  assert.equal(liveIntervals(plain, 65).length, 1, 'fallback setInterval keeps the rotator ticking');
});

test('rule 30 legacy prefs: enabledPacks naming retired packs are dropped, an emptied list falls back to ["coding"], other fields and storage stay untouched', () => {
  const saved = {
    enabled: true, labelSource: 'host', appendWorkDuration: false, appendLiveSpeed: false,
    intervalMs: 4321, typeSpeedMs: 33, longAfterMs: 45000, weightedRandom: false,
    antiRepeat: { recentLimit: 9, persist: false },
    enabledPacks: ['deepseek', 'slacking', 'bogus-pack'],
    knownPackIds: RETIRED_PACK_IDS.slice(1).concat(['coding']),
    activePreset: 'meme-party', scheduleEnabled: true,
    schedule: [{ days: [1], hours: '9-18', preset: 'work-focus' }],
    customPhrases: { zh: { running: ['自定义 {tps} t/s'] } },
    appearance: { theme: 'neon', fontSizePx: 15, fontWeight: '600', glow: true, glowColor: 'x', animation: 'breathe' },
    whaleTail: false, whaleTailRainbow: true,
    whaleTailMotion: { enabled: false, action: 'sway', speedMode: 'fixed', fixedSpeedHz: 2, officialRecommendedSpeed: false, toolSwitchEnabled: false, toolSwitchChance: 0.2, tpsTiers: [{ minTps: 0, speedHz: 1 }] }
  };
  const raw = JSON.stringify(saved);
  const env = makeRotatorEnv('zh', saved);
  const cfg = JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg', env.ctx)));
  assert.deepEqual(cfg.enabledPacks, ['coding'], 'retired + unknown ids dropped, emptied list falls back to the retained default pack');
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.labelSource, 'host');
  assert.equal(cfg.appendWorkDuration, false);
  assert.equal(cfg.appendLiveSpeed, false);
  assert.equal(cfg.intervalMs, 4321);
  assert.equal(cfg.typeSpeedMs, 33);
  assert.equal(cfg.longAfterMs, 45000);
  assert.equal(cfg.weightedRandom, false);
  assert.deepEqual(cfg.antiRepeat, { recentLimit: 9, persist: false });
  assert.equal(cfg.activePreset, 'meme-party', 'preset id kept even though the preset no longer defines a pack set');
  assert.equal(cfg.scheduleEnabled, true);
  assert.deepEqual(cfg.schedule, saved.schedule);
  assert.deepEqual(cfg.customPhrases, { zh: { thinking: [], running: ['自定义 {tps} t/s'], long: [] }, en: { thinking: [], running: [], long: [] } });
  assert.equal(cfg.appearance.theme, 'neon');
  assert.equal(cfg.appearance.fontSizePx, 15);
  assert.equal(cfg.appearance.fontWeight, '600');
  assert.equal(cfg.appearance.glow, true);
  assert.equal(cfg.appearance.animation, 'breathe');
  assert.equal(cfg.whaleTail, false);
  assert.equal(cfg.whaleTailRainbow, true);
  assert.deepEqual(cfg.whaleTailMotion, Object.assign({ randomActions: ['wag', 'sway', 'twist', 'official'] }, saved.whaleTailMotion), 'motion settings untouched (randomActions = untouched default)');
  assert.equal(env.storage['zusage3.rotator2'], raw, 'nothing persisted / migrated on load');
  assert.deepEqual(cfg.knownPackIds, ['coding'], 'in-memory seen set = META');

  // 混合：保留包与已移除包并存 → 只留保留包，顺序不变
  const mixed = makeRotatorEnv('zh', { enabledPacks: ['coding', 'deepseek', 'coding'] });
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', mixed.ctx)), ['coding', 'coding'], 'retired ids dropped, kept ids untouched');
  // 用户显式清空（未丢弃任何 id）保持为空：词池只剩自定义短语与兜底句
  const cleared = makeRotatorEnv('zh', { enabledPacks: [], knownPackIds: ['coding'] });
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', cleared.ctx)), [], 'explicit empty list stays empty');
  const pool = vm.runInContext('getMergedPhrasePool("running", "zh", new Date())', cleared.ctx);
  assert.ok(pool.length >= 1 && pool.every(p => p.pack === 'fallback' || p.pack === 'custom'), 'empty selection → fallback/custom only');
  // 全是未知脏值：等同清洗后为空 → 回退
  const dirty = makeRotatorEnv('zh', { enabledPacks: ['bogus-pack', 42] });
  assert.deepEqual(Array.from(vm.runInContext('rotatorCfg.enabledPacks', dirty.ctx)), ['coding']);
});

test('rule 30 pack slimming: exactly one default bilingual pack `coding`, 10–15 phrases per language across all three phases, phrases locked', () => {
  const { ctx } = makeRotatorEnv('zh');
  const packs = JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_BUILTIN_PACKS', ctx)));
  assert.equal(packs.length, 1, 'single builtin pack');
  assert.equal(packs[0].id, 'coding');
  assert.deepEqual(packs[0].label, { zh: '写代码日常', en: 'Coding' });
  for (const loc of ['zh', 'en']) {
    const total = countEntries(packs[0].phrases[loc]);
    assert.ok(total >= 10 && total <= 15, loc + ' has ' + total + ' phrases (want 10..15)');
    ['thinking', 'running', 'long'].forEach(ph => assert.ok(Array.isArray(packs[0].phrases[loc][ph]) && packs[0].phrases[loc][ph].length >= 1, loc + '/' + ph + ' present'));
  }
  // 快照锁（中英各 13 条；running / thinking 相各一条 {tps} 借自原摸鱼包，见分片头注释）
  assert.deepEqual(packs[0].phrases, {
    zh: {
      thinking: ['正在输出 Let me…', '正在把模型名字换来换去…', '正在将 token 变成向量…', '正在引用空指针…', { text: '正在用 {tps} tok/s 的速度认真摸鱼…', weight: 2 }],
      running: ['正在用vibe coding糊弄需求…', '正在修复修 bug 的 bug…', '正在递归安装 node_modules…', '正在把 10 行代码扩写成 1000 行…', { text: '正在以 {tps} tok/s 巡航摸鱼…', weight: 3 }],
      long: ['正在思考电车难题…', '正在优雅地睡过整个 CI…', { text: '正在以 {tps} tok/s 搬砖，工期另算…', weight: 3 }]
    },
    en: {
      thinking: ["Frankensteining open-source models…", 'Hallucinating with confidence…', "Outputting 'Let me'…", { text: "Calling a function that doesn't exist…", weight: 3 }, { text: 'Slacking off in earnest at {tps} tok/s…', weight: 2 }],
      running: ["Vibe-coding your requirements…", 'Fixing the bug that fixed the bug…', 'Recursively installing node_modules…', "Formatting code even the gods can't read…", { text: 'Cruising at {tps} tok/s on company time…', weight: 3 }],
      long: ['Being overwhelmed by the tool overload…', 'Sleeping through the whole CI with grace…', { text: 'Hauling bricks at {tps} tok/s…', weight: 3 }]
    }
  });
  // 索引与元数据只列保留的包；默认包常量
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_PACK_META.map(function (m) { return m.id; })', ctx))), ['coding'], 'PACK_META lists only the retained pack');
  assert.deepEqual(Object.keys(vm.runInContext('ZU_ROTATOR_PACK_BY_ID', ctx)).sort(), ['coding'], 'PACK_BY_ID built from the remaining packs');
  assert.equal(vm.runInContext('ZU_ROTATOR_PACK_BY_ID.coding === ZU_ROTATOR_BUILTIN_PACKS[0]', ctx), true);
  assert.equal(vm.runInContext('ZU_ROTATOR_DEFAULT_PACK_ID', ctx), 'coding');
  // 分片体积与残留引用
  assert.ok(packDataSlice.split('\n').length - 1 <= 220, 'builtin pack data shard stays lean (single builtin pack; the extra-pack validation layer lives in 04-status-rotator-data.js)');
  /* 残留扫描读分片本体而非 overlay.js 截取段：PC4 Beta 语料分片（含合法的 daily 台词类目）按字典序
   * 落在 Status Rotator 起止锚点之间，产物内截取会把整段语料卷进扫描（PC4 集成裁决，见
   * pc4-goal-work/evidence/INTEGRATION-report.md）。 */
  const rotatorDataShard = readOverlayPart('04-status-rotator-data.js');
  RETIRED_PACK_IDS.forEach(id => {
    assert.equal(packDataSlice.indexOf('"' + id + '"'), -1, id + ' gone from the pack shard');
    assert.equal(rotatorDataShard.indexOf('"' + id + '"'), -1, id + ' gone from the rotator data shard');
  });
  assert.equal(rotatorSlice.indexOf('LEGACY_PACK_IDS'), -1, 'no retired-id seed list left in the runtime');
  assert.equal(rotatorSlice.indexOf('16 个内置词包'), -1, 'no hardcoded pack count left');
  assert.ok(!/enabledPacks:\s*\[/.test(rotatorSlice), 'presets no longer embed pack sets');
  Object.keys(vm.runInContext('ZU_ROTATOR_BUILTIN_PRESETS', ctx)).forEach(k => assert.equal(vm.runInContext('ZU_ROTATOR_BUILTIN_PRESETS[' + JSON.stringify(k) + '].enabledPacks', ctx), undefined, 'preset ' + k + ' carries no pack set'));
});

test('rule 30 archive docs/rotator-packs/extra-packs.json: parseable, the 15 retired packs plus the pre-slimming coding pack, ids intact, data byte-locked, never distributed', () => {
  const rel = 'docs/rotator-packs/extra-packs.json';
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const arch = JSON.parse(text);   // 纯数据：JSON 解析通过即不含注释
  assert.deepEqual(Object.keys(arch), ['format', 'exportedFrom', 'note', 'packs']);
  assert.equal(arch.format, 1);
  assert.equal(arch.exportedFrom, 'src/overlay/04-rotator-builtin-packs.js');
  assert.equal(arch.note, '扩展词包存档，不随插件分发；coding-full 是瘦身前的默认 coding 包原样（保留版只留了其中一部分短语）');
  assert.deepEqual(arch.packs.map(p => p.id), RETIRED_PACK_IDS.concat('coding-full', ['xiuxian', 'three-kingdoms', 'journey-west', 'workplace', 'cat', 'detective', 'existential', 'hallucination', 'schrodinger']), 'the 15 retired packs in their original order, the pre-slimming default pack, then the hand-authored fun packs');
  assert.ok(!arch.packs.some(p => p.id === 'coding'), 'the retained pack itself is not archived');
  const count = p => Object.values(p.phrases).reduce((n, phs) => n + Object.values(phs).reduce((m, a) => m + a.length, 0), 0);
  arch.packs.forEach(p => {
    assert.deepEqual(Object.keys(p), ['id', 'label', 'phrases']);
    assert.ok(typeof p.label.zh === 'string' && typeof p.label.en === 'string', p.id + ' has a bilingual label');
    Object.keys(p.phrases).forEach(loc => {
      assert.ok(loc === 'zh' || loc === 'en', p.id + ' locale ' + loc);
      Object.keys(p.phrases[loc]).forEach(ph => {
        assert.ok(['thinking', 'running', 'long'].includes(ph), p.id + ' phase ' + ph);
        assert.ok(Array.isArray(p.phrases[loc][ph]) && p.phrases[loc][ph].length >= 1, p.id + ' ' + loc + '/' + ph + ' non-empty');
      });
    });
  });
  assert.equal(arch.packs.slice(0, 15).reduce((n, p) => n + count(p), 0), 2766, 'every retired phrase entry is archived');
  assert.equal(count(arch.packs[15]), 170, 'the pre-slimming coding pack is archived whole (zh 88 + en 82)');
  assert.deepEqual(arch.packs[15].label, { zh: '写代码日常', en: 'Coding (pre-slimming full)' });
  // 逐字锁：规范化 JSON 的 SHA-256（导出时对瘦身前 d2adf4a 的原数组同法计算）。前 15 个退役包的锁随归档
  // 内容更新（chairman-mao 2026-12-05 增补语录），向尾部追加新包仍不动它们
  assert.equal(sha256(JSON.stringify(arch.packs.slice(0, 15))), '8c0f989bc08b212ec9a08952df3e173061d9f8b1fdfcd8d3873b40daff6cae7b', 'the 15 retired packs match the export byte for byte');
  assert.equal(sha256(JSON.stringify(arch.packs)), '4fef512fd381f11947598d1b50b49841b5534d8d6dcb76b68ad412801cd8a9d9', 'archive data matches the export byte for byte');
  // 保留版 26 条全部在档：22 条逐字取自瘦身前的 coding 包，另 4 条 {tps}（中英 thinking / running 各一）逐字取自原摸鱼包
  const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object'
    ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
  const keys = p => new Set(Object.values(p.phrases).flatMap(phs => Object.values(phs).flat().map(canon)));
  const built = JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_BUILTIN_PACKS[0]', makeRotatorEnv('zh').ctx)));
  const full = keys(arch.packs[15]), slacking = keys(arch.packs.find(p => p.id === 'slacking'));
  const all = Object.values(built.phrases).flatMap(phs => Object.values(phs).flat());
  assert.equal(all.length, 26);
  assert.equal(all.filter(e => full.has(canon(e))).length, 22);
  assert.deepEqual(all.filter(e => !full.has(canon(e))).map(e => canon(e).includes('{tps}')), [true, true, true, true]);
  assert.ok(all.every(e => full.has(canon(e)) || slacking.has(canon(e))), 'nothing in the retained pack is missing from the archive');
  // 文档资料：不进分发清单、不进插件目录、不进拼接产物
  assert.equal(fs.readFileSync(path.join(ROOT, 'sync_plugin.py'), 'utf8').indexOf(rel.split('/').pop()), -1, 'not in the distribution manifest');
  assert.equal(fs.existsSync(path.join(ROOT, 'plugins/zcode-token-usage-statusbar/docs')), false, 'not copied into the plugin dir');
  assert.equal(source.indexOf('毛主席语录'), -1, 'archived pack data absent from overlay.js');
  assert.equal(source.indexOf('反代与中转日常'), -1, 'archived pack labels absent from overlay.js');
});

test('rule 30: ZU_WHALE_TAIL_DATA is byte-identical to the pre-slimming statement (shard and built overlay.js)', () => {
  const pick = text => {
    const line = text.split('\n').find(l => l.startsWith('  var ZU_WHALE_TAIL_DATA = '));
    assert.ok(line, 'ZU_WHALE_TAIL_DATA statement present');
    return line;
  };
  // 瘦身前（HEAD d2adf4a）该语句整行 77740 字节的 SHA-256，`git show HEAD:src/overlay/04-status-rotator-data.js` 同法核对
  const WANT = '5d78bb0da23aad1ee3c4a6aab829575f36c72f998e9b43ccd3d9d21aa382dc72';
  [pick(source), pick(readOverlayPart('04-status-rotator-data.js'))].forEach(line => {
    assert.equal(Buffer.byteLength(line, 'utf8'), 77740, 'statement length unchanged');
    assert.equal(sha256(line), WANT, 'statement bytes unchanged');
  });
});

test('rule 30: the instance lifecycle coordinator is independent of the rotator switch — createVisibleInterval(600), spawns a new pane within one period, does no rotator work', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, document, body, timers, visCalls } = env;
  const COORD_SEL = 'textarea, [contenteditable="true"], [role="textbox"], .ProseMirror, .ql-editor';
  let candidates = [];
  const spawned = []; let wants = 0, quotaReports = 0, masterTicks = 0;
  ctx.spawnInstance = pid => {
    const inst = { pid, attaches: [], disposed: false, ownsComposer: () => false,
      attach(el, sid) { this.attaches.push({ el, sid }); }, getSid() { return 'session_' + pid; }, dispose() { this.disposed = true; } };
    spawned.push(inst);
    vm.runInContext('instances', ctx).push(inst);   // 真实 spawnInstance 会把实例推入模块级 instances
    return inst;
  };
  ctx.publishPaneDemand = () => { wants++; };
  ctx.reportQuotaSelections = () => { quotaReports++; };
  ctx.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
  ctx.innerHeight = 800; ctx.nextSlot = 0; ctx.perfMs = () => 0;
  document.querySelectorAll = sel => sel === COORD_SEL ? candidates.slice() : body.querySelectorAll(sel);
  const realMasterTick = vm.runInContext('rotatorMasterTick', ctx);
  ctx.rotatorMasterTick = () => { masterTicks++; };   // 协调器若做轮播工作，这里计数

  vm.runInContext(coordinatorBlock, ctx);
  vm.runInContext('coordinator()', ctx);               // 与 03 分片引导同款：启动时调用一次
  const coordIv = () => [...timers.values()].find(t => t.interval && t.ms === 600);
  assert.ok(coordIv(), 'coordinator 600ms interval exists with the rotator off (default)');
  assert.deepEqual(visCalls, [600], 'registered through createVisibleInterval (rule 21)');
  assert.equal(vm.runInContext('rotatorTimer', ctx), null, 'the rotator itself stays unmounted');
  const coordId = vm.runInContext('coordinatorTimer', ctx);
  assert.deepEqual(spawned.map(i => i.pid), ['auto'], 'boot tick: no composer candidate → auto shadow/iframe fallback instance');

  // 新分栏出现：下一个 600ms 周期内派出实例并挂载
  const pane = makeFakeElement('div'); pane.setAttribute('data-pane-id', 'pane-new'); pane.setAttribute('data-session-id', 'session_new');
  const ta = makeFakeElement('textarea'); ta.setAttribute('data-testid', 'v4-composer-input');
  ta.getBoundingClientRect = () => ({ width: 500, height: 40, top: 600, bottom: 640, left: 20, right: 520 });   // 可见候选
  pane.appendChild(ta); body.appendChild(pane);
  candidates = [ta];
  env.queryLog.length = 0;
  for (let i = 0; i < 3; i++) { env.advanceNow(600); coordIv().fn(); }
  assert.deepEqual(Array.from(vm.runInContext('instances', ctx), i => i.pid), ['pane-new'], 'new pane got its instance within one coordinator period; the auto fallback was retired');
  assert.equal(spawned[0].disposed, true, 'retired fallback instance disposed');
  assert.equal(spawned[1].pid, 'pane-new');
  assert.equal(spawned[1].attaches[0].el, ta, 'instance attached to the new composer');
  assert.ok(spawned[1].attaches.every(a => a.sid === 'session_new'), 'attached under the pane session id');
  assert.ok(wants >= 2 && quotaReports >= 2, 'pane demand and quota selection are reported on every tick');
  assert.equal(masterTicks, 0, 'coordinator ticks never call rotatorMasterTick');
  assert.deepEqual(rotatorQueries(env.queryLog), [], 'coordinator ticks run no rotator-selector query');
  assert.equal(vm.runInContext('rotatorTimer', ctx), null);

  // 轮播开 / 关 / dispose 都不触碰协调器定时器（它归 disposeOverlay 的 clearInterval(coordinatorTimer) 管）
  ctx.rotatorMasterTick = realMasterTick;
  env.window.__zusageStatusRotator.setConfig({ enabled: true });
  assert.equal(liveIntervals(env, 65).length, 1, 'rotator started lazily beside the coordinator');
  env.window.__zusageStatusRotator.setConfig({ enabled: false });
  assert.equal(vm.runInContext('coordinatorTimer', ctx), coordId, 'rotator stop leaves the coordinator interval alone');
  assert.ok(coordIv(), 'coordinator interval still armed');
  env.window.__zusageRotatorDispose();
  assert.ok(coordIv(), 'zuRotatorDisposeAll clears rotator timers only');
  env.advanceNow(600); coordIv().fn();
  assert.equal(vm.runInContext('instances.length', ctx), 1, 'coordinator still reconciling after the rotator was torn down');
});

/* ---------- v524 扩展词包：默认远程下载 + ⚙ 手动导入 ----------
 * 内置保持单包（规则 30）；退役包经本通道回归，装载后与内置包同权。 */

function extraPack(id, opts = {}) {
  return Object.assign({
    id,
    label: { zh: '扩展' + id, en: 'Extra ' + id },
    phrases: {
      zh: { running: ['扩展短语 ' + id + ' 一', '扩展短语 ' + id + ' 二'] },
      en: { running: ['extra ' + id + ' one'] }
    }
  }, opts || {});
}
const EXTRA_ARCHIVE = { format: 1, exportedFrom: 'src/overlay/04-rotator-builtin-packs.js', note: 'test fixture', packs: null };

test('extra packs: strict per-pack validation, builtin wins on id clash, registration idempotent and pool-visible', () => {
  const env = makeRotatorEnv('zh');
  const j = expr => JSON.parse(JSON.stringify(vm.runInContext(expr, env.ctx)));
  env.ctx.__bad = [
    null, 42, 'x', [],
    { id: 'Bad_ID', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: ['a'] } } },
    { id: '-lead', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: ['a'] } } },
    { id: 'ok-id', label: { zh: '', en: 'y' }, phrases: { zh: { running: ['a'] } } },
    { id: 'ok-id', label: { zh: 'x' }, phrases: { zh: { running: ['a'] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: [] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: ['a'], other: ['b'] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: [{ text: 'a' }] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: [{ text: 'a', weight: 0 }] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { zh: { running: [{ text: 'a', weight: 101 }] } } },
    { id: 'ok-id', label: { zh: 'x', en: 'y' }, phrases: { fr: { running: ['a'] } } },
    { id: 'coding', label: { zh: '撞内置', en: 'clash' }, phrases: { zh: { running: ['a'] } } }
  ];
  assert.deepEqual(j('zuRotValidExtraPackSet(__bad)'), [], 'every malformed pack rejected whole');
  const huge = extraPack('huge');
  huge.phrases.zh.running = Array.from({ length: 4001 }, (_, i) => 'x' + i);
  env.ctx.__huge = [huge];
  assert.deepEqual(j('zuRotValidExtraPackSet(__huge)'), [], 'per-pack 4000-entry cap');

  env.ctx.__good = [extraPack('deepseek'), extraPack('slacking'), extraPack('coding')];
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good)'), ['deepseek', 'slacking'], 'clashing id dropped, good ones registered');
  assert.deepEqual(j('ZU_ROTATOR_EXTRA_PACKS.map(function(p){return p.id;})'), ['deepseek', 'slacking']);
  assert.deepEqual(j('ZU_ROTATOR_PACK_META.filter(function(m){return m.ext;}).map(function(m){return m.id;})'), ['deepseek', 'slacking'], 'META tail entries flagged ext');
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good)'), [], 'registration is idempotent');

  // 同 id 新数据对象（2026-12-06 修）：换引用替换而非按 id 跳过——boot gate 先登记旧 store 再 fetch 的
  // 更新链依赖这里，否则登记表永久锁死在旧版（rotator-extra-packs.md（git 历史） 登记与启用）。
  // 用独立 id replaceme，不改 deepseek 夹具数据（原断言仍依赖它）
  env.ctx.__good2 = [extraPack('replaceme')];
  vm.runInContext('rotatorCfg.enabledPacks = ["coding", "deepseek", "replaceme"];', env.ctx);
  vm.runInContext('__good2[0].phrases.zh.running = ["新版短语 replaceme"];', env.ctx);
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good2)'), ['replaceme'], 'first registration of a new id lands');
  env.ctx.__good2 = [extraPack('replaceme')];   // 宿主侧生成全新对象（VM 上下文里没有 extraPack）
  vm.runInContext('__good2[0].phrases.zh.running = ["再版短语 replaceme"];', env.ctx);
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good2)'), ['replaceme'], 'same id with fresh data is replaced, not skipped');
  assert.deepEqual(j('ZU_ROTATOR_PACK_BY_ID.replaceme.phrases.zh.running'), ['再版短语 replaceme'], 'registry holds the replaced data');
  assert.deepEqual(j('getMergedPhrasePool("running", "zh", new Date()).some(function(p){return p.text === "再版短语 replaceme";})'), true, 'merged pool serves the replaced data immediately');
  assert.deepEqual(j('getMergedPhrasePool("running", "zh", new Date()).filter(function(p){return p.pack === "replaceme";}).length'), 1, 'replaced pack contributes once, no duplicate rows');
  assert.deepEqual(j('ZU_ROTATOR_PACK_META.filter(function(m){return m.ext;}).map(function(m){return m.id;})'), ['deepseek', 'slacking', 'replaceme'], 'replacement does not duplicate META entries');
  // 同 id 仅 label 变化（2026-12-06 改名场景）：替换分支回写 META，清单与弹框标题本代内即显新名
  env.ctx.__good2 = [extraPack('replaceme')];
  vm.runInContext('__good2[0].label.zh = "改名后的词包";', env.ctx);
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good2)'), ['replaceme'], 'label-only change still replaces');
  assert.deepEqual(j('ZU_ROTATOR_PACK_META.filter(function(m){return m.id === "replaceme";})[0].zh'), '改名后的词包', 'replacement writes the META label back');
  assert.deepEqual(j('zuRotRegisterExtraPacks(__good2)'), [], 'same-reference replay after label replacement stays idempotent');

  vm.runInContext('rotatorCfg.enabledPacks = ["coding", "deepseek"];', env.ctx);
  const pool = j('getMergedPhrasePool("running", "zh", new Date())');
  assert.ok(pool.some(p => p.pack === 'deepseek' && p.text === '扩展短语 deepseek 一'), 'extra pack phrases enter the merged pool like builtin ones');
});

test('extra packs boot: store registers before config load; unseen packs force-enabled once and persisted; explicit opt-out survives', () => {
  const packs = [extraPack('deepseek'), extraPack('slacking')];
  const seed = { v: 1, at: 1, src: 'remote', packs };
  // 存量配置（无 knownPackIds）：扩展包首次可见 → 一次性补开并落盘
  const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] }, null, {
    beforeEval: ({ storage }) => { storage['zusage3.rotatorExtra'] = JSON.stringify(seed); }
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg.enabledPacks.slice().sort()', env.ctx))),
    ['coding', 'deepseek', 'slacking'], 'unseen extra packs force-enabled on first sight');
  const saved = JSON.parse(env.storage['zusage3.rotator2']);
  assert.deepEqual(saved.knownPackIds.slice().sort(), ['coding', 'deepseek', 'slacking'], 'merge persists the seen set once');
  assert.equal(env.window.__zusageExtraPacksSticky.packs.length, 2, 'window sticky set at boot');

  // 显式关掉（knownPackIds 已含全部 id）：重载不补回
  env.storage['zusage3.rotator2'] = JSON.stringify({ enabledPacks: ['coding'], knownPackIds: ['coding', 'deepseek', 'slacking'] });
  vm.runInContext('rotatorCfg = loadRotatorConfig()', env.ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg.enabledPacks', env.ctx))), ['coding'], 'explicit opt-out survives reload');
  assert.equal(JSON.parse(env.storage['zusage3.rotator2']).enabledPacks.length, 1, 'nothing re-enabled, nothing persisted');
});

test('extra packs fetch chain: primary success persists arrival, failure falls through URLs, all-fail leaves no store, timers settle', async () => {
  const packs = [extraPack('deepseek')];
  const body = JSON.stringify(Object.assign({}, EXTRA_ARCHIVE, { packs }));
  // A：主源成功 → 写缓存（remote）、登记启用、落盘补开
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    const called = [];
    env.ctx.fetch = url => { called.push(url); return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) }); };
    vm.runInContext('window.__zusageStatusRotator.fetchExtraPacks()', env.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(called.length, 1, 'first URL tried');
    const st = JSON.parse(JSON.stringify(vm.runInContext('window.__zusageStatusRotator.readExtraStore()', env.ctx)));
    assert.equal(st.src, 'remote');
    assert.deepEqual(st.packs.map(p => p.id), ['deepseek'], 'store written from the remote payload');
    const saved = JSON.parse(env.storage['zusage3.rotator2']);
    assert.ok(saved.enabledPacks.indexOf('deepseek') >= 0 && saved.knownPackIds.indexOf('deepseek') >= 0, 'arrival merged and persisted');
    assert.equal([...env.timers.values()].filter(t => !t.interval).length, 0, 'fetch timeout timer settled');
    assert.equal(env.storage['zusage3.rotatorExtraFail'], '', 'success clears the failure marker');
  }
  // B：主源失败 → 兜底源成功
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    const called = [];
    env.ctx.fetch = url => {
      called.push(url);
      return called.length === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) });
    };
    vm.runInContext('window.__zusageStatusRotator.fetchExtraPacks()', env.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(called.length, 2, 'fallback URL tried after failure');
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.map(function(p){return p.id;})', env.ctx))), ['deepseek']);
  }
  // C：全部失败 → 静默，无缓存无登记
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    env.ctx.fetch = () => Promise.reject(new Error('down'));
    vm.runInContext('window.__zusageStatusRotator.fetchExtraPacks()', env.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.length', env.ctx), 0, 'nothing registered');
    assert.equal('zusage3.rotatorExtra' in env.storage, false, 'no store written');
    const failMark = JSON.parse(env.storage['zusage3.rotatorExtraFail'] || 'null');
    assert.ok(failMark && typeof failMark.msg === 'string' && failMark.msg.length > 0, 'all-fail leaves a failure marker with reason');
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('rotatorCfg.enabledPacks', env.ctx))), ['coding'], 'config untouched');
  }
  // D：坏形状 → 当次失败（不写缓存、不登记）
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    env.ctx.fetch = () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{"format":1,"packs":[{"id":"BAD!"}]}') });
    vm.runInContext('window.__zusageStatusRotator.fetchExtraPacks()', env.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.length', env.ctx), 0, 'invalid payload rejected whole');
    assert.equal('zusage3.rotatorExtra' in env.storage, false, 'no store written for invalid payload');
  }
});

test('extra packs remote download has a body size cap (mirrors the 8 MB import cap): oversized is rejected before parsing, never registered', async () => {
  // rotator-extra-packs.md（git 历史） 数据源与获取：远程响应体体积帽。A hijacked or broken CDN answering with hundreds of
  // megabytes must not be pulled into renderer memory whole; the import path already rejects >8 MB files.
  const packs = [extraPack('deepseek')];
  const good = JSON.stringify(Object.assign({}, EXTRA_ARCHIVE, { packs }));
  const CAP = 8 * 1024 * 1024;
  const run = async (env) => { vm.runInContext('window.__zusageStatusRotator.fetchExtraPacks()', env.ctx); for (let k = 0; k < 6; k++) await new Promise(r => setImmediate(r)); };
  const state = (env) => ({
    registered: vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.length', env.ctx),
    stored: 'zusage3.rotatorExtra' in env.storage,
    pendingTimers: [...env.timers.values()].filter(t => !t.interval).length,
  });
  // A：Content-Length 超帽 → 不读体直接拒（text() 根本不被调用），全部源失败后无登记无缓存
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    let textCalls = 0, tried = 0;
    env.ctx.fetch = () => { tried++; return Promise.resolve({ ok: true, status: 200, headers: { get: () => String(CAP + 1) }, text: () => { textCalls++; return Promise.resolve(good); } }); };
    await run(env);
    assert.equal(textCalls, 0, 'oversized Content-Length: body is never read');
    assert.ok(tried >= 1, 'all sources tried');
    assert.deepEqual(state(env), { registered: 0, stored: false, pendingTimers: 0 }, 'nothing registered or stored; timers settled');
    const mark = JSON.parse(env.storage['zusage3.rotatorExtraFail'] || 'null');
    assert.ok(mark && /oversized|too large|体积|过大/i.test(mark.msg), 'failure marker names the size reason: ' + (mark && mark.msg));
  }
  // B：无 Content-Length、流式体超帽 → 读到超帽即 abort，不读完
  {
    let aborted = false;
    const pullsPerSource = [];   // one fresh stream per source (one response body per fetch); each must stop right after the cap
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);   // 1 MB of spaces per pull
    const makeStream = () => { const rec = { n: 0 }; pullsPerSource.push(rec); return {
      read() { rec.n++; return Promise.resolve(rec.n > 12 ? { done: true, value: undefined } : { done: false, value: chunk }); },
      cancel() { return Promise.resolve(); } }; };
    // The vm realm has no AbortController / TextDecoder / Uint8Array: inject them before evaluation (a real
    // Electron renderer always has them); the AbortController stub records abort() for the assertion.
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] }, null, { beforeEval: ({ ctx }) => {
      ctx.AbortController = function () { const c = new AbortController(); const ab = c.abort.bind(c); c.abort = function () { aborted = true; return ab(); }; return c; };
      ctx.TextDecoder = TextDecoder; ctx.TextEncoder = TextEncoder; ctx.Uint8Array = Uint8Array;
      ctx.Promise = Promise;
    } });
    env.ctx.fetch = () => Promise.resolve({ ok: true, status: 200, headers: { get: () => null },
      body: { getReader: makeStream },
      text: () => { throw new Error('text() must not be used when a body stream is available'); } });
    await run(env);
    const over = pullsPerSource.filter(x => x.n > 10);
    assert.ok(pullsPerSource.length >= 1 && over.length === 0, 'each source stops reading right after crossing the cap (pulls per source: ' + pullsPerSource.map(x => x.n).join(',') + ')');
    assert.equal(aborted, true, 'underlying fetch aborted on cap breach');
    assert.deepEqual(state(env), { registered: 0, stored: false, pendingTimers: 0 });
  }
  // C：既无头也无流的旧形状响应（既有桩/老运行时）→ text() 后按字节长度兜底
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] });
    const big = good + ' '.repeat(CAP + 16);
    env.ctx.fetch = () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(big) });
    await run(env);
    assert.deepEqual(state(env), { registered: 0, stored: false, pendingTimers: 0 }, 'oversized text rejected after the fact');
  }
  // D：帽内（含 Content-Length 头与流式体）→ 正常装载，帽不误伤
  {
    const env = makeRotatorEnv('zh', { enabledPacks: ['coding'] }, null, { beforeEval: ({ ctx }) => {
      ctx.AbortController = AbortController; ctx.TextDecoder = TextDecoder; ctx.TextEncoder = TextEncoder; ctx.Uint8Array = Uint8Array; ctx.Promise = Promise;
    } });
    const bytes = new TextEncoder().encode(good);
    let served = false;   // yield the whole in-cap payload once, then end the stream
    const reader = { read: async () => (served ? { done: true, value: undefined } : (served = true, { done: false, value: bytes })), cancel: async () => {} };
    env.ctx.fetch = () => Promise.resolve({ ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(bytes.length) : null) }, body: { getReader: () => reader } });
    await run(env);
    assert.deepEqual(state(env), { registered: 1, stored: true, pendingTimers: 0 }, 'in-cap streamed body is accepted');
    assert.equal(env.storage['zusage3.rotatorExtraFail'], '', 'success clears the failure marker');
  }
});

test('extra packs boot gate: TTL-fresh remote and import stores skip the download; stale or missing store fetches once per injection', async () => {
  const packs = [extraPack('deepseek')];
  const body = JSON.stringify(Object.assign({}, EXTRA_ARCHIVE, { packs }));
  const NOW0 = 1700000000000;
  const mk = (store, src) => {
    let calls = 0;
    const env = makeRotatorEnv('zh', null, null, {
      beforeEval: ({ storage, ctx }) => {
        if (store) storage['zusage3.rotatorExtra'] = JSON.stringify(Object.assign({}, EXTRA_ARCHIVE, store));
        ctx.fetch = () => { calls++; return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) }); };
      }
    });
    return { env, calls: () => calls, src };
  };
  const freshRemote = mk({ at: NOW0 - 3600 * 1000, src: 'remote', packs }, 'fresh remote');
  const freshImport = mk({ at: NOW0 - 3600 * 1000, src: 'import', packs }, 'fresh import');
  const staleRemote = mk({ at: NOW0 - 8 * 24 * 3600 * 1000, src: 'remote', packs }, 'stale remote');
  const none = mk(null, 'missing store');
  // M5 变异防守：3 天前的缓存在 1 天 TTL 下必须判 stale 触发 fetch（TTL 漂回 7 天会判 fresh 不拉，本用例即红）
  const staleAt3d = mk({ at: NOW0 - 3 * 24 * 3600 * 1000, src: 'remote', packs }, 'stale at 3d under 1d ttl');
  for (const c of [freshRemote, freshImport]) {
    await new Promise(r => setImmediate(r));
    assert.equal(c.calls(), 0, c.src + ' store within gate: no download');
    assert.equal(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.length', c.env.ctx), 1, c.src + ' packs registered from cache');
  }
  for (const c of [staleRemote, staleAt3d, none]) {
    await new Promise(r => setImmediate(r));
    assert.equal(c.calls(), 1, c.src + ': fetched once at boot');
    assert.equal(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.length', c.env.ctx), 1, 'arrival registered');
  }
  // 远程刷新不覆盖导入集：import 缓存 + 陈旧也不拉
  const keptImport = mk({ at: 1, src: 'import', packs: [extraPack('daily')] }, 'kept import');
  await new Promise(r => setImmediate(r));
  assert.equal(keptImport.calls(), 0, 'import store never auto-refetched');
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.map(function(p){return p.id;})', keptImport.env.ctx))),
    ['daily'], 'imported set kept intact');
});

test('extra packs boot: window sticky short-circuits cross-generation reloads (no refetch, registration from sticky)', async () => {
  let calls = 0;
  const stickyPacks = [extraPack('slacking')];
  const env = makeRotatorEnv('zh', null, null, {
    beforeEval: ({ storage, ctx }) => {
      ctx.window.__zusageExtraPacksSticky = { src: 'remote', packs: JSON.parse(JSON.stringify(stickyPacks)) };
      storage['zusage3.rotatorExtra'] = JSON.stringify({ v: 1, at: 1, src: 'remote', packs: [extraPack('daily')] });
      ctx.fetch = () => { calls++; return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') }); };
    }
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.map(function(p){return p.id;})', env.ctx))),
    ['slacking'], 'registration comes from the sticky set, not the stale store');
  assert.equal(vm.runInContext('ZU_ROTATOR_PACK_BY_ID.daily', env.ctx), undefined, 'store not re-read when sticky present');
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 0, 'sticky hit: no network on re-evaluation');
});

test('extra packs click wiring: import button opens the file picker through the click delegation', () => {
  const env = makeRotatorEnv('zh');
  const btn = makeFakeElement('button');
  btn.classList.add('zu-rot-extra-import');
  const fin = makeFakeElement('input');
  fin.classList.add('zu-rot-extra-file');
  let opened = false;
  fin.click = function () { opened = true; };
  env.ctx.__btn = btn;
  env.ctx.__panel2 = { querySelector: sel => (sel === '.zu-rot-extra-file' ? fin : null) };
  const handled = vm.runInContext('zuRotatorPanelClick({ target: __btn }, __panel2)', env.ctx);
  assert.equal(handled, true, 'click delegation claims the import button');
  assert.equal(opened, true, 'file picker opened');
});

test('extra packs import guard: oversized file is rejected without touching the store', () => {
  const env = makeRotatorEnv('zh');
  const fin = makeFakeElement('input');
  fin.classList.add('zu-rot-extra-file');
  fin.files = [{ size: 9 * 1024 * 1024 }];
  let readCalled = false;
  env.ctx.FileReader = function () { this.readAsText = function () { readCalled = true; }; };
  env.ctx.__fin3 = fin;
  const handled = vm.runInContext('zuRotatorPanelChange({ target: __fin3 }, { querySelector: () => null })', env.ctx);
  assert.equal(handled, true, 'target still claimed');
  assert.equal(readCalled, false, 'oversized file never read');
  assert.equal('zusage3.rotatorExtra' in env.storage, false, 'no store written');
});

test('extra packs status line: failure marker surfaces the download failure reason', () => {
  const env = makeRotatorEnv('zh', null, null, {
    beforeEval: ({ storage }) => { storage['zusage3.rotatorExtraFail'] = JSON.stringify({ v: 1, at: 1, msg: 'HTTP 429' }); }
  });
  const html = vm.runInContext('zuRotatorSectionHtml(true)', env.ctx);
  assert.ok(html.indexOf('自动下载失败：HTTP 429') > 0, 'status line shows the failure reason');
  assert.ok(html.indexOf('导入词包 JSON') > 0, 'import entry still offered');
});

test('extra packs panel: status line and import button rendered; in-place refresh updates an open section; import file path wires through', () => {
  const env = makeRotatorEnv('zh');
  const html = vm.runInContext('zuRotatorSectionHtml(true)', env.ctx);
  assert.ok(html.indexOf('zu-rot-extra-import') > 0 && html.indexOf('导入词包 JSON') > 0, 'import button present');
  assert.ok(html.indexOf('zu-rot-extra-import') < html.indexOf('zu-rot-packs-all'), 'import button precedes Select all (user layout, v529)');
  assert.ok(html.indexOf('zu-rot-extra-file') > html.indexOf('zu-rot-extra-import'), 'hidden file input follows the button');
  assert.ok(html.indexOf('扩展词包未载入') > 0, 'status line says not loaded before arrival');
  assert.equal(html.split('zu-rot-pack-view').length - 1, 1, 'only the builtin pack listed before arrival');

  // 打开的分区节点：到达/导入走 zuRotRefreshPackGrid 原地刷新
  const sec = makeFakeElement('section');
  sec.setAttribute('data-sec', 'rotator');
  const grid = makeFakeElement('div');
  grid.classList.add('zu-rot-pack-grid');
  const stat = makeFakeElement('span');
  stat.classList.add('zu-rot-extra-status');
  sec.appendChild(grid);
  sec.appendChild(stat);
  env.body.appendChild(sec);

  // 真实接线：change 委托（zuRotatorPanelChange）吃到 .zu-rot-extra-file 的文件 → 读→校验→写 import 缓存→登记
  const fin = makeFakeElement('input');
  fin.classList.add('zu-rot-extra-file');
  fin.files = [{ size: 100 }];
  const importPayload = JSON.stringify({ packs: [extraPack('deepseek')] });
  env.ctx.FileReader = function () { this.readAsText = function () { this.result = importPayload; this.onload(); }; };
  env.ctx.__fin = fin;
  env.ctx.__panelStub = { querySelector: () => null };
  const handled = vm.runInContext('zuRotatorPanelChange({ target: __fin }, __panelStub)', env.ctx);
  assert.equal(handled, true, 'change delegation claims the extra-file target');
  assert.equal(fin.value, '', 'file input value cleared for re-selection');
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext('ZU_ROTATOR_EXTRA_PACKS.map(function(p){return p.id;})', env.ctx))),
    ['deepseek'], 'import registered through the real change delegation');
  assert.equal(vm.runInContext('window.__zusageStatusRotator.readExtraStore().src', env.ctx), 'import', 'import store persisted');
  assert.ok(grid.innerHTML.indexOf('data-pack="deepseek"') >= 0, 'pack grid refreshed in place');
  assert.equal(stat.textContent.indexOf('已导入 1 个扩展词包'), 0, 'status line import wording');

  // 已载入后的分区 HTML：清单含扩展包（重建路径）
  const html2 = vm.runInContext('zuRotatorSectionHtml(true)', env.ctx);
  assert.ok(html2.indexOf('data-pack="deepseek"') > 0, 'registered pack listed after arrival');
  assert.equal(html2.split('zu-rot-pack-view').length - 1, 2, 'one view button per listed pack');
  assert.ok(html2.indexOf('已导入 1 个扩展词包') > 0, 'status line reflects the import store');
});

test('空闲降频：无活跃轮次时不重复全量扫 restoreAllChatLoadingRows，空闲帧步进节流至 250ms，活跃时恢复 65ms', () => {
  const env = makeRotatorEnv('zh');
  const { ctx, document, body, advanceNow } = env;
  let qsaCount = 0, qsCount = 0;
  const origQsa = document.querySelectorAll.bind(document);
  const origQs = document.querySelector.bind(document);
  document.querySelectorAll = (sel) => {
    if (String(sel).indexOf('data-zusage-rotator-slot') >= 0) qsaCount++;
    return origQsa(sel);
  };
  document.querySelector = (sel) => {
    if (String(sel).indexOf('chat-loading') >= 0) qsCount++;
    return origQs(sel);
  };

  vm.runInContext('rotatorCfg.enabled = true; rotatorMasterTick();', ctx);
  assert.equal(qsaCount, 0, '初次空闲对账不触发 restoreAllChatLoadingRows 扫描');

  // 先锚定一次 rotatorFrameStep（lastRotatorFrameAt 初始为 0）
  vm.runInContext('rotatorFrameStep()', ctx);
  // 连续 3 次 65ms 步进（195ms < 250ms）应被空闲节流跳过
  const qs0 = qsCount;
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(qsCount, qs0, '空闲期 195ms 内不重复扫 chat-loading');
  assert.equal(qsaCount, 0, '空闲期零 restoreAllChatLoadingRows 扫描');

  // 满 250ms 执行一次空闲探测，仍无行则依旧零 restoreAllChatLoadingRows 扫描
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(qsCount, qs0 + 1, '空闲期满 250ms 执行一次探测');
  assert.equal(qsaCount, 0, '仍无活跃行时零 restoreAllChatLoadingRows 扫描');

  // 出现 loading 行 → 进入活跃态 → 步进恢复 65ms
  const { chatRow: row } = buildChatRow(body);
  advanceNow(260); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(row.getAttribute('data-zusage-rotator-slot'), '1');
  const qsActive0 = qsCount;
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(qsCount, qsActive0 + 1, '活跃态恢复 65ms 步进');

  // loading 行消失 → active→idle 边沿清理恰好扫描 1 次，之后再次零扫描
  row.remove();
  advanceNow(65); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(qsaCount, 1, 'active→idle 边沿执行一次 restoreAllChatLoadingRows');
  advanceNow(260); vm.runInContext('rotatorFrameStep()', ctx);
  advanceNow(260); vm.runInContext('rotatorFrameStep()', ctx);
  assert.equal(qsaCount, 1, '回到空闲态后不再重复执行 restoreAllChatLoadingRows');

  env.window.__zusageRotatorDispose();
});
