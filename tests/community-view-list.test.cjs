'use strict';
/* tests/community-view-list.test.cjs —— T042 话题列表（src/community-view/54-list.js +
 * 16-css-list.js + 30-state.js currentIssue）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物。
 * 覆盖：卡片字段（编号/类型状态标记/草稿/作者含已删除用户/标签 3+N/更新时间/评论数）、
 * 2000 条摘要窗口化（首屏 ≤60 卡、DOM 子节点上限、滚动与 showMore 增量补挂、尾部计数）、
 * 点击选中与 aria-current、键盘 Enter/Space 选中且焦点保持、同键重渲染保持滚动与选中、
 * 筛选变化复位（回顶部清选中）、搜索进入快照原视图／退出恢复、四态由骨架画（本地无匹配
 * 与列表空态区分）、stoppedEarly/truncated 尾部如实、静态守卫（顶层只声明、禁用接口、
 * 无外链字面量、CSS 卫生、顺序断言非紧邻）、词条对齐、unmount 全量释放。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual（跨 realm 经 H.plain()）、
 * 判空用 assert.ok(x === null)、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const ITEM_OPEN = { number: 1, title: 'feat: alpha', state: 'open', user: 'alice', labels: ['bug'], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', draft: false };
const ITEM_CLOSED = { number: 2, title: 'fix: beta', state: 'closed', user: 'bob', labels: [], comments: 3, kind: 'issue', status: 'closed', merged: null, pull_request: null, created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-03T00:00:00Z', draft: false };
const ITEM_MERGED = { number: 3, title: 'pr merged', state: 'closed', user: 'carol', labels: ['gui', 'a', 'b', 'c', 'd'], comments: 7, kind: 'pull', status: 'merged', merged: true, draft: false, pull_request: { merged_at: '2026-03-01T00:00:00Z' }, created_at: '2026-03-01T00:00:00Z', updated_at: '2026-03-05T00:00:00Z' };
const ITEM_DRAFT_GONE = { number: 4, title: 'pr draft', state: 'open', user: null, labels: [], comments: 0, kind: 'pull', status: 'open', merged: false, draft: true, pull_request: { merged_at: null }, created_at: '2026-04-01T00:00:00Z', updated_at: '2026-04-02T00:00:00Z' };
const ITEM_UNKNOWN = { number: 5, title: 'mystery', state: 'closed', user: 'eve', labels: [], comments: 1, kind: 'pull', status: 'unknown', merged: null, draft: false, pull_request: {}, created_at: '2026-05-01T00:00:00Z', updated_at: '2026-05-02T00:00:00Z' };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM_OPEN, ITEM_CLOSED, ITEM_MERGED, ITEM_DRAFT_GONE, ITEM_UNKNOWN] };
const TOOLS_OK = { community_list: LIST_OK, community_ready: { ok: true } };

const bigList = (n) => {
  const items = [];
  for (let i = 1; i <= n; i += 1) {
    items.push({ number: i, title: 'post ' + i, state: 'open', user: 'u' + (i % 9), labels: ['t' + (i % 7)], comments: i % 9, kind: 'issue', status: 'open', merged: null, pull_request: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', draft: false });
  }
  return { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: items };
};

const cardIds = (view) => view.plain(view.qa('.zc-card').map((c) => c.id));

/* ======================================================================
 * 卡片字段
 * ====================================================================== */
test('卡片字段：编号/类型状态标记/作者/标签 3+N/时间/评论数，全部 textContent 渲染', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.equal(view.phase(), 'ready');
  assert.equal(view.qa('.zc-card').length, 5, '5 条全部在窗口内');
  const open = view.el('zc-card-1');
  assert.ok(open.textContent.includes('#1'), '编号');
  assert.ok(open.textContent.includes('feat: alpha'), '标题');
  assert.ok(open.querySelector('.zc-badge.is-emerald') !== null, '开放＝emerald 徽标');
  assert.ok(open.querySelector('.zc-tone-emerald') !== null, '类型图标 tone 着色');
  assert.ok(open.textContent.includes('Open'), '状态徽标 zh 恒英文（参考同款 Open/Closed/Merged/Draft）');
  assert.ok(open.textContent.includes('alice'), '作者');
  assert.ok(open.textContent.includes('天前'), '超 30 天不再落绝对日期（相对天数无上限）');
  assert.ok(open.querySelector('.zc-comment-count') !== null && open.querySelector('.zc-comment-count').textContent.includes('0'), '评论数胶囊');
  assert.ok(open.textContent.includes('bug'), '标签');
  const merged = view.el('zc-card-3');
  assert.ok(merged.querySelector('.zc-badge.is-violet') !== null, 'PR 已合并＝violet 徽标（与已关闭分开）');
  assert.ok(merged.textContent.includes('Merged'), 'merged 字');
  assert.ok(merged.querySelectorAll('.zc-label-chip').length === 3, '标签最多直显 3 个（参考无 +N 芯片）');
  const draft = view.el('zc-card-4');
  assert.ok(draft.querySelector('.zc-badge.is-muted') !== null, '草稿 PR＝muted 徽标');
  assert.ok(draft.textContent.includes('Draft'), '草稿文案');
  assert.ok(draft.textContent.includes('已删除用户'), '已删除作者占位');
  assert.ok(view.el('zc-card-5').textContent.includes('未知'), 'unknown 状态如实');
  assert.ok(view.el('zc-card-2').textContent.includes('Closed'), 'issue 已关闭');
  view.qa('.zc-card').forEach((c) => {
    assert.ok(c.getAttribute('aria-current') === 'false', '未选中卡片不带 aria-current');
    assert.ok(c.getAttribute('aria-pressed') === 'false', '未选中卡片 aria-pressed=false');
  });
  assert.ok(view.text().includes('列表已就绪'), '骨架 ready 提示以 sr-only 形式在场（骨架测试契约保持）');
  /* 标题不可信内容不进标记：标题里夹带标签样文本仍是纯文本节点 */
  const xss = await H.boot({ community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [{ number: 9, title: '<b>bold</b> 标题', state: 'open', user: 'x', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }] }, community_ready: { ok: true } });
  const card9 = xss.el('zc-card-9');
  assert.ok(card9.textContent.includes('<b>bold</b> 标题'), '标题原样为文本');
  assert.ok(xss.qa('.zc-card b').length === 0, '不产生任何元素注入');
});

/* ======================================================================
 * 参考复刻卡片（SPEC2 §4.5）：头像直载、标签芯片内联变量、面板头、置顶
 * ====================================================================== */
