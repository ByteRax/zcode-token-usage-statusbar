'use strict';
/* tests/community-fix/FIX-016.test.cjs —— 弹幕与后台清理（CR-10 / A10）五类事件资源计量。
 * 卡面：用 fake document（visibilityState 可切）、假时钟（零 sleep 零真实定时器）、mock 活动源
 * （community_activity 桩）记录五类事件——①隐藏、②最小化（T067：与隐藏同一信号
 * visibilitychange→hidden，Electron 可能连发 hidden／visible 微抖，按事件逐条收敛）、
 * ③标签停放（hidden 长时间滞留）、④关页（pagehide→closed，含 bfcache 回迁复活）、
 * ⑤重挂 50 次（同文档 unmount／mount 循环）。每类计量：社区新增请求次数、定时器数、
 * 监听器数、动画是否仍在跑（57-ticker 的跑马灯全在 CSS 关键帧 is-live，running 即动画在播）。
 * 「社区新增」与「原宿主常驻活动」的区分：本夹具里页面只经 window.zcode.callTool 触达社区，
 * view.calls 的每一笔都是页面发起的社区调用；宿主自身轮询不经页面桥、不进记录——增量统计
 * 按「事件后推进时钟的 calls 增量」口径，天然不含宿主常驻活动（真机上以桥调用为界，同口径）。
 * 验收断言（卡片 C 项）：未打开零请求；hidden 后零周期请求、无持续动画（ticker 停、fg-sync
 * 链停，稳态 0 定时器）；恢复可见后恰一条同步链（稳态恰 1 枚定时器）；关页后监听与定时器归零
 * （65-visibility 按 spec §10.1 只保留 pageshow 一条 bfcache 复活通道，文档真销毁时随文档消亡）；
 * 重挂 50 次残留资源不随次数增长。修复点：closed→visible（bfcache 回迁）边沿自动链续表。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋assets-view-dom 桩＋假时钟），
 * DOM 断言一律 assert.ok(a === b) 形态（楔死规避，见 harness 头注）。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool, SRC_DIR } = H;

const at = (hours) => new Date(Date.parse('2026-12-01T00:00:00Z') + hours * 3600000).toISOString();
const topic = (number) => ({
  number, title: '话题' + number, state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
});
const LIST_OK = { ok: true, items: [topic(1), topic(2), topic(3)], page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false };
const commentItem = (id) => ({ id, type: 'issue', user: { login: 'bob' }, body: '弹幕' + id, created_at: at(2), updated_at: at(2), html_url: null });

const baseTools = (activity) => ({
  community_ready: { ok: true },
  community_list: LIST_OK,
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: (input) => (input && input.action === 'set' ? { ok: true, ui: input.ui } : { ok: true, ui: { splitWidth: 320 } }),
  community_quick_issue: { ok: true, quickIssue: null },
  community_activity: activity || { ok: true, items: [commentItem(1), commentItem(2)] },
});

/* ---------- 计量工具 ---------- */
const timerCount = (view) => view.clock.pending();
const tickerRunning = (view) => plain(view.zc.ticker.stats()).running === true;
const visStats = (view) => plain(view.zc.visibility.stats());
const fgStats = (view) => plain(view.zc.fgSync.stats());
/* 社区新增请求：页面桥记录的全部 community_ 调用（夹具无宿主常驻活动混入，见头注） */
const commCalls = (view) => view.calls.filter((c) => c.name.indexOf('community_') === 0);
const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
const hiddenAttr = (view) => view.el('zc-app').getAttribute('data-zc-page-hidden');
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const setWidth = (view, px) => view.el('zc-ticker').setGeometry({ clientWidth: px });
const feedTicker = (view) => view.zc.ticker.ingest('list', { ok: true, source: 'network', fresh: true, fetchedAt: 0, page: 1, perPage: 25, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, items: [topic(11), topic(12), topic(13), topic(14)] });
/* 自动拍计数：包一层 ZC.filters.sync（不动语义，只计数） */
function countSync(view) {
  const state = { n: 0 };
  const orig = view.zc.filters.sync;
  view.zc.filters.sync = function () { state.n += 1; return orig.apply(this, arguments); };
  return state;
}
/* 开页到稳态：喂数＋宽度让弹幕在播；再注入假钟＋重挂 fgsync＋start（auto-sync 专项同一手法：
 * 会话锚全部落到假钟零刻，节拍／冷却才可用假钟推进断言）。boot 已 start，稳态恰 1 枚节拍定时器。 */
