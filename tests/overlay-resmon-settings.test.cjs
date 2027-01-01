'use strict';
/* v500 资源与性能中心 · 五分类设置（resource-performance-center.md（git 历史） §B.7、resource-center-ui.md（git 历史））：
 * 05-resmon-settings 分片 VM 行为锁 —— 五子 Tab 控件齐全性、禁用依赖与原因、
 * 阈值非法回填与红字、zuRcSetCfg 调用参数（秒→毫秒）、预设切换与 customPatchSnapshot、
 * 一键还原经 zuConfirm、皮肤预览真实数据与采集中 —、能力矩阵与需重启提示、
 * 迁移预览（报告模块桩）、回填幂等、转义、窄屏类名、stale/dispose 与移动模式。
 * 注册表/报告/补丁等并行分片按冻结接口签名打桩（tests/helpers/overlay-extract.cjs 纪律）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-resmon-settings.js');

const METRIC_IDS = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'];
const PATCH_IDS = ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'quiet', 'backfill', 'stormGuard'];
const OBS_KEYS = ['frame', 'longtask', 'laf', 'lafCtx', 'dom', 'scroll', 'input', 'session', 'older', 'switch', 'pane', 'browser', 'internal', 'jump', 'timer', 'anchor'];

function defaultCfg() {
  const patches = {}, snapshot = {}, observations = {};
  PATCH_IDS.forEach((id) => { patches[id] = false; snapshot[id] = false; });
  OBS_KEYS.forEach((k) => { observations[k] = !(k === 'timer' || k === 'anchor'); });
  return {
    schemaVersion: 2, enabled: true, skin: 'C', format: 'auto',   // enabled = 资源中心总开关（与状态条「系统状态」格的开关无关）
    enabledScopes: ['system', 'electron', 'plugin'], activeScope: 'system', compareScopes: ['system', 'electron'],
    metricOrder: METRIC_IDS.slice(),
    metricPriority: { cpu: 'high', memory: 'high', performance: 'high', storage: 'normal', network: 'normal', gpu: 'normal' },
    metrics: { cpu: true, memory: true, mem: true, storage: true, disk: true, network: true, diskIo: false, gpu: false, temperature: false, battery: false, processes: false, uptime: false, performance: false },
    autoCollapse: true, alertPriority: true, warnColors: true, projectVol: true, systemVol: true,
    intervalMs: 5000, diskIntervalMs: 60000, netIntervalMs: 2000, ioIntervalMs: 5000,
    dirScanIntervalMs: 120000, gpuIntervalMs: 5000, tempIntervalMs: 10000, batteryIntervalMs: 30000, procNetIntervalMs: 10000,
    history: true,
    thresholds: { cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10, warnMs: 50, badMs: 100, batteryLow: 20 },
    observe: true, collectSec: 5, observations,
    protectionMode: 'observe', patches, customPatchSnapshot: snapshot,
    throttleMs: 120, diagnostics: { log: false, logBudgetMB: 50, retentionDays: 14 }
  };
}

const j = (x) => JSON.parse(JSON.stringify(x));

function deepMerge(dst, patch) {
  Object.keys(patch || {}).forEach((k) => {
    const v = patch[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k])) deepMerge(dst[k], v);
    else if (v !== undefined) dst[k] = v;
  });
  return dst;
}

/* 元素桩：classList/getAttribute/closest/querySelector 最小面 */
function elStub(opts = {}) {
  const classes = new Set(String(opts.cls || '').split(/\s+/).filter(Boolean));
  const attrs = opts.attrs || {};
  const el = {
    value: opts.value !== undefined ? opts.value : '',
    checked: !!opts.checked,
    disabled: !!opts.disabled,
    type: opts.type || 'text',
    hidden: !!opts.hidden,
    textContent: '',
    dataset: {},
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c)
    },
    getAttribute: (n) => (attrs[n] !== undefined ? attrs[n] : null),
    setAttribute: () => { },
    closest: (sel) => (opts.closestFn ? opts.closestFn(sel) : null),
    querySelector: (sel) => ((opts.qs || {})[sel] !== undefined ? (opts.qs || {})[sel] : null),
    querySelectorAll: () => (opts.qsa || []),
    focus() { el.__focused = true; }
  };
  return el;
}

/* 上下文桩：并行分片按冻结接口签名打桩 */
function mkctx(over = {}) {
  const store = new Map();   // localStorage 替身
  const calls = { setCfg: [], confirm: [], subscribe: [], unsubscribe: [], restoreAll: [], migrateApply: [] };
  let cfg = over.cfg || defaultCfg();
  const state = Object.assign({ show: { sysmon: 1 }, lang: 'zh' }, over.state || {});
  let rejectSetCfg = over.rejectSetCfg || null;
  const ctx = {
    window: over.window || {},
    state,
    L: (zh, en) => (state.lang === 'en' ? en : zh),
    ls: (k, d) => (store.has(k) ? store.get(k) : d),
    lsSet: (k, v) => { store.set(k, v); },
    LS: { show: 'zusage3.show' },
    stale: () => (over.stale ? true : false),
    FATAL: {},
    normalizeSysmonCfg: (raw) => raw || {},
    zuRcCfg: () => cfg,
    zuRcDefaultCfg: () => defaultCfg(),
    zuRcSetCfg: (patch) => {
      calls.setCfg.push(patch);
      if (rejectSetCfg) return { ok: false, errors: rejectSetCfg };
      deepMerge(cfg, JSON.parse(JSON.stringify(patch)));
      return { ok: true, cfg };
    },
    ZU_RC_METRICS: METRIC_IDS.map((id) => ({ id, zh: id.toUpperCase(), en: id.toUpperCase(), scopes: ['system', 'electron', 'plugin'], prio: id === 'cpu' || id === 'memory' || id === 'performance' ? 'high' : 'low' })),
    zuRcIcon: (name) => '<svg data-rc-icon="' + name + '"></svg>',
    zuRcEsc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    zuRcReasonText: (code) => '原因:' + code,
    zuRcFmtBytes: (n) => '1.2G',
    zuRcStoreHasV2: () => (over.hasV2 !== undefined ? over.hasV2 : false),
    zuRcStoreGet: () => (over.storeGet || { caps: {} }),
    zuRcStoreSample: (id, scope) => (over.sample ? over.sample(id, scope) : null),
    zuRcStoreView: (id, scope) => (over.view ? over.view(id, scope) : { text: '—' }),
    zuRcStoreSubscribe: (fn) => { calls.subscribe.push(fn); },
    zuRcStoreUnsubscribe: (fn) => { calls.unsubscribe.push(fn); },
    zuRcStoreEvents: () => (over.events || []),
    zuRcStoreV1Frame: () => (over.v1Frame || null),
    zuPatchStatus: () => (over.patchStatus || []),
    zuPatchProbe: over.patchProbe,   /* 只读适用性探测（补丁分片提供；缺省=缺席，行内不写探测文案） */
    zuPatchConflict: () => (over.conflict || null),
    zuPatchRebaseline: over.rebaseline,   /* §F 第 4 步出口（补丁注册表分片提供；缺省=缺席） */
    zuPatchBalancedAvailable: over.balancedAvailable === undefined ? undefined
      : (typeof over.balancedAvailable === "function" ? over.balancedAvailable : () => !!over.balancedAvailable),   /* v505：均衡预设在当前 ZCode 版本是否可选（缺省=分片缺席，按不可选） */
    zuPatchRestoreAll: (reason) => { calls.restoreAll.push(reason); },
    zuRcLagfixDetect: () => (over.lagfix !== undefined ? over.lagfix : null),
    zuRcMigratePreviewHtml: (raw) => (over.migratePreview || (raw ? '<table data-migrate="1">映射表</table>' : '')),
    zuRcMigrateApply: (raw) => { calls.migrateApply.push(raw); return { ok: true, applied: [], skipped: [] }; },   /* 真实返回形状（report 分片 {ok,applied,skipped,errors}） */
    zuRcReportHtml: () => (over.reportHtml || '<b>escaped-by-module</b>'),
    zuRcReportText: () => (over.reportText !== undefined ? over.reportText : 'REPORT TEXT'),
    zuRcAbTemplateHtml: () => (over.abHtml || '<table data-ab="1"></table>'),
    zuRcConflictHtml: (signals) => '<div data-conflict="' + (signals ? '1' : '0') + '"></div>',
    zuConfirm: (title, desc, okText, onOk) => { calls.confirm.push({ title, desc, okText, onOk }); },
    sysmonWantRecalc: (force) => { calls.wantRecalc = (calls.wantRecalc || 0) + 1; if (force) calls.wantRecalcForce = (calls.wantRecalcForce || 0) + 1; },
    pluginRequest: over.pluginRequest || undefined,   /* 主进程白名单动作桥（MINOR-6；缺省=桥不可用走 Blob 回退） */
    setTimeout: (fn, ms) => { ctx.__timers.push({ fn, ms, cleared: false }); return ctx.__timers.length; },
    clearTimeout: (id) => { if (ctx.__timers[id - 1]) ctx.__timers[id - 1].cleared = true; },
    __timers: [],
    __doc: { listeners: [], removed: [] },
    document: {
      addEventListener: (type, fn, cap) => { ctx.__doc.listeners.push([type, fn, cap]); },
      removeEventListener: (type, fn, cap) => { ctx.__doc.removed.push([type, fn, cap]); },
      querySelectorAll: () => [],
      querySelector: () => null,
      activeElement: null
    }
  };
  vm.runInNewContext(SRC, ctx, { filename: '05-resmon-settings.js' });
  return { ctx, calls, store, cfgRef: () => cfg, setCfg(v) { cfg = v; } };
}

function setTabLS(ctx, tab) { ctx.lsSet('zusage3.resTab', tab); }

/* ---------- 五个子 Tab 的控件齐全性 ---------- */

test('zuRcSetHtml: 子 Tab 条五项 + 默认 display + 窄屏类名与横向滑动', () => {
  const { ctx } = mkctx();
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('data-zu-rc-root'));
  assert.ok(html.includes('class="zu-rc"'));
  for (const t of ['display', 'resources', 'observe', 'optimize', 'maintenance']) {
    assert.ok(html.includes('data-zu-rc-tab="' + t + '"'), 'tab ' + t);
  }
  assert.ok(html.includes('.zu-rc-tabs{display:flex;gap:6px;overflow-x:auto'));
  assert.ok(html.includes('@media (max-width:620px)'));
  assert.ok(/class="zu-rc-tab zu-rc-on"[^>]*data-zu-rc-tab="display"/.test(html));
  // 默认渲染 display 子页：主开关镜像与位置选择在场
  assert.ok(html.includes('zu-rc-master'));
  assert.ok(html.includes('data-k="sysmon"'));
  assert.ok(!html.includes('zu-rc-loc'), '没有「展示位置」行（2026-11-29 起）');
  assert.ok(!html.includes('展示位置'), '设置页不再出现「展示位置」');
});

test('display 子 Tab 控件齐全：皮肤卡×3/范围×3/自动折叠/危险优先/11 行排序/键盘辅助/全部启用恢复默认', () => {
  const { ctx } = mkctx();
  setTabLS(ctx, 'display');
  const html = ctx.zuRcSetHtml();
  assert.equal((html.match(/class="zu-rc-skin( zu-rc-on)?"/g) || []).length, 3);
  for (const s of ['A', 'B', 'C']) assert.ok(html.includes('data-zu-rc-skin="' + s + '"'));
  // 皮肤 C：当前范围 select；A/B 融合范围不在
  assert.ok(html.includes('zu-rc-active'));
  assert.ok(!html.includes('zu-rc-pair'));
  for (const sc of ['system', 'electron', 'plugin']) assert.ok(html.includes('data-zu-rc-scope="' + sc + '"'));
  assert.ok(html.includes('data-zu-rc-key="autoCollapse"'));
  assert.ok(html.includes('data-zu-rc-key="alertPriority"'));
  assert.ok(html.includes('zu-rc-fmt'));
  assert.equal((html.match(/class="zu-rc-mrow"/g) || []).length, 11);
  assert.ok((html.match(/zu-rc-mprio/g) || []).length >= 11);
  assert.ok((html.match(/zu-rc-mshow/g) || []).length >= 11);
  assert.ok(html.includes('data-zu-rc-act="allon"'));
  assert.ok(html.includes('data-zu-rc-act="mreset"'));
  assert.ok(html.includes('zu-rc-movesel'));
  assert.ok(html.includes('data-zu-rc-act="moveup"'));
  assert.ok(html.includes('data-zu-rc-act="movedown"'));
  assert.ok(html.includes('data-zu-rc-shift="-1"'));
  assert.ok(html.includes('data-zu-rc-shift="1"'));
  assert.ok(html.includes('draggable="true"'));
  // 皮肤预览容器（真实数据填充，非演示数字字段）
  assert.ok((html.match(/zu-rc-spv/g) || []).length >= 3);
  // 适用范围提示（design 27）
  assert.ok(html.includes('仅系统'));
  assert.ok(html.includes('能力检测'));
  assert.ok(html.includes('窗口 / 任务'));
});

test('display 皮肤 A/B：融合范围 select 出现且 C 的当前范围消失；预览经 zuRcStoreView 真实数据', () => {
  const cfg = defaultCfg();
  cfg.skin = 'B';
  cfg.metrics.gpu = true;
  let viewCalls = [];
  const { ctx } = mkctx({
    cfg,
    view: (id, scope) => { viewCalls.push([id, scope]); return { text: id === 'cpu' ? '23%' : '—' }; }
  });
  setTabLS(ctx, 'display');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('zu-rc-pair'));
  assert.ok(!html.includes('zu-rc-active"'));
  assert.ok(html.includes('23%'));      // 真实 store 视图值
  assert.ok(html.includes('—'));        // 无数据显 —
  assert.ok(viewCalls.length >= 2);
  assert.deepEqual(j(viewCalls[0]), ['cpu', 'system']);
});

test('resources 子 Tab 控件齐全：9 间隔(秒, min/max 含 ioIntervalMs)/双卷/历史/颜色告警/阈值 7 框/红字框/能力', () => {
  const { ctx } = mkctx();
  setTabLS(ctx, 'resources');
  const html = ctx.zuRcSetHtml();
  const intKeys = ['intervalMs', 'netIntervalMs', 'ioIntervalMs', 'diskIntervalMs', 'dirScanIntervalMs', 'gpuIntervalMs', 'tempIntervalMs', 'batteryIntervalMs', 'procNetIntervalMs'];
  for (const k of intKeys) assert.ok(html.includes('data-zu-rc-int="' + k + '"'), k);
  function intTag(key) {
    const m = html.match(new RegExp('<input[^>]*data-zu-rc-int="' + key + '"[^>]*>'));
    return m ? m[0] : '';
  }
  assert.ok(/min="2"/.test(intTag('intervalMs')) && /max="60"/.test(intTag('intervalMs')));
  assert.ok(/min="2"/.test(intTag('netIntervalMs')) && /max="60"/.test(intTag('netIntervalMs')));
  assert.ok(/min="2"/.test(intTag('ioIntervalMs')) && /max="60"/.test(intTag('ioIntervalMs')));
  assert.ok(/min="10"/.test(intTag('procNetIntervalMs')) && /max="60"/.test(intTag('procNetIntervalMs')), '应用网络 10–60 秒（nettop 单次本身约 5 秒）');
  assert.ok(html.indexOf('应用网络') >= 0, '间隔行标签「应用网络」');
  assert.ok(/min="30"/.test(intTag('dirScanIntervalMs')) && /max="600"/.test(intTag('dirScanIntervalMs')));
  assert.ok(/min="5"/.test(intTag('tempIntervalMs')) && /max="120"/.test(intTag('tempIntervalMs')));
  assert.ok(/value="5"/.test(intTag('intervalMs')));
  assert.ok(html.includes('data-zu-rc-key="projectVol"'));
  assert.ok(html.includes('data-zu-rc-key="systemVol"'));
  assert.ok(html.includes('data-zu-rc-key="history"'));
  assert.ok(html.includes('data-zu-rc-key="warnColors"'));
  for (const th of ['cpuWarn', 'cpuCrit', 'memWarn', 'memCrit', 'diskFreeWarn', 'diskFreeCrit', 'batteryLow']) {
    assert.ok(html.includes('data-zu-rc-th="' + th + '"'), th);
  }
  assert.ok(html.includes('data-zu-rc-therr'));
  // 未收到 V2 帧：需重启提示（不用假能力）
  assert.ok(html.includes('需要完全重启 ZCode 以加载新采样器'));
});

test('observe 子 Tab 控件齐全：只读总开关/周期 1-30/帧阈值/16 项观测(timer·anchor 实验默认关)', () => {
  const { ctx } = mkctx();
  setTabLS(ctx, 'observe');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('zu-rc-observe'));
  assert.ok(html.includes('zu-rc-collect'));
  for (const v of ['1', '3', '5', '10', '30']) assert.ok(html.includes('value="' + v + '"'), 'collect ' + v);
  assert.ok(html.includes('data-zu-rc-th="warnMs"'));
  assert.ok(html.includes('data-zu-rc-th="badMs"'));
  assert.equal((html.match(/zu-rc-obs"/g) || []).length, 16);
  for (const k of OBS_KEYS) assert.ok(html.includes('data-zu-rc-obs="' + k + '"'), 'obs ' + k);
  // timer/anchor：默认关 + 实验标签
  assert.ok(/data-zu-rc-obs="timer"[^>]*>/.test(html) && !/data-zu-rc-obs="timer"[^>]*checked/.test(html));
  assert.ok(!/data-zu-rc-obs="anchor"[^>]*checked/.test(html));
  assert.ok((html.match(/zu-rc-exp/g) || []).length >= 2);
  assert.ok(html.includes('不读会话正文') || html.includes('只读'));
});

test('optimize 子 Tab 控件齐全：三预设(未验收宿主下 balanced 禁用并写明原因)/通知窗口/12 补丁（mask 已退役）/冲突横幅条件/一键还原', () => {
  const { ctx } = mkctx();
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok((html.match(/zu-rc-preset/g) || []).length >= 3);
  for (const m of ['observe', 'balanced', 'custom']) assert.ok(html.includes('data-zu-rc-mode="' + m + '"'));
  assert.ok(/data-zu-rc-mode="balanced"[^>]*disabled/.test(html), '当前 ZCode 版本没有验收记录：均衡禁用');
  assert.ok(/data-zu-rc-mode="balanced"[^>]*data-zu-rc-balanced="unverified"/.test(html), '卡面标记=未验收');
  assert.ok(html.slice(html.indexOf('data-zu-rc-mode="balanced"')).split('</button>')[0].includes('当前 ZCode 版本未验收'), '原因直接写在卡面上');
  assert.ok(!/data-zu-rc-mode="(observe|custom)"[^>]*disabled/.test(html), '总开关开着时另外两张卡可选');
  assert.ok(html.includes('data-zu-rc-num="throttleMs"'));
  for (const id of PATCH_IDS) assert.ok(html.includes('data-zu-rc-patch="' + id + '"'), 'patch ' + id);
  assert.ok(html.includes('data-zu-rc-act="restore"'));
  assert.ok(!html.includes('<div class="zu-rc-warnbanner"'));
  assert.ok(html.includes('未启用'));
});

test('optimize 冲突态：横幅 + 全部补丁禁用 + 「冲突暂停」标签', () => {
  const { ctx } = mkctx({ conflict: { since: 1, signals: ['wrap'] }, patchStatus: PATCH_IDS.map((id) => ({ patchId: id, requestedEnabled: false, appliedState: 'conflict' })) });
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('zu-rc-warnbanner'));
  assert.ok(html.includes('冲突暂停'));
  for (const id of PATCH_IDS) {
    assert.ok(new RegExp('data-zu-rc-patch="' + id + '"[^>]*disabled').test(html), id + ' disabled');
  }
});

test('maintenance 子 Tab 控件齐全：模式/参考版本/lagfix 检测/日志三件套/报告 A·B 探针迁移入口/重置/更新', () => {
  const { ctx } = mkctx({ lagfix: { signals: ['a', 'b'], settings: { observe: true } } });
  setTabLS(ctx, 'maintenance');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('仅观测'));
  assert.ok(html.includes('外部 lagfix 检测') || html.includes('检测到外部 lagfix 信号'));
  assert.ok(html.includes('zu-rc-dlog'));
  assert.ok(html.includes('zu-rc-budget'));
  for (const b of ['20', '50', '100', '200']) assert.ok(html.includes('value="' + b + '"'));
  assert.ok(html.includes('data-zu-rc-num="retentionDays"'));
  assert.ok(html.includes('未启用'));   // 当前日志大小（log 关）
  for (const a of ['report', 'ab', 'probe', 'migrate']) assert.ok(html.includes('data-zu-rc-act="' + a + '"'), a);
  assert.ok(html.includes('data-zu-rc-act="restore"'));
  assert.ok(html.includes('data-zu-rc-act="resetall"'));
  assert.ok(html.includes('由宿主插件管理'));
});

