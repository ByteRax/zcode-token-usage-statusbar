'use strict';
/* tests/community-view-search.test.cjs —— T041 页面侧搜索（src/community-view/49-search.js +
 * 15-css-search.js + 48-filters.js 搜索模式 + 40-api.js ZC.api.search）的离线回归。
 * 夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），零真实网络；community_search 走假桥。
 * 覆盖：挂载形状（搜索条挂 #zc-filters 右簇且不挤掉筛选条、type=text）、本地过滤首键即时
 * ＋后续键 80ms 尾沿合并（假时钟；IME 合成中不打断、回车合成键双保险不提交）、清空钮仅有
 * 输入时显示且清空回焦、全仓只在回车/按钮立即发（不随打字自动发）、
 * 本地/全仓结果标记、编号/作者（限定符与 @login）/标签/haystack（含标签名与 @作者段）匹配、
 * 特殊字符原样送达、repo: 尝试被拒并提示
 * （本地预检零请求＋扩展侧 invalid_input 兜底）、乱序响应丢弃、cancelled 静默、慢请求状态、
 * 全仓分页经程序化入口（ZC.search.setPage）、退出搜索恢复筛选状态（不丢 category、不发列表请求）、
 * unmount 释放定时器与监听、15/49 分片静态守卫与词条对齐。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、判空用 assert.ok(x === null)、
 * 不固定 sleep 后断言（假时钟 advance / setImmediate flush）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

/* ---------- fixture：三条已加载列表条目，覆盖编号/作者/标签/标题的区分度 ---------- */
const ITEM_7 = { number: 7, title: 'feat: 搜索框', state: 'open', user: 'alice', labels: ['gui'], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null };
const ITEM_42 = { number: 42, title: 'fix crash on search', state: 'open', user: 'bob', labels: ['bug'], comments: 1, kind: 'issue', status: 'open', merged: null, pull_request: null };
const ITEM_5 = { number: 5, title: 'docs readme', state: 'closed', user: 'alice', labels: [], comments: 0, kind: 'issue', status: 'closed', merged: null, pull_request: null };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM_7, ITEM_42, ITEM_5] };
const TOOLS_OK = { community_list: LIST_OK, community_ready: { ok: true }, community_search: { ok: true, q: '', items: [] } };
const REPO_ITEMS = [
  { number: 11, title: 'repo hit one', state: 'open', user: 'carol', labels: ['bug'], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null },
  { number: 12, title: 'repo hit two', state: 'open', user: 'dave', labels: [], comments: 0, kind: 'pull', status: 'open', merged: false, draft: false, pull_request: { merged_at: null } },
];
const REPO_OK = (q, over) => Object.assign({ ok: true, q: q, page: 1, perPage: 50, hasNext: false, totalPages: 1, totalCount: 2, incompleteResults: false, items: REPO_ITEMS }, over || {});

const type = (view, text) => {
  const input = view.el('zc-search-input');
  input.value = text;
  input.fire('input', {});
  return input;
};
const bootSearch = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);

/* ======================================================================
 * 挂载形状与本地匹配
 * ====================================================================== */
