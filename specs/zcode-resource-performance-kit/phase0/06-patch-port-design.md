# 06 · 宿主性能保护补丁移植与共存设计

上游：`_ref/zcode-lagfix @ 520b224`（v0.4.5），核心 `plugins/zcode-lagfix/lagfix-observe.js`（下称 LO，行号以该文件为准）。目标默认全部补丁 **仅观测=关闭**（plans/03 §2），本报告只设计安装/还原/共存骨架，不复制上游代码。

## 1. 上游补丁逐项拆解

### 1.1 throttle（渲染通知合并，唯一的核心包装器）
- **目标获取**：`findStoreFrom(anchor)`（LO:4908）从锚点 React fiber（`__reactFiber$`/`__reactInternalInstance$`）向上 ≤50 层、预算 6000 步搜索 `memoizedProps`/`memoizedState` hook 链；`searchStore` 深度 ≤3，提示键 `STORE_HINTS=["store","lease","binding","projectionStore","conversationStore","bundle","value"]`（LO:4884）。`looksLikeStore`（LO:4866）：`(typeof o==="object"||typeof o==="function") && typeof o.subscribe==="function" && (typeof o.getSnapshot==="function"||typeof o.getState==="function")`——zustand 的 store 是函数，只认 object 会漏。
- **包装对象选择**（LO:5306）：`hasOwnProperty(store,"subscribe") ? store : Object.getPrototypeOf(store)`——优先实例自有属性，否则原型（真实宿主 subscribe 是原型方法）。
- **身份校验原文**（LO:4996-5000）：「只接管标准的一参订阅……带 selector 的 subscribeWithSelector(selector, listener, opts) 必须原样放行」→ `if (arguments.length !== 1 || typeof cb !== "function") return origSubscribe.apply(this, arguments)`。复用条件（LO:5326）：marker `__lagfixThrottle` 存在且 `target.subscribe === tm.wrapped && typeof tm.orig === "function"` 才复用，否则删 marker 重装；**单层保证**：已装即复用，不套两层。
- **核心算法**：`wrapped()`（LO:5027）记 `lastArgs` → `effectiveThrottleMs(now)`（LO:4951）算窗口 → `wait = win.last + winMs - performance.now()`；`wait<=0` 清 timer 立即 `fire()`，否则仅在 `timer===null` 时排一个尾随 setTimeout——**trailing 必达而非 debounce**（LO:4865 注释：持续流式不会一直不刷新）。窗口按 store **实例**存 WeakMap（LO:4977），不放订阅闭包（React 19 每 commit 重订阅，闭包级窗口会归零永不合并，LO:4940 注释）。
- **常量**：`throttleMs` 默认 120、clamp 30–1000（LO:289/338）；`effectiveThrottleMs` 带 1s 缓存 `effCache={at:-1e9,ms:0}`（初值 -1e9 防页面启动 <1000ms 时误命中，LO:4948）。
- **off/还原**：订阅返回的清理函数移除 bgFlushers 项、清 timer/pending、调原始 un（LO:5089-5094）；`restoreTarget`（LO:5100）只在 `target.subscribe === rec.wrapped` 时还原 orig；`releaseThrottle`（LO:5354）清 retryTimer/applied/notify 时间戳。运行时开关：wrapper 每次回调读 `settings.throttleOn`，关闭时已订阅组件立即恢复即时通知（LO:5047）。
- 宿主契约：fiber 结构、`binding.lease.store` 路径、subscribe 一参签名——**需在 ZCode 4.0.0 复核**。

### 1.2 adaptive（帧自适应下限）
不独立安装，是 `effectiveThrottleMs` 内的一个下限项（LO:4956-4960）：`frameStats().p95`（30s 环 `WINDOW_MS=30000`，LO:190）`>=150 → max(ms,300)`，`>=80 → max(ms,200)`，p95 为 null 不生效（不以过期数据降频）。依赖 throttleOn + 有效帧观测；帧观测关闭时本项自动失效。迟滞：只有恢复到阈值以下才回落（p95<80 才回基础值），1s 缓存平滑。

