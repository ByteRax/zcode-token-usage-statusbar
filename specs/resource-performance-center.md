# 资源监控与性能优化中心（Resource & Performance Center）

本文件是冻结后的**总规格**（设计实施包 `specs/zcode-resource-performance-kit/` 已于 2026-11-30 按维护者决定移除：规格族、源码与测试注释里的 `plans/NN`、`phase0/NN`、`case-matrix-*` 均指该包内的文档，原文不再随仓库维护，实现以本规格族为准）：不变量、架构与文件所有权、数据协议、指标注册表、兼容矩阵与验收索引。分域细则见：

- 指标口径、平台能力矩阵与采集器：[resource-metrics.md](resource-metrics.md)
- 只读性能观测（rAF / Long Task / LoAF / 滚动 / 输入 / 多会话 / 补页 / 侧栏 / 回前台 / 浏览器 guest / 插件任务插桩）：[perf-observe.md](perf-observe.md)
- 宿主性能保护补丁（Patch Registry、9 项常规、4 项实验、T1、外部 lagfix 共存）：[perf-patches.md](perf-patches.md)
- 顶部组件、六 Tab Tooltip 与五分类设置：[resource-center-ui.md](resource-center-ui.md)
- 既有 V1 系统状态格（本功能的向后兼容子集）：[statusbar-system-status.md](statusbar-system-status.md)
- 既有卡顿治理不变量（本功能**不得**削弱）：[perf-lag-reduction.md](perf-lag-reduction.md)

## 1. 定位

把既有 `sysmon`（CPU / 内存 / 磁盘三指标状态格）升级为「系统 / Electron / 插件」三范围的资源监控与性能优化中心：顶部快速识别 → 悬停详细资源 → 性能 / 诊断归因 → 设置逐项控制 → A/B 测量 → 本地报告。不增加第二个常驻状态条；不改变任何既有 Token / 速度 / 费用 / 上下文 / 额度口径。

## 2. 不变量（任何改动不得违反）

1. **默认仅观测**：宿主补丁（9 常规 + 5 实验）与 T1 一律默认关闭；持久诊断日志默认关闭；资源中心自己的总开关 `sysmonCfg.enabled` 默认开（2026-11-30 用户决定；2026-11-29 起不再借用状态条「系统状态」格的开关 `state.show.sysmon`——那一格恢复成只听状态条显示的开关，两套可以同时开着），老用户配置不重置、新增指标与补丁不强开。
2. **不伪造数据**：取不到的字段显式 `unavailable` / `notApplicable` / `error` 并带原因，绝不显示假 0；采样未成立显 `—`（`loading`）；有效 0 必须保留。
3. **范围不可相加**：系统包含应用、应用可能包含插件；进程工作集之和可能重复共享内存；插件与宿主共享 Electron 进程，可归属不了的 CPU / 内存恒为 `unavailable`（reason `shared-process`）。「ZCode 应用」范围 = **整棵 ZCode 进程树**（主进程及其全部后代，含 Agent / MCP / 任务进程，2026-11-30 用户决定）；应用范围的进程级网络 / 磁盘 I/O / GPU 口径见 [app-scope-process-tree.md](app-scope-process-tree.md)。
4. **帧值只归属窗口**：`performance` 在系统 / Electron 范围的值都是「当前宿主窗口帧 P95」，只显示一次并标注「帧 P95」；插件范围标注「任务」（墙钟耗时，不是 CPU 时间）。
5. **既有治理不被替代**：[perf-lag-reduction.md](perf-lag-reduction.md) 规则 10–12、18、19（通知只读一次、成本预算合并、回源退避、对账降频、track 空闲门）逐条保持；新增补丁不叠加第二层固定节流，而是与成本预算**合成统一下限**。
6. **只读边界**：性能模块不新增正文读写、不读按键字符 / 工具参数 / URL / Cookie / 密钥 / 完整路径；不新增 CDP 监听与遥测；用量数据库访问保持只读；远端分栏不显示本机指标也不新增远端采集。
7. **每个新增宿主补丁可逐项还原**：只在「当前引用 === 自己装入的包装」时恢复原引用；未知 / 被替换 / 外部 lagfix 在场时 fail-closed（暂停新增宿主补丁），不调用外部插件、不删其配置与日志。
8. **统计链零回归**：Token / 速度 / 费用 / 额度 / 上下文 / 工具 / 子代理 / 会话归属 / 远端 / Git 等既有测试全绿（基线已知红单列）。

## 3. 架构与文件所有权

