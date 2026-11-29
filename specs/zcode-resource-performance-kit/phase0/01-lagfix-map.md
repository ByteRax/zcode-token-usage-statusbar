# 01 · 上游 lagfix 功能映射 / 许可 / 冲突台账

Phase 0 调查 · 基线 2026-11-28 · 上游只读检出 `~/Workspace/AI/Python/_ref/zcode-lagfix`（下称 `obs`=`plugins/zcode-lagfix/lagfix-observe.js`，`main`=`lagfix-main.cjs`，`pi`=`patch_install.py`，`rep`=`lagfix_report.py`）。全程未运行上游任何脚本。

## 1. 版本核对

- 本地 HEAD = `520b224f746583808b5f183ef4b6c990cbea024a`（`git rev-parse HEAD`），log 前 5 条：`520b224` Merge PR #2 feat/v0.4.5-browser-pane-attribution、`244b7b5` docs v0.4.5、`8da7e63` test、`0d50729` feat 浏览器面板与回前台归因、`23c9148` docs 拍板页。【已确认】
- `git fetch origin` 后 `origin/main` = `520b224…`，`git log HEAD..origin/main` 为空 → **origin/main 无比 520b224 更新的提交**；工作树干净（`## main...origin/main` 无 ahead/behind）。【已确认】
- 版本号三方一致：`plugin.json` `"version": "0.4.5"`；README.md:13 badge `version-0.4.5`；marketplace.json `0.4.5`。与 plans/06 记录的参考 SHA 相同。

## 2. 功能与配置键全景表

键清单以源码为准：`DEFAULTS`（obs:246-284）、类型校验 `mergeStored`（obs:300-341）、数值钳制 `clampNum`（obs:286-291）。对 `settings\.[a-zA-Z0-9_]+` 全量 grep（obs+main）共得 32 个键名，全部落在 `DEFAULTS` 内——**未发现文档未列的运行时开关**；`settings.json`（main:545-546）是主进程只读镜像文件名而非设置键。存储：渲染端 localStorage `"lagfix.settings.v1"`（obs:241），跨窗口经 `storage` 事件同步（obs:5712）。

