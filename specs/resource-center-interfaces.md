# 资源中心 · 冻结接口（跨模块契约）

本文件冻结各并行模块之间的接口。总规格见 [resource-performance-center.md](resource-performance-center.md)。**改名、改签名、改字段语义必须先改本文件**。

## A. 主进程采集器契约（`sysmon-client.cjs`，分片 `src/sysmon/`）

### A.1 分片与职责

| 分片 | 职责 | 所有者 |
|---|---|---|
| `00-sysmon-core.cjs` | 头部、V1 配置归一（逐字保留）、`RC_*` 常量、`normalizeRc/unionRc/rcNeeds/rcInterval`、`mkSample/rcClean/rcClock/rcDelta`、`rcRelay` | 集成者 |
| `01-sysmon-cpu-mem.cjs`、`02-sysmon-disk.cjs` | V1 系统 CPU / 内存 / 磁盘（逐字保留） | 集成者 |
| `03-sysmon-system.cjs` | 系统范围新采集器：network / diskIo / gpu / temperature / battery / processes / uptime | 采集-系统 |
| `04-sysmon-electron.cjs` | 应用（ZCode 进程树）与插件范围采集器、`getAppMetrics` 单例采样、进程树探针、进程级网络 / 磁盘 I/O / GPU、事件循环延迟、请求字节计量、受控目录扫描、自有子进程归属 | 采集-应用/插件 |
| `05-sysmon-client.cjs` | 采样器实例：V1 双定时器（逐字保留）+ V2 分组调度、合并冲刷、V1/V2 帧组装、导出 | 集成者 |

分片经 `scripts/build_sysmon.py` 拼接为**同一个** CommonJS 模块作用域：分片之间直接引用顶层函数与 `var`，没有 `require`/`module.exports`。新符号一律带 `rc`/`RC` 前缀且不与既有重名。

### A.2 采集组（`RC_GROUPS`，毫秒 `[下限, 上限, 默认]`）

`cpu`、`disk` 两组走 V1 定时器（既有常量）；V2 新增组：`sys` 5s（进程 / 运行时长 / 应用·插件 CPU 内存）、`dirs` 120s（目录扫描）、`net` 2s（网络）、`io` 5s（磁盘 I/O）、`gpu` 5s、`temp` 10s、`batt` 30s、`pnet` 10s（应用范围的进程级网络，2026-11-30 起；`[10000, 60000, 10000]`）。

### A.3 采集器登记

```js
rcRegisterCollectors([
  { key: "network:system", group: "net", timeoutMs: 4000, run: rcSampleNetworkSystem },
]);
```

- `key = "<metricId>:<scope>"`，必须是注册表内的键。采集器只在「该指标与该范围都被至少一个订阅者需要」时运行（`rcNeeds(rc, key)`），无需自行判断需求。
- `run(ctx)` 返回 Promise 或同步值，**永不 reject**（调度器兜底为 `error`），返回给 `mkSample` 的字段：

```js
{ state, quality?, unit, value?, values?, reason?, coverage?, source, detail?, retryMs? }
```

- `ctx`（调度器提供，只读；采集器私有基线放 `ctx.state`，跨拍存活）：

```js
{ key, group, intervalMs, log, cfg, rc, projectPath, projectPaths, platform, now: { monoMs, wallMs }, details: bool, state: {}, signal, tick }   // tick = 采集组拍号：同拍并发的采集器相同，按拍共享的外部读数以它为键（rcGpuDevUtilRead）
```

- `details=false` 时不得构建 `detail`（省 CPU）；`detail` 必须有界。
- 差分类采集器一律：`rcDelta(prev, ctx.now, ctx.intervalMs)` 返回 `null` → 重置基线并回 `loading`；计数器回退（任一源 delta 为负）→ 重置该源。
- 稳定结论（`unavailable` / `notApplicable`）带 `retryMs` 延长重探（如 600000），不必每拍重跑命令。
- `rcRelay()` 是跨热换存活的主进程级中继：`tx(n)` / `rx(n)` 记自有请求字节（累计），`track(proc, meta)` / `untrack(pid)` 登记自有常驻子进程。只记字节数与 pid / 出生时刻，**不记 URL、头、内容、命令行**。

### A.4 样本值约定（字段名即契约，渲染端格式化依赖它）

