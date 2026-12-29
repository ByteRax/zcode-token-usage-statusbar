'use strict';
/* tests/community-view-filters.test.cjs —— 分类筛选（src/community-view/48-filters.js +
 * 13-css-filters.js、40-api.js 读链错误词汇、30-state.js lastErrorKind）的离线回归。
 * B1 全仓索引模型口径：五分段磁性 tablist（all/issues/prs/open/closed，closed＝closed 或
 * merged 两类合一）＋分段计数徽标（来自索引回包的 counts，community_counts 已退役）＋
 * [筛选] 浮层（排序/标签/本地条/统计收进 #zc-dialog，与设置浮层互斥；服务端翻页控件已撤，
 * 统计为「共 N 条」）＋[‖ 暂停双轨]（与弹幕控制条同一暂停状态）。切分类/排序/标签全在
 * 本地做，零请求；取数入口 reload 走 community_index load page 1（测试经夹具别名用
 * community_list 夹具供数，调用记录同名同入参）。
 * 保留的原有覆盖：classify 互斥（开放+关闭+合并之和＝可判定条目数、unknown 不落）、防御式归一、
 * 初始请求恰为空对象、reload 代次丢弃/cancelled 静默、标签客户端过滤、错误文案按 kind、
 * onChange 订阅、unmount 释放、静态守卫与词条对齐。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、判空用 assert.ok(x === null)、
 * 不固定 sleep 后断言（假时钟 advance / setImmediate flush）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

/* ---------- 混合 fixture：issue 开/关、PR 开/草稿/已合并/已关闭未合并/unknown、已删除作者 ---------- */
const ITEM_IO = { number: 1, title: 'issue open', state: 'open', user: 'a', labels: ['bug'], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null };
const ITEM_IC = { number: 2, title: 'issue closed', state: 'closed', user: 'b', labels: ['bug', 'gui'], comments: 1, kind: 'issue', status: 'closed', merged: null, pull_request: null };
const ITEM_PO = { number: 3, title: 'pr open', state: 'open', user: 'c', labels: [], comments: 2, kind: 'pull', status: 'open', draft: false, merged: false, pull_request: { merged_at: null } };
const ITEM_PD = { number: 4, title: 'pr draft', state: 'open', user: 'c', labels: ['wip'], comments: 0, kind: 'pull', status: 'open', draft: true, merged: false, pull_request: { merged_at: null } };
const ITEM_PM = { number: 5, title: 'pr merged', state: 'closed', user: 'd', labels: [], comments: 3, kind: 'pull', status: 'merged', draft: false, merged: true, pull_request: { merged_at: '2026-12-01T00:00:00Z' } };
const ITEM_PC = { number: 6, title: 'pr closed', state: 'closed', user: 'e', labels: ['bug'], comments: 1, kind: 'pull', status: 'closed', draft: false, merged: false, pull_request: { merged_at: null } };
const ITEM_PU = { number: 7, title: 'pr unknown', state: 'closed', user: 'f', labels: [], comments: 0, kind: 'pull', status: 'unknown', draft: false, merged: null, pull_request: {} };
const ITEM_GUEST = { number: 8, title: 'guest', state: 'open', user: null, labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null };
const MIXED_ITEMS = [ITEM_IO, ITEM_IC, ITEM_PO, ITEM_PD, ITEM_PM, ITEM_PC, ITEM_PU, ITEM_GUEST];
const MIXED = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, deduped: 0, truncated: false, items: MIXED_ITEMS };
const READY_OK = { community_list: MIXED, community_ready: { ok: true } };
const COUNTS_OK = { ok: true, counts: { all: 500, issues: 191, prs: 309, open: 4, closed: 496 }, fetchedAt: '2026-12-28T00:00:00Z', source: 'network' };

const countBy = (items, fn) => items.filter(fn).length;
/* 「筛选」浮层里才有排序/标签/翻页/统计：先点开再断言 */
const openPanel = async (view) => { view.click('#zc-filters-toggle'); await flush(); };
/* 图标形状指纹：桩有 createElementNS，zcIcon 出 svg（path 的 d 属性），读首段 path 对形 */
const icoPathOf = (btn) => {
  const ico = btn === null ? null : btn.querySelector('.zc-filters-ico');
  if (ico === null) return '';
  const p = ico.querySelector('path');
  return p !== null && p.attrs && typeof p.attrs.d === 'string' ? p.attrs.d : (ico.textContent || '');
};

/* ======================================================================
 * 分类互斥（核心举证）：混合 fixture 不重不漏
 * ====================================================================== */
test('classify：每条目恰落一个状态类，开放+关闭+合并之和＝可判定条目数，unknown 不落任何类', async () => {
  const view = await H.boot(READY_OK);
  const classify = view.zc.filters.classify;
  assert.equal(classify(ITEM_IO), 'open');
  assert.equal(classify(ITEM_IC), 'closed');
  assert.equal(classify(ITEM_PO), 'open');
  assert.equal(classify(ITEM_PD), 'open', '草稿 PR 也是开放');
  assert.equal(classify(ITEM_PM), 'merged');
  assert.equal(classify(ITEM_PC), 'closed', '已关闭未合并进「关闭」，与「合并」分开');
  assert.equal(classify(ITEM_PU), null, 'unknown 三者都不落');
  assert.equal(classify(ITEM_GUEST), 'open', '已删除作者不影响分类');
  const open = countBy(MIXED_ITEMS, (it) => classify(it) === 'open');
  const closed = countBy(MIXED_ITEMS, (it) => classify(it) === 'closed');
  const merged = countBy(MIXED_ITEMS, (it) => classify(it) === 'merged');
  const unknown = countBy(MIXED_ITEMS, (it) => classify(it) === null);
  assert.equal(open, 4);
  assert.equal(closed, 2);
  assert.equal(merged, 1);
  assert.equal(unknown, 1);
  assert.equal(open + closed + merged, MIXED_ITEMS.length - unknown, '状态类之和＝可判定条目数');
  assert.equal(countBy(MIXED_ITEMS, (it) => classify(it) === 'open' && classify(it) === 'closed'), 0, '开放∩关闭＝空');
  assert.equal(countBy(MIXED_ITEMS, (it) => classify(it) === 'open' && classify(it) === 'merged'), 0, '开放∩合并＝空');
  assert.equal(countBy(MIXED_ITEMS, (it) => classify(it) === 'closed' && classify(it) === 'merged'), 0, '关闭∩合并＝空');
  /* 全部含一切 */
  assert.equal(view.zc.filters.rawItems().length, MIXED_ITEMS.length, '全部含一切（当前页原始条目）');
  assert.equal(view.zc.filters.items().length, MIXED_ITEMS.length, '全部类不过滤');
  const kinds = view.zc.filters.kindOf;
  assert.equal(countBy(MIXED_ITEMS, (it) => kinds(it) === 'issue'), 3, '话题按 kind');
  assert.equal(countBy(MIXED_ITEMS, (it) => kinds(it) === 'pull'), 5, 'PR 按 kind');
});

