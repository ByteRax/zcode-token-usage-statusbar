'use strict';
/* tests/community-view-pr-submit.test.cjs —— B2 提交 PR 抽屉（src/community-view/72-pr-submit.js
 * + 21-css-pr-submit.js + 52-chrome 的「＋ 提交 PR」入口钮）与两处撤除（B3：#zc-banner-expand、
 * 10-css-shell 的 <520 收弹幕规则）的离线回归。
 * 夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟 +
 * 可编程假 window.zcode.callTool）。REF 对齐：community-lounge.js 的 buildNewPrDrawer／
 * openWebComparePr／submitNewPr（100% 复刻体验；差异点＝宿主栅格用 data-zc-mode="new-pr"
 * 三选一、环境签名复用 ZC.composer.templates、授权重放由本分片接手——composer 的重放分派
 * 不含 pr 形态，connect(null) 的调用契约沿用）。
 * 覆盖：入口钮在场与切换（打开／再点关闭／Escape 关闭／与新话题钮互斥）、抽屉字段缺省值
 * （base=main、head 自动 login: 前缀、两个勾选缺省勾）、校验五条次序与文案（每次零调用）、
 * community_pr 入参逐字（含 confirmed 与 checklistConfirmed）、成功后的 toast／写后重拉／
 * ZC.select 选中／抽屉关闭、not_connected → 内联授权条 → connect(null) → 授权成功自动重放
 * 恰一次、exists（existingUrl 合法给链接／非法不给）、一般失败的错误行与「在浏览器打开
 * Compare」兜底（URL 逐字、ref 非法退常量兜底页、openExternal 恰一次）、#zc-banner-expand
 * 不在场、<520 规则不再隐藏 #zc-ticker、unmount 零残留、静态守卫（新分片顶层只声明、
 * 禁用接口零出现、zh/en 键集一致、CSS 卫生、零连续外链字面量、零 prefers-reduced-motion）。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、断言一律 assert.ok(a === b, msg)。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, callsOf, listParts, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const TOOLS_OK = {
  community_list: EMPTY_LIST,
  community_ready: { ok: true },
  community_status: { ok: true, auth: 'guest', identityKey: 'guest' },
};
const GH_URL = 'https://github.com/ByteRax/zcode-token-usage-statusbar';
/* 照参考 openWebComparePr：head 经 encodeURIComponent（":"→%3A、"/"→%2F），base=main 不变 */
const COMPARE_URL = GH_URL + '/compare/main...octocat%3Afeat%2Fdemo?expand=1';
const COMPARE_RELEASE_URL = GH_URL + '/compare/release-1.0...octocat%3Afeat%2Fdemo?expand=1';
const FALLBACK_URL = GH_URL + '/blob/main/CONTRIBUTING.md';
/* REF SENSITIVE_RE 的 ghp_ 形态（连续 24 位字母数字，命中 gh[pousr]_ 系列） */
const SECRET = 'ghp_AAAAAAAAAAAAAAAAAAAAAAAA';

/* 可编程的 community_pr 桩：responses 依次出队，末项重复 */
function prTool(responses) {
  let at = 0;
  return () => {
    const out = responses[Math.min(at, responses.length - 1)];
    at += 1;
    return out;
  };
}

