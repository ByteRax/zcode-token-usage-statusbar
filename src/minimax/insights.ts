import type { BoxProps, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Code, Input, Progress, Svg, Text } from '@minimax/mcode-plugin-extension/ui';
import { count, tokens, cacheRate, costLabel, exchangeLabel, projectName } from './metrics';
import type { Cursor, Inspect, Query, QueryView, RankGroup, RankSnapshot, RankSort } from './state';
import { initialInspect, insightArgs, MAX_REPORT_DAYS, validDates, validSessionExact, visibleInspect } from './state';
import { zuChartColor, zuChartGroup, zuChartNiceScale, zuChartVisualState,
  zuUdExportColumns, zuUdExportCsv, zuUdExportJson } from './shared';

type Tab = Inspect['tab'];
type Metric = Inspect['metric'];
// Cost starts at list price. Changing that preview's metric must not reset the other tabs' sort.
type PreviewInspect = Inspect & { costMetric?: Metric };
type Fields = Record<string, unknown>;
type Cell = number | string | null;
type Table = Cell[][];
type Timing = { samples: number; average: number; peak: number; output: number; decode: number;
  request: number | null; requestSamples: number | null; averageRequest: number | null;
  thinking: number | null; thinkingSamples: number | null };
type Sample = { model: string | null; at: number; output: number; decode: number; request: number | null;
  speed: number; attribution: 'matched' | 'ambiguous' | 'unmatched' };
type Distribution = { samples: number; p10: number | null; p50: number | null; p95: number | null };
const measuredFields = ['speed_tps', 'decode_ms', 'request_ms'] as const;
type MeasuredField = typeof measuredFields[number];
type Percentiles = Partial<Record<MeasuredField, Distribution>>;
const costFields = ['input_usd', 'output_usd', 'cache_read_usd', 'cache_write_usd'] as const;
type CostField = typeof costFields[number];
type Breakdown = Record<CostField, number | null> & { recorded_rows: number; estimated_rows: number };
const coverageKeys = ['rows', 'exact', 'fuzzy', 'default', 'missing', 'estimated_rows', 'recorded_rows'] as const;
type Coverage = Record<typeof coverageKeys[number], number>;
type Selection = { sampled?: number; since?: number; until?: number; unit?: 'hour' | 'day'; coverage?: Coverage;
  perTurnAvgCost?: number; costPerRequest?: number; costPerMillion?: number };
type Point = [number, number | null, number | null];
type Comparison = { at: number; cutoff: string; today: Point; yesterday: Point;
  hours: ['past' | 'current' | 'future', Point | null, Point | null][] };
type Row = {
  startMs?: number; position?: number; percentiles?: Percentiles; breakdown?: Breakdown;
  label: string; requests: number; total: number | null; input: number | null; output: number | null;
  cacheRead: number | null; cacheWrite: number | null; reasoning: number | null; turns: number | null;
  sessions: number | null; firstAt: number | null; lastAt: number | null; costUsd: number | null; costEstUsd: number | null;
  id?: number; completedAt?: number; turnId?: string | null; sessionId?: string | null; modelId?: string | null;
  projectId?: string | null; projectName?: string | null; agentName?: string | null;
  samples?: number; avgTps?: number; peakTps?: number; ratedOutput?: number; decodeMs?: number;
  requestMs?: number | null; requestSamples?: number | null; share?: number | null;
  thinkingDurationMs?: number | null; thinkingSamples?: number | null; averageRequestMs?: number | null;
  attributed?: number | null; ambiguous?: number | null; unmatched?: number | null;
};
type Ranked = {
  group: RankGroup; sort: RankSort; direction: 'asc' | 'desc'; offset: number; limit: number; total: number;
  snapshot: RankSnapshot; shares: (number | null)[]; items: Table;
};
type Packed = Selection & {
  hourly?: Table;
  percentiles?: Percentiles; comparison?: Comparison | null; breakdown?: Breakdown;
  rank?: Ranked; firstDay?: string; lastDay?: string;
  performance?: Timing & { history: number[]; attributed: number | null; ambiguous: number | null; unmatched: number | null;
    latest: Sample[]; latestCount: number | null };
  overview: Table; records: Table; models: Table; projects: Table; sessions: Table; agents: Table; days: Table; hours: Table;
  next: Cursor | null; truncated: string[];
};
const tabs: Record<Tab, [string, string]> = {
  overview: ['总览', 'Overview'], records: ['请求', 'Requests'], models: ['模型', 'Models'],
  sessions: ['会话', 'Sessions'], projects: ['项目', 'Projects'], agents: ['代理', 'Agents'],
  cost: ['费用', 'Cost'], days: ['每日趋势', 'Daily'], hours: ['今日分时', 'Hourly'],
};
const metrics: Record<Metric, [string, string]> = { tokens: ['用量', 'Tokens'], calls: ['次数', 'Requests'], cost: ['估价', 'Estimate'],
  speed: ['均速', 'Speed'], decode: ['解码耗时', 'Decode time'], request: ['请求耗时', 'Request time'],
  avg_request: ['平均请求耗时', 'Mean request time'], thinking: ['思考耗时', 'Thinking time'],
  samples: ['实测样本', 'Samples'], measured_output: ['实测输出', 'Measured output'] };
const colors = ['#477de8', '#13ae92', '#a881eb', '#e79d35', '#d35d91', '#28a6cb'] as const;
const groups = { models: 'model', sessions: 'session_id', projects: 'project_id', agents: 'agent_name' } as const;
const rankGroups: RankGroup[] = ['models', 'projects', 'sessions', 'agents', 'cost', 'records'];
const rankSorts: Record<RankSort, [string, string]> = { ...metrics, actual: ['记账金额', 'Recorded cost'],
  input: ['输入', 'Input'], output: ['输出', 'Output'], cache_read: ['缓存读', 'Cache read'], cache_write: ['缓存写', 'Cache write'],
  reasoning: ['思考', 'Reasoning'], turns: ['轮数', 'Turns'], sessions: ['会话数', 'Sessions'],
  first_ms: ['首次使用', 'First used'], last_ms: ['最近使用', 'Last used'], name: ['名称', 'Name'] };
const numeric = ['rows', 'total_tokens', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'reasoning_tokens', 'turns', 'sessions', 'first_ms', 'last_ms', 'cost_usd', 'cost_est_usd'];

function object(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function label(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) throw new TypeError();
  return Array.from(value.trim()).slice(0, 128).join('') || null;
}

// Preserve the server's binary grouping identity. Null, the empty string and a literal dash are distinct.
function identity(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(value) || Array.from(value).length > 256) throw new TypeError();
  return value;
}

function displayName(name: string | null, english: boolean) {
  if (name === null) return english ? '(missing)' : '（未记录）';
  if (!name) return english ? '(empty)' : '（空字符串）';
  return name.trim() !== name || ['—', '（未记录）', '（空字符串）', '(missing)', '(empty)'].includes(name) ? JSON.stringify(name) : name;
}

function projectLabel(row: Row, english: boolean) {
  if (row.projectName) return displayName(row.projectName, english);
  if (row.projectId === null || row.projectId === undefined) return '—';
  return english ? `#${row.projectId}` : `项目 #${row.projectId}`;
}

export function historyModels(query: Query, sessionId: string): string[] {
  if (!sessionId || sessionId !== query.sessionId) return [];
  const names = new Set<string>();
  const append = (value: unknown) => {
    if (typeof value === 'string' && value.trim() && value.length <= 128 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) names.add(value);
  };
  if (query.insightData) {
    try {
      const cached = JSON.parse(query.insightData);
      const found = ['models', 'cost'].includes(cached?.rank?.group) ? cached.rank.items : cached?.models;
      if (Array.isArray(found)) for (const row of found.slice(0, 20)) if (Array.isArray(row)) append(row[0]);
    } catch { names.clear(); }
  }
  if (!names.size) for (const model of query.modelNames ?? []) append(model);
  return [...names].slice(0, 20);
}

function positive(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount < 2 ** 53;
}

function hasShare(sort: RankSort) {
  return sort !== 'speed' && sort !== 'avg_request';
}

// Project IDs are signed 64-bit database keys. Never round-trip through a JS number or trim them into a match.
function validProjectId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807');
}

function timing(perf: unknown): Timing | undefined {
  if (!object(perf)) return;
  const samples = count(perf.samples);
  const output = count(perf.output_tokens);
  if (!samples || !output || !positive(perf.decode_ms) || !positive(perf.average_tps) || !positive(perf.peak_tps)) return;
  const requestSamples = count(perf.request_samples);
  const measured = requestSamples !== null && requestSamples > 0 && requestSamples <= samples;
  const thinkingSamples = count(perf.thinking_samples);
  const thought = thinkingSamples !== null && thinkingSamples > 0 && thinkingSamples <= samples;
  return { samples, output, average: perf.average_tps, peak: perf.peak_tps, decode: perf.decode_ms,
    request: measured && positive(perf.request_ms) ? perf.request_ms : null,
    requestSamples: measured || requestSamples === 0 ? requestSamples : null,
    averageRequest: measured && positive(perf.average_request_ms) ? perf.average_request_ms : null,
    thinking: thought ? count(perf.thinking_duration_ms) : null,
    thinkingSamples: thought || thinkingSamples === 0 ? thinkingSamples : null };
}

function distributions(performance: unknown): Percentiles | undefined {
  if (!object(performance) || !object(performance.percentiles)) return;
  const result: Percentiles = {};
  for (const key of measuredFields) {
    const entry = performance.percentiles[key];
    if (!object(entry)) continue;
    const samples = count(entry.samples);
    if (samples === null) continue;
    // Keep zusage's per-metric sample thresholds even for cached responses from older helpers.
    const p50 = samples >= 5 && positive(entry.p50) ? entry.p50 : null;
    const p10 = samples >= 20 && positive(entry.p10) ? entry.p10 : null;
    const p95 = samples >= 20 && positive(entry.p95) ? entry.p95 : null;
    const invalid = (p10 !== null && p50 !== null && p10 > p50) || (p50 !== null && p95 !== null && p50 > p95) ||
      (p10 !== null && p95 !== null && p10 > p95);
    result[key] = invalid ? { samples, p10: null, p50: null, p95: null } : { samples, p10, p50, p95 };
  }
  return result;
}

function dollarsOrNull(value: unknown) {
  return value === 0 || positive(value) ? value : null;
}

function optionalAmount(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 2 ** 53) throw new TypeError();
  return value;
}

function costBreakdown(value: unknown, rows: number): Breakdown | undefined {
  if (!object(value)) return;
  const recorded_rows = count(value.recorded_rows), estimated_rows = count(value.estimated_rows);
  if (recorded_rows === null || estimated_rows === null || recorded_rows > rows || estimated_rows > rows) return;
  return { recorded_rows, estimated_rows, input_usd: dollarsOrNull(value.input_usd), output_usd: dollarsOrNull(value.output_usd),
    cache_read_usd: dollarsOrNull(value.cache_read_usd), cache_write_usd: dollarsOrNull(value.cache_write_usd) };
}