| 键 | 上游默认（范围） | 实现位置 | 目标映射（plans/03 §5） | 一句话说明 |
|---|---|---|---|---|
| observe | true（bool） | obs:246；总门 obs:2816/2861 | 迁移：只读性能观测总开关 | 关闭即停采，角标仍显示"已停" |
| throttleOn | true（bool） | obs:283；包装 makeThrottledSubscribe obs:4984-5104 | 迁移改造：与目标规则 12 合成统一下限 | 仅包装一参 `subscribe(listener)`，trailing 必达；带 selector 直通（obs:5000） |
| throttleMs | 120（30–1000） | obs:284；钳制 obs:338 | 同上，作基础窗口参考值 | 按 store 实例计时非按订阅（README:187） |
| adaptiveOn | true（bool） | obs:249；生效 obs:4957-4961 | 迁移：常规保护 | 帧 P95≥80/150ms 时下限 200/300ms，面板值优先 |
| switchGuardOn | true（bool） | obs:250；obs:4962（10s 窗、250ms 下限） | 迁移：常规保护 | 切会话冷静期，避让首屏水合 |
| hiddenSkipOn | true（bool） | obs:251；obs:5044（`document.hidden`） | 迁移但并入统一下限（目标 18d 明示不加 visibility 门控） | 后台最多 1s 一通知，回前台立即补发 |
| bigSessionOn | true（bool） | obs:252；obs:5133/5163 | 迁移：默认仅观测，接管需验收 | ≥800 行且未全载时拦 `loadAllOlder`，返回 `not-enough-queries`；分享 15s 放行（README:211） |
| scrollDiagOn | true（bool） | obs:254 | 迁移：观测 | 滚动后 200ms 帧 P95/max、事件数、loadOlder 明细 |
| sessionDiagOn | true（bool） | obs:255 | 迁移：观测 | 多会话按 sid 分桶（≤5），visible/提交/DOM/turn |
| inputLagOn | true（bool） | obs:256 | 迁移：观测 | keydown→下一 rAF P95/max/n，不读按键 |
| maskOffOnScroll | true（bool） | obs:257；属性 obs:1650-1675；CSS obs:3181 | 迁移：保护 | 滚动期给 documentElement 挂 `data-lagfix-scroll="1"` 关消息层 mask，停滚 180ms 恢复 |
| paneDiagOn | true（bool） | obs:259 | 迁移：观测（含 v0.4.5 browser 归因） | 侧栏开合+回前台归因；v0.4.5 增 `focus`/`webview` 两字段（docs/releases/v0.4.5.md） |
| paneSwitchGuardOn | true（bool） | obs:260；属性 obs:940-957；CSS obs:3185 | 迁移：保护 | 开合 420ms 停 `[data-panel]` 过渡/mask/角标定位 |
| paneHoldOn | true（bool） | obs:261；属性 obs:928-930；CSS obs:3189 | 迁移：保护 | 面板常开期 mask 关、通知≥300ms、角标≤1 次/1.8s |
| refocusGuardOn | true（bool） | obs:262 | 迁移：保护 | 回前台 120ms 合并积压通知、700ms 内下限 400ms |
| lafDiagOn | true（bool） | obs:264 | 迁移：观测 | LoAF≥100ms 记脚本 basename、强制布局、前 5 脚本（obs:3198 附近 CSS） |
| lafCtxOn | true（bool） | obs:268 | 迁移：观测 | 长帧距 notify/flush/scroll/commit 时差分类 + paneOpen/panelQuiet |
| loadOlderPaceOn | false（实验） | obs:265；包装安装条件 obs:2005/5396 | 迁移为实验，默认关 | >3000 行上翻补页≥600ms 间隔；v0.4.3 改按最近滚动时间窗判定、首调/挂载 5s 豁免 |
| turnContentVisOn | false（实验） | obs:266；属性 obs:891-893；CSS obs:3198 | 迁移为实验，默认关 | 屏外 turn 行块 content-visibility 减负，高度占位 |
| panelQuietOn | false（实验） | obs:269 | 迁移为实验，默认关 | 面板期通知下限 300→400ms、角标 1.8s→3s |
| switchDiagOn | true（bool） | obs:274 | 迁移：观测 | 切换后 2s 最重帧、30s 补页/长帧累计、两侧 DOM/turn 差，留 10 条 |
| switchBackfillPageOn | false（实验） | obs:276；obs:2027/2090/5378-5382 | 迁移为实验，默认关 | 切换后 30s 内无参补页 60→120 行，>3000 行/显式传参直通 |
| timerDiagOn | false（实验 T1） | obs:272；包装 obs:755-756（`setTimeout/Interval` 替换）、恢复 obs:763-767 与 655-677 | 迁移为实验，默认关 | 同步回调≥50ms 记耗时/原间隔/回调名/basename:line:col，≤10 条；不改时机 |
| autoUpdateCheckOn | false（bool） | obs:278；`UPDATE_KEY="lagfix.update.v1"` obs:244，24h 去重 obs:245 | 不迁移：复用目标更新器 | 只查 `api.github.com/.../releases`，不下载不安装 |
| logMaxMB | 50（5–1000） | obs:279；钳制 obs:334 | 迁移：日志预算 | 观测日志总预算 MB，超限删最旧（main:516 读取） |
| warnMs / badMs | 50（1–5000）/ 100（2–10000） | obs:280-281；钳制 obs:335-336 | 迁移：阈值 | 帧 P95 黄/红阈值；`badMs<=warnMs` 时强制 `warnMs+1`（obs:351） |
| collectSec | 5（1–120） | obs:282；钳制 obs:337 | 迁移：采集周期 | 主进程采集泵间隔；面板 UI 档位仅 1/3/5/10/30（README:156），存储钳制放宽到 120——UI 子集，非冲突 |
| badgeText / badgeMode | true / "simple"（simple\|detail） | obs:247-248；mergeStored obs:302-303 | 不迁移独立角标；语义并入新 UI | 旧固定角标（`OVERLAY_ID="lagfix-overlay-badge"` obs:232）不移植（plans/03 头部） |
| **已退役键** | — | `badgeVisible`：mergeStored 注释 obs:304-305「A8 起 badgeVisible 不再读取」；`loadOlderPageLimitOn`：obs:270「v0.3.6 O8 补页批量已在 v0.4.3 退役：loadOlderPageLimitOn 键不再读取」、obs:327 | 退役，不恢复（plans/03 §3/§5） | 旧值读取时静默忽略、不报错不迁移 |

