# 会话资源中心 · 宿主事实（Phase 0）

> 本文只记录**长期有效的宿主事实**与其锚点，供 [specs/session-assets.md](session-assets.md) 引用。不写行号、用例数、
> PR 号（`specs/raxbox-foundation.md` ADR-0003）；定位一律用「文件 + 符号 / 字面量」。
>
> 证据记号（同 `specs/market-architecture.md`）：
> `pub:` 宿主参考源码 zai-org/ZCode 树 `a4b4445141eb7d3b3e99eada9292775383bfc44e`（v4.0.0 同步版）；
> `asar:` 已安装客户端 4.1.2 的实测或 bundle 反查，**与 `pub:` 冲突时以 `asar:` 为准**；
> `repo:` 本仓库源码。宿主升级后复核本文的结论，差异写进对应兼容规格。

## 1. 侧栏身份属性

- `asar:` 任务行恒为 `[data-testid="task-item-<taskId>"][data-task-item-key]`，但**标签名与键的形态随视图不同**：按项目 /
  最近更新 / 按未读视图与「已置顶」分组里的行是 `li`，键原样是 `<workspaceKey>:<taskId>`；按分组视图分组内的行是 `div`，
  同时带 `data-grouped-task-key`（与 `data-task-item-key` 值相同），值是百分号编码的
  `encodeURIComponent(<workspaceKey> + "\u0000" + <taskId>)`——不含裸冒号，直接读 DOM 属性得到的是编码后的原文。
- `asar:` 任务右键菜单有两种形态。按项目 / 最近更新 / 按未读视图与置顶行（Phase 0 实测）：
  `task-group-move-menu` → 置顶 / 重命名 / 归档 / 标记为未读 → … → 复制会话 ID → 前往配置 → ─ → 查看调用轨迹 → ─ → 反馈问题；
  按分组视图**分组内的行**（Phase 2 实测，Phase 0 只采过置顶行）：
  `task-group-move-menu` → 移动到顶部 → ─ → 重命名 / 归档 / 标记为未读 → ─ → … → 前往配置 → ─ → 反馈问题，**没有「查看调用轨迹」**。
  `pub:` 与之一致：`TaskActionMenuContent.tsx` 有「查看调用轨迹」，`project-sidebar/grouped/task-context-menu-content.tsx` 没有。
  任务行不在 `[data-testid="virtual-project-row"]` 内部（项目行里任务行数为 0，Phase 2 实测）。
- `pub:` `packages/ui/src/TaskListItem.tsx` 的 `taskItemKey` =
  `buildTaskWorkspaceKey(workspacePath, workspaceIdentity) + ":" + taskId`；`packages/ui/src/project-sidebar/grouped/ids.ts`
  的 `taskKey` = `buildTaskWorkspaceKey(…) + "\u0000" + taskId`，由 `TaskGroupedView.tsx` 作为 `dragId` 传给
  `grouped/task-row.tsx`，其 `groupedTaskDomKey = encodeURIComponent(dragId)` 同时赋给两个属性。
  `packages/ui/src/lib/taskQueryCache.ts` 的 `buildTaskWorkspaceKey` 即
  `packages/ui/src/store/zcodeSessionStoreSelectors.ts` 的 `resolveWorkspaceStateKey`：工作区身份非空取身份，否则取工作目录——
  两者都是**原样**字符串、不经编码。Windows 盘符（`C:\…`）或带冒号的远端身份会让普通行的工作区键自身含冒号，而会话 id 的
  形状里没有冒号，所以普通行的分隔符必须取最后一个冒号。**含冒号的键是按 `pub:` 源码推出的结论**：`asar:` 只在 macOS 上
  实测过不含冒号的路径，Windows 实机未验。
- `asar:` 置顶行容器 `div[data-testid="project-pinned-tasks"]`、最近更新 `project-timeline-tasks`、未读
  `project-unread-tasks` 都**不在项目 section 内**——会话行的项目归属不能从 DOM 祖先推断。
- `pub:` + `asar:` 项目 section 的属性在 `packages/ui/src/project-sidebar/ProjectNode.tsx`：
  `data-project-id` / `data-project-host` / `data-project-workspace-identity` / `data-project-name` / `data-primary-root-status`。
- 含义：行身份 = DOM 元组（项目：`projectId` + `hostId`；任务：`taskId` + `workspaceKey`），归属仍须经总纲 §4 的权威链确认。

## 2. 菜单结构

- `pub:` 项目动作 testid 由 `packages/shared/src/test-ids.ts` 的 `TID_VIRTUAL_PROJECT_ACTION_PREFIX` 拼出：右键菜单带
  `context-` 前缀（`virtual-project-context-create-task`、`virtual-project-context-files-<i>`、`virtual-project-worktrees`、
  `virtual-project-edit`、`virtual-project-pin`、`virtual-project-delete`、`virtual-project-manage-projects`），「…」下拉去掉前缀。
  触发器在 `packages/ui/src/project-sidebar/ProjectNodeContent.tsx`：`virtual-project-menu`、`virtual-project-files`、
  `virtual-project-create-task`；「查看文件」在单根项目是普通按钮，多根项目才是下拉菜单。
