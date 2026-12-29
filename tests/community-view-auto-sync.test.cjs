'use strict';
/* tests/community-view-auto-sync.test.cjs —— B-C 自动同步（68-fg-sync 的 30 秒节拍链）页面侧举证。
 * 覆盖（契约 §2.4；全部假时钟、零真实定时器、零真实网络）：
 *   · 30 秒节拍：推进 29999ms 不发、30000ms 发恰一次、链式续拍；boot 首屏结算后启动（成功／失败
 *     都启动，unsupported 不启动）；ZC.filters.sync 缺席回退 reload({refresh:true})。
 *   · 失败退避：阶梯 [15,30,60,120,300]s ±10% 抖动界、连续失败第 n 次取第 min(n−1,4) 档、
 *     任何一次成功复位回整间隔；服务端 retryAt（限流／断网）优先于阶梯。
 *   · hidden 停表（零定时器零网络）与 visible 续表（剩余续／过期补拍 0）。
 *   · 聚焦 5 秒冷却；搜索现场／写入在途（ZC.composer.sending 鸭子读）跳过且链照续（稳态恰 1 定时器）。
 *   · 有变更 → 弹幕池刷新恰一次（community_activity 恰多一次＋ingest("comments") 恰一次）；
 *     reloaded:true 结算被记账（succeeded 计 1、链照续）。
 *   · 可见稳态恰 1 条定时器（hidden 0／visible 1）；unmount 零残留（定时器清零、状态复位、
 *     重挂不自启）。
 * 手法：tests/helpers/community-view-harness.cjs；ZC.filters.sync 用本文件自己的页面对象桩
 * （B-B 的 48-filters 实现未到位也能独立举证；桩结算形状按契约 §2.3：{ok, unchanged, changed,
 * reloaded, degraded, retryAt}）。
 * 时钟注记：夹具的 setTimeout 在装载时已被沙箱捕获，事后包装 view.clock.setTimeout 观测不到
 * 页面排的定时器（旧「定时器不叠加」用例的峰值断言因此恒松）；本文件不靠 setTimeout 窃听，
 * 档位延迟一律从 stats().nextAutoAt − view.clock.now() 读（注入钟刻度上精确相等）。
 * armAuto＝注入假钟＋重挂 fgsync（mount 重锚冷却基准）＋start()——除 boot 挂钩专项外，
 * 各用例用它把会话锚定到假钟零刻（boot 的 start 发生在注入前，锚是真实钟刻度，不能混用）。 */

const assert = require('node:assert/strict');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool } = H;

const at = (hours) => new Date(Date.parse('2026-12-01T00:00:00Z') + hours * 3600000).toISOString();
const topic = (number) => ({
  number, title: '话题' + number, state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
});
const LIST_OK = { ok: true, items: [topic(1), topic(2), topic(3)], page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false };
const commentItem = (id) => ({ id, type: 'issue', user: { login: 'bob' }, body: '弹幕' + id, created_at: at(2), updated_at: at(2), html_url: null });

const baseTools = () => ({
  community_ready: { ok: true },
  community_list: LIST_OK,
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: (input) => (input && input.action === 'set' ? { ok: true, ui: input.ui } : { ok: true, ui: { splitWidth: 320 } }),
  community_quick_issue: { ok: true, quickIssue: null },
  community_activity: { ok: true, items: [commentItem(1)] },
});

/* ---------- 页面对象桩与观测工具 ---------- */
const stats = (view) => plain(view.zc.fgSync.stats());
const pending = (view) => view.clock.pending();
const syncInstall = (view, impl) => { view.zc.filters.sync = impl; };
const syncOk = (changed) => () => Promise.resolve({ ok: true, unchanged: !(changed > 0), changed: changed || 0, reloaded: false });
const syncFail = (extra) => () => Promise.resolve(Object.assign({ ok: false, error: 'rate_limited', kind: 'limited' }, extra || {}));
/* 注入假钟＋重挂＋重启：会话锚（冷却基准、nextAutoAt）全部落到假钟零刻 */
function armAuto(view) {
  view.zc.fgSync.clock(() => view.clock.now());
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  assert.ok(entry !== undefined, '前置：fgsync 模块在册');
  entry.module.unmount();
  entry.module.mount();
  view.zc.fgSync.start();
}
/* 下一拍档位（注入钟刻度）：链在表时 nextAutoAt−now 恰为 setTimeout 的 delay 实参 */
const armedDelay = (view) => {
  const s = stats(view);
  return s.nextAutoAt - view.clock.now();
};
const refreshCalls = (view) => view.calls.filter((c) => c.name === 'community_list' && c.input && c.input.refresh === true).length;
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const toggle = (view) => { fireVis(view, 'hidden'); fireVis(view, 'visible'); };
/* 节拍计数：桩统一经 syncStub 计数（换桩不清零，用例各自 syncTotalReset）。 */
let SYNC_TOTAL = 0;
function syncTotalReset() { SYNC_TOTAL = 0; }
function syncTotal() { return SYNC_TOTAL; }
function syncStub(view, impl) {
  syncInstall(view, function () {
    SYNC_TOTAL += 1;
    return impl();
  });
}

