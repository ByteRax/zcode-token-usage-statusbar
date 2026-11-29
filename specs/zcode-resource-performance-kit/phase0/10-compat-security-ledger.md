# 10 · 兼容性 / 分发 / 安全台账

Phase 0 只读调查。工作树 `feat/resource-performance-center @ 5789903`；上游参考 `_ref/zcode-lagfix @ 520b224`（已核对 `git rev-parse`）。所有 file:line 均指本工作树（上游另注明）。

## 1. 分发与生命周期影响

### 1.0 六处分发登记处（新增/改名文件必查，install-release.md:9-15）

`sync_plugin.check_manifests`（sync_plugin.py:105-159）交叉校验：① `sync_plugin.FILES`(:27-45) 与 `release_tool.SYNC_FILES/SOURCES/NAMES`；② `release_unpack.PLUGIN_FILES`(:29-41)/`ALLOWED_FILES`(:42-43)；③ 两份运行清单 `install.py RUNTIME_FILES`(:90) 与 `overlay_install.py RUNTIME_FILES`(:70 附近) + `cold_files`(:743)；④ `restart_notice.py` hashes 白名单(:59)；⑤ 两份 `plugin.json` 的 `packageLayout.files`(.zcode-plugin/plugin.json:94-141)；⑥ 契约测试 `tests/test_plugin_package.py`、`test_plugin_runtime.py`、`test_release*.py`。

### 1.1 ① 新 overlay 分片 `src/overlay/05-resmon-*.js`、`05-perf-*.js`

- 字典序插入点：`05-perf-*` 落在 `04-status-rotator-data.js` 之后、`05-project-open-folder.js` 之前；`05-resmon-*` 落在 `05-project-open-folder.js` 之后、`05-status-rotator-runtime.js` 之前（目录清单 `ls src/overlay/` 实测；先例 AGENTS §2 代码地图 `05-project-open-folder.js` 行）。
- `scripts/build_overlay.py` 零依赖拼接并校验 `_CLOSURE_ANCHORS` 跨分片闭包符号表（AGENTS §2）；新分片的导出符号必须登记，否则构建报错或产物缺符号。
- 构建联动：`sync_plugin._maybe_build_bundles`（sync_plugin.py:162-176）目前硬编码 build_overlay/build_quota/build_puller 三个构建器——本次不改该表（仍走 build_overlay），但若新增独立构建器必须同步此列表。
- **移动端影响（必须守卫）**：`scripts/build_mobile_userscript.py` 经 `desktop_bytes()`→`build_overlay.assemble_bytes(src/overlay)`（build_mobile_userscript.py:56-65、85-89）把**完整桌面 overlay 逐字节内嵌**进两份油猴脚本（specs/mobile-userscript-build.md:14、:27）。新增分片自动进入接收端。守卫：
  - 接收端激活前置 `window.__zusageMobileMode = true`（src/mobile/20-overlay-loader.js:179），并置 `__zusagePluginState.mobileRelayEnabled=false`（:181-183）；00 分片已有读取先例（src/overlay/00-boot-state-i18n.js:50），dispose 时恢复原值（src/mobile/40-fallback-ui.js:89-91）。
  - 新分片在 `mobileMode===true` 时**不得**：挂顶部 A/B/C 组件、创建 PerformanceObserver/rAF 循环/采样定时器、包装任何宿主方法、发 pluginRequest——远控页面（zcode.z.ai/remote）无宿主主进程，采样既无意义又耗电；既有 sysmon 格本身就是本地 scope 渲染（`!d.remote && !d.not_local`，src/overlay/06-instance-dom-and-styles.js:239 ④），V2 观测须同款门控。
  - 所有新观测器/定时器必须挂进 `__zusageDispose` 代际清理链（specs/mobile-userscript-build.md:46）。
- **油猴纪律仍适用**：普通功能提交不构建、不暂存、不提交两份 `.user.js`、不升 `@version`；`sync_plugin.py` 与 `--check` 均不处理油猴产物（specs/mobile-userscript-build.md:21）；已提交快照允许落后（:21），发版提交才重建并升版本（:23）。验收：日常同步后两份快照字节/mtime 不变（:54）。

### 1.2 ② `sysmon-client.cjs` 改为 `src/sysmon/NN-*.cjs` + `scripts/build_sysmon.py`（分发文件名不变）

