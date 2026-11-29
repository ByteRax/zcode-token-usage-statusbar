# 资源监控与性能优化中心 · 需求覆盖审计（只读）

- 审计对象：`.worktrees/resource-center` 当前未提交工作树（未用 `git show HEAD:`）
- 需求源：`specs/zcode-resource-performance-kit/plans/01|02|03`，优先级口径取自 `04-implementation-goal.md`（§不可变要求 = 必需；实验/候选 = 计划明确标为关或候选）
- 取舍依据：`specs/resource-center-interfaces.md`、`specs/perf-observe.md`、`specs/perf-patches.md`（明文取舍单列第二节）
- 审计方法：grep 定位 + 局部读码；未运行任何部署/采样脚本、未连 922x 端口、未跑测试
- 日期：2026-11-29

---

## 第一节 未实现 / 部分实现（共 2 条，无完全未实现的必需项）

### F1【部分实现】Windows 外部探针缺「取消」路径，且设置子页文案与实现不一致
- **计划原文**：plans/03:96「Windows 外部 WM_NULL 探针为手动、**有超时/取消**、无注入/不读窗口内容，独立于 rAF」。
- **现状证据**：
  - `inject-main.cjs:1898` `resmonProbeRun(timeoutMs, srcKey)`：有 `timeoutMs` 50–2000 校验（:1900）、进程内 1s 频控（:1904）、`execFile` 整体 `timeout: budget` 兜底（:1914-1918）；**Promise 无 reject、无取消入口**，主进程 8 个 `resmon-*` 动作（:1931-1990）中不存在 `resmon-probe-cancel` 或等价动作。
  - 渲染端 `src/overlay/05-resmon-settings.js:1443` 仅 8s 兜底 `setTimeout` settle，无取消按钮。
  - **文案不一致**：探针子页说明仍写「仅手动触发、**有超时与取消**」（`05-resmon-settings.js:792`），而维护诊断行的行描述已改为「仅手动、有超时」（:757）——子页文案是残留的旧口径。
- **建议补法与量级**：小。方案 A：把 `execFile` 返回的 ChildProcess 存入模块级 Map（按 srcKey），新增 `resmon-probe-cancel` 白名单动作 kill 子进程并 resolve `{ok:false,error:"cancelled"}`；方案 B：先改 :792 文案删「与取消」二字，声明超时即兜底、不做取消（需在规格里落一句取舍）。A 更符合计划原文。
- **平台限制**：取消逻辑只能在 Windows 实机验证（非 win32 恒返回 `windows-only`，`inject-main.cjs:1899`）；macOS 上只能验证「非 Windows 拒答」分支。

### F2【部分实现】顶栏「安全隐藏 / 无锚点」原因未在设置中可见
- **计划原文**：plans/01:9「不存在唯一可信锚点则退到旧受支持 sysmon 位置或安全隐藏；**在设置可见原因**」。
- **现状证据**：
  - 隐藏机制已实现：无锚点 → 拆挂并记 `FATAL.rcAnchor="none"`（`src/overlay/05-resmon-topbar.js:227-232`）；窄窗连图标入口都放不下 → `FATAL.rcTopHidden=1`（:459-464）；全远端窗 → `FATAL.rcTopRemote=1`（:212-216）；顶栏挂载态变化经 `zuRcMountSync` 恢复/摘除旧位置系统状态格（`src/overlay/05-resmon-zz-boot.js:180-190`），符合「恒恰好一个在显示」。
  - **缺口**：设置页没有消费这些 FATAL 字段的展示。`05-resmon-settings.js` 中 FATAL 仅 `rcSetErr`（:113）；grep「隐藏原因/被隐藏/rcTopHidden」在设置分片无命中。用户在设置里看不到「顶栏为什么没挂上」。
