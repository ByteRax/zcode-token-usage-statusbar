# 任务侧栏「后台运行中」动态标识（v512；v515 位置调整，v521 去 spinner 化）

宿主任务侧栏里，任务本体已经停下（行首不再转圈），但后台还有工作在跑时，在**行首状态图标槽**显示一枚绿色呼吸圆点，表示「这个会话还会自己动起来」。2026-11-30 用户规格，2026-12-01 用户按真机截图调整位置（v515）；同日 issue #578 报告「项目列表会话项一直转圈」——v515 与宿主 loading 同槽同尺寸后，旋转环形态与宿主加载转圈无法区分，常驻后台命令（dev server）期间被误读为加载卡住，v521 改为呼吸圆点（位置不变）：

- **判定口径**：后台 Bash、子代理、工作流三类都算（宿主 `backgroundWorks` 全种类）。
- **位置**：**与宿主默认 loading 完全一致**——行首那个状态图标槽，同一列。v512 首版挂在任务标题文字左侧，用户实看后要求改到默认 loading 的位置（v515）。
- **形态**：8px 绿色实心圆点 + 呼吸脉冲（opacity 1↔0.35，1.2s；`prefers-reduced-motion` 静止）。v512–v520 曾是宿主「运行中」同款旋转环（lucide loader-circle 开口圆弧），issue #578 实证它与宿主加载转圈（同槽、同尺寸、同旋转动画）无法区分，报告者把常驻 dev server 的持续显示误读为「会话项一直转圈等待」，故废弃；改圆点后与宿主开口圆弧形态彻底区分。绿色映射宿主成功色（2026-11-30 用户指定；首版的淡灰已废）。

纯渲染端实现：`inject-main.cjs`、快照协议、Python 零改动。

## 宿主事实（ZCode 4.0.0，2026-11-30 归档源码 + 真机 CDP 实测）

- 任务项行根是 `li[data-task-item-key]`（class 含 `group/task-item`）。行根的**首子元素**是图标位容器（`relative flex size-4 shrink-0 items-center justify-center`），其**首个子元素**是宿主的状态槽 `span[aria-hidden="true"]`（`flex size-4 items-center justify-center transition-opacity`）：状态函数 `umt()` 返回 `loading`（会话阶段 `prewarming` / `running`）时槽里是一枚转圈 svg（`size-4 text-foreground-subtle`，槽自身带 `animate-spin`），返回 `error` / `unread` 时是状态点，其余为空。**后台工作在跑不触发行首转圈**。
- 状态槽的显隐由宿主控制：置顶行悬停时加 `hidden`（露出置顶按钮）、移动端活跃时加 `invisible`。槽的子元素是 React 的条件单元素（有或无）。
- 宿主自己的「活跃」判定是「运行中 **或** 有后台工作」（渲染端 `$ot()`）：这类任务因此被归进「活跃中」分组，主进程统计活跃会话数时也计入，但行内没有任何运行提示——这就是本功能要补的缺口。
- 任务对象上挂着会话活动 `__zcodeSessionActivity = { phase, lastActivityAt, hasBackgroundWork, pendingInteractions?, workflowActivity? }`（渲染端把会话活动叠进任务对象）。较早的会话可能没有这个字段（真机实测读到 `undefined`）。
- 引擎侧 `hasBackgroundWork = backgroundWorks.some(status === "running")`。`backgroundWorks` 的 kind 闭集是 `bash | subagent | workflow`。压缩工作另列为 `hasCompactWork`，不计入。
- 标题元素是 `[data-task-title-marquee-track]` 的父元素（`<p>`；标题溢出时宿主给它挂跑马灯与渐隐遮罩动画）。该属性在宿主归档里只出现在一个标题组件里；timeline 布局走同一个任务项组件，行首图标槽相同。
- 从标题元素沿 React fiber（`__reactFiber$*` 链的 `return`）上溯可到 `memoizedProps.task`（真机 11 行都是 22 层，命中对象带完整任务键集合，旧会话同样命中只是没有活动字段）。
- 分组拖拽模式的行（`group/task-row`，标题渲染为 `<span>`）没有行首图标槽，它的运行中转圈在右侧元数据区。本功能**不处理**这种行（取不到行首槽即不显示）。
- 任务对象是宿主 props，覆盖侧栏里**所有**会话，不限当前分栏——本仓库 v333 起消费的桥快照 `backgroundWorks` 只覆盖当前分栏绑定的会话，不适用于这里。

## 规则

