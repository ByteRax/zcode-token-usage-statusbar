# RaxBox 仓库改名 Runbook 与兼容矩阵（P02 冻结稿）

状态：RaxBox Foundation P02 依据 2026-12-05 取证定稿。**本文件只描述计划与事实，不执行改名**——
实际改名、正式发版、tag、渠道写入、GitCode 镜像写入均为独立审批事项（specs/raxbox-foundation.md §0）。
本文件是执行卡与事实快照：**权威完整步骤 = docs/maintaining.md「仓库改名」章（L180-208）与
.zcode/rules/install-release.md §6**，两者与本文件冲突时以其为准。执行时以当时 `gh api`/`git
ls-remote` 回读刷新 §1 冻结事实，不一致即停下重新评估。本文引用的验收 ID（M01–M07）定义于
RaxBox Foundation 工作包 `tests/acceptance-matrix.csv`（仓库外），§6 是映射快照。

## 0. 不变量（改名全程有效）

- 插件技术身份**全部冻结**：插件 name `zcode-token-usage-statusbar`、市场 `zusage-marketplace`、
  完整插件 ID、`plugins/zcode-token-usage-statusbar/` 目录、稳定运行目录、`ZUSAGE_*`/`ZCODE_*`
  env 族、CLI/MCP 签名、资产名 `zcode-token-usage-statusbar-v<ver>.zip`、事务哨兵文件
  `.zusage-marketplace.transaction.json`、User-Agent、engine-patch 注入行。
- 显示品牌（当前为 ZCodeBox，计划改 RaxBox）与技术身份已分离；显示品牌切换放在改名支线的
  D 步一次做完（避免改两次用户可见面）。
- GitCode 镜像 `gitcode.com/tanranran/zcode-token-usage-statusbar` **保留旧名不动**（镜像固定身份）；
  其 URL 不含 github.com 域与 ByteRax owner 路径段，GitHub 改名对它无直接影响。
- 原上游 `xhwxt/zcode-token-usage-statusbar`（THIRD_PARTY_NOTICES.md 署名源）是另一 owner 的
  第三类身份，不混入本仓 URL 类。

## 1. 冻结事实（2026-12-05 取证）

| 事实 | 值 | 来源 |
|---|---|---|
| repo ID | `1416473835`（改名不变量） | gh api repos/ByteRax/zcode-token-usage-statusbar |
| 目标名可用性 | `ByteRax/RaxBox` 404（大小写不敏感；改名前须复查） | gh api |
| Pages | `has_pages:false`（「Pages 除外」对本仓是空条件） | gh api |
| Actions 例外 | 宿主不重定向 renamed 仓库托管的 action 调用；本仓 workflows 只 `uses:` 官方 action，无消费面 | docs.github.com「Renaming a repository」 |
| 改名自动迁移能力首版 | 插件 **v1.5.15**（2026-11-10；提交 967a3f25 首入正式 tag） | git tag --contains + log -S 考古 |
| 热换 loader 首版 | 插件 **v1.5.13**（提交 2f10e377，`hotReloadMainModules` 首次引入） | git 考古 + inject-main.cjs 注释互证 |
| 官方重定向语义 | git clone/fetch/push、web、release 资产自动跟随（除 Pages 项目站点与自托管 action 调用） | docs.github.com 同页 + github.blog + community #22669 |
| 重定向失效条件 | 账号下**新建同名仓库**；或 **owner 账号改名/被删**（旧 owner 名可被抢注，抢注者的 releases/清单即旧名路径的内容） | 官方文档 + .zcode/rules/install-release.md §6 |
| 渠道分支现状 | `plugin-releases` 清单 `source.url` 与 `icon` 两处硬编码旧全名 | 渠道清单内容读取 |
| 油猴脚本通道 | `@downloadURL` 指旧全名 `releases/latest/download/`（302 动态解析最新 tag） | Release 资产头部实测 |
| icon CDN | jsDelivr `@main` 引用；jsDelivr 对改名后旧路径无官方承诺 | curl -sI 实测 |

## 2. 标识五分类（P02 全仓盘点；②类为改名支线 D 步的核对基准）

