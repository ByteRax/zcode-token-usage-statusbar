'use strict';
/* tests/community-view-shell.test.cjs —— 壳层回归：T045 响应式交叉＋限流恢复链（A4 倒计时／
 * C40 韧性条／C33 错误卡外跳／C62 凭证过期卡／C27 筛空态）＋首开缓存后同步（A1）。
 * 覆盖：规格 §4 的页面区块顺序（顶部工具栏→韧性条→公告→搜索与分类→双轨动态→快捷输入→
 * 可调整的列表与详情→固定回复编辑器，MOUNT_IDS 深比较）在五个必验宽度（420/640/800/1024/1280）
 * 下不变；hub 子结构恒 list+detail；区块槽位是骨架（50-shell）建的、布局模块不新增顶层挂载点；
 * 限流态走秒倒计时的起停（隐藏停／可见续／到点自动重试恰一次；closed／unmount 归零并摘条）
 * 与三处显示面同步；韧性条三态显隐与文案（含降级限流负载的 retryAt 表源）；筛空态一键重置；
 * 首屏 cache 命中补发 refresh:true 且不闪骨架；页头标题图标＝bubbles。 */

const assert = require('node:assert/strict');

const H = require('./helpers/community-view-harness.cjs');
const { test, hangTool } = H;

const LIST_OK = { ok: true, items: [{ number: 1, title: '话题一' }] };
const EMPTY_OK = { ok: true, items: [] };
const TOOLS_OK = {
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
};

/* T011 骨架口径：body 直接子元素（#zc-app）的挂载点顺序（韧性条由壳 mount 建、插在页头之后；
 * 快捷建话题槽位 #zc-quick 的归属归 54-list，故对九个骨架槽位断言过滤后的相对次序） */
const MOUNT_IDS = ['zc-toolbar', 'zc-resilience', 'zc-banner', 'zc-filters', 'zc-ticker', 'zc-quick', 'zc-hub', 'zc-composer', 'zc-toast', 'zc-dialog'];
const mountIds = (view) => view.mountOrder().filter((id) => MOUNT_IDS.includes(id));
const FIVE_WIDTHS = [420, 640, 800, 1024, 1280];

test('页面区块顺序在五个必验宽度下不变（含挂载态与 ready 态）', async () => {
  for (const width of FIVE_WIDTHS) {
    const view = await H.boot(TOOLS_OK);
    view.doc.body.setGeometry({ clientWidth: width });
    view.zc.layout.refresh();
    assert.deepEqual(mountIds(view), MOUNT_IDS, '宽度 ' + width + '：区块顺序与骨架口径一致');
    view.zc.select(1);   // 详情在场（真实内容态）后顺序也不变
    await H.flush();
    assert.deepEqual(mountIds(view), MOUNT_IDS, '宽度 ' + width + '（详情态）：区块顺序不变');
  }
});

test('hub 子结构恒定：任何宽度都恰 list+detail（固定双列无分隔条，W2 照参考重做）', async () => {
  for (const width of FIVE_WIDTHS) {
    const view = await H.boot(TOOLS_OK);
    view.doc.body.setGeometry({ clientWidth: width });
    view.zc.layout.refresh();
    const ids = view.el('zc-hub').children.map((n) => n.id);
    assert.deepEqual(ids, ['zc-list', 'zc-detail'], '宽度 ' + width + '：恰 list+detail（分隔条已随参考移除）');
    assert.ok(view.el('zc-splitbar') === null, '宽度 ' + width + '：无分隔条节点');
  }
});

test('布局模块不新增顶层挂载点：body 子元素数与骨架一致（toast/dialog 仍在最后）', async () => {
  const view = await H.boot(TOOLS_OK);
  view.doc.body.setGeometry({ clientWidth: 1280 });
  view.zc.layout.refresh();
  const bodyIds = view.doc.body.children.map((n) => n.id);
  assert.deepEqual(bodyIds.filter(Boolean), ['zc-app'], 'body 下只有骨架的 #zc-app');
  const app = view.el('zc-app');
  assert.deepEqual(app.children.map((n) => n.id), MOUNT_IDS, '#zc-app 子元素顺序与骨架一致');
});

