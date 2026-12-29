'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { SRC_DIR, readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const part = name => `src/overlay/${name}`;
const slice = (file, start, end) => sliceOverlay(start, end, { file: part(file) });
const BOOT = '00-boot-state-i18n.js';
const RENDER = '07-instance-render-and-tips.js';
const BRIDGE = '08-instance-bridge-and-subrate.js';
const MOUNT = '12-instance-mount-and-boot.js';
const MOBILE_LOADER = 'src/mobile/20-overlay-loader.js';
const contextSource = slice(BOOT, '  function mobileContext(', '  function sessionFor(');
const updateSource = slice(BOOT, '  function zuDesktopPrepareFrame(d) {', '  window.__zusagePluginRequests');
const selectSource = slice(BRIDGE, '    var mobileViewKey =', '      excOn = excActive(p);');
const viewSource = slice(BRIDGE, '      var myTarget = p.remote_target || "";\n      var view = {', '      /* 只切换实际显隐');
const htmlSource = slice(RENDER, '    function html(d) {', '    /* 当前会话识别');
const statTipWidthSource = slice(RENDER, '    function statTipWidth(kind)', '    /* v412 四卡共享响应式核心');
const helpers = slice(RENDER, '    function fmt(n, count)', '    /* 档位表') +
  slice(RENDER, '    function fmtTime(ms)', '    /* ---------- v202 预估费用') +
  slice(RENDER, '    function turnVBkt(', '    /* v202 本轮/今日 tooltip');
/* C 阶段：手机端平台函数实装（同一套夹具分别装入两个实现）。切片含 loader 的帧缓存
 * 基础（record/validId/readyUntil）与四个 zuMobile* 实现，装载后构造 zuPlat 适配器。 */
const mobileLoaderBase = sliceOverlay('  var fragMap = new Map();', '  function handleFrameBytes', { file: MOBILE_LOADER });
const mobilePlatSource = sliceOverlay('  /* ---------- v498 C 阶段平台函数', '  /* 唯一 UI 的源码随油猴脚本构建固定', { file: MOBILE_LOADER });

