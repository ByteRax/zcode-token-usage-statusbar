'use strict';
/* tests/community-view-detail.test.cjs —— T043 详情视图（src/community-view/59-detail.js +
 * 19-css-detail.js + 40-api.js comments opts）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），零真实网络。
 * 覆盖：头部字段（类型/状态/草稿/锁帖/已删除作者/标签/时间/评论数/PR merged-base-head）、
 * 正文两步（extractText 纯文本回退 → markdown.render 白名单片段；渲染器缺席不抛零元素注入；
 * XSS 样本零可执行节点；bodyTruncated 提示；OP 空正文 noOpBody 占位）、评论加载（每页 100、
 * 回包无 totalPages 时按 hasNext 逐页续取、失败即停重试接续、绝对楼层、无「加载更多」控件；
 * 并发取全见 community-view-detail-comments.test.cjs）、
 * review 行区分、Reaction 条（渲染/点击走 community_reaction_add；选项仅图标；点外/Esc 关闭）、
 * 回到底部（浮胶囊 aria/en；头部常显钮已撤）、原帖（前缀校验双重：符→openExternal 恰一次；不符/null→禁用
 * 零调用；评论 htmlUrl 同口径）、切帖不遗留（慢 A 快 B 迟到丢弃；cancelled 静默）、
 * 加载态（C25 带帖号 OP 骨架＋评论区加载卡）、错误卡（C27 标题三分＋连接钮＋前往仓库）、
 * 刷新本帖（A1 两车道 refresh:true）、排序跨帖保留（C23）、楼层时间 createdAt（C26）、
 * ticker 定位（命中滚动高亮/翻尽提示/topic 定位/T045 顺手项：车道出错与在途不误报
 * 「已删除」、卸载零残留定时器）、错误可重试（两路独立：详情重试不牵连评论；degraded
 * 缓存提示）、关闭清理、unmount 释放、静态守卫、词条对齐。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual（跨 realm 经 H.plain()）、
 * 判空用 assert.ok(x === null)、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const WEB = 'https://github.com/ByteRax/zcode-token-usage-statusbar/';
const topic = (over) => Object.assign({
  number: 7, title: '详情话题七', state: 'open', kind: 'issue', status: 'open', draft: false,
  author: 'alice', authorAvatar: null, authorAssociation: 'OWNER', labelColors: { bug: 'd73a4a' }, labels: ['bug', 'gui'],
  body: '正文第一行\n\n- 列表甲\n- 列表乙',
  bodyTruncated: false, bodyLength: 30,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  closedAt: null, commentsCount: 2, locked: false, pull: null,
}, over || {});
const links = (over) => Object.assign({ original: WEB + 'issues/7', commentsAnchor: WEB + 'issues/7#comments' }, over || {});
const DETAIL_OK = (n) => ({ ok: true, status: 200, topic: topic({ number: n, title: '详情话题' + n }), links: links() });
const comment = (id, over) => Object.assign({
  id, type: 'issue', author: 'bob', authorAvatar: null, body: '评论正文 ' + id, bodyTruncated: false,
  createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z',
  htmlUrl: WEB + 'issues/7#issuecomment-' + id, review: null,
}, over || {});
const commentsPage = (items, hasNext) => ({
  ok: true, issue: 7, items: items, page: 1, perPage: 100,
  hasNext: hasNext === true, totalPages: null, review: null, deduped: 0, truncated: false,
});
const REACTIONS_EMPTY = { ok: true, items: [] };

const LIST_OK = {
  ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
  items: [{ number: 1, title: 't1', state: 'open', user: 'a', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }],
};
const TOOLS_OK = {
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_detail: (input) => DETAIL_OK(input && input.issue ? input.issue : 7),
  community_comments: () => commentsPage([comment(777, { body: '首页评论 777' }), comment(778)], false),
  community_reaction_list: REACTIONS_EMPTY,
};
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);
const openDetail = async (view, n) => { view.zc.select(n); await flush(); };
const externalSpy = (view) => {
  const calls = [];
  view.window.zcode.openExternal = H.hostOpenExternal(calls);
  return calls;
};

/* ======================================================================
 * 头部字段
 * ====================================================================== */
test('头部字段：标题/状态徽标/作者/标签/评论区头；OWNER 作者徽标；已删除作者与锁帖占位', async () => {
  const view = await boot();
  await openDetail(view, 7);
  const detail = view.el('zc-detail');
  assert.ok(detail.textContent.includes('详情话题7'), '标题');
  const badge = detail.querySelector('.zc-op-status-left .zc-badge.is-mono');
  assert.ok(badge !== null, '等宽状态徽标在场');
  assert.ok(badge.textContent.includes('Issue #7 · 开放'), '徽标文本＝Issue #n · 状态');
  assert.ok(detail.querySelector('.zc-op-card') !== null, 'OP 卡结构在场');
  assert.ok(detail.querySelector('.zc-msg-author') !== null && detail.textContent.includes('alice'), '作者');
  assert.ok(detail.querySelector('.zc-badge.is-owner') !== null, 'OWNER＝「作者」黄徽标');
  assert.ok(detail.querySelector('.zc-stream-title').textContent.includes('实时跟帖楼层 (2)'), '评论区头计数');
  assert.ok(detail.textContent.includes('bug') && detail.textContent.includes('gui'), '标签');
  const noOwner = await boot({ community_detail: { ok: true, topic: topic({ authorAssociation: 'MEMBER' }), links: links() } });
  await openDetail(noOwner, 7);
  assert.ok(noOwner.el('zc-detail').querySelector('.zc-badge.is-owner') === null, '非 OWNER 无作者徽标');
  const locked = await boot({ community_detail: { ok: true, topic: topic({ locked: true, author: null, authorAssociation: 'NONE' }), links: links() } });
  await openDetail(locked, 7);
  assert.ok(locked.el('zc-detail').textContent.includes('已锁帖'), '锁帖标记');
  assert.ok(locked.el('zc-detail').textContent.includes('已删除用户'), '已删除作者占位');
});

test('PR 元数据：等宽徽标 Issue/PR 分开（merged/draft）；分支芯片 head -> base', async () => {
  const view = await boot({
    community_detail: {
      ok: true,
      topic: topic({
        number: 8, state: 'closed', kind: 'pull', status: 'merged',
        pull: { merged: true, mergedAt: '2026-03-01T00:00:00Z', baseRef: 'main', headRef: 'feature/x' },
      }),
      links: links(),
    },
  });
  await openDetail(view, 8);
  const text = view.el('zc-detail').textContent;
  assert.ok(text.includes('PR #8 · 已合并'), 'PR 合并徽标（与已关闭分开）');
  assert.ok(text.includes('feature/x -> main'), '分支芯片 head -> base');
  const draftPr = await boot({
    community_detail: {
      ok: true,
      topic: topic({ number: 9, kind: 'pull', status: 'open', draft: true, authorAssociation: 'NONE', pull: { merged: false, mergedAt: null, baseRef: 'main', headRef: 'wip' } }),
      links: links(),
    },
  });
  await openDetail(draftPr, 9);
  assert.ok(draftPr.el('zc-detail').textContent.includes('PR #9 · 草稿'), '草稿 PR 徽标');
  const closedPr = await boot({
    community_detail: {
      ok: true,
      topic: topic({ number: 10, state: 'closed', kind: 'pull', status: 'closed', authorAssociation: 'NONE', pull: { merged: false, mergedAt: null, baseRef: 'main', headRef: 'wip' } }),
      links: links(),
    },
  });
  await openDetail(closedPr, 10);
  const rose = closedPr.el('zc-detail').querySelector('.zc-op-status-left .zc-badge.is-rose');
  assert.ok(rose !== null && rose.textContent.includes('PR #10 · 已关闭'), 'PR 关闭＝rose 徽标');
});

/* ======================================================================
 * 正文两步与安全渲染
 * ====================================================================== */
test('正文安全渲染：markdown 白名单片段在场；XSS 样本零可执行节点、危险链接被中和', async () => {
  const hostile = '<img src=x onerror=window.__pwn1()><script>window.__pwn2()</script>\n\n[点我](javascript:window.__pwn3())\n\n[文件](file:///c/win.ini)\n\n![图](data:image/png;base64,AAAA)\n\n正文段落';
  const view = await boot({
    community_detail: { ok: true, topic: topic({ body: hostile }), links: links() },
  });
  await openDetail(view, 7);
  const body = view.el('zc-detail').querySelector('.zc-detail-body');
  assert.ok(body !== null, '正文容器在场');
  assert.equal(body.querySelectorAll('script').length, 0, '零 script 元素');
  assert.equal(body.querySelectorAll('img').length, 0, '零 img 元素（白名单不含，原始 HTML 当文本）');
  assert.equal(body.querySelectorAll('iframe,object,embed').length, 0);
  const badHrefs = body.querySelectorAll('a').filter((a) => {
    const href = a.getAttribute('href') || '';
    return href.indexOf('javascript:') === 0 || href.indexOf('file:') === 0 || href.indexOf('data:') === 0;
  });
  assert.equal(badHrefs.length, 0, 'javascript:/file:/data: 链接一个不渲染为可点');
  assert.ok(body.textContent.includes('正文段落'), '正文文本在场');
  /* 事件属性零存在（onerror/onclick 等不因文本路径出现）；桩不支持 * 选择器，手工遍历 */
  let eventAttrs = 0;
  const walk = (node) => {
    node.children.forEach((child) => {
      if (child.attrs) {
        Object.keys(child.attrs).forEach((name) => {
          if (name.indexOf('on') === 0) eventAttrs += 1;
        });
      }
      walk(child);
    });
  };
  walk(body);
  assert.equal(eventAttrs, 0, '任何元素都不带 on* 事件属性');
});