文档与代码不一致处：①plans/03 §5 把 `badgeVisible`、`loadOlderPageLimitOn` 列「已退役」——与代码一致；②任务简报所列键在代码中全部存在，无多无少；③`lagfix.update.v1` 是独立 localStorage 键，**不属于** settings.v1 schema。

## 3. lagfix.settings.v1 精确 JSON schema

存储位置【已确认】：渲染端 `window.localStorage["lagfix.settings.v1"]`（obs:241 定义、:346 读、:357 写、:5626/5712 跨窗口 storage 同步）；主进程侧只读镜像 `~/.zcode/zcode-lagfix/settings.json`（main:545-546 `writeSettingsAtomic`，供排查）。JSON 形状（26 键，类型/默认/范围）：

```json
{ "observe": true, "badgeText": true, "badgeMode": "simple",
  "adaptiveOn": true, "switchGuardOn": true, "hiddenSkipOn": true, "bigSessionOn": true,
  "scrollDiagOn": true, "sessionDiagOn": true, "inputLagOn": true, "maskOffOnScroll": true,
  "paneDiagOn": true, "paneSwitchGuardOn": true, "paneHoldOn": true, "refocusGuardOn": true,
  "lafDiagOn": true, "loadOlderPaceOn": false, "turnContentVisOn": false,
  "lafCtxOn": true, "panelQuietOn": false, "timerDiagOn": false,
  "switchDiagOn": true, "switchBackfillPageOn": false, "autoUpdateCheckOn": false,
  "logMaxMB": 50, "warnMs": 50, "badMs": 100, "collectSec": 5,
  "throttleOn": true, "throttleMs": 120 }
```

- 布尔键 23 个：非布尔一律忽略（保持默认）；`badgeMode` 仅接受 `"simple"|"detail"`（obs:303）。
- 数值键 4 个：parseInt 后钳制 `logMaxMB[5,1000]`、`warnMs[1,5000]`、`badMs[2,10000]`、`collectSec[1,120]`、`throttleMs[30,1000]`（obs:334-338），非数回落默认。
- 读入后修正式：`if (s.badMs <= s.warnMs) s.badMs = s.warnMs + 1`（obs:351）。
- 合并语义：逐键严格类型校验，未知键/退役键（`badgeVisible`、`loadOlderPageLimitOn`）直接丢弃——目标迁移读取可复用同一判据（plans/03 §5「严格验证布尔/枚举/范围，不导入无关字段」）。

## 4. 「外部 lagfix 存在」联合检测信号