### 1.3 switchGuard（切换冷静期）
同在 `effectiveThrottleMs`（LO:4961-4963）：`Date.now() - state.switchedAt < 10000 → max(ms,250)`。`switchedAt` 由 attach 且 sid 变化 / MO 原地 sid 变化写入；150ms 去重、A→B→A 往返丢弃、draft/空 sid 不算真实切换（v0.4.3 spec §3.1）。约束：不延迟身份、不显示旧会话。

### 1.4 hiddenSkip（后台降频）
LO:5044-5052：`settings.hiddenSkipOn && document.hidden` → 置 pending 并排 1000ms 尾随定时器（后台 Chromium 定时器本就降到 1/min）。回前台补发由 1.9 的 `flushOnVisible`/`flushBackgroundNow` 完成，不丢终态。

### 1.5 bigSession（大会话保护，loadAllOlder 守卫）
- **常量**：`BIG_ROWS_GUARD=800`（LO:5112）。
- **安装**（LO:5162）：目标 `hasOwnProperty(store,"loadAllOlder") ? store : 原型`；marker `__lagfixLoadAll={orig,wrapped}` 写入后读回复核（frozen/sealed 静默失败即回滚方法，LO:5195-5205）；兼容 v0.4.1 旧 marker（`wrapped.__lagfixLoadAllGuard===true` 自证）。
- **拦截**（LO:5123-5159）：`bigSessionOn && !shareActiveNow() && rows.totalCount>=800 && loaded<total` → 返回已结算 `Promise.resolve({status:"not-enough-queries", logEpoch, directoryRevision})`；window 长度取不到按 0 行处理（宁可多拦，防 fail-open）。分享放行：4 个 `data-testid="conversation-share-*"` 选择器在场 + 点击 share-trigger 后 15s 意图位（LO:5116/5283）。
- **恢复补偿**（LO:5248-5271）：只补真被拦的 `fixState.blockedStore`（不用当前会话顶替——切会话后顶替会在错误会话全量补拉）；2s 防抖不丢补偿（快速关→开→关最后一次也补）；`stale`/`retryable-failure` 退避 `600ms×(attempt+1)`，最多 6 次。
- **还原**（LO:5209）：`rec.wrapped ? target.loadAllOlder===rec.wrapped : (无 wrapped 时自证属性)` 才还原。契约 `not-enough-queries`/`stale`/`retryable-failure` 终态与 `rows.totalCount/window` 形状——**需在 ZCode 4.0.0 复核**。

### 1.6 maskOffOnScroll（滚动期关遮罩）
纯 CSS+属性：documentElement 写 `data-lagfix-scroll="1"`（LO:1643），CSS `[data-lagfix-scroll="1"] [data-v4-timeline-message-layer="true"]{-webkit-mask-image:none!important;mask-image:none!important}`（LO:3195，只覆盖 mask-image 不覆盖简写）。停滚 `MASK_IDLE_MS=180`（LO:199）后恢复；deadline+单定时器自重排（LO:1665），不用每 scroll 事件 clearTimeout 制造抖动。触发面 `ev.target.matches('[data-v4-timeline-scroll="true"]')`（LO:1694）。不改布局/滚动位置。

### 1.7 paneSwitchGuard（侧栏开合保护）
信号：MutationObserver 观察 paneFrame `[data-workspace-side-frame="true"]` 的 `aria-hidden` 变化 + panePanel `frame.closest('[data-panel]')` 的 class 新增 `transition-[flex-grow]`（LO:986-1010）；双信号 150ms 去重 `PANE_SWITCH_DEDUPE_MS`（LO:227）。动作：写 `data-lagfix-pane-switch="1"` + `PANE_GUARD_MS=420`（200ms flex 过渡+220ms settle，LO:201）单定时器到期移除，并失效 throttle 缓存（LO:944-961）。CSS：`transition-duration:0s!important` + 消息层 mask 关闭（LO:3197）。契约：`aria-hidden={!isVisible}`、transition class 名——需复核。

### 1.8 paneHold（面板常开保护）
`readPaneOpen`（LO:917）：`paneFrame.getAttribute("aria-hidden")==="false"`，缺失/异常按「不知道」不加保护。生效：documentElement `data-lagfix-pane-open="1"`（LO:923）+ `effectiveThrottleMs` 内 `max(ms, PANE_HOLD_FLOOR_MS=300)`（LO:4971）+ CSS 关消息层 mask（LO:3200）。上游角标定位节流（PANE_BADGE_MIN_MS=1800）**不移植**（plans/03 明确）。

