const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

/* specs/perf-lag-reduction.md 规则 19（信号驱动批）验收夹具：与 overlay-lifecycle 同源的
 * fakeClock/Element/runFrame 形态，另注入 ResizeObserver 桩走信号路径（lifecycle 夹具不注入 RO、
 * 锁无 RO 环境的 TRACK_IDLE_MS 降级路径）。显隐/溢出的读取计数全部确定性：composer 矩形、
 * elementFromPoint、探针克隆（cloneNode）、溢出段入口（.zu-main 的 zu-clip toggle 成对出现）。 */

let H = null;   // 当前夹具：Element 原型方法需要上报读取计数与事件序列

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this.queries = new Map(); this.classes = new Set();
    this.classList = { contains: k => this.classes.has(k), add: k => this.classes.add(k), remove: k => this.classes.delete(k),
      toggle: (k, on) => { if (H) H.log.push('toggle:' + k + ':' + this.tagName); if (on) this.classes.add(k); else this.classes.delete(k); } };
    this.textContent = ''; this.innerHTML = ''; this.attributes = []; this.isConnected = true;
  }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  appendChild(el) { if (H) H.log.push('append'); this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.remove();
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    return el;
  }
  remove() { if (H) H.log.push('remove'); if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  querySelector(k) { if (!this.queries.has(k)) this.queries.set(k, new Element()); return this.queries.get(k); }
  querySelectorAll() { return []; }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  cloneNode() { if (H) H.counts.clones++; const c = new Element(this.tagName); c.className = this.className; return c; }
  hasAttribute(k) { return k === 'data-pane-id' ? !!this.pid : k === 'data-session-id' ? !!this.sid : Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return k === 'data-pane-id' ? this.pid : k === 'data-session-id' ? this.sid : this.dataset[k] ?? null; }
  getBoundingClientRect() {
    if (H) { H.counts.rects++; H.log.push('rect'); }
    if (this.rect) return this.rect;
    return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 };
  }
}

function harness(ls = { getItem: () => null, setItem() {} }) {
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  let panes = [];
  const document = new Element();
  const dialogs = [];       // [role="dialog"] 注册表（模态验收用）
  const settingsEls = [];   // 设置页标记注册表（1s 结构探针验收用）
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => {
      const s = String(selector);
      if (s.startsWith('textarea,')) return panes;
      /* 崩塌守卫的组合选择器：对话框 + 设置页标记合并计数（与产品 TRACK_GUARD_SEL 的构成对应，
       * 按构成判定而不是逐字匹配，产品侧只增删同类标记不破坏夹具） */
      if (s.includes('[role="dialog"]') && s.includes('settings-page')) return [...dialogs, ...settingsEls];
      if (s.includes('[role="dialog"]')) return dialogs;
      if (s.includes('settings-page') || s.includes('data-settings-')) return settingsEls;
      return [];
    },
    elementFromPoint: () => { if (H) H.counts.hits++; return panes[0] || body; } });
  const timers = new Map(), frames = new Map(), observers = [], ros = []; let id = 0;
  class RO {
    constructor(cb) { this.cb = cb; this.targets = new Set(); this.disconnected = false; ros.push(this); }
    observe(t) { this.targets.add(t); }
    unobserve(t) { this.targets.delete(t); }
    disconnect() { this.targets.clear(); this.disconnected = true; }
  }
  const sandbox = vm.createContext({ window, document, console, Element, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' }, localStorage: ls,
    performance: { now: () => 0 },
    getComputedStyle: el => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: el.style.opacity ?? '1',
      display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible',
      position: el.style.position || 'static', zIndex: el.style.zIndex || 'auto',
      fontSize: el.style.fontSize || '14px', fontFamily: 'FixtureFont', font: '14px FixtureFont',
      letterSpacing: 'normal', fontVariantNumeric: 'normal', pointerEvents: el.style.pointerEvents || 'auto' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class { constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); } observe(t) { this.target = t; this.connected = true; } disconnect() { this.connected = false; } },
    ResizeObserver: RO,
  });
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.lifecycleTest = { mascot: function() { return state; }, instances: function() { return instances; }, setBarTheme: function(t) { setBarTheme(t); } };})();');
  function inject() { window.__zusageOverlay = false; H.log.length = 0; vm.runInContext(executable, sandbox); }
  function tick() { for (const t of [...timers.values()]) if (t.interval && t.ms === 600) t.fn(); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function setPanes(keys, opts = {}) {
    panes = keys.map(k => { const card = body.appendChild(new Element()); card.style.marginBottom = k + 'px';
      const e = card.appendChild(new Element('textarea')); e.pid = k; e.sid = 'sid_' + k;
      if (opts.toolbar) {
        const row = card.appendChild(new Element());
        row.className = 'group/toolbar flex items-end gap-3';
      }
      return e; });
    return panes.map(e => e.parentElement);
  }
  const fixture = { window, document, body, root, timers, frames, observers, ros, sandbox, dialogs, settingsEls,
    log: [], counts: { rects: 0, hits: 0, clones: 0 },
    inject, tick, boot, setPanes,
    /* 手动触发：RO 尺寸信号 / body 直属子层增删（Radix Portal 语义 → 崩塌守卫失效） */
    fireResize(t) { ros.forEach(o => { if (o.targets.has(t)) o.cb([{ target: t }], o); }); },
    fireBodyMutations() { observers.forEach(o => { if (o.connected && o.target === body) o.fn([], o); }); },
    runFrame() { const queued = [...frames]; frames.clear(); for (const [, fn] of queued) fn(); } };
  H = fixture;   // Element 原型方法（rect 计数/事件序列/克隆计数）上报到当前夹具
  return fixture;
}

function fakeClock(h, start) {
  vm.runInContext(`var __zuNow = { v: ${start} }; Date.now = function () { return __zuNow.v; }; var performance = { now: function () { return __zuNow.v; } };`, h.sandbox);
  return h.sandbox.__zuNow;
}

/* 资源中心的性能观测链（默认开）有自己的 rAF 采样并偶发读矩形——与本夹具的读取计数无关，
 * 全部用例按 overlay-lifecycle 的帧计数用例同款用 RC_OFF 种子关闭，保证计数只来自 track。 */
const RC_MASTER_OFF_SEED = { 'zusage3.sysmonCfg': JSON.stringify({ schemaVersion: 2, enabled: false }) };
function seededLs(seed) {
  const store = new Map(Object.entries(seed));
  return { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); },
    dump: () => Object.fromEntries(store) };
}

function assertTrackClean(h) {
  assert.equal(h.window.__zusageDiag.trackErr, undefined, 'track 不得抛异常（夹具缺口或产品缺陷都会在这里现形）：' + String(h.window.__zusageDiag.trackErr || '').split('\n')[0]);
}
function countComposerRects(card) {
  const ta = card.children.find(e => e.tagName === 'TEXTAREA');
  const real = ta.getBoundingClientRect.bind(ta);
  const counter = { reads: 0, ta };
  ta.getBoundingClientRect = function () { counter.reads++; return real(); };
  return counter;
}
function findBarInCard(card) { return card.children.find(e => /zusage-root/.test(e.className || '')); }
function findMain(bar) { return bar.querySelector('.zu-main'); }

