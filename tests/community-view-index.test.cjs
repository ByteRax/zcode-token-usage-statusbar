'use strict';
/* tests/community-view-index.test.cjs —— B1 全仓索引模型（src/community-view/48-filters.js 的
 * community_index 取数面）的离线回归，用例全部自带 community_index 工具桩（别名即失效），
 * 可逐字断言 community_index 的调用名与入参。
 * 覆盖：多页取全（pageCount 3 → 恰 3 次调用、入参逐字、按页序拼接不因到达序错乱、在途 ≤2）、
 * reload({refresh:true}) 首调带 force、缓存结算触发 90-boot 静默补发、sync() 入参恰
 * {action:"sync"}、增量并入（就地更新/插入后按索引序重排、计数入态、changed 计数）、
 * reloaded:true 转重拉、unchanged 零重画、索引为空时 sync 等同 reload、本地三种排序、
 * 计数来自索引（坏形状不入态）、truncated 结算、余页失败整体失败、迟到代次丢弃、
 * sync 失败静默（retryAt 透传不翻全局错误态）、repo: 车道仍走 community_search、
 * 服务端分页控件不在场。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、判空用 assert.ok(x === null)、
 * 一律 assert.ok(a === b, msg)（不把 DOM 节点当 actual/expected）。 */

const assert = require('node:assert/strict');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf } = H;

/* ---------- fixture ---------- */
const item = (n, title, extra) => Object.assign({
  number: n, title, state: 'open', user: 'u' + n, labels: [], comments: 0,
  kind: 'issue', status: 'open', merged: null, pull_request: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', draft: false,
}, extra || {});
const A = item(1, 'a', { updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', comments: 1 });
const B = item(2, 'b', { updated_at: '2026-01-03T00:00:00Z', created_at: '2026-01-02T00:00:00Z', comments: 3 });
const C = item(3, 'c', { updated_at: '2026-01-02T00:00:00Z', created_at: '2026-01-03T00:00:00Z', comments: 2 });
/* 索引序（updated 降序）：B(#2) > C(#3) > A(#1) */
const PAGE1 = [B, C, A];
const countsOf = (items) => ({ all: items.length, issues: items.length, prs: 0, open: items.length, closed: 0 });
const indexPage = (items, over) => Object.assign({
  ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200,
  total: items.length, items, counts: countsOf(items),
  truncated: false, complete: true, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network',
}, over || {});

const bootIndex = async (tool, opts) => H.boot(Object.assign({ community_index: tool, community_ready: { ok: true } }, opts || {}));

/* ======================================================================
 * 多页取全：pageCount N → 恰 N 次 community_index 调用、入参逐字、按页序拼接
 * ====================================================================== */
test('多页取全：pageCount=3 恰 3 次调用、入参逐字（首页不带 force、余页不带 force）、按页序拼接不因到达序错乱', async () => {
  const D = item(4, 'd', { updated_at: '2025-12-30T00:00:00Z' });
  const E = item(5, 'e', { updated_at: '2025-12-29T00:00:00Z' });
  const hang2 = hangTool();
  const tool = (input) => {
    const page = input && input.page ? input.page : 1;
    if (page === 2) return hang2;                       // 第 2 页挂起：第 3 页先回，拼接待第 2 页
    if (page === 3) return indexPage([E], { page: 3, total: 5 });
    /* 首页回包的 counts 是服务端全仓口径（信任原样入态），与首页切片条数无必然关系 */
    return indexPage(PAGE1, { pageCount: 3, total: 5, counts: { all: 5, issues: 5, prs: 0, open: 5, closed: 0 } });
  };
  const view = await bootIndex(tool);
  await flush();
  const calls = callsOf(view, 'community_index');
  assert.ok(calls.length === 3, '恰 3 次调用，实际 ' + calls.length);
  assert.ok(JSON.stringify(calls[0].input) === '{"action":"load","page":1}', '首页入参逐字：' + JSON.stringify(calls[0].input));
  assert.ok(JSON.stringify(calls[1].input) === '{"action":"load","page":2}', '第 2 页入参逐字');
  assert.ok(JSON.stringify(calls[2].input) === '{"action":"load","page":3}', '第 3 页入参逐字');
  assert.ok(view.phase() === 'loading', '第 2 页在途：整页未落地');
  assert.ok(view.zc.filters.rawItems().length === 0, '在途不落数据');
  hang2.resolve(indexPage([D], { page: 2, total: 5 }));
  await flush();
  assert.ok(view.phase() === 'ready', '拼齐后 ready');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1, 4, 5], '拼接＝页1+页2+页3（到达序不影响页序；updated 降序跨页递减使排序序＝页序）');
  assert.deepEqual(view.plain(view.state().communityCounts), { all: 5, issues: 5, prs: 0, open: 5, closed: 0 }, '计数取首页回包 counts');
});

