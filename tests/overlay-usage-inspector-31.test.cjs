'use strict';
/* tests/overlay-usage-inspector-31.test.cjs —— Usage Inspector 3.1 全新契约测试（A08b 独占文件）。
 * v712：缓存命中率展示裁决「展示实际」——跨档/触界场景一律两位小数实际值（向下截断），不再用 <N% 约等形态。
 * 覆盖 contracts/contract.json + 05_ACCEPTANCE.md G01–G12 必测矩阵：
 *   G01 三密度×五范围一致性（差异仅 data-zu-density 与模型 3/6/8、项目 3/5/8 切片）
 *   G02 statCacheEval 全 18 契约向量 + 近边界/NaN/Infinity + 构成条连续 raw 宽度 + 第 2 瓦片独立
 *   G03 statIntervalOf 两端/单缺/双缺/逆序/非法 + FATAL.statTimeInvalid + 无 Date.now + 页脚/竖线/标签清除
 *   G05/G06 活动摘要 representedMetricIds 去重与来源完整性（fallback 占位 0、provider、截断不冒充）
 *   G07 范围说明弹层可访问性（.zu-scope-btn/.zu-scope-pop 独立于放大镜、真实事件、statScopeEsc 焦点归还）
 *   G08/G09 Tab 收敛与偏好迁移（本地视图解耦图表能力、旧键幂等迁移、effective fallback 不抹保存项、无身份持久化）
 *   G10 E03 真实事件序列防回归锁（pointerdown→pointerup→click 一次有效提交一次切换；合成 click、键盘、
 *        右键、all_projects projTipRebuildNow、图表 unpick/drill chips 单次提交）
 *   G11 费用 fail-closed（关费清费用字段/排序/计价覆盖，保留缓存）+ 模型 1/3/6/8/20 排序展开
 *   G12 默认打开/切密度/切主题零 usage-detail-chart 查询（T22）
 * 装配与 tests/overlay-stat-density.test.cjs 同族：node:test + node:assert/strict + vm + helpers/overlay-extract.cjs；
 * 真实 DOM 事件链复用 tests/helpers/pc4-dom.cjs 极小 DOM 桩（HTML 解析 + 选择器 + 冒泡 fire）。
 * 全部用例同步执行：零固定 sleep；元素存在性一律 assert.ok 先行，防差分炸弹。 */

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');
const { makeDoc, parseHtml } = require('./helpers/pc4-dom.cjs');

/* ---------- 源切片（与渲染族既有测试同锚点） ---------- */
const BAND = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const FORMATTERS = readOverlayPart('00-ui-c-formatters.js');
const BARHELP = getNamedSlice('barOrderHelpers');
const SMALL = sliceOverlay('    function fmtStart(', '    function ioc(');
const BIG = sliceOverlay('    function ttEsc(', '    function stubFor(');
const WIRE = sliceOverlay('    tip.addEventListener("pointerdown", statSortActivate);',
  '    tip.addEventListener("focusout", statChartHighlight);', { includeEnd: true });
const TIME_SLICE = sliceOverlay('    function statIntervalOf(', '    /* 活动摘要构建器');
const SRC07 = readOverlayPart('07-instance-render-and-tips.js');
const SRC06 = readOverlayPart('06-instance-dom-and-styles.js');

/* ---------- 夹具（合成数据，与 contracts 契约字段名一致） ---------- */
const T0 = 1690000000000;   // 任一历史毫秒时间戳（非 Date.now 依赖）
const modelsN = (n, extra) => Array.from({ length: n }, (_, i) => Object.assign({
  model: 'pm-' + i, requests: 2, total: 1000 * (n - i), cost_usd: 0.01 * (n - i),
  cache_write: 0, avg_tps: 10 + i,
}, extra || {}));
function baseData() {
  return {
    session: {
      sid: 's1', turns: 3, requests: 4, total: 5000, input: 4000, output: 1000,
      cache_read: 3000, cache_write: 20, avg_tps: 42.5, cost_usd: 0.8,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200,
      started: T0, last_at: T0 + 3600000,
      models: modelsN(6), models_total: 6,
      tools_source: 'aggr', tool_calls: 3, retries: 2, tool_errors: 1,
      tools: { errors: 1 },
      project: {
        started: T0 - 86400000, last_at: T0 - 3600000, total: 9000, input: 6000, output: 3000,
        cache_read: 2000, cache_write: 10, cost_usd: 0.8, sessions: 2, turns: 12, requests: 8,
        tool_calls: 1, retries: 0, avg_duration_ms: 1200, avg_ttft_ms: 500, duration_ms: 4000,
        models: modelsN(12), models_total: 12, project_id: 'p1', directory: '/w', name: 'P',
      },
    },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900, cache_write: 30,
      reasoning: 60, tps: 55.5, cost_usd: 0.25, started: T0, ended: T0 + 60000,
      avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      tools_source: 'turn_usage', tool_calls: 3, retries: 2, tool_errors: 1,
      models: modelsN(2), turn_id: 'turn-1',
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, cache_write: 40, requests: 5,
      turns: 2, sessions: 1, avg_tps: 30, cost_usd: 1.5,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      started: T0, last_at: T0 + 7200000, models: modelsN(4),
    },
    last: { tps: 0 },
    tools: { total: 5, errors: 1, list: [{ name: 'Bash', count: 3, duration_ms: 1200, errors: 1 }] },
    code: { add: 10, del: 2, files: 3 },
  };
}
function allProjects(over) {
  return Object.assign({
    total: 50000, input: 40000, output: 10000, cache_read: 30000, cache_write: 100, cost_usd: 5,
    sessions: 9, turns: 40, requests: 60, tool_calls: 11, retries: 1,
    avg_duration_ms: 1000, avg_ttft_ms: 500, duration_ms: 9000,
    started: T0 - 3 * 86400000, last_at: T0,
    models: modelsN(8), models_total: 8,
    projects: Array.from({ length: 12 }, (_, i) => (
      { name: 'proj-' + i, directory: '/w/proj-' + i, total: 5000 - i * 10, requests: 5, cost_usd: 0.1 })),
    projects_total: 12,
  }, over || {});
}

/* ---------- 沙箱装配 ---------- */
const noStyle = s => String(s).replace(/<style>[\s\S]*?<\/style>/g, '');
const stripDensity = s => String(s).replace(/ data-zu-density="[^"]+"/g, '');

