'use strict';
/* 05-resmon-report 分片行为锁（specs/resource-center-interfaces.md §B.7）：
 * 报告段落齐全与「未采集」降级、不可用指标不写假 0、事件只陈述时间相关、脱敏（路径/URL/密钥），
 * A/B 模板「待测」标注与空表、lagfix 迁移逐字段映射（退役 / 未知 / 类型非法 / 补丁一律关）、
 * apply 只写白名单且永不写 lagfix.settings.v1、外部信号检测与 fail-closed、冲突视图文案、日志行脱敏。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-resmon-report.js');

const RC_IDS = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'];
const METRICS = RC_IDS.map((id) => ({
  id,
  zh: id,
  scopes: (id === 'temperature' || id === 'battery') ? ['system'] : ['system', 'electron', 'plugin'],
  unit: { system: 'percent', electron: 'percent', plugin: 'percent' },
}));
const PATCH_KEYS = ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'mask', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'cv', 'quiet', 'backfill'];
const OBS_KEYS = ['frame', 'longtask', 'laf', 'lafCtx', 'dom', 'scroll', 'input', 'session', 'older', 'switch', 'pane', 'browser', 'internal', 'timer', 'anchor'];
const REASON_TEXT = { 'no-sensor': '无传感器', 'no-electron': '无 Electron', 'selector-mismatch': '选择器失配' };

function makeWorld(w) {
  w = w || {};
  const cfg = Object.assign({
    schemaVersion: 2,
    observe: true,
    protectionMode: 'observe',
    enabledScopes: ['system', 'electron', 'plugin'],
    metrics: {},
    thresholds: { warnMs: 50, badMs: 100 },
  }, w.cfg);
  const samples = w.samples || {};
  const events = w.events || [];
  const store = w.store === null ? null : Object.assign({ at: 1, gen: 1, seq: 1, caps: w.caps === undefined ? { cpu: true, gpu: false } : w.caps, s: {} }, w.store);
  const perf = ('perf' in w) ? w.perf : null;
  const setCfgCalls = [];
  const setCfg = (patch) => { setCfgCalls.push(patch); const r = w.setCfgResult || { ok: true, cfg: {} }; return Object.assign({}, r, { cfg: r.cfg }); };
  const dom = w.dom || { hits: [], attrs: {} };
  const lsState = { item: w.lagfixSettings === undefined ? null : w.lagfixSettings, setCalls: [], getItemThrows: !!w.lsThrows };
  const localStorage = {
    getItem(key) { if (lsState.getItemThrows) throw new Error('storage denied'); return key === 'lagfix.settings.v1' ? lsState.item : null; },
    setItem(key, val) { lsState.setCalls.push([key, val]); },
  };
  const documentStub = {
    documentElement: {
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(dom.attrs || {}, name) ? dom.attrs[name] : null; },
    },
    querySelector(sel) { if (dom.throwQuery) throw new Error('query boom'); return (dom.hits || []).indexOf(sel) >= 0 ? { stub: true } : null; },
  };
  const ctx = {
    L: (zh, en) => zh,
    zuRcEsc: (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    zuRcCfg: () => cfg,
    zuRcSetCfg: setCfg,
    zuRcStoreGet: () => store,
    zuRcStoreSample: (id, scope) => (samples[id + ':' + scope] || null),
    zuRcStoreEvents: () => events,
    zuRcStorePerf: () => null,
    zuRcStoreHasV2: () => !!w.hasV2,
    zuRcMetricDef: (id) => METRICS.filter((m) => m.id === id)[0] || null,
    ZU_RC_METRICS: METRICS,
    ZU_RC_SCOPES: [{ id: 'system' }, { id: 'electron' }, { id: 'plugin' }],
    zuRcReasonText: (r) => (Object.prototype.hasOwnProperty.call(REASON_TEXT, r) ? REASON_TEXT[r] : String(r)),
    zuRcFmtMs: (v) => Math.round(v) + 'ms',
    zuRcFmtBytes: (v) => Math.round(v / 1048576) + 'M',
    zuRcFmtBytesFull: (v) => (v / 1048576).toFixed(1) + ' MB',
    zuRcFmtRate: (v) => Math.round(v / 1048576) + 'M/s',
    zuRcFmtInt: (v) => String(v),
    zuRcFmtSec: (v) => Math.round(v) + 's',
    zuPerfSnapshot: () => perf,
    zuPatchStatus: () => (w.patchStatus || []),
    zuPatchConflict: () => (w.patchConflict !== undefined ? w.patchConflict : null),
    localStorage,
    document: documentStub,
    navigator: { platform: 'MacIntel' },
  };
  ctx.window = ctx;
  ctx.__zusageMobileMode = !!w.mobile;
  if (w.wrapSignals) ctx.zuPatchWrapSignals = w.wrapSignals;   // M1：补丁分片包装指纹并入探测
  if (w.bootScan !== undefined) ctx.zuRcBootScanGet = () => w.bootScan;   // m-1：主进程静态证据并入
  if (w.bootScanThrows) ctx.zuRcBootScanGet = () => { throw new Error('scan boom'); };
  if (w.pluginState !== undefined) ctx.__zusagePluginState = w.pluginState;
  const flags = w.flags || {};
  for (const k of Object.keys(flags)) ctx[k] = flags[k];
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: '05-resmon-report.js' });
  return { ctx, setCfgCalls, lsState, cfg };
}

function lineOf(text, needle) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (lines[i].indexOf(needle) >= 0) return lines[i];
  return null;
}

const BASE = new Date(2026, 10, 28, 19, 24, 12).getTime();

function fullWorld(over) {
  const w = {
    hasV2: true,
    pluginState: { version: '1.5.26-test', quotaSources: [{ id: 'secret-source' }] },
    caps: { cpu: true, gpu: false, temp: 'unknown' },
    samples: {
      'cpu:system': { state: 'ok', quality: 'measured', unit: 'percent', value: 23.4, sampledAt: Date.now() - 3000 },
      'memory:system': { state: 'ok', quality: 'measured', unit: 'percent', value: 54, sampledAt: Date.now() - 3000 },
      'gpu:system': { state: 'unavailable', reason: 'no-sensor', sampledAt: Date.now() - 12000 },
      'network:system': { state: 'ok', quality: 'partial', unit: 'bytes/s', values: { rx: 2.2 * 1048576, tx: 40 * 1048576 }, sampledAt: Date.now() - 4000 },
    },
    events: [
      /* 真实性能事件形状（perf-observe zuPerfEvent → zuRcStoreEventPush：类别 k、量值 v、单调钟 mt、匿名窗 / 分栏 / 会话短标识、证据质量 q） */
      { k: 'laf', t: BASE - 1000, mt: 186000, w: 'win123', p: 'ab12', s: 'cd34', v: { ms: 186, styleMs: 42, scripts: 2 }, q: 'measured', ctx: { src: 'app.js', lag: 120 } },
      { k: 'older', t: BASE - 5000, mt: 181000, w: 'win123', v: { ms: 1262, ok: true, rowsBefore: 3120, rowsAfter: 3180 }, q: 'measured', ctx: { trigger: 'scroll', mode: 'wrapped' } },
      { k: 'older', t: BASE - 9000, mt: 177000, w: 'win123', v: { prepend: 1, px: 240 }, q: 'estimated' },
    ],
    perf: {
      frame: { p50: 16, p95: 18, max: 72, allTimeMax: 337, n: 1800 },
      commit: { p50: 120, p95: 121, n: 250 },
      longTask: { count: 2, max: 87 },
      laf: { supported: true, count: 3, max: 186, ctx: { notify: 1, flush: 1, scroll: 0, other: 1 }, detail: [{}] },
      scroll: { p95: 24, max: 96, events: 12, anyEvents: 40, mismatch: false },
      input: { p95: 16, max: 41, samples: 55 },
      dom: 3248, domPeak: 3402, heapMB: 286.2,
      sessions: [{ sid: 'abcd1234', visible: true, frames: 900, dom: 2100, scrollP95: 24 }],
      loadOlder: [{ t: BASE - 6000, ms: 318, ok: true, rowsBefore: 3120, rowsAfter: 3180, trigger: 'scroll' }],
      switch: { items: [{ t: BASE - 8000, from: 'aaaa1111', to: 'bbbb2222', p95: 88 }] },
      pane: { detected: true, open: true, switches: 4, switchP95: 54 },
      refocus: { hiddenMs: 137000, p95: 82, flushes: 3 },
      browser: { focus: true, webview: 1 },
      timer: { supported: true, count: 1, max: 57, lost: 0, detail: [{}] },
      tasks: { bridgeTick: { count: 120, totalMs: 3600, p95: 1200, max: 4800 } },
    },
    patchStatus: [{ patchId: 'throttle', requestedEnabled: true, appliedState: 'applied', reason: 'ok', appliedAt: BASE - 9000 }],
    patchConflict: null,
  };
  return Object.assign(w, over || {});
}

