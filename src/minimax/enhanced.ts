import { readResources } from './performance';
import type { McpResult, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Code, Switch, Text } from '@minimax/mcode-plugin-extension/ui';
import type { Dashboard, TurnTiming, GitRepo, Inspect, GenerationPerformance, HoverRequest, LocalStats, Query, QueryView, Request, Scope, SnapshotLine, Speed, SpeedRequest, Stat } from './state';
import type { NativeMetrics } from './metrics';
import { costLabel, count, exchangeLabel, localTime, projectName, sameDay, sameMetric, tokens } from './metrics';
import { initialInspect, insightArgs, validDates } from './state';
import { inspector, packInsights } from './insights';

export const supported = true;
type Lang = 'zh' | 'en';
type Pair = [string, string];
const labels: Record<Scope, Pair> = {
  insights: ['统计详情', 'Inspector'],
  dashboard: ['刷新统计', 'Refresh statistics'], session: ['当前会话', 'Current session'],
  today: ['今日 · 本地全部会话', 'Today · all local sessions'], models: ['当前会话 · 按模型', 'Session by model'],
  git: ['当前工作区 · Git', 'Workspace · Git'], quota: ['M Plan 额度', 'M Plan quota'],
};
const errors: Record<string, Pair> = {
  agent_unavailable: ['无法确认代理与根会话的归属，请检查会话元数据', 'Cannot verify the agent and root session relationship. Check session metadata.'],
  turn_unavailable: ['此数据库未记录可核验的轮次标识', 'This database has no verifiable turn ID.'],
  project_unavailable: ['当前会话未关联唯一项目，请改选会话或全部项目', 'No unique project for this session. Choose Session or All projects.'],
  missing_database: ['找不到本地数据库', 'Local database not found'], permission_denied: ['无权读取数据库', 'Database access denied'],
  unsupported_schema: ['数据库结构不兼容', 'Unsupported schema'], corrupt_database: ['数据库损坏', 'Corrupt database'],
  busy: ['数据库繁忙，请稍后重试', 'Database busy, try again later'], database_error: ['数据库读取失败', 'Cannot read database'],
  git_unavailable: ['无法确认当前仓库', 'Cannot verify this repository'], quota_disabled: ['后端未启用 M Plan', 'M Plan is disabled on the server'],
  quota_region_required: ['后端未设置地区', 'Region not configured'], quota_key_required: ['后端未配置对应地区订阅 Key', 'No subscription key for this region'],
  quota_1003: ['M Plan 查询失败（1003）', 'M Plan error (1003)'], quota_1016: ['M Plan 查询失败（1016）', 'M Plan error (1016)'],
  quota_no_window: ['没有适用的额度窗口', 'No quota window applies'], quota_timeout: ['M Plan 查询超时', 'M Plan timed out'],
  quota_network_error: ['M Plan 网络不可用', 'M Plan network unavailable'],
};

type Fields = Record<string, unknown>;
type Line = SnapshotLine;
type Snapshot = { rows: Line[]; expires: number };
type CachedQuery = Query & { snapshots?: Partial<Record<Scope, Snapshot>> };
type Result = { error: string } | (Snapshot & { lines: string[]; sample?: Speed['sample']; hoverId?: string } & Partial<Pick<Query,
  'gitAvailable' | 'dashboard' | 'dashboardAt' | 'branch' | 'changed' | 'gitRepos' | 'gitSummary' | 'quotaLabel' | 'remainingLabel' | 'insightData' | 'modelNames' | 'dashboardHoverId' | 'gitHoverId' | 'quotaHoverId'>>);

function display(rows: Line[], lang: Lang, density: QueryView['density'] = 'standard') {
  return rows.filter(row => !row.density || density === 'detail' || density === row.density)
    .map(row => row.text[lang === 'en' ? 1 : 0]);
}

function fields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

const empty: Line = { text: ['暂无记账记录', 'No usage records'] };
function summary(data: Fields): Line[] | undefined {
  if (count(data.rows) === null) return;
  if (data.rows === 0) return [empty];
  const values = [data.input_tokens, data.output_tokens, data.cache_read_tokens,
    data.cache_write_tokens, data.reasoning_tokens];
  if (values.some(value => value !== null && count(value) === null)) return;
  const [input, output, read, write, reasoning] = values.map(value => tokens(value, false));
  const cost = data.cost_usd;
  if (cost !== null && !nonnegative(cost)) return;
  const price = cost === null ? '' : ` · $${cost}`;
  return [
    { text: [`${data.rows} 条记账记录 · 输入 ${input} · 输出 ${output}`, `${data.rows} records · Input ${input} · Output ${output}`] },
    { density: 'standard', text: [`缓存读 ${read} · 缓存写 ${write} · 思考 ${reasoning}${price}`,
      `Cache read ${read} · Write ${write} · Reasoning ${reasoning}${price}`] },
  ];
}

function resources(value: unknown): Line[] | undefined {
  if (value === null) return [{ text: ['系统资源 —', 'System resources —'] }];
  if (!fields(value)) return;
  const { cpu_percent: cpu, memory_percent: ram, memory_used_bytes: used, memory_total_bytes: total } = value;
  if ([cpu, ram].some(percent => percent !== null && (!nonnegative(percent) || percent > 100)) ||
      [used, total].some(bytes => bytes !== null && count(bytes) === null) || total === 0 ||
      (typeof used === 'number' && typeof total === 'number' && used > total)) return;
  const percent = (amount: unknown) => amount === null ? '—' : `${amount}%`;
  const gib = (bytes: unknown) => typeof bytes === 'number' ? (bytes / 2 ** 30).toFixed(1) : '—';
  const memory = `${percent(ram)}${used === null && total === null ? '' : ` (${gib(used)} / ${gib(total)} GiB)`}`;
  return [{ text: [`CPU ${percent(cpu)} · 内存 ${memory}`, `CPU ${percent(cpu)} · Memory ${memory}`] }];
}

