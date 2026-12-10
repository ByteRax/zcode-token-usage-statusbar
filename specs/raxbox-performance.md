# RaxBox Performance 2.0：AI Agent 性能洞察与可观测性

状态：P0（只读审计与契约冻结）依据 `fork/main` 的只读审计与宿主库只读 schema 探针定稿；P1–P7 遵循「先改本规格再实现」。
外部工作包与本规格冲突时以本规格和仓库规则为准；与 [RaxBox Foundation](raxbox-foundation.md) 的不变量冲突时以 Foundation 为先。
本规格只写长期有效的契约、决策与降级口径；逐阶段的证据（基线报告、审查台账、截图、性能原始数据）在仓库外。

## 0. 目标与非目标

目标：在速度 Chip 之上建立本地优先、证据驱动的 Agent 性能洞察能力。四级信息架构：Chip → HUD（悬停／键盘焦点）→ 固定任务面板（点击固定）→ Extension 性能中心（全功能）。能力面：统一查询层、可追溯指标与质量、执行追踪、本地诊断、Goal 监控、脱敏报告。品牌展示名「RaxBox Performance／性能洞察」。

非目标：不改插件技术身份；不重做历史统计（V3 能力整体迁移、不另起一套）；不新建常驻服务、端口、数据库或强制依赖；不自动切换模型／线路、不发模型探测请求、不调用 LLM、不做联网分析；不把浮层自身的帧／长任务观测当作 Agent 执行事件；不承诺因果。

## 1. 不变量

1. **旧身份与默认行为冻结**：插件名、市场名、完整插件 ID、`ZUSAGE_*`／`ZCODE_*` env 族、CLI／MCP 签名与退出码、旧配置键（含显式 `false`）全部不变（Foundation §1）。
2. **速度口径冻结**：请求级生成速度的资格与窗口沿用 `usage_stats.row_gen_ms`（`first_token_at`／`completed_at`／`started_at` + 首块即落章三态规则 + `[200ms, 1h)` 半开界 + `output>0`）。完成态 Chip 继续显示会话加权均速；十档色与模型身份固定配色不变；加权只做 Σ分子÷Σ分母，绝不平均各条速度。
3. **数据只读**：性能查询面一律走 Foundation 严格只读路径（`mode=ro` + `PRAGMA query_only=ON`，无普通连接回退）；只 `SELECT`、参数绑定、有界时间窗与页；坏库、缺列、忙锁明确降级，绝不回落旧连接或新建库。
4. **不采集内容**：默认载荷与导出只含计数、时长、epoch 毫秒、身份枚举与白名单分类。提示词、回复、工具入参与输出、原始错误文案、文件路径、会话标题、待办正文、目标正文、凭据一律不读取、不下发、不导出。
5. **零新依赖**：Python 3.8+ 标准库、原生 JS／CJS；`zusage.py` 保持单文件远端分发；扩展沙箱页自包含、无 CDN；不新增数据库（若确需索引另开 ADR）。
6. **质量正交**：`accuracy` ∈ reported／derived／estimated／unavailable；`coverage` ∈ complete／partial／unknown；`freshness` ∈ fresh／stale／unknown；`capability` 沿用 Foundation 五态。未知与不可用一律 `value=null`，真实的 0 单独保留。性能域的质量枚举是展示投影，不写回 UsageRecord v1。
7. **证据驱动**：宿主给不出的事件不生成；没有 attempt 行不造重试；没有显式依赖不造边；没有计划不造进度与 ETA；请求级 TPS 不等于任务吞吐；并行区间不相加；网络／队列／思考分辨不了时归入等待或未知。
8. **渐进与可回退**：全部新能力在 HUD 模式开关下交付，经典 V3 为默认；未接通的页面不注册入口；域或视图缺席时返回明确的「不可用」形状，不冒充数据。

## 2. 决策记录（ADR）

### ADR-P01 HUD 的请求级数据走独立域与一次性查询，不扩展统计泵热路径

- 背景：现有统计帧已含会话均速、最近有效请求、上一轮聚合；HUD 还需要「最近 N 个可比请求的趋势」「最近一轮耗时构成」「首字基准」，这些是请求级与工具级数据。
- 选项：(a) 在常驻 `serve` 的会话快照里加块；(b) 渲染端只用现有帧；(c) 新域按需一次性查询。
- 裁定：(b) 提供即时主值 + (c) 提供增强块；不取 (a)。统计泵每个节拍为每个想要的会话跑会话快照，把请求级与工具级扫描挂上去会直接抬高既有统计延迟，且帧内层键集被契约棘轮冻结。
- 影响：新域 `domain-performance.cjs` 需要引导层登记（冷文件），运行中的旧引导层在完全重启前不认识该域——HUD 必须在「旧主进程／旧帧」下照常显示主值，只缺增强块，不报错、不空白。
- 验证：旧帧夹具下 HUD 渲染用例；域缺席时动作回执形状用例；部署后按冷文件「待重启」如实报告。

