'use strict';
/* 资源中心注册表：配置 schema v2 归一化、旧值保留、
 * 写入校验、rc 采集需求块、格式化与严重度防抖的 VM 行为锁。
 * 共享 store 的行为锁在 tests/overlay-resmon-store.test.cjs（不重复）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 载入 00 分片的 sysmon 助手切片 + 注册表分片；返回 { api, ctx }——ctx 是真实沙箱对象（断言读它）。 */
function load(extra) {
  const ctx = Object.assign({
    window: {},
    L: (zh, en) => (ctx.state.lang === 'en' ? en : zh),
    state: { lang: 'zh', show: { sysmon: 0 }, sysmonCfg: null },
    FATAL: {}, instances: [], sysFrame: null, persisted: 0, recalc: 0, notified: [],
    persistSysmonCfg() { ctx.persisted++; },
    sysmonWantRecalc() { ctx.recalc++; },
    zuRcStoreNotify(kind) { ctx.notified.push(kind); },
  }, extra || {});
  vm.runInNewContext(getNamedSlice('barOrderHelpers') + '\n' + readOverlayPart('00-ui-a-tokens-and-icons.js') + '\n' + readOverlayPart('05-resmon-registry.js') + '\n' +
    'globalThis.api = { zuRcDefaultCfg, zuRcNormalizeCfg: zuRcRegNormalize, zuRcMetricDef, zuRcScopeDef, zuRcIcon, zuRcApplicable, zuRcCfg,' +
    ' zuRcSetCfg, zuRcRcBlock, zuRcReasonText, zuRcEsc, zuRcFmtBytes, zuRcFmtBytesFull, zuRcFmtRate, zuRcFmtSec, zuRcFmtMs,' +
    ' zuRcFmtInt, zuRcSevOf, zuRcSevSmoothed, ZU_RC_METRICS, ZU_RC_SCOPES, ZU_RC_ICONS };', ctx);
  /* 切片自带 00 分片的真实 persistSysmonCfg / sysmonWantRecalc：装载后覆写为计数桩 */
  ctx.persistSysmonCfg = () => { ctx.persisted++; };
  ctx.sysmonWantRecalc = () => { ctx.recalc++; };
  return { api: ctx.api, ctx };
}
const plain = (v) => JSON.parse(JSON.stringify(v));

test('注册表：三范围、11 项指标、默认序与适用范围', () => {
  const { api } = load();
  assert.equal(api.ZU_RC_SCOPES.map((s) => s.id).join(), 'system,electron,plugin');
  assert.equal(api.ZU_RC_METRICS.length, 11);
  assert.equal(api.ZU_RC_METRICS.map((m) => m.id).join(), 'cpu,memory,storage,network,diskIo,gpu,temperature,battery,processes,uptime,performance');
  assert.equal(api.zuRcMetricDef('nope'), null);
  assert.equal(api.zuRcScopeDef('plugin').short, '插件');
  assert.equal(api.zuRcScopeDef('nope').id, 'system');
  assert.equal(api.zuRcApplicable('temperature', 'system'), true);
  assert.equal(api.zuRcApplicable('temperature', 'plugin'), false);
  assert.equal(api.zuRcApplicable('battery', 'electron'), false);
  assert.equal(api.zuRcApplicable('gpu', 'plugin'), true, 'GPU 三范围都在表内（取不到由样本 unavailable 表达）');
  const ico = api.zuRcIcon('cpu', 'zu-rc-x');
  assert.ok(ico.indexOf('viewBox="0 0 24 24"') > 0 && ico.indexOf('stroke="currentColor"') > 0 && ico.indexOf('class="zu-rc-x"') > 0);
  assert.ok(api.zuRcIcon('no-such-icon').indexOf('<path') > 0, '未知图标回退波形');
  assert.equal(api.zuRcMetricDef('performance').head.electron[0], '帧 P95');
  assert.equal(api.zuRcMetricDef('performance').head.plugin[0], '任务');
});

test('补丁键名单：恰为 8 常规 + 4 实验，cv 与 mask 已退役（默认配置与归一化都不再带它们）', () => {
  const { api } = load();
  const EXPECT = ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'quiet', 'backfill', 'stormGuard'];
  assert.deepEqual(Object.keys(api.zuRcDefaultCfg().patches).sort(), EXPECT.slice().sort(), '默认配置补丁键');
  const legacy = api.zuRcNormalizeCfg({ patches: { cv: true, mask: true }, customPatchSnapshot: { cv: true, mask: true } });
  assert.deepEqual(Object.keys(legacy.patches).sort(), EXPECT.slice().sort(), '老配置里的 cv、mask 被丢弃、不回流');
  assert.deepEqual(Object.keys(legacy.customPatchSnapshot).sort(), EXPECT.slice().sort(), '快照同样按名单重建');
  assert.equal(legacy.patches.cv, undefined, 'cv 键不存在');
  assert.equal(legacy.patches.mask, undefined, 'mask 键不存在（2027-01-01 退役：4.0.0 起宿主消息层无渐隐遮罩）');
  assert.equal(legacy.customPatchSnapshot.mask, undefined, '快照里同样不带 mask');
});

