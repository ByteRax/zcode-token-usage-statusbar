# 09 · 测试基建、真机验收与 A/B 方案（Phase 0 调查）

调查范围：工作树 `feat/resource-performance-center`（含已暂存 v497 sysmon 批次）。所有 file:line 以本工作树为准。本阶段只读，未改任何源码/测试。

## 1. 测试基建范式与新增配方

### 1.1 三层测试范式（现状）

| 层级 | 范式样本 | 关键机制 |
|---|---|---|
| 主进程模块单测 | `tests/sysmon-client.test.cjs:5-6`（`require("../sysmon-client.cjs")` + `mod._internals` 注入纯函数替身） | 采样替身注入（fs/os stub）、`t.mock.timers.enable({apis:["setTimeout"]})`，Node 26 兼容包装见 :255-264；注释明示「真实 Electron 实机走 tests/speed-tooltip-host 的 SYS 链」 |
| 主桥切片 | `tests/inject-sysmon.test.cjs:8-15,22-40` | `getInjectSlice("sysmonBlock")` 切 `inject-main.cjs`；`sysmonSubs/sysmonClient` 等声明在切片区间外，经 sandbox 工厂显式注入替身；`require` 桩可模拟热模块缺文件/补齐 |
| 渲染端 VM 切片 | `tests/overlay-sysmon.test.cjs:11-24` | `getNamedSlice('barOrderHelpers')` 前置拼接依赖段，`vm.runInNewContext(helpers + 'globalThis.api = {...}')` 暴露 api；跨 realm 断言用 `JSON.stringify`（:47 注释「deepEqual 原型不等」） |
| 全源 harness | `tests/helpers/quota-chip-harness.cjs`（155 行）+ `tests/overlay-pill-theme.test.cjs`（真实隔离 Chrome） | 见 1.2/1.3 |
| Electron 夹具 | `tests/speed-tooltip-host/`（README:1-33） | stock Electron + 独立 userData，**读运行目录 overlay.js**（README:16-17、128「改了源码 QA 无变化→先部署再跑」）；`cdp-probe.cjs` 免起 harness 直接读活体 `__zusageGen`/diag/sysmon 链（README:23-27） |
| 真机 CDP | `tests/overlay-git-geometry.test.cjs:11-16,61` | 9229 不在则 skip；`Emulation.setDeviceMetricsOverride` 变宽 + `Runtime.evaluate` 几何直测（:70-75）；`tests/speed-slot-live-probe.py`（tests/README.md:77-86）是只读量宽探针先例 |

公共 helper（`tests/helpers/overlay-extract.cjs`）签名：
- `sliceOverlay(startAnchor, endAnchor, {file, includeEnd})`（:39-47）：按锚点串切片，断言错误信息统一；`sliceInject` = file 固定 `inject-main.cjs`（:49-51）。
- `getNamedSlice(name)` / `getInjectSlice(name)`（:130-140）：维护在 `NAMED_SLICES`（:56-110，新增功能切片在此登记）与 `INJECT_SLICES`（:115-128；v497 已加 `sysmonPruneBlock`/`sysmonDestroyBlock` :126-127）。
- Python 侧 `tests/helpers/py_test_support.py`：`load_module`(:16)、`make_asar`(:24)、`cached_plugin_runtime_bytes`(:57)、`cached_head_bytes`(:69)。**禁止测试文件间 `from test_xxx import ...`**（.zcode/rules/tests.md:24）。

### 1.2 新增测试文件配方

- **Node**：落 `tests/<域>-<功能>.test.cjs`（平铺，`scripts/check_all.py:78-82` 只 glob `tests/*.test.cjs`；子目录如 speed-tooltip-host 天然不被 glob 执行）。优先复用 `overlay-extract.cjs` 切片（tests.md:27）。
- **Python**：`tests/test_*.py`，**恰好一个 `__main__` 守卫且必须是文件最后一条语句**（`tests/test_test_file_layout.py:35-51` 契约，AST 全树找守卫）；新测试必须隔离 `os.environ`（宿主 `ZCODE_ASAR` 会真拉起宿主）且在 git 工作树内跑（tests.md:14）。
- 不在子目录建 AGENTS.md；共享文件改动先跑受影响测试再 `sync_plugin.py`（tests.md:15）。

### 1.3 VM 沙箱常见坑（全部有出处，新增 resmon/perf 测试必读）