```
主进程（Electron main）                         渲染进程（overlay.js，外层 IIFE 进程级模块）
┌ src/sysmon/ → scripts/build_sysmon.py ─┐     ┌ src/overlay/05-resmon-registry.js   指标注册表 / 配置 v2 归一 / 格式化 / 严重度
│ 00-sysmon-core.cjs       头部与 V1 归一  │     │ 05-resmon-store.js      V2 帧入库、共享 store、15min ring、过期派生
│ 01-sysmon-cpu-mem.cjs    系统 CPU/内存   │     │ 05-perf-observe.js      只读观测器（每 Renderer 单例）
│ 02-sysmon-disk.cjs       磁盘卷容量      │     │ 05-perf-patch-registry.js  补丁登记与还原
│ 03-sysmon-system.cjs     网络/IO/设备    │     │ 05-perf-patches.js      9 常规 + 4 实验 + T1
│ 04-sysmon-electron.cjs   Electron/插件   │     │ 05-resmon-topbar.js     顶部 A/B/C 组件（窗口单例）
│ 05-sysmon-client.cjs     采样器实例/帧   │     │ 05-resmon-tooltip.js    六 Tab Tooltip（窗口单例）
└──────────────► sysmon-client.cjs（热模块）┘     │ 05-resmon-settings.js   五分类设置（字符串构建 + 事件处理）
        │ pushSysmonTo → window.__zusageSysmon   │ 05-resmon-report.js     诊断报告 / A·B 模板 / 迁移预览 / 冲突视图
        ▼                                        └──────────────► overlay.js（热模块）
inject-main.cjs（冷）：V2 多窗需求合并、按窗协商下发、新 pluginRequest 动作
```

- **分片命名约束**：`src/overlay/` 按文件名字典序拼接，外层 IIFE 由 `00-` 开、实例闭包 `function spawnInstance(` 由 `06-instance-dom-and-styles.js` 开、`12-` 闭合。新增的进程级模块必须排在 `06-instance-*` **之前**（`05-resmon-*`、`05-perf-*` 满足），否则会落进实例闭包或 IIFE 之外。新增分片自动参与拼接，无需登记。
- **主进程模块**：`sysmon-client.cjs` 由 `src/sysmon/NN-*.cjs` 经零依赖脚本 `scripts/build_sysmon.py` 拼接生成（`python3 sync_plugin.py` 自动先构建；`--check` 与 `scripts/check_all.py` 守护逐字节一致）。分发的文件名与热模块登记不变（`HOT_MAIN_MODULES`、分发清单、解包器契约均不受影响）。改采集逻辑一律改分片，不改根文件。
- **符号与类名**：渲染端新增符号前缀 `zuRc`（资源中心）、`zuPerf`（观测）、`zuPatch`（补丁）；CSS 类前缀 `zu-rc-`、`zu-perf-`、`zu-patch-`。主进程新增导出一律进 `module.exports._internals` 或具名导出，既有 `createSysmonClient` / `normalizeSysmonConfig` / `_internals.*` 名单不变。
- **既有分片只加最小钩子**（由集成者添加，见 §9），新功能代码不进既有分片。

## 4. 数据协议

### 4.1 帧（主进程 → 渲染进程）

V1 信封逐字保留（[statusbar-system-status.md](statusbar-system-status.md)「帧协议」），V2 载荷挂在同一条帧的 `v2` 成员上，**仅当至少一个订阅者协商了 V2** 才出现。旧渲染端只读 `cpu/mem/disk`、忽略 `v2`；主桥 `pushSysmonTo` 与 `window.__zusageSysmon` 入口都是不透明透传，因此新热模块在旧 loader 上也能送达。

```json
{
  "v": 1, "ts": 1700000000000, "cpu": {"state": "ok", "pct": 23.4, "sampledAt": 1700000000000}, "mem": {}, "disk": {},
  "v2": {
    "v": 2, "gen": 3, "seq": 109, "ts": 1700000000000,
    "caps": {"network:system": "available", "gpu:system": "partial", "cpu:plugin": "unavailable"},
    "s": {
      "cpu:system": {"state": "ok", "quality": "measured", "sampledAt": 1700000000000, "sampleIntervalMs": 5000,
                     "unit": "percent", "value": 23.4, "values": {"cores": 8, "load": [1.28, 1.11, 0.98]}, "source": "os.cpus"},
      "network:system": {"state": "ok", "quality": "measured", "sampledAt": 1699999998000, "sampleIntervalMs": 2000,
                         "unit": "bytes/s", "values": {"rx": 184320, "tx": 28672}, "source": "ioreg", "detail": {"ifaces": []}},
      "cpu:plugin": {"state": "unavailable", "sampledAt": 1700000000000, "unit": "percent", "value": null, "reason": "shared-process"}
    }
  }
}
```