test('五分段语义：closed＝closed 或 merged 两类合一（已合并与已关闭都命中、unknown 不命中）', async () => {
  const view = await H.boot(READY_OK);
  const match = view.zc.filters.match;
  view.zc.filters.setCategory('closed');
  await flush();
  const closedHits = view.zc.filters.rawItems().filter((it) => match(it));
  assert.deepEqual(closedHits.map((it) => it.number).sort(), [2, 5, 6], 'closed 类＝issue 关闭＋PR merged＋PR closed');
  view.zc.filters.setCategory('issues');
  await flush();
  assert.deepEqual(view.zc.filters.rawItems().filter((it) => match(it)).map((it) => it.number).sort(), [1, 2, 8], 'issues＝kind issue');
  view.zc.filters.setCategory('prs');
  await flush();
  assert.deepEqual(view.zc.filters.rawItems().filter((it) => match(it)).map((it) => it.number).sort(), [3, 4, 5, 6, 7], 'prs＝kind pull');
  view.zc.filters.setCategory('open');
  await flush();
  assert.deepEqual(view.zc.filters.rawItems().filter((it) => match(it)).map((it) => it.number).sort(), [1, 3, 4, 8], 'open＝classify open');
});

test('防御式归一：扩展侧 status/kind 缺失时按 pull_request／state／merged_at 推导', () => {
  const view = H.loadView({ noBoot: true });
  const entry = view.zc.modules.find((m) => m.name === 'filters');
  assert.ok(entry, 'filters 模块已登记');
  entry.module.init({ zc: view.zc });   // noBoot 不跑 init：classify 等接口在 init 时挂上 ZC.filters
  const classify = view.zc.filters.classify;
  const kindOf = view.zc.filters.kindOf;
  assert.equal(classify(null), null, '非对象不可判定');
  assert.equal(kindOf(null), 'issue', '非对象按 issue 兜底');
  assert.equal(classify({ state: 'open' }), 'open');
  assert.equal(kindOf({ state: 'open' }), 'issue', '无 pull_request 即话题');
  assert.equal(classify({ state: 'closed' }), 'closed', 'issue 关闭没有 merged_at 概念');
  assert.equal(classify({ state: 'open', pull_request: {} }), 'open');
  assert.equal(kindOf({ state: 'open', pull_request: {} }), 'pull');
  assert.equal(classify({ state: 'closed', pull_request: { merged_at: '2026-12-01T00:00:00Z' } }), 'merged', 'merged_at 非空串 → 合并');
  assert.equal(classify({ state: 'closed', pull_request: { merged_at: null } }), 'closed', 'closed 且 merged_at 明确 null → 关闭');
  assert.equal(classify({ state: 'closed', pull_request: {} }), null, 'closed 且 merged_at 字段缺失 → unknown');
  assert.equal(classify({ status: 'unknown', state: 'open' }), null, '显式 unknown 直接采信，不回推');
  assert.equal(classify({ status: 'open' }), 'open', 'status 在场且可信时不需要 state');
  assert.equal(classify({ status: 'merged' }), 'merged');
});

/* ======================================================================
 * 参数映射与初始请求（B1 索引模型：请求恒为首页 load，筛选全在本地）
 * ====================================================================== */
test('初始请求恰为索引首页 load；params() 与实际请求一致；切分类/排序/页码全在本地零请求', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.deepEqual(callsOf(view, 'community_list')[0].input, {}, '缺省筛选的初始请求恰为空（别名映射口径）');
  const filters = view.zc.filters;
  assert.deepEqual(view.plain(filters.state()), { category: 'all', sort: 'updated', label: '', page: 1, mode: 'list' });
  assert.deepEqual(view.plain(filters.params()), { action: 'load', page: 1 }, 'params()＝实际请求的索引输入');
  filters.setCategory('open');
  assert.deepEqual(view.plain(filters.params()), { action: 'load', page: 1 }, '分类本地做：请求参数不动');
  assert.equal(callsOf(view, 'community_list').length, 1, '切分类零请求');
  filters.setCategory('closed');
  filters.setCategory('issues');
  filters.setCategory('prs');
  filters.setSort('comments');
  filters.setPage(3);
  assert.equal(callsOf(view, 'community_list').length, 1, '切排序与 setPage 也零请求');
  assert.deepEqual(view.plain(filters.state()), { category: 'prs', sort: 'comments', label: '', page: 1, mode: 'list' });
  filters.setPage(501);
  assert.equal(filters.state().page, 1, 'setPage 兼容空操作：页码恒 1');
  filters.setCategory('nope');
  assert.equal(filters.state().category, 'prs', '未知分类名被拒');
});

/* ======================================================================
 * reload：代次丢弃＋cancelled 静默（切筛选本地做、不再自增代次）
 * ====================================================================== */
