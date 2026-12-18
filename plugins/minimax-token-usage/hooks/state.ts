import { defineState } from '@minimax/mcode-plugin-extension';
import type { Disposable, Json, McpResult, RenderTree } from '@minimax/mcode-plugin-extension';
import type { ContextPoint, NativeMetrics, PalState, Preferences, ToolCounts, Turn } from './metrics';

export type Cursor = [number, number];
export type RankGroup = 'models' | 'projects' | 'sessions' | 'agents' | 'cost' | 'records';
export type MeasuredSort = 'speed' | 'decode' | 'request' | 'avg_request' | 'thinking' | 'samples' | 'measured_output';
export type RankSort = 'tokens' | 'calls' | 'cost' | 'actual' | 'input' | 'output' | 'cache_read' | 'cache_write' |
  'reasoning' | 'turns' | 'sessions' | 'first_ms' | 'last_ms' | 'name' | MeasuredSort;
export type RankSnapshot = { since_ms: number; until_ms: number; max_id: number; max_message_id?: number; sampled_at_ms?: number };
export type Inspect = {
  comparisonHours?: boolean; comparisonMetric?: 'tokens' | 'calls' | 'cost';
  rankGroup?: RankGroup | ''; rankSort?: RankSort; rankAsc?: boolean; rankOffset?: number; rankSnapshot?: RankSnapshot | null;
  sessionExact?: string; trendDaily?: boolean;
  // For a child turn the SDK reports the root as sessionId and the child session as agentId.
  agentExact?: string; turnExact?: string; mainOnly?: boolean;
  task?: { session: string; agent: string | null; turn: string } | null;
  projectId?: string; models?: (string | null)[]; modelDraft?: (string | null)[]; calendarMonth?: string; calendarDay?: string;
  range: 'all' | 'project' | 'session' | 'turn' | 'previous_turn'; days: number; search: string; cursors: Cursor[];
  startDate?: string; endDate?: string;
  tab: 'overview' | 'records' | 'models' | 'projects' | 'sessions' | 'agents' | 'cost' | 'days' | 'hours';
  metric: 'tokens' | 'calls' | 'cost' | MeasuredSort; reverse: boolean; page: number; format: 'csv' | 'json' | '';
  byTime?: boolean; trendRank?: boolean; groupOrder?: 'metric' | 'name' | 'recent'; exportLoaded?: boolean;
};
export const initialInspect: Inspect = { range: 'all', days: 30, search: '', cursors: [], tab: 'overview',
  metric: 'tokens', reverse: false, page: 0, format: '', startDate: '', endDate: '' };

export const MAX_REPORT_DAYS = 366;

export function validDates({ startDate, endDate, days }: Inspect) {
  if (!startDate && !endDate) return Number.isInteger(days) && days >= 1 && days <= MAX_REPORT_DAYS;
  // Date-only ISO strings parse at UTC midnight, so DST never changes this calendar-day count.
  const validDay = (value?: string): value is string => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  return validDay(startDate) && validDay(endDate) && startDate <= endDate &&
    Date.parse(endDate) - Date.parse(startDate) < MAX_REPORT_DAYS * 86400000;
}

export function visibleInspect(inspect: Inspect, costs: boolean): Inspect {
  if (costs || !inspect.rankGroup || (inspect.rankGroup !== 'cost' && inspect.rankSort !== 'actual' && inspect.rankSort !== 'cost')) return inspect;
  return { ...inspect, rankGroup: inspect.rankGroup === 'cost' ? 'models' : inspect.rankGroup,
    rankSort: 'tokens', rankOffset: 0, rankSnapshot: null, format: '' };
}

// Match Python str.isprintable and count Unicode code points. Preserve literal spaces in an ID.
export function validSessionExact(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && Array.from(value).length <= 256 &&
    !/[\p{C}\p{Z}]/u.test(value.replace(/ /g, ''));
}

