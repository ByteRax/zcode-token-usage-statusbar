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
- 交互侧另有四类操作（HIDE / DISMISS / ACCEPT / INVALIDATE）与轮次级共享终态，见 §15；不得把四者统一退化成「删浮层」。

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

## 11. UI 与采纳（UX 2.2）

- 形态不变：幽灵文本 + Tab 按钮；不新增列表、常驻按钮或 × 关闭钮。Tab 标签可点击采纳并带明确可点击反馈；悬停显示原生 tooltip（`Tab 采纳 · Esc 忽略` / `Tab to accept · Esc to dismiss`），不占输入框默认视觉空间。
- 浮层按 pane 清理，禁止全局 `querySelectorAll` 删除其它分栏。
- 展示前复验：建议仍有效、editor 与会话一致、editor 未重建或已重新验证、可编辑、草稿为空（含附件/引用等非文本草稿）、无 IME、无宿主阻塞、本轮未开始新任务、轮次未进入终态。
- 采纳前复验：`paneId` / `sessionId`（`pane` 根 `data-session-id` 为 DOM 真值）/ `logEpoch` / 轮身份 / 草稿**严格为空**（只打空格也算用户已有内容）/ `isConnected` / 可编辑 / 无 IME / 无 mention 与 slash 冲突 / 上下文策略与用途授权仍有效且代际一致。**键盘采纳（Tab / 方向键）另要求焦点就在输入框本身**——落在输入框内的可聚焦装饰节点上时，Tab / 方向键是焦点导航，不采纳、不吞键；点击 Tab 标签是明确的采纳手势，不看焦点。写入后的异步回读必须用**此刻**的桥与编辑器，不信任采纳时捕获的旧句柄：编辑器已断开或桥已缺席一律记 `accept_failed`。
- 写入必须经真实 Lexical state（`__zcodeLexicalInputE2E.setText`）；**先写入、成功才吞键**：同步抛错时保留宿主原生 Tab / 方向键行为、浮层留在原地可重试；写后异步回读校验，一致记 `accepted`，不一致记 `accept_failed`（真实失败，不得伪装成功），两者都不再复活本轮建议。
- **Tab 只在确实可写入时才拦截**；不支持采纳时让位宿主。Shift+Tab、Enter、Backspace、Delete 保持原生语义，Enter 绝不自动采纳。
- 右方向键采纳（参考 Claude Code）：仅在「幽灵层可见 + 草稿严格为空 + 无文本选区 + 光标在本输入框内 + 无修饰键 + 非组合 + 无宿主菜单」时启用，与 Tab 共用同一采纳函数；无法证明安全时把 `ZU_SUGGEST_ARROW_ACCEPT` 置 false，整条退回宿主原生行为。
- Escape：**只忽略本轮建议，绝不吞键**（不 `preventDefault`、不 `stopPropagation`）。宿主把 Escape 当「停止运行 / 取消审批 / 关菜单 / 取消组合」，且宿主 form 的 `onKeyDown` 带 `defaultPrevented` 守卫——我们一吞键，宿主的「停止生成」就失效了。菜单在场、组合中、无可见建议时连忽略都不做。
- **主动输入即忽略（手势归属）**：12-11 真机实证本宿主键入只发 `keydown` + `beforeinput`（宿主取消 `beforeinput` 后走 Lexical update 落字，**全程不发 `input`**），粘贴只发 `paste`。因此「用户真的改了草稿」用**手势 + 草稿基线**判定：`beforeinput` / `paste` / `drop` / `cut` / 撤销重做键 / `compositionend` 记下此刻草稿作基线，150ms 后与 tick 复核——草稿确实变了 → 本轮 DISMISS（撤浮层、取消在途与延后、同步撤同轮其它 pane、标记轮次终态）；没变（空草稿上按退格、宿主取消了粘贴、取消组合）→ 手势作废，不忽略。用户随后删空草稿也不得恢复同一条建议。
- 被宿主阻止、未形成真实草稿变化的输入/粘贴/拖入，以及只打开文件选择器或 Mention 菜单 → 只 HIDE，解除后重新评估，不永久忽略。
- 宿主程序化写草稿（历史回填 / @ 插入 / 编辑重发预填，走 `zcode-programmatic` tag，不派发 `beforeinput` / `paste` / `input`）**不算**用户主动输入：只 HIDE，不 DISMISS。
- 附件 / 引用**逐项标记**（`data-composer-attachment-kind`）数量增加＝用户构建了草稿 → DISMISS；行容器出现不重复计数，宿主轮次完成后自动挂上的 context chip 不得把整轮建议静默忽略。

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
no_suggestion suggestion_rendered suggestion_blocked suggestion_expired suggestion_accepted
accept_failed suggestion_dismissed request_cancelled
context_policy_disabled turn_started session_changed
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
- 抢占输入框的宿主浮层以真实标记为准（12-11 真机核查）：`prompt-suggestion-panel`（slash / mention / 命令补全是同一组件，带 `data-trigger`）、`composer-model-panel`、`[data-elicitation-dialog-card]`、`[data-permission-dialog-scroll]`；旧宿主可能仍用 `slash-command-menu` / `model-selector-panel` / `interaction-takeover-card`，两套都认。
- **补全面板与模型面板是 portal 挂在 pane 根之外的**（`createPortal` / Radix Popover），且它们用 Lexical priority 4 接管 `KEY_TAB` / `KEY_ENTER` / `KEY_ESCAPE` / 上下键并 `preventDefault + stopPropagation`——而插件 keydown 在 document 捕获阶段，**早于**这些处理器。所以这三项一律**全文档查询 + 可见性复核**（别的分栏开着菜单时本 pane 也让位：保守，但绝不能抢宿主）；只做 pane 内查询等于没有任何菜单退让。
- 非文本草稿只读 composer 根内的可信标记：`data-composer-attachment-kind`（逐个附件项）、`data-composer-file-attachments-row`、`data-composer-context-attachments-row`；composer 根上没有任何附件状态属性，**禁止遍历整个会话 DOM 推测**。
- 桥能力缺席时安全降级，不静默改用全局数据。

