'use strict';
/* T029 处理 React 重绘（tasks/T029.md、specs/community.md §3.2「重绘：优先复用 Overlay 更新节拍，
 * 必要时只观察导航局部容器并合并刷新」）：
 * 主路径＝实例 syncUpdate（T027 的 zuCommunityNavSync，幂等：锚点换了就搬、重复恰一个）；观察器＝
 * 条件性补充——仅门控为真且自有节点已挂时建立，观察锚点容器的父层（容器整段被换也能收到）＋容器
 * 本身（条目级增删），绝不 document／body；回调 rAF 合并（一拍 N 次变更一次 sync），回调里只调
 * 幂等 sync；门控翻假／锚点缺席 unmount／实例 dispose 立即 disconnect——未启用社区导航时全文档
 * 零观察器。另落 A01 两条建议：认领路径重绑监听（处理器数组随节点存，归属转移到认领实例闭包）；
 * gen 核对判别用例（在 community-nav-unmount 套件）。
 * 必须举证（卡面）：折叠、切项目、语言切换、销毁重挂均无重复——四类重绘各断言恰一枚、位置正确、
 * 既有条目零增删零换序、无两代并存、点击恰一次；自愈时延数据见 result.md（观察器路径同拍收敛、
 * 卸载级变更回退到 syncUpdate 节拍一拍收敛，全程任一观察点文档内自有节点 ≤1）。
 * 手法照前两张卡：真 05 分片＋12 分片导航块 VM 切片＋mini-dom＋可编程 MutationObserver 桩＋rAF 桩，
 * 零 sleep 零真实定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const NAV05 = readOverlayPart('05-sidebar-community-button.js');
const SHARD12 = readOverlayPart('12-instance-mount-and-boot.js');
const NAV_BLOCK = sliceOverlay('    /* ==================== T027 社区讨论导航挂载', '    /* 3.0 渲染端热更新状态迁移', { file: 'src/overlay/12-instance-mount-and-boot.js' });
const OWN_ATTR = 'data-zusage-community-nav';
const TARGET_ID = 'zcode-token-usage-statusbar/insights';

/* ---- 可编程 MutationObserver 桩：记录构造/observe 目标/disconnect；trigger 模拟一拍变更
 * （disconnect 后 targets 清空→不再触发，与真实 MutationObserver 语义一致） ---- */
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

function makeWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const queries = { q: 0, qa: 0 };
  doc.querySelector = (sel) => { queries.q++; return rootEl.querySelector(sel); };
  doc.querySelectorAll = (sel) => { queries.qa++; return rootEl.querySelectorAll(sel); };
  const openCalls = [];
  const rafQueue = [];
  const win = { __zusageGen: 7 };
  win.__zusagePluginState = ('frame' in opts) ? opts.frame : { community: { sidebarVisible: true, revision: 1 } };
  const sb = {
    window: win,
    document: doc,
    /* T066：未读位持久槽伴生位（生产闭包里是 00 分片的 state；夹具显式持有供用例翻转） */
    state: { communityPref: null, communityUnread: false },
    MY_GEN: 7,
    stale: function () { return sb.__stale === true; },
    __stale: false,
    mobileMode: false,
    lang: 'zh',
    L: function (zh, en) { return sb.lang === 'en' ? en : zh; },
    openCommunity: function (ev) { openCalls.push(ev); },
    openHelpUrl: function (u) { openCalls.push({ __help: u }); },
    zuIcon: function (name, size) { return '<svg data-icon="' + name + '" width="' + (size || 14) + '" height="' + (size || 14) + '"></svg>'; },
    MutationObserver: opts.noObserver ? undefined : makeObserverStub().StubMO,
    requestAnimationFrame: opts.noRaf ? undefined : function (fn) { rafQueue.push(fn); return rafQueue.length; },
    console,
  };
  const obs = opts.noObserver ? null : makeObserverStub();
  if (!opts.noObserver) sb.MutationObserver = obs.StubMO;
  vm.createContext(sb);
  vm.runInContext(NAV05, sb, { filename: '05-sidebar-community-button.js' });
  vm.runInContext(NAV_BLOCK, sb, { filename: '12-instance-mount-and-boot.js#T027-T029' });
  return { doc, rootEl, win, sb, openCalls, queries, rafQueue, obs };
}

