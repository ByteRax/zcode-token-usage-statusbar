'use strict';
/* tests/community-fix/FIX-007.test.cjs —— 恢复自动刷新链（68-fg-sync 每轮 runId＋复用在途）页面侧举证。
 * 卡面验收：自动 A、手动 B、隐藏再显示 C，A 迟到（取消结算）不得清除 C；前台仅一条链，
 * 后台无周期请求，错误退避正常恢复。
 * 语义裁定（卡面「复用在途，手动和写后优先」落地口径）：
 *   · 每轮 runId：自动拍／聚焦边沿每次触发自增 ZC_FG.runId，finish/reject 闭包捕获归属轮次；
     只有「runId 相符且 inFlight 仍在」的当前代能清 inFlight、记账、续链——hidden 停止（zcFgStop）、
     卸载、换代后的迟到结算整包静默丢弃（不清新代标志、不重排下一拍、不记账、不刷弹幕）。
 *   · 手动 B 另起：手动同步＝reload({refresh:true}) 强制刷新，语义不降级为等待自动 A 的增量 sync；
     在途自动 A 由 48-filters 代次守卫按 FIX-006 取消契约静默终结（fg 侧不计失败、链照续）。
 *   · 复用在途：自动拍到点／聚焦边沿遇「任何在途」（自有 inFlight/pending，或手动／写后优先源
     zcFgPriorityWrap 登记的 extRuns）一律让位顺延整间隔——不发新拍、不使 gen++ 打断在途者；
     手动（52-chrome）与写后（60-composer／72-pr-submit）优先。
 *   · §15.2 数值与接口面原样保留：30s 节拍、5s 聚焦冷却、退避 [15,30,60,120,300]±10%、
     retryAt 优先、hidden/closed 零定时器、稳态恰 1 枚链定时器（本文件用 ZC.fgSync 语义自有断言，
     交叉面见 community-view-auto-sync／community-view-foreground-sync）。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋mock 桥/网络）；
 * 迟到回包用 hangTool 手工结算（零固定 sleep）；自动 A 用 ZC.filters.sync 桩（脱离 abortAll
 * 可达范围，才能构造「hidden→visible 间隙之后才到达的迟到取消结算」这一竞窗——真实链路上
 * abortAll 在 hidden 边沿即结算，竞窗不可达；桩与真实 Promise 走同一 finish 消费面）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool, SRC_DIR } = H;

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
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const toggle = (view) => { fireVis(view, 'hidden'); fireVis(view, 'visible'); };
const fg = (view) => plain(view.zc.fgSync.stats());
const spinnerOn = (view) => view.q('#zc-sync-btn .zc-sync-spinner') !== null;
/* 注入假钟＋重挂 fgsync＋start：会话锚（冷却基准、nextAutoAt）全部落到假钟零刻（armAuto 同款） */
function armFg(view) {
  view.zc.fgSync.clock(() => view.clock.now());
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  assert.ok(entry !== undefined, '前置：fgsync 模块在册');
  entry.module.unmount();
  entry.module.mount();
  view.zc.fgSync.start();
}
/* community_index 桩：load 按需挂起（hangLoad 置位后每笔 load 挂起并记录），sync 可选挂起并计数 */
function indexTool() {
  const state = { hangLoad: false, hangSync: false, loadHangs: [], syncHangs: [], loads: 0, syncs: 0 };
  const tool = (input) => {
    if (input && input.action === 'sync') {
      state.syncs += 1;
      if (state.hangSync) { const h = hangTool(); state.syncHangs.push(h); return h; }
      return { ok: true, action: 'sync', changed: [], removed: [], unchanged: true, reloaded: false };
    }
    state.loads += 1;
    if (state.hangLoad) { const h = hangTool(); state.loadHangs.push(h); return h; }
    return indexPage(PAGE1);
  };
  tool.state = state;
  return tool;
}

/* ======================================================================
 * 验收主线：自动 A → 手动 B → 隐藏 → 显示 C；A 迟到（取消结算）不清 C
 * ====================================================================== */
