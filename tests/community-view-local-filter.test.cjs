'use strict';
/* tests/community-view-local-filter.test.cjs —— T069 本地过滤（src/community-view/48-filters.js
 * 本地层＋13-css-filters.js 的 ZC_LOCAL_CSS＋54-list.js 滚动快照＋56-activity.js isBot 出口）
 * 的离线回归。夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩
 * + 假时钟 + 可编程假 window.zcode.callTool），零真实网络，不读也不写 plugins/ 产物。
 * 卡面举证逐条落用例：
 *  - 只影响本地展示：输入／开关／重置全程工具调用计数不变（桩 api 计数）、params() 与分页不动、
 *    rawItems()（服务端当前页原条目）不动；
 *  - 不执行用户正则：匹配全是字面比较（正则元字符 . | ( 按普通文本），静态守卫禁 48/54/56 出现
 *    RegExp 构造与 .test/.match/.exec（变异自证见租约证据目录 /tmp 变异记录：改成 new RegExp(input) 必红）；
 *  - 三类过滤：作者（登录名整串、忽略大小写）、关键词（标题／随附正文包含、忽略大小写）、
 *    Bot（沿用 T053 bot 口径：[bot] 后缀或已知基名精确匹配）；
 *  - 计数文案「本地筛选 N/M」N＝最终可见（先服务端后本地）、M＝已加载条目数；
 *  - 重置一键清空三类并恢复列表、滚动位置与已挂窗口（54-list 进入过滤前快照）；
 *  - 去抖一次性定时器（unmount 清零）、unmount 摘条／样式／监听且模型保留到视图关闭；
 *  - 与 T040（服务端 category/label）及 T041 搜索叠加＝先服务端后本地；
 *  - 窄屏与 CSS 卫生静态断言（@container 519、flex-wrap、min-width:0、--zc-* 令牌、
 *    动画忽略系统减少动态效果——2026-12-18 裁定，reduce 块已删）。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、判空用 assert.ok(x === null)、
 * 不固定 sleep 后断言（假时钟 advance / setImmediate flush）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, SRC_DIR } = H;

/* ---------- fixture：作者／标题／bot／已删除作者／随附正文全覆盖 ---------- */
const T0 = '2026-12-01T00:00:00Z';
const item = (n, title, user, extra) => Object.assign({
  number: n, title: title, state: 'open', user: user, labels: [], comments: 0,
  kind: 'issue', status: 'open', merged: null, pull_request: null,
  created_at: T0, updated_at: T0, draft: false,
}, extra || {});
const ITEMS = [
  item(1, 'Fix login crash on Windows', 'alice'),
  item(2, 'Add dark mode toggle', 'Bob', { labels: ['gui'] }),
  item(3, 'docs: update readme', 'carol', { state: 'closed', status: 'closed' }),
  item(4, 'Bump webpack from 1 to 2', 'dependabot[bot]', { state: 'closed', status: 'merged', merged: true, kind: 'pull', pull_request: { merged_at: T0 } }),
  item(5, 'CI rebuild cache', { login: 'github-actions[bot]' }),
  item(6, 'Renovate dependency pins', 'renovate'),
  item(7, 'my-dependabot config drift', 'my-dependabot'),
  item(8, 'guest note', null, { body: '正文提到 zzbodysign 词' }),
];
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: ITEMS };
const TOOLS_OK = { community_list: LIST_OK, community_ready: { ok: true } };

const REPO_ITEMS = [
  item(11, 'repo hit one', 'carol'),
  item(12, 'repo hit two', 'dave'),
];
const bigList = (n) => ({
  ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
  items: Array.from({ length: n }, (_, i) => item(i + 1, 'post ' + (i + 1), 'u' + (i % 9))),
});

/* ---------- 夹具助手 ----------
 * W2 起：本地过滤条收进「筛选」浮层（挂 #zc-dialog）——所有本地交互先确保浮层开着
 * （zcFiltersOpenPanel 是同步构建，点击即挂好，无须等微任务）。 */