test('正文两步：渲染器缺席时纯文本回退不抛、不产生原始 HTML 的元素节点；截断标记如实', async () => {
  const raw = '<b>加粗</b> 正文\n\n第二段 <i>斜体</i>';
  const view = await boot({
    community_detail: { ok: true, topic: topic({ body: raw, bodyTruncated: true, bodyLength: 5432 }), links: links() },
  });
  view.zc.markdown.render = undefined;    // 渲染器缺席：回退路径
  view.zc.markdown.extractText = undefined;
  await openDetail(view, 7);
  const body = view.el('zc-detail').querySelector('.zc-detail-body');
  assert.ok(body.textContent.includes(raw), '原始文本原样作为纯文本在场');
  assert.equal(body.querySelectorAll('b,i').length, 0, '原始 HTML 不产生元素节点');
  const textNode = body.querySelector('.zc-detail-bodytext');
  assert.ok(textNode !== null && textNode.children.length === 0, '回退为纯文本节点（无子元素）');
  assert.ok(body.textContent.includes('正文已截断（原文 5432 字符）'), '截断标记带原文字数');
  assert.ok(body.textContent.includes('可在原帖查看完整内容'), '指向原帖查看完整内容');
});

/* ======================================================================
 * 评论时间线
 * ====================================================================== */
test('评论加载（C05）：每页 100、回包无 totalPages 时按 hasNext 逐页续取、无「加载更多」控件；绝对楼层', async () => {
  const seq = [];
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      seq.push(page);
      return page === 1
        ? commentsPage([comment(777), comment(778)], true)
        : page === 2
          ? Object.assign(commentsPage([comment(779)]), { page: 2, hasNext: true })
          : Object.assign(commentsPage([comment(780)]), { page: 3, hasNext: false });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.deepEqual(seq, [1, 2, 3], '首页后自动续取到尽（一次一页，无手动翻页）');
  assert.equal(view.qa('.zc-comment').length, 4, '三页增量全部挂载');
  assert.ok(view.el('zc-detail-more') === null, '没有「加载更多评论」按钮');
  assert.ok(view.text().includes('加载更多评论') === false, '控件与词条零残留');
  assert.ok(view.el('zc-comment-779') !== null && view.el('zc-comment-780') !== null, '后续页评论在场');
  assert.ok(view.el('zc-comment-779').textContent.includes('#L101'), '绝对楼层＝(page−1)×perPage＋idx＋1（第 2 页首条 #L101）');
  assert.ok(view.el('zc-comment-780').textContent.includes('#L201'), '第 3 页首条 #L201');
});

test('评论续页失败即停：已加载楼层保留、报错行重试从下一页继续、成功后接上', async () => {
  let failPage2 = true;
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      if (page === 1) return commentsPage([comment(777)], true);
      if (failPage2) return { ok: false, error: 'rate_limited', kind: 'limited' };
      return Object.assign(commentsPage([comment(778)]), { page: 2, hasNext: false });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-comment-777') !== null, '失败即停：首页楼层保留');
  assert.ok(view.text().includes('评论加载失败：请求受限'), '续页失败出报错行');
  failPage2 = false;
  view.click('#zc-detail-cmt-retry');
  await flush();
  assert.ok(view.el('zc-comment-778') !== null, '重试从下一页继续');
  assert.equal(view.qa('.zc-comment').length, 2, '两页楼层都在');
});

test('C05 续页上限：总页数封顶 15 页（静默停止、不算失败、无手动翻页控件）', async () => {
  const pages = [];
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      pages.push(page);
      return Object.assign(commentsPage([comment(1000 + page)]), { page: page, hasNext: true });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.equal(pages.length, 15, '第 15 页后不再发起第 16 页');
  assert.equal(view.zc.detail.state().commentsMounted, 15, '15 页各一条全挂载');
  assert.ok(view.text().includes('评论加载失败') === false, '封顶是静默停止，不是错误态');
  assert.ok(view.el('zc-detail-more') === null, '封顶后也不出现「加载更多」控件');
});

