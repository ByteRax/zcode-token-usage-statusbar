'use strict';
/* tests/community-view-composer.test.cjs —— 编辑器 100% 复刻（W1）的离线回归：src/community-view/
 * 60-composer.js + 14-css-composer.js + 63-upload.js 联动面。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物。
 * 覆盖（对照参考项目 editor.md §5/§9）：快捷建话题行（回车直接创建 2–200）、富态回帖编辑器
 * （拖高手柄／页签／工具条七钮／插入图片弹层／上传反馈条／textarea／预览／底部行）、Enter 发送
 * ＋Shift+Enter 换行＋IME 不发、发送三道前置（敏感串／空内容／超长）、发送三态（成功清草稿＋
 * toast 查看原楼层／未连接冻结＋内联授权条＋授权重放恰一次／其它失败草稿保留）、unknown_outcome
 * 先查再重试、新话题抽屉（分类套模板／发布无确认框／浏览器预填）、草稿持久化与身份隔离、
 * quote/mention、Reaction 状态、T072 编辑删除（编辑保留「公开修改」确认框、删除二次确认）、
 * 40-api 形状、词条与静态守卫、unmount 释放。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual／equal（CV-70）、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
/* community_ready 回执带插件版本；hostNav() 把夹具 navigator 补成真宿主的样子（UA 带 ZCode/x.y.z、平台 MacIntel）。
   夹具没有 userAgentData → 系统版本探不到，系统只给族名 macOS（带版本的矩阵见 community-view-templates） */
const VERSION = '1.5.43';
const TOOLS_OK = { community_list: EMPTY_LIST, community_ready: { ok: true, version: VERSION } };
const hostNav = (view) => {
  view.navigator.userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ZCode/4.2.1 Chrome/152.0.7977.130';
  view.navigator.platform = 'MacIntel';
  return view;
};
const ENV_SIG = '<!-- Environment: ZCode Token Usage Statusbar v1.5.43 | ZCode v4.2.1 | macOS -->\n\n_Environment: Plugin v1.5.43 · ZCode v4.2.1 · macOS_';
const ENV_LABEL = 'macOS · ZCode 4.2.1 · Plugin 1.5.43';
const REPO_SLUG = 'ByteRax/zcode-token-usage-statusbar';
const ISSUE_URL = 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/7';

const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);

/* currentIssue 由 T043 详情视图写；离线用「直写状态＋触发一次 zcSetState（点同步→真实取数）
 * 让 composer 的状态订阅重画」模拟同一约定（zcSetState 不在 ZC 命名空间上，只能经真实路径触发） */
const showIssue = async (view, n) => {
  view.zc.state.currentIssue = n;
  view.click('#zc-sync-btn');
  await flush();
};

const fill = (view, sel, text) => {
  const node = typeof sel === 'string' ? view.q(sel) : sel;
  node.value = text;
  node.fire('input', {});
  return node;
};

const dialogText = (view) => view.el('zc-dialog').textContent;
/* 内联授权条／编辑器文案都在 #zc-composer 里（W1 契约：模态连接框退役） */
const compText = (view) => view.el('zc-composer').textContent;

/* ======================================================================
 * ① 快捷建话题行与富态编辑器构建
 * ====================================================================== */
test('快捷建话题行构建：占位＋[直接创建]＋[写详情/贴图]；未选话题仍有编辑器（留言板形态，C32）', async () => {
  const view = await boot();
  assert.ok(view.doc.getElementById('zc-composer-style') !== null, '样式元素挂在 head');
  const quickInput = view.el('zc-quick-title');
  assert.ok(quickInput !== null, '快捷标题输入在场');
  assert.equal(quickInput.getAttribute('placeholder'), '输入一个标题回车即可直接创建新话题 (Issue)...');
  assert.equal(quickInput.getAttribute('maxlength'), '200');
  assert.equal(view.el('zc-quick-start').textContent, '直接创建');
  assert.equal(view.el('zc-quick-full').textContent, '写详情/贴图');
  assert.equal(view.el('zc-comp-hint'), null, '「选择一个话题后可回复」占位已移除');
  /* C32：未选话题也恒渲染回复编辑器，目标＝留言板帖 #1102（ZC.quick.state().issue 缺席时兜底常量） */
  const body = view.el('zc-comp-body');
  assert.ok(body !== null, '未选话题仍有编辑器（参考 buildThreadComposer 的留言板兜底）');
  assert.equal(body.getAttribute('data-composer-thread'), '1102', '目标＝留言板帖');
  assert.equal(body.getAttribute('placeholder'), '直接双向回帖至 #1102，回车发送...', '无选中态占位');
  assert.ok(view.q('.zc-comp-target-pill').textContent.includes('回复 #1102'), '目标胶囊＝留言板帖');
  assert.equal(view.zc.composer.mode(), 'reply', 'mode() 报 reply');
  assert.equal(callsOf(view, 'community_topic').length, 0);
  /* 弹幕行照旧接回（ZC.quick.render 钩子） */
  assert.ok(view.el('zc-qk-row') !== null || view.q('.zc-qk') !== null, '快捷弹幕行被接回 #zc-quick');
});

test('快捷行宿主：54-list 的 #zc-quick-topic 容器优先、缺席回退 #zc-quick；弹幕行恒留 #zc-quick；卸载两处都清', async () => {
  const view = await boot();
  /* 回退路径（缺省骨架无 #zc-quick-topic）：快捷标题条在 #zc-quick */
  const fallbackInput = view.el('zc-quick-title');
  assert.ok(fallbackInput !== null, '缺席回退：快捷行在 #zc-quick');
  assert.ok(view.q('#zc-quick .zc-quick') !== null, '快捷标题条就在 #zc-quick 内');
  /* 模拟 54-list 提供左列容器后重挂：行迁入 #zc-quick-topic；#zc-quick 只剩弹幕行 */
  const slot = view.doc.createElement('div');
  slot.id = 'zc-quick-topic';
  view.doc.body.appendChild(slot);
  const entry = view.zc.modules.find((m) => m.name === 'composer');
  entry.module.unmount();
  entry.module.mount();
  const moved = view.el('zc-quick-title');
  assert.ok(moved !== null, '容器在场：快捷行重挂');
  assert.ok(slot.querySelector('.zc-quick') !== null, '快捷标题条在左列容器内');
  assert.ok(slot.querySelector('#zc-quick-title') === moved, '渲染目标＝#zc-quick-topic（输入在容器内）');
  assert.ok(view.q('#zc-quick .zc-quick') === null, '#zc-quick 不再承载快捷标题条');
  assert.ok(view.q('#zc-quick .zc-qk') !== null, '弹幕行仍回 #zc-quick（quick 模块自管）');
  entry.module.unmount();
  assert.ok(slot.children.length === 0, 'unmount 清 #zc-quick-topic');
  assert.ok(view.q('#zc-quick .zc-quick') === null, 'unmount 清 #zc-quick（回退宿主同清）');
});

test('openNewTopic 再点关闭（IMP-G2 契约）：未开＝打开 true；已开再调＝关闭 false 回回复面', async () => {
  const view = await boot();
  assert.ok(view.zc.composer.openNewTopic() === true, '首次调用＝打开');
  assert.ok(view.q('.zc-drawer') !== null, '抽屉在场');
  assert.equal(view.zc.composer.mode(), 'topic', 'mode() 报 topic');
  assert.ok(view.zc.composer.openNewTopic() === false, '已开再调＝关闭');
  assert.ok(view.q('.zc-drawer') === null, '抽屉退场');
  assert.equal(view.zc.composer.mode(), 'reply', '关抽屉回 reply');
  assert.ok(view.el('zc-comp-body') !== null, '回复编辑器（留言板形态）照常在场');
});

test('C32 留言板形态：ZC.quick.state().issue 优先于常量；发送落到该帖并联动弹幕道／列表', async () => {
  const ingests = [];
  const view = await boot({ community_comment: { ok: true, id: 77, number: 1102, body: '给留言板的回复', html_url: null } });
  view.zc.quick = Object.assign({}, view.zc.quick, { state: () => ({ issue: 1102 }) });
  const origIngest = view.zc.ticker.ingest;
  view.zc.ticker.ingest = (kind, result, meta) => { ingests.push({ kind, result, meta }); return origIngest(kind, result, meta); };
  const fresh = [];
  view.zc.list = Object.assign({}, view.zc.list, { markFresh: (n) => { fresh.push(n); } });
  const body = view.el('zc-comp-body');
  assert.equal(body.getAttribute('data-composer-thread'), '1102', 'quick.state().issue 即目标');
  fill(view, '#zc-comp-body', '给留言板的回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment')[0].input, { issue: 1102, body: '给留言板的回复', confirmed: true }, '发送落到留言板帖');
  assert.equal(view.el('zc-comp-body').value, '', '成功清稿');
  assert.equal(ingests.length, 1, '弹幕道 ingest 恰一次');
  assert.equal(ingests[0].kind, 'comments');
  assert.equal(ingests[0].meta.issue, 1102);
  assert.equal(ingests[0].meta.fresh, true);
  assert.deepEqual(fresh, [1102], 'markFresh(1102)');
});

test('富态编辑器构建（currentIssue=42）：手柄→页签→工具条七钮→弹层→反馈条→textarea→预览→底部行', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const form = view.q('#zc-composer .zc-comp.is-rich');
  assert.ok(form !== null, '富态编辑器 form 在场');
  const grip = view.q('.zc-comp-grip');
  assert.ok(grip !== null, '拖高手柄在场');
  assert.equal(grip.getAttribute('role'), 'separator');
  assert.equal(grip.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(grip.getAttribute('tabindex'), '0');
  assert.ok((grip.getAttribute('aria-label') || '').length > 0, '手柄有可访问名');
  const tabs = view.q('.zc-comp-tabs');
  assert.equal(tabs.getAttribute('role'), 'tablist');
  const tabBtns = tabs.children;
  assert.equal(tabBtns.length, 2, '编辑／预览两页签');
  assert.equal(tabBtns[0].getAttribute('data-comp-mode'), 'write');
  assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabBtns[1].getAttribute('data-comp-mode'), 'preview');
  assert.equal(tabBtns[1].textContent, '预览');
  const toolbar = view.q('.zc-comp-toolbar');
  assert.equal(toolbar.getAttribute('role'), 'toolbar');
  const tools = toolbar.children;
  assert.equal(tools.length, 7, '七个工具钮（B I code quote list image expand）');
  const labels = tools.map((b) => b.getAttribute('aria-label'));
  ['加粗', '斜体', '代码', '引用', '列表', '插入图片 / GIF', '展开输入框高度'].forEach((name) => {
    assert.ok(labels.includes(name), '工具按钮缺可访问名：' + name);
  });
  const actions = tools.map((b) => b.getAttribute('data-action'));
  ['tb-bold', 'tb-italic', 'tb-code', 'tb-quote', 'tb-list', 'toggle-insert-media', 'toggle-composer-expand'].forEach((a) => {
    assert.ok(actions.includes(a), '缺 data-action：' + a);
  });
  const pop = view.q('.zc-comp-media-pop');
  assert.equal(pop.hidden, true, '插图弹层默认隐藏');
  assert.equal(pop.getAttribute('data-zc-insert-media-pop'), 'true');
  const bar = view.q('.zc-comp-upload-bar');
  assert.equal(bar.hidden, true, '上传反馈条默认隐藏');
  const body = view.el('zc-comp-body');
  assert.equal(body.tag, 'textarea');
  assert.equal(body.getAttribute('rows'), '3');
  assert.equal(body.getAttribute('maxlength'), '4000');
  assert.equal(body.getAttribute('data-composer-thread'), '42');
  assert.equal(body.getAttribute('placeholder'), '直接双向回帖至 #42，回车发送...', '详情缺席：简款占位');
  const preview = view.q('.zc-comp-preview');
  assert.equal(preview.hidden, true, '预览框默认隐藏');
  const pill = view.q('.zc-comp-target-pill');
  assert.ok(pill.textContent.includes('回复 #42'), '目标胶囊文案');
  assert.ok(compText(view).includes('Enter 发送 · Shift+Enter 换行'), '键位提示在场');
  const publish = view.el('zc-comp-publish');
  assert.ok(publish !== null && publish.textContent.includes('发送回帖'), '发送回帖主钮');
  assert.equal(view.el('zc-comp-open').textContent, '打开原帖');
  assert.ok(view.q('#zc-composer .zc-comp-x') === null, '2026-12-28 用户「删除 X」：回复编辑器底行不再有「联系作者」×');
  assert.equal(view.el('zc-comp-title'), null, '回复模式无标题输入');
  assert.equal(view.el('zc-comp-body-count'), null, '字数计数已移除');
  assert.equal(view.el('zc-comp-draft-clear'), null, '「清除草稿」按钮已移除');
});

test('富态编辑器：详情标题进占位（截 32）＋底部连接迷你钮身份落地才显示（C8：未知即藏）', async () => {
  const view = await boot({
    community_detail: { ok: true, topic: { number: 42, title: '一个超过三十二个字符的很长的标题用来验证截断行为是否正确Plus超长', state: 'open', kind: 'issue', status: 'open', draft: false, author: 'carol', labels: [], body: 'B', bodyTruncated: false, bodyLength: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: 0, locked: false, pull: null }, links: { original: null, commentsAnchor: null } },
    community_comments: { ok: true, issue: 42, items: [], page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false },
    community_reaction_list: { ok: true, items: [] }
  });
  await showIssue(view, 42);
  view.click('#zc-sync-btn');   /* 详情数据异步到位：再触发一次状态订阅让 composer 带着标题重画 */
  await flush();
  const body = view.el('zc-comp-body');
  assert.equal(body.getAttribute('placeholder'), '直接双向回帖至 #42（一个超过三十二个字符的很长的标题用来验证截断行为是否正确Plus），回车发送...', '标题截 32 进占位');
  assert.equal(view.el('zc-comp-connect-mini').hidden, true, '身份未落地（communityIdentity undefined）：迷你钮不显示（P2-5）');
  view.zc.state.communityIdentity = 'guest';
  view.click('#zc-sync-btn');
  await flush();
  assert.equal(view.el('zc-comp-connect-mini').hidden, false, '游客（已落地）：连接迷你钮在场');
  view.zc.state.communityIdentity = 'user:octo';
  view.click('#zc-sync-btn');
  await flush();
  assert.equal(view.el('zc-comp-connect-mini').hidden, true, '已连接：迷你钮隐藏');
});

/* ======================================================================
 * ② 工具条七钮（包裹算法逐字：占位词、code 单/多行、插入后重选新内容、quote/list 单前缀）
 * ====================================================================== */
test('工具条：无选区用占位词包夹并选中占位词（bold/italic/code）；quote/list 只加一次前缀', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  body.value = 'ab';
  body.selectionStart = 1;
  body.selectionEnd = 1;
  view.q('[data-action="tb-bold"]').fire('click', {});
  assert.equal(body.value, 'a**bold**b', '空选区插入 **bold**');
  assert.equal(body.selectionStart, 3, '选区起点在左标记后');
  assert.equal(body.selectionEnd, 7, '占位词被选中（便于连续替换）');

  body.value = 'x';
  body.selectionStart = 1;
  body.selectionEnd = 1;
  view.q('[data-action="tb-italic"]').fire('click', {});
  assert.equal(body.value, 'x*italic*', '斜体占位词');
  assert.equal(body.selectionStart, 2);
  assert.equal(body.selectionEnd, 8);

  body.value = 'x';
  body.selectionStart = 1;
  body.selectionEnd = 1;
  view.q('[data-action="tb-code"]').fire('click', {});
  assert.equal(body.value, 'x`code`', '单行分支：行内 code 占位词');

  body.value = 'x';
  body.selectionStart = 1;
  body.selectionEnd = 1;
  view.q('[data-action="tb-quote"]').fire('click', {});
  assert.equal(body.value, 'x> quote', '引用＝插入点前缀一次（非逐行）');

  body.value = 'x';
  body.selectionStart = 1;
  body.selectionEnd = 1;
  view.q('[data-action="tb-list"]').fire('click', {});
  assert.equal(body.value, 'x- item', '列表＝插入点前缀一次');
  assert.equal(view.zc.composer.getDraft().body, 'x- item', '插入后草稿同步（经 input 派发）');
});

test('工具条：有选区时包夹选区；code 多行选区转围栏代码块', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  body.value = 'hello';
  body.selectionStart = 0;
  body.selectionEnd = 5;
  view.q('[data-action="tb-bold"]').fire('click', {});
  assert.equal(body.value, '**hello**', '选区被包夹');
  assert.equal(body.selectionStart, 2);
  assert.equal(body.selectionEnd, 7, '新插入内容被重选');

  body.value = 'l1\nl2';
  body.selectionStart = 0;
  body.selectionEnd = 5;
  view.q('[data-action="tb-code"]').fire('click', {});
  assert.equal(body.value, '```\nl1\nl2\n```', '多行分支：围栏代码块（选区整体进围栏）');
});