/* ---------- 验收 a：静止、无信号 —— 零几何读取 ---------- */
test('rule 19 signal-driven: idle in-card frames read zero geometry while only time passes', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();   // 首帧：几何段执行
  const bar = findBarInCard(card);
  assert.equal(bar.style.display, 'flex', 'harness sanity: 首帧几何段把内嵌条显示出来');
  const base = { rects: geo.reads, hits: h.counts.hits };
  /* 60fps × 2 秒：旧实现按 TRACK_IDLE_MS 兜底每 100ms 读一次（≥12 次，先红）；信号驱动后为 0。
   * 1s 崩塌守卫的廉价结构探针在此跑两次（对话框/设置页标记计数稳定），不产生任何几何读取。 */
  for (let i = 0; i < 120; i++) { now.v += 16; h.runFrame(); }
  assert.equal(bar.style.display, 'flex', '静止期条保持显示（无迟滞误判）');
  assert.equal(geo.reads, base.rects, '静止 120 帧 composer 矩形读取为 0（时间兜底轮询=回归）');
  assert.equal(h.counts.hits, base.hits, '静止 120 帧 elementFromPoint 命中测试为 0');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 b：仅宿主弄脏自身 DOM（模拟流式，无插件侧信号）—— 零几何读取 ---------- */
test('rule 19 signal-driven: host-only DOM churn without plugin signals reads zero geometry', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const base = { rects: geo.reads, hits: h.counts.hits };
  const noise = new Element('p');
  for (let i = 0; i < 120; i++) {
    now.v += 16;
    card.appendChild(noise); noise.remove();   // 宿主流式改写自己的子树：不触发任何插件侧信号
    h.runFrame();
  }
  assert.equal(geo.reads, base.rects, '宿主弄脏自身 DOM 的 120 帧零 composer 读取（旧实现 100ms 兜底逐帧读，先红）');
  assert.equal(h.counts.hits, base.hits, '宿主弄脏不触发命中测试');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 c：信号到来 —— 下一次 rAF 内一次读取并对账 ---------- */
test('rule 19 signal-driven: resize observer / viewport / content change each reconcile exactly once', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card), main = findMain(bar);
  let cwReads = 0;
  Object.defineProperty(main, 'clientWidth', { get: () => { cwReads++; return 480; }, configurable: true });

  // composer 尺寸信号（ResizeObserver）：先推进 300ms 让 250ms 溢出节流到期 → 下一帧读取 + 对账一次
  now.v += 300;
  const beforeRo = { rects: geo.reads, cw: cwReads };
  h.fireResize(geo.ta);
  h.runFrame();
  assert.ok(geo.reads > beforeRo.rects, 'RO 尺寸信号的下一帧执行几何段');
  assert.ok(cwReads > beforeRo.cw, '同一帧完成溢出对账（250ms 节流已到期）');
  const settled = { rects: geo.reads, cw: cwReads, hits: h.counts.hits };
  h.runFrame();
  assert.equal(geo.reads, settled.rects, '一次信号只换一次几何段');
  assert.equal(cwReads, settled.cw, '一次信号只换一次溢出对账');

  // 视口变化（既有逐帧标量比较信号）：当帧执行；溢出对账被 250ms 节流 → 记欠账
  const beforeVp = { rects: geo.reads, cw: cwReads };
  h.sandbox.innerWidth = 900;
  h.runFrame();
  assert.ok(geo.reads > beforeVp.rects, '视口变化当帧执行几何段（保持期语义由 overlay-lifecycle 锁）');
  assert.equal(cwReads, beforeVp.cw, '节流窗口内的视口帧不做溢出对账（欠账记账）');
  // 欠账由届满轻量帧补齐：越过保持期（400ms）+ 节流（250ms）后的下一帧把对账排到浏览器渲染之后（v728：
  // rAF 回调排在样式重算/布局之前，在那里读几何等于替宿主垫付本帧的重排）——rAF 帧内零读取，渲染后任务只跑溢出段
  const beforeLight = { rects: geo.reads, hits: h.counts.hits };
  now.v += 460;
  h.runFrame();
  assert.equal(cwReads, beforeVp.cw, '轻量帧的 rAF 回调内不读宽（对账排到渲染之后）');
  h.boot();   /* 跑渲染后的 0ms 任务 */
  assert.ok(cwReads > beforeVp.cw, '欠账由渲染后的轻量对账补齐（一次性视口信号不因节流丢失）');
  assert.equal(geo.reads, beforeLight.rects, '轻量帧零显隐矩形读取');
  assert.equal(h.counts.hits, beforeLight.hits, '轻量帧零命中测试');

  // 条面内容变化（render 重建，v728）：内嵌形态下不再触发全量几何段——rAF 帧零读取，对账排到浏览器渲染之后；
  // 距上次测量已满 1s（探针低频复核间隔）→ 渲染后对账里重测一次（3 克隆）；内容未变则零读取零克隆
  now.v += 1100;
  const beforeRender = { rects: geo.reads, clones: h.counts.clones };
  h.window.lifecycleTest.instances()[0].render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  h.runFrame();
  assert.equal(geo.reads, beforeRender.rects, '条面重建后的下一 rAF 帧不做全量几何段（纯内容变化走溢出欠账，零显隐读取）');
  assert.equal(h.counts.clones, beforeRender.clones, 'rAF 帧内不插探针（对账在浏览器渲染之后）');
  h.boot();
  assert.equal(h.counts.clones, beforeRender.clones + 3, '渲染后对账重测一次：三档各一个克隆（距上次测量已满 1s）');
  const afterResig = { rects: geo.reads, clones: h.counts.clones };
  h.window.lifecycleTest.instances()[0].render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  h.runFrame(); h.boot();
  assert.equal(geo.reads, afterResig.rects, '内容未变的泵帧不再触发几何段（置脏已条件化）');
  assert.equal(h.counts.clones, afterResig.clones, '内容未变不重测');
  now.v += 10500;   // 越过守卫 1s 地板与探针 1s 复核间隔：无信号即无读取无克隆
  h.runFrame(); h.boot();
  assert.equal(geo.reads, afterResig.rects, '时钟推进本身不产生几何读取（10s 强制过期项已删）');
  assert.equal(h.counts.clones, afterResig.clones, '时钟推进不再引发探针重测');

  // 卡片重挂（cardMode 翻转）：below-card 逐帧跟随 → 补工具行 heavy 切内嵌 → 首帧读取；条被清后补挂零读取
  const h2 = harness(), [card2] = h2.setPanes(['a']);   // 无工具行 → below-card 悬浮
  const geo2 = countComposerRects(card2);
  fakeClock(h2, Date.now());
  h2.inject(); h2.boot();
  h2.runFrame();
  const grew = geo2.reads;
  h2.runFrame();
  assert.ok(geo2.reads > grew, 'harness sanity: below-card 悬浮形态不设门逐帧跟随');
  const row = card2.appendChild(new Element());
  row.className = 'group/toolbar flex items-end gap-3';
  h2.tick();   // heavy：mountInCard 成功，cardMode 翻真
  const beforeFlip = geo2.reads;
  h2.runFrame();
  assert.ok(geo2.reads > beforeFlip, 'cardMode 翻转（卡片重挂回内嵌）后的首帧执行几何段');
  const bar2 = findBarInCard(card2);
  bar2.remove();
  const beforeRemount = geo2.reads;
  h2.runFrame();
  assert.equal(bar2.parentElement, card2, 'v80 帧级补挂对账仍每帧');
  assert.equal(geo2.reads, beforeRemount, '补挂对账不读几何（纯 DOM 引用比较）');
  assertTrackClean(h);
  assertTrackClean(h2);
  h.window.__zusageDispose();
  h2.window.__zusageDispose();
});