test('切筛选纯本地（零请求零代次）；reload 迟到旧回包丢弃；cancelled 码静默忽略不翻错误态', async () => {
  const hangs = [];
  const tool = () => { const h = hangTool(); hangs.push(h); return h; };
  const view = await H.boot({ community_list: tool, community_ready: { ok: true } });
  assert.equal(view.state().generation, 1);
  view.click('#zc-filters-cat-open');
  assert.equal(callsOf(view, 'community_list').length, 1, '切分类零请求（本地过滤）');
  assert.equal(view.state().generation, 1, '切筛选不再自增代次');
  /* reload（手动同步/重试）才发新请求：旧代次回包按代次丢弃 */
  view.zc.filters.reload();
  assert.equal(view.state().generation, 2, 'reload 代次自增');
  hangs[0].resolve(MIXED);   // 旧代次（第 1 拍挂起的那笔）的回包此刻才到
  await flush();
  assert.equal(view.phase(), 'loading', '旧代次回包不得覆盖新状态');
  hangs[1].resolve({ ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [ITEM_IO, ITEM_PO] });
  await flush();
  assert.equal(view.phase(), 'ready');
  assert.equal(view.zc.filters.rawItems().length, 2, '当前代次回包生效');
  /* 服务端判定的代次取消：cancelled 不产生错误态，也不自动重试 */
  view.zc.filters.reload();
  assert.equal(view.state().generation, 3);
  hangs[2].resolve({ ok: false, error: 'cancelled', kind: 'client' });
  await flush();
  assert.equal(view.phase(), 'loading', 'cancelled 静默：保持在途态，不翻错误');
  assert.equal(view.state().lastError, '');
  assert.equal(callsOf(view, 'community_list').length, 3, 'cancelled 不自动重试');
});

test('二次点击已选分段切回「全部」（参考同款）；切排序本地生效、不发请求；翻页控件不在场', async () => {
  const view = await H.boot(READY_OK);
  assert.equal(callsOf(view, 'community_list').length, 1);
  await openPanel(view);
  view.click('#zc-filters-sort-comments');
  assert.equal(view.zc.filters.state().sort, 'comments', '排序本地生效');
  assert.equal(callsOf(view, 'community_list').length, 1, '切排序零请求');
  assert.equal(view.zc.filters.state().page, 1, '页码恒 1（无服务端分页）');
  assert.ok(view.el('zc-filters-prev') === null && view.el('zc-filters-next') === null, '上一页/下一页控件撤除');
  view.click('#zc-filters-toggle');
  await flush();
  view.click('#zc-filters-cat-prs');
  assert.equal(view.zc.filters.state().category, 'prs', '分类本地生效');
  assert.equal(callsOf(view, 'community_list').length, 1, '切分类零请求');
  view.click('#zc-filters-cat-prs');
  assert.equal(view.zc.filters.state().category, 'all', '二次点击已选 tab 切回「全部」');
  assert.equal(view.zc.filters.state().sort, 'comments', '排序保持');
  assert.equal(callsOf(view, 'community_list').length, 1, '回「全部」同样零请求');
});

/* ======================================================================
 * 「筛选」浮层：统计行（共 N 条）/标签收进浮层；索引截断提示
 * ====================================================================== */
test('统计行（浮层内）：「共 N 条」；truncated 出「索引不完整」小字；翻页控件不在场', async () => {
  const view = await H.boot(READY_OK);
  assert.ok(view.el('zc-filters-stats') === null, '主条不再有统计行（收进浮层）');
  await openPanel(view);
  const stats = view.el('zc-filters-stats');
  assert.ok(stats.textContent.includes('共 8 条'), '统计＝索引收录条数');
  assert.ok(!stats.textContent.includes('索引不完整'), '未截断无提示');
  assert.ok(view.el('zc-filters-prev') === null, '上一页撤除');
  assert.ok(view.el('zc-filters-next') === null, '下一页撤除');
  const en = await H.boot(READY_OK, { locale: 'en-US' });
  en.click('#zc-filters-toggle');
  await flush();
  const enStats = en.el('zc-filters-stats');
  assert.ok(enStats.textContent.includes('8 items'), 'en 统计生效');
});