### ADR-P02 指标单事实源在 Python，口径只认 `_row_gen_ms` 一族

- 裁定：全部历史指标（速度、分位、可靠性、区间构成、诊断基准）在 `zusage.py` 内的 `perf` 子命令计算，内嵌单文件、复用 `usage_stats.row_gen_ms`／`_provider_first_token_cover_rules`／`_turn_rate`，远端单文件直跑时走既有内联兜底。
- 说明：`session-stats`／`insights` 里的 `tps`／`genMs` 用 `duration_ms − ttft_ms`，不吃首块即落章规则、不做窗口过滤，是另一套口径。性能域不沿用、不混排；跨表对比以性能域为准并在文档说明。
- 渲染端只做展示投影与实时区间的轻量计算（固定面板的交互选区），与 Python 共用同一组合成夹具对账（手算反例两边都必须逐值相等）。

### ADR-P03 实时投影是旁路 tap，不改 legacy tracker 与既有归约器

- 裁定：性能 tap 以裸订阅挂宿主 store（与 `05-event-reducer-wire` 同款，不经合并批定时器），自带有界缓冲；legacy tracker 的输入输出逐字节不变；既有事件归约器（三种 kind、速率窗；v751 起缺省开）原样保留，性能 tap 只在需要时读取它的速率。
- 沿用 Foundation 语义：`stream.epoch` 换代清状态、`seq` 水位、`event_id` 去重、回填样本不进速率窗、终态粘滞（先到的终态不被迟到的运行态改写）、重试即新流。
- 候选事件契约（工作包 `performance-envelope.schema.json`）只作内部投影的语义来源，不替换宿主契约；宿主给不出的事件不生成（ZCode 实时链路没有请求级开始／首块／结束／重试事件，见 §7）。

### ADR-P04 性能中心是新增的一个原生扩展视图

- 裁定：新增视图 `performance`（`extension-view-performance.js`，内容为自包含 HTML），内部承载八个路由；不塞进既有 `insights`／`context` 页面。
- 理由：两页各有自己的范围语义与契约测试；四级架构只增加一个主要入口；视图内路由只传不透明的允许参数。
- 取数：扩展进程经 `runZusageCli` 调 `zusage.py perf`，与主进程域调同一条命令——Python 是唯一口径。

### ADR-P05 关键路径默认不可得，依赖边只认显式证据

- 事实：父会话的派发工具行与子会话之间只有时间相关，没有外键；显式链接只存在于 `session_task_link`、`workflow_activity`、`dwf_event`，多数安装上没有行。
- 裁定：只有这些表给出显式父子里才建 DAG 并算最长加权路径（同一任务的父容器不重复加子跨度；并行汇合取真正决定后续开始的前置分支）；出现环、悬空边、跨钟一律降级为「慢分支／最后完成」，不从时间相关性推断依赖。

### ADR-P06 设置默认值：经典为默认，显式选择优先

- 裁定：HUD 模式缺省为经典 V3；用户显式选 V4 后才启用。缺字段、损坏值、非枚举值一律回默认；显式选择（含显式选回经典）保留。
- 理由：工作包要求先可选、稳定并对账后才让新安装默认 V4。改默认值是一个常量，但要在取得真实使用证据后由维护者决定并写进发版说明，本次不翻转。
- 不新增同义设置：HUD 模式、实时采样、本地诊断、异常通知（默认关）、导出隐私五项，不与既有开关重叠。

### ADR-P07 远端与 WorkBuddy 明确降级，不冒充本机口径

- 远端：既有远端通道只保证目标机存在单文件 `zusage.py` 并只跑桌面 JSON 查询链；`perf` 对远端范围返回「不支持」并说明原因，HUD 仍能显示统计帧里由远端泵带回的会话级数值并标注范围。不新增远端命令形态。
- WorkBuddy：请求级只有正文 JSONL 的近似响应区间（估算窗口、无首字延迟），独立方法标签、不与解码 TPS 混排；WorkBuddy 浮层是另一套运行时，本次不移植 HUD。
- 未登记宿主：fail-closed（沿用 `unsupported_host` 契约），不显示假数据。

### ADR-P08 线路身份不可得时不宣称「同线路」

- 事实：`model_usage` 没有线路／基地址列。可比分组键 = 宿主 + (provider, model) + 窗口方法与起点 + 请求来源桶 + 计时方法。线路差异规则只在有线路身份的宿主启用，否则标「不支持」。

