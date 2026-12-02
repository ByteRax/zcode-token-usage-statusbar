/* 资源中心门面与既有分片钩子的契约测试（v500）。
   背景：review/05 测试缺口 M3——去掉 sysmonFaceHtml 的 zuRcMounted 抑制后 122 个既有用例全绿，
   门面 05-resmon-zz-boot.js 与既有分片里的钩子当时零覆盖。这里全部读 overlay.js 产物，
   变异产物必须变红（变异分片源不算）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, sliceOverlay, readOverlayPart } = require('./helpers/overlay-extract.cjs');

const helpers = getNamedSlice('barOrderHelpers');
const NOW = 1700000000000;
const FRAME = {
  v: 1, ts: NOW,
  cpu: { state: 'ok', pct: 23, cores: 8, load: [1.28, 1.11, 0.98] },
  mem: { state: 'ok', total: 17179869184, used: 10952166604, avail: 6227702580, pct: 63.8 },
  disk: { state: 'ok', vols: [{ id: '/', name: '', mount: '/', role: 'system', total: 549755813888, used: 348966092800, avail: 200746722088, free_pct: 36.5 }] },
};
const CFG = { metrics: { cpu: 1, mem: 1, disk: 1 }, format: 'auto', intervalMs: 5000, warnColors: 1, projectVol: 1, systemVol: 1,
  thresholds: { cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10 } };

function evalHelpers(extra) {
  const ctx = extra || {};
  vm.runInNewContext(helpers + '\nglobalThis.api = { normalizeSysmonCfg, sysmonFaceHtml, sysmonPreviewHtml };', ctx);
  return ctx.api;
}

test('sysmonFaceHtml：顶栏挂不挂载都不再抑制状态条的「系统状态」格（两套并行）；门面缺席时保持 V1 行为', () => {
  const base = evalHelpers({});
  const plain = base.sysmonFaceHtml(CFG, FRAME, 'full', NOW);
  assert.ok(plain.length > 20, '基线：V1 面照常渲染');
  const off = evalHelpers({ zuRcMounted: () => false }).sysmonFaceHtml(CFG, FRAME, 'full', NOW);
  assert.equal(off, plain, '门面说没挂载时面逐字不变');
  const on = evalHelpers({ zuRcMounted: () => true });
  for (const fmt of ['full', 'compact', 'minimal']) {
    assert.equal(on.sysmonFaceHtml(CFG, FRAME, fmt, NOW), base.sysmonFaceHtml(CFG, FRAME, fmt, NOW), '顶栏已挂载：' + fmt + ' 面照常渲染，与基线逐字一致');
  }
  assert.ok(on.sysmonPreviewHtml(CFG, FRAME, NOW).length > 20, '设置卡预览照常渲染');
  assert.equal(on.sysmonPreviewHtml(CFG, FRAME, NOW), base.sysmonPreviewHtml(CFG, FRAME, NOW), '预览内容与基线一致');
  assert.ok(on.sysmonFaceHtml(CFG, FRAME, 'full', NOW, true).length > 20, 'forPreview 显式放行');
});

/* 11 分片的精简 chip：顶栏挂不挂载都走同一条路（2026-11-29 起不再让位） */
const chipSlice = sliceOverlay('function syncSysmonChip() {', 'function restoreSysmonChip() {');
function chipCtx(mounted, extra) {
  const calls = { restore: 0, gitMount: 0 };
  const ctx = Object.assign({
    inactive: () => false,
    restoreSysmonChip: () => { calls.restore++; },
    gitMount: () => { calls.gitMount++; return null; },
    state: { theme: 'compact', show: { sysmon: 1 }, sysmonCfg: { metrics: { cpu: 1, mem: 0, disk: 0 } } },
    lastView: { remote: false, not_local: false },
  }, extra || {});
  if (mounted !== undefined) ctx.zuRcMounted = () => mounted;
  vm.runInNewContext(chipSlice + '\nglobalThis.sync = syncSysmonChip;', ctx);
  return { ctx, calls };
}
test('syncSysmonChip：顶栏挂不挂载都走同一条路；关掉状态条的「系统状态」→ 还原', () => {
  for (const c of [chipCtx(true), chipCtx(false), chipCtx(undefined)]) {
    c.ctx.sync();
    assert.equal(c.calls.restore, 1, '本地性判定成立但无挂载点时按原逻辑还原（顶栏挂着也一样）');
    assert.equal(c.calls.gitMount, 1, '照常找 chip 挂载点：顶栏挂载不再让精简 chip 让位');
  }
  /* 状态条那一格自己的开关关了 → 还原、不找挂载点 */
  const closedOn = chipCtx(true, { state: { theme: 'compact', show: { sysmon: 0 }, sysmonCfg: { metrics: { cpu: 1 } } } });
  closedOn.ctx.sync();
  assert.equal(closedOn.calls.restore, 1);
  assert.equal(closedOn.calls.gitMount, 0);
  assert.equal(/zuRcMounted/.test(chipSlice), false, '精简 chip 的同步里不再出现顶栏挂载判断');
});

