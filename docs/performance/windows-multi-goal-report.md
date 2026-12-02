# Windows 多 Goal 与子代理并发性能专项报告

## 合并决定（2026-12-02）

维护者决定不等隔离实机的 Windows 多 Goal 矩阵，先行合并本修复。真实 ZCode 多 Goal A/B、Windows 10 / macOS / Linux 实测仍为未验证项；本修复未部署到任何运行目录，也未做热重载验收。合入 main 时代际号顺延为 v537（v536 已被账号管家占用），回滚对应 v537 的各分片改动。

合并前在 macOS 上另做了一轮独立审查（正确性与生命周期、测试有效性、文档与台账三路）和变异检查：去掉规格基准段里的提交哈希；补两条回归断言——`updateLive()` 内首次绑定触发的子代理同步首调不多排一帧、rAF 缺席的同步回退读到已重算的槽位合计。本文其余状态描述是合并前的任务记录，保留作证据。

## 范围与状态（合并前记录）

- 合并前结论：候选源码、自动化回归与 Draft PR 已就绪；完整验收状态为 BLOCKED，真实 ZCode 多 Goal 实测尚未完成，未达本专项自定的合并门槛（后续处置见文首「合并决定」）。
- 性能对照基准 overlay：`68357e85afc2806dddc44de777ee1b728760e782`（2026-12-02，PR #603 合入后的 `fork/main`）；PR #604 只改测试、规则及文档，核对后 `overlay.js` 与基准字节一致。任务最初工作树起点：`89b349911788adb3993e67bc2cf2953411b6ae2a`。
- 运行环境：Windows 11 Enterprise build 26300、Node 24；宿主为 ZCode 4.1.2.11125。机器上存在承载其它 Goal 的 ZCode 实例，因此本任务未停止、重启、注入输入或改动其插件运行目录。
- 本阶段确认并修复的对象是 renderer 子代理速率桥：一个 pane 中每个子代理 store 通知在同步 ingest 后都会调用完整 `updateLive()`，重复重算槽位合计并刷新 pane 展示。它是已确认的重复工作放大因素；尚无证据证明它是用户卡顿的唯一或主要根因。
- 候选补丁版本开发期为 v536（基于 PR #601 的 v535 继续递增），合入 main 时顺延为 v537；行为规则与验收在 `specs/perf-lag-reduction.md` 规则 33 / 验收 26。

## 根因与修复

[src/overlay/08-instance-bridge-and-subrate.js](../../src/overlay/08-instance-bridge-and-subrate.js) 的子代理 `subscribeStore` 回调原来每次同步更新槽位后调用 `updateLive()`。`updateLive()` 又遍历子代理槽位、重算总速率并重画/对账 pane 速度格与子代理展示。并发子代理的通知因此让同一 pane 的展示投影与通知数等比例重复。

修复保留每份快照的 tracker ingest 与槽位数据同步更新，仅将随后的展示投影合并到每个 pane 一条 `requestAnimationFrame`。正常主会话通知仍同步更新，并取消已排队的重复展示；rAF 不可用时同步回退。pane dispose 与主桥 detach 会取消帧，回调还会检查实例是否失活。

## 可重复隔离对照

测试使用完整 `turn-stats.js` 与 `overlay.js`，同一个 renderer VM 内 4 个 pane、每 pane 8 个 child store、每 store 两次文本快照推进（共 64 次通知）。每份快照都通过真实 `TURN_STATS.subscribeStore` 和 tracker，且逐槽断言最终字符数相同。基线读取基准提交的 `overlay.js`，候选使用本分支构建产物；原始 4-pane 基准同一 Windows / Node 环境交错运行三轮。

| 指标 | 基准 main | 候选 | 变化 |
|---|---:|---:|---:|
| child store 通知 | 64 | 64 | 不变 |
| pane 展示投影调用 | 64 | 4 | −93.75% |
| 通知循环 wall time 中位数 | 17.9885 ms | 3.2077 ms | −82.2% |
| wall time 范围 | 17.0231–22.2928 ms | 2.7449–4.6470 ms | — |
| 测试进程 CPU 计数 | 16–31 ms | 0–16 ms | 不用于估计产品 CPU |

