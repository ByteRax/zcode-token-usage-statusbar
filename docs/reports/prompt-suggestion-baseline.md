# 提示词建议引擎 · Phase 0 基线报告

- 日期：2026-12-10
- RaxBox 仓库：`/Users/smzdm/Projects/AI/zcode-token-usage-statusbar`，main @ `97bceed4`
- 实施 worktree：`~/.zcode/worktrees/main/prompt-suggest-v2`（分支 `feat/prompt-suggestion-engine-v2`，基线同为 `97bceed4`）
- 本机宿主：ZCode 4.2.0（build 4.2.0.11320），macOS 27.2（arm64）
- 本机宿主源码：`/Users/smzdm/Projects/AI/ZCode` @ `a4b44451`（任务书给的 `82a618d4` 仅作历史参考）
- 证据性质：**全部来自源码逐行核对**。本轮未对运行中的宿主做写操作，也未完成真机复现；「实际观测」一栏除标注外均为源码推导。

---

## 1. 结论摘要：为什么「开启后从未出现」

四条独立缺陷叠加，任何一条单独存在都足以让建议永远不出现：

1. **调度饥饿（F01，已证实）**：建议请求由速度统计心跳驱动，心跳快档 100ms；防抖 650ms 且每次通知都 `clearTimeout` 重排。只要心跳保持快档，定时器永远等不到触发。
2. **生命周期数据源错误（F02，已证实）**：运行态取自 `!!(stats && !stats.complete)`，而 `stats` 只有在「速度统计开启 + 桥已绑 store」时才非空。关闭速度统计时运行态恒为 false，整个会话最多触发一次与「本轮完成」无关的请求。
3. **请求 ID 不一致（F03，已证实）**：模块自造 `sg_xxx` 并用它登记 inflight 与取消；公共 `pluginRequest` 在带回调时会覆写成 `zusage-<gen>-<seq>`。取消恒为无效。
4. **无授权外发（F08，已证实，安全问题）**：主进程建议通道没有任何上下文授权校验，会话历史直接发往供应商；且 `suggest_enabled` 默认开启。

---

## 2. 现有完整调用链

```
宿主会话 store（桥 v2 只读包装）
   └─ TURN_STATS.subscribeStore 通知回调（08 分片 :743）
        └─ updateLive()（08 分片 :783，每 100ms 心跳也调一次）
             └─ zuSuggestNotify(inst, lastData, !!(stats && !stats.complete))（:904-911）
                  └─ zuSuggestSchedule → 650ms 防抖（05-prompt-suggester.js :262-271）
                       └─ zuSuggestRequestFor（:210）
                            ├─ zuEcCollect(scope, sid, {requestedTurns:6, maxChars:7200})
                            ├─ zuSuggestReadModel（DOM 锚点 + 全局快照兜底）
                            └─ pluginRequest("prompt-suggest", …) → 覆写 requestId
                                 └─ inject-main.cjs :3800 → handlePromptSuggestRequest
                                      └─ modelPuller.suggestNextPrompt（maxTokens 160, maxAttempts 1）
                                           └─ completePrompt（无 hasContext / 无 contextGuard）
                            └─ 回执 → 缓存 → zuSuggestRender（幽灵文本）
                                 └─ Tab / 按钮 → zuSuggestAccept → __zcodeLexicalInputE2E.setText
```

取消链：`zuSuggestDismiss` / `zuSuggestDispose` → `pluginRequest("prompt-suggest-cancel", {requestId: sg_xxx})` → `inject-main.cjs :3802` → `handlePromptEnhanceCancel` 按 `req.requestId` 查表 → **查不到，静默返回**。

---

## 3. 缺陷清单

### F01 防抖饥饿 — 已证实

