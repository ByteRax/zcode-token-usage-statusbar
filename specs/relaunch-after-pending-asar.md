# 待收尾 asar 的应用内重启交接（issue #372）

## 背景

Windows 上运行中的 ZCode 持有 `app.asar`（无 `FILE_SHARE_DELETE`），插件更新/补桥只能生成 `app.asar.zusage.tmp` + sidecar，由监控进程等客户端完全退出后 `os.replace` 收尾。

应用内「重启 ZCode」走 Electron `app.relaunch()`。Windows 上它先拉起一个 `ZCode.exe --type=relauncher` 助手：助手等旧主进程退出、启动新实例，自己最后才退出。`install_monitor.py` 的 `quiet_finalize()` 只有在 `zcode_pids() == set()` 时才 `finalize_tmp()`，而 relauncher 助手/新实例让这个判据在应用内重启期间**永不成立**：

1. TMP 不替换 → `publishedAt` 不写；
2. 新实例 loader 的 `ack_restart()` 因 `pending-install` 缺 `publishedAt` 拒绝清 marker；
3. ⚙ 红点/「已更新成功，点击重启」常驻，用户看到「点击重启无效」。

issue #372 有完整时间线；主进程退出快路径也仍可能输给「旧子进程未释放 + relauncher 同秒拉起新实例」的竞速，不能作为唯一方案。

## 产品规则

1. **有合法待收尾 install 包时，应用内重启改为 quit-only + monitor 拉起**：`inject-main.cjs` 的 `relaunch` 动作检测 `app.asar.zusage.tmp` 与 sidecar（`operation === "install"` 且 `validated === true`）都存在，写 `relaunch-request.json`（`version` / `asar` / `argv` / `cwd` / `pid` / `createdAt`，POSIX 0600），然后只调用 `app.quit()`，**不再 `app.relaunch()`**。该路径不隐藏窗口，保证宿主「确认退出 Z Code?」弹窗可见。
2. **无待收尾包时不改变行为**：没有 TMP/sidecar、或请求写入失败时，保持原有 `app.relaunch() + app.quit()`（含 hide/800ms 兜底/15s 哨兵）。
3. **monitor 只在收尾后拉起一次**：`quiet_finalize()` 成功 finalize（仅 `operation == "install"`）后、`_run()` 可见监控的同门控分支、或循环退出时 TMP 已被其它进程收尾——该路径无 operation 门控：上一个收尾者的 operation 已不可考，保守按「用户请求过重启」处理，读取请求；`asar` 必须与当前目标一致、`createdAt` 在 15 分钟内（且不早于当前时间 1 分钟以上——未来时间戳不得延长有效期）、`zcode_pids()` 为空（探测不可用同样不拉起）、提权监控一律不拉起（不以管理员令牌拉起宿主，也封死提权链参数注入面）。**拉起一律裸启动 `patch_install.zcode_exe_for(asar)` 推导出的客户端 exe**（推导失败或文件不存在：删除请求不拉起，不做 basename 同名回退）；请求里的 `argv` 尾部仅作 v1 形状记录、不消费——提权监控进程里任意启动参数（`--inspect-brk`、`--gpu-launcher` 等）可构成提权代码执行面。任一校验不过：删除请求并记日志。
4. **先删请求再拉起**：monitor 读取/校验后先 unlink 请求，再 `Popen([exe], cwd=...)`；Windows 用 `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`，POSIX `start_new_session=True`。拉起失败只记日志，用户可手动重开。
5. **请求只在退出真被取消时撤回**：quit-only 分支用 `app.once("before-quit")` 捕获宿主会话保护的 `preventDefault`——只有该正证据（或 quit 同步抛错）才清请求；15s 哨兵只恢复窗口可见性、**不**清请求（退出链可超过 15s、弹窗阻塞会冻结定时器使逾期哨兵立即触发，把慢退出误判为取消会让 monitor 收尾后无人拉起）。loader 启动时无条件清掉残留请求，防止用户手动重开后 monitor 再拉起第二个实例。
6. **可诊断**：monitor 把 `relaunch ok` / `relaunch failed` / `relaunch dropped: <原因>` 与无请求的收尾留痕追加到运行时目录 `install-monitor.log`。

## 状态所有者与接口

- `inject-main.cjs`
  - 常量 `RELAUNCH_REQUEST`（运行时目录 `relaunch-request.json`）。
  - `pendingAsarPath()`：读 `config.json` 的 `asar_path`（缺省 `process.resourcesPath/app.asar`），校验 TMP+sidecar 后返回 asar 路径，否则空串。
  - `writeRelaunchRequest(asar)`：原子写入请求（`.tmp` → rename，0600），返回 `createdAt`；失败返回 0。
  - `clearRelaunchRequest(createdAt?)`：带 `createdAt` 时只清除同一代请求；不传时无条件清理（loader 启动用）。
  - `relaunch` 分支：有请求 → quit-only（注册 `before-quit` once 监听捕获取消）；否则原路径。quit 同步抛错、哨兵确认「退出被取消」时清本次请求。