function turnTiming(raw: unknown): TurnTiming | undefined {
  if (!fields(raw)) return;
  const rows = count(raw.assistant_rows), samples = count(raw.samples);
  const requestSamples = count(raw.request_samples), thinkingSamples = count(raw.thinking_samples);
  if (!rows || samples === null || requestSamples === null || thinkingSamples === null ||
      Math.max(samples, requestSamples, thinkingSamples) > rows) return;
  const decodeSamples = count(raw.decode_samples) ?? samples;
  const duration = (value: unknown) => nonnegative(value) && value <= Number.MAX_SAFE_INTEGER ? value : null;
  const totalDecode = decodeSamples ? duration(raw.total_decode_ms === undefined ? raw.decode_ms : raw.total_decode_ms) : null;
  if (decodeSamples < samples || decodeSamples > rows || (decodeSamples && totalDecode === null)) return;
  const request = requestSamples ? duration(raw.request_ms) : null;
  const thinking = thinkingSamples ? count(raw.thinking_duration_ms) : null;
  const output = samples ? count(raw.output_tokens) : null;
  const decode = samples ? duration(raw.decode_ms) : null;
  if ((requestSamples && !request) || (thinkingSamples && thinking === null) ||
      (samples && (!output || !decode || (totalDecode ?? 0) < decode))) return;
  const rate = output && decode ? 1000 * output / decode : null;
  if (rate !== null && (!Number.isFinite(rate) || rate <= 0 || rate > Number.MAX_SAFE_INTEGER)) return;
  const peak = samples && nonnegative(raw.peak_tps) && raw.peak_tps > 0 ? raw.peak_tps : null;
  return { rows, samples, output, decode, rate, peak, request, requestSamples, totalDecode, decodeSamples, thinking, thinkingSamples };
}

function dashboardData(data: Fields): { dashboard: Dashboard; rows: Line[] } | undefined {
  const speed = data.speed_tps;
  const rows = resources(data.resources);
  if (!rows || (speed !== null && !nonnegative(speed))) return;
  const dashboard: Dashboard = { turn: null, session: null, today: null, project: null, speed_tps: speed };
  const mean = data.session_mean_tps;
  const samples = count(data.session_speed_samples);
  if (nonnegative(mean) && mean > 0 && samples && samples <= 4096) {
    dashboard.sessionMean = mean;
    dashboard.sessionSamples = samples;
  }
  const turnId = data.turn_id;
  const nestedId = fields(data.turn) ? data.turn.turn_id : undefined;
  if (typeof turnId === 'string' && validId(turnId) && (nestedId === undefined || nestedId === turnId)) dashboard.turnId = turnId;
  if (fields(data.resources)) {
    const percent = (amount: unknown) => nonnegative(amount) && amount <= 100 ? amount : null;
    dashboard.resources = { cpu: percent(data.resources.cpu_percent), memory: percent(data.resources.memory_percent),
      disk: percent(data.resources.disk_percent) };
    if (dashboard.resources.disk !== null) rows.push({ text: [`磁盘已用 ${dashboard.resources.disk}%`, `Disk used ${dashboard.resources.disk}%`] });
  }
  const names = { turn: ['当轮', 'Turn'], session: ['会话', 'Session'], today: ['今日', 'Today'], project: ['项目', 'Project'],
    all_projects: ['全部项目', 'All projects'], previous_turn: ['上一轮', 'Previous turn'] };
  for (const key of ['turn', 'previous_turn', 'session', 'today', 'project', 'all_projects'] as const) {
    if ((key === 'all_projects' || key === 'previous_turn') && data[key] === undefined) continue;
    const item = data[key];
    const [zh, en] = names[key];
    if (item === null) {
      rows.push({ text: [`${zh} —`, `${en} —`] });
      continue;
    }
    if (!fields(item)) return;
    const records = count(item.rows);
    const total = count(item.total_tokens);
    if (records === null || (item.total_tokens !== null && total === null) ||
        [item.turns, item.sessions].some(value => value !== null && count(value) === null)) return;
    const turns = count(item.turns);
    const sessions = count(item.sessions);
    if (total !== null && records > 0) {
      const stat: Stat = { rows: records, turns, sessions, total_tokens: total,
        costUsd: nonnegative(item.cost_usd) ? item.cost_usd : null,
        estimateUsd: nonnegative(item.cost_est_usd) ? item.cost_est_usd : null,
        decodeMs: nonnegative(item.decode_ms) && item.decode_ms > 0 ? item.decode_ms : null,
        rate: nonnegative(item.speed_tps) && item.speed_tps > 0 ? item.speed_tps : null };
      const [input, output, read, write] = [item.input_tokens, item.output_tokens, item.cache_read_tokens, item.cache_write_tokens].map(count);
      if (input !== null && output !== null && read !== null && write !== null && input + output + read + write === total) {
        stat.components = [input, output, read, write];
      }
      if (nonnegative(item.peak_tps) && item.peak_tps > 0) stat.peakTps = item.peak_tps;
      if (key === 'project') {
        const name = projectName(item.project_name);
        if (name) stat.project_name = name;
      }
      if ((key === 'turn' && dashboard.turnId && item.turn_id === dashboard.turnId) || key === 'previous_turn') {
        const timing = turnTiming(item.timing);
        if (timing) stat.timing = timing;
      }
      if (Array.isArray(item.models)) {
        stat.models = item.models.slice(0, 3).flatMap(entry => {
          if (!fields(entry)) return [];
          const label = entry.model == null || entry.model === '' ? '—' : name(entry.model);
          if (!label) return [];
          return [{ name: label, tokens: count(entry.total_tokens),
            rate: nonnegative(entry.average_tps) && entry.average_tps > 0 ? entry.average_tps : null }];
        });
        stat.modelCount = count(item.model_count) ?? stat.models.length;
      }
      const rank = count(item.rank);
      const projects = count(item.project_count);
      if (key === 'project' && rank && projects && rank <= projects) {
        stat.rank = rank;
        stat.projectCount = projects;
      }
      dashboard[key] = stat;
    }
    const usage = dashboard[key] ? `${total} tokens` : '—';
    rows.push({ text: [`${zh} ${usage}`, `${en} ${usage}`] });
    if (turns !== null || sessions !== null) rows.push({ density: 'standard', text: [
      `${turns ?? '—'} 轮 · ${sessions ?? '—'} 个会话`, `${turns ?? '—'} turns · ${sessions ?? '—'} sessions`] });
    const details = summary(item);
    if (!details) return;
    for (const line of details) rows.push({ text: line.text, density: 'detail' });
  }
  const rate = speed === null ? '—' : `${Math.round(speed)} token/s`;
  rows.push({ text: [`解码速度 ${rate}`, `Decode speed ${rate}`] });
  return { dashboard, rows };
}