### ADR-P09 基线稳定红先于新改动修复

- 干净主线的全量回归存在与本次无关的稳定红时，先定责（同机同环境在干净检出复现），测试夹具缺陷单独成提交修复并写明可丢，不在基线红上叠加新改动，也不改期望掩盖产品缺陷。

## 3. 数据链（审计事实）

- **历史链（库）**：宿主 SQLite（`model_usage`、`turn_usage`、`tool_usage`、`session`、`session_target`、`session_task_link`、`workflow_activity`、`dwf_*`、`session_runtime_presence`）→ `zusage.py`。旧出口走 `connect()`（只读连接，WAL 共享内存不可用时有一次普通连接降级，Foundation §1 保持原样）；新出口走 `HostContext`／`open_context()`／`ReadSession`（严格只读、无回退）。
- **统计快照**：`snapshot()`（`json`／`serve`）产 `session.avg_tps`、`last_turn`、`last`、`speed_segs`、`speed_history`、`speed_days` → 常驻 `zusage.py serve` → 主进程 `domain-stats-pump.cjs` → `pushOnce` → 渲染端 `window.__zusageUpdate` → 速度格（`zuBarSpeedView`）与经典 V3 卡（`spd3RebuildOr`）。
- **既有请求级出口**：`usage-v1`（UsageRecord v1 + `usage_stats_summary`）；`session-stats`／`session-browser`／`insights` 供扩展进程的两个视图；`usage-detail` 供统计详情弹层（远端身份 fail-closed）。
- **实时链（store）**：宿主会话 store 快照的 `rows.window[]`（`turnHeader`／`assistantText`／`reasoning`／`toolCall`／`subagent`／`timelineMarker`）→ `turn-stats.js` tracker（字符速率、相位、进行中的工具与子代理、轮级终态三态）→ 浮层 08 分片 `updateLive`（生成中估算、子代理槽位）。可观测边界：请求开始、首块、请求结束、重试、错误类型都**观测不到**；轮级终态、工具行状态、子代理行状态、压缩标记、审批挂起可观测。
- **远端链**：`zusage.py json <sids>` → `_remote_exec`（ssh／docker／wsl／kubectl，只部署单文件 `zusage.py`）→ 远端快照并入同一帧的 `remote_*` 字段。
- **自身性能观测**：`05-perf-observe.js` 测的是浮层帧／长任务，只用于诊断预算，不是 Agent 事件。
- **渲染端取数**：主进程 `pushOnce` 推帧前补 `mine`、`scope_bindings`、`remote_evidence`；浮层按本窗格的会话 id 在 `recent` 里取自己那一行（不读顶层 `session`），没有 `remote_evidence === false` 时按「可能有远端」显示零值。HUD 的降级主值也取这一行。
- **报错的实时证据**：宿主在会话报错时渲染带错误码的报错横幅，这是「重试／失败」态唯一的实时证据来源；重试次数只能来自已完成请求的 `retry_count`。

### 3.1 宿主库事实（冻结在合成夹具里）

合成夹具 `tests/helpers/perf_fixture.py` 按宿主实库的只读 schema 探针抄录 17 张表的列、表级约束与全部次要索引（不收触发器），手算期望值在 `tests/helpers/perf_scenarios.json`，冻结事实与旧出口 golden 由 `tests/test_perf_fixture.py` 锁定。审计结论：

- 请求与轮都在**完成时**才落库（库里没有运行中的行）；工具**开始即落库**并有运行中的行。实时态只能来自 store，库只给已完成事实。
- `model_usage.attempt_index` 恒 0、`logical_request_id` 唯一：失败尝试不成行，重试只剩 `retry_count`。`error_type` 在重试后成功的完成行上也会留值；`error_code` 基本为空。
- 三个时间列自洽：`duration_ms = completed_at − started_at`，首字延迟等于 `first_token_at − started_at`。首字延迟约三成请求为空，不是 0：标题、校验、压缩、摘要四类辅助请求全空，工作流子请求只有个别为空，不能一概归「辅助即无首字」。
- `tool_usage.duration_ms` 是宿主上报的执行时长，恒不大于墙钟区间（差的是排队与等待，无法细分）；运行中的工具行有 `-1` 负值哨兵。
- 输入 token 已含缓存；全部子代理请求都落在 `parent_id` 非空的子会话上；派发子代理的工具行很短，不代表子代理的生命周期。
- 现行 schema 的 `query_source` 非空；为 NULL 的历史主请求只出现在旧宿主迁移来的库里，旧出口把它视同主请求（夹具的旧宿主变体锁住这一点）。
- 报错横幅之外的审批等待在历史库里没有记录（审批状态全库只有「无」）。
- Goal 状态、父子任务链接、动态工作流日志、运行中会话在场、待办清单都有独立的表；目标、待办、标题、目录是用户文本，性能域不读取。

