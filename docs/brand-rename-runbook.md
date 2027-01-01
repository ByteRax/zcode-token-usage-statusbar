# RaxBox 仓库改名 Runbook 与兼容矩阵（P02 冻结稿）

状态：RaxBox Foundation P02 依据 2026-12-05 取证定稿。**本文件只描述计划与事实，不执行改名**——
实际改名、正式发版、tag、渠道写入、GitCode 镜像写入均为独立审批事项。
本文件是执行卡与事实快照：**权威完整步骤 = docs/maintaining.md「仓库改名」章与
docs/rules/install-release.md §6**，两者与本文件冲突时以其为准。执行时以当时 `gh api`/`git
ls-remote` 回读刷新 §1 冻结事实，不一致即停下重新评估。本文引用的验收 ID（M01–M07）定义于
RaxBox Foundation 工作包目录的 `tests/acceptance-matrix.csv`（仓库外），§7 是映射快照。
**定位锚纪律：本文一律用文件+符号/字面量锚（不写行号**，ADR-0003）；改名日执行 F⑦ 时以
`git grep -n -i byterax` 现场重算为准。

## 0. 不变量（改名全程有效）

- 插件技术身份**全部冻结**：插件 name `zcode-token-usage-statusbar`、市场 `zusage-marketplace`、
  完整插件 ID、`plugins/zcode-token-usage-statusbar/` 目录、稳定运行目录、`ZUSAGE_*`/`ZCODE_*`
  env 族、CLI/MCP 签名、资产名 `zcode-token-usage-statusbar-v<ver>.zip`、事务哨兵文件
  `.zusage-marketplace.transaction.json`、User-Agent、engine-patch 注入行。
- 显示品牌（当前为 ZCodeBox，计划改 RaxBox）与技术身份已分离；显示品牌切换放在改名支线的
  D 步一次做完（避免改两次用户可见面）。
- GitCode 镜像 `gitcode.com/tanranran/zcode-token-usage-statusbar` **保留旧名不动**（镜像固定身份）：
  下载面 URL 不含 github.com 域与 ByteRax owner 段；**例外**——两分支渠道清单的 `icon` 字段仍是
  jsDelivr 的 ByteRax 路径（见 §3 GitCode 行）。
- 原上游 `xhwxt/zcode-token-usage-statusbar`（THIRD_PARTY_NOTICES.md 署名源）是另一 owner 的
  第三类身份，不混入本仓 URL 类。

## 1. 冻结事实（2026-12-05 取证）

| 事实 | 值 | 来源 |
|---|---|---|
| repo ID | `1416473835`（改名不变量） | gh api repos/ByteRax/zcode-token-usage-statusbar |
| 目标名可用性 | `ByteRax/RaxBox` 404（大小写不敏感；改名前须复查） | gh api |
| Pages | `has_pages:false`（「Pages 除外」对本仓是空条件） | gh api |
| Actions 例外 | GitHub 不重定向 renamed 仓库托管的 action 调用；本仓 workflows 只 `uses:` 官方/ossf action（仓内可证；外部有无调用者仓内无法排除） | docs.github.com「Renaming a repository」 |
| 改名自动迁移能力首版 | 插件 **v1.5.15**（提交 967a3f25 首入正式 tag） | git tag --contains + log -S 考古 |
| 热换 loader 首版 | 插件 **v1.5.13**（提交 2f10e377，`hotReloadMainModules` 首次引入） | git 考古 + inject-main.cjs 注释互证 |
| 官方重定向语义 | git clone/fetch/push、web、Issues/Wiki/Stars 自动跟随（除 Pages 项目站点与自托管 action 调用）；**release 资产跟随的实证在 install-release.md §6**（2026-11-09 spf13/hugo 转移实验） | docs.github.com + install-release.md §6 |
| 重定向失效条件 | 账号下**新建同名仓库**；或 **owner 账号改名/被删**（旧 owner 名可被抢注，抢注者的 releases/清单即旧名路径的内容） | 官方文档 + install-release.md §6 |
| 渠道分支现状 | `plugin-releases` 清单 `source.url` 与 `icon` 硬编码旧全名；`plugin-releases-gitcode` 清单 `icon` 同为 jsDelivr ByteRax 路径（共三处旧全名落点） | 渠道清单内容读取 |
| 油猴脚本通道 | `@downloadURL` 指旧全名 `releases/latest/download/`（302 动态解析最新 tag） | Release 资产头部实测 |
| icon CDN | jsDelivr `@main` 引用当前可达；jsDelivr 对改名后旧路径无跟随承诺（docs.jsdelivr.com 平台说明，未逐字核） | curl -sI 实测 + 平台文档边界 |