const AVATAR_URL = 'https://avatars.githubusercontent.com/u/9919?v=4';
const ITEM_RICH = {
  number: 6, title: 'rich card', state: 'open', user: 'ByteRax', labels: ['bug', 'gui'],
  comments: 4, kind: 'issue', status: 'open', merged: null, draft: false, pull_request: null,
  userAvatar: AVATAR_URL, authorAssociation: 'OWNER', labelColors: { bug: 'd73a4a', gui: 'c5def5' },
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
};
const RICH_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM_RICH, ITEM_OPEN] };

test('参考复刻卡片：头像受信主机直载（lazy/no-referrer）、标签芯片内联 --zc-label-color 变量、字段缺失容错', async () => {
  const view = await H.boot({ community_list: RICH_OK, community_ready: { ok: true } });
  const card = view.el('zc-card-6');
  const avatar = card.querySelector('.zc-avatar');
  assert.ok(avatar !== null, '头像容器在场');
  const img = avatar.querySelector('img');
  assert.ok(img !== null, '受信头像主机直载 img（豁免显式加载）');
  assert.equal(img.getAttribute('src'), AVATAR_URL, 'src 恰为归一化 URL');
  assert.equal(img.getAttribute('loading'), 'lazy', '懒加载');
  assert.equal(img.getAttribute('referrerpolicy'), 'no-referrer', 'no-referrer');
  assert.ok(avatar.querySelector('.zc-avatar-fallback') !== null, '首字母色盘兜底在场（img 加载失败时露出）');
  const chips = card.querySelectorAll('.zc-label-chip');
  assert.equal(chips.length, 2, '两张标签芯片');
  assert.equal(chips[0].getAttribute('style'), '--zc-label-color:#d73a4a', '芯片色经内联 --zc-label-color 变量（6 位 hex 无 #）');
  /* 字段缺失容错：无头像字段／无 labelColors／无作者 → 无 img、无内联色、已删除占位 */
  const plain = await H.boot({ community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [{ number: 7, title: 'plain', state: 'open', user: null, labels: ['x'], comments: 0, kind: 'issue', status: 'open', merged: null, draft: false, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }] }, community_ready: { ok: true } });
  const plainCard = plain.el('zc-card-7');
  assert.ok(plainCard.querySelector('.zc-avatar img') === null, '无头像字段不建 img（只有色盘兜底）');
  assert.ok(plainCard.querySelector('.zc-avatar') !== null, '无头像字段仍有色盘占位');
  assert.equal(plainCard.querySelector('.zc-label-chip').getAttribute('style'), null, '无 labelColors 不写内联色');
  assert.ok(plainCard.textContent.includes('已删除用户'), '作者缺失占位');
  /* 非受信主机的头像 URL 不直载（豁免面只限两主机形态） */
  const evil = await H.boot({ community_list: { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, items: [Object.assign({}, ITEM_RICH, { number: 8, userAvatar: 'https://evil.example/a.png' })] }, community_ready: { ok: true } });
  assert.ok(evil.el('zc-card-8').querySelector('.zc-avatar img') === null, '白名单外头像主机零直载');
});

test('面板头：标题＋计数徽标（counts 来自索引回包、缺席退回已加载数）＋收起钮；折叠属性置／移除', async () => {
  const view = await H.boot(TOOLS_OK);
  const head = view.q('#zc-list .zc-pane-head');
  assert.ok(head !== null, '面板头是列表容器首段');
  assert.ok(head.textContent.includes('话题频道与 PR 广场'), '面板标题');
  assert.ok(head.querySelector('.zc-badge.is-blue').textContent.includes('5 条'), '无计数缓存时退回已加载数');
  assert.ok(view.el('zc-pane-collapse') !== null, '收起钮在场');
  /* B1 索引模型的分段计数（ZC.state.communityCounts 由索引回包 counts 写入）：按当前分类取值 */
  const counted = { ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200, total: 5,
    items: LIST_OK.items, counts: { all: 590, issues: 241, prs: 349, open: 4, closed: 586 },
    truncated: false, complete: true, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network' };
  view.tool('community_index', counted);
  view.zc.filters.reload();
  await flush();
  assert.ok(view.q('#zc-list .zc-pane-head .zc-badge.is-blue').textContent.includes('590 条'), '全部＝counts.all');
  view.zc.filters.setCategory('issues');   /* 分类键 all/issues/prs/open/closed（本地过滤） */
  await flush();
  assert.ok(view.q('#zc-list .zc-pane-head .zc-badge.is-blue').textContent.includes('241 条'), '话题＝counts.issues');
  view.zc.filters.setCategory('all');
  await flush();
  /* 折叠：置 #zc-app[data-zc-left=collapsed]（内存态）；再点移除 */
  view.click('#zc-pane-collapse');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '点击置折叠属性');
  /* 2026-12-28 真机：未选帖时收起左列不能是死路——右列「未选中话题」状态卡顶行要有「展开话题列表」钮
     （参考 buildRightOfflineGuideCard 同款；显隐由样式按 data-zc-left 管），点它把左列收回来 */
  const expand = view.q('#zc-detail .zc-state-card-unselected .zc-state-top > .zc-expand-left-btn');
  assert.ok(expand !== null, '未选中状态卡带展开钮');
  assert.ok(expand.textContent.includes('话题广场'), '钮上带列表名');
  view.click('#zc-pane-collapse');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '再点移除折叠属性');
  view.click('#zc-pane-collapse');
  expand.fire('click', {});
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '状态卡里的展开钮也能收回左列');
});

test('置顶：综合讨论厅（ZC_QK_HALL_ISSUE 常量，参考 isPinned 同款）排最前并带置顶徽标；渲染前稳定排序不改 filters 数据；搜索模式不置顶', async () => {
  /* 2026-12-28 参考对齐：置顶帖＝弹幕常量目标（参考项目把留言板帖 isPinned），不再是可绑定偏好 */
  const hallSrc = fs.readFileSync(path.join(SRC_DIR, '58-ticker-controls.js'), 'utf8');
  const hall = Number(hallSrc.match(/ZC_QK_HALL_ISSUE = (\d+)/)[1]);
  const item = (n, title) => ({ number: n, title, state: 'open', user: 'u' + n, labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' });
  const list = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
    items: [item(1, 't1'), item(2, 't2'), item(hall, '综合讨论厅'), item(4, 't4'), item(5, 't5')] };
  const view = await H.boot({ community_list: list, community_ready: { ok: true } });
  await flush();
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [1, 2, hall, 4, 5], 'filters 数据未被改写');
  assert.deepEqual(cardIds(view), ['zc-card-' + hall, 'zc-card-1', 'zc-card-2', 'zc-card-4', 'zc-card-5'], '综合讨论厅稳定排最前（其余保持原序）');
  const pin = view.el('zc-card-' + hall).querySelector('.zc-card-pin');
  assert.ok(pin !== null && pin.textContent.includes('置顶'), '置顶徽标仅综合讨论厅');
  assert.ok(view.el('zc-card-1').querySelector('.zc-card-pin') === null, '非目标帖无置顶徽标');
  /* 搜索模式不置顶（结果保持相关性顺序） */
  type(view, 't');
  view.advance(80);   /* W2：本地过滤 80ms 防抖 */
  await flush();
  assert.deepEqual(cardIds(view), ['zc-card-1', 'zc-card-2', 'zc-card-4', 'zc-card-5'], '搜索结果不强制置顶前置（标题不含搜索词的目标帖被过滤）');
  /* 综合讨论厅不在已加载列表（工具失败／未加载）＝无置顶，顺序不动 */
  const plainList = await H.boot({ community_list: LIST_OK, community_ready: { ok: true } });
  await flush();
  plainList.zc.filters.reload();
  await flush();
  assert.deepEqual(cardIds(plainList), ['zc-card-5', 'zc-card-4', 'zc-card-3', 'zc-card-2', 'zc-card-1'], '无目标帖无置顶（列表序＝本地 updated 降序）');
  assert.ok(plainList.qa('.zc-card-pin').length === 0, '无目标帖零置顶徽标');
});

