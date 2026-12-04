# 资源中心 UI：顶部组件、Tooltip 与设置

UI 分域规格。总规格见 [resource-performance-center.md](resource-performance-center.md)，冻结接口见 [resource-center-interfaces.md](resource-center-interfaces.md)（§B.3 配置键表、§B.7 组件函数名以它为准）；交互与视觉契约原以设计实施包的 `demo/index.html`（交互参考）＋`designs/index.html`（42 张图索引）为准，该包已于 2026-11-30 移除；分域验收以本文 §H 与自动化回归为准。设计图不是实现效果，必须在真实 Electron 复现验收。

## §A 顶部组件（`05-resmon-topbar.js`，窗口单例；入口 `zuRcTopSync / zuRcTopMounted / zuRcTopWants / zuRcTopDispose`）

- **宿主顶栏契约**（phase0/02 实测）：
  - `header[data-testid="workspace-header"]` 恒 48px（h-12）且整体 `-webkit-app-region:drag`；内容盒＝48−p-2×2＝**32px**；原生按钮 28px（h-7）。
  - 右侧原生操作组（Finder 组/分享/帮助/终端/侧板，shrink-0 实测约 180px）；标题簇 `min-w-0+overflow-hidden` 可收缩，挤压时优先牺牲标题。
  - 挂载锚＝右侧操作组容器首子节点（Finder 组之前、`margin-right:8px`、自身显式 `-webkit-app-region:no-drag`）；容器是 React 管理子列表，插入节点可能被挤位/清除 → 依赖周期对账挪回，不一次插入即认为稳定。
  - 左上 absolute 覆盖层占掉 `pl-58` 保留区且随平台/全屏切换 `pl-44/pl-38`——锚点实现不得硬编码 232px。
  - **顶栏组件、Tooltip 壳、两个菜单三个根都必须 `no-drag`**（宿主 48px 拖拽区覆盖顶栏，交互段必须从拖拽区减掉）。
  - 找不到唯一可信锚 → 安全隐藏，原因进设置页与 `FATAL.rcAnchor` / `FATAL.rcTopHidden`（与既有 `FATAL.*` 平键约定一致）。顶栏只挂在标题栏，不再提供「原状态栏位置」的兼容入口（2026-11-29 变更，见下「与状态条的系统状态格并行」）。
- **高度与样式**：单行 22–28px；双层 ≤32px（34px 会被内容盒 overflow-hidden 裁切，设计稿 34px 仅示意）。外容器圆角 8px、1px 低对比边线、背景与宿主同底、`max-width:100%`、布局流内嵌（禁止 fixed 常驻浮条）；图标 12–14px、标签 10px、数值 11px/600/`tabular-nums`/nowrap、内部下限 10px；相邻段 1px 分隔线；full 档百分比指标画 2px 进度线（`max-width:90px`），非百分比无进度线；无毛玻璃/渐变/发光/常驻动画。
- **三皮肤**：
  - C（默认）＝范围头〔范围图标＋全名（系统/应用/插件）＋chevron〕＋单范围指标段；范围选择持久化，切换**不重采样、不清历史**；顶部范围≠采集范围。
  - A（双层）＝`scope-legend` 两行图例（应用=蓝、插件=紫）＋`metric-stack` 两行值；进度线仅上行百分比且高度允许；下行绝对量**不得假画百分比**。
  - B（单行）＝头「系统/应用」单行，段内 `值(a) / 值(b)`——斜线是 dim 分隔不是除法，单位必须保留。
  - A/B 只剩一个启用范围时退化为单值形态；第三范围仍在 Tooltip。
- **显示模式与可用宽度**：
  - `auto` 依次尝试 full→compact→minimal（compact 隐 label/进度线，minimal 仅图标+值但保留可访问名称）；显式档为起始选择；fit 判定＝渲染后量候选自然宽 ≤ avail+1。
  - 可用宽度＝`max(27, 标题栏行宽 − 标题簇左侧区域 − 原生操作组实测宽 − 标题最小安全宽 200 − 边距 28)`，**不封顶**（2026-11-29 用户决定：有空间就不折叠。此前沿用 demo 的 620px 上限——2560px 宽的窗口上组件被卡在 620px、折掉 2 项，标题与组件之间却空着 1110px）。**不能只用 `innerWidth`**（demo 的 240/115/74 预留是演示值）。标题预留与边距照旧：宽窗口上会话标题不会被挤穿。
  - 禁止覆盖原生按钮；放不下先降档再折叠再图标，最后隐藏入口。
