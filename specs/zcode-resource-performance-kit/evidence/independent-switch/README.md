# 资源中心独立总开关 · 去掉「展示位置」（2026-11-29 深夜）

用户 22:18 的决定：设置里的「展示位置」去掉；资源中心的顶栏与状态条里的「系统状态」格是两套独立的 UI，各自开关、可以同时显示（AskUserQuestion 里选了「两套各自独立开关」）。

## 1. 规则

1. 资源中心总开关 = `sysmonCfg.enabled`（设置页「资源与性能中心 → 显示设置」第一行「启用资源与性能中心」）。它管顶栏、Tooltip、新增采集、性能观测、宿主补丁。**新用户默认关。**
2. 状态条里的「系统状态」格只听设置页「状态条显示」里它自己的复选框（`state.show.sysmon`）。顶栏挂上时不再把它挤掉；两个都开就同时显示，关掉其中一个另一个不受影响。
3. 没有「展示位置」：顶栏只挂标题栏；配置里的旧 `location` 键丢弃，原因码 `legacy`、`.zu-rc-loc`、「挂载态对账」`zuRcMountSync` / `zuRcTopMountPulse` 一并删除。
4. 迁移：`enabled` 显式布尔照用；配置是 schema v2 却没有 `enabled`（未发布的开发版配置，当时借用 `show.sysmon` 当总开关）→ 按开迁移；v1 配置或没有配置 → 关。

规格：`specs/resource-center-ui.md`「与状态条的系统状态格并行」「总开关」、`specs/resource-center-interfaces.md` §B.2、`specs/zcode-resource-performance-kit/plans/01-product-ui-spec.md`「变更记录」。

## 2. 改了什么

| 范围 | 文件 | 要点 |
|---|---|---|
| 配置 | `src/overlay/05-resmon-registry.js` | 默认 `enabled: false`；归一化带迁移规则；`delete out.location` |
| 门面 | `05-resmon-zz-boot.js` | `zuRcMasterOn()` = `!!cfg.enabled`；`master(on)` = `zuRcSetCfg({enabled})`，不再写 `state.show.sysmon`；启动升级句回 localStorage 重读原文（见 §4 M1）；挂载态对账整段删除 |
| 设置页 | `05-resmon-settings.js` | 总开关行改名并改说明；删「展示位置」行；开关写 `cfg.enabled`，被拒时回退；原因文案去掉 legacy |
| 顶栏 / Tooltip | `05-resmon-topbar.js`、`05-resmon-tooltip.js` | 所有总开关判断改读 `zuRcMasterOn()`；去掉 `location`；浮层恒在锚点下方 |
| 观测 / 补丁 | `05-perf-observe.js`、`05-perf-patches.js` | 总门改读 `zuRcMasterOn()` |
| 状态条那一格 | `00-boot-state-i18n.js`、`11-instance-toolbar-chips.js`、`12-instance-mount-and-boot.js` | 三处「顶栏已挂载就让位」的互斥删除；远端分栏不单独为资源中心触发采样 |
| 状态条「系统状态」设置卡 | `09-instance-settings-and-notes.js`、`00-boot-state-i18n.js` | 三处写路径改走 `normalizeSysmonCfgRuntime`（V2），改阈值不再把总开关写丢 |
| 面板回填 | `06-instance-dom-and-styles.js`、`09-instance-settings-and-notes.js` | 两处通用复选框回填跳过资源中心分区 |
| 验收 | `scripts/resmon_live_accept.cjs` 等 | `S42-legacy` → `S42-parallel`（两套并行 / 各自独立）；新增 `setCellSwitch`；恢复判据、退出信号闸门、S25 / S41 / S42 环境守卫 |

工作树构建 `489ab01d49148185`（3194974 字节，浮层版本号仍是 v498：未提交的迭代不涨号，台账行内追加说明）。

## 3. 审查（八路并行、只读）

| 路 | 结论 | 处置 |
|---|---|---|
| R1 配置与迁移 | MAJOR ×2：启动链剥掉 V2 键，总开关每次重载被打回关；显式 `enabled:true` 也留不住，且此后任一次写配置会把它永久覆盖成关 | 已修（§4 M1） |
| R2 并行显示与订阅 | MAJOR ×2（同上 + 在状态条「系统状态」设置卡里改任一项就把顶栏拆掉）；MINOR：全远端窗口仍在订阅采样 | 均已修（§4 M1、M2、m1） |
| R3 顶栏 / 设置页 / 文案 | MINOR：总开关复选框带 `data-k="sysmon"`，切语言后通用回填会把勾选态写错约 1 秒 | 已修（面板两处通用回填跳过 `.zu-rc`） |
| R4 生命周期 | MAJOR ×1（同 R1）；其余（关总开关停得干净、零开销、dispose、残留引用）无缺陷 | 已修 |
| R5 测试充分性 | 6 条假绿风险；29 条变异清单，其中 5 条预计杀不死 | 补 5 处测试、拆 1 处弱断言；变异见 §5 |
| R6 文档一致性 | 13 处仍按旧规则写 | 全部改掉（含 `README.en.md` 一句与另两份 README 矛盾的「总开关是既有的系统状态格」） |
| R7 验收脚本 | MAJOR ×1：恢复时状态条那一格改不回去也会记 PASS；MINOR ×4；疑点 ×2 | 均已修 |
| R8 全仓残留引用 | 行为级残留 0；1 处测试陈旧注释；设计原型（demo）仍演示旧的互斥，属设计期冻结物 | 注释已改；demo 由 `plans/01` 的变更记录声明覆盖 |