| key | unit | `value` | `values` | `detail`（仅有需求时） | quality / coverage |
|---|---|---|---|---|---|
| `network:system` | `bytes/s` | — | `{ rx, tx, rxTotal, txTotal }` | `{ ifaces: [{ id, rx, tx, rxTotal, txTotal }] }` | measured / `physical-interfaces` |
| `diskIo:system` | `bytes/s` | — | `{ read, write, readTotal, writeTotal }` | `{ devices: [{ id, readTotal, writeTotal }] }` | measured |
| `gpu:system` | `percent` | 最高利用率设备的利用率（多设备不相加） | `{ devices: [{ id, model, util, memUsed, memTotal }] }` | 同 values | partial / `device-utilization` |
| `temperature:system` | `celsius` | CPU 传感器（仅 GPU 时取首块 GPU；Linux 无 CPU 标则首个） | `{ sensors: [{ name, c, cpu?, kind? }], primaryKind?, sensorKind? }` | `{ sensors }` | Linux `hwmon` measured；非 Linux 经可选 Fastfetch 采集（完整状态/覆盖/质量映射见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md) §10） |
| `battery:system` | `percent` | 电量 | `{ charging, external, fullyCharged, timeRemainingMin, cycleCount, powerW }`（未知为 `null`） | 同 values | measured；无电池 → `notApplicable` `no-battery` |
| `processes:system` | `count` | 进程数 | — | — | measured |
| `uptime:system` | `seconds` | 开机秒数 | `{ bootWallMs }` | — | measured |
| `cpu:electron` | `percent` | 归一化 CPU（ZCode 进程树） | `{ procs, electronProcs, treeProcs, evP95Ms, evMaxMs }` | — | measured；`coverage: process-tree`，进程表不可用时 `electron-processes-only`；无 Electron → `unavailable` `no-electron` |
| `memory:electron` | `bytes` | ZCode 进程树常驻内存之和 | `{ workingSet, privateBytes, procs, electronProcs, treeProcs }` | — | partial——Electron 工作集与进程表 RSS 混合求和，可能重复共享内存（2026-11-30 审查前误标 measured）；`privateBytes` 仅 Windows，其余平台为 null；PSS 不提供（见表后说明） |
| `network:electron` | `bytes/s` | — | `{ rx, tx, rxTotal, txTotal, procs }` | — | macOS partial / `process-tree-nettop`（组 `pnet`）；其余平台 `unavailable` `no-process-traffic` |
| `diskIo:electron` | `bytes/s` | — | `{ read, write, procs }` | — | macOS / Linux partial / `process-tree`；Python 助手不可用 `unavailable` `no-helper`，助手与系统接口对不上 `unavailable` `helper-mismatch`；Windows `unavailable` `no-process-io` |
| `gpu:electron` | `percent` | GPU 时间占比 | `{ treeGpuMs, allGpuMs, deviceUtil, procs }` | — | macOS partial / `gpu-time-share`；其余平台 `unavailable` `no-attribution` |
| `processes:electron` | `count` | ZCode 进程树的进程数（= 明细行数） | — | `{ list: [{ type, service, pid, cpu, rss, ageSec }] }`（≤ 40 行；Electron 行带类型与服务名，其余行 `type: Process`、`service` 为可执行名基名） | measured |
| `uptime:electron` | `seconds` | 主应用启动至今 | `{ startedAt }` | — | measured |
| `storage:electron` | `bytes` | 已扫描目录合计逻辑字节 | `{ scanned, partial }` | `{ dirs: [{ id, label, bytes, quality, shared? }] }` | partial / `whitelisted-dirs` |
| `cpu:plugin` | `percent` | 可归属独立进程 CPU 合计 | `{ procs }` | `{ list: [{ id, pid, cpu, rss, ageSec }] }` | partial / `attributable-processes` |
| `memory:plugin` | `bytes` | 可归属独立进程 RSS 合计 | `{ procs }` | — | partial / `attributable-processes` |
| `processes:plugin` | `count` | 可归属独立进程数 | — | — | partial |
| `uptime:plugin` | `seconds` | 插件首次加载至今 | `{ startedAt }` | — | measured |
| `storage:plugin` | `bytes` | 插件自有目录合计 | `{ scanned, partial }` | `{ dirs: [{ id, label, bytes, quality, shared? }] }` | measured / `shared:true` 的行是宿主共享（用量库）只 stat 不扫；用量库路径由主进程加载器经 `createSysmonClient({ hostDbFile })` 传入统计链的 `dbFile()`（`hosts.zcode.db_path` 覆盖优先，否则四层宿主会话库镜像），采样器独立运行（单测 / 其它嵌入方）才回落内置的 env → HOME 镜像 |
| `network:plugin` | `bytes/s` | — | `{ rx, tx, rxTotal, txTotal }` | — | partial / `owned-request-layer` |
| `diskIo:plugin` | `bytes/s` | — | `{ read, write }` | — | Linux partial；其余 `unavailable` `no-process-io` |

**应用范围内存的取舍**（plans/02 把工作集 / Private / PSS 列为「候选实现路径，非现有支持证明」）：本批取 Electron `MemoryInfo` 直接给出的两个量——`workingSetSize`（三平台）与 `privateBytes`（仅 Windows），各自独立字段、单位都是字节、不相加、不折算成「独占」。PSS 不提供：Electron 没有进程级 PSS 接口，Linux 上理论上可由 `/proc/<pid>/smaps_rollup` 推导，但本批没有 Linux 实机，未实施、不宣称支持，字段缺席而不是 0。

`cpu:system`、`memory:system`、`storage:system`、`performance:system` 由调度器从 V1 结果镜像（`syncV1Samples`），无采集器。无采集器的键的静态声明在 `05-sysmon-client.cjs` 的 `RC_STATIC`。

`app.getAppMetrics()` 每次调用都会重开所有进程的 `percentCPUUsage` 测量窗——**整个主进程只允许资源中心在 `sys` 组拍点调用一次**；`cpu/memory/processes/uptime:electron` 四个采集器共用同一拍的那一次结果（模块级按拍缓存）。归一化 CPU = ΣΔ`cumulativeCPUUsage`(秒) ÷ (Δt 秒 × `os.cpus().length`) × 100，**不再除核数**。2026-11-30 起应用范围按 ZCode 进程树统计：Electron 进程仍取 `cumulativeCPUUsage`，其余树进程取 `ps` 累计 CPU 时间（macOS）或 `/proc` tick（Linux）；进程树探针同样 2000ms 窗内只探一次，口径与来源见 [app-scope-process-tree.md](app-scope-process-tree.md)。

## B. 渲染端接口（`overlay.js`，分片 `src/overlay/`）

### B.1 分片与拼接序（字典序，均在外层 IIFE、`spawnInstance` 之前）

`05-perf-observe.js` → `05-perf-patch-registry.js` → `05-perf-patches.js` → `05-project-open-folder.js`（既有）→ `05-resmon-registry.js` → `05-resmon-report.js` → `05-resmon-settings.js` → `05-resmon-store.js` → `05-resmon-tooltip.js` → `05-resmon-topbar.js` → `05-resmon-zz-boot.js` → `05-status-rotator-runtime.js`（既有）

规则：
- 顶层只允许 `var` 声明与 `function` 声明；**不得在顶层调用其它模块的函数或读其它模块的顶层变量**（拼接序决定执行序，跨模块访问一律发生在函数体内）。
- 风格沿用既有分片：`var` + `function` 声明、字符串拼接、`L("中文", "English")` 双语、`stale()` 代际守卫、动态文本一律转义。
- 每个入口先过守卫：`window.__zusageMobileMode` 为真（移动远控页）→ 不挂载、不起观测器 / 补丁、不发 pluginRequest；`stale()` → 异步回调直接返回。
- 新增定时器、监听器、observer 必须登记到本模块的 dispose，`zuRcDispose()` / `zuPatchDispose()` / `zuPerfStop()` 一撤即净。
- 不新增 window `scroll` / `resize` 监听（规则 §4 监听预算）：顶栏几何只由 `zuRcTick()`（既有 600ms 对账拍）+ 顶栏容器上的一个 `ResizeObserver` + 锚点 `MutationObserver` 驱动。
- **锚点 `MutationObserver` 不吃自身写入**（2026-11-30 空载治理）：回调过滤本批 mutations——全部 target 都落在 `zuRcTopRoot` 内部的批次直接忽略（组件写值 / 写 title / 写样式触发的记录不再回环进对账），任一 target 在组件外（宿主 React 重写标题、锚点换节点、根被摘除等）照旧触发；组件自身挂载 / 摘除的批次 target 在组件外，不受影响。
- **数值刷新不触发同步回流**（同上）：`zuRcTopWriteValues` 之后的溢出复核不再同步 `getBoundingClientRect()`（写后立即读 = 强制回流），延后到下一帧 rAF 复核——仍超宽才置脏重判，未超宽零成本；数值列 `font-variant-numeric: tabular-nums` 使数字等宽、写值不改变列宽，是延迟复核的前提。挂载决策（`zuRcTopDecide`）内部的「渲染 → 量宽 → 降档」试探循环保持同步（只发生在配置 / 几何变化时，不随数据帧发生）。
- HTML 中的类名前缀：`zu-rc-`（资源中心）、`zu-perf-`、`zu-patch-`。

