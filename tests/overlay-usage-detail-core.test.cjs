'use strict';
// 统计详情中心纯逻辑分片（usage-detail-query.md（git 历史） §1.1/§3/§6/§7 + 规格修订 v2）：05-usage-detail-core.js
// 全文进 VM，纯函数行为级验证（仿 tests/overlay-speed-v3-core.test.cjs）。UI 路消费的固定契约函数名不得改名。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const core = readOverlayPart('05-usage-detail-core.js');

// VM 沙箱内的对象/数组与宿主原型不同，deepEqual（按原型严格比较）会假失败——
// 跨沙箱比较一律先 JSON 往返成宿主对象。
const host = (x) => JSON.parse(JSON.stringify(x));
function makeCtx() {
  const ctx = vm.createContext({ JSON, Math, isFinite, Object, Array, String, Number, Map });
  vm.runInContext(core, ctx);
  return ctx;
}
const ud = (expr, ctx) => vm.runInContext(expr, ctx, { filename: 'ud-core-fn' });
// 便捷调用：数据参数必须 JSON 安全（函数参数请用 ud() 内联字面量），JSON 源码即合法 JS 源码，直接内嵌。
const call = (fnName, args, ctx) => ud(fnName + '.apply(null, ' + JSON.stringify(args) + ')', ctx);
const ZH = 'function (zh, en) { return zh; }';
const EN = 'function (zh, en) { return en; }';

test('core constants: views (incl. turns per spec v2, trend/percentiles per P4) and scopes are the frozen enums', () => {
  const ctx = makeCtx();
  assert.deepEqual(host(ud('ZU_UD_VIEWS', ctx)), ['overview', 'requests', 'models', 'sessions', 'projects', 'cost', 'turns', 'trend', 'percentiles']);
  assert.deepEqual(host(ud('ZU_UD_SCOPES', ctx)), ['turn', 'session', 'today', 'project', 'all_projects']);
});

test('zuUdCapability: true only for a capability frame explicitly carrying usageDetail:true', () => {
  const ctx = makeCtx();
  assert.equal(call('zuUdCapability', [{ usageDetail: true }], ctx), true);
  assert.equal(call('zuUdCapability', [{ usageDetail: true, quotaDetail: { v: 1 } }], ctx), true);
  assert.equal(call('zuUdCapability', [{ quotaDetail: { v: 1, supported: true } }], ctx), false, '旧主进程缺标记');
  assert.equal(call('zuUdCapability', [{ usageDetail: 1 }], ctx), false, '非严格 true 不认');
  assert.equal(call('zuUdCapability', [null], ctx), false);
  assert.equal(call('zuUdCapability', ['usageDetail'], ctx), false);
  assert.equal(ud('zuUdCapability(undefined)', ctx), false);
});

test('图表下钻请求保留供应商、Agent 与明确时间范围', () => {
  const ctx = makeCtx();
  const req = host(call('zuUdBuildRequest', [9, 3, 'requests', { kind: 'session', sessionId: 'sess_abc' },
    { model: 'm', provider: 'p', agent: 'a', chartRange: true, fromMs: 100, toMs: 200 }, 50, null], ctx));
  assert.deepEqual(req.filters, { fromMs: 100, toMs: 200, chartRange: true, model: 'm', provider: 'p', agent: 'a' });
  assert.equal(call('zuUdBuildRequest', [9, 3, 'models', { kind: 'today' }, { provider: 'p' }, 50, null], ctx), null);
  /* v642.3（review F-R1-01）：source 筛选全链透传（图表来源下钻→请求页） */
  const srcReq = host(call('zuUdBuildRequest', [9, 4, 'requests', { kind: 'session', sessionId: 'sess_abc' },
    { fromMs: 1000, toMs: 2000, chartRange: true, source: 'subagent' }, 50, null], ctx));
  assert.equal(srcReq.filters.source, 'subagent', 'source 随请求体透传');
  const unkReq = host(call('zuUdBuildRequest', [9, 5, 'requests', { kind: 'session', sessionId: 'sess_abc' },
    { source: 'unknown' }, 50, null], ctx));
  assert.equal(unkReq.filters.source, 'unknown', 'unknown 桶是合法筛选值');
  assert.equal(call('zuUdBuildRequest', [9, 6, 'models', { kind: 'today' }, { source: 'subagent' }, 50, null], ctx), null,
    'source 仅 requests 视图（与 provider/agent 同门）');
  assert.ok(host(call('zuUdNormFilters', [{ fromMs: 1000, toMs: 2000, source: 'subagent' }], ctx)).includes('source:' + JSON.stringify('subagent')),
    'source 进页缓存键');
  const turn = host(call('zuUdBuildRequest', [9, 3, 'requests', { kind: 'turn', sessionId: 's', chartTurnId: 't1' }, { chartRange: true }, 50, null], ctx));
  assert.equal(turn.scope.chartTurnId, 't1');
  assert.equal(call('zuUdBuildRequest', [9, 3, 'requests', { kind: 'turn', sessionId: 's', chartTurnId: 't1' }, {}, 50, null], ctx), null);
});

