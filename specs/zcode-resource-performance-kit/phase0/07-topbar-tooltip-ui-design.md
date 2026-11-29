# 07 · 顶部资源组件与六 Tab Tooltip 实现设计

依据：`specs/zcode-resource-performance-kit/demo/index.html` 全文精读、`designs/01–25.png` 逐张核对、`plans/01-product-ui-spec.md` 全文、`plans/02-architecture-metrics.md` §4；目标底座：`.zcode/rules/overlay-ui.md` §1–§4 与 `src/overlay/` 既有范式（00/01/07/11/12 分片实测行号）。真机 CDP（127.0.0.1:9229，只读）已核实宿主 CSS 变量（见 §3 表）。

## 1. Demo 行为实现规格（顶部/菜单/折叠）

### 1.1 外容器与段样式（demo `.monitor*` CSS）

- 外容器 `.monitor`：flex、`gap:0`、`border:1px solid var(--line2)`、`border-radius:8px`、`height:28px`、`padding:2px 4px`、`background:var(--bg)`（与宿主顶栏同底色）、`white-space:nowrap`、`max-width:100%`。皮肤 A `height:34px`；icon-only 档 `height:26px;padding:2px 5px`，图标放大到 15px。单行 22–28px / 双层 28–34px（plans/01）。
- 范围头 `.monitor-scope`：flex `gap:4px`、`padding:3px 5px`、`font-size:10px`，图标 12px。图例 `.scope-legend`：`font-size:9px;padding:0 5px;line-height:1.25`。
- 指标段 `.metric`：button、flex `gap:4px`、`padding:2px 6px`、`font-size:11px`、`border-radius:4px`；相邻段（`.metric+.metric`、`.monitor-scope+.metric`）`border-left:1px solid var(--line2)` 且圆角归零。段内：图标 13px（muted）、数值 `.value` 11px/600/`tabular-nums`/nowrap、标签 `.label` 10px muted。栈 `.metric-stack` 纵排 `gap:1px;line-height:1.2`。
- 进度线 `.mini-track`：`height:2px;background:var(--line)`、圆角 2px、`max-width:90px`，内条 `currentColor`。仅「值为百分比 + full 档 + system 范围」渲染（demo `metricHTML`：`pct!==null && den==='full'`，pct 取自 system 范围且值串含 `%`）。
- `+N` 徽标 `.overflow`：`font-size:10px;background:var(--sub)`、圆角 4px、`padding:2px 5px;margin:0 2px`；任一被折叠项危险→红色+警告三角图标，否则 `+N` 纯文本。
- 密度 CSS：`density-compact/minimal` 隐藏 `.label` 与 `.mini-track`；compact 段 padding 收为 `2px 4px`，minimal 收为 `2px 3px`；minimal 再隐藏 C 皮肤 `scope-text`、图例字号降 8px。

### 1.2 三种皮肤（`metricHTML`/`monitorHTML`）

- **C（默认，单范围）**：头部=`monitor-scope` 按钮〔范围图标 + 全名（系统/应用/插件）+ 下拉箭头〕，aria「切换监控范围」；后接单范围指标段。选择持久化；切范围不重采样不清历史。
- **A（双层）**：头部=`scope-legend` 按钮两行 div：上行范围 1 名、下行范围 2 名（应用=蓝、插件=紫），title「选择对比范围」；指标段=`metric-stack`：第 1 行 `label+值(a)`，第 2 行值(b)。上层百分比进度线仅在「高度允许」时（demo 为保 34px 未画）；b 是绝对量时不得伪造百分比线。
- **B（单行）**：头部=`scope-legend` 单行 `系统/应用`；指标段=`label 值(a) / 值(b)`，斜线是 dim 分隔不是除法，必须保留单位。
- A/B 只有一个启用范围时，头部退化为 `monitor-scope` 图标+名（无箭头），指标退化为单值形态。
- 危险项：指标图标替换为警告三角（`danger(m)`=任一激活范围红色），值色不变。

### 1.3 范围菜单与配对规则（`showMenu('scope')`/`normalize`）

- C：标题「监控范围」，行为〔图标 + 全名（整机系统/ZCode Electron/插件自身）+ 当前项 ✓〕，点选写 `active` 并关闭。
- A/B 且范围>1：标题「对比范围」，行为两两组合（i<j）：`图标 A名 + B名`，当前 `pair` 完全匹配显示 ✓。
- 配对规则：`pair` 去重、过滤到已启用范围；不足 2 个时从启用范围顺序补齐（不允许相同）；只剩一个范围则单值展示。范围顺序恒按 scopeList（system/electron/plugin）。

### 1.4 显示模式与可用宽度（`renderMonitor`）

