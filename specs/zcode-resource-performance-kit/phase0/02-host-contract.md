# 02 · ZCode 4.0.0 宿主渲染进程契约（顶栏 / store / 消息流 / 侧栏 / 浏览器面板）

调查日期：2026-11-28。宿主：ZCode 4.0.0（Electron，macOS arm64，实机窗口 1273×1211 @dpr2）。

## 1. 取证方法与置信度说明

- **实机确认**：CDP（`http://127.0.0.1:9229`，页面目标 `app.asar/out/renderer/index.html`）+ 只读 `Runtime.evaluate`（仅读 DOM/属性/computed style，未点击/未输入/未改任何状态）。窗口被并行会话实时操作过，两次探针之间侧栏/焦点发生过真实变化，反而提供了开合信号证据。
- **静态取证**：`/Applications/ZCode.app/Contents/Resources/app.asar` 解包（只读到 /tmp）。renderer 主 bundle 为 `out/renderer/assets/styles-D2WmIVpU.js`（7.2MB 压缩单行），**无稳定 file:line**，证据按「字符串锚点 + 前后文」引用；i18n 在 `IntlProvider-CWWc_lf7.js`。注意：已装 app.asar 含本项目渲染桥补丁，`data-zusage-*` 属性出现在 bundle 属项目补丁非宿主原生。
- **项目知识**：`.zcode/rules/overlay-ui.md`（项目已实机验证）、`renderer_bridge.py`（HOST_TARGETS L33–85，桥模板 L180/L276/L464，`BRIDGE_GEN="v3"` L21）、`turn-stats.js` L321–383。引擎包 `glm/zcode.cjs` 不含渲染层契约（已验证 0 命中）。
- 置信度标注：〔实机〕〔静态〕〔项目知识〕〔待验证〕。引擎字符串常量表证明 testid 由模板拼接（如 `` mGe=`v4-timeline` `` + `gC(mGe,…)` → `v4-timeline`），故按字面量 grep 定位源码会失败。

## 2. 顶部工具栏（含锚点候选）〔实机为主〕

结构（自外向内，全部〔实机〕）：

```
#root > div.relative.h-dvh
├─ aside.h-full.overflow-hidden.select-none        ← 左侧栏（§5）
└─ 主列
   └─ header[data-testid="workspace-header"]        .relative.flex.w-full.shrink-0.h-12.border-b.border-border/50
      └─ div.flex.h-12.flex-1.min-w-0.items-center.justify-between.gap-2.overflow-hidden.p-2.pl-58   ← 拖拽行（computed -webkit-app-region:drag）
         ├─ div.flex.min-w-0.items-center.gap-2.overflow-hidden（标题簇，no-drag）
         │  └─ button[data-testid="workspace-path"]  aria="<项目名> · <分支>"
         └─ div.flex.shrink-0.items-center.gap-0.5   ← 右侧原生操作组（no-drag，实测宽 180px）
            ├─ div…rounded-lg.border（Finder 组，50px：在 Finder 中打开 28px + 选择打开方式 20px）
            ├─ button[data-testid="conversation-share-trigger"]  aria=分享（28×28）
            ├─ button[data-testid="workspace-help-menu-trigger"] aria=帮助（28×28）
            ├─ button[data-testid="terminal-toggle"]  aria=切换终端  data-state="closed|open"（28×28）
            └─ button[data-testid="side-pane-toggle"] aria=展开侧边面板 data-state="closed|open"（28×28）
```