### 1.9 refocusGuard（回前台合并）
常量：`REFOCUS_DELAY_MS=120`、`REFOCUS_GUARD_MS=700`、`REFOCUS_DEDUPE_MS=500`、`REFOCUS_WINDOW_MS=800`（LO:228-231）。`onRefocus`（LO:1101）：visible/focus 500ms 去重；`refocusGuardUntil=now+700`；不立即遍历补发，120ms 后单定时器 `flushBackgroundNow()`（LO:1091：遍历 `bgFlushers`，每个 flusher 只补发自己 pending 的通知，返回 true 才计数）。节流生效：`now<refocusGuardUntil → max(ms,400)`，**不进 1s 缓存**（窗口结束当拍恢复，LO:4977）。监听：`visibilitychange` 恒随 observe，`blur/focus` 仅 `paneDiagOn||refocusGuardOn`（LO:912/1180）。关闭时清 hits/until/timer（LO:1231-1237）。再次 hidden 正确取消：`onVisibilityChange` hidden 分支只记时间，guard 到期自然失效，不重复补发。

### 1.10 四项实验（默认关）
- **loadOlderPaceOn**：包装 `store.loadOlder`（实例，非原型；marker `__lagfixLoadOlder={orig,hadOwn,wrapped,pace,page,gen}`，LO:2061-2102）。触发判定（LO:1907-1934）：仅「距最近时间线滚动 ≤`LOAD_OLDER_SCROLL_WINDOW_MS=2000`」的调用 + `rows>PACE_MIN_ROWS=3000` + 距上次放行 `<PACE_INTERVAL_MS=600` → 返回**已结算** `Promise.resolve()`（不碰原方法、不进明细、不计数）；豁免：包装首调（`callsSeen===0`，入口无条件自增——否则只开降频时首调豁免永久化）与挂载 5s 窗口（`pn-attachedPerfAt<=LOAD_OLDER_INITIAL_WINDOW_MS=5000`）——SessionPane 冷快照修复补拉依赖豁免，宿主不重试被跳的游标拉取（v0.4.3 spec §4.2）。计数双口径：pace 随包装实例清零、paceTotal 全天累计仅自禁用/总关清零。
- **turnContentVisOn**：documentElement `data-lagfix-cv="1"`（LO:895）+ CSS `[data-lagfix-cv="1"] [data-v4-turn-unit="true"]:not([data-v4-running-live-tail]) [data-row-id]{content-visibility:auto;contain-intrinsic-size:auto 160px}`（LO:3198）。三重防线（LO:3190 注释）：只选 turn 单元**内部**行（不碰 virtualizer 测高的 wrapper）、排除正在生成的回合、`auto 160px` 记住真实高度防跳动。
- **panelQuietOn**：依赖 paneHold 的 pane 检测；`panelQuietOn && observe && paneOpen → max(ms,400)`（`PANEL_QUIET_FLOOR_MS`，LO:4973），不进缓存（面板一关当拍恢复）。上游角标 3s 定位节流不移植。
- **switchBackfillPageOn**：与 pace/观测**共用同一个 loadOlder 包装器**（`callOrig` 统一出口，LO:1892-1905）：仅 `args.length===0`（显式参数含 `undefined` 一律直通且不计数）且 `performance.now()-switchBackfillAt<=30000` 且 `readLoadedRows<=3000` → `orig.call(self, 120)`（协议默认 60、上限 200，120 留一倍余量）；否则 `passthrough++` 原样。窗口写在 recordSwitch 入口（双方真实 sid、非 draft、observe 且 !dead；首挂/同 sid 重挂不写，v0.4.4 §4.1）。与 O3 同时开：O3 跳过的调用不消耗 120 行页。语义红线：保留 this/原 Promise 引用/同步异常/加载状态，不跳过、不合并、不缓存。
- 退役项 `loadOlderPageLimitOn`（通用固定页大小，v0.4.3 已退役）**不重新引入**。