### B.2 门面（`05-resmon-zz-boot.js`，集成者维护；既有分片只调这些）

| 函数 | 由谁调用 | 语义 |
|---|---|---|
| `zuRcNormalizeCfg(raw)` | 00 `loadSysmonCfg`（注册表已就绪时）、06 跨窗同步 | 归一化入口（转 `zuRcRegNormalize`），保留 V2 键 |
| `normalizeSysmonCfgRuntime(raw)` | 09 状态条「系统状态」设置卡的三处写路径（指标 / 卷 / 警告色、格式、间隔 / 阈值） | 运行期归一化：注册表就绪走 `zuRcNormalizeCfg`，未就绪（切片沙箱）退回 V1。2026-11-29 之前这里直接调 V1 归一化——改一下阈值就把总开关 `enabled` 等 V2 键写丢、顶栏被拆 |
| `zuRcOnFrame(frame)` | 00 `window.__zusageSysmon` 写完 V1 后 | 入库 → 同步观测/补丁 → 通知监听者 → 顶栏/Tooltip 原地刷新 |
| `zuRcTick()` | 12 `heavy()` 末尾（600ms） | 顶栏锚点对账与响应式重判（内部 250ms 节流 + 24px 迟滞）；末尾补跑一次模块同步 `zuRcSyncModules()`（见下「两个同步触发点」） |
| `zuRcWantsSamples()` / `zuRcWantsDetails()` | 00 `sysmonWantRecalc` | 顶栏 / Tooltip 是否需要采样与明细 |
| `zuRcMasterOn()` | 顶栏 / Tooltip / 观测 / 补丁 / 设置 / 12 `sysmonInterested` / 门面 | 资源中心总开关：`!!cfg.enabled`（`cfg` = 归一化后的 `state.sysmonCfg`）。**与 `state.show.sysmon` 无关**——那是状态条「系统状态」格的开关（2026-11-29 起） |
| `zuRcMounted()` | 门面 `__zusageRc.mounted()`、测试 | 顶部组件已挂载（只读）。**不再**用于抑制状态条的「系统状态」格与精简 chip——两套各自独立开关、并行显示 |
| `zuRcSettingsHtml()` | 06 `buildPanel` | 返回「资源与性能中心」分区 HTML |
| `zuRcSettingsChange(el)` / `zuRcSettingsClick(el)` | 09 面板事件委托 | 返回是否已处理 |
| `zuRcSettingsSync(panel)` | 09 `syncPanel` | 回填 |
| `zuRcDispose()` | `__zusageDispose` | 撤顶栏 / Tooltip / 观测器 / 补丁 / 监听 |
| `zuRcActiveProjectPath()` | 顶栏 / Tooltip 的 `ctx.projectPath` | 当前可见的本地 pane 的工作区路径（远端 / 带工作区身份的分栏不提供；无则 `""`） |
| `window.__zusageRc` | QA harness / 排障 | 本地诊断句柄（与 `window.__zusageDiag` 同类，非遥测）：`cfg / setCfg / master([on]) / store / sample / view / tip(selector, tab, metricId, pin) / tipHide / topSync / mounted / patches / conflict / perf / report / lagfix`；`master(on)` 等价设置面板「启用资源与性能中心」：经 `zuRcSetCfg({ enabled })` 写总开关（持久化 + 重发订阅），返回当前开关值；**不传参数只读**（返回当前开关值，不改配置——2026-11-30 前缺省参数会被当成 `false` 写回，只想读状态的 QA 调用会把总开关关掉）；不碰 `state.show.sysmon` |

**启动链**（2026-11-29 审查修复）：00 分片顶层求值 `state.sysmonCfg = loadSysmonCfg()` 时注册表的 `var` 还没赋值，只能走 V1 归一化——它返回只含 8 个 V1 键的新对象。门面分片顶层的「升级句」因此**回 localStorage 重读原文**再 `zuRcRegNormalize(raw)`，V2 键（总开关 `enabled`、皮肤、范围、观测、补丁、指标排序…）才留得下来；读不到 LS（切片沙箱）或原文损坏时退回用内存里的 V1 对象升级（旧键旧值带走、新增项按默认）。两句之间没有任何对 `sysmonCfg` 的写入，重读是安全的。此前升级句拿的是被 V1 剥过的对象：每次注入（热重注入、重启、刷新）V2 键都回默认、总开关被打回关，「v2 缺 `enabled` 按开迁移」永不生效。回归：`tests/overlay-lifecycle.test.cjs`「config survives injection」三例与「editing the status-bar System status card keeps the resource center V2 keys」。

**分栏采样意愿**（12 `sysmonInterested`）：资源中心开着时本地分栏要采样并上报项目路径；远端分栏（带工作区身份）不在这里单独触发采样——顶栏显示的是本机资源，整窗远端时它不挂、没有显示面。

**观测 / 补丁有两个同步触发点：帧入口与对账拍**，都调 `zuRcSyncModules()`（内部依次同步观测 `zuPerfSync` 与补丁 `zuPatchSync`）。只靠帧入口时总开关关不掉观测：关总开关 → 渲染端退订 → 主进程只给 `want=true` 的窗口推帧 → 不再有帧 → 「停用」永远等不到触发（2026-11-29 真机验收后用夹具复现：关总开关后观测器一直跑到模拟主进程推来下一帧才停）。`zuRcSyncModules()` 自带签名门——配置签名未变、store 未脏、换代签名未变时立即返回——所以对账拍多调一次的代价只是一次小签名计算；store 换代签名只在总开关开且任一 store 类补丁被请求时才计算（总开关关着时没有补丁能在位）。承诺：关总开关后至多一个对账拍（600ms）内观测与补丁停用；补丁 / 观测选项的变更同样至多一个对账拍内生效，不再依赖下一帧（帧间隔可以是 2～5 秒，只开慢指标时更长）。

### B.3 注册表与配置（`05-resmon-registry.js`）