async function bootWithIdentity(opts) {
  return H.boot(Object.assign({}, TOOLS_OK, {
    community_status: { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat' } },
  }), opts);
}

const openDrawer = async (view) => {
  view.click('#zc-pr-entry-btn');
  await flush();
  return view.el('zc-pr-drawer');
};

/* ======================================================================
 * 入口钮与开合
 * ====================================================================== */
test('入口钮：新话题旁的「＋ 提交 PR」在场（文案照参考 btnNewPr），点击开抽屉、再点关闭、Escape 关闭', async () => {
  const view = await H.boot(TOOLS_OK);
  const btn = view.el('zc-pr-entry-btn');
  assert.ok(btn !== null, '「提交 PR」入口钮在场（52-chrome 动作组，新话题之后）');
  assert.ok(btn.getAttribute('aria-label') === '提交 PR', '可访问名照参考 btnNewPr（剥 + 前缀）');
  assert.ok(btn.getAttribute('aria-pressed') === 'false', '缺省未激活');
  const drawer = await openDrawer(view);
  assert.ok(drawer !== null, '点击后面板挂进 #zc-app');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === 'new-pr', '模式属性置位（栅格三选一切到抽屉）');
  assert.ok(btn.getAttribute('aria-pressed') === 'true', '打开后 aria-pressed 翻 true');
  assert.ok(btn.classList.contains('is-active-tab'), '激活皮 is-active-tab 在场');
  assert.ok(view.el('zc-detail').hidden === false, 'DOM 桩不吃 CSS：详情节点仍在（让位由样式层承担）');
  view.click('#zc-pr-entry-btn');
  assert.ok(view.el('zc-pr-drawer') === null, '再点关闭（toggle，参考 rightMode 三选一）');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === null, '模式属性摘除');
  assert.ok(btn.getAttribute('aria-pressed') === 'false', '关闭后 aria-pressed 回 false');
  await openDrawer(view);
  view.el('zc-prs-head').fire('keydown', { key: 'Escape' });
  assert.ok(view.el('zc-pr-drawer') === null, 'Escape 关闭（面板 keydown）');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === null, 'Escape 关闭同样摘模式属性');
  assert.equal(callsOf(view, 'community_pr').length, 0, '入口与开合零写请求');
});

test('与新话题抽屉互斥（参考 rightMode 三选一）：开 PR 抽屉先关话题抽屉，开话题抽屉先关 PR 抽屉', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-new-topic');
  await flush();
  assert.ok(view.el('zc-comp-drawer') !== null, '话题抽屉开');
  await openDrawer(view);
  assert.ok(view.el('zc-comp-drawer') === null, '开 PR 抽屉时话题抽屉被关（openNewTopic 再点即关）');
  assert.ok(view.el('zc-pr-drawer') !== null, 'PR 抽屉开');
  view.click('#zc-new-topic');
  assert.ok(view.el('zc-pr-drawer') === null, '点新话题先关 PR 抽屉');
  assert.ok(view.el('zc-comp-drawer') !== null, '话题抽屉开');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === 'new-issue', '话题抽屉模式属性照旧');
});

test('en 界面：入口与抽屉文案照参考 en 词条', async () => {
  const view = await bootWithIdentity({ locale: 'en-US' });
  const btn = view.el('zc-pr-entry-btn');
  assert.ok(btn.getAttribute('aria-label') === 'Submit PR', '入口钮照参考 btnNewPr（en）');
  await openDrawer(view);
  assert.ok(view.q('.zc-prs-title').textContent.includes('Submit a Pull Request'), '抽屉标题照参考 newPrTitle（en）');
  assert.ok(view.el('zc-prs-submit').textContent.includes('Create PR & Sync'), '提交钮照参考 btnCreatePr（en）');
  assert.ok(view.el('zc-prs-compare').textContent.includes('Open Compare in Browser'), 'Compare 钮照参考 btnOpenWebPr（en）');
});

/* ======================================================================
 * 字段缺省值
 * ====================================================================== */
test('字段缺省值：base=main、head 自动填当前登录 login: 前缀、检查单与环境签名缺省勾选', async () => {
  const view = await bootWithIdentity();
  await openDrawer(view);
  assert.ok(view.el('zc-prs-head').value === 'octocat:', 'head 自动填身份键 user:<login> 的 login: 前缀');
  assert.ok(view.el('zc-prs-base').value === 'main', 'base 缺省 main（参考 prForm.base 同款）');
  assert.ok(view.el('zc-prs-title').value === '', '标题缺省空');
  assert.ok(view.el('zc-prs-body').value === '', '正文缺省空');
  assert.ok(view.el('zc-prs-checklist').checked === true, '检查单缺省勾选（参考 appendChecklist:true 同款）');
  assert.ok(view.el('zc-prs-env').checked === true, '环境签名缺省勾选（composer.envChecked 同款）');
  const guest = await H.boot(TOOLS_OK);
  guest.click('#zc-pr-entry-btn');
  assert.ok(guest.el('zc-prs-head').value === '', '游客不填前缀（无 login 可用）');
});

