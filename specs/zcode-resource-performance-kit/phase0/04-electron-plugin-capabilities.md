# 04 · Electron / 插件范围采集能力（Phase 0 调查）

宿主：ZCode 4.0.0，Electron **44.7.0**，Chromium 152.0.7977.130，V8 15.2.124.28。证据：CDP `http://127.0.0.1:9229/json/version` 的 User-Agent `...ZCode/4.0.0 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36`（2026-11-28 实测）；`/Applications/ZCode.app/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist` CFBundleVersion `44.7.0` 与框架二进制串 `Chrome/152.0.7977.130` 互证。API 语义以下述 v44.7.0 tag 文档为准（raw.githubusercontent.com/electron/electron/v44.7.0/docs/api/structures/{cpu-usage,process-metric,memory-info}.md，均已核对）。

## 1. `app.getAppMetrics()` 语义（v44.7.0 文档）

ProcessMetric 字段：`pid`；`type` ∈ {Browser, **Tab**, Utility, Zygote, Sandbox helper, GPU, Pepper Plugin, Pepper Plugin Broker, Unknown}（v33.4.0 起已是 `Tab`，不是旧资料的 `Renderer`）；`serviceName`/`name`（optional，utility 进程给 "Network Service" 等）；`cpu` CPUUsage；`creationTime` number「毫秒 since epoch」，文档原文：「Since the `pid` can be reused after a process dies, it is useful to use both the `pid` and the `creationTime` to uniquely identify a process」——**官方指定的 PID 复用防护键**；`memory` MemoryInfo；`sandboxed`（macOS/Windows）；`integrityLevel`（仅 Windows）。

CPUUsage（cpu-usage.md 原文要点）：
- `percentCPUUsage`：「Percentage of CPU used **since the last call** to the API that returned this object. First call returns 0.」→ 是**区间均值**，窗口=距上次取数。单核基准（>100%）还是已整机归一化，**文档未写**（待验证，见 §9 判别法）。
- `cumulativeCPUUsage`（optional）：「Total **seconds** of CPU time used since process startup」→ 单位**秒**，进程启动以来的 user+system 累计，**与调用次数无关**，是推荐的差分原语。
- `idleWakeupsPerSecond`：区间均值，Windows 恒 0。

MemoryInfo：`workingSetSize`/`peakWorkingSetSize` 单位 **KB**（「all statistics are reported in Kilobytes」）；`privateBytes` **optional 且仅 Windows**（「not shared by other processes, such as JS heap or HTML content」）。`memory` 字段**不是新版才有**：v33.4.0 与 v44.7.0 文档均含。

**归一化算法（Electron 正确口径）**：
```
machinePct = Σ_processes ΔcumulativeCPUUsage_i(秒) / (Δt_real(秒) × os.cpus().length) × 100
```
`Δt_real` 用两次采样的本地单调时间差（Date.now 差可接受但优先 performance.now 差）。**不要重复除核数**的判别法：同一窗口用上式独立复算得 `recomputed`，与 `percentCPUUsage` 对比——若 `percentCPUUsage ≈ recomputed × cores` 则它是单核基准（聚合并除核数）；若 `percentCPUUsage ≈ recomputed` 则已归一化（直接聚合）。首次实现按「先 Δcum 复算校准、再决定是否用 percentCPUUsage」落地，校准结论写进实现注释。

**「禁止各窗各调」原因（plans/02:43）**：文档明确「cpu.percentCPUUsage and cpu.idleWakeupsPerSecond are averages over the time since the last call to app.getAppMetrics()」「each call starts a fresh measurement interval」——每次调用把所有进程的测量窗**重开**；任何第二处代码（含依赖）调 `getAppMetrics()` 或 `process.getCPUUsage()` 都会把 sysmon 的差分窗打碎，percentCPUUsage 变成不可预测的碎窗均值。且 Electron 自己也建议：「using cumulativeCPUUsage and taking the difference between two readings」规避窗口被打断。**单例策略**：`getAppMetrics()` 只允许 sysmon-client（唯一采样者）在自己的 tick 里调；inject-main 不另调，渲染端无直达通道（现有信任门 pushSysmonTo，inject-main.cjs:1453-1458 已满足）。