复测将基线/候选按 main、candidate 顺序交错运行三轮，使用 Windows Node 24 的同一测试文件和完整 overlay VM 路径。三轮基线分别为 22.2928 / 17.9885 / 17.0231ms，候选为 4.6470 / 2.7449 / 3.2077ms。该计时包括 VM、桩 DOM、断言和快照构造，只作同机合成负载对照；不能推导 ZCode 实际输入延迟、整机 CPU、renderer 帧 P95 或所有 Goal 负载的收益。CPU 计数受 Node 1ms 粒度与测试负载影响，不作产品 CPU 估计。

另加 1/2/4/8 renderer VM 确定性并发矩阵；每个 VM 一个 pane、8 个 child store、每个 store 两次通知。基线和候选均使用同一测试逻辑及基准/候选 `overlay.js`，逐项断言 tracker 消费、renderer 状态隔离和订阅释放：

| 独立 renderer VM 数 | 通知数（基线/候选） | 展示投影（基线） | 展示投影（候选） | 每 renderer 变化 |
|---:|---:|---:|---:|---:|
| 1 | 16 / 16 | 16 | 1 | −93.75% |
| 2 | 32 / 32 | 32 | 2 | −93.75% |
| 4 | 64 / 64 | 64 | 4 | −93.75% |
| 8 | 128 / 128 | 128 | 8 | −93.75% |

矩阵中的 8 个 VM 是相互独立的 renderer 夹具，不是 8 个真实 Goal 或完整 Electron 实例；每个真实主 renderer 的 pane 协调器最多选取 4 个主 pane。候选矩阵重复 3 轮均通过，基线对照也逐档通过。矩阵证明展示投影操作数随 renderer 数增长为每 renderer 一次，不证明端到端 CPU、IPC、输入延迟或整机资源收益。

完整 Windows 多 Goal 矩阵的关键指标状态：

| 指标 | 空闲 | 1 Goal | 4 Goal | 8 Goal |
|---|---:|---:|---:|---:|
| ZCode 整机/进程 CPU | 未测量 | 未测量 | 未测量 | 未测量 |
| Renderer 帧 P95 / Long Task / 输入与滚动延迟 | 未测量 | 未测量 | 未测量 | 未测量 |
| IPC 频率与载荷 | 未测量 | 未测量 | 未测量 | 未测量 |
| SQLite 查询耗时与锁等待 | 未测量 | 未测量 | 未测量 | 未测量 |
| 内存、句柄、Observer 与进程趋势 | 未测量 | 未测量 | 未测量 | 未测量 |

本次同 renderer 隔离负载为 4 panes × 每 pane 8 个子代理 store；另有 1/2/4/8 个独立 renderer VM 的操作计数矩阵。二者都不是相同数量的真实 Goal。采样器开销、空闲/流式分组、对照组 A（未加载插件）及真实窗口多 Goal 的 CPU、P95 与资源数均未测量。

## 正确性与生命周期验收

