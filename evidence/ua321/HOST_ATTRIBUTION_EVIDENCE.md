# 宿主归属证据（ZCode v4.0.0，源码 ~/Projects/AI/ZCode；真库只读）

## 权威链与持久化边界
- Agent part 完成时原地更新，metadata 持久化仅 4 字段：agentId/childSessionId/background/outputFile（tool-result-settlement.ts:117-173；真实库样例一致）。executionId/traceId **不持久化进 part**（executionId 仅内存 registry/事件 payload/metadata.json）。
- tool_usage 双写方共用主键 `usage_tool_<sid>_<callId>`（唯一索引 session_id+tool_call_id），upsert `turn_id=coalesce(excluded, 旧值)`（repositories/usage.ts:292-326）——NULL 不覆盖，但**无守卫阻止非空 turn_id 改写**；无 revision/updated_at 列（migrations.ts:506-534）。
- SendMessage 恢复（runner.ts:1189-1225,1344-1356,1401；subagent.ts:477-544）：复用同一 childSessionId、新 executionId、子会话新 turn；**不建第二个 Agent part**（真实库 1183 个带 childSessionId 的 part 按 child 均唯一）；SubagentSpawned(resumed) 只进事件流不落 DB。
- SendMessage→运行中代理：纯投递零新 model_usage（runner.ts:1306-1323）。
- **真实库**：158 个子会话 >1 turn（恢复形态实际存在）；SendMessage part 651 条、含 childSessionId/agentId 关联 **0 条**；tool_usage 194,975 行、turn_id NULL 0 行；subagent_child 会话深度全部=1（嵌套被 subagents.enabled=false 结构性禁用，subagent.ts:366-368）；workflow_child 24 行、session_task_link 全 depth 0。

## 结论
- 请求级父轮拆分在恢复场景**无持久化证据可用**（F01 FIX-BLOCKED）；接入条件=宿主持久化「子会话 model_usage 行级父 turn_id」或「SendMessage→childSessionId 关联」。
- 缓存失效只能靠会话级形状指纹+有界重扫（F04 已实现：turn_id 有界有序 concat 指纹 + 60s FORCE）。
- 嵌套：subagent 深度恒 1（F08 subagent=NOT_APPLICABLE）；workflow 深树由 session_task_link 承载但当前无深层实例（边界披露，F08 workflow=PARTIAL）。
