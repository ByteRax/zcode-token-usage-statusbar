# 发布失败与回退
下面这些动作各自需要用户针对**该具体动作**的明确授权，不能由默认全链推出：删除 Release 或 draft、移动或删除已推送的 tag、重新发布、手动转正、重推渠道清单。agent 汇报事实并给出可行的做法，但不替用户选择、不自行执行；移动已推送的 tag（需要 force push）不在主动提出的做法之内，只有用户自己提出时才讨论。

## draft 残留
- 删 draft 不带 `--cleanup-tag`（它会连远端 tag 一起删）；只删 draft 不会动 tag。

```bash
gh api 'repos/OWNER/REPO/releases?per_page=100' --paginate --jq '.[] | select(.tag_name=="vX.Y.Z") | "draft=\(.draft) prerelease=\(.prerelease)", (.assets[] | "  id=\(.id) name=\(.name) size=\(.size) state=\(.state)")'
```

- 先 gh release view 确认 isDraft；仅 isDraft=true 走 draft 残留流程，false 转已公开节。
- 删除 draft 用 gh release delete --yes，且只在确认 isDraft=true 后执行（对已公开 Release 同样不再确认）。
- 手动转正前先逐项重做 publish 的核验，全部通过再转正。
- 转正前置判定：恰好一个 draft、prerelease=false、资产名集合恰为四资产且 state 均 uploaded。
- 其余核验：远端 tag 指向发布提交、正文一致、逐资产 cmp 字节、转正用 --draft=false --verify-tag、转正后重读。

## 已公开但核验不符
- 资产不符：停下，由用户决策。
- 补镜像做法（直接调用 `gitcode_mirror`，或在 GitCode 手动建同 tag Release 并上传四个资产（ZIP、`release-manifest.json` 与两份油猴脚本））由用户决定；绝不为此删除 GitHub Release。

- 已公开但不符：不重跑（preflight 拒绝）；汇报实际内容并区分「GitHub 已公开」与「GitCode 镜像失败」；前两种不符发生在镜像步骤之前。
- 正文不符按 release-notes.md「修订已发布说明」用 gh release edit --notes-file 修订。
- 补镜像前先按本文件「GitCode tag 闸门」确认镜像已有同 tag 且指向发布提交（创建请求不带 target_commitish；GitCode 缺省行为未实测）。
- 补镜像序列：带令牌只读查询确认 404→快照两份油猴脚本→按 publish 参数调 gitcode_mirror→带令牌回读→推进 E。

## tag 或提交需要变更
- 已推送的 tag 不许移动或删除；要改就升版本号，用新的提交与新 tag 重来。

## 要求替换已发布版本
- 替换流程：存快照 JSON→说明对已下载旧资产用户的影响（旧 ZIP SHA256 与新渠道清单不一致）→停止等每步分别授权。

## 推 tag 之前的闸门
阶段 B 第 2 步。命令都在发布 worktree 里执行；本节是 SKILL.md 该步骤的完整版。

```bash
git status --porcelain --untracked-files=all          # 必须为空
R=$(mktemp -d)
python3 -B scripts/build_mobile_userscript.py --out-dir "$R/userscripts" && node --check "$R/userscripts/zusage-mobile.user.js" && node --check "$R/userscripts/zusage-mobile.debug.user.js" && python3 -B scripts/build_mobile_userscript.py --check --out-dir "$R/userscripts"   # 在临时目录构建并校验两份油猴脚本；任一步失败就不打 tag
python3 -B release_tool.py build --root /abs/.worktrees/release-vX.Y.Z --repo OWNER/REPO --out "$R/recheck"
cmp /new/artifact-directory/zcode-token-usage-statusbar-vX.Y.Z.zip "$R/recheck/zcode-token-usage-statusbar-vX.Y.Z.zip" && echo "ZIP 与重新构建的一致"   # build 是确定性的
git ls-remote fork 'refs/tags/vX.Y.Z' 'refs/tags/vX.Y.Z^{}' | tail -n 1 | cut -f1   # 必须无输出（远端还没有这个 tag）；有输出就停，别往下走
git tag vX.Y.Z                                        # 上一行确认无输出之后才执行；只打本地 tag，尚未推送
python3 -B release_tool.py publish --root /abs/.worktrees/release-vX.Y.Z --zip /new/artifact-directory/zcode-token-usage-statusbar-vX.Y.Z.zip --manifest /new/artifact-directory/release-manifest.json --repo OWNER/REPO --notes-file /absolute/release-notes.md --dry-run
gh api 'repos/OWNER/REPO/releases?per_page=100' --paginate --jq '.[] | select(.tag_name=="vX.Y.Z") | .tag_name'   # 必须无输出：没有同名 Release 或 draft
```