/* 00 分片的订阅重算：资源中心的采样意愿并入 want/details，V2 需求块挂在 cfg.rc */
const wantSlice = sliceOverlay('function sysmonWantRecalc(force) {', '\n  var state = {');
function wantCtx(extra, cfgOver) {
  const reqs = [];
  const cfg = Object.assign({ metrics: { cpu: 1, mem: 1, disk: 1 }, intervalMs: 5000 }, cfgOver || {});
  const ctx = Object.assign({
    instances: [], state: { sysmonCfg: cfg }, sysLevelState: {}, sysFrame: null, sysmonSubSent: '',
    window: {}, stale: () => false, sysmonScheduleExpiry: () => {},
    pluginRequest: (name, payload) => reqs.push({ name, payload }),
  }, extra || {});
  vm.runInNewContext(wantSlice + '\nglobalThis.recalc = sysmonWantRecalc;', ctx);
  return { ctx, reqs, cfg };
}
const rcBlock = (c, details) => ({ proto: 2, metrics: ['cpu'], scopes: ['system'], details: details });

test('sysmonWantRecalc：顶栏 / Tooltip 的采样意愿并入 want，V2 需求块挂在 cfg.rc', () => {
  const v2 = wantCtx({ zuRcWantsSamples: () => true, zuRcWantsDetails: () => true, zuRcRcBlock: rcBlock }, { schemaVersion: 2 });
  v2.ctx.recalc(true);
  assert.equal(v2.reqs.length, 1);
  assert.equal(v2.reqs[0].name, 'sysmon-sub');
  assert.equal(v2.reqs[0].payload.want, true, '无实例要采样时资源中心也能拉起订阅');
  assert.equal(v2.reqs[0].payload.cfg.rc.proto, 2);
  assert.equal(v2.reqs[0].payload.cfg.rc.details, true, 'Tooltip 打开时带明细');
  assert.equal(v2.reqs[0].payload.cfg.intervalMs, 5000, 'V1 配置键原样保留');
  assert.equal(v2.reqs[0].payload.cfg.metrics.cpu, true, '带明细时沿既有 V1 逻辑把三项指标全开');
  assert.equal(v2.reqs[0].payload.cfg.schemaVersion, 2);

  const samplesOnly = wantCtx({ zuRcWantsSamples: () => true, zuRcWantsDetails: () => false, zuRcRcBlock: rcBlock }, { schemaVersion: 2 });
  samplesOnly.ctx.recalc(true);
  assert.equal(samplesOnly.reqs[0].payload.cfg.rc.details, false, '只要样本时不开明细');
});