| 信号 | 位置与原文 |
|---|---|
| 渲染端幂等全局 | obs:178-179 `if (window.__lagfixObs) return; window.__lagfixObs = true;`；主进程探活 main:136 `executeJavaScript("!!window.__lagfixObs")` |
| 控制台全局 | `window.__lagfixOff`（obs:5449）、`__lagfixSettings`（obs:5552）、`__lagfixCollect`（obs:5957）、`__lagfixDiag`（obs:6154）、`__lagfixTest`（obs:6203） |
| 注入 prelude 全局 | main:109 `window.__lagfixDataDir=…`；main:225 `window.__lagfixLogStats=…`；main:618 `window.__lagfixUpdate=…`；主进程 `globalThis.__lagfixMainLoaded`（main:24-25） |
| asar 注入行特征 | pi:84-85 正则 `\n;import\("file://[^"]*/lagfix-main\.cjs"\)\.then\(\(\)=>null,\(e\)=>console\.error\("\[lagfix\] load failed",e\)\);`；pi:87 `LAGFIX_MARK = b"lagfix-main.cjs"` |
| 运行目录 | pi:63 `DATA_DIR = ~/.zcode/zcode-lagfix`；RUNTIME_FILES 五件套 lagfix-main.cjs/lagfix-observe.js/install_monitor.py/lagfix_report.py/patch_install.py（pi:77-78）；存在性判据 pi:215 `(runtime/"lagfix-main.cjs").is_file()` |
| 豁免/标记文件 | pi:65 `OPTOUT_MARKER = DATA_DIR/".lagfix-optout"`（卸载写入 pi:712） |
| 锁与临时文件 | pi:67-69 `app.asar.lagfix.lock` / `app.asar.lagfix.monitor.lock` / `app.asar.lagfix.tmp`；stage `.lagfix-stage-<pid>.tmp`（pi:608）、写探针 `.lagfix-write-test-<pid>`（pi:500）、语法自检 `.lagfix-entry-check.*.mjs`（pi:469） |
| 宿主插件登记 | `~/.zcode/cli/plugins/installed_plugins.json` 中 `id` 前缀 `zcode-lagfix@`（commands/lagfix.md 内置查询片段）；市场名 `lagfix-marketplace`（marketplace.json:2） |
| 日志文件 | main:274-275 白名单正则：`observe-YYYYMMDD.jsonl(.N)` 与 `main|inject|monitor|install|hook-error|elevated-finalize.log(.N)` |
| DOM 痕迹 | 角标 `data-lagfix-overlay`（obs:3224）、统计卡 `data-lagfix-stats`（obs:3583）、面板 `data-lagfix-panel`（obs:3865）；documentElement 属性 `data-lagfix-scroll/-pane-switch/-pane-open/-cv`（obs:1650/949/929/891） |
| 进程特征 | 值守收尾进程（install_monitor.py，每 2s 尝试 `os.replace`，pi 头注释）；Windows 查询须排除自身（tests/kill_own_monitor.py：`/FI '*lagfix*monitor*'` 会匹配到查询进程自身命令行） |

联合检测建议（plans/03 §4）：登记 + asar 注入行 + `__lagfixObs` 探活 + 运行目录 `lagfix-main.cjs` + optout/pending 文件，任一未知状态 fail-closed。

## 5. 冲突台账（上游能力 vs 目标既有治理）

目标锚点：规则 12 通知预算 `turn-stats.js:317-319`（`BUDGET_MIN_COST_MS=8 / BUDGET_GAP_RATIO=9 / BUDGET_MAX_GAP_MS=1000`，:350-351 生效）；规则 18a 回源退避 `src/overlay/08-instance-bridge-and-subrate.js:400,417`；规则 18b heavy/coordinator 降频（perf-lag-reduction.md §18b，16ms 预算、封顶 1.8s；源码常量名未见 `TICK_BUDGET_MS`，待核）；规则 19 track 空闲门 `src/overlay/12-instance-mount-and-boot.js:67,989`（`TRACK_IDLE_MS=100`）。