- `install_monitor.py`
  - `RELAUNCH_REQUEST` / `RELAUNCH_MAX_AGE_MS`；`_maybe_relaunch()` 做规则 3/4 的校验与拉起；`_monitor_log()` 写日志。
  - `quiet_finalize()` 成功 finalize（install）后调用；`_run()` 可见监控的 `finished`（operation=install）分支调用；循环退出时 TMP 已不存在也会消费。
- `patch_install.py`：复用既有 `zcode_exe_for()`；不改 TMP/sidecar/marker 协议。

## 验收场景

1. **Node 分支**：注入 pending 夹具 → 回执 `{ok:true}`、`app.quit` 1 次、`app.relaunch` 0 次、不隐藏窗口、请求写入参数为 asar 路径；无 pending → 原 `relaunch=1` + `hide=1`；请求写失败 → 回退原路径；quit 同步抛错 → 清请求；`before-quit` 带 `preventDefault`（取消）→ 哨兵清请求；取消前哨兵（无 preventDefault 的慢退出）→ 不清请求。
2. **Node 助手**：`pendingAsarPath` 对 install/remove/未 validated/缺 sidecar 的判定；`writeRelaunchRequest` 的 request 形状（version/asar/argv/cwd/pid/createdAt）与原子落盘（0600）；`clearRelaunchRequest(createdAt)` 不误删新请求，无参时无条件删除。
3. **Python monitor**：finalize 成功后按推导 exe 裸启动 `Popen` 并删除请求；asar 不匹配 / 过期或未来时间戳 / `zcode_pids()` 非空或探测不可用 / 提权监控 / exe 推导失败 → 不拉起且删除；无请求 → 不调用 `Popen`；remove 收尾不消费请求。
4. 既有 `node --test tests/*.test.cjs`、`python3 -B -m unittest discover -s tests -p 'test_*.py'`、`node --check inject-main.cjs`、`python3 sync_plugin.py --check` 全绿。

## 限制

- `inject-main.cjs` 是唯一冷文件：本修复经插件更新到达用户后，**运行中进程内存里仍是旧 relaunch 实现**，合入后第一次应用内重启仍复现 issue #372 症状一次；任意一次完全退出后新 loader 生效，之后的「重启 ZCode」才走 quit-only 收敛。已知边界：用户点重启又取消退出后，15 分钟内手动完全退出且收尾成功时，会被残留请求拉起（视为补兑现的重启请求）。
- 只覆盖 install 收尾：待收尾包为 remove（`/uninstall-overlay` 落下的 remove 包）时，`pendingAsarPath()` 判空回退 `app.relaunch()`，remove 包仍要等一次完全退出才收尾（同类既有问题，本修复未扩）。
- 宿主 `before-quit` 确认弹窗、真实 Windows 退出窗口与 Job 回收只能在实机验收；仓库测试用临时夹具与 mock，不代表 Windows 实机通过。

## issue #548：安装进程仍存活时的重启资格

### 背景

`plugin-updater.cjs` 的 `busy` 只表示**本更新器实例**有操作在途。`check()` 取到更新锁后调用 `recoverPending()`：上一个实例（崩溃或重启前的 ZCode 主进程、被杀的后台更新进程）留下的安装进程 `pendingPid` 仍存活时，只把 `phase` 置为 `updating`、`progress.stage` 置为 `install` 并返回，`check()` 的 `finally` 照样清 `busy`。于是出现「面板显示正在安装、`busy=false`」的组合：浮层重启按钮与主进程 `relaunch` 分支都只看 `busy`，重启请求被放行，`quitNow()` 在安装进程还在写库存与运行目录时退出 ZCode。

### 产品规则