- `asar:` 右键菜单无 `aria-labelledby`；两个下拉的 `aria-labelledby` 指向项目行内的触发器。文件项按根数量可变，不能按下标定位。
- `pub:` 任务菜单在 `packages/ui/src/TaskActionMenuContent.tsx`：只有 `task-group-move-menu`（`project-sidebar/TaskGroupTaskMenu.tsx`、
  `project-sidebar/grouped/task-context-menu-content.tsx`）与 `task-restart` 有 testid；「前往配置」是
  `appHeader.goToProviderConfig`，「查看调用轨迹」是 `taskList.viewModelTrajectory`，「复制会话 ID」是
  `appHeader.copySessionId`，「反馈问题」是 `taskList.feedback`。「归档任务」在任务运行中禁用。
- `asar:` 项目右键与「…」的条目顺序：文件项（仅右键）→ `worktrees` → `edit` → `pin` → `delete` → 分隔线 → `manage-projects`；
  任务菜单：`task-group-move-menu`（子菜单）→ 分隔线 → 置顶 / 重命名 / 归档 / 标记为未读 → 分隔线 → 在 Finder 中打开 →
  复制路径 / 任务路径 / 日志路径 / 会话 ID → 前往配置 → 分隔线 → 查看调用轨迹 → 分隔线 → 反馈问题。
- 含义：项目菜单用 testid 锚；任务菜单只能用多语言文案表加结构签名，锚缺失即不注入（SA-07）。

## 3. 菜单生命周期（Radix）

- `asar:` 右键菜单与任务菜单一次 `Escape` 卸载并把焦点还给触发行。项目「…」与「查看文件」下拉：指针停在项目行上时，
  第一次 `Escape` 只关闭行悬停卡，第二次才关菜单。测试与自动化必须核对 `[role="menu"][data-state="open"]` 归零。
- `asar:` 隐藏窗口会节流动画，关闭的 Radix 菜单停留在 `data-state=closed` 且焦点被困；实机验收用可见窗口并加反节流开关。
- `repo:` 注入先例 `src/overlay/05-project-open-folder.js`：捕获阶段记录来源行、克隆原生项并剥掉宿主身份属性、
  激活后补发 Escape。`asar:` 非 Radix 的注入项可用 document 捕获阶段的 `keydown` 桥接上下键与 Enter。

## 4. 扩展视图与实例绑定

- `pub:` 视图契约在 `packages/shared/src/extension-host/views.ts`：`ViewDefinition { entry, onDidOpen?(view), tools, resources }`，
  `ViewTool.run(input, call)` 的 `call.view` 是 `ViewInstance { id, viewId, scope, notify(uri), onDidClose }`。
  `packages/desktop/src/extension-host/viewHost.ts` 的 `ViewHost.open` 用 Window Host 生成的 `instanceId` 构造实例、
  调用 `onDidOpen`，`request` 按 `instances.get(instanceId)` 路由，`closeAll` 在 Window Host 断开时关闭全部实例。
- `pub:` `packages/services/src/extensions/viewRelay.ts` 的 `prepareView`：`instanceId = randomUUID()`；**app 作用域视图的
  scope 恒为 `{kind:"app"}`，其它视图用 Renderer 传来的 scope**。`requestOpen` 在没有窗口监听时回 `host-unavailable`，
  否则向全部监听窗口广播、首个 ack 胜出。
- `pub:` `packages/ui/src/extension-slots/components/ExtensionViewPane.tsx` 把快照写到 DOM：
  `data-extension-view-id` / `-phase` / `-gen` / `-instance` / `-sandbox` / `-scope` / `-input-path`。
- `pub:` `packages/ui/src/extension-slots/adapters/ExtensionViewsProvider.tsx` 的 `onDynamicViewOpenRequests` 只取
  `request.viewId` 打开标签，scope 仅写日志。`asar:` 安装版 bundle 同样（R01 成立）。
- `pub:` `packages/ui/src/extension-slots/adapters/extensionViewPage.ts`：页面请求一律带 `instanceId`（由 adapter 闭包注入，
  页面参数不能覆盖）；页面只能调 `tools/*` 与 `resources/*`；`ui/open-link` 只放行 http(s)；页面能力 `canDownloadFile: false`。
- `pub:` `ExtensionViewPane.tsx` 写进锚点的 `data-extension-view-id` 是 `tab.viewId`（`<pluginId>@<mkt>/<viewId>`），**不带**
  标签 id 的 `extension-view:` 前缀；`data-extension-view-instance` 没有快照时是空串。`asar:` 宿主 4.1.2 同
  （`zcode-token-usage-statusbar@<市场>/session-assets`）。陷阱：把标签 id 的形状当成锚点属性值，浮层会永远找不到窗格。
- `asar:` 标签 id 按 viewId 固定（`extension-view:<pluginId>@<mkt>/<viewId>`）。标签已开时再次 `ctx.views.open` **不触发
  `onDidOpen`**、实例不变；关闭后重开产生新实例。扩展进程的 `onDidOpen(view.id)`、页面每次 `call.view.id`、渲染端
  `data-extension-view-instance` 三者逐字相同。`ctx` 与 `view` 对象是冻结的，不能被替换或补丁。
