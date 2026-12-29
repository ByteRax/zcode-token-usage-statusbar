'use strict';
/* tests/community-lifecycle.test.cjs —— T030 生命周期与资源基线（Overlay 侧）。
 * 卡面必须举证：①关闭导航（门控假）且从未访问时，相对「没有社区功能」的基线，网络／定时器／
 * 观察器／document·window 级监听／DOM 节点新增计数全为 0（zuCommunityPrefBootOnce 的那次只读
 * market-config-get 单独定性：每代至多一次、槽空才发、坏回包不重试＝非零但非轮询）；
 * ②侧栏偏好开↔关 50 次后 zuCmtyNavHolders===0、观察器三态全空、文档内自有节点 0、
 * nav.primary 零残留、监听与定时器净增 0；再叠加实例 dispose 与热更换代（多实例共享 05 分片
 * 的进程级持有计数，与生产同拓扑：05 每页一份、12 导航块每实例一份）。
 * 手法照 tests/community-nav-rerender.test.cjs：真 05 分片＋12 分片导航块 VM 切片＋mini-dom＋
 * 可编程 MutationObserver 桩＋rAF 桩＋全类目计数桩，零 sleep 零真实定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const NAV05 = readOverlayPart('05-sidebar-community-button.js');
const T025_BLOCK = sliceOverlay('  /* ==================== T025 社区偏好投影', 'catch (eCmtySeed) { }\n  }', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
const NAV_BLOCK = sliceOverlay('    /* ==================== T027 社区讨论导航挂载', '    /* 3.0 渲染端热更新状态迁移', { file: 'src/overlay/12-instance-mount-and-boot.js' });

const OWN_ATTR = 'data-zusage-community-nav';
const GEN_ATTR = 'data-zusage-community-nav-gen';
const TARGET_ID = 'zcode-token-usage-statusbar/insights';

/* ---- 可编程 MutationObserver 桩（与 nav-rerender 同族）：构造/observe 目标/disconnect 全计数，
 * disconnect 后 targets 清空不再触发，与真实语义一致 ---- */
function makeObserverStub() {
  const stats = { constructed: 0, disconnected: 0, observeTargets: [], callbacks: 0 };
  const instances = [];
  class StubMO {
    constructor(cb) { this.cb = cb; this.targets = []; stats.constructed++; instances.push(this); }
    observe(t) { this.targets.push(t); stats.observeTargets.push(t); }
    disconnect() { if (this.targets.length) { stats.disconnected++; this.targets = []; } }
    trigger(records) { if (this.targets.length) { stats.callbacks++; this.cb(records || []); } }
  }
  return { StubMO, stats, instances };
}

/* ---- 全类目足迹计数器：网络四通道、定时器两族、document/window 级监听 ---- */
function makeCounters() {
  return {
    pluginRequest: [],        // [action]（00 分片 seam 唯一网络面；本分片世界只有显式注入才会增长）
    requestHostAction: [],    // [viewId]（09 打开链唯一通道；导航块从不触达）
    fetch: 0, xhr: 0, callTool: 0,   // 视图桥通道：Overlay 侧恒无
    setTimeout: 0, setInterval: 0,   // 导航块/T025 块零定时器；桩只计数不执行
    docListeners: [],         // document 级监听（导航块禁）
    winListeners: [],         // window 级监听（导航块禁）
  };
}

/* ---- 世界：mini-dom＋计数桩＋共享 05 分片上下文（进程级：持有计数与门控所在），
 * makeInstance(gen) 产出一份 12 导航块实例闭包（生产拓扑：每实例一份）。 ---- */
function makeWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const counters = makeCounters();
  const queries = { q: 0, qa: 0 };
  doc.querySelector = (sel) => { queries.q++; return rootEl.querySelector(sel); };
  doc.querySelectorAll = (sel) => { queries.qa++; return rootEl.querySelectorAll(sel); };
  doc.addEventListener = (type) => { counters.docListeners.push(type); };
  const win = { __zusageGen: 7 };
  win.__zusagePluginState = ('frame' in opts) ? opts.frame : { community: { sidebarVisible: true, revision: 1 } };
  win.addEventListener = (type) => { counters.winListeners.push(type); };
  win.pluginRequest = (action) => { counters.pluginRequest.push(action); return 'req-' + counters.pluginRequest.length; };
  win.requestHostAction = (kind, action) => { counters.requestHostAction.push(action); return 'rid-' + counters.requestHostAction.length; };
  const rafQueue = [];
  const rafPush = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  const timerStubs = {
    setTimeout: (fn, ms) => { counters.setTimeout++; return counters.setTimeout; },
    clearTimeout: () => {},
    setInterval: (fn, ms) => { counters.setInterval++; return counters.setInterval; },
    clearInterval: () => {},
  };
  const obs = makeObserverStub();
  const shared = {
    window: win,
    document: doc,
    /* T066：未读位持久槽伴生位——05 分片的 zuCommunityNavUnread 闭包在 shared 求值，读这里的 state；
     * inst 侧同名变量仅供夹具形状对齐，用例翻转 shared.state（生产闭包里两代共享同一 00 分片 state）。 */
    state: { communityPref: null, communityUnread: false },
    MutationObserver: obs.StubMO,
    requestAnimationFrame: rafPush,
    performance: { now: () => 0 },   /* 冻墈权威钟：全 IIFE 渲染端夹具的约定（tests/test_fixture_portability）——heavy() 的对账拍不以墙钟跳拍 */
    setTimeout: timerStubs.setTimeout, clearTimeout: timerStubs.clearTimeout,
    setInterval: timerStubs.setInterval, clearInterval: timerStubs.clearInterval,
    fetch: () => { counters.fetch++; },
    XMLHttpRequest: function () { counters.xhr++; },
    callTool: () => { counters.callTool++; },
    console,
  };
  vm.createContext(shared);
  vm.runInContext(NAV05, shared, { filename: '05-sidebar-community-button.js' });
  const world = {
    doc, rootEl, win, counters, queries, rafQueue, obs, shared,
    instances: [],
    frame: (community) => { win.__zusagePluginState = community === undefined ? win.__zusagePluginState : community; },
    gate: () => shared.zuCommunityNavEnabled(),
    makeInstance: (gen) => {
      const inst = {
        window: win,
        document: doc,
        /* T066：未读位持久槽伴生位（生产闭包里是 00 分片的 state；夹具显式持有供用例翻转） */
        state: { communityPref: null, communityUnread: false },
        MY_GEN: gen === undefined ? 7 : gen,
        stale: function () { return inst.__stale === true; },
        __stale: false,
        instanceDisposed: undefined,
        mobileMode: false,
        lang: 'zh',
        openCalls: [],
        L: function (zh, en) { return inst.lang === 'en' ? en : zh; },
        openCommunity: function (ev) { inst.openCalls.push(ev); },
        openHelpUrl: function () {},
        zuIcon: function (name, size) { return '<svg data-icon="' + name + '" width="' + (size || 14) + '"></svg>'; },
        zuCommunityNavEnabled: shared.zuCommunityNavEnabled,
        zuCommunityNavFindAnchor: shared.zuCommunityNavFindAnchor,
        zuCommunityNavOwn: shared.zuCommunityNavOwn,
        zuCommunityNavHold: shared.zuCommunityNavHold,
        zuCommunityNavRelease: shared.zuCommunityNavRelease,
        zuCommunityNavUnread: shared.zuCommunityNavUnread,
        ZU_COMMUNITY_NAV_ATTR: shared.ZU_COMMUNITY_NAV_ATTR,
        MutationObserver: obs.StubMO,
        requestAnimationFrame: rafPush,
        performance: { now: () => 0 },   /* 冻墈权威钟：全 IIFE 渲染端夹具的约定（tests/test_fixture_portability）——heavy() 的对账拍不以墙钟跳拍 */
        setTimeout: timerStubs.setTimeout, clearTimeout: timerStubs.clearTimeout,
        setInterval: timerStubs.setInterval, clearInterval: timerStubs.clearInterval,
        console,
      };
      vm.createContext(inst);
      vm.runInContext(NAV_BLOCK, inst, { filename: '12-instance-mount-and-boot.js#T027-T029@gen' + (gen === undefined ? 7 : gen) });
      world.instances.push(inst);
      return inst;
    },
  };
  return world;
}

/* 夹具：rootEl > aside > nav > [i1, anchor, i2]（宿主 nav.primary 形态） */
function makeSidebar(w) {
  const aside = new TEl('aside');
  const i1 = new TEl('button'); i1.setAttribute('data-extension-item', 'other-plugin/insights');
  const anchor = new TEl('button'); anchor.setAttribute('data-extension-item', TARGET_ID);
  const i2 = new TEl('button'); i2.setAttribute('data-extension-item', 'other-plugin/context');
  const nav = new TEl('nav');
  nav.appendChild(i1); nav.appendChild(anchor); nav.appendChild(i2);
  aside.appendChild(nav);
  w.rootEl.appendChild(aside);
  return { aside, nav, i1, anchor, i2 };
}