### 1.11 T1 timerDiag（第三方定时器归因，实验）
见 §6。

### 1.12 上游默认 vs 目标默认
上游全部常规项默认 true（LO:254-267），实验与 T1 默认 false（LO:270-281）。目标（plans/03 §2/§3）：**九项常规与四项实验、T1 一律默认 false（仅观测）**；上游默认值只进旧配置迁移表（plans/03 §5），导入时不自动开启任何宿主补丁。

## 2. 与 subscribeStore 成本预算的合成（规则 12 现状与标记旁路）

**现状**（turn-stats.js:310-385）：`BUDGET_MIN_COST_MS=8`、`BUDGET_GAP_RATIO=9`、`BUDGET_MAX_GAP_MS=1000`（:317-319）。`update()`（:348）在 `lastCost>=8` 时置 pending 并排唯一尾部定时器 `flush`（:342，处理最新状态、`run(true)` 告知合并）；廉价会话（<8ms）逐通知同步处理，不排任何定时器（规则 5）；`off()` 清定时器并退订（:379-384）。每次通知只读一次 getState（规则 11），state 传给 changed。

**问题**：throttle 等补丁包装 `store.subscribe` 后，插件自有 update 也会被 120ms 固定窗口二次节流——与规则 12 的成本自适应合并**串联叠加**（先宿主 120ms、再插件预算），plans/03 §2 明确「不能叠固定节流」。

**设计：合成统一下限而非串联 + 自有订阅标记旁路**
1. **标记**（turn-stats.js 两处插入）：
   - :347 之后（`const flush = () => {...}` 闭合 `};` 与 :348 `const update = () => {` 之间）加 `flush.__zuOwnTask = 'turnstats.flush';`（供 T1 去重，见 §6）。
   - :375 之后（update 闭合 `};` 与 :376 `const off = store.subscribe(update);` 之间）加 `update.__zuOwnListener = true;`。属性赋值对箭头函数安全。
2. **补丁直通**：throttle 包装的 `wrapped(cb)` 在一参检查**之后**加：
   `if (cb && cb.__zuOwnListener === true) return origSubscribe.call(this, cb);`
   插件订阅直达原始 subscribe，通知保真（无宿主窗口延迟），成本仍由规则 12 预算独占治理——即 plans/03 的「原通知旁路」选项。补丁关闭（默认）时插件行为逐字不变。
3. **合成下限**：移植 effectiveThrottleMs 结构——所有常规项只在一个 wrapper 内 `Math.max` 抬高**同一个**窗口（adaptive/switchGuard/paneHold 走 1s 缓存；panelQuiet/refocus 即时项不进缓存），**绝不串联多个 timeout、绝不多层包装**（单层由 Registry 保证，§3）。
4. **宿主其它订阅者的尾随/终态保障**（规则 5/12 回归面）：wrapper 保证 pending 必有唯一尾随定时器在窗口届满 fire（trailing），短轮终态最迟延迟一个下限窗口但**不丢**；`fire()` 用 `cb.apply(null, lastArgs||[])` 保持 React useSyncExternalStore 的无参调用形状；listener 异常兜住且每页只报一次（LO:5014-5021）；退订清理 `bgFlushers` 项与 pending 定时器后再调原始 un（已解除订阅不再回调）；hidden 窗口 1000ms、refocus 700/400ms 均为有界上界。关掉 `throttleOn` 后已订阅组件立即回到逐通知（LO:5047）。
5. **已知边界**：若外部 lagfix 已先包装宿主 subscribe（§4 fail-closed 时本插件不装），插件自有订阅也会被外部 120ms 延迟——约束内不可旁路（监听器已被外部 wrapper 包住），UI 如实提示；统计正确性不受影响（丢帧无副作用，ingest 以 seq 单调）。

## 3. Patch Registry 设计（新分片 `src/overlay/05-perf-patch-registry.js`）

进程级单例，符号前缀 `zuPatch`：模块闭包 + `window.__zuPatchRegistry` 锚定；overlay 热重载重注入时先探测已存在则复用并对其执行 `restoreAll(旧owner)`（旧代际补丁释放，等价 12 分片 dispose 纪律），避免新旧两层并存。

