# Review 08 · 顶部原生内嵌状态条（zuRcTop：三皮肤 / 四显示模式 / 三范围 / 11 指标）

- 审查人：独立审查代理（08 号域）。基线：快照 `$SNAP`（活动树只读副本，剔除 .git），报告内 `file:line` 均以快照内容为准。
- 方法：通读 `src/overlay/05-resmon-topbar.js`（868 行）、`05-resmon-zz-boot.js`、`05-resmon-store.js`、`05-resmon-registry.js`、`05-resmon-tooltip.js`（守卫面）、`11-instance-toolbar-chips.js`（syncSysmonChip/restoreSysmonChip）、`00-boot-state-i18n.js:360` 旧格门；对照 `specs/resource-center-ui.md` §A/§C/§F/§G、`resource-center-interfaces.md` §B.7、`plans/01` 顶栏条款、`phase0/02-host-contract.md`、designs 01/02/24 三张设计图（逐张看图）；基线 + 6 次变异全部经 `/tmp/rc-guard/run.py` 看门狗执行（`--timeout 240`，Bash timeout 330000）。
- 基线：`node --test` overlay-resmon-topbar / overlay-resmon-registry / overlay-lifecycle / overlay-sysmon → 105/105 通过。变异全部打在 `src/overlay/05-resmon-*.js` 分片上（该套测试经 `readOverlayPart` 直读分片，非 overlay.js 产物切片），跑完即从备份还原，收口复跑 105/105 确认快照零残留。

## 结论

有 1 个 BLOCKER（+N 菜单点击开 Tooltip 的链路在真实 DOM 下整条失效，被测试桩掩盖）与 4 个 MAJOR；不可原样合入，修复面集中在 topbar 分片与测试桩形状。

## BLOCKER

### B1 · +N 溢出菜单与「查看全部资源」点击后 Tooltip 永不打开（真实 DOM 下整条交互断链）
- 位置：`src/overlay/05-resmon-topbar.js:858-867`（`zuRcTopMenuClick`）× `src/overlay/05-resmon-tooltip.js:986`。
- 关键原文：topbar `if (mid) { zuRcTopCloseMenu(); if (typeof zuRcTipShow === "function") zuRcTipShow(btn, zuRcTopTabFor(mid), mid, true); return; }`；tooltip `if (!anchor || !anchor.isConnected) return;`。
- 为什么是问题：`zuRcTopCloseMenu()` 先 `zuRcTopMenuEl.remove()`（:751-753），行按钮 `btn` 是菜单子节点，同步脱管 → `btn.isConnected === false` → `zuRcTipShow` 首行守卫直接 return。真实产品里点 +N 菜单任意指标行或「查看全部资源」只关菜单、详情永不出现，违反 ui-spec §A「+N 行…点击开 Tooltip 并聚焦该指标（performance → 性能页）；末行『查看全部资源』固定开总览」。`data-rc-overview` 分支（:864-867）同病。
- 测试为何没拦住：`tests/overlay-resmon-topbar.test.cjs:254` 的桩 `function zuRcTipShow(...) { __H.tipCalls.push(...); }` 没有 isConnected 守卫，『+N 菜单』用例（:672-694）只数桩调用。
- 建议修法：先 `zuRcTipShow` 再关菜单并改锚（tooltip 的 `ZU_RC_TIP_ANCHOR` 也会随菜单脱管失效），或直接以仍连接的 `zuRcTopOvf` / `zuRcTopMon` 为锚打开对应 Tab。补一条用「带 isConnected 守卫的真实 zuRcTipShow」的集成用例。

## MAJOR

### M1 · 性能第 11 项两条规格规则在真实注册表下全部失效；测试桩 head 形状与真实分片不一致掩盖了它
- 位置：`src/overlay/05-resmon-registry.js:36`（`head: { electron: ["帧 P95", "Frame P95"], plugin: ["任务", "Task"] }`）× `src/overlay/05-resmon-topbar.js:628-636`（`zuRcTopWindowSingle` / `zuRcTopHeadLabel`）× 测试桩 `tests/overlay-resmon-topbar.test.cjs:231-232`。
- 关键原文：topbar `var a = def.head && def.head[zuRcTopScopes[0]], b = …; return !!a && a === b;`、`if (def && def.head && def.head[scope]) return def.head[scope];`；桩 `{ id: 'performance', … head: { system: '帧 P95', electron: '帧 P95', plugin: '任务' } }`。
- 为什么是问题（均有探针实测）：
  1) **标签**：真实 `head[scope]` 是 `[zh,en]` 数组，`zuRcTopHeadLabel` 原样返回 → 单范围 electron/plugin 时标签渲染成 `帧 P95,Frame P95` / `任务,Task`（探针输出 `PROBE-LAB=[帧 P95,Frame P95]`）。
  2) **帧值合一**：去重判据是两个 head 值全等；真实表没有 `system` 键、且 electron/plugin 是两个不同数组 → 恒 false。skin A 配对 system+electron 时同一份窗口帧 P95 显示两个值（探针输出 `PROBE-DUAL-VALS=2`），违反 ui-spec §A「system/electron …只显示一次帧值，不伪造双值」与 plans/01「A/B 遇到两个含宿主帧的范围只显示一次帧值」。验收项 U01「窗口帧仅一次」在真实注册表下不成立。