test('搜索条挂进 #zc-filters：筛选条在前、搜索条在后；输入框/清空钮/按钮可访问名齐全，清空钮仅有输入时显示', async () => {
  const view = await bootSearch();
  const host = view.el('zc-filters');
  /* W2 起：本地过滤条收进「筛选」浮层，主条只有筛选条与搜索条 */
  assert.deepEqual(host.children.map((n) => n.id), ['zc-filters-bar', 'zc-search-bar'], '筛选条在前、搜索条在后');
  const input = view.el('zc-search-input');
  assert.ok(input !== null, '搜索输入框在场');
  assert.equal(input.getAttribute('type'), 'text', 'type=text（规避 WebKit 原生清除钮，不与自绘清空钮双 ✕）');
  assert.equal(input.getAttribute('aria-label'), '搜索话题与 PR');
  assert.equal(input.getAttribute('placeholder'), '搜索 #编号、标题、标签或 @作者...', '占位符照参考 searchPlaceholder');
  const clear = view.el('zc-search-clear');
  assert.equal(clear.getAttribute('aria-label'), '清空');
  assert.equal(clear.getAttribute('hidden'), '', '无输入时清空钮隐藏（[hidden] 切换）');
  assert.equal(view.el('zc-search-repo').textContent, '在全仓搜索');
  assert.ok(view.doc.getElementById('zc-search-style') !== null, '样式元素挂在 head');
  const status = view.el('zc-search-status');
  assert.ok(status !== null && status.textContent === '', '初始状态行为空');
  assert.equal(view.zc.filters.mode(), 'list', '初始为列表模式');
  assert.equal(callsOf(view, 'community_search').length, 0, '挂载不发搜索请求');
  type(view, 'crash');
  assert.equal(view.el('zc-search-clear').getAttribute('hidden'), null, '有输入时清空钮显示');
  view.click('#zc-search-clear');
  assert.equal(view.el('zc-search-clear').getAttribute('hidden'), '', '清空后隐藏回去');
  assert.equal(view.el('zc-search-input').value, '', '清空后输入框为空');
  assert.ok(view.doc.activeElement === view.el('zc-search-input'), '清空后输入框回焦（照参考 clear 后 focus）');
});

test('本地匹配语法：编号（123/#42）、作者（author: 整串／@login 子串）、标签、haystack 子串；首键即时生效且零工具调用', async () => {
  const view = await bootSearch();
  type(view, '42');
  assert.equal(view.zc.filters.mode(), 'local', '首键即时生效（无在途窗口时立即应用，不等 80ms）');
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '纯数字按编号匹配');
  const pendingBefore = view.clock.pending();
  type(view, '#7');
  assert.equal(view.clock.pending(), pendingBefore, '后续键重排同一枚 80ms 尾沿窗口（不新增定时器）');
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '后续键走尾沿：窗口未到期仍显首键结果');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7], '尾沿到期应用最新词（#7 按编号匹配）');
  type(view, 'author:alice');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7, 5], '作者限定符整串匹配，大小写不敏感');
  type(view, 'AUTHOR:BOB');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '作者限定符不区分大小写');
  type(view, '@alice');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7, 5], '@login 识别为作者（子串命中）');
  type(view, '@ali');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7, 5], '@login 是作者子串匹配（author: 是整串，两者口径不同）');
  type(view, 'label:bug');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '标签匹配');
  type(view, 'LABEL:gui');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7], '标签限定符不区分大小写');
  type(view, 'readme');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [5], '纯文本按 haystack 子串（标题字段命中，大小写不敏感）');
  type(view, 'zzz-no-match');
  view.advance(80);
  await flush();
  assert.equal(view.zc.filters.items().length, 0, '无命中为空集');
  const note = view.el('zc-search-status');
  assert.ok(note.textContent.includes('本地结果'), '本地标记在场');
  assert.ok(note.textContent.includes('全仓索引'), '口径标注＝全仓索引（不再只搜已加载页）');
  type(view, 'crash');
  view.advance(80);
  await flush();
  assert.ok(view.el('zc-search-status').textContent.includes('命中 1/3 条'), '命中数标注覆盖范围');
  assert.equal(callsOf(view, 'community_search').length, 0, '本地匹配全程零工具调用（全仓只在回车/按钮）');
});

test('haystack 命中面（照参考）：#帖号／@作者／标签名参与纯文本子串，@login 可裸搜，PR head 缺省忽略', async () => {
  const prItem = { number: 9, title: 'pr thing', state: 'open', user: 'carol', labels: [], comments: 0, kind: 'pull', status: 'open', merged: false, draft: false, pull_request: { merged_at: null }, head: 'feature-branch' };
  const view = await H.boot({
    community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM_7, ITEM_42, prItem] },
    community_ready: { ok: true },
    community_search: { ok: true, items: [] },
  });
  type(view, 'gui');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7], '裸标签名按 haystack 命中（占位符承诺的「标签」可搜）');
  type(view, 'bug');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '裸标签名命中第二条');
  type(view, 'alice');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7], '裸作者名按 haystack 的 @作者 段命中');
  type(view, '@carol');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [9], '@login 形式命中 PR 作者');
  type(view, '#7');
  view.advance(80);
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7], '#帖号段参与 haystack（编号仍走整串专用解析优先）');
  type(view, 'feature-branch');
  view.advance(80);
  await flush();
  assert.equal(view.zc.filters.items().length, 0, 'PR head 字段缺省忽略（我方条目不进 haystack）');
  assert.equal(callsOf(view, 'community_search').length, 0, '本地 haystack 匹配零工具调用');
});

