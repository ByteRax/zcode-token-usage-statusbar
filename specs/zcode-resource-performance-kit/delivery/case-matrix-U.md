# U01–U09 验收用例矩阵（单测 / 夹具 / 真机三级对照）

依据 `specs/zcode-resource-performance-kit/plans/05-test-acceptance.md` §UI/UX（U01–U09）、§现有功能回归与构建、§安全与隐私，逐条映射到真实证据。
级别含义：**单测/VM 级** = `tests/*.test.cjs|test_*.py`（VM 切片或临时目录，本批新增 resmon 用例名均经 grep 全文核对，非仅标题）；**夹具级** = `evidence/accept-fixture-run/`（无头 Chrome + 复刻标题栏壳 + 模拟 V2 帧，最终构建 47 PASS / 0 FAIL / 3 NOT_RUN，`summary.json` 场景 id 与 `shots/*.png` 可点，**不是真机证据**）；**ZCode 级** = 真实 ZCode Electron，统一「见验收报告 §6.2（主代理补）」。
状态含义（从严）：PASS=每个子项都有直接证据；PARTIAL=部分子项有证据（缺口列逐条列出）；FAIL=有证据表明未达成；BLOCKED=需授权/真机/特定平台；NOT_RUN=有环境但没跑。**夹具 PASS 不能把「只能真机验」的子项抬成 PASS**——真机-only 子项在各级证据格里标注「真机-only」并汇总于 §5，不把整条拖成 BLOCKED；仅当某条全部子项都只能真机验才记 BLOCKED。日期 2026-11-29。

**变更记录（2026-11-29，用户决定）**：资源中心总开关从「借用状态条『系统状态』格的开关」改为独立的 `sysmonCfg.enabled`，两套可并行显示；「展示位置」「挂载态对账」已删除。本表是各轮验收的快照，凡提到「legacy 位置」「底部格让位」「只摘旧 chip」「恒恰好一个在显示」「S42-legacy」的子项均已被 U07 行的新证据取代，现行规则以 `specs/resource-center-ui.md` 为准。
**变更记录（2026-11-30 凌晨，用户决定）**：「ZCode 应用」范围改为**整棵 ZCode 进程树**，macOS 新增按进程的网络 / 磁盘 I/O / GPU 时间占比（规格 `specs/app-scope-process-tree.md`）。受影响的行：U04（应用页：页签改「应用 / App」，新增「GPU 时间占比」行，「进程 I/O」标「物理读写」，进程表首列改「进程」并列出进程树里的 Agent / MCP / 任务进程）、U05 / U06（范围名「ZCode 应用」；设置页第 9 个间隔行「应用网络」）、§3 安全与隐私（新增：进程表只取 pid / 父 pid / 常驻内存 / 累计 CPU / 可执行名基名，不读命令行参数与环境变量；`nettop` / `proc_pid_rusage` / `ioreg` 只读每进程的累计计数；助手脚本内嵌在分片里、不新增分发文件）。

对应证据：`sysmon-electron.test.cjs`（进程树、三项进程级采集器、内嵌助手三道锁、GPU 设备利用率同拍共享）、`sysmon-client.test.cjs`（`pnet` 组）、`overlay-resmon-{registry,settings,tooltip,store}.test.cjs`，变异 72 条全杀（`../evidence/tests/README.md` 末节）；夹具全量的 `S28` 已按第 9 个间隔行更新；主窗口只读核验见验收报告 §6.4。状态：单测 / VM 级 PASS；夹具级 PASS；ZCode 级 PARTIAL（只读核验有，整套 42 场景未重跑）。


## 1. U01–U09 主表