- 测试为何没拦住：桩把 head 写成**字符串**且**含 system 键**，恰好让 `zuRcTopWindowSingle` 与 `zuRcTopHeadLabel` 在桩上工作正常；把探针的分片换成真实 `05-resmon-registry.js` 后，用例 5 即红（`expected: 1, actual: 2`）。见「测试缺口」G3。
- 建议修法：注册表把「同一份帧数据」表达为独立标记（如 `frame: true`），标签 zh/en 分开存或按 lang 取；topbar 按标记去重、按 lang 取标签；测试桩形状与真实注册表对齐，或至少固定一条「真实注册表分片 × topbar」集成用例。

### M2 · 浅色主题覆盖 CSS 类名错位：写 `.zu-rc-light`、运行时挂 `zu-light`，浅色分支整组死代码
- 位置：`src/overlay/05-resmon-topbar.js:35-36`（CSS）vs `:300-301`（`classList.toggle("zu-light", light)`）。
- 关键原文：`".zu-rc-light .zu-rc-green{color:#087a4c;}…"`；`zuRcTopRoot.classList.toggle("zu-light", light)`。
- 为什么是问题：ui-spec §C 明文「状态色（定值＋`.zu-light` 浅色覆盖）」，01 分片既有约定也是 `.zu-light`（如 `01-git-and-doc-tooltips.js:1154`）。选择器前缀多了一段 `rc`，五条浅色覆盖永不命中 → 浅色主题下深色调状态色直接上白底（#e5b94e 黄、#40bd83 绿对比不足），designs/24「主题切浅」验收不成立。主题探测本身（`documentElement.classList.contains("dark")`，:299）与既有约定一致，无问题。
- 建议修法：CSS 改 `.zu-light .zu-rc-green{…}` 等五条；补浅色 CSS 断言（当前浅色 0 覆盖）。

### M3 · 规格守卫缺失：远端整体场景顶栏仍会挂载
- 位置：`src/overlay/05-resmon-topbar.js:110-130`（`zuRcTopSync`）与 `:182-212`（`zuRcTopRun`）。
- 关键原文：ui-spec §F「…远端 pane 的 Tooltip 不显示本机资源入口、不冒充远端；**远端整体场景顶栏直接不挂**」。topbar 全文无任何 remote/not_local 判定（grep 0 命中）；门只有 mobile / stale / `state.show.sysmon` / `location==="legacy"` 四个。
- 为什么是问题：顶栏是进程级组件（单 pane 远端不改变顶栏本身），但「整窗皆远端」时应不挂载；现实现只要 `header[data-testid="workspace-header"]` 锚在就挂出**本机** CPU/内存/存储，用户在远端会话里会把本机资源误读为远端环境。项目卷路径来源 `zuRcActiveProjectPath()`（boot:13-23）已按「无远端身份且有工作区路径」收紧，但那只影响 storage 子值，不构成挂载门。
- 待验证假设：远端整体窗口是否仍存在同名 workspace-header（决定实际触发面）；门本身缺失是代码事实。
- 建议修法：run 内加「本窗无任何本地 pane 证据 → teardown」的 fail-closed 门（可复用 `zuRcActiveProjectPath` 同源的 instances 扫描），并补测试。