## 15. 交互状态机（UX 2.2）

四类操作严格区分，不允许统一退化成「删浮层」：

| 操作 | 触发 | 缓存 | 轮次终态 | 在途 / 延后 | 可恢复 |
| --- | --- | --- | --- | --- | --- |
| HIDE | IME 组合、宿主菜单 / 模态、编辑器重建、pane 暂不可见、程序化写草稿 | 保留 | 不变 | 不动 | 是（不重新调用模型） |
| DISMISS | Esc、用户真实输入、粘贴、附件 / 引用增加、拖入 | 标记已忽略 | `dismissed` | 取消 | 否 |
| ACCEPT | Tab、点击标签、右方向键 | 标记已采纳 | `accepting → accepted / accept_failed` | — | 否 |
| INVALIDATE | 新轮开跑、轮次被回滚 / 取代、Store 换代、配置变化、授权撤销、功能关闭、插件销毁 | 清除 | `invalidated` | 取消 | 否 |

- 轮次终态挂在共享记录（`zuSuggestTurnRecords`，FIFO 128）上，跨 pane、跨浮层销毁、跨内容缓存淘汰都不丢；`dismissed / accepting / accepted / accept_failed / invalidated` 一律禁止渲染、禁止采纳、丢弃迟到回执。
- 新一轮开跑时旧建议与活动资源立即作废；轮次记录保持原样——仍无终态（挂起中）时，同键在新的完成边沿后可以重新请求（重跑 / 回滚的同一轮仍能出建议），已有终态则继续被 `done` 挡住，不重复付费请求。
- `parked`（会话切走）只挡新请求、不挡缓存恢复：切回会话后仅在建议仍有效且未被采纳 / 忽略时从缓存恢复，**不得重新发起历史模型请求**；普通切换会话不得被标记为用户主动忽略。只有 pane 根 `data-session-id`（DOM 真值）也换了才算真的切走——store / 泵帧的瞬时错位不得把本轮打成终态，否则一次滞后就让整轮再也发不出建议。
- 配置 / 授权换代：作废在途、延后与内容缓存，但**用户已决定的终态（`dismissed` / `accepting` / `accepted` / `accept_failed` / `invalidated`）必须保留**——否则一条已忽略的建议会在换代后重新付费请求并重新显示；未决状态（`ready` / `failed` / `no_suggestion` / `parked` / 空）随缓存一起作废，换代后允许按新上下文重新请求。
- 同一轮多个 pane 共享终态：任一 pane 忽略或采纳，同轮其它 pane 同步撤除，且不得再次自动请求该轮；不同会话完全隔离。
- 迟到回执（本轮已忽略 / 已采纳 / 已失效）直接丢弃，不写缓存、不渲染；忽略后心跳不得重新调度同一轮。已结算的终态不得被后续 `invalidate` 改写。
- IME：组合结束只认 `compositionend`、组合目标节点被摘除、新的 `compositionstart` 顶替，以及**宿主桥自报 `__lexicalEditor.isComposing() === false`**（漏听 `compositionend` 时唯一的兜底解除路径）——**不设任何固定时长**（组合 5 秒、30 秒都不得误判为已结束）；组合期间不得抢占 Tab / Esc / 方向键。
- 组合提交与取消的裁决基线是**组合开始前的草稿**：`compositionend` 时正文已落地（Chromium 分支）即判提交并立即忽略；正文尚未落地（WebKit / 宿主 rAF 延帧，且不发 `input`）则记手势，由 150ms 定时器与 tick 裁决，裁决落定前不恢复浮层（不闪烁）。组合开始前若还有尚未核验的手势，先裁决它再记基线——「刚键入就接着开组合」的那次键入不能被组合基线吞掉；预裁决被宿主自报的组合态拦下时（组合顶替组合），沿用该手势的基线。已核验过且无变化的手势在组合开始时作废：它之后的草稿变化多半是宿主程序化写入，不据此忽略。组合开始时读不到草稿基线（桥缺席）则不据此忽略：宁可少一次忽略也不误杀，此时只靠 500ms 心跳隐藏浮层。
- 手势的首次核验只由 150ms 定时器做：更早的心跳既不裁决也不恢复（恢复入口带手势门）。窗口内 composer 被宿主短暂摘除时，pane 与手势一起保留，编辑器回来后由心跳补裁决；窗口（1.2 秒）到期仍读不到草稿才作废。
- 性能：四类操作不新增全局高频轮询、不新增模型请求、不新增整窗快照读取、不新增 MutationObserver；事件监听只在 document 上注册一次（捕获阶段），功能关闭与热更新后零残留；快照身份按 `seq` / 会话 / 代际 / 窗口长度签名缓存，输入事件不得每次重做整窗分组。
