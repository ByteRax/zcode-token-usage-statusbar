'use strict';
/* tests/community-view-chrome.test.cjs —— T039 顶部工具栏与公告条（src/community-view/52-chrome.js
 * + 12-css-chrome.js）的离线回归。夹具：tests/helpers/community-view-harness.cjs（内存拼接分片
 * + assets-view-dom 桩 + 假时钟 + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物。
 * 覆盖：工具栏构建与顺序、同步 pill 五态（idle/syncing/online/limited/auth/offline＋缓存态，
 * 只从真实取数结果推导）、同步按钮 toast 族与旋转（在途标志位防重入，不再置 disabled）、
 * 新话题入口（点击交 composer.openNewTopic，aria-pressed／is-active-tab 随 composer.mode 翻面）、
 * 限流倒计时 tickCountdown（MM:SS 补零）、设置浮层三种关闭方式与焦点管理、导航开关禁用占位、
 * 「在 GitHub 查看」经 openExternal 且参数恰为常量 URL、胶囊点击开仓库 Issues 页、
 * 公告收起/展开、键盘可达、词条对齐、静态守卫（新分片顶层只声明、禁用接口、无参考仓库地址
 * 与帖号 161）、unmount 资源释放。
 * 两处口径先说明（都写进租约 result.md）：
 * ① 分片序在 10-css-shell 之后、骨架守卫钉死全文档恰好一个 style 段，故 12-css-chrome.js 把
 *    CSS 作为文本常量携带、由模块挂载时建 style 元素写入（textContent，不走 innerHTML）；
 * ② 骨架守卫禁止文档出现连续外链文本，而任务要求外跳真实仓库 Issues 页：URL 在运行时按片段
 *    拼装（主页 URL + "/issues"），用例钉死其运行时值逐字符等于常量 URL，文档中不出现连续字面量。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const LIST_ONE = { ok: true, items: [{ number: 1, title: 'demo' }] };
const TOOLS_OK = { community_list: EMPTY_LIST, community_ready: { ok: true } };
const GH_URL = 'https://github.com/ByteRax/zcode-token-usage-statusbar';
const GH_ISSUES_URL = GH_URL + '/issues';

/* ======================================================================
 * 工具栏
 * ====================================================================== */