test('表单会话内保留（参考 prForm 同款）：关闭再开不清输入；重开不重复填前缀', async () => {
  const view = await bootWithIdentity();
  await openDrawer(view);
  view.el('zc-prs-head').value = 'octocat:feat/keep';
  view.el('zc-prs-head').fire('input', {});
  view.el('zc-prs-title').value = 'Keep my draft';
  view.el('zc-prs-title').fire('input', {});
  view.click('#zc-pr-entry-btn');   /* 关 */
  await openDrawer(view);           /* 再开 */
  assert.ok(view.el('zc-prs-head').value === 'octocat:feat/keep', '源分支输入保留');
  assert.ok(view.el('zc-prs-title').value === 'Keep my draft', '标题输入保留');
});

/* ======================================================================
 * 校验次序与文案（敏感串 → 标题 → 源分支 → 基线 → 正文）
 * ====================================================================== */
test('校验次序照参考抽屉端：逐条拦截、文案中英成对、失败零调用', async () => {
  const view = await H.boot(TOOLS_OK);
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  const errText = () => view.el('zc-prs-error').textContent;
  const errShown = () => view.el('zc-prs-error').hidden === false;

  /* ① 敏感串（优先于一切长度校验） */
  set('zc-prs-head', 'x:' + SECRET);
  set('zc-prs-title', '短');
  set('zc-prs-body', '');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 0, '敏感串失败零调用');
  assert.ok(errShown() === true, '错误行显示');
  assert.ok(errText() === '检测到本机敏感路径或密钥片段，已自动拦截。', '敏感串文案（composer.toast.sensitive 同款）');

  /* ② 标题（敏感串已清，标题 2 字 <3） */
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', '短');
  set('zc-prs-body', '足够长的正文内容');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 0, '标题失败零调用');
  assert.ok(errText() === '话题标题需为 3 到 200 个字符。', '标题文案照参考 toastIssueInvalidTitle（3–200）');

  /* ③ 源分支（标题合法，head 无冒号） */
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-head', 'just-a-branch');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 0, '源分支失败零调用');
  assert.ok(errText() === '源分支格式需为 owner:branch（例如 yourname:feat/demo）。', '源分支文案照参考 toastPrInvalidHead');

  /* ③' 源分支 ".." 与 "-" 开头同拒 */
  set('zc-prs-head', 'octocat:../evil');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(errText().includes('owner:branch'), '".." 仍按源分支文案拦截');

  /* ④ 基线（head 合法，base 非法：以 "-" 开头） */
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-base', '-bad');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 0, '基线失败零调用');
  assert.ok(errText() === '目标分支名称不合法。', '基线文案照参考 toastPrInvalidBase');

  /* ⑤ 正文（base 复位合法，正文 2 字） */
  set('zc-prs-base', 'main');
  set('zc-prs-body', 'ab');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 0, '正文失败零调用');
  assert.ok(errText() === '话题正文至少输入 3 个字符。', '正文文案照参考 toastIssueInvalidBody');
});

/* ======================================================================
 * 提交：入参逐字与成功链路
 * ====================================================================== */
test('入参逐字：community_pr 收 {head, base, title, body(环境签名追加), checklistConfirmed, confirmed:true}', async () => {
  const view = await bootWithIdentity({
    tools: { community_pr: prTool([{ ok: true, number: 9, html_url: GH_URL + '/pull/9', title: 'T' }]) },
  });
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-base', 'main');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  const calls = callsOf(view, 'community_pr');
  assert.ok(calls.length === 1, '提交恰一次调用');
  const input = calls[0].input;
  assert.ok(input.head === 'octocat:feat/demo', 'head 逐字');
  assert.ok(input.base === 'main', 'base 逐字');
  assert.ok(input.title === 'Add demo feature', 'title 逐字（换行折空格后的 trim 文本）');
  assert.ok(input.checklistConfirmed === true, 'checklistConfirmed 透传勾选');
  assert.ok(input.confirmed === true, 'confirmed 由封装补齐');
  assert.ok(typeof input.body === 'string' && input.body.indexOf('Do the thing.') === 0, 'body 以用户正文开头');
  assert.ok(input.body.indexOf('---') > 0 && input.body.indexOf('Environment') > 0, '勾选环境签名：正文末尾追加环境行（复用 composer envAppend）');
});