/* ======================================================================
 * 窗口化（核心举证）：2000 条摘要不全量挂 DOM
 * ====================================================================== */
test('2000 条窗口化：首屏恰 80 卡、列表容器子节点有上限、滚动与 showMore／宽按钮按 80 增量补挂（距底 240 触发）、尾部计数', async () => {
  const view = await H.boot({ community_list: bigList(2000), community_ready: { ok: true } });
  assert.equal(view.phase(), 'ready');
  assert.equal(view.qa('.zc-card').length, 80, '首屏窗口 80 卡（2000 条不全量挂 DOM）');
  assert.ok(view.el('zc-list').children.length <= 84, '容器子节点数 = 面板头 + 提示 + 快捷槽位 + 卡片 + 尾部，有具体上限');
  assert.equal(view.zc.list.renderedCount(), 80);
  assert.equal(view.zc.list.windowSize, 80, '窗口参数对齐参考（80）');
  assert.equal(view.zc.list.batchSize, 80, '滚动增量对齐参考（80）');
  assert.ok(view.el('zc-list').textContent.includes('已显示 80 / 2000 条'), '尾部宽按钮计数如实');
  const moreBtn = view.el('zc-list-more');
  assert.ok(moreBtn !== null, '「加载更多」宽按钮在场');
  moreBtn.fire('click', {});
  assert.equal(view.qa('.zc-card').length, 160, '宽按钮按批 +80');
  view.zc.list.showMore();
  assert.equal(view.qa('.zc-card').length, 240);
  assert.ok(view.el('zc-list').textContent.includes('已显示 240 / 2000 条'));
  /* 滚动到距底 240px 内触发增量补挂（桩几何由用例设定） */
  const container = view.el('zc-list');
  container.setGeometry({ scrollHeight: 20000, clientHeight: 743 });
  container.scrollTop = 19100;   // 19100 + 743 = 19843 > 20000 - 240 → 触发
  container.fire('scroll', {});
  assert.equal(view.qa('.zc-card').length, 320, '滚动近底自动补挂一批');
  /* 连续滚动补挂到 2000 封顶，再滚不再增长；全量后计数按钮退场（无 more 可言） */
  for (let i = 0; i < 100; i += 1) {
    container.scrollTop = container.scrollHeight;
    container.fire('scroll', {});
  }
  assert.equal(view.qa('.zc-card').length, 2000, '滚动到底逐步补挂直至全量');
  assert.ok(view.el('zc-list-more') === null, '全量后加载更多按钮退场');
  view.zc.list.showMore();
  assert.equal(view.qa('.zc-card').length, 2000, '全量后 showMore 是 no-op');
});

/* ======================================================================
 * 选中与滚动保持（核心举证）
 * ====================================================================== */
test('深窗口选中：rendered≥480 时选中 #205，同页刷新后 aria-current 恰一张仍是 #205、焦点在卡、滚动不变、窗口不回缩', async () => {
  const view = await H.boot({ community_list: bigList(2000), community_ready: { ok: true } });
  const container = view.el('zc-list');
  for (let i = 0; i < 5; i += 1) view.zc.list.showMore();   // 80 + 400 = 480
  assert.equal(view.zc.list.renderedCount(), 480);
  assert.ok(view.el('zc-card-205') !== null, '深窗口目标卡在场');
  const card = view.el('zc-card-205');
  card.focus();
  card.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(view.state().currentIssue, 205);
  assert.equal(view.qa('.zc-card[aria-current="true"]').length, 1, '选中后恒恰一张 aria-current');
  assert.ok(view.el('zc-card-205').getAttribute('aria-current') === 'true');
  assert.ok(view.doc.activeElement === view.el('zc-card-205'), '焦点在目标卡');
  container.setGeometry({ scrollHeight: 30000, clientHeight: 743 });
  container.scrollTop = 5000;
  container.fire('scroll', {});
  const scrollBefore = container.scrollTop;
  view.zc.filters.reload();   // 同页刷新＝同键重渲染（复核反例路径）
  await flush();
  assert.equal(view.state().currentIssue, 205, '同键重渲染选中保持');
  assert.equal(view.qa('.zc-card[aria-current="true"]').length, 1, '重渲染后仍恒恰一张（不归零）');
  assert.ok(view.el('zc-card-205') !== null, '#205 未被窗口回缩卸载');
  assert.ok(view.el('zc-card-205').getAttribute('aria-current') === 'true');
  assert.ok(view.zc.list.renderedCount() >= 480, '已挂窗口不回缩到 80（继承深窗口）');
  assert.ok(view.zc.list.renderedCount() <= 480 + 80, '窗口也不会无界膨胀（≤继承值+一个首屏）');
  assert.ok(view.doc.activeElement === view.el('zc-card-205'), '重渲染后焦点仍在目标卡');
  assert.equal(container.scrollTop, scrollBefore, '滚动位置保持');
});