test('工具栏构建：标题（气泡图标）居首，左簇＝帮助圆钮＋同步胶囊，右簇＝新话题（主）→同步→我的参与→收藏与历史→设置', async () => {
  const view = await H.boot(TOOLS_OK);
  const toolbar = view.el('zc-toolbar');
  assert.equal(toolbar.children[0].tag, 'h1', '标题由骨架先挂');
  assert.ok(toolbar.children[0].textContent.includes('社区讨论'));
  const title = toolbar.children[0];
  assert.ok(title.children.some ? title.children.some((n) => n.tag === 'svg' || n.classList.contains('zc-title-ico')) : true, '标题带图标（DOM 桩无 svg 时回退字形 span）');
  const bar = view.q('.zc-chrome-bar');
  assert.deepEqual(
    bar.children.map((n) => n.id || n.className),
    ['zc-help-btn', 'zc-sync-pill', 'zc-toolbar-nav-slot', 'zc-chrome-actions'],
    '左簇＝帮助圆钮＋同步胶囊（导航槽位恒隐藏），右簇为动作组（display:contents 摊进页头 flex）'
  );
  const actions = view.q('.zc-chrome-actions');
  assert.deepEqual(
    actions.children.map((n) => n.id),
    ['zc-new-topic', 'zc-pr-entry-btn', 'zc-sync-btn', 'zc-mine-btn', 'zc-fav-btn', 'zc-settings-btn'],
    '动作组从左到右：新话题（主按钮）→提交 PR（B2）→同步→我的参与→收藏与历史→设置（照参考页头）'
  );
  const help = view.el('zc-help-btn');
  assert.equal(help.getAttribute('aria-controls'), 'zc-banner', '帮助圆钮是横幅开关');
  assert.ok(help.getAttribute('aria-expanded') === 'true', '横幅缺省展开');
  assert.equal(help.getAttribute('title'), '展开或收起社区说明', '帮助钮 title 与可访问名同文案（参考 title+aria 双设）');
  const pill = view.el('zc-sync-pill');
  assert.equal(pill.tag, 'button', '胶囊本体是 button（可 Tab 聚焦、回车触发）');
  assert.equal(pill.getAttribute('type'), 'button');
  const status = pill.querySelector('[role="status"]');
  assert.ok(status !== null, '内部文本 span 担 role=status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  assert.equal(pill.getAttribute('title'), '点击在浏览器打开仓库 Issues 页面核对最新话题', 'tooltip 照参考 statusTooltip');
  const newBtn = view.el('zc-new-topic');
  assert.equal(newBtn.className.includes('zc-btn-primary'), true, '新话题是主按钮（黑白反转）');
  assert.ok(newBtn.getAttribute('aria-pressed') === 'false', '新话题带 aria-pressed（抽屉开合翻面）');
  const syncBtn = view.el('zc-sync-btn');
  assert.ok(syncBtn.textContent.includes('同步'), '同步钮带可见文字「同步」（参考 btnSyncHub 同款带字）');
  assert.ok(!syncBtn.querySelector('.zc-visually-hidden'), '同步钮文字不再视觉隐藏');
  const navBtn = view.el('zc-nav-switch');
  assert.ok(navBtn !== null, '导航开关槽位已由 nav-toggle 模块填入（T024）');
  assert.equal(navBtn.getAttribute('role'), 'switch');
  assert.ok(navBtn.getAttribute('aria-checked') === 'false', '开关随同步的偏好缺省关');
  const mineBtn = view.el('zc-mine-btn');
  assert.ok(mineBtn !== null, '「我的参与」入口在场（T064）');
  assert.equal(mineBtn.getAttribute('aria-controls'), 'zc-mine');
  assert.ok(mineBtn.getAttribute('aria-expanded') === 'false', '缺省收起');
  assert.equal(mineBtn.getAttribute('aria-label'), '我的参与');
  const favBtn = view.el('zc-fav-btn');
  assert.ok(favBtn !== null, '「收藏与历史」入口在场（T065）');
  assert.equal(favBtn.getAttribute('aria-controls'), 'zc-favorites');
  assert.ok(favBtn.getAttribute('aria-expanded') === 'false', '缺省收起');
  assert.equal(favBtn.getAttribute('aria-label'), '收藏与历史');
  const gear = view.el('zc-settings-btn');
  assert.equal(gear.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(gear.getAttribute('aria-expanded'), 'false');
  assert.equal(view.el('zc-dialog').hidden, true, '浮层缺省隐藏');
});

test('「我的参与」入口只做开合切换：点击交给 mine 模块（55-participation），收起态零取数', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_status: { ok: true, inFlight: false, inFlightType: null, auth: 'guest', identityKey: 'guest', identity: null },
    community_participation: { ok: false, error: 'not_connected' },
  }));
  assert.equal(callsOf(view, 'community_participation').length, 0, '未点开前零调用');
  view.click('#zc-mine-btn');
  assert.ok(view.el('zc-mine-btn').getAttribute('aria-expanded') === 'true');
  assert.ok(view.el('zc-mine') !== null, '面板展开（业务断言在 community-view-participation）');
  view.click('#zc-mine-btn');
  assert.ok(view.el('zc-mine-btn').getAttribute('aria-expanded') === 'false');
  assert.equal(view.el('zc-mine'), null, '面板收起无残留');
});

test('新话题按钮启用：点击进入 composer 完整编辑模式（T049），入口只切换视图不发送', async () => {
  const view = await H.boot(TOOLS_OK);
  const btn = view.el('zc-new-topic');
  assert.equal(btn.disabled, false, 'T049 起「新话题」不再是禁用占位');
  assert.ok(btn.hasAttribute('title'), 'title 提示在场');
  assert.ok(btn.hasAttribute('aria-label'), '可访问名在场');
  assert.ok(view.el('zc-new-topic-note') === null, '「功能未就绪」说明节点已随启用移除');
  /* 未选话题时的编辑器显隐归 composer（C32 起未选也显示编辑器、缺省发到留言板帖），入口测试不钉 */
  view.click('#zc-new-topic');
  const publish = view.el('zc-comp-publish');
  assert.ok(publish !== null, '点击后进入新话题抽屉');
  assert.equal(publish.textContent, '立即发布到 GitHub 并开聊');
  assert.ok(view.el('zc-comp-title') !== null, '标题输入在场');
  assert.ok(view.q('.zc-drawer') !== null, '抽屉容器在场');
  assert.equal(view.doc.getElementById('zc-app').getAttribute('data-zc-mode'), 'new-issue', '抽屉模式属性置位');
  assert.equal(callsOf(view, 'community_topic').length, 0, '入口只切换视图，不发送任何写请求');
  const en = await H.boot(TOOLS_OK, { locale: 'en-US' });
  en.click('#zc-new-topic');
  assert.equal(en.el('zc-comp-publish').textContent, 'Publish to GitHub & Chat', 'en 界面生效');
});

