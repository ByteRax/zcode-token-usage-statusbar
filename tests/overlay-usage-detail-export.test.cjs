'use strict';
// 统计详情导出纯逻辑分片（specs/usage-detail-export-density.md §1–§2 + DEC-13）：05-usage-detail-export.js
// 全文进 VM，纯函数行为级验证（仿 tests/overlay-usage-detail-core.test.cjs）。API 是弹框路的固定契约，不得改名。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const shard = readOverlayPart('05-usage-detail-export.js');

const host = (x) => JSON.parse(JSON.stringify(x));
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
function makeCtx(extra = {}) {
  const ctx = vm.createContext(Object.assign({
    JSON, Math, isFinite, Object, Array, String, Number, Date, Intl,
    setTimeout, clearTimeout,
  }, extra));
  vm.runInContext(shard, ctx);
  return ctx;
}
// 数据参数必须 JSON 安全；JSON 源码即合法 JS 源码，直接内嵌（函数参数请用 vm.runInContext 内联字面量）
const call = (fnName, args, ctx) => vm.runInContext(fnName + '.apply(null, ' + JSON.stringify(args) + ')', ctx);
const csvOf = (rows, ctx) => call('zuUdExportCsv', [rows, call('zuUdExportColumns', ['requests', undefined], ctx), { view: 'requests' }], ctx);

const REQUESTS_COLS = ['completed_at_local', 'completed_at_ms', 'model_id', 'provider_id', 'query_source', 'session_id', 'turn_id', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'total_tokens', 'duration_ms', 'ttft_ms', 'gen_ms', 'rate_tps', 'rate_unavailable_reason', 'cost_est_usd', 'cost_tier'];

test('zuUdExportColumns: frozen column sets and stable order per view (§2.2); unknown view → []', () => {
  const ctx = makeCtx();
  for (const view of ['overview', 'requests', 'models', 'sessions', 'projects', 'cost', 'turns', 'trend']) {
    const cols = host(call('zuUdExportColumns', [view, undefined], ctx));
    assert.ok(cols.length > 0, view + ' 有列集');
    for (const c of cols) {
      assert.deepEqual(Object.keys(c).sort(), ['header', 'key', 'type'], '列形状固定 {key, header, type}');
      assert.ok(['number', 'text', 'time', 'cost'].indexOf(c.type) >= 0, view + ':' + c.header + ' type 合法');
      assert.equal(c.header, c.header.toLowerCase(), '表头恒 snake_case');
    }
    assert.deepEqual(host(call('zuUdExportColumns', [view, undefined], ctx)), cols, view + ' 列序稳定');
    assert.equal(new Set(cols.map((c) => c.header)).size, cols.length, view + ' 表头无重复');
  }
  assert.deepEqual(host(call('zuUdExportColumns', ['percentiles', undefined], ctx)), [], '未知视图 → []（fail-closed）');
  assert.deepEqual(host(call('zuUdExportColumns', [undefined, undefined], ctx)), []);
});

test('zuUdExportColumns: cost switch strips every type:"cost" column per view (§2.4), keeps non-cost pricing metadata', () => {
  const ctx = makeCtx();
  const on = host(call('zuUdExportColumns', ['requests', { cost: true }], ctx));
  const off = host(call('zuUdExportColumns', ['requests', { cost: false }], ctx));
  assert.deepEqual(on.map((c) => c.header), REQUESTS_COLS, 'requests 全列（cost 开）');
  assert.deepEqual(off.map((c) => c.header), REQUESTS_COLS.filter((h) => h !== 'cost_est_usd' && h !== 'cost_tier'), '费用关剥 cost_est_usd + cost_tier（DEC-13）');
  for (const view of ['models', 'sessions', 'projects', 'cost', 'turns']) {
    const all = host(call('zuUdExportColumns', [view, undefined], ctx));
    const stripped = host(call('zuUdExportColumns', [view, { cost: false }], ctx));
    assert.ok(all.some((c) => c.type === 'cost'), view + ' 默认带 cost 列');
    assert.deepEqual(stripped.filter((c) => c.type === 'cost'), [], view + ' 费用关后零 cost 列（列集收窄，不占空列）');
    if (view === 'cost') {
      const h = stripped.map((c) => c.header);
      assert.deepEqual(h.filter((x) => x.indexOf('cost_') === 0), [], 'cost 视图全部费用列被剥');
      assert.ok(h.includes('price_tier') && h.includes('price_version'), 'price_tier / price_version 是文本元数据，保留（§2.4 只剥费用列）');
    }
  }
  assert.equal(host(call('zuUdExportColumns', ['requests', {}], ctx)).length, REQUESTS_COLS.length, 'opts.cost 缺省 = 开');
  // 「按视图适用」列集（§2.2 *）：projects 独有 directory/unattributed/sessions；sessions 有 turns 无 sessions 列
  const pj = host(call('zuUdExportColumns', ['projects', { cost: false }], ctx)).map((c) => c.header);
  const se = host(call('zuUdExportColumns', ['sessions', { cost: false }], ctx)).map((c) => c.header);
  const mo = host(call('zuUdExportColumns', ['models', { cost: false }], ctx)).map((c) => c.header);
  assert.ok(pj.includes('directory') && pj.includes('unattributed') && pj.includes('sessions'), 'projects 另有 directory, unattributed');
  assert.ok(se.includes('turns') && !se.includes('sessions'), 'sessions 行本身是会话，无 sessions 列');
  assert.ok(!mo.includes('turns') && !mo.includes('sessions'), 'models 无 turns/sessions 列');
});

