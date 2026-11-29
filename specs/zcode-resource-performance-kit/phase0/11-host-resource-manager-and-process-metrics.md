# 11 · ZCode Resource Manager 的取数方式，与 macOS 按进程读网络 / 磁盘 I/O / GPU 的可行接口

日期：2026-11-30。起因：用户问应用范围的网络 / 磁盘 I/O / GPU 怎么才能读到，并指出 ZCode 自带 Resource Manager。本文只记调查事实与实验数据；据此立的产品规格在 [specs/app-scope-process-tree.md](../../../app-scope-process-tree.md)。

## 1. Resource Manager 怎么取数

证据来源：宿主源码镜像 `~/Workspace/AI/ZCode`（`zai-org/ZCode`，v3.18.2）；并用 `LC_ALL=C grep -a -c -F` 在本机 4.0.0 的 `app.asar` 里核对是同一套。

| 页签 | 实现 | 证据 |
|---|---|---|
| CPU / 内存 | Electron 自身进程用 `app.getAppMetrics()`；其余进程由 Host（utility 进程）读系统进程表——macOS `ps -axo pid=,ppid=,rss=,cputime=,comm=`、Linux `/proc/<pid>/stat` + `status`、Windows `Get-CimInstance Win32_Process`；按父子关系分四组（基础服务 / 任务进程 / 内置插件 / 社区插件），每个 PID 只计一次 | `packages/services/src/process/processResourceSampler.ts`、`packages/desktop/src/main/resourceManagerHostSampling.ts`、`resourceManagerWindow.ts`、`packages/ui/src/resource-manager/CONTRACT.md`、`docs/electron/resource-manager.md` |
| 网络 | 应用自己埋的请求日志：Chromium `webRequest.onBeforeRequest`（只订阅 App 自己的三个 session）+ Node `diagnostics_channel`（Main / Host / CLI）；**只展示时间、进程 / PID、方法、URL，不收集 Headers、请求 / 响应体，不展示完成状态或耗时** | `packages/desktop/src/main/resourceManagerNetwork.ts`、`docs/electron/resource-manager-network.md` |
| 存储 | `.zcode` 数据目录的磁盘占用扫描与清理 | `resourceManagerStorage.ts`、`docs/settings-storage-management.md` |
| GPU | 没有这一栏 | 四个页签：CPU、内存、存储、网络 |

4.0.0 安装包核对：`pid=,ppid=,rss=,cputime=,comm=` 1 处、`Win32_Process \| ForEach-Object` 2 处、`onBeforeRequest` 4 处、`GetResourceUsageSnapshot` 7 处、`getAppMetrics` 4 处；`nettop`、`proc_pid_rusage`、`IOAccelerator`、`accumulatedGPUTime`、`ReadTransferCount`、`Win32_PerfFormattedData` 全部 0 处。

结论：宿主自己也不读按进程的网络字节 / 磁盘 I/O / GPU，没有现成接口可复用。

## 2. macOS 按进程读取的实验（全部免 sudo、只读）

机器：macOS 27.0.1、Apple M4 Pro；对象是当时正在运行的 ZCode 进程树（主进程 73846、GPU 73861、网络服务 73862、渲染 73873、Host 73877、Agent CLI 73919 / 73920 等）。

### 2.1 磁盘 I/O：`proc_pid_rusage`