function navItem(value) {
  const el = new TEl('button');
  if (value !== undefined) el.setAttribute('data-extension-item', value);
  return el;
}

/* 夹具：rootEl > aside（侧栏根，导航容器的稳定父层） > nav > [i1, anchor, i2] */
function makeSidebar(w) {
  const aside = new TEl('aside');
  const i1 = navItem('other-plugin/insights');
  const anchor = navItem(TARGET_ID);
  const i2 = navItem('other-plugin/context');
  const nav = new TEl('nav');
  nav.appendChild(i1);
  nav.appendChild(anchor);
  nav.appendChild(i2);
  aside.appendChild(nav);
  w.rootEl.appendChild(aside);
  return { aside, nav, i1, anchor, i2 };
}

function ownInDoc(w) { return w.rootEl.querySelectorAll('[' + OWN_ATTR + ']'); }

function sameSequence(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function fire(el, type, ev) {
  const fns = (el.listeners || []).filter((x) => x[0] === type).map((x) => x[1]);
  for (const fn of fns) fn(ev);
  return fns.length;
}

function makeEvent() {
  return { key: null, preventDefaultCalls: 0, stopPropagationCalls: 0, preventDefault() { this.preventDefaultCalls++; }, stopPropagation() { this.stopPropagationCalls++; } };
}

function clickOnce(w, node, tag) {
  const before = w.openCalls.length;
  const ev = makeEvent();
  assert.ok(fire(node, 'click', ev) === 1, tag + ': 恰一个 click 监听（监听不重复）');
  assert.ok(w.openCalls.length === before + 1 && w.openCalls[before] === ev, tag + ': 点击恰一次 openCommunity');
}

/* ==================== 观察器生命周期（条件性） ==================== */

test('T029 生命周期: 门控假零观察器（构造 0）；翻真挂载后恰构造 1、观察目标恰局部容器父子；翻假 disconnect 恰 1；再开重建', () => {
  const w = makeWorld({ frame: { community: { sidebarVisible: false, revision: 0 } } });
  const { aside, nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();   // 门控假：零开销路径
  assert.ok(w.obs.stats.constructed === 0, '门控假时 MutationObserver 构造次数 0，实际 ' + w.obs.stats.constructed);
  assert.ok(ownInDoc(w).length === 0, '门控假不挂');
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 2 } };
  w.sb.zuCommunityNavSync();   // 翻真：挂载并建立观察器
  assert.ok(ownInDoc(w).length === 1, '翻真挂上');
  assert.ok(w.obs.stats.constructed === 1, '翻真后恰构造 1，实际 ' + w.obs.stats.constructed);
  assert.ok(w.obs.stats.observeTargets.length === 2 &&
    w.obs.stats.observeTargets[0] === aside && w.obs.stats.observeTargets[1] === nav,
    '观察目标＝容器的父层＋容器本身（局部，非 document/body）');
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 3 } };
  w.sb.zuCommunityNavSync();   // 翻假：卸载并断开
  assert.ok(w.obs.stats.disconnected === 1, '翻假后 disconnect 恰 1，实际 ' + w.obs.stats.disconnected);
  assert.equal(ownInDoc(w).length, 0, '翻假摘净');
  w.sb.zuCommunityNavSync();   // 持续为假：不再重复断开
  assert.ok(w.obs.stats.disconnected === 1, '持续为假不重复 disconnect');
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 4 } };
  w.sb.zuCommunityNavSync();   // 再开：重建观察器
  assert.ok(ownInDoc(w).length === 1 && w.obs.stats.constructed === 2, '再开重挂并重建观察器（构造 2）');
});

