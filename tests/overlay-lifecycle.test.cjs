const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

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
  count() { return [...this.listeners.values()].reduce((a, b) => a + b.length, 0); }
  appendChild(el) { this.children.push(el); el.parentElement = this; el.isConnected = true; return el; }
  insertBefore(el, ref) {   // v80 in-card 挂载依赖；ref 不属于本节点时按真实 DOM 语义退化为 append
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.remove();
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    return el;
  }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this); this.parentElement = null; this.isConnected = false; }
  // v280：模块级 Portal（spdHoverPortal）创建路径用到 setAttribute / classList（补夹具纪律）
  setAttribute(k, v) { this.dataset[k] = v; }
  classList = { toggle() {}, add() {}, remove() {} };
  querySelector(k) { if (!this.queries.has(k)) this.queries.set(k, new Element()); return this.queries.get(k); }
  querySelectorAll() { return []; }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  // issue #452：窄宽探针克隆条面（仅 clientWidth > 0 的夹具会走到；其余夹具 clientWidth 为 undefined 恒跳过）
  cloneNode() { const c = new Element(this.tagName); c.className = this.className; return c; }
  hasAttribute(k) { return k === 'data-pane-id' ? !!this.pid : k === 'data-session-id' ? !!this.sid : Object.prototype.hasOwnProperty.call(this.dataset, k); }
  getAttribute(k) { return k === 'data-pane-id' ? this.pid : k === 'data-session-id' ? this.sid : this.dataset[k] ?? null; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}
function harness(ls = { getItem: () => null, setItem() {} }) {
  const window = new Element(), body = new Element('body'), root = new Element('html');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  let panes = [];
  const document = new Element();
  Object.assign(document, { body, documentElement: root, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(e => e.id === id),
    querySelectorAll: selector => selector.startsWith('textarea,') ? panes : [],
    elementFromPoint: () => panes[0] || body });
  const timers = new Map(), frames = new Map(), observers = []; let id = 0;
  // issue #452：elDesc 的 `el instanceof Element` 需要沙箱内有 Element——缺它时首个「被盖」帧在
  // diagHidden 里抛 ReferenceError 被 track 外层 catch 吞掉，迟滞计时根本没起（真实浏览器恒有该全局）
  const sandbox = vm.createContext({ window, document, console, Element, innerHeight: 800, innerWidth: 1000,
    location: { href: 'file:///fixture' }, localStorage: ls,
    // v349 规则 18：overlay 的 tick 降频门用 performance.now 计单拍成本——夹具冻结为 0，
    // 既有用例恒判廉价、门永不介入；需注入耗时的用例在 inject 后经 sandbox 重写
    // performance/Date.now（vm 上下文内全局赋值）。
    performance: { now: () => 0 },
    getComputedStyle: el => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: el.style.opacity ?? '1', display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class { constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); } observe() { this.connected = true; } disconnect() { this.connected = false; } },
  });
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.lifecycleTest = { mascot: function() { return state; }, instances: function() { return instances; }, setBarTheme: function(t) { setBarTheme(t); } };})();');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); }
  function tick() { for (const t of [...timers.values()]) if (t.interval && t.ms === 600) t.fn(); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function setPanes(keys, opts = {}) {
    panes = keys.map(k => { const card = body.appendChild(new Element()); card.style.marginBottom = k + 'px';
      const e = card.appendChild(new Element('textarea')); e.pid = k; e.sid = 'sid_' + k;
      if (opts.toolbar) {   // v80 in-card 夹具：宿主卡片最后一个子块是 group/toolbar 工具行
        const row = card.appendChild(new Element());
        row.className = 'group/toolbar flex items-end gap-3';
      }
      return e; });
    return panes.map(e => e.parentElement);
  }
  return { window, document, root, body, timers, frames, observers, sandbox, inject, tick, boot, setPanes,
    /* 取走当前排队的回调再执行（浏览器语义：已触发的 rAF 回调即出队）。issue #452 起同一用例连跑
     * 数十帧；旧实现每次重跑历史回调，track 自调度会按 2^帧数 复利增长直至 Map 溢出。 */
    runFrame() { const queued = [...frames]; frames.clear(); for (const [, fn] of queued) fn(); } };
}

test('coordinator quota counts only live panes and handles more than four sequential IDs', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)); h.setPanes(['a', 'b', 'c', 'd', 'overflow']); h.inject(); h.boot();
  assert.equal(h.window.lifecycleTest.instances().length, 4);
  assert.equal(h.frames.size, 4);
  const old = [...h.window.lifecycleTest.instances()];
  h.setPanes(['e', 'f', 'g', 'h']); h.tick();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), e => e.pid), ['e', 'f', 'g', 'h']);
  assert.equal(h.frames.size, 4);
  /* v105 起每实例两个常连观察器：theme + 弹层压缩按钮的 body 观察器（4 实例 × 2）；
   * v486 另有文档级「在 Finder 中打开」body 观察器，每代 1 个。 */
  assert.equal(h.observers.filter(e => e.connected).length, 12);   // v508：+项目图标 portal 发现 body 观察器；v563：+侧栏归档按钮的菜单 portal 发现 body 观察器（均文档级单例）；左栏「市场行情」入口：+body 直属子节点观察器（05-market-nav 分片，文档级单例）
  old.forEach(e => e.dispose());
  assert.equal(h.frames.size, 4);
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0); assert.equal(h.timers.size, 0);
  /* F-01（规则 21）：补拍登记表的模块级 visibilitychange 监听随 disposeOverlay → zuVisibilityCleanup 清理
   * （D1b 接线）；未接线时旧代在换代后的首个事件自摘。派一个事件后整代监听必须归零——接线合流后
   * 本段可收紧为「dispose 后同步归零」。 */
  for (const fn of [...(h.document.listeners.get('visibilitychange') || [])]) fn();
  assert.equal(h.document.count() + h.window.count() + h.root.count(), 0);
  assert.equal(h.observers.filter(e => e.connected).length, 0);
  assert.equal(h.body.children.filter(e => /zusage/.test(e.className || '')).length, 0);
});

test('padding release touches only the owning card and dispose restores original margins', () => {
  const h = harness(), cards = h.setPanes(['a', 'b']); h.inject(); h.boot();
  assert.equal(cards[0].style.marginBottom, '24px'); assert.equal(cards[1].style.marginBottom, '24px');
  h.window.lifecycleTest.instances()[0].dispose();
  assert.equal(cards[0].style.marginBottom, 'apx'); assert.equal(cards[1].style.marginBottom, '24px');
  h.window.__zusageDispose(); assert.equal(cards[1].style.marginBottom, 'bpx');
});

test('v443 rotator live speed: instance exposes subRateSlots() as a stable zero-copy slot reference', () => {
  const h = harness(); h.setPanes(['a']); h.inject(); h.boot();
  const api = h.window.lifecycleTest.instances()[0];
  assert.equal(typeof api.subRateSlots, 'function', 'subRateSlots accessor exported on the instance interface');
  const s1 = api.subRateSlots();
  assert.ok(s1 && typeof s1 === 'object', 'returns the slot table object while the instance is live');
  assert.strictEqual(api.subRateSlots(), s1, 'same reference across calls (read-through, not a per-call snapshot)');
});