- **拖拽区**：整个 header 即 48px `app-region:drag`（h-12），含 39 个 no-drag 后代；穿透规则见〔项目知识〕overlay-ui §2（挂 body 的浮层须显式 no-drag）。左上角另有**独立 absolute 覆盖层** `div.@container/topoverlayer.pointer-events-none.absolute.h-14.left-0.top-0.z-20`（h-14=56px 高于 header，内含 pointer-events-auto 组：切换侧边栏〔无 testid，仅 aria〕/ `desktop-top-nav-back` 后退 / 前进 / 新建任务，x≈96–220）——不是 header 布局流成员，占掉 `pl-58`（232px）左侧保留区。〔实机〕
- **左保留区动态**：〔静态〕`pl-58`:`pl-44`:`pl-38` 按变体切换（平台/全屏），锚点实现不得硬编码 232px。
- **高度/可用宽度**：header 恒 48px（h-12），内容盒 = 48 − p-2×2 = **32px**；按钮 28px（h-7）。1273px 窗口时：标题簇 x=237 宽 298（右缘 535），右侧组 x=1081 → **中间自由区 ≈546px**。右侧组 `shrink-0` 宽度固定，标题簇 `min-w-0 + overflow-hidden` 可收缩（挤压时优先牺牲标题；ellipsis 行为〔待验证〕）。窗口宽度变化规律（flex 推断，静态）〔待验证〕：自由区 ≈ 窗宽 − 240(pl) − 标题簇 − 180(右组) − 边距。
- **锚点候选**（布局流内嵌、28px 高可行）：
  1. **右侧操作组容器首子节点**（`header[data-testid="workspace-header"] > div > div:last-child`，插入为 Finder 组之前、加 `margin-right:8px`；自身显式 `-webkit-app-region:no-drag`）。优点：与原生按钮同基线、天然 no-drag 簇内、28px 与 h-7 一致；容器为 React 管理子列表 → 插入节点可能被挤位/清除，需项目标准「周期对账挪回」（overlay-ui §3，heavy 600ms reapply 已有先例）。〔实机+项目知识〕
  2. **拖拽行中间位**（插为拖拽行第 2 子、`margin-left:auto` 推到右组左侧）：父层重渲染更频繁（标题/分支变化触发），风险高于候选 1。〔实机〕
  3. 兜底：composer 工具行 `[data-composer-leading-content]`〔实机存在〕——项目已验证的旧挂点（sysmon 现位），非顶栏，仅按 01 规格「无唯一可信锚点时回退」。
- 高度结论：**单行 22–28px 完全可行；双层上限受 p-2 内容盒 32px 约束，34px 会被 overflow-hidden 裁切**——双层设计须 ≤32px（01 规格的 28–34px 在本宿主取 28–32）。〔实机〕
- `side-pane-full-view-host` 全屏模式（见 §5）会覆盖主区，顶栏此时是否仍可见〔待验证〕（探针期间该模式开启，terminal/side-pane 切换钮 rect 未变，疑似被同坐标元素覆盖）。

## 3. 会话 store

- **取得路径**〔实机+项目知识〕：本项目渲染桥注入 `window.__zusageGetExistingConversationStore(scope)` / `__zusageConversationDiagnostics()` / `__zusageAcquireConversationStore(scope)`（v3 桥，`renderer_bridge.py` L21/L205/L375-376；scope 键 workspacePath 与 workspaceIdentity 各试一次，见 `src/overlay/02-store-bridge-and-speed-v2.js` L19–55）。诊断枚举 `{sessions:[{key:"__base__ <workspace>", topic:"conversation/<sid>", status:"live", seq}]}`。〔实机〕
- **包装层 store 形状**〔实机〕：`{getState, subscribe, off}` 仅三成员。`subscribe(callback)` 单参（`length===1`），非 selector 形态；返回 unsubscribe；回调经包装后无参调用，消费方从 `getState()` 取数（包装源码 `renderer_bridge.py` L180/L276/L464；`turn-stats.js` L376 `const off = store.subscribe(update)`）。**`off()` 先退订再 release acquire 租约**。桥 v2 起 getState 是整窗深拷贝（issue #309），热路径禁止直调（〔项目知识〕overlay-ui §1 热路径预算）。
- **state 顶层字段**〔实机〕：`{status:"live", snapshot, subscriptionId, lastError, rendererTiming, optimisticCommands, editPresentation, loadingOlder, sessionPlans, planDirectoryRevision, plansLoading, turnNavigatorDirectoryRevision, projectionReady, lifecycle:{sessionId,state:"ready",generation,revision,lastError}, openTiming}`。
- **snapshot 字段**（23 键）〔实机〕：`{protocolVersion:1, sessionId, logEpoch, seq, revision, control, availability, inputRouting, meta, config, modelTransition, usage, queue, pendingInteractions, pendingCommands, backgroundWorks, completedActivityCount, subagents, goal, plan, workspaceHookAdmission, rows, activitySummaryDismissed}`。
  - `rows = {window: Row[], totalCount, firstRowId}`；实测 window 160 行 = totalCount（全会话在窗）。
  - `control = {phase:"running", sessionEnded, canStop, stopState, stopTargetKind, activeWorks:[{kind:"primaryTurn",foregroundExecutionId,sourceCommandId,startedAt}], lastError, apiRetry}` —— phase/control 在 `snapshot.control`。
  - Row 公共键：`rowId, turnId, entityId, productTurnId, visibility, createdAt, createdAtSeq, kind, …`；kind 实测集合：turnHeader / userInput / timelineMarker / hookInvocation / reasoning / toolCall / assistantText / subagent。