test('并发 ≤2：pageCount=4 时余页同时在途至多 2 笔，第 4 页等有回包才发', async () => {
  const hang = hangTool();
  const tool = (input) => {
    const page = input && input.page ? input.page : 1;
    if (page === 1) return indexPage([], { pageCount: 4, total: 0 });
    return hang;   // 2/3/4 全挂起
  };
  const view = await bootIndex(tool);
  await flush();
  const pages = callsOf(view, 'community_index').map((c) => c.input.page);
  assert.deepEqual(view.plain(pages), [1, 2, 3], '在途恰 3 笔（首页＋余页 2 笔），第 4 页未发');
  view.tool('community_index', (input) => indexPage([], { page: input && input.page, pageCount: 4, total: 0 }));
  hang.resolve(indexPage([], { page: 2, pageCount: 4, total: 0 }));
  await flush();
  const after = callsOf(view, 'community_index').map((c) => c.input.page);
  assert.deepEqual(view.plain(after), [1, 2, 3, 4], '第 2 页回包后第 4 页才发（槽位释放）');
  assert.ok(view.phase() === 'empty', '取全后结算（空索引＝empty 相位）');
});

/* ======================================================================
 * force 与缓存后的静默补发
 * ====================================================================== */
test('reload({refresh:true}) 首调恰带 force:true；不带 refresh 的 reload 无 force 键', async () => {
  const view = await bootIndex((input) => indexPage(PAGE1));
  await flush();
  assert.ok(callsOf(view, 'community_index').length === 1, '启动恰一次 load');
  assert.ok(callsOf(view, 'community_index')[0].input.force === undefined, '普通 reload 不带 force');
  view.zc.filters.reload({ refresh: true });
  await flush();
  const calls = callsOf(view, 'community_index');
  assert.ok(calls.length === 2, '强制刷新恰多一次调用');
  assert.ok(JSON.stringify(calls[1].input) === '{"action":"load","page":1,"force":true}', 'force 入参逐字：' + JSON.stringify(calls[1].input));
});

test('首屏缓存命中（source=cache）→ 90-boot 静默补发恰一次 force 刷新；网络直出不补发', async () => {
  const cacheView = await bootIndex((input) => indexPage(PAGE1, { source: 'cache' }));
  await flush();
  const cacheCalls = callsOf(cacheView, 'community_index');
  assert.ok(cacheCalls.length === 2, '缓存命中补发一次，实际 ' + cacheCalls.length);
  assert.ok(JSON.stringify(cacheCalls[1].input) === '{"action":"load","page":1,"force":true}', '补发带 force:true');
  const netView = await bootIndex((input) => indexPage(PAGE1, { source: 'network' }));
  await flush();
  assert.ok(callsOf(netView, 'community_index').length === 1, '网络直出零补发');
});

/* ======================================================================
 * sync：入参、增量并入、reloaded 转重拉、unchanged 零重画、空索引等同 reload
 * ====================================================================== */
test('sync() 入参恰 {"action":"sync"}；增量并入：就地更新＋插入后按索引序重排，计数与 changed 入结算', async () => {
  let syncPayload = null;
  const view = await bootIndex((input) => {
    if (input && input.action === 'sync') return syncPayload;
    return indexPage(PAGE1);
  });
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1], '前置：索引序＝updated 降序');
  let notifyHits = 0;
  view.zc.filters.onChange(() => { notifyHits += 1; });
  const B2 = item(2, 'b updated', { updated_at: '2026-01-05T00:00:00Z', created_at: '2026-01-02T00:00:00Z', comments: 9 });
  const D = item(4, 'd new', { updated_at: '2026-01-02T12:00:00Z', created_at: '2026-01-04T00:00:00Z' });
  syncPayload = {
    ok: true, action: 'sync', changed: [B2, D], removed: [], unchanged: false, reloaded: false,
    counts: { all: 4, issues: 4, prs: 0, open: 4, closed: 0 }, truncated: false, complete: true,
    fetchedAt: '2026-12-29T00:01:00Z', cursor: '2026-01-05T00:00:00Z', source: 'network',
  };
  const pending = view.zc.filters.sync();
  await flush();
  const verdict = await pending;
  const syncCalls = callsOf(view, 'community_index').filter((c) => c.input.action === 'sync');
  assert.ok(syncCalls.length === 1, '恰一次 sync 调用');
  assert.ok(JSON.stringify(syncCalls[0].input) === '{"action":"sync"}', 'sync 入参逐字：' + JSON.stringify(syncCalls[0].input));
  assert.ok(verdict && verdict.ok === true && verdict.changed === 2 && verdict.reloaded === false, '结算 changed=2 reloaded=false');
  assert.ok(verdict.unchanged === false, 'unchanged=false');
  assert.ok(notifyHits === 1, '有变更恰通知一次，实际 ' + notifyHits);
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 4, 3, 1], '就地更新＋插入后按索引序重排');
  assert.ok(view.state().communityCounts.all === 4, '计数随 sync 回包刷新');
  assert.equal(view.zc.filters.rawItems()[0].title, 'b updated', '2 号条目就地替换（标题为新值）');
});