- `sysmon-client.cjs` 以**文件名**出现在全部六处登记：sync_plugin.py:40、install.py:90、overlay_install.py:70 与 :743（cold_files）、restart_notice.py:59、两份 plugin.json:125、release_unpack.py:31。分发名不变 ⇒ 六处登记零改动；`src/sysmon/` 分片与构建脚本**不进分发**（先例：`src/overlay|quota|puller`，AGENTS §2）。
- 必须做的链路改动：`sync_plugin._maybe_build_bundles`（sync_plugin.py:163-168）加入 `("build_sysmon.py", …)`，`--check` 走同一构建器校验产物一致性；新增 `node --check sysmon-client.cjs` 已在现有校验清单（AGENTS §6）。
- **preserved/基线风险**：插件→运行目录同步有 hash 基线保护（overlay_install.py:711-739）：运行文件字节 ≠ `plugin-runtime.json` 记录 hash ⇒ `preserved` 跳过(:726-735)；无记录时按 mtime 判(:729)。`sysmon-client.cjs` 自 v356 起热换（install-release.md:29），若运行目录曾被 deploy_hot 热修（hash 领先插件缓存基线），改生成物后首次同步可能 preserved——这不是基线漂移缺陷而是保护生效。**安全部署顺序**（AGENTS §3 + install-release.md:36）：
  1. `python3 scripts/build_sysmon.py` 生成产物 → 语法/回归通过；
  2. `python3 -B scripts/deploy_hot.py --dry-run` 甄别（specs/dev-loop-speed.md 契约）；
  3. 三方比对运行目录 hash / 插件缓存来源 hash / marker digest（install-release.md:34），确认无领先热修；有 preserved/来源身份不符 ⇒ 停止并报告，不强制覆盖；
  4. 备份 `.pre-<原因>-<时间戳>` → 同目录临时文件 `node --check` → 原子 mv；写前写后各 `cmp` 一次（install-release.md:36）；
  5. `sysmon-client.cjs` 是热模块：loader `hotReloadMainModules` 同拍热换 + 重建后按现存订阅重放并回放最近 cfg/projectPath（inject-main.cjs:1508-1510）——改造必须保持该回放语义；`hot_reload:false` 或旧 loader 回退为重启生效（install-release.md:29）。

### 1.3 ③ 冷文件 `inject-main.cjs` 改动（V2 多窗合并 + 新 pluginRequest 动作）

- `inject-main.cjs` 是**唯一冷文件**（AGENTS §2；install-release.md:29）：ipcMain 监听、订阅表（:229-234 `sysmonSubs/Configs/Paths/SubMeta`）、pluginRequest 入口（:1003、:2791-2792、:1450-1545 sysmon 段）都在体内，只能随完全重启生效；部署后只记录并报告待重启，不自行退出/重启（AGENTS §3）。
- 新 pluginRequest 动作必须注册在既有可信入口白名单内（plans/02 §4:75「不得把任意路径/命令作为 IPC 请求」）；沿用 `sysmon-sub`/`sysmon-refresh` 形状（inject-main.cjs:1450、:1539-1541 cfg/projectPaths 校验）。
- 冷清单两处同源不许漂移：`overlay_install.py cold_files`(:743) 与 `plugin-updater.cjs recordRestart` cold 判定（install-release.md:29）——本次不改清单成员，仅改内容，不触发。
- `restart_notice.py` hashes 白名单(:59) 含 `sysmon-client.cjs`/`inject-main.cjs`/`overlay.js`：生成化不改文件名 ⇒ 无需改；冷文件变更由 `overlay_install.py:746` 的 `restart_hashes` 写入 `.plugin-restart-required`，⚙ 红点承载提醒（install-release.md:26）。

### 1.4 ④ `THIRD_PARTY_NOTICES.md` 与 `commands/resource-monitor.md` 的打包可行性

