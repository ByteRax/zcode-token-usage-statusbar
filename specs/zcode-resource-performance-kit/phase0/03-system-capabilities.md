# 03 · 系统范围采集能力实测（macOS）与跨平台设计

## 1. 方法与约束

- 真机环境：MacBook Pro 16（`Mac16,7`，Apple M4 Pro 14 逻辑核 / GPU 20 核，48GB），macOS 27.0.1（darwin 27.0.0 arm64），开机约 21.9 天，进程数 1010，外接 5K 显示器，APFS 内置盘（物理 disk0 → 合成容器 disk3）。探测用系统 Node v26.9.0（宿主 Electron 为 Node 24，os/child_process 行为一致）。
- 全程只读命令、不提权（powermetrics 实测被拒即弃）、不装第三方工具、不改系统设置；每条命令用 `execFileSync` + `hrtime` 计 3 次，输出有界。
- 判定口径：`measured`（真机验证稳定取值）/ `partial`（字段存在但负载行为或语义待验证）/ `unavailable`（不提权不装工具取不到）。
- 设计包对齐：指标矩阵与默认周期见 plans/02 §3；样本字段（metricId/scope/state/quality/sampledAt/sampleIntervalMs/unit/value/values/reason/source/coverage）见 plans/02 §4；验收锚点 D02/D06/D07/D08/D09。

## 2. CPU / 内存 / 磁盘容量（既有口径核对）

| 命令/API | 延迟 ms（3 次） | 判定 |
|---|---|---|
| `os.cpus()` | 0, 0, 0 | measured |
| `os.loadavg()` | 同上（同进程） | measured |
| `os.uptime()` | 0, 0, 0 | measured |
| `fs.statfsSync("/")` | 0, 0, 0 | measured |
| `vm_stat` | 1, 2, 2 | measured |
| `sysctl -n vm.swapusage` | 1, 2, 1 | measured |
| `df -klP` | 2, 4, 2 | measured |
| `os.freemem()` | 0, 0, 0 | macOS 失真（48GB 机器报 0.3GB），不可用（现有实现已规避） |

- CPU：tick 字段 user/nice/sys/idle/irq 累计，现有 `cpuUsageFromTicks` 跨核差分口径正确；本机 `load=[2, 1.82, 1.9]`（14 核，无归一化问题）。首帧 loading 语义保持。
- statfs：`bsize=4096, blocks=242837545, bavail==bfree`（无配额卷两者相等），与 `df -klP` 的 `971350180` KiB 交叉一致（242837545×4096 = 971350180×1024）。
- vm_stat 关键行（裁剪）：`page size of 16384 bytes`、`Pages free: 20802`、`Pages active: 953658`、`Pages inactive: 951220`、`Pages speculative: 1377`、`Pages wired down: 355019`；compressor 行在 24 行输出内，现有 `parseVmStat` 正则可解析。页大小必须从输出读（arm 16384 / Intel 4096），现有防线正确。
- swapusage：`total = 3072.00M  used = 2179.50M  free = 892.50M  (encrypted)`，M/G 两档单位换算已实现。
- df -klP 本机 15 行：`darwinVolAllowed` 白名单恰好滤掉 4 个 CoreSimulator 卷与 Recovery；残留 `/Volumes/ishellpro`、`/Volumes/Keyhole` 两个小型 dmg 卷会进候选，由 MAX_VOLS 裁剪，V2 可加「disk image 卷」降权。
- V2 字段缺口核对：swap（`swap_total/swap_used` 已有）、wired（已有）、可用内存（`avail=total−used` 口径已有）——**字段已齐**。可补：compressor 单列、`Pages purgeable`、vm_stat 尾部 Swapins/Swapouts 差分做换入换出速率（候选，本次未逐值核对，Phase 1 确认）。

## 3. 网络

| 候选 | 延迟 ms（3 次） | 结论 |
|---|---|---|
| `netstat -ibn` | 3, 6, 4 | **主源**，measured |
| `netstat -ibd` | 5043, 5048, 5455 | 不可用于 2s 周期（单次 ~5s），弃 |
| `sysctl net.link.generic.system.ifcount` | 2, 1, 2 | OID 存在但值不可读（空输出，无授权），弃 |
| `sysctl net.interface.en0.statistics` | 2, 2, 2 | `unknown oid`（本版不可用） |
| `ioreg -r -c IONetworkInterface` | 14, 15, 14 | 只有 IOInterfaceType/Unit，无字节计数，弃 |

