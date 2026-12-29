'use strict';
/* tests/community-view-participation.test.cjs —— T064「我的参与」面板（src/community-view/
 * 55-participation.js + 61-css-participation.js + 52-chrome.js 入口）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物。
 * 覆盖：工具栏入口开合与 aria-expanded、三分页签与请求矩阵（kind/page/perPage 逐字段）、
 * 未登录本地落 guest 提示且零取数请求、连接入口（成功重读／失败留在 guest 带原因）、
 * 分页（上一页／下一页边界、hasNext、页码文案）、点击卡片走既有选中链、切换账号清空回第 1 页、
 * cancelled 迟到回包静默、unmount 零残留（面板／样式／监听／在途）、静态守卫（顶层声明、
 * 零周期定时器、零裸色、无 eval、词条中英对齐）。
 * 断言写法遵守仓库约定：DOM 一律 assert.ok(a === b) 形态、不固定 sleep（flush / 假时钟）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const STATUS_GUEST = { ok: true, inFlight: false, inFlightType: null, auth: 'guest', identityKey: 'guest', identity: null };
const STATUS_ALICE = { ok: true, inFlight: false, inFlightType: null, auth: 'connected', identityKey: 'user:alice', identity: { login: 'alice', id: 7, avatarUrl: null } };
const STATUS_BOB = { ok: true, inFlight: false, inFlightType: null, auth: 'connected', identityKey: 'user:bob', identity: { login: 'bob', id: 9, avatarUrl: null } };
const GUEST_PAGE = { ok: false, error: 'not_connected' };

const item = (number, over) => Object.assign({
  number, title: 'post ' + number, state: 'open', user: 'alice',
  labels: [], comments: 2, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
  closed_at: null, draft: false, pull_request: null,
}, over || {});
const PAGE_OK = (items, over) => Object.assign({
  ok: true, kind: 'created', page: 1, perPage: 50, items,
  totalCount: items.length, incompleteResults: false, hasNext: false, totalPages: null,
}, over || {});

function toolsFor(status, participation) {
  return {
    community_list: EMPTY_LIST,
    community_ready: { ok: true },
    community_status: typeof status === 'function' ? status : (status || STATUS_GUEST),
    community_participation: typeof participation === 'function' ? participation : (participation || GUEST_PAGE),
    community_login: { ok: true, auth: 'connected', identityKey: 'user:alice', identity: { login: 'alice', id: 7, avatarUrl: null } },
  };
}

/* ======================================================================
 * 入口与面板结构
 * ====================================================================== */
test('入口与三分页签：工具栏按钮 aria-expanded 随开合；面板插在筛选区与双轨动态之间；三个分页签恰一枚按下', async () => {
  const view = await H.boot(toolsFor(STATUS_ALICE, () => PAGE_OK([item(1)])));
  const btn = view.el('zc-mine-btn');
  assert.ok(btn !== null, '工具栏「我的参与」入口在场');
  assert.ok(btn.getAttribute('aria-controls') === 'zc-mine');
  assert.ok(btn.getAttribute('aria-expanded') === 'false');
  assert.ok(view.el('zc-mine') === null, '缺省收起');
  view.click('#zc-mine-btn');
  assert.ok(btn.getAttribute('aria-expanded') === 'true');
  const section = view.el('zc-mine');
  assert.ok(section !== null, '点击展开面板');
  const host = view.doc.body.children[0].children;   /* #zc-app 直接子元素 */
  const ids = host.map((n) => n.id);
  assert.ok(ids.indexOf('zc-mine') === ids.indexOf('zc-filters') + 1, '面板紧跟筛选区（动态轨道之前）');
  assert.ok(view.el('zc-mine-tab-created') !== null);
  assert.ok(view.el('zc-mine-tab-commented') !== null);
  assert.ok(view.el('zc-mine-tab-mentioned') !== null);
  assert.ok(view.el('zc-mine-tab-created').getAttribute('aria-pressed') === 'true');
  assert.ok(view.el('zc-mine-tab-commented').getAttribute('aria-pressed') === 'false');
  view.click('#zc-mine-btn');
  assert.ok(btn.getAttribute('aria-expanded') === 'false');
  assert.ok(view.el('zc-mine') === null, '再点收起且摘面板');
});