- **`commands/resource-monitor.md`：放行**。`layout_path` 对 `commands/[A-Za-z][A-Za-z0-9_-]*\.md` 放行（release_unpack.py:68）；plugin.json `"commands": "commands"` 是目录声明，`declared_resources`（release_unpack.py:188-208）只校验目录内 .md 齐全，无逐文件登记。需同步：sync_plugin.py `PLUGIN_ONLY_FILES`(:59-63) 加一行（`RELEASE_PLUGIN_FILES`/`RELEASE_ZIP_FILES` 自动派生 :90-95）→ release_unpack.py `PLUGIN_FILES`(:36-39) → 两份 plugin.json `packageLayout.files`(.zcode-plugin/plugin.json:103-107) → 契约测试。命令文件内 `${ZCODE_PLUGIN_ROOT}` 引用的脚本必须在包内（release_unpack.py:211-226）。
- **`THIRD_PARTY_NOTICES.md`：当前契约不收**。顶层文件仅放行 `[A-Za-z][A-Za-z0-9_-]*\.(py|cjs|js)`（release_unpack.py:66-67）；子目录仅 `hooks/*.py`、`commands/*.md`、`skills/zcode-token-usage/SKILL.md`（:64、:68）；`.md` 白名单外一律「non-whitelisted ZIP path」拒绝(:285)。AGENTS §2 明言扩展文件「不要为它放宽 release_unpack.py」。漏登记会让旧版解包器无法升级（曾两次事故，install-release.md:14）。**建议**：上游 MIT 版权与来源表并入 `README.md`（已在包内，PLUGIN_ONLY_FILES:53）或 LICENSE；若坚持独立文件须有意放宽 `layout_path` 正则 + 全部六处登记 + `test_release_tool/test_release_unpack` 契约更新，成本高且违背既有纪律，不推荐。
- `REQUIRED_FILES = ALLOWED_FILES`（release_unpack.py:49）：正式包必须完整，新增文件一旦入清单即成必查项。

### 1.5 WorkBuddy 插件副本链

`scripts/sync_workbuddy_plugin.py FILES`(:27-28) 仅 `usage_mcp.py`、`zusage.py`、`usage_stats.py`、`wb_usage.py`、`token_pricing.py`、`wb-overlay.cjs`。**`sysmon-client.cjs`/`overlay.js`/`inject-main.cjs` 均不进 WorkBuddy 副本** ⇒ 本次四项改动都不触发它；但若顺手改 `usage_stats.py`（统计/速率公共库，plans/02 §1:16 提到新增归因只读层可能触碰）则必须跑 `python3 scripts/sync_workbuddy_plugin.py --check`。

### 1.6 部署组合与总顺序

建议单批顺序：先冷后热可减少「新渲染端等冷文件」窗口，但任何顺序都必须按 §2 矩阵兼容：`src/overlay 分片 → build_overlay → sync_plugin（构建+副本+清单校验）→ build_sysmon → 部署 inject-main.cjs（冷，待重启）与 sysmon-client.cjs（热换）→ deploy_hot.py --dry-run → 备份+原子替换 → 触发/等待重注入并取代际证据`（`diag-0.json` 的 `FATAL.*` 归零/消失或 `gen` 递增，install-release.md:37；后台节流可使轮询延迟数十分钟，未取得证据前措辞「已部署、待重注入验证」）。**绝不整目录覆盖、不借重装绕过 preserved**（install-release.md:35）。

## 2. 热/冷部署组合与兼容用例（写入 D10，plans/05:18）

帧契约基线：V1 = `{v:1, ts, cpu, mem, disk}`（sysmon-client.cjs:466-473，:603 module.exports）；V2 目标结构 plans/02 §4:60-75（generation/seq/逐指标 sampledAt/quality/state，V1 双向降级：75）。

| # | 组合 | 要求的行为 |
|---|---|---|
| C1 | 新 overlay + 旧 sysmon-client + 旧 inject-main | 只读 V1；V2 UI 请求新动作 → 主进程无 handler，必须显式降级提示「需要完全重启以加载新采样器」，不得假成功、不得报错风暴、不得把 V1 字段当 V2 解析 |
| C2 | 旧 overlay + 新 sysmon-client + 旧 inject-main | 新采样器**默认输出 V1 形状**（v:1 同名字段照常填充）；旧渲染端忽略未知成员；新采集失败不得让 V1 cpu/mem/disk 消失 |
| C3 | 新 sysmon-client + 新 inject-main + 旧 overlay | V1 字段双写过渡期照常；V2 成员旧端不读即无害；旧端订阅启停（want>0 才采样）语义不变 |
| C4 | 新 overlay + 新 sysmon-client + 旧 inject-main（冷文件未重启） | 同 C1：V2 订阅/多窗合并/新动作不可用，显式「需要完全重启」；sysmonSubMeta 回放路径（inject-main.cjs:1508-1510）在旧主进程下不可依赖 |
| C5 | 旧 loader（无 hotReloadMainModules） | 全部 .cjs 回退重启生效（install-release.md:29）；交付措辞区分 |
| C6 | 热换窗口竞态 | loader dispose→清 require.cache→重建期间帧不串代际：generation 门控（plans/02 §6:87）、重建后按现存订阅重放（inject-main.cjs:1508-1510） |
| C7 | V2 帧异常输入 | 乱序/旧 generation/NaN/null/负计数丢弃；有效 0 ≠ null；逐指标 sampledAt 不被他指标更新（plans/02 §4:75；specs/statusbar-system-status.md:31-32 过期口径 `max(3×周期,20s)`） |