/* ==================== 接口面与节拍 ==================== */

test('接口面: minIntervalMs=5000（聚焦冷却）、intervalMs=30000、backoffStepsMs 五档、start/stop/stats/clock 在册', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  const fg = view.zc.fgSync;
  assert.ok(fg.minIntervalMs === 5000, '聚焦冷却常量 5s（ZC_FG_MIN_INTERVAL_MS 名保留、语义改为冷却）');
  assert.ok(fg.intervalMs === 30000, '自动节拍常量 30s 在册');
  assert.ok(JSON.stringify(fg.backoffStepsMs) === JSON.stringify([15000, 30000, 60000, 120000, 300000]), '退避五档在册（跨 realm 数组按 JSON 比）');
  assert.ok(typeof fg.start === 'function' && typeof fg.stop === 'function', 'start／stop 在册');
  assert.ok(typeof fg.stats === 'function' && typeof fg.clock === 'function', 'stats／clock 注入缝照旧');
  const s = stats(view);
  assert.ok(s.intervalMs === 30000 && s.counts.auto === 0 && s.failedStreak === 0, 'stats 增 auto／failedStreak／nextAutoAt');
  assert.ok(s.nextAutoAt === view.clock.now() + 30000, 'armAuto 后链在表：nextAutoAt＝now＋30s');
  assert.ok(pending(view) === 1, '可见稳态恰 1 枚定时器');
});

test('30 秒节拍: 29999 不发、30000 发恰一次；再 30 秒再一拍（链式不叠加）', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  assert.ok(pending(view) === 1, '前置：自动链排在表上（恰 1 枚）');
  view.advance(29999);
  await flush();
  assert.ok(syncTotal() === 0, '29999ms 不发');
  view.advance(1);
  await flush();
  assert.ok(syncTotal() === 1, '30000ms 发恰一次');
  assert.ok(pending(view) === 1, '拍后链照续（恰 1 枚，不叠加）');
  assert.ok(stats(view).counts.auto === 1, '自动触发计 1');
  assert.ok(stats(view).nextAutoAt === view.clock.now() + 30000, 'nextAutoAt＝当前＋30s');
  view.advance(29999);
  await flush();
  assert.ok(syncTotal() === 1, '第二拍的 29999ms 不发');
  view.advance(1);
  await flush();
  assert.ok(syncTotal() === 2, '第二拍到点再发');
  assert.ok(refreshCalls(view) === 0, 'sync 在场：共享刷新回退不发（节拍走 sync）');
});

test('boot 启动挂钩: 首屏成功也启动、失败也启动（回退 reload({refresh:true})）、unsupported 不启动', async () => {
  /* 成功：boot 后链在表（本用例不 armAuto——验证的就是 boot 自己的 start）；摘掉 sync → 到点回退共享刷新 */
  const ok = await H.boot(baseTools());
  await flush();
  assert.ok(pending(ok) === 1, '成功结算后 start()（链在表）');
  assert.ok(refreshCalls(ok) === 0, '前置：boot 首屏不带 refresh');
  delete ok.zc.filters.sync;   /* 模拟 sync 缺席（B-B 的实现已在树内；回退路径按守卫走） */
  ok.advance(30000);
  await flush();
  assert.ok(refreshCalls(ok) === 1, 'sync 缺席回退 zcFiltersLoad({refresh:true}) 恰一条');
  assert.ok(pending(ok) === 1, '回退拍后链照续');

  /* 失败：首屏取数拒绝 → 落错误态但仍 start()；摘掉 sync 后节拍照发（回退共享刷新） */
  const fail = await H.boot(Object.assign({}, baseTools(), { community_list: new Error('boom') }));
  await flush();
  assert.ok(fail.phase() === 'error', '前置：首屏失败落错误态');
  assert.ok(pending(fail) === 1, '失败结算同样 start()（链在表）');
  delete fail.zc.filters.sync;
  fail.advance(30000);
  await flush();
  assert.ok(fail.calls.filter((c) => c.name === 'community_list').length >= 2, '失败态的节拍照发（回退共享刷新）');
  assert.ok(pending(fail) === 1, '失败结算后链照续（退避档在表）');

  /* unsupported：不走 zcBootFirstLoad → 不启动；推进零请求零定时器 */
  const none = await H.boot(baseTools(), { bridge: false });
  await flush();
  assert.ok(none.phase() === 'error', '前置：unsupported 错误态');
  assert.ok(pending(none) === 0, 'unsupported 不启动（零定时器）');
  none.advance(60000);
  await flush();
  assert.ok(pending(none) === 0 && refreshCalls(none) === 0, 'unsupported 推进 60s 零请求零定时器');
});