| ID | 用例（照抄计划原文） | 单测 / VM 级证据 | 夹具级证据（场景 id + 截图） | ZCode 级 | 状态 | 缺口与后续步骤 |
|---|---|---|---|---|---|---|
| U01 | A/B/C × system/electron/plugin、任意两范围组合；C默认；切换不重采样、不清历史；单范围退化；顶部窗口帧仅一次 | `tests/overlay-resmon-topbar.test.cjs`：「C 皮肤默认：锚点首插…」（:439）、「C 皮肤切应用/插件」（:477）、「皮肤 A 双层」（:494）、「皮肤 B 单行」（:510）、「performance 帧值：system+electron 合一只显示一次；system+plugin 帧/任务两值」（:524）、「范围菜单（C）…点选写 activeScope」（:708）、「对比范围菜单（A/B）：两两组合」（:743，断言 :728「切范围只改配置（不重采样不清历史）」）、「范围配对合法性：去重、过滤到已启用、不足按序补齐；C 当前范围非法回退」（:830）、「远端整体场景：整窗皆远端不挂载」（:990）。`overlay-resmon-registry.test.cjs`「注册表：三范围、11 项指标」（:32） | S01-default、S02-A、S03-B、S04-electron、S05-plugin、S06-menu 全 PASS（`01-C-default-system.png`…`06-scope-menu.png`）；帧值单列另见 S17（`17-overview.png` 性能分区单列，肉眼核对一致） | 见验收报告 §6.2（主代理补） | PARTIAL | ① A/B「系统+插件」「应用+插件」两种配对无夹具截图（单测 :524/:743 已覆盖逻辑）；② 「单范围退化（只剩一范围则单值）」无用例名直接覆盖、也无截图——建议补：仅启用两范围时 A/B 渲染断言 + 夹具截图；③ 范围切换「不清历史」仅有配置层断言（:728），store 历史连续性建议在 :728 同文件补一条跨帧断言 |
| U02 | full/compact/minimal/auto × 1/3/4/6/11/0指标；拖拽和键盘顺序、优先级、全关/恢复；+N计数精确、异常隐藏提示 | topbar：「显示模式：auto 依次 full→compact→minimal；显式档为唯一起始档」（:544）、「24px 双向迟滞」（:566）、「自动折叠：低优先级先折、同级右先折、+N 计数精确」（:587）、「危险提级…+N 徽标危险态换警告三角」（:607）、「autoCollapse=false：不逐项折叠，强制图标降级并提示」（:633）、「全部指标关闭 → 不挂载」（:699）、「全指标关闭（挂载后切换）：隐藏入口保留观察器」（:1041）、「恢复」=registry 归一化恢复默认序；拖拽/键盘：`overlay-resmon-settings.test.cjs`「拖拽排序：drop 换位写 metricOrder…」（:804）、「click 上下移与键盘辅助…movesel」（:555）、11 行排序控件（:168）；「宽窗口不被 620 封顶：有空间时全部指标都显示、不折叠；标题预留仍在」（2026-11-29 起可用宽度不封顶） | S07-all（11 项自动折叠 ovf=+1，`07-all-metrics-auto-collapse.png`）、S08-overflow（+1 菜单含「查看全部资源」，`08-overflow-menu.png`）、S01（默认 4 项）、S27-order（11 行 + 22 个上下移按钮 + 键排/优先级选择器，`27-settings-order.png`）；夹具 S07（1481px：11 项全显示、0 折叠） | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「×1/3/6 指标」三个数量档无直接证据（0/4/11 有）；② 拖拽为合成事件（真实拖拽手势真机-only）。建议补：分别启用 1/3/6 项断言密度档与 +N 计数的参数化用例 |
| U03 | 1920/1440/1280/1024/800/宿主最小，长标题、侧栏、分屏、全屏、DPI100/125/150/200、实际工具栏可用空间变化；不遮宿主按钮/拖拽、不撑高、不横滚、不抖动 | topbar：「可用宽度不扣自身：同一宽度下显隐与历史路径无关」（:668，§4.4 缺陷回归，3 路变异 5/3/1 例转红）、「窄窗 360px：…仍保留图标入口」（:685）、「连图标都放不下：隐藏入口（fail-closed），宽恢复后重挂」（:650）、「24px 双向迟滞」（:566，不抖动）、「热路径：数据帧不重测几何…宽度信号只来自 ResizeObserver」（:1015）、「React 挤位对账」（:928） | S09-1024（h=28 ovf=+1）、S10-800（ovf=+4）、S11-icon（360px 图标入口 w=30 h=26）+S11-restore（恢复 1481）——`09-1024.png`/`10-800.png`/`11-icon-only.png`；S01–S10 全部断言 h=28≤32（不撑高）；`00-baseline-no-topbar.png` 证明原生按钮 workspace-share/workspace-more 在位、顶栏插入其前（肉眼核对 `01-C-default-system.png` 两按钮未被遮挡）。夹具 env dpr=1（`results.md` 头部） | 见验收报告 §6.2（主代理补） | PARTIAL | 真机-only：DPI 100/125/150/200、长标题、侧栏开合、分屏、全屏、宿主最小宽度、1920/1440/1280 三档（夹具默认 1481，宽度逻辑由 :668/:685 单测覆盖但无该档截图）。后续：真机按 §6.2 场景 09–11 补档位截图与 DPI 缩放走查 |
| U04 | 6个Tab、范围禁用、1/5/15min趋势及单位、明细排序、诊断筛选/展开、固定、hover跨区、点击外、Escape、键盘焦点、刷新保留滚动 | `overlay-resmon-tooltip.test.cjs`：「壳与骨架…tablist 语义」（:309）、「六 Tab 区块齐全（对照 demo 六个 Tab 函数与 plans/01 六子节）」（:342）、「禁用范围的 Tab 隐藏；无效 tab 参数回退总览」（:409）、「趋势：断采缺口断线、无数据空状态、周期切换与点 title」（:573）、「诊断时间线：筛选、展开详情（证据质量 + 仅时间相关）」（:603）、「pin 与非 pin 的关闭语义…mouseleave/mouseenter 保活」（:522）、「Esc / 点击外部关闭；设置面板打开时 Esc 让位」（:551）、「签名幂等：…数据变化重建保滚动；焦点在 tip 内冻结重建」（:491）；键盘：topbar「菜单 ARIA 与键盘：…↑/↓ 行间循环」（:1092）、「悬停门槛/点击固定/键盘即时」（:809） | S16-overview（真实指针悬停、锚点下方、宽 450、head/foot 在、Tab 数=6）、S17–S22 六 Tab 全开（aria-selected=true、横向溢出=false）、T-esc（Escape 关闭）——`16-overview-context.png`…`22-diagnostics.png`、`25-narrow-tooltip.png`（390px 分组卡）；总览 11 行×3 列与性能分区肉眼核对与 designs/17 一致 | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「明细排序」仅静态文案断言（tooltip :386 断言「进程明细」「按 CPU」存在），无点击表头切排序的交互用例；② 键盘焦点、刷新保滚动仅单测（VM 无真实焦点环）；建议补：点击 Electron 进程表头 → 行序重排、再点恢复的用例 |
| U05 | 5分类设置、实时预览、非法阈值回退、作用域开关依赖、皮肤与主题独立、跨窗/重启持久化、旧cfg迁移 | `overlay-resmon-settings.test.cjs`：五分类控件齐全 :151/:168/:219/:247/:265/:290、皮肤预览「预览经 zuRcStoreView 真实数据」（:200）与「主开关关或无帧显 —」（:664）、非法阈值「不写入、回填原生效值、红边+行内红字」（:465，另有 :495/:1026）、依赖「主开关关→控件禁用；observe 关→依赖项禁用」（:309/:339）、迁移「v1→v2 归一化：旧键旧值一律保留」（registry :79）+「迁移子页…导入经 zuConfirm」（:603）+localStorage 全链（:1123）、持久化出口（registry :162「非法不持久化」）、恢复默认「仅重置本插件配置」（:589） | S26-display…S32-maintenance 七个子页全 PASS（`26-settings-display.png`…`32-maintenance.png`）、S38-narrow-set（窄屏设置无横滚）、S39-light-set（浅色设置渲染）；S26 断言皮肤卡 3/3、S28 断言间隔 8/阈值 7 与错误框 | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「皮肤与主题独立」：仅 topbar「浅色主题：状态色经 .zu-light 覆盖」（topbar :940）与浅色×C 皮肤截图，浅色×A/B 无用例无截图；② 「跨窗/重启持久化」仅持久化调用层单测，跨窗同步与重启存活真机-only（多窗订阅并集另依赖冷文件重启，报告 §10.2）。建议补：浅色下 A/B 皮肤快照断言 |
| U06 | 正常/预警/危险/loading/stale/error/unavailable/notApplicable/partial/estimated/关闭/远端/外部冲突；深浅色对比、长单位、中文/英文、数字稳定占位 | `overlay-resmon-store.test.cjs`：「视图模型派生态：loading / error / unavailable / notApplicable / disabled / stale」（:152）、「严重度经视图：预警两拍确认、危险立即」（:189）；tooltip「状态呈现：— / 不适用 / 共享进程 / 过期灰显 / ≈估算 / partial / 错误重试」（:430）、「观测关闭：性能 Tab 明确「无数据」整页替代」（:786）；关闭=topbar :699/:1060；远端=topbar :990（整窗皆远端不挂载）；冲突=settings :279「optimize 冲突态：横幅 + 全部补丁禁用」、report :381 冲突视图；严重度阈值等号/防抖=registry :268/:291 | S12-critical（注入帧：红值段 4、警告图标 4，`12-critical-INJECTED.png`）、S13-loading（`13-loading-first-mount.png`）、S33-conflict（`30b-optimize-no-conflict.png`，null+无横幅）、S41-disabled（`41-disabled.png`）、S24/S39 浅色（`24-light.png`/`39-light-settings.png`，肉眼核对浅色渲染正常）；**NOT_RUN**：S14-stale、S15-unavailable（真机-only：需真实停采 26s / 冷文件重启后的能力表，见 `results.md`）、S40-remote（无远端分栏） | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「深浅色对比」无对比度实测（仅渲染正常）；② 「长单位」无用例；③ 「中文/英文」仅 topbar :952「performance 标签语言化：en 取 head[1]」一处；④ 「数字稳定占位」无断言（实现有 tabular-nums，`src/overlay/05-resmon-tooltip.js:46`）；⑤ stale/unavailable/远端三态夹具 NOT_RUN。建议补：en 语言快照断言、超长单位不换行断言、关键前景/背景对比度计算断言 |
| U07 | 唯一顶部入口、找不到锚点安全隐藏（2026-11-29 起没有「原位置」）、与状态条「系统状态」格各自独立开关、宿主React重挂、设置/弹窗、关闭入口、热更新及卸载 | topbar：「锚点缺失/形态不符：不挂载并 FATAL.rcAnchor=none」（:842，fail-closed 安全隐藏）、「React 挤位对账：根被移走后下一拍挪回操作组首子节点」（:928）、「header 节点更换：RO unobserve 旧锚、RO/MO 重锚新 header」（:1076）、「挂载后关总开关：DOM/观察器/订阅全撤不留残骸」（:1060）、「dispose：…全部撤净」（:856）；hooks：`overlay-resmon-hooks.test.cjs`「sysmonFaceHtml：顶栏挂不挂载都不再抑制状态条的「系统状态」格」、「syncSysmonChip：顶栏挂不挂载都走同一条路；关掉状态条的「系统状态」→ 还原」、「挂载态对账已删除」、「sysmonInterested：…两套互不相干」、「zuRcWantsSamples（真实实现）」；生命周期：`overlay-lifecycle.test.cjs`「config survives injection」「editing the status-bar System status card keeps the resource center V2 keys」；Tooltip body 级单例=tooltip :309 | S00-baseline（顶栏不存在、宿主 header 48px、原生按钮清单在位）、S41-disabled（根已撤、状态条与那一格不受影响）、S42-parallel（两个都开 → 只关状态条那一格 → 只关资源中心 → 两个都关；超集产物夹具全量四步全过，`evidence/accept-fixture-run-superset/full/`）；主窗口只读核验：顶栏与那一格同时存在（`evidence/independent-switch/live-2321/`）；热更新：真机已取证（报告 §5：`__zusageGen` 7→8、v498 运行中），计入 ZCode 级 | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「宿主 React 重挂」单测为模拟（:928/:1076），真实 React 重挂真机-only（报告 §6.3 明列夹具覆盖不到）；② 「卸载」无自动化用例，仅文档化流程（报告 §9：常规插件卸载移除注入、resmon-log/resmon-reports 为用户数据不删）；③ 回退到旧 sysmon 位置的分支（锚点缺失→legacy）单测只覆盖「安全隐藏」半边。建议补：发布包卸载后运行目录仅剩用户数据白名单的断言 |
| U08 | SVG尺寸一致、主题继承、键盘可达、语义aria、焦点还原；不生成不必要HTML/图表 | 主题继承=topbar :940（.zu-light 覆盖 + 宿主 --color-* 令牌，无 .zu-rc-light 死代码）；语义 aria=tooltip :309（tablist）、topbar :1092（menuitemradio/↑↓/Esc）、趋势点 aria-pressed（tooltip :592）；键盘可达=topbar :1092/:809；焦点还原=tooltip :491「焦点在 tip 内冻结重建」、settings :1001「焦点控件未提交值连续多次 sync 不被覆写」；不生成不必要 HTML/图表=tooltip :774「zuRcTipWants：关闭时零采样意愿」、:491 签名幂等（同数据不重建）、:645 dispose 无残留 | 截图肉眼核对：`01/02/03/17/21/24/32` 各图标按语义呈现（芯片/内存条/硬盘/双向箭头等）、无 Emoji；aria-selected/tablist 断言见 S16–S22 | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「SVG 尺寸一致（24×24 viewBox、1.7–1.8 stroke）」零断言——单测全部以 zuRcIcon 替身注入（topbar :249、settings :105），从未校验真实图标几何；② 「焦点还原」（关闭浮层后焦点回锚点）无显式用例。建议补：对真实 zuRcIcon 输出断言 viewBox/stroke-width；tooltip 关闭后焦点回到触发段的断言 |
| U09 | 报告预览/复制/导出/脱敏、日志关闭/预算/异常清理、迁移确认、A/B、外部探针手动取消 | `overlay-resmon-report.test.cjs`：段落齐全/未采集/无假 0（:138/:162/:176）、脱敏路径/URL/密钥（:195、补充形态 :430）、「报告出口恒过脱敏与转义」（:209）、A/B 模板（:220）、迁移预览/apply 白名单且补丁一律关/lagfix.settings.v1 只读（:235/:272/:329）、外部检测 fail-closed（:347/:455/:471）、日志行白名单（:396）；settings：报告子页+复制失败提示（:626）、导出主路径+Blob 回退（:1088）、迁移导入经 zuConfirm（:603）、F1/m-A/m-B 日志启停/预算/转发脱敏/8s 超时作废/拒答重试 3 次丢弃（:1213/:1249/:1291/:1309/:1342/:1375/:1401）、F3 探针 {timeoutMs:1000} windows-only 8s 超时（:1488）、rebaseline 取消路径（:1430）；`inject-resmon.test.cjs`：log-config 校验（:305）、log-append 拒写/脱敏/轮转 5MB/预算白名单清理/保留期/符号链接跳过/活动文件存活（:317/:330/:352/:400/:412/:423/:441/:451）、report-save 校验/wx 防覆盖/20 份上限/256KB（:467/:690/:705/:718/:724）、migrate-read 只读（:550）、probe 非 win32 拒/timeoutMs 校验/1s 频控（:591/:598/:747）、来源门（:633） | S34-report（子页+文本断言+返回钮，`34-report.png`；**复制/下载按钮未实际点击**——脚本注明避免剪贴板与下载副作用）、S35-benchmark（模板自称「不是测量结果」）、S36-migrate（无外部 lagfix 显「未检测到」）、S37-probe（非 Windows 显「不适用」）、S32-maintenance（`32-maintenance.png`）；P-report（脱敏全文 3577 字、含路径/URL=false） | 见验收报告 §6.2（主代理补） | PARTIAL | ① 「外部探针手动取消」无用例（只有超时与频控）；② 夹具未实际执行复制/导出动作（有单测路径覆盖，真机点击仍属 §6.2）；③ **肉眼发现疑似缺陷**：`32-maintenance.png`「宿主 / 上游参考」徽标显示字面 `v?</span>`——源码确认 `src/overlay/05-resmon-settings.js:722` 把 `+"</span>"` 写进了 `zuRcSetEsc(...)` 实参，关闭标签被转义成正文；建议修模板作用域并补断言「版本徽标文本不含标签残留」。另外 `evidence/tests/README.md` 全量回归对 Python 计 1646 例 0 失败、含 `test_resmon_tool.py` 16 例（匿名 basename/脱敏/只读边界） |