/* ======================================================================
 * 未登录：本地 guest 提示，零取数请求；连接走 ZC.composer.connect（gh 优先＋自动设备码）
 * ====================================================================== */
test('未登录：整块「登录后可查看」＋「连接」入口；gh 已登录直连（零 oauth）并自动重读', async () => {
  const view = await H.boot(toolsFor(STATUS_GUEST, GUEST_PAGE));
  view.click('#zc-mine-btn');
  await flush();
  assert.equal(callsOf(view, 'community_participation').length, 0, '游客态零取数请求（提示在页面本地给出）');
  assert.ok(view.text().includes('登录后可查看你的参与'));
  const connect = view.el('zc-mine-connect');
  assert.ok(connect !== null, '连接入口在场');
  assert.ok(view.el('zc-mine-pager') === null || view.q('.zc-mine-pager') === null, '游客态无分页');
  /* 连接成功（gh 直连）：重读状态与数据；独立连接成功后对话框自动关闭 */
  view.tool('community_status', STATUS_ALICE);
  view.tool('community_participation', () => PAGE_OK([item(5)]));
  view.click('#zc-mine-connect');
  await flush();
  const logins = callsOf(view, 'community_login');
  assert.equal(logins.length, 1);
  assert.deepEqual(logins[0].input, { action: 'connect', confirmed: true });
  assert.equal(callsOf(view, 'community_oauth').length, 0, 'gh 已登录：零 oauth 调用');
  assert.equal(callsOf(view, 'community_participation').length, 1, '连接成功后自动取一次');
  assert.ok(view.el('zc-mine-card-5') !== null, '连接后渲染数据');
  assert.ok(view.text().includes('登录后可查看') === false, 'guest 提示退场');
  assert.ok(view.el('zc-dialog').hidden === true, '独立连接成功后对话框关闭');
  view.advance(3200);
});

test('未登录：gh 失败自动转设备码——authorized 后同样自动重读；denied 归授权未完成文案', async () => {
  /* ① 设备码 authorized：自动重读，终态不补 cancel */
  const view = await H.boot(Object.assign(toolsFor(STATUS_GUEST, GUEST_PAGE), {
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => {
      if (input.action === 'start') return { ok: true, sessionId: 's1', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900000, interval: 5000 };
      if (input.action === 'poll') return { ok: true, status: 'authorized', auth: 'connected', identityKey: 'user:alice', identity: { login: 'alice', id: 7, avatarUrl: null } };
      return { ok: true };
    },
  }));
  view.click('#zc-mine-btn');
  await flush();
  view.tool('community_status', STATUS_ALICE);
  view.tool('community_participation', () => PAGE_OK([item(5)]));
  view.click('#zc-mine-connect');
  await flush();
  const starts = callsOf(view, 'community_oauth').filter((c) => c.input.action === 'start');
  assert.equal(starts.length, 1, 'gh 失败自动发起设备码 start（无需再点）');
  assert.deepEqual(starts[0].input, { action: 'start', confirmed: true });
  view.advance(5000);
  await flush();
  assert.ok(view.el('zc-mine-card-5') !== null, '设备码 authorized 后自动重读渲染数据');
  assert.equal(callsOf(view, 'community_oauth').filter((c) => c.input.action === 'cancel').length, 0, 'authorized 终态不补 cancel');
  view.advance(3200);

  /* ② 设备码 denied：失败留在 guest，按真实失败码归「授权未完成或已取消」文案 */
  const denied = await H.boot(Object.assign(toolsFor(STATUS_GUEST, GUEST_PAGE), {
    community_login: { ok: false, error: 'not_logged_in' },
    community_oauth: (input) => {
      if (input.action === 'start') return { ok: true, sessionId: 's1', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900000, interval: 5000 };
      if (input.action === 'poll') return { ok: false, error: 'denied' };
      return { ok: true };
    },
  }));
  denied.click('#zc-mine-btn');
  await flush();
  denied.click('#zc-mine-connect');
  await flush();
  denied.advance(5000);
  await flush();
  assert.ok(denied.el('zc-mine-connect') !== null, '失败留在 guest 提示');
  assert.ok(denied.text().includes('GitHub 授权未完成或已取消'), '设备码 denied 归授权类错误文案（不再误报 gh 未登录）');
  assert.equal(callsOf(denied, 'community_participation').length, 0, '失败后仍零取数');
});