function fixture(mobileMode = true) {
  const calls = { desktop: 0, guess: 0, hides: 0, themes: 0, closed: 0 };
  const s = {
    window: { __zusageSpdSticky: { turns: ['desktop-history'] } },
    state: { show: { win: 1, turn: 1, today: 1, sub: 1, tools: 1, proj: 1 }, theme: 'default' },
    mobileMode, mobileBinding: '', lastSpeedHistory: { turns: ['desktop-history'] },
    lastSpeedDays: null, lastWorktrees: null, lastCompactions: null,
    remoteCache: { previous: { total: 900 } }, remoteTodayCache: { previous: { total: 800 } },
    readyUntil: Infinity,   // 手机帧复检：夹具帧按验收态处理（真实链路由 expireReady 管理）
    __ZM_OVERLAY_SOURCE__: '',   // loader 基础切片携带的构建占位符（本测试不执行内嵌 overlay）
    instances: [], FATAL: {}, stale: () => false, instSid: 'task-a', pickedSid: '', pid: 'workspace-main',
    windowScope: null, nativeCtxVal: 0, main: { children: [] },
    liveStatsCur: null, liveKindCur: '', livePhaseCur: '', liveIconCur: '',
    speedSel: { range: 'all', period: 'all', dim: 'project' }, speedTipSess: 'old', speedChartHover: 9,
    speedTipRebuild: () => 'old', projTipKey: 'old', projTipPj: { started: 1 },
    tipStats: {}, subPanel: {}, mobileViewKey: '', lastSub: null, lastView: null,
    hideTip: () => calls.hides++, subPopClose: () => calls.closed++, restoreTpsChip() {},
    bar: { classList: { contains: () => false } }, applyBarTheme: () => calls.themes++,
    sessionFor: (d, sid) => { calls.desktop++; return (d.recent || []).find(r => r.sid === sid); },
    pickCurrent: () => { calls.guess++; return null; }, stubFor: sid => ({ sid, total: 0, requests: 0 }),
    L: (zh) => zh, cnUnits: () => false, shrink: 0, bridge: { handle: null }, subRate: { sum: {} },
    cellsAllOff: () => false, zuBarSortItems: rows => rows, statCompactStyle: () => '', statHead: () => '', kpiIco: () => '',
    statModelsTable: () => '', fxqIcon: () => '', countFmt: String, speedSegsOf: () => [],
    tpsBand: () => ({ cls: 'ok' }), tpsBandText: () => '', speedCardHTML: () => '',
    buildProjectTipHTML: () => '', escAttr: v => String(v),   // v412：statKpi title 兜底引用
    statCompBar: () => '', statScaleNote: () => '',   // v534：构成条 / 范围说明行（html() 直接引用）；v662 statLbElapsed 随耗时瓦片重构退役
    statSortOwner: '', statSortSt: {}, statSortCache: {}, statSortCtx: {},   // v534：排序态（html() 开头按归属键复位）
    STAT_TIP_W: { turn: 540, session: 600, today: 600, project: 760, tools: 450 },   // v412：卡根 data-zu-w 取值
  };
  const ctx = vm.createContext(s);
  vm.runInContext(contextSource + updateSource + helpers + statTipWidthSource + '\nfunction ico() { return ""; }\n' + htmlSource, ctx);
  vm.runInContext(mobileLoaderBase + '\n' + mobilePlatSource, ctx);
  /* C 阶段：手机模式装手机端实现（与 20 分片 loadOverlay 交付的同一批函数）；桌面模式
   * render 的 platSelectView 只走本实例闭包实现，zuPlat 仅作 supportsFeature 桩。 */
  ctx.zuPlat = {
    valid: true,
    supportsFeature: id => mobileMode && id === 'mobileScriptLink',
    prepareFrame: ctx.zuMobilePrepareFrame, selectView: ctx.zuMobileSelectView,
    publishPaneDemand: ctx.zuMobilePublishPaneDemand, startLiveSpeed: ctx.zuMobileStartLiveSpeed,
  };
  vm.runInContext(selectSource + '      return {p:p,mobile:mobile,sel:sel};\n    }', ctx);
  function select(d, sid = ctx.instSid) {
    ctx.instSid = sid;
    return ctx.render(d);
  }
  function view(d, sid = ctx.instSid) {
    const selected = select(d, sid);
    ctx.p = selected.p; ctx.mobile = selected.mobile; ctx.sel = selected.sel; ctx.d = d;
    vm.runInContext(viewSource, ctx);
    return ctx.view;
  }
  return { ctx, calls, select, view, html: d => ctx.html(view(d)), update: d => ctx.window.__zusageUpdate(d) };
}
function frame({ taskId = 'task-a', binding = 'binding-a', scopeKind = 'local', state = 'ready', row = {}, today = {} } = {}) {
  const session = { sid: taskId, ...row };
  if (scopeKind === 'remote') session.remote = true;
  return { mine: taskId, mobile: { taskId, binding, scopeKind, state }, recent: [session], session, today };
}
const numbers = total => ({ total, input: total, output: 0, cache_read: 0, turns: 1, requests: 1 });

test('mobile mode selects only the bound frame without desktop heuristics or unknown-field leakage', () => {
  const h = fixture();
  const d = frame({ row: numbers(41), today: numbers(71) });
  d.mobile.future = { taskId: 'other', today: numbers(999) };
  const v = h.view(d);
  assert.equal(v.session.total, 41);
  assert.equal(v.today.total, 71);
  assert.equal(v.mobile.state, 'ready');
  assert.equal(h.calls.desktop, 0); assert.equal(h.calls.guess, 0);
  h.ctx.instSid = '';
  assert.equal(h.view(d, '').session.sid, 'task-a');
});

test('page SID changes before the next frame immediately render the same-bar waiting state with no old today', () => {
  const h = fixture(), d = frame({ row: numbers(4141), today: numbers(7171) });
  h.view(d);
  /* A 切 B 同样命中 scopeKey 清理块（sid 在键内）：预置已打开明细状态，验证切聊天即清。 */
  h.ctx.speedChartHover = 8;
  h.ctx.speedSel.range = 'all';
  h.ctx.projTipKey = 'stale';
  const v = h.view(d, 'task-b');
  assert.equal(v.mobile.state, 'waiting');
  assert.equal(v.session.sid, 'task-b');
  /* C 阶段：等待态由 selectView 给出 session/today 为 null 的视图；render 消费时 session
   * 回落为本页会话薄对象、today 交由 html() 空态分支，绝不带出上一目标的数据。 */
  assert.equal(v.today, null);
  assert.equal(v.session.total, undefined);
  assert.equal(h.ctx.speedChartHover, -1, 'A 切 B 清速度卡悬停明细');
  assert.equal(h.ctx.speedSel.range, 'recent', 'A 切 B 复位速度筛选');
  assert.equal(h.ctx.projTipKey, '', 'A 切 B 清项目明细归属键');
  assert.equal(h.ctx.projTipPj, null, 'A 切 B 清项目卡快照（v674.2 变异补杀：同行三合一切理漏一即红）');
  const html = h.ctx.html(v);
  assert.match(html.s, /等待当前会话数据/);
  assert.doesNotMatch(html.s, /4141|7171|zu-sub/);
  assert.equal(h.calls.desktop, 0);
});