/* ---------- 验收 c-c：条面横向滚动 —— 事件只置脏标，下一帧执行一次几何段 ---------- */
test('rule 19 signal-driven: a bar-surface scroll event marks geometry dirty and the next frame reconciles exactly once', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card), main = findMain(bar);
  now.v += 320; h.runFrame();   // 越过视口保持期，回到静止态
  for (let i = 0; i < 10; i++) h.runFrame();
  const base = { rects: geo.reads, hits: h.counts.hits };
  for (let i = 0; i < 10; i++) h.runFrame();
  assert.equal(geo.reads, base.rects, 'sanity: idle frames read nothing');
  const scrollListeners = main.listeners.get('scroll');
  assert.ok(scrollListeners && scrollListeners.length, 'harness sanity: the bar surface carries a scroll listener');
  scrollListeners.forEach((fn) => fn({ type: 'scroll' }));
  h.runFrame();
  assert.ok(geo.reads > base.rects, 'a scroll event executes the geometry pass on the next frame');
  const after = { rects: geo.reads, hits: h.counts.hits };
  for (let i = 0; i < 10; i++) h.runFrame();
  assert.equal(geo.reads, after.rects, 'one scroll signal = one geometry pass (no per-frame polling afterwards)');
  assert.equal(h.counts.hits, after.hits, 'the pass is not repeated while idle');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 d：宿主模态 / 原生设置页 —— 按原迟滞收起，关闭后恢复 ---------- */
test('rule 19 collapse guard: host modal collapses the bar with the original hysteresis and restores on close', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card);
  assert.equal(bar.style.display, 'flex', 'harness sanity: 条已显示');
  // Radix 语义：dialog + 全屏遮罩 Portal 到 body 直属子层 → hcObserver 回调 → 崩塌守卫失效。
  // 先推进 200ms 让 modalOpenCached 的 150ms TTL 过期（首帧评估过一次「无模态」）。
  now.v += 200;
  const dialog = h.document.body.appendChild(new Element('div'));
  dialog.setAttribute('role', 'dialog');
  h.dialogs.push(dialog);
  const mask = h.document.body.appendChild(new Element('div'));
  mask.style.position = 'fixed'; mask.style.zIndex = '50';
  mask.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
  h.fireBodyMutations();
  h.runFrame();   // 守卫失效帧：全量几何段，modalOpen 真值 → 判不可见，起迟滞
  assert.equal(bar.style.display, 'flex', '首个模态帧不立即收（400ms 迟滞原样）');
  now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'flex', '迟滞进行中不收');
  now.v += 300; h.runFrame();   // hideSince +400：恰满不收（> 400 才收）
  assert.equal(bar.style.display, 'flex', '迟滞恰 400ms 仍不收');
  now.v += 100; h.runFrame();   // +500：收条
  assert.equal(bar.style.display, 'none', '迟滞期满收条（v62 行为不回退）');
  // 收条后空闲：零几何读取（守卫签名稳定、无信号；旧实现按 100ms 兜底持续读，先红）
  const base = { rects: h.counts.rects, hits: h.counts.hits };
  for (let i = 0; i < 30; i++) { now.v += 16; h.runFrame(); }
  assert.equal(h.counts.rects, base.rects, '条隐藏且模态未变的 30 帧零几何读取');
  assert.equal(h.counts.hits, base.hits, '隐藏期零命中测试');
  // 关闭模态：Portal 卸载 → 守卫再次触发 → 复显
  h.dialogs.pop();
  mask.remove(); dialog.remove();
  h.fireBodyMutations();
  h.runFrame();
  assert.equal(bar.style.display, 'flex', '模态关闭后复显');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('rule 19 collapse guard: host settings page marker is caught by the 1s structural probe and restores', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card);
  // 宿主设置页标记出现（挂在应用树内，不经 body 观察器），并盖住输入框中心（命中测试判被盖）
  const marker = h.document.body.appendChild(new Element('div'));
  marker.setAttribute('data-testid', 'settings-page');
  h.settingsEls.push(marker);
  h.document.elementFromPoint = () => marker;
  const beforeProbe = geo.reads;
  now.v += 1000; h.runFrame();   // 1s 廉价结构探针：标记计数 0→1 → 守卫触发 → 全量几何段
  assert.ok(geo.reads > beforeProbe, '结构探针发现设置页标记后执行几何段');
  assert.equal(bar.style.display, 'flex', '首个被盖帧不立即收');
  now.v += 400; h.runFrame();
  assert.equal(bar.style.display, 'flex', '迟滞恰满不收');
  now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'none', '迟滞期满收条（v91/v566 行为不回退）');
  // 签名稳定的 1s 探针不触发几何段（条已隐藏，仍不读）
  const settled = geo.reads;
  now.v += 1000; h.runFrame();
  now.v += 1000; h.runFrame();
  assert.equal(geo.reads, settled, '标记计数稳定时守卫不重复触发几何段');
  // 关闭设置页：标记消失 + 命中恢复 → 守卫触发 → 复显
  h.settingsEls.pop();
  marker.remove();
  h.document.elementFromPoint = () => card.children.find(e => e.tagName === 'TEXTAREA');
  now.v += 1000; h.runFrame();
  assert.equal(bar.style.display, 'flex', '设置页关闭后复显');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 e：溢出对账 ≤250ms 一次、轻量帧补账、探针单一读阶段 ---------- */
test('rule 19 overflow reconciliation is capped at 250ms with a light catch-up frame and one read phase', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card), main = findMain(bar);
  Object.defineProperty(main, 'clientWidth', { get: () => 480, configurable: true });
  let clipToggles = 0;
  const realToggle = main.classList.toggle.bind(main.classList);
  main.classList.toggle = (k, on) => { if (k === 'zu-clip' || k === 'zu-clip-left') clipToggles++; return realToggle(k, on); };
  const inst = h.window.lifecycleTest.instances()[0];
  /* today.tokens / context_window 已实证改变条面 HTML（didRebuild 真值）；session/last_turn 的
   * 展示值来自桥 live 数据，夹具里不进 innerHTML。三变体轮换。 */
  const frameA = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 111111, requests: 3 }, context_window: 111111 };
  const frameB = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 };
  const frameC = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 333333, requests: 5 }, context_window: 333333 };
  /* 首次测量走一次信号帧（RO）：全量段同步对账，三克隆 */
  now.v += 300; h.fireResize(geo.ta); h.runFrame();
  assert.equal(h.counts.clones, 3, 'harness sanity: 信号帧的首次对账测了三档');
  /* 连续重建条面 + 每帧 16ms（共 960ms）：条面重建只记溢出欠账（v728）——对账在 250ms 网格上、排到浏览器渲染之后，
   * 至多 4 次；距上次测量不足 1s（探针低频复核间隔）→ 不重测，欠账保留到满 1s 那一拍 */
  for (let i = 0; i < 60; i++) { now.v += 16; inst.render([frameA, frameB, frameC][i % 3]); h.runFrame(); h.boot(); }
  assert.ok(clipToggles <= 15, `溢出对账至多每 250ms 一次（960ms 内 zu-clip 系 toggle ${clipToggles} 次 ≤15；旧实现逐帧对账约 180，先红）`);
  assert.ok(clipToggles >= 6, 'harness sanity: 960ms 内对账至少发生 3 次（欠账在 250ms 网格上复核）');
  assert.equal(h.counts.clones, 3, '距上次测量不足 1s：流式期的条面重建不触发重测（旧实现每次对账见到新签名都重测，960ms 内 ≥9 个克隆）');
  // 错过节流的宽度类信号：RO 在节流窗口内到来 → 本帧欠账；届满后的 rAF 帧只排任务，渲染后任务补账（零显隐读取）
  const cap = { toggles: clipToggles, rects: geo.reads, hits: h.counts.hits };
  h.fireResize(geo.ta);
  h.runFrame();
  assert.ok(geo.reads > cap.rects, '节流窗口内的 RO 信号仍执行显隐判定');
  assert.equal(clipToggles, cap.toggles, '溢出对账被节流（欠账记账）');
  const beforeLight = { rects: geo.reads, hits: h.counts.hits };
  now.v += 340; h.runFrame();   // 距上次对账 ≥250ms 且距上次测量 ≥1s：rAF 帧不读几何，对账排到渲染之后
  assert.equal(clipToggles, cap.toggles, 'rAF 帧内不对账（v728：对账在浏览器渲染之后）');
  assert.equal(geo.reads, beforeLight.rects, '轻量帧零显隐矩形读取');
  // 单一读阶段：这一拍重测——三个探针克隆全部 append 完成后才开始读取，读取之间无 append
  h.log.length = 0;
  h.boot();
  assert.ok(clipToggles > cap.toggles, '欠账由渲染后的轻量对账补齐（一次性尺寸信号不丢）');
  assert.equal(geo.reads, beforeLight.rects, '轻量帧零显隐矩形读取');
  assert.equal(h.counts.hits, beforeLight.hits, '轻量帧零命中测试');
  assert.equal(h.counts.clones, 6, 'harness sanity: 满 1s 的这一拍重测，恰 3 个新克隆');
  const seq = h.log, lastAppend = seq.lastIndexOf('append');   // 前 3 个 append 是克隆内层入壳，后 3 个才是探针入文档
  assert.ok(lastAppend >= 5, 'harness sanity: 探针已插入文档');
  assert.deepEqual(seq.slice(lastAppend - 2, lastAppend + 5), ['append', 'append', 'append', 'rect', 'rect', 'rect', 'rect'],
    '三克隆全部插入后统一读取（每次重测至多一次强制布局，写读不交错）');
  assert.equal(seq.slice(lastAppend + 1).includes('append'), false, '读取阶段不再有插入（先读完再写）');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 e-b：两道 250ms 门共用帧时钟——补账不丢 ---------- */
