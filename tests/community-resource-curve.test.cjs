'use strict';
/* tests/community-resource-curve.test.cjs —— T057 资源统计与 50 次曲线（卡面必须举证）。
 * 统计四个动作前后的监听器／计时器／请求计数，50 次循环逐步配平＋终态归零：
 *   A. 打开↔关闭视图（50 轮，每轮记录「打开后／切换后／关闭后／净增」曲线，抽样 1/5/10/25/50）；
 *   B. 切换（列表→详情→切帖、导航开关 toggle、响应式换档——并入每轮）；
 *   C. 热重载（Overlay 换代：复用 tests/community-lifecycle.test.cjs 的换代手法——05 分片＋
 *      12 分片导航块 VM 切片＋mini-dom＋可编程 MutationObserver 桩；多代重建/旧代 dispose
 *      逐步配平。视图侧无进程内换代语义：每次打开按纯文本重读 entry 新建文档（强于换代），
 *      同文档保活场景的「换代」即 50 轮的 unmount→remount，已由 A 组覆盖）；
 *   D. 弹幕播放→折叠→隐藏→恢复（状态机每步计数配平，冻结游标语义不重播）。
 * 计数口径：监听器＝document/window 级（行自身 click 随节点消亡不计）；计时器＝假时钟挂起数；
 * 请求＝callTool 累计调用的每步增量（终态归零指 L/T/观察器/DOM/订阅，请求按每轮增量恒定配平）。
 * 耗时列是 process.hrtime.bigint 的测试进程内相对值（零 sleep 零真实定时器，非实机）；
 * 真机 CPU／内存／GC／监听器数量一律属「待验（L4）」，本文件不伪造。 */

const assert = require('node:assert/strict');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, callsOf, hangTool } = H;
const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* ---------- 视图侧夹具 ---------- */
const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const at = (hours) => new Date(BASE_MS + hours * 3600000).toISOString();
const topic = (number) => ({
  number, title: '话题' + number, state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
});
const comment = (issue, n) => ({
  id: issue * 1000 + n, type: 'issue', user: { login: 'bob' }, body: '帖' + issue + '评论' + n,
  created_at: at(2), updated_at: at(2), html_url: null,
});
let revision = 10;
const TOOLS = {
  community_ready: { ok: true },
  community_list: { ok: true, items: [topic(1), topic(2), topic(3)] },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_detail: (input) => ({ ok: true, topic: { number: input.issue, title: '话题' + input.issue, state: 'open', kind: 'issue', locked: false, commentsCount: 1, body: '正文', createdAt: at(1), updatedAt: at(1) }, links: { original: null } }),
  community_comments: (input) => ({ ok: true, items: [comment(input.issue, 1)], hasNext: false }),
  community_reaction_list: { ok: true, items: [] },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: (input) => (input && input.action === 'set' ? { ok: true, ui: input.ui } : { ok: true, ui: { splitWidth: 320 } }),
  community_quick_issue: { ok: true, quickIssue: null },
  community_settings: () => ({ ok: true, revision: revision += 1, sidebarVisible: revision % 2 === 1 }),
};

const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
const winListenerCount = (view) => Object.values(view.window.listeners).reduce((n, list) => n + list.length, 0);
const count3 = (view) => ({ L: docListenerCount(view), W: winListenerCount(view), T: view.clock.pending(), R: view.calls.length });
const mountAll = (view) => { for (const e of view.zc.modules) { if (e.module && e.module.mount) e.module.mount(); } };
const unmountAll = (view) => { for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) { const m = view.zc.modules[i].module; if (m && m.unmount) m.unmount(); } };
const drain = (view) => view.advance(60000);   // 跑马灯零帧链；推进只为结算 api 兜底定时器（零网络）
const setWidth = (view, px) => { view.doc.body.setGeometry({ clientWidth: px }); view.zc.layout.refresh(); };