test('深窗口选中后进出搜索：选中与滚动按快照恢复、已挂窗口不回缩；筛选变化仍复位到 80', async () => {
  const view = await H.boot({ community_list: bigList(2000), community_ready: { ok: true } });
  const container = view.el('zc-list');
  for (let i = 0; i < 5; i += 1) view.zc.list.showMore();   // rendered = 480
  view.click('#zc-card-205');
  container.setGeometry({ scrollHeight: 30000, clientHeight: 743 });
  container.scrollTop = 4200;
  container.fire('scroll', {});
  type(view, 'post 205');   // 进入搜索（本地命中 #205）——原列表视图入快照
  view.advance(80);   // W2：本地过滤 80ms 防抖
  await flush();
  assert.equal(view.zc.filters.mode(), 'local');
  assert.equal(view.zc.list.scrollState().savedScroll, 4200, '原滚动入快照');
  assert.equal(view.zc.list.scrollState().savedSelected, 205, '原选中入快照');
  assert.equal(container.scrollTop, 0, '进入搜索回顶部');
  type(view, '');           // 退出搜索
  await flush();
  assert.equal(view.zc.filters.mode(), 'list');
  assert.equal(view.state().currentIssue, 205, '退出搜索恢复选中');
  assert.ok(view.el('zc-card-205') !== null, '恢复的窗口覆盖选中卡');
  assert.ok(view.el('zc-card-205').getAttribute('aria-current') === 'true');
  assert.equal(view.qa('.zc-card[aria-current="true"]').length, 1, '恢复后恒恰一张');
  assert.equal(container.scrollTop, 4200, '退出搜索恢复滚动');
  assert.ok(view.zc.list.renderedCount() >= 480, '已挂窗口按快照恢复不回缩');
  /* 复位分支维持回缩：排序变化后窗口回 80、选中清空（2000 条全 open，closed 类为空集不适合验证窗口） */
  view.zc.filters.setSort('created');
  await flush();
  assert.equal(view.zc.list.renderedCount(), 80, '复位分支窗口回缩 80');
  assert.equal(view.state().currentIssue, null, '复位分支清选中');
});

test('点击选中：aria-current 迁移、状态写入 currentIssue；再点已选卡取消选中回引导卡（C19，折叠态照旧翻窗格）', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-card-2');
  assert.equal(view.state().currentIssue, 2);
  assert.ok(view.el('zc-card-2').getAttribute('aria-current') === 'true');
  assert.ok(view.el('zc-card-1').getAttribute('aria-current') === 'false');
  view.click('#zc-card-3');
  assert.equal(view.state().currentIssue, 3);
  assert.ok(view.el('zc-card-3').getAttribute('aria-current') === 'true');
  assert.ok(view.el('zc-card-2').getAttribute('aria-current') === 'false');
  view.click('#zc-card-3');
  assert.equal(view.state().currentIssue, null, '再点已选卡＝取消选中（详情回未选中引导卡）');
  assert.equal(view.qa('.zc-card[aria-current="true"]').length, 0, '恒恰零张选中');
  assert.ok(view.el('zc-card-3') !== null, '列表卡片仍在');
  view.click('#zc-card-3');
  assert.equal(view.state().currentIssue, 3, '第三次点击重新选中');
});

test('键盘可达：Enter／Space 选中（再点同键取消），重渲染后焦点回到目标卡片；ZC.select 编程入口同效', async () => {
  const view = await H.boot(TOOLS_OK);
  const card = view.el('zc-card-4');
  card.focus();
  card.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(view.state().currentIssue, 4, 'Enter 选中');
  assert.ok(view.doc.activeElement === view.el('zc-card-4'), '重渲染后焦点回到目标卡片');
  card.fire('keydown', { key: ' ' });
  await flush();
  assert.equal(view.state().currentIssue, null, 'Space 再按同卡＝取消选中（与点击同语义）');
  view.zc.select(2);
  await flush();
  assert.equal(view.state().currentIssue, 2, 'ZC.select 编程入口');
  assert.ok(view.el('zc-card-2').getAttribute('aria-current') === 'true');
  view.zc.select(0);
  assert.equal(view.state().currentIssue, 2, '非法编号被拒');
});

test('同键保持：reload（含强制刷新）保持滚动与选中；筛选变化复位（回顶部清选中）', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-card-1');
  const container = view.el('zc-list');
  container.scrollTop = 300;
  container.fire('scroll', {});
  view.zc.filters.reload();   // 同键取数（无服务端分页，页概念已撤）
  await flush();
  assert.equal(view.state().currentIssue, 1, '同键 reload 保持选中');
  assert.equal(container.scrollTop, 300, '同键 reload 按快照恢复滚动（loading 骨架清槽后按 ZC_LIST.scroll 还原）');
  view.zc.filters.reload({ refresh: true });   // 强制刷新同键
  await flush();
  container.scrollTop = 0;
  assert.equal(view.state().currentIssue, 1, '强制刷新保持选中');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [5, 4, 3, 2, 1], '全量索引条目在场（updated 降序）');
  view.zc.filters.setPage(2);   // 兼容空操作：不影响视图键
  await flush();
  assert.equal(view.state().currentIssue, 1, 'setPage 空操作不清选中');
  view.zc.filters.setCategory('closed');
  await flush();
  assert.equal(view.state().currentIssue, null, '筛选变化清选中');
  assert.equal(container.scrollTop, 0, '筛选变化回顶部');
});

test('搜索模式：进入前快照原滚动与选中、进入即复位；退出按快照恢复（与 T041 items 快照配对）', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-card-2');
  const container = view.el('zc-list');
  container.scrollTop = 260;
  container.fire('scroll', {});
  type(view, 'beta');
  view.advance(80);   // W2：本地过滤 80ms 防抖
  await flush();
  assert.equal(view.zc.filters.mode(), 'local');
  assert.deepEqual(view.zc.list.scrollState().savedScroll, 260, '进入搜索快照原滚动');
  assert.equal(view.zc.list.scrollState().savedSelected, 2, '进入搜索快照原选中');
  assert.equal(view.state().currentIssue, null, '进入搜索清选中');
  assert.equal(container.scrollTop, 0, '进入搜索回顶部');
  /* 本地无匹配与列表空态区分：ready 态 + 空态卡（图标＋标题＋副文＋「查看全部」重置钮），
     不是骨架的「还没有话题」；搜索模式下徽标＝当前结果数（0 条） */
  type(view, 'zzz-nothing');
  view.advance(80);
  await flush();
  assert.equal(view.phase(), 'ready');
  const emptyCard = view.q('#zc-list .zc-list-empty');
  assert.ok(emptyCard !== null, '本地无匹配出空态卡（P2-8，不再是尾部灰字旗标）');
  assert.ok(emptyCard.textContent.includes('暂无匹配的话题或 PR'), '空态卡标题');
  assert.ok(emptyCard.textContent.includes('可清空搜索词或切回「全部」查看全仓库讨论。'), '空态卡副文');
  assert.ok(view.q('#zc-list .zc-list-empty-title .zc-list-empty-ico') !== null, '空态卡带图标');
  const showAll = view.el('zc-list-show-all');
  assert.ok(showAll !== null && showAll.textContent.includes('查看全部'), '「查看全部」重置钮在场');
  const badge = view.q('#zc-list .zc-pane-head .zc-badge.is-blue');
  assert.ok(badge.textContent.includes('0 条'), '搜索模式下徽标＝当前结果数');
  /* 退出搜索：恢复原列表条目＋滚动＋选中 */
  type(view, '');
  await flush();
  assert.equal(view.zc.filters.mode(), 'list');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [5, 4, 3, 2, 1], 'T041 快照恢复条目（列表序＝updated 降序）');
  assert.equal(container.scrollTop, 260, '退出搜索恢复原滚动');
  assert.equal(view.state().currentIssue, 2, '退出搜索恢复原选中');
  assert.ok(view.el('zc-card-2').getAttribute('aria-current') === 'true');
  assert.ok(view.q('#zc-list .zc-list-empty') === null, '空态卡退场');
});