## 2. 热模块取 `app` 与测试降级

`createSysmonClientInstance()` 只传 `{log, onFrame}`（inject-main.cjs:1491-1518，1494-1496），未注入 `app`。但热模块运行在 Electron 主进程 CommonJS 环境里，`require("electron")` 可行且有先例：
- inject-main.cjs:22 顶层 `const { app, ... } = require("electron")`；
- model-puller.cjs:890-894 与 src/puller/02-puller-core-and-probe.cjs:31-35：`try { const { app } = require("electron"); ... } catch (e) { /* 测试/独立链无 electron 模块 → 兜空 */ }`。

纯 Node 单测里 `require("electron")` 两种结局：本仓无 package.json/node_modules（AGENTS.md §1）→ 抛 `MODULE_NOT_FOUND`；若环境装了 electron npm 包 → 返回**可执行文件路径字符串**（typeof string）。守卫写法（测试环境必须降级为 unavailable 而不抛）：

```js
function getElectronApp() {
  try {
    const e = require("electron");
    // 字符串 = 纯 Node 误装 electron npm 包；过滤之
    return (e && typeof e === "object" && e.app && typeof e.app.getAppMetrics === "function") ? e.app : null;
  } catch (e) { return null; }   // MODULE_NOT_FOUND：纯 Node 测试 → 采样器自动降级 unavailable
}
```

注意 `require("electron")` 的结果会被模块缓存，热换 purge（inject-main.cjs:1647 只 purge 本仓文件）不受影响，builtin 稳定。

## 3. 进程归属

**关联进程定义**：Electron 范围 = `app.getAppMetrics()` 返回数组全体（浏览器主进程 + 各 Helper：Renderer/GPU/Utility/Zygote 等，本机 Helper 实体见 `/Applications/ZCode.app/Contents/Frameworks/ZCode Helper*.app`）。外部 agent/工具进程（宿主拉起的 zcode CLI、node、git）**不在集合内**，不得静默并入（plans/02:23）。

**分组规则**：按 `type` 为一级组、`serviceName || name || type` 为二级行；**表行数 = 返回数组长度**（真实进程数一一对应，不合并同型进程；如需折叠必须在行内标注 `×N` 且 N=实际条数）。每行带 `pid`、`creationTime`（可派生 etime = now − creationTime）。macOS 下 type/serviceName 的实际取值分布未采样成功（§9）。

**插件自有子进程**（全部在 inject-main.cjs，均为 `child_process`）：

| 进程 | 拉起点 | 常驻性 | 现有 pid 记录 |
|---|---|---|---|
| `zusage.py serve` 常驻查询 | inject-main.cjs:631 `spawn(python_path,[ZUSAGE,"serve"])` | 常驻 | `state={proc, born:Date.now(),...}`（:633），`proc.pid` 可得但**未记创建时间** |
| 一次性 `zusage.py json`（legacySpawn） | :762 | 短命 | 局部变量，15s killTimer |
| `pending_zip_patch.py` | :1416（timeout 900s） | 短命 | 同上 |
| `token_rate.py --turn` | :2338 | 短命 | 同上 |
| `runtime_lock.py --update-enhance-provider` | :2007 `execFile`（15s） | 短命 | `child` |
| `git -C <cwd>`（窗口徽章） | :2514 `execFile` | 短命 | 非插件自有链，可不归属 |

**PID + 创建时间标识方案**：spawn 成功即记 `{pid: proc.pid, born: Date.now()}`（born 现成，:633）；首次资源轮询时用 OS 取权威创建时间补齐身份键 `(pid, creationTime)`：macOS `ps -p <pid> -o lstart=`；Linux `/proc/<pid>/stat` 第 22 字段 starttime（clock ticks，需加 boottime 换算 epoch）；Windows `wmic process where ProcessId=<pid> get CreationDate`（wmic 已弃用，备选 PowerShell `Get-Process -Id` 的 StartTime）。差分窗内身份键变化 → PID 复用，按 plans/02:23 重置基线（不填 0）。