- 每个 pane 的 child store 独立订阅；所有通知和最终快照仍进入各自 tracker。
- 同 pane 多通知合并为一帧；不同 pane 仍各自排程。
- 主会话推送在 rAF 前到达时同步刷新，消费待处理帧，且可见最新 child tracker 状态。
- pane dispose 取消自身排程并释放自身订阅，不影响其它 pane 的待处理刷新；手工调用已取消的帧回调无效。
- rAF 缺席时同步回退。
- Windows 定向回归（5 个相关 overlay 文件）188 项通过、0 失败、0 跳过；候选 1/2/4/8 renderer 矩阵连续 3 轮全过，基线对应 4 项全过。Release VERSION 台账 2/2 通过，`check_all.py --quick --node <ZCode.exe>`、`sync_plugin.py --check`、`ui_lab_build.py --check` 与 UI 一致性静态棘轮通过。
- 本候选完整 Windows 检查（`python -B scripts/check_all.py --node <ZCode.exe>`）：Node 4,574 项通过、33 跳过、0 失败；Python 2,049 项通过、69 跳过、0 失败；语法、构建与副本一致性检查通过。第一次 Python 尝试受到宿主注入的不完整 `GIT_CONFIG_*` 环境影响，临时 `git init` 报 `missing config value GIT_CONFIG_VALUE_0`；按仓库测试规则清理该进程环境后完整重跑通过。
- 最新主线完整 Windows 回归的隔离记录（PR #603/#604）：Node 4,567 项中 4,534 通过、33 跳过、0 失败；Python 2,049 项中 1,944 通过、105 跳过、0 失败。PR #604 的代码改动只修复 Windows 测试夹具；本候选重放该主线并通过定向 overlay 回归和自己的完整检查。不同轮次 Python 环境跳过数不同，按各自实际记录报告。
- 定向变异负测把通知回调的合并入口替换回直接 `updateLive()`，多 pane 行为测试按预期失败（投影次数断言）。
- 三路独立对抗审查均已完成，没有 BLOCKER 或 MAJOR。审查发现的一项 MINOR（普通同步刷新后，已经出队的旧 rAF 回调可能多做一次投影）已由回调失效保护和手动投递已取消回调的回归断言覆盖。PR #605 创建时为 Draft；GitHub 没有 check runs。旧 PR #602 已注明由 #605 替代并关闭。

## 未测量与阻断项

下列完整任务指标仍未测量：空闲/单 Goal/4 Goal/8 Goal 的宿主及主进程 CPU；真实 ZCode renderer 帧耗时、掉帧、Long Task、LoAF、强制布局、输入与滚动延迟；IPC 频率/体积；Python/SQLite 查询耗时、锁等待及 WAL 增量；长时内存趋势、定时器、Observer、进程与句柄增长；原生 ZCode 对照与真实多 Goal /多 Worktree /工具并发压力矩阵；低配 Windows 设备；Windows 10、macOS、Linux 实测。

本机真实宿主窗口有其他 Goal 活动，不能作为受控 A/B 场景，也不安全部署本补丁做热重载验收。隔离环境中没有完整登录态、任务 UI 与独立的干净 ZCode profile；本次未擅自复制或启动宿主。因此 Windows 真实 ZCode 实机收益尚未验证。该缺口阻止本专项以“完整解决 Windows 多 Goal 卡顿”为结论；合并前 PR #605 因此保持 Draft，等待隔离实机矩阵（后续处置见文首「合并决定」）。

## 回滚

回滚时撤回 v537 对 `src/overlay/06-instance-dom-and-styles.js`、`src/overlay/08-instance-bridge-and-subrate.js`、`src/overlay/12-instance-mount-and-boot.js` 的更改，移除相应测试与规则，再运行 `python scripts/build_overlay.py` 更新产物。提交前仍须完成仓库规定的副本同步、部署甄别和运行证据核验；本报告本身不代表已部署或热重载。

## 后续审计（v541 历史记录）：任务侧栏批量归属扫描（2026-12-02）

基于 `main` 的 `3041764e`（PR #606 合入后）进行的 renderer 侧审计确认一个独立算法放大点：`src/overlay/05-task-background-running.js` 中每 1.2 秒执行一次 `zuTbrSync()`，扫描任务标题后，把仍有效的标识加入 `live` 数组；孤儿清理阶段再对每枚标识调用 `live.indexOf(mark)`。N 个任务行都亮起时，成员检查执行 N(N+1)/2 次引用比较，随任务行规模二次增长。该确认只针对对账算法，不证明它是实际用户卡顿的主要来源。候选随后基于更新后的 `main` `296bad1b`（PR #609 合入后）重放，并将本改动版本顺延为 v541。