test('整页栅格落位（静态）：壳 CSS 用 Grid 显式落位九槽（W2 照参考 layout §9）', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(H.SRC_DIR, '10-css-shell.js'), 'utf8');
  assert.ok(src.includes('grid-template-columns: minmax(340px, 382px) minmax(0, 1fr);'), '左列 340–382px、右列 1fr（固定不可拖）');
  assert.ok(src.includes('#zc-hub, #zc-quick { display: contents; }'), 'hub/quick 槽位 display:contents');
});

test('五宽度下 toast/dialog 仍收尾、hub 仍是第七槽：固定回复编辑器在列表详情之后', async () => {
  for (const width of FIVE_WIDTHS) {
    const view = await H.boot(TOOLS_OK);
    view.doc.body.setGeometry({ clientWidth: width });
    view.zc.layout.refresh();
    const ids = mountIds(view);
    assert.ok(ids.indexOf('zc-composer') > ids.indexOf('zc-hub'), '宽度 ' + width + '：回复编辑器在列表详情后');
    assert.equal(ids.indexOf('zc-toast'), MOUNT_IDS.length - 2, '宽度 ' + width + '：toast 倒数第二');
    assert.equal(ids.indexOf('zc-dialog'), MOUNT_IDS.length - 1, '宽度 ' + width + '：dialog 收尾');
    assert.equal(ids[0], 'zc-toolbar', '宽度 ' + width + '：工具栏在最前');
  }
});

/* ---------- 限流错误视图（A07 演进：A4 走秒倒计时＋C33 外跳钮＋C40 韧性条）---------- */

const RATE_LIMITED = (retryAt) => Object.assign(
  { ok: false, error: 'rate_limited', kind: 'limited', retryable: true },
  retryAt ? { retryAt, retryText: { zh: '稍后恢复', en: 'back later' } } : {}
);
const AUTH_EXPIRED = { ok: false, error: 'auth_failed', kind: 'auth', retryable: false };
const LOGIN_OK = { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat', id: 583231, avatarUrl: null } };
const GUEST_STATUS = { ok: true, auth: 'guest', identityKey: 'guest', identity: null };
const USER_STATUS = { ok: true, auth: 'connected', identityKey: 'user:octocat', identity: { login: 'octocat', id: 583231, avatarUrl: null } };
const baseTools = (listTool) => ({
  community_list: listTool,
  community_ready: { ok: true },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_status: GUEST_STATUS,
  community_login: LOGIN_OK,
});

test('限流错误视图（游客）：配额上限标题＋MM:SS 走秒倒计时＋连接引导；点击走 composer 连接、成功后自动重取', async () => {
  const future = new Date(Date.now() + 30 * 60000).toISOString();
  let lists = 0;
  const view = await H.boot(baseTools(() => {
    lists += 1;
    return lists === 1 ? RATE_LIMITED(future) : LIST_OK;
  }));
  await H.flush();
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastErrorRetryAt, new Date(future).getTime(), '恢复时刻入态（毫秒）');
  const text = view.text();
  assert.ok(text.includes('GitHub 接口配额已达上限'), '限流卡标题照参考口径');
  assert.ok(text.includes('GitHub 匿名请求额度已用完（每小时 60 次）'), '额度专属文案');
  assert.ok(/配额受限 · \d{2}:\d{2} 后重置/.test(text), '倒计时行走 MM:SS 补零口径');
  assert.ok(text.includes('30:00 后重置'), '30 分钟恢复时刻显示 30:00');
  assert.ok(text.includes('连接 GitHub 账号后额度更高'), '游客显示连接引导');
  assert.ok(view.q('#zc-connect-gh') !== null, '游客显示连接按钮');
  assert.ok(view.q('#zc-connect-gh').textContent === '免密连接 GitHub', '连接钮文案照参考（免密连接 GitHub）');
  assert.ok(view.q('#zc-retry').textContent === '重新同步', '重试钮文案＝重新同步');
  assert.ok(view.q('#zc-open-repo') !== null, '限流卡带「前往仓库查看」外跳钮');

  const opens = [];
  view.window.zcode.openExternal = H.hostOpenExternal(opens);
  view.click('#zc-open-repo');
  assert.deepEqual(opens, ['https://github.com/ByteRax/zcode-token-usage-statusbar/issues'], '外跳开仓库 Issues 页');

  view.click('#zc-connect-gh');
  await H.flush();
  assert.ok(H.callsOf(view, 'community_login').length >= 1, '按钮走 composer 唯一连接入口（community_login）');
  assert.ok(lists >= 2, '连接成功后自动重取');
  assert.equal(view.phase(), 'ready', '重取成功出列表');
  assert.ok(view.state().lastErrorRetryAt === null, '成功后恢复时刻清空');
  assert.equal(view.el('zc-resilience').hidden, true, '恢复后韧性条隐藏');
});