- 样本键为 `"<metricId>:<scope>"`。每个样本独立携带 `sampledAt`（实际采样完成时刻）与 `sampleIntervalMs`；别的采集组推帧不得更新它。
- `state` ∈ `loading | ok | error | unavailable | notApplicable`；`quality` ∈ `measured | estimated | partial`（`loading/unavailable/notApplicable` 时省略）。质量与状态正交。`stale / disabled / paused` 由渲染端按 `sampledAt` 年龄与本地开关派生，不进帧。
- `value` 为单值（`null` 表示未知，**不是 0**）；`values` 为复合值（网络 `rx/tx`、磁盘 I/O `read/write` 等）。`reason` 为短原因码（如 `shared-process`、`no-sensor`、`not-permitted`、`timeout`、`platform-unsupported`、`no-battery`），渲染端映射为本地化文案。`coverage` 标注部分覆盖的口径（如 `owned-request-layer`）。`source` 标注采集来源。
- `detail` 只在订阅者声明需要明细（Tooltip / 设置页打开）时携带，且有界（卷 ≤ 33、进程行 ≤ 40、接口 ≤ 16、设备 / 传感器各 ≤ 16）。`caps` 是启动探测与运行结果沉淀出的「每键能力」，供设置页「当前能力」展示。
- 发帧节流：每个采集组完成即标脏，由合并器按 ≤ 1 帧 / 500ms 冲刷；V1 部分的节奏与语义不变（旧渲染端零感知）。帧体积上限 64KB，超限时先剥离 `detail`。
- 窗口事件（帧间隔、长任务、LoAF、滚动、输入……）**只存在于渲染进程**，不进 IPC；记录格式见 [perf-observe.md](perf-observe.md)。

### 4.2 订阅（渲染进程 → 主进程）

`pluginRequest("sysmon-sub", {want, cfg, projectPath, projectPaths})` 形状不变。`cfg` 是渲染端归一化后的完整 `state.sysmonCfg`（schema v2），V2 采集需求集中在 `cfg.rc`：

```json
"rc": {"proto": 2, "metrics": ["cpu", "memory", "storage", "network"], "scopes": ["system", "electron", "plugin"],
       "intervals": {"cpu": 5000, "disk": 60000, "sys": 5000, "dirs": 120000, "net": 5000, "io": 5000, "gpu": 5000, "temp": 10000, "batt": 30000, "pnet": 10000},
       "details": false}
```

- 采集意愿 = `metrics ∩ scopes`：某键被采集当且仅当其指标与范围都被至少一个订阅者需要。**范围订阅随顶栏展示收窄（2026-11-30 空载治理）**：`details === false`（Tooltip 未打开）时渲染端上报的 `rc.scopes` 只含顶栏当前实际展示的范围（复用顶部组件的 `zuRcTopScopesFor`：skin C = 单个 `activeScope`、skin A/B = `compareScopes` 配对；顶栏因几何折叠隐藏时仍按配置的展示范围上报——订阅是配置驱动的口径，不随几何抖动），`metrics` 仍为已启用指标（顶部展示门）；此时主进程不为未展示范围后台跑 `nettop`（应用进程级网络，单次约 5 秒）、`ps -axo` 进程树扫描与受控目录扫描。⚙ 设置页是 V2 样本的消费者（三皮肤卡实值预览与「当前能力」读全部启用范围）：资源中心分区可见期间 `scopes` 恢复全部 `enabledScopes`，离开分区即收回（翻转沿经 `sysmonWantRecalc(true)` 强制重发，门面 600ms 对账拍驱动，不逐帧查 DOM——00 分片的发送签名只含 want / cfg / 项目路径、不含 `rc` 块，非 force 的重发在「顶栏消费中、Tooltip 未开、配置未变」的常态下会被去重吞掉，扩与收都到不了主进程）。用户切范围 / 切皮肤 / 打开 Tooltip / 开关设置页使渲染端发出的 `rc` 块变化 → 主进程的组签名变化、`syncExtras()` 立即补采首拍，切换后首拍数据 ≤ 一个采集周期内出现；此前未采集范围打开后的短暂「采集中…」是本权衡的已知代价。多窗并集语义不变：每个窗口各自收窄，`unionRc` 对 `metrics` / `scopes` 取并集。**`caps` 不随订阅收窄**：能力探测沉淀与静态声明（`RC_STATIC`）恒按注册键全量进帧，陈旧样本（收窄前采的）只留能力不带货值——设置页「当前能力」不因收窄丢失**已沉淀**的能力；从未被订阅过的范围在本进程里还没有样本，其运行期能力（如「应用」范围的 CPU / 内存 / 存储）要等首个样本到达才进 `caps`——设置页分区可见即恢复全部启用范围，能力行在一个采集周期内补齐，这段「未知」是收窄的已知代价（静态声明的能力不受影响）。
- **详情面按 Tab 懒订阅（2026-11-30 空载治理第二刀）**：`details === true`（Tooltip 打开）时 `rc` 不再一律「全指标 × 全范围」，而按当前激活 Tab 组装——总览 Tab 恢复全部启用范围、指标恒报全部注册项（总览本来就全显示；趋势选择器可访未启用指标，详情面旁路顶部展示门的口径不变）；`system` / `electron` / `plugin` 详情 Tab 的 `scopes` 只报「该 Tab 的范围 ∪ 顶栏展示所需」（指标仍全注册——详情 Tab 全指标渲染，收窄只发生在范围维）；`performance` / `diagnostics` Tab 全部是渲染端本地数据，`metrics` 只报已启用项、`scopes` 只保顶栏展示所需，不额外要求主进程采集；⚙ 设置页在场时 `scopes` 恒为全部 `enabledScopes`（上一条消费者规则优先）。Tooltip 分片缺席（切片沙箱）一律按总览处理（旧行为）。切 Tab 走 `sysmonWantRecalc(force)` 立即重发（00 分片的发送签名不含 rc 块，非 force 会被去重挡掉；主进程 `rcRcSig` 未变时 `syncExtras` 是空操作，重复发送只付一条消息）；已固定打开的 Tooltip 换锚点落到不同 Tab 同样 force 重发。**已知取舍（如实记录）**：默认悬停打开的是总览 Tab，「悬停瞬间」本身的派生量不因按 Tab 收窄而减少——收益出现在用户停留在详情 / 性能 / 诊断 Tab 的时段（不再为没在看的范围跑 nettop / ps / 目录扫描与未启用指标采集），以及非默认范围 Tab 上的未展示范围要等 ≤ 一个采集周期才出数。
- **新 loader**（本次 `inject-main.cjs`）：按窗口保存 cfg，`rc` 取并集（`metrics` / `scopes` 并、`intervals` 每组取最小、`details` 或），并把 `v2` 只发给声明了 `proto:2` 的窗口。
- **旧 loader**（未重启）：合并器保留「最后加入窗口」的顶层键，`rc` 整块随之（单窗口正确，多窗口退化为最后加入窗口的需求），`metrics` 只并集 `cpu/mem/disk` 三个旧键。此退化已知并接受——完全重启后即得多窗合并；渲染端在检测到 `caps` 缺失或旧帧时如实显示不可用，不假装已合并。
- 主进程入口校验：`rc` 必须是对象，`metrics` / `scopes` 为 ≤ 16 / ≤ 4 项的白名单枚举，`intervals` 各组 clamp 到 §7 的范围，`details` 必须是布尔；非法 `rc` 整块忽略（退回 V1 采集），不影响 `want` 与路径校验。**不接受任意路径 / 命令作为请求**。

