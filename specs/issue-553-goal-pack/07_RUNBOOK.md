# 无人值守执行 Runbook

## 1. 开工、隔离与恢复

从用户指向的仓库根执行只读预检；所有示例命令需按实际系统/路径适配，先验证目录和远程身份。当前 repo 文档约定 fork=ByteRax 活跃库、origin=xhwxt 上游只读、fork 可能双 push GitCode；不同 clone 远程名可能不同，以 URL 核实，不擅自改 remote 或推上游。

```bash
git rev-parse --show-toplevel
git remote -v
git status --short
git worktree list
git branch -a
gh issue view 553 -R ByteRax/zcode-token-usage-statusbar --comments
gh pr list -R ByteRax/zcode-token-usage-statusbar --state all --search '553'
```

没有 gh 则用已授权 GitHub 工具或只读公开 API；空结果/错误分别判断，网络失败有界重试。核实远端 main 后 `git fetch <已验证远端> main`，记录对应 SHA，按仓库规则从最新基线 `git worktree add <绝对路径> -b <唯一feature分支> <已验证remote/main或SHA>`。不能从主工作树旧 HEAD 随意开分支；分支名冲突先识别已有工作，不删除/重置。之后所有 git 用 `git -C <工作树绝对路径>` 或可验证 cwd，脚本 assert cwd。不要 `git add -A`、`git clean -fdx`、`reset --hard`、强制覆盖文件、全局 stash、改用户未提交的工作、在主工作树跑 sync。

复制 `templates/checkpoint.json` 到 run 目录，填真实字段，状态每任务更新。恢复时检查工作树/HEAD、执行中进程、已有 PR，核对记录的证据对应 SHA；必要时重做过期 gate。已经写入远端的步骤先回读，不重复创建 PR。不要清理失败 worktree 以致丢失未交付成果；成功清理只能移除确认干净且已备份/已提交的本次 worktree，不清其他分支。

## 2. 证据/宿主检查

- 先读 AGENTS、`.zcode/rules/overlay-ui.md`、`bridge-remote.md`、`quota.md`、`tests.md`、`host-engine.md`、`install-release.md`、`repo-workflow.md`、`docs.md`，以及当前 issue resolver（若存在）。搜代码只读，不遍历个人会话/记忆。公开宿主源码与真实安装包分开标注版本。
- 只读查实际 app.asar 及桥入口、hash 和结构；不得改宿主/引擎/真实安装缓存。若已注入，区分原始 hash 与当前 hash，按仓库规则分析标记，禁止改遗留模板以通过 hash 检查。静态代码、运行态观察、合成 fixture 是三种证据。
- 真机 CDP 优先按现有规范，但先确认目标 ZCode 版本、目标窗口、专用合成测试 profile/会话、网络拦截范围和实际加载路径。当前用户的开发会话不是测试素材。没有安全可操作的专用环境时只做静态/夹具，标未实测，不自动重启或修改真实运行目录。用户另行授权部署时才按仓库备份、来源身份、原子替换、热/冷模块确认流程执行。

## 3. 构建/测试（以实际仓库命令为准）

当前 AGENTS 明确无根 package.json、统一 npm lint/build；不要虚构命令。先读取 `scripts/check_all.py --help`（或源文件），确认选项。基线测试和定向测试使用现有 fixtures；Node 运行时、Python 解释器根据平台选择，Windows 参考 tests.md 的 `ELECTRON_RUN_AS_NODE=1`、PowerShell glob 和 UTF-8 规则。禁使用真实网络或生产环境依赖；任何替身需隔离配置、HOME/DB、环境、凭据和 host asar，不能仅假设 `ZCODE_USAGE_DB` 可隔离全部根实现。

示例（从独立工作树，确认脚本仍支持这些参数）：

```bash
python3 -B scripts/check_all.py --list
python3 -B scripts/check_all.py --guard -- node --test tests/model-puller-enhance.test.cjs
python3 -B scripts/check_all.py --guard -- node --test tests/overlay-prompt-enhance.test.cjs
python3 -B scripts/check_all.py --guard -- node --test tests/inject-enhance-history.test.cjs
python3 -B -m unittest tests/test_renderer_bridge.py
```

需运行依赖生成产物的测试时，先由主 Agent 在专用 worktree 同步生成再测（或按当前测试提取 helper 使用分片）；不要把漂移造成的假红当产品 Bug。完成源改动及必要版本台账后：

```bash
python3 sync_plugin.py
python3 sync_plugin.py --check
python3 scripts/build_overlay.py --check
python3 scripts/build_puller.py --check
node --check overlay.js
node --check inject-main.cjs
node --check model-puller.cjs
python3 -B scripts/check_all.py
```