test('A 迟到不清 C: 自动A在途→手动B→隐藏→显示C，A 的迟到取消结算不清 C 的 inFlight／下一拍／记账；前台仅一条链', async () => {
  const idx = indexTool();
  const toasts = [];
  const view = await H.boot({ community_index: idx, community_ready: { ok: true } });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  view.zc.composer.toast = (t) => toasts.push(t);
  armFg(view);
  let syncFires = 0;
  const syncHang = hangTool();
  view.zc.filters.sync = function () { syncFires += 1; return syncHang; };   /* A 桩：脱离 abortAll 可达范围 */

  view.clock.advance(30000);                     // 自动拍 A 触发
  await flush();
  assert.ok(syncFires === 1 && fg(view).inFlight === true, '前置：A 在途');
  assert.ok(view.clock.pending() === 0, '前置：在途期间链不在表（零叠加拍，A 桩无 api 计时器）');

  idx.state.hangLoad = true;
  view.click('#zc-sync-btn');                    // 手动 B：另起 reload({refresh:true})（强制刷新语义）
  await flush();
  assert.ok(spinnerOn(view) && idx.state.loadHangs.length === 1, '前置：手动 B 在途（旋转在）');

  view.clock.advance(6000);                      // t=36000：越过 A 的 5s 聚焦冷却锚
  fireVis(view, 'hidden');                       // 停止：A 的链清表、B 被 abortAll 取消
  assert.ok(view.clock.pending() === 0, 'hidden 零定时器（链表清、B 的兜底被 abortAll 清）');
  await flush();                                 // 隐藏期间 B 的取消结算收敛（extRuns 归零）
  fireVis(view, 'visible');                      // 显示：边沿 C（恢复路径）＋自动链续表
  await flush();
  assert.ok(idx.state.loadHangs.length === 2 && fg(view).inFlight === true, '前置：C 在途（新 reload 挂起）');
  assert.ok(fg(view).counts.stopped === 1, '前置：hidden 停止计 1');
  assert.ok(spinnerOn(view) === false, 'B 已随取消静默收尾（旋转摘除）');
  assert.ok(toasts.indexOf('暂无法连接 GitHub 同步，请稍后重试。') === -1, 'B 取消不弹失败 toast');
  const armedNext = fg(view).nextAutoAt;
  assert.ok(view.clock.pending() === 2 && armedNext === view.clock.now() + 30000,
    '前置：链续表恰 1 枚（＋C 的 api 兜底 1），nextAutoAt=显示时刻+30s');

  view.clock.advance(4000);                      // t=40000：与显示时刻错开，旧代续链重排才可辨
  syncHang.resolve({ ok: false, code: 'cancelled' });   // A 的取消结算「迟到」到达
  await flush();
  assert.ok(fg(view).inFlight === true, 'A 迟到取消不清 C 的 inFlight（修复前被误清为 false）');
  assert.ok(fg(view).nextAutoAt === armedNext, 'A 迟到取消不重排下一拍（修复前旧代 zcFgAutoAfter 改写锚点）');
  assert.ok(fg(view).counts.failed === 0 && fg(view).failedStreak === 0 && fg(view).backoffUntil === 0,
    '取消不计失败（failed／failedStreak／退避锚恒定）');

  idx.state.loadHangs[1].resolve(indexPage(PAGE1));     // C 成功回包
  await flush();
  assert.ok(fg(view).counts.succeeded === 1, 'C 的结算落在当前代（修复前被 A 的迟到 finish 抢占丢弃）');
  assert.ok(fg(view).inFlight === false, 'C 正常收尾');

  view.clock.advance(30000);                     // 链照续：下一拍照发（前台恰一条链的正面证据）
  await flush();
  assert.ok(syncFires === 2, 'C 结算后链照续，实际 sync 拍数 ' + syncFires);
  assert.ok(fg(view).counts.failed === 0 && fg(view).failedStreak === 0 && fg(view).backoffUntil === 0,
    '全程零失败记账（迟到取消整包静默）');
  syncHang.resolve({ ok: true, unchanged: true, changed: 0, reloaded: false });
  await flush();
  assert.ok(view.clock.pending() === 1, '终态稳态恰 1 枚链定时器');
});

/* ======================================================================
 * 复用在途：自动拍让位手动 B（手动优先，gen++ 不打断）
 * ====================================================================== */