## 4. 宿主能力矩阵（证据等级）

| 能力 | ZCode（本机 schema 探针 + 代码） | WorkBuddy | 证据与降级 |
|---|---|---|---|
| 逐请求最终窗口 | supported（derived） | partial（estimated，来自正文 JSONL） | `model_usage` 的三个时间列；`row_gen_ms` |
| 请求级 TPS | supported（derived） | experimental | 仅 eligible 样本；WB 独立方法标签 |
| TTFT | partial（约三成请求为 NULL） | unsupported | NULL 不是 0；按来源分别计覆盖 |
| 首块／首可见字 | unsupported（历史）；首可见字仅实时可观测 | unsupported | 不混称 TTFT |
| 精确输出 token | supported（reported） | supported（reported） | `output_tokens` |
| 计数流采样 | 实时 supported（estimated） | 不适用 | 字符增量 ÷ 校准系数，带「估」标注 |
| 工具区间（历史） | supported | unsupported | `tool_usage` 起止为墙钟；`duration_ms` 为宿主上报的执行时长，二者都保留 |
| 工具区间（实时） | partial | 不适用 | store 的工具行状态与 `startedAt`；结束靠状态翻转 |
| 子代理父子关系 | supported（会话级） | unsupported | `session.parent_id`；实时 `childSessionId` |
| 真实依赖边 | 默认 unsupported | unsupported | 只认 §2 ADR-P05 的显式链接表 |
| 重试事件 | partial：只有 `retry_count` | 无 | `attempt_index` 恒 0，不造 attempt、不估重试耗时 |
| 错误分类 | supported（历史） | 未知 | `error_type` 白名单；完成行上也会留重试前的错误类型；实时的报错横幅带错误码 |
| 重试与失败的实时证据 | partial | 未知 | 宿主报错横幅在场即失败或待重试；倒计时只在浮层自己的自动重试已武装时才是真的 |
| 上下文与缓存 | supported | partial | 输入已含缓存，不重复加 |
| 审批等待 | 实时 partial；历史 unsupported | 未知 | 历史库的审批状态只有「无」；实时看 `pendingApproval` |
| 运行中的轮 | 库不可见；实时可观测 | 未知 | 轮与请求完成才落库；工具开始即落库 |
| 线路身份 | unsupported | 未知 | 见 ADR-P08 |
| Goal 状态 | supported | 未知 | `session_target`、`session_task_link`、`dwf_*` |
| 远端范围 | unsupported（性能域） | 不适用 | 见 ADR-P07 |

「supported」都带证据等级：本机实库聚合（只读）+ 生产代码路径 + 合成库测试；未证实的宿主一律不宣称。

## 5. 指标字典

每个统计量同时返回：数值、单位、方法、样本数、覆盖、范围。内部不提前四舍五入，显示最多 1–2 位小数；空样本为 `null`。

| 指标 | 定义 |
|---|---|
| Request TPS | eligible 输出 token ÷ eligible 生成窗口秒。窗口与 token 不得错配；无对应窗口即不可用 |
| Weighted TPS | Σeligible 输出 ×1000 ÷ Σeligible 窗口毫秒，同一方法与范围；绝不平均各条 TPS |
| P10／P50／P90／P95／P99 | 对同方法的有效请求级样本排序后取最近秩 `ceil(p·n)`；分位数不相加、不平均；空样本为 `null`（既有 `_percentile` 对空列表返回 0，不适用于性能域）；只有日级聚合时返回不可用（或有明确版本的近似） |
| TTFT | 请求开始到宿主上报的首 token（`time_to_first_token_ms`，>0 才有效——比既有 `request_stats` 的 ≥0 有意收紧）；与「首可见字」分开命名；P95 至少 100 个样本、P99 至少 500 个才出数 |
| Request e2e | 请求 `completed_at − started_at`，按终态分类；失败、取消单独成分布 |
| Turn wall | 轮真实开始到终态；运行中用可信的当前时刻；时钟跳变、跨设备不推断 |
| Task throughput | 同范围去重后的总有效输出 ÷ 墙钟；多代理并行时不是模型 TPS，标签写明是否含子代理 |
| 成功率／失败率／取消率 | 各终态 ÷ 已知终态总数；取消不计入服务商失败；未知与运行中不进分母并单独显示排除量；逻辑请求与 attempt 各自计数（本宿主只有逻辑请求） |
| Retry ratio | 有重试计数的逻辑请求中 `retry_count>0` 的占比；未知次数不当 0；无 attempt 行不估重试耗时 |
| Working time | 同层、同类、去重后的活动时长求和，可以大于墙钟 |
| Active time | 裁剪到任务墙钟的可靠活动区间并集；墙钟边界缺失时报部分覆盖，不修负值 |
| Concurrency | Σ去重活动裁剪时长 ÷ 墙钟；峰值用扫线，同一时刻先处理结束再处理开始；父容器不计入子的活动 |
| Overlap | 同层至少两个活动并存的区间长度；生成独占／等待独占／工具独占／其他独占／重叠／未知互斥分桶，总和等于墙钟 |
| Context／cache | 复用既有含缓存输入口径与缓存比例；缺分项不补 0；只做相关性观察 |
| Cost | 复用既有价表估算与 partial 标记；未知价格不作 0；不声称账单 |