test('zuUdExportCsv: RFC 4180 escaping, formula guard on text columns only, negative numbers untouched (§2.3)', () => {
  const ctx = makeCtx();
  const row = {
    completedAt: 1764659400123, modelId: 'glm-4.7', providerId: 'z.ai', querySource: 'main_turn',
    sessionId: 'sess_a,1', turnId: 'tu"rn', input: -123, cacheRead: 0, cacheWrite: 1.5, output: 2e3,
    reasoning: 7, total: 100, durationMs: 8000, ttftMs: 900, genMs: 7100, rateTps: 14.071,
    rateUnavailableReason: '=HYPERLINK("x")\nline2', costEstUsd: 0.0125, tier: 'exact',
  };
  const res = host(csvOf([row], ctx));
  assert.equal(res.truncated, false);
  assert.equal(res.rowCount, 1);
  const lines = res.text.split('\r\n');
  assert.equal(lines.length, 2, '表头 + 一行数据（字段内裸 LF 不拆行）');
  const cells = splitCsvLine(lines[1]);
  assert.equal(lines[0].split(',')[2], 'model_id', '首行表头');
  // 用宿主同realm Date 重建期望的本地 ISO（TZ 无关的精确比对）
  const d0 = new Date(row.completedAt);
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const off = -d0.getTimezoneOffset();
  const offStr = (off < 0 ? '-' : '+') + p2(Math.floor(Math.abs(off) / 60)) + ':' + p2(Math.abs(off) % 60);
  const expectedLocal = String(d0.getFullYear()) + '-' + p2(d0.getMonth() + 1) + '-' + p2(d0.getDate()) +
    'T' + p2(d0.getHours()) + ':' + p2(d0.getMinutes()) + ':' + p2(d0.getSeconds()) + '.123' + offStr;
  assert.equal(cells[0], expectedLocal, 'completed_at_local = 本地 ISO 含偏移: ' + cells[0]);
  assert.equal(cells[1], String(row.completedAt), 'completed_at_ms 原始毫秒');
  assert.equal(cells[2], 'glm-4.7', '无逗号/引号/换行的字段不包裹');
  assert.equal(cells[3], 'z.ai');
  assert.equal(cells[5], 'sess_a,1', '含逗号字段双引号包裹（解析后还原；首字符非公式前缀，无 \'）');
  assert.equal(cells[6], 'tu"rn', '含引号字段：包裹 + 内部引号翻倍（解析还原）');
  assert.equal(cells[7], '-123', '数值列负数原样，无公式防御前缀');
  assert.equal(cells[8], '0');
  assert.equal(cells[9], '1.5', '数值原始精度（无千分位/本地化小数点）');
  assert.equal(cells[10], '2000', '2e3 → String(2000)');
  assert.equal(cells[16], '14.071', 'rate_tps 原始精度');
  assert.equal(cells[17], '\'=HYPERLINK("x")\nline2', '文本列首字符 = → 前置 \'；内含换行 + 引号 → 包裹翻倍');
  assert.equal(cells[18], '0.0125', 'cost 列原始数值');
  // 逐类防御：= + @ TAB CR 开头的文本列前置 '；普通文本与空串不动
  const guardCases = [
    ['=cmd', '\'=cmd'], ['+sum(A1)', '\'+sum(A1)'], ['@cmd', '\'@cmd'], ['\tx', '\'\tx'],
    ['\r\nx', '"\'\r\nx"'], ['-text', '\'-text'], ['normal', 'normal'], ['', ''],
  ];
  for (const [payload, want] of guardCases) {
    const r2 = host(csvOf([{ modelId: payload }], ctx));
    assert.ok(r2.text.indexOf(want) !== -1, '公式防御: ' + JSON.stringify(payload) + ' → ' + JSON.stringify(want));
  }
  // 数值列缺失 / 非数 / NaN → 空串；时间列缺失 → 空串；文本列数字照转字符串
  const r3 = host(csvOf([{ modelId: 42, input: 'not-a-number', rateTps: NaN, completedAt: null }], ctx));
  const c3 = splitCsvLine(r3.text.split('\r\n')[1]);
  assert.equal(c3[2], '42', '文本列收到数字 → String');
  assert.equal(c3[7], '', '非数值进数值列 → 空串');
  assert.equal(c3[16], '', 'NaN → 空串');
  assert.equal(c3[0], '', '时间列缺失 → 空串');
  assert.equal(r3.text.indexOf("'42"), -1, '文本列数字 42 不触发公式防御（不以 =+-@ 开头）');
});