- **自动折叠算法**：
  - 淘汰序＝`(危险提级 10〔仅 alertPriority 开时，只影响保留不改用户排序〕 + 优先级 high:3/normal:2/low:1)` 升序、同级 index 大者先折；逐个摘除并重测 fit，放得下即停。
  - `+N` 计数＝当前范围适用、已启用但被折叠的注册项（网络上下行按一个指标计），0 不显示。
  - 全部放不下 → 图标入口（任一激活范围危险 → 警告图标＋红色调），点击开固定总览 Tooltip；连图标也不安全 → 不渲染安全隐藏并在设置可见原因。
  - `autoCollapse=false` 不逐项折叠，空间不足仍执行强制安全降级并提示；窗口恢复后按用户排序恢复。
  - 响应式只由 `zuRcTick()`（既有 600ms 对账拍，内部 250ms 节流＋24px 双向迟滞）＋顶栏容器一个 `ResizeObserver`＋锚点 `MutationObserver` 驱动——**不新增 window scroll/resize 监听**、禁止每帧全局测量；数据刷新走 `zuRcOnFrame` 原地写值（签名幂等）不触几何重测。
- **+N 菜单与范围菜单**：+N 行＝图标＋完整名＋值（多范围 `/` 连接，色按第一范围）＋危险项行首警告三角；点击开 Tooltip 并聚焦该指标（performance → 性能页）；末行「查看全部资源」固定开总览。范围菜单：C 标题「监控范围」（当前项 ✓）；A/B 且范围>1 标题「对比范围」，两两组合（i<j、不重复、∈enabledScopes，不足 2 个按 scopeList 顺序补齐）。菜单锚右缘对齐、钳视口，外点/Esc 关闭。
- **性能第 11 项特殊规则**：system/electron 范围的值都是**同一份当前宿主窗口帧 P95**，标签固定「帧 P95」；A/B 遇两个含宿主帧的范围（system+electron）只显示一次帧值，不伪造双值；system+plugin、electron+plugin 显「帧/任务」两类区分值；总览表 10 行不含 performance，单列性能区＋插件任务 P95；系统 load average 与应用主进程事件循环分开呈现。
- **与状态条「系统状态」格并行、互不相干**（2026-11-29 用户决定，取代原先的「与旧入口互斥」）：顶栏挂在标题栏；状态条里的「系统状态」格（v356 起的旧行为，含精简主题的 chip 与它自己的 Tooltip）只听「状态条显示」里的开关（`state.show.sysmon`）。两套各自开关、各自显示，顶栏挂上时**不**抑制状态条那一格，两个都开就同时显示。设置里没有「展示位置」。`zuRcWantsSamples()/zuRcWantsDetails()` 在顶栏挂载 / Tooltip 打开时向 `sysmonWantRecalc` 表达采样与明细意愿；资源中心开着时每个可见的本地分栏都算「需要采样」，这样它的项目路径随订阅上报（否则帧里的项目卷列表为空，顶栏「存储」恒显 —）。

## §B Tooltip（`05-resmon-tooltip.js`，窗口单例；`zuRcTipShow(anchor, tab, metricId, pin)` / `zuRcTipHide` / `zuRcTipIsOpen` / `zuRcTipWants` / `zuRcTipDispose`）