| # | 上游能力 | 与目标既有实现的关系 | 「不得重复治理」结论 |
|---|---|---|---|
| 1 | throttle 固定 120ms 通知合并（obs:4984-5104） | 目标规则 12 已按**实测成本**自适应合并（≥8ms 才介入，≤1s 上界、≤10% 占空比）；规则 5 要求廉价会话保持同步 | **不能把固定 120ms 叠在成本预算之上**。合成统一下限：`有效间隔 = max(成本预算间隔, 场景下限)`，只保留一个尾部定时器；上游默认 `throttleOn=true` 迁移后**不得默认开**（会破坏规则 5 廉价同步契约） |
| 2 | adaptiveOn 帧 P95→200/300ms 下限 | 与 18b 同属「实测变差才降频」哲学，但对象不同（store 通知 vs 600ms 对账 tick） | 二者作用于不同定时器拓扑可并存；对**同一通知路径**不得同时挂两套下限——adaptiveOn 只作为统一下限的输入之一，恢复迟滞沿用上游（帧恢复回落） |
| 3 | hiddenSkipOn 后台 1s | 规则 18d 明示「`document.visibilityState` 门控不加」（Chromium 已把隐藏窗口定时器降至 ≈1Hz） | 不作为独立治理项迁移；仅当统一通知合并存在时作为该路径的后台下限输入 |
| 4 | switchGuardOn 10s/250ms、refocusGuardOn 700ms/400ms、paneHoldOn 300ms | 目标无对应；与规则 10「pane 切会话即时重绑」、规则 19 track 门并存 | 可迁移；下限只作用于通知路径，**不得延迟身份/sid 重绑与规则 1 的 tooltip 跟手**；同层取 max 单定时器 |
| 5 | bigSessionOn 拦 loadAllOlder | 目标无对应，但触碰宿主 `not-enough-queries` 终态/重试契约与分享 15s 放行（README:211） | 迁移为显式选择项，默认关；启用前必须真机验证宿主契约，不与观测共用判定之外的任何包装 |
| 6 | maskOffOnScroll / turnContentVisOn / paneSwitchGuardOn | 纯宿主渲染层，与目标统计链无交集 | 可迁移；依赖宿主内联 `mask-image` 非 `!important`（README:234），选择器失配须单列 `mismatch`（README:235） |
| 7 | loadOlderPaceOn / switchBackfillPageOn | 目标无对应；两者与观测**共享唯一 loadOlder 包装**（obs:2005 安装条件、obs:5372-5382 装卸） | 融合时保留单一包装所有权与代际门（obs:2039/2107 只还 `current===ownedWrapper`）；降频先判、补页后定页大小（plans/03 §3） |
| 8 | timerDiagOn T1 定时器包装 | T1 的立项动机就是目标 zusage 1.5.17 的 100ms 深拷贝，1.5.18 已修（docs/releases/v0.4.0.md 背景 1）；目标自有慢任务应直接插桩（plans/03 §1） | T1 保持默认关；开启时**排除目标自身任务**避免自我归因；还原路径三条全测（obs:763-767） |
| 9 | 观测（帧/LoAF/longtask/滚动/输入/切换/浏览器） | 目标 sysmon 是进程级采样，渲染帧级观测无重复 | 互补，整体迁移为只读；帧值仅窗口归因，不与 sysmon CPU 互推（plans/03 §1 尾注） |
| 10 | 日志预算/清理加固 | 目标只有 `diag-*.json`（有界、非增长型），无滚动日志链 | 迁移白名单清理设计；**绝不把目标 diag 文件纳入清理面** |
| 11 | 更新红点/autoUpdateCheckOn | 目标有完整更新器与红点链（plugin-updater.cjs） | 不迁移，`autoUpdateCheckOn` 不导入为自动联网 |
| 12 | asar 注入/锁/值守收尾 | 双方都改 app.asar；上游已做共存协议：注入行正则互不误伤（tests/line_regex.py，11 项）、锁/TMP/sidecar 全错开（README:465）、peer 礼让 120s 上限（tests/peer_gate.py） | 目标安装链必须保持「不匹配 `[lagfix]` 行、不动 `.lagfix-*` 文件、遇外部 pending 不覆盖」；上游也不碰 zusage 注入（pi 头注 9「与 zusage 插件互不匹配」） |

## 6. 许可证与 THIRD_PARTY_NOTICES 草案