test('真实链路集成: 节拍走 48-filters 的 ZC.filters.sync（community_index 别名零记录）→ unchanged 记账、链照续', async () => {
  const view = await H.boot(baseTools());
  await flush();
  assert.ok(typeof view.zc.filters.sync === 'function', '前置：B-B 的 sync 已导出（不在场时本用例退化为桩口径）');
  const before = view.calls.length;
  const listBefore = view.calls.filter((c) => c.name === 'community_list').length;
  view.advance(30000);
  await flush();
  assert.ok(view.calls.filter((c) => c.name === 'community_list').length === listBefore, 'sync 走 community_index：列表不重取');
  const extra = view.calls.slice(before).filter((c) => c.name !== 'community_status');
  assert.ok(extra.length === 0, '除 identity 的 status 探针（sync 成功后的设计内只读）外零新增调用：' + JSON.stringify(extra.map((c) => c.name)));
  const s = stats(view);
  assert.ok(s.counts.auto === 1 && s.counts.unchanged === 1 && s.counts.succeeded === 0, '无变更回包按 unchanged 记账');
  assert.ok(pending(view) === 1, '链照续');
});

/* ==================== 失败退避 ==================== */

test('退避五档与 ±10% 抖动界: 第 n 次连续失败取第 min(n−1,4) 档；成功复位回整间隔', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncFail());
  const seen = [];
  for (let k = 0; k < 6; k += 1) {
    const before = syncTotal();
    view.advance(340000);   // 一步跨过任何档；重排要等结算（flush），恰触发一拍
    await flush();
    assert.ok(syncTotal() === before + 1, '第 ' + (k + 1) + ' 拍恰触发一次');
    assert.ok(pending(view) === 1, '拍后链在表');
    seen.push(armedDelay(view));
  }
  const steps = view.zc.fgSync.backoffStepsMs;
  for (let k = 0; k < 6; k += 1) {
    const base = steps[Math.min(k, steps.length - 1)];
    const lo = Math.round(base * 0.9);
    const hi = Math.round(base * 1.1);
    assert.ok(seen[k] >= lo && seen[k] <= hi, '失败 ' + (k + 1) + ' 次后的档 ∈ [' + lo + ',' + hi + ']（base ' + base + '，实际 ' + seen[k] + '）');
  }
  /* 成功复位：回整间隔（无抖动） */
  syncStub(view, syncOk(0));
  view.advance(340000);
  await flush();
  assert.ok(armedDelay(view) === 30000, '成功复位：下一拍＝整间隔 30000');
  assert.ok(stats(view).failedStreak === 0, 'failedStreak 复位 0');
});

test('抖动采样: 反复「失败→成功」循环，第 1 档延迟逐次在 ±10% 界内且确有抖动（非定值）', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncFail());
  const samples = [];
  for (let i = 0; i < 8; i += 1) {
    view.advance(340000);   // 失败拍
    await flush();
    samples.push(armedDelay(view));
    syncStub(view, syncOk(0));
    view.advance(340000);   // 成功拍
    await flush();
    assert.ok(armedDelay(view) === 30000, '第 ' + (i + 1) + ' 轮成功复位回 30000');
    assert.ok(stats(view).failedStreak === 0, '成功复位连败 0');
    syncStub(view, syncFail());
  }
  for (const d of samples) {
    assert.ok(d >= 13500 && d <= 16500, '第 1 档 ±10% 界 [13500,16500]，实际 ' + d);
  }
  assert.ok(new Set(samples).size >= 2, '8 个采样至少 2 个不同值（抖动在场），实际 ' + new Set(samples).size);
});

