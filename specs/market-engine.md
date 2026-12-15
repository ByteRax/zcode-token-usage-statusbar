# 市场行情引擎 · 内部细则与测试计划（分册）
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** 本文件的引擎内部分层、缓存与预算原则仍然有效；被取代的部分：`PROTOCOL_VERSION`（2）、凭据档（按 providerId 分桶，金十 BLOCKED）、准入快照（15 条）、可探测能力（8 个）、预算表的 perProvider 档、日历缓存键（显式时间窗）；文末测试计划表是 V3 的，V4 的用例以各测试文件头的迁移表为准（`tests/market-*.test.cjs`、`tests/extension-market.test.cjs`、`tests/extension-view-market*.test.cjs`）。

> **状态：已实现（主干已合并、未发版；2026-12-06 随 V3.1 批次修订，ADR D20–D24/D28）。** 上位契约：`specs/market-center.md`（总纲）；数据契约与
> 准入见 `specs/market-data-contract.md`（下称契约分册）。本文冻结 `services` 层算法、产物形状、
> 迁移清单与 `MC-CORE` / `MC-XPORT` / `MC-PROV` / `MC-SVC` 测试计划。改冻结接口须三处同步（总纲、
> 分册、测试），不一致以总纲为准。
>
> 产物：`plugins/zcode-token-usage-statusbar/market-engine.cjs`，由 `scripts/build_market.py` 从
> `src/market/{core,transport,providers,services,gateway,lifecycle}/NN-*.cjs` 按 **core→transport→
> providers→services→gateway→lifecycle** 固定顺序拼接（每目录内按文件名字典序）；只放插件目录，
> 仓库根不留副本（总纲 D03/D11）。旧的 7 个平铺分片 `src/market/0N-*.cjs` 与 `market-client.cjs`
> 在 S2 删除。加载期零 I/O、零网络、零定时器；生产代码无 mock 数据源、不读环境变量（总纲 D14）。

## 1. `services` 层模块划分

| 模块（`src/market/services/`） | 职责 | 不做 |
|---|---|---|
| `00-cache.cjs` | L1 SingleFlight、L2 TTL+LRU（字节记账）、last-good 双桶 | 不发请求、不定时清理（过期在读路径惰性淘汰） |
| `01-breaker.cjs` | 三态熔断（含 jitter 注入点）、auth/quota/rate_limit 冻结 | 不决定路由顺序 |
| `02-budget.cjs` | 本地日预算（发起即计、可选持久化、换日） | 不查询服务端余额 |
| `03-scheduler.cjs` | 需求租约、自续约定时器、优先级、并发闸（全局 4 / 单源 2）、deadline 传递、降频 | 不直接解析数据 |
| `04-router.cjs` | 按 manifest×资产×准入筛候选链、失败回退、fallbackFrom | 不绕过熔断/预算/并发 |
| `05-facade.cjs` | 总纲 §4.1 服务门面（`mktCreateService`） | 不含解析 |
| `06-metrics.cjs` | 计数、延迟分位（有界环形样本）、`health()` 投影 | 不落盘 |

`deps` 注入与门面签名以总纲 §4.1 为准（`now` / `transport` / `lookupImpl` / `registry` / `budgetStore` /
`jitter` / `log` / `onEvent`，另有 `config` / `admission`），测试全部用 fake clock / 假传输 / 假登记表。
**登记表归服务所有**：生产链上 lifecycle 不注入 `registry`，只把当前配置与准入表交给服务，服务按
「准入 × 启用 × 同意记录匹配（ADR D27：`market_provider_consents` 的 `admission` 字段等于该源当前登记状态）」装配登记表，`applyConfig` 改了 `routes` 或任一源的启用状态就重建（MC-SVC-46）；注入了
`registry` 的夹具不重建。此前 lifecycle 自建登记表注入、不交配置——服务不知道哪些源启用，候选链恒为空，
运行期改配置也到不了登记表（登记表为空时看不出来，MC-LC-29 用真实服务锁住这处接缝）。

## 2. 算法细则

### 2.1 SingleFlight（L1 在途合并）

- 合并键 `flightKey = [generation, credentialProfile, capability, instrumentId|assetList, 规范化params,
  qualityRequirement].join("|")`；`params` 规范化 = 白名单字段按字典序拼接（数量、range、keyword 等）。
  **分时/迷你图的 `points`（与日K的 `limit`）必须进键**（2026-12-06 补，ADR D23）：`chart.intraday` 的键含
  `range|points`——`points=60` 的请求不得命中 `points=480` 的缓存（三源都按 points 切片，键漏 points 会把
  480 点序列当 60 点请求的结果返回且出口无裁剪）。
- 键内含 generation 与 credentialProfile：换凭据 / 停用后旧代在途 Promise **不服务新请求**，也不删除
  新代的键（旧草案 M17g 语义，保留）；结算路径只清理「`inflight.get(key) === p`」的自己。
- `quote.batch` 的键含排序去重后的 id 列表；单资产 query 与覆盖同一资产的 batch **不互相合并**（形状不同）。

### 2.2 L2 缓存（TTL + LRU + 字节记账）

- 三桶：报价（按 instrumentId，≤128）、分时（按 instrumentId+range，≤32）、日历（≤4 份：today/tomorrow/
  week/关键字组合）、快讯（≤4 页，每页 ≤200 条，最新在前）。上限值来自总纲 §6，改动须三处同步。
- 命中判定：`now - fetchedAt < ttlMs`；TTL 按场景取总纲 §6 表（芯片=base 秒、自选 120s、选中分时 30s、
  迷你图随分时、日历 6h、快讯 5min、快讯搜索 10min 按关键词键）。场景由 demand 的 capabilities +
  `priority`/`visibility` 推导：`background` → TTL×4；`hidden` → 不采集。数据源准入条款更严时从其值；没有条款的源按这里的默认值执行。
- LRU：读命中与写入都触达；驱逐按最久未触达（区别旧草案的「最旧 at」）。
- 字节记账：写入时按 `Buffer.byteLength(JSON.stringify(entry))` 记入桶账本（异步分片计算，避免 >50ms
  同步块，总纲 D15）；L2 + last-good 合计 > 5MB 时先驱 L2（最久未触达），仍超限再驱 last-good（最久未触达），直至回限——保底数据比可再取的新鲜缓存更该留。
- `refresh(scope)` 绕过 L2 TTL 但仍写回；命中结果 `timing.fetchedAt` 保留**原始抓取时间**，不刷新；
  `quality.status` 与 `missingFields` 回放入缓存时的值（partial 报价不会在 TTL 内变成 ok）。
- 键的组成必须覆盖所有「装配时的本地过滤」参数：`calendar.economic` 的键是 `range|keyword|minImportance`
  （过滤后的结果才进缓存，键里漏掉 `minImportance` 时不同重要性的查询互串结果集）；分时键是
  `instrumentId|range|points`（同上，ADR D23）。
- **`qualityRequirement=fresh` 的命中判定（2026-12-06 补，ADR D23）**：L2 命中路径必须读 `qualityRequirement`
  ——`fresh` 查询只接受命中结果 `freshness="live"` 且未过 live 阈值；`delayed/stale/unknown` 的缓存对 fresh
  查询视同未命中（走候选链取新数据），候选全不满足时按既有 fresh 规则回 `stale`/`unavailable`，**不得把
  过期/延迟缓存标成 fresh 交付**。不带 fresh 的查询行为不变。命中结果的 `timing.fetchedAt` 始终保留原始
  抓取时间（既有规则）。

### 2.3 last-good

- 写入：每次**成功**结算（`quality.status ∈ {ok, partial}`）写 `(capability, instrumentId) → {data, timing,
  generation}`；失败（任何 error.code）**不写、不清、不更新时间戳**（工作包 R04：错误不得清空行情/日历）。
