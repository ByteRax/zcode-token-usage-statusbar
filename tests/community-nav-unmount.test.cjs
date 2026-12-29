'use strict';
/* T028 卸载导航（tasks/T028.md、specs/community.md §3.2「关闭、销毁、热更新时移除自有节点与监听」）：
 * 在 T027 的 zuCommunityNavUnmount／实例缓存 zuCmtyNavNode 之上补齐三条卸载路径——
 * ①关开关（门控翻假）：sync 内 Unmount，末持有者先到先摘，零 DOM 查询；
 * ②销毁（实例 dispose）：引用计数（05 分片 zuCommunityNavHold/Release）归 0 的最后一个持有者摘
 *   本代节点——其余实例先销毁时节点存活、恰一个仍可点；单实例销毁零残留；
 * ③热更新（换代）：旧代 stale／instanceDisposed 双守卫不再对账（迟到 sync 挂不回去），新代 sweep
 *   旧代残留重建恰一个；旧代 dispose 的摘除核对代际，不误伤新一代节点。
 * 必须举证（卡面）：无残留占位（nav.primary 子节点集合前后逐元素一致、宿主条目零属性写入）、
 * 原 insights 不变（节点/属性/nextSibling 卸载后恢复挂载前状态）、当前社区可继续使用（卸载后
 * openCommunity 照常恰一次，零第二通道；再开开关重新挂上恰一个可点）。
 * 多实例口径（本任务裁定并写入 result.md）：节点是文档级单例、引用计数，最后一个持有者 dispose
 * 才摘；任一实例 dispose 后其余实例仍恰一个节点且仍可点。
 * 手法照 tests/community-nav-mount.test.cjs：真 05 分片（含 T028 Hold/Release）＋12 分片
 * T027/T028 块 VM 切片＋mini-dom＋计数桩，零 sleep 零定时器。双实例用「换入换出实例缓存」模拟：
 * 同代多实例共享同一 DOM 节点，各实例闭包缓存值相等， Acting 前把 sb.zuCmtyNavNode 换成目标实例的
 * 缓存、动作后存回——与真实双闭包语义等价（计数在 05 分片进程级变量，天然共享）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const NAV05 = readOverlayPart('05-sidebar-community-button.js');
const SHARD12 = readOverlayPart('12-instance-mount-and-boot.js');
const NAV_BLOCK = sliceOverlay('    /* ==================== T027 社区讨论导航挂载', '    /* 3.0 渲染端热更新状态迁移', { file: 'src/overlay/12-instance-mount-and-boot.js' });
const OWN_ATTR = 'data-zusage-community-nav';
const GEN_ATTR = 'data-zusage-community-nav-gen';
const TARGET_ID = 'zcode-token-usage-statusbar/insights';

function makeWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const queries = { q: 0, qa: 0 };
  doc.querySelector = (sel) => { queries.q++; return rootEl.querySelector(sel); };
  doc.querySelectorAll = (sel) => { queries.qa++; return rootEl.querySelectorAll(sel); };
  const openCalls = [];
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
    console,
  };
  vm.createContext(sb);
  vm.runInContext(NAV05, sb, { filename: '05-sidebar-community-button.js' });
  vm.runInContext(NAV_BLOCK, sb, { filename: '12-instance-mount-and-boot.js#T027-T028' });
  return { doc, rootEl, win, sb, openCalls, queries };
}

function navItem(value) {
  const el = new TEl('button');
  if (value !== undefined) el.setAttribute('data-extension-item', value);
  return el;
}

/* 夹具侧栏：nav > [i1, anchor, i2]（锚点前后都有既有条目，换序/增删都能测出） */
function makeSidebar(w) {
  const i1 = navItem('other-plugin/insights');
  const anchor = navItem(TARGET_ID);
  const i2 = navItem('other-plugin/context');
  const nav = new TEl('nav');
  nav.appendChild(i1);
  nav.appendChild(anchor);
  nav.appendChild(i2);
  w.rootEl.appendChild(nav);
  return { nav, i1, anchor, i2 };
}

