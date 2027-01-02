'use strict';
/* tests/community-fix/FIX-006.test.cjs —— 保证过期请求结算（CR-02/03/12；48-filters 取数链）。
 * 卡面：换代（ZC_STATE.generation 变了）、卸载、早退路径下，每个在途 Promise 都要有限结算一次；
 * 取消结果统一形状 { ok:false, code:"cancelled", … }（与 probes.cjs sync 模式认的
 * x===undefined||x?.cancelled===true||x?.code==='cancelled' 兼容）；分页取消停止派发后续页并收敛
 * 外层 Promise；reloaded 内层过期不连带外层挂起；空页也结算；同步抛错也结算。
 * 时序：假请求按 B→A 顺序返回（后发先至）。断言「有限结束」一律走有界等待 waitFor（条件成立
 * 即返回、至多 3s、小步轮询），禁固定 sleep 碰运气。消费方适配面：52-chrome 的 syncing 标志
 * （取消释放、不弹失败 toast）、90-boot 首屏链（过期后仍走到 fgSync.start）与 silentLoad 摘除、
 * 68-fg-sync 的 inFlight（取消结算即释放、自动链照续）。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋假时钟＋可编程挂起桥）；
 * 断言写法遵守仓库约定：assert.ok(a === b, msg)、判空 assert.ok(x === null)。 */

const assert = require('node:assert/strict');

