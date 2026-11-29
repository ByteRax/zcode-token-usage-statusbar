# 08 · 五分类设置与配置 schema v2 冻结草案

依据：demo/index.html（NAV/displaySettings/resourceSettings/observeSettings/optimizeSettings/maintenanceSettings/renderSettings/openSettings/openReport/setVal/modeSet/restore/move/switchHTML/selectHTML/numHTML/setting/preview/expandedHelp 逐行）、designs/26–39、plans/01「五分类设置」、plans/02 §5、plans/03 §5–6、plans/05 U05/U09、src/overlay 00/06/09 分片现状、.zcode/rules/overlay-ui.md §2/§4、specs/statusbar-system-status.md「设置页」。

## 1. 配置 schema v2 键表（`zusage3.sysmonCfg`，schemaVersion:2）

总开关不在本对象：`state.show.sysmon`（`zusage3.show` 内，00:688 默认 0）在设计当时被定为唯一主开关，默认关（2026-11-29 已改：生产总开关是 `sysmonCfg.enabled`，与这一格各自独立）。demo 的 `enabled` 键映射到它，不落 sysmonCfg；demo 的 `theme` 键不迁移（生产配色全走宿主 `--color-*`，见 overlay-ui §2）。

| 键路径 | 类型 / 取值 | 默认 | 归属分类 | 采集重建 | 说明与校验 |
|---|---|---|---|---|---|
| schemaVersion | 1\|2 | 读入缺省按 v1 迁移，写回恒 2 | — | 否 | 非 1/2 视为损坏整体归一 |
| location | `header`\|`legacy` | header | 显示 | 是（挂载点） | demo 同名；非法回 header |
| skin | `A`\|`B`\|`C` | C | 显示 | 否 | demo 同名；非法回 C |
| format | `auto`\|`full`\|`compact`\|`minimal` | auto | 显示 | 否 | 沿用 v1 键；auto 随窄宽档位降级 |
| enabledScopes | string[] ⊆ [system,electron,plugin]，≥1 项 | 三项全开 | 显示+采集 | 是 | demo `scopes`；去重、过滤白名单、空则回 `[system]` |
| activeScope | ∈ enabledScopes | system | 显示 | 否 | 不在集内回 enabledScopes[0] |
| compareScopes | 2 元素、不重复、∈ enabledScopes | [system,electron] | 显示 | 否 | demo `pair`；<2 时按 enabledScopes 顺序补齐（demo normalize 同款） |
| metricOrder | string[]（11 项白名单） | 注册表默认序 | 显示 | 否 | 去重、剔非法、缺项按注册表补尾 |
| metricPriority | {id: high\|normal\|low} | cpu/memory/performance=high，storage/network/gpu=normal，其余 low | 显示 | 否 | 非法枚举回注册表默认 |
| metrics | {11 键: bool} | cpu/memory/storage/network=true，diskIo/gpu/temperature/battery/processes/uptime/performance=false | 显示意愿 | 否（顶部展示门；详情有需求才采集） | 旧 `mem→memory`、`disk→storage` 映射，旧三项开关保留 |
| autoCollapse | bool | true | 显示 | 否 | demo `collapse`；false 仍走强制安全降级 |
| alertPriority | bool | true | 显示 | 否 | demo `alertFirst`；只提高折叠保留等级不改用户序 |
| warnColors | bool | true | 显示 | 否 | 沿用 v1 |
| thresholds.cpuWarn/cpuCrit | int 1–100 | 80/90 | 显示（着色判定） | 否 | 沿用 v1 扁平键；warn≥crit 关系非法回退旧值（见 §4） |
| thresholds.memWarn/memCrit | int 1–100 | 85/90 | 显示 | 否 | 同上 |
| thresholds.diskFreeWarn/diskFreeCrit | int 0–100 | 15/10 | 显示 | 否 | 磁盘**可用率**，warn≤crit 非法回退 |
| thresholds.warnMs/badMs | int 1–4999 / 2–10000 | 50/100 | 显示（帧告警） | 否 | 性能独立阈值；warnMs≥badMs 非法回退 |
| thresholds.batteryLow | int 1–99 | 20（待验证 §9） | 显示 | 否 | 电池低量告警；demo 无此键，按 plans/02 §5「电池低量告警」补 |
| sampling.cpuMemSec | int 2–60 | 5 | 资源监控 | **是** | v1 `intervalMs`（ms）÷1000 迁移 |
| sampling.netSec | int 2–60 | 2 | 资源监控 | 是 | demo netInterval；计数器差分 |
| sampling.diskCapSec | int 30–600 | 60 | 资源监控 | 是 | v1 `diskIntervalMs` 迁移 |
| sampling.dirScanSec | int 60–600 | 120 | 资源监控 | 是 | demo storageInterval；异步限额目录扫描 |
| sampling.gpuSec | int 3–60 | 5 | 资源监控 | 是 | 能力检测后执行 |
| sampling.tempSec | int 5–120 | 10 | 资源监控 | 是 | 传感器可访问时采集 |
| sampling.batterySec | int 10–600 | 30 | 资源监控 | 是 | 无电池设备标不适用 |
| history | bool | true | 资源监控 | 是（ring 缓存） | 有界内存 15 分钟，不默认长期落盘 |
| projectVol / systemVol | bool | true/true | 资源监控 | 是（磁盘目标） | 沿用 v1；APFS 共享容器去重 |
| observe | bool | true | 性能观测 | 是（observer 链） | 只读总开关；关=依赖实时观测的保护暂停 |
| observe.collectSec | 1\|3\|5\|10\|30 | 5 | 性能观测 | 是 | demo `collect`；帧窗口恒真实 30 秒 |
| observations.* | bool ×15 | frame/longtask/laf/lafCtx/dom/scroll/input/session/older/switch/pane/browser/internal=true；**timer/anchor=false（实验默认关）** | 性能观测 | 是 | 键：帧 frame、提交 longtask→合并进 frame 口径、长任务 longtask、LoAF laf、长帧上下文 lafCtx、DOM dom、滚动 scroll、输入 input、多会话 session、补页 older、切换 switch、侧栏回前台 pane、浏览器 browser、插件插桩 internal、T1 定时器 timer、锚点 anchor |
| protectionMode | `observe`\|`balanced`\|`custom` | observe | 性能优化 | 是（patch 链） | demo `mode`；=observe 时强制 patches 全 false（demo normalize） |
| patches.* | bool ×13 | 全 false | 性能优化 | 是 | 9 常规：throttle/adaptive/switchGuard/hidden/bigSession/mask/paneSwitch/paneHold/refocus；4 实验：pace/cv/quiet/backfill（默认关）；T1 不在此（归 observations.timer） |
| customPatchSnapshot | {patchId:bool} | 与 patches 同步的副本 | 性能优化 | 否 | demo `customPatch`；离开 custom 前 modeSet 存快照，patch.* 变更即同步并置 custom |
| throttleMs | int 30–1000 | 120 | 性能优化 | 是 | 基础通知窗口；不与插件消费预算串联 |
| diagnostics.log | bool | false | 维护诊断 | 是（日志链） | 默认关；只记录必要指标及匿名事件 |
| diagnostics.logBudgetMB | 20\|50\|100\|200 | 50 | 维护诊断 | 是 | 白名单清理；非法枚举回 50 |
| diagnostics.retentionDays | int 1–30 | 14 | 维护诊断 | 是 | demo `retention`；实际按安全清理规则 |
| （非持久） | — | — | 维护诊断 | — | 当前日志大小/文件数、能力矩阵、外部 lagfix 检测为运行时只读展示，不进 config |

