'use strict';
/* 资源中心共享 store（specs/resource-center-interfaces.md §B.4）：V2 帧校验入库、代际序号、
 * 视图模型（文案 / 派生态 / 颜色 / 严重度）、系统存储按窗裁剪、历史 ring、本地发布、事件时间线、
 * 监听通知与销毁的 VM 行为锁。注册表的行为锁在 tests/overlay-resmon-registry.test.cjs（不重复）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

const NOW = Date.now() - 600000;   // 历史 ring 以真实当前时刻裁 15 分钟窗：样本时间必须贴近现在
function load(extra) {
  const ctx = Object.assign({
    window: {}, L: (zh, en) => (ctx.state.lang === 'en' ? en : zh),
    state: { lang: 'zh', show: { sysmon: 0 }, sysmonCfg: null },
    FATAL: {}, instances: [], sysFrame: null,
    zuPerfSnapshot: () => null,
  }, extra || {});
  vm.runInNewContext(getNamedSlice('barOrderHelpers') + '\n' + readOverlayPart('05-resmon-registry.js') + '\n' +
    readOverlayPart('05-resmon-store.js') + '\n' +
    'globalThis.api = { zuRcNormalizeCfg: zuRcRegNormalize, zuRcDefaultCfg,' +
    ' zuRcStoreOnFrame, zuRcStoreGet, zuRcStoreSample, zuRcStoreView, zuRcStoreHistory, zuRcStorePublish, zuRcStoreSubscribe,' +
    ' zuRcStoreUnsubscribe, zuRcStoreNotify, zuRcStoreEventPush, zuRcStoreEvents, zuRcStoreEventDropped, zuRcStorePerf, zuRcStoreHasV2, zuRcStoreV1Frame,' +
    ' zuRcStoreDispose };', ctx);
  return { api: ctx.api, ctx };
}
function allOn(api) { return api.zuRcNormalizeCfg({ metrics: { gpu: true, temperature: true, battery: true, processes: true, uptime: true, performance: true, diskIo: true } }); }
function smp(state, value, values, at, iv) {
  return { state, sampledAt: at === undefined ? NOW : at, sampleIntervalMs: iv || 5000, unit: 'percent', value, values };
}
function frame(gen, seq, s, at) {
  const t = at === undefined ? NOW : at;
  return { v: 1, ts: t, cpu: { state: 'ok' }, mem: { state: 'ok' }, disk: { state: 'ok', vols: [] },
    v2: { v: 2, gen, seq, ts: t, caps: { 'cpu:system': 'available' }, s } };
}
const v1 = (over) => Object.assign({ v: 1, ts: NOW, cpu: { state: 'ok', pct: 23, sampledAt: NOW }, mem: { state: 'ok' },
  disk: { state: 'ok', sampledAt: NOW, vols: [], projects: [] } }, over);

test('V1-only 帧（旧主进程）：V2 数据保持未知并给出「需完全重启」原因', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const seen = [];
  api.zuRcStoreSubscribe((k) => seen.push(k));
  api.zuRcStoreOnFrame(v1());
  assert.equal(api.zuRcStoreGet(), null);
  assert.equal(api.zuRcStoreHasV2(), false);
  const v = api.zuRcStoreView('cpu', 'system', { now: NOW });
  assert.equal(v.state, 'unknown');
  assert.equal(v.text, '—');
  assert.equal(v.reason, 'no-v2');
  assert.equal(v.cls, 'dim');
  assert.equal(seen.length, 0, 'V1-only 帧不触发 V2 通知');
  api.zuRcStoreOnFrame({ v: 1, v2: { v: 3, s: {} } });
  assert.equal(ctx.FATAL.rcV2.bad, 1, '未知版本计坏帧');
  assert.equal(api.zuRcStoreGet(), null);
});

test('入库校验：注册键 / 状态枚举 / 有限数 / 原因与覆盖透传', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const seen = [];
  api.zuRcStoreSubscribe((k) => seen.push(k));
  api.zuRcStoreOnFrame(frame(1, 1, {
    'cpu:system': smp('ok', 23.4, { cores: 8, load: [1.2, 1.1, 1] }),
    'network:system': smp('ok', null, { rx: 184320, tx: NaN, rxTotal: 1e9 }),
    'cpu:plugin': smp('unavailable', null, null),
    'gpu:electron': smp('unavailable', null, null),
    'nope:system': smp('ok', 1),
    'cpu:garden': smp('ok', 1),
    'diskIo:system': { state: 'weird', sampledAt: NOW },
    'uptime:system': { state: 'ok' },
    'network:plugin': Object.assign(smp('ok', null, { rx: 0, tx: 0 }), { quality: 'partial', coverage: 'owned-request-layer', source: 'owned-requests' }),
  }));
  const d = api.zuRcStoreGet();
  assert.ok(d && d.gen === 1 && d.seq === 1);
  assert.equal(d.caps['cpu:system'], 'available');
  assert.equal(Object.keys(d.s).sort().join(), 'cpu:plugin,cpu:system,gpu:electron,network:plugin,network:system');
  assert.equal(d.s['network:system'].values.tx, null, 'NaN → null（有效 0 保留：rx 为 184320）');
  assert.equal(d.s['network:system'].values.rx, 184320);
  assert.equal(d.s['network:plugin'].values.rx, 0, '有效 0 必须保留');
  assert.equal(d.s['network:plugin'].quality, 'partial');
  assert.equal(d.s['network:plugin'].coverage, 'owned-request-layer');
  assert.equal(d.s['network:plugin'].sampleIntervalMs, 5000);
  assert.equal(seen.join(), 'frame');
  assert.equal(ctx.FATAL.rcV2.gen, 1);
});

test('代际与序号：同代际 seq 必须递增（乱序 / 重复丢弃），代际变化视为新采样会话', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 5, { 'cpu:system': smp('ok', 10) }));
  api.zuRcStoreOnFrame(frame(1, 5, { 'cpu:system': smp('ok', 11) }));
  api.zuRcStoreOnFrame(frame(1, 2, { 'cpu:system': smp('ok', 12) }));
  assert.equal(api.zuRcStoreGet().seq, 5);
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 10);
  assert.equal(ctx.FATAL.rcV2.drop, 2);
  api.zuRcStoreOnFrame(frame(2, 1, { 'cpu:system': smp('ok', 13) }));
  assert.equal(api.zuRcStoreGet().gen, 2);
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 13);
});

test('视图模型：逐指标文案（紧凑 / 完整 / 次行）、百分比进度值与范围着色', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const M = 1048576, G = 1073741824, K = 1024;
  api.zuRcStoreOnFrame(frame(1, 1, {
    'cpu:system': smp('ok', 23.4, { cores: 8 }),
    'cpu:electron': smp('ok', 3.2),
    'cpu:plugin': Object.assign(smp('ok', 0.4), { quality: 'partial' }),
    'memory:system': smp('ok', 8.6 * G, { total: 16 * G, used: 8.6 * G, pct: 54 }),
    'memory:electron': smp('ok', 1.2 * G),
    'storage:plugin': smp('ok', 36 * M),
    'network:system': smp('ok', null, { rx: 2.4 * M, tx: 460 * K }),
    'diskIo:system': smp('ok', null, { read: 4.2 * M, write: 1.6 * M }),
    'gpu:system': smp('ok', 12, null, undefined, 5000),
    'gpu:electron': Object.assign(smp('unavailable', null), { reason: 'no-attribution' }),
    'temperature:system': smp('ok', 52.3, null, undefined, 10000),
    'battery:system': smp('ok', 82, { charging: true, external: true }, undefined, 30000),
    'processes:system': smp('ok', 268, null, undefined, 5000),
    'processes:electron': smp('ok', 7, null, undefined, 5000),
    'uptime:system': smp('ok', 2 * 86400 + 5 * 3600, null, undefined, 5000),
    'performance:system': smp('ok', 1.28, { load1: 1.28, load5: 1.11, load15: 0.98 }),
  }));
  const view = (id, scope) => api.zuRcStoreView(id, scope, { now: NOW });
  assert.equal(view('cpu', 'system').text, '23%');
  assert.equal(view('cpu', 'system').sub, '8 核');
  assert.equal(view('cpu', 'system').pct, 23.4);
  assert.equal(view('cpu', 'system').cls, 'green');
  assert.equal(view('cpu', 'electron').text, '3%');
  assert.equal(view('cpu', 'electron').cls, 'blue', '应用范围按范围着色');
  assert.equal(view('cpu', 'plugin').cls, 'purple');
  assert.equal(view('memory', 'system').text, '54%');
  assert.equal(view('memory', 'system').sub, '8.6G / 16G');
  assert.equal(view('memory', 'electron').text, '1.2G');
  assert.equal(view('memory', 'electron').full, '1.2 GB');
  assert.equal(view('storage', 'plugin').full, '36 MB');
  assert.equal(view('network', 'system').text, '↓2.4M/s');
  assert.equal(view('network', 'system').full, '↓2.4 MB/s');
  assert.equal(view('network', 'system').sub, '↑460 KB/s');
  assert.equal(view('diskIo', 'system').text, '读 4.2M/s');
  assert.equal(view('diskIo', 'system').sub, '写 1.6 MB/s');
  assert.equal(view('gpu', 'system').text, '12%');
  assert.equal(view('gpu', 'electron').text, '—');
  assert.equal(view('gpu', 'electron').state, 'unavailable');
  assert.equal(view('temperature', 'system').text, '52°C');
  assert.equal(view('battery', 'system').sub, '充电中');
  assert.equal(view('processes', 'system').text, '268');
  assert.equal(view('uptime', 'system').text, '2d 5h');
  assert.equal(view('performance', 'system').text, '1.28');
  assert.ok(view('network', 'system').title.indexOf('网络 · 整机系统: ↓2.4 MB/s / ↑460 KB/s') === 0, view('network', 'system').title);
});

test('视图模型派生态：loading / error / unavailable / notApplicable / disabled / stale', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, {
    'cpu:system': smp('loading', null),
    'memory:system': Object.assign(smp('error', null), { reason: 'timeout' }),
    'gpu:system': Object.assign(smp('unavailable', null), { reason: 'no-sensor' }),
    'battery:system': Object.assign(smp('notApplicable', null), { reason: 'no-battery' }),
    'network:system': smp('ok', null, { rx: 5, tx: 5 }),
  }));
  const view = (id, scope, o) => api.zuRcStoreView(id, scope, Object.assign({ now: NOW }, o));
  assert.equal(view('cpu', 'system').state, 'loading');
  assert.equal(view('cpu', 'system').text, '—');
  assert.equal(view('cpu', 'system').reasonText, '采集中…');
  assert.equal(view('memory', 'system').state, 'error');
  assert.equal(view('memory', 'system').reason, 'timeout');
  assert.equal(view('gpu', 'system').state, 'unavailable');
  assert.equal(view('gpu', 'system').reasonText, '本机硬件没有提供可读的传感器（不提权）');
  assert.equal(view('battery', 'system').state, 'notApplicable');
  assert.equal(view('battery', 'system').text, '不适用');
  assert.equal(view('battery', 'plugin').state, 'notApplicable', '注册表层面不适用');
  assert.equal(view('temperature', 'electron').text, '不适用');
  assert.equal(view('uptime', 'system').state, 'loading', '已启用但尚未收到样本 = 采集中');
  assert.equal(view('diskIo', 'plugin').state, 'loading');
  const off = api.zuRcNormalizeCfg({ metrics: { gpu: false }, enabledScopes: ['system'] });
  assert.equal(view('gpu', 'system', { cfg: off }).state, 'disabled', '指标关闭');
  assert.equal(view('gpu', 'electron', { cfg: off }).state, 'disabled', '范围关闭');
  const late = NOW + 5 * 60000;
  const st = view('network', 'system', { now: late });
  assert.equal(st.state, 'stale');
  assert.equal(st.stale, true);
  assert.equal(st.ageSec, 300);
  assert.equal(st.text, '↓5B/s', '过期保留最后有效值');
  assert.equal(st.cls, 'dim');
  assert.equal(st.sev, 'normal', '过期不参与告警');
});

test('严重度经视图：预警两拍确认、危险立即、关闭颜色提示回范围色', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 85, null, NOW - 5000) }));
  assert.equal(api.zuRcStoreView('cpu', 'system', { now: NOW }).cls, 'green');
  api.zuRcStoreOnFrame(frame(1, 2, { 'cpu:system': smp('ok', 85) }));
  const v = api.zuRcStoreView('cpu', 'system', { now: NOW });
  assert.equal(v.sev, 'warning');
  assert.equal(v.cls, 'yellow');
  api.zuRcStoreOnFrame(frame(1, 3, { 'cpu:system': smp('ok', 96, null, NOW + 5000) }));
  assert.equal(api.zuRcStoreView('cpu', 'system', { now: NOW + 5000 }).cls, 'red', '危险立即');
  const noColor = api.zuRcNormalizeCfg({ warnColors: false });
  api.zuRcStorePublish('cpu:electron', smp('ok', 3));
  assert.equal(api.zuRcStoreView('cpu', 'system', { now: NOW + 5000, cfg: noColor }).cls, 'muted');
  assert.equal(api.zuRcStoreView('cpu', 'electron', { now: NOW + 5000, cfg: noColor }).cls, 'blue');
  api.zuRcStoreOnFrame(frame(1, 4, { 'performance:electron': smp('ok', 186, null, NOW + 5000) }));
  assert.equal(api.zuRcStoreView('performance', 'electron', { now: NOW + 5000 }).cls, 'red', '帧 P95 独立阈值');
});

test('性能指标：观测关闭显式 disabled；渲染端本地样本经发布进入 store 并跨主进程帧保留', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  assert.equal(api.zuRcStoreView('performance', 'electron', { now: NOW }).state, 'loading');
  assert.equal(api.zuRcStorePublish('performance:electron', { state: 'bogus', sampledAt: NOW }), false);
  assert.equal(api.zuRcStorePublish('performance:electron', smp('ok', 18, { p50: 16, max: 72, n: 120 })), true);
  const v = api.zuRcStoreView('performance', 'electron', { now: NOW });
  assert.equal(v.state, 'ok');
  assert.equal(v.text, '18ms');
  assert.equal(v.cls, 'green');
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 10) }));
  assert.equal(api.zuRcStoreSample('performance', 'electron').value, 18, '本地样本不被主进程帧清掉');
  assert.equal(api.zuRcStorePublish('performance:plugin', smp('ok', 2.1, { tasks: [] })), true);
  assert.equal(api.zuRcStoreView('performance', 'plugin', { now: NOW }).text, '2.1ms');
  const off = api.zuRcNormalizeCfg(Object.assign({}, allOn(api), { observe: false }));
  assert.equal(api.zuRcStoreView('performance', 'electron', { now: NOW, cfg: off }).state, 'disabled');
  assert.equal(api.zuRcStoreView('performance', 'electron', { now: NOW, cfg: off }).reason, 'observe-off');
  const offFrame = api.zuRcNormalizeCfg(Object.assign({}, allOn(api), { observations: { frame: false, internal: false } }));
  assert.equal(api.zuRcStoreView('performance', 'electron', { now: NOW, cfg: offFrame }).reason, 'observation-off');
  assert.equal(api.zuRcStoreView('performance', 'plugin', { now: NOW, cfg: offFrame }).reason, 'observation-off');
});

test('系统存储：主值取 V1 主卷并按项目路径裁剪；定位中 / 不可用 / 过期', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const proj = '/Users/x/proj';
  const diskOk = { state: 'ok', sampledAt: NOW, vols: [
    { id: '/', mount: '/', role: 'system', total: 512e9, used: 300e9, avail: 212e9, free_pct: 41.4, roles: ['system'] },
    { id: '/p', mount: proj, role: 'other', total: 1000e9, used: 600e9, avail: 400e9, free_pct: 40, roles: ['system', 'project'] },
  ], projects: [{ path: proj, mount: proj }, { path: '/other', mount: null }] };
  ctx.sysFrame = v1({ disk: diskOk });
  api.zuRcStoreOnFrame(frame(1, 1, { 'storage:system': smp('ok', null, null, undefined, 60000) }));
  let v = api.zuRcStoreView('storage', 'system', { now: NOW, projectPath: proj });
  assert.equal(v.state, 'ok');
  assert.equal(v.text, '60%');
  assert.equal(Math.round(v.pct), 60);
  assert.equal(v.cls, 'green');
  assert.equal(v.title.slice(0, 4), '项目卷 ');
  assert.equal(v.sub, '600 GB / 1 TB', '磁盘 sub 十进制 GB（对齐 macOS 设置）');
  v = api.zuRcStoreView('storage', 'system', { now: NOW, projectPath: '' });
  assert.equal(Math.round(v.pct), 59, '无项目路径取系统卷（不借别的项目）');
  ctx.sysFrame = v1({ disk: { state: 'loading', vols: [], projectPending: true } });
  v = api.zuRcStoreView('storage', 'system', { now: NOW, projectPath: proj });
  assert.equal(v.state, 'loading');
  assert.equal(v.reasonText, '项目卷定位中…');
  ctx.sysFrame = v1({ disk: { state: 'unavailable', vols: [], projectUnavailable: true } });
  assert.equal(api.zuRcStoreView('storage', 'system', { now: NOW, projectPath: proj }).state, 'unavailable');
  ctx.sysFrame = v1({ disk: { state: 'error', err: 'df unavailable', vols: [] } });
  v = api.zuRcStoreView('storage', 'system', { now: NOW, projectPath: '' });
  assert.equal(v.state, 'error');
  assert.equal(v.reason, 'df unavailable');
  ctx.sysFrame = v1({ disk: diskOk });
  v = api.zuRcStoreView('storage', 'system', { now: NOW + 4 * 60000, projectPath: proj });
  assert.equal(v.state, 'stale', '超过 max(3×周期, 20s) 判过期');
  ctx.sysFrame = null;
  assert.equal(api.zuRcStoreView('storage', 'system', { now: NOW }).state, 'loading');
});

test('历史 ring：只记 ok 样本、同一采样时刻一点、乱序不插、开关关闭不记', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 10, null, NOW - 10000), 'uptime:system': smp('ok', 5) }));
  api.zuRcStoreOnFrame(frame(1, 2, { 'cpu:system': smp('ok', 20, null, NOW - 5000), 'memory:system': smp('loading', null) }));
  api.zuRcStoreOnFrame(frame(1, 3, { 'cpu:system': smp('ok', 99, null, NOW - 8000) }));
  api.zuRcStoreOnFrame(frame(1, 4, { 'cpu:system': smp('ok', 30) }));
  api.zuRcStoreOnFrame(frame(1, 5, { 'cpu:system': smp('ok', 30) }));
  assert.equal(JSON.stringify(api.zuRcStoreHistory('cpu', 'system')), JSON.stringify([{ t: NOW - 10000, v: 10 }, { t: NOW - 5000, v: 20 }, { t: NOW, v: 30 }]));
  assert.equal(api.zuRcStoreHistory('memory', 'system').length, 0, '非 ok 不记');
  assert.equal(api.zuRcStoreHistory('uptime', 'system').length, 0, '单调量无趋势');
  assert.equal(api.zuRcStoreHistory('nope', 'system').length, 0);
  ctx.state.sysmonCfg = api.zuRcNormalizeCfg({ history: false });
  api.zuRcStoreOnFrame(frame(1, 6, { 'gpu:system': smp('ok', 5) }));
  assert.equal(api.zuRcStoreHistory('gpu', 'system').length, 0, '历史关闭不记');
});

test('事件时间线：有界（200 条）、非法记录忽略、快照缓存 1 秒', () => {
  const { api, ctx } = load();
  for (let i = 0; i < 250; i++) api.zuRcStoreEventPush({ t: NOW + i, mt: i, k: 'laf', v: { ms: 120 }, q: 'measured', note: 'x'.repeat(300) });
  api.zuRcStoreEventPush({ t: NaN, k: 'bad' });
  api.zuRcStoreEventPush(null);
  const ev = api.zuRcStoreEvents();
  assert.equal(ev.length, 200);
  assert.equal(ev[0].t, NOW + 50, '旧记录被淘汰');
  assert.equal(ev[0].note.length, 128, '字符串有界');
  assert.equal(ev[199].k, 'laf');
  ev.push({ fake: true });
  assert.equal(api.zuRcStoreEvents().length, 200, '返回只读副本');
  let calls = 0;
  ctx.zuPerfSnapshot = () => { calls++; return { frame: { p95: 18 } }; };
  const p1 = api.zuRcStorePerf(), p2 = api.zuRcStorePerf();
  assert.equal(p1, p2);
  assert.equal(calls, 1);
});

test('A2 事件环溢出丢弃计数：逐条累计、非法记录不计、dispose 清零', () => {
  const { api } = load();
  assert.equal(api.zuRcStoreEventDropped(), 0, '初始 0');
  for (let i = 0; i < 250; i++) api.zuRcStoreEventPush({ t: NOW + i, mt: i, k: 'laf', v: { ms: 120 }, q: 'measured' });
  assert.equal(api.zuRcStoreEvents().length, 200);
  assert.equal(api.zuRcStoreEventDropped(), 50, '溢出 50 条逐条计数');
  api.zuRcStoreEventPush({ t: NaN, k: 'bad' });
  api.zuRcStoreEventPush(null);
  assert.equal(api.zuRcStoreEventDropped(), 50, '非法记录不进环也不计丢弃');
  api.zuRcStoreEventPush({ t: NOW + 999, k: 'task', v: { ms: 1 } });
  assert.equal(api.zuRcStoreEventDropped(), 51, '再溢出一条继续累计');
  api.zuRcStoreDispose();
  assert.equal(api.zuRcStoreEventDropped(), 0, 'dispose 清零（新代际重新计数）');
});

test('监听通知：入库 / 本地发布分别通知；抛异常的监听者不拖垮其它监听者；销毁后全部清空', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const a = [], b = [];
  const bFn = (k) => { b.push(k); };
  api.zuRcStoreSubscribe((k) => { a.push(k); throw new Error('boom'); });
  api.zuRcStoreSubscribe(bFn);
  api.zuRcStoreSubscribe(bFn);
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 1) }));
  api.zuRcStorePublish('performance:electron', smp('ok', 9));
  assert.equal(a.join(), 'frame,local');
  assert.equal(b.join(), 'frame,local', '重复订阅只登记一次');
  assert.equal(ctx.FATAL.rcListenerErr, 'boom');
  api.zuRcStoreUnsubscribe(bFn);
  api.zuRcStoreOnFrame(frame(1, 2, { 'cpu:system': smp('ok', 2) }));
  assert.equal(b.length, 2, '退订后不再回调');
  api.zuRcStoreDispose();
  assert.equal(api.zuRcStoreGet(), null);
  assert.equal(api.zuRcStoreSample('cpu', 'system'), null);
  assert.equal(api.zuRcStoreSample('performance', 'electron'), null, '本地样本一并清空');
  assert.equal(api.zuRcStoreHasV2(), false);
  assert.equal(api.zuRcStoreHistory('cpu', 'system').length, 0);
  api.zuRcStoreOnFrame(frame(1, 3, { 'cpu:system': smp('ok', 3) }));
  assert.equal(b.length, 2, '监听者已清空');
});

/* ---------- v500 帧门（specs/resource-performance-center.md §4.4，review/05 M-1 / M-2） ---------- */
test('帧门：gen / seq 缺失或非有限数按坏帧丢弃，不污染已入库数据', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 5, { 'cpu:system': smp('ok', 23) }));
  const before = api.zuRcStoreGet();
  const bad = [
    { v: 2, seq: 6, ts: NOW, s: { 'cpu:system': smp('ok', 90) } },               // 缺 gen
    { v: 2, gen: 1, ts: NOW, s: { 'cpu:system': smp('ok', 91) } },               // 缺 seq
    { v: 2, gen: NaN, seq: 7, ts: NOW, s: { 'cpu:system': smp('ok', 92) } },
    { v: 2, gen: 1, seq: Infinity, ts: NOW, s: { 'cpu:system': smp('ok', 93) } },
    { v: 2, gen: '1', seq: 8, ts: NOW, s: { 'cpu:system': smp('ok', 94) } },     // 字符串不是数
  ];
  for (const b of bad) api.zuRcStoreOnFrame({ v: 1, ts: NOW, v2: b });
  assert.equal(ctx.FATAL.rcV2.bad, 5);
  assert.ok(api.zuRcStoreGet() === before, '坏帧不替换已入库帧');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 23);
});