| 类 | 处置 | 清单 |
|---|---|---|
| ① 永远保留技术身份 | 永不改 | 两份 plugin.json `name`、marketplace.json 市场名、`release_tool.py`/`release_unpack.py`/`plugin-release.cjs`/`plugin-updater.cjs` 常量层（PLUGIN_ID/PLUGIN/GITHUB 探测正则/repoMigration）、`GITCODE_MIRROR_REPOSITORY`、真 `ZUSAGE_*` env 全族与 `ZUSAGE_LINE_RE`、engine-patch 注入行、资产名、User-Agent（src/pet/03-fetch.cjs、fastfetch-manager.cjs）、`.zusage-marketplace.transaction.json` 哨兵名 |
| ② 实际改名后才改（现冻结） | 改名支线 D 步一次做完，逐文件核对 | `plugin-release.cjs` `GITHUB_UPSTREAM_REPOSITORY`（:18）；`src/mobile/00-meta.js:6-7`（@downloadURL/@updateURL）；`skill/zcode-statusbar-install/skill-bootstrap.py` REPO（:15）；`.zcode/skills/zcode-issue-pr-resolver/scripts/triage.py` REPO（:32）；`.zcode/rules/repo-workflow.md` 仓库地址与 gh api 命令（:3）；两份 plugin.json `homepage`/`repository`（:6-7）；`marketplace.json` icon（jsDelivr）与渠道清单 source.url；`src/overlay/04-status-rotator-data.js:322` 词包 CDN 与 overlay.js 对应兜底（经分片改）；UI 内嵌 URL：`src/overlay/06-instance-dom-and-styles.js:3325`（油猴链接）与 `:3340-3341`（关于卡品牌）、`src/overlay/09-instance-settings-and-notes.js:2808-2809,2912`（README 锚/issues）、`plugins/.../overlay_install.py:1963`（doctor 建议）；三份 README 标题/描述/badge（含 star-history）；`plugins/.../README.md`/`README_CN.md`；`skill/.../install.md`；`docs/user-guide.md`（30 处）；`docs/maintaining.md`；`AGENTS.md`；`.zcode/rules/install-release.md`；官方市场收录 PR 的 source（另授权）。**顺序约束：这些必须在 build 之前改并提交**（ZIP 与 HEAD 逐字节一致 preflight，maintaining.md 步骤 4） |
| ③ 历史文档 | 不改 | `specs/issue-553-goal-pack.md` 等扁平文件、事件记录类规格、本地 plans（不入库） |
| ④ 镜像固定身份 | 保留旧名 | GitCode 面全部（plugin-release.cjs 镜像常量、plugin-updater.cjs:27 文案、docs/AGENTS/规则里的镜像行） |
| ⑤ 动态用户配置 | 不触碰 | known_marketplaces.json 注册、宿主插件缓存路径、config.json、plugin-update.json、localStorage `zusage3.*` |

热点文件（多类交织，②类逐处甄别）：`docs/user-guide.md`、`plugins/.../overlay_install.py`、
`overlay.js`（生成物，须经 `src/overlay/` 分片改）、`plugins/.../README*.md`、`plugin-updater.cjs`、
`src/overlay/09-instance-settings-and-notes.js`、`docs/maintaining.md`、`skill/.../install.md`、
`AGENTS.md`、`.zcode/rules/install-release.md`。测试最大单点 `tests/plugin-release.test.cjs`
（其改名夹具 OLD_REPO/REPOSITORY/RENAMED **刻意保留旧名**，批量替换会变红——maintaining.md 步骤 4）。

## 3. 兼容矩阵（已发布版本 × 改名后行为）

| 用户状态 | 改名后自动迁移 | 说明 |
|---|---|---|
| 插件 ≥v1.5.15 + GitHub Release 渠道 | ✅ 探测式自动迁移 | RENAME_SUSPECT 命中「资产来源/清单源与注册名不一致」→ 官方 API（回退网页 HEAD）探测 → 按新名整体重查成功才持久化 `repoMigration{from,to,at}`；此后经 `migrationRepoFor` 零额外请求（plugin-updater.cjs:651-667） |
| 同上，但 loader 早于 v1.5.13（热换循环合入前） | ✅ 需完全重启一次 | 迁移代码装完后旧 loader 不热换，重启后生效；记录持久化于 plugin-update.json，重启不丢 |
| 插件 ≤v1.5.14（v1.4.0～v1.5.14 全部版本） | ❌ 手动 | 无迁移代码；按用户指南手动切换同名市场来源（三处文档口径一致：install-release.md §6、maintaining.md 步骤 6、user-guide 手动切换章） |
| market 渠道（清单为源码路径） | ⚠️ 部分依赖宿主行为 | 插件侧无迁移逻辑；既有引擎实证（install-release.md §6，2026-11-09 bundle 取证）：zip 下载器手动跟随重定向 ≤5 次、旧名 zipball 清单刷新照常——覆盖「刷新/安装」，仍需按 §4 步骤 P 实机验证完整链 |
| GitCode 渠道 | ➖ 无关 | 清单/下载指向 gitcode.com（不含 github.com 域与 ByteRax 段），且该渠道无迁移逻辑 |
| 显式 `hot_reload:false` | 同 loader 早于 v1.5.13 行 | zusage.py 等属 HOT_RELOAD_OFF_COLD_FILES（sync_plugin.py:102），更新标记走重启提醒 |

## 4. 改名日操作序列（执行卡；权威=docs/maintaining.md「仓库改名」章，顺序不可倒，每步前回读校验）

**红线（全程有效）**：① 只改名称、不改 owner（owner 账号改名/注销会使旧名可被抢注，抢注内容将被
旧名路径按注册名信任）；② **禁止用改名前构建的包重发清单或发布**——包内 manifest 的 repository
取自构建时的 `--repo`，新名渠道 `verify` 会报 repository disagrees、更新器 `validateManifest` 拒绝；
③ 改名相关测试夹具（tests/plugin-release.test.cjs 的 OLD_REPO/REPOSITORY/RENAMED）刻意保留旧名，
禁止批量替换；④ 注册名（宿主 known_marketplaces.json）永不跟随改名，混合注册名态是预期（见 §5）。