**注册项字段**：`patchId`（如 `throttle`/`bigSession`/`timerDiag`）、`owner`（实例/模块令牌，随 dispose 换代）、`generation`（每次安装/还原递增；旧闭包入口 `gen!==current` 即直通，同 LO:1897）、`targetIdentity`（`{kind:'storeSubscribe'|'storeMethod'|'windowTimer'|'cssAttr', storeHint, methodName}`，目标必须是验证过的具体实例，禁止未知原型）、`originalReference`+`hadOwn`（安装前是否自有属性，还原时无则 `delete` 恢复原型查找，同 LO:2064）、`wrappedReference`、`requestedEnabled`（UI 期望）、`appliedState`（实际）、`reason`、`appliedAt`、`restore()`、`dependencies`（如 adaptive→[throttle,frameObs]；panelQuiet→[paneHold]）、`verified`（identityCheck 最近通过时刻）。

**API 语义**：
- `zuPatchInstall({patchId, owner, target, method, wrapperFactory, identityCheck})`：① `identityCheck(target)` 不过 → `unverified`，不写任何东西；② 检查 `target[method]`：=== 本 registry 已登记 wrapped → 复用（核对 marker 仍指向自身，同 LO:5326）；是外部/未知包装 → `conflict` fail-closed；③ `wrapperFactory(original)` 生成 wrapped，写回后**读回复核** `target[method]===wrapped`（frozen/sealed 静默失败即回滚，同 LO:5341-5345）；④ 写 marker `target['__zuPatch_'+patchId]={orig,wrapped,gen,hadOwn}` 并复核。**每目标每方法至多一层**由 ②+marker 双保险判定。
- `zuPatchRestore(patchId)`：仅 `target[method]===wrappedReference` 时还原（`hadOwn ? =orig : delete`）；否则置 `hostReplaced`，**保留宿主新实现**（同 LO:5102 注释「宿主若已替换 subscribe，不能把它的新实现覆盖回旧 orig」）。
- `zuPatchRestoreAll(owner?)`：dispose（12 分片 `dispose()` 挂钩，src/overlay/12-instance-mount-and-boot.js:1252 处追加调用）、热重载换代、关总开关三路径共用；还原必要尾随通知（先 flush pending 再拆）、清 listener/rAF/CSS 属性/临时 marker。
- `zuPatchStatus()`：逐项 `{patchId, requestedEnabled, appliedState, reason, appliedAt}`。

**appliedState 枚举**：`off`（未请求）｜`applied`｜`deferred`（依赖未满足/外部冲突暂停/宿主未验证）｜`conflict`（已被他人包装）｜`unverified`（identityCheck/宿主版本未登记）｜`hostReplaced`（还原时宿主已换引用）｜`selfDisabled`（运行态自禁用）｜`restored`。UI **期望（requestedEnabled）与实际（appliedState）分离**：期望来自配置，实际来自 Registry，两者不等时状态行显示 reason（P16）。

**宿主替换原引用（React 重订阅、store 换代）**：不新增定时器（规则 9/18 纪律），复用既有桥绑定/换代点（08 分片 subscribeStore 重绑处、bridgeTick 心跳）做事件驱动 `verify`：`target[method]!==wrappedReference` → 置 `hostReplaced` 并按需重装（重装前重新 identityCheck）；旧闭包靠 generation 直通（`if (gen!==loadOlderGen) return orig.apply(this,arguments)`，LO:1897）。自禁用：只置运行态 `selfDisabled` + `restoreAll`，**不改 localStorage/config 持久用户开关**（同 LO:1305 注释）。

## 4. 外部 lagfix 共存接口