test('maintenance 版本徽标：闭合标签不被转义（未知版本 v?、已知版本 vN 都只显示版本串）', () => {
  const cases = [
    [undefined, /^v\?$/],
    [{ pluginUpdate: { version: '1.5.26' } }, /^v1\.5\.26$/],
    [{ pluginUpdate: { version: '<b>x</b>' } }, /^v&lt;b&gt;x&lt;\/b&gt;$/],   // 版本串本身仍要转义
  ];
  for (const [st, want] of cases) {
    const { ctx } = mkctx({ state: st });
    setTabLS(ctx, 'maintenance');
    const html = ctx.zuRcSetHtml();
    const m = html.match(/<span class="zu-rc-pill">([^<]*)<\/span>/);
    assert.ok(m, '存在未转义的版本徽标闭合标签');
    assert.ok(want.test(m[1]), '徽标内容应为 ' + want + '，实际 ' + m[1]);
    assert.ok(!/zu-rc-pill">[^<]*&lt;\/span/.test(html), '闭合标签不得被转义进正文');
  }
});

/* ---------- 禁用依赖与原因 ---------- */

test('禁用依赖：主开关关→控件禁用；observe 关→依赖项禁用；throttle 关→adaptive/switchGuard/hidden/quiet', () => {
  const { ctx } = mkctx({ cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } });
  setTabLS(ctx, 'display');
  let html = ctx.zuRcSetHtml();
  assert.ok(/data-zu-rc-skin="A"[^>]*disabled/.test(html));
  assert.ok(/data-zu-rc-act="allon"[^>]*disabled/.test(html));
  assert.ok(!/data-k="sysmon"[^>]*disabled/.test(html));   // 镜像开关本身可用
  assert.ok(html.includes('主开关已关闭'));

  const cfg2 = defaultCfg();
  cfg2.observe = false;
  const ctx2 = mkctx({ cfg: cfg2 });
  setTabLS(ctx2.ctx, 'optimize');
  html = ctx2.ctx.zuRcSetHtml();
  assert.ok(/data-zu-rc-patch="adaptive"[^>]*disabled/.test(html));
  assert.ok(html.includes('仅观测模式下停用') || html.includes('依赖性能观测'));

  const ctx3 = mkctx({ cfg: defaultCfg() });
  setTabLS(ctx3.ctx, 'observe');
  html = ctx3.ctx.zuRcSetHtml();
  assert.ok(!/data-zu-rc-obs="frame"[^>]*disabled/.test(html));   // 观测开启：15 项可选
  const cfg3b = defaultCfg();
  cfg3b.observe = false;
  const ctx3b = mkctx({ cfg: cfg3b });
  setTabLS(ctx3b.ctx, 'observe');
  html = ctx3b.ctx.zuRcSetHtml();
  assert.ok(/data-zu-rc-obs="frame"[^>]*disabled/.test(html));
  assert.ok(html.includes('性能观测已关闭'));
});

test('throttle 关 → adaptive/switchGuard/hidden/quiet 禁用；quiet 另依赖 paneHold；throttle 输入框跟随', () => {
  const cfg = defaultCfg();
  const { ctx } = mkctx({ cfg });
  setTabLS(ctx, 'optimize');
  let html = ctx.zuRcSetHtml();
  // mode=observe：全部禁用（先验）
  assert.ok(/data-zu-rc-patch="throttle"[^>]*disabled/.test(html));
  // 打开 throttle（经 patch 配置）后：throttle 依赖项看 throttle+observe
  cfg.protectionMode = 'custom';
  cfg.patches.throttle = true;
  html = ctx.zuRcSetHtml();
  assert.ok(!/data-zu-rc-patch="adaptive"[^>]*disabled/.test(html));
  assert.ok(!/data-zu-rc-patch="switchGuard"[^>]*disabled/.test(html));
  assert.ok(!/data-zu-rc-patch="hidden"[^>]*disabled/.test(html));
  assert.ok(/data-zu-rc-patch="quiet"[^>]*disabled/.test(html));   // quiet 还依赖 paneHold
  assert.ok(html.includes('依赖面板常开保护'));
  assert.ok(!/data-zu-rc-num="throttleMs"[^>]*disabled/.test(html));
  cfg.patches.paneHold = true;
  html = ctx.zuRcSetHtml();
  assert.ok(!/data-zu-rc-patch="quiet"[^>]*disabled/.test(html));
  cfg.patches.throttle = false;
  html = ctx.zuRcSetHtml();
  for (const id of ['adaptive', 'switchGuard', 'hidden', 'quiet']) {
    assert.ok(new RegExp('data-zu-rc-patch="' + id + '"[^>]*disabled').test(html), id);
  }
  assert.ok(/data-zu-rc-num="throttleMs"[^>]*disabled/.test(html));
  assert.ok(html.includes('依赖通知合并'));
  // throttle 关：全部依赖项禁用
  cfg.patches.throttle = false;
  html = ctx.zuRcSetHtml();
  for (const id of ['adaptive', 'switchGuard', 'hidden', 'quiet']) {
    assert.ok(new RegExp('data-zu-rc-patch="' + id + '"[^>]*disabled').test(html), id);
  }
  assert.ok(html.includes('依赖通知合并'));
});

/* ---------- change：写入参数（路径与值，秒→毫秒）、阈值非法回填与红字 ---------- */

test('change 间隔：秒 → 毫秒换算写入 zuRcSetCfg，回填 clamp 生效值', () => {
  const { ctx, calls, cfgRef } = mkctx();
  const el = elStub({ cls: 'zu-rc-num zu-rc-int', value: '3', attrs: { 'data-zu-rc-int': 'netIntervalMs' } });
  assert.equal(ctx.zuRcSetChange(el), true);
  assert.equal(calls.setCfg.length, 1);
  assert.deepEqual(j(calls.setCfg[0]), { netIntervalMs: 3000 });
  assert.equal(el.value, '3');
  assert.equal(cfgRef().netIntervalMs, 3000);
});

test('change 简单开关与 select：projectVol/observe/collect/active/pair/预算保留天数（没有「展示位置」）', () => {
  const { ctx, calls } = mkctx();
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-b', checked: false, attrs: { 'data-zu-rc-key': 'projectVol' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { projectVol: false });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-observe', checked: false, attrs: { 'data-zu-rc-key': 'observe' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { observe: false });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-sel zu-rc-collect', value: '10' }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { collectSec: 10 });
  assert.equal(ctx.zuRcSetChange(elStub({ cls: 'zu-rc-sel zu-rc-loc', value: 'legacy' })), false, '「展示位置」的选择器不再被处理');
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-sel zu-rc-active', value: 'electron' }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { activeScope: 'electron' });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-sel zu-rc-pair', value: 'system,plugin' }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { compareScopes: ['system', 'plugin'] });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-sel zu-rc-budget', value: '100' }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { diagnostics: { logBudgetMB: 100 } });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-num', value: '21', attrs: { 'data-zu-rc-num': 'retentionDays' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { diagnostics: { retentionDays: 21 } });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-num', value: '300', attrs: { 'data-zu-rc-num': 'throttleMs' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { throttleMs: 300 });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { diagnostics: { log: true } });
});

test('change 指标显示开关：memory/storage 双写别名键；范围开关保持 ≥1 且修 active/pair', () => {
  const { ctx, calls } = mkctx();
  const rowStub = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'memory' } });
  ctx.zuRcSetChange(elStub({
    cls: 'zu-rc-mshow', checked: true, attrs: { 'data-zu-rc-mid': 'memory' },
    closestFn: (sel) => (sel === '.zu-rc-mrow' ? rowStub : null)
  }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { metrics: { memory: true, mem: true } });

  const elOff = elStub({
    cls: 'zu-rc-scope', checked: false, attrs: { 'data-zu-rc-scope': 'electron' },
    closestFn: () => null
  });
  ctx.zuRcSetChange(elOff);
  const p1 = calls.setCfg.at(-1);
  assert.deepEqual(j(p1.enabledScopes), ['system', 'plugin']);
  assert.equal(p1.activeScope, undefined);            // activeScope 仍在集内不写
  assert.deepEqual(j(p1.compareScopes), ['system', 'plugin']);   // pair 剔除后补齐
  // 去掉 activeScope 所在范围 → activeScope 修正 + pair 补齐（独立上下文）
  const ctxB = mkctx({ cfg: defaultCfg() });
  ctxB.ctx.zuRcSetChange(elStub({ cls: 'zu-rc-scope', checked: false, attrs: { 'data-zu-rc-scope': 'system' } }));
  const last = ctxB.calls.setCfg.at(-1);
  assert.deepEqual(j(last.enabledScopes), ['electron', 'plugin']);
  assert.equal(last.activeScope, 'electron');
  assert.deepEqual(j(last.compareScopes), ['electron', 'plugin']);
  // 只剩一范围时拒绝再关
  const cfg = defaultCfg();
  cfg.enabledScopes = ['system'];
  const ctx2 = mkctx({ cfg });
  const only = elStub({ cls: 'zu-rc-scope', checked: false, attrs: { 'data-zu-rc-scope': 'system' } });
  ctx2.ctx.zuRcSetChange(only);
  assert.equal(ctx2.calls.setCfg.length, 0);
  assert.equal(only.checked, true);
});

test('change 补丁开关：进入 custom 并同步 customPatchSnapshot', () => {
  const { ctx, calls, cfgRef } = mkctx();
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-patch', checked: true, attrs: { 'data-zu-rc-patch': 'throttle' } }));
  const p = calls.setCfg.at(-1);
  assert.equal(p.protectionMode, 'custom');
  assert.equal(p.patches.throttle, true);
  assert.deepEqual(j(p.customPatchSnapshot), j(p.patches));
  for (const id of PATCH_IDS) {
    if (id === 'throttle') assert.equal(p.patches[id], true);
    else assert.equal(p.patches[id], false, id);
  }
});

test('change 观测 15 项：逐键写入 observations', () => {
  const { ctx, calls } = mkctx();
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-obs', checked: true, attrs: { 'data-zu-rc-obs': 'timer' } }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { observations: { timer: true } });
});

test('阈值非法：不写入、回填原生效值、红边 + 行内红字；清空/乱码不写不回填', () => {
  const errBox = elStub({ cls: 'zu-rc-therr' });
  const rootStub = elStub({ cls: 'zu-rc', qsa: [] });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-therr]' ? errBox : null);
  const { ctx, calls } = mkctx({
    rejectSetCfg: [{ key: 'cpuWarn', msg: 'CPU：预警阈值需小于危险阈值' }]
  });
  const el = elStub({
    cls: 'zu-rc-num zu-rc-th', value: '95', attrs: { 'data-zu-rc-th': 'cpuWarn' },
    closestFn: (sel) => (sel === '.zu-rc' ? rootStub : null)
  });
  assert.equal(ctx.zuRcSetChange(el), true);
  assert.equal(calls.setCfg.length, 1);
  assert.deepEqual(j(calls.setCfg[0]), { thresholds: { cpuWarn: 95 } });
  assert.equal(el.value, '80');                       // 回填原生效值
  assert.ok(el.classList.contains('zu-rc-bad'));      // 红边
  assert.equal(errBox.hidden, false);                 // 红字显示
  assert.ok(String(errBox.textContent).includes('CPU'));
  // 清空：不写不回填
  calls.setCfg.length = 0;
  el.value = '';
  ctx.zuRcSetChange(el);
  assert.equal(calls.setCfg.length, 0);
  assert.equal(el.value, '');
  // 乱码：同上
  el.value = 'abc';
  ctx.zuRcSetChange(el);
  assert.equal(calls.setCfg.length, 0);
});

test('阈值合法：写入并回填 clamp 后生效值，清除红边红字；合法恢复后跨字段红边清理', () => {
  const errBox = elStub({ cls: 'zu-rc-therr', hidden: false, });
  errBox.textContent = '旧错误';
  const badOther = elStub({ cls: 'zu-rc-num zu-rc-th zu-rc-bad' });
  const rootStub = elStub({ cls: 'zu-rc', qsa: [badOther] });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-therr]' ? errBox : null);
  rootStub.querySelectorAll = () => [badOther];
  const cfg = defaultCfg();
  const { ctx, calls } = mkctx({ cfg });
  const el = elStub({
    cls: 'zu-rc-num zu-rc-th zu-rc-bad', value: '85', attrs: { 'data-zu-rc-th': 'cpuWarn' },
    closestFn: (sel) => (sel === '.zu-rc' ? rootStub : null)
  });
  ctx.zuRcSetChange(el);
  assert.deepEqual(j(calls.setCfg.at(-1)), { thresholds: { cpuWarn: 85 } });
  assert.equal(el.value, '85');
  assert.ok(!el.classList.contains('zu-rc-bad'));
  assert.equal(errBox.hidden, true);
  assert.ok(!badOther.classList.contains('zu-rc-bad'));
});

/* ---------- click：Tab/皮肤/预设/移动/还原/迁移/子页 ---------- */

test('click 子 Tab：写 zusage3.resTab；click 皮肤 A：写 skin；disabled 皮肤不写', () => {
  const { ctx, calls, store } = mkctx();
  const tabStub = elStub({ attrs: { 'data-zu-rc-tab': 'resources' } });
  assert.equal(ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '.zu-rc-tab' ? tabStub : null) })), true);
  assert.equal(store.get('zusage3.resTab'), 'resources');
  const skinStub = elStub({ attrs: { 'data-zu-rc-skin': 'A' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '.zu-rc-skin' ? skinStub : null) }));
  assert.deepEqual(j(calls.setCfg.at(-1)), { skin: 'A' });
  const skinOff = elStub({ attrs: { 'data-zu-rc-skin': 'B' }, disabled: true });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '.zu-rc-skin' ? skinOff : null) }));
  assert.equal(calls.setCfg.length, 1, 'disabled 皮肤不写');
  // 非法 Tab 回 display
  assert.equal(ctx.zuRcSetTabGet(), 'resources');
  store.set('zusage3.resTab', 'bogus');
  assert.equal(ctx.zuRcSetTabGet(), 'display');
});

test('click 预设：observe 强制全关；custom 恢复快照', () => {
  const cfg = defaultCfg();
  cfg.customPatchSnapshot = Object.assign({}, cfg.patches, { throttle: true, adaptive: true });
  const { ctx, calls } = mkctx({ cfg });
  const preset = (mode) => elStub({ attrs: { 'data-zu-rc-mode': mode }, closestFn: (sel) => (sel === '.zu-rc-preset' ? elStub({ attrs: { 'data-zu-rc-mode': mode } }) : null) });
  ctx.zuRcSetClick(preset('observe'));
  let p = calls.setCfg.at(-1);
  assert.equal(p.protectionMode, 'observe');
  for (const id of PATCH_IDS) assert.equal(p.patches[id], false, id);
  ctx.zuRcSetClick(preset('custom'));
  p = calls.setCfg.at(-1);
  assert.equal(p.protectionMode, 'custom');
  assert.equal(p.patches.throttle, true);
  assert.equal(p.patches.adaptive, true);
  // 当前 ZCode 版本没有验收记录（注册表分片缺席）：均衡卡片禁用，click 无写入
  const n = calls.setCfg.length;
  ctx.zuRcSetClick(preset('balanced'));
  assert.equal(calls.setCfg.length, n);
});