export function insightArgs(inspect: Inspect): { [key: string]: Json } {
  const { range, days, search, cursors } = inspect;
  const args: { [key: string]: Json } = { range, days, limit: 10 };
  if (inspect.startDate && inspect.endDate) {
    delete args.days;
    args.start_date = inspect.startDate;
    args.end_date = inspect.endDate;
  }
  if (search.trim()) args.search = search.trim().slice(0, 128);
  if (inspect.models?.length) args.models = inspect.models;
  const id = inspect.projectId;
  if (id !== undefined && id !== '') {
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) || (id.length === 19 && id > '9223372036854775807')) {
      throw new Error('Invalid project ID');
    }
    args.project_id = id;
  }
  if (inspect.sessionExact !== undefined && inspect.sessionExact !== '') {
    if (!validSessionExact(inspect.sessionExact)) throw new Error('Invalid session ID');
    args.session_exact = inspect.sessionExact;
  }
  if (inspect.mainOnly && inspect.agentExact) throw new Error('Mixed task roles');
  if (inspect.mainOnly) args.main_only = true;
  for (const [key,value] of [['agent_exact', inspect.agentExact], ['turn_exact', inspect.turnExact]] as const) {
    if (value === undefined || value === '') continue;
    if (!validSessionExact(value)) throw new Error('Invalid task ID');
    args[key] = value;
  }
  if (inspect.rankGroup) {
    args.group = inspect.rankGroup;
    args.sort = inspect.rankSort ?? 'tokens';
    args.direction = inspect.rankAsc ? 'asc' : 'desc';
    args.offset = inspect.rankOffset ?? 0;
    if (inspect.rankSnapshot) args.snapshot = { ...inspect.rankSnapshot };
  } else if (cursors.length) args.after = cursors[cursors.length - 1];
  return args;
}