归一化次序（demo `normalize()` 0 基线）：先白名单过滤→不变式修补（scopes/active/pair/order/skin/mode→patch 联动）→数值 clamp。00 分片 `normalizeSysmonCfg`（00:170–196）扩展为 v2 双版本分发：`raw.schemaVersion!==2` 先走 v1 迁移（§2）再归一。

## 2. 兼容迁移

### 2.1 v1→v2（读时归一，不重置旧配置）

v1 对象形如 `{metrics:{cpu,mem,disk}, format, intervalMs, diskIntervalMs, warnColors, projectVol, systemVol, thresholds:{cpuWarn…}}`。迁移规则：

1. `metrics.mem→metrics.memory`、`metrics.disk→metrics.storage`，`cpu` 原名保留；三项旧值原样带走，**新增 8 项一律按默认（不强开）**。
2. `intervalMs→sampling.cpuMemSec=clamp(round(ms/1000),2,60)`、`diskIntervalMs→sampling.diskCapSec`；其余 sampling 新键取默认。
3. `thresholds` 六键原样保留；`warnMs/badMs/batteryLow` 新增取默认。
4. `format/warnColors/projectVol/systemVol` 原样；其余 v2 新键全部取默认（observe=true 只读、patches 全 false、diagnostics 全关）——「旧格式/频率/阈值/卷配置不重置，新增项不擅自强开」（plans/02 §5）。
5. 迁移在内存完成后才 `persistSysmonCfg` 写回 `schemaVersion:2`；写失败不影响本次运行（下次再迁）。

