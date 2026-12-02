# 桌面与移动远控页面的状态条架构与实施方案

**桌面和手机运行同一份完整的 `overlay.js`。** 状态条、⚙ 设置页、明细卡和样式都在 `src/overlay/` 维护。举例说，调整「药丸样式」的设置行，只改一个地方。下次分别发布桌面插件和手机脚本时，两端都会带上这处修改。

本实施方案基于 `d2cc88a`。实施从 A 阶段开始，用远控页隐藏推送管理跑通设置、持久化和调用门控，再迁移取数、速度与其余功能。

**实施状态（随 overlay v503 更新）**：A（接线与回归夹具）与 B（`manageRelayPush` 功能隐藏）已实施（feat/crossplat-statusbar @ 51cd454）并**通过真实远控页实机验收**（2026-11-29，桌面浏览器 + 调试版油猴脚本预览：管理行与只读说明隐藏、本地关闭值 `zusage3.featureEnabled.manageRelayPush="0"` 落盘、零 `mobile-relay` 管理请求、切换聊天立即等待且不残留旧目标数字、停止推送约 30s 转不可用/重开自动恢复、脚本节点传函数在真实页面生效）。含以本次源码现场组装两端脚本的集成回归 `tests/overlay-platform-adapter.test.cjs`。C（迁移取数和速度）已实施（随 overlay v498）：四个平台接口按「两端各一实现、同一返回格式」落地——`prepareFrame`（桌面 00 分片 `zuDesktopPrepareFrame` 承接粘性与今日量缓存；手机 20 分片 `zuMobilePrepareFrame` 交付前复检，无效帧丢弃，交付时已过有效窗口的帧立即按 unavailable 空态交付）、`selectView`（桌面为 08 分片实例闭包实现；手机 `zuMobileSelectView` 承接 mobileContext 目标核对，空态 `session/today` 为 null，`scopeKey` 驱动换聊天/换绑定清理；平台实现缺席时 render 保留等待态）、`publishPaneDemand`（桌面 01 分片包装 `refreshWants`，Git 关注路径仍按启用开关单独更新；手机留空，移动模式不再写桌面泵全局）、`startLiveSpeed`（桌面沿用 bridgeTick/handleSnapshot/100ms 心跳并返回 stop；手机返回空清理函数）。移动必需函数清单扩展到五项，缺失任一 fail-closed。同 SID 不同工作区、切聊天、换 binding、合法零值、缺字段与旧帧迟到由 `tests/overlay-mobile-context.test.cjs`（手机实现经脚本节点交付的 mounted 夹具）与 `tests/overlay-remote-scope.test.cjs`（桌面 sessionFor/selectView）两侧切片夹具锁定；「手机新增桌面心跳为零」由既有 mounted 断言延续锁定。锁屏/bfcache 的手机端路径未实机测（本次以桌面浏览器验收）；其挂载/恢复语义由集成回归与行为回归锁定，与「油猴脚本能否捕获页面 WebSocket、iOS 脚本管理器兼容」同为既有待实机项，非本次引入。C 阶段四接口的真实远控页行为（A 切 B、换 binding、过期恢复、手机心跳为零）已按 A/B 的桌面浏览器实机路径复验通过；桌面 `--dev` 工作树安装侧也验收了出数、关注发布、桥绑定/释放/重绑、跟随切会话及同 renderer 热重载代际递增。双栏真实拖拽未手工构造，由隔离回归覆盖。D 首批 Git/sysmon/回答统计行已实现，通过定向隔离回归、构建与插件副本一致性检查；桌面活动 renderer 直接加载 `--dev` 工作树，v499 同 renderer 热重载 gen6→7 已验证（2026-12-02）。D 第二至第五批的套餐额度、插件更新、提示词增强与模型拉取、原生上下文与压缩、项目目录及宿主动作和帮助入口均已实现并通过定向隔离回归。偏好保存通知已通过两端组装回归，覆盖同 socket 能力确认、通知合并、去重和恢复后重新握手。D 已完成，E 的桌面与真实远控页集成验收完成，本机全量回归有已复现的基线失败。详见下文「E 阶段的集成验收结果」。2026-11-29 调整（requestHostAction 未来动作的窄请求/响应前置、手机触发桌面修改不得复用 task-archive 通道）经核对不触及已实施的 A/B/C 代码，均为 D 阶段设计约束；现行上行仅显示偏好、`zuCfg.prefs` 恒六字段已有测试锁定。

## 现在改哪里最有用

桌面主桥把整个窗口的统计快照交给 `__zusageUpdate`。手机接收器则先从官方中继收帧，验证目标和顺序，再调用同一个 `__zusageUpdate`。到了每条状态条的 `render(d)`，它既要决定该显示哪个聊天的数据，又要刷新条面、设置和浮层。例如，读「今日合计」时，桌面远端分栏要按主机选数据，手机则要直接读这次已验证的投影。如果在画格子时再做选择，就容易在切聊天时沿用上一个目标的数字。[实例 render](../src/overlay/08-instance-bridge-and-subrate.js) · [手机接收与交付](../src/mobile/20-overlay-loader.js)