test('默认配置：仅观测、补丁与实验默认关、日志默认关、首次启用 CPU/内存/存储/网络', () => {
  const { api } = load();
  const c = api.zuRcDefaultCfg();
  assert.equal(c.schemaVersion, 2);
  assert.equal(c.skin, 'C');
  assert.equal(c.enabled, true, '资源中心总开关默认开（2026-11-30 用户决定；2026-11-29 起与状态条「系统状态」格的开关分开）');
  assert.equal('location' in c, false, '没有「展示位置」键');
  assert.equal(c.enabledScopes.join(), 'system,electron,plugin');
  assert.equal(c.activeScope, 'system');
  assert.equal(c.compareScopes.join(), 'system,electron');
  assert.deepEqual(plain(Object.keys(c.metrics).filter((k) => c.metrics[k]).sort()), ['cpu', 'disk', 'mem', 'memory', 'network', 'storage'].sort());
  assert.equal(c.observe, true);
  assert.equal(c.protectionMode, 'observe');
  assert.equal(Object.keys(c.patches).filter((k) => c.patches[k]).length, 0);
  assert.equal(c.observations.timer, false);
  assert.equal(c.observations.anchor, false);
  assert.equal(c.observations.frame, true);
  assert.equal(c.diagnostics.log, false);
  assert.equal(c.diagnostics.logBudgetMB, 50);
  assert.equal(c.diagnostics.retentionDays, 14);
  assert.equal(c.history, true);
  assert.equal(c.thresholds.warnMs, 50);
  assert.equal(c.thresholds.badMs, 100);
  assert.equal(c.thresholds.batteryLow, 20);
  const a = api.zuRcDefaultCfg(), b = api.zuRcDefaultCfg();
  a.metrics.cpu = false;
  assert.equal(b.metrics.cpu, true, '每次返回全新对象');
});

test('v1 → v2 归一化：旧键旧值一律保留、新增项不强开、别名同值', () => {
  const { api } = load();
  const v1 = { metrics: { cpu: true, mem: false, disk: true }, format: 'compact', intervalMs: 3000, diskIntervalMs: 120000,
    warnColors: false, projectVol: false, systemVol: true,
    thresholds: { cpuWarn: 70, cpuCrit: 95, memWarn: 80, memCrit: 99, diskFreeWarn: 20, diskFreeCrit: 5 } };
  const c = api.zuRcNormalizeCfg(v1);
  assert.equal(c.schemaVersion, 2);
  assert.equal(c.format, 'compact');
  assert.equal(c.intervalMs, 3000);
  assert.equal(c.diskIntervalMs, 120000);
  assert.equal(c.warnColors, false);
  assert.equal(c.projectVol, false);
  assert.equal(c.thresholds.cpuWarn, 70);
  assert.equal(c.thresholds.cpuCrit, 95);
  assert.equal(c.metrics.memory, false, 'mem → memory');
  assert.equal(c.metrics.mem, false, '别名同值');
  assert.equal(c.metrics.storage, true);
  assert.equal(c.metrics.disk, true);
  assert.equal(c.metrics.gpu, false, '新增项不强开');
  assert.equal(c.metrics.network, true, '默认开的保持默认开');
  assert.equal(c.observe, true);
  assert.equal(c.protectionMode, 'observe');
  assert.equal(Object.keys(c.patches).filter((k) => c.patches[k]).length, 0);
  assert.equal(c.diagnostics.log, false);
  assert.equal(c.skin, 'C');
  const c2 = api.zuRcNormalizeCfg({ metrics: { memory: false } });
  assert.equal(c2.metrics.mem, false, '规范键回写旧键');
  const c3 = api.zuRcNormalizeCfg({ metrics: { disk: false } });
  assert.equal(c3.metrics.storage, false);
});

test('归一化：范围 / 配对 / 排序 / 优先级 / 枚举 / 数值钳制', () => {
  const { api } = load();
  let c = api.zuRcNormalizeCfg({ enabledScopes: [] });
  assert.equal(c.enabledScopes.join(), 'system', '至少一范围');
  c = api.zuRcNormalizeCfg({ enabledScopes: ['plugin', 'plugin', 'bad'], activeScope: 'system' });
  assert.equal(c.enabledScopes.join(), 'plugin');
  assert.equal(c.activeScope, 'plugin', '当前范围必须在启用集合内');
  assert.equal(c.compareScopes.join(), 'plugin', '只剩一范围则单值');
  c = api.zuRcNormalizeCfg({ enabledScopes: ['plugin', 'electron', 'system'], compareScopes: ['plugin', 'plugin'] });
  assert.equal(c.compareScopes.join(), 'plugin,electron', '配对去重并按启用顺序补齐');
  c = api.zuRcNormalizeCfg({ compareScopes: ['electron', 'system'] });
  assert.equal(c.compareScopes.join(), 'electron,system');
  c = api.zuRcNormalizeCfg({ metricOrder: ['gpu', 'gpu', 'bad', 'cpu'], metricPriority: { cpu: 'low', gpu: 'mega' } });
  assert.equal(c.metricOrder.slice(0, 2).join(), 'gpu,cpu', '排序去重剔非法');
  assert.equal(c.metricOrder.length, 11, '缺项补尾');
  assert.equal(c.metricPriority.cpu, 'low');
  assert.equal(c.metricPriority.gpu, 'normal', '优先级非法回默认');
  c = api.zuRcNormalizeCfg({ skin: 'Z', location: 'legacy', protectionMode: 'weird', collectSec: 7 });
  assert.equal(c.skin, 'C');
  assert.equal('location' in c, false, '旧的 location 值被丢弃');
  assert.equal(c.protectionMode, 'observe');
  assert.equal(c.collectSec, 5);
  c = api.zuRcNormalizeCfg({ collectSec: 30, throttleMs: 5, netIntervalMs: 1, tempIntervalMs: 999999, batteryIntervalMs: 'x', procNetIntervalMs: 5 });
  assert.equal(c.collectSec, 30);
  assert.equal(c.throttleMs, 30);
  assert.equal(c.netIntervalMs, 2000);
  assert.equal(c.tempIntervalMs, 120000);
  assert.equal(c.batteryIntervalMs, 30000);
  assert.equal(c.procNetIntervalMs, 10000, '应用网络：低于下限钳到 10 秒');
  assert.equal(api.zuRcNormalizeCfg({ procNetIntervalMs: 999999 }).procNetIntervalMs, 60000, '应用网络：上限 60 秒');
  assert.equal(api.zuRcNormalizeCfg({}).procNetIntervalMs, 10000, '应用网络：默认 10 秒');
  assert.equal(api.zuRcNormalizeCfg({ procNetIntervalMs: 'x' }).procNetIntervalMs, 10000, '应用网络：非数值回默认');
  c = api.zuRcNormalizeCfg({ diagnostics: { log: 1, logBudgetMB: 30, retentionDays: 99 } });
  assert.equal(c.diagnostics.log, true);
  assert.equal(c.diagnostics.logBudgetMB, 50, '预算只收 20/50/100/200');
  assert.equal(c.diagnostics.retentionDays, 30);
  c = api.zuRcNormalizeCfg({ someFutureKey: { a: 1 } });
  assert.equal(plain(c.someFutureKey).a, 1, '未知键保留');
});