工具区间口径：区间用墙钟 `[started_at, completed_at)`；`duration_ms` 是宿主上报的执行时长，恒不大于墙钟，差额是排队／等待但无法细分，归入未知或等待桶；负值哨兵（`-1`）单独计入覆盖的排除原因。

历史主请求的 `query_source` 可以为 NULL，语义等同主会话请求但不可归并改写；全部速度 SQL 保留「NULL 或 main_turn」二元条件。

## 6. 查询层契约（`zusage.py perf`）

- **形态**：`zusage.py perf <op> '<json>'`，`--host <id>` 可前置于子命令。选项是单个 JSON 位置参数（与 `session-browser`、`usage-detail` 同款），无 shell 拼接。
- **操作**：`caps`、`snapshot`、`requests`、`history`、`trace`、`models`、`diagnostics`、`goal`、`report`。后三个随对应阶段登记；未登记的操作按 `INVALID_REQUEST` 拒绝，不静默空回。
- **请求**：`{schema_version:1, scope, filter, window, limit, cursor, tz_offset_min, query_id}`。
  - `scope`：`kind` ∈ session／turn／project／all，按 kind 带 `session_id`、`turn_id`、`project_id`；id 过白名单形状。
  - `filter`：`models`（`[provider_id, model_id]` 对）、`sources`（main／sub／aux）、`status`、`tool_classes`；未知键拒绝。
  - `window`：`since_ms`、`until_ms`，半开区间，epoch 毫秒。
  - `limit`：默认 200、上限 1000；追踪用小页。`cursor`：不透明串，绑定 scope、filter 与数据版本（工作包候选请求里的独立 `revision` 键并入这里，不另设请求键），稳定按 `(started_at, 源行 id)` 排序，过期显式重查，不可跨源复用。
  - `tz_offset_min`：日界按调用方时区偏移计算，响应回写所用偏移；UTC 时刻与本地日界都明确。
- **响应**：`{v:1, ok:true, op, query_id, source_key, capability, coverage, data, next_cursor, as_of_ms}`。
  - `coverage`：`{eligible, total, excluded_by_reason, from_ms, to_ms, partial, truncated}`。
  - `source_key`：由可信进程构造的不透明源身份（宿主、机器、数据实例、可信 profile 或受限范围的散列），不含明文路径、账号、主机名；同 id 来自不同源不互认。
  - `capability`：`data_read`（Foundation 五态）加逐特性五态表。
- **错误**：`{v:1, ok:false, error:{code, message}}` 到 stdout，退出码 2。码：`INVALID_REQUEST`、`UNSUPPORTED_HOST`、`NOT_INSTALLED`、`SOURCE_UNAVAILABLE`、`UNSUPPORTED`、`REMOTE_SCOPE`。错误信息不含凭据与路径。
- **输出**：单行紧凑 JSON；stdout／stderr UTF-8（既有钉法不变）。
- **安全**：连接来自 `default_context` + `open_context`，不从不可信输入取路径；所有 SQL 参数绑定；查询有界；载荷有上限；可选列一律按 `PRAGMA table_info` 探测后降级。

## 7. 实时投影

- **活动模型**：生成／思考／工具／子代理／审批／等待（未知）六类活动跨度；事件产生与结束活动。
- **来源映射**（ZCode store）：轮头出现且运行中 → 轮开始；轮头终态三态 → 轮结束（成功／取消／失败）；助手正文字符增长 → 流采样（估算）；推理行流式 → 思考活动；工具行 `running` → 工具开始、离开运行态 → 工具结束、`pendingApproval` → 审批等待与解除；子代理行 `running` → 子代理产生与结束；压缩标记 → 上下文压缩。请求级开始／首块／结束／重试事件不生成。
- **隐私**：工具只留类别（终端／文件／搜索／技能／其他／未知），不带工具入参；错误只留白名单类别。
- **有界**：采样环 120 秒、每活跃分支至多 240 点；活跃流有上限；事件去重有界；关闭即释放。
- **纪律**：采集不等于刷新（显示 2Hz，后台不高于 0.5Hz）；无消费者不画图；断线保留最后有效快照并标陈旧；暂停跟随只影响视图，不影响采集与任务。