test('IME 合成确认键不触发提交：Enter 带 isComposing／keyCode 229 被拦下，普通回车照发', async () => {
  const hang = hangTool();
  const view = await bootSearch({ community_search: hang });
  const input = type(view, 'alpha');
  const before = callsOf(view, 'community_search').length;
  input.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(callsOf(view, 'community_search').length, before, 'isComposing=true：合成确认键不提交');
  input.fire('keydown', { key: 'Enter', keyCode: 229 });
  assert.equal(callsOf(view, 'community_search').length, before, 'keyCode 229：合成过程键不提交');
  input.fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_search').length, before + 1, '普通回车立即提交全仓');
});

test('IME 不打断：合成中的输入不应用、compositionend 统一应用；重绘不重建输入框', async () => {
  const view = await bootSearch();
  const input = view.el('zc-search-input');
  input.value = 'cra';
  input.fire('compositionstart', {});
  input.fire('input', {});
  view.advance(200);
  await flush();
  assert.equal(view.zc.filters.mode(), 'list', '合成中不应用（不打断输入法选词）');
  input.value = 'crash';
  input.fire('input', {});
  input.fire('compositionend', {});
  await flush();
  assert.equal(view.zc.filters.mode(), 'local', '合成结束统一应用');
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [42], '命中正确');
  assert.equal(view.el('zc-search-input'), input, '重绘不重建输入框（焦点与节点原样）');
});

/* ======================================================================
 * 防抖、立即发、慢请求与结果标记
 * ====================================================================== */
test('全仓不随打字自动发：输入停顿 300ms 仍是零搜索请求（本地已过滤），回车/按钮才发且输入原样透传', async () => {
  const view = await bootSearch({
    community_search: (input) => REPO_OK(input && input.q),
  });
  type(view, 'C# "a+b" 搜索');
  assert.equal(callsOf(view, 'community_search').length, 0, '输入即时不发');
  view.advance(300);
  await flush();
  assert.equal(callsOf(view, 'community_search').length, 0, '输入停顿 300ms 仍不发全仓（W2：搜索配额不随打字消耗）');
  assert.equal(view.zc.filters.mode(), 'local', '本地命中已生效');
  view.click('#zc-search-repo');
  const calls = callsOf(view, 'community_search');
  assert.equal(calls.length, 1, '按钮立即发');
  assert.deepEqual(Object.assign({}, calls[0].input), { q: 'C# "a+b" 搜索' }, '特殊字符原样送达（编码在扩展侧完成）');
  await flush();
  assert.equal(view.zc.filters.mode(), 'repo');
  assert.deepEqual(view.zc.filters.rawItems().map((i) => i.number), [11, 12], '全仓命中写进筛选模型');
  assert.ok(view.el('zc-search-status').textContent.includes('全仓结果 2 条'), '全仓标记在场');
  assert.equal(view.phase(), 'ready');
});

test('回车与「在全仓搜索」按钮立即发：不等防抖；慢请求期间显示正在全仓搜索', async () => {
  const hang = hangTool();
  const view = await bootSearch({ community_search: hang });
  const input = type(view, 'alpha');
  input.fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_search').length, 1, '回车立即发');
  assert.ok(view.el('zc-search-status').textContent.includes('正在全仓搜索…'), '慢请求状态在场');
  const calls = callsOf(view, 'community_search');
  assert.deepEqual(Object.assign({}, calls[0].input), { q: 'alpha' });
  hang.resolve(REPO_OK('alpha'));
  await flush();
  assert.ok(view.el('zc-search-status').textContent.includes('全仓结果 2 条'));

  const hang2 = hangTool();
  view.tool('community_search', hang2);
  view.click('#zc-search-repo');
  assert.equal(callsOf(view, 'community_search').length, 2, '按钮立即发');
  hang2.resolve(REPO_OK('alpha'));
  await flush();
  assert.ok(view.el('zc-search-status').textContent.includes('全仓结果 2 条'));
});