test('索引截断：truncated=true 时统计行出「索引不完整（仅收录前 N 条）」，54-list 尾部旗标同口径', async () => {
  const indexPage = (n, total) => ({ ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200, total, items: n, counts: { all: n.length, issues: n.length, prs: 0, open: n.length, closed: 0 }, truncated: true, complete: false, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network' });
  const view = await H.boot({
    community_index: indexPage([ITEM_IO, ITEM_PO, ITEM_PM], 9),
    community_ready: { ok: true },
  });
  await openPanel(view);
  const stats = view.el('zc-filters-stats');
  assert.ok(stats.textContent.includes('共 3 条'), '统计＝实际收录 3 条');
  const flag = stats.parentNode.querySelector('.zc-filters-flag');
  assert.ok(flag !== null && flag.textContent.includes('索引不完整（仅收录前 3 条）'), '截断提示带收录数');
  const tail = view.el('zc-list-tail');
  assert.ok(tail !== null && tail.textContent.includes('索引不完整（仅收录前 3 条）'), '列表尾部旗标同口径');
  const en = await H.boot({
    community_index: indexPage([ITEM_IO], 5),
    community_ready: { ok: true },
  }, { locale: 'en-US' });
  en.click('#zc-filters-toggle');
  await flush();
  const enFlag = en.el('zc-filters-stats').parentNode.querySelector('.zc-filters-flag');
  assert.ok(enFlag !== null && enFlag.textContent.includes('Index incomplete (first 1 items only)'), 'en 截断提示生效');
});

/* ======================================================================
 * 标签筛选（浮层内）：客户端过滤全仓索引条目，不发新请求
 * ====================================================================== */
test('标签筛选：选项来自全仓索引条目（排序去重），切换不发请求，命中数标注索引条数', async () => {
  const view = await H.boot(READY_OK);
  await openPanel(view);
  const select = view.el('zc-filters-label');
  assert.ok(select !== null, '有标签时选择器在场（浮层内）');
  const options = select.children.map((o) => (o.attrs.value === undefined ? o.textContent : o.attrs.value));
  assert.deepEqual(options, ['', 'bug', 'gui', 'wip'], '全部标签＋去重排序的标签清单');
  const before = callsOf(view, 'community_list').length;
  select.value = 'bug';
  select.fire('change', {});
  await flush();
  assert.equal(callsOf(view, 'community_list').length, before, '标签是客户端过滤：不发新请求');
  assert.equal(view.zc.filters.state().label, 'bug');
  assert.equal(view.zc.filters.items().length, 3, 'bug 命中 1/2/6 三条');
  const note = view.el('zc-filters-note');
  assert.ok(note !== null, '命中说明在场');
  assert.ok(note.textContent.includes('标签「bug」命中 3/8 条'), '命中数与范围（索引 8 条）明示');
  assert.ok(note.textContent.includes('客户端过滤'), '口径说明在场');
  /* 换标签会整行重建控件：清标签要重查文档里活着的选择器（旧节点已被摘除） */
  const live = view.el('zc-filters-label');
  live.value = '';
  live.fire('change', {});
  await flush();
  assert.equal(view.zc.filters.items().length, 8, '清除标签恢复全部');
  const clearedNote = view.el('zc-filters-note');
  assert.ok(clearedNote === null, '清除后命中说明退场（无服务端分页提示）');
  view.zc.filters.setLabel('nope');
  assert.equal(view.zc.filters.state().label, '', '不在已加载标签里的取值被拒');
  const plain = await H.boot({ community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [{ number: 1, title: 'x' }] }, community_ready: { ok: true } });
  plain.click('#zc-filters-toggle');
  await flush();
  assert.ok(plain.el('zc-filters-label') === null, '已加载条目无标签时隐藏选择器');
});

test('标签保持跨分类生效：切分类本地重算命中（零请求），口径标注索引条数', async () => {
  const view = await H.boot(READY_OK);
  await openPanel(view);
  const select = view.el('zc-filters-label');
  select.value = 'bug';
  select.fire('change', {});
  const before = callsOf(view, 'community_list').length;
  view.zc.filters.setCategory('open');
  await flush();
  assert.equal(callsOf(view, 'community_list').length, before, '切分类零请求');
  assert.equal(view.zc.filters.state().label, 'bug', '标签选择保持');
  assert.equal(view.zc.filters.items().length, 1, '开放∩bug 只剩 1 号');
  const note = view.el('zc-filters-note');
  assert.ok(note.textContent.includes('标签「bug」命中 1/8 条'));
});

/* ======================================================================
 * 分段计数：来自索引回包的 counts（写 ZC.state.communityCounts；不再调 community_counts）
 * ====================================================================== */
test('计数来自索引回包：恰在首个成功回包时写入 ZC.state.communityCounts，徽标随即更新，community_counts 零调用', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(callsOf(view, 'community_counts').length, 0, 'community_counts 已退役：全程零调用');
  for (const name of ['all', 'issues', 'prs', 'open', 'closed']) {
    assert.ok(view.el('zc-filters-cat-' + name).querySelector('.zc-filters-count') === null, '拿不到计数就不显示徽标');
  }
  hang.resolve(MIXED);
  await flush();
  assert.equal(view.state().communityCounts.all, 8, '计数来自索引回包的 counts（别名按条目计算）');
  assert.equal(view.state().communityCounts.issues, 3, 'issues 计数正确');
  assert.equal(view.state().communityCounts.prs, 5, 'prs 计数正确');
  for (const [name, n] of [['all', '8'], ['issues', '3'], ['prs', '5'], ['open', '4'], ['closed', '4']]) {
    const badge = view.el('zc-filters-cat-' + name).querySelector('.zc-filters-count');
    assert.ok(badge !== null, '计数徽标在场');
    assert.equal(badge.textContent, n, name + ' 徽标数字正确');
  }
  /* 后续取数随最新回包刷新计数（不缓存旧值），community_counts 仍零调用 */
  view.tool('community_list', { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [ITEM_IO, ITEM_PO] });
  view.zc.filters.reload();
  await flush();
  assert.equal(view.state().communityCounts.all, 2, '计数随最新索引回包刷新');
  assert.equal(callsOf(view, 'community_counts').length, 0, 'community_counts 保持零调用');
});

/* ======================================================================
 * 「筛选」浮层：开合、互斥、Esc、外点关闭
 * ====================================================================== */