test('sysmonWantRecalc：门面缺席（旧产物）或配置仍是 V1 时订阅载荷逐字不变、不带 rc', () => {
  const legacy = wantCtx();
  legacy.ctx.recalc(true);
  assert.equal(legacy.reqs.length, 1);
  assert.equal(legacy.reqs[0].name, 'sysmon-sub');
  const p = legacy.reqs[0].payload;
  assert.equal(p.want, false);
  assert.ok(p.cfg === legacy.cfg, '配置对象原样透传（不复制、不加键）');
  assert.equal(p.projectPath, '');
  assert.equal(p.projectPaths.length, 0);

  const v1Cfg = wantCtx({ zuRcWantsSamples: () => true, zuRcRcBlock: rcBlock });
  v1Cfg.ctx.recalc(true);
  assert.equal(v1Cfg.reqs[0].payload.want, true, '意愿并入不依赖 schema 版本');
  assert.equal(Object.prototype.hasOwnProperty.call(v1Cfg.reqs[0].payload.cfg, 'rc'), false, '配置未升级到 v2 时不挂需求块');

  const idle = wantCtx({ zuRcWantsSamples: () => false, zuRcRcBlock: rcBlock }, { schemaVersion: 2 });
  idle.ctx.recalc(true);
  assert.equal(idle.reqs[0].payload.want, false, '顶栏 / Tooltip 都不要样本时不拉起订阅');
});

/* 真实联动（09-tooltip M-1）：真实注册表分片 × 真实 00 订阅重算切片 × 真实 Tooltip 意愿。
 * zuRcWantsSamples/Details 桩即 Tooltip 的 zuRcTipWants 产出（tooltip 测试锁定 open ⇒ {want,details}=true），
 * 这里验证整条采样链：打开 → cfg.rc.metrics 全 11 项；关闭 → 回到已启用集合。 */
const registryPart = readOverlayPart('05-resmon-registry.js');
test('sysmonWantRecalc × 真实注册表：Tooltip 打开 → rc.metrics 全 11 项；关闭 → 已启用集合（M-1）', () => {
  const mk = (wantDetails) => {
    const reqs = [];
    const ctx = {
      instances: [], state: { sysmonCfg: null }, sysLevelState: {}, sysFrame: null, sysmonSubSent: '',
      window: {}, stale: () => false, sysmonScheduleExpiry: () => {},
      zuRcWantsSamples: () => true,
      zuRcWantsDetails: () => wantDetails,
      pluginRequest: (name, payload) => reqs.push({ name, payload }),
    };
    vm.runInNewContext(helpers + '\n' + registryPart + '\n' + wantSlice + '\nglobalThis.recalc = sysmonWantRecalc;', ctx);
    /* 真实链路：state.sysmonCfg 恒为归一化 V2 配置（默认仅 cpu/memory/storage/network 启用） */
    vm.runInContext('state.sysmonCfg = zuRcRegNormalize(null);', ctx);
    return { ctx, reqs };
  };
  const open = mk(true);
  open.ctx.recalc(true);
  assert.equal(open.reqs.length, 1);
  const rcOpen = open.reqs[0].payload.cfg.rc;
  assert.equal(rcOpen.proto, 2);
  assert.equal(rcOpen.details, true);
  assert.equal(rcOpen.metrics.join(), 'cpu,memory,storage,network,diskIo,gpu,temperature,battery,processes,uptime,performance',
    'Tooltip 打开：采样覆盖全部注册指标（顶栏关掉的详情也要采）');
  assert.equal(rcOpen.metrics.indexOf('mem'), -1, '旧键别名 mem 不进采样列表');
  assert.equal(rcOpen.metrics.indexOf('disk'), -1, '旧键别名 disk 不进采样列表');
  const closed = mk(false);
  closed.ctx.recalc(true);
  const rcClosed = closed.reqs[0].payload.cfg.rc;
  assert.equal(rcClosed.details, false);
  assert.equal(rcClosed.metrics.join(), 'cpu,memory,storage,network', '关闭：回到默认已启用集合');
});

/* 真实联动（2026-11-30 空载治理复审 M-1）：真实注册表 × 真实 00 订阅重算切片 × 真实设置页消费者标志。
 * 00 分片的发送签名只含 want | cfg | projectPaths、不含 rc 块：顶栏消费中（want=true、details=false、cfg 未变）时，
 * 分区可见性翻转若走非 force 重发会被签名去重吞掉——主进程一直只采顶栏展示范围（设置页预览恒「采集中」），
 * 反向也收不回。spy 计数验证不到这层去重，这里跑真实的 sysmonWantRecalc 并记录 sysmon-sub 载荷。 */