function assertClosedBalanced(view, tag, base) {
  assert.equal(docListenerCount(view), 0, tag + ': document 级监听归零');
  assert.equal(winListenerCount(view), 0, tag + ': window 级监听归零');
  assert.equal(view.clock.pending(), 0, tag + ': 挂起定时器归零');
  assert.equal(view.doc.head.children.length, 0, tag + ': head 样式元素归零');
  const toolbar = view.el('zc-toolbar');
  assert.ok(toolbar, tag + ': 骨架在（关闭＝模块逆序卸载，非文档销毁）');
  assert.equal(toolbar.querySelectorAll('.zc-chrome-bar').length, 0, tag + ': chrome 工具条自有内容归零');
  assert.equal(view.el('zc-ticker').children.length, 0, tag + ': 弹幕宿主自有内容归零');
  assert.equal(view.el('zc-filters').children.length, 0, tag + ': 筛选条自有内容归零');
  assert.equal(view.el('zc-nav-switch'), null, tag + ': 导航开关节点摘除');
  assert.ok(view.el('zc-qk-row') === null, tag + ': 快捷行摘除');
  if (base) {
    assert.equal(docListenerCount(view), base.L, tag + ': 监听净增 0');
    assert.equal(view.clock.pending(), base.T, tag + ': 定时器净增 0');
  }
}

/* 每轮固定的切换序列（B 组动作）：列表→详情→切帖、导航开关 toggle 开↔关、响应式 415→1024→800→415 */
async function switchRound(view) {
  view.zc.select(1);
  await flush();
  drain(view);
  view.zc.select(2);
  await flush();
  drain(view);
  view.zc.select(1);
  await flush();
  drain(view);
  view.click('#zc-nav-switch');
  await flush();
  view.click('#zc-nav-switch');
  await flush();
  setWidth(view, 1024);
  setWidth(view, 800);
  setWidth(view, 415);
  await flush();
}

/* ==================== A+B：50 次打开↔关闭曲线（每轮含切换序列） ==================== */

test('50 次曲线: 打开↔关闭×50（每轮含切帖/toggle/换档），每轮配平、抽样曲线、终态归零', async () => {
  const view = await H.boot(TOOLS);
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  /* 预热一轮（不计入 50 次曲线）：会话级缓存与状态先落位——composer 的 new 草稿回读、
   * 弹幕首欢武装的偏好恢复读、currentIssue 初值整位。这些是一次性会话种子，不是每轮漂移；
   * 预热后 50 轮增量必须逐轮恒等。（先卸载 boot 挂载：双挂载会让 chrome 留下旧代工具条——
   * 这正是曲线要抓的残留类别，夹具自身不能先犯。） */
  unmountAll(view);
  await flush();
  mountAll(view);
  await flush();
  await switchRound(view);
  unmountAll(view);
  await flush();
  const warmupCalls = view.calls.length;
  const base = count3(view);
  assert.equal(base.L, 0);
  assert.equal(base.W, 0);
  assert.equal(base.T, 0);
  const rows = [];
  const SAMPLE = [1, 5, 10, 25, 50];
  let perCycle = null;
  const t0 = process.hrtime.bigint();
  for (let i = 1; i <= 50; i += 1) {
    const r0 = count3(view);
    mountAll(view);   // 「打开」：模块顺序 mount（同文档 remount＝保活场景的重开路径）
    await flush();
    const open = count3(view);
    drain(view);   // 首屏 list 不重取（mount 不触发取数）；弹幕未武装，推进一拍防意外周期
    const openAfterDrain = count3(view);
    await switchRound(view);   // 「切换」
    const switched = count3(view);
    drain(view);
    const switchedDrained = count3(view);
    unmountAll(view);   // 「关闭」：模块逆序 unmount（T057 起 shell 先 abortAll 在途读）
    await flush();
    const closed = count3(view);
    assertClosedBalanced(view, '第 ' + i + ' 轮关闭后', base);
    const delta = closed.R - r0.R;
    if (perCycle === null) perCycle = delta;
    assert.equal(delta, perCycle, '第 ' + i + ' 轮请求增量与前轮恒定（' + delta + ' vs ' + perCycle + '）——无轮询无重试');
    assert.equal(closed.L, base.L, '第 ' + i + ' 轮监听净增 0');
    assert.equal(closed.W, base.W, '第 ' + i + ' 轮 window 监听净增 0');
    assert.equal(closed.T, base.T, '第 ' + i + ' 轮定时器净增 0');
    if (SAMPLE.indexOf(i) >= 0) {
      rows.push({
        round: i,
        open: { L: open.L, W: open.W, T: open.T, dR: open.R - r0.R },
        openDrained: { T: openAfterDrain.T },
        switched: { L: switched.L, T: switched.T, dR: switched.R - open.R },
        switchedDrained: { T: switchedDrained.T },
        closed: { L: closed.L, W: closed.W, T: closed.T },
        net: { dL: closed.L - base.L, dW: closed.W - base.W, dT: closed.T - base.T, dR: delta },
      });
    }
  }
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(view.calls.length - base.R, perCycle * 50, '50 轮总请求增量＝单轮×50（零隐藏开销）');
  assertClosedBalanced(view, '50 轮终态', base);
  /* 抽样曲线（result.md 同款表）：净增列必须全 0（请求列＝每轮恒定增量，非零是取数本身） */
  console.error('CURVE ' + JSON.stringify({ perCycleRequestDelta: perCycle, openCloseLoopWallMs: Math.round(elapsedMs * 10) / 10, rows }));
}, { timeout: 60000 });