function ownNodes(w) { return w.rootEl.querySelectorAll('[' + OWN_ATTR + ']'); }

function childrenSnapshot(el) { return el.childNodes.slice(); }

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

/* ==================== ①关开关（门控翻假） ==================== */

test('T028 关开关: 更高 revision false → 摘除、自有标记全文档零命中、nav 子节点集合恢复挂载前（无占位/空容器/注释节点）、宿主条目零属性写入', () => {
  const w = makeWorld();
  const { nav, anchor } = makeSidebar(w);
  const before = childrenSnapshot(nav);
  const anchorAttrs = anchor.attrs.map((a) => [a[0], a[1]]);
  const anchorAttrSets = anchor.attrSets, navAttrSets = nav.attrSets;
  w.sb.zuCommunityNavSync();   // 挂载
  assert.ok(ownNodes(w).length === 1, '前置：已挂载');
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };   // 用户关开关
  w.sb.zuCommunityNavSync();
  assert.equal(ownNodes(w).length, 0, '自有标记全文档零命中');
  assert.ok(sameSequence(before, childrenSnapshot(nav)), 'nav 子节点集合与挂载前逐元素一致（无占位/空容器/注释节点/换序）');
  assert.deepEqual(anchor.attrs, anchorAttrs, '锚点属性逐字未动');
  assert.ok(anchor.attrSets === anchorAttrSets && nav.attrSets === navAttrSets, '宿主元素零属性写入');
  assert.ok(w.sb.zuCmtyNavHolders === 0, '持有计数归 0，实际 ' + w.sb.zuCmtyNavHolders);
});

test('T028 关开关后再 sync: 持续零 DOM 查询（卸载后 syncUpdate 路径无本模块开销）', () => {
  const w = makeWorld();
  makeSidebar(w);
  w.sb.zuCommunityNavSync();
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();
  const q = w.queries.q, qa = w.queries.qa;
  for (let i = 0; i < 10; i++) w.sb.zuCommunityNavSync();
  assert.ok(w.queries.q === q && w.queries.qa === qa, '门控假持续零查询（增量 0）');
});

/* ==================== ②销毁（实例 dispose） ==================== */

test('T028 销毁: 单实例 dispose 后零残留（节点摘除、计数归 0、nav 恢复原样）；已销毁实例的迟到 sync 零查询零动作', () => {
  const w = makeWorld();
  const { nav, anchor } = makeSidebar(w);
  const before = childrenSnapshot(nav);
  w.sb.zuCommunityNavSync();
  assert.ok(ownNodes(w).length === 1, '前置：已挂载');
  w.sb.zuCommunityNavDispose();   // 实例 dispose() 经接线调用
  assert.equal(ownNodes(w).length, 0, '销毁后自有标记全文档零命中');
  assert.ok(sameSequence(before, childrenSnapshot(nav)), 'nav 恢复挂载前原样');
  assert.ok(w.sb.zuCmtyNavHolders === 0, '持有计数归 0');
  assert.ok(w.sb.zuCmtyNavNode === null, '实例缓存清掉');
  // 已销毁实例的迟到 sync（instances 数组不摘除，帧推送仍会调到）：不得再查询、不得再挂回
  const q = w.queries.q, qa = w.queries.qa;
  w.sb.instanceDisposed = true;
  w.sb.zuCommunityNavSync();
  assert.ok(w.queries.q === q && w.queries.qa === qa, 'instanceDisposed 守卫：零 DOM 查询');
  assert.equal(ownNodes(w).length, 0, '迟到 sync 不挂回');
});