const panelFlagSlice = sliceOverlay('var ZU_RC_SET_PANEL_ON = false;', 'function zuRcSetStoreBind() {');
test('sysmonWantRecalc × 设置页消费者：分区可见性翻转必须穿过发送签名去重（扩到全部启用范围 / 收回）', () => {
  const reqs = [];
  const ctx = {
    instances: [], state: { sysmonCfg: null }, sysLevelState: {}, sysFrame: null, sysmonSubSent: '',
    window: {}, stale: () => false, sysmonScheduleExpiry: () => {},
    zuRcWantsSamples: () => true,
    zuRcWantsDetails: () => false,          // 顶栏消费中、Tooltip 未开
    zuRcTopScopesFor: () => ['system'],     // 顶栏只展示 system（范围矩阵见 overlay-resmon-registry）
    zuRcTipActiveTab: () => 'overview',
    pluginRequest: (name, payload) => reqs.push({ name, payload }),
  };
  vm.runInNewContext(helpers + '\n' + registryPart + '\n' + panelFlagSlice + '\n' + wantSlice
    + '\nglobalThis.recalc = sysmonWantRecalc;', ctx);
  vm.runInContext('state.sysmonCfg = zuRcRegNormalize(null);', ctx);
  const scopes = () => reqs[reqs.length - 1].payload.cfg.rc.scopes.join();
  ctx.recalc(true);                          // 首发强制：顶栏收窄口径
  assert.equal(reqs.length, 1);
  assert.equal(scopes(), 'system');
  ctx.recalc();                              // 门面对账拍的非 force 重算：签名未变，去重
  assert.equal(reqs.length, 1, '无变化的对账拍不重发');
  ctx.zuRcSetPanelOnSet(true);               // 资源分区可见
  assert.equal(reqs.length, 2, '分区打开必须穿过发送签名去重到达主进程');
  assert.equal(scopes(), 'system,electron,plugin', '设置页在场：全部启用范围');
  ctx.zuRcSetPanelOnSet(true);               // 同值幂等
  assert.equal(reqs.length, 2);
  ctx.recalc();                              // 分区在场期间的常规对账拍：签名已变过一次后才去重
  assert.equal(reqs.length, 2);
  ctx.zuRcSetPanelOnSet(false);              // 离开分区
  assert.equal(reqs.length, 3, '分区关闭必须收回订阅（否则 nettop / ps 进程树 / 目录扫描在无人消费时继续跑）');
  assert.equal(scopes(), 'system');
});

/* 门面的挂载态对账已删除（2026-11-29）：顶栏与状态条「系统状态」格各自独立开关、并行显示，
   不再有「恒恰好一个在显示」的对账。产物里不许残留：残留半截会比没有更糟（会让某一侧莫名消失）。 */
test('挂载态对账已删除：产物里没有 zuRcMountSync / 挂载脉冲，既有分片不再按顶栏挂载态让位', () => {
  assert.equal(/zuRcMountSync|zuRcBootMounted/.test(readOverlayPart('05-resmon-zz-boot.js')), false, '门面里没有挂载态对账');
  assert.equal(/zuRcTopMountPulse|zuRcMountSync/.test(readOverlayPart('05-resmon-topbar.js')), false, '顶栏里没有挂载脉冲');
  for (const part of ['00-boot-state-i18n.js', '11-instance-toolbar-chips.js', '12-instance-mount-and-boot.js']) {
    assert.equal(/zuRcMounted/.test(readOverlayPart(part)), false, part + ' 不再读顶栏挂载态');
  }
});

/* 12 分片的分栏采样意愿：资源中心开着（cfg.enabled）时分栏要采样并上报项目路径，与状态条那一格开没开无关。
   2026-11-29 真机实证：缺这一条时主进程收不到项目路径、帧里项目卷列表为空，顶栏「存储」恒显 —。 */