test('C05 续页链切帖即止：第 2 页在途时切走，迟到回包整段丢弃且不再续取下一页', async () => {
  const hang2 = hangTool();
  const fetched = [];
  const view = await boot({
    community_comments: (input) => {
      const issue = input && input.issue ? input.issue : 0;
      const page = input && input.page ? input.page : 1;
      fetched.push(issue + ':' + page);
      if (issue === 7 && page === 2) return hang2;
      return Object.assign(commentsPage([comment(issue * 1000 + page)]), { page: page, hasNext: issue === 7 && page === 1 });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(fetched.includes('7:1') && fetched.includes('7:2'), '首页成功后台续取第 2 页（在途挂起）');
  view.zc.select(9);
  await flush();
  hang2.resolve(Object.assign(commentsPage([comment(7002)]), { page: 2, hasNext: true }));
  await flush();
  assert.ok(fetched.includes('7:3') === false, '切帖后迟到回包不再续取第 3 页');
  assert.ok(fetched.includes('9:2') === false, '新帖首页无后续页（hasNext=false 即止）');
  assert.ok(view.el('zc-comment-7002') === null, '旧帖迟到楼层不落 DOM');
});

test('评论区分与占位：review 行显示 path+行号；已删除作者占位；bodyTruncated 标记', async () => {
  const view = await boot({
    community_comments: () => commentsPage([
      comment(501, { type: 'review', review: { reviewId: 9, path: 'src/x.js', line: 12, originalLine: 12, inReplyToId: null } }),
      comment(502, { author: null }),
      comment(503, { bodyTruncated: true }),
    ], false),
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-comment-501').textContent.includes('评审评论：src/x.js 行 12'), 'review 行区分');
  assert.ok(view.el('zc-comment-502').textContent.includes('已删除用户'), '已删除作者占位');
  assert.ok(view.el('zc-comment-503').textContent.includes('已截断'), '截断标记');
});

test('includeReview 只随 PR 主题下发；评论 perPage 固定 100、缺省不带 refresh', async () => {
  const calls = [];
  const view = await boot({
    community_detail: { ok: true, topic: topic({ number: 12, kind: 'pull', status: 'open', pull: { merged: false, mergedAt: null, baseRef: 'm', headRef: 'h' } }), links: links() },
    community_comments: (input) => { calls.push(Object.assign({}, input)); return commentsPage([], false); },
  });
  await openDetail(view, 12);
  await flush();
  assert.deepEqual(calls[0], { issue: 12, perPage: 100, includeReview: true }, 'PR 主题带 includeReview、每页 100');
  const issueView = await boot({
    community_comments: (input) => { calls.push(Object.assign({}, input)); return commentsPage([], false); },
  });
  await openDetail(issueView, 7);
  await flush();
  const issueCall = calls[calls.length - 1];
  assert.equal(issueCall.includeReview, undefined, 'issue 主题不带 includeReview');
  assert.equal(issueCall.refresh, undefined, '缺省打开不带 refresh（A1：只有刷新本帖带）');
});

/* ======================================================================
 * Reaction 条
 * ====================================================================== */
test('表情回应条：五种 pill、+1 恒显、count>0 或本人已点才显；点击走 toggle（恰一次）并乐观置选中；添加器上弹可选', async () => {
  const view = await boot({
    community_reaction_list: { ok: true, items: [{ content: '+1', id: 1, login: 'bob' }, { content: '+1', id: 2, login: 'carol' }, { content: 'heart', id: 3, login: 'carol' }, { content: 'laugh', id: 4, login: 'carol' }] },
    community_reaction_add: { ok: true, id: 9 },
  });
  await openDetail(view, 7);
  await flush();
  const bar = view.q('.zc-op-card .zc-react-bar');
  assert.ok(bar !== null, '话题回应条在场');
  const pills = [...bar.querySelectorAll('.zc-react-pill')];
  const contents = pills.map((p) => p.getAttribute('data-react-content'));
  assert.deepEqual(contents, ['+1', 'heart'], '只渲染五种之内且 count>0 的（laugh 不在五种内不显示）');
  const plus = pills[0];
  assert.ok(plus.textContent.includes('2'), '计数 2');
  assert.ok(plus.getAttribute('aria-pressed') === 'false', '游客未选中');
  /* 添加器：上弹选择器列出五种，点选走 toggle */
  const add = bar.querySelector('.zc-react-add');
  assert.ok(add !== null, '添加钮在场');
  const picker = bar.querySelector('.zc-react-picker');
  assert.ok(picker !== null && picker.getAttribute('hidden') !== null, '选择器缺省收起');
  view.click(add);
  assert.ok(picker.getAttribute('hidden') === null, '点击展开');
  assert.equal(picker.querySelectorAll('.zc-react-pick-opt').length, 5, '五种选项');
  const rocket = picker.querySelector('[data-react-pick="rocket"]');
  view.click(rocket);
  await flush();
  assert.ok(picker.getAttribute('hidden') !== null, '点选后收起');
  const adds = callsOf(view, 'community_reaction_add');
  assert.equal(adds.length, 1, 'toggle 恰一次写调用');
  assert.equal(adds[0].input.content, 'rocket');
  assert.ok(adds[0].input.confirmed === true);
  const bar2 = view.q('.zc-op-card .zc-react-bar');
  const rocketPill = bar2.querySelector('[data-react-content="rocket"]');
  assert.ok(rocketPill !== null && rocketPill.textContent.includes('1'), '乐观更新计数 1（本人已点即显）');
  assert.ok(rocketPill.getAttribute('aria-pressed') === 'true', 'mine 占位即选中态');
  /* +1 恒显：计数清零后仍在（且可再点） */
  const empty = await boot({ community_reaction_list: { ok: true, items: [] } });
  await openDetail(empty, 7);
  await flush();
  const plusOnly = empty.q('.zc-op-card .zc-react-bar').querySelectorAll('.zc-react-pill');
  assert.equal(plusOnly.length, 1, '空计数时只 +1 恒显');
});

/* ======================================================================
 * 回到底部与原帖
 * ====================================================================== */
test('回到底部：头部常显钮已撤、浮胶囊点击滚动到容器末尾', async () => {
  const view = await boot();
  await openDetail(view, 7);
  const container = view.el('zc-detail');
  assert.ok(view.el('zc-detail-bottom') === null, '头部常显「回到底部」钮不再创建');
  assert.ok(view.el('zc-detail-jump') !== null, '浮胶囊保留');
  container.setGeometry({ scrollHeight: 4000, clientHeight: 743 });
  container.scrollTop = 0;
  container.fire('scroll', {});
  view.click('#zc-detail-jump');
  assert.equal(container.scrollTop, 4000, '滚到 scrollHeight 末尾');
});

test('原帖按钮：前缀符可点且 openExternal 恰一次；前缀不符与 null 禁用零调用', async () => {
  const view = await boot();
  const spy = externalSpy(view);
  await openDetail(view, 7);
  const btn = view.el('zc-detail-original');
  assert.equal(btn.disabled, false, '本仓库前缀原帖可点');
  view.click(btn);
  assert.deepEqual(spy, [WEB + 'issues/7'], 'openExternal 恰一次且 URL 逐字符');
  view.click(btn);
  assert.equal(spy.length, 2, '再点再外跳（每次点击恰一次）');
  const evil = await boot({
    community_detail: { ok: true, topic: topic(), links: { original: 'https://evil.example/issues/7', commentsAnchor: null } },
  });
  const spy2 = externalSpy(evil);
  await openDetail(evil, 7);
  const btn2 = evil.el('zc-detail-original');
  assert.equal(btn2.disabled, true, '前缀不符禁用');
  evil.click(btn2);
  assert.equal(spy2.length, 0, '禁用零调用');
  const nulled = await boot({
    community_detail: { ok: true, topic: topic(), links: { original: null, commentsAnchor: null } },
  });
  const spy3 = externalSpy(nulled);
  await openDetail(nulled, 7);
  assert.equal(nulled.el('zc-detail-original').disabled, true, 'null 禁用');
  nulled.click(nulled.el('zc-detail-original'));
  assert.equal(spy3.length, 0, 'null 零调用');
});

test('评论楼层链接同口径：本仓库前缀才渲染可点楼层链（#L{n} · 时间），点击恰一次', async () => {
  const view = await boot({
    community_comments: () => commentsPage([
      comment(601, { htmlUrl: WEB + 'issues/7#issuecomment-601' }),
      comment(602, { htmlUrl: 'https://evil.example/c/602' }),
      comment(603, { htmlUrl: null }),
    ], false),
  });
  const spy = externalSpy(view);
  await openDetail(view, 7);
  await flush();
  const f1 = view.el('zc-comment-601').querySelector('.zc-floor-link');
  assert.ok(f1 !== null, '合法前缀有楼层链');
  assert.ok(f1.textContent.includes('#L1'), '楼层号按装载顺序本地编号');
  assert.ok(view.el('zc-comment-602').querySelector('.zc-floor-link') === null, '站外无楼层链');
  assert.ok(view.el('zc-comment-603').querySelector('.zc-floor-link') === null, 'null 无楼层链');
  view.click(f1);
  assert.deepEqual(spy, [WEB + 'issues/7#issuecomment-601'], '评论外跳恰一次');
});

test('评论行两钮：引用回复调 composer.quote、接话调 composer.mention（缺席 no-op）；「联系作者」× 已移除', async () => {
  const view = await boot({
    community_comments: () => commentsPage([comment(611, { author: 'bob', body: '待引用正文' })], false),
  });
  const spy = externalSpy(view);
  const quotes = [];
  const mentions = [];
  await openDetail(view, 7);
  await flush();
  view.window.zcode.openExternal = H.hostOpenExternal(spy);
  /* composer.quote 在场：记录调用形状 */
  const origQuote = view.zc.composer.quote;
  view.zc.composer.quote = (p) => { quotes.push({ author: p.author, body: p.body }); return origQuote(p); };
  const node = view.el('zc-comment-611');
  const ops = [...node.querySelectorAll('.zc-msg-op')];
  assert.ok(ops[0].textContent.includes('引用回复'), '引用回复钮');
  assert.ok(ops[1].textContent.includes('接话 @bob'), '接话钮带作者');
  view.click(ops[0]);
  assert.deepEqual(quotes, [{ author: 'bob', body: '待引用正文' }], 'quote 调用形状');
  /* W1 已合并：mention(login) 在场——接话钮以作者登录名调用；缺席时（旧切片沙箱）仍 no-op */
  view.zc.composer.mention = (login) => { mentions.push(login); };
  view.click(ops[1]);
  assert.deepEqual(mentions, ['bob'], '接话调 composer.mention("bob")');
  assert.ok(node.querySelector('.zc-x-btn') === null, '2026-12-28 用户「删除 X」：评论行不再有「联系作者」×');
  assert.deepEqual(spy, [], '零外跳');
});

/* ======================================================================
 * 本人评论管理（T072）：入口判定、编辑就地更新、删除摘除与计数
 * ====================================================================== */
const MANAGE_IDENTITY = (view, id) => { view.zc.state.communityIdentity = id; };
const bootManage = async (tools, identity) => {
  const view = await boot(tools);
  if (identity !== undefined) MANAGE_IDENTITY(view, identity);
  await openDetail(view, 7);
  return view;
};
const manageButtons = (view, id) => {
  const node = view.el('zc-comment-' + id);
  if (node === null) return null;
  return { edit: node.querySelector('.zc-comment-edit'), del: node.querySelector('.zc-comment-delete') };
};
const fillBody = (view, text) => {
  const node = view.el('zc-comp-body');
  node.value = text;
  node.fire('input', {});
};
const dialogTextOf = (view) => view.el('zc-dialog').textContent;

test('T072 入口判定：仅当前账号自己的评论条有编辑/删除入口；他人评论、review 行、游客一律没有', async () => {
  const view = await boot({
    community_comments: () => commentsPage([comment(801, { author: 'alice' }), comment(802, { author: 'bob' }), comment(803, { author: 'alice', type: 'review', review: { reviewId: 9, path: 'p', line: 1, originalLine: 1, inReplyToId: null } })], false),
    community_comment_edit: { ok: true, id: 801, updatedAt: '2026-01-04T00:00:00Z' },
    community_comment_delete: { ok: true, removed: true },
  });
  MANAGE_IDENTITY(view, 'user:alice');
  await openDetail(view, 7);
  const own = manageButtons(view, 801);
  assert.ok(own !== null && own.edit !== null && own.del !== null, '本人评论条有编辑与删除入口');
  const other = manageButtons(view, 802);
  assert.ok(other !== null && other.edit === null && other.del === null, '他人评论条无入口');
  const review = manageButtons(view, 803);
  assert.ok(review !== null && review.edit === null && review.del === null, 'review 行不给入口（不经 issues/comments 端点）');
  const guest = await bootManage({ community_comments: () => commentsPage([comment(801, { author: 'alice' })], false) }, undefined);
  const guestOwn = manageButtons(guest, 801);
  assert.ok(guestOwn !== null && guestOwn.edit === null && guestOwn.del === null, '未登录（guest）无入口');
  const cased = await bootManage({ community_comments: () => commentsPage([comment(801, { author: 'alice' })], false) }, 'user:ALICE');
  assert.ok(manageButtons(cased, 801).edit !== null, 'login 比较按 GitHub 规则大小写不敏感');
});

test('T072 编辑成功：就地更新该条（正文/时间刷新、Reaction 条随新节点在场、其余节点原样），评论车道零重拉', async () => {
  const view = await boot({
    community_comments: () => commentsPage([comment(811, { author: 'alice' }), comment(812, { author: 'bob' })], false),
    community_comment_edit: { ok: true, id: 811, updatedAt: '2026-01-09T00:00:00Z' },
  });
  MANAGE_IDENTITY(view, 'user:alice');
  await openDetail(view, 7);
  const neighbor = view.el('zc-comment-812');
  view.click(manageButtons(view, 811).edit);
  assert.equal(view.el('zc-comp-body').value, '评论正文 811', '编辑器载入原文');
  fillBody(view, '编辑后的新正文');
  view.click('#zc-comp-publish');
  assert.ok(dialogTextOf(view).includes('将以当前 GitHub 账号公开修改这条评论'), '编辑确认框明示公开修改');
  view.click('#zc-comp-confirm-publish');
  await flush();
  const edits = callsOf(view, 'community_comment_edit');
  assert.equal(edits.length, 1, '编辑写调用恰一次');
  assert.deepEqual(edits[0].input, {
    commentId: 811, body: '编辑后的新正文',
    expectedBody: '评论正文 811', expectedUpdatedAt: '2026-01-03T00:00:00Z', confirmed: true,
  }, '载荷带打开编辑器时的快照（并发前置核对）');
  const updated = view.el('zc-comment-811');
  assert.ok(updated !== null, '该条仍在时间线上');
  assert.ok(updated.textContent.includes('编辑后的新正文'), '正文就地刷新');
  assert.ok(updated.querySelector('.zc-react-bar') !== null, '回应条随新节点在场');
  assert.ok(view.el('zc-comment-812') === neighbor, '其余评论节点原样（不整段重渲染）');
  assert.equal(callsOf(view, 'community_comments').length, 1, '编辑成功不重拉评论车道');
  assert.equal(view.zc.composer.manageState().editing, null, '编辑态退出');
});

test('T072 删除成功：确认浮层列出目标（帖号+创建日期+正文摘要）、Enter 不触发、显式点击才发；成功后摘条并下调计数、其余节点原样', async () => {
  const view = await boot({
    community_comments: () => commentsPage([comment(821, { author: 'alice', body: '要被删除的目标正文' }), comment(822, { author: 'bob' })], false),
    community_comment_delete: { ok: true, removed: true },
  });
  MANAGE_IDENTITY(view, 'user:alice');
  await openDetail(view, 7);
  const neighbor = view.el('zc-comment-822');
  view.click(manageButtons(view, 821).del);
  const text = dialogTextOf(view);
  assert.ok(text.includes('#7'), '确认框列出所在帖号');
  assert.ok(text.includes('2026-01-03'), '确认框列出评论创建日期');
  assert.ok(text.includes('要被删除的目标正文'), '确认框列出正文摘要');
  assert.ok(text.includes('公开删除这条评论'), '确认框明示公开删除');
  assert.equal(callsOf(view, 'community_comment_delete').length, 0, '未确认前零调用');
  const host = view.el('zc-dialog');
  host.fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_comment_delete').length, 0, 'Enter 不触发删除（防误触不可逆操作）');
  host.fire('keydown', { key: 'Escape' });
  assert.ok(view.el('zc-comment-821') !== null, '取消后评论仍在');
  view.click(manageButtons(view, 821).del);
  view.click('#zc-comp-delete-confirm');
  await flush();
  const dels = callsOf(view, 'community_comment_delete');
  assert.equal(dels.length, 1, '显式点击才发、恰一次');
  assert.deepEqual(dels[0].input, { commentId: 821, confirmed: true }, '载荷恰 {commentId, confirmed}');
  assert.ok(view.el('zc-comment-821') === null, '删除后从时间线移除');
  assert.ok(view.el('zc-comment-822') === neighbor, '其余节点原样（保持定位不跳）');
  assert.ok(view.el('zc-detail').querySelector('.zc-stream-title').textContent.includes('实时跟帖楼层 (1)'), '楼层计数随删除下调');
  assert.equal(callsOf(view, 'community_comments').length, 1, '删除成功不重拉评论车道');
});

/* ======================================================================
 * 切帖不遗留旧内容（核心举证）
 * ====================================================================== */
test('回帖落地：发送成功后就地插入楼层，不等评论重拉——「刚刚上屏」徽标、楼层号顺延、楼层头计数 +1、滚到新楼层、空态卡撤掉', async () => {
  /* 2026-12-28 真机：回帖成功、列表卡已显示 1 条评论，评论区却只有空态卡＋「评论加载失败」
     （评论重拉被本地读预算退回）。参考项目 postMessage 成功后把回执就地插进楼层列表。 */
  const view = await boot({
    community_detail: { ok: true, topic: topic({ number: 7, commentsCount: 0 }), links: links() },
    community_comments: () => commentsPage([], false),
    community_comment: { ok: true, id: 950, number: 7, html_url: WEB + 'issues/7#issuecomment-950', body: '刚发出的回复' },
  });
  MANAGE_IDENTITY(view, 'user:alice');
  await openDetail(view, 7);
  const section = () => view.el('zc-detail-comments');
  assert.equal(section().querySelectorAll('.zc-state-card-empty').length, 1, '发帖前恰一张空态卡');
  const box = view.el('zc-detail');
  box.setGeometry({ scrollHeight: 5000, clientHeight: 743 });
  fillBody(view, '刚发出的回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, '写调用恰一次');
  assert.equal(callsOf(view, 'community_comments').length, 1, '回帖成功不重拉评论车道（显示不依赖网络）');
  const node = view.el('zc-comment-950');
  assert.ok(node !== null, '新楼层已在时间线上');
  assert.ok(node.classList.contains('is-fresh'), '行带 is-fresh');
  const badge = node.querySelector('.zc-badge.is-emerald');
  assert.ok(badge !== null && badge.textContent === '刚刚上屏', '「刚刚上屏」徽标');
  assert.ok(node.textContent.includes('刚发出的回复'), '正文来自写入回执');
  assert.ok(node.textContent.includes('#L1'), '楼层号顺延');
  assert.ok(node.textContent.includes('alice'), '作者是当前账号');
  assert.ok(manageButtons(view, 950).edit !== null, '本人刚发的楼层带管理入口');
  assert.equal(section().querySelectorAll('.zc-state-card-empty').length, 0, '空态卡撤掉');
  assert.ok(view.el('zc-stream-count').textContent.includes('(1)'), '楼层头计数 +1');
  assert.equal(view.zc.detail.state().topic.commentsCount, 1, '帖对象评论数 +1');
  assert.equal(box.scrollTop, 5000, '滚到新楼层');
});

test('回帖落地（「最新优先」）：新楼层插在最前、滚回顶部；已有楼层不动', async () => {
  const view = await boot({
    community_comment: { ok: true, id: 951, number: 7, html_url: null, body: '最新一条' },
  });
  await openDetail(view, 7);
  view.click('.zc-sort-btn[data-zc-order="desc"]');
  const box = view.el('zc-detail');
  box.setGeometry({ scrollHeight: 5000, clientHeight: 743 });
  box.scrollTop = 300;
  fillBody(view, '最新一条');
  view.click('#zc-comp-publish');
  await flush();
  const list = view.el('zc-detail-comments');
  assert.ok(list.firstChild !== null && list.firstChild.id === 'zc-comment-951', '新楼层排最前');
  assert.ok(view.el('zc-comment-777') !== null && view.el('zc-comment-778') !== null, '已有楼层还在');
  assert.ok(view.el('zc-comment-951').textContent.includes('#L3'), '楼层号按装载顺序顺延');
  assert.equal(box.scrollTop, 0, '滚到顶部的新楼层');
});

test('回帖落地后的重拉：带回同一条时合并进占位（不重复挂、不重复计数），服务端字段补全、楼层号与「刚刚上屏」保留', async () => {
  let posted = false;
  const view = await boot({
    community_detail: () => ({ ok: true, topic: topic({ number: 7, commentsCount: posted ? 1 : 0 }), links: links() }),
    community_comments: () => commentsPage(posted ? [comment(960, { author: 'alice', authorAssociation: 'OWNER', body: '服务端正文' })] : [], false),
    community_comment: { ok: true, id: 960, number: 7, html_url: null, body: '服务端正文' },
  });
  MANAGE_IDENTITY(view, 'user:alice');
  await openDetail(view, 7);
  fillBody(view, '服务端正文');
  view.click('#zc-comp-publish');
  await flush();
  assert.ok(view.el('zc-comment-960') !== null, '就地落地');
  assert.ok(view.el('zc-comment-960').querySelector('.zc-badge.is-owner') === null, '落地时作者关联未知：没有 OWNER 徽标');
  posted = true;
  view.click('#zc-detail-refresh');
  await flush();
  assert.equal(callsOf(view, 'community_comments').length, 2, '刷新本帖重拉了评论');
  assert.equal(view.el('zc-detail-comments').querySelectorAll('#zc-comment-960').length, 1, '不重复挂');
  const node = view.el('zc-comment-960');
  assert.ok(node.classList.contains('is-fresh'), '「刚刚上屏」保留');
  assert.ok(node.textContent.includes('#L1'), '楼层号保留');
  assert.ok(node.querySelector('.zc-badge.is-owner') !== null, '服务端的作者关联补全进来');
  assert.equal(view.zc.detail.state().topic.commentsCount, 1, '重拉后计数＝服务端真值（本地那一次没有叠加成 2）');
  assert.equal(view.el('zc-stream-count').textContent.includes('(1)'), true, '楼层头仍是 1');
});

test('回帖落地守卫：形状不符静默 false；用户已切到别的帖时不往别帖楼层里插；同一条重复落地只重画', async () => {
  const view = await boot({ community_comments: () => commentsPage([], false) });
  await openDetail(view, 7);
  assert.equal(view.zc.detail.applyComment(null), false, '空负载');
  assert.equal(view.zc.detail.applyComment({ issue: 7 }), false, '无 id');
  assert.equal(view.zc.detail.applyComment({ issue: 7, id: 0, body: 'x' }), false, 'id 非正');
  assert.equal(view.zc.detail.applyComment({ issue: 8, id: 971, body: 'x' }), false, '别帖');
  assert.equal(view.el('zc-detail-comments').querySelectorAll('.zc-comment').length, 0, '时间线未动');
  assert.equal(view.zc.detail.applyComment({ issue: 7, id: 971, body: '第一条' }), true, '当前帖落地');
  assert.equal(view.zc.detail.applyComment({ issue: 7, id: 971, body: '第一条' }), true, '重复落地不报错');
  assert.equal(view.el('zc-detail-comments').querySelectorAll('#zc-comment-971').length, 1, '同一条只挂一份');
  assert.equal(view.zc.detail.state().topic.commentsCount, 3, '重复落地不重复计数（原 2 + 1）');
});

test('空态卡：多轮空结果只留一张；评论加载失败时只剩报错行——空态卡与报错行不再同屏', async () => {
  /* 真机：清理选择器写成 .zc-comments-empty（卡片实际类名 .zc-state-card-empty），旧的永远
     清不掉：无评论帖重复挂出两张空态卡，加载失败时空态卡和「评论加载失败」一起出现。 */
  let fail = false;
  const view = await boot({
    community_comments: () => (fail ? { ok: false, error: 'rate_limited', kind: 'limited' } : commentsPage([], false)),
  });
  await openDetail(view, 7);
  const empties = () => view.el('zc-detail-comments').querySelectorAll('.zc-state-card-empty').length;
  assert.equal(empties(), 1, '首帧恰一张');
  view.click('#zc-detail-refresh');
  await flush();
  view.click('#zc-detail-refresh');
  await flush();
  assert.equal(empties(), 1, '多轮空结果仍恰一张');
  fail = true;
  view.click('#zc-detail-refresh');
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('评论加载失败：请求受限'), '报错行在场');
  assert.equal(empties(), 0, '报错时没有空态卡');
});

test('详情头状态：详情对象只有归一化 state（无 status／pull_request）时，已合并 PR 显示「已合并」、开放 PR「开放」，不再「未知」', async () => {
  /* 真机：已合并 PR 的详情头一律「PR #n · 未知」——状态徽标借列表分类器判详情对象，它不认 state:"merged" */
  const bare = (over) => { const t = topic(over); delete t.status; return t; };
  const merged = await boot({
    community_detail: {
      ok: true,
      topic: bare({ number: 8, state: 'merged', kind: 'pull', pull: { merged: true, mergedAt: '2026-03-01T00:00:00Z', baseRef: 'main', headRef: 'feature/x' } }),
      links: links(),
    },
  });
  await openDetail(merged, 8);
  assert.ok(merged.el('zc-detail').textContent.includes('PR #8 · 已合并'), '已合并 PR');
  assert.ok(!merged.el('zc-detail').textContent.includes('PR #8 · 未知'), '无「未知」');
  const openPr = await boot({
    community_detail: {
      ok: true,
      topic: bare({ number: 9, state: 'open', kind: 'pull', pull: { merged: false, mergedAt: null, baseRef: 'main', headRef: 'wip' } }),
      links: links(),
    },
  });
  await openDetail(openPr, 9);
  assert.ok(openPr.el('zc-detail').textContent.includes('PR #9 · 开放'), '开放 PR');
  const closedPr = await boot({
    community_detail: { ok: true, topic: bare({ number: 10, state: 'closed', kind: 'pull', pull: { merged: false, mergedAt: null, baseRef: 'main', headRef: 'x' } }), links: links() },
  });
  await openDetail(closedPr, 10);
  assert.ok(closedPr.el('zc-detail').textContent.includes('PR #10 · 已关闭'), '关闭未合并 PR');
});

test('刷新本帖不丢楼层：基础区重画后已加载评论按当前顺序重挂（正序＝装载序；「最新优先」＝反转），回应条随新节点在场', async () => {
  /* 旧缺陷（2026-12-28 实验室实测 9 条→0 条）：详情基础区每次重画都新建空的评论区，而评论车道
     只挂「没见过的」条目——点一次「刷新本帖」，已加载的评论整体从页面上消失、数据还在。 */
  const view = await boot();
  await openDetail(view, 7);
  const order = () => Array.from(view.el('zc-detail-comments').querySelectorAll('.zc-comment')).map((n) => n.id);
  assert.deepEqual(order(), ['zc-comment-777', 'zc-comment-778'], '发帖前两条');
  view.click('#zc-detail-refresh');
  await flush();
  assert.deepEqual(order(), ['zc-comment-777', 'zc-comment-778'], '刷新后仍是两条、正序＝装载序');
  assert.ok(view.el('zc-comment-777').querySelector('.zc-react-bar') !== null, '回应条随新节点在场');
  assert.ok(view.el('zc-detail-comments').querySelector('#zc-comment-777 .zc-react-bar') !== null, '楼层节点是新建的');
  view.click('.zc-sort-btn[data-zc-order="desc"]');
  view.click('#zc-detail-refresh');
  await flush();
  assert.deepEqual(order(), ['zc-comment-778', 'zc-comment-777'], '「最新优先」刷新后仍是反转序');
  assert.equal(callsOf(view, 'community_detail').length, 3, '刷新两次各重发一次详情');
});

test('切帖不遗留：慢帖 A 在途时快选 B，A 迟到回包丢弃——DOM 只含 B 且无 A 文本', async () => {
  const hangs = [];
  const view = await boot({
    community_detail: (input) => {
      const n = input && input.issue;
      if (n === 7) { const h = hangTool(); hangs.push({ n: n, h: h }); return h; }
      return { ok: true, topic: topic({ number: 9, title: 'B 帖新内容', body: 'B 的正文' }), links: { original: null, commentsAnchor: null } };
    },
    community_comments: (input) => commentsPage([comment(900 + (input && input.issue ? input.issue : 0))], false),
  });
  view.zc.select(7);
  await flush();
  assert.equal(view.zc.detail.state().issue, 7);
  assert.ok(view.el('zc-detail').textContent.includes('正在加载 #7 主楼与楼层评论'), 'A 在途落加载态（带帖号）');
  view.zc.select(9);
  await flush();
  assert.equal(view.zc.detail.state().issue, 9);
  assert.ok(view.el('zc-detail').textContent.includes('B 帖新内容'), 'B 内容在场');
  hangs[0].h.resolve({ ok: true, status: 200, topic: topic({ number: 7, title: 'A 帖旧内容', body: 'A 的旧正文' }), links: links() });
  await flush();
  assert.ok(!view.el('zc-detail').textContent.includes('A 帖旧内容'), 'A 迟到回包不落 DOM');
  assert.ok(!view.el('zc-detail').textContent.includes('A 的旧正文'), 'A 正文零残留');
  assert.ok(view.el('zc-detail').textContent.includes('B 帖新内容'), 'B 保持');
  assert.equal(view.zc.detail.state().issue, 9);
});

test('cancelled 静默：详情与评论的 cancelled 都不翻错误态', async () => {
  const view = await boot({
    community_detail: { ok: false, error: 'cancelled' },
    community_comments: { ok: false, error: 'cancelled' },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('正在加载 #7 主楼与楼层评论'), '详情 cancelled 保持在途态（加载卡带帖号）');
  assert.ok(view.el('zc-detail').textContent.includes('重试') === false, '不出现重试按钮');
  assert.ok(view.el('zc-detail').textContent.includes('网络异常') === false, '不出现错误文案');
});

test('返回列表（选中清空）详情即关闭清空', async () => {
  const view = await boot();
  await openDetail(view, 7);
  assert.ok(view.el('zc-detail').textContent.includes('详情话题7'));
  view.zc.filters.setCategory('closed');   // 筛选变化 → currentIssue 清空
  await flush();
  assert.equal(view.state().currentIssue, null);
  assert.ok(view.el('zc-detail').querySelector('.zc-state-card.zc-state-card-unselected') !== null, '未选中＝右列状态卡');
  assert.ok(view.el('zc-detail').textContent.includes('未选中话题'), '状态卡文案');
  assert.ok(view.el('zc-detail').textContent.includes('详情话题7') === false, '旧帖内容无残留');
});

/* ======================================================================
 * ticker 定位
 * ====================================================================== */
test('ticker 定位评论：命中滚动高亮；目标不存在翻尽提示「评论可能已删除」', async () => {
  const view = await boot();
  await openDetail(view, 7);
  const node = view.el('zc-comment-777');
  view.zc.detail.locate({ key: 'k1', kind: 'comment', issue: 7, commentId: 777 });
  view.advance(0);   // 定位消费异步化：经一个时钟节拍执行
  assert.ok(node.classList.contains('locate-hit'), '命中高亮');
  assert.ok(node.scrolledIntoView >= 1, '滚动定位到节点');
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '命中不出提示');
  view.zc.detail.locate({ key: 'k2', kind: 'comment', issue: 7, commentId: 999 });
  view.advance(0);
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除'), '翻尽提示评论可能已删除');
});

test('ticker 定位：hasNext 页后台自动续取到位，定位零额外调用命中；topic 定位切帖', async () => {
  const pages = {};
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      pages[page] = true;
      return page === 1
        ? commentsPage([comment(811)], true)
        : Object.assign(commentsPage([comment(822), comment(833)]), { page: 2, hasNext: false });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(pages[1] === true && pages[2] === true, 'hasNext 页在后台自动续取（无需定位驱动）');
  assert.ok(view.el('zc-comment-822') !== null, '第二页已挂载');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 822 });
  view.advance(0);
  await flush();
  assert.ok(view.el('zc-comment-822') !== null && view.el('zc-comment-822').classList.contains('locate-hit'), '命中定位');
  assert.equal(callsOf(view, 'community_comments').length, 2, '命中即停，不多翻');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 811 });   // 回定位首页已挂评论
  view.advance(0);
  await flush();
  assert.ok(view.el('zc-comment-811').classList.contains('locate-hit'), '回定位首页命中（窗口内）');
  view.zc.detail.locate({ key: 'k', kind: 'topic', number: 2 });
  view.advance(0);
  await flush();
  assert.equal(view.state().currentIssue, 2, 'topic 定位切帖');
});

test('定位回归（A02 反例 1）：长帖多页后台自动续取到位，定位命中第 3 页目标、零「已删除」误报', async () => {
  const pages = {};
  const pageItems = (page) => {
    const items = [];
    for (let i = 0; i < 25; i += 1) items.push(comment((page - 1) * 25 + i + 1));   // 页1:1..25 页2:26..50 页3:51..75
    return items;
  };
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      pages[page] = true;
      return Object.assign(commentsPage(pageItems(page)), { page: page, hasNext: page < 3 });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.equal(view.zc.detail.state().commentsMounted, 75, '三页后台自动续取全量挂载');
  assert.ok(pages[1] === true && pages[2] === true && pages[3] === true, '首页→末页自动走完');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 51 });   // 第 51 条＝第 3 页首条
  view.advance(0);   // 消费异步化
  await flush();
  assert.equal(callsOf(view, 'community_comments').length, 3, '定位零额外调用（数据已在场）');
  assert.ok(view.el('zc-comment-51') !== null, '目标评论已挂载');
  assert.ok(view.el('zc-comment-51').classList.contains('locate-hit'), '命中高亮');
  assert.ok(view.el('zc-comment-51').scrolledIntoView >= 1, '滚动定位');
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '零「已删除」误报');
});