- 接口：libproc `proc_pid_rusage(pid, flavor, &ri)`，取 `ri_diskio_bytesread / ri_diskio_byteswritten`（这两个字段从 `RUSAGE_INFO_V2` 起才有）。Node / Electron 没有这个接口；用 Python 标准库 `ctypes` 调（插件本来就依赖 Python）。
- **flavor 必须与声明的结构体版本严格一致**（2026-11-30 真机事故的教训）：内核按请求的 flavor 把该版本**整个**结构写进缓冲区，而且同一个 flavor 的大小随系统版本增长——macOS 27 SDK 的 `rusage_info_v6` 在 uuid 之后有 56 个 uint64（464 字节，含 neural / conclave footprint 与 `ri_reserved[6]`）。本节的实验探针请求 6 却只声明到 v5 的字段，同样越界写，只是碰巧没崩；据此写进产品的内嵌助手第一次部署时传 20 来个真实 pid 必段错误（只传 1 个 pid 时碰巧不崩，单测是绿的）。实测（结构体后放哨兵）：请求 2 配 160 字节、请求 3 配 232 字节，哨兵完好；请求 4 及以上配 232 字节，哨兵从偏移 0 起全部被改写。产品做法：逐字段声明 `rusage_info_v2`（160 字节，布局自 10.9 冻结）并请求 2，结构体后再放哨兵，运行期内核写得比声明的多就以 4 退出停用。核对字段看 `$(xcrun --show-sdk-path)/usr/include/sys/resource.h`。
- 归属：一个进程自己写 100MB、读回 100MB 之后读它自己的计数器——读 2.8MB（+0.0）、写 104.9MB（+104.9）。写入准确归属；紧接着的读回命中统一缓冲缓存，不产生物理读。口径是**物理磁盘 I/O**。
- 开销：15 个进程一次 0.1 毫秒（每进程约 7 微秒）；`python3 -B -c pass` 约 0.01 秒。
- 不存在的 pid 返回 -1，不抛。

### 2.2 网络：`nettop`

- 命令：`nettop -P -L 1 -x -J bytes_in,bytes_out`，输出 `名.pid,收字节,发字节,`，是**累计值**（curl 下载 30MB 时三次样本 2,842 → 117,305 → 8,701,864）。不带 `-p` 时约 48 个进程 49 行。
- 开销：单次调用固定约 5 秒出结果（`-s 1` 不改变），CPU 约 0.02 秒（`-p` 过滤与否都一样）。**常驻流式模式 `nettop -P -s 1 -L 0` 实测 145% CPU**（6 秒 1.93 秒 user + 6.79 秒 system）；同一进程的第二个样本起每个约 1.4 秒 CPU。所以只能每次新起一个进程取第一个样本，最快 10 秒一拍。
- 没有套接字的进程不出现在输出里（`-p 73873` 两次样本只有表头）。

### 2.3 GPU：`ioreg` 的每进程 GPU 上下文

- 命令：`ioreg -r -w 0 -c AGXDeviceUserClient`（0.01 秒，约 295 个节点、61 个进程）。每个节点带 `IOUserClientCreator`（`"pid 73861, ZCode Helper"`）与 `AppUsage`（若干 API 上下文，各带 `lastSubmittedTime` 与 `accumulatedGPUTime`）。
- 归属：连拍 25 张屏幕截图期间，ZCode 的 GPU 进程累计 GPU 时间 +191.5 毫秒，`CoreServicesUIAg` +5 毫秒、`ControlCenter` +0.6 毫秒，其余 57 个进程无增量。计数器确实按进程响应 GPU 活动。
- 设备级利用率仍是 `ioreg -r -d 1 -w 0 -c IOAccelerator` 的 `Device Utilization %`（当时读到 39% / 44%）。同一条命令加 `-d 3` 也拿不到 `accumulatedGPUTime`，所以是两条命令。
- 包里 `glm/packages/zcode-cua-plugin/node_modules/koffi/…/koffi.node` 是别的插件自带的 FFI 原生模块——不借用。

### 2.4 进程表

- `ps -axo pid=,ppid=,rss=,cputime=,comm=`：约 0.02–0.03 秒、891 行；`cputime` 形如 `6:09.33`（分:秒.百分秒）、`73:50.59`（分钟数不封顶 59），长进程带 `天-` 前缀。

## 3. 没验证的

- Windows：`Win32_Process.ReadTransferCount / WriteTransferCount`（含非磁盘句柄）与 `\GPU Engine` 性能计数器理论上可用，没有实机。
- Linux：`/proc/<pid>/io` 既有实现；进程级网络与 GPU 没有通用接口。
- 本机其它 macOS 版本：`proc_pid_rusage` 自 10.9 起有，`AppUsage` 是 Apple GPU 驱动的键，Intel 机与旧系统的输出未看。