### 4.3 渲染端窗口事件记录

`{t, mt, k, w, p, s, v, q, ctx}`：epoch 毫秒、同进程单调毫秒、类别、匿名窗口 / 分栏 / 会话短标识、值对象、证据质量、上下文。主进程关联只用 epoch 时间，不同进程的单调时钟不得直接相减。时间线有界（见 perf-observe.md）。

### 4.4 校验

渲染端入库前校验：`v2.v === 2`；`gen` / `seq` 必须是有限数（缺失或非数值按坏帧丢弃）；同代际内 `seq` 严格递增（乱序、重复帧丢弃）；**`gen` 回退视为采样器重启**——`sysmon-client.cjs` 是热换模块，每次重载后代际从头计数，所以 gen 变化（含变小）的帧整帧接受并以它为新的 seq 基线，不按「不小于已收到代际」丢弃（否则热换后渲染端永远收不到新数据）；样本键必须是注册表内的 `metricId:scope`；`value` / `values` 的数值字段必须是有限数或 `null`（NaN / Infinity / 负计数丢弃该样本）；帧体积上限 256KB 的计量（2026-11-30 空载治理）：正常帧几 KB，逐帧一次 `JSON.stringify` 是纯税——改为**轻量结构估算先行**（递归统计键与字符串/数值长度上界：字符串与键均按 6×长度计转义上界、字符串 +3、键 +8、数值 26、每层容器 +2——每项都是该成员序列化长度的保守上界），估算未超软上限（256KB 的一半 128KB）**且未走到深度上限**直接放行；估算超软上限、走到深度上限（深层内容未计入估算，不凭不完整的上界放行）、或估算途中结构畸形（循环引用、`bigint` 等让 `JSON.stringify` 抛错的成员，与「序列化失败」同判丢弃）才做一次精确 `JSON.stringify` 复核，超限或序列化失败一律丢弃。接受 / 丢弃判定与「一次 JSON 序列化长度」口径逐帧等价，只是正常帧不再付序列化成本。主进程不发畸形帧，渲染端仍按不可信输入防御。丢弃与坏帧计数进 `__zusageDiag.rcV2`（`drop` / `bad` / `big`）。

## 5. 指标注册表

稳定 ID / 单位 / 语义的唯一事实源。皮肤、Tooltip、设置只消费注册表；未来扩展新增注册项与采集适配即可，无需修改所有皮肤。