const H = require('../helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool, callsOf } = H;

/* ---------- fixture（与 community-view-index 同一套形状）---------- */
const item = (n, title, extra) => Object.assign({
  number: n, title, state: 'open', user: 'u' + n, labels: [], comments: 0,
  kind: 'issue', status: 'open', merged: null, pull_request: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', draft: false,
}, extra || {});
const A = item(1, 'a', { updated_at: '2026-01-01T00:00:00Z', comments: 1 });
const B = item(2, 'b', { updated_at: '2026-01-03T00:00:00Z', comments: 3 });
const C = item(3, 'c', { updated_at: '2026-01-02T00:00:00Z', comments: 2 });
/* 索引序（updated 降序）：B(#2) > C(#3) > A(#1) */
const PAGE1 = [B, C, A];
const numbersOf = (view) => plain(view.zc.filters.rawItems().map((i) => i.number));
const countsOf = (items) => ({ all: items.length, issues: items.length, prs: 0, open: items.length, closed: 0 });
const indexPage = (items, over) => Object.assign({
  ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200,
  total: items.length, items, counts: countsOf(items),
  truncated: false, complete: true, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network',
}, over || {});
const bootIndex = async (tool) => H.boot({ community_index: tool, community_ready: { ok: true } });
/* 每次调用产出独立挂起、按序记录的工具（B→A 后发先至的载体）：hangs[i] 即第 i+1 笔 */
const hangEach = (log) => (input) => { const h = hangTool(); if (log) log.push(h); return h; };
const unmountAll = (view) => {
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) {
    const m = view.zc.modules[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
};

/* ---------- 有界等待：条件成立即返回；至多 capMs（缺省 3s）；小步轮询 ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(label, fn, capMs) {
  const deadline = Date.now() + (capMs || 3000);
  for (;;) {
    let ok = false;
    try { ok = fn(); } catch (e) { ok = false; }
    if (ok) return true;
    if (Date.now() > deadline) throw new Error('waitFor 超时: ' + label);
    await flush();
    await sleep(5);
  }
}
/* 观测一个 Promise 的有限结算：绑定 settle 状态，waitFor 拿结果 */
function observe(p) {
  const box = { state: 'pending', value: undefined };
  box.settled = (label) => waitFor(label || 'promise settle', () => box.state !== 'pending').then(() => box);
  p.then(
    (v) => { box.state = 'resolved'; box.value = v; },
    (e) => { box.state = 'rejected'; box.value = e; }
  );
  return box;
}
const isCancelledShape = (v) => !!v && typeof v === 'object' && v.ok === false && v.code === 'cancelled';
/* 自动链已武装的观测面：stats().auto 是触发计数（非 started 标志），nextAutoAt>0 ＋ 定时器在册
   ＝ start() 已跑、单链已排表（zcFgAutoStart→zcFgAutoArm→zcFgAutoSchedule）。 */
const armWait = (view, label) => waitFor(label, () => plain(view.zc.fgSync.stats()).nextAutoAt > 0 && view.clock.pending() >= 1);

/* ======================================================================
 * reload 换代：旧代成功回包迟到（B→A 后发先至）
 * ====================================================================== */
test('reload 换代·成功回包迟到: 旧代 Promise 有限结算（boot then 跑到＝fgSync 武装）；不渲染不落数据不翻错误态', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  assert.ok(hangs.length === 1, '前置：boot 首屏挂起');
  const pB = view.zc.filters.reload();            // gen2（新代）
  await flush();
  assert.equal(view.state().generation, 2);
  assert.ok(hangs.length === 2, '前置：两笔挂起（首屏＋reload），实际 ' + hangs.length);
  const b = observe(pB);
  hangs[1].resolve(indexPage(PAGE1));              // B（新代）先回
  const bb = await b.settled('B settle');
  assert.ok(bb.value && bb.value.ok === true, '新代正常结算成功');
  assert.ok(view.phase() === 'ready', '新代就绪');
  assert.deepEqual(numbersOf(view), [2, 3, 1], '新代数据落地');
  hangs[0].resolve(indexPage([item(9, 'stale')], { source: 'network' }));   // A（旧代首屏）后回：成功回包
  await flush();
  /* 旧代成功回包不得覆盖新代：phase／数据保持 B 的 */
  assert.ok(view.phase() === 'ready', '旧代成功回包不覆盖 ready');
  assert.deepEqual(numbersOf(view), [2, 3, 1], '旧代数据不落地');
  assert.equal(view.state().lastError, '', '不翻错误态');
  /* 旧代首屏 Promise 有限结算的观测面：boot first.then 的 arm 分支已跑（fgSync.start 被执行）；
     修复前该 Promise 永久 pending，then 永不执行。 */
  await armWait(view, 'boot 首屏 Promise 结算（fgSync 武装）');
  assert.ok(view.clock.pending() === 1, '武装后恰 1 枚节拍定时器，实际 ' + view.clock.pending());
  assert.ok(callsOf(view, 'community_index').length === 2, 'source 非 cache：不触发静默补发（恰两笔）');
});

test('reload 换代·拒绝迟到: 旧代 reject 也结算为 cancelled（不向外抛网络拒绝），不翻错误态、不污染新代', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  assert.ok(hangs.length === 1, '前置：boot 首屏挂起');
  const pA = view.zc.filters.reload();            // gen2：将过期
  const pB = view.zc.filters.reload();            // gen3：新代
  await flush();
  assert.equal(view.state().generation, 3);
  assert.ok(hangs.length === 3, '前置：三笔挂起，实际 ' + hangs.length);
  const a = observe(pA);
  const b = observe(pB);
  hangs[2].resolve(indexPage(PAGE1));              // B 先回
  const bb = await b.settled('B settle');
  assert.ok(bb.value.ok === true && view.phase() === 'ready', '前置：新代就绪');
  hangs[1].reject(new Error('mock network'));      // A 后回：拒绝
  const aa = await a.settled('A settle on reject');
  assert.ok(aa.state === 'resolved', '结算走 resolve（网络拒绝不外抛）');
  assert.ok(isCancelledShape(aa.value), '旧代拒绝按 cancelled 结算：' + JSON.stringify(aa.value));
  assert.ok(view.phase() === 'ready', '拒绝不翻错误态（错误态归新代自有结算）');
  assert.equal(view.state().lastError, '', 'lastError 不被旧代拒绝污染');
  assert.deepEqual(numbersOf(view), [2, 3, 1], '数据保持新代');
});

/* ======================================================================
 * 分页换代：停发后续页＋收敛外层 Promise
 * ====================================================================== */