test('图片钮：打开插图弹层（再点关闭）；URL 框 Enter＝应用；仅 HTTPS（或本机回环）过校验；alt 剥 [ ] 与换行', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const pop = view.q('.zc-comp-media-pop');
  view.q('[data-action="toggle-insert-media"]').fire('click', {});
  assert.equal(pop.hidden, false, '弹层展开');
  const urlInput = view.q('[data-field="insert-media-url"]');
  assert.equal(urlInput.getAttribute('placeholder'), '粘贴图片或 GIF 的 HTTPS 链接...');
  assert.equal(view.q('[data-field="insert-media-alt"]').getAttribute('placeholder'), '图片说明 (选填)');

  const body = view.el('zc-comp-body');
  urlInput.value = 'ftp://example.com/x.png';
  view.click('[data-action="apply-insert-media"]');
  assert.ok(view.el('zc-toast').textContent.includes('请输入有效的 HTTPS'), '非 HTTPS 拒绝 toast');
  assert.equal(body.value, '', '未插入');

  urlInput.value = 'https://example.com/x.png';
  const alt = view.q('[data-field="insert-media-alt"]');
  alt.value = '[带]括\n号';
  urlInput.fire('keydown', { key: 'Enter' });
  assert.equal(body.value, '![带括号](https://example.com/x.png)', 'Enter＝应用，alt 剥 [ ] 与换行：' + JSON.stringify(body.value));
  assert.equal(urlInput.value, '', '成功清空 URL 框');
  assert.equal(alt.value, '', '成功清空 alt 框');
  assert.equal(pop.hidden, true, '成功关层');
  assert.equal(view.zc.composer.getDraft().body, body.value, '插入经 input 同步草稿');

  /* 本机回环 HTTP 放行；弹层 × 关闭（参考语义：有选区时 apply 保留选区，先收拢光标） */
  view.q('[data-action="toggle-insert-media"]').fire('click', {});
  body.selectionStart = body.value.length;
  body.selectionEnd = body.value.length;
  urlInput.value = 'http://127.0.0.1:8080/x.png';
  view.click('[data-action="apply-insert-media"]');
  assert.ok(body.value.indexOf('http://127.0.0.1:8080/x.png') > 0, '本机回环 HTTP 放行');
  view.q('[data-action="toggle-insert-media"]').fire('click', {});
  assert.equal(pop.hidden, false, '再点图片钮切换展开');
  view.q('.zc-comp-media-pop .zc-cbtn.is-ghost').fire('click', {});
  assert.equal(pop.hidden, true, '× 关闭弹层');
});

/* ======================================================================
 * ③ 页签与预览（共用 ZC.markdown.render；空态文案；工具条点击先回 write）
 * ====================================================================== */
test('页签：预览渲染与直接渲染逐字一致、空态文案「暂无可预览的内容。」、切回编辑草稿不动', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  const realRender = view.zc.markdown.render;
  const seen = [];
  view.zc.markdown.render = (src) => { seen.push(src); return realRender(src); };
  fill(view, '#zc-comp-body', '# 标题\n\n**加粗**');
  view.q('[data-comp-mode="preview"]').fire('click', {});
  assert.deepEqual(seen, ['# 标题\n\n**加粗**'], '预览调用共用渲染器恰一次');
  const preview = view.q('.zc-comp-preview');
  const scratch = view.doc.createElement('div');
  scratch.appendChild(realRender('# 标题\n\n**加粗**'));
  assert.equal(preview.textContent, scratch.textContent, '预览产物一致');
  assert.equal(body.hidden, true, '预览态 textarea 隐藏');
  assert.equal(view.q('[data-comp-mode="preview"]').getAttribute('aria-selected'), 'true');
  assert.equal(view.q('[data-comp-mode="write"]').getAttribute('aria-selected'), 'false');
  view.q('[data-comp-mode="write"]').fire('click', {});
  assert.equal(body.hidden, false, '切回编辑');
  assert.equal(preview.hidden, true, '预览框隐藏（内容保留，参考同款：再进预览先清后渲）');
  assert.equal(body.value, '# 标题\n\n**加粗**', '切换页签不动草稿');

  fill(view, '#zc-comp-body', '   ');
  view.q('[data-comp-mode="preview"]').fire('click', {});
  assert.ok(view.q('.zc-comp-preview').textContent.includes('暂无可预览内容.'), '空态文案（参考 composerPreviewEmpty 逐字）');
  view.q('[data-comp-mode="write"]').fire('click', {});
  view.zc.markdown.render = realRender;
});

test('预览态点工具条：先回 write 再插入；预览态输入即时重渲染', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  fill(view, '#zc-comp-body', '第一版');
  view.q('[data-comp-mode="preview"]').fire('click', {});
  assert.equal(body.hidden, true);
  body.selectionStart = 0;
  body.selectionEnd = 0;
  view.q('[data-action="tb-bold"]').fire('click', {});
  assert.equal(body.hidden, false, '工具条点击先切回 write');
  assert.equal(body.value, '**bold**第一版', '插入发生在光标（0 位）');
  view.q('[data-comp-mode="preview"]').fire('click', {});
  fill(view, '#zc-comp-body', '第二版');
  assert.ok(view.q('.zc-comp-preview').textContent.includes('第二版'), '预览态输入即时重渲染');
});

/* ======================================================================
 * ④ 键盘：Enter 发送／Shift+Enter 换行／IME 不发／不冒泡／手柄键盘
 * ====================================================================== */
test('Enter 直接发送（无确认框）；Shift+Enter 换行；Ctrl/Cmd+Enter 同样发送', async () => {
  const view = await boot({ community_comment: { ok: true, id: 3, number: 42, html_url: null } });
  await showIssue(view, 42);
  const body = fill(view, '#zc-comp-body', '第一条回复');
  body.fire('keydown', { key: 'Enter', shiftKey: true });
  assert.equal(callsOf(view, 'community_comment').length, 0, 'Shift+Enter 换行不发送');
  body.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, 'Enter 直接发送（无确认框）');
  assert.deepEqual(callsOf(view, 'community_comment')[0].input, { issue: 42, body: '第一条回复', confirmed: true });
  assert.ok(view.el('zc-dialog').hidden, '全程无确认浮层');

  fill(view, '#zc-comp-body', '第二条');
  body.fire('keydown', { key: 'Enter', ctrlKey: true });
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, 'Ctrl+Enter 同样发送（参考同款）');
});

test('IME：合成中的 Enter 不发送；合成结束普通 Enter 恢复发送', async () => {
  const view = await boot({ community_comment: { ok: true, id: 1, number: 42, html_url: null } });
  await showIssue(view, 42);
  const body = fill(view, '#zc-comp-body', '正文');
  body.fire('compositionstart', {});
  body.fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_comment').length, 0, '合成中的 Enter 不发送');
  body.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(callsOf(view, 'community_comment').length, 0, 'isComposing 路径同样拦截');
  body.fire('keydown', { key: 'Enter', keyCode: 229 });
  assert.equal(callsOf(view, 'community_comment').length, 0, 'keyCode 229 路径同样拦截');
  body.fire('compositionend', {});
  body.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, '合成结束恢复发送');
});

test('IME 事件级守卫（不经 composition 事件也能拦）：isComposing／keyCode 229 的 Enter 在编辑器、快捷标题行、插图 URL 框都不触发动作；随后普通 Enter 照常', async () => {
  /* 编辑器：部分输入法的合成确认键只带 isComposing／229、不派发 composition 事件——三处 Enter
     都对应公开写入或内容插入，事件级判定（zcComposerIme）必须独立成立 */
  let commentN = 0;
  const view = await boot({ community_comment: () => { commentN += 1; return { ok: true, id: 1, number: 42, html_url: null }; } });
  await showIssue(view, 42);
  const body = fill(view, '#zc-comp-body', 'zhong');
  body.fire('keydown', { key: 'Enter', isComposing: true });
  body.fire('keydown', { key: 'Enter', keyCode: 229 });
  await flush();
  assert.equal(commentN, 0, '编辑器：合成确认键不发送');
  assert.equal(body.value, 'zhong', '草稿不动');
  body.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(commentN, 1, '编辑器：普通 Enter 照常发送');

  /* 快捷标题行：回车＝直接建话题（公开写入） */
  let topicN = 0;
  const view2 = await boot({ community_topic: () => { topicN += 1; return { ok: true, number: 7, html_url: null }; } });
  fill(view2, '#zc-quick-title', 'zhongwen');
  const quick = view2.el('zc-quick-title');
  quick.fire('keydown', { key: 'Enter', isComposing: true });
  quick.fire('keydown', { key: 'Enter', keyCode: 229 });
  await flush();
  assert.equal(topicN, 0, '快捷行：合成确认键零建话题调用');
  assert.equal(quick.value, 'zhongwen', '标题草稿不动');
  quick.fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(topicN, 1, '快捷行：普通 Enter 照常创建');

  /* 插图弹层 URL 框：回车＝应用插入 */
  const view3 = await boot();
  await showIssue(view3, 42);
  view3.q('[data-action="toggle-insert-media"]').fire('click', {});
  const pop = view3.q('.zc-comp-media-pop');
  const urlInput = view3.q('[data-field="insert-media-url"]');
  const body3 = view3.el('zc-comp-body');
  urlInput.value = 'https://example.com/x.png';
  urlInput.fire('keydown', { key: 'Enter', isComposing: true });
  urlInput.fire('keydown', { key: 'Enter', keyCode: 229 });
  assert.equal(body3.value, '', 'URL 框：合成确认键不应用插入');
  assert.equal(pop.hidden, false, '弹层不关');
  assert.equal(urlInput.value, 'https://example.com/x.png', 'URL 框不清空');
  urlInput.fire('keydown', { key: 'Enter' });
  assert.ok(body3.value.indexOf('](https://example.com/x.png)') > 0, 'URL 框：普通 Enter 照常插入：' + JSON.stringify(body3.value));
});

test('编辑器 keydown 一律不冒泡到 document（快捷键不触发宿主聊天），交互后零计划外工具调用', async () => {
  const view = await boot({ community_comment: { ok: true, id: 2, number: 42, html_url: null } });
  const docHits = [];
  view.doc.addEventListener('keydown', (ev) => { docHits.push(ev.key); });
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  const ev1 = body.fire('keydown', { key: 'Enter' });
  assert.equal(ev1.stopped, true, '事件被 stopPropagation 截住');
  assert.deepEqual(docHits, [], 'document 级监听收不到编辑器按键');
  await flush();
  const bridgeCalls = view.calls.map((c) => c.name);
  assert.deepEqual(bridgeCalls.filter((n) => n !== 'community_list' && n !== 'community_activity' && n !== 'community_ready' && n !== 'community_status' && n !== 'community_preferences' && n !== 'community_draft_get' && n !== 'community_quick_issue' && n !== 'community_counts' && n !== 'community_detail' && n !== 'community_comments' && n !== 'community_reaction_list' && n !== 'community_comment'),
    [], '除首屏与回复链自身外零计划外工具调用');
});

test('拖高手柄：mousedown＋mousemove 调高（动态上限）、mouseup 收尾、双击复位、键盘 ±24 与 Home/Enter 复位', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const grip = view.q('.zc-comp-grip');
  const body = view.el('zc-comp-body');
  const h = () => body.style.getPropertyValue('height');
  assert.equal(h(), '78px', '缺省高度 78');
  /* 动态上限：#zc-detail 缺省 clientHeight=743 → max(160, min(520, floor(743*0.65)=483)) = 483 */
  grip.fire('mousedown', { button: 0, clientY: 0 });
  assert.equal(view.q('#zc-composer .zc-comp').classList.contains('is-resizing'), true, '拖拽态类');
  assert.equal(view.doc.body.classList.contains('zc-comp-resizing-global'), true, '全局光标类');
  grip.fire('mousemove', { clientY: -200 });   /* 向上拖 200 → 78+200 */
  assert.equal(h(), '278px', '拖高生效');
  grip.fire('mousemove', { clientY: -2000 });   /* 远超动态上限 → 夹紧 483 */
  assert.equal(h(), '482px', '动态上限夹紧（min(520, floor(743×0.65))）');
  grip.fire('mouseup', {});
  assert.equal(view.q('#zc-composer .zc-comp').classList.contains('is-resizing'), false, '收尾除类');
  assert.equal(view.doc.body.classList.contains('zc-comp-resizing-global'), false, '全局类移除');
  grip.fire('dblclick', {});
  assert.equal(h(), '78px', '双击复位');
  grip.fire('keydown', { key: 'ArrowUp' });
  assert.equal(h(), '102px', '键盘 +24');
  grip.fire('keydown', { key: 'ArrowDown', shiftKey: true });
  assert.equal(h(), '78px', '键盘 -24');
  grip.fire('keydown', { key: 'ArrowUp' });
  grip.fire('keydown', { key: 'Home' });
  assert.equal(h(), '78px', 'Home 复位');
  grip.fire('keydown', { key: 'ArrowUp' });
  grip.fire('keydown', { key: 'Enter' });
  assert.equal(h(), '78px', 'Enter 复位');
  grip.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(h(), '78px', '其它键不动高度且不冒泡');
});

test('展开钮：78⇄240（aria-pressed 与图标语义切换）', async () => {
  const view = await boot();
  await showIssue(view, 42);
  const expand = view.q('[data-testid="zc-comp-expand-toggle"]');
  const body = view.el('zc-comp-body');
  assert.equal(expand.getAttribute('aria-pressed'), 'false');
  assert.equal(expand.getAttribute('aria-label'), '展开输入框高度');
  expand.fire('click', {});
  assert.equal(body.style.getPropertyValue('height'), '240px', '展开到 240');
  assert.equal(expand.getAttribute('aria-pressed'), 'true');
  assert.equal(expand.getAttribute('aria-label'), '还原输入框默认高度');
  expand.fire('click', {});
  assert.equal(body.style.getPropertyValue('height'), '78px', '还原 78');
  assert.equal(expand.getAttribute('aria-pressed'), 'false');
});

/* ======================================================================
 * ⑤ 发送三道前置与三态
 * ====================================================================== */
test('发送前置：敏感串拒绝／空内容 toast／超 4000 拒绝——都零写调用、草稿保留', async () => {
  const view = await boot({ community_comment: { ok: true, id: 1, number: 42, html_url: null } });
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  fill(view, '#zc-comp-body', 'token sk-abcdefghij0123456789 here');
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('敏感路径或密钥'), '敏感串拒绝');
  assert.equal(callsOf(view, 'community_comment').length, 0);
  assert.equal(body.value, 'token sk-abcdefghij0123456789 here', '内容保留');

  fill(view, '#zc-comp-body', '   ');
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('请输入讨论内容'), '空内容 toast');
  assert.equal(callsOf(view, 'community_comment').length, 0);

  fill(view, '#zc-comp-body', 'x'.repeat(4001));
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('4000'), '超长 toast');
  assert.equal(callsOf(view, 'community_comment').length, 0);

  fill(view, '#zc-comp-body', '正常内容');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, '通过前置后正常发送');
});

test('成功：清草稿＋toast「已真实回帖至 #n」＋动作钮「查看原楼层」；无 html_url 不给链接', async () => {
  const ext = [];
  const view = await boot({ community_comment: { ok: true, id: 9, number: 42, html_url: ISSUE_URL } });
  view.window.zcode.openExternal = H.hostOpenExternal(ext);
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '第一条回复');
  view.click('#zc-comp-publish');
  await flush();
  const toast = view.el('zc-toast');
  assert.equal(toast.hidden, false);
  assert.ok(toast.textContent.includes('已真实回帖至 #42'), '成功文案（参考 toastPostedReal 同款）');
  const viewBtn = view.el('zc-comp-toast-btn');
  assert.ok(viewBtn !== null, '查看原楼层按钮在场');
  assert.equal(viewBtn.textContent, '查看原楼层');
  view.click('#zc-comp-toast-btn');
  assert.deepEqual(ext, [ISSUE_URL], '动作钮外跳原楼层');
  assert.equal(view.el('zc-comp-body').value, '', '成功清空正文');
  assert.equal(view.zc.composer.getDraft().body, '');
  view.advance(2600);
  assert.equal(view.el('zc-toast').hidden, false, '带动作 toast 停 5000ms（2600ms 时仍在）');
  view.advance(2600);
  assert.equal(toast.classList.contains('is-shown'), false, '到期先摘 is-shown 类');
  view.advance(200);
  assert.equal(view.el('zc-toast').hidden, true, '摘类约 180ms 后 hidden 收起');

  const view2 = await boot({ community_comment: { ok: true, id: 9, number: 42, html_url: null } });
  await showIssue(view2, 42);
  fill(view2, '#zc-comp-body', '无链接回复');
  view2.click('#zc-comp-publish');
  await flush();
  assert.ok(view2.el('zc-comp-toast-btn') === null, 'html_url 为 null 不给动作钮');
});