| id | 中文 / English | unit(system) | unit(electron) | unit(plugin) | 适用范围 | 默认开 | 默认优先级 | 采集组（默认周期） |
|---|---|---|---|---|---|---|---|---|
| `cpu` | CPU | `percent`（整机；附核数、1/5/15m 负载） | `percent`（归一化：ΣΔ累计 CPU ÷ (实际间隔 × 逻辑核数) × 100；范围 = ZCode 进程树，逐进程差分） | `partial`：可归属自有子进程合计（macOS `ps pcpu` 衰减均值、Linux `/proc` utime+stime tick 差分、Windows `GetProcessTimes` 内核+用户 100ns 计数差分——单核百分比不按核数归一；`coverage: attributable-processes`；与宿主共享进程内不可拆分的部分恒不计入） | system / electron / plugin | 是 | high | `cpu`（5s） |
| `memory` | 内存 | `percent` + 字节（已用 / 总量 / 可用 / Wired / Swap） | `bytes`（ZCode 进程树的常驻内存之和；标注可能重复共享内存） | `partial`：可归属自有子进程工作集 Σ（macOS / Linux RSS；Windows `GetProcessMemoryInfo` 工作集，`values.privateBytes`＝PrivateUsage）；共享内存可能重复计 | system / electron / plugin | 是 | high | `cpu`（5s） |
| `storage` | 存储 | `bytes`（卷表；APFS 共享容器去重） | `bytes`（安装 / 用户数据 / 缓存 / 日志目录） | `bytes`（库 / WAL / SHM、配置、缓存、日志、运行文件） | system / electron / plugin | 是 | normal | 系统 `disk`（60s）；目录 `dirs`（120s） |
| `network` | 网络 | `bytes/s`（`rx` / `tx` 差分；附接口表与累计） | `partial`：ZCode 进程树每进程收发字节差分（macOS `nettop`；`coverage: process-tree-nettop`；其余平台 `unavailable` `no-process-traffic`） | `partial`：自有请求层字节 | system / electron / plugin | 是 | normal | 系统 `net`（5s，下限 2s；2026-11-30 默认对齐 `cpu` 拍）；应用 `pnet`（10s） |
| `diskIo` | 磁盘 I/O | `bytes/s`（`read` / `write` 设备累计差分） | `partial`：ZCode 进程树每进程物理磁盘读写差分（macOS `proc_pid_rusage`、Linux `/proc/<pid>/io`；`coverage: process-tree`；Windows `unavailable` `no-process-io`） | Linux `partial`（`/proc/<pid>/io`，物理磁盘读写）；Windows `partial`（`GetProcessIoCounters` 传输字节差分，`coverage: process-io-counters`——含命名管道 / 网络 / 设备 I/O，**不等于物理磁盘**，Tooltip 注明）；macOS `unavailable`（`no-process-io`） | system / electron / plugin | 否 | low | `net`（5s，下限 2s） |
| `gpu` | GPU | `percent`（逐设备；附显存，不相加） | `partial`：GPU 时间占比——进程树 GPU 时间 ÷ 全部进程 GPU 时间 × 设备利用率（macOS；`coverage: gpu-time-share`；其余平台 `unavailable` `no-attribution`） | `unavailable`（`no-attribution`） | system / electron / plugin | 否 | normal | `gpu`（5s） |
| `temperature` | 温度 | `°C`（逐传感器，名称可见；Linux 走 `hwmon`，macOS 15+ / Windows x64 / ARM64 可选按需安装 Fastfetch，见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md)） | `notApplicable` | `notApplicable` | system | 否 | low | `temp`（10s） |
| `battery` | 电池 | `percent`（供电 / 充放电；剩余时间可选；无电池 → `notApplicable`） | `notApplicable` | `notApplicable` | system | 否 | low | `batt`（30s） |
| `processes` | 进程 | `count`（系统进程数） | `count` + 明细表（ZCode 进程树：类型 / PID / CPU / 内存 / 运行时长） | `count`（可归属独立进程；三平台同源——中继登记 + 存活校验，Windows 无需助手） | system / electron / plugin | 否 | low | `cpu`（5s）；明细按需 |
| `uptime` | 运行时间 | `seconds`（`os.uptime()`） | `seconds`（主应用真实启动时长） | `seconds`（插件本次加载时长） | system / electron / plugin | 否 | low | 单调时间派生 |
| `performance` | 性能 | 整机值（平均负载） | **窗口帧 P95**（ms，标注「帧 P95」） | **可归属任务墙钟 P95**（ms，标注「任务」） | system / electron / plugin | 否 | high | 渲染端观测（帧独立 rAF） |