- 读取：仅当本轮全部候选失败时返回，`quality={partial, stale}`、`error` 带失败原因；请求方
  `qualityRequirement=fresh` 时拒绝回 last-good，返回 `error.code=stale`。
- 清除：仅三种——资产从目录移除、用户 `cache.clear` 动作、`dispose()`。`disable()` 只冻结保留（总纲 §4.1）。
- 容量：每 `(能力, 资产)` 1 份，计入 5MB 总量（§2.2）；A 阶段不持久化 last-good（总纲 §5.8）。

### 2.4 三态熔断（移植 DSA `CircuitBreaker`，键扩维）

- 键：`(providerId, capability, market, credentialProfile)`；A 阶段 credentialProfile：金十=唯一用户档，
  免费源=`"anon"`。`market` 维取资产的 `exchange`（OTC / NYMEX / SSE …，`mktInstrumentMarket`），没有资产的
  能力（日历、快讯）为 `global`——一个市场连败开闸不牵连同一数据源的其它市场；`health()` 对同一
  `(providerId, capability)` 跨市场取最差的一个（`breaker.snapshotsWithPrefix`）。
- 状态机：CLOSED --连续 **3** 次瞬时失败--> OPEN --冷却到期--> HALF_OPEN --探针成功（计第 1 次有效结果）--> PROBING
  --再 **1** 次有效结果（稳定期共 **2** 次）--> CLOSED；探针或 PROBING 任何失败/超时/取消 --> OPEN（冷却重启）。
  「瞬时失败」= `timeout/network/http/parse/invalid_data`（契约分册 §7）；`unsupported/unconfigured/
  budget/cancelled` 不计；`auth`/`quota`/`rate_limit` 走各自冻结，不进本计数。
  **CLOSED 态的真实上游超时按瞬败计数**（2026-12-06 澄清，ADR D21；连续 3 次 → OPEN，与「瞬时失败」清单
  一致）——`recordInconclusive` 只用于两类本地语义：半开/PROBING 态的超时与取消（转回 OPEN），以及排队
  未发、用户取消、`deadline-exhausted` 这类「没到上游」的结算；到达上游的真实 timeout 在 CLOSED 态绝不能
  漏计（否则连续超时永不熔断）。
- 冷却：60s 起，每次失败后 ×2，上限 30min，加有界抖动 `jitter() × 0.1 × cooldown`（`deps.jitter` 注入，
  测试注 0 复现）。OPEN 期间该键直接 `unavailable`（`detail="circuit-open"`），不发请求。
- HALF_OPEN **只放行一个探针**；其余请求在该键上排队或回退下一候选，不得并发探测（半开竞争由 MC-SVC
  用例锁定）。DSA `record_inconclusive`（超时/取消转回 OPEN）语义保留。
- **探针槽位不会泄漏**：路由器在 `gate()` 放行探针之后、发起之前退出的每条路径（凭据缺失 / 预算 / deadline /
  取消 / 所有权自证不过）都 `releaseProbe()` 归还槽位——不计失败、不升冷却。熔断器另有**探针租期** 30s
  （`MKT_LIMITS.breaker.probeLeaseMs`，远大于单请求总 deadline）：放行后超期仍没有回写，即按「探针丢失」
  重新放行一个探针，同样不计失败、不升冷却。没有这两层时，该键会永久停在 `probeBusy`（独立审查 A-02 / B-01）。
- `auth` 冻结：到 `setCredential(profileId, …)` / `applyConfig` 变更该凭据档才解除；变更即该档代际 fence，
  **不重置真实服务端限额**（总纲 §4.1 硬规则）。
- `quota` 暂停：进入后无自动解锁锚点——旧草案「北京时间次日 0 点自动解除」**删除**；恢复条件仅两个：
  凭据变更、或诊断页 `probe` 动作用户显式触发（有界、记数）。恢复后首个结果照常过校验。
- **诊断探测 `service.probe(providerId, capability)`**（挂载层 `probe` 动作 → `L.probe` → 本方法）：
  只对指定的 `(provider, capability)` 发一次请求，候选链只含该源（仍须已启用且声明了该能力；未准入的源
  不在登记表里 → `unsupported`，不「发一次试试」）。**绕过**熔断 OPEN 与 `quota` 暂停——这是 `quota`
  暂停的第二条恢复路径（上游额度恢复而凭据未变时，只有它能解锁）；**不绕过** `auth` 冻结、`rate_limit`
  冻结、本地预算、并发闸与 deadline（这些闸门拦下时零请求，回 `unavailable`）。探测成功即解除该凭据档的
  `auth` / `quota` 冻结并回 CLOSED；失败照常规记账，且**不拿 last-good 顶替**（`data:null` + 真实错误码）。
  冷却 60 秒内重复触发回 `rate_limit`（带 `retryAt`），不让诊断页成为绕过限流的口子。可探测能力：
  `quote.latest` `chart.intraday` `calendar.economic` `news.feed` `news.search`（前两个取默认自选里该源
  声明的首个资产）。网关协议没有 `probe` 动作：**peer** 实例的探测按普通 `query` 代理到 owner（无绕过，
  `providerId` 不外发），只作连通性诊断。
- **清缓存 `service.clearCache()`**：同步、幂等，清 L2 与 last-good；不动本地日预算、不动熔断状态、不发请求。
- `rate_limit`：冻结到 `Retry-After`（缺省 60s），`error.retryAt` 带回；到期自动回 CLOSED 计数清零。

### 2.5 调度与需求

- **自续约定时器**：所有周期行为在任务结算后 `setTimeout` 续约；禁止 per-pane / per-subscriber
  `setInterval`（总纲 §6、D15）。`disable()`/`dispose()` 同步清空全部待触发定时器。
- 需求租约：`demand.expiresAt` 过期即回收，不再为其排程；`unsubscribe` 立即回收；订阅数 ≤64。
  **视图需求的供给语义（2026-12-06 补，ADR D28，V3.1 P1-08/E01）**：
  - `subscribe(demand)` 遇 `SVC_SCHEDULABLE` 之外的能力（如本地 `instrument.search`）**过滤后接受**，不再
    整体返回 `null`——挂载层实发七能力 demand 会被整体拒掉，视图需求从未成功；过滤后为空才返回 `null`；
  - 调度展开时 `quote.batch` 的查询参数带 `params.instrumentIds`（**数组**），不是逐 id 的单资产查询——
    `collectDue` 只发单 `instrumentId` 会让路由器按「batch 无 ids」整批 `unavailable` 并触发停滞降频；
  - 挂载层（E）发需求用**有界租约**：`expiresAt = now+60s`，视图存续期间每 30s 续约一次，`onDidClose`
    停止续约与退订；宿主没有视图可见性事件（架构分册 §3.2 只有 `onDidClose`），「hidden 停排」暂不可达，
    如实记为宿主能力缺口，不伪造可见性；
  - chip 与 view 的重叠需求在挂载层合并为一个 subscriber（capabilities 并集、ids 并集），调度层
    `cap|id` 键去重保持不变。
