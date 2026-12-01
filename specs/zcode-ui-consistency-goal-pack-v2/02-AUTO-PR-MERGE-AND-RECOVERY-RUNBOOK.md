# 安全串联、PR/合并与恢复 Runbook（唯一执行流程）

## 1. 启动与远程核验

只读先执行 `git rev-parse --show-toplevel`、`git status --porcelain=v1`、`git remote -v`、`git worktree list --porcelain`、`git branch -a`、`gh auth status`。读取当前 repo-workflow。根据实际 fetch/push URL 解析维护者仓库 **ByteRax/zcode-token-usage-statusbar**（包括双 push URL），当前规则是 `fork` 维护者 / `origin` 只读上游 / `gitcode` 镜像。若本地命名不同，只有身份完全核验后才能使用对应 remote；不擅改 remote，不向上游推送。后续以 `fork` 为示例，经验证才用；所有 gh 仓库操作显式 `--repo ByteRax/zcode-token-usage-statusbar`。先核实当前用户授权、分支保护、可用 merge 方法及镜像凭据是否就绪；不能提权或记录 token。用户没有启动授权时仅审计，不远端写入。

保护主工作区：不 checkout/reset/clean/stash 用户主树，不 `git add -A/-u`。用户本地执行包保留；其他未跟踪/已修改文件也保留，绝不批量忽略或自动删除。用独立 worktree（按仓库约定 `.worktrees/<unique>`，绝对路径）执行每期。任何已有分支/worktree 名冲突先检查归属和阶段证据，未知则新建唯一名；禁止 `git checkout -B`、`git reset --hard`、`git worktree remove --force`。不要把本包复制入提交树。

## 2. 外部检查点（可恢复而非猜测）

主控创建仓库外、仅本任务拥有的证据目录，权限受限；记录 `run.json`、`phase-N.json`、`inventory.json`、测试日志与脱敏截图索引。路径不硬编码 `/tmp`，用系统临时/用户工作目录安全创建，状态写入用原子替换。把运行目录告诉用户；Agent 上下文压缩后必须继续使用同一 run ID。建议字段：

```json
{"repo":"ByteRax/zcode-token-usage-statusbar","run_id":"<unique>","phase":1,"status":"BASELINED","base_sha":"<full sha>","worktree":"<absolute>","branch":"ui/phase1-tokens-icons-ratchet-<run>","head_sha":null,"pr_number":null,"pr_url":null,"merge_sha":null,"evidence_manifest":null,"repair_attempts":0,"mirror_state":"pending"}
```

状态：`DISCOVERED → BASELINED → IMPLEMENTING → INTEGRATED → LOCAL_VERIFIED → LIVE_VERIFIED → PR_DRAFT/PR_OPEN → REMOTE_VERIFIED → MERGED → MIRROR_VERIFIED → DONE`。另有 `BLOCKED`、`PARTIAL`、`SUPERSEDED`（须逐项证明主线等价吸收）。每一状态必须有 SHA、时间、命令退出码、报告路径和前置证据；重新启动不能仅凭本地 JSON 判定完成：回读目标 PR 的 repo/base/head/state/merge commit、fetch main 后验证 merge SHA 是祖先，检查期次交付和门禁。精确按 PR 号/分支/任务标记检索（分页、不限制最近十条）；不把旧 PR、同名分支或 squash 的原 commit SHA 误判为合并。无 checkpoint 先寻找任务标记并人工式比对证据，不重复已合入工作，不删除残留未知分支。

## 3. 单期工作流（示意命令须按平台及现行规则适配）

1. `git fetch fork`，取得并记录 `git rev-parse refs/remotes/fork/main` 完整 SHA；核对远端 PR 与在途同类实现，空查询结果重试确认，任何查询错误阻断结论。不抢跑他人 PR。使用 `git worktree add -b <unique-branch> <absolute-worktree> <base-sha>`（已存在自己的工作树则验证/恢复）。所有命令显式 `git -C <absolute-worktree> ...`，Python/Node 命令先验证 cwd 是期次 worktree。不要依赖跨 shell 的 cwd。
2. 写入期次 spec，按 DAG 调度；集成前审查 diff 归属；主控独占版本台账和生成文件。先在冻结的树中跑对应定向单测、语法检查。主控根据 AGENTS 现行 §6 与 `check_all.py --list` 使用支持的解释器（Windows Python/Node 按仓库规则），按顺序同步及验证：

```bash
python3 -B sync_plugin.py
python3 -B scripts/sync_workbuddy_plugin.py
python3 -B scripts/build_overlay.py --check
python3 -B sync_plugin.py --check
python3 -B scripts/sync_workbuddy_plugin.py --check
python3 -B scripts/check_all.py
```