- 旧键映射：`mem → memory`、`disk → storage`。`zusage3.sysmonCfg.metrics` 同时保留旧键（`mem` / `disk`）与规范键（`memory` / `storage`），归一化时同值写入，旧读路径零改动。
- 适用范围为空的范围不参与 A/B 配对、不出现在该范围的 Tooltip 列；`unavailable` 与 `notApplicable` 的区别是前者「本平台 / 本范围本应可用但取不到」、后者「该范围没有这个概念」。
- 注册表字段：`id, name(zh/en), shortName, icon, supportedScopes, defaultEnabled, defaultOrder, defaultPriority, unit, formatter, compactFormatter, collectorGroup, intervalPolicy, severityPolicy, progressPolicy, historyPolicy, capability`。函数不持久化。渲染端注册表与主进程采集器键清单由同一测试交叉校验（主进程存在的键必须是注册表内的键）。
- 默认启用项为 `cpu / memory / storage / network`（首次安装）；旧用户保留既有三项开关，其余不强开。

## 6. 配置（`zusage3.sysmonCfg`，schemaVersion 2）

主开关是 `sysmonCfg.enabled`（默认开，2026-11-30 用户决定；关则撤掉全部新增功能并保留配置）；它与状态条「系统状态」格的开关 `state.show.sysmon` 互相独立、可以并行显示，顶栏不再抑制状态条那一格，也没有「展示位置」设置（2026-11-29 用户决定）。`sysmonCfg` 在 V1 键之上扩展，归一化函数 `zuRcNormalizeCfg(raw)`：先按 V1 规则归一旧键（旧值一律保留、clamp 规则不变），再叠加 V2 键（缺省即默认值；非法值回默认）。V1→V2 归一化**不重置**任何旧值。完整键表、校验与回退规则见 [resource-center-ui.md](resource-center-ui.md) §配置。

- 旧 lagfix 配置（`lagfix.settings.v1`）只在用户显式授权后按白名单导入（映射表见 [perf-patches.md](perf-patches.md)），不自动开启任何宿主补丁。
- 持久化：定向写 `zusage3.sysmonCfg`（不搭全量 persist），storage 跨窗同步沿用 06 分片既有监听；保留未知键。

## 7. 采集调度与生命周期（主进程）

- **单例 Resource Monitor Service**：主进程唯一采样器，系统 / Electron 全局采样跨窗口共享；项目卷角色按各窗申报路径派生（沿用 v497 的 `setProjectPaths` 合并与按窗裁剪），禁止「最后一次订阅覆盖其他窗」。
- **分组调度**：V1 的 `cpu`（CPU + 内存）与 `disk`（系统卷）两条定时器逻辑逐字保留（含 v497 的代际、需求变更、退订失效语义）；新增采集组各一条定时器：`sys`（5s）、`dirs`（120s）、`net`（5s，下限 2s；2026-11-30 默认对齐 `cpu` 拍）、`io`（5s）、`gpu`（5s）、`temp`（10s）、`batt`（30s）、`pnet`（10s，应用范围的进程级网络——`nettop` 单次固定约 5 秒出结果，放进独立组是为了不拖慢 `net` 组；[app-scope-process-tree.md](app-scope-process-tree.md)）。每组：无订阅不排、首订阅起采、末订阅停采；不重入；单采集器超时（默认 4s，目录扫描 20s）；连续失败按组周期指数退避（封顶 5 分钟），`unavailable` / `notApplicable` 可带 `retryMs` 延长重探即按 `error` 落样本并清理在途；配置 / 路径变化使该组代际 +1，旧代结果丢弃；睡眠恢复后计数器差分重建基线（间隔超过 3 × 周期或时钟回拨 → 该次记 `loading`，不产假尖峰）。
- **差分口径**：CPU / 网络 / I/O 一律「计数器差分 ÷ 实际单调间隔」。首帧只有基线 → `loading`；时间回拨、睡眠、计数器重置不填 0。应用范围按进程树**逐进程**差分（PID + 创建时间 / 可执行名标识）：新出现的进程本拍不计、只建基线，消失的进程出表，进程集合变化不整拍重置基线。
- **`app.getAppMetrics()` 单例调用**：`cpuPercentCPUUsage` 依赖两次调用间隔，只能由调度器在 `cpu` 组拍点调用一次，各窗各调会互相污染统计窗口。
- **自有请求字节计量**：主进程级计量器由 `sysmon-client.cjs` 提供，额度 / 模型拉取 / 提示增强 / 升级等自有请求入口各加一行上报收发字节。只记字节：缺 `Content-Length` 不记 0、流式逐段累计、注明压缩前后与缓存 / WebSocket 覆盖边界。**禁止**包装宿主 `session.webRequest` 或全局 `fetch`。
- **受控目录扫描**：异步、白名单根（运行目录、插件缓存、宿主 userData / logs / cache、用量库文件）、父子目录去重、`lstat` 不跟符号链接与 Junction、hardlink 去重、条目数 / 深度 / 总时限 / 并发上限、可取消、权限错误标 `partial`；**禁止扫描整个 HOME 或用户项目目录**；主线程不阻塞。目录大小是逻辑字节，不与系统使用量加和。
- **热重载 / 关闭 / 销毁**：`dispose()` 清全部定时器与在途；热换后新实例按现存订阅重放（沿用 v358 留档回放）；窗口 destroyed 摘订阅；`hot_reload:false` 回退重启生效。
- **开销目标**（实测，不写成成绩）：整机 CPU 增量 < 0.5 个百分点、普通 UI 更新 P95 < 4ms、缓存数 MB 量级、至少 30 分钟无持续泄漏。度量先核对 `document.visibilityState`，隐藏窗口的数据单列。