审查原文：`review/R1-config.md` … `review/R8-residue.md`。

## 4. 两个 MAJOR 的根因（v498 既有缺陷，今晚才暴露）

00 分片顶层首载时注册表分片的 `var` 还没赋值，`loadSysmonCfg()` 只能走 V1 归一化。V1 归一化返回的是**只含 8 个 V1 键的新对象**——总开关 `enabled`、皮肤、范围、观测、补丁、指标排序这些 V2 键全被剥掉。

- **启动链**：门面分片顶层的「升级句」拿这个被剥过的对象去升级 V2，于是每次注入（热重注入、重启、刷新）V2 键都回默认。在 fa65f601 及更早的构建上表现为「每次部署后资源中心设置回到默认」；总开关搬进配置后变成「每次重载都被打回关」。
- **状态条「系统状态」设置卡的写路径**：三处直接调 V1 归一化后落盘，改一下阈值就把总开关写丢、顶栏被拆，而且落盘的是被剥过的配置。

修法：升级句回 localStorage 重读原文再交给 V2 归一化（读不到 LS 或原文损坏时退回原行为）；写路径改走 `normalizeSysmonCfgRuntime`（注册表就绪走 V2，未就绪退回 V1），改指标时同步规范键（`memory` / `storage`，归一化以规范键优先）。

为什么之前的测试没发现：注册表用例拿裸对象直调归一化函数，绕过了真实启动链；生命周期夹具的 localStorage 是空的。现在补的是整份求值产物、播种 localStorage 的用例。

复现证据 `reload-probe.txt`（无头 Chrome + QA composer 复刻页，写配置 → 刷新页面 → 读回）：

| 存入的配置 | fa65f601（独立总开关之前） | 50cbf3f1（独立总开关，未修启动链） | 489ab01d（修复后） |
|---|---|---|---|
| v2、没有 `enabled`、皮肤 A、GPU 开 | 皮肤回 C、GPU 回关 | 同左，且 `enabled: false` | `enabled: true`、皮肤 A、GPU 开（按开迁移） |
| 显式 `enabled: true` | —（没有这个键） | `enabled: false` | `enabled: true` |
| 显式 `enabled: false`、皮肤 B | 皮肤回 C | 皮肤回 C | `enabled: false`、皮肤 B |
| 无配置 | 默认 | `enabled: false` | `enabled: false`（新用户默认关） |
| 损坏的 JSON | 默认、不抛错 | 默认、不抛错 | 默认、不抛错 |

## 5. 验证

| 级别 | 结果 |
|---|---|
| 全量回归（第六轮，构建 `489ab01d`） | Node 3572：3565 过 / 2 个既有环境红（`dual theme browser behaviour (isolated fixture)` 一个用例及其子项，第二至四轮同样红）/ 5 跳过；Python 1647 全过（15 跳过）。日志 `../tests/node-all-20261129-2314.tap.gz`、`python-all-20261129-2314.log.gz` |
| 变异（`review/mutation-spec.py`、`mutation-result.json`、`mutation.log.gz`） | 40 条不同的变异全部击杀：`zuRcMasterOn` 实现、迁移表达式、`delete out.location`、设置页 / 门面写入、三处去互斥、采样意愿、顶栏 / Tooltip / 观测 / 补丁的总门、挂载对账不残留，以及 11 条「把修复改回去」的回退变异。其中 16 条对应的测试读的是分片源码，要在分片上打才看得到（`S-M07`…`S-M29`）；只打产物那一遍的「存活」是落点不对，不是漏网。产物与分片跑完逐字节还原（`489ab01d`） |
| 夹具全量（超集产物，见 §6） | PASS 45 / NOT_RUN 4 / BLOCKED 2 / FAIL 0，控制台 0 错误。`../accept-fixture-run-superset/full/`。与上一轮（fa65f601：46 / 4 / 1 / 0）相比只差两处：`S42-legacy` 换成 `S42-parallel`（通过）；`S25-tip` 由 PASS 变 BLOCKED——夹具页默认没开状态条那一格，390px 下顶栏挂不上，没有可用锚点（不再临时切「旧位置」） |
| 主窗口（热重载，只读） | 23:21:44 部署，`__zusageGen` 7 → 8；迁移生效（`cfg.enabled: true`，LS 里仍没有 `enabled` 键、未被改写）；配置里没有 `location`；顶栏与状态条「系统状态」格同时存在；设置面板 DOM（未打开）里没有「展示位置」行、总开关为开、说明为新文案；`FATAL` 无字段。截图 `live-2321/`（零边距，只有插件自己的区域） |

## 6. 部署的是「超集」，不是工作树产物