async function bootSteady(activity) {
  const view = await H.boot(baseTools(activity));
  await flush();
  setWidth(view, 300);
  feedTicker(view);
  await flush();
  view.zc.fgSync.clock(() => view.clock.now());
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  entry.module.unmount();
  entry.module.mount();
  view.zc.fgSync.start();
  await flush();
  return view;
}

/* ==================== 基线：打开态计量与「未打开零请求」 ==================== */

test('未打开社区页: 装载不启动（noBoot）零请求零定时器零监听；推进 60s 仍为零', async () => {
  const view = H.loadView({ tools: baseTools(), noBoot: true });
  assert.ok(commCalls(view).length === 0, '未打开（不 boot）零社区请求，实际 ' + commCalls(view).length);
  assert.ok(timerCount(view) === 0, '零定时器');
  assert.ok(docListenerCount(view) === 0, '零 document 监听');
  assert.ok(view.zc.visibility === undefined, '模块未 init：状态机接口不在（零订阅零监听的前提）');
  const before = view.calls.length;
  view.advance(60000);
  await flush();
  assert.ok(view.calls.length === before && timerCount(view) === 0, '推进 60s 零请求零定时器（零后台活动）');
});

test('基线计量: 打开稳态＝恰 1 枚定时器（30s 自动拍）＋弹幕在播＋监听／订阅有界；启动调用全部落在只读族', async () => {
  const view = await bootSteady();
  assert.ok(timerCount(view) === 1, '可见稳态恰 1 枚定时器（自动拍 30s 链），实际 ' + timerCount(view));
  assert.ok(tickerRunning(view) === true, '前置：弹幕在播');
  assert.ok(fgStats(view).auto.started === true || fgStats(view).nextAutoAt > 0, '自动链在表');
  const docN = docListenerCount(view);
  const subs = visStats(view).subs;
  assert.ok(subs === 3, '订阅恰 3（弹幕＋fgsync＋壳），实际 ' + subs);
  assert.ok(docN >= 4, 'document 监听有界（状态机 3＋chrome 委托等），实际 ' + docN);
  const BOOT_CALLS = ['community_ready', 'community_status', 'community_list', 'community_preferences', 'community_quick_issue', 'community_draft_get', 'community_ticker_prefs', 'community_counts', 'community_activity'];
  const kinds = {};
  commCalls(view).forEach((c) => { kinds[c.name] = (kinds[c.name] || 0) + 1; });
  const stray = Object.keys(kinds).filter((name) => BOOT_CALLS.indexOf(name) === -1);
  assert.ok(stray.length === 0, '启动请求全部落在已知只读族，零计划外调用：' + JSON.stringify(kinds));
  assert.ok((kinds.community_activity || 0) === 1, '活动源（弹幕数据武装）恰一次（控制条挂载武装，非轮询）');
  assert.ok(fs.existsSync(path.join(SRC_DIR, '68-fg-sync.js')), '前置：分片在');
});

/* ==================== 事件①②：隐藏与最小化（同一信号面，含微抖） ==================== */