test('图表下钻项目路径保留首尾空格，普通详情沿用清洗规则', () => {
  const ctx = makeCtx();
  const project = { kind: 'project', projectId: 'p1', directory: '/repo ' };
  const exact = host(call('zuUdBuildRequest', [9, 3, 'requests', { ...project, chartProjectExact: true },
    { chartRange: true }, 50, null], ctx));
  assert.equal(exact.scope.directory, '/repo ');
  assert.equal(exact.scope.chartProjectExact, true);
  const regular = host(call('zuUdBuildRequest', [9, 4, 'requests', project, {}, 50, null], ctx));
  assert.equal(regular.scope.directory, '/repo');
  assert.equal(call('zuUdNormScope', [{ ...project, chartProjectExact: true, directory: '/re\u0001po ' }], ctx), null);
  assert.equal(call('zuUdNormScope', [{ ...project, chartProjectExact: true, directory: '/re\u0085po ' }], ctx), null);
  assert.equal(call('zuUdNormScope', [{ ...project, chartProjectExact: true, directory: '/re\ud800po ' }], ctx), null);
  assert.equal(host(call('zuUdNormScope', [{ ...project, chartProjectExact: true, directory: '/repo-😀 ' }], ctx)).directory, '/repo-😀 ');
  assert.equal(call('zuUdNormScope', [{ ...project, chartProjectExact: true, projectId: '' }], ctx), null);
  assert.equal(call('zuUdNormScope', [{ ...project, chartProjectExact: null }], ctx), null);
  assert.equal(call('zuUdNormScope', [{ kind: 'today', chartProjectExact: true }], ctx), null);
});

test('zuUdNormFilters: canonical string drops absent keys, rounds numbers, trims q; invalid → null', () => {
  const ctx = makeCtx();
  assert.equal(call('zuUdNormFilters', [{}], ctx), '', '空筛选 → 空串（不是 null）');
  assert.equal(call('zuUdNormFilters', [{ fromMs: 100.6, toMs: 200 }], ctx), 'from:101&to:200', '数值取整');
  assert.equal(call('zuUdNormFilters', [{ fromMs: 100, toMs: 200, q: '  glm-4.7  ', model: 'GLM', sort: 'token_desc' }], ctx), 'from:100&to:200&q:"glm-4.7"&model:"GLM"&sort:token_desc', 'q 去首尾空白');
  assert.equal(call('zuUdNormFilters', [{ q: 'a\u0000b\u007fc' }], ctx), 'q:"abc"', '控制字符剔除');
  assert.equal(call('zuUdNormFilters', [{ fromMs: null, toMs: undefined, sort: '' }], ctx), '', 'null / undefined / 空串等同缺席');
  const badSrcs = [
    'zuUdNormFilters(null)',
    'zuUdNormFilters([1])',
    'zuUdNormFilters({fromMs: 0, toMs: 5})',
    'zuUdNormFilters({fromMs: -3, toMs: 5})',
    'zuUdNormFilters({fromMs: "5", toMs: 9})',
    'zuUdNormFilters({fromMs: true, toMs: 9})',
    'zuUdNormFilters({fromMs: NaN, toMs: 9})',
    'zuUdNormFilters({fromMs: 5, toMs: 4})',
    'zuUdNormFilters({fromMs: 5, toMs: 5})',
    'zuUdNormFilters({q: "' + 'x'.repeat(121) + '"})',
    'zuUdNormFilters({model: "' + 'x'.repeat(121) + '"})',
    'zuUdNormFilters({sort: 7})',
  ];
  for (const src of badSrcs) assert.equal(ud(src, ctx), null, '非法 → null: ' + src);
});