**建议让两端各自实现 `selectView(frame, pane)`。** `frame` 是本端最新快照，`pane` 是这一条状态条当前所属的聊天上下文。两份实现使用同一返回格式，`render` 每次取数只写一行 `const view = selectView(frame, pane)`。

| 实现位置 | `selectView` 如何取数 |
|---|---|
| `src/overlay/` | 沿用桌面的 `sessionFor`、窗口与分栏身份匹配以及现有的本地和远端选数规则，返回该聊天的会话统计和所属主机的今日量。 |
| `src/mobile/` | 把现有 `mobileContext` 的目标核对放在这里。从已验证的中继帧选唯一目标行和投影里的今日量，页面聊天已切换时返回等待。 |

建议返回 `{state, scopeKey, session, today}`。`state` 取 `ready`、`waiting`、`unavailable` 或 `upgrade`。空态的 `session`、`today` 都为 `null`，有效统计中的数值 `0` 原样保留。`scopeKey` 供界面在换聊天或换绑定时清理旧明细，两端各按自己的身份规则产生。[现有身份判断与快照入口](../src/overlay/00-boot-state-i18n.js)

两份函数各在自己的闭包中定义，启动时绑定一次。桌面入口直接选本地函数。手机的 `loadOverlay` 已经负责创建并插入 `<script>`，可以在插入前把本代函数作为该脚本节点的临时属性传入，overlay 启动时从 `document.currentScript` 取走并保存在自己的闭包里。这样仍可内嵌同一份 `overlay.js`。移动模式下函数缺失时保留等待态。这个接线方式是提议，实施时须用实际组装脚本验证首次加载和重复注入。（v497 已按此落地：组装级验证见 `tests/overlay-platform-adapter.test.cjs`；「实际组装脚本验证首次加载和重复注入」已覆盖，脚本节点传函数已在官方远控页的桌面浏览器调试预览中验证。）

## ⚙ 设置页如何维护

两端点 ⚙ 打开同一个面板。分区、设置项、排列顺序、文案和点击处理都在同一处定义。开发者改一个显示项，就改这一份面板。用户在手机选「药丸样式」时，偏好保存在手机页面，下次打开仍用药丸；电脑继续使用自己保存的样式。[设置面板](../src/overlay/09-instance-settings-and-notes.js)

「推送状态栏数据到远控页」按下文的功能隐藏规则处理。建议用 `supportsFeature("manageRelayPush")` 判断本端能否管理推送。电脑端支持，在 ⚙ 中显示开关，由桌面主桥读取和修改 `mobile_relay.enabled`。手机端隐藏该设置行和只读说明，将本端管理开关保存为 `false`。若「移动端远程控制」分区因此为空，导航一并隐藏。

验收时先在电脑开启推送，再打开手机 ⚙。手机端的 `mobile-relay` 管理请求数应为零，电脑开关仍为开启。手机仍能完成偏好握手、接收统计并刷新状态条。实施时需同步更新现行规格中关于手机保留只读说明的条款。[现行设置规则](mobile-unified-overlay.md) · [偏好握手](../src/mobile/20-overlay-loader.js)

### 如何隐藏本端还未实现的功能

**本端配置为隐藏某个功能时，必须把该功能的启用开关设为 `false`，并将关闭状态保存到本端。** 每个功能用同一个 ID 关联设置行、状态条入口和运行逻辑。桌面和手机各自通过 `supportsFeature(id)` 提供该项的显示配置。

启动和重新载入配置时，先处理隐藏项的开关，再初始化功能。轮询、订阅、手动刷新和请求入口都读取这个开关。运行中改为隐藏时，立即关闭开关，解除已有订阅、取消定时器和待执行任务，丢弃已经发出请求的迟到回执。隐藏期间再次读入旧配置也按此规则处理。功能以后恢复显示时，开关保持关闭，等用户手动开启。

验收时可把手机的 Git 开关预置为开，再以 Git 功能隐藏的配置启动。首次渲染前，手机保存的 Git 开关应已变为关。刷新页面并触发数据更新后，Git 订阅和请求的新增调用次数均应为零。手机只写本端开关，桌面继续使用自己的配置。这里的隐藏指功能的显示配置；收起设置页、窄屏折叠或等待数据都属于界面状态。

## 哪些函数适合两端同名实现

以下函数名是建议接口。源码定位以 `d2cc88a` 为准。每个接口在 `src/overlay/` 和 `src/mobile/` 各定义一次，入口在启动时将本端实现交给同一份 overlay。挂载点、设置表单、数字格式化和卡片绘制继续由原组件负责。

