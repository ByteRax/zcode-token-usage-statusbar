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
  - `win32` + `process.arch === "arm64"` → `win32-arm64`，**仅当清单 `assets["win32-arm64"].enabled === true`**；该标志为真——GitHub `windows-11-arm` 原生 runner 上已用本仓安装器真实下载、安装、校验并运行通过；新增的未验证目标保持 `false`（`supported:false, reason:"target-disabled"`），只能经测试专用开关 `allowUnverifiedTargets` 放行。x64 进程跑在 ARM64 Windows 上时仍用 `win32-x64` 资产（系统 x64 模拟），不猜测真实 OS 架构。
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
| `src/overlay/06-instance-dom-and-styles.js` | `VERSION` 顺延到 `v559`（v543 ~ v553 历次被并行 PR 占用或已被主线用掉：v553 被 #621 占用、v554 ~ v558 被 #622 占用，合并 main 时再次顺延）+ 台账一行 + 必要样式（Token） | A07 |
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
  confirm: async (kind, info) => boolean,   // kind: "install"|"update"|"reinstall"|"uninstall"|"use-external"；主进程原生确认框，无 owner 窗口时返回 false。
                                            // use-external 的 info 带 realpath（只进本地模态框，绝不经 IPC 回传页面）
  pickFile: async () => string | null,      // 主进程原生「打开文件」对话框（导入 ZIP）
  python: async () => { cmd, args } | null, // 跨进程锁 helper 的解释器（主桥经 python-runtime.cjs 解析）；缺省/解析不到 → dependency-unavailable，不做纯 Node 兜底锁
  onEvent: (snapshot) => void,              // 状态变化（主桥广播给各本地窗口）
  onRuntimeChanged: (reason) => void,       // reason: "commit"|"op-failed"|"op-cancelled"|"uninstall"|"external"
                                            // → sysmon 定向失效；任何进入过采样暂停的操作结束时必发一次（失败/取消也发）
  log?,
})
```

实例方法：

| 方法 | 返回 | 说明 |
|---|---|---|
| `status()` | `StatusSnapshot`（同步、纯内存） | 见 §6；零网络、零执行 |
| `detect()` | `Promise<{ok:true,status}\|{ok:false,errorCode}>` | 只读扫描受信任外部路径的**元数据**（不执行）；单飞 + 5s 频控 |
| `install(kind)` | `Promise<{ok:true,operationId}\|{ok:false,errorCode}>` | `kind ∈ install\|update\|reinstall`；**三种 kind 都必须过 `confirm(kind)`**（拒绝 → `user-declined`，零事务）；`update`/`reinstall` 先校验 `source === "managed"` 且已安装，否则 `not-installed`、零副作用（安全审查 R2-B1） |
| `importZip()` | 同 `install` | `pickFile()` → 同一 pin 的大小/SHA256/解压/验证/提交；用户关掉对话框 → `errorCode:"user-declined"` |
| `useExternal(candidateId)` | `Promise<{ok:true,status}\|{ok:false,errorCode}>` | 仅接受 `detect()` 发现的候选 id；`confirm("use-external", {label, realpath})` → realpath 固定 → `--version-raw` 必须等于 pin 版本 → 最小采样可运行 → 写指针 |
| `cancel(operationId)` | `Promise<{ok:true,cancelled:true}\|{ok:false,errorCode,cancelled:false}>` | 提交栅栏后 `too-late`；非当前事务 `stale-operation` |
| `uninstall()` | `Promise<{ok:true,partialCleanup?}\|{ok:false,errorCode}>` | `confirm("uninstall")` → 持锁 → 暂停采样并等在途采样退出 → 仅删托管目录；外部授权只删指针 |
| `test()` | `Promise<{ok:true,status,sample}\|{ok:false,errorCode}>` | 对当前运行时做一次有界探测（与周期采样共享单飞），解析后 `noteSensor`；**只有 `parsed.ok === true` 才回 `ok:true`**——进程跑不起来或输出解析不了（Fastfetch 报错对象、非法 JSON）回 `ok:false, errorCode:"execution-failed"`，主进程不得据此作废 temp 组（第六轮审查：此前解析失败也回 `ok:true`） |
| `getRuntime()` | `Promise<RuntimeDescriptor \| null>`（async：首次或元数据变化时全量哈希） | sysmon 采样用；每次做 `lstat` 链（自 `runtimeDir` 起）、受控配置 SHA256（必须等于模块内冻结常量）、版本目录封闭性与身份核对；二进制/LICENSE 的 SHA256 与**冻结 `MANIFEST`** 交叉核对（不只信磁盘 `install.json`），按 `current.json` 的 mtime/size 重读指针；事务进行中（采样暂停）返回 `null` |
| `probe({signal, timeoutMs})` | `Promise<ProbeResult>` | **执行 Fastfetch 的唯一入口**（§8）；同 identity 在途则并入，否则立即 `errorCode:"busy"` |
| `noteSensor(parsed)` | `void` | 记录最近一次传感器能力（sysmon 采集器与 `test()` 都调）；**只在状态变化时**广播一次（相同状态的每拍不推帧，功能审查 R3 NF-6）；运行时变更时复位为 `unknown` |
| `isBusy()` / `invalidate()` / `dispose()` | — | 供热换忙态延后 / 强制重读指针并重算哈希 / 退出清理（中止在途下载、杀子进程并等退出、清定时器；不删已提交文件）。**销毁后一律 fail-closed**（功能审查 R3 NF-2、第四轮复核 R4-1 / R4-M2）：全部公开入口（`install`/`importZip`/`useExternal`/`uninstall`/`detect`）在已销毁实例上直接返回 `cancelled`——不弹原生确认框 / 文件选择框、不取锁、不建目录、不起子进程；停在原生对话框的入口即使随后收到确认也返回 `cancelled`；原生确认之后的执行体（`useExternal`/`uninstall` 与安装事务一样）登记为在途事务（`_waitForIdle()` 可等），`dispose()` 等它收尾、放锁之后才返回；执行体每次 `await` 恢复后复检「已销毁或已中止」，命中即在下一次写盘 / 起进程之前以 `cancelled` 退出（卸载停在采样栅栏或读指针期间被销毁 → 指针与版本目录原样保留）；`useExternal`/`uninstall` 挂 `AbortController`，销毁即中止验证且不落指针；`probe()` 的 `signal` 与实例生命周期 signal 合并，销毁立即杀在途探测子进程；销毁后不再触发 `onRuntimeChanged`、不恢复采样，`getRuntime()`/`probe()`/`detect()` 分别返回 `null` / 失败 / `cancelled` |

```js
// RuntimeDescriptor（getRuntime）
{ version, source: "managed"|"external", binary: "<abs>", cwd: "<abs>", config: "<abs>",
  configGpuOnly: "<abs>", mode: "full"|"gpu-only", identity: "<sha256 前 16 位>", prefix: string[] /* Rosetta 时 ["/usr/bin/arch","-arm64"]，否则 [] */ }