test('invalid bindings, ambiguous rows and mismatched remote provenance fail closed', () => {
  const h = fixture();
  for (const mutate of [
    d => { d.mobile.binding = ''; }, d => { d.mobile.binding = 'bad/path'; },
    d => { d.mobile.binding = 'x'.repeat(129); }, d => { d.mobile.taskId = 'x'.repeat(129); },
    d => { d.mobile.scopeKind = 'unknown'; }, d => { d.mobile.state = 'unknown'; },
    d => { d.mine = 'other'; }, d => { d.session = {}; },
    d => { d.recent.push({ sid: 'task-a', total: 900 }); },
    d => { d.recent[0].remote = true; },
    d => { d.recent[0].workspace_identity = 'remote:server:secret'; },
    d => { d.recent[0].remote_target = 'secret'; },
  ]) {
    const d = frame(); mutate(d);
    assert.notEqual(h.view(d).mobile.state, 'ready');
  }
  for (const binding of ['a', 'a-B_09', 'f'.repeat(32), 'x'.repeat(128)]) {
    assert.equal(h.view(frame({ binding })).mobile.state, 'ready');
  }
});

test('same SID with a new binding clears remote caches and instance tip state', () => {
  const h = fixture();
  const a = frame({ row: { ...numbers(100), last: { tps: 31 } } });
  a.speed_history = { turns: ['mobile-a'] };
  h.update(a); h.view(a);
  assert.equal(a.speed_history.turns[0], 'mobile-a');
  h.ctx.remoteCache.old = {}; h.ctx.remoteTodayCache.old = {};
  h.ctx.speedChartHover = 8; h.ctx.speedSel.range = 'all';
  const before = h.calls.hides;
  const b = frame({ binding: 'binding-b', row: { ...numbers(200), last: { tps: 32 } } });
  h.update(b); const v = h.view(b);
  assert.equal(v.session.total, 200);
  assert.equal(b.speed_history, undefined);
  assert.deepEqual(Object.keys(h.ctx.remoteCache), []);
  assert.deepEqual(Object.keys(h.ctx.remoteTodayCache), []);
  assert.equal(h.ctx.speedChartHover, -1);
  assert.equal(h.ctx.speedSel.range, 'recent');
  assert.ok(h.calls.hides > before);
  assert.equal(h.ctx.speedTipRebuild, null);
});

test('remote mobile today uses the current projected today without a real remote_target or cache fallback', () => {
  const h = fixture();
  const d = frame({ scopeKind: 'remote', row: numbers(7), today: numbers(18) });
  d.remote_today = { previous: numbers(999) };
  h.update(d);
  const v = h.view(d);
  assert.equal(v.remote, true); assert.equal(v.today.total, 18);
  assert.equal(v.session.workspace_identity, undefined); assert.equal(v.session.remote_target, undefined);
  assert.equal(h.ctx.remoteTodayCache.previous, undefined);
  delete d.today;
  assert.equal(h.view(d).today, undefined);
  d.mobile.state = 'unavailable';
  assert.equal(h.view(d).today, null);   // C 阶段：非 ready 空态的 today 由 selectView 给 null
});