test('定位回归（A02 反例 2）：自动续页在途时定位不误报，在途回包落地后续跑命中', async () => {
  const hangs = [];
  const view = await boot({
    community_comments: (input) => {
      const page = input && input.page ? input.page : 1;
      if (page === 2) { const h = hangTool(); hangs.push(h); return h; }
      return Object.assign(commentsPage([comment(1), comment(2)]), { page: 1, hasNext: true });
    },
  });
  await openDetail(view, 7);
  await flush();
  assert.equal(view.zc.detail.state().commentsMounted, 2);
  assert.equal(hangs.length, 1, 'hasNext 触发的第 2 页已在途（自动续页，无手动按钮）');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 21 });   // 目标在在途的第 2 页
  view.advance(0);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '在途不误报');
  assert.ok(view.el('zc-comment-21') === null, '目标尚未落地');
  hangs[0].resolve(Object.assign(commentsPage([comment(21)]), { page: 2, hasNext: false }));
  await flush();
  assert.ok(view.el('zc-comment-21') !== null, '在途回包落地后目标挂载');
  assert.ok(view.el('zc-comment-21').classList.contains('locate-hit'), '续跑命中高亮');
  assert.ok(view.el('zc-comment-21').scrolledIntoView >= 1, '滚动定位');
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '零误报残留');
});