/* ==================== D：弹幕播放→折叠→隐藏→恢复（状态机计数配平） ==================== */

test('弹幕状态机曲线: 播放→折叠→隐藏→恢复每步配平；隐藏期推进零网络；跑马灯零定时器', async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_comments: (input) => ({ ok: true, items: [comment(input.issue, 1), comment(input.issue, 2), comment(input.issue, 3)], hasNext: false }),
  }));
  view.el('zc-ticker').setGeometry({ clientWidth: 300 });
  await flush();
  drain(view);   // 推进只为结算 api 兜底（跑马灯零帧链）
  await flush();   // 节拍（若有）结算
  const base = count3(view);
  assert.equal(base.T, 1, '前置：可见稳态恰 1 条定时器（B-C 自动拍 30 秒链；弹幕零帧链），实际 ' + base.T);
  view.zc.fgSync.stop();   // 隔离自动链：折叠期／隐藏期零网络的既有口径不受节拍干扰（节拍专项另测）
  await flush();
  assert.equal(view.clock.pending(), 0, '停链后空闲零定时器');
  const mark = () => ({ T: view.clock.pending(), R: view.calls.length, running: plain(view.zc.ticker.stats()).running, shown: plain(view.zc.ticker.stats()).shown });

  view.zc.select(1);   // 详情评论回包喂弹幕（生产接线）→ 播放
  await flush();
  const playing = mark();
  assert.equal(playing.running, true, '播放中');
  assert.equal(playing.T, 0, '播放零定时器（动画全在 CSS 关键帧）');
  assert.equal(playing.R - base.R > 0, true, '详情+评论取数按常发生');

  view.zc.ticker.setFolded(true);   // 折叠＝硬停（T055 语义，跑马灯摘 is-live）
  assert.deepEqual(mark(), { T: 0, R: playing.R, running: false, shown: playing.shown }, '折叠：零定时器、零请求、行不重排');
  const beforeUnfold = mark();
  view.advance(60000);
  assert.equal(view.calls.length, beforeUnfold.R, '折叠期 60s 零网络');
  view.zc.ticker.setFolded(false);   // 展开：从头起滚（跑马灯硬停语义）
  const resumed = mark();
  assert.equal(resumed.running, true, '展开后续播');
  assert.equal(resumed.T, 0, '展开零定时器');

  view.doc.visibilityState = 'hidden';
  view.doc.fire('visibilitychange', {});
  const hidden = mark();
  assert.deepEqual({ T: hidden.T, running: hidden.running }, { T: 0, running: false }, '隐藏即停：定时器归零');
  const beforeShow = mark();
  view.advance(60000);
  assert.equal(view.calls.length, beforeShow.R, '隐藏期 60s 零网络（未证实可见前不轮询）');
  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});
  const restored = mark();
  assert.deepEqual({ T: restored.T, running: restored.running }, { T: 0, running: true }, '恢复可见续播（跑马灯零定时器）');

  drain(view);
  const drained = mark();
  assert.deepEqual({ T: drained.T, running: drained.running }, { T: 0, running: true }, '跑马灯持续滚动（不再空闲即停）');
  assert.equal(view.calls.length, restored.R, '全程零额外请求（动画与状态机不取数）');
  unmountAll(view);
  await flush();
  assertClosedBalanced(view, '状态机关闭后', { L: 0, T: 0 });
});

/* ==================== 热重载：Overlay 换代曲线（复用 community-lifecycle 换代手法） ==================== */

const NAV05 = readOverlayPart('05-sidebar-community-button.js');
const NAV_BLOCK = sliceOverlay('    /* ==================== T027 社区讨论导航挂载', '    /* 3.0 渲染端热更新状态迁移', { file: 'src/overlay/12-instance-mount-and-boot.js' });
const OWN_ATTR = 'data-zusage-community-nav';
const GEN_ATTR = 'data-zusage-community-nav-gen';

