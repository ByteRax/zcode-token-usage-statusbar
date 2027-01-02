'use strict';
/* tests/community-fix/FIX-008.test.cjs —— 刷新竞争回归（A04；依赖 FIX-006 取消契约＋FIX-007 runId 归属）。
 * 卡面矩阵：自动刷新叠加 20 次手动刷新、写后刷新（快捷行发帖／创建 PR）、切换页面、
 * 304（unchanged）、429（限额）、断网（bridge 拒绝／同步抛异常）、超时、重挂（unmount→mount）。
 * 验收口径：
 *   · 每条路径记录「发起数」与「结算数」——计数型 mock zcApi（zcApi.index 包装）＋页级
 *     reload/sync 入口 finish 钩子双层记账，断言 发起＝结算（无悬挂 Promise）；
 *   · 过期（非当前 runId）结算不计失败：failedStreak 不增、退避锚不错位；
 *   · 销毁后监听与定时器归零；稳态恰 1 枚定时器（specs/community.md §15.2）；
 *   · 恢复两个周期后仍同步（退避后回到 30 秒节拍）。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋mock 桥/网络）；
 * 迟到回包用 hangTool 手工结算，零固定 sleep、零 setTimeout 掩盖。
 * 另含探针契约守卫（B 项）：按 probes.cjs sync 的截取规则把 zcFiltersSync 单体切出进隔离
 * vm 运行两种时序——防「公开入口重新依赖外部 helper」的回归（入口必须自包含）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool, SRC_DIR } = H;

/* ---------- 夹具（与 FIX-007 同款） ---------- */
const at = (hours) => new Date(Date.parse('2026-12-01T00:00:00Z') + hours * 3600000).toISOString();
const item = (number, title) => ({
  number, title: title || ('话题' + number), state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
});
const PAGE1 = [item(1), item(2), item(3)];
const countsOf = (items) => ({ all: items.length, issues: items.length, prs: 0, open: items.length, closed: 0 });
const indexPage = (items, over) => Object.assign({
  ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200,
  total: items.length, items, counts: countsOf(items),
  truncated: false, complete: true, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network',
}, over || {});
const SYNC_OK = { ok: true, action: 'sync', changed: [], removed: [], unchanged: true, reloaded: false };
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const fg = (view) => plain(view.zc.fgSync.stats());
const spinnerOn = (view) => view.q('#zc-sync-btn .zc-sync-spinner') !== null;
/* 注入假钟＋重挂 fgsync＋start：会话锚（冷却基准、nextAutoAt）全部落到假钟零刻（FIX-007 同款） */
function armFg(view) {
  view.zc.fgSync.clock(() => view.clock.now());
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  assert.ok(entry !== undefined, '前置：fgsync 模块在册');
  entry.module.unmount();
  entry.module.mount();
  view.zc.fgSync.start();
}

/* ---------- 计数型 mock zcApi：community_index 桩（挂起／拒绝／抛错可编程＋计数） ---------- */
function indexTool() {
  const st = {
    hangLoad: false, hangSync: false, rejectSync: false, throwSync: false,
    loads: 0, syncs: 0, loadHangs: [], syncHangs: [], syncPayload: null,
  };
  const tool = (input) => {
    if (input && input.action === 'sync') {
      st.syncs += 1;
      if (st.throwSync) { const e = new Error('mock bridge exploded'); e.code = 'network'; throw e; }
      if (st.rejectSync) return new Error('mock sync rejected');
      if (st.hangSync) { const h = hangTool(); st.syncHangs.push(h); return h; }
      return st.syncPayload || SYNC_OK;
    }
    st.loads += 1;
    if (st.hangLoad) { const h = hangTool(); st.loadHangs.push(h); return h; }
    return indexPage(PAGE1);
  };
  tool.state = st;
  return tool;
}

/* ---------- 双层记账：页级 reload/sync 入口 finish 钩子＋api 级 zcApi.index 包装 ----------
 * api 级覆盖全部取数通道（含 68-fg-sync 聚焦边的 zcFiltersLoad 直调）；
 * 页级只覆盖公开入口（手动／写后／自动 sync；聚焦边直调 filters 内部函数不记页级）。 */