test('筛选浮层：点开挂 #zc-dialog（role=dialog）、再点收起、Esc/外点/关闭钮都能收，焦点回幽灵钮', async () => {
  const view = await H.boot(READY_OK);
  const host = view.el('zc-dialog');
  view.click('#zc-filters-toggle');
  await flush();
  assert.equal(view.el('zc-filters-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(host.hidden, false);
  const panel = view.el('zc-filters-panel');
  assert.ok(panel !== null, '浮层挂进 #zc-dialog');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(view.doc.activeElement, panel, '打开时焦点移入浮层');
  assert.ok(view.el('zc-local-bar') !== null, '本地过滤条收进浮层（T069 id 不变）');
  view.click('#zc-filters-toggle');
  await flush();
  assert.equal(host.hidden, true, '再点幽灵钮＝收起');
  assert.ok(view.el('zc-filters-panel') === null, '关闭即摘除面板');
  assert.equal(view.doc.activeElement, view.el('zc-filters-toggle'), '焦点回幽灵钮');

  view.click('#zc-filters-toggle');
  await flush();
  view.q('#zc-filters-panel').fire('keydown', { key: 'Escape' });
  assert.equal(host.hidden, true, 'Escape 收起');

  view.click('#zc-filters-toggle');
  await flush();
  view.click('#zc-list');
  await flush();
  assert.equal(host.hidden, true, '浮层外点击关闭');

  view.click('#zc-filters-toggle');
  await flush();
  view.click('#zc-filters-panel-close');
  await flush();
  assert.equal(host.hidden, true, '关闭钮收起且焦点回幽灵钮');
  assert.equal(view.doc.activeElement, view.el('zc-filters-toggle'));
});

test('浮层内点排序不收浮层：动态区重建在冒泡途中摘旧钮，失联 target 按内部点击处理', async () => {
  const view = await H.boot(READY_OK);
  await openPanel(view);
  /* 真实浏览器里这次点击的冒泡途中 setSort→zcSetState→renderPanelDyn 会把被点的旧钮摘除：
     外点判定对「已脱离文档的 target」按内部点击处理，浮层保持打开 */
  view.click('#zc-filters-sort-comments');
  await flush();
  assert.ok(view.el('zc-filters-panel') !== null, '排序点击后浮层仍开着');
  assert.equal(view.el('zc-dialog').hidden, false);
  assert.equal(view.el('zc-filters-sort-comments').getAttribute('aria-pressed'), 'true', '重建后的排序钮接住按下态');
});

test('筛选浮层互斥：打开浮层收起设置面板；打开设置收起筛选浮层；确认框宿主同理', async () => {
  const view = await H.boot(READY_OK);
  view.click('#zc-filters-toggle');
  await flush();
  assert.equal(view.el('zc-dialog').hidden, false);
  view.click('#zc-settings-btn');
  await flush();
  assert.ok(view.el('zc-chrome-panel') !== null, '设置浮层在场');
  assert.ok(view.el('zc-filters-panel') === null, '打开设置收起筛选浮层');
  view.click('#zc-filters-toggle');
  await flush();
  assert.ok(view.el('zc-chrome-panel') === null, '打开筛选浮层收起设置');
  assert.ok(view.el('zc-filters-panel') !== null);
});

/* ======================================================================
 * [‖ 暂停双轨]：与控制条同一暂停状态（联动）
 * ====================================================================== */
test('暂停双轨联动：筛选条暂停＝控制条暂停（aria-pressed 两处同步），恢复同理，偏好随去抖落盘', async () => {
  const sets = [];
  const view = await H.boot({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
    community_ticker_prefs: (input) => {
      if (input && input.action === 'set') sets.push(Object.assign({}, input));
      return { ok: true, ticker: { folded: false, paused: false, speed: 1 } };
    },
  });
  const pause = view.el('zc-filters-pause');
  assert.ok(pause !== null, '「暂停双轨」钮在筛选条右侧');
  assert.ok(pause.getAttribute('aria-pressed') === 'false', '缺省播放');
  assert.ok(pause.textContent.includes('暂停双轨'));
  assert.ok(icoPathOf(pause).startsWith('M9 5v14'), '缺省图标＝暂停形（双竖线 path）');
  view.click('#zc-filters-pause');
  await flush();
  assert.ok(pause.getAttribute('aria-pressed') === 'true', '筛选条按钮翻面');
  assert.ok(pause.textContent.includes('恢复滚动'));
  assert.ok(icoPathOf(view.el('zc-filters-pause')).startsWith('M7.5 5l11 7'), '暂停后图标换播放形（照参考随态互换）');
  assert.equal(view.zc.tickerControls.state().paused, true, '控制条状态同步（同一 paused）');
  /* 控制条的暂停图标钮已于 2026-12-29 B3 撤除（筛选条「暂停双轨」是参考同款、唯一的全局暂停入口）：
     控制条按下态只剩速度档，暂停态由状态胶囊呈现 */
  const pressedBtns = view.qa('.zc-tcbar .zc-tc-btn[aria-pressed="true"]');
  assert.ok(pressedBtns.length === 1 && pressedBtns[0].getAttribute('data-speed') !== null, '控制条无暂停钮：按下态只剩速度档');
  assert.ok(view.q('.zc-tc-pause-pill.is-paused') !== null, '控制条状态胶囊同步显示已暂停');
  view.advance(300);   // 暂停操作的偏好补丁按 300ms 去抖落盘
  await flush();
  const pausedSets = sets.filter((c) => c.ticker && c.ticker.paused === true);
  assert.equal(pausedSets.length, 1, '暂停操作经控制条偏好链恰落盘一次');
  view.click('#zc-filters-pause');
  view.advance(300);
  await flush();
  assert.equal(view.zc.tickerControls.state().paused, false, '再点＝恢复');
  assert.ok(icoPathOf(view.el('zc-filters-pause')).startsWith('M9 5v14'), '恢复后图标换回暂停形');
  assert.equal(sets.filter((c) => c.ticker && c.ticker.paused === false).length, 1, '恢复也经同一去抖链落盘');
});

/* ======================================================================
 * 错误文案按 kind
 * ====================================================================== */
test('读链错误：kind 映射文案（errorText 同源），kind 缺失落 client，不逐码区分', async () => {
  const view = await H.boot({ community_list: { ok: false, error: 'forbidden', kind: 'permission' }, community_ready: { ok: true } });
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastError, 'forbidden');
  assert.equal(view.state().lastErrorKind, 'permission');
  /* pill 的具体文案归 52-chrome（W2 正在按 C43 改版）：这里只钉「失败绝不显示成成功」与
     errorText 同源，不钉逐字 pill 文案 */
  assert.ok(view.el('zc-sync-pill') !== null, '同步胶囊在场');
  assert.ok(!view.el('zc-sync-pill').textContent.includes('已同步'), '失败绝不显示成成功');
  assert.equal(view.zc.filters.errorText(), '没有访问权限', 'errorText 与 pill 同源');
  /* 错误卡上的具体呈现归 50-shell（W2 正在按 C27 换标题与按钮）：这里钉本模块的 kind→文案层 */
  const server = await H.boot({ community_list: { ok: false, error: 'server_error', kind: 'server' }, community_ready: { ok: true } });
  assert.equal(server.state().lastErrorKind, 'server');
  assert.equal(server.zc.filters.errorText(), '服务暂时不可用，请稍后重试', '不同 kind 各有文案');
  const limited = await H.boot({ community_list: { ok: false, error: 'rate_limited', kind: 'limited' }, community_ready: { ok: true } });
  assert.equal(limited.state().lastErrorKind, 'limited');
  assert.equal(limited.zc.filters.errorText(), '请求受限，请稍后重试', '限流按 limited kind，不按 error 码');
  const noKind = await H.boot({ community_list: { ok: false, error: 'response_too_large' }, community_ready: { ok: true } });
  assert.equal(noKind.state().lastErrorKind, '', 'kind 缺失不猜');
  assert.equal(noKind.zc.filters.errorText(), '请求无效，请重试', 'kind 缺失落 client 文案');
});

test('auth kind（契约 §8）：kind=auth 入 lastErrorKind，errorText 出专属文案（auth_expired 码归此 kind）', async () => {
  /* 注：error 码 auth_expired 进 ZC_API_ERROR_CODES 白名单是 40-api（IMP-D）与后端（IMP-A）的路内工作；
     页面侧契约只有 kind 层——kind 白名单放行 + 文案。 */
  const view = await H.boot({ community_list: { ok: false, error: 'auth_expired', kind: 'auth' }, community_ready: { ok: true } });
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastErrorKind, 'auth', 'auth kind 透传进全局状态（专属卡与胶囊消费）');
  assert.equal(view.zc.filters.errorText(), 'GitHub 登录凭证已过期', 'zh 专属文案');
  const en = await H.boot({ community_list: { ok: false, error: 'auth_expired', kind: 'auth' }, community_ready: { ok: true } }, { locale: 'en-US' });
  assert.equal(en.zc.filters.errorText(), 'GitHub login expired', 'en 专属文案');
});