test('未登录：连接在途防重复；composer 缺席退回 gh 直连路径（gh 缺席单独文案）', async () => {
  const hang = hangTool();
  const view = await H.boot(toolsFor(STATUS_GUEST, GUEST_PAGE));
  view.click('#zc-mine-btn');
  await flush();
  view.tool('community_login', hang);
  view.click('#zc-mine-connect');
  await flush();
  assert.ok(view.el('zc-mine-connect').disabled === true, '连接在途禁用按钮');
  view.click('#zc-mine-connect');
  assert.equal(callsOf(view, 'community_login').length, 1, '在途防重复（composer.connect 重入返回在途）');
  view.tool('community_oauth', { ok: false, error: 'write_failed' });   /* 设备码 start 失败：按通用连接失败收口 */
  hang.resolve({ ok: false, error: 'gh_not_installed' });
  await flush();
  /* gh 失败自动转设备码：start 失败按失败码结算，非网络类归通用连接失败文案 */
  assert.ok(view.el('zc-mine-connect') !== null, '失败留在 guest 提示');
  assert.ok(view.text().includes('连接未成功'), '设备码 start 失败归通用连接失败文案');
  assert.ok(view.q('.zc-auth-bar') !== null, '连接改内联授权条（W1 契约：模态连接框退役）');
  assert.ok(view.el('zc-comp-connect') !== null && view.el('zc-comp-connect').disabled === false, '授权条连接按钮留在可再点状态');

  /* composer 缺席（切片沙箱只装载部分分片）：退回 ZC.api.login("connect") 直连 */
  const view2 = await H.boot(toolsFor(STATUS_GUEST, GUEST_PAGE));
  view2.click('#zc-mine-btn');
  await flush();
  view2.zc.composer = undefined;
  view2.tool('community_login', { ok: false, error: 'gh_not_installed' });
  view2.click('#zc-mine-connect');
  await flush();
  assert.ok(view2.text().includes('未找到 gh 命令行'), 'gh 缺席给专门文案（直连路径，含浏览器授权引导）');
  assert.equal(callsOf(view2, 'community_oauth').length, 0, '直连路径零 oauth');

  const view3 = await H.boot(toolsFor(STATUS_GUEST, GUEST_PAGE));
  view3.click('#zc-mine-btn');
  await flush();
  view3.zc.composer = undefined;
  view3.tool('community_login', { ok: false, error: 'not_logged_in' });
  view3.click('#zc-mine-connect');
  await flush();
  assert.ok(view3.text().includes('本机 gh 未登录'), '直连路径未登录给浏览器授权引导文案');
  assert.equal(callsOf(view3, 'community_participation').length, 0, '失败后仍零取数');
});

test('连接失败码分流：network／timeout 归网络文案；cancelled／denied／expired 归授权文案；白名单外码归通用连接失败', async () => {
  const cases = [
    ['network', '网络不可用'],
    ['timeout', '网络不可用'],
    ['cancelled', 'GitHub 授权未完成或已取消'],
    ['expired', 'GitHub 授权未完成或已取消'],
    ['busy', '连接未成功'],
  ];
  for (const [code, needle] of cases) {
    const view = await H.boot(toolsFor(STATUS_GUEST, GUEST_PAGE));
    view.click('#zc-mine-btn');
    await flush();
    view.zc.composer = undefined;   /* 直连路径：失败码原样透传给面板分流 */
    view.tool('community_login', { ok: false, error: code });
    view.click('#zc-mine-connect');
    await flush();
    assert.ok(view.text().includes(needle), code + ' → ' + needle);
  }
});

