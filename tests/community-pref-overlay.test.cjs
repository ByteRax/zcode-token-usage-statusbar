'use strict';
/* T025 跨进程同步（tasks/T025.md、specs/community-bridge-contract.md §5.1–§5.4、§1 参与方表）：
 * 社区偏好最小布尔投影 {sidebarVisible,revision} 的 Overlay 侧持久槽与三路合并：
 * ① 业务域分帧 s.community（与 marketSettings 同一推送面）；② 实例首次就绪时槽空只读一次
 * market-config-get（12 分片接线，坏回包不重试零轮询＝「晚启动窗口」）；③ 热更换代从上一代投影种子。
 * 关键事实：window.__zusagePluginUpdate 对整帧是替换语义（主进程整帧从不带 community，任何一次整帧
 * 推送都会把投影冲掉）——01 分片在替换前回填槽值，保证 window.__zusagePluginState.community 恒等于
 * 持久槽（T026 门控 zuCommunityNavEnabled 照常读它）。
 * 必须举证（卡面）：双窗并发、过期通知（低/同 revision 忽略）、晚启动窗口、恢复默认一致。
 * 手法照 tests/community-open-merge.test.cjs：VM 切片＋桩，零真实 sleep、零周期定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const SHARD00 = readOverlayPart('00-boot-state-i18n.js');
const SHARD01 = readOverlayPart('01-git-and-doc-tooltips.js');
const SHARD12 = readOverlayPart('12-instance-mount-and-boot.js');
/* 00 分片 T025 块（merge／启动只读／热更换代种子，整块在回执 seam 之后、文件尾） */
const T025_BLOCK = sliceOverlay('  /* ==================== T025 社区偏好投影', 'catch (eCmtySeed) { }\n  }', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
/* 01 分片整帧推送入口（锚点与 tests/overlay-quota-detail-settings.test.cjs 同一族） */
const UPDATE_FN = sliceOverlay('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
/* 05 分片启用门控（T026，消费投影的现役读者） */
const NAV_GATE = sliceOverlay('  function zuCommunityNavEnabled(state) {', '  /* 定位锚点', { file: 'src/overlay/05-sidebar-community-button.js' });

/* ---- VM 世界：共享模块 state／instances／window；分帧与整帧都走真 update 函数 ---- */
function makeWorld(opts) {
  opts = opts || {};
  const syncs = { a: 0, b: 0 };
  const instances = [
    { name: 'a', syncUpdate: function () { syncs.a++; } },
    { name: 'b', syncUpdate: function () { syncs.b++; } },
  ];
  const state = { communityPref: null, pluginUpdate: null };
  const win = {};
  if (opts.initialProject) win.__zusagePluginState = opts.initialProject;
  const bootRequests = [];
  const context = {
    state: state,
    instances: instances,
    window: win,
    stale: function () { return false; },
    zuFeatureEnabled: function () { return true; },
    scanRateLines: function () { },
    pluginRequest: function (action, extra, done) { bootRequests.push({ action: action, extra: extra, done: done }); return 'cfg-' + bootRequests.length; },
  };
  vm.runInNewContext(T025_BLOCK + '\n' + UPDATE_FN + '\n' + NAV_GATE, context);
  return {
    context: context, state: state, win: win, syncs: syncs, bootRequests: bootRequests,
    update: function (s) { context.window.__zusagePluginUpdate(s); },
    gate: function () { return context.zuCommunityNavEnabled(context.window.__zusagePluginState); },
    bootOnce: function () { context.zuCommunityPrefBootOnce(); },
  };
}

function pref(visible, revision) { return { sidebarVisible: visible, revision: revision }; }

/* ==================== 只接受更高 revision（过期通知，§5.3） ==================== */

test('T025 过期通知: 分帧只接受严格更高 revision；低／同 revision 一律忽略且不动投影', () => {
  const w = makeWorld();
  w.update({ community: pref(true, 5) });
  assert.ok(w.state.communityPref && w.state.communityPref.revision === 5 && w.state.communityPref.sidebarVisible === true,
    'r5 入槽，实际: ' + JSON.stringify(w.state.communityPref));
  w.update({ community: pref(false, 4) });   // 低 revision＝过期通知
  assert.ok(w.state.communityPref.revision === 5 && w.state.communityPref.sidebarVisible === true, 'r4 被忽略');
  w.update({ community: pref(false, 5) });   // 同 revision＝过期通知
  assert.ok(w.state.communityPref.revision === 5 && w.state.communityPref.sidebarVisible === true, '同 r5 被忽略');
  assert.ok(w.win.__zusagePluginState.community.sidebarVisible === true && w.win.__zusagePluginState.community.revision === 5,
    '投影恒等于槽（过期帧回填的是槽值）');
  w.update({ community: pref(false, 6) });   // 更高才接受
  assert.ok(w.state.communityPref.revision === 6 && w.state.communityPref.sidebarVisible === false, 'r6 入槽');
  assert.ok(w.win.__zusagePluginState.community.revision === 6 && w.win.__zusagePluginState.community.sidebarVisible === false,
    '投影跟随新槽值');
});

test('T025 形状严格: null／标量／数组／坏形状（非布尔、缺 revision、负数、小数、超安全整数）分帧一律不动槽', () => {
  const bad = [null, 'yes', 42, true, [], { sidebarVisible: 'true', revision: 1 }, { sidebarVisible: true },
    { sidebarVisible: true, revision: '2' }, { sidebarVisible: true, revision: -1 },
    { sidebarVisible: true, revision: 1.5 }, { sidebarVisible: true, revision: Number.MAX_SAFE_INTEGER + 1 }];
  for (const payload of bad) {
    const w = makeWorld();
    w.update({ community: pref(true, 3) });
    const before = JSON.stringify(w.state.communityPref);
    w.update({ community: payload });
    assert.ok(JSON.stringify(w.state.communityPref) === before,
      '坏形状不动槽: ' + JSON.stringify(payload) + ' → ' + JSON.stringify(w.state.communityPref));
  }
});

/* ==================== 整帧替换语义下的投影不变式 ==================== */

test('T025 整帧回填: 不带 community 的整帧推送后 window.__zusagePluginState.community 仍等于槽值（T026 门控继续成立）', () => {
  const w = makeWorld();
  w.update({ community: pref(true, 5) });
  assert.ok(w.gate() === true, '分帧开启后导航门控为真');
  w.update({ rateLine: true, quotaEnabled: true, supported: true });   // 主进程整帧（从不带 community）
  assert.ok(w.win.__zusagePluginState.rateLine === true, '整帧字段照常替换');
  assert.ok(w.win.__zusagePluginState.community && w.win.__zusagePluginState.community.revision === 5 &&
    w.win.__zusagePluginState.community.sidebarVisible === true, '整帧之后 community 仍等于槽值');
  assert.ok(w.gate() === true, '整帧之后 T026 门控仍为真');
  w.update({ rateLine: true, quotaEnabled: true, supported: true });   // 等值整帧 → 去重早退，不触碰投影
  assert.ok(w.win.__zusagePluginState.community.revision === 5, '去重早退路径 community 不丢');
  assert.ok(w.gate() === true, '去重早退路径门控仍为真');
});

test('T025 逐字不变: 槽为空时不带 community 的整帧不新增 community 键，既有字段行为不变', () => {
  const w = makeWorld();
  w.update({ rateLine: true, quotaEnabled: true, quotaSources: ['a'], supported: true });
  assert.ok(!('community' in w.win.__zusagePluginState), '槽空时整帧不回填（无 community 键），实际键: ' + Object.keys(w.win.__zusagePluginState));
  assert.ok(w.win.__zusagePluginState.rateLine === true && w.win.__zusagePluginState.quotaEnabled === true &&
    Array.isArray(w.win.__zusagePluginState.quotaSources), '既有字段照常落进投影');
  assert.ok(Object.prototype.hasOwnProperty.call(w.state, 'quotaDetail') && w.state.quotaDetail.supported === false,
    'quotaDetail 缺省形态不变');
});

/* ==================== 启动只读（§5.4，晚启动窗口） ==================== */

test('T025 启动只读: 实例首次就绪恰发一次 market-config-get；回包 community 并入槽＋投影＋通知实例', () => {
  const w = makeWorld({ initialProject: { supported: true } });   // 主进程整帧先到（不带 community）
  w.bootOnce();
  w.bootOnce();   // 第二个实例就绪再调：每代至多一次
  assert.ok(w.bootRequests.length === 1, '恰发一次，实际: ' + w.bootRequests.length);
  assert.ok(w.bootRequests[0].action === 'market-config-get', '动作恰为 market-config-get');
  w.bootRequests[0].done({ ok: true, config: {}, status: null, community: pref(true, 2) });
  assert.ok(w.state.communityPref.revision === 2 && w.state.communityPref.sidebarVisible === true, '回包投影入槽');
  assert.ok(w.win.__zusagePluginState.community && w.win.__zusagePluginState.community.revision === 2,
    '启动只读就地进投影（导航立即可见）');
  assert.ok(w.syncs.a === 1 && w.syncs.b === 1, '两个实例都被通知，实际: ' + w.syncs.a + '/' + w.syncs.b);
  assert.ok(w.gate() === true, '门控为真');
  w.update({ supported: true });   // 之后整帧照常回填
  assert.ok(w.win.__zusagePluginState.community.revision === 2, '整帧回填保持');
});

test('T025 晚启动窗口: 旧主进程坏回包／无键回包保持隐藏且不再发第二次', () => {
  const cases = [
    { ok: false, error: 'unknown action: market-config-get' },   // 旧主进程
    { ok: true, config: {} },                                     // 新域但投影未落（晚启动）
    { ok: true, community: { sidebarVisible: 'true', revision: 1 } },   // 形状不对
  ];
  for (const res of cases) {
    const w = makeWorld();
    w.bootOnce();
    w.bootRequests[0].done(res);
    assert.ok(w.state.communityPref === null, '槽保持空: ' + JSON.stringify(res));
    const proj = w.win.__zusagePluginState;
    assert.ok(!proj || !('community' in proj), '投影无 community');
    assert.ok(w.syncs.a === 0 && w.syncs.b === 0, '零实例通知');
    w.bootOnce();
    assert.ok(w.bootRequests.length === 1, '不再发第二次: ' + JSON.stringify(res));
  }
});

test('T025 槽非空跳过: 分帧先到（或热更换代种子）填了槽时启动只读直接跳过（§5.4「若槽为空」）', () => {
  const w = makeWorld();
  w.update({ community: pref(true, 7) });   // 分帧先到
  w.bootOnce();
  assert.ok(w.bootRequests.length === 0, '槽非空不发启动只读');

  const s = makeWorld({ initialProject: { community: pref(true, 9) } });   // 上一代投影种子
  s.bootOnce();
  assert.ok(s.bootRequests.length === 0, '种子非空不发启动只读');
  assert.ok(s.state.communityPref.revision === 9, '种子按形状收敛入槽');
  s.update({ community: pref(false, 8) });   // 换代后的低 revision 帧＝过期通知
  assert.ok(s.state.communityPref.revision === 9 && s.state.communityPref.sidebarVisible === true, '种子值不被低 revision 冲掉');
  assert.ok(s.gate() === true, '种子后门控为真');

  const b = makeWorld({ initialProject: { community: 'broken' } });   // 种子形状不对 → 槽仍空
  b.bootOnce();
  assert.ok(b.bootRequests.length === 1, '坏种子不阻启动只读');
});

/* ==================== 双窗并发与恢复默认一致（卡面举证） ==================== */

test('T025 双窗并发: 两个窗口各自的槽独立合并，A 窗不因 B 窗的帧变化', () => {
  const a = makeWorld();
  const b = makeWorld();
  a.update({ community: pref(true, 5) });
  b.update({ community: pref(false, 7) });
  assert.ok(a.state.communityPref.revision === 5 && a.state.communityPref.sidebarVisible === true, 'A 槽 r5/true');
  assert.ok(b.state.communityPref.revision === 7 && b.state.communityPref.sidebarVisible === false, 'B 槽 r7/false');
  b.update({ community: pref(true, 5) });   // B 的过期帧（若误串到 A 同理）
  assert.ok(b.state.communityPref.revision === 7, 'B 忽略低 revision');
  a.update({ community: pref(false, 6) });  // A 自己收到更高 revision
  assert.ok(a.state.communityPref.revision === 6 && a.state.communityPref.sidebarVisible === false, 'A 独立前进');
  assert.ok(b.state.communityPref.revision === 7, 'B 不受 A 影响');
});

test('T025 恢复默认一致: reset（revision+1／false）经分帧到达后两窗都隐藏；此后过期帧不翻回', () => {
  const a = makeWorld();
  const b = makeWorld();
  a.update({ community: pref(true, 3) });
  b.update({ community: pref(true, 3) });
  assert.ok(a.gate() === true && b.gate() === true, '两窗开启态');
  a.update({ community: pref(false, 4) });   // 扩展 reset 写 revision+1/false，分帧广播
  b.update({ community: pref(false, 4) });
  assert.ok(a.gate() === false && b.gate() === false, '两窗都隐藏');
  assert.ok(a.win.__zusagePluginState.community.sidebarVisible === false &&
    b.win.__zusagePluginState.community.sidebarVisible === false, '两窗投影都是 false/新 revision');
  a.update({ community: pref(true, 4) });    // 同 revision 的旧开启态＝过期通知
  b.update({ community: pref(true, 3) });    // 更低同理
  assert.ok(a.gate() === false && b.gate() === false, '过期帧不把门控翻回真');
});

/* ==================== 槽变化触发 syncUpdate（T027 挂载点） ==================== */

test('T066 槽合并·未读位: 更高 revision 随帧并入；同 revision 只刷未读位并直达通知；低 revision 整帧忽略；非布尔一律假；等值帧零通知', () => {
  const ctx = {
    state: { communityPref: null, communityUnread: false },
    instances: [],
    window: {},
    stale: function () { return false; },
    pluginRequest: function () { return 'cfg-x'; },
  };
  const synced = [];
  ctx.instances.push({ syncUpdate: function () { synced.push(1); } });
  vm.createContext(ctx);
  vm.runInContext(T025_BLOCK, ctx, { filename: '00#T025' });
  const merge = (pref) => ctx.zuCommunityPrefMerge(pref);
  assert.equal(merge({ sidebarVisible: true, revision: 4, unread: true }), true, '更高 revision 帧接受');
  assert.ok(ctx.state.communityPref.revision === 4 && ctx.state.communityUnread === true, '未读位随帧入槽');
  synced.length = 0;
  assert.equal(merge({ sidebarVisible: true, revision: 4, unread: true }), false, '同 revision 等值帧：过期通知忽略');
  assert.equal(synced.length, 0, '等值帧零通知');
  assert.equal(merge({ sidebarVisible: true, revision: 4 }), true, '同 revision 未读位消失＝合法刷新（未读变化不递增 revision）');
  assert.ok(ctx.state.communityUnread === false, '未读位刷新为假');
  assert.equal(synced.length, 1, '同 revision 未读变化直达实例通知（帧 diff 看不见未读键）');
  synced.length = 0;
  assert.equal(merge({ sidebarVisible: true, revision: 3, unread: true }), false, '低 revision 整帧忽略');
  assert.ok(ctx.state.communityUnread === false && synced.length === 0, '低 revision 未读位一并忽略、零通知');
  assert.equal(merge({ sidebarVisible: true, revision: 6, unread: "yes" }), true, '非布尔 unread 一律按假（形状容错）');
  assert.ok(ctx.state.communityUnread === false, '字符串未读位不采纳');
  synced.length = 0;
  assert.equal(merge({ sidebarVisible: false, revision: 7, unread: true }), true, '更高 revision 且未读翻转：接受并通知');
  assert.ok(ctx.state.communityPref.sidebarVisible === false && ctx.state.communityUnread === true, '偏好布尔与未读位同帧各就各位');
  assert.equal(synced.length, 1, '未读翻转补一拍直达通知（回填两键不变的帧 diff 盲区）');
});

test('T025 syncUpdate: 槽真实变化恰好通知各实例一次；过期帧与等值整帧零通知', () => {
  const w = makeWorld();
  w.update({ community: pref(true, 5) });        // 槽变化 → 整帧 diff 判变化 → syncUpdate
  assert.ok(w.syncs.a === 1 && w.syncs.b === 1, '变化通知一次，实际: ' + w.syncs.a + '/' + w.syncs.b);
  w.update({ community: pref(false, 4) });       // 过期通知：槽不变 → 去重早退
  assert.ok(w.syncs.a === 1 && w.syncs.b === 1, '过期帧零通知');
  w.update({ community: pref(true, 5) });        // 同 revision 重复帧（回填后与缓存一致）→ 去重早退
  assert.ok(w.syncs.a === 1 && w.syncs.b === 1, '等值帧零通知');
  w.update({ community: pref(true, 6) });        // 新变化再通知
  assert.ok(w.syncs.a === 2 && w.syncs.b === 2, '再变化再通知，实际: ' + w.syncs.a + '/' + w.syncs.b);
  w.update({ rateLine: false, supported: true }); // 其它字段变化 → 整帧替换照常通知（既有行为）
  assert.ok(w.syncs.a === 3 && w.syncs.b === 3, '整帧字段变化通知（既有 diff 机制不变）');
});

/* ==================== 静态守卫与接线 ==================== */

test('T025 静态守卫: T025 块零周期定时器、零监听、不读磁盘不落 localStorage；12 分片启动只读接线在场', () => {
  for (const [name, src] of [['T025_BLOCK', T025_BLOCK], ['UPDATE_FN', UPDATE_FN]]) {
    assert.ok(!src.includes('setInterval('), name + ' 零周期定时器');
    assert.ok(!src.includes('MutationObserver'), name + ' 零 MutationObserver');
    assert.ok(!src.includes('setTimeout('), name + ' 零新增一次性定时器');
  }
  assert.ok(!T025_BLOCK.includes('localStorage') && !T025_BLOCK.includes('require(') && !T025_BLOCK.includes('fs.'),
    'T025 块不读磁盘不落 localStorage（Overlay 禁区）');
  const i = SHARD12.indexOf('else render({ session: {}, last_turn: {}, today: {}, context_window: 0 });');
  assert.ok(i >= 0, '12 分片 spawn 尾锚点在场');
  const tail = SHARD12.slice(i, i + 400);
  assert.ok(tail.includes('if (typeof zuCommunityPrefBootOnce === "function") zuCommunityPrefBootOnce();'),
    'spawn 尾有启动只读接线（typeof 守卫）');
  assert.ok(SHARD00.includes('communityPref: null,'), '持久槽在模块 state 里声明');
  assert.ok((SHARD00.match(/function zuCommunityPrefMerge\(/g) || []).length === 1, 'merge 函数恰一处');
  assert.ok((SHARD00.match(/function zuCommunityPrefBootOnce\(/g) || []).length === 1, 'boot 函数恰一处');
  assert.ok((SHARD01.match(/projectedState\.community = \{ sidebarVisible: state\.communityPref\.sidebarVisible, revision: state\.communityPref\.revision \};/g) || []).length === 1,
    '回填语句恰一处（恒等回填槽值）');
});