function reportSelection(data: Fields, totals: Fields, bounds: Fields = data): Selection {
  const result: Selection = {};
  const since = count(bounds.since_ms), until = count(bounds.until_ms), sampled = count(data.sampled_at_ms);
  if (sampled !== null && sampled <= 8.64e15) result.sampled = sampled;
  if (since !== null && until !== null && since < until && until <= 8.64e15) {
    result.since = since;
    result.until = until;
    if (data.trend_unit === 'day' || (data.trend_unit === 'hour' && until - since <= 48 * 3600000)) result.unit = data.trend_unit;
  }
  const source = data.cost_coverage;
  if (object(source)) {
    const coverage = {} as Coverage;
    for (const key of coverageKeys) {
      const n = count(source[key]);
      if (n === null) return result;
      coverage[key] = n;
    }
    const { rows, exact, fuzzy, default: fallback, missing, estimated_rows, recorded_rows } = coverage;
    if (rows === totals.rows && exact + fuzzy + fallback + missing === rows && estimated_rows <= exact && recorded_rows <= rows) {
      result.coverage = coverage;
    }
  }
  return result;
}

function comparisonData(value: unknown): Comparison | null | undefined {
  if (value === null) return null;
  if (!object(value) || typeof value.cutoff !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value.cutoff) ||
      !Array.isArray(value.hours) || value.hours.length !== 24) return;
  const at = count(value.as_of_ms);
  if (at === null || at > 8.64e15) return;
  const point = (stat: unknown): Point | undefined => {
    if (!object(stat)) return;
    const rows = count(stat.rows);
    if (rows === null) return;
    return [rows, count(stat.total_tokens), dollarsOrNull(stat.cost_est_usd)];
  };
  const today = point(value.today), yesterday = point(value.yesterday);
  if (!today || !yesterday) return;
  const current = Number(value.cutoff.slice(0, 2));
  const hours: Comparison['hours'] = [];
  for (const [hour, item] of value.hours.entries()) {
    const state = hour < current ? 'past' : hour === current ? 'current' : 'future';
    if (!object(item) || item.hour !== hour || item.state !== state) return;
    const left = item.today === null ? null : point(item.today), right = item.yesterday === null ? null : point(item.yesterday);
    if (left === undefined || right === undefined || (state === 'future' && (left || right))) return;
    hours.push([state, left, right]);
  }
  return { at, cutoff: value.cutoff, today, yesterday, hours };
}

function latestSamples(source: unknown): Sample[] {
  if (!Array.isArray(source)) return [];
  const result: Sample[] = [];
  for (const sample of source.slice(-16)) {
    if (!object(sample)) continue;
    const at = count(sample.at_ms);
    const output = count(sample.output_tokens);
    const status = sample.attribution;
    if (at === null || at > 8.64e15 || !output || !positive(sample.decode_ms) || !positive(sample.speed_tps) ||
        (status !== 'matched' && status !== 'ambiguous' && status !== 'unmatched')) continue;
    result.push({ model: status === 'matched' ? label(sample.model) : null, at, output,
      decode: sample.decode_ms, request: positive(sample.request_ms) && sample.request_ms >= sample.decode_ms ? sample.request_ms : null,
      speed: sample.speed_tps, attribution: status });
  }
  return result;
}

function pack(value: Fields, name: string | null, trend = false): Cell[] {
  if (count(value.rows) === null) throw new TypeError();
  const counts = numeric.map((key, index) => {
    const amount = value[key];
    if (amount == null || (trend && index >= 4 && index <= 10)) return null;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || (index < 11 && count(amount) === null)) throw new TypeError();
    return amount;
  });
  if (trend) return [name, ...counts.slice(0, 4), ...counts.slice(11)];
  return [name, ...counts];
}

// Append only measured rows, keeping the original seven model columns and record identity offsets intact.
function withTiming(cells: Cell[], performance: unknown) {
  const stats = timing(performance);
  if (stats) cells.push(stats.samples, stats.average, stats.peak, stats.output, stats.decode, stats.request, stats.requestSamples,
    stats.thinking, stats.thinkingSamples, stats.averageRequest);
  return cells;
}

function withProjectName(cells: Cell[], row: Fields) {
  const name = projectName(row.project_name);
  if (name) cells.push(name);
  return cells;
}

function groupedCells(row: Fields, key: keyof typeof groups) {
  const raw = row[groups[key]];
  const name = key === 'agents' ? label(raw) : identity(raw ?? null);
  const cells = withTiming(pack(row, name), row.performance);
  return key === 'projects' ? withProjectName(cells, row) : cells;
}

function recordCells(row: Fields) {
  const id = count(row.id);
  const stamp = count(row.ts);
  if (id === null || stamp === null || stamp > 8.64e15) throw new TypeError();
  return withProjectName(withTiming([...pack(row, identity(row.model ?? null)), id, stamp, identity(row.turn_id ?? null),
    identity(row.session_id ?? null), label(row.agent_name), identity(row.project_id ?? null)], row.performance), row);
}

function packRanking(data: Fields, inspect?: Inspect): string | undefined {
  const { group, sort, direction, has_more: more, snapshot: raw, items, totals } = data;
  const offset = count(data.offset), limit = count(data.limit), total = count(data.total);
  if (typeof group !== 'string' || !rankGroups.includes(group as RankGroup) || typeof sort !== 'string' ||
      !Object.prototype.hasOwnProperty.call(rankSorts, sort) ||
      (direction !== 'asc' && direction !== 'desc') || offset === null || !limit || limit > 50 || total === null ||
      !object(raw) || !object(totals) || !Array.isArray(items) || items.length !== Math.min(limit, Math.max(0, total - offset)) ||
      more !== (offset + items.length < total)) return;
  const since = count(raw.since_ms), until = count(raw.until_ms), max = count(raw.max_id), messages = count(raw.max_message_id);
  if (since === null || until === null || until <= since || until > 8.64e15 || max === null ||
      (raw.max_message_id !== undefined && messages === null)) return;
  const snapshot: RankSnapshot = { since_ms: since, until_ms: until, max_id: max };
  if (raw.sampled_at_ms !== undefined) {
    const sampled = count(raw.sampled_at_ms);
    if (sampled === null || sampled > 8.64e15 || sampled !== data.sampled_at_ms) return;
    snapshot.sampled_at_ms = sampled;
  } else if (inspect?.rankSnapshot?.sampled_at_ms !== undefined) return;
  if (messages !== null) snapshot.max_message_id = messages;
  if (inspect) {
    const args = insightArgs(inspect);
    if (args.group !== group || args.sort !== sort || args.direction !== direction || args.limit !== limit || args.offset !== offset ||
        // A refresh may re-observe the same data. Only the window and both row limits define membership.
        (inspect.rankSnapshot && (['since_ms', 'until_ms', 'max_id', 'max_message_id'] as const)
          .some(key => snapshot[key] !== inspect.rankSnapshot?.[key])) ||
        (inspect.rankSnapshot?.max_message_id !== undefined && messages === null)) return;
  }
  const rank: Ranked = { group: group as RankGroup, sort: sort as RankSort, direction, limit, offset, total, snapshot, shares: [], items: [] };
  const key = rank.group === 'cost' ? 'models' : rank.group;
  for (const [index, row] of items.entries()) {
    if (!object(row) || row.position !== offset + index + 1 || (row.share !== null &&
        (typeof row.share !== 'number' || !Number.isFinite(row.share) || row.share < 0 || row.share > 1 || !hasShare(rank.sort)))) return;
    if (!Object.prototype.hasOwnProperty.call(row, key === 'records' ? 'model' : groups[key])) return;
    rank.shares.push(row.share);
    const cells = key === 'records' ? recordCells(row) : groupedCells(row, key);
    if (key !== 'records' && key !== 'models') cells[0] = identity(row[groups[key]]);
    if ((inspect?.agentExact || inspect?.sessionExact) && (key === 'records' || key === 'sessions') && row.session_id !== (inspect.agentExact || inspect.sessionExact)) return;
    if (inspect?.turnExact && key==='records' && row.turn_id !== inspect.turnExact) return;
    rank.items.push(cells);
  }
  return JSON.stringify({ rank, overview: [pack(totals, '')], ...reportSelection(data, totals, raw) });
}

export function packInsights(data: Fields, inspect?: Inspect): string | undefined {
  try {
    if (data.group !== undefined || inspect?.rankGroup) return packRanking(data, inspect);
    const rows = (key: string, limit: number): Fields[] => {
      const values = data[key];
      if (!Array.isArray(values) || values.length > limit || !values.every(object)) throw new TypeError();
      return values;
    };
    const cursor = data.next_cursor;
    if (cursor != null && (!Array.isArray(cursor) || cursor.length !== 2 || cursor.some(value => count(value) === null))) return;
    if (!object(data.all_projects)) return;
    const selection = reportSelection(data, data.all_projects);
    const perTurnAvgCost = optionalAmount(data.per_turn_avg_cost_usd);
    const costPerRequest = optionalAmount(data.cost_per_request_usd);
    const costPerMillion = optionalAmount(data.cost_per_million_tokens_usd);
    if (perTurnAvgCost !== undefined) selection.perTurnAvgCost = perTurnAvgCost;
    if (costPerRequest !== undefined) selection.costPerRequest = costPerRequest;
    if (costPerMillion !== undefined) selection.costPerMillion = costPerMillion;
    const packed: Packed = { ...selection, overview: [pack(data.all_projects, '')], records: [], days: [], hours: [],
      models: [], sessions: [], projects: [], agents: [], next: cursor ? cursor as Cursor : null,
      truncated: Array.isArray(data.truncated) ? Object.keys(groups).filter(key => (data.truncated as unknown[]).includes(key)) : [] };
    const perf = data.performance;
    packed.percentiles = distributions(perf);
    packed.comparison = comparisonData(data.comparison);
    packed.breakdown = costBreakdown(data.cost_breakdown, Number(data.all_projects.rows));
    const aggregate = timing(perf);
    if (object(perf) && aggregate && Array.isArray(perf.history) && perf.history.length &&
        perf.history.length <= Math.min(32, aggregate.samples) && perf.history.every(positive)) {
      packed.performance = { ...aggregate, history: perf.history, attributed: count(perf.attributed_samples),
        ambiguous: count(perf.ambiguous_samples), unmatched: count(perf.unmatched_samples),
        latestCount: count(perf.latest_turn_samples), latest: latestSamples(perf.latest_turn) };
    }
    for (const key of Object.keys(groups) as Array<keyof typeof groups>) {
      packed[key] = rows(key, 20).map(row => groupedCells(row, key));
    }
    packed.records = rows('records', 50).map(recordCells);
    const expectedSession = inspect?.agentExact || inspect?.sessionExact;
    if (expectedSession && (packed.sessions.some(row => row[0] !== expectedSession) ||
        packed.records.some(row => row[17] !== expectedSession))) return;
    if (inspect?.turnExact && packed.records.some(row=>row[16]!==inspect.turnExact)) return;
    const first = count(data.since_ms), end = count(data.until_ms);
    if (first !== null && end !== null && end > first && end <= 8.64e15) {
      packed.firstDay = dateLabel(first).slice(0, 10);
      packed.lastDay = dateLabel(end - 1).slice(0, 10);
    }
    packed.days = rows('days', MAX_REPORT_DAYS).map(row => {
      if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || new Date(row.day).toISOString().slice(0, 10) !== row.day) throw new TypeError();
      return pack(row, row.day, true);
    });
    packed.hours = rows('hours', 24).map(row => {
      if (count(row.hour) === null || Number(row.hour) > 23) throw new TypeError();
      return pack(row, `${String(row.hour).padStart(2, '0')}:00`, true);
    });
    if (packed.unit === 'hour' && Array.isArray(data.hourly)) {
      let previous = -1;
      packed.hourly = rows('hourly', 50).map(row => {
        const bucket = count(row.bucket_ms), hour = count(row.hour);
        if (bucket === null || bucket <= previous || bucket > 8.64e15 || bucket >= packed.until! || bucket + 3600000 <= packed.since! ||
            hour === null || hour > 23 || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
            new Date(row.day).toISOString().slice(0, 10) !== row.day) throw new TypeError();
        previous = bucket;
        return [...pack(row, `${row.day} ${String(hour).padStart(2, '0')}:00`, true), bucket];
      });
    }
    return JSON.stringify(packed);
  } catch { return; }
}

