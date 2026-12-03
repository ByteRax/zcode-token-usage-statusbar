# 应用范围 = ZCode 进程树（进程级网络 / 磁盘 I/O / GPU）

日期：2026-11-30。用户决定：「ZCode 应用」范围按**整棵 ZCode 进程树**统计（CPU、内存一起改）；macOS 上应用范围的网络、磁盘 I/O、GPU 三项都做。本文是这两件事的规格，口径以本文为准，[resource-performance-center.md](resource-performance-center.md) §5 的表只作索引。

## 1. 背景与依据

用户问「应用范围的网络 / 磁盘 I/O / GPU 怎么才能读到，ZCode 有个 Resource Manager，可以读源码分析」。结论（源码镜像 v3.18.2 与 4.0.0 安装包核对一致；调查记录原在设计实施包 phase0/11，已随包移除）：

- ZCode Resource Manager 的 CPU / 内存 = `app.getAppMetrics()`（Electron 自身进程）+ Host 进程读系统进程表（macOS `ps`、Linux `/proc`、Windows CIM），按父子关系把 Agent、MCP、任务进程都算进「ZCode 总量」。
- 它的「网络」页只是应用自己埋的**请求日志**（时间 / 进程 / 方法 / URL），不记字节数；「存储」是目录占用；没有 GPU。宿主自己也不读这三项，没有现成接口可复用。
- 本机（macOS 27，免 sudo）实测三项都能自己读：见 §3 每行的「实测」。

此前插件的「ZCode 应用」只含 `getAppMetrics()` 的 Electron 进程：发模型请求的 Agent 进程不在里面，应用范围的网络读数会很小。改按进程树后与 Resource Manager 的「ZCode 总量」同口径。

## 2. 进程树口径

- **根**：运行本采样器的 Electron 主进程（`process.pid`）。
- **成员**：根及其全部后代，按系统进程表的父进程号**每拍重算**——渲染、GPU、网络服务等 Electron 进程，Host / Agent CLI，它们拉起的任务进程（Bash / Node / Python / 构建命令），MCP 插件进程。不分四类；任务进程的占用计入「应用」（Resource Manager 也是计入「ZCode 总量」）。
- **边界**：父进程已退出的孤儿被系统过继给 launchd / init，不再是树成员——与 Resource Manager 相同的边界，如实说明，不做「最近已知祖先」登记。
- **进程表来源**：macOS `ps -axo pid=,ppid=,rss=,cputime=,comm=`（实测约 0.03 秒、约 890 行）；Linux 扫 `/proc/<pid>/stat` 全表；Windows 没有轻量的进程表接口 → **进程树不可用**，见 §5。
- **同拍共享**：与 `getAppMetrics()` 同纪律，2000ms 窗内只探一次；探针失败（超时 / 解析失败）**当拍退回「仅 Electron 自身进程」**并在 `coverage` 标明，不整拍作废。
- **PID 复用防护**：Electron 进程键 = `pid + creationTime`；进程表进程键 = `pid + 可执行名`，且累计 CPU 时间倒退视为新进程。
- **差分粒度**：每个进程各自差分。新出现的进程本拍不计、只建基线；消失的进程直接出表；**进程集合变化不再整拍重置基线**（旧实现按集合签名整体重置，Agent 每拉起一个短命进程 CPU 就回 `loading`）。
- **隐私**：只取 pid、父 pid、常驻内存、累计 CPU 时间、可执行名**基名**；不读命令行参数、环境变量、任何文件内容；明细与日志不出现完整路径。

## 3. 各指标口径（应用范围）

