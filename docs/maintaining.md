# 开发与发布

[返回首页](../README.zh-CN.md) · [用户指南](user-guide.md) · [测试说明](../tests/README.md)

首页只介绍安装与使用。本页保留文件结构、实现约束和发布流程，供维护者参考。

## 文件说明

| 文件或目录 | 用途 |
|---|---|
| `install.py` | 桌面一键安装与卸载，管理运行目录、独立 MCP 和 `/usage` 注册 |
| `patch_install.py` | 在客户端入口增删本项目注入行，自检后原子替换；不靠备份回滚客户端。附带三平台零驻留 app.asar 更新自愈监听（macOS launchd / Linux systemd / Windows 计划任务；`watch-install` / `watch-remove` / `watch-status`，`watch-heal` 是监听回调，系统级 systemd 场景执行 `/usr/lib/raxbox` 下 root 属主脚本副本）。Windows 计划任务注册被系统拒绝（`schtasks /Create` 拒绝访问，留痕 `asar-watcher-register.json` 的 `create_failed`）时，每次会话启动改经 WMI 拉起会话期退出守望 `watch-exit`：等客户端全部退出后盯 `app.asar` 身份戳 30 分钟，一变就走 `watch-heal` 补回后自退（单实例、寿命上限一周、心跳 `asar-watch-exit.json`）；体检在 Windows 的 `create_failed` 建议里转述它在不在值守（issue #1116）。自愈落盘时客户端仍在跑（更新后自动重启抢在自愈前启动）且 `heal_second_jump_enabled` 显式 true 时，`second-jump` 等待器会在会话静默后温和重启一次 ZCode 装载注入（⚙ 面板开关，默认关，一次性，30 分钟窗口） |
| `install_monitor.py` | 提醒重启、确认加载，以及受校验的待替换文件收尾 |
| `overlay.js` | 桌面状态条、明细面板和 tooltip；由 `src/overlay/` 分片经 `scripts/build_overlay.py` 拼接并去注释的产物（行号与分片逐行对应），注释只在分片里 |
| `scripts/js_strip_comments.py` | 六个拼接产物（`overlay.js`、`quota-client.cjs`、`model-puller.cjs`、`sysmon-client.cjs`、`pet-library.cjs`、`market-engine.cjs`）共用的去注释器：只删注释、不动任何空白与行号；构建器 `assemble_bytes(..., strip_comments=True)` 显式去注释（不再按分片数隐式决定），词法层不可判定的残余歧义由独立裁判兜底，用例见 `tests/test_js_strip_comments.py` |
| `scripts/verify_js_transform.py` + `verify_js_transform.cjs` + `scripts/vendor/acorn/` | 去注释转换的独立验证器：vendored acorn（MIT，仅开发/发布工具链，不随插件或 Release 分发）从零解析原文与产物，做语法/AST/Token/注释域重构/Token 行号向量五重核对（行号向量独立于替换实现，钉 CR/LF 合并行号契约）；候选直读实际交付产物文件（不重派生）；裁判报告按严格结构校验。油猴侧按模板形态契约验证 `OVERLAY_CODE` 真实绑定与消费（解构改写、属性键误计、参数/解构遮蔽、不可达消费、读错变量全 fail-closed）。`sync_plugin --check` 之后的 quick 步、`deploy_hot` 写运行目录前的候选字节验证与发版 `preflight` 都强制运行，验证环境缺失按失败处理（fail-closed）。裁判用的 Node 按「调用方显式指定（`check_all.py` / `deploy_hot.py` 的 `--node`、验证器 CLI 的 `--node`）→ PATH 上的 `node` → 环境变量 `ZUSAGE_TEST_NODE`」解析（PATH 上没有 node 的 Windows 开发机把宿主自带的 ZCode.exe 指过去；显式指定的路径不存在不回落），三处都没有才按验证环境缺失处理。用例见 `tests/test_verify_js_transform.py`、`tests/test_build_registry.py` |
| `scripts/deploy_hot.py` | 热部署：写运行目录前对六个拼接产物的最终候选字节做独立转换验证，验证状态显式建模（`VERIFIED_TRANSFORM` 是唯一满足部署要求的结论；产物级合并无原文、原文派生失败、旧签名构建器一律 `BLOCKED`，parse-only 不冒充转换验证）；验证缓存键绑定产物名＋原文摘要＋候选摘要＋验证等级＋验证器材指纹（器材换字节即换命名空间）；`install_file` 替换前核对「这批 sha 在本进程有完整验证记录」，写后回读不一致按现场判定三态（rolled_back／rollback_conflict／rollback_failed），绝不自动覆盖他方内容，甄别备份保留供人工恢复；备份期复核与原子替换之间的微秒窗口为本机制固有边界，窗口内第三方写入会在事后以 rollback_conflict 如实报告（现场保留）；并行树分片合并的原文与候选出自同一份合并快照（临时目录存续期内现建），仓库级 git 常量按 (repo, HEAD) 记忆化 |
| `scripts/hot3.py` | 全面热更新 3.0 的组合协议（`deploy_hot.py` 的私有模块，规格 [specs/hot-update-3.md](../specs/hot-update-3.md)）：每个任务（工作树）冻结一份相对自己分叉点的增量，运行目录的组合恒等于「基线＋有序任务向量」的纯函数，可离线重放、不回读同伴活树；发布走「无锁冻结与组合验证 → 锁内读集校验与 epoch 预留 → 写入与就绪清单 → 锁外取证 → 复核提交」，失败按前镜像联动恢复、崩溃按事务日志接管；撤销只动本任务、依赖不满足返回最小阻断链；静态契约（重复的插件请求动作名、域 abi／id）在组合阶段拒绝；两步回收（计划 → 宽限期 → 锁内二次校验）与可配的保留上限；`--watch` 只监视本树已登记输入并把连续保存合成一批，`--preview` 只对带隔离标记的测试根发布。运行目录采纳协议后（`.main-gen/hot3/store.json` 在），`deploy_hot.py` 的部署一律走协议（`--files`／`--reason`／`--dry-run`／`--wait`／`--report-json` 语义不变；不带 `--reason` 不写盘，先 `--dry-run` 看计划）。把现有运行目录纳入协议：`python3 -B scripts/deploy_hot.py --migrate --dry-run` 先看 shadow 盘点，再带 `--reason` 采纳（规格 §2.1）；结局码、撤销／停用／恢复／只读诊断／回收的命令（§12）与恢复手册（§13）见该规格 |
| `scripts/analyze_bundle.py` | Release 包体分析器：按分发清单逐文件归因 raw/压缩体积（`--zip` 读真实条目压缩字节并单列 zip_file_bytes/中央目录开销，其余为 DEFLATE-9 独立估算并明确标注）、内容重复分组、`--compare-ref` 增量（按两边实际分发集合并集，ADDED/REMOVED/RENAMED/MODIFIED/UNCHANGED；无效 ref 报错退出；历史清单声明存在但读取失败按「历史分析不完整」处理、缺失文件不标 ADDED，历史读取全部用固定解析后的 commit SHA）、单文件预算按 raw 口径、硬限制独立于软预算报告且软配置不可覆盖（`release_tool.py` 为准）、`--release-manifest` 联合校验（复用 `release_unpack` 协议解析，不重复实现）、`resources` 资源级归因（base64/SVG/CSS/语料按分片→产物映射，解码与压缩口径分开标注）与 `advisories` 治理建议 |
| `scripts/verify_qr_payloads.py` | 二维码离线解码验收（开发工具）：Apple Vision（JXA）解码仓库内六张码的合成矩阵（原图/深浅底/展示尺寸档），payload 对 `tests/test_contact_qr_assets.py` 与 `specs/contact-support.md` 双源权威常量核对；解码器不可用的环境显式 NOT RUN（exit 3），哈希测试不替代解码验收；不访问码指向的任何 URL |
| `inject-main.cjs` | 主进程加载器，跟踪窗口会话，监听数据库变化并推送快照 |
| `renderer_bridge.py` | 渲染端会话节点身份桥：按版本指纹补丁，表外版本严格推导后自动补丁与回滚 |
| `zusage.py` / `usage_mcp.py` | 查询库、CLI、快照接口和 stdio MCP 工具 |
| `plugin-updater.cjs` / `plugin-release.cjs` | 插件更新调度、正式 GitHub Release 检测与更新日志拉取/缓存（`plugin-notes-cache.json`，非发布素材） |
| `plugin-storage.cjs` | 跟随宿主插件存储位置，不假设固定 HOME 路径 |
| `runtime_lock.py` / `release_unpack.py` | 跨进程锁、可信同步与受限安全解包 |
| `marketplace.json` | 本地源码市场入口 |
| `src/sysmon/` + `scripts/build_sysmon.py` | 系统资源采样器 `sysmon-client.cjs` 的分片源码与零依赖拼接脚本（`--check` 校验逐字节一致） |
| `src/pet/` + `scripts/build_pet.py` | 宠物素材库与智能伙伴（PC4）主进程服务 `pet-library.cjs` 的分片源码与零依赖拼接脚本（`--check` 校验逐字节一致；`scripts/build_pet_anim_ext.py` 是依赖 Pillow 的开发用派生脚本，不进一键守卫） |
| `src/assets-view/` + `scripts/build_assets_view.py` | 会话资源中心视图页 `extension-view-assets.js` 的分片源码与零依赖拼接脚本（产物只进插件目录；`--check` 校验逐字节一致） |
| `resmon_tool.py` | 资源监控与性能优化中心的只读体检 CLI（`/resource-monitor` 命令背后） |
| `scripts/perf_cdp_probe.cjs` | 开发诊断：只读 CDP 渲染性能探针，连本机调试端口取 Performance 指标差值与 rAF P95（仅显式 `--out` 落 JSON） |
| `scripts/probe_host_compat.cjs` | 开发诊断：宿主 DOM 选择器契约只读探针（`--snapshot` 存档 / `--live` 实测） |
| `scripts/retro_digest.py` | 开发诊断：只读 Git 返工簇复盘信号统计 |
| `plugins/zcode-token-usage-statusbar/` | 可独立分发的插件包、命令、技能、钩子与运行文件副本 |
| `sync_plugin.py` | 从根运行文件同步插件副本（先构建桌面、额度、模型拉取、采样器、宠物、行情与资源中心视图页等分片产物），`--check` 检查漂移 |
| `release_tool.py` | 打包（成员 DEFLATE-9 压缩，文件集与内容确定）、校验和需授权的 GitHub 发布 |
| `config.example.json` | 运行设置模板；真实 `config.json` 不入库 |
| `tests/` | 隔离回归、真实宿主 CLI 沙箱测试和交互演示 |