- **点亮条件**：`task.__zcodeSessionActivity.hasBackgroundWork === true`，且 `phase` 不是 `running` / `prewarming` / `error`，且任务没有 `unreadAt`（数字）。本体在跑、行首显示错误点或未读点时，槽里已有宿主自己的指示，不叠加。
- **fail-closed**：取不到任务对象、没有活动字段、取不到行首状态槽、宿主改版换了 DOM 结构，一律不显示，不伪造。
- **任务对象的取法与已知边界**：fiber 上溯取**第一个**带字符串 `taskId` 的 `task` prop 即定论（上限 48 层，路径上没有 props 的层跳过）。离 DOM 最近的那个 `task` prop 就是本行任务对象是实测结论，不是宿主承诺；链上更近处若出现裁剪过的任务对象或别的任务对象，会漏亮或错行——属未证边界，宿主改版时复核。**不做** DOM 侧交叉核对（行根 `data-task-item-key` 是宿主内部未公开格式）。
- **挂载点与定位**：行根 = 标题元素 `closest('[data-task-item-key]')`；槽 = 行根首子元素的首个子元素，且须带 `aria-hidden="true"`。标识挂进该槽**内部末尾**，自身 `position:absolute; inset:0`、16×16，居中于图标位容器（宿主给容器 `relative`）。这样位置、尺寸、显隐都与默认 loading 同源：宿主给槽加 `hidden` / `invisible` 时标识一并隐藏；槽的 children 是 React 条件单元素，手动节点挂在末尾不进 diff，React 增删它的 svg 不碰手动节点。
- **归属记录**：标识按「标题元素 → 标识元素」的 `WeakMap` 归属（标题被宿主丢弃时记录随之回收）。对账以标题为准：有归属记录且仍挂在该标题的槽里则复用，否则新建；不属于任何在册标题的标识（宿主重挂载、被挪走、上一代残留，或 React 开始渲染自己的转圈后本功能已判不亮）按孤儿摘除。每标题至多一枚。不按「容器里第一个标题」猜归属——同一容器出现多个标题时那样会互相错位、每拍多插一枚（首版缺陷）。
- **外观**：`span.zu-tbr[data-zusage-bg-running="1"]`，内含 `span.zu-tbr-dot`（8px 实心圆点，纯 CSS，无 svg；宿主状态点同量级、呼吸动画与静态状态点区分）。颜色取 `--zu-ui-c-success`（映射宿主 `--color-success`——宿主任务行里「活跃」类标记同用成功色），回退宿主变量，再回退继承。1.2s 呼吸脉冲（opacity）；`prefers-reduced-motion: reduce` 下静止为实心点。`pointer-events: none`——点击落到任务行本身。`role="img"` 加双语 `aria-label`（后台任务运行中 / Background tasks running）。issue #578 前这里是图标工厂产出的宿主同款 loader-circle 旋转环（16px、1s 线性旋转），因与宿主加载转圈同槽同形无法区分而废弃，图标注册表的 `loaderCircle` 一并摘除。
- **对账节奏**：启动首拍 + `setTimeout` 自续约的 1200ms 周期拍（结算即清句柄并 `unref`；窗口隐藏时只续约不干活，规则 21 同款门控；切回可见后最迟一个周期内自然对齐）。周期拍不可省：后台工作结束时侧栏 DOM 可以完全不变（不分组或仍在原分组时），只靠 DOM 观察会让标识卡住。成本真机实测 0.024ms/拍（4732 个 DOM 节点、11 行）。三个取舍都是全量回归逼出来的：
  1. 用自续约而不是 `createVisibleInterval`：同区段新分片的周期工作按规则走自续约，且不改动既有「桌面区间定时器预算」守护断言（`overlay-lifecycle` 只登记多一条 timeout）。
  2. **不登记 `onVisibilityResume` 补拍**：补拍登记表是四个模块级单槽的防惊群预算，`tests/overlay-visibility-throttle.test.cjs` 守护「登记表只有四个模块级单槽」。本对账不需要即时补拍。
  3. 间隔取 1200ms 而非 1000ms：心跳慢档是 1000ms，`tests/overlay-message-observer.test.cjs` 按毫秒值认领「待触发的心跳定时器恰一个」，同值会被数进去。
- **不做的事**：不加设置开关、不加 tooltip、不改宿主分组；移动远控模式（`__zusageMobileMode`）没有宿主侧栏，整链不启动。**置顶行**上行首状态槽被宿主隐藏（那一格让给置顶按钮），标识随之一并不可见——与宿主默认 loading 在置顶行的行为一致；置顶任务因此看不到后台提示，属需求的固有边界，是否另找位置由产品决定。

## 所有者、回收与热更