- `src/overlay/05-prompt-suggester.js:10` `ZU_SUGGEST_DEBOUNCE_MS = 650`
- `src/overlay/05-prompt-suggester.js:262-271` `zuSuggestSchedule` 每次调用都 `clearTimeout` 后重排
- `src/overlay/05-prompt-suggester.js:283` 触发条件 `wasRunning || !zuSuggestSessionMap.has(sid)`：缓存未建立时**每一拍都成立**
- `src/overlay/08-instance-bridge-and-subrate.js:1083` `ZU_HB_FAST_MS = 100, ZU_HB_SLOW_MS = 1000, ZU_HB_IDLE_MS = 3000`
- `src/overlay/08-instance-bridge-and-subrate.js:1115-1117` 距上次桥事件不足 3s 或 tooltip 打开时走 100ms 快档

机制：完成事件后的 3 秒内心跳仍是 100ms，每次都重排 650ms 定时器 → 请求被推迟；只有桥彻底静默 3s 进入 1000ms 慢档后才可能触发。tooltip 悬停、后台子代理、其它投影事件都会把心跳钉在快档，此时永不触发。

### F02 生命周期数据源错误 — 已证实

- `src/overlay/08-instance-bridge-and-subrate.js:791` `var stats = (state.rateLine && h && !h.dead && bridge.turnId) ? h.tracker.get(bridge.turnId) : null;`
- `src/overlay/08-instance-bridge-and-subrate.js:708` `if (!state.rateLine || !TURN_STATS) { bridgeDetach(bridge.handle); updateLive(); return; }` — 关闭速度统计时**直接解绑 store**
- `src/overlay/08-instance-bridge-and-subrate.js:910` 传入 `!!(stats && !stats.complete)`

后果：
- 关闭速度统计 → `stats` 恒 null → `wasRunning` 恒 false → 只剩首帧 `!map.has(sid)` 触发一次，时机与「本轮成功完成」无关；成功后缓存建立，`map.has(sid)` 成立，此后再不调度。
- 开启速度统计 → 依赖 `tracker` 的 `complete` 标志，而非宿主权威 `control.phase`；主会话完成但后台子代理仍在跑、turnHeader 滑出窗口、桥换代重绑等场景均会误判。

### F03 IPC 请求 ID 不一致 — 已证实

- `src/overlay/05-prompt-suggester.js:235-236` 自造 `reqId = "sg_" + …` 并写入 `zuSuggestInflight`
- `src/overlay/00-boot-state-i18n.js:1672-1680` 带 `done` 回调时 `o.requestId = "zusage-" + MY_GEN + "-" + (++pluginRequestSeq)` **覆写**调用方传入的 ID，返回的也是覆写后的值
- `src/overlay/05-prompt-suggester.js:204`、`:353` 取消时用的是 `sg_xxx`
- `domain-enhance.cjs:604-613` `handlePromptEnhanceCancel` 按 `req.requestId` 查表，查不到即静默返回

后果：取消恒无效，主进程网络请求继续跑；渲染端 inflight 也不会因取消而正确清理。正常成功回执仍能通过公共回调表送达（这一点不应描述为「回执必然丢失」）。

### F04 失败静默与 inflight 泄漏 — 已证实

- `src/overlay/05-prompt-suggester.js:233` `if (zuSuggestInflight && zuSuggestInflight.has(sid)) return;` — 该 sid 一旦 inflight 未释放，**此后永久不再请求**
- `src/overlay/05-prompt-suggester.js:237` `if (typeof pluginRequest !== "function") return;` — 先写 inflight 再判空，泄漏
- 渲染端**没有任何超时/deadline**；`src/overlay/00-boot-state-i18n.js:1674-1675` 回调表满 32 条时静默淘汰最早一条 → 被淘汰的请求永不回执 → 该会话永久死锁
- `src/overlay/05-prompt-suggester.js:248-252` 模型失败、超时、合法「无建议」全部折叠成空字符串，缓存写入 `suggestion: ""`，无法区分

主进程侧另有一处：`domain-enhance.cjs:642-698` 缺少普通增强通道 `:323` 的重复 ID 防御（`if (entries && entries.has(req.requestId)) return;`）。重复 ID 会覆盖 entry，原请求的 `respond` 因 `owned === false` 不再回执。

### F05 上下文采集契约错误 — 已证实