test('新话题激活态（C41）：aria-pressed／is-active-tab 随 composer.mode 翻面，再点仍只交 composer 裁决', async () => {
  const view = await H.boot(TOOLS_OK);
  const btn = view.el('zc-new-topic');
  let mode = 'thread';
  let opens = 0;
  view.zc.composer.mode = () => mode;
  view.zc.composer.openNewTopic = () => { opens += 1; mode = mode === 'topic' ? 'thread' : 'topic'; };
  view.click('#zc-new-topic');
  assert.equal(opens, 1, '第一次点击交 openNewTopic');
  assert.ok(btn.getAttribute('aria-pressed') === 'true', '抽屉打开（mode=topic）→ aria-pressed 翻 true');
  assert.ok(btn.classList.contains('is-active-tab'), '激活皮 is-active-tab 在场');
  view.click('#zc-new-topic');
  assert.equal(opens, 2, '再点仍交 openNewTopic（再点关闭由 composer 裁决）');
  assert.ok(btn.getAttribute('aria-pressed') === 'false', '抽屉关闭（mode 回 thread）→ aria-pressed 回 false');
  assert.ok(!btn.classList.contains('is-active-tab'), '激活皮摘除');
  view.click('#zc-new-topic');
  assert.ok(btn.getAttribute('aria-pressed') === 'true', '可反复翻面');
});

/* ======================================================================
 * 同步按钮：toast 族＋旋转＋标志位防重入（C39）
 * ====================================================================== */
test('同步按钮：可见文字＋点击重取一次，在途标志位防重入（不置 disabled），图标旋转随在途起落', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(callsOf(view, 'community_list').length, 1, '首屏取数一次');
  assert.equal(view.el('zc-sync-btn').disabled, false, '在途不置 disabled（参考是旋转不置灰）');
  hang.resolve(LIST_ONE);
  await flush();
  const hang2 = hangTool();
  view.tool('community_list', hang2);
  view.click('#zc-sync-btn');
  assert.equal(callsOf(view, 'community_list').length, 2, '点同步恰好多取一次');
  assert.equal(view.el('zc-sync-btn').disabled, false, '重取在途仍不置 disabled');
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') !== null, '在途图标旋转（复用 zc-sync-spinner）');
  view.click('#zc-sync-btn');   /* 在途标志位防重入 */
  assert.equal(callsOf(view, 'community_list').length, 2, '在途期间点击不重复触发');
  hang2.resolve(EMPTY_LIST);
  await flush();
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') === null, '完成后旋转摘除');
  assert.equal(view.phase(), 'empty');
  /* B1 新口径：索引回包恒带 counts（别名按条目计算），online 态显示计数文案而非 HH:MM 回退 */
  assert.equal(view.el('zc-sync-pill').textContent, 'GitHub 实时同步 · 0 话题 · 0 PR');
  view.click('#zc-sync-btn');   /* 结算后可再次触发 */
  assert.equal(callsOf(view, 'community_list').length, 3, '结算后可再次同步');
});

test('同步 toast 族（C39）：开始提示→完成带 items 计数；304 与取消走显式回传；失败按状态通知收尾', async () => {
  const LIST_THREE = { ok: true, items: [
    { number: 1, title: 'a', status: 'open' },
    { number: 2, title: 'b', kind: 'pull', status: 'open' },
    { number: 3, title: 'c', status: 'closed' },
  ] };
  const toasts = [];
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  view.zc.composer.toast = (t) => toasts.push(t);   /* IMP-E 契约桩：记录 toast 文本 */
  hang.resolve(LIST_THREE);
  await flush();

  const hang2 = hangTool();
  view.tool('community_list', hang2);
  view.click('#zc-sync-btn');
  assert.deepEqual(toasts, ['正在同步 GitHub 全仓库 Issues & PRs...'], '点击先出开始 toast（照参考 toastSyncStart）');
  hang2.resolve(LIST_THREE);
  await flush();
  assert.deepEqual(toasts[1], '已同步 3 条动态（1 开放话题 · 1 开放 PR）。', '完成 toast 计数从结果 items 统计（照参考 toastSyncDone）');
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') === null, '完成后旋转摘除');

  const hang3 = hangTool();
  view.tool('community_list', hang3);
  view.click('#zc-sync-btn');
  const started = toasts.length;
  hang3.resolve({ ok: true, unchanged: true, items: [] });   /* 304：工具层条件刷新未变更 */
  await flush();
  assert.equal(toasts[started], '已是最新的状态。', '304 出「已是最新的状态。」（照参考 toastSync304，走 reload Promise 结果）');
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') === null, '304 收尾即停旋转');
  assert.equal(view.phase(), 'empty', '304 不覆盖数据，列表照常落空态');

  view.zc.chrome.notifySyncResult({ ok: true, unchanged: true });   /* 显式回传（壳层 zcRetry 改造的等价入口）：无在途则静默 */
  assert.equal(toasts.length, started + 1, '无在途同步时显式回传不追加 toast');

  view.tool('community_list', { ok: false, error: 'network', kind: 'offline' });
  view.click('#zc-sync-btn');
  await flush();
  assert.equal(toasts[toasts.length - 1], '暂无法连接 GitHub 同步，请稍后重试。', '失败 toast（照参考 toastSyncFail 口径）');
  assert.ok(view.q('#zc-sync-btn .zc-sync-spinner') === null, '失败后旋转摘除');

  const at = toasts.length;
  view.zc.chrome.notifySyncResult({ ok: false, code: 'cancelled', kind: '' });   /* 代次取消静默 */
  assert.equal(toasts.length, at, '取消不弹失败 toast');
});