- **loadOlder**〔静态〕：宿主 store 实例方法 `loadOlder()`（无参调用）与 `loadAllOlder()`（返回 `Promise<{status:"stale"|"hydrated"|"not-enough-queries", logEpoch}>`）。内部：`loadingOlder=true` → `await this.transport.rowsRange({sessionId, beforeRowId: rows.window[0].rowId, limit})` → `loadingOlder=false`；锚点=窗口**首行 rowId**，向前（更早）补页；debug 串 `[v4-store] 完整问题目录开始补拉历史 rows`。触发方：①「加载更早消息」按钮（i18n `chat.history.loadOlderMessages`）；②**冷快照首 turn 不完整时宿主自动补拉**（`[v4-pane] 冷快照首 turn 不完整，自动补拉更早行`）。
- **`not-enough-queries`**〔静态〕：turnNavigator 水合终态 `{status:"not-enough-queries", logEpoch, directoryRevision}`（真实用户问题数不足建目录时置 `turnNavigatorHydrationTerminal`；重试机 hydrated/not-enough→terminal、stale→idle、否则 attemptCount+1 退避）。
- **⚠ 缺口**：项目桥包装层**不转发 loadOlder/loadAllOlder**（〔实机〕storeKeys 仅 3 个）——03 §「包装唯一 loadOlder」在 4.0.0 需扩展桥模板或另取宿主 store 句柄；观测侧可用 `state.loadingOlder` + `rows.window.length/totalCount` 差分替代。
- **投影提交序号**〔实机〕：`data-projection-seq` 在 SessionPane 根元素（`div[data-testid="v4-session-pane-workspace-main"]`），值 == `snapshot.seq`（两次探针均同步，53467/60789）。

## 4. 消息流 / 补页 / 切换

- **timeline**〔实机〕：`[data-testid="v4-timeline"]` 即滚动容器本身（`.min-h-0.flex-1.overflow-x-hidden.overflow-y-auto`，无再上层滚动祖先）；rect x=5,y=53，宽随主列。内部：单个 `div.flex.min-h-full.flex-col` > [`[data-v4-timeline-message-layer="true"]` 消息层（`relative w-full flex-1`）+ composer 区]。〔静态〕`[data-v4-timeline-message-layer="true"]` 是宿主自己的消息层选择器常量；`v4-timeline-bottom`（回到底部钮）仅在可回滚时出现。
- **行**〔实机〕：`[data-testid^="v4-row-"]`，testid= `v4-row-${rowId}`，恒带 **`data-row-id`**；部分行带 **`data-row-kind`**（实测 timelineMarker 行有；user 行 class `group/user-row`、assistant 行 `group/assistant-row`——kind 兜底看 class）。行的稳定观测点 = `data-row-id` 集合差分。〔静态〕testid 常量 `` pC=`v4-row` ``。
- **composer**〔实机〕：`[data-testid="v4-composer"]`（`.chat-composer-region.z-20.w-full.shrink-0`）在 timeline 子树内、grid 叠放（`grid w-full > col-start-1 row-start-1 self-end`），当前非 CSS sticky；流式长会话时悬浮行为〔项目知识：overlay-ui §2 v491 已实机处理过 composer 悬浮穿越〕。
- **会话切换信号**〔实机〕：SessionPane 根 `div[data-session-pane-root][data-testid="v4-session-pane-<paneKey>"]` 上同批携带 `data-session-id`（sess_* 或 draft）、`data-session-lifecycle`、`data-session-generation`、`data-projection-seq`、`data-running-subagent-ids`、`data-goal-status/objective`；store 侧 `snapshot.sessionId` / `lifecycle.sessionId+state+generation` / `projectionReady` 同步变化。paneKey 实测 `workspace-main`（主分栏）；分屏时 `v4-split-divider`/`v4-split-close`（静态常量，实测当前无分屏）。
- **补页观测点**：`rows.window.length` 与 `totalCount` 差值（未补满时 window<totalCount）、`loadingOlder` 布尔、首行 `data-row-id` 变小 = 补页发生。〔实机字段+静态行为〕