## 8. 渲染端共享 store

- `zuRcOnFrame(frame)` 由 `window.__zusageSysmon` 入口在写完 V1 `sysFrame` 后调用：校验、入库、推进严重度防抖、按需写历史 ring、通知监听者。
- 共享 store 挂进程级（多实例同帧同判定）；15 分钟历史 ring 在渲染端按实际 `sampledAt` 累积（主进程不回放历史），仅在 `history` 开启时写，容量按每键每周期一点有界；掉样画缺口，不补点。
- 过期口径沿用 v497：样本年龄 > `max(3 × intervalMs, 20s)` → `stale`（灰显最后有效值 + 时间，不参与告警）。
- 告警：CPU `warn 80 / crit 90`、内存 `85 / 90`、磁盘可用率 `warn 15 / crit 10`、性能 `warn 50ms / bad 100ms`（独立阈值）、电池低量；网络与绝对容量无通用危阈。普通预警连续 2 个**不同采样时间**确认、危险立即、恢复 1 拍；错误与过期不参与告警；全部不可用时综合为「未知」而非绿色正常。
- 渲染端本地样本：`performance:electron`（帧 P95、P50、最长帧、长任务、投影提交）、`performance:plugin`（任务墙钟）由 `zuPerf` 发布进 store，不经主进程。

## 9. 既有分片的最小钩子（集成者添加）

| 文件 | 位置 | 钩子 |
|---|---|---|
| `src/overlay/00-boot-state-i18n.js` | `loadSysmonCfg` | 注册表已就绪时经 `zuRcNormalizeCfg`（保留 V2 键）；00 顶层首载时注册表未就绪、退回 V1 归一化 |
| 同上 | `state.sysmonCfg` 初值 | 首载为 V1 归一化结果；门面分片顶层的启动升级句回 localStorage 重读原文后 `zuRcRegNormalize(raw)`，V2 键才留得下来（`specs/resource-center-interfaces.md`「启动链」） |
| 同上 | `normalizeSysmonCfgRuntime` | 09 状态条「系统状态」设置卡写路径的运行期归一化（V2，保留资源中心配置；未就绪退回 V1） |
| 同上 | `window.__zusageSysmon` 写完 `sysSevSnapshot` 后 | `zuRcOnFrame(frame)` |
| 同上 | `sysmonWantRecalc` 聚合循环后 | 并入顶部组件 / Tooltip 的兴趣与项目路径 |
| 同上 | `__zusageDispose` | `zuRcDispose()` |
| 同上 | `sysmonFaceHtml` 首行 | 顶部已挂载时不重复渲染底部格 |
| `src/overlay/06-instance-dom-and-styles.js` | `buildPanel` 的 `sysmonSettingsHtml() +` | 追加 `zuRcSettingsHtml()`；VERSION 台账升代 |
| `src/overlay/09-instance-settings-and-notes.js` | 面板 `change` / `click` 委托 | `data-zu-rc-*` 控件交给 `zuRcSettingsChange / zuRcSettingsClick` |
| `src/overlay/11-instance-toolbar-chips.js` | `syncSysmonChip` | 顶部已挂载时不挂精简 chip |
| `turn-stats.js` | `subscribeStore` 的 listener 包装 | 打 `__zuOwnListener` 标记，补丁对其直通 |
| `inject-main.cjs`（冷） | `sysmonSyncSubscribed` / `onFrame` / 动作白名单 | V2 并集、按窗协商下发、`resmon-*` 动作 |

钩子一律 `typeof xxx === "function"` 守卫，兼容只含部分分片的 VM 切片夹具。热文件先于冷文件部署时字段缺失是常态。

## 10. 兼容矩阵

| 主进程 | 渲染端 | 行为 |
|---|---|---|
| 旧 loader + 旧 sysmon-client | 新 overlay | 只收 V1 帧；V2 样本全部 `unavailable`（原因：需完全重启加载新采样器），顶部组件以 V1 的 CPU / 内存 / 磁盘工作，其余显 `—` |
| 旧 loader + 新 sysmon-client（热换） | 新 overlay | V2 可用；多窗需求退化为「最后加入窗口」；`v2` 发给全部订阅窗口（旧渲染端忽略） |
| 新 loader + 新 sysmon-client | 新 overlay | 完整：按窗并集、按窗协商、新动作可用 |
| 任意 | 旧 overlay | 只读 V1 信封，行为与升级前逐字一致 |
| 新 overlay，移动远控页面（`__zusageMobileMode`） | — | 不挂顶部组件、不起观测器与补丁，不出现第二状态条 |
| 新 overlay，远端 / not_local 分栏为当前 pane | — | 不显示本机指标，不冒充远端（沿用 `!remote && !not_local` 门控） |

