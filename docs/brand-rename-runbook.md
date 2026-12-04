# RaxBox 仓库改名 Runbook 与兼容矩阵（P02 冻结稿）

状态：RaxBox Foundation P02 依据 2026-12-05 取证定稿。**本文件只描述计划与事实，不执行改名**——
实际改名、正式发版、tag、渠道写入均为独立审批事项（specs/raxbox-foundation.md §0）。
执行时以当时 `gh api`/`git ls-remote` 回读刷新本文件的「冻结事实」，不一致即停下重新评估。

## 0. 不变量（改名全程有效）

- 插件技术身份**全部冻结**：插件 name `zcode-token-usage-statusbar`、市场 `zusage-marketplace`、
  完整插件 ID、`plugins/zcode-token-usage-statusbar/` 目录、稳定运行目录、`ZUSAGE_*`/`ZCODE_*`
  env 族、CLI/MCP 签名、资产名 `zcode-token-usage-statusbar-v<ver>.zip`、事务哨兵文件
  `.zusage-marketplace.transaction.json`、User-Agent、engine-patch 注入行。
- 显示品牌（当前为 ZCodeBox，计划改 RaxBox）与技术身份已分离；**本 runbook 不改任何显示文案**，
  显示品牌切换随「实际改名」审批支线一起做（避免改两次用户可见面）。
- GitCode 镜像 `gitcode.com/tanranran/zcode-token-usage-statusbar` **保留旧名不动**（镜像固定身份）；
  其 URL 不含 GitHub 仓库名，改名无直接影响。
- 原上游 `xhwxt/zcode-token-usage-statusbar`（THIRD_PARTY_NOTICES.md 署名源）是第三类身份，不混入本仓 URL 类。

## 1. 冻结事实（2026-12-05 取证）

| 事实 | 值 | 来源 |
|---|---|---|
| repo ID | `1416473835` | gh api repos/ByteRax/zcode-token-usage-statusbar |
| 目标名可用性 | `ByteRax/RaxBox` 404（未占用，大小写不敏感） | gh api（改名前须复查一次） |
| 改名自动迁移能力首版 | 插件 **v1.5.15**（2026-11-10，提交 967a3f25 首入正式 tag） | git log -S + tag 考古 |
| 热换 loader 首版 | 插件 **v1.5.13**（提交 2f10e377） | git log 考古 |
| 官方重定向语义 | 除 Pages 项目站点外全部自动重定向；git clone/fetch/push 照常 | docs.github.com「Renaming a repository」 |
| 重定向唯一失效条件 | **本账号下新建同名仓库**（改名后死守不复用旧名） | 同上 |
| 渠道分支现状 | `plugin-releases` 清单 source.url + icon 两处硬编码旧全名 | 渠道清单内容读取 |
| 油猴脚本通道 | `@downloadURL` 指旧全名 `releases/latest/download/`（302 动态解析最新 tag） | Release 资产头部实测 |
| icon CDN | jsDelivr `@main` 引用，对改名后旧路径无官方承诺 | curl -sI 实测 |

## 2. 标识五分类（P02 全仓盘点结论，改动时逐文件甄别）

| 类 | 处置 | 代表文件（完整清单见 P02 证据） |
|---|---|---|
| ① 永远保留技术身份 | 永不改 | 两份 plugin.json `name`、marketplace.json 市场名、release_tool/release_unpack/plugin-release/plugin-updater 常量层、真 `ZUSAGE_*` env、engine-patch 注入行、资产名、UA、哨兵文件名 |
| ② 实际改名后才改（现冻结） | 改名审批支线内一次做完 | plugin-release.cjs `GITHUB_UPSTREAM_REPOSITORY`、src/mobile/00-meta.js `@downloadURL/@updateURL`、skill-bootstrap.py REPO、两份 plugin.json homepage/repository、icon/词包 CDN URL、UI 内嵌 URL 文案、安装命令文档 |
| ③ 历史文档 | 不改 | specs/*goal-pack*/、事件记录类规格、.zcode/plans/ |
| ④ 镜像固定身份 | 保留旧名 | GitCode 面全部（plugin-release.cjs 镜像常量、镜像文档行） |
| ⑤ 动态用户配置 | 不触碰 | known_marketplaces.json 注册、宿主插件缓存路径、config.json、plugin-update.json、localStorage |

热点文件（多类交织，②类改动时逐处甄别）：`docs/user-guide.md`、`plugins/.../overlay_install.py`、
`overlay.js`（生成物，须经 `src/overlay/` 分片改）、`plugins/.../README*.md`、`plugin-updater.cjs`、
`src/overlay/09-instance-settings-and-notes.js`、`docs/maintaining.md`、`skill/.../install.md`、
`AGENTS.md`、`.zcode/rules/install-release.md`。测试最大单点 `tests/plugin-release.test.cjs`。

## 3. 兼容矩阵（已发布版本 × 改名后行为）