test('分页换代: 余页在途时换代，旧代外层 Promise 结算 cancelled，后续页停止派发，新代数据不污染', async () => {
  const view = await bootIndex((input) => indexPage(PAGE1));   // boot：单页即 ready
  await flush();
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  const pages = [];
  const hangs = {};
  let firstPage1 = true;
  view.tool('community_index', (input) => {
    const page = input && input.page ? input.page : 1;
    pages.push(page);
    if (page === 1) {
      /* 旧代（gen2）首页声明 4 页；换代后的 reload（gen3）单页即回 */
      if (firstPage1) { firstPage1 = false; return indexPage([], { pageCount: 4, total: 0 }); }
      return indexPage(PAGE1);
    }
    const h = hangTool();
    hangs[page] = h;
    return h;
  });
  const pA = view.zc.filters.reload();            // gen2：多页取数在途（页2、页3 在途）
  await flush();
  assert.deepEqual(plain(pages), [1, 2, 3], '前置：首页＋余页2、3 已发（在途 ≤2），页4 未发');
  const pB = view.zc.filters.reload();            // gen3：换代，单页立即回
  await flush();
  assert.ok(view.phase() === 'ready', '新代就绪');
  const b = observe(pB);
  const bb = await b.settled('B settle');
  assert.ok(bb.value.ok === true, '新代结算成功');
  const a = observe(pA);
  hangs[2].resolve(indexPage([], { page: 2, pageCount: 4, total: 0 }));   // 旧代页2 后回（成功回包）
  const aa = await a.settled('A settle on stale page2');
  assert.ok(isCancelledShape(aa.value), '旧代外层 Promise 收敛为 cancelled：' + JSON.stringify(aa.value));
  assert.deepEqual(plain(pages), [1, 2, 3, 1], '页4 停止派发（分页取消即停），实际 ' + JSON.stringify(pages));
  assert.ok(view.phase() === 'ready', '结算不翻错误态');
  assert.deepEqual(numbersOf(view), [2, 3, 1], '新代数据不被旧代污染');
});

/* ======================================================================
 * 卸载：abortAll（壳先卸载）→ 在途有限结算 cancelled；换代后再卸载同样收敛
 * ====================================================================== */
test('卸载结算: 在途 reload 经壳 unmount 的 abortAll 结算 cancelled（不翻错误态），定时器与监听清零', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  assert.ok(hangs.length === 1, '前置：首屏挂起');
  hangs[0].resolve(indexPage(PAGE1));              // 先让首屏就绪（boot.then 已跑，卸载后无迟到武装干扰）
  await flush();
  const pA = view.zc.filters.reload();
  await flush();
  assert.ok(hangs.length === 2, '前置：两笔调用，实际 ' + hangs.length);
  const a = observe(pA);
  unmountAll(view);                                // 壳最先卸载 → zcApi.abortAll()
  const aa = await a.settled('unmount settle');
  assert.ok(isCancelledShape(aa.value), '卸载（未换代）在途按 cancelled 结算：' + JSON.stringify(aa.value));
  assert.equal(view.state().lastError, '', '取消不写错误态');
  assert.ok(view.clock.pending() === 0, '卸载后零定时器（40-api 超时兜底随结算清），实际 ' + view.clock.pending());
  const docN = Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
  assert.ok(docN === 0, '卸载后 document 监听归零，实际 ' + docN);
});

test('卸载＋换代（S8 形状）: 先换代再 unmount，两笔在途都有限结算 cancelled，零残留定时器', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  hangs[0].resolve(indexPage(PAGE1));              // 首屏就绪（boot.then 已跑，卸载后无迟到武装干扰）
  await flush();
  const pA = view.zc.filters.reload();            // gen2
  const pB = view.zc.filters.reload();            // gen3
  await flush();
  assert.equal(view.state().generation, 3);
  const a = observe(pA);
  const b = observe(pB);
  unmountAll(view);
  const aa = await a.settled('A settle (stale+abort)');
  const bb = await b.settled('B settle (abort)');
  assert.ok(isCancelledShape(aa.value), '换代后在途卸载仍有限结算 cancelled（修复前永久 pending）：' + JSON.stringify(aa.value));
  assert.ok(isCancelledShape(bb.value), '当前代卸载按 cancelled 结算：' + JSON.stringify(bb.value));
  assert.ok(view.clock.pending() === 0, '零残留定时器，实际 ' + view.clock.pending());
});

/* ======================================================================
 * 空页与同步抛错：都有限结算
 * ====================================================================== */