function unpack(cells: Cell[], tab: Tab): Row {
  const name = cells[0] as string | null;
  const trend = tab === 'days' || tab === 'hours';
  const number = (index: number) => typeof cells[index] === 'number' ? cells[index] as number : null;
  const row: Row = { label: name ?? '—', requests: number(1)!, total: number(2), input: number(3), output: number(4),
    cacheRead: trend ? null : number(5), cacheWrite: trend ? null : number(6), reasoning: trend ? null : number(7),
    turns: trend ? null : number(8), sessions: trend ? null : number(9), firstAt: trend ? null : number(10),
    lastAt: trend ? null : number(11), costUsd: number(trend ? 5 : 12), costEstUsd: number(trend ? 6 : 13) };
  if (trend && number(7) !== null) row.startMs = number(7)!;
  if (tab === 'records') Object.assign(row, { modelId: name, id: cells[14], completedAt: cells[15],
    turnId: cells[16], sessionId: cells[17], agentName: cells[18], projectId: cells[19] ?? null });
  if (tab === 'models' || tab === 'cost') row.modelId = name;
  const at = tab === 'records' ? 20 : 14;
  const timed = number(at) !== null;
  if (timed) Object.assign(row, { samples: number(at), avgTps: number(at + 1), peakTps: number(at + 2),
    ratedOutput: number(at + 3), decodeMs: number(at + 4), requestMs: number(at + 5), requestSamples: number(at + 6),
    thinkingDurationMs: number(at + 7), thinkingSamples: number(at + 8), averageRequestMs: number(at + 9) });
  if (tab === 'sessions') row.sessionId = name;
  if (tab === 'projects') row.projectId = name;
  if (tab === 'agents') row.agentName = name;
  if (tab === 'projects' || tab === 'records') {
    const base = at + (timed ? 10 : 0);
    const extra = cells.length === base + 1 ? cells[base] : undefined;
    const name = projectName(extra);
    if (name) row.projectName = name;
  }
  return row;
}

function value(row: Row, metric: Metric) {
  if (metric === 'speed') return row.avgTps ?? null;
  if (metric === 'decode') return row.decodeMs ?? null;
  if (metric === 'request') return row.requestMs ?? null;
  if (metric === 'avg_request') return row.averageRequestMs ?? null;
  if (metric === 'thinking') return row.thinkingDurationMs ?? null;
  if (metric === 'samples') return row.samples ?? null;
  if (metric === 'measured_output') return row.ratedOutput ?? null;
  return metric === 'calls' ? row.requests : metric === 'cost' ? row.costEstUsd : row.total;
}

function seconds(milliseconds?: number | null) {
  return milliseconds == null ? '—' : milliseconds < 1000 ? `${Number(milliseconds.toFixed(2))} ms` : `${(milliseconds / 1000).toFixed(2)} s`;
}