## 2. 现有功能回归与构建（计划 §现有功能回归与构建 拆项）

证据基线：`evidence/tests/README.md`（2026-11-29 04:00 最终构建：Node 143 文件 3490 例 = 3484 过 / 3 失败 / 3 跳过；Python 1646 例 0 失败 / 15 跳过；一致性检查全过）。3 个失败均已做基线对照并定性（见「基线对照」行）。

| 要求 | 证据 | 状态 |
|---|---|---|
| 运行现有全套（sysmon-client / inject-sysmon / overlay-sysmon / overlay-settings / lifecycle / turn-stats / bridge / remote-scope / speed / quota / git / subagent / tools / context / 安装及构建） | `evidence/tests/README.md` §结果：全量两套跑齐；本批新增 15 个测试文件与 20 余个既有文件增量（报告 §4.2） | PASS |
| 速度（实时/估算/完成）与用量 | `tests/test_token_rate.py`、`test_statusbar_rate.py`、`overlay-rate/speed-*.test.cjs` 全绿（含于全量）；V1 采样器逐字保留（`sysmon-client.cjs` 对 v497 基线 diff 仅 4 行空操作钩子，README §一致性检查） | PASS |
| 费用 / 额度 | `test_token_pricing.py`、`test_statusbar_cost.py`、`quota-*.test.cjs`、`model-puller.test.cjs` 全绿（含于全量）；`quota-client.cjs` 仅新增计量钩子（报告 §5） | PASS |
| 上下文 / 工具 / 子代理 / Git / 远端 | `test_context_queries.py`、`extension-*.test.cjs`、turn-stats/子代理套件、`overlay-git-*.test.cjs`、`test_remote_targets.py`、`overlay-remote-scope.test.cjs` 全绿（含于全量；git 活体 1 例波动见基线对照行） | PASS |
| 分享/导出/历史搜索、IME、浏览器/终端 | 既有套件含于全量、无新增失败（`evidence/tests/README.md`；无逐项新断言，属「未回归到」而非「回归通过」的弱证据，已如实标注） | PASS（弱） |
| 新增安装模块同步 | `tests/test_plugin_package.py` 增量：overlay 分片 21→31、`build_sysmon.py` 6 分片逐字节一致、`check_all.py` 收录（file :117/:141/:393）；`sync_plugin.py --check` + `--verify-manifests` 6 处清单一致 | PASS |
| 冷热模块 | 八模块热换既有测试全绿；本批 `sysmon-client.test.cjs` +216 行、帧门/热换 gen 回退（`overlay-resmon-store.test.cjs` :328/:346/:369）、采样意愿 V2 需求块（`overlay-resmon-hooks.test.cjs` :87/:104/:129） | PASS |
| pending | `test_pending_asar.py`、`test_pending_zip_patch.py` 含于全量 0 失败；本批冷文件 `inject-main.cjs` 部署写待重启标记、哈希一致（报告 §5） | PASS |
| 回滚证据 | 报告 §5/§9：运行目录留有 `.pre-resmon-v498-*` 与 `.inject-main.cjs.pre-resmon-v498-*` 基线备份（overlay 另有 v498f 上一版备份，已注明不是基线）；配置 schema v2 保留 V1 键。**未实际执行回滚演练** | PARTIAL |
| 只删除本插件拥有内容 | `inject-resmon.test.cjs` :412「deletes only whitelisted oldest files until under budget」、:724「never touches files outside the naming rule」、settings :589「仅重置本插件配置（不写 state.show）」；夹具收尾 RESTORE 逐字节恢复（`results.md` 末行） | PASS |
| 基线对照（先记录原版本失败基线，再比较） | `evidence/tests/README.md` §结果：`overlay-pill-theme` 2 例在基线主工作树同样 2 败（Chrome 158 环境红）；`overlay-git-geometry` 1 例基线单跑绿、本批 4 连绿后又红过——**报告自认「未做同一活体状态下新旧构建失败率对照」**（§10.10） | PARTIAL |
| fake clock 不代表真实耗时 | 30 分钟泄漏为真实时钟被动采样（报告 §7.3，`evidence/leak/`）；夹具 P-observe 为真实 rAF 12s（帧 n=1183）；A/B 为真实窗口 3×20s（§7.1） | PASS |