1. **假时钟**：`performance.now` fake 时钟不可用于耗时/预算验收（plans/04-implementation-goal.md:46）；断言时间边界必须**先 fakeClock 再跑首帧**，推进量留余量并在同帧断言几何段确执行（tests.md:30）。
2. **`Element` 必须暴露**：沙箱缺 `Element` 时 `el instanceof Element` 抛 ReferenceError 被 `track` 外层 catch 吞掉→假绿；涉及 track 的用例收尾断言 `__zusageDiag.trackErr` 为空（tests.md:28、31）。quota-chip-harness 的 stub Element 参考 `tests/helpers/quota-chip-harness.cjs:11-70`（className setter 同步 classList、querySelector 未注册返回新空元素而非 null、hasAttribute 对 pid/sid 特判）。
3. **跨 realm 断言**：用 `[...arr]`/`{...obj}` 展开、`Map` 在 vm 域内构造、vm 域 `TypeError` 过不了 Node 域 `assert.throws` → 消息正则匹配、结构断言用 `JSON.stringify`（tests.md:31；overlay-sysmon.test.cjs:47）。
4. **IIFE 结尾 `})()` 打补丁**：全源 harness 用 `source.replace(/\}\)\(\);\s*$/, '...注入接缝...})();')` 取 instances/state 接缝（quota-chip-harness.cjs:105）——**改 overlay 尾部格式会静默破坏该正则**。
5. **整行/整串源码补丁不可改写被钉的行**：按源码切片计数断言的测试（`tests/overlay-port-patches.test.cjs` 等，tests.md:27 末句）与 VERSION 锁（`overlay-notes`/`overlay-substat`/`overlay-subagent-row` 精确正则锁 `var VERSION = "vNNN";`，tests.md:56）——改被切片源码必须同步核对全部断言；同一契约串先 `grep -rn "<串>" tests/` 找齐锁定点（tests.md:48）。
6. **全源 harness 必须种子 `tipHoverMs:0`**（quota-chip-harness.cjs:89）：悬停门槛链另有专测，不种子会让直呼 mouseenter 的用例被 100ms 门槛吞掉。
7. 切片桩必须捕获 sandbox 对象；依赖源与预注入状态在切片前拼好；切片区间内不得引用区间外变量（tests.md:27）。同名桩掩盖真实 ReferenceError（tests.md:28）。
8. 定时器卫生：`Promise.race` 兜底 `setTimeout` 必须 `.finally` 清理 + `timer.unref?.()`，否则 node:test 进程挂起数秒（tests.md:29）。
9. Windows 陷阱三件（tests.md:11-13）：子进程读线程 `encoding="utf-8"`；quota 夹具虚拟路径 `path.resolve` 归一；Chrome 夹具不得覆写 `USERPROFILE`。Node 在 Windows 用 `ELECTRON_RUN_AS_NODE=1 "<宿主ZCode.exe>"`（check_all/deploy_hot 已自带）。

## 2. 新分片与构建脚本登记点（file:line）

### 2.1 新增 overlay 分片 `src/overlay/05-resmon-*.js`、`05-perf-*.js`

- **构建零登记**：`scripts/build_overlay.py:50` `PART_RE = ^[0-9]{2}-[A-Za-z0-9_-]+\.js$` 自动收录；:80-85 杂散文件防丢片（不匹配命名的 .js 会直接报错，命名必须合规）。
- **`_CLOSURE_ANCHORS` 对多前缀文件无特殊处理**（:55-60）：只按前缀 `00-`/`06-`/`12-` 检查锚点是否存在于「任一」匹配文件（:104-109 `any(anchor in txt ...)`），05- 前缀无锚点条目；04-（7 文件）、11-（2 文件）已是多文件先例。新 05 分片落在**外层 IIFE 级**（06 才开 `spawnInstance`），与「进程级共享状态」定位一致。
- **字典序落点**：`05-perf-*` < `05-project-open-folder.js`（'e'<'r'）< `05-resmon-*`（'r'<'s'）< `05-status-rotator-runtime.js`，均在 06 之前——与计划一致。
- **必须同步修改**：
  - `tests/test_plugin_package.py:113` `assertEqual(len(parts), 21)` → **改 23**（硬性计数钉）。
  - `AGENTS.md:51`（「21 个模块」表格行）与 `AGENTS.md:88`（分片清单段落）；`.zcode/rules/overlay-ui.md:9`（同清单）。
  - `scripts/build_overlay.py:8` 与 :12-37 分片架构图 docstring 补两行。
  - 油猴链 `tests/test_mobile_userscript_build.py:43,102,128` 只 load build_overlay 并引用 _CLOSURE_ANCHORS，不钉分片数 → 不需改。