1. **重启资格 = 没有可信的存活安装进程（`installActive`），且没有处在下载/安装窗口的在途更新（`busy` 且 `phase ∈ {downloading, updating}`）。** v577 收窄：纯检查阶段的 `busy` 不再拦重启——检查不碰插件安装物（仅原子写更新器自身状态文件）、被重启打断无害（下轮 tick 重来），而慢网下检查可卡数分钟，旧口径让待重启横幅配一枚禁用按钮（2026-12-03 实机）。浮层按钮与主进程 `relaunch` 分支用同一判定；`busy` 的语义不变（主进程热替换顺延、检查与更新按钮的禁用仍只看它）。
2. **`installActive` 是读取时现探的跨实例信号，不落盘。** 待同步意图存在（`pendingSync`）、意图里记录了安装进程 pid、该 pid 此刻存活、且意图足够新鲜四者同时成立才为 `true`。新鲜 = 自 `checkedAt` 与 `lastAttempt` 中较晚的时间起不到 `INSTALL_ACTIVE_MAX_AGE_MS`（15 分钟）：`checkedAt` 在下载与安装之前写入，最贴近安装进程启动，通常就是较晚的那个；`lastAttempt` 是检查开始，在 `checkedAt` 缺失或晚于当前时间（`readState` 置 0）时自然成为时间基准。探测与 `recoverPending()` 同口径：`ESRCH` 之外的结果（含 `EPERM`）按存活处理。
3. **时效是有意的放行边界。** 机器重启后同一个 pid 可能被无关进程复用，孤儿安装也可能挂死；无条件采信会让「重启 ZCode」永久禁用。意图超过时效后 `installActive` 为 `false`（即修复前的行为）；`recoverPending()` 的等待语义不变。
4. **待收尾 asar 的交接不受影响。** asar 替换本来就要退出才能完成，`installActive` 只看安装进程，不看 TMP 与 sidecar。
5. **真正退出前再核验一次。** 受理回执到 `quitNow()` 之间（约 30ms，渲染端无响应时 800ms），定时 `tick` 可能刚开一轮安装、把检查推进到下载/安装，或刚发现仍存活的安装进程；此时中止退出：不隐藏窗口、不写交接请求、不 `app.relaunch()`。刚开一轮**检查**（`phase=checking`）不中止退出——检查被退出打断无害，v577 起与受理门同口径。

### 状态所有者与接口

- `plugin-updater.cjs`：常量 `INSTALL_ACTIVE_MAX_AGE_MS`（模块内常量，不导出；测试按规格写死 15 分钟的字面量时长）；`installActive()`；`publish()` 与 `status()` 的载荷多一个布尔字段 `installActive`，随 `notify` 经 `pushPluginState` 的展开进入渲染端 `state.pluginUpdate`。旧更新器没有该字段时消费方按 `false` 处理，行为同修复前。
- `src/overlay/09-instance-settings-and-notes.js` 的 `syncUpdate`：`var updInstalling = !!(u && (u.installActive || u.phase === "downloading" || u.phase === "updating"));`，按钮禁用 `rBtn.disabled = relaunchSent || updInstalling || relaunchDead`（v577 起）。
- `inject-main.cjs` 的 `pollPluginRequests` `relaunch` 分支：受理前与 `quitNow()` 开头各调一次 `restartBlocked()`，两次都读 `status().installActive || (status().busy && (status().phase === "downloading" || status().phase === "updating"))`（v577 起）。

### 验收场景

1. **恢复态**：意图带存活 `pendingPid`，`tick()` 后 `phase=updating`、`busy=false`、`status().installActive=true`，推送帧同样带 `installActive=true`；安装进程退出后下一次读取即为 `false`。
2. **时效与降级**：意图开始起 15 分钟内（差 1ms）为 `true`，到点（`>=`）为 `false`；下载耗时（`lastAttempt` 早于 `checkedAt`）不吃掉这段窗口；`pendingSync=false`、`pendingPid=0`、pid 已退出（`ESRCH`）均为 `false`；`EPERM` 为 `true`。
3. **浮层**：`pluginUpdate={busy:false, installActive:true}` 时重启按钮禁用。
4. **主进程受理门**：`status()` 返回 `{busy:false, installActive:true}` 时重启请求回执 `{ok:false, error:"update in progress"}`，不 relaunch 不 quit。
5. **主进程退出前核验**：受理时未阻塞、`quitNow()` 时 `busy` 或 `installActive` 变为 `true`，则已回执 `ok:true` 但不 quit、不 relaunch、不隐藏窗口；有合法待收尾 asar 时不写交接请求。
6. **检查阶段放行（v577）**：`status()` 返回 `{busy:true, phase:"checking"}` 时受理放行（回执 `ok:true`、relaunch 与 quit 各 1 次）；浮层 `pluginUpdate={busy:true, phase:"checking"}` 时重启按钮不禁用；`phase` 推进到 `downloading` 后两道门恢复拦截。

### 限制

- 中止退出没有回传通道（回执回调一次性，送达即删）：渲染端停在「正在重启…」，由既有的 90s 仍存活兜底还原按钮，之后可再次点击。
- 发现滞后：别的进程新写入的意图要等本实例下一次 `load()`（`tick()`，每 60 秒）才进入内存；此前本实例不知道该安装进程，两道门仍放行。
- 交接失败回退普通重启（上文规则 2）未改：`writeRelaunchRequest` 失败、TMP 的 sidecar 缺失或未通过校验、remove 包，都仍走 `app.relaunch()`。这是 issue #372 的既有取舍（请求写失败回退原路径有用例锁定），改动它属于产品决定，不在本修复内。
- `inject-main.cjs` 是冷文件：主进程两处核验需完全退出 ZCode 后重启才生效；`plugin-updater.cjs` 与 `overlay.js` 可热换。
