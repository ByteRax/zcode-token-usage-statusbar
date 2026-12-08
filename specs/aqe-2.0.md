# RaxBox AQE 2.0 · Zero-Waste Goal Engineering 规格

## 定位与边界

AQE 2.0 是开发期研发质量工具链，不进入插件发布清单，零新增生产运行依赖、零常驻守护服务、零插件运行时开销。

- **代码测试唯一语义权威**：`scripts/check_all.py`（保持 `--dev`、`--gate`、`--full --fresh`、`--quick`、`--changed`、`--plan` 既有兼容与退出码，保持 `merge_evidence=false`）。
- **影响分析权威**：`scripts/check_impact.py` 与 `scripts/check_impact_rules.json`（结合 `scripts/check_deps.py` 浮层分片静态细化）。
- **薄编排层**：`scripts/goal_gate.py`（`plan` / `verify` / `status` / `report` / `remote`），消费 `check_all.py` 结构化 JSON 报告，维护五轴交付状态、七字段输入键复用与远端只读策略解析。
- **视觉与交互验收**：复用 `scripts/ui_visual_accept.cjs` 的 CDP 与 PNG 算法，由 `scripts/aqe_design_accept.cjs` 执行冻结设计合同三向对照（`target / actual / diff / before`），由 `scripts/aqe_blackbox_seq.cjs` 执行固定种子黑盒序列与缩减，由 `scripts/aqe_mutation_verify.py` 在隔离副本执行定向变异检验，由 `scripts/aqe_defect_ledger.py` 强制独立验收闭环。

## 风险分级与路由

等级只能由实际依赖闭包保守决定，人工或代理提示不能降级：

- **L0**：已证明无自动化测试消费者的纯文档改动，走文档与静态预检。
- **L1**：独立测试文件、独立单脚本或局部样式夹具，依赖闭包完整。
- **L2**：局部行为或缺陷修复，依赖闭包完整，需定向测试与独立 QA。
- **L3**：跨域或共享组件、复杂 UI、门禁编排自身或未知依赖，必须完整检查。
- **L4**：核心入口、安装与同步清单、发版链、工作流与检查器核心规则，必须完整检查并遵守专项授权与跨平台验证要求。

## Fast Gate 正确性协议（默认 `shadow`）

1. **可信锚点（anchor）**：只由真实执行（非复用）的完整通过报告原子生成，绑定分支、提交、未提交路径、环境快照（平台/架构/Node/Python/SQLite/时区/UTF-8 及影响规则策略摘要）、完整非零发现集、时限与时钟回退守卫、累计候选预算以及目标分支共同祖先校验。
2. **累计账本**：跨 worktree 受锁追加并顺序编序；任何残行或损坏触发 fail-closed，立即关闭快车道并退回完整检查。
3. **受控启用**：仓库政策文件 `scripts/fast_gate_cohorts.json` 缺席时保持 `shadow`；启用必须同时满足策略开启、有效可信锚点、累计账本完好、cohort 显式在册、可审计影子证据达标（至少 30 个不同候选、至少 20 个低风险、至少 10 个有效对抗、0 假放行且未过期）及无激活熔断器。
4. **独立结论与自动熔断**：快车道局部通过签发 `SCOPED_GATE_PASS`（绝非 `FULL_PASS`，不进入全量复用库，不生成新锚点）；全量或影子对照发现可定位漏测时自动触发熔断器，需补反例并重新认证后显式解除。

## 零浪费执行、证据复用与远端 CI 权限

- **单飞与锁纪律**：同一候选拿锁前与拿锁后双查有效证据，避免重复全量；等锁超时如实报告 `BLOCKED`，绝不删除他人锁或强杀他人进程。
- **七字段证据键**：绑定 `source_closure_hash`、`test_hash`、`fixture_hash`、`contract_hash`、`environment_hash`、`build_closure_hash`、`tool_policy_hash`；真实宿主、性能、外网、时敏、故障注入、未知依赖与审查类证据默认禁止跨候选复用。
- **远端 CI 默认拒绝**：只读查询分支保护与规则集，任一读取失败即标 `UNKNOWN`（阻断合并资格但不阻塞本地验证）。未经当轮精确范围授权，禁止任何 `workflow run`、`run rerun`、`run watch` 或等价写 API；查询与等待严格有界，同权限 shell 边界如实标注 `ENFORCEMENT=ADVISORY`。

## 交付五轴状态

`local`、`merge`、`remote`、`deploy`、`release` 五条状态轴独立结算，禁止用本地通过冒充合并、部署或发布完成。所有必需检查须有真实 `PASS` 或有效 `REUSED_VALID`，必需检查不得通过标 `NOT_APPLICABLE` 放行；存在未独立 `VERIFIED` 的缺陷时禁止宣告完成。