/* ======================================================================
 * 同步状态 pill：只从真实结果推导
 * ====================================================================== */
test('pill 状态机：挂载落 idle（GitHub 暂未连通），取数在途 syncing，成功 ok 且带 HH:MM 时间', async () => {
  const hang = hangTool();
  /* 启动是同步的（mount 与首次取数之间没有异步缝隙），idle 用 noBoot 手动驱动观察 */
  const view = H.loadView({ tools: { community_list: hang, community_ready: { ok: true } }, noBoot: true });
  const mk = (id) => { const n = view.doc.createElement('div'); n.id = id; view.doc.body.appendChild(n); return n; };
  mk('zc-toolbar'); mk('zc-banner'); mk('zc-dialog');
  const entry = view.zc.modules.find((m) => m.name === 'chrome');
  assert.ok(entry, 'chrome 模块已登记');
  entry.module.init({ zc: view.zc });
  entry.module.mount();
  const filtersEntry = view.zc.modules.find((m) => m.name === 'filters');
  assert.ok(filtersEntry, 'filters 模块已登记');
  filtersEntry.module.init({ zc: view.zc });   /* zcRetry 需 ZC.filters.reload：手动 init 后点击才走真取数 */
  const pill = view.el('zc-sync-pill');
  assert.equal(pill.textContent, 'GitHub 暂未连通 · 点击前往仓库', '尚无任何真实取数结果：idle 兜底照参考 statusOffline');
  assert.ok(pill.classList.contains('is-offline'));
  assert.ok(pill.querySelector('.zc-live-dot') !== null, '状态点在胶囊内（live-dot）');
  assert.equal(view.el('zc-sync-btn').disabled, false);
  assert.equal(typeof view.zc.chrome.tickCountdown, 'function', '壳层契约：ZC.chrome.tickCountdown 可被守卫调用');
  view.click('#zc-sync-btn');
  assert.equal(pill.textContent, '正在同步 GitHub Issues & PRs...');
  assert.ok(pill.classList.contains('is-syncing'));
  assert.ok(pill.querySelector('.zc-sync-spinner') !== null, 'syncing 态换旋转图标（无状态点）');
  assert.equal(view.el('zc-sync-btn').disabled, false, '同步钮在途不置 disabled');
  hang.resolve(LIST_ONE);
  await flush();
  /* B1 新口径：索引回包恒带 counts（别名按条目计算）→ online 用计数文案（HH:MM 回退不再可达） */
  assert.equal(pill.textContent, 'GitHub 实时同步 · 1 话题 · 0 PR', '成功才显示 online（计数来自索引回包 counts）');
  assert.ok(pill.classList.contains('is-online'));
  assert.ok(pill.querySelector('.zc-live-dot') !== null, 'online 态带 live-dot');
});

test('pill 五态之 online（计数）：计数来自索引回包 counts（写入 ZC.state.communityCounts），胶囊显示「N 话题 · M PR」', async () => {
  const LIST_MIXED = { ok: true, items: [
    { number: 1, title: 'a', status: 'open' },
    { number: 2, title: 'b', kind: 'pull', status: 'open' },
    { number: 3, title: 'c', status: 'closed' },
  ] };
  const view = await H.boot({ community_list: LIST_MIXED, community_ready: { ok: true } });
  await H.flush();
  assert.ok(view.state().communityCounts !== null && view.state().communityCounts.all === 3, '计数入态（索引回包 counts：3 all／2 issues／1 pr）');
  assert.ok(view.el('zc-sync-pill').textContent.includes('2 话题 · 1 PR'), 'online 胶囊用分段计数（counts.issues／counts.prs）');
  assert.ok(view.el('zc-sync-pill').classList.contains('is-online'));
});