### 2.2 旧 lagfix 配置迁移表（plans/03 §5，需用户显式授权，预览后逐条确认）

| 上游字段 | 目标 v2 键 | 迁移状态 |
|---|---|---|
| observe | observe | 可导入（按上游值） |
| throttleMs | throttleMs | 可导入（clamp 30–1000） |
| throttleOn | patches.throttle | 需验证：仅**预览**，不自动开启，用户显式启用 |
| adaptiveOn/switchGuardOn/hiddenSkipOn/maskOffOnScroll/paneSwitchGuardOn/paneHoldOn/refocusGuardOn | patches 对应项 | 同上——一律导入为「关」，等用户逐项启用 |
| bigSessionOn | patches.bigSession | 导入为「关」+ 风险提示（目录语义需显式选择） |
| scrollDiagOn/sessionDiagOn/inputLagOn/lafDiagOn/lafCtxOn/paneDiagOn/switchDiagOn | observations.scroll/session/input/laf/lafCtx/pane/switch | 可导入 |
| loadOlderPaceOn/turnContentVisOn/panelQuietOn/switchBackfillPageOn | patches.pace/cv/quiet/backfill | 导入为「关」（实验默认关，A/B 达标才可启用） |
| timerDiagOn | observations.timer | **保持关**（实验，不导入值） |
| logMaxMB / warnMs / badMs / collectSec | diagnostics.logBudgetMB / thresholds.warnMs / badMs / observe.collectSec | 可导入（clamp+枚举校验） |
| badgeText / badgeMode | — | 不导入（旧角标语义，不覆盖 A/B/C 皮肤） |
| autoUpdateCheckOn / lagfix.update.v1 | — | 不导入为自动联网；复用目标插件更新器 |
| loadOlderPageLimitOn / badgeVisible | — | 已退役，不恢复，迁移表注明「已退役」 |

原则：不导入无关字段；不自动开启任何宿主补丁；迁移只写 sysmonCfg，不卸载、不改外部插件（plans/03 §4–5）。

## 3. 面板落位结论

**结论：在现有 ⚙ 面板新增一个分区 `resmon`（「资源与性能」，group 归 `data` 或新组），分区内左/顶部放五个子 Tab，不放五个独立分区导航项。**

理由：
1. plans/01 明文「使用现有插件设置面板与路由；Demo 的居中分类窗只是信息架构预览，实际优先复用项目既有 panel，不另建竞争的全局弹窗」。
2. 现有 `ZU_SECTIONS` 已 10 项、三组导航（06:2280–2302）；再加 5 项到 15 项会破坏三组信息架构，且窄于 620px 时 icon rail 仅 52px 宽（06:1254），5 个新图标无标签不可辨识。
3. 「高度只收紧不放大」（overlay-ui §2）：五个独立分区内容高度差异极大（显示设置含 11 行排序卡 vs 观测 15 行开关），单分区 + 子 Tab 内滚动可控；外层导航保持稳定。
4. 兼容做法：外层 `zusage3.sec`（LS.sec，00:89）只持久化 `resmon` 一个值，子 Tab 另存新键 `zusage3.resTab`（枚举 display/resources/observe/optimize/maintenance，非法回 display），不污染 sec 的分区白名单语义；`activateSettingsSec`（09:52）对 `resmon` 分区额外恢复子 Tab。
5. 窄于 620px：外层 nav 收 icon rail 照旧（06:2687 `panel.offsetWidth<620`）；分区内五个子 Tab 降为顶部横向滑动 Tab（plans/01「允许分类条横向滑动，主内容无横向滚动」；design 38 证明窄窗下分类仍可横向排列）。
6. 子页（报告/A-B 模板/探针/迁移预览）：demo `openReport` 隐藏左导航、换标题、内容整换 + 「返回维护诊断」（demo backSettings 分支）。生产对应：分区 body 内覆盖一层子页（`.zu-settings-card` 同款卡），**不隐藏外层 nav**；返回按钮恢复 maintenance 子 Tab 与滚动；焦点返回触发按钮（demo 返回给 header 关闭按钮，生产改进为回触发按钮，Escape 亦然）；打开时保存并恢复分区 body scrollTop（demo renderSettings 的 scroll 保留语义，06 buildPanel:2519–2520 同款先取 scrollTop）。