test('ticker 定位：跨帖定位先切帖再定位（comment 携带 issue）', async () => {
  const view = await boot({
    community_comments: (input) => commentsPage([comment(input && input.issue === 9 ? 901 : 777)], false),
  });
  await openDetail(view, 7);
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 9, commentId: 901 });
  view.advance(0);
  await flush();
  assert.equal(view.state().currentIssue, 9, '切到目标帖');
  assert.ok(view.el('zc-detail').textContent.includes('详情话题9'), '新帖详情在场');
  assert.ok(view.el('zc-comment-901') !== null, '目标评论随新帖加载');
  assert.ok(view.el('zc-comment-901').classList.contains('locate-hit'), '跨帖定位命中');
});

test('定位回归（T045 顺手项①）：评论车道失败时定位不误报「已删除」，保持定位等重试，重试成功后命中', async () => {
  let failComments = true;
  const view = await boot({
    community_comments: (input) => (failComments
      ? { ok: false, error: 'rate_limited', kind: 'limited' }
      : commentsPage([comment(880)], false)),
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('评论加载失败'), '前置：评论车道失败');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 880 });
  view.advance(0);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false,
    '车道出错（errKind 非空）不宣告「已删除」——错误是暂态，不是评论没了');
  assert.ok(view.el('zc-comment-880') === null, '目标尚未落地');
  failComments = false;
  view.click('#zc-detail-cmt-retry');
  await flush();
  assert.ok(view.el('zc-comment-880') !== null, '重试成功后目标挂载');
  assert.ok(view.el('zc-comment-880').classList.contains('locate-hit'), '保持的定位在挂载后续跑命中');
  assert.ok(view.el('zc-comment-880').scrolledIntoView >= 1, '滚动定位');
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '零误报残留');
});