```js
var ZU_RC_SCOPES   // [{ id, zh, short, en, shortEn, icon }]  system / electron / plugin
var ZU_RC_METRICS  // 11 项，按默认显示序：cpu, memory, storage, network, diskIo, gpu, temperature,
                   // battery, processes, uptime, performance
  // 每项：{ id, zh, en, icon, scopes:[适用范围], unit:{system,electron,plugin}, on:默认开, prio:默认优先级,
  //        pct:{scope:是否百分比型}, head:{scope:[zh,en] 顶部标签覆盖},
  //        frame?:{scopes:[合成一段的范围], sample:取值范围, head:[zh,en]} }   // frame 仅 performance：帧值只归属窗口
  // 消费 head / frame.head 时按语言取（数组 → L(h[0], h[1])），不得把数组直接当字符串渲染
function zuRcMetricDef(id)          // def | null
function zuRcScopeDef(id)           // def | ZU_RC_SCOPES[0]
function zuRcIcon(name, cls)        // 24×24 viewBox、stroke 1.7 currentColor 的内联 SVG 串
function zuRcApplicable(id, scope)  // 注册表是否支持该组合
function zuRcDefaultCfg()           // 全新的 v2 默认对象（深拷贝）
function zuRcRegNormalize(raw)      // 归一化：先按 V1 规则保旧键，再叠加 v2（缺省即默认，非法回默认）；门面 zuRcNormalizeCfg 即它
function zuRcCfg()                  // → state.sysmonCfg
function zuRcSetCfg(patch)          // 深合并已知键 → 归一化 → persistSysmonCfg() → sysmonWantRecalc(true)
                                    //   → zuRcStoreNotify("cfg")；返回 { ok:true, cfg } 或 { ok:false, errors:[{key,msg}] }
                                    //   离开 custom 时调用方显式带了 customPatchSnapshot 对象就以它为准（一键还原 / 恢复默认清空快照），没带才自动存当前补丁选择
                                    //   传 protectionMode:"balanced" 时补丁取值按当前 ZCode 版本的验收表现取（已在均衡再传一次同样重取；不动自定义快照）
function zuRcRcBlock(cfg)           // → sysmon-sub 的 cfg.rc 块
function zuRcReasonText(reason)     // 原因码 → 本地化短文案
function zuRcEsc(s)
function zuRcFmtBytes(n)            // "1.2G" / "820M" / "36M" / "0B"；非有限数 → "—"
function zuRcFmtBytesFull(n)        // "1.2 GB"
function zuRcFmtRate(bps, full)     // full ? "2.4 MB/s" : "2.4M/s"
function zuRcFmtSec(s)              // "2d 5h" / "3h 21m" / "45m" / "30s"
function zuRcFmtMs(v)               // "18ms" / "186ms"
function zuRcFmtInt(n)              // 千分位
function zuRcSevOf(id, scope, sample, cfg, now)        // 瞬时 normal | warning | critical
function zuRcSevSmoothed(id, scope, sample, cfg, now)  // 预警连续 2 个不同 sampledAt 确认、危险立即、恢复 1 拍
```

图标名（`zuRcIcon`）：`cpu memory storage network diskIo gpu temperature battery processes uptime performance activity monitor app puzzle settings down up left right warning pin download copy refresh info x check grip layout wrench zap list eye clock panel search chevron`。

**配置 schema v2（`zusage3.sysmonCfg`，唯一事实源是 `zuRcDefaultCfg` 与 `zuRcNormalizeCfg`）**

| 键 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `schemaVersion` | 2 | 2 | 读入缺省按 v1 迁移，写回恒 2 |
| `enabled` | `true` \| `false` | `true` | 资源中心总开关（2026-11-30 用户决定默认开；归一化：显式布尔与 0/1 照用，缺键或其它值 → `true`，只有显式关才关）。原 `location` 键删除，读到的旧值一律忽略 |
| `skin` | `A` \| `B` \| `C` | `C` | 双层 / 单行双值 / 范围切换 |
| `format` | `auto` \| `full` \| `compact` \| `minimal` | `auto` | V1 键沿用 |
| `enabledScopes` | `string[]` ⊆ 三范围，≥ 1 | 三项全开 | 空回 `["system"]` |
| `activeScope` | ∈ `enabledScopes` | `system` | 皮肤 C 当前范围 |
| `compareScopes` | 2 元素、不重复、∈ `enabledScopes` | `["system","electron"]` | 皮肤 A / B 配对；只剩一范围则单值 |
| `metricOrder` | 11 项白名单 | 注册表序 | 去重、剔非法、缺项补尾 |
| `metricPriority` | `{ id: high\|normal\|low }` | cpu / memory / performance=high；storage / network / gpu=normal；其余 low | |
| `metrics` | `{ cpu, mem, memory, disk, storage, network, diskIo, gpu, temperature, battery, processes, uptime, performance }` | cpu / memory / storage / network 开，其余关 | `mem≡memory`、`disk≡storage` 同值双写（旧读路径零改动） |
| `autoCollapse` | bool | true | |
| `alertPriority` | bool | true | |
| `warnColors`、`projectVol`、`systemVol`、`intervalMs`、`diskIntervalMs`、`thresholds.{cpuWarn,cpuCrit,memWarn,memCrit,diskFreeWarn,diskFreeCrit}` | V1 键 | V1 默认 | 逐字沿用 |
| `netIntervalMs` | 2000–60000 | 2000 | |
| `ioIntervalMs` | 2000–60000 | 5000 | |
| `dirScanIntervalMs` | 30000–600000 | 120000 | |
| `gpuIntervalMs` | 3000–60000 | 5000 | |
| `tempIntervalMs` | 5000–120000 | 10000 | |
| `batteryIntervalMs` | 10000–600000 | 30000 | |
| `procNetIntervalMs` | 10000–60000 | 10000 | 应用范围的进程级网络（组 `pnet`；`nettop` 单次固定约 5 秒出结果） |
| `history` | bool | true | 15 分钟内存 ring |
| `thresholds.warnMs` / `badMs` | 1–4999 / 2–10000 | 50 / 100 | 性能独立阈值；`warnMs ≥ badMs` 非法回退 |
| `thresholds.batteryLow` | 1–99 | 20 | |
| `observe` | bool | true | 只读观测总开关 |
| `collectSec` | 1 \| 3 \| 5 \| 10 \| 30 | 5 | 观测聚合周期 |
| `observations` | 16 个 bool | `frame longtask laf lafCtx dom scroll input session older switch pane browser internal jump` 开；`timer` `anchor` 关 | |
| `protectionMode` | `observe` \| `balanced` \| `custom` | `observe` | `observe` 时强制 `patches` 全 false；每次传 `balanced` 都按 `zuPatchBalancedSet()` 重取 `patches` |
| `patches` | `{ throttle adaptive switchGuard hidden bigSession mask paneSwitch paneHold refocus pace cv quiet backfill stormGuard }` | 全 false | 9 常规 + 5 实验 |
| `customPatchSnapshot` | 同 `patches` | 全 false | 离开 custom 前存快照（调用方显式带了快照对象时以它为准） |
| `throttleMs` | 30–1000 | 120 | |
| `diagnostics` | `{ log, logBudgetMB, retentionDays }` | `{ false, 50, 14 }` | `logBudgetMB` ∈ 20/50/100/200；`retentionDays` 1–30 |