function ledger(view) {
  const L = { page: { fired: 0, settled: 0 }, api: { fired: 0, settled: 0 } };
  for (const name of ['reload', 'sync']) {
    const orig = view.zc.filters[name].bind(view.zc.filters);
    view.zc.filters[name] = function (...args) {
      L.page.fired += 1;
      let p;
      try { p = orig(...args); } catch (e) { L.page.settled += 1; throw e; }
      if (!(p && typeof p.then === 'function')) { L.page.settled += 1; return p; }
      Promise.resolve(p).then(() => { L.page.settled += 1; }, () => { L.page.settled += 1; });
      return p;
    };
  }
  const origIndex = view.zc.api.index.bind(view.zc.api);
  view.zc.api.index = function (input) {
    L.api.fired += 1;
    let p;
    try { p = origIndex(input); } catch (e) { L.api.settled += 1; throw e; }
    if (!(p && typeof p.then === 'function')) { L.api.settled += 1; return p; }
    Promise.resolve(p).then(() => { L.api.settled += 1; }, () => { L.api.settled += 1; });
    return p;
  };
  return L;
}

/* ======================================================================
 * 1. 自动刷新叠加 20 次手动刷新
 * ====================================================================== */
test('自动拍叠加 20 次手动刷新: 发起 21＝结算 21（零悬挂）；取消零失败零弹幕；稳态恰 1 枚定时器；恢复 30 秒节拍', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);
  armFg(view);
  const L = ledger(view);
  const act0 = view.calls.filter((c) => c.name === 'community_activity').length;

  idx.state.hangSync = true;
  view.clock.advance(30000);                     // 自动拍 A（sync 挂起）
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).inFlight === true, '前置：自动 A 在途（sync 发起 1）');

  for (let i = 0; i < 20; i += 1) {              // 20 次手动刷新逐拍叠加（每拍先挂起再结算）
    idx.state.hangLoad = true;
    view.click('#zc-sync-btn');
    await flush();
    assert.ok(idx.state.loadHangs.length === i + 1, '第 ' + (i + 1) + ' 次手动在途（load 挂起）');
    if (i === 0) assert.ok(spinnerOn(view), '手动在途旋转在场');
    idx.state.loadHangs[i].resolve(indexPage(PAGE1));
    await flush();
    assert.ok(fg(view).counts.failed === 0, '第 ' + (i + 1) + ' 轮零失败记账（A 的取消结算不计失败）');
  }
  idx.state.hangLoad = false;
  idx.state.hangSync = false;
  idx.state.syncHangs[0].resolve(SYNC_OK);       // A 的 api 层挂起收敛（页级已按取消结算，此处只收网络层）
  await flush();

  assert.ok(L.page.fired === 21 && L.page.settled === 21,
    '页级发起 21（1 自动＋20 手动）＝结算 21，实测 ' + L.page.fired + '/' + L.page.settled);
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算（零悬挂）：' + L.api.fired + '/' + L.api.settled);
  assert.ok(fg(view).counts.failed === 0 && fg(view).failedStreak === 0 && fg(view).backoffUntil === 0,
    '取消／换代整包零失败（failedStreak 0、退避锚 0 不错位）');
  assert.ok(fg(view).inFlight === false, '无悬挂：inFlight 收敛为 false');
  assert.ok(toasts.every((t) => t.indexOf('暂无法连接') === -1), '取消与成功路径零失败 toast');
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === act0,
    '取消不刷弹幕池（community_activity 调用数不变）');
  assert.ok(view.clock.pending() === 1 && fg(view).nextAutoAt === view.clock.now() + 30000,
    '稳态恰 1 枚链定时器，下一拍回 30 秒');

  view.clock.advance(30000);                     // 恢复周期 1（恰好推进到拍点，不越过在途回包的 15s 兜底）
  await flush();
  assert.ok(idx.state.syncs === 2 && fg(view).failedStreak === 0, '手动风暴后 30 秒节拍照发（恢复周期 1）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 3 && fg(view).failedStreak === 0, '恢复周期 2 照发且零失败');
  assert.ok(view.clock.pending() === 1, '终态稳态恰 1 枚链定时器');
});

/* ======================================================================
 * 2. 切换页面（hidden／visible）
 * ====================================================================== */
