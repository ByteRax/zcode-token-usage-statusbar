# 统计详情中心（P4）——历史趋势、百分位与费用覆盖

状态：P4 正式规格（A06 起草，总控裁决 DEC-13，2026-12-02；已实现（v535），代际号见 06 分片台账）。本规格扩展 P3 的 `usage-detail` 查询契约。上游契约：[usage-detail-query.md](usage-detail-query.md)（信封/游标/半开/白名单，下称「查询规格」）与 [usage-detail-center.md](usage-detail-center.md)（下称「中心规格」）；开发包 02 §6、03「P4 历史与高级分析」、05 G2 P4 行。中心规格 §5「不做清单」中 P4.1/P4.2/P4.3 三条随本规格生效解除。

## 0. 不变量（继承 P3 全部硬约束）

1. **默认零历史查询**：四卡 tooltip、状态条、快照泵的查询集合与 SQL 条数不变；本规格全部功能只在详情中心弹框内、用户显式触发（点页签或按钮）时经一次性 `usage-detail` 子进程发生。关闭态零 spawn、零 SQL、零新定时器/监听。
2. **查询形状逐字沿用查询规格**：`usage-detail-<view>` 前缀族、三层信任门（渲染端窗门 → 主进程白名单 → Python 宿主门）、载荷 ≤4KB、limit ∈ {20,50,100}、scope 五枚举、远端 fail-closed、`unavailable` 不回退本地全库。
3. **信封只加键**：既有键名与语义不变；新增字段全部走 §5 的「只加键清单」。`warnings`/`reason` 全枚举（新增枚举值见 §5.3），UI 只做枚举映射文案。
4. **半开区间与时间归属**：全部新查询按完成时刻 `[start,end)` 归属；范围 ≤366 天 clamp + `range_clamped`（查询规格 §4.2 复用）；旧卡 `BETWEEN` 闭区间不动（中心规格 §0 口径注记已覆盖）。
5. **不替换既有口径**：P50/P95 是辅助行，加权均速（`_turn_rate` 同口径）仍是「平均输出速度」唯一主值；费用恒为「当前牌价重算·估算」（D-AUDIT §2），无时点冻结，历史估价不做。
6. **资源纪律**：每视图 SQL 条数上限为硬约束（无 N+1）；20s kill + unref、每窗 ≤2 并发、stdout ≤4MB、页缓存 LRU ≤12 页键含 view——全部照查询规格 §8；Python 3.8 标准库；不读 message/part 正文、不读真实库（开发测试用合成库）。
7. **缓存键隔离**：渲染端页缓存键已含 view，天然隔离；**不接** `_AGG_CACHE/_PROJ_CACHE` 等水位缓存体系（一次性进程无此问题，查询规格 §3）。

## 1. P4.1 趋势视图（view = `trend`）

### 1.1 视图与 scope

- 查询规格 §4.3/§5 的 view 白名单追加 `trend`；action 族新增 `usage-detail-trend`。
- scope 适用：`today | session | project | all_projects`。`turn` scope 不提供趋势（单轮无时间分布）→ 回 `unavailable/scope_unsupported`（新 reason，见 §5.3）。
- 无游标：桶集一次返回（桶数有界，§1.3），`nextCursor` 恒 null、`totalCount` 恒 null（查询规格 §4.4 例外清单追加 trend）。
- 请求 `filters.sort` 仅接受 `time_desc`（唯一合法值）；`q`/`model` 对 trend 忽略并从响应 filters 回显剔除。

### 1.2 桶粒度与边界（本地日历，禁固定步长）

- **粒度选择**：`endMs - fromMs ≤ 48h` → 小时桶；否则 → 本地自然日桶。日桶数上限 366（与范围上限一致）；小时桶数上限 48。超限不可能（范围 clamp 已保证），实现侧仍 assert。
- **边界推导**：复用 `_speed_day_bounds` 同款本地日历边界表先例（perf-lag-reduction.md 规则 20；`_day_start`/`_epoch_ms` 推导 n+1 个本地零点，**禁止 `86400000` 整除**）。小时桶按 epoch 整点（`3600000`）切——epoch 整点无 DST 歪斜，钟点标签用本地时区渲染并随 `meta.tzName` 下发（tool-usage trend 先例：`zusage.py` `_tool_view_trend` 的 `tzName`/`clamped`/points 状态机）。
- **DST**：春跳本地日缺的钟点 → 该钟点桶 `state:"missing"`；秋回重复钟点 → 两个同标签桶按 epoch 序排列，桶身份是 `startMs` 不是标签。跨午夜由本地零点边界表处理，无「会话被拆」概念（按完成时刻归属单桶）。
- **未来/未观测桶**：沿用 tool-usage 桶状态枚举 `observed | explicit-zero | missing | partial`（`zusage.py` `_tool_view_trend` 同名语义：现在所在的桶 = partial；`startMs > asOfMs` = missing，**不画 0**；取数时刻前存在数据窗口但本桶无行 = explicit-zero）。