test('帧门：超过 256KB 的帧整帧丢弃并计数，序列化失败的帧同样丢弃', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 23) }));
  const big = {};
  for (let i = 0; i < 64; i++) {
    const vals = {};
    for (let j = 0; j < 64; j++) vals['k' + j] = 'x'.repeat(128);
    big['cpu:system#' + i] = smp('ok', 90, vals);
  }
  const f = frame(1, 2, big);
  assert.ok(JSON.stringify(f.v2).length > 262144, '夹具本身超过上限');
  api.zuRcStoreOnFrame(f);
  assert.equal(ctx.FATAL.rcV2.big, 1);
  assert.equal(ctx.FATAL.rcV2.drop, 0, '按体积丢弃不计入乱序丢弃');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 23, '超限帧不入库');
  const cyclic = { v: 2, gen: 1, seq: 3, ts: NOW, s: {} };
  cyclic.self = cyclic;                       // JSON.stringify 抛 TypeError → 按超限处理
  api.zuRcStoreOnFrame({ v: 1, ts: NOW, v2: cyclic });
  assert.equal(ctx.FATAL.rcV2.big, 2);
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 23);
});

test('采样器热换：gen 回退视为重启，整帧接受并以它为新的 seq 基线', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(9, 400, { 'cpu:system': smp('ok', 10) }));
  api.zuRcStoreOnFrame(frame(2, 1, { 'cpu:system': smp('ok', 20) }));         // 热换后代际从头数：必须接受，否则此后永远收不到数据
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 20);
  assert.equal(ctx.FATAL.rcV2.gen, 2);
  assert.equal(ctx.FATAL.rcV2.seq, 1);
  api.zuRcStoreOnFrame(frame(2, 1, { 'cpu:system': smp('ok', 30) }));         // 新基线内重复 seq：丢弃
  assert.equal(ctx.FATAL.rcV2.drop, 1);
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 20);
  api.zuRcStoreOnFrame(frame(2, 2, { 'cpu:system': smp('ok', 40) }));
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 40, '新基线内递增 seq 正常入库');
});