- `netstat -ibn` 样例（裁剪）：`en0 1500 <Link#14> a2:ba:… 165042841 0 126499298475 148722559 0 106267818723 0`，即 Ipkts/Ierrs/Ibytes/Opkts/Oerrs/Obytes；同接口每地址族重复一行，**只取 `<Link#N>` 行**去重。64 位累计（GB 级实测，回绕在 2^64 实际不可达），接口复位/热插拔会跳变 → 负差分重置基线。
- 本机 27 接口：`lo0 gif0 stf0 anpi1 anpi0 anpi2 en4 en5 en6 en1 en2 en3 bridge0 ap1 en0 awdl0 llw0 utun0-5,1024 nan0 anri0 en7`。
- 物理接口聚合规则草案（V2 默认）：**只统计 `^en\d+$`**；排除 lo0（回环 98.9GB 本机自述流量）、utun\*/gif0/stf0（VPN/隧道——同一报文在物理口已计一次，与隧道口求和必双计）、bridge\* 及其成员重复（macOS bridge0 下挂 en1/en2，桥接流量经成员口计，只计成员不计桥；无成员语境下 bridge 口为 0）、awdl0/llw0（AirDrop/低延迟 WLAN 辅助口，常驻噪声）、ap1（热点虚拟口）、anpi\*（Apple 网络处理器后端，物理流量不落此）、nan0/anri0。`en*` 全收也安全（各自独立差分求和，不稀释），仅清单变长；默认可再按「有非零累计」过滤展示。
- 帧结构：`values={rxBps, txBps, rxTotal, txTotal, ifaces:[{id, rx, tx, rxBps, txBps}]}`，coverage 标 `physical-interfaces`；loopback/VPN 流量不进主值（不冒充外网流量）。丢包列放弃（-d 成本 1000 倍）。

## 4. 磁盘 I/O

| 候选 | 延迟 ms（3 次） | 结论 |
|---|---|---|
| `ioreg -r -c IOBlockStorageDriver -w 0` | 11, 12, 15（复读 12–33） | **主源**，measured |
| `iostat -Id` | 2, 4, 3 | 廉价交叉源（累计 MB 粒度 1MB，不作主源） |
| `iostat -Id -c 2` | ~1010（内置 1s 采样） | 可用于按需校验，不进 2s 链 |

- ioreg 每实例 Statistics 含 `"Bytes (Read)"=n` / `"Bytes (Write)"=n`（64 位累计字节）。本机 7 实例，真实 NVMe 累计 read≈12.28TB / write≈3.36TB；2s 差分实测 +114688 / +675840 字节（计数器活跃）。与 `iostat -Id` 的 `xfrs=628453406, MB=16013866.35`（≈15.28TB）交叉一致。
- 求和去重：IORegistry 节点名就叫 `IOBlockStorageDriver`（无 BSD 名属性）；按实例块切分后看其子 `IOMedia` 节点名——真实盘为 `APPLE SSD AP1024Z Media`，镜像为 `Apple Disk Image Media` 或 `Apple UDIF read-only compressed (zlib) Media`。**规则：排除镜像实例，其余（内置 NVMe、未来 USB 外置盘）求和**；APFS 合成卷（disk3s5 等）不是该类实例，天然无双重计数，无需再按容器去重。
- 判定 measured；ioreg 输出形状的版本脆弱性见 §13。

## 5. GPU

| 候选 | 延迟 ms（3 次） | 结论 |
|---|---|---|
| `ioreg -r -d 1 -w 0 -c IOAccelerator` | 12, 15, 13（复读 15–31） | 主源，partial |
| `system_profiler SPDisplaysDataType` | 151, 155, 229 | 仅静态设备清单（低频探测/枚举用） |

- 单实例输出一行长 dict（约 319 字符）`"PerformanceStatistics" = {"In use system memory (driver)"=0, "Alloc system memory"=…, "Device Utilization %"=0, …}`；两次读取间行内容变化（长度 319→318），证明驱动在持续刷新、非冻结快照，无节流证据。
- 解析：对该行做键级正则 `"Device Utilization %"=(-?\d+)`（注意键名含括号需转义）；显存键本机为 `In use system memory (driver)`（统一内存架构下空闲为 0），无独立 VRAM。
- 多 GPU：每 GPU 一个 IOAccelerator 实例，按实例分列（`model`、`gpu-core-count` 属性可作标签），百分比不相加。
- 判定 partial：键存在且刷新，但本机空闲（util 恒 0）未能验证负载下数值正确性；显存语义（统一内存分摊）待产品定义。