test('手动优先·自动拍让位: 手动 B 在途时自动拍到点不发新拍（不使 gen++ 打断 B），B 正常落地后链照续', async () => {
  const idx = indexTool();
  idx.state.hangSync = true;
  const view = await H.boot({ community_index: idx, community_ready: { ok: true } });
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);
  armFg(view);

  idx.state.hangLoad = true;
  view.click('#zc-sync-btn');                    // 手动 B 在途
  await flush();
  assert.ok(spinnerOn(view) && idx.state.loadHangs.length === 1, '前置：B 在途');

  view.clock.advance(30000);                     // 自动拍到点
  await flush();
  assert.ok(idx.state.syncs === 0, '自动拍让位：零新拍（修复前发 sync 使 gen++ 打断 B）');
  assert.ok(fg(view).counts.skippedPriority === 1, '让位计 skippedPriority 1');
  assert.ok(spinnerOn(view), 'B 未被打断（旋转仍在）');

  idx.state.loadHangs[0].resolve(indexPage(PAGE1));     // B 成功回包
  await flush();
  assert.ok(view.phase() === 'ready', 'B 正常落地（修复前被 gen++ 取消成 cancelled，数据不落）');
  assert.ok(spinnerOn(view) === false, 'B 自己的结算摘旋转');
  assert.ok(toasts.some((t) => t.indexOf('已同步') === 0), 'B 完成 toast 在场');

  view.clock.advance(30000);                     // 优先窗过后链照续
  await flush();
  assert.ok(idx.state.syncs === 1 && fg(view).inFlight === true, 'B 落地后自动拍照发（链未死）');
});

/* ======================================================================
 * 复用在途：聚焦边沿让位手动 B
 * ====================================================================== */
test('手动优先·边沿让位: 手动 B 在途时 hidden→visible 边沿不另起刷新，B 完整结算；链节拍不受影响', async () => {
  const idx = indexTool();
  idx.state.hangSync = true;
  const view = await H.boot({ community_index: idx, community_ready: { ok: true } });
  await flush();
  armFg(view);
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);

  idx.state.hangLoad = true;
  view.click('#zc-sync-btn');                    // 手动 B 在途
  await flush();
  assert.ok(idx.state.loadHangs.length === 1, '前置：B 在途');
  view.clock.advance(6000);                      // 越过 mount 冷却锚
  toggle(view);                                  // hidden→visible：边沿遇优先源
  await flush();
  assert.ok(idx.state.loads === 2, '边沿让位：零新刷新（修复前边沿 reload 使 gen++ 打断 B），load=' + idx.state.loads);
  assert.ok(spinnerOn(view), 'B 未被打断');

  idx.state.loadHangs[0].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(view.phase() === 'ready' && toasts.some((t) => t.indexOf('已同步') === 0), 'B 完整结算（不被边沿取消）');

  view.clock.advance(24000);                     // t=30000：链节拍照常
  await flush();
  assert.ok(idx.state.syncs === 1, '节拍照发（B 落地后链健康）');
});

/* ======================================================================
 * 旧代迟到「成功形状」同样不得记账／刷弹幕（runId 归属的防御纵深）
 * ====================================================================== */
test('旧代成功形状迟到: A 的成功回包迟到（对 C 而言是旧代）不记账、不刷弹幕池、不改链锚；C 照常结算', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_ready: { ok: true } });
  await flush();
  armFg(view);
  let syncFires = 0;
  const syncHang = hangTool();
  view.zc.filters.sync = function () { syncFires += 1; return syncHang; };
  const activityBefore = view.calls.filter((c) => c.name === 'community_activity').length;

  view.clock.advance(30000);
  await flush();
  assert.ok(syncFires === 1 && fg(view).inFlight === true, '前置：A 在途');
  view.clock.advance(6000);                      // t=36000
  idx.state.hangLoad = true;
  toggle(view);                                  // 显示 C（恢复/边沿路径）
  await flush();
  assert.ok(idx.state.loadHangs.length === 1 && fg(view).inFlight === true, '前置：C 在途');

  syncHang.resolve({ ok: true, unchanged: false, changed: 2, reloaded: false });   // 旧代「成功」迟到
  await flush();
  assert.ok(fg(view).inFlight === true, '旧代成功不清 C 的 inFlight');
  assert.ok(fg(view).counts.succeeded === 0 && fg(view).counts.unchanged === 0, '旧代成功不记账');
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === activityBefore,
    '旧代「有变更」不触发弹幕池刷新（修复前 changed>0 会刷）');
  assert.ok(fg(view).nextAutoAt === 66000, '链锚不被旧代续链改写');

  idx.state.loadHangs[0].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(fg(view).counts.succeeded === 1, 'C 正常记账');
  assert.ok(view.calls.filter((c) => c.name === 'community_activity').length === activityBefore,
    '边沿结算不刷弹幕池（口径照旧）');
});