test('v146 compact theme: bar hides on body, heavy keeps it alive, no pads; leaving remounts in-card', () => {
  const store = new Map([['zusage3.theme', 'compact']]);
  const h = harness({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  const cards = h.setPanes(['a', 'b'], { toolbar: true }); h.inject(); h.boot();
  const barA = h.document.body.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(barA, 'bar stays mounted');
  assert.ok(barA.classList.contains('zu-compact'), 'compact class marks the theme');
  assert.equal(barA.getAttribute('data-zusage-theme'), 'compact');
  assert.equal(barA.style.display, 'none', 'bar is permanently hidden in compact mode');
  assert.equal(barA.parentElement, h.document.body, 'bar lives on body, detached from the card');
  assert.equal(cards[0].style.marginBottom, 'apx', 'no card pad in compact mode');
  // React 清子树场景：条被移除后 heavy（600ms）必须补挂回 body（<style> 随条，丢了 chip 样式全灭）
  barA.remove();
  h.tick();
  assert.equal(barA.parentElement, h.document.body);
  assert.equal(barA.isConnected, true);
  assert.equal(barA.style.display, 'none');
  // 切回默认：立即重挂工具行之后（in-card），track 帧恢复 flex 显示
  h.window.lifecycleTest.setBarTheme('default');
  const [barInCard] = cards[0].children.filter(e => /zusage-root/.test(e.className || ''));
  assert.ok(barInCard, 'bar is back inside the card');
  assert.ok(barInCard.classList.contains('zu-in'));
  assert.equal(store.get('zusage3.theme'), 'default', 'theme choice persisted');
  h.runFrame();
  assert.equal(barInCard.style.display, 'flex', 'track frame restores visibility');
});

/* v177：v169 双条去重的抑制不被 track 每帧复显打穿——heavy（600ms）锁 dupSuppress 并隐藏，
 * 此前 track 帧无条件复显 flex，次帧起双条永久并存（Windows 最小化/还原场景失效）。 */
test('v177 dedup: track frames cannot re-show a bar suppressed by a smaller-slot rival', () => {
  const h = harness(), cards = h.setPanes(['a', 'b'], { toolbar: true });
  /* issue #452 起几何段受空闲门控：断言帧前手动推进满一个兜底节奏，保证几何段真的执行——
   * 否则这些帧被门控跳过，`!dupSuppress &&` 守卫改坏了也不会红（review 变异实证）。
   * 推进量与兜底节奏常量恰好相等、余量为 0：所以每一帧都断言该帧确实读了几何，常量一改就在这里
   * 大声变红，而不是悄悄回到假绿。计数按 composer 矩形的读取次数算——另一个实例的命中判定也会读
   * 同一个矩形，所以它只用来发现「帧被门控跳过」，不单独证明实例 b 自己的几何段执行了（那由末尾
   * 不推进时钟的复显断言兜住）。 */
  const geoB = countComposerRects(cards[1]);
  const frameB = () => { const before = geoB.reads; now.v += 100; h.runFrame(); assert.ok(geoB.reads > before, 'harness sanity: 该帧确实执行了几何段（被空闲门跳过=后面的断言是假绿）'); };
  const now = fakeClock(h, Date.now()); h.inject(); h.boot();
  const barB = cards[1].children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(barB, 'instance b bar mounted in card');
  assert.equal(barB.getAttribute('data-zusage-slot'), '1', 'harness sanity: bar b owns slot 1');
  // 桩 elementFromPoint 恒返 panes[0]（composer b 会被判"被盖"→ track 永远隐藏）：
  // 命中点指向 composer 本体，让可见性判定走通
  const paneB = cards[1].children.find(e => e.tagName === 'TEXTAREA');
  h.document.elementFromPoint = () => paneB;
  h.tick();
  frameB();
  assert.equal(barB.style.display, 'flex', 'track frame shows the bar before any rival');
  // 同卡对手（slot 更小、可见）：heavy 让位隐藏
  const rival = cards[1].appendChild(new Element('div'));
  rival.className = 'zusage-root';
  rival.setAttribute('data-zusage-slot', '0');
  cards[1].querySelectorAll = (sel) => sel === '.zusage-root' && rival.isConnected ? [rival] : [];
  h.tick();
  assert.equal(barB.style.display, 'none', 'heavy hides the higher-slot bar');
  frameB();
  assert.equal(barB.style.display, 'none', 'track frame must not re-show while suppressed');
  h.tick(); frameB();
  assert.equal(barB.style.display, 'none', 'suppression persists across heavy+track cycles');
  // 对手退场：heavy 解除抑制，下一帧复显（时钟不推进——靠解除抑制的脏标，不靠兜底节奏）
  rival.remove();
  h.tick(); h.runFrame();
  assert.equal(barB.style.display, 'flex', 'bar re-shows after the rival disappears');
});

/* v177：setComposer 落在宿主「composer 已挂、data-session-id 未写」窗口期时 detRootEl
 * 为 null 且元素引用不变不再重进 setComposer——heavy 按拍补算让 det 统计行归属链自愈。 */
test('v177: detRoot self-heals when the host writes data-session-id after composer mount', () => {
  const h = harness(), cards = h.setPanes(['workspace-main'], { toolbar: true });
  h.inject(); h.boot();
  const TAB = 'selection-side-chat:%2Fp:late:sid';
  const side = sidePaneFixture(h, TAB, null, {});   // 先无 sid：命中窗口期
  h.tick();
  const inst = h.window.lifecycleTest.instances().find(i => i.pid === TAB);
  assert.ok(inst, 'side chat instance spawned without a session root yet');
  assert.equal(inst.detRoot(), null, 'no session root inside the window');
  side.rootEl.sid = 'sess_late';   // 宿主补写 data-session-id
  h.tick();
  assert.equal(inst.detRoot(), side.rootEl, 'heavy recompute picks up the late session root');
  h.window.__zusageDispose();
});

test('v80 in-card mount: bar lands inside the card after the toolbar row, no pad, no fixed styles', () => {
  const h = harness(), cards = h.setPanes(['a', 'b'], { toolbar: true }); h.inject(); h.boot();
  const [barA] = cards[0].children.filter(e => /zusage-root/.test(e.className || ''));
  const [barB] = cards[1].children.filter(e => /zusage-root/.test(e.className || ''));
  assert.ok(barA && barB, '两条分别挂进各自卡片');
  assert.equal(barA.classList.contains('zu-in'), true, 'in-card 形态类已加');
  assert.notEqual(barA.style.position, 'fixed', '内联 fixed 已摘除');
  assert.equal(cards[0].style.marginBottom, 'apx', 'in-card 形态不加 24px 让位带');
  // 位置：工具行之后（末尾无后续节点时 append 同语义）
  assert.equal(cards[0].children.indexOf(barA) > cards[0].children.findIndex(e => /group\/toolbar/.test(e.className || '')), true);
  // React 整子树重挂兜底（两条路径）：帧级对账（track/rAF）与周期对账（heavy/600ms）
  barA.remove();
  h.runFrame();
  assert.equal(barA.parentElement, cards[0], 'track 帧对账重挂回卡片');
  assert.equal(barA.classList.contains('zu-in'), true);
  barA.remove();
  h.tick();
  assert.equal(barA.parentElement, cards[0], 'heavy 周期对账兜底同样重挂');
  h.window.lifecycleTest.instances()[0].dispose();
  assert.equal(cards[0].children.includes(barA), false, 'dispose 从卡片摘除');
  h.window.__zusageDispose();
  assert.equal(cards[1].children.includes(barB), false);
});

/* v408（issue #408）：默认主题下，宿主 elicitation（问询/权限确认）面板打开时
 * chat-composer-region display:none、面板内回答输入框成为 pane 候选；该面板卡没有
 * group/toolbar 工具行，旧 mountInCard 失败 → below-card 悬浮胶囊（用户实报的「默认
 * 样式底部药丸态」）。现在条应平铺进面板内容列（footer 之后），沿用 .zu-in，不上 body。 */
test('v408 elicitation panel: default theme mounts flat inside the panel card after the footer', () => {
  const h = harness(), [card] = h.setPanes(['a']);
  const ta = card.children[0];
  const wrapper = new Element();
  wrapper.className = 'flex min-h-0 flex-1 flex-col gap-3 p-3';
  card.children = [wrapper]; wrapper.parentElement = card; wrapper.isConnected = true;
  wrapper.appendChild(ta);
  const footer = wrapper.appendChild(new Element());
  footer.setAttribute('data-elicitation-dialog-footer', 'true');
  card.setAttribute('data-elicitation-dialog-card', 'true');
  // 宿主面板内的回答输入框：closest 命中面板卡（panelCardOf 的锚点改判）
  ta.closest = sel => sel === '[data-elicitation-dialog-card]' ? card : null;
  card.queries.set('[data-elicitation-dialog-footer]', footer);
  h.inject(); h.boot(); h.runFrame();
  const bar = wrapper.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(bar, '条已挂载');
  assert.equal(bar.parentElement, wrapper, '条平铺在面板内容列内，不再回落 body 悬浮胶囊');
  assert.equal(bar.classList.contains('zu-in'), true, '默认主题沿用 .zu-in 扁平外观');
  assert.notEqual(bar.style.position, 'fixed', '无兜底 fixed 定位');
  assert.ok(wrapper.children.indexOf(bar) > wrapper.children.indexOf(footer), '条位于 footer 之后');
  /* 夹具 appendChild 不像真实 DOM 那样从旧父节点摘除，按 parentElement 判归属 */
  const bodyBars = h.body.children.filter(e => /zusage-root/.test(e.className || '') && e.parentElement === h.body);
  assert.equal(bodyBars.length, 0, 'body 上不留悬浮条: ' + bodyBars.map(b => b.getAttribute('data-zusage-slot') + '/' + b.className).join(','));
  // React 重挂面板子树：帧级与 heavy 对账都按实际宿主 wrapper 补挂
  // （夹具 remove() 清 parentElement：mountInCard 的 parentElement 判定会真实重挂，
  //  isConnected/成员断言防止「parentElement 陈旧引用」让对账断言空洞）
  bar.remove();
  h.runFrame();
  assert.equal(bar.parentElement, wrapper, 'track 帧对账重挂回面板内容列');
  assert.equal(bar.isConnected, true, 'track 帧重挂后真实连通（非陈旧引用）');
  bar.remove();
  h.tick();
  assert.equal(bar.parentElement, wrapper, 'heavy 周期对账同样重挂');
  assert.equal(bar.isConnected, true, 'heavy 重挂后真实连通');
  h.window.__zusageDispose();
});

/* v408 去重平局语义（review 补）：同 slot 对手互不压制（barSlot 严格小于才让位）——
 * `<=` 回归会让两根同 slot 条互见双隐（比并存更糟）。 */
test('v408 dedup tie: same-slot rivals do not suppress each other', () => {
  const h = harness(), [card] = h.setPanes(['a']);
  const ta = card.children[0];
  const wrapper = new Element();
  wrapper.className = 'flex min-h-0 flex-1 flex-col gap-3 p-3';
  card.children = [wrapper]; wrapper.parentElement = card; wrapper.isConnected = true;
  wrapper.appendChild(ta);
  const footer = wrapper.appendChild(new Element());
  footer.setAttribute('data-elicitation-dialog-footer', 'true');
  card.setAttribute('data-elicitation-dialog-card', 'true');
  ta.closest = sel => sel === '[data-elicitation-dialog-card]' ? card : null;
  card.queries.set('[data-elicitation-dialog-footer]', footer);
  h.inject(); h.boot(); h.runFrame();
  const bar = wrapper.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(bar, '条已平铺进面板内容列');
  assert.equal(bar.getAttribute('data-zusage-slot'), '0', 'harness sanity: 单实例 slot 0');
  const tie = wrapper.appendChild(new Element('div'));
  tie.className = 'zusage-root';
  tie.setAttribute('data-zusage-slot', '0');   // 与本实例同 slot（v169 陈旧视图副本形态）
  card.querySelectorAll = sel => sel === '.zusage-root' && tie.isConnected ? [tie] : [];
  h.document.elementFromPoint = () => ta;
  h.tick();
  assert.equal(bar.style.display, 'flex', '同 slot 平局不让位（<= 变异在此变红：双条双隐）');
  h.window.__zusageDispose();
});

/* v408 cardHost 去重语义（review 补）：同卡判定按实际宿主 wrapper 而非 cardCache——
 * 面板场景双条同落内容列时 slot 大的让位（v169 规则对新挂载目标同样成立）。
 * 变异：sameCard 回退 cardCache 判定 → 对手被 continue 跳过 → 双条并存互不压制。 */
test('v408 elicitation dedup: panel wrapper rivals are matched via cardHost, not cardCache', () => {
  const h = harness(), cards = h.setPanes(['a', 'b']);
  const taA = cards[0].children[0], taB = cards[1].children[0];
  const wrapper = new Element();
  wrapper.className = 'flex min-h-0 flex-1 flex-col gap-3 p-3';
  cards[0].children = [wrapper]; wrapper.parentElement = cards[0]; wrapper.isConnected = true;
  wrapper.appendChild(taA); wrapper.appendChild(taB);
  const footer = wrapper.appendChild(new Element());
  footer.setAttribute('data-elicitation-dialog-footer', 'true');
  cards[0].setAttribute('data-elicitation-dialog-card', 'true');
  // 面板打开时两 pane 候选都锚到同一面板卡（v169「宿主保留旧视图副本」的双实例形态）
  taA.closest = taB.closest = sel => sel === '[data-elicitation-dialog-card]' ? cards[0] : null;
  cards[0].queries.set('[data-elicitation-dialog-footer]', footer);
  const geoB = countComposerRects(cards[1]);   // 实例 b 的 composer（taB）矩形读取计数
  const now = fakeClock(h, Date.now());   // issue #452：冻结时钟；末尾断言帧前推进满一个兜底节奏
  h.inject(); h.boot(); h.runFrame();
  const barsIn = () => wrapper.children.filter(e => /zusage-root/.test(e.className || '') && e.parentElement === wrapper);
  assert.equal(barsIn().length, 2, '两实例双条同落面板内容列');
  // 对手收集走 cardCache.querySelectorAll：桩按 wrapper 实况应答（含两根条）
  cards[0].querySelectorAll = sel => sel === '.zusage-root' ? wrapper.children.filter(e => /zusage-root/.test(e.className || '')) : [];
  // 命中点 taA 同在 cardCache 子树：两实例的卡内豁免都放行（barA 自身命中、barB 走 coverOK）
  h.document.elementFromPoint = () => taA;
  h.tick();
  const [barA, barB] = barsIn();
  assert.equal(barB.getAttribute('data-zusage-slot'), '1', 'harness sanity: bar b owns slot 1');
  assert.equal(barB.style.display, 'none', '同宿主对手经 cardHost 判定：slot 1 让位隐藏');
  const beforeFrame = geoB.reads;
  now.v += 100; h.runFrame();   // 推进量与兜底节奏常量恰好相等、余量为 0：常量一改要在下一行大声变红，不能悄悄假绿
  assert.ok(geoB.reads > beforeFrame, 'harness sanity: 该帧确实执行了几何段（被空闲门跳过=下一行的断言是假绿）');
  assert.equal(barB.style.display, 'none', 'dupSuppress 不被 track 复显打穿（v177 规则沿袭）');
  // 上面的自检计数会被另一个实例的命中判定读到，不足以证明实例 b 自己的几何段在跑：对手退场后，
  // 不推进时钟的下一帧必须由实例 b 自己复显（靠解除抑制的脏标）——实例 b 的几何段根本不执行时在此变红
  cards[0].querySelectorAll = sel => sel === '.zusage-root' ? [] : [];
  h.tick(); h.runFrame();
  assert.equal(barB.style.display, 'flex', '对手退场后实例 b 在下一帧复显（时钟不推进；实例 b 的几何段不执行时变红）');
  h.window.__zusageDispose();
});

/* v408 cardHost 重置语义（review 补）：面板关闭（属性摘除）→ heavy 回落 below-card 时
 * cardHost 必须清空，否则去重按陈旧宿主把几何无关的残留对手误判同卡、错误压制。 */
test('v408 mountBelowCard resets cardHost so stale wrapper rivals cannot suppress after panel close', () => {
  const h = harness(), cards = h.setPanes(['a', 'b']);
  const taB = cards[1].children[0];
  const wrapper = new Element();
  wrapper.className = 'flex min-h-0 flex-1 flex-col gap-3 p-3';
  cards[1].children = [wrapper]; wrapper.parentElement = cards[1]; wrapper.isConnected = true;
  wrapper.appendChild(taB);
  const footer = wrapper.appendChild(new Element());
  footer.setAttribute('data-elicitation-dialog-footer', 'true');
  cards[1].setAttribute('data-elicitation-dialog-card', 'true');
  taB.closest = sel => sel === '[data-elicitation-dialog-card]' && cards[1].hasAttribute('data-elicitation-dialog-card') ? cards[1] : null;
  cards[1].queries.set('[data-elicitation-dialog-footer]', footer);
  // 命中点指向 composer 本体（v177 先例）：默认桩返回 panes[0]=taA 不在 b 卡内，遮挡判定会藏条
  h.document.elementFromPoint = () => taB;
  h.inject(); h.boot(); h.runFrame();
  const barB = wrapper.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(barB && barB.parentElement === wrapper, 'sanity: b 实例平铺进面板内容列');
  // 面板关闭：宿主摘掉面板标记；wrapper 里残留一条几何无关的陈旧对手（矩形远离 body 兜底位）
  const stale = wrapper.appendChild(new Element('div'));
  stale.className = 'zusage-root';
  stale.setAttribute('data-zusage-slot', '0');
  stale.getBoundingClientRect = () => ({ top: 0, bottom: 20, left: 0, right: 60, width: 60, height: 20 });
  // 对手收集走 cardCache.querySelectorAll（夹具恒 []）：按 wrapper 实况应答
  cards[1].querySelectorAll = sel => sel === '.zusage-root' && stale.isConnected ? [stale] : [];
  cards[1].removeAttribute('data-elicitation-dialog-card');
  h.tick();
  assert.equal(barB.parentElement, h.document.body, '面板标记摘除后 heavy 回落 below-card 兜底');
  assert.equal(barB.style.display, 'flex', 'cardHost 已重置：几何无关的陈旧对手走矩形判定、不压制');
  h.window.__zusageDispose();
});

test('reinjection and repeated cleanup leave one live generation', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)); h.setPanes(['a']); h.inject(); h.boot();
  const cleanup = h.window.__zusageDispose;
  h.inject(); h.boot(); cleanup();
  assert.equal(h.frames.size, 1); assert.equal(h.observers.filter(e => e.connected).length, 6);   // v105：theme + 弹层压缩按钮 body 观察器；v486：文档级「在 Finder 中打开」body 观察器；v508：项目图标 portal 发现 body 观察器；v563：侧栏归档按钮的菜单 portal 发现 body 观察器（旧代的已随 cleanup 断开）；左栏「市场行情」入口：+body 直属子节点观察器（05-market-nav 分片）
  // 四个桌面 interval：coordinator/heavy(600ms)、rate/deterministic 回退扫描(500ms)，全部经可见性门控；
  // 桥心跳是 setTimeout 链（perf-lag-reduction 规则 25），轮播关闭态零挂载（规则 30）；
  // v512 任务侧栏「后台运行中」标识加一条进程级 setTimeout 自续约对账拍（1200ms，隐藏窗口只续约不干活，
  // task-background-running-badge.md（git 历史））——不加 interval，上面的区间定时器清单不变。
  assert.deepEqual([...h.timers.values()].filter(t => t.interval).map(t => t.ms).sort(), [500, 500, 600, 600, 60000]);
  assert.equal(h.timers.size, 11); // 小智默认开启，多一条动画计时链；v563 侧栏「归档管理」快捷按钮再加一条进程级 setTimeout 自续约对账拍（1200ms）；v578 项目行「运行中」转圈再加一条进程级自续约对账拍（1500ms）；左栏「市场行情」入口再加一条进程级自续约对账拍（1200ms，05-market-nav 分片）；v750 世界存活心跳再加一条 60s 可见性门控续期拍（12-10 内存排查的世界残留观测口）
  h.window.__zusageDispose(); cleanup();
  assert.equal(h.timers.size, 0); assert.equal(h.frames.size, 0);
  assert.deepEqual(Array.from(h.window.__zusageWantSids), []); assert.equal(h.window.__zusageWantSid, '');
});