- **P（前置验证，改名窗口前）**：market 渠道实机验证——旧名注册的 market 源在沙箱里刷新清单 +
  zip 安装走一遍（引擎已证 zipball 刷新与 zip 下载跟随，缺完整链实证）；同时复查 §1 表各冻结事实。
- **A（过渡版，条件步）**：版本前提已由 v1.5.15（2026-11-10）满足；过渡版的真实价值是拉平
  **未升级/未重启**的存量（「拿到迁移代码」≠「已生效」）。判据（无遥测）：资产下载量增速与 issue
  反馈趋于平缓、维护者判断窗口合适。过渡版本身不引用新名。
- **B（改名）**：GitHub Settings → Rename，**只改名称、不改 owner**。校验：`gh api
  repos/ByteRax/RaxBox` 的 `id` 仍为 `1416473835` 且 `owner.login` 仍为 `ByteRax`；旧名 API 301
  跟随；issues/releases/分支/tag 完好。
- **C（remote）**：`git remote set-url --push fork <新GitHub URL> <旧GitHub URL>`（带 oldurl 参数
  只替换匹配的 push 段）；**验证 `git remote -v` 仍有 2 条 push URL**（GitHub+GitCode）——单参形式
  会整段替换、静默丢 GitCode 段。旧名 push URL 经 301 照常可推，本步不阻塞后续步骤。
- **D（源码与文档，一个 PR）**：完成 §2② 类全部文件（先改后构建，见红线②）；显示品牌切 RaxBox
  一并做；README 三语同步（`tests/test_install_prompt_contract.py` 安装文案契约同步）；promo/tour
  重拍；改名夹具不动（红线③）。
- **E（以新名构建并发布下一版）**：以新名 `--repo` 走完整发布链 build/verify/publish（maintaining.md
  步骤 5；「不要用改名前构建的包重发清单」，红线②）；渠道清单 source.url/icon 随发布链写新名；
  油猴资产随 Release 自动带新 @downloadURL。第 2–5 步应连续完成，期间不发布任何改名前构建的包
  （maintaining.md 窗口纪律）。GitCode 渠道分支与镜像照旧（另行授权）。
- **F（回读验证与收口）**：① 旧名 zip/油猴 URL 下载成功（重定向）；② 新名下载成功且 sha256 与
  manifest 一致；③ 宿主更新器旧注册名→新资产的检查-安装-生效全链（沙箱 + 一台真机）；④ jsDelivr
  新 icon URL 可用；若旧 icon URL 404，即证明 jsDelivr 不跟随——此后任何清单写入不得回退旧 icon 名；
  ⑤ v1.5.14 沙箱走一遍「手动切换指南」；⑥ market 渠道完整链复验；⑦ 收口对账：按 §2 五分类对旧
  全名做全仓 grep，逐桶核对计数与归属（②类应仅剩改名夹具与历史文档，①③④⑤类零误改）。

## 5. 回退与运维

- **旧名重定向失效**：途径=账号下新建同名仓库，或 owner 账号改名/被删。发生后立刻停止后续发布/
  渠道写入；已发布资产不可删除重发，按正常版本链发修复版；≤v1.5.14 用户走手动指南。
- **混合注册名**（迁移后预期态）：老用户注册名恒为旧名（宿主刷新不改写），新装用户注册新名；
  更新器凭 repoMigration 记录对两态都正确出账。若需人工解除迁移记忆：删除运行目录
  `plugin-update.json` 的 `repoMigration` 键（重注册市场无效）。
- **渠道分支只进不退**：E 步清单写坏不能强推回滚，只能以远端 tip 为父写修正提交（repo-workflow.md §2）。
- **镜像落后**：GitHub 段为唯一事实源，GitCode 段滞后记录「待授权同步」，不阻塞。
- **反向改名**：同样需要明确批准，不通过新建仓库「修复」。

## 6. 改名后 48 小时监控清单（建议）

旧名 301 命中率（web + API + git ls-remote）；`plugin-update.json` 出现 `repoMigration` 的样本
（自有设备 + 反馈）；icon CDN 新旧 URL 状态；用户侧「GitHub Release 资产来源或大小无效」关键词
（RENAME_SUSPECT 文案，出现即说明有用户仍未走通迁移）；market 渠道用户答复口径=§3「部分依赖宿主
行为」行 + 手动切换指南。

## 7. 与验收矩阵的对应（映射快照；ID 定义见工作包 tests/acceptance-matrix.csv）

M01 身份冻结（P01 五锁 + §0）、M02 历史版本能力/人工指南（§3 + user-guide 手动切换章）、
M03 重定向与伪造拒绝（plugin-release-updater 测试族 + §1 官方语义）、M04 渠道/镜像/CDN
（渠道滞后/镜像回退测试族 + §4E/§5）、M05 旧配置与禁用状态升级（配置事务/更新开关测试族）、
M06 本地发版预演（P02 证据 build/verify，无 publish）、M07 查重与审批边界（§1 查重 + 头部授权声明）。
