# 最终质量门、交付与验收

## 必须通过的门（实际执行时填写）

| Gate | 验收 | 必需证据 | 失败动作 |
|---|---|---|---|
| G0 | 目标/权限/最新 base 与已有 PR 核实；工作树隔离 | base SHA、远程验证、预检、授权记录 | 不盲写/推送 |
| G1 | 数据源与会话身份可靠，实际 host schema 明确 | A02 host evidence、来源/分支/完成语义、无全局 fallback | 未证实路径禁用；不得宣称完成 |
| G2 | 用户授权/逐实际路由/主进程边界 | C01-C16 网络零请求/回执/日志测试，所有实际路径 | P0 阻塞、零历史发送 |
| G3 | 原有增强兼容、三协议/能力混载、引用保真 | A/B/D 测试与 mock body/回填断言 | 修复后重跑 |
| G4 | 功能、性能、UI、历史、安全 | 全部必需矩阵项、无新增 idle 轮询、真实 meta | P0/P1 必修或明确未验 |
| G5 | 构建、生成物/副本/版本、全量回归 | sync/build 检查、check_all 退出码、实际 fail/skip | 不 ready PR |
| G6 | 独立 Review 收敛 | finding ledger；本次改动 P0/P1=0（发现未验证不能说 0） | 有界修复，未过则 BLOCKED |
| G7 | 实机与支持范围 | 已授权隔离 Electron/host 证据、可用版本/平台范围、截图、真实回填 | 未验则 IMPLEMENTED_UNVERIFIED；不 ready |
| G8 | 文档、交付、安全扫描 | spec/README/隐私、版本限制、diff/secret 扫描、CI 状态 | 修复；不得假成功 |
| G9 | 远端写入（仅获授权） | PR URL、head SHA、base、draft/ready、CI 回读 | 无权限时 COMPLETE_LOCAL 或实际阻塞 |

以上 G0-G9 是质量验收编号，不同于 DAG 的阶段 G1/G2/G3；在 checkpoint 中分别标注 `phaseGates` / `qualityGates`。所有必需 gate 真实通过、CI 中适用 required checks 已通过，才能标 ready/COMPLETE_PR。若 CI 必须由 PR 触发，先创建 draft，所有必需门及适用检查通过后才转 ready；CI 未完成或权限不足如实报；无需等待不存在的检查，也不得把缺失 CI 当通过。安全及全量测试通过但真机不可用可以提交有明确 blocker 的 draft PR（若授权），不关闭 Issue。若当前平台不支持某宿主版本/远端路径，必须能证明产品实际 fail-closed 及 UI 不误报；支持范围不得任意缩小来绕过 Issue，明确限制与后续补验。

## 证据目录（放仓库外）

```text
runs/<run-id>/
  checkpoint.json
  decisions.md
  host-evidence.md
  architecture-and-contract.md
  test-results.md
  findings.md
  runtime-evidence.md
  screenshots/           # 仅合成会话，且实际生成时才有
  delivery-report.md
  pr-body.md
```

所有真实日志只含受限元数据，禁止上游错误正文、原始历史、token/key、真实 workspace 名及用户目录泄漏。测试 fixtures 可保存合成文本及无秘密的 mock 请求。证据记录命令、日期、版本/commit、实际结果、限制与来源；不能自行编造截图/日志。实际存在的 evidence path 才能引用。日志保留命令退出码而非只记“测试通过”。检查点可用于中断恢复，不作为伪完成凭据。

## 最终报告格式（必须输出）

1. 终态：COMPLETE_PR / COMPLETE_LOCAL / IMPLEMENTED_UNVERIFIED / BLOCKED / ALREADY_IMPLEMENTED。
2. Issue 原需求与完成范围：已实现、未实现、明确禁用的版本/场景。
3. base SHA / feature HEAD / branch / worktree；文件与模块改动；生成副本同步状态。
4. 核心决策：真实消息源、归属证明、轮次语义、预算、配置/授权、请求/回执、冷/热兼容；任何偏离本包默认值及理由。
5. 安全审查：实际目的地清单（安全地址）、双路由、拒绝未授权、历史/日志/回填负向证据；P0/P1 findings 状态。
6. 自动化：逐项测试或矩阵汇总、实际命令及 exit code、PASS/FAIL/SKIP/NOT_RUN、基线已有失败与本次新失败分开。
7. 真机：实际 host/version、加载路径验证（可脱敏）、截图/证据、mock vs 真实、平台范围、未测试项。若未部署、未重启、未连接真实宿主明示，不能说已生效。
8. PR/CI：实际 URL 与 head SHA（如已创建）、draft/ready、CI 是否已通过、未合并、Issue 未关闭、未发版；若未创建说明阻塞与本地结果。
9. 回滚：关闭上下文、撤销授权、feature revert/PR 操作，已发历史不可追回；仅使用授权操作。
10. 剩余风险、阻塞、后续可执行命令和检查点路径。没有证据的结论不写成确定事实。

## 产品验收最低条目

- 默认关，用户显式同意后才带历史；草稿模式与原功能一致。
- 最近 N 轮、有界预算、只读当前可信会话及当前分支、无历史正常，未知/裁剪反馈准确。
- 三协议/两配置模式/实际主备用路由均安全；测试区不带真实历史；无额外模型调用。
- 只改写、不执行、不发送聊天；保留语言、用户最新意图与引用结构，取消/回填防错。
- 无新增历史原文落盘/日志、无跨会话串数据；真实使用量与历史元数据一致。
- UI、性能、现有功能、构建、插件分发、自动化、独立 review 和可验证的真机验收完成或明确阻塞。
