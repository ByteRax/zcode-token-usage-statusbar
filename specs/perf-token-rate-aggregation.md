# token_rate / usage_stats 长会话聚合实现策略与口径不变量

> 来源：性能优化 WP5（长会话逐问统计单趟累计 + 多子代理逐任务费用查询）。
> 本文只描述 `token_rate.py` 与 `usage_stats.py` 的实现策略、口径不变量与验收场景；
> 统计口径的产品语义（两态速度、会话均、`--current`/`--turn-ref` 门）仍以根 AGENTS.md
> §5「统计与速率」与 specs/live-rate-estimate-robustness.md、specs/subagent-turn-stats-line.md 为准。

## 1. 状态与公式归属

- 速率/窗口公式的**唯一事实源是 `usage_stats.py`**（门禁：速率与窗口聚合禁止在
  `zusage.py` / `token_rate.py` 私自复制公式分支）。`request_stats`（逐行字典）、
  `aggregate_requests`（聚合）、`row_gen_ms`、`query_first_token_covers`、`hides_reasoning`
  的公开签名与返回形状冻结；**v540 扩展**：
  - `query_first_token_covers(con)` 保持返回 `frozenset[str]` 不变，SQL 补齐
    `status='completed' and time_to_first_token_ms >= 0 and provider_id != ''` 防异常行污染；
  - 新增并行入口 `query_first_token_cover_rules(con)` 返回 `FirstTokenCoverRules`
    （单条 `GROUP BY provider_id, model_id` 查询算出模型级三态 `True`/`False`/样本不足
    与 provider 级汇总；`_uses_started_window(row, covers)` 同时兼容旧 `frozenset` 与新规则对象——
    模型级命中时禁止回退 `provider_id`，异构中转站（同一 provider 同时含 `True` 与 `False`
    模型）下样本 `<5` 的新模型 fail-closed 走 `started_at`）；
  - `row_gen_ms` 补 `_number()` 守卫且 `ft`/`ct` 须 `> 0`，思考/Claude 非 `covers` 行缺少有效
    `started_at` 或 `ct <= st` 时返回 `None`（对齐 `request_stats`/`scope_totals`，不再静默回退
    `ct - ft` 虚高），同时严格保留 AGENTS.md §5 场景 4（思考行缺 `first_token_at`：`row_gen_ms`
    仍拒、`request_stats`/`scope_totals` 仍用 `started_at`）；
  - `zusage.py` 的 `_COVERS_CACHE` 按 `(dbkey, max_rowid)` 隔离并随水位失效（消除跨库污染与 80s
    陈旧窗）；`_last_valid_rate` 与 `_session_snapshot` 本轮速率补 `query_source` 过滤且对子代理/
    工作流子会话豁免（不误伤子代理只读分栏）。
  `zusage.py` 只 import `MIN_GEN_MS`/`MAX_GEN_MS`/`hides_reasoning`/
  `query_first_token_covers`/`query_first_token_cover_rules`/`row_gen_ms`，`token_rate.py`
  另用 `request_stats`/`aggregate_requests`/`round1`。
- 会话级单趟累计器（新增 `usage_stats.scope_totals`）：把一个 scope 的全部行一次遍历，
  同时算出原「独立 SUM 查询」的五组总量（count/output/reasoning/input/cache_read）与
  `aggregate_requests` 只需要的可评分分量（ratedOutput、ratedGenMs）。评分判定
  （生成窗口有效性、`MIN_GEN_MS ≤ dur < MAX_GEN_MS`、`output > 0`、思考模型/provider
  covers 的窗口前移）**逐字复用 `request_stats`/`_uses_started_window` 的同一批内部判定**，
  不在 token_rate 侧出现第二份公式。
- `token_rate.session_aggregate` 消费 `scope_totals`：两条全会话查询（SQL SUM + 逐行
  `to_item` 物化）合并为**一条查询 + 一次遍历**，不再为每行构造临时字典。
  窗口内「近 N 次均/峰/谷」仍由调用方对窗口行走 `to_item`/`request_stats`，不进累计器。

## 2. 口径不变量（改动前后必须逐字段全等）

1. **会话均**（sessionAvg）= Σ可评分段输出 ÷ Σ生成窗口 ×1000，`round1` 收口；
   与「近 N 次算术平均」（`avg`/`max`/`min`，仅窗口内 rated 样本）并存不互替。
2. 缺失/非正生成窗口、窗口越界、无输出行一律不可评分（unrated），不进任何分子分母；
   `rateUnavailableReason` 三分类（missingGenerationWindow / generationWindowOutOfRange /
   noOutput）保持不变。
3. 思考段（reasoning>0）与 Claude 系（`hides_reasoning`）默认 `completed_at − started_at`；
   provider ∈ covers（首块即落章）保持 `completed_at − first_token_at`。covers 集合来自
   `usage_stats.query_first_token_covers` 单一实现。
4. `session_aggregate` 的五组总量等于 SQL `count(*)/coalesce(sum(...),0)`：Python 侧
   `row[x] or 0` 累加与 SQL SUM 在整数域逐值相等（NULL 行等价 0）。