`zuPatchExternalConflict(signals)`（信号清单由另一路报告给出，本接口只定义行为）：
- 输入 `signals = {asarMarker, settingsPresent, obsGlobal, subscribeWrapped, loadOlderWrapped, loadAllWrapped, timerWrapped, …}`。
- 行为：任一信号为真且不可归属本插件 → 返回 `{paused:true, reason}`，Registry 将**全部未安装补丁置 `deferred`**（新增宿主补丁暂停）；观测类能力照常独立运行；不重复高开销观察器与定时器包装；**不调用外部 off、不删除外部配置/日志、不自动卸载外部插件**（plans/03 §4）。已由外部包装的目标，本插件安装尝试在 ② 处判 `conflict`，不叠加。
- **fail-closed**：检测过程异常、window 形状非预期、信号无法判定 → 一律按「外部存在」处理（暂停），不猜「不存在」。
- 授权导入路径（plans/03 §4）：读白名单配置 → 显示映射/风险 → 用户自行停用/卸载旧插件 → 核实原补丁不接管（`zuPatchExternalConflict` 复检为 false）→ 用户显式启用 + 能力检查通过才装。

## 5. 预设与还原语义

- **仅观测（默认）**：全部补丁 `requestedEnabled=false`；观测独立。
- **均衡（balanced）建议**：初始版本均衡=空集（plans/03 §2「均衡仅在真实宿主通过安全性与收益验收后纳入常规项」——未验证项在均衡中**不可用**而非仅关闭）。验收通过后的建议纳入顺序与理由：
  1. `paneHold`、`refocusGuard`：窗口有界（300/700ms）、不动 store 与布局、只在面板常开/回前台场景生效——触达面最小；
  2. `maskOffOnScroll`：纯 CSS+属性，撤除即恢复，无通知链风险；
  3. `paneSwitchGuard`：依赖 pane DOM 契约，风险中等；
  4. `throttle`+`adaptive`：触及宿主通知链，必须 P10/P11/P14 全绿 + 旁路标记（§2）实测无回归后最后纳入；
  5. `hiddenSkip`：依赖 document.hidden 语义实机验证。
  `bigSession` **永不进均衡**（改变目录语义，plans/03「需显式选择」）；四项实验与 T1 永远逐项显式开启。
- **一键还原**：`restoreAll()` + 移除全部 CSS 属性/样式 + `setTimerProbe(false)` + 保留观测数据；用户总关撤全部新增补丁但**保留原插件既有优化**（规则 12/18 预算、sysmon 等）；bigSession 若曾显式开启，还原时执行 blockedStore 补偿（§1.5，只补真被拦的 store，2s 防抖不丢）。

## 6. T1 细节

- **只包 handler**：`window.setTimeout/setInterval` 替换（`probe={active,timeout,interval,wrappedTimeout,wrappedInterval,hadOwnTimeout,hadOwnInterval}`，LO:643-778）；`typeof handler!=="function"`（字符串等）原样直通（LO:705）；第三参起的参数透传、返回原始定时器 id；`clearTimeout/clearInterval` 不包装（原 id 直接可用）；回调异常先 `finally` 记录再原样抛出（LO:714-721）。
- **只记录单次同步 ≥50ms**（`TIMER_DIAG_MIN_MS=50`，LO:245）：包装在**调度时**抓结构化栈（`Error.captureStackTrace(callerErr, wrappedTimeout)`，不格式化），回调确认 ≥50ms 后才在 `recordTimer` 里解析（LO:583 注释：T1 不能自己制造卡顿）；`recordTimer`（LO:617）入口复核 `timerProbe===probe && timerProbeLive(probe)`（LO:611：`window.setTimeout===p.wrappedTimeout && window.setInterval===p.wrappedInterval`），失配即丢且 `timerLost=true`。
- **归因字段**：`{t(Date.now), ms, delay(四舍五入，负按0), kind, src(handler.name 截 80，空为 anonymous，LO:548), invoker(调用点 basename:line:col，去协议/目录/盘符/查询串，截 120，LO:555/563)}`；最近 10 条（`TIMER_DETAIL_MAX`）。不记完整路径/源码/堆栈全文。
- **不改语义**：不修改/延迟/取消定时器；包装自身全 try/catch 不外抛；全局方法不可写/装一半失败即整体回滚（含 `hadOwn ? 恢复 : delete`，LO:755-775）；冻结 store 同理。
- **自任务去重（三层）**：① 补丁与观测器内部定时器一律走**安装前捕获的原始** setTimeout/setInterval（`lafSetTimeout/lafSetInterval`，LO:801）——根本不进包装；② 调用栈自检：`timerCallerInfo`（LO:582）跳过 Error 头与包装帧（按函数名 `timerCallerInfo/wrappedTimer/wrappedTimeout/wrappedInterval` 过滤），首个外部帧命中本插件标识 → 既不计明细也不计次数（对应上游 `/lagfix-(observe|main)/`，移植为本插件 bundle 标识 `overlay.js`/`zuPatch`）；③ 跨模块显式标记：插件其它模块经全局 setTimeout 排的任务（如 subscribeStore 的 `flush`）带 `__zuOwnTask` 标记（§2 插入点），T1 wrapper 记录 handler 引用，`recordTimer` 遇 `handler.__zuOwnTask` 跳过——这类任务由「插件内部任务直接插桩」（plans/03 §1 融合增强行）独立归因，**不与 T1 重复计数**。
- **还原**：面板关/总关/暂停/自禁用四路均 `setTimerProbe(false)`：仅 `window.setTimeout===p.wrappedTimeout` 时还原（hadOwn 语义同上），清 detail/count/max/version/epoch（LO:654-697）。样本 `timer`：关/暂停/自禁用为 `null`；未装上 `supported=0`，与 `lost`（曾装后被宿主替换）分开上报（LO:783-799），不把 0 条说成没有卡顿。