test('限流错误视图（已连接）：不显示连接引导与按钮；无 retryAt 不显示倒计时；composer 缺席不出按钮', async () => {
  const future = new Date(Date.now() + 30 * 60000).toISOString();
  // 已连接（身份键 user: 开头）：无引导无按钮。
  const tools = baseTools(RATE_LIMITED(future));
  tools.community_status = USER_STATUS;
  const connected = await H.boot(tools);
  await H.flush();
  assert.equal(connected.phase(), 'error');
  assert.ok(connected.text().includes('GitHub 匿名请求额度已用完（每小时 60 次）'));
  assert.ok(connected.q('#zc-connect-gh') === null, '已连接不显示连接按钮');
  assert.ok(!connected.text().includes('连接 GitHub 账号后额度更高'), '已连接不显示连接引导');
  assert.ok(connected.text().includes('后重置'), '倒计时仍显示');
  assert.equal(connected.el('zc-resilience').hidden, false, '限流错误态韧性条在场');
  assert.ok(connected.text().includes('将于 30:00 后自动重置'), '韧性条消息带走秒倒计时');
  assert.ok(connected.q('#zc-resilience-connect').hidden === true, '已连接韧性条不出连接钮');

  // 无 retryAt：不显示倒计时行，也不走表。
  const noTime = await H.boot(baseTools(RATE_LIMITED(null)));
  await H.flush();
  assert.ok(!noTime.text().includes('后重置'), '无恢复时刻不显示倒计时');
  assert.equal(noTime.state().lastErrorRetryAt, null);
  assert.ok(noTime.q('#zc-connect-gh') !== null, '游客仍显示连接按钮');
  assert.equal(noTime.clock.pending(), 1, '无恢复时刻零定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');

  // composer 缺席：不显示按钮（其它文案不变）。
  const bare = await H.boot(baseTools(RATE_LIMITED(future)));
  await H.flush();
  bare.zc.composer = null;
  bare.zc.setLang('zh');   // 触发一次状态通知 → 重画
  assert.ok(bare.q('#zc-connect-gh') === null, 'composer 缺席不显示按钮');
  assert.ok(bare.text().includes('连接 GitHub 账号后额度更高'));
});

