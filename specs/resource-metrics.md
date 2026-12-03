# 资源指标：口径、平台能力矩阵与采集调度

资源中心数据层分域规格。总规格见 [resource-performance-center.md](resource-performance-center.md)；冻结接口见 [resource-center-interfaces.md](resource-center-interfaces.md)——函数名、字段名、取值以它为准，本文与其冲突时以它为准并在文中注明；分域验收以本文 §7 与自动化回归为准。既有 V1 帧语义见 [statusbar-system-status.md](statusbar-system-status.md)，本文不改写 V1 口径。全部开销数字（整机 CPU 增量 < 0.5 个百分点、普通 UI 更新 P95 < 4ms、缓存数 MB 量级、30 分钟无持续泄漏）均为**目标，待实测**，不作为成绩；度量先核对 `document.visibilityState`，隐藏窗口的数据单列。

## §1 三范围定义与统计契约

- **system**＝运行 ZCode 的本机（含宿主应用），不是远端服务器。
- **electron**（界面叫「ZCode 应用」，键名沿用 electron）＝**整棵 ZCode 进程树**：以运行采样器的 Electron 主进程为根，按系统进程表的父进程号逐拍重算全部后代——`app.getAppMetrics()` 的宿主进程（Browser/Tab/GPU/Utility/Zygote 等）、Host / Agent CLI、MCP 与它们拉起的任务进程；不按进程名含「Electron」匹配。完整口径见 [app-scope-process-tree.md](app-scope-process-tree.md)。
- **plugin**＝可可靠归属到本插件的独立进程、目录与自有请求。
- 宿主拉起的 zcode CLI、node、git 等进程**按父子关系**归入 electron 范围（与 Resource Manager 的「ZCode 总量」同口径），不按进程名、不按「最近已知祖先」猜：父进程已退出的孤儿被系统过继后不再是树成员。与树没有父子关系的其它进程不属于任何范围。
- **范围不可相加**：系统包含应用、应用可能包含插件；Tooltip、顶栏与报告必须带包含关系注记，任何 UI 不得对三范围求和或互推。
- **共享进程不可拆分**：插件与宿主共享 Electron 进程，Electron 无按模块拆分进程资源的 API；归属不了的插件 CPU／内存恒 `unavailable`（reason `shared-process`），绝不把宿主整体记为插件。
- **进程身份＝PID＋创建时间**：PID 复用必须重建差分基线。Electron 进程用官方 `creationTime` 作复用防护键；自有子进程 spawn 即记 `{pid, born}`，首次轮询用 OS 权威创建时间补齐 `(pid, creationTime)`（macOS `ps -o lstart=`、Linux `/proc/<pid>/stat` starttime、Windows 进程 CreationDate）。进程树里的其余进程键 = `pid + 创建时刻`（macOS 取 `ps` 的 `lstart`：以其中的时刻字段为锚切分，格式随宿主语言变、字段数不固定；Linux 取 `/proc/<pid>/stat` 的 starttime；取不到时回落可执行名基名——2026-11-30 审查前 macOS 只有可执行名，同名进程复用同一 pid 会沿用旧基线），累计 CPU 时间倒退视为新进程；差分按进程各自进行，新进程本拍只建基线，进程集合变化不整拍重置。**Windows 自有子进程的创建时间**来自 `GetProcessTimes`（FILETIME→epoch 毫秒，与登记 `born` 同源系统时钟），比对容差 ±5000ms（依据：登记发生在 spawn 返回后的毫秒级窗口内，另留调度迟滞与 Windows 文件系统式 15.6ms 计时粒度裕量）；对不上按 `pid-reused` 跳过该 pid 并在 detail 行标 `reused:true`，不把别的进程算进来。
- **容量与速率分开**：存储容量（bytes）与磁盘 I/O 速率（bytes/s）是两个指标；目录扫描的逻辑字节不与 `statfs` 使用量加和；数据体字节（自有请求层）与物理网络字节分开，各自带 `coverage`。
- **帧值只归属窗口**：`performance` 在 system／electron 范围的值都是「当前宿主窗口帧 P95」，只显示一次并标注「帧 P95」；plugin 范围标注「任务」（墙钟耗时，不是 CPU 时间）。帧 P95 与系统 CPU 高低不等价，不得互推。
- **不伪造数据**：取不到的字段显式 `unavailable`／`notApplicable`／`error` 带原因码，绝不显示假 0；`value:null` 表示未知，与有效 0 严格区分；单一指标失败不拖垮整帧。
- **派生态不进帧**：`stale`（样本年龄 > `max(3 × intervalMs, 20000)`）、`disabled`（指标或范围被关）、`paused` 由渲染端派生；过期灰显最后有效值＋时间、不参与告警；`quality`（`measured|estimated|partial`）与 `state` 正交，loading/unavailable/notApplicable 时省略。
- `caps` 键与样本键同形（`"<metricId>:<scope>"`），值为 `available|partial|unavailable|notApplicable`，由启动探测与运行结果沉淀；渲染端据此渲染「当前能力」与 Tab 显隐补充。
- 报告与 A/B 只陈述观察事实与时间相关，不给虚构概率（详见总规格 §11）；本域规格不定义任何遥测。
- 本域不定义远端采集：远端分栏不显示本机指标，也不新增远端采样（守卫见 [resource-center-ui.md](resource-center-ui.md) §F）。