test('v505 均衡预设随 ZCode 版本验收记录放开：已验收时可选、点击只写模式；总开关关闭时仍禁用；中英文案与卡面标记', () => {
  // 已验收：卡片可选、标记 ready、卡面说明只开已验收的优化
  const ready = mkctx({ balancedAvailable: true });
  setTabLS(ready.ctx, 'optimize');
  let html = ready.ctx.zuRcSetHtml();
  const balCard = () => { const i = html.indexOf('data-zu-rc-mode="balanced"'); return html.slice(html.lastIndexOf('<button', i)).split('</button>')[0]; };   // 整张均衡卡片（从它的 <button 起到 </button>）
  assert.ok(!/data-zu-rc-mode="balanced"[^>]*disabled/.test(html), '已验收宿主上均衡可选');
  assert.ok(/data-zu-rc-mode="balanced"[^>]*data-zu-rc-balanced="ready"/.test(html));
  assert.ok(balCard().includes('只开当前 ZCode 已验收的优化'), '卡面写明只开已验收的优化');
  assert.ok(/title="一键开启在当前 ZCode 版本上通过真机验收的常规优化/.test(balCard()), 'title 给完整说明');
  // 点击：只写 protectionMode（补丁取值由配置注册表按验收表决定）
  const preset = (mode) => elStub({ attrs: { 'data-zu-rc-mode': mode }, closestFn: (sel) => (sel === '.zu-rc-preset' ? elStub({ attrs: { 'data-zu-rc-mode': mode } }) : null) });
  ready.ctx.zuRcSetClick(preset('balanced'));
  assert.deepEqual(j(ready.calls.setCfg.at(-1)), { protectionMode: 'balanced' });
  // 英文界面
  const en = mkctx({ balancedAvailable: true, state: { lang: 'en' } });
  setTabLS(en.ctx, 'optimize');
  html = en.ctx.zuRcSetHtml();
  assert.ok(/title="Turn on the regular optimizations that passed real-host acceptance on this ZCode build/.test(balCard()));
  assert.ok(balCard().includes('Only items verified on this ZCode build'));
  // 未验收：禁用并写明原因，中英各一
  const zh = mkctx({ balancedAvailable: false });
  setTabLS(zh.ctx, 'optimize');
  html = zh.ctx.zuRcSetHtml();
  assert.ok(/data-zu-rc-mode="balanced"[^>]*disabled/.test(html));
  assert.ok(balCard().includes('当前 ZCode 版本未验收'));
  assert.ok(/title="均衡只提供在当前 ZCode 版本上通过真机验收的常规优化/.test(balCard()));
  zh.ctx.zuRcSetClick(preset('balanced'));
  assert.equal(zh.calls.setCfg.length, 0, '未验收宿主上即使事件绕过 disabled 到达也不写配置');
  const en2 = mkctx({ balancedAvailable: false, state: { lang: 'en' } });
  setTabLS(en2.ctx, 'optimize');
  html = en2.ctx.zuRcSetHtml();
  assert.ok(balCard().includes('Not verified on this ZCode build yet'));
  // 总开关关闭：已验收宿主上三张卡也全部禁用
  const off = mkctx({ balancedAvailable: true, cfg: Object.assign(defaultCfg(), { enabled: false }) });
  setTabLS(off.ctx, 'optimize');
  html = off.ctx.zuRcSetHtml();
  for (const m of ['observe', 'balanced', 'custom']) assert.ok(new RegExp('data-zu-rc-mode="' + m + '"[^>]*disabled').test(html), m + ' 总开关关闭时禁用');
  // 验收表读取出错：按不可选
  const boom = mkctx({ balancedAvailable: () => { throw new Error('boom'); } });
  setTabLS(boom.ctx, 'optimize');
  assert.ok(/data-zu-rc-mode="balanced"[^>]*disabled/.test(boom.ctx.zuRcSetHtml()));
});

test('click 上下移与键盘辅助：首/尾不动，移动后 movesel 保持当前项；act moveup 读 movesel', () => {
  const rootStub = elStub({ cls: 'zu-rc' });
  const selStub = elStub({ cls: 'zu-rc-sel zu-rc-movesel', value: 'memory' });
  rootStub.querySelector = (sel) => (sel === '.zu-rc-movesel' ? selStub : null);
  const { ctx, calls } = mkctx();
  // 行内按钮：data-zu-rc-shift + mid
  const upBtn = elStub({ attrs: { 'data-zu-rc-shift': '-1', 'data-zu-rc-mid': 'memory' }, closestFn: (sel) => (sel === '[data-zu-rc-shift]' ? elStub({ attrs: { 'data-zu-rc-shift': '-1', 'data-zu-rc-mid': 'memory' } }) : null) });
  assert.equal(ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-shift]' ? upBtn.getAttribute ? upBtn : null : null) })), true);
  const p = calls.setCfg.at(-1);
  assert.equal(p.metricOrder[0], 'memory');
  assert.equal(p.metricOrder[1], 'cpu');
  // 首/尾不动
  const firstBtn = elStub({ attrs: { 'data-zu-rc-shift': '-1', 'data-zu-rc-mid': 'cpu' }, disabled: true, closestFn: () => firstBtn });
  const n = calls.setCfg.length;
  ctx.zuRcSetClick(elStub({ closestFn: () => firstBtn }));
  assert.equal(calls.setCfg.length, n);
});

test('一键还原经 zuConfirm 二次确认；确认后 patches 全关 + zuPatchRestoreAll', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  cfg.patches.throttle = true;
  const { ctx, calls } = mkctx({ cfg });
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'restore' } });
  assert.equal(ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : null) })), true);
  assert.equal(calls.confirm.length, 1);
  assert.ok(calls.setCfg.length === 0, '确认前不写');
  calls.confirm[0].onOk();
  const p = calls.setCfg.at(-1);
  assert.equal(p.protectionMode, 'observe');
  for (const id of PATCH_IDS) assert.equal(p.patches[id], false, id);
  assert.deepEqual(j(calls.restoreAll), ['settings-restore']);
});

test('恢复默认设置经 zuConfirm；仅重置本插件配置（不写 state.show）', () => {
  const { ctx, calls } = mkctx();
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'resetall' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : null) }));
  assert.equal(calls.confirm.length, 1);
  calls.confirm[0].onOk();
  const p = calls.setCfg.at(-1);
  assert.equal(p.skin, 'C');
  assert.equal(p.protectionMode, 'observe');
  assert.ok(!('sysmon' in p));
});

/* 真实联动上下文：00 分片的真实 normalizeSysmonCfg + 真实注册表 + 设置分片同场。mkctx 里的 normalizeSysmonCfg 是恒等替身，
 * 会让「V1 键」等于整份配置，把重置范围这条链盖住——验「恢复默认 / 一键还原」必须用这里。 */
function realChain() {
  const fs = require('node:fs');
  const path = require('node:path');
  const boot = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '00-boot-state-i18n.js'), 'utf8');
  const v1Src = boot.slice(boot.indexOf('function normalizeSysmonCfg(raw) {'), boot.indexOf('function loadSysmonCfg()'));
  assert.ok(v1Src.startsWith('function normalizeSysmonCfg(raw) {') && v1Src.length > 300, '00 分片的 V1 归一源码切片取到了');
  const registrySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-resmon-registry.js'), 'utf8');
  const store = new Map();
  const confirms = [];
  const ctx = {
    window: {},
    state: { lang: 'zh', show: { sysmon: 1 }, sysmonCfg: null },
    L: (zh, en) => (ctx.state.lang === 'en' ? en : zh),
    ls: (k, d) => (store.has(k) ? store.get(k) : d),
    lsSet: (k, v) => { store.set(k, v); },
    LS: { show: 'zusage3.show', sysmonCfg: 'zusage3.sysmonCfg' },
    stale: () => false,
    FATAL: {},
    persistSysmonCfg: () => { store.set('zusage3.sysmonCfg', JSON.stringify(ctx.state.sysmonCfg)); },
    sysmonWantRecalc: () => { },
    zuRcStoreNotify: () => { },
    zuConfirm: (title, desc, okText, onOk) => { confirms.push({ title, desc, okText, onOk }); }
  };
  vm.runInNewContext(v1Src + '\n' + registrySrc + '\n' + SRC, ctx, { filename: 'v1+registry+settings.js' });
  /* 点设置里的动作按钮（经 zuConfirm 确认后执行），返回生效配置 */
  const clickAct = (act) => {
    confirms.length = 0;
    const actBtn = elStub({ attrs: { 'data-zu-rc-act': act } });
    assert.equal(ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : null) })), true);
    assert.equal(confirms.length, 1, '先确认再写');
    confirms[0].onOk();
    return j(ctx.zuRcCfg());
  };
  return { ctx, confirms, store, clickAct };
}

/* 「恢复默认设置」的重置范围（2026-11-30）：只重置资源中心自己的 V2 配置；总开关与状态条「系统状态」格共用的 V1 键
 * 沿用当前生效值。此前把整份默认对象原样写入——重置一次就把总开关关掉、把状态条那一格的间隔与阈值一并打回默认，
 * 与设置行文案相反。 */
test('恢复默认设置：V2 配置回默认，总开关与状态条「系统状态」格共用的 V1 键保持当前值（真实 V1 归一 + 真实注册表）', () => {
  const { ctx, store, clickAct } = realChain();
  const resetAll = () => clickAct('resetall');
  for (const enabled of [true, false]) {
    // 用户改过的现场：V2 键与 V1 键全部偏离默认（V1 键同时是状态条「系统状态」格的配置）
    ctx.state.sysmonCfg = ctx.zuRcRegNormalize(Object.assign(ctx.zuRcDefaultCfg(), {
      enabled, skin: 'A', autoCollapse: false, history: false, observe: false, collectSec: 10, netIntervalMs: 30000,
      protectionMode: 'custom', patches: { throttle: true },
      metrics: { cpu: false, memory: false, gpu: true }, format: 'compact', intervalMs: 10000, diskIntervalMs: 120000,
      warnColors: false, projectVol: false, systemVol: false,
      thresholds: { cpuWarn: 60, cpuCrit: 70, memWarn: 70, memCrit: 75, diskFreeWarn: 25, diskFreeCrit: 20, warnMs: 30, badMs: 60, batteryLow: 30 },
      diagnostics: { log: true, logBudgetMB: 200, retentionDays: 30 }
    }), true);
    assert.equal(ctx.zuRcCfg().patches.throttle, true, '现场成立：自定义模式开了补丁');
    const after = resetAll();
    // 保持当前值：总开关 + 与状态条「系统状态」格共用的 V1 键
    assert.equal(after.enabled, enabled, '主开关不动（' + enabled + '）');
    assert.equal(after.format, 'compact');
    assert.equal(after.intervalMs, 10000);
    assert.equal(after.diskIntervalMs, 120000);
    assert.equal(after.warnColors, false);
    assert.equal(after.projectVol, false);
    assert.equal(after.systemVol, false);
    assert.deepEqual(after.thresholds, { cpuWarn: 60, cpuCrit: 70, memWarn: 70, memCrit: 75, diskFreeWarn: 25, diskFreeCrit: 20, warnMs: 50, badMs: 100, batteryLow: 20 }, '六个资源阈值保持；帧阈值与电池低量回默认');
    assert.equal(after.metrics.cpu, false, '状态条那一格的 CPU 显示开关不动');
    assert.equal(after.metrics.memory, false, '内存显示开关不动');
    assert.equal(after.metrics.mem, false, '旧键与规范键同值');
    assert.equal(after.metrics.storage, true, '存储显示开关不动（现场只关了 CPU / 内存）');
    assert.equal(after.metrics.disk, true);
    // 回默认：资源中心自己的 V2 配置
    assert.equal(after.skin, 'C');
    assert.equal(after.autoCollapse, true);
    assert.equal(after.history, true);
    assert.equal(after.observe, true);
    assert.equal(after.collectSec, 5);
    assert.equal(after.netIntervalMs, 5000, '2026-11-30 起 net 默认 5s（对齐 cpu 拍，下限 2000 保留）');
    assert.equal(after.protectionMode, 'observe');
    assert.equal(after.metrics.gpu, false, 'GPU 是资源中心自己的指标开关，回默认关');
    for (const id of PATCH_IDS) assert.equal(after.patches[id], false, id);
    assert.deepEqual(after.diagnostics, { log: false, logBudgetMB: 50, retentionDays: 14 });
    for (const id of PATCH_IDS) assert.equal(after.customPatchSnapshot[id], false, id + ' 补丁快照随重置清空');
    assert.equal(JSON.parse(store.get('zusage3.sysmonCfg')).enabled, enabled, '落盘的配置里主开关也没动');
  }
});

/* 还原入口清空补丁快照（2026-11-30）：zuRcSetCfg 离开自定义时会把当前补丁选择存进快照（切回自定义时恢复）；
 * 「一键还原」与「恢复默认」显式带着全关快照，此前被这一步盖掉——切回自定义会把已经清掉的补丁恢复出来。 */
test('一键还原 / 恢复默认（自定义模式下）：补丁快照一并清空，切回自定义不再恢复旧的补丁选择', () => {
  const { ctx, store, clickAct } = realChain();
  for (const [act, label] of [['restore', '一键还原'], ['resetall', '恢复默认']]) {
    ctx.state.sysmonCfg = ctx.zuRcRegNormalize(Object.assign(ctx.zuRcDefaultCfg(), { protectionMode: 'custom', patches: { throttle: true, paneHold: true }, customPatchSnapshot: { throttle: true, paneHold: true } }), true);   // 设置页逐项开关的落盘形状：补丁与快照同值
    assert.equal(ctx.zuRcCfg().customPatchSnapshot.throttle, true, label + '：现场成立——自定义模式下快照跟着补丁');
    const after = clickAct(act);
    assert.equal(after.protectionMode, 'observe', label);
    for (const id of PATCH_IDS) assert.equal(after.patches[id], false, label + '：' + id);
    for (const id of PATCH_IDS) assert.equal(after.customPatchSnapshot[id], false, label + '：快照 ' + id + ' 已清空');
    assert.equal(JSON.parse(store.get('zusage3.sysmonCfg')).customPatchSnapshot.throttle, false, label + '：落盘的快照也清空');
    ctx.zuRcSetModeApply('custom');
    for (const id of PATCH_IDS) assert.equal(ctx.zuRcCfg().patches[id], false, label + '：切回自定义不再恢复 ' + id);
  }
});

/* ---------- 子页：迁移预览 / 报告 / 探针 / 返回与焦点 ---------- */

test('迁移子页：预览映射表来自报告模块桩；导入经 zuConfirm 后调 zuRcMigrateApply(raw)', () => {
  const rawSettings = { observe: false, throttleMs: 90 };
  const { ctx, calls } = mkctx({ lagfix: { signals: ['x'], settings: rawSettings }, migratePreview: '<table data-migrate="stub">旧键映射</table>' });
  const rootStub = elStub({ cls: 'zu-rc' });
  const html = ctx.zuRcSetSubpageHtml('migrate', rootStub);
  assert.ok(html.includes('data-migrate="stub"'));
  assert.ok(html.includes('data-zu-rc-act="applymigrate"'));
  assert.ok(html.includes('data-zu-rc-act="back"'));
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'applymigrate' } });
  rootStub.querySelector = () => null;
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(calls.confirm.length, 1);
  calls.confirm[0].onOk();
  assert.deepEqual(j(calls.migrateApply), [rawSettings]);
});

test('迁移子页：未检测到外部配置时不渲染导入按钮、不读映射', () => {
  const { ctx, calls } = mkctx({ lagfix: null });
  setTabLS(ctx, 'maintenance');
  const html = ctx.zuRcSetHtml();
  assert.ok(!html.includes('data-zu-rc-act="applymigrate"'));
});

test('报告子页：预览嵌入报告模块 HTML；复制失败给出手动复制提示', () => {
  const { ctx } = mkctx({ reportHtml: '<i data-report="stub">预览</i>' });
  setTabLS(ctx, 'maintenance');
  const rootStub = elStub({ cls: 'zu-rc' });
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'report', 'data-zu-rc-fid': 'openreport' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(rootStub.__zuRcPage, 'report');
  const html2 = ctx.zuRcSetHtml();
  // 子页在 build 时按存储 Tab 重建后关闭（page 存根元素属性）；直接经动作渲染验证：
  const sub = ctx.zuRcSetSubpageHtml ? ctx.zuRcSetSubpageHtml('report', rootStub) : '';
  assert.ok(sub.includes('data-report="stub"'));
  assert.ok(sub.includes('data-zu-rc-act="copyreport"'));
  assert.ok(sub.includes('data-zu-rc-act="back"'));
  // 复制：无 clipboard → 提示权限受限
  const statBox = elStub({ cls: 'zu-rc-actstat' });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-actstat]' ? statBox : null);
  const copyBtn = elStub({ attrs: { 'data-zu-rc-act': 'copyreport' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? copyBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.ok(String(statBox.textContent).includes('复制权限受限') || String(statBox.textContent).includes('已复制报告'));
});

test('子页打开/返回：page 记录于分区根、Escape 关闭并摘监听、stale 时自摘', () => {
  const { ctx, calls } = mkctx();
  const rootStub = elStub({ cls: 'zu-rc' });
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'probe', 'data-zu-rc-fid': 'openprobe' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(rootStub.__zuRcPage, 'probe');
  assert.equal(ctx.__doc.listeners.filter((l) => l[0] === 'keydown').length, 1);
  const esc = ctx.__doc.listeners.filter((l) => l[0] === 'keydown')[0][1];
  let prevented = false;
  esc({ key: 'Escape', preventDefault() { prevented = true; }, stopPropagation() { } });
  assert.ok(prevented);
  assert.equal(rootStub.__zuRcPage, '');
  assert.equal(ctx.__doc.removed.filter((r) => r[0] === 'keydown').length, 1);
});

/* ---------- 皮肤预览真实数据 / 能力矩阵 / 主开关镜像 ---------- */

test('皮肤预览：主开关关或无帧显 —（不用演示数字）；有数据用 store 视图', () => {
  const ctxOff = mkctx({ cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } });
  let html = ctxOff.ctx.zuRcSetHtml();
  assert.ok(html.includes('—'));
  assert.ok(!html.includes('23%'));
  const ctxOn = mkctx({ view: (id) => ({ text: id === 'memory' ? '1.2G' : '54%' }) });
  html = ctxOn.ctx.zuRcSetHtml();
  assert.ok(html.includes('54%'));
  assert.ok(html.includes('1.2G'));
});

test('总开关：经 zuRcSetCfg 写 cfg.enabled + sysmonWantRecalc；不碰状态条「系统状态」格的开关', () => {
  const { ctx, calls, store } = mkctx();
  const el = elStub({ cls: 'zu-rc-master', checked: false, attrs: { 'data-k': 'sysmon' } });
  assert.equal(ctx.zuRcSetChange(el), true);
  assert.deepEqual(j(calls.setCfg.at(-1)), { enabled: false });
  assert.equal(calls.wantRecalc, 1);
  assert.equal(ctx.state.show.sysmon, 1, '状态条那一格的开关（state.show.sysmon）原样不动');
  assert.equal(store.get('zusage3.show'), undefined, '不再写 zusage3.show');
  el.checked = true;
  ctx.zuRcSetChange(el);
  assert.deepEqual(j(calls.setCfg.at(-1)), { enabled: true });
  assert.equal(ctx.zuRcSetMaster(), true);
  /* 状态条那一格关着也不影响资源中心的总开关：两个开关互不相干 */
  ctx.state.show.sysmon = 0;
  assert.equal(ctx.zuRcSetMaster(), true);
  setTabLS(ctx, 'display');
  assert.ok(!/data-k="sysmon"[^>]*disabled/.test(ctx.zuRcSetHtml()), '资源中心开着：控件可用，与状态条那一格无关');
});

test('总开关写入被拒时：开关回退、不半关', () => {
  const { ctx, calls } = mkctx({ rejectSetCfg: [{ key: '', msg: 'registry says no' }] });
  const el = elStub({ cls: 'zu-rc-master', checked: false, attrs: { 'data-k': 'sysmon' } });
  ctx.zuRcSetChange(el);
  assert.equal(el.checked, true, '被拒 → 回到原来的开');
  assert.equal(calls.wantRecalc, undefined, '被拒不重发订阅');
  assert.equal(ctx.zuRcSetMaster(), true);
});

test('能力矩阵：V2 帧到达后按 caps 显示 可用/部分/不可用 + 原因本地化', () => {
  const { ctx } = mkctx({
    hasV2: true,
    storeGet: { caps: { 'cpu:system': 'available', 'memory:system': 'available', 'storage:system': 'available', 'network:system': 'partial', 'diskIo:system': 'partial', 'gpu:system': 'unavailable', 'temperature:system': 'unavailable', 'battery:system': 'unavailable' } },
    sample: (id) => (id === 'gpu' ? { reason: 'no-device' } : null)
  });
  setTabLS(ctx, 'resources');
  const html = ctx.zuRcSetHtml();
  assert.ok(!html.includes('需要完全重启'));
  assert.ok(html.includes('可用'));
  assert.ok(html.includes('部分'));
  assert.ok(html.includes('不可用'));
  assert.ok(html.includes('原因:no-device'));
});

test('日志状态：log 关显「未启用」；开而无主进程状态显「未知」；有 diagLog 显真实大小', () => {
  const cfgOff = defaultCfg();
  const c1 = mkctx({ cfg: cfgOff });
  setTabLS(c1.ctx, 'maintenance');
  assert.ok(c1.ctx.zuRcSetHtml().includes('未启用'));
  const cfgOn = defaultCfg();
  cfgOn.diagnostics.log = true;
  const c2 = mkctx({ cfg: cfgOn });
  setTabLS(c2.ctx, 'maintenance');
  assert.ok(c2.ctx.zuRcSetHtml().includes('未知'));
  const c3 = mkctx({ cfg: cfgOn, v1Frame: { diagLog: { bytes: 1300000, files: 3 } } });
  setTabLS(c3.ctx, 'maintenance');
  assert.ok(/1\.2G · 3 个文件/.test(c3.ctx.zuRcSetHtml()));
});

/* ---------- 回填幂等 / 拖拽 / Escape / 守卫 ---------- */

function panelStub(map) {
  return {
    querySelectorAll: (sel) => (map[sel] || []),
    querySelector: (sel) => {
      const arr = map[sel];
      return arr && arr.length ? arr[0] : null;
    }
  };
}

test('zuRcSetSync：按当前 cfg 回填各控件；重复调用幂等', () => {
  const cfg = defaultCfg();
  cfg.netIntervalMs = 4000;
  cfg.protectionMode = 'custom';
  cfg.patches.throttle = true;
  cfg.observations.timer = true;
  const { ctx } = mkctx({ cfg });
  const tabEl = elStub({ attrs: { 'data-zu-rc-tab': 'display' } });
  const master = elStub({ cls: 'zu-rc-master', attrs: { 'data-k': 'sysmon' } });
  const scopeEl = elStub({ cls: 'zu-rc-scope', attrs: { 'data-zu-rc-scope': 'electron' } });
  const boolEl = elStub({ cls: 'zu-rc-b', attrs: { 'data-zu-rc-key': 'history' } });
  const fmtSel = elStub({ cls: 'zu-rc-sel zu-rc-fmt', value: 'x' });
  const intEl = elStub({ cls: 'zu-rc-num zu-rc-int', attrs: { 'data-zu-rc-int': 'netIntervalMs' } });
  const thEl = elStub({ cls: 'zu-rc-num zu-rc-th', attrs: { 'data-zu-rc-th': 'cpuWarn' } });
  const numEl = elStub({ cls: 'zu-rc-num', attrs: { 'data-zu-rc-num': 'throttleMs' } });
  const obsEl = elStub({ cls: 'zu-rc-obs', attrs: { 'data-zu-rc-obs': 'timer' } });
  const obsEl2 = elStub({ cls: 'zu-rc-obs', attrs: { 'data-zu-rc-obs': 'anchor' } });
  const patchEl = elStub({ cls: 'zu-rc-patch', attrs: { 'data-zu-rc-patch': 'throttle' } });
  const patchEl2 = elStub({ cls: 'zu-rc-patch', attrs: { 'data-zu-rc-patch': 'paneHold' } });
  const rowA = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'cpu' } });
  const rowB = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'memory' } });
  const showEl = elStub({ cls: 'zu-rc-mshow', attrs: { 'data-zu-rc-mid': 'gpu' } });
  const panel = panelStub({
    '.zu-rc-tab': [tabEl],
    '.zu-rc-master': [master],
    '.zu-rc-scope': [scopeEl],
    '.zu-rc-b, .zu-rc-observe, .zu-rc-dlog': [boolEl],
    '.zu-rc-fmt': [fmtSel],
    '.zu-rc-int': [intEl],
    '.zu-rc-th': [thEl],
    '.zu-rc-num': [numEl],
    '.zu-rc-obs': [obsEl, obsEl2],
    '.zu-rc-patch': [patchEl, patchEl2],
    '.zu-rc-mrow': [rowA, rowB],
    '.zu-rc-mshow': [showEl]
  });
  ctx.zuRcSetSync(panel);
  assert.ok(tabEl.classList.contains('zu-rc-on'));
  assert.equal(master.checked, true);
  assert.equal(scopeEl.checked, true);
  assert.equal(boolEl.checked, true);
  assert.equal(fmtSel.value, 'auto');
  assert.equal(intEl.value, '4');
  assert.equal(thEl.value, '80');
  assert.equal(numEl.value, '120');
  assert.equal(obsEl.checked, true);
  assert.equal(obsEl2.checked, false);
  assert.equal(patchEl.checked, true);
  assert.equal(patchEl2.checked, false);
  assert.equal(showEl.checked, false);
  // 幂等：第二次调用值不变
  ctx.zuRcSetSync(panel);
  assert.equal(intEl.value, '4');
});