test('空页结算: 空索引回包有限结算 ok:true、phase empty（空页不是 pending）', async () => {
  const view = await bootIndex((input) => indexPage([], { total: 0 }));
  await flush();
  assert.ok(view.phase() === 'empty', '前置：空索引落 empty');
  const o = observe(view.zc.filters.reload());
  const oo = await o.settled('empty page settle');
  assert.ok(oo.state === 'resolved' && oo.value && oo.value.ok === true, '空页 reload 有限结算成功');
  assert.ok(view.phase() === 'empty', '结算后仍 empty');
});

test('同步抛错: 桥消失使 zcApi.index 同步 throw，reload／sync 的早退路径都有限结算（不挂起）', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  hangs[0].resolve(indexPage(PAGE1));              // 首屏就绪（loaded=true，sync 走增量道）
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  delete view.window.zcode;                        // zcApiCall 同步抛 unsupported
  const pL = observe(view.zc.filters.reload());
  const pS = observe(view.zc.filters.sync());
  const ll = await pL.settled('load sync-throw settle');
  const ss = await pS.settled('sync sync-throw settle');
  assert.ok(ll.state === 'resolved' && ll.value && ll.value.ok === false && typeof ll.value.code === 'string',
    'reload 同步抛错有限结算: ' + JSON.stringify(ll.value));
  assert.ok(ss.state === 'resolved' && ss.value && ss.value.ok === false && typeof ss.value.code === 'string',
    'sync 同步抛错有限结算: ' + JSON.stringify(ss.value));
});

/* ======================================================================
 * sync 换代：resolve／reject 迟到都结算 cancelled；fg inFlight 释放、自动链照续、不计失败
 * ====================================================================== */
test('sync 换代·成功回包迟到: 旧代 sync 有限结算（probes.cjs sync 同场景）；fg inFlight 释放、链照续、零计失败、变更不并入', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  assert.ok(hangs.length === 1, '前置：首屏挂起');
  hangs[0].resolve(indexPage(PAGE1));              // 网络源：无静默补发
  await flush();
  await armWait(view, '自动链武装');
  assert.ok(view.clock.pending() === 1, '前置：稳态恰 1 枚节拍定时器，实际 ' + view.clock.pending());
  view.advance(30000);                             // 自动拍触发 → ZC.filters.sync()（挂起）
  await flush();
  const syncCalls = () => callsOf(view, 'community_index').filter((c) => c.input.action === 'sync');
  assert.ok(syncCalls().length === 1, '前置：自动拍恰发一笔 sync');
  const fgBefore = plain(view.zc.fgSync.stats());
  assert.ok(fgBefore.inFlight === true, '前置：fg inFlight 置起');
  const activityBefore = callsOf(view, 'community_activity').length;   // 挂载武装的既有一次
  const pB = view.zc.filters.reload();            // 换代源：在途 sync 过期
  await flush();
  const b = observe(pB);
  /* 在途 sync 的回包此刻才到（成功形状、带变更）——修复前旧代 sync 永久 pending、inFlight 卡死 */
  hangs[1].resolve({
    ok: true, action: 'sync', changed: [item(9, 'stale change', { updated_at: '2026-01-09T00:00:00Z' })],
    removed: [], unchanged: false, reloaded: false,
    truncated: false, complete: true, source: 'network',
  });
  /* fg 面观测：inFlight 释放、不计失败、链照续（旧代结算不依赖换代 reload 的回包；
     pending 定时器含换代 reload 在途的 40-api 超时兜底，不按恰好 1 断言） */
  await waitFor('fg inFlight 释放＋链续表', () => {
    const s = plain(view.zc.fgSync.stats());
    return s.inFlight === false && s.nextAutoAt > 0;
  });
  const fgAfter = plain(view.zc.fgSync.stats());
  assert.ok(fgAfter.counts.failed === fgBefore.counts.failed, '取消不计失败（failed 恒定）');
  assert.ok(fgAfter.failedStreak === 0, 'failedStreak 不增');
  assert.ok(fgAfter.nextAutoAt > 0, '自动链已续（nextAutoAt 在表）');
  assert.deepEqual(numbersOf(view), [2, 3, 1], '旧代 sync 变更不并入（数据不被污染）');
  assert.equal(callsOf(view, 'community_activity').length, activityBefore, '取消不触发弹幕池刷新（武装计数不变）');
  hangs[2].resolve(indexPage(PAGE1));              // 换代 reload 的页1 正常回
  const bb = await b.settled('B reload settle');
  assert.ok(bb.value.ok === true, '换代 reload 正常结算');
  view.advance(30000);                             // 链照续的正面证据：下一拍 sync 照发
  await flush();
  assert.ok(syncCalls().length === 2, '自动链未被旧代中断：下一拍 sync 照发，实际 ' + syncCalls().length);
});