test('mascot default and saved roster survive injection', () => {
  for (const [seed, enabled, glm, mode] of [
    [{}, 1, 1, 'custom'],
    [{ 'zusage3.mascotMode': 'off', 'zusage3.mascotEnabled': '0' }, 0, 0, 'off'],
    [{ 'zusage3.mascotRoster': JSON.stringify({ c: 1 }) }, 1, 0, 'off'],
    [{ 'zusage3.mascotMode': 'five_crabs' }, 1, 1, 'five_crabs'],
  ]) {
    const h = harness(seededLs(seed)); h.inject();
    const s = h.window.lifecycleTest.mascot();
    assert.equal(s.mascotEnabled, enabled);
    assert.equal(s.mascotRoster.g || 0, glm);
    assert.equal(s.mascotMode, mode);
    h.window.__zusageDispose();
  }
});

test('node scope changes with the same sid are reflected by the live instance immediately', () => {
  const h = harness(), [card] = h.setPanes(['workspace-main']);
  const composer = card.children[0], A = 'remote:ssh:a:22:u:/p', B = 'remote:ssh:b:22:u:/p';
  Object.assign(composer.dataset, {
    'data-zusage-scope-version': '1', 'data-zusage-pane-id': 'workspace-main',
    'data-zusage-workspace-path': '/p', 'data-zusage-workspace-identity': A,
    'data-zusage-remote-session-id': 'connectionA',
  });
  h.inject(); h.boot();
  const inst = h.window.lifecycleTest.instances()[0];
  assert.equal(inst.getScope().identity, A);
  assert.equal(h.window.__zusagePaneScopes['workspace-main'].identity, A);
  composer.dataset['data-zusage-workspace-identity'] = B;
  composer.dataset['data-zusage-remote-session-id'] = 'connectionB';
  assert.equal(inst.getScope().identity, B);
  h.tick();
  assert.equal(h.window.__zusagePaneScopes['workspace-main'].identity, B);
  delete composer.dataset['data-zusage-scope-version'];
  assert.equal(inst.getScope(), null);
  h.tick();
  assert.equal(h.window.__zusagePaneScopes['workspace-main'].identity, undefined);
  composer.isConnected = false;
  assert.equal(inst.getScope(), null);
  h.window.__zusageDispose();
});

test('empty main document actually creates the auto shadow/iframe fallback instance', () => {
  const h = harness(); h.inject(); h.boot();
  assert.equal(h.window.lifecycleTest.instances().length, 1);
  assert.equal(h.window.lifecycleTest.instances()[0].pid, 'auto');
  h.window.__zusageDispose();
});

// v91：设置是同窗口覆盖层，MCP 服务器表单的「请求头」textarea 在下半屏正常可见、
// 不是幽灵也不在弹窗里，v61/v62 判定拦不住——必须按设置页标记（PR #44 收尾后为
// 三层并集：settings-page testid + content/panel 双 frame）祖先排除，否则协调器
// 派实例、条挂进表单卡片（用户实测）。
test('settings-page form textarea is not dispatched or mounted as a chat composer', () => {
  const marker = k => /\[data-testid="settings-page"\]|\[data-settings-(content|panel)-frame\]/.test(k);
  // 只有设置表单编辑框（无 pane 标记）：不派发、不挂条
  const a = harness();
  const [layerA] = a.setPanes(['form']);
  const taA = layerA.children[0];
  taA.pid = undefined; taA.sid = undefined;
  taA.closest = k => marker(k) ? layerA : null;
  a.inject(); a.boot(); a.tick(); a.runFrame();
  assert.deepEqual(Array.from(a.window.lifecycleTest.instances(), e => e.pid), ['auto']);
  const barA = a.body.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(barA, '兜底实例的条存在');
  assert.equal(barA.style.display, 'none', '设置表单编辑框不当聊天输入框，条保持隐藏');
  a.window.__zusageDispose();
  // 真 pane + 设置表单编辑框并存：pane 正常派发挂条，表单编辑框被排除
  const b = harness();
  const [, layerB] = b.setPanes(['workspace-main', 'form']);
  const taB = layerB.children[0];
  taB.pid = undefined; taB.sid = undefined;
  taB.closest = k => marker(k) ? layerB : null;
  b.inject(); b.boot(); b.tick(); b.runFrame();
  assert.deepEqual(Array.from(b.window.lifecycleTest.instances(), e => e.pid), ['workspace-main']);
  const barB = b.body.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(barB, 'pane 实例的条存在');
  assert.equal(barB.style.display, 'flex', '真聊天输入框的条正常显示');
  b.window.__zusageDispose();
});

/* ---------- issue #147：划词 side chat 面板无 data-pane-id，被 "auto" 兜底键当作
 * 独立 pane → 同窗出现第二条状态条。窗口存在真实 pane 键时丢弃 auto 键。 ---------- */
test('issue #147: pane-less composer (side chat) next to a real pane must not spawn an auto instance', () => {
  const h = harness(), cards = h.setPanes(['workspace-main'], { toolbar: true });
  h.inject(); h.boot();
  // 划词 side chat 的 composer：不在任何 data-pane-id 容器里（直接挂 body），位置在
  // 下半屏（top 600 ≥ innerHeight 800×0.45）且可见 → 现状会被 "auto" 键收编为第二实例
  const side = h.body.appendChild(new Element('textarea'));
  side.sid = 'sess_side';   // 无 data-pane-id（3.17.1 side chat 形态）：走 paneKeyOf 无属性回退
  h.document.querySelectorAll('textarea,').push(side);   // 侧栏 composer 进入协调器扫描（document 桩返回 panes 数组）
  h.tick();
  const pids = () => Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort();   // Array.from 转宿主 realm（VM 数组跨 realm deepStrictEqual 恒败）
  assert.deepEqual(pids(), ['workspace-main'], 'only the real pane instance exists: ' + JSON.stringify({ pids: pids(), len: pids().length, raw: h.window.lifecycleTest.instances().map(i => ({ pid: i.pid, api: Object.keys(i).slice(0, 6).join(',') })) }));
  assert.equal(pids().length, 1, 'instance count is one');
  // side chat 移除（面板收起/卸载）：实例保持，不重建
  side.remove();
  h.tick();
  assert.deepEqual(pids(), ['workspace-main']);
});

test('issue #147: pane-less candidates alone still use the auto fallback (shadow/iframe era)', () => {
  const h = harness();
  h.inject(); h.boot();
  const side = h.body.appendChild(new Element('textarea'));
  side.sid = 'sess_side';   // 无 data-pane-id（3.17.1 side chat 形态）：走 paneKeyOf 无属性回退
  h.document.querySelectorAll('textarea,').push(side);   // 进入协调器扫描
  h.tick();
  const pids = () => Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort();   // Array.from 转宿主 realm（VM 数组跨 realm deepStrictEqual 恒败）
  assert.ok(pids().includes('auto'), 'auto fallback keeps single-pane legacy hosts working');
  assert.equal(pids().length, 1, 'single auto instance');
});

/* ---------- v174：辅助对话按宿主 tabId 独立成键（issue #147 守卫保留，配额 4+1） ---------- */
function sidePaneFixture(h, tabId, sid, opts = {}) {
  const rootEl = h.body.appendChild(new Element());
  rootEl.setAttribute('data-testid', 'v4-session-pane-' + tabId);
  rootEl.sid = sid;
  if (opts.bridge) {
    rootEl.setAttribute('data-zusage-scope-version', '1');
    rootEl.setAttribute('data-zusage-pane-id', tabId);
    rootEl.setAttribute('data-zusage-workspace-path', '/p');
    rootEl.setAttribute('data-zusage-workspace-identity', '');
    rootEl.setAttribute('data-zusage-remote-session-id', '');
  }
  const ta = rootEl.appendChild(new Element('textarea'));
  ta.setAttribute('data-testid', 'v4-composer-input');
  // sid 只放会话根（sessIdOf/readPaneScope 都取最近 data-session-id 祖先）：textarea 自带
  // sid 会把根判定短路到自身，桥属性就读不到了（真实宿主 data-session-id 在 SessionPane 根上）
  h.document.querySelectorAll('textarea,').push(ta);
  return { rootEl, ta };
}

test('v174: side chat composer keyed by host tab id spawns its own instance beside a real pane', () => {
  const h = harness(), cards = h.setPanes(['workspace-main'], { toolbar: true });
  h.inject(); h.boot();
  const TAB = 'selection-side-chat:%2Fp:parent:child';
  const side = sidePaneFixture(h, TAB, 'sess_child', { bridge: true });
  h.tick();
  const pids = () => Array.from(h.window.lifecycleTest.instances(), i => i.pid);
  assert.ok(pids().indexOf(TAB) >= 0, 'side chat instance keyed by host tab id: ' + JSON.stringify(pids()));
  assert.ok(pids().indexOf('workspace-main') >= 0, 'main pane instance untouched');
  const inst = h.window.lifecycleTest.instances().find(i => i.pid === TAB);
  assert.ok(inst.getScope(), 'bridge scope readable on the side chat root');
  assert.equal(inst.getScope().sid, 'sess_child');
  assert.equal(inst.getScope().workspacePath, '/p');
  assert.equal(inst.getScope().identity, '', 'local side chat binds an empty identity');
  assert.equal(h.window.__zusagePaneScopes[TAB].sid, 'sess_child', 'side chat scope reported to the pump');
  // 面板关闭（composer 撤出扫描）：实例撤销，主分栏不动
  const scanList = h.document.querySelectorAll('textarea,');
  scanList.splice(scanList.indexOf(side.ta), 1);
  side.rootEl.remove();
  h.tick();
  assert.deepEqual(pids(), ['workspace-main']);
});

test('v174: side chat without bridge attrs still keys by the host testid', () => {
  const h = harness(), cards = h.setPanes(['workspace-main'], { toolbar: true });
  h.inject(); h.boot();
  const TAB = 'selection-side-chat:%2Fp:p2:c2';
  sidePaneFixture(h, TAB, 'sess_child2', {});
  h.tick();
  const pids = () => Array.from(h.window.lifecycleTest.instances(), i => i.pid);
  assert.ok(pids().indexOf(TAB) >= 0, JSON.stringify(pids()));
  assert.ok(pids().indexOf('workspace-main') >= 0);
  h.window.__zusageDispose();
});

