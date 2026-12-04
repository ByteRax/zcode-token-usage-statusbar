# 宿主性能保护补丁（perf-patches）

补丁分域规格。总规格见 [resource-performance-center.md](resource-performance-center.md)，冻结接口见 [resource-center-interfaces.md](resource-center-interfaces.md)（§B.6 的函数名、`appliedState` 枚举以它为准）；分域验收以本文 §H 与自动化回归为准。**9 常规＋5 实验＋T1 一律默认关闭（仅观测）**；期望（配置 `requestedEnabled`）与实际（Registry `appliedState`）分离，两者不等时状态行显示 reason。上游默认值只进迁移表，导入不自动开启任何补丁。

## §A Patch Registry 契约

- 符号前缀 `zuPatch`（`05-perf-patch-registry.js` 登记与还原＋`05-perf-patches.js` 实现；documentElement 标记属性与 CSS 类前缀 `zu-patch-`）；进程级单例：模块闭包＋`window.__zuPatchRegistry` 锚定；热重载重注入时先探测已存在则复用并对其 `zuPatchRestoreAll(旧 owner)`，避免新旧两层并存。
- API（冻结接口 §B.6）：
  - `zuPatchInstall(spec)`——`spec = { patchId, owner, target, method, wrapperFactory, identityCheck, dependencies }`。
  - `zuPatchRestore(patchId)`——仅 `target[method] === 自己的包装` 时还原。
  - `zuPatchRestoreAll(reason)`——dispose / 热重载换代 / 关总开关 / 一键还原共用。
  - `zuPatchStatus()`——`[{ patchId, requestedEnabled, appliedState, reason, appliedAt }]`。
  - `zuPatchSync()`——读 `zuRcCfg()` 与冲突态，逐项安装/还原；由 `zuRcSyncModules()` 调用，触发点有两个：帧到达与 600ms 对账拍（配置签名未变即返回，见冻结接口 §B.2）——关总开关后没有帧，停用只能靠对账拍。
  - `zuPatchExternal(signals)` / `zuPatchConflict()`——外部 lagfix 检测与冲突态查询（§E）。
  - `zuPatchDispose()`——撤全部补丁与登记。
- 注册项字段：`patchId, owner, generation, targetIdentity, originalReference, hadOwn, wrappedReference, requestedEnabled, appliedState, reason, appliedAt, restore, dependencies, verified`；目标必须是验证过的具体实例，禁止未知原型。
- **安装流程**：
  1. `identityCheck(target)` 不过 → `unverified`，不写任何东西。
  2. 检查 `target[method]`：===本 Registry 已登记 wrapped → 复用（核对 marker 仍指向自身）；是外部/未知包装 → `conflict` fail-closed。
  3. `wrapperFactory(original)` 生成 wrapped 写回后**读回复核**——frozen/sealed 静默失败即整体回滚，绝不半包装。
  4. 写 marker（含 `orig/wrapped/gen/hadOwn`）并复核。
  5. **每目标每方法至多一层**由第 2 步＋marker 双保险判定。
- **还原语义**：
  - `zuPatchRestore` 仅在 `target[method] === 自己的 wrappedReference` 时还原（`hadOwn` 则恢复 orig、否则 delete 恢复原型查找）。
  - 否则置 `hostReplaced` 并**保留宿主新实现**——不能把宿主已替换的实现覆盖回旧 orig。
  - `zuPatchRestoreAll`：先冲刷 pending 保证必要尾随通知，再拆包装，并清 listener/rAF/CSS 属性/临时 marker。
- **generation 直通**：每次安装/还原递增；旧闭包入口 `gen !== current` 即 `orig.apply` 直通失效。
- **宿主替换原引用**（React 重订阅、store 换代）：不新增定时器，复用既有桥重绑点/心跳做事件驱动 verify；失配 → `hostReplaced`，重装前重新 identityCheck。
- **自禁用**：只置运行态 `selfDisabled`＋`restoreAll`，**不改持久化用户配置**。
- `appliedState ∈ off | applied | deferred | conflict | unverified | hostReplaced | selfDisabled`（冻结接口 §B.6；设计包另有 `restored` 与 disabled/conflict-paused 口径，未采）。

## §B 十四个补丁逐项（9 常规 + 5 实验）

> 本节规则与常量移植自 ck-ys/zcode-lagfix（MIT，Copyright (c) 2026 ck-ys），实现为本项目独立代码；常量为上游参考值，非当前宿主已确认值，启用前须真机验证。

**九项常规（`patches.*`，默认 false）**