## 6. 温度

| 候选 | 延迟 ms | 结论 |
|---|---|---|
| `ioreg -rn AppleSMC` | 8, 8, 8 | 仅 1 行，无 temp/thermal 键 |
| `sysctl -a`（grep therm/temp） | 9, 9, 9 | 无命中 |
| `powermetrics` | 2, 2, 2 | `must be invoked as the superuser`，违反不提权 → 弃 |

判定 **unavailable**（CPU/GPU 真实传感器在不装第三方 SMC 工具、不提权的前提下不可得，且不可推算）；电池侧 AppleSmartBattery 也无顶层 `Temperature` 键（本机固件）。UI 按 unavailable 态整行隐藏。

## 7. 电池

- 主源 `ioreg -rn AppleSmartBattery`：8, 9, 9 ms，68 行。键值样例（裁剪）：`CurrentCapacity=100`、`MaxCapacity=100`、`ExternalConnected=Yes`、`IsCharging=No`、`FullyCharged=Yes`、`Voltage=13061`（mV）、`InstantAmperage=0`（mA，放电为负/充电为正）、`CycleCount=16`、`TimeRemaining=65535`、`AdapterDetails={…, "Watts"=140, …}`、`BatteryData={FullChargeCapacity=8677, NominalChargeCapacity=8921, …}`。
- 解析与换算：level%=CurrentCapacity；charging=IsCharging；external=ExternalConnected；power_W = |Voltage×InstantAmperage|/1e6 或 AdapterDetails.Watts（充电器额定，非实时）；timeRemainingMin=TimeRemaining，**65535 是「未知/不适用」哨兵**（AC 且满电即 65535）→ 置 null，绝不当 0 分钟；health=FullChargeCapacity/DesignCapacity（本机顶层未见 DesignCapacity，健康度标 partial）。
- 交叉源 `pmset -g batt`：6, 6, 6 ms，输出 `-InternalBattery-0 (id=…) 100%; charged; 0:00 remaining present: true`（人类可读，解析脆弱，仅作对照/降级源）。
- 无电池设备（Mac mini/Studio/desktop Hack 不适用）判定：`ioreg -rn AppleSmartBattery` 空输出或缺 `CurrentCapacity` 键 → `state:"notApplicable"`；比 hw.model 字符串猜测稳。
- 判定 measured（放电/充电中路径与剩余时间真实值待 Phase 1 逆程验证；哨兵路径已验证）。

## 8. 进程数与 uptime

| 候选 | 延迟 ms（3 次） | 结论 |
|---|---|---|
| `ps -axo pid=`（计数） | 17, 17, 17 | **主源**，measured（count=1010） |
| `ps -A` | 34, 34, 35 | 带表头更慢更宽，弃 |
| `sysctl -n kern.proc.all` | ERR status=1 | `couldn't find format of oid`；纯 Node 无 sysctl(3) 绑定，不可用 |
| `sysctl -n kern.boottime` | 2, 1, 2 | measured：`{ sec = 1793977689, … }` |

- 5s 周期下 `ps` 占空比 17ms/5000ms ≈ 0.34% 单核，满足「整机增量 <0.5 百分点」目标；默认 5s 只计数，明细（每进程 CPU/内存）按需另采（plans/02 §3 同口径）。Linux 侧改用 readdir `/proc` 数值目录（毫秒级）。
- uptime：`os.uptime()`（秒，<1ms）为主值；`kern.boottime` epoch 秒换算开机墙钟时刻用于展示「自 HH:MM 起」。Linux `/proc/uptime` 与 `os.uptime` 同源（boottime 语义，含睡眠时间，作为「开机至今」口径正确）。Windows `os.uptime()` 可用，`Win32_OperatingSystem.LastBootUpTime` 合并查询作交叉。

## 9. 睡眠 / 时间回拨：差分基线重建（设计）

差分类采集器（cpu tick、network 字节、diskIo 字节、未来 swap 速率）每个样本须同时记录 `monoMs=Number(process.hrtime.bigint()/1e6)` 与 `wallMs=Date.now()`。计算 delta 前过三道门，任一命中即重置基线并回 `loading`（不填 0、不出负数）：