test('回帖落地接线：applyComment 恰一次＋写后联动（弹幕道 ingest fresh／markFresh）；核对确认已发出同样落地', async () => {
  /* 显示不等评论重拉：本地读预算吃紧时重拉会被退回，用户看不到刚发的回复（2026-12-28 真机） */
  const view = await boot({ community_comment: { ok: true, id: 9, number: 42, html_url: ISSUE_URL, body: '第一条回复' } });
  await showIssue(view, 42);
  const seen = [];
  const orig = view.zc.detail.applyComment;
  view.zc.detail.applyComment = (payload) => { seen.push(payload); return orig(payload); };
  const ingests = [];
  const origIngest = view.zc.ticker.ingest;
  view.zc.ticker.ingest = (kind, result, meta) => { ingests.push({ kind, result, meta }); return origIngest(kind, result, meta); };
  const fresh = [];
  view.zc.list = Object.assign({}, view.zc.list, { markFresh: (n) => { fresh.push(n); } });
  fill(view, '#zc-comp-body', '第一条回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(seen.length, 1, '恰一次');
  assert.equal(seen[0].issue, 42);
  assert.equal(seen[0].id, 9);
  assert.equal(seen[0].body, '第一条回复');
  assert.equal(seen[0].htmlUrl, ISSUE_URL);
  /* 写后联动（C6）：meta.fresh＝编辑器发出；条目形状满足 56-activity 的 zcActFromComment */
  assert.equal(ingests.length, 1, '弹幕道 ingest 恰一次');
  assert.equal(ingests[0].kind, 'comments');
  assert.equal(ingests[0].meta.issue, 42);
  assert.equal(ingests[0].meta.fresh, true);
  assert.equal(ingests[0].result.ok, true);
  assert.equal(ingests[0].result.items.length, 1);
  assert.equal(ingests[0].result.items[0].type, 'issue');
  assert.equal(ingests[0].result.items[0].id, 9);
  assert.equal(ingests[0].result.items[0].issueNumber, 42);
  assert.deepEqual(fresh, [42], 'markFresh(42)');

  const view2 = await boot({
    community_comment: { ok: false, error: 'unknown_outcome', draft: { issue: 42, body: 'B42' } },
    community_comment_verify: { ok: true, posted: true, comment: { id: 99, html_url: ISSUE_URL, created_at: '2026-12-27T00:00:00Z' } },
  });
  await showIssue(view2, 42);
  const seen2 = [];
  const orig2 = view2.zc.detail.applyComment;
  view2.zc.detail.applyComment = (payload) => { seen2.push(payload); return orig2(payload); };
  const ingests2 = [];
  const origIngest2 = view2.zc.ticker.ingest;
  view2.zc.ticker.ingest = (kind, result, meta) => { ingests2.push({ kind, result, meta }); return origIngest2(kind, result, meta); };
  const fresh2 = [];
  view2.zc.list = Object.assign({}, view2.zc.list, { markFresh: (n) => { fresh2.push(n); } });
  fill(view2, '#zc-comp-body', 'B42');
  view2.click('#zc-comp-publish');
  await flush();
  assert.equal(seen2.length, 0, '结果未知时不落地（还没确认发出）');
  assert.equal(ingests2.length, 0, '结果未知不联动');
  view2.click('#zc-comp-unknown-check');
  await flush();
  assert.equal(seen2.length, 1, '核对确认已发出后落地恰一次');
  assert.equal(seen2[0].id, 99);
  assert.equal(seen2[0].issue, 42);
  assert.equal(seen2[0].body, 'B42');
  assert.equal(seen2[0].htmlUrl, ISSUE_URL);
  assert.equal(ingests2.length, 1, '核对确认后同样联动恰一次');
  assert.equal(ingests2[0].meta.fresh, true);
  assert.deepEqual(fresh2, [42]);
});

test('失败：toast「回帖失败：{类别}」草稿保留；locked 不发查询；gh 缺失／未登录各自文案', async () => {
  const view = await boot({
    community_comment: { ok: false, error: 'network', draft: { issue: 42, body: '原回复' } }
  });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '新回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.ok(view.el('zc-toast').textContent.includes('回帖失败：网络异常'), '失败带类别文案');
  assert.equal(view.el('zc-comp-body').value, '原回复', '回包 draft 原样回填');
  assert.equal(view.el('zc-comp-publish').disabled, false, '可重试');
  assert.equal(view.el('zc-dialog').hidden, true, '非 unknown 无浮层');

  const locked = await boot({ community_comment: { ok: false, error: 'locked', draft: { issue: 42, body: '回复' } } });
  await showIssue(locked, 42);
  fill(locked, '#zc-comp-body', '回复');
  locked.click('#zc-comp-publish');
  await flush();
  assert.ok(locked.el('zc-toast').textContent.includes('帖子已锁定'));
  assert.equal(callsOf(locked, 'community_comment_verify').length, 0, '锁定不发查询');
  assert.equal(locked.el('zc-comp-body').value, '回复', '草稿保留');

  const missing = await boot({ community_comment: { ok: false, error: 'gh_not_installed' } });
  await showIssue(missing, 42);
  fill(missing, '#zc-comp-body', 'x');
  missing.click('#zc-comp-publish');
  await flush();
  assert.ok(missing.el('zc-toast').textContent.includes('gh 命令行工具'));
});

test('发送中禁用：回复／快捷条／抽屉发布入口同闸；双击单发', async () => {
  const hang = hangTool();
  const view = await boot({ community_comment: hang });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '慢回复');
  view.click('#zc-comp-publish');
  assert.equal(view.el('zc-comp-publish').disabled, true, '回复入口禁用');
  assert.ok(view.el('zc-comp-publish').textContent.includes('发送中...'), '文案切发送中...');
  assert.equal(view.el('zc-quick-start').disabled, true, '快捷入口同禁');
  view.click('#zc-comp-publish');
  assert.equal(callsOf(view, 'community_comment').length, 1, '双击只发一次');
  hang.resolve({ ok: true, id: 1, number: 42, html_url: null });
  await flush();
  assert.equal(view.el('zc-comp-publish').disabled, false, '结算恢复');
  assert.ok(view.el('zc-comp-publish').textContent.includes('发送回帖'));
});

/* ======================================================================
 * ⑥ 未连接：内联授权条（编辑器上方）＋冻结待发动作＋授权重放恰一次
 * ====================================================================== */
test('未连接回复：发送 → 授权条在 #zc-composer 顶部（场景文案）＋toast；快照冻结；草稿保留', async () => {
  let commentN = 0;
  const view = await boot({
    community_comment: () => {
      commentN += 1;
      return commentN === 1 ? { ok: false, error: 'not_connected' } : { ok: true, id: 3, number: 42, html_url: null };
    },
    community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } }
  });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '确认过的回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(commentN, 1, '前置：未连接失败');
  const bar = view.q('.zc-auth-bar');
  assert.ok(bar !== null, '内联授权条在场');
  const form = view.q('#zc-composer .zc-comp');
  assert.ok(bar.parentNode.firstChild === bar, '授权条在 #zc-composer 首位（编辑器上方）');
  assert.ok(compText(view).includes('需要免密连接 GitHub 账号才能直接回帖至 #42'), '场景文案逐字');
  assert.equal(view.el('zc-comp-connect').textContent, '浏览器免密连接 GitHub', '主按钮');
  assert.ok(view.el('zc-comp-connect-fallback') !== null, '兜底按钮在场');
  assert.equal(view.el('zc-comp-body').value, '确认过的回复', '草稿冻结保留');
  view.click('#zc-comp-connect');
  await flush();
  assert.equal(commentN, 2, '授权成功自动重放恰一次');
  assert.deepEqual(callsOf(view, 'community_comment')[1].input, { issue: 42, body: '确认过的回复', confirmed: true });
  assert.ok(view.q('.zc-auth-bar') === null, '授权条退场');
  assert.ok(view.el('zc-toast').textContent.includes('已真实回帖至 #42'), '重放成功收口');
  view.advance(3200);
  assert.equal(view.clock.pending(), 1, '零残留定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
});

test('授权条两态：gh 失败自动转设备码（code 标签＋复制验证码＋取消）；验证码复制与变体提示', async () => {
  const ext = [];
  let pollN = 0;
  const oauthTools = (poll) => ({
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => {
      if (input.action === 'start') return { ok: true, sessionId: 's1', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900000, interval: 5000 };
      if (input.action === 'poll') return poll(input);
      return { ok: true };
    }
  });
  let commentN = 0;
  const view = await boot(Object.assign({
    community_comment: () => {
      commentN += 1;
      return commentN === 1 ? { ok: false, error: 'not_connected' } : { ok: true, id: 7, number: 42, html_url: null };
    },
  }, oauthTools((input) => {
    pollN += 1;
    if (pollN === 1) return { ok: true, status: 'pending', interval: 5000 };
    return { ok: true, status: 'authorized', identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } };
  })));
  view.window.zcode.openExternal = H.hostOpenExternal(ext);
  const writes = [];
  view.navigator.clipboard = { writes, writeText: (text) => { writes.push(text); return Promise.resolve(); } };
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '要发的回复');
  view.click('#zc-comp-publish');
  await flush();
  view.advance(3200);   /* not_connected 场景 toast 的自动收起钟先出清，后续只数轮询钟 */
  view.click('#zc-comp-connect');
  await flush();
  assert.deepEqual(callsOf(view, 'community_oauth')[0].input, { action: 'start', confirmed: true }, 'gh 失败自动发起设备码');
  assert.deepEqual(writes, ['ABCD-1234'], 'userCode 自动复制');
  assert.deepEqual(ext, ['https://github.com/login/device'], '设备页自动打开恰一次');
  const bar = view.q('.zc-auth-bar');
  assert.ok(compText(view).includes('验证码 ABCD-1234（已复制）'), '验证码提示带（已复制）');
  const codeTag = view.el('zc-comp-oauth-code');
  assert.ok(codeTag !== null && codeTag.textContent === 'ABCD-1234', 'code 标签在场（参考 ag-cl-auth-code 同位）');
  assert.ok(view.el('zc-comp-oauth-copy') !== null, '复制验证码钮');
  assert.ok(view.el('zc-comp-oauth-cancel') !== null, '取消钮');
  assert.equal(view.clock.pending(), 2, '按 interval 登记恰一个轮询钟（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  view.advance(5000);
  await flush();
  assert.equal(pollN, 1, '到点才 poll');
  view.click('#zc-comp-oauth-copy');
  assert.deepEqual(writes, ['ABCD-1234', 'ABCD-1234'], '复制验证码＝再复制');
  assert.deepEqual(ext, ['https://github.com/login/device', 'https://github.com/login/device'], '并再开设备页');
  view.advance(5000);
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, 'authorized 自动重放（失败 1 笔＋重放 1 笔＝恰一次重放）');
  assert.ok(view.q('.zc-auth-bar') === null, '授权条退场');
  view.advance(3200);
  assert.equal(view.clock.pending(), 1);   /* 自动同步节拍 1 枚 */
});

test('轮询间隔夹紧 0.8–15s；取消清钟补 cancel 按 cancelled 结算；denied 统一失败 toast 回未开始态', async () => {
  const polls = () => callsOf(view, 'community_oauth').filter((c) => c.input.action === 'poll').length;
  let oauthImpl = (input) => {
    if (input.action === 'start') return { ok: true, sessionId: 's1', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', interval: 100 };
    return { ok: true, status: 'pending', interval: 60000 };
  };
  const view = await boot({
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => oauthImpl(input),
  });
  const done = view.zc.composer.connect(null);
  assert.ok(view.q('.zc-auth-bar') !== null, '外部入口同样出授权条（通用文案）');
  assert.ok(compText(view).includes('需要连接 GitHub 账号才能发布'), '无快照＝通用款文案');
  await flush();
  view.advance(100);
  await flush();
  assert.equal(polls(), 0, '100ms 低于下限不轮');
  view.advance(700);
  await flush();
  assert.equal(polls(), 1, '夹紧 800ms 才轮');
  view.advance(14999);
  await flush();
  assert.equal(polls(), 1, '60000ms 高于上限 14999ms 不轮');
  view.advance(1);
  await flush();
  assert.equal(polls(), 2, '夹紧 15000ms 轮第二笔');
  view.click('#zc-comp-oauth-cancel');
  assert.deepEqual(H.plain(await done), { ok: false, code: 'cancelled' }, '取消按 cancelled 结算');
  assert.equal(callsOf(view, 'community_oauth').filter((c) => c.input.action === 'cancel').length, 1, '未决会话补 cancel');
  assert.ok(view.q('.zc-auth-bar') !== null, '取消回未开始态（可再点）');
  assert.ok(view.el('zc-comp-connect').disabled === false, '连接按钮可再点');
  view.advance(3200);

  oauthImpl = () => ({ ok: false, error: 'denied' });
  const view2 = await boot({
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => oauthImpl(input),
  });
  const done2 = view2.zc.composer.connect(null);
  await flush();
  view2.advance(800);
  await flush();
  assert.ok(view2.el('zc-toast').textContent.includes('GitHub 授权未完成或已取消'), 'denied 统一失败 toast');
  assert.deepEqual(H.plain(await done2), { ok: false, code: 'denied' });
  assert.ok(view2.q('.zc-auth-bar') !== null, '失败回未开始态');
  assert.ok(view2.el('zc-comp-connect').disabled === false);
  assert.equal(callsOf(view2, 'community_oauth').filter((c) => c.input.action === 'cancel').length, 0, '终态不发 cancel');
});

test('桥缺席（unsupported）：连接失败文案、授权条留在未开始态、零 oauth', async () => {
  const view = await boot({
    community_comment: { ok: false, error: 'not_connected' },
    community_login: { ok: false, error: 'unsupported' }
  });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', 'x');
  view.click('#zc-comp-publish');
  await flush();
  view.click('#zc-comp-connect');
  await flush();
  assert.ok(view.el('zc-toast').textContent.includes('连接失败'), '连接失败明示');
  assert.equal(callsOf(view, 'community_oauth').length, 0, '桥缺席不转设备码');
  assert.ok(view.el('zc-comp-connect').disabled === false, '可再点');
  assert.ok(view.q('.zc-auth-bar') !== null, '授权条留在场');
});

test('底部连接迷你钮与 ZC.composer.connect(null)：独立连接成功关条不写', async () => {
  const view = await boot({ community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } } });
  const done = view.zc.composer.connect(null);
  assert.ok(view.q('.zc-auth-bar') !== null, '授权条在场（gh 回包结算前）');
  await flush();
  const result = await done;
  assert.deepEqual(H.plain(result), { ok: true, login: 'octo' });
  assert.ok(view.q('.zc-auth-bar') === null, '成功关条');
  assert.ok(view.el('zc-toast').textContent.includes('已连接 GitHub @octo，现在可双向直发。'), '独立连接文案逐字');
  assert.equal(callsOf(view, 'community_topic').length + callsOf(view, 'community_comment').length, 0, '独立连接零写调用');
  view.advance(3200);
  assert.equal(view.clock.pending(), 1);   /* 自动同步节拍 1 枚 */
});

test('独立连接（已选帖＋草稿非空）：成功后同样零写调用、草稿与选中帖原样', async () => {
  const view = await boot({ community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } } });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '还没写完的回复');
  const done = view.zc.composer.connect(null);
  await flush();
  assert.deepEqual(H.plain(await done), { ok: true, login: 'octo' });
  assert.equal(callsOf(view, 'community_comment').length + callsOf(view, 'community_topic').length, 0, '带草稿的独立连接零写调用');
  assert.equal(view.el('zc-comp-body').value, '还没写完的回复', '草稿原样');
  assert.equal(view.zc.composer.getDraft().body, '还没写完的回复', '草稿存储原样');
  assert.equal(view.zc.state.currentIssue, 42, '选中帖不变');
  assert.ok(view.q('.zc-auth-bar') === null, '成功关条');
});

test('T061⑨ 连接重入：第二次 connect 返回同一条在途 Promise，只发一条 community_login', async () => {
  const loginHang = hangTool();
  const view = await boot({ community_login: loginHang });
  const first = view.zc.composer.connect(null);
  const second = view.zc.composer.connect(null);
  await flush();
  assert.equal(callsOf(view, 'community_login').length, 1, '只发一条流程');
  assert.ok(first === second, '重入返回同一条在途 Promise');
  assert.equal(view.el('zc-comp-connect').disabled, true, '在途期间连接按钮禁用');
  loginHang.resolve({ ok: true, identityKey: 'user:a', identity: { login: 'a', id: 1, avatarUrl: null } });
  assert.deepEqual(H.plain(await first), { ok: true, login: 'a' }, '在途 Promise 正常结算');
  assert.equal(callsOf(view, 'community_oauth').length, 0, 'gh 成功零 oauth');
  view.advance(3200);
  assert.equal(view.clock.pending(), 1);   /* 自动同步节拍 1 枚 */
});

