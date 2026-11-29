# 主客户端重启后的主进程动作验证（守候进程自动产出）

冷文件 `inject-main.cjs` 只有**完全退出并重启 ZCode** 才会在主客户端加载；助手不能替用户重启（会终止会话，也是规则红线）。所以由守候进程 `scripts/resmon_post_restart_watch.py` 代劳：

- 2026-11-29 16:59 以独立进程启动（被 launchd 收养，不依赖 ZCode 进程树），记下当时主客户端的进程号（3183），最长等 48 小时；
- 等待期间只看「谁在 9229 调试端口上监听」（`lsof`），**不连调试端口、不发任何请求**；
- 检测到监听进程换新（= 用户重启了）之后，用 `scripts/resmon_live_actions.cjs` 在主窗口上跑一遍**零副作用**的动作验证——5 个只读探测、10 条应被拒的非法入参、取消动作在「没有在途探针」时的应答，共 16 项；没就绪每 45 秒重试，最多等 15 分钟；
- 结果写到本目录：`status.json`（phase：waiting / restart-detected / verifying / done / not-ready / expired / failed）、`latest/summary.json` 与 `latest/results.md`（逐项回执）、`watch.log`。任何异常、以及 SIGTERM / SIGINT / SIGHUP 都会落盘。

停止守候：`pkill -f '[r]esmon_post_restart_watch'`（模式写成不自匹配的形式）。想手动验：在工作树里 `node scripts/resmon_live_actions.cjs`（加 `--allow-writes` 才跑会落盘的动作；跑完会删掉本次生成的报告文件并把诊断日志开关恢复成跑前状态）。

## 第一版的误报（已修）

15:27 启动的第一版按「进程表里 comm 为 `ZCode` 的进程」识别主客户端。16:28 我按第二实例配方起了隔离副本做冷文件复验，副本的主进程 comm 也是 `ZCode`，守候脚本在 16:29:08 把它当成「新主进程」，误报了重启（记下的 `newPid` 17213 是隔离实例）。之后脚本进入验证循环时消失，状态停在 `restart-detected`，原因没查到（系统日志无记录）。`latest/` 目录没有生成，说明验证脚本没有跑到写结果那一步；这一轮对主窗口没有任何副作用。

现行版本：

- 按**调试端口上的监听进程**识别主客户端（`.zcode/rules/tests.md` §4）。用 9335 上的隔离实例实测：9229 → 3183（主客户端）、9335 → 隔离实例、空端口 → 空；
- 验证步骤有 270 秒硬上限，子进程被杀后管道不再等；
- 整个流程包在异常落盘里，信号处理先写日志再退出；
- 端到端自测通过（伪造基线 → 检测到「重启」→ 验证 16 项 PASS → `done`）。

## 重启前就已经验证过的

- **「未加载」路径**（主窗口，旧主进程，2026-11-29 15:16）：主进程回 `unknown action: resmon-caps`，脚本判 `ready:false`、退出码 3，不误报失败。
- **「已加载」路径**（隔离第二实例，真实 Electron 44.7.0 + 最终冷文件 `639d253745a9f544`，16:54）：零副作用组 **16 项全 PASS**（`../accept-isolated/actions-final/`）；带写入组 **22 项全 PASS**（`../accept-isolated/actions-final-writes/`）。
- 主客户端运行目录里的冷文件就是 `639d2537`（2026-11-29 16:55 部署），待重启标记里的哈希与之一致。重启后预期：`phase=done`、`counts.PASS=16`。

## 重启后的结果（2026-11-29 19:58，最终冷文件 `639d2537`）

用户在 19:58 完全重启了 ZCode，守候进程自动完成验证，全程没有人操作主窗口：

- 19:58:03 检测到 9229 端口的监听进程换新（PID 3183 → 73846）；
- 19:58:19 在主窗口跑 `scripts/resmon_live_actions.cjs`（零副作用，写入验证关）：**16 项全 PASS**，退出码 0；
- 19:58:39 `phase=done`；运行目录里的待重启标记 `.plugin-restart-required` 已被 loader 自动销账（核对：不存在）；
- 重启后复核运行目录：`inject-main.cjs` = `639d253745a9f544`、`overlay.js` = `6389b4c24c73f2dd`，与工作树的最终构建逐字节一致。

明细在 `latest/results.md`（逐项回执）与 `latest/summary.json`，过程在 `watch.log` 与 `status.json`。按类：

| 类 | 主进程回执 |
|---|---|
| `resmon-caps` | 能力表 12 项：Electron 范围的 CPU / 内存 `available`，插件范围的 CPU / 内存 / 网络 `partial`，系统范围的 CPU / 内存 / 存储 / 网络 `available`，插件存储 `available`，Electron 存储 `partial`，Electron 网络 `unavailable`；诊断日志未启用（0 字节 / 0 个文件，预算 50MB，保留 14 天） |
| `resmon-log-status` | 同上，只读 |
| `resmon-lagfix-scan` | `installed:false`、`pending:false`、`optout:false`、**`asarMarked:false`、`asarCached:true`**——上午发现的缺陷 #1（Electron 的 `fs` 把 asar 当目录，`asarMarked` 恒为 null）的修复在主客户端上成立：经 `original-fs` 读到了归档本体，且结论按归档身份复用 |
| `resmon-migrate-read` | 本机没有外部 lagfix 设置，按契约回 `settings unreadable or too large` |
| `resmon-probe` | macOS 上按契约回 `windows-only`（超时越界的非法入参同样先被平台门拒绝） |
| `resmon-probe-cancel` | 没有在途探针时回 `no probe in flight` |
| 非法入参 10 条 | 日志配置 3 条、日志写入 1 条、报告保存 2 条、迁移来源 1 条、探针超时 1 条、未知动作、日志未启用时写入——全部被拒 |

环境回执里的 `version: null`、`gen: 1`：脚本在重启后 16 秒取环境，浮层刚重注入（代际 1），挂载诊断的版本字段那时还没写；判定只看主进程回执，不受影响。

这一轮只验零副作用的动作。带写入的那一组（日志落盘、报告保存、迁移）只在隔离实例上跑过（22 / 22，见 `../accept-isolated/`），没有在用户的主客户端上跑。

## 多窗口

ZCode 4.0.0 上第二个主窗口不可达（全部创建入口收敛到「有窗就复用」的 `ensurePrimaryWindow`，置信度约 85%），见 `../../delivery/host-multi-window-audit.md`。多窗订阅并集只有单测证据；重启后也验不了，如实记 BLOCKED。