test('契约 §7：isFiltered 四分支；结算写 ZC.state.degraded／listSource 且 degraded() 同源', async () => {
  const degradedPayload = { ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt: '2026-12-29T00:30:00Z' };
  const view = await H.boot({
    community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [ITEM_IO], source: 'cache', degraded: degradedPayload },
    community_ready: { ok: true },
    community_search: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [] },
  });
  await flush();
  const filters = view.zc.filters;
  assert.equal(filters.isFiltered(), false, '缺省：全部＋无标签＋无本地层＋列表模式＝未过滤');
  assert.ok(view.state().degraded !== null && typeof view.state().degraded === 'object', '结算写 degraded 负载（对象或 null）');
  assert.deepEqual(view.plain(view.state().degraded), view.plain(degradedPayload), 'degraded 负载原样入态');
  assert.equal(view.state().listSource, 'cache', '结算写 listSource（回包来源）');
  assert.ok(filters.degraded() === view.zc.state.degraded, 'degraded() 与 ZC.state.degraded 同源同引用');
  filters.setCategory('open');
  await flush();
  assert.equal(filters.isFiltered(), true, '分类不在「全部」＝已过滤');
  filters.setCategory('all');
  filters.setLabel('bug');
  assert.equal(filters.isFiltered(), true, '挂标签＝已过滤');
  filters.setLabel('');
  assert.equal(filters.isFiltered(), false, '清标签回未过滤');
  await view.zc.search.run('docs');
  assert.equal(filters.isFiltered(), true, '搜索模式（mode!=="list"）＝已过滤');
  view.zc.search.exit();
  assert.equal(filters.isFiltered(), false, '退出搜索回未过滤');
  /* 纯网络回包（无 degraded/source 键）：结算落 null */
  const fresh = await H.boot({
    community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [ITEM_IO] },
    community_ready: { ok: true },
  });
  await flush();
  assert.equal(fresh.state().degraded, null, '无降级键结算为 null');
  assert.equal(fresh.state().listSource, null, '无来源键结算为 null');
  assert.equal(fresh.zc.filters.degraded(), null, 'degraded() 缺省 null');
});

test('40-api 读链错误词汇：新码进 ZC_API_ERROR_CODES 并透传，骨架 ZC_ERROR_CODES 不动', async () => {
  const src = fs.readFileSync(path.join(SRC_DIR, '40-api.js'), 'utf8');
  const pick = (name) => {
    const m = src.match(new RegExp('var ' + name + ' = (\\{[^\\n]*\\});'));
    assert.ok(m, '找到 ' + name);
    return vm.runInNewContext('(' + m[1] + ')');
  };
  const apiCodes = pick('ZC_API_ERROR_CODES');
  const skeletonCodes = pick('ZC_ERROR_CODES');
  ['forbidden', 'not_found', 'server_error', 'response_too_large', 'redirect_rejected', 'cancelled'].forEach((code) => {
    assert.ok(apiCodes[code] === 1, 'ZC_API_ERROR_CODES 含读链新码 ' + code);
    assert.ok(skeletonCodes[code] === undefined, '骨架 ZC_ERROR_CODES 不收 ' + code);
  });
  const view = await H.boot({ community_list: { ok: false, error: 'not_found', kind: 'not_found' }, community_ready: { ok: true } });
  assert.equal(view.state().lastError, 'not_found', '新码原样进 lastError');
});

/* ======================================================================
 * onChange 订阅
 * ====================================================================== */