- `asar:` 会话作用域视图（上下文组成）在调用未带 `sessionId` 时，实例 scope 仍是会话——来自渲染端焦点窗格。
- `repo:` 主桥既有的主窗口判定与可信来源门在 `inject-main.cjs`：`isMainWindowState`、`isLocalHostPage`、`trustedSender`。
- `asar:` 视图页跑在独立的 `<webview data-testid="plugin-ui-webview">` 里（`partition` 为 `persist:plugin-sandbox-v2-…`、
  `src` 为 `zcode-sandbox://shell-…`），webview 被 park 在 `[data-extension-view-id]` 锚点之外，锚点内没有子 frame。
  guest 顶层是 shell 文档，内含一个 `<iframe sandbox="allow-scripts allow-same-origin allow-forms"
  src="zcode-sandbox://plugin-…">` 承载插件文档。**guest 顶层的 `window.top === window.parent === window`**：页面的
  `window.parent` 不是宿主页，`postMessage` 到不了宿主页，宿主页与视图页之间没有任何直接消息通道。shell 主世界里没有
  `window.zcode`。宿主页主世界可以调用 `webview.executeJavaScript`——本功能不依赖它。
- `asar:` 扩展进程调用 `view.notify(uri)` 后，订阅了该 uri 的页面在 3 ms 内收到 `notifications/resources/updated` 并重新
  取数（既有上下文视图实测）；`pub:` 未订阅的 uri 不投递（`extensionViewPage.ts` 的 `subscribed`）。
- `asar:` 打开时序：请求文件落盘 → 扩展取到 42～119 ms → `views.open` 2～4 ms 后 resolve → 再过 18～36 ms 触发
  `onDidOpen` → 再过 6～21 ms 锚点的 `data-extension-view-instance` 才出现在 DOM 里；标签已开时 `views.open` 照常
  resolve，但没有 `onDidOpen`、实例 id 不变。
- `asar:` 宿主 4.1.2 的 `session-assets` 视图（侧边面板收起时由右键打开）另测：请求落盘 → 锚点以 `preparing` 入 DOM
  约 90～350 ms → 约 16 ms 后 `mounted` 并写入实例 id → 再过约 140 ms `running`；应答里的实例 id 与锚点逐字相同。
  浮层点击到请求落盘之间另有主桥取插件请求的节拍（聚焦每秒、失焦可见 5 秒、全隐藏不取），不属于绑定链耗时。
- 含义：新视图必须是 app 作用域，目标只能靠实例绑定（SA-01、SA-06）；多窗口无法定向（SA-09），窗口计数复用既有判定；
  绑定结果只能经「扩展 → 应答文件 → 主进程 → 请求回执 → 浮层」回到浮层，页面不参与回传（总纲 §5）。

## 5. 原生 sessions 门面

- `pub:` `packages/shared/src/extension-host/capabilities.ts` 的 `sessions.listProjects` / `listSessions` / `readSession` /
  `readRows` 四个读的 grant 都是 `sessions.read`，范围是「本机 Host 的全部会话可读，已连接来源的会话能列出」。
  `packages/shared/src/extension-host/grants.ts` 的 `SESSION_GRANT_CHAIN`：fullAccess ⊇ write ⊇ read。
  入参 schema 取自 `packages/session-control/src/contract/app.ts`（`appListProjectsInputSchema`、`appListSessionsInputSchema`、
  `appReadSessionInputSchema`）与 `packages/shared/src/extension-host/sessions.ts`（`sessionReadRowsInputSchema`）。
- `asar:` 入参：`listProjects({})`；`listSessions({project?, archived?: "exclude"|"include"|"only", limit?, cursor?})`，
  缺省排除归档；`readSession({sessionId, view: "summary"|"messages"})`，`view` 必填；`readRows({sessionId, limit})`，
  `offset` 被拒；`openSession` 的 `session` 与 `sessionId` 二选一。
- `asar:` 出参：项目 `{projects:[{project:{kind:"app",projectId,sourceServerId},title}], searchScope}`；会话列表
  `{sessions:[{session:{kind,workspacePath,sourceServerId,sessionId,project:{kind,projectId,sourceServerId}}, title, status,
  availableActions, updatedAt, archived, pinned}], nextCursor?, searchScope}`；`summary` 视图同列表行；`messages` 视图只有
  `{id, role, text}`；`readRows` 是 `{logEpoch, revision, rows, hasMore}`，没有 FilePart 结构。游标翻页与不分页结果一致。
- `asar:` **成员按项目归属过滤，不按目录**：同一根目录上的两个项目（其中一个的任务被移了过去），
  `listSessions({project})` 各自只返回 `project.projectId` 等于该项目的会话，被移走的任务不出现在原项目里；
  每个成员自带 `session.project.projectId`，可做反向校验。宿主索引里没有真实会话的占位任务行，门面不列。