- **壳与定位**：数据源为共享 store（`zuRcStoreGet` / `zuRcStoreSample` / `zuRcStoreView` / `zuRcStoreHistory` / `zuRcStoreEvents` / `zuRcStorePerf` / `zuRcStoreV1Frame`，视图模型 `zuRcStoreView` 见冻结接口 §B.4）；body 级 `.tip .zu-rc-tip` 双类（复用 .tip 基座与 no-drag 联合规则，`zu-rc-tip` 进 boot 清理串）；默认 450px、`max-width=viewport−16`、`max-height=viewport−54`；head（图标+状态点+固定+设置+关闭）→ tabs → body（垂直滚动，**禁止横向滚动**）→ foot（采样节奏/质量＋「诊断报告 →」）。定位锚右缘对齐、y=锚下+7 钳视口（顶栏是唯一锚点）；重定位挂既有对账拍，不新增监听；窄视口四列 compare 表转分组卡（`td:before content:attr(data-label)`）。
- **六 Tab**：`tab ∈ overview / system / electron / plugin / performance / diagnostics`（冻结接口 §B.7）；对应范围未启用则隐藏该详情 Tab，当前 Tab 失效回总览；`role=tablist/tab + aria-selected`。
- **区块清单**：
  - 总览＝10 行资源 × 启用范围列表（网络/磁盘 I/O 带子行；插件 CPU/内存「—/共享进程」子行；温度/电池非系统列「不适用」）＋性能区（帧 P95/长任务/保护模式 3 卡＋插件任务 P95＋包含关系注记）＋趋势。
  - 系统＝CPU/内存/项目卷 3 卡＋load/可用/Wired/Swap＋卷表（APFS 共享容器去重、角色标注）＋网络与 I/O＋设备与系统（GPU/温度/电池/进程/开机时长；温度按 `values.primaryKind` 动态显示「CPU 温度 / GPU 温度 / 温度」，未装 Fastfetch 时显示仅跳转设置的轻量引导，完整 UI 契约见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md) §11）＋趋势。项目卷卡 sub 与卷表容量列均为**十进制 GB**（1000 进制，对齐 macOS 设置与苹果标称；内存与目录扫描字节仍二进制）——采样口径仍是 statfs 容器已用，见 [statusbar-system-status.md](statusbar-system-status.md)。
  - Electron＝归一化 CPU/工作集（注可能重复共享）/应用存储 3 卡＋网络（部分）/进程 I/O/事件循环 P95/Heap·DOM/运行时长·进程数＋进程明细表（类型/PID/CPU/工作集，可排序，行数=真实进程数）＋窗口性能＋guest 边界注记＋趋势。
  - 插件＝共享进程 pill＋可归属 CPU/内存/存储 3 卡＋共享进程说明＋存储明细（库/WAL/SHM、缓存/日志、请求层网络、服务进程）＋任务耗时表（任务/次数/均值/P95/最大）＋「墙钟非 CPU」注记。
  - 性能＝观测关闭时整页 warn 替代＋帧 P95/长任务/投影提交 3 卡＋30s 帧柱状图＋P50/最长帧/滚动 P95/输入代理/DOM/补页 6 卡＋保护状态区＋帧冻结说明＋聚合趋势。
  - 诊断＝事件时间线（筛选/展开、值告警色）＋证据质量行（相关性，不自动归责）＋诊断边界说明。
- **趋势图同轴规则**：1/5/15 分钟折线单 SVG（网格 0/25/50/75/100% of max、点 title=系列·样本·值单位）；**同轴前提＝同单位同口径**（归一化 CPU 可系统+应用双系列并列；内存百分比与应用 GB 分开渲染为不同可选指标）；30s 帧柱状图逐样本按值分档（≥badMs 红、≥warnMs 黄、否则绿）；掉样画缺口不补点；无有效样本显「暂无有效样本」不画假趋势；陈旧时黄字「历史样本已过期，不代表当前状态」。
- **交互与焦点纪律**：hover 开门接 `zusage3.tipHoverMs` 门槛、关 ~260ms、进入 tooltip/菜单/顶栏保活；指标 click＝固定打开＋焦点高亮（再点同指标关闭）；pin 按钮切换；外点/Esc/实例销毁关闭，Esc 优先级 设置>菜单>tooltip；指标 hover 定向：performance→性能页，C→当前范围 Tab，A/B→总览。数据刷新保留 Tab/趋势周期与选择/诊断筛选/进程排序/展开项/滚动位置/焦点——签名幂等不重建；焦点在 tooltip 内时冻结重建，失焦后按标识归位；未打开不构建大图表。
- **状态呈现规则**：采集中 `—`；不可用 `—`＋原因（tooltip 顶部「— 不是 0」说明）；不适用显「不适用」；陈旧灰显最后有效值＋时间（foot「最后样本 Xm Ys 前」）；错误短原因＋重试入口；估算前缀 `≈`、partial 标 coverage；**有效 0 必须保留**；全部不可用综合为「未知」而非绿色正常；错误与过期不参与资源告警。

## §C 颜色与状态