test('事件①隐藏: hidden 后 ticker 停、自动链停（0 定时器）、置 data-zc-page-hidden；滞留 120s 零周期请求；恢复恰一条链', async () => {
  const view = await bootSteady();
  const sync = countSync(view);
  assert.ok(timerCount(view) === 1 && tickerRunning(view) === true, '前置：稳态在播');
  fireVis(view, 'hidden');
  assert.ok(visStats(view).state === 'hidden', '状态机收敛 hidden');
  assert.ok(hiddenAttr(view) === 'true', 'C47：hidden 置 data-zc-page-hidden');
  assert.ok(timerCount(view) === 0, '隐藏即停：0 定时器（弹幕零帧链＋自动拍清表），实际 ' + timerCount(view));
  assert.ok(tickerRunning(view) === false, '弹幕停跑（is-live 摘除）');
  const callsAtHide = view.calls.length;
  view.advance(120000);
  await flush();
  assert.ok(view.calls.length === callsAtHide, '隐藏滞留 120s：社区新增请求 0（零周期请求），实际 ' + (view.calls.length - callsAtHide));
  assert.ok(sync.n === 0, '隐藏滞留：自动拍 0 次');
  assert.ok(timerCount(view) === 0, '滞留后仍 0 定时器（零复活）');
  assert.ok(tickerRunning(view) === false, '滞留后动画仍停');

  fireVis(view, 'visible');
  await flush();
  assert.ok(hiddenAttr(view) === null, 'visible 摘属性');
  assert.ok(tickerRunning(view) === true, '恢复续播');
  assert.ok(timerCount(view) === 1, '恢复后恰 1 枚定时器（单链，不叠加），实际 ' + timerCount(view));
  view.advance(1);
  await flush();
  assert.ok(sync.n === 1, '越过拍点的 hidden→visible：补拍恰 1 次（单链）');
  assert.ok(timerCount(view) === 1, '补拍后链照续（恰 1 枚）');
  view.advance(30000);
  await flush();
  assert.ok(sync.n === 2 && timerCount(view) === 1, '节拍照常（30s 一拍），链不叠加');
});

test('事件②最小化: hidden／visible 微抖（T067 实测连发对）按事件逐条收敛，终态 hidden 零定时器；还原后续表不叠加', async () => {
  const view = await bootSteady();
  assert.ok(timerCount(view) === 1, '前置：稳态在表');
  fireVis(view, 'hidden');
  fireVis(view, 'visible');   // 微抖：Electron 连发 hidden／visible 一对
  fireVis(view, 'hidden');    // 终态：最小化
  assert.ok(visStats(view).state === 'hidden', '微抖后终态收敛 hidden');
  assert.ok(timerCount(view) === 0, '微抖收敛后 0 定时器（无叠加无残留），实际 ' + timerCount(view));
  assert.ok(tickerRunning(view) === false, '动画停');
  const callsAtHide = view.calls.length;
  view.advance(70000);
  await flush();
  assert.ok(view.calls.length === callsAtHide, '最小化 70s：社区新增请求 0，实际 ' + (view.calls.length - callsAtHide));

  fireVis(view, 'visible');   // 还原窗口
  await flush();
  assert.ok(visStats(view).state === 'visible' && tickerRunning(view) === true, '还原后收敛 visible、续播');
  assert.ok(timerCount(view) === 1, '还原后恰 1 枚定时器，实际 ' + timerCount(view));
  view.advance(30000);
  await flush();
  assert.ok(timerCount(view) === 1, '节拍一拍后仍恰 1 枚（单链稳态）');
});

/* ==================== 事件③：标签停放（长时间 hidden） ==================== */

