'use strict';
/* RaxBox Performance 2.0 · P3 固定任务面板（trace）切片测试（p3/interface-freeze.md §2/§4）。
 * 载入 05-perf-trace-panel-core.js / 05-perf-trace-panel-ui.js 两分片 + 00 的 Token／图标注册表与
 * 转义层，在 VM 里直测「域回执 → 分类 → 树/KPI/路径/几何/详情 → HTML」的纯投影，以及分页合并、
 * 回执看门狗（丢失不悬挂）与行数上限。交互（真点 pin 入口、Esc 还焦、外点关闭、暂停跟随冻结）在
 * tests/perf-trace-panel-browser.test.cjs 的隔离 Chromium 里验。 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart, readOverlayProduct, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'overlay');
const registry = readOverlayPart('00-ui-a-tokens-and-icons.js');
const formatters = readOverlayPart('00-ui-c-formatters.js');   // zuEsc（本分片出口转义同源）
const core = readOverlayPart('05-perf-trace-panel-core.js');
const ui = readOverlayPart('05-perf-trace-panel-ui.js');

function makeCtx(opts = {}) {
  const timers = [];
  const requests = [];
  const raCalls = [];
  const ctx = vm.createContext({
    L: (zh, en) => (opts.lang || 'zh') === 'en' ? en : zh,
    Math, JSON, isFinite, Date, Object, Array, String, Number,
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms }); return id; },
    clearTimeout: (id) => { for (const t of timers) if (t.id === id) t.fired = true; },
    pluginRequest: (action, extra, done) => { const id = 'req-' + (requests.length + 1); requests.push({ id, action, extra, done }); return id; },
    zuFeatureEnabled: (id) => id === 'nativeContext' ? opts.nativeContext !== false : true,
    requestHostAction: (feature, action, args) => { raCalls.push({ feature, action, args }); return 'ra-' + (raCalls.length + 1); },
    requests, timers, raCalls,
  });
  vm.runInContext(registry + '\n' + formatters + '\n' + core + '\n' + ui, ctx);
  return ctx;
}
const c = makeCtx();
const st = () => c.ZU_TRACE_PANEL;
/* 与冻结 §2 相同形状的 trace 回执工厂（打桩域回执；域未激活不影响用例）。 */
function traceReply(spans, kpi, path, extra) {
  return { ok: true, requestId: 'req-1', sessionId: 'sess_x',
    perf: Object.assign({ v: 1, ok: true, op: 'trace', source_key: 'k', as_of_ms: 1766000000000,
      data: Object.assign({ scope: { kind: 'turn', turn_id: 'turn_a' }, window: { since_ms: 1000, until_ms: 16000 },
        revision: 'r1', root: { session_id: 'sess_x', turn_id: 'turn_a' }, spans, coverage: { eligible: spans.length, total: spans.length, excluded_by_reason: {}, partial: false },
        kpi, path }, extra || {}), next_cursor: '' }, extra && extra.__perf ? extra.__perf : {}) };
}
const span = (id, parentId, kind, category, start, end, more) =>
  Object.assign({ id, parent_id: parentId, kind, category, leaf: kind !== 'turn' && kind !== 'agent', session_id: 'sess_x',
    turn_id: 'turn_a', status: 'completed', start, end, clipped: false, tool_class: null }, more || {});

test('回执分类与状态文案：ready／信封失败／unavailable／unknown action／坏形状各归其位', () => {
  const good = c.zuTraceReplyView(traceReply([], null, null));
  assert.equal(good.state, 'ready');
  assert.equal(good.nextCursor, '');
  const envFail = c.zuTraceReplyView({ ok: true, perf: { v: 1, ok: false, error: { code: 'UNSUPPORTED' } } });
  assert.equal(envFail.state, 'unsupported');
  assert.equal(envFail.reason, 'UNSUPPORTED');
  const unavail = c.zuTraceReplyView({ ok: false, status: 'unavailable', reason: 'restart_required' });
  assert.equal(unavail.state, 'unavailable');
  const legacy = c.zuTraceReplyView({ error: "unknown action: perf-trace" });
  assert.equal(legacy.state, 'unavailable');
  assert.equal(legacy.reason, 'unknown_action');
  const bad = c.zuTraceReplyView({ ok: true, perf: { v: 1, ok: true, data: 'not-an-object' } });
  assert.equal(bad.state, 'error');
  assert.equal(c.zuTraceReplyView(null).state, 'error');
  /* 文案：域未重启与远端各自如实，不混用 */
  assert.match(c.zuTraceStateText({ state: 'unavailable', reason: 'restart_required' }), /重启/);
  assert.match(c.zuTraceStateText({ state: 'unavailable', reason: 'remote_scope' }), /远端/);
  assert.match(c.zuTraceStateText({ state: 'error', reason: 'timeout' }), /超时/);
});