test('zuUdBuildRequest: spec-shaped request with view in body (v2); any invalid input → null', () => {
  const ctx = makeCtx();
  const scope = { kind: 'session', sessionId: 'sess_abc' };
  const filters = { fromMs: 1.2, toMs: 9, q: ' glm ', sort: 'token_desc' };
  const req = host(call('zuUdBuildRequest', [9, 3, 'requests', scope, filters, 50, 'cur1'], ctx));
  assert.deepEqual(req, {
    v: 1,
    action: 'usage-detail-requests',
    requestId: 'zusage-9-3',
    view: 'requests',
    scope: { kind: 'session', sessionId: 'sess_abc' },
    filters: { fromMs: 1, toMs: 9, q: 'glm', sort: 'token_desc' },
    limit: 50,
    cursor: 'cur1',
    ua: true,   // 3.2（Issue #862）：session/turn 范围统一口径标记（内部能力标记，非用户开关）
  }, '请求对象含 view 字段（v2）+ 规格请求形状 + ua 标记');
  const todayReq = host(call('zuUdBuildRequest', [9, 3, 'requests', { kind: 'today' }, {}, 50, null], ctx));
  assert.equal(todayReq.ua, undefined, 'today 等非 session/turn 范围不带 ua');
  const noCursor = host(call('zuUdBuildRequest', [1, 1, 'turns', { kind: 'turn', sessionId: 's1', turnEndedMs: 5.9 }, {}, 20, null], ctx));
  assert.equal(noCursor.cursor, null, 'cursor 缺省补 null');
  assert.equal(noCursor.view, 'turns', 'turns 视图（v2）');
  assert.equal(noCursor.scope.turnEndedMs, 5, 'turnEndedMs 取整');
  // P4 视图（A05 §4）：trend 仅 time_desc（q/model 接受但忽略——主进程透传，忽略在 Python）；percentiles 不得携带 sort
  const trend = host(call('zuUdBuildRequest', [9, 3, 'trend', { kind: 'today' }, { sort: 'time_desc', q: 'x' }, 50, null], ctx));
  assert.equal(trend.filters.sort, 'time_desc', 'trend 唯一合法 sort 放行');
  assert.equal(trend.filters.q, 'x', 'trend 的 q 照常透传');
  const pct = host(call('zuUdBuildRequest', [9, 3, 'percentiles', { kind: 'today' }, {}, 20, null], ctx));
  assert.deepEqual(Object.keys(pct.filters), [], 'percentiles 空 filters → 无 sort');
  for (const [args, note] of [
    [[0, 1, 'requests', scope, {}, 50, null], 'gen ≤0'],
    [['x', 1, 'requests', scope, {}, 50, null], 'gen 非数'],
    [[9, 0, 'requests', scope, {}, 50, null], 'seq ≤0'],
    [[9, 1, 'trendX', scope, {}, 50, null], 'view 枚举外（trend 已合法，P4；垃圾后缀仍拒）'],
    [[9, 1, 'requests', null, {}, 50, null], 'scope 缺'],
    [[9, 1, 'requests', { kind: 'everything' }, {}, 50, null], 'scope.kind 枚举外'],
    [[9, 1, 'requests', { kind: 'session' }, {}, 50, null], 'session 缺 sid'],
    [[9, 1, 'requests', { kind: 'today', sessionId: 's1' }, {}, 50, null], 'today 带 sid'],
    [[9, 1, 'requests', { kind: 'project' }, {}, 50, null], 'project 缺 directory'],
    [[9, 1, 'requests', scope, { sort: 'last_desc' }, 50, null], 'sort 不在 requests 白名单'],
    [[9, 1, 'requests', scope, { fromMs: 5, toMs: 4 }, 50, null], '范围倒置'],
    [[9, 1, 'requests', scope, {}, 30, null], 'limit 非枚举'],
    [[9, 1, 'requests', scope, {}, 50, 'c'.repeat(257)], 'cursor 超 256'],
    [[9, 1, 'trend', scope, { sort: 'token_desc' }, 50, null], 'trend 拒 time_desc 以外 sort'],
    [[9, 1, 'percentiles', scope, { sort: 'time_desc' }, 50, null], 'percentiles 拒任何非空 sort'],
    [[9, 1, 'requests', scope, { q: 'x'.repeat(121) }, 50, null], 'q 超 120'],
  ]) {
    assert.equal(call('zuUdBuildRequest', args, ctx), null, note);
  }
});