## 4. 逐分类实现规格

行模板沿用 06 分片范式：`.zu-settings-card` + `settingRow`（开关/下拉）+ `.zu-syscfg-*`（数字框/组合行/阈值表/行内红字）；demo `setting(name,desc,control,help,state)` 的四要素映射为：名称 + ⓘ 帮助按钮（`data-help`）+ 状态标签 + desc 说明。全部文案 `L("中文","English")`。

### 4.1 显示设置（displaySettings / design 26·27·38·39）

| 控件 | 类型 | 写入 | 禁用条件 |
|---|---|---|---|
| 启用资源与性能中心（关闭后清除新增采集、观测及宿主补丁，保留配置） | switch | `sysmonCfg.enabled`（2026-11-29 起；设计当时写的是 `state.show.sysmon`） | — |
| 展示位置（顶部内嵌；旧入口作为兼容位置） | select header/legacy | location | 主开关关 |
| 资源监控皮肤 A 双层融合/B 单行融合/C 范围切换（默认） | 皮肤卡×3 + 实值预览 | skin | 主开关关 |
| 显示模式（皮肤不变；按实际容器宽度降级） | select auto/full/compact/minimal | format | 主开关关 |
| 整机系统 / ZCode Electron / 插件自身（仅可归属资源，不冒充独占 CPU/内存） | switch×3 | enabledScopes | 主开关关；仅剩一范围时该行禁用 |
| 当前监控范围（C 皮肤；顶部范围切换实时生效、不重采样不清历史） | select | activeScope | 主开关关或 skin≠C |
| 融合范围（A/B 皮肤且 ≥2 范围；仅顶部展示两个，第三范围仍在详情） | select 配对枚举 | compareScopes | 主开关关或范围<2 |
| 自动折叠（空间不足时保留原生工具栏操作） | switch | autoCollapse | 主开关关 |
| 危险指标优先（仅提高折叠保留等级，不改用户顺序） | switch | alertPriority | 主开关关 |
| 指标排序与显示 · n/11 | 拖拽行×11（grip+图标+名称+适用标签[仅系统/能力检测/窗口/任务/多范围]+优先级下拉+显示开关） | metricOrder/metricPriority/metrics | 主开关关（draggable 同步） |
| 全部启用 / 恢复默认 | 按钮 | metrics 全 true / metrics+priority+order 回默认 | 主开关关 |
| 键盘辅助排序：指标下拉 + 上移/下移 | select+按钮×2 | move(id,±1)，移动后 select.value 保持当前项 | 主开关关 |

皮肤预览 `preview(skin)`：生产版**不用演示数字**——CPU/内存/存储取真实采样帧（无帧或采集中显 `—`，不可用显 `—`+原因），A 双行两范围、B 单行对照、C 单范围+范围名；复用 06 `sysmonPreviewHtml`「真实采样、无帧加采集中尾注」范式（06:2457）。

拖拽：demo HTML5 DND（dragstart/dragover/drop/dragend + `.drop` 高亮）；生产沿用 06 `barOrderSettingsHtml` 的「仅手柄行可拖、交互控件排除」纪律 + 09 syncPanel 行序漂移整卡重建（09:2021–2022）。

### 4.2 资源监控（resourceSettings / design 28）