- `git ls-remote` 的 stderr 有报错（网络、认证）说明没查成，不等于「远端没有这个 tag」，先修好再继续。
- 预期这次 `--dry-run` 恰好在查远端 tag 处失败（`Not Found (HTTP 404)`）：说明此前的检查（相关文件含油猴脚本的构建输入已提交且与 HEAD 逐字节一致、ZIP 等于当前源码、两份油猴脚本已按发布源码构建、GitHub 远程匹配、本地 tag 指向 HEAD、gh 登录与推送权限）都通过了；`gh` 未登录或网络故障会在更早一步以别的错误停下。
- 更早失败（`dirty or untracked`、`ZIP is not the current repository source`、权限等）：修好、重新 build，再来一遍。本地 tag 需要重打时，先用上面的 `git ls-remote` 确认远端没有（无输出且 stderr 干净），再 `git tag -f vX.Y.Z`。
- 远端已经有这个 tag 但不指向 HEAD，或预演报 `remote tag does not point to HEAD`：停下来报告，不要 `git tag -f`、不要再推送——已推送的 tag 不能移动，处置见本文件「tag 或提交需要变更」。
- 远端 tag 已指向 HEAD 且还没有 Release（预演意外完整通过）：此前推送过，不要重推，报告用户，由用户决定是否直接进入阶段 C/D。
- 已有同名 Release 或 draft（预演报 `release already exists (including drafts)`，或上面 `gh api … releases` 那行有输出）：停下来报告，按本文件各节处理，不要重发。
- 放弃发布（用户叫停，或闸门失败后放弃）：`git tag -d vX.Y.Z` 删掉本地 tag（仅限远端没有它）。

## GitCode tag 闸门
阶段 D 之前（仅本次带 `--gitcode-repo` 时）先核对：

```bash
git remote get-url gitcode                                                              # 须是 --gitcode-repo 指向的仓库
git ls-remote gitcode 'refs/tags/vX.Y.Z' 'refs/tags/vX.Y.Z^{}' | tail -n 1 | cut -f1   # 镜像上该 tag 指向的提交
git rev-parse 'vX.Y.Z^{commit}'                                                         # 必须与上一行相同
```

- 第 1 条与 `--gitcode-repo` 指向的仓库不符：停下报告，不改 remote 配置、不补推。
- 第 2 条 stderr 有报错（远程缺失、网络或认证）：这是「无法核对」不是「镜像缺 tag」，不执行 D、不补推，报告用户。
- 第 2 条干净地输出为空（镜像上确实没有这个 tag）：阶段 B 推送时 GitCode 段多半失败了。不执行 D，报告用户；补好 HTTPS 凭据后优先重跑 SKILL.md 阶段 B 步骤 3 的 `git push fork …`（两段推送都幂等，只补缺的一端，不移动 tag；用户只授权了 D、tag 是用户自己或更早的会话推的，先问用户、等答复再推）。仍补不上再单独推镜像端。镜像上同名 tag 指向别处（SHA 不同）：不得移动，停下报告。