export const state = defineState({
  speed: { default: { sessionId: '' } as Speed },
  probe: { default: { sessionId: '', samples: [], serial: 0, target: 0, done: 0, active: false, error: '' } as Probe },
  prices: { default: { sessionId: '', values: [], error: false } as Prices },
  hover: { default: { sessionId: '' } as Hover },
  turns: { default: [] as Turn[] },
  contextHistory: { default: [] as ContextPoint[] },
  contextSession: { default: '' },
  tools: { default: { sessionId: '', total: 0, recent: [] as string[] } as ToolCounts },
  page: { default: 'overview' },
  playUntil: { default: 0 },
  pal: { default: {
    sessionId: '', activeAt: 0, taps: 0, tappedAt: 0, right: false, decorAt: -1, decor: 0, target: '',
    pets: {
      cat: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      bot: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      fox: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      bird: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      turtle: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      whale: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      crab: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
      bee: { taps: 0, tappedAt: 0, right: false, playUntil: 0 },
    },
  } as PalState },
  packNotice: { default: '' },
  inspect: { default: { range: 'all', days: 30, search: '', cursors: [], tab: 'overview',
    metric: 'tokens', reverse: false, page: 0, format: '', startDate: '', endDate: '' } as Inspect },
  folded: { default: false },
  expanded: { default: false },
  query: { default: {
    sessionId: '', scope: '', serial: 0, started: 0, expires: 0,
    pending: false, lines: [] as string[], error: '', gitAvailable: false,
  } as Query },
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}

export type Scope = 'session' | 'today' | 'models' | 'git' | 'quota' | 'dashboard' | 'insights';
export type GenerationPerformance = {
  thinking_duration_ms?: number;
  costUsd?: number; estimateUsd?: number;
  model: string | null; output_tokens: number | null; decode_ms: number | null; duration_ms: number | null;
  average_tps: number | null; history: number[];
};
export type Speed = {
  sessionId: string; paused?: boolean;
  local?: LocalStats;
  sample?: { id: number; at: number; rate: number; turnId?: string; performance?: GenerationPerformance; hoverId?: string; costKey?: string };
};
export type Hover = { sessionId: string; id?: string; metrics?: NativeMetrics };
export type TurnTiming = {
  rows: number; samples: number; output: number | null; decode: number | null;
  rate: number | null; peak: number | null; totalDecode: number | null; decodeSamples: number;
  request: number | null; requestSamples: number; thinking: number | null; thinkingSamples: number;
};
export type Stat = {
  timing?: TurnTiming;
  components?: number[];
  models?: { name: string; tokens: number | null; rate: number | null }[];
  peakTps?: number; modelCount?: number; rank?: number; projectCount?: number;
  rows: number; turns: number | null; sessions: number | null; total_tokens: number;
  costUsd?: number | null; estimateUsd?: number | null; decodeMs?: number | null; rate?: number | null;
  project_name?: string };
export type Prices = { sessionId: string; values: number[]; error: boolean };
export type ExtraVolume = { used: number | null; free: number | null; capacity: number | null };
export type ResourcePoint = {
  fromBoard?: boolean;
  at: number; id?: string; cpu: number | null; memory: number | null; disk: number | null;
  used: number | null; total: number | null; free: number | null; capacity: number | null;
  projectDisk: number | null; projectCapacity: number | null; projectFree: number | null;
  extraVolumes?: ExtraVolume[];
  pluginCpu: number | null; pluginMemory: number | null; sampleMs: number | null; elapsed?: number;
  gpu?: number | null; uptimeSeconds?: number | null; processCount?: number | null;
  batteryPercent?: number | null; batteryPlugged?: number | null; batteryCharging?: number | null;
  pluginReadBytes?: number | null; pluginWriteBytes?: number | null;
  diskReadBps?: number | null; diskWriteBps?: number | null; networkRxBps?: number | null; networkTxBps?: number | null;
};
export type Probe = { sessionId: string; samples: ResourcePoint[]; serial: number; active: boolean;
  target: number; done: number; error: string };
export type Dashboard = {
  resource?: ResourcePoint;
  turnId?: string; sessionMean?: number; sessionSamples?: number;
  turn: Stat | null; session: Stat | null; today: Stat | null; project: Stat | null; speed_tps: number | null;
  previous_turn?: Stat | null; all_projects?: Stat | null; resources?: { cpu: number | null; memory: number | null; disk: number | null };
};
export type SnapshotLine = { text: string[]; density?: string };
export type LocalStats = {
  dashboard: Dashboard; dashboardAt: number; dashboardHoverId?: string; dashboardCostKey: string;
  dashboardTurn: string; rows: SnapshotLine[]; gitAvailable: boolean;
};
export type GitRepo = { name: string; ok: boolean; branch?: string; changed?: number;
  worktree?: boolean; detached?: boolean; staged?: number | null; unstaged?: number | null;
  untracked?: number | null; conflicts?: number | null; ahead?: number | null; behind?: number | null;
  added?: number | null; deleted?: number | null };
export type Query = {
  sessionId: string; scope: string; serial: number; started: number; expires: number;
  pending: boolean; lines: string[]; error: string; gitAvailable: boolean;
  dashboard?: Dashboard; dashboardAt?: number; dashboardHoverId?: string;
  dashboardCostKey?: string; dashboardTurn?: string; dashboardSnapshot?: boolean;
  snapshots?: Partial<Record<Scope, { rows: SnapshotLine[]; expires: number }>>;
  branch?: string; changed?: number; gitExpires?: number; gitHoverId?: string;
  gitSummary?: string; gitWorkspace?: string; gitRepos?: GitRepo[]; gitSelection?: number;
  quotaLabel?: string; remainingLabel?: string; quotaExpires?: number; quotaHoverId?: string;
  insightKey?: string; insightData?: string;
  modelNames?: string[];
};
export type QueryView = {
  sessionId: string; query: Query; now: number; quota: boolean; hasRoot: boolean;
  lang?: 'zh' | 'en'; density?: 'compact' | 'standard' | 'detail';
  gitButton?: (index: number, label: string, selected: boolean) => RenderTree;
  page?: 'overview' | 'models' | 'quota' | 'git' | 'insights' | 'system';
  prefs?: Preferences; inspect?: Inspect; edit?: (change: (current: Inspect) => Inspect) => Promise<void>;
  button: (scope: Scope, label: string) => RenderTree;
  toggle: (value: boolean) => Promise<void>;
};
export type SpeedRequest = {
  resource?: (point: ResourcePoint) => Promise<void>;
  auto?: { dashboard: boolean; costKey: string; turn: string; current: () => boolean; invalidate: () => void };
  sessionId: string; currentSession: () => string;
  now: () => number; after: (ms: number, callback: () => void) => Disposable;
  call: (signal: AbortSignal) => Promise<McpResult>;
  updateSpeed: (change: (value: Speed) => Speed) => Promise<void>;
};
export type HoverRequest = Omit<SpeedRequest, 'call'> & {
  snapshot: () => Promise<NativeMetrics>;
  read: () => Hover; save: (hover: Hover) => Promise<void>;
  call: (metrics: NativeMetrics, signal: AbortSignal) => Promise<McpResult>;
};
export type Request = SpeedRequest & {
  costKey?: string; turn?: string; gitReady?: boolean; gitWorkspace?: string;
  inspect?: Inspect;
  lang?: 'zh' | 'en';
  scope: Scope; serial: number;
  read: () => Query; update: (change: (query: Query) => Query) => Promise<void>;
  invalidate: () => void;
};

export function noBackend(_scope?: 'speed' | 'hover'): never {
  throw new Error('未启用增强查询');
}