1. 时钟回拨/墙钟跳变：`wallΔ < minInterval×0.5` 或为负 → 重置。
2. 睡眠恢复：macOS/Linux `CLOCK_MONOTONIC`（Node hrtime）睡眠期间停走，而 wall 大幅前进——`wallΔ > 3×interval` 且 `wallΔ ≫ monoΔ` 判睡眠唤醒 → 重置。
3. 计数器回退：任一计数器 delta 为负（驱动重载、接口删除重建、设备清零）→ 仅重置该源（接口/设备粒度），其余源不受牵连。

与现有 `createSysmonClient` 衔接：复用 `cpuGeneration/diskGeneration` 作废在途结果的既有机制，把「`setSubscribed(true)` 时 `prevCpuTicks=null`」推广为每个差分采集器自带 `{prev, generation}`；`probeState` 的「在途复用 → 连续超时计数 → 2 次进 5 分钟黑名单」模式推广给所有 spawn 类采集器（netstat/ioreg/ps 连续失败同样退避，防宿主异常时定时器空转）。CPU 从关闭恢复重建差分基线的既有行为保持。

## 10. Linux 设计（不实机，Phase 1 按此验收）

| 指标 | 来源 | 解析要点与单位陷阱 |
|---|---|---|
| cpu | `os.cpus()`（内核读 /proc/stat） | tick 按 USER_HZ=100（10ms）；聚合行 `cpu` + per-core `cpuN`，跨核差分同 macOS；`/proc/loadavg` 同源 loadavg |
| memory | `/proc/meminfo` | 全表 kB 实为 KiB（×1024）；MemAvailable 内核 ≥3.14，旧内核回退 MemFree+Buffers+Cached+SReclaimable（现有实现已有）；used=MemTotal−MemAvailable；SwapTotal/SwapFree；wired 恒 null |
| storage | `/proc/self/mounts` + `fs.statfs` | 真实 fs 白名单已实现；btrfs 子卷同 st_dev 由现有去重覆盖；overlay/tmpfs 不入列 |
| network | `/proc/net/dev`（单文件原子快照） | 优先于逐接口读 `/sys/class/net/*/statistics/{rx,tx}_bytes`（两文件间非原子，可能不一致）；rx/tx_bytes 64 位；接口删除重建计数归零 → 负差分门；排除 lo、veth\*、docker0、br-\*、virbr\*、tun\*/tap\*、wg\*、zt\*、vmnet\*、can\*；bond 只计主口不计从口 |
| diskIo | `/proc/diskstats` | 字段序：[3] 读完成数、[5] 读扇区、[9] 写完成数、[11] 写扇区；扇区×512（绝大多数，`/sys/block/X/queue/hw_sector_size` 可核）；**只聚合顶层设备**（nvme0n1/sda），跳过分区行（pN 与设备行重复）、loop\*/ram\*、dm-\*（与底层盘重复）、zram（内存压缩盘非真实 IO）、md 成员盘 |
| gpu | `/sys/class/drm/card0/device/gpu_busy_percent` + `mem_info_vram_used` | AMD 原生（%与字节）；card+渲染节点 cardN>0 跳过避免双计；Intel/NVIDIA 无标准 sysfs（nvidia-smi 属第三方）→ 按设备 partial/unavailable |
| temperature | `/sys/class/hwmon/hwmon*/{name,temp*_input,temp*_label}` | milli-℃ ÷1000；CPU 选 name=coretemp/k10temp/zenpower 的 Tctl/Tdie，GPU 选 amdgpu/nouveau 的 edge/junction；传感器缺失（云主机）→ partial |
| battery | `/sys/class/power_supply/BAT*` | capacity %；status（Charging/Discharging/Full/Not charging/Unknown）；voltage_now µV、power_now µW 优先于 current_now µA（部分驱动电流符号语义不一）；energy_\*（µWh）与 charge_\*（µAh，需×电压）两族勿混；cycle_count；无 BAT\* → notApplicable；AC 线 `A*/online` |
| processes | readdir(`/proc`) 数值目录计数 | 一次 readdir ~2–5ms，免 spawn |
| uptime | `/proc/uptime`（float 秒） | boottime 语义含睡眠，与 os.uptime 一致 |

## 11. Windows 设计（不实机，Phase 1 按此验收）