test('mobile empty states and incomplete ready frames never fabricate zero cells', () => {
  const h = fixture();
  for (const [state, text] of [['waiting', /等待/], ['unavailable', /不可用/], ['upgrade', /请更新桌面插件/]]) {
    const d = frame({ state }); d.session = {}; d.recent = [];
    const result = h.html(d);
    assert.match(result.s, text);
    assert.doesNotMatch(result.s, /class="v">0|zu-sub|工具调用/);
  }
  const unknown = h.html(frame());
  assert.match(unknown.s, /暂无统计数据/);
  assert.doesNotMatch(unknown.s, /class="v">0|zu-sub/);
  const known = h.html(frame({ row: { ...numbers(0), tools: { total: 0, errors: 0, list: [] },
    sub: { total: 0, input: 0, output: 0, cache_read: 0, requests: 0, list: [] } }, today: numbers(0) }));
  assert.match(known.s, /class="v">0/);
  assert.match(known.s, /zu-sub/);
  const incomplete = h.html(frame({ row: { ...numbers(9), tools: {}, sub: {} }, today: numbers(10) }));
  assert.doesNotMatch(incomplete.s, /zu-sub/);
  assert.ok(incomplete.tips.every(t => !t || !t.includes('zu-stat-tip--tools')));
});

test('legacy frames without a target show the upgrade prompt with a selected page session', () => {
  const h = fixture();
  const d = { session: {}, recent: [], mine: '', mobile: {
    taskId: '', binding: '', scopeKind: '', state: 'upgrade',
  } };
  const upgrade = h.ctx.html(h.view(d, 'task-a'));
  assert.match(upgrade.s, /请更新桌面插件/);
  assert.doesNotMatch(upgrade.s, /class="v">0/);

  d.mobile.taskId = 'task-b';
  const waiting = h.ctx.html(h.view(d, 'task-a'));
  assert.match(waiting.s, /等待当前会话数据/);
  assert.doesNotMatch(waiting.s, /请更新桌面插件/);
});

test('ordinary desktop ignores mobile metadata and retains zero values and sticky fallback', () => {
  const h = fixture(false), d = frame({ state: 'upgrade', row: numbers(0), today: numbers(0) });
  h.update(d);
  assert.equal(d.speed_history.turns[0], 'desktop-history');
  const v = h.view(d);
  assert.equal(v.mobile, undefined);
  assert.equal(v.session.total, 0);
  assert.equal(h.calls.desktop, 1);
  const html = h.ctx.html(v);
  assert.match(html.s, /class="v">0/);
  assert.match(html.s, /zu-sub/);
  assert.doesNotMatch(html.s, /请更新桌面插件|等待当前会话/);
});

test('mobile compact empty state exposes the original bar and preserves the selected theme', () => {
  const h = fixture();
  vm.runInContext(slice(MOUNT, '    function mobileEmpty()', '    function applyBarTheme()'), h.ctx);
  h.ctx.state.theme = 'compact'; h.ctx.state.data = frame({ state: 'waiting' });
  assert.equal(h.ctx.compactBarHidden(), false);
  h.ctx.state.data = frame();
  assert.equal(h.ctx.compactBarHidden(), true);
  h.ctx.instSid = 'task-b';
  assert.equal(h.ctx.compactBarHidden(), false);
  assert.equal(h.ctx.state.theme, 'compact');
  h.ctx.mobileMode = false;
  assert.equal(h.ctx.compactBarHidden(), true);
});