test('v174: four main splits plus one side chat all get instances (quota 4+1)', () => {
  const h = harness(), cards = h.setPanes(['a', 'b', 'c', 'd'], { toolbar: true });
  h.inject(); h.boot();
  sidePaneFixture(h, 'selection-side-chat:%2Fp:p3:c3', 'sess_child3', { bridge: true });
  h.tick();
  let pids = Array.from(h.window.lifecycleTest.instances(), i => i.pid);
  assert.equal(pids.length, 5, JSON.stringify(pids));
  assert.ok(pids.indexOf('selection-side-chat:%2Fp:p3:c3') >= 0);
  const extra = h.body.appendChild(new Element('textarea'));
  extra.pid = 'e'; extra.sid = 'sid_e';
  h.document.querySelectorAll('textarea,').push(extra);
  h.tick();
  assert.equal(h.window.lifecycleTest.instances().length, 5, 'main quota still caps at 4');
  h.window.__zusageDispose();
});

test('side chat before four mains, including nested side chat, keeps independent quotas', () => {
  const h = harness(), cards = h.setPanes(['a', 'b', 'c', 'd']);
  cards[0].pid = 'a'; // 侧聊实际嵌套在带 pane-id 的主分栏下
  const tab = 'selection-side-chat:first';
  const side = sidePaneFixture(h, tab, 'child');
  cards[0].appendChild(side.rootEl);
  const scan = h.document.querySelectorAll('textarea,');
  scan.unshift(scan.pop());
  h.inject(); h.boot();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort(), [tab, 'a', 'b', 'c', 'd'].sort());
  h.window.__zusageDispose();
});

test('existing three mains and side do not block a fourth main', () => {
  const h = harness(); h.setPanes(['a', 'b', 'c']);
  const tab = 'selection-side-chat:existing'; sidePaneFixture(h, tab, 'child');
  h.inject(); h.boot();
  const extra = h.body.appendChild(new Element('textarea')); extra.pid = 'd'; extra.sid = 'sid_d';
  h.document.querySelectorAll('textarea,').push(extra); h.tick();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort(), [tab, 'a', 'b', 'c', 'd'].sort());
  h.window.__zusageDispose();
});

test('pane-less native main coexists with side while unknown candidate is discarded', () => {
  const h = harness(), [card] = h.setPanes(['main']);
  const main = card.children[0]; main.pid = undefined; main.setAttribute('data-testid', 'v4-composer-input');
  const tab = 'selection-side-chat:legacy'; sidePaneFixture(h, tab, 'child');
  h.inject(); h.boot();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort(), ['auto', tab].sort());
  h.window.__zusageDispose();
});

test('side visibility switching admits only one and disposes old instance idempotently', () => {
  const h = harness(seededLs(RC_MASTER_OFF_SEED)); h.setPanes(['a']);
  const first = sidePaneFixture(h, 'selection-side-chat:one', 'one');
  const second = sidePaneFixture(h, 'selection-side-chat:two', 'two');
  second.rootEl.style.display = 'none'; h.inject(); h.boot();
  const old = h.window.lifecycleTest.instances().find(i => i.pid === 'selection-side-chat:one');
  assert.ok(old);
  first.rootEl.style.display = 'none'; second.rootEl.style.display = 'block'; h.tick();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), i => i.pid).sort(), ['a', 'selection-side-chat:two'].sort());
  old.dispose(); assert.equal(h.frames.size, 2);
  first.rootEl.style.display = 'block'; h.tick();
  assert.equal(h.window.lifecycleTest.instances().filter(i => i.pid.startsWith('selection-side-chat:')).length, 1);
  h.window.__zusageDispose(); assert.equal(h.frames.size, 0); assert.equal(h.timers.size, 0);
});

test('v174: unknown pane-less candidates are still dropped next to real panes (guard intact)', () => {
  const h = harness(), cards = h.setPanes(['workspace-main'], { toolbar: true });
  h.inject(); h.boot();
  const mystery = h.body.appendChild(new Element('textarea'));
  mystery.sid = 'sess_mystery';   // 无 pane 标记、也无辅助对话标记
  h.document.querySelectorAll('textarea,').push(mystery);
  h.tick();
  assert.deepEqual(Array.from(h.window.lifecycleTest.instances(), i => i.pid), ['workspace-main']);
  h.window.__zusageDispose();
});

/* ---------- issue #342（specs/perf-lag-reduction.md 规则 18b）：heavy/coordinator 600ms 对账
 * 自适应降频——单拍同步 ≥16ms（perfMs 差值，含界）时跳拍（600ms→封顶 600×3），<16ms 立即回
 * 600ms。耗时经 context 内假 performance/Date.now 注入（heavy 记 appendChild 条、coordinator
 * 记 SEL 查询，各恰好 +16ms/实跑），恰值边界与封顶阶梯全部确定性判定，不依赖计时。 */
function fakeClock(h, start) {
  vm.runInContext(`var __zuNow = { v: ${start} }; Date.now = function () { return __zuNow.v; }; var performance = { now: function () { return __zuNow.v; } };`, h.sandbox);
  return h.sandbox.__zuNow;
}