test('应用范围的 GPU 标题点明「GPU 时间占比」；系统范围与不可用态不加', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, {}));
  assert.ok(api.zuRcStorePublish('gpu:electron', Object.assign(smp('ok', 28.6, { treeGpuMs: 40, allGpuMs: 100, deviceUtil: 71 }), { quality: 'partial' })), '发布成功');
  let v = api.zuRcStoreView('gpu', 'electron', { now: NOW });
  assert.equal(v.text, '29%');
  assert.ok(v.title.indexOf('ZCode 应用: 29%') >= 0 && v.title.indexOf('部分覆盖') >= 0, '范围名 + partial：' + v.title);
  assert.ok(v.title.indexOf('GPU 时间占比') >= 0, v.title);
  assert.ok(api.zuRcStorePublish('gpu:system', Object.assign(smp('ok', 40), { quality: 'partial' })));
  v = api.zuRcStoreView('gpu', 'system', { now: NOW });
  assert.equal(v.title.indexOf('GPU 时间占比'), -1, '系统范围是设备利用率，不标占比：' + v.title);
  assert.ok(api.zuRcStorePublish('gpu:electron', Object.assign(smp('unavailable', null), { reason: 'no-attribution' })));
  v = api.zuRcStoreView('gpu', 'electron', { now: NOW });
  assert.equal(v.state, 'unavailable');
  assert.equal(v.title.indexOf('GPU 时间占比'), -1, '不可用不标占比：' + v.title);
  assert.ok(v.title.indexOf('本平台没有按进程的 GPU 时间数据') >= 0, '原因文案：' + v.title);
});