## §2 指标矩阵（11 项 × 3 范围，字段名照冻结接口 §A.4）

| key | unit | system | electron | plugin | 采集组（默认周期） |
|---|---|---|---|---|---|
| `cpu` | `percent` | V1 镜像：`os.cpus` 跨核 tick 差分，`values:{cores,load}` | Electron 进程取 `cumulativeCPUUsage`、其余树进程取进程表累计 CPU 时间（macOS `ps`、Linux `/proc`），逐进程差分求和：ΣΔ秒÷(Δt×核数)×100，不重复除核数；`values:{procs,electronProcs,treeProcs,evP95Ms,evMaxMs,counted}`；`coverage: process-tree`（进程表不可用时 `electron-processes-only`） | `partial`：可归属自有子进程 Σ（macOS `ps pcpu` 衰减均值、Linux `/proc` utime+stime tick 差分、Windows `GetProcessTimes` 内核+用户 100ns 计数差分——单核百分比，不按核数归一化）；首拍 `loading`、时钟回拨/睡眠唤醒 `loading`、单 pid 计数倒退只跳过该 pid；coverage `attributable-processes` | `cpu`（5s，V1 定时器） |
| `memory` | system `percent`＋bytes；electron/plugin `bytes` | V1 镜像：三平台口径（Linux `MemTotal−MemAvailable`；macOS `vm_stat` 页×pagesize＋swapusage；Windows `totalmem−freemem`），`values:{total,used,avail,wired,swapTotal,swapUsed}` | Electron 工作集＋其余树进程 RSS 求和，`values:{workingSet,privateBytes,procs,electronProcs,treeProcs}`，标注可能重复共享内存（`privateBytes` 仅 Windows）；`coverage` 同 cpu | `partial`：可归属自有子进程工作集 Σ（macOS / Linux RSS；Windows `GetProcessMemoryInfo` WorkingSetSize，`values.privateBytes`＝PrivateUsage）；共享内存可能重复计 | `cpu`（5s） |
| `storage` | `bytes` | V1 卷表镜像：系统卷＋项目卷＋固定卷，APFS 共享容器去重，≤33 卷 | 受控目录合计 `values:{scanned,partial}`，`detail.dirs`；userData 注「含宿主数据」 | 运行目录＋插件库存＋库/WAL/SHM/配置/缓存/日志；用量库只 stat、单列 `shared:true` | 系统 `disk`（60s）；目录 `dirs`（120s） |
| `network` | `bytes/s` | `values:{rx,tx,rxTotal,txTotal}`，物理接口聚合（排除 lo/VPN/桥/辅助口），coverage `physical-interfaces`，`detail.ifaces` | partial：ZCode 进程树逐进程收发字节差分（macOS `nettop`，coverage `process-tree-nettop`）；Linux / Windows `unavailable` `no-process-traffic` | partial：自有请求层字节，coverage `owned-request-layer` | 系统 `net`（2s）；应用 `pnet`（10s） |
| `diskIo` | `bytes/s` | `values:{read,write,readTotal,writeTotal}`，设备累计差分（排除镜像/分区/zram/dm 成员），`detail.devices` | partial：ZCode 进程树逐进程物理磁盘读写（macOS `proc_pid_rusage`、Linux `/proc/<pid>/io`，coverage `process-tree`）；Python 助手不可用 `unavailable` `no-helper`，助手与系统接口对不上 `unavailable` `helper-mismatch`；Windows `unavailable` `no-process-io` | Linux partial（`/proc/pid/io`，物理磁盘读写）；Windows partial（`GetProcessIoCounters` 传输字节差分，coverage `process-io-counters`——含命名管道 / 网络 / 设备 I/O，**不等于物理磁盘**，Tooltip 注明）；macOS `unavailable` `no-process-io` | `io`（5s） |
| `gpu` | `percent` | 最高利用率设备的利用率（多设备不相加），`values:{devices:[{id,model,util,memUsed,memTotal}]}` | partial：GPU 时间占比 = 树成员 GPU 时间 ÷ 全部进程 GPU 时间 × 设备利用率（macOS `ioreg` AGXDeviceUserClient，coverage `gpu-time-share`）；其余平台 `unavailable` `no-attribution`（GPU 进程 CPU ≠ GPU 利用率） | `unavailable` `no-attribution` | `gpu`（5s） |
| `temperature` | `celsius` | `values:{sensors:[{name,c,cpu?,kind?}],primaryKind?,sensorKind?}`；Linux 走 `hwmon`，非 Linux 可选按需安装 Fastfetch（未装 `unavailable` `fastfetch-not-installed`，已装无读数 `unavailable` `no-sensor`，详见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md) §10） | `notApplicable` | `notApplicable` | `temp`（10s；无订阅不排程） |
| `battery` | `percent` | 电量，`values:{charging,external,fullyCharged,timeRemainingMin,cycleCount,powerW}`（未知 null；65535 哨兵→null）；无电池 `notApplicable` `no-battery` | `notApplicable` | `notApplicable` | `batt`（30s） |
| `processes` | `count` | 系统进程数 | ZCode 进程树进程数（`value` 为真实总数；明细 ≤40 行，超出标 `detail.truncated`），`detail.list:[{type,service,pid,cpu,rss,ageSec}]`；Electron 行带类型 / 服务名，其余行 `type:"Process"`、`service`=可执行名基名，全表 `cpu` 为本拍窗口差分的归一化百分比、其余行 `ageSec:null` | 可归属独立进程数（partial `attributable-processes`；三平台同源：中继登记 + `process.kill(pid,0)` 存活校验，Windows 无需助手） | `sys`（5s）；明细按需 |
| `uptime` | `seconds` | `os.uptime()`，`values:{bootWallMs}` | 主应用真实启动时长 `values:{startedAt}` | 插件首次加载至今 `values:{startedAt}` | `sys`（5s，单调时间派生） |
| `performance` | system 整机值（平均负载）；electron/plugin `ms` | 平均负载（随 `cpu` 帧镜像） | **窗口帧 P95**（渲染端本地发布，不经主进程），标签固定「帧 P95」 | **可归属任务墙钟 P95**，标签固定「任务」 | 渲染端观测（帧独立 rAF） |