### 1.3 SQL 预算与行数帽

| 步骤 | SQL | 条数 |
|---|---|---|
| 候选行预检 | `SELECT count(*) FROM model_usage WHERE status='completed' AND completed_at>=? AND completed_at<? [AND scope 谓词]` | 1 |
| 行级取回 | 同谓词 `SELECT completed_at, computed_total_tokens, input_tokens, output_tokens FROM model_usage …`（4 列，无 ORDER BY 无 LIMIT——数量已被预检钳住） | 1 |

- **行数帽 `_TREND_MAX_ROWS = 20000`**：预检 > 20000 → `unavailable/sample_capped`（新 reason），响应 `meta.candidateRows` 给真实行数，UI 提示「缩小时间范围」；**不做近似、不做截断分桶**（部分桶会伪装成完整趋势，比不可用更误导——开发包 03 P4.2「做不到就 unavailable」同款哲学）。
- Python 侧按 §1.2 边界表 + `bisect` 分桶（`_apply_speed_days` 先例）；桶内累加 requests/Σinput/Σoutput/Σtotal。**趋势桶不带费用列**（按桶计价需逐桶分组计价，成本与误导风险大于价值；费用走 cost 页签）。
- status 判定沿用 tool-usage：全部桶 missing/零行 → empty；含 clamped/partial 桶 → partial；否则 ready。

### 1.4 昨日当地同期对比（compare）

- 仅当范围恰好覆盖「今日当地自然日」（today scope 或 `fromMs`=今日零点且 `toMs`=明日零点）时提供：`meta.compare = "yesterday_hourly"`；每小时桶点加可选键 `compareTotal`（昨日同一**本地钟点**标签的桶 total）与 `compareState`（沿用桶状态枚举）。
- 对齐规则按**本地钟点标签**而非 epoch：DST 日昨日钟点集合为 23/25 个，对不上的钟点 `compareTotal`/`compareState` 省略（键缺失=无对比）+ `warnings:["dst_misaligned"]`（一次）。
- 变化率**渲染端计算**：`compareState` 非 observed/explicit-zero、或 compareTotal 与本桶 total 皆 ≤0 时不显示变化率（昨日 0 不产生 ∞/负无穷文案，显 `—`）；昨日 missing 桶不参与。
- 范围非「今日」时不带 compare 键（不做任意范围逐日对比，见 §7 拍板 3）。
- **列的渲染**：「对比昨日」列只在 `meta.compare = "yesterday_hourly"` 时渲染；compare 缺席（范围不是今日自然日）时整列不出现——不逐行写「昨日无数据」，那会把「本范围不做对比」说成「昨天没有数据」。compare 在场而该桶 `compareTotal` 缺键或 `compareState === "missing"` 时才写「昨日无数据」。

### 1.5 信封（只加键）

- `items` = 桶点数组：`{startMs, endMs, label, state, requests, input, output, total, compareTotal?, compareState?}`。
- `meta` 追加键：`bucket`（"hour"|"day"）、`tzName`、`candidateRows`（仅 capped 时）、`compare`（仅今日）、`clamped?`（范围被 clamp 时）。
- `dataTimeRange`/`coverage`/`asOfMs` 语义与查询规格 §6 逐字一致。

## 2. P4.2 百分位与覆盖率（view = `percentiles`）

### 2.1 触发与视图

- `usage-detail-percentiles` 新 action；中心规格总览页签加「计算分布」按钮（**显式二次点击**才发查询，总览默认不带——避免每次打开总览多一次全范围扫描）。
- scope 五枚举全部可用（turn scope = 单轮样本太小，直接走门控显 —，不特判拒绝）。

### 2.2 样本集合（准确有效集合，三集独立）

| 指标 | 候选行谓词（WHERE，与既有 avg 口径逐字同源） | 有效样本判定（Python） |
|---|---|---|
| 速度 tps | completed + `[start,end)` + scope 谓词 + `(query_source IS NULL OR query_source='main_turn')`（子代理 scope 视图另用 `IN ('subagent','workflow_child')`，同 model-detail-avg-tps.md 规则 4 集合） | `usage_stats.row_gen_ms` 窗口非 None 且 ∈ [200ms, 1h) 且 output>0（含 covers 例外；委派 `_shared_row_gen_ms`/`query_first_token_covers` 单一实现） |
| 首字延迟 ttft | 同上（不过滤 query_source 的候选行同一批取回，过滤在 Python 分集） | `time_to_first_token_ms > 0` |
| 耗时 dur | 同上 | `duration_ms > 0` |

- 三集在同一批行上分集，**候选行集 = 完成请求全集**；覆盖率分母 = 候选行数（不是有效样本数）。