test('事件③停放: 标签停放（hidden）10 分钟零请求零定时器；切回补拍恰一次、链回稳态', async () => {
  const view = await bootSteady();
  const sync = countSync(view);
  fireVis(view, 'hidden');
  assert.ok(timerCount(view) === 0, '停放即 0 定时器');
  const callsAtPark = view.calls.length;
  view.advance(600000);   // 停放 10 分钟（跨过任意退避档与拍点）
  await flush();
  assert.ok(view.calls.length === callsAtPark, '停放 10 分钟社区新增请求 0，实际 ' + (view.calls.length - callsAtPark));
  assert.ok(sync.n === 0, '停放期自动拍 0 次');
  assert.ok(timerCount(view) === 0 && tickerRunning(view) === false, '停放期零定时器、动画停');

  fireVis(view, 'visible');
  await flush();
  view.advance(1);
  await flush();
  assert.ok(timerCount(view) === 1, '切回后恰 1 枚定时器（单链复活），实际 ' + timerCount(view));
  assert.ok(sync.n === 1, '切回补拍恰 1 次（过期拍点排 0）');
  assert.ok(tickerRunning(view) === true, '切回续播');
  view.advance(29999);
  await flush();
  assert.ok(sync.n === 1, '补拍后 29999ms 内零新拍');
  view.advance(1);
  await flush();
  assert.ok(sync.n === 2 && timerCount(view) === 1, '下一整拍照常');
});

/* ==================== 事件④：关页（pagehide→closed）与 bfcache 回迁 ==================== */

test('事件④关页: pagehide→closed 定时器归零、动画停、监听只剩 pageshow 复活通道；bfcache 回迁（pageshow）后状态机重挂且自动链复活恰 1 枚', async () => {
  const view = await bootSteady();
  const sync = countSync(view);
  assert.ok(timerCount(view) === 1 && tickerRunning(view) === true, '前置：稳态');
  const subsBefore = visStats(view).subs;
  const docBefore = docListenerCount(view);

  view.doc.fire('pagehide', { persisted: false });
  assert.ok(visStats(view).state === 'closed', 'pagehide 收敛 closed');
  assert.ok(timerCount(view) === 0, 'closed：定时器归零，实际 ' + timerCount(view));
  assert.ok(tickerRunning(view) === false, 'closed：动画停（ticker 收到 closed 硬停）');
  assert.ok(visStats(view).docListeners === 1, 'closed 后 document 监听只剩 pageshow 复活通道（spec §10.1 钉住），实际 ' + visStats(view).docListeners);
  assert.ok(visStats(view).winListeners === 0, 'window 监听全摘');
  assert.ok(visStats(view).subs === subsBefore, '订阅在册（释放窗口已通知，回迁后继续服务）');
  const callsAtClose = view.calls.length;
  view.advance(60000);
  await flush();
  assert.ok(view.calls.length === callsAtClose, '关页推进 60s：社区新增请求 0，实际 ' + (view.calls.length - callsAtClose));
  assert.ok(sync.n === 0, '关页期自动拍 0 次');

  view.doc.fire('pageshow', { persisted: true });   // bfcache 回迁：整套重挂并重判
  await flush();
  assert.ok(visStats(view).state === 'visible', '回迁后按当前 visibilityState 重判');
  assert.ok(visStats(view).docListeners === 3, '回迁重挂 document 三条监听');
  assert.ok(docListenerCount(view) === docBefore, 'document 监听总数回到关页前基线（无叠加），关页前 ' + docBefore + ' 回迁后 ' + docListenerCount(view));
  assert.ok(tickerRunning(view) === true, '回迁后弹幕续播');
  /* 修复点（FIX-016）：closed→visible 边沿自动链必须复活——稳态恰 1 枚定时器。
     修复前 wasHidden 只认 hidden，回迁后单链死亡（0 定时器，30s 自动同步永久停摆）。 */
  assert.ok(timerCount(view) === 1, '回迁后自动链复活：稳态恰 1 枚定时器，实际 ' + timerCount(view));
  view.advance(1);
  await flush();
  assert.ok(sync.n === 1, '回迁越过拍点：补拍恰 1 次（与 hidden→visible 同一口径）');
  assert.ok(timerCount(view) === 1, '补拍后单链续');
  view.advance(30000);
  await flush();
  assert.ok(sync.n === 2 && timerCount(view) === 1, '回迁后节拍照常（30s 一拍、恰 1 枚）');
});