- `asar:` 负例：未知会话 `forbidden`，畸形或空 id `invalid-input`。
- 含义：门面提供归属权威，但不提供 FilePart（SA-02、SA-03）。
- **授权框要显式请，门面读取不会弹框**（2026-12-06 真机补正）。`pub:` `docs/plugins/extension-host.md` §18.1 H12
  `grants.request()`（能力表 `grants.request`，`grant: none`，后端 Renderer；`packages/services/src/extensions/
  grantRequestRelay.ts`、`packages/ui/src/extension-slots/adapters/useExtensionGrants.ts` 的 `useExtensionGrantRequests`）：请持有
  视图的窗口弹授权对话框并等用户决定，只弹清单声明的档位；已授予时不弹、直接回生效档位 `{granted}`；用户取消不是错误
  （回不含新档位的 `granted`）；没有窗口在听报 `host-unavailable`；同一插件的在途请求合并成一次。未授权时的门面读取
  **不弹框**：`packages/services/src/extensions/sessionsBackend.ts` 直接抛 `not-granted`。启动页（「新标签页」）的扩展分区给
  待授权的插件一行「需要授权 / 授权」（`ExtensionLauncherSection.tsx`，测试标识 `extension-grant:<插件 id>`），走同一只对话框。
  宿主自己的样例扩展也是这样调的（`packages/desktop/test/e2e/fixtures/fs/plugins/plugin-extension-jarvis-host/…/extension.js`）。
  `asar:` 4.1.2 实证：清空 `grants.json` 的档位后重启，宿主日志 `extension grants need consent … (declared grew)`、启动时
  `held=0`；原实现只做门面读取，点「去授权」只得到「未获得授权」。改成先 `ctx.grants.request()` 后，宿主日志依次是
  `grants.request plugin=… dialog=yes` → 渲染端 `grants.request {shown:true, granted:false}`（取消）→
  `acked … granted=none`；再点一次 → `extension-grants.grant OK` → `grants.request {shown:true, granted:true}` →
  `acked … granted=sessions.write`，`grants.json` 的档位落盘。对话框 `data-testid="extension-grant-dialog"`，按钮「取消 / 授权」，
  标题「允许「<插件 id>」读取和操作会话吗？」（档位是插件既有的 `sessions.write`，本功能没有新增声明）。

## 6. 项目归属、归档与同步

- `pub:` `packages/services/src/project-storage/legacy-tasks.ts` 的 `admitTaskIdentity`：非 fork 任务经
  `uniqueRootProject(hostId, workspacePath)` 归属——该 Host 上恰好一个活动项目的某个根完全等于工作目录，否则 `project_id` 为空，
  之后只有用户组织操作能改；fork 继承父行的 `project_id`，父行未决时抛 `Fork parent ownership is unavailable`。
- `pub:` CLI 侧成员查询在 `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/v4-bridge.ts` 的 `loadStoredSessionSummaries` →
  `sessionStore.listSessions({directory: workspacePath, taskTypes: TASK_LIST_SESSION_TYPES, workspaceID: null})`
  （`adapters/src/storage/session-store/repositories/sessions.ts`），条件含未删除、不在 `session_purge`、`directory` 精确相等。
  这一层按目录取，同目录的两个项目在这一层是同一集合；项目级的区分发生在其上（§5）。
- `pub:` `packages/services/src/zcode-agent/zcodeTaskIndexSyncer.ts` 的 `subscribeIndexTopic` 与
  `zcodeAgentService.ts`：已恢复工作区的订阅是 `existing-only`，没有 CLI runtime 时只进入 dormant。
  `asar:` 没有可用供应商时任务不落索引，补上供应商后的下一次同步才出现；fork 行要等父行归属决定后的下一轮。
- `asar:` 归档权威是宿主索引（门面 `archived`），CLI 的 `session.time_archived` 单独存在不构成宿主归档；删除的会话不在任何列表。
- 含义：门面列表可能滞后于 CLI 库，按 `partial` 表达；V1 不读 tasks-index（SA-02、SA-04）。

## 7. FilePart 与 artifact 存储

- `asar:` 真库的 FilePart 全部位于**用户提示消息**（`semantics` 为 `real_user` / `user_prompt`，同消息的兄弟 part 只有
  `text` 与 `file`，没有 `tool`）。工具产出的图片不是 FilePart，留在工具输出的 artifact 引用里。file part 归为七类签名：
  artifact 图片（无 `filename` / `source`，即粘贴的图片）、artifact 附件（带 `filename`、`source{type:"file",path,text}`、
  `metadata.sha256`、`originalUrl`，即文件选择上传）、inline 文本引用、`local_ref`（仅元数据，`recoverability:"metadata_only"`）、
  inline 截断引用（`preview_only`、`truncatedByTokenCap`）、小文本全文内嵌（没有 `source`；`url` 是宿主的占位符，用户给
  相对路径时它就是相对路径——真库样本即此形态）、带 `source` 的 artifact 图片。粘贴的图片与
  上传的图片在 `metadata.image` 里带 `width` / `height` / `originalWidth` / `originalHeight`（`resized` 位真假都有：
  被宿主缩放过的保存副本尺寸小于原尺寸）；最后那类带 `source` 的 artifact 图片
  `metadata.image` 只有 `maxDimension` / `resized` / `transformedSizeBytes`，**没有宽高**。artifact URI 形如
  `zcode-artifact://<sessionId>/tool-result-<uuid>`；artifact id 恒为小写带连字符的 UUID。