const ensureLocal = (view) => {
  if (view.el('zc-local-bar') === null) view.click('#zc-filters-toggle');
};
const typeLocal = (view, id, text) => {
  ensureLocal(view);
  const input = view.el(id);
  input.value = text;
  input.fire('input', {});
  return input;
};
const clickLocal = (view, id) => {
  ensureLocal(view);
  return view.click(id);
};
const visibleNumbers = (view) => view.plain(view.zc.filters.items().map((i) => i.number));
const searchText = (view, id) => {
  const node = view.el(id);
  return node === null ? null : node.textContent;
};

/* ======================================================================
 * 挂载形状与零调用
 * ====================================================================== */
test('本地过滤条收进「筛选」浮层：主条只有筛选条与搜索条；徽标/输入/开关/重置/计数齐全且挂载零调用', async () => {
  const view = await H.boot(TOOLS_OK);
  const host = view.el('zc-filters');
  assert.deepEqual(host.children.map((n) => n.id), ['zc-filters-bar', 'zc-search-bar'], '主条＝筛选条＋搜索条（本地条收进浮层，不再占主条）');
  assert.ok(view.el('zc-local-bar') === null, '浮层未开时本地条不在文档');
  ensureLocal(view);
  const bar = view.el('zc-local-bar');
  assert.ok(bar !== null, '本地过滤条在场');
  assert.equal(bar.getAttribute('role'), 'group');
  assert.equal(bar.getAttribute('aria-label'), '本地过滤');
  const badge = bar.querySelector('.zc-local-badge');
  assert.ok(badge !== null, '「本地」徽标在场（与服务端筛选视觉区分）');
  assert.ok(badge.textContent.includes('本地'), '徽标文案');
  assert.ok(String(badge.getAttribute('title')).includes('不改变索引数据'), '徽标说明口径');
  const author = view.el('zc-local-author');
  assert.equal(author.getAttribute('type'), 'text');
  assert.equal(author.getAttribute('aria-label'), '作者');
  assert.ok(String(author.getAttribute('placeholder')).includes('完整匹配'), '作者占位符写明整串口径');
  const keyword = view.el('zc-local-keyword');
  assert.equal(keyword.getAttribute('aria-label'), '关键词');
  assert.ok(view.el('zc-local-bots') !== null, '隐藏机器人开关在场');
  assert.ok(view.el('zc-local-bots').getAttribute('aria-pressed') === 'false', '开关默认不按下');
  assert.equal(view.el('zc-local-reset').textContent, '重置本地过滤');
  assert.ok(searchText(view, 'zc-local-count') === '', '未启用时计数行为空');
  assert.ok(view.doc.getElementById('zc-local-style') !== null, '样式元素挂在 head（打开浮层时注入）');
  assert.ok(view.qa('.zc-filters-btn').length >= 3, '浮层里的排序三钮未被挤掉');
  assert.deepEqual(view.plain(view.zc.filters.state()), { category: 'all', sort: 'updated', label: '', page: 1, mode: 'list' }, 'state() 保持服务端模型口径（本地层不混入）');
  assert.deepEqual(view.plain(view.zc.filters.local()), { author: '', keyword: '', hideBots: false, active: false }, 'local() 只读快照');
  assert.equal(callsOf(view, 'community_list').length, 1, '挂载仍只有启动取数一次');
});

test('isBot 出口：56-activity 的 bot 口径（[bot] 后缀＋已知基名精确）经 ZC.activity.isBot 暴露', async () => {
  const view = await H.boot(TOOLS_OK);
  const isBot = view.zc.activity.isBot;
  assert.equal(typeof isBot, 'function');
  assert.equal(isBot('dependabot[bot]'), true);
  assert.equal(isBot('Dependabot'), true, '已知基名不区分大小写');
  assert.equal(isBot('CODECOV'), true);
  assert.equal(isBot({ login: 'github-actions[bot]' }), true, '对象形取 login');
  assert.equal(isBot('alice'), false);
  assert.equal(isBot('my-dependabot'), false, '基名须全名精确，前缀不算');
  assert.equal(isBot('someone-bot'), false, '无 [bot] 后缀的普通名不算');
  assert.equal(isBot(''), false);
  assert.equal(isBot(null), false);
});

/* ======================================================================
 * 作者过滤：整串、忽略大小写、字面比较
 * ====================================================================== */
