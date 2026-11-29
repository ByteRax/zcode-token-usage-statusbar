# Review 12 —— 主进程侧修复复审（第二轮：src/sysmon/、inject-main resmon 动作、resmon_tool.py）

- 审查者：主进程侧独立复审代理（第二轮）
- 快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.pdzpJHuQa9/rc`（rsync 自活动树 `.worktrees/resource-center`，排除 `.git`；下文 `file:line` 以快照为准）
- 基线：主工作树 v497 `~/Workspace/AI/Python/zcode-token-usage-statusbar/sysmon-client.cjs`（只读）
- 方法：第一轮报告逐条销账 → 快照精读 → 独立探针（V1 等价、ev 闸状态机、PATH_RE 行为）→ 看门狗跑测 → 4 个变异
- 全程经 `/tmp/rc-guard/run.py`（`--timeout 240 --guard`），无 2048MB 终止、无退出码 3

## 结论

**无 BLOCKER、无 MAJOR。** 第一轮主进程侧条款（01 的 1 MAJOR + 6 MINOR、04 的 1 MAJOR + 5 MINOR、06 的 4 MINOR）全部核实已修且修法正确；V1 等价性以独立探针证实（rc 缺席时新 bundle 与 v497 帧序列逐字段一致）。新发现 3 项 MINOR（PATH_RE 空格路径残留、报告 sweep 根目录无符号链接守卫、resmon_tool 错误路径双发掩蔽）与 3 项测试缺口。

## 第一轮条款销账表

| 条款 | 修复证据（快照） | 独立复核结果 |
|---|---|---|
| 01 M-1 直方图不随退订/热换停 | `src/sysmon/05-sysmon-client.cjs:288-294` `syncEvGate`/`evGateWanted`；收口于 `setSubscribed(true/false)`（:306/:312）、`applyConfig`（:337）、`dispose`（:374）；`04:86-96` `rcEvEnsure`/`rcEvDisable` 幂等（enabled 标志双守卫）；`RC_EL.ev=RC_EV` 挂缝（`04:617`）供测试观测 | **销账**。状态机探针 P1–P5 全过（订阅 enable 一次、重复订阅不重复、退订 disable 一次、applyConfig 关需求 disable、仅改间隔不翻转、并集收缩/扩回各一次、另一订阅方仍在时不误关、dispose 一次、热换两实例恰好各一次）；变异 M-A（退订不 disable）被 `sysmon-client.test.cjs:681` 用例杀死。`rc` 缺席时 `evGateWanted()===false → rcEvDisable()`，而 `rcEvDisable` 首行 `if (!h \|\| !RC_EV.enabled) return` 且从不懒创建直方图 → 纯 V1 下零副作用 |
| 01 m-1 network:plugin 计数回退 | `04:556-562`：基线一律重建，回退拍回 loading | **销账**。`sysmon-electron.test.cjs`「review m-1」断言回退拍 loading + `txTotal===重建后累计值` |
| 01 m-2 memory:system source | `05:124-130` `rcV1MemSource()` 按 `RC_EL.platform \|\| process.platform` 标注 darwin=vm_stat / linux=procfs / win32=os.totalmem | **销账**。「review m-2」三平台分支用例过 |
| 01 m-3 capabilities 推进 seq | `05:155/179` `packV2(ts, noSeq)`、`:367` 诊断传 `true` | **销账**。「review m-3：capabilities() 不消耗帧 seq」（`sysmon-client.test.cjs:752`） |
| 01 m-4 evP95Ms 首拍假 0 | `04:100-107`：`count===0` → `{p95:null,max:null,empty:true}`（reset 前先读 count） | **销账**。「review m-4」用例首拍 null、次拍 5/8ms |
| 01 m-5 同拍窗复用报 0% | `04:215-217/237`：`lastMetricsAt===mAt` → loading + reason "metrics-window-reuse" | **销账**。「review m-5」refreshNow 复用拍 loading、`metricsGen++` 后恢复实测 |
| 01 m-6 AbortController 未接线 | `05:206-227` runOne 每次建 ac，超时与旧代/销毁两条路 abort；`04:425/533` 扫描透传 `ctx.signal`；`04:373/399` 循环与逐条目两级查 aborted | **销账**。`sysmon-electron.test.cjs:596` 超时 abort 接线用例 + `:571` 扫描中止用例；变异 M-B（删 abort）被杀死。race 落选者迟到 rejection 由 race 既有 handler 吞掉，探针 P5 实证 0 unhandledRejection |
| 01 V1 等价自查（修复代理称逐帧对比） | — | **独立复核成立**。① 逐行 diff：v497 615 行中仅 4 行不在新 bundle（1 行注释 + cpuTick/diskTick 尾行加 `if (rc) syncV1Samples();` + refreshNow 行加 `kickExtras()`）；② no-op 证据：`syncV1Samples` 仅两处调用且都带 `if (rc)` 门（`sysmon-client.cjs:1819/1835`），`kickExtras` 首行后按组 `collectorsOf(group)` 为空即 continue，而 `rcNeeds(null)===false`（`00:136-140`）→ rc 缺席时循环体零执行；③ 自写探针（相同 os.cpus/loadavg 桩 + memFn/diskFn 注入 + 虚拟 Date.now，双实例同进程同桩跑 2 拍 + refreshNow + 退订）：6 帧序列剥 ts/sampledAt 后逐字段一致、新帧无 `v2` 成员、`view()` 一致、退订后无帧 |
| 04 M-1 测试时区缺陷 | `tests/inject-resmon.test.cjs:33` `localDay = (sb) => sb.resmonDayString(Date.now())`（与生产同口径本地日期） | **销账**。TZ=UTC / America/New_York / Asia/Shanghai 三时区各 44/44 全绿 |
| 04 M-2 收口门未过 | — | **销账**。快照 `sync_plugin.py --check`（插件副本与根文件一致）与 `--verify-manifests`（6 处分发清单一致）均 0 退出 |
| 04 m-1 计量钩子无 try/catch | `src/quota/05-scheduler-and-exports.cjs:58-59`、`src/puller/00-constants-and-catalog.cjs:458`、`plugin-release.cjs:196` 三处钩子自吞异常 | **销账**。`plugin-release.test.cjs:398`「relay 抛错不外溢下载链」过；quota/puller 切片经 `inject-resmon` 的 `QUOTA_RAWFETCH_SLICE`/`PULLER_READJSON_SLICE` 覆盖 |
| 04 测试缺口：wx 临时文件无用例 | `tests/inject-resmon.test.cjs:671-683`：预置同桶临时文件 → save 失败闭包、seed 内容原样、无 rename | **销账**（缺口闭合） |
| 04 m-2 报告无预算/清理 | `inject-main.cjs:1612-1615`（2MB 上限/保留 20/白名单正则）、`:1733-1755` sweep + save、`:1899` 接线 | **销账**（修法正确；新边界见下 MINOR-2） |
| 04 m-3 probe 无频控 | `inject-main.cjs:1611` 1000ms、`:1841-1849` 按来源窗 Map 频控、超频不起进程 | **销账**（观察见下「已核对」注） |
| 04 m-4 PATH_RE 覆盖不足 | `inject-main.cjs:1608` 四类形态替换占位符、URL/凭据/控制字符仍整行丢弃（`:1607`+`:1666-1668`） | **销账**（修法正确；新边界见下 MINOR-1） |
| 04 m-5 登记文件/日志目标位加固 | `:1749-1756`（1MB 上限+拒符号链接）、`:1645-1662`（目标位符号链接/目录跳序号） | **销账**。「m-5 加固」两用例过 |
| 06-1 副本待同步 | — | **销账**（--check 绿） |
| 06-2 install-release.md 引用机制转述 | `.zcode/rules/install-release.md:17` 改为「以 `<插件根目录>/resmon_tool.py` 的相对路径约定引用（命令文件里不出现 `${ZCODE_PLUGIN_ROOT}` 这类字面量）」 | **销账**（与 `commands/resource-monitor.md` 实文相符） |
| 06-3 overlay-ui.md 分片字典序 | `.zcode/rules/overlay-ui.md:9`：「`05-perf-*` 三个排在 `05-project-open-folder.js` 之前，`05-resmon-*` 七个排在它之后、`05-status-rotator-runtime.js` 之前」 | **销账**。`ls src/overlay/` 实序：perf×3 → project-open-folder → resmon×7 → status-rotator-runtime，与表述一致 |
| 06-4 resmon_tool 截尾 | `resmon_tool.py:109-116` `emit`：`exitCode=0` + write 回调 + 800ms unref 兜底 | **销账**（POSIX 实测自然退出不挂住；新边界见下 MINOR-3） |

## BLOCKER

无。

## MAJOR

无。

## MINOR

### m-A RESMON_PATH_RE 对含空格路径只替换首段，路径后缀以残留形式留在日志行

- 位置：`inject-main.cjs:1608`（`[^\s"']*` 在首个空格截断）+ `:1668`（替换为 `<path>`）。
- 实测（快照同款正则）：
  - `~/Library/Application Support/ZCode/logs/x.log` → `<path> Support/ZCode/logs/x.log`
  - `C:\Users\bob smith\Documents\payroll.xlsx` → `<path> smith\Documents\payroll.xlsx`
  - `\\nas\public share path` → `<path> share path`
- 为什么算问题：ledger §5 的措辞是「日志行绝不出现 URL/用户路径/凭据痕迹」，残留后缀（项目名/文件名/共享名）仍是用户路径片段；macOS 的 `Application Support` 使这成为常见形态而非边角。用户名/home 前缀确已被掩蔽。
- 缓解事实（故仅 MINOR）：主控脱敏在渲染端——`src/overlay/05-resmon-report.js:989-1006` `zuRcRepLogWalk` 只放行 `[A-Za-z0-9_.:@-]` 且 ≤64 字符的字符串，生产链路的日志行**不可能**携带任何路径；此正则只是兜底层，而兜底层的另一方向（URL/凭据）是整行丢弃。`token` 子串整行丢弃方向安全，无误伤成敏感残留的路径。
- 建议修法：兜底层从「替换占位符」改为「命中即整行丢弃」（与 RESMON_LINE_DIRTY 同向），或把 `[^\s"']*` 改为吞到下一个引号/行尾的路径段。注意别误伤正常英文句（`C:` 后无斜杠不命中已实测无误伤）。

### m-B resmonReportSweep 不复查目录根本体：目录被符号链接替换后 readdir 跟随目标

- 位置：`inject-main.cjs:1733-1745` `resmonReportSweep` 直接 `fs.readdirSync(dir)`；对照 `resmonLogSweep:1691` 有 `if (!root || !root.isDirectory() || root.isSymbolicLink())` 整体跳过守卫，报告 sweep 没有同款。
- 为什么算问题：`resmon-reports/` 被替换为指向异处的符号链接时，readdir 跟随目标目录，其中名字匹配 `resource-report-YYYYMMDD-HHMMSS[-N].txt` 的普通文件会被 lstat 判定为普通文件而进入删除清单（条目级 `isSymbolicLink` 守卫只挡「链接形态的条目」，不挡「目录本身是链接」）。同文件的日志 sweep 明确做了根守卫，属同类风险的漏防。
- 前提与影响有界：需已能写运行目录（超出远程页面威胁模型）；只删白名单命名文件；mkdir/rename 均不跟随目标符号链接。建议补与 log sweep 同款的两行根守卫。
- 附带观察：`resmonReportSave` 的 `.tmp-*` 临时文件不在 sweep 白名单内——writeFileSync 与 renameSync 之间崩溃会永久遗留孤儿临时文件（每个 ≤2MB，频率=崩溃频率，`tests/inject-resmon.test.cjs:714` 亦证实 sweep 不碰它）。可考虑把 `.tmp-` 前缀 + 本插件命名规则的旧临时文件纳入清理，或维持现状并知情。

### m-C resmon_tool.py emit 不再终止：config 失败路径双发两个 JSON 载荷，Python 尾行解析失败掩蔽具体错误

- 位置：`resmon_tool.py:109-116`（emit 只写不退）+ `:117-127`（require 失败与 applyConfig 失败两个 catch 里调用 emit 后**顺序落入后续语句**）+ `:157`（`json.loads(text.splitlines()[-1])` 只取尾行）。
- 实测复现（stub applyConfig 抛错驱动 NODE_SCRIPT）：stdout 得到**同一行**内两个载荷 `{"error":"config failed: boom"}{"frame":null,"v2Supported":true,...}`（emit 无换行、超时器照常触发第二次 emit）→ Python `splitlines()[-1]` 整串 `json.loads` 失败 → `unavailable(node-output-not-json)`。
- 为什么算问题：旧代码 `process.exit(0)` 在首次 emit 后终止，`config failed: <原因>` 能进诊断输出；修复后该错误被泛化 unavailable 掩蔽（fail-closed 方向未坏，但丢了唯一的具体线索）。require 失败路径不受影响（emit 后 `mod.createSysmonClient` 抛 TypeError 使进程带栈退出，POSIX 管道同步写、错误行仍落 stdout 且单载荷可解析）。
- 建议修法：emit 加 `sent` 幂等守卫（`if (sent) return; sent = true;`），或 config 失败分支 emit 后再不排采样定时器。
- 正常路径复核通过：主定时器触发后无 ref'd 句柄残留（全部 unref），macOS/Linux 实跑 `test_resmon_tool.py` 13 用例 OK（含真实 8s 采样），进程自然退出不挂住；Python 3.8 语法不受影响（改动全在 JS 字符串内）。

## 测试缺口

| # | 变异/缺口 | 期望变红 | 实际结果 |
|---|---|---|---|
| G1 | **M-D**：`resmon_tool.py` emit 改回 `stdout.write + process.exit(0)`（撤销 06-4 修复） | 任一 `test_resmon_tool.py` 用例 | **未杀死**：13 用例全绿。原因：Windows 管道异步写截尾在 POSIX 管道（同步写）上不可复现，本机无法回归锁定该修复 |
| G2 | m-C 的 config 失败双发无任何用例（现有 13 用例不含 applyConfig 抛错路径） | — | 探针复现双发掩蔽（见 MINOR m-C）；建议加一条 stub 抛错断言 stdout 单载荷 |
| G3 | syncEvGate 的「applyConfig 关掉 cpu:electron → disable」（探针 P1）与「退订另一方、并集仍需 → 不得 disable」（探针 P4）无既有用例；已落仓用例只覆盖订阅/退订/dispose/热换 | — | 我的临时探针（/tmp/rc2-probes/ev-gate.js）验证通过，未落仓；建议把 P1/P4 收进 `sysmon-client.test.cjs` 的 review M-1 组 |

变异 M-A/M-B/M-C 均被既有用例杀死（`not ok 41`、`not ok 20`、`not ok 38`）。全部变异已还原，`cmp` 逐字节核对四文件与备份一致，`build_sysmon.py --check` + `node --check` 复验通过。

## 待验证假设

1. m-C 双发在真实「applyConfig 抛错」下的概率极低（入参是工具内常量数组），本报告按防御完整性记 MINOR；未统计它在历史 stdout 上的出现频率。
2. m-B 的目录符号链接替换前提（可写运行目录）是否在 threat model 内由 ledger §4/§7 界定；我按「与 log sweep 同款守卫应一致」判定，未实测攻击链。
3. Windows 上 emit 的 800ms unref 兜底与 write 回调排空的真实表现未实机验证（本机 darwin）；G1 缺口与之同源。
4. 快照未含 `.git`，依赖 git 的用例未受影响（本轮未遇到此类假红，无需活动树复跑）。

## 已核对无问题项

- **01 M-1 状态机穷举**：四种收口路径（全退订、applyConfig 关需求、dispose、热换）各恰好一次 disable（幂等双守卫下「恰好一次」= 有效调用一次）；enable 幂等不重复；`extraTimers.sys || extraBusy.sys` 无空窗（runExtra 同步置 busy 后才让出，syncExtras→syncEvGate 顺序保证闸判定用的是新组态）；`refreshNow` 不触碰闸（需求未变）；inject-main 经 `createSysmonClientInstance` 单例访问（:1473/:1583/:2040），生产无并发双实例与模块级全局 RC_EV 打架的路径（loader 热换先 dispose 旧实例再重建）。
- **AbortController 纪律**：race 落选者迟到结算无 unhandledRejection（探针 P5）；`.finally` 清理兜底定时器；旧代结果丢弃时二次 abort 幂等；扫描侧循环顶+逐条目两级查 aborted，abort 后 `capped()→partial` 且结果被代际门丢弃。
- **V1 兼容面**：4 行差异逐行核可（全部 rc 门/追加调用）；探针帧序列等价；`buildFrame` 的 v2 仅 `if (rc)`；旧渲染端忽略未知键前提不破坏。
- **resmonReportSave**：2MB 拒写在建目录之前（拒写零副作用有用例）；同名冲突序号、`wx` 临时文件 + rename、rename 失败清 tmp 再抛、handler 层 256KB 更严门；同毫秒第二份落 `-2`（用例锁定）。
- **resmonReportSweep 行为**：mtime 相同 >20 份时保留集合由 readdir 序决定（V8 稳定排序），等价报告无择优需求；Unicode/超长名不匹配白名单绝不碰；目录/符号链接条目跳过（仅根守卫缺失，见 m-B）。
- **probe 频控 Map**：条目按来源窗 `wc.id`（主窗整数 id）累积，**窗口关闭不清理**——上界是「进程生命周期内创建过的主窗数」（number→number，每条几十字节），且该路径 win32-only（非 win32 在触碰 Map 前返回）。现有注释「条目数随窗数有界」与实际相符（有界但不回收），判观察不成缺陷。
- **m-5 加固**：`resmonLogTarget` 对 `lstat` 后 `isFile() && !isSymbolicLink()` 不成立的序号一律跳过；`resmonLagfixRegistryHit` 1MB/符号链接/形态守卫；两者有用例。
- **分发与文档**：`sync_plugin.py --check`、`--verify-manifests` 在快照双绿；`build_sysmon.py --check`、`node --check`（sysmon-client/inject-main）通过；两处规则文档新表述与实文件/实目录逐一相符（见销账表）。
- **测试基线**：sysmon 三件套 88 用例 86 pass/2 skip（真机冒烟 env 跳过）、inject-resmon 44×3 时区全绿、inject-sysmon+plugin-release 79 全绿、test_resmon_tool 13 OK。全程看门狗无内存告警。