- 模式：`auto` 依次尝试 `full → compact → minimal`；显式指定则只试该档。判定=`fit(d)`：渲染后量 `target.firstElementChild.getBoundingClientRect().width <= avail+1`。
- 可用宽度（header 位置）：`min(620, max(27, 顶栏宽 − 原生操作组实测宽 − 顶栏预留 − 28))`；demo 的预留 240/<1120:115/<720:74 及 `innerWidth<=480` 再钳 125/30 均为**演示值**，生产按 plans/01 §响应式 1：取宿主顶栏实际容器宽 − 标题最小安全宽 − 原生操作组实测宽 − 边距，不能只用 `innerWidth`。legacy（旧状态栏）位置：`min(310, 顶栏宽×0.36)`。
- 禁止覆盖原生按钮；放不下先降档再折叠再图标，最后隐藏入口。

### 1.5 自动折叠算法（demo 原文语义）

```
drop = [...order].sort((a,b) =>
  rank(a) - rank(b) || order.indexOf(b) - order.indexOf(a))
rank(x) = (alertFirst && danger(x) ? 10 : 0) + {high:3, normal:2, low:1}[priority[x.id]]
```
- 逐个从 `shown` 摘除 rank 最低者（危险提级 +10 只影响保留，不改用户排序），每摘一个重算 `hidden` 并重测 `fit`；`shown.length && fit` 即停。
- 同级右先折：tie-break `order.indexOf(b)-order.indexOf(a)` 使 index 大者排前（先折）。
- 全部放不下：`shown=[]`、icon-only 入口（活动图标按钮，任一指标危险→警告图标+红色调），点击 `toggleTip` 直接开固定总览。
- 连图标也不安全（avail 极小）：不渲染、安全隐藏（demo 用 `min 27/30` 下限兜底，生产在设置可见原因）。
- N（+N 计数）= 当前范围适用、已启用但被折叠的注册项；网络上下行按一个指标计。0 不显示。
- `autoCollapse=false`：不逐项折叠，空间不足仍强制降级（极简/图标）并提示；窗口恢复后按用户序恢复。

### 1.6 +N 菜单（`showMenu('more')`）

- 标题「已折叠指标 · N 项」；每行〔指标图标 + 完整名 + 值（多范围 `/` 连接，色按第一范围 `cls`）〕；危险折叠项行首警告图标；点击打开 tooltip 并聚焦该指标（performance → 性能页）；末行「查看全部资源」→ 总览（固定打开）。
- 菜单定位：锚右缘对齐、`left=max(8, min(innerWidth−w−8, r.right−w))`；header 位置锚下方 `r.bottom+5`，legacy 在上方。外点/Esc 关闭。

### 1.7 第 11 项性能指标（performance）特殊规则

- 系统/Electron 范围的值都是**当前宿主窗口帧 P95**（同一数据），标签固定「帧 P95」，不随范围改名；插件范围=可归属任务墙钟 P95，标签「任务」。
- A/B 两个范围都含宿主帧（system/electron 组合）时只显示一次帧值（`windowSingle` 分支，单值形态）；system+插件、electron+插件可显示「帧/任务」两类区分值。
- 总览表 10 行不含 performance；单列「性能 · 当前宿主窗口（不按范围重复）」区 + 插件任务 P95 一行。系统的 load average 与应用主进程事件循环分开（分别在系统/Electron Tab）。

## 2. Tooltip 实现规格

### 2.1 壳与定位

- `width:450px`、`max-width:calc(100vw - 16px)`、`max-height:calc(100vh - 54px)`；flex column：head（flex:none，底边线）→ tabs（flex:none，可换行）→ body（`overflow:auto;min-height:0`，thin scrollbar）→ foot（flex:none，顶边线）。禁止横向滚动；窄视口四列 compare 表转分组卡（demo `.micro` 样式：tbody 变 grid、每行一卡、`td:before content:attr(data-label)`）。
- 定位：锚=顶栏组件外容器；x 右缘对齐锚右缘并钳 `8 ≤ x ≤ innerWidth−w−8`；y=锚下 `r.bottom+7` 钳 `innerHeight−40`（legacy 位置翻转到上方 `r.top−h−7` 钳 8）。窗口 resize 后重定位（复用既有对账拍，不新增监听）。

### 2.2 标题 / Tabs / 底部

- head：活动图标 + 「资源与性能监控」 + 状态点+状态词（右对齐：实时=绿、数据过期/部分可用/冲突暂停=黄、采集中/观测暂停=dim）+ 固定 pin（固定时蓝色）+ ⚙ 设置 + ✕ 关闭。
- tabs：`[总览, 系统, Electron, 插件, 性能, 诊断]`；系统/Electron/插件 Tab 在对应范围未启用时**隐藏**；当前 Tab 不在列表时回退总览。`role=tablist/tab + aria-selected`。
- foot：左侧「本地 · 5s / 60s」（采样节奏，陈旧时改「最后样本 Xm Ys 前」）· 数据质量标记；右侧「诊断报告 →」按钮。

### 2.3 交互