**子进程 CPU/内存口径**（主进程 `process.cpuUsage()` 只能测自身，Node 无子进程资源 API）：
- macOS `ps -o pid,pcpu,rss,etime,lstart -p <pid>`：`pcpu` 是**衰减滑动均值**不是窗口差分（partial）；rss KB；`ps` 对已退出进程查不到（短命进程大概率错过 → 常驻 serve 可测、一次性进程基本测不到）。
- Linux `/proc/<pid>/stat` utime+stime tick 差分（÷CLK_TCK）→ 精确窗口 CPU；`/proc/<pid>/status` VmRSS 内存；`/proc/<pid>/io`（需权限）可给磁盘读写字节。
- Windows `wmic process where "ProcessId=<pid>"` 的 KernelModeTime+UserModeTime（单位 100ns）差分 + WorkingSetSize（字节）。
结论：**partial**——Linux 精确，macOS/Windows 均值口径或依赖 wmic；一次性进程 lifetime 太短，按「完成即出值一次」或放弃（如实标注）。

## 4. 自有请求入口盘点与字节计量

所有主进程出站集中在 6 个热模块；逐个入口（API / 响应读法 / 字节可得性）：

| 模块 | 入口 | API | 响应读法 | 字节可得性 |
|---|---|---|---|---|
| quota | src/quota/05-scheduler-and-exports.cjs:6 `fetchImpl = o.fetchImpl \|\| global fetch`；:53-77 `rawFetch`（**强制 `accept-encoding: identity`**，无压缩差）；:80-104 getJson/maybeGetJson/post | undici global fetch | `res.body.getReader()` 流式累计，`:70` `size += step.value.length`，超 BODY_LIMIT abort | **现成钩子**：reader 循环累计值；请求体 `:54-60` body 参数长度可得；`res.headers` 有 content-length |
| quota 适配器 | src/quota/03-adapters-plan.cjs:48,120,129,206,261,300,303,356,390,429,435,448,452,489,520；04-adapters-balance-and-relay.cjs:25,78,121,153,498,503,658-659,767,855,874,884；05:520,532；03:602 直接 `j.fetchImpl` | 全部经 `j.http.getJson`/`post` | 同上（单点收口） | 单点接入即可覆盖全部适配器 |
| model-puller | src/puller/02-puller-core-and-probe.cjs:14 `fetchImpl = o.fetchImpl \|\| global fetch`；:614-624 `fetchJson`；00-constants-and-catalog.cjs:453-471 `readJsonBounded`（`total += chunk.value.length`）；02:609-612 `dropBody`；01-probe-and-enhance-helpers.cjs:139-146 `readEnhanceBody`（1MB cap）、:283-288 探测 `res.text()` | undici global fetch | 流式（reader）或 `res.text()` 回退 | 钩子在 `readJsonBounded` 的 `total` 与 text 回退路径（text.length≈字节的 utf8 近似，需按 Buffer 字节计） |
| plugin-release | :68 `https.request` HEAD（改名探测，`response.resume()` 不读体）；:173 `https.get`（fullName 查询）；:155-238 `fetchBytes`（https.request + 重定向 + 域名白名单 :170-171，:196-210 `length += chunk.length`、`declared`（Content-Length）校验、`onProgress(length, declared)`）；:242,331,334,420,441 `fetch(url, MAX_JSON/MAX_ASSET)`；:538-539 `notesFetch` | node:https + undici fetch 混用 | Buffer 全量（assets 上限 MAX_ASSET 16MB / JSON 256KB，:11-12） | **现成钩子**：fetchBytes 的 `length`（:196-206）与 `declared`；HEAD 0 字节 |
| plugin-updater | 无自有出站；下载委托 `releaseChannel.downloadRelease`（plugin-updater.cjs:392） | — | — | 经 plugin-release.fetchBytes 覆盖 |
| mobile-relay | 无自有 socket/HTTP；仅宿主 relayProtocol 通道 `e.p.send(frame)`（mobile-relay.cjs:601,621,662），seq/ack 归宿主 | 宿主 acked relay | — | **notApplicable**：不经自有入口，无法也不应计量（边界标注） |
| engine-patch | 无自有出站；CAPTURE_PROLOGUE 包装的是**宿主**模型请求（global fetch + node:http(s).request，注释 engine-patch.cjs:52-79，默认关） | — | — | 属宿主流量抓包，不并入插件计量 |