## 5. 侧栏与面板

- **左侧主导航**〔实机〕：`aside[data-testid="sidebar"]`（`.flex.h-full.min-h-0.flex-col.overflow-hidden`，外层再包 `aside.h-full.overflow-hidden.select-none`）。**开合信号 = 宽度变化**（探针期间从有内容收至 w≈4px，全屏侧板模式；无 data-state/aria-expanded 在 aside 上）；内容含 `sidebar-search-toolbar`、`sidebar-task-list-region`、`sidebar-view-menu`、`virtual-project-toggle/menu` 等 testid。展开/收起按钮是顶栏覆盖层「切换侧边栏」（无 testid，aria 定位）。〔实机〕
- **右侧面板**：`button[data-testid="terminal-toggle"]`（aria=切换终端）与 `button[data-testid="side-pane-toggle"]`（aria=展开侧边面板）均带 **`data-state="closed"/"open"`**〔实机：closed 态实测；open 态推断自 Radix 惯例+静态，〔待验证〕〕。侧板内容承载：`side-pane-full-view-host`（全屏模式实测占满 x=4,y=4,1265×1203）、`side-pane-tab-id`、`side-pane-open-tab-item`、`side-pane-content-width`、`side-pane-ui-loading`、`side-pane-plugin-progress` 等 testid〔静态〕。终端/预览面板 DOM 容器 testid〔待验证：当前未开面板〕。

## 6. 浏览器面板 guest

- **结构**〔静态〕：guest 是 Electron `<webview>` 标签，`data-testid="browser-webview"`、class `browser-use-viewport h-full min-h-0 w-full`、带 `nodeintegrationinsubframes:"true"`、`data-browser-compositor-scale/layout-scale/transform-scale/resize-dimmed` 等 data-*；主进程 `webviewTag:!0` 开启（`out/main/index.js`）。未读其 src/URL/标题。
- **选中 tab 判定**〔静态〕：多个 webview 并存时，未选中的加 `hidden` class、选中为 `inline-flex`——即 `document.querySelectorAll('webview[data-testid="browser-webview"]')` 中 computed display != none 者为当前 tab；判定勿读 URL。
- **文档焦点区分**：guest 聚焦时主页面 `document.hasFocus()` 仍可为 true（同 renderer 挂载）；可靠区分需 `document.activeElement` 是否落在 webview 元素/面板内〔待验证：面板未开无法实测〕。工具栏 testid 家族：`browser-address-input/back/forward/refresh/more/devtools-button`、`browser-load-error`、`browser-permission-*`、`browser-responsive-*`、`browser-design-*`〔静态〕。
- **挂载位置**：面板关闭时主 DOM 无 webview/iframe（〔实机〕guests=[]）；guest 仅在面板打开时存在——观测代码必须容忍缺席（03 规则「未检测 guest 不说明无卡顿」的宿主依据）。

## 7. 前后台信号

- 〔实机〕`document.visibilityState === "visible"`（探针全程）；`document.hasFocus()` 在两轮探针间由 true 翻转为 false（用户切走）——**窗口失焦可观测事件 = 标准 `window` 的 `blur`/`focus`**，无宿主私有事件；遮挡（occlusion）只影响 visibilityState 与定时器节流（〔项目知识〕overlay-ui §1 度量先核对 visibilityState）。失焦判定建议：`!document.hasFocus()` 三态化（他窗/他 app/guest 不可区分，见 §6）。

## 8. 宿主契约总表（含 fail-closed 建议）