test('sync reloaded:true → 内部转一次 load page1 force:true 重拉（不弹提示），结算 reloaded=true', async () => {
  let syncPayload = { ok: true, action: 'sync', changed: [], removed: [], unchanged: false, reloaded: true };
  const view = await bootIndex((input) => {
    if (input && input.action === 'sync') return syncPayload;
    return indexPage(PAGE1);
  });
  await flush();
  const before = callsOf(view, 'community_index').length;
  const pending = view.zc.filters.sync();
  await flush();
  const verdict = await pending;
  const calls = callsOf(view, 'community_index');
  assert.ok(calls.length === before + 2, 'sync 一笔＋重拉一笔，实际 ' + (calls.length - before));
  assert.ok(JSON.stringify(calls[calls.length - 1].input) === '{"action":"load","page":1,"force":true}', '重拉＝load page1 force:true');
  assert.ok(verdict && verdict.ok === true && verdict.reloaded === true && verdict.changed === 0, '结算 reloaded=true');
  assert.ok(view.phase() === 'ready', '重拉后正常就绪');
});

test('sync unchanged：零重画（不通知订阅者）、数据引用不动、结算 changed=0 unchanged=true', async () => {
  const view = await bootIndex((input) => (input && input.action === 'sync'
    ? { ok: true, action: 'sync', changed: [], removed: [], unchanged: true, reloaded: false }
    : indexPage(PAGE1)));
  await flush();
  const snapshot = view.plain(view.zc.filters.rawItems());
  let notifyHits = 0;
  view.zc.filters.onChange(() => { notifyHits += 1; });
  const pending = view.zc.filters.sync();
  await flush();
  const verdict = await pending;
  assert.ok(verdict && verdict.ok === true && verdict.unchanged === true && verdict.changed === 0, '结算 unchanged=true changed=0');
  assert.ok(notifyHits === 0, '零通知（零重画），实际 ' + notifyHits);
  assert.deepEqual(view.plain(view.zc.filters.rawItems()), snapshot, '数据原样');
  assert.ok(callsOf(view, 'community_index').filter((c) => c.input.action === 'sync').length === 1, '恰一次 sync 调用');
});

test('索引为空（从未成功载入）时 sync 等同 reload()：发出的是 load page1（无 force）而非 sync', async () => {
  const hang = hangTool();
  const view = await bootIndex(hang);   // 启动取数挂起：索引未载入
  assert.ok(view.zc.filters.sync !== undefined, 'sync 接口在');
  const pending = view.zc.filters.sync();
  await flush();
  const calls = callsOf(view, 'community_index');
  assert.ok(calls.length === 2, 'sync 转为一次新取数');
  assert.ok(JSON.stringify(calls[1].input) === '{"action":"load","page":1}', '等同 reload：' + JSON.stringify(calls[1].input));
  assert.ok(calls.every((c) => c.input.action === 'load'), '未发 sync 调用');
  hang.resolve(indexPage(PAGE1));
  const verdict = await pending;
  assert.ok(verdict && verdict.ok === true, '结算沿用 reload 形状');
});

test('sync 失败静默：不翻全局错误态，retryAt（ISO 与毫秒）透传给前台同步退避', async () => {
  const retryAt = '2026-12-29T00:30:00Z';
  const view = await bootIndex((input) => (input && input.action === 'sync'
    ? { ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt }
    : indexPage(PAGE1)));
  await flush();
  assert.ok(view.phase() === 'ready', '前置：已就绪');
  const pending = view.zc.filters.sync();
  await flush();
  const verdict = await pending;
  assert.ok(verdict && verdict.ok === false, '失败结算');
  assert.ok(verdict.retryAt === retryAt, 'retryAt ISO 透传');
  assert.ok(verdict.retryAtMs === Date.parse(retryAt), 'retryAtMs 同源折算');
  assert.ok(view.phase() === 'ready', '自动同步失败不翻全局错误态');
  assert.equal(view.state().lastError, '', 'lastError 不被 sync 失败污染');
});