function makeObserverStub() {
  const stats = { constructed: 0, disconnected: 0 };
  const instances = [];
  class StubMO {
    constructor(cb) { this.cb = cb; this.targets = []; stats.constructed++; instances.push(this); }
    observe(t) { this.targets.push(t); }
    disconnect() { if (this.targets.length) { stats.disconnected++; this.targets = []; } }
    trigger(records) { if (this.targets.length) this.cb(records || []); }
  }
  return { StubMO, stats, instances };
}

function makeOverlayWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const counters = { pluginRequest: [], requestHostAction: [], fetch: 0, xhr: 0, callTool: 0, setTimeout: 0, setInterval: 0, docListeners: [], winListeners: [] };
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
    setTimeout: () => { counters.setTimeout++; return counters.setTimeout; },
    clearTimeout: () => {},
    setInterval: () => { counters.setInterval++; return counters.setInterval; },
    clearInterval: () => {},
  };
  const obs = makeObserverStub();
  const shared = {
    window: win, document: doc, MutationObserver: obs.StubMO, requestAnimationFrame: rafPush,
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
  const ownInDoc = () => rootEl.querySelectorAll('[' + OWN_ATTR + ']');
  const world = {
    doc, rootEl, win, counters, rafQueue, obs, ownInDoc,
    drainRaf: () => { while (rafQueue.length) rafQueue.shift()(); },
    frame: (community) => { win.__zusagePluginState = community === undefined ? win.__zusagePluginState : community; },
    makeSidebar: () => {
      const aside = new TEl('aside');
      const i1 = new TEl('button'); i1.setAttribute('data-extension-item', 'other-plugin/insights');
      const anchor = new TEl('button'); anchor.setAttribute('data-extension-item', 'zcode-token-usage-statusbar/insights');
      const i2 = new TEl('button'); i2.setAttribute('data-extension-item', 'other-plugin/context');
      const nav = new TEl('nav');
      nav.appendChild(i1); nav.appendChild(anchor); nav.appendChild(i2);
      aside.appendChild(nav);
      rootEl.appendChild(aside);
      return { aside, nav, anchor };
    },
    makeInstance: (gen) => {
      const inst = {
        window: win, document: doc, MY_GEN: gen, stale: function () { return inst.__stale === true; }, __stale: false,
        instanceDisposed: undefined, mobileMode: false, lang: 'zh', openCalls: [],
        L: function (zh) { return zh; },
        openCommunity: function (ev) { inst.openCalls.push(ev); },
        openHelpUrl: function () {},
        zuIcon: function (name, size) { return '<svg data-icon="' + name + '" width="' + (size || 14) + '"></svg>'; },
        zuCommunityNavEnabled: shared.zuCommunityNavEnabled,
        zuCommunityNavFindAnchor: shared.zuCommunityNavFindAnchor,
        zuCommunityNavOwn: shared.zuCommunityNavOwn,
        zuCommunityNavHold: shared.zuCommunityNavHold,
        zuCommunityNavRelease: shared.zuCommunityNavRelease,
        ZU_COMMUNITY_NAV_ATTR: shared.ZU_COMMUNITY_NAV_ATTR,
        MutationObserver: obs.StubMO,
        requestAnimationFrame: rafPush,
        performance: { now: () => 0 },   /* 冻墈权威钟：全 IIFE 渲染端夹具的约定（tests/test_fixture_portability）——heavy() 的对账拍不以墙钟跳拍 */
        setTimeout: timerStubs.setTimeout, clearTimeout: timerStubs.clearTimeout,
        setInterval: timerStubs.setInterval, clearInterval: timerStubs.clearInterval,
        console,
      };
      vm.createContext(inst);
      vm.runInContext(NAV_BLOCK, inst, { filename: '12-instance-mount-and-boot.js#T027@gen' + gen });
      return inst;
    },
  };
  return world;
}

function overlayFootprint(w) {
  const c = w.counters;
  return {
    net: c.pluginRequest.length + c.requestHostAction.length + c.fetch + c.xhr + c.callTool,
    timers: c.setTimeout + c.setInterval,
    docWin: c.docListeners.length + c.winListeners.length,
    obsConstructed: w.obs.stats.constructed,
    obsDisconnected: w.obs.stats.disconnected,
    raf: w.rafQueue.length,
    nodes: w.ownInDoc().length,
  };
}