## 7. 宿主契约待验证与 fail-closed 清单（均需在 ZCode 4.0.0 复核）

| # | 契约 | 上游出处 | 失败降级 |
|---|---|---|---|
| 1 | store 形状 `{subscribe, getSnapshot\|getState}`（可为函数）；subscribe 一参语义 | LO:4866/4996 | unverified，不包装 |
| 2 | fiber `__reactFiber$` + `binding.lease.store` 可达 | LO:4900-4930 | 找不到 store → throttle/bigSession 不装 |
| 3 | `loadOlder(limit=60)`、`rowsRangeMaxLimit=200`、`not-enough-queries/stale/retryable-failure` | v0.4.3 §1.1/v0.4.4 §1 | bigSession/pace/backfill 不装 |
| 4 | `rows.totalCount`/`rows.window` 数组形状 | LO:5132 | 按不可读处理（bigSession 宁多拦；backfill 直通） |
| 5 | DOM：`[data-workspace-side-frame]`+aria-hidden、`[data-panel]`+`transition-[flex-grow]`、`[data-v4-timeline-scroll]`、`[data-v4-timeline-message-layer]`、`[data-v4-turn-unit]`、`[data-v4-running-live-tail]`、`[data-row-id]`、share 弹窗 data-testid 组 | LO:1055/993/1694/3195-3200/5116 | 选择器失配单列，保护不生效（同 LO:607 mismatch 口径） |
| 6 | 渲染进程 `window.setTimeout/setInterval` 可写（contextIsolation/frozen） | LO:755-775 | T1 `supported=0`/`lost=1` |
| 7 | 分享/导出/搜索/手动全载入口标识 | LO:5116 | bigSession 保持拦截即有风险 → unverified 不装 |
| 8 | pane `data-session-id`/scope 属性（本插件渲染桥已登记） | AGENTS §2 | 复用现有降级（DB 轮询） |

通用原则：identityCheck 不过、marker 写不进、写回读不等 → 一律回滚并 `appliedState=unverified/conflict`，绝不半包装（上游 marker 复核三处：LO:5195/5341/762）。

## 8. 测试映射（P09–P17 → 上游 observe_smoke.mjs 段落 → 目标单测）