test('作者过滤：登录名整串匹配、忽略大小写；子串与部分串不命中；正则元字符按字面', async () => {
  const view = await H.boot(TOOLS_OK);
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], 'alice 命中');
  typeLocal(view, 'zc-local-author', 'ALICE');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '大小写不敏感');
  typeLocal(view, 'zc-local-author', 'ali');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '部分串不是命中（整串口径）');
  typeLocal(view, 'zc-local-author', 'bob');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], 'Bob 以大小写不敏感整串命中');
  typeLocal(view, 'zc-local-author', 'c(');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '正则元字符按字面文本，不抛错不展开');
  typeLocal(view, 'zc-local-author', 'alice  ');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '首尾空白去除');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [1, 2, 3, 4, 5, 6, 7, 8], '全量索引原条目不动');
  assert.deepEqual(view.plain(view.zc.filters.params()), { action: 'load', page: 1 }, '索引请求参数不动（筛选全在本地）');
});

/* ======================================================================
 * 关键词过滤：标题／随附正文包含、忽略大小写、控制字符剔除
 * ====================================================================== */
test('关键词过滤：标题子串、随附正文字段兜底、大小写不敏感、控制字符剔除、正则元字符按字面', async () => {
  const view = await H.boot(TOOLS_OK);
  typeLocal(view, 'zc-local-keyword', 'LOGIN');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '标题子串大小写不敏感');
  typeLocal(view, 'zc-local-keyword', 'dark mode');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], '带空格短语按字面包含');
  typeLocal(view, 'zc-local-keyword', 'zzbodysign');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [8], '扩展侧随附正文字段在场时参与包含匹配');
  typeLocal(view, 'zc-local-keyword', 'log\u0001in');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '控制字符剔除后按清洗值匹配');
  typeLocal(view, 'zc-local-keyword', 'log\u0000in\u0007');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], 'NUL 与 BEL 同样剔除');
  typeLocal(view, 'zc-local-keyword', 'cr.sh');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '点号按字面：不是「任意字符」（正则语义会命中 crash）');
  typeLocal(view, 'zc-local-keyword', 'issue|pr');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '竖线按字面：不构造交替分支');
  typeLocal(view, 'zc-local-keyword', '');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '清空关键词恢复全量');
});

test('输入卫生：超长输入截到上限仍不抛不误命中；C1 控制字符剔除；回显经 textContent', async () => {
  const view = await H.boot({
    community_list: {
      ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
      items: [item(1, 'y'.repeat(130), 'alice'), item(2, '短标题', 'bob')],
    },
    community_ready: { ok: true },
  });
  typeLocal(view, 'zc-local-author', 'a'.repeat(300) + 'lice');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '作者截到 80 上限后与真实登录名不再全等（不误命中）');
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1]);
  typeLocal(view, 'zc-local-keyword', 'y'.repeat(60) + 'zzz' + 'y'.repeat(63));
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '关键词截到 120 上限：中段杂质随截断进入比较值，不再包含命中');
  typeLocal(view, 'zc-local-keyword', 'y'.repeat(120));
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '恰好 120 上限的字面包含命中');
  typeLocal(view, 'zc-local-author', '');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '作者清空、关键词（120y）仍在：只剩 1 号');
  typeLocal(view, 'zc-local-keyword', '\u0085短');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], 'C1 控制字符（U+0085 NEL）剔除后按「短」命中');
  const count = searchText(view, 'zc-local-count');
  assert.ok(count.includes('本地筛选'), '计数文案在场（回显走 textContent）');
});

/* ======================================================================
 * Bot 隐藏：T053 口径，标而不剔 → 开关才剔
 * ====================================================================== */
test('Bot 隐藏：默认标而不剔；开启后 [bot] 后缀与已知基名精确匹配都隐藏，前缀相似的普通名保留', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '默认全量（含机器人）');
  clickLocal(view, '#zc-local-bots');
  await flush();
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 7, 8], '4/5（[bot] 后缀）与 6（renovate 基名）隐藏；7 my-dependabot 与 8 已删除作者保留');
  assert.ok(view.el('zc-local-bots').getAttribute('aria-pressed') === 'true', '开关按下态');
  clickLocal(view, '#zc-local-bots');
  await flush();
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '再点恢复全量');
  assert.ok(view.el('zc-local-bots').getAttribute('aria-pressed') === 'false');
});