### 2.3 nearest-rank 与样本门控

- 排序后最近秩：复用 `_percentile` 单一实现（`zusage.py:6584-6589`，`int(pct/100*n+0.999999)-1`，1-based nearest-rank）；P4.2 不新写百分位函数。
- 门控：速度 P50 需有效样本 ≥5；P95 需 ≥20（开发包默认 5/20）；ttft/dur 同门控。不足 → 该指标键省略（UI 显 —，不显 0、不降级近似）。
- **样本帽 `_PCT_SAMPLE_CAP = 20000`**：候选行预检（1 条 count）> cap → `unavailable/sample_capped` + `meta.candidateRows`；不做加权/近似百分位（开发包 03：近似算法须明示并实测，首版不引入）。

### 2.4 SQL 预算

1 条 count 预检 + 1 条行级取回（9 列：`output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id, duration_ms, time_to_first_token_ms`；SELECT 列表=查询规格 §5 requests 行列的子集，**无 ORDER BY**——百分位不需要序，取回后在 Python 排序）。共 2 条。

### 2.5 信封（只加键）

- `items` = 三行汇总：`{metric:"tps|ttft|dur", sampleCount, candidateCount, p50Ms|p50Tps?, p95Ms|p95Tps?}`（门控未过的指标省略 p50/p95 键）。
- `meta` 追加：`rateCoverage`（= ratedOutput/totalOutput，`usage_stats.aggregate_requests` 同公式同遍历顺序；totalOutput=0 时键省略）、`coversApplied`（provider 集合非空时 true）。
- **不替换加权均速**：响应不含 avg_tps；UI 在分布行上方固定一行「加权均速以总览为准」。

## 3. P4.3 费用覆盖与派生量（cost/overview 页签扩展，零新 view）

### 3.1 匹配层级覆盖（cost 页签）

- `usage-detail-cost` 响应 `meta` 追加 `pricingCoverage`：`{exactTokens, fuzzyTokens, defaultTokens, totalTokens, defaultGroups}`——同一 GROUP BY (model_id, provider_id) 结果在 Python 侧按 `lookup_full` tier 累加 token 占比，**零新增 SQL**（查询规格 §5 cost 视图 1 条不变）。
- UI：cost 页签顶部覆盖条三段（exact/fuzzy/default 占比）；`defaultGroups > 0` → 注记「N 组未匹配牌价，按兜底均价估算（非精确）」；全范围仅 default → `warnings:["pricing_default_only"]`。
- 空模型名组（D-AUDIT 缺口）：详情链行级显「(未命名模型)」行并正常计价入行，不在行级伪造 ¥0.00；金额仍进合计（与旧链总额一致）。

### 3.2 每轮平均费（overview 页签）

- `usage-detail-overview` 响应 `meta` 追加可选键 `perTurnAvgCostUsd`：Σ(有费用值的完成轮费用) ÷ 有费用值的完成轮数；分母 0 或价表缺失/费用关 → 键省略（缺失≠0）。
- 轮费用 = 轮内 completed 行按 (model,provider) 分组计价之和；轮身份 = `(session_id, coalesce(turn_id,''))`（中心规格 §3.1 统计说明同款口径）。**SQL 预算 6→7**（新增 1 条轮级 GROUP BY，组数 ≤ `_COST_GROUP_CAP=200` 超限省略该键 + `warnings:["groups_truncated"]`）——预算上调需实现时同步查询规格 §5 表。
- 舍入序：分项/轮费用复制 `merge_model_costs` 同一舍入序（组内 round 8 位再求和，A06 §3.1）——**强约束**，不引入容差。

### 3.3 价格历史边界

- 一切费用行带 `priceVersion`（pricing-cache `pricing_at`，A06 §3.1 建议的只读访问器落地后透传）+ UI 恒标「按当前牌价估算，非账单」；**价格时间线/时点冻结不做**（D-AUDIT §3-4，迁移另议，出现即违规）。

## 4. 性能与验收

- **EXPLAIN 验证点**（合成库 + 10 万行大夹具，计划文本进测试日志，查询规格 §8 同款）：trend/percentiles 的 count+行级取回两条 SQL；`index_unknown_fullscan` 提示沿用。
- 自动化（合成库，TZ 可注入 `America/New_York`/`Asia/Shanghai` 双时区，先例 rule 20）：
  1. 48h 边界两侧粒度切换正确；小时桶标签与 `tzName` 一致。
  2. DST 春跳日：缺失钟点 `missing`、秋回重复钟点两桶并序、`dst_misaligned` 仅一次；跨午夜行归完成时刻所在桶。
  3. 未来桶 missing 不画 0；当前桶 partial；昨日无数据时变化率显 — 不显 ∞；昨日 0 分母不产生百分比。
  4. 行数帽：20000/20001 两态，capped 响应带 candidateRows、零 SQL 第二条执行（计数断言）。
  5. 门控 5/20：4/5/19/20 样本四态逐指标断言；无效窗口行进覆盖率分母不进样本。
  6. nearest-rank 对拍：与手算 ceil(p·n/100) 序列逐值相等；`_percentile` 单一实现（patch 计数断言）。
  7. pricingCoverage 三 tier token 占比与手算一致；Σ分项=合计（同舍入序）；空模型名行可见且入合计。
  8. perTurnAvgCostUsd：轮费分母=有价轮数；费用关/无价表时键省略。
  9. 全部新键在旧信封消费端忽略不炸（缺键降级矩阵）。