5. `--current` 严格时间过滤（`started_at >= prompt_ts`，无容差）、`--turn-ref` 只认该轮
   且 `turn_usage` 已有终态行、旧库 schema 回退（`_has_col`/`_has_provider_col`）三道门
   的行为与查询语义不变（各查询仍独立执行，异常面不变：缺列/缺表仍按各自回退）。
6. 每连接对 `model_usage` 列集的 `pragma table_info` 探测每次进程内合并为一次
   （`scope_for` 与 `_turn_cost` 共享同一次探测结果）；探测失败（非 sqlite3 连接替身等）
   仍走各自原回退。

## 3. 多子代理逐任务查询

- 生产链路是**每子代理窗格一次 `token_rate.py --turn --turn-ref` 一次性进程**
  （inject-main.cjs `queryTurnText`），本仓库 Python 侧无跨任务循环；单进程内可合并的是
  逐任务的重复探测（pragma 3→1）与全会话双查（SUM+扫描 → 单趟），每次调用 SQL 数
  12 → 9（0/1/12/48 任务矩阵按任务数线性放大，48 任务循环 576 → 432）。
- `zusage.py` 侧真正的逐任务费用循环（`_session_snapshot` → `_sub_item` → 每任务一次
  `_scope_models_cost(con, "session_id=?", …)`）已由 WP5.2 合并（主控授权后落地）：
  `_scope_models_cost` 拆出纯后处理 `_models_cost_from_rows`（原函数行为不变），
  sub.list 循环改经 `_sub_models_cost_rows`——按 `_SUB_COST_BATCH=500` 分片（SQLite
  绑定变量默认上限 999，500/片留余量且片数可预期）执行
  `select session_id, model_id, provider_id, … where status='completed' and session_id in (…)
  group by session_id, model_id, provider_id`，按会话归组后逐任务走 `_models_cost_from_rows`。
  行序等价：GROUP BY 键以 session_id 打头，SQLite 按分组键升序输出（EXPLAIN QUERY PLAN
  走临时 B 树排序），片内每会话行序 = 按 (model_id, provider_id) 升序，与原单会话查询一致；
  失败语义：某片查询抛错只记该片并回退逐任务路径，`_models_cost_from_rows` 异常同样回退，
  单任务隔离与「字段省略不显假 0」语义逐字保持。
- 子代理逐模型速度映射也必须按 `session_id` 分桶一次再交给 `sub.list`。对 `S` 个子任务、
  `K` 个有效速率分组和 `M` 个费用模型明细行，分桶、SID 取用及模型速率附加的总工作为
  `O(S+K+M)`；不能让每个 `_sub_item` 重新扫描整张父级 `(session_id, lower_model)` 映射。
  结果需与旧的按 SID 过滤参考映射逐字段一致，保留跨任务同模型的速率隔离与模型排序。
  无效速率任务在父级映射非空时仍有费用模型行并带 `avg_tps: 0`；只有父级完全没有有效
  速率时保持 `avg_tps` 字段省略。
- **两处过滤条件核对结果：不一致，属既有口径，本批不统一、不改任何数字，留待维护者决策**
  （`tests/test_zusage_sublist_batch.py` 已把两侧现状各自钉住，将来要改必须是有意的）：
  - 单任务明细（`_sub_item`，原单任务查询与现批查询逐字同条件）：
    `status='completed' and session_id = <子会话>`——**不过滤 query_source**；
  - 父级汇总（`sub` 块）：`query_source in ('subagent','workflow_child') and session_id in
    (select id from session where parent_id=?)`。
  子会话内混入其它 query_source 行（如 compact）时明细多算、汇总不算。

## 4. 验收场景

- F3_long_s{0,1,12,48}（2 万请求主会话 + 0/1/12/48 子代理）+ F1/F2 上：
  `query_latest`、`query_turn`（turn_id / current / turn_ref 三入口）、`session_aggregate`、
  CLI 文本与 `--json` 输出 BASE vs WT 逐字段全等（浮点机器精度级）。
- `real_schema.sql` 删列自造旧 schema 库（无 provider_id、无 cache_creation 列）：两端
  回退路径输出一致，`_turn_cost`/`scope_for` 不因缺列崩。
- 0/1/12/48 任务矩阵：逐任务 SQL 数 12 → 9；模型、费用（含缺价模型 `wb-ghost-x` 走
  DEFAULT_RATES 兜底）、速率、排序逐项相等。
- 48 个子任务共享同名模型并各有独立模型速率时，每个 `(session_id, model)` 分组仅投影
  一次，`sub.list` 各任务的明细速率与逐 SID 参考计算一致，且不得串用别的任务速率。
- 定向回归：test_token_rate、test_token_rate_db_override、test_statusbar_rate、
  test_statusbar_cost、test_speed_history、inject-subagent-turn-text、test_incremental_agg。
- 性能预期（F3 主会话，合成基准）：`session_aggregate` ~65ms/14.6MB → 个位毫秒/百 KB 级；
  `query_latest`/`query_turn` 端到端等比下降；一次性进程 provider 分类查询（单次 ~4ms、
  SQL 1 条）维持不变，不引入缓存或跨进程复用。