function mkSandbox(opts) {
  opts = opts || {};
  const ls = {
    store: Object.assign({}, opts.lsSeed || {}), setCalls: 0,
    getItem(k) { return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; },
    setItem(k, v) { this.store[k] = String(v); this.setCalls++; },
    removeItem(k) { delete this.store[k]; },
  };
  const calls = { render: 0, projRebuild: 0, hideTip: 0, drawTip: 0, prefSave: 0, drill: 0, chartRender: 0, detailOpen: 0 };
  const doc = makeDoc().doc;
  const seed = {
    state: Object.assign({
      lang: 'zh', cost: opts.cost === false ? 0 : 1, theme: 'dark', density: opts.density || 'standard',
      show: { turn: true, win: true, today: true, proj: true, tools: true }, data: opts.stateData || {},
    }, opts.state || {}),
    L: opts.en ? (zh, en) => en : (zh) => zh,
    fmt: v => String(v || 0), countFmt: v => String(v || 0),
    sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
    shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
    zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
    lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
    FXQ_ICON: '<svg class="tip-fxq"></svg>', zuIcon: n => '<svg data-ico="' + n + '"></svg>',
    /* v716：趋势视图骨架走统一标记（05-view 真实实现不在本切片），桩同 lifecycle 套件 */
    zuChartLoadingMarkup: (tr, ranks) => 'skeleton:ranks' + ranks,
    pickedSid: 's1', REMOTE_IDENTITY_RE: /@ssh:/,
    api: { getScope: opts.apiScope || (() => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' })) },
    localStorage: ls, document: doc,
    window: {
      __zusagePluginRequests: [],
      __zusagePluginState: { usageChart: opts.usageChart !== false },
      __zusageUsageDetail: { opens: [], open() { this.opens.push(arguments); calls.detailOpen++; } },
    },
    main: { querySelectorAll: () => [] }, tipFor: null,
    listenGlobal: (t, ty, f) => { t.addEventListener(ty, f); return () => {}; },
    FATAL: {}, mobileMode: !!opts.mobile,
    positionTip: () => {}, fitModelNames: () => {},
    hideTip: () => { calls.hideTip++; },
    drawTip: () => { calls.drawTip++; },
    render: () => { calls.render++; },
    projTipRebuildNow: () => { calls.projRebuild++; },
  };
  const ctx = vm.createContext(seed);
  vm.runInContext(BAND, ctx, { filename: '31-band.js' });
  vm.runInContext(FORMATTERS, ctx, { filename: '31-formatters.js' });
  vm.runInContext(BARHELP, ctx, { filename: '31-barhelp.js' });
  vm.runInContext(SMALL, ctx, { filename: '31-small.js' });
  vm.runInContext(BIG, ctx, { filename: '31-big.js' });
  const realSave = ctx.statAnaPrefSave;   // 函数声明的全局绑定：替换后内部调用点同样走到包装
  ctx.statAnaPrefSave = function (k, p) { calls.prefSave++; return realSave(k, p); };
  ctx.pickedSid = 's1';   // BIG 切片内 var pickedSid="" 装载期重初始化，装载后回填夹具归属
  return { ctx, ls, calls, doc, seed, FATAL: seed.FATAL };
}

function tipOf(sbx, data, variant) {
  const tips = sbx.ctx.html(data).tips.filter(Boolean)
    .map(t => (typeof t === 'string' ? t : (t && t.content) || ''));
  const tip = tips.find(t => t.indexOf('zu-stat-tip--' + variant + '"') >= 0);
  assert.ok(tip, variant + ' 卡渲染存在（防差分炸弹）');
  return noStyle(tip).replace(/^\x01/, '');
}
const extOf = tip => {
  const a = tip.indexOf('<div class="zu-ins-ext">');
  const b = tip.indexOf('<div class="zu-ana', a);
  assert.ok(a >= 0 && b > a, '扩展区存在且后随分析壳');
  return tip.slice(a, b);
};
const tabViews = tip => (tip.match(/data-zu-ana-view="([a-z]+)"/g) || [])
  .map(s => /"([a-z]+)"/.exec(s)[1]);
const mrRows = tip => (tip.match(/class="zu-mr-row/g) || []).length;

/* 把渲染好的卡挂进 pc4-dom 并接上生产事件委托（WIRE 切片） */
function mount(sbx, tipHtml) {
  const root = parseHtml(sbx.doc, noStyle(tipHtml).replace(/^\x01/, ''))[0];
  assert.ok(root, '卡根解析成功');
  sbx.doc.body.appendChild(root);
  root.style.display = 'block';
  sbx.ctx.tip = root;
  vm.runInContext(WIRE, sbx.ctx, { filename: '31-wire.js' });
  return root;
}
function press(sbx, el) {   // 真实浏览器一次点击的完整指针序列
  el.fire('pointerdown', { button: 0, pointerId: 1, isPrimary: true });
  el.fire('pointerup', { button: 0, pointerId: 1, isPrimary: true });
  el.fire('click', { button: 0, detail: 1 });
}

/* ==================== G01 三密度 × 五范围一致性 ==================== */

test('G01 三密度×五范围：核心五指标/扩展区瓦片序/构成条/分析入口全一致，差异仅 data-zu-density 与切片数', () => {
  for (const density of ['compact', 'standard', 'detail']) {
    const sbx = mkSandbox({ density });
    const d = baseData();
    for (const v of ['turn', 'session', 'today', 'project']) {
      const tip = tipOf(sbx, d, v);
      assert.match(tip, new RegExp('data-zu-density="' + density + '"'), v + ' 密度标记');
      /* 核心五指标（contract.core） */
      assert.match(tip, /Token 总用量/, v + ' 总量');
      assert.match(tip, />输入</, v + ' 输入');
      assert.match(tip, />输出</, v + ' 输出');
      assert.match(tip, /均速/, v + ' 均速');
      assert.match(tip, /title="预估费用"/, v + ' 估价（cost 开）');
      /* 输入缓存构成条三档均可见（v711 解耦） */
      assert.match(tip, /zu-comp-bar zu-comp-cache/, v + ' 缓存构成条');
      /* 扩展区第 1 瓦片=缓存命中率、第 2=缓存读取 */
      const ext = extOf(tip);
      assert.ok(ext.startsWith('<div class="zu-ins-ext"><div class="zu-ext-grid"><div class="zu-ext-tile zu-ext-hit"'), v + ' 第 1 瓦片=命中率');
      const iHit = ext.indexOf('缓存命中率');
      const iRead = ext.indexOf('缓存读取');
      assert.ok(iHit >= 0 && iRead > iHit, v + ' 第 2 瓦片=缓存读取');
      /* 分析 Tab 能力一致（图表能力开 → 本地视图 + 趋势） */
      assert.deepEqual(tabViews(tip), ['models', 'trend'], v + ' 分析 Tab 集合');
    }
    sbx.ctx.projTipScope = 'all';
    sbx.seed.state.data.all_projects = allProjects();
    const apTip = tipOf(sbx, d, 'project');
    assert.deepEqual(tabViews(apTip), ['projects', 'models', 'trend'], 'all_projects Tab 集合（' + density + '）');
    sbx.ctx.projTipScope = 'cur';
  }
});

test('G01 turn/session/today 三密度：核心段+元信息+扩展区逐字节一致（差异仅密度属性与排行切片数）', () => {
  const d = baseData();
  const preAna = tip => stripDensity(tip.slice(0, tip.indexOf('<div class="zu-ana')));
  const ref = {};
  for (const v of ['turn', 'session', 'today']) {
    const std = mkSandbox({ density: 'standard' });
    ref[v] = preAna(tipOf(std, d, v));
  }
  for (const density of ['compact', 'detail']) {
    const sbx = mkSandbox({ density });
    for (const v of ['turn', 'session', 'today']) {
      assert.equal(preAna(tipOf(sbx, d, v)), ref[v], v + ' ' + density + ' 分析壳前与 standard 逐字节一致');
    }
  }
});

test('G01 切片差异恰好是模型 3/6/8 与项目 3/5/8', () => {
  const d = baseData();
  const wantModels = { compact: 3, standard: 6, detail: 8 };
  const wantProj = { compact: 3, standard: 5, detail: 8 };
  for (const density of ['compact', 'standard', 'detail']) {
    const sbx = mkSandbox({ density });
    assert.equal(mrRows(tipOf(sbx, d, 'project')), wantModels[density], '项目卡模型排行 ' + density);
    sbx.ctx.projTipScope = 'all';
    sbx.seed.state.data.all_projects = allProjects();
    const apTip = tipOf(sbx, d, 'project');
    sbx.ctx.projTipScope = 'cur';
    const tbody = apTip.slice(apTip.indexOf('data-zu-pj-projects'), apTip.indexOf('</tbody>'));
    assert.equal((tbody.match(/<tr>/g) || []).length, wantProj[density], '全部项目项目表 ' + density);
  }
});

/* ==================== G02 缓存命中率全向量 ==================== */

test('G02 statCacheEval：契约 18 向量 + 近边界/NaN/Infinity 的 state/band/display/cls', () => {
  const sbx = mkSandbox({});
  const ev = sbx.ctx.statCacheEval;
  const CLS = { high: 'zu-cache-high', good: 'zu-cache-good', low: 'zu-cache-low', 'very-low': 'zu-cache-vlow' };
  const cases = [
    /* contracts/contract.json cacheBands 全 18 向量 */
    [10000, 0, 'valid', 'very-low', '0%'],
    [10000, 3999, 'valid', 'very-low', '39.99%'],
    [10000, 4000, 'valid', 'low', '40%'],
    [10000, 6999, 'valid', 'low', '69.99%'],
    [10000, 7000, 'valid', 'good', '70%'],
    [10000, 8996, 'valid', 'good', '89.96%'],
    [10000, 9000, 'valid', 'high', '90%'],
    [10000, 9800, 'valid', 'high', '98%'],
    [10000, 10000, 'valid', 'high', '100%'],
    [10000, null, 'unknown', null, '—'],
    [null, 1, 'unknown', null, '—'],
    [0, 0, 'not_applicable', null, '—'],
    [0, 1, 'invalid', null, '—'],
    [100, -1, 'invalid', null, '—'],
    [100, 101, 'invalid', null, '—'],
    [-1, 0, 'invalid', null, '—'],
    ['100', 50, 'invalid', null, '—'],
    [100, '0', 'invalid', null, '—'],
    /* 任务追加近边界与非数字 + A10-R1 超近阈值 ±0.005pp 不跨档 */
    [10000, 1, 'valid', 'very-low', '0.01%'],
    [10000, 9999, 'valid', 'high', '99.99%'],
    [100000, 89999, 'valid', 'good', '89.99%'],
    [100000, 69999, 'valid', 'low', '69.99%'],
    [100000, 39999, 'valid', 'very-low', '39.99%'],
    [NaN, 0, 'invalid', null, '—'],
    [10000, NaN, 'invalid', null, '—'],
    [Infinity, 0, 'invalid', null, '—'],
    [10000, Infinity, 'invalid', null, '—'],
    [undefined, undefined, 'unknown', null, '—'],
  ];
  for (const [input, read, state, band, display] of cases) {
    const r = ev(input, read);
    assert.equal(r.state, state, 'state(' + input + ',' + read + ')');
    assert.equal(r.band, band, 'band(' + input + ',' + read + ')');
    assert.equal(r.display, display, 'display(' + input + ',' + read + ')');
    assert.equal(r.cls, band ? CLS[band] : 'zu-cache-muted', 'cls(' + input + ',' + read + ')');
    if (state === 'valid') assert.ok(Math.abs(r.ratio - read / input) < 1e-12, 'raw ratio 连续值');
    else assert.equal(r.ratio, null, '不可算无 ratio');
  }
});

test('G02 构成条宽度=raw ratio*100 连续值；不可算不出条；真实 0 宽 0%', () => {
  const sbx = mkSandbox({});
  const bar = sbx.ctx.statCompBar;
  assert.match(bar(8996, 10000, 'cache'), /width:89\.96%/);
  assert.match(bar(1, 10000, 'cache'), /width:0\.01%/);
  assert.match(bar(9999, 10000, 'cache'), /width:99\.99%/);
  assert.match(bar(4000, 10000, 'cache'), /width:40%/);
  assert.match(bar(0, 10000, 'cache'), /width:0%/, '真实 0 在轨宽 0%');
  assert.equal(bar(300, null, 'cache'), '', '未知不出条');
  assert.equal(bar('100', 50, 'cache'), '', '非法不出条');
  assert.equal(bar(0, 0, 'cache'), '', '不适用不出条');
});

test('G02 渲染级：命中率不可算时第 2 瓦片缓存读取仍独立呈现已知值（未知显 —）', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.today.input = null; d.today.cache_read = 300;
  const extUnknown = extOf(tipOf(sbx, d, 'today'));
  assert.match(extUnknown, /data-zu-cache-state="unknown"/);
  assert.match(extUnknown, /缓存读取<\/div><div class="zu-ext-tv">300</, '已知读取独立呈现');
  /* A10-R1 MINOR-4：hover title 保留精确比率与两原始数值（不被 fmt 压缩） */
  const dRaw = baseData();
  dRaw.today.input = 100000; dRaw.today.cache_read = 89999;
  const sbxRaw = mkSandbox({ fmt: v => (v >= 10000 ? (v / 10000).toFixed(2) + '万' : String(v)) });
  const extRaw = extOf(tipOf(sbxRaw, dRaw, 'today'));
  assert.match(extRaw, /title="缓存命中率 89\.999%（缓存读取 89999 \/ 输入 100000/, 'hover title 保留精确比率与两原始数值');
  assert.match(extRaw, /89\.99%/, '超近阈值显示两位实际值 89.99% 不跨档（v712 展示实际）');
  const d2 = baseData();
  d2.today.input = null; d2.today.cache_read = null;
  assert.match(extOf(tipOf(sbx, d2, 'today')), /缓存读取<\/div><div class="zu-ext-tv">—</, '未知读取显 —');
  const d3 = baseData();
  d3.today.input = '100'; d3.today.cache_read = 50;
  const extInvalid = extOf(tipOf(sbx, d3, 'today'));
  assert.match(extInvalid, /data-zu-cache-state="invalid"/);
  assert.match(extInvalid, /缓存读取<\/div><div class="zu-ext-tv">50</, '非法命中率不隐藏已知读取');
});

/* ==================== G03 时间区间 ==================== */

test('G03 两端有效：完整 YYYY-MM-DD HH:mm:ss — YYYY-MM-DD HH:mm:ss，右对齐 time 节点，无页脚/竖线/标签', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  for (const v of ['turn', 'session', 'today', 'project']) {
    const tip = tipOf(sbx, d, v);
    assert.match(tip, /class="zu-ins-range-time" aria-label="[^"]*统计时间范围[^"]*"/, v + ' 时间节点 aria');
    assert.match(tip, /zu-ins-te">\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}<\/span> — <span class="zu-ins-te">\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, v + ' 完整起止');
    assert.equal(tip.indexOf('│'), -1, v + ' 无竖线');
    assert.equal(tip.indexOf('zu-stat-time'), -1, v + ' 无旧时间页脚');
    assert.equal(tip.indexOf('<b>时间范围</b>'), -1, v + ' 无时间范围标签');
  }
  const tools = tipOf(sbx, d, 'tools');
  assert.match(tools, /调用总数/, '工具卡照常');
  assert.equal(tools.indexOf('zu-stat-time'), -1, '工具卡无时间页脚（非目标不变）');
  assert.match(SRC06, /\.zu-stat-time\{display:flex/, '共享 CSS 保留（其它卡不受清除波及）');
});

test('G03 单缺/双缺/逆序/非法/绝不 Date.now：显对应端或 —，逆序与非法记 FATAL.statTimeInvalid', () => {
  const sbx = mkSandbox({});
  /* 缺终点（turn ended=null） */
  const d1 = baseData(); d1.last_turn.ended = null;
  const t1 = tipOf(sbx, d1, 'turn');
  assert.match(t1, /zu-ins-te">\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}<\/span> — —/, '缺终点：起点 — —');
  assert.match(t1, /结束时间缺失/, 'aria 明示缺哪端');
  /* 缺起点（session started 缺） */
  const d2 = baseData(); delete d2.session.started;
  const t2 = tipOf(sbx, d2, 'session');
  assert.match(t2, />— — <span class="zu-ins-te">\d{4}-/, '缺起点：— — 终点');
  assert.match(t2, /开始时间缺失/, 'aria 明示缺哪端');
  /* 双缺（project started/last_at 双 0） */
  const d3 = baseData(); d3.session.project.started = 0; delete d3.session.project.last_at;
  assert.match(tipOf(sbx, d3, 'project'), /aria-label="统计时间范围不可用"[^>]*>—<\/time>/, '双缺显 —');
  /* 逆序 */
  const d4 = baseData(); d4.last_turn.ended = T0 - 1000;
  const t4 = tipOf(sbx, d4, 'turn');
  assert.match(t4, /aria-label="统计时间不可用（起止时间逆序）"[^>]*>—<\/time>/, '逆序显 —');
  assert.equal(sbx.FATAL.statTimeInvalid, 'turn:reversed', '逆序记诊断');
  /* 非法值：字符串 / NaN / -1 */
  for (const [bad, tag] of [['abc', 'string'], [NaN, 'NaN'], [-1, 'negative']]) {
    const dBad = baseData(); dBad.last_turn.started = bad;
    const tBad = tipOf(sbx, dBad, 'turn');
    assert.match(tBad, /统计时间不可用（非法时间戳）/, '非法(' + tag + ') 显不可用');
    assert.equal(sbx.FATAL.statTimeInvalid, 'turn:invalid', '非法(' + tag + ') 记诊断');
  }
  /* 纯函数断言（state/reason） */
  const iv = sbx.ctx.statIntervalOf;
  assert.equal(iv(T0, T0 + 1, 'turn').state, 'valid');
  assert.equal(iv(T0, null, 'turn').reason, 'missing_end');
  assert.equal(iv(null, T0, 'turn').reason, 'missing_start');
  assert.equal(iv(0, '', 'turn').reason, 'missing_both');
  assert.equal(iv(T0 + 9, T0, 'turn').reason, 'reversed');
  assert.equal(iv('x', T0, 'turn').reason, 'invalid_endpoint');
  /* 禁 Date.now 补填：区间函数切片零引用 */
  assert.equal(TIME_SLICE.indexOf('Date.now'), -1, 'statIntervalOf 不调用 Date.now');
});

/* ==================== G05/G06 活动摘要与去重 ==================== */

test('G05 进入活动行的工具/重试/错误在扩展区去重；核心五指标不变', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  const tip = tipOf(sbx, d, 'session');
  assert.match(tip, /次请求/, '活动·请求');
  assert.match(tip, /次工具/, '活动·工具');
  assert.match(tip, /次重试/, '活动·重试');
  assert.match(tip, /次工具错误/, '活动·错误');
  const ext = extOf(tip);
  assert.equal(ext.indexOf('工具调用'), -1, '扩展区不再重复工具');
  assert.equal(ext.indexOf('>重试<'), -1, '扩展区不再重复重试');
  assert.equal(ext.indexOf('>错误<'), -1, '扩展区不再重复错误');
  assert.match(ext, /缓存命中率/, '核心外扩展区第 1 瓦片照常');
  assert.match(tip, /代码变更/, '代码变更可达');
});

test('G05 未进入活动行时扩展区仍保留（session tools.errors=0 但 tool_errors=4）', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.session.tools = { errors: 0 };
  d.session.tool_errors = 4;
  const tip = tipOf(sbx, d, 'session');
  assert.doesNotMatch(tip, /次工具错误/, '活动行无错误（来源=tools.errors=0）');
  const ext = extOf(tip);
  assert.match(ext, /错误<\/div><div class="zu-ext-tv">4</, '扩展区保留真实 tool_errors=4');
  assert.equal(ext.indexOf('工具调用'), -1, '已呈现的工具仍去重');
  assert.equal(ext.indexOf('>重试<'), -1, '已呈现的重试仍去重');
});

test('G06 turn fallback：显「轮次统计（部分数据）」徽标，占位 0 不当真值渲染', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.last_turn.tools_source = 'fallback';
  d.last_turn.tool_calls = 0; d.last_turn.retries = 0; d.last_turn.tool_errors = 0;
  const tip = tipOf(sbx, d, 'turn');
  assert.match(tip, /轮次统计（部分数据）/, 'fallback 徽标');
  assert.equal(tip.indexOf('正在生成'), -1, '不显「正在生成」');
  assert.doesNotMatch(tip, /0 次工具|0 次重试|0 次工具错误/, '占位 0 不冒充真值');
  assert.doesNotMatch(tip, /工具调用<\/div>/, '扩展区无工具瓦片');
  assert.match(tip, /轮次部分聚合/, '范围说明注明 fallback');
});

test('G06 turn 旧帧（tools_source 缺失）：工具/重试/错误整链不渲染并注明来源未知', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  delete d.last_turn.tools_source;
  d.last_turn.tool_calls = 5; d.last_turn.retries = 2; d.last_turn.tool_errors = 1;
  const tip = tipOf(sbx, d, 'turn');
  assert.doesNotMatch(tip, /次工具|次重试|次工具错误/, '旧帧不冒充可信计数');
  assert.doesNotMatch(extOf(tip), />重试<|>错误<|工具调用/, '扩展区同样不渲染');
  assert.match(tip, /工具统计来源未知/, '来源未知明示');
});

test('G06 provider_count/provider_unknown：不把每模型 providers 求和，未知单独说明', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.session.models = modelsN(3, { providers: 2 });   // 求和会得 6，真实 distinct=5
  d.session.provider_count = 5;
  d.session.provider_unknown = true;
  const tip = tipOf(sbx, d, 'session');
  assert.match(tip, /5 个供应商（含未知）/, 'distinct 供应商数');
  assert.equal(tip.indexOf('6 个供应商'), -1, '未发生 per-model 求和');
  assert.match(tip, /title="另有未归属供应商的记录"/, '未知归属 title');
  const d2 = baseData();
  d2.session.provider_unknown = true;   // 只有 unknown、无完整计数
  assert.match(tipOf(sbx, d2, 'session'), /供应商未知/, '仅 unknown 显文字');
  const d3 = baseData();
  d3.session.provider_count = 5;   // 无 unknown 声明
  assert.doesNotMatch(tipOf(sbx, d3, 'session'), /（含未知）/, '无证据不加注');
});

test('G06 模型数优先真实总数；全部项目截断缺 projects_total 不冒充总数', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.session.models = modelsN(2);
  d.session.models_total = 30;
  const sessTip = tipOf(sbx, d, 'session');
  assert.match(sessTip, /30 个模型/, '真实总数优先');
  assert.doesNotMatch(sessTip, />2 个模型/, '不用列表 length 冒充');
  const sbx2 = mkSandbox({ stateData: { all_projects: allProjects() } });
  tipOf(sbx2, baseData(), 'project');   // 首渲染落地 projTipKey（html 首帧会把 projTipScope 复位 cur）
  sbx2.seed.state.data.all_projects = allProjects({ projects_truncated: true, projects_total: undefined });
  sbx2.seed.state.data.all_projects.projects = sbx2.seed.state.data.all_projects.projects.slice(0, 5);
  sbx2.ctx.projTipScope = 'all';
  const apTip = tipOf(sbx2, baseData(), 'project');
  assert.doesNotMatch(apTip, /个项目桶/, '截断且缺总数：不显示项目桶数');
  assert.match(apTip, /已加载前 5 项/, '截断注记如实');
  sbx2.seed.state.data.all_projects.projects_total = 99;
  sbx2.ctx.projTipScope = 'all';
  assert.match(tipOf(sbx2, baseData(), 'project'), /99 个项目桶/, '有真实总数才显示');
});