| ID | 上游对应（observe_smoke.mjs check 行号） | 目标应新增（tests/，变异思路） |
|---|---|---|
| P09 T1 | spec §10 九点全在 smoke（打开/关闭恢复原引用、≥50ms 才记、字符串直通、参数/this/返回/异常不变、自任务不入明细、10 条上限、三路清理） | `overlay-patch-t1.test.cjs`：VM 桩 window + 假时钟；变异：阈值 50→0（应多记）、去 captureStackTrace 自帧过滤（自任务混入应变红）、finally 删除（异常丢计应变红） |
| P10 常规项 | 405/408（20 次→1、尾沿必达）、421-441（重订阅窗口不清零、B store 不误路由）、445-468（bigSession 拦截/放行）、682-698（mask 属性装卸）、pace 712-878 | `overlay-patch-registry.test.cjs`（单层：二次 install 复用不套两层）+ `overlay-patch-synthetic.test.cjs`（adaptive+switchGuard+paneHold 同开取 max 而非串联；关一项目回落仅剩其余下限） |
| P11 selector/重订阅/终态 | 421-441、spec T1 §3 | `turn-stats.test.cjs` 增：带 `__zuOwnListener` 的 update 在 wrapper 下直通（通知 0 延迟）；无标记宿主 listener pending 期间退订不再回调、短轮终态最迟 ≤ 下限窗口必达（变异：删直通分支，插件通知次数被 120ms 压缩应变红） |
| P12 大历史 | 445-468 + resumeFullHistory 补偿路径 | `patch-bigsession.test.cjs`：not-enough-queries 形状、分享 4 选择器+15s 意图放行、关保护 2s 防抖补偿+6 次退避、blockedStore 只补原 store（换 store 后还原不得顶替） |
| P13 实验 | backfill 942-1144（显式 60/200/undefined 直通、>3000/过期/draft 不生效、O3 优先）、pace 712-878 | `patch-experiments.test.cjs`：逐项开/关/冲突；backfill 与 pace 同开顺序；关→开计数清零、全天累计保留 |
| P14 宿主替换 | v0.4.2 marker 复用（LO:5326/5173/2062）、timerProbeLive | `overlay-patch-registry.test.cjs`：宿主换引用后 restore 不覆盖宿主实现（hostReplaced）、generation 直通旧闭包、外部已包装 fail-closed |
| P15 外部 lagfix | 上游无对应 | `patch-external-conflict.test.cjs`：各信号真/假/异常三态 → deferred/正常/fail-closed；断言不调外部 off、不改外部配置 |
| P16 预设/还原/自禁用 | LO:1301-1376（disable 清理全集）、`__lagfixOff` 注释 | `overlay-patch-preset.test.cjs`：requestedEnabled vs appliedState 分离；自禁用后持久配置不变；一键还原后 subscribe/loadAllOlder/loadOlder/定时器引用全等 + 属性移除 |
| P17 总关/末窗销毁 | applyPaneSettings/applyScrollSettings 装卸（LO:1216-1243/5372） | `overlay-patch-dispose.test.cjs`：关观察→依赖帧数据的保护暂停；末实例 dispose → restoreAll、bgFlushers 空、无残留定时器/监听/CSS（复用 overlay-lifecycle 夹具） |

## 9. 待验证假设

1. ZCode 4.0.0 渲染进程 contextIsolation 下 `window.setTimeout/setInterval` 可写且还原后可 `delete`（若被冻结 T1 恒 `supported=0`，仅损失观测）。
2. 插件 `subscribeStore` 拿到的桥 store 与宿主 React `useSyncExternalStore` 订阅的是**同一实例**（上游靠 fiber 搜索保证同源；若 4.0.0 桥实例与 React 实例分叉，包装桥实例对 React 无效，throttle 需改为 fiber 路径——桥模板需同步复核）。
3. 宿主 subscribe 仍以一参 `subscribe(listener)` 为主流；若换 `subscribeWithSelector(selector, listener, opts)`，身份校验自动直通（fail-closed 已内建），throttle 变不可用而非错误。
4. `aria-hidden`/`transition-[flex-grow]`/`data-v4-*` 选择器族在 4.0.0 的存活率未知；全部按 §7 单列失配，不猜新选择器。
5. 外部 lagfix 检测信号的可执行清单（asar marker 路径、`window.__lagfixObs` 形状、包装指纹）由并行调查报告给出；本设计只约束 `zuPatchExternalConflict` 的行为面。
6. 上游 `frameStats().p95` 依赖其自身 rAF 环；目标项目帧观测（Phase 0 另一路）的 P95 数据源与上游口径是否可直接喂给 adaptive 下限，需 Phase 1 对齐窗口定义（30s 真实时间窗）。
7. 规则 12 的 `flush` 标记（§2 插入点 :347 后）会改变 turn-stats.js——该文件在 `sync_plugin.py FILES` 分发清单内，实施时须同步插件副本并跑 `tests/turn-stats.test.cjs` 全量。