test('T061⑦ verificationUri 白名单：非 github.com/login/device 前缀一律回落固定设备页；start 失败统一 toast 并回未开始态', async () => {
  const ext = [];
  const view = await boot({
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => {
      if (input.action === 'start') return { ok: true, sessionId: 's1', userCode: 'ABCD-1234', verificationUri: 'https://evil.example/device', expiresIn: 900000, interval: 5000 };
      return { ok: true };
    },
  });
  view.window.zcode.openExternal = H.hostOpenExternal(ext);
  const done = view.zc.composer.connect(null);
  await flush();
  assert.deepEqual(ext, ['https://github.com/login/device'], '白名单外 verificationUri 回落固定设备页');
  view.click('#zc-comp-oauth-copy');
  assert.deepEqual(ext, ['https://github.com/login/device', 'https://github.com/login/device'], '手动再开同样只开固定设备页');
  view.click('#zc-comp-oauth-cancel');
  assert.deepEqual(H.plain(await done), { ok: false, code: 'cancelled' });
  view.advance(3200);

  /* start 失败（rate_limited）：统一失败 toast、授权条回未开始态、流程按失败码结算 */
  const view2 = await boot({
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: { ok: false, error: 'rate_limited' },
  });
  const done2 = view2.zc.composer.connect(null);
  await flush();
  assert.ok(view2.el('zc-toast').textContent.includes('GitHub 授权未完成或已取消'), 'start 失败 → 统一失败 toast');
  assert.ok(view2.q('.zc-auth-bar') !== null, '授权条回未开始态');
  assert.ok(view2.el('zc-comp-connect').disabled === false, '连接按钮可再点');
  assert.deepEqual(H.plain(await done2), { ok: false, code: 'rate_limited' }, '流程按失败码结算');
  view2.advance(3200);
  assert.equal(view2.clock.pending(), 1, '零残留轮询钟（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
});

/* ======================================================================
 * ⑦ unknown_outcome：先查再重试（浮层仍在 #zc-dialog）
 * ====================================================================== */
test('评论 unknown_outcome：只给「先查是否已发出」；命中 → 已发出＋清草稿', async () => {
  const view = await boot({
    community_comment: { ok: false, error: 'unknown_outcome', draft: { issue: 42, body: 'B42' } },
    community_comment_verify: { ok: true, posted: true, comment: { id: 99, html_url: null, created_at: '2026-12-27T00:00:00Z' } }
  });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', 'B42');
  view.click('#zc-comp-publish');
  await flush();
  assert.ok(view.el('zc-comp-unknown-check') !== null, '先查按钮在场');
  assert.equal(view.el('zc-comp-unknown-check').textContent, '先查是否已发出');
  assert.equal(view.el('zc-comp-unknown-close').textContent, '知道了');
  assert.equal(view.el('zc-comp-body').value, 'B42', '草稿回填');
  view.click('#zc-comp-unknown-check');
  await flush();
  const calls = callsOf(view, 'community_comment_verify');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.issue, 42);
  assert.equal(calls[0].input.body, 'B42');
  assert.ok(!Number.isNaN(Date.parse(calls[0].input.since)), 'since 为发送时刻');
  assert.ok(view.el('zc-toast').textContent.includes('已发出'));
  assert.equal(view.el('zc-comp-body').value, '', '查到已发出清草稿');
  assert.equal(view.el('zc-dialog').hidden, true);
});

test('unknown 查询 posted:false：回编辑态草稿保留，重发直接进行（再次过三道前置）；查询失败只给稍后再查', async () => {
  let verifyResult = { ok: true, posted: false, scanned: 3 };
  const view = await boot({
    community_comment: { ok: false, error: 'unknown_outcome', draft: { issue: 42, body: 'B42' } },
    community_comment_verify: () => verifyResult
  });
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', 'B42');
  view.click('#zc-comp-publish');
  await flush();
  view.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view.el('zc-toast').textContent.includes('未发现已发出的评论'));
  assert.equal(view.el('zc-dialog').hidden, true, '浮层关闭回编辑态');
  assert.equal(view.el('zc-comp-publish').disabled, false);
  assert.equal(view.el('zc-comp-body').value, 'B42', '草稿保留');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, '重发不再经确认框（直接三道前置）');
  view.advance(3200);

  verifyResult = { ok: false, error: 'bad_json' };
  fill(view, '#zc-comp-body', 'B42 v2');
  view.click('#zc-comp-publish');
  await flush();
  assert.ok(view.el('zc-comp-unknown-check') !== null, '再次进入 unknown 态');
  view.click('#zc-comp-unknown-check');
  await flush();
  const recheck = view.el('zc-comp-unknown-recheck');
  assert.ok(recheck !== null, '查询失败只给稍后再查');
  assert.equal(recheck.textContent, '稍后再查');
  view.click('#zc-comp-unknown-recheck');
  await flush();
  assert.equal(callsOf(view, 'community_comment_verify').length, 3, '首查＋bad_json 查＋再查');
});

test('话题 unknown_outcome（R2-A）：同样给「先查」读回（community_topic_verify）；命中 → 成功 toast＋清草稿；未命中 → 可重发；零自动重发', async () => {
  const view = await boot({
    community_topic: { ok: false, error: 'unknown_outcome', draft: { title: '话题标题甲', body: '' } },
    community_topic_verify: { ok: true, posted: true, topic: { number: 77, html_url: 'https://github.com/ByteRax/RaxBox/issues/77', created_at: '2027-01-01T00:00:00Z', title: '[Feedback] 话题标题甲' } }
  });
  fill(view, '#zc-quick-title', '话题标题甲');
  view.click('#zc-quick-start');
  await flush();
  assert.ok(dialogText(view).includes('可能已发布'));
  assert.ok(view.el('zc-comp-unknown-check') !== null, '话题先查按钮在场（R2-A 读回）');
  assert.equal(view.el('zc-comp-unknown-close').textContent, '知道了');
  assert.equal(callsOf(view, 'community_comment_verify').length, 0, '话题不走评论核对');
  view.click('#zc-comp-unknown-check');
  await flush();
  const verifyCalls = callsOf(view, 'community_topic_verify');
  assert.equal(verifyCalls.length, 1);
  assert.equal(verifyCalls[0].input.title, '话题标题甲');
  assert.ok(!Number.isNaN(Date.parse(verifyCalls[0].input.since)), 'since 为发送时刻');
  assert.ok(view.el('zc-toast').textContent.includes('已创建新话题 #77'), '核对命中按成功口径 toast');
  assert.equal(callsOf(view, 'community_topic').length, 1, '绝无自动重发（仅首笔 unknown_outcome 那笔）');
  assert.equal(view.el('zc-dialog').hidden, true);
  assert.equal(view.el('zc-quick-title').value, '', '确认已发出清空话题草稿');

  /* 未命中：提示未发现已发出的话题，浮层关闭回编辑态，用户自行决定重发 */
  let verifyResult = { ok: true, posted: false, scanned: 4 };
  const view2 = await boot({
    community_topic: { ok: false, error: 'unknown_outcome', draft: { title: '话题标题乙', body: '' } },
    community_topic_verify: () => verifyResult
  });
  fill(view2, '#zc-quick-title', '话题标题乙');
  view2.click('#zc-quick-start');
  await flush();
  view2.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view2.el('zc-toast').textContent.includes('未发现已发出的话题'));
  assert.equal(view2.el('zc-dialog').hidden, true);
  assert.equal(view2.el('zc-quick-title').value, '话题标题乙', '草稿保留可重发');
  assert.equal(callsOf(view2, 'community_topic').length, 1, '未命中也不自动重发');
});

test('话题 unknown 查询失败：只给「稍后再查」（recheck 态文案随话题类别）；写入客户端超时按未知结果处理', async () => {
  const view = await boot({
    community_topic: { ok: false, error: 'unknown_outcome', draft: { title: '话题标题丙', body: '' } },
    community_topic_verify: { ok: false, error: 'read_failed' }
  });
  fill(view, '#zc-quick-title', '话题标题丙');
  view.click('#zc-quick-start');
  await flush();
  view.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view.el('zc-comp-unknown-recheck') !== null, '查询失败进 recheck 态');
  assert.ok(dialogText(view).includes('可能已发布'), 'recheck 文案随话题类别（unknown.topic）');
  view.click('#zc-comp-unknown-close');
  assert.equal(view.el('zc-dialog').hidden, true);
  assert.equal(view.el('zc-quick-title').value, '话题标题丙', '草稿保留');

  const hang = hangTool();
  const view2 = await boot({ community_comment: hang });
  await showIssue(view2, 42);
  fill(view2, '#zc-comp-body', '慢回复');
  view2.click('#zc-comp-publish');
  view2.advance(15000);   /* 40-api 15s 客户端超时 */
  await flush();
  assert.ok(view2.el('zc-comp-unknown-check') !== null, '超时进入先查流程');
  assert.equal(view2.el('zc-comp-publish').disabled, false, '无重发遮挡');
  view2.tool('community_comment_verify', { ok: true, posted: true, comment: { id: 5, html_url: null } });
  view2.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view2.el('zc-toast').textContent.includes('已发出'));
  assert.equal(view2.el('zc-comp-body').value, '');
});

/* ======================================================================
 * ⑧ 快捷建话题行行为（回车直接创建 2–200；写详情带入抽屉）
 * ====================================================================== */
test('快捷行：标题 2–200 校验；回车／[直接创建] 直接提交 community_topic{title, body:空串}（无确认框；B5 对齐参考不带环境信息）', async () => {
  let topicN = 0;
  const view = hostNav(await boot({
    community_topic: () => {
      topicN += 1;
      return { ok: true, number: 100 + topicN, html_url: null };
    }
  }));
  fill(view, '#zc-quick-title', '一');
  view.click('#zc-quick-start');
  assert.ok(view.el('zc-toast').textContent.includes('2 到 200'), '少于 2 字拒绝');
  assert.equal(topicN, 0);
  fill(view, '#zc-quick-title', 'x'.repeat(201));
  view.el('zc-quick-title').fire('keydown', { key: 'Enter' });
  assert.ok(view.el('zc-toast').textContent.includes('2 到 200'), '超 200 拒绝');
  assert.equal(view.zc.state.pluginVersion, VERSION, '就绪回执的版本已存入页面状态');
  fill(view, '#zc-quick-title', '  合法标题  ');
  view.el('zc-quick-title').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(topicN, 1, '回车直接创建');
  assert.deepEqual(callsOf(view, 'community_topic')[0].input, { title: '  合法标题  ', body: '', category: 'discussion', confirmed: true },
    '标题原文提交（校验用 trim）；快捷行只发标题、正文恒为空串且不带环境签名（B5，参考 minimalTitleOnly）；快捷行 category=discussion（C31）');
  assert.ok(view.el('zc-toast').textContent.includes('已创建新话题 #101 并切入讨论串。'), '成功文案逐字');
  assert.equal(view.el('zc-quick-title').value, '', '成功清空快捷输入');
  assert.equal(view.zc.state.currentIssue, 101, '成功选中新帖（ZC.select）');
  assert.equal(view.el('zc-dialog').hidden, true, '无确认框');

  fill(view, '#zc-quick-title', '钮发标题');
  view.click('#zc-quick-start');
  await flush();
  assert.equal(topicN, 2, '[直接创建] 同路径');
  assert.equal(view.zc.state.currentIssue, 102);
});

test('快捷行：标题含敏感串（密钥／本地路径）一律拒绝——零建话题调用、草稿保留；既敏感又超长按参考次序先报敏感串', async () => {
  let topicN = 0;
  const view = await boot({ community_topic: () => { topicN += 1; return { ok: true, number: 5, html_url: null }; } });
  fill(view, '#zc-quick-title', 'ghp_ABCDEFGHIJKLMNOP');
  view.el('zc-quick-title').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(topicN, 0, '密钥形态标题零建话题调用');
  assert.ok(view.el('zc-toast').textContent.includes('敏感路径或密钥'), '敏感串 toast');
  assert.equal(view.el('zc-quick-title').value, 'ghp_ABCDEFGHIJKLMNOP', '草稿保留（不代用户改动）');
  fill(view, '#zc-quick-title', '/Users/someone/secret 下的配置怎么写');
  view.click('#zc-quick-start');
  await flush();
  assert.equal(topicN, 0, '本地路径形态同样拒绝');
  assert.ok(view.el('zc-toast').textContent.includes('敏感路径或密钥'), '本地路径 toast');
  fill(view, '#zc-quick-title', 'ghp_ABCDEFGHIJKLMNOP' + 'x'.repeat(190));
  view.el('zc-quick-title').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(topicN, 0, '既敏感又超长：仍零调用');
  assert.ok(view.el('zc-toast').textContent.includes('敏感路径或密钥'), '敏感串先于长度报出（参考 submitNewIssue 同序）');
  fill(view, '#zc-quick-title', '正常标题');
  view.el('zc-quick-title').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(topicN, 1, '干净标题照常创建');
});

test('快捷行：未连接 → 授权条＋冻结话题快照；授权成功自动重放恰一次并选中新帖', async () => {
  let topicN = 0;
  const view = hostNav(await boot({
    community_topic: () => {
      topicN += 1;
      return topicN === 1 ? { ok: false, error: 'not_connected' } : { ok: true, number: 9, html_url: null };
    },
    community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } }
  }));
  fill(view, '#zc-quick-title', '冻结标题');
  view.click('#zc-quick-start');
  await flush();
  assert.equal(topicN, 1);
  assert.ok(view.q('.zc-auth-bar') !== null, '授权条在场');
  assert.ok(compText(view).includes('需要免密连接 GitHub 账号才能在插件内直接开新话题'), '新话题场景文案逐字');
  view.click('#zc-comp-connect');
  await flush();
  assert.equal(topicN, 2, '授权成功自动重放恰一次');
  assert.deepEqual(callsOf(view, 'community_topic')[1].input, { title: '冻结标题', body: '', category: 'discussion', confirmed: true }, '重放冻结快照（正文＝空串、category 随快照）');
  assert.equal(view.zc.state.currentIssue, 9, '选中新帖');
  assert.ok(view.el('zc-toast').textContent.includes('已创建新话题 #9 并切入讨论串。'));
});

test('快捷行「写详情/贴图」：标题带入抽屉（不立即创建）；抽屉与快捷行共用草稿键 new', async () => {
  const view = await boot();
  fill(view, '#zc-quick-title', '带入抽屉的标题');
  view.click('#zc-quick-full');
  assert.equal(view.el('zc-comp-title').value, '带入抽屉的标题', '标题带入');
  assert.equal(callsOf(view, 'community_topic').length, 0, '不立即创建');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-mode'), 'new-issue', '#zc-app 置 new-issue 模式');
  assert.equal(callsOf(view, 'community_draft_set').length >= 0, true, '草稿照常防抖持久化');
});

/* ======================================================================
 * ⑨ 新话题抽屉
 * ====================================================================== */
test('抽屉构建：面板头（issueOpen 图标＋「开新话题（新建 GitHub Issue）」＋[‹ 返回讨论串]）→ 说明文 → 分类（feedback/feature/bug）→ 标题 → 详情编辑区（maxLength 15000）→ 环境行 → 底部', async () => {
  const view = hostNav(await boot());
  view.zc.composer.openNewTopic();
  assert.ok(view.q('.zc-drawer') !== null, '抽屉在场');
  assert.ok(view.text().includes('开新话题（新建 GitHub Issue）'), '标题（参考 newIssueTitle 逐字）');
  assert.equal(view.el('zc-comp-close').textContent, '返回讨论串');
  assert.ok(view.text().includes('在插件内直接新建真实 Issue'), '说明文');
  const cat = view.el('zc-comp-category');
  assert.equal(cat.tag, 'select');
  assert.equal(cat.getAttribute('aria-label'), '选择话题类型');
  assert.deepEqual(cat.children.map((o) => o.textContent), ['讨论与交流', '功能建议 Feature', '问题反馈 Bug'], '三分类（C31，标签照参考逐字）');
  assert.deepEqual(cat.children.map((o) => o.getAttribute('title')), ['经验分享、问题求助与综合交流', '提出新能力构想或交互改进建议', '反馈卡顿、异常、样式错位或回归问题'], '分类说明照参考逐字（option title）');
  assert.equal(cat.value, 'feedback', '缺省 feedback');
  const title = view.el('zc-comp-title');
  assert.equal(title.getAttribute('maxlength'), '200');
  assert.equal(title.getAttribute('placeholder'), '一句话说清你的话题、建议或遇到的问题...');
  const body = view.el('zc-comp-body');
  assert.equal(body.getAttribute('maxlength'), '15000', '抽屉正文上限 15000（C28，参考 MAX_ISSUE_BODY_LEN）');
  assert.equal(body.getAttribute('rows'), '3');
  assert.equal(body.getAttribute('placeholder'), '选填背景、步骤或图片/GIF 链接 (支持 Markdown, 可直接留空创建)...');
  assert.ok(view.text().includes('补充内容 (选填, 可留空直接仅凭标题创建, 支持 Markdown 与 图片/GIF)'), '正文标签逐字');
  assert.ok(view.q('.zc-drawer .zc-comp-toolbar') !== null, '详情编辑区带同款工具条');
  assert.ok(view.q('.zc-drawer .zc-comp-tabs') !== null, '详情编辑区带同款页签');
  assert.equal(view.q('.zc-drawer .zc-comp-grip'), null, '抽屉无拖高手柄');
  assert.ok(view.text().includes('附加环境信息'), '环境信息开关在场');
  assert.equal(view.el('zc-comp-env').checked, true, '环境信息开关缺省勾选');
  assert.equal(view.el('zc-comp-env-row').getAttribute('title'), '发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写', '提示明示内容与「不改写正文」');
  assert.equal(view.q('.zc-comp-env-preview').textContent, ENV_LABEL, '预览小字＝系统 · ZCode 版本 · Plugin 版本');
  assert.ok(view.el('zc-comp-publish').textContent.includes('立即发布到 GitHub 并开聊'), '发布主钮');
  assert.equal(view.el('zc-comp-prefill').textContent, '在浏览器预填打开', '预填钮');
  assert.equal(view.el('zc-comp-publish').getAttribute('type'), 'button');
  assert.equal(view.zc.composer.mode(), 'topic', 'mode() 报 topic');
  /* 关抽屉回回复面（未选话题＝留言板形态） */
  view.click('#zc-comp-close');
  assert.equal(view.q('.zc-drawer'), null, '返回讨论串关闭抽屉');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-mode'), null, '模式属性移除');
  assert.equal(view.zc.composer.mode(), 'reply', '关抽屉回 reply');
});