- `asar:` 会话 id 三种形态并存：`sess_<uuid>`、子代理会话 `sess_subagent_agent_<uuid>`（`task_type` 为 `subagent_child`、
  带父会话）与旧版 CLI 的 `session_<32 位十六进制>`；附件只出现在第一种与旧形态的会话里。`pub:`
  `createSessionId(id?)` 返回 `` `sess_${id ?? crypto.randomUUID()}` ``（`apps/zcode-cli/packages/contracts/src/interfaces/shared.ts`），
  子代理会话由 `createSessionId("subagent_" + agentId)` 生成（`apps/zcode-cli/packages/core/src/subagent/runner.ts`）；宿主的
  会话 id 校验 `SESSION_ID_PATTERN = /^(?:sess|session)_[A-Za-z0-9._-]+$/`（`packages/session-control/src/contract/common.ts`）。
  `repo:` 既有 `SESSION_ID_RE` 只认 `sess_` 前缀。
- `asar:` fork 会话继承的消息带 `metadata.forkOrigin {messageId, sessionId}`，继承的 part 引用父会话的同一个 artifact
  （同一 URI 在两个会话里重复出现）。会话类型有 `interactive`、`fork`、
  `subagent_child`、`selection_side_chat`，后两者以 `parent_id` 挂在父会话上。
- `pub:` 生产者都在 `apps/zcode-cli/packages/core/src/runtime/helpers/`：
  - `attachment-artifacts.ts` 的 `persistAttachmentDataUrl`：有 artifact 存储与会话 id 时把 data URL **原样作为 text/plain**
    写成 artifact（`toolCallId` 为 `attachment-<n>`）；否则回退成 `storageKind:"inline"` 且 `url` 就是 data URL。
  - `attachment-media-resolver.ts`：图片、PDF 等按路径读取后经上一条持久化；`metadata.sha256` 取自文件读取结果
    `read.revision?.hash`，是**原文件**的哈希；`sizeBytes` 是原文件大小。
  - `attachment-image.ts` 的 `prepareImageDataUrl`：图片先经图像处理器准备（可能缩放），保存的是准备后的数据；
    `metadata.image` 带 `resized`、`width` / `height` 与 `originalWidth` / `originalHeight`、`transformedSizeBytes`。
  - `attachment-path-reference.ts` 的 `resolvedInlineTextAttachment`（小文本全文内嵌）：没有 `source`；`url` 是占位符
    `attachment.path ?? attachment-<n>`；`filename` 是 basename；`mime` 是 `text/plain`；`metadata` 带 `originalUrl`、
    `preview{text, truncated: false, originalBytes}`、`recoverability: "provider_ready"`、`sizeBytes`（全文 UTF-8 长度）、
    `storageKind: "inline"`。调用点在 `attachments.ts` 的 `resolveTurnAttachment`：非图片、非 PDF 且内容不是
    data URL / artifact URI 的附件走这一支。
  - `attachment-path-reference.ts` 的 `resolvedPathReferenceAttachment`（`local_ref`，降级原因：二进制、图片 / PDF / 文本 /
    视频过大等）：`recoverability: "metadata_only"`，`source` 由调用方决定、可有可无；现行源码在 `metadata.pathReferenceText`
    里留一份说明，`asar:` 真库样本里**没有**这个键——数据层不得依赖它。`attachments.ts` 里还有一种没有 `source` 的
    `local_ref`：`topic-history` / `clipboard-text` 的文本材料先写成 `toolCallId` 为 `text-attachment-<n>` 的 artifact
    （`toolName: "prompt-attachment:text"`、`extension: "txt"`、`retention: "session"`），再按落盘后的本地路径引用。
  - `attachment-placeholder.ts` 的 `resolvedPlaceholderAttachment`（附件没读成）：`metadata.errorCode`、
    `recoverability: "metadata_only"`、`storageKind` 为 `local_ref`（有 `attachment.path`）或 `metadata_only`（没有）。
    `errorCode` 的取值见 `attachments.ts` 与 `attachment-media-resolver.ts` 的调用点：`attachment_read_failed`（读取失败；
    宿主的 `isFailedTextAttachmentPlaceholder` 也只认这一个，`agent/message-history.ts`）、`attachment_not_file`、
    `attachment_pdf_invalid`、`attachment_image_invalid`、`attachment_image_resize_failed`、`attachment_video_invalid`。
  - `attachments.ts` 的 `resolveTurnAttachment`：URL 附件（`attachment.type === "url"`）落成 `storageKind: "remote_ref"`、
    `mime: "text/uri-list"`、`recoverability: "metadata_only"`，没有内容。
- `pub:` FilePart 元数据的类型在 `apps/zcode-cli/packages/contracts/src/interfaces/session-store.port.ts`：
  `storageKind?: "inline" | "artifact" | "local_ref" | "remote_ref" | "metadata_only"`；
  `recoverability?: "provider_ready" | "rebuildable" | "preview_only" | "metadata_only" | "missing"`；
  `FilePartSource.type` 是 `file` / `symbol` / `resource`；`MessageSemanticsOrigin` 是
  `"real_user" | "agent_runtime" | "system" | "migration" | "import"`（`asar:` 真库里带 FilePart 的消息只有 `real_user`）。
- `pub:` `apps/zcode-cli/packages/core/src/agent/file-part-hydration.ts`：`source.type` 还有 `symbol`、`resource`；
  `mime` 可能是泛型 `image/*`，具体类型以 data URL 头为准。