test('归一化：阈值关系（读入的遗留非法按上游同款修正）与观测项', () => {
  const { api } = load();
  let c = api.zuRcNormalizeCfg({ thresholds: { warnMs: 200, badMs: 100 } });
  assert.equal(c.thresholds.warnMs, 200);
  assert.equal(c.thresholds.badMs, 201);
  c = api.zuRcNormalizeCfg({ thresholds: { batteryLow: 0 } });
  assert.equal(c.thresholds.batteryLow, 1);
  c = api.zuRcNormalizeCfg({ protectionMode: 'observe', patches: { throttle: true } });
  assert.equal(c.patches.throttle, false, '仅观测时补丁恒关');
  c = api.zuRcNormalizeCfg({ protectionMode: 'custom', patches: { throttle: true, nope: true }, observations: { timer: true, frame: 0 } });
  assert.equal(c.patches.throttle, true);
  assert.equal(c.patches.nope, undefined);
  assert.equal(c.observations.timer, true);
  assert.equal(c.observations.frame, false);
});

test('zuRcSetCfg：写入出口（持久化 + 重发订阅 + 通知）与阈值关系校验', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = api.zuRcNormalizeCfg(null);
  const r = api.zuRcSetCfg({ skin: 'A', metrics: { gpu: true }, thresholds: { cpuWarn: 75 } });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.skin, 'A');
  assert.equal(ctx.state.sysmonCfg.metrics.gpu, true);
  assert.equal(ctx.state.sysmonCfg.metrics.cpu, true, '深合并不丢其它指标');
  assert.equal(ctx.state.sysmonCfg.thresholds.cpuCrit, 90);
  assert.equal(ctx.persisted, 1);
  assert.equal(ctx.recalc, 1);
  assert.equal(ctx.notified.join(), 'cfg');
  const bad = api.zuRcSetCfg({ thresholds: { cpuWarn: 95 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].key, 'thresholds.cpuWarn');
  assert.equal(ctx.state.sysmonCfg.thresholds.cpuWarn, 75, '非法不写入、保留原生效值');
  assert.equal(ctx.persisted, 1, '非法不持久化');
  assert.equal(api.zuRcSetCfg({ thresholds: { warnMs: 150 } }).ok, false, 'warnMs ≥ badMs 非法');
  assert.equal(api.zuRcSetCfg({ thresholds: { diskFreeWarn: 5 } }).ok, false, '磁盘可用率 warn ≤ crit 非法');
  assert.equal(api.zuRcSetCfg('junk').ok, false);
  assert.equal(api.zuRcSetCfg({ enabledScopes: ['plugin'] }).ok, true);
  assert.equal(ctx.state.sysmonCfg.activeScope, 'plugin', '范围变化后当前范围随之修正');
});

test('zuRcSetCfg：预设语义（自定义快照、均衡取已验证常规项、逐项改动进入自定义）', () => {
  const { api, ctx } = load({ zuPatchBalancedSet: () => ({ throttle: true, hidden: true, bigSession: true, pace: true }) });
  ctx.state.sysmonCfg = api.zuRcNormalizeCfg(null);
  let r = api.zuRcSetCfg({ protectionMode: 'balanced' });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.protectionMode, 'balanced');
  assert.equal(ctx.state.sysmonCfg.patches.throttle, true);
  assert.equal(ctx.state.sysmonCfg.patches.hidden, true);
  assert.equal(ctx.state.sysmonCfg.patches.bigSession, false, '大历史保护永不进均衡');
  assert.equal(ctx.state.sysmonCfg.patches.pace, false, '实验永不进均衡');
  r = api.zuRcSetCfg({ patches: { throttle: false, adaptive: true } });
  assert.equal(ctx.state.sysmonCfg.protectionMode, 'custom', '逐项改动即进入自定义');
  assert.equal(ctx.state.sysmonCfg.patches.adaptive, true);
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.adaptive, true, '自定义模式下快照跟随');
  r = api.zuRcSetCfg({ protectionMode: 'observe' });
  assert.equal(Object.keys(ctx.state.sysmonCfg.patches).filter((k) => ctx.state.sysmonCfg.patches[k]).length, 0, '仅观测全关');
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.adaptive, true, '离开自定义前存快照');
  r = api.zuRcSetCfg({ protectionMode: 'custom' });
  assert.equal(ctx.state.sysmonCfg.patches.adaptive, true, '回到自定义恢复快照');
  ctx.zuPatchBalancedSet = () => ({});
  api.zuRcSetCfg({ protectionMode: 'balanced' });
  assert.equal(Object.keys(ctx.state.sysmonCfg.patches).filter((k) => ctx.state.sysmonCfg.patches[k]).length, 0, '当前宿主无已验收项时均衡为空集');
  // v505：已在均衡再选一次均衡 → 按当前 ZCode 版本的验收表重取（此前只在模式变化时取，宿主升级残留的均衡配置刷新不了）
  ctx.zuPatchBalancedSet = () => ({ refocus: true, pace: true });
  r = api.zuRcSetCfg({ protectionMode: 'balanced' });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.protectionMode, 'balanced');
  assert.equal(ctx.state.sysmonCfg.patches.refocus, true, '已在均衡再选均衡：按当前验收表重取');
  assert.equal(ctx.state.sysmonCfg.patches.pace, false, '实验仍不进均衡');
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.adaptive, true, '再选均衡不动自定义快照');
});