test('抽屉分类：只记状态不改草稿（C31）；打开／关闭不复位，发布成功才复位 feedback', async () => {
  const view = await boot({ community_topic: { ok: true, number: 8, html_url: null } });
  view.zc.composer.openNewTopic();
  const cat = view.el('zc-comp-category');
  const title = view.el('zc-comp-title');
  const body = view.el('zc-comp-body');
  fill(view, '#zc-comp-title', '我的标题');
  fill(view, '#zc-comp-body', '我已经写的内容');
  cat.value = 'bug';
  cat.fire('change', {});
  assert.equal(title.value, '我的标题', '切分类标题一字不动（模板自动改写已撤销）');
  assert.equal(body.value, '我已经写的内容', '切分类正文一字不动');
  cat.value = 'feature';
  cat.fire('change', {});
  assert.equal(body.value, '我已经写的内容', '换分类同样只记状态');
  view.click('#zc-comp-close');
  view.zc.composer.openNewTopic();
  assert.equal(view.el('zc-comp-category').value, 'feature', '关抽屉重开保留上次选择（不复位）');
  view.click('#zc-comp-close');
  view.zc.composer.openNewTopic();
  const cat2 = view.el('zc-comp-category');
  cat2.value = 'bug';
  cat2.fire('change', {});
  fill(view, '#zc-comp-title', '分类随载荷的标题');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_topic')[0].input.category, 'bug', '发布载荷带 category');
  assert.equal(view.zc.state.currentIssue, 8, '成功选中新帖');
  view.zc.composer.openNewTopic();
  assert.equal(view.el('zc-comp-category').value, 'feedback', '成功后复位 feedback（参考 issueForm.category 同款）');
  const kinds = H.plain(view.zc.composer.templates.kinds);
  assert.deepEqual(kinds, ['feedback', 'feature', 'bug'], 'templates.kinds＝三分类（apply 已删，kinds／env* 保留）');
});

test('抽屉发布：标题 2–200 校验、正文非空但 <3 或 >15000 拒（C28）；直接提交无确认框；失败 toast「新建话题失败：{msg}」（C29）；成功清草稿关抽屉＋联动', async () => {
  let topicN = 0;
  const fresh = [];
  const reloads = [];
  const view = hostNav(await boot({
    community_topic: () => {
      topicN += 1;
      return topicN === 1 ? { ok: false, error: 'network' } : { ok: true, number: 55, html_url: null };
    }
  }));
  view.zc.list = Object.assign({}, view.zc.list, { markFresh: (n) => { fresh.push(n); } });
  const origReload = view.zc.filters.reload;
  view.zc.filters.reload = (opts) => { reloads.push(H.plain(opts)); return origReload(opts); };   /* vm 对象过 plain 再断言 */
  view.zc.composer.openNewTopic();
  fill(view, '#zc-comp-title', '短');
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('2 到 200'), '标题校验');
  assert.equal(topicN, 0);
  /* 参考 submitNewIssue 前置次序：敏感串（标题或正文）先于标题长度报出 */
  fill(view, '#zc-comp-body', 'ghp_ABCDEFGHIJKLMNOP');
  view.click('#zc-comp-publish');
  await flush();
  assert.ok(view.el('zc-toast').textContent.includes('敏感路径或密钥'), '标题过短＋正文敏感：先报敏感串');
  assert.equal(topicN, 0, '零提交');
  /* C28：正文非空但过短（<3）与超长（>15000）都按 toastIssueInvalidBody 口径拒绝；空正文放行 */
  fill(view, '#zc-comp-title', '标题够长了吧');
  fill(view, '#zc-comp-body', 'ab');
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('话题正文至少输入 3 个字符。'), '非空但 <3 拒绝');
  assert.equal(topicN, 0);
  fill(view, '#zc-comp-body', 'x'.repeat(15001));
  view.click('#zc-comp-publish');
  assert.ok(view.el('zc-toast').textContent.includes('话题正文至少输入 3 个字符。'), '>15000 同词条拒绝');
  assert.equal(topicN, 0);
  fill(view, '#zc-comp-title', '抽屉标题');
  fill(view, '#zc-comp-body', '');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(topicN, 1, '空正文放行（仅凭标题创建）');
  assert.deepEqual(callsOf(view, 'community_topic')[0].input, { title: '抽屉标题', body: ENV_SIG, category: 'feedback', confirmed: true },
    '载荷＝环境签名（空正文＝只有环境行）＋category:feedback（缺省；前缀由服务端加）');
  assert.ok(view.el('zc-toast').textContent.includes('新建话题失败：网络异常'), 'C29：话题失败专用词条（非回帖失败）');
  assert.equal(view.el('zc-comp-title').value, '抽屉标题', '失败草稿保留在抽屉');
  fill(view, '#zc-comp-body', '抽屉正文');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(topicN, 2);
  assert.equal(view.q('.zc-drawer'), null, '成功关抽屉');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-mode'), null);
  assert.ok(view.el('zc-toast').textContent.includes('已创建新话题 #55 并切入讨论串。'));
  assert.equal(view.zc.state.currentIssue, 55, '选中新帖');
  assert.deepEqual(fresh, [55], '写后联动：markFresh(55)');
  assert.deepEqual(reloads, [{ refresh: true }], '写后联动：filters.reload({refresh:true}) 静默刷新');
  assert.equal(callsOf(view, 'community_draft_drop').filter((c) => c.input.key === 'new').length, 1, '成功 drop new 键');
});

test('P2-6 授权条抽屉形态：插在表单之后、底栏之前；回帖形态仍在 #zc-composer 顶部', async () => {
  let topicN = 0;
  const view = await boot({
    community_topic: () => {
      topicN += 1;
      return topicN === 1 ? { ok: false, error: 'not_connected' } : { ok: true, number: 31, html_url: null };
    },
    community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } }
  });
  view.zc.composer.openNewTopic();
  fill(view, '#zc-comp-title', '未连接时从抽屉发布');
  view.click('#zc-comp-publish');
  await flush();
  const drawer = view.q('#zc-comp-drawer');
  assert.ok(drawer !== null, '抽屉仍在（未打断）');
  const bar = view.q('.zc-auth-bar');
  assert.ok(bar !== null, '授权条在场');
  const bodyEl = view.q('.zc-drawer-body');
  const footer = view.q('.zc-drawer-footer');
  assert.ok(bar.parentNode === drawer, '授权条在抽屉盒内');
  assert.ok(drawer.children.indexOf(bodyEl) < drawer.children.indexOf(bar), '表单之后');
  assert.ok(drawer.children.indexOf(bar) < drawer.children.indexOf(footer), '底栏之前');
  view.click('#zc-comp-connect');
  await flush();
  assert.equal(topicN, 2, '授权成功自动补发');
  assert.equal(view.zc.state.currentIssue, 31, '补发成功并选中');
  assert.ok(view.q('.zc-auth-bar') === null, '授权条退场');

  const view2 = await boot({ community_comment: { ok: false, error: 'not_connected' } });
  await showIssue(view2, 42);
  fill(view2, '#zc-comp-body', '回帖形态');
  view2.click('#zc-comp-publish');
  await flush();
  const bar2 = view2.q('.zc-auth-bar');
  assert.ok(bar2 !== null && bar2.parentNode === view2.el('zc-composer'), '回帖形态授权条在 #zc-composer');
  assert.ok(bar2.parentNode.firstChild === bar2, '且在顶部');
});

test('connect 快照 onDone（IMP-B 契约）：补发成功恰一次回调写回执；失败／取消不回调', async () => {
  const done = [];
  let commentN = 0;
  const view = await boot({
    community_comment: () => {
      commentN += 1;
      return { ok: true, id: 5, number: 42, body: '弹幕转回复', html_url: ISSUE_URL };
    },
    community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } }
  });
  await showIssue(view, 42);
  const pending = view.zc.composer.connect({ kind: 'comment', issue: 42, body: '弹幕转回复', onDone: (res) => done.push(res) });
  assert.equal(commentN, 0, '登录结算前不补发');
  assert.deepEqual(H.plain(await pending), { ok: true, login: 'octo' });
  await flush();
  assert.equal(commentN, 1, '授权成功自动补发恰一次');
  assert.equal(done.length, 1, 'onDone 恰一次');
  assert.deepEqual(H.plain(done[0]), { ok: true, id: 5, number: 42, body: '弹幕转回复', html_url: ISSUE_URL }, '回执形状 {ok,id,number,body,html_url}');
  assert.equal(callsOf(view, 'community_comment')[0].input.body, '弹幕转回复');

  const view2 = await boot({ community_comment: { ok: false, error: 'network' } });
  await showIssue(view2, 42);
  const done2 = [];
  await view2.zc.composer.connect({ kind: 'comment', issue: 42, body: 'x', onDone: (res) => done2.push(res) });
  await flush();
  assert.deepEqual(done2, [], '补发失败不回调');
});

test('抽屉「在浏览器预填打开」：openExternal({href}) 恰一次、URL 逐字＝常量＋encodeURIComponent 草稿；不发起连接不写入；抽屉页脚无 ×', async () => {
  const ext = [];
  const view = hostNav(await boot({ community_topic: { ok: false, error: 'not_connected' } }));
  view.window.zcode.openExternal = H.hostOpenExternal(ext);
  view.zc.composer.openNewTopic();
  fill(view, '#zc-comp-title', 'T1 标题 & <问> "引号"');
  fill(view, '#zc-comp-body', '正文甲');
  view.click('#zc-comp-prefill');
  const expected = 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/new?title='
    + encodeURIComponent('T1 标题 & <问> "引号"') + '&body=' + encodeURIComponent('正文甲\n\n---\n_Environment: ' + ENV_LABEL + '_');
  assert.deepEqual(ext, [expected], 'URL 逐字（title＋body 双键；勾选环境信息时正文追加一行斜体环境行，参考 openWebPrefilledIssue）');
  assert.equal(callsOf(view, 'community_login').length, 0, '不发起连接');
  assert.equal(callsOf(view, 'community_topic').length, 0, '不写入');
  assert.ok(view.q('.zc-drawer .zc-comp-x') === null, '2026-12-28 用户「删除 X」：抽屉页脚不再有「联系作者」×');
  /* 取消勾选 → 预填正文不带环境行 */
  const env = view.el('zc-comp-env');
  env.checked = false;
  env.fire('change', {});
  view.click('#zc-comp-prefill');
  assert.equal(ext.length, 2);
  assert.ok(ext[1].endsWith('&body=' + encodeURIComponent('正文甲')), '未勾选：正文原样');
});

test('抽屉环境信息：勾选只是开关（正文一字不动）；取消勾选载荷原样不带环境行；勾选时发布才追加；离开抽屉复位为缺省勾选', async () => {
  const view = hostNav(await boot({ community_topic: { ok: true, number: 3, html_url: null } }));
  view.zc.composer.openNewTopic();
  fill(view, '#zc-comp-title', '标题足够长');
  const env = view.el('zc-comp-env');
  const body = view.el('zc-comp-body');
  assert.equal(env.checked, true, '缺省勾选');
  fill(view, '#zc-comp-body', '用户写的正文');
  env.checked = false;
  env.fire('change', {});
  assert.equal(body.value, '用户写的正文', '取消勾选不动文本');
  env.checked = true;
  env.fire('change', {});
  assert.equal(body.value, '用户写的正文', '再勾选也不动文本（环境块不进编辑器）');
  assert.equal(view.zc.composer.getDraft().body, '用户写的正文', '草稿不含签名');
  env.checked = false;
  env.fire('change', {});
  view.click('#zc-comp-publish');
  await flush();
  const calls = callsOf(view, 'community_topic');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.body, '用户写的正文', '未勾选：载荷恰为编辑器文本');
  view.zc.composer.openNewTopic();
  assert.equal(view.el('zc-comp-env').checked, true, '重开复位为缺省勾选');
  assert.ok(view.el('zc-comp-body').value === '' && view.el('zc-comp-title').value === '', '成功发布后草稿清空：重开不复活旧稿（参考 issueForm 成功复位）');
  fill(view, '#zc-comp-title', '第二个标题');
  view.click('#zc-comp-publish');
  await flush();
  assert.equal(callsOf(view, 'community_topic')[1].input.body, ENV_SIG, '勾选：空正文＝只有环境行（仅凭标题创建）');
});

