const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

/* perf-lag-reduction.md（git 历史） 规则 19（信号驱动批）验收夹具：与 overlay-lifecycle 同源的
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
  // 欠账由届满轻量帧补齐：越过保持期（400ms）+ 节流（250ms）后的下一帧只跑溢出段，零显隐读取
  const beforeLight = { rects: geo.reads, hits: h.counts.hits };
  now.v += 460;
  h.runFrame();
  assert.ok(cwReads > beforeVp.cw, '欠账由届满轻量帧补齐（一次性视口信号不因节流丢失）');
  assert.equal(geo.reads, beforeLight.rects, '轻量帧零显隐矩形读取');
  assert.equal(h.counts.hits, beforeLight.hits, '轻量帧零命中测试');

  // 条面内容签名变化（render 重建）：下一帧读取，探针恰重测一次（3 克隆）；签名不变则零读取零克隆
  now.v += 300;
  const beforeRender = { rects: geo.reads, clones: h.counts.clones };
  h.window.lifecycleTest.instances()[0].render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  h.runFrame();
  assert.ok(geo.reads > beforeRender.rects, '条面重建后的下一帧重判几何');
  assert.equal(h.counts.clones, beforeRender.clones + 3, '签名变化恰重测一次：三档各一个克隆');
  const afterResig = { rects: geo.reads, clones: h.counts.clones };
  h.window.lifecycleTest.instances()[0].render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  h.runFrame();
  assert.equal(geo.reads, afterResig.rects, '内容未变的泵帧不再触发几何段（置脏已条件化）');
  assert.equal(h.counts.clones, afterResig.clones, '签名不变不重测');
  now.v += 10500;   // 越过旧实现签名的 10s 强制过期项与守卫 1s 地板：仍零读取零克隆
  h.runFrame();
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
   * 展示值来自桥 live 数据，夹具里不进 innerHTML。三变体轮换：溢出对账的 250ms 网格落在 i=16/32/48
   * （i%3 = 1/2/0），每次对账看到互不相同的签名 → 恰各重测一次。 */
  const frameA = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 111111, requests: 3 }, context_window: 111111 };
  const frameB = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 };
  const frameC = { session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 333333, requests: 5 }, context_window: 333333 };
  // 连续重建条面 + 每帧 16ms：溢出对账段至多每 250ms 一次（960ms → ≤5 个对账段）
  for (let i = 0; i < 60; i++) { now.v += 16; inst.render([frameA, frameB, frameC][i % 3]); h.runFrame(); }
  assert.ok(clipToggles <= 15, `溢出对账至多每 250ms 一次（960ms 内 zu-clip 系 toggle ${clipToggles} 次 ≤15；旧实现逐帧对账约 180，先红）`);
  const clonesAfterStream = h.counts.clones;
  assert.ok(clonesAfterStream >= 9, 'harness sanity: 轮换签名在节流窗口内多次重测');
  // 错过节流的宽度类信号：RO 在节流窗口内到来 → 本帧欠账，届满轻量帧补账（零显隐读取）
  const cap = { toggles: clipToggles, rects: geo.reads, hits: h.counts.hits };
  h.fireResize(geo.ta);
  h.runFrame();
  assert.ok(geo.reads > cap.rects, '节流窗口内的 RO 信号仍执行显隐判定');
  assert.equal(clipToggles, cap.toggles, '溢出对账被节流（欠账记账）');
  const beforeLight = { rects: geo.reads, hits: h.counts.hits };
  now.v += 240; h.runFrame();   // 距上次对账 ≥250ms：轻量帧只跑溢出段
  assert.ok(clipToggles > cap.toggles, '欠账由届满轻量帧补齐（一次性尺寸信号不丢）');
  assert.equal(geo.reads, beforeLight.rects, '轻量帧零显隐矩形读取');
  assert.equal(h.counts.hits, beforeLight.hits, '轻量帧零命中测试');
  // 单一读阶段：一次重测内 3 个探针克隆全部 append 完成后才开始读取，读取之间无 append
  const clonesBeforeRemeasure = h.counts.clones;
  h.log.length = 0;
  now.v += 300; inst.render({ session: { sid: 'sid_a' }, last_turn: {}, today: { tokens: 444444, requests: 6 }, context_window: 444444 }); h.runFrame();   // 新签名 → 节流已过 → 重测
  assert.equal(h.counts.clones, clonesBeforeRemeasure + 3, 'harness sanity: 本次恰 3 个克隆');
  const lastAppend = h.log.lastIndexOf('append');
  assert.ok(lastAppend >= 2, 'harness sanity: 探针克隆已插入（render 侧的其它 append 在帧内更早处）');
  assert.ok(h.log.slice(lastAppend - 2, lastAppend + 1).every(x => x === 'append'), '三个克隆连续插入');
  const seq = h.log.slice(lastAppend - 2);
  assert.deepEqual(seq.slice(0, 7), ['append', 'append', 'append', 'rect', 'rect', 'rect', 'rect'],
    '三克隆全部插入后统一读取（每次重测至多一次强制布局，写读不交错）');
  assert.equal(seq.slice(7).includes('append'), false, '读取阶段不再有插入（先读完再写）');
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