上游 LICENSE（21 行，MIT）版权行原文：`Copyright (c) 2026 ck-ys`；标准 MIT 全文（"Permission is hereby granted…" 至 "…DEALINGS IN THE SOFTWARE."，与常见 MIT 模板逐字一致）。目标 LICENSE（worktree）版权行：`Copyright (c) 2026 xhwx`，同为 MIT。

THIRD_PARTY_NOTICES.md 草案（新增文件，放目标仓库根或 specs 同级，按仓库发布惯例定）：

```markdown
## Third-party notices

### ck-ys/zcode-lagfix (upstream reference, MIT)
Copyright (c) 2026 ck-ys

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

（本插件部分观测/保护设计参考并迁移自上述项目；迁移清单见
specs/zcode-resource-performance-kit/phase0/01-lagfix-map.md。）

### zcode-token-usage-statusbar
Copyright (c) 2026 xhwx —— 原 MIT 许可文本保持不变。
```

README 致谢一句话草案：「性能观测与部分宿主保护策略参考了 ck-ys/zcode-lagfix（MIT, © 2026 ck-ys）的设计，特此致谢；实现为本项目独立代码。」

## 7. 测试与工具盘点（只读清单）

- `tests/observe_smoke.mjs`（3852 行/634 项）：渲染端 observer VM 冒烟——可见性/角标/节流/滚动/输入/多会话/loadOlder/侧栏回前台/浏览器焦点与选中 guest/卡顿归因/长帧上下文/翻页降频/渲染减负/面板期合并/切换回填/定时器归因/更新红点/还原边界/日志/一键还原。
- `tests/report_session_diag.py`（1150/165）：报告各段——会话桶/补页明细/侧栏回前台/浏览器归因/卡顿归因/翻页降频/自适应补页/定时器/来源分类/暂停回退/关闭边界/坏行。
- `tests/log_budget.mjs`（437/33）：假 fs 驱动真实 main 的预算删除/活动文件保留/14 天/白名单/权限失败去重。
- `tests/peer_gate.py`（69/5）：多插件收尾礼让——新鲜的让、陈旧僵尸不让。
- `tests/probe_latency.py`（103）：WM_NULL 探针方法有效性（空闲 ~0.03ms vs 占死 1024ms）。
- `tests/line_regex.py`（72/11）：lagfix 与 zusage 注入行正则互不误伤。
- `tests/smoke_asar.py`（276/46）：合成 asar 全流程 install→pending→finalize（匹配/失配/损坏/optout）→remove。
- `tests/install_remove.py`（140/11）：install.py 卸载异常边界。
- `tests/update_check.mjs`（313/25）：更新检查白名单/重定向/draft 过滤/版本比较/体积上限/注入/去重，不联网。
- `tests/kill_own_monitor.py`（37）：Windows 进程查询排除自身的坑位回归；`tests/probe_monitors.py`（24）：探针监听枚举。
- `tools/lagfix-probe.py`（287）：零安装 Windows 响应探针（仅 Windows，README:424）；`tools/finalize_all_admin.py`（173）：管理员收尾同机所有排队 asar 补丁（zusage+lagfix）；`tools/响应探针.cmd`/`退出并安装补丁.cmd`：Windows 启动器。
- `lagfix_report.py`（1516）状态分类【已确认】：整体三态「未注入 / 已注入但 observer 无响应 / 有数据」（rep:15、147，探活即 main:136）；段级状态「暂停/自禁用/查询异常」（rep:589、708、950、1055、1182、1273——null 样本向前回退并明示「历史有效样本，不代表当前瞬间」）、「已退役」（rep:990，loadOlderPageLimitOn 历史计数标注）。**任务简报中的「不兼容」一词在 rep 源码中不存在**；语义最近的是 `pane.detected=false`（宿主改版候选，README:349）与 v0.4.2 的「归因包装已失效/计数不可用」（plugin.json 描述）。报告结构按段输出：真实帧间隔（30s 窗/历史最长分开，v0.4.2）、提交/长任务、滚动/输入/多会话/补页/侧栏/回前台/浏览器/切换/卡顿来源/定时器/修复开关与大历史拦截计数（rep:1432-1459）。