/* 离开自定义时的快照（2026-11-30）：「一键还原」「恢复默认」显式带着全关快照，此前被「离开 custom 前自动存当前补丁选择」盖掉，
 * 切回自定义会把已清掉的补丁恢复出来；切「仅观测」则显式带着现有快照要保留。 */
test('zuRcSetCfg：离开自定义时显式带了 customPatchSnapshot 对象就以它为准；没带（或不是对象）才自动存当前补丁选择', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = api.zuRcNormalizeCfg(null);
  api.zuRcSetCfg({ patches: { throttle: true, paneHold: true } });   // 逐项改动进入自定义，快照跟随
  assert.equal(ctx.state.sysmonCfg.protectionMode, 'custom');
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.throttle, true);
  // 「一键还原」/「恢复默认」的载荷形状：显式全关快照
  let r = api.zuRcSetCfg({ protectionMode: 'observe', patches: { throttle: false, paneHold: false }, customPatchSnapshot: { throttle: false, paneHold: false } });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.throttle, false, '显式快照优先于「离开自定义前自动存」');
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.paneHold, false);
  api.zuRcSetCfg({ protectionMode: 'custom' });
  assert.equal(ctx.state.sysmonCfg.patches.throttle, false, '回到自定义不再恢复已清空的选择');
  assert.equal(ctx.state.sysmonCfg.patches.paneHold, false);
  // 切「仅观测」的载荷形状：显式带着现有快照 → 保留
  api.zuRcSetCfg({ patches: { pace: true } });
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.pace, true);
  r = api.zuRcSetCfg({ protectionMode: 'observe', customPatchSnapshot: { pace: true } });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.pace, true, '显式带来的快照原样保留');
  api.zuRcSetCfg({ protectionMode: 'custom' });
  assert.equal(ctx.state.sysmonCfg.patches.pace, true, '回到自定义恢复它');
  // 没带快照：维持原语义（自动存当前补丁选择）
  api.zuRcSetCfg({ protectionMode: 'observe' });
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.pace, true, '没带快照 → 自动存');
  api.zuRcSetCfg({ protectionMode: 'custom' });
  assert.equal(ctx.state.sysmonCfg.patches.pace, true);
  // 不是对象的值不算显式快照
  api.zuRcSetCfg({ patches: { quiet: true } });
  r = api.zuRcSetCfg({ protectionMode: 'observe', customPatchSnapshot: 'junk' });
  assert.equal(r.ok, true);
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.quiet, true, '非对象值不算显式快照，仍自动存');
  assert.equal(ctx.state.sysmonCfg.customPatchSnapshot.pace, true);
});

test('zuRcRcBlock：details=true 上报全部注册指标（展示门不参与采样，M-1）；details=false 只报已启用', () => {
  const { api } = load();
  const cfg = api.zuRcNormalizeCfg({ metrics: { gpu: true }, enabledScopes: ['system', 'plugin'], netIntervalMs: 4000 });
  const rc = api.zuRcRcBlock(cfg, true);
  assert.equal(rc.proto, 2);
  assert.equal(rc.metrics.join(), 'cpu,memory,storage,network,diskIo,gpu,temperature,battery,processes,uptime,performance',
    '明细需求 = 全部 11 个注册指标（顶栏关掉的也要采，否则详情页恒「采集中」）');
  assert.equal(rc.metrics.indexOf('mem'), -1, 'mem 别名不进列表');
  assert.equal(rc.metrics.indexOf('disk'), -1, 'disk 别名不进列表');
  assert.equal(rc.scopes.join(), 'system,plugin');
  assert.equal(rc.intervals.cpu, 5000);
  assert.equal(rc.intervals.disk, 60000);
  assert.equal(rc.intervals.dirs, 120000);
  assert.equal(rc.intervals.net, 4000);
  assert.equal(rc.intervals.io, 5000);
  assert.equal(rc.intervals.gpu, 5000);
  assert.equal(rc.intervals.temp, 10000);
  assert.equal(rc.intervals.batt, 30000);
  assert.equal(rc.intervals.pnet, 10000, '应用网络组 pnet：默认 10 秒');
  assert.equal(api.zuRcRcBlock(api.zuRcNormalizeCfg({ procNetIntervalMs: 30000 }), true).intervals.pnet, 30000, 'pnet 跟随配置');
  assert.equal(api.zuRcRcBlock(api.zuRcNormalizeCfg({ procNetIntervalMs: 999999 }), true).intervals.pnet, 60000, 'pnet 钳到上限');
  assert.equal(rc.details, true);
  const off = api.zuRcRcBlock(cfg, false);
  assert.equal(off.details, false);
  assert.equal(off.metrics.join(), 'cpu,memory,storage,network,gpu', '关明细时维持展示门已启用集合');
});