| 控件 | 类型 | 写入 | 范围/默认 |
|---|---|---|---|
| CPU/内存（系统和 Electron 共用调度） | 数字框+秒 | sampling.cpuMemSec | 2–60，5 |
| 网络/磁盘 I/O（计数器差分；重置不填 0） | 数字框+秒 | sampling.netSec | 2–60，2 |
| 系统磁盘容量（文件系统容量，不扫描目录） | 数字框+秒 | sampling.diskCapSec | 30–600，60 |
| 应用/插件存储（低频、异步、限额目录扫描） | 数字框+秒 | sampling.dirScanSec | 60–600，120 |
| GPU（能力检测后执行） | 数字框+秒 | sampling.gpuSec | 3–60，5 |
| 温度（传感器可访问时采集） | 数字框+秒 | sampling.tempSec | 5–120，10 |
| 电池（无电池设备标记不适用） | 数字框+秒 | sampling.batterySec | 10–600，30 |
| 项目卷（当前本地项目所在卷优先）/ 系统卷（APFS 共享容器不重复求和） | switch×2 | projectVol/systemVol | true |
| 历史趋势（有界内存 15 分钟；不默认长期落盘） | switch | history | true |
| 颜色告警（识别状态不只依赖颜色） | switch | warnColors | true |
| CPU 使用率 / 内存使用率（达到阈值告警）、磁盘可用率（低于阈值告警） | 预警+危险数字对×3 | thresholds | 80/90、85/90、15/10 |
| 当前能力（只读） | 状态行×4 | — | 生产按真实 capability：可用/部分/不可用/按能力 |

阈值非法回退范式（06 `sysThresholdIssues` 00:505 + 06:2459–2463 + 09:2043–2055）：change 后先归一 clamp，再判关系非法（cpuWarn≥cpuCrit、memWarn≥memCrit、diskFreeWarn≤diskFreeCrit、warnMs≥badMs）——非法候选**不写入、不悄悄交换**，回填原生效值 + 行内红字 `.zu-syscfg-therr` + 输入框红边 `.zu-syscfg-bad` + toast「阈值关系无效，已保留原生效值」（demo setVal 同语义）；合法写入回填 clamp 后实际值（HTML min/max 不拦键入）。

### 4.3 性能观测（observeSettings / design 29）

| 控件 | 类型 | 写入 | 禁用条件 |
|---|---|---|---|
| 启用性能观测（关闭后暂停依赖实时观测的自适应补丁） | switch | observe | 主开关关 |
| 采样间隔（观测聚合周期；帧窗口始终为真实 30 秒） | select 1/3/5/10/30 秒 | observe.collectSec | !observe |
| 帧 P95 预警/危险（统一阈值；不以历史峰值永久告警） | 数字对 + ms | thresholds.warnMs/badMs | !observe（demo不禁用数字，仅语义挂起；生产按 !observe 禁用更一致） |
| 观测与归因 15 项：帧间隔/投影提交、主线程长任务(≥50ms Long Task)、长帧来源 LoAF(≥100ms)、长帧上下文、DOM/JS Heap、滚动诊断(滚动后200ms)、输入延迟(按键到下一rAF，不记录字符)、多会话归因、历史补页(最近10次 loadOlder)、会话切换、侧栏与回前台、浏览器面板(仅选中 guest 结构)、插件任务插桩、第三方定时器归因(实验·默认关)、滚动锚点诊断(新增·默认关) | switch×15 + ⓘ帮助 + 「实验」状态标签 | observations.* | 主开关关或 !observe（依赖链逐项灰） |
| 底部 info | 提示 | — | 只读观测的 loadOlder 包装同样需身份验证和冲突保护；观测开关不代表所有平台数据均可用 |

隐私承诺文案固定：不读会话正文、不改消息、不上传日志（分区副标题，design 29）。

### 4.4 性能优化（optimizeSettings / design 30·31·33）

| 控件 | 类型 | 写入 | 禁用/状态 |
|---|---|---|---|
| 三预设卡：仅观测（默认·不接管宿主）/均衡（已验证常规策略）/自定义（逐项启用） | preset 卡×3 | protectionMode（modeSet） | 主开关关 |
| 冲突横幅（检测到外部 zcode-lagfix；新增宿主补丁暂停，原插件配置不被修改） | warn info | — | 外部 lagfix 联合检测命中时显示 |
| 基础通知窗口（30–1000ms；不与插件消费预算串联） | 数字框+ms | throttleMs | !patches.throttle 或 mode=observe |
| 9 常规：渲染通知合并/卡顿自适应节流/切换会话保护/后台降频/大历史会话保护/滚动遮罩优化/侧栏开合保护/面板常开保护/回前台保护 | switch + ⓘ + 状态标签 | patches.* | mode=observe 全禁；冲突全禁并标「冲突暂停」；adaptive/switchGuard/hidden/quiet 依赖 !patches.throttle 禁用；adaptive 另依赖 !observe |
| 4 实验（默认关闭）：大会话翻页降频/长回合渲染减负/面板进一步合并/切换后大页补页 | switch + ⓘ + 状态标签 | patches.* | 同上；quiet 另依赖 !patches.paneHold |
| 说明 info | 提示 | — | 正式版需验证当前 ZCode 版本与补丁身份；实验只有 A/B 达标后才允许推荐 |
| 一键还原新增宿主补丁 | 按钮（zuConfirm 确认） | restore()：mode→observe、patches 全 false、customPatch 同步 | — |