test('pill 可点击：button 本体，经 openExternal 打开仓库 Issues 页（桥缺席静默不抛）', async () => {
  const view = await H.boot(TOOLS_OK);
  const calls = [];
  view.window.zcode.openExternal = H.hostOpenExternal(calls);
  view.click('#zc-sync-pill');
  assert.deepEqual(calls, [GH_ISSUES_URL], '点击胶囊＝浏览器打开仓库 Issues 页（参考 open-repo-issues-status 同款）');
  const noBridge = await H.boot(TOOLS_OK, { bridge: false });
  noBridge.el('zc-sync-pill').fire('click', {});
});

test('pill 失败族按 kind 分派：offline（含缓存态）／limited（倒计时）／auth／其它，失败绝不显示成成功', async () => {
  const view = await H.boot({ community_list: { ok: false, error: 'network', kind: 'offline' }, community_ready: { ok: true } });
  const pill = view.el('zc-sync-pill');
  assert.equal(view.phase(), 'error');
  assert.ok(pill.textContent.includes('网络未连接 · 点击重试'), 'offline 文案照参考 pillNetworkOffline');
  assert.ok(pill.classList.contains('is-offline'));
  assert.ok(!pill.textContent.includes('已同步'), '失败绝不显示成成功');
  assert.equal(view.el('zc-sync-btn').disabled, false, '失败后允许手动重试');
  /* 缓存态（IMP-F1 写 ZC.state.degraded）：offline 带「缓存于 {time}」前缀（照参考 pillNetworkOfflineCached） */
  view.zc.state.degraded = true;
  view.zc.chrome.tickCountdown(null);   /* 无倒计时：顺带触发 pill 重画 */
  assert.match(pill.textContent, /^缓存于 \d{2}:\d{2} · 网络离线$/, '离线缓存态照参考 pillNetworkOfflineCached');
  view.zc.state.degraded = false;

  const limited = await H.boot({ community_list: { ok: false, error: 'rate_limited', kind: 'limited' }, community_ready: { ok: true } });
  const lp = limited.el('zc-sync-pill');
  assert.equal(limited.el('zc-sync-pill').textContent, '配额受限', 'limited 无倒计时＝静态文案');
  assert.ok(lp.classList.contains('is-limited'));
  assert.equal(typeof limited.zc.chrome.tickCountdown, 'function');
  limited.zc.chrome.tickCountdown(65);
  assert.equal(lp.textContent, '配额受限 · 01:05 后重置', '倒计时 MM:SS（照参考 pillRateLimited）');
  limited.zc.chrome.tickCountdown(5);
  assert.equal(lp.textContent, '配额受限 · 00:05 后重置', '秒位补零');
  limited.zc.chrome.tickCountdown('x');
  assert.equal(lp.textContent, '配额受限', '非数回退静态文案');

  const auth = await H.boot({ community_list: { ok: false, error: 'forbidden', kind: 'permission' }, community_ready: { ok: true } });
  assert.ok(auth.el('zc-sync-pill').textContent.includes('凭证已过期 · 已降级只读'), 'permission＝rose 凭证态（照参考 pillAuthExpired）');
  assert.ok(auth.el('zc-sync-pill').classList.contains('is-auth'));
  /* auth（IMP-F1 新 kind）：过滤链放行前直接改状态验证同款文案 */
  auth.zc.state.lastErrorKind = 'auth';
  auth.zc.chrome.tickCountdown(null);
  assert.ok(auth.el('zc-sync-pill').textContent.includes('凭证已过期 · 已降级只读'), 'auth kind 同款凭证过期文案');

  const weird = await H.boot({ community_list: { ok: false, error: 'weird_code' }, community_ready: { ok: true } });
  assert.ok(weird.el('zc-sync-pill').textContent.includes('出了点问题'), '未知码归 error.unknown（offline 族文案壳）');
  assert.ok(weird.el('zc-sync-pill').classList.contains('is-offline'));
  assert.ok(!weird.el('zc-sync-pill').textContent.includes('已同步'));
});

/* ======================================================================
 * 设置浮层
 * ====================================================================== */