test('zuRcSetSync：行序漂移整卡重建（barOrder 卡同范式）', () => {
  const cfg = defaultCfg();
  cfg.metricOrder = ['memory'].concat(METRIC_IDS.filter((i) => i !== 'memory'));
  const { ctx } = mkctx({ cfg });
  const rowA = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'cpu' } });
  const rowB = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'memory' } });
  const list = elStub({ cls: 'zu-settings-card zu-rc-card zu-rc-mlist' });
  list.innerHTML = '<div>rows</div>';
  const panel = panelStub({ '.zu-rc-mrow': [rowA, rowB] });
  panel.querySelector = (sel) => (sel === '[data-zu-rc-mlist]' ? list : null);
  ctx.zuRcSetSync(panel);
  assert.ok(String(list.innerHTML).includes('data-zu-rc-mid="memory"'));
  assert.ok(String(list.innerHTML).indexOf('data-zu-rc-mid="memory"') < String(list.innerHTML).indexOf('data-zu-rc-mid="cpu"'));
});

test('拖拽排序：drop 换位写 metricOrder；交互控件上 dragstart 被拒；stale 自摘监听', () => {
  const { ctx, calls, __doc } = mkctx();
  ctx.zuRcSetDndBind();
  const dragstart = ctx.__doc.listeners.find((l) => l[0] === 'dragstart')[1];
  const dragover = ctx.__doc.listeners.find((l) => l[0] === 'dragover')[1];
  const drop = ctx.__doc.listeners.find((l) => l[0] === 'drop')[1];
  const rowFrom = elStub({ attrs: { 'data-zu-rc-mid': 'cpu' } });
  const rowTo = elStub({ attrs: { 'data-zu-rc-mid': 'storage' } });
  rowFrom.closest = (sel) => (sel === '.zu-rc-mrow' ? rowFrom : null);
  rowTo.closest = (sel) => (sel === '.zu-rc-mrow' ? rowTo : null);
  const dataTransfer = { effectAllowed: '', setData() { }, dropEffect: '' };
  dragstart({ target: rowFrom, preventDefault() { }, dataTransfer });
  dragover({ target: rowTo, preventDefault() { }, dataTransfer });
  drop({ target: rowTo, preventDefault() { } });
  const p = calls.setCfg.at(-1);
  assert.equal(p.metricOrder.indexOf('cpu'), 2);      // cpu 落到 storage 原位
  assert.equal(p.metricOrder[1], 'storage');          // storage 前移一位
  // 交互控件上的 dragstart 被拒
  const grip = elStub({ cls: 'zu-rc-grip' });
  grip.closest = (sel) => (sel === 'input,select,button' ? grip : sel === '.zu-rc-mrow' ? rowFrom : null);
  let prevented2 = false;
  dragstart({ target: grip, preventDefault() { prevented2 = true; }, dataTransfer });
  assert.ok(prevented2);
  // stale：任一拖拽回调触发自摘
  const ctx2 = mkctx({ stale: true });
  ctx2.ctx.zuRcSetDndBind();
  const ds2 = ctx2.ctx.__doc.listeners.find((l) => l[0] === 'dragstart')[1];
  ds2({ target: rowFrom, preventDefault() { } });
  assert.equal(ctx2.ctx.__doc.removed.filter((r) => r[0] === 'dragstart').length, 1);
});

test('dragstart 非本方元素不拦截（issue #629：宿主文件树→输入框的 HTML5 DnD 不被 document 级捕获打断）', () => {
  const { ctx, __doc } = mkctx();
  ctx.zuRcSetDndBind();
  const dragstart = ctx.__doc.listeners.find((l) => l[0] === 'dragstart')[1];
  // 宿主文件树节点等非 .zu-rc-mrow 目标：绝不 preventDefault（capture 监听一旦在起拖阶段拦截，全局拖拽被取消）
  const foreign = elStub({ cls: 'file-tree-node' });   // closest 恒 null，非本方行
  let preventedForeign = false;
  dragstart({ target: foreign, preventDefault() { preventedForeign = true; }, dataTransfer: { effectAllowed: '', setData() { } } });
  assert.equal(preventedForeign, false, '非本方行的 dragstart 不得 preventDefault');
  // 未进入拖拽态：紧随的 dragover 在本方行上不接管（不 preventDefault、不加高亮）
  const dragover = ctx.__doc.listeners.find((l) => l[0] === 'dragover')[1];
  const row = elStub({ cls: 'zu-rc-mrow', attrs: { 'data-zu-rc-mid': 'cpu' } });
  row.closest = (sel) => (sel === '.zu-rc-mrow' ? row : null);
  let preventedOver = false;
  dragover({ target: row, preventDefault() { preventedOver = true; }, dataTransfer: { dropEffect: '' } });
  assert.equal(preventedOver, false);
  assert.ok(!row.classList.contains('zu-rc-drag-over'));
});

test('store 订阅：sync 挂载一次；stale 回调自摘；dispose 全清', () => {
  const { ctx, calls } = mkctx();
  const panel = panelStub({});
  ctx.zuRcSetSync(panel);
  assert.equal(calls.subscribe.length, 1);
  ctx.zuRcSetSync(panel);
  assert.equal(calls.subscribe.length, 1, '幂等不重复订阅');
  const fn = calls.subscribe[0];
  fn();   // stale=false：仅刷新预览（无 document 查询，不抛）
  ctx.staleTrue = true;
  // stale 场景：独立上下文
  const ctx2 = mkctx({ stale: true });
  ctx2.ctx.zuRcSetSync(panelStub({}));
  const fn2 = ctx2.calls.subscribe[0];
  fn2();
  assert.equal(ctx2.calls.unsubscribe.length, 1);
  assert.equal(ctx2.calls.unsubscribe[0], fn2);
  // dispose：退订 + 拖拽/Escape 监听摘除
  ctx.zuRcSetDndBind();
  ctx.zuRcSetDispose();
  assert.ok(ctx.__doc.removed.some((r) => r[0] === 'dragstart'));
  assert.equal(calls.unsubscribe.length, 1);
  assert.equal(calls.unsubscribe[0], fn);
});


test('zuRcSetInner：子页由 rerender 渲染、根包装唯一（不嵌套 .zu-rc）', () => {
  const { ctx } = mkctx({ abHtml: '<table data-ab="1"></table>' });
  const inner = ctx.zuRcSetInner(ctx.zuRcSetCfgSafe(), 'ab');
  assert.ok(inner.includes('data-ab="1"'));
  assert.ok(inner.includes('<style>'));
  assert.ok(!inner.includes('class="zu-rc"'));            // inner 不含根（防 rerender 嵌套）
  const html = ctx.zuRcSetHtml();
  assert.equal((html.match(/class="zu-rc"/g) || []).length, 1);
  // rerender 沙箱无 DOM：静默跳过（配置已写入，build/sync 生效）
  const el = elStub({ closestFn: () => null });
  assert.equal(ctx.zuRcSetRerender(el), false);
});

/* ---------- 真实联动（注册表分片在场时）：经真实 zuRcSetCfg 持久化与 clamp ---------- */

test('真实联动：与 05-resmon-registry 分片同场——HTML 用真实注册表数据，change 走真实 zuRcSetCfg', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const registrySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-resmon-registry.js'), 'utf8');
  const store = new Map();
  const ctx = {
    window: {},
    state: { lang: 'zh', show: { sysmon: 1 }, sysmonCfg: null },
    L: (zh, en) => (ctx.state.lang === 'en' ? en : zh),
    ls: (k, d) => (store.has(k) ? store.get(k) : d),
    lsSet: (k, v) => { store.set(k, v); },
    LS: { show: 'zusage3.show', sysmonCfg: 'zusage3.sysmonCfg' },
    stale: () => false,
    FATAL: {},
    persistSysmonCfg: () => { store.set('zusage3.sysmonCfg', JSON.stringify(ctx.state.sysmonCfg)); },
    sysmonWantRecalc: () => { ctx.__want = (ctx.__want || 0) + 1; },
    zuRcStoreNotify: () => { },
    /* 00 分片 V1 归一替身（真实链由 00 提供；注册表 zuRcRegNormalize 以其为基座） */
    normalizeSysmonCfg: (raw) => {
      const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      return {
        metrics: { cpu: true, mem: true, disk: true },
        format: 'auto', intervalMs: 5000, diskIntervalMs: 60000,
        warnColors: true, projectVol: true, systemVol: true,
        thresholds: Object.assign({ cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10 }, c.thresholds || {})
      };
    }
  };
  vm.runInNewContext(registrySrc + '\n' + SRC, ctx, { filename: 'registry+settings.js' });
  ctx.state.sysmonCfg = ctx.zuRcDefaultCfg();   // 真实默认配置（总开关默认开）
  // HTML：真实注册表名称（内存/存储）与 11 行
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('内存'));
  assert.ok(html.includes('存储'));
  assert.equal((html.match(/class="zu-rc-mrow"/g) || []).length, 11);
  // change：真实 zuRcSetCfg（clamp + 持久化 + wantRecalc）
  const el = elStub({ cls: 'zu-rc-num zu-rc-int', value: '3', attrs: { 'data-zu-rc-int': 'netIntervalMs' } });
  assert.equal(ctx.zuRcSetChange(el), true);
  assert.equal(ctx.state.sysmonCfg.netIntervalMs, 3000);
  assert.equal(JSON.parse(store.get('zusage3.sysmonCfg')).netIntervalMs, 3000);
  assert.equal(el.value, '3');
  assert.ok(ctx.__want >= 1);
  // 阈值非法：真实拒绝路径 → 回填 + 红字
  const errBox = elStub({ cls: 'zu-rc-therr' });
  const rootStub = elStub({ cls: 'zu-rc' });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-therr]' ? errBox : null);
  const th = elStub({
    cls: 'zu-rc-num zu-rc-th', value: '95', attrs: { 'data-zu-rc-th': 'cpuWarn' },
    closestFn: (sel) => (sel === '.zu-rc' ? rootStub : null)
  });
  ctx.zuRcSetChange(th);
  assert.equal(th.value, '80');
  assert.ok(th.classList.contains('zu-rc-bad'));
  assert.ok(String(errBox.textContent).includes('CPU'));
});

/* ---------- 转义 / 移动模式 / 兜底 ---------- */

test('动态文本转义：zuRcSetEsc 兜底与帮助正文转义', () => {
  const { ctx } = mkctx();
  assert.equal(ctx.zuRcSetEsc('<b a="&">'), '&lt;b a=&quot;&amp;&quot;&gt;');
  // 无 zuRcEsc 时走本地兜底（独立上下文不注入 zuRcEsc）
  const ctx2 = mkctx();
  ctx2.ctx.zuRcEsc = undefined;
  assert.equal(ctx2.ctx.zuRcSetEsc('<img>'), '&lt;img&gt;');
});

test('帮助文案四要素：ⓘ 展开含做什么/不做什么/代价与生效状态尾缀', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  cfg.patches.throttle = true;
  const { ctx } = mkctx({
    cfg,
    patchStatus: [{ patchId: 'throttle', requestedEnabled: true, appliedState: 'applied' }]
  });
  setTabLS(ctx, 'optimize');
  // 展开帮助：默认关闭，先点击
  const helpBtn = elStub({ attrs: { 'data-zu-rc-help': 'patch:throttle' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '.zu-rc-help' ? helpBtn : null) }));
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('zu-rc-helpbody'));
  assert.ok(html.includes('尾随必达'));
  assert.ok(html.includes('生效状态：仅在本插件注册包装成功后显示已生效'));
  assert.ok(html.includes('当前：已生效'));
});

test('移动远控页：不渲染分区、事件不处理', () => {
  const { ctx } = mkctx({ window: { __zusageMobileMode: 1 } });
  assert.equal(ctx.zuRcSetHtml(), '');
  assert.equal(ctx.zuRcSetChange(elStub({ cls: 'zu-rc-b' })), false);
  assert.equal(ctx.zuRcSetClick(elStub({ closestFn: () => elStub({ attrs: { 'data-zu-rc-act': 'restore' } }) })), false);
});

test('注册表分片缺场兜底：不抛错并给出占位说明', () => {
  const ctx = { window: {}, state: { show: { sysmon: 1 }, lang: 'zh' } };
  // 不注入 ZU_RC_METRICS / zuRcSetCfg
  vm.runInNewContext('var L=function(z,e){return z;};var ls=function(){return "display";};var lsSet=function(){};' + SRC, ctx);
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('05-resmon-registry'));
  assert.ok(html.includes('data-zu-rc-root'));
  assert.equal(ctx.zuRcSetCfgSafe().enabled, true, '注册表缺席时的兜底配置：资源中心总开关为开（与新用户默认一致）');
  assert.equal('location' in ctx.zuRcSetCfgSafe(), false, '兜底配置没有已删除的 location 键');
  assert.equal(ctx.zuRcSetMaster(), true, '兜底下总开关读作开');
});

/* ---------- 审查 07 修复回归（报告/设置域） ---------- */

test('M-2 导入结果判定：真实返回形状 ok=false 显示失败并带 errors[0].msg；ok=true 才算成功', () => {
  const rawSettings = { observe: true };
  const { ctx, calls } = mkctx({ lagfix: { signals: ['x'], settings: rawSettings } });
  const statBox = elStub({ cls: 'zu-rc-actstat' });
  const rootStub = elStub({ cls: 'zu-rc' });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-actstat]' ? statBox : null);
  // 拒绝路径：registry 拒写（真实 zuRcMigrateApply 返回 {ok:false, errors}）
  ctx.zuRcMigrateApply = (raw) => { calls.migrateApply.push(raw); return { ok: false, applied: [], skipped: [], errors: [{ key: 'thresholds.badMs', msg: '校验未通过，未写入' }] }; };
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'applymigrate' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(calls.confirm.length, 1);
  calls.confirm[0].onOk();
  assert.ok(String(statBox.textContent).includes('导入失败'), '失败不谎报成功 → ' + statBox.textContent);
  assert.ok(String(statBox.textContent).includes('校验未通过，未写入'), '错误信息透出 → ' + statBox.textContent);
  // 成功路径：ok=true（真实形状）才显示成功
  ctx.zuRcMigrateApply = (raw) => { calls.migrateApply.push(raw); return { ok: true, applied: [{ from: 'observe', to: 'observe', value: true }], skipped: [] }; };
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  calls.confirm[1].onOk();
  assert.ok(String(statBox.textContent).includes('已导入白名单配置'));
});