阈值关系非法（CPU / 内存 `warn ≥ crit`、磁盘 `warn ≤ crit`、性能 `warnMs ≥ badMs`）由 `zuRcSetCfg` 拒绝：不写入、返回 `errors`、保留原生效值。

**`cfg.rc`（随 `sysmon-sub` 发给主进程）**：`{ proto: 2, metrics: [启用的指标 id], scopes: enabledScopes, intervals: { cpu: intervalMs, disk: diskIntervalMs, dirs: dirScanIntervalMs, net: netIntervalMs, io: ioIntervalMs, gpu: gpuIntervalMs, temp: tempIntervalMs, batt: batteryIntervalMs, pnet: procNetIntervalMs }, details: 是否需要明细 }`。

### B.4 共享 store（`05-resmon-store.js`）

```js
function zuRcStoreOnFrame(frame)        // 校验（v===2、gen/seq、注册键、有限数）→ 入库 → 历史 ring → zuRcStoreNotify("frame")
function zuRcStoreGet()                 // { at, gen, seq, caps, s: { "id:scope": sample } } | null
function zuRcStoreSample(id, scope)     // 样本 | null（主进程 V2 样本或渲染端本地样本）
function zuRcStoreView(id, scope, ctx)  // 视图模型（下）
function zuRcStoreHistory(id, scope)    // [{ t, v }]，旧→新，有界；v 取样本主值
function zuRcStorePublish(key, sample)  // 渲染端本地发布（观测模块用）；样本形状同 V2
function zuRcStoreSubscribe(fn)         // 每次入库 / 发布 / 配置变化后回调（无参，须廉价）
function zuRcStoreUnsubscribe(fn)
function zuRcStoreNotify(kind)          // kind ∈ frame | local | cfg
function zuRcStoreEventPush(rec)        // 有界事件时间线（旧→新），rec 见 perf-observe.md；容量（ZU_RC_EVENT_MAX=200）溢出逐条计数
function zuRcStoreEvents()              // 时间线只读视图
function zuRcStoreEventDropped()        // 本代际事件环溢出丢弃条数（累计只增；dispose 清零）；日志状态行「事件环丢弃 N」
function zuRcStorePerf()                // 最近一次 zuPerfSnapshot() 的缓存 | null
function zuRcStoreHasV2()               // 是否收到过 V2 帧
function zuRcStoreV1Frame()             // V1 sysFrame（顶栏 / Tooltip 读卷表用）
function zuRcStoreDispose()
```

**视图模型** `zuRcStoreView(id, scope, ctx)`，`ctx = { cfg, now, projectPath, density }`（`density` ∈ full / compact / minimal，缺省 full）：

```js
{
  state: "ok" | "loading" | "stale" | "error" | "unavailable" | "notApplicable" | "disabled" | "unknown",
  text,      // 顶部紧凑文案："23%" "1.2G" "↓2.4M/s" "读 4.2M/s" "52°C" "2d 5h" "18ms" "—" "不适用"
  full,      // 明细文案："23.4%" "1.2 GB" "↓2.4 MB/s"
  sub,       // 次行文案或 null（网络 "↑460 KB/s"、磁盘 I/O "写 1.6 MB/s"、内存 "8.6 / 16 GB"）
  cls,       // "" | "green" | "yellow" | "red" | "dim" | "blue" | "purple" | "muted"（muted：禁用 / 未知的中性灰）
  sev,       // "normal" | "warning" | "critical"
  pct,       // 百分比型且 state==="ok" 时的 0–100 数值（2px 进度线），否则 null
  est,       // quality === "estimated"
  partial,   // quality === "partial"
  stale, ageSec,
  reason, reasonText,
  title      // 完整可访问文案
}
```

派生规则：`stale` = 年龄 > `max(3 × sampleIntervalMs, 20000)`；`disabled` = 指标或范围被关；`unknown` = 无任何数据；`loading` = `state:"loading"` 或从未采样。过期与错误不参与告警（`sev:"normal"`、`cls:"dim"`）。`storage:system` 的值取 V1 `frame.disk` 主卷（项目卷优先）经既有按窗裁剪逻辑（`ctx.projectPath`）。`performance:electron` 的标签固定「帧 P95」、`performance:plugin` 固定「任务」，由调用方按 `ZU_RC_METRICS[].head` 取。

### B.5 观测（`05-perf-observe.js`）

```js
function zuPerfStart(opts)     // 幂等；opts = { collectSec, warnMs, badMs, observations: {…15 键} }
function zuPerfStop()          // 幂等；撤 observer / rAF / 监听 / hook，清 ring
function zuPerfSync()          // 读 zuRcCfg() 与总开关决定 start/stop（配置变化、帧到达时调用）
function zuPerfSnapshot()      // 纯数据快照（perf-observe.md §E）；2026-12-04 起 longTask/laf 带 sinceStart 累计
function zuPerfMark(name, ms)  // 插件自身任务插桩；永不抛
function zuPerfTimerRecord(rec) // T1 定时器归因记录（补丁模块调用）：rec = { t, mt, ms, interval, name, loc, kind? }，存最近 10 条进 snapshot.timer.detail；interval / name / loc 映射到明细的 delay / src / invoker（interval 非有限数记 null，不落 0）；kind ∈ timeout | interval（缺席按 timeout）
```

- 快照 `timer`：T1 未启用或观测关闭为 `null`；启用时 `{ supported, lost, epoch, count, max, detail }`——`supported` 取自补丁分片的只读 `zuPatchTimerProbeState()`（已装 true / 没装上 false；探测缺席或抛错按 false），`lost` = 包装曾被宿主替换。
- 快照累计口径（2026-12-04）：`longTask.count/max/totalMs` 与 `laf.count/max` 是**采集拍周期值**（每拍清零）；同对象新增 `longTask.sinceStart = { count, max, totalMs }` 与 `laf.sinceStart = { count, max }` = 自本次挂载以来的累计，只增不清、stop/start 重置；消费方（报告 / 日志）写「本周期」与「以来累计」两种口径，不混用。

- 每 Renderer 至多一条 PerformanceObserver（同实例两次 `observe`：`longtask` 与 `long-animation-frame`）、至多一条 rAF 链。
- 每个 `collectSec` 经 `zuRcStorePublish` 发布 `performance:electron` 与 `performance:plugin` 样本，事件经 `zuRcStoreEventPush` 入时间线。
- 提交 / 通知计数经 `window.__zuPerfNotify`（`turn-stats.js` 的 `subscribeStore.update()` 顶部调用，集成者添加）。

