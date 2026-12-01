# Windows 多 Goal 与子代理并发性能专项报告

## 范围与状态

- 性能对照基准：`189ee41383b1832d58db462c384a0bf80582ab5e`（2026-12-02，PR #601 合入后的 `fork/main`）；原始任务工作树起点：`89b349911788adb3993e67bc2cf2953411b6ae2a`。
- 运行环境：Windows 11 Enterprise build 26300、Node 24；宿主为 ZCode 4.1.2.11125。机器上存在承载其它 Goal 的 ZCode 实例，因此本任务未停止、重启、注入输入或改动其插件运行目录。
- 本阶段确认并修复的对象是 renderer 子代理速率桥：一个 pane 中每个子代理 store 通知在同步 ingest 后都会调用完整 `updateLive()`，重复重算槽位合计并刷新 pane 展示。它是已确认的重复工作放大因素；尚无证据证明它是用户卡顿的唯一或主要根因。
- 补丁版本为 v536（基于 PR #601 的 v535 继续递增）；行为规则与验收在 `specs/perf-lag-reduction.md` 规则 33 / 验收 26。

## 根因与修复

[src/overlay/08-instance-bridge-and-subrate.js](../../src/overlay/08-instance-bridge-and-subrate.js) 的子代理 `subscribeStore` 回调原来每次同步更新槽位后调用 `updateLive()`。`updateLive()` 又遍历子代理槽位、重算总速率并重画/对账 pane 速度格与子代理展示。并发子代理的通知因此让同一 pane 的展示投影与通知数等比例重复。

修复保留每份快照的 tracker ingest 与槽位数据同步更新，仅将随后的展示投影合并到每个 pane 一条 `requestAnimationFrame`。正常主会话通知仍同步更新，并取消已排队的重复展示；rAF 不可用时同步回退。pane dispose 与主桥 detach 会取消帧，回调还会检查实例是否失活。

## 可重复隔离对照

测试使用完整 `turn-stats.js` 与 `overlay.js`，同一个 renderer VM 内 4 个 pane、每 pane 8 个 child store、每 store 两次文本快照推进（共 64 次通知）。每份快照都通过真实 `TURN_STATS.subscribeStore` 和 tracker，且逐槽断言最终字符数相同。基线读取基准提交的 `overlay.js`，候选使用本分支构建产物；原始 4-pane 基准同一 Windows / Node 环境交错运行三轮。

| 指标 | 基准 main | 候选 | 变化 |
|---|---:|---:|---:|
| child store 通知 | 64 | 64 | 不变 |
| pane 展示投影调用 | 64 | 4 | −93.75% |
| 通知循环 wall time 中位数 | 33.251 ms | 5.086 ms | −84.7% |
| wall time 范围 | 31.525–40.916 ms | 4.869–5.399 ms | — |
| 测试进程 CPU 计数 | 46–47 ms | 0–15 ms | 不用于估计产品 CPU |

复测将基线/候选按 main、candidate 顺序交错运行三轮，避免连续分组运行带来的温度或后台负载偏差。该计时包括 VM、桩 DOM、断言和快照构造，只用作同机候选与基线的隔离对比。不能据此推导 ZCode 实际输入延迟、整机 CPU、renderer 帧 P95 或所有 Goal 负载的收益；CPU 计时受 Node 1ms 计数粒度与测试负载影响。

另加 1/2/4/8 renderer VM 确定性并发矩阵；每个 VM 一个 pane、8 个 child store、每个 store 两次通知。基线和候选均使用同一测试逻辑及基准/候选 `overlay.js`，逐项断言 tracker 消费、renderer 状态隔离和订阅释放：

| 独立 renderer VM 数 | 通知数（基线/候选） | 展示投影（基线） | 展示投影（候选） | 每 renderer 变化 |
|---:|---:|---:|---:|---:|
| 1 | 16 / 16 | 16 | 1 | −93.75% |
| 2 | 32 / 32 | 32 | 2 | −93.75% |
| 4 | 64 / 64 | 64 | 4 | −93.75% |
| 8 | 128 / 128 | 128 | 8 | −93.75% |

