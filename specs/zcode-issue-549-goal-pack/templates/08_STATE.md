# 08 · 运行状态与断点恢复模板（复制到仓库外）

本文件是模板。所有占位须在执行时填写；没有证据不能将状态改为 PASS。保存 UTF-8；日志/证据不得含真实凭据、会话内容、用户路径或完整私有配置。状态记录与代码提交分离。

## Run metadata

- runId:
- startTime / updatedTime:
- authorizationMode: LOCAL_ONLY / PR_ONLY / MERGE_IF_GREEN
- allowed operations / disallowed operations:
- target repository / actual remotes:
- issue current state / related PR:
- root worktree / own worktree / baseline worktree (本机私有):
- branch / baseSHA / current candidateSHA / last reviewedSHA:
- actual host OS, version, arch, app.asar hash, official source ref, fork ref:
- plugin loaded runtime identity/version (仅本机私有):
- tools available / unavailable:
- isolated test profile / platform availability:
- current phase / final status:

## Phase ledger

| Phase | Status | Input SHA / snapshot | Output / evidence | Blocker / next step |
|---|---|---|---|---|
| PREFLIGHT | NOT_RUN | | | |
| EVIDENCE | NOT_RUN | | | |
| SPEC_LOCK | NOT_RUN | | | |
| BASELINE | NOT_RUN | | | |
| IMPLEMENT_CORE | NOT_RUN | | | |
| CORE_TEST | NOT_RUN | | | |
| INTEGRATE_SURFACES | NOT_RUN | | | |
| P0_ACCEPT | NOT_RUN | | | |
| OPTIONAL_P1 | NOT_RUN | | | |
| FINAL_TEST | NOT_RUN | | | |
| REVIEW | NOT_RUN | | | |
| PR_GATE | NOT_RUN | | | |
| MERGE_GATE | NOT_RUN | | | |
| VERIFY_REMOTE | NOT_RUN | | | |
| REPORT | NOT_RUN | | | |

## Ownership & agent ledger

| Role | Status | Assigned paths/worktree | Input ref | Output ref | Actual tests / evidence |
|---|---|---|---|---|---|
| A01 | NOT_RUN | | | | |
| A02 | NOT_RUN | | | | |
| A03 | NOT_RUN | | | | |
| A04 | NOT_RUN | | | | |
| A05 | NOT_RUN | | | | |
| A06 | NOT_RUN | | | | |
| A07 | NOT_RUN | | | | |
| A08 | NOT_RUN | | | | |
| A09 | NOT_RUN | | | | |
| A10 | NOT_RUN | | | | |

## Decision log

| ID | Decision | Source / alternatives | Why safe / evidence | User guidance vs autonomous | Consequence |
|---|---|---|---|---|---|
| D001 | | | | | |

## Failure & retry ledger

| ID | Stage | Failure / exact command | Baseline? | Attempt count | Recovery / evidence | Status |
|---|---|---|---|---|---|---|

Stop after bounded retries; don't reset counters by renaming failure. Same defect twice unresolved → BLOCKED. Keep first and final exit codes, including flaky tests.

## Review ledger

| Round | Reviewed full SHA | Reviewer roles | Blocker | Major | Minor | Resolved / evidence | Status |
|---|---|---|---|---|---|---|---|

## Remote/cleanup ledger

- PR number / URL / head / base / draft / checks / actual readback:
- merge authorization / head gate / merge commit / verified main tip:
- mirror actual status:
- issue comment link / close state / readback:
- release: NOT_AUTHORIZED (unless separate user instruction)
- real user deployment: NOT_AUTHORIZED (unless separate user instruction)
- isolated host lifecycle/cleanup:
- own worktree/branch cleanup or retained reason:
- pending risks / next safe action:

## Resume checklist

Read this status and all package/current repo rules again; do not trust stale SHA, permissions, PR/Issue state, in-flight worktree or old tests. Verify branch ownership, `git status`, latest fork/main, candidate/ref, locks and active agents/processes. Preserve existing changes; never resume another agent's tree without explicit permission. Re-run affected gates after changes; do not repeat remote actions already confirmed; verify latest state. Resume from the first failed/missing required phase, not from a fabricated success. If ownership, safety or permission is uncertain, stop relevant writes and report.