| 建议函数及调用时机 | `src/overlay/` 桌面实现 | `src/mobile/` 手机实现 | 对应的现有源码 |
|---|---|---|---|
| `supportsFeature(id) → boolean`，启动与重读配置时 | 按桌面已实现的功能给出显示配置。具体动作再检查当前宿主版本提供的能力。 | 用远控页已实现的功能清单判定，未登记的功能按隐藏处理。两端随后走同一段关闭开关、持久化和清理逻辑。 | [06 分片](../src/overlay/06-instance-dom-and-styles.js) `ZU_SECTIONS`、`activeSettingsSec`；[09 分片](../src/overlay/09-instance-settings-and-notes.js) `syncPanel`、`syncUpdate` |
| `prepareFrame(frame) → frame`，每次收到快照、分发给各实例之前 | 沿用 `__zusageUpdate` 对 `speed_history`、`speed_days` 的历史数据复用，以及按远端目标保存今日量的规则。 | 只取中继接收器已验收且仍有效的帧；交付时已过有效窗口的帧立即按 unavailable 空态交付，不按无效帧丢弃。以 `taskId/binding/scopeKind` 判断换目标，清除上一目标的缓存。历史明细缺失时保持缺失。 | [00 分片](../src/overlay/00-boot-state-i18n.js) `__zusageUpdate`；[20 分片](../src/mobile/20-overlay-loader.js) `frameKind`、`acceptDataOrder`、`expireReady` |
| `selectView(frame, pane) → view`，每次某个分栏渲染时 | 用 `sessionFor` 匹配本分栏；从所属主机选今日量，保留同身份的陈旧提示。 | 用 `mobileContext` 复核页面当前聊天与唯一目标行。同帧可供多次渲染，页面先切聊天时也能立即转等待。 | [00 分片](../src/overlay/00-boot-state-i18n.js) `sessionFor`、`mobileContext`；[08 分片](../src/overlay/08-instance-bridge-and-subrate.js) `render` |
| `startLiveSpeed(pane, onChange) → stop`，实例启用流式估速时 | 绑定当前 SID 的 store 和 tracker，沿用 `bridgeTick`、`handleSnapshot` 及 100 ms 心跳。`stop` 退订并清理实例计时器。 | 从普通快照路径显示投影的 `avg_tps` 等可用数据。这个专供流式估速的入口可以返回空清理函数，桌面桥绑定数和新增心跳数应为零。 | [08 分片](../src/overlay/08-instance-bridge-and-subrate.js) `bridgeTick`、`updateLive` 和移动模式的心跳判断；[移动投影](../mobile-relay.cjs) `numericProjection` |
| `publishPaneDemand(panes)`，分栏集合或归属改变时 | 沿用 `refreshWants` 向桌面泵发布本窗口关注的 SID 和工作区身份。Git 关注路径单独按 Git 的启用开关更新。 | 查询目标由可信桌面窗口和 live 桥决定。手机实现留空，聊天切换只影响本页对收到数据的选择。 | [01 分片](../src/overlay/01-git-and-doc-tooltips.js) `readPaneScope`、`refreshWants`、`publishGitPaths`；[主桥](../inject-main.cjs) `resolveMobileStatus` |
| `onDisplayPrefsChanged()`，共用设置页保存偏好后 | 本端通知为空操作。继续本窗口实例间的更新和既有 storage 回读，显示项、排序和优先级各按原键写入。 | loader 独占协议编码。同一事件内的多次偏好写入合并为一次微任务通知，旧 overlay 代际的通知作废。通知只触发 `readOverlayPrefs` 回读，比较 `show/theme/just/lang/cnNum/forceKmb` 六字段，变化时才向已确认且能力未过期的连接发送新代际。心跳沿用同一比较逻辑兜底其他存储变化，超时未确认时重发原代际；恢复页面重新等待该 socket 能力确认。 | [00 分片](../src/overlay/00-boot-state-i18n.js) `persist`、`setBarTheme`、`setBarJust`；[20 分片](../src/mobile/20-overlay-loader.js) `sendConfig`；[40 分片](../src/mobile/40-fallback-ui.js) `heartbeat` |
| `requestHostAction(feature, action, args, done)`，需要桌面主桥服务时 | 检查功能开关和允许的动作，复用 `pluginRequest` 的队列及回执。主进程继续执行原有窗口和动作校验。 | 当前上行协议只接受显示偏好，因此现阶段管理动作直接返回 `unsupported`，请求入队、回执注册和中继发送次数均为零。若未来明确新增手机可执行的桌面动作，必须先扩展窄范围的请求/响应协议；不能把 `sendConfig` 或通用配置写入当作动作通道。 | [00 分片](../src/overlay/00-boot-state-i18n.js) `pluginRequest`、`__zusagePluginResult`；[20 分片](../src/mobile/20-overlay-loader.js) `sendConfig` |
| `openHelpUrl(url)`，用户点开已允许的帮助链接时 | 复用宿主 `openExternal` 和现行浏览器后备路径。 | 用浏览器打开同一条经调用方校验的 HTTPS 链接，沿用 `noopener`。本地文件夹另外按桌面功能门控。 | [01 分片](../src/overlay/01-git-and-doc-tooltips.js) `RST_HOWTO_URL` 及多处 `openExternal`；[05 分片](../src/overlay/05-status-rotator-runtime.js) `zuRotatorPanelClick` |

`prepareFrame` 每个窗口每帧执行一次，`selectView` 每个分栏按需执行。这一区别在桌面分屏和手机先切聊天、后收新帧时都可直接验证。手机的 socket 监听由现有接收器唯一持有，恢复页面时通过 `start/suspend` 重建本代消费者。

### 功能隐藏时，开关具体要管到哪里