- `src/overlay/05-prompt-suggester.js:219` 传 `requestedTurns: 6`
- `src/overlay/05-enhance-context-core.js:12` `ZU_EC_TURNS = [1, 3, 5, 10]`；`:215` 非法值回退为 3 → **实际只采 3 轮**
- `src/overlay/05-enhance-context-core.js:319-323` 输出 `messages` 只有 `role` / `content`，**不带任何轮次身份**，建议侧无法证明「最新合格轮 == 触发轮」
- `src/overlay/05-enhance-context-core.js:257-259` 当前轮非 `completedSuccess` 且尚未纳入任何完成轮时会 `continue` 向旧遍历 → **失败轮/运行中轮会静默回退用更早的成功轮**
- 双层头部截断：采集层 `zuEcCutAssistant`（`:188-209`，保留开头、丢弃结尾）；主进程 `src/puller/03-prompt-enhance-and-exports.cjs:281` 再 `slice(0, 2200)` 保留开头 → 助手回答结尾的确认问题被吃掉

### F06 多分栏共享状态 — 已证实

- `src/overlay/05-prompt-suggester.js:29-33` `zuSuggestDebounceTimer` / `zuSuggestTtlTimer` / `zuSuggestComposing` / `zuSuggestActiveState` 全部是**窗口级单例**
- `src/overlay/05-prompt-suggester.js:98-99` `zuSuggestRemoveOverlay` 用 `document.querySelectorAll` 全局删除所有分栏的幽灵层与激活属性
- 后果：A 会话的通知会清掉 B 会话的定时器与建议；同一窗口同时只可能有一个分栏显示建议。

### F07 模型身份查找错误 — 已证实

- `src/overlay/05-prompt-suggester.js:106` 根节点回退链 `closest('[data-testid^="v4-pane-shell-"]') || closest(".chat-composer-input-surface") || document` —— 最终可退到 `document` 全局查询
- `src/overlay/05-prompt-suggester.js:113-116` 锚点缺失时回退到 `snap.last.provider_id` / `snap.last.model`（**全局最近活跃会话**数据）
- 宿主侧权威锚点确实存在：`packages/ui/src/v4/composer/V4ComposerToolbar.tsx:1281-1286`（`data-testid="v4-model-config"` + `data-provider` / `data-model`），且在 `className="hidden"` 的 span 上，DOM 查询可行。

### F08 上下文安全授权缺失 — 已证实（安全问题）

普通增强通道的授权链（`domain-enhance.cjs:354-377` + `:406-416` + `:421-426`）：
`contextCapability` → 策略可读且启用 → `contextRevision` 相符 → `resolveEnhanceContextTargets` → **primary 已在 `policy.grants` 中** → reason 合同 → `enhanceContextCheck`；执行期还有逐腿 `contextGuard`（按实际 `leg.url` 精确匹配授权路由）与结算前 revision 复读。

建议通道 `handlePromptSuggestRequest`（`domain-enhance.cjs:642-698`）**以上一项都没有**：
- 不校验策略、不校验 revision、不查 grants、不传 `contextGuard`
- `src/puller/03-prompt-enhance-and-exports.cjs:292-299` 调 `completePrompt` 时未传 `hasContext`，因此 `:153-155` 的逐腿守卫根本不会被调用
- `inject-main.cjs:703` `suggestEnabled() { return readCfgCached().suggest_enabled !== false; }` —— **默认开启**

即：历史默认开启 + 零授权校验 = 用户从未同意过的自动会话外发。

### F09 Lexical 采纳不可靠 — 部分证实