## 8. HUD V4

- **布局**：默认 420px，`min(420px, 视口 − 24px)`；固定面板 560–680px；最大高度按可用空间；宿主主题 Token、等宽数字；无嵌套卡壳、无常驻筛选栏。标题、状态、主值、辅值、趋势或活动、三项指标、时间构成或异常提示、底部操作。
- **完成态**：主值是最近一次有效请求的 TPS，标明「最近一次请求」、时间与可辨的模型／供应商身份；次值是会话均速与轮均速。Chip 完成态维持现状不改：亲历完成的轮显示该轮真实速度；未亲历的会话回退数据库的最近一段有效请求（格面），经典卡的左卡才是会话加权平均。TTFT、生成窗口、输出必须来自同一请求；「最近一轮耗时构成」另标范围。
- **趋势**：只取最近至多 12 个同方法可比请求；样本不足给占位文案、不画假图；离散序列标「按请求」。
- **其余状态**：生成（现有估算器、来源、30 秒真实采样、本轮请求与代理数）、等待（已等待、首字基准、上次结果）、思考（只在宿主有推理事件时）、工具／工具组／技能（类别、经过时间、活跃数）、子代理（主加子至多 4 项）、重试与失败（真实错误类别，不凭次数造倒计时）、取消（独立状态，不计服务商失败）、空闲（最后完成时间）、部分／陈旧／不支持／加载／错误／空（稳定布局，未知用「—」，保留可验证的历史入口）。
- **交互**：悬停进入 180ms、移出 150ms，指针从 Chip 移入浮层保持打开；键盘可达，Escape 关闭并还焦；点击固定，再点、外点、切换窗格解除；固定态可跟随原会话并标识；主题切换不丢状态；动态更新只改数值与图，不整体销毁焦点；减少动效时关闭动画；不遮挡关键操作，不横滚，极窄时单列。
- **色义**：速度十档沿用；模型身份配色沿用 V3；执行阶段固定语义色（生成绿、等待琥珀、工具紫、子代理蓝、未知灰、错误红），文字与符号双编码；无数据用灰，不用警报色暗示因果。

## 9. Extension 性能中心

- 视图 `performance`，`scope: "app"`，八个路由：概览、实时、追踪、Goal、模型实验室、历史、诊断、报告。宽屏侧导航、窄屏顶部分段。
- 统一顶部范围：项目、会话、时间（最近、今天、近 7 天、本月、全部及历史月份）、本地／远端、模型、状态、主／子。跨跳转只传不透明的允许参数；筛选变化重置游标与修订。
- **历史**：完整迁移经典 V3 的范围、时间、模型筛选、热力、月份导航与远端限制，同过滤共享口径、可下钻；无日级分位原始样本时不伪造。
- **模型实验室**：TPS 对 TTFT 气泡图（面积正比样本数），分轴、同方法样本、分位数、成功／失败／取消分开；WorkBuddy 近似速率不混排；不是模型质量排行。
- **追踪**：树状瀑布、真实时间尺度、缩放／平移／过滤、聚焦异常、展开折叠、详情、历史回放、实时跟随、选区统计、分页与虚拟化。
- **报告**：时间范围与范围预览，仅性能指标或脱敏链路，JSON／CSV／Markdown／HTML；HTML 自包含且不含正文；失败不留下半文件。
- 原生扩展宿主的沙箱夹具在仓库内不存在：视图逻辑用页面脚本 + 假宿主桥 + 真实 `perf` 输出验证，真实宿主里的注册与唤起单列（见 §15）。

## 10. 诊断

本地规则，不调用模型、不联网、不改模型或任务。规则输出 `{rule_id, rule_version, severity, evidence_status, scope, window, baseline_window, n, baseline_n, coverage, observed, threshold, excluded, reason, evidence_refs, suggested_action, as_of_ms}`；`evidence_status` ∈ observed（事实）／possible（相关或启发式）／insufficient（样本不足，不提示异常）。严重度不等于原因置信。

