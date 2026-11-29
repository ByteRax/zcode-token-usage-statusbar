# Review 04：inject-main.cjs 冷文件接线（V2 多窗并集 / resmon-* 动作 / 计量钩子）

审查者：独立 review 代理 · 快照基线 = 活动树同提交（`05-resmon-tooltip.js` 除外，不涉本域）。
方法：只读 diff 对照主工作树 v497 → 快照局部精读 → 规格核对（§4.2/§7/§10/§11、ledger §4/§5/§7）→ 看门狗跑测 → 6 个变异。

## 结论

**无 BLOCKER。** 1 个 MAJOR（测试时区缺陷使「活动日志文件永不删」这一安全不变量用例在本机时区每天约 16 小时假红）+ 1 个 MAJOR（分支收口门 `sync_plugin.py --check` 报插件副本过期，含本域 inject-main.cjs / plugin-release.cjs）。主进程实现本身：V1 兼容、并集收缩、按窗协商、写动作白名单、异常隔离均核对通过，未发现会使既有行为回归或数据失真的实现缺陷。

## BLOCKER

无。

## MAJOR

### M-1 诊断日志测试按 UTC 算日期，生产按本地日期——安全不变量用例长期假红

- 位置：`tests/inject-resmon.test.cjs:334-335`、`:344-345`、`:390-405`（用例 37「sanitizes lines」、38「rotates at 5MB」、42「活动文件永不删」）；生产侧 `inject-main.cjs:1627-1631` `resmonDayString` 用本地时区 `getFullYear/getMonth/getDate` 生成文件名。
- 原文（测试）：`const content = fs.readFileSync("/rt/resmon-log/resmon-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + ".jsonl", "utf8")` —— `toISOString()` 是 UTC 日期。
- 为什么是问题：本机为 UTC+8，UTC 日期（11-28）与本地日期（11-29）在每天 00:00–08:00（CST）不一致的 16 小时里方向相反，三个用例写读错文件：实测完整跑 `70 pass / 3 fail`（ENOENT×2 + 「活动文件永不删 false !== true」），`TZ=UTC` 复跑 `33 pass / 0 fail`。失败用例恰是删除安全（宁可超额删、活动文件守卫）的回归网；按 AGENTS.md「长期红的测试等于没有测试」，未来对 `resmonLogSweep` 的真实回归会淹没在这批已知红里。
- 建议：测试内用与生产同口径的本地日期函数（或在沙箱注入可替换的 day 函数）；至少把 `TZ` 依赖写进用例注释并让 CI 固定时区。

### M-2 收口门未过：`sync_plugin.py --check` 报插件副本过期（含本域两个文件）

- 证据（快照内实跑）：`插件副本过期: inject-main.cjs, plugin-release.cjs, quota-client.cjs, model-puller.cjs, sysmon-client.cjs, release_unpack.py, turn-stats.js, overlay.js, resmon_tool.py （运行 python3 sync_plugin.py 更新）`。
- 为什么是问题：插件副本的 `inject-main.cjs` 还是旧版——从插件 ZIP/市场副本安装的用户拿不到 resmon 接线；AGENTS.md §3 把 `--check` 定为交付硬门。跨域多文件同时过期，判断为分支合并前的整体收口步骤未跑（大概率已知），但必须记录在案，收口前不得视为完成。
- 建议：合并前在活动树跑 `python3 sync_plugin.py && python3 sync_plugin.py --check` 清零。

## MINOR

### m-1 计量钩子未包 try/catch，异常隔离依赖 rcRelay 实现恒不抛

- 位置：`src/quota/05-scheduler-and-exports.cjs:57-63/77/85`、`src/puller/00-constants-and-catalog.cjs:457-467`、`plugin-release.cjs:195-200`。
- 现状：`resmonTx/resmonRx` 仅做 `typeof === "function"` 守卫后直接调用；对照 `inject-main.cjs:643/647` 的 track/untrack 有 `try{}catch{}`。当前 `relay.tx/rx`（`sysmon-client.cjs:91-93`）是纯累加，不可能抛；风险仅在将来有代码把别的对象挂上 `globalThis.__zusageResmon` 时，额度/拉取/更新器请求会被波及。建议补一层 try 或在 rcRelay 注释钉死「tx/rx 永不抛」的契约。