function goodEnvelope(seq, view, scopeKey) {
  return {
    v: 1, ok: true, status: 'ready', reason: null,
    requestId: 'zusage-5-' + seq, view, scopeKey,
    meta: { turnId: null, userMessageId: null, projectKey: null },
    asOfMs: 1000, dataTimeRange: { fromMs: 1, toMs: 2 }, coverage: { firstMs: 1, lastMs: 2 },
    items: [], nextCursor: null, totalCount: null, warnings: [],
  };
}

test('zuUdValidateEnvelope: valid envelope passes; every structural failure → bad_output', () => {
  const ctx = makeCtx();
  const ok = call('zuUdValidateEnvelope', [goodEnvelope(5, 'requests', 'local:session:s1'), 5, 'requests', 'local:session:s1'], ctx);
  assert.deepEqual(host(ok), { ok: true, reason: null, data: goodEnvelope(5, 'requests', 'local:session:s1') });
  // requestId 以 '-'+seq 结尾即可（不要求完整格式，前缀由发端保证）
  assert.equal(call('zuUdValidateEnvelope', [goodEnvelope(15, 'requests', 'k'), 15, 'requests', 'k'], ctx).ok, true, 'seq 15 不被后缀含 -5 的旧串误配');
  const mutate = (patch) => JSON.stringify(Object.assign(goodEnvelope(5, 'requests', 'local:session:s1'), patch));
  const cases = [
    [null, '非对象'],
    [{ v: 2 }, 'v 非 1'],
    [{ v: 1 }, 'ok 缺失'],
    [{ v: 1, ok: 'yes' }, 'ok 非布尔'],
    [mutate({ status: 'ok' }), 'status 枚举外'],
    [mutate({ requestId: 'zusage-5-4' }), 'requestId 后缀不符（旧回包）'],
    [mutate({ requestId: 'zusage-5' }), 'requestId 缺 seq 段'],
    [mutate({ view: 'models' }), 'view 相符性'],
    [mutate({ scopeKey: 'local:today:' }), 'scopeKey 相符性'],
    [mutate({ items: {} }), 'items 非数组'],
    [mutate({ nextCursor: 5 }), 'nextCursor 非串非 null'],
    [mutate({ asOfMs: 'x' }), 'asOfMs 非有限数值'],
    [mutate({ asOfMs: null }), 'asOfMs 缺失'],
    [mutate({ dataTimeRange: { fromMs: 1 } }), 'dataTimeRange 缺列'],
    [mutate({ coverage: { firstMs: 1, lastMs: 'x' } }), 'coverage 非法'],
    [mutate({ totalCount: '5' }), 'totalCount 非数值'],
    [mutate({ warnings: 'oops' }), 'warnings 非数组'],
    [mutate({ warnings: [7] }), 'warnings 含非字符串'],
  ];
  for (const [obj, note] of cases) {
    const res = host(call('zuUdValidateEnvelope', [obj, 5, 'requests', 'local:session:s1'], ctx));
    assert.deepEqual(res, { ok: false, reason: 'bad_output', data: null }, note);
  }
  // 可选键缺席 / ok:false 信封（unavailable 回执）同样按结构校验放行
  const minimal = { v: 1, ok: false, status: 'unavailable', requestId: 'zusage-5-5', view: 'requests', scopeKey: 'k', items: [], nextCursor: null, asOfMs: 1 };
  assert.equal(call('zuUdValidateEnvelope', [minimal, 5, 'requests', 'k'], ctx).ok, true, 'ok:false 信封放行（meta/warnings 可省）');
  assert.equal(call('zuUdValidateEnvelope', [goodEnvelope(5, 'requests', 'k'), '5', 'requests', 'k'], ctx).ok, false, 'seq 非数值 → 一律拒');
});