- `cpu:system`、`memory:system`、`storage:system`、`performance:system` 由调度器从 V1 结果镜像（`syncV1Samples`），无采集器；无采集器键的静态声明在 `05-sysmon-client.cjs` 的 `RC_STATIC`。
- 注册表字段、11 项 id、适用范围、默认开关与优先级照冻结接口 §B.3 与总规格 §5；默认启用 cpu/memory/storage/network，旧用户保留既有三项开关，其余不强开；旧键映射 `mem→memory`、`disk→storage` 同值双写。
- `unavailable`（本平台/本范围本应可用但取不到）与 `notApplicable`（该范围没有这个概念）严格区分，渲染端 `zuRcReasonText` 映射本地化短文案。
- 展示层格式化经注册表 formatter/compactFormatter（`zuRcFmtBytes`/`zuRcFmtBytesFull`/`zuRcFmtRate`/`zuRcFmtSec`/`zuRcFmtMs`/`zuRcFmtInt`，非有限数显 `—`）；动态 HTML 一律经 `zuRcEsc` 转义。

### §2.1 采集器登记与契约（冻结接口 §A.3）

- 采集器经 `rcRegisterCollectors([{ key, group, timeoutMs, run }])` 登记；`key = "<metricId>:<scope>"` 且必须是注册表内的键；只在「该指标与该范围都被至少一个订阅者需要」时运行（`rcNeeds(rc,key)`），采集器无需自行判断需求。
- `run(ctx)` 返回 Promise 或同步值，**永不 reject**（调度器兜底 `error`）；返回字段 `{state, quality?, unit, value?, values?, reason?, coverage?, source, detail?, retryMs?}` 经 `mkSample` 补齐后入库。
- `ctx`（调度器提供，只读）：`{key, group, intervalMs, log, cfg, rc, projectPath, projectPaths, platform, now:{monoMs, wallMs}, details, state:{}, signal, tick}`；采集器私有基线放 `ctx.state`（跨拍存活）；`tick` 是采集组拍号，同拍并发的采集器相同——「按拍共享」的外部读数以它为键（`getAppMetrics` 同拍缓存与进程树探针早于它出现，仍用 2000ms 时间窗 + 代际），第一个消费者是 GPU 设级利用率 `rcGpuDevUtilRead`。
- `details=false` 时不得构建 `detail`（省 CPU）；`detail` 必须有界（卷 ≤33、进程行 ≤40、接口 ≤16、设备/传感器各 ≤16）；`details` 意愿由任一订阅者声明（Tooltip/设置打开）经 `rc` 汇聚。
- `run` 返回的 `unit` 必须与注册表声明一致；`value`/`values` 的数值字段必须是有限数或 null（NaN/Infinity/负计数由渲染端入库校验兜底丢弃）。
- 差分类采集器统一：`rcDelta(prev, ctx.now, ctx.intervalMs)` 返回 null → 重置基线并回 `loading`；任一源 delta 为负 → 仅重置该源；稳定结论（`unavailable`/`notApplicable`）带 `retryMs` 延长重探（如 600000）。
- `rcClock/rcClean` 为统一的单调钟与清理工具；PID 复用按进程处理：Electron 进程换了 `creationTime`、其余进程累计 CPU 时间倒退，即视为新进程——只跳过该进程本拍、下拍从新基线起，**不整拍重置基线**（Agent 频繁拉起短命进程，整拍重置会让 CPU 长期停在 `loading`）；没有任何进程有基线时才回 `loading`，不填 0。
- 进程树探针 `rcTreeProbe` 按拍共享：与 `getAppMetrics` 缓存同窗（2000ms，缓存键带其拍点与代际），同组采集器并发启动时共享同一个在途 Promise（只跑一次 `ps`）；探针失败当拍退回仅 Electron 自身进程并标 `coverage`，不整拍作废。
- **按拍共享的外部读数**：同一个采集组里两个采集器都需要同一条命令的结果时只读一次（同拍共享，在途共用 Promise）。必须共享而不是各读一次的判据：读数是瞬时值、同一拍里两次读可能相差很大，而又会被并排展示或互相印证——GPU 设级利用率就是（同一拍 20ms 内读到 0 与 30~40）。
- 采集器之间不直接引用；跨采集器共享的按拍缓存（如 `getAppMetrics` 结果）由调度器模块级持有，不进采集器私有 `ctx.state`。