/* ======================================================================
 * 计数文案与口径
 * ====================================================================== */
test('计数文案「本地筛选 N/M」：N＝最终可见（先筛选后本地）、M＝全量索引条目数；未启用退场；en 生效', async () => {
  const view = await H.boot(TOOLS_OK);
  ensureLocal(view);
  assert.ok(searchText(view, 'zc-local-count') === '', '未启用无计数');
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(250);
  await flush();
  assert.ok(searchText(view, 'zc-local-count').includes('本地筛选 1/8'), 'N/M 如实：' + searchText(view, 'zc-local-count'));
  view.zc.filters.setCategory('open');
  await flush();
  assert.ok(searchText(view, 'zc-local-count').includes('本地筛选 1/8'), '分类本地做：M＝全量索引条数不变，N 随可见集实际');
  view.zc.filters.resetLocal();
  await flush();
  assert.ok(searchText(view, 'zc-local-count') === '', '重置后退场');
  assert.deepEqual(visibleNumbers(view), [1, 2, 5, 6, 7, 8], '仅剩分类筛选（开放类，本地做）');
  const en = await H.boot(TOOLS_OK, { locale: 'en-US' });
  typeLocal(en, 'zc-local-author', 'alice');
  en.advance(250);
  await flush();
  assert.ok(searchText(en, 'zc-local-count').includes('Local filter 1/8'), 'en 计数生效');
  assert.equal(en.el('zc-local-author').getAttribute('placeholder'), 'Author login (exact match, case-insensitive)', 'en 占位符');
});

/* ======================================================================
 * 与 T040 叠加：先服务端后本地
 * ====================================================================== */
test('与分类/标签叠加：category（本地）、label（客户端）与本地三类可叠加，params 不含任何查询键', async () => {
  const view = await H.boot(TOOLS_OK);
  view.zc.filters.setCategory('open');
  await flush();
  assert.equal(callsOf(view, 'community_list').length, 1, '切分类零请求');
  assert.deepEqual(view.plain(view.zc.filters.params()), { action: 'load', page: 1 }, '请求参数只有索引首页 load');
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [1], '开放 ∩ alice');
  const labelSelect = view.el('zc-filters-label');
  labelSelect.value = 'gui';
  labelSelect.fire('change', {});
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '标签 gui 的条目（2 号，作者 Bob）被作者过滤排除');
  typeLocal(view, 'zc-local-author', 'bob');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], '开放 ∩ gui ∩ bob');
  assert.ok(searchText(view, 'zc-local-count').includes('本地筛选 1/8'));
  view.zc.filters.resetLocal();
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], '重置后只剩分类＋标签两层');
  assert.deepEqual(view.plain(view.zc.filters.params()), { action: 'load', page: 1 }, '本地重置不动请求参数');
});

/* ======================================================================
 * 与 T041 搜索叠加：搜索结果替换条目后本地层照常作用
 * ====================================================================== */
test('与搜索叠加：全仓结果落位后本地过滤在其上收窄；退出搜索后本地层继续作用于列表', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_search: (input) => ({ ok: true, q: input && input.q, page: 1, perPage: 50, hasNext: false, totalPages: 1, totalCount: 2, incompleteResults: false, items: REPO_ITEMS }),
  }));
  const searchInput = view.el('zc-search-input');
  searchInput.value = 'repo hit';
  searchInput.fire('input', {});
  view.advance(80);   // 本地命中先上（80ms 防抖）
  await flush();
  view.click('#zc-search-repo');   // W2 起：全仓搜索只走回车／按钮（不随打字自动发）
  await flush();
  assert.equal(view.zc.filters.mode(), 'repo');
  typeLocal(view, 'zc-local-keyword', 'two');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [12], '本地关键词在搜索结果上收窄');
  assert.ok(searchText(view, 'zc-local-count').includes('本地筛选 1/2'), 'M＝搜索结果条目数');
  view.click('#zc-search-clear');
  await flush();
  assert.equal(view.zc.filters.mode(), 'list');
  assert.deepEqual(visibleNumbers(view), [], '退出搜索回到列表：本地关键词继续作用（列表条目无一含 two）');
  view.zc.filters.resetLocal();
  await flush();
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '重置恢复');
});