/* ==================== G07 范围说明可访问性 ==================== */

test('G07 范围按钮与详情按钮独立；真实 pointerdown→click 与 Enter/Space 切换弹层；Esc 归还焦点不关主卡', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const btn = root.querySelector('.zu-scope-btn');
  const detailBtn = root.querySelector('.zu-detail-btn');
  const pop = root.querySelector('[data-zu-scope-pop="turn"]');
  assert.ok(btn && detailBtn && pop, '三元素存在（防差分炸弹）');
  assert.notEqual(btn, detailBtn, '范围按钮独立于放大镜详情入口');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.getAttribute('aria-controls'), 'zu-scope-pop-turn');
  assert.equal(pop.hidden, true, '弹层默认收起');
  /* 真实指针序列开 */
  press(sbx, btn);
  assert.equal(pop.hidden, false, 'pointerdown→click 开弹层');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  /* 再点关 */
  press(sbx, btn);
  assert.equal(pop.hidden, true, '再点收起');
  /* Esc：先收弹层、归还焦点、不关主卡 */
  press(sbx, btn);
  assert.equal(sbx.calls.hideTip, 0, '前置无隐藏');
  assert.equal(sbx.ctx.statScopeEsc(), true, 'statScopeEsc 消费了弹层');
  assert.equal(pop.hidden, true, 'Esc 收弹层');
  assert.ok(sbx.doc.activeElement === btn, '焦点归还范围按钮');
  assert.equal(sbx.calls.hideTip, 0, '主卡不关闭');
  /* 键盘 Enter/Space */
  sbx.doc.activeElement = null;
  btn.fire('keydown', { key: 'Enter' });
  assert.equal(pop.hidden, false, 'Enter 开');
  assert.ok(sbx.doc.activeElement === btn, 'Enter 后焦点在按钮');
  btn.fire('keydown', { key: ' ' });
  assert.equal(pop.hidden, true, 'Space 关');
  /* 详情按钮走自己的通道：开详情不动弹层 */
  const before = sbx.seed.window.__zusageUsageDetail.opens.length;
  press(sbx, detailBtn);
  assert.equal(sbx.seed.window.__zusageUsageDetail.opens.length, before + 1, '详情入口开弹框');
  assert.equal(pop.hidden, true, '详情入口不影响范围弹层');
});