test('T028 销毁: 双实例 A dispose → 节点存活恰一个仍可点；B 再 dispose → 零残留（引用计数，末持有者摘）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const before = childrenSnapshot(nav);
  // 实例 A：挂载（缓存 A）
  w.sb.zuCommunityNavSync();
  const node = ownNodes(w)[0];
  const cacheA = w.sb.zuCmtyNavNode;
  assert.ok(cacheA === node && w.sb.zuCmtyNavHolders === 1, 'A 持有 1');
  // 实例 B：换入空缓存 → sync 认领同一节点（缓存 B＝同一节点）
  w.sb.zuCmtyNavNode = null;
  w.sb.zuCommunityNavSync();
  const cacheB = w.sb.zuCmtyNavNode;
  assert.ok(cacheB === node && w.sb.zuCmtyNavHolders === 2, 'B 认领不重建，计数 2');
  // A 销毁：换回 A 的缓存后 dispose
  w.sb.zuCmtyNavNode = cacheA;
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 1, 'A 释放后计数 1');
  assert.ok(ownNodes(w).length === 1 && ownNodes(w)[0] === node, '节点存活、恰一个（B 还在用）');
  const ev = makeEvent();
  assert.ok(fire(node, 'click', ev) === 1 && w.openCalls.length === 1, 'B 存活期间节点仍可点（openCommunity 恰一次）');
  // B 销毁：换入 B 缓存后 dispose——末持有者摘除
  w.sb.zuCmtyNavNode = cacheB;
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 0, '末持有者释放后计数 0');
  assert.equal(ownNodes(w).length, 0, '零残留');
  assert.ok(sameSequence(before, childrenSnapshot(nav)), 'nav 恢复挂载前原样');
});

test('T028 销毁: dispose 摘除只认本代节点——缓存指向新一代节点（换代后旧代迟销毁）不误伤', () => {
  const w = makeWorld();
  makeSidebar(w);
  w.sb.zuCommunityNavSync();   // 本代（gen 7）节点
  const oldNode = ownNodes(w)[0];
  // 模拟新一代已 sweep 旧节点并重建 gen 8 节点：旧实例缓存仍指向已被摘除的旧节点
  w.sb.MY_GEN = 8;
  w.win.__zusageGen = 8;
  w.sb.zuCmtyNavNode = null;
  w.sb.__stale = false;
  w.sb.zuCommunityNavSync();
  const newNode = ownNodes(w)[0];
  assert.ok(newNode && newNode !== oldNode && newNode.getAttribute(GEN_ATTR) === '8', '前置：新一代节点已挂');
  // 旧代实例（MY_GEN 仍当 7 用旧缓存）迟到的 dispose：绝不能摘掉新一代节点
  w.sb.MY_GEN = 7;
  w.sb.zuCmtyNavNode = oldNode;
  w.sb.zuCommunityNavDispose();
  assert.ok(ownNodes(w).length === 1 && ownNodes(w)[0] === newNode, '新一代节点未被误伤');
});

test('T028 销毁: 旧代缓存节点已被新一代 sweep（已脱离文档）→ dispose 不抛、计数收敛、无动作', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const oldNode = ownNodes(w)[0];
  nav.removeChild(oldNode);   // 模拟新一代 sweep 已把旧代节点摘走
  w.sb.zuCommunityNavDispose();   // 旧代最后持有者迟到销毁
  assert.ok(w.sb.zuCmtyNavHolders === 0, '计数收敛归 0');
  assert.ok(ownNodes(w).length === 0, '文档零自有节点');
});

/* ==================== ③热更新（换代） ==================== */