const interestSlice = sliceOverlay('sysmonInterested: function () {', 'return r;\n      },', { includeEnd: true });
function interestCtx(master, opts) {
  const o = opts || {};
  const ctx = {
    inactive: () => !!o.inactive,
    state: { show: { sysmon: o.sysmonOff ? 0 : 1 }, theme: o.theme || 'default' },
    curDisplay: o.display || '',
    main: { querySelector: () => (o.legacyCell ? {} : null) },
    tipFor: null, tip: { style: { display: 'none' } },
    panel: { classList: { contains: () => false }, querySelector: () => null },
    sysmonChipMounted: () => !!o.chip,
    api: { getScope: () => (o.noScope ? null : { sid: 'sess_1', identity: o.remote ? 'r1' : '', workspacePath: '/w/proj' }) },
  };
  if (master !== undefined) ctx.zuRcMasterOn = () => master;   // 资源中心总开关的替身（真实实现读 cfg.enabled）
  vm.runInNewContext('globalThis.interest = ({ ' + interestSlice + ' }).sysmonInterested;', ctx);
  return ctx.interest();
}
test('sysmonInterested：资源中心开着的分栏要采样并上报项目路径；状态条那一格的开关单独起作用（两套互不相干）', () => {
  const cases = [
    [interestCtx(true), { want: true, projectPath: '/w/proj' }, '资源中心开着 + 状态条那一格开着：要采样 + 项目路径'],
    [interestCtx(true, { sysmonOff: true }), { want: true, projectPath: '/w/proj' }, '资源中心开着、状态条那一格关着：分栏仍要采样并上报项目路径'],
    [interestCtx(false), { want: false, projectPath: '/w/proj' }, '资源中心关着且没有状态条那一格：不采样（项目路径照常随带上报，由 want 决定是否采）'],
    [interestCtx(false, { sysmonOff: true }), { want: false, projectPath: '/w/proj' }, '两个都关：不采样'],
    [interestCtx(undefined, { legacyCell: true }), { want: true, projectPath: '/w/proj' }, '门面缺席 + 状态条那一格在：v497 行为不变'],
    [interestCtx(false, { legacyCell: true }), { want: true, projectPath: '/w/proj' }, '资源中心关着、状态条那一格开着：只靠那一格采样'],
    [interestCtx(true, { legacyCell: true }), { want: true, projectPath: '/w/proj' }, '两个都开：要采样（不会互相抵消）'],
    [interestCtx(true, { remote: true }), { want: false, projectPath: '' }, '远端分栏：资源中心开着也不单独触发采样（整窗远端时顶栏不挂、没有显示面），不借本地项目路径'],
    [interestCtx(true, { inactive: true }), { want: false, projectPath: '' }, '非活动分栏：首行早退，什么都不报'],
  ];
  for (const [got, want, msg] of cases) assert.deepEqual(JSON.parse(JSON.stringify(got)), want, msg);
});

/* 门面的采样意愿（真实 zuRcWantsSamples 切片 + 真实 zuRcMasterOn 实现）：总开关只看 cfg.enabled。
   此前这里只有替身调用点，实现体无人锁定——把门读回 state.show.sysmon、或复加已删除的 location 判断都不会红
   （审查变异 M19 / M20 幸存）。 */
const wantsSlice = sliceOverlay('function zuRcMobile() {', 'function zuRcWantsDetails() {');
function wantsCtx(enabled, opts) {
  const o = opts || {};
  const ctx = {
    window: {}, state: { show: { sysmon: o.showSysmon === undefined ? 1 : o.showSysmon }, sysmonCfg: { schemaVersion: 2, enabled: enabled, location: o.location } },
    zuRcCfg: () => ctx.state.sysmonCfg,   // 真实实现在注册表分片：读 state.sysmonCfg
    zuRcTopWants: () => ({ want: !!o.top }), zuRcTipWants: () => ({ want: !!o.tip }),
  };
  vm.runInNewContext(wantsSlice + '\nglobalThis.wants = zuRcWantsSamples; globalThis.masterOn = zuRcMasterOn;', ctx);
  return ctx;
}
test('zuRcWantsSamples（真实实现）：总开关关着时顶栏 / Tooltip 的意愿都不算数；开着时任一意愿成立即要采样', () => {
  assert.equal(wantsCtx(true, { top: true }).wants(), true, '开 + 顶栏要采样');
  assert.equal(wantsCtx(true, { tip: true }).wants(), true, '开 + Tooltip 要采样');
  assert.equal(wantsCtx(true, {}).wants(), false, '开着但没人要');
  assert.equal(wantsCtx(false, { top: true, tip: true }).wants(), false, '总开关关：顶栏与 Tooltip 都要也不采');
  assert.equal(wantsCtx(false, { top: true, showSysmon: 1 }).wants(), false, '总开关关、状态条那一格开着：顶栏的意愿不算（两套互不相干）');
  assert.equal(wantsCtx(undefined, { top: true }).masterOn(), false, 'enabled 不是布尔（读不到配置）：按关处理');
  assert.equal(wantsCtx(true, { top: true, location: 'legacy' }).wants(), true, '旧配置里的 location 值不参与判断');
});

