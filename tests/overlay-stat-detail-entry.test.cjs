const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v535 四卡「详情」入口：
 * 恒渲染（含旧主进程/远端 aria-disabled）、mobileMode 不渲染、点击 → api.getScope 派生
 * scope → window.__zusageUsageDetail.open(kind, scope, triggerEl) + 主 tip 以 sub-pop 收起；
 * 各卡 scope 锚（turnEndedMs/project directory=workspacePath/双 Tab 判 kind）。 */

const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');

const RENDER_CTX = {
  state: { lang: 'zh', cost: 1, show: { turn: true, win: true, today: true, proj: true } },
  L: (zh) => zh, fmt: v => String(v || 0), countFmt: v => String(v || 0),
  sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
  shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
  zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
  lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
  FXQ_ICON: '<svg class="tip-fxq"></svg>',
  pickedSid: 's1',
  REMOTE_IDENTITY_RE: /@ssh:/,
  hideTipCalls: null,
  api: { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w/proj-a', remoteSessionId: '' }) },
};

function baseData() {
  return {
    session: {
      sid: 's1', turns: 3, total: 500, input: 400, output: 100, cache_read: 300, requests: 4,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200, started: 1,
      models: [{ model: 'glm-big', requests: 5, total: 300 }],
    },
    last: { tps: 0 },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900, ended: 1690000000000,
      started: 1, ended: 1690000000000, avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      models: [{ model: 'glm-big', requests: 2, total: 1000 }],
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, requests: 5,
      turns: 2, sessions: 1, started: 1, last_at: 2,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      models: [{ model: 'glm-big', requests: 5, total: 4000 }],
    },
  };
}

function mkCtx(patch) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, (patch && patch.state) || {}),
  });
  seed.hideTipCalls = [];
  seed.hideTip = function (force, cause) { seed.hideTipCalls.push([force, cause]); };
  seed.window = { __zusageUsageDetail: { opens: [], open(kind, scope, el, opts) { this.opens.push([kind, scope, !!el, opts]); } } };   // 第 4 参：{ view, paneRoot }
  seed.zuIcon = (n, size) => '<svg class="zu-ui-ico" data-ico="' + n + '" width="' + (size || 14) + '"></svg>';   // 切片不含 00-ui-a，工厂打桩
  if (patch && patch.en) seed.L = (zh, en) => en;
  const ctx = vm.createContext(seed);
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  if (patch && patch.ctx) patch.ctx(ctx);
  return ctx;
}

const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');
function tipOf(ctx, data, variant) {
  /* mobileMode 的早退路径 tips 元素可为对象（{content}）——统一取 content */
  const tips = (ctx.html(data).tips || []).filter(Boolean)
    .map(t => (typeof t === 'string' ? t : (t && t.content) || ''));
  const tip = tips.find(t => t.includes('zu-stat-tip--' + variant + '"'));
  assert.ok(tip, variant + ' renders');
  return noStyle(tip);
}

