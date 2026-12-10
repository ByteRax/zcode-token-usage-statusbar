# F01–F13 缺陷核验矩阵（Phase 0 终稿，基线 143f603d；宿主 v4.0.0 @~/Projects/AI/ZCode）

状态：CONFIRMED / FIXED / NOT_APPLICABLE / UNVERIFIED / PARTIAL / NOT_A_BUG（设计内语义，仅文档校正）

| 编号 | 缺陷 | 状态 | 关键证据 |
|---|---|---|---|
| F01 | SendMessage 跨轮恢复错误归属 | CONFIRMED→FIX-BLOCKED | 宿主无恢复关联持久化（SendMessage part 0/651 含 child 关联、executionId 不入 part）；产品取舍=保守启发式被 §11.7 禁令排除；接入条件=行级父 turn_id 或 SendMessage→child 关联持久化 |
| F02 | 派生指标口径不一致 | FIXED | ua 统一行集贯通 overview/models/percentiles/chart；R10/R12 对账钉 |
| F03 | 子代理变化未触发趋势刷新 | FIXED | statChartStampUA 并入 combined 修订；悬停记账+离悬恢复 |
| F04 | 归属缓存原地更新失效 | FIXED | turn_id 有界有序 concat 指纹；真盲区=帽外，60s FORCE 独立时钟兜底（R1A-BLOCKER 修复） |
| F05 | 分页/导出归属漂移 | FIXED | uaDigest 三签发一校验对称；集合增减 cursor_stale |
| F06 | 归属状态/降级提示混用 | FIXED | uaScope 四态信号；scope 行/导出分流；仅真 legacy 提示重启 |
| F07 | providers 合并去重错误 | FIXED | _mp_sets 真并集；combined 行与顶层同源 |
| F08 | 嵌套/工作流覆盖 | NOT_APPLICABLE（subagent 深度恒 1）/PARTIAL（workflow 深树边界披露） | 宿主 subagents.enabled=false；session_task_link 仅 depth 0 |
| F09 | 详情 legacy 视图治理 | PARTIAL | turns 结构性 legacy；sessions/projects 独立语义保留并文档化 |
| F10 | 工具错误全库扫描 | FIXED | 子树收窄：真库 104.2ms→4.7ms，EQP 无全表 SCAN |
| F11 | 逐请求费用物化 | PARTIAL-deferred | 100 子代理 ~3MB 瞬时可接受；_scope_models_cost 去重待规模证据 |
| F12 | agentUsage 协议健壮性 | FIXED | 版本门+标量门+status 枚举白名单（07/10） |
| F13 | coverage 语义偏差 | FIXED | 分母=本轮归属域；无候选省键 |

宿主事实补充：SendMessage→运行中代理不产生新 model_usage（纯投递）；part metadata 持久化仅 4 字段（agentId/childSessionId/background/outputFile），executionId/traceId 不入 part；SubagentSpawned(resumed) 只进事件流不落 DB 表；恢复失败在 metadata.json 留 stale "running"（非 DB 证据）。