/* 面板重建后的通用复选框回填（06 分片）：资源中心分区的复选框不按 state.show 回填。
   它们的勾选态由分片按自己的配置渲染；按 data-k 对不上号地写一遍，切语言后会闪出错的勾选态（审查 R3）。 */
const backfillSlice = sliceOverlay('panel.querySelectorAll("input[type=checkbox][data-k]").forEach(function (cb) {\n        /* 资源中心分区', 'var ovInput = panel.querySelector(".zu-ctxov");');
const backfillSites = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'overlay.js'), 'utf8')
  .match(/panel\.querySelectorAll\("input\[type=checkbox\]\[data-k\]"\)\.forEach\(function \(cb\) \{\n\s*\/\* 资源中心分区(?:[^\n]*\n)*?\s*if \(cb\.closest && cb\.closest\("\.zu-rc"\)\) return;/g) || [];
test('面板重建的通用复选框回填：跳过资源中心分区（.zu-rc），其余复选框照旧按 state.show 回填', () => {
  const rcMaster = { dataset: { k: 'sysmon' }, checked: true, closest: (sel) => (sel === '.zu-rc' ? {} : null) };
  const git = { dataset: { k: 'git' }, checked: false, closest: () => null };
  const bare = { dataset: { k: 'turn' }, checked: true };   // 老夹具的复选框可能没有 closest
  const ctx = { panel: { querySelectorAll: () => [rcMaster, git, bare] }, state: { show: { git: 1 } } };
  vm.runInNewContext(backfillSlice, ctx);
  assert.equal(rcMaster.checked, true, '资源中心总开关的勾选态不被 state.show.sysmon（这里没开）改写');
  assert.equal(git.checked, true, '普通复选框照旧按 state.show 回填');
  assert.equal(bare.checked, false, '没有 closest 的复选框照旧回填（守卫不抛错）');
  assert.equal(backfillSites.length, 2, '面板里两处通用复选框回填（重建 / syncPanel）都先跳过资源中心分区');
});

/* ---------- 空载退避的 ≤600ms 恢复出口（2026-11-30 复审；变异打 overlay.js 产物）---------- */
test('门面 zuRcTick：Tooltip 开态翻转沿调用 zuPerfRafKick（打开后 ≤600ms 恢复帧链；同态不重复）', () => {
  let tipOpen = false, kicks = 0;
  const ctx = {
    stale: () => false, zuRcMobile: () => false, FATAL: {},
    zuRcExpose() { }, zuRcSyncModules() { }, zuRcTopSync() { }, zuRcSettingsLive() { },
    zuRcTipIsOpen: () => tipOpen,
    zuPerfRafKick() { kicks++; },
    nowMs: () => 0,
  };
  const src = sliceOverlay('var zuRcBootTipOn = false;', 'var zuRcBootSetSyncAt = 0;');
  vm.runInNewContext(src + '\nglobalThis.tick = zuRcTick;', ctx);
  ctx.tick();
  assert.equal(kicks, 0, '初态（未开）不 kick');
  tipOpen = true; ctx.tick();
  assert.equal(kicks, 1, '打开翻转沿立即 kick（对账拍 600ms 内恢复帧链）');
  ctx.tick(); ctx.tick();
  assert.equal(kicks, 1, '同态不重复 kick');
  tipOpen = false; ctx.tick();
  assert.equal(kicks, 2, '关闭翻转沿重查（退避条件不成立则不再排帧）');
  ctx.tick();
  assert.equal(kicks, 2);
});