test('报告：段落齐全，指标行含状态/质量/样本年龄，无 undefined/NaN', () => {
  const { ctx } = makeWorld(fullWorld());
  const text = ctx.zuRcReportText();
  for (const sec of ['[环境与版本]', '[资源指标', '[帧 / 提交', '[滚动 / 输入', '[多会话 / 补页', '[T1 / 自有慢任务', '[补丁请求与生效状态]', '[性能关联事件', '[资源监控自身开销]', '[A/B 与限制]']) {
    assert.ok(text.indexOf(sec) >= 0, 'missing section: ' + sec);
  }
  assert.ok(text.indexOf('1.5.26-test') >= 0, 'plugin version line');
  assert.ok(text.indexOf('已脱敏') >= 0 && text.indexOf('/Users') < 0 && text.indexOf('quotaSources') < 0, 'header scrub note, no extra pluginState fields');
  assert.ok(text.indexOf('cpu=true; gpu=false') >= 0, 'caps shallow serialization');
  assert.ok(text.indexOf('主进程 V2 资源帧：已收到') >= 0, 'V2 frame line');
  const cpuLine = lineOf(text, 'cpu（cpu）');
  assert.ok(cpuLine && cpuLine.indexOf('23.4%') >= 0 && cpuLine.indexOf('ok/measured') >= 0 && cpuLine.indexOf('3s') >= 0, 'cpu cell: value/state/quality/age → ' + cpuLine);
  assert.ok(text.indexOf('P95 18ms') >= 0 && text.indexOf('337ms') >= 0, 'frame stats');
  assert.ok(text.indexOf('2 次 · 最长 87ms') >= 0, 'long task line');
  assert.ok(text.indexOf('上下文计数 notify=1') >= 0 && text.indexOf('保留明细 1 条') >= 0, 'LoAF ctx counts');
  assert.ok(text.indexOf('选择器失配') < 0, 'no mismatch flag when healthy');
  assert.ok(text.indexOf('3120 → 3180') >= 0, 'loadOlder rows');
  /* 性能关联事件段按真实事件形状渲染：类别取 k、量值取 v 里的数值；单调钟 / 匿名标识 / 证据质量 / ctx 不进报告 */
  assert.ok(text.indexOf('长帧 LoAF：ms=186 styleMs=42 scripts=2') >= 0, '事件行：类别 + 数值量值');
  assert.ok(text.indexOf('历史补页：ms=1262 rowsBefore=3120 rowsAfter=3180') >= 0, '包装补页事件：量值取 v');
  assert.ok(text.indexOf('历史补页：prepend=1 px=240') >= 0, '差分补页事件');
  assert.ok(text.indexOf('event：') < 0 && text.indexOf('mt=') < 0, '不再把性能事件渲染成「event：mt=…」');
  assert.ok(text.indexOf('win123') < 0 && text.indexOf('ab12') < 0 && text.indexOf('measured=') < 0, '匿名标识与证据质量不进事件行');
  assert.ok(text.indexOf('sid=abcd1234') >= 0, 'anonymized session bucket');
  assert.ok(text.indexOf('浏览器面板：文档焦点=Y') >= 0, 'browser tri-state');
  assert.ok(text.indexOf('bridgeTick × 120') >= 0, 'own task marks');
  assert.ok(text.indexOf('throttle：请求=on 实际=applied') >= 0, 'patch status row');
  assert.ok(!/undefined|NaN/.test(text), 'no undefined/NaN leakage');
});