## 2. 标识五分类（P02 全仓盘点；②类为改名支线 D 步的核对基准）

| 类 | 处置 | 清单 |
|---|---|---|
| ① 永远保留技术身份 | 永不改 | 两份 plugin.json `name`、marketplace.json 市场名、`release_tool.py`/`release_unpack.py`/`plugin-release.cjs`/`plugin-updater.cjs` 常量层（PLUGIN_ID/PLUGIN/RENAME_SUSPECT 正则/repoMigration/`GITCODE_MIRROR_REPOSITORY`）、真 `ZUSAGE_*` env 全族与 `ZUSAGE_LINE_RE`、engine-patch 注入行、资产名、User-Agent（src/pet 的 pet-fetch UA 常量、fastfetch-manager.cjs 的 User-Agent）、`.zusage-marketplace.transaction.json` 哨兵名 |
| ② 实际改名后才改（现冻结） | 改名支线 D 步一次做完，逐文件核对；**排除**：改名夹具（红线③）与③类 | 源码常量层：`plugin-release.cjs` 的 `GITHUB_UPSTREAM_REPOSITORY`；`src/mobile/00-meta.js` 头部 `@downloadURL/@updateURL`；`skill/bootstrap/skill-bootstrap.py` 的 `REPO=`；`.zcode/skills/zcode-issue-pr-resolver/scripts/triage.py` 的 `REPO=` 及其测试 `.zcode/skills/zcode-issue-pr-resolver/scripts/test_triage.py`；`docs/rules/repo-workflow.md` 仓库地址与 gh api 命令；两份 plugin.json 的 `"homepage"`/`"repository"`；WorkBuddy 链：`plugins/workbuddy-token-usage/.codebuddy-plugin/plugin.json` 的 homepage/repository 与该 `README.md` 标题；marketplace/渠道：根 `marketplace.json` 的 icon、渠道分支清单的 `source.url`+`icon`；CDN：`src/overlay/04-status-rotator-data.js` 词包 URL 常量与 overlay 对应兜底（经分片改）；UI 内嵌 URL 与品牌文案：`src/overlay/06-instance-dom-and-styles.js` 油猴链接与关于卡品牌文案（grep 键 ZCodeBox）、`src/overlay/09-instance-settings-and-notes.js` 的 `issuesUrl`/README 锚、`plugins/.../overlay_install.py` doctor 建议段；**正面断言测试**：`tests/test_plugin_contract.py` 的 build 参数与 icon 断言、`tests/overlay-settings.test.cjs` 的 `ISSUES_URL`/`MOBILE_SCRIPT_URL`/README 锚、`tests/test_skill_bootstrap.py`、`tests/test_mobile_userscript_build.py`、`tests/mobile-userscript.test.cjs`、`tests/release-notes.test.cjs`、`tests/overlay-notes.test.cjs`、`tests/plugin-updater-notes.test.cjs`、`tests/test_release_tool.py`（地址断言随实现同步改）；文档：三份 README 标题/描述/badge（含 star-history）、`plugins/.../README.md`/`README_CN.md`、`skill/zcode-statusbar-install/` 的 SKILL.md/references 全族(install.md/release.json/maintenance.md)与 `scripts/build_skill_asset.py` 的 REPOSITORY 常量、`.zcode/skills/zcode-issue-pr-resolver/` 的 SKILL.md 与 references 全族、`docs/user-guide.md`（github.com/ByteRax 全名 8 处；gitcode URL 与插件名引用不动）、`docs/maintaining.md`、`docs/promo/` 的 promo-social*.html/cover-live.html/social-copy.md；**顺序约束：以上必须在 build 之前改并提交**（ZIP 与 HEAD 逐字节一致 preflight）；overlay 分片改动须升 VERSION+台账并经 `sync_plugin.py` 重新拼接。scripts/构建链：`scripts/build_mobile_userscript.py` 的 `ASSET_BASE`（旧全名，油猴资产 URL 之源——只改 00-meta.js 不改它，发布资产头部会回退旧名）；测试与 specs 补充：`tests/install-prompt-smoke.py`（安装文案契约实源）、`tests/plugin-commands-cli-smoke.py` 的 `marketplace add ByteRax/…` 断言、`tests/test_release_integration.py` 油猴 base URL 断言、`docs/rotator-packs/extra-packs.json` 显示文案（词包归档本体）、**本清单非穷尽**：测试文件的归属以 F⑦ 现场重算为准逐桶归位（`specs/` 已整体删除，不再是改名对象）。盘点过零命中不列：AGENTS.md（仅 owner 级 ByteRax，owner 级不改）、`docs/rules/install-release.md`、`.zcode/plans/`（本地不入库） |
| ③ 历史文档 | 不改 | 事件记录类文档；历史规格已随 `specs/` 整体删除，留在 git 历史里 |
| ④ 镜像固定身份 | 保留旧名 | GitCode 下载面全部（镜像常量、plugin-updater.cjs 镜像提示文案、docs/AGENTS/规则里的镜像行）；icon 面见 §3 GitCode 行例外 |
| ⑤ 动态用户配置 | 不触碰 | known_marketplaces.json 注册、宿主插件缓存路径、config.json、plugin-update.json、localStorage `zusage3.*` |