// ProbeResult
{ ok: true, stdout: "<≤1MiB>", durationMs } |
{ ok: false, errorCode: "timeout"|"aborted"|"spawn-failed"|"nonzero-exit"|"output-too-large"|"busy"|"no-runtime"|"integrity-failed", durationMs }
```

`_internals` 导出纯函数与注入缝供离线单测：`validateManifest`、`resolveTarget`、`crc32`/`crc32Update`、`validateEntryName`、`parseCentralDirectory`、`inspectArchive`、`extractFiles`、`downloadPinned`、`acquireInstallLock`、`runFastfetch`、`safeEnv`、`isElevated`、`isRosettaTranslated`、`detectExternal`、`safeRemoveManagedTree`、`writeExclusiveFile`、`copyRegularFileExclusive`。

## 6. 状态机

```text
component = absent | external-found | installing | ready | failed | unsupported | uninstalling | authorizing
            // uninstalling / authorizing 是瞬态：卸载或外部授权在原生确认通过后、文件操作/验证期间；失败时恢复进入前的值
sensor    = unknown | checking | available | partial | unavailable | permission-limited | error
phase     = resolving | downloading | verifying | extracting | testing | committing   （终态 done | cancelled | failed）
```

`StatusSnapshot`（IPC 原样下发，不含任何绝对路径/URL/stderr）：

```js
{ apiVersion: 1, seq: 12,                       // seq 跨热换单调递增（计数器存共享槽，新实例不归零），渲染端丢弃 seq 不更新的推送
  component, sensor, source: "managed"|"external"|null,
  version: "2.72.0"|null, pinnedVersion: "2.72.0", updateAvailable: false,
  platform: { os, arch, target, supported: true|false, reason: null|"linux-hwmon"|"unknown-platform"|"target-disabled"|"os-too-old"|"manifest-unapproved" },
  asset: { id, name, bytes }|null,              // bytes = 清单字节数（UI 展示用，不写死估算）
  elevated: null|true|false,
  operation: null|{ id, generation, kind: "install"|"update"|"reinstall"|"import", phase,
                    receivedBytes, totalBytes: number|null, cancellable: true|false, startedAt, errorCode: null|code,
                    attempts?: number },                      // 下载阶段可选：当前尝试次数（≥1），旧浮层不读也不出错——热文件可能先于冷文件部署
  lastOperation: null|{ id, kind, phase: "done"|"cancelled"|"failed", errorCode: null|code, endedAt },
  external: [{ candidateId, label: "homebrew-arm"|"homebrew-intel"|"macports"|"program-files"|"winget"|"scoop" }],
  error: null|code }