下表列出共享设置页背后的实际调用者。一个功能 ID 可以覆盖多个调用点。表中手机策略是对现有中继数据范围的设计建议，执行清理的范围仅限本端登记的资源。

| 功能 | 需要一起处理的入口 | 手机上隐藏时的验收 |
|---|---|---|
| Git 状态 | `refreshWants → publishGitPaths` 在路径集变化时自动 `askGitRefresh`，chip 点击也能触发刷新。桌面从已启用切到关闭时要发布空路径集，让主桥停止关注。[01 分片](../src/overlay/01-git-and-doc-tooltips.js) | `show.git` 保存为关。换聊天、重绘或热注入后，Git 路径发布和 `git-refresh` 请求数为零。 |
| 系统状态 | `sysmonWantRecalc` 汇总所有实例的兴趣，设置预览、tooltip 和精简 chip 都可能要求采样，销毁实例也会触发重算。桌面已有订阅需发一次 `want:false` 撤销。[系统订阅](../src/overlay/00-boot-state-i18n.js) · [实例兴趣与销毁](../src/overlay/12-instance-mount-and-boot.js) | 打开设置和切换精简样式均不产生 `sysmon-sub`。共享的设置回填不能重新启动采样。 |
| 套餐额度与供应商配置 | `render` 会读取模型选择，`reportQuotaSelections` 自动入队 `quota-providers`。配置面板另有手动刷新、源开关/凭据写入和登录后的 `pollQianwenState`。全局 `disposeOverlay` 还会发空供应商集合清理桌面状态。统一 ID=`planQuota`；移动端隐藏时把 `state.quotaEnabled` 关、来源列表清空，并将本端 `zusage3.featureEnabled.planQuota="0"` 保存，不改桌面 `quota_enabled` 或任何凭据。额度设置分区和 chip 隐藏；所有 `quota-*` 请求入口及 `quota-providers` 直入队列均受门控，插件状态缓存剥离额度字段，dispose 停止旧登录轮询但不向桌面发清理请求。[额度上报](../src/overlay/01-git-and-doc-tooltips.js) · [面板](../src/overlay/09-instance-settings-and-notes.js) · [销毁](../src/overlay/03-deterministic-turns-and-verbs.js) | 当前中继投影不含账户额度。手机隐藏后，首帧、偏好回填、打开设置、旧代迟到回执及退出均不产生额度请求、登录轮询、凭据写入或本端额度数据，缓存插件状态也不保留额度字段；刷新页面仍保持本地关闭。桌面账号查询、设置和来源选择保持原行为。 |
| 回答末尾统计行 | `sharedTick` 启动即执行，随后每 500 ms 扫描统计行和子代理观察器。`zuRequestTurnText` 会直接向 `__zusagePluginRequests` 写入 `turn-text`，只给 `pluginRequest` 加门仍会漏掉这条路。[扫描](../src/overlay/03-deterministic-turns-and-verbs.js) · [直接入队](../src/overlay/02-store-bridge-and-speed-v2.js) | 手机可以显示中继给出的会话速度。单独隐藏回答统计行时，统计行扫描、观察器和 `turn-text` 都为零。 |
| 插件更新、日志与重启 | `syncUpdate → updNotePrefetch` 会在红点亮起时预取，`syncNotes` 可拉正文和历史。重启动作还可从设置页脚触发。统一 ID=`pluginUpdates`；移动端隐藏时保存本端 `zusage3.featureEnabled.pluginUpdates="0"`，更新设置分区与页脚重启入口隐藏，齿轮红点不触发日志预取；`syncNotes`、历史查询及 `check/update/relaunch`、更新器配置请求均须阻断，迟到回执不改 UI。[更新设置](../src/overlay/09-instance-settings-and-notes.js) | 模拟红点并打开设置，日志正文/历史读取、更新器配置、更新与 `relaunch` 请求次数为零；页面关闭清理不产生更新动作请求。桌面设置与待重启红点、日志、更新流程保持原行为。 |
| 提示词增强与模型拉取 | 统一 ID=`promptEnhance`。移动端隐藏时保存 `zusage3.featureEnabled.promptEnhance="0"` 本端关闭值；`epRestoreDraft` 不调用 `epLoadHosts(false)`，自动增强工具按钮、设置分区及测试/取消控件隐藏或阻断；供应商列表、增强配置、模型列表/拉取/探测/应用、增强与增强历史读写均由统一 `pluginRequest` 功能门阻止入队。供应商/模型加载、增强测试、输入框增强及增强历史读取的异步回执在写回 UI 前复核功能和实例/请求代际。[设置与模型请求](../src/overlay/09-instance-settings-and-notes.js) · [增强操作](../src/overlay/11-instance-toolbar-chips.js) | 手机建面板、恢复草稿、打开模型设置及退出均无桌面供应商/模型/增强请求；旧代迟到的增强结果不得改写输入框或测试结果。桌面增强和模型拉取沿用既有开关与请求行为。 |
| 原生上下文与压缩 | 原生上下文展示/按钮增强统一 ID=`nativeContext`，移动端关闭 `state.ctxEnh` 并沿 `zusage3.ctxEnh="0"` 持久化；上下文扩展按钮、读取原生 aria-label 做占比镜像/窗口回退均按此门控，桌面原有 `ctxEnh` 行为不变。压缩独立 ID=`compactAction`，移动端关闭 `state.ctxCpt` 并沿 `zusage3.ctxCpt="0"` 持久化；压缩按钮创建、打开确认、`compactSend` 内宿主回调及输入桥 `/compact` 发送均检查该门，关闭时立即清理已打开确认框。上下文统计和压缩不可共用一个门。[原生读数](../src/overlay/10-instance-subpanel-and-composer.js) · [压缩入口](../src/overlay/11-instance-toolbar-chips.js) | 手机上仍保留宿主自带上下文入口，但不注入增强 UI、不从其读取值用于本插件展示；压缩按钮、确认框与两个发送分支调用为零。桌面上下文镜像、额度口径及压缩原行为保持。 |
| 自动压缩阈值配置 | 独立 ID=`autoCompactThreshold`，桌面主进程继续持有引擎补丁状态与阈值配置。移动端清除渲染状态中的 `enginePatch`，以 `zusage3.featureEnabled.autoCompactThreshold="0"` 保存本端关闭值，隐藏开关、阈值和状态行。设置处理、迟到回执及 `autocompact-patch`、`autocompact-config` 入队检查同一功能门。 | 预置桌面补丁状态或送达旧广播后，移动设置仍无阈值配置。直接调用或触发遗留设置控件均无桌面写入、队列请求或等待回执。桌面配置和手动压缩各自维持原开关。 |
| 打开本地项目目录 | 统一 ID=`openProjectFolder`。`zuOpfInit` 在平台不支持时不启动菜单观察器；菜单项 `zuOpfOpen` 与路径展示后备 `openProjFolder` 在调用系统文件管理器前共用门控。帮助 HTTPS 链接另走 `openHelpUrl`，不得受目录门影响。[项目菜单](../src/overlay/05-project-open-folder.js) · [目录操作](../src/overlay/00-boot-state-i18n.js) | 菜单观察器和本地目录打开操作均为零；普通 HTTPS 帮助链接仍能浏览器打开。 |