- 实机（CDP）：详情中心内打开 trend/percentiles 无新增错误；关闭态零 spawn；大夹具 p95 < 2s 基线同查询规格 §8。

## 5. 枚举与只加键清单

### 5.1 新增 view/action

`trend`、`percentiles`；`usage-detail-trend`、`usage-detail-percentiles`（本地导出纯在渲染端序列化已加载行，无独立 IPC action，见[usage-detail-export-density.md](usage-detail-export-density.md)）。

### 5.2 信封只加键

`meta.bucket/tzName/candidateRows/compare/clamped/rateCoverage/coversApplied/pricingCoverage/perTurnAvgCostUsd`；桶点与汇总行的行内新键见 §1.5/§2.5。既有键零改动。

### 5.3 枚举扩展

- reason 追加：`scope_unsupported`（turn×trend）、`sample_capped`（trend/percentiles 行数帽）。
- warnings 追加：`dst_misaligned`、`pricing_default_only`、`empty_model_group`。既有 `range_clamped | groups_truncated | turn_fallback | cost_fuzzy | …` 全部沿用。

## 6. 不做清单（出现即违规）

- 四卡/tooltip/状态条任何趋势、百分位、覆盖率查询（含「hover 预取」）。
- 近似百分位算法（t-digest/DDSketch 等）；超帽后的截断分桶趋势。
- 趋势桶费用列；任意范围「逐日对比」（首版仅今日 vs 昨日钟点）。
- 价格时间线/历史账单/时点冻结价表。
- 跨页事务快照声明；把 trend/percentiles 挂进 serve 常驻协议或水位缓存。
- 移动端（无插件请求通道，中心规格 §1.1 同款）与 WorkBuddy 的本规格功能。

## 7. 裁决（DEC-13）

- 超出行数帽 → `unavailable` + warning（不做截断分桶）。
- 百分位按需触发（二次点击 / 独立页签），不进总览默认。
- 对比仅「今日 vs 昨日当地同期」。
- 费用覆盖放 cost 响应 meta，只加键。
- overview 的 SQL 预算由 6 上调到 7，在查询规格同步登记。

## 8. 实现回写（独立 Review 后，2026-12-02；与上文冲突处以本节为准）

- **小时桶数上限**：今日小时轴按 epoch 整点切分、以「当地零点对应的时刻」为起点，半小时 / 45 分钟偏移时区（如 Asia/Kolkata +05:30、Asia/Kathmandu +05:45）的 24 小时窗会得到 25 个桶（首桶跨窗起点，数据归属仍正确）；上限按 48 记是错的，以实际桶数为准。
- **DST 重复钟点**：秋季回拨产生的重复本地钟点**加总**为同一小时桶，不省略；此时 `warnings` 带 `dst_misaligned`（判据：该日存在重复或缺失的本地钟点）。
- **行数帽**：超出 20000 行 → `status:"unavailable"`，`reason:"sample_capped"`（由 reason 承载，warnings 不加枚举）。
- **percentiles 的取行列数**：速度集在 Python 侧按 `query_source` 分出 main_turn 子集，SELECT 多取一列（共 10 列），属 §2.2「准确有效请求集合」的必需。
- **每轮平均费的截断帽**：按轮数（>200 轮省键并带 `groups_truncated`）而不是按分组数；该 warning 会把 overview 判为 `partial`，属规格自身规定。
- **空模型名组**在 `pricingCoverage` 里并入 default 档，并带 `empty_model_group`。
- **昨日同期对比的状态**按昨日桶自身数据判定（observed / explicit-zero / missing），不借用今日窗的起点。
- **趋势轴起点**：非 today scope 取「范围内最早完成时刻所在本地日零点」与「end − 366 天」的较晚者；更早的行不进桶并带 `range_clamped`；范围内无完成行 → `status:"empty"`（不产出空桶）。日桶 ≤ 366、今日小时桶 ≤ 25（半小时偏移时区）。粒度仍按请求窗跨度决定。
- **trend 视图的 status**：任一桶为 `partial`（该桶数据未完整落在窗内）即 `status:"partial"`，与 warnings 的展示质量类映射无关。