test('格式化：字节 / 速率 / 时长 / 毫秒 / 千分位（非有限数显 —）', () => {
  const { api } = load();
  const K = 1024, M = K * K, G = M * K;
  assert.equal(api.zuRcFmtBytes(0), '0B', '有效 0 必须保留');
  assert.equal(api.zuRcFmtBytes(512), '512B');
  assert.equal(api.zuRcFmtBytes(820 * M), '820M');
  assert.equal(api.zuRcFmtBytes(36 * M), '36M');
  assert.equal(api.zuRcFmtBytes(1.2 * G), '1.2G');
  assert.equal(api.zuRcFmtBytes(NaN), '—');
  assert.equal(api.zuRcFmtBytes(-1), '—');
  assert.equal(api.zuRcFmtBytes(null), '—');
  assert.equal(api.zuRcFmtBytesFull(1.2 * G), '1.2 GB');
  assert.equal(api.zuRcFmtBytesFull(820 * M), '820 MB');
  assert.equal(api.zuRcFmtBytesFull(460 * K), '460 KB');
  assert.equal(api.zuRcFmtBytesFull(512), '512B');
  /* dec=true：磁盘容量十进制（对齐 macOS 设置，2026-12-04 用户反馈） */
  assert.equal(api.zuRcFmtBytes(494.38e9, true), '494 GB');
  assert.equal(api.zuRcFmtBytes(406.56e9, true), '407 GB');
  assert.equal(api.zuRcFmtBytes(87.82e9, true), '87.8 GB');
  assert.equal(api.zuRcFmtBytes(999, true), '999B');
  assert.equal(api.zuRcFmtBytes(NaN, true), '—');
  assert.equal(api.zuRcFmtBytesFull(1.5e12, true), '1.5 TB');
  assert.equal(api.zuRcFmtBytesFull(820e6, true), '820 MB');
  assert.equal(api.zuRcFmtRate(2.4 * M), '2.4M/s');
  assert.equal(api.zuRcFmtRate(2.4 * M, true), '2.4 MB/s');
  assert.equal(api.zuRcFmtRate(460 * K, true), '460 KB/s');
  assert.equal(api.zuRcFmtSec(2 * 86400 + 5 * 3600 + 1800), '2d 5h');
  assert.equal(api.zuRcFmtSec(3 * 3600 + 21 * 60), '3h 21m');
  assert.equal(api.zuRcFmtSec(45 * 60), '45m');
  assert.equal(api.zuRcFmtSec(30), '30s');
  assert.equal(api.zuRcFmtSec(NaN), '—');
  assert.equal(api.zuRcFmtMs(18), '18ms');
  assert.equal(api.zuRcFmtMs(186), '186ms');
  assert.equal(api.zuRcFmtMs(2.1), '2.1ms');
  assert.equal(api.zuRcFmtMs(9.6), '9.6ms');
  assert.equal(api.zuRcFmtInt(268), '268');
  assert.equal(api.zuRcFmtInt(1234567), '1,234,567');
  assert.equal(api.zuRcEsc('<a href="x">&\''), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  assert.equal(api.zuRcReasonText('shared-process'), '与宿主共享进程，无法拆分');
  assert.equal(api.zuRcReasonText('unknown-code'), 'unknown-code');
});

test('严重度：阈值含等号、非 ok / 过期不参与、帧与任务独立阈值、电池低量', () => {
  const { api } = load();
  const cfg = api.zuRcNormalizeCfg(null);
  const now = 1e12;
  const s = (state, value, values, at) => ({ state, value, values, sampledAt: at === undefined ? now : now - 60000 });
  assert.equal(api.zuRcSevOf('cpu', 'system', s('ok', 79.9), cfg, now), 'normal');
  assert.equal(api.zuRcSevOf('cpu', 'system', s('ok', 80), cfg, now), 'warning');
  assert.equal(api.zuRcSevOf('cpu', 'system', s('ok', 90), cfg, now), 'critical');
  assert.equal(api.zuRcSevOf('cpu', 'electron', s('ok', 99), cfg, now), 'normal', '应用范围无阈值');
  assert.equal(api.zuRcSevOf('memory', 'system', s('ok', null, { pct: 85 }), cfg, now), 'warning');
  assert.equal(api.zuRcSevOf('memory', 'system', s('ok', null, { pct: 90 }), cfg, now), 'critical');
  assert.equal(api.zuRcSevOf('storage', 'system', s('ok', null), cfg, now, { freePct: 15 }), 'warning');
  assert.equal(api.zuRcSevOf('storage', 'system', s('ok', null), cfg, now, { freePct: 10 }), 'critical');
  assert.equal(api.zuRcSevOf('performance', 'electron', s('ok', 50), cfg, now), 'warning');
  assert.equal(api.zuRcSevOf('performance', 'plugin', s('ok', 100), cfg, now), 'critical');
  assert.equal(api.zuRcSevOf('performance', 'system', s('ok', 99), cfg, now), 'normal', '整机负载不套帧阈值');
  assert.equal(api.zuRcSevOf('battery', 'system', s('ok', 20), cfg, now), 'warning');
  assert.equal(api.zuRcSevOf('battery', 'system', s('ok', 5), cfg, now), 'critical');
  assert.equal(api.zuRcSevOf('cpu', 'system', s('error', 95), cfg, now), 'normal', '错误不冒充危险');
  assert.equal(api.zuRcSevOf('cpu', 'system', s('ok', 95, null, now - 60000), cfg, now), 'normal', '过期不参与');
  assert.equal(api.zuRcSevOf('network', 'system', s('ok', 1e12), cfg, now), 'normal', '网络无通用危阈');
});

test('严重度防抖：预警连续 2 个不同采样时间确认、危险立即、恢复 1 拍、同时间戳幂等、阈值变化即时调整', () => {
  const { api } = load();
  const cfg = api.zuRcNormalizeCfg(null);
  const t0 = 1e12;
  const smp = (pct, at) => ({ state: 'ok', value: pct, sampledAt: at, sampleIntervalMs: 5000 });
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0), cfg, t0), 'normal', '第 1 拍不亮');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0), cfg, t0 + 1), 'normal', '同时间戳重复调用幂等');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 5000), cfg, t0 + 5000), 'warning', '第 2 拍确认');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 5000), cfg, t0 + 6000), 'warning');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(95, t0 + 10000), cfg, t0 + 10000), 'critical', '危险立即');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(20, t0 + 15000), cfg, t0 + 15000), 'normal', '回落 1 拍即还原');
  api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 20000), cfg, t0 + 20000);
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 20000), cfg, t0 + 20001), 'normal');
  const cfg2 = api.zuRcNormalizeCfg({ thresholds: { cpuWarn: 70 } });
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 20000), cfg2, t0 + 20002), 'normal', '阈值变化重置防抖：预警仍需新样本确认');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 25000), cfg2, t0 + 25000), 'normal');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, t0 + 30000), cfg2, t0 + 30000), 'warning');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(96, t0 + 35000), cfg2, t0 + 35000), 'critical', '新样本危险立即生效');
  const far = t0 + 200000;
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', smp(85, far), cfg2, far), 'normal', '断采太久从零起步');
  assert.equal(api.zuRcSevSmoothed('cpu', 'system', { state: 'error', sampledAt: far + 1 }, cfg2, far + 1), 'normal');
});

