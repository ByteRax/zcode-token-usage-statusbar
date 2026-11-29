# 应用范围 = ZCode 进程树（2026-11-30 凌晨）

用户决定：「ZCode 应用」范围按整棵 ZCode 进程树统计（CPU / 内存一起改），macOS 上按进程的网络 / 磁盘 I/O / GPU 三项都做。规格见 [`specs/app-scope-process-tree.md`](../../../app-scope-process-tree.md)，调查记录见 [`phase0/11`](../../phase0/11-host-resource-manager-and-process-metrics.md)。总报告见 [`delivery/acceptance-report.md`](../../delivery/acceptance-report.md) §4.3 第 9 条、§6.4、§8。

**这一批没有走独立审查**；由 72 条变异、最终全量回归与主窗口只读核验锁定（变异清单与结果在 [`../tests/`](../tests/README.md) 末节）。部署到用户主进程后出过一次磁盘 I/O 助手段错误，已修并重新部署。

## 1. 主窗口只读核验（`samples/`）

取样脚本 [`tools/tree_verify.cjs`](tools/tree_verify.cjs)：经 CDP 调用浮层自己的只读取值接口 `window.__zusageRc.sample()`，不发任何输入、不改配置。样本里只有指标数值，没有路径与用户内容。

| 文件 | 时刻 | 采样器 | 要点 |
|---|---|---|---|
| `01-before-electron-only.json` | 00:4x，部署前 | `448f7282`（进程树之前） | 应用范围 CPU 3.21%、9 个进程（仅 Electron），网络 / 磁盘 I/O / GPU 不可用，视图标题「ZCode Electron · 没有可靠的归属依据」 |
| `02-after-first-swap-0046.json` | 00:46 首次热换后 5 秒 | `9790900a` | `cpu:electron` 立刻带上 `coverage: process-tree`（27 个进程：9 个 Electron + 18 个其它）；网络 `loading`；GPU 时间占比 `ok`；**磁盘 I/O `error helper-failed`**——这就是后来查出的助手段错误，第一次取样时已经在场 |
| `03-after-helper-fix-0110.json` | 01:10，窗口重新可见后 | `55b59cb1` | 磁盘 I/O `ok`（写约 71KB/s、34 个进程有读数，来源 `proc_pid_rusage`）；进程树 36 个进程；网络 ↓2.9KB/s ↑120KB/s；视图标题「GPU · ZCode 应用: 0% · 部分覆盖 · GPU 时间占比」 |
| `gpu-own-read-tick1..7.json` | 01:1x，同拍共享之前 | `55b59cb1` | 两个范围各自读一次设备利用率：7 拍里有 3 拍应用范围读到 0、系统范围在约 20ms 后读到 30～40 |
| `gpu-shared-read-tick1..7.json` | 01:19:36 窗口可见后，同拍共享之后 | `c2ade658` | 两个范围的设备利用率每拍都一致（34 / 34 ×5、41 / 41、35 / 35）；ZCode 自己的 GPU 时间占比约 8% |

窗口隐藏期间（`visibilityState` 为 hidden）渲染端暂停收帧，所有样本一起停更——那段时间的「磁盘 I/O 仍是 `helper-failed`」是旧样本，不是现状。修复版是否已在主进程生效是从系统侧确认的：主进程每 5 秒拉起一个 Python 短进程、崩溃报告不再新增。

## 2. 磁盘 I/O 助手的段错误

内嵌 Python 请求 `RUSAGE_INFO_V6` 却只声明到 v3 的字段（232 字节）；内核按请求的版本把整个结构写进缓冲区（本机 v6 有 464 字节），越界写坏栈。只传 1 个 pid 时碰巧不崩，所以单测里的「真跑」用例一直是绿的；传 20 来个真实 pid 必崩。

- 00:46–00:56 期间采集组每 5 分钟退避重试一次、每次再崩，系统里留下 7 份崩溃报告；另有 3 份来自 Electron 之外的复现脚本（[`tools/repro_diskio.cjs`](tools/repro_diskio.cjs)）。
- 修法：逐字段声明 `rusage_info_v2`（160 字节，磁盘计数从 v2 起才有）并请求 `RUSAGE_INFO_V2`；结构体后再放 64 字节哨兵，运行期发现内核写得比声明的多以 4 退出 → `unavailable helper-mismatch`。
- 三道锁在 `tests/sysmon-electron.test.cjs`：静态契约（版本与字段数）、多个真实 pid 真跑、「往结构体后面多写 8 字节」的替身触发哨兵。

## 3. 夹具全量（合并件 `ec76e018cc292b8f`，无头 Chrome + 模拟 V2 帧；**不是真机证据**）

| 目录 | 验收脚本 | 结果 | 说明 |
|---|---|---|---|
| `fixture-full-r1-s28-stale/` | 更新前 | PASS 44 / NOT_RUN 4 / BLOCKED 2 / **FAIL 1**，控制台 0 错误 | `S28` 还按「8 个间隔输入」断言；功能加了第 9 行（应用网络）后必然失败——是脚本的预期没跟着功能走 |
| `fixture-full-r2/` | 更新后 | **PASS 45 / NOT_RUN 4 / BLOCKED 2 / FAIL 0**，控制台 0 错误，175 秒 | `S28`：9 个间隔输入；应用网络 `{min: 10, max: 60}`，10000 → 20000 → 10000 |

只归档了 `summary.json` / `results.md` / `backup.json`，不含截图（夹具页的本地存储全是合成值）。

## 4. 合并与部署用的脚本（`tools/`）

- [`merge_build.py`](merge_build.py)：以运行目录现行浮层为「对方」、上一次并进去的自己那版为 base 做三方合并，双向等价校验。这一批 base 是 `03d143f1`，合并件 `ec76e018`。
- [`mkshadow.sh`](mkshadow.sh)：符号链接影子根（`overlay.js` 放合并件、`tests` 真实拷贝、其余软链），对读产物的 54 个测试文件跑合并件——1084 例过 1081，3 条是超集固有的结构差异（日志在 `../tests/node-shadow-merged7-20261130.log.gz`）。
- [`deploy_one.sh`](deploy_one.sh)：单文件选择性部署——部署前核对运行目录文件仍是分析时的那一份、备份、同目录临时文件与源逐字节比对、原子替换、回读哈希。

## 5. 没有做的

- 在主窗口上重跑整套 42 场景（需要占用窗口约 10 分钟，等授权）。
- 打开 Resource Manager 与本插件并排对数；只做了同量级的旁证（进程数从 9 变 36）。
- GPU 时间占比的平滑：设备利用率仍是瞬时采样，逐拍跳动大；现在只保证两个范围用同一个数。
