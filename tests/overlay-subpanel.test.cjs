const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const positionSource = getNamedSlice('positionSubPop');

/* v217：统一浮层定位——优先入口上方 12px，左右夹紧 12px；入口 rect 全零回退条锚；
 * 入口断连即关（无法确认归属）。 */
function position({ entryLeft = 800, entryWidth = 80, entryTop = 600, entryH = 20,
  panelWidth = 820, panelHeight = 500, viewportWidth = 1200, viewportHeight = 800,
  barLeft = 400, barTop = 600, entry = 'live', theme = 'default', barZero = false, main, moreButton, gear } = {}) {
  const style = {};
  const zeroRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  const rects = {
    entry: { left: entryLeft, width: entryWidth, top: entryTop, height: entryH },
    bar: barZero ? zeroRect : { left: barLeft, width: 100, top: barTop, height: 20 },
  };
  const entryEl = entry === 'live' ? { isConnected: true, getBoundingClientRect: () => rects.entry }
    : entry === 'gone' ? { isConnected: false, getBoundingClientRect: () => rects.entry }
    : entry === 'zeroRect' ? { isConnected: true, getBoundingClientRect: () => zeroRect }   // 折叠格：连着但 display:none
    : null;
  const context = {
    window: { innerWidth: viewportWidth, innerHeight: viewportHeight },
    subPopOpen: () => true,
    subPopEntry: entryEl,
    subPopClose: (r, cause) => { context.closed = cause; },
    subPanel: { offsetWidth: panelWidth, offsetHeight: panelHeight, style },
    bar: { getBoundingClientRect: () => rects.bar },
    state: { theme },
  };
  if (main) context.main = main;
  if (moreButton) context.moreButton = moreButton;
  if (gear) context.gear = gear;
  vm.runInNewContext(positionSource + '\npositionSubPop();', context);
  return { style, context };
}

test('popover centers above the entry and clamps to the left edge', () => {
  const { style } = position();
  assert.equal(style.left, '368px');   // 中心 840 − 410 = 430 → 钳右缘 1200−820−12
  assert.equal(style.top, '88px');     // 600 − 500 − 12
});

test('popover stays inside the viewport edges (12px)', () => {
  const { style } = position({ entryLeft: 1100 });
  assert.equal(style.left, '368px');   // 1200 − 820 − 12
  const l = position({ entryLeft: 10 });
  assert.equal(l.style.left, '12px');
});

test('popover flips below the entry when the space above is insufficient', () => {
  const { style } = position({ entryTop: 300 });   // 300 − 512 < 12 → 下方
  assert.equal(style.top, '288px');   // 332 + 500 > 788 → 钳底边 800−500−12
});

test('zero-rect entry falls back to the bar anchor; a detached entry closes the popover', () => {
  const fb = position({ entry: 'zero' });
  assert.equal(fb.style.left, '40px');   // bar 中心 450 − 410 = 40，未触边
  assert.equal(fb.style.top, '88px');
  const g = position({ entry: 'gone' });
  assert.equal(g.context.closed, 'entry-gone');
});

/* v927（2026-01-02 用户实报）：行并入形态下 .zusage-root／.zu-main 皆 display:contents，bar 自身零矩形；
 * 「查看 N 个子会话」程序化点击被折叠链收进「···」的 .zu-sub 格时入口与条锚双零，旧实现左右都钳到 12、
 * 钉在屏幕左上角。回退锚改量条面目视范围＝可见格与 ···／⚙ 的并集（折叠格不进并集）。 */
test('v927: zero-rect entry and zero-rect bar (row-merge form) anchor on the union of visible cells/···/⚙', () => {
  const rect = (l, t, w, h) => ({ getBoundingClientRect: () => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h }) });
  const hidden = rect(0, 0, 0, 0);   // 折叠格 display:none
  const asked = [];
  const main = { querySelectorAll: (sel) => { asked.push(sel); return [hidden, rect(300, 600, 100, 32), rect(420, 600, 80, 32)]; } };
  const { style } = position({ entry: 'zeroRect', barZero: true, panelWidth: 680, main, moreButton: rect(520, 600, 32, 32), gear: hidden });
  assert.equal(style.left, '86px');   // 并集 300→552 中心 426 − 340 = 86（旧实现 12）
  assert.equal(style.top, '88px');    // 并集顶 600 − 500 − 12（旧实现 12）
  assert.deepEqual(asked, [':scope > .it']);   // 并集取条面直属格（折叠格 rect 全零不进并集）
});