test('KPI 六桶条：互斥桶真实占比（5+4+3+3=15 案例），peak 在场；partial 时如实标注差值', () => {
  const kpi = c.zuTraceKpiModel({ wall_ms: 15, working_ms: 30, active_ms: 20,
    buckets: { gen_ms: 5, wait_ms: 0, tool_ms: 4, other_ms: 3, overlap_ms: 3, unknown_ms: 0 }, peak: 2, coverage: 'complete' }, c.zuTraceFmtDur);
  assert.ok(kpi, '六桶有值时出条');
  assert.equal(JSON.stringify(kpi.segs.map(s => s.key)), JSON.stringify(['gen', 'tool', 'other', 'overlap']), '零值桶不画（缺不是 0）');
  assert.equal(kpi.total, 15);
  const pctSum = Math.round(kpi.segs.reduce((a, s) => a + s.pct, 0));
  assert.equal(pctSum, 100, '段宽合计 100%');
  assert.equal(kpi.peak, 2);
  assert.equal(kpi.partial, false);
  /* partial：六桶和 < 墙钟（差值＝未覆盖），标注文案给差值语义（冻结 §2 铁律：不许静默假全量） */
  const part = c.zuTraceKpiModel({ wall_ms: 100, working_ms: 15, active_ms: 15,
    buckets: { gen_ms: 5, wait_ms: 0, tool_ms: 4, other_ms: 3, overlap_ms: 3, unknown_ms: 0 }, peak: 1, coverage: 'partial' }, c.zuTraceFmtDur);
  assert.equal(part.partial, true);
  assert.equal(part.underWall, 85);
  /* 缺整个 kpi → null（UI 给「没有返回 KPI」的 unknown 布局，不崩） */
  assert.equal(c.zuTraceKpiModel(null, c.zuTraceFmtDur), null);
  assert.equal(c.zuTraceKpiModel({}, c.zuTraceFmtDur), null, '键全缺也无条可画');
  /* 缺个别增量键（旧信封）：只画有值的桶 */
  const legacy = c.zuTraceKpiModel({ gen_ms: 8 }, c.zuTraceFmtDur);
  assert.equal(JSON.stringify(legacy.segs.map(s => s.key)), JSON.stringify(['gen']));
});

test('路径行：proven 才有关键路径与阻塞贡献；degraded 不造边不写「阻塞」，slow_branch 只说「最后完成」', () => {
  const ok = c.zuTracePathModel({ status: 'proven', reason: null, nodes: ['req:1', 'req:2'], edges: [], slow_branch_turn_id: null, blocking_ms: 7000 }, c.zuTraceFmtDur);
  assert.equal(ok.degraded, false);
  assert.match(ok.text, /关键路径 2 段/);
  assert.match(ok.text, /7\.0s/);
  assert.equal(JSON.stringify(ok.nodes), JSON.stringify({ 'req:1': 1, 'req:2': 1 }));
  const cyc = c.zuTracePathModel({ status: 'degraded', reason: 'cycle', nodes: [], edges: [], slow_branch_turn_id: 'turn_b', blocking_ms: null }, c.zuTraceFmtDur);
  assert.equal(cyc.degraded, true);
  assert.match(cyc.text, /环/);
  assert.ok(!/阻塞/.test(cyc.text), 'degraded 文案不写「阻塞」');
  assert.match(cyc.text, /最后完成：turn_b/);
  assert.equal(JSON.stringify(cyc.nodes), '{}');
  assert.equal(c.zuTracePathModel(null, c.zuTraceFmtDur), null, 'path 缺键整行不出');
});

test('跨度树：parent_id 挂靠、孤儿挂根、自身成环不死循环；折叠后只留容器行', () => {
  const spans = [
    span('turn:a', null, 'turn', 'turn', 1000, 16000),
    span('req:1:waiting', 'turn:a', 'request', 'waiting', 1000, 3000),
    span('req:1:generation', 'turn:a', 'request', 'generation', 3000, 12000, { request: { accuracy: 'derived' } }),
    span('tool:5', 'turn:a', 'tool', 'tool', 5000, 8000, { tool_class: 'terminal' }),
    span('agent:child', 'turn:a', 'agent', 'agent', 4000, 15000, { child_session_id: 'sess_child_9abc' }),
    span('orphan', 'turn:missing', 'request', 'generation', 2000, 4000),
  ];
  const rows = c.zuTraceTree(spans);
  assert.equal(rows.length, 6, '孤儿不丢');
  const byId = {};
  for (const r of rows) byId[r.span.id] = r;
  assert.equal(byId['turn:a'].depth, 0);
  assert.equal(byId['req:1:waiting'].depth, 1);
  assert.equal(byId['agent:child'].depth, 1);
  assert.equal(byId['orphan'].depth, 0, '父缺失挂根');
  /* 子层排序按 (start,id)：waiting(1000) → generation(3000) → agent(4000) → tool(5000)。 */
  const kids = rows.filter(r => r.depth === 1).map(r => r.span.id);
  assert.equal(JSON.stringify(kids), JSON.stringify(['req:1:waiting', 'req:1:generation', 'agent:child', 'tool:5']), '子层按真实开始时刻排序，不是事件序号');
  /* 自引用不进 children（parent===me 防护），walk 不死循环 */
  const selfLoop = c.zuTraceTree([span('turn:s', 'turn:s', 'turn', 'turn', 0, 10)]);
  assert.equal(selfLoop.length, 1);
  /* 折叠：容器折叠后子树整段跳过（挂根的 orphan 不受影响，照常显示） */
  const vis = c.zuTraceVisibleRows(rows, { 'turn:a': 1 });
  assert.equal(JSON.stringify(vis.map(r => r.span.id)), JSON.stringify(['turn:a', 'orphan']));
  const visOpen = c.zuTraceVisibleRows(rows, {});
  assert.equal(visOpen.length, 6);
});