### B.6 补丁（`05-perf-patch-registry.js`、`05-perf-patches.js`）

```js
function zuPatchInstall(spec)      // { patchId, owner, target, method, wrapperFactory, identityCheck, dependencies }
function zuPatchRestore(patchId)   // 仅 target[method] === 自己的包装时还原
function zuPatchRestoreAll(reason) // dispose / 热重载 / 关总开关 / 一键还原
function zuPatchStatus()           // [{ patchId, requestedEnabled, appliedState, reason, appliedAt, hint? }]
function zuPatchProbe(patchId)     // → { patchId, applicable: true|false|null, detail }：只读适用性探测（不安装、不包装、不写属性、不改配置）
function zuPatchProbesAll()        // → [{ patchId, applicable, detail }]：全部补丁 id 逐项探测；触发点仅设置页补丁分区渲染与门面按需调用
function zuPatchSync()             // 读 zuRcCfg() 与冲突态，逐项安装 / 还原
function zuPatchExternal(signals)  // 外部 lagfix 检测结果 → 冲突态（fail-closed）
function zuPatchConflict()         // → null | { since, signals:[…] }
function zuPatchBalancedSet()     // → { patchId: bool }：当前 ZCode 版本已登记为已验收的常规项（bigSession 与实验恒 false）；每次现读宿主版本，不经缓存
function zuPatchBalancedAvailable() // → bool：当前 ZCode 版本至少一项常规项（bigSession 除外）已登记；设置页据此放开或禁用「均衡」
function zuPatchHostVersion()    // → string：window.__zusagePluginState.hostVersion（主进程 pushPluginState 下发 app.getVersion()）；拿不到为 ""（未登记）
function zuPatchDispose()
function zuPatchWrapSignals()    // → [{ kind, detail }]：方法包装指纹（wrap-store / wrap-replaced / wrap-timer / probe-error），只读、永不抛
function zuPatchTimerProbeState() // → { installed, lost }：T1 包装当前是否在位 / 是否曾被宿主替换，只读
function zuPatchTakeStoreDirty() // 读并清「store 可能已换代」脏标记；门面据此强制重跑 zuPatchSync
```

`appliedState` ∈ `off | applied | deferred | conflict | unverified | hostReplaced | selfDisabled`。期望（配置）与实际（Registry）分离。`zuPatchStatus()` 每行另带可选 `hint` 分类码（`self-noop | self-disabled | host-version-missing | host-unregistered | experimental | patch-unverified | ""`，门开着为空串；判定优先级与验收路径见 perf-patches §D），是稳定枚举不是文案——设置页负责经 `L()` 映射，旧消费方不读该字段不受影响。`applicable === false` 的补丁在设置页写明「当前 ZCode 没有这项优化作用的目标」；真机只读探针走 `window.__zusageRc.patchProbes()`。

**外部包装的 fail-closed**：安装链每次包装目标前自检——目标对象或当前函数值上带 `__lagfix*` 自有属性（上游 lagfix 的包装标记）、或 `window.setTimeout/setInterval` 非原生且不是本插件 T1 的包装 → 该补丁 `conflict`、不叠加，并把信号喂 `zuPatchExternal`。本插件自己创建的每个包装都记入 `ZU_PATCH_OWN_WRAPS`（WeakSet）：快照漂移判定只对「快照与当前值都不是本插件包装且不相等」报 `wrap-replaced`，本插件正常退场（restore）只刷新快照、不报信号，冲突态随信号消失自愈。

**宿主验收门**：模块级 `ZU_PATCH_VERIFIED_HOSTS`（ZCode 版本 → 已验收补丁 id 列表）登记通过真机验收的组合；未登记的补丁即使配置开启也只到 `unverified`、不安装。键只有 ZCode 版本一种：版本号由主进程 `inject-main.cjs` 的 `pushPluginState` 随插件状态推送（`hostVersion`），拿不到按未登记处理（不回退插件运行版本）；ZCode 升级到未登记版本，补丁与均衡预设自动回到未验收态。已在位的包装层每次同步同样过门（`zuPatchInstall` 复用分支先过门再复用，不过即还原并标 `unverified`）。门按补丁逐项登记，对包装类（`zuPatchInstall` 第 ⑤ 步）、直接改 DOM 的五个分支（refocus / paneHold / mask / paneSwitch / cv）与四个状态型补丁（adaptive / switchGuard / hidden / quiet——生效点在 throttle 包装的分支里、只认 `applied`）同样生效；2026-11-30 审查前状态型四项漏门，只登记了包装类的宿主上它们会跟着直接生效。`protectionMode === "balanced"` 的集合 = `zuPatchBalancedSet()`；仅当 `window.__zuPatchDevBypass === true`（开发验收专用，不出现在任何 UI）时放行未验证补丁的安装。`window.__zuPatchRegistry.hostsVerify` 是同一道门的登记入口，同样只在 `__zuPatchDevBypass === true` 时生效——页面脚本不能借它绕过验证。自有订阅（`turn-stats.js` 的 listener 带 `__zuOwnListener` 标记）对通知合并直通。

### B.7 顶部组件 / Tooltip / 设置 / 报告

```js
// 05-resmon-topbar.js（窗口单例）
function zuRcTopSync()               // 幂等对账：锚点 → 挂载 → 皮肤/密度/折叠 → 原地写值
function zuRcTopMounted()            // 顶部组件已挂载
function zuRcTopWants()              // { want, details }
function zuRcTopDispose()
// 05-resmon-tooltip.js（窗口单例）
function zuRcTipShow(anchor, tab, metricId, pin)   // tab ∈ overview system electron plugin performance diagnostics
function zuRcTipHide()
function zuRcTipIsOpen()
function zuRcTipWants()              // { want, details }
function zuRcTipDispose()
// 05-resmon-settings.js
function zuRcSetHtml()               // 分区 HTML（五子 Tab，当前 Tab 存 zusage3.resTab）
function zuRcSetChange(el)           // → 是否已处理
function zuRcSetClick(el)            // → 是否已处理
function zuRcSetSync(panel)          // 回填：焦点在输入框内不覆写其值；行内错误只在写入成功路径清除
function zuRcSetOpenSub(sub)         // 幂等打开指定子页（与手点子 Tab + 子页按钮等价）；Tooltip「诊断报告」入口用它
function zuRcSetResetPatch()         // 「恢复默认设置」的重置补丁：V2 默认值 + 当前主开关与 V1 键（见下「重置范围」）；注册表缺席返回 null
// 05-resmon-report.js
function zuRcReportText()            // 纯文本报告
function zuRcReportHtml()            // 转义后的预览 HTML
function zuRcAbTemplateHtml()        // A/B 验收模板（待测表，不是测量结果）
function zuRcMigratePreviewHtml(raw) // lagfix.settings.v1 → v2 映射预览
function zuRcMigrateApply(raw)       // 用户确认后的白名单导入（补丁一律导入为关）；→ { ok, applied, skipped, errors }
function zuRcLagfixDetect()          // 外部 lagfix 信号并集 → null | { since, signals:[{ kind, detail }], settings? }；settings = 渲染端 lagfix.settings.v1 只读原样
function zuRcConflictHtml(signals)
```