- hover 120ms 开（`pointerover` 命中 `.metric`，非固定/无菜单/设置未开）、离开 260ms 关；鼠标进入 tooltip/菜单/顶栏保活（清 closeTimer）；点击指标=固定打开（pin=true，焦点指标 highlight），已固定+同指标再点=关闭；pin 按钮切换；外点（目标不在 `#popup,#menu,.monitor` 内）/Esc/实例销毁关闭；Esc 优先级：设置 > 菜单 > tooltip。
- 指标 hover 打开的 Tab：performance 指标→性能页；否则 C 皮肤→当前 active 范围 Tab，A/B→总览（`getDefaultTab`）；焦点指标行 `tr.highlight`。
- 数据刷新保留：当前 Tab、趋势周期（1/5/15min）、趋势指标选择、诊断筛选、进程排序、事件展开项、滚动位置（`renderPopup` 保存/恢复 `.popup-body.scrollTop`，Tab 切换才 reset）、焦点。签名幂等（数据未变不重建 DOM）。
- 未打开时不构建大图表（openPopup 才 renderPopup）。

### 2.4 六 Tab 区块清单（对照 demo overview/systemTab/electronTab/pluginTab/perfTab/diagTab）

- **总览**：头行「本机资源 · N 个范围」+ 状态 tag；compare 表（10 行资源 × 启用范围列，图标+名左、值右对齐，网络/磁盘 I/O 带 ↑↓ 子行，插件 CPU/内存显「—/共享进程」子行，温度/电池非系统列「不适用」）；「性能 · 当前宿主窗口（不按范围重复）」区：帧间隔 P95 / 长任务 / 保护模式 3 卡 + 插件任务 P95 kv + 「系统包含应用资源；应用可能包含插件资源。三者不可直接相加。」注记；历史趋势块。
- **系统**：CPU/内存/项目卷 3 卡（含 mini-track、副标题 8 逻辑核心、8.6/16 GB、312/512 GB）；CPU 与内存 kv（load 1/5/15m、可用内存·Wired·Swap）；磁盘容量表（卷/总量/已用/可用，APFS 共享容器去重、系统卷「共享容器」）；网络与磁盘 I/O kv（下载/上传、本次累计收/发、磁盘读/写）；设备与系统 kv（GPU/显存、CPU 温度、电池+充放电、进程/开机时长）；趋势块。
- **Electron**：归一化 CPU/进程工作集（副注「可能重复共享内存」）/应用存储 3 卡（蓝）；网络（部分）/进程 I/O/运行时长·关联进程/主进程事件循环 P95/Renderer JS Heap·DOM 节点 kv；进程明细表〔类型/PID/CPU/工作集〕+ 排序选择（按 CPU/内存/类型）+ 省略注记（真实列表、不误列外部进程）；窗口性能 kv（帧 P95 · 投影提交）+ guest 边界 info；趋势块。
- **插件**：头部〔puzzle + 插件名 + 「共享进程」pill〕；可归属 CPU —/独立内存 —/插件存储 3 卡；共享进程 info（「无法准确拆分的 CPU 和内存显示 —，不将整个宿主资源归为插件」）；存储明细 kv（SQLite/WAL/SHM、缓存/日志、请求层网络、服务进程/运行时长）；插件自身任务耗时表〔任务/次数/均值/P95/最大〕；历史缓存/活跃采集组、IPC 推送 P95/UI 更新 P95 kv；「插桩是任务墙钟耗时，非 CPU 时间」注记。
- **性能**：观测或帧采集关闭→warn info 整页替代；帧间隔 P95/长任务（≥50ms·本周期）/投影提交（负载，不是帧率）3 卡；帧间隔趋势 30s 柱状图（最近 30 秒）；帧 P50/最近最长帧/滚动帧 P95（滚动后 200ms）/输入响应代理（按键至下一 rAF）/DOM 节点/补页耗时 6 卡；「性能保护状态」区（tag 当前模式 + 插件自身预算/宿主通知合并/当前保护 kv）；帧冻结说明 info；帧 P95 聚合趋势（1/5/15min 折线）。
- **诊断**：「性能事件时间线」+ 场景筛选（全部场景 + 各事件类型）；窗口/匿名会话/本地样本注记；事件行〔图标+名称+时间·W1 + 值（告警级黄色）+ 展开 chevron〕，展开显详情（归因描述 + 「证据质量：相关性/示例 · 不能自动归责」）；「诊断边界」info（排除窗口、P95 口径、实验项默认关）。

### 2.5 趋势图（`chartSpec`/`trend`/`trendBlock`）