function name(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) return;
  return value.length > 96 ? `${value.slice(0, 95)}…` : value;
}

function performanceData(value: unknown, rate: number): GenerationPerformance | undefined {
  if (!fields(value)) return;
  const positive = (amount: unknown): amount is number => nonnegative(amount) && amount > 0;
  const history = Array.isArray(value.history) ? value.history.slice(-16) : [];
  if (!history.every(positive) || history[history.length - 1] !== rate) return;
  const decode = positive(value.decode_ms) ? value.decode_ms : null;
  const duration = positive(value.duration_ms) && value.duration_ms >= (decode ?? 0) ? value.duration_ms : null;
  return {
    model: name(value.model) ?? null, output_tokens: count(value.output_tokens) || null,
    decode_ms: decode, duration_ms: duration, history,
    ...(count(value.thinking_duration_ms) !== null ? { thinking_duration_ms: value.thinking_duration_ms as number } : {}),
    ...(nonnegative(value.cost_usd) ? { costUsd: value.cost_usd } : {}),
    ...(nonnegative(value.cost_est_usd) ? { estimateUsd: value.cost_est_usd } : {}),
    average_tps: positive(value.average_tps) ? value.average_tps : null,
  };
}

function resetLabel(ms: number): string {
  const reset = new Date(ms);
  return `${reset.getMonth() + 1}/${reset.getDate()} ${reset.getHours()}:${String(reset.getMinutes()).padStart(2, '0')}`;
}

function marker(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}$/.test(value) ? value : undefined;
}

const gitFields = ['staged', 'unstaged', 'untracked', 'conflicts', 'ahead', 'behind', 'added', 'deleted'] as const;

function repositoryList(data: Fields): GitRepo[] | undefined {
  if (!Array.isArray(data.repos) || !data.repos.length || data.repos.length > 8 || data.repo_count !== data.repos.length) return;
  const repos: GitRepo[] = [];
  for (const entry of data.repos) {
    if (!fields(entry) || typeof entry.name !== 'string' || !entry.name.trim() || Array.from(entry.name).length > 128 ||
        /[\\:\x00-\x1f\x7f]/.test(entry.name) || entry.name.split('/').some(part => !part || part === '..' || part.toLowerCase() === '.git')) return;
    if (entry.ok === false) {
      repos.push({ name: entry.name, ok: false });
      continue;
    }
    const branch = name(entry.branch);
    const changed = count(entry.changed);
    if (entry.ok !== true || !branch || changed === null) return;
    const repo: GitRepo = { name: entry.name, ok: true, branch, changed, worktree: entry.worktree === true, detached: entry.detached === true };
    for (const field of gitFields) repo[field] = count(entry[field]);
    repos.push(repo);
  }
  const successful = repos.filter(item => item.ok);
  if (!successful.length || successful.length !== data.success_count || repos.length - successful.length !== data.failed_count ||
      successful.reduce((sum, repo) => sum + (repo.changed ?? 0), 0) !== data.changed) return;
  return repos;
}

function gitRows(data: Fields, branch: string, changed: number, repos?: GitRepo[]): Line[] {
  const size = repos?.filter(repo => repo.ok).length ?? 0;
  const rows: Line[] = [{ text: repos ? [`工作区汇总 · ${size}/${repos.length} 个仓库 · ${changed} 项变更`,
    `Workspace total · ${size}/${repos.length} repositories · ${changed} changes`] :
    [`分支 ${branch} · ${changed} 项变更`, `Branch ${branch} · ${changed} ${changed === 1 ? 'change' : 'changes'}`] }];
  if (!repos && data.worktree === true) rows.push({ text: ['关联工作树', 'Linked worktree'] });
  if (!repos && data.detached === true) rows.push({ text: ['分离 HEAD', 'Detached HEAD'] });
  for (const [key, zh, en] of [['staged', '暂存', 'Staged'], ['unstaged', '未暂存', 'Unstaged'], ['untracked', '未跟踪', 'Untracked'],
    ['conflicts', '冲突', 'Conflicts'], ['ahead', '领先', 'Ahead'], ['behind', '落后', 'Behind'], ['added', '新增行', 'Insertions'], ['deleted', '删除行', 'Deletions']]) {
    const number = count(data[key]);
    if (number !== null) rows.push({ text: [`${zh} ${number}`, `${en} ${number}`] });
  }
  if (data.ahead === null && data.behind === null) rows.push({ text: ['本地上游对比不可用', 'Upstream comparison unavailable'] });
  if (data.added !== undefined || data.deleted !== undefined) rows.push({ text: ['行数只含已跟踪文本文件，不含二进制和未跟踪文件。', 'Line counts cover tracked text files only.'] });
  if (data.added === null || data.deleted === null) rows.push({ text: ['行数不完整，未汇总。', 'Line counts unavailable or incomplete.'] });
  if (repos && size < repos.length) rows.push({ text: [`未计入 ${repos.length - size} 个不可用仓库`, `${repos.length - size} unavailable repositories excluded`] });
  return rows;
}