- **建议补法与量级**：小。在显示设置子 Tab 加一行中性提示（如「顶部入口：已挂载 / 窗口过窄暂时隐藏 / 顶栏锚点未识别（已退回旧位置）」），读 `zuRcTopMounted()` + `FATAL.rcTopHidden/rcAnchor/rcTopRemote` 即可。
- **平台限制**：无，任意平台可验证；窄窗档位建议按 1024/800/360 三档真机走查（与 interfaces §B.7 已有实测口径一致）。

### 未发现的其他类别问题（核对过但均闭环）
- 维护诊断页 17 个 `data-zu-rc-act` 按钮（ab/allon/applymigrate/back/conflict/copyreport/dlreport/migrate/movedown/moveup/mreset/probe/rebaseline/report/resetall/restore/runprobe）与 `act === "..."` 分发逐一比对，**无未处理按钮**。
- 主进程 8 个白名单动作（log-config/log-append/log-status/report-save/lagfix-scan/migrate-read/probe/caps）全部存在且逐字段校验、可信来源门（`inject-main.cjs:1927-1991`）。
- 日志预算/清理/异常清理（`resmonLogSweep`，`inject-main.cjs:1709-1748`：白名单文件名、根 symlink 跳过、活动文件与 10 分钟内写入不删、删前二次 lstat、失败宁可超额）、报告保留 20 份（:1763-1786）——对应 plans/03:92 全条落实。
- 报告脱敏（`05-resmon-report.js:15-17` 占位符 + :995 起日志行脱敏）、迁移确认流（预览 → zuConfirm → 白名单导入为关 → 卸载后重建基线按钮，settings:822/1177/1528）、一键还原与恢复默认（settings:1594-1595 + `zuPatchRestoreAll` perf-patches:1287 + restore 命令只读指路）、A/B 模板（report.js:575 + benchmark 协议命令）、目录扫描（`sysmon-client.cjs:1405-1484+`：异步、白名单根、symlink/Junction 不计不递归 :1484、hardlink (dev,ino) 去重 :1403、条目 20000/深度 8/时限/并发上限 :1120-1143、signal 取消、权限错误 partial——plans/02:43 整句落实）。
- `/resource-monitor` 四个子命令齐全（`plugins/.../commands/resource-monitor.md` + `resmon_tool.py:300/344/390/395`）；插件根与根目录各有 `resmon_tool.py`。
- 11 指标 × 3 范围降级：注册表 + 采集器 + `RC_STATIC` 静态声明（sysmon-client:1869 附近）+ `windows-only`/`no-sensor`/`no-battery`/`shared-process` 等原因码；macOS pcpu partial（sysmon-client:588/1216）、GPU 原始值 partial（:832-905）均如实标注。
- 趋势 1/5/15 分钟（tooltip:14/355）、15min 双上限 ring（store:109）、多窗口并集（`inject-main.cjs:1493` `unionRc`）、补页观测字段 `{t,ms,ok,rowsBefore,rowsAfter,trigger}` + 差分模式（perf-observe:243/899-907）、15 观测键与默认开关（perf-observe:37-38）、六档 FRAME_TIERS（perf-observe:40-46）、9 常规 + 4 实验 + T1（perf-patches）、外部 lagfix 联合检测与 fail-closed（registry:263-267/418-441 + `resmon-lagfix-scan`）、请求字节计量接入四个入口（quota-client:2635、model-puller:454〔含提示增强〕、plugin-release.cjs:195〔升级〕、inject-main:642〔常驻子进程 track〕）、V2 帧校验（store:74-92 gen/seq 乱序丢弃 + 帧体积软上限剥 detail sysmon-client:79/1906）。

---

## 第二节 已明确取舍（复核用，均有规格明文）