### m-2 resmon-reports 目录无预算、无保留清理、无频控

- 位置：`inject-main.cjs:1723-1739` `resmonReportSave`。日志有 5MB 轮转 + 预算/保留 sweep，报告没有：每次 ≤256KB、文件名秒级时间戳，受信页面高频调用可无界累积磁盘。与 ledger §4 六条纪律只约束日志有关，属已知留白；建议给报告目录一个简单的数量/总大小上限或在文档标注「用户手动清理」。

### m-3 resmon-probe 无主进程频控（win32 未实机）

- 位置：`inject-main.cjs:1812-1836`。每次调用起一个 PowerShell（预算 ≤12×2000+20000=44s），受信页面刷调用会堆进程。渲染端 UI 有防抖，属纵深缺失；win32 形态任务简报已声明未实机，`error.message` 已截 80 字符、参数全数字无注入面。

### m-4 日志脱敏兜底正则不覆盖全部绝对路径形态

- 位置：`inject-main.cjs:1607`。只拦 `http(s)://`、`/Users/`、`/home/`、`C:\Users\`、token/Bearer/api_key/secret；`/Applications/...`、`/etc/...`、`D:\...` 等可穿过。渲染端净化是主控（ledger §5），此处只是兜底，且「整行丢弃」方向安全；记录为已知边界。

### m-5 杂项

- `resmonLagfixRegistryHit`（:1742）读 `installed_plugins.json` 无大小上限（遍历有 512 节点/深度 4 界）；文件为宿主管理，实际很小。
- `resmonLogTarget`（:1633）目标位被符号链接/目录占据时 size 记 0，`appendFileSync` 会跟随符号链接写或抛 EISDIR（后者被吞、ok:false）。利用前提是已能写运行目录，超出威胁模型；sweep 侧对符号链接是拒绝的。
- `cfg.rc = {proto:2, metrics:["bogus"]}` 走白名单过滤而非整块忽略，该窗仍收 v2（`sysmon-client.cjs:105-114`）。符合 §4.2「把 v2 只发给声明 proto:2 的窗口」字面，与「非法 rc 整块忽略」的措辞略有出入，属语义灰区非缺陷。
- 日志文件名的日期（本地）与保留期 ageMs（`Date.UTC` 解释文件名）存在 ≤1 天的混合时区语义，对 14 天保留无实际影响。

## 测试缺口（变异记录，全部经 `/tmp/rc-guard/run.py` 看门狗、`TZ=UTC` 跑 `tests/inject-resmon.test.cjs`）

| 变异 | 期望变红 | 实际 |
|---|---|---|
| M1 去掉 handleResmonRequest 来源窗校验（`isMainWindowState/isLocalHostPage`） | 用例 572 | ✅ `not ok 30` 被杀 |
| M2 `resmonReportSave` 临时文件 `flag:"wx"` → 可覆盖写 | 并发同毫秒保存防线用例 | ❌ 33/33 仍绿——**测试缺口**：O_EXCL 防线无用例 |
| M2b 让 report-save 接受 `..` 路径 | — | 无法构造：动作不接受任何渲染端路径参数（正面结论） |
| M3 `if (false && mod.unionRc…)` 关闭并集 | 用例 169/182 | ✅ `not ok 1/2` 被杀 |
| M4 `if (false)` 关闭 proto≠2 剥 v2 | 用例 211/232 | ✅ `not ok 5/6` 被杀 |
| M5 删除「未启用拒写」分支 | 用例 304 | ✅ `not ok 12` 被杀 |
| M6 删除 sweep「活动日志永不删」守卫 | 用例 390 | ✅ `not ok 18` 被杀（TZ=UTC 下；本机时区该用例本身假红，见 M-1） |

另有缺口：resmon-* 动作对「远端/外部页面不可达」没有端到端断言（`pollPluginRequests` 的 file:+resourcesPath 门是既有共享代码，用例 572 只覆盖 handler 内层门）。

## 待验证假设

1. win32 `resmon-probe` 真机行为（`getNativeWindowHandle` 前 4 字节小端、SendMessageTimeout 时延分布、超时收尾）——本机 darwin 无法验证。
2. 兼容矩阵 §10 第 2 行「旧 loader + 新 sysmon-client：v2 发给全部订阅窗口」——代码推断成立（旧 onFrame 无剥离逻辑），未实机复现。
3. M-2 的副本过期是否为分支已知收口状态，待作者确认。

## 已核对无问题项

- **V1 兼容**：无人协商 rc 时 `unionRc→null`（sysmon-client.cjs:121-127）→ 采样器 `rc=null` 不建任何 V2 定时器、帧无 `v2` 成员（:1732/:1757）；`merged.rc=null` 与基线「无该键」在 `normalizeRc` 下等价；帧构建/推送节奏与 v497 逐字一致。旧采样器无 `unionRc` 导出或模块缺席时保持原合并结果（inject-main.cjs:1489-1494，用例 191/201）。
- **多窗并集收缩**：退订（:1551）、subscribe 覆盖（:1570）、maybeSpawn sweep（:835）、destroyed（:3350）四条路径同步清理 `sysmonRcProto` 并经 `sysmonSyncSubscribed` 重建并集；并集实现（metrics/scopes 并、intervals 逐组取声明者最小、details 或）正确且可收缩。
- **推送路径**：剥 v2 是浅拷贝 + `delete` 副本成员，不污染原帧；每帧至多构造一次（:1514-1524）；无 v2 时零拷贝直通；scopedFrame 逻辑与基线同款仅换源对象。
- **track/untrack**：spawn 登记只记 pid/born（:643），`state.finish` 幂等 + `pid>0` 双守卫（:647），`rcPluginKids` 用 `kill(pid,0)` 摘死进程（sysmon-client.cjs:1226-1234），无泄漏路径。
- **写动作安全**：report-save 文件名固定在 `HERE/resmon-reports/`、不接受渲染端路径、`wx` 临时文件 + rename（rename 不跟随目标符号链接）、同名冲突加序号绝不覆盖；log-config 字段白名单（预算 20/50/100/200、保留 1–30）拒绝即零副作用（不建目录）；log-append 未启用拒写、≤50 行×512 字符、脏行整行丢弃计数、5MB 轮转、sweep 60s 节流、白名单文件名（2020–2100 真实日期 round-trip）外的宿主 DB/其它插件文件/锁文件绝不触碰、根目录符号链接整体跳过、删前二次 lstat 复核身份与大小、活动文件与 10 分钟内写入不删、失败跳过宁可超额——与 ledger §4 六条纪律逐条对上；lagfix-scan/migrate-read 全程只读（无任何写/删调用），migrate-read 拒符号链接 + 64KB 上限、asar 流式扫描 512MB 上限且跨块边界正确（用例 470）。
- **信任边界**：`pollPluginRequests` 入口门（`isMainWindowState` + `file:` + resourcesPath 内，:3129-3141）之外，`handleResmonRequest` 再查同一可信门（:1839-1840），`deliverPluginRequest` 第三道；未知 `resmon-*` 动作 ok:false 零副作用；远端 https 页面与不可信 workspace IPC 无法进入该分发。
- **异常隔离**：handler 内所有 IO 都有 try/catch → ok:false；`onFrame` try/catch；分发处 `.catch` 兜底回执；计量钩子对既有链零行为变化（三文件 diff 逐行核对，仅新增守卫直通行）。
- **冷文件语义**：头注释与 spec §10 均如实标注「本文件是冷文件：需完全重启生效」；`hot_reload:false` / 旧 loader 下 `unionRc` 缺席自动回退 V1（用例 191/201）。
- **构建与语法**：`node --check inject-main.cjs`、`python3 scripts/build_sysmon.py --check` 通过。
- **测试**：`inject-resmon` 33 例 TZ=UTC 全绿；与 `inject-sysmon`、`inject-main-lifecycle` 合跑 73 例（3 个失败均为 M-1 时区缺陷，非实现问题）。