修复改用单次对账局部的 `Set` 引用集合。每个有效标识加入集合一次，清理阶段每枚在册标识查询一次；集合不跨拍保存 DOM 或 React Fiber。显示判定、对账周期、隐藏门控、节点代际和孤儿回收均保持原有语义。产品规则与确定性验收记录在 `specs/perf-lag-reduction.md` 规则 34 / 验收 27，以及 `specs/task-background-running-badge.md` 验收 20。该历史阶段报告的版本为 v541；随后随主线 PR 合入顺延到 v547 的 PR #618。当前候选再次基于最新 `fork/main` 重放，版本为 v549。

行为与复杂度验证使用实际 overlay 分片及 Windows Node VM：1 / 100 / 1000 行下每个标识仍唯一归属本行；移位的旧标识被清理并在正确槽位补建。对照实验中旧 100 行实现进行了 5050 次数组引用比较；候选 100 与 1000 行稳定对账各进行 N 次 `Set#has`，数组比较为 0。移除修复、恢复 `live.indexOf(mark)` 后，计数回归按预期失败。相关任务侧栏、生命周期、可见性、消息观察、代际锁定的七个 Node 测试文件共 223 项通过，0 失败、0 跳过；UI Lab 生成检查、`sync_plugin.py --check` 与 `build_overlay.py --check` 通过。最新 main 上的 `check_all.py --quick` 未通过：Node 语法预检访问被忽略的 `zusage-mobile.user.js` 路径时，在当时的受限环境访问短路径形式 `C:\Users\TANRAN~1\AppData` 报 `EPERM`；未见与本次改动文件相关的错误。

完整 Windows 检查在 v541 阶段于 neutralized `GIT_CONFIG_*` 环境下完成：Node 4666 项中 4592 通过、41 失败、33 跳过；日志中的 41 个失败全部来自 `tests/account-hub.test.cjs`，在 `account-core.cjs:restrictWindowsAccess` 处因当前隔离运行权限无法设置临时目录 ACL 而报 `无法保护账号数据的 Windows 文件权限`。Python 2049 项通过、0 失败、69 项跳过。候选分支前一轮的 `test_release_tool` 初始化红灯随清除宿主注入的无效 Git 配置消失。干净 `main` 基线复跑同一账号管家用例也得到相同 ACL 错误；另一次基线全量日志中的 7 个 `overlay-pill-theme` 隔离浏览器场景因浏览器未启动而超时。后一现象属于那次基线运行的浏览器夹具限制，不是候选日志中 41 个失败的组成部分。以上是 v541 阶段历史全量结果，不代表 v549 全量测试通过。

该 v541 阶段尚未部署到任何 ZCode 运行目录，也未热重载；真实任务侧栏和多 Goal 宿主数据未采集。CPU、renderer 帧 P95、Long Task、输入/滚动延迟、IPC、SQLite 与长期内存/句柄仍未测量。该算法优化是独立的可审查候选，不能据此声称原 Windows 多 Goal 卡顿目标已完成；Windows 实机 A/B 与隔离 profile 压力矩阵仍是整体专项的阻断项。

本项 v541 阶段回滚范围为 `src/overlay/05-task-background-running.js` 的批次内 Set 身份集合和 v541 台账，并恢复三个代际锁测试；重建 `overlay.js`、同步插件副本与 UI Lab 后运行对应检查。此前 PR #605 的 v537 回滚说明只对应子代理展示合并，不涵盖本项。

## 当前候选记录（v549，2026-12-02）