test('G07 turn fallback 徽标=「轮次统计（部分数据）」，非「正在生成」', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  d.last_turn.tools_source = 'fallback';
  const tip = tipOf(sbx, d, 'turn');
  assert.match(tip, /轮次统计（部分数据）/, 'fallback 徽标文本');
  assert.equal(tip.indexOf('正在生成'), -1, '绝不显生成中');
});

/* ==================== G08 Tab 收敛与能力解耦 ==================== */

test('G08 普通四卡 Tab=models|trend；全部项目=projects|models|trend；无旧 detail/rank/modelrank 与子 Tab', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  for (const v of ['turn', 'session', 'today', 'project']) {
    assert.deepEqual(tabViews(tipOf(sbx, d, v)), ['models', 'trend'], v + ' Tab');
  }
  sbx.ctx.projTipScope = 'all';
  sbx.seed.state.data.all_projects = allProjects();
  assert.deepEqual(tabViews(tipOf(sbx, d, 'project')), ['projects', 'models', 'trend'], 'all_projects Tab');
  assert.match(tipOf(sbx, d, 'project'), /data-zu-pj-projects/, 'projects 视图渲染项目表');
  /* 渲染与源码双确认：旧入口不回归 */
  for (const v of ['turn', 'session', 'today', 'project']) {
    assert.doesNotMatch(tipOf(sbx, d, v), /data-zu-ana-view="(detail|rank|modelrank)"/, v + ' 无旧视图键');
  }
  assert.equal(SRC07.indexOf('.zu-ana-subtabs'), -1, '07 无旧子 Tab');
  assert.equal(SRC06.indexOf('.zu-ana-subtabs'), -1, '06 无旧子 Tab');
  assert.equal(SRC07.indexOf('data-zu-ana-view="detail"'), -1, '07 无 detail 视图键产出');
});

