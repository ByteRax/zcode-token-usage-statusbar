# 发布后收尾：渠道清单、GitCode 渠道、更新端验证
推进某个渠道前，先完成 [更新日志交付](update-log-delivery.md#5-发布前与发布后验证) 的该渠道正文核对；未就绪则暂停该渠道清单，不扩大到未经授权的镜像写入。

- 渠道命令在项目根目录执行而非发布 worktree（worktree 内相对路径会嵌套）；渠道 worktree 路径带版本号，收尾清理。

## 渠道清单（plugin-releases）
渠道分支只在独立 worktree 操作，不碰脏的开发工作区：

```bash
git fetch -q fork plugin-releases && git fetch -q gitcode plugin-releases
[ "$(git rev-parse fork/plugin-releases)" = "$(git rev-parse gitcode/plugin-releases)" ] || echo "两端 tip 不同：先查清原因，不推"
OLD=$(git rev-parse fork/plugin-releases)                                   # 记下推送前的远端 tip，消费者验收要用
git worktree add --detach .worktrees/channel-vX.Y.Z fork/plugin-releases   # 分支已存在：从远端 tip 派生
git show fork/plugin-releases:marketplace.json                              # 先读远端原清单，核对插件、版本与 ref
```

```bash
python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["plugins"][0]["source"]["sha256"])' /new/artifact-directory/marketplace-release.json
gh release view vX.Y.Z --repo OWNER/REPO --json assets --jq '.assets[] | select(.name|endswith(".zip")) | .digest'   # 两者应相同，后者带 sha256: 前缀
```

```bash
cp /new/artifact-directory/marketplace-release.json .worktrees/channel-vX.Y.Z/marketplace.json
git -C .worktrees/channel-vX.Y.Z add marketplace.json
git -C .worktrees/channel-vX.Y.Z commit -m "chore: 更新渠道清单 X.Y.Z"
git -C .worktrees/channel-vX.Y.Z push fork HEAD:refs/heads/plugin-releases
```

- 从 detached worktree 推送必须写全 refspec `HEAD:refs/heads/分支名`；写短名会推到落后的同名本地分支（non-fast-forward）或直接报 refspec 错。
- 渠道分支只普通推送，禁止强推；被拒绝就重新读取远端并停止，不盲目重试。

- 推送前命令链：fetch 双端并核对 tip 一致、记 OLD tip、从远端 tip 建 detached worktree、读远端原清单核对插件/版本/ref。
- 渠道清单只允许更新本插件且版本递增，不倒退版本、不覆盖不相干内容。
- 推送前核对清单 sha256 与 GitHub Release ZIP 资产 digest 一致（后者带 sha256: 前缀）。
- 推送后消费者验收五查（tip 有父、两端一致、旧 tip 是祖先、清单与生成一致、旧克隆 ff-only 后版本==VER）；哪行没打印即哪项没过；发版外动渠道分支同样做。

### 消费者验收（渠道分支）
清单内容一致只说明文件对，不说明用户跟得上来：

```bash
BR=plugin-releases                                   # 或 plugin-releases-gitcode
URL=https://github.com/OWNER/REPO.git                # 该渠道用户实际克隆的地址；GitCode 渠道用 https://gitcode.com/tanranran/zcode-token-usage-statusbar.git
CAT=/new/artifact-directory/marketplace-release.json # 该渠道的生成清单；GitCode 渠道用 marketplace-release-gitcode.json
VER=X.Y.Z                                            # 本次要送达的版本
OLD=<推送前记下的远端 tip>
git fetch -q fork "$BR" && git fetch -q gitcode "$BR"
git rev-parse --quiet --verify "fork/${BR}^" >/dev/null && echo "tip 有父提交"            # 没打印 = tip 是孤儿提交，断链
[ "$(git rev-parse "fork/$BR")" = "$(git rev-parse "gitcode/$BR")" ] && echo "① 两端 tip 一致"
git merge-base --is-ancestor "$OLD" "fork/$BR" && echo "② 旧 tip 是新 tip 的祖先"
git show "fork/${BR}:marketplace.json" | diff -q - "$CAT" && echo "清单与生成结果一致"
S=$(mktemp -d) && git clone -q --branch "$BR" --single-branch "$URL" "$S/c" \
  && git -C "$S/c" reset -q --hard "$OLD" \
  && git -C "$S/c" pull -q --ff-only origin "$BR" \
  && git -C "$S/c" show HEAD:marketplace.json | python3 -c 'import json,sys; print("③ 旧克隆快进后的清单版本:", json.load(sys.stdin)["plugins"][0]["version"])'   # 须等于 VER
[ -n "$S" ] && rm -rf "$S"
```

- 反向对照自检：把 OLD 换成不在新 tip 祖先链上的提交，检查②必须失败。

## 补推（Release 已发、渠道清单未更新）
`publish` 结束时输出的 channelLag 警告必须如实进收尾报告。

```bash
git worktree add --detach .worktrees/rebuild-vX.Y.Z vX.Y.Z
python3 .worktrees/rebuild-vX.Y.Z/release_tool.py build \
  --root .worktrees/rebuild-vX.Y.Z --repo OWNER/REPO \
  --out /tmp/zusage-rebuild-vX.Y.Z --version X.Y.Z
```

```bash
OUT=$(mktemp -d)
gh release download vX.Y.Z --repo OWNER/REPO -D "$OUT" -p 'zcode-token-usage-statusbar-vX.Y.Z.zip' -p 'release-manifest.json'
python3 release_tool.py reconcile --repo OWNER/REPO \
  --zip /tmp/zusage-rebuild-vX.Y.Z/zcode-token-usage-statusbar-vX.Y.Z.zip \
  --manifest /tmp/zusage-rebuild-vX.Y.Z/release-manifest.json \
  --published-zip "$OUT/zcode-token-usage-statusbar-vX.Y.Z.zip" \
  --published-manifest "$OUT/release-manifest.json" \
  --catalog-out /tmp/zusage-rebuild-vX.Y.Z/marketplace-release.json
```

补镜像只用线上字节（线上发布包与线上 manifest，不传重建包）；同版本在两条渠道上的 sha256 必须一致。

- 对账通过后把重建目录当产物目录走同一推送流程，推送后做消费者验收。

## 渠道分支精简
```bash
git fetch -q fork plugin-releases
git show fork/plugin-releases:marketplace.json      # 远端原清单的版本：新清单版本不得低于它
python3 release_tool.py channel-commit --catalog /new/artifact-directory/marketplace-release.json \
  --version X.Y.Z --parent fork/plugin-releases
git push fork <上一步输出的 commit>:refs/heads/plugin-releases
```

- 渠道推送只快进；被拒说明远端 tip 不是所给的 parent，先重读远端核对，不加 `-f`。

- 两主机旧 tip 不同时 fork 双推送一段被拒：按 repo-workflow §3 用显式仓库 URL 分别推送（每段仍须快进）。

## GitCode 渠道
`GITCODE_TOKEN` 是 API 令牌，只经环境变量传递，不落盘、不进日志、不回显；本机取值：用 `git credential fill`（host=gitcode.com）取钥匙串里 gitcode 的 git 凭据 password 导出为该变量。

两渠道分支清单刻意不同（`plugin-releases-gitcode` 指向 GitCode 资产 URL），绝不互相覆盖。

```bash
OUT=/new/artifact-directory          # build 的输出目录
FAIL=0
for H in fork gitcode; do
  git fetch -q "$H" plugin-releases && git show FETCH_HEAD:marketplace.json | diff - "$OUT/marketplace-release.json" && echo "${H}/plugin-releases 一致" || FAIL=1
  git fetch -q "$H" plugin-releases-gitcode && git show FETCH_HEAD:marketplace.json | diff - "$OUT/marketplace-release-gitcode.json" && echo "${H}/plugin-releases-gitcode 一致" || FAIL=1
done
[ "$FAIL" = 0 ] && echo "渠道回读：两台的每个已发布渠道都一致" || { echo "渠道回读：有渠道未就绪，不得宣称该渠道可更新"; false; }
```

- 逐分支单独 `fetch` 并直接读 `FETCH_HEAD`：某一端缺某个分支时只有那一行失败，不拖垮同一条命令里的其它分支、也不读旧的跟踪引用；只授权其中一个渠道时，去掉另一渠道的行。`fetch` 报 `couldn't find remote ref` 或 `diff` 有输出，都是该处未就绪，不要写成已一致。
- 这里的 `GITCODE_TOKEN` 是 API 令牌；`git push fork` 的 GitCode 段用的是 HTTPS 凭据（钥匙串），那一段失败不代表 GitHub 段失败，补配凭据后重推即可。详见 [GitCode 更新渠道](../../../../docs/maintaining.md#gitcode-更新渠道)。

- plugin-releases-gitcode 两端都不存在时：先 ls-remote 只读确认，再从已验证正式 tag 建 worktree，推送写全 refspec。
- 只有一端存在时以存在端为准派生；git push fork HEAD:refs/heads/… 补齐两端（两段幂等）。
- 回读两台主机两渠道分支与生成清单逐字节 diff，|| FAIL=1 汇总；任一渠道未就绪不得宣称该渠道可更新。

## 更新端验证
消费者已实现时执行 [发布前与发布后验证](update-log-delivery.md#5-发布前与发布后验证) 的适用场景；未实现或无真实宿主时明确报告，不以资产验证代替界面验收。

```bash
OUT=$(mktemp -d)
gh release download vX.Y.Z --repo OWNER/REPO -D "$OUT" -p 'zcode-token-usage-statusbar-vX.Y.Z.zip' -p 'release-manifest.json'
shasum -a 256 "$OUT"/*.zip      # 应等于渠道清单的 source.sha256
```

没做更新端验证就在收尾报告写「更新端验证未执行」，不要写成通过。

- 对真实发布资产重跑升级链循环，并用 shasum 核对渠道清单 source.sha256。

## 清理
- 收尾清理 channel worktree；推送与回读都成功后再清。