test('瀑布几何是真实时间尺度：同窗内两倍的时长画两倍的宽；越窗裁剪、开口与无起点各自如实', () => {
  const win = { from: 0, until: 4000, span: 4000 };
  const short = c.zuTraceGeom(span('a', null, 'request', 'generation', 0, 1000), win);
  const long = c.zuTraceGeom(span('b', null, 'request', 'generation', 0, 2000), win);
  assert.equal(short.x, 0); assert.equal(short.w, 25);
  assert.equal(long.x, 0); assert.equal(long.w, 50, '两倍时长＝两倍宽（禁止按事件序号伪造等时距）');
  const mid = c.zuTraceGeom(span('c', null, 'request', 'tool', 1000, 2000), win);
  assert.equal(mid.x, 25); assert.equal(mid.w, 25);
  /* 越窗裁剪 + clipped 标记（左缘：换一个 from>0 的窗口）；负起点是无效哨兵，如实不画 */
  const leftWin = { from: 2000, until: 4000, span: 2000 };
  const left = c.zuTraceGeom({ id: 'd', start: 0, end: 3000 }, leftWin);
  assert.equal(left.x, 0); assert.equal(left.w, 50);
  assert.equal(left.clipped, true);
  const tail = c.zuTraceGeom({ id: 'e', start: 3500, end: 9000 }, win);
  assert.equal(tail.w, 12.5, '右缘裁到窗口尽头');
  assert.equal(tail.clipped, true);
  assert.equal(c.zuTraceGeom({ id: 'neg', start: -1000, end: 500 }, win).x, null, '负起点不画（服务端本就排除）');
  /* end null（进行中／未落库）：开口标记，不补墙钟右缘 */
  const openRow = c.zuTraceGeom({ id: 'f', start: 1000, end: null }, win);
  assert.equal(openRow.open, true);
  assert.equal(openRow.w, 0);
  /* start null：不画条 */
  assert.equal(c.zuTraceGeom({ id: 'g', start: null, end: 500 }, win).x, null);
  /* 窗口缺失：不画条不猜 */
  assert.equal(c.zuTraceGeom({ id: 'h', start: 1, end: 2 }, null).x, null);
  /* 窗口缺键时退回跨度本身的最旱开始～最晚结束 */
  const w2 = c.zuTraceWindowOf({}, [span('a', null, 'request', 'generation', 100, 900), span('b', null, 'request', 'tool', 0, 500)]);
  assert.equal(JSON.stringify(w2), JSON.stringify({ from: 0, until: 900, span: 900 }));
  assert.equal(c.zuTraceWindowOf({}, []), null);
});

test('span 详情：类别/状态/起止/时长/工具类别/口径逐项在场，缺值一律「—」', () => {
  const rich = c.zuTraceSpanDetail(span('tool:5', 'turn:a', 'tool', 'tool', 1000, 9000, { tool_class: 'terminal' }), c.zuTraceFmtDur);
  const get = (label) => { const row = rich.find(r => r[0] === label); return row ? row[1] : null; };
  assert.match(get('类别'), /工具/);
  assert.equal(get('状态'), '完成');
  assert.equal(get('时长'), '8.0s');
  assert.equal(get('工具类别'), '终端');   // tool_class=terminal → 类别展示标签（不露工具名）
  assert.ok(rich.some(r => r[0] === '开始' && r[1] !== '—'));
  const poor = c.zuTraceSpanDetail(span('req:x', null, 'request', 'waiting', null, null, { status: null }), c.zuTraceFmtDur);
  const pget = (label) => { const row = poor.find(r => r[0] === label); return row ? row[1] : null; };
  assert.equal(pget('状态'), '—');
  assert.equal(pget('开始'), '—');
  assert.equal(pget('结束'), '进行中', 'end 为 null 如实说进行中');
  assert.equal(pget('时长'), '—');
  const agent = c.zuTraceSpanDetail(span('agent:c', null, 'agent', 'agent', 0, 10, { child_session_id: 'sess_abcdef' }), c.zuTraceFmtDur);
  assert.ok(agent.some(r => r[0] === '子会话' && /abcdef/.test(r[1])));
  assert.equal(c.zuTraceSpanDetail(null, c.zuTraceFmtDur), null);
});

test('实时行：投影分支映射为同一套行模型，开跨度标进行中、按 start 排序、行数有界', () => {
  const branch = { streamId: 'turn_a', terminal: null,
    spans: [
      { activity: 'tool', start: 2000, end: 5000 },
      { activity: 'generation', start: 1000, end: null },
      { activity: 'thinking', start: 500, end: 900 },
      { activity: 'agent', start: 2500, end: 6000 },
    ] };
  const live = c.zuTraceLiveRows(branch, 7000, 8);
  assert.ok(live && live.rows);
  assert.equal(JSON.stringify(live.rows.map(r => r.category)), JSON.stringify(['thinking', 'generation', 'tool', 'agent']), '按真实开始时刻排序');
  assert.equal(JSON.stringify(live.win), JSON.stringify({ from: 500, until: 7000, span: 6500 }));
  assert.equal(live.rows[1].end, null);
  assert.equal(live.rows[1].status, 'running');
  /* 行数上限与空分支 */
  const many = c.zuTraceLiveRows({ spans: Array.from({ length: 12 }, (_, i) => ({ activity: 'tool', start: i * 10, end: i * 10 + 5 })) }, 1000, 8);
  assert.equal(many.rows.length, 8);
  assert.equal(many.total, 12);
  assert.equal(c.zuTraceLiveRows({ spans: [] }, 1000, 8), null);
  assert.equal(c.zuTraceLiveRows(null, 1000, 8), null);
});