| 指标 | macOS 来源 | 口径 | 质量与覆盖标注 | 实测（2026-11-30，本机） |
|---|---|---|---|---|
| CPU | Electron 进程：`getAppMetrics().cpu.cumulativeCPUUsage`；其余树进程：`ps` 累计 CPU 时间（10ms 分辨率） | ΣΔCPU 秒 ÷ (Δ单调秒 × 逻辑核数) × 100——整机归一化，与 Resource Manager 同式 | `measured`；`coverage: process-tree`，进程表不可用时 `electron-processes-only`；`values.procs / electronProcs / treeProcs` | — |
| 内存 | Electron `workingSetSize` + 其余树进程 RSS | 字节之和，共享内存可能重复计数 | `coverage: working-set-may-double-count` | — |
| 进程 | 同上 | `count` + 明细：Electron 行带类型 / 服务名，其余行 `type: Process`、`service` = 可执行名基名 | 明细 ≤ 40 行，超出标 `truncated` | — |
| 网络 | `nettop -P -L 1 -x -J bytes_in,bytes_out`：每个进程一行 `名.pid,收字节,发字节`，是**累计值** | 树成员各进程差分后求和 ÷ 实际间隔（`rx` / `tx`，附 `rxTotal` / `txTotal` 累计） | `partial`；`coverage: process-tree-nettop`（本机回环流量两端各计一次；没有套接字的进程不出现在 nettop 输出里） | 单次调用固定约 5 秒出结果、CPU 约 0.02 秒；curl 下载 30MB 时读数同步上涨 |
| 磁盘 I/O | libproc `proc_pid_rusage` 的 `ri_diskio_bytesread / ri_diskio_byteswritten`（内嵌 Python 标准库 `ctypes` 脚本，经插件 `python_path` 调起；Node / Electron 没有这个接口） | 树成员各进程差分后求和（`read` / `write`）。口径是**物理磁盘读写**：写 100MB 计数 +105MB，紧接着读回（命中缓存）计数 +0，与活动监视器「磁盘」页一致 | `partial`；`coverage: process-tree`；Linux 用 `/proc/<pid>/io` | 15 个进程 0.1 毫秒，Python 启动约 10 毫秒 |
| GPU | `ioreg -r -w 0 -c AGXDeviceUserClient`：每个进程的 GPU 上下文带创建者 pid 与 `AppUsage[].accumulatedGPUTime`（累计 GPU 时间，纳秒）；设备利用率与 `gpu:system` **同拍共用同一次** `IOAccelerator` 读数（一拍只读一次） | `value` = Δ(树成员 GPU 时间) ÷ Δ(全部进程 GPU 时间) × 设备利用率，钳 0–100；全部进程 Δ 为 0 时为 0（设备空闲或没有归属到用户态上下文的占用）。界面标「GPU 时间占比」 | `partial`；`coverage: gpu-time-share`；`values: treeGpuMs / allGpuMs / deviceUtil / procs` | 连拍 25 张屏幕截图期间 ZCode 的 GPU 进程记到 191 毫秒，其余进程几乎为 0；单次 ioreg 0.01 秒 |

- **GPU 口径为什么这样定**：驱动给的是「每个进程占了多少 GPU 时间」，不是「该进程让 GPU 忙了百分之几」。按全部进程的 GPU 时间摊设备利用率，各进程相加 ≈ 系统范围那个百分比，两个数能对上；多块 GPU 时上下文跨设备求和，所以标 `partial`。
- **GPU 设备利用率一拍只读一次**：`gpu:system` 与 `gpu:electron` 同在 `gpu` 组、同拍并发启动。这个读数是瞬时采样、噪声很大——2026-11-30 真机七拍里有三拍是「同一拍 20ms 内一次 0、一次 30~40」，两个范围各自读一次时 Tooltip 自相矛盾（系统 40%、应用按 0 算）。调度器给同一拍的采集器同一个拍号（`ctx.tick`），`rcGpuDevUtilRead` 以拍号为键共享在途读数；不用时间窗做键（测试里相邻两拍只隔几十毫秒，会互相复用）。
- **磁盘 I/O 助手的版本纪律**：内嵌 Python 逐字段声明 `rusage_info_v2`（uuid + 18 个 uint64 = 160 字节；磁盘计数从 v2 起才有）并请求 `RUSAGE_INFO_V2`。请求的 flavor 必须与声明的版本严格一致——内核按 flavor 把该版本整个结构写进缓冲区，且同一 flavor 的大小随系统版本增长；曾请求 6 却只声明到 v3 的字段，内核越界写坏栈，助手进程段错误（只传 1 个 pid 时碰巧不崩）。结构体后面另放 64 字节哨兵，运行期发现被改写就以 4 退出。改动这里必须同时改 `tests/sysmon-electron.test.cjs` 的三道锁（静态契约、多 pid 真跑、哨兵替身）。
- **常驻助手 worker（2026-11-30 空载治理）**：`diskIo:electron` 被订阅期间只按需起**一个**长驻 stdin/stdout Python 子进程（循环读一行逗号分隔 pid、输出同款「pid 读 写」行 + 哨兵行 `END`，声明头与单次版逐字共享，三道锁对两个形态同样成立），省掉每拍 ~10–80ms 的解释器冷启动（实测连续 10 拍 181ms/10 次 spawn → 17ms/1 次 spawn）。生命周期：退订 / `dispose()`（调度器 `stopExtras` 钩子）、热换（新代顶层关上一代 `relay.electron` 在册实例）、空闲 120s（io 组 clamp 上限 60s × 2 拍裕量）三条路都关 stdin + `SIGTERM`；stdin EOF 是兜底——父进程异常退出时助手自然跟随退出，不留孤儿。异常退出（含应答超时 3s）回退**单次模式**（每拍冷启动，由调度器退避限频）并给 worker 重启加指数退避 30s×2^n、封顶 300s（与调度器退避同族），成功应答清零；启动期 no-libproc=3 / bad-layout=4 的分类（`no-helper` / `helper-mismatch`）不变。`config.json` 的 `python_path` 解析（`rcPythonCmd`）2026-11-30 起异步化（读配置走 `fs.promises`，主进程事件循环零同步读），缓存语义不变：解析结果仍缓存在 `RC_EL.pythonCmd`，只读一次，spawn 前才解析。
- **网络为什么是 10 秒一拍**：nettop 单次调用固定约 5 秒才出结果，2 秒一拍没有意义。**常驻流式模式（`-L 0`）实测占 145% CPU，禁止使用**；每次都是新起一个进程、只取第一个样本（首个样本便宜，后续样本每个约 1.4 秒 CPU）。