- 优先级：`priority=0`（前台）先于 `1`（后台）；并发闸内 FIFO，避免饥饿（每轮至少让 1 个名额给后台）。
- 并发闸：全局 4、单源 2，计数覆盖 UI / MCP / 手动刷新；手动 `refresh()` 不绕过（总纲 §6）。
  **排队队列硬上限 64**（2026-12-06 补，ADR D22；复用 `MKT_LIMITS` 登记新上限，改动须三处同步）：队列满时
  新请求即时回 `unavailable`（`detail="queue-full"`）并计入诊断，不入队无限等。
  **waiter 可取消、有绝对到期**（同 ADR D22）：入队 waiter 携带 `deadlineAt` 与 `AbortSignal`；等待期间取消
  或到点（总 deadline 含排队）即从队列**移除**并即时结算（`cancelled` / `unavailable`+`deadline-exhausted`），
  不得等闸位腾出才结算；出队取得闸位后先复查取消再计算 remaining（既有 MC-SVC-17 语义保持）。
  **reserve 与计数同临界区**：并发闸的占位（reserve）与预算/指标计数落在同一段同步代码内完成，不跨 `await`
  ——「先看余量、发起才计数」的两段式允许最多并发数级别的小幅超发，改为取得闸位的同步段内一并计数。
- deadline 传递：`query` 入队即起 10s 总预算；出队时计算 `remaining`；单请求超时 = `min(5000, remaining)`，
  传给 transport（MC-XPORT 锁定）。剩余预算不足以完成一个最小请求时直接回 `unavailable`
  （`detail="deadline-exhausted"`），不发起注定超时的请求。
- 降频：`hidden` 暂停；`background` TTL×4；同一资产连续 3 次刷新 `providerTimestamp` 无前进 → 间隔 ×2，
  上限 15min，时间戳恢复前进立即还原（fake clock 用例锁定）。
- 睡眠恢复：检测到时钟大步进（now 跳变 > 60s）后合并到期的排程为一次，**不补发积压**。

### 2.6 路由与回退

- 候选链 = registry 中 `admission="APPROVED"` ∧ 声明该 capability ∧ 覆盖该资产（market×capability 精确
  匹配，契约分册 §4）∧ 未被熔断/冻结 ∧ 预算未超 ∧ 并发闸有位；截断到前 **3** 个。
- **BatchPlanner（`quote.batch` 的核心扩展点，2026-12-06 新增，ADR D20，取代「要求单源覆盖全部 ids」的
  旧链路）**：输入 `instrumentIds`（1..32）+ 总 deadline；规划器按「声明 `quote.batch` ∧ 覆盖该资产 ∧
  已准入已启用」把 ids **按源分组**，每组 ≤ 该源 manifest 上限（≤32）发起一次批量请求；组间在并发预算内
  并行，组内失败只让**该组**走下一候选（候选上限 3 按组独立计），成功项保留。熔断仍按
  `(provider, capability, market, credentialProfile)` 逐市场记分。输出按输入**首次出现顺序**逐项信封；
  逐项独立 `source/timing/quality/error`（**批量质量逐项算，不用「批内最新时间」代表全体**，ADR D23：
  每项的 `freshness` 按该项自己的 `providerTimestamp` 与阈值判定，批次信封只汇总最差状态用于整批展示，
  消费方要逐项读）；未知 id 只让该项 `unsupported`，不影响其它合法 id；整批输入 schema 非法才整批拒绝。
  合成夹具断言请求次数（混合三资产 = 2 次 HTTP）与原序。
- 逐个尝试：成功 → 归一化（校验/清洗/`null` 化）→ 写 L2 + last-good → 返回；瞬时失败 → 记 breaker、
  试下一候选；`budget` → 静默下一候选；`auth`/`quota`/`rate_limit` → 冻结后下一候选。
- 链尾：有 last-good 回 last-good；无 → `unavailable`（`detail` 记最后一个上游错误码）。
- `fallbackFrom` 记录见契约分册 §5。`chart.sparkline` 不走路由：取 `chart.intraday` 结果按 `buckets`
  等距降采样（取每桶最后一点），同一数据源，跨源禁止。两者共用 L2 键与 last-good，里面**始终存完整的分时点**，
  降采样只在三个出口做（缓存命中、新鲜结果、回 last-good）：降采样后的点一旦写进共享键，分时图在 TTL 内
  就只拿到十几二十个点。
- **逐候选 epoch fence（2026-12-06 新增，ADR D24，取代「按链级坍缩凭据档记录 fence 快照」的旧口径）**：
  每个候选在发起前记录**实际源 + 实际凭据档**的 epoch 快照（混档候选链逐候选记录，不再把链上多档坍缩成
  `anon` 一个键）；结算（缓存写、last-good、熔断记分、事件投递、返回给调用方）前逐一校验「该源该档」的
  epoch 与发起时一致，不一致按旧代丢弃——旧成功/旧失败都不写任何状态。`applyConfig` 禁用单个源时：该源
  epoch bump **并中止该源的在途与排队请求**（其它源不受影响；全量 `disable()` 仍中止全部）。换凭据 /
  `setCredential` 的 fence 语义不变（该档代际 fence），但因快照逐候选记录，混档链下的 jin10 在途候选同样
  被覆盖。

### 2.7 质量计算

- `freshness`：见契约分册 §8（Δ 阈值 120s / 10min；分时取最新点时间为 providerTimestamp）。
- `marketStatus`：A 阶段恒 `unknown`（无交易时钟，诚实标注）。
- `missingFields`：按能力列出缺失的契约字段名（如 `["volume","previousClose"]`）；`warnings` 收脱敏码
  （`mixed-interval`、`unit-unverified`、`circuit-open`、`deadline-exhausted` 等）。
- `providerTimestamp` 缺失 → `freshness="unknown"`，绝不填 `fetchedAt`。

### 2.8 本地日预算

- 计数口径：**按真实出网 HTTP 计**（2026-12-06 修订，ADR D22，取代「每次 execute 算一次、数据源内部翻页算
  一次」的旧口径——工作包 V31-06 要求重定向与二次请求也扣，翻页/重定向漏计会让限额被低估 2–3 倍）：
  transport 层逐 HTTP 计数（`httpAttempts`，含重定向跳、数据源翻页、协议握手请求），预算在每次真实 HTTP
  发起前检查并占用；`providerExecutions`（adapter execute 次数）单独计数只进诊断，不参与限额。同步临界区
  内「检查+占用」一次完成（§2.5 同款纪律）。
- 键 =（provider × capability × UTC+8 日）。换日锚点只前进不后退：系统时钟回拨到前一天时继续按已记的
  那一天计数，否则当日预算会被清零重计。
- 上限（总纲 §6）：全局 5000/日；jin10 quote 50 / intraday 30 / search 30；免费源每能力 3000。
- 超限：抛 `budget` 内部码 → 路由静默让位；链尾并入 `unavailable`。预算不是服务端余额，仅本地让位。
- 持久化：`deps.budgetStore` 可选 `{load, save}`（A 阶段默认内存，不落盘——行情载荷不持久化不变，
  计数属可持久化的本地计数）；换凭据**不清零**；换日锚点 **UTC+8 自然日 0 点**（继承旧实现；
  若日后取得金十真实 reset 规则，以准入记录更新本条）。

### 2.9 事件与订阅推送

- `onEvent(evt)`：`{type:"update"|"quota"|"auth"|"circuit"|"schedule", capability?, instrumentIds?,
  providerId?, at, generation}`；按订阅者的 demand.capabilities 过滤后投递；旧 generation 的事件丢弃。
- **服务层的 `generation` 是服务自己的计数**（`enable` / `applyConfig` / 凭据档 fence 时自增），与选举代际
  （描述符、网关握手、`L.state().generation`）不是同一个数。`createMarketLifecycle` 的事件出口（总纲 §4.1b 的
  `L.onEvent`）因此不比较这两个数：是否「旧代」按**发出事件的服务实例**判定——`fence` / 失去所有权后
  `service` 置空或换成新实例，旧实例的迟到事件丢弃；转发时把 `generation` 改写为选举代际。拿
  `evt.generation` 与选举代际直接比较，会把真实服务发出的事件全部丢掉（真机实证：服务代际 2、选举代际 1）。
  健康快照同理：`L.health()` 与网关 `health` 应答里的 `generation` 都是选举代际，不是服务层自己的计数。