test('v535 §1.1 四卡标题行各一个详情入口：aria-label/title/tabindex/data-zu-detail，无 inline-svg 字面量', () => {
  for (const [variant, kind] of [['turn', 'turn'], ['session', 'session'], ['today', 'today']]) {
    const tip = tipOf(mkCtx(), baseData(), variant);
    const btn = tip.match(/<button type="button" class="zu-detail-btn"[^>]*>/);
    assert.ok(btn, variant + ' 入口按钮');
    assert.ok(btn[0].indexOf('data-zu-detail="' + kind + '"') >= 0, variant + ' kind 正确');
    assert.match(btn[0], /tabindex="0"/);
    assert.match(btn[0], /aria-label="统计详情"/);
    assert.match(tip, /data-ico="detail"/, '图标走 zuIcon 注册表（detail）');
  }
  /* 项目卡：入口在标题列（pj-title）内，kind=project（双 Tab 点击时判） */
  const projData = baseData();
  projData.session.project = { started: 1, total: 900, input: 600, output: 300, cache_read: 200, sessions: 2, turns: 3, requests: 8, models: [{ model: 'glm-big', requests: 5, total: 700 }] };
  const proj = tipOf(mkCtx(), projData, 'project');
  assert.match(proj, /class="zu-detail-btn"[^>]*data-zu-detail="project"/);
  /* 入口图标不新增 inline-svg 字面量：statDetailBtn 源内无 '<svg' 构造（走 zuIcon 工厂） */
  const src07 = readOverlayPart('07-instance-render-and-tips.js');
  const btnSrc = src07.slice(src07.indexOf('function statDetailBtn(kind)'), src07.indexOf('function statDetailOpen'));
  assert.ok(btnSrc.indexOf('<svg') < 0, 'statDetailBtn 不内联 svg 模板');
  assert.match(readOverlayPart('00-ui-a-tokens-and-icons.js'), /detail: '<circle cx="11" cy="11" r="7"\/>/);
});

test('v535 §1.1 mobileMode 不渲染入口；远端 pane 恒渲染且 aria-disabled', () => {
  const mob = vm.createContext(Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state), mobileMode: true,
  }));
  vm.runInContext(bandHelpers, mob);
  vm.runInContext(helpers, mob);
  /* mobileMode 且 mobile.state=ready（未就绪走整条替换的无卡分支）→ 卡在、入口不在 */
  const dataM = baseData();
  dataM.mobile = { state: 'ready' };
  const tipsM = (mob.html(dataM).tips || []).filter(Boolean)
    .map(t => (typeof t === 'string' ? t : (t && t.content) || ''));
  const tipM = noStyle(tipsM.find(t => t.includes('zu-stat-tip--turn')) || '');
  assert.ok(tipM, 'mobile 仍有本轮卡');
  assert.doesNotMatch(tipM, /zu-detail-btn/, 'mobileMode 无入口');

  const ctx = mkCtx({ ctx: c => { c.api = { getScope: () => ({ sid: 's1', identity: 'u@ssh:host', workspacePath: '/w', remoteSessionId: '' }) }; } });
  const tip = tipOf(ctx, baseData(), 'turn');
  assert.match(tip, /zu-detail-btn[^>]*aria-disabled="true"/, '远端（identity 命中 RE）渲染为禁用态');
  const tip2 = tipOf(mkCtx({ ctx: c => { c.api = { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: 'rs-9' }) }; } }), baseData(), 'turn');
  assert.match(tip2, /aria-disabled="true"/, 'remoteSessionId 非空同判远端');
});

test('v535 点击 → open(kind, scope, triggerEl) + 主 tip 以 sub-pop 收起；pointerdown 先行 + click 幂等吞掉', () => {
  const ctx = mkCtx();
  tipOf(ctx, baseData(), 'turn');   // 渲染落 statDetailData.turn 锚
  const th = { getAttribute: k => (k === 'data-zu-detail' ? 'turn' : '') };
  const ev = t => ({ type: t, button: 0, target: { closest: sel => (sel === '[data-zu-detail]' ? th : null) }, stopPropagation() { }, preventDefault() { } });
  ctx.statDetailActivate(ev('pointerdown'));
  assert.equal(ctx.window.__zusageUsageDetail.opens.length, 1, 'pointerdown 即打开');
  const [kind, scope, hasEl] = ctx.window.__zusageUsageDetail.opens[0];
  assert.equal(kind, 'turn');
  assert.equal(scope.sessionId, 's1', 'sessionId=帧内锚（桥 sid 同值）');
  assert.equal(scope.turnEndedMs, 1690000000000, 'turnEndedMs=last_turn.ended');
  assert.equal(scope.remote, false, '本地 pane remote=false');
  assert.equal(hasEl, true, 'triggerEl 传入（弹框定位锚）');
  assert.equal(scope.view, undefined, '直跳视图不再旁挂在 scope 上');
  assert.equal(scope.identity, undefined, '本地 pane 的空身份不透传（只在非空时带给弹框做远端兜底判定）');
  /* 第 4 参逐字段断言：对象字面量在 VM 上下文里创建，strict deepEqual 会因跨 realm 原型不同而失败 */
  assert.equal(ctx.window.__zusageUsageDetail.opens[0][3].view, '', '第 4 参：view 空 = 默认总览');
  assert.equal(ctx.window.__zusageUsageDetail.opens[0][3].paneRoot, null, '切片夹具无 subRowPaneRoot → paneRoot null');
  assert.deepEqual(ctx.hideTipCalls, [[true, 'sub-pop']], '主 tip 以弹层同款 cause 收起');
  ctx.statDetailActivate(ev('click'));
  assert.equal(ctx.window.__zusageUsageDetail.opens.length, 1, '同键 click 一次性吞掉（一次性标记）');
  /* 右/中键不打开、不拦默认 */
  let pd = 0;
  ctx.statDetailActivate({ type: 'pointerdown', button: 2, target: { closest: () => th }, stopPropagation() { }, preventDefault() { pd++; } });
  assert.equal(pd, 0, '右键不 preventDefault');
  assert.equal(ctx.window.__zusageUsageDetail.opens.length, 1, '右键不打开');
  /* 键盘 Enter/Space 等价 */
  ctx.statDetailKeydown({ key: 'Enter', target: { closest: sel => (sel === '[data-zu-detail]' ? th : null) }, preventDefault() { }, stopPropagation() { } });
  assert.equal(ctx.window.__zusageUsageDetail.opens.length, 2, 'Enter 打开');
});