### M4 · 热路径：每次对账都做全文档 `querySelectorAll` 与 3-4 个 `getBoundingClientRect`，规格明文「数据刷新…不触几何重测」
- 位置：`src/overlay/05-resmon-topbar.js:257`（`document.querySelectorAll(".zu-rc-root,.zu-rc-menu")`，在 `zuRcTopEnsureMounted`，每次 run 都跑）、`:231-237`（`zuRcTopAvailWidth`：row/header/group 三个 rect）、`:201-204`（`!need` 分支 `zuRcTopMeasure()`）。
- 关键原文：ui-spec §A「响应式只由 zuRcTick()…＋顶栏容器一个 ResizeObserver＋锚点 MutationObserver 驱动——不新增 window scroll/resize 监听、禁止每帧全局测量；**数据刷新走 zuRcOnFrame 原地写值（签名幂等）不触几何重测**」。
- 为什么是问题：store 帧（≤5s）、600ms 拍、MO/RO 回调全部汇入同一 `zuRcTopRun`；每次 run 无条件全文档 qSA（长会话窗口上万节点，class 选择器无索引）+ 3 个 rect 读；`!need` 时还 `getBoundingClientRect` 一次，且写在值变化后会强制布局。MO 订阅的是 header 整棵 subtree childList（:281），流式期标题/按钮抖动会把以上成本抬到 ≤4Hz。缓解因素：250ms 节流、写值幂等（未变不写 → 多数 rect 读命中布局缓存），均摊成本不大；但作为「性能中心」自身的常驻路径，规格明文与实现相悖，且 qSA 扫描可以用「根已连接且菜单未开则跳过」一行门控掉。
- 建议修法：qSA 只在 `!zuRcTopRoot.parentNode`（重挂对账）时执行；数据帧路径跳过 avail/measure（RO 已给宽度变化信号；`!need` 分支的 measure 只在刚写过值时做）。

## MINOR

### m1 · 全指标关闭时的「建根→插入→teardown」循环
`zuRcTopRun:197` 先 `zuRcTopEnsureMounted`（建根+插锚+接 RO/MO/订阅），`zuRcTopDecide:340` 见空列表即 `zuRcTopTeardown()`（连订阅与观察器全撤）。总开关开、metrics 全关时，600ms 拍每拍重建又全拆一个空根（不可见、低害，但属无谓 churn + 观察器重建）。建议空列表走 `zuRcTopHideEntry`（保观察器只隐藏）或先算列表再挂载。测试『全部指标关闭』只拍一帧，未锁循环。

### m2 · MutationObserver 不随 header 节点换锚重挂
RO 有 `__zuTarget` 变更重 observe（:274-277），MO 只在 `!zuRcTopMO` 时 observe 首个 header（:278-284）；宿主替换 header 节点后 MO 指向死节点，重挂载只剩 600ms 拍兜底（功能不断，规格的「锚点 MutationObserver」在该场景失效）。RO 对旧 header 也未 unobserve（轻微引用滞留）。

### m3 · 菜单 ARIA 角色不完整
菜单容器 `role="menu"`（:740），行按钮有 `aria-checked` 但无 `role="menuitemradio"`，也无方向键导航（:766-813）；Tab 可达 + Esc 可关成立（ui-spec §G 最低要求满足），语义悬空属小瑕疵。

### m4 · `zuRcTopEsc` 回退不转义单引号
:78-81 回退实现缺 `'` → `&#39;`（注册表 `zuRcEsc` 有）；当前插入点均在双引号属性内，无实际注入面，纯一致性瑕疵。

### m5 · `FATAL` 键名与规格不一致
实现用 `FATAL.rcAnchor` / `FATAL.rcTopHidden`（:191/:372/:377），ui-spec §A 写 `FATAL.rc.anchor`；与既有 `FATAL.*` 平键约定一致，属规格键名未回改（文档侧二选一）。

### m6 · 顶栏因窄宽隐藏后旧 chip 回补滞后
`rcTopHidden` 后 `zuRcMounted()` 变 false，但 `syncSysmonChip` 只挂在渲染/对账点（07:1066、08:780/1071/1149、12:424），宿主无渲染事件时底部 chip 不即时回补；反方向（顶栏挂载后旧格让位）经 00:360 与 11:1919 两处门立即生效且 `restoreSysmonChip`（11:1988-1995）摘 chip+关 tooltip+wantRecalc 完整。

## 测试缺口