test('onChange：筛选变化与取数完成都通知，退订后不再通知，非法参数返回空退订', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  let hits = 0;
  const off = view.zc.filters.onChange(() => { hits += 1; });
  assert.equal(typeof off, 'function');
  view.zc.filters.setCategory('open');
  assert.equal(hits, 1, '筛选变化即通知');
  hang.resolve({ ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [ITEM_IO] });
  await flush();
  assert.equal(hits, 2, '取数完成再通知');
  off();
  view.zc.filters.setLabel('gui');
  await flush();
  assert.equal(hits, 2, '退订后不再通知');
  const noop = view.zc.filters.onChange('not a function');
  assert.equal(typeof noop, 'function');
  noop();
});

/* ======================================================================
 * 静态守卫与词条
 * ====================================================================== */
test('静态守卫：13/48 分片顶层只有声明与 ZC.register，禁用接口与参考仓库痕迹零出现', () => {
  const parts = listParts();
  assert.equal(parts.indexOf('13-css-filters.js'), parts.indexOf('12-css-chrome.js') + 1, '筛选样式分片紧跟 chrome 样式（composer 之前的正确位置）');
  assert.equal(parts.indexOf('48-filters.js'), parts.indexOf('46-markdown.js') + 1, 'filters 模块分片紧跟 markdown');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '13-css-filters.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  const stripBlocks = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  [modSrc, cssSrc].forEach((src) => {
    const offenders = [];
    stripBlocks(src).split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], '分片顶层只允许声明与 ZC.register');
  });
  const forbidden = [
    [/innerHTML/, 'innerHTML'], [/outerHTML/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write\s*\(/, 'document.write'],
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'], [/importScripts/, 'importScripts'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'], [/\bsetInterval\b/, 'setInterval'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, 'javascript: 伪协议'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, name]) => name);
    assert.deepEqual(hits, [], '分片出现禁用接口');
  });
  const traces = [
    [/elvisc06|antigravity-context-viewer/i, '参考仓库'],
    [/github\.com/i, 'github.com 连续字面量'],
    [/https?:\/\//, '外链 URL 连续字面量'],
    [/#161\b/, '#161'], [/(?<!\w)161(?!\w)/, '孤立帖号 161'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = traces.filter(([re]) => re.test(src)).map(([, name]) => name);
    assert.deepEqual(hits, [], '分片出现参考仓库痕迹（含注释）');
  });
});

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family／svg／z-index，注入路径唯一', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '13-css-filters.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  assert.ok(!/<svg\b/i.test(cssSrc), '无 svg 字面量');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  const nonZc = varRefs.filter((v) => v.indexOf('var(--zc-') !== 0);
  assert.deepEqual(nonZc, [], 'CSS 令牌只用 --zc-* 族');
  assert.ok(!cssSrc.includes('prefers-reduced-motion'), '动画忽略系统减少动态效果（2026-12-18 裁定，reduce 块已删）');
  assert.ok(cssSrc.includes('calc(var(--zc-r-md) + 2px)'), '分段容器外层 8px 套层（内层钮与 thumb 仍 6px）');
  assert.ok(cssSrc.includes('.zc-filters-thumb.is-magnetic'), '磁性悬停态描边规则在场');
  /* CSS 常量跨分片闭环：13 各声明恰一处（剥注释口径），48 消费恰两处（挂载查重＋textContent 赋值） */
  const noComment = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.equal(noComment(raw).split('ZC_FILTERS_CSS').length - 1, 1, '13 分片 ZC_FILTERS_CSS 只携带常量');
  assert.equal(noComment(raw).split('ZC_LOCAL_CSS').length - 1, 1, '13 分片 ZC_LOCAL_CSS 只携带常量');
  const modRaw = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  assert.equal(noComment(modRaw).split('ZC_FILTERS_CSS').length - 1, 2, 'ZC_FILTERS_CSS 经 style 元素 textContent 注入，消费恰两处');
  assert.equal(noComment(modRaw).split('ZC_LOCAL_CSS').length - 1, 2, 'ZC_LOCAL_CSS 消费恰两处');
});

test('词条：filters.* 中英键集与占位符一致，源码引用键全部存在', async () => {
  const view = await H.boot(READY_OK);
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('filters.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 28, 'filters 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcFiltersT\("([a-z0-9]+(?:\.[a-z0-9]+)*)"/g)].map((m) => 'filters.' + m[1]))];
  assert.ok(used.length >= 12, '源码字面量引用的 filters 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  /* 动态拼键的三个词条族（category./sort./kind.）逐键核对（五分段新键名） */
  const familyKeys = [];
  ['all', 'issues', 'prs', 'open', 'closed'].forEach((n) => familyKeys.push('filters.category.' + n));
  ['updated', 'created', 'comments'].forEach((n) => familyKeys.push('filters.sort.' + n));
  ['offline', 'limited', 'permission', 'server', 'client', 'not_found', 'bad_json', 'auth'].forEach((n) => familyKeys.push('filters.kind.' + n));
  familyKeys.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
});

/* ======================================================================
 * 挂载形状、语言与 unmount 资源释放
 * ====================================================================== */
