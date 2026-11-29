# 隔离第二实例：冷文件与主进程动作的真实 Electron 证据（2026-11-29）

**这是真实 Electron 证据，但不是用户主客户端的证据。** 用仓库规则（`.zcode/rules/tests.md`「第二实例配方」）起了一个隔离的 ZCode 4.0.0 实例：复制 `/Applications/ZCode.app` 到临时目录、把 asar 注入行里的加载器地址等长改成隔离运行目录、ad-hoc 重签、独立 HOME / 用户数据 / 会话数据目录、独立调试端口 9335、`--use-mock-keychain`，全程不碰用户的主窗口、HOME、运行目录与配置。隔离 HOME 里没有登录态，渲染端停在首次启动的引导页。

被测文件取自工作树：`inject-main.cjs`（冷文件，sha256 前 16 位 `7e8d35a4e2e78ea6`；下午每次换冷文件都重启了这个实例）、`overlay.js`（`fbd8665d805a8234`）、`sysmon-client.cjs`。冷文件只有重启才加载，所以每次换冷文件都重启了这个实例。

## 0. 最终构建的复验（16:54，`actions-final/` 与 `actions-final-writes/`）

下午晚些时候冷文件又改过（探针手动取消、在途表、频控盖戳时机），最终构建是 `inject-main.cjs` `639d253745a9f544` + `overlay.js` `6389b4c24c73f2dd`，与主客户端运行目录里部署的是同一份。把这两个文件放进隔离运行目录、重启隔离实例后用正式脚本 `scripts/resmon_live_actions.cjs --port 9335` 复验：

- 默认（零副作用）：**16 项全 PASS**。比 15:27 那版多一项 `resmon-probe-cancel` 在没有在途探针时的应答（`{ok:false, error:"no probe in flight"}`，入参一律不看）；`resmon-lagfix-scan` 仍是 `asarMarked:false`、`asarCached:false`（首次真扫）。
- `--allow-writes`：**22 项全 PASS**（16 项 + 开日志、追加含 URL 的行被整行丢弃、开日志后字节数 > 0、报告落盘并存在、恢复成关，共 6 项写入类）。脚本自己删掉了本次生成的报告文件并把日志开关恢复成关。

取消路径里「真的杀掉在途探针子进程」只有 Windows 能走到（非 Windows 的探测立即返回 `windows-only`，不会在途），这一段在隔离实例上验不到，只有单测证据（`tests/inject-resmon.test.cjs`）。下面的第 1、1b、2 节是当天早些时候在中间版本冷文件上做的，保留作过程记录。

## 1. `resmon-*` 主进程动作（`main-process-actions.json`，19 条记录）

经渲染端的插件请求队列直发（与设置面板同一条桥），回执按 requestId 截获：

| 动作 | 入参 | 回执 | 说明 |
|---|---|---|---|
| `resmon-caps` | `{}` | `{ok:true, caps, log}` | 开关打开、采样器跑过一轮后能力表 12 项，状态 `available / partial / unavailable` 如实（应用范围网络 `unavailable`、插件范围 CPU / 内存 `partial`） |
| `resmon-log-status` | `{}` | `{ok:true, enabled, bytes, files, dropped, …}` | 初始 `enabled:false` |
| `resmon-log-config` | 开 / 关 | `{ok:true, log}` | `budgetMB:7`（不在档位里）被拒：`invalid resmon log config` |
| `resmon-log-append` | 两行，一行含绝对路径与 URL | `{ok:true, written:1, dropped:1}` | 含 URL 的行整行丢弃；落盘 36 字节，只有干净的那一行（文件内容已核对） |
| `resmon-log-append` | `lines` 不是数组 | `{ok:false, error:"invalid log lines"}` | |
| `resmon-report-save` | 报告文本 | `{ok:true, path}` | 文件落在隔离运行目录 `resmon-reports/`，内容与提交一致（已核对） |
| `resmon-report-save` | 空文本 | `{ok:false, error:"invalid report text"}` | |
| `resmon-lagfix-scan` | `{}` | 见下 | |
| `resmon-migrate-read` | `lagfix-settings` | `{ok:false, error:"settings unreadable or too large"}` | 隔离 HOME 里没有 lagfix 设置；`source` 非法 → `invalid source` |
| `resmon-probe` | `{timeoutMs:200}` | `{ok:false, error:"windows-only"}` | 非 Windows |
| `resmon-nope` | `{}` | `{ok:false, error:"unknown resmon action"}` | 未知动作 |