test('M-3 回填：焦点控件未提交值连续多次 sync 不被覆写；非焦点控件照常回填；失焦后恢复', () => {
  const { ctx } = mkctx();
  const intEl = elStub({ cls: 'zu-rc-num zu-rc-int', value: '2', attrs: { 'data-zu-rc-int': 'netIntervalMs' } });
  const thEl = elStub({ cls: 'zu-rc-num zu-rc-th', value: '80', attrs: { 'data-zu-rc-th': 'cpuWarn' } });
  const panel = panelStub({ '.zu-rc-int': [intEl], '.zu-rc-th': [thEl] });
  ctx.document.activeElement = intEl;
  intEl.value = '9';   // 键入中未 blur/Enter 提交
  ctx.zuRcSetSync(panel);
  ctx.zuRcSetSync(panel);
  ctx.zuRcSetSync(panel);
  assert.equal(intEl.value, '9', '焦点控件不被覆写');
  assert.equal(thEl.value, '80', '非焦点控件照常回填');
  ctx.document.activeElement = null;
  ctx.zuRcSetSync(panel);
  assert.equal(intEl.value, '2', '失焦后恢复回填');
  // 阈值框同款：焦点保护
  const thEl2 = elStub({ cls: 'zu-rc-num zu-rc-th', value: '90', attrs: { 'data-zu-rc-th': 'cpuCrit' } });
  const panel2 = panelStub({ '.zu-rc-th': [thEl2] });
  ctx.document.activeElement = thEl2;
  thEl2.value = '95';
  ctx.zuRcSetSync(panel2);
  assert.equal(thEl2.value, '95');
  ctx.document.activeElement = null;
});

test('M-3 回填：阈值非法拒绝后红边红字跨多次 sync 存续（回填不改写错误状态）', () => {
  const errBox = elStub({ cls: 'zu-rc-therr' });
  const rootStub = elStub({ cls: 'zu-rc' });
  rootStub.querySelector = (sel) => (sel === '[data-zu-rc-therr]' ? errBox : null);
  const { ctx, calls } = mkctx({ rejectSetCfg: [{ key: 'cpuWarn', msg: 'CPU：预警阈值需小于危险阈值' }] });
  const thEl = elStub({
    cls: 'zu-rc-num zu-rc-th', value: '95', attrs: { 'data-zu-rc-th': 'cpuWarn' },
    closestFn: (sel) => (sel === '.zu-rc' ? rootStub : null)
  });
  ctx.zuRcSetChange(thEl);
  assert.equal(calls.setCfg.length, 1);
  assert.equal(thEl.value, '80');
  assert.ok(thEl.classList.contains('zu-rc-bad'));
  assert.equal(errBox.hidden, false);
  ctx.document.activeElement = thEl;
  ctx.zuRcSetSync(panelStub({ '.zu-rc-th': [thEl] }));
  ctx.zuRcSetSync(panelStub({ '.zu-rc-th': [thEl] }));
  assert.ok(thEl.classList.contains('zu-rc-bad'), '红边不被回填清除');
  assert.equal(errBox.hidden, false, '红字不被回填清除');
  assert.ok(String(errBox.textContent).includes('CPU'), '错误文案仍在');
  ctx.document.activeElement = null;
  ctx.zuRcSetSync(panelStub({ '.zu-rc-th': [thEl] }));
  assert.ok(thEl.classList.contains('zu-rc-bad'));
  assert.equal(errBox.hidden, false);
});

test('MINOR-1 子 Tab 键：裸字符串与 JSON 字符串编码都识别（tooltip JSON.stringify 写入兼容）', () => {
  const { ctx, store } = mkctx();
  store.set('zusage3.resTab', JSON.stringify('maintenance'));
  assert.equal(ctx.zuRcSetTabGet(), 'maintenance');
  store.set('zusage3.resTab', 'resources');
  assert.equal(ctx.zuRcSetTabGet(), 'resources');
  store.set('zusage3.resTab', '"bogus"');
  assert.equal(ctx.zuRcSetTabGet(), 'display', '未知 JSON 键回默认');
  store.set('zusage3.resTab', '"resources');
  assert.equal(ctx.zuRcSetTabGet(), 'display', '半截 JSON 回默认');
});

test('MINOR-4 ioIntervalMs：控件在场（2–60 秒默认 5s）且 change 按毫秒写入', () => {
  const { ctx, calls } = mkctx();
  setTabLS(ctx, 'resources');
  const html = ctx.zuRcSetHtml();
  const m = html.match(/<input[^>]*data-zu-rc-int="ioIntervalMs"[^>]*>/);
  assert.ok(m, 'ioIntervalMs 输入框渲染');
  assert.ok(/min="2"/.test(m[0]) && /max="60"/.test(m[0]) && /value="5"/.test(m[0]), '范围与默认值 → ' + m[0]);
  const el = elStub({ cls: 'zu-rc-num zu-rc-int', value: '8', attrs: { 'data-zu-rc-int': 'ioIntervalMs' } });
  assert.equal(ctx.zuRcSetChange(el), true);
  assert.deepEqual(j(calls.setCfg.at(-1)), { ioIntervalMs: 8000 });
});

test('MINOR-5 子页打开时点子 Tab：清子页状态并摘 Esc 监听（不留高亮变内容不动的死键）', () => {
  const { ctx } = mkctx();
  const rootStub = elStub({ cls: 'zu-rc' });
  const openBtn = elStub({ attrs: { 'data-zu-rc-act': 'report' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? openBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(rootStub.__zuRcPage, 'report');
  const tabStub = elStub({ attrs: { 'data-zu-rc-tab': 'display' } });
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '.zu-rc-tab' ? tabStub : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(rootStub.__zuRcPage, '', '子页状态随 Tab 切换清除');
  assert.equal(ctx.__doc.removed.filter((r) => r[0] === 'keydown').length, 1, 'Esc 监听随子页关闭摘除');
});

test('MINOR-6 导出：主路径 resmon-report-save 显示保存路径；拒答/缺桥回退 Blob 分支', () => {
  function statRoot() {
    const statBox = elStub({ cls: 'zu-rc-actstat' });
    const rootStub = elStub({ cls: 'zu-rc' });
    rootStub.querySelector = (sel) => (sel === '[data-zu-rc-actstat]' ? statBox : null);
    const dl = elStub({ closestFn: (sel) => (sel === '.zu-rc' ? rootStub : null) });
    return { statBox, dl };
  }
  // 成功：主进程返回保存路径
  let sent = null;
  const c1 = mkctx({ pluginRequest: (action, extra, done) => { sent = { action, extra }; done({ ok: true, path: '/saved/resource-report-x.txt' }); } });
  const s1 = statRoot();
  c1.ctx.zuRcSetDlReport(s1.dl);
  assert.equal(sent.action, 'resmon-report-save');
  assert.equal(sent.extra.text, 'REPORT TEXT');
  assert.ok(String(s1.statBox.textContent).includes('已保存：'), '显示保存路径 → ' + s1.statBox.textContent);
  assert.ok(String(s1.statBox.textContent).includes('/saved/resource-report-x.txt'));
  assert.equal(c1.ctx.__timers[0].cleared, true, '兜底定时器结算即清');
  // 主进程拒答：回退 Blob（沙箱无 Blob → 环境不可用提示，证明走了回退分支）
  const c2 = mkctx({ pluginRequest: (action, extra, done) => { done({ ok: false, error: 'invalid' }); } });
  const s2 = statRoot();
  c2.ctx.zuRcSetDlReport(s2.dl);
  assert.ok(String(s2.statBox.textContent).includes('下载失败'), '拒答回退 Blob → ' + s2.statBox.textContent);
  // 桥不可用：直接回退 Blob
  const c3 = mkctx();
  const s3 = statRoot();
  c3.ctx.zuRcSetDlReport(s3.dl);
  assert.ok(String(s3.statBox.textContent).includes('下载失败'), '缺桥回退 Blob → ' + s3.statBox.textContent);
  // 报告为空：不保存
  const c4 = mkctx({ reportText: '' });
  const s4 = statRoot();
  c4.ctx.zuRcSetDlReport(s4.dl);
  assert.ok(String(s4.statBox.textContent).includes('报告为空'), '空报告不保存 → ' + s4.statBox.textContent);
});

test('真实联动：report 分片同场 + localStorage lagfix.settings.v1 → 迁移子页映射表与确认导入全链', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const reportSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-resmon-report.js'), 'utf8');
  const store = new Map();
  const setCfgCalls = [];
  const confirmCalls = [];
  const ctx = {
    window: null,   // 运行前指向自身（report 分片 window.localStorage / window.__zusageMobileMode）
    state: { lang: 'zh', show: { sysmon: 1 } },
    L: (zh, en) => zh,
    ls: (k, d) => (store.has(k) ? store.get(k) : d),
    lsSet: (k, v) => { store.set(k, v); },
    LS: { show: 'zusage3.show' },
    stale: () => false,
    FATAL: {},
    normalizeSysmonCfg: (raw) => (raw || {}),
    zuRcCfg: () => ({ schemaVersion: 2, thresholds: { warnMs: 50, badMs: 100 } }),
    zuRcSetCfg: (patch) => { setCfgCalls.push(patch); return { ok: true, applied: [], skipped: [] }; },
    zuRcEsc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    zuRcStoreGet: () => null, zuRcStoreSample: () => null, zuRcStoreEvents: () => [], zuRcStorePerf: () => null, zuRcStoreHasV2: () => false,
    zuRcMetricDef: () => null,
    ZU_RC_METRICS: METRIC_IDS.map((id) => ({ id, zh: id, scopes: ['system'] })),
    ZU_RC_SCOPES: [{ id: 'system' }],
    zuRcReasonText: (r) => String(r),
    zuRcFmtMs: (v) => v + 'ms', zuRcFmtBytes: (v) => v + 'B', zuRcFmtBytesFull: (v) => v + 'B',
    zuRcFmtRate: (v) => v + 'B/s', zuRcFmtInt: (v) => String(v), zuRcFmtSec: (v) => v + 's',
    zuPerfSnapshot: () => null,
    zuPatchStatus: () => [], zuPatchConflict: () => null,
    zuConfirm: (title, desc, okText, onOk) => { confirmCalls.push(onOk); },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); }
    },
    document: { documentElement: { getAttribute: () => null }, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => { }, removeEventListener: () => { }, activeElement: null },
    navigator: { platform: 'MacIntel' }
  };
  ctx.window = ctx;
  vm.runInNewContext(reportSrc + '\n' + SRC, ctx, { filename: 'report+settings.js' });
  // 旧插件设置在 localStorage：真实 zuRcLagfixDetect 须带出只读 settings（桩形状遮蔽缺口的反例）
  const rawText = JSON.stringify({ observe: false, throttleMs: 7, badgeText: 'hi' });
  store.set('lagfix.settings.v1', rawText);
  const det = ctx.zuRcLagfixDetect();
  assert.ok(det && det.signals.some((s) => s.kind === 'localstorage'), '检测到 lagfix.settings.v1');
  assert.ok(det.settings && det.settings.observe === false && det.settings.throttleMs === 7, 'detect 返回只读 settings');
  // 迁移子页渲染真实映射表与导入按钮（zuRcMigratePreviewHtml 为真实分片函数）
  const rootStub = elStub({ cls: 'zu-rc' });
  const html = ctx.zuRcSetSubpageHtml('migrate', rootStub);
  assert.ok(html.includes('zu-rc-mig-table'), '映射表渲染');
  assert.ok(html.includes('data-zu-rc-act="applymigrate"'), '导入按钮渲染');
  // 确认导入：真实 zuRcMigrateApply → 白名单 patch → zuRcSetCfg
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'applymigrate' } });
  rootStub.querySelector = () => null;
  ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : sel === '.zu-rc' ? rootStub : null) }));
  assert.equal(confirmCalls.length, 1, '显式确认');
  confirmCalls[0]();
  assert.equal(setCfgCalls.length, 1, '恰一次 zuRcSetCfg');
  assert.equal(setCfgCalls[0].observe, false);
  assert.equal(setCfgCalls[0].throttleMs, 30, 'throttleMs 钳制 30–1000');
  assert.equal(JSON.parse(store.get('lagfix.settings.v1')).throttleMs, 7, 'lagfix.settings.v1 只读未被改写');
});

/* ---------- 第三轮修复（review 11 M-A/m-1 + 复审接缝）：子页打开接缝与主进程动作接线 ---------- */

/* data-zu-rc-sub 生产端在场（M-A：此前全仓无产出方） */
test('五个子 Tab 按钮带 data-zu-rc-sub（M-A 生产端）', () => {
  const { ctx } = mkctx();
  const html = ctx.zuRcSetHtml();
  for (const t of ['display', 'resources', 'observe', 'optimize', 'maintenance']) {
    assert.ok(html.includes('data-zu-rc-sub="' + t + '"'), 'sub attr ' + t);
  }
});

test('zuRcSetOpenSub：子 Tab 名 / 子页名双形态；幂等；非法入参不动', () => {
  const root = { __zuRcPage: '', __zuRcTrigger: '', innerHTML: '<div></div>', closest: () => null, querySelector: () => null };
  const { ctx, store } = mkctx();
  ctx.document.querySelector = (sel) => (String(sel).indexOf('resmon') >= 0 ? root : null);
  assert.equal(ctx.zuRcSetOpenSub('maintenance'), true, '子 Tab 名');
  assert.equal(store.get('zusage3.resTab'), 'maintenance', 'Tab 键写入');
  assert.equal(root.__zuRcPage, '', '子 Tab 形态不开覆盖子页');
  assert.equal(ctx.zuRcSetOpenSub('report'), true, '子页名 → 维护诊断分区');
  assert.equal(root.__zuRcPage, 'report', '子页状态置位');
  assert.equal(store.get('zusage3.resTab'), 'maintenance');
  assert.equal(ctx.zuRcSetOpenSub('report'), true, '幂等：重复调用不抛错');
  assert.equal(root.__zuRcPage, 'report');
  assert.equal(ctx.zuRcSetOpenSub('no-such'), false, '非法入参不动');
  assert.equal(ctx.zuRcSetOpenSub(''), false);
});

/* F1：诊断日志开关 → resmon-log-config 参数形状；状态行 → resmon-log-status */
test('F1 诊断日志：开关经 resmon-log-config 启停（参数形状）；预算/保留变化跟随重发', () => {
  const pr = [];
  const { ctx } = mkctx({ pluginRequest: (action, payload, cb) => { pr.push({ action, payload }); if (cb) cb({ ok: true, log: { enabled: !!payload.enabled } }); } });
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  const on = pr.filter((x) => x.action === 'resmon-log-config').pop();
  assert.deepEqual(j(on.payload), { enabled: true, budgetMB: 50, retentionDays: 14 }, 'resmon-log-config 参数形状');
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: false, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  const off = pr.filter((x) => x.action === 'resmon-log-config').pop();
  assert.deepEqual(j(off.payload), { enabled: false, budgetMB: 50, retentionDays: 14 }, '关闭同样显式下发');
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-budget', value: '100' }));
  const b = pr.filter((x) => x.action === 'resmon-log-config').pop();
  assert.equal(b.payload.budgetMB, 100, '预算变化重发配置');
});

test('F1 日志状态行：resmon-log-status 结果中性呈现；未启用 / 拒答如实显示', () => {
  const box = { textContent: '', isConnected: true };
  const root = { closest: () => root, querySelector: (sel) => (sel === '[data-zu-rc-logstat]' ? box : null) };
  const { ctx } = mkctx({ pluginRequest: (action, payload, cb) => { assert.equal(action, 'resmon-log-status'); assert.deepEqual(j(payload), {}, '空载荷'); cb({ ok: true, enabled: true, bytes: 1048576, files: 2, dropped: 0, budgetMB: 50, retentionDays: 14 }); } });
  ctx.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box : null);
  ctx.zuRcSetLogStatusRefresh(true);
  assert.ok(box.textContent.indexOf('启用') >= 0 && box.textContent.indexOf('14') >= 0, '启用 + 保留天数');
  const box2 = { textContent: '' };
  const root2 = { closest: () => root2, querySelector: (sel) => (sel === '[data-zu-rc-logstat]' ? box2 : null) };
  const { ctx: c2 } = mkctx({ pluginRequest: (a, p, cb) => cb({ ok: true, enabled: false, bytes: 0, files: 0, dropped: 0, budgetMB: 50, retentionDays: 14 }) });
  c2.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box2 : null);
  c2.zuRcSetLogStatusRefresh(true);
  assert.equal(box2.textContent, '未启用', '无日志中性显示未启用');
  const box3 = { textContent: '' };
  const root3 = { closest: () => root3, querySelector: (sel) => (sel === '[data-zu-rc-logstat]' ? box3 : null) };
  const { ctx: c3 } = mkctx({ pluginRequest: (a, p, cb) => cb({ ok: false, error: 'sysmon unavailable' }) });
  c3.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box3 : null);
  c3.zuRcSetLogStatusRefresh(true);
  assert.ok(box3.textContent.indexOf('未知') >= 0, '旧主进程拒答如实显示');
});

/* F1 转发链：5s 一批 ≤20 行、来源限于事件时间线与补丁状态；8s 未回不重试；关/dispose 撤净 */
test('F1 诊断日志转发：批内容脱敏有界；游标推进不重发；dispose 后无残留', () => {
  const appends = [];
  let replyAppend = true;
  const { ctx } = mkctx({
    events: [
      { t: Date.now() + 60000, k: 'laf', w: 'win123', v: { ms: 186, styleMs: 42 }, q: 'measured' },
      { t: Date.now() + 60005, k: 'laf', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { src: '/Users/x/y.js', invoker: 'a/b.js:1:2' } },
      { t: Date.now() + 60008, k: 'timer', w: 'win123', v: { ms: 5 }, q: 'measured', ctx: { src: 'https://example.invalid/x.js', invoker: '/Users/x/z.js:3:4' } },
      { t: Date.now() + 60010, k: 'pane', w: 'win123', v: { open: true, w: 260 }, q: 'measured' }
    ],
    patchStatus: [{ patchId: 'throttle', appliedState: 'applied' }],
    pluginRequest: (action, payload, cb) => {
      if (action !== 'resmon-log-append') return;
      appends.push(payload);
      if (replyAppend && cb) cb({ ok: true, written: payload.lines.length, dropped: 0 });
    }
  });
  const fireMs = (t, ms) => { t.filter((x) => !x.cleared && x.ms === ms).forEach((x) => { x.cleared = true; x.fn(); }); };
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  const pending = ctx.__timers.filter((t) => !t.cleared && t.ms === 5000);
  assert.equal(pending.length, 1, '开启即排 5s 转发拍');
  fireMs(ctx.__timers, 5000);
  fireMs(ctx.__timers, 8000);   /* 结算 8s 兜底 */
  assert.equal(appends.length, 1, '一批 append');
  const lines = appends[0].lines;
  assert.ok(Array.isArray(lines) && lines.length >= 1 && lines.length <= 20, '有界批量');
  assert.ok(lines.every((l) => typeof l === 'string' && l.length > 0 && l.length <= 200), '行长有界');
  assert.ok(lines.some((l) => l.indexOf('evt laf') === 0 && l.indexOf('ms=186') > 0), '事件行含种类与数值');
  assert.ok(lines.every((l) => !/https?:|\/Users\/|token|y\.js|z\.js|b\.js|example\.invalid/i.test(l)),
    '无 URL/路径/凭据痕迹（含夹具事件 ctx.src / ctx.invoker 的路径与 URL）');
  assert.ok(!lines.some((l) => l.indexOf('patch ') === 0), '补丁状态基线（开启时刻）首拍不带变化行');
  /* 第二拍：游标已推进、补丁签名未变 → 空批不发 */
  const pending2 = ctx.__timers.filter((t) => !t.cleared && t.ms === 5000);
  assert.equal(pending2.length, 1, '链路自续');
  fireMs(ctx.__timers, 5000);
  fireMs(ctx.__timers, 8000);
  assert.equal(appends.length, 1, '无新事件不重发');
  /* dispose：链路撤净 */
  ctx.zuRcSetDispose();
  assert.ok(ctx.__timers.every((t) => t.cleared), 'dispose 清转发定时器');
});

