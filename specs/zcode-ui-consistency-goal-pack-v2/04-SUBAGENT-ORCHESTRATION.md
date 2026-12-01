# 十角色 Subagent 协作与文件写锁

10 个为职责型角色，不是强制 10 路同时写。并发工具不可用或任务过小则顺序完成相同验收；不得假称启动了不可用的 Agent。主控为唯一状态机、版本、Git/PR、生成物、门禁基线、运行部署所有者，不把合并权交给 Subagent。

| ID | 职责 | 主要产物 |
|---|---|---|
| A01 | 当前源码/现有 UI 全量审计 | inventory、旧 spec/test 对照、缺口 |
| A02 | 宿主源码/app.asar/多端事实核验 | theme/层级/加载版本/能力证据 |
| A03 | Token、图标、主题适配 | 00-ui-a 分片、注册表、golden 契约 |
| A04 | 静态棘轮与构建/分发校验 | checker、单测、命中清单（基线主控写） |
| A05 | Overlay 生命周期、浮层/统计原语 | 00-ui-b 浮层部分、逐类适配 |
| A06 | 跨端与数据格式、远控复用验证 | extension/WorkBuddy/格式 golden/移动回归 |
| A07 | 图表与统计可视化 | V3 视图/图表/热力、资源图表共性 |
| A08 | Chip/设置/弹框/响应式 | 状态条、设置、现有详情 UI 迁移 |
| A09 | UI Lab、真实视觉/性能验收 | 复用实机框架、fixture、差异、证据 |
| A10 | 独立审查与规范/回归 | code review、契约核对、安全与 a11y、规则文档 |

## 调度与写锁协议

- 每期先做 Wave R（所有可并行只读审计/接口设计），主控生成 task DAG 和**明确实际文件清单**（路径、读者、唯一写者、依赖、预计测试、交付 SHA）。不允许“相关弹框调用点”/`tests/overlay-*.test.cjs` 模糊写锁；经审计逐个列路径，所有共享文件（含 spec、测试、06、00-ui-b）一次只有一位写者，必要时把任务拆为先后 wave。
- 共享目标路径严禁两个 Agent 同时编辑，即使不同函数也不自动安全；测试与生成物同样适用。可用独立子 worktree/补丁，在固定 base SHA 上实现，主控审查逐个集成；在同一 phase worktree 只允许经锁表分配的互斥文件，禁止未经授权编辑其他文件；Agent 不运行会写共享产物的 sync/deploy。
- 接口先冻结：设计变量语义/命名/调用约束、纯函数输入输出、宿主 fallback、组件生命周期与数据格式 golden 先评审；消费者等待接口进入冻结版本再修改，不提前复制猜测实现。测试新增与更新指定唯一 owner，既有断言语义需 review，不能大批量“更新快照”掩盖回归。
- 每份 brief 自包含：repo、固定 base SHA/允许 diff SHA、Phase、允许写入的精确文件、必须读的 spec、目标、不变量、禁止事项、复现/定向测试、交付格式；不使用会漂移的 `..HEAD`。恢复时探活旧 agent；不可达按原简报+当前证据重派，防止同文件双写。主控为生成物、VERSION、check_all 集成、基线、Git/gh 的唯一写者。
- Wave I：主控冻结所有写入，收回锁、检查补丁范围与差异、并行只读 review，解决冲突后运行定向测试、同步与全量回归；不要一边编辑一边跑 baseline/full suite。Wave V：A09 真实验收，A10 独立门禁 review；发现问题回到小范围修复，重新冻结测试，主控收口。最终只有主控能更改状态和合并。

## 每位 Agent 回报格式

```
phase / task / agent_id / base_sha / patch_sha
read_specs:
changed_files:
public_contracts_preserved:
checks_run_and_exit_codes:
visual_cases_and_evidence:
risks_and_unverified:
remaining_issues:
```

不得只回复“已完成”。主控逐项对 inventory 与验收矩阵核对，缺项转 FAIL/BLOCKED/SKIP/N/A。A10 不审查自己的实现，必要时由不同 Agent 或主控独立复核。最多两轮根因修复，冲突不能通过覆盖对方代码解决。