test('P2-8 空态卡重置链：「查看全部」＝退出搜索→回全部分类→清标签→清本地过滤，恢复全列表', async () => {
  const view = await H.boot(TOOLS_OK);
  type(view, 'zzz-nothing');
  view.advance(80);
  await flush();
  assert.equal(view.zc.filters.mode(), 'local');
  assert.ok(view.el('zc-list-show-all') !== null, '空态卡重置钮在场');
  view.click('#zc-list-show-all');
  await flush();
  assert.equal(view.zc.filters.mode(), 'list', '重置链退出搜索模式');
  assert.equal(view.zc.filters.state().category, 'all', '分类回「全部」');
  assert.equal(view.zc.filters.state().label, '', '标签清空');
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [5, 4, 3, 2, 1], '全列表条目恢复（updated 降序）');
  assert.ok(view.q('#zc-list .zc-list-empty') === null, '空态卡退场');
});

test('搜索全仓结果落位回顶部；repo 内翻页保持滚动', async () => {
  const pages = {};
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_search: (input) => {
      const page = input && input.page ? input.page : 1;
      return { ok: true, q: input.q, page: page, perPage: 50, hasNext: page < 2, totalPages: 2, totalCount: 60, incompleteResults: false, items: [Object.assign({}, ITEM_OPEN, { number: 100 + page, title: 'repo p' + page })] };
    },
  });
  type(view, 'repo');
  view.advance(80);
  await flush();
  view.click('#zc-search-repo');   // W2：全仓搜索只走回车/按钮
  await flush();
  assert.equal(view.zc.filters.mode(), 'repo');
  const container = view.el('zc-list');
  container.scrollTop = 140;
  container.fire('scroll', {});
  view.zc.search.setPage(2);
  await flush();
  assert.equal(container.scrollTop, 140, 'repo 内翻页保持滚动（同键）');
  /* 新词：local→repo 边界回顶部（W2：全仓在新词的回车/按钮触发，本地命中先行） */
  type(view, 'newer');
  view.advance(80);
  await flush();
  assert.equal(view.zc.filters.mode(), 'local');
  view.click('#zc-search-repo');
  await flush();
  assert.equal(container.scrollTop, 0, '新全仓结果落位回顶部');
});

/* ======================================================================
 * 四态与尾部提示
 * ====================================================================== */
test('四态由骨架画：loading 骨架、empty 文案、error 重试；卡片只在 ready 出场', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(view.phase(), 'loading');
  assert.ok(view.qa('.zc-skeleton-row').length >= 1, 'loading 骨架由骨架画');
  assert.equal(view.qa('.zc-card').length, 0, 'loading 不出卡片');
  hang.resolve(LIST_OK);
  await flush();
  assert.equal(view.qa('.zc-card').length, 5);
  const failing = await H.boot({ community_list: { ok: false, error: 'network' }, community_ready: { ok: true } });
  assert.equal(failing.phase(), 'error');
  assert.ok(failing.text().includes('网络异常'));
  assert.equal(failing.qa('.zc-card').length, 0);
});

test('尾部如实：索引截断（truncated）旗标在场；未截断零旗标', async () => {
  const truncatedIndex = { ok: true, action: 'load', page: 1, pageCount: 1, pageSize: 200, total: 99,
    items: [ITEM_OPEN], counts: { all: 1, issues: 1, prs: 0, open: 1, closed: 0 },
    truncated: true, complete: false, fetchedAt: '2026-12-29T00:00:00Z', cursor: null, source: 'network' };
  const view = await H.boot({ community_index: truncatedIndex, community_ready: { ok: true } });
  const tail = view.el('zc-list-tail');
  assert.ok(tail !== null, '尾部提示行在场');
  assert.ok(tail.textContent.includes('索引不完整（仅收录前 1 条）'), 'truncated 如实（带收录数）');
  const full = await H.boot(TOOLS_OK);
  await flush();
  assert.ok(full.el('zc-list-tail') === null, '未截断且全量挂载时零尾部旗标');
});

/* ======================================================================
 * C18 fresh 集合：markFresh 登记本会话新发／新回帖，卡片翡翠描边，unmount 清空
 * ====================================================================== */
test('C18：markFresh(number) 后卡片加 is-fresh（翡翠描边规则已钉）；非法编号与重复登记零副作用；unmount 清集合', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.ok(view.el('zc-card-2').classList.contains('is-fresh') === false, '缺省无 is-fresh');
  view.zc.list.markFresh(2);
  await flush();
  assert.ok(view.el('zc-card-2').classList.contains('is-fresh'), '登记后卡片带 is-fresh');
  assert.ok(view.el('zc-card-1').classList.contains('is-fresh') === false, '未登记卡片不受影响');
  view.zc.list.markFresh(2);   // 重复登记幂等
  view.zc.list.markFresh(0);   // 非法编号拒绝
  view.zc.list.markFresh(1.5);
  await flush();
  assert.deepEqual(view.plain(view.qa('.zc-thread-card.is-fresh').map((c) => c.id)), ['zc-card-2'], '幂等且非法编号零副作用');
  const entry = view.zc.modules.find((m) => m.name === 'list');
  entry.module.unmount();
  entry.module.mount();
  await flush();
  assert.ok(view.el('zc-card-2') !== null && view.el('zc-card-2').classList.contains('is-fresh') === false, 'unmount 清空 fresh 集合（重挂不残留）');
});

/* ======================================================================
 * P2-1 相对时间档位：刚刚（<50s）／m／h／d，天数无上限
 * ====================================================================== */