### 2.2 sysmon-client.cjs 分片化（`src/sysmon/NN-*.cjs` + `scripts/build_sysmon.py`）

现状：单文件 614 行、`module.exports`(:603) + `_internals`(:607) 已是注入接缝，测试全部经根文件 require——分片化后根产物同名同路径，`inject-main.cjs` 的 `require("./sysmon-client.cjs")` 不变。全部登记点：

1. 新建 `scripts/build_sysmon.py`（照抄 `scripts/build_puller.py:20-53` 骨架：`PART_RE = ^[0-9]{2}-...\.cjs$`(:23)、stray 拒绝(:34-39)、UTF-8 校验(:47-51)）。
2. `sync_plugin.py:164-168` `_maybe_build_bundles` 元组加 `("build_sysmon.py", "sync_build_sysmon")`（现有三条在 :165-167，main 调用在 :188）。
3. `scripts/check_all.py:67-70` `consistency_commands()` 加 build_sysmon --check 条目；`scripts/check_all.py:27-28` `SYNTAX_TARGETS` 现含 model-puller.cjs 不含 sysmon-client.cjs——**建议顺手加 `"sysmon-client.cjs"`**（与 puller 对齐；deploy_hot.py:34-36 的 HOT_FILES 已含 sysmon-client.cjs，部署侧语法检查已覆盖）。
4. 测试钉：
   - `tests/test_plugin_package.py:126-134`（puller 字节一致样例）**新增 sysmon 同款用例**（`assemble_bytes` == 根产物 == 插件副本）；
   - `tests/test_plugin_package.py:377-382` `_maybe_build_bundles` 调用清单 mock 断言 → **加第四条**；
   - 可仿 :384+ 加 build_sysmon 未知参数/杂散文件/漂移行为守卫；
   - `tests/model-puller-enhance.test.cjs:2031` 仅注释提及 build_puller → 不改；
   - `tests/test_mobile_userscript_build.py` 不涉 sysmon → 不改。
5. 分发清单：`sync_plugin.py:40`（FILES）、`:84`（COLD_FILES）已登记 `sysmon-client.cjs`，产物路径不变 → **不动**（src/sysmon/ 只进 git，不进 Release ZIP，与 src/overlay 同例）。
6. 文档提及（grep 实测）：`AGENTS.md:64`（代码地图行，补「src/sysmon 分片 + build_sysmon 拼接」）、`AGENTS.md:115`、`AGENTS.md:235`、`.zcode/rules/install-release.md:29`、`docs/maintaining.md:65`、`docs/design-notes.md:79`、`specs/statusbar-system-status.md:7,82,83`（均以产物文件名为叙述主体，可在分片化 PR 顺带补一句来源结构，非硬阻塞）。

## 3. 真机验收配方（CDP / 夹具 / 第二实例 / deploy_hot）

### 3.1 CDP 9229（本机已验证可用）

- `curl 127.0.0.1:9229/json`：实测当前 5 个 target（1×page `ZCode` file:///…/app.asar/out/renderer/index.html + 4 worker）。注入链由 `inject-main.cjs` 顶层强制补开 9229、仅绑 loopback（tests.md:58）；与开发实例同跑时后启动方静默放弃绑定。
- 用法（配方样本 `tests/overlay-git-geometry.test.cjs:18-28,70-75`）：`/json/list` 挑 `type==='page' && title==='ZCode'` → 连 `webSocketDebuggerUrl` → `Runtime.evaluate`（读 `__zusageGen`/`__zusageDiag`/DOM 实测，活体验收以 DOM 为 ground truth，tests.md:58）；`Page.captureScreenshot` 免 TCC 授权截真窗；`Emulation.setDeviceMetricsOverride` 变宽量档（测后必 `clearDeviceMetricsOverride`，:111）；`Input.dispatchMouseEvent/dispatchKeyEvent` 打**真实输入**——hover 卡只能真实指针复现，合成 DOM 事件驱不动（tests.md:57）。
- 快捷探针：`node tests/speed-tooltip-host/cdp-probe.cjs`（Node≥22 内置 WebSocket 零依赖，README:23-27）。
- **边界**：Runtime.evaluate / Emulation / Input 对用户正在用的窗口都是写操作——本 Phase 只做 `/json` 只读列举；滚动、切换会话、点击类驱动须主代理授权且避开用户活跃会话。
- 隐藏窗测试实例需三开关：`--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`；被遮挡窗口 rAF 无限期暂停是实测机制（tests.md:81 门禁 2、tests.md:58 节流证据）。