/* v217：buildSubPop 签名幂等——同数据重复推送不重建（保持滚动/焦点/选择），数据真变才重建 */
{
  const buildSource = getNamedSlice('buildSubPop');   // 从 subPopItems 起：状态变量（subPopSel/sig/mode）由 ctx 注入

  function makePanel() {
    const panel = { children: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
    Object.defineProperty(panel, 'innerHTML', {
      get() { return ''; },
      set(v) { panel.children.length = 0; panel.__html = v; },   // 对齐真 DOM：赋值即清子节点
      configurable: true,
    });
    panel.querySelector = () => null;
    panel.querySelectorAll = () => [];
    return panel;
  }
  function runBuild(panel, sub, sel, over) {
    const ctx = {
      subPopSel: sel || '', subPopMode: 'pinned', subPopSig: panel.__zuSig || '',
      subPanel: panel, subRate: { slots: {} }, state: { cost: 1 },
      pickedSid: 'sid_main', subPopSess: 'sid_main',
      L: (a) => a, ttEsc: (a) => String(a), escAttr: (a) => String(a),
      fmt: () => '1', countFmt: () => '1', fmtMoney: () => '¥1', fmtTime: () => '12:00', fmtStartS: () => '2026-01-01 00:00:00',
      sec: (v) => v + 's', secLong: (v) => v + 'ms',   // v304 耗时行格式化桩（直出入参锁定接线）
      tpsBand: () => null, FXQ_ICON: '<svg class="tip-fxq"></svg>',
      fxqIcon: (models, scope) => '<svg class="tip-fxq" data-mcount="' + (models ? models.length : 0) + '" data-mscope="' + scope + '"></svg>',   // v248：KPI 问号随卡携带模型上下文（实例闭包函数，切片外桩）
      subPopIco: () => '<svg></svg>',
      kpiIco: (name) => '<svg class="zu-kpi-ico" data-ico="' + name + '"></svg>',   // v304 四行 KPI 图标（07 分片单源，桩记名断言用）
      subRateSlotText: () => 'est', JSON,
      ...(over || {}),
    };
    ctx.subPopSel = (panel.__zuSel = sel !== undefined ? sel : (panel.__zuSel || ''));
    ctx.sub = sub;
    vm.runInNewContext(buildSource + '\nbuildSubPop(sub);', ctx);
    panel.__zuSig = ctx.subPopSig;
    return ctx;
  }

  test('unified popover is not rebuilt while open when the pushed data is unchanged', () => {
    const sub = { total: 100, active: false, requests: 3, cost_usd: 0.5, models: [],
      list: [{ task: 'probe', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_abcd1234',
        input: 1, output: 2, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 10, last: 123 }] };
    const panel = makePanel();
    runBuild(panel, sub, '');
    assert.ok(panel.__html && panel.__html.includes('zu-spnav'), 'first build renders shell');
    const marker = { marker: true };
    panel.children.push(marker);
    runBuild(panel, sub, '');
    assert.ok(panel.children.includes(marker), 'same data → DOM untouched (sig early-return)');
    runBuild(panel, Object.assign({}, sub, { total: 200 }), '');
    assert.ok(!panel.children.includes(marker), 'changed data → rebuilt');
    assert.ok(panel.__html.includes('zu-spnav'), 'rebuilt popover renders shell');
  });

  test('unified popover renders summary KPIs, cost and model table from real fields', () => {
    const sub = { total: 100, active: false, requests: 3, cost_usd: 0.5, rate_avg: 90,
      input: 60, output: 30, cache_read: 40, models: [
        { model: 'glm-x', total: 100, requests: 3, cost_usd: 0.5, avg_tps: 55.5 }] };
    const panel = makePanel();
    runBuild(panel, sub, '');
    const html = panel.__html;
    assert.ok(html.includes('<th>平均速度</th>'), 'v375 model table has avg-speed column');
    assert.ok(html.includes('<td>55.5 t/s</td>'), 'v375 model row shows model avg_tps');
    assert.ok(html.includes('zu-sp-kpis3'), 'primary KPI band');
    assert.ok(html.includes('预估费用'), 'cost KPI present');
    assert.ok(html.includes('预估费用<svg class="tip-fxq" data-mcount="1" data-mscope="子代理累计"'), 'v248 KPI ? icon carries card model context');
    assert.ok(html.includes('zu-sp-models'), 'model table present');
    assert.ok(html.includes('tip-fxq" data-model="glm-x"'), 'per-model ? icon carries data-model');
    assert.ok(!html.includes('查看子代理明细'), 'old CTA removed');
    assert.ok(!html.includes('Enter'), 'no Enter keycap');
  });

  test('v304 summary: four KPI rows, cache badge inline on input label, honest turns degradation', () => {
    const sub = { total: 100, active: false, requests: 3, cost_usd: 0.5, rate_avg: 90,
      turns: 2, avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 4200,
      input: 60, output: 30, cache_read: 40, cache_write: 5, reasoning: 6, models: [] };
    const panel = makePanel();
    runBuild(panel, sub, '');
    const html = panel.__html;
    // 行一：缓存徽标随输入标签右侧（v304 不再占独立副行/独立缓存命中格）
    assert.ok(html.includes('>输入<span class="hit">缓存67%</span>'), '缓存徽标随输入标签（40/60=67%）');
    assert.ok(!html.includes('缓存命中率'), '长文案与独立副行已退役');
    assert.ok(html.includes('含思考'), '输出辅助行=含思考');
    // 行二：请求规模三格（轮数/会话为真实字段）
    assert.ok(html.includes('请求轮数'), '行二轮数格');
    assert.ok(html.includes('请求会话'), '行二会话格');
    // 行三：耗时聚合（>0 门控渲染，mid 容器）
    assert.ok(html.includes('zu-sp-kpis3--mid'), '耗时行容器');
    assert.ok(html.includes('平均耗时') && html.includes('平均延迟') && html.includes('总耗时'), '耗时三格');
    // 行四：duo 速度+费用
    assert.ok(html.includes('zu-sp-kpis3--duo'), '速度行容器');
    assert.ok(!html.includes('zu-sp-usage') && !html.includes('zu-sp-rate'), '旧二行 KPI/速率行已退役');
    // 旧快照：轮数/耗时缺字段 → — / 行三收起（不伪造 0）
    const oldSnap = Object.assign({}, sub, { turns: undefined, avg_duration_ms: undefined, avg_ttft_ms: undefined, duration_ms: undefined });
    const p2 = makePanel();
    runBuild(p2, oldSnap, '');
    assert.ok(p2.__html.includes('>请求轮数</div><div class="v">—</div>'), '轮数缺失显 —');
    assert.ok(!p2.__html.includes('zu-sp-kpis3--mid'), '耗时字段缺失=行三收起');
  });

  test('v304 detail view: four rows keyed to this sub-session, estimate kept in subrate slot', () => {
    const sub = { total: 100, active: false, requests: 3, cost_usd: 0.5, models: [],
      list: [{ task: 'probe', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_abcd1234',
        input: 60, output: 30, cache_read: 40, cache_write: 5, reasoning: 6, requests: 1, tps_avg: 88,
        turns: 1, avg_duration_ms: 900, avg_ttft_ms: 400, duration_ms: 1200, last: 123,
        models: [{ model: 'glm-x', total: 100, requests: 1 }] }] };
    const panel = makePanel();
    runBuild(panel, sub, 'sess_subagent_abcd1234', { tpsBand: () => ({ cls: 'tps-fast', zh: '快', en: 'fast' }) });
    const html = panel.__html;
    assert.ok(/tps-fast[^<]*<\/b><small> t\/s<\/small>/.test(html), '平均输出速度档色值 + t/s 单位（行四）');
    assert.equal((html.match(/平均输出速度/g) || []).length, 1, '明细页速度仅行四一处');
    assert.ok(html.includes('请求会话'), '行二会话格（本项=单子会话，计 1 为分组真值）');
    assert.ok(html.includes('总耗时'), '行三总耗时（secLong 入参）');
    assert.ok(html.includes('zu-sp-models'), '模型明细保留');
    /* v371：agent 名副标题截断后 title 携带全名（CSS 收缩+省略号，长 agent 名不挤折任务名） */
    assert.ok(html.includes('<span class="zu-spsub" title="gen · …1234">'), 'spsub title 全名');
  });

  test('v371: long agent name keeps full text in title attr (CSS ellipsis truncates display)', () => {
    const longAgent = 'zcode-' + 'x'.repeat(120);
    const sub = { total: 1, active: false, requests: 1, models: [],
      list: [{ task: 'probe', title: 't', agent: longAgent, sid: 'sess_subagent_abcd1234',
        input: 1, output: 1, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 1, last: 1 }] };
    const panel = makePanel();
    runBuild(panel, sub, 'sess_subagent_abcd1234');
    const expect = longAgent.replace(/^zcode-/, '') + ' · …1234';
    assert.ok(panel.__html.includes('<span class="zu-spsub" title="' + expect + '">'), '超长 agent 名全文进 title');
  });

  /* v481 左列运行中标识：判定=rec===null（槽位-only 新会话）或 rec.active（30 秒内有请求），
   * 绿点+估速行与顶部计数三处同源 */
  test('v481: nav marks active-record tasks with dot + live line; finished tasks stay plain', () => {
    const sub = { total: 10, active: true, requests: 2, models: [],
      list: [
        { task: 'running-with-record', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_run0001',
          input: 1, output: 1, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 1, last: 1, active: true },
        { task: 'finished', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_done0002',
          input: 1, output: 1, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 1, last: 1, active: false },
      ] };
    const panel = makePanel();
    runBuild(panel, sub, '');
    const html = panel.__html;
    const runItem = html.match(/<button[^>]*data-sid="sess_subagent_run0001"[\s\S]*?<\/button>/);
    assert.ok(runItem, 'active 记录任务在左列渲染');
    assert.ok(runItem[0].includes('zu-spnav-dot'), 'active 记录任务有绿点（此前 rec!==null 完全无标识）');
    assert.ok(runItem[0].includes('zu-spnav-live'), 'active 记录任务有估速行');
    const doneItem = html.match(/<button[^>]*data-sid="sess_subagent_done0002"[\s\S]*?<\/button>/);
    assert.ok(doneItem, '完成任务在左列渲染');
    assert.ok(!doneItem[0].includes('zu-spnav-dot') && !doneItem[0].includes('zu-spnav-live'), '完成任务无点无估速行');
  });

  test('v481: header count follows the nav dot definition (slot-only + active records), not estimate freshness', () => {
    const sub = { total: 10, active: true, requests: 2, models: [],
      list: [
        { task: 'running-with-record', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_run0001',
          input: 1, output: 1, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 1, last: 1, active: true },
        { task: 'finished', title: 't', agent: 'zcode-gen', sid: 'sess_subagent_done0002',
          input: 1, output: 1, cache_read: 0, reasoning: 0, cache_write: 0, requests: 1, tps_avg: 1, last: 1, active: false },
      ] };
    const panel = makePanel();
    runBuild(panel, sub, '', { subRate: { slots: { sess_subagent_slot03: { rate: 5, at: Date.now() } } } });
    assert.ok(panel.__html.includes('2 个子代理运行中'), '计数=左列运行中数（active 记录 + 槽位-only 各 1，已完成不计）');
    const item = panel.__html.match(/<button[^>]*data-sid="sess_subagent_slot03"[\s\S]*?<\/button>/);
    assert.ok(item && item[0].includes('zu-spnav-dot'), '槽位-only 新会话（rec===null）仍有点');
  });

  test('v481: thinking-phase slot (no estimate yet) still counts as running', () => {
    const sub = { total: 1, active: false, requests: 1, models: [], list: [] };
    const panel = makePanel();
    runBuild(panel, sub, '', { subRate: { slots: { sess_subagent_think09: { rate: null, at: Date.now() } } } });
    assert.ok(panel.__html.includes('1 个子代理运行中'), '思考期（rate=null）不少报——旧逻辑此处为「暂无运行中的子代理」');
    assert.ok(!panel.__html.includes('暂无运行中的子代理'), '不再出现空运行态');
  });

  test('v481: 800ms tick refreshes nav live lines, not only detail .subrate spans', () => {
    const tickSource = getNamedSlice('subRateTickPanel');
    const spans = [{ attrs: { 'data-sid': 'sess_x' }, textContent: 'stale', getAttribute(k) { return this.attrs[k]; } }];
    const ctx = {
      inactive: () => false,
      subPopOpen: () => true,
      subRateTimer: 1,
      clearInterval: () => {},
      subPanel: { querySelectorAll: (sel) => (sel.includes('zu-spnav-live') ? spans : []) },
      subRateSlotText: () => 'est 9.9 t/s',
    };
    vm.runInNewContext(tickSource + '\nsubRateTickPanel();', ctx);
    assert.equal(spans[0].textContent, 'est 9.9 t/s', '左列估速行随 tick 刷新（此前只在重建时写一次）');
  });
}

test('footer copy is state-driven three-state wording in both languages (3.2: inclusion copy + session-total entry)', () => {
  // v732（Issue #862，specs/stat-inspector-3.md §11.2）显式取代 v217 固定文案：
  // footer 由真实归集状态驱动三态（complete 计入 / partial 待确认 / unavailable 未完整），
  // 空态照旧；「查看会话累计」入口随任务在场。措辞不许顺手改写。
  const src = readOverlaySource();
  assert.match(src, /子代理用量已计入会话累计；此处为拆分明细，不重复相加。/);
  assert.match(src, /Subagent usage is included in the session total; this is the breakdown, not an addition\./);
  assert.match(src, /已确认的子代理用量已计入会话累计，部分归属待确认。/);
  assert.match(src, /Confirmed subagent usage is included in the session total; some attribution is pending\./);
  assert.match(src, /统一统计暂不可用，当前会话累计未完整计入子代理。/);
  assert.match(src, /Unified stats are unavailable; the session total does not fully include subagent usage\./);
  assert.match(src, /暂无子代理用量。/);
  assert.match(src, /查看会话累计/);
  assert.match(src, /View session total/);
});

/* ---------- 「查看会话累计」的唤起目标（每日巡检 2026-12-11 WDA-172） ---------- */
/* 子面板 footer 的入口按真实打开方式唤起会话卡：win 格可见就开它的 tooltip；被折叠链收进「···」才还菜单。
 * 曾在 win 格不可见时无条件回退 moreButton.click()——精简主题（条不显示）或主题里根本没有会话格时，那个按钮
 * 自己也不可见、菜单零条目，结果收掉子面板后弹出一个钉在屏幕左上角 (8,8) 的空菜单。 */
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');
const sessOpenSource = sliceOverlay(
  'if (e.target && e.target.closest && e.target.closest("[data-zu-ua-sessopen]")) {',
  '\n      if (subPopMode === "preview")',
  { file: 'src/overlay/10-instance-subpanel-and-composer.js' });
function runSessOpen({ winVisible, moreVisible, hasMore = true } = {}) {
  const log = [];
  const winCell = { offsetParent: winVisible ? {} : null };
  const more = hasMore ? { isConnected: true, offsetParent: moreVisible ? {} : null, click: () => { log.push('more.click'); } } : undefined;
  const ctx = {
    inactive: () => false,
    subPopClose: (restore, cause) => { log.push('subPopClose:' + cause); },
    main: { querySelectorAll: (sel) => { log.push('q:' + sel); return [winCell]; } },
    showTipFor: (el) => { log.push('showTipFor:' + (el === winCell)); },
    subPopMode: 'pinned',
    e: { target: { closest: (sel) => (sel === '[data-zu-ua-sessopen]' ? {} : null) }, stopPropagation: () => { log.push('stop'); } },
  };
  if (more) ctx.moreButton = more;
  vm.runInNewContext('(function () {' + sessOpenSource + '\n})();', ctx);   // 切片里有顶层 return：包进函数再跑
  return log;
}

test('session-total entry: win 格可见 → 收面板并直接开它的 tooltip，不碰「···」', () => {
  assert.deepEqual(runSessOpen({ winVisible: true, moreVisible: true }),
    ['stop', 'q:.it[data-zu-key="win"]', 'subPopClose:ua-session-link', 'showTipFor:true']);
});
test('session-total entry: win 格被折叠进「···」且按钮可见 → 收面板并还菜单（既有兜底保留）', () => {
  assert.deepEqual(runSessOpen({ winVisible: false, moreVisible: true }),
    ['stop', 'q:.it[data-zu-key="win"]', 'subPopClose:ua-session-link', 'more.click']);
});
test('session-total entry: win 格与「···」都不可见（精简主题 / 关掉会话格）→ 没有可唤起的入口：不收面板、不点隐藏按钮', () => {
  assert.deepEqual(runSessOpen({ winVisible: false, moreVisible: false }), ['stop', 'q:.it[data-zu-key="win"]']);
});
test('session-total entry: 没有 moreButton 变量且 win 格不可见 → 不抛、不收面板', () => {
  assert.deepEqual(runSessOpen({ winVisible: false, hasMore: false }), ['stop', 'q:.it[data-zu-key="win"]']);
});