test('乱序响应丢弃：换代后旧回包不覆盖新结果；cancelled 静默不翻错误', async () => {
  const hangs = [];
  const tool = () => { const h = hangTool(); hangs.push(h); return h; };
  const view = await bootSearch({ community_search: tool });
  type(view, 'alpha');
  view.click('#zc-search-repo');   // 第 1 代（alpha）
  type(view, 'beta');
  view.click('#zc-search-repo');   // 第 2 代（beta），旧代次作废
  assert.equal(view.zc.search.state().gen, 2, '每次全仓搜索换代');
  hangs[1].resolve(REPO_OK('beta', { items: [REPO_ITEMS[0]] }));
  await flush();
  assert.deepEqual(view.zc.filters.rawItems().map((i) => i.number), [11], '当前代次结果生效');
  hangs[0].resolve(REPO_OK('alpha', { items: REPO_ITEMS }));
  await flush();
  assert.deepEqual(view.zc.filters.rawItems().map((i) => i.number), [11], '迟到旧回包被丢弃');
  /* cancelled：静默忽略，不翻错误态、不自动重试 */
  const hang3 = hangTool();
  view.tool('community_search', hang3);
  type(view, 'gamma');
  view.click('#zc-search-repo');
  hang3.resolve({ ok: false, error: 'cancelled' });
  await flush();
  assert.equal(view.phase(), 'ready');
  assert.ok(!view.el('zc-search-status').textContent.includes('请求无效'), 'cancelled 不产生错误文案');
  assert.equal(callsOf(view, 'community_search').length, 3, 'cancelled 不自动重试');
  /* 失败按 kind 显示（client 文案），列表四态不动 */
  const hang4 = hangTool();
  view.tool('community_search', hang4);
  type(view, 'delta');
  view.click('#zc-search-repo');
  hang4.resolve({ ok: false, error: 'forbidden', kind: 'permission' });
  await flush();
  assert.ok(view.el('zc-search-status').textContent.includes('没有访问权限'), '错误文案按 kind');
  assert.equal(view.phase(), 'ready', '搜索失败不动全局四态（保留已有结果）');
});

test('全仓分页：程序化翻页（ZC.search.setPage）改全仓页码，列表页码原样保留', async () => {
  const view = await bootSearch({
    community_search: (input) => {
      const page = input && input.page ? input.page : 1;
      return REPO_OK(input && input.q, {
        page: page,
        hasNext: page < 2,
        totalPages: 2,
        items: page === 2 ? [REPO_ITEMS[1]] : REPO_ITEMS,
      });
    },
  });
  type(view, 'repo hit');
  view.click('#zc-search-repo');
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [11, 12]);
  view.zc.search.setPage(2);   /* 全仓车道自己的翻页入口（服务端翻页控件已撤，此车道保留） */
  await flush();
  const calls = callsOf(view, 'community_search');
  assert.deepEqual(Object.assign({}, calls[1].input), { q: 'repo hit', page: 2 }, '搜索模式翻页带 page=2');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [12]);
  assert.ok(view.zc.filters.meta().totalCount === 2, '全仓统计经 meta 暴露（T042 消费）');
  assert.equal(view.zc.filters.state().page, 1, '列表页码原样保留（索引模型恒 1）');
  view.click('#zc-search-clear');
  assert.equal(view.zc.filters.state().page, 1, '退出搜索后列表页码仍为 1');
});

/* ======================================================================
 * repo: 覆盖尝试、退出恢复、unmount
 * ====================================================================== */