/* U08（case-matrix-U 缺口 3）：真实图标 helper 的几何口径锁——此前单测全用 zuRcIcon 替身，SVG 几何零断言。 */
test('图标几何：全部图标统一 viewBox/stroke 口径、无内联宽高、未知名兜底 activity、class 可定制', () => {
  const { api } = load();
  const names = Object.keys(api.ZU_RC_ICONS);
  assert.ok(names.length >= 30, '图标表非空（实际 ' + names.length + ' 个）');
  const PREFIX = '<svg class="zu-rc-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  for (const name of names) {
    const out = api.zuRcIcon(name);
    assert.ok(out.startsWith(PREFIX), name + ' 输出前缀统一（viewBox=0 0 24 24 / stroke-width=1.7 / aria-hidden）');
    const openTag = out.slice(0, out.indexOf('>') + 1);
    assert.ok(!/\swidth="/.test(openTag) && !/\sheight="/.test(openTag), name + ' 无内联宽高（显示尺寸由 CSS 控制）');
    assert.ok(out.endsWith('</svg>'), name + ' 以 </svg> 闭合');
    assert.ok(out.length > PREFIX.length + 6, name + ' 有图形内容');
  }
  assert.ok(api.zuRcIcon('no-such-icon') === api.zuRcIcon('activity'), '未知图标名兜底 activity');
  assert.ok(api.zuRcIcon('cpu', 'zu-rc-x').startsWith('<svg class="zu-rc-x"'), '自定义 class 生效');
});

/* 资源中心总开关（2026-11-29 起）：cfg.enabled，与状态条「系统状态」格的开关 state.show.sysmon 分开；「展示位置」删除。
 * 2026-11-30 用户决定默认开：缺键（无配置 / v1 / v2）与其它值一律按开，只有显式关才关。 */
test('总开关 enabled：显式布尔与 0/1 照用；缺键（无配置 / v1 / v2）与其它值按开；没有 location 键', () => {
  const { api } = load();
  assert.equal(api.zuRcNormalizeCfg(null).enabled, true, '没有配置 → 开');
  assert.equal(api.zuRcNormalizeCfg({ metrics: { cpu: true, mem: false, disk: true }, intervalMs: 3000 }).enabled, true, 'v1 配置（状态条那一格的老用户）缺键 → 开');
  assert.equal(api.zuRcNormalizeCfg({ schemaVersion: 2, skin: 'A' }).enabled, true, 'v2 配置缺 enabled → 开');
  assert.equal(api.zuRcNormalizeCfg({ schemaVersion: 2, enabled: false }).enabled, false);
  assert.equal(api.zuRcNormalizeCfg({ schemaVersion: 2, enabled: true }).enabled, true);
  assert.equal(api.zuRcNormalizeCfg({ enabled: false }).enabled, false, '显式关照用，不看 schema 版本');
  assert.equal(api.zuRcNormalizeCfg({ enabled: 0 }).enabled, false, '0 与 false 同义');
  assert.equal(api.zuRcNormalizeCfg({ enabled: 'no' }).enabled, true, '非布尔异常值不当显式值，按默认开');
  for (const raw of [null, { schemaVersion: 2, location: 'legacy' }, { schemaVersion: 2, enabled: true, location: 'header' }]) {
    assert.equal('location' in api.zuRcNormalizeCfg(raw), false, '没有「展示位置」键：旧的 location 值一律丢弃');
  }
});

