# Review 06：分发登记、命令/工具、升级兼容与文档一致性

- 审查者：独立 review（分发/文档域）
- 快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.pYbF8PiCwQ/rc`（rsync 自活动工作树，2026-11-29，排除 `.git`；下文 `file:line` 以快照为准）
- 基线：主工作树 v497（`~/Workspace/AI/Python/zcode-token-usage-statusbar/`）

## 结论

无 BLOCKER、无 MAJOR。分发登记八处全部齐整且被交叉校验与变异证实有效；`resmon_tool.py` 3.8 兼容、只读边界与输出契约实机验证通过；`THIRD_PARTY_NOTICES.md` 正确留在包外、旧版解包器契约未被放宽。剩 4 条 MINOR（文档两处事实性小误、待同步状态、一个 Windows 子进程输出健壮性小点）。

## BLOCKER

无。

## MAJOR

无。

## MINOR

1. **插件副本待同步（快照时刻状态，非登记缺失）**
   - `file:line`：快照根 `plugins/zcode-token-usage-statusbar/resmon_tool.py` 不存在；`--check` 报过期 9 文件（含 `resmon_tool.py`、`sysmon-client.cjs`、`overlay.js` 等）。
   - 原文：`插件副本过期: inject-main.cjs, plugin-release.cjs, quota-client.cjs, model-puller.cjs, sysmon-client.cjs, release_unpack.py, turn-stats.js, overlay.js, resmon_tool.py`
   - 为什么是问题：两份 `plugin.json` 的 `packageLayout.files` 已登记 `resmon_tool.py`，但插件目录没有副本；此刻直接 `release_tool.py build` 会在源文件枚举处失败。属标准流程中「改完根源码还没跑 `python3 sync_plugin.py`」的中间态（登记本身完整，`--verify-manifests` 绿）。
   - 建议：交付/出包前在活动树跑一次 `python3 sync_plugin.py && python3 sync_plugin.py --check`。我在快照内手工镜像根文件到插件副本后全套检查转绿，证明缺的只是同步这一步。

2. **`.zcode/rules/install-release.md:17` 对命令引用机制的转述不准**
   - 原文：`它经 \`${ZCODE_PLUGIN_ROOT}\` 被 \`commands/resource-monitor.md\` 引用`
   - 为什么是问题：`plugins/zcode-token-usage-statusbar/commands/resource-monitor.md` 全文没有 `${ZCODE_PLUGIN_ROOT}` 字面量，实际写法是「`python3 "<插件根目录>/resmon_tool.py" <子命令>`（插件根目录即本命令文件所在目录的上一级）」。登记结论（进两份运行清单、不进 RESTART_HASH_FILES）本身正确，但引用的机制名不存在，后人按字面找 `${ZCODE_PLUGIN_ROOT}` 会扑空。
   - 建议：把该短语改为「经命令文件里的『插件根目录相对路径』约定被 `commands/resource-monitor.md` 引用」。

3. **`.zcode/rules/overlay-ui.md`（多文件分片条目）分片插入位置与字典序不符**
   - 原文：`资源中心 10 个进程级分片按字典序插在 \`05-project-open-folder.js\` 之后、\`05-status-rotator-runtime.js\` 之前`
   - 为什么是问题：实际字典序是 `05-perf-observe/patch-registry/patches.js` < `05-project-open-folder.js`（`pe` < `pr`），三片 perf 分片排在 project-open-folder **之前**（快照 `ls src/overlay/` 实证）。「10 片整体插在 project-open-folder 之后」对 perf 三片不成立；「都在 `06-instance-dom-and-styles.js` 开启实例闭包之前」这一定弊害仍成立。AGENTS.md 两处（§2 表、§3）的表述（「均按字典序落在 `06-instance-*` 之前」「排在 `05-status-rotator-runtime.js` 之前」）是对的。
   - 建议：改为「按字典序落在 `05-status-rotator-runtime.js` 之前（`05-perf-*` 三片在 `05-project-open-folder.js` 之前，`05-resmon-*` 七片在其后）」。