test('repo: 尝试被拒：本地预检零请求＋明确提示；扩展侧 invalid_input 兜底经 ZC.api.search 可达', async () => {
  const toolCalls = [];
  const view = await bootSearch({
    community_search: (input) => { toolCalls.push(input); return { ok: false, error: 'invalid_input', kind: 'client' }; },
  });
  type(view, 'repo:evil/x');
  view.advance(80);
  await flush();
  assert.equal(toolCalls.length, 0, '打字阶段零请求（全仓只在提交）');
  view.click('#zc-search-repo');
  assert.equal(toolCalls.length, 0, '本地预检：提交含 repo: 的词不发请求');
  assert.ok(view.el('zc-search-status').textContent.includes('搜索词不能包含 repo: 限定符（已固定为本仓库）'), '提示文案在场');
  type(view, 'trust repo:me/x');
  view.click('#zc-search-repo');
  assert.equal(toolCalls.length, 0, '词中 repo: 同样拦截');
  type(view, 'REPO:Case/X');
  view.click('#zc-search-repo');
  assert.equal(toolCalls.length, 0, '不区分大小写');
  /* 直接走工具层（绕过模块预检）验证扩展侧兜底形状：invalid_input 零请求 */
  const verdict = await view.zc.api.search('repo:evil/x');
  assert.deepEqual({ ok: verdict.ok, code: verdict.code }, { ok: false, code: 'invalid_input' });
  assert.deepEqual(toolCalls[toolCalls.length - 1], { q: 'repo:evil/x' }, '兜底路径的 q 原样（扩展侧拒绝并零请求）');
});

test('退出搜索恢复筛选状态：快照还原不发列表请求；清空输入与按钮同路径；切分类退出搜索', async () => {
  const view = await bootSearch({
    community_search: (input) => REPO_OK(input && input.q),
  });
  view.zc.filters.setCategory('open');   // 先换筛选，验证恢复「不丢筛选状态」
  await flush();
  const listCallsAfterFilter = callsOf(view, 'community_list').length;
  assert.deepEqual(view.zc.filters.items().map((i) => i.number), [7, 42], '开放类两条');
  type(view, 'docs');
  view.click('#zc-search-repo');
  await flush();
  assert.equal(view.zc.filters.mode(), 'repo');
  assert.deepEqual(view.zc.filters.rawItems().map((i) => i.number), [11, 12], '搜索结果整体替换');
  view.click('#zc-search-clear');
  assert.equal(view.zc.filters.mode(), 'list', '退回列表模式');
  assert.equal(view.zc.filters.state().category, 'open', '筛选状态不丢');
  assert.deepEqual(view.zc.filters.items().map((i) => i.number), [7, 42], '按快照恢复列表条目');
  assert.equal(callsOf(view, 'community_list').length, listCallsAfterFilter, '恢复不发列表请求');
  assert.ok(view.el('zc-search-status').textContent === '', '状态行清空');
  const input = view.el('zc-search-input');
  assert.ok(input.value === '', '输入框清空');
  /* 输入框清空（不点按钮）同样退出 */
  type(view, 'readme');
  view.click('#zc-search-repo');
  await flush();
  assert.equal(view.zc.filters.mode(), 'repo');
  type(view, '');
  assert.equal(view.zc.filters.mode(), 'list', '清空输入即退出');
  assert.deepEqual(view.zc.filters.items().map((i) => i.number), [7, 42], '恢复开放类快照');
  /* 搜索进行中切分类：模式回列表，迟到的全仓回包静默丢弃 */
  const hang = hangTool();
  view.tool('community_search', hang);
  type(view, 'slow');
  view.click('#zc-search-repo');
  assert.equal(view.zc.filters.mode(), 'repo');
  view.zc.filters.setCategory('closed');
  await flush();
  assert.equal(view.zc.filters.mode(), 'list', '列表取数退出搜索模式');
  assert.deepEqual(view.zc.filters.items().map((i) => i.number), [5], '关闭类一条');
  hang.resolve(REPO_OK('slow'));
  await flush();
  /* 假 community_list 与 state 参数无关（回全量三条）：断言重点是迟到的全仓回包不落模型 */
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [7, 42, 5], '模式已离开：迟到回包丢弃');
  assert.equal(view.zc.filters.mode(), 'list');
});