边界补充：Python 链请求（token_pricing 12h 牌价/汇率同步，zusage.py 内 urllib；远端 SSH 查询）不经主进程，**不在计量器覆盖内**，帧里标 coverage=main-process-owned-entries。缓存命中不发请求的实证：puller models-dev 目录 1h 内存缓存 + 失败 10 分钟退避（src/puller/02-puller-core-and-probe.cjs:626-634）；Release notes 1h 磁盘缓存（inject-main.cjs:1564-1572）；quota 各源独立 TTL 调度（05 分片调度器）→ 计量器只记真实发生的请求，缓存命中天然不产生样本。

**主进程级请求字节计量器最小设计**：sysmon-client 创建时挂 `globalThis.__zusageNetMeter = { tx(n), rx(n) }`（模块内部环形累计，按采样周期结算并清窗；只记方向与字节数，**绝不记 URL/头/内容**）。各入口 1-2 行：quota rawFetch 请求体处 `g.tx(body.length)`、reader 循环里 `g.rx(step.value.length)`；puller readJsonBounded 同款；plugin-release fetchBytes 用 `onProgress` 或直接在 `length +=` 处调 `g.rx(chunk.length)`、请求体按 headers 总长近似。守卫 `typeof globalThis.__zusageNetMeter === "object"` 先行，测试 stub 不挂即零开销旁路。已知边界（写入帧 coverage 说明）：缺 Content-Length ≠ 0（流式逐段累计兜底）；identity 之外若有压缩入口则记解压后字节并标注；WebSocket（宿主 relay）不覆盖。

## 5. 存储目录与受控扫描

**Electron 范围可归属目录**（主进程 `app.getPath(name)`，实机值未取到——CDP 评估被 ECONNRESET 拒绝，标准语义标注）：`userData`（默认 `~/Library/Application Support/ZCode`，**可能包含/等于用户数据目录**，宿主会话数据在此 → 只 stat 不读内容、显示时注「含宿主数据」）；`sessionData`；`logs`；`cache`；`temp`；`crashDumps`。均可在 sysmon-client 内经 §2 守卫取到。

**插件范围可归属目录**：
- 运行目录 HERE `~/.zcode/zcode-token-usage-statusbar/`（inject-main.cjs:25 `HERE=__dirname`）：diag-*.json、pricing-cache.json、plugin-notes-cache.json、quota-secrets.json（实测 88B、0600，**只 stat 大小绝不读**）、engine-patch.json、req-capture/、以及大量 `.pre-*` 备份。
- 插件库存：plugin-storage.cjs:41-61 `resolvePluginStorage(home,env)` → `<HOME/.zcode|ZCODE_STORAGE_DIR>/cli/plugins`（config.json 的 storageKey 与项目 zcode.json 逐级覆盖）。
- 宿主用量库 `~/.zcode/cli/db/db.sqlite`(实测 1.52GB) + `-wal`(4.3MB) + `-shm`(32KB)：插件**只读使用、非插件所有**。建议归属「宿主共享」并在 UI 单列（或注 shared），**不进插件目录扫描白名单**——单文件 1.5GB 会让「插件存储」数字失真；只 stat 三个文件大小（inject-main 已有 dbStamp 同源逻辑可参照）。

