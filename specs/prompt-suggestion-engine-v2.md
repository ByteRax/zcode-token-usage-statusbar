# RaxBox Prompt Suggestion Engine 2.0 — 事件驱动 · 宿主感知 · 可取消 · 隐私安全

本规格冻结「设置 → 提示词增强 → 建议下一条提示词」的架构与契约。基线证据见 `docs/reports/prompt-suggestion-baseline.md`。

## 1. 职责划分

```
宿主会话投影（store 通知）
   └─ 生命周期适配（zuSuggestObserve）
        └─ 资格门（Eligibility Gate）
             └─ 协调器（状态机 / 调度 / 去重 / 缓存）
                  ├─ 上下文采集（zuEcCollect 严格目标轮模式）
                  ├─ 模型路由解析（pane 内 v4-model-config 锚点）
                  └─ 请求生命周期（transportRequestId / deadline / 取消）
                       └─ 主进程 handlePromptSuggestRequest（授权链 + contextGuard）
                            └─ 结果校验（suggestion / no_suggestion / error）
                                 └─ 分栏幽灵渲染 + Lexical 采纳
```

不新建服务，不重写公共 IPC 协议；全部落在既有分片与 `domain-enhance.cjs` 内。

## 2. 生命周期权威来源

- **唯一触发源**：宿主会话投影 store 的状态边沿，不再读取速度统计 `stats`。
- **共享已读快照**：速度统计开启时，由 `08-instance-bridge-and-subrate.js` 现有 `TURN_STATS.subscribeStore` 回调把**本次已读的 state** 交给 `zuSuggestObserve`——零额外 `getState()`、零额外整窗深拷贝。
- **独立感知**：速度统计关闭时（`bridgeTick` 会解绑 store），由建议模块自绑 store 并订阅。此时每条 store 通知多一次整窗深拷贝，**仅在建议功能开启时存在**；关闭态零订阅、零定时器、零网络。
- 禁止新增全局 100ms/500ms 轮询作为触发机制。

### 2.1 完成边沿判定

与宿主 `packages/ui/src/v4/SessionPane.tsx:808-823` 同款：

```
previous.status === "live" && next.status === "live"
&& previous.snapshot.sessionId === sid && next.snapshot.sessionId === sid
&& previous.snapshot.logEpoch === next.snapshot.logEpoch
&& previous.snapshot.control.phase === "running"
&& next.snapshot.control.phase === "completedSuccess"
```

- 首次挂载、重连、快照换代、恢复旧会话**只更新基线**，不产生完成事件。
- 功能在会话运行中开启时，之后的真实完成边沿照常触发；功能在会话完成后开启，不补生成历史建议。
- `control.phase` 取值集合：`draft | prewarming | running | completedSuccess | completedInterrupted | error`。

### 2.2 取消边沿

`phase` 变为 `running`、或 `sessionId` / `logEpoch` 变化、或 pane 销毁/失活 → 取消该 pane 的在途请求并作废其结果。

## 3. 身份与去重

```ts
type SuggestionIdentity = {
  workspaceKey: string;   // identity || workspacePath
  remoteSessionId: string;
  sessionId: string;
  logEpoch: string;
  productTurnId: string;  // 目标完成轮的 productTurnId || turnId
};
```

- 缓存键 = 上述身份序列化；**不得**用聊天正文或全局 `seq` 作键。
- `paneId` 只决定 UI 归属，不参与去重：同一会话同一轮在多个 pane 打开，只发一次模型请求。
- 编辑重发、回滚、日志代际变化 → 旧建议立即失效。

## 4. 状态机

```
DISABLED → IDLE → SCHEDULED → REQUESTING → READY
                                   ├→ NO_SUGGESTION
                                   ├→ RETRY_WAIT → REQUESTING
                                   ├→ FAILED
                                   └→ CANCELLED
READY → ACCEPTING → ACCEPTED | DISMISSED | EXPIRED
```

- 状态不得由「建议是否为空」推导；`NO_SUGGESTION`（模型明确无建议）与 `FAILED`（网络/超时/解析/余额）必须分开。
- 取消不得记为失败：取消路径不重试、不渲染失败提示；缓存桶并作 failed，但 `reason` 保留 `request_cancelled` 等取消语义。
- 任何异常路径都必须释放 inflight：入队失败、回执超时、回调表淘汰、模块换代、窗口销毁。

## 5. 调度