手机本地保存的关闭状态只控制手机资源。对于只有桌面 `config.json` 才有开关的功能，手机应记录本端关闭值，不能为隐藏设置行发送关闭桌面中继、修改凭据或停止桌面采样的命令。设置页应同时检查导航、分区正文和上次记住的分区。若已选分区被隐藏，回到首个可见分区。共用的 `html()`、`hasStats`、图标、单位和样式只消费选好的视图及字段可用性。窄屏布局继续使用共用组件。

### 接口的验证顺序

1. 先迁移 `supportsFeature` 和 `selectView`。同一套夹具分别装入两个实现，覆盖同 SID 不同工作区、切聊天、旧 binding、缺字段与合法零值。[桌面分栏](../tests/overlay-remote-scope.test.cjs) · [移动上下文](../tests/overlay-mobile-context.test.cjs)
2. 迁移后台调用时，故意将隐藏功能预置为开，依次触发启动、设置回填、快照刷新和销毁。分别记录实际队列、订阅、定时器以及 DOM 上的宿主调用。再测已运行时隐藏，允许执行必要的一次退订，之后业务调用为零。[系统退订基线](../tests/inject-sysmon.test.cjs) · [生命周期基线](../tests/overlay-lifecycle.test.cjs)
3. 用实际组装的手机脚本验证本代实现只绑定一次。对 `pagehide/pageshow`、重新注入和 `ready` 过期进行回放，检查旧回调已释放、偏好只发到已握手连接。脚本节点传入函数的方式已在真实远控页复核，`pagehide/pageshow` 由组装回归覆盖。[接收端行为](../tests/mobile-userscript-behavior.test.cjs) · [构建契约](../tests/test_mobile_userscript_build.py)

## 实施步骤与过关条件

各阶段各交付一组可独立验证的改动。桌面发布文件仍由 `sync_plugin.py` 生成，手机日常回归在内存或临时目录组装正式、调试两种脚本。