test('切换页面: hidden 零定时器；边沿刷新发起＝结算（取消由新请求消费替代）；取消不记失败；恢复两周期仍同步', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);

  view.clock.advance(6000);                      // 越过聚焦冷却锚（mount 锚 t=0）
  fireVis(view, 'hidden');
  await flush();
  assert.ok(view.clock.pending() === 0, 'hidden 零定时器（链清表）');
  idx.state.hangLoad = true;
  fireVis(view, 'visible');                      // 边沿 C：恢复／聚焦刷新（挂起）
  await flush();
  assert.ok(idx.state.loadHangs.length === 1 && fg(view).inFlight === true, '前置：边沿刷新在途（发起 1）');
  assert.ok(view.clock.pending() === 2, '链定时器 1＋在途 load 兜底 1');

  fireVis(view, 'hidden');                       // 在途切走：stop＋abortAll → 取消结算
  await flush();
  assert.ok(view.clock.pending() === 0, 'hidden 再次零定时器（abortAll 清兜底、链清表）');
  assert.ok(fg(view).counts.stopped === 1 && fg(view).counts.failed === 0 && fg(view).failedStreak === 0,
    'hidden 停止计 1；取消不记失败');
  fireVis(view, 'visible');                      // 边沿 D：新请求消费（stalled 恢复路径，挂起）
  await flush();
  assert.ok(idx.state.loadHangs.length === 2 && fg(view).inFlight === true, '前置：新边沿刷新在途（发起 2）');
  idx.state.loadHangs[1].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(L.api.fired === 2 && L.api.settled === 2, 'api 级发起 2（C＋D）＝结算 2（C 取消＋D 成功）');
  assert.ok(fg(view).counts.succeeded === 1 && fg(view).counts.failed === 0, '新请求成功记账 1、零失败');
  idx.state.hangLoad = false;

  view.clock.advance(30000);                     // 恢复周期 1
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).failedStreak === 0, '切页风暴后自动拍恢复（周期 1）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 2 && view.clock.pending() === 1, '恢复周期 2 照发；稳态恰 1 枚定时器');
});

/* ======================================================================
 * 3. 过期（非当前 runId）失败结算不记失败
 * ====================================================================== */
test('过期失败结算不记失败: 旧代拒绝迟到整包静默（failedStreak 0、退避不错位、当前代 inFlight 不受扰），链恢复两拍', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  let syncFires = 0;
  const staleHang = hangTool();                  // A 桩：脱离 abortAll 可达范围（构造真实迟到）
  view.zc.filters.sync = function () { syncFires += 1; return staleHang; };

  view.clock.advance(30000);                     // A 触发（runId R1，挂起）
  await flush();
  assert.ok(syncFires === 1 && fg(view).inFlight === true, '前置：A 在途');
  view.clock.advance(6000);                      // t=36000：越过聚焦冷却锚

  idx.state.hangLoad = true;
  fireVis(view, 'hidden');                       // 停止：A 清标志（inFlight=false）、链清表
  await flush();
  fireVis(view, 'visible');                      // 边沿 C（runId R2）：load 挂起
  await flush();
  assert.ok(idx.state.loadHangs.length === 1 && fg(view).inFlight === true, '前置：C（当前代）在途');
  const armedNext = fg(view).nextAutoAt;

  staleHang.reject(new Error('late failure'));   // 旧代「失败形状」迟到（非取消形状，更强的静默断言）
  await flush();
  assert.ok(fg(view).inFlight === true, '过期失败不清当前代 inFlight');
  assert.ok(fg(view).counts.failed === 0 && fg(view).failedStreak === 0 && fg(view).backoffUntil === 0,
    '过期失败不计失败（failedStreak 0）、不学退避（backoffUntil 0 不错位）');
  assert.ok(fg(view).nextAutoAt === armedNext, '过期失败不重排下一拍（退避不错位）');

  idx.state.loadHangs[0].resolve(indexPage(PAGE1));   // C 成功结算（新请求消费自己的结果）
  await flush();
  assert.ok(fg(view).counts.succeeded === 1 && fg(view).failedStreak === 0, 'C 正常记账');
  view.zc.filters.sync = function () { syncFires += 1; return Promise.resolve(SYNC_OK); };
  view.clock.advance(30000);                     // 恢复周期 1
  await flush();
  assert.ok(syncFires === 2, '过期风暴后链照发（恢复周期 1，A 桩不再占用 sync 通道）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(syncFires === 3 && fg(view).failedStreak === 0, '恢复周期 2 照发、零失败');
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算：' + L.api.fired + '/' + L.api.settled);
});