## 3. 安全与隐私（计划 §安全与隐私 拆项）

| 要求 | 证据 | 状态 |
|---|---|---|
| IPC 可信来源 | `inject-resmon.test.cjs` :633「untrusted sender gets no reply and no side effects」、:640 未知动作 ok:false 零副作用；来源门契约 `specs/resource-center-interfaces.md` §C（主窗口+本地宿主页，远端/外部页面不可达） | PASS |
| 任意路径 / 命令拒绝 | report-save 拒非法文本（:467）、report/log 根目录符号链接拒写/整体跳过（:388/:441）、probe 非 win32 永不 execFile（:591） | PASS |
| 字段校验 | log-config 逐字段校验（:305）、probe timeoutMs 50–2000 先校验后 spawn（:598）、report-save 1B–256KB（:718）、帧门 gen/seq 非有限数丢帧（`overlay-resmon-store.test.cjs` :328） | PASS |
| 输出限额 | log-append 条数/单行长度上限（:317）、帧门 256KB 整帧丢弃（store :346）、转发批次有界（settings :1249）、报告 256KB（:718） | PASS |
| 进程超时和取消 | probe timeoutMs + 渲染端 8s 兜底（settings :1488）、调用纪律「超时兜底结算即清 + unref、dispose 后无在途回调」（`resource-center-interfaces.md` §C 末）、serve 进程 spawn/finish 记账（:650） | PARTIAL |
| 目录扫描边界 | lagfix-scan 只读且读不到即 null（:489/:522）、预算清理只碰白名单文件名（:412/:724） | PASS |
| 日志白名单/日期/符号链接/活动文件/竞态/权限 | 轮转 5MB（:400）、预算清最旧白名单（:412）、保留期 10 分钟内存活（:423）、活动文件超预算也存活（:451）、同秒防覆盖 wx 临时文件（:690/:705）。**Junction（Windows reparse point）无独立用例，win32 probe 未实机**（报告 §10.5） | PARTIAL |
| 匿名标识与脚本 basename | `tests/test_resmon_tool.py` :38 `test_mask_keeps_only_basename_and_truncates`、:45 嵌套路径打码；log-append 绝对路径（含带空格段）替换占位符（inject :330/:352） | PASS |
| 报告脱敏（正文/密钥/URL/完整路径不得出现） | report :195/:209/:430/:448（出口恒过脱敏、迁移旧值先脱敏再转义）；夹具 P-report 全文含路径/URL=false | PASS |
| 不自动联网诊断或开 CDP | 源码 grep：`src/overlay/05-resmon-*.js`、`05-perf-*.js`、`src/sysmon/*.cjs` 无 fetch/WebSocket/XHR（唯一 http 命中是脱敏正则 `05-resmon-report.js:105`）；probe 为本地 WM_NULL 且 win32-only；规格出处 `plans/02-architecture-metrics.md:91`、`plans/04-implementation-goal.md:46`。属静态核对，无专门用例 | PASS（静态） |
| 不擅自修改用户运行目录 | migrate-read「reads once, never writes」（:550）、迁移 apply 只写白名单且 lagfix.settings.v1 永不写（report :272/:329）、恢复默认仅重置本插件配置（settings :589）、写入仅限白名单 resmon-log/resmon-reports；夹具收尾 RESTORE 逐字节恢复 | PASS |
| 不卸载外部插件 | 外部 lagfix 检测只读 fail-closed（report :347/:455/:471）、迁移需用户自行停用/卸载后确认导入且补丁一律关（settings :603、report :272、报告 §9）、设置页文案「不自动停用或卸载外部插件」（`05-resmon-settings.js:725`） | PASS |

