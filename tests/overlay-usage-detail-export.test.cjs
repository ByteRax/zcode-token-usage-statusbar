'use strict';
// 统计详情导出纯逻辑分片（specs/usage-detail-export-density.md §1–§2 + DEC-13，修复轮 F-A/F-B/F-C）：
// 05-usage-detail-export.js 全文进 VM，纯函数行为级验证（仿 tests/overlay-usage-detail-core.test.cjs）。
// API 是弹框路的固定契约，不得改名。列 key 以 zusage.py usage-detail 合成库实跑信封为准（见分片头部对照表）。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const shard = readOverlayPart('05-usage-detail-export.js');

const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const ROOT = path.resolve(__dirname, '..');
const ZUSAGE_PY = path.join(ROOT, 'zusage.py');
const FIXTURE = path.join(__dirname, 'helpers', 'usage_detail_e2e_fixture.py');
const PY_OK = spawnSync(PY, ['-c', 'import sqlite3; print("ok")'], { encoding: 'utf8', timeout: 15000 }).status === 0;

const host = (x) => JSON.parse(JSON.stringify(x));
function makeCtx(extra = {}) {
  const ctx = vm.createContext(Object.assign({
    JSON, Math, isFinite, Object, Array, String, Number, Date, Intl,
    setTimeout, clearTimeout,
  }, extra));
  vm.runInContext(shard, ctx);
  return ctx;
}
// 数据参数必须 JSON 安全（函数参数请用 vm.runInContext 内联字面量）；JSON 源码即合法 JS 源码，直接内嵌
const call = (fnName, args, ctx) => vm.runInContext(fnName + '.apply(null, ' + JSON.stringify(args) + ')', ctx);
const csvOf = (rows, ctx) => call('zuUdExportCsv', [rows, call('zuUdExportColumns', ['requests', undefined], ctx), { view: 'requests' }], ctx);
// RFC 4180 行解析（断言端自用）：双引号包裹与内部引号翻倍还原成字段值
function splitCsvLine(line) {
  const out = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const HEADERS = {
  requests: ['completed_at_local', 'completed_at_ms', 'id', 'session_id', 'turn_id', 'model_id', 'provider_id', 'query_source', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'total_tokens', 'duration_ms', 'ttft_ms', 'gen_ms', 'rate_tps', 'rate_unavailable_reason', 'cost_est_usd', 'cost_tier'],
  overview: ['requests', 'input_tokens', 'output_tokens', 'total_tokens', 'bare_input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens', 'pure_output_tokens', 'turns', 'sessions', 'rated_requests', 'unrated_requests', 'rate_coverage', 'rate_tps', 'avg_ttft_ms', 'avg_duration_ms', 'cache_hit', 'reasoning_share', 'avg_tokens_per_request', 'avg_input_per_request', 'avg_output_per_request', 'cost_per_request', 'cost_per_million', 'cost_est_usd'],
  models: ['model_id', 'total_tokens', 'requests', 'turns', 'sessions', 'avg_tps', 'providers', 'last_at_local', 'last_at_ms', 'cost_est_usd', 'cost_tier'],
  sessions: ['name', 'session_id', 'parent_id', 'subagent', 'total_tokens', 'requests', 'turns', 'last_at_local', 'last_at_ms', 'cost_est_usd', 'cost_tier'],
  projects: ['name', 'project_id', 'unattributed', 'total_tokens', 'requests', 'turns', 'sessions', 'last_at_local', 'last_at_ms', 'cost_est_usd', 'cost_tier'],
  cost: ['model_id', 'provider_id', 'requests', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'pure_output_tokens', 'total_tokens', 'bare_input_tokens', 'cost_bare_input_usd', 'cost_output_usd', 'cost_cache_read_usd', 'cost_cache_write_usd', 'cost_est_total_usd', 'price_tier', 'price_version', 'last_at_local', 'last_at_ms'],
  turns: ['turn_id', 'user_message_id', 'requests', 'input_tokens', 'cache_read_tokens', 'output_tokens', 'reasoning_tokens', 'total_tokens', 'last_at_local', 'last_at_ms'],
  trend: ['bucket_start_ms', 'bucket_end_ms', 'bucket_label', 'bucket_state', 'requests', 'input_tokens', 'output_tokens', 'total_tokens'],
  percentiles: ['metric', 'p10_tps', 'p50_tps', 'p95_tps', 'p10_ttft_ms', 'p50_ms', 'p95_ms', 'p10_dur_ms', 'sample_count', 'candidate_count'],
};

test('zuUdExportColumns: frozen column sets and stable order per view (§2.2 + F-A real keys); unknown view → []', () => {
  const ctx = makeCtx();
  for (const view of Object.keys(HEADERS)) {
    const cols = host(call('zuUdExportColumns', [view, undefined], ctx));
    assert.deepEqual(cols.map((c) => c.header), HEADERS[view], view + ' 列集与列序冻结');
    for (const c of cols) {
      assert.deepEqual(Object.keys(c).sort(), ['header', 'key', 'type'], '列形状固定 {key, header, type}');
      assert.ok(['number', 'text', 'time', 'cost'].indexOf(c.type) >= 0, view + ':' + c.header + ' type 合法');
      assert.equal(c.header, c.header.toLowerCase(), '表头恒 snake_case');
    }
    assert.deepEqual(host(call('zuUdExportColumns', [view, undefined], ctx)), cols, view + ' 列序稳定');
    assert.equal(new Set(cols.map((c) => c.header)).size, cols.length, view + ' 表头无重复');
  }
  assert.deepEqual(host(call('zuUdExportColumns', ['nope', undefined], ctx)), [], '未知视图 → []（fail-closed）');
  assert.deepEqual(host(call('zuUdExportColumns', [undefined, undefined], ctx)), []);
});

test('zuUdExportColumns: cost switch strips every type:"cost" column per view (§2.4), keeps non-cost pricing metadata', () => {
  const ctx = makeCtx();
  for (const view of Object.keys(HEADERS)) {
    const all = host(call('zuUdExportColumns', [view, undefined], ctx));
    const stripped = host(call('zuUdExportColumns', [view, { cost: false }], ctx)).map((c) => c.header);
    const costHeaders = all.filter((c) => c.type === 'cost').map((c) => c.header);
    if (costHeaders.length) {
      assert.deepEqual(stripped, all.map((c) => c.header).filter((h) => !costHeaders.includes(h)), view + ' 费用关剥全部 cost 列（列集收窄，不占空列）');
    }
  }
  assert.ok(HEADERS.requests.includes('cost_tier'), 'requests 的 cost_tier 随费用开关一并剥（§2.4）');
  /* v647.1（变异 M3 漏网加固）：overview 的费用列没有 cost_ 前缀可依，独立锚定剥离名单 */
  const overviewCost = ['cost_per_request', 'cost_per_million', 'cost_est_usd'];
  const overviewOff = host(call('zuUdExportColumns', ['overview', { cost: false }], ctx)).map((c) => c.header);
  assert.deepEqual(overviewOff.filter((h) => overviewCost.includes(h)), [], 'overview 费用关剥 cost_per_request/cost_per_million/cost_est_usd');
  assert.ok(HEADERS.overview.filter((h) => overviewCost.includes(h)).length === 3, 'overview 费用开时三列在册');
  const costOff = host(call('zuUdExportColumns', ['cost', { cost: false }], ctx)).map((c) => c.header);
  assert.deepEqual(costOff.filter((h) => h.indexOf('cost_') === 0), [], 'cost 视图全部费用列被剥');
  assert.ok(costOff.includes('price_tier') && costOff.includes('price_version'), 'price_tier / price_version 是非金额元数据，费用关保留');
  assert.equal(host(call('zuUdExportColumns', ['requests', {}], ctx)).length, HEADERS.requests.length, 'opts.cost 缺省 = 开');
});

test('zuUdExportCsv: RFC 4180 escaping, formula guard on text columns only, negative numbers untouched (§2.3)', () => {
  const ctx = makeCtx();
  const row = {
    completedAt: 1764659400123, id: 'r0007', sessionId: 'sess_a,1', turnId: 'tu"rn',
    modelId: 'glm-4.7', providerId: 'z.ai', querySource: 'main_turn',
    input: -123, cacheRead: 0, cacheWrite: 1.5, output: 2e3, reasoning: 7, total: 100,
    durationMs: 8000, ttftMs: 900, genMs: 7100, rateTps: 14.071,
    rateUnavailableReason: '=HYPERLINK("x")\nline2', costEstUsd: 0.0125, tier: 'exact',
  };
  const res = host(csvOf([row], ctx));
  assert.equal(res.truncated, false);
  assert.equal(res.rowCount, 1);
  const lines = res.text.split('\r\n');
  assert.equal(lines[lines.length - 1], '', '末行带尾随 CRLF（F-B）');
  const cells = splitCsvLine(lines[1]);
  assert.equal(lines[0].slice(1).split(',')[2], 'id', '首行表头');
  assert.equal(cells[3], 'sess_a,1', '含逗号字段双引号包裹（解析还原；首字符非公式前缀，无 \'）');
  assert.equal(cells[4], 'tu"rn', '含引号字段：包裹 + 内部引号翻倍（解析还原）');
  assert.equal(cells[5], 'glm-4.7');
  assert.equal(cells[8], '-123', '数值列负数原样，无公式防御前缀');
  assert.equal(cells[10], '1.5', '数值原始精度（无千分位/本地化小数点）');
  assert.equal(cells[11], '2000', '2e3 → String(2000)');
  assert.equal(cells[17], '14.071', 'rate_tps 原始精度');
  assert.equal(cells[18], '\'=HYPERLINK("x")\nline2', '文本列首字符 = → 前置 \'；内含换行 + 引号 → 包裹翻倍');
  assert.equal(cells[19], '0.0125', 'cost 列原始数值');
  const guardCases = [
    ['=cmd', '\'=cmd'], ['+sum(A1)', '\'+sum(A1)'], ['@cmd', '\'@cmd'], ['\tx', '\'\tx'],
    ['-text', '\'-text'], ['normal', 'normal'], ['', ''],
    [['p', { q: 1 }], '["p",{"q":1}]'],
  ];
  for (const [payload, want] of guardCases) {
    const r2 = host(csvOf([{ modelId: payload }], ctx));
    assert.equal(splitCsvLine(r2.text.split('\r\n')[1])[5], want, '公式防御 / 文本化: ' + JSON.stringify(payload) + ' → ' + JSON.stringify(want));
  }
  // 字段内含真实 CRLF：按行切分会在引号内断开，改用原文子串断言（前置 ' + 整段包裹）
  const crlf = host(csvOf([{ modelId: '\r\nx' }], ctx));
  assert.ok(crlf.text.indexOf('"\'\r\nx"') !== -1, 'CR 开头 + 内含 CRLF → 前置 \' 并整段包裹');
  // 数值列缺失 / 非数 / NaN → 空串；时间列缺失 → 空串；文本列数字照转字符串
  const r3 = host(csvOf([{ modelId: 42, input: 'not-a-number', rateTps: NaN, completedAt: null }], ctx));
  const c3 = splitCsvLine(r3.text.split('\r\n')[1]);
  assert.equal(c3[5], '42', '文本列收到数字 → String');
  assert.equal(c3[8], '', '非数值进数值列 → 空串');
  assert.equal(c3[17], '', 'NaN → 空串');
  assert.equal(c3[0], '', '时间列缺失 → 空串');
  assert.equal(r3.text.indexOf("'42"), -1, '文本列数字 42 不触发公式防御');
});

test('zuUdExportCsv: UTF-8 BOM first, CRLF line endings with trailing CRLF, header row present (§2.3-3, F-B)', () => {
  const ctx = makeCtx();
  const text = host(csvOf([{ modelId: 'a' }, { modelId: 'b' }], ctx)).text;
  assert.equal(text.charCodeAt(0), 0xFEFF, 'BOM 开头');
  assert.ok(text.slice(1).indexOf('completed_at_local') === 0, '首行表头紧跟 BOM');
  assert.ok(text.endsWith('\r\n'), '末行尾随 CRLF（F-B）');
  const body = text.slice(1).replace(/\r\n/g, '');
  assert.equal(body.indexOf('\n'), -1, '不存在裸 LF');
  assert.equal(body.indexOf('\r'), -1, '不存在裸 CR');
  assert.equal(text.slice(0, -2).split('\r\n').length, 3, '表头 + 2 行');
});

test('zuUdExportCsv: time column is parseable ISO 8601 with local UTC offset, round-trips exactly (§2.2 双格式)', () => {
  const ctx = makeCtx();
  const ms = Date.UTC(2026, 11, 2, 2, 30, 0, 123);
  const cells = splitCsvLine(host(csvOf([{ completedAt: ms }], ctx)).text.split('\r\n')[1]);
  assert.ok(/^2026-12-0[12]T\d{2}:\d{2}:00\.123[+-]\d{2}:\d{2}$/.test(cells[0]), 'completed_at_local = 本地 ISO + 偏移: ' + cells[0]);
  assert.equal(cells[1], String(ms), 'completed_at_ms 原始毫秒（DST/跨午夜可复核）');
  assert.equal(Date.parse(cells[0]), ms, '带偏移的 ISO 解析回同一时刻（偏移自洽）');
});

test('zuUdExportCsv / zuUdExportJson: truncation caps at ZU_UD_EXPORT_MAX_ROWS=5000 (DEC-13)', () => {
  const ctx = makeCtx();
  const cap = vm.runInContext('ZU_UD_EXPORT_MAX_ROWS', ctx);
  assert.equal(cap, 5000);
  const rows = [];
  for (let i = 0; i <= cap; i++) rows.push({ modelId: 'm' + i });   // 5001 行
  const csv = host(csvOf(rows, ctx));
  assert.deepEqual([csv.rowCount, csv.truncated], [5000, true]);
  assert.equal(csv.text.slice(0, -2).split('\r\n').length, 5001, '表头 + 5000 行');
  assert.ok(csv.text.indexOf('m4999') >= 0, '第 5000 行在');
  assert.equal(csv.text.indexOf('m5000'), -1, '第 5001 行被截');
  const cols = call('zuUdExportColumns', ['requests', undefined], ctx);
  const json = host(call('zuUdExportJson', [rows, cols, { view: 'requests' }], ctx));
  assert.deepEqual([json.rowCount, json.truncated], [5000, true]);
  const exact = host(csvOf(rows.slice(0, cap), ctx));
  assert.deepEqual([exact.rowCount, exact.truncated], [5000, false], '恰 5000 行不截断');
});

test('zuUdExportJson: §2.5 top-level shape {schemaVersion, exportedAt, asOf, view, scopeKey, timezone, pricing, warnings, rows} (F-C)', () => {
  const ctx = makeCtx();
  const cols = call('zuUdExportColumns', ['requests', { cost: true }], ctx);
  const meta = {
    view: 'requests', scopeKey: 'local:session:sess_1', asOfMs: 1764659400000, exportedAtMs: 1764659400500,
    costEstimate: true, note: '已导出前 5000 行（注记文案由调用方给）',
    pricing: { fx: 'usd_only', priceVersion: 3 }, warnings: ['range_clamped'],
  };
  const rows = [{ modelId: 'glm', secretPrompt: 'leak', path: '/etc', total: 5 }, { sessionId: 'sess_9', turnId: 't1', total: null }];
  const res = host(call('zuUdExportJson', [rows, cols, meta], ctx));
  assert.deepEqual([res.rowCount, res.truncated], [2, false]);
  const doc = JSON.parse(res.text);
  assert.deepEqual(Object.keys(doc).sort(), ['asOf', 'exportedAt', 'pricing', 'rows', 'schemaVersion', 'scopeKey', 'timezone', 'view', 'warnings'], '顶层形状 = 规格 §2.5（F-C）：meta 不再整体嵌入');
  assert.deepEqual(doc.schemaVersion, '1');
  assert.equal(doc.view, 'requests');
  assert.equal(doc.scopeKey, 'local:session:sess_1');
  assert.ok(/[+-]\d{2}:\d{2}$/.test(doc.exportedAt) && Date.parse(doc.exportedAt) === meta.exportedAtMs, 'exportedAt = 本地 ISO 含偏移且可回转: ' + doc.exportedAt);
  assert.ok(Date.parse(doc.asOf) === meta.asOfMs, 'asOf 同形');
  assert.ok(/[+-]\d{2}:\d{2}/.test(doc.timezone), 'timezone 含本地偏移: ' + doc.timezone);
  assert.deepEqual(doc.pricing, { estimate: true, label: 'current-estimate', fx: 'usd_only', priceVersion: 3 }, 'pricing = {estimate:true, label, fx?, priceVersion?}（F-C；估价标签恒带）');
  assert.deepEqual(doc.warnings, ['range_clamped'], 'warnings 取 meta.warnings');
  assert.equal(doc.rows[0].modelId, 'glm');
  assert.equal(doc.rows[0].secretPrompt, undefined, '列外字段丢弃（prompt 绝不进导出）');
  assert.equal(doc.rows[0].path, undefined, '列外字段丢弃（路径原文绝不进导出）');
  assert.equal(doc.rows[0].sessionId, undefined, '缺失键省略（缺失≠0）');
  assert.equal(doc.rows[1].total, null, '显式 null 保留');
  assert.equal(doc.rows[1].sessionId, 'sess_9', 'session_id / turn_id 元数据在列（DEC-13）');
  // pricing / warnings 缺省：pricing 整键省略，warnings []
  const minimal = host(call('zuUdExportJson', [[], cols, { view: 'models' }], ctx));
  const m2 = JSON.parse(minimal.text);
  assert.equal(Object.prototype.hasOwnProperty.call(m2, 'pricing'), false, 'meta.pricing 未给 → pricing 整键省略');
  assert.deepEqual(m2.warnings, []);
  assert.equal(m2.view, 'models');
  assert.equal(m2.schemaVersion, '1');
  assert.equal(Date.parse(m2.exportedAt) > 0, true, 'exportedAtMs 缺省补当前时间');
  // rows / columns 非数组 fail-closed
  const bad = host(call('zuUdExportJson', [null, undefined, null], ctx));
  assert.deepEqual([bad.rowCount, bad.truncated], [0, false]);
  assert.equal(JSON.parse(bad.text).rows.length, 0);
});

test('zuUdExportFilename: zusage-usage-<view>[-scope]-<YYYYMMDD-HHmmss>.<ext>, cleaned ASCII (§2.6)', () => {
  const ctx = makeCtx();
  const ms = Date.UTC(2026, 11, 2, 2, 30, 5);
  const n1 = call('zuUdExportFilename', ['requests', 'local:session:sess_abc', ms, 'csv'], ctx);
  assert.ok(/^zusage-usage-requests-local-session-sess_abc-\d{8}-\d{6}\.csv$/.test(n1), n1);
  const n2 = call('zuUdExportFilename', ['sessions', 'local:project:/Users/x/中文 目录\\repo', ms, 'json'], ctx);
  assert.ok(/^zusage-usage-sessions-local-project-Users-x-repo-\d{8}-\d{6}\.json$/.test(n2), '路径分隔符/反斜杠/非 ASCII 折成 -：' + n2);
  assert.ok(!/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(n2), '文件名无路径分隔符/控制字符');
  const n3 = call('zuUdExportFilename', ['requests', '', ms, 'csv'], ctx);
  assert.ok(/^zusage-usage-requests-\d{8}-\d{6}\.csv$/.test(n3), '空 scopeKey 省略段（= 规格 §2.6 形状）');
  const n4 = call('zuUdExportFilename', ['cost', 'local:project:' + 'x'.repeat(200), ms, 'CSV'], ctx);
  assert.ok(n4.indexOf('x'.repeat(200)) === -1 && n4.length < 120, 'scope 段截到 60（长度 ' + n4.length + '）');
  assert.ok(/\.CSV$/.test(n4), 'ext 净化为字母数字（大小写保留）');
  const n5 = call('zuUdExportFilename', ['requests', 'sess', 'not-a-number', 'json'], ctx);
  assert.ok(/^zusage-usage-requests-sess-\d{8}-\d{6}\.json$/.test(n5), '非法 asOfMs 回落当前时间');
  const n6 = call('zuUdExportFilename', ['requests', null, ms, null], ctx);
  assert.ok(/^zusage-usage-requests-\d{8}-\d{6}$/.test(n6), 'null scope/ext 缺省');
});

test('zuUdTriggerDownload: Blob + a[download] + revokeObjectURL, zero IPC (§0-1), mirrors zuQdDownload', () => {
  const created = [];
  class FakeBlob {
    constructor(parts, opts) { created.push({ parts, opts }); }
  }
  const calls = { create: [], revoke: [] };
  const anchor = { href: '', download: '', click: () => { calls.clicked = true; }, parentElement: { removeChild: () => { calls.removed = true; } } };
  const appended = [];
  const ctx = makeCtx({
    Blob: FakeBlob,
    URL: { createObjectURL: (b) => { calls.create.push(b); return 'blob:fake-url'; }, revokeObjectURL: (u) => { calls.revoke.push(u); } },
    document: {
      createElement: (tag) => { assert.equal(tag, 'a'); return anchor; },
      body: { appendChild: (el) => { appended.push(el); } },
      documentElement: {},
    },
    setTimeout: (fn, ms) => { calls.timer = { fn, ms }; return { unref: () => { calls.unrefed = true; } }; },
    clearTimeout: () => {},
  });
  assert.equal(call('zuUdTriggerDownload', ['f.csv', 'a,b\r\n1,2', 'text/csv;charset=utf-8'], ctx), true);
  assert.equal(created.length, 1);
  assert.deepEqual(host(created[0].opts), { type: 'text/csv;charset=utf-8' }, 'Blob 带 mime（跨 realm 对象先 JSON 往返）');
  assert.equal(created[0].parts.length, 1, '单段文本');
  assert.equal(anchor.href, 'blob:fake-url');
  assert.equal(anchor.download, 'f.csv');
  assert.deepEqual(appended, [anchor]);
  assert.equal(calls.clicked, true);
  assert.equal(calls.removed, true, '点击后摘除锚点');
  assert.equal(calls.timer.ms, 4000, 'revoke 兜底定时器');
  calls.timer.fn();
  assert.deepEqual(calls.revoke, ['blob:fake-url'], '定时到点 revokeObjectURL');
  assert.equal(calls.unrefed, true, '定时器 unref');
  assert.equal(call('zuUdTriggerDownload', ['f', 'x', undefined], ctx), true, 'mime 缺省回退 text/plain');
  const noBlob = vm.createContext({ URL: { createObjectURL: () => 'u', revokeObjectURL: () => {} }, document: { createElement: () => anchor, body: { appendChild: () => {} } }, setTimeout, clearTimeout, JSON, Object, Array, String, Number, Date, Math, isFinite });
  vm.runInContext(shard, noBlob);
  assert.equal(vm.runInContext('zuUdTriggerDownload("f", "x")', noBlob), false, '无 Blob → false');
  const noUrl = vm.createContext({ Blob: FakeBlob, document: { createElement: () => anchor, body: { appendChild: () => {} } }, setTimeout, clearTimeout, JSON, Object, Array, String, Number, Date, Math, isFinite });
  vm.runInContext(shard, noUrl);
  assert.equal(vm.runInContext('zuUdTriggerDownload("f", "x")', noUrl), false, '无 URL → false');
});

test('structural: shard defines the frozen contract names, zero dependencies, no DOM side effects before the download trigger', () => {
  const ctx = makeCtx();
  for (const name of ['ZU_UD_EXPORT_MAX_ROWS', 'zuUdExportColumns', 'zuUdExportCsv', 'zuUdExportJson', 'zuUdExportFilename', 'zuUdTriggerDownload']) {
    assert.notEqual(vm.runInContext('typeof ' + name, ctx), 'undefined', name + ' 在场');
  }
  assert.equal(/addEventListener|querySelector|document\./.test(shard.split('function zuUdTriggerDownload')[0]), false, '下载触发之前零 DOM 副作用');
  assert.deepEqual([...shard.matchAll(/(?:require\(|\bimport\s)/g)].map((m) => m[0]), [], '零依赖、零 IPC（无 require / import）');
});

test('column keys match the real usage-detail envelope (zusage.py on the synthetic fixture; F-A lock)', { skip: !PY_OK, timeout: 180000 }, () => {
  const ctx = makeCtx();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ud-export-envelope-'));
  const db = path.join(tmp, 'db.sqlite');
  const build = spawnSync(PY, [FIXTURE, db], { encoding: 'utf8', timeout: 120000 });
  assert.equal(build.status, 0, '夹具建库: ' + build.stderr);
  // 每视图的实跑 scope 与「分片头部对照表明确标注的可选键」白名单（列 key ⊆ 实跑键 ∪ 可选键）
  const views = [
    ['overview', { kind: 'all_projects' }, []],
    ['requests', { kind: 'session', sessionId: 's1' }, ['rateUnavailableReason'], ['agent']],   // rateUnavailableReason=§6 按缺失省略；agent=v643 起行级可选键、列集有意排除（身份由会话页 subagent 承载，spec §2.2 冻结）
    ['models', { kind: 'all_projects' }, []],
    ['sessions', { kind: 'all_projects' }, []],
    ['projects', { kind: 'all_projects' }, ['projectId'], ['projectKey']],   // projectId 由 projectKey.projectId 投影；projectKey 含路径原文不导出（G6）
    ['cost', { kind: 'all_projects' }, []],
    ['turns', { kind: 'session', sessionId: 's1' }, ['userMessageId'], []],
    ['trend', { kind: 'all_projects' }, []],
    ['percentiles', { kind: 'all_projects' }, []],
  ];
  const env = Object.assign({}, process.env, { ZCODE_SESSION_DB_PATH: db, HOME: tmp, USERPROFILE: tmp });   // Windows 的 Path.home() 只认 USERPROFILE
  for (const [view, scope, optional, excluded] of views.map((v) => v.concat([[]]).slice(0, 4))) {
    const r = spawnSync(PY, ['-B', ZUSAGE_PY, 'usage-detail', JSON.stringify({ view, scope, filters: {}, limit: 50 })], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(r.status, 0, view + ' 退出码 0: ' + r.stderr);
    const doc = JSON.parse(r.stdout);
    assert.equal(doc.ok, true, view + ' ok:true（status ' + doc.status + ' reason ' + doc.reason + '）');
    const seen = new Set();
    for (const it of doc.items) for (const k of Object.keys(it)) seen.add(k);
    const cols = host(call('zuUdExportColumns', [view, undefined], ctx));
    for (const c of cols) {
      assert.ok(seen.has(c.key) || optional.includes(c.key), view + ' 列 key ∈ 实跑信封键 ∪ 可选白名单: ' + c.key);
    }
    for (const k of seen) {
      if (excluded.includes(k)) continue;   // 明确不导出的键（路径原文/身份另载）
      assert.ok(cols.some((c) => c.key === k), view + ' 实跑键都有列承载: ' + k);
    }
    for (const k of excluded) {
      assert.equal(cols.some((c) => c.key === k), false, view + ' excluded 键不得进列集（豁免登记可证伪）: ' + k);
    }
  }
});

test('WDA-62: cost_tier exports as text with CSV formula defense when cost is on and strips when cost is off', () => {
  const ctx = makeCtx();
  for (const view of ['requests', 'models', 'sessions', 'projects']) {
    const colsOn = host(call('zuUdExportColumns', [view, { cost: true }], ctx));
    const tierCol = colsOn.find((c) => c.header === 'cost_tier');
    assert.ok(tierCol, view + ' 含 cost_tier 列');
    assert.deepEqual(Object.keys(tierCol).sort(), ['header', 'key', 'type'], '保持固定三键列形状');
    const colsOff = host(call('zuUdExportColumns', [view, { cost: false }], ctx));
    assert.equal(colsOff.some((c) => c.header === 'cost_tier'), false, view + ' 费用关时剥 cost_tier');
    const csv = host(call('zuUdExportCsv', [[{ tier: 'exact', costEstUsd: 0.12 }, { tier: '=1+1', costEstUsd: 0.5 }], colsOn, { view }], ctx));
    const lines = csv.text.slice(1).trim().split('\r\n');
    const idx = lines[0].split(',').indexOf('cost_tier');
    assert.equal(lines[1].split(',')[idx], 'exact', view + ' cost_tier 不被数值列逻辑清空');
    assert.equal(lines[2].split(',')[idx], "'=1+1", view + ' cost_tier 走文本公式防御');
  }
});