### `resmon-lagfix-scan` 暴露并修掉的一个缺陷

- 修复前：`asarMarked` 恒为 `null`（未知）。原因：Electron 主进程的 `fs` 对 `*.asar` 做了归档感知补丁——`fs.stat(app.asar)` 报目录（`isDirectory`、size 0），`fs.promises.open` 报 `EISDIR`。扫描函数第一步就失败，返回「未知」。用真实 Electron 45.2.3（`tests/speed-tooltip-host` 里的 stock electron）单独复现：`statSync` → `{isFile:false, isDir:true, size:0}`，`open` → `EISDIR`，`readFileSync` → `ENOENT not found in`；`require("original-fs")` 读同一文件正常。
- 后果：渲染端把「静态项不可读」按「存在（未知）」计入冲突门（fail-closed），所以冷文件上线后宿主补丁会永远显示「冲突暂停」。单测跑在普通 Node 里，一直是绿的。
- 修法：扫描改经 `original-fs`（未打补丁的原生 fs）读归档本体，普通 Node 没有该模块时退回 `fs`。stock electron 里复测：真实 asar（384MB）207ms 扫完返回 `false`，含标记的样本返回 `true`。
- 重启隔离实例后复测：`{installed:false, pending:false, optout:false, asarMarked:false}`（452ms）。
- 回归锁定：`tests/inject-resmon.test.cjs`「Electron 的归档感知 fs 把 app.asar 当目录（EISDIR）时，经 original-fs 读归档本体」；把修法退回去该用例变红。

## 1b. 用正式脚本重跑动作验证（`actions-verify-summary.json` / `actions-verify-results.md`）

`scripts/resmon_live_actions.cjs --port 9335`（默认零副作用：只读探测 + 应被拒的非法入参）在最终冷文件上 15 项全 PASS；`--allow-writes` 那组（开关日志、追加、状态、报告落盘与文件存在、恢复开关）在上一版冷文件上 6 项全 PASS，跑完只剩一行 50 字节的日志文件，报告文件由脚本自己删掉。

### 又修掉一个开销问题：每 30 秒读一遍 384MB 的 asar

渲染端每 30 秒随冲突检测拍请求一次 `resmon-lagfix-scan`（系统状态格开着就有帧、有帧就会请求），而每次扫描都把整个 `app.asar` 从头读一遍（ZCode 4.0.0 是 384MB，stock electron 里实测 207ms）。归档只在宿主更新或外部工具改写时才变，所以按归档身份（路径 + 大小 + mtime）缓存结论：身份不变不再读，请求只剩一次 stat；回执里新增 `asarCached` 说明本次是不是复用。隔离实例上复测：渲染端自己的检测拍扫过一次之后，连续三次请求都是 `asarCached: true`。

## 2. 补丁安装链（`patch-chain-summary.json`，`--allow-patches`，经开发旁路）

在真实宿主进程上逐项「开 → 读状态 → 关」：

| 状态 | 补丁 |
|---|---|
| `applied` | throttle、bigSession、paneSwitch、paneHold、refocus、pace、backfill |
| `deferred(needs-throttle)` | adaptive、switchGuard、hidden、quiet（逐项单独测时 throttle 是关的，依赖如实报出） |
| `unverified(selector-missing)` | mask、cv（引导页没有时间线消息层 / 轮次行） |

全部关闭后无残留 `applied`，14 项状态全为 `off`。`RESTORE` 通过。同目录的 `P-observe` 在这个实例上采到真实 rAF 帧窗：1657 帧、P50 16.7ms、P95 22.8ms、长任务 0。

## 3. 没有在隔离实例上验证的

- **多窗订阅并集**：宿主 4.0.0 的应用菜单没有「新建窗口」项（只有新建任务 / 打开工作区 / 关闭窗口），浏览器级 `Target.createTarget` 返回 `Not supported`——这个版本的 ZCode 是单窗口应用，多窗没有可达入口。并集逻辑只有单测证据（`tests/inject-resmon.test.cjs` 的 `unionRc` 用例）。
- 依赖登录态才有的界面（会话分栏、输入框工具行）与真实采样数据：隔离 HOME 里没有会话库，用量类指标恒为零值。
- 用户主客户端上的冷文件仍待完全重启才生效；重启前主进程动作在主窗口上按「不可用」降级。