- 基准分组同 §2 ADR-P08 的可比分组键；基准窗取前 7 天（排除当前观测窗、未来、未终态、无效样本、方法不一致），新旧窗不重叠。
- 样本门限：0–9 不比较；10–19 只出 P50；20–49 只做保守相对比较，不触发持续退化；≥50 出 P90 与持续退化；≥100 可分上下文规模，P95 需 ≥100；P99 需 ≥500。
- 规则集 D01–D13：首字延迟偏高、速度退化、慢工具、重试比例、真实错误、长时间无新活动、重复工具、慢分支、疑似循环、上下文关联、缓存变化、资源关联、线路差异。各规则的触发、排除与证据等级以规则表为准；无指纹只报同类工具、无依赖不判阻塞路径、无资源对齐不显示。
- 通知默认关；静音可撤销且不丢证据；HUD 最多显示一条聚合异常；每条诊断可跳到对应过滤窗口的证据（证据不存在时如实说明）。

## 11. Goal 监控

- 真实状态源：`session_target`（状态、已用 token 与时间、运行起点与最后在线）、`session_task_link`、`dwf_*`、子会话的轮与请求。目标正文、标题、待办正文不读取。
- 展示：已观测代理数、活跃矩阵、墙钟、请求数、工具数、费用（partial 标记）、并行度、慢分支。代理数量不是计划进度；没有显式清单不出现百分比与 ETA；存在宿主记录的待办清单时只显示清单计数。
- 去重：跨子会话的同一请求只计一次；墙钟与累计分开报告。

## 12. 导出

- 预览类别、大小与范围；原子写入用户选择的位置，失败不留半文件。
- 只导允许字段：CSV 做 UTF-8 BOM + RFC 4180 引号转义 + 公式前缀转义（首字符为 `=` `+` `-` `@`、制表符、回车的文本前置 `'`）；HTML 转义且不引入脚本与网络；JSON 只含白名单键。
- 导出隐私默认最严：不含会话标题、路径、命令、提示词、回复、密钥；放宽档位由用户显式选择，仍不含正文与命令参数。

## 13. 设置、分发与登记

- **设置键**：HUD 模式、实时采样、本地诊断、异常通知（默认关）、导出隐私。布尔读取区分三态：缺字段用默认、非布尔算损坏、显式 `false` 才是关闭。
- **随插件状态下发的字段**：同时写三处——推送消费的赋值、开机初值从 `window.__zusagePluginState` 的恢复、一例「开机恢复 + 相同推送被短路」的组合用例。
- **新增文件登记**（漏登记的后果见各守卫）：
  - overlay 分片：按文件名字典序自动拼接；升 `VERSION` 并记台账；重建 UI Lab；分片计数台账同步。
  - 主进程域：`MAIN_DOMAINS`、`LOADER_TRACKED`、`DOMAIN_ACTION_PREFIXES`、`HOT_MAIN_MODULES` 之外的分发与冷文件清单、语法检查清单；由 `test_main_domain_files_are_registered_everywhere` 与内核运行时夹具守卫。
  - 扩展视图页：两份清单的 `packageLayout.files` 与视图声明、扩展入口的视图注册、两道 `open-ext-view` 白名单、部署工具的视图页分类；集合断言同步。
  - 动作命名：性能域动作统一前缀 `perf-`，经登记表路由到域的 `handleRequest`；域不可用回 `{ok:false, status:"unavailable", reason:"restart_required"}`。
- **部署**：主进程业务写域文件，按 `docs/rules/install-release.md` §8 整组部署并取同 PID 证据；`inject-main.cjs` 与两份清单属于冷文件，只报告待重启。
- **测试夹具**：合成库 `tests/helpers/perf_fixture.py`（变体：完整、旧宿主 schema、空库、坏库、缺库、追加 N 条请求的规模库）；期望值 `tests/helpers/perf_scenarios.json` 由 Python 与 Node 两侧共用；测试入口见各阶段的用例文件。

## 14. 性能预算与度量载体（设计目标，按固定环境实测）

每条预算都写明拿什么量、在哪个阶段量；量不到的就写「需真实宿主」，不拿代理指标充数。

| 预算 | 度量载体 | 阶段 |
|---|---|---|
| HUD 暖打开渲染 P95 ≤100ms（≥50 次，悬停门槛与渲染分开记） | `tests/perf-hud-bench.cjs`：合成库 → 真实快照 → 隔离 Chromium 的真实浮层；量的是指针事件发出前页面内时刻戳到浮层 DOM 可见的差，其后首帧另记 | P0 记经典卡基线，P1 接入 HUD |
| HUD 快照 ≤32KiB UTF-8 | 同上记录帧字节数；上限在性能域的单测里钉 | P2 |
| 无消费者时不渲染 | 单测：HUD 关闭时同步函数的调用数为 0 | P1 |
| 显示刷新 2Hz、后台不高于 0.5Hz；采样环 120 秒、每活跃分支 ≤240 点 | 节拍与容量的单测；后台档在隔离实例的可见性切换下观测 | P1–P2 |
| 1 万跨度以上可见行节点约 ≤300；百万级请求按页读 | 压力夹具加虚拟化单测；分页查询单测用规模库变体 | P2–P3 |
| 空闲 CPU 增量 ≤1 个百分点、RSS 增量 ≤20MiB | **需真实宿主**：同机、同一会话夹具，经典与 HUD 两种模式各静置 10 分钟；采样对象是 ZCode 的渲染进程与主进程，取 1 秒粒度的 CPU 时间增量与常驻内存，从启动后第 5 分钟起算稳态 | P7 |
| 50 次开关、切会话、热重载后监听、定时器、订阅回到基线 | 基准工具量 window／document／body 的本层监听数、强制回收后的堆、空闲定时器回调；订阅数与元素级监听由单测计数；切会话与热重载在隔离实例里取证 | P1、P7 |