function gitPicker(view: QueryView, repos: GitRepo[], stale: boolean) {
  const en = view.lang === 'en';
  const choice = view.query.gitSelection ?? -1;
  const selected = repos[choice];
  const caption = (repo: GitRepo) => repo.name === '.' ? (en ? 'Root' : '根仓库') : repo.name;
  const text = (children: string) => Text({ size: 'sm', tabular: true, tone: stale ? 'tertiary' : 'secondary', children });
  return Box({ key: 'git-repositories', direction: 'column', gap: '2', children: [
    text(en ? 'The status bar shows the workspace total. Switch details below without re-querying.' : '状态栏显示工作区汇总。切换下方明细不会重新查询。'),
    Box({ direction: 'row', wrap: true, gap: '1', children: [view.gitButton?.(-1, en ? 'All' : '全部', !selected),
      ...repos.map((repo, index) => view.gitButton?.(index, `${index + 1} · ${caption(repo).slice(0, 30)}${repo.ok ? '' : ' ⚠'}`, selected === repo))] }),
    ...(selected ? [selected] : repos).map(repo => Box({ key: `git-item-${repos.indexOf(repo)}`, direction: 'column', gap: '1', border: true, radius: 'md', padding: '2', children: [
      Text({ weight: 'semibold', size: 'sm', children: caption(repo) }),
      !repo.ok ? Text({ size: 'sm', tone: 'warning', children: en ? 'Unavailable · excluded from totals' : '不可用 · 未计入汇总' }) :
        selected ? display(gitRows({ ...repo }, repo.branch!, repo.changed!), view.lang ?? 'zh').map(text) :
          text([repo.branch, `${repo.changed} ${en ? 'changes' : '项变更'}`, repo.worktree && (en ? 'Linked worktree' : '关联工作树'),
            repo.detached && (en ? 'Detached HEAD' : '分离 HEAD'), repo.added != null && repo.deleted != null && `+${repo.added} −${repo.deleted}`,
            repo.ahead != null && repo.behind != null && `↑${repo.ahead} ↓${repo.behind}`].filter(Boolean).join(' · ')),
    ] })),
  ] });
}

export function decode(result: McpResult, scope: Scope | 'speed' | 'hover', sessionId: string, now: number, lang: Lang = 'zh', inspect?: Inspect): Result {
  const en = lang === 'en';
  const invalid = { error: en ? 'Invalid response' : '返回数据无效' };
  const expired = { error: en ? 'Result expired, refresh to retry' : '返回数据已过期，请重新查询' };
  if (!Array.isArray(result?.content) || result.content.length !== 1 ||
      (result.isError !== undefined && typeof result.isError !== 'boolean')) return invalid;
  const block = result.content[0];
  if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > 262144) return invalid;
  let response: unknown;
  try { response = JSON.parse(block.text); } catch { return invalid; }
  if (!fields(response) || response.version !== 1 || typeof response.ok !== 'boolean') return invalid;
  if (response.scope !== scope || response.session_id !== sessionId) return { error: en ? 'Session or scope mismatch' : '返回的会话或范围不匹配' };
  const observed = count(response.observed_at_ms);
  if (observed === null || observed > now + 1000) return invalid;
  let expires = observed + 30_000;
  if (expires <= now) return expired;
  if (!response.ok || result.isError) {
    const code = response.error;
    return { error: typeof code === 'string' && Object.prototype.hasOwnProperty.call(errors, code)
      ? errors[code][en ? 1 : 0] : en ? 'Query failed' : '增强查询失败' };
  }
  const data = response.data;
  if (!fields(data)) return invalid;
  const snapshot = (rows: Line[]) => ({ rows, expires, lines: display(rows, lang) });
  const hoverId = marker(data.hover_id);
  const metricId = marker(data.metric_hover_id);
  if (scope === 'hover') return hoverId ? { ...snapshot([]), hoverId } : invalid;
  if (scope === 'insights') {
    const insightData = packInsights(data, inspect);
    return insightData ? { ...snapshot([]), insightData, gitAvailable: response.git_available === true } : invalid;
  }
  if (scope === 'speed' || scope === 'dashboard') {
    const rate = data.speed_tps;
    const id = count(data.sample_id);
    const at = count(data.sample_at_ms);
    const sample: Speed['sample'] = nonnegative(rate) && rate > 0 && id && at !== null && at <= observed + 1000
      ? { id, at, rate } : undefined;
    if (sample) {
      if (typeof data.sample_turn_id === 'string' && validId(data.sample_turn_id)) sample.turnId = data.sample_turn_id;
      const details = performanceData(data.performance, sample.rate);
      if (details) sample.performance = details;
      if (hoverId) sample.hoverId = hoverId;
    }
    if (scope === 'speed') return rate !== null && !sample ? invalid : { ...snapshot([]), sample };
    const parsed = dashboardData(data);
    const item = readResources(data.resources,observed,metricId);
    if (parsed && item) parsed.dashboard.resource = { ...item, fromBoard:true };
    return parsed ? { ...snapshot(parsed.rows), sample, dashboard: parsed.dashboard, dashboardAt: observed,
      dashboardHoverId: metricId, gitAvailable: response.git_available === true } : invalid;
  }
  if (scope === 'quota') {
    const rows: Line[] = [];
    const percentages: string[] = [];
    const remaining: string[] = [];
    for (const [field, label, unit] of [['five_hour', '五小时', '5h'], ['weekly', '本周', '7d']]) {
      const window = data[field];
      if (window === undefined) continue;
      if (!fields(window)) return invalid;
      if (window.status === 3) continue;
      const used = window.used_percent;
      if ((window.status !== 1 && window.status !== 2) || typeof used !== 'number' ||
          !Number.isFinite(used) || used < 0 || used > 100) return invalid;
      const reset = window.reset_ms;
      if (reset !== null && (typeof reset !== 'number' || count(reset) === null || reset > 8.64e15)) return invalid;
      if (reset !== null) expires = Math.min(expires, reset);
      percentages.push(`${unit} ${used}%`);
      remaining.push(`${unit} ${Number((100 - used).toFixed(2))}%`);
      rows.push({ text: [
        `${label}已用 ${used}%${window.status === 2 ? ' · 已用尽' : ''}` + (reset === null ? '' : ` · ${resetLabel(reset)} 重置`),
        `${unit} used ${used}%${window.status === 2 ? ' · Exhausted' : ''}` + (reset === null ? '' : ` · Resets ${resetLabel(reset)}`),
      ] });
    }
    if (!rows.length) return invalid;
    return expires <= now ? expired : { ...snapshot(rows), quotaLabel: percentages.join(' · '), remainingLabel: remaining.join(' · '), quotaHoverId: metricId };
  }
  if (scope === 'git') {
    const branch = name(data.branch);
    const changed = count(data.changed);
    if (!branch || changed === null) return invalid;
    const gitRepos = data.repos === undefined ? undefined : repositoryList(data);
    if (data.repos !== undefined && !gitRepos) return invalid;
    const rows = gitRows(data, branch, changed, gitRepos);
    const gitSummary = [['ahead', '↑'], ['behind', '↓'], ['added', '+'], ['deleted', '−']].flatMap(([key, symbol]) => {
      const value = count(data[key]);
      return value === null || !value ? [] : [`${symbol}${value}`];
    }).join(' ');
    return { ...snapshot(rows), branch, changed, gitSummary, ...(gitRepos ? { gitRepos } : {}), gitHoverId: metricId };
  }
  const gitAvailable = response.git_available === true;
  if (scope !== 'models') {
    const rows = summary(data);
    return rows ? { ...snapshot(rows), gitAvailable } : invalid;
  }
  if (!Array.isArray(data.models)) return invalid;
  const rows: Line[] = [];
  const modelNames: string[] = [];
  for (const item of data.models.slice(0, 20)) {
    if (!fields(item)) return invalid;
    const model = name(item.model);
    if (model && model === item.model) modelNames.push(model);
    const details = summary(item);
    if ((!model && item.model !== null) || !details) return invalid;
    rows.push({ text: model ? [model, model] : ['模型未记录', 'Unknown model'] }, ...details);
  }
  if (!rows.length) rows.push(empty);
  if (data.models.length > 20) rows.push({ text: [`共 ${data.models.length} 个模型，仅显示前 20 个`, `First 20 of ${data.models.length} models`] });
  return { ...snapshot(rows), gitAvailable, modelNames };
}