### 3.2 speed-tooltip-host Electron 夹具

`cd tests/speed-tooltip-host && npm i electron && ZU_OVERLAY=<运行目录overlay.js> ./node_modules/.bin/electron .`（README:13-17）。要点：ZCode 打包二进制不可当 generic Electron（忽略 app 路径参数自启，README:29-34）；`webContents.sendInputEvent` 真实输入、步前鼠标归中性区（README:104-110）；几何断言优先于截图（README:112-117）；**读运行目录文件，先部署再跑**（README:128）。

### 3.3 第二实例配方（tests.md:55）

```bash
CP=$(mktemp -d)/ZCodeTest.app && cp -R /Applications/ZCode.app "$CP"
codesign --force --deep --sign - "$CP"          # ad-hoc 重签（复制后签名失效，必须重签）
"$CP/Contents/MacOS/ZCode" \                    # 不改 bundle 名/BundleID（签名陷阱）
  ZCODE_DESKTOP_APPLICATION_NAME=ZCodeTest \
  ZCODE_DESKTOP_APPLICATION_HOME_DIR=$(mktemp -d)/home \
  ZCODE_DESKTOP_APPLICATION_USER_DATA_DIR=$(mktemp -d)/udata \
  ZCODE_DESKTOP_APPLICATION_SESSION_DATA_DIR=$(mktemp -d)/sdata
# 另删 <udata>/Singleton* 残锁；不加开关会静默 exit 0
```
用途：给 **inject-main.cjs 冷变更**做不惊扰主客户端的真机验收（新实例自带 9229 会与主实例抢端口——后启动方静默放弃，验收窗口用 `--remote-debugging-port` 换口或先退主实例）。风险：deep 复制约 GB 级、重签后 Gatekeeper 提示需右键打开；新 HOME 内需把插件装一遍（SessionStart 自动安装链可用）才有状态条可验。

### 3.4 deploy_hot.py 契约（scripts/deploy_hot.py:1-37 + specs/dev-loop-speed.md:35-43,50）

- `--dry-run` 只甄别打印计划；`--reason` 必填进备份名。甄别=运行目录字节必须等于某基线（领先/热修→不动，**无强制覆盖**）。
- 写入：`runtime_lock.bounded_mkstemp` 同目录临时文件 → `.js/.cjs` 过 `node --check`（子进程自带 ELECTRON_RUN_AS_NODE）、`.py` 过 ast.parse → 写前再 cmp（并发改写即停）→ 备份 `.pre-<原因>-<时间戳>-<文件名>` → 原子替换、mtime 前进 → 写后回读。失败不留备份和临时文件。
- 取证：`scripts/hot_evidence.cjs` 部署前后读 `window.__zusageGen`，默认等 90s；zusage.py 另看常驻进程更替。取不到证据如实写「已部署、待重注入验证」。
- **冷文件影响**：本次暂存改动含 `inject-main.cjs`（+63 行，冷，sync_plugin.py:80-89 COLD_FILES/RESTART_HASH_FILES 登记）——deploy_hot 会**拒收冷文件**，必须完全退出重启才生效；替代方案=3.3 第二实例验收，不重启用户主客户端。`sysmon-client.cjs`/`overlay.js` 是热文件，部署后等 mtime 轮询热换/重注入；后台节流可无限期延迟重注入，`touch` 热文件强触发并以 `diag-*.json` 的 `FATAL.*` 归零为重注入证据（install-release.md:37）。

## 4. A/B 性能协议落地方案（本机最小可执行）

组别（plans/05:67）：**A**=运行目录现版（原版基线）；**B**=本分支仅观测构建；**C**=B+已验证常规保护；**D**=C+单项实验（每次只开一项，配置开关门控，默认关）。同设备/macOS arm64/同宿主 4.0.0/同 Electron/同会话库；每组 ≥3 次，交替顺序，记录原始样本+P50/P95/max（记录模板 plans/05:77-88）。

