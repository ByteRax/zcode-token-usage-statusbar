# 建议下一条提示词（Prompt Suggester）

## 1. 功能定位

在当前会话的 AI 回答完成后、且输入框草稿为空时，结合最近几轮合格对话自动预测用户最可能输入的一条简短提示词，以半透明幽灵文本 + `⇥ Tab` 按钮覆盖在输入框内；按 `Tab` 或点击按钮即填入输入框，按 `Escape` 或继续打字即隐藏。

## 2. 默认状态、隐私与开关

- **默认开启**：`config.json` 顶层 `suggest_enabled` 缺省为开启（仅显式 `false` 关闭）。
- **设置入口**：⚙ 设置面板 → 「提示词增强」分区顶部（紧邻「增强提示词按钮」开关卡下方）新增「建议下一条提示词」开关卡片（`.zu-suggest-enable`），由主进程 `suggest` 动作原子写入 `config.json` 并通过 `pushPluginState` 的 `suggestEnabled` 广播至所有窗口。
- **模型路由**：复用「提示词增强」已保存的模型策略——若已配置并启用自定义增强供应商，优先使用该配置；否则使用当前会话所选模型（`v4-model-config` 实时选择优先，回退快照）。
- **远控与特殊窗格隔离**：`mobileMode`（移动远控页）、`draft` 会话（无历史轮）、远端会话（`remoteSessionId` 非空）以及 `sess_subagent_*` 子代理只读窗格一律不触发。

## 3. 主进程与 Puller 接口

1. **Puller（`src/puller/03-prompt-enhance-and-exports.cjs`）**：
   - `enhanceText` 与 `suggestNextPrompt` 共用内部补全执行器，复用三协议请求（OpenAI Chat / OpenAI Responses / Anthropic Messages）、套餐凭据解密、双路由降级、密文绝不外发与 `AbortController` 取消机制；
   - `parseSingleSuggestion(raw)`：剔除 `<think>...</think>`、代码块围栏、列表编号、引号、客套前缀与自言自语独白，若模型回复 `NOTHING` 或长度超出 `2..120` 字符则返回空串（保持静默）。
2. **主进程（`inject-main.cjs`）**：
   - 白名单新增：`suggest`（保存 `suggest_enabled`）、`prompt-suggest`（校验 `suggestEnabled()`、有界 `turns` 与模型后调用 `modelPuller.suggestNextPrompt`，登记 `enhanceInFlight` 支持窗口关闭/取消中断）、`prompt-suggest-cancel`（中断在途建议请求）。
   - 旧主进程未识别 `prompt-suggest` 返回 `unknown action` 时，渲染端静默忽略，不弹报错。

## 4. 渲染端交互（`src/overlay/05-prompt-suggester.js`）

- **触发时机**：功能开启且本会话从运行态结束为完成态（或进入已完成的空闲会话）且输入框为空时，防抖 `650ms` 发起建议请求；使用 `zuEcCollect(scope, sid, { requestedTurns: 6, maxChars: 7200 })` 同步一次读取最近合格对话，并按 `sid + turnSig` 缓存 `15 分钟`（TTL）。
- **幽灵文本渲染**：
  - 锚定在 `[data-testid="v4-composer-input"]` 的父容器 `host` 内（`.zu-ghost-overlay`），同时给 `host` 添加 `data-zu-ghost-active="1"` 隐藏宿主原生 placeholder；
  - 样式色值与字号全部引用 `00-ui-a-tokens-and-icons.js` 设计 Token，`.zu-ghost-overlay` 登记在 `ZU_UI_ROOTS` 与 `00-boot-state-i18n.js` 启动自清清单；行高取 `inherit` 跟随输入框——宿主编辑器行高随字体与平台变化（Windows Segoe UI / 雅黑与 macOS 苹方不同），不写死像素值，否则幽灵基线与真实文字错位（Windows 真机实测编辑器 20px、写死的 22px 错位）。
- **采纳与冲突防护**：
  - `Tab`（无修饰键）或点击 `⇥ Tab` 按钮：调用 `input.__zcodeLexicalInputE2E.setText(suggestion)` 写入草稿并聚焦；
  - `Escape`：隐藏并标记当前轮次 `dismissed: true`。**仅限空闲态**：会话处于运行态（`zuSuggestRunningMap` 记录为真）时 keydown 处理器整体早退，不 `preventDefault`/`stopPropagation`——宿主把会话生成中的 Escape 当作「停止运行」（`packages/ui/src/v4/SessionPane.tsx` 窗口级 keydown → `handleStop("escape")`），被幽灵建议拦掉会让用户停不下模型；用户按 `Enter` 发送（无 Shift/修饰键）时幽灵立即移除——草稿本就为空、宿主发送后不会有 `input` 事件来触发清理，而运行态通知要等宿主 store 通知链才到达，这段时间里 Escape 必须已经属于宿主。
  - 输入文字、IME 组合输入（`compositionstart`）、草稿非空、或模态框/菜单（`[role="dialog"]`、斜杠菜单、模型菜单、设置面板）打开时立即隐藏。
- **生命周期**：顶层零副作用，随 `spawnInstance` 末尾 `zuSuggestBoot()` 启动，换代/销毁时调用 `zuSuggestDispose()` 清理所有定时器、DOM 与事件监听。

## 5. 验收场景

1. 默认配置下 `suggestEnabled === true`；显式关闭（`suggest_enabled: false`）后不发起任何请求、不注入样式与监听。
2. `parseSingleSuggestion` 正确过滤 `<think>`、客套前缀、自言自语、`NOTHING` 与超长内容，保留有效短句。
3. 开启后对话完成且草稿为空时展示 `.zu-ghost-overlay`；按 `Tab` 写入 Lexical 输入框；输入文字或按 `Escape` 立即隐藏；打开弹窗/菜单时隐藏。
4. 关闭开关或 `zuSuggestDispose()` 后，所有在途请求被取消，DOM、样式与事件监听清理干净。
5. `python3 sync_plugin.py`、`python3 scripts/check_ui_consistency.py --check` 及相关单测全部通过。