## §3 采集组与调度

- **分组**：V1 `cpu`、`disk` 两组走 V1 定时器（逻辑逐字保留，含代际、需求变更、退订失效语义）；V2 新增组照冻结接口 §A.2：`sys` 5s、`dirs` 120s、`net` 2s、`io` 5s、`gpu` 5s、`temp` 10s、`batt` 30s、`pnet` 10s（应用范围的进程级网络，`procNetIntervalMs` 10000–60000）（`RC_GROUPS` 为 `[下限, 上限, 默认]` 毫秒）。总规格 §7 正文只列 5 个新组是示例性遗漏，以冻结接口八组为准。
- **各组内容**：
  - `cpu`（V1，5s）：系统 CPU tick 差分、三平台内存口径（2s–60s 可配）。
  - `disk`（V1，60s）：系统卷/项目卷容量（30s–600s 可配）。
  - `sys`（5s）：ZCode 进程树 / 插件 CPU 内存、三范围进程数与运行时长、主进程事件循环延迟（含进程表探针）。
  - `dirs`（120s）：electron/plugin 受控目录扫描。
  - `net`（2s）：系统网络差分＋自有请求字节周期结算。
  - `pnet`（10s）：ZCode 进程树逐进程收发字节（`nettop`，每次新起进程只取第一个样本；单次固定约 5 秒才出结果）。
  - `io`（5s）：系统磁盘 I/O 设备差分＋ZCode 进程树逐进程物理磁盘读写。
  - `gpu` / `temp` / `batt`：设备利用率与显存（`gpu` 组另含 ZCode 进程树的 GPU 时间占比）、温度传感器、电池。
- **单例服务**：主进程唯一采样器；系统/Electron 全局采样跨窗口共享；项目卷角色按各窗申报路径派生（合并与按窗裁剪沿用既有 `setProjectPaths` 语义），禁止「最后一次订阅覆盖其他窗」；路径集合变化使在途与旧代扫描结果作废。
- **订阅启停**：无订阅不排、首订阅起采、末订阅停采；采集意愿＝`metrics ∩ scopes`，某键被采集当且仅当其指标与范围都被至少一个订阅者需要。
- **不重入与超时**：单采集器超时（默认 4s、目录扫描 20s、`network:electron` 9s——`nettop` 单次固定约 5 秒才出结果）按 `error` 落样本并清理在途；在途探测复用、连续失败进退避黑名单（沿用 V1 `probeState` 的「在途复用→连续超时→黑名单」模式），防宿主异常时定时器空转。
- **代际门控**：配置/路径变化使该组代际 +1、旧代结果丢弃；在途结果随代际作废；`dirs` 组不与 `disk` 组重入。
- **睡眠恢复差分三道门**（差分类采集器每个样本同时记 `monoMs`＋`wallMs`，任一命中即重置基线回 `loading`，不填 0、不出负数）：
  1. 时钟回拨/墙钟跳变：`wallΔ < minInterval×0.5` 或为负 → 重置。
  2. 睡眠唤醒：`wallΔ > 3×interval` 且 `wallΔ ≫ monoΔ`（单调钟睡眠停走）→ 重置。
  3. 计数器回退：任一源 delta 为负（驱动重载/接口重建/设备清零）→ 仅重置该源（接口/设备粒度），不牵连其余源。