test('总开关经 zuRcSetCfg 写入：持久化 + 重发订阅 + 通知 store；不动 state.show.sysmon', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = api.zuRcNormalizeCfg(null);
  ctx.state.show.sysmon = 1;   // 状态条那一格开着
  const r = api.zuRcSetCfg({ enabled: true });
  assert.equal(r.ok, true);
  assert.equal(api.zuRcCfg().enabled, true);
  assert.equal(ctx.persisted, 1);
  assert.equal(ctx.recalc, 1);
  assert.deepEqual(plain(ctx.notified), ['cfg']);
  assert.equal(ctx.state.show.sysmon, 1, '状态条那一格的开关不动');
  assert.equal(api.zuRcSetCfg({ enabled: false }).ok, true);
  assert.equal(api.zuRcCfg().enabled, false);
  assert.equal(ctx.state.show.sysmon, 1);
  assert.equal(api.zuRcNormalizeCfg(api.zuRcCfg(), true).enabled, false, '严格归一化保留显式布尔');
});

/* ---------- 首轮审查漏网变异补强：warnMs 上限、指标开关规范键优先于旧键别名 ---------- */
test('阈值 warnMs 上限 4999；指标开关规范键优先于旧键别名，旧键别名只认 mem / disk', () => {
  const { api } = load();
  let c = api.zuRcNormalizeCfg({ thresholds: { warnMs: 99999, badMs: 100000 } });
  assert.equal(c.thresholds.warnMs, 4999, 'warnMs 封顶 4999');
  assert.equal(c.thresholds.badMs, 10000, 'badMs 封顶 10000');
  c = api.zuRcNormalizeCfg({ metrics: { mem: false, memory: true } });
  assert.equal(c.metrics.memory, true, '规范键 memory 与旧键 mem 并存：规范键优先');
  assert.equal(c.metrics.mem, true, '双键同值写回');
  c = api.zuRcNormalizeCfg({ metrics: { mem: true, memory: false } });
  assert.equal(c.metrics.memory, false);
  assert.equal(c.metrics.mem, false);
  c = api.zuRcNormalizeCfg({ metrics: { mem: false, disk: true } });
  assert.equal(c.metrics.memory, false, '只有旧键时读旧键');
  assert.equal(c.metrics.storage, true);
  assert.equal(c.metrics.disk, true);
  c = api.zuRcNormalizeCfg({ metrics: { memory: 'yes', storage: 0 } });
  assert.equal(c.metrics.memory, true, '非布尔非法值回落默认');
  assert.equal(c.metrics.storage, false);
});

test('zuRcRcBlock：details=false 只订阅顶栏展示范围（2026-11-30 空载治理，总规格 §4.2）', () => {
  /* 顶栏分片在沙箱里以桩注入：生产拼接里 zuRcRcBlock 调的就是 05-resmon-topbar 的 zuRcTopScopesFor */
  const top = load({ zuRcTopScopesFor: (cfg) => (cfg.skin === 'C' ? [cfg.activeScope] : cfg.compareScopes.slice()) });
  const def = top.api.zuRcNormalizeCfg({});
  assert.equal(def.skin, 'C');
  const rc = top.api.zuRcRcBlock(def, false);
  assert.deepEqual([...rc.scopes], ['system'], '默认 skin C 未开详情：只报 activeScope，不为未展示范围后台跑 nettop/ps/目录扫描');
  assert.deepEqual([...rc.metrics], ['cpu', 'memory', 'storage', 'network']);
  const sw = top.api.zuRcRcBlock(top.api.zuRcNormalizeCfg({ activeScope: 'electron' }), false);
  assert.deepEqual([...sw.scopes], ['electron'], '切范围即改变 rc 签名 → 主进程 syncExtras 立即补采');
  const pair = top.api.zuRcRcBlock(top.api.zuRcNormalizeCfg({ skin: 'B' }), false);
  assert.deepEqual([...pair.scopes], ['system', 'electron'], '双范围皮肤按 compareScopes 配对');
  const det = top.api.zuRcRcBlock(top.api.zuRcNormalizeCfg({}), true);
  assert.deepEqual([...det.scopes], ['system', 'electron', 'plugin'], '开 Tooltip 恢复全部启用范围');
  /* 顶栏分片缺席（切片沙箱 / 旧拼接）：退回 enabledScopes 旧行为 */
  const solo = load();
  assert.deepEqual([...solo.api.zuRcRcBlock(solo.api.zuRcNormalizeCfg({}), false).scopes], ['system', 'electron', 'plugin']);
  /* 显式空范围展示（enabledScopes 只有 system 时 C 皮肤兜 en[0]）不产生空 scopes */
  const one = top.api.zuRcRcBlock(top.api.zuRcNormalizeCfg({ enabledScopes: ['plugin'] }), false);
  assert.deepEqual([...one.scopes], ['plugin']);
});

test('netIntervalMs 默认 5000（对齐 cpu 拍）；显式 2000 保留、下限 2000（2026-11-30）', () => {
  const { api } = load();
  assert.equal(api.zuRcDefaultCfg().netIntervalMs, 5000);
  assert.equal(api.zuRcNormalizeCfg({}).netIntervalMs, 5000);
  assert.equal(api.zuRcNormalizeCfg({ netIntervalMs: 2000 }).netIntervalMs, 2000, '老配置显式存过的 2000 不重置');
  assert.equal(api.zuRcNormalizeCfg({ netIntervalMs: 1500 }).netIntervalMs, 2000, '下限 2000 保留');
  assert.equal(api.zuRcNormalizeCfg({ netIntervalMs: 999999 }).netIntervalMs, 60000);
});