插件专有入口位于包内：`overlay_install.py` 管理浮层安装；`token_rate.py` 查询逐问速率；`hooks/session-start.py` 处理会话启动；`hooks/prompt-submit.py` 记录提问并注入上一轮速率背景行。

`specs/` 里栈基（#712 系列分叉点）之后仍活跃维护的规格保留（市场、PC4、会话资源、统计中心等 35 份），其余历史规格已删除：设计取舍、验收口径与事件记录都在 git 历史里（`git log --all -- specs/<文件名>`、`git show <提交>:specs/<文件名>`）。源码注释、测试说明与文档里残留的 `specs/…` 提法如指向已删文件，不对应工作树里的任何路径；现行行为契约以源码与测试为准，规则层在 [docs/rules/](rules/)。


## 为什么插件仍需要客户端注入

当前插件体系提供命令、技能、子智能体、MCP 和钩子，但没有本项目所需的原生状态栏挂载接口。插件**可以作为安装渠道**：由命令或启动钩子运行安装器，给客户端 `app.asar` 主入口写入加载器引用。安装渠道与渲染方式是两回事，不是“能注入就不能做成插件”。

加载器运行于 Electron 主进程，向每个窗口注入状态条并跟踪其焦点会话。查询使用本地数据库，窗口间不靠全局最近会话猜测。