| 用户状态 | 改名后自动迁移 | 说明 |
|---|---|---|
| 插件 ≥v1.5.15 + GitHub Release 渠道 | ✅ 探测式自动迁移 | RENAME_SUSPECT 命中「资产来源/清单源与注册名不一致」→ 官方 API（回退网页 HEAD）探测 → 按新名整体重查成功才持久化 `repoMigration{from,to,at}`；此后零额外请求 |
| 同上，但 loader <v1.5.13（旧热换循环） | ✅ 需完全重启一次 | 迁移代码装完后旧 loader 不热换，重启后生效；记录持久化于 plugin-update.json，重启不丢 |
| 插件 <v1.5.15（≤v1.5.14 全部版本） | ❌ 手动 | 无迁移代码；按用户指南手动切换同名市场来源（宿主 zip/git 拉取对 GitHub 301 的跟随是宿主行为，插件侧无探测） |
| market 渠道（清单为源码路径） | ⚠️ 未定义 | 插件侧无迁移逻辑；版本源=宿主插件管理器。「宿主 301 跟随」是文档层推断，改名窗口前需实机验证 |
| GitCode 渠道 | ➖ 无关 | 清单/下载指向 gitcode.com（不含 GitHub 仓库名），且该渠道无迁移逻辑 |
| 显式 `hot_reload:false` | 同上 + 更新标记语义 | zusage.py 等属 HOT_RELOAD_OFF_COLD_FILES，更新标记走重启提醒 |

## 4. 改名日操作序列（顺序不可倒；每步前回读校验）

- **A（可选，过渡版）**：若改名与最近发版间隔长，先按正常流程发一个「原仓库名」的过渡版，
  让 v1.5.15+ 用户先拿到迁移代码。过渡版本身不引用新名。
- **B（改名）**：GitHub 仓库 Settings → Rename。校验：`gh api repos/ByteRax/RaxBox` 返回的
  `id` 仍为 `1416473835`；旧名 API `gh api repos/ByteRax/zcode-token-usage-statusbar` 301 跟随；
  issues/releases/分支/tag 完好。
- **C（remote）**：本机 `git remote` 仅改 GitHub 目标段——`fork` 是双 push URL（GitHub+GitCode），
  **不得整段覆盖**，只更新 GitHub push URL；`origin`/`gitcode` 视当时用途决定，默认不动。
- **D（源码与文档）**：一个 PR 完成第 2 节②类全部文件（常量层、@downloadURL、homepage/repository、
  CDN URL、UI 内嵌 URL、安装命令文档、README 标题显示品牌切 RaxBox）；同步显示品牌相关的
  promo/tour 重拍与测试期望（README 安装文案契约 test_install_prompt_contract 必须同步）。
- **E（渠道）**：按正常发布链写 `plugin-releases` 清单（source.url 换新名 + icon URL 换新名；
  sha256 校验的是资产内容不受影响）；油猴脚本资产随 release 自动带新 @downloadURL。
  GitCode 渠道分支与镜像照旧（阶段 E 另行授权）。
- **F（回读验证清单）**：① 旧名 zip/油猴 URL 下载成功（重定向）；② 新名下载成功且 sha256 一致；
  ③ 宿主更新器从旧注册名到新资产的完整检查-安装-生效链（沙箱 + 真机一台）；④ jsDelivr icon
  新旧 URL 状态（旧 URL 若 404 需在下一次渠道清单写入前完成 E 步）；⑤ v1.5.14 沙箱确认
  「手动切换指南」可操作；⑥ market 渠道实机验证。

## 5. 回退与故障

- **改名后旧名重定向失效**（唯一途径=账号下新建了同名仓库）：立刻停止后续发布/渠道写入；
  已发布资产不可删除重发，按正常版本链发修复版；存量 v1.5.14 及以下用户走手动指南。
- **资产校验失败 / 清单源不一致**：更新器会按 RENAME_SUSPECT 探测；探测失败一律原样报错不换源
  （fail-closed），此时人工介入核对 repo id 与资产哈希，不以任何方式放宽白名单。
- **镜像落后**：GitHub 段为唯一事实源，GitCode 段滞后按既有规则记录「待授权同步」，不阻塞。
- **反向改名**：同样需要明确批准，不通过新建仓库「修复」。

## 6. 与验收矩阵的对应

M01 身份冻结（P01 五锁 + 本文件 §0）、M02 历史版本能力/人工指南（§3 + docs/user-guide 手动切换章）、
M03 重定向与伪造拒绝（既有 plugin-release-updater 测试族 + §1 官方语义）、M04 渠道/镜像/CDN
（既有渠道滞后/镜像回退测试 + §4E）、M05 旧配置与禁用状态升级（既有配置事务/更新开关测试族）、
M06 本地发版预演（P02 证据：build/verify 本地产物，无 publish）、M07 查重与审批边界（§1 查重 +
本文件头部授权声明）。