function currentSource() {
  return fs.readdirSync(SRC_DIR).filter(f => f.endsWith('.js')).sort().map(f => readOverlayPart(f)).join('\n');
}
function mountedFixture(theme = 'default', mobile = true) {
  const declarations = sliceOverlay('class Element {', "test('coordinator quota", { file: 'tests/overlay-lifecycle.test.cjs' });
  const tools = vm.runInNewContext(declarations + '\n({harness})', { vm, console, source: currentSource() });
  const store = new Map([['zusage3.theme', theme]]);
  const h = tools.harness({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  if (mobile) {
    /* C 阶段：手机模式经脚本节点临时属性交付平台适配器（与 20 分片 loadOverlay 同机制），
     * 装手机端四实现——mounted 夹具据此覆盖 render 空态/恢复、mobileEmpty 与 prefer握手外链。 */
    h.sandbox.__ZM_OVERLAY_SOURCE__ = '';   // loader 基础切片的构建占位符（mounted 夹具不执行内嵌 overlay）
    vm.runInContext(mobileLoaderBase + '\n' + mobilePlatSource, h.sandbox);
    const platScript = h.document.createElement('script');
    platScript.__zusagePlatformApi = { apiVersion: 1, functions: {
      supportsFeature: id => id === 'mobileScriptLink',
      prepareFrame: h.sandbox.zuMobilePrepareFrame, selectView: h.sandbox.zuMobileSelectView,
      publishPaneDemand: h.sandbox.zuMobilePublishPaneDemand, startLiveSpeed: h.sandbox.zuMobileStartLiveSpeed, onDisplayPrefsChanged() {},
    } };
    h.document.currentScript = platScript;
  }
  h.window.__zusageMobileMode = mobile;
  h.setPanes(['a'], { toolbar: true }); h.inject(); h.boot();
  const all = () => h.body.children.concat(...h.body.children.map(e => e.children));
  const bar = () => all().find(e => /zusage-root/.test(e.className || ''));
  return { ...h, store, bar, api: () => h.window.lifecycleTest.instances()[0] };
}

test('mounted mobile empty bar keeps its original gear/settings and restores compact on ready', () => {
  const h = mountedFixture('compact');
  let bar = h.bar();
  assert.ok(bar, 'original desktop bar remains mounted');
  assert.equal(bar.classList.contains('zu-compact'), false);
  const main = bar.querySelector('.zu-main'), gear = bar.querySelector('.zu-gear');
  assert.match(main.innerHTML, /等待当前会话/);
  for (const fn of gear.listeners.get('click') || []) fn({ stopPropagation() {} });
  const panel = h.body.children.find(e => /zusage-panel/.test(e.className || '') && !/sub/.test(e.className || ''));
  assert.ok(panel, '打开路径后面板挂回 body（关闭态不在文档）');
  assert.equal(panel.classList.contains('open'), true);
  const ready = frame({ taskId: 'sid_a', row: numbers(11), today: numbers(22) });
  h.window.__zusageUpdate(ready);
  bar = h.bar();
  assert.equal(bar.classList.contains('zu-compact'), true);
  assert.equal(bar.style.display, 'none');
  ready.mobile.state = 'unavailable'; ready.recent = []; ready.session = {};
  h.window.__zusageUpdate(ready);
  assert.equal(bar.classList.contains('zu-compact'), false);
  assert.notEqual(bar.style.display, 'none');
  assert.match(main.innerHTML, /不可用/);
  assert.equal(h.store.get('zusage3.theme'), 'compact');
  assert.equal(h.window.__zusageDiag.updateErr, undefined);
  h.window.__zusageDispose();
});

test('mounted TTL boundary delivers the unavailable empty frame through __zusageUpdate and recovers on a fresh frame', () => {
  /* 复审修复（statusbar-cross-platform-architecture.md（git 历史） prepareFrame 手机行）：交付复检
   * 发现有效窗口已过时不再丢帧——按本帧 mobile 三元组交付 unavailable 空帧，__zusageUpdate
   * 换键清上一目标缓存、render 走既有 scopeKey 清理，上一 binding 的数字与已打开明细立即
   * 退场；窗口恢复后的新鲜 ready 帧正常放行。过期归约走 __zusageUpdate 全链（非直调
   * prepareFrame），平台函数由脚本节点交付真实 loader 实现。 */
  const h = mountedFixture('default');
  const main = () => h.bar().querySelector('.zu-main');
  h.window.__zusageUpdate(frame({ taskId: 'sid_a', binding: 'binding-a', row: numbers(4141), today: numbers(7171) }));
  assert.match(main().innerHTML, /4141/, 'binding A numbers show while the validity window holds');
  const diagBefore = h.window.__zusageDiag.spdFrame;
  h.sandbox.readyUntil = Date.now() - 1;   // TTL 边界：交付复检时窗口已过（loader 切片在沙箱暴露的全局）
  h.window.__zusageUpdate(frame({ taskId: 'sid_a', binding: 'binding-b', row: numbers(4242), today: numbers(8282) }));
  const diag = h.window.__zusageDiag.spdFrame;
  assert.ok(diag && diag !== diagBefore && diag.has === 0 && diag.t >= diagBefore.t,
    'the expired delivery still advances the spdFrame diagnostic');
  assert.equal(h.sandbox.readyUntil, 0, 'prepareFrame resets the registry window');
  assert.doesNotMatch(main().innerHTML, /4141/, 'the stale binding A numbers are gone');
  assert.match(main().innerHTML, /不可用/, 'the bar shows the unavailable empty state');
  h.sandbox.readyUntil = Date.now() + 60000;   // 窗口恢复：B 的新鲜 ready 帧正常放行
  h.window.__zusageUpdate(frame({ taskId: 'sid_a', binding: 'binding-b', row: numbers(4242), today: numbers(8282) }));
  assert.match(main().innerHTML, /4242/, 'a fresh binding B ready frame renders after recovery');
  h.window.__zusageDispose();
});

test('mobile mode does not start the 10Hz bridge heartbeat', () => {
  /* 移动端只消费中继投影帧：不绑本页 store，也不启动 100ms 桥心跳（空转唤醒）。 */
  const mobile = mountedFixture('default', true);
  assert.equal([...mobile.timers.values()].filter(t => t.ms === 100 && t.fn.name === "hbTick").length, 0);
  mobile.window.__zusageDispose();
  assert.equal(mobile.timers.size, 0);

  /* 评审 r2 MINOR-2：桌面 startLiveSpeed 的 stop 清理随 dispose 生效——dispose 后计时器清零。
   * 评审 r3 MINOR-1：行为断言加源码机制锁——兜底 clearInterval 同样清零，删掉 stop 路径行为仍绿。
   * 复审修复：stop 本体即含 bridgeDetach（规格 stop 契约「退订并清理实例计时器」），
   * 不是只在 dispose 尾部兜底；桌面订阅释放行为由下方 dispose 断言与本文件 ⑥ 覆盖。 */
  assert.match(readOverlayPart('12-instance-mount-and-boot.js'),
    /if \(typeof stopLiveSpeed === "function"\) stopLiveSpeed\(\);/,
    'dispose walks the startLiveSpeed stop path, not only the bare clearInterval fallback');
  assert.match(readOverlayPart('08-instance-bridge-and-subrate.js'),
    /return function stop\(\) \{[^}]*hbStop\(\);\s*bridgeDetach\(bridge\.handle\);[^}]*\};/,
    'startLiveSpeed stop detaches the bridge subscription itself, not only the dispose tail');
  const desktop = mountedFixture('default', false);
  /* F-01 规则 25：桥心跳是 100ms 的 setTimeout 链（非 interval）——桌面态恒有且只有一个在途 100ms 拍。 */
  assert.equal([...desktop.timers.values()].filter(t => t.ms === 100 && t.fn.name === "hbTick").length, 1);
  desktop.window.__zusageDispose();
  assert.equal(desktop.timers.size, 0, 'desktop dispose clears the bridge heartbeat via the stop path');
});