入口引用使用绝对 `file://` 地址与动态 import，指向稳定运行目录，而不是带版本号的插件缓存。这样插件升级换缓存路径不会让客户端引用失效。

客户端打包结构或完整性策略改变时，这条非原生路线可能不再兼容；不得把自动修复描述为无条件保证。

## 运行目录与开发模式

标准安装的运行目录为 `~/.zcode/zcode-token-usage-statusbar/`，包含脚本、个人配置和诊断。标准安装不直接依赖 clone 目录，但**本地插件市场后续更新仍需要其配置的来源目录**，不能一概建议删除源码。

开发时可直接引用仓库：

```bash
python install.py --dev
```

此时不要删除或移动仓库。重跑不带 `--dev` 的安装器可切回稳定目录。

代码修改后先检查并同步插件副本。`sync_plugin.py` 构建桌面 overlay、额度客户端和模型拉取产物，再同步共享清单；它的普通同步和 `--check` 都不处理油猴脚本。

油猴脚本（`zusage-mobile.user.js`、`zusage-mobile.debug.user.js`）的构建产物不入库：两份脚本随桌面插件的正式 Release 作为资产分发，仓库只在发版时由 `release_tool.py publish` 自动构建并上传。日常功能提交不构建、不暂存任何油猴产物，也不升脚本 `@version`。需要本地预览时手动构建到仓库根的 `dist/`（已被 Git 忽略）或用 `--out-dir` 指定其它目录：

```bash
python3 scripts/build_mobile_userscript.py                      # 构建到 dist/
python3 scripts/build_mobile_userscript.py --out-dir /tmp/预览目录
python3 scripts/build_mobile_userscript.py --check              # 只读核对 dist/ 里的两份产物
```