test('zuUdCreateSession: next/current/stale/reset — reset bumps (never revalidates an old seq)', () => {
  const ctx = makeCtx();
  const script = `
    (function () {
      var s = zuUdCreateSession();
      var out = [];
      out.push([s.current(), s.stale(0)]);
      var a = s.next();
      out.push([a, s.current(), s.stale(a), s.stale(a - 1)]);
      var b = s.next();
      out.push([b, s.stale(a), s.stale(b)]);
      var r = s.reset();
      out.push([r, s.current(), s.stale(a), s.stale(b), s.stale(r)]);
      var c = s.next();
      out.push([c, s.stale(r), s.stale(c)]);
      return out;
    })()
  `;
  assert.deepEqual(host(ud(script, ctx)), [
    [0, false],                  // 初始 current=0：seq 0 与 current 相等不算 stale（0 从未被 next 签发，无请求带 0，无危害）
    [1, 1, false, true],
    [2, true, false],
    [3, 3, true, true, false],   // reset = 递增：旧 seq（含 reset 前最新）全部失效
    [4, true, false],            // reset 后 next 绝不与旧 seq 重合
  ]);
});

test('zuUdCreatePageCache: LRU cap, get refreshes recency, clear, size; invalid max falls back to 12', () => {
  const ctx = makeCtx();
  const script = `
    (function () {
      var out = [];
      var c = zuUdCreatePageCache(3);
      c.put('a', 1); c.put('b', 2); c.put('c', 3);
      out.push(c.size);
      c.get('a');            // a 提新 → 淘汰 b
      c.put('d', 4);
      out.push([c.size, c.get('a'), c.get('b'), c.get('c'), c.get('d'), c.get('missing')]);
      c.clear();
      out.push([c.size, c.get('a')]);
      var d = zuUdCreatePageCache(0);      // 非法上限回落 12
      for (var i = 0; i < 12; i++) d.put('k' + i, i);
      out.push(d.size);
      d.put('k12', 12);
      out.push([d.size, d.get('k0'), d.get('k1')]);
      var e = zuUdCreatePageCache('x');    // 同样回落 12
      e.put('only', 1);
      out.push([e.size, e.get('only')]);
      return out;
    })()
  `;
  // host() 的 JSON 往返把 undefined 记成 null：get 未命中在本表中即 null
  assert.deepEqual(host(ud(script, ctx)), [
    3,
    [3, 1, null, 3, 4, null],
    [0, null],
    12,
    [12, null, 1],
    [1, 1],
  ]);
});

test('zuUdCacheKey: stable, collision-free across parts, distinguishes null vs "" cursor', () => {
  const ctx = makeCtx();
  const script = `
    (function () {
      var k1 = zuUdCacheKey('local:session:s1', 'requests', 'from:1&to:2', 'time_desc', 'cur1');
      var k2 = zuUdCacheKey('local:session:s1', 'requests', 'from:1&to:2', 'time_desc', 'cur1');
      var out = [k1 === k2, typeof k1];
      out.push([
        zuUdCacheKey('local:session:s1', 'requests', '', 'time_desc', null) !== zuUdCacheKey('local:session:s1', 'requests', '', 'time_desc', 'cur1'),
        zuUdCacheKey('local:project:/a|b', 'requests', '', '', '') !== zuUdCacheKey('local:project:/a', 'requests', '', '', 'b'),
        zuUdCacheKey('a', 'b', 'c', 'd', 'e') !== zuUdCacheKey('b', 'a', 'c', 'd', 'e'),
      ]);
      out.push(zuUdCacheKey(null, null, null, null, null) === zuUdCacheKey('', '', '', '', ''));
      return out;
    })()
  `;
  const res = host(ud(script, ctx));
  assert.equal(res[0], true, '同参稳定');
  assert.equal(res[1], 'string');
  assert.deepEqual(res[2], [true, true, true], '不同 cursor / 管道符 / 部件次序均区分（JSON 数组串）');
  assert.equal(res[3], true, '全空参归一（cursor null 与 "" 同为首页键，有意归一）');
});