状态标签生产口径：demo「未启用/模拟已应用」→ 生产读 Patch Registry `appliedState`（applied/disabled/conflict-paused/failed，plans/03 §4），「冲突暂停」仅在 conflict 场景；「配置启用 ≠ 已生效 ≠ 有收益」标签分层展示。

### 4.5 维护诊断（maintenanceSettings / design 32·34–37）

| 控件 | 类型 | 说明 |
|---|---|---|
| 当前模式 / 宿主与上游参考（ZCode 4.x · lagfix v0.4.5 参考提交固定）/ 外部 lagfix 检测（不自动停用或卸载外部插件） | 只读状态行×3 | 运行时检测（登记/asar marker/window.__lagfixObs/方法包装联合，fail closed） |
| 持久诊断日志（默认关闭） | switch | diagnostics.log |
| 日志预算（白名单清理，不删活动日志或其他插件文件） | select 20/50/100/200 MB | !log 禁用 |
| 保留天数（默认 14 天） | 数字框 1–30 | !log 禁用 |
| 当前日志大小 | 只读 | 真实统计，未启用显「未启用」 |
| 诊断报告[查看] | 按钮→报告子页 | 预览/复制/下载脱敏文本（复用 demo reportText 结构，数值全真实） |
| A/B 性能对比[预览] | 按钮→A/B 子页 | 验收模板表（帧P95/长任务/CPU增量/补页/锚点漂移 × A原版/B仅观测/C常规保护/D单项实验），「待实测」占位不伪造 |
| 外部响应探针[说明] | 按钮→探针子页 | Windows WM_NULL 手动、有超时/取消；macOS/Linux 不适用说明 |
| 导入 lagfix 配置[预览迁移] | 按钮→迁移子页（zuConfirm 授权） | §2.2 映射表 + 「不卸载外部插件，不自动开启任何宿主补丁」 |
| 还原宿主行为[还原] | 按钮（zuConfirm） | 与性能优化一键还原同 action |
| 恢复默认设置[重置] | 按钮（zuConfirm） | 仅重置本插件新增配置，不动既有状态条配置 |
| 更新 / 反馈（由宿主插件管理） | 只读行 | 复用目标插件更新器，不接第二个更新器 |

## 5. 帮助文案表（ⓘ 展开「做什么/不做什么/代价/生效状态」）

demo `setting()` 的 help 展开内容取 PATCH[2]/OBS[2] 第三列，已含「做什么+不做什么/代价」两要素；生产补第四要素「生效状态」（动态读 appliedState）。权威长表直接引用 plans/03 §2/§3 表（9 常规 + 4 实验 + T1）与 plans/03 §1 表（15 观测项），此处冻结为设置页 ⓘ 文案源，另加每项尾缀：

- 常规 9 项尾缀「生效状态：仅在本插件注册包装成功后显示已应用；外部 lagfix 存在时全部暂停。」
- 实验 4 项尾缀「默认关闭；A/B 收益与正确性门禁通过前不推荐启用。」
- T1（observations.timer）尾缀「只读观测：不改调度、参数、返回/异常/clear 语义；关闭后恢复原定时器。」
- 15 观测项尾缀「只读；不读会话正文、按键字符、URL 或完整路径。」
- 阈值/采样/皮肤等无 ⓘ（说明已在 desc）。

## 6. 钩子清单（供集成者；行号为当前检出）