两份脚本各自的 `@downloadURL`、`@updateURL` 指向最新正式 Release 的同名资产，调试版更新后仍是调试版。`scripts/check_all.py` 会按当前源码在临时目录构建、做语法检查并跑一次只读 `--check`，不在仓库根留产物。构建细节见 `scripts/build_mobile_userscript.py` 的模块说明，更新方式见[用户指南](user-guide.md#移动端远程控制页面)。

```bash
python3 sync_plugin.py
python3 sync_plugin.py --check
node --check overlay.js
node --check inject-main.cjs
```

不要通过直接删运行目录来更新文件；同步器用可信 hash 基线保护本地热修、协调并发更新。overlay、查询库与主进程插件模块（十个 .cjs 子模块：六个基础模块 + v356 起的 sysmon-client.cjs + mobile-relay.cjs + python-runtime.cjs + v554 起的 pet-library.cjs）可热更新（子模块经 loader 热换循环），`inject-main.cjs` 和 `app.asar` 内的持久中继钩子在完全重启后生效。中继钩子的写入与待替换流程由 `patch_install.py` 维护，纪律见 [docs/rules/install-release.md](rules/install-release.md)。

## 渲染端桥与客户端升级

客户端官方升级会整体替换 `app.asar`，主进程加载器与渲染端桥都会被抹掉。`SessionStart` 钩子会自动重打加载器，并对渲染端桥调用 `ensure_deployed`（已注入时也幂等补一次）。

- 已登记版本按 `HOST_TARGETS` 的资产 SHA256 与混淆名精确补丁；版本已登记但资产哈希不符（宿主 build 漂移）仍 fail-closed 拒绝。
- 表外版本先走 `derive_target` 的严格推导：唯一 `styles-*.js`、唯一 SessionPane 锚点、注册表/key/topic 绑定、组件参数与 store 形状、topic import 目标全部核验通过才补丁；任何一项缺失或重复即跳过并降级为数据库轮询，状态条其它指标不受影响。
- 自动补丁带固定标记：表内版本按指纹还原，表外版本按标记剥离（字节还原），卸载链同样支持。
- 维护者登记新客户端版本时，可对原始 asar 直接推导出可粘贴条目：

```bash
python3 renderer_bridge.py derive /Applications/ZCode.app/Contents/Resources/app.asar
```

补丁后需完全退出并重启客户端才生效；桥只负责分栏/主标签页身份路由，缺失时降级为数据库轮询，不借用其它窗口或历史来源。

## 测试

在仓库根目录运行，不操作真实插件库存或客户端配置：

```bash
python3 -B scripts/check_all.py --dev     # 日常迭代（预检 + 按风险选出的必要范围）
python3 scripts/build_sysmon.py --check
python3 scripts/build_pet.py --check
python3 scripts/build_assets_view.py --check
python3 scripts/build_corpus.py --check
python3 sync_plugin.py --check
```

浮层测试里以注释行为锚的切片和断言经 `tests/helpers/overlay-extract.cjs` 的 `readOverlaySource()` 取源码（带注释的分片拼接）；产物不带注释，拿 `overlay.js` 找注释锚点会失配。只用代码行当锚点的测试可以直接读产物；核对产物字节用 `readOverlayProduct()`。

真实 CLI 沙箱测试、交互演示与覆盖边界见 [tests/README.md](../tests/README.md)。Windows 收尾的隔离测试不等于 Windows 实机验收；手动执行钩子成功也不等于自然 SessionStart 已触发。

改桌面界面时的设计系统入口（Token、原语、改 UI 流程、UI Lab 开发预览与视觉回归脚本）见 [docs/ui/DESIGN.md](ui/DESIGN.md)。

## 双远程同步

主仓库是 GitHub 的 ByteRax fork；GitCode（`tanranran/zcode-token-usage-statusbar`）是国内镜像。`fork` 远程配置了两条 push URL，`git push fork` 的任意 refspec（分支、tag、渠道分支）都会依次推送 GitHub 与 GitCode；`git fetch fork` 仍只读 GitHub。

- `origin` 指向上游 xhwxt，只读；`gitcode` 远程用于单独核对镜像或在主推送被拒时恢复，日常推送不需要单独调用。
- GitCode HTTPS 推送需要个人访问令牌：首次 `git push fork` 时按提示输入 GitCode 用户名与令牌（令牌作为密码），macOS 钥匙串随后缓存。令牌未配置的机器上 GitCode 段失败，但 GitHub 段可能已推送成功；两段都幂等，补配令牌后重推即可。改用 SSH 须先在 GitCode 登记公钥。
- GitCode 仓库由平台导入功能初始化，分支、tag 与渠道分支和 fork 一致；不要在 GitCode 单独提交，镜像分叉会让后续推送被拒。
- GitCode 承担两类角色：代码镜像，以及插件更新的国内渠道。更新渠道由 `plugin-releases-gitcode` 分支上的 GitCode 版渠道清单与 GitCode Release 资产构成；`release_tool.py publish --gitcode-repo …` 会在 GitHub 发布验收后自动创建/复用同 tag Release、上传 ZIP 与 manifest 并生成该清单（需 `GITCODE_TOKEN` 环境变量，令牌走 query 参数，不落盘、不进日志）。发布流程见[发布插件](#发布插件)。
- 从本仓库 `git worktree` 建立的临时工作区共享远程配置，渠道推送同样双发；全新 clone 没有该配置，只会推 GitHub，需要镜像时把 GitCode 显式加入推送目标。

## 发布插件

普通用户无需运行发布工具。

### 本地打包与校验

每次正式发布插件新版本时，在独立发布 worktree 内更新两份 `plugin.json` 和根 `marketplace.json` 的插件版本，并递增 `src/mobile/00-meta.js` 的 `@version`。新脚本版本必须高于上一正式 Release 的脚本版本（以该 Release 的 `zusage-mobile.user.js` 资产为准）。脚本版本独立编号，正式版与调试版必须一致。将三个 manifest 与脚本版本源纳入专用 `release: vX.Y.Z` 提交，tag 指向该提交。油猴脚本产物不提交：`release_tool.py publish` 按发布提交的源码自动构建正式版与调试版，随 Release 作为资产上传；脚本不加入插件 ZIP。正式 Release 验收后合并源码 PR。

若正式版已经发布但漏升脚本版本，脚本管理器不会把同版本号的新字节当作更新：在源码里递增 `@version`，随下一次正式发版生效；要立即更正已发布 Release 的资产，须按发布技能的[发布失败与回退](../.zcode/skills/zcode-github-release/references/publish-failures.md#要求替换已发布版本)取得用户对该动作的明确授权，不移动既有 tag。若发版前又改动桌面浮层或油猴脚本源码，无需手工重建脚本：`publish` 每次都按当前发布源码现建两份产物（预演也会构建到发布目录供检查），`build` 与 `verify` 仍只管插件 ZIP 与清单。

在发布 worktree 根目录执行，输出目录必须尚不存在：

```bash
python3 sync_plugin.py
python3 release_tool.py build --repo OWNER/REPO --out /tmp/zusage-release-build
```

`OWNER/REPO` 要换成明确的目标仓库。构建生成：

- `zcode-token-usage-statusbar-v版本号.zip`
- `release-manifest.json`
- `marketplace-release.json`

两份油猴脚本不在这里生成：`publish` 的预演与正式发布会把它们构建到同一个输出目录。

再次校验，把 ZIP 路径换成构建输出的实际路径：

```bash
python3 release_tool.py verify --repo OWNER/REPO \
  --zip /tmp/zusage-release-build/zcode-token-usage-statusbar-v版本号.zip \
  --manifest /tmp/zusage-release-build/release-manifest.json
```

打包只包含枚举的分发源码，不收集本地配置、数据库、诊断或个人备份；校验器检查身份、文件集、SHA256 和安全解包。

### 发布预演与正式渠道

`release_tool.py publish --dry-run` 使用同样的 `--repo`、`--zip` 和 `--manifest` 参数，并必须提供 `--notes-file /绝对路径/release-notes.md`。先核对上一正式 tag 到目标提交的实际变化，生成非空 UTF-8 更新说明（仅「新功能」「修复与改进」两章节，必要提醒并入相关条目）；不要只填版本号。预演会展示完整正文，说明变化后应重新预演。预演仍要求相关源码已提交、目标仓库权限可用、本地与远端 tag 指向该提交且 Release 尚不存在；它不是绕过这些前置条件的离线检查。

油猴脚本由 `publish` 自动构建：预演与正式发布都先把 `zusage-mobile.user.js` 与 `zusage-mobile.debug.user.js` 构建到 `--manifest` 所在的发布目录，计划的 `userscripts` 列出这两份产物。正式发布时它们与 ZIP、`release-manifest.json` 一并上传，草稿回读要求资产恰为这四个名字并逐一比对字节，缺任何一份都不转正。`publish` 开始时把 `HEAD^{commit}` 解析成发布级固定 SHA 并贯穿整个 `preflight`；构建输入（六产物分片、`scripts/build_overlay.py`、`scripts/build_mobile_userscript.py`、`scripts/js_strip_comments.py`、`src/mobile/`、`src/overlay/`、验证器材）的清单来自该提交的 `ls-tree`、字节经 `cat-file` 物化成快照，不列可变工作树；六个拼接产物在快照上现建并验证，再与冻结 ZIP 对应条目逐字节绑定；油猴脚本在全部验证通过后于快照上**单次构建**（同提交两次构建逐字节相同由测试钉住），发布目录与自有快照目录各写一份，上传与内嵌核对只消费快照字节；内嵌 overlay 用 acorn 定位真实 `OVERLAY_CODE` 声明并核对模板形态契约，解码值对冻结 ZIP 里的 overlay.js 条目核对。

发布包取工作区字节，必须与 HEAD 逐字节一致。`.gitattributes` 固定 `eol=lf`，Windows 新检出也是 LF；在此之前检出的 Windows 工作区可能仍是 CRLF，预演会报 `line endings differ from HEAD`。先提交或暂存改动，再执行 `git rm --cached -r -q . && git reset --hard` 重新检出。

正式发布还需明确 `--publish` 与 `--confirm OWNER/REPO/v版本号`，先上传草稿并核验下载字节，再发布。提交、tag 推送、Release 和渠道清单推送分别需要授权；用户调用[发布技能](../.zcode/skills/zcode-github-release/SKILL.md)发版时按该技能的默认全链执行（提交与 tag 推送、GitHub Release 与 GitCode 镜像、两个渠道清单、源码 PR 合并，不再逐项询问），此外默认不替用户执行。

GitHub 自动更新要求已注册市场的 `marketplace.json` 指向同一个 Release ZIP/hash。维护者应将生成的 `marketplace-release.json` 作为渠道分支上的 `marketplace.json` 发布。[ByteRax 的 `plugin-releases` 渠道](https://github.com/ByteRax/zcode-token-usage-statusbar/tree/plugin-releases) 已发布 `v1.4.0` 一致清单，新用户注册 `ByteRax/zcode-token-usage-statusbar#plugin-releases`。未来发版须同步更新该清单，不能只上传 Release（`publish` 结束时会输出 `channelLag` 并在 stderr 警告清单滞后；发布目录已清理时可从正式 tag 确定性重建清单，见发布技能的[发布后收尾](../.zcode/skills/zcode-github-release/references/post-release.md)）；渠道分支只放清单与 `LICENSE`，提交对象由 `release_tool.py channel-commit` 生成（不推送），补推时用 `release_tool.py reconcile` 按成员内容对账而不要求重建包与线上包字节相同；不要擅自切换用户已有来源。渠道分支只能快进（宿主的市场克隆按 `pull --ff-only` 跟进，改写历史会让用户静默卡在旧版本），推送之后从停在旧提交的克隆做一次快进验证，见发布技能的[渠道分支不变量](../.zcode/skills/zcode-github-release/SKILL.md#渠道分支不变量硬约束)。

### GitCode 更新渠道

国内用户可将市场注册到 `https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode`（宿主按通用 git 来源拉取清单，ZIP 从 GitCode Release 资产下载并核对 SHA256）。发布时在 `publish` 追加 `--gitcode-repo tanranran/zcode-token-usage-statusbar`：

1. 前提：GitCode 镜像上已有同一个 tag 且指向发布提交。创建 Release 的请求（`tag_name`、`name`、`body`）不带 `target_commitish`，GitCode 官方 API 文档写的是不传则取默认分支的最新提交，缺 tag 时可能据此建出指向错误提交的 tag（未实测）；发布前核对镜像上的 tag（附注 tag 要看 `^{}` 行）：`git ls-remote gitcode 'refs/tags/vX.Y.Z' 'refs/tags/vX.Y.Z^{}' | tail -n 1 | cut -f1` 须等于 `git rev-parse 'vX.Y.Z^{commit}'`，细节见发布技能的「GitCode tag 闸门」。GitHub Release 验收通过后，工具自动在 GitCode 创建（或复用）同 tag Release，正文与 GitHub 一致，上传同一字节的 ZIP、`release-manifest.json` 与两份油猴脚本，回读逐字节核对，再按真实 `browser_download_url` 生成 `marketplace-release-gitcode.json` 到资产目录。
2. 将该清单作为 `plugin-releases-gitcode` 分支根目录的 `marketplace.json` 提交并推送（与其它分支一样经双 push URL 同步两台主机；该分支内容刻意与 `plugin-releases` 不同，指向 GitCode 资产 URL）。
3. 回读两个渠道分支，核对版本、ZIP URL 与 hash。任一渠道未就绪都不得宣称该渠道可更新。

GitCode 渠道的清单 URL 形状、下载主机白名单（`gitcode.com`/`file-cdn.gitcode.com`）与更新器校验（`plugin-release.cjs` 的 gitcode 分支）必须一起变更，并有对应测试锁定；首次接入渠道时以真实上传回读的 URL 为准。

### 官方插件市场

收录 PR `zai-org/zcode-plugins#119` 已提交（2026-11-07 核对仍 OPEN，合并前官方清单无本插件条目——**合并前不得宣称官方市场已收录**；合并后本句改回完成态表述，且每次核对以 `gh api` 回读实态）。收录目标形态：`external_plugins/` + 根 marketplace.json 注册；官方 validate.py 硬校验 manifest 与市场条目的 `description_i18n` 逐字一致。官方渠道不由本项目 Release 自动更新：收录合并后每次升版都要向该仓库再提一个收录 PR（未合并期间升版更新 #119 本身）（同步插件目录→validate→提交），是与 GitHub/GitCode 并行的第三条发布线；发版收尾清单应包含它，未提 PR 前不宣称官方渠道已更新。

项目内的 [发布技能](../.zcode/skills/zcode-github-release/SKILL.md) 提供检查与预演流程，不全局安装，也不随插件分发。源码 manifest 提升版本不等于远端渠道或用户缓存已完成升级。

### 仓库改名

更新器已预埋改名迁移（契约见 [install-release.md §6](../docs/rules/install-release.md)）：改名后老用户的更新检查在旧名路径上遇到来源校验失败时，会向 GitHub 询问仓库当前名（API 的 `full_name`，兜底看网页 301 重定向）并按新名重查。**只有已升级到含该能力版本、且该版本已在主进程里生效的用户受益**，所以顺序不能颠倒。第 2–6 步里的 GitHub 改名、提交、推送、发布 Release 与渠道写入都是外部写操作，须逐项取得**当前明确授权**（AGENTS.md §8），AI 助手不得把本节当作授权代为执行：


1. 先发布含迁移能力的版本，等老用户普遍升级**并重启过一次 ZCode** 后再改名：迁移代码在 `plugin-updater.cjs`、`plugin-release.cjs` 两个主进程子模块里（不是 `inject-main.cjs`）：运行 v258 以后加载器的客户端会在轮询周期内热换，更早的在野加载器与 `hot_reload:false` 用户要完全退出重开才生效。仓库没有遥测，可参考该版本 Release 资产下载量与近期 Issue 反馈判断普及度；停在更早版本的用户改名后只能按[用户指南](user-guide.md#切换已有市场到正式渠道)手动切换同名市场来源。
2. 在 GitHub 仓库设置里**只改仓库名，不要改 owner**；改名后**不要在旧名下新建同名仓库**。前者的风险是旧 owner 名可能被他人注册（仅当 owner 账号本身改名或被删除才会释放旧名，这是 GitHub 平台行为），后者会让重定向失效。第 2–5 步应连续完成：这段窗口里已升级用户的检查会成功迁移（写入 `repoMigration`）但看不到新版，期间不要发布任何改名前构建的包。
3. 把本地 remote 指向新地址。`origin` 是 xhwxt 上游、只读，不要动。`fork` 有两条 push URL（GitHub、GitCode 镜像），只改 GitHub 那条，GitCode 那条保持不变；单独执行 `git remote set-url fork <新地址>` 只改 fetch URL，GitHub 的 push URL 仍是旧名（靠 GitHub 重定向还能推成功，但不要依赖它）：

   ```bash
   git remote set-url fork https://github.com/<owner>/<新名>.git
   git remote set-url --push fork https://github.com/<owner>/<新名>.git https://github.com/<owner>/<旧名>.git
   git config --get-all remote.fork.pushurl   # 应为：新 GitHub 地址、原 GitCode 地址
   ```

   `release_tool.py publish` 会核对 `--repo` 是否为已配置的 GitHub remote（`git remote -v` 任一行匹配即可）。
4. **必须在 build 之前**更新仓库内的旧名并提交：`marketplace.json`、两份 `plugin.json`、插件目录 `README.md`、`overlay.js` 都在发布 ZIP 里，而 `release_tool.py publish` 的 preflight 要求 ZIP 与 HEAD 源码逐字节一致：构建之后再改这些文件会被拒绝（`ZIP is not the current repository source`）；不改就发布，则包里的文件仍是旧名。以 `git grep -n -i 'byterax'` 为准（大小写不敏感：技能测试里有 `bytERAX` 变体；owner 级提及无需改），已知位置：
   - 两份 `plugin.json` 的 `homepage`/`repository`；根 `marketplace.json` 的 `plugins[0].icon`（jsdelivr 地址不保证跟随 GitHub 重定向，须改新名；`owner.url` 是 owner 级地址，只改仓库名时不用动）。已分发的旧渠道清单与宿主缓存里的 icon 仍是旧名，CDN 缓存过期后可能 404，只影响图标外观；`docs/promo/icon.webp` 的路径与文件名冻结，不要为此移动文件。
   - 三份根 README（含 star-history 徽章，只在这三份里）、插件目录下的 `README.md`（随 ZIP 分发）与 `README_CN.md`（不随 ZIP 分发，但同样要改）、`docs/` 里的安装命令与链接。
   - `docs/promo/*.html` 与 `docs/promo/social-copy.md`：检查仓库名与链接，按[宣传图与功能截图](#宣传图与功能截图)重新导出受影响的图。
   - 浮层「反馈问题」链接：`src/overlay/09-instance-settings-and-notes.js` 的 `issuesUrl`。这是 overlay 变更，按 [repo-workflow.md §2](../docs/rules/repo-workflow.md) 的惯例升 `VERSION` 并补台账，改完经 `sync_plugin.py` 重新拼出 `overlay.js` 与插件副本。
   - 项目技能里写死的仓库：`.zcode/skills/zcode-issue-pr-resolver/scripts/triage.py` 的 `REPO` 及其测试与文档；`docs/rules/repo-workflow.md` 里的仓库地址与 `gh api` 命令。
   - 测试：只改**断言当前真实地址**的（如 `tests/test_plugin_contract.py` 的 icon 断言、`tests/overlay-settings.test.cjs` 的 `ISSUES_URL`）；`tests/plugin-release.test.cjs` 的 `OLD_REPO`、`tests/plugin-release-updater.test.cjs` 的 `REPOSITORY`/`RENAMED` 等**改名夹具刻意保留旧名或占位名**，批量替换会让改名用例变红。
   - 官方市场收录 PR 的 source 同样要改。

   更新器代码本身不含 GitHub 仓库硬编码（GitCode 镜像名 `NOTES_GITCODE_MIRROR` 不受 GitHub 改名影响）。
5. 以新名为 `--repo` **发布下一版**（流程见[发布插件](#发布插件)），使 `plugin-releases` 清单与包内 manifest 都烙新名。不要用改名前构建的包重发清单：包内 manifest 的 `repository` 取自构建时的 `--repo`，用新名 `--repo` 校验旧包时 `release_tool.py verify` 会报 `repository disagrees`，更新器的 `validateManifest` 也会拒绝。
6. 改名当天在 README 顶部与新版 Release notes 加迁移公告，并在[用户指南](user-guide.md#切换已有市场到正式渠道)补一句「仓库改名后同样适用」、把示例地址换成新名：已升级到含迁移能力版本的用户会自动迁移；更早版本的用户更新报「GitHub Release 资产来源或大小无效」时，按该小节切换同名市场来源，或改用 GitCode 镜像渠道（`plugin-releases-gitcode`，不受 GitHub 改名影响）。
7. 回读验收：新名下的 Release 与 `plugin-releases` 清单版本、ZIP URL 一致；用旧名注册的环境执行一次检查更新（宿主刷新市场时把已存的 `source` 原样写回，注册名不会被改写成新名，出处见 install-release.md §6），应看到新版本，且运行目录 `plugin-update.json` 出现 `repoMigration`；改名后也用旧名走一遍新用户安装（旧命令仍可用，首次检查会自动迁移）。若迁移后又想回到注册名（例如 `to` 消失），删除 `plugin-update.json` 里的 `repoMigration` 键即可，重新注册同一来源无效。

## 宣传图与功能截图

- README 首页图使用 `docs/promo/features/live/` 的 CDP 裁片。替换裁片前检查透明浮层背后的聊天内容，并遮挡本地路径。运行 `uv run --with playwright python docs/promo/shoot_cover.py` 导出中英文首页图。
- 「功能一览」共用实机裁片。中英文演示图由 `uv run --with playwright python docs/promo/shoot_features.py` 生成，状态条和插件面板由当前仓库的 `overlay.js` 渲染。
- 社交宣传图按 [docs.md §3](../docs/rules/docs.md) 用 `docs/promo/shoot.py` 指定布景和输出路径。

## 数据与性能

- 数字主要在模型请求完成入库后刷新，不把“查询实时”说成“流式逐字速率”。
- 本地以数据库写入事件触发查询，保留丢失事件的兜底心跳；常驻 Python 占用内存，不能笼统称“空闲零进程”。
- 远程查询有明确轮询周期，自动更新也有独立网络行为。
- 速度按 output（已含思考）计算；思考段（含 Claude 这类不单独上报思考的模型）使用请求开始至结束的时长，避免漏计首字之前的生成。

更多挂载约束、统计口径与诊断字段见 [设计笔记](design-notes.md) 和 [用户指南](user-guide.md#数据如何计算)。旧笔记中的测量值是特定版本的记录，不作为当前平台的性能保证。

## 状态轮播扩展词包维护

内置词包瘦身后，其余 15 个退役包与瘦身前完整版 `coding` 经「默认远程下载 + ⚙ 手动导入」装载。这批数据**独立于插件发版**：改一个 JSON、推上去，用户端最迟 1 天自动跟进。

### 数据源与生效链

- 唯一数据源：仓库 [docs/rotator-packs/extra-packs.json](rotator-packs/extra-packs.json)。`git push fork` 双推 GitHub 与 GitCode 镜像，两条源一次同时更新。
- 客户端下载链五源串行（任一成功即止）：GitCode Gitee 兼容 raw API → jsDelivr（cdn/gcore/fastly）→ GitHub raw。GitCode/GitHub raw 实时；jsDelivr 对 `@main` 有约半天到一天的缓存，落在那几条源上的用户晚一天拿到。
- 用户端仅在注入/导航时惰性查新，TTL 1 天（24 小时）；无定时器。下载成功写 `zusage3.rotatorExtra`，手动导入标记 import 来源、永不被远程覆盖。

### 更新流程

1. 编辑 `docs/rotator-packs/extra-packs.json`。每包 `{id, label:{zh,en}, phrases:{zh|en:{thinking|running|long:[...]}}}`，短语为字符串或 `{text, weight}`。硬限制（客户端逐包校验，不过整包拒收）：id 为小写字母/数字/连字符（`coding` 是内置包专用 id，撞名包被丢弃）；每条 1–500 字；weight 有限数 0<w≤100；单包 ≤4000 条；集合 ≤64 包。
2. 更新逐字锁并跑到绿：`tests/overlay-status-rotator.test.cjs` 的归档用例对数据算 SHA-256（前 15 个退役包一把、全量一把），改动必红，失败输出的 actual 即新哈希；也可用 `node -e` 按 `JSON.stringify` 后取 sha256 自算。这组锁现在当校验和用，防手改把文件改坏。
3. `git push fork`。不用发版、不用构建，产物不进插件 ZIP 与运行目录。

### 管理细则

- **加新包**：一律追加到 `packs` 数组末尾（`coding-full` 之后）——前 15 个退役包的哈希锁不用动，需更新全量哈希锁，并把包序断言（`RETIRED_PACK_IDS.concat('coding-full')`）补上新包 id。
- **改/删现有包**：同步更新对应哈希锁；删包平滑——客户端下次拉到新数据后该包自动消失，用户残留勾选由既有 `enabledPacks` 清洗安全丢弃。
- **急用不等 1 天**：⚙「导入词包 JSON」装最新文件立即生效且不被远程覆盖。若嫌 TTL 慢，可再调短 `ZU_ROTATOR_EXTRA_TTL_MS` 或加「重新下载」按钮（须新起一批次；TTL 已于 2026-12-06 由 7 天调到 1 天）。
- GitCode 匿名 raw API 走共享匿名额度，用光返回 429——客户端会快速落到下一源，无需处理。