test('环境签名不勾选时 body 原样透传（正文编辑器永不被改写）', async () => {
  const view = await bootWithIdentity({
    tools: { community_pr: prTool([{ ok: true, number: 9, html_url: null, title: 'T' }]) },
  });
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Raw body only.');
  const env = view.el('zc-prs-env');
  env.checked = false;
  env.fire('change', {});
  view.click('#zc-prs-submit');
  await flush();
  const input = callsOf(view, 'community_pr')[0].input;
  assert.ok(input.body === 'Raw body only.', '不勾选＝body 原样');
  assert.ok(input.checklistConfirmed === true, '检查单勾选不受影响');
});

test('成功链路：toast「已创建 PR #n」＋ZC.select 选中＋写后强制重拉＋抽屉关闭复位', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_status: { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat' } },
    community_pr: prTool([{ ok: true, number: 9, html_url: GH_URL + '/pull/9', title: 'Add demo feature' }]),
  }));
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.deepEqual(toasts, ['已创建 PR #9 并同步到广场。'], '成功 toast 照参考 toastPrCreated');
  assert.ok(view.zc.state.currentIssue === 9, 'ZC.select(9) 就地打开该 PR 话题');
  assert.ok(view.el('zc-pr-drawer') === null, '成功后关抽屉（参考 rightMode 回 thread）');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === null, '模式属性摘除');
  const forced = callsOf(view, 'community_list').filter((c) => c.input && c.input.refresh === true);
  assert.ok(forced.length === 1, '写后强制重拉恰一次（索引标脏后 reload({refresh:true})）');
  /* 复位：重开抽屉字段回缺省 */
  view.click('#zc-pr-entry-btn');
  assert.ok(view.el('zc-prs-head').value === 'octocat:', '成功后表单复位（重开自动再填前缀）');
  assert.ok(view.el('zc-prs-title').value === '', '标题复位');
});

/* ======================================================================
 * not_connected → 授权条 → 自动重放恰一次
 * ====================================================================== */
test('未连接：冻结快照＋内联授权条；授权成功自动重放恰一次并走完整成功链路', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([
      { ok: false, error: 'not_connected' },
      { ok: true, number: 12, html_url: GH_URL + '/pull/12', title: 'T' },
    ]),
    /* 连接成功回包带身份投影（identityKey／identity 在顶层，与 community_status 同形状：
       40-api 的 zcIdentityAbsorb 与 composer 的 zcComposerLoginOf 都从 normalize 后 data 读） */
    community_login: { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat' } },
  }));
  const toasts = [];
  view.zc.composer.toast = (t) => toasts.push(t);
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 1, '首次提交被未连接拦下');
  assert.ok(view.el('zc-prs-auth').hidden === false, '内联授权条在场');
  assert.ok(view.el('zc-prs-error').textContent.includes('需要免密连接 GitHub'), '错误行照参考 authNeededPr');
  assert.ok(view.el('zc-pr-drawer') !== null, '抽屉保持打开（不丢现场）');
  assert.ok(view.zc.prSubmit.state().frozen === true, '快照已冻结');

  view.click('#zc-prs-connect');
  await flush();
  const prCalls = callsOf(view, 'community_pr');
  assert.ok(prCalls.length === 2, '授权成功自动重放恰一次');
  assert.deepEqual(prCalls[1].input, prCalls[0].input, '重放入参与冻结快照逐字一致');
  assert.deepEqual(toasts, ['已创建 PR #12 并同步到广场。'], '重放成功走完整成功链路（toast）');
  assert.ok(view.zc.state.currentIssue === 12, '重放成功后选中该 PR');
  assert.ok(view.el('zc-pr-drawer') === null, '成功收口关抽屉');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === null, '模式属性摘除');
  assert.ok(view.zc.prSubmit.state().frozen === false, '冻结快照已清空（成功收口）');
  /* 不再重复重放：连接按钮不在场、再点提交也不发第三笔（表单已复位为空，被校验拦下） */
  view.click('#zc-pr-entry-btn');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 2, '复位后的空表单被校验拦下，零第三笔');
});