test('T028 热更新: 新一代 sweep 旧残留重建恰一个；旧代 stale 的迟到 sync 不再把节点挂回去', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const before = childrenSnapshot(nav);
  w.sb.zuCommunityNavSync();   // 旧代（gen 7）挂载
  const oldNode = ownNodes(w)[0];
  // 热重载：新一代（gen 8）实例——新闭包缓存为空、不 stale
  w.sb.MY_GEN = 8;
  w.win.__zusageGen = 8;
  w.sb.__stale = false;
  w.sb.instanceDisposed = false;
  w.sb.zuCmtyNavNode = null;
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '换代后恰一个，实际 ' + nodes.length);
  assert.ok(nodes[0] !== oldNode && nodes[0].getAttribute(GEN_ATTR) === '8', '旧残留被摘、新代节点重建');
  // 旧代实例迟到的 sync：stale 守卫直接返回，不查询、不重建、不搬移
  const after8 = childrenSnapshot(nav);
  const q = w.queries.q, qa = w.queries.qa;
  w.sb.MY_GEN = 7;
  w.sb.__stale = true;
  w.sb.zuCmtyNavNode = oldNode;   // 旧代缓存指向已被摘除的旧节点
  w.sb.zuCommunityNavSync();
  assert.ok(w.queries.q === q && w.queries.qa === qa, '旧代迟到 sync 零查询');
  assert.ok(sameSequence(after8, childrenSnapshot(nav)), 'DOM 零变化（不挂回、不第二枚）');
  assert.equal(ownNodes(w).length, 1, '仍恰新一代一枚');
});

/* ==================== 卡面三项举证 ==================== */

/* ==================== T066 未读小圆点的卸载口径 ==================== */

const DOT_ATTR = 'data-zusage-community-nav-dot';

test('T066 圆点随节点消亡: 门控翻假卸载→圆点随按钮消失；dispose→同；重挂后未读位仍在则圆点重建恰一枚', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  const before = childrenSnapshot(nav);   // 挂载前基线
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  assert.ok(btn.querySelector('[' + DOT_ATTR + ']') !== null, '前置：圆点在按钮里');
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();   // 门控翻假：按钮连圆点一起摘
  assert.equal(ownNodes(w).length, 0, '按钮摘除');
  assert.ok(w.rootEl.querySelectorAll('[' + DOT_ATTR + ']').length === 0, '圆点随节点消失（无孤儿圆点）');
  assert.ok(sameSequence(before, childrenSnapshot(nav)), 'nav 恢复原样');
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 3 } };
  w.sb.zuCommunityNavSync();   // 重挂（未读位仍真）
  const btn2 = ownNodes(w)[0];
  assert.ok(btn2 && btn2 !== btn && btn2.querySelector('[' + DOT_ATTR + ']') !== null, '重挂后圆点重建恰一枚');
  w.sb.zuCommunityNavDispose();   // dispose：末持有者摘本代节点
  assert.equal(ownNodes(w).length, 0, 'dispose 后按钮摘除');
  assert.ok(w.rootEl.querySelectorAll('[' + DOT_ATTR + ']').length === 0, 'dispose 后圆点零残留');
});

test('T028 insights 不变: 挂载→卸载全周期，锚点节点同一、属性同一、nextSibling 恢复挂载前关系', () => {
  const w = makeWorld();
  const { nav, anchor, i2 } = makeSidebar(w);
  const anchorAttrs = anchor.attrs.map((a) => [a[0], a[1]]);
  const anchorBefore = anchor;
  const preNext = anchor.nextSibling;
  assert.ok(preNext === i2, '前置：锚点 nextSibling 是既有条目 i2');
  w.sb.zuCommunityNavSync();   // 挂载（锚点 nextSibling 变为按钮）
  assert.ok(anchor.nextSibling !== preNext, '挂载后按钮插在锚点后');
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();   // 关开关卸载
  assert.ok(anchor === anchorBefore, '锚点节点同一');
  assert.deepEqual(anchor.attrs, anchorAttrs, '锚点属性同一');
  assert.ok(anchor.nextSibling === preNext && anchor.nextSibling === i2, 'nextSibling 恢复挂载前关系');
  assert.ok(sameSequence(childrenSnapshot(nav), [nav.childNodes[0], anchor, i2]), 'nav 结构与初始一致');
});