| 参数 | 值 | 说明 |
| --- | --- | --- |
| 完成稳定窗 | 350ms | 吸收 React 合批与连续完成事件；同身份重复通知**不重排** |
| 单轮初始请求 | 1 | 同身份最多一次 |
| 瞬时错误重试 | 1 | 仅 `network` / `timeout` / `server`；其余确定性失败不重试 |
| 建议有效期 | 15 分钟 | 沿用现有 TTL |
| 缓存 | 有界 LRU 24 | 沿用现有容量 |
| 在途上限 | 1 | 同一窗口最多一个自动建议请求；多 pane 按完成顺序延后，占用解除后按序冲刷重评 |
| 渲染端 deadline | 45s | 覆盖凭据解析、路由、重试与解析；超时按 `ipc_timeout` 结算并取消 |

- 窗口隐藏时不发起新的自动请求。
- 输入框暂未就绪时等待 `editorReady`/草稿清空后再评估，不忙等。

## 6. 资格门（全部满足才发起请求）

1. 宿主能力在位（桥、store 可绑）
2. 建议功能已开启且非移动端
3. pane 归属可信（`readPaneScope` 通过）
4. 非 draft 会话
5. 非只读子代理会话
6. 本轮真实成功完成（§2.1）
7. 目标轮有合格的用户输入与助手正文
8. 输入框存在、可编辑、草稿为空
9. 无 IME composition
10. 无抢占输入框的宿主交互（对话框 / 命令菜单 / 模型面板 / 审批卡）
11. 队列无待自动消费任务（`snapshot.queue.items` 非空且 `autoDrain`）
12. 无需要自动继续的 Goal（`snapshot.goal` 处于活动态，或 `control.activeWorks` 含 `goalVerifier` / `goalContinuation` / `compact` / `turnSteer` / `primaryTurn`）
13. 模型身份已从**本 pane** 解析（禁止 `document` 全局查询、禁止全局最近会话兜底）
14. 上下文外发授权有效（§8）
15. 本轮未采纳 / 未忽略 / 未生成过
16. 无等价请求在途
17. pane 符合前台可见性策略

主会话完成但后台子代理仍在运行时，**不**以子代理状态代替主会话生命周期。

## 7. 上下文

- 默认最近 3 个合格完整轮，目标预算 ≤ 7200 字符，遵守既有字节与 token 上限。
- **SUG21-P1-01**：实际预算 = min(建议默认, 主进程已确认策略)——用户策略 1 轮/4000 字符时不得外发更多；主进程按同一策略独立校验（完整 user/assistant 对、首条 user、严格交替、轮数与总字符），超预算以 `context_budget_exceeded` 零网络拒绝，不静默截断。
- **严格目标轮**：采集结果必须证明最新合格轮 == 触发事件的目标轮；不满足返回 `turn_identity_mismatch`，**不得**回退用更早的成功轮。
- 只允许真实用户输入与已完成助手正文；隐藏思考、系统提示、工具原始输入输出、环境变量、凭据、附件二进制、其它会话正文一律不采。
- 截断保结尾：最新助手回答超预算时保留**结尾**（结论与待确认问题），预算允许时再保留开头；不得多层重复截断。

## 8. 安全授权

自动建议属于会话上下文外发，与「用户点击增强按钮」是不同行为，必须单独授权：

- 新增配置 `suggest_context.autoConsent`（默认 `false`）。历史 `suggest_enabled` 默认开启**不等于**已授权。
- 主进程在发起任何网络请求前依次校验：
  1. 上下文策略可读且启用，且 `req.contextRevision === policy.revision`
  2. `suggest_context.autoConsent === true`（本通道额外的用途闸）
  3. 目标路由可解析（enabled 即授权全部预解析增强路由——与 v744 后的增强通道同规则）
- 执行期逐腿 `contextGuard`（含重试腿与降级腿），按实际 `leg.url` 精确匹配预解析路由白名单；未知 URL 零 fetch，腿级拒绝回执 `context_unauthorized`（带 route 字段，失败回执不带 targets）。
- 结算前复读策略 revision、用途授权与**供应商配置身份**（revision/mode），变化按取消收口。
- **SUG21-P1-05**：风险端点对默认模式与 custom 同规则——解析出的主/备路由逐个 `enhanceTargetRisk`，命中即 `risk_target` 拒绝；腿级守卫继续按预解析白名单精确匹配，未知 URL 零 fetch。
- **SUG21-P1-08**：`allowDowngrade=false` 时，供应商实报模型与要求模型不一致即拒绝（未报告 serverModel 仅跳过判定）。
- 用途未授权时**零网络请求**，回执 `kind: "context_consent_required"`；授权入口在设置页内联按钮，不反复弹窗。
- 日志、错误回执、遥测一律不含原始正文与凭据；失败回执不带 `detail`。
- 关闭功能时清理缓存与在途数据。

## 9. IPC 契约