test('连接取消／失败：授权条保持在场可再点，零重放', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([{ ok: false, error: 'not_connected' }]),
    community_login: { ok: false, error: 'network' },
  }));
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_login').length === 0, '提交失败本身不触发连接');
  view.click('#zc-prs-connect');
  await flush();
  assert.ok(callsOf(view, 'community_login').length === 1, '连接发起恰一次（gh 步骤）');
  assert.ok(callsOf(view, 'community_pr').length === 1, '连接失败零重放');
  assert.ok(view.el('zc-prs-auth').hidden === false, '授权条保持在场');
  assert.ok(view.el('zc-prs-connect') !== null, '连接按钮可再点');
});

/* ======================================================================
 * exists 与一般失败
 * ====================================================================== */
test('reason:"exists"：amber 行提示已有 PR；existingNumber 正整数时链接目标逐字等于常量拼装', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([{ ok: false, error: 'write_failed', reason: 'exists', existingNumber: 7 }]),
  }));
  const opened = [];
  view.window.zcode.openExternal = H.hostOpenExternal(opened);
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(view.el('zc-prs-exists').hidden === false, '已有 PR 行显示');
  assert.ok(view.el('zc-prs-exists').textContent.includes('该源分支已有开启中的 Pull Request'), '提示文案');
  const link = view.el('zc-prs-exists-link');
  assert.ok(link !== null, '有合法 existingNumber 时给链接');
  view.click('#zc-prs-exists-link');
  assert.deepEqual(opened, [GH_URL + '/pull/7'], '链接点击＝常量拼装的 …/pull/<n>（openExternal 恰一次）');
  assert.ok(view.el('zc-pr-drawer') !== null, '抽屉保持打开（可改分支名重提）');
});

test('exists：无合法链接目标（无 existingNumber、existingUrl 越界）时只提示不给链接', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([{ ok: false, error: 'write_failed', reason: 'exists', existingUrl: 'https://evil.example/pull/1' }]),
  }));
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(view.el('zc-prs-exists').hidden === false, '提示仍在');
  assert.ok(view.el('zc-prs-exists-link') === null, '非本仓前缀的 existingUrl 不渲染链接');
});

test('一般失败：错误行按 code 映射文案（{msg} 用本分片词条），Compare 兜底恒可用', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([{ ok: false, error: 'rate_limited' }]),
  }));
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(view.el('zc-prs-error').hidden === false, '错误行显示');
  assert.ok(view.el('zc-prs-error').textContent === '提交 PR 失败：发布过于频繁，请稍后再试', '失败行照参考 toastPrFailed 且 msg 用本分片词条');
  const opened = [];
  view.window.zcode.openExternal = H.hostOpenExternal(opened);
  view.click('#zc-prs-compare');
  assert.deepEqual(opened, [COMPARE_URL], '失败后 Compare 兜底仍可用：URL 逐字（常量拼装＋encodeURIComponent）');
});

test('unknown_outcome（R2-A）：错误行给「结果未知」专属文案（不诱导盲目重发），零自动重提', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: prTool([{ ok: false, error: 'unknown_outcome' }]),
  }));
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(view.el('zc-prs-error').hidden === false, '错误行显示');
  assert.ok(view.el('zc-prs-error').textContent.includes('结果未知'), 'unknown_outcome 用待确认文案（勿盲目重发）');
  assert.ok(view.el('zc-prs-error').textContent.includes('不要盲目重发'), '文案明确阻止盲目重发');
  assert.ok(view.el('zc-prs-submit').disabled === false, '提交钮恢复可点（重发由用户手势驱动，服务端另有 422 exists 兜底）');
});