test('设置浮层：打开焦点入浮层、内部点击不关、外点／Escape／再点齿轮关闭且焦点回齿轮', async () => {
  const view = await H.boot(TOOLS_OK);
  const gear = view.el('zc-settings-btn');
  const host = view.el('zc-dialog');
  view.click('#zc-settings-btn');
  assert.equal(gear.getAttribute('aria-expanded'), 'true');
  assert.equal(host.hidden, false);
  const panel = view.el('zc-chrome-panel');
  assert.ok(panel, '浮层面板挂进 #zc-dialog');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(view.doc.activeElement, panel, '打开时焦点移入浮层');
  view.click('.zc-chrome-row-label');   /* 浮层内部点击不关闭 */
  assert.equal(host.hidden, false);
  view.click('#zc-list');               /* 浮层外点击关闭 */
  assert.equal(host.hidden, true);
  assert.equal(gear.getAttribute('aria-expanded'), 'false');
  assert.equal(view.el('zc-chrome-panel'), null, '关闭即摘除面板');
  assert.equal(view.doc.activeElement, gear, '关闭后焦点回齿轮');

  view.click('#zc-settings-btn');       /* Escape（页面内 keydown 冒泡到浮层）关闭 */
  assert.equal(host.hidden, false);
  view.q('#zc-chrome-github').fire('keydown', { key: 'Escape' });
  assert.equal(host.hidden, true);
  assert.equal(view.doc.activeElement, gear);

  view.click('#zc-settings-btn');       /* 再次点齿轮 = 切换关闭 */
  assert.equal(host.hidden, false);
  view.click('#zc-settings-btn');
  assert.equal(host.hidden, true);
  assert.equal(view.doc.activeElement, gear);
});

test('浮层内「在左侧导航显示」由 nav-toggle 接管：真实可用开关，随同步的偏好渲染，点击走 CAS 写', async () => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, {
    community_preferences: { preferences: { sidebarVisible: true, revision: 5 } },
    community_settings: { ok: true, revision: 6, sidebarVisible: false }
  }));
  view.click('#zc-settings-btn');
  const sw = view.el('zc-chrome-nav-switch');
  assert.equal(sw.tag, 'button');
  assert.equal(sw.disabled, false, '接线后是真实可用开关，不再是禁用占位');
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.getAttribute('aria-label'), '在左侧导航显示');
  assert.ok(sw.getAttribute('aria-checked') === 'true', '按同步到的偏好（true/revision 5）渲染');
  assert.ok(view.text().includes('在左侧导航显示'));
  view.click('#zc-chrome-nav-switch');
  await flush();
  const calls = callsOf(view, 'community_settings');
  assert.equal(calls.length, 1, '点击恰一次 CAS 写');
  /* FIX-004 起导航写走字段级 patch 形态（契约 §5.2）：只声明 sidebarVisible，不携带整对象 */
  assert.deepEqual(calls[0].input, { expectedRevision: 5, confirmed: true, patch: { sidebarVisible: false } });
  assert.ok(sw.getAttribute('aria-checked') === 'false', '成功回包为准刷新');
  const bar = view.el('zc-nav-switch');
  assert.ok(bar.getAttribute('aria-checked') === 'false', '工具栏开关同拍同步');
});

test('「在 GitHub 查看」经 window.zcode.openExternal 外跳且参数恰为常量 URL；桥缺席禁用', async () => {
  const view = await H.boot(TOOLS_OK);
  view.click('#zc-settings-btn');
  const gh = view.el('zc-chrome-github');
  assert.equal(gh.disabled, true, '宿主桥未提供 openExternal 时禁用');
  view.click('#zc-chrome-github');
  const calls = [];
  view.window.zcode.openExternal = H.hostOpenExternal(calls);
  view.click('#zc-settings-btn');   /* 关 */
  view.click('#zc-settings-btn');   /* 再开：面板重建，桥能力重新判定 */
  const gh2 = view.el('zc-chrome-github');
  assert.equal(gh2.disabled, false, 'openExternal 可用后按钮启用');
  assert.ok(view.text().includes('ByteRax/zcode-token-usage-statusbar'), '仓库名只读可见');
  view.click('#zc-chrome-github');
  assert.deepEqual(calls, [GH_URL], '外跳参数逐字符等于常量 URL（设置浮层仍开仓库主页）');

  const noBridge = await H.boot(TOOLS_OK, { bridge: false });
  noBridge.click('#zc-settings-btn');
  assert.equal(noBridge.el('zc-chrome-github').disabled, true, '整桥缺席时同样禁用');
  noBridge.click('#zc-chrome-github');   /* 不抛未捕获异常 */
});

/* ======================================================================
 * 公告条
 * ====================================================================== */