/* ======================================================================
 * 退避与冷却回归：retryAt 优先、窗口内零拍、成功复位（修复后行为照旧）
 * ====================================================================== */
test('退避恢复: 冷却 5s 照旧；失败学 retryAt（优先于阶梯）、窗口内零拍；恢复后成功复位回整间隔', async () => {
  const idx = indexTool();
  const view = await H.boot({ community_index: idx, community_ready: { ok: true } });
  await flush();
  armFg(view);
  toggle(view);                                  // t=0：mount 锚冷却内
  await flush();
  assert.ok(fg(view).counts.skippedInterval === 1 && idx.state.loads === 1, '聚焦冷却 5s：跳过零请求');

  const retryIso = new Date(Date.now() + 3600000).toISOString();
  view.zc.filters.sync = () => Promise.resolve({ ok: false, error: 'rate_limited', kind: 'limited', retryAt: retryIso });
  view.clock.advance(30000);
  await flush();
  const s1 = fg(view);
  assert.ok(s1.failedStreak === 1 && s1.counts.failed === 1, '失败计连败');
  assert.ok(s1.nextAutoAt === s1.backoffUntil && s1.backoffUntil > view.clock.now() + 3000000,
    'retryAt 优先：下一拍＝retryAt 折算锚（≈+1h）');

  view.clock.advance(60000);                     // 仍在服务端窗口内（链排到窗口边界，中途不触发）
  await flush();
  assert.ok(idx.state.syncs === 0 && view.clock.pending() === 1 &&
    fg(view).nextAutoAt === fg(view).backoffUntil, '退避窗口内零拍（单链等待窗口边界）');

  view.zc.filters.sync = () => Promise.resolve({ ok: true, unchanged: true, changed: 0, reloaded: false });
  view.clock.advance(3600000);                   // 越过窗口
  await flush();
  const s2 = fg(view);
  assert.ok(s2.failedStreak === 0, '成功复位连败');
  assert.ok(s2.nextAutoAt === view.clock.now() + 30000, '恢复后回整间隔 30s');
});

/* ======================================================================
 * 静态守卫：runId 归属、优先源接线、纯度与接口面
 * ====================================================================== */
test('静态: 68-fg-sync runId 归属判定在册；52-chrome／60-composer／72-pr-submit 优先源接线在册；纯度与接口面不变', () => {
  const read = (name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
  const fgSrc = read('68-fg-sync.js');
  const code = fgSrc.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  assert.ok(code.indexOf('setInterval') === -1, '零 setInterval（单链不变）');
  assert.ok(code.indexOf('myRun !== ZC_FG.runId') !== -1, 'runId 归属判定在册（finish/reject 双路）');
  assert.ok(code.indexOf('zcFgPriorityWrap') !== -1, '优先源登记 helper 在册');
  assert.ok(code.indexOf('skippedPriority') !== -1, '让位计数在册');
  assert.ok(code.indexOf('ZC_FG_AUTO_INTERVAL_MS = 30000') !== -1, '节拍 30s 不变');
  assert.ok(code.indexOf('ZC_FG_MIN_INTERVAL_MS = 5000') !== -1, '冷却 5s 不变');
  assert.ok(code.indexOf('ZC_FG_BACKOFF_STEPS_MS = [15000, 30000, 60000, 120000, 300000]') !== -1, '退避五档不变');
  for (const key of ['minIntervalMs', 'intervalMs', 'backoffStepsMs', 'start:', 'stop:', 'stats:', 'clock:']) {
    assert.ok(code.indexOf(key) !== -1, '接口面保留：' + key);
  }
  assert.ok(read('52-chrome.js').indexOf('zcFgPriorityWrap(res)') !== -1, '手动同步登记优先源（52-chrome）');
  const composer = read('60-composer.js');
  assert.ok(composer.indexOf('zcFgPriorityWrap(ZC.filters.reload({ refresh: true }))') !== -1, '写后联动登记优先源（60-composer）');
  assert.ok(read('72-pr-submit.js').indexOf('zcFgPriorityWrap(ZC.filters.reload({ refresh: true }))') !== -1, '写后联动登记优先源（72-pr-submit）');
});