/* ======================================================================
 * 4. 304（unchanged）
 * ====================================================================== */
test('304 两连拍: unchanged 记账零失败、零弹幕刷新、稳态恰 1 枚定时器、节拍保持 30 秒', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  const act0 = view.calls.filter((c) => c.name === 'community_activity').length;

  view.clock.advance(30000);
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).counts.unchanged === 1 && fg(view).counts.succeeded === 0,
    '周期 1：304 记 unchanged、不记 succeeded');
  assert.ok(fg(view).counts.failed === 0 && fg(view).failedStreak === 0, '304 零失败');
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === act0, 'unchanged 不刷弹幕池');
  assert.ok(view.clock.pending() === 1 && fg(view).nextAutoAt === view.clock.now() + 30000, '稳态 1 定时器、下一拍 30 秒');

  view.clock.advance(30000);
  await flush();
  assert.ok(idx.state.syncs === 2 && fg(view).counts.unchanged === 2, '周期 2：304 再记');
  assert.ok(L.page.fired === 2 && L.page.settled === 2 && L.api.fired === L.api.settled,
    '发起 2＝结算 2（页级）；api 级零悬挂 ' + L.api.fired + '/' + L.api.settled);
  assert.ok(view.clock.pending() === 1, '稳态恰 1 枚定时器');
});

/* ======================================================================
 * 5. 429（限额）：retryAt 退避
 * ====================================================================== */
test('429 限流: 失败学 retryAt（优先于阶梯）、窗口内零拍；恢复两周期回 30 秒节拍且连败复位', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  const retryIso = new Date(Date.now() + 3600000).toISOString();
  idx.state.syncPayload = { ok: false, error: 'rate_limited', kind: 'limited', retryAt: retryIso };

  view.clock.advance(30000);
  await flush();
  const s1 = fg(view);
  assert.ok(idx.state.syncs === 1 && s1.failedStreak === 1 && s1.counts.failed === 1, '限流记连败 1（发起 1）');
  assert.ok(s1.nextAutoAt === s1.backoffUntil && s1.backoffUntil > view.clock.now() + 3000000,
    'retryAt 优先：下一拍＝retryAt 折算锚（≈+1h）');

  view.clock.advance(60000);                     // 窗口中段
  await flush();
  assert.ok(idx.state.syncs === 1 && view.clock.pending() === 1 && fg(view).nextAutoAt === fg(view).backoffUntil,
    '退避窗口内零拍（单链等窗口边界）');

  idx.state.syncPayload = null;                  // 恢复：304 成功
  const windowAt = fg(view).backoffUntil;
  view.clock.advance(windowAt - view.clock.now());   // 恰推进到窗口边界（不越过恢复拍的 15s 兜底）
  await flush();
  const s2 = fg(view);
  assert.ok(idx.state.syncs === 2 && s2.failedStreak === 0, '窗口边界恢复拍（周期 1）成功复位连败');
  assert.ok(s2.nextAutoAt === view.clock.now() + 30000, '回整间隔 30 秒');
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算：' + L.api.fired + '/' + L.api.settled);

  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 3 && fg(view).failedStreak === 0 && view.clock.pending() === 1,
    '恢复周期 2 照发、零失败、稳态恰 1 枚定时器');
});

/* ======================================================================
 * 6. 断网·拒绝路径（bridge reject → network）
 * ====================================================================== */