test('retryAt 优先: 服务端恢复时刻覆盖阶梯（下一拍＝retryAt 折算锚），窗口内零重拍', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  const retryIso = new Date(Date.now() + 3600000).toISOString();   // 真实钟 +1h；页面折回注入钟刻度
  syncStub(view, syncFail({ retryAt: retryIso }));
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 1, '前置：第一拍失败（带回包 retryAt）');
  const delay = armedDelay(view);
  assert.ok(delay >= 3500000 && delay <= 3700000, 'retryAt 优先：下一拍≈3600s（实际 ' + delay + 'ms），远超最大档 330s');
  const s = stats(view);
  assert.ok(s.failedStreak === 1, '连败计 1');
  assert.ok(s.backoffUntil > view.clock.now() + 3000000, '退避锚≈+1h');
  assert.ok(s.nextAutoAt === s.backoffUntil, 'nextAutoAt＝退避锚（retryAt 为准）');
  view.advance(60000);   // 仍在服务端窗口内
  await flush();
  assert.ok(syncTotal() === 1, '退避窗口内零重拍');
  assert.ok(pending(view) === 1, '链在表（锚点未到）');
});

/* ==================== 停表／续表与稳态 ==================== */

test('hidden 停表与 visible 续表: 隐藏期零定时器零网络；回越过拍点后补拍 0', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  assert.ok(pending(view) === 1, '前置：链在表');
  view.advance(10000);
  fireVis(view, 'hidden');
  assert.ok(pending(view) === 0, 'hidden 停表：零定时器');
  const callsAtHide = view.calls.length;
  view.advance(25000);   // 越过 30000 拍点（此刻钟 35000）
  await flush();
  assert.ok(view.calls.length === callsAtHide, '隐藏期 25s 推进零网络');
  assert.ok(syncTotal() === 0, '隐藏期零节拍');
  fireVis(view, 'visible');   // 聚焦边沿（共享刷新）＋自动链续表（过期 → 0 补拍）
  await flush();
  assert.ok(pending(view) === 1, 'visible 续表：链回到表上');
  assert.ok(refreshCalls(view) === 1, '聚焦边沿恰一次共享刷新（与节拍分属两条路径）');
  view.advance(1);
  await flush();
  assert.ok(syncTotal() === 1, '过期拍点补拍 0（立即触发）');
  assert.ok(pending(view) === 1, '补拍后链照续');
});

test('可见稳态恰 1 条定时器: hidden 0／visible 1，十次切换不叠加，快速切换聚焦冷却零请求', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  assert.ok(pending(view) === 1, '前置：可见稳态恰 1 枚');
  for (let i = 0; i < 10; i += 1) {
    fireVis(view, 'hidden');
    assert.ok(pending(view) === 0, '第 ' + (i + 1) + ' 次 hidden：零定时器');
    fireVis(view, 'visible');
    assert.ok(pending(view) === 1, '第 ' + (i + 1) + ' 次 visible：恰 1 枚（续表不叠加）');
  }
  const s = stats(view);
  assert.ok(s.counts.edges === 10, '10 次边沿全数收敛');
  assert.ok(s.counts.skippedInterval === 10, '聚焦冷却内零触发（mount 锚＝arm 时刻，钟未推进）');
  assert.ok(refreshCalls(view) === 0 && syncTotal() === 0, '快速切换零请求');
});

/* ==================== 跳过规则 ==================== */

test('聚焦冷却 5 秒: 冷却内边沿跳过零请求；过冷却新边沿恰一次', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  const before = refreshCalls(view);
  toggle(view);   // 钟仍在 arm 时刻：距 mount 锚 0 < 5s
  await flush();
  assert.ok(refreshCalls(view) === before, '冷却内边沿跳过零请求');
  assert.ok(stats(view).counts.skippedInterval === 1, '冷却跳过计 1');
  view.advance(6000);   // 距锚 6s ≥ 5s
  toggle(view);
  await flush();
  assert.ok(refreshCalls(view) === before + 1, '过冷却新边沿恰一次');
  assert.ok(stats(view).counts.skippedInterval === 1, '冷却计数不增');
});

test('搜索现场跳过（自动拍）: 拍顺延不打断搜索现场，链照续（稳态恰 1 定时器）', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  view.zc.filters.beginSearch('local');
  view.zc.filters.applyLocal([topic(9)], 1);
  assert.ok(view.zc.filters.mode() === 'local', '前置：搜索现场');
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 0, '搜索现场零节拍');
  assert.ok(stats(view).counts.skippedSearch >= 1, '搜索跳过计 1');
  assert.ok(view.zc.filters.mode() === 'local', '搜索现场未被节拍打断');
  assert.ok(pending(view) === 1, '链照续（顺延一拍，零定时器空窗）');
});