- **合并冲刷**：每个采集组完成即标脏，合并器按 ≤ 1 帧/500ms 冲刷；样本自带 `sampledAt` 与 `intervalMs`，他组推帧不得更新；旧帧缺少 `sampledAt` 时保持整帧兼容行为。
- **采集配置未变不重采**：归一化后未改变时不触发重采（V1 语义延伸到各组）；`cfg.rc.intervals` 各组键与 clamp 范围照冻结接口 §B.3，渲染端归一化后的完整 cfg 随 `sysmon-sub` 发送、主进程 clamp 后运行时生效。
- **`app.getAppMetrics()` 单例**：每次调用重开所有进程的 `percentCPUUsage` 测量窗——整个主进程只允许资源中心在 `sys` 组拍点调用一次；`cpu/memory/processes/uptime:electron` 四采集器共用同一拍的那一次结果（模块级按拍缓存）；`percentCPUUsage` 是否已归一化按「先 Δcumulative 复算校准再使用」判别，结论写进实现注释。
- **进程级网络不常驻**：`nettop -L 0` 常驻流式模式实测占 145% CPU，禁止使用；每次只新起一个进程取第一个样本，所以 `pnet` 组下限 10 秒，不跟 `net` 组 2 秒一拍。
- **事件循环延迟**：`perf_hooks.monitorEventLoopDelay` 随订阅闸启停（enable/disable），每周期读数后 reset，取周期内 P95，不用启动以来累计值。
- **旧 loader 退化**：合并器保留「最后加入窗口」的顶层键与 `rc` 块，`metrics` 只并集 cpu/mem/disk 三个旧键；单窗口正确、多窗口退化已知并接受，渲染端如实显示不可用，不假装已合并。
- **热重载/销毁**：`dispose()` 清全部定时器与在途；热换后新实例按现存订阅重放（含 cfg/projectPath 回放）；窗口 destroyed 摘订阅；`hot_reload:false` 回退重启生效。

## §4 平台能力矩阵

判定均为 scope=system；「macOS 实测」来自 phase0/03 真机验证（只读命令、不提权、不装第三方工具），Linux 列为**设计，未实机验证**。Windows 列 2026-11-30 起为实测（Windows 11 企业版 Build 26300、zh-CN cp936、Electron 内置 Node 24、台式机含 UPS 电池实例）：CIM 字段名、GPU 类选择、电池哨兵、编码钉 UTF-8 与 PowerShell 慢车道耗时逐项核验（详见下表与 §5 注）。

| 指标 | macOS（实测） | Linux（设计未实机） | Windows（2026-11-30 实测） |
|---|---|---|---|
| cpu | measured · `os.cpus` 差分＋loadavg | measured · 同左＋`/proc/stat`（USER_HZ=100） | measured · `os.cpus` 差分（loadavg 恒 null 不伪造；实测 8 核、loadavg [0,0,0]） |
| memory | measured · `vm_stat`＋`swapusage`（`os.freemem` 失真弃用；页大小从输出读） | measured · `/proc/meminfo`（kB 实为 KiB；旧内核回退链已有） | measured · totalmem−freemem（wired/swap null 不伪造；实测与系统任务管理器同量级） |
| storage | measured · `df -klP` 白名单＋statfs（dmg 小卷降权） | measured · `/proc/self/mounts`＋statfs（btrfs 同 st_dev 去重） | measured · 盘符 statfs（实测 C:/D: 即时返回；断连网络盘带 900ms 超时＋黑名单） |
| network | measured · `netstat -ibn`（`-ibd` 单次 ~5s 弃；只取 `<Link#N>` 行去重；只统计 `^en\d+$` 等物理口） | measured · `/proc/net/dev`（单文件原子；排除 lo/veth/docker0/br-*/tun*/wg* 等；bond 只计主口） | measured · CIM Raw NetworkInterface 差分（字段名只有 `BytesReceivedPersec`/`BytesSentPersec`——实测 `BytesReceived` 不存在且经 `Number("")` 变假 0；管道首句钉 UTF-8 输出防 cp936 乱码；禁用 Get-Counter——计数器路径随系统语言变化） |
| diskIo | measured · `ioreg IOBlockStorageDriver`（排除 Disk Image 实例；APFS 合成卷天然不双计） | measured · `/proc/diskstats`（只聚合顶层设备，扇区×512） | measured · CIM Raw PhysicalDisk 差分（字段名只有 `DiskReadBytesPersec`/`DiskWriteBytesPersec`，实测同上；排除 `_Total`；与 LogicalDisk 严格分用，物理≠卷） |
| gpu | partial · `ioreg IOAccelerator`（利用率在、负载下正确性与统一内存显存语义待验证） | partial · AMD sysfs；Intel/NVIDIA 无标准 sysfs → unavailable | measured（quality partial）· CIM **Formatted** GPUEngine（Raw 类 `UtilizationPercentage` 是原始累计、实测 2.7e9 ≫ 100，不可作百分比；Formatted 当拍 0–100；engtype_3D 取最大不双计；无计数器类 → `unavailable cim-unavailable`） |
| temperature | 默认 unavailable（`fastfetch-not-installed`）；可选按需安装 Fastfetch（macOS 15+，SMC 聚合读数，见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md)） | partial · `/sys/class/hwmon`（云主机缺失 → partial；不走 Fastfetch） | 默认 unavailable（`fastfetch-not-installed`）；Windows x64 / ARM64 可选按需安装 Fastfetch（不装驱动不提权，提权宿主仅 GPU；详见 [fastfetch-sensor-enhancement.md](fastfetch-sensor-enhancement.md)） |
| battery | measured · `ioreg AppleSmartBattery`（TimeRemaining=65535 → null） | measured · `/sys/class/power_supply/BAT*`（power_now 优先 current_now） | measured · `Win32_Battery`（`EstimatedRunTime` 0xFFFFFFFF 与 **71582788**（2^32/60，驱动侧未知哨兵，实测台式机 UPS 实例返回该值）→ null，否则显示「剩余 136 年」） |
| processes | measured · `ps -axo pid=`（~17ms，占空比 ≈0.34% 单核） | measured · readdir `/proc` 数值目录（免 spawn） | measured · CIM `NumberOfProcesses`（实测 154/156；随慢车道） |
| uptime | measured · `os.uptime`＋`kern.boottime` | measured · `/proc/uptime`（boottime 语义含睡眠） | measured · `os.uptime`（实测 42323.6s，bootWallMs 反推正常） |
| performance | measured · loadavg（并入 cpu 帧） | measured · `/proc/loadavg` | unavailable · 实测 `platform-unsupported`（win32 无 loadavg） |