test('v535 scope 派生：project 双 Tab 判 kind、directory=桥 workspacePath、远端透传 remote/remoteSessionId', () => {
  const ctx = mkCtx({ ctx: c => { c.projTipKey = ':1'; c.projTipScope = 'all'; } });
  const th = { getAttribute: k => (k === 'data-zu-detail' ? 'project' : '') };
  const ev = t => ({ type: t, button: 0, target: { closest: sel => (sel === '[data-zu-detail]' ? th : null) }, stopPropagation() { }, preventDefault() { } });
  ctx.statDetailActivate(ev('pointerdown'));
  const [kind1, scope1] = ctx.window.__zusageUsageDetail.opens[0];
  assert.equal(kind1, 'all_projects', '全部项目 Tab → all_projects');
  assert.equal(scope1.directory, undefined, 'all_projects 不带项目目录锚');
  /* 当前 Tab → project + directory=workspacePath（pj 快照无 directory 字段，桥锚替代） */
  const ctx2 = mkCtx({ ctx: c => { c.projTipKey = ':1'; c.projTipScope = 'cur'; } });
  ctx2.statDetailActivate(ev('pointerdown'));
  const [kind2, scope2] = ctx2.window.__zusageUsageDetail.opens[0];
  assert.equal(kind2, 'project');
  assert.equal(scope2.directory, '/w/proj-a', 'directory=桥 workspacePath（项目身份锚）');
  assert.equal(scope2.remote, false);
  /* 远端：remote=true + remoteSessionId 透传（弹框显 remote_scope、零请求） */
  const ctx3 = mkCtx({ ctx: c => { c.api = { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: 'rs-9' }) }; } });
  ctx3.statDetailActivate(ev('pointerdown'));
  const [, scope3] = ctx3.window.__zusageUsageDetail.opens[0];
  assert.equal(scope3.remote, true);
  assert.equal(scope3.remoteSessionId, 'rs-9');
  assert.equal(scope3.identity, undefined, '空身份不透传');
  const ctx3b = mkCtx({ ctx: c => { c.api = { getScope: () => ({ sid: 's1', identity: 'u@ssh:host', workspacePath: '/w', remoteSessionId: '' }) }; } });
  ctx3b.statDetailActivate(ev('pointerdown'));
  assert.equal(ctx3b.window.__zusageUsageDetail.opens[0][1].identity, 'u@ssh:host', '非空身份透传（弹框侧远端兜底判定用）');
  assert.equal(ctx3b.window.__zusageUsageDetail.opens[0][1].remote, true);
});