部署时运行目录的 `overlay.js` 已被并行会话（enhance‑mention，v499）在 22:43 / 22:51 / 23:07 三次覆盖成「我的 fa65f601 + 它的增量」。直接部署工作树产物会把对方的功能从运行目录抹掉，所以以运行目录当前文件（`4291e654b99012a0`）为基线做三方合并：base = fa65f601，ours = 工作树 `489ab01d`，theirs = 运行目录文件。唯一冲突是 VERSION 台账那一整行，按「对方的行（v499 + 它的 v499 行）+ 本次对 v498 行的追加」合成。

产物 `f273739117c2b14c`（3204901 字节）。合并后做双向等价校验（去掉台账行）：「超集 − 对方增量」与工作树产物逐行一致，「超集 − 本次增量」与运行目录文件逐行一致；`node --check` 通过；上面的夹具全量就是在这个合并件上跑的。运行目录备份：`.pre-resmon-v498m-20261129-232144-overlay.js`。

**这份合并件不对应任何一棵源码树**：两条分支的 `src/overlay` 分片还没合并（v499 的分片在 `.worktrees/enhance-mention`，本批在 `.worktrees/resource-center`）。并行会话若再整包部署，会把本次改动从运行目录覆盖掉——提交 / 合并两条分支时要以任一方为底把另一方的分片改动合进来。

## 7. 顶栏宽度不封顶（23:28 用户指出，23:39 部署）

用户截图指出：顶栏折成了「+2」，而标题与顶栏之间空着一大片，「剩余的宽度够，是可以不用折叠的」。

**原因**：可用宽度公式里有一个 620px 的硬上限（`ZU_RC_TOP_MAX_AVAIL = 620`，沿用设计 demo 的演示值）：`avail = min(620, 行宽 − 标题簇左侧区域 − 标题预留 200 − 原生操作组宽 − 边距 28)`。主窗口（2560px 宽、左侧栏展开）实测：行宽 2221、原生操作组 180、标题簇 298；不封顶的可用宽度是 1805，被封在 620——组件 606px、显示 9 项、折 2 项，标题与组件之间空着 1110px。

**修法**：去掉上限。`avail = max(27, 行宽 − 标题簇左侧区域 − 标题预留 200 − 原生操作组宽 − 边距 28)`；标题预留与边距原样保留，窄窗下的收紧、降档、折叠、图标入口逻辑都没动。规格：`specs/resource-center-ui.md`「显示模式与可用宽度」、`specs/resource-center-interfaces.md` §B.7。

| 级别 | 结果 |
|---|---|
| 单测 | `overlay-resmon-topbar.test.cjs`「宽窗口不被 620 封顶…」：同一配置（A 双层 11 项）在 avail 620 时确实要折叠；行宽 2560 时可用宽度 2152、11 项全可见、完整档、组件宽度超过 620；图标入口一级仍按标题下限 48 另算；1024px 窄窗照常折叠、标题保有 200px。54 / 54 |
| 变异 | 把 620 封顶加回去 → 新用例红；把标题预留 200 改成 48 → 新用例与一批既有用例红 |
| 全量回归（第七轮，工作树构建 `03d143f069059ae3`） | Node 3573：3566 过 / 2 个既有环境红 / 5 跳过；Python 1647 全过 |
| 夹具全量（新超集 `8368fa268c1306f3`） | PASS 45 / NOT_RUN 4 / BLOCKED 2 / FAIL 0，控制台 0 错误。1481px：11 项全显示、0 折叠（紧凑档 690px，标题簇保有 440px）；1024px：极简档 +5；800px：+9；360px：仍放不下图标入口（既有结论）。`../accept-fixture-run-superset-uncapped/full/` |
| 主窗口（23:39，热重载代际 8 → 9，只读核验） | 顶栏 606px（9 项 + 「+2」）→ 1039px（11 项完整档，不折叠）；会话标题 298px 原样，标题与顶栏之间仍空着 784px；状态条那一格照常；`FATAL` 无字段。截图 `live-2339/main-window-topbar-uncapped.png`（零边距） |

部署的仍是超集：以 23:21 那份（`f2737391`）为合并基线叠加本次 10 行增量，双向等价校验通过；运行目录备份 `.pre-resmon-v498n-20261129-233926-overlay.js`。

## 8. 没做 / 没验证

- 没有在用户主窗口上重跑整套 42 场景（会占用窗口约 10 分钟，需用户授权）；主窗口上只做了上面的只读核验。
- 交互路径（点总开关、在「状态条显示」里勾那一格、切语言）只在夹具里验证过。
- 并行会话的 v499 与本批改动合并后，没有跑对方的测试（对方的用例在它的工作树里）；合并件只经等价校验与本批的夹具全量。
- `schemaVersion` 仍是 2：迁移规则依赖「v2 且缺 `enabled`」这个判据，只有未发布的开发机配置会命中；正式发版前不必升版本。
- `plans/04`、`plans/06`、`phase0/07`、`phase0/08` 里的旧描述是设计当时的记录：已就地加了「2026-11-29 已改」的说明并以 `plans/01` 的变更记录声明覆盖，没有整段改写；`demo/` 原型仍演示旧的互斥，属设计期冻结物。