| # | 取舍 | 规格位置 |
|---|---|---|
| 1 | `memory:electron` PSS 不提供（Electron 无进程级 PSS 接口；Linux 无实机未实施，字段缺席不显 0）；`privateBytes` 仅 Windows、其余平台 null | resource-center-interfaces.md:73、:61 |
| 2 | `storage:electron` 取白名单受控目录扫描（partial / whitelisted-dirs），不承诺全量安装目录 | interfaces:64 |
| 3 | `network:plugin` 仅自有请求层字节计量（partial / owned-request-layer）；`diskIo:plugin` Linux partial、其余 `unavailable no-process-io` | interfaces:70-71 |
| 4 | 窗口事件不做独立 IPC 帧（plans/02:75 的 `{v,windowId,…}` 帧形），改渲染端共享 store 事件时间线，「只存渲染进程，不进帧不落盘（持久日志开启时经脱敏白名单）」 | perf-observe.md:106（§E） |
| 5 | 提交计数主信号走 store 通知（`window.__zuPerfNotify`），`data-projection-seq` 仅旁证；`options.onNotify` 注入缝未采 | perf-observe.md:27-29、:87 |
| 6 | 侧栏/面板上游选择器在宿主 4.0.0 失配 → `detected=false` 不猜选择器；loadOlder 桥不转发 → fiber 有界搜索发现，失败 `unverified` 不包装 | perf-observe.md:54、:92-93；perf-patches.md:136-139（§G） |
| 7 | `ZU_PATCH_VERIFIED_HOSTS` 初始为空、balanced 预设初始空集，验收前 UI 禁用（settings:615「验收通过前不可选」）；`appliedState` 未采设计包 restored/disabled 口径 | perf-patches.md:87-94（§D）、:30 |
| 8 | 帧颜色不用上游 GitHub 色板，统一 `thresholdColor`（warnMs/badMs） | perf-observe.md:76（§C） |
| 9 | 探针非 Windows 恒 `windows-only`；win32 未实机（频控 1s、超时 50–2000 已实现） | interfaces:315 |
| 10 | `/resource-monitor benchmark` 不执行测量只打印协议；`restore` 只读指路不做还原 | commands/resource-monitor.md:16-17 |
| 11 | T1（`observations.timer`）与滚动锚点（`observations.anchor`）为实验默认关；9 常规 + 4 实验默认关（仅观测），迁移一律导入为关 | interfaces:171-173；perf-patches.md:3、:118-127 |
| 12 | 浏览器观测只读结构存在性、LoAF 不归 guest 内部 JS、脚本只留 basename | perf-observe.md:62-65、:138-141（§G） |
| 13 | macOS `ps pcpu` 为衰减均值 → quality partial；GPU 未实机验证 → partial；以上为「如实降级」而非缺失 | sysmon-client.cjs:588、:832-834、:1216 |
| 14 | 报告自身开销只报自有插桩墙钟统计，<0.5pp 等指标明确标注为「开销目标参考」不写成成绩（实测走开发脚本 `scripts/resmon_sampler_cost.cjs`，不进产品报告） | report.js:504-522；plans/02:87 |
| 15 | 探针结果展示侧文案口径已收敛为「仅手动、有超时」（settings:757）——与 F1 子页残留文案矛盾，复核时以本行为准 | 见 F1 |

---

## 第三节 逐条覆盖表

结论：✅ 已实现 / 🟡 部分实现 / 🔀 已明确取舍 / 🖥 环境不适用（分支在，待特定平台验证）