/* ======================================================================
 * 已连接：取数、分页、分页签
 * ====================================================================== */
test('已连接取数：请求矩阵逐字段（kind/page/perPage）；卡片渲染与分页器；hasNext 钉住下一页可用性', async () => {
  let page = PAGE_OK([item(1), item(2)], { hasNext: true, totalPages: 3, totalCount: 101 });
  const view = await H.boot(toolsFor(STATUS_ALICE, () => page));
  view.click('#zc-mine-btn');
  await flush();
  const calls = callsOf(view, 'community_participation');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, { kind: 'created', page: 1, perPage: 50 });
  assert.ok(view.el('zc-mine-card-1') !== null);
  assert.ok(view.el('zc-mine-card-2') !== null);
  assert.ok(view.el('zc-mine-prev').disabled === true, '第 1 页禁用上一页');
  assert.ok(view.el('zc-mine-next').disabled === false);
  assert.ok(view.el('zc-mine-pageinfo').textContent === '第 1 / 3 页');
  page = PAGE_OK([item(11)], { page: 2, hasNext: true, totalPages: 3 });
  view.click('#zc-mine-next');
  await flush();
  assert.deepEqual(callsOf(view, 'community_participation')[1].input, { kind: 'created', page: 2, perPage: 50 }, '翻页请求逐字段');
  assert.ok(view.el('zc-mine-card-11') !== null, '翻页后渲染新数据');
  assert.ok(view.el('zc-mine-pageinfo').textContent === '第 2 / 3 页');
  assert.ok(view.el('zc-mine-prev').disabled === false);
  page = PAGE_OK([], { page: 3, hasNext: false, totalPages: 3 });
  view.click('#zc-mine-next');
  await flush();
  assert.ok(view.el('zc-mine-next').disabled === true, '末页禁用下一页');
  assert.ok(view.text().includes('这个分类下暂时没有内容'), '空页给空态文案');
  page = PAGE_OK([item(1)], { page: 2 });
  view.click('#zc-mine-prev');
  await flush();
  assert.deepEqual(callsOf(view, 'community_participation')[3].input, { kind: 'created', page: 2, perPage: 50 });
  assert.ok(view.el('zc-mine-card-1') !== null, '上一页恢复渲染');
});

test('三分页签：切换发新请求且页码回 1；按下态迁移；旧签 cancelled 迟到回包静默不翻错误态', async () => {
  const first = hangTool();
  const view = await H.boot(toolsFor(STATUS_ALICE, first));
  view.click('#zc-mine-btn');
  await flush();
  assert.equal(callsOf(view, 'community_participation').length, 1);
  const second = hangTool();
  view.tool('community_participation', second);
  view.click('#zc-mine-tab-commented');
  await flush();
  const calls = callsOf(view, 'community_participation');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input, { kind: 'commented', page: 1, perPage: 50 }, '切签请求回第 1 页');
  assert.ok(view.el('zc-mine-tab-commented').getAttribute('aria-pressed') === 'true');
  assert.ok(view.el('zc-mine-tab-created').getAttribute('aria-pressed') === 'false');
  assert.ok(view.text().includes('正在加载…'), '在途显示加载');
  first.resolve({ ok: false, error: 'cancelled' });   /* 旧签迟到：cancelled 静默 */
  await flush();
  assert.ok(view.text().includes('正在加载…'), '迟到 cancelled 不翻错误态');
  assert.ok(view.q('.zc-mine-note-error') === null, '无错误文案');
  second.resolve(PAGE_OK([item(9)], { kind: 'commented' }));
  await flush();
  assert.ok(view.el('zc-mine-card-9') !== null, '新签数据落位');
  /* 再切回旧签：请求 kind 回 created、页码回 1 */
  const third = hangTool();
  view.tool('community_participation', third);
  view.click('#zc-mine-tab-created');
  await flush();
  assert.deepEqual(callsOf(view, 'community_participation')[2].input, { kind: 'created', page: 1, perPage: 50 });
});