- `throttle`（上游 throttleOn）：
  - 仅接管已验证的**一参** `subscribe(listener)`；带 selector/未知签名直通。
  - `throttleMs` 30–1000 默认 120；窗口按 store 实例存 WeakMap（React 每 commit 重订阅，闭包级窗口会归零永不合并）；trailing 必达（§C）。
  - 约束：不改 store/消息/工具/顺序；插件自有订阅 `__zuOwnListener` 直通（§C）。
- `adaptive`（adaptiveOn）：
  - 有效帧 P95 ≥80/150ms → 下限 200/300ms；恢复迟滞（p95<80 才回基础值）；1s 缓存平滑。
  - 依赖 throttle＋`frame` 观测；p95 为 null 不生效（不以过期数据降频）；观测关则自动失效。
- `switchGuard`（switchGuardOn）：真实切换后 10s 内下限 250ms；依赖 throttle；不延迟身份/sid 重绑、不显示旧会话；draft/空 sid 不算切换。
- `hidden`（hiddenSkipOn）：`document.hidden` 时后台下限 1000ms、pending 排尾随定时器，回前台补发；依赖 throttle；不暂停 agent/网络/终态统计；不作独立治理项、仅作统一下限输入。
- `bigSession`（bigSessionOn）：
  - ≥800 行（`BIG_ROWS_GUARD`）且部分已载时只拦安全自动 `loadAllOlder`，返回已结算 `{status:"not-enough-queries", logEpoch, directoryRevision}`；window 长度取不到按 0 行处理（宁可多拦不 fail-open）。
  - 分享（share 选择器组＋点击后 15s 意图位）/导出/搜索/明确手动全载放行。
  - 约束：触碰宿主终态/重试契约——默认关、真机验证后才可启用；**永不进均衡预设**；关闭后对真被拦的 store 2s 防抖补偿、退避 600ms×(n+1) 至多 6 次，不顶替其他会话。
- `mask`（maskOffOnScroll）：滚动中仅对消息层关 `mask-image`（documentElement 属性＋CSS，只覆盖 mask-image 属性不覆盖简写）；停滚 180ms 恢复（deadline＋单定时器自重排，不用每事件 clearTimeout 制造抖动）；纯渲染层，不改布局/滚动位置；选择器失配单列不生效。
  - **v0.4.6 自检停用（不加开关）**：开关开着时，首次时间线滚动后的下一帧（或打开设置面板时）读一次消息层的实际 `mask-image` 计算样式；宿主还有遮罩才按原逻辑加 `data-zu-patch-mask="1"`，已移除（`none`）就自动停用——不写属性、不挂 180ms 定时器，设置页说明改为「当前 ZCode 的消息层已经没有渐隐，这一项目前自动停用，不起作用」。每 60 秒（`MASK_RECHECK_MS`）或消息层被替换后复核；判断不出（那一刻还没有时间线、或读不到样式）时最多每秒（`MASK_RETRY_MS`）重试一次，不锁满 60 秒。暂停观测时一并收起：摘掉属性、清掉定时器、取消还没执行的判断，恢复后下一次滚动重新判断。不按宿主版本号判断，开关值不动，宿主以后恢复渐隐时仍按用户的选择生效。判断结果只在内存，不写 `localStorage`。
- `paneSwitch`（paneSwitchGuardOn）：侧栏开合 420ms 保护窗（过渡 200ms＋settle 220ms）：抑制过渡动画与消息层 mask、失效 throttle 缓存；双信号 150ms 去重；可能无开合动画，不影响其他组件；依赖侧栏 DOM 契约。
- `paneHold`（paneHoldOn）：面板常开（aria-hidden==="false"，缺失按「不知道」不加保护）期间通知下限 300ms；依赖 throttle；上游角标定位节流（1.8s）**不移植**；不拦 guest/终端/预览。
- `refocus`（refocusGuardOn）：回前台 120ms 合并积压通知（单定时器统一冲刷）；700ms 内下限 400ms；500ms 双信号去重；依赖 throttle；不重复补发、不遮挡首屏、不丢焦点；再次 hidden 正确取消（guard 到期自然失效）。

**五项实验（`patches.*`，默认 false；stormGuard 为 v570 上游同步新增）**

- `pace`（loadOlderPaceOn）：
  - >3000 行且距最近时间线滚动 ≤2s 的自动补页 ≥600ms 间隔；包装首调与挂载初 5s 豁免（冷快照修复补拉依赖豁免，豁免判定入口无条件自增防永久化）。
  - 跳过返回已结算 Promise，不进明细不计数；计数双口径：`pace` 随包装清零、全天累计仅自禁用/总关清零。
  - 约束：用户停在触发区可能需再滚；不可永久丢分页、不造成长期空白；依赖 loadOlder 包装（§G）。