test('mobile mode never arms the bridge heartbeat for relay frames carrying a session.sid', () => {
  /* F-01 规则 25 的移动端约定：接收页只消费中继投影帧。中继帧带 session.sid，render 里的 zuFrameArrived 会经
   * zuBridgeEvent 武装心跳——首帧即起链，此后页面再静默也每 100ms/1000ms 空转一拍。上一用例只断言首帧之前。 */
  const isBeat = t => !t.interval && !!t.fn && t.fn.name === 'hbTick';   // setTimeout(hbTick, …) 直传函数，按名识别心跳拍
  const heartbeatTimers = h => [...h.timers.values()].filter(isBeat);
  const mobile = mountedFixture('default', true);
  for (let i = 1; i <= 3; i++) {
    const relay = frame({ taskId: 'sid_a', row: numbers(10 * i), today: numbers(20 * i) });
    assert.equal(relay.session.sid, 'sid_a', 'harness sanity: the relay frame carries session.sid');
    mobile.window.__zusageUpdate(relay);
    assert.equal(heartbeatTimers(mobile).length, 0, 'relay frame ' + i + ': no heartbeat timer armed');
  }
  /* 假时钟 60 秒：每 100ms 一步，步内把到点的一次性定时器全部执行，数 hbTick 任务回调的执行次数。 */
  let beats = 0;
  const runOneShots = () => {
    for (const [n, t] of [...mobile.timers]) {
      if (t.interval) continue;
      mobile.timers.delete(n);
      if (isBeat(t)) beats++;
      t.fn();
    }
  };
  for (let step = 0; step < 600; step++) {
    runOneShots();
    assert.equal(heartbeatTimers(mobile).length, 0, 'fake time +' + (step + 1) * 100 + 'ms: no heartbeat timer in flight');
  }
  /* 切回可见的真实路径：document 上的 visibilitychange 监听（00 分片模块级单槽）→ 50ms 槽 zuResumeBridgeTick →
   * 实例入口钩子。钩子若在移动端登记（首渲染补登记），这条路径同样会把链拉起来；隐藏期再推一帧也不得 armed。 */
  const visibility = () => mobile.document.listeners.get('visibilitychange') || [];
  assert.ok(visibility().length >= 1, 'harness sanity: the module-level visibilitychange listener is attached');
  for (let round = 1; round <= 3; round++) {
    mobile.document.hidden = true;
    for (const fn of [...visibility()]) fn();
    mobile.window.__zusageUpdate(frame({ taskId: 'sid_a', row: numbers(30 + round), today: numbers(40 + round) }));
    assert.equal(heartbeatTimers(mobile).length, 0, 'hidden round ' + round + ': a relay frame arms nothing');
    mobile.document.hidden = false;
    for (const fn of [...visibility()]) fn();
    runOneShots();   // 0 / 50 / 150 / 300ms 四个补拍槽一并兑现
    assert.equal(heartbeatTimers(mobile).length, 0, 'visible again, round ' + round + ': the 50ms resume slot armed no heartbeat');
  }
  assert.equal(beats, 0, 'zero heartbeat beats over 60s of fake time and three hide/show rounds after relay frames');
  mobile.window.__zusageDispose();
  assert.equal(mobile.timers.size, 0);
});