test('磁盘 I/O 助手对不上系统接口时：unavailable helper-mismatch，原因文案点明「已停用」', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, {}));
  assert.ok(api.zuRcStorePublish('diskIo:electron', Object.assign(smp('unavailable', null), { reason: 'helper-mismatch', unit: 'bytes/s' })));
  const v = api.zuRcStoreView('diskIo', 'electron', { now: NOW });
  assert.equal(v.state, 'unavailable');
  assert.equal(v.text, '—');
  assert.ok(v.title.indexOf('磁盘 I/O · ZCode 应用: —（磁盘 I/O 助手与系统接口对不上，已停用）') >= 0, v.title);
});

test('视图标题：指标名与范围名都跟随界面语言', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const def = ctx.zuRcMetricDef('diskIo'), sd = ctx.zuRcScopeDef('electron');
  assert.ok(def.en && def.en !== def.zh && sd.en && sd.en !== sd.zh, 'harness sanity：注册表带英文文案');
  let v = api.zuRcStoreView('diskIo', 'electron', { now: NOW });
  assert.ok(v.title.indexOf(def.zh + ' · ' + sd.zh + ': ') === 0, '中文：' + v.title);
  ctx.state.lang = 'en';
  v = api.zuRcStoreView('diskIo', 'electron', { now: NOW });
  assert.ok(v.title.indexOf(def.en + ' · ' + sd.en + ': ') === 0, '英文：' + v.title);
});