- `cv`（turnContentVisOn）：屏外 turn 行块 `content-visibility:auto; contain-intrinsic-size:auto 160px`（documentElement 属性＋CSS）——只选 turn 单元**内部**行（不碰 virtualizer 测高的 wrapper）、排除正在生成回合、高度占位防跳动；不改 DOM 消息内容、不折叠/隐藏信息；搜索/选择/复制/键盘/无障碍/锚点必测。
- `quiet`（panelQuietOn）：面板常开期通知下限 300→400ms、即时项不进缓存（面板一关当拍恢复）；依赖 paneHold（＋throttle）；上游角标 3s 定位节流不移植。
- `backfill`（switchBackfillPageOn）：
  - 真实切换后 30s 内无参 `loadOlder` 且 ≤3000 行 → 以 120 行调原方法（协议默认 60、上限 200）；显式传参（含 undefined）/draft/超窗/超阈值原样直通且不计数。
  - 与 pace/观测**共用唯一 loadOlder 包装器**，先判 pace 放行再定页大小（pace 跳过的调用不消耗 120 行页）。
  - 约束：保留 this/原 Promise/同步异常/加载状态；不跳行、不合并、不缓存。
- `stormGuard`（stormGuardOn，v0.4.6 实验，默认关）：
  - 最近 10 秒（`STORM_WINDOW_MS`）内有 ≥6 帧（`STORM_ENTER`）≥100ms 长帧时进入「连续卡顿」，合并刷新的窗口至少 300ms（`STORM_FLOOR_MS`，与自适应最高一档相同，不新增更高档位）；降到 3 帧（`STORM_EXIT`）以下自动退出。两侧留缓冲避免边界抖动。
  - 只合并通知，不跳过、不丢弃；退出后下一条通知立即按原窗口处理。需要「合并刷新」（throttle）与「卡顿来源定位」（laf）同时开着（前者关闭时面板里该行禁用）。
  - 数据只来自 LoAF 观察器回调：不新增监听器、定时器、rAF 或 PerformanceObserver。进入/退出在三个时点评估：压入新时间戳、每次计算通知窗口、每次采集。
  - 样本 `storm={on, active, hits}`（on=开关+父开关+观测+未自禁用合取；active=采样当时是否在风暴期；hits=进入次数），关闭为 `null`。

**T1（`timerDiagOn`）**：不属 `patches`——配置键为 `observations.timer`，默认关。
- 替换 `window.setTimeout/setInterval` 只包 handler：非函数（字符串等）原样直通；第三参起透传、返回原定时器 id；`clearTimeout/clearInterval` 不包装（原 id 直接可用）；回调异常先 finally 记录再原样抛出；不修改/延迟/取消定时器、不改调度语义。
- 调度时抓结构化栈（不格式化），回调确认 ≥50ms 才解析（T1 不能自己制造卡顿）；全局方法不可写/装一半失败即整体回滚（`hadOwn` 语义）；还原仅 `window.setTimeout === 自己的 wrapped` 时执行；面板关/总关/暂停/自禁用四路清理一致。
- **短定时的调度栈按回调函数采样（v503）**：抓栈占本包装开销的九成以上（Node 实测调度一次短定时 1.22µs，其中抓栈约 1.13µs），探针开启时等于放大它要观测的卡顿。`delay < 50` 的调度里，同一个 handler **首次必抓**，之后每 10 次复采一次，其余调度复用该 handler 最近一次抓到的栈——自任务判定与调用点归因都靠首次那一次，所以不随采样丢失；同一 handler 换了调度点时归因在下一次复采后才更新。长定时（`delay ≥ 50`）每次都抓。缓存是随 probe 生灭的 `WeakMap`（handler 回收即释放），`WeakMap` 不可用的极简沙箱退回每次都抓。同 handler 高频短定时的抓栈次数降到约 1/10，包装开销 1.22µs → 0.22µs（不抓栈的下限 0.09µs）。
- 自任务三层去重：内部定时器走安装前捕获的原始函数根本不进包装；调用栈自检跳过包装帧后命中本插件标识则既不计次也不进明细；跨模块任务带 `__zuOwnTask` 标记由 internal 插桩独立归因。

## §C 合成统一下限