热点文件（多类交织，②类逐处甄别）：`docs/user-guide.md`、`plugins/.../overlay_install.py`、
`overlay.js`（生成物，须经 `src/overlay/` 分片改）、`plugins/.../README*.md`、`plugin-updater.cjs`、
`src/overlay/09-instance-settings-and-notes.js`、`docs/maintaining.md`、`skill/` 安装链、
`docs/rules/repo-workflow.md`。测试最大单点 `tests/plugin-release.test.cjs`（其改名夹具
OLD_REPO/REPOSITORY/RENAMED **刻意保留旧名**，批量替换会变红——maintaining.md 步骤 4）。

## 3. 兼容矩阵（已发布版本 × 改名后行为）

| 用户状态 | 改名后自动迁移 | 说明 |
|---|---|---|
| 插件 ≥v1.5.15 + GitHub Release 渠道 | ✅ 探测式自动迁移 | RENAME_SUSPECT 命中「资产来源/清单源与注册名不一致」→ 官方 API（回退网页 HEAD）探测 → 按新名整体重查成功才持久化 `repoMigration{from,to,at}`；此后经 `migrationRepoFor` 零额外请求（plugin-updater.cjs 探测块与 `migrationRepoFor` 定义/消费） |
| 同上，但 loader 早于 v1.5.13（热换循环合入前） | ✅ 需完全重启一次 | 迁移代码装完后旧 loader 不热换，重启后生效；记录持久化于 plugin-update.json，重启不丢 |
| 插件 ≤v1.5.14（v1.4.0～v1.5.14 全部版本） | ❌ 手动 | 无迁移代码；按用户指南手动切换同名市场来源（三处文档口径一致：install-release.md §6、maintaining.md 步骤 6、user-guide 手动切换章） |
| market 渠道（清单为源码路径） | ⚠️ 部分依赖宿主行为 | 插件侧无迁移逻辑；既有引擎实证（install-release.md §6，2026-11-09 bundle 取证）：zip 下载器手动跟随重定向 ≤5 次、旧名 zipball 清单刷新照常——覆盖「刷新/安装」，完整链按 §4 的 P（改名前基线）+ F⑥（改名后复验）双锚验证 |
| GitCode 渠道 | ➖ 下载面无关；icon 面同首行风险 | 清单下载指向 gitcode.com（不含 github.com 域与 ByteRax owner 段）、无迁移逻辑；但 gitcode 分支清单 `icon` 也是 jsDelivr ByteRax 路径，jsDelivr 不跟随时图标失效。E 步按授权边界**只重写 `plugin-releases` 分支**；gitcode 分支清单的重写属另行授权（§4E），授权前风险由 §6 icon 监控承接 |
| 显式 `hot_reload:false` | ✅ 需完全重启一次 | 热重载整体关闭（含热换轮询），更新装完不热换；zusage.py 等本属 HOT_RELOAD_OFF_COLD_FILES(sync_plugin.py)，更新标记走重启提醒 |