test('current source fragments parse together without generating build artifacts', () => {
  assert.doesNotThrow(() => new vm.Script(currentSource(), { filename: path.join(SRC_DIR, '(memory overlay)') }));
});

test('mobile prepareFrame re-validates frames; the demand and speed entries stay no-ops', () => {
  /* C 阶段：zuMobilePrepareFrame 只放行
   * 已验收且仍有效的帧（畸形结构拒绝、ready 帧须携带唯一目标投影、交付时已过有效窗口的
   * 帧按 unavailable 空帧交付）；有效帧原样返回，历史明细缺失时保持缺失（本函数不做任何
   * 粘性回填）。 */
  const h = fixture();
  const d = frame({ row: numbers(5) });
  assert.equal(h.ctx.zuMobilePrepareFrame(d), d, 'a valid ready frame passes through unchanged');
  assert.equal(h.ctx.zuMobilePrepareFrame(null), null);
  assert.equal(h.ctx.zuMobilePrepareFrame({ mobile: null }), null);
  assert.equal(h.ctx.zuMobilePrepareFrame({ mobile: { state: 'ready' } }), null,
    'a ready frame without the projection payload is rejected');
  assert.equal(h.ctx.zuMobilePrepareFrame({ mobile: { state: 'ready' }, session: {}, recent: 'no' }), null);
  h.ctx.readyUntil = Date.now() - 1;   // 有效窗口已过（expireReady 兜底前的交付前复检）
  const expired = h.ctx.zuMobilePrepareFrame(frame({ row: numbers(6) }));
  assert.equal(expired.mobile.state, 'unavailable', 'an expired ready frame is delivered as the unavailable empty frame, not dropped');
  assert.equal(expired.mine, 'task-a');
  /* 空帧由 loader 切片在 vm 上下文里现算，跨 realm 对象用序列化比对（deepEqual 会比原型）。 */
  assert.equal(JSON.stringify(expired.session), '{}', 'session collapses to the empty object');
  assert.equal(expired.recent.length, 0, 'recent collapses to the empty array');
  assert.equal(JSON.stringify(expired.mobile),
    JSON.stringify({ taskId: 'task-a', binding: 'binding-a', scopeKind: 'local', state: 'unavailable' }),
    'the empty frame keeps this frame\'s own target triple');
  assert.equal(h.ctx.readyUntil, 0, 'the registry window is reset alongside the delivered empty frame');
  const waiting = frame({ state: 'waiting', row: numbers(7) });
  h.ctx.readyUntil = 0;
  assert.equal(h.ctx.zuMobilePrepareFrame(waiting), waiting, 'non-ready frames pass the structure check only');
  h.ctx.readyUntil = Infinity;

  /* 手机端 publishPaneDemand 留空：不写 __zusageWantSids/__zusageWantSid 等桌面泵全局；
   * startLiveSpeed 返回空清理函数（桌面桥绑定数与新增心跳数为零由 mounted 断言锁定）。 */
  h.ctx.window.__zusageWantSids = ['stale'];
  h.ctx.window.__zusageWantSid = 'stale';
  assert.equal(h.ctx.zuMobilePublishPaneDemand([{ sid: 'task-a' }]), undefined);
  assert.deepEqual(h.ctx.window.__zusageWantSids, ['stale'], 'mobile demand publishing never touches the desktop pump globals');
  const stop = h.ctx.zuMobileStartLiveSpeed({ sid: 'task-a', pid: 'workspace-main' });
  assert.equal(typeof stop, 'function');
  assert.doesNotThrow(() => stop(), 'the mobile stop function is a no-op');
});