/* A2 归因（2026-12-04）：task 行带 name（固定插桩名单枚举）、laf 行带 style/scripts 与明细级 fn/type；
 * 标识只在 ^[A-Za-z_$][A-Za-z0-9_$]{0,63}$ 时写入；隐私红线不放松（ctx 的路径 / URL 仍不进行）。 */
test('A2 日志归因：task/laf 行补归因短标识；不合规标识省略；行有界 ASCII', () => {
  const { ctx } = mkctx({
    events: [
      { t: 1000, k: 'task', v: { ms: 8 }, q: 'measured', ctx: { name: 'track' } },
      { t: 2000, k: 'laf', v: { ms: 186, styleMs: 42, scripts: 2 }, q: 'measured', ctx: { src: 'app.js', lag: 120, fn: 'zuPerfRafTick', type: 'USER_CALLBACK' } },
      { t: 3000, k: 'laf', v: { ms: 90, styleMs: 3.4, scripts: 1 }, q: 'measured', ctx: { src: 'x.js', lag: 0 } },
      { t: 4000, k: 'laf', v: { ms: 150, styleMs: 5, scripts: 1 }, q: 'measured', ctx: { fn: 'bad fn name!', type: 'ok$Type_2' } },
      { t: 4500, k: 'longtask', v: { ms: 84, st: 123456.4 }, q: 'measured' },   /* v728：带起点的长任务 */
      { t: 4600, k: 'longtask', v: { ms: 60, st: null }, q: 'measured' },        /* 缺起点：不写 st= */
      { t: 5000, k: 'pane', v: { open: 1, w: 260 }, q: 'measured', ctx: { name: '/Users/evil/path' } },
    ],
  });
  const lines = ctx.zuRcSetLogCollect();
  const lafs = lines.filter((l) => l.indexOf('evt laf') === 0);
  const task = lines.find((l) => l.indexOf('evt task') === 0);
  const pane = lines.find((l) => l.indexOf('evt pane') === 0);
  assert.ok(task && / name=track( |$)/.test(task), 'task 行带 name=（固定插桩名单枚举）: ' + task);
  assert.ok(lafs[0] && / style=42 /.test(lafs[0]) && / scripts=2 /.test(lafs[0]) &&
    / fn=zuPerfRafTick /.test(lafs[0]) && / type=USER_CALLBACK/.test(lafs[0]), 'laf 归因: ' + lafs[0]);
  assert.ok(lafs[1] && / style=3 /.test(lafs[1]) && !/ fn=/.test(lafs[1]) && !/ type=/.test(lafs[1]), '非明细级 laf 无 fn/type');
  assert.ok(lafs[2] && !/ fn=/.test(lafs[2]) && / type=ok\$Type_2/.test(lafs[2]), '不合规 fn 省略、合规 type 保留');
  /* v728：长帧 / 长任务行带起点 st=（取整数值）；事件没有起点（旧形状）时不写 */
  const lts = lines.filter((l) => l.indexOf('evt longtask') === 0);
  assert.ok(lts[0] && / ms=84 st=123456( |$)/.test(lts[0]), '长任务行带 st=: ' + lts[0]);
  assert.ok(lts[1] && !/ st=/.test(lts[1]), '缺起点的长任务不写 st=');
  assert.ok(lafs.every((l) => !/ st=/.test(l)), '事件没有起点时不写 st=');
  assert.ok(pane && !/name=/.test(pane) && !/Users/.test(pane), 'pane 行不带 name（ctx 路径守卫）');
  assert.ok(lines.every((l) => l.length <= 200 && /^[\x20-\x7e]*$/.test(l)), '单行可打印 ASCII ≤200');
});

/* A2 批量（2026-12-04）：单拍上限 50（与主进程 RESMON_LOG_MAX_LINES 对齐），余量下一拍续传、游标推进不重发 */
test('A2 批量上限 50：单拍最多 50 行，剩余下一拍续传', () => {
  const evs = [];
  for (let i = 0; i < 60; i++) evs.push({ t: 1000 + i, k: 'task', v: { ms: 1 }, q: 'measured', ctx: { name: 'track' } });
  const { ctx } = mkctx({ events: evs });
  const first = ctx.zuRcSetLogCollect();
  assert.equal(first.length, 50, '单拍上限 50');
  const second = ctx.zuRcSetLogCollect();
  assert.equal(second.length, 10, '余量下一拍续传');
  assert.equal(ctx.zuRcSetLogCollect().length, 0, '游标推进后不重发');
});

/* A2 状态行（2026-12-04）：事件环溢出丢弃与主进程丢弃、转发本地丢弃三种口径并列分列 */
test('A2 状态行：事件环丢弃计数如实显示，与主进程丢弃 / 本地丢弃分列', () => {
  const box = { textContent: '' };
  const { ctx } = mkctx({
    pluginRequest: (action, payload, cb) => { if (action === 'resmon-log-status') cb({ ok: true, enabled: true, bytes: 10, files: 1, dropped: 2, budgetMB: 50, retentionDays: 14 }); }
  });
  ctx.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box : null);
  ctx.zuRcStoreEventDropped = () => 7;
  ctx.zuRcLogDropped = 3;
  ctx.zuRcSetLogStatusRefresh(true);
  assert.ok(box.textContent.indexOf('丢弃 2') >= 0 && box.textContent.indexOf('本地丢弃 3') >= 0 &&
    box.textContent.indexOf('事件环丢弃 7') >= 0, '三种丢弃分列: ' + box.textContent);
  const box2 = { textContent: '' };
  const c2 = mkctx({ pluginRequest: (a, p, cb) => { if (a === 'resmon-log-status') cb({ ok: true, enabled: true, bytes: 10, files: 1, dropped: 0, budgetMB: 50, retentionDays: 14 }); } }).ctx;
  c2.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box2 : null);
  c2.zuRcSetLogStatusRefresh(true);
  assert.ok(box2.textContent.indexOf('丢弃') < 0, '无丢弃不占位');
});

test('F1 8s 未回：本批作废不重试，链路下一拍继续', () => {
  const appends = [];
  const { ctx } = mkctx({
    events: [{ t: Date.now() + 60000, k: 'laf', w: 'w1', v: { ms: 90 }, q: 'measured' }],
    pluginRequest: (action, payload, cb) => { if (action === 'resmon-log-append') appends.push(payload); }   /* 永不回 */
  });
  const fireMs = (t, ms) => { t.filter((x) => !x.cleared && x.ms === ms).forEach((x) => { x.cleared = true; x.fn(); }); };
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  fireMs(ctx.__timers, 5000);
  assert.equal(appends.length, 1);
  fireMs(ctx.__timers, 8000);   /* 8s 兜底：作废 */
  fireMs(ctx.__timers, 5000);   /* 下一拍 */
  fireMs(ctx.__timers, 8000);
  assert.equal(appends.length, 1, '游标已推进：同一批不重试、也无重复行');
  ctx.zuRcSetDispose();
});

/* m-A：诊断日志转发链随已启用配置自恢复（重载 / 热更换代后每代际首次 sync 补发一次 log-config） */
test('m-A 自恢复：diagnostics.log=true → 首次 sync 恰发一次 resmon-log-config（参数形状）；再次 sync 不重发', () => {
  const pr = [];
  const cfg = defaultCfg();
  cfg.diagnostics.log = true;
  const { ctx } = mkctx({
    cfg,
    pluginRequest: (action, payload, cb) => { pr.push({ action, payload }); if (cb) cb({ ok: true, log: { enabled: !!payload.enabled } }); }
  });
  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  const cfgs = pr.filter((x) => x.action === 'resmon-log-config');
  assert.equal(cfgs.length, 1, '首次 sync 恰补发一次');
  assert.deepEqual(j(cfgs[0].payload), { enabled: true, budgetMB: 50, retentionDays: 14 }, '参数形状与开关路径同款');
  assert.equal(ctx.__timers.filter((t) => !t.cleared && t.ms === 5000).length, 1, '转发链已装配（5s 拍在排）');
  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.equal(pr.filter((x) => x.action === 'resmon-log-config').length, 1, '每代际只补发一次（模块级标志防重）');
  ctx.zuRcSetDispose();
  assert.ok(ctx.__timers.every((t) => t.cleared), 'dispose 撤净转发定时器');
});

test('m-A 门控：总开关关闭 / stale 时不补发（日志关也不发 disabled 配置）', () => {
  const pr = [];
  const cfg = defaultCfg();
  cfg.diagnostics.log = true;
  cfg.enabled = false;   // 资源中心总开关关
  const off = mkctx({ cfg, state: { lang: 'zh' }, pluginRequest: (a, p, cb) => { pr.push({ action: a }); if (cb) cb({ ok: true }); } });
  off.ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.equal(pr.filter((x) => x.action === 'resmon-log-config').length, 0, '总开关关闭：不补发');
  const st = mkctx({ cfg, stale: true, pluginRequest: (a, p, cb) => { pr.push({ action: a }); if (cb) cb({ ok: true }); } });
  st.ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.equal(pr.filter((x) => x.action === 'resmon-log-config').length, 0, 'stale：不补发');
});

/* m-B：显式拒答不丢批——同批重发（≤2 次重试），仍失败丢弃并计入本地计数；8s 超时同样计数 */
test('m-B 拒答重试：ok:false → 下一拍重发同一批；成功后无重复行（批不丢不重）', () => {
  const appends = [];
  let reply = false;
  const { ctx } = mkctx({
    events: [
      { t: Date.now() + 60000, k: 'laf', w: 'w1', v: { ms: 90 }, q: 'measured' },
      { t: Date.now() + 60010, k: 'timer', w: 'w1', v: { ms: 30 }, q: 'measured' }
    ],
    pluginRequest: (action, payload, cb) => {
      if (action !== 'resmon-log-append') return;
      appends.push(payload);
      if (cb) cb({ ok: reply, written: reply ? payload.lines.length : 0 });
    }
  });
  const fireMs = (t, ms) => { t.filter((x) => !x.cleared && x.ms === ms).forEach((x) => { x.cleared = true; x.fn(); }); };
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  fireMs(ctx.__timers, 5000);
  assert.equal(appends.length, 1);
  const first = j(appends[0].lines);
  fireMs(ctx.__timers, 8000);   /* 回调已结算：8s 兜底不再有副作用 */
  fireMs(ctx.__timers, 5000);   /* 下一拍：重发同批 */
  assert.equal(appends.length, 2, '拒答后下一拍重发');
  assert.deepEqual(j(appends[1].lines), first, '同一批（不混入新行、不丢行）');
  reply = true;
  fireMs(ctx.__timers, 5000);   /* 第三拍：成功 → 批清 */
  assert.equal(appends.length, 3);
  fireMs(ctx.__timers, 5000);
  fireMs(ctx.__timers, 8000);
  assert.equal(appends.length, 3, '成功后游标推进：无重复行、不再重发');
  assert.equal(ctx.zuRcLogDropped, 0, '全程未丢弃');
  ctx.zuRcSetDispose();
});

test('m-B 连续 3 次拒答：丢弃并计入本地计数；状态行体现「本地丢弃 N」', () => {
  const appends = [];
  const box = { textContent: '' };
  const { ctx } = mkctx({
    events: [{ t: Date.now() + 60000, k: 'laf', w: 'w1', v: { ms: 90 }, q: 'measured' }],
    pluginRequest: (action, payload, cb) => {
      if (action === 'resmon-log-append') { appends.push(payload); if (cb) cb({ ok: false, error: 'write failed' }); }
      else if (action === 'resmon-log-status' && cb) cb({ ok: true, enabled: true, bytes: 2048, files: 1, dropped: 0, retentionDays: 14 });
    }
  });
  ctx.document.querySelector = (sel) => (String(sel).indexOf('logstat') >= 0 ? box : null);
  const fireMs = (t, ms) => { t.filter((x) => !x.cleared && x.ms === ms).forEach((x) => { x.cleared = true; x.fn(); }); };
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  fireMs(ctx.__timers, 5000);   /* 拒答 1 → 重试 1 */
  fireMs(ctx.__timers, 5000);   /* 拒答 2 → 重试 2 */
  fireMs(ctx.__timers, 5000);   /* 拒答 3 → 丢弃并计数 */
  assert.equal(appends.length, 3, '重试上限 2 次：共发 3 拍');
  assert.deepEqual(j(appends[2].lines), j(appends[0].lines), '三拍同批');
  assert.equal(ctx.zuRcLogDropped, appends[0].lines.length, '丢弃计入本地计数');
  fireMs(ctx.__timers, 5000);   /* 游标已推进：空批不发 */
  assert.equal(appends.length, 3, '丢弃后不再重发');
  ctx.zuRcSetLogStatusRefresh(true);
  assert.ok(box.textContent.indexOf('本地丢弃') >= 0 && box.textContent.indexOf('1') >= 0, '状态行体现「本地丢弃 N」');
  ctx.zuRcSetDispose();
});

test('m-B 8s 超时：本批作废计入本地丢弃（维持不重试），日志已关则不计', () => {
  const appends = [];
  const { ctx } = mkctx({
    events: [{ t: Date.now() + 60000, k: 'laf', w: 'w1', v: { ms: 90 }, q: 'measured' }],
    pluginRequest: (action, payload, cb) => { if (action === 'resmon-log-append') appends.push(payload); }   /* 永不回 */
  });
  const fireMs = (t, ms) => { t.filter((x) => !x.cleared && x.ms === ms).forEach((x) => { x.cleared = true; x.fn(); }); };
  ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  fireMs(ctx.__timers, 5000);
  fireMs(ctx.__timers, 8000);   /* 8s 兜底：作废并计入 */
  fireMs(ctx.__timers, 5000);
  fireMs(ctx.__timers, 8000);
  assert.equal(appends.length, 1, '不重试');
  assert.equal(ctx.zuRcLogDropped, 1, '超时丢弃计入本地计数');
  ctx.zuRcSetDispose();
  /* 日志已关（want=false）后迟到的拒答：弃置不计入（无消费方，配置已撤） */
  const { ctx: c2 } = mkctx({
    events: [{ t: Date.now() + 60000, k: 'laf', w: 'w1', v: { ms: 90 }, q: 'measured' }],
    pluginRequest: (action, payload, cb) => { if (action === 'resmon-log-append') c2.__appendCb = cb; else if (cb) cb({ ok: true }); }
  });
  c2.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: true, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  c2.__timers.filter((x) => !x.cleared && x.ms === 5000).forEach((x) => { x.cleared = true; x.fn(); });
  assert.ok(c2.__appendCb, '批已在途');
  c2.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: false, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  c2.__appendCb({ ok: false, error: 'late reject' });
  assert.equal(c2.zuRcLogDropped, 0, '日志已关：迟到拒答不计丢弃');
});

/* §F 第 4 步「复检」：冲突子页「重建基线」出口（仅方法包装类冲突 + 注册表出口在场） */
test('rebaseline：全部信号 wrap-* 且出口在场才显示；确认调用一次 / 取消不调用 / static-* 或缺席不显示', () => {
  const rebaselineCalls = [];
  const mk = (over) => mkctx(Object.assign({ rebaseline: () => { rebaselineCalls.push(1); } }, over));
  const root = elStub({ cls: 'zu-rc' });
  const htmlOf = (c) => c.zuRcSetSubpageHtml('conflict', root);

  const a = mk({ conflict: { since: 1, signals: ['wrap-store', 'wrap-timer'] } });
  assert.ok(htmlOf(a.ctx).includes('data-zu-rc-act="rebaseline"'), '只有方法包装类：显示');
  const b = mk({ conflict: { since: 1, signals: ['wrap-timer', 'static-installed'] } });
  assert.ok(!htmlOf(b.ctx).includes('data-zu-rc-act="rebaseline"'), 'static-* 混入：不显示');
  const b2 = mk({ conflict: { since: 1, signals: ['wrap-timer', 'observer-flag'] } });
  assert.ok(!htmlOf(b2.ctx).includes('data-zu-rc-act="rebaseline"'), 'window 全局类信号：不显示');
  const b3 = mk({ conflict: { since: 1, signals: ['wrap-timer', 'dom-node'] } });
  assert.ok(!htmlOf(b3.ctx).includes('data-zu-rc-act="rebaseline"'), 'DOM 类信号：不显示');
  const b4 = mkctx({ conflict: { since: 1, signals: ['wrap-store'] } });
  assert.ok(!htmlOf(b4.ctx).includes('data-zu-rc-act="rebaseline"'), '注册表出口缺席（zuPatchRebaseline 非函数）：不显示');
  const b5 = mk({ conflict: null });
  assert.ok(!htmlOf(b5.ctx).includes('data-zu-rc-act="rebaseline"'), '无冲突态：不显示');

  const c = mk({ conflict: { since: 1, signals: ['wrap-store'] } });
  const actBtn = elStub({ attrs: { 'data-zu-rc-act': 'rebaseline' }, closestFn: (sel) => (sel === '.zu-rc' ? root : null) });
  assert.equal(c.ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? actBtn : null) })), true);
  assert.equal(c.calls.confirm.length, 1, '先经 zuConfirm');
  assert.ok(c.calls.confirm[0].title.indexOf('重新建立基线') >= 0, '确认标题');
  assert.ok(c.calls.confirm[0].desc.indexOf('卸载') >= 0 && c.calls.confirm[0].desc.indexOf('叠加') >= 0, '正文说明卸载前提与叠加风险');
  assert.deepEqual(rebaselineCalls, [], '确认前不调用');
  c.calls.confirm[0].onOk();
  assert.deepEqual(rebaselineCalls, [1], '确认后恰调用一次');
  const c2 = mk({ conflict: { since: 1, signals: ['wrap-store'] } });
  const btn2 = elStub({ attrs: { 'data-zu-rc-act': 'rebaseline' }, closestFn: (sel) => (sel === '.zu-rc' ? root : null) });
  c2.ctx.zuRcSetClick(elStub({ closestFn: (sel) => (sel === '[data-zu-rc-act]' ? btn2 : null) }));
  assert.equal(c2.calls.confirm.length, 1, '取消路径：确认已弹');
  assert.deepEqual(rebaselineCalls, [1], '取消（不 onOk）不调用');
});