4. **`resmon_tool.py` Windows 下 `process.exit(0)` 紧随 `stdout.write` 的截尾风险**
   - `file:line`：`resmon_tool.py:129-130`（NODE_SCRIPT 尾部 `process.stdout.write(JSON.stringify(out)); process.exit(0);`）
   - 为什么是问题：Node 在 Windows 上对管道的 stdout 写是异步的，`process.exit` 可能截掉尚未落盘的采样 JSON，Python 侧会间歇性地把真实采样误报为 `unavailable(empty-node-output)`（`resmon_tool.py:151`）。方向是 fail-closed（不产生假数据），但会造成 Windows 上间歇「不可用」。另注：`log_category_counts`（`resmon_tool.py:228-229`）`readlines()` 整文件读入内存，受 5MB 单文件轮转上界约束、风险有限。
   - 建议：NODE_SCRIPT 末尾改用 `process.exitCode = 0;`（不显式 exit，让写回调排空后自然退出），或在 `write` 回调里 `process.exit`。

## 测试缺口

无。5 条变异全部被杀死（变异在快照内做、逐条还原并复验归绿）：

| 变异 | 期望变红 | 实际结果 |
|---|---|---|
| M1 `sync_plugin.py` FILES 去掉 `resmon_tool.py` | `--verify-manifests` 报清单漂移 | 9 条漂移（release_tool 三处、release_unpack 两处、install、overlay_install、两份 plugin.json），退出码 1；还原后 0 |
| M2 `.zcode-plugin/plugin.json` 去掉 `commands/resource-monitor.md` | 同上 | 精确命中该 manifest 一条漂移，退出码 1；还原后 0 |
| M3 `commands/resource-monitor.md` frontmatter 加 `disable-noninteractive: true` | `test_command_frontmatter.py` 红 | `FAILED (failures=1)`，报出字段名与放宽提示；还原后 OK |
| M4 删除 `src/overlay/05-resmon-store.js`（分片 31→30） | `build_overlay.py --check` + `test_plugin_package.py` 红 | build 报「overlay.js 与 src/overlay/ 模块源码不一致」；测试 `FAILED (failures=2)`，含 `AssertionError: 30 != 31`；还原后 OK |
| M5 `restart_notice.py` RESTART_HASH_FILES 塞入 `resmon_tool.py` | `--verify-manifests` 报 restart_notice 漂移 | 精确一条漂移，退出码 1；还原后 0 |

## 待验证假设

1. MINOR-4 的 Windows 截尾是按 Node 文档行为推断，未在 Windows 实机复现（本机 macOS 实跑正常，见下）。
2. 快照只反映 2026-11-29 时刻的活动树；活动树在快照后可能已跑过同步或继续改动（`05-resmon-tooltip.js` 一线另有代理在改），MINOR-1 以快照时刻为准。
3. `install.py` 独立链把 `resmon_tool.py` 部署进运行目录后，`plugin_version()` 会如实显示 `unknown(no-manifest)`（独立运行目录无 `.zcode-plugin/plugin.json`）——按 docstring 是「如实标注」，未单独验证独立链实机路径。

## 已核对无问题项