test('T029 生命周期: 锚点缺席（fail-closed unmount）也立即 disconnect；沙箱无 MutationObserver 时零观察器不抛、sync 节拍自愈照常', () => {
  const w = makeWorld();
  const { aside } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  assert.ok(w.obs.stats.constructed === 1, '前置：观察器已建');
  aside.removeChild(aside.children[0]);   // 折叠掉整段导航（锚点缺席）
  w.sb.zuCommunityNavSync();
  assert.ok(w.obs.stats.disconnected === 1 && ownInDoc(w).length === 0, '锚点缺席 unmount 即断开、摘净');
  const w2 = makeWorld({ noObserver: true });
  const { nav, anchor } = makeSidebar(w2);
  assert.doesNotThrow(() => w2.sb.zuCommunityNavSync());
  assert.ok(ownInDoc(w2).length === 1 && anchor.nextSibling === ownInDoc(w2)[0], '无观察器沙箱照常挂载');
  nav.removeChild(anchor);   // 锚点被换走
  const nav2 = new TEl('nav');
  nav2.appendChild(navItem('x/y'));
  w2.rootEl.children[0].appendChild(nav2);
  nav2.appendChild(navItem(TARGET_ID));
  assert.doesNotThrow(() => w2.sb.zuCommunityNavSync(), '无观察器不抛');
  assert.ok(ownInDoc(w2).length === 1, '退化为 sync 节拍自愈照常恰一枚');
});

/* ==================== 回调合并 ==================== */

test('T029 合并: rAF 排队前一拍内多次触发只跑一次 sync；一次 flush 恰一次锚点查询（健康态零写入）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const obsInst = w.obs.instances[0];
  assert.ok(w.rafQueue.length === 0, '前置：无排队');
  obsInst.trigger([{ target: nav }]);   // 第一拍变更
  obsInst.trigger([{ target: nav }]);   // 第二拍变更（flush 前又来）
  obsInst.trigger([{ target: nav }]);   // 第三拍变更
  assert.ok(w.rafQueue.length === 1, '一拍内 N 次变更只排一次 rAF，实际 ' + w.rafQueue.length);
  const q = w.queries.q, qa = w.queries.qa;
  while (w.rafQueue.length) w.rafQueue.shift()();   // flush
  assert.ok(w.queries.qa - qa === 1 && w.queries.q === q, '一次 flush 恰一次 sync（健康态恰一次锚点查询、零额外查询）');
  assert.ok(ownInDoc(w).length === 1, '合并后仍恰一枚');
});

test('T029 合并: 与导航无关的变更不产生回调也不查 DOM（观察目标从不包含 document/body 层）', () => {
  const w = makeWorld();
  makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const q = w.queries.q, qa = w.queries.qa;
  w.rootEl.appendChild(new TEl('div'));   // 文档其它位置变更：观察器未观察该层
  assert.ok(w.rafQueue.length === 0, '无关变更零回调零排队');
  const obsInst = w.obs.instances[0];
  obsInst.trigger([{ target: w.rootEl }]);   // 即便误触发（真实 MutationObserver 不会）：幂等 sync 一次、无写入
  while (w.rafQueue.length) w.rafQueue.shift()();
  assert.ok(w.queries.qa - qa <= 1, '回调里只查一次（幂等 sync，无级联）');
  assert.ok(ownInDoc(w).length === 1 && w.obs.stats.observeTargets.indexOf(w.rootEl) === -1,
    '观察目标集不含 document 根（局部容器观察）');
});

/* ==================== 四类重绘均无重复 ==================== */