test('报告：画面跳动 / 左栏 / 遮罩自检 / 自身回调 / 风暴期段落（v0.4.6）', () => {
  const base = fullWorld();
  const { ctx } = makeWorld(fullWorld({
    pluginState: Object.assign({}, base.pluginState, { hostVersion: '4.1.2' }),
    perf: Object.assign({}, base.perf, {
      jump: { n: 3, max: 240, follow: 1, loadOlder: 1, bottom: 1, other: 0, detail: [{ t: BASE - 1000, px: 240, kind: 'follow' }] },
      nav: { reorder: 2, moved: 3, scrollJump: 1, maxPx: 64, detail: [{ t: BASE - 2000, moved: 2, px: 64 }] },
      self: { count: 2, max: 28, detail: [{ t: BASE - 3000, ms: 28, fn: 'throttledFlush' }] },
      storm: { on: 1, active: 1, hits: 2 },
      mask: 0,
    }),
  }));
  const text = ctx.zuRcReportText();
  assert.ok(text.indexOf('宿主版本：4.1.2') >= 0, 'host version line');
  assert.ok(text.indexOf('画面跳动') >= 0 && text.indexOf('跟随输出 1') >= 0 && text.indexOf('最大 240ms') >= 0, 'jump line');
  assert.ok(text.indexOf('左栏') >= 0 && text.indexOf('重排 2 次') >= 0 && text.indexOf('滚动跳变 1 次') >= 0, 'nav line');
  assert.ok(text.indexOf('遮罩项自检') >= 0 && text.indexOf('自动停用') >= 0, 'mask self-check line');
  assert.ok(text.indexOf('插件自身回调') >= 0 && text.indexOf('throttledFlush×1') >= 0, 'self callback line');
  assert.ok(text.indexOf('连续卡顿风暴期') >= 0 && text.indexOf('进入 2 次') >= 0, 'storm line');
  assert.ok(!/undefined|NaN/.test(text), 'no undefined/NaN leakage');
});

test('报告：观测关闭 / 无快照时逐段「未采集」，事件上限 8 条且只陈述时间相关', () => {
  const events = [];
  for (let i = 0; i < 10; i++) events.push({ kind: 'laf', t: BASE - i * 1000, values: { ms: 100 + i } });
  const { ctx } = makeWorld({ cfg: { observe: false }, store: null, hasV2: false, events, perf: null });
  const text = ctx.zuRcReportText();
  assert.ok(text.indexOf('未采集（性能观测开关关闭）') >= 4, 'observe-off reason appears in perf sections');
  assert.ok(text.indexOf('未收到（尚未收到 V2 资源帧') >= 0, 'V2 miss downgrade');
  assert.ok(text.indexOf('能力（caps）：未采集') >= 0, 'caps not collected');
  const evLines = text.match(/\n  \d{2}:\d{2}:\d{2} /g) || [];
  assert.equal(evLines.length, 8, 'events capped at 8, got ' + evLines.length);
  assert.ok(text.indexOf('只陈述时间') >= 0 && text.indexOf('不构成因果') >= 0, 'temporal-only boundary stated');
  assert.ok(!/导致|根因|因为/.test(text), 'no causal wording anywhere');
});