/* ---------- review-fix-merge 第 1 轮（R1 / R4）：身份读不到时的远端仲裁 fail-closed；趋势链接同步禁用态；直跳 view 透传 ---------- */
const entryDisabled = (ctx) => { const tip = tipOf(ctx, baseData(), 'turn'); const m = tip.match(/class="zu-detail-btn"[^>]*>/); return m ? /aria-disabled="true"/.test(m[0]) : null; };
test('R4-1 入口远端仲裁：身份读不到时，只有本窗明确无远端证据才按本地放行；否则（含证据不可判定、会话行标远端、泵绑定远端）一律禁用态', () => {
  const noScope = (state, extra) => mkCtx({ state, ctx: c => { c.api = { getScope: () => null }; if (extra) extra(c); } });
  /* 证据不可判定（快照未到 / remote_evidence 缺失）：fail-closed */
  assert.equal(entryDisabled(noScope(undefined)), true, '无快照 → 禁用');
  assert.equal(entryDisabled(noScope({ data: {} })), true, 'remote_evidence 缺失 → 禁用');
  assert.equal(entryDisabled(noScope({ data: { remote_evidence: true } })), true, '有远端证据 → 禁用');
  /* 明确无远端证据：本地放行 */
  assert.equal(entryDisabled(noScope({ data: { remote_evidence: false } })), false, '明确无远端证据 → 可点');
  assert.equal(entryDisabled(noScope({ data: { remote_evidence: false } }, c => { c.pid = 'p1'; })), false, '无远端绑定、当前会话行本地 → 可点');
  /* 同窗内的其它远端信号 */
  assert.equal(entryDisabled(noScope({ data: { remote_evidence: false, session: { sid: 's1', remote: true } } })), true, '快照当前会话行标远端 → 禁用');
  assert.equal(entryDisabled(noScope({ data: { data: undefined, remote_evidence: false, scope_bindings: { p1: 'ssh:h' } } }, c => { c.pid = 'p1'; })), true, '泵把本 pane 绑定到远端 → 禁用');
  assert.equal(entryDisabled(noScope({ data: { remote_evidence: false, scope_bindings: { other: 'ssh:h' } } }, c => { c.pid = 'p1'; })), false, '别的 pane 的绑定不影响本 pane');
  /* 空 sid 同「身份读不到」 */
  const emptySid = mkCtx({ state: { data: { remote_evidence: true } }, ctx: c => { c.api = { getScope: () => ({ sid: '', identity: '', workspacePath: '/w', remoteSessionId: '' }) }; } });
  assert.equal(entryDisabled(emptySid), true, '空 sid + 有远端证据 → 禁用');
  /* 身份明确为本地时不受远端证据影响（同窗其它 pane 是远端） */
  const localPane = mkCtx({ state: { data: { remote_evidence: true } } });
  assert.equal(entryDisabled(localPane), false, '身份明确为本地 → 可点');
  /* 禁用态入口仍透传 remote（弹框显 remote_scope、零请求）；可点入口 remote=false */
  const dis = noScope({ data: {} });
  dis.statDetailActivate({ type: 'pointerdown', button: 0, target: { closest: sel => (sel === '[data-zu-detail]' ? { getAttribute: () => 'turn' } : null) }, stopPropagation() { }, preventDefault() { } });
  assert.equal(dis.window.__zusageUsageDetail.opens[0][1].remote, true, '禁用态入口打开时 scope.remote=true');
});

test('R4-1 分布直跳链接：远端 pane 同步 aria-disabled；点击把 view 经 open 第 4 参透传；趋势=分析壳 trend tab（v638/v711 §10.5）', () => {
  /* v638：旧 statTrendLinks（trend+percentiles 双链接）退役——趋势入口=分析壳
   * data-zu-ana-view="trend" tab；分布=扩展区 data-zu-detailview="percentiles" 链接
   * （走同一 statDetailOpen 通道）。v711：图表能力经 window.__zusagePluginState.usageChart
   * 声明（statChartUnavailableReason 读它），本地视图与能力解耦、trend tab 才受能力门控。 */
  const mk = (getScope, data) => mkCtx({ state: { density: 'detail', data: data || {} }, ctx: c => { c.api = { getScope }; c.window.__zusagePluginState = { usageChart: true }; } });
  const links = (tip) => tip.match(/data-zu-detailview="percentiles"[^>]*/g) || [];
  const local = tipOf(mk(() => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }), { remote_evidence: false }), baseData(), 'today');
  assert.equal(links(local).length, 1, 'detail 档今日卡扩展区渲染 percentiles 链接');
  assert.equal(links(local).some(l => /aria-disabled/.test(l)), false, '本地 pane 不禁用');
  assert.match(local, /<button type="button" class="zu-ana-tab[^>]*data-zu-ana-view="trend"/, '趋势直跳=分析壳 trend tab');
  const remote = tipOf(mk(() => null, {}), baseData(), 'today');
  assert.equal(links(remote).length, 1);
  assert.ok(links(remote).every(l => /aria-disabled="true"/.test(l)), '远端 pane 链接带禁用态');
  /* 直跳 view 透传 */
  const ctx = mk(() => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }), { remote_evidence: false });
  tipOf(ctx, baseData(), 'today');
  const th = { getAttribute: k => (k === 'data-zu-detail' ? 'today' : (k === 'data-zu-detailview' ? 'percentiles' : '')) };
  ctx.statDetailActivate({ type: 'pointerdown', button: 0, target: { closest: sel => (sel === '[data-zu-detail]' ? th : null) }, stopPropagation() { }, preventDefault() { } });
  assert.equal(ctx.window.__zusageUsageDetail.opens[0][3].view, 'percentiles', '第 4 参带 view=percentiles');
  /* 源码锚：pane 根取当前实例的 SessionPane 根（tooltip 挂 body，沿父链找不到） */
  const src07 = readOverlayPart('07-instance-render-and-tips.js');
  const openSrc = src07.slice(src07.indexOf('function statDetailOpen('), src07.indexOf('var lastDetailId'));
  assert.match(openSrc, /paneRoot: \(typeof subRowPaneRoot === "function" \? subRowPaneRoot\(\) : null\)/);
  assert.equal(openSrc.indexOf('scope.view'), -1, '不再旁挂 scope.view');
});