test('断网·拒绝: bridge 拒绝按 network 记败入退避第 1 档（15s±10%）、发起＝结算；恢复两周期', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪（同步失败静默不翻错误态）');
  armFg(view);
  const L = ledger(view);
  idx.state.rejectSync = true;

  view.clock.advance(30000);
  await flush();
  const s1 = fg(view);
  assert.ok(idx.state.syncs === 1 && s1.failedStreak === 1 && s1.inFlight === false,
    '拒绝记连败 1（发起 1＝结算 1：失败也是结算）');
  const delay = s1.nextAutoAt - view.clock.now();
  assert.ok(delay >= 13500 && delay <= 16500, '退避第 1 档 15s±10%，实测 ' + delay);
  assert.ok(view.phase() === 'ready', '自动同步失败不翻全局错误态（静默）');
  assert.ok(view.clock.pending() === 1, '失败后仅链定时器（api 兜底已随结算清理）');

  idx.state.rejectSync = false;
  view.clock.advance(17000);                     // 越过第 1 档上限 → 恢复周期 1
  await flush();
  assert.ok(idx.state.syncs === 2 && fg(view).failedStreak === 0, '恢复周期 1 成功复位');
  assert.ok(fg(view).nextAutoAt === view.clock.now() + 30000, '回 30 秒节拍');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 3 && fg(view).failedStreak === 0 && view.clock.pending() === 1, '恢复周期 2 照发');
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算：' + L.api.fired + '/' + L.api.settled);
});

/* ======================================================================
 * 7. 断网·同步异常（zcApi 同步抛错 → zcFiltersSync catch 静默结算）
 * ====================================================================== */
test('断网·同步异常: 桥缺席使 sync 同步抛错，静默结算入退避（不翻错误态、零悬挂）；恢复两周期', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  const bridge = view.window.zcode;

  view.window.zcode = undefined;                 // 桥消失：zcApi.index 同步 throw（code unsupported）
  view.clock.advance(30000);
  await flush();
  const s1 = fg(view);
  assert.ok(L.api.fired === 1 && L.api.settled === 1, 'api 级发起 1＝结算 1（抛错即有限结算，工具侧零到达）');
  assert.ok(idx.state.syncs === 0 && s1.failedStreak === 1 && s1.inFlight === false,
    '同步异常记连败 1（抛在 zcApi 层，工具未达）');
  const delay = s1.nextAutoAt - view.clock.now();
  assert.ok(delay >= 13500 && delay <= 16500, '退避第 1 档，实测 ' + delay);
  assert.ok(view.phase() === 'ready', '异常静默：不翻全局错误态');
  assert.ok(view.clock.pending() === 1, '仅链定时器（抛错路径零 api 兜底）');

  view.window.zcode = bridge;                    // 桥恢复
  view.clock.advance(17000);                     // 恢复周期 1（target 47s，不越过恢复拍的 15s 兜底）
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).failedStreak === 0, '恢复周期 1 成功复位（工具侧首笔 sync）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 2 && fg(view).failedStreak === 0 && view.clock.pending() === 1, '恢复周期 2 照发、稳态 1 定时器');
});

/* ======================================================================
 * 8. 超时（zcApi 15 秒兜底）
 * ====================================================================== */
test('超时: 挂起越过 15 秒兜底按 timeout 结算（发起＝结算）、退避第 1 档；恢复两周期', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  idx.state.hangSync = true;

  view.clock.advance(30000);
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).inFlight === true, '前置：自动拍在途（挂起）');
  assert.ok(L.api.fired === 1 && L.api.settled === 0, '前置：api 发起 1 未结算');

  view.clock.advance(15000);                     // 越过 ZC_API_TIMEOUT_MS
  await flush();
  const s1 = fg(view);
  assert.ok(L.api.fired === 1 && L.api.settled === 1, '超时结算：api 发起 1＝结算 1');
  assert.ok(s1.failedStreak === 1 && s1.inFlight === false, 'timeout 记连败 1、inFlight 收敛');
  const delay = s1.nextAutoAt - view.clock.now();
  assert.ok(delay >= 13500 && delay <= 16500, '退避第 1 档 15s±10%，实测 ' + delay);
  assert.ok(view.clock.pending() === 1, '仅链定时器（超时兜底已清理）');

  idx.state.hangSync = false;
  view.clock.advance(17000);                     // 恢复周期 1
  await flush();
  assert.ok(idx.state.syncs === 2 && fg(view).failedStreak === 0, '恢复周期 1 成功复位');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 3 && fg(view).failedStreak === 0 && view.clock.pending() === 1, '恢复周期 2 照发、稳态 1 定时器');
  assert.ok(L.page.fired === 3 && L.page.settled === 3, '页级发起 3＝结算 3');
});