test('事件④关页（真销毁对照）: unmount 全清＝监听／定时器／订阅／样式归零，文档保活场景的兜底释放面', async () => {
  const view = await bootSteady();
  assert.ok(timerCount(view) === 1, '前置：稳态在表');
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) {
    const m = view.zc.modules[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
  assert.ok(docListenerCount(view) === 0, 'unmount：document 监听归零（pageshow 通道一并摘除），实际 ' + docListenerCount(view));
  assert.ok(timerCount(view) === 0, 'unmount：定时器归零');
  assert.ok(visStats(view).subs === 0 && visStats(view).docListeners === 0, 'unmount：订阅与状态机监听全清');
  assert.ok(hiddenAttr(view) === null, 'unmount：C47 属性复位');
  assert.ok(view.doc.head.querySelectorAll('style').length === 0, 'unmount：head 样式归零');
  const before = view.calls.length;
  fireVis(view, 'hidden');
  view.advance(60000);
  await flush();
  assert.ok(view.calls.length === before, '卸载后推进 60s 零请求');
});

/* ==================== 事件⑤：重挂 50 次 ==================== */

test('事件⑤重挂 50 次: 每轮请求增量恒定、每轮关闭后定时器归零；终态监听／订阅／样式不随次数增长', async () => {
  const view = await bootSteady();
  const names = view.zc.modules.map((e) => e.name).join(',');
  const docBaseline = docListenerCount(view);
  const subsBaseline = visStats(view).subs;
  const mountAll = () => { for (const e of view.zc.modules) { if (e.module && e.module.mount) e.module.mount(); } };
  const unmountAll = () => { for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) { const m = view.zc.modules[i].module; if (m && m.unmount) m.unmount(); } };
  unmountAll();
  await flush();
  let perCycle = null;
  for (let i = 1; i <= 50; i += 1) {
    const before = view.calls.length;
    mountAll();
    await flush();
    view.advance(500);
    const delta = view.calls.length - before;
    if (perCycle === null) perCycle = delta;
    assert.ok(delta === perCycle, '第 ' + i + ' 轮打开请求增量恒定（' + delta + ' vs ' + perCycle + '）——零隐藏开销');
    assert.ok(timerCount(view) === 0, '第 ' + i + ' 轮关闭前：重挂不自启自动链（0 定时器）');
    unmountAll();
    await flush();
    assert.ok(timerCount(view) === 0 && docListenerCount(view) === 0, '第 ' + i + ' 轮关闭：定时器与监听归零');
  }
  assert.ok(view.calls.length >= perCycle * 50, '50 轮总量＝单轮×50 口径（零隐藏开销）');
  assert.ok(view.zc.modules.map((e) => e.name).join(',') === names, '模块登记序稳定（无重复登记）');
  assert.ok(visStats(view).subs === 0 && visStats(view).docListeners === 0, '终态订阅／监听归零');
  assert.ok(timerCount(view) === 0, '终态零定时器');
  assert.ok(view.doc.head.querySelectorAll('style').length === 0, '终态 head 样式归零');
  /* 重开一轮：资源回到基线（不随前 50 轮增长），弹幕池有界（≤28） */
  mountAll();
  setWidth(view, 300);
  feedTicker(view);
  await flush();
  assert.ok(docListenerCount(view) === docBaseline, '重开监听回到基线（' + docBaseline + '），实际 ' + docListenerCount(view));
  assert.ok(visStats(view).subs === subsBaseline, '重开订阅回到基线（' + subsBaseline + '），实际 ' + visStats(view).subs);
  assert.ok(plain(view.zc.ticker.stats()).pool <= 28, '弹幕池有界（≤28）');
  assert.ok(timerCount(view) === 0, '重开不自启链（0 定时器；start 是 boot 的显式动作）');
});

/* ==================== 在途一次性兜底与 hidden 的边界（钉住设计内行为） ==================== */