test('T028 社区可继续使用: 卸载后设置底栏入口走 openCommunity 恰一次（同 T021 在途表、零第二通道）；再开开关 → 重新挂上恰一个可点', () => {
  const w = makeWorld();
  const { anchor } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();
  assert.equal(ownNodes(w).length, 0, '前置：入口已卸载');
  // 用户点设置底栏「社区讨论」：走同一个 openCommunity 函数对象（在途表/合并窗全共用，无第二请求通道）
  const ev = makeEvent();
  w.sb.openCommunity(ev);
  assert.ok(w.openCalls.length === 1 && w.openCalls[0] === ev, 'openCommunity 恰一次、事件对象原样');
  // 再开开关（更高 revision true）→ 重新挂上恰一个、可点
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 3 } };
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1 && anchor.nextSibling === nodes[0], '重新挂上恰一个、仍在锚点后');
  const ev2 = makeEvent();
  assert.ok(fire(nodes[0], 'click', ev2) === 1, '新节点可点');
  assert.ok(w.openCalls.length === 2 && w.openCalls[1] === ev2, '点击走 openCommunity');
});

/* ==================== 引用计数与监听资源 ==================== */

test('T028 计数平衡: 挂载/卸载/孤儿重建全周期计数不涨不欠（宿主 wipe 自愈后仍恰一枚、计数 1）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  assert.ok(w.sb.zuCmtyNavHolders === 1, '挂载持有 1');
  w.sb.zuCommunityNavSync();
  w.sb.zuCommunityNavSync();
  assert.ok(w.sb.zuCmtyNavHolders === 1, '重复 sync 不涨');
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();
  assert.ok(w.sb.zuCmtyNavHolders === 0, '关开关释放 0');
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 3 } };
  w.sb.zuCommunityNavSync();
  assert.ok(w.sb.zuCmtyNavHolders === 1, '重开再持有 1');
  // 宿主 wipe（React 重建容器把节点带走）：孤儿检测释放并重建，计数不涨
  const wiped = ownNodes(w)[0];
  nav.removeChild(wiped);
  w.sb.zuCommunityNavSync();
  const reborn = ownNodes(w)[0];
  assert.ok(reborn && reborn !== wiped && ownNodes(w).length === 1, '孤儿自愈重建恰一枚');
  assert.ok(w.sb.zuCmtyNavHolders === 1, '孤儿重建后计数仍 1（不涨）');
});

test('T028 监听资源: 卸载后容器与宿主文档零本模块监听残留；销毁后实例缓存/计数清空、被摘节点脱离文档', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  w.sb.zuCommunityNavSync();
  const node = ownNodes(w)[0];
  assert.ok(nav.listeners.length === 0, 'nav.primary 容器零监听（挂载时就没有）');
  assert.ok(typeof w.doc.addEventListener !== 'function', '文档桩未被打入监听入口（模块从不挂 document 级监听）');
  w.sb.zuCommunityNavDispose();
  assert.ok(node.parentNode === null, '被摘节点脱离文档（其监听随节点一并失效）');
  assert.ok(nav.listeners.length === 0, '卸载后容器仍零监听');
  assert.ok(w.sb.zuCmtyNavNode === null && w.sb.zuCmtyNavHolders === 0, '实例缓存与持有计数清空');
});

/* ==================== 接线与静态守卫 ==================== */

test('T028 接线: dispose() 内 zuCommunityNavDispose 恰一处、紧跟 T021 的 zuCommunityOpenDispose 之后', () => {
  assert.ok(SHARD12.includes('if (typeof zuCommunityNavDispose === "function") zuCommunityNavDispose();'),
    'dispose 接线（typeof 守卫，切片沙箱兼容）');
  const atOpen = SHARD12.indexOf('if (typeof zuCommunityOpenDispose === "function") zuCommunityOpenDispose();');
  const atNav = SHARD12.indexOf('if (typeof zuCommunityNavDispose === "function") zuCommunityNavDispose();');
  assert.ok(atOpen > 0 && atNav === SHARD12.indexOf('if (typeof zuCommunityNavDispose === "function") zuCommunityNavDispose();', atOpen),
    'nav 卸载接线在 open dispose 接线之后');
  assert.equal(NAV_BLOCK.split('function zuCommunityNavDispose').length - 1, 1, '块内恰一处定义');
  assert.ok(NAV05.includes('var zuCmtyNavHolders = 0;') && NAV05.includes('function zuCommunityNavHold()') && NAV05.includes('function zuCommunityNavRelease()'),
    '持有计数与 Hold/Release 定义在 05 分片（进程级闭包）');
});