## 8. 风险台账（前 10）

1. **宿主 4.x 选择器失配**：上游硬依赖 `.chat-composer-input-surface`、`[data-v4-back-to-bottom-anchor="composer-dock"]`、`[data-workspace-side-frame="true"]`/`[data-panel]`、`[data-session-id]`+`data-projection-seq`（README:467）。缓解：运行时探测 + `detected=false` 单列 + 报告门禁，迁移前在目标宿主版本逐一复验，不复用上游「已验证」结论。
2. **双重 subscribe 包装**：目标规则 12 已包装桥订阅，上游再包一层即双重治理。缓解：统一下限单定时器 + generation/所有权守卫（照抄 obs:5103-5104 只还自己那层），plans/03 §4 Patch Registry。
3. **统计语义回退**：trailing 节流会改变实时 t/s 观察节奏（规则 12 已知后果 ⑯/⑰），再叠 120ms 会二次恶化。缓解：以目标回归用例为门，未过门不启用宿主包装。
4. **bigSession 拦截破坏宿主契约**：`not-enough-queries` 语义/分享目录 15s 放行未经目标宿主验证。缓解：默认关、真机验证后才可进常规项，分享/导出/搜索放行路径逐条测。
5. **日志脱敏**：上游只留 basename+行号（README:379），迁移实现一旦放宽即泄路径/内容。缓解：白名单字段 + 导出前审查预览（plans/03 §6），密钥/正文/URL 恒不落盘。
6. **许可证与出处**：MIT 宽松但须保留上游 copyright + 完整 MIT 文本与来源表。缓解：按 §6 草案落 THIRD_PARTY_NOTICES.md，源码来源表入 plans/06。
7. **平台未验证**：上游 Linux 未验证（README:468）、探针仅 Windows（README:424）。缓解：按平台能力降级为「不可用」，不返回假数据（目标 AGENTS §4 纪律）。
8. **asar 并发/共存**：双方各有 pending/锁/收尾链。缓解：保留错峰礼让（peer_gate 语义），外部 pending 存在时不覆盖、按 fingerprint 重打、失败保留原状（plans/03 §4）。
9. **T1 全局定时器包装**：替换 `setTimeout/setInterval` 波及宿主与其它插件。缓解：默认关、身份失配标「计数不可用」（v0.4.2）、三条还原路径（关/自禁用/`__lagfixOff`）全测。
10. **localStorage 迁移反馈回路**：目标若写 `lagfix.settings.v1` 会被上游 `storage` 事件（obs:5712）反向消费，造成跨插件互相改设置。缓解：目标对该键**只读导入、永不写入**，导入后写入自己的命名空间。

## 9. 待验证假设

- 上游 store 发现算法（`looksLikeStore` obs:4866、`searchStore` obs:4880、`findStoreFrom` obs:4897，找不到 3s×20 次重试 README:188）是否仍匹配目标宿主当前版本的 store 形状——未在真实 4.x 上验证。
- 规则 18b 的预算常量在目标源码中的实际命名（`TICK_BUDGET_MS` 未被 grep 命中，可能内联 16ms 或在其它分片）——融合统一窗口前需定位。
- 报告「不兼容」分类：按 §7 的证据链假设为 detected=false/归因失效口径，非上游原文。
- `install.py` 写 `enabledPlugins`/市场登记的格式是否与目标宿主当前版本兼容——未验证（目标不迁移安装器，仅影响联合检测的登记信号可靠性）。
- docs/specs 17 篇仅核对标题与 v0.4.x 发布说明正文；v0.3.x 发布说明未逐字通读（其内容已由 README 时间线与 plugin.json 描述覆盖）。
- 用户机器上是否实际装有外部 lagfix——只能运行时按 §4 信号检测，仓库侧无法确认。
