# 项目维护指南

面向在本仓库修改代码的 AI 助手。全文以**当前检出源码及测试**为依据，不把本地源码、其它工作树、插件缓存或正式 Release 当成同一版本。

## 核心原则

- 新增或修改行为前，先更新对应 spec；目录不存在时按需创建。先明确产品规则、状态所有者、接口和验收场景，再实现代码。
- 以当前检出的源码、架构策略为准。说明中只保留当前仓库提供的功能、命令和文件；删除功能时同步清理指令和技能中的引用。
- 定位问题时，未明确要求修改代码就先调查原因。结合源码、日志和运行时证据，区分已确认原因与待验证假设。
- 保留与任务无关的本地改动，不自行恢复已移除的模块或内部依赖。

## 0. 分层规则（path-scoped rules）

宿主引擎每会话只自动加载本文件（用户级 `~/.zcode/AGENTS.md` + 从工作目录向上找到的第一个 `AGENTS.md`，各限 100KB）：**不要在子目录新建 AGENTS.md**——工作目录落在子目录的会话会只加载它而遮蔽本文件。按路径分层的细则放 `.zcode/rules/`，不会自动加载，动手前按下表先读对应文件：

| 改动涉及 | 先读 |
|---|---|
| `quota-client.cjs`、`src/quota/*.cjs`、`scripts/build_quota.py`、`model-puller.cjs`、`src/puller/*.cjs`、`scripts/build_puller.py`、额度 chip / ⚙ 额度源面板、`zusage.py` SCNet 估算段、`tests/quota-*` | [.zcode/rules/quota.md](.zcode/rules/quota.md) |
| `overlay.js`、`src/overlay/*.js`、`scripts/build_overlay.py`、`turn-stats.js`、浮层 UI / tooltip / 展示口径 | [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md) |
| `src/overlay/00-ui-*.js`、`scripts/check_ui_consistency.py`、`scripts/ui_consistency_baseline.json`、`specs/ui-design-system.md`、`scripts/ui_lab_build.py`、`scripts/ui_visual_accept.cjs`、`docs/ui/`、`tests/speed-tooltip-host/host.html` | [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md)（并读 [specs/ui-design-system.md](specs/ui-design-system.md) 与 [docs/ui/DESIGN.md](docs/ui/DESIGN.md)） |
| 安装 / 注入 / hooks / 更新器 / 发布链 / 运行目录部署 | [.zcode/rules/install-release.md](.zcode/rules/install-release.md) |
| `pet-library.cjs`、`src/pet/*.cjs`、`scripts/build_pet.py`、`src/overlay/05-pet-*.js`、`05-pixel-mascot.js` 的第三方宠物分支、`scripts/pet_atlas_qa.py`、`tests/pet-*`、`tests/overlay-pet-*`、`tests/overlay-mascot-pet-*` | 完整契约 [specs/pet-library.md](specs/pet-library.md)；渲染端同 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md)，分发登记同 [.zcode/rules/install-release.md](.zcode/rules/install-release.md)；智能伙伴 PC4（`src/pet/08-*`..`16-*`、`src/overlay/05-pet-{anim,center,chat,companion,config,corpus-data,dialogue,env,lab-ui,menu,notify,physics,quota,semantics,ui-companion}-*.js`、`05-pixel-mascot.js` 行为/舞台接线、`inject-main.cjs` pet 段、`docs/pc4/corpus.json` 与 `scripts/build_corpus.py`）先读 [.zcode/rules/smart-pet.md](.zcode/rules/smart-pet.md) 与 specs/pc4-{architecture,behavior,dialogue,weather,ui}.md |
| `renderer_bridge.py`、窗口分栏归属、远端路由 | [.zcode/rules/bridge-remote.md](.zcode/rules/bridge-remote.md) |
| `tests/` 新增或修改测试、实机验收方法 | [.zcode/rules/tests.md](.zcode/rules/tests.md) |
| git 提交 / 分支 / worktree / PR / 并行会话协作 | [.zcode/rules/repo-workflow.md](.zcode/rules/repo-workflow.md) |
| `README*`、`docs/`、宣传图与 tour 截图 | [.zcode/rules/docs.md](.zcode/rules/docs.md) |
| 宿主引擎行为排查 / 逆向 / 引擎补丁 | [.zcode/rules/host-engine.md](.zcode/rules/host-engine.md) |
| `account-core.cjs`、`account-quota.cjs`、`inject-main.cjs` 的 account-hub 段、`src/overlay/05-account-hub-capsule.js`、`09-account-hub-settings.js`、`tests/account-hub.test.cjs`、`tests/overlay-account-hub.test.cjs` | 完整契约 [specs/account-hub.md](specs/account-hub.md)；凭据与归一化口径同 [.zcode/rules/quota.md](.zcode/rules/quota.md)，渲染端同 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md) |
| `src/market/`、`scripts/build_market.py`、`plugins/zcode-token-usage-statusbar/` 下的 `market-engine.cjs`、`extension-market.cjs`、`extension-view-market.js`、`market_mcp.py` 与 `.mcp.json` 的 `market` 服务、`tests/market-*.test.cjs`、`tests/extension-market.test.cjs`、`tests/extension-view-market.test.cjs`、`tests/test_market_mcp.py` | 完整契约 [specs/market-center.md](specs/market-center.md) 及其架构 / 数据 / 引擎 / 界面分册；长期约束与陷阱同 [.zcode/rules/market.md](.zcode/rules/market.md) |
| `specs/session-assets*.md`、`plugins/zcode-token-usage-statusbar/assets_query.py`、`tests/helpers/session_assets_*.py`、`tests/test_session_assets_fixture.py`、`tests/test_assets_*.py` | 完整契约 [specs/session-assets.md](specs/session-assets.md)（总纲），worker 与数据层见 [specs/session-assets-data.md](specs/session-assets-data.md)，宿主事实见 [specs/session-assets-host-facts.md](specs/session-assets-host-facts.md)（宿主行为先对固定版本的宿主源码核对再写入）；只读连接同 `tests/test_ro_db_uri.py` 的逐入口矩阵，分发登记同 [.zcode/rules/install-release.md](.zcode/rules/install-release.md) |

规则文件只写长期约束与陷阱；PR 号、提交哈希、发版状态、用例数等易变事实不写入任何一层。本文件与规则文件冲突时以源码与测试为准，并同步修文档。

## 1. 项目定位与环境

- 为 ZCode 显示模型速度、token 用量、上下文占比（承载于原生上下文按钮增强，状态条无此格）、套餐额度/账户余额 chip 与 Git 状态 chip。用量统计来自本地 SQLite；套餐额度另走解密凭据直查供应商接口（见 §5），两条链互不推导。
- 数据源按**宿主（host）**分层：`zcode`（默认，逐请求 `model_usage`）与 `workbuddy`（`session_usage` 上下文/credit + 会话正文逐请求用量，解析在 `wb_usage.py`）。宿主适配实现在 `zusage.py` 内（`HOST_CAPS` + `wb_*` 段 + `connect`/`resolve_host`），不改 `sync_plugin.py` 的 ZCode 分发清单；WorkBuddy 插件副本走 `scripts/sync_workbuddy_plugin.py` 独立链，不进发布包。差异与验证方式见 [docs/hosts.md](docs/hosts.md)。
- 技术栈是 Python 标准库、原生 JavaScript、Electron 主进程 CommonJS；不是 npm 前端工程。
- 桌面插件是**安装与查询渠道**，不是原生状态栏扩展：最终仍向客户端 `app.asar` 注入稳定运行目录的加载器。
- 独立安装器和插件共享注入/运行链；CLI、`/usage`、stdio MCP 可独立查询，纯 CLI 没有状态条 UI。
- 用户运行要求：Python **3.8+**，包含标准库 `sqlite3`，无额外 Python 包；桌面主要支持 Windows/macOS，Linux 有路径与权限适配，但不等于所有发行版已实机验收。
- 桌面 `.cjs` 由客户端 Electron 的 Node 环境运行，不要求用户另装 npm 依赖；从 Git 克隆源码才需要 Git。
- 开发测试需要可运行 `node:test`、`node --check` 的 Node，以及 Python；根目录没有 `package.json`、`engines` 或统一 Node 最低版本声明，不虚构 build/lint/format 命令。
- Python 3.8 是兼容目标，不代表全仓已在 3.8 运行验证；新增语法/标准库 API 要检查最低版本，不能仅凭开发机较新解释器通过就宣布兼容。

## 2. 代码地图与调用边界

| 文件/目录 | 维护职责 |
|---|---|
| `zusage.py` | SQLite 查询库、CLI、桌面 JSON 快照、常驻 JSON 行查询与带身份的远端查询；宿主适配层（`HOST_CAPS`/`resolve_host`/`connect`）、WorkBuddy 会话级数据源（`wb_*`）与**启动策略**（`detect_agent`/`agent_strategy`/`overlay_mode`/`node_candidates`） |
| `usage_stats.py` | 统计/速率公共计算库：`MIN_GEN_MS`/`MAX_GEN_MS`、`round1`、`hides_reasoning`、生成窗口计算 `row_gen_ms` 与「首块即落章」provider 斜率判定 `query_first_token_covers`，供 `zusage.py` 与 `token_rate.py` 共用 |
| `wb-overlay.cjs` | WorkBuddy 的 CDP 浮层注入器（`agents.workbuddy.overlay=cdp` 时由 MCP 启动拉起）：连 `--remote-debugging-port`，在 `.cr-input-container` 末尾注入整行状态条（分段按输入框宽度均摊：`.it` 用 `flex:1 1 auto` 等比吃满剩余宽度、首末**可见**段由脚本打 `.first`/`.end` 贴边，窗口拉宽/收窄时整行自动跟随；分段悬停信息卡：速度卡柱状图/档位/口径；右侧 ⓘ 完整详情 + ⚙ 设置面板——显示项/排布/中文单位存 localStorage `zusagewb.prefs`；12s 无更新标灰）；**改 PAGE_SCRIPT 必须同步升 PAGE_VERSION**，否则运行中的页面会按「已是最新」复用旧脚本；页面侧用 MutationObserver 自愈宿主重渲染，顺序靠 flex order 而非反复 appendChild，数据来自 `zusage.py serve`；ZCode 不走这里（asar 注入不变） |
| `usage_mcp.py` | stdio JSON-RPC MCP；调用 `zusage`，提供 `token_usage(scope)` |
| `token_rate.py` | 逐问速率、提问身份守卫与会话累计查询（根目录与插件副本同源同步） |
| `scripts/check_ui_consistency.py` / `scripts/ui_consistency_baseline.json` | UI 一致性静态棘轮（Python 标准库、3.8+，规格 specs/ui-design-system.md §7）：扫描桌面分片、扩展两页、WorkBuddy、移动自有 UI 的散落颜色 / 字号 / 字族 / 高层级 / 内联 SVG / 全局选择器，按「文件 × 规则 × 指纹」对照基线，新增即失败、不许跨文件抵消；`--update-baseline` 只许收敛，第一版基线与规则升级后的重生成只走 `--write-baseline --from-root <基线提交的干净导出目录> --base-sha <SHA>`；基线与 checker 的每次变更需独立 review |
| `token_pricing.py` | 模型单价表（models.dev 内置 326 条 + 12h 运行时同步）与预估费用计算（本库口径：input 已含 cache，output 已含思考）；快照 `cost_usd`/`fx` 生产方 |
| `overlay.js` / `src/overlay/` / `scripts/build_overlay.py` | 桌面浮层、设置、tooltip、子代理明细、套餐额度 chip、Git 状态 chip、模型选择器峰谷倍率徽标及速率展示、⚙「ZCode 增强」分区（v582 起，首项=队列卡住自动执行：宿主 auto-drain 卡住时按窄口径代点队首「立即」；v583 起聚合后台标识/双转圈/平滑光标/项目图标/完整路径/命令中心加宽七项原通用区开关，specs/zcode-enhance-queue-autorun.md）；`src/overlay/00-*.js`..`12-*.js`（
86
 个模块，v636 起含 `05-usage-chart-{core,view}.js` 模型图表两分片（specs/stat-model-chart-migration.md）、v642 起图表支持 source 拆分与用量/缓存/思考系指标（specs/stat-inspector-3.md）； 智能伙伴为 Pixel Companion 4.0（PC4，V2 单一权威、V1 行为链已删除）：`05-pet-{anim,center,chat,companion,config,corpus-data,dialogue,env,lab-ui,menu,notify,physics,quota,semantics,ui-companion}-*` 二十二个分片，规格 specs/pc4-{architecture,behavior,dialogue,weather,ui}.md、细则 [.zcode/rules/smart-pet.md](.zcode/rules/smart-pet.md)；v509 起 v509 起 `00-ui-a-tokens-and-icons.js` 为设计 Token / 图标 / 层级注册表，v513 起 `00-ui-b-primitives.js` 浮层公共原语与 `00-ui-c-formatters.js` 格式化纯函数层，规格 specs/ui-design-system.md；v510 起 `05-project-icons-glyph.js`/`05-project-icons-registry.js`/`05-project-icons-store.js`/`05-project-icons-ui.js` 本地项目自定义图标，specs/project-custom-icons.md；`05-quota-detail-core.js` 纯逻辑与 `05-quota-detail-dialog.js` 弹框（套餐额度消耗明细，specs/quota-usage-details.md，v514）；`05-usage-detail-core.js` 纯逻辑、`05-usage-detail-dialog.js` 弹框与 `05-usage-detail-export.js` 导出纯函数（统计详情中心，specs/usage-detail-center.md 等）；`04-` 前缀七文件：词包 `04-rotator-builtin-packs.js` + 速度 V3 `04-speed-v3-core/charts/heat/view/wire.js` 五分片 + `04-status-rotator-data.js`，另有 `05-project-open-folder.js` 项目菜单「在 Finder 中打开」、`05-project-icons-{glyph,registry,store,ui}.js` 本地项目自定义图标（v510，specs/project-custom-icons.md）、`05-enhance-context-core.js`/`05-enhance-context-collect.js` 提示词增强会话上下文（纯逻辑/点击时一次有界采集，specs/prompt-enhance.md，v521）；`05-pet-client.js` / `05-pet-library-ui.js` / `05-pet-sprite.js` 宠物素材库的渲染端客户端、「我的宠物」卡与弹框、Codex 图集 V1/V2 适配器（v554，specs/pet-library.md；actor 接线在 `05-pixel-mascot.js`）与资源中心的 10 个进程级分片——`05-perf-observe.js` 只读性能观测、`05-perf-patch-registry.js` 补丁登记还原、`05-perf-patches.js` 9 常规 + 5 实验补丁（stormGuard 为 v570 新增，specs/perf-patches.md）、`05-resmon-registry.js` 指标注册表/配置 v2、`05-resmon-report.js` 诊断报告/A-B 模板、`05-resmon-settings.js` 五分类设置、`05-resmon-store.js` 共享 store、`05-resmon-tooltip.js` 六 Tab Tooltip、`05-resmon-topbar.js` 顶部组件、`05-resmon-zz-boot.js` 门面入口（specs/resource-performance-center.md），均按字典序落在 `06-instance-*` 之前，字典序加载）；另有 `05-task-background-running.js` 任务侧栏「后台运行中」动态标识——v512，specs/task-background-running-badge.md，排在 `05-status-rotator-runtime.js` 之后，顶层零副作用、另有 `05-quota-auto-resume.js` 套餐限额恢复自动续跑（v603，默认关、关闭零足迹，specs/quota-auto-resume.md，进程级单例观察器）；与 `05-chat-error-retry.js` 聊天报错（1302 速率限制横幅）自动重试倒计时（v628，默认关、关闭零足迹，specs/chat-error-auto-retry.md）；`05-market-settings.js` ⚙「市场行情」设置分区（v635，行情配置走运行目录 `market-config.json`、经主进程 `market-config-*` 动作读写，specs/market-settings-panel.md）；`05-event-reducer-core.js`/`05-event-reducer-wire.js` 事件归约器与旁路接线（原 v636 撞号合并顺延 v644，RaxBox Foundation Phase II S05，specs/raxbox-foundation.md §3.4，opt-in `zusage3.evSpeed`、顶层零副作用、无定时器；v645 起 ⚙「ZCode 增强」分区开关行与生命周期接线，specs/raxbox-foundation.md §3.6）；其余进程级分片同由 `spawnInstance` 末尾幂等启动为模块化分片源码，经零依赖 `scripts/build_overlay.py` 拼接产出单文件 `overlay.js`（仓库仍提交完整 `overlay.js` 以免除用户安装期构建步骤）；旧油猴脚本的 overlay 提取锚点（`/*zm-cell-css*/`、`/*zm-band-css*/`、`/*zm-band-css-light*/`、`/*zm-show-rows*/`、`/*zm-ico:*/`）已随 v378 清理删除；当前油猴脚本构建直接内嵌完整 overlay，见 specs/mobile-userscript-build.md |
