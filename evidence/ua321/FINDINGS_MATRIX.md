# F01–F13 缺陷核验矩阵（Phase 0 终稿，基线 143f603d；宿主 v4.0.0 @~/Projects/AI/ZCode）

状态：CONFIRMED / FIXED / NOT_APPLICABLE / UNVERIFIED / PARTIAL / NOT_A_BUG（设计内语义，仅文档校正）

| 编号 | 缺陷 | 状态 | 关键证据 |
|---|---|---|---|
| F01 | SendMessage 跨轮恢复错误归属 | CONFIRMED→FIX-BLOCKED（宿主 schema 无恢复关联持久化：SendMessage part 0/651 含 child 关联、executionId 不入 part；接入条件=行级父 turn_id 或 SendMessage→child 关联持久化） | 宿主恢复复用 childSessionId 但不建第二个 Agent part（真实库 1183 个带 childSessionId 的 part 全部唯一，158 个子会话 >1 turn）；现实现单 part→单 turn 全量确认 → 恢复轮的用量全归首次轮。修复=多 turn 子会话降级 unconfirmed（整段子会话不确认进任何单轮），恢复轮的 SendMessage 自身开销本就独立记行 |
| F02 | 派生指标口径不一致 | CONFIRMED | ①models 视图 avgTps 只从 main_turn 行累计→纯子模型无速度；②rateCoverage overview=main_turn 分母 vs percentiles=全行分母，同名异义；③统计卡 avg_tps=主+子 Σ÷Σ vs 详情 overview rateTps=仅主轮，同窗不同值；④percentiles ttft/dur 分位集不过滤 vs overview 只取 main_turn；⑤chart ttft_all 仅 project/all 含子 |
| F03 | 子代理变化不触发趋势刷新 | CONFIRMED | statChartFingerprint 只读基座 lt/sess 六字段；turn/session 卡显示 combined（含子）而指纹盲子；悬停入口早退连 stale 都不记 |
| F04 | 归属缓存原地更新失效 | FIXED（stamp 追加 turn_id 有界有序 concat 指纹+60s FORCE 重扫；对称互换/超界由有界重扫兜底） | tool_usage 无 revision/updated_at；upsert coalesce 允许非空 turn_id 改写；stamp 五分量对 turn_id 的 NULL 补值/等长改写全盲；真实库当前 0 NULL（写入方总带 turnID），改写风险代码层面存在 |
| F05 | 分页/导出归属漂移 | CONFIRMED | 指纹只含 ua 布尔，confirmed 集合摘要不在内；翻页间隙子代理完成 → 第二页混入新成员且无 cursor_stale |
| F06 | 归属状态/降级提示混用 | CONFIRMED | ①查询错误信封（无 meta.ua）在能力页签误报「完全重启后重试」；②本轮无子与旧版降级共用同句；③导出 attribution 同病 |
| F07 | providers 合并取 max | CONFIRMED | providers 是个数 int；merge 取 max/透传；反例主{PA,PB}+子{PB,PC}→2（应 3）；顶层 provider_count 用真并集=3，同帧自相矛盾 |
| F08 | 嵌套/工作流覆盖 | NOT_APPLICABLE（subagent）/PARTIAL（workflow） | 宿主结构性禁用子代理内 Agent（subagents.enabled=false，深度恒 1；真实库 2586 条 subagent_child 全是深度 1）；workflow 深树由 session_task_link 承载但真实库仅 depth 0——保留直子一层口径，边界写入规格与报告 |
| F09 | 详情 legacy 视图治理 | PARTIAL | turns 结构性不可复用（turn_usage 无父轮归属键）；sessions/projects 是独立语义列表（产品选择，保留并文档化）；trend 已走统一 scope 片段（核验后按实际决定白名单） |
| F10 | 工具错误全库扫描 | CONFIRMED | te 派生表每次执行全索引扫 tool_usage（真实库 19.5 万行，+50ms/帧/会话，随库线性变差）；修复=JOIN 收窄到本会话子树 |
| F11 | 逐请求费用物化 | PARTIAL | 100 子代理 ~3MB 瞬时（量级可接受）；真问题=同批行每帧读 4 遍（~60ms 重复）；低风险项=_scope_models_cost 改由 scan 行 Python 聚合（等值钉） |
| F12 | agentUsage 协议健壮性 | CONFIRMED | 消费端不读版本号、标量无 typeof/isFinite 门、status 未知枚举误显「已计入」、缺 v 一律按现行形状解析 |
| F13 | coverage 语义偏差 | CONFIRMED | 分母=全会话子 token（他轮确认子污染）；本轮无子发 0.0；修复=分母改本轮归属域（确认+待确认候选）且不可靠时省键；无子不发 coverage |

宿主事实补充：SendMessage→运行中代理不产生新 model_usage（纯投递）；part metadata 持久化仅 4 字段（agentId/childSessionId/background/outputFile），executionId/traceId 不入 part；SubagentSpawned(resumed) 只进事件流不落 DB 表；恢复失败在 metadata.json 留 stale "running"（非 DB 证据）。