/* ======================================================================
 * 9. 写后刷新·快捷行发帖（直发＋unknown 核对命中两道）
 * ====================================================================== */
test('写后刷新·快捷行发帖: 直发与 unknown 核对命中两道的写后 reload 发起＝结算、自动拍让位（skippedPriority）；恢复两周期', async () => {
  const idx = indexTool();
  let topicAt = 0;
  const topicResponses = [
    { ok: true, number: 42, html_url: null },
    { ok: false, error: 'unknown_outcome', draft: { title: '标题乙', body: '' } },
  ];
  const view = await H.boot({
    community_index: idx,
    community_activity: { ok: true, data: { items: [] } },
    community_topic: () => topicResponses[Math.min(topicAt, topicResponses.length - 1)],
    community_topic_verify: { ok: true, posted: true, topic: { number: 77, html_url: 'https://github.com/ByteRax/RaxBox/issues/77', created_at: at(2), title: '[Discussion] 标题乙' } },
  });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  view.zc.select = function (n) { /* 拦截跳转：写后刷新链与详情导航解耦（本卡只证刷新链） */ };
  armFg(view);
  const L = ledger(view);
  idx.state.hangLoad = true;

  const fillQuick = (text) => { const n = view.q('#zc-quick-title'); n.value = text; n.fire('input', {}); };
  fillQuick('标题甲');
  view.click('#zc-quick-start');                 // 直发成功 → 写后 reload（zcComposerSettle）
  await flush();
  topicAt += 1;
  assert.ok(view.calls.filter((c) => c.name === 'community_topic').length === 1, '前置：写调用 1');
  assert.ok(idx.state.loadHangs.length === 1, '前置：写后 reload 在途（发起 1，挂起）');
  assert.ok(L.page.fired === 1 && L.page.settled === 0, '前置：页级发起 1 未结算');

  view.clock.advance(30000);                     // 自动拍到点：写后优先源让位
  await flush();
  assert.ok(idx.state.syncs === 0 && fg(view).counts.skippedPriority === 1, '自动拍让位：零新拍、skippedPriority 1');
  assert.ok(idx.state.loadHangs.length === 1, '写后 reload 未被 gen++ 打断');
  idx.state.loadHangs[0].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(L.page.settled === 1, '写后 reload 结算（发起 1＝结算 1）');

  fillQuick('标题乙');
  view.click('#zc-quick-start');                 // unknown_outcome → 先查
  await flush();
  view.click('#zc-comp-unknown-check');          // 核对命中 → 成功 → 写后 reload（zcComposerTopicVerified）
  await flush();
  topicAt += 1;
  assert.ok(idx.state.loadHangs.length === 2, '前置：核对命中写后 reload 在途（发起 2，挂起）');
  view.clock.advance(30000);                     // 再次让位
  await flush();
  assert.ok(idx.state.syncs === 0 && fg(view).counts.skippedPriority === 2, '自动拍再让位：零新拍、skippedPriority 2');
  idx.state.loadHangs[1].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(L.page.fired === 2 && L.page.settled === 2, '两道写后刷新发起 2＝结算 2（零悬挂）');
  assert.ok(fg(view).failedStreak === 0 && fg(view).backoffUntil === 0, '写后路径零失败');

  idx.state.hangLoad = false;
  view.clock.advance(30000);                     // 恢复周期 1
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).failedStreak === 0, '写后风暴后自动拍恢复（周期 1）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 2, '恢复周期 2 照发');
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算：' + L.api.fired + '/' + L.api.settled);
});

/* ======================================================================
 * 10. 写后刷新·创建 PR
 * ====================================================================== */