D10 测试必须覆盖 C1-C7 每条 + `hot_reload:false` 分支（install-release.md:29）。

## 3. 命令与元数据

- 现有命令 5 个：`context/install-overlay/uninstall-overlay/usage/zusage-doctor`（`ls plugins/zcode-token-usage-statusbar/commands/`）。命令名=文件名、无 `/插件名:` 前缀（install-release.md:54）；命名正则 `^[a-z0-9][a-z0-9_:-]{0,63}$`（test_command_frontmatter.py:17）⇒ `resource-monitor` 合法。
- **frontmatter 白名单仅 `description`、`argument-hint`**（test_command_frontmatter.py:16）；`disable-noninteractive` 等字段曾被引擎解析并整体踢出桌面补全（同文件头注 :4-8；AGENTS §5「命令、技能与元数据」）——新命令只写这两个字段，非交互可用性由此保证。
- 命令调用 Python 的既有范式：commands 是 Markdown 提示词，经宿主 Bash 执行 CLI；`usage.md:10-11` 写明 `python3 → python → py -3` 回退（Windows `python3` 可能是 Store 存根）。新命令沿用该文字回退链；hooks.json 的 `||` 链（plugins/.../hooks/hooks.json，`python3 … || python … || py -3 …`）只属 hook 通道，命令不经过它。
- 新 `/resource-monitor report|status|benchmark|restore` 约束：不接管外部 `/lagfix`（命令名空间天然隔离，plans/03 §6:96）；背后若新增 Python 工具：stdout=机器报表不夹日志（AGENTS §4 stdio 契约）、诊断走 stderr；有 stdin 帧则入口 `reconfigure(encoding="utf-8")`（AGENTS §4，中文 Windows 管道代码页陷阱）；**Python 3.8 兼容**（见 §6）；新增 .py 若进分发须走 §1.0 全部登记（或作为运行目录工具进 RUNTIME_FILES——`install_monitor` 手动收尾命令先例，install-release.md:24）。

## 4. 日志/报告文件安全约束

既有可复用范式（file:line）：