| `mobile-relay.cjs` | 主进程热换模块（inject-main 经 `initMobileRelay` 挂载）：常驻 `zusage.py serve` 查询与官方中继 rpc-frame 快照推送（编码/分片/心跳/去重），供 `zcode.z.ai/remote` 页面油猴接收端渲染；速度主数字等口径与桌面状态条同源（specs/mobile-relay.md）。统计刷新由本地 DB 事件、数据心跳和远端周期查询驱动，收到同桥 `zuUp` 配置后才查询与推送。已登记共享分发清单（`sync_plugin.py` 的 `FILES`）。 |
| `src/mobile/` / `scripts/build_mobile_userscript.py` | 移动端远程控制页面所用油猴脚本的传输/校验/偏好握手/诊断分片；构建时内嵌桌面完整 overlay，输出 `zusage-mobile.user.js` 正式版与 `zusage-mobile.debug.user.js` 调试版到 `dist/`（或 `--out-dir` 指定目录）。两份产物**不入库**：随正式 Release 作为资产分发（`release_tool.py publish` 自动构建并上传），`@downloadURL`/`@updateURL` 指向 `releases/latest/download/` 的同名资产；不进插件 ZIP 或稳定运行目录。调试面板只在调试版创建；桌面状态条、设置和 tooltip 均直接复用，不提取或复制 CSS/图标子集（specs/mobile-userscript-build.md） |
| `turn-stats.js` | 渲染进程统计行 tracker：历史轮记录、运行中子代理身份透传 |
| `scripts/resmon_live_accept.cjs` / `scripts/resmon_fixture_accept.sh` / `scripts/resmon_fixture_feed.cjs` / `scripts/resmon_fixture_shots.py` | 资源中心验收工具（QA 用，非分发清单成员）：真机 42 场景验收（只截插件区域、真机不发任何按键、`restore()` 逐字节核对并重试）、无头夹具全量（同一脚本，`--allow-esc --allow-patches`）、分场景截图；补丁安装链只经 `--allow-patches` 在隔离实例 / 夹具上跑，不装进用户正在用的会话。另有只读探针 `resmon_live_probe.cjs` / `resmon_leak_probe.cjs` / `resmon_sampler_cost.cjs`（A/B、泄漏、采样器开销）；`scripts/resmon_live_actions.cjs` 在给定端口验主进程白名单动作（默认零副作用，`--allow-writes` 才跑会落盘的几个），`scripts/resmon_post_restart_watch.py` 守候 ZCode 重启后自动跑它（结果落 `dist/resmon-accept/main-process/`，`dist/` 不入库） |
| `renderer_bridge.py` | 渲染桥：按客户端版本指纹（HOST_TARGETS 登记 + derive 推导）向 SessionPane 节点写 scope 身份属性 |
| `inject-main.cjs` | 主进程加载、窗口/工作区 IPC、查询泵、文件监听、快照推送、受限写操作、十个子模块热换循环，以及账号管家的动作白名单、切换受理与退出接线（account-hub 段）与行情设置的读写动作 `market-config-get/set/reset`（运行目录 `market-config.json`，随插件状态通道推送，specs/market-settings-panel.md）；与 `account-core.cjs`、`account-quota.cjs` 同为冷文件 |
| `account-core.cjs` / `account-quota.cjs` | 账号管家的数据面与额度面（多账号快照、身份指纹、登录通道、短时令牌缓存；按登录通道查各账号套餐额度并归一化），由 `inject-main.cjs` 顶层 `require`，冷文件；加载期零文件 I/O，解密与归一化复用 quota-client 的导出；规格 specs/account-hub.md |
| `install.py` | 独立安装/卸载、运行文件、配置、独立 MCP 与 `/usage` 注册 |
| `patch_install.py` | 统一 app.asar 安装/卸载；loader 与中继 stash/uplink 使用同一入口、同一 stage 和一次替换；提供 install/remove/check，自检、归档校验与待替换处理（specs/asar-install.md）；完整安装经可选 `extra_modify` 钩子把渲染桥并入同一次重打包，待替换包摘要边写边算、同一次持锁内复用校验（specs/asar-single-transaction.md） |
| `pending_zip_patch.py` | macOS pending 更新包清理自愈（v339/issue #298）：按改写账本 sha256 对账删除旧版预注入改写的 pending zip（宿主自动重下官方包）；无记录 zip 绝不碰，update-info.json 恒不读写（宿主缓存有效性判据）。旧「Squirrel 取包前改写预注入」已废除——改写改变包大小，与 MacUpdater 本地代理按下载完成时固化的官方 Content-Length 拉流冲突，导致更新静默失败 |
| `install_monitor.py` | 重启提醒、加载诊断和 Windows 待替换收尾 |
| `plugin-updater.cjs` / `plugin-release.cjs` | 宿主插件更新调度、正式 GitHub Release 与渠道校验、更新日志（Release 说明）拉取与缓存 |
| `plugin-storage.cjs` | 按宿主存储解析用户级插件库存/缓存，不假设固定 HOME |
| `quota-client.cjs` / `src/quota/` / `scripts/build_quota.py` | 套餐额度客户端（主进程，热换）：解密宿主 OAuth 凭据（`enc:v1`/`enc:v2` 双信封按宿主语义重写实现，v2 密钥在 OS 凭据库，见 [.zcode/rules/quota.md](.zcode/rules/quota.md)）直查 BigModel/Z.ai monitor 端点及多厂商额度/余额接口，归一化窗口/退避/冻结/epoch 竞态，凭据只在内存；`src/quota/00-*.cjs`..`05-*.cjs` 为模块化分片源码，经零依赖 `scripts/build_quota.py` 拼接产出单文件 `quota-client.cjs` |
| `sysmon-client.cjs` / `src/sysmon/` / `scripts/build_sysmon.py` | 系统资源采样器（主进程，热换，v356/issue #338；由 `src/sysmon/00-*.cjs`..`05-*.cjs` 共 6 个分片经零依赖 `scripts/build_sysmon.py` 拼接生成，分发文件名与热模块登记不变）：CPU `os.cpus()` tick 差分、三平台内存口径、磁盘 `fs.statfs`+卷枚举（探测复用+超时黑名单）；订阅制双定时器轮询，帧经 `inject-main.cjs` 信任门推 `window.__zusageSysmon`；资源中心批扩展「系统 / Electron / 插件」三范围 11 指标分组调度（V2 载荷挂帧的 `v2` 成员、`app.getAppMetrics()` 单例调用、受控目录扫描、自有请求字节中继；V1 帧契约逐字保留）；契约见 [specs/statusbar-system-status.md](specs/statusbar-system-status.md) 与 [specs/resource-performance-center.md](specs/resource-performance-center.md) |
| `resmon_tool.py` | 资源监控与性能优化中心的只读体检 CLI（`/resource-monitor` 命令背后）：`status/report/benchmark/restore` 四子命令；真实采样经 `node -e` 调运行目录或包内 `sysmon-client.cjs`（子进程超时 ≤20s），全程只读、不读凭据、输出路径脱敏为文件名，stdout 报表、stderr 诊断；Python 3.8 兼容 |
| `model-puller.cjs` / `src/puller/` / `scripts/build_puller.py` | 自定义供应商模型列表、思考档位拉取写回与提示词增强（共源 `resolveHostQuotaPaths`）；`src/puller/00-*.cjs`..`03-*.cjs`（4 个模块）为模块化分片源码，经零依赖 `scripts/build_puller.py` 拼接产出单文件 `model-puller.cjs`（主进程，热换） |
| `pet-library.cjs` / `src/pet/` / `scripts/build_pet.py` | 宠物素材库（主进程，热换，v554）：三画廊安装命令与链接的解析分类（结果只是 typed plan，永不执行）、受限下载（Node https + 自定义解析绑定防重绑定，逐跳重验）、SHA-256 / 尺寸 / 真实解码逐项校验、ZIP 与图片头部的安全解析、`~/.zcode/zusage-pets/` 内容寻址代际库与配置 CAS、计划令牌 / 任务取消 / 分块推送；`src/pet/00-*.cjs`..`16-*.cjs`（17 个模块：07 内置素材，08–10 陪伴配置/存储/协调器，11 通知，12 环境，13 聊天，14–15 受信动画扩展及其内嵌图集，16 语料数据——`docs/pc4/corpus.json` 唯一源经 `scripts/build_corpus.py --check` 生成双端数据片）经零依赖 `scripts/build_pet.py` 拼接生成 `pet-library.cjs`；唯一内置素材「智谱娘 · 小谱」（v558，维护者授权）内嵌于 `07-builtin-asset.cjs`（SHA-256 钉死、默认不启用），素材边界见 specs/pet-library.md「素材范围与许可」 |
| `engine-patch.cjs` | 宿主引擎 bundle 白名单补丁（主进程，热换）：prologue 是两段——自动压缩阈值 hook 与请求抓包 hook（默认关闭，运行目录 `req-capture.json` 开启；只落 system 与工具 schema） |
| `plugins/zcode-token-usage-statusbar/extension-main.cjs` / `extension-view-*.js` | ZCode 原生扩展（扩展进程）：CommonJS 入口负责激活、焦点会话追踪、视图与工具注册、弹层唤起请求文件桥（主桥 `open-ext-view` 动作）与抓包开关；两张自包含沙箱页面的**内容是 HTML**，放插件顶层并以 `.js` 命名只为兼容在野旧版解包器的放行规则——扩展新增文件只能落顶层 `.py/.cjs/.js` 或 `hooks/*.py`、`commands/*.md`，不要为它放宽 `release_unpack.py`（规格 specs/context-insights-extension.md §5.3） |
| `src/market/` / `scripts/build_market.py` / `plugins/zcode-token-usage-statusbar/market-engine.cjs` | 市场行情引擎（原生扩展宿主内单例，不经 asar 注入）：`core`（常量 / 错误码 / 类型 / 时间 / 资产目录）、`transport`（白名单 / DNS 守卫 / 受限 HTTP / 解码）、`providers`（准入登记与新浪 / 腾讯 / 东财 / 金十适配）、`services`（缓存 / 熔断 / 预算 / 调度 / 路由 / 门面 / 指标）、`gateway`（本机套接字一次性网关，MCP 与 peer 实例共用）、`lifecycle`（owner 选举 / 装配 / 命令行 / 导出）六层按固定顺序拼接为插件目录内的 `market-engine.cjs`；**产物只在插件目录**，不进 `FILES` 与运行目录；加载期零副作用；缺省关闭，数据源准入 fail-closed（未准入的源不注册、不路由、不发请求，用户不能覆盖）。引擎只在 POSIX 上运行：Windows 上不启动（`platform-unsupported`，架构分册 §5.8）。规格 specs/market-center.md |
| `plugins/zcode-token-usage-statusbar/extension-market.cjs` / `extension-view-market.js` / `market_mcp.py` | 市场行情的原生扩展挂载（配置归一、芯片文案 40/200、视图桥 18 个动作、凭据不回显）、自包含沙箱页面，以及默认关闭的第二个 `.mcp.json` 服务 `market`（7 个只读工具，经网关访问引擎，引擎侧另有一道门） |
| `runtime_lock.py` / `release_unpack.py` | 跨进程锁、配置事务/可信同步、受限次数临时文件/目录（`bounded_mkstemp`/`bounded_tempdir`，防 Windows ACL 无限挂起）、安全 ZIP 解包 |
| `sync_plugin.py` / `release_tool.py` | 根源码副本同步、`overlay.js`/`quota-client.cjs`/`model-puller.cjs` 的构建联动及 6 处分发清单一致性校验（`check_manifests` / `--verify-manifests`）；确定性发布包构建、校验、发布预演/发布 |
| `plugins/zcode-token-usage-statusbar/` | 两份 manifest、`.mcp.json`、命令、技能、hooks、专有安装/更新/提醒入口与共享副本 |
| `plugins/workbuddy-token-usage/` | WorkBuddy 专用构建（`.codebuddy-plugin/plugin.json` 内联 mcpServers + `/usage`，**不含 hooks/asar 链**），`usage_mcp.py`/`zusage.py`/`token_pricing.py` 为 `scripts/sync_workbuddy_plugin.py` 生成的副本；安装用 `scripts/install_workbuddy_plugin.py`（WorkBuddy 运行中时其 CLI 抢不到固定端口） |
| `plugins/zcode-token-usage-statusbar/assets_query.py` | 会话资源中心的只读数据层与常驻 worker（stdio JSON 行；Python 标准库、3.8+；插件目录直跑，不进运行目录）：输入是扩展进程给出的已授权成员会话清单，只读本地 CLI 库里 `type = "file"` 的 part 行，归类 / 去重 / keyset 分页并按预算解码 artifact 容器与内嵌附件；库路径与只读连接复用 `zusage.zcode_db_path` / `_open_ro_strict`，不写文件、不起定时器（规格 specs/session-assets-data.md） |
| `tests/` / `docs/` | 隔离回归（含 `tests/helpers/overlay-extract.cjs` 统一 `overlay.js`/`inject-main.cjs` 切片助手与 `tests/helpers/py_test_support.py` Python 公共测试夹具）、宿主 CLI 沙箱/交互演示；使用、设计、维护及宣传资料 |