test('报告：不可用指标不出现假 0，缺失指标写未采集，未启用写原因', () => {
  const { ctx } = makeWorld({
    cfg: { metrics: { cpu: false, memory: true } },
    samples: { 'gpu:system': { state: 'unavailable', reason: 'no-sensor', sampledAt: BASE - 12000 } },
    perf: { longTask: null, frame: null },
  });
  const text = ctx.zuRcReportText();
  const gpuLine = lineOf(text, 'gpu（gpu）');
  assert.ok(gpuLine && gpuLine.indexOf('不可用') >= 0 && gpuLine.indexOf('无传感器') >= 0, 'gpu unavailable + reason → ' + gpuLine);
  assert.ok(!/=0（/.test(gpuLine || '') && !/（0/.test(gpuLine || ''), 'no fake 0 on unavailable metric');
  const cpuLine = lineOf(text, 'cpu（cpu）');
  assert.ok(cpuLine && cpuLine.indexOf('未采集（指标未启用）') >= 0, 'metric off → not collected');
  const memLine = lineOf(text, 'memory（memory）');
  assert.ok(memLine && memLine.indexOf('未采集（等待资源帧或宿主不支持）') >= 0, 'no sample → not collected');
  assert.ok(text.indexOf('不支持（宿主无 LongTask API') >= 0, 'LongTask unsupported never faked from frames');
  assert.ok(text.indexOf('JS Heap：宿主不支持') >= 0, 'heap missing → unsupported');
  assert.ok(!/undefined|NaN/.test(text), 'no undefined/NaN leakage');
});

test('脱敏：路径 / URL / 密钥占位符替换，正常文本保留', () => {
  const { ctx } = makeWorld(fullWorld());
  const scrub = ctx.zuRcScrub;
  const out = scrub('看 /Users/bob/notes.txt 与 C:\\temp\\x.zip 和 ~/z.txt，还有 https://a.b/c?token=1 以及 http://x.y/z 与 ws://s/i；key=abc123 token=xyz Bearer qqq 结束');
  assert.ok(out.indexOf('/Users/') < 0 && out.indexOf('C:\\') < 0 && out.indexOf('~/z') < 0, 'paths gone');
  assert.ok(out.indexOf('https://') < 0 && out.indexOf('http://') < 0 && out.indexOf('ws://') < 0, 'urls gone');
  assert.ok(out.indexOf('abc123') < 0 && out.indexOf('xyz') < 0 && out.indexOf('qqq') < 0, 'secret values gone');
  assert.equal((out.match(/\[路径已脱敏\]/g) || []).length, 3, 'path placeholders x3');
  assert.equal((out.match(/\[URL已脱敏\]/g) || []).length, 3, 'url placeholders x3');
  assert.ok(out.indexOf('key=[凭据已脱敏]') >= 0 && out.indexOf('Bearer [凭据已脱敏]') >= 0, 'credential placeholders');
  const keep = scrub('帧 P95 18ms（30 秒窗）；P50 16ms；n=1800');
  assert.equal(keep, '帧 P95 18ms（30 秒窗）；P50 16ms；n=1800', 'normal text untouched');
});

test('报告出口恒过脱敏与转义：外部字符串进不了成品', () => {
  const { ctx } = makeWorld(fullWorld({ samples: { 'gpu:system': { state: 'error', reason: '/Users/leak/x http://evil.com <script>', sampledAt: BASE } } }));
  const text = ctx.zuRcReportText();
  assert.ok(text.indexOf('/Users/leak') < 0 && text.indexOf('http://evil.com') < 0, 'raw reason scrubbed from text');
  assert.ok(text.indexOf('[路径已脱敏]') >= 0 && text.indexOf('[URL已脱敏]') >= 0, 'placeholders present');
  const html = ctx.zuRcReportHtml();
  assert.ok(html.indexOf('<pre class="zu-rc-report-text">') >= 0, 'pre preview');
  assert.ok(html.indexOf('<script>') < 0, 'no raw script tag');
  assert.ok(html.indexOf('&lt;script&gt;') >= 0, 'dynamic text escaped');
});

test('A/B 模板：待测标注、四组空表、场景 / 门禁 / 记录模板', () => {
  const { ctx } = makeWorld(fullWorld());
  const html = ctx.zuRcAbTemplateHtml();
  assert.ok(html.indexOf('待测模板，不是测量结果') >= 0, 'pending-measurement banner');
  for (const col of ['A 原版', 'B 仅观测', 'C 常规保护', 'D 单项实验']) assert.ok(html.indexOf(col) >= 0, 'column ' + col);
  for (const row of ['帧 P95', '最长帧', '长任务', 'LoAF', 'CPU 增量', '内存', '滚动 P95', '补页 / 1000 行', '锚点漂移', '监控自身开销']) {
    assert.ok(html.indexOf(row) >= 0, 'row ' + row);
  }
  assert.ok((html.match(/待实测/g) || []).length === 37, 'all 37 data cells are placeholders, got ' + (html.match(/待实测/g) || []).length);
  for (const kw of ['空闲', '千轮长会话', '内置浏览器', '多窗口', '≥3 次', '≥20%', '≥30%', '≤10%', '300ms', '48px', '0.5 个百分点', 'PASS / FAIL']) {
    assert.ok(html.indexOf(kw) >= 0, 'protocol keyword ' + kw);
  }
  assert.ok(html.indexOf('23%') < 0 && html.indexOf('18ms') < 0, 'no fabricated measurements');
});