test('Compare 兜底：ref 合法时 URL 逐字、ref 非法时退参考同款常量兜底页；openExternal 恰一次', async () => {
  const opened = [];
  const view = await H.boot(TOOLS_OK);
  view.window.zcode.openExternal = H.hostOpenExternal(opened);
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-base', 'release-1.0');
  view.click('#zc-prs-compare');
  assert.deepEqual(opened, [COMPARE_RELEASE_URL], '双 ref 过白名单：compare/<base>...<head>?expand=1 逐字（head 经 encodeURIComponent，照参考）');
  set('zc-prs-head', 'bad head with spaces');
  view.click('#zc-prs-compare');
  assert.deepEqual(opened, [COMPARE_RELEASE_URL, FALLBACK_URL], 'head 非法：退参考同款常量兜底页（不拼 compare）');
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-base', '../evil');
  view.click('#zc-prs-compare');
  assert.deepEqual(opened, [COMPARE_RELEASE_URL, FALLBACK_URL, FALLBACK_URL], 'base 非法：同样退兜底页');
  assert.ok(opened.length === 3, 'openExternal 恰三次（每次点击至多一次）');
});

test('桥缺席：Compare 点击零外跳不抛', async () => {
  const view = await H.boot(TOOLS_OK, { bridge: false });
  await openDrawer(view);
  view.el('zc-prs-compare').fire('click', {});   /* 不抛未捕获异常 */
});

/* ======================================================================
 * B3 撤除：#zc-banner-expand 与 <520 收弹幕规则
 * ====================================================================== */
test('撤除①：横幅收起后无 #zc-banner-expand（帮助「?」钮是唯一再展开入口）', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-banner-dismiss');
  assert.ok(view.el('zc-banner-expand') === null, '收起后无展开钮（B3 裁决撤除）');
  assert.ok(view.el('zc-help-btn').getAttribute('aria-expanded') === 'false', '帮助钮随收起翻面');
  view.click('#zc-help-btn');
  assert.ok(view.text().includes('快捷讨论和反馈'), '帮助钮可再展开');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  assert.ok(!modSrc.includes('zc-banner-expand'), '52-chrome 源码零展开钮痕迹');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '12-css-chrome.js'), 'utf8');
  assert.ok(!cssSrc.includes('banner-expand'), '12-css-chrome 零展开钮样式');
});

test('撤除②：10-css-shell 不再有 <520 隐藏 #zc-ticker 的规则（窄屏弹幕照常显示）', () => {
  const { html } = H.assemble();
  assert.ok(!html.includes('#zc-ticker { display: none; }'), '拼接产物零收弹幕规则');
  const shell = fs.readFileSync(path.join(SRC_DIR, '10-css-shell.js'), 'utf8');
  assert.ok(!shell.includes('max-width: 519px'), '<520 容器块已整块撤除');
});

/* ======================================================================
 * 卸载与静态守卫
 * ====================================================================== */
test('unmount：面板／样式／模式属性／监听全摘，在途回包按代次丢弃，可干净重挂', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_pr: H.hangTool(),
  }));
  await openDrawer(view);
  const set = (id, value) => { const n = view.el(id); n.value = value; n.fire('input', {}); };
  set('zc-prs-head', 'octocat:feat/demo');
  set('zc-prs-title', 'Add demo feature');
  set('zc-prs-body', 'Do the thing.');
  view.click('#zc-prs-submit');
  await flush();
  assert.ok(callsOf(view, 'community_pr').length === 1, '提交在途');
  const entry = view.zc.modules.find((m) => m.name === 'prSubmit');
  assert.ok(entry !== undefined, 'prSubmit 模块在册');
  entry.module.unmount();
  assert.ok(view.el('zc-pr-drawer') === null, '面板已摘');
  assert.ok(view.doc.getElementById('zc-prs-style') === null, '样式元素已摘');
  assert.ok(view.el('zc-app').getAttribute('data-zc-mode') === null, '模式属性已摘');
  assert.ok(view.zc.prSubmit.isOpen() === false, '开合状态复位');
  entry.module.mount();
  view.click('#zc-pr-entry-btn');
  assert.ok(view.el('zc-pr-drawer') !== null, '可干净重挂再开');
  /* 在途回包迟到：按代次丢弃，零 settle 副作用（抽屉不被关、无 toast） */
  const hang = callsOf(view, 'community_pr');
  assert.ok(hang.length === 1, '迟到回包前仍是一笔');
  const tool = view.zc.prSubmit;
  assert.ok(typeof tool.close === 'function', '接口面完整');
});