本检出包含 `usage_stats.py`、`src/overlay/`、`scripts/build_overlay.py`、`src/quota/`、`scripts/build_quota.py`、`src/puller/`、`scripts/build_puller.py`、`src/pet/`、`scripts/build_pet.py`、`pet-library.cjs`、`src/mobile/`、`scripts/build_mobile_userscript.py`、`mobile-relay.cjs`、`turn-stats.js`、`renderer_bridge.py`、`renderer_live_check.cjs`、根目录 `token_rate.py`，以及 WorkBuddy 链的 `wb_usage.py`、`wb-overlay.cjs`、`scripts/install_workbuddy_plugin.py`、`scripts/sync_workbuddy_plugin.py` 与 `plugins/workbuddy-token-usage/`；中继归档补丁由 `patch_install.py` 维护；不要从其它工作树补出本检出不存在的架构。

关键调用链：
- 桌面入口以绝对 `file://` 动态 `import` 引入 `inject-main.cjs`；主桥调用 Python，监听数据库及 WAL 变化，按窗口推送快照给 `overlay.js`。
- 渲染端通过宿主会话/工作区 IPC 与本项目 scope 上报维持窗口和分栏身份；查询请求为 `{sids, scopes: [{sid, workspaceIdentity}]}`，响应 `recent` 携带 `workspace_identity`。
- 工作区/任务 IPC、活动 SID IPC 与配置/更新写操作的校验不同；不能概括全部桥接同等可信，写操作保留本地窗口验证和固定动作白名单。
- MCP 与 CLI 使用查询库；插件 `.mcp.json` 经宿主预置 `zcode-python` 直接拉起包内 `usage_mcp.py`，不是统一 `run.py` 入口。
- `hooks/session-start.py` 负责运行文件同步、更新/自动安装（恒开）与故障提示；正常安装/待重启不再注入会话文字，由 ⚙ 齿轮红点承载（v172）；`hooks/prompt-submit.py` 记录本会话提问时间并注入「上一条回复」背景行，**不再向模型下达统计指令**——逐问统计行由前端确定性渲染（依赖 renderer 桥），会话末尾经主桥 `turn-text` 通道调用包内 `token_rate.py --turn --current` 回推富文本；子代理窗格（`sess_subagent_*` 只读分栏，v458）由 03 分片的伪 owner 观察器认领，请求带页面轮号走 `--turn-ref`（specs/subagent-turn-stats-line.md）。
- 专有入口是 `overlay_install.py`、`plugin_auto_update.py`、`restart_notice.py` 等；改变 hook 返回值应检查宿主 CLI 契约，不以手工执行代替自然事件验收。`overlay_install.py doctor` 是只读体检（`/zusage-doctor` 背后就是它，specs/zusage-doctor.md）：只读取各模块的既有判定并给出修法，安装已排定时不再建议重跑安装。

## 3. 源文件、副本与正在运行的文件

- `sync_plugin.py` 的 `FILES` 是共享分发清单（根目录是源，以脚本内定义为准）：
  `usage_mcp.py`、`zusage.py`、`patch_install.py`、`install_monitor.py`、`inject-main.cjs`、`account-core.cjs`、`account-quota.cjs`、`account-remote.cjs`、`python-runtime.cjs`、`plugin-updater.cjs`、`plugin-release.cjs`、`plugin-storage.cjs`、`quota-client.cjs`、`model-puller.cjs`、`engine-patch.cjs`、`mobile-relay.cjs`、`sysmon-client.cjs`、`pet-library.cjs`、`release_unpack.py`、`runtime_lock.py`、`usage_stats.py`、`turn-stats.js`、`overlay.js`、`token_rate.py`、`renderer_bridge.py`、`token_pricing.py`、`pending_zip_patch.py`、`resmon_tool.py`。
- **桌面 `overlay.js`、`quota-client.cjs`、`model-puller.cjs`、`sysmon-client.cjs` 与 `pet-library.cjs` 模块化源码约定**：`src/overlay/00-*.js`..`12-*.js`（
86
 个模块，v579 起 智能伙伴为 Pixel Companion 4.0（PC4，V2 单一权威、V1 行为链已删除）：`05-pet-{anim,center,chat,companion,config,corpus-data,dialogue,env,lab-ui,menu,notify,physics,quota,semantics,ui-companion}-*` 二十二个分片，规格 specs/pc4-{architecture,behavior,dialogue,weather,ui}.md、细则 [.zcode/rules/smart-pet.md](.zcode/rules/smart-pet.md)；v509 起 v509 起 `00-ui-a-tokens-and-icons.js` 设计 Token / 图标 / 层级注册表与 v513 起 `00-ui-b-primitives.js` 浮层公共原语、`00-ui-c-formatters.js` 格式化纯函数层按字典序紧随 `00-boot-state-i18n.js` 加载、顶层零副作用，规格 specs/ui-design-system.md；v510 起 `05-project-icons-glyph.js`/`05-project-icons-registry.js`/`05-project-icons-store.js`/`05-project-icons-ui.js` 本地项目自定义图标，specs/project-custom-icons.md；`05-quota-detail-core.js` 纯逻辑与 `05-quota-detail-dialog.js` 弹框（套餐额度消耗明细，specs/quota-usage-details.md，v514）；`04-` 前缀七文件——词包纯数据、速度 V3 五分片（`04-speed-v3-{charts,core,heat,view,wire}.js`，v384 生成速度 Tooltip V3，规格 specs/speed-tooltip-v3.md）按字典序插在词包与 `04-status-rotator-data.js` 之间加载；`05-project-open-folder.js`（v486 项目菜单「在 Finder 中打开」）、`05-project-icons-{glyph,registry,store,ui}.js`（v510 本地项目自定义图标，specs/project-custom-icons.md）、`05-enhance-context-core.js` 与 `05-enhance-context-collect.js`（v521 提示词增强会话上下文的纯逻辑与采集，specs/prompt-enhance.md）与资源中心的 10 个进程级分片（`05-perf-*` 三片 + `05-resmon-*` 七片，specs/resource-performance-center.md）按字典序排在 `05-status-rotator-runtime.js` 之前、`06-instance-*` 之后不落——它们都在 `06-instance-dom-and-styles.js` 开启实例闭包之前；`05-task-background-running.js`（v512 任务侧栏「后台运行中」动态标识，specs/task-background-running-badge.md）排在 `05-status-rotator-runtime.js` 之后，同样落在实例闭包之前，顶层零副作用、由 12 分片 `spawnInstance` 末尾幂等启动；`05-quota-auto-resume.js`（套餐限额恢复自动续跑，默认关 `zusage3.autoResume`、⚙「ZCode 增强」分区首位，specs/quota-auto-resume.md）同样零副作用启动；`05-chat-error-retry.js`（聊天报错自动重试，默认关 `zusage3.errRetry`、间隔下拉 `zusage3.errRetryMin` 1/3/5/10/15/30 分钟，specs/chat-error-auto-retry.md）同样零副作用启动；`05-market-settings.js`（v635 ⚙「市场行情」设置分区，进程级、零副作用、无定时器，配置经主进程 `market-config-*` 读写运行目录 `market-config.json`，specs/market-settings-panel.md）同样零副作用启动；`05-event-reducer-core.js` 纯归约器与 `05-event-reducer-wire.js` 旁路接线（原 v636 撞号合并顺延 v644；v645 起 ⚙ 开关行与生命周期接线，specs/raxbox-foundation.md §3.4/§3.6，opt-in `zusage3.evSpeed`）同样零副作用启动；`05-account-hub-capsule.js`（v536 账号管家顶栏胶囊与轻面板，外层单例：首个启用帧才建 DOM、对账拍走 `createVisibleInterval`、全部文案经 `L()`，specs/account-hub.md）与 `09-account-hub-settings.js`（⚙ 账号管家分区，实例级）同样零副作用启动；`VERSION` 与多行代际台账位于 `src/overlay/06-instance-dom-and-styles.js`）、`src/quota/00-*.cjs`..`05-*.cjs`（8 个模块，含 `05-auto-reset.cjs` 自动使用重置卡的纯函数层（specs/auto-reset-card.md）与 `05-quota-detail.cjs` 套餐额度消耗明细数据面）、`src/puller/00-*.cjs`..`03-*.cjs`（4 个模块）、`src/sysmon/00-*.cjs`..`05-*.cjs`（6 个模块）与 `src/pet/00-*.cjs`..`16-*.cjs`（17 个模块）分别是 `overlay.js`、`quota-client.cjs`、`model-puller.cjs`、`sysmon-client.cjs` 和 `pet-library.cjs` 的模块化分片源，由零依赖脚本 `scripts/build_overlay.py`、`scripts/build_quota.py`、`scripts/build_puller.py`、`scripts/build_sysmon.py` 与 `scripts/build_pet.py` 拼接生成根产物（`build_overlay.py` 同时校验 `_CLOSURE_ANCHORS` 跨分片闭包符号表）；仓库内仍同时提交拼接后的完整单文件产物及其 `plugins/zcode-token-usage-statusbar/` 副本，保证用户直接从 GitHub 市场安装、Release 包安装或 `git clone` 独立安装时**无需执行任何构建步骤**。修改桌面浮层、额度客户端、模型拉取或资源采样代码时，必须优先修改 `src/overlay/`、`src/quota/`、`src/puller/` 或 `src/sysmon/` 下的对应分片，再运行 `python3 sync_plugin.py`（会先构建桌面、额度、模型拉取与采样器产物，再同步既有插件副本；直接改生成文件会被对应分片覆盖）。
- **油猴脚本产物不入库**：两份 `.user.js` 在 `.gitignore`，任何提交都不含它们，普通功能提交（包括修改桌面 overlay）不构建、不升 `@version`。`sync_plugin.py` 与其 `--check` 不处理油猴脚本。构建器默认输出到 `dist/`（`--out-dir` 可改），`--check [--out-dir]` 只读核对指定目录的产物。正式发版时递增 `src/mobile/00-meta.js` 的 `@version` 并随 `release: vX.Y.Z` 提交，产物由 `release_tool.py publish` 自动构建并随插件 ZIP、`release-manifest.json` 一起上传为 Release 资产（用户经 `releases/latest/download/` 安装与更新）。油猴脚本不进插件分发清单，见 [油猴脚本构建规格](specs/mobile-userscript-build.md)。

- **6 处分发清单统一校验**：`sync_plugin.py` 维护 `FILES`、`PLUGIN_ONLY_FILES`、`STANDALONE_RUNTIME_FILES`、`PLUGIN_RUNTIME_FILES`、`COLD_FILES`、`RESTART_HASH_FILES`、`RELEASE_PLUGIN_FILES`、`RELEASE_ZIP_FILES` 派生集合，并在 `sync_plugin.py`、`--check`、`--verify-manifests`（以及 `test_plugin_package.py`）中通过 `check_manifests()` 自动核对 `release_tool.py`、`release_unpack.py`、`install.py`、`overlay_install.py`、`restart_notice.py`、`plugin-updater.cjs` 的兜底冷清单与两份 `plugin.json` 的 `packageLayout.files`。共享文件先改根源码，再同步插件副本；清单外的插件入口、hooks、命令、技能和 manifest **不是生成文件**，应直接维护。新增分发文件须同步的全部登记处见 [.zcode/rules/install-release.md](.zcode/rules/install-release.md)。
- 共享文件（或 `src/overlay/*.js`、`src/quota/*.cjs`、`src/puller/*.cjs`）修改后在仓库根运行：

```bash
python3 sync_plugin.py
python3 sync_plugin.py --check
```

- 上述命令只同步**仓库插件副本**，不更新宿主安装缓存或稳定运行目录。
- 标准运行目录是 `~/.zcode/zcode-token-usage-statusbar/`；插件缓存由宿主管理且可能自定义。`--dev` 可让独立安装直接引用仓库，不能移动该仓库。
- 本地市场仍依赖登记的来源目录，不自动 `git pull`；不要一概建议安装后删除 clone。
- **插件到稳定运行目录的同步**有 hash 基线/mtime 热修保护；根 `install.py` 的运行文件复制是直接覆盖，不能承诺同等保护。首次注入、路径变化或 `inject-main.cjs`、`account-core.cjs`、`account-quota.cjs`、`account-remote.cjs`（冷文件）变更需完全退出并重启；十个主进程子模块（quota/updater/release/storage/model-puller/engine-patch/sysmon/mobile-relay/python-runtime/pet-library/python-runtime/fastfetch-manager）自热换循环合入起随 mtime 轮询零重启生效（旧版 loader 上仍需重启）；可热更新文件也须确认实际加载路径。