| 阶段 | 实施落点和顺序 | 进入下一阶段前必须观察到的结果 |
|---|---|---|
| A · 建立接线和回归夹具 | 先更新 `specs/mobile-unified-overlay.md`、`specs/mobile-relay.md` 的适用条款、`.zcode/rules/overlay-ui.md` 与相关验收用例。两端在各自的编号分片定义同名函数，先接 `supportsFeature`。在 `00` 的首批初始化副作用之前绑定本代实现，在 `20` 的 `loadOverlay` 交付本代函数。补一条使用本次源码组装两端脚本的集成用例。 | 实际脚本可从 `document-start` 启动。桌面直接注入、手机等待 body、二次注入、bfcache 恢复各只有一个活跃消费者。手机入口缺函数或契约版本不符时，先关闭平台副作用，显示等待或兼容提示。临时丢失实现不是产品隐藏配置，跳过偏好落盘。用真实远控页验证函数传递后再采用该接线。 |
| B · 完成首个功能 | 在 `00` 接入单项开关归一化，`06` 依据可见行构建分区，`09` 的回填、事件处理和请求入口共用同一决策。先交付 `manageRelayPush`。脚本安装链接作为另一项保留，手机仍可复制，故这个版本的 `mobile` 分区仍有内容。用全部子项隐藏的夹具另验空分区回退。 | 手机没有管理控件和只读说明，本地关闭值可读回。注入旧状态广播、打开设置和触发旧事件，都产生零条 `mobile-relay` 管理请求。电脑开关为开时手机仍完成握手并显示统计。电脑开关为关时桌面仍可操作它开启推送。 |
| C · 迁移取数和速度 | 把 `00/08` 中的帧级缓存、实例选行、分栏关注和速度桥依次迁到 `prepareFrame`、`selectView`、`publishPaneDemand` 和 `startLiveSpeed`。先比对旧、新结果，再切换单一调用点。每次保留原实例负责 DOM 和清理。 | 同 SID 两个工作区、桌面空会话、手机 A 切 B、同 SID 换 binding、过期和恢复均命中预期分支。比较格面、今日量、已打开明细和缓存。手机新增桌面心跳为零，桌面流式估速与完成态会话均仍通过回归。 |
| D · 逐项关闭后台调用 | 按上表先迁 Git、sysmon、回答统计行，再迁额度、更新、增强/模型与宿主动作。每项同时处理启动、手动调用和销毁三个入口。接入 `requestHostAction`，直接写队列或直接调宿主的代码各自加同一功能门。最后接偏好通知和帮助链接。首批平台功能 ID 固定为 `gitStatus`、`systemStatus`、`turnStatsLine`：移动端隐藏时分别归一化 `state.show.git`、`state.show.sysmon` 为 false 并沿 `zusage3.show` 既有格式保存；回答统计行没有既有开关，使用 `zusage3.featureEnabled.turnStatsLine="0"` 本端键。第二批额度功能 ID 固定为 `planQuota`：移动端将 `state.quotaEnabled` 置 false、清空本端 `quotaSources`，以 `zusage3.featureEnabled.planQuota="0"` 记录关闭态；隐藏额度分区与 chip，阻止所有 `quota-*` 请求以及 `quota-providers` 直入队列，停止设备码登录轮询但不向桌面发送额度关闭/清理命令，绝不读写凭据。桌面额度功能继续支持并保留 `quota_enabled`、来源开关和查询行为。第三批更新功能 ID 固定为 `pluginUpdates`：移动端将更新设置分区及独立页脚重启入口隐藏，并在 `syncUpdate`、`syncNotes`、所有更新器配置/检查/安装及 `relaunch` 请求处 fail-closed；红点不得触发更新日志预取，关闭/销毁只清本端资源，不发更新动作。桌面更新、日志和重启流程维持原行为。第四批增强/模型功能 ID 固定为 `promptEnhance`：移动端在本地功能关闭键归一化并隐藏专用按钮/设置控制，旧草稿恢复不得查询桌面供应商，所有 `enhance-*`、`prompt-enhance*` 请求和异步写回均须门控；不调用桌面凭据、模型列表或增强服务。桌面提示词增强和模型拉取流程不变。所有功能门在首帧/首轮扫描前生效；隐藏时 Git 路径发布与手动刷新均为零，系统监控不启动采样（若旧代已订阅只允许一次 `want:false` 撤销），回答统计行不扫描/观察窗格/请求 `turn-text`，并即时移除旧代注入的统计行、释放子代理 store 租约。桌面仍支持三项并保持既有默认值、设置及统计口径。 | 每批有一组正反夹具。隐藏且旧开关为开时，刷新后值仍为关，业务调用计数为零。已启用的桌面对应功能确实产生预期调用。运行中关闭时只释放本实例持有的资源，迟到回调不改 UI。修改显示偏好仍只在同 socket 能力确认后发送。 |
| E · 集成与交付 | 运行 `python -B scripts/check_all.py`，核实两种临时手机产物与桌面内嵌字节契约。桌面依仓库流程核对副本和实际热更新。手机在真实远控页走一遍开启推送、等待、切换聊天、设置、页面恢复。正常发布时再按独立 `@version` 出包。 | 记录同一桌面 renderer 的代际变化、两端设置/状态条的真实交互及中继收帧证据。某一功能切片失败时回退该切片调用点并重测，已保存为关的用户设置继续为关。 |

### E 阶段的集成验收结果

以下实机记录对应开发版 v503。整合到最新主线的 v544（原 v541 顺延）保留主线的快照引用复用、消息流观察和自适应桥接心跳。桌面仍按文档可见性与工作状态安排桥接计时，移动适配器继续只消费中继投影。