test('迁移预览：逐字段映射含钳制 / 最近档 / 配对修正 / 退役 / 未知 / 类型非法', () => {
  const { ctx } = makeWorld(fullWorld());
  const raw = JSON.stringify({
    observe: true,
    throttleMs: 7,
    logMaxMB: 7,
    warnMs: 40,
    badMs: 40,
    collectSec: 7,
    scrollDiagOn: false,
    throttleOn: true,
    timerDiagOn: true,
    badgeText: true,
    badgeMode: 'simple',
    autoUpdateCheckOn: true,
    badgeVisible: true,
    loadOlderPageLimitOn: true,
    someUnknown: 1,
    sessionDiagOn: 'yes',
  });
  const html = ctx.zuRcMigratePreviewHtml(raw);
  for (const st of ['可导入', '导入为关', '不导入', '已退役', '未知键 · 忽略', '类型非法']) assert.ok(html.indexOf(st) >= 0, 'status ' + st);
  assert.ok(html.indexOf('7 → 30') >= 0, 'throttleMs clamp 30-1000');
  assert.ok(html.indexOf('7 → 20（最近档）') >= 0, 'logMaxMB nearest tier 20/50/100/200');
  assert.ok(html.indexOf('7 → 5（最近档）') >= 0, 'collectSec nearest step 1/3/5/10/30');
  assert.ok(html.indexOf('observations.scroll') >= 0, 'scrollDiagOn target');
  assert.ok(html.indexOf('patches.throttle') >= 0 && html.indexOf('observations.timer') >= 0, 'patch/T1 targets listed');
  assert.ok(html.indexOf('badMs≤warnMs，已修正为 warnMs+1=41') >= 0, 'badMs pair fix');
  assert.ok(html.indexOf('永不写回') >= 0, 'read-only promise shown');
  assert.ok(html.indexOf('角标') >= 0 && html.indexOf('更新器') >= 0, 'badge/updater skip notes');
  assert.ok(html.indexOf('someUnknown') >= 0, 'unknown keys listed as ignored');
  const empty = ctx.zuRcMigratePreviewHtml('{}');
  assert.ok(empty.indexOf('没有可迁移的键') >= 0, 'empty object handled');
  const bad = ctx.zuRcMigratePreviewHtml('{oops');
  assert.ok(bad.indexOf('解析失败') >= 0, 'bad JSON handled');
});

test('迁移 apply：只写白名单且补丁一律关，返回 applied/skipped', () => {
  const raw = {
    observe: false,
    throttleMs: 7,
    logMaxMB: 7,
    warnMs: 40,
    badMs: 40,
    collectSec: 7,
    scrollDiagOn: false,
    sessionDiagOn: 'yes',
    throttleOn: true,
    adaptiveOn: true,
    switchGuardOn: true,
    hiddenSkipOn: true,
    bigSessionOn: true,
    maskOffOnScroll: true,
    paneSwitchGuardOn: true,
    paneHoldOn: true,
    refocusGuardOn: true,
    loadOlderPaceOn: true,
    turnContentVisOn: true,
    panelQuietOn: true,
    switchBackfillPageOn: true,
    timerDiagOn: true,
    badgeText: true,
    badgeMode: 'simple',
    autoUpdateCheckOn: true,
    badgeVisible: true,
    loadOlderPageLimitOn: true,
    someUnknown: 1,
  };
  const { ctx, setCfgCalls } = makeWorld(fullWorld());
  const res = ctx.zuRcMigrateApply(raw);
  assert.equal(res.ok, true, 'apply ok');
  assert.equal(setCfgCalls.length, 1, 'exactly one zuRcSetCfg call');
  const patch = setCfgCalls[0];
  assert.equal(patch.observe, false);
  assert.equal(patch.throttleMs, 30);
  assert.equal(patch.collectSec, 5);
  assert.equal(patch.diagnostics.logBudgetMB, 20);
  assert.deepEqual(JSON.parse(JSON.stringify(patch.thresholds)), { warnMs: 40, badMs: 41 });
  assert.equal(patch.observations.scroll, false);
  assert.equal(patch.observations.session, true, 'wrong type falls back to upstream default');
  assert.equal(patch.observations.timer, false, 'T1 imports OFF');
  for (const k of PATCH_KEYS) assert.equal(patch.patches[k], false, 'patch ' + k + ' forced off');
  assert.deepEqual(Object.keys(patch.patches).sort(), PATCH_KEYS.slice().sort(), 'patch keys inside whitelist');
  assert.ok(Object.keys(patch.observations).every((k) => OBS_KEYS.indexOf(k) >= 0), 'observation keys inside whitelist');
  const appliedKeys = res.applied.map((a) => a.from);
  for (const k of ['observe', 'throttleMs', 'logMaxMB', 'warnMs', 'badMs', 'collectSec', 'scrollDiagOn', 'throttleOn', 'timerDiagOn']) {
    assert.ok(appliedKeys.indexOf(k) >= 0, 'applied contains ' + k);
  }
  const skippedKeys = res.skipped.map((s) => s.key);
  for (const k of ['badgeText', 'badgeMode', 'autoUpdateCheckOn', 'badgeVisible', 'loadOlderPageLimitOn', 'someUnknown']) {
    assert.ok(skippedKeys.indexOf(k) >= 0, 'skipped contains ' + k);
  }
});