| 位置 | 动作 |
|---|---|
| src/overlay/00-boot-state-i18n.js:89 | `LS` 增 `resTab:"zusage3.resTab"`（sysmonCfg 已在） |
| 00:170–196 | `normalizeSysmonCfg` 扩 v2：入口判 `raw.schemaVersion===2`，否则走 v1 迁移分支（§2.1）；迁移纯函数放新分片供测试 |
| 00:198 | `persistSysmonCfg` 不变（写 `state.sysmonCfg` 全量 JSON） |
| src/overlay/06…:2270–2302 | `ZU_SECTIONS` 增 `{id:"resmon",group:"data",zh:"资源与性能",en:"Resources & performance",icon:<monitor path>}`（加在 stats 前） |
| 06:2308–2327 `secOpen/navHtml` | 不改（data-sec 通用）；分区 HTML 由 buildPanel 拼接 |
| 06:2441–2516 `sysmonSettingsHtml` | 保留为 v1 三指标卡（向后兼容期）或迁入 resmon 资源监控子 Tab（建议迁入，卡片复用，删除旧位置避免双卡） |
| 06:2546 | buildPanel 内 `sysmonSettingsHtml()` 处改为 `resmonSectionHtml()`（新分片函数，输出 `<section data-sec="resmon">` 五子 Tab + 当前子 Tab 内容），旧 sysmon 卡从 display 分区移除 |
| 06:2682–2687 `syncSettingsScroll` | 不改（<620 icon rail 通用） |
| 06:3354–3365 storage 监听 `LS.sysmonCfg` 分支 | 增 `resTab` 键分支：归一后 `state.resTab` 更新 + `syncPanel()`（sysmonCfg 分支已含 syncPanel 调用，复用） |
| src/overlay/09…:52–83 `activateSettingsSec` | `cur==="resmon"` 分支：读 `zusage3.resTab` 渲染子 Tab 激活态；离开时若有子页打开先关闭 |
| 09:2003–2055 `syncPanel` | sysmon 回填段后增 resmon 回填段（所有 `.zu-rc-*` 控件按 state.sysmonCfg 回填 + 阈值红字重算，同 2043–2055 范式） |
| 09:2563+ panel change 委托 | 增 `.zu-rc-*` 分支（写 state.sysmonCfg → `normalizeSysmonCfg` → `persistSysmonCfg()` → `sysmonWantRecalc(true)` → `renderAll(false)`+`sysmonApplyFace()`，照 2619–2645 既有四连范式）；补丁开关分支同步 `customPatchSnapshot` 并置 custom |
| 09:2301–2308 nav click | 不改（通用 data-sec 分发）；子 Tab 点击加 `.zu-rc-tab` 分支：写 `zusage3.resTab` + 局部重渲染（保持滚动） |
| 09:2514–2535 gear open | 2520 `sysmonWantRecalc()` 已覆盖采样订阅；观测/补丁运行态查询挂同处（打开分区才拉 appliedState） |
| 09:3025–3038 mousedown 外点/Esc | 子页层归入 `inModal` 白名单类名，避免点子页内部被当面板外关闭 |
| 确认弹框 | 还原/重置/迁移授权一律 `zuConfirm`（overlay-ui §4：禁 window.confirm，复用 `.zu-compact-dlg` 类） |

**新代码落点：新分片 `src/overlay/05-resmon-settings.js`（进程级，字典序在 `05-project-open-folder.js` 之后、`05-status-rotator-runtime.js` 之前）。** 内容：指标/观测/补丁注册表常量、v2 归一化与迁移纯函数、五分类 HTML 构建纯函数（入参 cfg/frame，无实例闭包依赖）、子页 HTML。不放实例级 11 分片的理由：①设置 HTML 是纯字符串构建，不依赖 slot/panel 实例态，进程级可在 buildPanel、syncPanel、Tooltip 报告入口、CLI/JSON 快照多处复用（08 分片 bridge/09 分片面板都只需读同一组函数）；②04- 前缀七文件已确立「进程级纯函数分片」先例；③11 分片职责是精简 chip 渲染，混入会让 214KB→更大的单文件更难切片测试。事件处理函数（点击/拖拽/键排）仍按现有纪律放 09 分片委托（panel 级委托重建不丢监听）。同步修改：`scripts/build_overlay.py` 无需登记（按目录拼接，核对 `_CLOSURE_ANCHORS`）；`sync_plugin.py` 无需新登记（分片参与构建产物）。

## 7. 命令与维护入口