- **桌面。** 客户端以 `--dev` 直接加载开发工作树。`v503` 在同一 renderer 中原位热重载，代际先由 15 升到 16，补齐自动压缩阈值门后升到 17。`performance.timeOrigin` 全程一致，状态条正常挂载，错误诊断为空。实际打开设置确认额度、更新、提示词增强和自动压缩阈值可用。从原生上下文卡片打开并取消压缩确认框，未发送 `/compact`。
- **官方远控页。** 用本次源码构建的临时调试脚本，从等待进入 `ready`。打开齿轮和通用设置，确认桌面专用分区以及上下文和压缩控件隐藏。阈值功能本地关闭值为 `"0"`，桌面请求队列为空。切到药丸样式时发送 `gen=2`，桌面回传 `cfgGen=2`，包内偏好恰为 `show/theme/just/lang/cnNum/forceKmb`。切回默认获下一代确认，桌面样式和推送开关保持此前设置。切聊天观察到等待和统计恢复。刷新页面后只挂一条状态条，偏好保留，收帧恢复且诊断错误为零。最终阈值门版本复验了设置隐藏及切入已有会话后恢复收帧。
- **构建与回归。** 桌面生成文件与仓库插件副本一致，正式和调试两种临时油猴产物均逐字节内嵌同一份桌面 overlay。Windows 全量首跑的语法、构建与分发检查通过。修复涉及本次改动的 VM 夹具后，相关定向回归通过。工具栏几何、双主题水平对齐和 macOS CLI Helper 的 Node 失败，以及 Python 临时数据库清理、`pwd` 导入和 POSIX 权限断言失败，在干净 HEAD 对照中复现。
- **实机范围。** 上述远控验收使用桌面浏览器，手机锁屏、iOS 脚本管理器和真机 bfcache 尚未覆盖。`pagehide/pageshow` 的消费者清理和同连接重新握手由组装与传输回归覆盖。正式手机脚本继续按独立发布流程出包。

### A 阶段的接线与兼容验收

手机 loader 在本次插入的脚本节点上临时提供 `{apiVersion: 1, functions}`。overlay 同步取得并校验当前阶段必需的函数，将引用保存到本代闭包，loader 在 `finally` 移除临时属性和节点。已有的 `__zusageMobileMode` 继续标识页面模式。桌面只绑定本地实现。启动夹具要覆盖有效对象、缺函数、未知版本、前代 dispose 后的新对象，以及旧回调迟到。脚本节点交付已在官方远控页的桌面浏览器预览通过。手机脚本管理器的隔离环境仍需真机覆盖。若页面隔离导致节点属性不可读，可改为在构建时将手机适配器工厂与内嵌 overlay 放在同一执行闭包，仍逐字节校验被嵌入的 overlay 正文。

本地 `apiVersion` 只用于页面 loader 与同包 overlay。中继照现行协议分别回放新手机对旧 chips 帧、已发布手机对现有投影、新桌面 UI 对缺能力字段的旧主桥。`sendConfig` 可向多条已确认能力的连接发送，须逐 socket 检查能力有效期和确认代际。用两条连接测试只确认其一、能力过期和重连。偏好仍使用既有六个顶层字段，`show` 只包含已有显示偏好，本端管理标记须落在独立本地键。

### 配置与调用门的实施细节