- 状态色（定值＋`.zu-light` 浅色覆盖）：正常 `#40bd83`/`#087a4c`、预警 `#e5b94e`/`#916400`、危险 `#ed6666`/`#bd3538`、Electron `#82aaff`/`#315fb9`、插件 `#c0a2ed`/`#7c4ab1`、不可用 `#8b8b8b`；electron 恒蓝、plugin 恒紫与阈值无关。
- 宿主变量优先：`--color-background/foreground/border/tooltip-*` 等（真机已验证存在）；**`--color-muted-foreground` 不存在**——弱文字用 `--color-tooltip-tag-foreground` 或回退 `#a0a0a0`；`--color-accent` 偏暗只作选中底色不当文字色。字号 `calc(var(--ui-font-size,14px) − Npx)`（下限 10px）、数值 `tabular-nums`。
- 颜色不替代文本/图标（危险项另有警告三角）；无高频闪烁、无声音、无系统通知。
- 阈值与严重度：CPU 80/90、内存 85/90、磁盘可用率 15/10（含等号边界）、性能 `warnMs/badMs` 50/100ms 独立阈值、电池低量 `batteryLow`；普通预警连续 2 个**不同采样时间**确认、危险立即、恢复 1 拍（`zuRcSevOf`/`zuRcSevSmoothed`）；错误与过期不参与告警（`sev:normal`＋`cls:dim`）。
- 独立性：资源健康、界面流畅度、补丁运行态、采集状态四者独立呈现；资源正常不代表界面流畅，卡顿不代表插件原因，补丁开≠生效≠有收益。

## §D 配置 schema v2（`zusage3.sysmonCfg`；唯一事实源 `zuRcDefaultCfg` / `zuRcNormalizeCfg`；键表照冻结接口 §B.3）

总开关 `enabled` 在本对象里（默认开，见下「总开关」）。归一化：先按 V1 规则保旧键（旧值一律保留、clamp 不变），再叠加 v2（缺省即默认、非法回默认），**不重置任何旧值**。

| 键 | 取值 | 默认 | 分类 | 采集重建 |
|---|---|---|---|---|
| `schemaVersion` | 2 | 2 | — | 否（读入缺省按 v1 迁移，写回恒 2） |
| `enabled` | `true`\|`false` | `true` | 显示 | 是（总开关；2026-11-30 起默认开，2026-11-29 起取代「主开关沿用 `state.show.sysmon`」，原 `location` 键同时删除） |
| `skin` | `A`\|`B`\|`C` | `C` | 显示 | 否 |
| `format` | `auto`\|`full`\|`compact`\|`minimal` | `auto` | 显示 | 否 |
| `enabledScopes` | string[] ⊆ 三范围，≥1 | 三项全开 | 显示+采集 | 是；空回 `["system"]` |
| `activeScope` | ∈enabledScopes | `system` | 显示 | 否（不在集内回 enabledScopes[0]） |
| `compareScopes` | 2 元素、不重复、∈enabledScopes | `["system","electron"]` | 显示 | 否（<2 按序补齐，只剩一范围单值） |
| `metricOrder` | 11 项白名单 | 注册表序 | 显示 | 否（去重、剔非法、缺项补尾） |
| `metricPriority` | `{id: high\|normal\|low}` | cpu/memory/performance=high；storage/network/gpu=normal；其余 low | 显示 | 否 |
| `metrics` | 13 键 bool（含 `mem≡memory`、`disk≡storage` 同值双写） | cpu/memory/storage/network 开 | 显示意愿 | 否（顶部展示门；详情有需求才采集） |
| `autoCollapse` / `alertPriority` / `warnColors` | bool | true | 显示 | 否 |
| `thresholds.cpuWarn/cpuCrit/memWarn/memCrit/diskFreeWarn/diskFreeCrit` | int | 80/90、85/90、15/10 | 显示 | 否（关系非法 `zuRcSetCfg` 拒绝） |
| `thresholds.warnMs` / `badMs` | 1–4999 / 2–10000 | 50 / 100 | 观测 | 否（`warnMs ≥ badMs` 非法回退） |
| `thresholds.batteryLow` | 1–99 | 20 | 显示 | 否 |
| `intervalMs` / `diskIntervalMs` | int ms | V1 默认 | 资源监控 | 是 |
| `netIntervalMs` / `ioIntervalMs` | 2000–60000 | 5000 / 5000（2026-11-30 `net` 默认对齐 `cpu` 拍，下限 2000 保留；老配置显式存过的 2000 不重置） | 资源监控 | 是 |
| `dirScanIntervalMs` | 30000–600000 | 120000 | 资源监控 | 是 |
| `gpuIntervalMs` / `tempIntervalMs` / `batteryIntervalMs` | 3000–60000 / 5000–120000 / 10000–600000 | 5000 / 10000 / 30000 | 资源监控 | 是 |
| `procNetIntervalMs` | 10000–60000 | 10000 | 资源监控（应用范围的进程级网络） | 是 |
| `history` | bool | true | 资源监控 | 是（ring 缓存） |
| `projectVol` / `systemVol` | bool | true | 资源监控 | 是（磁盘目标） |
| `observe` | bool | true | 观测 | 是（observer 链） |
| `collectSec` | 1\|3\|5\|10\|30 | 5 | 观测 | 是 |
| `observations` | 16 键 bool | frame…internal/jump 开；timer/anchor 关 | 观测 | 是 |
| `protectionMode` | `observe`\|`balanced`\|`custom` | `observe` | 优化 | 是（patch 链；observe 强制 patches 全 false） |
| `patches` | 13 键 bool | 全 false | 优化 | 是 |
| `customPatchSnapshot` | 同 `patches` | 全 false | 优化 | 否（离开 custom 前存快照——调用方显式带了快照对象时以它为准；patch 变更即同步并置 custom） |
| `throttleMs` | 30–1000 | 120 | 优化 | 是 |
| `diagnostics.log` / `logBudgetMB` / `retentionDays` | bool / 20\|50\|100\|200 / 1–30 | false / 50 / 14 | 维护 | 是（日志链） |