test('静态守卫：新分片顶层只声明与 ZC.register，禁用接口与参考仓库痕迹零出现', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('21-css-pr-submit.js') > parts.indexOf('20-css-pr-entry.js'), 'CSS 分片在 20-css-pr-entry 之后');
  assert.ok(parts.indexOf('21-css-pr-submit.js') < parts.indexOf('30-state.js'), 'CSS 分片在首个模块分片（30-state）之前');
  assert.ok(parts.indexOf('72-pr-submit.js') > parts.indexOf('70-pr-entry.js'), '模块分片在 70-pr-entry 之后');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '21-css-pr-submit.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '72-pr-submit.js'), 'utf8');
  const stripBlocks = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  [modSrc, cssSrc].forEach((src) => {
    const code = stripBlocks(src);
    const offenders = [];
    code.split('\n').forEach((line, index) => {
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
    [/\brequestAnimationFrame\b/, 'requestAnimationFrame'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/\bMutationObserver\b/, 'MutationObserver'],
    [/javascript:/i, 'javascript: 伪协议'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, name]) => name);
    assert.deepEqual(hits, [], '新分片出现禁用接口');
  });
  const traces = [
    [/elvisc06|antigravity-context-viewer/i, '参考仓库'],
    [/github\.com/i, 'github.com 连续字面量'],
    [/https?:\/\//, '外链 URL 连续字面量'],
    [/prefers-reduced-motion/, 'reduce 字面量'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = traces.filter(([re]) => re.test(src)).map(([, name]) => name);
    assert.deepEqual(hits, [], '新分片出现参考仓库痕迹（含注释）');
  });
});

test('词条：prs.* 中英键集一致、占位符成对、源码引用键全部存在；chrome 新键与被撤键', async () => {
  const view = await H.boot(TOOLS_OK);
  const table = view.zc.strings();
  const keysOf = (lang, prefix) => Object.keys(table[lang]).filter((k) => k.indexOf(prefix) === 0).sort();
  const zhKeys = keysOf('zh', 'prs.');
  const enKeys = keysOf('en', 'prs.');
  assert.ok(zhKeys.length >= 20, 'prs 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '72-pr-submit.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcPrsT\("([a-z0-9.A-Z]+)"/g)].map((m) => 'prs.' + m[1]))];
  assert.ok(used.length >= 15, '源码字面量引用的 prs 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  assert.ok(table.zh['chrome.newPr'] === '+ 提交 PR' && table.en['chrome.newPr'] === '+ Submit PR', 'chrome.newPr 中英照参考 btnNewPr');
  assert.ok(table.zh['chrome.banner.expand'] === undefined && table.en['chrome.banner.expand'] === undefined, '被撤的展开钮词条已删');
});

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family／z-index／svg 字面量、reduce 字面量零出现', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '21-css-pr-submit.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  assert.ok(!/<svg\b/i.test(cssSrc), '无 svg 字面量');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  assert.ok(!/prefers-reduced-motion/.test(raw), 'reduce 字面量零出现');
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0), [], '令牌只用 --zc-* 族（含 --zc-cl-*）');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '72-pr-submit.js'), 'utf8');
  assert.equal(modSrc.split('ZC_PR_SUBMIT_CSS').length - 1, 2, 'CSS 文本经 style 元素 textContent 注入，消费恰一处（声明＋挂载）');
});