- ZCode 应用范围（进程树，[app-scope-process-tree.md](app-scope-process-tree.md) §5）平台差异：进程树 macOS `ps -axo`、Linux `/proc` 可得，Windows 没有轻量进程表接口 → 退回仅 Electron 自身进程（`coverage: electron-processes-only`）；进程级网络仅 macOS（`nettop`）；磁盘 I/O macOS（`proc_pid_rusage`，需 Python `ctypes` 与系统 libproc）与 Linux（`/proc/<pid>/io`）；GPU 时间占比仅 macOS（`ioreg` 的每进程累计 GPU 时间是 Apple GPU 驱动的键）。以下 macOS 数字来自 phase0/11 的只读实验。
- 插件范围平台差异：插件 CPU／内存归属 macOS 为衰减滑动均值（`ps pcpu`）、Linux 精确窗口差分（utime+stime tick）、Windows 100ns 计数差分（2026-12-04 起：内嵌 Python ctypes 助手经 `-c` 传入调 `GetProcessTimes`，内核+用户时间求和后逐 pid 差分，单核百分比、不按逻辑核数归一化——与 Linux 同口径；同拍一个探针供 CPU / 内存 / 磁盘 I/O 三个采集器共享，缓存纪律与 darwin/linux 相同），一律 partial；一次性短命进程大概率测不到，如实标注不补值。Windows 助手按拍单次冷启动（每拍一个 `-c` 子进程；本机实测 `python -B -I -c "import ctypes"` 连跑 10 次中位 ≈43ms，同量级叠加 wintypes/结构体声明与三次 API 调用），**不复用** macOS 的常驻磁盘 I/O worker——该机制与 `proc_pid_rusage` 助手源、单请求等待槽绑定，插件的 `sys` 组探针与 `io` 组 `diskIo:electron` worker 会并发争用同一等待槽，复用需重写共享状态机、得不偿失。解释器缺席 / 起不来（含 Windows 上 `python` / `python3` 是 Microsoft Store 存根：零输出、退出码 9009）→ `unavailable` `no-helper`（退避 60s）；助手异常输出（非零退出 / 超时）→ `error` `helper-failed`、退出码 0 但解析不出任何行 → `error` `parse-failed`；`OpenProcess` 失败（权限）只跳过该 pid；任何情况下不填 0 假值。`diskIo:plugin`：Linux 物理磁盘读写（`/proc/pid/io`）；Windows 2026-12-04 起为 `GetProcessIoCounters` 的 Read/WriteTransferCount 差分（`coverage: process-io-counters`、`quality: partial`——含命名管道、网络与设备 I/O，**不等于物理磁盘**，Tooltip 插件页注明），语义如此不冒充磁盘口径；macOS `unavailable` `no-process-io`。
- Windows PowerShell 慢车道（2026-11-30 实测修订，以实现为准）：各 CIM 查询独立 spawn（`-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command`，首句 `[Console]::OutputEncoding=UTF8` 钉输出编码），按各自采集组节流（net 2s / io·sys·gpu 5s / batt 30s），单次超时 5s；实测热态单查询 9–80ms（冷首跳 240ms），2s 网络节拍占空比 <1% 单核，不合并单次 spawn（合并省不了可感开销，反而加帧内时延抖动）；stderr 含 not found/InvalidClass → `unavailable cim-unavailable`（如无 GPU 计数器类、无电池实例），其余失败 `error cim-failed`；只走 CIM 英文类名。
- spawn 延迟与周期匹配：macOS diskIo 复读抖动 12–33ms 建议 5s 而非 2s；network `netstat` 4–6ms 稳定可保 2s；`ps` 17ms 挂在订阅启停之下（want→0 停采）。
- 命令纪律：全部外部命令 `execFile` 数组参数、禁 shell 拼接、有界输出与超时、abort/kill 清理、不阻塞主线程；不提权、不装驱动/依赖；输出形状用固定 fixture 契约测试锁定（命令缺失/输出变形 → `error` 不崩溃）。
- Windows CIM 同拍合批评估后不做（2026-11-30 空载治理批）：真实定时器探针（macOS，win32 替身，12.6 秒）显示多键合批只在订阅首拍全合、稳态仅同周期且相位对齐的组 2 合 1（PowerShell 派生 21→12 次），Windows 默认配置每拍恰一条 CIM、零收益；且要把实机核验过的调用形态换成无法在 macOS 验证的多键脚本形态——收益不抵风险，维持各查询独立 spawn。mock 时钟把到期定时器同步连发，会把这类跨组合批的收益高估成「全合」（同条件 mock 60 秒 68→12），合批/收批类优化必须用真实定时器复核。
- `net` 组默认周期 2026-11-30 起 5s（下限 2000 保留；已持久化配置里的显式 2000 不重置）——上文按 2s 节拍给出的占空比是当时实测值，默认配置下派生频率随之减半。