function dateLabel(value: number | null | undefined) {
  if (value == null || value > 8.64e15) return '—';
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localStamp(ms: number) {
  const date = new Date(ms);
  const seconds = String(date.getSeconds()).padStart(2, '0');
  const fraction = date.getMilliseconds() ? `.${String(date.getMilliseconds()).padStart(3, '0')}` : '';
  return `${dateLabel(ms)}:${seconds}${fraction}`;
}

function chart(rows: Row[], metric: Metric, title: string, calendar: boolean, costFactor: number) {
  const amounts = rows.map(row => value(row, metric));
  const scale = zuChartNiceScale(Math.max(0, ...amounts.map(amount => amount ?? 0)), metric, 5);
  if (!scale.max) return;
  const step = 264 / rows.length;
  const parts: string[] = [];
  const peak = scale.max;
  for (const tick of scale.ticks) {
    const position = 74 - 70 * tick / peak;
    parts.push(`<path d="M4 ${position}h264" fill="none" stroke="#94969f" stroke-opacity=".2"/>`);
  }
  const bars: string[] = [];
  amounts.forEach((amount, index) => {
    if (amount === null) return;
    const height = 70 * amount / peak;
    if (rows.length > 60) bars.push(`M${(4 + (index + .5) * step).toFixed(2)} 74V${(74 - height).toFixed(2)}`);
    else parts.push(`<rect x="${(4 + index * step).toFixed(2)}" y="${(74 - height).toFixed(2)}" width="${(step * .85).toFixed(2)}" height="${height.toFixed(2)}" fill="#458ee8"/>`);
  });
  if (bars.length) parts.push(`<path d="${bars.join('')}" fill="none" stroke="#458ee8" stroke-width="${(step * .85).toFixed(2)}"/>`);
  let height = 80;
  if (calendar && rows.length <= 60) {
    const dates = rows.map(row => Date.parse(row.label));
    const start = dates[0] - new Date(dates[0]).getUTCDay() * 86400000;
    const weeks = Math.floor((dates[dates.length - 1] - start) / 604800000) + 1;
    const cell = Math.min(12, 264 / weeks);
    height += Math.ceil(cell * 7) + 4;
    dates.forEach((date, index) => {
      if (amounts[index] === null) return;
      const day = Math.round((date - start) / 86400000);
      const shade = .12 + .88 * (amounts[index] ?? 0) / peak;
      parts.push(`<rect x="${4 + Math.floor(day / 7) * cell}" y="${80 + day % 7 * cell}" width="${cell - 1}" height="${cell - 1}" rx="1" fill="#13ae92" fill-opacity="${shade.toFixed(2)}"/>`);
    });
  }
  return Box({ direction: 'row', scrollX: true, children: Svg({ key: 'usage-trend', width: 272, height,
    alt: `${title} · ${rows[0].label} – ${rows[rows.length - 1].label} · 0 – ${Number((peak * (metric === 'cost' ? costFactor : 1)).toFixed(8))}`,
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="272" height="${height}" viewBox="0 0 272 ${height}">${parts.join('')}</svg>` }) });
}

function encodedSize(value: string) {
  return encodeURIComponent(value).replace(/%../g, 'x').length;
}

function exportText(rows: Row[], tab: Tab, format: Inspect['format'], costs: boolean, at: number, inspect: Inspect, selection: Selection) {
  rows = rows.map(row => {
    if (tab === 'projects') return { ...row, name: row.projectName ?? null, projectId: row.projectId ?? null, projectName: row.projectName ?? null };
    if (tab === 'records') return { ...row, projectName: row.projectName ?? null };
    return row;
  });
  const view = tab === 'records' ? 'requests' : tab === 'days' || tab === 'hours' ? 'trend' : tab === 'agents' ? 'models' : tab;
  const columns = zuUdExportColumns(view, { cost: costs }).filter((column: { key: string }) =>
    rows.some(row => Object.prototype.hasOwnProperty.call(row, column.key)));
  if (tab === 'agents' || tab === 'records') columns.unshift({ key: 'agentName', header: 'agent', type: 'text' });
  if (tab === 'records') {
    columns.push({ key: 'projectId', header: 'project_id', type: 'text' });
    columns.push({ key: 'projectName', header: 'project_name', type: 'text' });
    if (!columns.some((column: { key: string }) => column.key === 'id')) columns.push({ key: 'id', header: 'id', type: 'number' });
  }
  if (tab === 'projects' && !columns.some((column: { key: string }) => column.key === 'projectName')) {
    columns.push({ key: 'projectName', header: 'project_name', type: 'text' });
  }
  const measured = { samples: 'speed_samples', avgTps: 'avg_tps',
    peakTps: 'peak_tps', ratedOutput: 'measured_output_tokens', decodeMs: 'decode_ms', requestMs: 'request_ms',
    requestSamples: 'request_samples', thinkingDurationMs: 'thinking_duration_ms', thinkingSamples: 'thinking_samples',
    averageRequestMs: 'average_request_ms' } as const;
  const extra = { position: 'position', input: 'input_tokens', output: 'output_tokens', cacheRead: 'cache_read_tokens', cacheWrite: 'cache_write_tokens',
    reasoning: 'reasoning_tokens', turns: 'turns', sessions: 'sessions', ...measured,
    attributed: 'attributed_samples', ambiguous: 'ambiguous_samples', unmatched: 'unmatched_samples',
    share: 'selected_metric_share', firstAt: 'first_at_ms', lastAt: 'last_at_ms' } as const;
  for (const key of Object.keys(extra) as (keyof typeof extra)[]) {
    const includeMeasurement = key in measured && (rankGroups.includes(tab as RankGroup) || rows.some(row => key in row));
    if (columns.some((column: { key: string }) => column.key === key) || (!includeMeasurement && !rows.some(row => row[key] != null))) continue;
    columns.push({ key, header: extra[key], type: 'number' });
  }
  if (costs) columns.push({ key: 'costUsd', header: 'cost_recorded_usd', type: 'cost' });
  if (costs && view === 'trend') columns.push({ key: 'costEstUsd', header: 'cost_est_usd', type: 'cost' });
  if (tab === 'overview') {
    const summary = rows[0];
    const extra: Record<string, number | null> = {};
    for (const key of measuredFields) {
      const entry = summary?.percentiles?.[key];
      if (!entry) continue;
      for (const part of ['samples', 'p10', 'p50', 'p95'] as const) extra[`${key}_${part}`] = entry[part];
    }
    if (costs && summary?.breakdown) {
      for (const key of costFields) extra[`cost_est_${key}`] = summary.breakdown[key];
      extra.cost_estimated_rows = summary.breakdown.estimated_rows;
      extra.cost_recorded_rows = summary.breakdown.recorded_rows;
    }
    for (const key of Object.keys(extra)) columns.push({ key, header: key, type: key.startsWith('cost_est_') ? 'cost' : 'number' });
    if (summary) rows = [{ ...summary, ...extra }];
  }
  const context: Record<string, number | string> = {};
  if (inspect.sessionExact) context.session_exact = inspect.sessionExact;
  if (inspect.agentExact) context.agent_exact = inspect.agentExact;
  if (inspect.mainOnly) context.main_only = 1;
  if (inspect.turnExact) context.turn_exact = inspect.turnExact;
  if (inspect.projectId) context.project_exact = inspect.projectId;
  if (costs && selection.coverage && (tab === 'overview' || tab === 'cost')) {
    for (const key of coverageKeys) context[`cost_coverage_${key}`] = selection.coverage[key];
  }
  if (selection.sampled !== undefined) context.sampled_at_ms = selection.sampled;
  if (selection.since !== undefined && selection.until !== undefined) {
    context.since_ms = selection.since;
    context.until_ms = selection.until;
  }
  for (const [key, value] of Object.entries(context)) columns.push({ key, header: key, type: typeof value === 'string' ? 'text' : 'number' });
  if (Object.keys(context).length) rows = rows.map(row => ({ ...row, ...context }));
  const serialize = format === 'csv' ? zuUdExportCsv : zuUdExportJson;
  const output = serialize(rows, columns, { asOfMs: selection.sampled ?? at, exportedAtMs: at, scopeKey: inspect.range, view: tab }).text;
  // Keep a normal ten-row page in one copy block when indentation alone would split it.
  return format === 'json' && output.length > 9000 ? JSON.stringify(JSON.parse(output)) : output;
}

function calendarGrid(rows: Row[], first: string, last: string, metric: Metric, inspect: Inspect, english: boolean,
  amount: (row: Row) => string, change: (patch: Partial<Inspect>) => Promise<void> | undefined,
  filter: (patch: Partial<Inspect>) => Promise<void> | undefined): RenderTree {
  const local = (zh: string, en: string) => english ? en : zh;
  const min = first.slice(0, 7), max = last.slice(0, 7);
  const month = inspect.calendarMonth && inspect.calendarMonth >= min && inspect.calendarMonth <= max ? inspect.calendarMonth : max;
  const start = new Date(`${month}-01T00:00:00Z`);
  const shift = (n: number) => {
    const date = new Date(start);
    date.setUTCMonth(date.getUTCMonth() + n);
    return date.toISOString().slice(0, 7);
  };
  const days = new Date(Date.parse(`${shift(1)}-01`) - 86400000).getUTCDate();
  const blank = (start.getUTCDay() + 6) % 7;
  const index = new Map(rows.map(row => [row.label, row]));
  const peak = Math.max(0, ...rows.map(row => value(row, metric) ?? 0));
  const selected = inspect.calendarDay && index.get(inspect.calendarDay);
  const control = (n: number) => Button({ key: n < 0 ? 'month-prev' : 'month-next', size: 'sm',
    label: n < 0 ? local('上月', 'Previous') : local('下月', 'Next'), disabled: n < 0 ? month <= min : month >= max,
    onPress: async () => { await change({ calendarMonth: shift(n), calendarDay: '' }); } });
  const cell = (day: number) => {
    if (day <= 0 || day > days) return Box({ width: '13%' });
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const row = index.get(date);
    const score = row ? value(row, metric) : null;
    const color = !row ? undefined : score === null ? '#a18a66' : !score ? '#7c899c' :
      (['#8fd5cc', '#54bcad', '#279d90', '#12776e'] as const)[Math.min(3, Math.floor(4 * score / peak))];
    return Box({ key: `heat-${date}`, width: '13%', radius: 'sm', align: 'center', background: color,
      children: Button({ key: `day-${date}`, size: 'sm', label: String(day), variant: date === inspect.calendarDay ? 'default' : 'plain',
        disabled: !row, onPress: async () => { await change({ calendarDay: date }); } }) });
  };
  return Box({ key: 'calendar-heatmap', direction: 'column', gap: '1', children: [
    Box({ direction: 'row', gap: '2', align: 'center', children: [control(-1),
      Text({ weight: 'semibold', children: `${month} · ${local(...metrics[metric])}` }), control(1)] }),
    Box({ direction: 'row', scrollX: true, children: Box({ direction: 'column', gap: '1', children: [
      Box({ direction: 'row', gap: '1', children: (english ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] : Array.from('一二三四五六日'))
        .map(day => Box({ width: '13%', align: 'center', children: Text({ size: 'xs', children: day }) })) }),
      ...Array.from({ length: Math.ceil((blank + days) / 7) }, (_, week) => Box({ direction: 'row', gap: '1',
        children: Array.from({ length: 7 }, (_, column) => cell(week * 7 + column - blank + 1)) })),
    ] }) }),
    Text({ size: 'xs', tone: 'secondary', children: local('颜色越深数值越高。灰色为 0，棕色为缺测，空白为无记录或范围外。',
      'Darker cells mean higher values. Grey is zero, brown is unknown, blank is missing or out of range.') }),
    selected && selected.label.startsWith(month) && [Text({ size: 'sm', children: `${selected.label} · ${amount(selected)} · ${selected.requests} ${local('条记录', 'records')}` }),
      Button({ key: 'calendar-hours', size: 'sm', label: local('筛选当天分时', 'Filter by day'), onPress: async () => {
        await filter({ startDate: selected.label, endDate: selected.label, tab: 'hours', trendRank: false });
      } })],
  ] });
}

function comparisonGraph(data: Comparison, field: 0 | 1 | 2, title: string) {
  const amounts = data.hours.map(([, left, right]) => [left?.[field] ?? null, right?.[field] ?? null]);
  const max = Math.max(0, ...amounts.flat().map(item => item ?? 0));
  const scale = zuChartNiceScale(max, field === 0 ? 'calls' : field === 1 ? 'tokens' : 'cost', 4);
  const peak = scale.max || 1;
  const parts: string[] = [];
  for (const [hour, [state]] of data.hours.entries()) {
    const x = 4 + hour * 11;
    if (state !== 'past') parts.push(`<rect x="${x}" y="2" width="11" height="65" fill="${state === 'current' ? '#ed9a45' : '#858c97'}" fill-opacity=".18"/>`);
    amounts[hour].forEach((amount, i) => {
      if (amount === null) return;
      const height = Math.max(1, Math.min(62, 62 * amount / peak));
      parts.push(`<rect x="${x + i * 5}" y="${(66 - height).toFixed(2)}" width="4" height="${height.toFixed(2)}" fill="${i === 0 ? '#477de8' : '#13ae92'}"/>`);
    });
  }
  return Box({ direction: 'row', scrollX: true, children: Svg({ key: 'comparison-chart', width: 272, height: 70, alt: title,
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="272" height="70" viewBox="0 0 272 70">${parts.join('')}</svg>` }) });
}

function rankAmount(row: Row, sort: RankSort, prefs: QueryView['prefs']) {
  const unit = prefs?.unit ?? 'full';
  const fields = { tokens: row.total, calls: row.requests, input: row.input, output: row.output,
    cache_read: row.cacheRead, cache_write: row.cacheWrite, reasoning: row.reasoning, turns: row.turns, sessions: row.sessions };
  switch (sort) {
    case 'cost': return costLabel(row.costEstUsd, prefs);
    case 'actual': return costLabel(row.costUsd, prefs);
    case 'first_ms': return dateLabel(row.firstAt);
    case 'last_ms': return dateLabel(row.lastAt);
    case 'speed': return row.avgTps == null ? '—' : `${row.avgTps.toFixed(1)} token/s`;
    case 'request': return seconds(row.requestMs);
    case 'decode': return seconds(row.decodeMs);
    case 'avg_request': return seconds(row.averageRequestMs);
    case 'thinking': return seconds(row.thinkingDurationMs);
    case 'samples': return String(row.samples ?? '—');
    case 'measured_output': return tokens(row.ratedOutput, unit);
    case 'name': return `${tokens(row.total, unit)} tokens`;
    default: return tokens(fields[sort], unit);
  }
}

export function inspector(view: QueryView, expires: number): RenderTree {
  const { query, edit, prefs, sessionId } = view;
  const inspect: PreviewInspect = visibleInspect(view.inspect ?? initialInspect, prefs?.showCost !== false);
  const english = view.lang === 'en';
  const local = (zh: string, en: string) => english ? en : zh;
  const selected = sessionId === query.sessionId && query.scope === 'insights';
  const datesValid = validDates(inspect);
  const custom = !!(inspect.startDate || inspect.endDate);
  const matching = datesValid && !!sessionId && query.sessionId === sessionId && query.insightKey === JSON.stringify(insightArgs(inspect));
  const data: Packed | undefined = matching && query.insightData ? JSON.parse(query.insightData) : undefined;
  if (data?.percentiles) data.percentiles = distributions(data);
  const status = zuChartVisualState({ data, error: selected && query.error, waiting: selected && query.pending });
  const costs = prefs?.showCost !== false;
  const unit = prefs?.unit ?? 'full';
  const turnRange = inspect.range === 'turn' || inspect.range === 'previous_turn';
  const tab: Tab = turnRange && (inspect.tab === 'days' || inspect.tab === 'hours') ? 'overview' : inspect.tab;
  const allowed = (key: Metric) => key === 'tokens' || key === 'calls' || (key === 'cost' ? costs : rankGroups.includes(tab as RankGroup));
  const metric = tab === 'cost' ? inspect.costMetric ?? 'cost' : allowed(inspect.metric) ? inspect.metric : 'tokens';
  const change = (patch: Partial<PreviewInspect>) => edit?.(current => ({ ...visibleInspect(current, costs), page: 0, format: '', exportLoaded: false, ...patch }));
  const filter = (patch: Partial<Inspect>) => change({ ...patch, cursors: [], rankOffset: 0, rankSnapshot: null, calendarMonth: '', calendarDay: '',
    ...('days' in patch || 'startDate' in patch || 'endDate' in patch ? { trendDaily: undefined } : {}) });
  const controls = (children: BoxProps['children']) => Box({ direction: 'row', wrap: true, align: 'center', gap: '1', children });
  const button = (key: string, label: string, callback: () => Promise<void> | undefined, active = false, disabled = false) =>
    Button({ key, label, size: 'sm', variant: active ? 'default' : 'plain', tone: active ? 'accent' : 'secondary', disabled,
      onPress: async () => { await callback(); } });
  const tabBar = () => controls(visibleTabs.map(key =>
    button(`tab-${key}`, tabLabel(key), () => change({ tab: key }), key === tab, key === 'cost' && !costs)));
  const text = (children: string, warning = false) => Text({ children, tabular: true, size: 'sm', tone: warning ? 'warning' : 'secondary' });
  const ranges = { turn: local('最近一轮', 'Latest turn'), previous_turn: local('上一轮', 'Previous turn'),
    session: local('会话', 'Session'), project: local('项目', 'Project'), all: local('全部项目', 'All projects') };
  const period = custom ? `${inspect.startDate} – ${inspect.endDate}` : `${inspect.days} ${local('天', 'days')}`;
  const hourly = tab === 'days' && !!data?.hourly && !inspect.trendDaily;
  const tabTitle = (key: Tab) => key === 'days' && data?.hourly ? local('范围趋势', 'Range trend') :
    key === 'hours' && custom ? local('结束日分时', 'Last day by hour') : local(...tabs[key]);
  const tabLabel = (key: Tab) => key === 'cost' && !costs ? local('费用（已关闭）', 'Cost (off)') : tabTitle(key);
  const visibleTabs = (Object.keys(tabs) as Tab[]).filter(key => !(turnRange && (key === 'days' || key === 'hours')));
  const stale = view.now >= expires || status !== 'ready';
  const draft = inspect.modelDraft ?? inspect.models ?? [];
  const applied = inspect.models ?? [];
  const modelText = (name: string | null) => {
    const value = displayName(name, english);
    const chars = Array.from(value);
    return chars.length <= 60 ? value : `${chars.slice(0, 28).join('')}…${chars.slice(-28).join('')}`;
  };
  const rank = data?.rank;
  const chooseModel = (name: string | null, key: string) => {
    const picked = draft.includes(name);
    const next = picked ? draft.filter(item => item !== name) : [...draft, name];
    const tooLong = !picked && (next.length > 32 || encodedSize(JSON.stringify({ ...inspect, modelDraft: next })) > 62600 ||
      encodedSize(JSON.stringify({ ...inspect, models: next, modelDraft: next, cursors: [] })) > 62600);
    return button(key, picked ? local('✓ 已选', '✓ Selected') : local('选择模型', 'Select model'),
      () => change({ page: inspect.page, modelDraft: next }), picked, tooLong);
  };
  const selectGroup = (group: RankGroup) => change({ rankGroup: group,
    rankSort: group === 'cost' ? 'cost' : group === 'records' ? 'last_ms' : 'tokens', rankAsc: false,
    rankOffset: 0, rankSnapshot: rank?.snapshot ?? inspect.rankSnapshot ?? null, cursors: [] });
  const selectSort = (patch: Partial<Inspect>) => change({ rankOffset: 0, rankSnapshot: rank?.snapshot ?? inspect.rankSnapshot ?? null, ...patch });
  const projectDrill = (row: Row, index: number, full: boolean) => {
    const projectId = row.projectId;
    if (!validProjectId(projectId) || projectId === inspect.projectId) return;
    return button(`${full ? 'rank-' : ''}drill-${index}`, local('查看此项目的请求', 'View project requests'),
      () => filter({ projectId, tab: 'records', ...(full ? { rankGroup: 'records' as const } : {}) }));
  };
  const sessionDrill = (row: Row, index: number, full: boolean) => {
    const sessionExact = row.sessionId;
    if (inspect.agentExact || inspect.mainOnly || !validSessionExact(sessionExact) || sessionExact === inspect.sessionExact) return;
    return button(`${full ? 'rank-' : ''}drill-${index}`, local('查看此会话的请求', 'View session requests'),
      () => filter({ sessionExact, tab: 'records', ...(full ? { rankGroup: 'records' as const } : {}) }));
  };
  const selectionDetails = (selection: Selection) => [
    selection.sampled !== undefined && text(`${local('采样时间', 'Sampled')} · ${localStamp(selection.sampled)}`),
    selection.since !== undefined && selection.until !== undefined && text(
      `${local('本地时间 · 含起点，不含终点', 'Local time · Start inclusive, end exclusive')} · ${localStamp(selection.since)} – ${localStamp(selection.until)}`),
  ];
  const coverageCard = (coverage: Coverage) => {
    const tiers = { exact: local('精确匹配', 'Exact match'), fuzzy: local('模糊匹配', 'Fuzzy match'),
      default: local('未定价 · 默认费率', 'Unpriced · Default rate'), missing: local('模型或计数缺测', 'Missing model or counts') };
    return Box({ key: 'cost-coverage', direction: 'column', gap: '1', border: true, padding: '2', radius: 'md', children: [
      Text({ size: 'sm', weight: 'semibold', children: local('全筛选范围 · 牌价覆盖', 'Price coverage · Full selection') }),
      text(`${local('已估价', 'Estimated')} ${coverage.estimated_rows}/${coverage.rows} · ${local('已记账', 'Recorded')} ${coverage.recorded_rows}/${coverage.rows}`),
      ...(Object.keys(tiers) as (keyof typeof tiers)[]).map((key, index) => coverage.rows ? Progress({
        key: `cost-tier-${key}`, label: tiers[key], value: coverage[key], max: coverage.rows, tone: colors[index],
        valueText: `${coverage[key]} / ${coverage.rows} · ${(100 * coverage[key] / coverage.rows).toFixed(1)}%`,
      }) : text(`${tiers[key]} · 0 / 0 · —`)),
      text(local('仅精确匹配的牌价计入估价。模糊匹配、默认费率和缺测记录不计入。',
        'Only exact list prices count toward estimates. Fuzzy matches, default rates and missing data are excluded.')),
    ] });
  };
  const measuredNote = text(local('实测仅计明确归属的样本。括号内为该项实测数 / 总样本数。思考时间可能与解码和请求重叠。',
    'Matched samples only. Counts show measurements / samples. Thinking can overlap decode and request time.'));
  const measuredRows = (row: Row) => {
    const speed = (n?: number) => n == null ? '—' : `${n.toFixed(1)} token/s`;
    const coverage = (n?: number | null) => `(${n ?? '—'}/${row.samples ?? '—'})`;
    return [
      text(`${local('加权均速', 'Weighted mean')} ${speed(row.avgTps)} · ${local('峰值', 'Peak')} ${speed(row.peakTps)} · ${row.samples ?? '—'} ${local('个样本', 'samples')}`),
      text(`${local('实测输出', 'Measured output')} ${tokens(row.ratedOutput, unit)} tokens · ${local('解码', 'Decode')} ${seconds(row.decodeMs)}`),
      text(`${local('累计请求耗时', 'Total request time')} ${seconds(row.requestMs)} ${coverage(row.requestSamples)} · ${local('平均请求耗时', 'Mean request time')} ${seconds(row.averageRequestMs)}`),
      text(`${local('思考耗时', 'Thinking time')} ${seconds(row.thinkingDurationMs)} ${coverage(row.thinkingSamples)}`),
    ];
  };
  const rankControls = () => [
    controls(rankGroups.filter(key => costs || key !== 'cost').map(key => button(`rank-${key}`, tabTitle(key),
      () => selectGroup(key), key === inspect.rankGroup))),
    controls([...(Object.keys(rankSorts) as RankSort[]).filter(key => costs || (key !== 'cost' && key !== 'actual'))
      .map(key => button(`rank-sort-${key}`, local(...rankSorts[key]), () => selectSort({ rankSort: key, rankAsc: key === 'name' }),
        key === (inspect.rankSort ?? 'tokens'))),
    button('rank-direction', inspect.rankAsc ? local('升序 ↑', 'Ascending ↑') : local('降序 ↓', 'Descending ↓'),
      () => selectSort({ rankAsc: !inspect.rankAsc }))]),
    text(local('对筛选范围内的全部记录排序，每页 10 项。更改排序或页码后点「查询统计详情」。',
      'Sort all matching records before paging. Query after changing the sort or page. Each page has 10 rows.')),
    controls([button('rank-refresh', local('重新取最新快照', 'Reset snapshot'), () => filter({})),
      text(`${local('待查询页', 'Requested page')} ${1 + Math.floor((inspect.rankOffset ?? 0) / 10)}`)]),
  ];
  const renderRanking = (result: Ranked, summary: Row) => {
    const { items, shares, snapshot, total, offset, limit, group, sort } = result;
    const selectedRows = items.map((cells, index) => {
      const row = unpack(cells, group);
      const labelText = group === 'projects' ? projectLabel(row, english)
        : displayName(cells[0] as string | null, english);
      return { ...row, label: labelText, share: shares[index], position: offset + index + 1 };
    });
    const last = Math.max(0, Math.ceil(total / limit) - 1);
    const page = Math.floor(offset / limit);
    const go = (pageIndex: number) => change({ rankOffset: pageIndex * limit, rankSnapshot: snapshot });
    const file = inspect.format ? exportText(selectedRows, group, inspect.format, costs, expires - 30000, inspect, data!) : '';
    const fraction = ['name', 'first_ms', 'last_ms'].includes(sort) ? 'tokens' : sort;
    const cost = (row: Row) => `${local('记账', 'Recorded')} ${costLabel(row.costUsd, prefs)} · ${local('牌价估算', 'Estimate')} ${costLabel(row.costEstUsd, prefs)}`;
    return [
      text(`${ranges[inspect.range]} · ${dateLabel(snapshot.since_ms).slice(0, 10)} – ${dateLabel(snapshot.until_ms - 1).slice(0, 10)} · ${local('快照', 'Snapshot')} #${snapshot.max_id}`),
      ...selectionDetails(data!),
      group === 'cost' && costs && data?.coverage && coverageCard(data.coverage),
      stale && text(local('上次结果已过期。继续按原快照翻页，或重置快照后查询最新统计。', 'Previous result expired. Keep paging this snapshot or reset it for fresh data.'), true),
      Text({ size: 'sm', weight: 'semibold', children: `${tabTitle(group)} · ${items.length ? `${offset + 1}–${offset + items.length}` : '0'} / ${total} · ${summary.requests} ${local('条记录', 'records')} · ${tokens(summary.total, unit)} tokens` }),
      costs && prefs && text(`${cost(summary)} · ${exchangeLabel(prefs)}`),
      hasShare(sort) && text(`${local('全局占比', 'Global share')} · ${local(...rankSorts[fraction])} · ${local('分母为零或缺测时显示 —', 'Zero or missing denominator shows —')}`),
      items.length > 0 && measuredNote,
      !items.length && text(local('所选范围暂无记录。', 'No records in this range.')),
      ...selectedRows.map((row, index) => Box({ key: `rank-row-${index}`, direction: 'column', border: true, radius: 'md', padding: '2', gap: '1', children: [
        Text({ weight: 'semibold', size: 'sm', children: `#${row.position} · ${row.label}` }),
        text(`${local(...rankSorts[sort])} · ${rankAmount(row, sort, prefs)}${!hasShare(sort) ? '' : ` · ${row.share === null ? '—' : `${(100 * row.share).toFixed(1)}%`}`}`),
        row.share != null && Progress({ label: local('全局占比', 'Global share'), value: 100 * row.share, max: 100, valueText: `${(100 * row.share).toFixed(1)}%`, tone: 'accent' }),
        text(`${tokens(row.total, unit)} tokens · ${row.requests} ${local('条记录', 'records')} · ${local('输入', 'Input')} ${tokens(row.input, unit)} · ${local('输出', 'Output')} ${tokens(row.output, unit)}`),
        group === 'records' && [text(`${dateLabel(row.completedAt)} · #${row.id} · ${row.agentName ?? '—'}`),
          text(`${row.sessionId ?? '—'} · ${row.turnId ?? '—'}${row.projectId || row.projectName ? ` · ${projectLabel(row, english)}` : ''}`)],
        measuredRows(row),
        group === 'projects' && projectDrill(row, index, true),
        group === 'sessions' && sessionDrill(row, index, true),
        costs && (group === 'cost' || group === 'records' || prefs?.density === 'detail') && text(cost(row)),
        (group === 'models' || group === 'cost' || group === 'records') && chooseModel(row.modelId ?? null, `rank-model-${index}`),
      ] })),
      controls([button('rank-first', local('首页', 'First'), () => go(0), false, page === 0),
        button('rank-prev', local('上一页', 'Previous'), () => go(page - 1), false, page === 0), text(`${page + 1} / ${last + 1}`),
        button('rank-next', local('下一页', 'Next'), () => go(page + 1), false, page >= last),
        button('rank-last', local('末页', 'Last'), () => go(last), false, page >= last)]),
      last > 1 && Input({ key: 'rank-page', label: local('跳至页码', 'Go to page'), value: String(page + 1), onSubmit: async input => {
        if (/^[1-9]\d{0,15}$/.test(input) && Number(input) <= last + 1) await go(Number(input) - 1);
      } }),
      selectedRows.length > 0 && controls((['csv', 'json'] as const).map(format => button(`export-${format}`,
        `${local('导出本页', 'Export page')} ${format.toUpperCase()}`, () => change({ format: inspect.format === format ? '' : format }), format === inspect.format))),
      file && encodedSize(JSON.stringify(file)) >= 100000 && text(local('导出内容较长，请缩小范围。', 'Export too large. Narrow the selection.'), true),
      file && encodedSize(JSON.stringify(file)) < 100000 && [costs && text(local('导出金额均以美元 (USD) 计。', 'All exported amounts are in USD.')),
        ...Array.from({ length: Math.ceil(file.length / 9000) }, (_, index) => Code({ key: `export-data-${index}`,
          source: file.slice(index * 9000, (index + 1) * 9000), language: inspect.format, wrap: true }))],
      text(local('批量导出仅在原仓本地执行', 'For bulk export, run in the source repository only')),
      Code({ key: 'bulk-export-help', source: 'python -B scripts/export_minimax.py --help', wrap: true }),
    ];
  };
  const distributionsCard = (values?: Percentiles) => {
    const titles = { speed_tps: local('解码速度', 'Decode speed'), decode_ms: local('解码时长', 'Decode time'), request_ms: local('请求耗时', 'Request time') };
    return Box({ key: 'range-percentiles', direction: 'column', gap: '1', border: true, padding: '2', radius: 'md', children: [
      Text({ weight: 'semibold', size: 'sm', children: local('全筛选范围 · 实测分位数', 'Measured percentiles · Full selection') }),
      ...measuredFields.map(key => {
        const dist = values?.[key];
        const format = (n: number | null) => n === null ? '—' : key === 'speed_tps' ? `${n.toFixed(1)} token/s` : seconds(n);
        const row = !dist || !dist.samples ? local('无有效样本 · P50 — · P95 —', 'No usable samples · P50 — · P95 —') :
          `${dist.samples < 5 ? local('样本不足 · ', 'Too few samples · ') : ''}P10 ${format(dist.p10)} · P50 ${format(dist.p50)} · P95 ${format(dist.p95)}`;
        return Box({ key: `percentile-${key}`, direction: 'column', gap: '1', children: [
          text(`${titles[key]} · ${dist?.samples ?? '—'} ${local('个样本', 'samples')}`), text(row),
        ] });
      }),
      text(local('各项按实测样本数计算。P50 至少需要 5 条，P10 和 P95 至少需要 20 条。未提供首字耗时（TTFT）。',
        'Each metric needs 5 measurements for P50 and 20 for P10 and P95. Time to first token (TTFT) is unavailable.')),
    ] });
  };
  const breakdownCard = (data: Breakdown, total: Row) => {
    const titles = { input_usd: local('输入', 'Input'), output_usd: local('输出', 'Output'),
      cache_read_usd: local('缓存读', 'Cache read'), cache_write_usd: local('缓存写', 'Cache write') };
    return Box({ key: 'cost-breakdown', direction: 'column', border: true, radius: 'md', padding: '2', gap: '1', children: [
      Text({ size: 'sm', weight: 'semibold', children: local('全筛选范围 · 牌价估算分项', 'List-price breakdown · Full selection') }),
      text(`${local('记账', 'Recorded')} ${costLabel(total.costUsd, prefs)} (${data.recorded_rows}/${total.requests}) · ${local('牌价估算', 'Estimate')} ${costLabel(total.costEstUsd, prefs)} (${data.estimated_rows}/${total.requests})`),
      ...costFields.map(key => text(`${titles[key]} · ${costLabel(data[key], prefs)}`)),
      text(local('括号内为覆盖记录数。缺少计数或单价时显示 —。', 'Counts show records with data. Missing counts or prices show —.')),
    ] });
  };
  const comparisonCard = (comparison: Comparison | null) => {
    if (!comparison) return text(local('日期范围不含今天，无法对比昨日同一时刻。', 'Include today to compare with yesterday at the same time.'));
    const hourly = !!inspect.comparisonHours;
    const key = inspect.comparisonMetric === 'calls' ? 'calls' : costs && inspect.comparisonMetric === 'cost' ? 'cost' : 'tokens';
    const field = key === 'calls' ? 0 : key === 'cost' ? 2 : 1;
    const format = (value: number) => field === 2 ? costLabel(value, prefs) : `${tokens(value, unit)}${field === 1 ? ' tokens' : local(' 次', ' calls')}`;
    const point = (raw: Point | null) => {
      if (!raw || !raw[0]) return local('无记录', 'No records');
      const value = raw[field];
      return value === null ? local('缺测', 'Unknown') : format(value);
    };
    const date = dateLabel(comparison.at).slice(0, 10);
    const sameDay = date === dateLabel(view.now).slice(0, 10);
    const left = sameDay ? local('今日', 'Today') : local('当日', 'That day');
    const right = sameDay ? local('昨日', 'Yesterday') : local('前日', 'Previous day');
    const title = `${left} / ${right} · ${local('本地时间截至', 'Local time through')} ${date} ${comparison.cutoff}`;
    const first = comparison.today[field], second = comparison.yesterday[field];
    const delta = !comparison.today[0] || !comparison.yesterday[0] || first === null || second === null ? null : first - second;
    const gap = delta === null ? '—' : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${format(Math.abs(delta))}`;
    return Box({ key: 'comparison', direction: 'column', border: true, radius: 'md', padding: '2', gap: '1', children: [
      Text({ size: 'sm', weight: 'semibold', children: title }),
      controls([button('compare-day', local('按日', 'Daily'), () => change({ comparisonHours: false }), !hourly),
        button('compare-hour', local('按小时', 'Hourly'), () => change({ comparisonHours: true }), hourly),
        ...(['tokens', 'calls', 'cost'] as const).filter(metric => costs || metric !== 'cost').map(metric =>
          button(`compare-${metric}`, local(...metrics[metric]), () => change({ comparisonMetric: metric }), key === metric))]),
      text(`${left} ${point(comparison.today)} · ${right} ${point(comparison.yesterday)} · ${local('差值', 'Difference')} ${gap}`),
      hourly && [comparisonGraph(comparison, field, `${title} · ${local(...metrics[key])}`),
        text(`${local('蓝色', 'Blue')} ${left} · ${local('绿色', 'Green')} ${right} · 00–23 ${local('时', 'hours')}`),
        ...comparison.hours.map(([state, today, yesterday], hour) => {
          const label = `${String(hour).padStart(2, '0')}:00`;
          const stage = state === 'current' ? local('进行中', 'In progress') : local('已结束', 'Complete');
          return Text({ key: `comparison-hour-${hour}`, size: 'sm', tabular: true,
            tone: state === 'current' ? 'warning' : state === 'future' ? 'tertiary' : 'secondary',
            children: state === 'future' ? `${label} · ${local('未来时段', 'Future')}` : `${label} · ${stage} · ${left} ${point(today)} · ${right} ${point(yesterday)}` });
        })],
    ] });
  };
  const body = (): BoxProps['children'] => {
    if (tab === 'cost' && !costs) return [tabBar(), Box({ key: 'cost-off-notice', direction: 'column', gap: '1', children: [
      Text({ size: 'sm', weight: 'semibold', children: local('费用显示已关闭', 'Cost display is off') }),
      text(local('可在状态条设置中开启「显示与导出费用」后再查看分项费用。',
        'Turn on "Show and export costs" in Status bar settings → General to view cost breakdowns.')),
    ] })];
    if (!data) return [...(selected ? [tabBar()] : []),
      text(local('选好范围后点查询。可搜索项目名、模型、代理、会话、轮次与项目标识。', 'Choose a range and query. Search covers project names, models, agents, sessions, turns and project IDs.'))];
    if (data.rank) return renderRanking(data.rank, unpack(data.overview[0], 'overview'));
    const source = tab === 'cost' ? 'models' : tab;
    const trend = tab === 'days' || tab === 'hours';
    const ranking = source in groups;
    const byTime = tab === 'records' && inspect.byTime !== false;
    // One-day ranges keep the daily total next to the hourly chart. An explicit
    // hourly selection expands the table and export to individual buckets.
    const summaryDay = hourly && inspect.trendDaily === undefined && data.since !== undefined && data.until !== undefined &&
      dateLabel(data.since).slice(0, 10) === dateLabel(data.until - 1).slice(0, 10);
    const chartRows = (hourly ? data.hourly! : data[source]).map(cells => unpack(cells, tab));
    const rows = summaryDay ? data.days.map(cells => unpack(cells, 'days')) : chartRows;
    if (tab === 'sessions') for (const row of rows) row.label = displayName(row.sessionId ?? null, english);
    if (tab === 'projects') for (const row of rows) row.label = projectLabel(row, english);
    if (hourly) {
      // DST can repeat a local hour. Retain the supplied absolute order and distinguish both in the UI and exports.
      const labels = chartRows.map(row => row.label);
      for (const row of chartRows) if (labels.indexOf(row.label) !== labels.lastIndexOf(row.label)) {
        row.label += ` · ${new Date(row.startMs!).toISOString().slice(11, 16)} UTC`;
      }
    }
    if (tab === 'models' || tab === 'cost' || tab === 'records') for (const row of rows) row.label = displayName(row.modelId ?? null, english);
    if (trend && !hourly) rows.sort((left, right) => left.label.localeCompare(right.label));
    const calendar = trend ? chartRows.slice() : [];
    if (ranking || tab === 'records' || (trend && inspect.trendRank)) rows.sort((left, right) => {
      if (ranking && inspect.groupOrder === 'name') return left.label.localeCompare(right.label) * (inspect.reverse ? 1 : -1);
      if (byTime) return ((right.completedAt! - left.completedAt!) || (right.id! - left.id!)) * (inspect.reverse ? -1 : 1);
      const recent = ranking && inspect.groupOrder === 'recent';
      const first = recent ? left.lastAt : value(left, metric);
      const second = recent ? right.lastAt : value(right, metric);
      if (first === null) return second === null ? 0 : 1;
      if (second === null) return -1;
      return inspect.reverse ? first - second : second - first;
    });
    const total = rows[0];
    const perf = data.performance;
    if (tab === 'overview' && total) Object.assign(total, { percentiles: data.percentiles, breakdown: costs ? data.breakdown : undefined });
    if (tab === 'overview' && total && perf) Object.assign(total, { samples: perf.samples, avgTps: perf.average, peakTps: perf.peak,
      ratedOutput: perf.output, decodeMs: perf.decode, requestMs: perf.request, requestSamples: perf.requestSamples,
      thinkingDurationMs: perf.thinking, thinkingSamples: perf.thinkingSamples, averageRequestMs: perf.averageRequest,
      attributed: perf.attributed, ambiguous: perf.ambiguous, unmatched: perf.unmatched });
    const dollars = (usd: number | null) => costLabel(usd, prefs);
    const cost = (row: Row) => `${local('记账', 'Recorded')} ${dollars(row.costUsd)} · ${local('牌价估算', 'List estimate')} ${dollars(row.costEstUsd)}`;
    const amount = (row: Row) => rankAmount(row, metric, prefs);
    const details = (row: Row) => `${local('输入', 'In')} ${tokens(row.input, unit)} · ${local('输出', 'Out')} ${tokens(row.output, unit)} · ${local('缓存读', 'Reads')} ${tokens(row.cacheRead, unit)} · ${local('写', 'Writes')} ${tokens(row.cacheWrite, unit)} · ${local('思考', 'Reasoning')} ${tokens(row.reasoning, unit)}`;
    const rate = total && cacheRate({ inputTokens: total.input, cacheReadTokens: total.cacheRead, cacheWriteTokens: total.cacheWrite });
    const pageSize = 10;
    const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
    const page = Math.min(last, inspect.page);
    const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
    const grouped = ranking && (metric === 'tokens' || metric === 'calls') ? zuChartGroup(rows.map(row => ({ ...row, modelId: row.label,
      bucketStartMs: 0, tokensKnown: row.total !== null })), 'model', metric) : null;
    if ((ranking || trend) && !data.truncated.includes(source)) {
      const sum = rows.reduce((acc, row) => acc + (value(row, metric) ?? 0), 0);
      for (const row of rows) {
        const group = grouped?.groups.find((item: { parts: string[] }) => item.parts[0] === row.label);
        const number = value(row, metric);
        if (group) row.share = group.share;
        else if (hasShare(metric) && sum > 0 && number !== null && (metric !== 'cost' || rows.every(item => item.costEstUsd !== null))) row.share = number / sum;
      }
    }
    const peak = Math.max(0, ...rows.map(row => value(row, metric) ?? 0));
    const observed = expires - 30000;
    const canExportLoaded = last > 0 && tab !== 'records';
    const allLoaded = canExportLoaded && inspect.exportLoaded;
    const exported = inspect.format ? exportText(allLoaded ? rows : visible, tab, inspect.format, costs, observed, inspect, data) : '';
    const exportFits = encodedSize(JSON.stringify(exported)) < 100000;
    const avgTokens = total && total.total !== null && total.requests > 0 ? Math.round(total.total / total.requests) : null;
    const reasoningShare = total && total.reasoning !== null && total.output !== null &&
      total.reasoning > 0 && total.output > 0 && total.reasoning <= total.output
      ? `${(100 * total.reasoning / total.output).toFixed(1)}%` : null;
    const costAverages: RenderTree[] = [];
    if (costs) {
      if (data.perTurnAvgCost !== undefined) costAverages.push(Text({ key: 'cost-avg-turn', size: 'sm', tabular: true, tone: 'secondary',
        children: `${local('每轮平均费', 'Avg cost / turn')} ${dollars(data.perTurnAvgCost)} · ${local('按当前牌价估算 · 有价轮均摊', 'Estimate at current prices · priced turns only')}` }));
      if (data.costPerRequest !== undefined) costAverages.push(Text({ key: 'cost-avg-request', size: 'sm', tabular: true, tone: 'secondary',
        children: `${local('每请求均价', 'Avg cost / req')} ${dollars(data.costPerRequest)} · ${local('按当前牌价估算', 'Estimate at current prices')}` }));
      if (data.costPerMillion !== undefined) costAverages.push(Text({ key: 'cost-avg-million', size: 'sm', tabular: true, tone: 'secondary',
        children: `${local('每百万 Token 单价', 'Cost / M tokens')} ${dollars(data.costPerMillion)} · ${local('仅精确牌价已计价集合', 'Priced set (exact prices only)')}` }));
    }
    return [
      text(`${ranges[inspect.range]} · ${period} · ${dateLabel(data.sampled ?? observed)}`),
      ...selectionDetails(data),
      costs && (tab === 'cost' || tab === 'overview') && data.coverage && coverageCard(data.coverage),
      costs && prefs && text(exchangeLabel(prefs)),
      stale && text(local('上次结果已过期，请重新查询。', 'Previous result expired. Refresh to update.'), true),
      tabBar(),
      (ranking || tab === 'records') && text(local('预览排序仅对已加载数据生效。完整排行可跨页排序和查看全局占比。', 'Preview sorts loaded rows only. Full rankings sort all results and show global shares.')),
      data.truncated.includes(source) && text(local('此处仅预览前 20 组，请切换至完整排行查看更多。', 'Preview shows the first 20 groups. Open full rankings for more.'), true),
      !rows.length && text(local('所选范围暂无记录。', 'No records in this range.')),
      tab === 'overview' && total && Box({ direction: 'column', gap: '2', children: [
        Text({ size: 'lg', weight: 'semibold', tabular: true, children: `${tokens(total.total, unit)} tokens` }),
        text(`${total.requests} ${local('条记录', 'records')} · ${total.turns ?? '—'} ${local('轮', 'turns')} · ${total.sessions ?? '—'} ${local('会话', 'sessions')}`),
        text(details(total)), costs && text(cost(total)),
        text(`${local('平均 Token/请求', 'Avg tokens / req')} ${avgTokens === null ? '—' : tokens(avgTokens, 'full')}`),
        reasoningShare !== null && text(`${local('思考占比', 'Reasoning share')} ${reasoningShare} · ${local('按上报', 'as reported')}`),
        costAverages.length > 0 && Box({ key: 'cost-averages', direction: 'column', gap: '1', children: costAverages }),
        rate !== null && Progress({ label: local('缓存读取率', 'Cache read'), max: 100, value: rate, valueText: `${rate}%`, tone: 'accent' }),
        text(`${dateLabel(total.firstAt)} – ${dateLabel(total.lastAt)}`),
        data.comparison !== undefined && comparisonCard(data.comparison),
        costs && data.breakdown && breakdownCard(data.breakdown, total),
        distributionsCard(data.percentiles),
        perf ? Box({ key: 'range-performance', direction: 'column', gap: '1', children: [
          Text({ weight: 'semibold', size: 'sm', children: `${local('范围内实测', 'Measured in range')} · ${perf.samples} ${local('个样本', 'samples')}` }),
          text(`${local('加权均速', 'Weighted mean')} ${perf.average.toFixed(1)} · ${local('峰值', 'Peak')} ${perf.peak.toFixed(1)} token/s`),
          text(`${tokens(perf.output, unit)} tokens · ${local('解码', 'Decode')} ${(perf.decode / 1000).toFixed(2)} s`),
          perf.requestSamples != null && text(`${local('请求耗时', 'Request time')} ${seconds(perf.request)} · ${perf.requestSamples}/${perf.samples} ${local('次实测', 'measured')}`),
          perf.averageRequest != null && text(`${local('平均请求耗时', 'Mean request time')} ${seconds(perf.averageRequest)}`),
          perf.thinkingSamples != null && text(`${local('思考耗时', 'Thinking time')} ${seconds(perf.thinking)} · ${perf.thinkingSamples}/${perf.samples} ${local('次实测', 'measured')}`),
          perf.attributed != null && text(`${local('模型已匹配', 'Matched')} ${perf.attributed} · ${local('归属不明', 'Ambiguous')} ${perf.ambiguous ?? '—'} · ${local('未匹配', 'Unmatched')} ${perf.unmatched ?? '—'}`),
          text(`${local('最近实测（旧 → 新）', 'Recent samples (oldest first)')} · ${perf.history.length}`),
          Box({ direction: 'row', scrollX: true, children: Svg({ key: 'range-speed', width: 260, height: 56,
            alt: `${local('历史速度', 'Historical speed')} · ${perf.history.map(rate => rate.toFixed(1)).join(', ')}`.slice(0, 256),
            source: `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="56" viewBox="0 0 260 56">${perf.history.map((rate, index) => {
              const width = 256 / perf.history.length;
              const height = Math.max(1, Math.min(50, 50 * rate / perf.peak));
              return `<rect x="${2 + index * width}" y="${53 - height}" width="${width - 2}" height="${height}" rx="2" fill="${index === perf.history.length - 1 ? '#e78c32' : '#477de8'}"/>`;
            }).join('')}</svg>` }) }),
          text(`${perf.history.slice(-5).map(rate => rate.toFixed(1)).join(' / ')} token/s`),
          perf.latest?.length > 0 && [
            Text({ weight: 'semibold', size: 'sm', children: `${inspect.sessionExact ? local('所选会话 · 最近一轮', 'Selected session · Latest turn') : local('当前会话 · 最近一轮', 'Current session · Latest turn')} · ${perf.latest.length}/${perf.latestCount ?? perf.latest.length}` }),
            ...perf.latest.map((sample, index) => Box({ key: `sample-${index}`, direction: 'column', gap: '1', children: [
              text(`${dateLabel(sample.at)} · ${sample.model ?? (sample.attribution === 'ambiguous' ? local('归属不明', 'Ambiguous') : local('未匹配', 'Unmatched'))} · ${sample.speed.toFixed(1)} token/s`),
              text(`${tokens(sample.output, unit)} tokens · ${local('解码', 'Decode')} ${seconds(sample.decode)} · ${local('请求', 'Request')} ${seconds(sample.request)}`),
            ] })),
          ],
        ] }) : text(local('当前筛选范围没有可用的实测速率。', 'No measured speed samples in this range.')),
      ] }),
      tab !== 'overview' && controls([
        tab === 'records' && button('sort-time', local('时间', 'Time'), () => change({ byTime: true }), byTime),
        trend && button('sort-calendar', local('按时间', 'Chronological'), () => change({ trendRank: false }), !inspect.trendRank),
        (Object.keys(metrics) as Metric[]).filter(allowed).map(key =>
          button(`sort-${key}`, local(...metrics[key]), () => change({ ...(tab === 'cost' ? { costMetric: key } : { metric: key }), groupOrder: 'metric', ...(trend ? { trendRank: true } : {}), ...(tab === 'records' ? { byTime: false } : {}) }),
            !byTime && (!trend || !!inspect.trendRank) && (!ranking || !inspect.groupOrder || inspect.groupOrder === 'metric') && key === metric)),
        ranking && button('sort-name', local('名称', 'Name'), () => change({ groupOrder: 'name', reverse: true }), inspect.groupOrder === 'name'),
        ranking && button('sort-recent', local('最近使用', 'Last used'), () => change({ groupOrder: 'recent', reverse: false }), inspect.groupOrder === 'recent'),
        (!trend || inspect.trendRank) && button('sort-order', inspect.reverse ? local('升序 ↑', 'Ascending ↑') : local('降序 ↓', 'Descending ↓'),
          () => change({ reverse: !inspect.reverse })),
      ]),
      tab === 'days' && data.hourly && controls([
        summaryDay && text(local('图表按小时，列表和导出为全天合计。点「按小时」展开分时记录。',
          'Hourly chart with a full-day table and export. Press By hour to expand the records.')),
        button('trend-hourly', local('按小时', 'By hour'), () => change({ trendDaily: false }), hourly && !summaryDay),
        button('trend-daily', local('按日', 'By day'), () => change({ trendDaily: true }), !hourly),
      ]),
      tab === 'days' && !hourly && (calendar.length > 0 || data.firstDay && data.lastDay) && calendarGrid(calendar,
        data.firstDay || inspect.startDate || calendar[0].label, data.lastDay || inspect.endDate || calendar[calendar.length - 1].label,
        metric, inspect, english, amount, change, filter),
      tab === 'hours' && custom && text(`${inspect.endDate} · ${local('本地时间', 'Local time')}`),
      trend && calendar.length > 0 && [chart(calendar, metric, hourly ? local('按小时', 'By hour') : tabTitle(tab), tab === 'days' && !hourly, prefs?.currency === 'CNY' ? prefs.exchangeRate ?? 1 : 1),
        text(`${calendar[0].label} – ${calendar[calendar.length - 1].label} · ${local('仅显示有记录的时段，图表始终按时间排列。', 'Recorded intervals only. Chart stays chronological.')}`)],
      tab === 'cost' && costs && data.breakdown && breakdownCard(data.breakdown, unpack(data.overview[0], 'overview')),
      tab === 'cost' && text(local('按模型展示记账金额与牌价估算。缺少价格或计数时显示 —。', 'Recorded and list-price estimates by model. Missing prices or counts show —.')),
      (ranking || tab === 'records') && rows.length > 0 && measuredNote,
      tab !== 'overview' && visible.map((row, index) => {
        const ratio = row.share != null ? ` · ${(100 * row.share).toFixed(1)}%` : '';
        const bar = value(row, metric);
        const color = colors[zuChartColor(source, row.label)];
        return Box({ key: `datum-${index}`, direction: 'column', border: true, radius: 'md', padding: '2', gap: '1', children: [
          peak > 0 && bar !== null ? Progress({ label: row.label, max: peak, value: bar, valueText: `${amount(row)}${ratio}`, tone: color })
            : text(`${row.label} · ${amount(row)}`),
          text(`${tokens(row.total, unit)} tokens · ${row.requests} ${local('条记录', 'records')}`),
          (ranking || tab === 'records') && measuredRows(row),
          tab === 'records' && text(`${dateLabel(row.completedAt)} · ${row.agentName ?? '—'} · #${row.id}`),
          ranking && row.lastAt !== null && text(`${local('最近使用', 'Last used')} · ${dateLabel(row.lastAt)}`),
          trend && text(`${local('输入', 'In')} ${tokens(row.input, unit)} · ${local('输出', 'Out')} ${tokens(row.output, unit)}`),
          tab === 'projects' && text(`${row.sessions ?? '—'} ${local('会话', 'sessions')} · ${row.turns ?? '—'} ${local('轮', 'turns')}`),
          !trend && (tab === 'records' || tab === 'cost' || prefs?.density === 'detail') && text(details(row)),
          costs && (tab === 'cost' || tab === 'records' || prefs?.density === 'detail') && text(cost(row)),
          (tab === 'models' || tab === 'cost') && chooseModel(row.modelId ?? null, `pick-model-${index}`),
          tab === 'projects' && projectDrill(row, index, false),
          tab === 'sessions' && sessionDrill(row, index, false),
          ranking && tab !== 'projects' && tab !== 'sessions' && (tab === 'models' || tab === 'cost' ? !!row.modelId?.trim() : row.label !== '—') && button(`drill-${index}`, local('筛选此项的请求', 'Filter requests'),
            () => filter({ search: row.modelId ?? row.label, tab: 'records' })),
          tab === 'days' && !hourly && button(`daily-${index}`, local('筛选当天分时', 'Filter by day'),
            () => filter({ startDate: row.label, endDate: row.label, tab: 'hours', trendRank: false })),
        ] });
      }),
      last > 0 && controls([button('page-prev', '←', () => change({ page: page - 1 }), false, page === 0),
        text(`${page + 1} / ${last + 1}`), button('page-next', '→', () => change({ page: page + 1 }), false, page === last)]),
      tab === 'records' && [controls([
        button('records-prev', local('上一页', 'Previous'), () => change({ cursors: inspect.cursors.slice(0, -1) }), false, !inspect.cursors.length),
        text(`${inspect.cursors.length + 1}`), button('records-next', local('下一页', 'Next'),
          () => data.next ? change({ cursors: [...inspect.cursors, data.next] }) : undefined, false, !data.next || inspect.cursors.length >= 499),
      ]), text(local('按最新记录分页。排序仅作用于当前页。翻页后点查询加载。', 'Newest records first. Sort applies to this page. Query after changing pages.'))],
      canExportLoaded && controls([button('export-loaded', `${local('导出已加载的全部行', 'Export all loaded rows')} (${rows.length})`,
        () => change({ page, exportLoaded: !allLoaded }), !!allLoaded)]),
      visible.length > 0 && controls((['csv', 'json'] as const).map(format => button(`export-${format}`, `${allLoaded ? local('导出已加载', 'Export loaded') : local('导出本页', 'Export page')} ${format.toUpperCase()}`,
        () => change({ page, format: inspect.format === format ? '' : format, exportLoaded: !!allLoaded }), format === inspect.format))),
      !exportFits && text(local('导出内容较长，请改用本页导出或缩小日期范围。', 'Export too large. Export this page or narrow the date range.'), true),
      exported && exportFits && [text(local('复制下方内容到本地文件。仅包含统计字段。', 'Copy the statistics below to a local file.')),
        costs && text(local('导出金额均以美元 (USD) 计。', 'All exported amounts are in USD.')),
        ...Array.from({ length: Math.ceil(exported.length / 9000) }, (_, index) => Code({ key: `export-data-${index}`,
          source: exported.slice(index * 9000, (index + 1) * 9000), language: inspect.format, wrap: true }))],
    ];
  };
  return Box({ direction: 'column', gap: '2', children: [
    controls((Object.keys(ranges) as Inspect['range'][]).map(range => button(`range-${range}`, ranges[range],
      () => filter({ range }), inspect.range === range))),
    (inspect.range === 'turn' || inspect.range === 'previous_turn') && text(local('按当前会话的记账轮次定位，再应用日期和搜索条件。',
      'Selects a recorded turn in this session, then applies the date and search filters.')),
    controls([1, 7, 30, 90, 365].map(days => button(`days-${days}`, days === 1 ? local('今天', 'Today') : `${days}${local('天', 'd')}`,
      () => filter({ days, startDate: '', endDate: '' }), !custom && inspect.days === days))),
    Input({ key: 'inspect-days', label: local(`最近天数 · 1–${MAX_REPORT_DAYS}`, `Days · 1–${MAX_REPORT_DAYS}`), value: String(inspect.days),
      onSubmit: async value => { if (/^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_REPORT_DAYS) await filter({ days: Number(value), startDate: '', endDate: '' }); } }),
    Input({ key: 'inspect-start', label: local('自定义开始日', 'Custom start date'), placeholder: 'YYYY-MM-DD', value: inspect.startDate ?? '',
      onInput: async value => { await filter({ startDate: value.trim().slice(0, 16) }); } }),
    Input({ key: 'inspect-end', label: local('自定义结束日（含当日）', 'Custom end date (inclusive)'), placeholder: 'YYYY-MM-DD', value: inspect.endDate ?? '',
      onInput: async value => { await filter({ endDate: value.trim().slice(0, 16) }); } }),
    !datesValid && text(local(`请填写两个有效日期，按时间先后顺序，含首尾最多 ${MAX_REPORT_DAYS} 天。`, `Enter two valid dates in order, up to ${MAX_REPORT_DAYS} days inclusive.`), true),
    Input({ key: 'inspect-search', label: local('搜索项目名、模型、会话等', 'Search project names, models, sessions…'), value: inspect.search,
      onInput: async value => { await filter({ search: value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(0, 128) }); } }),
    controls([button('preview-mode', local('总览与预览', 'Overview and preview'), () => filter({ rankGroup: '' }), !inspect.rankGroup),
      button('rank-mode', local('完整排行', 'Full rankings'), () => selectGroup(rankGroups.includes(tab as RankGroup) && (costs || tab !== 'cost') ? tab as RankGroup : 'models'), !!inspect.rankGroup)]),
    inspect.rankGroup && rankControls(),
    (inspect.agentExact || inspect.mainOnly) && controls([
      text(inspect.agentExact ? `${local('精确子会话', 'Exact agent session')} · ${inspect.agentExact}` : local('仅主会话', 'Main session only')),
      button('clear-agent',local('清除任务筛选','Clear task filter'),()=>filter({agentExact:'',mainOnly:false,turnExact:'',task:null}))]),
    inspect.turnExact && controls([text(`${local('精确轮次','Exact turn')} · ${inspect.turnExact}`),
      button('clear-turn',local('查看全部轮次','All turns'),()=>filter({turnExact:''}))]),
    inspect.sessionExact && controls([text(`${local('精确会话筛选', 'Exact session filter')} · ${displayName(inspect.sessionExact, english)}`),
      button('clear-session', local('清除会话筛选并返回会话列表', 'Clear session and return to sessions'),
        () => filter({ sessionExact: '',agentExact:'',mainOnly:false,turnExact:'',task:null, tab: 'sessions', rankGroup: inspect.rankGroup ? 'sessions' : '' }))]),
    inspect.projectId && controls([text(`${local('精确项目筛选', 'Exact project filter')} · ${inspect.projectId}`),
      button('clear-project', local('清除项目筛选并返回项目列表', 'Clear project and return to projects'),
        () => filter({ projectId: '', tab: 'projects', rankGroup: inspect.rankGroup ? 'projects' : '' }))]),
    text(`${local('精确模型筛选', 'Exact model filter')} · ${applied.length ? applied.map(modelText).join(' · ') : local('全部', 'All')}`),
    (draft.length > 0 || applied.length > 0) && [text(`${local('待选模型', 'Selection')} · ${draft.length}/32`),
      controls(draft.map((name, index) => button(`unpick-model-${index}`, `× ${modelText(name)}`, () => change({ modelDraft: draft.filter((_, i) => i !== index) })))),
      controls([button('apply-models', local('应用所选模型', 'Apply selected models'), () => filter({ models: draft, modelDraft: draft }), false, JSON.stringify(applied) === JSON.stringify(draft)),
        button('clear-models', local('清除模型筛选', 'Clear models'), () => filter({ models: [], modelDraft: [] }))])],
    controls([datesValid ? view.button('insights', local('查询统计详情', 'Query statistics')) :
      Button({ key: 'query-insights', size: 'sm', label: local('查询统计详情', 'Query statistics'), disabled: true }),
      button('clear-filter', local('重置', 'Reset'), () => edit?.(() => ({ ...initialInspect })))]),
    (status === 'loading' || status === 'refreshing') && text(local('查询中，关闭面板可取消。', 'Loading. Close to cancel.')),
    selected && query.error && text(query.error, true),
    body(),
  ] });
}