test('迁移 apply：lagfix.settings.v1 只读（永不写入），setCfg 拒绝时不落盘', () => {
  const raw = JSON.stringify({ observe: true, badgeText: true });
  const w1 = makeWorld(fullWorld({ lagfixSettings: '{"observe":true}' }));
  const res1 = w1.ctx.zuRcMigrateApply(raw);
  assert.equal(res1.ok, true);
  assert.deepEqual(w1.lsState.setCalls, [], 'localStorage.setItem never called');
  assert.equal(w1.lsState.item, '{"observe":true}', 'lagfix.settings.v1 content untouched');
  const w2 = makeWorld(fullWorld({ setCfgResult: { ok: false, errors: [{ key: 'thresholds.badMs', msg: 'bad' }] } }));
  const res2 = w2.ctx.zuRcMigrateApply(raw);
  assert.equal(res2.ok, false, 'setCfg rejection propagates');
  assert.equal(res2.applied.length, 0, 'nothing applied on rejection');
  assert.ok(res2.errors.length === 1 && res2.errors[0].key === 'thresholds.badMs', 'errors passed through');
  const w3 = makeWorld(fullWorld({ mobile: true }));
  const res3 = w3.ctx.zuRcMigrateApply(raw);
  assert.equal(res3.ok, false, 'mobile page refuses import');
  assert.equal(w3.setCfgCalls.length, 0, 'no config write on mobile page');
});

test('外部 lagfix 检测：各信号识别、localStorage、fail-closed 与移动页', () => {
  assert.equal(makeWorld(fullWorld()).ctx.zuRcLagfixDetect(), null, 'no signals → null');
  const d1 = makeWorld(fullWorld({ flags: { __lagfixObs: true } })).ctx.zuRcLagfixDetect();
  assert.ok(d1 && d1.signals.some((s) => s.kind === 'observer-flag'), '__lagfixObs detected');
  const d2 = makeWorld(fullWorld({ flags: { __lagfixOff: function () { }, __lagfixDiag: 1 } })).ctx.zuRcLagfixDetect();
  assert.ok(d2.signals.some((s) => s.kind === 'console-flag' && s.detail.indexOf('__lagfixOff') >= 0 && s.detail.indexOf('__lagfixDiag') >= 0), 'console flags grouped');
  const d3 = makeWorld(fullWorld({ flags: { __lagfixDataDir: '/somewhere', __lagfixUpdate: 1 } })).ctx.zuRcLagfixDetect();
  assert.ok(d3.signals.some((s) => s.kind === 'prelude-flag' && s.detail.indexOf('/somewhere') < 0), 'prelude flags grouped, value never read');
  const d4 = makeWorld(fullWorld({ dom: { hits: ['[data-lagfix-overlay]', '[data-lagfix-panel]'], attrs: { 'data-lagfix-scroll': '1', 'data-lagfix-cv': '1' } } })).ctx.zuRcLagfixDetect();
  assert.ok(d4.signals.some((s) => s.kind === 'dom-node' && s.detail.indexOf('data-lagfix-overlay') >= 0), 'dom nodes');
  assert.ok(d4.signals.some((s) => s.kind === 'dom-attr' && s.detail.indexOf('data-lagfix-cv') >= 0), 'documentElement attrs');
  const d5 = makeWorld(fullWorld({ lagfixSettings: '{}' })).ctx.zuRcLagfixDetect();
  assert.ok(d5.signals.some((s) => s.kind === 'localstorage'), 'lagfix.settings.v1 presence');
  const d6 = makeWorld(fullWorld({ lsThrows: true })).ctx.zuRcLagfixDetect();
  assert.ok(d6 && d6.signals.some((s) => s.kind === 'probe-error' && s.detail.indexOf('可能存在') >= 0), 'localStorage throw → fail-closed');
  const d7 = makeWorld(fullWorld({ dom: { throwQuery: true } })).ctx.zuRcLagfixDetect();
  assert.ok(d7 && d7.signals.some((s) => s.kind === 'probe-error'), 'DOM probe throw → fail-closed');
  const d8 = makeWorld(fullWorld({ mobile: true })).ctx.zuRcLagfixDetect();
  assert.ok(d8 && d8.signals.length === 1 && d8.signals[0].kind === 'mobile-page', 'mobile page cannot probe → fail-closed');
  // settings 只读带出（迁移子页消费 det.settings）
  const d9 = makeWorld(fullWorld({ lagfixSettings: JSON.stringify({ observe: true, throttleMs: 90 }) })).ctx.zuRcLagfixDetect();
  assert.equal(d9.settings && d9.settings.throttleMs, 90, 'settings 原样带出');
  const d10 = makeWorld(fullWorld({ lagfixSettings: 'not-json' })).ctx.zuRcLagfixDetect();
  assert.equal(d10.settings, null, '解析失败 → null');
  const d11 = makeWorld(fullWorld({ lagfixSettings: '"just-a-string"' })).ctx.zuRcLagfixDetect();
  assert.equal(d11.settings, null, '非对象 → null');
  assert.ok(!('settings' in d8), '移动页早退不带 settings');
  assert.equal(makeWorld(fullWorld({ lagfixSettings: '{}' })).ctx.zuRcLagfixDetect().settings && 'obj', 'obj', '空对象 settings 保留');
  for (const d of [d1, d2, d3, d4, d5, d6, d7, d8]) {
    assert.equal(typeof d.since, 'number', 'since is a number');
    assert.ok(d.signals.every((s) => s && typeof s.kind === 'string' && typeof s.detail === 'string'), 'signal shape');
  }
});