- 1/5/15 分钟折线：单 SVG（viewBox 430×114），4 条虚线网格（0/25%/50%/75%/100% of max）、左轴刻度、X 轴「N分钟前/现在」；`polyline stroke-width:1.8` + 数据点圆（r1.8，hover r4），点 `<title>`=「系列 · 样本 N · 值 单位」；同轴前提=同单位同口径（归一化 CPU 可系统+应用双系列并列；内存百分比与应用 GB 分开渲染为不同可选指标）。系列色：系统=绿、应用=蓝；图例「● 名称 · 单位」。
- 30s 帧柱状图：逐样本 rect，颜色按值分档（≥100ms 红、≥50ms 黄、否则绿），柱 `<title>`=样本值 ms；加载中/平台不支持（gpu/temperature 非 system）→「暂无有效样本」info，不画虚假趋势。
- 陈旧：图下方黄字「历史样本已过期，不代表当前状态」。
- 无障碍：SVG `role="img" aria-label="示例趋势，单位 X"`。

## 3. 状态与颜色规则

- 状态呈现（demo `v()`/`cls()`/`renderPopup`）：采集中 `—`（不伪造示例值）；不可用 `—`+原因（tooltip 顶部 warn info「…— 不是 0」+ 单元格 subv「部分统计/共享进程」）；不适用显「不适用」（温度/电池非系统范围）；陈旧=全值灰显（`.dim`）最后有效值+头部「数据过期」+foot「最后样本 Xm Ys 前」；错误=短原因+重试入口（demo 未展开，生产补重试按钮）；估算值前缀 `≈`；有效 0 必须保留（0 不是 —）；全部不可用显「未知」而非绿色正常。错误与过期不参与资源告警。
- 阈值色（`warnColors` 开时）：系统 CPU warn80/crit90、内存 85/90、磁盘可用率 warn15/crit10；性能帧 warn50/bad100ms 单独阈值；electron 恒蓝、plugin 恒紫（与阈值无关）；`warnColors` 关→仅 electron 蓝/plugin 紫、system 无色。严重度平滑沿用 `sysSeveritySmoothed`（预警 2 拍、危险立即、恢复 1 拍，00 分片已有）与 `sysMetricStale` 口径（§6）。
- 深浅色变量（真机 CDP 已验证存在）：`--color-background`(#161616)、`--color-foreground`(oklch 97%)、`--color-tooltip-foreground`(#f8f8f8)、`--color-tooltip-tag-foreground`(#adadad)、`--color-popover-border`/`--color-border`(#ffffff1a)、`--color-accent`(#001d3d，偏暗——只作选中底色，勿当文字色)、`--ui-font-size`(14px)、`--font-sans`、`--font-mono`。**`--color-muted-foreground` 不存在**（CDP 实测 null）——弱文字用 `--color-tooltip-tag-foreground` 或回退 `#a0a0a0`。状态色沿用插件既有定值+`.zu-light` 覆盖模式：正常 `#40bd83`/浅 `#087a4c`、预警 `#e5b94e`/`#916400`、危险 `#ed6666`/`#bd3538`、Electron `#82aaff`/`#315fb9`、插件 `#c0a2ed`/`#7c4ab1`、不可用 `#8b8b8b`。颜色不替代文本/图标（危险项另有警告三角图标）。
- 字体：`font-size:calc(var(--ui-font-size,14px) - Npx)`（数值 11px≈−3、标签 10px≈−4，下限 10px）、`font-family:var(--font-sans, system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif)`、数值 `font-variant-numeric:tabular-nums`（既有 v318 契约同款）。无毛玻璃/渐变/发光/常驻动画。

## 4. 目标分片布局与生命周期

### 4.1 分片与符号

- 新增两个**进程级**分片（外层 IIFE 内、`spawnInstance` 之前，字典序在 `06-instance-dom-and-styles.js` 之前、`05-status-rotator-runtime.js` 之前/后均可但须避开 `05-project-open-folder.js` 冲突）：
  - `05-resmon-topbar.js`：顶栏组件（指标注册消费、皮肤渲染、密度/折叠、范围菜单、+N 菜单、锚点对账）。
  - `05-resmon-tooltip.js`：六 Tab tooltip 与趋势图（壳、Tab 状态机、渲染器、图表构建）。
- 字典序验证：`05-project-open-folder.js` < `05-resmon-*.js` < `05-status-rotator-runtime.js` < `06-…`，`scripts/build_overlay.py` 按文件名拼接，无需改构建脚本。
- **进程级单例的理由**：一个窗口只有一条标题栏，顶栏组件一窗只挂一次；既有实例（`spawnInstance`）是每 SessionPane 一份（多分栏/辅助对话各一条状态条），顶栏不应随 pane 增减重挂。项目卷归属等 pane 相关输入经既有 `sysmonWantRecalc` 的 projectPaths 聚合（00:658）间接取得，顶栏自身不绑 pane。
- 符号前缀 `zuRc*`（`zuRcOnFrame`/`zuRcDispose`/`zuRcMounted`/`zuRcTick`/`zuRcOpenTip`…）；类名前缀 `zu-rc-`（`zu-rc-root`/`zu-rc-metric`/`zu-rc-tip`/`zu-rc-menu`）；设置持久化沿用 `zusage3.*` LS 键（plans/02 §5 的 `zusage3.sysmonCfg` schemaVersion:2 扩展）。

### 4.2 DOM 与样式注入、清理链

- `<style>` 随根元素注入（顶栏根内 `<style>` 一份 + tooltip 壳内一份，同 `.tip` 家族惯例），不挂 document.head 独立表——随根元素整体摘除。
- 热重载清理：把 `,.zu-rc-root,.zu-rc-tip,.zu-rc-menu` 追加进 00 分片 boot 旧代清理选择器（`src/overlay/00-boot-state-i18n.js:73` 的 `querySelectorAll` 串，与 `.zusage-sysmon-tip` 同列）——重注入即自清旧代 DOM。
- 生命周期：`zuRcDispose()` 登记 `window.__zusageDispose`（12 分片 dispose 尾部调用，见 §5）；负责摘根、清 MutationObserver、清 hover 排程、关 tooltip/菜单。`stale()`（00:52）守卫异步回调。

### 4.3 `-webkit-app-region:no-drag` 与测试断言

- 三个根都要 no-drag：顶栏组件本体（宿主 48px `[app-region:drag]` 标题栏覆盖顶栏，交互段必须从拖拽区减掉）、tooltip 壳、两个菜单（范围菜单/+N 菜单；可共用 `.zu-rc-menu` 一类）。
- `tests/overlay-settings.test.cjs:2528–2532` 断言样式串 `'.zusage-panel,.zu-more-panel,.tip,.zu-mp-ov,.zu-compact-dlg,.zu-rot-pk-dlg{-webkit-app-region:no-drag}'` 与类名挂载点双断言——把 `.zu-rc-root,.zu-rc-tip,.zu-rc-menu` 并入该规则串（或在源码另起同款规则并同步扩展断言）；若顶栏根复用 `tip` 基类可自动命中，但顶栏是 flow 内嵌元素、应独立成串。新增类名须在测试里加挂载点断言（规则 §2 v254 条目）。

### 4.4 顶栏锚点对账

- 双触发：文档级 `MutationObserver`（rAF 去抖，React 提交后补挂）+ 既有 `heavy()` 600ms 对账拍（12:346/1227），与额度 chip/git chip 同款；对账逻辑：找唯一可信锚（宿主顶栏容器 + 原生操作组节点），`if (root !== anchor.lastMountedParent) re-append`；一窗一次守卫=`document` 内 `.zu-rc-root` 存在性检查 + 元素身份缓存（复用 11:1936「复用遗留节点避免双 chip」模式）。
- 找不到唯一锚：回退 legacy sysmon 位置（工具行 chip 位，11:1917 `syncSysmonChip` 同链）或安全隐藏，并在 ⚙ 设置页可见原因（`FATAL.rc={anchor:"none"}` 进 diag，`__zusageDiag` 家族）。
- 不新增 scroll/resize 监听：重定位/密度重算全部挂在 MutationObserver、heavy 与 §4.5 的既有 250ms 拍上（规则 §4 监听预算）。

### 4.5 响应式（复用规则 19 / 窄宽状态机）

- 复用 12 分片既有 250ms 节流窄宽检查块（12:1060 `narrowCheckAt`）与 FOLD_HYS=24px 双向迟滞（12:638）语义：顶栏密度/折叠评估只在「视口变化保持期、面板打开、内容脏标或 250ms 到点」执行；进入降档 ov>1、回升需富余 ≥24px，防抖动。
- 「禁止每帧全局测量」保证：`track()` 逐帧路径不碰顶栏；顶栏测量只在上述门控拍内做候选宽实测（`fit()` 的 getBoundingClientRect 属门控拍内一次性动作，不进 rAF 帧循环）；数据刷新走 `zuRcOnFrame` 原地写字符串（签名幂等），不触发几何重测。

### 4.6 Tooltip 复用范式（01 分片独立 body 级浮层）

- 壳：`.tip .zu-rc-tip` 双类挂 body（`tip` 基类自动命中 no-drag 联合规则与既有 .tip 样式基座；`zu-rc-tip` 进 00:73 清理串与 dispose 链，参照 `zusage-quota-tip` 01:268 与 `.zusage-sysmon-tip` 00:73）。
- 悬停开：复用 01 分片 `zuChipHoverArm/zuChipHoverDisarm`（01:1068/1082，模块级单槽、key=元素本体、`zusage3.tipHoverMs` 门槛、isConnected 守卫）——顶栏指标段/图标入口 mouseenter 包门、mouseleave 补 disarm；焦点（键盘 focusin）即时开不进门。demo 的 120/260ms 是产品目标值，生产接 `zusage3.tipHoverMs`（默认 500ms 档，⚙ 可调）+ 关闭延时 260ms 自留。
- 点击激活：指标 click=固定打开（本项目 v249 `zusage3.tipClick` 链管条面格；顶栏是新增交互面，建议固定走「hover 开 + click 固定」双模式，不并入 tipClick 单一开关，避免与条面格行为互相牵动——列为待集成者决策点）。
- Escape/外点关闭：文档级 pointerdown（capture）+ keydown，均 `stale()` 自卫；签名幂等 `__zuTipSig`（00/01 家族惯例）保滚动；数据真变→保留 scrollTop 一次性重建；焦点保留：重建前记录 `document.activeElement`，重建后若焦点原在 tip 内则按 `data-i`/id 归位（速度卡 07 分片「焦点在柱内冻结重建」同款纪律——焦点在 tooltip 内时冻结重建，失焦后恢复）。
- 深浅色：全 `--color-*` 变量 + 回退（§3 表）；浅色判定复用 `bar.classList.contains("zu-light")` 同步（11:1976 `syncCtxLite` 先例）。

### 4.7 无障碍

- 指标段=button + `aria-label="查看X详情"` + `title="名称 · 范围全名: 值 / …"`（demo 原文）；图标入口 aria-label「资源与性能监控」；菜单行 button + `aria-label`；tooltip 壳 `aria-label="资源与性能监控"`、tabs 用 `role=tablist/tab/aria-selected`、表格用真 `<table>`（复用 `.zu-pj-table` 语义）；键盘：指标/入口 `tabIndex=0`、Enter/Space 开、Esc 关、Tab 顺序不进 tooltip 内部循环（tooltip 非模态，无焦点陷阱；仅设置弹窗需要陷阱——复用既有面板）。
- 焦点不被数据刷新夺走：§4.6 的焦点冻结/归位规则；aria-live 不挂顶栏（高频刷新防播报，参照 `aria-label` 取展示视图的既有做法）。

## 5. 需要集成者添加的钩子清单（file:line，均一行）

| # | 位置 | 钩子 |
|---|---|---|
| 1 | `src/overlay/00-boot-state-i18n.js:73`（boot 清理选择器串） | 在 `.zusage-sysmon-tip` 后追加 `,` 根串（拆行插入，勿改原行其他部分——渲染测试按整行打补丁，规则 §1） |
| 2 | `src/overlay/00-boot-state-i18n.js:1140`（`window.__zusageSysmon` 内 instances 循环之后） | `try { if (typeof zuRcOnFrame === "function") zuRcOnFrame(frame); } catch (eRC) { FATAL.rcFrameErr = String(eRC); }` |
| 3 | `src/overlay/00-boot-state-i18n.js:671`（`sysmonWantRecalc` 聚合完实例后、`cfg` 定稿前） | `if (typeof zuRcWantsSamples === "function" && zuRcWantsSamples()) { want = true; details = details || zuRcWantsDetails(); }`（顶栏在挂载/tooltip 打开时表达采样意愿，projectPaths 仍由实例链聚合） |
| 4 | `src/overlay/12-instance-mount-and-boot.js:1302`（dispose 内 `sysmonWantRecalc()` 调用旁） | `if (typeof zuRcDispose === "function") zuRcDispose();` |
| 5 | `src/overlay/12-instance-mount-and-boot.js:1227`（`heavyTimer` 的 `heavy()` 体末，346 起） | `if (typeof zuRcTick === "function") zuRcTick();`（内部自带 250ms 节流 + 24px 迟滞 + anchor 对账，heavy 只是节拍源） |
| 6 | `src/overlay/07-instance-render-and-tips.js:1058`（`sysmonApplyFace` 首行） | `if (typeof zuRcMounted === "function" && zuRcMounted()) { try { if (typeof syncSysmonChip === "function") syncSysmonChip(); } catch (e) {} return; }`——顶部挂载成功时旧底部 sysmon 格不再重复显示（格清空/隐藏由 zuRcMounted 分支统一处理；精简 chip 11:1917 是否保留属产品决策，建议一并门控） |
| 7 | `src/overlay/12-instance-mount-and-boot.js:1096`（窄宽探针给 sysmon 格填 full 面处） | 同 #6 门控：`if (!(typeof zuRcMounted === "function" && zuRcMounted())) { probeSys.innerHTML = … }`（顶部已挂时探针不再为底部格占宽） |
| 8 | `tests/overlay-settings.test.cjs:2531`（no-drag 规则串断言） | 规则串扩入 `.zu-rc-root,.zu-rc-tip,.zu-rc-menu` 并加类名挂载点断言 |

注意：#2/#3/#4/#5 全部 `typeof` 守卫——分片可能被单独切片进 VM 测试（00 分片 `L`/`sysmonFaceHtml` 等在切片夹具中独立运行，zuRc* 不存在时必须零开销直通）。#1 拆行遵守「渲染测试按源码整行打补丁」红线（overlay-ui §1 第 17 条），在目标行**另起新语句**而非改写原行。

## 6. 数据契约依赖

顶部组件与 tooltip 从共享 store 读取的最小字段集（plans/02 §4 V2 sample 为准）：

- 顶栏逐指标：`samples[]` 的 `{metricId, scope, state, quality, sampledAt, sampleIntervalMs, unit, value | values}`；渲染端派生：`state=loading`→`—`；`state=unavailable`→`—`+`reason`（tooltip 展示）；`notApplicable`→「不适用」；`ok` 且 quality=`estimated`→前缀 `≈`、`partial`→tooltip 标注 coverage；`stale/disabled/paused` 为**渲染端派生态**不进帧。
- 陈旧判定沿用 00 分片口径（`sysMetricStale`，00:328）：`now − sampledAt > max(3 × 该指标采样周期, 20000)`；整帧级 `sysIsStale`（00:323）同式。帧缺字段/旧冷主进程不推帧→恒 `—` loading 态（00:1122 注释语义，字段缺失是常态）。
- capabilities 表（`{"system.cpu":"available","plugin.cpu":"shared-process"}`）：驱动「不适用/不可用」原因文案与 Tab 显隐补充。
- tooltip 详情（打开时按需拉，不重新采样）：卷表（volume/mount/roles/总量/已用/可用 + project/system 角色标记，现状 00:306–316 结构扩容）、进程表（类型/PID/CPU/工作集/运行时长）、设备列表（GPU 多设备/传感器名/电池供电态）、历史 ring（15min 有界、按采样时刻聚合、掉样缺口——plans/02 §6）、性能事件时间线（§2.4 诊断 Tab 字段）、插件任务耗时表。
- 窗口帧（performance 指标）：独立通道（`{…,windowId,paneId?,values,quality,context}`），顶栏帧 P95 与范围解耦；V1 帧回退时 performance 恒 `—`（不伪造）。
- 渲染端持久态：`zusage3.sysmonCfg` v2 扩展（location/skin/format/enabledScopes/activeScope/compareScopes/metricOrder/metricPriority/metrics/autoCollapse/alertPriority/warnColors/thresholds…plans/02 §5）；归一化规则同 demo `normalize()`（至少一范围、配对不重复、阈值非法回填旧值）。

## 7. 守卫（移动/远端/关闭）

- **移动远控**：`mobileMode = window.__zusageMobileMode === true`（00:50，注入前显式开启）→ 顶栏组件与 tooltip 一律不挂载（移动页面复用同一 overlay，不得出现顶栏；frame 内字段不能改变身份，00:49 注释语义）。
- **远端分栏**：判定取实例 scope 的既有链——11:1926 `var vLocal = lastView && !lastView.remote && !lastView.not_local;`（`lastView` 由帧级证据驱动、fail-closed；`readPaneScope` 依赖渲染桥，无桥环境恒 null 不阻塞）。顶栏是进程级组件：**任一**可见 pane 为远端时不改变顶栏本身（资源数据是本机口径），但**项目卷归属**只采纳本地 pane 的 projectPath（经 `sysmonWantRecalc` 的 projectPaths 聚合已天然满足，00:658–671）；远端 pane 的 tooltip 内不显示本机资源入口（沿用 `!remote && !not_local` 门控，plans/02 §6）。远端会话整体场景（demo scenario=remote）→ 顶栏直接不挂（demo `renderMonitor` 同款早退）。
- **总开关**（2026-11-29 已改为 `sysmonCfg.enabled`，以 `specs/resource-center-ui.md` 为准；下句是设计当时的结论）：`state.show.sysmon` 为关（缺省关）时顶栏、tooltip、菜单全部撤除且不采集（`sysmonWantRecalc` want=false 链既有）；`zusage3.sysmonCfg` 关闭资源中心总开关→清除新增采集/观测，保留配置（plans/01 显示设置条目）；全部指标关→可隐藏入口但保留设置入口。

## 8. 视觉验收清单（designs 01–25 → 真机复现）

| 图 | 状态 | 触发 | 关键断言 |
|---|---|---|---|
| 01 | C 默认 | skin=C、active=system、4 指标 | 头〔显示器图标+系统+chevron〕；CPU/内存/存储绿色+2px 进度线；网络无进度线；外容器 28px 圆角 8、1px 边线 |
| 02 | A 双层 | skin=A、pair=system+electron | 图例两行（系统/应用·蓝）；每段上下两值（23%/3.2%、54%/1.2G、61%/820M、↓2.4M/s/↓180K/s）；高 34px 无进度线 |
| 03 | B 单行 | skin=B | 头「系统/应用」单行；段内 `CPU 23% / 3.2%` 斜线分隔；单位完整 |
| 04 | C 切应用 | active=electron | 头〔app 窗口图标+应用+chevron〕；值全蓝（3.2%/1.2G/820M/↓180K/s）无进度线 |
| 05 | C 切插件 | active=plugin | 头〔puzzle+插件+chevron〕；CPU/内存显「—」、存储 36M 紫、网络 ↓12K/s |
| 06 | 范围菜单 | 点 C 头 | 菜单锚下 5px、右对齐；「监控范围」标题；整机系统✓/ZCode Electron/插件自身 |
| 07 | 全指标 minimal | 全 11 项开、auto 降到 minimal | 仅图标+值（23% 54% 61% ↓2.4M/s 读4.2M/s 12% 52°C 82% 268 18ms +1）；无标签无进度线 |
| 08 | +N 菜单 | minimal 下点 +1 | 「已折叠指标 · 1 项」；行=时钟图标+运行时间+2d 5h；末行「查看全部资源」 |
| 09 | 1024 窄 | 窗宽 1024 | 顶栏压缩、标题截断；监控段仍完整图标+值；+1 出现 |
| 10 | 800 compact-host | 窗宽 800（侧栏收起） | 剩 CPU/内存/存储/网络/帧 P95 + 「+6」徽标；原生按钮不被覆盖 |
| 11 | icon-only | 极窄 | 单个活动波形图标按钮（26px）；点击开固定总览 |
| 12 | 危险态 | CPU 93%/内存 92%/存储 94%/帧 186ms | 危险段图标换警告三角、值红；+N 徽标红+三角 |
| 13 | 采集中 | 首次差分未建立 | 头部点 dim「采集中」；info「等待首次有效样本…」；3 卡 `—`/采集中 |
| 14 | 数据过期 | 停采超阈值 | 头部黄点「数据过期」；warn info；全值灰显；趋势下黄注；foot「最后样本 1m 12s 前」 |
| 15 | 部分可用 | 能力受限 | 黄点「部分可用」；warn info「— 不是 0」；网络/磁盘I/O/GPU/温度 `—`+部分统计；电池仍显 82% |
| 16 | tooltip 锚定 | 悬停/点击顶栏 | 弹层右缘对齐锚右缘、顶=锚底+7px、宽 450px；host 页面在左侧完整可见 |
| 17 | 总览 Tab | 打开 tooltip | 10 行×3 范围表（插件列 CPU/内存=—+共享进程子行）；性能区 3 卡+插件任务 P95；包含关系注记；趋势 1/5/15 分钟 seg + CPU 选择 + 双系列图例 |
| 18 | 系统 Tab | 切系统 | 3 卡+mini-track；load 1/5/15；可用/Wired/Swap；APFS 表（系统卷=共享容器）；网络/IO kv；设备 kv；趋势 |
| 19 | Electron Tab | 切 Electron | 3 蓝卡；网络(部分)/进程IO/事件循环 P95/Heap·DOM kv；进程表 4 列+按 CPU 排序；窗口性能+guest 边界 info |
| 20 | 插件 Tab | 切插件 | 头 puzzle+插件名+共享进程 pill；CPU/内存 —卡+紫存储卡；共享进程 info；存储明细；任务耗时 5 列表；墙钟注记 |
| 21 | 性能 Tab | 切性能 | 帧 P95/长任务/投影提交 3 卡；30s 帧柱状图（黄/绿分档）；P50/最长帧/滚动/输入/DOM/补页 6 卡；保护状态区；帧 P95 聚合趋势 |
| 22 | 诊断 Tab | 切诊断 | 时间线+全部场景筛选；事件行（值黄/灰）+展开详情+证据质量行；诊断边界 info |
| 23 | 诊断筛选 | 筛选=浏览器面板 | 仅浏览器面板事件+展开详情（guest 边界表述） |
| 24 | 浅色 | 主题切浅 | host 与 tooltip 全浅色；绿/黄/红/蓝/紫用浅色系（#087a4c 等）；对比度达标 |
| 25 | 窄屏 tooltip | 视口 <466px | tooltip max-width=viewport−16；四列表转分组卡（label 上值下）；无横向滚动 |

## 9. 待验证

1. 宿主顶栏真实 DOM 锚与原生操作组选择器（demo `.native` 是占位）：需真机 MutationObserver 实测 React 重挂行为后定锚点指纹；本报告 §4.4 只给策略。
2. `zusage3.tipClick` 是否并入顶栏「点击=固定」语义（§4.6 决策点）——demo 双模式与既有 v249 开关的关系待产品拍板。
3. 精简模式下旧 sysmon chip（11:1917）与顶栏的互斥范围：仅条面格让位、chip 保留，还是全部让位（#6 钩子注释里的产品决策）。
4. demo 的 74/115/240 顶栏预留与 620 上限在生产容器上的实测值；Windows DPI 100–200% 下 10px 最小字号的清脆度。
5. `--color-accent` 在宿主是暗海军蓝（CDP 实测 #001d3d），选中态文字色需另配——真机核对宿主选中 Tab 的实际用色后再定。
6. 性能事件时间线/任务耗时表的真数据链（plans/02 §4 window 事件通道、插桩表）属 03/05 号报告范围，本报告只锁 UI 形状。
