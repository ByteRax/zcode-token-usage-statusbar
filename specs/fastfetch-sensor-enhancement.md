# Fastfetch 可选硬件传感器增强（规格与冻结接口）

> 状态：实施基线（2026-12-02 冻结）。本规格是 `fastfetch-manager.cjs`、sysmon 温度采集、资源中心 UI 与主桥 IPC 四条并行实现线的唯一契约；改接口先改这里。
> 关联：[PR #608](https://github.com/ByteRax/zcode-token-usage-statusbar/pull/608)（已关闭未合并，`osx-cpu-temp` 方案，不重开）。上游事实以 [resource-center-interfaces.md](resource-center-interfaces.md) 的温度条目为落点，本文只写新增契约。

## 1. 目标与非目标

**目标**：在「资源与性能中心 → 资源监控」提供可选组件 Fastfetch 的一键安装（下载固定官方资产、SHA256 校验、安全解压、验证、原子启用），安装后由 sysmon 用它采集 CPU/GPU 温度，接入现有 V2 协议的 `temperature:system`。

**非目标**：不替换 CPU/内存/网络/磁盘/GPU 利用率等任何既有采集；不新增风扇/功耗/全量系统信息；不改 V1 协议；Linux 保持 hwmon；不随插件打包任何二进制；不自动提权、不安装驱动（PawnIO/WinRing0）、不改系统 PATH、不执行远程脚本、不用第三方镜像；不上传任何诊断数据。

**默认不发生的事**：默认启动、SessionStart、PromptSubmit、设置页初始化、无订阅采样都不产生网络请求、不执行外部程序、不新增周期定时器。只有用户显式点击安装/更新/导入/授权/检测才触发下载或外部执行。

## 2. 固定资产清单（信任根）

清单内嵌在 `fastfetch-manager.cjs` 的 `MANIFEST` 常量里（在野 ≤1.4.5 解包器只放行顶层 `.py/.cjs/.js`，不得新增独立 `.json` 分发文件）。运行时只读这份常量，绝不从网络获取新哈希。

| 项 | 值 |
|---|---|
| 仓库 / tag | `fastfetch-cli/fastfetch` / `2.72.0` |
| commit | `27b8f8bb21f19241b7b68f79af49f35ad61f4edc` |
| release id / 发布 | `461339180` / 2026-11-28T05:58:37Z，`immutable: true` |
| 下载基址 | `https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/` |
| 校验和来源 | 同 release 的 `SHA256SUMS.txt`（与 GitHub API `digest`、实际字节三方一致，2026-12-02 审计） |
| 许可 | Fastfetch MIT（`LICENSE` 随运行文件保留）；Windows `fastfetch.exe` 内嵌 PawnIO.Modules `IntelMSR.bin`（LGPL-2.1-or-later）；本插件不分发二进制，用户直接从上游下载 |

| 目标 | 资产 | 字节数 | SHA256 | 运行文件（归档路径 → 安装名，字节数，SHA256，模式） |
|---|---|---|---|---|
| `win32-x64` | `fastfetch-windows-amd64.zip` | 1515589 | `97f71d460f514acb8405aa861e7a957b8378d79f91ce17adfb1193e32a6b4038` | `fastfetch.exe` → `fastfetch.exe`，2224432，`3be67fb80881ad3821170504899dcd0f7e1ce642c9ad790b8fc07891ffca437c`，0755；`LICENSE` → `LICENSE`，1112，`f30fab2451411172d78522346e91eae63ef1ea11c3487bc9acd0a68acd8c9571`，0644 |
| `win32-arm64` | `fastfetch-windows-aarch64.zip` | 1420886 | `0ea242ab86978c0a8faab0e836160f86c1dee95eecd62596a374aae797815e1d` | `fastfetch.exe` → `fastfetch.exe`，1957688，`6686a37cb6b3c5071b104b1cd331031f055fbf469d643652e4d99d5fb872ec53`，0755；`LICENSE` 同上 |
| `darwin-x64`、`darwin-arm64` | `fastfetch-macos-universal.zip` | 2120897 | `275723951b5ab6127991e98a7270864a0e513367409b78fc7dba3a3aa78f5955` | `fastfetch-macos-universal/usr/bin/fastfetch` → `fastfetch`，3933664，`b6c8d07835df3bf4003177f4414c086eaa851159e3bec6c0395bc0bf5bb1cf05`，0755；`fastfetch-macos-universal/usr/share/licenses/fastfetch/LICENSE` → `LICENSE`，1112，同上，0644 |
| linux / 其它 | 无 | — | — | Linux 走既有 hwmon；其它平台 `unsupported` |

- **只安装清单内的运行文件 + `LICENSE`**。Windows 包里的 `lua55.dll` 不是运行依赖（`fastfetch.exe` 的静态/延迟导入表均无它，仅 Lua 预载/文本格式脚本时 `LoadLibrary`），不安装；`flashfetch.exe`、`presets/**` 不安装。
- **平台门控**（全部 fail-closed）：
  - `win32` + `process.arch === "x64"` → `win32-x64`。
  - `win32` + `process.arch === "arm64"` → `win32-arm64`，**仅当清单 `assets["win32-arm64"].enabled === true`**；该标志只有在原生 ARM64 runner 上经本仓安装器真实安装并运行通过后才能置真，否则 `supported:false, reason:"target-disabled"`。x64 进程跑在 ARM64 Windows 上时仍用 `win32-x64` 资产（系统 x64 模拟），不猜测真实 OS 架构。
  - `darwin` → 通用资产；`parseInt(os.release()) >= 24`（macOS 15+）才支持，否则 `reason:"os-too-old"`。依据：官方二进制 `LC_BUILD_VERSION minos 26.0`，但 CI 实测 macOS 15.7.9（Intel/ARM64）可正常运行；更低版本未验证，不放开。
  - 其它 → `reason:"unknown-platform"`；linux → `reason:"linux-hwmon"`（UI 不显示安装卡）。
- 后续升级 Fastfetch 版本必须重走与本次相同的官方审计（release JSON + SHA256SUMS + 实际字节 + 布局 + 架构 + 原生运行），不经审计不得改清单。

## 3. 文件所有权与落点

| 文件 | 职责 | 所有者 |
|---|---|---|
| `fastfetch-manager.cjs`（根目录，主进程热模块，单文件） | 固定清单、平台判定、下载、SHA256、ZIP 安全解压、staging/提交、锁、状态机、执行 Fastfetch 的唯一入口、外部版本检测与授权、卸载 | A05 |
| `src/sysmon/03-sysmon-system.cjs` | 温度采集器接入（非 Linux 走 Fastfetch）、`rcFastfetchParse` 纯解析、V2 样本构造 | A06 |
| `src/sysmon/05-sysmon-client.cjs` | 注入缝 `fastfetch` facade、`invalidateGroup(group, opts)` | A06 |
| `src/overlay/05-resmon-fastfetch.js`（新分片） | 组件卡片状态、IPC 封装、推送接收入口 `window.__zusageFastfetch`、文案 | A07 |
| `src/overlay/05-resmon-settings.js` / `-tooltip.js` / `-store.js` / `-registry.js` / `-report.js` | 卡片挂载与事件、Tooltip 动态标签与引导、趋势切段、reason 文案、诊断字段 | A07 |
| `src/overlay/06-instance-dom-and-styles.js` | `VERSION` 顺延到 `v549`（原 v543 已被 issue #607 占用）+ 台账一行 + 必要样式（Token） | A07 |
| `inject-main.cjs`（冷文件） | 动作白名单、原生确认/选文件适配、`pushFastfetchTo`、热换登记与忙态延后、退出清理、把 facade 与解析器接到 sysmon | A08 |
| `sync_plugin.py` 及 13 处分发登记、`scripts/check_all.py`、CI 工作流、文档 | 分发/热换登记、语法目标、原生矩阵 CI、specs/README/用户指南/第三方声明 | A08 |
| `sysmon-client.cjs`、`overlay.js`、插件副本、`docs/ui/ui-lab.html`（生成物） | 构建产物 | 集成阶段由主控重建，实现线不提交 |

## 4. 磁盘布局

```text
<runtimeDir>/tools/fastfetch/            # <runtimeDir> = inject-main 的 HERE（稳定运行目录；--dev 时是仓库根）
  current.json                           # 原子指针：{schemaVersion:1, source:"managed"|"external", version, dir?|binary?, installedAt, ...}
  versions/<version>-<assetId>/          # 托管版本：fastfetch[.exe]、LICENSE、sensor-config.json、sensor-config-gpu.json、install.json
  staging/<opId>/                        # 私有事务目录（0700）：archive.zip、payload/
  trash/<ts>-<rand>/                     # 待清理的旧版本/失败残留
  locks/install.lock                     # 跨进程安装事务租约锁
```

- `current.json`（managed）：`{schemaVersion:1, source:"managed", version, assetId, dir:"versions/<version>-<assetId>", installedAt}`。
- `current.json`（external）：`{schemaVersion:1, source:"external", version, binary:<绝对路径>, realpath, size, mtimeMs, sha256, authorizedAt}`。绝对路径只落盘，绝不进 IPC 回复。
- `install.json`：`{schemaVersion:1, version, tag, commit, assetId, archiveSha256, files:{"<安装名>":{size, sha256}}, installedAt}`，含 `sensor-config*.json` 的哈希。
- `sensor-config.json`（代码生成，严格 JSON）：`{"logo":{"type":"none"},"display":{"pipe":true,"stat":false},"general":{"detectVersion":false},"modules":[{"type":"cpu","temp":true},{"type":"gpu","temp":true,"driverSpecific":false}]}`；`sensor-config-gpu.json` 只保留 `gpu` 一项（提权宿主用）。不读用户 `~/.config/fastfetch/`。
- 运行目录同步链只逐文件写 `RUNTIME_FILES`，清单外的 `tools/` 天然保留；常规插件更新/重置不删它。独立安装链 `install.py --remove` 会整目录删除（既有行为）。

## 5. `fastfetch-manager.cjs` 公开接口

```js
module.exports = { createFastfetchManager, MANIFEST, API_VERSION: 1, ERROR_CODES, _internals };
createFastfetchManager({
  runtimeDir,                 // 必填
  platform?, arch?, osRelease?, env?,      // 测试注入；默认取 process
  parse: (stdout, platform) => ParsedTemps, // 必填：sysmon 的 rcFastfetchParse（主桥在创建时接入）
  confirm: async (kind, info) => boolean,   // kind: "install"|"uninstall"|"use-external"；主进程原生确认框，无 owner 窗口时返回 false
  pickFile: async () => string | null,      // 主进程原生「打开文件」对话框（导入 ZIP）
  onEvent: (snapshot) => void,              // 状态变化（主桥广播给各本地窗口）
  onRuntimeChanged: (reason) => void,       // reason: "commit"|"uninstall"|"external"|"revoke" → sysmon 定向失效
  log?,
})
```

实例方法：

| 方法 | 返回 | 说明 |
|---|---|---|
| `status()` | `StatusSnapshot`（同步、纯内存） | 见 §6；零网络、零执行 |
| `detect()` | `Promise<{ok:true,status}\|{ok:false,errorCode}>` | 只读扫描受信任外部路径的**元数据**（不执行）；单飞 + 5s 频控 |
| `install(kind)` | `Promise<{ok:true,operationId}\|{ok:false,errorCode}>` | `kind ∈ install\|update\|reinstall`；`install` 先过 `confirm("install")` |
| `importZip()` | 同 `install` | `pickFile()` → 同一 pin 的大小/SHA256/解压/验证/提交；用户关掉对话框 → `errorCode:"user-declined"` |
| `useExternal(candidateId)` | `Promise<{ok:true,status}\|{ok:false,errorCode}>` | 仅接受 `detect()` 发现的候选 id；`confirm("use-external")` → realpath 固定 → `--version-raw` 必须等于 pin 版本 → 最小采样可运行 → 写指针 |
| `cancel(operationId)` | `Promise<{ok:true,cancelled:true}\|{ok:false,errorCode,cancelled:false}>` | 提交栅栏后 `too-late`；非当前事务 `stale-operation` |
| `uninstall()` | `Promise<{ok:true,partialCleanup?}\|{ok:false,errorCode}>` | `confirm("uninstall")` → 持锁 → 暂停采样并等在途采样退出 → 仅删托管目录；外部授权只删指针 |
| `test()` | `Promise<{ok:true,status,sample}\|{ok:false,errorCode}>` | 对当前运行时做一次有界探测（与周期采样共享单飞），解析后 `noteSensor` |
| `getRuntime()` | `Promise<RuntimeDescriptor \| null>`（async：首次或元数据变化时全量哈希） | sysmon 采样用；每次做 `lstat/stat` 级身份核对与版本目录封闭性检查，按 `current.json` 的 mtime/size 重读指针 |
| `probe({signal, timeoutMs})` | `Promise<ProbeResult>` | **执行 Fastfetch 的唯一入口**（§8）；同 identity 在途则并入，否则立即 `errorCode:"busy"` |
| `noteSensor(parsed)` | `void` | 记录最近一次传感器能力（sysmon 采集器与 `test()` 都调）；运行时变更时复位为 `unknown` |
| `isBusy()` / `invalidate()` / `dispose()` | — | 供热换忙态延后 / 强制重读指针并重算哈希 / 退出清理（中止在途下载、杀子进程并等退出、清定时器；不删已提交文件） |

```js
// RuntimeDescriptor（getRuntime）
{ version, source: "managed"|"external", binary: "<abs>", cwd: "<abs>", config: "<abs>",
  configGpuOnly: "<abs>", mode: "full"|"gpu-only", identity: "<sha256 前 16 位>", prefix: string[] /* Rosetta 时 ["/usr/bin/arch","-arm64"]，否则 [] */ }
// ProbeResult
{ ok: true, stdout: "<≤1MiB>", durationMs } |
{ ok: false, errorCode: "timeout"|"aborted"|"spawn-failed"|"nonzero-exit"|"output-too-large"|"busy"|"no-runtime"|"integrity-failed", durationMs }
```

`_internals` 导出纯函数与注入缝（`https`、`fs`、执行器、时钟、随机数）供离线单测：`parseCentralDirectory`/`validateEntryName`/`inspectArchive`/`extractFiles`、`downloadPinned`、`resolveTarget`、`leaseLock`、`runFastfetch`、`safeEnv`、`isElevated`、`detectExternal`。

## 6. 状态机

```text
component = absent | checking | external-found | installing | ready | failed | unsupported
sensor    = unknown | checking | available | partial | unavailable | permission-limited | error
phase     = resolving | downloading | verifying | extracting | testing | committing   （终态 done | cancelled | failed）
```

`StatusSnapshot`（IPC 原样下发，不含任何绝对路径/URL/stderr）：

```js
{ apiVersion: 1, seq: 12,                       // seq 单调递增，渲染端丢弃更旧的推送
  component, sensor, source: "managed"|"external"|null,
  version: "2.72.0"|null, pinnedVersion: "2.72.0", updateAvailable: false,
  platform: { os, arch, target, supported: true|false, reason: null|"linux-hwmon"|"unknown-platform"|"target-disabled"|"os-too-old"|"manifest-unapproved" },
  asset: { id, name, bytes }|null,              // bytes = 清单字节数（UI 展示用，不写死估算）
  elevated: null|true|false,
  operation: null|{ id, generation, kind: "install"|"update"|"reinstall"|"import", phase,
                    receivedBytes, totalBytes: number|null, cancellable: true|false, startedAt, errorCode: null|code },
  lastOperation: null|{ id, kind, phase: "done"|"cancelled"|"failed", errorCode: null|code, endedAt },
  external: [{ candidateId, label: "homebrew-arm"|"homebrew-intel"|"macports"|"program-files"|"winget"|"scoop" }],
  error: null|code }
```

- `component` 与 `sensor` 正交：组件 `ready` + 传感器 `unavailable` 是正常结果；更新/重装失败且旧版可用 → `component:"ready"` + `lastOperation.phase:"failed"`，绝不退回 `absent`。
- `updateAvailable = source 存在 && version !== pinnedVersion`。
- 渲染端本地还有一个 `component:"restart-required"`（旧 loader，见 §9），主进程不产生它。
- 错误码枚举 `ERROR_CODES`：`network-timeout`、`network-failed`、`checksum-mismatch`、`archive-invalid`、`unsupported-platform`、`architecture-mismatch`、`version-mismatch`、`execution-failed`、`permission-limited`、`cancelled`、`user-declined`、`too-late`、`stale-operation`、`busy`、`disk-space`、`read-only-path`、`integrity-failed`、`manifest-unapproved`、`not-installed`、`dependency-unavailable`（宿主 Python 运行时不可用，无法取安装锁）。

## 7. 事务

顺序：授权 → 取锁 → 读当前记录 → 建 `staging/<opId>` →（下载或导入）→ 校验整包大小与 SHA256 → 安全解压清单文件并逐文件复核 SHA256 → `--version-raw` 必须等于 pin 版本 → 最小采样（只要求进程成功且 JSON 结构合法；无温度 = `ready` + 传感器 `unavailable`）→ 写 `install.json` → **提交栅栏** → `rename(payload → versions/<ver>-<asset>)` → 原子写 `current.json` → `onRuntimeChanged("commit")` → 清 staging → 锁内把非当前版本目录移入 `trash/` 并尽力清理。

- **提交栅栏**：`install.json` 落盘后最后一次检查取消；未取消则同步置 `phase:"committing", cancellable:false` 并广播。此后 `cancel` 返回 `too-late`，UI 禁用取消并显示「正在完成安装」。
- **取消**：`downloading` 中止请求并销毁 socket；`verifying/extracting` 每块/每条目检查；`testing` 杀子进程并**等待其 `close`**（最多 3s 宽限）后才删 staging、放锁。任何失败/取消都不改 `current.json`，旧版本照常可用。
- **同步闸门**：`install`/`importZip`/`useExternal`/`uninstall` 在任何 `await`（含原生确认框）之前同步置忙；并发调用立即返回 `busy`，同一时刻最多一个原生确认框（`pollPluginRequests` 一拍可批取 8 条请求）。
- **采样屏障**：进入 `committing` 与卸载前先暂停采样并等待在途探测退出（有界 3s），保证移动/删除版本目录时没有进程占用其中文件。
- **下载器硬要求**：`https.get(url, { rejectUnauthorized: true, minVersion: "TLSv1.2" })`（免疫 `NODE_TLS_REJECT_UNAUTHORIZED=0`）；只接受单个纯数字 `Content-Length` 且必须等于清单字节数；`Content-Encoding` 存在且不是 `identity` 即拒绝；独立三域白名单，不复用 `plugin-release.cjs` 的含 GitCode/API 域清单。
- **ZIP 解析器硬要求**：必须接受三个官方包（macOS 包含 44 条 `flag_bits=0x8` Data Descriptor 条目：须支持并做中央目录 ↔ 本地头 ↔ 描述符三方大小/CRC 交叉校验）；EOCD 之后零尾字节（拒绝拼接/注释）；拒绝 ZIP64、多卷、加密、非 0/8 method；条目物理区间不得重叠；文件类型判定不依赖 `create_system`（跨值拒绝 symlink/特殊文件/SUID/SGID/reparse 位/DOS 目录位伪装）；零依赖 CRC32；异步 `createInflateRaw({ maxOutputLength })` + 流式累计双熔断；归档路径与清单逐字节精确匹配。
- **崩溃恢复**：唯一真相是 `current.json` + 其指向目录内的 `install.json`；`staging/` 永不信任、永不执行；仅持锁且无活跃事务时清理孤儿 `staging/*`、`trash/*` 与无指针引用的 `versions/*`。指针存在但目录/哈希不完整 → `component:"failed", error:"integrity-failed"`；文件被还原后（字节一致、元数据变化触发重算）`getRuntime()` 核对通过即清掉该失败态回 `ready`（只发一次状态事件），无需重装。
- **跨进程锁**：复用仓库已审计的 `runtime_lock.py --hold <locks/install.lock>`（OS advisory 锁，进程崩溃由 OS 自动释放，锁文件永久保留、绝不删除），与 `plugin-updater.cjs` 的 `acquireUpdateLock` 同款：子进程首行回 `{"locked":true}` 才进入临界区，释放时关闭 stdin 并等其退出；解释器由主桥经 `python-runtime.cjs` 解析后以 `opts.python()` 注入。解析不到 Python 即 `dependency-unavailable` fail-closed，不做纯 Node 兜底锁。等待锁有界（≤5s，超时 `busy`）。
- **Windows 文件占用**：目录 `rename`、指针 `rename`、移入 `trash` 遇 `EPERM/EBUSY` 退避重试 5 次（100/200/300/500/800ms）；卸载清理失败返回 `partialCleanup:true`，下次持锁再清。
- **外部 Fastfetch**：只检测受信任路径（darwin：`/opt/homebrew/bin`、`/usr/local/bin`、`/opt/local/bin`；win32：`%ProgramFiles%\fastfetch\`、`%LOCALAPPDATA%\Microsoft\WinGet\Links\`、`%USERPROFILE%\scoop\shims\`），不因 PATH 命中就执行；`candidateId` 是 realpath 的 opaque 哈希；授权后才执行 `--version-raw`，版本必须**精确等于** pin 版本，否则 `version-mismatch`；每次采样做 `stat` 身份核对，变化即重算哈希，不符 → `integrity-failed` 要求重新授权。绝不更新/删除外部文件。
- **卸载**：仅当 `source:"managed"` 才移动/删除版本目录；`external` 只删指针。先 `onRuntimeChanged("uninstall")` 让 sysmon 停采并等在途探测退出。

## 8. 执行边界（唯一入口 `probe` / `_internals.runFastfetch`）

- 命令行（argv 数组，`shell:false`，`windowsHide:true`）：`[<prefix>..., binary, "--config", <abs config>, "--format", "json", "--pipe", "true"]`；版本检查用 `[binary, "--version-raw"]`。不拼 shell，空格/中文路径天然安全。
- `cwd` = 运行时所在目录；`env` 白名单（严禁 `{ ...process.env }`）：POSIX `{PATH:"/usr/bin:/bin:/usr/sbin:/sbin", HOME:<运行时目录>, XDG_CONFIG_HOME:<运行时目录>, LANG:"C", LC_ALL:"C", NO_CONFIG:"1", NO_COLOR:"1"}`；Windows `{SystemRoot, WINDIR, SYSTEMDRIVE, TEMP, TMP, PATH:"<SystemRoot>\\System32;<SystemRoot>", NO_CONFIG:"1", NO_COLOR:"1"}`。剔除 `DYLD_*`、`LD_*`、`NODE_OPTIONS`、用户 PATH。
- 输出上限 `maxBuffer` 1 MiB；`timeout` 默认 3000ms（严格小于 `temp` 组外层 4000ms），安装验证阶段可用更长预算（`--version-raw` ≤ 8s、采样 ≤ 15s，首次冷启动实测 1.6s）。
- 超时或 `signal` 中止：先 `SIGTERM`，500ms 后 `SIGKILL`，**等到 `close` 才结算**（兜底定时器 `unref()`）；在途探测未退出前不放行下一个（单飞）。
- **Rosetta**：darwin 且宿主 `process.arch === "x64"` 时，一次性 `sysctl -n sysctl.proc_translated`（缓存）；为 `1` 则 `prefix = ["/usr/bin/arch","-arm64"]` 让通用二进制走原生 arm64 切片（x86_64 切片在 Apple Silicon 上慢 6 倍且多出幽灵 GPU）；`arch` 启动失败则回退直接执行。
- **Windows 提权宿主**：首次需要时 `whoami.exe /groups`（缓存）检测 `S-1-16-12288`/`S-1-16-16384`；`win32 && x64 && elevated` → `mode:"gpu-only"`（Fastfetch 的 `cpu` 模块在提权 x64 进程里会打开已存在的 PawnIO 设备并加载模块，`temp:false` 挡不住），`elevated:true` 下发，UI 文案说明未采集 CPU 的原因。检测失败按 elevated 处理（fail-closed）。
- **采样前身份核对**：`getRuntime()` 先对 `<runtimeDir>/tools/fastfetch` 到二进制的每一级做 `lstat`（任何一级是符号链接/junction 即拒），指针 `dir` 必须匹配 `^versions/[A-Za-z0-9._-]+$`；再 `lstat` 二进制（必须是常规文件）+ `stat`（size/mtimeMs/ctimeMs/ino/dev）与 `install.json`/指针记录比对，首次或元数据变化时全量 SHA256；Windows 每 60 次采样再做一次全量 SHA256。**版本目录封闭性**：每次采样 `readdir` 版本目录，出现清单外文件（如同目录旁落的 `VERSION.dll`）即拒。任一不符 → `null` + `integrity-failed`。
- **写文件**一律 `O_CREAT|O_EXCL`，POSIX 加 `O_NOFOLLOW`；删除只走 `safeRemoveManagedTree`（先 `lstat` 不跟随链接，只删 `trash/` 或指针指向的那个版本目录）。
- Gatekeeper/杀软拦截：如实报 `execution-failed`/`permission-limited`，不自动 `xattr`、不关防护。

## 9. IPC 合同

全部以 `resmon-fastfetch-` 为前缀，经既有 `resmon-` 路由进 `handleResmonRequest`，复用其首行信任门（`isMainWindowState(wc) && isLocalHostPage(wc)`）；payload 严格白名单（除 `action/requestId` 外只允许表中字段，类型/长度不符即 `{ok:false,error:"bad request"}`，零副作用）。渲染端不能传 URL、路径、版本、哈希、命令或自证的 `confirmed`。

| 动作 | 入参 | 回复 |
|---|---|---|
| `resmon-fastfetch-status` | `{}` | `{ok:true, status}` |
| `resmon-fastfetch-detect` | `{}` | `{ok:true, status}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-install` / `-update` / `-reinstall` | `{}` | 原生确认结束后 `{ok:true, operationId}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-cancel` | `{operationId: string(≤64)}` | `{ok:true, cancelled:true}` / `{ok:false, errorCode:"too-late"\|"stale-operation", cancelled:false}` |
| `resmon-fastfetch-import` | `{}` | `{ok:true, operationId}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-use-external` | `{candidateId: string(≤64)}` | `{ok:true, status}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-test` | `{}` | `{ok:true, status, sample}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-uninstall` | `{}` | `{ok:true, status}` / `{ok:false, errorCode}` |

- **推送**：主进程 `pushFastfetchTo(wc, snapshot)` → `window.__zusageFastfetch(snapshot)`，与 `pushSysmonTo` 同款信任门与 U+2028/2029 转义；阶段/状态变化立即推，下载字节进度 ≥250ms 节流。不做每窗口进度轮询（`pollPluginRequests` 聚焦 1s/失焦 5s，轮询只会堆积）。
- **入参生成**：`operationId`/`candidateId` 用 `crypto.randomBytes(16)` 的 128 位随机十六进制；`requestId` 必填并原样回显。原生确认框文案写明「安装到本机（<平台>）」——SSH 远端分栏与本地分栏共用同一本地主进程，动作始终作用于本机。账号管家切换已 `armed`（即将退出）时拒绝启动安装（`busy`）；⚡ 重启 ZCode 的放行门把 Fastfetch 安装忙态计入。
- **旧 loader 握手**：`pushPluginState` 增加 `fastfetch: 1` 能力标志；渲染端对任一动作收到 `ok === false && /^unknown (resmon )?action/` 的回复，或能力标志缺失且请求失败，即本地置 `component:"restart-required"`，全部按钮禁用并提示「请完全重启 ZCode 以启用硬件传感器组件接口」。
- **热换**：`fastfetch-manager.cjs` 进 `HOT_MAIN_MODULES` 与 `loadedHashes`；`hotReloadMainModulesOnce` 在 `fastfetchManager.isBusy()` 时整批延后；热换顺序为旧实例 `dispose()` → `purge` → `initFastfetchManager()` → `sysmonClient.invalidateGroup("temp", {clearSample:false})`；`disposePluginOnQuit()` 依次 `fastfetchManager.dispose()`、`sysmonClient.dispose()`。进程级槽位 `globalThis.__zusageFastfetchManagerSlot` 只存跨代数据（generation、在途事务句柄），新 facade 接管后递增 generation，旧代闭包的迟到回执按 `operationId + generation` 丢弃。

## 10. sysmon 接入与 V2 样本契约

- `createSysmonClient(opts)` 接受 `opts.fastfetch`（facade `{getRuntime, probe, noteSensor, status?}`，由 inject-main 以动态 getter 提供，`sysmon-client.cjs` **不得** `require("./fastfetch-manager.cjs")`）；单测经 `_internals.rcFastfetchFacade` 注入。
- `rcSampleTemperatureSystem`：`plat === "linux"` 保持 hwmon 原样；其它平台经 facade。无运行时（`getRuntime()` 为 null）时不调 `probe`：facade 有 `status()` 且 `status().error === "integrity-failed"` → `unavailable/integrity-failed`，否则 `unavailable/fastfetch-not-installed`（纯内存）。有运行时 → `probe({signal: ctx.signal, timeoutMs: 3000})`：`ok` 时 `rcFastfetchParse` → 构造样本 → `noteSensor`；失败时 `no-runtime`/`integrity-failed` → 对应 `unavailable`，`timeout`/`aborted`/`busy` → `error` 同名 reason，`spawn-failed`/`nonzero-exit`/`output-too-large` 与未知码 → `cmd-failed`，根非数组 → `parse-failed`；根合法但无读数 → `unavailable/no-sensor`。`probe` 同步抛错按 `spawn-failed` 处理。
- 新增 `invalidateGroup(group, {clearSample = true})`（仅 `RC_EXTRA_GROUPS`）：重置该组 `runState` 与 `collectorState`；`clearSample` 时删 `samples`；`stopGroup` 并递增 `extraGen[group]`；仅当已订阅且该组有需求时立即 `runExtra`，否则零定时器零进程。安装/授权/卸载成功传 `true`，热换重绑传 `false`，操作失败不调用。
- **V2 样本**（`state` 只用既有枚举，`partial` 只进 `quality`；新元数据一律放 `values`，顶层只用既有 `coverage`）：

| 情形 | 样本 |
|---|---|
| 组件未安装 | `{state:"unavailable", reason:"fastfetch-not-installed", unit:"celsius", source:"none", retryMs:600000}` |
| 运行时完整性失败 | `{state:"unavailable", reason:"integrity-failed", unit:"celsius", source:"none", retryMs:600000}` |
| 已安装、无有效读数 | `{state:"unavailable", reason:"no-sensor", unit:"celsius", source:"fastfetch", coverage:"none", retryMs:600000}` |
| CPU + GPU | `{state:"ok", quality: win32 ? "partial" : 省略, unit:"celsius", source:"fastfetch", coverage:"cpu+gpu", value:<cpu>, values:{sensors, primaryKind:"cpu", sensorKind}}` |
| 仅 CPU | `{state:"ok", quality:"partial", coverage:"cpu-only", value:<cpu>, values:{sensors, primaryKind:"cpu", sensorKind}}` |
| 仅 GPU（含提权 GPU-only） | `{state:"ok", quality:"partial", coverage:"gpu-only", value:<gpu0>, values:{sensors, primaryKind:"gpu", sensorKind}}`——**标签必须是 GPU 温度** |
| 超时/中止 | `{state:"error", reason:"timeout"\|"aborted", unit:"celsius", source:"fastfetch"}` |
| 进程失败/坏输出 | `{state:"error", reason:"cmd-failed"\|"parse-failed", unit:"celsius", source:"fastfetch"}` |
| 探测被占用 | `{state:"error", reason:"busy", unit:"celsius", source:"fastfetch"}` |

  CPU 条目名恒为 `"CPU"`（不上报机型名）；`sensorKind`：win32 为 `"acpi-or-unknown"`（CPU 读数可能是 ACPI 温区，不断言封装/核心）、darwin 为 `"smc"`（聚合读数，非逐核心）、提权 GPU-only 为 `"elevated-gpu-only"`。`values.sensors[i] = {name(≤40，去控制字符，`zuRcEsc` 再转义), c(1 位小数), cpu:true|false, kind:"cpu"|"gpu"}`，总数 ≤16；`ctx.details` 时 `detail:{sensors}`。
- **`rcFastfetchParse(stdout, platform) → ParsedTemps`**：`{ok, cpu:number|null, gpus:[{name,c}], reason:null|"parse-failed"|"empty", sensorState:"available"|"partial"|"unavailable"|"error"}`。
  - 根必须是数组；元素 `type` 大小写不敏感匹配 `cpu`/`gpu`；带 `error` 或 `result` 类型不符（CPU 非对象、GPU 非数组）的模块跳过，不影响另一模块；根为 `{"error":…}` 对象 → `parse-failed`。
  - 温度只接受 `typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150`；绝不 `Number()`/`parseFloat()`；`null`/缺键/字符串/越界一律无读数。显式数值 `0` 保留。
  - GPU 按 `(index 有限则 index 否则 Infinity, 归一化名, 原始位置)` 稳定排序；`temperature` 无效的条目剔除；同名第 2 个起加 ` #2`、` #3`；不输出 `deviceId`。
- 渲染端趋势 ring 对 `temperature:system` 记签名 `source|primaryKind`，变化即清空后再压点，不把不同设备/来源连成一条线。

## 11. UI 合同

- 入口只有一处：「资源监控」Tab 顶部卡片 `[data-zu-rc-ff-card]`。移动远控页（`zuRcMobile()`）不渲染；Linux 渲染单行只读「系统使用内置 hwmon，无需安装」；旧 loader 渲染「需重启」。
- 卡片状态表、双语文案、按钮组与可取消性以 `A04` 设计为准（`$RUN/reports/A04-ui-protocol-design.md` A.1），约束：进度条只在 `phase === "downloading" && totalBytes > 0` 时显示真实百分比，其余阶段用不定进度 + 阶段文本；`committing` 禁用取消；更新失败保留 `component:"ready"` 并显示 `lastOperation.errorCode` 文案；`checksum-mismatch` 只给「重试/导入」，没有「忽略校验」；`absent` 态显示 `<平台> · <pinnedVersion> · <asset.bytes>`，不写死估算体积。
- 卡片子树原地更新，不整块重建「资源监控」Tab、不夺走正在编辑的采样间隔输入框焦点；`aria-live="polite"` 只在阶段变化或百分比跨 10% 时播报。
- 温度 Tooltip（系统页）：`values.primaryKind === "gpu"` → 「GPU 温度」；`"cpu"` → 「CPU 温度」（`sensorKind === "acpi-or-unknown"` 副注「Fastfetch 报告值（可能为 ACPI 温区）」；`"smc"` 副注「聚合读数，非逐核心」）；既有无 `primaryKind` 的 `ok` 样本（Linux hwmon）保持「CPU 温度」；非 `ok` → 「温度」。`values.sensors` 逐设备列出。
- 未安装引导：`reason === "fastfetch-not-installed"` 时显示轻量按钮「安装传感器组件」，只做 `zuRcTipOpenSettings("resources", "[data-zu-rc-ff-card]")`（打开设置、滚动、聚焦），**不触发下载**。已安装无读数给「重新检测」（`resmon-fastfetch-test`），不催重装。
- 不修改 `zuRcRcBlock` 为设置页强开温度订阅；温度开关关闭时卡片显示「已安装，开启温度监控后采样」+ 一键开启既有指标开关。
- 新增 CSS 一律走设计 Token（`var(--zu-ui-c-<T>,var(--color-<host>,回退))`、字号用 `calc(var(--ui-font-size,14px) ± Npx)`），图标复用 `ZU_ICONS`，`check_ui_consistency.py --check` 与 `overlay-ui-token-wraps.test.cjs` 必须保持通过。

## 12. 安全必测矩阵（每条对应一条回归测试）

| 威胁 | 断言 |
|---|---|
| 哈希/大小不符、未批准清单（`approved !== true`、占位 null） | `checksum-mismatch`/`manifest-unapproved`；不解析不执行；指针不变 |
| 重定向到外站/HTTP/带 userinfo/超 5 跳、非 200、Content-Length 矛盾、超量流、空闲超时 | `network-failed`/`network-timeout`；AbortController 贯通到 socket；staging 清空 |
| Zip Slip 各变体、绝对/UNC/盘符/反斜杠/ADS/设备名/尾点尾空格、NFC+casefold 碰撞、文件目录前缀冲突、重复条目、symlink/特殊文件/reparse 位、加密、ZIP64、非 0/8 method、CRC/截断、条目/单文件/总量/压缩比超限 | 整体 `archive-invalid`，零越界写入（测试在真实临时目录断言无新文件） |
| staging 内未复核文件被执行 | 逐文件 SHA256 复核通过后才允许 `--version-raw` |
| 托管二进制/依赖被改、根被换成符号链接 | `getRuntime()` 返回 `null` + `integrity-failed` |
| 恶意 renderer 请求（URL/路径/命令/未知字段/超长/原型键）、非本地窗口、移动远控页 | 零副作用；回复不含绝对路径 |
| 双窗/双进程同时 install、cancel 与 commit 栅栏竞争、旧 op id、热换前后迟到回执 | 唯一事务；`too-late`；旧回执丢弃 |
| 断电/崩溃各步、磁盘满、Windows rename 失败 | 旧版本仍可用；未提交 staging 不被发现 |
| 外部 Fastfetch 未授权 | 不执行；授权后版本不符即拒；卸载不删外部文件 |
| Windows elevated | GPU-only 配置；不提权不装驱动 |

## 13. 性能约束

- 采样只在 `temp` 组被订阅时发生（默认 10s，下限 5s）；组件未安装纯内存返回；无订阅/总开关关/面板关/旧代 dispose 后零周期命令。
- 同一主进程同一时刻最多一个 Fastfetch 进程；周期采样与 `test` 共享单飞；安装事务与采样互斥（更新前等在途探测退出）。
- 下载/哈希/解压全程异步流式，主进程无同步大 I/O；状态推送节流 ≥250ms。
- 预算（非承诺）：单次采样 ≤3s、稳态 P95 ≤200ms（macOS arm64 实测 p50 20ms）、整机 CPU 增量 ≤0.2%。达不到时先降频/退避，不得阻塞主进程。
- 多个独立 ZCode 主进程并存时各自单飞采样（如实记入限制，不做跨进程采样 lease）。

## 14. 分发、热换、测试与 CI

- 新热模块按 `mobile-relay.cjs` 先例登记：`sync_plugin.py`（`FILES`、`RESTART_HASH_FILES`）、`release_tool.py`、`release_unpack.py`、`install.py`、`plugins/zcode-token-usage-statusbar/overlay_install.py`、`restart_notice.py`、`plugin-updater.cjs` 旧 loader 兜底清单、两份 `plugin.json` 的 `packageLayout.files`、`scripts/deploy_hot.py`、`scripts/check_all.py` 的 `SYNTAX_TARGETS`、`inject-main.cjs`（`loadedHashes`、`HOT_MAIN_MODULES`、热换分支）。改到硬编码清单的既有测试一并同步。
- 新增测试：`tests/fastfetch-manager.test.cjs`（清单/平台映射/ZIP 攻击矩阵/下载器/锁/状态机/取消/恢复/导入/外部/卸载/完整性，全部离线）、`tests/fastfetch-manager-native.test.cjs`（`ZUSAGE_FASTFETCH_REAL_ASSET=1` 门控，真实下载安装运行；未设则显式 skip 并打印原因）、`tests/sysmon-fastfetch.test.cjs`（解析器全部 fixture、采集器、`invalidateGroup`、`mkSample → packV2` 端到端 schema 锁）、`tests/overlay-resmon-fastfetch.test.cjs`（卡片状态、i18n、Tooltip、趋势切段、引导不下载、旧 loader）、`tests/inject-fastfetch.test.cjs`（白名单、payload 校验、信任门、推送、热换忙态延后、退出清理）、`tests/fastfetch-e2e.test.cjs`（端到端：inject-main 的 `sysmonBlock`/`fastfetchInitBlock` 切片装配**真实**管理器与**真实** sysmon，官方资产夹具 `importZip`、真实 `runtime_lock.py` 跨进程锁、真实二进制采样 → V2 帧 → IPC 回执；覆盖未安装零 probe、同尺寸篡改包 `checksum-mismatch`、安装/磁盘布局/逐文件 SHA256、完整性失败与还原恢复、目录封闭性、跨进程互斥、卸载、拒绝确认、无订阅零进程；全程网络硬闸 `https.get/request` 计数必须为 0；Linux（hwmon）与未启用目标自行跳过）。
- 受影响的既有测试按 A10 清单同步（不删不弱化原断言，只按新契约更新期望值）。
- CI：`.github/workflows/fastfetch-native.yml` 四格矩阵（`windows-latest`、`windows-11-arm`、`macos-15-intel`、`macos-15`）用真实安装器在临时运行目录安装官方资产并运行 `--version-raw` 与最小采样，Windows 格另跑 `Get-AuthenticodeSignature`；action 固定 SHA，`permissions: contents: read`，不缓存下载物。Windows ARM64 格首次以测试专用开关跑通后，才能把清单 `enabled` 置真。