/* ======================================================================
 * 去抖：一次性定时器
 * ====================================================================== */
test('去抖：停顿 250ms 才应用；中途再输入重置计时；应用前可见集不动', async () => {
  const view = await H.boot(TOOLS_OK);
  typeLocal(view, 'zc-local-author', 'alice');
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '输入即时不应用（等去抖）');
  assert.ok(view.clock.pending() >= 1, '去抖定时器在场');
  view.advance(249);
  assert.deepEqual(visibleNumbers(view), [1, 2, 3, 4, 5, 6, 7, 8], '249ms 仍未应用');
  view.advance(1);
  assert.deepEqual(visibleNumbers(view), [1], '250ms 到期应用');
  typeLocal(view, 'zc-local-author', 'al');
  view.advance(200);
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(200);
  assert.deepEqual(visibleNumbers(view), [1], '中途再输入重置计时（两次 200ms 均未到期）');
  view.advance(50);
  assert.deepEqual(visibleNumbers(view), [1], '重置后的 250ms 到期，清洗值 alice 生效');
});

/* ======================================================================
 * 重置：清三类、恢复列表、滚动位置与已挂窗口
 * ====================================================================== */
test('重置：一键清空三类；滚动位置与已挂窗口按进入过滤前快照恢复（deep window 场景）', async () => {
  const view = await H.boot({ community_list: bigList(2000), community_ready: { ok: true } });
  const container = view.el('zc-list');
  /* 窗口/批量常数归 54-list（W2 起 80/80）：这里只钉快照恢复的相对行为 */
  const deepCount = view.zc.list.windowSize + view.zc.list.batchSize * 2;
  view.zc.list.showMore();
  view.zc.list.showMore();
  assert.equal(view.zc.list.renderedCount(), deepCount, '前置：深窗口已扩两批');
  container.setGeometry({ scrollHeight: 30000, clientHeight: 743 });
  container.scrollTop = 5000;
  container.fire('scroll', {});
  assert.equal(container.scrollTop, 5000);
  typeLocal(view, 'zc-local-author', 'u1');
  view.advance(250);
  await flush();
  const narrowed = view.zc.filters.items().length;
  assert.ok(narrowed > 0 && narrowed < 2000, '前置：过滤后是子集（' + narrowed + ' 条）');
  assert.ok(view.qa('.zc-card').length <= narrowed, '过滤后只挂子集卡片');
  clickLocal(view, '#zc-local-reset');
  await flush();
  assert.equal(view.el('zc-local-author').value, '', '输入框清空');
  assert.ok(view.el('zc-local-bots').getAttribute('aria-pressed') === 'false');
  assert.equal(view.zc.filters.items().length, 2000, 'items() 恢复全量');
  assert.equal(view.zc.list.renderedCount(), deepCount, '已挂窗口按进入过滤前的快照恢复');
  assert.equal(container.scrollTop, 5000, '滚动位置按进入过滤前快照恢复');
  assert.ok(view.qa('.zc-card').length === deepCount, '卡片恢复到快照窗口数');
  assert.ok(searchText(view, 'zc-local-count') === '', '计数退场');
  assert.deepEqual(view.plain(view.zc.filters.local()), { author: '', keyword: '', hideBots: false, active: false }, '本地模型清空');
});

test('重置恢复的是「进入过滤前」的位置：过滤后滚动不动、重置回到快照', async () => {
  const view = await H.boot({ community_list: bigList(2000), community_ready: { ok: true } });
  const container = view.el('zc-list');
  container.setGeometry({ scrollHeight: 30000, clientHeight: 743 });
  container.scrollTop = 2400;
  container.fire('scroll', {});
  typeLocal(view, 'zc-local-keyword', 'post 7');
  view.advance(250);
  await flush();
  assert.equal(container.scrollTop, 2400, '过滤过程本身不挪滚动');
  container.scrollTop = 0;   // 模拟真实容器在条目变少时被钳制归零
  container.fire('scroll', {});
  clickLocal(view, '#zc-local-reset');
  await flush();
  assert.equal(container.scrollTop, 2400, '重置按快照回到进入前的位置');
  assert.equal(view.zc.list.renderedCount(), view.zc.list.windowSize, '窗口按快照恢复（常数归 54-list）');
});

