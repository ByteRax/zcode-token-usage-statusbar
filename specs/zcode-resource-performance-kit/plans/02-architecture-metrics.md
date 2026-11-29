# 02 · 数据架构、指标与平台适配

## 1. 已有基础与改造方式

先读 AGENTS.md、.zcode/rules/{overlay-ui,bridge-remote,install-release,tests,repo-workflow}.md、specs/statusbar-system-status.md、specs/perf-lag-reduction.md、specs/asar-single-transaction.md。参考 SHA d2cc88aa25904bee5f895ac08c6743f1abbb318a；以实际检出为准。不要改生成物为唯一源码。

| 现有入口 | 迁移职责 |
|---|---|
| `sysmon-client.cjs` / `createSysmonClient` | 扩展单例调度、现有 CPU tick/平台内存/卷容量，适配资源采集器 |
| `inject-main.cjs` / `sysmon-sub` / `sysmonSubs` / `createSysmonClientInstance` | wc 订阅、可信来源、能力协商、缓存/帧推送、热重载、销毁 |
| `window.__zusageSysmon` / `sysFrame` | 兼容 V1，新帧适配共享 store |
| `src/overlay/00-boot-state-i18n.js` | 指标注册表、配置归一化、格式化、严重度、frame handler |
| `06-instance-dom-and-styles.js` / `09-instance-settings-and-notes.js` | 设置生成/回填、事件委托、存储同步 |
| `07-instance-render-and-tips.js` | Tooltip 更新及兼容旧状态格 |
| `11-instance-toolbar-chips.js` / `12-instance-mount-and-boot.js` | 顶部锚点对账、响应式、实例 dispose、订阅意愿 |
| `turn-stats.js` / `renderer_bridge.py` / `08-instance-bridge-and-subrate.js` | 保留既有通知消费预算和身份/快照桥，新增归因只读/兼容层 |
| `scripts/build_overlay.py`, `sync_plugin.py`, `patch_install.py`, `plugin-updater.cjs` | 构建、同步、单事务 asar、安装、热冷模块、回滚 |

主进程唯一 Resource Monitor Service；系统/Electron 全局采样可跨窗口共享，项目卷角色按经过校验的每窗口项目上下文派生（禁止最后一次订阅覆盖其他窗）。每个 Renderer 至多一条 Performance Observer，按真实 window/wc/pane identity 做归因。Patch Registry 每目标每方法至多一层；主/渲染进程独立任务时间语义，不硬塞一个 timer。既有 `subscribeStore` 自适应消费预算不被宿主补丁替代。共享 Metric Registry 的稳定 ID/单位/语义与平台适配，皮肤/Tooltip/设置只消费数据。新模块可分拆，但先核对 build/sync/热模块白名单，避免新文件未装载。

## 2. 监控范围与统计契约

System = ZCode 运行本机，不是远端服务器。Electron = 当前宿主关联 Electron 进程，优先 `app.getAppMetrics()`，不是所有名字含 Electron 的进程；外部 agent/工具进程不能静默并入。Plugin = 可靠归属的独立进程、目录、请求和插桩；共享进程 CPU/内存无法精确分离时 `unavailable` 或部分覆盖。进程 PID + 创建时间标识，PID复用重建差分。系统包含应用、应用可能包含插件，禁止直接相加；进程工作集之和可能重复共享内存。**2026-11-30 修订**：应用范围改为整棵 ZCode 进程树（按父子关系逐拍重算，宿主拉起的 Agent / MCP / 任务进程计入应用），并新增进程级网络 / 磁盘 I/O / GPU；以 [specs/app-scope-process-tree.md](../../app-scope-process-tree.md) 为准，本段是 v500 初版口径。`performance` 的窗口帧归属独立于 scope，插件任务耗时不等于CPU。容量与读写速率分开，数据体字节与物理网络字节分开。

## 3. 完整 11 项指标矩阵

以下是候选实现路径，非现有支持证明；启动时探测实际能力，测试并记录 measured/partial/unavailable。

| ID | 系统 | Electron | 插件 | 默认周期 |
|---|---|---|---|---|
| cpu | os.cpus 跨核 tick 差分/核数/loadavg | app.getAppMetrics CPU累计时间或经验证的百分比 | 归属独立进程；共享不可独立，插桩另列 | 5s |
| memory | 现有三平台可用内存口径、Wired/Swap | 工作集/Private/PSS 明确单位，不混算 | 独立进程内存；共享未知 | 5s |
| storage | statfs 系统卷+当前项目卷+已识别固定卷，APFS共享去重 | 安装、用户数据、缓存、日志目录 | SQLite/WAL/SHM、配置、缓存、日志、安装/运行文件 | 系统60s；目录120s |
| network | 接口累计收发差分/累计/接口列表 | 经验证的进程流量，或部分应用层统计 | 自有请求字节/时间，不记录内容 | 2s |
| diskIo | 设备累计读写差分 | 可归属进程逻辑或真实 I/O | 独立进程/自有调用链 | 2–5s |
| gpu | 每设备利用率/显存 | 有证据的 GPU 资源归属；GPU进程 CPU 不等于GPU | 无独立归属则 unavailable | 5s |
| temperature | CPU/GPU真实传感器/名称 | notApplicable | notApplicable | 10s |
| battery | 电量、供电/充放电、剩余时间可选 | notApplicable | notApplicable | 30s |
| processes | 系统进程数 | 关联进程、PID、类型、CPU、内存、运行时长 | 可归属进程 | 5s；明细按需 |
| uptime | os.uptime | 主应用真实启动时长 | 插件本次加载时长 | 用单调时间派生 |
| performance | load average 等整机值；窗口帧独立 | main event loop、Renderer rAF/长任务等 | 采集/IPC/计算/UI/Tooltip任务墙钟耗时 | 5s；帧独立 rAF |