function ownInDoc(w) { return w.rootEl.querySelectorAll('[' + OWN_ATTR + ']'); }
function drainRaf(w) { while (w.rafQueue.length) w.rafQueue.shift()(); }
function zeroFootprint(w, tag) {
  const c = w.counters;
  assert.ok(c.pluginRequest.length === 0, tag + ': pluginRequest 0');
  assert.ok(c.requestHostAction.length === 0, tag + ': requestHostAction 0');
  assert.ok(c.fetch === 0 && c.xhr === 0 && c.callTool === 0, tag + ': fetch/XHR/callTool 0');
  assert.ok(c.setTimeout === 0 && c.setInterval === 0, tag + ': 定时器 0（实际 setTimeout ' + c.setTimeout + ' / setInterval ' + c.setInterval + '）');
  assert.deepEqual(c.docListeners, [], tag + ': document 级监听 0');
  assert.deepEqual(c.winListeners, [], tag + ': window 级监听 0');
  assert.ok(w.obs.stats.constructed === w.obs.stats.disconnected, tag + ': 观察器构造/断开配平');
  assert.ok(w.rafQueue.length === 0, tag + ': rAF 队列排空');
  assert.equal(ownInDoc(w).length, 0, tag + ': 文档内自有节点 0');
}

/* ==================== 举证 A：门控假且未访问＝零足迹 ==================== */

test('T030 零足迹: 门控假（帧无 community 键）从未访问，100 次帧驱动 sync 新增网络/定时器/观察器/监听/DOM 全 0', () => {
  const w = makeWorld({ frame: {} });   // 宿主整帧从不带 community：门控假的现实形态
  const { nav } = makeSidebar(w);
  const baselineChildren = nav.children.length;
  const inst = w.makeInstance(7);
  for (let i = 0; i < 100; i++) inst.zuCommunityNavSync();
  zeroFootprint(w, '门控假×100 sync');
  assert.equal(nav.children.length, baselineChildren, 'nav.primary 条目零增删');
  assert.ok(w.shared.zuCmtyNavHolders === 0, '持有计数 0');
  assert.ok(w.queries.qa === 0 && w.queries.q === 0, '门控假零 DOM 查询（锚点查询不发生），实际 qa=' + w.queries.qa);
  assert.ok(inst.zuCmtyNavNode === null && inst.zuCmtyNavObserver === null && inst.zuCmtyNavObsBar === null && inst.zuCmtyNavObsQueued === 0,
    '实例侧缓存与观察器三态全空');
  // 折叠掉导航再 sync（锚点缺席路径）同样零足迹
  w.rootEl.children[0].removeChild(nav);
  for (let i = 0; i < 50; i++) inst.zuCommunityNavSync();
  zeroFootprint(w, '门控假＋锚点缺席×50 sync');
});

test('T030 零足迹: 未访问时无任何入口会构造观察器/定时器/监听——模块加载本身即零副作用', () => {
  const w = makeWorld({ frame: {} });
  makeSidebar(w);
  w.makeInstance(7);   // 仅求值导航块（实例创建）
  assert.ok(w.obs.stats.constructed === 0, '模块加载零观察器，实际 ' + w.obs.stats.constructed);
  assert.ok(w.counters.setTimeout === 0 && w.counters.setInterval === 0, '模块加载零定时器');
  assert.ok(w.counters.docListeners.length === 0 && w.counters.winListeners.length === 0, '模块加载零 document/window 级监听');
  assert.ok(w.counters.pluginRequest.length === 0 && w.counters.requestHostAction.length === 0, '模块加载零网络');
  assert.ok(w.rafQueue.length === 0, '模块加载零 rAF 排队');
});

/* ==================== zuCommunityPrefBootOnce 定性：启动只读一次（非零、非轮询） ==================== */