test('P2-1 相对时间：<50 秒「刚刚」、分钟／小时／天档与参考同款缩写，en 生效', async () => {
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
  const offsets = [30000, 30 * 60000, 5 * 3600000, 40 * 86400000];
  const list = () => ({ ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [1, 2, 3, 4].map((k) => Object.assign({}, ITEM_OPEN, { number: k, updated_at: iso(offsets[k - 1]) })) });
  const view = await H.boot({ community_list: list(), community_ready: { ok: true } });
  assert.ok(view.el('zc-card-1').textContent.includes('刚刚'), '<50 秒＝刚刚');
  assert.ok(view.el('zc-card-2').textContent.includes('30 分钟前'), '1 小时内按分钟');
  assert.ok(view.el('zc-card-3').textContent.includes('5 小时前'), '1 天内按小时');
  assert.ok(view.el('zc-card-4').textContent.includes('40 天前'), '超 30 天仍按天数（无上限、不落绝对日期）');
  const en = await H.boot({ community_list: list(), community_ready: { ok: true } }, { locale: 'en-US' });
  assert.ok(en.el('zc-card-1').textContent.includes('Just now'), 'en Just now');
  assert.ok(en.el('zc-card-2').textContent.includes('30m ago'), 'en {n}m ago');
  assert.ok(en.el('zc-card-3').textContent.includes('5h ago'), 'en {n}h ago');
  assert.ok(en.el('zc-card-4').textContent.includes('40d ago'), 'en {n}d ago');
});

/* ======================================================================
 * C21 折叠持久化：preferences 读一次初始化；切换去抖 300ms 经 community_settings CAS 写回；
 * 冲突／失败静默；unmount 清定时器并把迟到回包作废
 * ====================================================================== */
test('C21 读：community_preferences 的 leftCollapsed 初始化 data-zc-left；形状不符／读失败保持展开', async () => {
  const prefs = (left) => ({ ok: true, preferences: { sidebarVisible: true, revision: 7, leftCollapsed: left } });
  const collapsed = await H.boot({ community_list: LIST_OK, community_ready: { ok: true }, community_preferences: prefs(true) });
  await flush();
  assert.ok(callsOf(collapsed, 'community_preferences').length >= 1, '挂载读一次偏好');
  assert.equal(collapsed.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', 'leftCollapsed=true 初始化折叠');
  const expanded = await H.boot({ community_list: LIST_OK, community_ready: { ok: true }, community_preferences: prefs(false) });
  await flush();
  assert.equal(expanded.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, 'leftCollapsed=false 保持展开');
  const broken = await H.boot({ community_list: LIST_OK, community_ready: { ok: true }, community_preferences: { ok: true, preferences: { revision: 'x' } } });
  await flush();
  assert.equal(broken.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '形状不符保持展开（缺省）');
  const failed = await H.boot({ community_list: LIST_OK, community_ready: { ok: true }, community_preferences: { ok: false, error: 'network' } });
  await flush();
  assert.equal(failed.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '读失败保持展开，页面照常');
});

test('C21 写：收起／展开去抖 300ms 后 CAS 写回（FIX-004：patch 形态只发 leftCollapsed，不再搭 sidebarVisible）；成功校准 revision', async () => {
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: false, revision: 11, leftCollapsed: false } },
    community_settings: (input) => ({ ok: true, revision: input.expectedRevision + 1, sidebarVisible: false, leftCollapsed: input.patch.leftCollapsed }),
  });
  await flush();
  const before = callsOf(view, 'community_settings').length;
  view.click('#zc-pane-collapse');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '点击立即翻内存态');
  assert.equal(callsOf(view, 'community_settings').length, before, '去抖窗内不发写');
  view.advance(299);
  assert.equal(callsOf(view, 'community_settings').length, before, '299ms 不触发');
  view.advance(1);
  await flush();
  const writes = callsOf(view, 'community_settings').slice(before);
  assert.equal(writes.length, 1, '300ms 去抖后恰一笔 CAS 写');
  assert.deepEqual(writes[0].input, { expectedRevision: 11, confirmed: true, patch: { leftCollapsed: true } }, '载荷逐字段（收起独立持久化：不带 sidebarVisible）');
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();
  const writes2 = callsOf(view, 'community_settings').slice(before + 1);
  assert.deepEqual(writes2[0].input, { expectedRevision: 12, confirmed: true, patch: { leftCollapsed: false } }, '成功回包校准 revision（下一笔写用新基准）');
});

test('C21 静默：失败不回写内存折叠态、不 toast；冲突以服务端 current 全字段校准后按最新快照重放一次（FIX-004）；去抖窗内连点只发末值一笔', async () => {
  const view = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: true, revision: 3, leftCollapsed: false } },
    community_settings: { ok: false, error: 'conflict', current: { preferences: { sidebarVisible: true, revision: 9, leftCollapsed: false } } },
  });
  await flush();
  view.click('#zc-pane-collapse');
  view.click('#zc-pane-collapse');   // 去抖窗内翻回展开
  view.click('#zc-pane-collapse');   // 最终值＝collapsed
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed');
  view.advance(300);
  await flush();
  const writes = callsOf(view, 'community_settings');
  assert.equal(writes.length, 2, '去抖窗内连点合并为一笔（末值）＋冲突重放一笔（FIX-004：重放仍有效的意图至多一次）');
  assert.equal(writes[0].input.patch.leftCollapsed, true, '写出去的是末值（patch 形态）');
  assert.deepEqual(writes[1].input, { expectedRevision: 9, confirmed: true, patch: { leftCollapsed: true } }, '重放以 current 校准后的最新 revision 9 为基准');
  /* FIX-002 行为变更：冲突 current 携带服务端 leftCollapsed:false 时全字段校准（旧口径只校准
   * revision、本地折叠态原地保留），本地乐观折叠随服务端事实回正——与导航冲突的 reconcile 同一口径。
   * FIX-004：校准后重放仍以服务端事实为准（桩恒冲突），终态不写回旧乐观值。 */
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-left'), null, '冲突 current 全字段校准：折叠随服务端事实回正');
  assert.equal(view.el('zc-toast').hidden, true, '静默零 toast');
  view.click('#zc-pane-collapse');
  view.advance(300);
  await flush();
  assert.equal(callsOf(view, 'community_settings').slice(-1)[0].input.expectedRevision, 9, '冲突回包 current 校准 revision（下一笔写不再冲突基准）');
  const failing = await H.boot({
    community_list: LIST_OK,
    community_ready: { ok: true },
    community_preferences: { ok: true, preferences: { sidebarVisible: true, revision: 3, leftCollapsed: false } },
    community_settings: { ok: false, error: 'network' },
  });
  await flush();
  failing.click('#zc-pane-collapse');
  failing.advance(300);
  assert.equal(failing.doc.getElementById('zc-app').getAttribute('data-zc-left'), 'collapsed', '失败后内存态照常');
  assert.equal(callsOf(failing, 'community_settings').length, 1, '失败不重试（静默）');
});

/* ======================================================================
 * C22 快捷建话题行进左列：本模块只建宿主 #zc-quick-topic（面板头之后、卡片之前），
 * 弹幕输入行所在的通栏槽 #zc-quick 不动；unmount 摘宿主
 * ====================================================================== */