/* 对账门（trackOvAt）记的是帧首的 trackNow，档位探针门（narrowCheckAt）原自取 Date.now()——比帧首晚「几何段
 * 走到探针之前花掉的时间」。夹具用 .zu-main 的 clientWidth 读取缝模拟这段耗时：指定帧内首次读宽把假时钟
 * 拨快 1ms（真机实测 1~15ms）。随后收窄窗口（下一条对账应进窄档），让补账帧恰好落在 trackOvAt+250：
 * 两个时间戳差 1ms 时，对账门放行而探针门判「未到期」，欠账却已销，档位从此停在宽档（WDA-96）。 */
function oneClockHarness() {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card), main = findMain(bar);
  let room = 900, workThisFrame = false, bumped = false;
  Object.defineProperty(main, 'clientWidth', { get: () => {
    if (workThisFrame && !bumped) { bumped = true; now.v += 1; }   // 几何段耗时：只在指定帧的首次读宽拨一次
    return room;
  }, configurable: true });
  const frame = work => { workThisFrame = work; bumped = false; h.runFrame(); };
  /* 一趟带「几何段耗时」的全量对账（可用宽 900 → 宽档）；返回该帧帧首的 trackNow（= 这趟对账的 trackOvAt） */
  const settleWide = () => { now.v += 300; room = 900; h.fireResize(geo.ta); frame(true); assert.equal(bar.classes.has('zu-narrow'), false, 'harness sanity: 900px 可用宽不进窄档'); return now.v - 1; };
  return { h, geo, now, bar, frame, settleWide, setRoom: w => { room = w; } };
}

test('rule 19 overflow reconciliation: a catch-up frame landing exactly on the 250ms boundary still runs the tier probe (one clock for both gates)', () => {
  const { h, geo, now, bar, frame, settleWide, setRoom } = oneClockHarness();
  const settledAt = settleWide();
  // 收窄到 100px（下一条对账应进窄档）；RO 信号落在节流窗口内 → 本帧只记欠账，档位不变
  setRoom(100); now.v = settledAt + 50; h.fireResize(geo.ta); frame(false);
  assert.equal(bar.classes.has('zu-narrow'), false, '节流窗口内的信号帧不做溢出对账（欠账记账）');
  // 届满轻量补账帧：帧首恰为 trackOvAt+250。旧实现在这一帧销账，却因探针门按晚 1ms 的时钟判未到期而跳过档位状态机
  now.v = settledAt + 250; frame(false);
  assert.equal(bar.classes.has('zu-narrow'), false, 'v728：补账帧的 rAF 回调只排任务，对账在浏览器渲染之后');
  h.boot();   /* 渲染后的 0ms 任务 */
  assert.equal(bar.classes.has('zu-narrow'), true, '落在 250ms 边界上的补账帧必须真正跑到档位状态机（对账门放行即探针门到期）');
  assert.equal(bar.classes.has('zu-tight'), true, '紧凑档同拍写入');
  // 落定后静止帧零几何读取（补账没有因重试而空转）
  const after = { rects: geo.reads, hits: h.counts.hits };
  for (let i = 0; i < 20; i++) { now.v += 16; frame(false); }
  assert.equal(geo.reads, after.rects, '对账落定后的 20 个静止帧零 composer 读取');
  assert.equal(h.counts.hits, after.hits, '对账落定后的静止帧零命中测试');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('rule 19 overflow reconciliation: a resize signal frame landing exactly on the 250ms boundary still runs the tier probe (one clock for both gates)', () => {
  const { h, geo, now, bar, frame, settleWide, setRoom } = oneClockHarness();
  const settledAt = settleWide();
  // 第二次尺寸信号直接落在边界帧：脏标帧走全量几何段、不经欠账分支，对账门同样恰好在这一帧放行
  setRoom(100); now.v = settledAt + 250; h.fireResize(geo.ta); frame(false);
  assert.equal(bar.classes.has('zu-narrow'), true, '落在 250ms 边界上的信号帧必须真正跑到档位状态机（对账门放行即探针门到期）');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- 验收 f：dispose 后无残留 observer / rAF ---------- */
test('rule 19 lifecycle: dispose tears down the resize observer and leaves no rAF chain', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  fakeClock(h, Date.now());
  h.runFrame();
  /* 整源夹具里宠物舞台、额度 chip 也各建自己的 ResizeObserver（进程级 / 各自归属）：track 的那一个按
   * 「同时观察输入卡与其宿主」认领，不按创建顺序取最后一个 */
  const host = geo.ta.parentElement;
  const ro = h.ros.slice().reverse().find(r => r && r.targets.has(geo.ta) && r.targets.has(host));
  assert.ok(ro, 'harness sanity: composer 与卡片宿主已被 track 的 ResizeObserver 观察');
  assert.equal(ro.disconnected, false);
  h.window.lifecycleTest.instances()[0].dispose();
  assert.equal(ro.disconnected, true, 'dispose 断开 track 的 ResizeObserver');
  const framesLeft = h.frames.size;   // 余帧只可能是模块级观测链，不含本实例的 track 帧（已被 cancelAnimationFrame 摘除）
  h.fireResize(geo.ta);
  h.runFrame();
  assert.equal(h.frames.size, framesLeft, 'dispose 后尺寸信号不再驱动任何 track 帧（无新帧武装）');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0, 'disposeOverlay 清空全部帧');
});


/* ---------- v728：条面纯内容变化走渲染后的轻量对账；窄宽探针按需重测 ---------- */
/* 渲染后任务：轻量帧的对账经 setTimeout(0) 排在浏览器渲染之后（rAF 回调排在样式重算/布局之前） */
function frameAndPost(h) { h.runFrame(); h.boot(); }
const FRAME_A = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 111111, requests: 3 }, context_window: 111111 };
const FRAME_B = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 };
/* 可用量宽的夹具：room / scrollWidth 可拨；cwReads 计 .zu-main 的 clientWidth 读取次数（rAF 帧内读宽 = 把布局强制进回调）；
 * recon 计溢出对账次数（每趟对账恰 toggle 一次 zu-clip-left）。创建即完成首次测量（信号帧），t0 = 首次测量时刻。 */