test('定位回归（T045 顺手项②）：首页评论在途时定位 → 卸载后零残留定时器、迟到定位事件零动作', async () => {
  const hang = hangTool();
  const view = await boot({
    community_comments: () => hang,   // 首页评论一直挂起：page 1 调用不带 page 键，按序号挂不可靠
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('正在加载 #7 主楼与楼层评论'), '前置：首页评论在途（加载卡带帖号）');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 21 });
  view.advance(0);   // 定位消费异步化：此拍把 locate 置位并推进一步（在途 → 保持）
  assert.ok(view.el('zc-detail').textContent.includes('评论可能已删除') === false, '在途不误报');
  const entry = view.zc.modules.find((m) => m.name === 'detail');
  const unmountCalls = view.calls.length;
  entry.module.unmount();
  await flush();
  view.advance(15000);   // 在途读的 40-api 一次性超时兜底结算
  await flush();
  /* 新口径（SUMMARY-B §2.4）：68-fg-sync 的自动同步单链在页面可见就绪时稳态恰一枚节拍定时器
     （boot 级，不随详情模块卸载而停）——这里只断言 detail 本模块零残留（≤1 即不含本模块定时器） */
  assert.equal(view.clock.pending() <= 1, true, '卸载后本模块零残留定时器（至多剩 fg-sync 可见稳态节拍一枚）');
  assert.equal(view.calls.length, unmountCalls, '卸载后零新增调用（无重试无续页）');
  view.zc.detail.locate({ key: 'k2', kind: 'comment', issue: 7, commentId: 21 });   // 卸载后事件不炸不动作
  view.advance(0);
  await flush();
  assert.equal(view.clock.pending() <= 1, true, '迟到定位至多再挂一枚一次性消费定时器（推进即清）');
  view.advance(15000);
  await flush();
  assert.equal(view.clock.pending() <= 1, true, '迟到事件的一次性定时器结算后归零（至多剩 fg-sync 稳态节拍）');
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
});

/* ======================================================================
 * 错误可重试（两路独立）与 degraded
 * ====================================================================== */
test('详情失败：kind 文案＋重试只重发详情（零评论调用）；成功后恢复', async () => {
  let failDetail = true;
  const view = await boot({
    community_detail: (input) => (failDetail ? { ok: false, error: 'server_error', kind: 'server' } : DETAIL_OK(input && input.issue ? input.issue : 7)),
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('详情加载失败：服务暂时不可用'), '按 kind 的文案（不按 error 码）');
  assert.ok(view.el('zc-detail-retry') !== null, '重试按钮在场');
  assert.equal(callsOf(view, 'community_comments').length, 0, '详情失败不牵连评论');
  const detailCalls = callsOf(view, 'community_detail').length;
  failDetail = false;
  view.click('#zc-detail-retry');
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, detailCalls + 1, '重试只重发详情');
  assert.ok(view.el('zc-detail').textContent.includes('详情话题7'), '重试成功恢复内容');
  assert.equal(callsOf(view, 'community_comments').length, 1, '评论随后按常加载一次');
});

test('评论失败：重试只重发评论（详情不重拉）；degraded 显示缓存内容＋提示', async () => {
  let failComments = true;
  const view = await boot({
    community_comments: (input) => (failComments ? { ok: false, error: 'rate_limited', kind: 'limited' } : commentsPage([comment(880)], false)),
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('评论加载失败：请求受限'), '评论错误按 kind');
  assert.ok(view.el('zc-detail').textContent.includes('详情话题7'), '详情内容不受影响');
  const detailCalls = callsOf(view, 'community_detail').length;
  failComments = false;
  view.click('#zc-detail-cmt-retry');
  await flush();
  assert.equal(callsOf(view, 'community_comments').length, 2, '重试只重发评论');
  assert.equal(callsOf(view, 'community_detail').length, detailCalls, '详情不重拉');
  assert.ok(view.el('zc-comment-880') !== null, '评论恢复');
  const degraded = await boot({
    community_detail: {
      ok: true, source: 'cache', fresh: false,
      degraded: { code: 'network', kind: 'offline', retryable: true },
      topic: topic(), links: links(),
    },
  });
  await openDetail(degraded, 7);
  assert.ok(degraded.el('zc-detail').textContent.includes('网络异常，已展示缓存内容'), 'degraded 缓存提示');
  assert.ok(degraded.el('zc-detail').textContent.includes('详情话题七'), '缓存内容照常展示');
});

/* ======================================================================
 * 静态守卫、词条与 unmount
 * ====================================================================== */
test('静态守卫：19/59 分片顶层只声明＋ZC.register，禁用接口（含 innerHTML）与参考仓库痕迹零出现', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('19-css-detail.js') > parts.indexOf('17-css-ticker.js'), '详情样式在 ticker 样式之后');
  assert.ok(parts.indexOf('19-css-detail.js') < parts.indexOf('20-i18n.js'), '详情样式在 i18n 之前');
  assert.ok(parts.indexOf('59-detail.js') > parts.indexOf('57-ticker.js'), 'detail 分片在 ticker 之后');
  assert.ok(parts.indexOf('59-detail.js') < parts.indexOf('60-composer.js'), 'detail 分片在 composer 之前');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '19-css-detail.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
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
    [/innerHTML/, 'innerHTML——DOM 只吃 markdown 渲染器的 DocumentFragment，零 innerHTML'],
    [/outerHTML/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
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
  const raw = fs.readFileSync(path.join(SRC_DIR, '19-css-detail.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  const ff = cssSrc.match(/font-family\s*:[^;}]*/g) || [];
  assert.deepEqual(ff.filter((v) => v.indexOf('font-family: var(--font-mono') !== 0), [], '字族只经 var(--font-mono（等宽），不硬编码其它字族');
  assert.ok(!/<svg\b/i.test(cssSrc), '无 svg 字面量');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0 && v.indexOf('var(--font-mono') !== 0), [], 'CSS 令牌只用 --zc-* 族（等宽经 var(--font-mono）');
  assert.equal(raw.split('ZC_DETAIL_CSS').length - 1, 1, '19 分片只携带常量');
  const modRaw = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
  assert.equal(modRaw.split('ZC_DETAIL_CSS').length - 1, 2, 'CSS 经 style 元素 textContent 注入，消费恰两处');
});