test('zuUdReasonText: full enum mapped (v2: disabled removed, restart_required renderer-synthesized); unknown → generic; L picks language', () => {
  const ctx = makeCtx();
  const known = ['unsupported_host', 'remote_scope', 'db_missing', 'restart_required', 'cursor_stale', 'bad_request', 'scope_unknown', 'scope_mismatch', 'scope_unsupported', 'timeout', 'too_large', 'spawn_failed', 'bad_output', 'busy', 'sample_capped', 'internal'];
  for (const code of known) {
    const src = JSON.stringify(code);
    const zh = ud(`zuUdReasonText(${src}, ${ZH})`, ctx);
    const en = ud(`zuUdReasonText(${src}, ${EN})`, ctx);
    assert.notEqual(zh, '暂不可用', code + ' 必须有专属文案');
    assert.notEqual(en, 'Temporarily unavailable', code + ' en 文案');
    assert.notEqual(zh, en, code + ' 双语可分');
  }
  assert.equal(ud(`zuUdReasonText('disabled', ${ZH})`, ctx), '暂不可用', 'disabled 已从枚举删除（v2：无产生者）');
  assert.equal(ud(`zuUdReasonText('no_such_reason', ${ZH})`, ctx), '暂不可用', '未知枚举回通用文案');
  assert.equal(ud(`zuUdReasonText('no_such_reason', ${EN})`, ctx), 'Temporarily unavailable');
  assert.equal(ud(`zuUdReasonText(undefined, ${ZH})`, ctx), '暂不可用');
});

test('zuUdWarningText: all 7 enum codes mapped; unknown → generic; L picks language', () => {
  const ctx = makeCtx();
  const known = ['range_clamped', 'groups_truncated', 'unlinked_sessions', 'turn_fallback', 'cost_fuzzy', 'partial_sessions', 'index_unknown_fullscan', 'dst_misaligned', 'pricing_default_only', 'empty_model_group'];
  for (const code of known) {
    const src = JSON.stringify(code);
    assert.notEqual(ud(`zuUdWarningText(${src}, ${ZH})`, ctx), '有需要注意的提示', code + ' 必须有专属文案（partial_sessions 即使 Python 侧可能删除也保留）');
    assert.notEqual(ud(`zuUdWarningText(${src}, ${EN})`, ctx), 'A notice is available');
  }
  assert.equal(ud(`zuUdWarningText('something_new', ${ZH})`, ctx), '有需要注意的提示', '未知枚举回通用文案');
  assert.equal(ud(`zuUdWarningText('something_new', ${EN})`, ctx), 'A notice is available');
});

test('zuUdUtf8Len + zuUdNormScope directory cap: UTF-8 bytes, same accounting as Buffer.byteLength (A09-F4)', () => {
  const ctx = makeCtx();
  assert.equal(call('zuUdUtf8Len', ['abc'], ctx), 3);
  assert.equal(call('zuUdUtf8Len', ['水'], ctx), 3, 'CJK 3 字节');
  assert.equal(call('zuUdUtf8Len', ['😀'], ctx), 4, '合法代理对 = 1 个 4 字节码点');
  assert.equal(call('zuUdUtf8Len', ['\ud800'], ctx), 3, '孤立高代理按替换 3 字节（与 Buffer.byteLength 口径一致）');
  // scope 帽 1024 UTF-8 字节：341×「水」=1023B 放行、342=1026B 拒——与主进程同口径，消灭「本地放行 / 主进程 bad_request」层级差
  const ok = host(call('zuUdNormScope', [{ kind: 'project', directory: '水'.repeat(341) }], ctx));
  assert.equal(ok.directory, '水'.repeat(341), '1023 字节放行');
  assert.equal(call('zuUdNormScope', [{ kind: 'project', directory: '水'.repeat(342) }], ctx), null, '1026 字节拒');
  assert.ok(call('zuUdNormScope', [{ kind: 'project', directory: 'a'.repeat(1024) }], ctx), '1024 ASCII 字节恰在界内');
  assert.equal(call('zuUdNormScope', [{ kind: 'project', directory: 'a'.repeat(1025) }], ctx), null, '1025 字节拒');
});