function probeHarness() {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  const bar = findBarInCard(card), main = findMain(bar);
  const st = { room: 480, sw: 480, cwReads: 0, recon: 0 };
  Object.defineProperty(main, 'clientWidth', { get: () => { st.cwReads++; return st.room; }, configurable: true });
  Object.defineProperty(main, 'scrollWidth', { get: () => st.sw, configurable: true });
  const realToggle = main.classList.toggle.bind(main.classList);
  main.classList.toggle = (k, on) => { if (k === 'zu-clip-left') st.recon++; return realToggle(k, on); };
  now.v += 300; h.fireResize(geo.ta); h.runFrame();   /* 信号帧：全量段同步对账 → 首次测量（三克隆） */
  const inst = h.window.lifecycleTest.instances()[0];
  return { h, geo, now, bar, main, inst, st, t0: now.v };
}

test('v728 in-card content-only rebuild: the next rAF frame does no visibility read and reads no width; the overflow reconciliation runs once in a post-render task', () => {
  const { h, geo, now, inst, st } = probeHarness();
  assert.equal(h.counts.clones, 3, 'harness sanity: first measurement done on the signal frame');
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const base = { rects: geo.reads, hits: h.counts.hits, cw: st.cwReads, recon: st.recon, timers: new Set(h.timers.keys()) };
  assert.equal(base.recon, 1, 'harness sanity: exactly one reconciliation so far');
  now.v += 16; inst.render(FRAME_A); h.runFrame();
  assert.equal(geo.reads, base.rects, 'content-only rebuild: the next rAF frame runs no full geometry pass (zero composer-rect read)');
  assert.equal(h.counts.hits, base.hits, 'no hit test on a content-only rebuild');
  assert.equal(st.cwReads, base.cw, 'the rAF frame reads no width: the reconciliation is deferred past the browser rendering of this frame');
  const posted = [...h.timers.keys()].filter((id) => !base.timers.has(id));
  assert.equal(posted.length, 1, 'exactly one post-render task is queued by the rAF frame');
  h.boot();
  assert.equal(st.recon, base.recon + 1, 'the post-render task reconciles overflow exactly once');
  assert.ok(st.cwReads > base.cw, 'the reconciliation reads width (after rendering)');
  const after = { rects: geo.reads, cw: st.cwReads, recon: st.recon };
  for (let i = 0; i < 10; i++) frameAndPost(h);
  assert.equal(geo.reads, after.rects, 'one content change never triggers a visibility read');
  assert.equal(st.recon, after.recon, 'one content change = one reconciliation when the probe is not due to re-measure');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 tier probe is need-based: unchanged content never re-measures; a content change within 1s of the last measure is re-measured once when 1s elapses (debt carried on the 250ms grid)', () => {
  const { h, geo, now, inst, st, t0 } = probeHarness();
  const c0 = h.counts.clones;
  assert.equal(c0, 3, 'harness sanity: the first reconciliation measured the three tiers');
  /* 内容未变：时钟推进 + 静止帧 → 零对账零重测 */
  now.v += 300; frameAndPost(h);
  now.v += 260; frameAndPost(h);
  assert.equal(st.recon, 1, 'unchanged content: no reconciliation while time passes');
  assert.equal(h.counts.clones, c0, 'unchanged content: no re-measure');
  /* t0+560+16：条面内容变化（距上次测量 <1s）→ 渲染后对账一次，但不重测 */
  now.v += 16; inst.render(FRAME_A); frameAndPost(h);
  assert.equal(st.recon, 2, 'the content change is reconciled once');
  assert.equal(h.counts.clones, c0, 'no re-measure within 1s of the last one');
  /* 欠账保留：250ms 网格复核（不重测），满 1s 那一拍重测一次后欠账销清 */
  now.v += 260; frameAndPost(h);   /* t0+836：仍不足 1s */
  assert.equal(st.recon, 3, 'debt carried: re-checked on the 250ms grid');
  assert.equal(h.counts.clones, c0, 'still within 1s: no re-measure');
  now.v += 260; frameAndPost(h);   /* t0+1096：满 1s */
  assert.ok(now.v - t0 >= 1000, 'harness sanity: this check lands past 1s');
  assert.equal(st.recon, 4, 'the re-measure happens on a reconciliation');
  assert.equal(h.counts.clones, c0 + 3, 'once 1s has elapsed the content change is re-measured exactly once (three clones)');
  const settled = st.recon;
  for (let i = 0; i < 8; i++) { now.v += 260; frameAndPost(h); }
  assert.equal(st.recon, settled, 'after the re-measure the debt is settled: no further reconciliation without a new signal');
  assert.equal(h.counts.clones, c0 + 3, 'no further re-measure');
  /* 距上次测量已超过 1s 后的内容变化：当拍即重测，不留欠账 */
  now.v += 2000; frameAndPost(h);
  assert.equal(st.recon, settled, 'sanity: time alone reconciles nothing');
  now.v += 16; inst.render(FRAME_B); frameAndPost(h);
  assert.equal(h.counts.clones, c0 + 6, 'a content change more than 1s after the last measure re-measures right away');
  const settled2 = st.recon;
  /* 紧接着的 RO 尺寸信号（内容未变、距上次测量不足 1s）：对账节流窗内先记欠账，届满对账一次但不重测、不留欠账 */
  h.fireResize(geo.ta); frameAndPost(h);
  assert.equal(h.counts.clones, c0 + 6, 'a resize signal right after a measurement does not re-measure');
  now.v += 260; frameAndPost(h);
  assert.equal(st.recon, settled2 + 1, 'the resize debt is reconciled once');
  assert.equal(h.counts.clones, c0 + 6, 'still within 1s: no re-measure for an unchanged bar');
  for (let i = 0; i < 3; i++) { now.v += 260; frameAndPost(h); }
  assert.equal(st.recon, settled2 + 1, 'no debt left behind when the bar content did not change');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 tier probe: an overflow appearing in the wide tier re-measures immediately (does not wait for the 1s floor)', () => {
  const { h, geo, now, bar, st } = probeHarness();
  /* 放宽到 900 且不溢出：下一拍信号对账用缓存宽度回到宽档（不需要重测） */
  st.room = 900; st.sw = 900;
  now.v += 300; h.fireResize(geo.ta); h.runFrame();
  assert.equal(bar.classes.has('zu-narrow'), false, 'harness sanity: 900px of room goes back to the wide tier');
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const c0 = h.counts.clones;
  /* 窗格收窄到 450：条面溢出 → 信号帧的对账立即重测并降档，即使距上次测量不足 1s */
  st.room = 450; st.sw = 500;
  now.v += 300; h.fireResize(geo.ta); h.runFrame();
  assert.equal(h.counts.clones, c0 + 3, 'overflow in the wide tier re-measures immediately');
  assert.equal(bar.classes.has('zu-narrow'), true, 'tier drops to narrow');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 lifecycle: dispose cancels a queued post-render reconciliation; a hidden bar drops the debt without reconciling', () => {
  const { h, now, inst, st } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const recon0 = st.recon, ids = new Set(h.timers.keys());
  now.v += 16; inst.render(FRAME_A); h.runFrame();
  const posted = [...h.timers.keys()].filter((id) => !ids.has(id));
  assert.equal(posted.length, 1, 'harness sanity: one post-render task is queued');
  inst.dispose();
  assert.equal(h.timers.has(posted[0]), false, 'dispose cancels the queued post-render task');
  h.boot();
  assert.equal(st.recon, recon0, 'a disposed instance never runs the queued reconciliation');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0, 'disposeOverlay 清空全部帧');
});

