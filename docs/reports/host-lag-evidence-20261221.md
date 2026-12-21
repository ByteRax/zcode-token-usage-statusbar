# ZCode 卡顿诊断证据包（2026-12-21 深夜分析轮）

数据窗口：2026-12-19 ～ 12-21 01:30。产物：插件 resmon-log 三天 135,910 行、宿主 memory-diagnostics、宿主日志 5.6 万行/天、CDP 活体 20s CPU profile（流式期间采样）＋15s 渲染 burst＋两次只读 store 探测。

## 一、现象量化（resmon-log/resmon-2026122*.jsonl）

| 指标 | 12-19 | 12-20 | 12-21（至 01:27） |
|---|---|---|---|
| ≥50ms 长帧（LoAF） | 19,316 | 52,888 | 7,646 |
| >100ms | 7,042 | 13,448 | 2,268 |
| >200ms（明显冻结感） | 62 | 573 | 18 |
| 最长单帧 | 412ms | 773ms | 474ms |

风暴样本：12-20 00:39–00:50（11 分钟）3,975 个长帧、主线程累计阻塞 548s，**该窗口主线程 83% 时间被长帧占用**。长帧全天分布与模型请求量弱相关、与「多会话并发流式＋工具调用风暴」强相关（宿主日志同窗 76 次模型请求、46 次工具调用、30 个 Bash 进程）。

尺寸分段：**70–74% 的长帧在 50–99ms 段**（12-20 约 3.9 万个，全天每分钟 20–90 个的持续「不丝滑」底噪，对应 SnowTale 宿主读链 25–40ms/次＋throttle fire 的宿主回调小批次），100–199ms 段约 25%，≥200ms 尖刺 573 个/天（12-21 01:43:28 实录一条 **997ms 无脚本冻结**）。体感「很卡」主要由 ≥200ms 尖刺＋50–99ms 高频底噪叠加构成。

空闲态实测（CDP burst 15s，页面 visible）：p95=17.6ms、>100ms 长帧 0——**卡顿是负载相关的间歇现象，空闲时不卡**。

## 二、长帧责任函数（LoAF fn= 字段，≥100ms 才记录）

12-20 全天 ≥100ms 长帧 9,368 条的 fn 分布：

| fn | 数量 | 占比 | 归属 |
|---|---|---|---|
| `wrapped` | 7,609 | 81% | perf-patches throttle 补丁的包装器外层；其内执行的是**宿主 React 订阅回调**（timeline reconcile 等），补丁只合并了触发时机 |
| `flush` | 1,631 | 17% | turn-stats.js 合并批（ingest 遍历＋状态条 UI 更新），最长 553ms。宿主 getState 为零拷贝引用返回（`packages/ui/src/v4/conversationProjectionStore.ts:516`），行对象经 `conversationRowSharing.ts` 结构性共享——快照读取本身无成本 |
| 其他（zuStreamRun/trackOverflowAfterRender/zuMascotTick 等） | ~130 | 2% | 插件低频链 |

**wrapped 长帧的主体执行时间是宿主 listener 的**：多会话流式时每个 token 触发宿主 store notify，throttle 补丁把同窗口的回调合并到窗尾一次性执行，单次执行 100ms+（大 timeline 的 React reconcile）。插件侧无法缩短宿主回调本身。

另：**34% 的长帧（12-20 共 17,896 条）scripts=0**——LoAF 里没有任何脚本条目，属宿主渲染/合成管线自身（GPU 光栅化、非脚本布局），插件与主题包均无嫌疑。

## 三、活体 CPU profile（20s，本会话流式输出期间）

- idle 61.3%；渲染进程活跃 CPU 中插件生态（overlay.js＋SnowTale 包）self-time 占 ~85%，宿主 [host] 仅 3.8%。
- 但绝对量已被 v821 读风暴调速器压住：SnowTale 宿主观察链（govTimeRead→read→measureRaw/readGate→querySelectorAll）合计 ~800ms/20s ≈ 4% 单核（治理器部署前事故基线：Renderer CPU ~90%、帧 P95 204ms，见 tests/host-watch-read-storm.test.cjs 头注）。
- SnowTale 渲染动画（triangulate/syncFlakes/processShelf）~350ms/20s ≈ 1.8%。
- turn-stats flush 链在 20s 采样中未进 top25（空闲期不热；风暴期 task 均值 51.6ms×14,587 次/天≈单核 0.87%，集中在多会话时段）。
- 基准（本地 bench，6000 行窗口）：ingest 单次 8ms（每帧全量码点重算口径）；活体实测宿主 getState 的行对象与 text **引用完全共享**（560/560、548/548），码点缓存全命中后 ingest 仅 1–2ms/次——增量化改造收益不成立，未做。

## 四、已执行

1. 删除用户级 MCP 配置里的 `context7`（`~/.zcode/cli/config.json`，备份 `config.json.bak-rm-context7-20261221`）：其 `headers`/`serverUrl` 键不被宿主识别，从未启动，却每天产生 520 条「MCP server config skipped」警告（每次读配置一次）。
2. 插件侧评估后**未改运行链代码**：三个候选（theme-stats record 节流、turn-stats ingest 增量化、throttle 包装器微缓存）分别被证据否决——不在长帧链上、收益 1–2ms/次、承载的是宿主回调执行时间。

## 五、宿主侧待改进清单（按证据强度排序）

1. **大 timeline 的 React reconcile 成本**：wrapped 长帧 7,609 个/天 ≥100ms，多会话流式期集中爆发（12-20 00h 单小时 8,931 个长帧）。建议：timeline 虚拟化/时间切片，或流式行合并渲染（>30fps 的 token 提交本就无意义）。
2. **无脚本长帧 34%**（12-20 共 17,896 个，avg 82ms、>150ms 的 1,020 个）：非脚本非样式的渲染阶段阻塞，12-21 01:43:28 实录 997ms 冻结一条。建议查合成器/光栅化压力与图层爆炸。
3. **store 通知链零批处理**：流式期间每个 token delta 帧到达即同步 for-of 通知全部订阅者（`conversationProjectionStore.ts:561` 的 `for (const listener of this.listeners) listener()`），store 层无合并——风暴期 ~98 帧/秒逐帧驱动所有订阅回调（React 侧由 useSyncExternalStore 调度吸收，非 React 订阅者逐帧被调）。
4. **会话事件持久化**：5,398 对/天看似高频，实为宿主白名单（仅 Turn/Session 生命周期事件逐条持久化）＋高频事件 100 条聚合（`apps/zcode-cli/packages/core/src/runtime/methods/events.ts:34-52`）治理后的量，即每 turn 2–3 对，不算滥用。
5. **日志量**：40–80MB/天（12-17 达 81MB），其中「Model first-response diagnostic」9,313 条/天。
6. **主进程内存**：RSS 574–864MB、heapUsed 最高 676MB；分配大户为会话消息渲染链（单栈 47MB）与 performHydration 反复水合；memory-diagnostics 采样窗口 6 小时不结算且全部 budget-exceeded 降级（诊断器自身超预算）。
7. **MCP 配置键位不合法时报错风暴**（本机已删 context7；figma 的 `gallery` 键同款未动。宿主可考虑同配置只告警一次而非每次读配置）。

## 六、复测入口

- 长帧趋势：`~/.zcode/zcode-token-usage-statusbar/resmon-log/`（evt laf / fn= 字段）
- 活体：`node scripts/resmon_live_probe.cjs --port 9229 --window 20000`；CDP 9229 只读 profile
- 治理器回归：`node --test tests/host-watch-read-storm.test.cjs`