test('zuUdValidateEnvelope: optional gen upgrades requestId match to full equality (A09-F5); short replies pass through (A04 §6-1); absent nextCursor ≡ null (A04 §6-2)', () => {
  const ctx = makeCtx();
  // gen 缺席：尾段匹配照旧（UI 路既有调用兼容——回包 requestId 尾段数字当 seq）
  assert.equal(call('zuUdValidateEnvelope', [goodEnvelope(5, 'requests', 'k'), 5, 'requests', 'k'], ctx).ok, true);
  // gen 在场：requestId 全等匹配
  const envG = Object.assign(goodEnvelope(5, 'requests', 'k'), { requestId: 'zusage-9-5' });
  assert.equal(call('zuUdValidateEnvelope', [envG, 5, 'requests', 'k', 9], ctx).ok, true, 'gen+seq 全等匹配');
  assert.equal(call('zuUdValidateEnvelope', [goodEnvelope(5, 'requests', 'k'), 5, 'requests', 'k', 9], ctx).ok, false, 'gen 不匹配（旧代际同 seq 迟到回包）拒');
  assert.equal(call('zuUdValidateEnvelope', [goodEnvelope(5, 'requests', 'k'), 5, 'requests', 'k', 5], ctx).ok, true, '同代际照常放行');
  // 主进程合成短回执（{id, ok:false, status, reason}，无 v/requestId/items）：原样直通，保留 §7 枚举
  assert.deepEqual(host(call('zuUdValidateEnvelope', [{ id: 'r1', ok: false, status: 'error', reason: 'busy' }, 5, 'requests', 'k'], ctx)),
    { ok: false, reason: 'busy', status: 'error', data: null }, 'busy/timeout 等可重试原因不被压成 bad_output');
  assert.deepEqual(host(call('zuUdValidateEnvelope', [{ ok: false, status: 'unavailable', reason: 'remote_scope' }, 5, 'requests', 'k'], ctx)),
    { ok: false, reason: 'remote_scope', status: 'unavailable', data: null });
  assert.deepEqual(host(call('zuUdValidateEnvelope', [{ ok: false, status: 'bad_request', reason: 'bad_request' }, 5, 'requests', 'k'], ctx)),
    { ok: false, reason: 'bad_request', status: 'bad_request', data: null }, 'bad_request 短回执同样直通（status 不在五枚举但属 §7 主进程形态）');
  // 伪短回执（status 枚举外 / ok:true / 带 v / 带 requestId）→ 走完整校验路径 → bad_output
  for (const obj of [
    { ok: false, status: 'weird', reason: 'busy' },
    { ok: true, status: 'ready', reason: null },
    { v: 1, ok: false, status: 'error', reason: 'internal' },
    { ok: false, status: 'error', reason: 'busy', requestId: 'zusage-5-5' },
  ]) {
    assert.deepEqual(host(call('zuUdValidateEnvelope', [obj, 5, 'requests', 'k'], ctx)), { ok: false, reason: 'bad_output', data: null }, '完整路径: ' + JSON.stringify(obj));
  }
  // 修订 v2：empty 态省略 nextCursor——缺键视同 null；非法值仍拒
  const noCur = goodEnvelope(5, 'requests', 'k');
  delete noCur.nextCursor;
  assert.equal(call('zuUdValidateEnvelope', [noCur, 5, 'requests', 'k'], ctx).ok, true, 'nextCursor 缺键放行');
  assert.equal(call('zuUdValidateEnvelope', [Object.assign(goodEnvelope(5, 'requests', 'k'), { nextCursor: 5 }), 5, 'requests', 'k'], ctx).ok, false, 'nextCursor 非法值仍拒');
});

test('busy reason copy: 「已放弃」wording, never 「取消」 (spec v2: no cancel channel; A04 §6-3)', () => {
  const ctx = makeCtx();
  const zh = ud(`zuUdReasonText('busy', ${ZH})`, ctx);
  const en = ud(`zuUdReasonText('busy', ${EN})`, ctx);
  assert.equal(zh, '已放弃较早的查询（每窗最多 2 条在途）');
  assert.equal(en, 'Earlier query dropped (max 2 in flight per window)');
  assert.ok(zh.indexOf('取消') < 0 && en.toLowerCase().indexOf('cancel') < 0, '不得出现「取消 / cancelled」字样');
});