test('在扩展中打开（§8 遗留启用项）：门开点击发 open-ext-view viewId=performance；nativeContext 门关仍置灰且不发', () => {
  /* 门开（夹具/桌面缺省）：可用态＋点击走既有壳 requestHostAction */
  const vm2 = makeCtx();
  assert.equal(vm2.zuTraceExtReady(), true);
  assert.equal(vm2.zuTraceExtBtn().disabled, false);
  vm2.zuTraceOpenExt();
  assert.equal(vm2.raCalls.length, 1, '门开点击发出一次调用');
  assert.deepEqual(JSON.parse(JSON.stringify(vm2.raCalls[0])),
    { feature: 'nativeContext', action: 'open-ext-view', args: { viewId: 'performance' } });
  /* 门关：渲染层保持置灰＋title 说明（壳内还有第二道门），点击不发 */
  const vm3 = makeCtx({ nativeContext: false });
  assert.equal(vm3.zuTraceExtReady(), false);
  const btn = vm3.zuTraceExtBtn();
  assert.equal(btn.disabled, true, 'feature 门关时仍置灰');
  assert.match(btn.title, /nativeContext/);
  vm3.zuTraceOpenExt();
  assert.equal(vm3.raCalls.length, 0, '门关点击不发出调用');
});

test('查询体：有轮 id 查那一轮，没有退回会话小页；include_kpi 进选项（冻结 §2）', () => {
  const q1 = c.zuTraceQueryFor('sess_x', 'turn_a', 200);
  assert.equal(JSON.stringify(q1), JSON.stringify({ schema_version: 1, scope: { kind: 'turn', session_id: 'sess_x', turn_id: 'turn_a' }, limit: 200, include_kpi: true }));
  const q2 = c.zuTraceQueryFor('sess_x', '', 0);
  assert.equal(JSON.stringify(q2.scope), JSON.stringify({ kind: 'session', session_id: 'sess_x' }));
  assert.equal(q2.limit, 200);
});

test('分页合并：游标翻页按 id 去重拼接，KPI/路径取新页；非 ready 不闪掉旧数据', () => {
  const page1 = traceReply([span('turn:a', null, 'turn', 'turn', 1000, 16000), span('req:1', 'turn:a', 'request', 'generation', 2000, 9000)],
    { wall_ms: 15, working_ms: 7, active_ms: 7, buckets: { gen_ms: 7, wait_ms: 0, tool_ms: 0, other_ms: 0, overlap_ms: 0, unknown_ms: 0 }, peak: 1, coverage: 'complete' },
    { status: 'proven', reason: null, nodes: ['req:1'], edges: [], slow_branch_turn_id: null, blocking_ms: 7 });
  c.zuTraceApplyReply(page1, false);
  assert.equal(st().good.rows.length, 2);
  assert.equal(st().nextCursor, '');
  assert.equal(st().good.kpi.total, 7);
  /* 第二页带游标与一条新跨度 + 一条重复：去重后只加新行 */
  const page2 = traceReply([span('req:1', 'turn:a', 'request', 'generation', 2000, 9000), span('tool:5', 'turn:a', 'tool', 'tool', 5000, 8000)],
    { wall_ms: 15, working_ms: 10, active_ms: 10, buckets: { gen_ms: 7, wait_ms: 0, tool_ms: 3, other_ms: 0, overlap_ms: 0, unknown_ms: 0 }, peak: 2, coverage: 'complete' },
    { status: 'proven', reason: null, nodes: ['req:1'], edges: [], slow_branch_turn_id: null, blocking_ms: 7 });
  page2.perf.next_cursor = '';
  c.zuTraceApplyReply(page2, true);
  assert.equal(st().good.rows.length, 3, '重复 id 不重复入树');
  assert.equal(st().good.kpi.total, 10, 'KPI 取新页（冻结 §2：KPI 不分页，每页同值）');
  /* 失败回执：保留上一次的 good（同 HUD 刷新不闪降级） */
  c.zuTraceApplyReply({ ok: false, status: 'unavailable', reason: 'restart_required' }, false);
  assert.equal(st().good.rows.length, 3, '旧数据仍在');
  assert.equal(st().view.state, 'ready');
});

test('回执丢失不悬挂：看门狗到点火线降级为超时；换代/关闭后的迟到回包按代际丢弃', () => {
  const vm2 = makeCtx();
  const s2 = () => vm2.ZU_TRACE_PANEL;
  s2().on = true; s2().view = { state: 'none', reason: '', data: null };
  vm2.zuTraceSend(vm2.zuTraceQueryFor('sess_x', 'turn_a', 200), false);
  assert.equal(vm2.requests.length, 1);
  assert.equal(s2().view.state, 'loading');
  assert.equal(s2().watchdog !== 0, true, '在途时有看门狗');
  /* 点火看门狗：没有 good 就降级为超时文案（不悬挂在 loading）；同代迟到回包仍照常采用
   * （与 HUD 明细同口径：超时只是不再等待，回包来了数据还是真的） */
  vm2.timers[0].fn();
  assert.equal(s2().view.state, 'error');
  assert.equal(s2().view.reason, 'timeout');
  vm2.requests[0].done({ ok: true, perf: { v: 1, ok: true, data: { spans: [], window: { since_ms: 1, until_ms: 2 }, kpi: null, path: null } } });
  assert.equal(s2().view.state, 'ready', '同代迟到回包照常采用');
  /* 换代后的迟到回包：seq 已前进，旧回调直接丢弃（不覆盖新请求的状态） */
  const vm3 = makeCtx();
  vm3.ZU_TRACE_PANEL.on = true;
  vm3.zuTraceSend(vm3.zuTraceQueryFor('sess_x', '', 200), false);
  const oldDone = vm3.requests[0].done;
  vm3.zuTraceSend(vm3.zuTraceQueryFor('sess_x', '', 200), false);
  assert.equal(vm3.requests.length, 2);
  oldDone({ ok: true, perf: { v: 1, ok: true, data: { spans: [{ id: 'old', start: 1, end: 2 }], window: { since_ms: 1, until_ms: 2 }, kpi: null, path: null } } });
  assert.equal(vm3.ZU_TRACE_PANEL.good, null, '旧代回包被 seq 判定丢弃');
  vm3.requests[1].done({ ok: true, perf: { v: 1, ok: true, data: { spans: [], window: { since_ms: 1, until_ms: 2 }, kpi: null, path: null } } });
  assert.equal(vm3.ZU_TRACE_PANEL.view.state, 'ready', '新代回包照常采用');
  /* R2-F1 承重钉：回包后看门狗句柄清零且 clearTimeout 真被调（只置 0 不清句柄的回归在这里红；
   * 旧代回包被丢弃时不得误拆当前看门狗——timers[1].fired 只应由新代回包触发） */
  assert.equal(vm3.ZU_TRACE_PANEL.watchdog, 0, '回包后看门狗句柄清零（R2-F1）');
  assert.equal(vm3.timers[1].fired, true, 'clearTimeout 真被调（R2-F1：不是只置 0）');
  assert.equal(vm3.timers[0].fired, true, '换代时旧看门狗已随新 send 的 arm 清掉');
});