- `cfg.rc`（随 `sysmon-sub` 发主进程，`zuRcRcBlock(cfg)`）：`{proto:2, metrics:[启用指标], scopes:（details 为真 = enabledScopes 全量；否则 = 顶栏展示范围 zuRcTopScopesFor，见总规格 §4.2 的收窄规则）, intervals:{cpu:intervalMs, disk:diskIntervalMs, dirs:dirScanIntervalMs, net:netIntervalMs, io:ioIntervalMs, gpu:gpuIntervalMs, temp:tempIntervalMs, batt:batteryIntervalMs,pnet:procNetIntervalMs}, details}`。设计包 phase0/08 曾提 `sampling.*` 秒制嵌套键，未采——以本表扁平 ms 键为准，设置页数字框按秒输入、存储换算 ms。
- **v1→v2 迁移**（读时归一）：
  1. `metrics.mem→memory`、`disk→storage`（同值双写），三项旧开关原样带走，新增指标不强开。
  2. `intervalMs/diskIntervalMs` 原名保留；阈值六键原样；format/warnColors/projectVol/systemVol 原样。
  3. 其余 v2 新键全部取默认（总开关 `enabled` 开、observe=true 只读、patches 全 false、diagnostics 全关）。
  4. 迁移在内存完成后才定向写回 `schemaVersion:2`；写失败不影响本次运行（下次再迁）。
- 旧 lagfix 配置迁移见 [perf-patches.md](perf-patches.md) §F（需用户显式授权，补丁一律导入为关）。
- 持久化定向写本键、保留未知键；storage 跨窗同步只在 JSON 相等才写 state 防回写循环；`zuRcSetCfg` 对阈值关系非法（CPU/内存 warn≥crit、磁盘 warn≤crit、性能 warnMs≥badMs）**拒绝写入**、返回 `errors`、保留原生效值。纯展示配置（「重建=否」键）不触发采集重建。

## §E 五分类设置（`05-resmon-settings.js`；`zuRcSetHtml / zuRcSetChange / zuRcSetClick / zuRcSetSync`；分区 HTML 亦经 `zuRcSettingsHtml()` 门面供 buildPanel 拼接）