### 3.1 迁移信任边界决策记录（RaxBox 改名 R2 · 2027-01-01，维护者决策、反方复核维持）

| 决策 | 形态 | 理由 | 代价 |
|---|---|---|---|
| 新旧 owner 一致强化（原 §6「可选强化（未采用）」）→ **已采用** | 探测目标 owner ≠ 注册 owner 时不作迁移证据、保留原始错误、不重查不落盘（`plugin-updater.cjs` 改名重查路径的跨 owner 守卫） | 跟随跨 owner 探测命中只可能来自真实转移，等于静默更换渠道 owner，违反「不静默切换用户市场来源」；迁移记录粘滞使错误迁移代价极高 | 连同 owner 一起转移的仓库（含 fork）不再自动迁移，须手动重注册；受影响人群极小 |
| 官方仓库 ID 锚 → **已采用** | 官方名（当前名／官方旧名）的探测答复必须 `row.id === GITHUB_UPSTREAM_REPOSITORY_ID`（1416473835，§1 冻结事实）；ID 不符抛 `GITHUB_UPSTREAM_REPOSITORY_ID_CONFLICT`，`probeRepositoryRename` 对该冲突返回 null **不降级到网页 HEAD**（HEAD 给不出 ID，会绕过锚） | 旧名被抢注／仓库易主时 API 会给出形状合法但 ID 不符的行 | 无 |
| ID 锚的适用范围 → **仅官方名** | 非官方仓库（用户自己 fork 的改名）不套 ID 锚，保留 BASE 探测行为 | 无条件套用会令 fork 用户自身仓库改名后永远无法自动迁移（与「保留原有独立 fork 行为」冲突） | 官方迁移防护不减（官方名探测全数过锚） |
| 镜像成功 ≠ 迁移成功 | 探测命中后的迁移验证重查只走 API／清单两跳（`allowMirror=false`），镜像只作独立可用性回退，不写不清 `repoMigration` | 镜像结果证明不了新名 | 无 |
| 官方镜像门统一判定 | `isOfficialGithubRegistration`：注册名＝官方当前名，或迁移记录三重锚（from＝注册名＝官方旧名、to＝官方当前名）；检查与下载共用 | 常量翻新名后老注册仍享官方镜像；fork／第三方迁入官方不得换镜像 | 无 |

依据：工作包 prepare/upgrade.md U1/U2；反方审查（A10 R8）独立裁决「维持官方名限定」。本文是决策记录，不改 §0 不变量。

## 4. 改名日操作序列（执行卡；权威=docs/maintaining.md「仓库改名」章，顺序不可倒，每步前回读校验）

**红线（全程有效）**：① 只改名称、不改 owner（owner 账号改名/注销会使旧名可被抢注，抢注内容将被
旧名路径按注册名信任）；② **禁止用改名前构建的包重发清单或发布**——包内 manifest 的 repository
取自构建时的 `--repo`，新名渠道 `verify` 会报 repository disagrees、更新器 `validateManifest` 拒绝；
③ 改名相关测试夹具刻意保留旧名，禁止批量替换——`tests/plugin-release.test.cjs` 的
OLD_REPO/NEW_REPO、`tests/plugin-release-updater.test.cjs` 的 REPOSITORY/RENAMED（值即旧全名，
旧名注册守卫的语义本体），以及 `tests/plugin-release-assets.test.cjs`/`tests/test_release_zip_deflate.py`/
`tests/test_runtime_sync_guard.py` 的旧名注册夹具；④ 注册名（宿主 known_marketplaces.json）永不跟随改名，混合注册名态是预期（见 §5）。