- `pub:` artifact 存储在 `apps/zcode-cli/packages/adapters/src/storage/index.ts`：
  `<root>/<sanitizePathSegment(sessionId)>/<sanitizePathSegment(toolCallId)>-<artifactId>.<ext>`，`artifactId` 恒为
  `tool-result-<uuid>`；写入时 URI 的两个组件各做 `encodeURIComponent`，`sanitizePathSegment` 把 `[a-zA-Z0-9._-]`
  以外的字符替换为 `_` 并截断；读取时 `parseArtifactUri` 对两个组件各做一次 `decodeURIComponent`、只查非空（不限长度、
  不拒绝多段路径、不校验形状），再对会话目录 `readdir`，取**第一个**名字包含 artifact id 的条目；data-URL 头部读取有上限
  （`DATA_URL_HEADER_MAX_BYTES`）。
  artifact 根由宿主配置 `storage.dir` 派生（`create-app.ts`：`<storageRoot>/cli/artifacts`），CLI 库路径则由
  `storage.sessionDbPath` 单独配置（`session-store.ts` 的 `getSessionDbPath`）：默认布局下两者同级，但来源不同，
  数据层不得从库路径反推 artifact 根。
- `asar:` 用户附件的 artifact **是 `.txt` 的 data-URL 文本容器**，不是原始字节：粘贴图片落 `prompt-*`、文件选择上传落
  `attachment-*`。目录里的 `call_*` 是工具结果（`json` / `txt` / `png` / `jpg` / `bmp`），与 FilePart 无关。
  按「目录枚举 + 条目名包含 artifact id」解析，实测无多命中。
  `asar:` 2026-12-06 结构复核（只读，只出计数）：真实库 289 个 file part 里带 artifact URI 的 261 个（无 `source` 219、
  带 `source` 42）容器**全部**以 `data:` 开头，没有原字节容器。合成数据与测试夹具里 FilePart 的 artifact 一律写成
  data-URL 文本：写成原字节时数据层回 `unavailable / invalid_data_url`，缩略图与预览全部失败，而真机截图里这种失败
  会被误读成「上传的图片本来就没有缩略图」（P3 的隔离实例种子犯过，第三批夹具改正）。
- `pub:` + `asar:` CLI 库 `session` / `message` / `part` 表带 `session_purge_*` 触发器与 `sequence` 自填触发器；
  **不同代际的列集不同**（`pub:` 基线的 `session` / `session_purge` 没有 `owner_project_path`，`asar:` 有），
  不同安装的 tasks-index `tasks` 表**列顺序也不同**。
- `repo:` SQLite 的 `json_extract` 遇到一行畸形 JSON 会让整条查询报错，所以数据层不能靠 SQL 过滤 `part.data`：
  必须逐行在 Python 侧解析，坏行按「不可读」保留元数据与原因，不能让整个范围失败（夹具契约测试锁定了这一行为）。
- 含义：默认集合 = artifact 附件与内嵌附件，文件引用可选，工具产出不纳入（SA-05）；列集以 `PRAGMA table_info`
  现场探测为准，按列名取值（SA-03）；artifact 解析镜像宿主 reader 并加严，按**有界解码 data-URL → 魔数校验**取内容
  （总纲 §9 安全不变量）。

## 8. 桥能力

- `asar:` 渲染端 preload 桥（`pub:` `packages/shared/src/platform.ts` 的 `SaveFileRequest` 等）提供打开 / 定位 / 另存为 /
  选择文件等；**没有** `openSession`，会话导航只能经扩展进程的 `ctx.sessions.openSession`，且只有会话级。
- `asar:` 扩展进程只有 Node 能力，没有 Electron 的 shell 与 dialog；主进程（`repo:` `inject-main.cjs` 注入在 Electron 主进程）
  可用 `shell` / `dialog`。
- `pub:` `packages/shared/src/mcp-apps/contract.ts` 的内容上限针对持久化的显示内容，不针对视图工具结果；视图工具结果的
  上限由总纲 §7 自定。
- 含义：文件动作在主进程执行（SA-08）；「打开来源会话」不承诺消息级定位。

## 9. 现有扩展 ↔ 主桥链路（复用面）

- `repo:` `plugins/zcode-token-usage-statusbar/extension-main.cjs`（扩展进程）：`ext-open-request.json`（主 → 扩展，
  `OPEN_REQ_FILE`）、`ext-open-ack.json`（扩展 → 主，单槽，后到覆盖）、`SESSION_ID_RE`、`STALE_OPEN_REQ_MS`、
  `OPEN_REQ_POLL_MS`；对运行目录根只保留一个 `fs.watch` 与一个 10 秒周期定时器；`onRuntimeDirEvent(listener)` 是给
  挂载模块共享的运行目录事件源（watch 事件带文件名转发，每轮询拍以空文件名通知一次），行情挂载模块
  （`createMarketMount(ctx, { …, onRuntimeDirEvent })`，模块文件 `extension-market.cjs`）是「同一激活事务内惰性
  `require` 并激活、失败吞掉」的先例；Python 候选链 `pythonCandidates` 与一次性调用 `runZusageCli`；视图注册先例
  `ctx.views.register("context", { entry, onDidOpen, tools, resources })`，页面侧用 `window.zcode.subscribeResource(STATE_URI)`
  与 `onResourceUpdated` 消费 `view.notify`。