| 场景（plans/05:69） | 本机自动驱动方式 | 是否需授权/备注 |
|---|---|---|
| 空闲/短会话 | 只读 evaluate 定时采样 | 可自动 |
| 面板常开（sysmon/设置） | spy `window.__zusagePluginResult` 直推 `__zusagePluginRequests`（tests.md:58 回执按 requestId 截获） | 可自动（renderer 写，避开用户活跃窗） |
| 高频流式 | 由真实会话自然发生时旁路观察 | 不主动制造 |
| 后台恢复/多窗口 | 第二实例（3.3）+ 主实例可见性对比 | 可自动 |
| 快速滚动/切换会话/自动补页/侧栏开合 | `Input.dispatchMouseEvent` 滚轮、host IPC 切会话 | **写操作，需主代理授权**；否则手动/NOT_RUN |
| 连续输入和 IME | dispatchKeyEvent 序列；IME 组合态仅手动 | 授权+手动 |
| 内置浏览器 | 手动开 guest tab 观察（不读内容/URL） | 手动 |
| 千轮长会话 | 需要现成长会话，旁路采样 | 手动 |

测量手段（页内 evaluate 注入，30s 窗）：
- `PerformanceObserver('longtask')` + `'long-animation-frame'`（无支持显未知，plans/05 P03）+ rAF 帧间隔采样 → 帧 P50/P95/max、长任务/LoAF 计数；
- CDP `Performance.getMetrics`：JSHeapUsedSize/Nodes/DOMCounter 起/终对比；30 分钟泄漏=每 5min 采 JSHeapUsedSize 序列，判有界不持续增长（目标 plans/05:69：监控 CPU 增量<0.5pp、UI 更新 P95<4ms、缓存有界数 MB）；
- 监控自身开销：CDP `Profiler.start/stop` 在观测开/关各采一次，对比插件自身函数（resmon/perf 分片符号）的采样占比；
- hidden 窗单独测、不计前台收益；**fake performance.now 不可用于耗时验收**（plans/04:46）——一切预算数字用真实时钟；无头 Chrome 只作结构回归，不作真机性能通过证明（plans/04:46）。

## 5. 基线红归因

### 5.1 `overlay-pill-theme.test.cjs`「horizontal alignment…(v226)」`expected 'flex-start' actual 'flow-start'`

- 断言：`tests/overlay-pill-theme.test.cjs:649`（子测试 :642）在真实隔离 Chrome（:9-16 找本机 Chrome/Chromium，mkdtemp profile）里 `getComputedStyle(.zu-main).justifyContent` 期望 `'flex-start'`。
- 结论：**环境红（Chrome 序列化漂移）**。`.zcode/rules/tests.md:50` 明文在案：「曾实证新版 Chrome 把 `flex-start` 序列化为 `flow-start`，overlay 源码并无该值——overlay-pill-theme 族红先排除序列化漂移再定责」；`specs/speed-chip-stable-slot.md:229,236,259` 三处历史基线均记录同款为「既有环境性失败」。源码写的是 `flex-start`（设置项值），非 v497 引入（该测试文件与 06 样式分片的暂存 diff 均未触及 justify-content）。
- 修法方向（下阶段）：断言收窄为 `indexOf('start') >= 0` 或按 Chrome 版本双期望；不改 overlay 源码。

### 5.2 `overlay-git-geometry.test.cjs`「chip stays inside the leading budget at 320px (280.7 > 39)」

- 断言：`tests/overlay-git-geometry.test.cjs:105`（用例 :61，无 9229 则 skip）——真机 CDP + `Emulation.setDeviceMetricsOverride` 到 1200/900/640 三档后量 `.zu-git` 是否越过前导预算右缘。
- 结论：**倾向环境/抖动红，非本次暂存改动引入；标待验证**。证据：① 该测试量的是**运行目录部署版**（9229 活窗），不是工作树代码，未提交改动不直接进入被测对象；② `specs/speed-chip-stable-slot.md:237` 记录同款用例在 v463 构建上同样失败（「依赖本机窗口状态，当时窗口隐藏」）——隐藏/遮挡窗下 Emulation 变宽不触发重排，几何读到陈旧值；③ 暂存 diff 中 `11-instance-toolbar-chips.js`/`12-instance-mount-and-boot.js`（git diff --cached 实读）只改 sysmon chip 的 frame 取值与设置页可见性，不动 git chip 前导几何；06 样式分片 diff 也未触及 `.zu-git`/leadA。
- 待验证：待目标窗口前台可见、非用户活跃期复跑一次（单跑红全量绿属已知抖动族，tests.md:50「复跑定责勿一次定红」）。

## 6. 测试计划总表（D/P/U → 目标文件与级别）