- 内部 `requestGeneration` 与实际 `transportRequestId` 分离；**以 `pluginRequest` 返回值为准**登记 inflight、执行取消与回调清理。
- 取消动作必须用 `transportRequestId`；能力关闭后仍允许取消与资源释放（不得被通用 feature gate 拦截）。
- 主进程建议通道补齐：重复 `requestId` 防御、WebContents 归属、参数白名单、输入大小限制、配置 revision 校验、结算前身份复验、迟到回执过滤、热更新排水。
- 不得为该功能重写公共 IPC 协议，也不得靠提高全局回调容量掩盖生命周期问题。

## 10. 模型与结果协议

- 模型选择沿用现有提示词增强配置（默认当前会话模型 / 自定义增强模型）；不可读或不可用时明确返回原因，**不静默换供应商**。
- 复用 `completePrompt`、Provider Resolver、套餐凭据与网络协议；不新建凭据解析器。
- 输出预算统一 512（为推理模型留余量：160→320→512，长技术上下文里思考型模型 320 仍会推理耗尽）；空响应与推理无正文同落失败类 `empty`，非空但解析后无建议才记 `no_suggestion`——三者可区分；不得把推理内容当建议正文。建议长度硬顶 90 字（60→90，12-11 维护者拍板），超出按 `invalid_response` 收口。
- 结果协议：

```ts
type SuggestionResult =
  | { ok: true; kind: "suggestion"; suggestion: string }
  | { ok: true; kind: "no_suggestion" }
  | { ok: false; kind: string; error?: string };   // provider / auth / balance / timeout / network / parse / context_consent_required / context_unauthorized / cancelled …
```

- 合法无建议、空响应、不完整 SSE、推理耗尽、JSON 解析失败、余额不足、超时必须可区分。

## 11. UI 与采纳

- 形态不变：幽灵文本 + Tab 按钮；不新增列表或常驻面板。
- 浮层按 pane 清理，禁止全局 `querySelectorAll` 删除其它分栏。
- 展示前复验：建议仍有效、editor 与会话一致、editor 未重建或已重新验证、可编辑、草稿为空、无 IME、无宿主阻塞、本轮未开始新任务。
- 采纳前复验：`paneId` / `sessionId` / `logEpoch` / 轮身份 / `editorGeneration` / 草稿为空 / `isConnected` / 可编辑 / 无 IME / 无 mention 与 slash 冲突。
- 写入必须经真实 Lexical state（`__zcodeLexicalInputE2E.setText`），写后回读校验；失败不得伪装成功。
- **Tab 只在确实可写入时才拦截**；不支持采纳时让位宿主。Shift+Tab、Enter 保持原生语义。
- Escape：空闲有效建议可忽略；宿主运行中、审批中、菜单操作中一律不吞。
- 用户开始输入立即隐藏；草稿清空后若建议仍有效可恢复缓存结果；采纳或忽略后本轮不再显示同一条。

## 12. 诊断

设置页同分区增加轻量诊断（不新增独立页面）：当前状态、最近结果、最近耗时、`[测试建议生成]`、`[查看运行诊断]`。

固定原因码：

```
suggest_disabled host_unsupported bridge_missing scope_unknown owner_ambiguous
projection_not_ready turn_not_completed turn_interrupted turn_failed turn_identity_mismatch
context_empty context_budget_exceeded editor_not_ready draft_not_empty ime_composing
interaction_blocked queue_pending goal_continuing provider_unavailable provider_unsupported
context_consent_required context_unauthorized configuration_changed ipc_rejected ipc_timeout
model_timeout model_rate_limited model_balance_insufficient model_invalid_response
no_suggestion suggestion_rendered suggestion_accepted suggestion_dismissed request_cancelled
```

诊断有界，同一原因不因心跳重复写入。测试入口使用固定非敏感合成对话，区分「本地链路（mock，不产生费用）」与「真实供应商（用户明确发起且已授权）」。

## 13. 性能约束

- 关闭态新增订阅、定时器、网络请求为零。
- 不新增高频 DOM 全局扫描。
- 速度统计开启时不重复复制高频完整快照。
- 每个合格完成轮最多一个初始模型请求；重试严格有界。
- 所有取消路径最终清理资源；热更新后无残留监听。

## 14. 宿主兼容

- 沿用现有支持边界：远端会话、只读子代理窗格、移动端默认不支持，安全降级并给出原因。
- DOM 锚点以 pane 为界：`data-session-pane-root` / `data-session-id` / `data-session-generation` / `data-projection-seq` / `data-testid="v4-composer"` / `data-testid="v4-model-config"`（`data-provider`、`data-model`）。
- 桥能力缺席时安全降级，不静默改用全局数据。