```

- `component` 与 `sensor` 正交：组件 `ready` + 传感器 `unavailable` 是正常结果；更新/重装失败且旧版可用 → `component:"ready"` + `lastOperation.phase:"failed"`，绝不退回 `absent`。例外：事务期间指针已被外部删除（`getRuntime()` 已把 `source` 同步为空）时，事务失败/取消不再凭进入时的快照恢复 `ready`——失败落 `failed` + 对应错误码（`source:null`），取消落 `absent`/`external-found`；否则会留下 `component:"ready" + source:null` 的半截状态，采样永久 `busy`、卸载与重装都报 `not-installed`（第四轮复核 R4-2）。
- **已安装态执行 `update`/`reinstall`/`import` 期间 `component` 保持 `ready`**（旧版仍可采样），进度、阶段、字节与取消全部体现在 `operation` 对象上；渲染端把「`operation` 非空」视为活跃操作，与 `component` 取值无关。
- 取消：事务被取消后 `component` 回进入事务前的状态——已安装回 `ready`、从未安装回 `absent`/`external-found`、进入前是 `failed`（如完整性异常）则保持原失败态与错误码（否则会得到挂着旧 `source` 的 `absent`，功能审查 R3 状态边角）；`lastOperation.phase:"cancelled"`；界面据 `lastOperation.phase === "cancelled" && !operation` 给「已取消」反馈（多窗口都收得到）。
- 其它状态边角：`external-found` 下再次 `detect()` 没有候选即回 `absent`；`current.json` 被外部删除（`lstat` 报 `ENOENT`）时下一次 `getRuntime()` 把状态面同步为 `absent` 并清空候选快照（不让卡片停在「已安装」而采样说未安装）；`lstat` 报其它错误（如 `EACCES`）按 `integrity-failed` 处理，绝不清空状态面。
- **状态面只在运行时校验全部通过后才跟上指针**（第四轮复核 R4-m1）：`getRuntime()` 读取/校验中途作废（`stale()`，见 §7）或失败的读取不改 `source`/`version`/`component`；`schemaVersion === 1` 但 `source` 不是 `managed`/`external` 的畸形指针同样落 `failed` + `integrity-failed`，不静默返回 `null`（否则采样面停在「有运行时却永远 busy」，第四轮复核 R4-2）。
- `detect()` 不产生全局 `checking`（避免多窗闪烁）：检测中的按钮禁用是发起窗口的本地态。
- `updateAvailable = source 存在 && version !== pinnedVersion`。
- 渲染端本地还有一个 `component:"restart-required"`（旧 loader，见 §9），主进程不产生它。
- 错误码枚举 `ERROR_CODES`：`network-timeout`、`network-failed`、`checksum-mismatch`、`archive-invalid`、`unsupported-platform`、`architecture-mismatch`、`version-mismatch`、`execution-failed`、`permission-limited`、`cancelled`、`user-declined`、`too-late`、`stale-operation`、`busy`、`disk-space`、`read-only-path`、`integrity-failed`、`manifest-unapproved`、`not-installed`、`dependency-unavailable`（宿主 Python 运行时不可用，无法取安装锁）。

## 7. 事务

顺序：授权（`install`/`update`/`reinstall`/`import` 都要原生确认，`update`/`reinstall` 还要先已安装）→ 取锁 → 校验受管目录链 → 读当前记录 → 建 `staging/<opId>` →（下载或导入）→ 校验整包大小与 SHA256 → 安全解压清单文件并逐文件复核 SHA256 → `--version-raw` 必须等于 pin 版本 → 最小采样（只要求进程成功且 JSON 结构合法；无温度 = `ready` + 传感器 `unavailable`）→ 写 `install.json` → **提交栅栏** → `rename(payload → versions/<ver>-<asset>)` → 原子写 `current.json` → `onRuntimeChanged("commit")` → 清 staging → 锁内把非当前版本目录移入 `trash/` 并尽力清理。

- **相位显示**：在线下载把大小与 SHA256 校验做在下载流内，相位为 `downloading → extracting`，不单独经过 `verifying`；导入包先 `verifying`（复制到 staging 独占副本后再复核）再 `extracting`。
- **事务结束**：`done` 走 `onRuntimeChanged("commit")`；`failed`/`cancelled` 同样各发一次 `onRuntimeChanged("op-failed"|"op-cancelled")`，主进程一律清掉 temp 组样本并立即重探，不区分事务走到了哪一步。必须重探的场景是提交栅栏窗口内采到的那一拍「运行时暂不可用」样本（不清会以 600s 退避卡住，安全/功能审查 R2-F1）；事务在进入栅栏前就失败或取消（取锁被他进程占用、等锁期间取消）时运行时并未改动，这一次重探只是多花一次探测。已销毁的实例两者都不再发（`onRuntimeChanged` 经 `isCurrentGeneration()` 守卫）。
- **跨 `await` 一致性（功能审查 R3 NF-1）**：模块内 `runtimeEpoch` 在 `commit`、外部授权成功、`uninstall` 与 `dispose()` 时递增。`getRuntime()` 入口记下当时的 epoch；任何一次 `await` 恢复后若 `disposed`、`samplingPaused` 或 epoch 已变，这次读取即视为过期——静默返回 `null`，**不写状态、不清缓存**（否则卸载后会把 `absent` 覆写成「完整性异常」）。`probe()` 在 `await getRuntime()` 之后复检 `disposed || samplingPaused`，命中即返回 `busy`，栅栏之后不再起进程。算完哈希写 `cachedIdentityMeta` 与调用提权 / Rosetta 探测之前同样先判 `stale()`（第四轮复核 R4-6 / R4-m1）。
- **受管目录链**（安全审查 R2-B2）：任何写入、删除、执行之前，自 `runtimeDir` 起逐级校验 `tools`、`tools/fastfetch`、`staging`、`versions`、`trash`、`locks` 及外部配置所在目录——逐级 `lstat` 必须是真目录且不是符号链接/junction，并用异步 `realpath` 确认真路径落在 `runtimeDir` 之内（win32 忽略大小写）；任一级不符即拒绝操作且不删任何东西。`safeRemoveManagedTree` 删除前对 `runtimeDir → allowedParentDir` 做同样的整链校验。已知约束：`runtimeDir` 自身（`~/.zcode/zcode-token-usage-statusbar` 这最后一级）若是符号链接，安装/卸载/授权一律按 `integrity-failed` 拒绝——这是有意的保守失败，不做「跟到真路径再继续」的放行；其上级目录是否为符号链接不在此限（校验只看最后一级及其下级）。
- **提交栅栏**：`install.json` 落盘后最后一次检查取消；未取消则同步置 `phase:"committing", cancellable:false` 并广播。此后 `cancel` 返回 `too-late`，UI 禁用取消并显示「正在完成安装」。
- **取消**：`downloading` 中止请求并销毁 socket；`verifying/extracting` 每块/每条目检查（导入复制把事务 `signal` 透传进复制循环，建完 staging 先看一眼中止/销毁再开始复制，中止即以 `cancelled` 收尾，第四轮复核 R4-M2）；`testing` 杀子进程并**等待其 `close`**（最多 3s 宽限）后才删 staging、放锁。任何失败/取消都不改 `current.json`，旧版本照常可用。
- **同步闸门**：`install`/`importZip`/`useExternal`/`uninstall` 在任何 `await`（含原生确认框）之前同步置忙；并发调用立即返回 `busy`，同一时刻最多一个原生确认框（`pollPluginRequests` 一拍可批取 8 条请求）。
- **采样屏障**：进入 `committing`、卸载与外部授权前先暂停采样并等待在途探测退出（有界 `PROBE_BARRIER_TIMEOUT_MS = 4000ms`，必须大于探测寿命 3000ms + SIGKILL 宽限 500ms；探测子进程无视 kill 时也会按时放行，功能审查 R3 NF-3 / 第四轮复核 R4-5），保证移动/删除版本目录时没有进程占用其中文件。
- **下载器硬要求**：`https.get(url, { rejectUnauthorized: true, minVersion: "TLSv1.2" })`（免疫 `NODE_TLS_REJECT_UNAUTHORIZED=0`）；只接受单个纯数字 `Content-Length` 且必须等于清单字节数；`Content-Encoding` 存在且不是 `identity` 即拒绝；独立三域白名单，不复用 `plugin-release.cjs` 的含 GitCode/API 域清单。
- **下载有界重试（仅瞬时、幂等失败，2026-12-04）**：`downloadPinned` 内部只对**瞬时**失败重试——连接被重置 / 超时（idle / total）/ 连接被拒 / socket hang up / HTTP 5xx / 429 / 响应流中途截断（`res.complete === false`）；**确定性失败绝不重试**：`checksum-mismatch`、压缩包非法、404 等其它 4xx、重定向越界与 URL 校验失败、`Content-Length` 矛盾、`Content-Encoding` 违规、超量流、本地文件错误（`mapFsError`）、取消。最多再试 2 次（共 3 次尝试），退避 1s、3s（±30% 抖动），退避总预算 `DOWNLOAD_RETRY_BACKOFF_BUDGET_MS = 8000`——预算耗尽即不再等待重试（每次尝试自身仍受 `totalTimeoutMs`/`idleTimeoutMs` 约束，最坏等待有界，不把无界放大带进事务）。每次重试先丢弃残缺的临时文件（`unlink` 尽力而为，删不掉时下一次尝试按既有 `wx` 独占创建失败如实上报）再从头下载；尊重既有取消 / `AbortSignal`：退避等待中被取消立即按 `cancelled` 结算、不再发起新请求。结果对象带 `attempts`（实际尝试次数 ≥1），可选 `onAttempt(n)` 回调；事务把 `attempts` 写进 `operation.attempts`（§6 可选字段，旧浮层不读也不出错）。重试参数（`retryDelaysMs` 等）可经 opts 注入，离线测试据此加速，不真实等待退避。文案如实（§11）：说明已自动重试仍失败、并指向「导入官方 ZIP」（同 SHA256 校验）替代路径——本机实测失败场景（系统代理常关、Node 不读系统代理，直连 GitHub 被打断）属瞬时网络错误，重试有价值但不承诺治本。
- **ZIP 解析器硬要求**：必须接受三个官方包（macOS 包含 44 条 `flag_bits=0x8` Data Descriptor 条目：须支持并做中央目录 ↔ 本地头 ↔ 描述符三方大小/CRC 交叉校验）；EOCD 之后零尾字节（拒绝拼接/注释）；拒绝 ZIP64、多卷、加密、非 0/8 method；条目物理区间首尾相接（不重叠、条目之间与末条目到中央目录之间都不夹带字节，安全审查 R3-m1）；文件类型判定不依赖 `create_system`（跨值拒绝 symlink/特殊文件/SUID/SGID/sticky/reparse 位/DOS 目录位与卷标伪装）；中央目录必须紧贴 EOCD（`cdOffset + cdSize === eocdOffset`）、首条目本地头偏移必须为 0（0 条目归档的中央目录偏移同样必须为 0——空归档也不许带前置字节，第四轮复核 R4-m2；拒绝前置 SFX/polyglot）、循环结束位置必须等于 `cdOffset + cdSize`；flags 只允许 bit3（Data Descriptor）与 bit11（UTF-8），Data Descriptor 条目的本地头 crc/size 必须全 0；文件名拒绝 `<>"|?*`、C1 控制字符与 `COM/LPT`（含上标数字）设备名，并以严格 UTF-8 解码（安全审查 R2-M3）；零依赖 CRC32；异步 `createInflateRaw({ maxOutputLength })` + 流式累计双熔断；归档路径与清单逐字节精确匹配。
- **崩溃恢复**：唯一真相是 `current.json` + 其指向目录内的 `install.json`；`staging/` 永不信任、永不执行；仅持锁且无活跃事务时清理孤儿 `staging/*`、`trash/*` 与无指针引用的 `versions/*`。指针存在但目录/哈希不完整 → `component:"failed", error:"integrity-failed"`；文件被还原后（字节一致、元数据变化触发重算）`getRuntime()` 核对通过即清掉该失败态回 `ready`（只发一次状态事件），无需重装。失败态下只要磁盘上的运行时校验通过、且确实有过运行时（`source` 非空，「完整性异常 → 重试安装失败 → 文件被还原」这类失败记录还挂着的情况同理）同样回到 `ready`，失败记录留在 `lastOperation`——状态面不得与采样面长期分裂（第四轮复核 R4-3）。
- **跨进程锁**：复用仓库已审计的 `runtime_lock.py --hold <locks/install.lock>`（OS advisory 锁，进程崩溃由 OS 自动释放，锁文件永久保留、绝不删除），与 `plugin-updater.cjs` 的 `acquireUpdateLock` 同款：子进程首行回 `{"locked":true}` 才进入临界区（等就绪行的上限 10s，与更新锁一致——Windows 上解释器首次冷启动实测 3.5s 以上），释放时关闭 stdin 并等其退出；解释器由主桥经 `python-runtime.cjs` 解析后以 `opts.python()` 注入。解释器映射为 `{cmd, args}`（只带一份前缀参数；`py -3` 等启动器形态不得重复展开）。解析不到 Python 即 `dependency-unavailable` fail-closed，不做纯 Node 兜底锁。helper 非阻塞取锁（`file_lock(timeout=0)`）：被其它进程持有立即回 `{"locked":false}` → `busy`；helper 10s 内无应答（解释器缺失或挂死）→ `dependency-unavailable` 并杀掉子进程；等就绪行期间事务被取消 / 实例被销毁 → 立即杀掉 helper（3s 内仍未退出补 `SIGKILL`，与放锁同款宽限；helper 自己已退出或根本没起来时不杀、不挂兜底）并按 `cancelled` 结算（取锁函数接事务的 `AbortSignal`；安装、授权、卸载三个入口同款，用户取消不记成 `dependency-unavailable`；拿到裁决后监听即解绑，事务中途的取消走事务自己的放锁路径）。
- **Windows 文件占用**：目录 `rename`、指针 `rename`、移入 `trash` 遇 `EPERM/EBUSY` 退避重试 5 次（100/200/300/500/800ms）；卸载清理失败返回 `partialCleanup:true`，下次持锁再清。
- **运行根路径长度（Windows，2026-12-04 实测 Fastfetch 2.72.0）**：官方 Windows 包不是 long-path-aware——`--config` 路径达到 260 字符即 `fopen` 失败，按「找不到配置」退出（exit 414）；相对写法（按 `cwd` 展开）同样受限，只有 `\\?\` 前缀可用。导入事务把配置写在 `tools\fastfetch\staging\<32 位 opId>\payload\` 下，是全流程最长的一处（比运行根长 84 字符，GPU 配置再长 4），所以运行根深到 176 字符（提权宿主 172）时安装/导入在 `testing` 相位按 `execution-failed` 失败，旧版本不受影响；提交后的版本目录短 14 字符，采样不受这一处影响。默认运行根远在限内，管理器不做 `\\?\` 改写（它自己的文件操作经 Node 支持长路径，只有 Fastfetch 子进程这一跳受限，且二进制启动路径只比配置路径短 4 字符——要支持得连启动路径一起改，不值得）。`tests/fastfetch-e2e.test.cjs` A05 的运行根长度按临时根实际长度折算到约 160 字符，并显式断言最长配置路径留在 `MAX_PATH` 之内：写死重复次数曾让夹具恰好搭在 259/260 边界上，随 `TEMP` 是长写法还是 8.3 短写法翻红翻绿（本机全量套件经 `clean.sh` 启动时恒红、单独跑恒绿的真因）。
- **外部 Fastfetch**：只检测受信任路径（darwin：`/opt/homebrew/bin`、`/usr/local/bin`、`/opt/local/bin`；win32：`%ProgramFiles%\fastfetch\`、`%LOCALAPPDATA%\Microsoft\WinGet\Links\`、`%USERPROFILE%\scoop\shims\`），不因 PATH 命中就执行；POSIX 下 realpath 文件及其自根向下的每一级祖先目录必须非全局可写（`mode & 0o002 === 0`）且属主为当前 uid 或 root，`/tmp`、`/var/tmp` 下的一律不进候选；根目录 `/` 本身必须非全局可写且属主为 root；win32 只认带盘符根的绝对路径（`C:\` / `C:/`）——无盘符根相对（`\foo`、`/foo`）、盘符相对（`C:foo`）与盘符冒号之后还有冒号的备用数据流写法一律不接受（第五轮安全复核 R5-m1 与加固建议）（安全审查 R2-M4 / 第四轮复核 R4-M1）；`candidateId` 是 realpath 的 opaque 哈希；授权后才执行 `--version-raw`，版本必须**精确等于** pin 版本，否则 `version-mismatch`；持锁后重算的 realpath 必须等于确认框里展示的那一个（对话框期间候选被换成别的真路径 → `integrity-failed`，功能审查 R3 NF-5）；每次采样做 `stat` 身份核对，变化即重算哈希，不符 → `integrity-failed` 要求重新授权；授权时的条件每次采样都要继续成立，否则 `integrity-failed`（安全审查 R3-M1 / 第四轮复核 R4-M1：伪造的 `current.json` 不能把临时目录或任意全局可写位置里的二进制变成外部运行时，也不能靠路径变形绕过）：版本等于 pin；真路径是**规范的绝对路径**——不是 UNC / 设备路径（`\\`、`//`、`\/`、`/\` 四种双分隔符开头与 `\\?\UNC\`、`\??\`、`\\.\` 等 NT 前缀都算，含 NUL 即拒），且 `realpath(ptr.realpath) === ptr.realpath`（win32 忽略大小写；`/./`、`..`、相对段、中间目录符号链接这些变形写法一律不接受，不先规范化再比较）；`isSafeExternalTarget` 仍为真——文件与自根向下的每一级祖先都是真实目录/常规文件、非符号链接、没有不带 sticky 位的全局可写位、属主为当前 uid 或 root，且不在 `/tmp`、`/var/tmp`、`/private/tmp`、`/private/var/tmp` 之下；win32 至少拒绝 UNC/设备路径、非绝对路径、非规范路径与非常规文件。`detectExternal` 按 Windows 规则拼接候选，UNC / 设备路径 / 相对候选不 `stat` 不解析；`useExternal` 对此类候选不进确认框。绝不更新/删除外部文件。
- **卸载**：仅当 `source:"managed"` 才移动/删除版本目录；`external` 只删指针。确认通过并持锁后置瞬态 `component:"uninstalling"` 并推送，先让 sysmon 停采并等在途探测退出，成功后再 `onRuntimeChanged("uninstall")`；失败/被拒恢复进入前的 `component`，已进入过采样暂停的补发一次 `onRuntimeChanged("op-failed")`。
- **外部授权**：确认通过并持锁后置瞬态 `component:"authorizing"` 并推送（验证最长约 23s）；失败恢复进入前的 `component`，已进入过采样暂停的补发一次 `onRuntimeChanged("op-failed")`。