级别：单=单测(require+stub)；VM=切片；H=全源 harness；E=Electron 夹具(speed-tooltip-host)；真=真机 CDP；跨=Windows/Linux 实机（本机 NOT_RUN，如实标注）。

| ID | 目标测试文件（已有/新增） | 级别 |
|---|---|---|
| D01-D02 | `tests/sysmon-client.test.cjs`（tick 差分/重置已有，:17-36 扩展 PID 复用/睡眠恢复） | 单+真（睡眠/恢复手动） |
| D03-D04 | sysmon-client（mem/statfs stub）；项目卷映射加 `tests/inject-sysmon.test.cjs` | 单+真；跨 |
| D05-D08 | 新增 `src/sysmon/` 分片对应 `tests/sysmon-client.test.cjs` 扩展（fs/execFile 替身：目录扫描、网络差分、I/O、GPU/电池缺席） | 单+真；跨 |
| D09 | sysmon-client（uptime/单调钟）+ `tests/plugin-*.test.cjs` 热换既有 | 单+真 |
| D10 | `tests/inject-sysmon.test.cjs`（旧帧/乱序/NaN 沿用 sandbox 工厂）+ `tests/overlay-sysmon.test.cjs`（旧 renderer 兼容） | VM |
| D11-D12 | `tests/overlay-sysmon.test.cjs`（sysMetricStale/混合组已有，扩展 10 项资源图） | VM+H |
| D13 | `tests/overlay-sysmon.test.cjs`（sysSeverityOf 等号/两拍确认扩展） | VM+真 |
| P01 | 新增 `tests/overlay-perf.test.cjs`（05-perf 分片，mock rAF + 可控钟，真实时间窗口径） | VM+真（hidden 节流） |
| P02-P05 | overlay-perf（提交序号/有界桶/LongTask 归因纯逻辑） | VM |
| P03 | overlay-perf + 真机 `PerformanceObserver` 实条目核对 | VM+真 |
| P04 | 真机 `Input.dispatchMouseEvent` 滚动/输入（写操作需授权；IME 手动） | 真 |
| P06 | 新增全源 harness（仿 quota-chip-harness，patch Promise/行数计数） | H+真 |
| P07-P09 | overlay-perf / overlay-lifecycle 扩展（420/700ms、focus 分歧、T1 包装） | VM |
| P10-P11 | overlay-perf（9 保护逐项开合）+ 08 分片订阅切片 | VM+H |
| P12 | H（大历史补拉，安全路径拦截） | H+真 |
| P13 | `tests/overlay-settings.test.cjs` 扩展（实验开关/退出/冲突） | VM+H |
| P14 | `tests/inject-*.test.cjs` 热换重放先例（inject-sysmon:8-15）同款 | VM+真 |
| P15-P16 | `tests/test_plugin_*.py` 安装共存 + overlay-settings（预算保留） | 单+VM |
| P17 | `tests/overlay-lifecycle.test.cjs` + dispose 四处登记门禁（tests.md:87-88，AntiReworkContractTests） | 单(静态)+VM |
| U01-U06 | 新增 `tests/overlay-resmon-visual.test.cjs`（真浏览器，仿 overlay-pill-theme 隔离 Chrome）+ `tests/speed-tooltip-host` 加 SYS 链场景 | H+E+真；跨 |
| U07 | 挂载/热更/卸载：overlay-lifecycle + `tests/plugin-restart-boot.test.cjs` | VM+真 |
| U08-U09 | SVG/键盘（H 断言）+ 报告导出/A/B 记录（真机手动） | H+真 |

## 7. 待验证

1. §5.2 复跑（窗口前台+空闲）才能最终排除 v497 与 git-geometry 红的关联。
2. 第二实例的官方开关名单按 tests.md:55 抄录，未在本机逐个实测（本阶段只读约束）；`ZCODE_DESKTOP_APPLICATION_*` 各键名的精确拼写需实施时以 `renderer_live_check.cjs`/引擎源码核对。
3. `--disable-background-timer-throttling` 三开关只对**自起测试实例**有效；用户主实例不可加（不能改用户启动参数），主实例后台节流只能靠 touch 重触发规避。
4. build_sysmon 落地时 `RESTART_HASH_FILES`/`plugin-updater.cjs` cold 判定是否需同步——结论是产物名不变故不需，实施时以 `tests/plugin-updater.test.cjs` legacy cold list 用例回归确认。
5. 本机 Chrome 版本号未读取（只读约束内未执行浏览器进程探测）；flow-start 漂移的具体 Chrome 起始版本待查。