const active = new Map<string, AbortController>();

export function cancel(sessionId: string) {
  active.get(sessionId)?.abort();
}

function validId(id: string) {
  return Boolean(id) && id.trim() === id && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id);
}

async function remember(options: Omit<SpeedRequest, 'call'>, sample?: Speed['sample'], pause = false, local?: LocalStats, resume = false) {
  const { sessionId } = options;
  if ((!sample && !pause && !local && !resume) || options.currentSession() !== sessionId) return;
  await options.updateSpeed(previous => {
    if (options.currentSession() !== sessionId || (options.auto && !options.auto.current())) return previous;
    const next: Speed = previous.sessionId === sessionId ? { ...previous } : { sessionId };
    if (options.auto && next.paused) return previous;
    if (resume) {
      delete next.paused;
      delete next.local;
    }
    if (local && (!next.local || next.local.dashboardAt <= local.dashboardAt)) next.local = local;
    const prior = next.sample;
    if (sample && (!prior || sample.at > prior.at || (sample.at === prior.at && sample.id > prior.id))) {
      next.sample = sample;
    } else if (prior && sample && sample.id === prior.id && sample.at === prior.at && sample.rate === prior.rate) {
      next.sample = { ...sample };
      const details = sample.performance;
      const saved = prior.performance;
      if (saved) next.sample.performance = details ? {
        ...details, model: details.model ?? saved.model, duration_ms: details.duration_ms ?? saved.duration_ms,
        output_tokens: details.output_tokens ?? saved.output_tokens, decode_ms: details.decode_ms ?? saved.decode_ms,
        average_tps: details.average_tps ?? saved.average_tps,
      } : saved;
    }
    if (pause) next.paused = true;
    return next;
  });
}

const sampling = new Map<string, AbortController>();

function pauseCode(code: unknown) {
  return typeof code === 'string' && /^(?:MCP_)?(?:PERMISSION_REQUIRED|PERMISSION_DENIED|ACCESS_DENIED|UNAUTHORIZED|CANCELLED|TIMEOUT|TIMED_OUT)$/i.test(code);
}

function rejected(result: McpResult) {
  const block = result?.content?.[0];
  if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > 4096) return false;
  try {
    const payload: unknown = JSON.parse(block.text);
    return fields(payload) && (result.isError || payload.ok === false) && (pauseCode(payload.code) || pauseCode(payload.error));
  } catch { return result.isError && pauseCode(block.text); }
}

const redrawTimers = new Map<string, ReturnType<SpeedRequest['after']>[]>();

function refreshTimers(options: Pick<SpeedRequest, 'after' | 'now' | 'currentSession' | 'sessionId'>, invalidate: () => void, at: number) {
  const midnight = new Date(at);
  midnight.setHours(24, 0, 0, 0);
  const redraw = () => { if (options.currentSession() === options.sessionId) invalidate(); };
  const untilMidnight = midnight.getTime() - options.now();
  if (untilMidnight <= 0) return;
  redrawTimers.get(options.sessionId)?.forEach(timer => timer.dispose());
  const timers = [options.after(Math.max(1000, untilMidnight), () => {
    redrawTimers.delete(options.sessionId);
    redraw();
  })];
  if (at + 20000 < midnight.getTime()) timers.push(options.after(Math.max(1000,at+20001-options.now()),redraw));
  if (at + 30000 < midnight.getTime()) timers.push(options.after(Math.max(1000, at + 30000 - options.now()), redraw));
  redrawTimers.set(options.sessionId, timers);
}

// Some host transports do not settle a call immediately after abort.
async function sampledCall(options: Pick<SpeedRequest, 'after'>, controller: AbortController, call: () => Promise<McpResult>, timeoutMs = 1500) {
  let timer: ReturnType<SpeedRequest['after']> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = options.after(timeoutMs, () => {
        controller.abort();
        reject({ code: 'TIMEOUT' });
      });
    });
    return await Promise.race([call(), timeout]);
  } finally {
    timer?.dispose();
  }
}

const publishing = new Map<string, AbortController>();
const keeping = new Map<string, AbortController>();

export type KeepHoverRequest = Pick<HoverRequest, 'sessionId' | 'currentSession' | 'now' | 'after' | 'read' | 'save' | 'snapshot' | 'call'> & {
  invalidate?: () => void;
};