## §5 帧协议

- **V1 信封逐字保留**（`{v:1, ts, cpu, mem, disk}`，旧渲染端零感知）；V2 载荷挂同帧 `v2` 成员，仅当至少一个订阅者协商 `proto:2` 才出现：`{v:2, gen, seq, ts, caps, s}`，`s` 以 `"<metricId>:<scope>"` 为键。设计包 plans/02 §4 的 `samples[]` 数组、`generation/capabilities`、`sampleIntervalMs` 命名未被冻结接口采用，一律以本节为准。
- 样本字段：`{state, quality?, sampledAt, intervalMs, unit, value?, values?, reason?, coverage?, source, detail?}`；`state ∈ loading|ok|error|unavailable|notApplicable`；`stale/disabled/paused` 由渲染端派生，不进帧。
- `value` 为单值（null=未知非 0）；`values` 为复合值；`reason` 为短原因码（`shared-process`、`no-sensor`、`not-permitted`、`timeout`、`platform-unsupported`、`no-battery`、`no-process-tree`、`no-helper`、`helper-mismatch`、`helper-failed`、`no-gpu`、`no-process-traffic`、`no-process-io` 等）；`source` 标注采集来源。
- `detail` 仅订阅者声明需要明细（Tooltip/设置页打开）时携带且有界；`caps` 是启动探测与运行结果沉淀的每键能力，供设置页「当前能力」展示。
- **发帧**：每采集组完成标脏、≤1 帧/500ms 冲刷；V1 部分节奏与语义不变；帧体积上限 64KB，超限先剥离 `detail`。
- **按窗协商**：新 loader 按窗保存 cfg，`rc` 取并集（metrics/scopes 并、intervals 每组取最小、details 或），`v2` 只发给声明了 `proto:2` 的窗口；主进程入口校验 `rc`（对象、白名单枚举 metrics ≤16 / scopes ≤4、intervals clamp、details 布尔），非法整块忽略退回 V1 采集；不接受任意路径/命令作为请求。
- **渲染端入库前校验**（主进程不发畸形帧，渲染端仍按不可信输入防御）：`v2.v===2`；`gen` 不小于已收代际、同代际 `seq` 严格递增（乱序/旧代整帧丢弃）；样本键必须是注册表内 `metricId:scope`；数值字段必须有限数或 null（NaN/Infinity/负计数丢弃该样本）；帧体积超 256KB 丢弃。
- 窗口事件（帧间隔、长任务、LoAF、滚动、输入……）**只存在于渲染进程**，不进 IPC；记录格式见 [perf-observe.md](perf-observe.md) §E。

## §6 自有请求字节计量与受控目录扫描边界

- **计量器**：主进程级中继 `rcRelay()`（跨热换存活）：`tx(n)/rx(n)` 累计自有请求收发字节，`track(proc,meta)/untrack(pid)` 登记自有常驻子进程；只记字节数与 pid/出生时刻，**不记 URL、头、内容、命令行**；按采样周期结算清窗。
- **接入点**：quota 适配器（http.getJson/post 单点收口）、model-puller（readJsonBounded/text 回退）、plugin-release（fetchBytes/onProgress）各 1–2 行上报；守卫 `typeof globalThis.__zusageNetMeter === "object"` 先行，测试 stub 不挂即零开销旁路。
- **覆盖边界**（帧里以 coverage 说明）：
  - 缺 `Content-Length` ≠ 0（流式逐段累计兜底）。
  - 压缩入口记解压后字节并标注；缓存命中天然不产生样本。
  - 宿主 relay（WebSocket）与 Python 链请求（牌价/汇率、远端 SSH）不在覆盖内。
  - 引擎抓包 hook 包装的是宿主请求，不并入插件计量。
  - **禁止**包装宿主 `session.webRequest` 或全局 `fetch`。