双车道：Node 原生车道（每拍，0 spawn）= cpu（os.cpus 差分；loadavg 恒 [0,0,0] → null）、memory（os.totalmem/os.freemem，GlobalMemoryStatusEx）、storage（逐盘符 statfs，现有实现）、uptime；PowerShell 慢车道（低频 spawn）= network/diskIo/gpu/battery/processCount 的 CIM 查询。

- spawn 成本与缓解：`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass` 冷启 300ms–1s+、热启 150–400ms → ① 一次 spawn 分号串联多个 `Get-CimInstance` 合并成帧；② 慢车道周期 10–15s；③ 超时 5s；④ 失败计数复用 probeState 黑名单（2 次失败 5 分钟）；⑤ 能力探测一次缓存（类不存在即标 unavailable，不逐拍重试）。
- **本地化陷阱**：`Get-Counter '\GPU Engine(*)\Utilization Percentage'` 的计数器路径随系统语言变化（中文系统为「GPU 引擎」）→ 一律禁用 Get-Counter 路径，只走 CIM 英文类名（不受本地化影响）。
- network：`Win32_PerfRawData_Tcpip_NetworkInterface` 的 BytesReceived/BytesSent（64 位累计，自差分）；FormattedData 类给的是已算速率但单次快照不可差分，仍取 Raw 类；排除实例名 Loopback\*、isatap、TAP/虚拟交换机（vEthernet \*）。
- diskIo：`Win32_PerfRawData_PerfDisk_PhysicalDisk` 的 DiskBytesRead/DiskBytesWrite（实例 _Total 与每物理盘）；**与 storage 的 LogicalDisk/盘符严格分用**（物理 vs 卷，不混算）。
- gpu：`Win32_PerfRawData_GPUPerformanceCounters_GPUEngine`（UtilizationPercentage 原始累计需差分，Win10 1709+）+ `_GPUAdapterMemory`（DedicatedUsage）；实例名含 engtype_3D/Copy/Video 与 pid_\*，全实例求和会双计（同一负载多引擎/phys 重复）→ 标 experimental，默认 partial 或关闭。
- battery：`Win32_Battery`（EstimatedChargeRemaining %、BatteryStatus 位码、EstimatedRunTime 分钟，0xFFFFFFFF=未知）；无实例 → notApplicable；DesignCapacity 在 `Win32_PortableBattery`。
- processes/memory 交叉：`Win32_OperatingSystem` 一次取 NumberOfProcesses、FreePhysicalMemory/TotalVisibleMemorySize（KiB）、LastBootUpTime，并入合并查询零额外 spawn。
- temperature：`MSAcpi_ThermalZoneTemperature`（root/wmi，0.1K → ÷10−273.15）多数机器不支持或需 admin → 默认 unavailable。

## 12. 能力矩阵与采集器签名

判定对象均为 scope=system（本机）；周期对照 plans/02 §3。

| 指标 | macOS 实测 | Linux 设计 | Windows 设计 | 建议周期 |
|---|---|---|---|---|
| cpu | measured · os.cpus 差分+loadavg | measured · 同左 + /proc/stat | measured · os.cpus 差分（loadavg null） | 5s |
| memory | measured · vm_stat+swapusage | measured · /proc/meminfo | partial · totalmem/freemem（wired/swap null；CIM 补充可全） | 5s |
| storage | measured · df -klP 白名单 + statfs | measured · /proc/self/mounts + statfs | measured · 盘符 statfs（CIM 补卷名） | 60s |
| network | measured · netstat -ibn（-d 弃） | measured · /proc/net/dev | partial · CIM Raw NetworkInterface 差分 | 2s |
| diskIo | measured · ioreg IOBlockStorageDriver | measured · /proc/diskstats | partial · CIM Raw PhysicalDisk 差分 | 5s（macOS spawn 抖动 33ms） |
| gpu | partial · ioreg IOAccelerator（利用率在、显存语义待定） | partial · AMD sysfs / 其余 unavailable | partial · CIM GPUEngine（experimental） | 5s |
| temperature | unavailable | partial · hwmon | unavailable | 10s（无源即不排程） |
| battery | measured · AppleSmartBattery | measured · power_supply | partial · Win32_Battery | 30s |
| processes | measured · ps -axo pid=（17ms） | measured · readdir /proc | partial · CIM NumberOfProcesses（随慢车道） | 5s |
| uptime | measured · os.uptime + kern.boottime | measured · /proc/uptime | measured · os.uptime + CIM LastBootUpTime | 30s |
| performance | measured · loadavg（并入 cpu 帧） | measured · /proc/loadavg | partial · os.cpus 差分替代 | 5s |