- **落位**：现有 ⚙ 面板新增**一个**分区 `resmon`，分区内五个子 Tab（display/resources/observe/optimize/maintenance，当前子 Tab 存 `zusage3.resTab`，非法回 display）；事件委托经门面 `zuRcSettingsChange/Click`（转 `zuRcSetChange/Click`）、回填经 `zuRcSettingsSync(panel)`（转 `zuRcSetSync`）；不建竞争性全局弹窗、不加五个导航项。窄屏分类条降为顶部横向滑动 Tab，主内容无横向滚动。子页（报告/A-B 模板/探针/迁移预览）为分区 body 内覆盖层，不隐藏外层 nav；返回恢复 maintenance 子 Tab 与滚动，焦点回触发按钮（Escape 同）。设置即时生效、定向持久化；输入验证错误原值保留，滚动位置/焦点不丢失。
- **显示**：总开关「启用资源与性能中心」（`cfg.enabled`，关闭撤全部新增功能、保留配置；与状态条「系统状态」格的开关各自独立）、三皮肤卡＋实值预览（真实采样，无帧显 `—`+采集中尾注，不用演示数字）、显示模式、三范围开关（仅剩一范围该行禁用）、当前范围（skin=C）/融合配对（A/B 且 ≥2 范围）、自动折叠、危险优先、11 行指标排序（拖拽仅手柄行可拖＋键盘 select+上移/下移＋显示开关＋优先级下拉）、全部启用/恢复默认。
- **资源监控**：七个采样间隔数字框（秒）、项目卷/系统卷开关、历史开关、颜色告警开关、三组阈值数字对、当前能力只读行（按真实 caps：可用/部分/不可用）。
- **性能观测**：只读总开关（关闭暂停依赖实时观测的保护）、周期档位、帧阈值数字对、16 项观测开关（实验项带「实验」标签，高级项默认折叠可选；v0.4.6 新增「画面跳动与左栏」只读行，默认开）；分区副标题固定隐私承诺（不读会话正文、不改消息、不上传日志）。
- **性能优化**：三预设卡（仅观测=默认；均衡=`zuPatchBalancedSet()`，当前 ZCode 版本有已验收常规项（`zuPatchBalancedAvailable()`）时可选、否则禁用并在卡面写「当前 ZCode 版本未验收」，卡片带 `data-zu-rc-balanced="ready|unverified"`；自定义=逐项）、外部 lagfix 冲突横幅（`zuRcConflictHtml(signals)`，检测命中时显示，不改外部插件）、基础通知窗口（30–1000ms，注明不与插件消费预算串联）、9 常规＋5 实验开关（v0.4.6 新增「连续卡顿时放慢刷新 · 实验」默认关）＋ⓘ 帮助（做什么/不做什么/代价/生效状态，状态读 `zuPatchStatus()` 的 appliedState，「配置启用 ≠ 已生效 ≠ 有收益」分层）＋一键还原（zuConfirm：mode→observe、patches 全 false、快照清空）。
- **维护诊断**：当前模式/宿主与上游参考/外部 lagfix 检测三只读行（fail-closed 检测，不自动停用外部插件）、持久日志开关＋预算（20/50/100/200，!log 禁用）＋保留天数（1–30，!log 禁用）＋当前日志大小只读（未启用显「未启用」）、报告子页（`zuRcReportText()` 预览/复制/导出脱敏文本）、A/B 子页（`zuRcAbTemplateHtml()` 验收模板表，「待实测」占位不伪造）、Windows 探针子页（手动、有超时/取消；macOS/Linux 标注不适用）、迁移子页（`zuRcMigratePreviewHtml()` 预览映射表＋`zuRcMigrateApply()` 授权导入，注明不卸载外部插件）、还原宿主行为/恢复默认（均 zuConfirm；恢复默认只重置资源中心自己的 V2 配置，总开关与状态条「系统状态」格共用的 V1 键——格式、双间隔、卷开关、警告色、六个资源阈值、CPU / 内存 / 存储三个显示开关——沿用当前生效值，2026-11-30 修复：此前整份默认对象直接写入，会把总开关关掉、把状态条那一格的间隔与阈值一并打回默认，与本行文案相反；补丁快照一并清空，「一键还原新增宿主补丁」同样——两者显式带来的全关快照此前被「离开自定义即存快照」盖掉，切回自定义会恢复已清掉的补丁）、更新/反馈只读指向既有插件更新分区（不接第二个更新器）。
- **禁用依赖**：mode=observe 全禁 patches 并标「仅观测」；冲突态全禁并标「冲突暂停」；adaptive 依赖 throttle＋observe；switchGuard/hidden/quiet 依赖 throttle；quiet 另依赖 paneHold。
- **阈值非法回填**：非法候选不写入、不悄悄交换——回填原生效值＋行内红字＋输入框红边＋提示「已保留原生效值」；合法写入回填 clamp 后实际值。全部文案 `L("中文","English")`；控件写入走 `zuRcSettingsChange/Click` 委托（返回是否已处理），事件不与既有设置分支互相吞并。

## §F 守卫