export async function sampleHover(options: HoverRequest): Promise<void> {
  const { sessionId } = options;
  if (!validId(sessionId) || options.currentSession() !== sessionId) return;
  const controller = new AbortController();
  const pending = publishing.get(sessionId);
  pending?.abort();
  keeping.get(sessionId)?.abort();
  publishing.set(sessionId, controller);
  const current = () => publishing.get(sessionId) === controller && options.currentSession() === sessionId;
  try {
    const metrics = await options.snapshot();
    if (!current()) return;
    const previous = options.read();
    const keys = Object.keys(metrics) as (keyof NativeMetrics)[];
    if (!keys.length || (!pending && previous.sessionId === sessionId && previous.id && previous.metrics &&
        keys.length === Object.keys(previous.metrics).length && keys.every(key => sameMetric(metrics[key], previous.metrics?.[key])))) return;
    const response = await sampledCall(options, controller, () => options.call(metrics, controller.signal));
    if (!current()) return;
    if (controller.signal.aborted || rejected(response)) {
      await remember(options, undefined, true);
      return;
    }
    const result = decode(response, 'hover', sessionId, options.now());
    if (!('error' in result) && result.hoverId) await options.save({ sessionId, id: result.hoverId, metrics });
  } catch (error) {
    const code = fields(error) ? error.code : undefined;
    if (current() && (controller.signal.aborted || pauseCode(code))) {
      await remember(options, undefined, true);
    }
  } finally {
    if (publishing.get(sessionId) === controller) publishing.delete(sessionId);
  }
}

export async function keepHover(options: KeepHoverRequest): Promise<void> {
  const { sessionId } = options;
  if (!validId(sessionId) || options.currentSession() !== sessionId || publishing.has(sessionId) || keeping.has(sessionId)) return;
  const controller = new AbortController();
  keeping.set(sessionId, controller);
  const current = () => keeping.get(sessionId) === controller && options.currentSession() === sessionId && !controller.signal.aborted;
  try {
    const metrics = await options.snapshot();
    if (!current()) return;
    const keys = Object.keys(metrics) as (keyof NativeMetrics)[];
    if (!keys.length) return;
    const response = await sampledCall(options, controller, () => options.call(metrics, controller.signal), 5000);
    if (!current()) return;
    const result = decode(response, 'hover', sessionId, options.now());
    if ('error' in result || !result.hoverId) return;
    const previous = options.read();
    if (previous.sessionId === sessionId && previous.id === result.hoverId) return;
    await options.save({ sessionId, id: result.hoverId, metrics });
    if (current()) options.invalidate?.();
  } catch {
    // Keepalive failures are silent and never pause normal hover or speed sampling.
  } finally {
    if (keeping.get(sessionId) === controller) keeping.delete(sessionId);
  }
}

export async function sampleSpeed(options: SpeedRequest): Promise<void> {
  const { sessionId, auto } = options;
  if (!validId(sessionId) || options.currentSession() !== sessionId || active.has(sessionId) || (auto && !auto.current())) return;
  const previous = sampling.get(sessionId);
  if (previous && !auto) return;
  previous?.abort();
  const controller = new AbortController();
  sampling.set(sessionId, controller);
  const current = () => sampling.get(sessionId) === controller && options.currentSession() === sessionId &&
    !active.has(sessionId) && (!auto || auto.current());
  try {
    const response = await sampledCall(options, controller, () => options.call(controller.signal));
    if (!current()) return;
    if (controller.signal.aborted || rejected(response)) {
      await remember(options, undefined, true);
      return;
    }
    const result = decode(response, auto?.dashboard ? 'dashboard' : 'speed', sessionId, options.now());
    if ('error' in result) return;
    const local: LocalStats | undefined = auto?.dashboard && result.dashboard && result.dashboardAt !== undefined && sameDay(result.dashboardAt, options.now())
      ? { dashboard: result.dashboard, dashboardAt: result.dashboardAt, dashboardHoverId: result.dashboardHoverId,
        dashboardCostKey: auto.costKey, dashboardTurn: auto.turn, rows: result.rows, gitAvailable: result.gitAvailable === true } : undefined;
    if (local && result.sample) result.sample.costKey = local.dashboardCostKey;
    await remember(options, result.sample, false, local);
    if (local?.dashboard.resource && current()) await options.resource?.(local.dashboard.resource);
    if (local && auto && current()) refreshTimers(options, auto.invalidate, local.dashboardAt);
  } catch (error) {
    const code = fields(error) ? error.code : undefined;
    if (current() && (controller.signal.aborted || pauseCode(code))) {
      await remember(options, undefined, true);
    }
  } finally {
    if (sampling.get(sessionId) === controller) sampling.delete(sessionId);
  }
}