test('失败分类：kind 映射文案、限流带恢复时刻；unsupported／network 落错误态且有重试', async () => {
  const view = await H.boot(toolsFor(STATUS_ALICE, { ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt: '2026-12-27T01:00:00.000Z', retryText: { zh: '限流，将在 09:00 恢复', en: 'rate limited, retry 09:00' } }));
  view.click('#zc-mine-btn');
  await flush();
  assert.ok(view.text().includes('限流，将在'), '限流文案带恢复时刻');
  assert.ok(view.el('zc-mine-retry') !== null, '错误态有重试按钮');

  const net = await H.boot(toolsFor(STATUS_ALICE, { ok: false, error: 'network', kind: 'offline' }));
  net.click('#zc-mine-btn');
  await flush();
  assert.ok(net.text().includes('网络不可用'), '断网按 kind 文案');

  const denied = await H.boot(toolsFor(STATUS_ALICE, { ok: false, error: 'forbidden', kind: 'permission' }));
  denied.click('#zc-mine-btn');
  await flush();
  assert.ok(denied.text().includes('无访问权限'), '权限按 kind 文案');

  const unsup = await H.boot(toolsFor(STATUS_ALICE, { ok: false, error: 'unsupported' }));
  unsup.click('#zc-mine-btn');
  await flush();
  assert.ok(unsup.text().includes('出了点问题') || unsup.text().includes('请求未通过'), '未知码归兜底文案');
  unsup.tool('community_participation', () => PAGE_OK([item(3)]));
  unsup.click('#zc-mine-retry');
  await flush();
  assert.ok(unsup.el('zc-mine-card-3') !== null, '重试恢复');
});

test('点击卡片走既有选中链：currentIssue 更新（详情模块按状态取数），面板不被关闭', async () => {
  const view = await H.boot(Object.assign(toolsFor(STATUS_ALICE, () => PAGE_OK([item(42)])), {
    community_detail: hangTool(),
  }));
  view.click('#zc-mine-btn');
  await flush();
  assert.ok(view.zc.state.currentIssue === null);
  view.click('#zc-mine-card-42');
  await flush();
  assert.ok(view.zc.state.currentIssue === 42, '选中链生效（详情模块自行取数）');
  assert.ok(view.el('zc-mine') !== null, '点击定位不收起面板');
});

test('P2 文案与时间：状态徽标 zh 恒英文（Open/Closed/Merged）；<50 秒归「刚刚」、天数无上限不落绝对日期', async () => {
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
  const rows = [
    item(1, { state: 'open', updated_at: iso(30000) }),
    item(2, { state: 'closed', updated_at: iso(30 * 60000) }),
    item(3, { state: 'closed', pull_request: { merged_at: iso(3600000) }, updated_at: iso(40 * 86400000) }),
  ];
  const view = await H.boot(toolsFor(STATUS_ALICE, () => PAGE_OK(rows)));
  view.click('#zc-mine-btn');
  await flush();
  const badge1 = view.el('zc-mine-card-1').querySelector('.zc-mine-card-badge').textContent;
  assert.ok(badge1.includes('Open'), '开放徽标 zh 恒英文（参考同款），实际: ' + badge1);
  assert.ok(view.el('zc-mine-card-2').querySelector('.zc-mine-card-badge').textContent.includes('Closed'), '已关闭徽标恒英文');
  assert.ok(view.el('zc-mine-card-3').querySelector('.zc-mine-card-badge').textContent.includes('Merged'), '已合并徽标恒英文');
  assert.ok(view.el('zc-mine-card-1').textContent.includes('刚刚'), '<50 秒＝刚刚');
  assert.ok(view.el('zc-mine-card-2').textContent.includes('30 分钟前'), '1 小时内按分钟');
  assert.ok(view.el('zc-mine-card-3').textContent.includes('40 天前'), '超 30 天仍按天数（无上限、不落绝对日期）');
});

