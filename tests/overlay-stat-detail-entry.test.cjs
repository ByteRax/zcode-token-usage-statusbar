const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v535 四卡「详情」入口（specs/usage-detail-center.md §1）：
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
  seed.window = { __zusageUsageDetail: { opens: [], open(kind, scope, el) { this.opens.push([kind, scope, !!el]); } } };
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
});