- **有效间隔 ＝ max(成本预算间隔, 场景下限)**：所有常规项只在一个 wrapper 内对**同一个**窗口 `Math.max` 抬高（adaptive/switchGuard/paneHold 走 1s 缓存，缓存初值取远过去防页面启动误命中；panelQuiet/refocus/stormGuard 为即时项不进缓存）；**绝不串联多个 timeout、绝不多层包装**（单层由 Registry 保证）。
- 既有规则 12 的成本自适应预算（`BUDGET_MIN_COST_MS=8` 等）逐字保持，不得被固定 120ms 叠加替代；规则 5/10/11/18/19 行为不变（[perf-lag-reduction.md](perf-lag-reduction.md)）。
- **单尾部定时器、trailing 必达**（非 debounce）：
  - pending 必有唯一尾随定时器在窗口届满 fire 最新 `lastArgs`（保持宿主回调形状，如无参调用）；持续流式不会一直不刷新。
  - listener 异常兜住且每页只报一次；退订先清 pending/timer 再调原始 unsubscribe（已解除订阅不再回调）。
- **自有订阅直通**：`turn-stats.js` 的 `update` 带 `__zuOwnListener` 标记、`flush` 带 `__zuOwnTask`（集成者按规则添加）；throttle 包装在一参检查之后 `if (cb && cb.__zuOwnListener === true) return origSubscribe.call(this, cb)`——插件统计链直达原始 subscribe，通知保真，成本仍由规则 12 预算独占治理（规则 5 廉价同步契约不被破坏）。补丁关闭（默认）时插件行为逐字不变。
- 关闭某项当拍恢复；`hidden` 1000ms、refocus 700/400ms 均为有界上界。
- 已知边界：外部 lagfix 已先包装宿主 subscribe 时，插件自有订阅也被外部窗口延迟——约束内不可旁路，UI 如实提示；统计正确性不受影响（ingest 以 seq 单调，丢帧无副作用）。

## §D 宿主验收门与均衡预设

- **`ZU_PATCH_VERIFIED_HOSTS`**：宿主（ZCode）版本 → 已通过真机验收的补丁 id 列表。**键只有 ZCode 版本一种**：版本号由主进程 `inject-main.cjs` 的 `pushPluginState` 随插件状态推送（`hostVersion` = `app.getVersion()`），渲染端 `zuPatchHostVersion()` 只读 `window.__zusagePluginState.hostVersion`；拿不到（主进程还没重启到推送该字段的版本）按未登记处理，不回退到插件运行版本。
  - 未登记宿主上 `identityCheck` 不过 → `appliedState=unverified`，不包装任何宿主方法。
  - §B 宿主契约相关项与 §G 身份校验须在当前宿主实测通过并登记后才算 verified；上游 lagfix 的「已验证」结论不得复用。
  - 宿主升级后表里没有新版本即自动回到 unverified，均衡预设同步回到禁用。
  - **已在位的层每次同步同样过门**：`zuPatchInstall` 的复用分支先过门再复用，门不过即还原自己的包装并标 `unverified`（此前复用分支先于门返回，经开发旁路装上的补丁在旁路撤除后仍是 applied、包装不卸）。门不过的退场与关闭同口径：T1 定时器包装一并卸下；`bigSession` 被卸下时同样补偿真被拦过的 store（`zuPatchBigRetireResume()`），不让被拦目录停在半截——补偿前先还原仍挂在旧 store 上的层（目标换代时新目标被拒、旧层还在位，直接补偿会被它自己拦成空操作）；只认验收门这一种拒绝，新目标 `identityCheck` 失败时旧层仍在位、保护还在，留到关闭补丁时由关闭分支补偿。`bigSession` 因判定连续出错自禁用（拆层）后同样补偿。