test('zuUdExportCsv: UTF-8 BOM first, CRLF line endings only, header row present (§2.3-3)', () => {
  const ctx = makeCtx();
  const text = host(csvOf([{ modelId: 'a' }, { modelId: 'b' }], ctx)).text;
  assert.equal(text.charCodeAt(0), 0xFEFF, 'BOM 开头');
  assert.ok(text.slice(1).indexOf('completed_at_local') === 0, '首行表头紧跟 BOM');
  assert.ok(text.indexOf('\r\n') > 0, '含 CRLF');
  const bare = text.slice(1).replace(/\r\n/g, '');
  assert.equal(bare.indexOf('\n'), -1, '不存在裸 LF');
  assert.equal(bare.indexOf('\r'), -1, '不存在裸 CR');
  assert.equal(text.split('\r\n').length, 3, '表头 + 2 行');
});

test('zuUdExportCsv: time column is parseable ISO 8601 with local UTC offset, round-trips exactly (§2.2 双格式)', () => {
  const ctx = makeCtx();
  const ms = Date.UTC(2026, 11, 2, 2, 30, 0, 123);
  const cells = host(csvOf([{ completedAt: ms }], ctx)).text.split('\r\n')[1].split(',');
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
  assert.equal(csv.text.split('\r\n').length, 5001, '表头 + 5000 行');
  assert.ok(csv.text.indexOf('m4999') >= 0, '第 5000 行在');
  assert.equal(csv.text.indexOf('m5000'), -1, '第 5001 行被截');
  const cols = call('zuUdExportColumns', ['requests', undefined], ctx);
  const json = host(call('zuUdExportJson', [rows, cols, { view: 'requests' }], ctx));
  assert.deepEqual([json.rowCount, json.truncated], [5000, true]);
  const exact = host(csvOf(rows.slice(0, cap), ctx));
  assert.deepEqual([exact.rowCount, exact.truncated], [5000, false], '恰 5000 行不截断');
  const one = host(csvOf(rows.slice(0, 1), ctx));
  assert.deepEqual([one.rowCount, one.truncated], [1, false]);
});