/* ======================================================================
 * 本地排序：updated/created/comments 全部降序＋稳定，零请求
 * ====================================================================== */
test('本地三种排序：updated/created/comments 语义对齐服务端 sort=<键>&direction=desc，切换零请求', async () => {
  const view = await bootIndex((input) => indexPage([A, B, C]));
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1], '缺省 updated 降序');
  const before = callsOf(view, 'community_index').length;
  view.zc.filters.setSort('created');
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [3, 2, 1], 'created 降序（3 号 01-03 最新）');
  view.zc.filters.setSort('comments');
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1], 'comments 降序（3/2/1 条）');
  view.zc.filters.setSort('updated');
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1], '切回 updated');
  assert.ok(callsOf(view, 'community_index').length === before, '排序切换零请求');
});

/* ======================================================================
 * 计数与 truncated
 * ====================================================================== */
test('计数来自索引 counts：坏形状不入态不显示（community_counts 零调用）', async () => {
  const view = await bootIndex((input) => indexPage(PAGE1, { counts: { all: 3, issues: 'x' } }));
  await flush();
  assert.equal(view.state().communityCounts, undefined, '坏 counts 不入态');
  for (const name of ['all', 'issues', 'prs', 'open', 'closed']) {
    const badge = view.el('zc-filters-cat-' + name).querySelector('.zc-filters-count');
    assert.ok(badge === null, name + ' 徽标隐藏');
  }
  assert.equal(callsOf(view, 'community_counts').length, 0, 'community_counts 退役：零调用');
});

test('truncated 结算：meta.truncated／totalCount 如实，complete 语义不进结算形状', async () => {
  const view = await bootIndex((input) => indexPage([A], { total: 250, truncated: true, complete: false }));
  await flush();
  const meta = view.zc.filters.meta();
  assert.ok(meta !== null && meta.truncated === true, 'meta.truncated=true');
  assert.ok(meta.totalCount === 250, 'meta.totalCount＝服务端总数');
  assert.ok(meta.count === 1, 'meta.count＝实际收录条数');
  assert.ok(view.zc.filters.state().page === 1, '页码恒 1');
});

/* ======================================================================
 * 失败与代次
 * ====================================================================== */
test('余页失败：整体按失败结算（kind 透传翻错误态），已收页不落地', async () => {
  const view = await bootIndex((input) => {
    const page = input && input.page ? input.page : 1;
    if (page === 2) return { ok: false, error: 'forbidden', kind: 'permission' };
    return indexPage(PAGE1, { pageCount: 2, total: 4 });
  });
  await flush();
  assert.ok(view.phase() === 'error', '余页失败翻错误态');
  assert.equal(view.state().lastError, 'forbidden', '错误码透传');
  assert.equal(view.state().lastErrorKind, 'permission', 'kind 透传');
  assert.ok(view.zc.filters.rawItems().length === 0, '已收首页不落地（整体失败）');
});

test('迟到代次：reload A 挂起后 reload B，A 的回包不落地不结算', async () => {
  const hangs = [];
  const view = await bootIndex(() => { const h = hangTool(); hangs.push(h); return h; });
  view.zc.filters.reload();
  await flush();
  hangs[0].resolve(indexPage([A]));
  await flush();
  assert.ok(view.phase() === 'loading', '旧代次回包被丢弃（仍在途）');
  assert.ok(view.zc.filters.rawItems().length === 0, '旧代次数据不落地');
  hangs[1].resolve(indexPage(PAGE1));
  await flush();
  assert.ok(view.phase() === 'ready', '当前代次回包生效');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [2, 3, 1], '数据＝当前代次回包');
});

/* ======================================================================
 * 搜索车道与服务端分页控件撤除
 * ====================================================================== */