- **`zuPatchBalancedSet()`**：返回均衡预设纳入的补丁集合 = 当前 ZCode 版本登记的常规项去掉 `bigSession`。每次调用现读宿主版本、不经缓存。
- **`zuPatchBalancedAvailable()`**：当前 ZCode 版本至少一项常规项（`bigSession` 除外）已登记。设置页据此放开或禁用「均衡」卡片；禁用时卡面写「当前 ZCode 版本未验收」。
- **验收口径**（维护者 2026-11-30 决定）：安全 + 不变慢。安全 = 装得上、开着时宿主行为正确、关得掉不留残留、热重载不出错；不变慢 = 开补丁后帧与长任务不比不开差。收益数字如实记录，不作宣传。
- **已登记版本**（验收方法：主窗口真实会话上经开发旁路逐项装上，用内容不变的状态通知驱动宿主真实通知路径，外部观察合并后的回调时序、documentElement 属性与 store 上的包装引用；跑前备份配置、结束逐字节恢复）：
  - `4.0.0`（Electron 44.7.0 / Chromium 152.0.7977.130，macOS 27，Apple Silicon，2026-11-30）：`throttle`、`adaptive`、`switchGuard`、`hidden`、`paneSwitch`、`paneHold`、`refocus`。
    - 安装链：无头夹具、隔离实例、主窗口三层逐项装上再卸下，无残留。
    - `throttle`：40 次密集通知合并成 7–8 次回调、相邻间隔不小于 120ms、通知停止后尾随一条必达；带选择器的两参订阅原样透传；宿主自己的订阅经重订阅后走同一层。
    - `switchGuard`：切换信号后下限 250ms（实测 250–256ms），10 秒到期回落到 120ms。
    - `paneSwitch`：点开、点关侧栏各触发一次保护窗，417–445ms 后撤除。
    - `paneHold`：面板打开期间下限 300ms（实测 301ms），关闭后回落到 120ms。
    - `refocus`：回前台 120ms 合并补发积压通知，700ms 内下限 400ms，到期回落。
    - `hidden`：窗口隐藏时下限 1000ms（实测约 2 秒，叠加浏览器对隐藏页的定时器节流），末条到达后有界时间内补发。
    - `adaptive`：帧 P95 样本抬到 80ms 以上时下限升到 200ms（实测 200ms），样本回落到健康值后回到 120ms；没有新鲜帧样本（窗口隐藏）时按 `deferred(frame-obs-unavailable)` 暂停。
    - 还原：每项关闭后 `store.subscribe` 回到原引用、无 `data-zu-patch-*` 属性残留、宿主监听器数不变；补丁开着时浮层热重载，新代接管为单层且仍生效。
    - 不变慢：补丁全关与七项全开交替各 3 轮、每轮 20 秒，空闲与每 50ms 一次通知两种负载下帧 P95 均为 17.6ms、长任务均为 0、慢帧率中位持平；开启组每 20 秒多 1–3 帧 33ms 级的掉帧。**没有测出收益，按持平记录。**
  - `4.1.2`（Electron 44.7.0 / Chromium 152.0.7977.130，macOS，Apple Silicon，2026-12-03）：`throttle`、`adaptive`、`switchGuard`、`hidden`、`paneSwitch`、`paneHold`、`refocus`（同 4.0.0 七项）。
    - 安装链：隔离第二实例（APFS 克隆 app、独立 HOME、9339 端口）主窗口经开发旁路逐项装上再卸下，基线先稳定到全 off；`throttle` 单开 applied，`adaptive`/`switchGuard`/`hidden` 与 `throttle` 同开 applied，`paneSwitch`/`paneHold`/`refocus` 单开 applied；全部卸下后无残留 applied，用户配置逐字节恢复（`resmon_live_accept.cjs --only P-patches --allow-patches` PASS）。
    - 热重载：`throttle` 开着时浮层热重载，新代单层接管仍 applied、无外部冲突。
    - 不变慢：补丁全关与七项全开交替 3 轮、每轮 20 秒，空闲负载下帧 P95 关 21.9–22.3ms / 开 21.9–22.8ms、长任务均为 0、帧数（约 1800/20s）持平。**没有测出收益，按持平记录。**
    - 如实记录：各补丁的细粒度时序地板（250/300/400/1000ms）未在 4.1.2 逐项重测——与 4.0.0 验收走同一代码路径、单元测试钉住；通知负载下的 A/B 未做（隔离引导页无宿主通知源）。
    - `mask` 不登记：真实会话消息层（`[data-v4-timeline-message-layer="true"]` 在场）computed `mask-image` 为 `none`，补丁是空操作；v0.4.6 自检同判并自动停用。
  - **未纳入**：`mask`——4.0.0 的时间线滚动容器与消息层在顶部、中部、底部都没有 `mask-image`，补丁是空操作（机制本身正常：滚动时置位、停滚后约 180ms 撤除）；`bigSession` 永不进均衡且未验收；五项实验与 T1 未验收。
  - 登记只按 ZCode 版本号，不区分平台：同版本号的 Windows / Linux 共用登记，未在那些平台实机验收。
