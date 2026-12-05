'use strict';
/* 模块边界契约（RaxBox Foundation P06，验收矩阵 F01/F02 的 overlay 侧进程内子集）。
 * F01（真实 feature 用公共接口）：额度 chip 与状态条两条渲染路径消费的是 00-ui-c-formatters /
 * 00-ui-b-primitives 的同一批函数对象——VM 切片 + 调用踪迹锁定「同一导出」，不是「值相等」；
 * 再以真渲染（quota-chip-harness 整 IIFE）证明两条路径在同一沙箱里真的产出格式化结果。
 * F02（开关、配置、生命周期）：zusage3.* 开关读取路径按实现锁定三态区分——「缺省 ≠ 显式
 * "0"/"1" ≠ 非布尔异常值」；损坏 JSON 不崩、回落缺省；⚙ 面板 change 处理函数驱动
 * 启用→禁用 ×100 循环，timer/rAF/observer/DOM 子节点计数棘轮不增长（假时钟）。
 * 全部 VM / 切片 / 假时钟：零真实定时器、零 DOM、零网络；零产品代码改动，只锁既有语义。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceOverlay, SRC_DIR } = require('./helpers/overlay-extract.cjs');
const quotaChipHarness = require('./helpers/quota-chip-harness.cjs');
const source = quotaChipHarness.source;

/* F02 用 harness：overlay-lifecycle 同款夹具（暴露 timers/frames/observers 供棘轮计数），
 * executable 换皮额外暴露 state() 读启动后的开关真值。 */
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this.queries = new Map(); this.classes = new Set();
    this.classList = { contains: k => this.classes.has(k), add: k => this.classes.add(k), remove: k => this.classes.delete(k),
      toggle: (k, on) => { if (on) this.classes.add(k); else this.classes.delete(k); } };
    this.textContent = ''; this.innerHTML = ''; this.attributes = []; this.isConnected = true;
  }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  appendChild(el) { this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.remove();
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    return el;
  }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  setAttribute(k, v) { this.dataset[k] = v; }
  querySelector(k) { if (!this.queries.has(k)) this.queries.set(k, new Element()); return this.queries.get(k); }
  querySelectorAll() { return []; }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  focus() {}
  cloneNode() { const c = new Element(this.tagName); c.className = this.className; return c; }
  hasAttribute(k) { return k === 'data-pane-id' ? !!this.pid : k === 'data-session-id' ? !!this.sid : Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return k === 'data-pane-id' ? this.pid : k === 'data-session-id' ? this.sid : this.dataset[k] ?? null; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}

function lsStoreOf(prefs) {
  const store = new Map(Object.entries({ ...(prefs || {}) }));
  return { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(k); } };
}

function boundsHarness(prefs) {
  const store = lsStoreOf(prefs);
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  let panes = [];
  const document = new Element();
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => selector.startsWith('textarea,') ? panes : [],
    elementFromPoint: () => panes[0] || body });
  const timers = new Map(), frames = new Map(), observers = []; let id = 0;
  const sandbox = vm.createContext({ window, document, console, Element, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' }, localStorage: store,
    performance: { now: () => 0 },
    getComputedStyle: el => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: el.style.opacity ?? '1', display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class { constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); } observe() { this.connected = true; } disconnect() { this.connected = false; } },
  });
  const executable = source.replace(/\}\)\(\);\s*$/,
    'window.boundsTest = { state: function() { return state; }, instances: function() { return instances; } };})();');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); }
  function tick() { for (const t of [...timers.values()]) if (t.interval && t.ms === 600) t.fn(); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function setPane(pid) {
    const card = body.appendChild(new Element());
    card.style.marginBottom = pid + 'px';
    const row = card.appendChild(new Element());
    row.className = 'group/toolbar flex items-end gap-3';
    const e = card.appendChild(new Element('textarea'));
    e.pid = pid; e.sid = 'sid_' + pid;
    panes.push(e);
    return card;
  }
  const counts = () => ({
    timers: timers.size,
    frames: frames.size,
    observers: observers.filter(o => o.connected).length,
    bodyChildren: body.children.length,
  });
  return { window, document, body, sandbox, store, timers, frames, observers, inject, tick, boot, setPane, counts };
}

function barOf(root) {
  let bar = null;
  (function walk(e) { for (const c of e.children || []) { if (/zusage-root/.test(c.className || '')) bar = c; walk(c); } })(root);
  return bar;
}