test('写后刷新·创建 PR: PR 成功写后 reload 发起＝结算、自动拍让位（不使 gen++ 打断）；恢复两周期', async () => {
  const idx = indexTool();
  const prHang = hangTool();
  const view = await H.boot({
    community_ready: { ok: true },
    community_status: { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat' } },
    community_index: idx,
    community_activity: { ok: true, data: { items: [] } },
    community_pr: prHang,
  });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  view.zc.select = function (n) { /* 拦截跳转（同用例 9） */ };
  view.click('#zc-pr-entry-btn');                // 打开提交 PR 抽屉
  await flush();
  assert.ok(view.el('zc-pr-drawer') !== null, '前置：抽屉打开');
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-base', 'main');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  idx.state.hangLoad = true;
  armFg(view);
  const L = ledger(view);

  view.click('#zc-prs-submit');                  // 提交在途（prHang 挂起）
  await flush();
  assert.ok(view.calls.filter((c) => c.name === 'community_pr').length === 1, '前置：community_pr 发起 1');
  prHang.resolve({ ok: true, number: 9, html_url: null, title: 'T' });   // PR 成功
  await flush();
  assert.ok(idx.state.loadHangs.length === 1, '前置：写后 reload 在途（发起 1，挂起）');
  assert.ok(L.page.fired === 1 && L.page.settled === 0, '前置：页级发起 1 未结算');

  view.clock.advance(30000);                     // 自动拍到点：写后优先源让位
  await flush();
  assert.ok(idx.state.syncs === 0 && fg(view).counts.skippedPriority === 1, '自动拍让位：零新拍、skippedPriority 1');
  assert.ok(idx.state.loadHangs.length === 1, '写后 reload 未被 gen++ 打断（PR 结果不被取消吞掉）');
  idx.state.loadHangs[0].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(L.page.fired === 1 && L.page.settled === 1, '写后 reload 发起 1＝结算 1');
  assert.ok(fg(view).failedStreak === 0, '写后路径零失败');

  idx.state.hangLoad = false;
  view.clock.advance(30000);                     // 恢复周期 1
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).failedStreak === 0, 'PR 写后自动拍恢复（周期 1）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(idx.state.syncs === 2 && view.clock.pending() >= 1, '恢复周期 2 照发');
  assert.ok(L.api.fired === L.api.settled, 'api 级发起＝结算：' + L.api.fired + '/' + L.api.settled);
});

/* ======================================================================
 * 11. 重挂（unmount→mount）：销毁归零＋迟到结算不复活
 * ====================================================================== */
test('重挂: 全量逆序卸载后定时器与监听归零、迟到结算整包不复活（链不自启）；重挂新会话两周期恢复', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_activity: { ok: true, data: { items: [] } } });
  await flush();
  armFg(view);
  const L = ledger(view);
  let syncFires = 0;
  const staleHang = hangTool();
  view.zc.filters.sync = function () { syncFires += 1; return staleHang; };
  idx.state.hangLoad = true;

  view.clock.advance(30000);                     // A 触发（挂起）
  await flush();
  view.click('#zc-sync-btn');                    // 手动 B 在途（extRuns 1＋api 兜底）
  await flush();
  assert.ok(idx.state.loadHangs.length === 1 && fg(view).inFlight === true, '前置：A＋B 双在途');

  const mods = view.zc.modules;
  for (let i = mods.length - 1; i >= 0; i -= 1) {   // 全量销毁（壳先退→abortAll）；无 unmount 的登记项跳过
    const m = mods[i] && mods[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
  assert.ok(view.clock.pending() === 0, '销毁后定时器归零（链清表＋abortAll 清兜底）');
  const dead = fg(view);
  assert.ok(dead.inFlight === false && dead.nextAutoAt === 0 && dead.auto === 0 && dead.counts.failed === 0,
    '销毁后状态全复位（inFlight／链锚／计数）');

  fireVis(view, 'hidden');
  fireVis(view, 'visible');                      // 监听已退订：零边沿、零请求
  await flush();
  assert.ok(dead.counts.edges === 0 && fg(view).counts.edges === 0, '销毁后 visibility 监听归零（零边沿计数）');
  assert.ok(idx.state.loads === 2 && idx.state.syncs === 0, '销毁后零新请求（boot 1＋B 1；A 走桩零工具调用）');

  staleHang.resolve(SYNC_OK);                    // 迟到结算（销毁后到达）
  idx.state.loadHangs[0].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(fg(view).auto === 0 && fg(view).counts.failed === 0 && fg(view).failedStreak === 0,
    '迟到结算不复活任何记账（零新链、零失败、零成功）');
  assert.ok(fg(view).nextAutoAt === 0 && view.clock.pending() === 0, '迟到结算不自启自动链（start 是显式动作）');
  assert.ok(L.api.fired === 1 && L.api.settled === 1, 'api 级发起 1（B）＝结算 1（abortAll 取消）');
  assert.ok(idx.state.loads === 2 && idx.state.syncs === 0, '迟到结算零新请求（工具侧计数与销毁时刻持平）');

  const entry = mods.find((m) => m.name === 'fgsync');
  entry.module.mount();                          // 重挂＝新会话
  view.zc.fgSync.start();
  assert.ok(view.clock.pending() === 1 && fg(view).nextAutoAt === view.clock.now() + 30000, '重挂后 start 恰 1 枚链定时器');
  view.zc.filters.sync = function () { syncFires += 1; return Promise.resolve(SYNC_OK); };
  view.clock.advance(30000);                     // 新会话恢复周期 1
  await flush();
  assert.ok(fg(view).auto === 1 && fg(view).failedStreak === 0, '新会话周期 1 照发（旧会话连败不遗留）');
  view.clock.advance(30000);                     // 恢复周期 2
  await flush();
  assert.ok(fg(view).auto === 2 && fg(view).failedStreak === 0 && view.clock.pending() === 1, '新会话周期 2 照发、稳态恰 1 枚定时器');
});