test('搜索：本地车道覆盖全量索引；回车/按钮的全仓车道仍走 community_search；repo: 前缀零请求', async () => {
  const searchCalls = [];
  const view = await bootIndex((input) => indexPage(PAGE1), {
    community_search: (input) => { searchCalls.push(Object.assign({}, input)); return { ok: true, q: input && input.q, page: 1, perPage: 50, hasNext: false, totalPages: 1, totalCount: 0, incompleteResults: false, items: [] }; },
  });
  await flush();
  const input = view.el('zc-search-input');
  input.value = 'b';
  input.fire('input', {});
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [2], '本地车道命中索引条目（零工具调用）');
  assert.equal(searchCalls.length, 0, '打字阶段零搜索请求');
  input.value = 'repo:evil/x';
  input.fire('input', {});
  view.advance(80);
  await flush();
  view.click('#zc-search-repo');
  await flush();
  assert.equal(searchCalls.length, 0, 'repo: 前缀本地预检拦截，零请求');
  input.value = 'docs';
  input.fire('input', {});
  view.advance(80);
  await flush();
  view.click('#zc-search-repo');
  await flush();
  assert.equal(searchCalls.length, 1, '全仓车道恰一次 community_search');
  assert.deepEqual(view.plain(searchCalls[0]), { q: 'docs' }, '搜索词原样透传');
});

test('服务端分页控件不在场：主条与「筛选」浮层均无上一页/下一页，统计为「共 N 条」', async () => {
  const view = await bootIndex((input) => indexPage(PAGE1));
  await flush();
  assert.ok(view.el('zc-filters-prev') === null, '上一页撤除');
  assert.ok(view.el('zc-filters-next') === null, '下一页撤除');
  view.click('#zc-filters-toggle');
  await flush();
  assert.ok(view.el('zc-filters-prev') === null && view.el('zc-filters-next') === null, '浮层内翻页控件撤除');
  const stats = view.el('zc-filters-stats');
  assert.ok(stats !== null && stats.textContent.includes('共 3 条'), '统计＝共 N 条');
});

/* ======================================================================
 * 自动同步触发的整取走静默载入（主控集成补）：错误态自动重试不闪骨架、reloaded 重拉不闪列表
 * ====================================================================== */
test('错误态下自动同步的首取走静默载入：loading 相位不画骨架，错误卡与「重新同步」原地保留；失败回错误态', async () => {
  let fail = true;
  const hang = hangTool();
  const view = await bootIndex(() => (fail ? { ok: false, error: 'network_error', kind: 'offline', retryAt: null } : hang));
  await flush();
  assert.ok(view.phase() === 'error', '前置：首取失败落错误态');
  assert.ok(view.el('zc-retry') !== null, '前置：错误卡带重新同步');
  fail = false;
  const pending = view.zc.filters.sync();   // 索引为空 → 转首取（静默）
  await flush();
  assert.ok(view.phase() === 'loading', '转首取：相位 loading');
  assert.ok(view.qa('.zc-skel-lines.is-list .zc-skeleton-row').length === 0, '静默：不画骨架');
  assert.ok(view.el('zc-retry') !== null && view.el('zc-retry').textContent === '重新同步', '静默：错误卡原地保留（不闪屏）');
  assert.equal(callsOf(view, 'community_index').length, 2, '转首取恰一笔 load');
  hang.resolve({ ok: false, error: 'network_error', kind: 'offline', retryAt: null });
  const verdict = await pending;
  assert.ok(verdict && verdict.ok === false, '仍失败：按失败结算');
  assert.ok(view.phase() === 'error' && view.el('zc-retry') !== null, '回错误态');
  /* 标记复位：此后的手动重试照常画骨架 */
  fail = true;
  view.click('#zc-retry');
  assert.ok(view.phase() === 'loading', '手动重试：相位 loading');
  assert.ok(view.qa('.zc-skel-lines.is-list .zc-skeleton-row').length >= 1, '手动重试照常画骨架（静默标记已摘）');
});

test('reloaded 转重拉走静默载入：已展示列表原地保留、不闪骨架；回包后照常结算', async () => {
  const hang = hangTool();
  let loads = 0;
  const view = await bootIndex((input) => {
    if (input && input.action === 'sync') return { ok: true, action: 'sync', changed: [], removed: [], unchanged: false, reloaded: true };
    loads += 1;
    return loads >= 2 ? hang : indexPage(PAGE1);
  });
  await flush();
  assert.ok(view.qa('#zc-list .zc-thread-card').length === 3, '前置：三张卡在场');
  const pending = view.zc.filters.sync();
  await flush();
  assert.ok(view.phase() === 'loading', '重拉：相位 loading');
  assert.ok(view.qa('#zc-list .zc-thread-card').length === 3, '静默：已展示列表原地保留');
  assert.ok(view.qa('.zc-skel-lines.is-list .zc-skeleton-row').length === 0, '静默：不画骨架');
  hang.resolve(indexPage(PAGE1));
  const verdict = await pending;
  assert.ok(verdict && verdict.ok === true && verdict.reloaded === true, '结算 reloaded=true');
  assert.ok(view.phase() === 'ready' && view.qa('#zc-list .zc-thread-card').length === 3, '回包后照常就绪');
});