test('zuUdExportJson: {meta, columns, rows} shape, projection drops off-column fields, missing keys omitted (§2.5 + DEC-13 session_id/turn_id)', () => {
  const ctx = makeCtx();
  const cols = call('zuUdExportColumns', ['requests', { cost: true }], ctx);
  const meta = {
    view: 'requests', scopeKey: 'local:session:sess_1', asOfMs: 1764659400000, exportedAtMs: 1764659400500,
    costEstimate: true, note: '已导出前 5000 行（注记文案由调用方给）', schemaVersion: 1,
  };
  const rows = [{ modelId: 'glm', secretPrompt: 'leak', path: '/etc', total: 5 }, { sessionId: 'sess_9', turnId: 't1', total: null }];
  const res = host(call('zuUdExportJson', [rows, cols, meta], ctx));
  assert.deepEqual([res.rowCount, res.truncated], [2, false]);
  const doc = JSON.parse(res.text);
  assert.deepEqual(Object.keys(doc).sort(), ['columns', 'meta', 'rows'], '固定形状 {meta, columns, rows}');
  assert.deepEqual(doc.meta, {
    view: 'requests', scopeKey: 'local:session:sess_1', asOfMs: 1764659400000, exportedAtMs: 1764659400500,
    timezone: doc.meta.timezone, costEstimate: true, note: '已导出前 5000 行（注记文案由调用方给）', schemaVersion: 1,
    columns: JSON.parse(JSON.stringify(cols)),
  }, 'meta 照传 + 补 timezone；meta.columns 与顶层 columns 同源');
  assert.deepEqual(doc.columns, JSON.parse(JSON.stringify(cols)));
  assert.ok(/[+-]\d{2}:\d{2}/.test(doc.meta.timezone), 'timezone 含本地偏移: ' + doc.meta.timezone);
  assert.equal(doc.rows[0].modelId, 'glm');
  assert.equal(doc.rows[0].secretPrompt, undefined, '列外字段丢弃（prompt 绝不进导出）');
  assert.equal(doc.rows[0].path, undefined, '列外字段丢弃（路径原文绝不进导出）');
  assert.equal(doc.rows[0].sessionId, undefined, '缺失键省略（缺失≠0）');
  assert.equal(doc.rows[0].total, 5);
  assert.equal(doc.rows[1].total, null, '显式 null 保留');
  assert.equal(doc.rows[1].sessionId, 'sess_9', 'session_id / turn_id 元数据在列（DEC-13）');
  assert.equal(doc.rows[1].turnId, 't1');
  // meta 缺省补全：exportedAtMs / timezone / costEstimate / note / view
  const minimal = host(call('zuUdExportJson', [[], cols, {}], ctx));
  const m2 = JSON.parse(minimal.text).meta;
  assert.equal(typeof m2.exportedAtMs, 'number', 'exportedAtMs 补当前时间');
  assert.ok(/[+-]\d{2}:\d{2}/.test(m2.timezone), 'timezone 补本地偏移');
  assert.equal(m2.costEstimate, true, 'costEstimate 缺省 true');
  assert.equal(m2.note, '', 'note 缺省空串（句子由调用方拼）');
  assert.equal(m2.view, '', 'view 不由导出函数猜（弹框路在 meta.view 给）');
  // rows / columns 非数组 fail-closed
  const bad = host(call('zuUdExportJson', [null, undefined, null], ctx));
  assert.deepEqual([bad.rowCount, bad.truncated], [0, false]);
  assert.ok(JSON.parse(bad.text).rows.length === 0);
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
  // 环境 disabled：Blob / URL 任一缺失 → false 不抛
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

test('timezone offset follows the TZ environment variable (child_process, two zones)', { timeout: 30000 }, () => {
  const shardPath = path.join(__dirname, '..', 'src', 'overlay', '05-usage-detail-export.js');
  const script = 'const vm = require("node:vm");\n' +
    'const fs = require("node:fs");\n' +
    'const ctx = vm.createContext({ JSON, Math, isFinite, Object, Array, String, Number, Date, Intl });\n' +
    'vm.runInContext(fs.readFileSync(' + JSON.stringify(shardPath) + ', "utf8"), ctx);\n' +
    'const ms = Date.UTC(2026, 11, 2, 2, 30, 0);   // 2026-12-02 02:30Z：上海 +08:00，纽约冬令时 -05:00\n' +
    'const out = vm.runInContext("zuUdExportCsv([{ completedAt: " + ' + 'ms' + ' + " }], zuUdExportColumns(\\"requests\\"), {}).text", ctx);\n' +
    'const line = out.split("\\r\\n")[1].split(",");\n' +
    'const tz = vm.runInContext("zuUdExportTimezone(" + ' + 'ms' + ' + ")", ctx);\n' +
    'process.stdout.write(JSON.stringify({ local: line[0], tz }));\n';
  const run = (tz) => spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: Object.assign({}, process.env, { TZ: tz }) });
  const sh = JSON.parse(run('Asia/Shanghai').stdout);
  const ny = JSON.parse(run('America/New_York').stdout);
  assert.ok(/\+08:00$/.test(sh.local), '上海偏移 +08:00: ' + sh.local);
  assert.ok(/-05:00$/.test(ny.local), '纽约冬令时 -05:00: ' + ny.local);
  assert.equal(sh.local.slice(0, 13), '2026-12-02T10', '上海本地钟点 10:30');
  assert.equal(ny.local.slice(0, 13), '2026-12-01T21', '纽约本地钟点前一天 21:30（跨日可复核）');
  assert.ok(sh.tz.indexOf('+08:00') > 0 && ny.tz.indexOf('-05:00') > 0, 'meta.timezone 偏移随 TZ 变化');
  assert.notEqual(sh.tz, ny.tz);
});