读数的边界：渲染延迟含调试协议往返与事件调度，不含光栅化与合成；为避开浮层对指针移动的 150ms 节流，每次归位后等一拍再移入，快速划过场景还要再加最多一个节流窗。隔离浏览器里只有浮层页面，没有宿主、主进程域与常驻 Python，脚本耗时是单线程代理，不是进程 CPU 百分点；监听数只覆盖三个全局目标的本层监听；定时器计数只覆盖插桩之后新建的定时器。

基准工具不进测试发现集，数字只作同机多轮对比；`tests/perf-hud-bench.test.cjs` 只冒烟确认它还能跑通、报告字段齐全。经典卡的基线数字与固定环境记在 `docs/performance/raxbox-performance-baseline.md`。

**Issue #816 数据层入口**：`python3 -B tests/perf-snapshot-bench.py --scale 100000 --samples 20 --output <json>` 测同一合成库的冷、热、活跃写、30 秒恢复、5 分钟到期重建和 serve 首帧；`--mode sql` 独立计 SQL（含 cursor trace），`--mode memory` 独立测 tracemalloc 与瞬时 RSS 观测峰值，不与计时混跑。默认每场景独立模块和连接，写入由另一真实连接提交；P50/P95 用最近秩，冷帧不足 20 次标 exploratory。基线与候选用相同 seed、环境、参数和 fixture hash，记录 SHA、工作树 hash、原始样本、配置和价表 hash。该入口不进全量测试发现；`tests/test_perf_snapshot_bench.py` 仅用 scale 200 做冒烟。跨机器或跨 Python/SQLite 的数字不可直接比较。

## 15. 降级与阻塞清单（如实，不冒充）

| 情形 | 行为 |
|---|---|
| 旧主进程（未重启）或旧帧 | HUD 只显示帧内主值，趋势／构成／基准显示占位；不报错 |
| 性能域不可用 | `perf-*` 回 `restart_required` 形状；HUD 与固定面板标注不可用 |
| 远端会话 | 请求级明细不可用，显示会话级数值并标注范围；断线显示陈旧与最后有效快照 |
| TTFT 缺失、窗口越界、无输出 | 计入排除原因，不进分母，不补 0 |
| 无 attempt 行 | 只报重试计数与比例，不算重试耗时 |
| 无显式依赖边 | 只报慢分支与最后完成 |
| 无审批记录 | 历史追踪不画审批段；实时有挂起才显示 |
| 无线路身份 | 分组不含线路，线路差异规则不支持 |
| WorkBuddy | 方法标签为近似，独立展示，不与解码 TPS 混排；无 HUD |
| 未登记宿主 | fail-closed |
| 扩展视图的真机注册 | 需要宿主重新加载清单；未在真实宿主验证前只标「已部署、待验证」 |
| 未知与不可用 | 显示「—」，保留可验证的历史入口 |

## 16. 阶段与验收映射

| 阶段 | 交付 | 验收要点 |
|---|---|---|
| P0 | 审计、能力矩阵、schema 事实、ADR、冻结基线 | T01–T03 |
| P1 | HUD V4 与经典选项、全部状态、键盘与锚点 | T04–T08 |
| P2 | 共享性能域、严格 reader、指标与覆盖、事件投影、查询缓存 | T09–T15 |
| P3 | 固定面板与扩展追踪、区间、树、详情、缩放与回放 | T16–T19 |
| P4 | 扩展导航、概览／实时／历史／模型实验室、V3 迁移对账 | T20–T23 |
| P5 | 诊断规则与基准、证据下钻与静音 | T24–T26 |
| P6 | Goal 监控、并行度、任务报告 | T27–T29 |
| P7 | 跨宿主、资源关联、脱敏导出、自身性能、整体验收 | T30–T36 |

每阶段完成功能 + 测试 + 真实调用链 + 两轮独立审查 + 修复 + 最终冻结树门禁。P7 最终整合前保留经典 V3，不删除历史与设置。