CPU 归一化：进程累计 CPU 时间增量之和 / (实际间隔 × 逻辑核数) × 100；先核实 Electron 实际字段单位与是否已经归一化，禁止重复除核数。首次差分 loading；时间回拨、睡眠、计数器重置/进程变化不填 0。`app.getAppMetrics` 可能影响后续统计窗口，禁止各窗各调。内存系统既有口径：Linux MemTotal−MemAvailable，macOS vm_stat 页大小及 swapusage，Windows totalmem−freemem；保留平台字段。`statfs` 按设备/挂载去重，APFS 同容器以设备证据识别，不按容量碰巧相等推断。目录扫描异步、白名单根、父子目录去重、hardlink/符号链接/Junction 保守处理、总时限/数量/并发、可取消、权限错误标 partial，禁止扫描全 HOME 或用户项目。目录大小是统计范围内逻辑字节（如有占盘大小另标），不能与系统使用量加和。

网络/IO：计数器差分/实际单调时间，接口设备变化重置基线；明确 loopback/VPN/虚拟接口/聚合接口规则，避免重复。系统接口统计不等于 PID 流量（Linux `/proc/PID/net/dev` 是命名空间数据，不是 PID 单独流量）。禁止覆盖 host session.webRequest 监听器或全局 fetch/HTTP；只在自有请求入口（额度、模型拉取、提示增强、升级等）做字节计量，缺 Content-Length 不代表 0，流式逐段累计，说明压缩前后/缓存/WebSocket覆盖边界。应用级真实进程流量不能取得就 partial/unavailable。I/O 区分逻辑文件读写、设备读写、综合进程IO；GPU 多设备不相加百分比，电池无设备 notApplicable，温度不可推算。

平台适配建议（不是已测试结论）：

| 组 | Linux | macOS | Windows |
|---|---|---|---|
| CPU/内存/卷 | 现有 os + procfs + statfs | 现有 os/vm_stat/sysctl/df/statfs | 现有 os + statfs/盘符 |
| 网络 | `/proc/net/dev`/sysfs 等只读计数 | 系统接口统计/低频命令经解析验证 | OS 接口计数/CIM或性能计数器 |
| I/O/进程 | `/proc/diskstats`、`/proc/PID/io`，验证权限与口径 | iostat/平台接口；逐进程依可访问能力 | 性能计数/CIM，区分逻辑/设备 |
| GPU/温度/电池 | sysfs/hwmon/power_supply、可选已装厂商工具 | IOKit/系统电源接口；传感器常受限 | 性能计数/电源 API/CIM；GPU/传感器受设备与权限限制 |
| 应用与插件 | Electron API + 可信归属 + 受控目录/调用链 | 同左 | 同左 |

不能可靠获取的字段明确 unavailable，不因无法支持一个指标使全模块失败。默认不提权、不装驱动/服务、不自动安装依赖；命令参数数组、禁止 shell 拼接、有限输出与超时、abort/kill清理，不阻塞主线程。新增依赖评估体积、许可证、Electron ABI/分发及跨平台；不可为覆盖矩阵强行安装第三方组件。

## 4. 协议及指标注册中心

V1 保留旧 `{v:1,ts,cpu,mem,disk}`；新版本协商经现有可信 `sysmon-sub`/pluginRequest，不把旧 handler 不识别的新帧硬塞旧客户端。可采用如下 V2 结构（字段以规格冻结后的实际实现为准）：

```json
{
  "v": 2, "generation": 3, "seq": 109, "ts": 1700000000000,
  "capabilities": {"system.cpu":"available", "plugin.cpu":"shared-process"},
  "samples": [
    {"metricId":"cpu","scope":"system","state":"ok","quality":"measured","sampledAt":1700000000000,"sampleIntervalMs":5000,"unit":"percent","value":23.4,"source":"os.cpus"},
    {"metricId":"cpu","scope":"plugin","state":"unavailable","quality":null,"sampledAt":1700000000000,"unit":"percent","value":null,"reason":"shared-process"},
    {"metricId":"network","scope":"electron","state":"ok","quality":"partial","sampledAt":1699999998000,"sampleIntervalMs":2000,"unit":"bytes/s","values":{"rx":184320,"tx":28672},"coverage":"owned-request-layer","source":"request-instrumentation"}
  ]
}
```