## 4. 调度与协议

- 新增采集组 **`pnet`**（进程级网络）：`[10000, 60000, 10000]` 毫秒；采集器 `network:electron`，超时 9 秒。放进独立组是为了不让 nettop 的 5 秒拖慢 `net` 组（系统网络 2 秒一拍）。
- `gpu:electron` 走 `gpu` 组，`diskIo:electron` 走 `io` 组（Linux 的实现从「只算中继登记的子进程」改成「整棵进程树」）。
- `cfg.rc.intervals` 多一个键 `pnet`；配置键 `procNetIntervalMs`（默认 10000，范围 10000–60000），设置页「采集间隔」多一行「应用网络」。
- 能力表（`caps`）由样本状态沉淀：`network:electron` 在 macOS 为 `partial`，其余平台 `unavailable`；`diskIo:electron` macOS / Linux 为 `partial`，Windows `unavailable`；`gpu:electron` macOS `partial`，其余 `unavailable`。

## 5. 平台能力表（应用范围）

| 指标 | macOS | Linux | Windows |
|---|---|---|---|
| 进程树 | `ps -axo` | `/proc` 全表 | 不可用（CIM 慢且未验证）→ 退回仅 Electron 自身进程 |
| CPU / 内存 / 进程表 | 进程树 | 进程树 | 仅 Electron 自身进程（`coverage: electron-processes-only`） |
| 网络 | `partial`（nettop） | `unavailable`（`no-process-traffic`） | `unavailable`（`no-process-traffic`） |
| 磁盘 I/O | `partial`（proc_pid_rusage） | `partial`（`/proc/<pid>/io`） | `unavailable`（`no-process-io`） |
| GPU | `partial`（GPU 时间占比） | `unavailable`（`no-attribution`） | `unavailable`（`no-attribution`） |

- Python 不可用（解释器起不来、`libproc` 缺符号）：磁盘 I/O 回 `unavailable`，原因 `no-helper`；助手自检发现结构体大小对不上或内核写得比声明的多（退出码 4）：回 `unavailable`，原因 `helper-mismatch`（这台系统上不能用，停用而不是读可能被写坏的值）；Python 进程超时、崩溃或其它非零退出是 `error`（按组周期指数退避），三者不混。
- Windows 的 `Win32_Process.ReadTransferCount / WriteTransferCount`（含非磁盘句柄）与 `\GPU Engine` 性能计数器理论上可用，**未实机验证，不做声明**。

## 6. 不做

- 不用 nstat 私有接口或原生模块替代 nettop；不借用宿主包里其它插件自带的 FFI 原生模块。
- 不在请求层包宿主 `session.webRequest` / 全局 `fetch` 估字节（§2 不变量 6；Chromium 的 webRequest 也不给字节数）。
- Windows / Linux 的进程级网络与 GPU 不实现。
- 插件范围（`*:plugin`）的口径不变：网络仍是自有请求层字节，磁盘 I/O 在 macOS 上仍 `unavailable`（本批只做应用范围）。**Windows 插件范围**（CPU / 内存 / 进程数 / 磁盘 I/O）已于 2026-12-04 批补齐——`GetProcessTimes` / `GetProcessMemoryInfo` / `GetProcessIoCounters` 内嵌 Python 助手，口径与平台能力见 [resource-metrics.md](resource-metrics.md) §4「插件范围平台差异」；本文的应用范围 Windows 结论不变（§5：进程树不可用、磁盘 I/O `no-process-io`、GPU `no-attribution`，本文不因插件范围的进展改判）。

## 7. 验收

- 单测（注入假命令输出，不触真实系统命令）：进程表解析与进程树、累计 CPU 时间格式、逐进程差分（新进程不计、消失出表、PID 复用、时间倒退）、进程表失败退回 Electron、nettop 解析与差分、Python 输出解析与 `no-helper` / `helper-mismatch`、内嵌助手真跑（请求的版本与声明结构体同为 v2、多个真实 pid、哨兵自检；单次版与常驻版两形态同锁）、GPU 时间占比与钳位、平台门、`pnet` 组调度与超时、渲染端新配置键与 rc 块；常驻助手（2026-11-30）：worker 形态的真跑（真实 `python3`、多 pid、`END` 哨兵逐行应答）、release 后进程退出（macOS 真跑，非 macOS 跳过）、异常退出回退单次模式与重启退避、`stopExtras` 退订钩子。
- 真机（macOS，部署后在主窗口只读核对）：`cpu:electron` 与 Resource Manager「ZCode 总量」同量级；三项有读数、无 `FATAL` 错误；采样器自身开销不明显高于之前。