const FORMATTER_SHARD = '00-ui-c-formatters.js';
const PRIMITIVE_SHARD = '00-ui-b-primitives.js';
const shardSrc = (name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8');

/* 宿主 realm 侧无法 instanceof 沙箱函数，用 Object.prototype.toString 判函数。 */
const isFunction = (v) => Object.prototype.toString.call(v) === '[object Function]';

/* ---------- F01：00 层纯函数单一导出（无分片私有副本） ---------- */

const PURE_FNS = ['zuNumTrim2', 'zuNumScale', 'zuNumScaleRounded', 'zuMoney', 'zuEsc', 'zuStampValid', 'zuPctOf'];
const PRIMITIVES = ['zuRtRow', 'zuRtCss', 'zuQuotaSegHtml'];

function countDefinitions(src, name) {
  /* 顶层定义只有 `function <name>(` 一种形态（分片顶层零副作用的 var/function 纪律）。 */
  const re = new RegExp('function ' + name + '\\(', 'g');
  return (src.match(re) || []).length;
}

test('F01: 00-ui 纯函数与原语在全分片范围内只有一处定义（同一导出，非复制粘贴）', () => {
  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.js')).sort();
  const owners = {};
  for (const name of [...PURE_FNS, ...PRIMITIVES, 'quotaBalanceText']) {
    const hits = files.filter((f) => countDefinitions(shardSrc(f), name) > 0);
    assert.equal(hits.length, 1, name + ' 必须只在一个分片定义，实际: ' + hits.join(','));
    const total = files.reduce((a, f) => a + countDefinitions(shardSrc(f), name), 0);
    assert.equal(total, 1, name + ' 定义次数必须为 1，实际 ' + total);
    owners[name] = hits[0];
  }
  for (const name of PURE_FNS) assert.equal(owners[name], FORMATTER_SHARD, name + ' 归 00-ui-c-formatters');
  for (const name of PRIMITIVES) assert.equal(owners[name], PRIMITIVE_SHARD, name + ' 归 00-ui-b-primitives');
  assert.equal(owners.quotaBalanceText, '01-git-and-doc-tooltips.js', '额度金额文本是文档级单点（chip 与 tooltip 共用）');
});

test('F01: 消费端接线——状态条与额度 chip 的渲染切片确实调用 00 层函数（避免空壳 scaffold）', () => {
  /* 状态条路径（07 分片）：数字缩写、费用、时间范围行都委托 00-ui-c。 */
  const barSlice = sliceOverlay('function fmt(n, count) {', 'function cnUnit(x) { return zuNumTrim2(x);', { file: 'src/overlay/07-instance-render-and-tips.js' });
  assert.match(barSlice, /zuNumScale|toFixed/, 'fmt 的缩写算法在切片内');
  const moneySlice = sliceOverlay('function fxRate() {', '/* 费用行：', { file: 'src/overlay/07-instance-render-and-tips.js' });
  assert.match(moneySlice, /return zuMoney\(usd, fxRate\(\), \{ dp: 2, guard: "none" \}\);/, '状态条费用行走 zuMoney（guard none 同桌面口径）');
  const stampSlice = sliceOverlay('function fmtStartS(ms) {', '/* v222：速度卡', { file: 'src/overlay/07-instance-render-and-tips.js' });
  assert.match(stampSlice, /zuStampValid\(ms\) \|\| "NaN-NaN-NaN NaN:NaN:NaN"/, '时间范围行走 zuStampValid');
  /* 文档级路径（01 分片）：Git 计数缩写同走 zuNumTrim2。 */
  const unit2Slice = sliceOverlay('function unit2(x) { return zuNumTrim2(x);', 'function gitNum(n) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
  assert.match(unit2Slice, /return zuNumTrim2\(x\);/, 'unit2 是薄 wrapper，不自带缩写算法');
  /* 额度 chip 路径（11 分片）：候选分段走 zuQuotaSegHtml，金额行走 quotaBalanceText。 */
  const candSlice = sliceOverlay('function quotaCandidates(mode, lang, remain, bands, bandOfFn) {', "var fullAria = (remain", { file: 'src/overlay/11-instance-toolbar-chips.js' });
  assert.match(candSlice, /return zuQuotaSegHtml\(esc\(label\), shownPct\(seg\.pct\), bandOfFn\(bands, seg\.pct\)\);/, '候选分段走 00-ui-b 原语');
  const chipAmt = sliceOverlay('var summary = q.quotaSummary;', 'return { kind: "error"', { file: 'src/overlay/11-instance-toolbar-chips.js' });
  assert.match(chipAmt, /quotaBalanceText\(\{ amount: summary\.remaining, currency: summary\.currency \}\)/, 'Key 剩余额度金额走文档级单点');
});

test('F01: VM 调用踪迹——cnUnit/unit2/fmtMoney/fmtStartS 路由到 00-ui-c 的同一批函数对象', () => {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(shardSrc(FORMATTER_SHARD), sandbox, { filename: FORMATTER_SHARD });

  /* 冻结原始纯函数对象，换上计数踪迹：此后所有 wrapper 调用若仍命中踪迹，即证明
   * 它们经全局绑定解析到同一个对象（重定义副本不会经过这里，值相等也会漏——身份才算数）。 */
  const pristine = {};
  for (const name of ['zuNumTrim2', 'zuMoney', 'zuStampValid']) {
    assert.ok(isFunction(sandbox[name]), name + ' 由 00-ui-c 分片导出');
    pristine[name] = sandbox[name];
  }
  const calls = { zuNumTrim2: 0, zuMoney: 0, zuStampValid: 0 };
  for (const name of Object.keys(calls)) {
    const orig = pristine[name];
    sandbox[name] = function traced(x, y, z) {
      calls[name]++;
      return orig(x, y, z);
    };
  }
  /* fmtMoney→fxRate 读 state.data.fx.rate：stub 供给（与 07 分片实现同形）。 */
  vm.runInContext('var state = { data: { fx: { rate: 7.25 } } };', sandbox);
  vm.runInContext(sliceOverlay('function cnUnit(x) { return zuNumTrim2(x);', 'function sec(ms) {', { file: 'src/overlay/07-instance-render-and-tips.js' }), sandbox);
  vm.runInContext(sliceOverlay('function fxRate() {', '/* 费用行：', { file: 'src/overlay/07-instance-render-and-tips.js' }), sandbox);
  vm.runInContext(sliceOverlay('function fmtStartS(ms) {', '/* v222：速度卡', { file: 'src/overlay/07-instance-render-and-tips.js' }), sandbox);
  vm.runInContext(sliceOverlay('function unit2(x) { return zuNumTrim2(x);', 'function gitNum(n) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' }), sandbox);

  /* wrapper 仍是独立薄壳（「共用实现」不等于「共用包装」）。 */
  assert.notStrictEqual(sandbox.cnUnit, pristine.zuNumTrim2);
  assert.notStrictEqual(sandbox.unit2, sandbox.cnUnit);
  assert.notStrictEqual(sandbox.fmtMoney, pristine.zuMoney);

  /* 状态条数字路径：cn 强制走踪迹（fmt 的调用形是 cnUnit(n/1e4)+"万"——除法留在调用方）。 */
  assert.equal(sandbox.cnUnit(58.25), '58.25');
  assert.equal(calls.zuNumTrim2, 1);
  /* 文档级 Git 计数路径：同一踪迹继续计数 → 同一函数对象（gitNum 的调用形 unit2(n/1e4)）。 */
  assert.equal(sandbox.unit2(142), '142');
  assert.equal(calls.zuNumTrim2, 2);
  assert.strictEqual(sandbox.unit2(9.999), '10', '至多两位小数去尾零（9.999→"10.00"→"10"，算法原样）');
  assert.equal(calls.zuNumTrim2, 3);
  /* 费用路径：fmtMoney(2) × 汇率 7.25 → ¥14.50，且经过同一个 zuMoney 对象。 */
  assert.equal(sandbox.fmtMoney(2), '¥14.50');
  assert.equal(calls.zuMoney, 1);
  /* 时间范围路径：fmtStartS 经 zuStampValid。 */
  assert.match(String(sandbox.fmtStartS(1730000000123)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(calls.zuStampValid, 1);
  assert.equal(sandbox.fmtStartS(NaN), '?', 'NaN 是 falsy：空值守卫先于格式化（算法原样）');
  assert.equal(sandbox.fmtStartS('abc'), 'NaN-NaN-NaN NaN:NaN:NaN', '解析不出的非空值走 zuStampValid 的 Invalid 串');
  assert.equal(calls.zuStampValid, 2);
});

test('F01: 真实渲染——同一沙箱内额度 chip（quotaBalanceText/rt-row）与状态条（fmt 万单位）同时产出', () => {
  const h = quotaChipHarness.harness();
  const ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const NOW = Date.now();
  h.window.__zusageUpdate(h.payload({ quota: { status: 'ok', fetchedAt: NOW, stale: false, error: '',
    quotaSummary: { limit: 10, used: 3, remaining: 7, currency: 'USD' } } }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, '额度 chip 已挂载（真实 feature 路径）');
  assert.match(chip.innerHTML, /额度 \$7\.00/, 'chip 金额经 quotaBalanceText 数字化（Number().toFixed(2)）');
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl();
  assert.ok(tip, 'chip tooltip 已挂载');
  assert.match(tip.innerHTML, /class="rt-row"/, 'tooltip 行走 00-ui-b 的 rt-row 外壳（zuRtRow）');
  assert.match(tip.innerHTML, /Key 总额度/, '额度 tooltip 主行在位');
  assert.match(tip.innerHTML, /\$3\.00 \/ \$10\.00/, 'tooltip 金额与 chip 同一 quotaBalanceText 口径');
  /* 状态条路径：今日 token 经 fmt()（cnNum 缺省开）产出中文单位缩写。格面 html 在 .zu-main
   * 元素上（夹具不解析 innerHTML，cells 写进 querySelector 缓存的元素桩）。 */
  const payload = h.payload({ quota: { status: 'ok', fetchedAt: NOW, stale: false, error: '',
    quotaSummary: { limit: 10, used: 3, remaining: 7, currency: 'USD' } } });
  payload.today = { total: 222222, input: 150000, output: 72222, cache_read: 0, requests: 4 };
  h.window.__zusageUpdate(payload);
  let bar = null;
  (function walk(e) { for (const c of e.children || []) { if (/zusage-root/.test(c.className || '')) bar = c; walk(c); } })(h.body);
  assert.ok(bar, '状态条已挂载');
  const mainEl = bar.querySelector('.zu-main');
  assert.ok(mainEl, '条面主容器元素在位');
  assert.match(mainEl.innerHTML, /22\.22万/, '状态条今日格经 fmt()（→cnUnit→zuNumTrim2）产出中文单位');
  assert.equal(h.window.quotaTest.state().cost, 1, '费用行开关缺省开（同一渲染面共享 00 层口径）');
  h.window.__zusageDispose && h.window.__zusageDispose();
});

/* ---------- F02：开关三态、损坏保护、启停生命周期 ---------- */

function bootStateWith(prefs) {
  const h = boundsHarness(prefs);
  h.inject();
  h.boot();
  return { h, state: h.window.boundsTest.state() };
}

test('F02: 缺省开开关——缺失=开、显式 "0"=关、非布尔异常值不开错（仅字面 "0" 生效）', () => {
  const ON_KEYS = ['zusage3.taskBgBadge', 'zusage3.cost', 'zusage3.sessRunSpin'];
  for (const key of ON_KEYS) {
    const name = key.replace('zusage3.', '');
    assert.equal(bootStateWith({}).state[name], 1, name + ' 缺失=缺省开');
    assert.equal(bootStateWith({ [key]: '0' }).state[name], 0, name + ' 显式 "0"=关');
    assert.equal(bootStateWith({ [key]: 'garbage' }).state[name], 1, name + ' 非布尔异常值≠关（按实现仍开）');
    assert.equal(bootStateWith({ [key]: 'false' }).state[name], 1, name + ' 字符串 "false"≠显式关');
    assert.equal(bootStateWith({ [key]: '' }).state[name], 1, name + ' 空串≠显式关（?? 不回退到默认参）');
  }
});

test('F02: 缺省关开关——缺失=关、显式 "1"=开、非布尔异常值不开（fail-closed）', () => {
  const OFF_KEYS = ['zusage3.qAutorun', 'zusage3.forceKmb', 'zusage3.quotaRemain'];
  for (const key of OFF_KEYS) {
    const name = key.replace('zusage3.', '');
    /* qAutorun 在状态初始化器里没有键位：缺失=undefined（与 0 同判 falsy），按实现原样锁。 */
    assert.ok(!bootStateWith({}).state[name], name + ' 缺失=缺省关（falsy）');
    assert.equal(bootStateWith({ [key]: '1' }).state[name], 1, name + ' 显式 "1"=开');
    assert.ok(!bootStateWith({ [key]: 'garbage' }).state[name], name + ' 非布尔异常值不开');
    assert.ok(!bootStateWith({ [key]: 'true' }).state[name], name + ' 字符串 "true"≠显式开');
  }
});

test('F02: 损坏保护——损坏 JSON 不崩、偏好回落缺省（不重建不抛出）', () => {
  /* show 的 JSON.parse 在共享 try 首位：损坏会中止其后的全部偏好读，状态整体落缺省——
   * 现实现语义按原样锁定（崩溃防护 + 缺省保底），不修不绕。 */
  const { state } = bootStateWith({ 'zusage3.show': '{not json', 'zusage3.taskBgBadge': '0' });
  assert.equal(state.taskBgBadge, 1, '损坏 show 之后的偏好读被共享 try 中止，开关落缺省开');
  /* mascotRoster 的解析有独立 try：损坏不影响其后的读链，roster 保持对象（不被坏串替换）。 */
  const ok = bootStateWith({ 'zusage3.mascotRoster': '{bad', 'zusage3.taskBgBadge': '0' });
  assert.equal(ok.state.taskBgBadge, 0, '独立 try 的损坏键不中止共享读链：显式 "0" 仍生效');
  assert.equal(typeof ok.state.mascotRoster, 'object', '损坏 roster 回落缺省阵容对象，不抛出不重建');
  assert.ok(ok.state.mascotRoster && ('c' in ok.state.mascotRoster), 'roster 仍是键位完整的阵容表');
});

test('F02: 启停 ×100——⚙ change 处理器循环驱动下 timer/rAF/observer/DOM 计数零增长', () => {
  const h = boundsHarness();
  h.setPane('workspace-main');
  h.inject(); h.boot(); h.tick();
  assert.ok(barOf(h.body), 'harness sanity: 状态条已挂载（含齿轮入口）');
  /* 假时钟：冻结沙箱时钟，循环期间任何时间驱动路径都确定性空转。 */
  vm.runInContext('var __zuNow = { v: 1000000 }; Date.now = function () { return __zuNow.v; }; performance.now = function () { return __zuNow.v; };', h.sandbox);
  /* 齿轮公开打开路径拿面板（overlay-quota-chip/overlay-lifecycle 同款），change 监听是真实注册链。 */
  const bar = barOf(h.body);
  const gear = bar.queries.get('.zu-gear');
  for (const fn of (gear.listeners.get('click')) || []) fn({ stopPropagation() {} });
  const panel = h.body.children.find((e) => /zu-settings/.test(e.className || ''));
  assert.ok(panel, '设置面板经齿轮打开（真实开关入口）');
  const changes = panel.listeners.get('change');
  assert.ok(changes && changes.length >= 1, 'change 处理器已注册');
  const box = { classList: { contains: (k) => k === 'zu-task-bg-badge' }, closest: () => null, checked: false };
  const fire = () => { for (const fn of changes) fn({ target: box }); };
  box.checked = false; fire();   // 先落到「禁用」基线
  const baseline = h.counts();
  assert.equal(h.window.boundsTest.state().taskBgBadge, 0, 'harness sanity: change 处理器真实改写状态');
  for (let i = 1; i <= 100; i++) {
    box.checked = true; fire();
    box.checked = false; fire();
    if (i === 1 || i === 50 || i === 100) {
      assert.equal(h.window.boundsTest.state().taskBgBadge, 0, '第 ' + i + ' 轮结束仍为禁用（每轮都真实写穿）');
      assert.deepEqual(h.counts(), baseline, '第 ' + i + ' 轮后棘轮计数不增长');
    }
  }
  assert.equal(h.store.getItem('zusage3.taskBgBadge'), '0', '显式禁用持久化为字面 "0"');
  box.checked = true; fire();
  assert.equal(h.window.boundsTest.state().taskBgBadge, 1, '最后再启用即时生效');
  assert.equal(h.store.getItem('zusage3.taskBgBadge'), '1', '启用持久化为字面 "1"');
  assert.deepEqual(h.counts(), baseline, '101 轮启停后 timer/rAF/observer/DOM 全部回到基线');
  h.window.__zusageDispose();
});