test('G08 本地视图与图表能力解耦：usageChart=false/remote/mobile 三原因码准确，本地排行仍可用', () => {
  for (const [opts, code] of [
    [{ usageChart: false }, 'old_bridge'],
    [{ apiScope: () => ({ sid: 's1', identity: '', remoteSessionId: 'rs-1' }) }, 'remote'],
    [{ mobile: true }, 'mobile'],
  ]) {
    const sbx = mkSandbox(opts);
    const d = baseData();
    if (opts.mobile) d.mobile = { state: 'ready' };
    const tip = tipOf(sbx, d, 'turn');
    assert.match(tip, new RegExp('data-zu-trend-unavail="' + code + '"'), code + ' 原因码');
    assert.equal(tabViews(tip).indexOf('trend'), -1, code + '：不渲染趋势入口');
    assert.match(tip, /zu-ana-single-title/, code + '：单本地视图走标题态');
    assert.match(tip, /模型排行/, code + '：本地模型排行入口在');
    assert.match(tip, /zu-mr-row/, code + '：本地排行照常渲染');
    /* 全部项目双本地视图在能力缺失下仍齐备 */
    const sbx2 = mkSandbox(opts);
    const d2 = baseData();
    if (opts.mobile) d2.mobile = { state: 'ready' };
    sbx2.seed.state.data.all_projects = allProjects();
    tipOf(sbx2, d2, 'project');   // 首渲染落地 projTipKey
    sbx2.ctx.projTipScope = 'all';
    assert.deepEqual(tabViews(tipOf(sbx2, d2, 'project')), ['projects', 'models'], code + '：全部项目双本地视图');
  }
});