- `repo:` `inject-main.cjs`（Electron 主进程）：
  - 渲染端 → 主进程：浮层把请求推入窗口上的队列，主桥在泵节拍里 `pollPluginRequests` 取走并按 `action` 分发（聚焦时
    每拍、失焦可见时限频）；发送方经 `isMainWindowState` / `isLocalHostPage` / `trustedSender` 校验。
  - 主进程 → 渲染端：`deliverPluginRequest(wc, requestId, result)` 在受信窗口内执行脚本、调用浮层登记的回调，可以在异步
    处理完成后才回；`pushPluginState` 走状态推送通道。异步处理先例：`handleUsageDetailRequest`、`handleMarketSettingsRequest`。
  - 主进程写请求并等应答的先例：`writeExtOpenAndWaitAck`——原子写请求文件后有界短轮询应答（定时器 `unref`、`finally`
    清理），`quotaDetailLocate` 用它把应答内容作为请求结果回给渲染端。
  - 运行目录监听先例：`zuMarketWatchStart` / `zuMarketWatchStop` / `zuMarketWatchRetry`——按启停管理的 `fs.watch(HERE)`
    （文件名前缀过滤、去抖、出错慢重试、退出时释放）。
- `repo:` [RaxBox Foundation](raxbox-foundation.md) 对数据层的约束：`zusage.py` 是单文件分发，不得为它新增顶层无条件 import
  的本仓模块；既有只读入口 `zusage._ud_open` 是先例——`zcode_db_path()`（配置显式覆盖优先）→ `_ro_db_uri()` →
  `PRAGMA query_only=ON`，失败不回落普通连接。新读路径的复用点是严格只读工厂 `zusage._open_ro_strict(path, probe)`
  （同一套语义，另带打开前存在性预检、行按列名取）；`HostContext` / `open_context` 服务用量读取（`get_usage` 的查询
  形状固定），不适用于读 `part` 行——Foundation 规格把 `_ud_open` 等三处「恒 zcode 的特性专用读」明确列在注册表
  分派命题域之外，本功能属同一类。`tests/test_ro_db_uri.py` 静态守护运行期 Python 模块不得手拼 SQLite URI；
  库路径解析是 `zusage`、逐问脚本、主桥三端镜像的高危区，新代码只复用、不重写。
- 含义：新协议的请求、应答、票据、结果文件落在运行目录根下并带独立前缀（总纲 §5），扩展侧把前缀并入既有监听与周期
  节拍，主侧复用上述先例；不改旧协议语义，不新增周期定时器；worker 复用候选链（SA-10）。

## 10. 已知限制（不是缺陷）

- 宿主是单主窗口产品，`views.open` 是广播：多窗口定向无法证明（SA-09）。
- 视图页与宿主页之间没有消息通道（宿主设计，见 §4）：页面 → 浮层的任何回传都必须改走扩展进程与文件（总纲 §5）。
- 休眠工作区不索引新会话，直到其 runtime 启动。
- 项目编辑器的「添加文件夹」走系统目录选择器，无法自动化；多根与同 cwd 夹具只能直写隔离实例的索引。

## 11. 视图页沙箱：样式变量、主题推送、内容安全策略

宿主版本与取证方式同 §4（固定版本的宿主源码加隔离实例实测；界面分册 §2 引用）。

- `pub:` 扩展视图页复用 MCP App 的页面层（`packages/ui/src/extension-slots/adapters/extensionViewPage.ts` 的注释与
  `createExtensionViewPage`）：沙箱 webview、端口 transport、官方 AppBridge。页面地址形如
  `zcode-sandbox://plugin-<摘要>/instance/<沙箱 id>/index.html`，`window.parent` 是它自己。
- `pub:` 宿主**不向页面注入 CSS 变量**。`buildPluginUiHostContext` 把宿主根元素上的主题 token 换算成 MCP Apps 标准样式
  变量（映射表在 `packages/ui/src/plugin-ui/domain/pluginUiStyleVariables.ts`：`--color-background-primary`、
  `--color-text-primary`、`--color-border-primary`、`--font-sans`、`--font-text-sm-size`、`--border-radius-*` 等七十余个键），
  随 `hostContext.styles.variables` 下发；页面要自己写到根元素上才会生效。
- `asar:` 沙箱页里 `--color-background`、`--color-card`、`--color-foreground`、`--color-border`、`--color-primary`、
  `--ui-font-size`、`--font-sans` 的计算值全为空——仓库现有三个视图页写的 `var(--color-background, #141417)` 实际一直
  取回退值，主题只靠 `data-theme` 切换字面量。
- `pub:` 主题切换是推送：`extensionViewPage.ts` 用 MutationObserver 盯宿主根元素的 `class` / `style` / `data-theme`，
  一变就 `setHostContext`。`theme` 取根元素是否带 `dark` 类；主题色来自 `theme-zai-dark` / `theme-zai-light` 这类主题类
  （只增删 `dark` 类不会换色）。
- `pub:` **页面侧的订阅回调不带参数**（`aliasRuntime.ts`：`const notify = () => { for (const listener of listeners)
  listener(); … }`；`app.onhostcontextchanged = () => notify()`，工具输入 / 结果 / 取消、`setWidgetState` 后也调
  `notify()`），`window.zcode.hostContext` 是活的取值器（`get hostContext() { return app.getHostContext() ?? null }`）。
  页面必须在回调里从桥上现读，不能用回调入参。`asar:` 隔离实例 4.1.2 经设置页切主题实证：回调入参为 `undefined`，
  桥上的值随之更新——按入参写的页面切一次主题就落到「浅色 + 旧变量」的混色态（界面分册 §2、§6）。