- **受限临时文件/目录**：`runtime_lock.bounded_mkstemp`(:19)/`bounded_tempdir`(:40)（单次 `O_CREAT|O_EXCL`/`os.mkdir` 快错、仅 FileExistsError 换名、至多 16 次）；`_discard_tmp`(:141)；`file_lock`(:160)。全项目**禁裸 `tempfile.mkstemp/mkdtemp`**（install-release.md:23，Windows 挂起/权限语义）。
- **路径与身份校验**：`release_unpack.read_bounded`(:102-110)（lstat 非符号链接 + fstat 正则文件 + 上限）；`member_path`(:171-185)（拒 `\`、`:`、控制字符、`..`、Windows 设备名）；symlink/设备拒收(:286-289)。日志清理的身份复核可复用同一手法。
- **既有写运行目录范式**：`inject-main.cjs:570-599` diag-`<n>`.json——每窗口独立文件、写 HERE、`config.diag!==false` 门控、约 15 拍一次、`fs.writeFileSync` 覆盖写、**无轮转无上限**。诊断滞后性已知：「diag 约每 15 次拉取才落盘」「diag-0.json 是非活跃窗口不能当泵健康探针」（install-release.md:36）。新持久日志不能沿用此模式，须自建轮转。
- **上游保留策略规格（只读参考，勿抄 3.10 语法）**：`_ref/zcode-lagfix/docs/specs/v0.3.8-log-retention.md:10-54`——只删白名单直接子项；日期真实 round-trip（年 2020-2100、合法月日闰年）；目录本身非 symlink/Junction 否则全跳过；50MB 预算（5-1000 可调）60s 一扫；mtime 升序删；10 分钟最小年龄；活动文件永不删；删前重 lstat 复核身份/大小并按当前大小修正预算；失败跳过不重试风暴、同文件每进程告警一次；不可删超预算宁可超额；14 天独立过期；明确不做 truncate/回收站/外部 rm。测试范式 `tests/log_budget.mjs`（vm+假 fs 全覆盖 9 场景，不写磁盘）。

目标项目实现约束清单（持久诊断日志：默认关；50MB/每文件 5MB 轮转/14 天；plans/03 §6:92）：

1. 运行目录根 lstat 校验：非普通目录/是 symlink/Junction ⇒ 本次及后续全部跳过，仅告警一次（上游 :20-24 语义）。
2. 白名单文件名（本插件前缀+固定名+日期段），`path.dirname(resolve(name))===运行目录`、`lstat` 普通文件、非链接三重校验，任一不满足跳过；不做递归删除、不调用外部 rm/del。
3. 删除前二次 lstat 复核身份+大小（TOCTOU）；活动日志与 mtime<10min 的文件不删；删除失败跳过、每文件每进程告警一次、宁可超额。
4. **绝不删除**：宿主 DB（`~/.zcode/cli/db/*`）、宿主配置、项目文件、其他插件日志（zcode-lagfix 的 `observe-*.jsonl`/`*.log` 不在本插件白名单）、`plugin-runtime.json`/`.plugin-restart-required`/锁文件（OS advisory 锁永久保留，install-release.md:81）。
5. 预算口径只统计白名单内非活动文件；每 60s ≤1 次扫描；收到渲染端真实配置后才开始。
6. 日志行本身只记删除数量/剩余 MB/文件名（上游 :63——文件名是本插件固定命名，无用户内容）。

**报告导出与脱敏边界**：优先渲染端 Blob 下载（不新增主进程写文件路径、不触碰 shell）；主进程写文件仅在用户显式指定时，经 `bounded_mkstemp` 同目录临时文件+原子替换；脱敏预览在渲染端展示层完成，导出前强制过预览（plans/03 §6:92「导出前审查/脱敏预览」；plans/05 U09:59）。报告状态分未注入/已注入未采样/有效/暂停/不兼容（plans/03 §6:92，参考上游 `lagfix_report.py` 的 diagnose/print_* 结构 :134/:303/:816——注意其语法不兼容处见 §6）。

## 5. 隐私红线清单（评审检查表）

不得进入日志/报告/帧/diag 的内容（plans/02 §6:91、plans/03 §6:92、plans/05:75）：

- [ ] 对话正文、消息内容、turn 文本（任何形态的采样/日志/报告）
- [ ] 按键字符/输入文本——输入只允许时序代理值（plans/03 §1:20「不读取按键/文本，不阻止事件」）
- [ ] 工具参数、API key、Cookie、OAuth 凭据、任何 `enc:*` 信封内容（AGENTS §5 凭据契约：凭据只在内存）
- [ ] URL（含 WebSocket 连接诊断 URL——既有先例已去 query/fragment：specs/mobile-userscript-build.md:48）
- [ ] 完整文件路径（除既有 sysmon 项目卷字段，见下条）；新字段一律 basename 或卷标
- [ ] 远端身份/工作区身份/`workspace_identity`（远控接收端连非空 workspace_identity 都递归拒绝，specs/mobile-userscript-build.md:35）
- [ ] 宿主会话内容、guest 页面 src/标题/历史（plans/03 §1 browser 行）
- 允许的匿名标识：window/pane/session 匿名短哈希、脚本 `basename:line:col`（plans/03 §6:92）；T1 回调名同样 basename:line:col 且未知包装放行（plans/03 §1 T1 行）。
- CDP 监听、遥测、自动联网诊断：**一律不新增**（plans/02 §6:91「不开启CDP、不上传」；plans/04 不可变要求 :7）；本插件更新链既有联网边界不扩大（AGENTS §5 安装、数据保护与网络）。
- 用量数据库只读不变；性能模块不新增正文读写（plans/02 §6:91）。
- 既有口径注意：V1 磁盘帧已含 `project.path`（inject-main.cjs:1502 项目卷过滤，白名单 ≤32 卷 :1485）且磁盘 tooltip 展示项目卷——这是**已发布的既有字段**，不属于新增违规；但 V2 新增指标/日志/报告**不得**再引入完整路径，报告导出层须把项目路径脱敏为卷标/basename（写入测试，plans/05:75「完整路径不得出现」指报告与日志）。

## 6. 配置与语法兼容

- **`state.show.sysmon` 默认关**：`show` 表 `sysmon: 0`（src/overlay/00-boot-state-i18n.js:688），注释明确「默认关——保持状态栏精简，排序卡里打开」(:94-96)；老用户 `zusage3.show` 经归一化合并、排序经 `zuBarOrderNormalize` 自动补尾不重置（:110 附近）。新增显示键沿用：默认 0、归一化只补缺不改旧值。
- **`zusage3.sysmonCfg` v1→v2**：`normalizeSysmonCfg` 单点归一化（:197/:697/:840——「损坏/缺字段经归一化回缺省，不重建对象引用」）；跨窗 storage 同步只在 JSON 相等才写 state 防回写循环（src/overlay/06-instance-dom-and-styles.js:3355-3359）。v2 归一化要求（plans/02 §5:81）：旧 metrics/format/interval/disk/阈值/卷配置**不重置**、新增项不擅自强开、阈值非法回填旧值并解释。AGENTS §4「配置只合并需要的键，保留未知键、用户显式关闭与个人路径」的 localStorage 对应做法：load 时缺字段补默认、保存只写本插件自有键（LS 表 :89 `sysmonCfg: "zusage3.sysmonCfg"`），绝不整体重写其它 `zusage3.*`；纯展示配置变更不触发采集重建（plans/02 §5:81）。
- **Python 3.8 兼容清单**（AGENTS §1/§4：Python 3.8+ 是用户运行要求）：
  - 可用：海象 `:=`、f-string `=`、`typing.Literal/Protocol/Final`、`from __future__ import annotations`、`functools.cached_property`、`importlib.metadata`。
  - 不可用：`dict | dict` 合并（3.9）、`str.removeprefix/removesuffix`（3.9）、运行时泛型下标 `list[str]/dict[str,int]`（3.9；注解位置须配 `from __future__ import annotations`）、`match` 语句与 `X | Y` 类型联合（3.10）、`zoneinfo`（3.9）、`graphlib`（3.9）。
  - **实证风险**：上游 `lagfix_report.py:71` 用 `list[dict]`、`:201` 用 `float | None`（3.9/3.10 语法）——移植报告工具必须降写，直接照抄会在 3.8 解释器 ImportError/TypeError。
- **Node 侧**：根目录无 `package.json`/`engines`/Node 版本声明（AGENTS §1）；宿主为 Electron 内置 Node（任务书口径 24），`node --check` 用开发机 Node——宿主与开发机版本可能不一致，新 .cjs 避免仅最新 Node 语法（如 `node:` 前缀导入已有先例可查，稳妥做法沿用既有文件风格）。`.cjs` CommonJS、`"use strict"` 既有风格；`.js` 浮层注入浏览器、var/保守 ES（src/overlay 各分片实证）；无构建步骤、零第三方依赖（AGENTS §1）。新增 .cjs 必须过 `node --check`（AGENTS §6 校验清单）。

## 7. 外部 lagfix 共存与授权边界

上游标记与检测方式（全部只读核对，`_ref/zcode-lagfix @520b224`）：

- asar 注入行正则 `SIGNATURE`（patch_install.py:84-85，`;import("file://…/lagfix-main.cjs").then(()=>null,(e)=>console.error("[lagfix] load failed",e));`）与 `LAGFIX_MARK = b"lagfix-main.cjs"`(:87)；运行目录 `~/.zcode/zcode-lagfix`(:63)、optout `.lagfix-optout`(:65)、锁 `app.asar.lagfix.lock`/`app.asar.lagfix.monitor.lock`(:67-68)、待收尾包 `app.asar.lagfix.tmp`(:69)。
- 渲染端唯一占用标记：`window.__lagfixObs`（lagfix-observe.js:178-179 单次挂载即置 true；主进程经 `executeJavaScript("!!window.__lagfixObs")` 探测，lagfix-main.cjs:136）。
- 设置落盘：运行目录 `settings.json`（lagfix-main.cjs:546）+ 面板 `lagfix.settings.v1` 语义（plans/03 §5:69）；日志预算由渲染端 localStorage `logMaxMB` 随样本回传（lagfix-main.cjs:433-434）。
- 同类插件让位：`install_monitor.py` 的 peer 机制——`_peer_pendings`(:120) 按同目录其它注入插件的 pending 包识别，`PEER_STALL_S=300`(:48) 判僵尸、活动 peer 让位(:137-149)。

目标项目检测外部 lagfix 的**只读信号**（plans/03 §4:65，未知形态 fail closed）：宿主插件登记（overlay_install.py:569 已有 inventory.plugins 读取先例）、asar 内 `lagfix-main.cjs` 字样/注入行（只读检索，不复制目标项目 patch_install 的写入路径）、`window.__lagfixObs`、外部 pending 文件（`app.asar.lagfix.tmp` 等）、`~/.zcode/zcode-lagfix/settings.json`/`lagfix.settings.v1`。检测到外部 lagfix 运行时：资源监控独立运行、**新增宿主补丁暂停**、不重复高开销观察器/定时器包装、不调用外部 off、不删外部配置/日志、不自动卸载（plans/03 §4:65）。

**授权迁移流程**（plans/03 §4:65）：联合检测 → 向用户显示字段映射/风险 → 用户自行停用/卸载旧插件（必要时完全退出）→ 核实原补丁不接管（`__lagfixObs` 消失、注入行不在、无 pending）→ 用户显式启用本插件并通过能力检查。现有安装器单事务处理 asar（specs/asar-single-transaction.md；install-release.md:31），保留其他插件标记/锁/待收尾；**遇外部 pending 避免覆盖**，按实际 fingerprint 重打、失败保留原状。

**本任务不得执行**（AGENTS §8:90-91 + plans/04:7 + plans/03 §4:65）：不自动安装上游 lagfix；不自动重启客户端；不卸载/停用外部插件；不自动合并/发布/tag/push；未获当前明确授权不 commit；不删运行目录绕过并发或热修保护（install-release.md:81）；不静默切换用户市场来源（install-release.md:64）；`--publish`/`--confirm` 是安全门不是授权替代（install-release.md:90）。

## 8. 兼容矩阵

| 维度 | V1（现状） | V2（本计划） | 兼容动作 |
|---|---|---|---|
| sysmon 帧 | `{v:1,ts,cpu,mem,disk}`（sysmon-client.cjs:466-473） | plans/02 §4:60-75 | 新采样器默认 V1 形状；V1 字段双写过渡；C1-C7 |
| 订阅入口 | pluginRequest `sysmon-sub`/`sysmon-refresh`（inject-main.cjs:1450/:1539） | 多窗需求合并 + 新动作 | 新动作进可信入口白名单；旧主进程无 handler ⇒ 显式降级 |
| 订阅回放 | sysmonSubMeta 回放 cfg/projectPath（:1508-1510） | 保留并扩展 | 热换重建后必须回放，不得丢订阅意愿（plans/02 §6:91） |
| 渲染门控 | `!d.remote && !d.not_local`（06 分片:239） | 沿用 + mobileMode | `window.__zusageMobileMode===true` 时零挂载零观测（§1.1） |
| 配置 | `state.show.sysmon=0`、`zusage3.sysmonCfg` v1（00 分片:688/:197） | schemaVersion:2（plans/02 §5:81） | 归一化保旧值；show 合并不重置；storage 同步防回写 |
| 分发 | 六处登记（§1.0） | 文件名不变；新增 commands/resource-monitor.md | 登记四处同步（sync_plugin PLUGIN_ONLY、release_unpack、两份 plugin.json、契约测试） |
| 油猴脚本 | 整体内嵌桌面 overlay（build_mobile_userscript.py:56-89） | 新分片自动内嵌 | mobileMode 守卫；发布快照纪律不变（§1.1） |
| WorkBuddy | 六文件副本（sync_workbuddy_plugin.py:27-28） | 不涉及 | 除 usage_stats.py 外零联动 |
| 外部 lagfix | 未感知 | 只读检测 + 迁移授权 | fail closed；不接管 /lagfix；§7 边界 |
| Python 工具 | 3.8+（AGENTS §1） | 报告/维护工具 | §6 语法清单；上游语法降写 |
| 日志 | diag-`<n>`.json 无轮转（inject-main.cjs:570-599） | 持久日志默认关+轮转 | §4 六条纪律；不碰白名单外任何文件 |

## 9. 风险台账（前 12）与缓解

| # | 风险 | 缓解 |
|---|---|---|
| R1 | 新 overlay 分片漏登记 `_CLOSURE_ANCHORS` 闭包符号 ⇒ 构建失败/产物缺符号 | 改分片必跑 `build_overlay.py --check`；符号先在构建器登记（AGENTS §2） |
| R2 | `THIRD_PARTY_NOTICES.md` 入包被旧版解包器拒收 ⇒ 用户升级断链（曾两次事故，install-release.md:14） | 版权并入 README.md/LICENSE；不为它放宽 release_unpack.py（§1.4） |
| R3 | sysmon-client 生成化后运行目录领先热修 ⇒ 同步 preserved 卡住 | deploy_hot --dry-run 甄别 + 三方比对；preserved 即停即报告，不强制覆盖（§1.2） |
| R4 | deploy_hot 把并行会话未验证改动扫进运行目录（install-release.md:35） | 部署前核对既有差异属本次范围；写前 cmp 失败即停（install-release.md:36） |
| R5 | 冷文件未重启时新 UI 请求新动作 ⇒ 报错风暴或假成功 | C1/C4 显式降级「需要完全重启以加载新采样器」；进 D10 |
| R6 | 新 sysmon-client 输出丢 V1 字段 ⇒ 旧渲染端格消失/loading 永挂 | V1 形状默认输出 + 双写过渡；C2/C3 用例 |
| R7 | 移动端内嵌新观测分片 ⇒ 远控页面挂 rAF/observer，耗电+误采样 | `mobileMode` 早退守卫 + `__zusageDispose` 链；`tests/mobile-userscript-behavior.test.cjs` 加零挂载断言 |
| R8 | 旧 loader 无热换 ⇒ 交付误称「已热更」 | 按 §1.2 部署证据链措辞；代际证据取 `FATAL.*` 归零/`gen` 递增（install-release.md:37） |
| R9 | 持久日志误删（符号链接、伪造日期、活动文件、宿主 DB） | §4 六条纪律全落地 + vm 假 fs 回归（上游 log_budget.mjs 范式）；宁可超额 |
| R10 | 路径/URL/正文泄入报告或帧 | §5 检查表 + 导出前脱敏预览；报告层禁完整路径测试（plans/05:75） |
| R11 | 上游 3.9/3.10 语法抄入（lagfix_report.py:71/:201 实证）⇒ 3.8 崩 | §6 语法清单评审项；新 .py 跑 3.8 语法门（或 `from __future__ import annotations`） |
| R12 | sysmonCfg v2 归一化重置老用户阈值/开关 ⇒ 静默丢配置 | 归一化只补缺不改旧值（plans/02 §5:81）；非法阈值回填旧值并解释；U05「旧 cfg 迁移」用例（plans/05:55） |

## 10. 待验证

- 宿主 Electron/Node 实际版本号（影响 Node 语法上限与 `app.getAppMetrics` 字段语义，plans/02 §2:23）——本阶段未实机取证。
- 宿主 4.x 的 DOM/store/分页契约（plans/03:7 要求重新验证，不沿用老选择器）。
- `window.__zusagePluginState.mobileRelayEnabled=false`（20-overlay-loader.js:181-183）是否足以让新观测分片在远控页零挂载，还是必须额外判 `__zusageMobileMode`——实现时以实测为准。
- 油猴脚本管理器对内嵌体积增长（预计再增数十 KB）的容忍度。
- zcode.z.ai/remote 页面是否已有其他 PerformanceObserver（避免双观察器）。
- `THIRD_PARTY_NOTICES.md` 若维护者坚持独立成文件，需先在目标客户端引擎核对旧解包器行为并走有意放宽流程（§1.4）。
- 上游 v0.4.5 browser pane 归因的宿主选择器在当前 ZCode 版本是否存在（plans/03 §1 v0.4.5 行）。