- `bigSession` 永不进均衡（改变目录语义，须显式选择）；四实验与 T1 永远逐项显式开启。
- **未验收原因分类码（`hint`）**：`zuPatchStatus()` 每行带可选 `hint` 字段（稳定枚举码，不是文案；旧消费方不读它不受影响，验证门语义不变）。取值与判定优先级：`self-noop`（mask 的 v0.4.6 自检判「消息层已无遮罩」，已知空操作自停用）→ `self-disabled`（运行态连续异常自禁用）→ `host-version-missing`（旧主进程没推送 `hostVersion`）→ `host-unregistered`（当前 ZCode 版本整张表没登记）→ `experimental`（实验项与 T1：永远逐项显式开启、不进均衡）→ `patch-unverified`（版本已登记但这一项没登记）→ 空串（门开着：已验收，含 `__zuPatchDevBypass` 验收会话）。`reason` 仍是安装路径的细粒度原因，`hint` 只回答「为什么不是已验收」。
- **只读适用性探测（`zuPatchProbe(patchId)` / `zuPatchProbesAll()`）**：只做目标发现与身份判断，绝不安装、不包装方法、不写属性、不改配置、不挂 observer/定时器/监听；判定复用安装路径的同一批函数（`zuPatchFindRawStore`、三份 identity、注册表包装指纹硬门、遮罩与侧栏判定的只读部分），不维护第二份。返回 `{ patchId, applicable, detail }`：`true` = 目标结构在本宿主存在、身份校验会通过；`false` = 装上也是空操作或安装必然拒绝（结构缺失已证实、身份不过、目标被外部占用、能力不支持，`detail` 给原因码）；`null` = 无法只读判定（pane / 消息层 / 回合单元等挂载点尚未出现属时机问题，或支持性判不了）。触发点只有两处：设置页补丁分区渲染时（`05-resmon-settings` 的 `zuRcSetPatchProbes`）、门面按需调用（`__zusageRc.patchProbes()` / `__zuPatchRegistry.probes()`）；**不进同步拍**，`zuPatchStatus()` 本身不做 DOM 查询。真机只读探针表达式：`window.__zusageRc.patchProbes()`（配合 `window.__zusageRc.patches()` 的 `appliedState/reason/hint` 一起读）。
- **未验收各项的验收路径**（登记动作统一为：真机验收通过 → 经 `__zuPatchRegistry.hostsVerify(version, [ids])`（仅 `__zuPatchDevBypass === true` 生效）或直接写文件内登记表 → 同步更新「文件内登记表」用例与 §D 本清单；验收一律先 `zuPatchProbe` 确认结构在场，再走 `scripts/resmon_live_accept.cjs --only P-patches --allow-patches` 的隔离实例配方）：
  - `mask`：**不登记**（4.0.0/4.1.2 真实会话消息层 computed `mask-image` 均为 `none`，补丁是空操作）。仅当未来宿主恢复渐隐（探测 `applicable === true`）才重验：滚动中 `data-zu-patch-mask` 置位、停滚约 180ms 撤除、v0.4.6 自检不误停（场景参照 P10/P16 的开合与还原断言）。
  - `bigSession`：P12 全场景（安全路径才拦、分享/导出/搜索/手动全载放行、`not-enough-queries` 形状、关闭后 2s 防抖补偿与 6 次退避）＋真机大历史会话（≥800 行、部分已载）。通过后可登记为「已验证」供自定义模式放行；**永不进均衡**。
  - `pace`：P13——>3000 行自动补页 ≥600ms、首调与挂载初 5s 豁免、计数双口径、不永久丢分页；真机长会话滚动复核。
  - `cv`：P13 启用/退出/冲突，另加真机手测：搜索、选择、复制、键盘导航、锚点跳转、生成中回合不跳变。
  - `quiet`：P13/P16——面板常开期 400ms 下限、面板一关当拍恢复；真机与 paneHold/throttle 同开复核依赖链。
  - `backfill`：P13——切换 30s 窗口内无参 `loadOlder` 以 120 行调原方法、显式传参/草稿/超窗直通、与 pace 共用包装不互抢。
  - `stormGuard`：P13——10s ≥6 帧 ≥100ms 进入、降到 3 帧退出、只合并不丢通知；真机需 laf 观测同开并制造真实长帧。
  - `timer`（T1）：P09 已全量 VM 锁定；真机补「真实第三方定时器归因不干扰宿主计时语义、三条还原路径」后登记。
  - 跨平台：登记只按 ZCode 版本号（§D 既有规则），Windows / Linux 验收走同一配方（隔离第二实例、独立 HOME、验收端口），通过前不宣称那些平台已验收。
- `protectionMode=observe` 时强制 `patches` 全 false；观测关闭则 adaptive 暂停；原插件自身性能预算不因关闭新增补丁而失效。
- 验收脚本收尾先关补丁、等同步拍把包装卸下，再撤开发旁路；`scripts/resmon_live_accept.cjs` 的 `P-patches` 场景先等基线全 off 再逐项开，开启后读到 off 记失败。