- **P（前置验证，改名窗口前）**：market 渠道实机验证——旧名注册的 market 源在沙箱里刷新清单 +
  zip 安装走一遍（引擎已证 zipball 刷新与 zip 下载跟随，缺完整链实证）；同时复查 §1 表各冻结事实。
- **A（过渡版，条件步）**：版本前提已由 v1.5.15(2026-11-10)满足；过渡版的真实价值是拉平
  **未升级/未重启**的存量（「拿到迁移代码」≠「已生效」）。判据（无遥测）：资产下载量增速与 issue
  反馈趋于平缓、维护者判断窗口合适。过渡版本身不引用新名。
- **B（改名）**：GitHub Settings → Rename，**只改名称、不改 owner**。校验：`gh api
  repos/ByteRax/RaxBox` 的 `id` 仍为 `1416473835` 且 `owner.login` 仍为 `ByteRax`；旧名 API 301
  跟随；issues/releases/分支/tag 完好；**此后不在本账号下新建同名仓库**（重定向唯一用户侧失效
  途径，§5）。
- **C（remote，两条命令 + 一条判据；2026-12-05 在 git 2.50.1 忠实复刻配置实测）**：本机 fork 是
  「1 条 fetch + 2 条 pushurl（GitHub、GitCode）」的多值 pushurl 配置。**单参形态
  `git remote set-url --push fork <新>` 会 fatal**（`pushurl has multiple values`，exit 128，
  配置不变——严禁使用）；**maintaining.md 步骤 3 的双参形态实测可用**：
  ① `git remote set-url --push fork <新GitHub URL> <旧GitHub URL>`（oldurl 匹配段原位替换，
  GitCode pushurl 保留）；
  ② `git remote set-url fork <新GitHub URL>`（改 fetch——不随 ① 自动变更，旧名 fetch 期间靠
  重定向工作，不要长期依赖）。
  等价显式替代（终态相同、pushurl 顺序可能不同，功能无差）：`git config --unset
  remote.fork.pushurl <旧GitHub URL>`（unset 必须带值，裸 unset 报错）+ `git config --add
  remote.fork.pushurl <新GitHub URL>`。
  判据：`git remote -v` 显示 1 条 fetch（新名）+ `git config --get-all remote.fork.pushurl`
  恰 2 行（新名 GitHub、GitCode 旧名不变）。同时 `git remote -v` 全量盘点，凡含旧全名的其他
  URL 一并按需处置——**注意 maintaining.md 步骤 3 称「origin 是 xhwxt 上游、不要动」与本机实态
  （origin=旧全名 ByteRax）不符**（权威描述过时），按实态处置，勿按权威留旧名。
- **D（源码与文档，一个 PR）**：完成 §2② 类全部文件（先改后构建，见红线②）；显示品牌切 RaxBox
  一并做；README 三语同步（`tests/test_install_prompt_contract.py` 安装文案契约同步）；**迁移公告**：
  改名当天 README 顶部公告 + 新版 Release notes 公告 + user-guide 补「仓库改名后同样适用」句
  （maintaining 步骤 6）；官方市场收录 PR 的 source 同步（maintaining 步骤 4 末条，市场写入本身另授权）；promo/tour 重拍
  （`docs/promo/icon.webp` 路径与文件名冻结，只可覆盖内容不可改名）；改名夹具不动（红线③）；
  overlay 分片改动升 VERSION+台账、经 `sync_plugin.py` 重新拼接。
