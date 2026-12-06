---
name: zcode-github-release
description: "仅为当前 zcode-token-usage-statusbar 项目发版：检查、打包、校验、发布 GitHub Release，再更新 plugin-releases／GitCode 渠道清单并合并源码 PR；也可补改已发布 Release 的说明。用户说「发版」「发布新版本」「创建 GitHub Release」「发布预演」「更新渠道清单」「补合并发布 PR」「改 Release 说明」时使用；调用即按默认全链发版，另有说明的（仅预演、仅发 Release、指定版本号）以其为准。"
---

# 当前项目的 GitHub 正式 Release
## 确认项目、仓库与授权
- 本技能仅供所在仓库使用：只在验证过的项目根执行发布，其它项目与已安装插件缓存一律不发布。
- 涉及 Git 的发布任务，先执行 [repo-workflow.md](../../../docs/rules/repo-workflow.md#git-任务开始前同步) 的同步与冲突处理流程，确认基线后再继续。
- 项目根=技能目录向上三级，须等于 git rev-parse --show-toplevel 且含 marketplace.json、sync_plugin.py、release_tool.py、release_unpack.py、plugins/zcode-token-usage-statusbar/。
- 发布前读 [install-release.md](../../../docs/rules/install-release.md) §6（更新器与渠道）、§7（打包与发布）和 [开发与发布](../../../docs/maintaining.md#发布插件)。
- 发布包与渠道清单的合同（repository、sha256 的信任边界、引导合同变化要另行设计迁移）见 [正式发布包合同](references/release-contract.md)。
- 发布前检查 git status、当前分支与 git remote -v，保留未提交及其它会话改动。
- 用 gh repo view OWNER/REPO --json viewerPermission,defaultBranchRef 核验权限与默认分支；目标只读则报告阻塞。
- 版本号默认取最新正式（非预发布、非 screenshots-*）tag 的补丁号加一；用户点名版本或更高位时以其为准。
- 只改版本相关文件，不顺手修其它代码。

## 授权梯度与执行顺序
- 调用本技能即视为对默认全链发版的明确授权，不再就版本号、授权范围、GitCode 镜像、渠道清单逐项询问；用户调用时另有说明的以其为准。**默认全链 = B + D（含 GitCode Release 镜像）+ E + F**：B 提交/tag/推送、D 发布、E 渠道清单、F 源码 PR 合并与 GitCode 镜像 base 同步，默认已授权，由主 agent 串行执行。
- 用户调用时的说明按其缩小或替换对应一步：「仅发 Release」= B + D（含 GitCode 镜像，除非说明不同步）。执行顺序在渠道清单（E）之后收尾于源码 PR：创建并合并源码 PR → 验收合并结果，再同步 GitCode 镜像 base。
- 排除了 E 就不做渠道推送；收尾报告第一行写「渠道清单未更新，注册用户暂收不到本版」并给出补推路径（见[发布后收尾·补推](references/post-release.md#补推release-已发渠道清单未更新)），不得只记待办。
- 创建或修改技能本身不是发布授权，只有用户调用它才是。
- 用户只要求预演而 tag 未就绪：停在 A，报告预期阻塞项与 B 将执行的动作清单，不要为跑通预演自行打 tag 或推送凑通。
- 完整正式发版默认包含发布后源码 PR 的创建与合并，默认全链之下不在发布成功后再次询问这项收尾；仅预演、仅 Release、仅修改说明或用户明确禁止合并时不执行，也不延伸到上游仓库。
- 未经用户针对**该具体动作**的明确授权，禁止 force push、移动或删除已推送的 tag、覆盖或删除已有 Release；默认全链不蕴含这些。渠道分支更严：用户对「强推」的授权也不能豁免（见下节）。
- 阶段 A 动作：改版本号（不提交）、同步/语法/测试检查、build、verify、升级链验证、起草说明；只写独立 worktree 与临时目录。
- 新发布固定顺序：确认目标→worktree 核对日志消费者→随包日志→检查打包与说明→B 推送→C 预演→D 发布→验收→E 渠道→F PR 合并与镜像；仅修订说明走修订路径。
- 源码 PR 合并目标=同一发布仓库的默认分支（gh repo view defaultBranchRef 核实），仅含已审查的本次发布提交。

## 渠道分支不变量（硬约束）
维护者本机通常走本地源码市场、不经渠道，渠道坏了维护者自己看不到——对渠道的验收必须站在用户的位置做。本节三条对任何会话、任何流程都成立（发版、补推、调整分支形态、与发版无关的改动都包括在内）；本技能其它段落与 `references/` 跟它们冲突时，以本节为准。

1. **只进不退**：用户对「强推」的授权也不能豁免本条。服务端分支保护的解除只能由用户明确授权，不得自行关闭。
2. **验收从用户的位置做（消费者验收）**：任何对渠道分支的推送之后必须做消费者验收，清单内容一致不算数：① 两台主机 tip 相同；② 推送前记下的旧 tip 是新 tip 的祖先；③ 临时克隆停在旧 tip 上 `pull --ff-only` 能前进，且清单版本等于目标版本。三项有一项没做或不过，不得写「渠道可更新」「用户会自动看到」。
3. **改「渠道怎么交付」先取证**：凡改动渠道分支的树形态、提交工具、分支布局，或要在规格、规则、本技能里写「宿主如何消费渠道」的说法，动手前必须拿到宿主消费机制的实证（宿主源码或真实市场克隆的 reflog、日志），并先通过消费者验收再推送；没有实证的机制描述不得写进任何文档。
- 渠道分支是市场用户拿到新版本的唯一入口；宿主用 git 克隆物化市场并按 pull --ff-only 跟进。
- GitHub 上两个渠道分支禁强推、禁删除且管理员不豁免；GitCode 镜像整仓禁止强制推送。

## 多 Subagent 派发策略（严守阶段授权边界）
- 一切写操作与状态跃迁由主 agent 唯一串行控制（铁律）。
- 红线：创建/删除 `.worktrees/` 目录、修改发布 worktree 内的文件、`git commit`、`git tag`、`git push`、`release_tool.py publish`（含 `--publish`）、`gh release edit/delete`、`gh pr create/merge` 等一切改变本地发布状态或写远端的命令，严禁交给 subagent 执行，必须由主 agent 亲自串行执行。
- 只读核查派发节奏按 `python3 -B scripts/model_load.py` 的判据：默认模型 subagent 一次只跑一路，结论为可同轮并发才同轮并发。
- 纯执行活交给 review-runner：固定 GLM-5.3-FlashX、至多 2 路、只执行不裁决、结果复核后才采信。
- 每路写死工具调用上限（判断类审查员 12 次；批跑变异交 review-runner，每批不超过 20 条），到上限立刻出报告；阻塞等报告（单次不超过 600000 毫秒），不用 sleep 轮询；完成通知触发的新一轮只做汇总、修复、收尾。
- 阶段 A 在主 agent 改完三处 manifest 版本并完成 build/verify 后，派发 3–4 路只读 subagent，分工见 [发布前检查·阶段 A 只读核查分工](references/pre-publish-checks.md#阶段-a-只读核查分工)。
- D/E 后派只读验收 subagent：GitHub 回读+下载资产重跑升级链、GitCode 镜像一致性、远端清单与本地清单字节/SHA256 比对；纯执行交 review-runner。

## 隔离：在干净 worktree 里发版
主工作区常有并行会话的未提交改动，在那里通不过 preflight、build/测试还会假失败——发布一律在独立的干净 worktree 里做：

```bash
git fetch fork
git worktree add -b release/vX.Y.Z .worktrees/release-vX.Y.Z fork/main     # 常规：需要新建版本提交
git worktree add --detach .worktrees/release-vX.Y.Z <目标提交>              # 仅当目标提交已在默认分支上且已含正确版本号
```
- 新脚本版本必须高于上一正式 Release 的脚本版本（其资产值=上一 tag 的 src/mobile/00-meta.js）。
- 分离路径仅用于默认分支目标提交已满足版本要求；无本地分支、推送只推 tag、源码 PR 阶段验收后跳过。
- 遇 `line endings differ from HEAD`：不执行维护文档旧段里的 `git rm --cached -r -q . && git reset --hard`（破坏性命令，明令禁止），换全新 worktree 重做。

## 检查与打包（阶段 A，可派发多 Subagent）
```bash
python3 -B release_tool.py build --root /abs/.worktrees/release-vX.Y.Z --repo OWNER/REPO --out /new/artifact-directory
python3 -B release_tool.py verify --zip /new/artifact-directory/zcode-token-usage-statusbar-vX.Y.Z.zip --manifest /new/artifact-directory/release-manifest.json --repo OWNER/REPO
```
- 打包前验渠道现状：fetch fork/gitcode 两分支后，两端 tip 相同、tip 有父提交、清单版本等于最新正式 Release 版本。
- 渠道对不上=上次发版后被弄坏或未更新：先按渠道不变量修复并做消费者验收再发版，不把新版本叠在坏渠道上。
- build 前读 update-log-delivery.md 核对日志消费者与来源合同；支持随包日志先完成内容/版本关联/副本同步；外置正文可后定稿但不能 build 后补包内文件。
- 升级链闸门：用历史 tag 的 release_unpack.py 校验新 ZIP，任何一版拒绝或取不到都不得发布。
- 发现台账乱序由主 agent 在 src/overlay/06-instance-dom-and-styles.js 按时间线重排，跑 sync_plugin.py 重新生成后重新 build/verify。
- 全量测试出现环境基线外的新失败先修复，修不了报阻塞不能继续发布；subagent 运行不得往发布 worktree 写任何字节。
- 环境基线红判定协议：在目标提交干净检出（不含版本改动）复跑同一测试文件，失败集逐例相同才算基线红；依赖本机客户端的用例（如 test_renderer_bridge 读真实 app.asar）会随客户端漂移。
- 收尾报告逐例点名基线红（用例名/文件/原因）；基线外新失败或对照没做成=发布阻塞。

## 生成更新说明
- 未实现的功能不得写成已发布功能；未发布的渠道、未安装的客户端、仅夹具验证的平台必须如实区分。
- 更新说明由主 agent 起草、自检并定稿，直接用于预演与发布，不向用户征询「要不要改」；用户在调用时给了具体修改意见的，按意见修订并重新预演；发布之后要求补充或修订的，走「修订已发布说明」。
- 先做 update-log-delivery 的消费者能力检查与来源映射；未实现日志 UI 时只准备 Release 正文。
- 日志必须对应准确仓库、渠道和版本/提交，不用 latest 或同版本号猜测对应关系。
- 说明样式：只保留「新功能」「修复与改进」、空节省略、每条一句白话、句末不加句号、不加粗前置标签；重启/迁移并入相关条目；不附安装说明/验证/提交范围。
- 用 Write 保存为新的 UTF-8 release-notes.md，放独立资产目录或临时目录，不混入 ZIP、不修改用户现有文件。

## 提交与 tag（阶段 B，默认已授权）
1. 提交本次发布需要的**全部**改动，仅暂存这些文件，不使用 `git add .`：三个 manifest 与 `src/mobile/00-meta.js`（两份油猴脚本的构建产物不入库；预演落在资产目录或仓库 `dist/` 的 `.user.js` 已被 Git 忽略，不要暂存）；若阶段 A 重排了 `VERSION` 台账，还有 `src/overlay/06-instance-dom-and-styles.js`、根 `overlay.js`、插件副本和断言该代际号的测试（这类改动先向用户确认）。提交信息沿用 `release: vX.Y.Z`；默认分支上需提交时先创建分支（常规路径已在 `release/vX.Y.Z`）。
2. **推 tag 之前的闸门**。已推送的 tag 不能移动，而 preflight 的多数检查要等 tag 推送后才第一次运行，所以先在本地跑出来（工作树干净、临时目录构建并校验油猴脚本、重新 build 比对 ZIP、确认远端无同名 tag 与 Release、打本地 tag、跑 `--dry-run`）；逐步命令、预期结果与失败处置见 [发布失败与回退·推 tag 之前的闸门](references/publish-failures.md#推-tag-之前的闸门)。预期 `--dry-run` 恰在查远端 tag 处失败（`Not Found (HTTP 404)`）；放弃发布时 `git tag -d vX.Y.Z` 删本地 tag（仅限远端没有它）。
3. 推送（默认已授权）：常规路径 `git push fork release/vX.Y.Z vX.Y.Z`，分离路径只推 `git push fork vX.Y.Z`。工具不会创建或推送 tag，缺 tag 时 preflight 直接失败，不让 GitHub 从默认分支默默创建。`fork` 的双 push URL 会同时推到 GitCode 镜像，GitCode 段失败如实报告、不阻断 GitHub 侧；本次要镜像 GitCode Release 时，tag 必须已经到达镜像（见阶段 D 的「GitCode tag 闸门」）。
4. 推送后才发现要改提交：见 [发布失败与回退](references/publish-failures.md#tag-或提交需要变更)。

## 预演与正式发布（阶段 C、D）
- 默认镜像 GitCode：预演与正式发布都带 `--gitcode-repo tanranran/zcode-token-usage-statusbar`，用户调用时明确说不同步才去掉。
- 推送 tag 之后、进入 D 之前，对已推送的 tag 执行完整预演：闸门里那条 `publish … --dry-run`（见 [发布失败与回退·推 tag 之前的闸门](references/publish-failures.md#推-tag-之前的闸门)）再加同一个 `--gitcode-repo`（预演不检查令牌、不写远端，但会把 GitCode 步骤算进计划）。这次应当完整通过（退出码 0），核对计划里的 `notesFile`、`--notes-file` 与 GitCode 步骤；说明修改后必须重新预演。用户只要预览时，报告写明「未含正式发布」；源码未提交或 tag 未就绪时报告阻塞，不把 build 成功称为已发布。
- 执行 D 之前只核对一项——令牌。`GITCODE_TOKEN` 未设置时（`test -n "$GITCODE_TOKEN" && echo 已设置`，不要回显令牌）用 `git credential fill`（`protocol=https`、`host=gitcode.com`）取钥匙串里 gitcode 的 git 凭据，做法见[发布后收尾·GitCode 渠道](references/post-release.md#gitcode-渠道)；令牌只经环境变量传给发布命令，不落盘、不进日志。取不到就停下报告，不要去掉 `--gitcode-repo` 悄悄只发 GitHub。
- **GitCode tag 闸门**（仅本次带 `--gitcode-repo` 时）：工具创建 GitCode Release 的请求不带 `target_commitish`，镜像缺 tag 时可能自动建出指向默认分支的 tag，按最坏情况处理，执行 D 之前先核对镜像上该 tag 指向的提交等于本地 `vX.Y.Z^{commit}`。remote 不符、无法核对、镜像缺 tag 或指向别处，都不执行 D、不补推、不移动 tag，按 [发布失败与回退·GitCode tag 闸门](references/publish-failures.md#gitcode-tag-闸门) 处置。
- 预演通过后执行正式发布（默认全链已授权）：同一条 `publish` 命令去掉 `--dry-run`，换成 `--publish --confirm OWNER/REPO/vX.Y.Z`，带同一个 `--gitcode-repo`（说明不同步 GitCode 的去掉）。工具读取说明快照、现建两份油猴脚本、建 draft 并上传四份资产（ZIP、`release-manifest.json`、`zusage-mobile.user.js`、`zusage-mobile.debug.user.js`）、逐一下载核验字节后转正式，并核验正文与状态。
- 发布后用 `gh release view vX.Y.Z --repo OWNER/REPO --json url,body,isDraft,isPrerelease,tagName,assets` 确认正式状态与四个资产；`body` 与说明比较只允许 CRLF 与末尾空白差异，报告真实 URL。正文缺失或不一致不是验收成功。GitCode 镜像完成后，按 [更新日志交付](references/update-log-delivery.md) 的发布前与发布后核对单独回读同 tag 的正文与提交；镜像资产验收不能代替正文验收。
- 失败保留现场，不盲删重建、不自行转正：draft 残留、已公开但核验不符等情形的处置见 [发布失败与回退](references/publish-failures.md)。
- 用户要求替换已发布版本时，按 [发布失败与回退](references/publish-failures.md#要求替换已发布版本) 存快照后停止，逐步取得授权。

## 修订已发布说明
用户明确要求补充或修订指定 Release 的说明，即授权编辑该正文，不代表允许修改版本、tag、资产、渠道或其它 Release。流程（快照 → 按已发布 tag 的提交撰写 → `gh release edit --notes-file` → 回读比较）见 [更新说明规范](references/release-notes.md#修订已发布说明)；不要调用 `release_tool.py publish`，不要删除、重建或重传资产。另按 [更新日志交付](references/update-log-delivery.md) 的修订与最终报告一节检查镜像、包内快照和缓存差异；只同步已授权的正文目的地，修订 GitHub 正文不默认获得 GitCode 写权限。

## 发布更新渠道清单（阶段 E）
- 正式 Release 验收通过后（默认全链已含本阶段，用户排除 E 的才跳过；预演只展示动作），把生成清单作为 `marketplace.json` 发布到同一仓库的 `plugin-releases`，GitCode 版清单发布到 `plugin-releases-gitcode`。本阶段全程受[渠道分支不变量](#渠道分支不变量硬约束)约束，两个分支各走一遍固定顺序：
  1. **记录旧 tip**：`git fetch fork <分支>` 与 `git fetch gitcode <分支>`，记下两台主机的 tip（消费者验收里的 `OLD`）。两端不同就先停下查清原因，不推。
  2. **核对清单**：只更新本插件、版本递增、清单里的 sha256 等于 Release 资产的 digest、URL 指向本次 Release。
  3. **生成提交**：`release_tool.py channel-commit --parent fork/<分支>`（或从远端 tip 派生独立 worktree 后提交），不从源码树提交；只在项目根操作，不切换或清理脏开发工作区。
  4. **普通推送**（不加任何 force）；被拒就回到第 1 步重读远端，不盲目重试。渠道分支按设计直接推送，不开 PR。
  5. **消费者验收**（不变量第 2 条三项全做）：克隆地址用该渠道用户实际使用的地址——GitHub 渠道用 GitHub 仓库地址，GitCode 渠道用 GitCode 仓库地址。
- 完整命令见 [发布后收尾](references/post-release.md)。渠道没通过消费者验收时不能声称远端更新可用，也不得在 issue 回复里写「会自动看到」。
- 新用户注册 `OWNER/REPO#plugin-releases`；已有注册不会自动切换，不修改用户市场注册。渠道分支只放 `marketplace.json` 与 `LICENSE`（刷新时下载最少）；分支里的 `marketplace.json` 是生成的清单（`marketplace-release.json`），不覆盖源码仓库的 `marketplace.json`；调整树形态同样是以远端 tip 为父的普通提交，见[渠道分支精简](references/post-release.md#渠道分支精简)。

## 发布后合并源码 PR
- 阶段 F。正式 Release 正文与资产验收通过后，必须完成本次源码 PR 的创建与合并并验收合并结果，不能把「Release 已发布、源码仅在发布分支」当作完整发版完成。渠道分支（整仓快照，但每次提交只改 `marketplace.json`）不作为源码 PR 的 head 或 base；补合并已发布版本时不重新打包或移动 tag。
- 查找本次 PR：`gh pr list --repo OWNER/REPO --state all --head HEAD_BRANCH --base BASE_BRANCH`；已有 open PR 则复用，已合并则验收后跳过，关闭未合并或不明确对应关系时先核对原因，不创建重复 PR。没有 PR 时用 `gh pr create --repo OWNER/REPO --head HEAD_BRANCH --base BASE_BRANCH --title ... --body-file ...` 创建，正文包含版本、Release 链接、修复范围和实际验证结果。
- 合并前读取 PR 的 `headRefOid`、`baseRefName`、`files`、`mergeable` 和 `statusCheckRollup`，核对 head 包含已验收 tag 的提交（`git merge-base --is-ancestor vX.Y.Z <headRefOid>`）且 diff 仅为本次已审查改动。检查失败、冲突、待运行检查或分支内容变化时停止并修复或重新验证，不使用 `--admin` 绕过规则；无检查时按真实状态记录，仍须具备已执行的本地测试证据。
- 优先使用 merge commit 保留已发布提交历史：`gh pr merge NUMBER --repo OWNER/REPO --merge --match-head-commit VERIFIED_HEAD`。仓库不允许该方式时，依据仓库策略选择可用方式并核对主分支的实际文件。不要强推，不移动已发布 tag，不因合并重传资产，也不自动删除分支（`release/vX.Y.Z` 发布分支是否清理由用户决定）。
- 合并后用 `gh pr view NUMBER --repo OWNER/REPO --json state,mergedAt,mergeCommit,url` 确认 `MERGED`；重新读取远端 base tip，验证包含 merge commit，以及已发布提交的祖先关系（merge 方式）或等价文件内容。报告 PR URL、合并 commit 和 base。合并被阻止时明确标记「Release 已发布，PR 合并未完成」，不得宣称完整发版完成。
- 镜像同步：`gh pr merge` 只作用于 GitHub，GitCode 镜像的 base 分支不会自动跟进。合并验收后 `git fetch fork`，再执行 `git push fork refs/remotes/fork/BASE_BRANCH:refs/heads/BASE_BRANCH`，把刚取到的远端 tip 同时推给两个镜像主机。不要用 `git push fork BASE_BRANCH`：本地 base 分支常落后于远端而被拒，而且用本地分支推送失败后，本地的 `fork/BASE_BRANCH` 引用可能被改写成镜像的旧位置，之后的推送会被 GitHub 判成非快进——所以推送前后都先 `git fetch fork`。回读 `git ls-remote gitcode BASE_BRANCH` 应等于合并后的 `fork/BASE_BRANCH`；镜像滞后不算发版失败，但收尾必须报告同步状态。
- 保留本地其它会话改动，远端合并不要求切换或清理脏工作区。发布后新增技能或文档等必要收尾提交，应单独测试并明确它们位于 tag 之后，只进入 PR，不写成已发布包中的功能。

## 收尾
- 按 [更新日志交付](references/update-log-delivery.md) 的修订与最终报告一节，分来源报告准确版本、正文来源与验收状态，区分「发布正文就绪」「渠道可更新」「插件内展示已验证」。消费者未实现或无真实宿主时明确标记不适用或未验证，不把发布成功称为日志功能已上线。
- 分别报告打包、升级链验证、提交/tag/推送、Release、渠道、更新端验证、源码 PR 合并及 GitCode 镜像 base 同步状态；未执行就明确写未执行，完整发版须给出已合并 PR 的 URL 与验证结果。渠道一项按分支列出：旧 tip → 新 tip、两端是否一致、快进验证、消费者模拟（旧克隆 `pull --ff-only` 后的清单版本）；完整发版以两个渠道分支的消费者验收全部通过为完成判据，任何一项没做就写「未验证」。发版之后若还要动渠道分支（任何会话、任何理由），同样受[渠道分支不变量](#渠道分支不变量硬约束)约束，推送后重做消费者验收。
- GitCode 段推送失败时先看原因：凭据问题就补配凭据重推（重推范围不得超出本次已授权的动作）；被拒原因是非快进（镜像比 GitHub 多出提交、两边分叉）时不重推、不强推，报告现状请用户处理。都不据此重发或回滚 GitHub Release；要求 GitCode 渠道时报告 `--gitcode-repo` 的发布、上传、清单结果与 `plugin-releases-gitcode` 分支状态。全新 clone 没有双 push 配置，渠道推送只到 GitHub，需要镜像时显式加入推送目标（见[双远程同步](../../../docs/maintaining.md#双远程同步)）。
- 回到项目根清理本次临时 worktree：`git worktree remove .worktrees/release-vX.Y.Z`（以及渠道 worktree）；删前确认发布提交已在远端或 tag 上，有未跟踪文件会被拒绝，先看是什么，不要直接 `--force`。不自动删除 `release/vX.Y.Z` 分支，是否清理由用户决定。
- 不安装或覆盖用户缓存，不自动重启客户端。发布成功不等于用户已安装。