test('sync 换代·拒绝迟到: 旧代 sync reject 也有限结算、不计失败、链照续', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  hangs[0].resolve(indexPage(PAGE1));
  await flush();
  await armWait(view, '自动链武装');
  view.advance(30000);
  await flush();
  const syncCalls = () => callsOf(view, 'community_index').filter((c) => c.input.action === 'sync');
  assert.ok(syncCalls().length === 1, '前置：自动拍已发');
  const fgBefore = plain(view.zc.fgSync.stats());
  const pB = view.zc.filters.reload();            // 换代
  await flush();
  const b = observe(pB);
  hangs[1].reject(new Error('mock network'));      // 旧代 sync 拒绝
  await waitFor('fg inFlight 释放＋链续表', () => {
    const s = plain(view.zc.fgSync.stats());
    return s.inFlight === false && s.nextAutoAt > 0;
  });
  const fgAfter = plain(view.zc.fgSync.stats());
  assert.ok(fgAfter.counts.failed === fgBefore.counts.failed && fgAfter.failedStreak === 0,
    '拒绝迟到同样不计失败（按取消口径）');
  hangs[2].resolve(indexPage(PAGE1));              // 换代 reload 的页1 正常回
  const bb = await b.settled('B settle');
  assert.ok(bb.value.ok === true, '换代 reload 正常结算');
  view.advance(30000);
  await flush();
  assert.ok(syncCalls().length === 2, '链照续，实际 ' + syncCalls().length);
});

/* ======================================================================
 * sync reloaded：内层 load 过期不连带外层挂起
 * ====================================================================== */
test('sync reloaded 内层过期: 外层 sync Promise 有限结算 cancelled（修复前连带永久 pending）；silentLoad 不卡', async () => {
  const reloaded = { ok: true, action: 'sync', changed: [], removed: [], unchanged: false, reloaded: true };
  const view = await bootIndex((input) => (input && input.action === 'sync' ? reloaded : indexPage(PAGE1)));
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  const hangs = [];
  view.tool('community_index', (input) => {
    if (input && input.action === 'sync') return reloaded;
    const h = hangTool();
    hangs.push({ input: Object.assign({}, input), h });
    return h;
  });
  const pS = view.zc.filters.sync();              // reloaded:true → 内层 load({refresh:true}) 挂起
  await flush();
  assert.ok(hangs.length === 1 && hangs[0].input.force === true, '前置：内层 force 重拉在途');
  const pB = view.zc.filters.reload();            // 换代：内层重拉过期（内层 load 自增过一代）
  await flush();
  assert.equal(view.state().generation, 4);        // boot 1 → sync 2 → 内层重拉 3 → 本笔 reload 4
  const s = observe(pS);
  const b = observe(pB);
  hangs[0].h.resolve(indexPage(PAGE1, { source: 'network' }));   // 内层回包（对内层而言已过期）
  hangs[1].h.resolve(indexPage(PAGE1));            // 换代 reload 的页1 正常回
  const ss = await s.settled('outer sync settle');
  await b.settled('B settle');
  assert.ok(ss.state === 'resolved' && isCancelledShape(ss.value),
    '外层 sync Promise 有限结算 cancelled（内层过期不连带外层挂起）: ' + JSON.stringify(ss.value));
  assert.ok(ss.value.reloaded === true, 'reloaded 标记保留（结算形状沿用 reload 映射）');
  assert.ok(view.phase() === 'ready', '不翻错误态');
  /* silentLoad 不卡：内层取消结算后标记已摘——新 reload 的 loading 相位照常画骨架（#zc-retry 在场） */
  const hang2 = hangTool();
  view.tool('community_index', hang2);
  view.zc.filters.reload();
  await flush();
  assert.ok(view.q('#zc-retry') !== null, 'silentLoad 已摘：loading 相位骨架照画（修复前标记卡 true 被压制）');
  hang2.resolve(indexPage(PAGE1));
  await flush();
  assert.ok(view.phase() === 'ready', '收尾就绪');
});