- **E（以新名构建并发布下一版）**：以新名 `--repo` 走完整发布链 build/verify/publish（maintaining.md
  步骤 5；「不要用改名前构建的包重发清单」，红线②）；渠道清单 source.url/icon 随发布链写新名；
  油猴资产随 Release 自动带新 @downloadURL。maintaining.md 步骤 2-5（本卡 B-E）应连续完成，
  期间不发布任何改名前构建的包（窗口纪律）。**本步只写 `plugin-releases` 分支**；GitCode 渠道
  分支清单与镜像写入是独立授权事项——授权前 gitcode 分支清单维持旧名，icon 失效风险由 §6 监控
  承接，授权后同序列补写。
- **F（回读验证与收口）**：① 旧名 zip/油猴 URL 下载成功（重定向）；② 新名下载成功且 sha256 与
  manifest 一致；③ 宿主更新器旧注册名→新资产的检查-安装-生效全链（沙箱 + 一台真机）；③' **旧名
  新装一遍**（旧命令仍可用，首次检查自动迁移——maintaining 步骤 7）；④ jsDelivr 新 icon URL 可用；
  若旧 icon URL 404，即证明 jsDelivr 不跟随——此后任何清单写入不得回退旧 icon 名；⑤ v1.5.14 沙箱
  走一遍「手动切换指南」；⑥ market 渠道完整链复验；⑦ 收口对账：按 §2 五分类对旧全名做全仓
  `git grep -n -i byterax`，逐桶核对计数与归属——**排除本文件自身、红线③夹具、③类历史 specs**，
  ②类应零命中，发现即漏项、现场归桶（本文件自身与红线③夹具、③类历史 specs 为显式排除项），
①④⑤类零误改。

## 5. 回退与运维

- **旧名重定向失效**：途径=账号下新建同名仓库，或 owner 账号改名/被删。发生后立刻停止后续发布/
  渠道写入；已发布资产不可删除重发，按正常版本链发修复版；≤v1.5.14 用户走手动指南；
  **market 渠道用户**按手动指南切新名源或临时走 GitCode 渠道。
- **混合注册名**（迁移后预期态）：老用户注册名恒为旧名（宿主刷新不改写），新装用户注册新名；
  更新器凭 repoMigration 记录对两态都正确出账。若需人工解除迁移记忆：删除运行目录
  `plugin-update.json` 的 `repoMigration` 键（重注册市场无效）。
- **渠道分支只进不退**：E 步清单写坏不能强推回滚，只能以远端 tip 为父写修正提交（repo-workflow.md §2）。
- **镜像落后**：GitHub 段为唯一事实源，GitCode 段滞后记录「待授权同步」，不阻塞。
- **反向改名**：同样需要明确批准，不通过新建仓库「修复」。

## 6. 改名后 48 小时监控清单（建议）

旧名重定向可用性探测（web 一次、`gh api` 一次、`git ls-remote` 一次——GitHub 不提供命中统计，
只能自测）；`plugin-update.json` 出现 `repoMigration` 的样本（自有设备 + 反馈）；icon CDN 新旧
URL 状态；用户侧两条 RENAME_SUSPECT 文案任一出现（「GitHub Release 资产来源或大小无效」/
「GitHub 渠道清单下载源与注册仓库或版本不一致」，plugin-updater.cjs）；market 渠道用户答复口径=
§3「部分依赖宿主行为」行 + 手动切换指南。

## 7. 与验收矩阵的对应（映射快照；ID 定义见工作包 tests/acceptance-matrix.csv）

M01 身份冻结（P01 五锁 + §0）、M02 历史版本能力/人工指南（§3 + user-guide 手动切换章）、
M03 重定向与伪造拒绝（plugin-release-updater 测试族 + §1 官方语义）、M04 渠道/镜像/CDN
（渠道滞后/镜像回退测试族 + §4E/§5）、M05 旧配置与禁用状态升级（配置事务/更新开关测试族）、
M06 本地发版预演（P02 证据 build/verify，无 publish）、M07 查重与审批边界（§1 查重 + 头部授权声明）。