test('筛选条挂进 #zc-filters：磁性 tablist 五分段（图标＋文案＋计数徽标）＋aria-pressed，en 实时生效', async () => {
  const view = await H.boot(Object.assign({}, READY_OK, { community_counts: COUNTS_OK }));
  await flush();
  const bar = view.el('zc-filters-bar');
  assert.ok(bar !== null, '筛选条在场');
  assert.equal(bar.getAttribute('role'), 'group');
  const seg = view.q('.zc-filters-seg');
  assert.equal(seg.getAttribute('role'), 'tablist', '磁性分段容器是 tablist');
  assert.equal(seg.getAttribute('aria-label'), '社区讨论频道筛选', '分段 aria 照参考（社区讨论频道筛选）');
  assert.ok(seg.querySelector('.zc-filters-thumb') !== null, '滑块 thumb 在场（aria-hidden 装饰节点）');
  ['all', 'issues', 'prs', 'open', 'closed'].forEach((name) => {
    const btn = view.el('zc-filters-cat-' + name);
    assert.ok(btn !== null, '分类按钮 ' + name + ' 在场');
    assert.equal(btn.getAttribute('role'), 'tab', '分段按钮是 tab');
    assert.ok(btn.getAttribute('aria-pressed') === (name === 'all' ? 'true' : 'false'), name + ' 的按下态正确');
    assert.ok(btn.getAttribute('aria-selected') === (name === 'all' ? 'true' : 'false'), name + ' 的选中态正确');
    assert.ok(btn.textContent.includes({ all: '全部', issues: '话题 Issues', prs: '代码 PRs', open: '开放中', closed: '已解决/已合并' }[name]), name + ' 文案照参考');
    assert.ok(btn.querySelector('.zc-filters-count') !== null, name + ' 计数徽标在场（counts 已回包）');
  });
  assert.ok(view.doc.getElementById('zc-filters-style') !== null, '样式元素挂在 head');
  assert.ok(view.el('zc-filters-toggle') !== null, '[筛选] 幽灵图标钮在场');
  assert.ok(view.el('zc-filters-pause') !== null, '[‖ 暂停双轨] 在场');
  view.click('#zc-filters-cat-open');
  await flush();
  assert.ok(view.el('zc-filters-cat-open').getAttribute('aria-pressed') === 'true', '点击后按下态迁移');
  assert.ok(view.el('zc-filters-cat-all').getAttribute('aria-pressed') === 'false');
  const en = await H.boot(Object.assign({}, READY_OK, { community_counts: COUNTS_OK }), { locale: 'en-US' });
  await flush();
  assert.equal(en.q('#zc-filters-cat-all .zc-filters-tab-label').textContent, 'All');
  assert.equal(en.q('#zc-filters-cat-issues .zc-filters-tab-label').textContent, 'Issues');
  assert.equal(en.q('#zc-filters-cat-closed .zc-filters-tab-label').textContent, 'Closed / Merged');
  assert.equal(en.q('.zc-filters-seg').getAttribute('aria-label'), 'Community channel filter', 'en 分段 aria 照参考');
  en.click('#zc-filters-toggle');
  await flush();
  assert.equal(en.el('zc-filters-sort-updated').textContent, 'Updated', 'en 排序钮文案生效');
});

test('磁性悬停跟随：悬停钮时 thumb 标 is-magnetic，离开分段回落激活项；监听随卸载释放', async () => {
  const view = await H.boot(READY_OK);
  const thumb = view.q('.zc-filters-thumb');
  assert.ok(thumb !== null);
  assert.ok(!thumb.classList.contains('is-magnetic'), '缺省无磁性标记');
  view.el('zc-filters-cat-prs').fire('pointerover', {});
  assert.ok(thumb.classList.contains('is-magnetic'), '悬停钮：thumb 标 is-magnetic（布局值缺失的桩上走类切换）');
  view.q('.zc-filters-seg').fire('pointerleave', {});
  assert.ok(!thumb.classList.contains('is-magnetic'), '离开分段回落激活项（磁性标记摘除）');
  view.el('zc-filters-cat-open').fire('pointerover', {});
  assert.ok(thumb.classList.contains('is-magnetic'), '再悬停另一钮同样跟随');
  const entry = view.zc.modules.find((m) => m.name === 'filters');
  entry.module.unmount();
  entry.module.mount();
  assert.ok(!view.q('.zc-filters-thumb').classList.contains('is-magnetic'), '重挂后 thumb 干净（无残留磁性标记）');
});

test('unmount：摘条、退订（含暂停订阅）、移除样式与浮层，可干净重挂；重复卸载不抛', async () => {
  const view = await H.boot(READY_OK);
  const entry = view.zc.modules.find((m) => m.name === 'filters');
  assert.ok(view.el('zc-filters-bar') !== null, '筛选条在场');
  assert.ok(view.doc.getElementById('zc-filters-style') !== null, '样式在场');
  view.click('#zc-filters-toggle');
  await flush();
  assert.ok(view.el('zc-filters-panel') !== null, '前置：浮层开着');
  entry.module.unmount();
  assert.ok(view.el('zc-filters-bar') === null, '筛选条已摘除');
  assert.ok(view.doc.getElementById('zc-filters-style') === null, '样式已摘除');
  assert.ok(view.el('zc-filters-panel') === null, '浮层随卸载摘除');
  assert.equal(view.el('zc-dialog').hidden, true, '浮层宿主复位隐藏');
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
  entry.module.mount();
  assert.ok(view.el('zc-filters-bar') !== null, '可干净重挂');
  view.click('#zc-filters-toggle');
  await flush();
  assert.ok(view.el('zc-filters-sort-updated') !== null, '重挂后浮层控件齐全（排序钮）');
  assert.ok(view.el('zc-filters-stats') !== null, '重挂后统计行在场');
});

/* ======================================================================
 * thumb 几何（静态口径）：真实 DOM 无布局值时 thumb 隐藏；接口上有同步函数路径
 * ====================================================================== */
test('thumb：有激活分段时走同步路径（无布局值的桩上保持 opacity 0，不出 NaN 内联样式）', async () => {
  const view = await H.boot(READY_OK);
  const thumb = view.q('.zc-filters-thumb');
  assert.ok(thumb !== null);
  const style = JSON.stringify(thrinkStyle(thumb));
  assert.ok(!style.includes('NaN'), '不写 NaN 内联样式');
  assert.ok(view.el('zc-filters-cat-open') !== null);
  view.click('#zc-filters-cat-open');
  await flush();
  assert.ok(!JSON.stringify(thrinkStyle(view.q('.zc-filters-thumb'))).includes('NaN'), '切分段后同样不出 NaN');
});
function thrinkStyle(node) {
  return (node && node.style && typeof node.style.getPropertyValue === 'function')
    ? { opacity: node.style.getPropertyValue('opacity'), transform: node.style.getPropertyValue('transform'), width: node.style.getPropertyValue('width') }
    : {};
}