test('unmount：清防抖定时器、退订、摘条与样式、退出搜索恢复列表；可干净重挂', async () => {
  const view = await bootSearch({
    community_search: (input) => REPO_OK(input && input.q),
  });
  view.advance(60000);   // T057 喂弹幕接线：首屏 list 成功后在播帧链，播完归零再计数
  await flush();
  /* B2 起自动同步（68-fg-sync）在就绪态常驻自己的节拍定时器：本模块只认「相对基线」 */
  const idle = view.clock.pending();
  type(view, 'docs');
  assert.ok(view.clock.pending() >= idle + 1, '合并窗定时器在场（首键应用后仍排 80ms 空窗承接后续键）');
  const entry = view.zc.modules.find((m) => m.name === 'search');
  entry.module.unmount();
  assert.ok(view.clock.pending() <= idle, '防抖定时器清零（回到其它模块的稳态基线）');
  assert.ok(view.el('zc-search-bar') === null, '搜索条已摘除');
  assert.ok(view.doc.getElementById('zc-search-style') === null, '样式已摘除');
  assert.equal(view.zc.filters.mode(), 'list', '卸载退出搜索');
  assert.deepEqual(view.zc.filters.items().map((i) => i.number), [7, 42, 5], '恢复全量列表');
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
  entry.module.mount();
  assert.ok(view.el('zc-search-bar') !== null, '可干净重挂');
  assert.deepEqual(view.el('zc-filters').children.map((n) => n.id), ['zc-filters-bar', 'zc-search-bar'], '重挂后主条两条俱全（本地条在浮层）');
});

/* ======================================================================
 * 词条与静态守卫
 * ====================================================================== */
test('词条：search.* 中英键集与占位符一致，源码引用键全部存在，en 界面生效', async () => {
  const view = await H.boot(TOOLS_OK, { locale: 'en-US' });
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('search.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 11, 'search 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '49-search.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcSearchT\("([a-z0-9]+(?:\.[a-z0-9]+)*)"/g)].map((m) => 'search.' + m[1]))];
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  assert.equal(view.el('zc-search-repo').textContent, 'Search whole repo', 'en 实时生效');
  assert.equal(view.el('zc-search-input').getAttribute('placeholder'), 'Search #number, title, label or @author...', 'en 占位符照参考');
  assert.equal(view.el('zc-search-input').getAttribute('aria-label'), 'Search Issues and PRs', 'en 可访问名大小写照参考');
  assert.equal(view.el('zc-search-clear').getAttribute('aria-label'), 'Clear', 'en 清空钮 aria 照参考');
});

test('静态守卫：15/49 分片顶层只声明＋ZC.register，禁用接口与参考仓库痕迹零出现', () => {
  const parts = listParts();
  assert.equal(parts.indexOf('15-css-search.js'), parts.indexOf('14-css-composer.js') + 1, '搜索样式分片紧跟 composer 样式');
  assert.equal(parts.indexOf('49-search.js'), parts.indexOf('48-filters.js') + 1, 'search 分片紧跟 filters');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '15-css-search.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '49-search.js'), 'utf8');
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
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'], [/\bimportScripts\b/, 'importScripts'],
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
  const raw = fs.readFileSync(path.join(SRC_DIR, '15-css-search.js'), 'utf8');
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
  assert.equal(raw.split('ZC_SEARCH_CSS').length - 1, 1, '15 分片只携带常量');
  const modRaw = fs.readFileSync(path.join(SRC_DIR, '49-search.js'), 'utf8');
  assert.equal(modRaw.split('ZC_SEARCH_CSS').length - 1, 2, 'CSS 经 style 元素 textContent 注入，消费恰两处');
});

test('40-api：ZC.api.search 只携带业务键（缺省 page/refresh 省略），经 community_search 工具', async () => {
  const calls = [];
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_search: (input) => { calls.push(Object.assign({}, input)); return { ok: true, items: [] }; },
  }, { noBoot: true });
  const entry = view.zc.modules.find((m) => m.name === 'search');
  entry.module.init({ zc: view.zc });
  const api = view.zc.api;
  api.search('hello');
  api.search('w', { state: 'open', page: 3, perPage: 25, refresh: true });
  assert.deepEqual(calls[0], { q: 'hello' }, '缺省键一律省略');
  assert.deepEqual(calls[1], { q: 'w', state: 'open', page: 3, perPage: 25, refresh: true });
});