test('v728 lifecycle: a debt that comes due while the bar is hidden schedules no task; a queued task that fires after the document or the bar became hidden reconciles nothing', () => {
  const { h, geo, now, inst, st, bar } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  /* 文档在任务到点前转为隐藏：任务到点不补账 */
  let recon0 = st.recon;
  now.v += 16; inst.render(FRAME_A); h.runFrame();
  h.document.hidden = true;
  h.boot();
  assert.equal(st.recon, recon0, 'the deferred task reconciles nothing while the document is hidden');
  h.document.hidden = false;
  now.v += 300; frameAndPost(h);
  assert.equal(st.recon, recon0 + 1, '文档隐藏时到点的任务把欠账重记：切回可见后补上这次对账（内容变化不漏）');
  for (let i = 0; i < 3; i++) frameAndPost(h);
  assert.equal(st.recon, recon0 + 1, '补上一次后不再重复');
  /* 宿主模态迟滞收条（与崩塌守卫用例同款）：条隐藏期间到期的欠账直接销掉，不排任务 */
  now.v += 300;
  const dialog = h.document.body.appendChild(new Element('div'));
  dialog.setAttribute('role', 'dialog');
  h.dialogs.push(dialog);
  const mask = h.document.body.appendChild(new Element('div'));
  mask.style.position = 'fixed'; mask.style.zIndex = '50';
  mask.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
  h.fireBodyMutations();
  h.runFrame(); now.v += 100; h.runFrame(); now.v += 300; h.runFrame(); now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'none', 'harness sanity: 迟滞期满收条');
  for (let i = 0; i < 5; i++) frameAndPost(h);
  recon0 = st.recon;
  const ids = new Set(h.timers.keys());
  now.v += 16; inst.render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  /* 隐藏态的重建走全量段（显隐重判）：仍被盖 → 迟滞重走一遍（hideSince 重新起算，这期间每帧都是全量段）；
   * 迟滞期满再次收条后 hideSince 回零，其后的无信号帧才把欠账销掉 */
  now.v += 300; h.runFrame();
  now.v += 500; h.runFrame();
  h.runFrame(); h.runFrame();
  assert.equal([...h.timers.keys()].some((id) => !ids.has(id) && h.timers.get(id).ms === 0 && !h.timers.get(id).interval), false,
    '条隐藏期间到期的欠账不排渲染后任务');
  assert.equal(st.recon, recon0, '条隐藏期间不对账');
  /* 模态关闭复显 → 再排一次任务，任务到点前条又被收起：任务到点什么都不做 */
  h.dialogs.pop();
  mask.remove(); dialog.remove();
  h.fireBodyMutations();
  now.v += 300; h.runFrame();
  assert.equal(bar.style.display, 'flex', '模态关闭后复显');
  for (let i = 0; i < 5; i++) frameAndPost(h);
  now.v += 300;                                                /* 让对账门到期 */
  const ids2 = new Set(h.timers.keys());
  now.v += 16; inst.render(FRAME_A); h.runFrame();             /* 无信号帧：对账门到期 → 排渲染后任务（未执行） */
  assert.equal([...h.timers.keys()].filter((id) => !ids2.has(id)).length, 1, 'harness sanity: 渲染后任务已排队');
  const dialog2 = h.document.body.appendChild(new Element('div'));
  dialog2.setAttribute('role', 'dialog');
  h.dialogs.push(dialog2);
  const mask2 = h.document.body.appendChild(new Element('div'));
  mask2.style.position = 'fixed'; mask2.style.zIndex = '50';
  mask2.rect = { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 };
  h.fireBodyMutations();
  /* modalOpenCached 的 150ms TTL 先过期、迟滞 400ms 后收条：推进 100 + 300 + 450（只跑 rAF 帧，不跑定时器） */
  h.runFrame(); now.v += 100; h.runFrame(); now.v += 300; h.runFrame(); now.v += 450; h.runFrame();
  assert.equal(bar.style.display, 'none', 'harness sanity: 任务到点前条已收起');
  const reconHidden = st.recon;
  h.boot();
  assert.equal(st.recon, reconHidden, '条已隐藏：排队的渲染后任务到点不补账');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 tier probe: a font/justify change or a theme round-trip invalidates the cached widths and re-measures on the next reconciliation, even within 1s', () => {
  const { h, geo, now, main, st, inst } = probeHarness();
  now.v += 300; h.fireResize(geo.ta); h.runFrame();      /* 距首次测量 300ms：条面没变 → 不重测 */
  const c1 = h.counts.clones;
  assert.equal(c1, 3, 'harness sanity: an unchanged bar is not re-measured within 1s');
  /* 字体变化：整体宽度漂移，立即重测 */
  const realGCS = h.sandbox.getComputedStyle;
  h.sandbox.getComputedStyle = function (el) {
    var cs = realGCS(el);
    if (el === main) { cs.font = '15px OtherFont'; cs.fontSize = '15px'; cs.fontFamily = 'OtherFont'; }
    return cs;
  };
  now.v += 300; h.fireResize(geo.ta); h.runFrame();
  assert.equal(h.counts.clones, c1 + 3, 'a font change re-measures immediately');
  const c2 = h.counts.clones;
  /* 主题往返（default → pill → default）：测量值作废，回到默认样式后的首次对账必重测 */
  h.window.lifecycleTest.setBarTheme('pill'); h.runFrame();
  h.window.lifecycleTest.setBarTheme('default');
  now.v += 300; h.fireResize(geo.ta); h.runFrame(); h.boot();
  assert.ok(h.counts.clones >= c2 + 3, 'a theme round-trip invalidates the cached widths and re-measures');
  /* 时钟回拨：距上次测量的差为负 → 视为到期，条面重建后当拍即重测、不留欠账 */
  for (let i = 0; i < 5; i++) frameAndPost(h);
  now.v -= 5000; h.fireResize(geo.ta); h.runFrame();          /* 回拨后的首次对账：负差按到期处理，重测一次 */
  const c3 = h.counts.clones;
  assert.ok(c3 >= c2 + 6, 'harness sanity: 回拨后的首次对账已重测');
  for (let i = 0; i < 3; i++) frameAndPost(h);
  const c4 = h.counts.clones, recon4 = st.recon;
  now.v += 16; inst.render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 333333, requests: 5 }, context_window: 333333 });
  now.v += 300; frameAndPost(h);
  assert.equal(h.counts.clones, c4, '回拨后不足 1s（差为正）的内容变化照常不立即重测');
  for (let i = 0; i < 3; i++) { now.v += 260; frameAndPost(h); }
  assert.equal(st.recon > recon4, true, 'harness sanity: 欠账在网格上复核');
  /* 无信号帧的对账门同样认回拨：欠账到期判定不等到时钟追上 trackOvAt */
  for (let i = 0; i < 4; i++) { now.v += 260; frameAndPost(h); }   /* 先让上一段欠账销清（满 1s 重测过） */
  const reconR = st.recon;
  for (let i = 0; i < 3; i++) frameAndPost(h);
  assert.equal(st.recon, reconR, 'harness sanity: 上一段欠账已销清');
  now.v -= 5000;                                                /* 时钟回拨 5 秒：对账门记的时刻落在「未来」 */
  now.v += 16; inst.render(FRAME_B);
  h.runFrame(); h.boot();
  assert.equal(st.recon, reconR + 1, '回拨后的欠账当拍对账（负差一律视为到期），不等时钟追上');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 审查回归：条被盖收起后，条面重建仍驱动显隐重判——盖层撤走（没有结构 / 尺寸信号）后的下一次重建即复显', () => {
  const { h, geo, now, inst, st, bar } = probeHarness();
  now.v += 300;
  /* 深层非 Portal 盖层整体罩住输入框：不改输入框尺寸、不动 body 直属子层、不改对话框计数——崩塌守卫与 RO 都没有信号 */
  const cover = new Element('div');
  cover.rect = { top: 0, bottom: 800, left: 0, right: 1000, width: 1000, height: 800 };
  const realHit = h.document.elementFromPoint;
  h.document.elementFromPoint = () => cover;
  h.fireResize(geo.ta); h.runFrame();             /* 信号帧：判被盖，起 400ms 迟滞 */
  now.v += 100; h.runFrame(); now.v += 300; h.runFrame(); now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'none', 'harness sanity: 迟滞期满收条');
  h.document.elementFromPoint = realHit;          /* 盖层撤走 */
  for (let i = 0; i < 10; i++) frameAndPost(h);
  assert.equal(bar.style.display, 'none', 'sanity: 没有任何信号时不复显（改动前也如此）');
  const reads0 = geo.reads;
  now.v += 300;
  inst.render(FRAME_B);                          /* 泵推送重建条面：改动前每次重建都走全量几何段，这是事实上的复显心跳 */
  h.runFrame();
  assert.ok(geo.reads > reads0, '隐藏态的条面重建走全量几何段（显隐重判）');
  assert.equal(bar.style.display, 'flex', '盖层已撤 → 复显');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 档位探针：紧凑档下条面真实溢出时立即重测并降档（缓存宽度已偏小，不等 1s 复核）；1px 溢出与窄档持续溢出不触发重测', () => {
  const { h, geo, now, inst, st, bar, main } = probeHarness();
  const realAppend = h.sandbox.Element.prototype.appendChild;
  try {
  /* 克隆宽度随条面内容宽变化：完整 = w、紧凑 = w−40、窄 = w−60（w 取 main.dataset.w）。探针把条面克隆插进带档位类的外壳，
   * 外壳 appendChild 时按外壳的档位类给克隆定宽 */
  h.sandbox.Element.prototype.appendChild = function (el) {
    if (this !== main && this !== bar && String(this.className).indexOf("zusage-root") >= 0) {   /* 夹具里外壳的档位类在 classList（Set）上，根类名在 className 串里 */
      const w = Number(main.dataset.w) || 500;
      const width = this.classList.contains("zu-narrow") ? w - 60 : this.classList.contains("zu-tight") ? w - 40 : w;
      el.rect = { top: 0, bottom: 30, left: 0, right: width, width: width, height: 30 };
    }
    return realAppend.call(this, el);
  };
  /* 落到紧凑档：完整 500 放不下（可用 480）、紧凑 460 放得下 */
  main.dataset.w = "500";
  h.window.lifecycleTest.setBarTheme('pill'); h.runFrame();
  h.window.lifecycleTest.setBarTheme('default');
  now.v += 300; h.fireResize(geo.ta); h.runFrame(); h.boot();
  assert.equal(bar.classes.has('zu-tight'), true, 'harness sanity: 进入紧凑档');
  assert.equal(bar.classes.has('zu-narrow'), false, 'harness sanity: 未到窄档');
  /* 1px 溢出（亚像素舍入量级）不算放不下：条面重建后的这次对账不重测 */
  st.sw = 481;
  const recon0 = st.recon, c0 = h.counts.clones;
  now.v += 300; inst.render(FRAME_A); h.runFrame(); h.boot();
  assert.equal(st.recon, recon0 + 1, 'harness sanity: 条面重建后的对账发生了');
  assert.equal(h.counts.clones, c0, '1px 溢出不触发重测（否则每 250ms 插一次克隆）');
  /* 距上次测量 600ms：条面内容变宽（完整 560 / 紧凑 520 / 窄 500），紧凑档真实溢出 */
  main.dataset.w = "560"; st.sw = 520;
  const c1 = h.counts.clones;
  now.v += 300; inst.render(FRAME_B); h.runFrame(); h.boot();
  assert.equal(h.counts.clones, c1 + 3, '紧凑档下的真实溢出立即触发重测（不等 1s 复核）');
  assert.equal(bar.classes.has('zu-narrow'), true, '重测后当拍降到窄档');
  /* 窄档下的持续溢出是常态（由折叠段接管）：其后的条面重建只对账、不重测 */
  const c2 = h.counts.clones, recon1 = st.recon;
  now.v += 300; inst.render(FRAME_A); h.runFrame(); h.boot();
  assert.equal(st.recon, recon1 + 1, 'harness sanity: 对账发生了');
  assert.equal(h.counts.clones, c2, '窄档下的持续溢出不触发重测');
  assertTrackClean(h);
  } finally {
    h.sandbox.Element.prototype.appendChild = realAppend;   /* 原型补丁随用例还原，不漏给后面的用例 */
    h.window.__zusageDispose();
  }
});