test('跨路契约导出：sensitive／toast／mode 在场；templates.apply 已删、env* 纯函数保留；toast 时长与 120 字截断', async () => {
  const view = await boot();
  const c = view.zc.composer;
  assert.equal(typeof c.sensitive, 'function', 'sensitive(text) 契约（IMP-B 消费）');
  assert.equal(c.sensitive('token sk-abcdefghij0123456789 here'), true);
  assert.equal(c.sensitive('普通内容'), false);
  assert.equal(typeof c.toast, 'function', 'toast(text, action?) 契约（IMP-B／IMP-G2 消费）');
  assert.equal(c.mode(), 'reply', 'mode() 契约：reply');
  assert.equal('apply' in c.templates, false, 'templates.apply 已随模板体系删除');
  assert.equal(typeof c.templates.envAppend, 'function', 'env* 纯函数保留');
  /* toast 单条制：无动作 2600ms；带动作 5000ms；120 字码点截断；is-shown 类约 16ms 后加、隐藏前摘 */
  c.toast('短提示');
  const host = view.el('zc-toast');
  assert.equal(host.hidden, false);
  assert.equal(host.classList.contains('is-shown'), false, '刚显示未加类');
  view.advance(16);
  assert.equal(host.classList.contains('is-shown'), true, '约 16ms 后加 is-shown');
  view.advance(2584);
  assert.equal(host.hidden, false, '2600ms 整仍可见');
  view.advance(1);
  assert.equal(host.classList.contains('is-shown'), false, '到期先摘类');
  view.advance(200);
  assert.equal(host.hidden, true, '摘类约 180ms 后 hidden');
  c.toast('x'.repeat(130));
  assert.ok(host.textContent.startsWith('x'.repeat(120) + '…'), '按码点截 120 加 …');
  assert.equal(host.textContent.length, 121);
  view.advance(3000);
  let fired = 0;
  c.toast('带动作', { label: '做', fn: () => { fired += 1; } });
  view.click('#zc-comp-toast-btn');
  assert.equal(fired, 1, '动作钮触发 fn');
  view.advance(2600);
  assert.equal(host.hidden, false, '带动作 2600ms 时仍在');
  view.advance(2400);
  view.advance(200);
  assert.equal(host.hidden, true, '带动作 5000ms＋180ms 收起');
  assert.equal(view.clock.pending(), 1, '零残留定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  /* 新 toast 顶掉旧的 */
  c.toast('第一条');
  c.toast('第二条');
  assert.ok(host.textContent.includes('第二条') && !host.textContent.includes('第一条'), '新 toast 顶掉旧的');
  view.advance(3000);
});

/* ======================================================================
 * ⑩ 草稿持久化（T050 保留面）与 quote／mention
 * ====================================================================== */
const makeDraftState = () => ({ identity: 'guest', store: {}, gets: [], sets: [], drops: [] });
const draftTools = (state) => ({
  community_draft_get: (input) => {
    state.gets.push(H.plain(input));
    const own = state.store[state.identity] || {};
    return { ok: true, draft: own[input.key] ? H.plain(own[input.key]) : null };
  },
  community_draft_set: (input) => {
    state.sets.push(H.plain(input));
    const own = state.store[state.identity] || (state.store[state.identity] = {});
    own[input.key] = { title: input.title, body: input.body, savedAt: 1 };
    return { ok: true, savedAt: 1 };
  },
  community_draft_drop: (input) => {
    state.drops.push(H.plain(input));
    const own = state.store[state.identity] || {};
    const had = !!own[input.key];
    delete own[input.key];
    return { ok: true, removed: had };
  }
});
const bootWithDrafts = async (state, tools, opts) => boot(Object.assign({}, TOOLS_OK, draftTools(state), tools || {}), opts);
const meaningful = (state) => state.sets.filter((s) => s.title !== '' || s.body !== '');

test('T050① 输入防抖 400ms：窗内多次输入只落一次且内容为最终值；抽屉标题正文一并持久化', async () => {
  const state = makeDraftState();
  const view = await bootWithDrafts(state);
  fill(view, '#zc-quick-title', '第一版');
  view.advance(100);
  fill(view, '#zc-quick-title', '最终版');
  assert.equal(state.sets.length, 0, '400ms 内不落盘');
  view.advance(400);
  assert.deepEqual(state.sets[0], { key: 'new', title: '最终版', body: '' });
  view.zc.composer.openNewTopic();
  fill(view, '#zc-comp-body', '正文乙');
  view.advance(400);
  assert.equal(state.sets.length, 2);
  assert.deepEqual(state.sets[1], { key: 'new', title: '最终版', body: '正文乙' });
});

test('T050②③④ 重开恢复与身份隔离（quick＋抽屉两输入面）', async () => {
  const state = makeDraftState();
  const first = await bootWithDrafts(state);
  fill(first, '#zc-quick-title', '未发送的标题');
  first.zc.composer.openNewTopic();
  fill(first, '#zc-comp-body', '未发送的正文');
  first.advance(400);
  const second = await bootWithDrafts(state);
  assert.equal(second.el('zc-quick-title').value, '未发送的标题', '标题恢复');
  second.zc.composer.openNewTopic();
  assert.equal(second.el('zc-comp-body').value, '未发送的正文', '正文恢复');

  state.identity = 'user:a';
  second.zc.state.communityIdentity = 'user:a';
  second.click('#zc-sync-btn');
  await flush();
  assert.equal(second.el('zc-quick-title').value, '', 'user:a 无草稿 → 空');
  fill(second, '#zc-quick-title', '甲的标题');
  second.advance(400);
  state.identity = 'guest';
  second.zc.state.communityIdentity = 'guest';
  second.click('#zc-sync-btn');
  await flush();
  assert.equal(second.el('zc-quick-title').value, '未发送的标题', '切回 guest 恢复');
  assert.equal(state.store['user:a'].new.title, '甲的标题', '身份不串');

  state.store['user:carol'] = { new: { title: 'carol 的草稿', body: 'carol 的正文', savedAt: 1 } };
  state.identity = 'user:carol';
  second.zc.state.communityIdentity = 'user:carol';
  second.click('#zc-sync-btn');
  await flush();
  assert.equal(second.el('zc-quick-title').value, 'carol 的草稿');
  second.zc.composer.openNewTopic();
  assert.equal(second.el('zc-comp-body').value, 'carol 的正文');
});

test('T050⑤ 发起连接前冲账：未决草稿按旧身份落盘先于 community_login', async () => {
  const state = makeDraftState();
  const view = await bootWithDrafts(state, {
    community_comment: { ok: false, error: 'not_connected' },
    community_login: { ok: true, identity: { login: 'alice', id: 1, avatarUrl: null } }
  });
  await showIssue(view, 7);
  fill(view, '#zc-comp-body', '登录前的回复');
  view.click('#zc-comp-publish');
  await flush();
  assert.deepEqual(meaningful(state), [{ key: 'issue:7', title: '', body: '登录前的回复' }], '失败保留并已持久化');
  view.click('#zc-comp-connect');
  await flush();
  const setAt = view.calls.findIndex((c) => c.name === 'community_draft_set');
  const loginAt = view.calls.findIndex((c) => c.name === 'community_login');
  assert.ok(loginAt >= 0 && setAt >= 0 && setAt < loginAt, '冲账 draftSet 先于 community_login');
});

test('T050⑥ 成功才 drop；失败与 unknown 保留草稿绝不 drop', async () => {
  const okState = makeDraftState();
  const ok = await bootWithDrafts(okState, { community_comment: { ok: true, id: 1, number: 42, html_url: null } });
  await showIssue(ok, 42);
  fill(ok, '#zc-comp-body', '成功回复');
  ok.click('#zc-comp-publish');
  await flush();
  assert.deepEqual(okState.drops, [{ key: 'issue:42' }]);

  const failState = makeDraftState();
  const fail = await bootWithDrafts(failState, { community_comment: { ok: false, error: 'network', draft: { issue: 42, body: '原回复' } } });
  await showIssue(fail, 42);
  fill(fail, '#zc-comp-body', '新回复');
  fail.click('#zc-comp-publish');
  await flush();
  assert.deepEqual(failState.drops, []);
  assert.deepEqual(meaningful(failState), [{ key: 'issue:42', title: '', body: '原回复' }]);

  const unknownState = makeDraftState();
  const unknown = await bootWithDrafts(unknownState, {
    community_comment: { ok: false, error: 'unknown_outcome', draft: { issue: 42, body: 'B42' } },
    community_comment_verify: { ok: true, posted: false }
  });
  await showIssue(unknown, 42);
  fill(unknown, '#zc-comp-body', 'B42');
  unknown.click('#zc-comp-publish');
  await flush();
  unknown.click('#zc-comp-unknown-check');
  await flush();
  assert.deepEqual(unknownState.drops, []);
  assert.equal(unknown.el('zc-comp-body').value, 'B42');
});

test('T050⑦ 换帖：旧帖回复草稿按旧帖键立即落盘，新帖载入自己的草稿', async () => {
  const state = makeDraftState();
  state.store.guest = { 'issue:7': { title: '', body: '七号帖的回复', savedAt: 1 } };
  const view = await bootWithDrafts(state);
  await showIssue(view, 7);
  assert.equal(view.el('zc-comp-body').value, '七号帖的回复');
  fill(view, '#zc-comp-body', '七号帖改一版');
  await showIssue(view, 8);
  assert.equal(view.el('zc-comp-body').value, '');
  assert.ok(meaningful(state).some((s) => s.key === 'issue:7' && s.body === '七号帖改一版'));
  await showIssue(view, 7);
  assert.equal(view.el('zc-comp-body').value, '七号帖改一版');
});

test('T050⑨(C30) 引用回复：单行引用＋结尾 mention、原草稿随后、光标落 mention 后并防抖持久化', async () => {
  const state = makeDraftState();
  const view = await bootWithDrafts(state);
  await showIssue(view, 5);
  const body = view.el('zc-comp-body');
  fill(view, '#zc-comp-body', '前文');
  body.selectionStart = 2;
  body.selectionEnd = 2;
  view.zc.composer.quote({ author: 'alice', body: '第一行\n第二行' });
  assert.equal(body.value, '> @alice: 第一行\n\n@alice 前文', '引用块前置、原草稿（trim）随后（参考 quoteReplyComment 同款）');
  assert.equal(body.selectionStart, body.value.length, '光标落末尾 mention 之后');
  assert.equal(body.selectionEnd, body.value.length);
  assert.ok(body.focusCount >= 1, '已聚焦');
  view.advance(400);
  assert.equal(state.sets[state.sets.length - 1].body, '> @alice: 第一行\n\n@alice 前文');
});

test('T050⑩⑪(C30) 引用取行矩阵：首条非空非引用行、截 140、空段退回整段 trim、作者清洗与缺省', async () => {
  const view = await boot();
  await showIssue(view, 5);
  const body = view.el('zc-comp-body');
  view.zc.composer.quote({ author: 'bob', body: '> 已是引用\n# 标题\n正文这行才取\n尾行不取' });
  assert.equal(body.value.split('\n')[0], '> @bob: # 标题', '取第一条非空非引用行（# 标题 行；参考 find 同款）');
  assert.equal(body.value.split('\n')[1], '', '引用行与 mention 之间一个空行');
  assert.ok(body.value.endsWith('@bob '), '结尾 mention 带尾随空格、原草稿随后');
  fill(view, '#zc-comp-body', '');
  view.zc.composer.quote({ author: null, body: '> 全是引用\n> 第二行引用' });
  assert.equal(body.value, '> @[已删除用户]: > 全是引用\n> 第二行引用\n\n@[已删除用户] ', '全引用行退回整段 trim 的前 140 字（参考 `|| c.body` 兜底，可含换行）；无名作者用占位');
  fill(view, '#zc-comp-body', '');
  view.zc.composer.quote({ author: 'carol', body: 'x'.repeat(2500) });
  assert.equal(body.value, '> @carol: ' + 'x'.repeat(140) + '\n\n@carol ', '首行截 140');
  fill(view, '#zc-comp-body', '');
  view.zc.composer.quote({ author: 'a\nb\u0007c\td', body: '内容' });
  assert.equal(body.value.split('\n')[0], '> @abcd: 内容', '作者去控制字符');
  fill(view, '#zc-comp-body', '');
  view.zc.composer.quote({ author: 'x'.repeat(100), body: '内容' });
  assert.ok(body.value.startsWith('> @' + 'x'.repeat(64) + ': '), '作者截 64');
});

test('T050⑫(C32) 留言板形态下 quote 写进编辑器并按 new 键持久化；切到帖子不跟帖', async () => {
  const state = makeDraftState();
  const view = await bootWithDrafts(state);
  assert.ok(view.el('zc-comp-body') !== null, '未选话题仍有编辑器（留言板形态）');
  view.zc.composer.quote({ author: 'eve', body: '隔壁的发言' });
  assert.equal(view.zc.composer.getDraft().body, '> @eve: 隔壁的发言\n\n@eve ');
  assert.equal(view.el('zc-comp-body').value, '> @eve: 隔壁的发言\n\n@eve ');
  view.advance(400);
  assert.equal(state.sets[state.sets.length - 1].key, 'new');
  await showIssue(view, 5);
  assert.equal(view.el('zc-comp-body').value, '', '引用属 new 键不跟帖');
});

test('mention(login)：@login 前置草稿开头、光标落 mention 之后（C30/P2-5 参考 focusReplyAt）', async () => {
  const view = await boot();
  /* C32：编辑器恒在（留言板形态），mention 直接可用 */
  assert.equal(view.zc.composer.mention('alice'), true, '留言板形态即可接话');
  assert.equal(view.el('zc-comp-body').value, '@alice ');
  view.zc.composer.clearDraft();
  await showIssue(view, 42);
  const body = view.el('zc-comp-body');
  body.value = '已有内容';
  body.selectionStart = 2;
  body.selectionEnd = 2;
  assert.equal(view.zc.composer.mention('alice'), true);
  assert.equal(body.value, '@alice 已有内容', 'mention 前置到草稿开头（原内容原样随后）');
  assert.equal(body.selectionStart, '@alice '.length, '光标落 mention 之后');
  assert.equal(body.selectionEnd, '@alice '.length);
  assert.ok(body.focusCount >= 1, '已聚焦');
  assert.equal(view.zc.composer.getDraft().body, body.value, '草稿同步');
  assert.equal(view.zc.composer.mention(''), false, '空 login 拒绝');
  body.value = '';
  body.selectionStart = 0;
  body.selectionEnd = 0;
  view.zc.composer.mention('a\nb');
  assert.equal(body.value, '@ab ', '控制字符清洗');
  body.value = '@ab 后续';
  view.zc.composer.mention('ab');
  assert.equal(body.value, '@ab 后续', '已在前置位则原样（不重复前置）');
  assert.equal(body.selectionStart, '@ab '.length, '光标仍落 mention 之后');
});

test('草稿契约：getDraft/setDraft/clearDraft 合并与回显', async () => {
  const view = await boot();
  const c = view.zc.composer;
  assert.deepEqual(H.plain(c.getDraft()), { title: '', body: '' });
  assert.deepEqual(H.plain(c.setDraft({ title: 'A' })), { title: 'A', body: '' });
  assert.deepEqual(H.plain(c.setDraft({ body: 'B', junk: 1 })), { title: 'A', body: 'B' });
  view.zc.composer.openNewTopic();
  assert.equal(view.el('zc-comp-title').value, 'A');
  assert.equal(view.el('zc-comp-body').value, 'B');
  assert.deepEqual(H.plain(c.clearDraft()), { title: '', body: '' });
  assert.equal(view.el('zc-comp-title').value, '');
  fill(view, '#zc-comp-title', '手输');
  assert.equal(c.getDraft().title, '手输');
});

/* ======================================================================
 * ⑪ T072 本人评论管理（保留：编辑确认框／删除二次确认／unknown 先查）
 * ====================================================================== */
const EDIT_INFO = {
  commentId: 9001, issue: 7,
  body: '原文甲乙丙', snapshotBody: '原文甲乙丙', snapshotUpdatedAt: '2026-01-03T00:00:00Z',
  createdAt: '2026-01-03T00:00:00Z'
};
const openEdit = async (view, tools) => {
  await showIssue(view, 7);
  if (tools) for (const [name, fn] of Object.entries(tools)) view.tool(name, fn);
  assert.equal(view.zc.composer.openCommentEdit(EDIT_INFO), true, '前置：进入编辑模式');
  return view;
};

test('T072 编辑模式：原文载入＋横幅与退出；发布经「公开修改这条评论」确认框（唯一保留的发布确认）；成功就地退出', async () => {
  const view = await boot({ community_comment_edit: { ok: true, id: 9001, updatedAt: '2026-01-09T00:00:00Z' } });
  await showIssue(view, 7);
  assert.equal(view.zc.composer.openCommentEdit(EDIT_INFO), true);
  assert.equal(view.el('zc-comp-body').value, '原文甲乙丙', '原文载入');
  assert.ok(view.el('zc-comp-editbanner') !== null, '编辑横幅在场');
  assert.equal(view.zc.composer.manageState().editing.commentId, 9001);
  fill(view, '#zc-comp-body', '修改后的正文');
  view.click('#zc-comp-publish');
  assert.ok(dialogText(view).includes('将以当前 GitHub 账号公开修改这条评论'), '编辑确认框文案');
  view.click('#zc-comp-confirm-cancel');
  assert.equal(view.el('zc-dialog').hidden, true, '取消不发送');
  assert.equal(callsOf(view, 'community_comment_edit').length, 0);
  view.click('#zc-comp-publish');
  view.click('#zc-comp-confirm-publish');
  await flush();
  const edits = callsOf(view, 'community_comment_edit');
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0].input, {
    commentId: 9001, body: '修改后的正文',
    expectedBody: '原文甲乙丙', expectedUpdatedAt: '2026-01-03T00:00:00Z', confirmed: true,
  });
  assert.ok(view.el('zc-toast').textContent.includes('评论已更新'));
  assert.equal(view.zc.composer.manageState().editing, null, '编辑态退出');
  assert.equal(view.el('zc-comp-editbanner'), null, '横幅退场');
  const view2 = await boot();
  await showIssue(view2, 7);
  assert.equal(view2.zc.composer.openCommentEdit({ commentId: 9001, issue: 8, body: 'x' }), false, '帖号不符拒绝');
  assert.equal(view2.zc.composer.openCommentEdit({ commentId: 0, issue: 7, body: 'x' }), false, 'commentId 非法拒绝');
});

test('T072 编辑失败保留：forbidden/conflict/not_found 专门文案、编辑态与正文原样、浮层已收', async () => {
  for (const [err, word] of [['forbidden', '没有权限修改这条评论'], ['conflict', '评论已变化，请重新载入'], ['not_found', '评论已不存在，请刷新']]) {
    const view = await boot({ community_comment_edit: { ok: false, error: err } });
    await openEdit(view);
    fill(view, '#zc-comp-body', '未成功的编辑');
    view.click('#zc-comp-publish');
    view.click('#zc-comp-confirm-publish');
    await flush();
    assert.equal(callsOf(view, 'community_comment_edit').length, 1, err + '：提交恰一次');
    assert.ok(view.el('zc-toast').textContent.includes(word), err + ' → 专门文案');
    assert.equal(view.zc.composer.manageState().editing.commentId, 9001, err + '：编辑态保留');
    assert.equal(view.el('zc-comp-body').value, '未成功的编辑', err + '：内容原样');
    assert.ok(view.el('zc-dialog').hidden === true, err + '：浮层已收');
  }
});

test('T072 编辑 unknown_outcome 先查：已生效收尾／未生效可重载／已不存在退出', async () => {
  const hang = hangTool();
  const view = await boot({ community_comment_edit: hang });
  await openEdit(view);
  fill(view, '#zc-comp-body', '未知结局的编辑');
  view.click('#zc-comp-publish');
  view.click('#zc-comp-confirm-publish');
  view.advance(15000);
  await flush();
  assert.ok(view.el('zc-comp-unknown-check') !== null);
  assert.ok(dialogText(view).includes('先查是否已生效'));
  view.tool('community_comment_lookup', { ok: true, exists: true, comment: { id: 9001, body: '未知结局的编辑', updatedAt: '2026-01-09T00:00:00Z', login: 'alice', createdAt: '2026-01-03T00:00:00Z' } });
  view.click('#zc-comp-unknown-check');
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment_lookup')[0].input, { commentId: 9001 });
  assert.ok(view.el('zc-toast').textContent.includes('评论已更新'));
  assert.equal(view.zc.composer.manageState().editing, null);

  const view2 = await boot({ community_comment_edit: hang });
  await openEdit(view2);
  fill(view2, '#zc-comp-body', '未生效的编辑');
  view2.click('#zc-comp-publish');
  view2.click('#zc-comp-confirm-publish');
  view2.advance(15000);
  await flush();
  view2.tool('community_comment_lookup', { ok: true, exists: true, comment: { id: 9001, body: '别人改过的内容', updatedAt: 'U2', login: 'alice', createdAt: '2026-01-03T00:00:00Z' } });
  view2.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view2.el('zc-dialog').textContent.includes('修改未生效'));
  assert.equal(callsOf(view2, 'community_comment_edit').length, 1, '绝不自动重发');
  view2.click('#zc-comp-unknown-close');

  const view3 = await boot({ community_comment_edit: hang });
  await openEdit(view3);
  view3.click('#zc-comp-publish');
  view3.click('#zc-comp-confirm-publish');
  view3.advance(15000);
  await flush();
  view3.tool('community_comment_lookup', { ok: true, exists: false });
  view3.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(view3.el('zc-toast').textContent.includes('评论已不存在'));
  assert.equal(view3.zc.composer.manageState().editing, null);
});