/* ======================================================================
 * 只影响本地展示：全程工具调用计数不变
 * ====================================================================== */
test('全程零工具调用：输入/开关/重置全程 calls 计数与 community_list 序列不变；loading 态同样不动', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(view.phase(), 'loading');
  const before = view.calls.length;
  typeLocal(view, 'zc-local-author', 'alice');
  view.advance(250);
  await flush();
  typeLocal(view, 'zc-local-keyword', 'login');
  view.advance(250);
  await flush();
  clickLocal(view, '#zc-local-bots');
  clickLocal(view, '#zc-local-reset');
  await flush();
  view.advance(60000);
  assert.equal(view.calls.length, before, 'loading 态本地过滤全程零调用');
  assert.deepEqual(callsOf(view, 'community_list').map((c) => c.input), [{}], 'community_list 只有启动那一次且输入为空对象');

  const ready = await H.boot(TOOLS_OK);
  const baseline = ready.calls.length;
  const listCalls = callsOf(ready, 'community_list').length;
  typeLocal(ready, 'zc-local-author', 'bob');
  ready.advance(250);
  await flush();
  typeLocal(ready, 'zc-local-keyword', 'dark');
  ready.advance(250);
  await flush();
  clickLocal(ready, '#zc-local-bots');
  clickLocal(ready, '#zc-local-reset');
  ready.advance(250);
  await flush();
  assert.equal(ready.calls.length, baseline, 'ready 态本地过滤全程零新增调用');
  assert.equal(callsOf(ready, 'community_list').length, listCalls, 'community_list 恰启动一次');
  assert.deepEqual(ready.plain(ready.zc.filters.params()), { action: 'load', page: 1 }, 'params() 全程为索引首页 load（分页与排序键不存在）');
});

/* ======================================================================
 * 生命周期：去抖定时器、监听、节点、样式的释放与状态口径
 * ====================================================================== */
test('unmount：防抖定时器清零、摘条/样式/监听；模型保留到视图关闭——重挂按原值回填，未结算击键随定时器丢弃', async () => {
  const view = await H.boot(TOOLS_OK);
  view.advance(60000);   // 让首屏弹幕播完归零，隔离定时器计数
  await flush();
  /* B2 起自动同步（68-fg-sync）在就绪态常驻自己的节拍定时器：本模块只认「相对基线」——
     打字恰多一枚（去抖）、卸载后回到基线；全局绝对计数不归本模块管。 */
  const idle = view.clock.pending();
  typeLocal(view, 'zc-local-author', 'ali');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [], '前置：ali 整串无命中（过滤已应用）');
  typeLocal(view, 'zc-local-author', 'alice');
  assert.ok(view.clock.pending() >= idle + 1, '去抖定时器在场（相对基线恰多一枚以上）');
  const entry = view.zc.modules.find((m) => m.name === 'filters');
  entry.module.unmount();
  assert.ok(view.clock.pending() <= idle, 'unmount 清防抖定时器（回到其它模块的稳态基线）');
  assert.ok(view.el('zc-local-bar') === null, '本地条已摘除');
  assert.ok(view.doc.getElementById('zc-local-style') === null, '本地样式已摘除');
  assert.equal(entry.module.unmount(), undefined, '重复卸载幂等不抛');
  entry.module.mount();
  ensureLocal(view);
  assert.ok(view.el('zc-local-bar') !== null, '可干净重挂（重挂后再开浮层，本地条按模型回填）');
  assert.ok(view.doc.getElementById('zc-local-style') !== null, '重挂样式在场');
  const author = view.el('zc-local-author');
  assert.equal(author.value, 'ali', '模型保留到视图关闭：重挂按已应用值回填（未结算的 alice 随定时器丢弃）');
  assert.deepEqual(visibleNumbers(view), [], '重挂后本地过滤仍生效（口径：保留到视图关闭）');
  view.zc.filters.resetLocal();
  await flush();
  assert.equal(author.value, '', '程序化重置清空输入');
  assert.equal(view.zc.filters.items().length, 8, '重置恢复全量');
});