- 渲染端唯一新增分片：`src/overlay/05-task-background-running.js`（进程级，外层闭包，不进 `spawnInstance`——侧栏是文档级对象，与 pane 实例无关）。
- **顶层零副作用**（与 `00-ui-a` 同纪律）：分片只声明常量与函数；启动由 12 分片 `spawnInstance` 末尾显式调用 `zuTbrBoot()`（每个实例创建一次，全部步骤幂等）。原因：测试把「03 分片 `inSettingsView` 到实例闭包之前」切成一个具名切片在精简沙箱里求值，本分片落在其中——顶层若有启动调用，会在没有 `mobileMode` / `stale` 等符号的沙箱里抛错并多挂一个定时器。
- 依赖登记三处（v521 起；v512–v520 的第四处图标注册表 `ZU_ICONS.loaderCircle` 已随形态退役摘除，接线测试有负断言）：Token 根清单 `ZU_UI_ROOTS` 加 `.zu-tbr`（挂在宿主 DOM 的增强元素按设计系统规格登记，否则读不到 `--zu-ui-*`）；12 分片 `spawnInstance` 末尾的启动调用；03 分片 `disposeOverlay` 清理链加 `zuTbrDispose()`（typeof 守卫，切片沙箱兼容）。
- **代际归属**：标识节点与样式表节点都记着创建它的代际号（`data-zusage-tbr-gen` = 00 分片的 `MY_GEN`）。新代启动遇到上一代残留的标识按孤儿摘除、残留的样式表换出自己的（每文档每代一份，与 Token 样式表同纪律）；`zuTbrDispose` 只摘本代创建的标识与样式表——热重载时旧代清理若晚于新代启动，不会摘掉新代正在用的节点。
- **回收**：`zuTbrDispose` = 停周期拍 + 摘除本代标识 + 摘除本代样式表。旧代的自续约链下个 tick 经 `stale()` 自行终止。
- 诊断：对账抛错计 `FATAL.tbrErr`，不弹错误 UI。

## 验收场景

1. 本体已停 + `hasBackgroundWork: true`：行首状态槽里出现绿色呼吸圆点（槽 16px 内居中，8px 点），位置与默认 loading 相同、形态可区分；标题前面不插任何节点，标题宽度不变。
2. 本体运行中 / 预热中、行首显示错误点（`phase: error`）或未读点（有 `unreadAt`）：不叠加，无论 `hasBackgroundWork` 真假。
3. `hasBackgroundWork: false`、没有活动字段、取不到任务对象、带活动字段但不是任务对象：无标识；由真变假后一个对账周期内摘除。
4. 宿主开始往槽里渲染自己的转圈（本体开始运行）而本功能尚未对账：宿主的 svg 追加在标识之后，标识仍在槽内、不被挤走（两者短暂重叠）；下一次对账摘除标识。
5. 取不到行首状态槽（行根没有 `data-task-item-key`、首子元素不是图标位容器、槽不带 `aria-hidden`）：不显示。
6. 多行各自独立，按各自任务状态显示；未变化的行不重建节点。
7. 宿主重挂载标题（旧标识成孤儿）：摘除，并在新标题的槽内重建恰一枚。
8. 标识被宿主挪到别处：原标题的槽内重建，被挪走的按孤儿摘除。
9. 对账快照里的标题已脱离文档：跳过，不抛错、不计错。
10. 上溯路径上有一层 fiber 没有 props 时跳过它继续上溯。
11. 属性测试：固定种子的随机扰动（宿主往槽里塞 svg / 重挂载 / 挪走 / 翻转 / 增删行）300 步下，不变量恒成立（每个在册标题「应亮 ⇔ 它的槽里恰有一枚标识」、标识总数等于应亮标题数、每枚标识都挂在本行槽里）；其中不做任何扰动的一拍不重建节点。夹具的 fiber 键后缀逐个不同。
12. 代际归属：新代启动遇到上一代残留的标识与样式表一律换出自己的；晚到的旧代 dispose 不动新代的。
13. 仅求值分片（切片沙箱）不产生定时器与 DOM；`zuTbrBoot` 重复调用不重复排定时器。
14. dispose：周期拍停、本代标识与样式表清空；换代后旧链自行终止。
15. 移动远控模式：不启动周期拍、不注入。
16. `prefers-reduced-motion`：呼吸动画停，静止为实心点。
17. 不占补拍登记表；对账间隔不与心跳慢档同值。
18. 真机：真实侧栏里标识与默认 loading 同列（置顶行、timeline 布局同理），形态与宿主加载转圈可区分（issue #578），点击行仍打开任务；深浅主题下都可辨认。