test('T030 启动只读定性: 槽空时 bootOnce 恰发一次 market-config-get（只读），坏回包不重试；槽非空 0 次；除这一次外其余足迹仍全 0', () => {
  const ctx = {
    state: { communityPref: null },
    instances: [],
    window: {},
    stale: function () { return false; },
    pluginRequest: function (action, extra, done) { reqs.push({ action, done }); return 'cfg-' + reqs.length; },
  };
  const reqs = [];
  ctx.pluginRequest = function (action, extra, done) { reqs.push({ action, done }); return 'cfg-' + reqs.length; };
  vm.createContext(ctx);
  vm.runInContext(T025_BLOCK + '\n' + NAV05, ctx, { filename: '00#T025 + 05' });
  ctx.zuCommunityPrefBootOnce();
  ctx.zuCommunityPrefBootOnce();   // 第二实例就绪：每代至多一次
  assert.equal(reqs.length, 1, '槽空时恰一次启动只读，实际 ' + reqs.length);
  assert.equal(reqs[0].action, 'market-config-get', '动作恰为 market-config-get（只读，无写）');
  reqs[0].done({ ok: false, error: 'unknown action: market-config-get' });   // 旧主进程坏回包
  ctx.zuCommunityPrefBootOnce();
  assert.equal(reqs.length, 1, '坏回包不重试（仍恰 1 次）＝非轮询');
  // 槽非空（热更换代种子在模块求值时先落）：启动只读直接跳过
  const reqs2 = [];
  const ctx2 = { state: { communityPref: null }, instances: [], stale: () => false, pluginRequest: () => { reqs2.push(1); } };
  ctx2.window = { __zusagePluginState: { community: { sidebarVisible: false, revision: 3 } } };   // 种子先于块求值在位
  vm.createContext(ctx2);
  vm.runInContext(T025_BLOCK, ctx2, { filename: '00#T025' });
  ctx2.zuCommunityPrefBootOnce();
  assert.equal(reqs2.length, 0, '槽非空时启动只读 0 次');
  // 该只读之外：无定时器、无监听、无观察器
  assert.ok(!T025_BLOCK.includes('setTimeout(') && !T025_BLOCK.includes('setInterval('), 'T025 块零定时器（静态）');
});

/* ==================== 举证 B：50 次开关归零 ==================== */

test('T030 50 次开关归零: 开↔关 50 轮后 holders===0、观察器三态全空、构造/断开配平 50、节点/监听/定时器/rAF 零残留', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const baselineChildren = nav.children.length;
  const inst = w.makeInstance(7);
  let maxHolders = 0;
  for (let i = 1; i <= 50; i++) {
    w.frame({ community: { sidebarVisible: true, revision: i * 2 - 1 } });
    inst.zuCommunityNavSync();   // 开（T025 槽变化→实例 syncUpdate 必经）
    assert.ok(w.shared.zuCmtyNavHolders === 1, '第 ' + i + ' 轮开启恰持有 1');
    if (i % 10 === 0) {   // 周期性重绘信号：观察器触发→rAF 合并→下一拍收敛
      w.obs.instances[w.obs.instances.length - 1].trigger([{ target: nav.parentElement }]);
      assert.ok(w.rafQueue.length === 1, '第 ' + i + ' 轮变更恰排一次 rAF');
      drainRaf(w);
      assert.ok(ownInDoc(w).length === 1, '合并回调后恰一枚（幂等收敛）');
    }
    w.frame({ community: { sidebarVisible: false, revision: i * 2 } });
    inst.zuCommunityNavSync();   // 关
    maxHolders = Math.max(maxHolders, w.shared.zuCmtyNavHolders);
    assert.ok(w.shared.zuCmtyNavHolders === 0, '第 ' + i + ' 轮关闭即归 0');
  }
  drainRaf(w);
  assert.ok(maxHolders <= 1, '全程持有计数峰值 ≤1（无累积），实际 ' + maxHolders);
  assert.ok(w.shared.zuCmtyNavHolders === 0, '50 次开关后持有计数 0');
  assert.ok(inst.zuCmtyNavNode === null, '实例缓存终态 null');
  assert.ok(inst.zuCmtyNavObserver === null && inst.zuCmtyNavObsBar === null && inst.zuCmtyNavObsQueued === 0, '观察器三态全空');
  assert.equal(w.obs.stats.constructed, 50, '观察器构造恰 50（每开一轮一次），实际 ' + w.obs.stats.constructed);
  assert.equal(w.obs.stats.disconnected, 50, '观察器断开恰 50（每关一轮一次），实际 ' + w.obs.stats.disconnected);
  assert.equal(ownInDoc(w).length, 0, '文档内自有节点 0');
  assert.equal(nav.children.length, baselineChildren, 'nav.primary 零残留（条目数不变）');
  for (const child of nav.children) assert.ok(child.getAttribute(OWN_ATTR) === null, '宿主条目零属性残留');
  zeroFootprint(w, '50 次开关终态');
});