test('热重载换代曲线: 5 次 Overlay 换代（新一代重建＋旧代 dispose）每步配平、终态全 0；视图侧换代语义说明', async () => {
  const w = makeOverlayWorld();
  const { nav } = w.makeSidebar();
  const navChildren = nav.children.length;
  const rows = [];
  let live = [];   // 存活实例（模拟保活的旧渲染代）
  let gen = 7;
  const step = (tag) => {
    const f = overlayFootprint(w);
    rows.push(Object.assign({ step: tag }, f));
    return f;
  };
  step('换代前基线');
  for (let round = 1; round <= 5; round += 1) {
    gen += 1;   // 热重载＝新一代实例（gen 递增）
    const fresh = w.makeInstance(gen);
    fresh.zuCommunityNavSync();   // 新一代首拍：sweep 旧代残留并重建
    const f1 = step('第' + round + '次换代后（gen ' + gen + '）');
    assert.equal(f1.nodes, 1, '换代后文档内恰一枚（旧代残留被 sweep，无两代并存）');
    const nodes = w.ownInDoc();
    assert.ok(nodes.length === 1 && nodes[0].getAttribute(GEN_ATTR) === String(gen), '在档节点是新代');
    assert.equal(f1.timers, 0, '导航块零定时器');
    assert.equal(f1.docWin, 0, '导航块零 document/window 级监听');
    assert.equal(f1.net, 0, '导航块零网络（T025 启动只读不在本切片路径）');
    // 旧代逐个 dispose：进程级持有计数随旧代收敛
    for (const old of live) {
      old.instanceDisposed = true;
      old.zuCommunityNavDispose();
    }
    live = [fresh];
    const f2 = step('旧代 dispose 后（第' + round + '轮）');
    assert.equal(f2.nodes, 1, '新代节点不被旧代 dispose 误伤');
    if (round % 2 === 0) {   // 周期性宿主重绘信号：观察器触发→rAF 合并→收敛
      w.obs.instances[w.obs.instances.length - 1].trigger([{ target: nav }]);
      assert.equal(w.rafQueue.length, 1, '变更恰排一次 rAF');
      w.drainRaf();
      assert.equal(w.ownInDoc().length, 1, '合并回调后恰一枚（幂等收敛）');
    }
  }
  // 收尾：末代 dispose → 全 0
  for (const inst of live) {
    inst.instanceDisposed = true;
    inst.zuCommunityNavDispose();
  }
  live = [];
  w.drainRaf();
  const fin = step('终态');
  assert.equal(fin.nodes, 0, '终态零自有节点');
  assert.equal(fin.obsConstructed, fin.obsDisconnected, '观察器构造/断开配平（' + fin.obsConstructed + '/' + fin.obsDisconnected + '）');
  assert.equal(fin.raf, 0, 'rAF 队列排空');
  assert.equal(fin.timers, 0, '终态零定时器');
  assert.equal(fin.docWin, 0, '终态零 document/window 级监听');
  assert.equal(fin.net, 0, '终态零网络');
  assert.equal(nav.children.length, navChildren, 'nav.primary 零增删');
  console.error('HOTRELOAD ' + JSON.stringify(rows));
});

/* ==================== 参考耗时列（测试进程内相对值，非实机） ==================== */

test('参考耗时: 2000 条摘要渲染与 50 次开关总耗时（hrtime，测试进程内相对值，非实机）', async () => {
  const big = Array.from({ length: 2000 }, (_, i) => topic(i + 1));
  const t0 = process.hrtime.bigint();
  const view = await H.boot(Object.assign({}, TOOLS, { community_list: { ok: true, items: big } }));
  const t1 = process.hrtime.bigint();
  unmountAll(view);
  await flush();
  const t2 = process.hrtime.bigint();
  const bootMs = Number(t1 - t0) / 1e6;
  const closeMs = Number(t2 - t1) / 1e6;
  console.error('REFTIME ' + JSON.stringify({ render2000BootMs: Math.round(bootMs * 10) / 10, closeAfter2000Ms: Math.round(closeMs * 10) / 10 }));
  assert.ok(bootMs < 20000, '2000 条渲染在测试进程内完成（相对值 ' + Math.round(bootMs) + 'ms）');
  drain(view);   // 2000 条喂数起播：播完归零再验（条目出屏即停，非轮询）
  assert.equal(view.clock.pending(), 0, '2000 条喂数播完归零');
  assertClosedBalanced(view, '2000 条后关闭');
});