test('行数上限（T19 面板侧虚拟化）：可见 DOM 行有界，超出的给「去扩展视图」说明', () => {
  const many = [];
  for (let i = 0; i < 400; i++) many.push(span('req:' + i, null, 'request', 'generation', 1000 + i, 1001 + i));
  const rows = c.zuTraceTree(many);
  const html = c.zuTraceRowsHtml(rows, { from: 0, until: 4000, span: 4000 }, { collapsed: {}, detailId: '' });
  const rowCount = (html.match(/data-zu-tr-act="detail"/g) || []).length;
  assert.equal(rowCount, c.ZU_TRACE_ROW_CAP, '渲染行数钉在 240');
  assert.ok(html.includes('class="zu-trace-list"'));
});

/* ---------- 登记与接线（对源码与构建产物断言；与 usage-detail 的八处登记点同款） ---------- */
const rd = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

test('登记点：.zu-trace-panel 进 Token 根／启动自清／no-drag 自有规则／外点豁免／inModal／isOwnOverlay／OWN_LAYER_SEL／perf-observe', () => {
  assert.ok(rd('00-ui-a-tokens-and-icons.js').includes('".zu-trace-panel"'), '#1 ZU_UI_ROOTS');
  assert.ok(rd('00-boot-state-i18n.js').includes('.zu-trace-panel,.zu-rot-pk-dlg'), '#2 启动自清');
  assert.ok(/\.zu-trace-panel\{-webkit-app-region:no-drag\}/.test(rd('06-instance-dom-and-styles.js')), '#3 no-drag 自有规则');
  assert.ok(rd('08-instance-bridge-and-subrate.js').includes('.zu-mp-ov,.zu-trace-panel,.zu-compact-dlg'), '#4 tip 外点豁免');
  assert.ok(rd('09-instance-settings-and-notes.js').includes('.zu-mp-ov,.zu-trace-panel,.zu-compact-dlg'), '#5 inModal 豁免');
  const s10 = rd('10-instance-subpanel-and-composer.js');
  assert.ok(s10.includes('.zusage-exc,.zu-trace-panel,.zu-mp-ov'), '#6 isOwnOverlay');
  assert.ok(s10.includes('var OWN_LAYER_SEL = ".zu-arc-logdlg,.zusage-panel,#zu-ah-panel,.zu-mp-ov,.zu-trace-panel,'), '#7 OWN_LAYER_SEL');
  assert.ok(rd('05-perf-observe.js').includes('.zu-more-panel,.zu-trace-panel,.zu-rot-pk-dlg'), '#8 性能观测自有 UI 归属');
  /* 产物自 #943 起在构建期去注释（scripts/js_strip_comments.py）：注释头只存在于带注释的源码视图；
   * 「core 分片确实进了产物」改用只在 core 分片出现一次的代码锚点对产物断言（每日巡检 2026-12-16 WDA-268）。 */
  assert.ok(readOverlaySource().includes('P3 固定任务面板（trace）核心投影'), '源码视图含 core 分片头');
  const built = readOverlayProduct();
  assert.ok(built.includes('function zuTraceReplyView(reply) {'), '构建产物含 core 分片代码（zuTraceReplyView）');
  assert.ok(built.includes('body>.zu-trace-panel') || built.includes('.zu-trace-panel{-webkit-app-region:no-drag}'), '构建产物含 no-drag 规则');
});