**报告只读快照的真实形状**（2026-12-04 起，锁定用例 `tests/overlay-resmon-report.test.cjs` 夹具即此形状）：`snap.dom` 是对象 `{ count, peak, heapMB, turns }`（不再是裸数字）；LoAF 上下文计数在 `laf.ctxCounts`；补页历史在 `snap.older.events`（明细条目 `{ t, mt, ms?, ok?, rowsBefore?, rowsAfter?, trigger?, prepend?, px? }`）；会话桶 `visible`、浏览器 `focus`/`webview`、面板 `open`/`detected` 是 `1/0/null` 三态数字，报告端按三态渲染（1↔Y、0↔N、null↔未知），不做 `=== true` 比对。插件版本读 `__zusagePluginState.version`、缺席回退 `currentVersion`（plugin-updater.cjs 推送键），两者都截 32 字符。Long Task / LoAF 行同时写「本周期」（采集拍清零）与「以来累计」（`sinceStart`，缺席时如实只写本周期）。资源监控自身开销段在合计之外，把 P95 超过「普通 UI 更新 P95 <4ms」目标的自有任务逐个单列（只陈述数值，不归责）。补丁行在 `reason` 之后附条目自带 `hint` 字符串（`typeof === "string"` 守卫、截 80，字段缺席不占位）。

**「恢复默认设置」的重置范围**（2026-11-30 修复）：`zuRcSetResetPatch()` 只把资源中心自己的 V2 配置写回默认；总开关 `enabled` 与状态条「系统状态」格共用的 V1 键（00 分片 `normalizeSysmonCfg` 归一的那一组：`format`、`intervalMs`、`diskIntervalMs`、`warnColors`、`projectVol`、`systemVol`、六个资源阈值，以及 `metrics` 的 CPU / 内存 / 存储三个显示开关）沿用当前生效值。补丁快照 `customPatchSnapshot` 属于资源中心自己的 V2 配置，随重置回到默认（全关）——`zuRcSetCfg` 在离开 custom 时，调用方显式带了快照对象就以它为准；没带才把当前补丁选择存进快照（此前无条件存，重置与「一键还原新增宿主补丁」显式带来的全关快照被它盖掉，切回自定义会把已清掉的补丁选择恢复出来）。此前把整份 `zuRcDefaultCfg()` 原样写入——重置一次就把总开关关掉、把状态条那一格的间隔与阈值一并打回默认，与设置行的文案相反。回归锁在 `tests/overlay-resmon-settings.test.cjs`（用 00 分片的真实 `normalizeSysmonCfg`，同名替身会把这条链盖住）。

**挂载态对账已删除**（2026-11-29）：原先的 `zuRcMountSync()` 在顶部组件挂载态变化时调 `syncSysmonChip()`，保证「顶部组件与旧位置系统状态格恒恰好一个在显示」。两套改成各自独立开关、并行显示之后，状态条那一格不再看顶栏有没有挂上，这段整体删除；`zuRcOnFrame` / `zuRcTick` 也不再调它。

**顶部组件的宽度判定**（`05-resmon-topbar.js`，锁定用例在 `tests/overlay-resmon-topbar.test.cjs`）：

- 常规可用宽度 `avail = max(行宽 − 标题簇左侧区域 − 标题预留 200 − 原生操作组宽 − 28, 27)`，**不封顶**（2026-11-29 起去掉 demo 的 620px 上限：有空间就不折叠），从**标题簇左缘**起算到行右缘。标题簇左侧区域 = 行首格左缘 − 行左缘（ZCode 4.0.0 真机是 232px：行从 x=5 开始、标题簇从 x=237 开始）；按整个行宽算会多出这段「可用」，窄窗下顶栏把它占掉、会话标题被挤成 0（2026-11-29 真机验收 1024 / 800 / 360px 三档实测）。**原生操作组宽不含本组件自身**：已挂载时扣掉自身宽、外边距与列间距。不扣的话，同一宽度下显隐取决于历史路径（先在宽处挂成完整、再缩窄时把自己算进去而消失）。图标入口一级的同款公式把标题预留换成标题下限 48px。
- 形态依次为 完整 → 紧凑 → 极简 → 按优先级逐项折叠 → 图标入口 → 隐藏。图标入口一级按标题下限 48px 另算一份可用宽度（`availNarrow`）：只要标题不会被挤到 48px 以下就保留图标入口（360px 窄窗仍有入口）；连图标入口都放不下才整体隐藏，并记 `FATAL.rcTopHidden = 1`。
- 24px 双向迟滞按「当前形态实际依据的可用宽度」算：常规形态看 `avail`，图标形态或入口隐藏看 `max(avail, availNarrow)`（常规值在钳底区间恒为 27，看不到变化，否则隐藏后永不回升、图标形态下标题被挤穿也不重判）。
- 每次决策整体重建按钮节点；配置变更后的重建经 `zuRcTopSync` 的 250ms 节流延后落地，落在一瞬的按下与松开之间的点击会被吞掉，不产生错误状态。验收脚本改配置后要等重建落地再点。
- Tooltip `.zu-rc-tip` 外宽 450（`box-sizing:border-box`，含 1px 边框），与既有 `.zu-sys-tip` / `.zu-sv-card` 同惯例。
- **隐藏原因在设置可见**（`plans/01` 顶部组件「在设置可见原因」）：设置「显示」页的总开关行下按 `zuRcTopStatus()` 给一句中性状态，不标红、不参与挂载决策、不量几何。`zuRcTopStatus()` 里：已挂载看真实挂载态；总开关关闭（`off`）、本窗分栏全是远端会话（`remote`）、全部指标已关闭（`empty`）、配置读不到（`unavailable`）这四种**按当前配置现算**——开关刚翻转、下一次顶栏决策还没跑的时候不会读到过时的原因；「没找到可用的顶栏位置，暂不显示」（`no-anchor`）和「窗口太窄」（`narrow`）是上一次决策的几何结论（`zuRcTopWhy`），此外一律是「等待布局判定」（`pending`）。这一行随设置面板的周期同步（`zuRcSetSync`，不超过 1 秒一次）原地刷新，跟随顶栏决策。

