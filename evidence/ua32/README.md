# Usage Inspector 3.2 · UI 与性能证据（Issue #862，v732）

构建：分支 `raxbox/unified-agent-usage`（基线 `main@6fa0d8fa`），overlay.js 由 `scripts/build_overlay.py` 从 src/ 分片构建。截图与基准均来自本实现的真实渲染/实跑，非工作包原型。

## A. 真实渲染截图（shots/ 与 shots-390/）

装置：`capture-shots.cjs`（本目录内存档）——无头 Chrome CDP 直连 QA 宿主复刻页
`tests/speed-tooltip-host/host.html?ov=<本实现 overlay.js>`，真实鼠标事件（hover/click）
+ `__zuScenario` 锁夹具模式 + `__zuNativeUpdate` 推合成帧（fixture A 数值：主 69,900、
子 54,900、合计 124,800；本轮 40,800 / 部分 35,400+5,400 候选）。生产泵三元组
（mine/scope_bindings/remote_evidence）同帧注入；子代理行经 `recent` 池交付（selectView
同生产路径）。

| 文件 | 场景 | 对照 |
|---|---|---|
| shots/session-full-dark.png | 会话完整（深色）：12.48万（主+子）、构成轨 56.0/44.0、拆分明细入口、活动摘要含（仅主）工具与运行数 | session-dark.png |
| shots/session-full-dark-split.png | 拆分弹层：主/子 × Token/输入/输出/请求/估价 + 查看子代理面板 | breakdown.png |
| shots/turn-full-dark.png | 本轮完整：4.08万/7次/含子徽标/2 个子代理 | turn-full.png |
| shots/turn-partial-dark.png | 本轮部分：3.54万（已确认）、部分归属注记 + 5400 候选量 | turn-partial.png |
| shots/legacy-dark.png | 旧版降级：仅主数值、旧版数据注记、chip 仅主徽标 | legacy.png |
| shots/no-children-dark.png | 无子：恢复旧布局（无构成区/无徽标/零新增高度） | no-children.png |
| shots/subpanel-dark.png | 子代理面板：任务导航+汇总；footer「已计入…」三态文案 + 查看会话累计 | subagents.png |
| shots/session-full-light.png / turn-partial-light.png | 浅色主题（归属色浅色值） | session-light.png |
| shots/bar-full-dark.png | 状态条全景：本轮/会话 chip 含子/已计入徽标 | — |
| shots-390/*.png | 390px 窄屏：折叠链把辅助标签收进「···」，含子徽标随格保留，无横向溢出 | narrow.png |

与原型的已知差异（设计裁决允许）：
1. 拆分弹层采用 v711 范围说明同款锚点浮层（绝对定位、不挤高主浮层），非原型中的
   装饰性小气泡；放大镜仍打开原详情中心（原型 §5 声明为展示件）。
2. 原型的「当前 2 个运行中」在本轮卡不显示（历史轮次无运行态，GOAL §3.2 允许）；
   会话卡显示且注明当前会话语义。
3. 模型排行双标题（页签行 + 排行工具行）为主线既有形态，非本线引入。
4. 趋势「代理归属」拆分在宿主复刻页不可实拍（复刻页无 usage-detail 查询桥），
   契约由 tests/overlay-usage-inspector-32.test.cjs G09 单元矩阵钉住
   （分组 0/1/2/unknown、专属主/子色、meta.ua 门控、下钻守卫）；真机趋势截图
   归统一部署会话采集（NOT_RUN → 待统一部署验证）。
5. 本轮/会话概览宽度沿用 3.1 契约（540/600），未为构成区扩宽（GOAL §3.5）。

## B. 性能对比（bench_unified.py；基线 worktree 6fa0d8fa vs 本实现）

合成库：1 主会话（12 轮 ×3 行 main_turn + turn_usage）+ N 子会话 ×5 行 subagent。
冷 = 新库单帧；热 = 同库 30 帧 p50/p95（进程内缓存命中形态）；SQL/帧 =
set_trace_callback 语句计数。

| 子代理数 | SQL/帧 基线→实现 | 热 p50 基线→实现(ms) | 热 p95 基线→实现(ms) |
|---|---|---|---|
| 0   | 27→27 | 0.48→0.49 / 0.48 | 0.63→0.61 / 0.67 |
| 1   | 30→30 | 0.58→0.62 / 0.63 | 0.88→0.92 / 1.08 |
| 8   | 30→30 | 0.95→1.08 / 1.07 | 1.15→1.29 / 1.29 |
| 32  | 30→30 | 2.15→2.69 / 2.69 | 2.41→2.95 / 3.03 |
| 100 | 30→30 | 5.77→7.19 / 7.14 | 6.17→9.46 / 7.47 |

结论：
- **SQL/帧零新增**（归属链接图查询按 part/tool_usage 失效戳 3s 节流摊销，稳态零）。
- 常见规模（≤8 子代理）热路径开销 ≤0.13ms/帧；泵节流 300/1500ms 下可忽略。
- 100 子代理（病态并发）+1.4ms/帧（p50 两轮一致 7.19/7.14，真实非噪声）；
  已做逐子会话预索引优化（装配入口一次建索引，会话/轮分区复用）。
- 无新增定时器/轮询/逐子代理 IPC/每帧全库扫描（G 矩阵 G12 零请求断言钉住）。

## C. 契约测试

- Python：tests/test_unified_agent_usage.py（10 例：A01/A02/A03/A04/A06/A07/A20/隔离/复用冲突/旧 schema）；
  tests/test_usage_detail_unified.py（20 例：ua 查询契约/游标互拒/EXPLAIN/10 万行延迟）。
- Node：tests/overlay-usage-inspector-32.test.cjs（16 例 G 矩阵：裁决器四态/构成区/弹层交互/
  徽标/部分归属/归并排行/缺价 fail-closed/agentUa 分组/footer 三态/源码锁/零请求）。

## D. 像素级回归（visual-accept/，ui_visual_accept 基线 overlay.js vs 实现）

- 结果：32 场景逐键相等（含动态区域例外 2）；行为断言全过；FAIL 2 = sub-pop 深浅各一，
  像素差 bbox(384,364,545×377) 即**预期的 footer 文案变更**（「独立统计，不计入」→
  三态「已计入…」+ 查看会话累计入口）；N/A 6 = speed 类（复刻页无渲染桥，两版一致）；
  控制台 4 条为 before 侧同款 rotator 包拉取 CORS（file: origin 网络噪声，非本线引入）。