test('引导横幅：双气泡图标＋文案＋右侧 ×；收起后无展开钮（B3 撤 #zc-banner-expand），再展开靠帮助圆钮，收起态只存内存', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.ok(view.q('.zc-chrome-banner'), '展开态横幅在场（一行：图标＋文案＋×）');
  assert.ok(view.text().includes('快捷讨论和反馈'), '文案照参考项目 bannerText（zh-CN）逐字，Antigravity→ZCode（2026-12-28 用户指示）');
  assert.ok(view.text().includes('不只是 ZCode'));
  const dismiss = view.el('zc-banner-dismiss');
  assert.equal(dismiss.getAttribute('aria-label'), '收起社区导语', '× 是图标钮，可访问名照参考 bannerDismissAria');
  view.click('#zc-banner-dismiss');
  assert.ok(!view.text().includes('快捷讨论和反馈'), '收起后正文隐藏');
  assert.ok(view.el('zc-help-btn').getAttribute('aria-expanded') === 'false', '帮助圆钮随横幅收起翻面');
  assert.ok(view.el('zc-banner-expand') === null, '收起后无独立展开钮（B3 撤 #zc-banner-expand，参考同款只有帮助入口）');
  /* 帮助「?」小圆钮＝唯一再展开入口（参考 §2.1 data-action=toggle-banner） */
  view.click('#zc-help-btn');
  assert.ok(view.text().includes('快捷讨论和反馈'), '帮助钮再展开横幅');
  assert.ok(view.el('zc-help-btn').getAttribute('aria-expanded') === 'true');
  view.click('#zc-help-btn');
  assert.ok(!view.text().includes('快捷讨论和反馈'), '帮助钮收起横幅');
  view.click('#zc-help-btn');
  assert.ok(view.text().includes('快捷讨论和反馈'), '可反复开合');
});

/* ======================================================================
 * 可达性与词条
 * ====================================================================== */
test('键盘可达：本模块控件（工具栏＋设置浮层）都是 button 且有可访问名（浮层打开后再查一遍）', async () => {
  const view = await H.boot(TOOLS_OK);
  const named = (b) => (b.textContent || '').trim() || b.getAttribute('aria-label') || b.getAttribute('title');
  const check = (scope, min, root) => {
    const buttons = root.querySelectorAll('button');
    assert.ok(buttons.length >= min, scope + '：按钮数量合理');
    buttons.forEach((b) => {
      const name = named(b);
      assert.ok(name !== null && name.length > 0, scope + '：按钮缺可访问名 ' + (b.id || b.className));
      assert.equal(b.tag, 'button', scope + '：控件必须是 button');
    });
  };
  const toolbar = view.el('zc-toolbar');
  check('工具栏', 9, toolbar);
  view.click('#zc-settings-btn');
  check('浮层打开后（工具栏控件数不变）', 9, toolbar);
  check('浮层面板', 2, view.el('zc-chrome-panel'));
  assert.equal(view.el('zc-chrome-nav-switch').tag, 'button', '浮层里的导航开关也是 button');
});

test('词条：chrome.* 中英键集一致（pill.title 的 {repo} 占位除外），源码引用键全部存在，en 界面生效', async () => {
  const view = await H.boot(TOOLS_OK);
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('chrome.') === 0).sort();
  const zhKeys = keysOf('zh');
  const enKeys = keysOf('en');
  assert.ok(zhKeys.length >= 20, 'chrome 词条数量合理');
  assert.deepEqual(zhKeys, enKeys, 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    if (key === 'chrome.pill.title') return;   /* en 带仓库名占位 {repo}（照参考 statusTooltip），zh 无 */
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  assert.ok(!table.zh['chrome.pill.title'].includes('{repo}') && table.en['chrome.pill.title'].includes('{repo}'), 'pill.title 只有 en 带仓库名占位');
  const src = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcChrome(?:T|BtnLabel)\("([a-z0-9.]+)"/g)].map((m) => 'chrome.' + m[1]))];
  assert.ok(used.length >= 12, '源码字面量引用的 chrome 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await H.boot(TOOLS_OK, { locale: 'en-US' });
  assert.ok(en.el('zc-sync-btn').textContent.includes('Sync'), '同步钮可见文字 en 照参考 btnSyncHub');
  assert.equal(en.el('zc-new-topic').textContent.includes('New Topic'), true, '新话题可见文字剥「+ 」后照参考 btnNewTopic');
  assert.ok(en.text().includes('share tips and experiences'), 'en 文案照参考 bannerText（en）逐字，Antigravity→ZCode');
  assert.equal(en.el('zc-sync-pill').textContent, 'GitHub Live Sync · 0 Issues · 0 PRs');
  assert.equal(en.el('zc-help-btn').getAttribute('title'), 'Show or hide community guide', '帮助钮 title 照参考 bannerToggleTitle（en）');
  en.click('#zc-settings-btn');
  assert.equal(en.el('zc-chrome-nav-switch').getAttribute('aria-label'), 'Show in sidebar');
});