## 8. 执行边界（唯一入口 `probe` / `_internals.runFastfetch`）

- 命令行（argv 数组，`shell:false`，`windowsHide:true`）：`[<prefix>..., binary, "--config", <abs config>, "--format", "json", "--pipe", "true"]`；版本检查用 `[binary, "--version-raw"]`。不拼 shell，空格/中文路径天然安全。
- `cwd` = 运行时所在目录；`env` 白名单（严禁 `{ ...process.env }`）：POSIX `{PATH:"/usr/bin:/bin:/usr/sbin:/sbin", HOME:<运行时目录>, XDG_CONFIG_HOME:<运行时目录>, LANG:"C", LC_ALL:"C", NO_CONFIG:"1", NO_COLOR:"1"}`；Windows `{SystemRoot, WINDIR, SYSTEMDRIVE, TEMP, TMP, PATH:"<SystemRoot>\\System32;<SystemRoot>", NO_CONFIG:"1", NO_COLOR:"1"}`。剔除 `DYLD_*`、`LD_*`、`NODE_OPTIONS`、用户 PATH。
- 输出上限 `maxBuffer` 1 MiB；`timeout` 默认 3000ms（严格小于 `temp` 组外层 4000ms），安装验证阶段可用更长预算（`--version-raw` ≤ 8s、采样 ≤ 15s，首次冷启动实测 1.6s）。
- 超时或 `signal` 中止：先 `SIGTERM`，500ms 后 `SIGKILL`，**等到 `close` 才结算**（兜底定时器 `unref()`）；在途探测未退出前不放行下一个（单飞）。`probe()` 的 `signal` 与实例生命周期 signal 合并（`AbortSignal.any`，老运行时手工转发并在结束时解绑）：`dispose()` 立即中止在途探测，热换 / 退出时旧实例的探测不会和新实例的短暂并发（第四轮复核 R4-6）。
- **Rosetta**：darwin 且宿主 `process.arch === "x64"` 时，一次性 `sysctl -n sysctl.proc_translated`（缓存）；为 `1` 则 `prefix = ["/usr/bin/arch","-arm64"]` 让通用二进制走原生 arm64 切片（x86_64 切片在 Apple Silicon 上慢 6 倍且多出幽灵 GPU）；`arch` 启动失败则回退直接执行。
- **Windows 提权宿主**：首次需要时以固定绝对路径 `<SystemRoot>\System32\whoami.exe /groups`（`SystemRoot` 先做格式校验，不合法回退 `C:\Windows`；显式受控 `env` 与 `cwd`，不按搜索路径解析，安全审查 R2-M1）检测 `S-1-16-12288`/`S-1-16-16384`；`win32 && x64 && elevated` → `mode:"gpu-only"`（Fastfetch 的 `cpu` 模块在提权 x64 进程里会打开已存在的 PawnIO 设备并加载模块，`temp:false` 挡不住），`elevated:true` 下发，UI 文案说明未采集 CPU 的原因。检测失败按 elevated 处理（fail-closed）。
- **采样前身份核对**：`getRuntime()` 先自 `runtimeDir` 起对 `tools → fastfetch → versions → <版本目录> → 二进制` 的每一级做 `lstat`（任何一级是符号链接/junction 即拒），`current.json`、`install.json`、`sensor-config.json`、`sensor-config-gpu.json` 也逐个 `lstat` 必须是常规文件；指针 `dir` 必须匹配 `^versions/[A-Za-z0-9._-]+$`。**受控配置每拍核对**：两份配置内容的 SHA256 必须等于模块内冻结常量 `SENSOR_CONFIG_FULL`/`SENSOR_CONFIG_GPU`（Fastfetch 的 `command` 模块可执行任意命令，配置被改即 RCE，安全审查 R2-B3）。**信任根锚定冻结清单**：`install.json` 记录的二进制与 LICENSE 哈希必须等于 `MANIFEST.assets[assetId].runtimeFiles` 的冻结值，`ptr.version !== MANIFEST.version` 即拒——磁盘上可写的 `install.json` 不能自证。再 `lstat` 二进制（必须是常规文件）+ `stat`（size/mtimeMs/ctimeMs/ino/dev）与记录比对，首次或元数据变化时全量 SHA256；Windows 每 60 次采样再做一次全量 SHA256。**版本目录封闭性**：每次采样 `readdir` 版本目录，出现清单外文件（如同目录旁落的 `VERSION.dll`）即拒。任一不符 → `null` + `integrity-failed`，零进程。
- **写文件**一律 `O_CREAT|O_EXCL`，POSIX 加 `O_NOFOLLOW`，写后 `fsync` 再 `rename`（外部配置与指针同款）；删除只走 `safeRemoveManagedTree`（先做 §7 受管目录链整链校验，再 `lstat` 不跟随链接，只删 `trash/` 或指针指向的那个版本目录）。
- **导入路径**：任何文件系统调用之前先拒绝 Windows UNC（`\\…`、`//…`、`\/…`、`/\…` 四种双分隔符开头，`\\?\UNC\`、`\??\` 等 NT 前缀——含单斜杠开头的混合分隔符变体 `\??/UNC/`、`/??\UNC\`、`\./pipe/`）、设备路径（`\\.\`）与含 NUL 的路径——`archive-invalid`（防 SMB 出站泄露 NTLMv2，安全审查 R2-M2 / 第四轮复核 R4-M1）；复制循环逐块检查事务 `signal`，中止即 `cancelled`；POSIX 以 `O_NOFOLLOW` 打开并对同一句柄 `fstat` 复核常规文件与精确尺寸，拷贝上限就是清单字节数。
- Gatekeeper/杀软拦截：如实报 `execution-failed`/`permission-limited`，不自动 `xattr`、不关防护。

## 9. IPC 合同

全部以 `resmon-fastfetch-` 为前缀，经既有 `resmon-` 路由进 `handleResmonRequest`，复用其首行信任门（`isMainWindowState(wc) && isLocalHostPage(wc)`）；payload 严格白名单（除 `action/requestId` 外只允许表中字段，类型/长度不符即 `{ok:false,error:"bad request"}`，零副作用）。渲染端不能传 URL、路径、版本、哈希、命令或自证的 `confirmed`。

| 动作 | 入参 | 回复 |
|---|---|---|
| `resmon-fastfetch-status` | `{}` | `{ok:true, status}` |
| `resmon-fastfetch-detect` | `{}` | `{ok:true, status}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-install` / `-update` / `-reinstall` | `{}` | 原生确认结束后 `{ok:true, operationId}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-cancel` | `{operationId: string}`（严格 `^[0-9a-f]{32}$`） | `{ok:true, cancelled:true}` / `{ok:false, errorCode:"too-late"\|"stale-operation", cancelled:false}` |
| `resmon-fastfetch-import` | `{}` | `{ok:true, operationId}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-use-external` | `{candidateId: string}`（严格 `^[0-9a-f]{32}$`） | `{ok:true, status}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-test` | `{}` | `{ok:true, status, sample}` / `{ok:false, errorCode}` |
| `resmon-fastfetch-uninstall` | `{}` | `{ok:true, status}` / `{ok:false, errorCode}` |

- **重新检测后立即重采**：`resmon-fastfetch-test` 成功（拿到真实读数）时主进程调 `sysmonClient.invalidateGroup("temp", {clearSample:false})`，让 temp 组立刻重采——首拍 `no-sensor` 留下的 600s 退避不得把「重新检测」的结果挡在 Tooltip 之外（第四轮复核 R4-4）；失败不触发。
- **推送**：主进程 `pushFastfetchTo(wc, snapshot)` → `window.__zusageFastfetch(snapshot)`，与 `pushSysmonTo` 同款信任门与 U+2028/2029 转义；阶段/状态变化立即推，下载字节进度 ≥250ms 节流。不做每窗口进度轮询（`pollPluginRequests` 聚焦 1s/失焦 5s，轮询只会堆积）。
- **入参生成**：`operationId`/`candidateId` 用 `crypto.randomBytes(16)` 的 128 位随机十六进制；`requestId` 必填并原样回显。原生确认框覆盖 install/update/reinstall/uninstall/use-external 全部交互动作，默认键与取消键恒为 0（回车/关闭即取消）；use-external 框在本地展示该候选的 realpath（主进程专属信息，不经 IPC 回传）。主进程对话框文案目前固定中文（与账号管家回执同款边界）。文案写明「安装到本机（<平台>）」——SSH 远端分栏与本地分栏共用同一本地主进程，动作始终作用于本机。账号管家切换已 `armed`（即将退出）时拒绝启动安装（`busy`）；⚡ 重启 ZCode 的放行门把 Fastfetch 安装忙态计入。
- **旧 loader 握手**：`pushPluginState` 增加 `fastfetch: 1` 能力标志；渲染端对任一动作收到 `ok === false && /^unknown (resmon )?action/` 的回复，或能力标志缺失且请求失败，即本地置 `component:"restart-required"`，全部按钮禁用并提示「请完全重启 ZCode 以启用硬件传感器组件接口」。
- **热换**：`fastfetch-manager.cjs` 进 `HOT_MAIN_MODULES` 与 `loadedHashes`；`hotReloadMainModulesOnce` 在 `fastfetchManager.isBusy()` 时整批延后；热换顺序为旧实例 `dispose()`（**`await` 其结算**：`dispose()` 已立即中止在途探测的子进程并等它退出，新实例的首拍不会和正在退出的旧进程短暂并发，兑现 §8 的承诺）→ `purge` → `initFastfetchManager()` → `sysmonClient.invalidateGroup("temp", {clearSample:false})`；应用已开始退出（`shuttingDown`）后热换入口直接返回、什么都不换（退出链之后轮询定时器仍可能跳一拍）；等待期间才开始退出的同样不再重建，本轮不记 mtime、不销账；这段等待之后更新链若已转入忙态，只推迟更新器组——其余已换入的照常结算（部分成功、不销账、返回 `true`），下一轮由入口的忙态门继续把关到空闲；`disposePluginOnQuit()` 依次 `fastfetchManager.dispose()`、`sysmonClient.dispose()`。进程级槽位 `globalThis.__zusageFastfetchManagerSlot` 只存跨代数据：`generation`（新实例接管时递增，旧实例 `isCurrentGeneration()` 变 false、迟到回执作废）与 `seq` 计数器（新实例延续递增、不归零，否则渲染端按「seq 不更新」丢弃热换后的全部推送——安全/界面审查 R2-B2）。

## 10. sysmon 接入与 V2 样本契约

- `createSysmonClient(opts)` 接受 `opts.fastfetch`（facade `{getRuntime, probe, noteSensor, status?}`，由 inject-main 以动态 getter 提供，`sysmon-client.cjs` **不得** `require("./fastfetch-manager.cjs")`）；单测经 `_internals.rcFastfetchFacade` 注入。
- `rcSampleTemperatureSystem`：`plat === "linux"` 保持 hwmon 原样；其它平台经 facade。无运行时（`getRuntime()` 为 null）时不调 `probe`：facade 有 `status()` 且 `status().operation` 非空（安装/卸载/授权事务进行中，运行时只是被暂停）→ `error/busy`（短指数退避，不带 600s `retryMs`）；`status().source` 非空或 `component === "ready"` 时的 null 属于瞬态（读取跨越了提交/卸载栅栏）→ 同样 `error/busy`，只有从未有过运行时才是 `fastfetch-not-installed`（manager 的 `probe()` 同口径映射 `no-runtime`/`busy`）；`status().error === "integrity-failed"` → `unavailable/integrity-failed`；否则 `unavailable/fastfetch-not-installed`（纯内存）。有运行时 → `probe({signal: ctx.signal, timeoutMs: 3000})`：`ok` 时 `rcFastfetchParse` → 构造样本 → `noteSensor`；失败时 `no-runtime`/`integrity-failed` → 对应 `unavailable`，`timeout`/`aborted`/`busy` → `error` 同名 reason，`spawn-failed`/`nonzero-exit`/`output-too-large` 与未知码 → `cmd-failed`，根非数组 → `parse-failed`；根合法但无读数 → `unavailable/no-sensor`。`probe` 同步抛错按 `spawn-failed` 处理。
- 新增 `invalidateGroup(group, {clearSample = true})`（仅 `RC_EXTRA_GROUPS`）：重置该组 `runState` 与 `collectorState`；`clearSample` 时删 `samples`；`stopGroup` 并递增 `extraGen[group]`；仅当已订阅且该组有需求时立即 `runExtra`，否则零定时器零进程。安装/授权/卸载成功传 `true`；安装 / 更新 / 重装 / 导入事务失败或取消经 `onRuntimeChanged("op-failed"|"op-cancelled")` 同样传 `true`（不论事务走到了哪一步，最坏只多一次重探，见 §7「事务结束」），授权与卸载只在进入过采样暂停后失败时补发 `op-failed`（同传 `true`，见 §7）；热换重绑与「重新检测」成功传 `false`；「重新检测」失败不调用。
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
- 下载进行中 `operation.attempts > 1` 时，进度元信息行追加「第 N 次尝试」（可选字段：旧主进程不推它，缺省不显示；热文件可能先于冷文件部署，读不到就当 1）。`network-failed` / `network-timeout` 文案如实：说明已自动重试仍失败，替代路径是「导入官方 ZIP」（同 SHA256 校验），不承诺重试能治本。
- 温度 Tooltip（系统页）：`values.primaryKind === "gpu"` → 「GPU 温度」；`"cpu"` → 「CPU 温度」（`sensorKind === "acpi-or-unknown"` 副注「Fastfetch 报告值（可能为 ACPI 温区）」；`"smc"` 副注「聚合读数，非逐核心」）；既有无 `primaryKind` 的 `ok` 样本（Linux hwmon）保持「CPU 温度」；非 `ok` → 「温度」。`values.sensors` 逐设备列出。
- 已安装态更新/重装/导入：与安装一样先显示「等待确认」（三种动作都过原生确认框），收到 `operation` 后渲染活跃操作区（阶段、进度、字节、取消），互斥按钮不渲染（以移除实现禁用，比禁用更严）；`committing` 禁用取消。徽标与取消按钮按 `operation.kind` 区分「安装中 / 更新中 / 重装中 / 导入中」「取消安装 / 取消更新 / …」。
- `sensor:"partial"` 的文案按资源中心 store 里 `temperature:system` 的 `coverage` 区分：`gpu-only`「部分可用（仅 GPU，CPU 未提供）」、`cpu-only`「部分可用（仅 CPU，GPU 未提供）」、其余「部分可用（仅部分传感器可读）」；不得写死 GPU。
- `component:"failed"` 时错误码以 `error` 为准（`lastOperation.errorCode` 只作补充）；`integrity-failed` 徽标为「完整性异常」；只要快照 `external` 非空就渲染外部候选的「授权使用」入口，`source:"external"` 的失败态提供「取消授权」。
- `uninstalling`/`authorizing` 两个瞬态分别显示「正在卸载…」「正在验证外部 Fastfetch…（最长约 20 秒）」，不停留在「等待确认」。
- 已安装态取消更新/重装/导入：`ready + lastOperation.phase === "cancelled"` 时正文显示中性「已取消」、`aria-live` 播报「已取消，仍使用当前版本」（界面审查 R3 N-1）。导入失败不渲染「重试更新」（旁边的「导入官方 ZIP」就是重试入口）；`integrity-failed` 态额外提供「检测已有 Fastfetch」，外部版被升级后可一步重新授权（R3 N-2/N-4）。已安装态失败的 `aria-live` 播报按 `lastOperation.kind` 区分「更新 / 重装 / 导入未完成」，与正文提示同一套词（第四轮复核 R4-7）。
- 热重载交接：最近一次快照与旧 loader 判定挂到 `window`（新代先接回）；`window.__zusagePluginState` 存在且 `fastfetch !== 1` 即直接判旧 loader；`!supportsFeature("systemStatus")` 时不渲染卡片也不发请求；在途请求的兜底定时器随 dispose 全部清掉，`pluginRequest` 未给出 `requestId` 时立即按失败处理。
- Tooltip 在 `source === "fastfetch" && reason === "no-sensor"` 时用「硬件未提供可读温度传感器（不提权）」，不用 hwmon 时代的「不提权、不装工具」。
- 未安装引导：`reason === "fastfetch-not-installed"` 时显示轻量按钮「安装传感器组件」，只做 `zuRcTipOpenSettings("resources", "[data-zu-rc-ff-card]")`（打开设置、滚动、聚焦），**不触发下载**。已安装无读数给「重新检测」（`resmon-fastfetch-test`），不催重装。
- 不修改 `zuRcRcBlock` 为设置页强开温度订阅；温度开关关闭时卡片显示「已安装，开启温度监控后采样」+ 一键开启既有指标开关。
- 温度沿用资源中心既有的「仅 `system` 范围」指标规则（与电池同款）：顶栏只在展示范围里有「整机系统」时渲染温度格——单范围皮肤（默认皮肤 C）看当前监控范围，双范围对比皮肤（A / B）看对比范围是否包含「整机系统」（`zuRcTopScopesFor` 的返回）；展示范围里没有「整机系统」时不显示温度，也不为顶栏采样。读数在三处可见：卡片正文（设置页在场即订阅全部启用范围）、Tooltip「系统」页签、顶栏温度格（展示范围含「整机系统」时）。开启温度监控不改用户的监控范围；用户指南须写明这一点（2026-12-03 真机实证：顶栏停在「ZCode 应用」范围时开启温度监控，顶栏无变化属预期）。
- 新增 CSS 一律走设计 Token（`var(--zu-ui-c-<T>,var(--color-<host>,回退))`、字号用 `calc(var(--ui-font-size,14px) ± Npx)`），图标复用 `ZU_ICONS`，`check_ui_consistency.py --check` 与 `overlay-ui-token-wraps.test.cjs` 必须保持通过。

## 12. 安全必测矩阵（每条对应一条回归测试）

| 威胁 | 断言 |
|---|---|
| 哈希/大小不符、未批准清单（`approved !== true`、占位 null） | `checksum-mismatch`/`manifest-unapproved`；不解析不执行；指针不变 |
| 重定向到外站/HTTP/带 userinfo/超 5 跳、非 200、Content-Length 矛盾、超量流、空闲超时 | `network-failed`/`network-timeout`；AbortController 贯通到 socket；staging 清空 |
| 瞬时失败（连接重置 / 5xx / 429 / 流截断） | 自动重试（`attempts` 递增、`onAttempt` 回调），重试前丢弃残缺临时文件；全部尝试失败按最后一次的错误码结算 |
| 确定性失败（404、Content-Length 矛盾、校验和不符、超量流、取消、本地文件错误） | 不重试：`attempts === 1`，取消立即结算 |
| 重试上限 | 初次 + 2 次重试全失败 → `network-failed`，`attempts === 3`；退避总预算 8s 耗尽同样停止重试 |
| 退避等待中被取消 / 销毁 | 立即 `cancelled`，不再发起新请求 |
| Zip Slip 各变体、绝对/UNC/盘符/反斜杠/ADS/设备名/尾点尾空格、NFC+casefold 碰撞、文件目录前缀冲突、重复条目、symlink/特殊文件/reparse 位、加密、ZIP64、非 0/8 method、CRC/截断、条目/单文件/总量/压缩比超限 | 整体 `archive-invalid`，零越界写入（测试在真实临时目录断言无新文件） |
| staging 内未复核文件被执行 | 逐文件 SHA256 复核通过后才允许 `--version-raw` |
| 托管二进制/依赖被改、根或任一父级（`tools`/`fastfetch`/`versions`/`staging`/`trash`/`locks`）被换成符号链接或 junction | `getRuntime()` 返回 `null` + `integrity-failed`；安装清理/卸载不触碰外部目录任何文件（真实临时目录断言） |
| 受控配置被改（`command` 模块 RCE）、伪造二进制 + 伪造 `install.json` | `getRuntime()` 返回 `null` + `integrity-failed`，零进程 |
| 未安装态调 `update`/`reinstall`、任一 kind 的确认被拒 | `not-installed` / `user-declined`；零下载、零进程、零弹窗以外的副作用 |
| `whoami.exe` 劫持、UNC/设备路径导入、Data Descriptor 伪造 LFH、CD–EOCD 间隙、前置 SFX、bit5/13 flags、sticky/卷标、`COM0`/`LPT1` 上标设备名、非法字符与 C1 控制符、非法 UTF-8 文件名 | 固定绝对路径 + 受控 env/cwd；`archive-invalid`；零越界写入 |
| 外部 Fastfetch 位于全局可写目录或 `/tmp` | 不进候选；授权框展示 realpath |
| 伪造 `current.json` 的外部真路径为 `/./`、相对路径、中间符号链接、全局可写祖父目录；UNC 混合分隔符 / NT 前缀（含单斜杠混合分隔符变体）/ 含 NUL / win32 无盘符根相对路径 | `getRuntime()` 返回 `null` + `integrity-failed`；`detectExternal` 与导入复制对此类路径零文件系统调用 |
| 实例销毁时入口停在对话框 / 取锁 / 采样栅栏 / 读指针 / 验证子进程 / 指针落盘前 | 销毁后零对话框、零锁、零进程、零删盘写盘；`dispose()` 等在途事务收尾后返回；结果 `cancelled`；在途探测被立即杀掉 |
| 事务期间指针被外部删除、畸形 `source`、`current.json` 权限异常 | 不出现 `ready + source:null` 半截状态；采样不永久 `busy`（`no-runtime` / `integrity-failed`）；卸载 / 重装入口不锁死；还原后自动回 `ready` |
| `py -3` 启动器形态 | 锁 helper 参数恰好 `["-3", helper, "--hold", lock]`，不重复 |
| 恶意 renderer 请求（URL/路径/命令/未知字段/超长/原型键）、非本地窗口、移动远控页 | 零副作用；回复不含绝对路径 |
| 双窗/双进程同时 install、cancel 与 commit 栅栏竞争、旧 op id、热换前后迟到回执 | 唯一事务；`too-late`；旧回执丢弃 |
| 断电/崩溃各步、磁盘满、Windows rename 失败 | 旧版本仍可用；未提交 staging 不被发现 |
| 外部 Fastfetch 未授权 | 不执行；授权后版本不符即拒；卸载不删外部文件 |
| Windows elevated | GPU-only 配置；不提权不装驱动 |

## 13. 性能约束

- 采样只在 `temp` 组被订阅时发生（默认 10s，下限 5s）；组件未安装纯内存返回；无订阅/总开关关/面板关/旧代 dispose 后零周期命令。
- 同一主进程同一时刻最多一个 Fastfetch 进程；周期采样与 `test` 共享单飞；安装事务与采样互斥（更新前等在途探测退出）。探测栅栏超时 4s，必须大于一次探测的最长寿命（3s 超时 + 0.5s SIGKILL 宽限）；单飞槽位只由持有它的那个 promise 自己清理，晚退出的旧探测不会清掉事务的验证进程（功能审查 R3 NF-3）。
- 下载/哈希/解压全程异步流式，主进程无同步大 I/O；状态推送节流 ≥250ms。
- 预算（非承诺）：单次采样 ≤3s、稳态 P95 ≤200ms（macOS arm64 实测 p50 20ms）、整机 CPU 增量 ≤0.2%。达不到时先降频/退避，不得阻塞主进程。
- 多个独立 ZCode 主进程并存时各自单飞采样（如实记入限制，不做跨进程采样 lease）。

## 14. 分发、热换、测试与 CI

- 新热模块按 `mobile-relay.cjs` 先例登记：`sync_plugin.py`（`FILES`、`RESTART_HASH_FILES`）、`release_tool.py`、`release_unpack.py`、`install.py`、`plugins/zcode-token-usage-statusbar/overlay_install.py`、`restart_notice.py`、`plugin-updater.cjs` 旧 loader 兜底清单、两份 `plugin.json` 的 `packageLayout.files`、`scripts/deploy_hot.py`、`scripts/check_all.py` 的 `SYNTAX_TARGETS`、`inject-main.cjs`（`loadedHashes`、`HOT_MAIN_MODULES`、热换分支）。改到硬编码清单的既有测试一并同步。
- 新增测试：`tests/fastfetch-manager.test.cjs`（清单/平台映射/ZIP 攻击矩阵/下载器/锁/状态机/取消/恢复/导入/外部/卸载/完整性，全部离线）、`tests/fastfetch-manager-native.test.cjs`（`ZUSAGE_FASTFETCH_REAL_ASSET=1` 门控，真实下载安装运行；未设则显式 skip 并打印原因）、`tests/sysmon-fastfetch.test.cjs`（解析器全部 fixture、采集器、`invalidateGroup`、`mkSample → packV2` 端到端 schema 锁）、`tests/overlay-resmon-fastfetch.test.cjs`（卡片状态、i18n、Tooltip、趋势切段、引导不下载、旧 loader）、`tests/inject-fastfetch.test.cjs`（白名单、payload 校验、信任门、推送、热换忙态延后、退出清理）、`tests/fastfetch-e2e.test.cjs`（端到端：inject-main 的 `sysmonBlock`/`fastfetchInitBlock` 切片装配**真实**管理器与**真实** sysmon，官方资产夹具 `importZip`、真实 `runtime_lock.py` 跨进程锁、真实二进制采样 → V2 帧 → IPC 回执；覆盖未安装零 probe、同尺寸篡改包 `checksum-mismatch`、安装/磁盘布局/逐文件 SHA256、完整性失败与还原恢复、目录封闭性、跨进程互斥、卸载、拒绝确认、无订阅零进程；全程网络硬闸 `https.get/request` 计数必须为 0；Linux（hwmon）与未启用目标自行跳过）。
- 受影响的既有测试按 A10 清单同步（不删不弱化原断言，只按新契约更新期望值）。
- CI：`.github/workflows/fastfetch-native.yml` 每天北京时间 04:00 或手动触发，四格矩阵（`windows-latest`、`windows-11-arm`、`macos-15-intel`、`macos-15`）用真实安装器在临时运行目录安装官方资产并运行 `--version-raw` 与最小采样，Windows 格另跑 `Get-AuthenticodeSignature`；action 固定 SHA，`permissions: contents: read`，不缓存下载物。Windows ARM64 格在清单 `enabled` 置真之前曾以测试专用开关 `--allow-unverified-targets` 跑通一次，置真后与其它格一致。