test('打字不被重绘打断：应用触发重渲染后输入节点原样在场且焦点保持', async () => {
  const view = await H.boot(TOOLS_OK);
  const author = typeLocal(view, 'zc-local-author', 'bob');
  author.focus();
  view.advance(250);
  await flush();
  assert.ok(view.doc.activeElement === view.el('zc-local-author'), '去抖应用重渲染后焦点仍在输入框');
  assert.ok(view.doc.activeElement.value === 'bob', '输入值未被重绘改写');
  view.zc.setLang('en');
  await flush();
  assert.ok(view.doc.activeElement === view.el('zc-local-author'), '语言切换整行重渲染也不打断输入');
  assert.equal(view.el('zc-local-author').getAttribute('placeholder'), 'Author login (exact match, case-insensitive)', '本地条文案随语言同步（不重建节点）');
  const keyword = view.el('zc-local-keyword');
  keyword.focus();
  keyword.value = 'dark';
  keyword.fire('input', {});
  view.zc.filters.setCategory('open');
  await flush();
  assert.ok(view.doc.activeElement === view.el('zc-local-keyword'), '服务端筛选重渲染（控件行重建）不打断本地输入');
  view.advance(250);
  await flush();
  assert.deepEqual(visibleNumbers(view), [2], '清洗值照常应用');
});

/* ======================================================================
 * 静态守卫：用户输入不进任何正则（构造器与正则方法禁用）＋样式与分片卫生
 * ====================================================================== */
test('静态守卫：48/54/56 分片零 RegExp 构造、零 .test/.match/.exec（匹配只经字面 indexOf/全等）', () => {
  const forbidden = ['new RegExp(', 'RegExp(', '.test(', '.match(', '.exec(', '.compile('];
  ['48-filters.js', '54-list.js', '56-activity.js'].forEach((name) => {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const hits = forbidden.filter((token) => src.includes(token));
    assert.deepEqual(hits, [], name + ' 出现正则形态: ' + hits.join(','));
  });
});

test('CSS 卫生与浮层面板：--zc-* 令牌、无字族/hex/z-index、flex-wrap＋min-width:0、减少动态效果；常量跨分片闭环', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '13-css-filters.js'), 'utf8');
  const noComment = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.equal(noComment.split('ZC_LOCAL_CSS').length - 1, 1, '13 分片只携带常量（恰一处声明，剥注释口径）');
  const start = raw.indexOf('var ZC_LOCAL_CSS');
  assert.ok(start >= 0, '找到 ZC_LOCAL_CSS');
  const end = raw.indexOf('].join("\\n")', start);
  const css = raw.slice(start, end);
  assert.ok(css.includes('flex-wrap: wrap'), '换行底座');
  assert.ok(css.includes('min-width: 0'), '输入可收缩');
  assert.ok(!raw.includes('prefers-reduced-motion'), '动画忽略系统减少动态效果（2026-12-18 裁定，reduce 块已删）');
  assert.ok(!css.includes('font-family'), '不硬编码字族');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), '无 hex 颜色');
  assert.ok(!css.includes('z-index'), '不引入 z-index');
  assert.ok(!/[^-]width:\s*\d/.test(css), '不写死普通 width（只允许 max/min-width 配合收缩）');
  const varRefs = css.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0), [], 'CSS 令牌只用 --zc-* 族');
  const modRaw = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  assert.equal(noComment.split('ZC_LOCAL_CSS').length - 1, 1, '13 分片声明恰一处');
  assert.equal(modRaw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('ZC_LOCAL_CSS').length - 1, 2, 'CSS 经 style 元素 textContent 注入，48 消费恰两处（查重＋赋值）');
});

test('词条：filters.local.* 中英键集与占位符一致，源码引用键全部存在', async () => {
  const view = await H.boot(TOOLS_OK, { locale: 'en-US' });
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('filters.local.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 10, 'local 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcFiltersT\("(local\.[a-z0-9.]+)"/g)].map((m) => 'filters.' + m[1]))];
  assert.ok(used.length >= 9, '源码字面量引用的 local 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
});
