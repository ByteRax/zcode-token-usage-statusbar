# 公开源码预核验（2026-11-30）

以下为制作实施包时通过 GitHub 读取的公开内容，不是本机实机分析。两个仓库 main 当时分别返回 `a4b4445141eb7d3b3e99eada9292775383bfc44e`（宿主）与 `7ddcfdc4797883f3b2bef79f9084a08479045402`（插件）。独立文件请求的 blob SHA 列于下方，分支可能在多个请求间变化，不能宣称原子版本对应。本地 Goal 重新按 checkout / app.asar 实证。未读取用户本地数据或发起真实额度请求。

## E-H：宿主（https://github.com/zai-org/ZCode）

| ID | 文件 / 已读取符号或行段 | blob SHA | 结论与影响 |
|---|---|---|---|
| H01 | [packages/ui/src/CodingPlanUsageRemainingPanel.tsx](https://github.com/zai-org/ZCode/blob/main/packages/ui/src/CodingPlanUsageRemainingPanel.tsx) 222–310、330–460 | c47cb395ed5ab779bebd5afa032ea755310c4b01 | `resolveCodingPlanUsageRemainingState` 依据 displayed provider；`findCodingPlanQuotaLimit(limits,"TIME_LIMIT",5,1)` 是月工具调用；`resolveMcpQuotaLimit` 是独立官方 MCP；存在 `onUsageClick` 由调用方提供；共享组件同时用于 sidebar/输入框菜单。须追实际上下文调用方，不能对整个 sidebar 重复注入。自然日重置文案不能替代服务端时间。 |
| H02 | [packages/services/src/usage-stats/providers/zcodeMcpQuotaProvider.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/zcodeMcpQuotaProvider.ts) schema、`matchesMcpQuotaScope`、`buildMcpQuotaAggregateLimit`、`fetchMcpQuotaSnapshot` | 5e04d1cbd86547fc174959bf5b1c4fc844bf7928 | GET `/api/v1/mcp/usage`；`code === 0` 且 data.total_usage `{used,limit,remaining}`；server_time/next_refresh_at Unix 秒转 ms；level/next_refresh_at 可选。使用共享 auth builder，不自行拼头；providerFamily + PERSONAL/TEAM org/project 必须匹配；缺字段/无权限/无额度返回 null，不伪装为 0；聚合类型 `MCP_USAGE_LIMIT`，不可误归入 `TIME_LIMIT`。 |
| H03 | [packages/shared/src/usage-quota.ts](https://github.com/zai-org/ZCode/blob/main/packages/shared/src/usage-quota.ts) | b8f0a61295fe3cc4e8320deb3fa243b9e0d3d93d | `UsageQuotaLimit` 多个 optional 数值，percentage 已用；`UsageMcpQuotaSnapshot` 仅 aggregate、scope、serverTime、level。宿主聚合 mapper 可能不保留原始 limit，不能凭百分比反推。 |
| H04 | [packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts) 700–760、1580–1620，及路径搜索 | 3bcedaf2271a11e4207b0e2a5f4b3e01bfdc96f0 | quota/limit；旧 monitor 路径 `tool-usage`（同路径替换，startTime/endTime，team type=2）；当前 `getCodingPlanUsageSnapshot` 实际调 `fetchCreditUsageDetail(...,"MCP")`（`/api/monitor/credit-usage/usage-detail`，个人 type=1，团队 type=3）。必需 quota 与可选统计请求分离；strict provider key，不能随意 fallback 普通 key/env/OAuth。只选当前发行版本真实使用的路径，旧新不相加；不要为了历史调用顺带请求无关 model/activity/health。 |
| H05 | [packages/services/src/usage-stats/providers/bigmodelUsageMonitorMapper.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/bigmodelUsageMonitorMapper.ts) 50–75、680–752、814–819 | 4fa2a6e26477945a6f2ab80f6301a0c6916aa1b7 | 旧 payload x_time、networkSearchCount/webReadMcpCount/zreadMcpCount、totalUsage、toolDataList/toolSummaryList；新 mcpUsage 的 mcpDataList，mcpCallCount/usageCount 与 creditsUsage 独立。现有 mapper 有对缺失 series 填 0 的行为；新详情必须保留缺失/显式零及可选面失败状态。调用次数不等于 credits。 |
| H06 | [packages/services/src/usage-stats/providers/bigmodelUsageMonitorRange.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/bigmodelUsageMonitorRange.ts) 1–100 | a56f4b89c123d3d4a9cbf82a60f037febc01bdfc | 当前源码支持 today 小时、7d/30d/custom 天，自定义最多 30 日；指定时区日期键；当前周期超过可查询窗时明确部分覆盖，不承诺无限历史。 |
| H07 | [packages/services/src/usage-stats/usageStats.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/usageStats.ts) | bb0202b34a9918ef69c62e7a42dec1b48d22b7a6 | `IUsageStatsService` 有 getCodingPlanUsageSnapshot/getEntitlementSnapshot 等；应优先走现有服务、确认实际可从插件调用的受控通道，不假定可直接 require TS 或调用任意 IPC。 |
| H08 | [packages/services/src/usage-stats/providers/bigmodelUsageQuotaMapper.ts](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/bigmodelUsageQuotaMapper.ts) 1–120 | 4e61451164aa668a8c509fef1eb0679cb19a3313 | normalizeLimits 仅保留实际存在的可选数值，需验证 `usage/currentValue/remaining` 的语义，禁止凭字段名臆断 limit。 |
| H09 | [apps/zcode-cli/packages/core/src/runtime/methods/turn-tool-usage.ts](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/packages/core/src/runtime/methods/turn-tool-usage.ts) | b0bc0d9c3f557636bf17cabf334fcacf985704aa | `recordToolUsageFromResult` 通过 upsert 记录 sessionID/turnID/toolCallID/toolName/status/ms 时间/耗时等；ID 使用 sessionId + toolCallId；失败记录仍是调用而非扣减事实；写入失败不会阻断业务。不能保证数据库完整。 |

其他实际读取的公开资料：
- [Coding Plan Quota Remaining API](https://github.com/zai-org/ZCode/blob/main/docs/coding-plan-quota-remaining-api.md)：额度匹配和百分比方向。鉴权口径依实际 provider/版本确认，勿将该文档旧规则泛化。
- [官方 Server MCP quota banner spec](https://github.com/zai-org/ZCode/blob/main/docs/coding-plan/zcode-official-server-mcp-quota-banner-spec.md)：官方服务可能有不同桶及 quota_exceeded/coding_plan_required，聚合 total 不能保证每个工具可用；旧 spec 与当前 total_usage 响应不是同一层。
- [UI_PLUGIN.md](https://github.com/zai-org/ZCode/blob/main/UI_PLUGIN.md)：官方 MCP Apps 能力不能直接证明存在原生上下文 popover 插槽。

## E-P：插件（https://github.com/ByteRax/zcode-token-usage-statusbar）

| ID | 文件 / 已读取段 | blob SHA | 结论 |
|---|---|---|---|
| P01 | [AGENTS.md](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/AGENTS.md) 架构条目 | a1252f888118ef1e0d007799ede31d5113e3ed10 | 原生 JS/CommonJS + Python，overlay/quota 按 src 分片构建，现有 asar 稳定 loader、独立 WorkBuddy、Web/mobile 约束；无根 package.json。 |
| P02 | [.zcode/rules/quota.md](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/quota.md) 额度安全/调度/路径 | 5e7e7f4d8aa7ca0a45befdc164c4072efa5dcf3f | 已有 quota-client、严格凭据/域/退避/cache/epoch、防跨 provider；保留旧额度链、冻结与热替换，不能重写解密或泄露密钥。 |
| P03 | [.zcode/rules/overlay-ui.md](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/overlay-ui.md) 36、48、52、54–62 行附近 | 877825719102c5245ea87c30ffa376b1cd48783e | `chat-context-usage-trigger`，`syncCompactBtn`/`syncCtxBreakdown`，宿主令牌 + sans/tabular-nums，已存在弹框/热更清理、真实指针 hover 要求；不能重复建全局监听。 |
| P04 | [zusage.py](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/zusage.py) 349–365、4112–4130、6375–6415、7240 附近 | fa54e0be65adc2206a1004b00108e9dee376e043 | 已有只读连接、session tool_usage 聚合与质量统计；某些旧统计 fallback 为0、top15 不等于全量。新详情按需查询、严格缺失状态、用完整汇总/分分页。 |
| P05 | [inject-main.cjs](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/inject-main.cjs) 633–690、1473 等 | 07b1ee3c634d51c49eb4c346fb65ad4a348493de | quotaClient.view 合并快照、模块热换、watchers；新增请求复用桥权限、不能广播全部明细。 |
| P06 | [src/overlay/11-instance-toolbar-chips.js](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/overlay/11-instance-toolbar-chips.js) 额度响应式与重置入口 | 96d5b2696333f2f0e388a4066d90fc0c9e5bc1c7 | 已有四级 responsive/入口规则，优先定位上下文面板已有增强挂点，不新增重复扫描。 |
| P07 | [src/quota/03-adapters-plan.cjs](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/quota/03-adapters-plan.cjs) 关键词检查 | dd75692cf964ab0b1e8a5175aa58e502055406cc | 已有 TIME_LIMIT 等套餐处理，必须读完整当前 adapter 及其他分片后再扩展，不凭局部结果认定缺失功能。 |

## U：用户调查（非独立核验）

U01 当前 Max：工具月 4000、已用0、重置12月28日16:28；官方 MCP 日1000、已用0、重置12月1日。不是常量。
U02 近30日 BigModel 服务端搜索71、网页读取35；本机26/27、合计53、20个会话。两类可比较的算术差45/8/53，不代表异地设备；11月1日服务端23/本机0，需要核对时区/日期覆盖/分类。
U03 MCP 本机11月24日 9次、三个草稿，生图4、生视频4、HappyHorse1；是否真正扣减日额度未知。服务端只给当日 aggregate，不能回填历史。
U04 本机 tool_usage 含逐次会话ID、轮次、工具、时间；须验证是 turn ID 还是序号，当前是否存在运行中 upsert/重试与历史缺失。

## 仍待 G0–G2 补齐

当前本地源码、真实 app.asar 版本/指纹/具体 bundle、实际上下文菜单调用方与 DOM、当前 auth/provider scope、实时脱敏 payload、历史端点与时区/单位、DB 列和索引/保留/账号归属、插件官方来源映射、定位会话和冷/热重载。任何缺失以 BLOCKED/UNVERIFIED 报告；不根据公开文档或用户调查假装已实机复现。