test('T030 50 次开关叠加 dispose／热更换代: 多实例共享进程级计数，每步配平；旧代残留被新一代 sweep、终态全 0', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  // A（gen 7）挂载
  const A = w.makeInstance(7);
  A.zuCommunityNavSync();
  assert.ok(w.shared.zuCmtyNavHolders === 1 && ownInDoc(w).length === 1, 'A 挂载持有 1');
  // 同代 B 认领同一节点（每实例各持一只观察器——重复观察、回调幂等）
  const B = w.makeInstance(7);
  B.zuCommunityNavSync();
  assert.ok(w.shared.zuCmtyNavHolders === 2, 'B 认领后计数 2');
  assert.equal(ownInDoc(w).length, 1, '同代多实例恰一枚节点');
  assert.equal(w.obs.stats.constructed, 2, '每实例各一只观察器（构造 2）');
  // 热更换代：C（gen 8）首拍 sweep 旧代残留并重建
  const C = w.makeInstance(8);
  C.zuCommunityNavSync();
  assert.ok(w.shared.zuCmtyNavHolders === 3, 'C 重建后计数 3（A1+B1+C1）');
  const nodes = ownInDoc(w);
  assert.equal(nodes.length, 1, '换代后文档内恰一枚（gen-7 残留被 sweep，无两代并存）');
  assert.equal(nodes[0].getAttribute(GEN_ATTR), '8', '在档节点是新代（gen 8）');
  // 旧代 A、B 依次 dispose：计数随旧代收敛，节点不误伤
  A.instanceDisposed = true; A.zuCommunityNavDispose();
  assert.ok(w.shared.zuCmtyNavHolders === 2 && ownInDoc(w).length === 1, 'A dispose 后计数 2、新代节点存活');
  B.instanceDisposed = true; B.zuCommunityNavDispose();
  assert.ok(w.shared.zuCmtyNavHolders === 1 && ownInDoc(w).length === 1, 'B dispose 后计数 1、新代节点存活');
  // 末持有者 C dispose：归 0、摘本代节点；dispose 后迟到的 rAF 合并回调不再挂回（instanceDisposed 守卫）
  C.zuCmtyNavObsFire();   // dispose 前排一个合并回调
  C.instanceDisposed = true; C.zuCommunityNavDispose();
  assert.ok(w.shared.zuCmtyNavHolders === 0, 'C dispose 后计数 0');
  assert.equal(ownInDoc(w).length, 0, '零残留');
  drainRaf(w);
  assert.equal(ownInDoc(w).length, 0, 'dispose 后迟到的观察器回调不再挂回节点');
  assert.ok(w.obs.stats.constructed === w.obs.stats.disconnected, '观察器构造/断开配平（' + w.obs.stats.constructed + '/' + w.obs.stats.disconnected + '）');
  assert.ok(C.zuCmtyNavObserver === null && C.zuCmtyNavObsBar === null && C.zuCmtyNavObsQueued === 0, 'C 观察器三态全空');
  assert.equal(nav.children.length, 3, 'nav.primary 零增删');
  zeroFootprint(w, '多实例＋热更换代终态');
});

test('T030 rAF 竞态: 排队的合并回调到达前门控翻假——flush 后不挂回、queued 复位、disconnect 恰一次', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const inst = w.makeInstance(7);
  inst.zuCommunityNavSync();   // 挂载＋观察器
  assert.ok(w.obs.stats.constructed === 1, '前置：观察器已建');
  w.obs.instances[0].trigger([{ target: nav }]);   // 变更排队
  assert.ok(w.rafQueue.length === 1 && inst.zuCmtyNavObsQueued === 1, '排队中 queued=1');
  w.frame({ community: { sidebarVisible: false, revision: 9 } });
  inst.zuCommunityNavSync();   // 翻假：unmount＋断开
  assert.ok(w.obs.stats.disconnected === 1, '翻假即断开');
  drainRaf(w);   // 迟到的合并回调：sync 幂等早退（门控假）
  assert.ok(inst.zuCmtyNavObsQueued === 0, 'queued 复位 0（无滞留旗标）');
  assert.equal(ownInDoc(w).length, 0, '不挂回');
  assert.ok(inst.zuCmtyNavObserver === null && inst.zuCmtyNavObsBar === null, '观察器引用清空');
  w.frame({ community: { sidebarVisible: true, revision: 10 } });
  inst.zuCommunityNavSync();   // 再开：重建观察器照常
  assert.ok(ownInDoc(w).length === 1 && w.obs.stats.constructed === 2, '再开重建（构造 2）');
  drainRaf(w);
});

/* ==================== T066 未读位翻转曲线 ==================== */