test('接线：pin 入口开面板（08 click／11 chip），解除固定三处收面板；插件分片计数随 106 走', () => {
  const s08 = rd('08-instance-bridge-and-subrate.js');
  assert.ok(s08.includes('zuTracePanelOpenForHud(tip)'), '08：pin 点开面板');
  assert.ok(s08.includes('zuTracePanelHideForHud(tip, cause, hudCellForPanel)'), '08：hideTip 解除固定即收面板（带 cause 与还焦锚）');
  assert.ok(s08.includes('ZUsagePerfTracePanel.closeFrom(owner, cause === "outside" ? "tip-hide-mouse" : "tip-hide")'), '08：收起助手按驱动方式分类（外点不移动焦点）');
  assert.ok(s08.includes('function zuTracePanelOpenForHud(owner)'), '08：开启装配助手在实例闭包（sid/store 都在这里）');
  const s01 = rd('01-git-and-doc-tooltips.js');
  assert.ok(s01.includes('ZUsagePerfTracePanel.closeFrom(tpsTip, "tip-hide")'), '01：精简 chip 收起链同权');
  const s11 = rd('11-instance-toolbar-chips.js');
  assert.ok(s11.includes('ZUsagePerfTracePanel.open({ owner: tpsTip'), '11：chip 固定开面板');
  assert.ok(s11.includes('ZUsagePerfTracePanel.closeFrom(tpsTip, "unpin")'), '11：chip 解除固定收面板');
  const pp = fs.readFileSync(path.join(ROOT, 'tests', 'test_plugin_package.py'), 'utf8');
  assert.ok(pp.includes('05-perf-trace-panel-core.js') && pp.includes('len(parts), 106'), '分片计数钉在场（92＋重落线合并带入 main 地线新增分片＋composer-status 分片＋1 周期消费联动浮层＋9 主题常驻分片（按需下载架构）＋1 05-resmon-theme 分片（#1029）＋1 05-sidebar-community-button 分片（社区讨论导航入口），与 plugin_package 同源）');

  const scope = fs.readFileSync(path.join(ROOT, 'tests', 'overlay-resmon-scope.test.cjs'), 'utf8');
  assert.ok(scope.includes('NEW_SHARDS.length, 19'), 'NEW_SHARDS 表述已更新（#1029 后 10 个 05-perf-*＋9 个 05-resmon-*）');
});

test('Token 包装合同：颜色全部走 --zu-ui-c-* 带宿主回退（删包装应有棘轮红——此处钉形态）', () => {
  const uiSrc = ui;
  /* 每一处颜色语义类都经 Token 包装：裸 #hex 只允许出现在 var( 的回退位里 */
  const bare = uiSrc.match(/(?<!var\(--zu-ui-[a-z0-9-]+,)(?<!var\(--color-[a-z0-9-]+,)#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/g) || [];
  assert.deepEqual(bare, [], '出现回退位之外的裸色：' + bare.join(','));
  assert.ok(uiSrc.includes('var(--zu-ui-c-tooltip-bg,var(--color-tooltip,'), '面板底色走 Token 包装');
  assert.ok(uiSrc.includes('font-size:var(--zu-ui-fs-'), '字号一律 Token');
  assert.ok(!/<svg/.test(uiSrc), '源码不写 svg 起始标签（图标走 ZU_ICONS）');
  assert.ok(!uiSrc.includes('prefers-reduced-motion'), '全局规则（站长 2026-12-18 裁定）：不设减少动效降级');
});

/* ---------- 就地刷新的签名幂等（每日巡检 2026-12-11 WDA-171） ---------- */
/* zuTraceRender 在每次投影推送后跑，自述「签名不变就一个字节都不动」。实时签名曾直接拿 win.until——
 * 它含 Date.now()，每拍必变，于是流式期间每次 store 推送都把 body（KPI＋最多 240 行瀑布）整段重建 innerHTML。
 * 这里给面板一副最小字段桩，让 zuTraceRender 真正跑到 body 写入，按可控时钟数 innerHTML 的写次数。 */
function makeRenderHost(now0) {
  let now = now0;
  class FakeDate extends Date { static now() { return now; } }
  const names = ['state', 'meta', 'follow', 'body', 'scroll', 'note', 'ext'];
  const fields = {};
  const mk = (name) => {
    const el = { name, textContent: '', hidden: false, scrollTop: 0, attrs: {}, writes: 0, html: '',
      getAttribute(k) { return k === 'data-zu-trace-f' ? name : (k in this.attrs ? this.attrs[k] : null); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      get innerHTML() { return this.html; },
      set innerHTML(v) { this.html = v; this.writes++; } };
    fields[name] = el;
    return el;
  };
  const els = names.map(mk);   // 字段元素只建一次：zuTraceFields 会按 root 缓存，每次查询新建会让引用对不上
  const root = { parentNode: {}, querySelectorAll: (sel) => (sel === '[data-zu-trace-f]' ? els : []), querySelector: () => null };
  const ctx = vm.createContext({
    L: (zh) => zh, Math, JSON, isFinite, Date: FakeDate, Object, Array, String, Number,
    setTimeout: () => 0, clearTimeout: () => {}, pluginRequest: () => 'req', requestHostAction: () => 'ra',
    zuFeatureEnabled: () => true,
  });
  vm.runInContext(registry + '\n' + formatters + '\n' + core + '\n' + ui, ctx);
  const st = ctx.ZU_TRACE_PANEL;
  st.on = true; st.root = root; st.follow = true;
  st.turnKey = 'turn_a';   // 实时分支按轮键取（zuTraceLiveBranch：先 branch(turnKey)，没有才退回快照首支）
  st.good = { raw: [], rows: [], kpi: null, path: null, win: null };   // 历史区给空数据：正文里只剩实时活动区
  const host = { ctx, st, body: fields.body, setNow: (v) => { now = v; } };
  host.setSpans = (spans) => { st.proj = { branch: () => ({ spans }), snapshot: () => ({ branches: [] }) }; };
  host.setSpans([{ activity: 'tool', start: 1000, end: 2000 }, { activity: 'agent', start: 1500, end: 2600 }]);
  return host;
}

/* 画面上没有开口跨度时不随时间重建、几何冻结在快照上，是有意的：窗口右端虽然仍跟着 now 走，但重建只由数据变化
 * 触发（原实现把 win.until 放进签名，没有开口跨度时也每拍重建，正是要修的浪费）。秒级时间桶只在画面上有开口
 * 跨度时才进签名——所以这里必须跨秒推进：桶若无条件进签名，只在同一秒内推进的断言看不出来。 */
test('就地刷新的签名只认数据：画面上没有开口跨度时，时刻走了（跨秒也一样）也不重建 body', () => {
  const h = makeRenderHost(100000);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '首帧写一次');
  assert.ok(h.body.html.includes('zu-trace-lead'), '实时活动区确实画出来了（前提成立）：' + h.body.html.slice(0, 200));
  h.setNow(100007);   // 下一次 store 推送：数据没变，只是过了几毫秒
  h.ctx.zuTraceRender();
  h.setNow(100500);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '数据未变：签名不得随 Date.now() 变化（win.until 含当前时刻，不能进签名）');
  h.setNow(101200);   // 跨秒
  h.ctx.zuTraceRender();
  h.setNow(104900);   // 再跨几秒
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '画面上没有开口跨度：秒级时间桶不进签名，跨秒也不重建');
});

test('画面上有开口跨度时：同一秒内的多次推送不重建，跨秒才重建一次（实时区的时间尺度按秒重算）', () => {
  const h = makeRenderHost(100000);
  h.setSpans([{ activity: 'generation', start: 1000, end: null }]);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1);
  assert.ok(h.body.html.includes('zu-trace-bar open'), '开口跨度的条带开口标记');
  h.setNow(100400); h.ctx.zuTraceRender();
  h.setNow(100900); h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '同一秒内不重建');
  h.setNow(101000); h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 2, '跨秒重建一次：窗口右端跟着当前时刻走，实时区的时间尺度按秒重算');
  h.setNow(101300); h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 2);
});