## 4. 汇总

| 状态 | 条数 | 用例 |
|---|---|---|
| PASS | 0 | — |
| PARTIAL | 9 | U01–U09 全部（缺口见各格与 §6） |
| FAIL | 0 | — |
| BLOCKED | 0 | —（真机-only 子项单列如下，不拖垮整条） |
| NOT_RUN | 0 | —（夹具级 S14/S15/S40 三场景 NOT_RUN 已归入 U06/U07 对应真机-only 子项） |

「现有功能回归与构建」12 项：10 PASS（1 项弱）+ 2 PARTIAL（回滚演练未执行、基线失败率对照未做）。「安全与隐私」12 项：10 PASS + 2 PARTIAL（探针手动取消无用例、Junction 无独立用例）。

只能在真机验的子项（夹具 47 PASS 不能替代，均待验收报告 §6.2）：

| 子项 | 需要的操作 |
|---|---|
| 真实标题栏像素几何（28px/32px 内容盒、不遮原生按钮、no-drag） | 真机截图 + 量测（报告 §6.1 已有部分只读核验，§6.2 需全场景断言） |
| 宿主 React 重挂（真实切分栏/切会话后顶栏回挂） | 真实窗口内切换分栏并观察根节点回位 |
| 多窗口订阅并集 | 开第二窗口；依赖 `inject-main.cjs` 冷文件完全重启生效（报告 §10.2） |
| 远端整窗不挂载（S40） | 需远端 SSH 分栏 |
| S14 stale / S15 unavailable | 真实停采 26 秒；冷文件重启后读能力表 |
| DPI 100/125/150/200、长标题、侧栏、分屏、全屏、宿主最小宽度、1920/1440/1280 档 | 系统缩放与窗口形态逐档截图核对折行/折叠 |
| 深浅色跟随系统（prefers-color-scheme）与对比度实测 | 切换系统外观实测（夹具用 `__zuSetTheme` 模拟） |
| 热更新后顶栏重建、卸载链、win32 探针 | 热文件部署取证（部分已完成 §6.1/§5）、卸载插件验证、Windows 实机 |