/* ======================================================================
 * 90-boot 首屏链：首屏过期后仍走到 fgSync.start（修复前 then 永不执行）
 * ====================================================================== */
test('首屏过期: boot 首屏 Promise 被换代后有限结算，fgSync.start 照常执行（自动链武装），cache 源不补发', async () => {
  const hangs = [];
  const view = await bootIndex(hangEach(hangs));
  await flush();
  assert.ok(hangs.length === 1, '前置：首屏挂起');
  const s0 = plain(view.zc.fgSync.stats());
  assert.ok(s0.nextAutoAt === 0, '前置：首屏未结算时自动链未武装');
  const pB = view.zc.filters.reload();            // 换代：首屏过期
  await flush();
  hangs[0].resolve(indexPage(PAGE1, { source: 'cache' }));   // 旧首屏回包（cache 源成功形状）
  /* 修复点：首屏 Promise 有限结算 → boot 的 then 跑 → fgSync.start 执行（修复前 then 永不执行） */
  await armWait(view, 'fgSync.start 被执行');
  assert.ok(plain(view.zc.fgSync.stats()).nextAutoAt > 0, '自动链武装（节拍在表）');
  assert.ok(callsOf(view, 'community_index').length === 2, 'cache 源回包按取消结算：不触发静默补发（恰首屏＋reload 两笔）');
  hangs[1].resolve(indexPage(PAGE1));
  await flush();
  const b = observe(pB);
  const bb = await b.settled('B settle');
  assert.ok(bb.value.ok === true, '换代 reload 正常结算');
  assert.ok(view.phase() === 'ready', '新代就绪');
  view.advance(30000);
  await flush();
  assert.ok(callsOf(view, 'community_index').filter((c) => c.input.action === 'sync').length === 1,
    '自动链在跑：30s 后第一拍 sync 照发');
});

/* ======================================================================
 * 52-chrome 手动同步：syncing 标志随取消结算释放、不弹失败 toast、防重入解除
 * ====================================================================== */
test('手动同步取消: syncing 标志释放（旋转摘、可再次点按）、不弹失败 toast（修复前标志卡 true 永久防重入）', async () => {
  const view = await bootIndex((input) => indexPage(PAGE1));
  await flush();
  assert.ok(view.phase() === 'ready', '前置：就绪');
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);
  const hang = hangTool();
  view.tool('community_index', hang);
  view.click('#zc-sync-btn');                     // 手动同步：reload({refresh:true}) 挂起
  await flush();
  assert.ok(toasts.indexOf('正在同步 GitHub 全仓库 Issues & PRs...') >= 0, '前置：开始 toast');
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') !== null, '前置：旋转在');
  view.zc.filters.reload();                        // 换代源：手动同步被过期
  await flush();
  hang.resolve(indexPage(PAGE1, { source: 'network' }));   // 迟到成功回包
  await waitFor('syncing 释放（旋转摘除）', () => view.q('#zc-sync-btn .zc-sync-spinner') === null);
  assert.ok(toasts.indexOf('暂无法连接 GitHub 同步，请稍后重试。') === -1,
    '取消不弹失败 toast，实际 toasts=' + JSON.stringify(toasts));
  /* 防重入解除：再次点按能发出新请求 */
  const before = callsOf(view, 'community_index').length;
  const done = hangTool();
  view.tool('community_index', done);
  view.click('#zc-sync-btn');
  await flush();
  assert.ok(callsOf(view, 'community_index').length === before + 1,
    'syncing 已释放：二次点按发出新请求（修复前被永久防重入挡住）');
  done.resolve(indexPage(PAGE1));
  await flush();
  assert.ok(toasts.some((t) => t.indexOf('已同步') === 0), '二次同步正常完成 toast');
});