| # | 变异（打在快照分片上，经看门狗跑） | 期望变红 | 实际结果 |
|---|---|---|---|
| G1 | M3：`zuRcTopSync` 未启用早退去掉 `if (zuRcTopRoot) zuRcTopTeardown()`（05-resmon-topbar.js:116） | 任何「已挂载→总开关关→DOM 全撤」用例 | **26/26 仍绿，未被杀死**。全套无「挂载后关开关」用例（『移动模式与总开关』:790-803 的夹具从未挂载过）。真实后果：关开关后顶栏冻结残留，旧 chip/底部格因 `zuRcMounted()===true` 持续让位——正是简报点名的 lifecycle「6≠7」同类坑 |
| G2 | M6：+N 菜单行指标名去掉 `zuRcTopEsc`（:807） | 任何转义用例 | **26/26 仍绿**。菜单 HTML 转义（指标名与 `vm.text`）零覆盖 |
| G3 | 未变异，直接换真件：探针把测试桩注册表换成真实 `05-resmon-registry.js` 分片复跑 | — | not ok 5（帧值合一 1→2）；`PROBE-LAB=[帧 P95,Frame P95]`、`PROBE-DUAL-VALS=2 LAB=[性能]`。桩 head（字符串+system 键）与真实（[zh,en] 数组+无 system）形状失配，掩盖 M1 两条缺陷 |
| G4 | 浅色 CSS（M2）无变异即坏 | — | 浅色选择器/类名断言零覆盖，`.zu-rc-light` 死代码无人察觉 |

（已杀死的变异：M1 默认皮肤 C→A → registry『默认配置』红；M2 去掉 `.zu-rc-root` no-drag → topbar 用例 1 红；M4 teardown 去 RO disconnect → 『dispose…全部撤净』红；M5 auto 恒 full → 5 用例红。）

## 待验证假设

1. 远端整体窗口中 `header[data-testid="workspace-header"]` 是否仍存在（决定 M3 实际触发面；phase0/02 只测了本地形态）。
2. `zuRcTipShow` 对脱管锚的守卫是有意为之还是顺带（若是前者，B1 修法应改 topbar 的锚选择而不是放宽 tooltip 守卫）。tooltip 分片在活动树仍在改，本报告引用其快照版 :986 行为。
3. m6 的回补滞后在真机上是否可感知（依赖宿主渲染事件频率）。

## 已核对无问题项

- **不可变要求**：三皮肤齐全且默认 C（`inList(c.skin,["A","B","C"],"C")`；M1 变异被『默认配置』用例杀死验证）；四显示模式 auto/full/compact/minimal 齐全，auto 判定=逐档试 fit（full→compact→minimal）、显式档唯一起始、24px 双向迟滞（M5 变异杀 5 用例验证）；三范围定义/菜单/配对合法性（去重、过滤到已启用、按注册表序补齐、C 非法回退）；11 类指标经 `metricOrder`+`metrics` 可显示/开关/排序，窄宽降级顺序（降档→逐项折叠→图标入口→隐藏入口）与折叠算法（优先级升序、同级右先折、危险提级 10、+N 计数=当前范围适用已启用被折叠项、folded 保持注册表序）与规格/demo 一致。
- **几何与宿主**：皮肤 A 30px ≤32（CSS+断言）；iconly 26px；插入=右操作组首子节点+`margin-right:8px`+React 挤位周期对账（『React 挤位对账』用例）；不改宿主子节点顺序/属性；`<style>` 随根；根/按钮/菜单显式 no-drag（M2 变异杀死验证）；无 window scroll/resize 监听；锚形态不符（无按钮组/无 header）fail-closed 不挂并记 `FATAL.rcAnchor=none`。
- **重应用与还原**：未启用早退在节流之前、关闭态不留 250ms 尾随定时器（代码注释明确此坑；但 teardown 缺失无测试锁，见 G1）；dispose 全撤 DOM/菜单/RO/MO/doc×2/订阅/定时器（M4 变异杀死验证）；`stale()`/移动模式/legacy 门齐全；`__zusageDispose` 链先撤本代再续上一环（boot:162-167）。
- **交互**：悬停走 `zuChipHoverArm/Disarm` 门槛、focus 即时、click 固定（三链有测试）；菜单外点/Esc 关、签名幂等重建保滚动与焦点；title/aria 均经 setAttribute 纯文本赋值（无 HTML 注入面）。
- **数据真实性**：非 ok→`—`/「不适用」+reasonText、无 V2→「需完全重启」原因、stale 灰显+ageSec、估算 `≈` 前缀、partial 进 title、有效 0 保留（`zuRcSCleanNum` 只滤非有限值）、严重度防抖 2 拍确认/危险立即/恢复 1 拍共享 `zuRcSevSmoothed`、阈值边界含等号、错误与过期不参与告警——store/registry 侧与 §C 一致。
- **多窗口**：顶栏状态全为窗口级模块变量，菜单/清理选择器只作用于本 document，无跨窗共享可变状态。