矩阵中的 8 个 VM 是相互独立的 renderer 夹具，不是 8 个真实 Goal 或完整 Electron 实例；每个真实主 renderer 的 pane 协调器最多选取 4 个主 pane。矩阵证明展示投影操作数随 renderer 数增长为每 renderer 一次，不证明端到端 CPU、IPC、输入延迟或整机资源收益。

完整 Windows 多 Goal 矩阵的关键指标状态：

| 指标 | 空闲 | 1 Goal | 4 Goal | 8 Goal |
|---|---:|---:|---:|---:|
| ZCode 整机/进程 CPU | 未测量 | 未测量 | 未测量 | 未测量 |
| Renderer 帧 P95 / Long Task / 输入与滚动延迟 | 未测量 | 未测量 | 未测量 | 未测量 |
| IPC 频率与载荷 | 未测量 | 未测量 | 未测量 | 未测量 |
| SQLite 查询耗时与锁等待 | 未测量 | 未测量 | 未测量 | 未测量 |
| 内存、句柄、Observer 与进程趋势 | 未测量 | 未测量 | 未测量 | 未测量 |

本次同 renderer 隔离负载为 4 panes × 每 pane 8 个子代理 store；另有 1/2/4/8 个独立 renderer VM 的操作计数矩阵。二者都不是相同数量的真实 Goal。

## 正确性与生命周期验收

- 每个 pane 的 child store 独立订阅；所有通知和最终快照仍进入各自 tracker。
- 同 pane 多通知合并为一帧；不同 pane 仍各自排程。
- 主会话推送在 rAF 前到达时同步刷新，消费待处理帧，且可见最新 child tracker 状态。
- pane dispose 取消自身排程并释放自身订阅，不影响其它 pane 的待处理刷新；手工调用已取消的帧回调无效。
- rAF 缺席时同步回退。
- 本轮相关 overlay 回归 188 项通过、0 失败、0 跳过（含新增 1/2/4/8 renderer 矩阵）；9 个统计详情回归文件 143 项通过、0 失败、13 项按环境条件跳过。独立回放基准 `overlay.js` 的 1/2/4/8 renderer 矩阵为 4/4 通过，展示投影数为 16/32/64/128；Release VERSION 台账 2/2 通过，`check_all.py --quick` 通过。
- 定向变异负测把通知回调的合并入口替换回直接 `updateLive()`，多 pane 行为测试按预期失败（投影次数断言）。
- 此前三轮独立审查未报告可确认缺陷；本轮针对当前 r2 分支的审查发现一处已存在但未被直接断言的旧帧取消保护，已补上手动投递取消回调的回归断言。最终仓库 CI 尚未运行，等待 Draft PR 创建后取结果。

## 未测量与阻断项

下列完整任务指标仍未测量：空闲/单 Goal/4 Goal/8 Goal 的宿主 CPU；真实 ZCode renderer 帧耗时、掉帧、Long Task、LoAF、强制布局、输入与滚动延迟；Electron 主进程 CPU 与 IPC 频率/体积；Python/SQLite 查询耗时、锁等待及 WAL 增量；长时内存趋势、句柄/Observer/进程增长；原生 ZCode 对照与真实多 Goal /多 Worktree /工具并发压力矩阵；低配 Windows 设备；Windows 10、macOS、Linux 实测。

本机真实宿主窗口有其他 Goal 活动，不能作为受控 A/B 场景，也不安全部署本补丁做热重载验收。隔离环境中没有完整登录态、任务 UI 与独立的干净 ZCode profile；本次未擅自复制或启动宿主。因此 Windows 真实 ZCode 实机收益尚未验证。该缺口阻止本专项以“完整解决 Windows 多 Goal 卡顿”为结论，也阻止按任务验收自动合并；如 PR 能创建，应保持未合并状态并列出剩余验证条件。

## 回滚

回滚时撤回 v536 对 `src/overlay/06-instance-dom-and-styles.js`、`src/overlay/08-instance-bridge-and-subrate.js`、`src/overlay/12-instance-mount-and-boot.js` 的更改，移除相应测试与规则，再运行 `python scripts/build_overlay.py` 更新产物。提交前仍须完成仓库规定的副本同步、部署甄别和运行证据核验；本报告本身不代表已部署或热重载。