- 多订阅者共享同一查询（SingleFlight）只发一次上游，但每个订阅者各收一次事件；视图据此 `view.notify`，
  页面单飞重拉（总纲 §4.3），引擎不直接推页面。
- `disable()`/`dispose()` 后不再发出任何事件；迟到结算不产生事件。

### 2.10 `health()` 指标

`HealthSnapshot` 形状见契约分册 §3。延迟 P50/P95 用 256 容量环形样本（成功请求的上游耗时，含排队外
的网络+解析段）；**零样本 → `null`**，明确「无数据」，不用 0 冒充。providers 数组含每个已登记源的
admission、熔断态、预算用量与下次探测时间；全部字段脱敏。

## 3. 产物与命令行

`market-engine.cjs` 导出（加载期零副作用）：

```js
module.exports = {
  VERSION,            // 引擎版本（本模块自有，不进 overlay.js 的代际台账）
  PROVIDER_ADMISSION, // 准入登记的只读快照（冻结数组），供挂载层在模块关闭时显示数据源准入状态
  PROTOCOL_VERSION,   // 网关协议版本，当前 1（总纲 §4.2 的 "v":1）
  createMarketLifecycle,  // (deps) → L（总纲 §4.1b 的全部方法，含 clearCache）：owner 选举 + 引擎装配 + 网关
  connectGateway,         // (endpoint, {auth, role, instanceId, timeoutMs}) → 一次性客户端 {hello, request, close}
};
```

- `connectGateway` 是**一次性**客户端：握手 → 单请求 → 服务端关闭（总纲 §4.2）；非 owner 实例与 MCP 都走它，
  没有第二采集路径。
- 命令行（只有两个，读环境变量的入口不存在）：
  - `node market-engine.cjs --selftest`——**离线**自检：分片拼接完整性、16 错误码表完备性、类型清洗纯函数
    抽测、准入登记 fail-closed 断言（没有显式启用的源时 provider 注册数 = 0、任一 query 返回 `unavailable`
    且零网络调用）。退出码：0 通过 / 2 失败。零联网、零写盘。
  - `node market-engine.cjs --health --dir <market 目录>`（或 `--socket <端点路径>`）——经网关握手（`role:"peer"`）发 `health` 动作，
    打印 JSON（不进日志脱敏 `mktScrubText`——那会把输出截到 200 字符；`JSON.stringify` 自身已转义控制字符）；网关不可达 / 认证失败 / 代际不符分别退出码 3 / 4 / 5。**不绕过网关直连引擎**。

## 4. 迁移清单

### 4.1 旧分片函数 → 新模块

处置：保留 / 改造 / 重做 / 删除。旧片号指 `src/market/0N-*.cjs`（S2 删除）。