test('T029 重绘①折叠/展开: 容器先消失（锚点缺席→unmount 断开）后重现（展开）→ syncUpdate 一拍自愈恰一枚；全程文档内自有节点 ≤1', () => {
  const w = makeWorld();
  const { aside } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  assert.ok(ownInDoc(w).length === 1, '前置：挂载');
  // 折叠：整段导航被摘走（自有节点随之离开文档）
  const oldNav = aside.children[0];
  aside.removeChild(oldNav);
  assert.ok(ownInDoc(w).length === 0, '折叠后文档内 0 枚（旧节点随容器离开，不残留）');
  w.obs.instances[0].trigger([{ target: aside }]);   // aside 层变更被观察到
  while (w.rafQueue.length) w.rafQueue.shift()();
  assert.ok(ownInDoc(w).length === 0, '锚点缺席 fail-closed：保持 0 枚（不挂到别处）');
  assert.ok(w.obs.stats.disconnected >= 1, 'unmount 已断开观察器');
  w.obs.instances[0].trigger([{ target: aside }]);   // 展开前的变更：观察器已断开，不触发
  assert.ok(w.rafQueue.length === 0, '断开后回调不再排队（与真实 MutationObserver 语义一致）');
  // 展开：导航重现（新容器新锚点）
  const nav2 = new TEl('nav');
  const anchor2 = navItem(TARGET_ID);
  nav2.appendChild(navItem('other-plugin/insights'));
  nav2.appendChild(anchor2);
  nav2.appendChild(navItem('other-plugin/context'));
  aside.appendChild(nav2);
  w.sb.zuCommunityNavSync();   // 优先路径：下一次实例 syncUpdate
  const nodes = ownInDoc(w);
  assert.ok(nodes.length === 1, '展开后一拍自愈恰一枚，实际 ' + nodes.length);
  assert.ok(anchor2.nextSibling === nodes[0] && nodes[0].parentNode === nav2, '挂在新锚点之后');
  clickOnce(w, nodes[0], '展开自愈后');
});

test('T029 重绘②切项目: nav 整段重建（aside 保留、新锚点是新节点）→ 观察器同拍收敛，恰一枚挂在新锚点后、宿主条目零扰动、观察器换位重挂', () => {
  const w = makeWorld();
  const { aside, nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const oldNode = ownInDoc(w)[0];
  assert.ok(oldNode, '前置：挂载');
  // 切项目：整段重建
  const nav2 = new TEl('nav');
  const i1b = navItem('other-plugin/insights');
  const anchor2 = navItem(TARGET_ID);
  const i2b = navItem('other-plugin/context');
  nav2.appendChild(i1b);
  nav2.appendChild(anchor2);
  nav2.appendChild(i2b);
  aside.removeChild(nav);
  aside.appendChild(nav2);
  assert.ok(ownInDoc(w).length === 0, '重建瞬间文档内 0 枚（旧节点随旧容器离开，无并存）');
  w.obs.instances[0].trigger([{ target: aside }]);   // aside 层观察到位
  while (w.rafQueue.length) w.rafQueue.shift()();
  const nodes = ownInDoc(w);
  assert.ok(nodes.length === 1, '同拍自愈恰一枚，实际 ' + nodes.length);
  assert.ok(nodes[0].parentNode === nav2 && anchor2.nextSibling === nodes[0],
    '节点挂在新锚点之后（自愈把随旧容器离开的自有节点搬回新容器，insertBefore 移动保留监听与身份）');
  assert.ok(nav2.querySelectorAll('[' + OWN_ATTR + ']').length === 1, '新容器内恰一枚（无两代并存）');
  assert.ok(sameSequence(nav2.children, [i1b, anchor2, nodes[0], i2b]), 'nav.primary 既有条目零增删零换序（只多按钮、位置在新锚点后）');
  assert.ok(i1b.nextSibling === anchor2 && anchor2.nextSibling === nodes[0] && nodes[0].nextSibling === i2b, '位置正确');
  assert.ok(w.obs.stats.constructed === 1, '观察器实例不重建（复用同一观察器）');
  assert.ok(w.obs.stats.disconnected === 1, '容器换位：disconnect 一次后换目标重挂');
  assert.ok(w.obs.stats.observeTargets.indexOf(nav2) >= 0, '新容器已被观察');
  clickOnce(w, nodes[0], '切项目自愈后');
});

test('T029 重绘③语言切换: 条目级替换＋文字变化（容器不变）→ 观察器同拍收敛，同一节点搬家不重建、标签跟随、监听不重复', () => {
  const w = makeWorld();
  const { nav, i1, i2 } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const node = ownInDoc(w)[0];
  const before = w.openCalls.length;
  // 语言切换：insights 条目节点被替换、新节点排在末尾（列表重排）
  const anchor2 = navItem(TARGET_ID);
  nav.removeChild(nav.children[1]);
  nav.appendChild(anchor2);
  assert.ok(ownInDoc(w).length === 1, '重排瞬间仍恰一枚（未管理的节点不被 React 触碰）');
  w.sb.lang = 'en';
  w.obs.instances[0].trigger([{ target: nav }]);   // nav 层观察到位
  while (w.rafQueue.length) w.rafQueue.shift()();
  const nodes = ownInDoc(w);
  assert.ok(nodes.length === 1 && nodes[0] === node, '同一节点搬家（insertBefore 移动，不重建不换身份）');
  assert.ok(anchor2.nextSibling === node, '搬回新锚点之后');
  assert.ok(sameSequence(nav.children, [i1, i2, anchor2, node]), '既有条目相对顺序与宿主重排后一致（我们只插入按钮）');
  assert.equal(node.getAttribute('title'), 'Community', '可访问名跟随语言');
  const ev = makeEvent();
  assert.ok(fire(node, 'click', ev) === 1 && w.openCalls.length === before + 1, '监听随节点存活、点击恰一次（不重复）');
});

test('T029 重绘④销毁重挂: A 挂→B 认领（重绑）→A 销毁节点存活→B 销毁零残留→C 重挂恰一枚（观察器随代重建、无两代并存）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  // A：挂载
  w.sb.zuCommunityNavSync();
  const cacheA = w.sb.zuCmtyNavNode;
  assert.ok(w.sb.zuCmtyNavHolders === 1, 'A 持有 1');
  // B：认领（换入换出缓存模拟第二实例闭包）
  w.sb.zuCmtyNavNode = null;
  w.sb.zuCommunityNavSync();
  const cacheB = w.sb.zuCmtyNavNode;
  assert.ok(cacheB === cacheA && w.sb.zuCmtyNavHolders === 2, 'B 认领同一节点，计数 2');
  // A 销毁（换回 A 缓存）：节点存活恰一枚
  w.sb.zuCmtyNavNode = cacheA;
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 1 && ownInDoc(w).length === 1, 'A 销毁后 B 持有，节点存活恰一枚');
  // B 销毁：末持有者摘除，零残留、观察器断开
  w.sb.zuCmtyNavNode = cacheB;
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 0 && ownInDoc(w).length === 0, 'B 销毁后零残留');
  // C：重挂（新实例闭包）
  w.sb.zuCmtyNavNode = null;
  w.sb.instanceDisposed = false;
  w.sb.__stale = false;
  w.sb.zuCommunityNavSync();
  const nodes = ownInDoc(w);
  assert.ok(nodes.length === 1, 'C 重挂恰一枚，实际 ' + nodes.length);
  assert.ok(nodes[0].parentNode === nav, '挂在导航容器内');
  clickOnce(w, nodes[0], 'C 重挂后');
});