test('mobile frames never write or sticky-restore desktop speed history', () => {
  /* v377：粘性轮表是桌面速度 Tooltip 的跨代缓存；移动模式不得写入（907 的 !isMobile），
   * 也不得在缺字段帧用它回补（911 的 !isMobile），否则桌面历史会漏进手机 V2 卡。
   * 变异实验：删掉任一 !isMobile 门，本用例即红。
   * 评审 r2 MINOR-1：worktrees/compactions/speed_days 捕获位与轮表同守卫，一并零写入锁定。 */
  const h = fixture(true);
  const desktopHistory = { turns: ['desktop-history'] };
  h.ctx.lastSpeedHistory = desktopHistory;
  h.ctx.window.__zusageSpdSticky = desktopHistory;
  const mobile = frame({ row: numbers(50) });
  mobile.speed_history = { turns: ['mobile-a'] };
  mobile.speed_days = { days: ['mobile-days'] };
  mobile.worktrees = { s: { cwd: '/m', root: '/m', bucket: 'b', name: 'n', ref: 'r', sha: '0' } };
  mobile.compactions = { s: [{ ts: 1 }] };
  h.update(mobile);
  assert.equal(h.ctx.lastSpeedHistory, desktopHistory, 'mobile ready frame must not overwrite sticky history');
  assert.equal(h.ctx.window.__zusageSpdSticky, desktopHistory, 'mobile frame must not publish sticky history');
  assert.equal(h.ctx.lastSpeedDays, null, 'mobile frame must not capture speed_days');
  assert.equal(h.ctx.lastWorktrees, null, 'mobile frame must not capture worktrees');
  assert.equal(h.ctx.lastCompactions, null, 'mobile frame must not capture compactions');
  assert.equal(h.ctx.window.__zusageWorktrees, undefined, 'mobile frame must not publish worktrees');
  assert.equal(h.ctx.window.__zusageCmpSticky, undefined, 'mobile frame must not publish compactions');

  const gap = frame({ row: numbers(60) });   // 缺 speed_history：桌面会走 sticky 回补，移动不会
  delete gap.speed_history;
  h.update(gap);
  assert.equal(gap.speed_history, undefined, 'mobile frame must not sticky-restore desktop history');
  assert.equal(gap.speed_days, undefined, 'mobile frame must not sticky-restore speed_days');

  // 同一夹具切到桌面：写入与 sticky 回补都应生效（证明不是断言写死）
  h.ctx.mobileMode = false;
  const desktop = frame({ row: numbers(70) });
  desktop.speed_history = { turns: ['desktop-new'] };
  desktop.compactions = { s: [{ op: 'op1', ref: 'sum1', no: 1, ts: 1 }] };
  desktop.worktrees = { s: { cwd: '/d', root: '/d', bucket: 'b', name: 'n', ref: 'r', sha: '1' } };
  h.update(desktop);
  assert.equal(h.ctx.lastSpeedHistory, desktop.speed_history, 'desktop frame still writes sticky history');
  assert.equal(h.ctx.lastWorktrees, desktop.worktrees, 'desktop frame still captures worktrees');
  assert.equal(h.ctx.window.__zusageWorktrees, desktop.worktrees, 'desktop frame still publishes worktrees');
  const desktopGap = frame({ row: numbers(80) });
  delete desktopGap.speed_history;
  h.update(desktopGap);
  assert.equal(desktopGap.speed_history, desktop.speed_history, 'desktop frame sticky-restores on gap');
  assert.equal(h.ctx.lastCompactions, desktop.compactions, 'missing field keeps the previous desktop snapshot');
  const cleared = { ...desktopGap, compactions: { s: [] } };
  h.update(cleared);
  assert.equal(h.ctx.lastCompactions, cleared.compactions, 'explicit empty session revokes prior events');
  assert.equal(h.ctx.window.__zusageCmpSticky, cleared.compactions, 'revocation survives reinjection');
});