| 旧（片.成员） | 新模块 | 处置 |
|---|---|---|
| 00: MARKET_HOSTS / MARKET_JIN10_URL / mktOwn | core/00-const | 保留 |
| 00: MARKET_TTL / MARKET_LIMITS（8s、256KB–1MB） | core/00-const | 改造（场景化 TTL 表；2MB / 5s / 10s / 5MB / §6 条目数） |
| 00: MARKET_DAILY_BUDGET（50/30/30） | core/00-const | 改造（＋全局 5000 与免费源 3000） |
| 00: SourceError / mktErr（16+1 旧码） | core/01-errors | 改造（16 统一码 + `detail`；transport 细分码降级为 detail） |
| 00: mktNum / mktRound / mktDecimals* / mktNormalizeQuote / mktNormalizeBar | core/02-types | 改造（新类型形状；decimals 移出 Quote） |
| 00: mktNextBjMidnight / mktBjStamp / mktBjDay | core/03-time | 保留（预算换日用；熔断不再依赖） |
| 00: mktIsQuotaText | providers/04-jin10 | 保留（配 quota 暂停） |
| 00: mktDecodeGbk / mktParseJson | transport/03-decode | 保留（parse 错误脱敏再收紧：不回显响应体原文） |
| 01: MARKET_CODES / MARKET_SHORT / mktNameOf / mktNormCode / mktParseCodes / MARKET_SINA_MAP / MARKET_SINA_MIN_SYMBOL / MARKET_TENCENT_MAP | core/04-instruments | 重做（Instrument 目录 + providerSymbols + 等价判定；坑点注释逐字保留进契约分册 §4） |
| 02: mktIpParseV4/V6 / mktIsPublicIp / mktIsFakeIpV4 / mktRawUrlProblem / mktAssertAllowedUrl | transport/00-url、01-dns | 保留 |
| 02: mktMakeGuardedLookup / mktHttpsTransport / mktReadBody / mktFetchBounded | transport/02-http | 改造（deadline 传递、`Retry-After` 头采集、宿主代理 D13、异常分片防 >50ms） |
| 03: mktParseHf / mktParseFx / mktParseRt / mktParseQt / mktParseMinRow | providers/01–02 解析器 | 保留（纯函数，测试直接注入原始行） |
| 03: SinaSource/TencentSource `.kline` 现价填 OHLC 段 | providers/01–02 | **重做**（IntradayPoint；腾讯 m5 只取 close/volume 转 point + `mixed-interval`） |
| 03: SinaSource / TencentSource / EastmoneySource 门面 | providers/01–03 | 改造（manifest 声明、execute 统一签名、NewsItem/NewsPage、importance=null） |
| 03: 东财游标字符集白名单 | providers/03 | 保留 |
| 04: mktJin10Create / mktSseExtract / mktRpcFromBytes（MCP 客户端 + 两层 Token 清洗） | providers/04-jin10 | 保留（首次真实请求前接 `tools/list` 比对） |
| 04: Jin10Source `_used/_count/_wrap`（预算） | services/02-budget | 改造（跨源全局预算 + 发起即计保留） |
| 04: mktJin10MockCreate；06: mktMock* / mktCreateMockSources / mock 源对象 | tests/market/fixtures/ | **删除出生产代码**（D14：Mock 只在测试目录） |
| 05: createSourceManager chain / withFallback / disable / sourcesInfo | services/04-router | 重做（manifest×准入筛选、候选 3、fallbackFrom、三态熔断接入） |
| 06: inflight 合并表 / evictOldest / quotes / klines / calendarCache / flashStore | services/00-cache | 重做（L1 键含 generation+credential、L2 LRU+字节记账、last-good 独立桶） |
| 06: generation / isCurrent / setApiKey / stop 的代际 fence | services/05-facade | 保留语义（迁 `setCredential` / `disable` / `dispose`；M26 系列用例迁移） |
| 06: refreshQuotes / kline / calendar / flash / snapshot / hasFreeKline 门面 | services/05-facade | 重做（总纲 §4.1 的 query/refresh/subscribe/health/applyConfig/setCredential） |
| 06: `--smoke` 命令行与 `JIN10_API_KEY`/`JIN10_MOCK` 读取 | lifecycle/NN-cli | **重做**（`--selftest` 离线 / `--health` 经网关；环境变量读取删除，D14） |
| —（无对应物） | services/01-breaker、03-scheduler、06-metrics；gateway/*；lifecycle/* | 新增 |

`scripts/build_market.py`：改造——SRC 遍历改为六个子目录按固定顺序拼接、TARGET 改
`plugins/zcode-token-usage-statusbar/market-engine.cjs`；`--check` 语义不变（逐字节一致）。

### 4.2 旧测试 M 系列 → 新编号去向

| 旧用例 | 去向 |
|---|---|
| M01 产物加载零副作用 | MC-LC-01（属 architecture 分册测试计划，此处只登记迁移） |
| M02 产物与分片逐字节一致 | MC-REL-01 |
| M03 / M03b 代码归一 / 原型链 | MC-CORE-01 / MC-CORE-02（改断言到 Instrument） |
| M04 / M05 / M06 新浪 hf_ / fx_s / rt_ 解析 | MC-PROV-01 / 02 / 03（保留，改断言到新类型） |
| M07 / M07c 腾讯 qt 字段序 / 新浪 Referer | MC-PROV-06 / MC-PROV-05 |
| M08 / M08b 腾讯分时解析 / 240 根窗口 | MC-PROV-07 / MC-PROV-08（4h 窗口改 m5 点序列语义） |
| M09 / M09b 东财游标 / 字符集 fail-closed | MC-PROV-10 / MC-PROV-11 |
| M10 缺字段 null 不伪造 0 | MC-CORE-03 |
| M11 / M12 路由 / 回退 | MC-SVC-06 组重写（候选 3 + fallbackFrom） |
| M13 / M13b last-good / 降级不抛 | MC-SVC-05 / MC-SVC-07 |
| M14 / M14b / M14c 额度熔断到北京 0 点 | **重写**：MC-SVC-14（暂停到明确恢复，自动换日解除删除） |
| M15 / M15b 预算让位 / 发起即计 | MC-SVC-24（保留语义，新上限） |
| M16 无凭据降级 | MC-SVC-06b（`unconfigured` 路由跳过） |
| M17 / M17b–h TTL / 合并 / 上限 / 代际键 | MC-SVC-01–04（改造：新 TTL 表、真 LRU、字节记账） |
| M18–M21 白名单 / 重定向 / 私网 / 超限 | MC-XPORT-01–04（保留） |
| M22 / M22b / M22c / M22d Token 清洗 | MC-CORE-10 + MC-PROV-14（保留） |
| M23 mock 四态 | 删除（生产无 mock；四态语义并入 tests 夹具的假 provider） |
| M24 stop 幂等零句柄 | MC-SVC-23 |
| M25 / M25b / M25c 命令行 mock smoke | **重写**：MC-LC（`--selftest` 离线、无环境变量） |
| M26 / M26b–f setApiKey 代际 / 迟到结算 | MC-SVC-22（`setCredential` 同语义迁移，G06 核心） |

## 5. 测试计划（`[MC-域-序号]`，对应总纲 §8）

标题以编号开头；「时钟」列 = 是否需要 fake clock。每组后标注击穿的门禁。

### MC-CORE（资产身份、类型、清洗；G07 G10）

| 编号 | 场景 | 击穿 | 时钟 |
|---|---|---|---|
| CORE-01 | 未登记 instrumentId → `unsupported` 零请求（fail-closed） | G07 | 否 |
| CORE-02 | `__proto__`/`constructor` 作 id/host/参数名不穿透任何查表 | G10 | 否 |
| CORE-03 | Quote/IntradayPoint/CalendarEvent/NewsItem 缺字段一律 `null`，绝不伪造 0 | G07 | 否 |
| CORE-04 | 非有限数（NaN/Infinity/超精度串）→ `null` 或 `invalid_data`，不冒充 0 | G07 | 否 |
| CORE-05 | `changePercent` 百分数口径（-0.17=跌 0.17%）；数据层不写颜色 | G07 | 否 |
| CORE-06 | `providerTimestamp` 缺失 → `null`+`unknown`，`fetchedAt` 不冒充 | G07 | 否 |
| CORE-07 | `tradingDate` 按 market 时区日切；OTC 按 UTC；上游北京时间串正确换算 | G07 | 是 |
| CORE-08 | `index:SSE:000001` ≠ `equity:SZSE:000001`（sz000001 符号可达也不路由） | G07 | 否 |
| CORE-09 | 期货连续 ≠ 现货；USD ≠ USDT（assetType 不同不等价） | G07 | 否 |
| CORE-10 | Token 清洗：原文→`sk-…`，错误/日志/health/snapshot 全出口 | G10 | 否 |
| CORE-11 | `instrument.search` 的 `keyword` 可省略（契约分册 §1）：省略或空白 → 列出目录（`limit` 缺省 20、上限 50），`market` 过滤仍生效；带关键字仍按关键字过滤 | G07 G12 | 否 |

### MC-XPORT（受控传输；G10）

| 编号 | 场景 | 击穿 | 时钟 |
|---|---|---|---|
| XPORT-01 | 白名单外主机零请求；策略拒绝归 `network`+脱敏 detail | G10 | 否 |
| XPORT-02 | 重定向逐跳重验；跳间剥离凭据头；303 转 GET 丢 body；超 2 跳拒 | G10 | 否 |
| XPORT-03 | 私网/回环/重绑定拒；fake-ip 198.18/15 放行 | G10 | 否 |
| XPORT-04 | 响应体 >2MB 流式断开（`too_large` detail） | G10 | 否 |
| XPORT-05 | deadline 传递：剩余 <5s 时单请求超时=min(5000, 剩余)，不超发 | G10 | 是 |
| XPORT-06 | 429 的 `Retry-After` 头采集并回传 `retryAt` | G10 | 否 |
| XPORT-07 | GBK 解码失败不抛未捕获（降级 latin1 / `invalid_data`） | G10 | 否 |
| XPORT-08 | 边界补测（独立审查变异清单）：跳间剥离 `Proxy-Authorization` / `Proxy-Cookie`；307/308 保持 POST 与 body；Retry-After 五位秒数（`86400` → 86400000ms）；CGNAT 上界 `100.127.255.255` 拒、`100.128.0.1` 不在这段 | G10 | 否 |
| XPORT-09 | 真 socket（只连 127.0.0.1 上用例自起的临时 TLS 服务端与假代理）：自签证书在直连与 CONNECT 隧道两条路径上都被拒，并断言握手字节真的经过了隧道（`https.request` 在 `agent:false` 时不认 `options.createConnection`，此前这一跳绕开代理直连、隧道 socket 被晾到超时）；两条路径各有一条关掉校验的对照组 | G10 | 否 |
| XPORT-10 | 逐 HTTP 计数闸（D22）：`call.beforeHttp` 在每次 transport() 调用（含重定向跳/翻页）前回调，预算被拒不发起该 HTTP 并按 `budget` 结算 | G09 G10 | 否 |

### MC-PROV（解析语义、游标、manifest 精确能力；G07 G08）

| 编号 | 场景 | 击穿 | 时钟 |
|---|---|---|---|
| PROV-01 | 新浪 `hf_`：涨跌用 `[7]` 昨收，`[3]` 今开不参与（+2% 不算成 -0.01%） | G07 | 否 |
| PROV-02 | 新浪 `fx_s`：只用 `[5]`；`[10][11]` 禁用；今开 `null` | G07 | 否 |
| PROV-03 | 新浪 `rt_hkHSI` 字段序与涨跌字段 | G07 | 否 |
| PROV-04 | 新浪分时：JSONP 提取、minLine_1d 行解析、升序、只产 IntradayPoint（无 OHLC 字段） | G07 | 否 |
| PROV-05 | 新浪报价与分时请求都带 Referer；403 → `http` 计瞬败 | G07 | 否 |
| PROV-06 | 腾讯 `qt`：`~` 字段序（`[30][31][32]`）、GBK、none_match 跳过 | G07 | 否 |
| PROV-07 | 腾讯分时行解析；`date` YYYYMMDD/空双形态兜底 `qt[30]` | G07 | 否 |
| PROV-08 | 腾讯 m5 仅 sh/sz；close/volume 转点序列 + `mixed-interval` 警告；240 根窗口不被 100 截断 | G07 | 否 |
| PROV-09 | 腾讯 quote.batch 单请求多码逐项归一 | G07 | 否 |
| PROV-10 | 东财 `code!=='1'` 报错；sortEnd 游标；importance=null | G07 | 否 |
| PROV-11 | 东财游标字符集白名单，非法游标 fail-closed 零请求 | G10 | 否 |
| PROV-12 | 金十握手三步 + JSON/SSE 双形态；无效 JSON → `parse` | G07 | 否 |
| PROV-13 | 金十 get_kline count 1–100 钳位、time 终点降序 → 引擎归一升序、100 根/页补齐 | G07 | 否 |
| PROV-14 | 金十 401/403 → `auth`；额度文案 → `quota`；客户端与源两层独立清洗 | G10 | 否 |
| PROV-15 | manifest 精确能力：未声明的 (capability, 资产) 不路由（含腾讯不接 sz000001 个股、金十无 quote.batch） | G07 | 否 |
| PROV-16 | NewsPage 游标绑定 provider：跨源/跨 query/跨代拒用；源切换回首屏 | G08 | 否 |
| PROV-17 | 合法空：日历当日无事件 → `data=[]`+`error=null`；搜索无命中 ≠ 失败 | G08 | 否 |
| PROV-18 | 错误资产（换行错位）/时间倒挂/未来时间/离群过期 → `invalid_data` | G07 | 否 |
| PROV-19 | 新浪 `quote.batch`：多码单请求逐项归一；空串 / 离群行只丢该项；>8 个代码分批；全坏 → `parse` | G07 | 否 |
| PROV-20 | 腾讯 m5 真实跨日形态（320 根 ≈ 7 个 A 股交易日、跨 9 个自然日）：4h/1d 成功、只返回窗口内 240 根、`mixed-interval` 仍在；最新一根距今 >16 个自然日、或窗口内混入离群过期点，才是 `invalid_data/stale-time`（独立审查 B-02；夹具按真实交易时段铺，不再迁就守卫） | G07 | 否 |
| PROV-21 | 休市期间的分时照常返回（三源同一守卫 `provCheckIntradaySeries`；复审 B2-01）：多日休市（最新一点 73h 前，超过旧上限 48h）与长假后（9 天前）不算序列已死，`providerTimestamp` 是上游最新一点；超过 `intradaySeriesMaxAgeMs` 16 个自然日才 `stale-time` | G07 | 否 |
| PROV-22 | 准入门只认精确的 `"APPROVED"`：`REVIEW` / `approved` / 前后空白 / 空串 / `null` / 缺字段一律不登记（配置里显式启用也不行）；对照组精确 `APPROVED` 登记 4 个；`admission` 入参不是非空数组（含空数组）同样一个都不登记，没传才用受审登记表（服务层同口径，MC-SVC-54） | G08 | 否 |

### MC-GW / MC-LC（网关与生命周期；G03 G06 G09 G10）

网关与生命周期的用例清单在架构分册各节；这里只登记整合期补的回归：

| 编号 | 场景 | 击穿 | 时钟 |
|---|---|---|---|
| GW-14 | 键存在性不被假值骗过：未知键值为 `null` / `0` / `false` / `""` 照样 `bad_frame`；`leaseMs:0` 合法且保留 | G10 | 否 |
| LC-16 | `L.probe`：owner 委托 `service.probe(源, 能力)`；模块关闭 `disabled`；停用后 `no_owner`；peer 按普通 query 代理 | G09 | 否 |
| LC-17 | `applyConfig` 的 `false` / `0` 值补丁不被忽略：MCP 门 `false` 重新拒绝、刷新间隔 `0` 钳到 30、总开关 `false` 同步停机 | G06 G14 | 否 |
| LC-18 | 端点路径超长（架构分册 §3.8 第 3 步；按字节计，中文目录名也算）：不建 `market/` 目录、不监听、不写文件，`state()` 为 `none/failed/endpoint-too-long`；查询不抛 | G06 G10 | 否 |
| LC-20 | 被取代的旧 owner（§5.4 保证链；独立审查 A-01）：端点被移走、继任者在原路径绑定并写下自己的描述符后触发旧 owner 自证失败——继任者的 socket 路径与 inode 原样、描述符不被覆盖成 `released`、继任者网关仍应答；旧 owner 在一个探测周期内以 peer 回归；第三个实例以 peer 加入 | G03 G06 | 是（macOS） |
| LC-21 | 服务层排程路径的所有权自证（§5.4；独立审查 A-03）：引擎把 `upstreamAllowed()` 注入服务，端点被替换后钩子不放行并就地排停止序，服务被 fence，路径上别人的文件不动 | G06 | 是（macOS） |
| LC-22 | 端点路径被非 socket 文件占住：不动它，`none/failed/endpoint_blocked`，不改名、不留监听与定时器 | G03 G10 | 否 |
| LC-23 | 监听退场的占位目录：自己的路径改名挪位并删除后占位（含本进程 pid 标记）、close 后移除；正常停用后目录里没有占位目录与 socket；空目录 / 死进程标记残留选举前自愈，活进程的占位与其它内容不动 | G03 | 否 |
| LC-24 | 选举在途时停用 / 关总开关 / dispose（选举代次，架构分册 §5.2；复审 A2-01）：在途选举作废，不落账 owner（不监听、不写 owner 描述符、零定时器）；停用后立刻又 `activate` 则收尾后按新代次重新参选 | G03 | 否 |
| LC-25 | 回归链发起的选举在途时停用（§5.2「在途选举可作废」；第三轮复审 F1）：作废后不再排回归定时器，继任者随后下线也不重新参选、不落账 owner，状态停在停用时留下的样子，继任者的描述符不动。夹具不依赖修复才加的旋钮：把引擎整体退回修复前的实现，这条也必须变红（第四轮复审 C1） | G03 | 是（注入 `peerProbeMs`） |
| LC-26 | listen 已发起、尚未成功的那一拍关总开关（§5.2「在途选举可作废」；复审 F4）：刚占的端口按退场流程收掉，bind 入口已建好的服务实例停掉，不写描述符，状态停在 disabled | G03 | 否 |
| LC-27 | listen 失败的那一拍选举已被作废（第四轮复审 C2）：不发起端点清理，死 socket 原样留在路径上、不留改名文件，零遗留监听，状态停在 disabled | G03 | 否 |
| LC-28 | `market/` 被预置成符号链接时不启用（目录准备用 `lstat`，不跟随）：链接不动、目标目录里不写文件、权限位不变，`none/failed/unconfigured` | G03 G10 | 否 |
| LC-29 | lifecycle → 真实服务的配置接缝：引擎装配真实服务（真实登记表 + 真实路由器），启动时候选链就是配置里的启用集合；运行期启用一个源 / 改路由经 `L.applyConfig` 即刻改变 `fallbackFrom` 记下的候选顺序 | G03 G06 | 否 |
| LC-30 | 服务已建、角色尚未落账的那一拍（MC-LC-26 的窗口）改配置：配置照常交给服务，恰好一次、内容是合并后的全量配置；随后正常成为 owner | G03 G06 | 否 |
| LC-19 | 超长回退 `m.s`（§3.8 第 2 步）：`<dir>/gw.sock` 放不下而 `<dir>/m.s` 放得下 → 以 `m.s` 成为 owner，描述符 `endpoint` 与之一致；第二实例按描述符连上转 peer；边界：`gw.sock` 恰好等于上限仍用 `gw.sock` | G03 G06 | 否 |
| LC-10 | 事件出口（§2.9）：服务层代际 ≠ 选举代际的事件照常送达、`generation` 改写为选举代际；被替换的旧服务实例（fence 之后）的迟到事件丢弃 | G06 | 否 |

**层间符号约定（整合期定案）**：core 的 `mktIsOwn(table, key)` 是「查表取值」，值可能是 `false` / `0` / `null`；
判断「有没有这个键」必须用 gateway 私有的 `mktGwHasOwn(obj, key)`（拼接作用域内 lifecycle 共用）。拿
`mktIsOwn` 当布尔用曾让 `{enabled:false}` / `{mcpEnabled:false}` 补丁被当成「没这个键」而静默忽略——
模块关不掉、MCP 门关不上；白名单键的值为假时也被跳过。桩装载器（`tests/helpers/market-gw-load.cjs`）
的 `mktIsOwn` 必须与 core 同语义，否则桩测试盖不住这一类缺陷。

**健康快照的 owner 视图**：服务层不知道实例身份。网关的 `health` 应答与 lifecycle 的 `health()` 共用
`mktGwOwnerHealthView(snap, instanceId, gatewayStats)`：补 `role:"owner"`、`owner.instanceId`（描述符里的
实例身份）与 `gateway` 诊断块（快拒计数）。`health` 的 `providers` 只列**已登记**的源——没有已登记的源时为
空数组，准入状态看导出的 `PROVIDER_ADMISSION`（冻结数组，与 providers 层登记表同形状）。

**机器协议输出不进日志脱敏**：`--health` 的 JSON 输出不得套 `mktScrubText`（日志行脱敏：截到 200 字符、
遮盖长 hex），否则输出被截成坏 JSON（MC-PROD-04 锁定）。

### MC-PROD（真实产物集成；G03 G06 G10 G19）

其余 `market-*.test.cjs` 各自装载自己那几层分片、别的层用桩；本组 `require` 构建出来的整份
`plugins/zcode-token-usage-statusbar/market-engine.cjs`，真实的 core → transport → providers → services →
gateway → lifecycle 零桩接在一起跑，锁定「层与层的接缝」。全部离线：用例不启用任何数据源，登记表为空，
任何查询都不碰传输层。

| 编号 | 场景 | 击穿 |
|---|---|---|
| PROD-01 | 导出五个键、整体冻结、准入快照是 4 条记录的数组（新浪 / 腾讯 / 东财 APPROVED、金十 BLOCKED）；加载零副作用 | G03 G19 |
| PROD-02 | 模块关闭零落盘；启用后选出 owner，目录 0700 / 文件 0600；不启用任何数据源时六种查询与四源探测全部拒绝、零上游请求；总开关 `false` 同步停机 | G03 G06 G08 |
| PROD-03 | 真套接字网关：错 token 拒绝；peer 握手 / 健康 / 查询透传；mcp 角色受能力白名单约束（第二道门已删，ADR D34）；停用后不可达 | G03 G10 G14 |
| PROD-04 | 命令行：`--selftest` 退出 0；`--health` 活 owner 0 / 无 owner 3 / 错 token 4 / 代际不符 5；输出不被截断 | G03 G19 |
| PROD-05 | 挂载层 + 真实引擎：文件落在宿主给的隔离数据目录；诊断 / 设置快照自洽；凭据不出任何出口；总开关关闭同步停机；停用后句柄归零 | G01 G03 G06 G15 |
| PROD-06 | 真机缺陷回归（零桩）：真实服务发出的事件经 `L.onEvent` 送达且带选举代际；不带关键字的 `instrument.search` 列出目录全表 37 项、零上游请求；挂载层自选快照的 `catalog` 是全表 | G06 G12 |
| PROD-07 | 自选目录名称是字符串且随快照语言取值（中文「现货黄金」/ 英文「Spot Gold」）——引擎的 `name` 是 `{zh,en}`，原样交给页面会显示成 `[object Object]` | G12 |
| PROD-08 | 端点路径超长（挂载层 + 真实引擎）：不建 `market/` 目录、不新增监听句柄；诊断页 `notes` 给出 `reason=endpoint-too-long`；数据分节按错误降级、自选不造数据 | G06 G10 |
| PROD-W1 | Windows 上行情引擎在具名管道上照常运行（挂载层 + 真实引擎；只在 Windows 上运行）：成为 owner、描述符 / 认证材料落盘、端点为 `\\.\pipe\` 名且可由 market 目录规范形式复算、peer 可连且先核身、错 token 拒绝、退场后描述符 `released` 且管道消失；零上游请求。`MC-PROD-01…07` / `GEN-FLOOR` 两平台都跑；`MC-PROD-08 / 09`（端点路径预算）与 `market-lifecycle` / `market-gateway` 里 socket 文件 / inode 专属的用例在 Windows 上显式跳过并写原因，`MC-LC-W1…W4` 是 Windows 专属的具名管道行为（架构分册 §5.8） | G06 G10 |

### MC-SVC（SingleFlight、缓存、熔断、并发、预算、代际；G06 G08 G09）

| 编号 | 场景 | 击穿 | 时钟 |
|---|---|---|---|
| SVC-01 | 同键并发合并 1 次上游；不同 params / qualityRequirement 不合并 | G09 | 否 |
| SVC-02 | 旧代在途迟到结算不删新代合并键、不写新缓存 | G06 | 是 |
| SVC-03 | TTL 内命中零请求；`fetchedAt` 保留原始抓取时间 | G08 | 是 |
| SVC-04 | LRU 驱逐 + 字节记账 5MB（先 last-good 后 L2） | G08 | 否 |
| SVC-05 | 全候选失败保留 last-good：时间戳不更新、`partial/stale`、错误不清数据 | G08 | 否 |
| SVC-06 | 全失败无 last-good → `null`+`unavailable`；`unconfigured` 源被跳过 | G08 | 否 |
| SVC-07 | 合法空 vs 失败 vs 无范围三分（总纲 §7 表逐行） | G08 | 否 |
| SVC-08 | 连续 3 次瞬败 → OPEN，冷却内零请求 | G09 | 是 |
| SVC-09 | 冷却 60s 起 ×2 上限 30min；jitter 注入 0 时确定复现 | G09 | 是 |
| SVC-10 | HALF_OPEN 单探针；并发请求不产生第二探针（半开竞争） | G09 | 是 |
| SVC-11 | 探针成功后再 1 次有效结果（稳定期共 2 次）回 CLOSED；探针失败回 OPEN 冷却重启 | G09 | 是 |
| SVC-12 | `auth` 冻结到凭据变更；期间零请求、不自动重试 | G09 | 是 |
| SVC-13 | 429 → `rate_limit`，冻结到 Retry-After、`retryAt` 回传、不计瞬败 | G09 | 是 |
| SVC-14 | `quota` 暂停到明确恢复（凭据变更或 probe）；无自动换日解锁 | G09 | 是 |
| SVC-15 | `unsupported` 不计全源故障、不触发熔断 | G09 | 否 |
| SVC-16 | 候选上限 3 截断；截断顺序稳定 | G09 | 否 |
| SVC-17 | 总 deadline 10s 含排队（注入排队延迟后拒绝超发） | G09 | 是 |
| SVC-18 | 全局 4 / 单源 2 并发闸；手动 refresh 同样受限 | G09 | 是 |
| SVC-19 | 32 品种一轮在并发闸下排队完成、不超总 deadline（batch 打包） | G09 | 是 |
| SVC-20 | 多订阅者重复 query 只 1 次上游、各收一次事件 | G06 | 否 |
| SVC-21 | 断网（transport 全 fail）保 last-good，恢复后自动回 live | G08 | 是 |
| SVC-22 | 换凭据代际 fence：旧 Key 迟到成功/失败/额度结算不写新态、不发新事件 | G06 | 是 |
| SVC-23 | `disable()`/`dispose()` 同步中止在途、清定时器、零残留句柄、幂等 | G06 | 否 |
| SVC-24 | 预算发起即计、失败也计；换凭据不清零；超预算静默让位不报错 | G09 | 是 |
| SVC-25 | 事件只推当前代、按订阅者能力过滤；dispose 后零事件 | G06 | 否 |
| SVC-26 | health P50/P95 有界 256 样本；零样本 → `null` 非 0 | G08 | 否 |
| SVC-27 | 降频：hidden 暂停 / background TTL×4 / 时间戳停滞 ×2 上限 15min | G08 | 是 |
| SVC-28 | 睡眠恢复（时钟大步进）合并排程、不补发积压 | G08 | 是 |
| SVC-29 | 需求租约 expiresAt 过期回收；unsubscribe 立即生效 | G06 | 是 |
| SVC-30 | 诊断探测绕过熔断 OPEN 发出请求并回 CLOSED；冷却 60s 内再点回 `rate_limit` 且零请求 | G09 | 是 |
| SVC-31 | `quota` 暂停的第二条恢复路径：上游恢复、凭据未变，probe 成功即解除；probe 失败不拿 last-good 顶替 | G09 | 是 |
| SVC-32 | probe 的边界：不绕过 `auth` 冻结 / `rate_limit` 冻结 / 预算；未登记、未启用、不可探测、模块关闭各自回码 | G09 G10 | 是 |
| SVC-33 | `clearCache` 同步清空 L2 与 last-good；不动预算；零请求；幂等 | G06 | 否 |
| SVC-34 | 探针租期（独立审查 A-02 / B-01）：gate 放行探针后一直不回写——租期 30s 内其余请求 `probeBusy`，超期重新放行探针；丢失的探针不计失败，冷却不升级（60s×2 而不是 ×4）；重新放行会刷新租期起点 | G09 | 是 |
| SVC-35 | 所有权自证钩子（独立审查 A-03）：`upstreamAllowed()` 不通过时零上游、按 `cancelled` 结算、不计预算；gate 之后退出的探针槽位立即归还，下一次请求立即可作为探针发出 | G06 G09 | 是 |
| SVC-36 | 探针槽位归还——凭据缺失这条提前退出路径：清掉凭据的请求不占探针位，恢复凭据后立即能探测 | G09 | 是 |
| SVC-37 | 探针槽位归还——预算用尽这条提前退出路径：被预算挡下的请求不占探针位（键回到 OPEN），换日后在租期内立即能探测 | G09 | 是 |
| SVC-38 | `calendar.economic` 缓存键带 `minImportance`：重要性 ≥5 / 不限 / ≥3 三个查询各得各的结果集，同键命中缓存 | G06 G09 | 否 |
| SVC-39 | sparkline 与分时图共享缓存与 last-good：分时图先取 → sparkline 命中并降采样；sparkline 先取 → 分时图仍拿到完整 240 点；上游失败后两者回 last-good 的形状各自正确 | G06 G09 | 否 |
| SVC-40 | L2 命中回放 `status` / `missingFields`：partial 报价命中后仍是 partial | G06 | 否 |
| SVC-41 | 预算边界：全局计数恰好到上限即无余量（含不设单项预算的能力）；时钟回拨不清零、真正换日才清零；恢复非今日的快照作废 | G09 | 是 |
| SVC-42 | 熔断器：`parse` 连续 3 次开闸；`resumeProfile` 只解冻指定的凭据档 | G09 | 否 |
| SVC-43 | 缓存：未到期 1ms 仍命中、恰好到期即过期；惰性过期归还字节记账 | G06 | 否 |
| SVC-44 | `qualityRequirement=fresh` 且全部候选失败：有 last-good 也拒绝回退（`stale`）；不带 fresh 的同一查询回 last-good（对照） | G06 G09 | 否 |
| SVC-45 | 熔断键的 `market` 维：一个市场连败开闸不牵连同一数据源的其它市场；健康快照跨市场取最差 | G09 | 否 |
| SVC-46 | `applyConfig` 的 `routes` / 启用状态即刻生效（重建登记表）；不带 `routes` 的补丁保持现状；只能重排已登记的源；真实适配器下 `query()` 的候选顺序跟着变（启动后才启用的源进入候选链，停用后退出） | G06 | 否 |
| SVC-47 | `news.search` 的 `range` 是本地过滤：24h / week 只留窗口内的条目，没有发布时间的条目保留；不带 range 不过滤 | G06 | 否 |
| SVC-48/49 | （既有）chart.ohlc 引擎可答基线与日期语义 | G08 | 是 |
| SVC-50–54 | （既有）日K校验/独立桶/tradingDate/命中回放新鲜度/准入入参 fail-closed | G08 G09 | 否 |
| SVC-55 | 手动刷新完整 spec 透传（D19）：watchlist ids 入 params、空自选 `[]`、quote 缺 id `invalid_data` 零请求 | G08 G09 | 否 |
| SVC-56/57 | 快讯游标句柄化（D17）：三页句柄、末页 null、句柄不含上游 token、陌生句柄回首屏+`reset:true`；注册表 129 条 LRU 挤出、31 分钟 TTL、clearCache 同步清、换代际失效 | G08 G09 | 是 |
| SVC-58 | 分时出口逐点有限性校验（P1-01）：非有限 price 丢点、全非法 `invalid_data` | G07 G08 | 否 |
| SVC-59 | CLOSED 态真实超时计瞬败（D21）：3 次 timeout → OPEN 零请求；排队取消/deadline-exhausted 不推进 | G09 | 是 |
| SVC-60–64 | 队列与预算（D22）：排队取消即时结算；上限 64 满即 `queue-full`；一次 execute 翻页 2 次 HTTP 计 2 次；闸位+计数同临界区 hammer；gates 绝对到期单元 | G09 | 是 |
| SVC-65–67 | BatchPlanner（D20）：混合三资产 2 次 HTTP+原序+逐项信封；单项失败仅该项回退；未知 id 单项 unsupported、>32 整批拒 | G07 G09 | 否 |
| SVC-68–70 | 逐候选 fence（D24）：混档链换 jin10 凭据旧结果不写不发不记；旧代失败不推进熔断；单源禁用只中止该源在途 | G06 G09 | 是 |
| SVC-71–73 | 缓存键与 fresh（D23）：分时键含 points 双向不互串；delayed 缓存对 fresh 查询视同未命中；批量逐项时效、批次汇总最差 | G08 G09 | 否 |
| SVC-74 | subscribe 过滤不可排程能力后接受（D28）：七能力 demand 返回有效句柄+filtered；排程 quote.batch 带 `params.instrumentIds` 真出数 | G06 | 否 |

故障注入覆盖核对（qa/TEST_PLAN 要求的逐项落点）：429/Retry-After→SVC-13/XPORT-06；401/403→PROV-14/
SVC-12；500→SVC-08（http 瞬败）；超时→XPORT-05；合法空→PROV-17/SVC-07；无效 JSON→PROV-12；schema
drift→PROV-18/SVC-15；错误资产→CORE-08/PROV-15/18；非有限数→CORE-04；错误时间→CORE-06/07、PROV-18；
过期值→SVC-03/05（stale/delayed 判定）；超大 payload→XPORT-04；源不支持→SVC-15；额度耗尽→SVC-14；
恢复→SVC-11/14/21；晚返回与取消→SVC-02/22/23；多订阅者单上游→SVC-20；断网 last-good→SVC-21；换 Key
代际→SVC-22；关闭中止→SVC-23；半开竞争→SVC-10；旧 Key 回包不污染→SVC-22；32 品种排队→SVC-19；探针槽位→SVC-34/35/36/37；
所有权自证钩子→SVC-35/LC-21；多日窗口的过期判定→PROV-20；休市分时→PROV-21；选举在途停用→LC-24/25/26/27。