test('A4 倒计时：1s 一拍走秒并同步韧性条与胶囊（tickCountdown），到点停表并强制刷新恰一次；隐藏停、可见续', async () => {
  let nowMs = 1000000;
  const future = new Date(Date.now() + 5000).toISOString();   // 真实钟 5s 后：锚点法换算进假钟
  const past = new Date(Date.now() - 1000).toISOString();     // 到点自动重取后的回包：恢复时刻已过
  let lists = 0;
  const view = H.loadView({ tools: baseTools(() => {
    lists += 1;
    return RATE_LIMITED(lists === 1 ? future : past);
  }) });
  view.zc.shell.clock(() => nowMs);   // 注入假钟（须在首屏结算前：锚点换算用注入刻度）
  await H.flush();
  assert.equal(view.phase(), 'error');
  assert.equal(view.clock.pending(), 2, '限流态恰一条 1s 倒计时定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  const ticked = [];
  view.zc.chrome = { tickCountdown: (sec) => ticked.push(sec) };   // IMP-G2 胶囊接缝（typeof 守卫消费）
  const step = () => { nowMs += 1000; view.advance(1000); };       // 注入钟与定时器钟同步走

  assert.ok(view.text().includes('00:05 后重置'), '初始 00:05');
  step();
  assert.ok(view.text().includes('00:04 后重置'), '一拍后 00:04');
  assert.deepEqual(ticked, [4], '每拍通知胶囊剩余秒');
  step(); step();
  assert.ok(view.text().includes('00:02 后重置'), '连续走秒');

  view.doc.visibilityState = 'hidden';
  view.doc.fire('visibilitychange', {});
  assert.equal(view.clock.pending(), 0, '隐藏即停表（定时器归零）');
  view.advance(60000);
  assert.ok(view.text().includes('00:02 后重置'), '隐藏期不走秒不刷新');
  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});
  assert.equal(view.clock.pending(), 2, '可见续跑（不叠加）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  step();
  assert.ok(view.text().includes('00:04 后重置'), '续跑按真实剩余重锚（隐藏期真实钟未走，剩余不变）');

  step(); step(); step(); step();   // 走到点：停表 + zcRetry（reload refresh:true）恰一次
  await H.flush();
  assert.equal(view.clock.pending(), 1, '到点停表（重取回包恢复时刻已过，不重排新表）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  const refreshed = H.callsOf(view, 'community_list').filter((c) => c.input && c.input.refresh === true);
  assert.equal(refreshed.length, 1, '到点触发强制共享刷新恰一次（页面全程可见，前台边沿不去抖补发）');
  assert.ok(ticked[ticked.length - 1] === 0, '到点通知胶囊 0');
});

test('A4 收尾：closed（pagehide）与 unmount 归零倒计时表，并摘韧性条与自有样式', async () => {
  const future = new Date(Date.now() + 30 * 60000).toISOString();
  const closed = await H.boot(baseTools(RATE_LIMITED(future)));
  await H.flush();
  assert.equal(closed.phase(), 'error');
  assert.equal(closed.clock.pending(), 2, '限流态起表（closed 前置）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  closed.doc.fire('pagehide', { persisted: false });
  assert.equal(closed.clock.pending(), 0, 'closed（pagehide）归零倒计时表');
  assert.equal(closed.state().phase, 'error', '关闭不改写既有相位');

  const um = await H.boot(baseTools(RATE_LIMITED(future)));
  await H.flush();
  assert.equal(um.clock.pending(), 2, '限流态起表（unmount 前置）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  for (let i = um.zc.modules.length - 1; i >= 0; i -= 1) {
    const m = um.zc.modules[i].module;
    if (m && typeof m.unmount === 'function') m.unmount();
  }
  assert.equal(um.clock.pending(), 0, 'unmount 归零倒计时表（壳最先卸载）');
  assert.ok(um.el('zc-resilience') === null, 'unmount 摘掉韧性条节点');
  assert.ok(um.doc.getElementById('zc-resilience-style') === null, 'unmount 摘掉韧性条自有样式');
});

test('页头标题图标＝bubbles（图标表补缺后的键名，照参考标题气泡）', async () => {
  const view = await H.boot(TOOLS_OK);
  const ico = view.q('#zc-toolbar .zc-title-ico');
  assert.ok(ico !== null, '标题图标节点在场');
  assert.ok(ico.tagName === 'SVG', 'bubbles 在图标表内：渲染成 SVG（未命中表会退化成 span 字形）');
  assert.ok(ico.children.length === 2, 'bubbles 形状＝双 path（对话气泡主副两瓣）');
});

test('C40 韧性条：降级缓存（离线）态显条＋缓存徽标＋不出连接钮；auth 态换 rose 文案＋重新免密连接', async () => {
  const offline = await H.boot(baseTools(LIST_OK));
  await H.flush();
  assert.equal(offline.el('zc-resilience').hidden, true, '正常态隐藏');
  offline.zc.state.degraded = { ok: false, error: 'network', kind: 'offline', retryable: true };
  offline.zc.setLang('zh');
  assert.equal(offline.el('zc-resilience').hidden, false, '降级态显条');
  assert.ok(offline.el('zc-resilience').className.includes('is-offline'), '离线态修饰类');
  assert.ok(offline.text().includes('网络连接中断或本地代理未响应 · 正在展示本地缓存'), '离线降级消息照参考词条');
  assert.ok(offline.text().includes('缓存于'), '缓存徽标在场');
  assert.ok(offline.q('#zc-resilience-connect').hidden === true, '离线态不出连接钮');
  assert.ok(offline.q('#zc-resilience-retry').textContent === '重新同步', '条上重试钮＝重新同步');
  offline.zc.state.degraded = null;
  offline.zc.setLang('zh');
  assert.equal(offline.el('zc-resilience').hidden, true, '降级解除回隐');

  // 降级限流（回包级降级负载带恢复时刻）：条出限流态＋走秒倒计时＋缓存徽标，表在跑
  const limFuture = new Date(Date.now() + 60 * 60000).toISOString();
  offline.zc.state.degraded = { ok: false, kind: 'limited', retryAt: limFuture };
  offline.zc.setLang('zh');
  assert.ok(offline.el('zc-resilience').className.includes('is-limited'), '降级限流态修饰类');
  assert.ok(offline.text().includes('将于 60:00 后自动重置'), '降级限流消息按负载 retryAt 走 MM:SS');
  assert.ok(offline.text().includes('缓存于'), '降级限流仍带缓存徽标');
  assert.equal(offline.clock.pending(), 2, '降级限流起一条 1s 倒计时表（A4 表源＝lastErrorRetryAt 或降级负载 retryAt）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  assert.ok(offline.q('#zc-resilience-connect').hidden === false, '降级限流＋游客出连接钮');
  offline.zc.state.degraded = null;
  offline.zc.setLang('zh');
  assert.equal(offline.el('zc-resilience').hidden, true, '降级限流解除回隐');
  assert.equal(offline.clock.pending(), 1, '解除后倒计时表归零（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');

  const auth = await H.boot(baseTools(RATE_LIMITED(null)));
  await H.flush();
  auth.zc.state.lastErrorKind = 'auth';   // kind 映射由 48-filters 增补（IMP-F1）；这里直验壳的 auth 视图
  auth.zc.setLang('zh');
  assert.ok(auth.text().includes('GitHub 登录凭证已过期'), 'auth 专属卡标题');
  assert.ok(auth.text().includes('请重新免密连接（已自动降级只读浏览）'), '韧性条 auth 消息照参考词条');
  assert.ok(auth.el('zc-resilience').className.includes('is-auth'), 'auth 态修饰类');
  assert.equal(auth.q('#zc-resilience-connect').hidden, false, 'auth 态韧性条出连接钮');
  assert.equal(auth.q('#zc-resilience-connect').textContent, '重新免密连接', '条上重连钮文案照参考');
  const authCardBtn = auth.q('#zc-connect-gh');
  assert.ok(authCardBtn !== null, 'auth 卡出重连钮');
  assert.equal(authCardBtn.textContent, '重新免密连接 GitHub', '卡上重连钮文案');
  assert.equal(auth.q('#zc-retry').textContent, '重试', 'auth 卡重试钮文案＝重试');
  const before = H.callsOf(auth, 'community_login').length;
  const listsBefore = H.callsOf(auth, 'community_list').length;
  auth.click('#zc-resilience-connect');
  await H.flush();
  assert.ok(H.callsOf(auth, 'community_login').length > before, '条上重连走 composer 唯一连接入口');
  assert.ok(H.callsOf(auth, 'community_list').length > listsBefore, '连接成功后自动重取');
});

test('C27 筛空态：筛选/搜索中条目为零出「暂无匹配」＋查看全部一键重置；未筛维持「还没有话题」＋刷新', async () => {
  const view = await H.boot(baseTools(EMPTY_OK));
  await H.flush();
  assert.equal(view.phase(), 'empty');
  assert.ok(view.text().includes('还没有话题'), '未筛空态维持原口径');
  assert.ok(view.q('#zc-show-all') === null);
  assert.ok(view.q('#zc-refresh') !== null);

  view.zc.filters.isFiltered = () => true;   // IMP-F1 新增接口（壳 typeof 守卫消费）；这里打桩验壳行为
  view.zc.setLang('zh');
  assert.ok(view.text().includes('暂无匹配的话题或 PR'), '筛空态标题');
  assert.ok(view.text().includes('可清空搜索词或切回「全部」查看全仓库讨论。'), '筛空态副文');
  const exits = [];
  const resets = [];
  const origExit = view.zc.search.exit;
  view.zc.search.exit = () => { exits.push(1); origExit.call(view.zc.search); };
  view.zc.filters.resetLocal = () => { resets.push(1); };
  view.click('#zc-show-all');
  assert.deepEqual(exits, [1], '先退出搜索');
  assert.deepEqual(resets, [1], '再清本地过滤');
  assert.equal(view.zc.filters.state().category, 'all', '切回全部分类');
  assert.equal(JSON.stringify(view.zc.filters.labels()), '[]', '清空标签筛选（labels() 跨 vm 域，按 JSON 比较）');
});

test('A1 首屏缓存后同步：首读 source==="cache" 补发一次 refresh:true；network 命中不补发', async () => {
  let calls = 0;
  const cacheView = await H.boot(baseTools(() => {
    calls += 1;
    return calls === 1
      ? { ok: true, source: 'cache', fresh: false, items: [{ number: 1, title: '缓存帖' }] }
      : { ok: true, source: 'network', fresh: true, items: [{ number: 1, title: '缓存帖' }] };
  }));
  await H.flush();
  assert.equal(cacheView.phase(), 'ready');
  const lists = H.callsOf(cacheView, 'community_list');
  assert.equal(lists.length, 2, '缓存命中后恰补发一次');
  assert.ok(!lists[0].input.refresh, '首读不带 refresh');
  assert.equal(lists[1].input.refresh, true, '补发带 refresh:true');

  let net = 0;
  const netView = await H.boot(baseTools(() => {
    net += 1;
    return { ok: true, source: 'network', fresh: true, items: [{ number: 1, title: '直连帖' }] };
  }));
  await H.flush();
  assert.equal(H.callsOf(netView, 'community_list').length, 1, '网络直出不补发');

  let hangLists = 0;
  const hangFirst = hangTool();
  const silent = await H.boot(baseTools(() => {
    hangLists += 1;
    return hangLists === 1
      ? { ok: true, source: 'cache', fresh: false, items: [{ number: 1, title: '缓存帖' }] }
      : hangFirst;
  }));
  await H.flush();
  assert.equal(silent.phase(), 'loading', '补发在途：相位是 loading');
  assert.ok(silent.text().includes('缓存帖'), '静默补发不打断已展示的缓存列表（不闪骨架）');
  assert.ok(!silent.text().includes('正在连接 GitHub 同步全仓库'), '补发期不重画 loading 卡');
  hangFirst.resolve({ ok: true, source: 'network', fresh: true, items: [{ number: 1, title: '缓存帖' }] });
  await H.flush();
  assert.equal(silent.phase(), 'ready', '补发结算回到 ready');
});

test('其它 kind 错误视图：显示各自 kind 文案、无连接按钮、保留重试与外跳钮；未知 kind 回退通用文案', async () => {
  const offline = await H.boot(baseTools({ ok: false, error: 'network', kind: 'offline' }));
  await H.flush();
  assert.ok(offline.text().includes('网络异常，请检查连接后重试'), 'offline 文案');
  assert.ok(offline.q('#zc-connect-gh') === null, '非限流无连接按钮');
  assert.ok(offline.q('#zc-retry') !== null);
  assert.ok(offline.q('#zc-open-repo') !== null, '通用错误卡也带外跳钮');

  const server = await H.boot(baseTools({ ok: false, error: 'server_error', kind: 'server' }));
  await H.flush();
  assert.ok(server.text().includes('服务暂时不可用，请稍后重试'), 'server 文案');

  const unknownKind = await H.boot(baseTools({ ok: false, error: 'weird' }));
  await H.flush();
  assert.ok(unknownKind.text().includes('出了点问题，请重试'), '未知 kind 回退通用文案');
});