test('T028 静态守卫: 块与 05 分片零定时器/零顶层或 document 级监听/零文本匹配/零 requestHostAction/零裸色；观察器仅条件性局部一处（T029 等强适配）', () => {
  const banned = [
    'setInterval(', 'setTimeout(',
    'document.addEventListener', 'window.addEventListener',
    '__react', 'innerText', 'textContent', 'nth-child',
    'requestHostAction', 'aria-current', 'aria-pressed', 'z-index',
  ];
  for (const src of [NAV_BLOCK, NAV05]) {
    for (const s of banned) {
      assert.ok(!src.includes(s), '源码（含注释）不得出现 ' + JSON.stringify(s));
    }
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), '零裸色（注释里 #NNN 也算）');
  }
  assert.ok(!NAV05.includes('MutationObserver'), '05 分片零观察器（T029 的观察器只在 12 分片实例闭包内）');
  assert.equal(NAV_BLOCK.split('MutationObserver').length - 1, 2, '块内 MutationObserver 恰两处（typeof 守卫＋new），实际 ' + (NAV_BLOCK.split('MutationObserver').length - 1));
  assert.ok(NAV_BLOCK.includes('requestAnimationFrame'), 'rAF 只作观察器回调合并（无 setTimeout/setInterval）');
  assert.ok(!/\b(const |let )/.test(NAV_BLOCK), '块内只用 var（实例闭包切片沙箱兼容约定）');
  assert.ok(NAV_BLOCK.includes('zuCommunityNavDispose'), '块内有销毁路径');
  assert.ok(NAV05.includes('if (zuCmtyNavHolders > 0) zuCmtyNavHolders--'), 'Release 只减不欠（迟到卸载不把计数打成负数）');
});

test('T029/A01 判别用例: 末持有者＋缓存指向异代在档节点 → dispose 绝不摘（去 gen 核对此例必红）', () => {
  const w = makeWorld();
  const { nav } = makeSidebar(w);
  // 新一代（gen 8）节点在档、唯一；旧代实例（MY_GEN 7）末持有，缓存却指向这枚异代在档节点
  w.sb.MY_GEN = 8;
  w.win.__zusageGen = 8;
  w.sb.__stale = false;
  w.sb.zuCmtyNavNode = null;
  w.sb.zuCommunityNavSync();
  const newNode = ownNodes(w)[0];
  assert.ok(newNode && newNode.getAttribute(GEN_ATTR) === '8', '前置：gen 8 节点在档');
  // 关键差异（对 T028 的「只认本代」用例）：计数恰归 0，走得到 gen 核对分支，不存在计数早返回救场
  assert.ok(w.sb.zuCmtyNavHolders === 1, '前置：恰一个持有者');
  w.sb.MY_GEN = 7;             // 旧代闭包的 MY_GEN
  w.sb.zuCmtyNavNode = newNode; // 旧代末持有者的缓存指向异代在档节点（换代竞态下的退化形态）
  w.sb.zuCommunityNavDispose();
  assert.ok(w.sb.zuCmtyNavHolders === 0, '持有已释放');
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1 && nodes[0] === newNode, '异代在档节点绝不被旧代末持有者摘除（gen 核对承重）');
  assert.ok(newNode.parentNode === nav, '节点仍在文档原容器里');
});