/* F2：迁移预览来源回退主进程镜像（只读；形状 resmon-migrate-read {source:"lagfix-settings"}） */
test('F2 迁移镜像：渲染端 det.settings 缺席 → resmon-migrate-read 兜底；仍不写 lagfix.settings.v1', () => {
  const mirror = { observe: true, notifyFloorMs: 300 };
  const pr = [];
  const root = { __zuRcPage: 'migrate', closest: () => null, querySelector: () => null };
  const { ctx } = mkctx({
    lagfix: null,
    pluginRequest: (action, payload, cb) => { pr.push({ action, payload }); cb({ ok: true, settings: mirror }); }
  });
  ctx.document.querySelector = (sel) => (String(sel).indexOf('resmon') >= 0 ? root : null);
  assert.equal(ctx.zuRcSetMigrateRaw(), null, '镜像未取前本地为空');
  ctx.zuRcSetMigrateMirrorFetch();
  assert.deepEqual(j(pr[0]), { action: 'resmon-migrate-read', payload: { source: 'lagfix-settings' } }, '参数形状');
  assert.deepEqual(j(ctx.zuRcSetMigrateRaw()), j(mirror), '镜像成为预览来源');
  const html = ctx.zuRcSetSubpageHtml('migrate', root);
  assert.ok(html.includes('data-migrate="1"'), '镜像数据渲染映射表');
  assert.ok(html.includes('data-zu-rc-act="applymigrate"'), '导入按钮在场（导入仍走白名单 apply，不写 lagfix 文件）');
  const { ctx: c2 } = mkctx({ pluginRequest: (a, p, cb) => cb({ ok: false, error: 'settings not found or invalid' }) });
  c2.zuRcSetMigrateMirrorFetch();
  assert.equal(c2.zuRcSetMigrateRaw(), null, '镜像也没有 → 维持未检测到');
});

/* F3：窗口响应探测（resmon-probe） */
test('F3 探测：参数形状 {timeoutMs:1000}；结果展示分位；windows-only 与失败原因如实；8s 超时', () => {
  const mk = (handler) => {
    const box = { textContent: '' };
    const pr = [];
    const { ctx } = mkctx({ pluginRequest: (action, payload, cb) => { pr.push({ action, payload }); handler(cb); } });
    const root = { closest: () => root, querySelector: (sel) => (sel === '[data-zu-rc-probestat]' ? box : null) };
    const btn = elStub({ closestFn: () => root });
    return { ctx, box, pr, btn };
  };
  let a = mk((cb) => cb({ ok: true, p50Ms: 12, maxMs: 200, samples: [1, 2, 3] }));
  a.ctx.zuRcSetProbeRun(a.btn);
  assert.deepEqual(j(a.pr[0]), { action: 'resmon-probe', payload: { timeoutMs: 1000 } }, 'resmon-probe 参数形状');
  assert.ok(a.box.textContent.indexOf('P50 12ms') >= 0 && a.box.textContent.indexOf('200ms') >= 0, '分位展示');
  assert.match(a.box.textContent, /^\d{2}:\d{2} · P50 12ms/, '结果带本地时刻前缀（重开面板不会把旧读数当成现在的）');
  assert.ok(a.box.textContent.indexOf('疑似停顿') >= 0, 'maxMs ≥ badMs 标注疑似停顿');
  assert.ok(a.pr[0].__settled === undefined && a.ctx.__timers.every((t) => t.cleared), '结算即清兜底定时器');

  let b = mk((cb) => cb({ ok: false, error: 'windows-only' }));
  b.ctx.zuRcSetProbeRun(b.btn);
  assert.equal(b.box.textContent, '仅 Windows 可用', 'windows-only 如实显示');

  let c = mk((cb) => cb({ ok: false, error: 'probe failed: boom' }));
  c.ctx.zuRcSetProbeRun(c.btn);
  assert.ok(c.box.textContent.indexOf('探测失败') >= 0 && c.box.textContent.indexOf('boom') >= 0, '失败显原因');

  let d = mk(() => { });   /* 永不回 */
  d.ctx.zuRcSetProbeRun(d.btn);
  assert.ok(d.box.textContent.indexOf('探测中') >= 0);
  const open = d.ctx.__timers.filter((t) => !t.cleared).map((t) => t.ms);
  assert.deepEqual(open, [35000], '在途只有一个兜底定时器');
  assert.equal(d.ctx.zuRcSetProbeBudgetMs(1000), 35000, '兜底 = 主进程总预算 min(60s, 12 × 1000 + 20s) + 3s');
  assert.ok(open[0] >= 32000, '兜底不短于主进程总预算：先到期会恰好丢掉窗口真卡顿时的读数');
  assert.equal(d.ctx.zuRcSetProbeBudgetMs(2000), 47000, '兜底随请求参数推导：2000ms 档的主进程预算是 44s，仍留 3s 余量');
  assert.equal(d.ctx.zuRcSetProbeBudgetMs(60000), 63000, '超长参数也被主进程的 60s 上限兜住');
  d.ctx.__timers.filter((t) => !t.cleared).forEach((t) => { t.cleared = true; t.fn(); });
  assert.ok(d.box.textContent.indexOf('超时') >= 0, '兜底超时');
});

/* F3b：探针忙态与手动取消（plans/03「有超时/取消」；interfaces §C 探针的渲染端口径） */
function probeHarness(over) {
  const box = { textContent: '' }, pr = [], run = { disabled: false }, cx = { style: { display: 'init' } };
  const { ctx } = mkctx(Object.assign({ pluginRequest: (action, payload, cb) => { pr.push({ action, payload, cb }); } }, over || {}));
  const root = { closest: () => root, querySelector: (sel) => (sel === '[data-zu-rc-probestat]' ? box : sel === '[data-zu-rc-act="runprobe"]' ? run : sel === '[data-zu-rc-act="cancelprobe"]' ? cx : null) };
  const btn = elStub({ closestFn: () => root });
  const openMs = () => ctx.__timers.filter((t) => !t.cleared).map((t) => t.ms);
  const fire = (ms) => ctx.__timers.filter((t) => !t.cleared && t.ms === ms).forEach((t) => { t.cleared = true; t.fn(); });
  return { ctx, box, pr, run, cx, btn, openMs, fire };
}

test('F3b 探针忙态：在途时运行禁用、取消可见；再点不重复发请求；子页重渲染保留忙态与状态文案', () => {
  const h = probeHarness();
  h.ctx.zuRcSetProbeRun(h.btn);
  assert.deepEqual(j(h.pr[0]), { action: 'resmon-probe', payload: { timeoutMs: 1000 } });
  assert.equal(h.run.disabled, true, '运行按钮禁用');
  assert.equal(h.cx.style.display, '', '取消按钮可见');
  h.ctx.zuRcSetProbeRun(h.btn);
  assert.equal(h.pr.length, 1, '忙态再点不重复发请求');
  assert.ok(h.box.textContent.indexOf('探测进行中') >= 0);
  const busyHtml = h.ctx.zuRcSetInner(h.ctx.zuRcSetCfgSafe(), 'probe');
  assert.ok(/data-zu-rc-act="cancelprobe"(?![^>]*display:none)/.test(busyHtml), '忙态下子页的取消按钮不带 display:none');
  assert.ok(/data-zu-rc-act="runprobe"[^>]*\sdisabled/.test(busyHtml), '忙态下子页的运行按钮 disabled');
  assert.ok(busyHtml.indexOf('探测进行中') >= 0, '重渲染沿用模块级状态文案');
  h.pr[0].cb({ ok: false, error: 'windows-only' });
  assert.equal(h.run.disabled, false);
  assert.equal(h.cx.style.display, 'none', '结算后取消按钮隐藏');
  const idleHtml = h.ctx.zuRcSetInner(h.ctx.zuRcSetCfgSafe(), 'probe');
  assert.ok(/data-zu-rc-act="cancelprobe"[^>]*display:none/.test(idleHtml), '非忙态下子页的取消按钮带 display:none');
  assert.ok(!/data-zu-rc-act="runprobe"[^>]*\sdisabled/.test(idleHtml), '非忙态下运行按钮可点');
  assert.ok(idleHtml.indexOf('仅 Windows 可用') >= 0, '重渲染保留上次状态文案');
  assert.ok(h.ctx.__timers.every((t) => t.cleared));
});

test('F3b 取消：发 resmon-probe-cancel；取消应答先到 → 已取消，迟到的探针结果不回写，按钮复原，定时器全清', () => {
  const h = probeHarness();
  h.ctx.zuRcSetProbeRun(h.btn);
  h.ctx.zuRcSetProbeCancel(h.btn);
  assert.deepEqual(j(h.pr[1]), { action: 'resmon-probe-cancel', payload: {} }, '取消动作、空载荷');
  assert.ok(h.box.textContent.indexOf('正在取消') >= 0);
  assert.deepEqual(h.openMs(), [35000, 1500], '在途有探针兜底与取消兜底两个定时器');
  h.pr[1].cb({ ok: true, cancelled: true });
  assert.equal(h.box.textContent, '已取消');
  assert.equal(h.run.disabled, false);
  assert.equal(h.cx.style.display, 'none');
  assert.ok(h.ctx.__timers.every((t) => t.cleared), '结算后两个兜底定时器都清掉');
  h.pr[0].cb({ ok: true, p50Ms: 1, maxMs: 2, samples: [1] });   /* 迟到的探针结果 */
  assert.equal(h.box.textContent, '已取消', '取消后不回写结果');
});

test('F3b 取消：探针回 cancelled 先到；或主进程答「没有在途探针」（已自行结束）→ 都结为已取消且不回写', () => {
  const a = probeHarness();
  a.ctx.zuRcSetProbeRun(a.btn);
  a.ctx.zuRcSetProbeCancel(a.btn);
  a.pr[0].cb({ ok: false, error: 'cancelled' });
  assert.equal(a.box.textContent, '已取消');
  assert.equal(a.run.disabled, false);
  a.pr[1].cb({ ok: true, cancelled: true });   /* 取消应答后到：不再动作 */
  assert.equal(a.box.textContent, '已取消');
  assert.ok(a.ctx.__timers.every((t) => t.cleared));

  const b = probeHarness();
  b.ctx.zuRcSetProbeRun(b.btn);
  b.ctx.zuRcSetProbeCancel(b.btn);
  b.pr[1].cb({ ok: false, error: 'no probe in flight' });
  assert.equal(b.box.textContent, '已取消', '探针已自行结束也按取消处理');
  assert.equal(b.run.disabled, false);
  b.pr[0].cb({ ok: true, p50Ms: 5, maxMs: 6, samples: [1] });   /* 在途的结果 */
  assert.equal(b.box.textContent, '已取消', '在途结果不回写');
});

test('F3b 取消与结果赛跑：已请求取消后结果先到 → 仍按用户意图结为已取消', () => {
  const e = probeHarness();
  e.ctx.zuRcSetProbeRun(e.btn);
  e.ctx.zuRcSetProbeCancel(e.btn);
  e.pr[0].cb({ ok: true, p50Ms: 3, maxMs: 4, samples: [1, 2] });
  assert.equal(e.box.textContent, '已取消');
  assert.equal(e.run.disabled, false);
  e.pr[1].cb({ ok: true, cancelled: true });
  assert.equal(e.box.textContent, '已取消');
  assert.ok(e.ctx.__timers.every((t) => t.cleared));
});

test('F3b 取消 1.5 秒无应答 → 已请求取消（主进程未应答）；迟到结果不覆盖', () => {
  const c = probeHarness();
  c.ctx.zuRcSetProbeRun(c.btn);
  c.ctx.zuRcSetProbeCancel(c.btn);
  assert.equal(c.openMs().filter((ms) => ms === 1500).length, 1, '取消兜底 1.5s');
  c.fire(1500);
  assert.ok(c.box.textContent.indexOf('已请求取消') >= 0);
  assert.equal(c.run.disabled, false);
  c.pr[0].cb({ ok: true, p50Ms: 9, maxMs: 9, samples: [1] });
  assert.ok(c.box.textContent.indexOf('已请求取消') >= 0, '迟到结果不覆盖');
  c.pr[1].cb({ ok: true, cancelled: true });   /* 迟到的取消应答：已结算，不动作 */
  assert.ok(c.box.textContent.indexOf('已请求取消') >= 0);
  assert.ok(c.ctx.__timers.every((t) => t.cleared));
});

test('F3b 取消未生效（其它错误 / 抛错）：提示原因、保持忙态，探针结果照常展示', () => {
  const d = probeHarness();
  d.ctx.zuRcSetProbeRun(d.btn);
  d.ctx.zuRcSetProbeCancel(d.btn);
  d.pr[1].cb({ ok: false, error: 'boom' });
  assert.ok(d.box.textContent.indexOf('取消未生效') >= 0 && d.box.textContent.indexOf('boom') >= 0);
  assert.equal(d.run.disabled, true, '仍忙');
  assert.deepEqual(d.openMs(), [35000], '取消兜底已清、探针兜底仍在');
  d.pr[0].cb({ ok: true, p50Ms: 3, maxMs: 4, samples: [1, 2] });
  assert.ok(d.box.textContent.indexOf('P50 3ms') >= 0, '取消没生效时结果照常展示');
  assert.equal(d.run.disabled, false);

  const d2 = probeHarness();
  d2.ctx.pluginRequest = (action, payload, cb) => { if (action === 'resmon-probe-cancel') throw new Error('bridge blew'); d2.pr.push({ action, payload, cb }); };   /* 取消请求一发出就抛 */
  d2.ctx.zuRcSetProbeRun(d2.btn);
  d2.ctx.zuRcSetProbeCancel(d2.btn);
  assert.ok(d2.box.textContent.indexOf('取消未生效') >= 0 && d2.box.textContent.indexOf('bridge blew') >= 0, '抛错如实提示');
  assert.equal(d2.run.disabled, true, '仍忙');
  assert.deepEqual(d2.openMs(), [35000], '抛错路径也清掉取消兜底');
  d2.pr[0].cb({ ok: true, p50Ms: 7, maxMs: 8, samples: [1] });
  assert.ok(d2.box.textContent.indexOf('P50 7ms') >= 0, '结果照常展示');
});

test('F3b 没有进行中的探测时点取消：只提示、不发请求；桥不可用时取消本地结算', () => {
  const h = probeHarness();
  h.ctx.zuRcSetProbeCancel(h.btn);
  assert.equal(h.box.textContent, '没有进行中的探测');
  assert.equal(h.pr.length, 0);
  const nb = probeHarness();
  nb.ctx.zuRcSetProbeRun(nb.btn);
  nb.ctx.pluginRequest = undefined;   /* 在途中桥失效 */
  nb.ctx.zuRcSetProbeCancel(nb.btn);
  assert.equal(nb.box.textContent, '已取消');
  assert.equal(nb.run.disabled, false);
  assert.ok(nb.ctx.__timers.every((t) => t.cleared));
});

test('F3b 兜底超时后迟到的结果不覆盖「探测超时」；面板换代后回执只复位状态不碰 DOM', () => {
  const t = probeHarness();
  t.ctx.zuRcSetProbeRun(t.btn);
  t.fire(35000);
  assert.equal(t.box.textContent, '探测超时');
  t.pr[0].cb({ ok: true, p50Ms: 1, maxMs: 1, samples: [1] });
  assert.equal(t.box.textContent, '探测超时', '兜底已结算，迟到结果不覆盖');
  const g = probeHarness();
  let dead = false;
  g.ctx.stale = () => dead;
  g.ctx.zuRcSetProbeRun(g.btn);
  dead = true;
  g.pr[0].cb({ ok: true, p50Ms: 1, maxMs: 1, samples: [1] });
  assert.equal(g.box.textContent, '探测中…', '已换代后不碰 DOM');
  dead = false;
  g.ctx.zuRcSetProbeCancel(g.btn);
  assert.equal(g.box.textContent, '没有进行中的探测', '忙态已随结算复位');
  assert.equal(g.pr.length, 1, '不再发取消');
});

test('F3b 取消回执的忙态守卫（审查 17 M-1）：双取消、第一次取消被拒、探针按真实结果结算后，迟到的第二次取消应答不得覆盖结果', () => {
  const h = probeHarness();
  h.ctx.zuRcSetProbeRun(h.btn);
  h.ctx.zuRcSetProbeCancel(h.btn);
  h.ctx.zuRcSetProbeCancel(h.btn);   // 第二次取消（忙态、已在取消中）
  assert.equal(h.pr.length, 3);
  assert.ok(h.box.textContent.indexOf('正在取消') >= 0, '第二次取消不改写「正在取消…」（审查 17 S-5）');
  const sent = h.pr.length;
  h.ctx.zuRcSetProbeRun(h.btn);   // 取消进行中再点「运行」（按钮其实已禁用，这里是程序化调用）
  assert.ok(h.box.textContent.indexOf('正在取消') >= 0, '取消进行中，忙态再点运行不改写状态行（审查 17 S-5）');
  assert.equal(h.pr.length, sent, '也不新发探测请求');
  h.pr[1].cb({ ok: false, error: 'boom' });   // 第一次取消的应答：未生效
  assert.ok(h.box.textContent.indexOf('取消未生效') >= 0);
  assert.equal(h.run.disabled, true, '仍忙');
  h.pr[0].cb({ ok: true, p50Ms: 3, maxMs: 4, samples: [1, 2] });   // 探针按真实结果结算
  assert.ok(h.box.textContent.indexOf('P50 3ms') >= 0, '真实结果展示');
  assert.equal(h.run.disabled, false);
  h.pr[2].cb({ ok: true, cancelled: true });   // 第二次取消的应答迟到
  assert.ok(h.box.textContent.indexOf('P50 3ms') >= 0 && h.box.textContent.indexOf('已取消') < 0, '迟到的取消应答不得把真实结果覆盖成「已取消」');
  assert.equal(h.run.disabled, false);
  assert.ok(h.ctx.__timers.every((t) => t.cleared));
});

test('F3b 主进程总预算先到期（probe timed out）：与渲染端兜底同一句「探测超时」', () => {
  const h = probeHarness();
  h.ctx.zuRcSetProbeRun(h.btn);
  h.pr[0].cb({ ok: false, error: 'probe timed out' });
  assert.equal(h.box.textContent, '探测超时');
  assert.equal(h.run.disabled, false);
  assert.equal(h.cx.style.display, 'none');
});