test('issue #342: heavy tick skips reconciliation rounds while the measured cost stays over budget', () => {
  const store = new Map([['zusage3.theme', 'compact']]);
  const h = harness({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, 1000000);
  // 成本标记：heavy 每次实跑恰补挂一次 compact 条（document.body.appendChild(bar)）→ 恰 +16ms
  const realAppend = h.document.body.appendChild.bind(h.document.body);
  let costPerMount = 0;
  h.document.body.appendChild = function (el) {
    if (costPerMount && /zusage-root/.test(el.className || '')) now.v += costPerMount;
    return realAppend(el);
  };
  const bar = () => h.document.body.children.find(e => /zusage-root/.test(e.className || ''));
  // 贵拍（成本恰 16ms，≥ 阈值含界）：正常执行对账——compact 条被 React 清掉后补挂回 body
  costPerMount = 16;
  bar().remove();
  h.tick();
  assert.ok(bar(), '昂贵拍仍执行：heavy 补挂 bar');
  assert.equal(h.window.__zusageDiag.heavyCost, 16, 'heavyCost 落 diag 且恰为阈值（>16 变异在此变红）');
  // 降频窗口内（+300ms < 600ms×1 档）：再被清掉也不补挂
  now.v += 300;
  bar().remove();
  h.tick();
  assert.equal(bar(), undefined, '降频窗口内的 heavy 被跳过');
  // 恰 600ms（窗口右开 < 600）：该拍必须执行（skip 步移除的条此刻补挂）；成本仍贵 → 升到 2 档
  now.v += 300;
  h.tick();
  assert.ok(bar(), '恰 600ms 不跳拍（窗口右开，< 变异在此变红）');
  // 阶梯触顶（右开探针跑完已是 2 档）：Δ1250 升到 3 封顶；封顶失效（min(3→4)）时
  // 再下一拍 Δ1900 落进 600×4 窗被跳 → 红
  now.v += 1250; bar().remove(); h.tick(); assert.ok(bar(), '贵拍（Δ1250 ≥ 600×2）执行，升至 3 档');
  now.v += 1900; bar().remove(); h.tick(); assert.ok(bar(), '贵拍（Δ1900 ≥ 600×3）执行，档位封顶 3');
  now.v += 1900; bar().remove(); h.tick(); assert.ok(bar(), '封顶后 Δ1900 ≥ 600×3 仍执行（min(3→4) 变异在此变红）');
  // 恢复：廉价拍后档位回落，600ms 节奏照旧
  costPerMount = 0;
  now.v += 1900; bar().remove(); h.tick(); assert.ok(bar(), '恢复拍执行');
  now.v += 300;  bar().remove(); h.tick(); assert.ok(bar(), '廉价拍后档位回落 600ms：下一拍正常对账');
  h.window.__zusageDispose();
});

/* 墙钟停走（浏览器夹具把 Date.now 冻结成常量、单调钟照走）：降频窗口必须按单调钟到期。BASE 上首个 ≥16ms 拍之后
 * Date.now 差值恒为 0、窗口永不到期，对账永久跳拍——协调器派发的 composer 与会话同步不进实例（2026-12-23 每日巡检：
 * 额度浏览器夹具在慢机/负载下「fixture page not ready」的根因）。墙钟在走时仍只认墙钟（上面两例不动）。 */
test('issue #342: with a frozen wall clock the heavy backoff window expires by the monotonic clock', () => {
  const store = new Map([['zusage3.theme', 'compact']]);
  const h = harness({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const FROZEN = 1700000000000;
  vm.runInContext(`Date.now = function () { return ${FROZEN}; }; var __zuPerf = { v: 0 }; var performance = { now: function () { return __zuPerf.v; } };`, h.sandbox);
  const perf = h.sandbox.__zuPerf;
  // 成本标记：heavy 每次实跑恰补挂一次 compact 条 → 恰 +16ms（只推单调钟，墙钟不动）
  const realAppend = h.document.body.appendChild.bind(h.document.body);
  let costPerMount = 0;
  h.document.body.appendChild = function (el) {
    if (costPerMount && /zusage-root/.test(el.className || '')) perf.v += costPerMount;
    return realAppend(el);
  };
  const bar = () => h.document.body.children.find(e => /zusage-root/.test(e.className || ''));
  costPerMount = 16;
  bar().remove();
  h.tick();
  assert.ok(bar(), '昂贵拍仍执行对账：heavy 补挂 bar');
  assert.equal(h.window.__zusageDiag.heavyCost, 16, 'heavyCost 按单调钟计且恰为阈值');
  // 窗口内（单调钟 +300 < 600ms×1 档）：墙钟差值恒 0，但按单调钟仍在窗内 → 跳拍
  perf.v += 300;
  bar().remove();
  h.tick();
  assert.equal(bar(), undefined, '降频窗口内的 heavy 仍被跳过（单调钟未满 600ms）');
  // 单调钟满 600ms（窗口右开）：必须执行——墙钟冻结时 BASE 在此永久跳拍（条此刻仍是上面被清掉的状态）
  perf.v += 300;
  h.tick();
  assert.ok(bar(), '单调钟满 600ms：对账恢复（墙钟冻结时 BASE 在此永久跳拍）');
  // 2 档同口径：贵拍后窗口 1200ms，+700 仍跳、再 +500 执行（再贵一拍升到 3 档，窗口 1800ms）
  perf.v += 700; bar().remove(); h.tick(); assert.equal(bar(), undefined, '2 档窗口（1200ms）内 +700 仍跳拍');
  perf.v += 500; h.tick(); assert.ok(bar(), '2 档窗口 +1200 到期：对账恢复（条此刻仍是上面被清掉的状态）');
  // 恢复：廉价拍（3 档窗口 1800ms 之后）后档位回落，下一拍照常对账
  costPerMount = 0;
  perf.v += 1900; bar().remove(); h.tick(); assert.ok(bar(), '恢复拍执行');
  perf.v += 300;  bar().remove(); h.tick(); assert.ok(bar(), '廉价拍后档位回落 600ms：下一拍正常对账');
  h.window.__zusageDispose();
});

/* 同一根因的协调器门：墙钟冻结时降频窗口也按单调钟到期（BASE 上首个 ≥16ms 拍之后协调器永久跳拍：实例不再随 pane 回收/派发） */
test('issue #342: with a frozen wall clock the coordinator backoff window expires by the monotonic clock', () => {
  const h = harness(); h.setPanes(['a']); h.inject(); h.boot();
  const FROZEN = 1700000000000;
  vm.runInContext(`Date.now = function () { return ${FROZEN}; }; var __zuPerf = { v: 0 }; var performance = { now: function () { return __zuPerf.v; } };`, h.sandbox);
  const perf = h.sandbox.__zuPerf;
  // 成本标记：协调器每拍恰做一次 SEL 文档查询 → 恰 +16ms（只推单调钟；heavy 不查 SEL，互不干扰）
  const realQS = h.document.querySelectorAll.bind(h.document);
  let costSel = 0;
  h.document.querySelectorAll = function (sel) {
    if (costSel && String(sel).indexOf('textarea,') === 0) perf.v += costSel;
    return realQS(sel);
  };
  const pidOf = () => { const inst = h.window.lifecycleTest.instances().find(i => i.pid !== 'auto'); return inst ? inst.pid : '(none)'; };
  costSel = 16;
  h.tick();   // 贵拍（恰 16ms）：升到 1 档
  assert.equal(pidOf(), 'a');
  assert.equal(h.window.__zusageDiag.coordCost, 16, 'coordCost 按单调钟计且恰为阈值');
  h.setPanes(['b']);
  perf.v += 300;
  h.tick();
  assert.equal(pidOf(), 'a', '降频窗口内（单调钟 +300 < 600）的 coordinator 被跳过：实例未被回收');
  h.setPanes(['c']);
  perf.v += 300;   // 单调钟恰 600ms（窗口右开）：必须执行；成本仍贵 → 升到 2 档
  h.tick();
  assert.equal(pidOf(), 'c', '单调钟满 600ms：协调器对账恢复（墙钟冻结时 BASE 在此永久跳拍）');
  h.setPanes(['d']);
  perf.v += 650;
  h.tick();
  assert.equal(pidOf(), 'c', '2 档窗口（1200ms）内 +650 仍跳拍');
  h.setPanes(['e']);
  perf.v += 550;   // 累计 +1200 ≥ 600×2：执行，升至 3 档
  h.tick();
  assert.equal(pidOf(), 'e');
  costSel = 0;   // 恢复廉价：3 档窗口 1800ms 之后执行，档位回落
  h.setPanes(['g']);
  perf.v += 1800;
  h.tick();
  assert.equal(pidOf(), 'g', '恢复拍执行');
  h.setPanes(['h']);
  perf.v += 300;
  h.tick();
  assert.equal(pidOf(), 'h', '廉价拍后档位回落 600ms：下一拍正常对账');
  h.window.__zusageDispose();
});

test('issue #342: coordinator tick skips instance reconciliation while over budget, disposes after recovery', () => {
  const h = harness(); h.setPanes(['a']); h.inject(); h.boot();
  const now = fakeClock(h, 2000000);
  // 成本标记：协调器每拍恰做一次 SEL 文档查询 → 恰 +16ms（heavy 不查 SEL，互不干扰）
  const realQS = h.document.querySelectorAll.bind(h.document);
  let costSel = 0;
  h.document.querySelectorAll = function (sel) {
    if (costSel && String(sel).indexOf('textarea,') === 0) now.v += costSel;
    return realQS(sel);
  };
  const pidOf = () => { const inst = h.window.lifecycleTest.instances().find(i => i.pid !== 'auto'); return inst ? inst.pid : '(none)'; };
  costSel = 16;
  h.tick();   // 贵拍（恰 16ms）
  assert.equal(pidOf(), 'a');
  assert.equal(h.window.__zusageDiag.coordCost, 16, 'coordCost 落 diag 且恰为阈值（>16 变异在此变红）');
  h.setPanes(['b']);
  now.v += 300;
  h.tick();
  assert.equal(pidOf(), 'a', '降频窗口内的 coordinator 被跳过：实例未被回收');
  h.setPanes(['c']);
  now.v += 300;   // 恰 600ms（窗口右开 < 600）：必须执行；成本仍贵 → 升到 2 档
  h.tick();
  assert.equal(pidOf(), 'c', '恰 600ms 不跳拍（窗口右开，< 变异在此变红）');
  h.setPanes(['d']);
  now.v += 650;
  h.tick();
  assert.equal(pidOf(), 'c', 'Δ650 < 600×2：跳拍');
  h.setPanes(['e']);
  now.v += 1250;   // Δ1900 ≥ 600×2：执行，升至 3 档
  h.tick();
  assert.equal(pidOf(), 'e');
  h.setPanes(['f']);
  now.v += 1900;   // Δ1900 ≥ 600×3：执行，档位封顶 3
  h.tick();
  assert.equal(pidOf(), 'f', '封顶后 Δ1900 ≥ 600×3 仍执行（min(3→4) 变异在此变红）');
  costSel = 0;   // 恢复廉价：档位回落，600ms 节奏照旧
  h.setPanes(['g']);
  now.v += 1900;
  h.tick();
  assert.equal(pidOf(), 'g', '恢复拍执行');
  h.setPanes(['h']);
  now.v += 300;
  h.tick();
  assert.equal(pidOf(), 'h', '廉价拍后档位回落 600ms：下一拍正常对账');
  h.window.__zusageDispose();
});

/* ---------- issue #452（specs/perf-lag-reduction.md 规则 19）：卡片内嵌形态 track 空闲门 ----------
 * 宿主每帧改 DOM 时逐帧读几何，会把本帧的样式重算与布局强制进 track 回调（本机实测占主线程
 * 7.8%）。内嵌形态下几何段只在「脏标 / cardMode 翻转 / 视口变化 / 面板打开 / 100ms 兜底」时
 * 执行；帧级补挂对账仍每帧。几何段执行与否用 composer（textarea）的 getBoundingClientRect
 * 次数计（几何段每执行一次至少读它一次，门控跳过的帧零读取）；时钟用 fakeClock（issue #342
 * 已有）在首帧之前冻结后手动平移，全部确定性判定——首帧之后才冻结会让边界随真实耗时翻转。 */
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

test('issue #452: in-card track reads geometry only on the idle cadence while nothing changed', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  /* 先冻结时钟再跑首帧：首帧记下的 trackAt 与时钟锚点同一时刻，99ms/100ms 边界才是确定性的。
   * review 实证：首帧用真实时钟、之后再冻结，两者只要差 1ms，「+99ms」那帧就已满 100ms，
   * 冷启动或负载下约 1/4 概率变红。全部新用例同此。 */
  const now = fakeClock(h, Date.now());
  h.runFrame();   // 首帧：几何段执行，条显示
  const bar = card.children.find(e => /zusage-root/.test(e.className || ''));
  assert.equal(bar.style.display, 'flex', 'harness sanity: 首帧几何段把内嵌条显示出来');
  assert.ok(geo.reads >= 1, 'harness sanity: 首帧读了 composer 矩形');
  const afterFirst = geo.reads;
  for (let i = 0; i < 12; i++) h.runFrame();
  assert.equal(geo.reads, afterFirst, '时钟不动的 12 帧不读几何（逐帧读=回归）');
  const base = geo.reads;
  now.v += 99; h.runFrame();
  assert.equal(geo.reads, base, '时钟不动/不足 TRACK_IDLE_MS 的帧不读几何（逐帧读=回归）');
  now.v += 1; h.runFrame();   // 恰 100ms（右开：< 100 才跳）
  assert.ok(geo.reads > base, '恰满 TRACK_IDLE_MS 的下一帧执行一次几何段（<= 变异在此变红）');
  const afterPass = geo.reads;
  h.runFrame(); h.runFrame();
  assert.equal(geo.reads, afterPass, '执行后重新计时，紧随其后的帧不再读');
  now.v -= 1500;   // 系统时钟回拨：距上次几何段的差值为负
  const beforeRollback = geo.reads;
  h.runFrame();
  assert.ok(geo.reads > beforeRollback, '时钟回拨后不冻结对账（负差一律视为到期；去掉 >= 0 守卫在此变红）');
  now.v += 5000;   // 回到正常时间轴，重置计时基线
  h.runFrame();
  const resynced = geo.reads;
  h.runFrame();
  assert.equal(geo.reads, resynced, '回拨恢复后门控照常');
  now.v += 100; h.runFrame();
  assert.ok(geo.reads > resynced, 'harness sanity: 兜底节奏到期执行');
  const settled = geo.reads;
  // 帧级补挂对账不受门控影响：条被宿主清掉后，时钟不动的下一帧即补挂回卡（纯 DOM 引用读取）
  bar.remove();
  h.runFrame();
  assert.equal(bar.parentElement, card, 'v80 帧级补挂对账仍每帧执行');
  assert.equal(geo.reads, settled, '补挂对账不读几何');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: a rebuilt bar re-evaluates geometry on the very next frame; an unchanged pump frame does not', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame(); h.runFrame();
  const inst = h.window.lifecycleTest.instances()[0];
  /* 信号驱动批（规则 19）：置脏移到 08 分片 render 的 didRebuild 分支——数据变化使条面 HTML
   * 真正重建才触发下一帧几何段；today.tokens/context_window 已实证进入条面 HTML。
   * v728：内嵌形态下条面重建不再触发全量几何段（显隐只取决于输入框可见性，与条面内容无关），
   * 改记溢出欠账——由届满后的轻量对账（渲染之后）或无 RO 环境的 100ms 兜底全量段接手；
   * 「下一帧立即重判」的更强断言在 overlay-track-geometry（RO 夹具：rAF 帧零读取、渲染后任务对账一次）。 */
  inst.render({ session: {}, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  const afterRender = geo.reads;
  h.runFrame();
  assert.equal(geo.reads, afterRender, 'v728：条面重建后的下一帧不做全量几何段（纯内容变化走溢出欠账）');
  now.v += 260;   // 对账门（250ms）与无 RO 兜底节奏（100ms）均已到期：下一帧执行并完成溢出对账
  h.runFrame();
  assert.ok(geo.reads > afterRender, '欠账到期后重判几何（条面宽度/溢出可能已变）');
  const settled = geo.reads;
  h.runFrame(); h.boot();
  assert.equal(geo.reads, settled, '一次欠账只换一次几何段');
  inst.render({ session: {}, last_turn: {}, today: { tokens: 222222, requests: 4 }, context_window: 222222 });
  h.runFrame();   // 同数据泵帧：didRebuild 假 → 不置脏；时钟冻结下守卫/兜底均不到期 → 零读取
  assert.equal(geo.reads, settled, '内容未变的泵帧不再触发几何段（置脏已条件化；RO 环境的更强断言在 overlay-track-geometry）');
  // 切档：default → pill 摘掉内嵌挂载（below-card 无门逐帧跟随），切回 default 时 cardMode 翻真、首帧必读
  const beforePill = geo.reads;
  now.v += 100; h.runFrame();   // 先推进到兜底节奏之外，排除 floor 干扰
  const afterIdle = geo.reads;
  assert.ok(afterIdle > settled, 'harness sanity: 本夹具无 ResizeObserver，兜底节奏仍在');
  h.window.lifecycleTest.setBarTheme('pill');
  const afterPill = geo.reads;
  h.runFrame();
  assert.ok(geo.reads > afterPill, '切到药丸（below-card 形态）后不设门逐帧跟随');
  h.window.lifecycleTest.setBarTheme('default');
  const beforeFlip = geo.reads;
  h.runFrame();
  assert.ok(geo.reads > beforeFlip, '切回内嵌（cardMode 翻转）后的首帧执行几何段');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452 / v563: open anchored followers (⋯ menu, sub-agent popover) keep track per-frame; viewport-centered settings keeps the idle cadence', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  const onBody = (re) => h.document.body.children.find(e => re.test(e.className || ''));
  const idle = () => { const before = geo.reads; h.runFrame(); return geo.reads === before; };
  const busy = () => { const before = geo.reads; h.runFrame(); return geo.reads > before; };
  assert.equal(idle(), true, 'harness sanity: 全关且时钟不动时不读几何');
  // ⚙ 设置中心 V2（v563）：改为应用视口 CSS 居中，不再锚定状态条，打开态不解除 cardMode 空闲门
  const gearBar = card.children.find(e => /zusage-root/.test(e.className || ''));
  const gearEl = gearBar.querySelector('.zu-gear');
  for (const fn of gearEl.listeners.get('click') || []) fn({ stopPropagation() {} });
  const settings = onBody(/zu-settings zusage-panel/);
  assert.ok(settings && settings.classList.contains('open'), 'harness sanity: 打开路径后面板挂在 body');
  assert.equal(idle(), true, '设置中心打开：保持空闲门，不逐帧读几何');
  assert.equal(idle(), true, '设置中心稳定开启期间连续多帧均不读几何');
  for (const fn of settings.listeners.get('keydown') || []) fn({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(onBody(/zu-settings zusage-panel/), undefined, 'harness sanity: 关闭后面板整树脱离文档');
  assert.equal(idle(), true, '设置中心关闭：维持空闲门');
  // ⋯ 折叠菜单只在窄宽档（shrink===2）存在——其余档每次几何段对账都会关它（syncBarOverflow 首支）。
  // 夹具给条面主容器补 clientWidth=100：250ms 节流的窄宽探针量得探针宽 500 装不下 → 落 narrow 档
  const bar = card.children.find(e => /zusage-root/.test(e.className || ''));
  const main = bar.querySelector('.zu-main');
  Object.defineProperty(main, 'clientWidth', { value: 100, configurable: true });
  now.v += 100; h.runFrame();   // 兜底节奏到期：探针进 narrow 档（shrink=2），折叠对账同拍收敛
  assert.equal(bar.classList.contains('zu-narrow'), true, 'harness sanity: 已进 narrow 档');
  assert.equal(idle(), true, 'harness sanity: 折叠对账收敛后回空闲门');
  const more = onBody(/^zu-more-panel$/);
  assert.ok(more, 'harness sanity: ⋯ 菜单挂在 body');
  more.classList.add('open');
  assert.equal(busy(), true, '⋯ 菜单打开：逐帧读几何（barMorePosition 跟随）');
  assert.equal(busy(), true, '菜单开着每一帧都读');
  assert.equal(more.classList.contains('open'), true, 'harness sanity: narrow 档下菜单保持打开');
  more.classList.remove('open');
  assert.equal(idle(), true, '⋯ 菜单关闭：回到空闲门');
  // 子代理统一浮层：条面 .zu-sub 入口点击固定打开（positionSubPop 逐帧跟随）
  const subEntry = new Element('span');
  subEntry.closest = sel => sel === '.zu-sub' ? subEntry : null;
  for (const fn of bar.listeners.get('click') || []) fn({ target: subEntry, stopPropagation() {} });
  const sub = onBody(/zu-sub-pop/);
  assert.ok(sub && sub.classList.contains('open'), 'harness sanity: 子代理浮层已打开');
  assert.equal(busy(), true, '子代理浮层打开：逐帧读几何'); assert.equal(busy(), true, '浮层开着每一帧都读');
  sub.listeners.get('keydown')[0]({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(sub.classList.contains('open'), false, 'harness sanity: Escape 关闭浮层');
  assert.equal(idle(), true, '浮层关闭：回到空闲门');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: a viewport change re-evaluates geometry on the spot and holds per-frame tracking briefly', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  const base = geo.reads;
  h.sandbox.innerWidth = 900;   // 窗口被拖窄
  h.runFrame();
  assert.ok(geo.reads > base, '视口变化当帧执行几何段（拖拽缩放时折叠/窄宽即时跟随）');
  let held = geo.reads;
  // 保持期内按 60ms 步进：距上次几何段不足一个兜底节奏的每一帧都执行（去掉保持期=拖拽缩放时
  // 条面一卡一卡；TRACK_FAST_MS 改 100/200 在 +240 之后的步进变红）
  for (let t = 60; t <= 360; t += 60) {
    now.v += 60; h.runFrame();
    assert.ok(geo.reads > held, `保持期内 +${t}ms（距上次几何段 60ms）仍逐帧执行`);
    held = geo.reads;
  }
  now.v += 40; h.runFrame();   // 累计 +400：保持期恰满（右开），距上次几何段 40ms
  assert.equal(geo.reads, held, '保持期恰满后的下一帧回到空闲门（>= 改 > 在此变红）');
  now.v += 59; h.runFrame();   // 距上次几何段 99ms
  assert.equal(geo.reads, held, '回到 100ms 兜底节奏');
  now.v += 1; h.runFrame();   // 恰 100ms
  assert.ok(geo.reads > held, '兜底节奏到期照常对账');
  // 仅高度变化（去掉 innerHeight 比较在此变红）：同样当帧执行
  const beforeHeight = geo.reads;
  h.sandbox.innerHeight = 700;
  h.runFrame();
  assert.ok(geo.reads > beforeHeight, '仅视口高度变化也当帧执行几何段');
  // 仅高度变化同样武装保持期（改成只在宽度变化时武装在此变红）：60ms 步进的每一帧都执行
  let heldHeight = geo.reads;
  for (let t = 60; t <= 180; t += 60) {
    now.v += 60; h.runFrame();
    assert.ok(geo.reads > heldHeight, `仅高度变化后保持期内 +${t}ms（距上次几何段 60ms）仍逐帧执行`);
    heldHeight = geo.reads;
  }
  // 高度基线必须回写（删掉 trackVh 回写在此变红）：保持期过后回到空闲门，而不是此后每帧都判成视口变化
  now.v += 401; h.runFrame();
  const settledHeight = geo.reads;
  now.v += 16; h.runFrame();
  assert.equal(geo.reads, settledHeight, '高度变化被消化后回到空闲门（基线未回写=此后每帧都逐帧执行）');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: a clock rollback after a viewport change does not leave tracking per-frame', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  // 视口变化会留下一个保持期截止时刻（trackFastUntil）；保持期过后系统时钟被校正回 1 小时前
  h.sandbox.innerWidth = 900; h.runFrame();
  now.v += 401; h.runFrame();   // 保持期已满
  const settled = geo.reads;
  h.runFrame();
  assert.equal(geo.reads, settled, 'harness sanity: 保持期过后回到空闲门');
  now.v -= 3600000;
  h.runFrame();
  assert.ok(geo.reads > settled, '回拨当帧视为到期，执行一次几何段（不冻结对账）');
  const afterRollback = geo.reads;
  for (let i = 0; i < 12; i++) h.runFrame();
  assert.equal(geo.reads, afterRollback, '回拨后空闲门照常：时钟不动的帧不读几何（截止时刻落在回拨后的未来、门被撑开在此变红）');
  now.v += 99; h.runFrame();
  assert.equal(geo.reads, afterRollback, '回拨后兜底节奏照常（99ms 不执行）');
  now.v += 1; h.runFrame();
  assert.ok(geo.reads > afterRollback, '回拨后兜底节奏到期执行');
  // 回拨与脏标（render 重建条面）落在同一帧：作废不看脏标（「只在无脏标时作废」在此变红）
  h.sandbox.innerWidth = 1000; now.v += 100; h.runFrame();   // 视口变化重新留下一个保持期截止时刻
  now.v += 401; h.runFrame();                                 // 保持期已满
  h.window.lifecycleTest.instances()[0].render({ session: {}, last_turn: {}, today: {}, context_window: 0 });
  now.v -= 3600000; h.runFrame();                             // 脏标帧 + 回拨：当帧执行
  const afterDirtyRollback = geo.reads;
  h.runFrame(); h.runFrame();
  assert.equal(geo.reads, afterDirtyRollback, '回拨落在脏标帧时同样作废保持期，随后的空闲帧不读几何');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: a clock rollback in the same frame as a viewport change still arms the hold', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  // 回拨与视口变化落在同一帧：先作废旧保持期，再由本帧的视口变化重新武装
  // （作废放在视口判断之后=这次视口变化没有保持期、只剩 100ms 兜底，在下面的步进变红）
  now.v -= 3600000; h.sandbox.innerWidth = 900; h.runFrame();
  let armed = geo.reads;
  for (let t = 16; t <= 96; t += 16) {
    now.v += 16; h.runFrame();
    assert.ok(geo.reads > armed, `同帧回拨+视口变化后 +${t}ms（距上次几何段 16ms）仍逐帧执行（保持期已武装）`);
    armed = geo.reads;
  }
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: scrolling the bar surface re-evaluates the clip fades on the next frame', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const geo = countComposerRects(card);
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  const base = geo.reads;
  const main = card.children.find(e => /zusage-root/.test(e.className || '')).querySelector('.zu-main');
  const onScroll = (main.listeners.get('scroll') || [])[0];
  assert.equal(typeof onScroll, 'function', '条面 main 上挂了 scroll 监听');
  onScroll();   // 用户横向滚动条面：监听只置脏标
  h.runFrame();
  assert.ok(geo.reads > base, '条面横向滚动后的下一帧重判几何（左右渐隐提示跟随；去掉 scroll 置脏标在此变红）');
  const after = geo.reads;
  h.runFrame();
  assert.equal(geo.reads, after, '一次滚动只换一次几何段');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: the below-card floating bar still follows the composer every frame', () => {
  const h = harness(), [card] = h.setPanes(['a']);   // 无工具行 → below-card 悬浮兜底
  const geo = countComposerRects(card);
  fakeClock(h, Date.now());
  h.inject(); h.boot();
  h.runFrame();
  const bar = h.document.body.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(bar, 'harness sanity: 悬浮条挂在 body');
  assert.equal(bar.style.display, 'flex', 'harness sanity: 悬浮条已显示');
  for (let i = 0; i < 5; i++) { const prev = geo.reads; h.runFrame(); assert.ok(geo.reads > prev, '悬浮形态不设门：时钟不动也每帧读几何跟随输入卡'); }
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: the first frame after switching to the in-card mount re-evaluates geometry', () => {
  const h = harness(), [card] = h.setPanes(['a']);   // 先 below-card 悬浮
  const geo = countComposerRects(card);
  h.inject(); h.boot();
  const now = fakeClock(h, Date.now());
  h.runFrame();
  h.runFrame();
  const bar = h.document.body.children.find(e => /zusage-root/.test(e.className || ''));
  assert.ok(bar, 'harness sanity: 悬浮条挂在 body');
  const row = card.appendChild(new Element());
  row.className = 'group/toolbar flex items-end gap-3';   // 宿主补上工具行
  h.tick();   // heavy：mountInCard 成功，cardMode 由假翻真
  assert.ok(bar.classList.contains('zu-in'), 'harness sanity: heavy 已切到内嵌挂载');
  const base = geo.reads;
  h.runFrame();
  assert.ok(geo.reads > base, 'cardMode 翻转后的首帧执行几何段（去掉 trackCard 比较=最多晚一个节奏才按内嵌形态重判）');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: host-driven visibility changes are still picked up by the idle cadence', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const bar = card.children.find(e => /zusage-root/.test(e.className || ''));
  const now = fakeClock(h, Date.now());
  h.runFrame();
  assert.equal(bar.style.display, 'flex', 'harness sanity: 条已显示');
  // 宿主弹窗盖住输入框：没有插件侧事件，只能靠兜底节奏对账
  const cover = h.document.body.appendChild(new Element('div'));
  h.document.elementFromPoint = () => cover;
  h.runFrame();
  assert.equal(bar.style.display, 'flex', '时钟未动的帧被门控跳过，尚未对账');
  // 按 100ms 网格推进：+100 那帧仍命中 150ms 可见缓存（判「可见」）；+200 那帧越过缓存 TTL，
  // 真正评估「被盖」并起迟滞计时（hideSince=+200）
  now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'flex', '+100：命中可见缓存，尚未判被盖');
  now.v += 100; h.runFrame();
  assert.equal(bar.style.display, 'flex', '刚判定被盖：400ms 收条迟滞照旧，不立即收（> 400 改 >= 0 在此变红）');
  now.v += 400; h.runFrame();   // hideSince + 400：迟滞恰满（右开，> 400 才收）
  assert.equal(bar.style.display, 'flex', '迟滞恰 400ms 仍不收（> 改 >= 在此变红）');
  now.v += 100; h.runFrame();   // hideSince + 500
  assert.equal(bar.style.display, 'none', '迟滞期满收条（兜底节奏对账到遮挡；> 500 在此变红）');
  h.document.elementFromPoint = () => card.children.find(e => e.tagName === 'TEXTAREA');
  now.v += 100; h.runFrame();   // 越过 150ms 命中缓存 TTL，重新评估命中
  assert.equal(bar.style.display, 'flex', '遮挡解除后一个节奏内复显');
  // 第二个遮挡周期：复显那帧已把迟滞计时复位，同样不立即收（去掉 hideSince = 0 复位在此变红）
  h.document.elementFromPoint = () => cover;   // 弹窗再次盖住
  now.v += 100; h.runFrame();   // +900：命中可见缓存，仍判可见
  now.v += 100; h.runFrame();   // +1000：重新判定被盖，起迟滞计时
  assert.equal(bar.style.display, 'flex', '第二个遮挡周期同样不立即收（hideSince 复位被删在此变红）');
  now.v += 300; h.runFrame();   // +1300：迟滞未满（300ms）
  assert.equal(bar.style.display, 'flex', '第二个周期迟滞未满仍不收');
  now.v += 200; h.runFrame();   // +1500：迟滞计时 + 500ms
  assert.equal(bar.style.display, 'none', '第二个周期迟滞期满收条');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

test('issue #452: mount diag reports track frame and pass counters', () => {
  const h = harness(), [card] = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, Date.now());
  h.runFrame();
  for (let i = 0; i < 30; i++) h.runFrame();   // 时钟不动：帧数增长、几何段不执行
  /* F-01（规则 26）：5 秒 mount 诊断同步按插件状态 diag 门控（缺省关，首帧仍写一次；门控本身由
   * tests/overlay-visibility-throttle.test.cjs 锁）——本用例验证同步内容，显式开 diag。 */
  h.window.__zusagePluginUpdate({ diag: true });
  now.v += 5001; h.runFrame();   // 越过 5 秒 mount 诊断节流，且兜底节奏到期
  const mount = h.window.__zusageDiag.mount;
  // 走到门的帧数 = 首帧 + 30 个空闲帧 + 本次；几何段只在首帧与本次执行（trackPasses++ 删除在此变红）
  assert.equal(mount.trackFrames, 32, 'mount.trackFrames：走到门的帧数（供报告者环境核对门控生效）');
  assert.equal(mount.trackPasses, 2, 'mount.trackPasses：几何段只执行了首帧与本次');
  assertTrackClean(h);
  h.window.__zusageDispose();
});

/* 产物级 perf-observe dispose 覆盖（审查 MUT1-artifact：删 perfObs.disconnect 的产物变异此前在此幸存——
 * 产物级生命周期夹具完全不触碰 perf-observe）。观测已启动（PO / rAF / collect 定时器在手）后触发
 * __zusageDispose：observer disconnect、rAF 链断、collect 定时器清、再启动不产生双链。 */
test('perf-observe dispose: observation handles torn down by __zusageDispose, restart stays single-chain', () => {
  /* 夹具显式关掉总开关（2026-11-30 起默认开）：本例锁的是「关 → 开」的启动链，默认开的足迹见后面的 default-on 用例 */
  const h = harness(seededLs(RC_MASTER_OFF_SEED)), cards = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const frameIn = () => h.window.__zusageSysmon({ cpu: {}, mem: {}, disk: {} });
  frameIn();   // 帧入口先暴露 __zusageRc 门面（此时资源中心总开关关，观测未启）
  assert.ok(h.window.__zusageRc, 'zuRcExpose facade registered');
  const poAll = [];
  h.sandbox.PerformanceObserver = class {
    constructor(cb) { this.cb = cb; this.types = []; this.disconnected = false; poAll.push(this); }
    observe(o) { this.types.push(o.type); }
    disconnect() { this.disconnected = true; }
  };
  h.window.__zusageRc.master(1);   // 资源中心总开关（cfg.enabled；2026-11-29 前借用 state.show.sysmon）
  frameIn();                       // zuRcSyncModules → zuPerfSync → zuPerfStart（首拍同步执行）
  assert.ok(h.frames.size >= 1, 'rAF chain armed');
  assert.ok(h.timers.size >= 1, 'collect timer armed');
  for (const [n, t] of [...h.timers]) if (!t.interval && t.ms === 0) { h.timers.delete(n); t.fn(); }   // 延迟首挂 PO
  assert.equal(poAll.length, 1, 'PerformanceObserver armed');
  assert.equal(poAll[0].disconnected, false);
  /* 同代内关→开：重启后仍单链（旧代 rAF 已断，不叠加） */
  const chainsWhenOn = h.frames.size;
  h.window.__zusageRc.master(0);
  frameIn();
  assert.equal(h.frames.size, chainsWhenOn - 1, 'master off tears the observation rAF chain');
  h.window.__zusageRc.master(1);
  frameIn();
  assert.equal(h.frames.size, chainsWhenOn, 'restart: single chain, no double chain');
  for (const [n, t] of [...h.timers]) if (!t.interval && t.ms === 0) { h.timers.delete(n); t.fn(); }
  assert.equal(poAll.length, 2, 'restart re-arms PerformanceObserver');
  assert.equal(poAll[1].disconnected, false);
  /* dispose 撤观测（stale 生效后帧入口按设计失效，dispose 是本代唯一收口） */
  h.window.__zusageDispose();
  assert.equal(poAll[0].disconnected, true, 'observer disconnected by dispose');
  assert.equal(poAll[1].disconnected, true, 're-armed observer disconnected too');
  assert.equal(h.frames.size, 0, 'rAF chain broken');
  assert.equal(h.timers.size, 0, 'collect/observer timers cleared');
  h.runFrame();
  assert.equal(h.frames.size, 0, 'no self-rescheduling chain left');
});

/* 总开关关闭后没有帧也要停观测（2026-11-29 真机验收后的夹具实验）。模块同步原先只有帧入口一个触发点；
 * 而关总开关即退订，主进程只给 want=true 的窗口推帧——此后不再有帧，「停用」永远等不到触发，观测器一直跑到
 * 下一帧。上面那条用例是 master(0) 之后立刻 frameIn() 才停的，正好盖住了这一点。现在对账拍（heavy() 末尾的
 * zuRcTick）也调 zuRcSyncModules：关总开关后不发任何帧、只走一拍 600ms，观测句柄全撤；重开同理立即启动。 */
test('perf-observe master off without a frame: the 600ms reconciliation tick alone stops the observation', () => {
  const h = harness(), cards = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, 1000000);
  const frameIn = () => h.window.__zusageSysmon({ cpu: {}, mem: {}, disk: {} });
  frameIn();
  h.window.__zusageRc.master(1);
  frameIn();                                    // 观测已启（rAF 链 + collect 定时器在手）
  for (const [n, t] of [...h.timers]) if (!t.interval && t.ms === 0) { h.timers.delete(n); t.fn(); }   // 延迟首挂 PO
  assert.equal(h.window.__zusageRc.perf().started, true, 'observation running');
  const rafOn = h.frames.size, timersOn = h.timers.size;
  now.v += 600;
  h.window.__zusageRc.master(0);                 // 退订：此后不再 frameIn()
  h.tick();                                     // 只走对账拍
  /* 门面 perf() 的快照有 1 秒缓存（冻结时钟下不推进就一直是旧值）：读它之前先把钟拨过缓存期 */
  now.v += 1100;
  assert.equal(h.window.__zusageRc.perf().started, false, 'tick alone stops the observation — no frame needed');
  assert.ok(h.frames.size < rafOn, 'observation rAF chain torn down');
  assert.ok(h.timers.size < timersOn, 'collect timer cleared');
  const rafOff = h.frames.size;
  now.v += 600; h.tick();                       // 再走几拍：不反复启停
  now.v += 600; h.tick();
  now.v += 1100;
  assert.equal(h.window.__zusageRc.perf().started, false, 'stays stopped');
  assert.equal(h.frames.size, rafOff, 'no chain re-armed while master is off');
  now.v += 600;
  h.window.__zusageRc.master(1);                 // 重开：同样不等帧
  h.tick();
  now.v += 1100;
  assert.equal(h.window.__zusageRc.perf().started, true, 'master back on: tick restarts the observation without a frame');
  assert.equal(h.frames.size, rafOn, 'single chain again, no double chain');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0, 'dispose breaks the chain');
});

/* ---------- 配置持久化（2026-11-29 审查发现，三路审查各自复现） ----------
 * 00 分片顶层首载时注册表的 var 还没赋值，loadSysmonCfg 只能走 V1 归一化——返回只含 8 个 V1 键的新对象，
 * V2 键（总开关 enabled / 皮肤 / 范围 / 指标…）全被剥掉；zz-boot 顶层的升级块若拿这个对象去升级，V2 键就全回默认：
 * 每次热重注入 / 重启后总开关被打回关。本夹具整份求值 overlay.js，与热重注入是同一条启动链。 */
/* 资源中心总开关 2026-11-30 起默认开：全新配置启动即带一条只读观测 rAF 链与采集定时器。锁实例基线（帧 / 观察器 /
 * 定时器计数）的既有用例显式关掉它；默认开的足迹与清理见「brand-new profile (default on)」一例。 */
const RC_MASTER_OFF_SEED = { 'zusage3.sysmonCfg': JSON.stringify({ schemaVersion: 2, enabled: false }) };
function seededLs(seed) {
  const store = new Map(Object.entries(seed));
  return { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); },
    dump: () => Object.fromEntries(store) };
}
const V2_SAVED = { schemaVersion: 2, location: 'header', skin: 'A', activeScope: 'plugin', metrics: { cpu: true, memory: true, storage: true, network: false, gpu: true } };
function findSettingsPanel(root) {   // 设置面板：挂了 change 监听、类名含 zusage-panel 的那个节点（公开打开路径后才在文档里）
  const all = [];
  (function walk(e) { if (!e) return; all.push(e); (e.children || []).forEach(walk); })(root);
  const withChange = all.filter((e) => e.listeners && (e.listeners.get('change') || []).length);
  return withChange.find((e) => /zusage-panel/.test(e.className || '') || (e.classes && e.classes.has('zusage-panel'))) || null;
}

function findSettingsGear(root) {   // 状态条齿轮：打开设置面板的公开入口（面板关闭态不在文档）
  const all = [];
  (function walk(e) { if (!e) return; all.push(e); (e.children || []).forEach(walk); })(root);
  const bar = all.find((e) => e.queries && e.queries.has('.zu-gear') && /zusage-root/.test(e.className || ''));
  return bar ? bar.queries.get('.zu-gear') : null;
}

test('config survives injection: a v2 config saved before the switch existed migrates to on and keeps every V2 key', () => {
  const ls = seededLs({ 'zusage3.sysmonCfg': JSON.stringify(V2_SAVED) });
  const h = harness(ls); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const cfg = h.window.__zusageRc.cfg();
  assert.equal(cfg.schemaVersion, 2);
  assert.equal(cfg.enabled, true, 'v2 config without the enabled key migrates to on');
  assert.equal(cfg.skin, 'A', 'skin survives the boot chain');
  assert.equal(cfg.activeScope, 'plugin');
  assert.equal(cfg.metrics.gpu, true, 'metrics beyond the V1 three survive');
  assert.equal(cfg.metrics.network, false);
  assert.equal('location' in cfg, false, 'the removed location key is dropped');
  h.window.__zusageDispose();
});

test('config survives injection: an explicit enabled stays exactly as saved (true and false)', () => {
  for (const enabled of [true, false]) {
    const ls = seededLs({ 'zusage3.sysmonCfg': JSON.stringify(Object.assign({}, V2_SAVED, { enabled: enabled })) });
    const h = harness(ls); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
    assert.equal(h.window.__zusageRc.cfg().enabled, enabled, 'explicit ' + enabled + ' is kept through the boot chain');
    assert.equal(h.window.__zusageRc.cfg().skin, 'A');
    h.window.__zusageDispose();
  }
});

test('a brand-new profile starts with the resource center on (default since 2026-11-30); the facade master() reports what it actually set', () => {
  const h = harness(); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  assert.equal(h.window.__zusageRc.cfg().enabled, true, 'no saved config: on by default');
  assert.equal(h.window.__zusageRc.master(0), false, 'master(0) returns the resulting state');
  assert.equal(h.window.__zusageRc.cfg().enabled, false);
  assert.equal(h.window.__zusageRc.master(1), true, 'master(1) returns the resulting state');
  assert.equal(h.window.__zusageRc.cfg().enabled, true);
  h.window.__zusageDispose();
});

/* 默认开（2026-11-30）的产品级足迹：全新配置启动后，不等帧、只走一拍 600ms 对账，只读观测即启动——实例帧之外恰好多
 * 一条观测 rAF 链；周期定时器仍只有既有六个桌面循环（资源中心分片不使用 setInterval）；代际清理后帧 / 定时器 /
 * 观察器 / 监听 / 浮层 DOM / window 句柄全部归零。 */
test('brand-new profile (default on): one observation rAF chain beyond the instance frames, and dispose leaves nothing behind', () => {
  /* 用普通挂载形态：卡内挂载形态下夹具的 insertBefore 会退化成 appendChild（不从旧父节点摘除），「body 残留」在该形态是夹具假象 */
  const h = harness(), cards = h.setPanes(['a', 'b']); h.inject(); h.boot();
  const now = fakeClock(h, 1000000);
  const inst = h.window.lifecycleTest.instances().length;
  assert.equal(inst, 2);
  now.v += 600; h.tick();
  now.v += 1100;   // 门面 perf() 快照有 1 秒缓存：读之前把钟拨过缓存期
  assert.equal(h.window.__zusageRc.perf().started, true, 'observation runs on a brand-new profile without any frame');
  assert.equal(h.frames.size, inst + 1, 'instance frames + exactly one read-only observation rAF chain');
  /* 基线区间定时器（fork/main 的 F-01 之后）= 每实例一条 100ms（updateLive）与一条 600ms（heavy）+ 一条进程级 600ms（协调器）；
   * 速率扫描已改消息流观察器、轮播默认关闭不再挂 65ms 区间。资源中心只加自续约的 timeout（采集 / 顶栏同步 / 启动扫描），
   * 不加 interval——所以「开着」与「关着」的区间定时器数必须相等，且关着时恰是上面这份基线；
   * v750 世界存活心跳再固定加一条 60s 可见性门控续期拍（观测口，开关两端同加，不影响相等断言） */
  const intervalsOn = [...h.timers.values()].filter((t) => t.interval).length;
  now.v += 600; h.window.__zusageRc.master(0); h.tick();
  const intervalsOff = [...h.timers.values()].filter((t) => t.interval).length;
  assert.equal(intervalsOff, 2 * inst + 2, 'baseline desktop interval timers with the resource center off');
  assert.equal(intervalsOn, intervalsOff, 'the baseline desktop loops are still the only interval timers');
  assert.equal(h.frames.size, inst, 'master off: the observation chain is torn down');
  now.v += 600; h.window.__zusageRc.master(1); h.tick();
  assert.equal(h.frames.size, inst + 1, 'master back on: single chain again, no double chain');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0, 'no frame left'); assert.equal(h.timers.size, 0, 'no timer left');
  assert.equal(h.observers.filter((e) => e.connected).length, 0, 'no observer left');
  assert.equal(h.document.count() + h.window.count() + h.root.count(), 0, 'no listener left');
  assert.equal(h.body.children.filter((e) => /zusage/.test(e.className || '')).length, 0, 'no overlay DOM left');
  for (const k of ['__zusageDispose', '__zusageUpdate', '__zusagePluginUpdate', '__zusagePluginResult', '__zusageGitState',
    '__zusageDeliverTurnText', '__zusageSidWs', '__zusagePaneScopes']) {
    assert.equal(h.window[k], undefined, k + ' removed');
  }
  assert.equal(h.window.__zusageOverlay, false);
  assert.equal(h.window.__zusageRc, undefined, 'facade removed with its generation');
});

/* 两套各自独立：在状态条「系统状态」设置卡里改阈值 / 改指标，资源中心的 V2 键（总开关、皮肤）不能被写丢。
 * 此前这三处写路径直接调 V1 归一化（只回 8 个 V1 键的新对象）——改一下阈值总开关就被打回关、顶栏被拆（审查 R2 M2）。 */
test('editing the status-bar System status card keeps the resource center V2 keys (the two switches stay independent)', () => {
  const ls = seededLs({ 'zusage3.sysmonCfg': JSON.stringify(Object.assign({}, V2_SAVED, { enabled: true, thresholds: { cpuWarn: 80, cpuCrit: 90 } })) });
  const h = harness(ls); h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const gear = findSettingsGear(h.document.body);
  assert.ok(gear, 'gear mounted');
  for (const fn of gear.listeners.get('click') || []) fn({ stopPropagation() {} });
  const panel = findSettingsPanel(h.document.body) || findSettingsPanel(h.document.documentElement);
  assert.ok(panel, 'settings panel with its change listener mounts via the open path');
  const change = panel.listeners.get('change')[0];
  const target = (cls, extra) => Object.assign({ type: 'text', classList: { contains: (c) => c === cls, add() {}, remove() {} }, closest: () => null }, extra);
  change({ target: target('zu-syscfg-th', { value: '85', getAttribute: (k) => (k === 'data-th' ? 'cpuWarn' : null) }) });
  let cfg = h.window.__zusageRc.cfg();
  assert.equal(cfg.thresholds.cpuWarn, 85, 'the threshold edit landed');
  assert.equal(cfg.enabled, true, 'master switch still on after the edit');
  assert.equal(cfg.skin, 'A', 'skin still the saved one');
  assert.equal(cfg.schemaVersion, 2, 'config stays schema v2 (the sysmon-sub request keeps its V2 block)');
  assert.equal(JSON.parse(ls.dump()['zusage3.sysmonCfg']).enabled, true, 'what got persisted keeps the switch too');
  change({ target: target('zu-syscfg-m', { type: 'checkbox', checked: false, getAttribute: (k) => (k === 'data-sysm' ? 'mem' : null) }) });
  cfg = h.window.__zusageRc.cfg();
  assert.equal(cfg.metrics.memory, false, 'unchecking Memory via its legacy key turns the canonical key off too');
  assert.equal(cfg.metrics.mem, false, 'legacy alias follows');
  assert.equal(cfg.enabled, true, 'master switch still on after the metric edit');
  assert.equal(cfg.metrics.gpu, true, 'other V2 metrics untouched');
  h.window.__zusageDispose();
});

/* MINOR 3：track 插桩只计实跑帧——空闲门早退帧不进样本。
 * 观测开启后：1 个实跑帧（越过空闲门）+ 8 个空闲帧（时钟不动、门内早退）→ plugin 样本
 * 里 track.count === 1；旧的「整函数外壳包装」会把 9 帧全记进来（变异在此变红）。 */
test('perf-observe track mark counts only real-run frames, idle-gated frames are not sampled', () => {
  const h = harness(), cards = h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const now = fakeClock(h, 1000000);
  const frameIn = () => h.window.__zusageSysmon({ cpu: {}, mem: {}, disk: {} });
  frameIn();
  assert.ok(h.window.__zusageRc, 'facade registered');
  h.window.__zusageRc.master(1);
  frameIn();   // zuRcSyncModules → zuPerfStart（internal 观测默认开）
  for (const [n, t] of [...h.timers]) if (!t.interval && t.ms === 0) { h.timers.delete(n); t.fn(); }
  const fireCollect = () => { for (const [n, t] of [...h.timers]) if (!t.interval && t.ms === 5000) { h.timers.delete(n); t.fn(); } };
  now.v += 5000;
  h.runFrame();   // 实跑帧：越过空闲门，几何段执行并打点
  for (let i = 0; i < 8; i++) h.runFrame();   // 时钟不动：每帧都在空闲门早退
  fireCollect();
  const plug = h.window.__zusageRc.sample('performance', 'plugin');
  assert.ok(plug && plug.values && Array.isArray(plug.values.tasks), 'plugin sample published');
  const track = plug.values.tasks.filter((x) => x.name === 'track')[0];
  assert.ok(track, 'track task recorded by the real-run frame');
  assert.equal(track.count, 1, 'idle-gated frames must not enter the sample (whole-function wrap mutation reads 9)');
});

/* v500：资源中心的 dispose 包装恒为链顶，03 分片「链顶是自己才删句柄」的 O8 自删因此失效——由包装复刻
 * 同款自删；__zusageRc 诊断句柄随代际摘除，不把旧代闭包留在 window 上。
 * 2026-11-30 起总开关默认开：观测一启动，perf-observe 的 zuPerfDisposeChain 又包在 rcDispose 之上成为链顶，
 * 它同样要复刻自删（此前没有——默认关时这条路只有手动开过资源中心的用户才走到）。两种链顶各验一遍。 */
test('v500 dispose removes the eight window handles again and drops __zusageRc (chain top: perf wrapper when on, rc wrapper when off)', () => {
  const HANDLES = ['__zusageDispose', '__zusageUpdate', '__zusagePluginUpdate', '__zusagePluginResult', '__zusageGitState',
    '__zusageDeliverTurnText', '__zusageSidWs', '__zusagePaneScopes'];
  for (const [label, ls, topOwner] of [['default on', null, 'zuPerfStop'], ['master off', seededLs(RC_MASTER_OFF_SEED), 'zuRcDispose()']]) {
    const h = ls ? harness(ls) : harness(); h.setPanes(['a']); h.inject(); h.boot();
    h.window.__zusageSysmon({ cpu: {}, mem: {}, disk: {} });
    assert.ok(h.window.__zusageRc, label + ': facade registered before dispose');
    assert.equal(typeof h.window.__zusageDispose, 'function');
    assert.ok(String(h.window.__zusageDispose).indexOf(topOwner) >= 0, label + ': the chain top is the expected wrapper (' + topOwner + ')');
    h.window.__zusageDispose();
    for (const k of HANDLES) assert.equal(h.window[k], undefined, label + ': ' + k + ' removed');
    assert.equal(h.window.__zusageOverlay, false, label);
    assert.equal(h.window.__zusageRc, undefined, label + ': facade removed with its generation');
  }
  /* 第三方仍包在本包装之上时不删句柄——与基线「链顶是自己才删」语义一致 */
  const h2 = harness(); h2.setPanes(['a']); h2.inject(); h2.boot();
  const inner = h2.window.__zusageDispose;
  h2.window.__zusageDispose = function () { inner(); };
  h2.window.__zusageDispose();
  assert.equal(typeof h2.window.__zusageUpdate, 'function', 'handles kept when another wrapper owns the chain top');
});

test('v500 句柄自删清单契约：03 分片 disposeOverlay、资源中心 rcDispose、观测器 zuPerfDisposeChain 三处删同一组 window 句柄', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const want = ['__zusageDispose', '__zusageUpdate', '__zusagePluginUpdate', '__zusagePluginResult', '__zusageGitState', '__zusageDeliverTurnText', '__zusageSidWs', '__zusagePaneScopes'];
  for (const part of ['03-deterministic-turns-and-verbs.js', '05-resmon-zz-boot.js', '05-perf-observe.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', part), 'utf8');
    const m = /delete window\.__zusageDispose;[\s\S]*?delete window\.__zusagePaneScopes;/.exec(src);
    assert.ok(m, part + '：自删块缺失');
    const names = (m[0].match(/delete window\.__zusage[A-Za-z]+/g) || []).map((s) => s.replace('delete window.', ''));
    assert.deepEqual(names, want, part + '：八个句柄逐一删除、顺序一致');
    assert.ok(/window\.__zusageOverlay = false;/.test(src.slice(m.index, m.index + m[0].length + 400)), part + '：同时把 __zusageOverlay 复位');
  }
});

test('v750 instHB 世界存活心跳：boot 记账并清过期键、live 计并发、续期拍重计、dispose 清自键与续期拍', () => {
  const now = Date.now();
  const store = new Map([
    ['zusage3.instHB.8-cafebabe', String(now - 30000)],   // 他世界新鲜心跳
    ['zusage3.instHB.7-deadbeef', String(now - 3600000)], // 过期键，boot 应清
  ]);
  const ls = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
  };
  const h = harness(ls); h.setPanes(['a']); h.inject();
  const d = h.window.__zusageDiag;
  assert.ok(d.instHB && d.instHB.live === 2, 'boot 计自身加 1 个新鲜他世界（过期键不计）');
  assert.equal([...store.keys()].filter(k => k.indexOf('zusage3.instHB.') === 0).length, 2, '只剩本代新键与新鲜他代键，过期键被清');
  const hb = [...h.timers.entries()].find(([, t]) => t.interval && t.ms === 60000);
  assert.ok(hb, '心跳续期拍已登记（60s interval）');
  store.set('zusage3.instHB.8-cafebabe', String(now - 700000));   // 他世界心跳在两拍之间过期
  hb[1].fn();
  assert.equal(h.window.__zusageDiag.instHB.live, 1, '续期拍重计：只剩自己');
  assert.ok(!store.has('zusage3.instHB.7-deadbeef') && !store.has('zusage3.instHB.8-cafebabe'), '续期拍清掉过期键');
  h.window.__zusageDispose();
  assert.equal([...store.keys()].filter(k => k.indexOf('zusage3.instHB.') === 0).length, 0, 'dispose 删除自键');
  assert.equal(h.timers.has(hb[0]), false, 'dispose 清掉心跳续期拍');
});