- 宿主确实在生产挂载了桥：`packages/ui/src/v4/ConversationComposer.tsx:3080` 传 `inputTestId={TID_V4_COMPOSER_INPUT}`；`packages/ui/src/LexicalChatInput.tsx:1284-1288` 定义 `__zcodeLexicalInputE2E` 并置 `data-e2e-lexical-bridge="ready"`。写入走真实 Lexical state（`replaceEditorText`），不是 innerHTML。
- `src/overlay/05-prompt-suggester.js:310-314` **先 `preventDefault` + `stopImmediatePropagation`，再调 `zuSuggestAccept`**；而 `zuSuggestAccept`（`:184-198`）在桥缺失或写入抛错时返回 false → **Tab 被吞但什么都没写入**（U12 缺陷）。
- `:191` 要求 `data-e2e-lexical-bridge === "ready"`，编辑器重建后旧节点可能已不是 ready；采纳前未复验 paneId / sessionId / logEpoch / editorGeneration / 草稿为空。
- 宿主草稿状态未复验：采纳只写编辑器，不读宿主 draft store。

---

## 4. 最小复现步骤（源码推导，待真机确认）

1. 开启「建议下一条提示词」，保持速度统计开启。
2. 在任一会话发送一条会得到较长回答的问题，等待回答完成。
3. 完成后 3 秒内不要悬停状态条 tooltip，观察输入框是否出现幽灵文本。
   - 预期（源码推导）：3 秒内心跳 100ms 持续重排 650ms 防抖，不出现；静默 3s 后心跳退到 1000ms 才可能触发。
4. 关闭速度统计后重复步骤 2。
   - 预期（源码推导）：store 被解绑，运行态恒 false，仅首帧可能触发一次，且与本轮完成无关。

**真机复现状态：未完成。** 本轮未对运行中宿主做写操作，也未取得真机帧。

---

## 5. 修改范围建议

主实施：

| 文件 | 改动方向 |
| --- | --- |
| `src/overlay/05-prompt-suggester.js` | 事件驱动改造、状态机、身份与去重、transportRequestId、deadline、多分栏隔离、采纳前复验 |
| `src/overlay/05-enhance-context-core.js` | 输出轮次身份元数据；为建议场景增加「最新合格轮必须等于目标轮」的严格模式（不改普通增强语义） |
| `src/overlay/05-enhance-context-collect.js` | 建议专用采集策略（严格目标轮、保留结尾的截断） |
| `src/overlay/08-instance-bridge-and-subrate.js` | 与速度统计解耦的独立生命周期订阅；共享已读快照避免重复深拷贝 |
| `src/overlay/09-instance-settings-and-notes.js` | 诊断区、测试入口、授权入口 |
| `domain-enhance.cjs` | 建议通道补授权链、重复 ID 防御、取消与超时 |
| `src/puller/03-prompt-enhance-and-exports.cjs` | 输出预算按模型能力、结果协议区分 no_suggestion / error、截断改为保结尾 |
| `tests/overlay-prompt-suggester.test.cjs` | 改为真实契约测试（真实定时器、真实投影事件、多分栏、IPC 真值） |

按必要性扩展：`renderer_bridge.py`（仅当现有桥能力确实不足时）、`inject-main.cjs`。

---

## 6. 尚未证实的风险（不得当作结论）

1. **饥饿是否为用户环境下的唯一根因**尚未实验证明；心跳降频机制存在，用户实际卡在哪一档未测。
2. **`zuEcCollect` 的归属匹配是否在真实多 workspace 场景恒成立**未验证。`zuEcCollect`（`05-enhance-context-collect.js:48-49`）用 `identity || workspacePath` 拼唯一 key，而 `zuTryBindStore`（`02-store-bridge-and-speed-v2.js:27`）在带 `want` 时用 `workspacePath` 拼 key，两者口径不同；若真实环境两者不一致，会恒返回 `owner_ambiguous` → 零建议。这条若成立，会是比 F01 更早的硬阻断。
3. **桥包装的深拷贝成本**：`renderer_bridge.py:183-207` 的 `getState()` 每次返回整窗冻结深拷贝，`subscribe` 回调不带参数。若建议功能需要独立订阅，关闭速度统计时每次 store 通知会多一次整窗深拷贝——是否可接受需实测。
4. **宿主 `control.phase` 在真实运行中的边沿形态**（React 合批、重连、换代）只在源码层确认了判定式（`SessionPane.tsx:808-823`），未在真机验证边沿频率。
5. 供应商协议覆盖范围未做真机验证；不得声称全部已验证。