/* ======================================================================
 * 12. 探针契约：zcFiltersSync 单体自包含
 * ====================================================================== */
test('探针契约: 按 probes.cjs sync 规则单体截取 zcFiltersSync 进隔离 vm，resolve/reject 两时序均按取消形状结算', async () => {
  const { html } = H.assemble();
  const page = H.extractScript(html);
  const i = page.indexOf('function zcFiltersSync(');
  const j = page.indexOf('\n    }', i);
  assert.ok(i >= 0 && j > i, '签名未漂移（探针可截取）');
  const snippet = page.slice(i, j + 6);
  const snippetCode = snippet.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  assert.ok(snippetCode.indexOf('zcFiltersCancelled') === -1, '截取体代码不引用外部 helper（入口自包含；注释提及不算）');
  assert.ok(snippet.indexOf('code: "cancelled"') !== -1, '取消形状内联在场');

  const probeRun = async (rejectPath) => {
    const ctx = {
      ZC_FILTERS: { loaded: true },
      ZC_STATE: { generation: 0 },
      zcApi: { index: () => (rejectPath ? Promise.reject(new Error('mock')) : Promise.resolve({ ok: true, data: { unchanged: true } })) },
    };
    vm.runInNewContext(snippet, ctx);
    const p = ctx.zcFiltersSync();
    ctx.ZC_STATE.generation += 1;                // 探针时序：发起后立即换代
    return Promise.race([p.then((x) => x, () => 'rejected'), flush().then(() => 'pending')]);
  };
  const expected = { ok: false, code: 'cancelled', kind: '', unchanged: false, degraded: null, source: null, retryAtMs: null, changed: 0, reloaded: false, retryAt: null };
  for (const rejectPath of [false, true]) {
    const out = await probeRun(rejectPath);
    assert.ok(out && typeof out === 'object', (rejectPath ? 'reject' : 'resolve') + ' 时序有限结算（不悬挂），实测 ' + JSON.stringify(out === 'pending' ? 'pending' : out));
    for (const key of Object.keys(expected)) {
      assert.ok(out[key] === expected[key], (rejectPath ? 'reject' : 'resolve') + ' 时序取消形状字段 ' + key + ' ＝ ' + JSON.stringify(expected[key]) + '，实测 ' + JSON.stringify(out[key]));
    }
  }

  /* helper 不因内联变死函数：定义 1＋load 道调用 3 在册（注释剔除后按调用形参计数；fetchRest 的
     两处守卫走 finish(false,{code:"cancelled"}) 字面量，不经 helper，故总量＝4） */
  const src = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  const calls = code.match(/zcFiltersCancelled\s*\(/g) || [];
  assert.equal(calls.length, 4, 'zcFiltersCancelled 定义 1＋load 道调用 3 在册（helper 未死），实测 ' + calls.length);
});
