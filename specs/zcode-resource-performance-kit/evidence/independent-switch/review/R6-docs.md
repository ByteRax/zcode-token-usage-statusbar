# R6 文档审查笔记（2026-11-29）

工作树：`.worktrees/resource-center`（只读审查，未改任何仓库文件）。
新规则基准（用户已拍板）：总开关 = `sysmonCfg.enabled`（新用户默认关）；状态条「系统状态」格只听 `state.show.sysmon`，两套独立可并行；「展示位置」/`location`/`legacy` 原因码已删；迁移规则 v2 无 `enabled`→开、v1/无配置→关；`master(on)` 等价 `zuRcSetCfg({enabled})`，`zuRcMountSync`/`zuRcTopMountPulse` 已删。
源码核对：`05-resmon-registry.js:194,218`（迁移与删 location）、`05-resmon-zz-boot.js:18,217-219`（master=cfg.enabled）、`05-resmon-settings.js:7,369`（无展示位置、有「启用资源与性能中心」）、`05-resmon-topbar.js:141-149`（原因码 off/unavailable/remote/empty/no-anchor/narrow/pending/mounted，无 legacy）、`05-perf-observe.js:301-303`（zuPerfSync 读 zuRcMasterOn）。

## 需要改（13 处 / 11 个文件）

### specs/perf-observe.md
- :13 「总门：`state.show.sysmon`（主开关）＋ `cfg.observe`」 → 矛盾规则1（总开关是 cfg.enabled；源码 05-perf-observe.js:301 读 zuRcMasterOn） → 改「总门：`cfg.enabled`（资源中心总开关，`zuRcMasterOn()`）＋ `cfg.observe`」。

### specs/resource-center-ui.md
- :36 「y=锚下+7 钳视口（legacy 上方翻转）」 → legacy 位置已删，Tooltip 无上方翻转分支（05-resmon-tooltip.js 无 legacy） → 删括号注「legacy 上方翻转」。
- :104 「**显示**：总开关（……）、位置、三皮肤卡」 → 矛盾规则3（展示位置已删，同文件 :32/:64 已声明） → 删「位置」。
- :164 「U07 | 唯一顶部入口、兼容原位置、找不到锚回退……」 → 矛盾规则3（「兼容原位置」场景不存在） → 改「唯一顶部入口、锚点缺失安全隐藏、……」。

### README.en.md
- :117 「The master switch is the existing system-status cell (off by default).」 → 矛盾规则1/2；与同文件 :116（independent of the status bar's System status cell）自相矛盾，也与 README.md:116、README.zh-CN.md:116 不一致 → 改「The center has its own master switch — the "Enable Resource & Performance Center" toggle, off by default — independent of the status bar's System status cell; both can show at once.」。

### docs/user-guide.md
- :327 「**默认行为**：开启「系统状态」后**默认仅观测**」 → 矛盾规则1（默认行为挂在状态条那一格开关上；同文件 :319 已写正确总开关） → 改「开启资源与性能中心（设置里的「启用资源与性能中心」开关）后默认仅观测」。

### specs/zcode-resource-performance-kit/plans/02-architecture-metrics.md
- :81 「`state.show.sysmon` 保留唯一主开关，默认沿用旧缺省关」＋配置字段列表含 `location` → 矛盾规则1/3；plans/02 头部无变更记录声明 → 加注或改写为「总开关 `sysmonCfg.enabled`（默认关，2026-11-29 起）；`location` 键已删，以 specs/resource-center-ui.md 为准」。

### specs/zcode-resource-performance-kit/plans/04-implementation-goal.md
- :7 「顶部原生内嵌+旧位置兼容」「原用户 sysmon 开关和旧配置保留」 → 矛盾规则3（旧位置兼容已删）；此文件是 Agent 执行入口，会把旧句当强制需求；头部无声明 → 在「不可变要求」加注：2026-11-29 起无旧位置兼容、总开关为 `sysmonCfg.enabled`，以 specs/resource-center-ui.md 为准。

### specs/zcode-resource-performance-kit/plans/06-decisions-and-sources.md
- :28 「顶部内嵌为默认位置、保留旧位置」、:29 「生产总开关沿用旧默认关闭，Demo默认开启」 → 决策记录描述已被推翻的决策（规则1/3） → 两行各加「（2026-11-29 已改：独立开关、删旧位置）」式备注。