test('词条：detail.* 中英键集与占位符一致，源码引用键全部存在', async () => {
  const view = await boot();
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('detail.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 27, 'detail 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcDetailT\("([a-z0-9]+(?:\.[a-z0-9]+)*)"/g)].map((m) => 'detail.' + m[1]))];
  assert.ok(used.length >= 20, '源码字面量引用的 detail 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  ['issue', 'pull'].forEach((n) => assert.ok(table.zh['detail.kind.' + n] !== undefined, '缺 detail.kind.' + n));
  ['open', 'closed', 'merged', 'unknown'].forEach((n) => assert.ok(table.zh['detail.state.' + n] !== undefined, '缺 detail.state.' + n));
});

test('unmount：摘详情、退订（状态/ticker/reactions）、移除样式；locate 与重试不再动作；重复卸载不抛', async () => {
  const view = await boot();
  await openDetail(view, 7);
  const entry = view.zc.modules.find((m) => m.name === 'detail');
  assert.ok(view.qa('.zc-detail') !== null, '详情在场');
  assert.ok(view.doc.getElementById('zc-detail-style') !== null, '样式在场');
  entry.module.unmount();
  assert.equal(view.qa('.zc-detail').length, 0, '详情已摘除');
  assert.ok(view.doc.getElementById('zc-detail-style') === null, '样式已摘除');
  view.zc.detail.locate({ key: 'k', kind: 'comment', issue: 7, commentId: 777 });   // 卸载后 locate 不炸不动作
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
  entry.module.mount();
  assert.ok(view.doc.getElementById('zc-detail-style') !== null, '可干净重挂');
});

/* ======================================================================
 * 参考复刻（SPEC2 §4.6）：正文折叠、刷新本帖、排序分段、回到底部浮胶囊
 * ====================================================================== */
const longBody = ['段落甲', '', '- 项一', '- 项二', '- 项三', '- 项四', '- 项五', '- 项六', '', '尾段'].join('\n');

test('正文折叠：>5 行或缺省长文折叠 120px＋展开全文/收起正文（#zc-reading-toggle 复用）；短文无折叠钮', async () => {
  const view = await boot({
    community_detail: { ok: true, topic: topic({ body: longBody, bodyLength: longBody.length }), links: links() },
  });
  await openDetail(view, 7);
  const body = view.el('zc-detail').querySelector('.zc-op-body');
  const toggle = view.el('zc-reading-toggle');
  assert.ok(body !== null && body.classList.contains('is-collapsed'), '长文缺省折叠');
  assert.ok(toggle !== null && toggle.textContent.includes('展开全文'), '折叠钮文案＝展开全文');
  assert.ok(toggle.getAttribute('aria-expanded') === 'true', 'aria-expanded 反映折叠态');
  view.click(toggle);
  assert.ok(!body.classList.contains('is-collapsed'), '点开展开');
  assert.ok(toggle.textContent.includes('收起正文'), '展开后文案＝收起正文');
  assert.ok(toggle.getAttribute('aria-expanded') === 'false', 'aria-expanded 翻转');
  /* 短文：无折叠钮（按钮缺省隐藏，正文不折叠） */
  const short = await boot();
  await openDetail(short, 7);
  assert.ok(short.el('zc-detail').querySelector('.zc-op-body.is-collapsed') === null, '短文不折叠');
  assert.ok(short.el('zc-reading-toggle') === null, '短文无折叠钮');
  /* >260 字同样折叠 */
  const chars = await boot({
    community_detail: { ok: true, topic: topic({ body: '字'.repeat(300) }), links: links() },
  });
  await openDetail(chars, 7);
  assert.ok(chars.el('zc-detail').querySelector('.zc-op-body.is-collapsed') !== null, '>260 字折叠');
});

test('刷新本帖：点击重发详情车道且保持选中；元数据与评论两车道都带 refresh:true（A1）', async () => {
  const view = await boot();
  await openDetail(view, 7);
  await flush();
  const before = callsOf(view, 'community_detail').length;
  view.click('#zc-detail-refresh');
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, before + 1, '刷新＝重发详情车道');
  const detailCalls = callsOf(view, 'community_detail');
  assert.equal(detailCalls[detailCalls.length - 1].input.refresh, true, '详情车道带 refresh:true');
  const commentCalls = callsOf(view, 'community_comments');
  assert.equal(commentCalls[commentCalls.length - 1].input.refresh, true, '评论车道带 refresh:true');
  assert.equal(commentCalls[commentCalls.length - 1].input.perPage, 100, '刷新续页仍是每页 100');
  assert.equal(view.state().currentIssue, 7, '选中保持');
  assert.ok(view.el('zc-detail').textContent.includes('详情话题7'), '内容仍在');
  /* 缺省打开（首次）不带 refresh */
  const fresh = await boot();
  await openDetail(fresh, 7);
  await flush();
  assert.equal(callsOf(fresh, 'community_detail')[0].input.refresh, undefined, '首次打开零 refresh');
});

test('C23 排序跨帖保留：选「最新优先」后切帖／关帖不重置，重开仍按最新优先挂载', async () => {
  const view = await boot({
    community_comments: (input) => {
      const n = input && input.issue;
      return commentsPage(n === 9 ? [comment(901), comment(902)] : [comment(777), comment(778)], false);
    },
  });
  await openDetail(view, 7);
  await flush();
  view.click('.zc-sort-btn[data-zc-order="desc"]');
  const orderOf = () => [...view.el('zc-detail-comments').querySelectorAll('.zc-comment')].map((m) => m.id);
  assert.deepEqual(orderOf(), ['zc-comment-778', 'zc-comment-777'], 'desc＝渲染反转');
  view.zc.select(9);
  await flush();
  assert.equal(view.zc.detail.state().commentOrder, 'desc', '切帖不重置排序');
  assert.deepEqual(orderOf(), ['zc-comment-902', 'zc-comment-901'], '新帖按 desc 终序挂载');
  view.zc.filters.setCategory('closed');   // 关帖（选中清空）
  await flush();
  assert.equal(view.zc.detail.state().commentOrder, 'desc', '关帖不重置排序');
  view.zc.select(7);
  await flush();
  assert.deepEqual(orderOf(), ['zc-comment-778', 'zc-comment-777'], '重开仍按最新优先挂载');
});

test('C25 加载态：带 #帖号的 OP 骨架（状态行按钮照在、标题 #n、正文 noOpBody）＋评论区加载状态卡（旋转＋骨架 84/66）', async () => {
  const hang = hangTool();
  const view = await boot({ community_detail: () => hang });
  view.zc.select(7);
  await flush();
  const detail = view.el('zc-detail');
  assert.ok(detail.querySelector('.zc-op-card') !== null, 'OP 骨架卡在场');
  assert.ok(detail.querySelector('.zc-op-title') !== null && detail.querySelector('.zc-op-title').textContent === '#7', '标题＝#帖号');
  assert.ok(detail.textContent.includes('主楼暂无补充说明。'), '骨架正文落 noOpBody 兜底');
  assert.ok(view.el('zc-detail-fav') !== null && view.el('zc-detail-refresh') !== null, '状态行按钮照在（收藏/刷新）');
  assert.ok(view.el('zc-detail-original') !== null && view.el('zc-detail-original').disabled === true, '原帖钮在场（链接未到禁用）');
  const loadCard = detail.querySelector('.zc-state-card-loading');
  assert.ok(loadCard !== null, '评论区加载状态卡在场');
  assert.ok(loadCard.textContent.includes('正在加载 #7 主楼与楼层评论...'), '加载卡标题带帖号');
  assert.ok(loadCard.textContent.includes('正在从 GitHub 同步最新完整讨论串'), '加载卡副行');
  assert.equal(loadCard.querySelectorAll('.zc-skel-bar').length, 2, '骨架 84%/66% 两根');
  const ico = loadCard.querySelector('.zc-state-ico');
  assert.ok(ico !== null && ico.classList.contains('is-spin'), '加载卡图标旋转');
  hang.resolve({ ok: true, status: 200, topic: topic(), links: links() });
  await flush();
  assert.ok(view.el('zc-detail').textContent.includes('详情话题七'), '数据到达换正文视图');
});

test('C27 详情错误卡：标题按类别三分＋重新同步（primary＋refresh 图标）＋连接钮＋前往仓库查看；server 照旧', async () => {
  const failWith = (kind, error) => boot({
    community_detail: { ok: false, error: error || 'rate_limited', kind: kind },
    community_comments: commentsPage,
  });
  const limited = await failWith('limited');
  await openDetail(limited, 7);
  let card = limited.el('zc-detail').querySelector('.zc-state-card-error');
  assert.ok(card !== null && card.textContent.includes('GitHub 接口配额已达上限'), 'limited 标题');
  const retry = limited.el('zc-detail-retry');
  assert.ok(retry !== null && retry.classList.contains('zc-btn-primary'), '重新同步＝primary');
  assert.ok(retry.querySelector('.zc-icon') !== null, '重试带 refresh 图标');
  const btnByText = (root, text) => [...root.querySelectorAll('.zc-btn')].find((b) => b.textContent === text) || null;
  const connect = btnByText(card, '免密连接 GitHub');
  assert.ok(connect !== null, '游客 limited＝免密连接 GitHub');
  let connectCalls = 0;
  limited.zc.composer.connect = () => { connectCalls += 1; return Promise.resolve({ ok: false, code: 'cancelled' }); };
  limited.click(connect);
  assert.equal(connectCalls, 1, '连接钮走 ZC.composer.connect(null)');
  const openRepo = btnByText(card, '前往仓库查看');
  assert.ok(openRepo !== null, '「前往仓库查看」在场');
  const spy = externalSpy(limited);
  limited.click(openRepo);
  assert.deepEqual(spy, [WEB + 'issues'], '外跳本仓库 /issues');
  const authed = await failWith('auth', 'auth_expired');
  await openDetail(authed, 7);
  card = authed.el('zc-detail').querySelector('.zc-state-card-error');
  assert.ok(card.textContent.includes('GitHub 登录凭证已过期'), 'auth 标题');
  assert.ok(btnByText(card, '重新免密连接 GitHub') !== null, 'auth＝重新免密连接 GitHub');
  const offline = await failWith('offline', 'network');
  await openDetail(offline, 7);
  card = offline.el('zc-detail').querySelector('.zc-state-card-error');
  assert.ok(card.textContent.includes('网络连接中断或本地代理未响应'), 'offline 标题');
  const server = await failWith('server', 'server_error');
  await openDetail(server, 7);
  card = server.el('zc-detail').querySelector('.zc-state-card-error');
  assert.ok(card.textContent.includes('详情加载失败：服务暂时不可用'), '其余类别照旧按 kind 拼文案');
  /* 全局回退：车道 kind 不属三类时退 ZC.state.lastErrorKind（auth 为服务端新增 kind） */
  const globalAuth = await failWith('server', 'server_error');
  globalAuth.zc.state.lastErrorKind = 'auth';
  await openDetail(globalAuth, 7);
  card = globalAuth.el('zc-detail').querySelector('.zc-state-card-error');
  assert.ok(card.textContent.includes('GitHub 登录凭证已过期'), 'lastErrorKind=auth 时出 auth 标题');
});