test('T066 50 次未读翻转: 圆点随未读位挂摘 50 轮，按钮节点身份稳定、终态零残留、资源曲线与基线相同（无新增网络/定时器/观察器增量）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const inst = w.makeInstance(7);
  const obsBaseline = w.obs.stats.constructed;
  inst.zuCommunityNavSync();   // 挂载（未读位假）
  const btn = ownInDoc(w)[0];
  assert.ok(btn, '前置：已挂载');
  for (let i = 1; i <= 50; i++) {
    w.shared.state.communityUnread = true;
    inst.zuCommunityNavSync();
    assert.ok(btn.querySelectorAll('[data-zusage-community-nav-dot]').length === 1, '第 ' + i + ' 轮开：恰一枚圆点');
    assert.ok(w.shared.zuCmtyNavHolders === 1, '未读翻转不动持有计数');
    w.shared.state.communityUnread = false;
    inst.zuCommunityNavSync();
    assert.ok(btn.querySelectorAll('[data-zusage-community-nav-dot]').length === 0, '第 ' + i + ' 轮关：圆点摘除');
  }
  assert.ok(ownInDoc(w).length === 1 && ownInDoc(w)[0] === btn, '50 轮后按钮节点身份不变（圆点不触碰节点生命周期）');
  assert.equal(nav.children.length, 4, 'nav.primary 零增删（3 条目＋1 自有按钮）');
  assert.equal(w.obs.stats.constructed, obsBaseline + 1, '未读翻转零新增观察器（仍挂载期那一只）');
  zeroFootprintTimersAndNet(w, '50 次未读翻转终态');
});

/* 未读翻转的终态断言只看网络/定时器/监听/DOM/观察器配平（圆点已摘、按钮仍在场＝ownInDoc 为 1 是预期）。 */
function zeroFootprintTimersAndNet(w, tag) {
  const c = w.counters;
  assert.ok(c.pluginRequest.length === 0, tag + ': pluginRequest 0');
  assert.ok(c.requestHostAction.length === 0, tag + ': requestHostAction 0');
  assert.ok(c.fetch === 0 && c.xhr === 0 && c.callTool === 0, tag + ': fetch/XHR/callTool 0');
  assert.ok(c.setTimeout === 0 && c.setInterval === 0, tag + ': 定时器 0');
  assert.deepEqual(c.docListeners, [], tag + ': document 级监听 0');
  assert.deepEqual(c.winListeners, [], tag + ': window 级监听 0');
  assert.ok(w.obs.stats.constructed === w.obs.stats.disconnected + 1, tag + ': 观察器恰一只在挂（挂载期那只，未读翻转不动）');
  assert.ok(w.rafQueue.length === 0, tag + ': rAF 队列排空');
}

/* ==================== 静态守卫（网络与轮询面，覆盖 05/12 导航块与 T025 块） ==================== */

test('T030 静态守卫: 导航块与 05 分片零网络通道/零定时器/零 document·window 监听/零 Fiber/零文本匹配', () => {
  const banned = [
    'setInterval(', 'setTimeout(', 'clearInterval(', 'clearTimeout(',
    'requestHostAction', 'pluginRequest', 'callTool', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource',
    'document.addEventListener', 'window.addEventListener', 'document.body',
    '__react', 'contains(', 'innerText', 'textContent', 'nth-child',
  ];
  for (const s of banned) {
    assert.ok(!NAV_BLOCK.includes(s), '导航块不得出现 ' + JSON.stringify(s));
    assert.ok(!NAV05.includes(s), '05 分片不得出现 ' + JSON.stringify(s));
  }
  for (const s of ['setInterval(', 'setTimeout(', 'document.addEventListener', 'window.addEventListener', 'MutationObserver', 'localStorage']) {
    assert.ok(!T025_BLOCK.includes(s), 'T025 块不得出现 ' + JSON.stringify(s));
  }
  // 唯一合法的网络字面量：T025 启动只读的 pluginRequest 调用（恰一次、只读动作）
  assert.equal(T025_BLOCK.split('pluginRequest(').length - 1, 1, 'T025 块恰一次 pluginRequest（启动只读）');
  assert.ok(T025_BLOCK.includes('"market-config-get"'), '动作恰为 market-config-get');
  assert.ok(NAV_BLOCK.indexOf('zuCmtyNavObsStop()') > 0 && NAV_BLOCK.includes('zuCmtyNavObsEnsure(bar)'), '观察器断开/建立接线在场（T029 既有）');
});