/* ======================================================================
 * 账号切换与生命周期
 * ====================================================================== */
test('账号切换：identityKey 变化即清空旧数据并回第 1 页重新读取；断开连接回到 guest 提示', async () => {
  let page = PAGE_OK([item(1), item(2)]);
  const view = await H.boot(toolsFor(STATUS_ALICE, () => page));
  view.click('#zc-mine-btn');
  await flush();
  assert.ok(view.el('zc-mine-card-2') !== null);
  page = PAGE_OK([item(8)], { page: 1 });
  view.tool('community_status', STATUS_BOB);   /* gh 换了账号 */
  view.click('#zc-mine-refresh');
  await flush();
  const calls = callsOf(view, 'community_participation');
  assert.deepEqual(calls[calls.length - 1].input, { kind: 'created', page: 1, perPage: 50, refresh: true }, '切号后回第 1 页（刷新带 refresh）');
  assert.ok(view.el('zc-mine-card-8') !== null, '渲染新账号数据');
  assert.ok(view.el('zc-mine-card-1') === null && view.el('zc-mine-card-2') === null, '旧账号卡片不残留');
  page = GUEST_PAGE;
  view.tool('community_status', STATUS_GUEST);
  view.click('#zc-mine-refresh');
  await flush();
  assert.ok(view.text().includes('登录后可查看你的参与'), '断开连接回到未登录提示');
  assert.equal(callsOf(view, 'community_participation').length, 2, '断开后零取数请求');
});

test('unmount 零残留：面板／样式／监听／状态全部释放，可干净重挂；关闭面板即在途结果作废', async () => {
  const hang = hangTool();
  const view = await H.boot(toolsFor(STATUS_ALICE, hang));
  const entry = view.zc.modules.find((m) => m.name === 'mine');
  view.click('#zc-mine-btn');
  await flush();
  assert.ok(view.el('zc-mine') !== null);
  assert.ok(view.doc.getElementById('zc-mine-style') !== null, '样式元素在场');
  const inFlight = view.calls.filter((c) => c.name === 'community_participation').length;
  assert.ok(inFlight >= 1);
  entry.module.unmount();
  assert.ok(view.el('zc-mine') === null, '面板已摘');
  assert.ok(view.doc.getElementById('zc-mine-style') === null, '样式已摘');
  assert.ok(view.el('zc-mine-btn').getAttribute('aria-expanded') === 'false', '入口复位');
  const st = view.zc.mine.state();
  assert.deepEqual([st.open, st.phase, st.items, st.page], [false, 'idle', 0, 1], '状态复位');
  hang.resolve(PAGE_OK([item(1)]));
  await flush();
  assert.ok(view.el('zc-mine') === null, '迟到回包不复活面板');
  entry.module.mount();
  assert.ok(view.el('zc-mine') === null, '重挂后回到收起态');
  view.click('#zc-mine-btn');
  await flush();
  assert.ok(view.el('zc-mine') !== null, '重挂后可再次打开');
});

test('关闭面板：在途挂起被丢弃（恢复后重新取数），关闭不残留监听与节点', async () => {
  const hang = hangTool();
  const view = await H.boot(toolsFor(STATUS_ALICE, hang));
  view.click('#zc-mine-btn');
  await flush();
  view.click('#zc-mine-close');
  assert.ok(view.el('zc-mine') === null, '关闭摘面板');
  hang.resolve(PAGE_OK([item(1)]));
  await flush();
  assert.ok(view.el('zc-mine') === null, '迟到回包不复活');
  const ready = hangTool();
  view.tool('community_participation', ready);
  view.click('#zc-mine-btn');
  await flush();
  assert.equal(callsOf(view, 'community_participation').length, 2, '重开重新取数');
  ready.resolve(PAGE_OK([item(7)]));
  await flush();
  assert.ok(view.el('zc-mine-card-7') !== null);
});