`check_all.py` 当前为全量入口，负责语法、一致性、Node/Python 回归及进程树内存看门狗（macOS/Linux，默认 2048 MB；以当前脚本为准）。只允许主 Agent 启动一个全量实例；单测疑似失控必须用 `--guard` 和合适时限。不要仅杀 node runner 留下子进程；守卫不支持平台时需可控进程树隔离/清理，不具备则 BLOCKED。记录 exit code、失败/skip 的真实原因；没有回归测试行为证据的 `--check` 不算 PASS。修复后重跑定向，最终一次全量。外部 CI 若未完成最多等待策略中规定的时限，报告未完成，不无限轮询。不要以 shell pipeline 吞关键退出码。

分片源 → 根生成物 → plugins 副本由同一集成者在当前 feature worktree 完成；禁止手改生成文件、带入其他会话差异，普通功能不改移动脚本发版版本或 `dist`、不创建 Release。桥若变化，按代际、旧模板原字节、manifest 检查。用 `git diff --check`、`git diff --stat`、`git diff` 与明确文件清单审查；核对没有 config.json、日志、真实历史、Key、诊断、测试截图敏感内容、外部 run 包或临时产物入暂存区。

## 4. 安全端到端测试准备

1. 创建临时 profile / 测试运行目录 / 合成数据，使用 `10_SYNTHETIC_FIXTURES.json` 转成真实已证实 host schema。使用保留的 example.invalid 名称作为 fixture 元数据；真正网络仅本地临时 mock 服务，禁止向该域发请求。
2. 以本地 mock 捕获请求体/次数，返回合成的 Chat/Responses/Anthropic SSE 结果，覆盖 401/path、429/5xx、错误 echo、超时、取消、重定向。测试凭据使用固定 dummy 值；不从真实配置读取。mock 只绑定 loopback/隔离测试网络，不暴露真实会话。
3. 两 pane 使用唯一合成 canary，测试当前草稿和历史互不混入。断言实际 body 而不是仅 UI：历史 role allowlist、字节预算、授权路由、无其他 canary；断言仅指定 composer 写回、非选中 pane 不变、没有发送聊天。
4. 真实宿主可用时观察 Electron 的实际 UI/请求/写回/console，在安全专用环境做操作。录入 host 版本、实际文件 hash/加载证据、pane 身份证据（脱敏）、截图路径、请求计数、实际响应 meta。fixture 视觉不等于真机。

## 5. 交付、PR 与远端安全

执行前重新 fetch 核对最新 main、开放及刚合并的关联 PR，避免重复实现；如果目标分支已被相同更完善变更吸收，核实后去重、报告 ALREADY_IMPLEMENTED 或只补缺。不要抢跑合并。出现冲突按逐文件三方确认，只处理本次改动，不用整个 `--theirs`/`checkout --` 覆盖他人。rebase 后重跑相应 gate。

在本次明确授权范围内，显式列出 staged paths，检查 `git diff --cached`、确认 base/HEAD、提交只含本次变更。建议 commit message `feat: support context-aware prompt enhancement (Refs #553)`。若 fork 有 GitCode 双 push，核对远端拓扑；对本次功能分支明确选择 GitHub 目标，避免因默认双推意外向镜像写入，遵循当前仓库规则。使用非交互凭据模式及有界超时，不能获取真实 PAT 或写入带 token 的 URL。写操作超时先回读远端，不盲重试；禁止 force push。

以 `templates/PR_BODY.md` 建本次 PR，base main、head 仅本次 feature 分支、title `feat: support context-aware prompt enhancement (#553)`，正文 `Refs #553`。如安全/自动化均通过但真实宿主未验，默认仅允许明确标记 draft PR；P0 未解决、测试失败、授权不足则本地交付不发布。已有本次 PR 更新需确认作者/分支/范围；不得编辑其他人的 PR。若 required CI 只能在 PR 创建后触发，先建 draft，所有必需门及适用 CI 检查均通过后再标 ready；超时则保持 draft 并明确 CI 未验。使用 gh/API 回读验证 PR URL、head SHA、base、draft 状态及 CI 结果。无需发 Issue 评论、关闭 Issue、合并、tag、Release、GitCode 镜像 main 推送。若宿主环境或网络阻塞，交付检查点、commit/patch、实际测试、待执行命令，而不是声称成功。

## 6. 回滚与退出

代码回滚优先撤销本次 feature commit/PR，不碰 main 或用户本地热修；未合并时保留本次分支供审查，不删除其他分支。产品层用户关闭上下文即恢复原草稿增强路径，撤销授权阻止未来历史请求，已发出的请求数据不能追回。未经授权不修改生产配置或安装包。保存最终状态与未验证项，确认本次创建的 mock、测试进程、临时 profile 资源已安全停止/清理（保留必要合成证据）。