export async function request(options: Request): Promise<void> {
  const { sessionId, scope, serial } = options;
  if (scope === 'insights' && options.inspect && !validDates(options.inspect)) return;
  if (!validId(sessionId) || options.currentSession() !== sessionId) return;
  const previous: CachedQuery = options.read();
  const en = options.lang === 'en';
  const started = options.now();
  const sameSession = previous.sessionId === sessionId;
  const key = scope === 'insights' ? JSON.stringify(insightArgs(options.inspect ?? initialInspect)) : undefined;
  const sameScope = sameSession && previous.scope === scope && (!key || key === previous.insightKey);
  if (previous.serial !== serial || (sameSession && previous.pending) ||
      (sameScope && started >= previous.started && started - previous.started < 1000)) return;
  const pending: CachedQuery = {
    ...(sameSession ? previous : {}),
    sessionId, scope, serial: serial + 1, started, pending: true, error: '',
    expires: sameScope ? previous.expires : 0, lines: sameScope ? previous.lines : [],
    gitAvailable: (sameSession && previous.gitAvailable) || (scope === 'git' && options.gitReady === true),
  };
  const matches = (query: Query) => query.pending && query.serial === pending.serial &&
    query.sessionId === sessionId && query.scope === scope && options.currentSession() === sessionId;
  if (active.has(sessionId)) return;
  const samplingController = sampling.get(sessionId);
  sampling.delete(sessionId);
  samplingController?.abort();
  const hoverController = publishing.get(sessionId);
  publishing.delete(sessionId);
  hoverController?.abort();
  const controller = new AbortController();
  active.set(sessionId, controller);
  let timedOut = false;
  let timer: ReturnType<Request['after']> | undefined;
  try {
    await options.update(query => query.serial === serial && options.currentSession() === sessionId ? pending : query);
    if (!matches(options.read())) return;
    let result: Result;
    try {
      timer = options.after(15_000, () => {
        timedOut = true;
        controller.abort();
      });
      const response = await options.call(controller.signal);
      if (rejected(response) && matches(options.read())) await remember(options, undefined, true);
      result = decode(response, scope, sessionId, options.now(), options.lang, options.inspect);
    } catch (error) {
      const code = fields(error) ? error.code : undefined;
      if (!controller.signal.aborted && pauseCode(code) && matches(options.read())) await remember(options, undefined, true);
      result = { error: code === 'PERMISSION_DENIED' || code === 'PERMISSION_REQUIRED' ? (en ? 'Permission denied' : '未获得授权')
        : code === 'CANCELLED' ? (en ? 'Query cancelled' : '已取消查询') : (en ? 'Check MCP and Python' : '增强服务不可用，请检查 MCP 和 Python') };
    }
    if (controller.signal.aborted) result = { error: timedOut ? (en ? 'Query timed out' : '查询超时') : (en ? 'Query cancelled' : '已取消查询') };
    if (!matches(options.read())) return;
    const next: CachedQuery = { ...pending, pending: false, snapshots: { ...pending.snapshots } };
    if ('error' in result) {
      next.error = result.error;
      const prior = next.snapshots?.[scope];
      if (prior && next.snapshots) next.snapshots[scope] = { ...prior, expires: 0 };
      if (scope === 'dashboard') delete next.dashboardAt;
      if (scope === 'quota') delete next.quotaExpires;
      if (scope === 'git') {
        next.gitAvailable = false;
        next.lines = [];
      }
    } else {
      const { rows, sample, ...values } = result;
      if (scope === 'dashboard') {
        next.dashboardCostKey = options.costKey;
        next.dashboardTurn = options.turn;
        if (sample && options.costKey) sample.costKey = options.costKey;
        await remember(options, sample, false, undefined, true);
      } else if (sample) await remember(options, sample);
      Object.assign(next, values);
      if (key) next.insightKey = key;
      next.snapshots = { ...pending.snapshots, [scope]: { rows, expires: result.expires } };
      if (scope === 'git') {
        next.gitExpires = result.expires;
        if (options.gitWorkspace) next.gitWorkspace = options.gitWorkspace;
        delete next.gitSelection;
        if (!result.gitRepos) delete next.gitRepos;
      }
      if (scope === 'quota') next.quotaExpires = result.expires;
    }
    if (!next.gitAvailable) {
      delete next.branch;
      delete next.changed;
      delete next.gitSummary;
      delete next.gitWorkspace;
      delete next.gitRepos;
      delete next.gitSelection;
      delete next.gitExpires;
      delete next.gitHoverId;
      delete next.snapshots?.git;
    }
    if (next.insightData && encodeURIComponent(JSON.stringify(next)).replace(/%../g, 'x').length > 64000) {
      delete next.insightData;
      delete next.insightKey;
      delete next.snapshots?.insights;
      if (scope === 'insights') next.error = en ? 'Too many results. Narrow your date range.' : '结果过大，请缩小日期范围。';
    }
    await options.update(query => matches(query) ? next : query);
    if (!next.error && scope === 'dashboard' && next.dashboardAt !== undefined) {
      const saved = options.read();
      if (next.dashboard?.resource && saved.serial === next.serial && saved.sessionId === sessionId &&
          options.currentSession() === sessionId && !saved.pending) await options.resource?.(next.dashboard.resource);
      refreshTimers(options, options.invalidate, next.dashboardAt);
    } else if (!next.error) {
      options.after(Math.max(1000, next.expires - options.now()), () => {
        const current: CachedQuery = options.read();
        if (options.currentSession() === sessionId && current.sessionId === sessionId &&
            current.snapshots?.[scope]?.expires === next.expires) options.invalidate();
      });
    }
  } finally {
    timer?.dispose();
    active.delete(sessionId);
  }
}