/* ==================== G09 偏好迁移与身份隔离 ==================== */

test('G09 旧偏好键幂等迁移：detail/rank/modelrank→models；projects 仅全部项目；非法回默认', () => {
  const sbx = mkSandbox({});
  const nv = sbx.ctx.statAnaNormalizeView;
  for (const old of ['detail', 'rank', 'modelrank', 'models']) {
    assert.equal(nv('turn', old), 'models', 'turn ' + old);
    assert.equal(nv('all_projects', old), 'models', 'all_projects ' + old);
  }
  assert.equal(nv('turn', 'trend'), 'trend');
  assert.equal(nv('all_projects', 'projects'), 'projects');
  assert.equal(nv('turn', 'projects'), 'models', 'projects 仅全部项目有效');
  assert.equal(nv('turn', 'garbage'), 'models', '非法回范围默认');
  assert.equal(nv('all_projects', 'garbage'), 'projects', '全部项目默认 projects');
  /* 幂等：normalize(normalize(x)) === normalize(x) */
  for (const kind of ['turn', 'session', 'today', 'project', 'all_projects']) {
    for (const raw of ['detail', 'rank', 'modelrank', 'models', 'projects', 'trend', 'garbage', undefined]) {
      const once = nv(kind, raw);
      assert.equal(nv(kind, once), once, '幂等 ' + kind + '<-' + raw);
    }
  }
  /* 读侧迁移已存偏好（statAnaPrefs 装载时 sanitize） */
  const sbx2 = mkSandbox({ lsSeed: { 'zusage3.statAna': '{"project":{"view":"rank"},"today":{"view":"modelrank"},"session":{"view":"detail"}}' } });
  assert.equal(sbx2.ctx.statAnaSavedView('project'), 'models', 'rank 迁移');
  assert.equal(sbx2.ctx.statAnaSavedView('today'), 'models', 'modelrank 迁移');
  assert.equal(sbx2.ctx.statAnaSavedView('session'), 'models', 'detail 迁移');
});

test('G09 能力降级只作 effective fallback：已保存 trend 不被抹除，能力恢复回到 trend', () => {
  const seedJson = '{"turn":{"view":"trend"}}';
  const off = mkSandbox({ usageChart: false, lsSeed: { 'zusage3.statAna': seedJson } });
  assert.equal(off.ctx.statAnaView('turn'), 'models', '不可用回 models（运行时回退）');
  assert.equal(off.ls.store['zusage3.statAna'], seedJson, 'localStorage 未被改写');
  const on = mkSandbox({ usageChart: true, lsSeed: { 'zusage3.statAna': seedJson } });
  assert.equal(on.ctx.statAnaView('turn'), 'trend', '能力恢复回到已保存 trend');
});

test('G09 偏好只存卡类×展示选择：sanitize 白名单丢弃身份键，持久化无 sessionId/projectId/model/bucket', () => {
  const sbx = mkSandbox({});
  const clean = JSON.parse(JSON.stringify(sbx.ctx.statAnaSanitizePref('turn', {
    view: 'trend', metric: 'cost', split: 'model', mode: 'bars',
    sid: 's-secret', projectId: 'p-secret', model: 'm-secret', bucket: 'b-secret', directory: '/x',
  })));   // vm realm 产物先落回本 realm 再 deepEqual
  assert.deepEqual(clean, { view: 'trend', metric: 'cost', split: 'model', mode: 'bars' }, '白名单外的键丢弃');
  sbx.ctx.statAnaPrefSave('turn', { view: 'trend', metric: 'garbage' });
  const saved = JSON.parse(sbx.ls.store['zusage3.statAna']);
  assert.deepEqual(Object.keys(saved), ['turn'], '只落卡类键');
  assert.deepEqual(Object.keys(saved.turn), ['view'], '只存白名单字段（非法 metric 直接不落）');
  assert.equal(saved.turn.metric, undefined, '非法 metric 不落盘');
  assert.equal(JSON.stringify(saved).indexOf('secret'), -1, '无身份串');
});

/* ==================== G10 真实事件序列（E03 防回归锁） ==================== */

test('G10 分析页签：完整 pointerdown→pointerup→click 恰好切换 1 次视图、提交 1 次偏好（click 不再误吞/不重复）', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend = root.querySelector('button[data-zu-ana-view="trend"]');
  assert.ok(trend, '趋势页签存在');
  press(sbx, trend);
  assert.equal(sbx.calls.prefSave, 1, '一次真实点击只提交一次偏好');
  assert.equal(sbx.calls.render, 1, '一次真实点击只触发一次视图重建');
  /* 重复点击：每次完整序列各提交一次 */
  press(sbx, trend);
  assert.equal(sbx.calls.prefSave, 2, '第二次完整点击=第二次提交');
  assert.equal(sbx.ls.store['zusage3.statAna'], '{"turn":{"view":"trend"}}', '偏好落卡类键');
  const models = root.querySelector('button[data-zu-ana-view="models"]');
  assert.ok(models, '模型页签存在');
  press(sbx, models);
  assert.equal(sbx.calls.prefSave, 3, '切回 models 提交');
  assert.equal(JSON.parse(sbx.ls.store['zusage3.statAna']).turn.view, 'models', '最终视图 models');
});