**受控异步目录扫描设计**（对齐 plans/02:43、plans/05:13 D05「目录父子路径、hardlink、symlink/Junction、权限/超时 → 受控异步扫描、部分/未知、不遍历项目或HOME」）：
- 白名单根（显式登记，无通配）：HERE、`app.getPath('logs'/'cache'/'temp')`、userData 的具名子集（如 `userData/Cache`、`userData/Session Storage`——不扫 userData 根）、resolvePluginStorage 结果。
- 父子去重：根 A 是根 B 的祖先 → B 从根集合剔除，只扫 A。
- `fs.promises.readdir({withFileTypes:true})` + 对目录项先 `lstat`：symlink/Junction 一律**不计大小、不递归**（标记 symlink 计数即可）。
- hardlink 去重：`(dev, ino)` Set，第二次见到只计链接数不计大小。
- 限额：条目 ≤20000、深度 ≤8、单轮总时限 ≤10s（超时输出 partial）、并发 ≤4 目录；AbortController 可取消（dispose/配置变化/热换代际门控，同 statfsWithTimeout 的三层防御先例 sysmon-client.cjs:307-344）。
- `EACCES/EPERM/ENOENT`：该子树标 partial 并继续，不中断、不报红。
- 输出为**逻辑字节**（st.size 求和），不得与系统 statfs 使用量相加（plans/02:43 明示）；全 HOME 与用户项目目录禁止入根。

## 6. 主进程事件循环延迟

`perf_hooks.monitorEventLoopDelay({ resolution: 20 })`：Node 标准 API（非 Electron 特有，与宿主版本无关）。分辨率 20（ms 单位的「纳秒入参」：resolution 以**纳秒**指定，20e6 = 20ms 一桶）；返回 Histogram：`min/max/mean/stddev` 与 `percentile(p)` 均为**纳秒**。口径：事件循环从「应被调度」到「实际执行」的延迟直方图，累计自 enable。**P95 取法**：`h.percentile(95) / 1e6` ms；建议每次读数后 `h.reset()`，取「采样周期内」的 P95 而非启动以来累计（长期累计均值会掩盖抖动，违背 plans/02:75「新帧不更新旧字段 sampledAt」的窗口语义）。开销：20ms 分辨率下每 20ms 一个样本计数，开销可忽略（Node 直方图是枚举计数，无采样线程）。**启停策略**：`setSubscribed(true)` → `enable()`；`want→0` → `disable()`；`dispose()` → `disable()`；与 CPU 定时器同一订阅闸（sysmon-client.cjs:540-552 模式），避免常驻直方图空转。

## 7. 共享进程不可拆分结论（确认）

`getAppMetrics()` 的粒度是 **OS 进程**；插件没有自己的进程——主进程侧代码（inject-main/quota/puller/sysmon 等 .cjs）运行在 Browser 进程，渲染侧（overlay.js/turn-stats.js）运行在各 Tab 进程，与宿主本体、其它插件共享同一进程的 CPU/内存预算，Electron 无任何 API 按模块拆分进程资源。因此「插件可归属 CPU/内存 = **unavailable（shared-process）**」，最多在 Electron 行上注「其中含本插件」。区别于任务墙钟：plans/01:46「插桩墙钟不是 CPU 时间」、plans/03:28「墙钟耗时、次数、均值/P95/max；不等同CPU；不与T1重复」——渲染端插桩测的是任务**墙钟耗时**（含等待、被调度延迟），CPU 时间是内核记账的真实处理器占用；两者不可互换、不可相加（plans/02:23「插件任务耗时不等于CPU」）。

## 8. 能力矩阵与 API 增量建议

「E=measured」= v44.7.0 API 直接可得；「P=partial」；「U=unavailable」；「NA=notApplicable」。建议周期沿用 plans/02:29-41。