test('帧门：正常帧零 JSON.stringify（结构估算放行）；估算超软上限才精确复核（2026-11-30 空载治理）', () => {
  let stringifyCalls = 0;
  const countedJSON = Object.create(JSON);
  countedJSON.stringify = function (v) { stringifyCalls++; return JSON.stringify(v); };
  const { api, ctx } = load({ JSON: countedJSON });
  ctx.state.sysmonCfg = allOn(api);
  for (let i = 1; i <= 5; i++) {
    api.zuRcStoreOnFrame(frame(1, i, {
      'cpu:system': smp('ok', 20 + i),
      'network:system': smp('ok', null, { rx: 100, tx: 200 }),
    }));
  }
  assert.equal(stringifyCalls, 0, '正常帧（几 KB）不再逐帧付序列化税');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 25, '入库判定不受影响');
  /* detail 大样本：估算超软上限（128KB）→ 一次精确复核，未超限仍接受 */
  api.zuRcStoreOnFrame(frame(1, 6, { 'cpu:system': smp('ok', 30, { note: 'x'.repeat(30000) }) }));
  assert.ok(stringifyCalls >= 1, '估算超软上限后做精确 JSON 复核');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 30, '复核未超限照常入库');
});

test('帧门补洞（2026-11-30 复审）：深层大帧、BigInt 帧、转义键撑大的超限帧都丢弃', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  api.zuRcStoreOnFrame(frame(1, 1, { 'cpu:system': smp('ok', 21) }));
  /* 深层嵌套（>6 层）的大内容：深度上限处不能凭不完整的估算放行 */
  const big = {};
  let node = big;
  for (let d = 0; d < 10; d++) { node.next = {}; node = node.next; }
  node.blob = 'D'.repeat(400000);
  api.zuRcStoreOnFrame(frame(1, 2, { 'cpu:system': smp('ok', 1, { deep: big }) }));
  assert.equal(ctx.FATAL.rcV2.big, 1, '深层大帧转精确复核并按超限丢弃');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 21);
  /* bigint 让 JSON.stringify 抛错：与循环引用同判 */
  api.zuRcStoreOnFrame(frame(1, 3, { 'cpu:system': smp('ok', 1, { tag: 10n }) }));
  assert.equal(ctx.FATAL.rcV2.big, 2, 'bigint 帧按「序列化失败」丢弃，不放行');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 21);
  /* 键按 6×长度计转义上界：控制字符键把估算顶过软上限 → 精确复核 → 超 256KB 丢弃 */
  const esc = {};
  for (let i = 0; i < 64; i++) esc['\u0001'.repeat(700) + i] = smp('ok', 1);
  const escFrame = frame(1, 4, esc);
  assert.ok(JSON.stringify(escFrame.v2).length > 262144, '夹具本身超限');
  api.zuRcStoreOnFrame(escFrame);
  assert.equal(ctx.FATAL.rcV2.big, 3, '转义键超限帧丢弃（键 1× 长度计会漏放行）');
  assert.equal(api.zuRcStoreSample('cpu', 'system').value, 21);
});