test('行数据变化立即重建：新跨度出现、开口合上', () => {
  const h = makeRenderHost(100000);
  h.setSpans([{ activity: 'generation', start: 1000, end: null }]);
  h.ctx.zuTraceRender();
  h.setSpans([{ activity: 'generation', start: 1000, end: null }, { activity: 'tool', start: 1200, end: 1500 }]);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 2, '新跨度出现即重建');
  h.setSpans([{ activity: 'generation', start: 1000, end: 1600 }, { activity: 'tool', start: 1200, end: 1500 }]);
  h.setNow(100050); h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 3, '开口合上即重建');
  assert.ok(!h.body.html.includes('zu-trace-bar open'), '合上后不再带开口标记');
});

/* 实时行有上限（ZU_TRACE_LIVE_MAX＝8，取 start 最早的 8 行）。上限之外的新跨度不进画面，签名不得因为它而变——
 * 签名里带上行的总数时，满 8 行以后每来一条新跨度都白重建一次。 */
test('实时行超过上限：不进画面的新跨度不触发重建，画面上的行变了才重建', () => {
  const h = makeRenderHost(100000);
  const span = (i) => ({ activity: 'tool', start: 1000 + i * 10, end: 1500 + i * 10 });
  const rowsDrawn = () => h.body.html.split('class="zu-trace-row').length - 1;
  const eight = [];
  for (let i = 0; i < 8; i++) eight.push(span(i));
  h.setSpans(eight);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '首帧写一次');
  assert.equal(rowsDrawn(), 8, '前提：8 行都在画面上');
  const before = h.body.html;
  h.setSpans(eight.concat([span(8)]));   // 第 9 条：上限之外
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '第 9 条不进画面：画面没变，签名也不变，不重建');
  h.setSpans(eight.concat([span(8), span(9)]));
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '第 10 条同理');
  assert.equal(h.body.html, before, '画面逐字节没变');
  const shifted = eight.slice(1).concat([span(8), span(9)]);   // 最早一条退场，原第 9 条进画面
  h.setSpans(shifted);
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 2, '画面上的行换了：立即重建');
  assert.equal(rowsDrawn(), 8, '行数仍以上限为界');
  assert.ok(h.body.html.includes('data-zu-tr-id="live:tool:1080"'), '进画面的是原先上限之外的那条');
  assert.ok(!h.body.html.includes('data-zu-tr-id="live:tool:1000"'), '退场的那条不在了');
  h.setSpans(shifted.map((s, i) => (i === 0 ? { activity: s.activity, start: s.start, end: 1900 } : s)));
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 3, '画面上一行的终点变了：重建');
});

/* 开口计数只数画出来的行：上限之外才是开口跨度时，画面上没有开口行，不因为它而逐秒重算——条带比例保持到下一次
 * 重建，行集与时长数值不受影响，画内行下一次变化即自愈（冻结口径见 zuTraceRender 上方的注释）。 */
test('上限之外的开口跨度不进画面：画面上没有开口行时，跨秒也不重建', () => {
  const h = makeRenderHost(100000);
  const eight = [];
  for (let i = 0; i < 8; i++) eight.push({ activity: 'tool', start: 1000 + i * 10, end: 1500 + i * 10 });
  h.setSpans(eight.concat([{ activity: 'generation', start: 1100, end: null }]));   // 第 9 条：开口，但在上限之外
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '首帧写一次');
  assert.ok(!h.body.html.includes('zu-trace-bar open'), '前提：开口的那条不在画面上');
  h.setNow(101000); h.ctx.zuTraceRender();
  h.setNow(102500); h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '开口计数只数画出来的行：画面上没有开口行，秒级时间桶不进签名');
});

/* 折叠计数在签名里（既有逻辑）：再折叠一个容器，计数 1→2，画面变了就得重建。计数若被写成布尔，第二次折叠就
 * 不再重建，被折叠的孩子还留在画面上。 */