### 每次改码后的自动热重载（必做）

每轮代码修改完成后，助手必须在**同一轮任务内主动执行适用的同步、部署与热重载验收**，不等用户再次要求；不是每保存一次文件就部署。仅修改文档（含本文件）、测试或宣传素材时不部署，远端与 MCP 也不能套用桌面热重载流程。

- **不要把“尚未确认加载路径”直接当作交付终点**：应继续检查 asar 注入入口、客户端进程及运行目录来源基线，能安全核实时就在同一轮部署；只有证据确实不足、存在受保护差异或权限限制等无法自行解决的阻碍时，才停止并明确列出阻碍和未部署文件。仓库测试通过或插件副本同步不等于已部署；仅重启客户端也不能让尚未部署的源码生效。要求用户完全重启之前，必须先确认对应冷文件已安全部署到实际加载目录；否则明确说明尚未部署及阻碍，不把重启当作部署替代。交付时逐文件区分「仓库／插件副本已同步」「运行目录已部署」「热重载已验证」和「冷文件待重启」，不把任何一种状态冒充另一种。

1. **先检查，再同步仓库副本。** 按改动范围执行语法检查与相关回归，未通过不部署。共享文件执行本节的 `python3 sync_plugin.py` 与 `python3 sync_plugin.py --check`；同步会扫描整个共享清单，须先核对既有差异，不能把并行会话未完成、未验证的改动一并部署。
2. **核实当前加载位置。** 以目标客户端实际加载的 `inject-main.cjs` 路径为准，结合 asar 入口引用与当前进程启动信息核实，不默认仓库、插件缓存和稳定运行目录是同一份。`--dev` 已直接加载本次修改的源码目录时无需重复复制。尊重显式 `hot_reload:false`，不为触发热更擅自改配置。
3. **安全部署本次改动。** 写入前比较运行文件、来源基与本次修改，保留运行目录热修和其它会话改动，禁止整目录覆盖或借重装绕过保护。`overlay_install.py sync` 是全名单可信同步、没有单文件参数，仅在来源身份匹配且所有待同步差异均属本次已验证范围时使用。需要选择性开发部署时，按 [.zcode/rules/install-release.md](.zcode/rules/install-release.md) 先备份为 `.pre-<原因>-<时间戳>`，只将已确认可安全更新的文件经同目录临时文件、语法检查后原子替换；内容变化须确保 mtime 也变化。出现 `preserved`、来源身份不符、运行目录领先或并行写入冲突时，停止相关文件部署并说明，不强制覆盖。选择性开发部署用 `python3 -B scripts/deploy_hot.py`：先带 `--dry-run` 看甄别结果，再去掉它并带 `--reason <原因>` 部署；脚本按上述纪律做基线甄别、备份、语法检查、写前写后比对与热重载取证，被保护的文件原样报告、没有强制覆盖（契约见 [specs/dev-loop-speed.md](specs/dev-loop-speed.md)）。
4. **按生效类型触发。**
   - `overlay.js`、`turn-stats.js`：部署到实际加载目录后，由主桥按 mtime 轮询检查（`hot_reload` 显式 `true` 时 2 秒、缺省 5 秒、显式 `false` 关闭），任一变化即整体重注入，不刷新页面或重启客户端冒充热重载。
   - `zusage.py`：同一轮询发现变化后自动重启已有常驻 Python（若单独修改被导入的 `usage_stats.py` 或 `token_pricing.py`，因主桥仅监听 `zusage.py` mtime，须连带更新运行目录 `zusage.py` mtime 或确认常驻进程已重启）；未启动常驻进程时，下一次启动读取新代码。
   - 十个 .cjs 子模块 `quota-client.cjs`、`model-puller.cjs`、`plugin-updater.cjs`、`plugin-release.cjs`、`plugin-storage.cjs`、`engine-patch.cjs`、`sysmon-client.cjs`、`mobile-relay.cjs`、`python-runtime.cjs`、`pet-library.cjs`、`python-runtime.cjs`、`fastfetch-manager.cjs`：部署后由 loader `hotReloadMainModules` 在同一 mtime 轮询内热换（语法预检→dispose→清 require.cache→按依赖方向重建→`_hotLoadedAt`→ack 自动销账 marker），零重启生效；旧版 loader（未含热换循环）上仍需完全重启。`inject-main.cjs` 自身与首次注入、加载路径、asar 桥补丁变化：不能热重载，只记录并报告待完全重启，不自行退出或重启 ZCode。关闭热重载（`hot_reload:false`）时上述文件一律回退为重启生效。
   - 其它 Python 工具按下一次相关调用／新进程生效；MCP 已导入的模块需重启对应 MCP 进程，不能把文件同步或下一次工具调用当作重新载入。
5. **验证确实生效。** 部署热文件前记录基线，部署后至少留出一个轮询周期，再检查运行证据：同一 renderer 未导航、未刷新时 `window.__zusageGen` 递增；Python 则核对常驻子进程更替及启动日志；主进程子模块热换的证据是 sync 链写入的 `.plugin-restart-required` 在一个热 tick 内被 `_hotLoadedAt` 路径自动销账（或该模块行为恢复），`__zusageGen` 只证明渲染端。**轮询本身可能被宿主窗口后台节流无限期延迟**（客户端被遮挡时部署可数十分钟不重注入，2026-11-07 实证）：部署后可 `touch` 运行目录热文件强制重触发，并以 `diag-0.json` 的 `FATAL.*` 计数字段归零/消失作为重注入证据（**前提是运行目录 `config.json` 的 `diag` 为 `true`**：缺省配置下 `diag-<n>.json` 只在启动首帧写一次，见 [specs/perf-lag-reduction.md](specs/perf-lag-reduction.md) 规则 26；拿不到 diag 时只用 `__zusageGen` 递增作证据。判定法与边界见 [.zcode/rules/install-release.md](.zcode/rules/install-release.md) §2）；未拿到归零证据前交付措辞保持「已部署、待重注入验证」。随后按 §6 验证本次目标行为，桌面 UI 优先用真机 CDP，并检查新增错误。文件 hash 一致、单条触发日志或可能滞后的 `diag-*.json` 均不能单独证明成功；客户端未运行、通道不可用或受保护而未部署时，如实标记「未触发／未验证」，不得声称热更完成。

## 4. 开发与兼容性约定

