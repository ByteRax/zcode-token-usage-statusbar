# Review 01 —— 主进程资源采集器与 V2 调度器（src/sysmon/、scripts/build_sysmon.py）

- 审查者：主进程采集器与调度器独立审查代理
- 快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.B4lCvdenIf/rc`（活动树 `.worktrees/resource-center` 同提交基线；`05-resmon-tooltip.js` 除外，与本域无关）
- 依据：specs/resource-performance-center.md（§2/§4/§7/§10）、specs/resource-metrics.md（§1–§7）、specs/statusbar-system-status.md、phase0 调查报告、V1 对照基线（主工作树 `sysmon-client.cjs` v497，只读）
- 测试：全部经 `/tmp/rc-guard/run.py` 看门狗运行（`--timeout 240 --guard`）

## 结论

**无 BLOCKER。** V1 信封与双定时器逐字保留、单位换算与假 0 防线扎实、子进程与目录扫描边界干净。发现 1 项 MAJOR（事件循环直方图退订后永不 disable，热换泄漏旧实例）与 6 项 MINOR；变异测试 4/5 被既有测试杀死，1 项（退订停采）确认为测试缺口。

## BLOCKER

无。

## MAJOR

### M-1 事件循环直方图随「退订/热换」不启停：disable 只挂在 net/io 采集拍上，无采集拍时永不执行

- 位置：`src/sysmon/04-sysmon-electron.cjs:86-108`（`rcEvEnsure`/`rcEvReadMs`/`rcEvMaybeDisable`）、`:215`（`rcSampleCpuElectron` 内 `rcEvEnsure(ctx.now)`）、`:549`/`:566`（`rcEvMaybeDisable` 仅在 `rcSampleNetworkPlugin`/`rcSampleDiskIoPlugin` 调用）；`05-sysmon-client.cjs:338-346`（`dispose()` 不触碰 `RC_EV`）。
- 关键原文：04:76-77 注释「调度器不通知 dispose——距上次读取超过 RC_EV_IDLE_MS 由后续任何本分片采集拍惰性 disable」。
- 为什么是问题：`monitorEventLoopDelay` 的启用契约是「随订阅闸启停（enable/disable）」（resource-metrics.md §3）。惰性 disable 依赖「后续还有本分片采集拍」，但退订后全部采集组停采（`syncExtras()` → `stopExtras()`），没有任何拍会再执行 `rcEvMaybeDisable`——**默认配置下每次「订阅→退订」都让直方图保持 enabled**（末次 `cpu:electron` 读取距今 <5s，`net` 组同时被停，无人再触发 disable）。enabled 的直方图以 20ms 分辨率在事件循环上持续注册回调，且 uv 句柄持活 `RC_EV` → 旧模块闭包，热换后旧实例不被回收，每次「启用过 cpu:electron 后热换」泄漏一个。开销虽小，但违反显式契约且随热换单调累积。
- 建议修法：`dispose()` 与「末订阅停采」路径（`setSubscribed(false)` → `syncExtras()`）里直接 `rcEvMaybeDisable`（或无条件 `h.disable()`）；或在 `rcEvReadMs` 读数后自查 idle。一处收口即可，测试加「退订后 `RC_EV.enabled === false`」断言。

## MINOR

### m-1 network:plugin 计数器回退记 0，而非重建基线回 loading

- `04-sysmon-electron.cjs:559`：`rx: rx >= 0 ? Math.round(rx / dtSec) : 0`，注释「计数回退该源记 0」。resource-metrics §3/D02 要求计数器回退「重置基线回 loading，不填 0、不出负数」。生产上 `rcRelay()` 挂 `globalThis` 跨热换存活、字节计数只增，回退几乎不可达；但与全仓差分口径不一致。建议：回退时与 `rcSysRateDiff` 同款——本拍回 loading 并重建基线。

### m-2 memory:system 样本 `source` 恒为 "vm_stat"

- `05-sysmon-client.cjs:126`：`source: "vm_stat"` 写死。Linux 实际走 `/proc/meminfo`、Windows 走 `totalmem/freemem`，帧元数据误导排查。建议按 `lastMem` 实际分支标注（或采集时带上平台 source）。

### m-3 `capabilities()` 推进帧序号

- `05-sysmon-client.cjs:336` → `packV2` 的 `seq: ++v2Seq`（:169）。诊断读取（inject-main.cjs:1896 消费）与正式帧共用计数器，渲染端会看到 seq 空洞。「同代际 seq 严格递增」仍满足、兼容无碍，但诊断与帧语义耦合。建议诊断路径跳过 seq 递增。

### m-4 `evP95Ms` 首拍假 0

- `04-sysmon-electron.cjs:215→228`：`rcEvEnsure` 同拍立刻 `rcEvReadMs()`，空直方图 `percentile(95)` 返回 0 → 首拍 `evP95Ms: 0`（测量窗≈0 却显示 0ms）。建议 enable 后首拍回 null（与差分类「首帧 loading」一致）。

### m-5 getAppMetrics 2s 同拍窗内重入 → cpu:electron 报 Δ=0 的 0%

- `04-sysmon-electron.cjs:63-74`（`RC_EL_WINDOW_MS=2000` 缓存）+ `05-sysmon-client.cjs:257-266`（`kickExtras` 代际重采）。配置变化/手动刷新（inject-main.cjs:3201 `sysmonClient.refreshNow()`，Tooltip 刷新按钮）发生在上一 sys 拍 2s 内时，四个采集器复用同一份 metrics：`ΣΔcumulativeCPUUsage=0` → `pct=0`，该秒真实 CPU 未被测量却以 `state:"ok"` 呈现。触发面是用户连续点刷新，单次性、无尖峰。建议：同拍窗内复用时 cpu:electron 回 loading。

### m-6 目录扫描的 AbortController 生产路径未接线

- `04-sysmon-electron.cjs:304/370` 支持 `o.signal`，但两个调用方（`:421`、`:529`）都不传 → dispose/配置变化/代际门控无法取消在途扫描，只能等 10s deadline（采集器 20s 超时兜底也只是放弃等待、扫描继续）。resource-metrics §6「AbortController 可取消（dispose/配置变化/代际门控）」未真正落地；后果有界（异步、主线程不阻塞、结果被代际丢弃）。建议把 `runExtra`/`runOne` 的代际 AbortController 传下去。

## 测试缺口（变异未被杀死 + 无回归锁）

| # | 变异/缺口 | 期望变红 | 实际结果 |
|---|---|---|---|
| G1 | **M5**：`05:282` 退订分支删 `syncExtras()`（V2 采集组退订后继续运行、继续 spawn 命令） | 任一测试 | `sysmon-client + sysmon-system + sysmon-electron` 75 用例 **0 fail**。三个测试文件的 V2 用例只起不退，「首订阅起采、末订阅停采」无任何回归锁 |
| G2 | 调度器落实 `retryMs`（unavailable 后 600s 内跳过重探） | — | 无测试：electron 用例只断言样本**字段** `retryMs===600000`，不断言调度器行为；删掉 `rs.nextAt = now.wallMs + (out.retryMs \|\| 0)` 不会红 |
| G3 | 连续失败指数退避曲线与 300000ms 封顶 | — | 无测试：现有「退避窗口内不重试」只验证一个 2×interval 退避拍；把 `Math.min(…, 300000)` 改成 3000 不会红 |
| G4 | rc 缺席时帧不带 `v2` 成员（`buildFrame` 的 `if (rc)` 门，旧渲染端兼容前提） | — | 无直接断言 |

变异已全部还原：分片无残留标记、`build_sysmon.py --check` 通过、四文件复跑 91 用例 89 pass / 2 skip（真机冒烟按 env 跳过）全绿。

## 变异记录（快照内修改，经看门狗运行）

| # | 变异内容 | 期望变红 | 实际 |
|---|---|---|---|
| M1 | `04:244` `total / (dtSec * cores)` → `total / dtSec`（多除一次核数） | sysmon-electron「cpu:electron …不重复除核数」 | **red**（15 用例 1 fail） |
| M2 | `03:388` 去掉 `tr === 65535 \|\|`（macOS 电池哨兵当真实分钟） | sysmon-system battery darwin | **red**（20 用例 1 fail） |
| M3 | `03:72` 去掉 `x >= 0 && y >= 0` 守卫（负差分计入速率） | sysmon-system network darwin 计数器回退拍 | **red** |
| M4 | `05:190` 删除 `if (now.wallMs < rs.nextAt) return;`（退避门） | sysmon-system「退避窗口内不重试」 | **red**（单独复跑） |
| M5 | `05:282` 退订分支删 `syncExtras()` | 任一 | **未杀死** → G1 |

流程备注：M3 的一次回滚脚本因行尾 `}` 已被 M3 消费而未生效，导致 M4 首跑结果被 M3 残留污染（test1 假红）；恢复守卫后 M4 单独复跑得出上表结论。M3/M4 的最终结论以隔离复跑为准。

## 待验证假设

- M-1 直方图残留的实际 CPU/内存代价未实测；判级依据是 spec 的启停契约与热换累积，不是开销数字。
- Linux/Windows 分支（CIM 常量查询、/proc 口径、盘符枚举、power_now 优先）按 phase0 设计实现、fixture 单测锁定形状，**未实机验证**（测试文件注释亦自认）；win32 CIM 值语义（GPUEngine 取最大原始值、BatteryStatus 6-9=Charging）标 partial/experimental 属规格已接受范围。
- 30 分钟长跑内存曲线未实测。结构上 `samples`/`collectorState`/`runState` 均按键有界、探针摘除死进程；`relay.children` 的 EPERM 存活判定（`process.kill(pid,0)` 抛 EPERM 视为活着）会让这类条目滞留到 untrack 为止。
- inject-main 的 V2 多窗并集/按窗协商由 `tests/inject-resmon.test.cjs` 覆盖，属集成审查域（04-inject-main.md），本报告未审其实现。

## 已核对无问题项

- **V1 逐字保留**：与主工作树 v497 `sysmon-client.cjs` 全量 diff——纯插入 + 4 处最小钩子（03/04 分片插入、`cpuTick`/`diskTick` 尾部 `if (rc) syncV1Samples(); emit()`、订阅分支加 `kickExtras()`），`rc===null` 时全部为 no-op；V1 信封 `{v:1,ts,cpu,mem,disk}`、双定时器、代际、退订保留最近帧、`setProjectPaths` 合并裁剪语义逐字未变；`buildFrame` 的 `v2` 由 `if (rc)` 门控，旧渲染端忽略未知键（兼容矩阵「任意 → 旧 overlay」成立）。
- **getAppMetrics 单例**：`rcElectronMetrics` 2s 同拍窗 + 代际键，四个 electron 采集器共享一次调用（测试断言 `calls()===1`）；归一化 CPU 只除一次核数（M1 证明有测试）；`percentCPUUsage` 仅取自该单例结果。
- **单位换算**：`workingSetSize`/`privateBytes` KB×1024；`cumulativeCPUUsage` 秒差分；速率=字节差÷单调秒；Linux meminfo kB×1024；macOS 页大小从 vm_stat 输出读（不猜 arm/Intel 默认）；hwmon milli-℃÷1000；/proc/diskstats 扇区×512；Linux 电池 µW/（µV×µA）换算；功率 |mV×mA|/1e6。
- **假 0 防线**：vm_stat 页大小解析失败/页计数全零降 error；win32 loadavg 恒 null 不伪造；`65535`/`0xFFFFFFFF` 哨兵→null；`unavailable`/`notApplicable` 带 reason（+retryMs）且 `value` 缺席（非 0）；loading 拍速率为 null；`en7.rx===0` 有效 0 保留；首差分拍恒 loading。
- **差分三道门**：`rcDelta` 时钟回拨/睡眠唤醒门（wallΔ<0.5×mono、wall>3×interval 且 wall≫mono → loading）；单源计数器回退仅重置该源不牵连他源（M3 证明有测试）；`storeSample` 乱序丢弃。
- **子进程纪律**：全部 `execFile` argv 数组（PowerShell CIM 查询为常量串，无任何用户输入拼接）、超时 + 1MB maxBuffer + `windowsHide`；所用命令均为叶子工具无孙进程孤儿面；输出无界由 maxBuffer 封顶、超限 fail-closed 为 error。
- **受控目录扫描**：白名单根（logs/cache/temp/crashDumps/userData 六具名子集/运行目录/插件缓存），不扫 userData 根、HOME、用户项目；父子去重 + `noDedup` 例外；`lstat` 不跟符号链接/Junction（只计条目）；hardlink (dev,ino) 去重；条目 20000/深度 8/总时限 10s/并发 4 四重上限；EACCES→partial 继续；宿主用量库只 stat 三文件、`shared:true` 单列、绝不扫描不读内容；detail 行只有 id/label/bytes，无完整路径。
- **隐私**：`rcRelay` 只记字节数与 pid/born，无 URL/头/命令行；`reason` 短码截 40；系统进程只计数不列明细；ioreg/netstat 原文只进解析不上帧。
- **调度与生命周期**：所有 `setTimeout` `unref?.()` + 结算清理；`dispose()` 停 V1 双定时器、V2 组定时器与 flushTimer；代际门控丢弃迟到结果（V1 侧有「重新订阅后忽略上一代迟到内存结果」测试锁定）；采集器永不 reject（调度器兜底 error）；`markDirty`/`armFlushWindow` 实现 ≤1 帧/500ms 合并冲刷；details 翻转不重采（探针实证 `resampled:false`——`syncExtras` 按 groupSig=键+间隔判断，与分片注释一致）。
- **构建链**：`build_sysmon.py` 零依赖、分片命名白名单（stray .cjs 防静默丢片）、UTF-8 与尾换行校验、`--check` 逐字节一致；`build_sysmon.py --check` + `node --check sysmon-client.cjs` 在快照通过。
- **测试基线**：四文件 91 用例（89 pass / 2 skip 真机冒烟）初始与还原后各跑一遍全绿，全程看门狗无内存告警。