采集器统一签名（对齐 plans/02 §4 样本字段；所有返回经 `mkSample` 补齐字段，state/quality 与值正交）：

```js
mkSample(metricId, scope, fields) // → {metricId, scope, state:"loading|ok|error|unavailable|notApplicable",
                                  //    quality:"measured|estimated|partial"|null, sampledAt, sampleIntervalMs,
                                  //    unit, value, values, reason?, source, coverage?}
collectCpuSystem(prevTicks)          // unit:"percent"；values:{load1,load5,load15,cores}；source:"os.cpus"
collectMemorySystem()                // unit:"bytes"；values:{total,used,avail,wired,swapTotal,swapUsed,compressor}；source:"vm_stat+swapusage"
collectStorageSystem(projectPaths,cfg) // unit:"bytes"；values:{vols:[{id,total,used,avail,role,dev,container}]}；source:"df+statfs"
collectNetworkSystem(prev)           // unit:"bytes/s"；values:{rxBps,txBps,rxTotal,txTotal,ifaces:[…]}；source:"netstat-ibn|proc-net-dev|cim";coverage:"physical-interfaces"
collectDiskIoSystem(prev)            // unit:"bytes/s"；values:{readBps,writeBps,readTotal,writeTotal,devices:[…]}；source:"ioreg-blockstorage|proc-diskstats|cim-physicaldisk"
collectGpuSystem()                   // unit:"percent"；values:{devices:[{id,model,utilPct,memUsed}]}；source:"ioreg-ioaccelerator"
collectTemperatureSystem()           // macOS 恒 {state:"unavailable", reason:"no-smc-access"}；Linux hwmon
collectBatterySystem()               // unit:"percent"；values:{level,charging,external,fullyCharged,timeRemainingMin,cycleCount,wattage}；source:"apple-smart-battery|power-supply|cim-battery"
collectProcessCountSystem()          // unit:"count"；source:"ps-pid-list|proc-readdir|cim-os"
collectUptimeSystem()                // unit:"seconds"；values:{uptime,bootWallMs}；source:"os.uptime"
```

差分类签名统一带 `prev`（含 monoMs/wallMs/计数器）并遵守 §9 三道门；与 V2 帧（v:2, generation, seq, capabilities, samples[]）组装规则见 plans/02 §4。

## 13. 风险与待验证

1. GPU 数值正确性未在负载下验证（本机全程空闲 util=0）；统一内存下「显存」产品语义待定——Phase 1 需在真实 GPU 负载（如内置浏览器 WebGL）下复核并截样本。
2. 丢包指标放弃（`netstat -ibd` 单次 ~5s）；如未来需要，独立 ≥60s 低频车道，不得进 2s 链。
3. ioreg 块切分与「Apple Disk Image Media」排除规则对 macOS 输出格式敏感：跨版本需 contract 测试（固定 fixture 快照 + 解析纯函数单测，沿用 sysmon-client `_internals` 模式）。
4. macOS 27 的 `net.interface.*.statistics` 与 ifcount 值不可读——若未来宿主授权/系统版本放开可复访；当前网络只有 netstat -ibn 一条路，需在测试中锁「命令缺失/输出变形 → error 不崩溃」。
5. spawn 延迟抖动（ioreg 复读 12–33ms）：diskIo 建议 5s 而非 2s；network 的 netstat 4–6ms 稳定可保 2s。全部命令 execFile 数组参数 + 超时 + maxBuffer（对齐 `runCmd`）。
6. 电池剩余时间仅验证了 AC/满电哨兵路径（65535→null）；放电速率、`InstantAmperage` 符号语义、DesignCapacity 缺席下的健康度降级待逆程实测。
7. `ps` 17ms@5s 达标（≈0.34% 单核），但需挂在订阅启停之下（want→0 停采）；多窗口共享单例的既有纪律不变。
8. Linux/Windows 两章为设计未实测：Linux 陷阱集中在 diskstats 双计与 hwmon 可得性；Windows 集中在 spawn 成本与本地化——Phase 1 各平台首跑按 plans/05 D06/D07/D08 逐条记录 NOT_RUN→PASS。
9. 温度三平台均大概率 unavailable/partial：UI 不得因温度缺席降级整模块（每指标独立 state 已是既有契约）。