| 指标 | Electron 范围 | 插件范围 |
|---|---|---|
| cpu | E：getAppMetrics ΔcumulativeCPUUsage 差分/核数归一（5s；§1 判别法先行） | P：serve 常驻可差分（Linux 精确/mac 均值）；一次性进程不测（5s） |
| memory | E：Σ MemoryInfo KB + privateBytes(Win)，逐进程列（5s） | P：serve RSS（ps/VmRSS/WorkingSetSize）（5s） |
| storage | P：userData 子集/logs/cache/temp 受控扫描（120s；userData 注含宿主数据） | E(measured)：HERE + 插件库存目录扫描；用量库只 stat 单列 shared（120s） |
| network | P：无进程级流量 API；只有应用层自有入口计量（2s） | P：__zusageNetMeter 自有入口字节（2s；coverage 标注，WebSocket/Python 链不覆盖） |
| diskIo | U：Electron 无 per-process I/O API（mac/win） | P：Linux /proc/pid/io 可，mac/win 不可（2-5s） |
| gpu | P：GPU 进程 CPU/内存可列；真实 GPU 利用率/显存不可得（5s） | NA |
| temperature | NA | NA |
| battery | NA | NA |
| processes | E：getAppMetrics 全集 + (pid, creationTime)（5s） | E(measured)：已知 spawn 点 6 处 pid+born（5s） |
| uptime | E：min(Browser.creationTime) 派生 | E：serve born 单调差 |
| performance | E：主进程 monitorEventLoopDelay P95（5s）+ 渲染端帧独立 | P：任务墙钟插桩（plans/03:28，非 CPU）（5s） |

**createSysmonClient API 增量建议**（现有 `setSubscribed/applyConfig/setProjectPaths/refreshNow/view/dispose`，sysmon-client.cjs:539-600）：
1. `normalizeSysmonConfig.metrics` 扩展 `electron`（getAppMetrics+事件循环）与 `storage`（目录扫描）开关，默认关，clamp 语义照旧；热换面无需变（sysmon-client.cjs 已在 HOT_MAIN_MODULES，inject-main.cjs:1594）。
2. 新增 `getNetMeter()`（或构造时自挂 `globalThis.__zusageNetMeter`），quota/puller/plugin-release 三处入口 1-2 行接入；sysmon tick 结算清窗。
3. 新增 `scanPluginStorage(opts)`（§5 白名单/限额/取消），回调经 onFrame 附带 `storage.plugin` 段；扫描在独立低频链（120s）且不与 diskTick 重入。
4. `sysmonSyncSubscribed`（inject-main.cjs:1463-1490）聚合逻辑照旧：多窗按 metrics 并集 + 最小 interval，不新增每窗采样（§1 单例纪律）。
5. 帧结构 V2 化（plans/02:61-75）：`samples[]` 按 scope 分列，plugin.cpu 等带 `reason:"shared-process"`；V1 `{v:1,cpu,mem,disk}` 字段保持不变兼容旧渲染端。

## 9. 待验证清单

1. `percentCPUUsage` 是单核基准还是整机归一——文档未写；用 §1 判别法在实机校准（CDP 原始 WS 评估被 ECONNRESET 拒绝，本次未取到实机 getAppMetrics 样本：type 分布、serviceName 实值、cumulative 量级、memory 形态均待实机复核）。
2. `cumulativeCPUUsage` 的组成是否含 IDLE 分量、Chromium base 的 USER 0/SYSTEM 1/IDLE 2（CPUUsageType）常量语义——属 Chromium 内部实现，Electron 文档无载，标**待验证**；不影响按「秒」差分使用。
3. `app.getPath()` 在 ZCode 4.0.0 的实际 userData/logs/cache 路径与目录内容规模（决定扫描白名单）。
4. quota 各源 TTL 命中路径是否全部零出站（调度器层核对，本次只证了 puller/models-dev 缓存）。
5. Windows `wmic` 可用性与 PowerShell 备选参数（按平台分支另测）。
6. Linux `/proc/pid/io` 在宿主沙箱下的可读性。