test('zuRcRcBlock：⚙ 设置页打开（V2 消费者）时 scopes 恢复全部启用范围；关闭回到顶栏展示范围', () => {
  const open = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcSetPanelOpen: () => true });
  assert.deepEqual([...open.api.zuRcRcBlock(open.api.zuRcNormalizeCfg({}), false).scopes], ['system', 'electron', 'plugin'],
    '设置页三皮肤卡实值预览与「当前能力」要读全部启用范围，分区可见期间订阅必须全量');
  assert.deepEqual([...open.api.zuRcRcBlock(open.api.zuRcNormalizeCfg({}), true).scopes], ['system', 'electron', 'plugin'],
    'details 与设置页开态是并集关系，任一为真即全量');
  const closed = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcSetPanelOpen: () => false });
  assert.deepEqual([...closed.api.zuRcRcBlock(closed.api.zuRcNormalizeCfg({}), false).scopes], ['system'],
    '面板关闭收回：回到顶栏展示范围');
  const absent = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope] });
  assert.deepEqual([...absent.api.zuRcRcBlock(absent.api.zuRcNormalizeCfg({}), false).scopes], ['system'],
    '设置页分片缺席（切片沙箱）不误扩');
});

/* ---------- 2026-11-30 详情面按 Tab 懒订阅（总规格 §4.2）：详情 Tab 只报该 Tab 范围叠加顶栏展示所需；
 * 性能 / 诊断 Tab 只保已启用指标 × 顶栏展示所需（不额外要求主进程采集）；设置页在场仍全量；
 * Tooltip 分片缺席按总览（旧行为）。已知取舍：默认悬停打开的是总览 Tab，「悬停瞬间」的派生量不因此减少。 */
test('zuRcRcBlock：details=true 按 Tab 收窄——详情 Tab = Tab ∪ 顶栏；性能/诊断只保顶栏所需', () => {
  const electron = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'electron' });
  const rc = electron.api.zuRcRcBlock(electron.api.zuRcNormalizeCfg({ enabledScopes: ['system', 'electron'] }), true);
  assert.deepEqual([...rc.scopes], ['system', 'electron'], 'electron 详情 Tab：该 Tab 范围 + 顶栏展示范围（skin C 顶栏只显 system）');
  assert.equal(rc.metrics.length, 11, '详情 Tab 指标仍全注册（详情 Tab 全指标渲染，收窄只在范围维）');
  const system = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'system' });
  assert.deepEqual([...system.api.zuRcRcBlock(system.api.zuRcNormalizeCfg({}), true).scopes], ['system'], 'Tab 范围与顶栏相同不重复');
  const perf = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'performance' });
  const prc = perf.api.zuRcRcBlock(perf.api.zuRcNormalizeCfg({ metrics: { gpu: true } }), true);
  assert.deepEqual([...prc.scopes], ['system'], '性能 Tab 全部本地数据：只保顶栏展示所需范围');
  assert.deepEqual([...prc.metrics], ['cpu', 'memory', 'storage', 'network', 'gpu'], '性能/诊断 Tab 不额外要求主进程采集：只报已启用指标');
  const diag = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'diagnostics' });
  assert.deepEqual([...diag.api.zuRcRcBlock(diag.api.zuRcNormalizeCfg({}), true).scopes], ['system'], '诊断 Tab 同性能 Tab');
  const overview = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'overview' });
  assert.deepEqual([...overview.api.zuRcRcBlock(overview.api.zuRcNormalizeCfg({}), true).scopes], ['system', 'electron', 'plugin'], '总览全显示：恢复全部启用范围');
  assert.equal(overview.api.zuRcRcBlock(overview.api.zuRcNormalizeCfg({}), true).metrics.length, 11, '总览指标恒全注册（趋势选择器可访未启用项）');
});

test('zuRcRcBlock：设置页在场收窄让位全量；Tooltip 分片缺席按总览（旧行为）', () => {
  const panel = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcSetPanelOpen: () => true, zuRcTipActiveTab: () => 'performance' });
  const rc = panel.api.zuRcRcBlock(panel.api.zuRcNormalizeCfg({}), true);
  assert.deepEqual([...rc.scopes], ['system', 'electron', 'plugin'], '⚙ 设置页是全范围消费者，优先于 Tab 收窄');
  assert.deepEqual([...rc.metrics], ['cpu', 'memory', 'storage', 'network'], '设置页不改指标口径：metrics 仍随 Tab（性能 Tab 只报已启用）');
  const absent = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope] });
  const arc = absent.api.zuRcRcBlock(absent.api.zuRcNormalizeCfg({}), true);
  assert.deepEqual([...arc.scopes], ['system', 'electron', 'plugin'], 'Tooltip 分片缺席（切片沙箱）按总览：全部启用范围');
  assert.equal(arc.metrics.length, 11, '缺席按总览：全部注册指标（旧行为）');
});

/* ---------- v852 主题页签：数据全在渲染端（05-resmon-theme 经 theme-diag 自取），与性能／诊断同口径，不额外要求主进程采集 ---------- */
test('zuRcRcBlock：主题 Tab 只保顶栏展示所需范围与已启用指标（不为它多跑任何采集器）', () => {
  const theme = load({ zuRcTopScopesFor: (cfg) => [cfg.activeScope], zuRcTipActiveTab: () => 'theme' });
  const rc = theme.api.zuRcRcBlock(theme.api.zuRcNormalizeCfg({ metrics: { gpu: true } }), true);
  assert.deepEqual([...rc.scopes], ['system'], '主题 Tab：只保顶栏展示所需范围');
  assert.deepEqual([...rc.metrics], ['cpu', 'memory', 'storage', 'network', 'gpu'], '主题 Tab 不额外要求主进程采集：只报已启用指标');
  assert.equal(rc.details, true);
});