test('写入在途跳过（自动拍）: ZC.composer.sending 在途不打断，拍顺延；结束后恢复节拍', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncOk(0));
  view.zc.composer.sending = function () { return true; };   // 鸭子读的函数形状（导出面当前无此读数，测试自给）
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 0, '写入在途零节拍');
  assert.ok(stats(view).counts.skippedSending === 1, 'sending 跳过计 1');
  assert.ok(pending(view) === 1, '链照续');
  view.zc.composer.sending = function () { return false; };
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 1, '写入结束恢复节拍');
});

test('节拍撞在途让位: 拍挂起时推进不叠拍；结算后单链续', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  const hang = hangTool();
  syncInstall(view, function () { SYNC_TOTAL += 1; return hang; });
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 1 && stats(view).inFlight === true, '前置：拍在途（挂起）');
  assert.ok(pending(view) === 0, '在途期间链不在表（零定时器，无叠加拍）');
  view.advance(60000);
  await flush();
  assert.ok(syncTotal() === 1, '在途期间推进零新拍');
  hang.resolve({ ok: true, unchanged: true, changed: 0, reloaded: false });
  await flush();
  assert.ok(pending(view) === 1, '结算后单链续（恰 1 枚）');
  view.advance(30000);
  await flush();
  assert.ok(syncTotal() === 2, '下一拍照常');
});

/* ==================== 弹幕池刷新与结算记账 ==================== */

test('有变更 → 弹幕池恰刷一次: activity 恰多一次、ingest("comments") 恰一次；unchanged 拍零刷新', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  const activityBefore = view.calls.filter((c) => c.name === 'community_activity').length;   // 58 挂载武装那次
  const ingests = [];
  const origIngest = view.zc.ticker.ingest;
  view.zc.ticker.ingest = function (kind, payload, meta) { ingests.push({ kind: kind, count: payload && Array.isArray(payload.items) ? payload.items.length : -1 }); return origIngest.call(view.zc.ticker, kind, payload, meta); };
  syncStub(view, syncOk(1));   // changed:1
  view.advance(30000);
  await flush();
  const activityAfter = view.calls.filter((c) => c.name === 'community_activity').length;
  assert.ok(activityAfter === activityBefore + 1, '有变更拍恰多一次 activity（' + activityBefore + '→' + activityAfter + '）');
  assert.ok(ingests.length === 1, 'ingest 恰一次');
  assert.ok(ingests[0].kind === 'comments', 'kind=comments');
  assert.ok(ingests[0].count === 1, '回包 items 原样进池（1 条）');
  assert.ok(stats(view).counts.succeeded === 1, '成功计 1');
  syncStub(view, syncOk(0));   // changed:0 → 无变更
  view.advance(30000);
  await flush();
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === activityAfter, '无变更拍零 activity');
  assert.ok(ingests.length === 1, '无变更拍零 ingest');
});

test('reloaded:true 结算被记账: succeeded 计 1（不弹弹幕刷新）、链照续整间隔', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  const activityBefore = view.calls.filter((c) => c.name === 'community_activity').length;
  syncStub(view, () => Promise.resolve({ ok: true, unchanged: false, changed: 0, reloaded: true }));
  view.advance(30000);
  await flush();
  const s = stats(view);
  assert.ok(s.counts.succeeded === 1 && s.counts.unchanged === 0, 'reloaded 结算按成功记账（succeeded 1）');
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === activityBefore, 'reloaded 不触发弹幕池刷新');
  assert.ok(pending(view) === 1 && armedDelay(view) === 30000, '链照续整间隔');
});

/* ==================== unmount 零残留 ==================== */

test('unmount 零残留: 定时器清零、连败与锚全复位；重挂不自启（start 是 boot 的显式动作），手动 start 恢复', async () => {
  const view = await H.boot(baseTools());
  await flush();
  armAuto(view);
  syncTotalReset();
  syncStub(view, syncFail());
  view.advance(30000);
  await flush();
  assert.ok(stats(view).failedStreak === 1, '前置：一拍失败，连败计 1');
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  entry.module.unmount();
  assert.ok(pending(view) === 0, 'unmount 定时器清零');
  const s = stats(view);
  assert.ok(s.failedStreak === 0 && s.nextAutoAt === 0 && s.prev === null, '状态全复位（连败／锚／链）');
  assert.ok(s.counts.edges === 0 && s.counts.auto === 0, '计数零残留');
  entry.module.mount();
  assert.ok(pending(view) === 0, '重挂不自启（自动链不随 mount 复活）');
  view.advance(60000);
  await flush();
  assert.ok(syncTotal() === 1, '链死后推进 60s 零新拍（计数停留在一拍失败那一次）');
  view.zc.fgSync.start();
  assert.ok(pending(view) === 1, '手动 start 恢复（可见即排表）');
});