## C. 主进程白名单动作（`inject-main.cjs`，渲染端经 `pluginRequest(action, payload, cb)` 调用）

来源门与订阅链同款（主窗口 + 本地宿主页）；远端 / 外部页面不可达。每个动作入参逐字段校验，非法即 `{ ok:false, error }` 且零副作用；旧主进程对全部 `resmon-*` 拒答，渲染端一律按「不可用」降级、不冒数据。

| action | 入参 | 结果 | 约束 |
|---|---|---|---|
| `resmon-log-config` | `{ enabled, budgetMB, retentionDays }`（预算取离散档位，天数 1–30） | `{ ok, log }` | 诊断日志启停；默认关 |
| `resmon-log-append` | `{ lines }`（条数与单行长度有上限） | `{ ok, written, dropped }` | 未启用拒写；URL / 凭据 / 控制字符整行丢弃，任意绝对路径（位于起始边界的 `/…`、`~…`（正/反斜杠）、盘符（`\b` 左边界，`file:` 词尾不误吞）、UNC，含带空格的路径）替换 `<path>`——起始边界含常见全角标点，路径本体遇到全角标点即止；散文里的 and/or、读/写、12/5 不动；按日轮转、预算与保留清理只碰白名单文件名，根目录是符号链接时整体跳过 |
| `resmon-log-status` | `{}` | `{ ok, enabled, bytes, files, dropped, budgetMB, retentionDays }` | |
| `resmon-report-save` | `{ text }`（1B–256KB） | `{ ok, path }` | 运行目录 `resmon-reports/`，`wx` 临时文件 + 原子替换、同秒防覆盖；保留最近 20 份；保存中断留下的 `.tmp-` 半成品过龄 10 分钟后随例行清理删掉；根目录是符号链接时拒写；落盘前过一遍主进程路径脱敏（与日志链同强度兜底，2026-11-30 审查：渲染端 `zuRcScrub` 为单层且弱于主进程版） |
| `resmon-lagfix-scan` | `{}` | `{ ok, installed, pending, optout, asarMarked, asarCached }`（四项各 `true/false/null`，null = 读不到、未知；`asarCached` = 本次归档结论是复用缓存） | 只读；渲染端并入冲突门（`static-*` 信号，未知按存在）。`asarMarked` 经 `original-fs` 读归档本体（Electron 的 `fs` 把 `*.asar` 当目录），并按归档身份（路径 + 大小 + mtime）缓存：身份不变不再重读，请求只剩一次 stat |
| `resmon-migrate-read` | `{ source: "lagfix-settings" }` | 只读镜像或 `{ ok:false, error }` | 迁移预览的回退来源；永不写入外部键 |
| `resmon-probe` | `{ timeoutMs }`（50–2000） | `{ ok, p50Ms, maxMs, samples }` 或 `{ ok:false, error }`：非 Windows `windows-only`；同窗已有探针在途 `probe already running`；被取消 `cancelled`；子进程超时 `probe timed out` | 按来源窗 1 秒频控（**被拒的尝试不盖频控戳**：取消或结算后立刻重跑不必再等 1 秒）；**同窗同时只跑一个探针**（并发两个会互相拖慢消息泵、结果不可用）；总预算 `min(60s, 12 × timeoutMs + 20s)`。句柄取**发起窗自己**（`BrowserWindow.fromWebContents`，取不到回退首窗——多窗时各窗一个 renderer 消息泵，测首窗会测错目标）；句柄按 int32 符号扩展语义传递（USER 句柄 64 位形式为符号扩展的 32 位值，零扩展在 bit31=1 句柄上静默假 0ms，2026-11-30 审查修复） |
| `resmon-probe-cancel` | `{}`（其它字段一律忽略） | `{ ok, cancelled:true }` 或 `{ ok:false, error:"no probe in flight" }` | 手动取消（`plans/03`「有超时/取消」）。只作用于**发起请求的来源窗自己**的在途探针（按窗口 id 隔离，取消不到别的窗）：杀子进程，并让在途的 `resmon-probe` 立即回 `cancelled`；之后才到的子进程回调丢弃。在途表每窗至多一项、结算即删。杀失败不回滚取消结论：子进程最晚在总预算内自行结束 |
| `resmon-caps` | `{}` | `{ ok, caps, log }`；采样器未加载时 `{ ok:false, error }` | 渲染端如实提示需完全重启 |

渲染端调用纪律：每个调用带超时兜底（结算即清 + `unref`）、`stale()` 与移动模式下不发、dispose 后无在途回调残留；`resmon-log-append` 只转发数值 / 短原因码 / 匿名短名，批次有界——渲染端每批上限 50 行（2026-12-04 起与主进程 `RESMON_LOG_MAX_LINES=50` 对齐，此前 20 行/拍），事件行带归因（`task` 的 `name`、`laf` 的 `style`/`scripts` 与明细级 `fn`/`type`；标识只在匹配 `^[A-Za-z_$][A-Za-z0-9_$]{0,63}$` 时写入），单行仍是可打印 ASCII ≤200 字符。

探针的渲染端口径（设置「维护诊断 → 外部响应探针」）：忙态是模块级状态（`zuRcSetProbeBusy`），面板重渲染不丢——忙时「运行探测」禁用、「取消探测」可见，结算后复原；每次探测带序号，由取消或兜底结算的探测会作废自己的在途回执，迟到的结果不得覆盖「已取消 / 超时」。兜底时长由请求参数推导：`min(60s, 12 × timeoutMs + 20s) + 3s`（1000ms 档是 35 秒；原先写死 8 秒，会在窗口真卡顿时先于主进程报「超时」，恰好丢掉最该看的数）；主进程总预算先到期的回执（`probe timed out`）与渲染端兜底显示同一句「探测超时」。结果带本地时刻前缀，面板关了再开不会把旧读数当成现在的。取消：发出 `resmon-probe-cancel` 后**不回写结果**——探针回 `cancelled`、取消回 `cancelled:true`、或主进程答「没有在途探针」（已自行结束）三种都结为「已取消」；取消 1.5 秒无应答结为「已请求取消（主进程未应答）」；其它错误只提示「取消未生效」、保持忙态等探针自己结算。

### B.8 测试约定

每个新分片配一个 `tests/overlay-<name>.test.cjs`（VM 切片：用 `tests/helpers/overlay-extract.cjs` 取分片原文或 `getNamedSlice`），主进程采集器配 `tests/sysmon-<name>.test.cjs`（`require("../sysmon-client.cjs")._internals`，注入文本 / 替身，不碰真实系统命令——真实系统冒烟单独 `skip` 条件）。新测试文件须过 `tests/test_test_file_layout.py`。