/* ==================== A01 建议①：认领路径重绑监听 ==================== */

test('T029/A01 认领重绑: B 认领即重绑（处理器数组换新、恰 3 只监听无重复、旧处理器摘除）；重绑后稳定不再churn；先挂实例 dispose 后点击仍走通', () => {
  const w = makeWorld();
  makeSidebar(w);
  w.sb.zuCommunityNavSync();   // A 挂载
  const node = ownInDoc(w)[0];
  const boundA = node.zuCmtyNavHandlers;
  const clickA = node.listeners.filter((x) => x[0] === 'click')[0][1];
  assert.ok(boundA && boundA.length === 3, '前置：A 绑定 3 只监听');
  // B 认领
  w.sb.zuCmtyNavNode = null;
  w.sb.zuCommunityNavSync();
  const boundB = node.zuCmtyNavHandlers;
  assert.ok(boundB && boundB !== boundA, '认领即重绑：处理器数组换新（归属转移到认领实例闭包）');
  assert.equal(node.listeners.length, 3, '恰 3 只监听（旧的已摘、无重复叠加）');
  const clickAAfter = node.listeners.filter((x) => x[0] === 'click')[0][1];
  assert.ok(clickAAfter !== clickA, 'click 处理器已换成认领实例的闭包产物');
  // 稳定：B 之后重复 sync 不再 churn（无翻烙饼）
  const clickB = clickAAfter;
  w.sb.zuCommunityNavSync();
  w.sb.zuCommunityNavSync();
  assert.ok(node.listeners.filter((x) => x[0] === 'click')[0][1] === clickB, '重复 sync 监听稳定不换');
  assert.equal(node.listeners.length, 3, '重复 sync 监听数不涨');
  // 先挂实例 A dispose：节点存活（B 持有），点击仍走通（走认领实例闭包的 openCommunity）
  w.sb.zuCmtyNavNode = boundA && node && w.sb.zuCmtyNavNode === null ? boundA : node;   // 换入 A 的缓存（与 B 同一节点）
  w.sb.zuCmtyNavNode = node;
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 1 && ownInDoc(w).length === 1, 'A 销毁后节点存活（B 持有）');
  const ev = makeEvent();
  const before = w.openCalls.length;
  assert.ok(fire(node, 'click', ev) === 1 && w.openCalls.length === before + 1 && w.openCalls[before] === ev,
    '先挂实例 dispose 后点击恰一次、事件对象原样（走存活实例的 openCommunity）');
});