- **移动远控**：`window.__zusageMobileMode===true` → 顶栏/Tooltip/菜单不挂载、观测器与补丁不启动、不发 pluginRequest，不出现第二状态条。
- **远端**：格级沿用 `!remote && !not_local` 门控；顶栏为进程级组件，任一 pane 远端不改变顶栏本身（数据是本机口径），但项目卷只采纳本地 pane 的 projectPath；远端 pane 的 Tooltip 不显示本机资源入口、不冒充远端；远端整体场景顶栏直接不挂。
- **总开关** `cfg.enabled`（设置页「启用资源与性能中心」）：关 → 顶栏、Tooltip、菜单、观测、补丁、新增采集全部撤除，`zusage3.sysmonCfg` 配置保留；全部指标关可隐藏入口但保留设置入口。它与「状态条显示」里的「系统状态」开关（`state.show.sysmon`）是**两个独立的开关**：后者只管状态条里那一格（v356 起的旧行为），两个都开就同时显示（2026-11-29 用户决定；此前资源中心借用它当主开关，并与状态条那一格互斥）。默认开（2026-11-30 用户决定，取代前一天的「默认关」）：没有配置、v1 配置或配置对象里缺 `enabled` 键都按开处理，只有显式关才关——老用户升级后顶部组件与新增采集直接出现，不需要的在设置里关掉，关过一次就一直保持关。配置在每次注入（热重注入 / 重启 / 刷新）后原样回来，在状态条「系统状态」设置卡里改任何一项也不会把总开关写丢（2026-11-29 审查修复：此前启动链与这张卡的写路径都走 V1 归一化，V2 键每次回默认）。
- **旧 loader**：`caps` 缺失或只收 V1 帧 → V2 样本显 `unavailable`（原因「需完全重启加载新采样器」），顶栏以 V1 三指标工作、其余 `—`；`inject-main.cjs` 冷变更未重启时新动作不可用，如实提示待完全重启，不假装已合并、不报错风暴。
- **生命周期**：`zuRcDispose()` 登记 `__zusageDispose`——撤顶栏/Tooltip/菜单/观测器/补丁/监听；挂载对账与重注入自清旧代 DOM（清理选择器串并入既有 boot 清理链）。

## §G 无障碍

- 指标段＝button＋`aria-label="查看X详情"`＋`title="名称 · 范围全名: 值 / …"`；图标入口 aria「资源与性能监控」；Tooltip 壳 aria 同名；tabs 用 `role=tablist/tab/aria-selected`；表格用真 `<table>`（row/header/cell 语义）；趋势 SVG `role="img"`＋aria-label（含单位）。
- 键盘：指标/入口 `tabIndex=0`、Enter/Space 开、Esc 关；Tooltip 非模态无焦点陷阱（设置确认弹框才用既有陷阱）；焦点不被数据刷新夺走（冻结重建/归位纪律）。Tooltip 重建与焦点的规则：
  - **用户动作触发的重建不受焦点约束**：点页签 / 图钉 / 时段 / 事件行、改下拉框、经 API 切页签时，焦点在 Tooltip 内也照常重建，重建后把焦点还给同一个控件（按 `data-zu-rc-*` 键归位）。鼠标点按钮会让按钮拿到焦点，连它自己触发的重建也冻住的话，页签永远切不过去（2026-11-29 用户真机手点才发现；验收脚本切页签走 API，七轮都没测到真实点击）。
  - **后台刷新**（年龄心跳、store 通知）只在焦点落在表单控件（select / input / textarea / contentEditable）上时冻结重建，免得冲掉正开着的下拉框或正在输入的内容，失焦后下一次刷新再落；焦点在按钮这类控件上时照常重建并归位，否则鼠标点过一次页签，数据就再也不刷新。
- `aria-live` 不挂顶栏（高频刷新防播报）；颜色不替代文本/图标；深浅色对比实测。

## §H 视觉验收清单

下表 01–42 逐张触发并断言（设计原图与 `designs/index.json` 已随设计实施包移除；真机脚本 `scripts/resmon_live_accept.cjs` 内置同一套场景清单）；每张在真实 Electron 复现（截图＋几何断言），深浅色与窄屏另测。