- 保持修改聚焦，沿用现有原生代码与注释密度；不为统一风格引入框架、依赖或大规模重构。
- 新增/调整宿主时：能力差异写进 `HOST_CAPS`（快照随 `caps` 下发），取不到的指标按「不可用」降级而不返回 0 假值；宿主判定为显式参数/env/config 优先，无显式配置时按 agent 跟随（ZCode 构建恒 zcode，WorkBuddy 构建读 workbuddy），「按库存在性」的机器探测只能经 `"host": "auto"` 显式开启——装了其它宿主不能改变 ZCode 用户已有的输出。「在哪个客户端跑」（agent）与「读哪个库」（host）是两件事，asar 自愈等安装链守卫一律判 agent、不判 host。
- Python 聚合缓存（`_cached_agg` / `_cached_project` / `_speed_history_cached` / `_cached_session`）在 `_AGG_TTL_MS` 之外按 `model_usage` 水位 `(库身份, max(rowid))` 延长（水位未变且未超 `_WM_MAX_AGE_MS` 复用，水位变即重算，计算前读取水位，内存库/无连接纯 TTL）：流式期间该表恒定，纯 TTL 会周期性整帧重算。`_cached_agg` 必须保持 `(key, fn)` 二参签名（既有测试以二参 lambda 替身），连接经 `_WmFn` 携带；新增的缓存键须带库身份（`_cached_session` 的 `(库身份, sid, kind)`、`provfbk` 即如此）；`_cached_agg` 的既有键（`scan` / `today*`）不带库身份，换库防线是水位里携带的 `dbkey`（见 `test_watermark_carries_database_identity`），勿当先例；改缓存语义同步 `tests/test_usage_watermark_cache.py`，规格见 [specs/perf-lag-reduction.md](specs/perf-lag-reduction.md)。水位是全库 `max(rowid)`，任何新请求完成都使全部缓存失效，所以这些缓存只改善命中帧、不降冷帧成本（冷帧随 `model_usage` 总行数线性增长）；泵侧另有慢帧冷却（`inject-main.cjs` 的 `lastDoneAt + lastQueryMs`，结算起算、占空比 ≤50%，`activity_min_ms` 只是下限），改泵间隔/超时须同步 `tests/inject-remote-recovery.test.cjs` 的 `drivePump` 占空比用例。
- `.js` 浮层是注入浏览器的脚本；`.cjs` 是 CommonJS。客户端入口可能是 ESM，注入行必须动态 `import`，不能直接 `require`。
- 桌面分片里的宿主颜色引用一律经语义 Token（v516 全量）：写 `var(--zu-ui-c-<T>,var(--color-<host>,原回退))`，不写裸 `var(--color-…)`、不裸读 Token；规则锁 `tests/overlay-ui-token-wraps.test.cjs`，按源码原文断言的既有测试先用 `tests/helpers/overlay-extract.cjs` 的 `unwrapTokens` 规范化再匹配。细则（含「颜色 Token 声明不带注册表回退」的原因）见 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md)，范围与债务见 [specs/ui-design-system.md](specs/ui-design-system.md) §9.1、§11.3。
- Python 路径使用 `Path`/已有定位逻辑；探测 `/Applications/ZCode.app` 等系统路径（如 `patch_install.py`、`renderer_bridge.py`）须捕获 `OSError`/`PermissionError`，防止在受限沙箱或 macOS TCC 拦截下抛未捕获异常。`python`、`python3`、`python_path` 与宿主实际可执行命令要区分，Windows 不保证有 `python3` 别名：插件 hooks.json 是 command+shell 回退链 `zcode-python → python3 → python → py -3`（首位是宿主自带的托管解释器，覆盖「机器没有独立安装 Python」的形态——Windows 上 `python3`/`python` 是退出码 9009、零输出的 Microsoft Store 存根、也没有 `py` 启动器，旧链三个候选全部失败；候选缺席按命令未找到让位。链只认退出码：两个 hook 脚本入口在读 stdin 前内联 3.8 版本门，低版本解释器以退出码 9 让位，`python_path` 不参与发现，见 [specs/hook-interpreter-guard.md](specs/hook-interpreter-guard.md)）；`.mcp.json` 以 ZCode 3.19.0 起内置的 `zcode-python` 直接启动 `usage_mcp.py`（预装工具另行下载完成才可用；宿主把其 bin 放在 MCP 子进程 PATH 首位，入口是宿主自带的 Python、带 sqlite3；不再经 node 中转，Windows 每会话省约 120–150MB、macOS 约 25–35MB；ZCode 3.18.2 及以下或预装工具未就绪时 MCP 工具不可用，状态条、hooks 与 CLI 不受影响），不能改回裸 `python3`/`python` 单命令；主桥 `readCfg()` 把 `python_path` 缺省/空值归一为平台默认（win32=`python`，其它=`python3`），注入/安装时写回 `sys.executable` 并在每次 SessionStart 刷新。改这几处前先对当前客户端版本引擎核对 process/command 两种 hook 类型的 schema 与展开语义；回退链成立的平台依据见 [.zcode/rules/install-release.md](.zcode/rules/install-release.md)。
- 保留带空格路径、Unicode、引号与平台进程行为的测试。POSIX shell 用既有 `shlex` 引用；Windows PowerShell 的 UTF-16LE `EncodedCommand` 路径不能简化为裸引号。
- Windows 进程查询沿用 `subprocess` argv 与相应解码，不让 Git Bash 转换 `/FI` 等开关；asar 被占用的收尾必须由宿主以外的监控进程执行，不能依赖 ZCode 自己的定时任务。
- 配置只合并需要的键，不整体覆盖 `config.json`；保留未知键、用户显式关闭与个人路径。插件配置事务在锁内重读、合并，再同目录原子替换；损坏或非对象配置不能被默默重建。
- `config.example.json` 是模板，不可原样执行占位的 Python/SSH 路径。缺字段默认值、非布尔异常值与显式 `false` 不能混为一谈，各开关应读相应实现。
- 自动安装恒开（v172 移除 `plugin_auto_install_overlay` 与 `ZUSAGE_PLUGIN_AUTO_INSTALL`，遗留值只保留不消费）：SessionStart 未注入即自动装，仅 `.plugin-overlay-optout` 能豁免；失败只给故障 `_nudge`。豁免或目标不可写且原生链路就绪时，hook 额外发**一次** Zero-Patch 运行模式的中性说明（`.plugin-overlay-nudge` 按插件版本记账，[specs/zero-patch-mode.md](specs/zero-patch-mode.md)）。`plugin_auto_update` 是独立开关；损坏或非布尔更新配置不能启动自动更新。
- 会话内重启/安装提醒文字已取消（v172）：待重启由 ⚙ 齿轮红点承载（`plugin-updater.cjs` 推送 `restartRequired`/`markerAt` 代际，overlay 消费；v208 起红点仅待重启驱动——发现新版未安装、更新成功且已热重载均不亮，分量级已读比较保留以兼容旧 seen 串）；带待重启红点点 ⚙ 直接落「插件更新」分区（激活即 ack），设置页该分区有待重启提示条（标记带 version 即更新安装时为「已更新成功，点击重启 ZCode 即可生效」，无 version 键的标记（v360 起桥补装 pending 也写标记）为中性「有待生效的改动，点击重启 ZCode」；旧主进程降级回文字指引）；`restart_notice` 显式 `false` 关红点；`reminder()` 只服务 `/install-overlay` 命令行反馈与故障 `_nudge`。⚙ 更新页有「重启 ZCode」按钮（主进程 `relaunch` 白名单动作，浮层二次确认）。渠道落后察觉（issue #497，规格 specs/channel-lag-detection.md）：market 渠道与 GitCode Release 渠道结论为「已是最新」时交叉核对不依赖用户克隆的 Release 列表，清单落后于最新发布则写入 `lastError` 提示（只提示不换源；交叉核对失败静默；GitHub Release 渠道的清单兜底路径不核对）。
- CLI 普通报表、JSON 快照、hook JSON、MCP stdio 各有输出契约：机器协议的 stdout 不夹日志、安装提示或调试文本；诊断走已有 stderr/诊断文件路径。
- 常驻查询是一请求一行 JSON 的协议；MCP 是 JSON-RPC，不可混用两者消息形状。增字段需兼容生产者、消费者与测试夹具。三条 stdio 链的入站帧都在脚本入口按 UTF-8 解码（`usage_mcp.py`、`zusage.py serve` 出入站一并 `reconfigure(encoding="utf-8")`；`runtime_lock.py` 命令行只钉入站且用严格解码——一次性 CLI 让畸形字节直接失败，输出按构造恒 ASCII）：宿主按 UTF-8 写帧，而宿主只给工具 shell 与 hooks 的执行环境注入 `PYTHONUTF8`，MCP 子进程与主桥、更新器拉起的 Python 都拿不到这层注入，中文 Windows 的管道默认按区域代码页解码——中文 `scope` 与含非 ASCII 的远端身份曾被读成乱码（真子进程用例见 `tests/test_usage_mcp_stdio.py`、`tests/test_serve_stdio.py`、`tests/test_runtime_lock_windows.py`）。
- 出口方向同款：`zusage.py`（CLI 与 `serve`）、`token_rate.py`、`patch_install.py`、`overlay_install.py` 与两个 MCP 的 **stdout 与 stderr 都钉成 UTF-8**。只钉 stdout 时中文 Windows 上 stderr 的中文诊断是 GBK 字节——主桥按 UTF-8 收 stderr 只会落乱码日志，按严格 UTF-8 解码的测试直接 `UnicodeDecodeError`（英文 Windows 上 stderr 默认 `backslashreplace` 输出 ASCII 转义，所以只在中文代码页上红）；契约锁 `tests/test_cli_stdio_utf8.py`。`resmon_tool.py` 有意只设 `errors="backslashreplace"`、不钉编码，不在这一列：它只经 `/resource-monitor` 在带宿主 `PYTHONUTF8` 的工具 shell 里被读（UTF-8 模式），交互终端里按区域代码页可读，没有按 UTF-8 解它的常驻消费者。
- SQLite 只读连接的 URI 一律经 `zusage._ro_db_uri(path)`（`token_rate.py` 内联同款；`scripts/model_load.py` 是绝对路径常量上的裸 `as_uri()`，同一 URI 形态）：`Path.as_uri()` 带百分号编码再接 `?mode=ro`，禁止手拼 `"file:" + as_posix()`——路径里的 `#` 会截断 URI 并丢掉只读模式（打开或新建另一个库；主链靠回退普通连接才看似正常，并在父目录留下 0 字节文件），`%` 后跟两位十六进制会被当成转义；无回退的入口（usage-detail / tool-usage / pet-events）则整条功能静默失效。UNC 路径与 `\\?\` 长路径前缀不在支持范围（经 `as_uri()` 得到的 URI SQLite 同样打不开，并入各入口「打不开」的既有映射；本机库路径不经过这两种形态）。静态守护与逐入口矩阵在 `tests/test_ro_db_uri.py`。
- 维护要求：新增定时器、文件/IPC/DOM 监听器、子进程要有明确归属，验证热更新、导航、窗口关闭后的停用，不能声称当前已有完整全局 dispose；超时兜底定时器（如 `Promise.race` 的 fallback `setTimeout`、`AbortController` 的 `kill` 定时器、宽限期定时器）必须在结算后通过 `.finally(() => { if (typeof clearTimeout === "function") clearTimeout(timer); })` 立即清理并调用 `timer.unref?.()`，防止挂起事件循环与测试进程。
- 提示词增强的会话上下文（v521，issue #553）是显式 opt-in 的历史外发链，规格 specs/prompt-enhance.md「会话上下文」条：渲染端只在点击时经 v3 渲染桥做一次有界读取（不订阅、不 acquire、不走无 scope 的首个命中），主进程只接受 `source:"chat"` 且无 `form` 的带 `context` 请求并先过载荷白名单，puller 在每条网络腿（含重试与 open.bigmodel.cn 降级腿）前过授权 guard，上下文请求的失败回执一律不带上游 `detail`；设置页测试恒仅草稿；桥零改动。改增强链任一环前先读该规格并同步 `tests/helpers/enhance-context-cases.json` 跨域夹具。
- 保留浮层代际守卫、幂等内容更新、tooltip 解绑/扫描清理；`rAF` 自调度必须异常后续帧，诊断对象原地更新，不替换闭包共享引用。
- 桌面默认样式优先挂输入卡工具行之后；缺工具行时，问询/权限确认面板卡（data-elicitation-dialog-card）挂面板内容列末行（footer 之后，无 footer 退化整卡末尾，v408），其余回退 body 级 fixed；药丸样式在所属输入卡下方居中，表面随输入卡主题和状态变化。样式挂在条内，几何避开输入框中心点命中检测，避免自遮挡闪烁；宽度和窄窗策略见 overlay-ui 规则。
- 配置/更新/安装锁跨 Python 与 Node；OS advisory 锁文件永久保留，不通过删锁文件解锁。更新租约/所有者与旧锁恢复是另一层协议，保留各自规则，不把冲突当成功，也不删运行目录绕过并发或热修保护。
- `.gitattributes` 固定 LF。发现 CRLF 或未提交改动时先保留数据，用干净的独立工作树验证；禁止用强制 reset/clean/重新检出解决问题而丢失用户修改。

## 5. 必须保持的行为契约

### 统计与速率

- 总 token = input + output；input 已含 cache_read，output 已含思考，不能再次相加。缓存命中率为 cache_read / input；轮数用 distinct turn_id，不依赖覆盖不全的 `turn_usage`。
- 速度是两态（v181/PR #157 起完成态主数字为会话均）：渲染桥命中时，生成中显示按字符增量估算的 t/s（估算态与完成态同按 `TPS_BANDS` 分档），该轮完成后主数字切换为**本会话加权平均**（快照 `avg_tps`，见下条），最近一段真实值进 tooltip（有快照 `speed_history` 时走 V3 速度统计卡，见 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md) 与 specs/speed-tooltip-v3.md；V2 双 Tab 卡已随速度 Tooltip V3 整体退役）；无桥回退 DB，完成态同样会话均为主、最近一段进 tooltip，快照/均值缺席（旧远端快照、零值）时回退原读数；按请求完成入库刷新，不是逐字流式读数。普通请求生成耗时为 completed_at − first_token_at；上报思考或 Claude 请求默认 completed_at − started_at，但「首块即落章」provider（按该 provider 历史的 ttft×reasoning 最小二乘斜率 <2.0 ms/token 自动判定；样本 <5 或推理量无变化不判、走默认。`zusage._provider_first_token_covers` 与 `token_rate.first_token_covers` 共用 `usage_stats.query_first_token_covers` 单一实现，`zusage.py` 保留单文件远端部署回退）思考在首字后随输出流出、首字窗口已含思考，改用 completed_at − first_token_at——一律 started_at 会把首块前的输入预处理（大上下文实测 8~10s）摊进生成耗时。TTFT 与生成窗口不是同一指标。
- 状态条向前检查最近 20 条请求，取最近有效速度样本；根实现缺首字即拒绝，插件速率对思考/Claude 仍允许 started_at 回退，两者不完全同款。不能用总耗时硬算普通请求速度，也不能把无效样本视作真实 0 t/s。
- 插件逐问速率只聚合本轮有效段，按 Σoutput / Σ生成耗时加权，段间工具等待不计；近 5 请求均值/峰值不是本轮加权值，不能互相替代。
- 会话均（v181/PR #157）= 全会话已完成 main_turn 段的加权平均（Σ有效输出 ÷ Σ生成窗口）：速率行「会话均」/CLI「平均」/`--json` `session.sessionAvg`（token_rate，scope 过滤同会话累计）与快照 `avg_tps`（zusage，`_row_gen_ms` 同窗口口径，底层共用 `usage_stats.row_gen_ms`）两处同源；与「近N次均」算术平均并存不互替；辅助 query_source 与子代理行不计；无可评分段时速率行隐藏、快照为 0，消费端回退原读数。
- `--current` 依赖本会话提问状态（promptTs）做**严格**时间过滤（`started_at >= prompt_ts`，无容差；原 3 秒容差是有意移除的 fail-closed 收紧，勿当 bug 修回）；连发且新轮未入库仍有误选边界，不能宣称零歧义。尚未入库的最终正文不在采样内，首段 TTFT、有效段速率和会话累计保持各自口径。**子代理窗格统计行不走这条身份链**：页面轮号（`data-turn-id`）就是用量行的 `parent_user_message_id`，与 `model_usage.turn_id` 不是同一套 id；主桥按 `--turn-ref` 只认该会话内该轮号对应的唯一一轮，且 `turn_usage` 已有该轮终态行（轮结束时才写）才出数——进行中、库未追上的轮一律空输出，不回退到「最新一轮」（按会话取最新轮分不清窗格里这一行属于哪一轮，会把上一轮的富文本挂到这一轮下面并永久缓存），取消或出错的轮只要有终态行照常出数；观察器身份取窗格自身的桥 scope 属性，远端或带工作区身份的窗格不认领（同窗本地分栏的身份不外借）。
- 上下文占比取最近完成请求 input / 上下文窗口，不是会话累计或历史峰值；压缩后可以回落。原生上下文按钮增强的**显示层**优先镜像原生 aria-label 已用/总量（宿主 taskUsage store，与悬停面板同源、压缩后立即回落，issue #172），解析不出才回退 DB 口径；ctxOv/nativeCtxVal 的窗口优先级只作用于 DB 兜底路径与 acWarningText。子代理按父子关系关联，不按派发时间最近邻猜任务名。
- CLI/MCP `current` 选择数据库最近活跃会话，不保证是屏幕焦点；30 分钟阈值用于 active/idle 判断，不限制只选这段时间内的会话。
- 本地用量库路径镜像宿主 agent 会话库解析（写库方是 agent 进程，其链不消费 dataBaseDir；宿主 v3.17.1 `onboarding/localUsageEvidence.resolveAgentSessionDbPath`）：`zusage.resolve_db_path`、`token_rate._default_db_path` 与 `inject-main.cjs` 的 `dbDir()`（经 `resolveHostDbDir`）三处同源，顺序一律为 `ZCODE_SESSION_DB_PATH`/`ZCODE_SESSION_DB` env（双别名按 env 键序取后，含空值：空即弃用整个 env 来源）→ `<home>/.zcode/cli/config.json` 的 `storage.sessionDbPath`（CLI config 恒在 HOME 不随迁）→ setting.json `dataBaseDir`/`ZCODE_DATA_BASE_DIR` **且迁移目录库文件已存在、写入新鲜度（`db.sqlite`/`-wal` 最新 mtime，`-shm` 不算）不落后 HOME 默认库**（issue #294 陈旧迁移库仲裁：3.18.0 宿主源码复核 agent 恒写 HOME，两库并存取更新的一边；HOME 库未建仍采纳候选，#279 真迁移两态兼容保留；引导 setting.json 恒在 `<home>/.zcode/v2` 不随迁；规格见 [specs/db-path-stale-arbitration.md](specs/db-path-stale-arbitration.md)）→ `<home>/.zcode/cli/db/db.sqlite`。改动任一处须三处同步并有 `tests/test_db_path_resolution.py`、`tests/inject-db-dir.test.cjs` 锁定；`ZCODE_USAGE_DB` 仍只归 token_rate 优先（插件逐问隔离接缝，不作根 zusage 开关）。`config.json` 的 `hosts.zcode.db_path` 显式覆盖叠在默认解析之上（不并入它、不经仲裁）：zusage `zcode_db_path`、token_rate `_configured_db_path` 与 `inject-main.cjs` 的 `resolveConfiguredDbPath`（供 `dbFile`/`dbDir`/`dbStamp`/`watchDb` 共用，按实际库文件名及其 `-wal`/`-shm` 计戳）三处内联同款、改动三处同步，token_rate 优先级 `ZCODE_USAGE_DB` > 覆盖 > 默认解析，规格与 19 场景三端一致性验收见 [specs/db-path-config-override.md](specs/db-path-config-override.md) 与 `tests/test_token_rate_db_override.py`。宿主 `paths.ts` 的 `getProviderWorkspaceConfigDir`（`<dataBaseDir>/.zcode/cli`）是无消费者的死导出，勿据其改插件路径——额度链 v2 凭据路径（`<dataBaseDir>/.zcode/v2`，issue #205 适配）与插件库存/CLI config 链（HOME `.zcode/cli`）经宿主源码核对均正确。
- 今日、`days`、`week` 按本地自然日，`models` 从当前时刻滚动回溯；日界线查询采用闭区间，零点存在相邻日重复计入边界。改时间过滤先核对各查询，不擅自统一窗口。
- 宿主把启动目录 slug 化生成 `session.project_id` 时剥掉所有非 ASCII：纯中文目录整段被剥、坍缩为父目录 slug，多个项目共享同一 project_id（宿主烙进库的 ID 插件改不了，issue #248）。`_project_usage()` 聚合须按 directory 经 `_norm_path_key` 等值过滤（当前会话锚点缺失保持全量不过滤；有锚点时对端目录缺失 fail-closed 剔除），派生会话经 parent_id 自动正确；`_PROJ_CACHE` 键必须含目录，改聚合语义时缓存键一起审。
- 项目累计 Tooltip 双范围（v331）：「全部项目」聚合=`_all_projects_usage`（会话归属=parent 链取根+环守卫、项目键承上条 issue #248 语义、project_id 为空/会话已删一律并入单一未归属桶、`totals==Σ projects` 恒对账），复用 `_cached_project` 水位缓存；快照门控与 `speed_history` 同款（serve/桌面 json 带，CLI 报表/MCP/远端子查询不带），经 `_all_projects_usage_safe` 宽捕获面降级省略。两 Tab 集合口径**有意不同**（当前项目=主会话+直系一层，全部项目=跨代全收），同项目数值差异属口径非缺陷；完整契约见 [specs/all-projects-usage.md](specs/all-projects-usage.md) 与 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md) §5。
- 展示层口径（两态速度实现、万/亿单位、时间文案、tooltip 行为、重启后历史轮规则、Git 状态 chip）见 [.zcode/rules/overlay-ui.md](.zcode/rules/overlay-ui.md)。

### 套餐额度

- 额度是**账号级套餐池/账户余额**口径，不是单模型独享；chip/tooltip 不得出现"模型独享额度"语义，无例外。OpenCode Go 的各模型「月度额度」（opencode.ai/go "allowances vary by model"）只是整月单用该模型时的标价用量覆盖，官方明示所有付费模型共用一个额度池、请求按模型折算计入，`meters` 即该池本身（额度口径金额）——渲染端原样展示、不按当前模型换算或重算 percent（v385 的按模型换算已随 v447 撤回，issue #453），详见 [specs/opencode-model-allowance.md](specs/opencode-model-allowance.md)。内置套餐（BigModel/Z.ai 个人档）数据来自解密宿主 OAuth 凭据直查 `bigmodel.cn|api.z.ai /api/monitor/usage/quota/limit`，BigModel 并行拉 `/api/biz/subscription/list` 取订阅元数据（白名单字段，歧义置 null）。有效期语义与宿主 pickCurrentSubscriptionExpireTime 同源且更严：非自动续费 nextRenewTime=当前权益结束日；自动续费=下次扣费日（renewAt，不声称最终到期）；绝不按 billingCycle 手工减年。与本地 token 统计是两条链，互不推导。
- **多源调度器**：适配器注册表以 `src/quota/`（及拼接产物 `quota-client.cjs`）源码为准，不在文档维护厂商清单；每源独立 TTL/epoch/退避/凭据指纹；enabled 源全量低频刷新（供 tooltip 分家列全），chip 主显跟随本 pane 会话模型归属（primary 源）；协议 `{active, byProvider, sources}`，本版对 active 源字段做顶层镜像兼容（下版移除）。新协议只加适配器，不做用户自定义解析模板/JS 解析器。
- **限额恢复自动续跑（v603，默认关）**：宿主限额横幅（`v4-session-quota-banner`）在场即记录会话与重置时刻，到点（+90 秒）经 `quota-refresh` 强刷、确认额度恢复（fiveHour 窗口 percent≤90 或重置时刻前移；拿不到窗口按宿主横幅时间放行）后，自动在同一会话输入框发送一次「继续」文案（复用官方 E2E 输入桥 + 发送键，门控前置：草稿非空不动、流式中不打断、会话切换丢弃、通道不可用 +2 分钟重试至多 3 次、发送后 30 分钟冷却）。v627 起跨会话识别：`zusage.py` 在桌面快照顶层 `quota_interrupted` 列出被 1308 中断、48 小时内有更新的主会话（WorkBuddy 宿主不产出），中断会话不在前台时等空闲 30 秒点侧栏会话项切过去、切换在途续拍到输入桥就绪、宿主接纳（清空输入框）即切回原会话（发送成功后一律切回，兜底 1.5 秒），放弃后 10 分钟同一中断再来一轮。⚙「ZCode 增强」分区首位开关（v606 自套餐额度分区迁入），`zusage3.autoResume` 纯渲染端 localStorage、缺省关关闭零足迹；状态只在额度 chip tooltip 显示。契约见 specs/quota-auto-resume.md。
- **凭据契约**：发现优先级 env → `quota-secrets.json`（运行目录 0600，⚙ 面板 write-only 写入）→ 自动发现（宿主 provider_config.json；Anthropic 另读 `~/.claude/.credentials.json`，披露已单独列明）。发 key 域白名单=各适配器官方域 + 用户自定义中转的本域，绝不发第三方；凭据只在内存，绝不进 config.json/日志/诊断/diag。宿主登录凭据的解密统一走 quota-client 的 `decryptValue` 分发器（v2 信封路由到模块级 defaultDec，见 `.zcode/rules/quota.md` §4）：`enc:v2`（宿主 3.18.0 起）的密钥经宿主自带 keyring 在进程内读取或取宿主 managed secret，解不开（含未知 `enc:*` 代际）按未配置降级、绝不把密文当 token 外发；规格见 [specs/host-credential-generations.md](specs/host-credential-generations.md)。
- 401/403 与无套餐冻结到凭据指纹变化（fs.watch credentials.json + quota-secrets/provider_config mtime 失效即解冻）；JWT exp 临期不发请求；失败保留最近成功值并标 stale；解密失败/no_plan/parse_error 一律 fail-closed，绝不显示 0%。
- 显示门控：会话首个完成的 `main_turn`（快照 `last.provider_id`，已滤辅助请求污染）出现前，chip 跟随快照顶层 `provider_fallback`（全局最近 account:* 请求）；会话最新请求是自定义 provider 时显示对应自定义源（官方域直连/中转探测）。团队套餐显示"暂不支持"。SSH 远端分栏直接显示本地额度（宿主 provisioning 同账号事实）。chip 挂原生上下文按钮左侧，同款双 reapply/还原契约；⚙ 面板每源独立开关/凭据/立即刷新，状态中性提示（无凭据/无订阅不报红）。
- SCNet 无凭据账本估算走外部快照 + 抵扣表（`SCNET_CREDIT_RATES`）× modelPatterns 在 zusage 侧聚合，随快照顶层 `scnet_estimate` 注入。
- 额度只进桌面快照链；MCP、CLI、`/usage` stdout 契约不加字段。
- 窗口分类、有效期解析细则、各家适配器陷阱、自定义中转、apiKey 模式、退避阶梯、路径契约（issue #56）等见 [.zcode/rules/quota.md](.zcode/rules/quota.md)——改 `src/quota/`（`quota-client.cjs`）或额度 UI 前必读。

### 窗口、分栏与远端

- 状态条以本窗口/分栏 SID 为准，匹配不到的新会话显示零值，不借全局最近会话。隔离键包括 `workspaceIdentity`，同 SID 不代表同服务器数据。
- 主标签页（`workspace-main`）及各分栏的归属只取本窗口实际 SessionPane 节点：`renderer_bridge.py` 按已登记版本、原始资产 SHA256 与唯一 JSX 锚点写入 React 管理的 `data-zusage-scope-*` 属性（与原 `data-session-id` 同节点同步更新）。登记版本以 `renderer_bridge.py` 的 `HOST_TARGETS` 为准（不在文档写版本清单）：表内资产哈希漂移仍拒绝，表外版本走 `derive_target` 严格推导，校验不过拒绝补丁并降级 DB 轮询。共享 last-session、pane-layout、workbench-groups 与 conversation registry 保活历史不构成当前归属证据。读取须校验协议、字段、SID、paneId 与节点存活；明确本地 identity 为空可查本地；无桥/读不到身份且本窗无任何远端证据（`remote_evidence === false`）时按本地记录显示；有远端证据或泵绑定为远端时 fail-closed，不借同 SID 本地快照或其它 pane 远端数据（issue #40）。身份不在本窗可信 workspace IPC 或与 tasks 矛盾时不放行远端；当前节点改变或撤销后迟到载荷丢弃。旧 conversation-only 补丁须升级安装并完全重启，不启用共享记录回退。桥登记/推导配方/replace-failed 转待替换链细则见 [.zcode/rules/bridge-remote.md](.zcode/rules/bridge-remote.md)。
- 远端 scope 必须有可靠当前身份。明确绑定身份的分栏与上述当前节点主绑定可路由；归属未知或歧义时 fail-closed，不猜服务器。
- 桌面 JSON 请求中的 `scopes: []` 禁止旧单通道 fallback。旧 CLI SID/逗号列表兼容行为不能扩大为桌面身份推断。
- `remote.auto` 与 `remote.enabled` 独立；彻底关闭需两者为 false。手动目标通过 `identity`/`identities` 绑定并覆盖同身份自动目标，标签不作身份。
- 各目标分别维护 today、错误、缓存与恢复；失败不借本地/其它目标总量，保留同身份最近成功快照并标记过期。null/error 不等于成功，也不应清空最近成功显示。
- 保留持续退避重试、超时/并发预算、配置与连接变化心跳；统计链恢复不等于插件替宿主重连 SSH。
- 远端只需手工部署匹配的 `zusage.py`、Python 和数据库读取权限，通道必须免交互。不能解密复用宿主密码/私钥口令，不自动部署或登录；递归防护不可去除。
- 远端支持限桌面 JSON 查询链；MCP、`/usage`、逐问速率不自动跨机。详情见 [远程会话](docs/user-guide.md#远程会话)。

### 账号管家

完整契约见 [specs/account-hub.md](specs/account-hub.md)。要点：

- 默认关闭（`account_hub_enabled` 严格 `true` 才启用）：零 DOM、零定时器、零监听、零 IPC 请求、零文件读取——`account-core.cjs` / `account-quota.cjs` 加载期不读任何文件，宿主凭据路径在本进程首次使用时才解析；顶栏胶囊的首帧由主进程在浮层注入后推送，胶囊不发启动请求。
- 切换是两阶段确认：行内确认 → 读目标快照入内存并回执 → `app.quit()` → 只有最终 `quit` 事件才写盘并安排重启；退出被取消（同步或异步确认框选取消、窗口 close 被阻止）不写盘。写盘顺序为待决记录 → 备份 → 凭据 → 套餐家族 → 终态记录，写前读回比对，失败逆序恢复；写盘中途断电由下次启用的 `reconcileLastSwitch` 补齐套餐家族。
- 只改账号数据目录 `~/.zcode/zusage-accounts/`（Windows 只在目录根设一次可继承 ACL）与宿主凭据文件的登录字段；不改宿主文件的 ACL，保留远端工作区凭据与全局供应商配置。
- 解密统一走 quota-client 的宿主解密器（未知 `enc:*` 代际按未配置降级）；外联只到 `bigmodel.cn`、`api.z.ai`、`zcode.z.ai`，JWT 临期（60 秒内）或已过期不外发；短时令牌与退避按账号 + 支付主体隔离，退避随凭据指纹解冻。
- 额度归一化与 quota-client 同口径：订阅只认唯一的 `VALID && inCurrentPeriod`、绝不按 `billingCycle` 回退；Start Plan 按 `server_time` 且只聚合 `model_usage` 桶；刷新失败保留同一来源上次成功值并标 `stale`。
- 账号管家的主进程回执文案暂为中文；渲染端文案全部经 `L()`，上游字段一律转义。

### 移动端远程控制中继

- 只经宿主官方 acknowledged relay 推送（`relayProtocol.protocol.send`，seq/ack 归宿主），不自建 socket、不裸写 relay；目标唯一来源是可信唯一桌面窗口的 preload `getWebRemoteControlStatus()` + 唯一 ready live 桥，禁止用 DOM chips、目录/标题或最近会话猜测。`mobile_relay.enabled` 仅对象内显式 `true` 开启；新旧 loader 混载必须同时满足 `strictOptIn:true` 与能力回调。
- wire 下发实际目标会话 ID、统计投影、匿名 `binding` 与所属主机今日/项目聚合（可能含其他会话贡献），真实工作区身份/路径/标题/正文/凭据不得进入 wire；上行仅带显示偏好与代际。旧宿主 chips-only 帧只显示升级提示，不复活独立状态条。
- `patch_install.py` 的 `install`、`remove`、`check` 是唯一中继归档补丁入口；独立安装、插件显式安装与 SessionStart 补装均与 loader 共用当前归档变换和既有待替换流程，旧的独立补丁脚本 `mobile_relay_patch.py` 已退役。已有 loader 时，SessionStart 的通用补装将渲染桥和中继钩子的可用变换并入同一次归档提交；任一既有 pending/sidecar 均让位，不改写待替换文件或重定向 loader。`mobile_relay.enabled` 只门控中继功能与 SessionStart 中继补装提示，不门控归档写入或重启标记。持久钩子需完全重启后生效。SessionStart 补装遵循**锁窗口纪律**：读档、重打包与整包校验在共享目标锁外，目标锁只包「pending 复查 + 身份复验 + 替换」；构建锁→目标锁→marker 锁均零等待，hook 仅对锁竞争退避重试一次（首轮耗时达到 15s 不再重试，防顶破 SessionStart 60s 预算）。安装/卸载与提示边界见 [app.asar 中继钩子整合规格](specs/asar-install.md) 与[移动端远程控制中继规格](specs/mobile-relay.md)。
- 完整契约见 [specs/mobile-relay.md](specs/mobile-relay.md)、[app.asar 中继钩子整合规格](specs/asar-install.md)、[mobile-unified-overlay.md](specs/mobile-unified-overlay.md)、[mobile-userscript-build.md](specs/mobile-userscript-build.md)。

### 安装、数据保护与网络

- 卸载只移除本项目注入，不用旧 asar 备份回滚客户端版本；未注入时移除可成功，但读不到目标不能假装已卸载。
- 插件卸载浮层保留 `.plugin-overlay-optout` 阻止自动重注入和安装提醒，但不关闭运行文件同步/插件更新；仅卸载宿主插件也不保证旧主进程引用/浮层消失。豁免（或 `app.asar` 所在目录不可写）且运行目录没有注入链文件时是 **Zero-Patch 纯原生模式**：上下文洞察扩展、`token_usage` MCP、`/usage`、`/context`、`/zusage-doctor` 独立可用，optout 下唯一的会话输出是每插件版本一次的中性说明（specs/zero-patch-mode.md）。
- 自动安装/修复可能受权限、事件触发、宿主结构影响；成功后仍需重启。不替用户自行重启，不用强制提权掩盖失败；sudo 提示必须保留目标用户 HOME/PATH 和用户产物归属。
- 配置、数据库、诊断、本地热修不是发布素材；可信同步保护用户改动，解包保留路径穿越、链接、重复项和文件集限制。
- 本地统计只读数据库，不上传用量；状态轮播扩展词包默认匿名下载仓库公开归档 JSON（GitCode 镜像 raw API 主源、jsDelivr 与 GitHub raw 兜底，1 天 TTL、失败静默、可手动导入，specs/rotator-extra-packs.md）；预估费用链每 12 小时匿名下载 models.dev 牌价与 er-api/exchangerate.fun 汇率（后者仅作默认源失败兜底，显式配置 `pricing.fx.url` 时不启用；`pricing.fetch: false` 可关，`pricing-cache.json` 落运行目录）；远端查询使用配置/宿主连接通道，插件更新另行联网下载代码，不能笼统宣称整个插件“不联网”。

### 命令、技能与元数据

- 官方插件文档不等于引擎实现：frontmatter/manifest 新增字段前，先在目标客户端版本引擎源码核对所有暴露通道（桌面 `/` 补全、终端 CLI、非交互）的实际语义再入库。实证先例：`disable-noninteractive: true` 在 3.16.2 被解析为 `disableNonInteractive` 并从桌面协议补全整体排除，而文档只写「非交互禁用」，曾致 `/install-overlay`、`/uninstall-overlay` 桌面失联。
- 插件 `commands/*.md` 的 frontmatter 白名单仅 `description`、`argument-hint`，由 `test_command_frontmatter.py` 守护；`skills/*/SKILL.md`、`hooks/hooks.json`、`.mcp.json` 同样不加未验证字段。放宽白名单前须先补引擎语义证据并更新该测试。
- 手敲完整命令与桌面补全是两条通道：执行路径（parse/load/expand）无字段过滤，补全缺失先查引擎 `listProtocolSlashCommands` 的过滤条件，不要先怀疑安装或重装插件。

## 6. 测试与验证

**桌面视觉与交互验收（含 Goal 模式）优先使用真机 CDP。** 目标是 ZCode 桌面状态条、浮层或宿主集成时，先连接正在运行的 ZCode Electron 调试端口，确认是目标窗口，再实际操作、检查结果和新增错误，按需截图。目标不涉及桌面视觉或交互时，仍按改动范围选择测试。此条是桌面宿主验收对通用「内置浏览器优先」规则的例外：只有真机 CDP 不可用或无法覆盖该场景时，才用内置浏览器或 Electron 夹具补验，并报告原因和仍未验证的真机行为。独立网页仍优先使用内置浏览器。操作细则见 [测试与实机验证方法](.zcode/rules/tests.md#4-实机验证)。

在仓库根运行；除 `scripts/build_overlay.py`、`scripts/build_quota.py`、`scripts/build_puller.py`、`scripts/build_sysmon.py`、`scripts/build_pet.py` 与 `scripts/build_mobile_userscript.py`（零依赖拼接 `src/overlay/*.js` → `overlay.js`、`src/quota/*.cjs` → `quota-client.cjs`、`src/puller/*.cjs` → `model-puller.cjs`、`src/sysmon/*.cjs` → `sysmon-client.cjs`、`src/pet/*.cjs` → `pet-library.cjs`、`src/mobile/*.js` + 完整桌面 overlay → `dist/` 下的 `zusage-mobile.user.js` 与 `zusage-mobile.debug.user.js`，产物不入库）外没有第三方构建、lint 或格式化脚本。基础命令：

```bash
node --test tests/*.test.cjs
python3 -B -m unittest discover -s tests -p 'test_*.py'
node --check overlay.js
node --check inject-main.cjs
node --check quota-client.cjs
node --check model-puller.cjs
node --check sysmon-client.cjs
python3 scripts/build_overlay.py --check
python3 scripts/build_quota.py --check
python3 scripts/build_puller.py --check
python3 scripts/build_sysmon.py --check
python3 scripts/build_pet.py --check
python3 sync_plugin.py --check
python3 -B scripts/check_ui_consistency.py --check   # UI 一致性静态棘轮（specs/ui-design-system.md §7），对照 scripts/ui_consistency_baseline.json
python3 -B scripts/ui_lab_build.py --check            # UI Lab 生成物同源校验（specs/ui-design-system.md §13）：改了被 Lab 加载的文件就先去掉 --check 重新生成
python3 -B scripts/check_all.py   # 上面全部的一键跑法：预检去重后有界并行，两套测试并行，汇总失败用例名，带进程树内存看门狗；不带真机防护——机器上有运行中的 ZCode 时先给 PATH 前置一个连不上 127.0.0.1:9229 的 curl 桩，否则两个真机几何套件会接管真实窗口（见 [.zcode/rules/tests.md](.zcode/rules/tests.md)）
python3 -B scripts/check_all.py --changed   # 迭代用：按相对 fork/main 的变更保守选测；证明不了覆盖面就回退全量并打印原因（不是全量通过）
python3 -B scripts/check_all.py --plan      # 只读预览选测计划与理由（不跑测试、不建目录、不拿锁）
```

- 油猴脚本产物不在仓库根：`scripts/check_all.py` 每次在临时目录按当前源码构建并做语法与 `--check` 校验；发版前或显式预览时用 `python3 scripts/build_mobile_userscript.py` 构建到 `dist/`，再加 `--check` 核对该目录产物与当前源码逐字节一致。
- Node 回归以 VM/stub 为主（`overlay.js` 与 `inject-main.cjs` 源码切片优先复用 `tests/helpers/overlay-extract.cjs` 的 `getNamedSlice`/`sliceOverlay` 与 `getInjectSlice`/`sliceInject`）；Python 回归使用临时数据库、目录和公共夹具 `tests/helpers/py_test_support.py`（提供 `load_module`、`make_asar`、`cached_plugin_runtime_bytes`、`cached_head_bytes`；禁止在测试文件间写 `from test_xxx import ...` 裸同级导入，确保单文件 `python3 -B -m unittest tests/test_xxx.py` 可独立运行）。`-B` 避免主解释器写 bytecode，不保证子进程不写；需要时同时设 `PYTHONDONTWRITEBYTECODE=1`。
- `ZCODE_USAGE_DB` 只隔离插件逐问脚本，不能当根 `zusage.py` 的通用数据库隔离开关；新测试沿用夹具替换数据库入口，默认不执行真实查询。
- 首两条是自动化回归，`--check` 是语法/分片拼接一致性/副本同步与 6 处分发清单漂移检查，不等于行为验证；无需因仅修改文档而跑安装/发布。
- Node 测试通配符命令适用于会展开 glob 的 shell；Windows PowerShell 请显式列出匹配文件，不能假设 Unix shell 展开行为。部分进程/平台测试会按环境跳过，必须报告。
- 定向 Python 示例：`python3 -B -m unittest discover -s tests -p 'test_token_rate.py'`；Node 示例：`node --test tests/overlay-rate.test.cjs`。迭代期间只跑受影响的文件（或用 `--changed` 按变更保守选测），提交或收口前再跑一遍全套。`python3 -B scripts/check_all.py` 是全套的一键跑法：自己展开通配（Windows PowerShell 也可用），先预检（根产物语法、构建与副本一致性、油猴脚本构建；同一阶段内有界并行，五个构建校验只在 `sync_plugin.py --check` 的进程内各跑一次，失败点名到具体构建器）、再并行跑两套测试，汇总失败用例名；`--quick` 只跑预检，`--list` 只列命令，`--plan` 只读预览选测计划与理由。`--changed` 按相对基线（缺省 `fork/main`，不自动 fetch）的变更保守选测：证明不了覆盖面（未知路径、检查链或统计核心、规则模式落空、选中占比过高等）就回退全量并打印原因，`CHANGED PASS`、`DOCS_ONLY`、`NO_CHANGES` 与 `--quick` 的通过都不是全量通过；`--profile` 输出预检逐步耗时与最慢测试排行，`--report-json PATH` 写结构化报告。完整与选测检查跨 worktree 互斥：同一仓库另一个 worktree 的重型检查在跑时等锁（默认 600 秒，`--lock-timeout`），等不到是退出码 4（BLOCKED），不是测试失败。退出码 0 但没有可信汇总、0 个用例、有被取消的用例或被看门狗终止，一律不判绿；整体时限 `--run-timeout`（默认 1200 秒）到点整树终止并判失败，运行前后工作树指纹不一致同样判失败。两套测试带进程树内存看门狗：任一进程常驻内存超过 2048 MB 即整树终止并记失败（`--mem-mb` 调整；POSIX 按进程表加独占进程组，Windows 用 Job Object，取不到时如实报告降级）。排查疑似挂死或失控的单个测试文件用 `python3 -B scripts/check_all.py --guard -- node --test tests/x.test.cjs`（`--timeout` 可选）：`node --test` 运行器被单独杀掉时，它为各测试文件起的子进程会被过继给 launchd 继续跑，不要用 `spawnSync` 超时、`spawn().kill()` 或 `timeout` 命令只包运行器（先例与失败断言的差分炸弹见 [tests.md](.zcode/rules/tests.md) §1、§2）。完整契约见 [specs/dev-loop-speed.md](specs/dev-loop-speed.md)。

| 改动范围 | 验证选择（文件位于 `tests/`） |
|---|---|
| 统计/速率（含 `usage_stats.py`） | `test_token_rate.py`、`test_statusbar_rate.py`、`test_statusbar_cost.py`、`test_token_pricing.py`、`test_speed_history.py`、`overlay-rate.test.cjs`、`overlay-cost-tip.test.cjs`、`overlay-speed-chart.test.cjs`、`overlay-speed-v2.test.cjs`（V3 集成，文件名沿用）、`overlay-speed-v3-{core,charts,heat,view,wire}.test.cjs`；更改共享 JSON 时加入远端及插件契约回归 |
| 统计详情中心（`src/overlay/05-usage-detail-*.js`、`inject-main.cjs` 的 usage-detail 分支、`zusage.py usage-detail`） | `overlay-usage-detail-core.test.cjs`、`overlay-usage-detail-dialog.test.cjs`、`overlay-usage-detail-export.test.cjs`、`inject-usage-detail.test.cjs`、`usage-detail-e2e.test.cjs`、`overlay-stat-detail-entry.test.cjs`、`test_usage_detail.py`、`test_usage_detail_history.py`；真实厂商 / 真机弹框观感需桌面验收 |
| 套餐额度 / 模型拉取 | `quota-client.test.cjs`、`opencode-quota.test.cjs`、`quota-zcode-start.test.cjs`、`quota-v2-credentials.test.cjs`、`quota-paths.test.cjs`、`quota-provider-revoke.test.cjs`、`quota-source-lifecycle.test.cjs`、`sub2api-protocol.test.cjs`、`model-puller.test.cjs`、`overlay-quota-chip.test.cjs`、`test_statusbar_rate.py`（provider_fallback/scnet 估算）；真实厂商响应、凭据刷新解冻与 chip 实机挂载需桌面验收，unverified 适配器待真实账号校准 |
| 系统状态采样（sysmon） | `sysmon-client.test.cjs`（采样器纯函数/订阅启停，注入 mem/disk 采样替身与 mock timers）、`inject-sysmon.test.cjs`（主进程订阅记账/热换重放切片）、`overlay-sysmon.test.cjs`（渲染端 cfg/severity/face/tooltip）；预警变色与窄宽档位实机需桌面验收 |
| 资源中心（资源监控与性能优化中心，`src/sysmon/`、`05-perf-*`/`05-resmon-*` 分片、`resmon_tool.py`） | `sysmon-system.test.cjs`、`sysmon-electron.test.cjs`、`inject-resmon.test.cjs`、`overlay-resmon-*.test.cjs`、`overlay-perf-*.test.cjs`、`test_resmon_tool.py`；真机 42 场景用 `node scripts/resmon_live_accept.cjs`（只在 ZCode 窗口可见且键鼠空闲时跑，见 [.zcode/rules/tests.md](.zcode/rules/tests.md) §4），无头夹具全量用 `scripts/resmon_fixture_accept.sh`，冷文件主进程动作用「第二实例配方」验；平台能力矩阵（Linux·Windows）与真实性能 A/B 需桌面验收（协议见 `/resource-monitor benchmark`） |
| 浮层/主桥 | `overlay-*.test.cjs`、`inject-*.test.cjs`、`plugin-loader.test.cjs`、`plugin-restart-boot.test.cjs`；语法检查，布局/多窗口需桌面验收 |
| 桥/SSH 路由 | `test_renderer_bridge.py`、`test_bridge_pending.py`、`test_remote_targets.py`、`test_serve_stdio.py`、`inject-remote-recovery.test.cjs`、`overlay-remote-scope.test.cjs`；实机身份/重连与认证另验 |
| 宠物素材库（`src/pet/`、`pet-library.cjs`、`src/overlay/05-pet-*.js`、`05-pixel-mascot.js` 的第三方宠物接线、`scripts/pet_atlas_qa.py`） | `pet-parse.test.cjs`、`pet-zip.test.cjs`、`pet-image.test.cjs`、`pet-fetch.test.cjs`、`pet-store.test.cjs`、`pet-config.test.cjs`、`pet-service.test.cjs`、`pet-gallery-contract.test.cjs`、`overlay-pet-client.test.cjs`、`overlay-pet-sprite.test.cjs`、`overlay-pet-library-ui.test.cjs`、`overlay-mascot-pet-wiring.test.cjs`、`inject-pet-library.test.cjs`、`overlay-pixel-mascot.test.cjs`、`test_pet_atlas_qa.py`；真实画廊下载、原生文件选择器与舞台观感需桌面验收（隔离实例） |
| 智能伙伴 PC4（`src/pet/08-*`..`16-*`、`src/overlay/05-pet-{anim,center,chat,companion,config,corpus-data,dialogue,env,lab-ui,menu,notify,physics,quota,semantics,ui-companion}-*.js`、`05-pixel-mascot.js` 行为/舞台接线、`inject-main.cjs` pet 段、`src/puller/03` 的 chatComplete） | `pet-companion-{config,store,coordinator,chat-service,env-service}.test.cjs`、`pet-notify-service.test.cjs`、`pet-anim-ext.test.cjs`、`overlay-pet-{anim,center,chat,companion,config,corpus,dialogue,env,lab-ui,menu,notify,physics,quota,semantics,ui-companion}-*.test.cjs`、`overlay-pet-seams.test.cjs`、`overlay-mascot-{behavior-wiring,physics}.test.cjs`、`pet3-loop.test.cjs`（渲染端↔主进程全链回路）、`inject-pet-python-runner.test.cjs`、`model-puller-chat.test.cjs`、`test_zusage_pet_events.py`；改语料先 `python3 scripts/build_corpus.py --check`；改 `05-pixel-mascot.js` 或新增 body 级根必跑 `overlay-lifecycle.test.cjs`（计时器棘轮 9）与九处登记守护（`overlay-pet-seams`、`overlay-quota-detail-settings`、`overlay-usage-detail-dialog`）；真实模型回复、通知权限、天气观感与 Windows/Linux 需桌面验收 |
| 安装/更新/锁/解包 | `test_install_discovery.py`、`test_plugin_sudo_install.py`、`test_pending_asar.py`、`test_quiet_monitor.py`、`test_pending_zip_patch.py`、`test_config_transactions.py`、`test_plugin_upgrade.py`、`test_runtime_sync_guard.py`、`test_release*.py` 及 `plugin-*.test.cjs`、`runtime-lock.test.cjs`、`test_runtime_lock_windows.py`、`test_cli_stdio_utf8.py`（安装链命令行的管道输出编码）；改 `scripts/check_all.py`、`scripts/check_impact.py`、`scripts/check_impact_rules.json`、`scripts/check_runtime.py`、`scripts/deploy_hot.py`、`scripts/model_load.py` 时跑 `test_check_all.py`、`test_impact_rules_contract.py`、`test_check_runtime.py`、`test_deploy_hot.py`、`test_model_load.py` |
| 插件命令/hooks/MCP | `test_command_frontmatter.py`、`test_plugin_contract.py`、`test_usage_mcp_stdio.py`（MCP 直启的 stdio 帧契约）、`test_plugin_package.py`、`test_plugin_runtime.py`、`test_session_start_channels.py`、`test_restart_notice.py`、`test_zusage_doctor.py`（体检命令）、`test_test_file_layout.py`（测试文件布局契约，新增测试文件后必跑）；共享文件同时同步并检查漂移 |
| 上下文扩展（`extension-main.cjs`、`extension-view-*.js`、`zusage.py` 上下文查询、抓包 hook） | `extension-phase1.test.cjs`、`extension-views.test.cjs`、`test_context_queries.py`、`engine-patch.test.cjs`；新增包内文件必跑 `test_release_tool.py`（旧版解包器契约）；宿主加载入口/页面、工具与唤起链需桌面验收 |
| 市场行情中心（`src/market/`、`market-engine.cjs`、`extension-market.cjs`、`extension-view-market.js`、`market_mcp.py`） | `tests/market-core.test.cjs`、`market-xport.test.cjs`、`market-providers.test.cjs`、`market-service.test.cjs`、`market-gateway.test.cjs`、`market-lifecycle.test.cjs`、`market-product.test.cjs`（直接打构建产物，专锁层间接缝——改跨层符号后必跑）、`tests/extension-market.test.cjs`、`tests/extension-view-market.test.cjs`、`tests/test_market_mcp.py`；改分片先 `python3 scripts/build_market.py` 再跑；激活零外网、视图渲染与 owner 选举需隔离实例验收；`MC-LC` / `MC-GW` / `MC-PROD` 与 `test_market_mcp.py` 只在 POSIX 上运行（Windows 上显式跳过并写原因），`MC-PROD-W1` 只在 Windows 上跑 |
| 账号管家（`account-core.cjs`、`account-quota.cjs`、`inject-main.cjs` account-hub 段、`05-account-hub-capsule.js`、`09-account-hub-settings.js`） | `account-hub.test.cjs`（引擎与带真实退出接线的主进程段；Windows ACL 用例只在 win32 运行）、`overlay-account-hub.test.cjs`（零足迹、转义、双语、帧时序、焦点）、`inject-main-lifecycle.test.cjs`（before-quit 与 armed 延后清理）、`overlay-status-rotator.test.cjs`（区间计数）、`overlay-prompt-enhance.test.cjs`（热重载交接）；真实账号的切换重启、顶栏胶囊挂载与宿主退出确认框需桌面验收 |
| 文档/本地化 | 路径、相对链接/锚点、JSON 示例、双语对应与 manifest 一致性；涉及默认值/协议时加对应契约测试；README 安装文案的自包含契约见 `test_install_prompt_contract.py`（文案里的命令须与 `install-prompt-smoke.py` 实跑的一致） |

宿主真实 CLI 沙箱测试和交互演示见 [测试说明](tests/README.md)。它们使用真实 ZCode、认证和模型，可能联网/消耗 token，不属于默认纯隔离测试；测试对象必须指向自有临时 HOME、插件库存与夹具。
真实桌面安装会改客户端文件；默认回归不得接触个人数据库、配置、真实插件库存或客户端。语法通过、手工 hook 成功、Windows 收尾夹具通过均不能替代自然 SessionStart/重启/多窗口/远端实机证据。

宿主行为排查与客户端升级体检：

- 查宿主行为以引擎主文件（macOS 桌面为 `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs`）为最高证据，先 grep 数据的生产函数再追消费链；grep bundle 必须 `LC_ALL=C grep -a`（NUL 被当 binary 会静默丢结果）；kebab-case 字段要同时搜 camelCase（如 `disable-noninteractive`→`disableNonInteractive`）。bundle 混淆符号随版本轮换，`plugin-commands-cli-smoke.py` 探测配方失配时修配方，不得退回模拟 catalog。
- 客户端升级后按六项体检：状态条可见（桥指纹登记）、`python3 -B tests/plugin-commands-cli-smoke.py` 通过命令 catalog 断言、技能列表含 `zcode-token-usage`、MCP `token_usage` 可调、SessionStart 同步与逐问速率行出现、tooltip/设置面板正常。
- 回归断言按域拆分、分开报错：真实行为回归（catalog、协议、打包文件集）优先于文档断言；长期红的测试等于没有测试，不得让一个失配域掩盖另一域的新回归。

## 7. 文档、本地化与已知差异

- `README.md` 与 `README.zh-CN.md` 保持一致；`README.en.md` 在功能、限制、安装、发布范围上对应，英文可链接中文详细文档，但要标明语言。
- 用户可见文案沿用现有字典/语言分支：桌面浮层独立保存 `zusage3.lang` 并跟随 `--font-mono`/`--ui-font-size`，CLI 使用配置 `lang`；不能假设共用开关。市场条目保留 `description_i18n`，不为改显示名擅改 slug、市场名、命令或配置键。
- 配置键、默认值、协议、兼容性变更时更新 `config.example.json`、相关 README、[用户指南](docs/user-guide.md)、插件 README/命令/hooks/技能；设计或发布链变化同时检查维护/设计文档。
- JSON 示例不得含注释，路径占位须说明替换；检查仓库相对链接、标题锚点及示例能否解析。
- 文档核对要点（命令命名与命名空间、设计笔记的速度两态/常驻进程/`current` 口径、分项联网边界）见 [.zcode/rules/docs.md](.zcode/rules/docs.md)。修改对应领域时结合源码/契约测试核对，不顺手改业务逻辑或宣称正式渠道已有 main 功能。

## 8. 发布与外部操作边界

先读 [开发与发布](docs/maintaining.md#发布插件)、[仓库发布技能](.zcode/skills/zcode-github-release/SKILL.md)及其引用文档，不复制旧操作而跳过校验；链路契约与陷阱（分发文件登记处、热/冷文件、渠道判定、更新器反馈）见 [.zcode/rules/install-release.md](.zcode/rules/install-release.md)。

- 本地同步 ≠ 打包 ≠ 校验 ≠ 发布预演 ≠ 提交/tag/Release/渠道推送；源码改版、正式渠道发布、用户安装副本升级是不同步骤。
- 两份 `.zcode-plugin/plugin.json`、`.claude-plugin/plugin.json` 与根 `marketplace.json` 的插件身份/版本须一致；正式渠道清单是生成的 `marketplace-release.json`，不要覆盖源码市场入口。
- `release_tool.py build` 的输出目录须尚不存在，包只含枚举分发文件；`verify` 校验身份、文件集、SHA256 与安全解包，参数示例见维护文档。
- `publish --dry-run` 不是离线检查：仍有 GitHub 只读 preflight，要求已提交源码、本地/远端 tag 与目标提交一致、Release 不存在及非空 UTF-8 更新说明；油猴脚本的构建输入（`scripts/build_mobile_userscript.py`、`scripts/build_overlay.py`、`src/mobile/`、`src/overlay/`）也须已提交，预演同样把两份产物构建到 `--manifest` 所在目录。预演不授予正式发布权限。
- 更新渠道由 `readChannel` 按注册来源**和市场缓存清单**共同判定：清单为 zip 源的 GitHub/GitCode 来源是 Release 渠道（ZIP、manifest、版本一致，安装后由 `verifyCommittedRelease` 复核宿主安装记录）；清单为源码路径的仓库来源判为 `market` 渠道，与本地目录来源同链，由宿主插件管理器按清单直接更新。原「市场清单必须与 Release 一致」的安装前校验门（`validateCatalog`）已按维护者决定移除，不要重新加回。不静默切换用户市场来源，不启用被禁用插件；渠道判定陷阱见 [.zcode/rules/install-release.md](.zcode/rules/install-release.md)。
- `--publish`/`--confirm` 是工具安全门，不是用户授权的替代。提交、推送、tag、创建 Release、渠道写入均按**当前明确授权**执行，本指南不授予持续发布权限；用户调用[发布技能](.zcode/skills/zcode-github-release/SKILL.md)时，授权范围以该技能写明的默认全链为准。
- 渠道分支（`plugin-releases`、`plugin-releases-gitcode`）只进不退：tip 只能从远端当前 tip 快进，禁止孤儿提交、强推、换根（用户授权也不豁免）；任何会话推送之后都做消费者验收——两端 tip 一致、旧 tip 是新 tip 的祖先、停在旧 tip 的克隆 `pull --ff-only` 后清单版本正确。宿主的市场克隆按快进跟进，断链即全体渠道用户静默卡在旧版（issue #497）。改渠道的交付方式，或在规格/规则里写下「宿主如何消费渠道」之前先取证；细则见[发布技能](.zcode/skills/zcode-github-release/SKILL.md#渠道分支不变量硬约束)。
- 实际目标仓库先检查 `git remote -v`，不要混用 fork/上游；源码/渠道 branch、tag、Release 必须分别确认。
- `fork` 配置双 push URL：`git push fork` 同时推送 GitHub（ByteRax）与 GitCode 镜像（gitcode.com/tanranran/zcode-token-usage-statusbar）；`gitcode` 远程仅用于单独核对或恢复，`origin` 仍只读。GitCode 承载国内更新渠道：`plugin-releases-gitcode` 分支清单 + 同 tag Release 资产，由 `release_tool.py publish --gitcode-repo`（需 `GITCODE_TOKEN`）在 GitHub 发布验收后生成，见[双远程同步](docs/maintaining.md#双远程同步)。更新器的双渠道校验必须一起改并有测试锁定；GitCode 段推送认证未配置时该段失败属预期，不代表 GitHub 段失败。
- 维护文档旧 CRLF 修复步骤含破坏性重新检出命令，**不要执行**；保存已有修改，用独立工作树/新检出验证字节。也不要把安装 `--dry-run` 概括为完全无本地副作用。

## 9. 完成标准

交付简要说明：
- 改了什么以及原因；有哪些行为/兼容范围保持不变。
- 实际执行的检查与结果；跳过/未执行的检查及原因，不隐去失败或平台跳过。
- 是否已同步插件副本；是否更新安装缓存/稳定运行文件；是否需要重开会话或完全重启客户端。
- 尚存限制与需要实机验证的部分。只有相应日志、测试、加载诊断或正式渠道证据齐全，才能宣称功能正常、安装成功、远端恢复或发布完成。

## 10. 并发与耗时纪律

依据是 2026-11-23~26 的会话耗时拆解：主会话的时间模型生成占 43%、限流重试 15%、等子代理 12%，近一半的轮次由后台通知或 goal 续跑触发。数据、根因与审查调度的完整规则见 [specs/review-agent-concurrency.md](specs/review-agent-concurrency.md)，配套工具（一键检查、保守选测、运行时辅助、负载判据、选择性部署）的契约见 [specs/dev-loop-speed.md](specs/dev-loop-speed.md)。

- **子代理**：默认模型的 subagent 一次只跑一路，机械活（跑测试、批跑变异、清单比对）交 `review-runner`（固定 GLM-5.3-FlashX）；每路写死工具调用上限，报告只回结论；派发前跑 `python3 -B scripts/model_load.py`，把预计用时告诉用户。
- **合并工具调用**：互不依赖的读、查、跑放进同一步，多条命令并进一次 Bash。只调一个工具的步骤占那一周的 72%，每一步都固定多一次等首字和一次推理。
- **回归先定向**：迭代期间只跑 §6 对照表里受影响的测试文件，或用 `python3 -B scripts/check_all.py --changed`（先 `--plan` 看它会选什么；选测的通过不是全量通过），提交或收口前跑一遍全套（`python3 -B scripts/check_all.py`）。全套每遍约 3~5 分钟，同一个任务里不重复跑；基线对照只在排查既有红灯时做。同一仓库的多个 worktree 同时要跑全量时由 `check_all.py` 的互斥锁自动串行，后到的等锁（默认 600 秒）；无人值守脚本要把退出码 4（BLOCKED，没跑）与 1（FAILED，跑了有失败）分开处理。
- **上下文**：一个任务一个会话。在已有会话里开新任务前查一次 `token_usage(scope="current")`，「上下文容量」达到 20 万 token 就提醒用户新开会话或 `/compact`（自动压缩要到约 56.5 万 token 才触发，超过 30 万后每步多花约 7 秒）。子代理的长输出落文件，主会话只读结论。
- **限流后续跑**：上一轮因 `rate_limited` 重试耗尽而失败时，先 `TaskStop` 在途的默认模型 subagent，再跑 `python3 -B scripts/model_load.py`；结论为「拥挤」就告诉用户并建议错峰，等用户决定。
- **后台通知**：subagent 完成通知触发的新一轮只做汇总、修复、收尾；没有待修项就汇报并结束，不自动再派一轮。
- **等外部结果**：知道要等很久的命令（机器人 review、远端回读、全套测试）一次给足 `timeout`（最长 600000 毫秒），让命令自己等到结束；不短轮询，不用 `sleep` 反复调用。
- **交互改动自测**：改了点击、悬停、焦点这类交互，交付前在真实页面走一遍完整点击路径（合成事件驱动不动 hover 卡，见 [.zcode/rules/tests.md](.zcode/rules/tests.md) §4），再请用户验收。
