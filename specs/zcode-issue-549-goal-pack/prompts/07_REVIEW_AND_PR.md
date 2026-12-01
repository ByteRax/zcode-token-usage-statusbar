# 07 · 独立 Review、修复收敛及安全交付

必须优先执行当前检出的 `.zcode/skills/zcode-issue-pr-resolver/SKILL.md` 与 `.zcode/rules/repo-workflow.md`、`specs/review-agent-concurrency.md`。本文件补充 Issue #549 的专项门禁；任何差异取更保守的做法。不得将本包视为自动获取持续发布权限。

## 7.1 Review 执行协议

候选提交前检查 diff、所有权、规范、生成副本、凭据/隐私/非必要变更；显式列出要暂存的文件，不 `git add -A/-u`，不得混入其他任务或真实证据。提交前 `git fetch fork`、检查最新 main 及其他 PR/在途工作；如果同功能已被合入，先验证现有实现而非重复提交。按当前用户授权在独占功能树创建本地提交，固定完整 40 位被审 SHA。无本地 commit 权限时使用固定干净树哈希与补丁报告，只能本地未合并交付。

按并发规格与 resolver 开新 reviewer；复杂功能至少覆盖以下专项（实际路数按规则，必要时合并角色，禁止超并发限制）。每轮必须是独立 reviewer，不能让原实现代理单独审自己并宣布通过。机械检查可交 review-runner，最终判断由 reviewer/主 Agent。模型负载、等待、超时按现行规则；限流/环境不可用即保留成果，不绕过。所有 review 仅针对固定 SHA，需变异测试则在独立临时 clone（不共享 .git、不带凭据）进行。

### Reviewer A：正确性与身份/业务回归

攻击同名、同目录、跨 Host/Profile、虚拟复用、多 roots、改名、恢复、删除、新建、Worktree；确认各 surface 取同一身份而不是活动任务推断；确认宿主原生行为、菜单/保存、默认/关闭/远程连接语义不破坏。报告可复现失败与文件行号。

### Reviewer B：数据、并发、IPC 与安全

检查主进程信任门、fixed path、协议能力、schema/输入上限、序列化、原子性、多进程锁、丢写、ABA、迟到回执、禁用后写、损坏/未来版本、回退；攻击 HTML/SVG/颜色、Emoji 控制符、原型污染、跨域、日志泄露和外部来源许可。确认没有真实宿主 DB schema 或项目业务写入、没有新增网络行为。验证变异用例能抓错。

### Reviewer C：UI/UE、焦点、生命周期及性能

对照真实宿主与设计 token，检查深浅、窄屏、字体/DPI、图标槽、菜单/弹层、键盘/IME/焦点、React owned 节点、原生恢复、滚动/容器替换、observer 自激、热路径、实例清理与资源。截图与真实/夹具区分。核对原生 UI 恢复是否会错误覆盖 React 后续变化。

### Reviewer D：测试有效性、文档、分发、兼容

检查测试是否真实收集、先红后绿、错误实现是否红、缺失场景、基线对照、真实 Windows/macOS 证据、Node/Python 兼容、旧主新渲染/新主旧渲染、mobile/WB 门控、VERSION、分片顺序、根产物与插件副本、分发清单、README 三语/规格、许可、未授权部署或发布。记录未验证项，不用代码字符串检查冒充实际行为。

必要时将 B/C 分拆为专项，仍遵守当前 reviewer 总数/并发上限。每个 reviewer 输出：被审 SHA；结论 `PASS / BLOCKED / FAIL`；每项缺陷 `severity(BLOCKER/MAJOR/MINOR), evidence(file:line + reproduction), impact, proposed fix, expected test`；覆盖与未验证场景；是否可合并。没有证据的建议标假设，不自动定为缺陷。

## 7.2 收敛规则

主 Agent 汇总当轮全部报告、去重、核对证据。BLOCKER/MAJOR 必须修；MINOR 修或写清接受理由，非纯文案变动随下一轮审查。修复由主 Agent 集中落地，不让多个 reviewer 同时改。每次修改后相关回归、更新生成产物/副本、明确新 SHA，必要时重新全量；新 reviewer 审新 SHA，尤其检查上一轮修复本身。无任何未解决高风险、全量相对基线无新增失败、P0 真机证据齐全，才可进入 merge gate。

默认最多 2 个完整独立 review 轮次，按当前 resolver 的更严格条件处理。单一缺陷修两次仍不过、重复振荡、关键工具缺失或超时即 BLOCKED，保留代码与缺陷证据；不无限循环，也不以无人值守为由降低质量。若用户启动时另有明确更严格审查授权，以当前仓库规则为准；不能无限延长。发生新的 main 冲突/审查对象变化时，重新验证受影响部分与最终合并树；在既定边界无法收敛则停止合并。

## 7.3 PR 前门禁（主 Agent 逐项记录）

- 目标仓库、base main、授权、维护身份、独占分支明确；没有在途重复成果或越权接管。当前 Issue 仍适合处理。
- Issue P0 验收 F01–F12、T01–T25 均 PASS；已开启的 P1 对应测试 PASS；没有把未验平台当 PASS。
- 最终代码已同步、版本号无撞号、文档/第三方声明/新文件清单齐；全量无新增失败，跳过和既有失败披露且不阻断关键链路。
- 审查对象就是拟推送的 SHA，未解决 BLOCKER/MAJOR=0；所有必需 reviewer PASS。若缺独立 review/真实报告环境/关键测试，则 PR_ONLY/MERGE_IF_GREEN 最多创建 draft（有授权、清楚列缺口）；不标 ready，不自动合并或关闭。
- 真实运行目录部署、正式 release 均默认未授权且不属于 merge 必要动作。需要 cold restart 的用户影响写入 PR/文档，不假装已重启。隔离实机验收与真实运行目录部署严格区分。

