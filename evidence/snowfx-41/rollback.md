# SnowFX 4.1 · 回滚方案

全部改动未提交、未推送、未建 PR，只在 worktree `.worktrees/snowfx-4.1`（分支 `goal/snowfx-4.1`）里；用户主工作树与运行目录未被触碰（未部署）。

## 1. 仓库层

本轮改动已提交为分支 `goal/snowfx-4.1` 上的单个提交（父＝`fc11e57e`＝origin/main，VERSION v840→v841）。

- 合并前：弃分支即可（先确认工作树里只剩未入库的取证截图与备份补丁）。
- 合并后：`git revert -m 1 <合并提交>`；`overlay.js`／`theme-contract.cjs`／`theme-store.cjs`／`domain-theme.cjs` 是生成物与运行目录文件，revert 后要 `python3 -B sync_plugin.py` 重建并重新部署。
- 不要用 `git reset --hard`／`git checkout -- <file>` 去丢弃「别的东西」：本轮一次 `reset --hard` 连带删掉了两份 intent-to-add 的取证文件（W1 独立补丁、实现方自评 visual-review.md），内容已含在提交里，但独立文件不可恢复。

## 2. 用户配置层（已经装过 1.3.0 的用户回滚到 1.2.x）
- 面板「回滚」：`theme-rollback` 互换 previous↔lock；配置走逆迁移——`aiWeatherEnabled`／`pointerWindEnabled` 取缺省值 false 时被剥掉，31 键旧包可直接读；若用户把任一新键改成 true，逆迁移保留该键并报 `incompatible`（旧包的精确键集校验会拒绝挂载→显示默认主题，不半激活）。此时用「重置主题配置」或手动把两个键改回 false 再回滚。
- 禁止用旧校验器直接读新键：旧包按锁内容寻址绑定 `snowtale.schema@1.0.0`，不会读到 1.1.0 的键。

## 3. 运行层（本轮没有部署）
生产运行目录与插件缓存副本均未改动；若将来部署后要撤：用 `scripts/deploy_hot.py` 的正门按提交对象断言回滚，或 `theme-rollback` 回上一个锁。

## 4. 隔离实例（纯测试环境，随时可删）
```bash
export OD_WT=~/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/snowfx-4.1
bash ~/Workspace/AI/Python/snowfx41-run/scratch/iso/od.sh stop
bash ~/Workspace/AI/Python/snowfx41-run/scratch/iso/od.sh fakestop
kill "$(cat /private/tmp/zusage-iso-sfx41/origin.pid)" 2>/dev/null
rm -rf /private/tmp/zusage-iso-sfx41 /tmp/zhmeyQ      # 仅本实例的 app 副本与合成 HOME
```
真实 `/Applications/ZCode.app` 的 asar 全程核对未变（sha256 前缀 4b52be4e589ffd7a）。