## §E 外部 lagfix 共存

- **检测信号分类**（只读，`zuRcLagfixDetect()` 渲染端可见信号经 `zuPatchExternal(signals)` 输入）：
  - 静态安装痕迹：宿主插件登记 `zcode-lagfix@` 前缀、app.asar 内 `lagfix-main.cjs` 注入行/标记（只读检索）、运行目录 `~/.zcode/zcode-lagfix` 运行件、`.lagfix-optout`/pending/锁文件、`settings.json` 镜像。主进程 `resmon-lagfix-scan`（每 30 秒随冲突检测拍，2026-11-30）零同步 FS：存在性核对与登记文件读取走 `fs.promises`（ENOENT → false、其它错误 → null、登记文件「非常规文件 / 符号链接 / >1MB」→ null 三条语义逐字不变，`app.asar` 本体仍经 `original-fs` 有界流式读 + 归档身份缓存），慢盘 / 杀软扫描下不再阻塞主进程事件循环。
  - 渲染端占用：`window.__lagfixObs` 及 `__lagfix*` 控制台全局。
  - 方法包装指纹：store `subscribe/loadAllOlder/loadOlder`、`window.setTimeout/setInterval` 已被非本插件包装。
- **行为**：任一信号为真且不可归属本插件 → 置冲突态，Registry 将全部未安装补丁置 `deferred`（新增宿主补丁暂停）；已由外部包装的目标，安装尝试在 §A 流程第 2 步判 `conflict`，不叠加；观测类能力照常独立运行，不重复高开销观察器与定时器包装。
- **fail-closed**：检测过程异常、window 形状非预期、信号无法判定 → 一律按「外部存在」处理（暂停），不猜「不存在」。
- **边界红线**：不调用外部 off；不删除外部配置/日志；不自动卸载外部插件；不接管外部 `/lagfix`；安装链遇外部 pending 不覆盖、失败保留原状。

## §F 授权迁移流程与旧配置迁移表

**流程**（缺一步不继续）：
1. 联合检测（§E）。
2. 向用户显示字段映射与风险预览（`zuRcMigratePreviewHtml(raw)`）。
3. 用户自行停用/卸载外部 lagfix（必要时完全退出，本插件不代劳）。
4. 复检原补丁不接管（`__lagfixObs` 消失、注入行不在、无 pending、方法包装指纹消失）。
5. 用户显式确认导入（`zuRcMigrateApply(raw)`，zuConfirm 授权）。
6. 逐项能力检查通过后才允许启用对应补丁。

原则：读取源为渲染端 `localStorage["lagfix.settings.v1"]`，**只读导入、永不写入该键**（上游监听其 storage 事件，写入会形成跨插件互相改设置的回路）；严格校验布尔/枚举/范围；不导入无关字段；补丁一律导入为关。

| 上游字段 | 目标 v2 键 | 迁移 |
|---|---|---|
| `observe` | `observe` | 按上游值导入 |
| `throttleMs` | `throttleMs` | 导入（clamp 30–1000） |
| `throttleOn` | `patches.throttle` | **导入为关**，用户显式启用 |
| `adaptiveOn` / `switchGuardOn` / `hiddenSkipOn` / `maskOffOnScroll` / `paneSwitchGuardOn` / `paneHoldOn` / `refocusGuardOn` | `patches` 对应项 | **导入为关** |
| `bigSessionOn` | `patches.bigSession` | **导入为关**＋目录语义风险提示 |
| `scrollDiagOn` / `sessionDiagOn` / `inputLagOn` / `lafDiagOn` / `lafCtxOn` / `paneDiagOn` / `switchDiagOn` | `observations.scroll/session/input/laf/lafCtx/pane/switch` | 按上游值导入 |
| `loadOlderPaceOn` / `turnContentVisOn` / `panelQuietOn` / `switchBackfillPageOn` | `patches.pace/cv/quiet/backfill` | **导入为关**（实验） |
| `stormGuardOn` | `patches.stormGuard` | **导入为关**（实验，v0.4.6） |
| `timerDiagOn` | `observations.timer` | **保持关**（实验，不导入值） |
| `logMaxMB` / `warnMs` / `badMs` / `collectSec` | `diagnostics.logBudgetMB` / `thresholds.warnMs` / `thresholds.badMs` / `observe.collectSec` | 导入（clamp＋枚举校验） |
| `badgeText` / `badgeMode` | — | 不导入（旧角标语义由新 UI 承载，不覆盖 A/B/C 皮肤） |
| `autoUpdateCheckOn` / `lagfix.update.v1` | — | 不导入为自动联网，复用本插件更新器 |
| `loadOlderPageLimitOn` / `badgeVisible` | — | 已退役，不恢复，预览注明「已退役」 |