- `asar:` 推送实测（zai 主题，界面字号 14）：深色底 `#161616`、次级面 `#202020`、正文 `oklch(97% 0 0)`、分隔线
  `#ffffff1a`；浅色底 `#f8f8f8`、次级面 `#ffffff`、正文 `oklch(20.5% 0 0)`、分隔线 `#0d0d0d1a`。两套里
  `--color-text-info`、`--color-border-info`、`--color-ring-*` 都是纯黑或纯白：**这套主题没有品牌色**。界面字号随根元素的
  `--ui-font-size` 设置变（`--font-text-sm-size` = `calc(14px - 2px)`）。
- `pub:` 沙箱 CSP（`packages/desktop/src/main/pluginSandbox/csp.ts` 的 `buildPluginSandboxCsp`）：`default-src 'none'`；
  `script-src 'self' 'unsafe-inline' blob: data:`；`style-src 'self' 'unsafe-inline'`；`img-src 'self' data: blob:`；
  `media-src 'self' data: blob:`；`font-src 'self' data:`；`connect-src` 与 `frame-src` 缺省 `'none'`；
  `worker-src 'self' blob:`；`object-src 'none'`；`form-action 'none'`。权限策略关掉摄像头、麦克风、定位、屏幕捕获、
  支付、USB 与剪贴板读取。
- `asar:` `data:` 与 `blob:` 的 PNG、SVG 作为 `<img>` 的源都能显示；Canvas 2D（含 `toDataURL` / `toBlob`）、
  `createImageBitmap`、IntersectionObserver、ResizeObserver、`matchMedia` 都在；`navigator.clipboard.writeText` 存在
  （是否可写未测）。页面上没有 CSP 的 meta 标签，策略由自定义协议的响应头下发。
- `asar:` Chromium 对「文件头完好、数据坏」的位图（魔数与尺寸块有效、数据块不是合法压缩流）给 `<img>` 派发的是 `load`
  而不是 `error`：`naturalWidth` / `naturalHeight` 取自文件头，画面空白，`img.decode()` 一直不结算（既不 resolve 也不
  reject）；同一份字节 `createImageBitmap`（传 Blob，或传这张已加载的 `<img>`）拒绝 `InvalidStateError`（2026-12-06
  隔离实例 4.1.2 的引擎实测，探针是 IHDR 400 × 100、IDAT 不是 zlib 流的 PNG）。只认 `error` 的图片路径会把这种图
  显示成空白（界面分册 §14、§15）。
- `asar:` 焦点（2026-12-06 隔离实例 4.1.2 实测；实例在后台启动、窗口没有系统焦点，另用 CDP
  `Emulation.setFocusEmulationEnabled` 让页面按「已聚焦」处理再测一遍，两种模式结果一致）：在沙箱视图页里，鼠标点置灰的
  按钮、点不可聚焦的区域（标题文字）、点一个随即被移除的按钮（「重试」），`document.activeElement` 都落到 `body`；点
  `tabindex="0"` 容器内部的文字则落到该容器。引擎对失去焦点的元素派发 `focusout`（`relatedTarget` 为空；焦点落到别的元素
  时是该元素），派发时 `document.activeElement` 已是新位置；聚焦中的节点被移除时同样派发 `focusout`。只在容器根上监听
  `keydown` 的浮层，焦点一出去键盘就全失灵（界面分册 §15「焦点圈」）。
- `pub:` 页面发起的 `tools/call` 走 `viewHost.ts` 的 `request()` → MCP 客户端的 `callTool`，结果原样回传，这一段没有
  额外的尺寸校验。页面发起的 `resources/read` 另有上限（`MCP_APPS_UI_READ_RESOURCE_MAX_BYTES`，8 MiB）与 MIME 白名单
  （`packages/shared/src/mcp-apps/resourceMime.ts`）。MCP Apps 规范里 App 工具结果的上限（10 MiB）约束的是反方向
  （模型调用页面提供的工具），不约束本功能的视图工具。真机上大回包（原图上限 20 MiB）在 P3 实机验收里量过
  （2026-12-06 隔离实例 4.1.2）：接近上限的原图（约 19 MiB，一行应答是它的 base64、约 25 MiB）完整送到页面并显示；
  超限与超像素的由 worker 直接回 `too_large`，字节不到页面。时延数字见阶段三证据（仓库外）。
- `pub:` `window.zcode` 的完整形状见 `packages/desktop/src/renderer/src/plugin-sandbox/aliasApi.ts`（`ZcodeAliasApi`）：
  除既有视图用到的几个成员外，还有 `readResource`、`openExternal`（只放行 http(s)）、`downloadFile`（宿主代存文件，
  沙箱里 `<a download>` 被阻止）等；P3 都不使用。
- `asar:` 视图页视口就是侧栏窗格：缺省约 415 × 743（设备像素比 2）；`hostContext.displayMode` 为 `fullscreen`，
  `containerDimensions.width` 实测为 0，不能当宽度用，布局以页面自身的 `innerWidth` 与媒体 / 容器尺寸为准。