## 7.4 创建 PR（仅授权时）

使用当前仓库真实 workflow；所有 `gh pr/issue` 命令显式 `--repo ByteRax/zcode-token-usage-statusbar`，先查重复 PR、分支与权限。提交信息和 PR 标题/正文只用 `Refs #549`（不使用 Fixes/Closes/Resolves 自动关闭），避免关联其他 issue；PR 正文按 09 模板，实际测试、真实/未验、P1 deferred、许可和待重启写清。不能输出私密路径、用户项目名、截图聊天、凭据。

示例命令（必须先替换经验证的分支、文件路径，检查实际授权、当前 repo rules 和退出码）：

```bash
# 仅从本次独占 worktree 执行；分支名须是实际授权的本次分支
# git fetch fork 并确认当前 head、main、冲突与在途成果
# git push fork <branch>  # 遵守双推规则及有界凭据超时
# gh pr create --repo ByteRax/zcode-token-usage-statusbar --base main --head <branch> --title 'feat(projects): support custom project icons' --body-file <safe-pr-body-path>
```

如证据不完整，使用当前 gh 支持的 `--draft`；不创建多个重复 PR，不自行推外部贡献者分支。按 repo rules 处理 fork 双推；镜像失败不冒充 GitHub 失败或成功。GitHub 段成功但镜像凭据缺失，记录 mirror pending，不询问/打印 PAT，不改变远端配置或无限挂起。PR 创建后回读编号、URL、base、head、draft、state。LOCAL_ONLY 不得执行远端写入；PR_ONLY 在 PR 创建/更新及回读完成后结束。

## 7.5 MERGE_GATE（仅 MERGE_IF_GREEN 且明确授权）

合并前再次获取当前 main 与 PR 元数据。必须确认 PR open、非 draft、base=main、head 不是渠道分支、headRefOid 等于最后一次通过独立 review 的完整 40 位 SHA、所有适用 required checks 成功、无阻塞审批/分支保护、mergeable 与 mergeStateStatus 允许正常合并、没有未预期 closingIssuesReferences。未知/等待/失败检查不视作绿灯；用工具有界等待并记录，不设置不可控自动合并绕过终态。再次检查提交信息与 PR 标题正文自动关闭关键字（按 resolver 的净化与扫描），不要误关他人 issue。

如果 main 前进、PR head 或 base 被更改、merge 冲突，先对安全合并树做验证：按仓库规则更新分支、重新生成副本/顺延 VERSION、重跑必要全量/审查，重新取得候选 SHA；不能以旧 SHA 门禁批准新内容。权限与 CI 缺失不使用 --admin、force push、禁用保护或 direct push main。

合并方式按当前 resolver，使用 merge commit 且 `--match-head-commit` 钉住审查过的完整 SHA，base/head 复核与 merge 在同条受控命令中完成。示例（N 和 SHA 必须由实际 PR 回读及已审状态获得，先验证 N 为数字、SHA 为 40 位 hex，且远端 gate 全通过）：

```bash
# 示例，不要原样运行占位变量；必须先通过全部 gate
[ "$(gh pr view "$PR_NUMBER" --repo ByteRax/zcode-token-usage-statusbar --json baseRefName,headRefOid --jq '"\(.baseRefName) \(.headRefOid)"')" = "main $REVIEWED_SHA" ] && \
  gh pr merge "$PR_NUMBER" --repo ByteRax/zcode-token-usage-statusbar --merge --match-head-commit "$REVIEWED_SHA" --subject "Merge pull request #$PR_NUMBER" --body ""
```

不使用 --delete-branch（worktree 占用）、--squash/--rebase/--admin 绕流程。命令失败先回读真实状态，不盲目再提交或重复 merge。任何回读失败、并发变化或授权疑虑均保留 PR，终态 PR_READY 或 BLOCKED。

## 7.6 回读与 Issue 闭环

合并后回读 PR state/mergeCommit 和目标 main 实际 ref，确认主分支包含已审提交/对应合并成果及关联 Issue 状态。按当前 repo rules 在授权范围内 `git fetch fork` 并快进同步 GitCode 镜像（当前规则提示 `git push fork refs/remotes/fork/main:refs/heads/main`，须先核实真实远端、双 push URL、main tip、非强推和超时；禁止用陈旧本地 main）。记录两个远端真实结果；镜像无法同步报告未同步，不自行取令牌。

先发布一条实际、感谢贡献者的 issue 评论（09 模板，含 PR、合并 SHA、测试平台、尚未发版、遗留限制）；确认评论已落地，再关闭 #549，最后回读 state/comment。若 Issue 已被其他途径关闭，不重复关/重开，记录事实；若关键 P0 缺失、没有合并证据，不能以“完成”关闭。只处理 #549。未发版不暗示用户已经可通过更新器获取。禁止创建 tag、正式 Release、渠道分支、市场写入、真实用户运行目录部署；若将来需要发版，另行用户授权并遵循 release skill。

只清理自己创建且已安全合并的 branch/worktree，fetch 并核验祖先关系后按当前规则删除；有未提交成果或合并失败不清理。报告真实 PR/issue/mirror/部署/发布状态，不把 GitHub 合并当发布。