## 5. 测试缺口（弱断言与未测子项 → 建议补的用例）

1. **维护页版本徽标疑似真实缺陷（本次肉眼核对发现）**：`evidence/accept-fixture-run/shots/32-maintenance.png` 中「宿主 / 上游参考」右侧徽标显示字面 `v?</span>`；源码 `src/overlay/05-resmon-settings.js:722` 的 `+"</span>"` 被写进 `zuRcSetEsc(...)` 实参，闭合标签被转义成正文。建议：修模板作用域，并补断言「版本徽标 textContent 匹配 /^v[0-9?]+$/ 且不含 `<`/`>`」。
2. **明细排序无交互用例**（U04）：建议补——点击 Electron 进程表头「CPU」→ 行序按该列重排、再点恢复原序。
3. **SVG 图标几何零断言**（U08）：单测全用 zuRcIcon 替身。建议补——对真实图标 helper 输出断言 `viewBox="0 0 24 24"` 与 stroke-width ∈ [1.7,1.8]。
4. **A/B 配对与单范围退化**（U01）：建议补——仅启用 system+plugin 时 A/B 渲染断言（帧/任务双值）+ 只剩一范围时退化为单值的断言与夹具截图。
5. **指标数量档 1/3/6**（U02）：建议补——参数化启用 1/3/6 项，断言密度档与 +N 计数。
6. **深浅色对比度无实测**（U06）：建议补——夹具对关键前景/背景色对跑 WCAG 对比度计算，断言 ≥4.5:1。
7. **长单位与数字稳定占位**（U06）：建议补——注入 `12345.6 MB/s` 类超长值，断言不换行、段宽稳定（tabular-nums 生效）。
8. **英文文案仅一处单测**（U06）：建议补——`lang=en` 下顶栏标签与 Tooltip 标题快照断言。
9. **外部探针手动取消**（U09）：建议补——探测进行中点取消 → 不回写结果、状态行复位、无在途回调。
10. **浅色 × A/B 皮肤交叉**（U05）：建议补——浅色主题下 A/B 皮肤渲染快照断言。
11. **THIRD_PARTY_NOTICES 无显式断言**：验收报告 §3 把 `test_release_tool.py` 列为「源许可与共存迁移」证据，但该测试（本批实际无增量，git diff 为空）与 `THIRD_PARTY_NOTICES.md` 无任何直接断言；「不进插件包」目前仅由白名单文件集间接保证。建议补——发布包文件集显式断言不含 `THIRD_PARTY_NOTICES.md`。
12. **回滚演练与基线失败率对照未做**（回归表）：建议在真机验收轮补一次「备份放回 + 重启 → v497 行为」演练，并对 `overlay-git-geometry` 做同活体新旧构建各 N 次的失败率对照。