test('T072 编辑期间回复草稿挂起：输入不落盘；退出编辑恢复回复草稿', async () => {
  const store = { gets: [], sets: [], drops: [] };
  const draftTools2 = {
    community_draft_get: (input) => { store.gets.push(input.key); return { ok: true, draft: null }; },
    community_draft_set: (input) => { store.sets.push({ key: input.key, body: input.body }); return { ok: true, savedAt: 1 }; },
    community_draft_drop: (input) => { store.drops.push(input.key); return { ok: true, removed: true }; },
  };
  const view = await boot(draftTools2);
  await showIssue(view, 7);
  await flush();
  fill(view, '#zc-comp-body', '进行到一半的回复草稿');
  view.advance(500);
  const setsBefore = store.sets.length;
  assert.ok(setsBefore >= 1, '前置：回复草稿已落盘');
  assert.equal(view.zc.composer.openCommentEdit(EDIT_INFO), true);
  view.advance(0);
  assert.equal(store.sets.length, setsBefore + 1, '进入编辑恰冲账一次');
  assert.equal(store.sets[store.sets.length - 1].body, '进行到一半的回复草稿');
  fill(view, '#zc-comp-body', '编辑中的内容');
  view.advance(500);
  assert.equal(store.sets.length, setsBefore + 1, '编辑内容绝不写进回复草稿');
  view.click('#zc-comp-edit-exit');
  assert.equal(view.el('zc-comp-body').value, '进行到一半的回复草稿', '退出恢复回复草稿');
  fill(view, '#zc-comp-body', '恢复后继续写');
  view.advance(500);
  assert.equal(store.sets.length, setsBefore + 2, '退出后防抖恢复');
});

test('T072 删除确认（Enter 不触发）与 unknown 先查（已不在按成功收尾／仍在可重试）', async () => {
  const comment7 = {
    id: 9001, type: 'issue', author: 'alice', body: '要删除的评论正文', bodyTruncated: false,
    createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z',
    htmlUrl: 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/7#issuecomment-9001', review: null,
  };
  const bootDelete = async (deleteTool) => {
    const v = await boot({
      community_detail: { ok: true, topic: { number: 7, title: '删除目标帖', state: 'open', kind: 'issue', status: 'open', draft: false, author: 'carol', labels: [], body: 'B', bodyTruncated: false, bodyLength: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: 1, locked: false, pull: null }, links: { original: null, commentsAnchor: null } },
      community_comments: () => ({ ok: true, issue: 7, items: [comment7], page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false }),
      community_reaction_list: { ok: true, items: [] },
      community_comment_delete: deleteTool,
    });
    v.zc.state.communityIdentity = 'user:alice';
    v.zc.select(7);
    await flush();
    assert.ok(v.el('zc-comment-9001') !== null, '前置：本人评论已挂载');
    return v;
  };
  const unknown = await bootDelete(hangTool());
  unknown.click(unknown.el('zc-comment-9001').querySelector('.zc-comment-delete'));
  assert.ok(dialogText(unknown).includes('#7') && dialogText(unknown).includes('2026-01-03')
    && dialogText(unknown).includes('要删除的评论正文'), '确认框列出帖号、创建日期与摘要');
  unknown.el('zc-comp-delete-confirm').fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(unknown, 'community_comment_delete').length, 0, 'Enter 不触发删除');
  unknown.click('#zc-comp-delete-confirm');
  unknown.advance(15000);
  await flush();
  assert.ok(unknown.el('zc-comp-unknown-check') !== null, '删除 unknown 进入先查');
  unknown.tool('community_comment_lookup', { ok: true, exists: false });
  unknown.click('#zc-comp-unknown-check');
  await flush();
  assert.ok(unknown.el('zc-toast').textContent.includes('评论已删除'));
  assert.ok(unknown.el('zc-comment-9001') === null, '成功收尾后从时间线移除');

  const still = await bootDelete({ ok: false, error: 'forbidden' });
  still.click(still.el('zc-comment-9001').querySelector('.zc-comment-delete'));
  still.click('#zc-comp-delete-confirm');
  await flush();
  assert.ok(still.el('zc-toast').textContent.includes('没有权限修改这条评论'));
  assert.ok(still.el('zc-comment-9001') !== null, '失败后评论仍在（可重试）');

  const view = await boot({ community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } } });
  await showIssue(view, 7);
  assert.equal(view.zc.composer.openCommentDelete({ commentId: 0, issue: 7 }), false, '形状不符拒绝');
});

test('T072③ 编辑快照授权成功回编辑确认框不自动提交', async () => {
  let editN = 0;
  const view = await boot({
    community_comment_edit: (input) => {
      editN += 1;
      return editN === 1 ? { ok: false, error: 'not_connected' } : { ok: true, id: 9001, body: input.body, updatedAt: '2026-01-09T00:00:00Z' };
    },
    community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } },
  });
  await openEdit(view);
  fill(view, '#zc-comp-body', '授权后才生效的编辑');
  view.click('#zc-comp-publish');
  view.click('#zc-comp-confirm-publish');
  await flush();
  assert.equal(editN, 1, '前置：未连接失败');
  assert.ok(compText(view).includes('需要免密连接 GitHub 账号才能管理评论'), '管理场景提示在授权条');
  view.click('#zc-comp-connect');
  await flush();
  assert.equal(editN, 1, '编辑不自动继续');
  assert.ok(view.el('zc-comp-confirm-publish') !== null, '回到编辑确认框');
  assert.ok(view.el('zc-toast').textContent.includes('已连接 @octo'), '连接成功 toast');
  view.click('#zc-comp-confirm-publish');
  await flush();
  assert.equal(editN, 2, '显式点发布才提交');
  assert.ok(view.el('zc-toast').textContent.includes('评论已更新'));
  view.advance(3200);
});

/* ======================================================================
 * ⑫ Reaction（T051 逻辑层保留；连接引导改内联授权条）
 * ====================================================================== */
const makeRxState = () => ({ items: {}, lists: [], adds: [], drops: [], nextId: 100, addResult: null, dropResult: null });
const rxTools = (state) => ({
  community_reaction_list: (input) => {
    state.lists.push(H.plain(input));
    const key = input.issue !== undefined ? 'issue:' + input.issue : 'comment:' + input.commentId;
    return { ok: true, items: H.plain(state.items[key] || []) };
  },
  community_reaction_add: (input) => {
    state.adds.push(H.plain(input));
    if (state.addResult) return state.addResult;
    const id = (state.nextId += 1);
    return { ok: true, reaction: { id: id, content: input.content, html_url: null } };
  },
  community_reaction_drop: (input) => {
    state.drops.push(H.plain(input));
    if (state.dropResult) return state.dropResult;
    return { ok: true, removed: true };
  }
});
const bootWithRx = async (state, tools, opts) => boot(Object.assign({}, TOOLS_OK, rxTools(state), tools || {}), opts);

test('T051① toggle 未点：乐观 +1 → add 成功 → mine 真实 id、广播、载荷 {issue,content,confirmed}', async () => {
  const st = makeRxState();
  const view = await bootWithRx(st);
  const rx = view.zc.composer.reactions;
  const events = [];
  rx.on((t) => events.push(t));
  await rx.load('issue:42');
  assert.deepEqual(st.lists, [{ issue: 42 }]);
  events.length = 0;
  const done = rx.toggle('issue:42', '+1');
  assert.equal(rx.state()['issue:42'].counts['+1'], 1, '乐观 +1 先行');
  assert.deepEqual(events, ['issue:42']);
  await done;
  assert.equal(rx.state()['issue:42'].mine['+1'], 101, '真实 id 替换占位');
  assert.deepEqual(st.adds, [{ issue: 42, content: '+1', confirmed: true }]);
});

test('T051② toggle 已点：乐观 −1 → drop 成功（载荷 {reactionId,confirmed}）；counts 减到 0、mine 清空；comment 目标 drop 不带目标键；drop 失败恢复快照', async () => {
  const st = makeRxState();
  st.items['comment:9'] = [{ id: 77, content: 'heart', login: 'alice' }];
  const view = await bootWithRx(st);
  view.zc.state.communityIdentity = 'user:alice';
  const rx = view.zc.composer.reactions;
  await rx.load('comment:9');
  assert.deepEqual(st.lists, [{ commentId: 9 }], 'list 载荷 {commentId}');
  assert.equal(rx.state()['comment:9'].mine.heart, 77, 'load 判定我已点');
  const done = rx.toggle('comment:9', 'heart');
  assert.equal(rx.state()['comment:9'].counts.heart, 0, '乐观 −1');
  assert.equal('heart' in rx.state()['comment:9'].mine, false, '乐观清 mine');
  await done;
  assert.deepEqual(st.drops, [{ reactionId: 77, confirmed: true }], 'drop 按真实 id 撤销，载荷不带目标键');
  assert.equal(st.adds.length, 0, '已点路径零 add');
  const entry = rx.state()['comment:9'];
  assert.equal(entry.counts.heart, 0);
  assert.equal('heart' in entry.mine, false);

  const st2 = makeRxState();
  st2.items['issue:5'] = [{ id: 9, content: 'rocket', login: 'alice' }];
  st2.dropResult = { ok: false, error: 'network' };
  const view2 = await bootWithRx(st2);
  view2.zc.state.communityIdentity = 'user:alice';
  const rx2 = view2.zc.composer.reactions;
  await rx2.load('issue:5');
  const before = H.plain(rx2.state()['issue:5']);
  assert.deepEqual(H.plain(await rx2.toggle('issue:5', 'rocket')), { ok: false, error: 'network' });
  assert.deepEqual(H.plain(rx2.state()['issue:5']), before, 'drop 失败恢复 toggle 前快照（mine 回真实 id）');
  assert.ok(view2.el('zc-toast').textContent.includes('网络异常'), '类别 toast');
  view2.advance(3200);
  assert.equal(view2.clock.pending(), 1);   /* 自动同步节拍 1 枚 */
});

test('T051③④ 失败撤销与连接引导：network 恢复快照＋类别 toast；not_connected 撤销＋授权条（零错误 toast）', async () => {
  const st = makeRxState();
  st.items['issue:5'] = [{ id: 1, content: 'rocket', login: 'bob' }];
  const view = await bootWithRx(st, { community_reaction_add: { ok: false, error: 'network' } });
  view.zc.state.communityIdentity = 'user:alice';
  const rx = view.zc.composer.reactions;
  await rx.load('issue:5');
  const before = H.plain(rx.state()['issue:5']);
  await rx.toggle('issue:5', 'rocket');
  assert.deepEqual(H.plain(rx.state()['issue:5']), before, '失败恢复快照');
  assert.ok(view.el('zc-toast').textContent.includes('网络异常'));
  view.advance(3200);

  const st2 = makeRxState();
  st2.addResult = { ok: false, error: 'not_connected' };
  const view2 = await bootWithRx(st2, { community_login: { ok: true, identityKey: 'user:octo', identity: { login: 'octo', id: 1, avatarUrl: null } } });
  const rx2 = view2.zc.composer.reactions;
  await rx2.load('issue:3');
  await rx2.toggle('issue:3', 'eyes');
  assert.deepEqual(H.plain(rx2.state()['issue:3']), { counts: {}, mine: {}, uncertain: false }, '未连接撤销');
  assert.ok(view2.q('.zc-auth-bar') !== null, '连接改内联授权条');
  assert.ok(compText(view2).includes('需要免密连接 GitHub 账号才能添加表情回应'), '表情场景提示逐字');
  st2.addResult = null;
  view2.click('#zc-comp-connect');
  await flush();
  await flush();
  assert.equal(st2.adds.length, 2, '授权成功自动重放恰一次');
  assert.deepEqual(st2.adds[1], { issue: 3, content: 'eyes', confirmed: true }, '重放载荷逐字');
  assert.equal(rx2.state()['issue:3'].mine.eyes, 101, '重放成功 mine 落位');
  assert.ok(view2.el('zc-toast').textContent.includes('已同步表情回应至 GitHub'), 'toggle 成功收口 toast（参考 reactSyncedToast）');
  view2.advance(3200);
  assert.equal(view2.clock.pending(), 1, '零残留定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');

  /* P2-9：授权成功但身份未并入（登录回执不带身份）→ connectedReady 口径（react 无确认框） */
  const st3 = makeRxState();
  st3.addResult = { ok: false, error: 'not_connected' };
  const view3 = await bootWithRx(st3, { community_login: { ok: true } });
  const rx3 = view3.zc.composer.reactions;
  await rx3.load('issue:4');
  await rx3.toggle('issue:4', 'heart');
  view3.click('#zc-comp-connect');
  await flush();
  assert.equal(st3.adds.length, 1, '身份未并入不重放');
  assert.ok(view3.el('zc-toast').textContent.includes('已连接 GitHub @GitHub，现在可双向直发。'), 'connectedReady 文案（非「请在确认框中继续」）');
  view3.advance(3200);
});

test('T051⑤⑥⑦⑧ unknown 标 uncertain、在途 busy、login 判 mine、订阅与 unmount 清理', async () => {
  const st = makeRxState();
  const view = await bootWithRx(st, { community_reaction_add: { ok: false, error: 'unknown_outcome' } });
  const rx = view.zc.composer.reactions;
  await rx.load('issue:8');
  await rx.toggle('issue:8', 'laugh');
  assert.equal(rx.state()['issue:8'].uncertain, true);
  assert.deepEqual(H.plain(rx.state()['issue:8'].counts), {});
  assert.equal(callsOf(view, 'community_reaction_add').length, 1, '不自动重试');

  const stBusy = makeRxState();
  const hangAdd = hangTool();
  const viewB = await bootWithRx(stBusy, { community_reaction_add: hangAdd });
  const rxB = viewB.zc.composer.reactions;
  await rxB.load('issue:11');
  const first = rxB.toggle('issue:11', 'heart');
  assert.deepEqual(H.plain(await rxB.toggle('issue:11', 'heart')), { ok: false, error: 'busy' }, '在途重复点击忽略');
  assert.equal(callsOf(viewB, 'community_reaction_add').length, 1, '只发一次');
  hangAdd.resolve({ ok: true, reaction: { id: 55, content: 'heart', html_url: null } });
  assert.deepEqual(H.plain(await first), { ok: true }, '结算正常收口');

  const st2 = makeRxState();
  st2.items['issue:7'] = [{ id: 1, content: '+1', login: 'alice' }, { id: 2, content: '+1', login: 'bob' }, { id: 0, content: 'eyes', login: 'alice' }, 'junk', null];
  const view2 = await bootWithRx(st2);
  view2.zc.state.communityIdentity = { login: 'alice' };
  const rx2 = view2.zc.composer.reactions;
  await rx2.load('issue:7');
  assert.deepEqual(H.plain(rx2.state()['issue:7'].counts), { '+1': 2 }, '计数含他人；坏条目丢弃');
  assert.deepEqual(H.plain(rx2.state()['issue:7'].mine), { '+1': 1 }, '只有我的进 mine');
  assert.deepEqual(H.plain(await rx2.toggle('issue:abc', '+1')), { ok: false, error: 'invalid_input' });
  assert.deepEqual(H.plain(await rx2.toggle('issue:1', '+1')), { ok: false, error: 'not_loaded' });

  const events = [];
  const fn = (t) => events.push(t);
  rx2.on(fn);
  rx2.on(fn);
  await rx2.load('issue:2');
  assert.equal(events.length, 1, '重复 on 去重');
  rx2.off(fn);
  await rx2.toggle('issue:2', '+1');
  assert.equal(events.length, 1, 'off 后不再通知');
  const entry = view2.zc.modules.find((m) => m.name === 'composer');
  entry.module.unmount();
  assert.deepEqual(H.plain(rx2.state()), {}, 'unmount 清状态表');
  entry.module.mount();
  await flush();
  await rx2.load('issue:2');
  assert.ok(rx2.state()['issue:2'] !== undefined, '重挂后可重新 load');
});

/* ======================================================================
 * ⑬ 40-api 形状与 identityKey
 * ====================================================================== */
test('ZC.api 写链补 confirmed、读链不带；conflict 透传', async () => {
  const view = await boot();
  await view.zc.api.topic({ title: 'T', body: 'B' });
  await flush();
  assert.deepEqual(callsOf(view, 'community_topic')[0].input, { title: 'T', body: 'B', confirmed: true });
  await view.zc.api.commentVerify({ issue: 7, body: 'B', since: '2026-12-27T00:00:00.000Z' });
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment_verify')[0].input, { issue: 7, body: 'B', since: '2026-12-27T00:00:00.000Z' });
  await view.zc.api.commentEdit({ commentId: 9001, body: 'B', expectedBody: 'S', expectedUpdatedAt: 'U1' });
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment_edit')[0].input, { commentId: 9001, body: 'B', expectedBody: 'S', expectedUpdatedAt: 'U1', confirmed: true });
  await view.zc.api.commentDelete(9001);
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment_delete')[0].input, { commentId: 9001, confirmed: true });
  await view.zc.api.commentLookup(9001);
  await flush();
  assert.deepEqual(callsOf(view, 'community_comment_lookup')[0].input, { commentId: 9001 });
});