最新 `fork/main` 基线为 `f82ce02f6dc7dcf199480af18aa9fb96bd5f74a1`（PR #620 合入后）。其上重放了相同的任务侧栏 Set 优化并顺延为 v549；候选源码、构建产物和插件副本已生成。审查中核对根 `overlay.js` 与插件副本内容一致，UI Lab 内嵌产物哈希与根产物一致；`build_overlay.py --check`、`sync_plugin.py --check`、UI Lab 构建检查、UI 一致性检查和 `git diff --check` 通过。实际重跑的完整任务侧栏测试文件 40 项通过、0 失败、0 跳过；恢复旧数组成员搜索的变异令批量回归按预期失败。历史 v541 的 223 项结果不代表当前候选验证结果。

当前机器有真实 ZCode 进程并监听本机 CDP 9229。为保护其它 Goal，本轮没有连接该端口、改视口、部署插件、注入输入或热重载；全量 Node 测试也排除了会连接真实窗口的 Git / quota 几何测试。候选完整 Node 回归没有正常结束：日志显示账号管家 Windows 临时目录 ACL 失败、隔离 Chromium 场景超时，以及其它权限 / 进程相关失败和挂起。测试进程已停止；因没有最终 TAP 汇总，不报告全量通过或完整失败数。

Python 全量 `unittest discover` 也尝试过两次。运行出现失败与错误后迟滞；清理 `GIT_CONFIG_*` 注入后仍反复遇到 Git `dubious ownership`（worktree 属主 SID 与隔离运行 SID 不同），并在 WorkBuddy 临时安装夹具阶段持续运行。为避免无界等待，终止了本轮启动的 Python 测试进程；日志没有最终 `Ran/FAILED` 汇总，不能报告完整计数或通过。需要在具备仓库安全目录访问和正常 Windows ACL 的运行身份、且浏览器夹具可启动的环境重跑完整套件。

此前三轮独立只读对抗审查均未发现 BLOCKER 或 MAJOR。后续审查确认拍内 `Set` 只持有本拍标识引用、对象身份语义与原数组比较一致、归属操作计数来自实际分片；同时指出规格将集合遍历复杂度写成完整对账复杂度，忽略了选择器与 DOM 祖先遍历成本。现已将两份规格改为只对取得 DOM 快照后的集合遍历声明 `O(T+M)`，并明确列出完整函数还包含的 DOM 查找成本。审查仅覆盖算法和候选差异，不代替宿主实测。

本优化将亮起任务行的清理归属成员查找从数组逐项搜索改为 `Set` 身份查询；当前证据是操作数与行为测试，不是 ZCode CPU、DOM 耗时或输入延迟测量。Windows 空闲/单 Goal/4 Goal/8 Goal CPU，renderer 帧 P95、Long Task、输入和滚动延迟，IPC，SQLite，长期内存/句柄/观察器趋势，以及原生宿主 A/B 均未测量。由于未能安全建立隔离 ZCode profile，本候选未部署或热重载；整体 Windows 多 Goal 卡顿专项仍未完成。

旧 Draft PR #618 当前仍为 OPEN/DRAFT，head 是旧 v547 提交 `cbe48819`，base 为 `main`，GitHub 标记为 `CONFLICTING`，checks 列表为空；当前开放 PR 列表中没有另一个任务侧栏线性对账 PR。v549 候选尚未提交或推送；本轮没有创建新 PR、更新或关闭 #618。远端 fetch 确认本记录所据 `fork/main` 仍为 `f82ce02f6dc7dcf199480af18aa9fb96bd5f74a1`。由于完整 Windows 回归未完成，候选仍应保持 Draft，且整体专项状态为 BLOCKED。

本轮全量 Node / Python 的局部日志、watchdog 脚本与测试夹具已按临时资源清理流程核对；其中一个 Python unittest 创建的合成 Git 仓库目录因 ACL 拒绝删除，需在有权清理该临时目录的上下文收尾。候选源码与报告保留在独立 worktree。空闲/1/4/8 Goal CPU、Renderer 帧与 Long Task、输入/滚动延迟、IPC、SQLite 查询和锁等待、内存/句柄/进程长期趋势、Windows 10、macOS/Linux 仍未测量；运行目录部署、真实输入注入和热重载均未执行。