test('S4 桥的 getScope 抛异常或返回非对象：四卡照常渲染、入口为禁用态（按读不到身份处理），打开时 scope.remote=true', () => {
  for (const bad of [() => { throw new Error('bridge boom'); }, () => 'str', () => 123, () => [], () => ({})]) {
    const ctx = mkCtx({ ctx: c => { c.api = { getScope: bad }; } });
    for (const variant of ['turn', 'session', 'today']) {
      assert.doesNotThrow(() => tipOf(ctx, baseData(), variant), variant + ' 悬停卡渲染不抛');
    }
    assert.equal(entryDisabled(ctx), true, '入口禁用态（fail-closed）');
    ctx.statDetailActivate({ type: 'pointerdown', button: 0, target: { closest: sel => (sel === '[data-zu-detail]' ? { getAttribute: () => 'turn' } : null) }, stopPropagation() { }, preventDefault() { } });
    const [kind, scope] = ctx.window.__zusageUsageDetail.opens[0];
    assert.equal(kind, 'turn');
    assert.equal(scope.remote, true, '打开时按远端处理（弹框显 remote_scope、零请求）');
  }
});

test('S2/S6 泵对本地 pane 写的「显式本地绑定」是空串：不算远端，入口可用；非空绑定才算远端（身份可读的本地形态同样复查）', () => {
  const mk = (data) => mkCtx({ state: { data }, ctx: c => { c.api = { getScope: () => null }; c.pid = 'p1'; } });
  /* 生产形态：泵对本地 / 无身份 pane 恒写 bindings[pid]=""（显式隔离）。第 2 轮审查前的实现查「键存在」，
   * 会让草稿会话窗格与无桥客户端的纯本地用户入口全变禁用态 */
  assert.equal(entryDisabled(mk({ remote_evidence: false, scope_bindings: { p1: '' } })), false, '空串绑定 = 本地');
  assert.equal(entryDisabled(mk({ remote_evidence: false, scope_bindings: { p1: 'ssh:h' } })), true, '非空绑定 = 远端');
  assert.equal(entryDisabled(mk({ remote_evidence: false, scope_bindings: { 'workspace-main': '' } })), false, '其它 pane 的空串绑定不影响');
  /* 当前会话行的远端标记读快照 session.remote（sess 只是 html(d) 里的局部变量，这里读不到） */
  assert.equal(entryDisabled(mk({ remote_evidence: false, session: { sid: 's1', remote: true } })), true, '快照当前会话行标远端 → 禁用');
  assert.equal(entryDisabled(mk({ remote_evidence: false, session: { sid: 's1' } })), false, '当前会话行本地 → 可用');
  /* 身份可读且为本地形态，但泵仍把本 pane 绑定在远端（刚从远端切回本地的窗口期）：同统计链口径按远端处理 */
  const localIdentity = (data) => mkCtx({ state: { data }, ctx: c => { c.pid = 'p1'; } });   // 缺省 api.getScope 返回本地身份
  assert.equal(entryDisabled(localIdentity({ remote_evidence: false, scope_bindings: {} })), false, '本地身份 + 无绑定 → 可用');
  assert.equal(entryDisabled(localIdentity({ remote_evidence: false, scope_bindings: { p1: '' } })), false, '本地身份 + 空串绑定 → 可用');
  assert.equal(entryDisabled(localIdentity({ remote_evidence: false, scope_bindings: { p1: 'ssh:h' } })), true, '本地身份 + 泵仍绑定远端 → 禁用（同统计链口径）');
  assert.equal(entryDisabled(localIdentity({ remote_evidence: false, scope_bindings: { other: 'ssh:h' } })), false, '别的 pane 的绑定不影响');
});
test('U2 pane 标识撞上原型键名（__proto__ / constructor）时不走原型链：没有自有绑定就是本地', () => {
  for (const pid of ['__proto__', 'constructor', 'toString']) {
    const ctx = mkCtx({ state: { data: { remote_evidence: false, scope_bindings: {} } }, ctx: c => { c.api = { getScope: () => null }; c.pid = pid; } });
    assert.equal(entryDisabled(ctx), false, pid + '：无自有绑定时入口可用（不是误禁）');
  }
  const bound = mkCtx({ state: { data: { remote_evidence: false, scope_bindings: JSON.parse('{"__proto__":"ssh:h"}') } }, ctx: c => { c.api = { getScope: () => null }; c.pid = '__proto__'; } });
  assert.equal(entryDisabled(bound), true, '自有键 __proto__ 且值非空：仍判远端');
});