test('G10 A10-R1：pointerdown 重建替换 DOM 节点后，落在新按钮上的 click 仍被 id 幂等吞掉；键盘激活清残留槽位', () => {
  const sbx = mkSandbox({});
  const root1 = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend1 = root1.querySelector('button[data-zu-ana-view="trend"]');
  assert.ok(trend1);
  /* 模拟生产 render() 在 pointerdown 提交后同步替换整个按钮节点，随后 click 落在新节点上 */
  trend1.fire('pointerdown', { button: 0 });
  assert.equal(sbx.calls.prefSave, 1, 'pointerdown 立即提交');
  const root2 = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend2 = root2.querySelector('button[data-zu-ana-view="trend"]');
  assert.ok(trend2 && trend2 !== trend1, 'DOM 已替换为新按钮节点');
  trend2.fire('click', { button: 0, detail: 1 });
  assert.equal(sbx.calls.prefSave, 1, '落在新节点上的同 id click 被幂等吞掉，不二次提交');
  /* 拖出取消（pointerdown 无 click）后键盘激活清槽，后续合成 click 不被误吞 */
  const scopeBtn = root2.querySelector('button[data-zu-scope-toggle="turn"]');
  const pop = root2.querySelector('[data-zu-scope-pop="turn"]');
  assert.ok(scopeBtn && pop);
  scopeBtn.fire('pointerdown', { button: 0 });
  assert.equal(pop.hidden, false, 'pointerdown 打开弹层');
  scopeBtn.fire('keydown', { key: 'Enter' });
  assert.equal(pop.hidden, true, 'Enter 关闭弹层并清残留槽位');
  scopeBtn.fire('click', { button: 0, detail: 1 });
  assert.equal(pop.hidden, false, '清槽后的合成 click 正常生效，不再误吞');
});

test('G10 无 pointerdown 的合成 click：一次有效提交', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend = root.querySelector('button[data-zu-ana-view="trend"]');
  trend.fire('click', { button: 0, detail: 1 });
  assert.equal(sbx.calls.prefSave, 1, '合成 click 直接提交一次');
  assert.equal(sbx.calls.render, 1);
});

test('G10 键盘 Enter/Space：提交一次并恢复页签焦点', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend = root.querySelector('button[data-zu-ana-view="trend"]');
  trend.focus();   // 真实键盘序列：Enter 前焦点已在目标按钮（pc4-dom 桩需显式设焦点）
  trend.fire('keydown', { key: 'Enter' });
  assert.equal(sbx.calls.prefSave, 1, 'Enter 提交一次');
  assert.ok(sbx.doc.activeElement === trend, '焦点恢复到对应 Tab');
  const models = root.querySelector('button[data-zu-ana-view="models"]');
  models.focus();
  models.fire('keydown', { key: ' ' });
  assert.equal(sbx.calls.prefSave, 2, 'Space 提交一次');
  assert.ok(sbx.doc.activeElement === models, 'Space 后焦点在 models Tab');
});

test('G10 右键（button:2）不激活、连续切换与重复点击各计一次', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const models = root.querySelector('button[data-zu-ana-view="models"]');
  models.fire('pointerdown', { button: 2 });
  models.fire('contextmenu', { button: 2 });
  assert.equal(sbx.calls.prefSave, 0, '右键按下不提交');
  for (let i = 1; i <= 3; i++) {
    press(sbx, root.querySelector('button[data-zu-ana-view="' + (i % 2 ? 'trend' : 'models') + '"]'));
    assert.equal(sbx.calls.prefSave, i, '第 ' + i + ' 次连续切换各计一次');
  }
});

test('G10 触摸：pointerType=touch 的 pointerdown→pointerup→click 一次点按恰提交一次（与鼠标主键同路径，click 不被重复计）', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData(), 'turn'));
  const trend = root.querySelector('button[data-zu-ana-view="trend"]');
  assert.ok(trend, '趋势页签存在');
  const tap = (el) => {   // Pointer Events：触摸点按 = pointerdown/pointerup(pointerType touch) + 一条 click，无兼容鼠标事件
    el.fire('pointerdown', { button: 0, pointerId: 7, pointerType: 'touch', isPrimary: true });
    el.fire('pointerup', { button: 0, pointerId: 7, pointerType: 'touch', isPrimary: true });
    el.fire('click', { button: 0, detail: 1 });
  };
  tap(trend);
  assert.equal(sbx.calls.prefSave, 1, '触摸一次点按只提交一次');
  assert.equal(sbx.calls.render, 1, '只重建一次');
  assert.equal(sbx.ls.store['zusage3.statAna'], '{"turn":{"view":"trend"}}', '偏好落卡类键');
  const scopeBtn = root.querySelector('button[data-zu-scope-toggle="turn"]');
  const pop = root.querySelector('[data-zu-scope-pop="turn"]');
  assert.ok(scopeBtn && pop, '范围说明按钮与弹层存在');
  tap(scopeBtn);
  assert.equal(pop.hidden, false, '触摸点开范围说明弹层');
  tap(scopeBtn);
  assert.equal(pop.hidden, true, '再次点按收起（每次点按恰翻转一次）');
});

test('G10 全部项目页签切换走 projTipRebuildNow（底边固定通道）且偏好落 all_projects 键', () => {
  const sbx = mkSandbox({});
  sbx.seed.state.data.all_projects = allProjects();
  tipOf(sbx, baseData(), 'project');   // 首渲染落地 projTipKey（html 首帧会把 projTipScope 复位 cur）
  sbx.ctx.projTipScope = 'all';
  const root = mount(sbx, tipOf(sbx, baseData(), 'project'));
  const models = root.querySelector('button[data-zu-ana-view="models"]');
  assert.ok(models, 'all_projects models 页签存在');
  press(sbx, models);
  assert.equal(sbx.calls.projRebuild, 1, '一次点击触发一次项目卡重建');
  assert.equal(sbx.calls.prefSave, 1, '一次提交');
  assert.equal(JSON.parse(sbx.ls.store['zusage3.statAna']).all_projects.view, 'models', '偏好落 all_projects 键');
  const projects = root.querySelector('button[data-zu-ana-view="projects"]');
  press(sbx, projects);
  assert.equal(sbx.calls.projRebuild, 2, 'projects↔models 第二次重建');
  assert.equal(JSON.parse(sbx.ls.store['zusage3.statAna']).all_projects.view, 'projects');
});