test('v728 审查回归：渲染后任务到点前已有信号帧做过全量对账——到点任务作废，不重复读几何', () => {
  const { h, geo, now, inst, st } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const base = { rects: geo.reads, cw: st.cwReads, recon: st.recon, timers: new Set(h.timers.keys()) };
  assert.equal(base.recon, 1, 'harness sanity: exactly one reconciliation so far');
  now.v += 16; inst.render(FRAME_A); h.runFrame();       /* 条面内容重建 → 轻量帧把对账排到渲染之后 */
  const posted = [...h.timers.keys()].filter((id) => !base.timers.has(id));
  assert.equal(posted.length, 1, 'harness sanity: 排了一个渲染后任务');
  now.v += 16; h.fireResize(geo.ta); h.runFrame();        /* 任务到点前来了信号帧：全量段顺带把溢出对过账 */
  assert.equal(st.recon, base.recon + 1, '信号帧的全量段对账一次');
  const mid = { rects: geo.reads, cw: st.cwReads, recon: st.recon };
  h.boot();                                                /* 渲染后任务到点 */
  assert.equal(st.recon, mid.recon, '到点任务发现已被对过账：作废（不重复对账）');
  assert.equal(st.cwReads, mid.cw, '不重复读宽');
  assert.equal(geo.reads, mid.rects, '不重复读几何');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 审查回归：没有信号帧插队时渲染后任务照常对账（作废判定只认「排程后对账时刻变了」）', () => {
  const { h, geo, now, inst, st } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const base = { cw: st.cwReads, recon: st.recon };
  assert.equal(base.recon, 1, 'harness sanity');
  now.v += 16; inst.render(FRAME_A); h.runFrame();
  h.boot();
  assert.equal(st.recon, base.recon + 1, '渲染后任务对账一次');
  assert.ok(st.cwReads > base.cw, '读了宽');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 审查回归：在途的渲染后任务作废后，其后新记的欠账不丢——下一帧重新排任务补上（恰一次）', () => {
  const { h, geo, now, inst, st } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const base = { recon: st.recon, timers: new Set(h.timers.keys()) };
  assert.equal(base.recon, 1, 'harness sanity: exactly one reconciliation so far');
  now.v += 16; inst.render(FRAME_A); h.runFrame();       /* 条面重建 → 排渲染后任务（任务未到点） */
  assert.equal([...h.timers.keys()].filter((id) => !base.timers.has(id)).length, 1, 'harness sanity: 排了一个任务');
  now.v += 300; h.fireResize(geo.ta); h.runFrame();       /* 任务到点前来了信号帧：全量段对账一次（任务到点后将作废） */
  assert.equal(st.recon, base.recon + 1, '信号帧的全量段对账一次');
  const p1 = { cw: st.cwReads };
  now.v += 16; inst.render(FRAME_B); h.runFrame();        /* 新欠账：距上次对账仅 16ms，不到期 */
  now.v += 1000; h.runFrame();                            /* 时钟推进 1000ms（任务仍未到点）：欠账到期；距上次测量满 1s，补账那一趟会重测探针、不再留低频复核欠账 */
  assert.equal(st.cwReads, p1.cw, 'rAF 帧内不读宽');
  h.boot();                                               /* 在途任务到点：发现已被对过账 → 作废 */
  assert.equal(st.recon, base.recon + 1, '在途任务作废（不重复对账）');
  const p2 = { cw: st.cwReads };
  now.v += 16; h.runFrame();                              /* 欠账还在：下一帧重新排任务 */
  assert.equal(st.cwReads, p2.cw, 'rAF 帧内仍不读宽');
  h.boot();
  assert.equal(st.recon, base.recon + 2, '新欠账由重新排的任务补上（恰一次）');
  for (let i = 0; i < 6; i++) frameAndPost(h);
  assert.equal(st.recon, base.recon + 2, '补上之后不再重复');
  now.v += 300; frameAndPost(h);                            /* 再过 300ms：欠账已随对账销掉，无信号帧不再对账 */
  assert.equal(st.recon, base.recon + 2, '补账后 300ms 的无信号帧不再对账（在途期间的那笔欠账已随补账销掉，探针也在那一趟重测过）');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v728 审查回归：任务排程后、到点前新记的欠账由这一趟对账一并覆盖——对账后不再因它多跑一趟', () => {
  const { h, geo, now, inst, st } = probeHarness();
  now.v += 300; frameAndPost(h);
  for (let i = 0; i < 10; i++) frameAndPost(h);
  const base = { recon: st.recon };
  assert.equal(base.recon, 1, 'harness sanity: exactly one reconciliation so far');
  now.v += 1100;                                              /* 距上次测量满 1s：这一趟对账会重测探针，不留低频复核欠账 */
  now.v += 16; inst.render(FRAME_A); h.runFrame();            /* 条面重建 → 排渲染后任务（任务未到点） */
  inst.render(FRAME_B);                                       /* 到点前又一次重建：再记一笔欠账（没有 rAF 帧插在中间） */
  h.boot();                                                   /* 任务到点：这一趟对账把两笔欠账一并覆盖 */
  assert.equal(st.recon, base.recon + 1, '对账恰一次');
  now.v += 300; frameAndPost(h);                              /* 再过 300ms：欠账已随对账销掉，无信号帧不再对账 */
  assert.equal(st.recon, base.recon + 1, '被覆盖的欠账不再触发多跑一趟');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* ---------- v755：悬浮形态（below-card，cardMode 为假 → 对账段逐帧跑）的窄宽探针按内容签名到期 ---------- */
/* 悬浮条挂在 body 下（mountBelowCard），对账段每帧都跑、探针门 250ms 一开。v728 的「满 1s 无条件复核」在这里等于
 * 静止的条每秒插三个克隆并强制布局一次、永不收敛（内嵌形态对账段按信号才跑，看不到这个面）。
 * 夹具：main 下挂一枚普通格与一枚速度格（真实条面各格都是 main 的直接子项），text 可拨模拟原地改字。 */
function floatingProbeHarness() {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), [card] = h.setPanes(['a']);   /* 无工具行 → below-card 悬浮 */
  const now = fakeClock(h, Date.now());
  h.inject(); h.boot(); h.runFrame();
  const bar = h.body.children.find(e => /zusage-root/.test(e.className || '')), main = findMain(bar);
  const st = { room: 480, sw: 480 };
  Object.defineProperty(main, 'clientWidth', { get: () => st.room, configurable: true });
  Object.defineProperty(main, 'scrollWidth', { get: () => st.sw, configurable: true });
  const chip = main.appendChild(new Element('span')); chip.className = 'it'; chip.classes.add('it'); chip.textContent = '1.2万';
  const speed = main.appendChild(new Element('span')); speed.className = 'it zu-speed'; speed.classes.add('it'); speed.classes.add('zu-speed');   // 夹具的 classList 与 className 解耦：两处都写
  speed.textContent = '生成 12.3 t/s';
  now.v += 300; h.runFrame();                                       /* 首次测量（三克隆） */
  return { h, now, bar, main, st, chip, speed, c0: h.counts.clones };
}
/* 每帧推进 16ms。探针门 250ms 一开（首次测量后落在 256 / 512 / 768 / 1024ms），「满 1s」后的第一个门是 1024ms 那一拍，
 * 所以「一秒」取 66 帧（1056ms）保证跨过它 */
const SECOND = 66;
const runSeconds = (h, now, n) => { for (let i = 0; i < n * SECOND; i++) { now.v += 16; h.runFrame(); } };

test('v755 悬浮形态静止不再重测：内容没变，探针不因「满 1s」插克隆（v728 回归：每秒一次三克隆）', () => {
  const { h, now, c0 } = floatingProbeHarness();
  assert.equal(c0, 3, 'harness sanity: 悬浮条在首个探针门完成三档测量');
  const perSecond = [];
  let prev = h.counts.clones;
  for (let s = 0; s < 5; s++) { runSeconds(h, now, 1); perSecond.push(h.counts.clones - prev); prev = h.counts.clones; }
  assert.deepEqual(perSecond, [0, 0, 0, 0, 0], '静止 5 秒：探针克隆数不再增长');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v755 悬浮形态原地改字：非速度格文字变了 → 满 1s 复核一次后归于安静；速度格走字不构成重测理由；只换类名同样复核', () => {
  const { h, now, chip, speed, c0 } = floatingProbeHarness();
  runSeconds(h, now, 1);
  chip.textContent = '128.9万';                                     /* 原地改字：不经条面重建，barRebuildSeq 不动 */
  runSeconds(h, now, 1);                                            /* 距上次测量已满 1s：内容签名变了 → 复核一次 */
  assert.equal(h.counts.clones, c0 + 3, '内容签名变了：满 1s 后重测恰一次');
  runSeconds(h, now, 3);
  assert.equal(h.counts.clones, c0 + 3, '签名稳定后不再重测');
  speed.textContent = '生成 987.6 t/s';                             /* 速度格面走字：v728 契约——与测量触发解耦 */
  runSeconds(h, now, 3);
  assert.equal(h.counts.clones, c0 + 3, '速度格文字变化不重测');
  chip.className = 'it zu-on';                                      /* 不改字只换类（格面换类、分隔符显隐同理）：签名也变 */
  runSeconds(h, now, 1);
  assert.equal(h.counts.clones, c0 + 6, '只换类名不改字：同样复核一次');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v755 悬浮形态原地改字且距上次测量不足 1s：先记欠账，到满 1s 才测一次', () => {
  const { h, now, chip, c0 } = floatingProbeHarness();
  chip.textContent = '2.4万';                                       /* 首次测量后不足 1s 就变了 */
  runSeconds(h, now, 1);
  assert.equal(h.counts.clones, c0 + 3, '到满 1s 重测恰一次（不是每 250ms 一次）');
  runSeconds(h, now, 2);
  assert.equal(h.counts.clones, c0 + 3, '之后归于安静');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('v755 字体仍在加载时保留低频复核：document.fonts 未就绪期间静止的悬浮条照旧每秒量一次，就绪后停', () => {
  const { h, now, c0 } = floatingProbeHarness();
  h.document.fonts = { status: 'loading' };                         /* 字宽随字体就绪整体漂移：签名与 fontKey 都看不到 */
  runSeconds(h, now, 3);
  assert.equal(h.counts.clones, c0 + 9, '字体加载期间：每秒复核一次（1024 / 2048 / 3072ms 各一次）');
  h.document.fonts.status = 'loaded';
  const settled = h.counts.clones;
  runSeconds(h, now, 3);
  assert.equal(h.counts.clones, settled, '字体就绪后：内容没变就不再重测');
  assertTrackClean(h);
  h.window.__zusageDispose();
});