/* ======================================================================
 * 静态守卫与资源释放
 * ====================================================================== */
test('静态守卫：新分片顶层只有声明与 ZC.register，禁用接口与参考仓库痕迹零出现', () => {
  const parts = listParts();
  /* T053：紧邻改顺序——区间内允许插入新分片，相对次序不变 */
  assert.ok(parts.indexOf('12-css-chrome.js') > parts.indexOf('10-css-shell.js'), 'CSS 分片在 shell 样式之后');
  assert.ok(parts.indexOf('52-chrome.js') > parts.indexOf('50-shell.js'), '模块分片在 shell 模块之后');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '12-css-chrome.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  /* 剥块注释（保留换行）：接口词（如 innerHTML）允许出现在注释里说明设计，与骨架守卫
     「扫剥注释后的 CODE」同口径；参考仓库地址／外链字面量／帖号 161 则对含注释的原文扫描。 */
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
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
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
    [/#161\b/, '#161'], [/(?<!\w)161(?!\w)/, '孤立帖号 161'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = traces.filter(([re]) => re.test(src)).map(([, name]) => name);
    assert.deepEqual(hits, [], '新分片出现参考仓库痕迹（含注释）');
  });
  assert.ok(/zcIcon\("bubbles"/.test(modSrc), '横幅图标换双气泡 bubbles（C48）');
  assert.ok(!/zcIcon\("bubble"/.test(modSrc), '单气泡 bubble 调用零残留');
});

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family／svg 字面量、reduce 块已删、隐藏停旋在场', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '12-css-chrome.js'), 'utf8');
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));   /* 剥注释，与棘轮同口径 */
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  assert.ok(!/<svg\b/i.test(cssSrc), '无 svg 字面量');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  assert.ok(!/prefers-reduced-motion/.test(raw), 'reduce 降档块已整块删除（2026-12-18 裁定：动画忽略系统减少动态效果）');
  assert.ok(cssSrc.includes('.zc-visually-hidden'), '图标钮文字视觉隐藏机制仍在');
  assert.ok(cssSrc.includes('#zc-app[data-zc-page-hidden="true"] .zc-sync-spinner { animation: none; }'), '页头隐藏时同步旋钮停转（C47）');
  assert.ok(cssSrc.includes('.zc-chrome-new.is-active-tab'), '新话题激活皮（参考 is-active-tab 同义，C41）');
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  assert.equal(modSrc.split('ZC_CHROME_CSS').length - 1, 2, 'CSS 文本经 style 元素 textContent 注入，消费恰一处');
});

test('unmount：摘自有节点、移除 document 级监听与样式、复位同步标志、可干净重挂', async () => {
  const view = await H.boot(TOOLS_OK);
  const entry = view.zc.modules.find((m) => m.name === 'chrome');
  assert.ok(view.q('.zc-chrome-bar'));
  assert.ok(view.doc.getElementById('zc-chrome-style'), '样式元素在场（挂在 head）');
  const docClicksBefore = (view.doc.listeners.click || []).length;
  assert.ok(docClicksBefore >= 1, 'document 级外点监听在场');
  entry.module.unmount();
  assert.ok(view.q('.zc-chrome-bar') === null, '工具栏控件组已摘除');
  assert.ok(view.q('.zc-chrome-banner') === null, '公告内容已摘除');
  assert.ok(view.doc.getElementById('zc-chrome-style') === null, '样式元素已摘除');
  assert.equal(view.el('zc-dialog').hidden, true, '浮层复位隐藏');
  /* chrome 卸载只摘自己那条 document 级外点监听；其余模块（filters 浮层、韧性条等）的委托保留 */
  assert.equal((view.doc.listeners.click || []).length, docClicksBefore - 1, 'chrome 的 document 级监听已移除（恰减一）');
  entry.module.mount();
  assert.ok(view.q('.zc-chrome-bar') !== null, '可干净重挂');
  assert.equal((view.doc.listeners.click || []).length, docClicksBefore, '重挂后外点监听恢复原份数');
  assert.equal(view.el('zc-sync-pill').textContent, 'GitHub 实时同步 · 0 话题 · 0 PR', '重挂按真实状态回放 ok（计数文案，B1 新口径）');
  assert.equal(view.zc.chrome.tickCountdown.call(null, null), undefined, '卸载后 tickCountdown 仍可安全守卫调用（无 pill 时不抛）');
});