test('C22：宿主 #zc-quick-topic 进 #zc-list（面板头之后、卡片之前），重渲染与加载更多后仍是同一元素在头卡之间；#zc-quick 槽不动；unmount 摘掉宿主', async () => {
  const view = await H.boot({ community_list: bigList(200), community_ready: { ok: true } });
  const app = view.doc.getElementById('zc-app');
  const list = view.el('zc-list');
  const quickSlot = view.el('zc-quick');
  assert.ok(quickSlot.parentNode === app, '弹幕输入行所在的通栏槽 #zc-quick 仍是 #zc-app 直接子节点（不进左列）');
  const host = view.el('zc-quick-topic');
  assert.ok(host !== null && host.parentNode.classList.contains('zc-list-sticky') && host.parentNode.parentNode === list, '宿主建在列表容器的吸顶组里');
  const group = list.children[1];
  assert.ok(group.classList.contains('zc-list-sticky'), '面板头与宿主同在吸顶组里（提示(0)＋吸顶组(1)，卡片随后）');
  assert.ok(group.children[0].classList.contains('zc-pane-head') && group.children[1] === host, '吸顶组内顺序＝面板头、宿主');
  assert.ok(list.children[2] && list.children[2].classList.contains('zc-card'), '吸顶组之后就是卡片');
  /* 宿主落位后编辑器把建话题行迁进宿主（回退槽 #zc-quick 里不留第二份） */
  const title = view.el('zc-quick-title');
  assert.ok(title !== null && title.parentNode !== null && title.parentNode.parentNode === host, '建话题行随宿主进左列（面板头之下）');
  assert.ok(quickSlot.children.filter((n) => n.classList.contains('zc-quick')).length === 0, '回退槽 #zc-quick 里不再有建话题行（只剩弹幕输入行）');
  view.zc.list.showMore();
  await flush();
  assert.ok(view.el('zc-quick-topic') === host && host.parentNode.classList.contains('zc-list-sticky') && host.parentNode.parentNode === view.el('zc-list'), '加载更多后仍是同一个宿主元素在列容器的吸顶组里（60 渲染的行与监听得以保留）');
  view.zc.filters.reload();
  await flush();
  const group2 = view.el('zc-list').children[1];
  assert.ok(group2.classList.contains('zc-list-sticky') && group2.children[1] === host, '重渲染后宿主仍在吸顶组内、紧跟面板头');
  assert.ok(view.el('zc-quick-topic') === host, '重渲染沿用同一元素、不新建第二个宿主');
  assert.ok(app.children.filter((n) => n.id === 'zc-quick-topic').length === 0, '宿主不是顶层槽位（不进挂载序）');
  const entry = view.zc.modules.find((m) => m.name === 'list');
  entry.module.unmount();
  assert.ok(view.el('zc-quick-topic') === null, 'unmount 摘掉宿主');
  assert.ok(view.el('zc-quick').parentNode === app, '通栏槽 #zc-quick 位置不受影响');
  entry.module.mount();
  await flush();
  assert.ok(view.el('zc-quick-topic') !== null && view.el('zc-quick-topic').parentNode.classList.contains('zc-list-sticky'), '重挂再次进列（吸顶组内）');
});

/* ======================================================================
 * P2-9 深链滚入视口经 revealTo 通道（deep-link 侧接线在 community-deep-link.test.cjs 钉）
 * ====================================================================== */
test('P2-9：revealTo 登记后下一次渲染把目标卡滚入视口（回顶＋scrollIntoView 守卫）', async () => {
  const view = await H.boot(TOOLS_OK);
  const container = view.el('zc-list');
  container.scrollTop = 500;
  container.fire('scroll', {});
  view.zc.list.revealTo(3);
  view.zc.filters.reload();   // 触发一次 ready 重渲染（同键保持分支）
  await flush();
  const card3 = view.el('zc-card-3');
  assert.equal(container.scrollTop, 0, '定位前回顶');
  assert.ok(card3.scrolledIntoView >= 1, '目标卡 scrollIntoView 恰被调过');
  view.zc.list.revealTo(0);
  view.zc.list.revealTo(1.5);
  view.zc.filters.reload();
  await flush();
  assert.equal(card3.scrolledIntoView, 1, '非法编号不登记，旧卡不再被重复消费');
});

/* ======================================================================
 * 静态守卫、词条与 unmount
 * ====================================================================== */
test('静态守卫：16/54 分片顶层只声明＋ZC.register，禁用接口与参考仓库痕迹零出现（顺序断言非紧邻）', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('16-css-list.js') > parts.indexOf('15-css-search.js'), '列表样式在搜索样式之后');
  assert.ok(parts.indexOf('16-css-list.js') < parts.indexOf('20-i18n.js'), '列表样式在 i18n 之前');
  assert.ok(parts.indexOf('54-list.js') > parts.indexOf('53-nav-toggle.js'), 'list 分片在 nav-toggle 之后');
  assert.ok(parts.indexOf('54-list.js') < parts.indexOf('56-activity.js'), 'list 分片在 activity 之前');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '16-css-list.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '54-list.js'), 'utf8');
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

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、font-family 只经 var(--font-mono、无 svg、z-index 只在吸顶面板头，注入路径唯一', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '16-css-list.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  const ff = cssSrc.match(/font-family\s*:[^;}]*/g) || [];
  assert.deepEqual(ff.filter((v) => v.indexOf('font-family: var(--font-mono') !== 0), [], '字族只经 var(--font-mono（等宽），不硬编码其它字族');
  assert.ok(!/<svg\b/i.test(cssSrc), '无 svg 字面量');
  /* 2026-12-28：吸顶面板头是允许 z-index 的唯一例外——卡片与面板头都是定位元素，同层级按 DOM 序
     后画的卡片会盖住它（真机：列表滚动后面板头不见）；去掉卡片的 position 不行（头像等定位
     子元素会逃到上一层）。2026-12-29 C22 定案：面板头与快捷建话题行同在吸顶组 .zc-list-sticky 里，
     z-index 只许这一处、值为 1，其余零 z-index。 */
  const zIndexDecls = cssSrc.match(/z-index\s*:[^;}]*/g) || [];
  assert.deepEqual(zIndexDecls, ['z-index: 1'], 'z-index 只许一处且值为 1（吸顶组）');
  assert.ok(/\.zc-list-sticky \{[^}]*z-index: 1;/.test(cssSrc), 'z-index: 1 在吸顶组规则里');
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0 && v.indexOf('var(--font-mono') !== 0), [], 'CSS 令牌只用 --zc-* 族（等宽字族经 var(--font-mono）');
  assert.equal(raw.split('ZC_LIST_CSS').length - 1, 1, '16 分片只携带常量');
  const modRaw = fs.readFileSync(path.join(SRC_DIR, '54-list.js'), 'utf8');
  assert.equal(modRaw.split('ZC_LIST_CSS').length - 1, 2, 'CSS 经 style 元素 textContent 注入，消费恰两处');
});