## §G loadOlder 三件与原生 store 发现

- **三件**＝`bigSession` 拦截、`pace` 降频、`backfill` 页大小，与只读补页观测共用**同一个** loadOlder 包装所有权与代际门（装卸互斥、单一出口），不各自包装。
- **桥缺口**：项目渲染桥包装层只转发 `getState/subscribe/off`，**不转发** `loadOlder/loadAllOlder`（宿主 4.0.0 实证）。因此发现路径为：
  - 从锚点 React fiber（`__reactFiber$`/`__reactInternalInstance$`）**有界搜索**——向上 ≤50 层、预算 6000 步、hook 链深度 ≤3、提示键族（store/lease/binding/projectionStore/conversationStore 等）。
  - `looksLikeStore` 形状校验（object/function 且 `subscribe` 为函数且 `getSnapshot|getState` 为函数）；再严格身份校验（一参 subscribe 签名、`loadOlder/loadAllOlder` 存在、`rows.window` 数组、`totalCount` 数值）。
- **任一环节不过 → `appliedState=unverified`**：不包装、不猜原型、不用固定返回值替代；观测侧继续差分口径（时间线首行 `data-row-id` 变小，见 perf-observe §B），UI 如实显示「补页包装不可用」。包装可用时，包装器在每次真正调用原方法后向观测侧上报 `{ t, mt, ms, ok, rowsBefore, rowsAfter, trigger }`（`zuPerfOlderWrapped`），上报不改返回值。
- 包装对象选择实例自有属性优先、否则原型（`hadOwn` 记录）；marker 写入后**读回复核**（frozen/sealed 失败回滚）；还原仅在 `target.loadOlder === 自己的 wrapped` 时执行；包装保留 this/原 Promise 引用/同步异常/加载状态，不改宿主触发判定（「加载更早消息」按钮、冷快照自动补拉）。

## §H 验收场景（P09–P17；级别：单=单测，VM=切片，H=全源 harness，真=真机）

| ID | 通过条件 | 级别 |
|---|---|---|
| P09 | T1 包装：打开/关闭恢复原引用、≥50ms 才记、字符串直通、参数/this/返回/异常/clear 语义不变、自任务去重、10 条上限、三条还原路径（关/自禁用/恢复）全测 | VM |
| P10 | 9 常规逐项开合与并发：单层包装（二次 install 复用不套两层）、依赖正确、多下限取 max 而非串联、关一项回落仅剩其余下限 | VM＋H |
| P11 | selector 订阅直通、React 重订阅窗口不清零、最终帧/短轮终态最迟一个下限窗口必达、pending 期间退订不再回调、`__zuOwnListener` 零延迟旁路 | VM＋H |
| P12 | 大历史：安全路径才拦、分享/导出/搜索/手动全载放行、`not-enough-queries` 形状、关闭后 2s 防抖补偿与 6 次退避、blockedStore 只补原 store | H＋真 |
| P13 | 5 实验逐项启用/退出/冲突：默认关、退役项不复活、pace 豁免与计数双口径、backfill 显式参数直通、stormGuard 进入/退出阈值与只合并不丢通知、与 pace 同开顺序正确 | VM＋H |
| P14 | 宿主替换/外部包装/热换：只还原自己的引用（hostReplaced 不覆盖宿主新实现）、generation 直通旧闭包、外部已包装 fail-closed、marker 写失败回滚 | VM＋真 |
| P15 | 外部 lagfix 已装/运行/pending/卸载后导入：不双包、不擅自卸载、检测信号三态（真/假/异常）→ deferred/正常/fail-closed、断言不调外部 off 不改外部配置 | 单＋VM |
| P16 | 仅观测/均衡/自定义/一键还原/自禁用：期望与实际分离（requestedEnabled vs appliedState）、自禁用不改持久配置、还原后目标引用全等＋CSS 属性移除、既有预算与自定义配置保留 | 单＋VM |
| P17 | 关总开关/关观察/无消费者/末窗销毁：新增任务/订阅/rAF/observer/CSS/包装全部释放、bgFlushers 清空、无残留定时器 | 单(静态)＋VM |

无环境用例如实标 `NOT_RUN`；均衡预设纳入前的真机 A/B 按 plans/05「真实性能 A/B 协议」执行，未达标保持默认关，不作收益宣传。