test('G10 图表 chips unpick：pointerdown→click 单次提交（清除一次、渲染一次）', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, '<div class="zu-stat-tip zu-stat-tip--turn"><span data-zu-chart-unpick="group" tabindex="0">清除选中</span></div>');
  sbx.ctx.statChartState = { kind: 'turn', data: { items: [] }, options: { highlight: 'g' }, picked: { groupKey: 'g', bucketStartMs: 5 } };
  sbx.ctx.statChartRender = () => { sbx.calls.chartRender++; };
  const btn = root.querySelector('[data-zu-chart-unpick]');
  press(sbx, btn);
  assert.equal(sbx.calls.chartRender, 1, '一次有效提交=一次重渲染');
  assert.equal('groupKey' in sbx.ctx.statChartState.picked, false, '组选中恰好清除一次');
  assert.equal('bucketStartMs' in sbx.ctx.statChartState.picked, true, '按 what=group 只清组键');
  const btn2 = root.querySelector('button[data-zu-chart-unpick]');
  assert.equal(btn2, null, '无误选择器');
});

test('G10 图表 chips drill：pointerdown→click 单次提交下钻', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, '<div class="zu-stat-tip zu-stat-tip--today"><button type="button" data-zu-chart-drill>查看请求</button></div>');
  sbx.ctx.statChartState = { kind: 'today', data: { items: [] }, options: {}, picked: { groupKey: 'g' } };
  sbx.ctx.statChartDrillPicked = () => { sbx.calls.drill++; };
  const btn = root.querySelector('button[data-zu-chart-drill]');
  press(sbx, btn);
  assert.equal(sbx.calls.drill, 1, '一次真实点击恰好下钻一次');
});

/* ==================== G11 费用 fail-closed 与模型排序 ==================== */

test('G11 关费：估价/平均费用/计价覆盖/费用列/费用排序全清除，缓存命中率与读取保留', () => {
  const sbx = mkSandbox({ cost: false });
  const d = baseData();
  for (const v of ['turn', 'session', 'today', 'project']) {
    const tip = tipOf(sbx, d, v);
    assert.doesNotMatch(tip, /title="预估费用"/, v + ' 核心无估价');
    assert.doesNotMatch(tip, /平均费用\/次/, v + ' 无平均费用瓦片');
    assert.doesNotMatch(extOf(tip), /data-zu-detailview="cost"/, v + ' 无计价覆盖指引');
    const ext = extOf(tip);
    assert.match(ext, /缓存命中率/, v + ' 缓存命中率保留');
    assert.match(ext, /缓存读取/, v + ' 缓存读取保留');
  }
  const dAll = baseData();
  sbx.seed.state.data.all_projects = allProjects();
  tipOf(sbx, dAll, 'project');   // 首渲染落地 projTipKey
  sbx.ctx.projTipScope = 'all';
  const proj = tipOf(sbx, dAll, 'project');
  assert.doesNotMatch(proj, /zu-c-cost/, '项目表费用列清除');
  assert.match(proj, /zu-c-req/, '请求列不误伤');
  assert.match(proj, /data-l="[^"]*Token/, 'Token 列不误伤');
  assert.doesNotMatch(tipOf(sbx, d, 'session'), /预估费用<\/option>/, '排序指标无费用项');
});

test('G11 关费清除费用排序态（重开按首次激活处理），非费用排序保留', () => {
  const sbx = mkSandbox({ cost: false });
  sbx.ctx.statSortOwner = 's1:' + T0;                 // 与夹具归属键一致，避开整体复位
  sbx.ctx.statSortSt = { 'pj:cur:models': { k: 'cost', dir: 'desc' }, sess: { k: 'total', dir: 'desc' } };
  sbx.ctx.html(baseData());
  assert.equal(sbx.ctx.statSortSt['pj:cur:models'], undefined, '费用排序态被清除');
  assert.deepEqual(sbx.ctx.statSortSt.sess, { k: 'total', dir: 'desc' }, '非费用排序保留');
});

test('G11 模型 1/3/6/8/20：单模型无排序工具栏；多模型切片/展开/降序正常', () => {
  const sbx = mkSandbox({});
  const d1 = baseData(); d1.session.models = modelsN(1); d1.session.models_total = 1;
  const t1 = tipOf(sbx, d1, 'session');
  assert.equal(t1.indexOf('zu-mr-head'), -1, '单模型无 zu-mr-head');
  assert.equal(mrRows(t1), 1, '单模型单行');
  for (const n of [3, 6, 8, 20]) {
    const d = baseData(); d.session.models = modelsN(n);
    const tip = tipOf(sbx, d, 'session');
    const shown = Math.min(n, 6);
    assert.equal(mrRows(tip), shown, n + ' 模型默认显示 ' + shown);
    if (n > 6) assert.match(tip, new RegExp('查看全部 ' + n + ' 个模型'), n + ' 展开按钮文案');
    const first = /zu-mr-name zu-model-fit" title="([^"]+)"/.exec(tip);
    assert.ok(first, '首行存在');
    assert.equal(first[1], 'pm-0', n + ' 模型默认按总量降序首行');
  }
  const d8 = baseData(); d8.session.models = modelsN(8);
  sbx.ctx.statRankExpand.sess = true;
  assert.equal(mrRows(tipOf(sbx, d8, 'session')), 8, '展开后显示全部 8');
  const d20 = baseData(); d20.session.models = modelsN(20);
  assert.equal(mrRows(tipOf(sbx, d20, 'session')), 20, '展开后显示全部 20');
});

/* ==================== G12 零查询（T22） ==================== */

test('G12 默认打开/切密度/切主题/全部项目零 usage-detail-chart 查询', () => {
  const d = baseData();
  for (const density of ['compact', 'standard', 'detail']) {
    const sbx = mkSandbox({ density });
    for (const v of ['turn', 'session', 'today', 'project']) tipOf(sbx, d, v);
    sbx.ctx.projTipScope = 'all';
    sbx.seed.state.data.all_projects = allProjects();
    tipOf(sbx, d, 'project');
    assert.equal(sbx.seed.window.__zusagePluginRequests.length, 0, density + ' 概览零插件请求');
    sbx.ctx.state.theme = 'pill';
    tipOf(sbx, d, 'turn');
    assert.equal(sbx.seed.window.__zusagePluginRequests.length, 0, density + ' 切主题仍零查询');
    assert.equal(tipOf(sbx, d, 'turn').indexOf('zu-chart-section'), -1, '概览不挂图表壳');
  }
  assert.equal(SRC07.indexOf('usage-detail-trend'), -1, '渲染端不发 trend 查询（源级）');
});

test('G12 渲染端语言切换（EN）：契约字段同样成立（抽查 G01 不变量）', () => {
  const sbx = mkSandbox({ en: true });
  const tip = tipOf(sbx, baseData(), 'turn');
  assert.match(tip, /Total tokens/, 'EN 总量标签');
  const ext = extOf(tip);
  assert.ok(ext.indexOf('Cache hit rate') < ext.indexOf('Cache read'), 'EN 瓦片序一致');
  assert.deepEqual(tabViews(tip), ['models', 'trend'], 'EN Tab 集合一致');
});