- 新增 `plugins/zcode-token-usage-statusbar/commands/resource-monitor.md`：frontmatter 仅 `description` + `argument-hint`（`tests/test_command_frontmatter.py` 的 `ALLOWED_KEYS` 硬白名单 + `NAME_PATTERN ^[a-z0-9][a-z0-9_:-]{0,63}$`，文件名 `resource-monitor` 合规）。正文范式照 `commands/usage.md`：优先 MCP/无、退 Bash 调包内脚本，解释器回退链 `python3 → python → py -3`（Windows Store 存根说明照抄 install-overlay.md 措辞）。
- 参数映射：`report|status|benchmark|restore` → `python3 "<插件根目录>/resmon_report.py" <子命令>`（或 `zusage.py` 新子命令，实现期定）；`benchmark` 输出 A/B 模板表、`restore` 输出一键还原的命令行等价指引（引导 ⚙ 面板操作或落盘标记）。
- 边界：命名空间 `resource-monitor` 与外部 `/lagfix` 不重叠、不接管；检测到外部 lagfix 时 status/report 如实标注冲突状态，不调用外部插件（plans/03 §6）。
- 维护诊断「更新/重启提醒复用目标插件更新器」接线点：维护诊断卡「更新 / 反馈」行只读文字指向 09 分片既有「插件更新」分区（`ZU_SECTIONS` id=`update`，06:2296 定义；红点/已读/重启按钮链都在该分区）+ 底栏「重启 ZCode」按钮共用 `data-update=relaunch`（overlay-ui §2 v379）；迁移子页不提供任何更新入口。

## 8. 测试映射（U05/U09 → 可自动化单测点）

| 单测 | 断言 |
|---|---|
| normalize-v2 | v2 对象逐键 clamp/枚举回退；scopes 空→[system]；activeScope 不在集内回退；pair 去重补齐；order 去重补缺；mode=observe 强制 patches 全 false |
| migrate-v1 | v1 对象→v2：mem→memory/disk→storage 映射、intervalMs→秒换算 clamp、旧阈值保留、新增 8 指标全 false、schemaVersion 回写 2 |
| migrate-lagfix | plans/03 §5 全字段映射表逐行断言：可导入项取值、patch/实验项恒 false、timerDiagOn 恒 false、退役/不导入字段丢弃 |
| threshold-fallback | warn≥crit 等四组非法关系：不写入、回填旧值、红字文案、toast；输入清空/NaN 不写不回填（09:2644 同语义） |
| disable-deps | observe 关→adaptive 禁用；throttle 关→adaptive/switchGuard/hidden/quiet 禁用；quiet 另依赖 paneHold；conflict→全部补丁禁用+「冲突暂停」标签 |
| persistence | 每个 `.zu-rc-*` 控件 change 后 localStorage 值；定向写不覆盖无关键；重启（重载 loadSysmonCfg）后一致 |
| cross-window | storage 事件模拟他窗写：本窗 state 归一化更新 + syncPanel 回填 + 阈值红字跟随（06:3354 分支） |
| order-dnd | 拖拽 drop 换位后 metricOrder；move(id,±1) 边界（首/尾不动）；select 焦点保持 |
| u09 | reportText 脱敏断言（无正文/密钥/URL/完整路径关键字）；日志关闭时预算/保留控件禁用；迁移预览表与 §2.2 一致；探针页 macOS/Linux 提示 |

## 9. 待验证

1. `thresholds.batteryLow` 默认值与触发语义（demo 无此键，plans/02 §5 仅文字「电池低量告警」），实现期与 severity 策略一起冻结。
2. `balanced` 预设集合：demo 为「前 9 项除 bigSession 全开」；生产须在真实宿主通过安全/收益验收后才能纳入，冻结稿按「验收前 balanced 不可选（禁用+说明）」处理。
3. demo `theme` 键不入 v2 已定，但子页/子 Tab 是否需要独立浅色适配类（生产走宿主 `--color-*` 应自动）需真机验证。
4. lagfix 旧配置实际文件名与路径（`lagfix.settings.v1` / settings.json）需在真实上游插件安装产物中核对，迁移预览才能给出真实读取入口。
5. v1→v2 写回时机（读时归一立即写回 vs 首次 persist 才写）影响只读消费者（CLI/主进程），实现前与 sysmon-client.cjs 的 `normalizeSysmonConfig` 对齐确认。
6. 06 `sysmonSettingsHtml` 迁入 resmon 后，既有 `overlay-sysmon.test.cjs`/`inject-sysmon.test.cjs` 切片锚点需同步调整（列表见 §6 钩子清单）。