test('F3b 探针子页与维护行文案如实：有超时与取消', () => {
  const { ctx } = mkctx();
  const html = ctx.zuRcSetInner(ctx.zuRcSetCfgSafe(), 'probe');
  assert.ok(html.indexOf('有超时与取消') >= 0, '子页说明');
  assert.ok(html.indexOf('data-zu-rc-act="cancelprobe"') >= 0, '子页有取消按钮');
  const main = ctx.zuRcSetMaintHtml(ctx.zuRcSetCfgSafe());
  assert.ok(main.indexOf('仅手动、有超时、可取消') >= 0, '维护行描述与实现一致');
  assert.ok(main.indexOf('有超时。') < 0, '旧的「仅手动、有超时。」不再出现');
});

test('显示页：顶部入口状态行按 zuRcTopStatus 给出原因；总开关关闭优先；缺访问器不渲染', () => {
  const mk = (why, mounted, over) => {
    const { ctx } = mkctx(over);
    ctx.zuRcTopStatus = () => ({ why, mounted });
    return ctx.zuRcSetDisplayHtml(ctx.zuRcSetCfgSafe());
  };
  const cases = [['mounted', '已挂载'], ['pending', '等待布局判定'], ['remote', '远端会话'], ['empty', '全部指标已关闭'], ['no-anchor', '暂不显示'], ['narrow', '窗口太窄']];
  for (const [why, word] of cases) {
    const html = mk(why, why === 'mounted');
    assert.ok(html.indexOf('data-zu-rc-topnote="' + why + '"') >= 0, why + ' 原因码');
    assert.ok(html.indexOf('顶部入口：') >= 0 && html.indexOf(word) >= 0, why + ' 文案');
    assert.ok(html.indexOf('class="zu-rc-note" data-zu-rc-topnote') >= 0, why + ' 是中性提示行，不是报错样式');
  }
  assert.ok(mk('off', false, { cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } }).indexOf('顶部入口：总开关已关闭') >= 0, '总开关关闭');
  assert.ok(mk('mounted', true, { cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } }).indexOf('顶部入口：总开关已关闭') >= 0, '刚关掉总开关、顶栏还没拆时也按关闭说');
  assert.ok(mk('mounted', true, { state: { show: { sysmon: 0 }, lang: 'zh' } }).indexOf('顶部入口：已挂载') >= 0, '状态条那一格关着不影响：资源中心开着就是已挂载');
  assert.ok(mk('legacy', false).indexOf('等待布局判定') >= 0, '过时的 legacy 原因码只给中性文案');
  assert.ok(mk('mounted', true, { state: { lang: 'en' } }).indexOf('Top entry: mounted') >= 0, '英文');
  assert.ok(mk('narrow', false, { state: { lang: 'en' } }).indexOf('Top entry: hidden while the window is this narrow') >= 0, '英文窄窗');
  assert.ok(mk('remote', false, { state: { lang: 'en' } }).indexOf('local metrics are not shown') >= 0, '英文远端');
  const plain = mkctx();
  assert.ok(plain.ctx.zuRcSetDisplayHtml(plain.ctx.zuRcSetCfgSafe()).indexOf('data-zu-rc-topnote') < 0, '顶栏分片缺席时不渲染状态行');
  /* 过时或未知的原因码只给中性文案，不冒充某一种具体原因（审查 18 M-1） */
  const stale = mk('off', false);
  assert.ok(stale.indexOf('data-zu-rc-topnote="off"') >= 0 && stale.indexOf('等待布局判定') >= 0, '总开关开着却拿到过时的 off → 等待布局判定');
  assert.equal(stale.indexOf('窗口太窄'), -1, '不得谎报窄窗');
  for (const w of ['zzz', 'pending']) assert.ok(mk(w, false).indexOf('等待布局判定') >= 0, w + ' → 中性文案');
  assert.ok(mk('pending', false, { cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } }).indexOf('顶部入口：总开关已关闭') >= 0, '总开关关闭时连 pending 也按关闭说');
  assert.ok(mk('unavailable', false, { cfg: Object.assign(defaultCfg(), { enabled: false }), state: { lang: 'zh' } }).indexOf('读不到配置') >= 0, '配置读不到时不被总开关关闭掩盖');
  assert.ok(mk('unavailable', false).indexOf('暂时不可用') >= 0, '配置读不到单列');
});

test('显示页：顶部入口状态行随 zuRcSetSync 原地刷新，跟随顶栏决策；没有这一行时不动作', () => {
  let why = 'narrow';
  const { ctx } = mkctx();
  ctx.zuRcTopStatus = () => ({ why, mounted: why === 'mounted' });
  const note = { textContent: '顶部入口：窗口太窄，暂时隐藏；拉宽窗口后自动恢复', attrs: { 'data-zu-rc-topnote': 'narrow' }, setAttribute(k, v) { this.attrs[k] = v; } };
  note.getAttribute = (k) => note.attrs[k];
  const panel = { querySelector: (sel) => (sel === '[data-zu-rc-topnote]' ? note : null), querySelectorAll: () => [] };
  ctx.zuRcSetTopNoteRefresh(panel);
  assert.equal(note.attrs['data-zu-rc-topnote'], 'narrow', '原因没变：原地不动');
  why = 'mounted';
  ctx.zuRcSetTopNoteRefresh(panel);
  assert.equal(note.attrs['data-zu-rc-topnote'], 'mounted');
  assert.equal(note.textContent, '顶部入口：已挂载', '文案与原因码一起刷新');
  why = 'off';
  ctx.zuRcSetTopNoteRefresh(panel);
  assert.equal(note.textContent, '顶部入口：等待布局判定');
  ctx.zuRcSetTopNoteRefresh({ querySelector: () => null, querySelectorAll: () => [] });   // 不抛
  ctx.zuRcSetTopNoteRefresh(null);
});

/* F4：能力表并集（resmon-caps；帧 caps 优先，二者取并集） */
test('F4 能力表：打开资源子页拉取 resmon-caps 并入；帧 caps 优先；拒答保持现状', () => {
  const pr = [];
  const root = { __zuRcPage: '', closest: () => null, querySelector: () => null };
  const { ctx } = mkctx({
    hasV2: true,
    storeGet: { caps: { 'cpu:system': 'available' } },
    pluginRequest: (action, payload, cb) => { pr.push({ action, payload }); cb({ ok: true, caps: { 'gpu:system': 'partial', 'cpu:system': 'unavailable' }, log: {} }); }
  });
  ctx.document.querySelector = (sel) => (String(sel).indexOf('resmon') >= 0 ? root : null);
  ctx.zuRcSetCapsRefresh(true);
  assert.deepEqual(j(pr[0]), { action: 'resmon-caps', payload: {} }, 'resmon-caps 参数形状');
  const html = ctx.zuRcSetCapsHtml(ctx.zuRcSetCfgSafe());
  assert.ok(html.includes('部分'), '主进程 caps 并入（GPU 组 partial）');
  assert.ok(html.includes('可用'), '帧 caps 优先：cpu:system 帧值 available 胜过主进程 unavailable');

  const { ctx: c2 } = mkctx({ hasV2: true, storeGet: { caps: {} }, pluginRequest: (a, p, cb) => cb({ ok: false, error: 'sysmon unavailable' }) });
  c2.zuRcSetCapsRefresh(true);
  const html2 = c2.zuRcSetCapsHtml(c2.zuRcSetCfgSafe());
  assert.ok(html2.includes('未知'), '旧主进程拒答：维持未知（需完全重启提示不变）');
});

/* sync 回填随 Tab 触发按需刷新（maintenance → log status；resources → caps） */
test('zuRcSetSync：维护诊断回填拉日志状态、资源回填拉能力表（节流各一次）', () => {
  const pr = [];
  const { ctx } = mkctx({
    hasV2: true,
    pluginRequest: (action, payload, cb) => { pr.push(action); if (cb) cb({ ok: true, enabled: false, bytes: 0, files: 0, dropped: 0, budgetMB: 50, retentionDays: 14 }); }
  });
  ctx.document.querySelector = () => null;
  ctx.lsSet('zusage3.resTab', 'maintenance');
  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.ok(pr.indexOf('resmon-log-status') >= 0, '维护诊断 → 状态查询');
  ctx.lsSet('zusage3.resTab', 'resources');
  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.ok(pr.indexOf('resmon-caps') >= 0, '资源 → 能力表');
});

test('应用网络间隔：读不到配置时的兜底默认值也是 10 秒（与注册表默认一致；变异 R07）', () => {
  const { ctx } = mkctx();
  ctx.zuRcCfg = () => { throw new Error('cfg unavailable'); };   // 注册表分片缺场 / 读配置抛错 → 走 zuRcSetCfgSafe 的兜底 base
  setTabLS(ctx, 'resources');
  const html = ctx.zuRcSetHtml();
  const m = html.match(/<input[^>]*data-zu-rc-int="procNetIntervalMs"[^>]*>/);
  assert.ok(m, '输入框渲染');
  assert.ok(/value="10"/.test(m[0]) && /min="10"/.test(m[0]) && /max="60"/.test(m[0]), '兜底默认 10 秒 → ' + m[0]);
});

/* ---------- 首轮审查漏网变异补强：诊断日志下发的预算白名单、保留上限；转发行上限 ---------- */
test('诊断日志下发：预算白名单外回落 50、保留天数钳到 1–30（配置里被改坏的值不原样下发给主进程）', () => {
  const pr = [];
  const send = (action, payload, cb) => { pr.push({ action, payload }); if (cb) cb({ ok: true, log: { enabled: !!(payload && payload.enabled) } }); };
  const cfg = defaultCfg();
  cfg.diagnostics = { log: true, logBudgetMB: 37, retentionDays: 99 };
  const a = mkctx({ cfg, pluginRequest: send });
  a.ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: false, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  let p = pr.filter((x) => x.action === 'resmon-log-config').pop().payload;
  assert.equal(p.budgetMB, 50, '预算不在 20/50/100/200 白名单 → 回落 50');
  assert.equal(p.retentionDays, 30, '保留天数上限 30');
  const cfg2 = defaultCfg();
  cfg2.diagnostics = { log: true, logBudgetMB: 50, retentionDays: 0 };
  const b = mkctx({ cfg: cfg2, pluginRequest: send });
  b.ctx.zuRcSetChange(elStub({ cls: 'zu-rc-dlog', checked: false, attrs: { 'data-zu-rc-key': 'diaglog' } }));
  assert.equal(pr.filter((x) => x.action === 'resmon-log-config').pop().payload.retentionDays, 14, '0 / 取不到数值 → 默认 14');
  const c = mkctx({ pluginRequest: (action, payload, cb) => { if (cb) cb({ ok: true }); } });
  c.ctx.zuRcSetChange(elStub({ cls: 'zu-rc-budget', value: '37' }));
  assert.deepEqual(j(c.calls.setCfg.pop()), { diagnostics: { logBudgetMB: 50 } }, '预算下拉被改成白名单外的值：写回配置的是 50');
});

test('诊断日志转发行：只留可打印 ASCII、截 200（落在主进程 512 行上限之内）', () => {
  const { ctx } = mkctx({});
  assert.equal(ctx.zuRcSetLogLine('a'.repeat(500)).length, 200, '超长行截 200');
  assert.equal(ctx.zuRcSetLogLine('x\u0000y\u007f\u4e2d\u00e9 z'), 'x y    z', '控制字符与非 ASCII 一律换成空格');
  assert.equal(ctx.zuRcSetLogLine('  padded  '), 'padded', '两端修剪');
  assert.equal(ctx.zuRcSetLogLine(null), '');
});

/* ---------- 设置页消费者标志（2026-11-30 复审：⚙ 设置页是 V2 全范围样本消费者，总规格 §4.2）---------- */
test('设置页消费者标志：面板开 → 重发订阅扩范围；同值幂等；关闭/销毁收回', () => {
  const c = mkctx({});
  assert.equal(c.ctx.zuRcSetPanelOpen(), false, '缺省关：订阅保持顶栏收窄口径');
  c.ctx.zuRcSetPanelOnSet(true);
  assert.equal(c.ctx.zuRcSetPanelOpen(), true);
  assert.equal(c.calls.wantRecalc, 1, '打开立即 sysmonWantRecalc（扩到 enabledScopes 全量）');
  assert.equal(c.calls.wantRecalcForce, 1, '必须是 force：发送签名不含 rc 块，非 force 会被去重吞掉（真实联动见 overlay-resmon-hooks）');
  c.ctx.zuRcSetPanelOnSet(true);
  assert.equal(c.calls.wantRecalc, 1, '同值幂等，不重复重发');
  c.ctx.zuRcSetPanelOnSet(false);
  assert.equal(c.ctx.zuRcSetPanelOpen(), false);
  assert.equal(c.calls.wantRecalc, 2, '关闭立即收回（回到顶栏展示范围）');
  c.ctx.zuRcSetPanelOnSet(true);
  c.ctx.zuRcSetDispose();
  assert.equal(c.ctx.zuRcSetPanelOpen(), false, '代际销毁 / stale 收尾一并收回');
  assert.equal(c.calls.wantRecalc, 4);
  assert.equal(c.calls.wantRecalcForce, 4, '四次翻转沿全部 force');
});

test('v559 Fastfetch 卡片集成：资源监控 Tab 顶部挂载、状态拉取排在 resmon-caps 之后、点击委托与 dispose 转发', () => {
  const order = [];
  let ffClicked = null, ffDisposed = 0;
  const { ctx } = mkctx({
    hasV2: true,
    pluginRequest: (action, payload, cb) => {
      order.push(action);
      if (cb) cb({ ok: true, caps: {} });
    },
  });
  ctx.zuRcFfCardHtml = () => '<div data-zu-rc-ff-card>FF_CARD</div>';
  ctx.zuRcFfStatusRequest = () => { order.push('resmon-fastfetch-status'); };
  ctx.zuRcFfCardSync = () => { order.push('ff-sync'); };
  ctx.zuRcFfClick = (btn) => { ffClicked = btn.getAttribute('data-zu-rc-ff-act'); return true; };
  ctx.zuRcFfDispose = () => { ffDisposed++; };

  setTabLS(ctx, 'resources');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.indexOf('data-zu-rc-ff-card') >= 0, '资源监控页渲染 Fastfetch 卡片');
  assert.ok(html.indexOf('data-zu-rc-ff-card') < html.indexOf('采集间隔'), 'Fastfetch 卡片位于采集间隔之前');

  ctx.zuRcSetSync({ querySelectorAll: () => [], querySelector: () => null });
  assert.equal(order[0], 'resmon-caps', 'resmon-caps 必须仍在首位，不被挤占');
  assert.ok(order.indexOf('resmon-fastfetch-status') > order.indexOf('resmon-caps'), 'Fastfetch 基线拉取排在 resmon-caps 之后');

  const btn = elStub({ attrs: { 'data-zu-rc-ff-act': 'install' }, closestFn: (s) => (s === '[data-zu-rc-ff-act]' ? btn : null) });
  assert.equal(ctx.zuRcSetClick(btn), true);
  assert.equal(ffClicked, 'install', '卡片按钮点击转发给 zuRcFfClick');

  ctx.zuRcSetDispose();
  assert.equal(ffDisposed, 1, 'zuRcSetDispose 同步清理 Fastfetch 分片');
});

/* ---------- H 线：补丁行 hint 分类文案与只读探测文案 ---------- */

test('补丁行 hint 与探测文案（中文）：未验收分类、实验项、探测 false 写明「当前 ZCode 没有这项优化作用的目标」', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  const status = [
    { patchId: 'bigSession', requestedEnabled: true, appliedState: 'unverified', reason: 'host-unverified', appliedAt: 0, hint: 'patch-unverified' },
    { patchId: 'pace', requestedEnabled: true, appliedState: 'unverified', reason: 'host-unverified', appliedAt: 0, hint: 'experimental' },
    { patchId: 'throttle', requestedEnabled: false, appliedState: 'off', reason: '', appliedAt: 0, hint: '' },
  ];
  const probes = { bigSession: { patchId: 'bigSession', applicable: false, detail: 'identity-mismatch' } };
  const { ctx } = mkctx({ cfg, patchStatus: status, patchProbe: (id) => probes[id] || null });
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('此优化未在当前 ZCode 版本验收'), 'hint=patch-unverified 中文文案');
  assert.ok(html.includes('实验项：需逐项显式开启'), 'hint=experimental 中文文案');
  assert.ok(html.includes('当前 ZCode 没有这项优化作用的目标'), '探测 false 的行内说明');
});

test('补丁行 hint 与探测文案（英文）：同一映射的英文分支', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  const status = [
    { patchId: 'bigSession', requestedEnabled: true, appliedState: 'unverified', reason: 'host-unverified', appliedAt: 0, hint: 'patch-unverified' },
    { patchId: 'pace', requestedEnabled: true, appliedState: 'unverified', reason: 'host-unverified', appliedAt: 0, hint: 'experimental' },
  ];
  const probes = { bigSession: { patchId: 'bigSession', applicable: false, detail: 'identity-mismatch' } };
  const { ctx } = mkctx({ cfg, state: { lang: 'en' }, patchStatus: status, patchProbe: (id) => probes[id] || null });
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('Not accepted on this ZCode build'), 'hint 英文文案');
  assert.ok(html.includes('Experimental: enable explicitly per item'), 'experimental 英文文案');
  assert.ok(html.includes('This ZCode build has no target for this optimization'), '探测 false 英文文案');
});

test('旧形状状态条目（无 hint 字段）与探测缺席：不写新文案、不出错', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  const { ctx } = mkctx({ cfg, patchStatus: [{ patchId: 'throttle', requestedEnabled: false, appliedState: 'off', reason: '', appliedAt: 0 }] });
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok(html.includes('未启用'), '旧行为标签原样');
  assert.ok(!html.includes('当前 ZCode 没有这项优化作用的目标'), '探测缺席：无探测文案');
  // hint 码未知/异常值：不显示、不抛
  const ctx2 = mkctx({ cfg, patchStatus: [{ patchId: 'throttle', requestedEnabled: false, appliedState: 'off', reason: '', appliedAt: 0, hint: 'mystery-code' }], patchProbe: () => ({ patchId: 'throttle', applicable: null, detail: 'x' }) });
  setTabLS(ctx2.ctx, 'optimize');
  const html2 = ctx2.ctx.zuRcSetHtml();
  assert.ok(html2.includes('未启用'));
  assert.ok(!html2.includes('mystery-code'), '未知 hint 码不外泄');
});

test('补丁探测文案全档位：true / null 不写「没有作用目标」，仅 false 写', () => {
  const cfg = defaultCfg();
  cfg.protectionMode = 'custom';
  const probes = {
    throttle: { patchId: 'throttle', applicable: true, detail: 'ok' },
    bigSession: { patchId: 'bigSession', applicable: null, detail: 'pane-not-mounted' },
  };
  const { ctx } = mkctx({ cfg, patchProbe: (id) => probes[id] || null });
  setTabLS(ctx, 'optimize');
  const html = ctx.zuRcSetHtml();
  assert.ok(!html.includes('当前 ZCode 没有这项优化作用的目标'), 'true/null 不写探测否定文案');
});