test('历史区的折叠状态在签名里：再折叠一个容器，画面随之重建', () => {
  const h = makeRenderHost(100000);
  h.setSpans([]);
  const agent = (id, start, end) => ({ id, kind: 'agent', category: 'agent', start, end });
  const tool = (id, start, end) => ({ id, kind: 'tool', category: 'tool', start, end });
  h.st.good = { raw: [], kpi: null, path: null, win: { from: 1000, until: 4000, span: 3000 }, rows: [
    { span: agent('a', 1000, 2000), depth: 0 }, { span: tool('a1', 1100, 1500), depth: 1 },
    { span: agent('b', 2500, 3500), depth: 0 }, { span: tool('b1', 2600, 3000), depth: 1 }] };
  const drawn = (id) => h.body.html.includes('data-zu-tr-id="' + id + '"');
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 1, '首帧写一次');
  assert.ok(drawn('a1') && drawn('b1'), '前提：两个容器的孩子都在画面上');
  h.st.collapsed = { a: 1 };
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 2, '折叠第一个容器：重建');
  assert.ok(!drawn('a1') && drawn('b1'), 'a 的孩子收起，b 的孩子还在');
  h.st.collapsed = { a: 1, b: 1 };
  h.ctx.zuTraceRender();
  assert.equal(h.body.writes, 3, '再折叠第二个容器：计数 1→2，重建');
  assert.ok(!drawn('b1'), 'b 的孩子收起');
});

/* ---------- V4.4 Lens Portal 与旧代投影挂载的启动自清（每日巡检 2026-12-11 WDA-176/177） ---------- */
test('登记点：.zu-hud-lens 进启动自清；启动自清对 globalThis 上尚在的旧性能投影 wire 调 detachAll', () => {
  const boot = rd('00-boot-state-i18n.js');
  assert.ok(boot.includes('document.querySelectorAll(".zu-hud-lens")'), '#9 Lens Portal（body 级）进启动自清：重注入不再累积旧节点');
  const at = boot.indexOf('globalThis.ZUsagePerfProjectionWire');
  assert.ok(at > 0, '#10 启动自清里旧代 wire 的自清语句在场');
  const line = boot.slice(boot.lastIndexOf('\n', at) + 1, boot.indexOf('\n', at));
  assert.ok(line.includes('.detachAll()'), '语句是 detachAll 的调用');
  /* 顺序前提：这一句在 00 分片，必须先于本代 05 分片把 globalThis 上的 wire 换成新对象——否则清的是新代的空 wire */
  const built = fs.readFileSync(path.join(ROOT, 'overlay.js'), 'utf8');
  const stmtAt = built.indexOf(line.trim());
  const wireAt = built.indexOf('globalThis.ZUsagePerfProjectionWire = {');
  assert.ok(stmtAt > 0 && wireAt > stmtAt, '构建产物里：旧 wire 自清语句（' + stmtAt + '）先于 wire 赋值（' + wireAt + '）');
  const run = (wire) => {
    let calls = 0;
    const box = { document: { querySelectorAll: () => ({ forEach() {} }) } };
    if (wire) box.ZUsagePerfProjectionWire = Object.assign({ detachAll: () => { calls++; } }, wire);
    vm.runInNewContext(line, box);
    return calls;
  };
  assert.equal(run({}), 1, '有旧 wire：调一次 detachAll');
  assert.equal(run(null), 0, '首次注入没有旧 wire：不抛、不调');
  assert.equal(run({ detachAll: null }), 0, '旧 wire 没有 detachAll（更早的版本）：异常被外层 try 吞掉，等效于没调');
});

/* 事件归约 wire（05-event-reducer-wire）与性能投影 wire 同构：每条 store 一个裸订阅加旁路 tracker，缺省开启；
 * 旧代的解除同样只能在启动自清里做（另一个调用方只有设置页的显式关闭）。 */
test('登记点：启动自清对 globalThis 上尚在的旧事件归约 wire 调 detachAll，且先于本代换上新 wire', () => {
  const boot = rd('00-boot-state-i18n.js');
  const at = boot.indexOf('globalThis.ZUsageEventReducerWire');
  assert.ok(at > 0, '启动自清里旧代事件归约 wire 的自清语句在场');
  const line = boot.slice(boot.lastIndexOf('\n', at) + 1, boot.indexOf('\n', at));
  assert.ok(line.includes('.detachAll()'), '语句是 detachAll 的调用');
  const built = fs.readFileSync(path.join(ROOT, 'overlay.js'), 'utf8');
  const stmtAt = built.indexOf(line.trim());
  const wireAt = built.indexOf('globalThis.ZUsageEventReducerWire = {');
  assert.ok(stmtAt > 0 && wireAt > stmtAt, '构建产物里：旧 wire 自清语句（' + stmtAt + '）先于 wire 赋值（' + wireAt + '）');
  const run = (wire) => {
    let calls = 0;
    const box = { document: { querySelectorAll: () => ({ forEach() {} }) } };
    if (wire) box.ZUsageEventReducerWire = Object.assign({ detachAll: () => { calls++; } }, wire);
    vm.runInNewContext(line, box);
    return calls;
  };
  assert.equal(run({}), 1, '有旧 wire：调一次 detachAll');
  assert.equal(run(null), 0, '首次注入没有旧 wire：不抛、不调');
  assert.equal(run({ detachAll: null }), 0, '旧 wire 没有 detachAll（更早的版本）：异常被外层 try 吞掉，等效于没调');
});