- **区分平台能力、用户开关和短暂不可用。** `supportsFeature` 只回答本端是否实现功能。桌面收到旧主桥回包、无数据、窗口后台或分区折叠时，继续使用已有的禁用提示或空态。平台配置明确隐藏才强制写关。修改开关本身是设置操作，用户开关为关时仍允许在受支持的平台点击开启。执行功能才要求开关已开。
- **先关内存，再按既有格式写本地。** `state.show.git` 等已有键沿用原编码，按键读回、保留未知兄弟项，值有变化才写。只有桌面配置或原先没有开关的动作，另用本端专属键保存隐藏导致的关闭值，例如远控页面的 `zusage3.featureEnabled.manageRelayPush` 写 `"0"`。该键不进入 `readOverlayPrefs` 上报字段。**已有本地开关键的功能只写原键，不重复落专属键**：`gitStatus`/`systemStatus` 写 `zusage3.show`，`nativeContext` 写 `zusage3.ctxEnh`/`ctxBkd`，`compactAction` 写 `zusage3.ctxCpt`——这四项在 `zuFeatureHiddenState` 里恒为 false，专属键的读回与清除对它们是 no-op。平台将来恢复支持时先展示关闭态，由用户启用：设置页导航、主开关渲染及主开关的 `change` 入口一律按 `supportsFeature(id)` 放行（其余后台任务与 `pluginRequest` 仍按 `zuFeatureEnabled(id)` 严格阻断）；6 个专属键主开关（`planQuota`/`pluginUpdates`/`promptEnhance`/`autoCompactThreshold`/`manageRelayPush`/`turnStatsLine`）勾选开启时先经 `zuFeatureClearHidden(id)` 清掉专属键，再调用 `pluginRequest` 并同步界面。一次性动作若原来没有启用入口，恢复支持的改动须补上该入口；缺省行为沿用现有桌面流程。遇到存储拒写，内存仍关闭并留下诊断，下次启动从平台配置重新归一化，验收分别检查内存与落盘结果。
- **广播不能覆盖本端隐藏决定。** `__zusagePluginUpdate` 把收到的插件状态先过 `zuStripHiddenPluginState`：`planQuota` 关则剥 `quotaEnabled`/`resetBadgeEnabled`/`quotaSources`/`quotaDetail`，`promptEnhance` 关则剥 `enhanceEnabled`/`enhanceProvider`/`suggestEnabled`，`autoCompactThreshold` 关则剥 `enginePatch`，`turnStatsLine` 关则剥 `rateLine`，`pluginUpdates` 关则剥 `restartNotice` 及更新相位字段，`manageRelayPush` 关则收敛 `mobileRelayEnabled=false`（不支持时连同 `mobileRelaySupported=false`）；随后拷贝阶段 `enhanceEnabled`/`suggestEnabled`、`rateLine`、`restartNotice`、`mobileRelayEnabled` 各按对应功能门收敛（不支持或读回关闭态一律置 false，不采信广播值），并保证解锁后再次收到同形真值广播时不被去重早退吞掉。缓存进 `window.__zusagePluginState` 的是收敛后的投影。
- **`syncUpdate` 不整函数早退。** 该函数同时承担更新区与额度明细/推送开关/回答统计/额度总开关/上下文洞察/自定义项目图标/阈值/多源列表的回填。`pluginUpdates` 关闭时只把「更新状态行、自动更新勾选、重启提醒勾选、检查/更新/两枚重启按钮、红点、进度条、日志预取」包进门内（平台不支持时置灰，恢复支持待解锁态主开关可点；启用分支对称恢复 `rn.disabled = false`），`syncQuotaDetailPrefs`、`mobileBox`/`mobileStatus` 与其余回填一律置于门外照常执行。回归：`tests/overlay-settings.test.cjs`「closing only the plugin-updates feature keeps the unrelated setting rows in sync」。
- **没有独立功能 ID 的桌面专属分区按 `mobileMode` 收缩。** `resmon`/`accountHub`/`mascot` 依赖桌面主进程或输入卡，在 `zuSectionVisible` 里按 `mobileMode` 返回 false（与各分片自身的移动端早退同一口径）；通用页的「后台运行中标识」「平滑打字光标」「自定义项目图标」与「上下文洞察入口」同款在远控页面不渲染设置行。隐藏分区的 opening tag 恒为单个 ` hidden`（`secHiddenAttr`，不与 `secOpen` 叠加成 `hidden hidden`）；`quota`/`quotaDetail` 不支持时整体不渲染（与 `enhance-provider`/`update` 保留 `hidden` 骨架的做法不同：前者的表单控件带凭据字段，不留 DOM）。`resmon-*` 请求在 `pluginRequest` 层按 `systemStatus` 拦截。
- **撤销已申请的资源要能完成。** `want:false`、退订、取消请求等清理操作按原资源所有者执行一次。先标记停用并使回执失效，再解除计时器、监听和在途任务。多个分栏共用的订阅重新汇总剩余兴趣。未订阅过的手机功能包括销毁阶段在内均为零调用。
- **两条储存路径分别验。** 手机收到的 `mobileRelayEnabled` 或旧 `show` 配置均不能覆盖本端隐藏决定。脚本再次注入和旧偏好迁移后同样归一化。桌面 `mobile_relay.enabled` 的变更只来自已验证的桌面动作。若将来开放手机触发的桌面修改，按具体动作建窄请求/响应：请求只表达已登记动作与目标值，不接受任意配置键；桌面复用现有状态所有者和写入路径，校验目标身份及功能授权后执行，以带 requestId 的回执返回结果，并通过既有状态广播/重读确认最终值。未收到成功回执或读回值不符时不得乐观显示成功。移植 ZCode 任务归档模式时，保留其“动作请求→目标窗口→原业务服务→回执/状态广播”边界；不能把 `task-archive-request`、任务索引写入或手机管理配置权限直接复用于本项目。

实施时在 [设置契约测试](../tests/overlay-settings.test.cjs) 替换两条明确要求手机显示开关的断言，同时保留桌面新旧主桥、双语安装链接和拒绝手机写入的用例。现行规格同时规定桌面关闭推送后仍可复制脚本链接。[中继设置规格](mobile-relay.md) · [旧偏好读取](../src/overlay/00-boot-state-i18n.js)

## 用一个场景验证边界

手机从聊天 A 切到 B，而 B 的数据还没到。选数函数应立即给出「等待 B」；同一条状态条保留齿轮，清掉 A 的今日量和已打开的明细。B 的有效帧到达后，原条显示 B 的统计。若同一聊天 ID 换到了另一工作区，中继给出的新 `binding` 同样触发清理。桌面则继续按本窗口的分栏、会话和工作区身份选数。[移动上下文用例](../tests/overlay-mobile-context.test.cjs) · [桌面分栏用例](../tests/overlay-remote-scope.test.cjs)

B 阶段用 `supportsFeature` 跑通开关管理。C 阶段再用 `selectView` 提取 `render` 中现有的选数逻辑。用现有夹具比较提取前后的会话、今日量和空态，覆盖合法零值、缺字段和旧帧迟到；实例的 DOM 更新与销毁留在原调用点。构建测试继续逐字节核对手机脚本内嵌的完整 overlay，保证两端交付的是同一份界面实现。普通开发在临时目录验证，按各端已有节奏发布。[接收端回归](../tests/mobile-userscript-behavior.test.cjs) · [构建一致性测试](../tests/test_mobile_userscript_build.py) · [分发约定](mobile-userscript-build.md)