### specs/zcode-resource-performance-kit/delivery/case-matrix-U.md
- :17 「「legacy 位置：不挂顶栏」」「「sysmonFaceHtml：顶栏已挂载时底部格让位」」「「syncSysmonChip：顶栏已挂载 → 只摘旧 chip」」「「zuRcMountSync：挂载态变化才触发…恒恰好一个在显示」」「S42-legacy」「③ 回退到旧 sysmon 位置的分支（锚点缺失→legacy）」 → 矛盾规则2/3/5（互斥/恰好一个显示/挂载对账已删） → 属旧实现轮次的验收快照，建议头部加「变更记录」声明（同 plans/01:5 做法）：legacy/互斥/挂载对账相关场景描述 2026-11-29 决定前的实现，以 specs/resource-center-ui.md 为准。

### specs/zcode-resource-performance-kit/delivery/acceptance-report.md
- :41 「顶部原生内嵌 + 旧位置兼容 | …… 真机 S01、S41、S42」、:144 「……旧位置兼容、总开关关闭」、:127/:134 「旧位置 chip 出现了/没出现（Tooltip 有锚点）」、:222 「取决于那一刻旧位置 chip 是否渲染出来」 → 矛盾规则3（旧位置 chip/S42 场景已不存在） → 同上：头部加变更记录声明，说明「旧位置兼容/legacy/S42」为决定前实现的事实记录。

### specs/zcode-resource-performance-kit/delivery/case-matrix.md
- :93 「取决于那一刻旧位置 chip 渲染没渲染出来」 → 同规则3（旧位置 chip 已不存在，极窄 Tooltip 锚点叙述失真） → 随声明一并覆盖或改写为「取决于顶栏图标入口是否渲染」。

### specs/zcode-resource-performance-kit/README.md
- :47 「生产首次安装按既有开关策略」 → 「既有开关策略」当时指借用 show.sysmon，现规则1下语义含糊 → 加半句「（2026-11-29 起为资源中心自己的总开关 `sysmonCfg.enabled`，默认关）」。

## 已被 plans/01:5 变更记录声明覆盖（仅列出，不算缺陷）
- plans/01-product-ui-spec.md:13（「退到旧受支持 sysmon 位置」「原底部状态栏默认不重复 sysmon」「旧位置兼容」被声明点名）。
- plans/01-product-ui-spec.md:62（显示设置「总开关、位置、……」——落在「凡与此冲突的描述以 resource-center-ui.md 为准」总则内）。
- designs/（demo 的 `location:"legacy"` 演示场景与 42 张设计图，声明点名 designs/）。

## 无缺陷确认
- `config.example.json`：无 sysmon/resmon 键——`sysmonCfg` 是渲染端 localStorage 偏好，本就不写 config.json，无需加键。
- AGENTS.md（工作树）、.zcode/rules/*.md（overlay-ui:10-11 中性）、docs/maintaining.md、插件 commands/resource-monitor.md、skills/（无 sysmon 描述）、delivery/release-notes-v500.md（头部即新规则）、case-matrix-D.md、case-matrix-P.md（P08 的「legacy」是浏览器 guest 选择器类名，无关）、host-multi-window-audit.md、specs/statusbar-system-status.md、specs/resource-performance-center.md、specs/resource-center-interfaces.md、specs/perf-patches.md、README.md、README.zh-CN.md、docs/user-guide.md 其余段落：未见旧规则残留。
- 三份 README 功能描述唯一不一致即 en:117。

## 附注（不在任务清单，供上游参考）
- phase0/07-topbar-tooltip-ui-design.md:180、phase0/08-settings-ui-design.md:7,:103（「`state.show.sysmon` 仍是唯一主开关」「启用资源与性能中心 → state.show.sysmon」）、phase0/10-compat-security-ledger.md 未被 plans/01:5 声明覆盖（声明只写「下文以及 designs/」）；若视 phase0 为设计包原始产物，建议把声明扩及 phase0/ 或在 phase0/08:103 表行加注。
- review/ 目录（07-report-settings.md:86「master→`state.show.sysmon`+`zusage3.show` 定向写」、11-ui-seams-r2.md:26,:53、14-ui-actions-r3.md:25、15-topbar-geometry-r5.md:91、18-top-entry-reason.md 全文）为逐轮历史审查记录，性质同 evidence/，描述当时代码事实，不建议改；引用其结论作现行契约时需注意已过时。