- **受控目录扫描**：
  - 异步；白名单根显式登记（运行目录、插件库存、宿主 logs/cache/temp、userData 具名子集——不扫 userData 根、**不扫 HOME 与用户项目目录**）；父子根去重。
  - `lstat` 不跟符号链接与 Junction（只计数不递归不计大小）；hardlink 按 `(dev, ino)` 去重。
  - 限额：条目 ≤20000、深度 ≤8、单轮总时限 ≤10s、并发 ≤4；AbortController 可取消（dispose/配置变化/代际门控）。
  - `EACCES/EPERM/ENOENT` 该子树标 `partial` 继续，不中断不报红；主线程不阻塞，不与 `diskTick` 重入。
  - 扫描输出为逻辑字节，不与系统使用量加和。
- 用量数据库访问保持只读；字节计量不改任何请求本身的时序、重试与解析路径。

## §7 验收场景（对应 plans/05 D01–D13；级别：单=采样器单测注入替身，VM=切片，H=全源 harness，真=真机 CDP/Electron，跨=Windows/Linux 实机）

| ID | 通过条件 | 级别 |
|---|---|---|
| D01 | CPU 首帧 `loading`→差分成立后正确百分比；跨核 tick 与累计 CPU 时间两种口径各自不重复归一化（含核数） | 单＋真 |
| D02 | 进程退出/PID 复用/时间回拨/睡眠恢复 → 基线重置，不出负数或尖峰假值 | 单＋真 |
| D03 | 三平台内存与 Wired/Swap、工作集/private 口径正确；共享内存不重复宣称独占 | 单＋真；跨 |
| D04 | statfs 容量、卷去重、APFS 共享容器不累加、项目卷按窗隔离不串卷 | 单＋真；跨 |
| D05 | 目录父子去重、hardlink、symlink/Junction 不计不递归、权限/超时 partial；不遍历 HOME 或用户项目 | 单＋真 |
| D06 | 网络上下行差分、接口聚合/VPN 排除/计数重置、流式无长度头不记 0；系统不冒充进程流量、不影响请求本身 | 单＋真；跨 |
| D07 | I/O 计数重置重置基线、逻辑与设备口径区分、速率单位与 source 准确 | 单＋真；跨 |
| D08 | 多 GPU 按设备分列不相加、无传感器/无电池/权限不足按 `unavailable`/`notApplicable`，不适用 ≠ 0 | 单＋真；跨 |
| D09 | uptime 单调派生、`getAppMetrics` 单例拍缓存热换语义、墙钟不冒充 CPU | 单＋真 |
| D10 | v1 旧帧/旧 renderer/旧主模块/新帧乱序/NaN/null → 安全兼容、独立指标状态、有效 0 保留 | VM |
| D11 | 快慢采集组混合、stale、error/partial/estimated → 每字段 sampledAt、质量标记、无虚假实时 | VM＋H |
| D12 | 10 项资源对比与窗口帧单列、趋势单位一致才同轴、范围不相加、掉样缺口不补点 | VM＋H |
| D13 | 告警阈值等号边界、普通预警 2 个不同采样时间确认、危险立即、恢复 1 拍；未知不显示正常 | VM＋真 |
| D14 | ZCode 进程树：进程表解析（`ps` / `/proc`）与求树、逐 pid 差分（新进程不计、消失出表、PID 复用）、进程表失败退回 Electron；进程级网络 / 磁盘 I/O / GPU 的输出解析、平台门与失败形态；`pnet` 组 10 秒一拍不拖慢 `net` 组；`cpu:electron` 与 Resource Manager「ZCode 总量」同量级 | 单＋真（macOS） |
| D15 | 插件范围 Windows（2026-12-04 起）：助手输出 8 列解析（含畸形行跳过）、PID 复用守卫（创建时间与登记 `born` 比对，容差外跳过并标 `reused`）、CPU 首拍 `loading`→计数差分单核百分比、计数倒退只跳过该 pid、解释器 ENOENT / Store 存根退出 9009（数值与字符串两形）→ `unavailable` `no-helper`、助手异常退出 → `error` `helper-failed`、退出 0 无有效行 → `error` `parse-failed`、`processes:plugin` 三平台 `ok`；win32 门控真跑（忙循环子进程登记进中继：CPU ≥ 0、工作集 > 0、创建时间与 `born` 相符） | 单＋真（Windows） |

跨平台与真机无环境的用例如实标 `NOT_RUN`，不伪造通过；记录模板照 plans/05。告警阈值与严重度平滑语义见 [resource-center-ui.md](resource-center-ui.md) §C；渲染端视图模型与派生态（`zuRcStoreView`）见冻结接口 §B.4。