test('CSS 布局钉：#zc-list 是纵向 flex 容器（卡片是 button，块容器里会按内容收缩成参差宽度），卡片间距照参考容器，面板头吸顶在上', () => {
  /* 2026-12-28 真机：短标题卡只占半列、卡片彼此贴着、滚动后面板头被卡片盖住。三条同源于列表容器
     没照参考 .ag-cl-thread-list（纵向 flex＋gap 6px＋padding 8px 9px 14px）做。这里钉的是规则文本；
     真实几何由实验室 /tmp/zc-ui-lab/listwidth.cjs 在 headless Chrome 里量（15 卡全满宽、间距 6px）。 */
  const raw = fs.readFileSync(path.join(SRC_DIR, '16-css-list.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const body = (selector) => {
    const at = cssSrc.indexOf("'" + selector + " {");
    assert.ok(at >= 0, '规则在场：' + selector);
    return cssSrc.slice(cssSrc.indexOf('{', at) + 1, cssSrc.indexOf('}', at));
  };
  const list = body('#zc-list');
  assert.ok(/(?:^|;)\s*display: flex;/.test(list), '#zc-list 是 flex 容器');
  assert.ok(/flex-direction: column;/.test(list), '#zc-list 纵向排列（卡片成为 flex 项目才会撑满列宽）');
  const card = body('.zc-thread-card');
  assert.ok(!/(?:^|;)\s*width\s*:/.test(card), '卡片不写 width：满宽来自 flex 拉伸，不是写死的宽度');
  assert.ok(/margin: 0 9px;/.test(card), '卡片左右 9px（参考容器左右内边距）');
  assert.ok(/margin-top: 8px;/.test(body('.zc-thread-card:first-of-type')), '首卡上 8px（参考容器顶部内边距）');
  assert.ok(/margin-top: 6px;/.test(body('.zc-thread-card + .zc-thread-card')), '相邻卡片间距 6px（参考容器 gap）');
  assert.ok(/margin-bottom: 14px;/.test(body('.zc-thread-card:last-child')), '末卡下 14px（参考容器底部内边距；有尾部节点时由尾部自带）');
  /* 吸顶组：面板头＋快捷建话题行同组 sticky（单独给行加 sticky 会随宿主滚走——2026-12-29 真机量测） */
  const group = body('.zc-list-sticky');
  assert.ok(/position: sticky;/.test(group) && /top: 0;/.test(group), '吸顶组顶在列表滚动区上');
  assert.ok(/z-index: 1;/.test(group), '吸顶组画在定位卡片之上');
  assert.ok(!/position: sticky;/.test(body('.zc-pane-head')), '面板头自身不再单独吸顶（随组）');
  const quick = body('#zc-list #zc-quick-topic .zc-quick');
  assert.ok(!/position: sticky;/.test(quick), '快捷建话题行自身不吸顶（随组）');
  assert.ok(/background: var\(--zc-cl-surface\);/.test(quick), '快捷行垫 surface 底（卡片从其下滚过不透底）');
  /* C18：本会话 fresh 卡片翡翠描边 */
  assert.ok(/\.zc-thread-card\.is-fresh \{ border-color: var\(--zc-cl-emerald-border\); \}/.test(cssSrc), 'is-fresh 描边规则在场');
});

test('词条：list.* 中英键集与占位符一致，源码引用键全部存在，en 界面生效', async () => {
  const view = await H.boot(TOOLS_OK, { locale: 'en-US' });
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('list.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 18, 'list 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '54-list.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcListT\("([a-z0-9]+(?:\.[a-z0-9]+)*)"/g)].map((m) => 'list.' + m[1]))];
  assert.ok(used.length >= 12, '源码字面量引用的 list 键数量合理（state. 族走动态拼键）');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  ['open', 'closed', 'merged', 'unknown', 'draft'].forEach((n) => {
    assert.ok(table.zh['list.state.' + n] !== undefined, 'zh 缺 list.state.' + n);
  });
  assert.equal(view.el('zc-card-1').textContent.includes('Open'), true, 'en 徽标生效');
  assert.ok(view.q('#zc-list .zc-pane-head').textContent.includes('Repo Channels (Issues & PRs)'), 'en 面板标题生效');
});

test('unmount：摘卡片与提示、退订、移除样式与容器监听，可干净重挂；重复卸载不抛', async () => {
  const view = await H.boot(TOOLS_OK);
  const entry = view.zc.modules.find((m) => m.name === 'list');
  const container = view.el('zc-list');
  assert.equal(view.qa('.zc-card').length, 5);
  assert.ok(view.doc.getElementById('zc-list-style') !== null, '样式在场');
  entry.module.unmount();
  assert.equal(view.qa('.zc-card').length, 0, '卡片已摘除');
  assert.ok(view.doc.getElementById('zc-list-style') === null, '样式已摘除');
  assert.equal((container.listeners.scroll || []).length, 0, '容器滚动监听已移除');
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
  entry.module.mount();
  assert.ok(view.doc.getElementById('zc-list-style') !== null, '重挂样式在场');
  view.zc.filters.reload();
  await flush();
  assert.equal(view.qa('.zc-card').length, 5, '重挂后随取数恢复卡片');
});

test('防御扩窗（A02 建议）：ZC.select 未挂载的深条目时窗口扩到覆盖选中且 aria-current 恰一张', async () => {
  const view = await H.boot({
    community_list: bigList(2000),
    community_ready: { ok: true },
    community_detail: { ok: true, topic: { number: 300, title: 'd300', state: 'open', kind: 'issue', status: 'open', draft: false, author: 'a', authorAvatar: null, labels: [], body: 'b', bodyTruncated: false, bodyLength: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: 0, locked: false, pull: null }, links: { original: null, commentsAnchor: null } },
    community_reaction_list: { ok: true, items: [] },
  });
  assert.equal(view.zc.list.renderedCount(), 80, '初始窗口 80');
  view.zc.select(300);   // #300 在窗口外（下标 299）
  await flush();
  assert.ok(view.zc.list.renderedCount() >= 300, '窗口防御性扩到覆盖选中项');
  assert.ok(view.el('zc-card-300') !== null, '选中卡已挂载');
  assert.equal(view.qa('.zc-card[aria-current="true"]').length, 1, 'aria-current 恰一张');
  assert.ok(view.el('zc-card-300').getAttribute('aria-current') === 'true');
});

/* ---------- 夹具助手 ---------- */
function type(view, text) {
  const input = view.el('zc-search-input');
  input.value = text;
  input.fire('input', {});
  return input;
}