test('v559 temperature:system 趋势 ring 按 source|primaryKind 签名切段；卸载清空；dispose 清理签名', () => {
  const { api, ctx } = load();
  ctx.state.sysmonCfg = allOn(api);
  const t0 = NOW + 1000;
  const tSmp = (v, source, primaryKind, at) => Object.assign(smp('ok', v, { primaryKind }, at, 10000), { unit: 'celsius', source });

  api.zuRcStoreOnFrame(frame(1, 1, { 'temperature:system': tSmp(45, 'fastfetch', 'gpu', t0) }, t0));
  api.zuRcStoreOnFrame(frame(1, 2, { 'temperature:system': tSmp(46, 'fastfetch', 'gpu', t0 + 10000) }, t0 + 10000));
  assert.deepEqual(Array.from(api.zuRcStoreHistory('temperature', 'system'), (p) => p.v), [45, 46], '同签名累积');

  /* GPU → CPU：签名变化即清空旧 ring 再压新点，不混线 */
  api.zuRcStoreOnFrame(frame(1, 3, { 'temperature:system': tSmp(68, 'fastfetch', 'cpu', t0 + 20000) }, t0 + 20000));
  assert.deepEqual(Array.from(api.zuRcStoreHistory('temperature', 'system'), (p) => p.v), [68], 'primaryKind 切换立即切段');

  /* 换源 fastfetch → hwmon：再次切段 */
  api.zuRcStoreOnFrame(frame(1, 4, { 'temperature:system': tSmp(52, 'hwmon', 'cpu', t0 + 30000) }, t0 + 30000));
  assert.deepEqual(Array.from(api.zuRcStoreHistory('temperature', 'system'), (p) => p.v), [52], 'source 切换立即切段');

  /* 卸载（unavailable + fastfetch-not-installed）：立即清空 ring */
  api.zuRcStoreOnFrame(frame(1, 5, {
    'temperature:system': { state: 'unavailable', reason: 'fastfetch-not-installed', source: 'none', unit: 'celsius', sampledAt: t0 + 40000 },
  }, t0 + 40000));
  assert.deepEqual(Array.from(api.zuRcStoreHistory('temperature', 'system')), [], '卸载后立即清空旧温度趋势');

  /* dispose 后清空历史与签名 */
  api.zuRcStoreOnFrame(frame(1, 6, { 'temperature:system': tSmp(50, 'fastfetch', 'cpu', t0 + 50000) }, t0 + 50000));
  assert.equal(api.zuRcStoreHistory('temperature', 'system').length, 1);
  api.zuRcStoreDispose();
  assert.equal(api.zuRcStoreHistory('temperature', 'system').length, 0);
});