test('冲突视图：影响与边界文案齐全，未知信号 fail-closed，动态文本转义', () => {
  const { ctx } = makeWorld(fullWorld());
  const html = ctx.zuRcConflictHtml([
    { kind: 'observer-flag', detail: 'window.__lagfixObs <img onerror=1>' },
    { kind: 'not-a-known-kind' },
  ]);
  for (const kw of ['检测到外部 zcode-lagfix', '补丁已暂停', '资源监控与只读观测照常', '不调用外部插件任何函数', '不自动停用', '不卸载', '不修改其配置', '自行停用', '显式启用', '迁移预览', '未知信号']) {
    assert.ok(html.indexOf(kw) >= 0, 'conflict copy: ' + kw);
  }
  assert.ok(html.indexOf('渲染端观察器标志') >= 0, 'known kind localized');
  assert.ok(html.indexOf('<img onerror=1>') < 0 && html.indexOf('&lt;img onerror=1&gt;') >= 0, 'detail escaped');
  const empty = ctx.zuRcConflictHtml(null);
  assert.ok(empty.indexOf('未知信号') >= 0 && empty.indexOf('fail-closed'.length ? '按冲突处理' : '') >= 0, 'null signals still renders fail-closed view');
});

test('日志行：只含数值 / 布尔 / 枚举短串，路径 URL 自由文本丢弃，kind 合法化', () => {
  const { ctx } = makeWorld(fullWorld());
  const line = ctx.zuRcLogLines('sample', {
    id: 'cpu', scope: 'system', state: 'ok', quality: 'measured',
    value: 23.45671, sampledAt: BASE, note: '/Users/secret/path', url: 'https://x/y',
    text: 'hello world with spaces', sid: 'abcd1234',
    nested: { ms: 1.5, deep: { ok: 1 }, leak: 'a/b' },
  });
  const o = JSON.parse(line);
  assert.equal(o.k, 'sample');
  assert.equal(o.id, 'cpu');
  assert.equal(o.value, 23.457, 'numbers rounded');
  assert.equal(o.sid, 'abcd1234', 'short hash kept');
  assert.equal(o.nested.ms, 1.5, 'nested numbers kept');
  assert.equal(o.nested.deep.ok, 1, 'depth-2 objects kept');
  ['note', 'url', 'text'].forEach((k) => assert.ok(!(k in o), 'free-text field dropped: ' + k));
  assert.ok(!('leak' in o.nested), 'slash string dropped');
  assert.ok(line.indexOf('/Users') < 0 && line.indexOf('https') < 0 && line.indexOf('hello') < 0, 'no sensitive content in line');
  assert.equal(JSON.parse(ctx.zuRcLogLines('bad kind!', { a: 1 })).k, 'log', 'illegal kind normalized');
  assert.ok(ctx.zuRcLogLines('event', null).indexOf('"t"') > 0, 'null rec still yields a line');
});

test('日志状态文案：未知 / 未启用 / 已启用 · 用量 / 文件，缺失字段显未知', () => {
  const { ctx } = makeWorld(fullWorld());
  assert.equal(ctx.zuRcLogStatusText(null), '未知');
  assert.equal(ctx.zuRcLogStatusText('x'), '未知');
  assert.equal(ctx.zuRcLogStatusText({}), '未知');
  assert.equal(ctx.zuRcLogStatusText({ enabled: false }), '未启用');
  const on = ctx.zuRcLogStatusText({ enabled: true, bytes: 1.5 * 1048576, files: 3 });
  assert.ok(on.indexOf('已启用') >= 0 && on.indexOf('1.5 MB') >= 0 && on.indexOf('3 个文件') >= 0, 'status line: ' + on);
  const partial = ctx.zuRcLogStatusText({ enabled: true });
  assert.ok(partial.indexOf('未知') >= 0, 'missing bytes/files → 未知');
});

test('脱敏补充形态：file:// 与多类 Unix 根路径、含空格路径段、带前缀密钥参数名', () => {
  const { ctx } = makeWorld(fullWorld());
  const scrub = ctx.zuRcScrub;
  const out = scrub('file:///Users/a/x.txt；/Volumes/Backups/z；/private/var/log/y.log；/tmp/q.txt；/var/log/syslog；' +
    '空格路径 /Users/John Doe/App Support/x.cfg 与 /Volumes/My Disk/d.bin 结束');
  assert.ok(out.indexOf('file://') < 0, 'file scheme gone');
  assert.ok(out.indexOf('/Volumes/') < 0 && out.indexOf('/private/var') < 0 && out.indexOf('/tmp/') < 0 && out.indexOf('/var/log') < 0 && out.indexOf('/Users/John') < 0, 'unix roots & space paths gone');
  assert.ok(out.indexOf('App Support') < 0 && out.indexOf('My Disk') < 0, 'space segments inside path redacted whole');
  assert.ok(out.indexOf('空格路径') >= 0 && out.indexOf('结束') >= 0, 'surrounding prose kept');
  assert.equal((out.match(/\[路径已脱敏\]/g) || []).length, 6, 'path placeholders x6（file:/// 的路径段并入 URL 占位符）, got ' + (out.match(/\[路径已脱敏\]/g) || []).length);
  assert.equal((out.match(/\[URL已脱敏\]/g) || []).length, 1, 'file url placeholder x1');
  const keys = scrub('client_secret=zzz access_token=yyy refresh_token=xxx monkey=keep key=k1');
  assert.ok(keys.indexOf('client_secret=[凭据已脱敏]') >= 0, 'underscore-prefixed secret name → ' + keys);
  assert.ok(keys.indexOf('access_token=[凭据已脱敏]') >= 0 && keys.indexOf('refresh_token=[凭据已脱敏]') >= 0, 'token-prefixed names');
  assert.ok(keys.indexOf('monkey=keep') >= 0, 'non-param word untouched');
  assert.ok(keys.indexOf('key=[凭据已脱敏]') >= 0, 'plain key still replaced');
});