冷变更（`inject-main.cjs`）需完全退出重启才生效；热文件（`overlay.js` / `sysmon-client.cjs`）按 mtime 轮询零重启生效。

## 11. 诊断、日志与报告

- 进程内诊断：`window.__zusageDiag` 只追加数值 / 短字符串字段（`rcFrame`、`rcTickErr`、`perfErr`、`patchState`），原地更新。
- 持久诊断日志默认关；开启后 50MB 预算（20/50/100/200 可选）、每文件 5MB 轮转、保留 14 天；只写运行目录 `resmon-log/` 下白名单文件名；清理前 `lstat` 复核身份与大小，根目录非符号链接 / Junction，活动日志与最近 10 分钟写入不删，异常宁可超额；绝不删宿主数据库、项目文件或其他插件文件。渲染端转发每 5s 一批、上限 50 行（2026-12-04 起与主进程 `RESMON_LOG_MAX_LINES` 对齐，此前 20 行/拍在持续事件流下贴着 14.4k 行/小时转发上限、高概率被截断）。事件行在时间 / 种类 / 数值之外补归因字段：`task` 行加 `name=<任务名>`（来源是固定插桩名单的枚举，`ctx.name`），`laf` 行加 `style=<ms> scripts=<n>`，明细级（≥100ms）长帧再加 `fn=<函数名> type=<触发类型>`；函数名只在匹配 `^[A-Za-z_$][A-Za-z0-9_$]{0,63}$` 时写入，否则省略。隐私红线不放松：不写路径、URL、正文。三类丢弃分开陈述、不得混淆：主进程写入丢弃（`resmon-log-status` 的 `dropped`，「丢弃 N」）、渲染端转发失败丢弃（「本地丢弃 N」）、渲染端事件环 200 容量溢出丢弃（2026-12-04 起计数，「事件环丢弃 N」，`zuRcStoreEventDropped()`，随代际 dispose 清零）。
- 报告：环境 / 能力、11 指标及质量、帧 / 提交 / 长任务 / LoAF、滚动 / 输入 / DOM / Heap、多会话 / 补页 / 切换 / 侧栏 / 回前台 / 浏览器、T1 / 自有慢任务、补丁请求与生效状态、资源监控自身开销、A/B 与限制。只输出观察事实、相关指标、候选解释、证据不足与排查方向；事件与资源样本只陈述时间相关，不给虚构概率。导出前脱敏预览；复制 / 下载在渲染端完成，落盘经主进程白名单动作。报告读取一律对齐 `zuPerfSnapshot()` 的真实形状（2026-12-04 修正：`dom` 是对象 `{count, peak, heapMB, turns}`、LoAF 上下文计数在 `laf.ctxCounts`、补页历史在 `snap.older.events`、会话 `visible` 与浏览器 `focus`/`webview`、面板 `open` 是 1/0 三态不是布尔）；Long Task / LoAF 同时写「本周期」（采集拍清零）与「以来累计」（`sinceStart`）两种口径；插件版本优先读 `__zusagePluginState.version`、缺席回退 `currentVersion`（plugin-updater.cjs 推送键）；自身开销段把 P95 超过「普通 UI 更新 P95 <4ms」目标的自有任务单列一行（只陈述，不归责）；补丁行在原因后附状态条目自带的 `hint` 字符串（≤80 字符、typeof 守卫，不依赖该字段存在）。指标行按样本真实形状取值（2026-12-04 修正）：`memory:system` 样本的 `value` 是已用字节、百分比在 `values.pct`，报告写百分比并附已用 / 总量，不把字节套注册表的 percent 口径；采集成功但没有标量的样本（`storage:system` 是逐卷表，样本不带 `value` / `values`）写「已采集（卷表，无数值汇总）」，不写与 `ok` 自相矛盾的「值不可用」。
- `/resource-monitor report|status|benchmark|restore`：frontmatter 仅 `description` / `argument-hint`；不接管外部 `/lagfix`。

## 12. 验收索引

用例、门禁与记录模板原以设计实施包 plans/05-test-acceptance.md 为准（D01–D13 数据与协议、P01–P17 观测 / 补丁 / 兼容、U01–U09 UI、真实性能 A/B 协议、安全与隐私）；该包已移除，各分域规格的验收场景小节与自动化回归是现存依据。无环境的用例标 `NOT_RUN`，不伪造通过。构建门禁：`python3 scripts/build_overlay.py --check`、`python3 scripts/build_sysmon.py --check`、`python3 sync_plugin.py --check`、`node --check overlay.js inject-main.cjs sysmon-client.cjs` 与两套全量测试。