窗口事件独立 `{v,generation,seq,windowId,paneId?,anonymousSession?,eventTime,monotonicTime,metricId,values,quality,context}`；主进程关联只用可比较的 epoch 时间，不能将不同进程 monotonic 数值直接相减。每字段保留采样时刻、周期、来源与单位、quality=measured/estimated/partial、state=loading/ok/error/unavailable/notApplicable（stale/disabled/paused 派生）。每组不同采样周期；新帧不更新旧字段 sampledAt。丢弃乱序、旧 generation、非法数值/负计数；有效 0 区别 null；质量与状态正交。保留 V1 双向降级，旧主进程不支持新功能时只读 sysmon，旧渲染端收原结构；不能无限重试或假成功。Frame 体积/字段数、枚举、值范围、IPC 速率/窗口来源均校验。不得把任意路径/命令作为 IPC 请求。

Registry 字段：id, i18n label/shortLabel, icon, supportedScopes, defaultEnabled, defaultOrder, defaultPriority, unit, formatter/compactFormatter, collectorGroup, intervalPolicy, severityPolicy, progressPolicy, historyPolicy, tooltipRenderer, capability。函数不持久化，主/渲染端契约共享测试。原 `mem→memory`、`disk→storage` 映射，保留旧序/priority/threshold。未来扩展新增注册项与采集适配即可，无需修改所有皮肤。

## 5. 设置与配置归一化

总开关是 `zusage3.sysmonCfg` 里的 `enabled`（2026-11-29 变更：默认关；不再借用 `state.show.sysmon`——那是状态条「系统状态」格自己的开关，两者可并行显示，以 `specs/resource-center-ui.md` 为准）；`zusage3.sysmonCfg` 扩展 schemaVersion:2。新默认 C/auto（没有「展示位置」，顶栏只挂标题栏），scopes system/electron/plugin，activeScope system，compareScopes system+electron，首次默认 CPU/memory/storage/network 开、其余按需。旧用户保留已有三项开关、新增项不擅自强开；旧格式/频率/阈值/卷配置不重置。配置字段：enabled,skin,format,enabledScopes,activeScope,compareScopes,metricOrder,metricPriority,metrics,autoCollapse,alertPriority,warnColors,thresholds,sampling,history,projectVol,systemVol,observe,observations,protectionMode,patches,customPatchSnapshot,diagnostics/log。纯展示配置不触发采集重建。主进程按 wc 记录订阅/需求及 revision，汇总真实采集需求，拒绝陈旧 revision，定向 storage 同步。排序数组校验/去重/补新项，至少一个 scope，配对不重复。阈值关系非法回填旧值并解释。导入旧 lagfix 显式用户授权，参见 03。

系统 CPU warn80/crit90；内存85/90；磁盘可用率 warn15/crit10，使用率显示时正确换算。普通预警连续2个不同有效样本、危险立即、恢复1拍；性能 warn50/bad100ms 单独阈值，动态下限不等于告警阈值。GPU/温度/电池按设备/指标定义（电池低量告警），网络/绝对容量无通用危阈，默认只显示。无数据不是正常。

## 6. 调度、性能、生命周期与安全

采集组按订阅启停；系统/Electron主进程共享，窗口/会话观测每 Renderer 一份；隐藏窗降低非必要任务、首个订阅启采、末个停采；Tooltip 打开按需拉明细但不重新采样。耗时任务不重入，独立周期、超时/取消、退避、清理在途，generation 门控；睡眠恢复重新差分。历史有界 ring 默认15min，按实际采样时刻聚合，掉样画缺口，按窗口/进程身份隔离。资源采集开销目标整机 CPU增量<0.5百分点、普通UI更新P95<4ms、缓存数MB量级、至少30min无持续泄漏；真实测量，不将目标写成成绩。

保留现有 `handleSnapshot`（2s回源、昂贵回源退避）、`subscribeStore`（廉价同步、昂贵8ms门槛+尾部，实际规则以当前源码为准）、查询泵慢帧冷却、聚合水位缓存、track 几何门控、Tooltip 懒构建。新增任务不可走热路径深拷贝/每帧DOM全扫/每帧排序/无消费者重建。主进程异步目录扫描分组并受性能保护推迟；恢复时平滑恢复，避免补跑风暴。

本机/远端：保留 `!remote && !not_local`，远端默认无本机入口，不能冒充远端；若另行批准本机显示必须明确本机。不新增远端采集。热重载/关闭/导航/挂载变化/窗口销毁：清理观察器、计时器、挂起通知、图表、菜单、CSS、旧包装，恢复原引用须检查所有权；旧模块缺失保留订阅意愿，恢复时自动补帧。卸载不触其他插件或用户文件。所有诊断仅本地，不开启CDP、不上传、不读正文/密钥/URL/完整路径。现有只读用量数据库访问保留，性能模块不新增正文读写。详细补丁及日志约束见 03。