test('迁移预览旧值先脱敏再转义：自由文本旧值不出现路径与 URL', () => {
  const { ctx } = makeWorld(fullWorld());
  const html = ctx.zuRcMigratePreviewHtml(JSON.stringify({ badgeText: '看 /Users/leak/x.png 与 http://evil.com/a', badgeMode: 'simple' }));
  assert.ok(html.indexOf('/Users/leak') < 0 && html.indexOf('http://evil.com') < 0, 'old free-text values scrubbed');
  assert.ok(html.indexOf('[路径已脱敏]') >= 0 && html.indexOf('[URL已脱敏]') >= 0, 'placeholders shown in preview');
});

test('外部 lagfix 检测并入包装指纹（M1）：wrap 三类信号、probe-error fail-closed、空信号仍 null', () => {
  const d1 = makeWorld(fullWorld({ wrapSignals: () => [{ kind: 'wrap-store', detail: 'subscribe.__lagfixThrottle' }] })).ctx.zuRcLagfixDetect();
  assert.ok(d1.signals.some((s) => s.kind === 'wrap-store' && s.detail.indexOf('__lagfixThrottle') >= 0), 'wrap-store 并入');
  const d2 = makeWorld(fullWorld({ wrapSignals: () => [{ kind: 'wrap-replaced', detail: 'loadAllOlder' }] })).ctx.zuRcLagfixDetect();
  assert.ok(d2.signals.some((s) => s.kind === 'wrap-replaced'), 'wrap-replaced 并入');
  const d3 = makeWorld(fullWorld({ wrapSignals: () => [{ kind: 'wrap-timer', detail: 'setTimeout' }] })).ctx.zuRcLagfixDetect();
  assert.ok(d3.signals.some((s) => s.kind === 'wrap-timer'), 'wrap-timer 并入');
  const d4 = makeWorld(fullWorld({ wrapSignals: () => { throw new Error('probe boom'); } })).ctx.zuRcLagfixDetect();
  assert.ok(d4 && d4.signals.some((s) => s.kind === 'probe-error'), '并入点抛错 → probe-error（不按无外部处理）');
  assert.equal(makeWorld(fullWorld({ wrapSignals: () => [] })).ctx.zuRcLagfixDetect(), null, '空信号仍 null');
  for (const d of [d1, d2, d3, d4]) {
    assert.equal(typeof d.since, 'number', 'since is a number');
    assert.ok(d.signals.every((s) => s && typeof s.kind === 'string' && typeof s.detail === 'string'), 'signal shape');
  }
});

test('外部 lagfix 检测并入主进程静态证据（m-1）：static-<项名>、未知项 fail-closed、无命中仍 null、短名不带路径', () => {
  const d1 = makeWorld(fullWorld({ bootScan: { since: 1, signals: [
    { kind: 'static-installed', detail: '静态安装痕迹命中：installed' },
    { kind: 'static-asar-marked', detail: '静态项不可读，按存在（未知）计入：asar-marked' },
  ] } })).ctx.zuRcLagfixDetect();
  assert.ok(d1 && d1.signals.some((s) => s.kind === 'static-installed'), 'static-installed 并入');
  assert.ok(d1.signals.some((s) => s.kind === 'static-asar-marked'), '静态未知项并入');
  for (const s of d1.signals) assert.ok(String(s.detail).indexOf('/') < 0, 'detail 只放短名，无路径全文');
  assert.equal(typeof d1.since, 'number');
  assert.equal(makeWorld(fullWorld({ bootScan: { since: 1, signals: [] } })).ctx.zuRcLagfixDetect(), null, '静态无命中且渲染端干净 → 仍 null');
  assert.equal(makeWorld(fullWorld({})).ctx.zuRcLagfixDetect(), null, 'boot 分片缺席（无 zuRcBootScanGet）→ 静默跳过');
  const d2 = makeWorld(fullWorld({ bootScanThrows: true })).ctx.zuRcLagfixDetect();
  assert.ok(d2 && d2.signals.some((s) => s.kind === 'probe-error'), '并入点抛错 → probe-error（fail-closed）');
  // 与渲染端信号取并集
  const d3 = makeWorld(fullWorld({ flags: { __lagfixObs: true }, bootScan: { since: 1, signals: [{ kind: 'static-pending', detail: '静态安装痕迹命中：pending' }] } })).ctx.zuRcLagfixDetect();
  assert.ok(d3.signals.some((s) => s.kind === 'observer-flag') && d3.signals.some((s) => s.kind === 'static-pending'), '两套证据并集');
});

test('冲突视图：wrap 指纹信号有专属文案（未知信号仍 fail-closed）', () => {
  const { ctx } = makeWorld(fullWorld());
  const html = ctx.zuRcConflictHtml([{ kind: 'wrap-store' }, { kind: 'wrap-replaced' }, { kind: 'wrap-timer' }]);
  assert.ok(html.indexOf('store 方法外部包装标记') >= 0, 'wrap-store label');
  assert.ok(html.indexOf('store 方法引用与快照不符') >= 0, 'wrap-replaced label');
  assert.ok(html.indexOf('window 定时器外部包装') >= 0, 'wrap-timer label');
});