/* ======================================================================
 * 静态守卫与词条
 * ====================================================================== */
test('静态守卫：新分片顶层只有声明与 ZC.register；零周期定时器、零裸色、无 eval／动态执行', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('55-participation.js') > parts.indexOf('54-list.js'), '模块分片序');
  assert.ok(parts.indexOf('61-css-participation.js') > parts.indexOf('60-composer.js'), 'CSS 分片在 composer 之后');
  assert.ok(parts.indexOf('61-css-participation.js') < parts.indexOf('90-boot.js'), 'CSS 分片在 boot 之前');
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const stripBlocks = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  ['55-participation.js', '61-css-participation.js'].forEach((name) => {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = stripBlocks(src);
    const offenders = [];
    code.split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], name + ' 顶层只允许声明与 ZC.register');
  });
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '55-participation.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '61-css-participation.js'), 'utf8');
  for (const [re, name] of [
    [/\bsetInterval\b/, 'setInterval'], [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/\brequire\s*\(/, 'require'], [/\blocalStorage\b/, '存储'],
    [/javascript:/i, 'javascript:'],
  ]) {
    assert.equal(re.test(stripBlocks(modSrc)), false, '55 分片出现禁用接口 ' + name);
    assert.equal(re.test(stripBlocks(cssSrc)), false, '61 分片出现禁用接口 ' + name);
  }
  /* 零裸色：CSS 只引用 --zc-* 令牌，无 hex／rgb／hsl 字面量；字号相对单位（剥注释后扫描） */
  const cssCode = stripBlocks(cssSrc);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssCode), false, '无 hex 颜色');
  assert.equal(/\b(?:rgba?|hsla?)\(/.test(cssCode), false, '无 rgb/hsl 颜色函数');
  assert.equal(/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssCode), false, '字号不用绝对长度');
  assert.equal(/font-family/i.test(cssCode), false, '不硬编码字族');
  assert.equal(/z-index/i.test(cssCode), false, '不引入 z-index');
  /* 2026-12-18 裁定：所有动画一律忽略减少动态效果——61 分片的降级块已删（E1），不再携带 */
  assert.ok(!cssSrc.includes('prefers-reduced-motion'), 'reduce 降级块已删（裁定：忽略该偏好）');
  assert.equal(/github\.com|https?:\/\//.test(modSrc + cssSrc), false, '文档不出现外链字面量');
  assert.equal(modSrc.split('ZC_MINE_CSS').length - 1, 2, 'CSS 文本经 style 元素 textContent 注入，消费恰一处');
});

test('词条：mine.* 中英键集与占位符一致，52-chrome 的新键成对，页面 en 界面生效', async () => {
  const view = await H.boot(toolsFor(STATUS_ALICE, () => PAGE_OK([item(1)])));
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('mine.') === 0).sort();
  const zhKeys = keysOf('zh');
  assert.ok(zhKeys.length >= 25, 'mine 词条数量合理');
  assert.deepEqual(zhKeys, keysOf('en'), 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const chromeSrc = fs.readFileSync(path.join(SRC_DIR, '52-chrome.js'), 'utf8');
  assert.ok(chromeSrc.includes('"chrome.mine"') && chromeSrc.includes('"chrome.mine.title"'), '52-chrome 新键成对出现');
  ['chrome.mine', 'chrome.mine.title'].forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await H.boot(toolsFor(STATUS_ALICE, () => PAGE_OK([item(2)])), { locale: 'en-US' });
  assert.ok(en.el('zc-mine-btn').getAttribute('aria-label') === 'My participation');
  en.click('#zc-mine-btn');
  await flush();
  assert.ok(en.text().includes('Created by me'), '分页签 en 文案');
  assert.ok(en.el('zc-mine-pageinfo') !== null && en.el('zc-mine-pageinfo').textContent.indexOf('Page') === 0, '页码 en 文案');
});
