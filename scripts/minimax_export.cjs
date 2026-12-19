'use strict';

// CLI-only bridge to the same local serializers selected by scripts/build_minimax.py.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '../src/overlay/05-usage-detail-export.js');
const source = fs.readFileSync(file, 'utf8').split('  function zuUdExportFilename(');
if (source.length !== 2) throw new Error('Unexpected shared export module');
const api = vm.runInNewContext(source[0] + '\n({zuUdExportColumns,zuUdExportJson,zuUdExportCsv,ZU_UD_EXPORT_MAX_ROWS})',
  {}, { filename: file, timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
const { rows, keys, meta } = JSON.parse(fs.readFileSync(0, 'utf8'));
if (rows.length > api.ZU_UD_EXPORT_MAX_ROWS || rows.length !== meta.count) throw new Error('Invalid row count');
const view = ({ records: 'requests', agents: 'models' })[meta.group] || meta.group;
const fields = new Set([...keys, 'position', 'share', 'requests', 'total', 'input', 'output', 'cacheRead', 'cacheWrite',
  'reasoning', 'turns', 'sessions', 'firstAt', 'lastAt']);
if (view === 'requests') fields.add('completedAt');
if (meta.currency) fields.add('costEstUsd');
const columns = api.zuUdExportColumns(view, { cost: Boolean(meta.currency) }).filter(col => fields.has(col.key));
const add = (key, header, type = 'number') => {
  if (!columns.some(col => col.header === header)) columns.push({ key, header, type });
};
for (const key of keys) if (!columns.some(col => col.key === key)) {
  add(key, key.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), 'text');
}
for (const [key, header] of Object.entries({ position: 'position', share: 'selected_metric_share', requests: 'requests',
  total: 'total_tokens', input: 'input_tokens', output: 'output_tokens', cacheRead: 'cache_read_tokens',
  cacheWrite: 'cache_write_tokens', reasoning: 'reasoning_tokens', turns: 'turns', sessions: 'sessions' })) {
  if (!columns.some(col => col.key === key)) add(key, header);
}
for (const [key, header] of [['firstAt', 'first_at'], ['lastAt', 'last_at']]) {
  add(key, header + '_local', 'time');
  add(key, header + '_ms');
}
for (const [key, header] of Object.entries({ avgTps: 'avg_tps', peakTps: 'peak_tps', ratedOutput: 'measured_output_tokens',
  samples: 'speed_samples', decodeMs: 'decode_ms', requestMs: 'request_ms', requestSamples: 'request_samples',
  averageRequestMs: 'average_request_ms', thinkingDurationMs: 'thinking_duration_ms', thinkingSamples: 'thinking_samples' })) {
  add(key, header);
}
if (meta.currency) {
  add('costEstUsd', 'cost_est_usd', 'cost');
  add('costUsd', 'cost_recorded_usd', 'cost');
  if (meta.currency === 'CNY') {
    add('costEstCny', 'cost_est_cny', 'cost');
    add('costCny', 'cost_recorded_cny', 'cost');
  }
}
if (meta.format === 'csv') {
  // Some spreadsheet readers strip whitespace before evaluating a formula.
  for (const row of rows) for (const key of keys) {
    if (typeof row[key] === 'string' && /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(row[key])) row[key] = "'" + row[key];
  }
  process.stdout.write(api.zuUdExportCsv(rows, columns).text);
} else {
  const opts = { scopeKey: meta.range, view: meta.group, asOfMs: meta.asOfMs,
    warnings: meta.truncated ? [`Exported ${meta.count} of ${meta.total} rows`] : [] };
  if (meta.currency) opts.pricing = { label: 'USD list estimate', fx: meta.exchangeRate };
  const doc = JSON.parse(api.zuUdExportJson(rows, columns, opts).text);
  doc.selection = meta;
  process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
}
