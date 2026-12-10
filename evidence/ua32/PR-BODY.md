## 标题

feat(stats): Usage Inspector 3.2 · Unified Agent Usage——本轮/会话累计默认主+子代理统一口径（Issue #862，v732）

## 正文

Closes #862。

### 最终产品裁决（替代 Issue 建议的合并开关）

**本轮、会话累计固定采用「主代理 + 已确认子代理」统计口径，零配置**：不新增合并开关、设置项、口径偏好、第六 KPI 或额外统计 Chip。主/子拆分（统计卡构成区、拆分明细弹层、趋势「代理归属」维度）是观察维度，不是口径切换。归属无法证明时诚实降级（部分归属/仅主标注），不猜测、不伪造。

### 数据域（P0）

- 快照每会话新增版本化 `agentUsage` 块（main/children/combined 三分区 + 可加中间量），combined 由同一 reducer 产生，渲染端零拼接；avg 一律 Σ分子÷Σ分母 复算；费用两侧齐备才合并（缺价 fail-closed 不回落主费用）；轮数恒取主轮。
- 会话合并零新增 SQL（M=既有 session_usage 集合、C=既有 sub 汇总契约，session_id 天然互斥）。
- **轮次归属走权威链**：父会话 Agent part `metadata.childSessionId`（旧宿主回退 agentId 回执硬关联）→ `part.callID = tool_usage.tool_call_id`（UNIQUE）→ `tool_usage.turn_id`。实测宿主 5/5 覆盖、turn_id 填充率 99.76%。不用时间最近邻/任务名/prompt 相似度。复用冲突=候选未确认（可证明相关才给量）；无 part 证据=partial；旧 schema=unavailable（仅主）。子代理晚到用量仍归原父轮（不漂移）。

### UI（P1，Usage Inspector 3.1 增量，不重做四卡）

- 统计卡：总用量标签三态（主 + 子 / 已确认 / 仅主未完整）；主子构成区（3px 分段轨+真实百分比+拆分明细弹层；无子零新增高度）；部分归属/不可用注记；活动摘要子代理项与运行数；工具/重试/错误标「（仅主）」。
- 状态条：本轮/会话 chip 次级槽归属徽标（含子/已计入/部分/仅主），窄屏随既有折叠链整体收起。
- 拆分弹层：v711 范围说明同款机制（pointerdown 提交+click 幂等、Esc 先收子层、焦点归还、键盘可达、零新增监听）；主/子 × Token/输入/输出/请求/估价明细 + 查看子代理面板（会话弹层）。
- 子代理面板：footer 按真实归集状态三态文案 + 「查看会话累计」入口；面板自身仍是纯子代理拆分视图，不再需要手工相加。

### 同口径闭环（P2）

- 详情中心/图表 session/turn 范围请求带内部标记 `ua`（能力标记非用户开关）：统一范围=会话自身∪确认子（session_id 索引驱动，EXPLAIN 钉住）；响应 `meta.ua/coverage` 回显；游标含 ua、双口径互拒。
- 图表新增「代理归属」拆分（meta.ua 才可选；主/子专属色；不下钻）；详情弹框 scope 行口径徽标；导出 meta.attribution。

### 性能

- SQL/帧零新增（归属链接图 3s 节流摊销）；≤8 子代理热路径 +≤0.13ms/帧；100 子代理病态 +1.4ms/帧（0.1/8/32/100 基准与基线对比见 evidence/ua32/bench-impl.json）；无新增定时器/轮询/逐子代理 IPC（G12 零请求断言钉住）。

### 测试与证据

- Python：tests/test_unified_agent_usage.py（10 例：A01–A07/A20/隔离/复用冲突/旧 schema）、tests/test_usage_detail_unified.py（20 例：ua 契约/游标互拒/EXPLAIN/10 万行延迟）。
- Node：tests/overlay-usage-inspector-32.test.cjs（17 例 G 矩阵）+ 既有 stat/chart/detail/sub 家族全绿。
- 证据：evidence/ua32/（真实 CDP 渲染截图 11 场景深浅×窄屏、性能基准、ui_visual_accept 像素回归 32 场景逐键相等、实施报告）。
- 两轮独立对抗审查 + 独立修复复审：BLOCKER/MAJOR 清零（详见实施报告 §9）。

### 发版说明素材（用户可见变更）

- 「本轮」与「会话累计」默认包含子代理用量：主+子合计直达，不再手动相加；今日/项目/上下文/实时速度等其余能力口径不变。
- 无新增配置；主/子拆分可看（统计卡构成区+拆分明细弹层；趋势新增「代理归属」维度）；子代理面板保留任务明细并注明「已计入会话累计」。
- 旧数据/旧宿主不完整时明确提示「仅主，统计不完整」，不冒充全量。

### 边界与未测

- 真机趋势归属实拍与 Windows/Linux/arm64 未实测（NOT_RUN，如实标注）；本地 macOS 全链定向+像素回归通过。
- 按维护者统一部署铁律：本 PR 合并后由单一会话统一部署运行目录（含热文件 overlay.js/zusage.py/domain-usage-detail.cjs 与副本同步；无冷文件改动，无需完全重启）。

---

## v733 追加（同一 Issue 的后续用户裁决）：今日/项目/全部项目卡主+子拆分

- 今日合计、项目累计（当前项目/全部项目双 Tab）统一「Token 总用量（主 + 子）」标注 + 主/子构成区 + 拆分明细弹层 + 今日 chip 含子徽标；**总量数字守恒不变**（老语义本已含子，不二次叠加）。
- 后端增量逐会话子桶与既有 ap_sess_* 同扫描（生产零新增 SQL）；增量不可用走全量 SQL 回退，与增量路径逐字段相等（issue816 不变量）。修复子桶 min 初始化与跨会话组行合并两处真 bug。
- 门禁：GATE PASS run-id=20261210T165717-2e2d3bfd（node 7896 + python 3854 零失败）；新增 test_scope_agent_usage 7 例 + G13 两例。
- 发版说明素材（用户可见变更，追加）：「今日合计」「项目累计」「全部项目」统计卡现在展示主代理/子代理构成与拆分明细，合计口径不变；今日 chip 显示「含子」徽标。
