# 建议版本化契约（非现有接口声明）

G2 用实际 host/app.asar/DB 映射替换候选名称。对 wire JSON 做 schema validation，不需要为类型引入 TypeScript 框架；下方伪 TS 用于规定字段与状态。

```ts
type QuotaKind = 'tool' | 'mcp';
type Source = 'server' | 'local' | 'server-snapshot';
type Unit = 'calls' | 'credits' | 'unknown';
type Availability = 'ready' | 'loading' | 'empty' | 'partial' | 'stale' | 'unavailable' | 'disabled' | 'unsupported';
type Billing = 'unverified' | 'confirmed' | 'not-billed'; // 后两者需逐条可靠证据
interface Scope {
  kind: 'account' | 'device' | 'workspace';
  key: string; // 可信主进程派生的非密钥不透明标识；不含真实凭据
  providerFamily?: 'bigmodel' | 'zai';
  target?: 'PERSONAL' | 'TEAM';
  epoch: string; // 账号/工作区切换后改变
  accountAssociation?: 'verified' | 'unknown';
}
interface Coverage {
  fromMs: number; toMsExclusive: number; timeZone: string;
  observedFromMs?: number; observedToMs?: number;
  coverage: 'complete' | 'partial' | 'unknown';
  granularity: 'hour' | 'day' | 'period';
}
interface Envelope<T> {
  v: 1; requestId: string; generation: string; filterKey: string;
  source: Source; scope: Scope; status: Availability;
  fetchedAtMs: number | null; data: T | null;
  coverage?: Coverage; reasonCode?: string; // safe enumerated reason only
}
interface QuotaSummary {
  kind: QuotaKind; unit: Unit; plan: string | null;
  used: number | null; limit: number | null; remaining: number | null;
  usedPercentage: number | null; // original validated value; clamp for display only
  periodKey: string | null; periodStartMs: number | null; resetAtMs: number | null;
  serverTimeMs: number | null;
}
interface Bucket {
  startMs: number; endMsExclusive: number;
  categoryId: string; unit: Unit; value: number | null;
  state: 'observed' | 'explicit-zero' | 'missing' | 'partial' | 'future';
}
interface ToolRecord {
  id: string; sessionId: string | null; parentSessionId?: string | null;
  title: string | null; projectKey: string | null; projectTitle: string | null;
  turnId: string | null; turnNumber: number | null; callId: string | null;
  categoryId: string; rawToolName: string; pluginId?: string | null;
  official: 'verified' | 'candidate' | 'not-official';
  timestampMs: number | null; timestampSource: 'started' | 'completed' | 'unknown';
  durationMs: number | null; status: 'completed' | 'error' | 'running' | 'cancelled' | 'unknown';
  agentKind: 'main' | 'subagent' | 'workflow' | 'unknown';
  billing: Billing; transport?: 'stdio' | 'http' | 'sse' | 'unknown';
  canLocate: boolean; // validated server-side capability; no arbitrary URL
}
interface RecordPage { rows: ToolRecord[]; total: number | null; nextCursor: string | null; }
interface RankingRow { key: string; label: string; calls: number; sessionCount?: number; lastAtMs?: number | null; }
interface Comparison {
  eligible: boolean; reasonCodes: string[];
  rows: Array<{categoryId: string; server: number | null; local: number | null; delta: number | null}>;
  // null delta unless range/unit/category/account association verified; delta never attribution.
}
interface ObservedSnapshot {
  scopeKey: string; periodKey: string; serverTimeMs: number; fetchedAtMs: number;
  used: number; limit: number; remaining: number; resetAtMs: number | null;
  v: 1;
}
```

## Invariants

- `data:null` plus status is not `data:0`; zero only when source confirms. Use one unit per series; separate credits and calls. `source=local` never labeled billed. A successful response with absent optional fields is partial, not whole request failure unless critical scope/identity unavailable.
- Time internal UTC epoch milliseconds, range `[from,toExclusive)`; convert to server string/zone only using verified host convention. No hard-coded timezone or rolling fixed 24h day for DST. Comparison eligibility validated on server/bridge; UI cannot compute unvalidated delta. Each snapshot only for its scope/period; no mixing raw timestamp units or merging account aliases without trusted mapping.
- Request parameters bounded enums, `kind`, `view`, range/filter, pageSize ∈ {20,50,100}, validated cursor, expected capability version; scope resolved from trusted sender, no renderer-supplied arbitrary scope/URL/path/headers/SQL. Reply exact originating owner, drop stale. Export bounded and explicit.
- Raw BigModel payload mappings: G1 inspect actual `usage/currentValue/remaining` before mapping; `percentage` used direction. Old monitor `x_time`/toolDataList/legacy arrays vs new credit `mcpUsage.mcpDataList`/`mcpCallCount`/`creditsUsage` not interchangeable. MCP `data.total_usage.{used,limit,remaining}`; `server_time/next_refresh_at` second→ms as verified. No new network path without scope/permission verification.