- **登记完整性（8 处 + 关联链）**：`resmon_tool.py` 出现在 `sync_plugin.py FILES`→派生 `STANDALONE_RUNTIME_FILES`/`PLUGIN_RUNTIME_FILES`/`RELEASE_PLUGIN_FILES`/`RELEASE_ZIP_FILES`、`release_tool.py SYNC_FILES/SOURCES/NAMES`、`release_unpack.py PLUGIN_FILES/ALLOWED_FILES`、`install.py RUNTIME_FILES`、`overlay_install.py RUNTIME_FILES`、两份 `plugin.json packageLayout.files`；**有意不进** `COLD_FILES` 与 `RESTART_HASH_FILES`（每次调用新进程，`.zcode/rules/install-release.md` 已写明先例）。`commands/resource-monitor.md` 进 `PLUGIN_ONLY_FILES`→两份 plugin.json。快照内 `python3 sync_plugin.py --check`（手工镜像副本后）与 `--verify-manifests` 均 0 退出。
- **旧版解包器契约**：`release_unpack.py` 对基线的 diff 仅两处清单追加（`resmon_tool.py`、`commands/resource-monitor.md`），未放宽路径/类型校验；`resmon_tool.py` 落顶层 `.py`、命令落 `commands/*.md`，均在旧解包器放行集内；`THIRD_PARTY_NOTICES.md` 顶层 `.md` 不在 `ALLOWED_FILES`（包外，`--verify-manifests` 集合相等校验保证加不进去）。
- **resmon_tool.py Python 3.8**：逐行核对无 `removeprefix/removesuffix`、`dict|dict`、内建泛型下标、`match`、`zoneinfo`、海象；无注解泛型故无需 `from __future__`；`subprocess.run(capture_output/timeout)`、`TextIOWrapper.reconfigure`、`add_subparsers(required=True)` 均 ≤3.7 引入；路径全 `Path`；另有 `test_module_parses_and_avoids_39_plus_syntax`（`tests/test_resmon_tool.py:169`）AST 级守卫。
- **stdout/stderr/退出码实机验证**：`python3 resmon_tool.py status` 真机跑通（8s 采样窗口，stable 运行目录是 V1 采样器，输出 `sample: ok(v1-only,window=8s)` 与「需部署新版」降级说明，无假 0、无假 caps；stdout 纯报表、stderr 空）；`bogus` 子命令退出码 2（argparse），`benchmark` 0；输出路径只出 basename（`runtime_dir: zcode-token-usage-statusbar (present)`）。
- **sysmon 拼接链**：`scripts/build_sysmon.py --check` 0；`src/sysmon/` 6 分片与根/插件副本逐字节一致（`test_plugin_package.py` 新增用例锁定，分片计数 6）；NODE_SCRIPT 期望的 `createSysmonClient/applyConfig({rc:{proto:2,…}})/setSubscribed/capabilities/samples/dispose` 在 `sysmon-client.cjs:1723-2071` 全部存在，`proto!==2 → rc 归 null` 退 V1 的口径与工具降级分支吻合。
- **check_all 对应**：`scripts/check_all.py` 加 `sysmon-client.cjs` 语法项与 `build_sysmon --check`；`tests/test_check_all.py` 计数 4→5、文案 6→7 项同步更新，22 用例 OK。
- **命令 frontmatter**：仅 `description`/`argument-hint`；`test_command_frontmatter.py` glob 全部 `commands/*.md`，新命令在覆盖内；命名满足宿主规则。
- **冷/热语义**：`inject-main.cjs`（resmon-log 通道 + 进程 track）仍是唯一冷文件，未在任何文档中声称可热更；`sysmon-client.cjs` 维持热换登记；resmon_tool 不需热重载语义，规则文件已记先例。
- **文档一致性抽查（对照代码，8 条全部属实）**：①三范围 11 指标＝`RC_METRICS`（sysmon-client.cjs:67）与 resmon `ALL_METRICS`；②六页签＝`05-resmon-tooltip.js:861-862`；③默认皮肤 C、仅观测、补丁默认关＝`05-resmon-registry.js zuRcDefaultCfg`；④默认指标 CPU/内存/存储/网络＝`ZU_RC_METRICS` on:true 前四项；⑤9 常规+4 实验＝`05-perf-patch-registry.js:20-21`；⑥日志 50MB 预算/5MB 轮转/14 天＝`inject-main.cjs:1603,1609`；⑦采集间隔 2s–10min＝`sysmon-client.cjs:16,73-75`；⑧配置存 `zusage3.sysmonCfg` 不写 config.json＝`00-boot-state-i18n.js:91`＋`inject-main.cjs` resmon-log-config 只动内存态；`config.example.json` 无需更新（未新增 config.json 键）。三份 README 资源中心段落中英对应、THIRD_PARTY_NOTICES 链接与上游 MIT 文本齐备且引用的 specs 路径均存在；`docs/user-guide.md#资源与性能中心` 锚点在（:317）；`docs/maintaining.md` 基础命令清单已含 `build_sysmon.py --check`；AGENTS.md §2/§3/§6 计数（31 模块、6 sysmon 分片、10 资源分片、测试映射文件名）与实际目录/文件逐一相符，无 PR 号/提交哈希/用例数等易变事实入规则层；新增文档全角标点规范。
- **测试（看门狗运行，全部 OK）**：`test_resmon_tool.py`(13)、`test_plugin_package.py`(24)、`test_check_all.py`(22)、`test_command_frontmatter.py`(2)、`test_plugin_contract.py`(6)、`test_release_tool.py`(76)、`test_release_unpack.py`(39)、`test_release_zip_deflate.py`(5)、`test_release_integration.py`(10)、`test_plugin_runtime.py`(76)、`test_install_discovery.py`(6)、`test_test_file_layout.py`(1)。无看门狗 2048MB 终止、无 git 依赖假红。