/* v762（issue #879）：热更新/卸载时，增强历史浮层的 DOM 与它那三个 document/window 级单例关闭监听
 * 必须随代际一起释放——旧代不得再对新一代浮层动作（Escape/外点/窗口失焦），也不留 body 孤儿浮层。 */
test('v762: dispose removes the enhance-history popover and its document-level close listeners', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  const tip = h.body.children.find(e => String(e.className || '').indexOf('zusage-enhance-tip') >= 0);   // 本夹具 Element 无 className 访问器，按类名串找
  assert.ok(tip, '模块级单例浮层在 boot 时创建');
  const count = (el, type) => (el.listeners.get(type) || []).length;
  const keydownBefore = count(h.document, 'keydown');
  const mousedownBefore = count(h.document, 'mousedown');
  const winBlurBefore = count(h.window, 'blur');
  assert.ok(keydownBefore > 0 && mousedownBefore > 0 && winBlurBefore > 0, '关闭契约的三个单例监听已挂');
  h.window.__zusageDispose();
  assert.ok(!h.body.children.includes(tip), '浮层 DOM 已从 body 摘除（不留孤儿浮层）');
  assert.ok(count(h.document, 'keydown') < keydownBefore, 'Escape 监听已摘');
  assert.ok(count(h.document, 'mousedown') < mousedownBefore, '外点监听已摘');
  assert.ok(count(h.window, 'blur') < winBlurBefore, '窗口失焦监听已摘');
});

/* v762：热更新重注入后，旧代的关闭监听不得再动新一代浮层（stale 自卫 + 监听已摘双保险）。 */
test('v762: reinjection leaves exactly one live popover on body (旧代浮层随启动自清摘除)', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.inject(); h.boot();   // 第二代：boot 前的启动自清先跑上一代的 cleanupRateTip
  const tips = h.body.children.filter(e => String(e.className || '').indexOf('zusage-enhance-tip') >= 0);
  assert.equal(tips.length, 1, 'body 上只剩新一代的一个浮层');
  assert.equal(h.window.__zusageGen, 2, '已换代');
});