Phase 1 起加 `python3 -B scripts/check_ui_consistency.py`（以实现的 CLI 为准）；使用现有 manifest 验证与相关打包测试，移动两变体在临时输出目录按现有构建 CLI 验证。命令逐条检查退出码，日志保留，不用管道吞错误或 `|| true`；`--quick` 仅迭代，不代替最终全量。基线既有红先在干净同 SHA 复现分类；不隐藏/修改断言；关键失败未解决禁止合并。
3. 依 03 的每期验收矩阵验证真实 Electron/目标宿主。优先现有 CDP、实机探针与安全部署规则；核对实际加载路径、当前 generation、目标 commit/hash；用户活跃会话只做允许的只读/安全测试，破坏性操作用隔离夹具。实际无法访问关键 UI 时标记 BLOCKED；仅非关键、非本期影响范围可按明确理由列未覆盖，绝不冒充通过。
4. 仅显式 add 期次允许的 spec/源码/测试/生成副本/门禁文件；审查 `git diff --cached --stat`、完整 diff、未跟踪/未暂存状态，确认没有用户提示词包、私密截图、真实数据、密钥、移动产物或不相关变更。按实际 commit 递增版本；提交后测试/截图证据绑定**最终提交 SHA 与工作树干净状态**。若生成物、修复或版本变化，重跑受影响和最终门禁；不拿旧 HEAD 的证据做绿灯。
5. 提交、推送、建 PR 前再次 fetch fork、检查目标 main 和 open/近期 merged PR，查同类重复与冲突。若 main 前进，先评估影响；需要更新基线时依现行规则安全 rebase/重放，不 force push（镜像禁止强推），已发布分支无法快进时改用受控新分支/PR 并说明替代关系，不关闭他人 PR。重复内容可丢弃自己的重放，但证明语义等价。更新后重走验证。只在授权范围内推送本任务功能分支，检查双 push 输出并回读远端 head；明确 GitHub 与 GitCode 各自结果，挂起时限时非交互，不泄露凭据。
6. 创建/恢复 PR，建议先 draft，正文含固定任务标记、期次、base/head SHA、改动范围、测试结果及跳过项、静态债务/体积/性能、脱敏截图、风险与回退方案。以当前 `gh` 帮助核验 CLI 参数，精确 PR 号，不依赖当前 cwd 自动猜仓库：

```bash
gh pr create --repo ByteRax/zcode-token-usage-statusbar --base main --head <branch> --draft --title <title> --body-file <owned-evidence-file>
gh pr view <number> --repo ByteRax/zcode-token-usage-statusbar --json number,state,isDraft,baseRefName,headRefName,headRefOid,mergeStateStatus,mergeable,statusCheckRollup,reviewDecision,mergeCommit,url
gh pr checks <number> --repo ByteRax/zcode-token-usage-statusbar --watch
```

以上是参考命令，不保证当前 gh 版本所有字段可用；不支持字段使用可信 API/等价查询，仍 fail closed。PR 不能重复创建；查证同标记已有 PR 再恢复。推送后等检查到达并绑定 head SHA，draft 未触发 CI 时先按仓库规则 ready，再等 CI；不把无检查、pending/skipped（必需项）、cancelled、stale、API 异常当绿。先核对当前仓库实际必需检查/工作流触发规则、分支保护与 review/merge queue；对没有任何 CI 的仓库，只允许报告缺失并阻断自动合并，除非用户明确提供适用的替代政策；本包无绕过权限。
7. 合并前主控与独立 reviewer 重新核对：本地最终 SHA = PR head = 检查提交；base 正确且当前 main 变化已处理；所有必需检查明确成功、审核与保护条件满足、非 draft、无未解决阻塞和竞争 PR、必要真机证据齐全、AUTO_MERGE=true。用支持的 `gh pr merge <number> --repo ... --squash --match-head-commit <verified-sha>` 或等价原子 SHA 校验；若当前工具不支持 SHA 校验或队列要求不同，报告并停止或采用仓库规定的安全队列（仍核验实际合并对象），不使用 admin/force/直接推 main 代替。`--delete-branch` 不作为必选，先确认结果及分支所有权。
8. `gh pr view` / 可信 API 回读 state=MERGED、merge SHA；fetch 维护者 main，验证 merge SHA 在当前 main 历史。检查实质交付未被并行覆盖；按 repo-workflow 同步 GitCode：取刚 fetch 的维护者 main tip，再以规则规定的完整 ref 推 fork 双远程，例如 `git push fork refs/remotes/fork/main:refs/heads/main`（仅当已确认该命令等于同步该已合入 tip、当前授权覆盖镜像且规则适用；不是绕过 PR 的源码提交）。镜像远端 SHA 回读验证；镜像失败不抹掉已合并事实，分为 MERGED / MIRROR_BLOCKED，按当前规则重试，未达成下一期要求则停。禁止强推或改变镜像保护。
9. 清理仅属于本任务、已合入、无未提交内容的 worktree/分支；squash 原 head 不一定是 main 祖先，必须依据 PR merged 证据和 diff 归属判定，遵守仓库清理规则；不执行 `git branch -f main` 或切换用户主工作区。如用户主树干净且规则允许更新本地 main，用安全 ff-only；失败保留并报告，不为下一期强制同步本地 main。下一期直接从新 fetch 的维护者 main SHA 建独立 worktree。PR/分支删除须回读，不删除不明对象。

## 4. 自愈、失败与回退

- 两轮**真实代码根因修复**上限，记录 attempt、根因、diff、重测 SHA；网络/凭据/CI 查询故障有限重试（建议两次，遵循当前规则），不计为测试绿、不无限等。每条超时/退出码保存。需要用户权限、关键宿主、真实数据口径、重大架构决策或不可安全解决冲突时立即 BLOCKED，不盲修。
- 如果已创建本任务 PR 且尚未合并，安全转回 draft（确认 gh 支持 `gh pr ready <number> --undo --repo ...`）；若无 PR 就保留本地 worktree/patch，不能为转 draft 创建误导性 PR。报告准确状态与复现命令。已合并不可能转 draft。
- 合并后发现回归：停止下一期，确认影响范围、备份证据；若授权范围允许且需要修复，用新的独立修复/Revert PR，基于最新维护者 main，不重写历史或回滚他人改动；同样门禁。主控不得直接执行 reset/force push、卸载、修改数据或重装宿主。已部署本地热文件按现行规则仅恢复本任务拥有且可证明安全的字节，若运行目录被他人推进则停止。镜像同步有单独状态。
- 每一期 PR body/报告列明已通过、失败、skip、未运行、N/A 与待验证，不得把测试/截图缺失作为通过。最终 4 期全部合入且必需门禁/镜像对账满足才 DONE；其他状态必须 PARTIAL/BLOCKED，报告剩余项。