/* ==================== 静态守卫 ==================== */

test('T066 重绘: 未读位为真时锚点重建/搬移/语言切换，圆点随同一节点走、始终恰一枚、在按钮末尾', () => {
  const w = makeWorld();
  const { nav, anchor } = makeSidebar(w);
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();
  const btn = w.sb.zuCmtyNavNode;
  const dotOf = (b) => b.querySelector('[data-zusage-community-nav-dot]');
  assert.ok(dotOf(btn) !== null, '前置：圆点在');
  // React 重建锚点：旧锚移除、新锚入列 → sync 搬移同节点（监听与圆点保留）
  const newAnchor = navItem(TARGET_ID);
  nav.appendChild(newAnchor);
  nav.removeChild(anchor);
  w.sb.zuCommunityNavSync();
  assert.ok(w.sb.zuCmtyNavNode === btn, '搬移不重建节点');
  assert.ok(dotOf(btn) !== null && dotOf(btn).parentNode === btn, '圆点随节点走、恰一枚');
  assert.ok(btn.getAttribute('aria-label').indexOf('有未读动态') >= 0, '搬移后可访问名仍带未读态');
  // 未读位翻假：圆点摘除、可访问名还原（重绘路径同样收敛）
  w.sb.state.communityUnread = false;
  w.sb.zuCommunityNavSync();
  assert.ok(dotOf(btn) === null, '翻假后圆点摘除');
  assert.ok(btn.getAttribute('aria-label').indexOf('有未读动态') < 0, '可访问名还原');
});

test('T029 静态守卫: 块内零定时器/零 document 级监听/零 Fiber/零文本匹配/零 requestHostAction/零裸色；观察器局部受门控保护、observe 恰容器父子两处', () => {
  const banned = [
    'setInterval(', 'setTimeout(',
    'document.addEventListener', 'window.addEventListener',
    '__react', 'contains(', 'includes(', 'innerText', 'textContent', 'nth-child',
    'requestHostAction', 'data-extension-item', 'aria-current', 'aria-pressed', 'z-index',
    'document.body',
  ];
  for (const s of banned) {
    assert.ok(!NAV_BLOCK.includes(s), '导航块（含注释）不得出现 ' + JSON.stringify(s));
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(NAV_BLOCK), '零裸色（注释里 #NNN 也算）');
  assert.ok(!/\b(const |let )/.test(NAV_BLOCK), '块内只用 var');
  assert.equal(NAV_BLOCK.split('MutationObserver').length - 1, 2, 'MutationObserver 恰两处（typeof 守卫＋new）');
  assert.equal(NAV_BLOCK.split('.observe(').length - 1, 2, 'observe 恰两处（容器父层＋容器本身），实际 ' + (NAV_BLOCK.split('.observe(').length - 1));
  assert.ok(NAV_BLOCK.includes('zuCmtyNavObsStop()'), 'unmount/dispose 路径接线断开');
  assert.ok(NAV_BLOCK.indexOf('zuCmtyNavObsEnsure') > 0 && NAV_BLOCK.includes('zuCmtyNavObsEnsure(bar)'), 'Ensure 只在 sync 末尾按容器调用');
  assert.ok(NAV_BLOCK.includes('zuCommunityNavRebind'), '认领重绑路径在块内');
});