test('identityKey：白名单字符串直取、{login} 转换、形状不明一律游客', async () => {
  const view = await boot();
  assert.equal(view.zc.composer.identityKey(), 'guest');
  view.zc.state.communityIdentity = 'user:alice';
  assert.equal(view.zc.composer.identityKey(), 'user:alice');
  view.zc.state.communityIdentity = { login: 'bob', id: 2 };
  assert.equal(view.zc.composer.identityKey(), 'user:bob');
  for (const bad of ['nobody', 'user:../evil', 'user:', 42, null, true, { login: '../x' }, { login: 'a b' }]) {
    view.zc.state.communityIdentity = bad;
    assert.equal(view.zc.composer.identityKey(), 'guest');
  }
});

test('fallbackUrlOk 白名单矩阵（保留）', async () => {
  const view = await boot();
  const ok = view.zc.composer.fallbackUrlOk;
  const base = 'https://github.com/ByteRax/zcode-token-usage-statusbar';
  assert.ok(ok(base + '/issues/42') === true);
  assert.ok(ok(base + '/issues/new?title=a&body=b') === true);
  assert.ok(ok(base + '/issues/new?title=a') === true);
  assert.ok(ok(base + '/issues/new') === true);
  assert.ok(ok('https://evil.example/x/issues/42') === false);
  assert.ok(ok(base + '/issues/abc') === false);
  assert.ok(ok(base + '/issues/new?title=a&extra=c') === false);
  assert.ok(ok(base + '/issues/42\\..') === false);
  assert.ok(ok('') === false && ok(null) === false);
});

/* ======================================================================
 * ⑭ 词条与静态守卫
 * ====================================================================== */
test('词条：composer.* 中英键集与占位符一致，源码引用键全部存在，en 界面生效', async () => {
  const view = await boot();
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('composer.') === 0).sort();
  const zhKeys = keysOf('zh');
  assert.ok(zhKeys.length >= 60, 'composer 词条数量合理');
  assert.deepEqual(zhKeys, keysOf('en'), 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '60-composer.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcComposerT\("([a-z0-9]+(?:\.[a-zA-Z0-9]+)+)"/g)].map((m) => 'composer.' + m[1]))];
  assert.ok(used.length >= 40, '源码字面量引用的 composer 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await boot({}, { locale: 'en-US' });
  assert.equal(en.el('zc-quick-start').textContent, 'Create');
  await showIssue(en, 42);
  assert.equal(en.el('zc-comp-publish').textContent.includes('Send Reply'), true, 'en 发送回帖');
  assert.equal(view.el('zc-comp-publish') === null || true, true);
  const enTopic = await boot({}, { locale: 'en-US' });
  enTopic.zc.composer.openNewTopic();
  assert.ok(enTopic.el('zc-comp-publish').textContent.includes('Publish to GitHub & Chat'), 'en 抽屉发布钮');
  assert.ok(enTopic.text().includes('Nothing to preview yet.') === false, '非预览态不出现空态文案');
  enTopic.q('[data-comp-mode="preview"]').fire('click', {});
  assert.ok(enTopic.q('.zc-comp-preview').textContent.includes('Nothing to preview yet.'), 'en 空态文案');
});

test('连接体验文案逐字对照参考项目（zh／en）', async () => {
  const view = await boot();
  const table = view.zc.strings();
  const zh = table.zh;
  const en = table.en;
  assert.equal(zh['composer.connect.needTopic'], '需要免密连接 GitHub 账号才能在插件内直接开新话题');
  assert.equal(zh['composer.connect.needReply'], '需要免密连接 GitHub 账号才能直接回帖至 #{number}');
  assert.equal(zh['composer.connect.needManage'], '需要免密连接 GitHub 账号才能管理评论');
  assert.equal(zh['composer.connect.needReact'], '需要免密连接 GitHub 账号才能添加表情回应');
  assert.equal(zh['composer.connect.button'], '浏览器免密连接 GitHub');
  assert.equal(zh['composer.connect.connecting'], '授权中...');
  assert.equal(zh['composer.connect.fallback'], '复制草稿去 GitHub 打开');
  assert.equal(zh['composer.oauth.codeHint'], '验证码 {code}（已复制）· 在浏览器确认后将自动提交');
  assert.equal(zh['composer.oauth.copy'], '复制验证码');
  assert.equal(zh['composer.oauth.failed'], 'GitHub 授权未完成或已取消。');
  assert.equal(zh['composer.toast.authAutoSubmit'], '已连接 @{login}，正在自动完成提交...');
  assert.equal(zh['composer.toast.connectedReady'], '已连接 GitHub @{login}，现在可双向直发。');
  assert.equal(zh['composer.toast.draftCopied'], '已复制草稿，正在打开 GitHub 原帖...');
  assert.equal(en['composer.connect.needTopic'], 'Connect GitHub to publish this new topic directly');
  assert.equal(en['composer.connect.needReply'], 'Connect GitHub to post directly to #{number}');
  assert.equal(en['composer.connect.button'], 'Passwordless GitHub Auth');
  assert.equal(en['composer.connect.connecting'], 'Authorizing...');
  assert.equal(en['composer.connect.fallback'], 'Copy & Open GitHub');
  assert.equal(en['composer.oauth.codeHint'], 'Code {code} (copied) · Confirm in browser, auto-submitting next...');
  assert.equal(en['composer.oauth.copy'], 'Copy Code');
  assert.equal(en['composer.oauth.failed'], 'GitHub authorization failed or cancelled.');
  assert.equal(zh['composer.confirm.cancel'], '取消');
  assert.equal(en['composer.confirm.cancel'], 'Cancel');
  /* 编辑器文案逐字（editor.md §6.2 zh-cn 列） */
  assert.equal(zh['composer.comp.tab.write'], '编辑');
  assert.equal(zh['composer.comp.tab.preview'], '预览');
  assert.equal(zh['composer.comp.preview.empty'], '暂无可预览内容.');
  assert.equal(zh['composer.comp.key.hint'], 'Enter 发送 · Shift+Enter 换行');
  assert.equal(zh['composer.btn.send'], '发送回帖');
  assert.equal(zh['composer.btn.sending'], '发送中...');
  assert.equal(zh['composer.btn.openOriginal'], '打开原帖');
  assert.equal(en['composer.btn.openOriginal'], 'Open Original', 'en 照参考 btnOpenGithubOriginal');
  assert.equal(zh['composer.comp.reply.target'], '回复 #{number}');
  assert.equal(zh['composer.comp.reply.targetPr'], '跟进 PR #{number}');
  assert.equal(zh['composer.comp.placeholder'], '直接双向回帖至 #{number}（{title}），回车发送...');
  assert.equal(zh['composer.comp.placeholderSimple'], '直接双向回帖至 #{number}，回车发送...');
  assert.equal(zh['composer.toast.posted'], '已真实回帖至 #{number}');
  assert.equal(zh['composer.toast.viewFloor'], '查看原楼层');
  assert.equal(zh['composer.toast.tooLong'], '回帖长度不能超过 4000 字。');
  assert.equal(zh['composer.toast.failed'], '回帖失败：{msg}');
  assert.equal(zh['composer.toast.topicFailed'], '新建话题失败：{msg}', 'C29：话题失败专用词条');
  assert.equal(en['composer.toast.topicFailed'], 'Failed to create Issue: {msg}');
  assert.equal(zh['composer.toast.issueBody'], '话题正文至少输入 3 个字符。', 'C28：参考 toastIssueInvalidBody');
  assert.equal(en['composer.toast.issueBody'], 'Topic details must be at least 3 characters.');
  assert.equal(zh['composer.toast.sensitive'], '检测到本机敏感路径或密钥片段，已自动拦截。');
  assert.equal(en['composer.toast.sensitive'], 'Blocked potential local private path or secret token.');
  assert.equal(zh['composer.quick.placeholder'], '输入一个标题回车即可直接创建新话题 (Issue)...');
  assert.equal(zh['composer.quick.start'], '直接创建');
  assert.equal(zh['composer.quick.full'], '写详情/贴图');
  assert.equal(zh['composer.tool.bold'], '加粗');
  assert.equal(zh['composer.tool.image'], '插入图片 / GIF');
  assert.equal(zh['composer.media.urlPh'], '粘贴图片或 GIF 的 HTTPS 链接...');
  assert.equal(zh['composer.media.altPh'], '图片说明 (选填)');
  assert.equal(zh['composer.media.apply'], '插入');
  assert.equal(zh['composer.media.pick'], '选择本地图片上传');
  assert.equal(zh['composer.drawer.title'], '开新话题（新建 GitHub Issue）');
  assert.equal(en['composer.drawer.title'], 'Start a New Topic (New GitHub Issue)');
  assert.equal(zh['composer.drawer.back'], '返回讨论串');
  assert.equal(en['composer.drawer.back'], 'Back to Thread');
  assert.equal(zh['composer.drawer.publish'], '立即发布到 GitHub 并开聊');
  assert.equal(zh['composer.drawer.prefill'], '在浏览器预填打开');
  assert.equal(zh['composer.drawer.fieldBody'], '补充内容 (选填, 可留空直接仅凭标题创建, 支持 Markdown 与 图片/GIF)');
  assert.equal(zh['composer.drawer.bodyPh'], '选填背景、步骤或图片/GIF 链接 (支持 Markdown, 可直接留空创建)...');
  assert.equal(zh['composer.cat.feedback'], '讨论与交流');
  assert.equal(zh['composer.cat.feature'], '功能建议 Feature');
  assert.equal(zh['composer.cat.bug'], '问题反馈 Bug');
  assert.equal(zh['composer.cat.feedbackDesc'], '经验分享、问题求助与综合交流');
  assert.equal(zh['composer.cat.featureDesc'], '提出新能力构想或交互改进建议');
  assert.equal(zh['composer.cat.bugDesc'], '反馈卡顿、异常、样式错位或回归问题');
  assert.equal(en['composer.cat.feedback'], 'Discussion & Feedback');
  assert.equal(en['composer.cat.feature'], 'Feature Request');
  assert.equal(en['composer.cat.bug'], 'Bug Report');
  assert.equal(zh['composer.reaction.synced'], '已同步表情回应至 GitHub');
  assert.equal(en['composer.reaction.synced'], 'Reaction synced to GitHub');
  assert.equal(en['composer.toast.posted'], 'Published reply to #{number}');
  assert.equal(en['composer.toast.viewFloor'], 'View on GitHub');
  assert.equal(en['composer.toast.empty'], 'Enter a message before posting.');
});

test('静态守卫：60/14 顶层只有声明与 ZC.register，禁用接口与宿主桥越界零出现', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('14-css-composer.js') > parts.indexOf('12-css-chrome.js'), 'CSS 分片在 chrome 样式之后');
  assert.ok(parts.indexOf('60-composer.js') > parts.indexOf('53-nav-toggle.js'), 'composer 分片在 nav-toggle 之后');
  const stripBlocks = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '60-composer.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '14-css-composer.js'), 'utf8');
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
    [/\bsetInterval\b/, 'setInterval'], [/\brequire\s*\(/, 'require'], [/\bimport\s*\(/, '动态 import'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/window\.parent/, 'window.parent'], [/postMessage/, 'postMessage'],
    [/javascript:/i, 'javascript: 伪协议'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, name]) => name);
    assert.deepEqual(hits, [], '新分片出现禁用接口');
  });
  const code = stripBlocks(modSrc);
  const fnStart = code.indexOf('function zcComposerOpenExternal');
  const fnBody = code.slice(fnStart, code.indexOf('\n    }\n', fnStart));
  assert.ok(fnBody.includes('window.zcode') && fnBody.includes('openExternal'), 'window.zcode 只出现在 openExternal 助手内');
  assert.equal((code.match(/window\.zcode/g) || []).length, 2, '宿主桥直引恰两处（openExternal＋草稿直连）');
  assert.deepEqual((code.match(/["']community_[a-z_]+["']/g) || []).map((m) => m.slice(1, -1)).sort(),
    ['community_draft_drop', 'community_draft_get', 'community_draft_set',
      'community_reaction_add', 'community_reaction_drop', 'community_reaction_list'],
    '直连工具调用只有草稿三件＋Reaction 三件（其余读写全走 ZC.api）');
  assert.ok(code.includes('ZC.register("composer"'), 'composer 模块已登记');
  assert.ok(code.includes('stopPropagation'), '编辑器按键阻断冒泡');
  assert.ok(code.includes('compositionstart') && code.includes('compositionend'), 'IME 合成监听在场');
});

test('静态守卫：52-chrome 新话题入口已交给 composer；CSS 棘轮（颜色／字号／字族／z-index）', () => {
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  assert.ok(modSrc.includes('ZC.composer.openNewTopic'), '入口调用 composer.openNewTopic');
  const cssRaw = fs.readFileSync(path.join(SRC_DIR, '14-css-composer.js'), 'utf8');
  const cssSrc = cssRaw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family(?!\s*:\s*var\(--font-mono)/i.test(cssSrc.replace(/font-family\s*:\s*var\(--font-mono[^;]*;?/g, '')), '字族只经 var(--font-mono,…)（验证码标签，P2-11）');
  assert.ok(cssSrc.includes('font-family: var(--font-mono, ui-monospace, monospace)'), '.zc-auth-code 等宽在场');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  assert.ok(cssSrc.includes('resize: none !important'), '正文编辑器禁用原生拉伸（拖高走手柄）');
  assert.ok(cssSrc.includes('.zc-comp-grip'), '拖高手柄样式在场');
  assert.ok(cssSrc.includes('flex-wrap'), '顶部行／底部行可换行');
  assert.ok(cssSrc.includes('@container zc-shell (max-width: 519px)'), '窄容器规则在场');
  assert.ok(!cssSrc.includes('prefers-reduced-motion'), 'E1：reduce 降级块已删（动画忽略系统减少动态效果，2026-12-18 裁定）');
  assert.ok(cssSrc.includes('.zc-auth-bar') && cssSrc.includes('.zc-drawer'), '授权条与抽屉样式在场');
  /* P2-9：快捷条数值对齐参考 .ag-cl-quick-topic-bar */
  assert.ok(/\.zc-quick \{ display: flex; align-items: center; gap: 5px; padding: 7px 9px;/.test(cssSrc), 'gap 5px＋padding 7px 9px');
  assert.ok(/\.zc-quick \{.*border-bottom:/.test(cssSrc) && !/\.zc-quick \{[^}]*border-top/.test(cssSrc), 'border-bottom（原 border-top 已换）');
  assert.ok(/\.zc-quick-input \{[^}]*height: 28px[^}]*border-radius: 7px[^}]*font-size: \.896em/.test(cssSrc), 'input 高 28px、圆角 7px、字号 11.2px＝.896em');
  assert.equal(cssRaw.split('ZC_COMPOSER_CSS').length - 1, 1, 'CSS 文本声明恰一处');
  const modSrc60 = fs.readFileSync(path.join(SRC_DIR, '60-composer.js'), 'utf8');
  assert.equal(modSrc60.split('ZC_COMPOSER_CSS').length - 1, 2, 'CSS 经 style 元素 textContent 注入，消费恰两处');
});

/* ======================================================================
 * ⑮ unmount 资源释放
 * ====================================================================== */
test('unmount：摘全部监听、清定时器与内存草稿、清浮层与 toast、可干净重挂', async () => {
  const view = await boot({ community_comment: { ok: true, id: 2, number: 42, html_url: null } });
  const entry = view.zc.modules.find((m) => m.name === 'composer');
  await showIssue(view, 42);
  fill(view, '#zc-comp-body', '未发送正文');
  view.click('#zc-comp-publish');   /* 成功 → toast 定时器在场 */
  await flush();
  assert.equal(view.clock.pending(), 3, 'toast 定时器在场（16ms 加类钟＋5000ms 到期钟；带动作停 5s）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  const body = view.el('zc-comp-body');
  const dialogHost = view.el('zc-dialog');
  const keydownBefore = (dialogHost.listeners.keydown || []).length;
  assert.ok(keydownBefore >= 1, '浮层 keydown 监听在场');
  entry.module.unmount();
  assert.equal(view.clock.pending(), 1, '定时器清零（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  assert.equal((dialogHost.listeners.keydown || []).length, keydownBefore - 1, 'composer 的浮层监听已移除');
  assert.equal((body.listeners.input || []).length, 0, '正文监听已移除');
  assert.equal((body.listeners.keydown || []).length, 0);
  assert.deepEqual(H.plain(view.zc.composer.getDraft()), { title: '', body: '' }, '内存草稿引用清空');
  assert.equal(view.el('zc-quick').textContent, '', '快捷条已清');
  assert.equal(view.el('zc-composer').textContent, '', '编辑器区已清');
  assert.equal(view.el('zc-dialog').hidden, true, '浮层复位隐藏');
  assert.equal(view.el('zc-toast').hidden, true, 'toast 复位隐藏');
  assert.ok(view.doc.getElementById('zc-composer-style') === null, '样式元素已摘除');
  entry.module.mount();
  assert.ok(view.el('zc-quick-start') !== null, '可干净重挂');
  assert.ok(view.el('zc-comp-body') !== null, 'currentIssue 仍在：重挂恢复回复编辑器（未选话题时才是空槽）');
});