| ID | 计划位置 | 条目 | 结论 | 证据 |
|---|---|---|---|---|
| T-01 | 01:9 | 顶栏内嵌锚点、退旧位置或安全隐藏、单窗单挂 | ✅（原因可见部分见 F2） | topbar:111-232、zz-boot:180-190 |
| T-02 | 01:9 | 不以全局 last-session 推断项目卷 | ✅ | interfaces:106 `zuRcActiveProjectPath`（远端/带身份分栏不提供）；sysmon 按 projectPaths 派生 sysmon-client:559 |
| T-03 | 01:10-11 | 三皮肤 A/B/C、SVG 24×24 集合、密度档 | ✅ | topbar:1 头注、registry:50 `ZU_RC_ICONS`、interfaces:141 |
| T-04 | 01:12 | 范围选择持久化、切换不重采样 | ✅ | cfg `activeScope`/`compareScopes`（registry:152-153）；纯展示配置不触发重建（rcRcSig，sysmon-client:2119） |
| T-05 | 01:12-15 | A/B 配对不重复、只剩一范围单值、帧值只显一次 | ✅ | registry:153；topbar:715、tooltip:714 |
| T-06 | 01:15 | 性能第 11 指标：系统/Electron 帧 P95、插件任务 P95 | ✅ | registry `frame.head`；store:221；tooltip:509/725 |
| T-07 | 01:19-24 | full→compact→minimal 自动、+N 菜单、250ms 节流 + 24px 迟滞、危险项临时提权 | ✅ | topbar:111/251-253/422-472/836/903-905 |
| T-08 | 01:23 | autoCollapse=false 强制安全降级并提示 | ✅ | topbar:447/513 |
| T-09 | 01:28-30 | 深浅色变量、状态独立、unknown/陈旧/错误/≈/有效 0、预警 2 拍危险立即恢复 1 拍 | ✅ | store:202-221 视图模型；registry `zuRcSevSmoothed`（interfaces:138）；tooltip:251 |
| T-10 | 01:34 | 六 Tab、禁用范围 Tab 隐藏、保活/固定/Esc、焦点滚动保留 | ✅ | tooltip:4、896-918、960-963 |
| T-11 | 01:37 | 总览 10 行×范围列、性能独立、1/5/15m 趋势、同单位同轴、悬停质量 | ✅ | tooltip:219/350/355/396 |
| T-12 | 01:40-46 | 系统/Electron/插件三个详情 Tab 字段面 | ✅ | tooltip `zuRcTipSystem/Electron/Plugin`（:922-925）；APFS 去重沿用 V1（sysmon-client 分片 02） |
| T-13 | 01:49-52 | 性能 Tab 30s 窗+聚合、六档、50/100ms；诊断 Tab 时间线筛选/展开 + 资源快照时间差 | ✅ | perf-observe:39-46；tooltip:810-895 |
| T-14 | 01:56-62 | 五分类设置（拖拽/上下移动、能力说明、皮肤实值预览、观测键、9+4+T1、维护页） | ✅ | settings:10-13 子 Tab、418-432 排序、269 皮肤预览、551/595/683 各子 Tab、:79-103 能力矩阵 |
| T-15 | 01:58 | 至少一范围；总开关关撤新增留配置 | ✅ | registry:152 空回 ["system"]；zz-boot:219-224 master；topbar:209/216 |
| T-16 | 02:29-41 | 11 指标×3 范围矩阵与默认周期 | ✅ | sysmon-client:73-75 RC_GROUPS（cpu5s/net2s/io5s/gpu5s/temp10s/batt30s/dirs120s） |
| T-17 | 02:43 | 目录扫描全约束（异步/白名单/去重/硬链/限额/并发/可取消/partial/不扫全 HOME） | ✅ | sysmon-client:1403-1484、:1120-1143、:1531/1639 signal |
| T-18 | 02:45 | 接口规则（lo/utun/bridge 排除）、只在自有入口计量、不改 webRequest/fetch | ✅ | sysmon-client:674/682；rcRelay 消费点见第一节 |
| T-19 | 02:57 | 不提权、命令数组、有限输出超时、abort/kill 清理 | ✅ | 探针 execFile 数组参数（inject-main:1917）；`bounded` 扫描；各采集器永不 reject（interfaces:32） |
| T-20 | 02:61-77 | V1 保留 + V2 协议（caps/samples/quality/state、乱序丢弃、帧校验、Registry 字段、旧键映射） | ✅ | interfaces §A/§B.3-B.4；store:74-92/109；sysmon-client:79/1906 |
| T-21 | 02:81-83 | 配置 v2 归一、旧用户保留、阈值关系拒绝并解释、导入需授权 | ✅ | registry:120/267；settings:504 行内红字；settings:758 迁移授权 |
| T-22 | 02:87 | 订阅启停、历史 15min、睡眠重差分、开销目标真实测量 | ✅/🔀 | inject-main:3441 末窗停采；store:109 ring；开销目标如实标注（取舍 #14） |
| T-23 | 02:91 | 远端不冒充、诊断仅本地、不上传、不新增 CDP | ✅ | topbar:197-208 全远端让位；perf-observe:3「不进 IPC、不发遥测、不新增 CDP」 |
| T-24 | 03:13-31 | 15 项观测能力（帧/提交/LoAF/上下文/DOM/滚动/输入/多会话/loadOlder/侧栏/回前台/切换/browser/T1/插桩/锚点） | ✅ | perf-observe:37-38（15 键）+ §B 全节；字段面 grep 命中（:238-239 等） |
| T-25 | 03:39-47 | 9 项常规补丁与约束 | ✅（默认关、宿主验证门空） | perf-patches §B/C；registry:17 `ZU_PATCH_VERIFIED_HOSTS={}`（取舍 #7） |
| T-26 | 03:53-59 | 4 实验 + T1 默认关、退役项不复活 | ✅ | perf-patches:56-72；report 迁移表 retired（report.js:55-56） |
| T-27 | 03:63 | Patch Registry 字段、所有权还原、generation 直通、自禁用不改配置 | ✅ | registry:387-441、:263-267；perf-patches:16-30 |
| T-28 | 03:65 | 外部 lagfix 联合检测（登记/asar/`__lagfixObs`/包装/pending）、fail-closed、不调外部 off | ✅ | inject-main:1959-1976（四态+asar 身份缓存）；registry:418-441；perf-patches:98-104 |
| T-29 | 03:69-88 | 旧配置迁移表（严格校验、补丁导入为关、badge 适配提示、退役注明） | ✅ | report.js:21-56 迁移表 + :690 预览；settings:1177 zuConfirm |
| T-30 | 03:92 | 日志默认关、50MB 档位、轮转 14 天、白名单、lstat 复核、宁可超额 | ✅ | inject-main:1709-1748；interfaces:309-311 |
| T-31 | 03:92 | 脱敏（URL/凭据/绝对路径占位）、导出预览 | ✅ | report.js:15-17、:995、:540/567 |
| T-32 | 03:94-95 | 报告 10 段结构 + 只陈述相关性 | ✅ | report.js:153-526（段 1-10） |
| T-33 | 03:96 | `/resource-monitor report|status|benchmark|restore` | ✅ | resource-monitor.md:12-17；resmon_tool.py:300/344/390/395 |
| T-34 | 03:96 | WM_NULL 探针：手动、超时、无注入、独立 rAF、macOS/Linux 不适用 | 🟡（缺取消，文案不一致）→ F1；🖥 win32 待实机 | inject-main:1882-1926；settings:757/792 |
| T-35 | 03:96 | 不迁移常驻置顶窗、更新/重启复用目标插件、未授权不自动重启 | ✅ | resource-monitor.md:21-23 边界条款 |
| T-36 | 04:7 | 深浅色、多窗口、15min 趋势、许可证与共存 | ✅ | THIRD_PARTY_NOTICES.md:5-38（MIT 全文+来源 SHA）；T-22/T-11 |
| T-37 | 04:7 | 「所有新增宿主补丁可逐项还原」 | ✅ | settings 逐项开关 + `zuPatchRestore(patchId)`（registry）+ 一键还原 settings:1594 |

## 统计

- 完全未实现：0
- 部分实现：2（F1 探针取消；F2 隐藏原因设置可见）
- 已明确取舍：15 项（第二节，建议按 #1/#4/#7 优先复核）
- 环境不适用待实机：win32 探针（F1）、`privateBytes`（Windows）、Linux `diskIo:plugin` partial、GPU/温度按设备（无传感器机器 unavailable）
