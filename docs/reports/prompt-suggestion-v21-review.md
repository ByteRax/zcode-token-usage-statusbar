# Prompt Suggestion Engine 2.1 · 复审结论矩阵（PR #873 增量）

- 基线：PR #873 head `fda557dc`（v747 线前身 v746 内容），base main `143f603d`
- 定级：CONFIRMED（已取证）/ PARTIAL / NOT_REPRODUCED / ALREADY_FIXED / BLOCKED

| 审查结论 | 定级 | 取证与处置 |
|---|---|---|
| P1-01 上下文外发超出用户策略预算 | CONFIRMED | 渲染端固定 3 轮/7200，主进程不校验策略预算。已修：渲染端取 min(默认, 策略)，主进程按策略独立校验（轮数/字符/完整对形状），超预算 `context_budget_exceeded` 零网络。回归 A01/A02（变异必红）。 |
| P1-02 配置/授权变化缺失效机制 | CONFIRMED（部分已在 2.0 实现：结算前复读策略/授权/撤销即中止） | 缺口=渲染端缓存/浮层不随配置失效、供应商配置身份不复验。已修：`zuSuggestOnConfigChanged`（签名去重，作废在途/清缓存/撤浮层/重置基线）+ 结算前复读 provider revision/mode。回归已入建议安全套件（对应本条 SUG21-P1-02）。 |
| P1-03 生命周期资格（非 live/projectionReady/seq 回退/共享源证据/短轮次） | PARTIAL | 已修：非 live 与 `projectionReady===false` 门、seq 回退只建基线不拼完成边沿。未修：短轮次合并窗丢边沿（SUG21-P2-03 BLOCKED，需桥侧证据）；共享/独立源证据化维持现状（08 桥绑不上时建议模块同样绑不上，已记录）。 |
| P1-04 Composer 资格 | CONFIRMED（部分已在 2.0：isConnected/草稿文本/IME 按 pane/宿主阻塞/DOM 真值会话复核） | 缺口=isContentEditable/contenteditable=false/aria-hidden 根/defaultPrevented/isComposing。已修。非文本草稿检测 BLOCKED（宿主无锚点）。回归 SUG21-A02r。 |
| P1-05 默认模式风险端点不一致 | CONFIRMED | 已修：建议通道对解析出的主/备路由统一 `enhanceTargetRisk`（默认=custom 同规则），拒绝 `risk_target`。回归 SUG21-A12（变异必红）。 |
| P1-06 attempt/deadline 挂 pane | CONFIRMED | 已修：轮次级记录（跨 pane 共享、先登记后发起、FIFO 128 有界、终态防 LRU 淘汰后重发）。回归 P1c/I08（既有）。 |
| P1-07 供应商配置身份结算复验 | CONFIRMED | 已修：结算前复读 revision/mode，变化按 cancelled 收口。竞态窗口难以稳定复现，机制经代码评审确认。 |
| P1-08 allowDowngrade 未对齐 | CONFIRMED | 已修：沿用普通增强语义（实报模型不一致即拒）。回归 SUG21-D09。 |
| P2-02 解析拒绝被当作合法无建议 | CONFIRMED（部分已在 2.0：empty/超长已分型） | 已修：NO_SUGGESTION sentinel（兼容旧 NOTHING），非空解析拒绝 → invalid_response。回归 SUG21-D01/D04（变异必红）。 |
| 性能未实测 | BLOCKED | 需真实宿主运行窗口；结构事实已记录（关闭态零资源、共享已读快照、自绑仅关统计时）。 |
| 非文本草稿检测 | BLOCKED | 宿主无可信锚点；按规范不遍历会话 DOM，安全降级=文档记录。 |
| 诊断 rendered/generated 混报 | CONFIRMED | 已修：仅实际挂上输入框才报 rendered，否则 suggestion_blocked。 |

被推翻/降级的原 Review 结论：无。原「2.0 验收报告」中已自报的限制（测试入口 deadline 自持、探针无单测）维持记录，不重复计数。