test('hidden 边界: 已发出的一次性弹幕刷新（40-api 超时兜底）在 hidden 期自行结算清零，零新请求零动画复活', async () => {
  const hangs = [];
  const view = await bootSteady(() => { const p = hangTool(); hangs.push(p); return p; });
  assert.ok(hangs.length === 1, '前置：挂载武装的活动源读挂起');
  hangs[0].resolve({ ok: true, items: [commentItem(1)] });
  await flush();
  assert.ok(timerCount(view) === 1, '前置：武装结算后稳态 1 枚（自动拍）');
  const sync = { n: 0 };
  view.zc.filters.sync = function () { sync.n += 1; return Promise.resolve({ ok: true, unchanged: false, changed: 1, reloaded: false }); };
  setWidth(view, 0);   // 弹幕收宽停跑：把定时器计量隔离到链路与在途
  view.advance(30000);
  await flush();
  assert.ok(sync.n === 1 && hangs.length === 2, '前置：变更拍触发弹幕池刷新（活动源挂起）；挂起数=' + hangs.length);
  assert.ok(timerCount(view) === 2, '前置：自动链 1 枚＋活动源在途超时兜底 1 枚，实际 ' + timerCount(view));
  fireVis(view, 'hidden');
  assert.ok(timerCount(view) === 1, 'hidden：自动链已清表，唯一残留＝在途活动源的超时兜底（40-api 一次性，结算即清），实际 ' + timerCount(view));
  const callsAtHide = view.calls.length;
  assert.ok(tickerRunning(view) === false, 'hidden：动画停');
  hangs[1].resolve({ ok: true, items: [commentItem(9)] });   // 迟到回包（hidden 期结算）
  await flush();
  assert.ok(timerCount(view) === 0, '兜底结算即清：hidden 期 0 定时器，实际 ' + timerCount(view));
  view.advance(30000);
  await flush();
  assert.ok(view.calls.length === callsAtHide, 'hidden 期零新增请求（迟到回包不补发），实际 ' + (view.calls.length - callsAtHide));
  assert.ok(sync.n === 1, 'hidden 期零新拍');
  fireVis(view, 'visible');
  await flush();
  assert.ok(timerCount(view) === 1, '恢复后单链回稳态（越过拍点排 0），实际 ' + timerCount(view));
  view.advance(1);
  await flush();
  assert.ok(sync.n === 2, '过期拍点补拍 1（链复活正常）');
});

/* ==================== 静态守卫（own 五分片纯度） ==================== */

test('静态: own 五分片纯度——65 零定时器、68 单链零 setInterval、57 零 JS 定时器零 rAF、56 零 DOM 零网络、90 恰一处自限监听；全页零 setInterval', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  const read = (name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
  const vis = strip(read('65-visibility.js'));
  assert.ok(vis.indexOf('setInterval') === -1 && vis.indexOf('setTimeout') === -1, '65-visibility 零定时器');
  const fg = strip(read('68-fg-sync.js'));
  assert.ok(fg.indexOf('setInterval') === -1, '68-fg-sync 零 setInterval');
  assert.ok(fg.indexOf('setTimeout(') !== -1, '68-fg-sync 自动节拍＝setTimeout 单链');
  const ticker = strip(read('57-ticker.js'));
  for (const banned of ['setInterval', 'setTimeout', 'requestAnimationFrame']) {
    assert.ok(ticker.indexOf(banned) === -1, '57-ticker 零 ' + banned + '（动画全在 CSS 关键帧）');
  }
  const act = strip(read('56-activity.js'));
  for (const banned of ['setTimeout', 'setInterval', 'document.', 'window.', 'fetch(', 'XMLHttpRequest', 'addEventListener']) {
    assert.ok(act.indexOf(banned) === -1, '56-activity 纯数据模块零 ' + JSON.stringify(banned));
  }
  const boot = read('90-boot.js');
  assert.ok(boot.split('document.addEventListener').length - 1 === 1, '90-boot document 监听恰一处（DOMContentLoaded 自限一次性）');
  const parts = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-[A-Za-z0-9_-]+\.js$/.test(n));
  for (const name of parts) {
    assert.ok(strip(read(name)).indexOf('setInterval') === -1, name + ' 零 setInterval（无周期轮询底线）');
  }
});