| 能力 | 选择器/属性/API | 证据 | 失配时 fail-closed |
|---|---|---|---|
| 顶栏容器/高度 | `header[data-testid="workspace-header"]`，48px，内容盒 32px | 实机 | 缺 header→回退 composer 工具行锚或安全隐藏（01 规格既定） |
| 右侧操作组 | `header>div>div:last-child`（无 testid）；成员按钮 testid 见 §2 | 实机 | 锚点不存在/按钮数异常→不挂载并在设置说明原因 |
| 插入组件 no-drag | 自身显式 `-webkit-app-region:no-drag` | 实机+项目知识 | 缺失=点击被拖拽吞（overlay-ui §2 既知） |
| 投影序号 | pane 根 `data-projection-seq`（==snapshot.seq） | 实机 | 属性缺席→按「旧宿主」禁用依赖序号的去重/合帧 |
| store 取得 | `__zusageGetExistingConversationStore(scope)`；scope 双键尝试 | 实机+项目知识 | API 缺失→整体降级 DB 轮询（02 分片既定） |
| subscribe | `subscribe(cb)->unsubscribe`，单参、无参回调 | 实机+静态 | 返回值非函数→立即 off 并放弃订阅 |
| 观测 state | `state.snapshot.{rows.window/totalCount, control.phase, sessionId}`；`state.loadingOlder` | 实机 | 字段缺失按不可用，不显 0 |
| loadOlder 包装 | 宿主 `store.loadOlder()/loadAllOlder()` 存在但**桥未转发** | 静态+实机缺口 | 包装不可用→仅差分观测 rows.window；禁改宿主触发判定 |
| 补页信号 | window<totalCount、loadingOlder、首行 data-row-id 变小 | 实机+静态 | 三者皆不可得→补页观测单列「不可用」 |
| 滚动容器 | `[data-testid="v4-timeline"]`（自身滚动） | 实机 | 缺失→跳过滚动观测，不猜容器 |
| 行稳定属性 | `data-row-id`（恒有）、`data-row-kind`（部分）、`group/user-row|assistant-row` | 实机 | 两类皆缺→DOM 观测降级计数 testid 前缀 |
| 会话切换 | pane 根 `data-session-id/generation/lifecycle` + store sessionId/lifecycle | 实机 | 全缺→按「会话未知」不归属，不借 last-session |
| 侧栏开合 | `aside[data-testid="sidebar"]` 宽度差分 | 实机 | 宽度恒定/缺席→侧栏观测禁用 |
| 面板开合 | `terminal-toggle`/`side-pane-toggle` 的 `data-state` | 实机(closed) | data-state 缺失→用按钮 aria 前缀+面板容器出现兜底 |
| 浏览器 guest | `webview[data-testid="browser-webview"]`，选中=非 hidden | 静态 | 面板关/无 webview→不检测不归因（03 既定）；绝不读 src |
| 前后台 | `visibilityState`、`hasFocus()`、window blur/focus | 实机 | 无事件→按未知样本丢弃，不视为 false |
| 全屏侧板 | `side-pane-full-view-host` 出现=主区被覆盖 | 实机 | 顶栏观测在该模式下单列或暂停 |

**plans/03 §1 观测项宿主依赖核对**：滚动✓（v4-timeline）；DOM/turn✓（data-row-id/row-kind）；loadOlder⚠（宿主有、桥未转发——需桥模板扩展或降级为差分观测）；侧栏✓（sidebar 宽度）；浏览器面板✓（browser-webview 静态，选中判定明确，实机开面板待验）；回前台✓（blur/focus）；提交序号✓（data-projection-seq）；会话切换✓。T1 节流依赖「一参 subscribe」✓（已实机确认签名）。

## 9. 待验证项

1. 顶栏在窗口缩宽/缩到最小尺寸、`pl-44/pl-38` 变体（Windows/Linux、全屏）下的自由区与标题截断行为（需改窗尺寸，本轮只读约束未做）。
2. `terminal-toggle`/`side-pane-toggle` 的 `data-state="open"` 形态、终端/预览面板容器的 testid（面板未开）。
3. `webview[data-testid="browser-webview"]` 实机结构、guest 聚焦时 `activeElement`/`hasFocus` 表现（面板未开；本轮禁止打开面板）。
4. 标题簇被挤压时的 ellipsis 与 workspace-path 最小自然宽度。
5. `side-pane-full-view-host` 模式下顶栏是否被覆盖或替换（探针期间恰处该模式，未解剖其内部）。
6. 长会话（window<totalCount）下 v4-timeline 实际滚动/补页表现与「加载更早消息」按钮 DOM 位置。
7. 多分屏（v4-split-*）与子代理窗格（sess_subagent_*）的 pane 根属性形态（当前单分栏无子代理窗）。