| 图 | 触发条件 | 关键断言 |
|---|---|---|
| 01 | C 默认、system、4 指标 | 头〔显示器+系统+chevron〕；CPU/内存/存储绿+2px 进度线；网络无线；28px 高圆角 8 |
| 02 | A 双层、system+electron | 图例两行；每段上下两值；双层高度、无进度线（真机 ≤32px） |
| 03 | B 单行 | 头「系统/应用」；`CPU 23% / 3.2%` 斜线分隔、单位完整 |
| 04 / 05 | C 切 electron / plugin | 值全蓝 / CPU·内存「—」存储紫网络小值；头图标随范围 |
| 06 | 点 C 头 | 范围菜单锚下 5px 右对齐、三项+当前 ✓ |
| 07 | 全 11 项、auto→minimal | 仅图标+值；无标签无进度线 |
| 08 | minimal 点 +1 | 「已折叠指标·1 项」行+「查看全部资源」 |
| 09 / 10 | 窗宽 1024 / 800 | 压缩截断不遮原生按钮；+N 出现且计数准确 |
| 11 | 极窄 | 单图标入口 26px；点击开固定总览 |
| 12 | CPU 93%/内存 92%/磁盘危/帧 186ms | 危险段图标换警告三角、值红；+N 红+三角 |
| 13 | 首次差分未建立 | 「采集中」dim；卡显 `—` 不显 0 |
| 14 | 停采超阈值 | 「数据过期」黄；全值灰；foot「最后样本 Xm Ys 前」 |
| 15 | 能力受限 | 「部分可用」黄；`—`+部分统计；有效值保留 |
| 16 | 悬停/点击顶栏 | Tooltip 右缘对齐、锚下 7px、450px |
| 17–22 | 总览/系统/Electron/插件/性能/诊断 Tab | §B 区块清单逐项存在；性能区帧单列；进程表可排序；墙钟注记 |
| 23 | 诊断筛选=浏览器 | 仅浏览器事件+guest 边界表述 |
| 24 | 主题切浅 | 全浅色、状态色用浅色系、对比达标 |
| 25 | 视口 <466px | tooltip max-width=viewport−16、四列转分组卡、无横滚 |
| 26–33 | 五分类设置各分区 | §E 控件逐项；实时预览真实数据；阈值非法红字回填；禁用依赖正确；跨窗/重启持久化 |
| 34–37 | 维护子页（报告/A-B/探针/迁移） | 覆盖层不隐外层 nav；返回恢复子 Tab 与焦点；脱敏预览；探针页平台标注 |
| 38–42 | 窄屏设置 / 浅色设置 / 远端场景 / 总开关关 / 两套并行 | 分类条横滑无横滚；浅色对比；远端不挂不冒充；关后零残留；资源中心开 + 状态条「系统状态」开 → 顶栏与状态条那一格同时存在，关掉其中一个另一个不受影响 |

| ID | 验收 |
|---|---|
| U01 | A/B/C × 三范围任意组合；C 默认；切换不重采样不清历史；单范围退化；窗口帧仅一次 |
| U02 | 四显示模式 × 1/3/4/6/11/0 指标；拖拽与键盘排序、优先级、全关/恢复；+N 计数精确、异常隐藏提示 |
| U03 | 1920/1440/1280/1024/800/宿主最小、长标题、侧栏、分屏、全屏、DPI 100–200%；不遮宿主按钮、不撑高、不横滚、不抖动 |
| U04 | 六 Tab、范围禁用、1/5/15min 趋势与单位、明细排序、诊断筛选/展开、固定、hover 跨区、Escape、键盘焦点、刷新保留滚动 |
| U05 | 五分类设置、实时预览、非法阈值回退、作用域依赖、皮肤与主题独立、跨窗/重启持久化、旧 cfg 迁移 |
| U06 | 正常/预警/危险/loading/stale/error/unavailable/notApplicable/partial/estimated/关闭/远端/外部冲突；深浅色对比、长单位、中英文、数字稳定占位 |
| U07 | 唯一顶部入口、找不到锚点安全隐藏（2026-11-29 起不再有「原位置」）、宿主 React 重挂、设置/弹窗共存、关闭入口、热更新及卸载 |
| U08 | SVG 尺寸一致、主题继承、键盘可达、语义 aria、焦点还原；不生成不必要 HTML/图表 |
| U09 | 报告预览/复制/导出脱敏、日志关闭/预算/异常清理、迁移确认、A/B、外部探针手动取消 |

无真机环境的场景如实标 `NOT_RUN`；真机交互（点击/悬停/焦点）用合成事件驱不动 hover 卡，按真机验收规则以真实指针执行。