test('P2 批：浮胶囊 aria/title；折叠 chevron、刷新与引用图标；选项仅图标＋点外/Esc 关闭；计数不含 review；展开钮 aria；document 监听随卸载释放', async () => {
  const view = await boot({
    community_detail: { ok: true, topic: topic({ number: 7, commentsCount: 2 }), links: links() },
    community_comments: () => commentsPage([
      comment(621),
      comment(622, { type: 'review', review: { reviewId: 3, path: 'p', line: 2, originalLine: 2, inReplyToId: null } }),
      comment(623),
    ], false),
  });
  await openDetail(view, 7);
  await flush();
  assert.ok(view.el('zc-stream-count').textContent.includes('(2)'), '楼层头计数只数非 review（与 commentsCount 取大）');
  const pill = view.el('zc-detail-jump');
  assert.ok(pill.getAttribute('aria-label') === '一键回到底部最新楼层' && pill.getAttribute('title') === '一键回到底部最新楼层', '浮胶囊 aria/title');
  assert.ok(view.q('.zc-expand-left-btn').getAttribute('aria-label') === '展开话题列表'
    && view.q('.zc-expand-left-btn').getAttribute('title') === '展开话题列表', '展开话题列表钮 aria/title');
  assert.ok(view.el('zc-detail-refresh').querySelector('.zc-icon') !== null, '刷新钮带 refresh 图标');
  assert.ok(view.el('zc-comment-621').querySelector('.zc-msg-op').querySelector('.zc-icon') !== null, '引用回复钮带 quote 图标');
  /* 表情 picker：选项仅图标；点外／Esc 关闭 */
  const bar = view.q('.zc-op-card .zc-react-bar');
  const add = bar.querySelector('.zc-react-add');
  const picker = bar.querySelector('.zc-react-picker');
  view.click(add);
  assert.ok(picker.getAttribute('hidden') === null, '点添加钮展开');
  const opts = [...picker.querySelectorAll('.zc-react-pick-opt')];
  assert.ok(opts.length === 5 && opts.every((o) => o.textContent.trim() === '' && o.getAttribute('title') !== null), '选项仅图标（title 承担可访问名）');
  view.click('.zc-op-title');
  assert.ok(picker.getAttribute('hidden') !== null, '点外关闭');
  view.click(add);
  assert.ok(picker.getAttribute('hidden') === null, '再展开');
  view.el('zc-detail').fire('keydown', { key: 'Escape' });
  assert.ok(picker.getAttribute('hidden') !== null, 'Esc 关闭');
  /* document 级监听登记在 listeners：卸载恰摘两条 */
  const cnt = (type) => (view.doc.listeners[type] || []).length;
  const clickBefore = cnt('click');
  const keyBefore = cnt('keydown');
  const entry = view.zc.modules.find((m) => m.name === 'detail');
  entry.module.unmount();
  assert.equal(cnt('click'), clickBefore - 1, 'document click 监听随卸载摘除');
  assert.equal(cnt('keydown'), keyBefore - 1, 'document keydown 监听随卸载摘除');
});

test('P2 批：正文折叠钮带 chevron（收起朝上、展开朝下）；空正文 OP 落 noOpBody 而评论不落', async () => {
  const view = await boot({
    community_detail: { ok: true, topic: topic({ body: longBody, bodyLength: longBody.length }), links: links() },
  });
  await openDetail(view, 7);
  const toggle = view.el('zc-reading-toggle');
  assert.ok(toggle.querySelector('.zc-icon') !== null, '折叠钮带 chevron 图标');
  assert.ok(toggle.textContent.includes('展开全文'), '折叠态＝展开全文');
  view.click(toggle);
  assert.ok(toggle.textContent.includes('收起正文'), '展开后＝收起正文');
  assert.ok(toggle.querySelector('.zc-icon') !== null, '图标仍随文案重建在场');
  const noBody = await boot({ community_detail: { ok: true, topic: topic({ body: '' }), links: links() } });
  await openDetail(noBody, 7);
  assert.ok(noBody.el('zc-detail').textContent.includes('主楼暂无补充说明。'), '空正文 OP 落 noOpBody');
  const emptyCmt = await boot({
    community_comments: () => commentsPage([comment(641, { body: '' })], false),
  });
  await openDetail(emptyCmt, 7);
  await flush();
  assert.ok(emptyCmt.el('zc-comment-641') !== null, '空正文评论在场');
  assert.ok(emptyCmt.el('zc-comment-641').textContent.includes('主楼暂无补充说明。') === false, '评论正文不落 OP 占位');
});

test('C26 楼层时间用 createdAt（被编辑楼层显示原发布时间，updatedAt 不顶替）', async () => {
  const created = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const view = await boot({
    community_comments: () => commentsPage([comment(631, { createdAt: created, updatedAt: '2020-01-01T00:00:00Z' })], false),
  });
  await openDetail(view, 7);
  await flush();
  const floorNode = view.el('zc-comment-631').querySelector('.zc-floor-link, .zc-floor-time');
  assert.ok(floorNode !== null, '楼层链在场');
  assert.ok(floorNode.textContent.includes('分钟前'), '时间来自 createdAt（10 分钟前）');
  assert.ok(floorNode.textContent.includes('2020') === false, 'updatedAt 不顶替');
});

test('P2 批（en）：回到底部浮胶囊 Jump to bottom；加载卡与错误卡 en 词条', async () => {
  const view = await boot({}, { locale: 'en-US' });
  await openDetail(view, 7);
  await flush();
  const pill = view.el('zc-detail-jump');
  assert.ok(pill.textContent.includes('Jump to bottom'), 'en「Jump to bottom」');
  assert.equal(pill.getAttribute('aria-label'), 'Jump to the latest reply at the bottom', 'en aria 同步');
  const hang = hangTool();
  const enLoad = await boot({ community_detail: () => hang }, { locale: 'en-US' });
  enLoad.zc.select(7);
  await flush();
  const card = enLoad.el('zc-detail').querySelector('.zc-state-card-loading');
  assert.ok(card !== null && card.textContent.includes('Loading thread #7...'), 'en 加载卡标题');
  hang.resolve({ ok: false, error: 'rate_limited', kind: 'limited' });
  await flush();
  assert.ok(enLoad.el('zc-detail').textContent.includes('GitHub API rate limit reached'), 'en limited 错误标题');
});

test('评论排序分段：最新优先＝纯渲染顺序反转（数据车道不动、楼层号稳定），切回正序复原', async () => {
  const view = await boot();
  await openDetail(view, 7);
  await flush();
  const list = view.el('zc-detail-comments');
  const orderOf = () => [...list.querySelectorAll('.zc-comment')].map((n) => n.id);
  assert.deepEqual(orderOf(), ['zc-comment-777', 'zc-comment-778'], '缺省按楼层正序');
  const ascCalls = callsOf(view, 'community_comments').length;
  view.click('.zc-sort-btn[data-zc-order="desc"]');
  assert.deepEqual(orderOf(), ['zc-comment-778', 'zc-comment-777'], '最新优先＝渲染顺序反转');
  assert.equal(callsOf(view, 'community_comments').length, ascCalls, '排序纯渲染动作，零数据车道调用');
  assert.ok(view.q('.zc-sort-btn[data-zc-order="desc"]').getAttribute('aria-pressed') === 'true', '分段按下态');
  /* desc 下加载更多：新页评论插到最前（最新在先） */
  view.click('.zc-sort-btn[data-zc-order="asc"]');
  assert.deepEqual(orderOf(), ['zc-comment-777', 'zc-comment-778'], '切回正序复原');
  assert.ok(view.q('.zc-sort-btn[data-zc-order="asc"]').getAttribute('aria-pressed') === 'true', '正序按下态迁移');
});

test('回到底部浮胶囊：距底 >64px 显示、点击滚到底、≤64px 隐藏（零 z-index，sticky 定位）', async () => {
  const view = await boot();
  await openDetail(view, 7);
  const container = view.el('zc-detail');
  const pill = view.el('zc-detail-jump');
  assert.ok(pill !== null, '浮胶囊在场（详情滚动容器内）');
  container.setGeometry({ scrollHeight: 4000, clientHeight: 743 });
  container.scrollTop = 0;
  container.fire('scroll', {});
  assert.ok(pill.getAttribute('hidden') === null, '距底远＝显示');
  view.click(pill);
  assert.equal(container.scrollTop, 4000, '点击滚到末尾');
  container.fire('scroll', {});
  assert.ok(pill.getAttribute('hidden') !== null, '到底后隐藏');
});