export function section(view: QueryView): RenderTree {
  const { sessionId, quota, button, page, lang = 'zh' } = view;
  const query: CachedQuery = view.query;
  if (page === 'insights') return inspector(view, query.snapshots?.insights?.expires ?? 0);
  const en = lang === 'en';
  const label = (scope: Scope) => labels[scope][en ? 1 : 0];
  const enabled = validId(sessionId);
  const current = enabled && query.sessionId === sessionId;
  const showGit = current && view.hasRoot && query.gitAvailable;
  const overview = !page || page === 'overview';
  const quotaPage = !page || page === 'quota';
  const gitSetup = page === 'git' && !showGit;
  const scopes: Scope[] = [];
  if (overview || gitSetup || page === 'system') scopes.push('dashboard');
  if (overview) scopes.push('session', 'today');
  if (!page || page === 'models') scopes.push('models');
  if ((!page || page === 'git') && showGit) scopes.push('git');
  const results: Scope[] = [...scopes];
  if (quotaPage && quota) results.push('quota');
  if (page === 'git' && !showGit && query.scope === 'git' && query.error) results.push('git');
  const renderResult = (scope: Scope) => {
    const selected = query.scope === scope;
    const cached = query.snapshots?.[scope];
    if (!selected && (!page || !cached)) return [];
    const lines = (cached ? display(cached.rows, lang, view.density) : query.lines)
      .map(line => line.replace(/ · \$([0-9.e+-]+)$/, (_, amount: string) =>
        view.prefs?.showCost === false ? '' : ` · ${costLabel(Number(amount), view.prefs)}`));
    const stale = (scope === 'dashboard' && query.dashboardSnapshot) || view.now >= (cached?.expires ?? query.expires) || (selected && (Boolean(query.error) || query.pending));
    return [
      Text({ size: 'sm', weight: 'medium', children: scope === 'dashboard' ? (en ? 'Statistics' : '用量统计') : label(scope) }),
      selected && query.pending && Text({ size: 'sm', children: en ? 'Loading, close panel to cancel' : '正在查询，关闭面板可取消' }),
      selected && query.error && Text({ size: 'sm', tone: 'warning', children: query.error }),
      lines.length > 0 && !stale && scope === 'dashboard' && query.dashboardAt !== undefined &&
        Text({ key:'dashboard-sample-time',size:'sm',tone:'tertiary',children:`${en?'Sampled':'采样'} ${localTime(query.dashboardAt)}` }),
      lines.length > 0 && stale && Text({ size: 'sm', tone: 'tertiary', children: scope === 'dashboard' && query.dashboardAt !== undefined
        ? `${en ? 'Snapshot' : '快照'} ${localTime(query.dashboardAt)} · ${en ? 'Refresh to update' : '刷新查看最新统计'}`
        : en ? 'Previous result · expired' : '上次结果 · 已过期' }),
      scope === 'dashboard' && overview && !stale && query.dashboard && (['turn', 'previous_turn'] as const).map((key, index) => {
        const stat = query.dashboard?.[key];
        if (!stat || (stat.rate == null && stat.decodeMs == null && stat.estimateUsd == null && stat.costUsd == null)) return;
        const title = index === 0 ? (en ? 'Latest recorded turn' : '最近记账轮') : (en ? 'Previous turn' : '上一记账轮');
        const rate = stat.rate == null ? '—' : `${stat.rate.toFixed(1)} token/s`;
        const decode = stat.decodeMs == null ? '—' : `${(stat.decodeMs / 1000).toFixed(2)} s`;
        const costs = view.prefs?.showCost !== false && [
          stat.costUsd != null && `${en ? 'Recorded' : '记账'} ${costLabel(stat.costUsd, view.prefs)}`,
          stat.estimateUsd != null && `${en ? 'List estimate' : '牌价估算'} ${costLabel(stat.estimateUsd, view.prefs)}`,
        ].filter(Boolean).join(' · ');
        return Box({ key: `turn-compare-${key}`, direction: 'column', border: true, padding: '2', radius: 'md', gap: '1', children: [
          Text({ weight: 'medium', size: 'sm', tone: stale ? 'tertiary' : 'primary', children: `${title} · ${tokens(stat.total_tokens, view.prefs?.unit)} tokens` }),
          Text({ size: 'sm', tabular: true, tone: stale ? 'tertiary' : 'secondary', children: `${rate} · ${en ? 'Decode' : '解码'} ${decode}` }),
          costs && Text({ size: 'sm', tabular: true, tone: stale ? 'tertiary' : 'secondary', children: costs }),
        ] });
      }),
      scope === 'git' && showGit && query.gitRepos && gitPicker(view, query.gitRepos, stale),
      ...lines.map(line => Text({ size: 'sm', tabular: true, tone: stale ? 'tertiary' : 'primary', children: stale && scope === 'dashboard'
        ? line.replace(/^当轮 /, '快照当轮 ').replace(/^上一轮 /, '快照上一轮 ').replace(/^(Turn|Previous turn) /, 'Snapshot · $1 ') : line })),
    ];
  };
  return Box({ direction: 'column', border: true, radius: 'md', padding: '3', gap: '2', children: [
    Text({ size: 'sm', weight: 'semibold', children: en ? 'Manual queries' : '增强查询' }),
    !enabled && Text({ size: 'sm', tone: 'secondary', children: en ? 'Session ID unavailable' : '无法获取会话标识，暂不能查询' }),
    enabled && (overview || page === 'models') && Text({ size: 'sm', tone: 'secondary', children: en
      ? 'Records may include subagents. Do not add them to the main session totals.'
      : '点击后查询。数据库记录可能包含子代理，不能与主会话累计相加。' }),
    enabled && gitSetup && Text({ size: 'sm', tone: 'secondary', children: en
      ? 'Open a workspace and bind the repository on the server, then refresh statistics.'
      : '请打开工作区并在后端绑定仓库，然后刷新统计。' }),
    page === 'git' && Text({ size: 'sm', tone: 'secondary', children: en
      ? 'Only a manual Git query reads explicitly bound repositories. No directory discovery, downloads or pushes.'
      : '仅手动查询 Git 时读取明确绑定的仓库，不搜索子目录、不拉取或推送。' }),
    gitSetup && Box({ key: 'git-help', direction: 'column', gap: '1', children: [
      Text({ size: 'sm', tone: 'secondary', children: en
        ? 'On the local server, bind the full session ID and trusted root. Optionally list 1–8 relative repositories. A dot includes the root.'
        : '在本地后端绑定完整会话标识和可信根目录。可另列 1–8 个相对仓库目录，点号表示包含根仓库。' }),
      Code({ source: 'ZUSAGE_MINIMAX_GIT_SESSION\nZUSAGE_MINIMAX_GIT_ROOT\nZUSAGE_MINIMAX_GIT_REPOS = [".", "app", "lib"]', wrap: true }),
    ] }),
    enabled && scopes.length > 0 && Box({ direction: 'row', wrap: true, gap: '2', children: scopes.map(scope => button(scope, label(scope))) }),
    (overview || page === 'models') && view.prefs?.showCost && view.prefs.currency === 'CNY' &&
      Text({ size: 'xs', tone: 'secondary', children: exchangeLabel(view.prefs) }),
    quotaPage && Switch({ key: 'quota', checked: quota, label: en ? 'Enable M Plan quota queries' : '启用 M Plan 额度查询', onChange: view.toggle }),
    enabled && quotaPage && quota && Text({ size: 'sm', tone: 'secondary', children: en
      ? 'Configure region and subscription key on the server. Only the quota button goes online.'
      : '需后端单独配置地区与订阅 Key，点击查询才联网。' }),
    enabled && quotaPage && quota && button('quota', label('quota')),
    current && results.flatMap(renderResult),
  ] });
}
