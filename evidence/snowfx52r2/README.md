# SnowFX 5.2 R2 · 证据总览（Living Snowbanks · Volumetric Snow Waves · Verified Physics）

被测代码：`feat/snowfx52-r2`（snowtale **1.5.11**、overlay **v889**）；对照基线 `ac7c5c1a`（snowtale 1.5.9）。
取证时工作树基于 `fork/main c30a370c`、尚未提交；提交前换基到 `fork/main 60ba7183`（#1065／#1069／#1070／#1071 四笔合并都不涉及
主题包分片与 overlay 源分片）——42 个主题包分片、`overlay.js`、`theme-contract.cjs` 与两份目录源的 sha256 逐个相同
（`stamp.json` 的 `identity_check`），所以预览／性能／隔离实例的证据对提交树同样成立；真实 GPU 一层已在提交上重采。
被测文件的哈希、工具版本、各项采集时点在 `stamp.json`。

**合并前终审之后**：五路独立审查绑定 `be4dd317`（全部可合并、0 BLOCKER／0 MAJOR）报的 MINOR 修在 `51323765`（两处逻辑修正：
收尾等待态落地、雪崩落差闸看两侧密度；其余是不生效的兜底字面量与注释）。修正之后**真实 GPU 一层与预览的 R2 侧 27 个场景、4 段录屏在
`51323765` 上重采**；合并后又把**性能层**（基线与终版同轮，`7068b230`）与**隔离实例四模式**（`7068b230`）重采——性能增量不高于首轮、
隔离实例各项与首轮同量级（`real-host/modes-final/`，含 GPU 主求解档 13 次 `outside-clip` 拒收的原因取证）；用户正在用的实例经 dev-local
热更到修正后的包并只读复核（`real-host/realhost-final-fix.json`）。分片逐个对照在 `stamp.json` 的 `final_review_fixes`。

## 四层证据（由内到外，后一层不替代前一层）

| 层 | 目录 | 证明什么 | 不证明什么 |
|---|---|---|---|
| Node 回归 | `tests/theme-snowfx-52r2-*.test.cjs`（22 个文件 202 条）＋ `review-rounds.md` | 契约、质量守恒、两后端同几何、热更新不漏；合并树全量主题回归 1430 条 1429 过（终审修正提交 `51323765` 上；唯一一条红是主线自带的 `ignore-reduced-motion`） | 画面好不好看、真机能不能跑 |
| Chromium 无头预览 | `preview/`（27 场景前后对比、近景、6 段录屏、`scenes.json`；R2 侧在终审修正提交 `51323765` 上重拍） | 真实构建包＋PixiJS WebGL 下各现象确实出现、对基线没有回退 | ZCode 隔离世界；被输入卡片挡住的那段车道 |
| 真实 WebGPU | `real-gpu/`（无头 Chrome，Apple M4 Pro；在终审修正提交 `51323765` 上重采） | 生产 WGSL 能编译能跑、自检如实、落地前 GPU＝CPU、五档质量守恒 | ZCode 里 WebGPU 可不可用 |
| ZCode 真机 | `real-host/`（ZCode 4.2.1 隔离实例＋用户正在用的实例） | 隔离世界里 WebGPU 可用、四种计算模式端到端（首轮与合并后各一次）、dev-local 热更新、部署与只读复核 | 别的 GPU／别的机器；用户窗口上的 GPU_PRIMARY（没有在用户窗口上强切） |
| 性能 | `perf/`（帧间隔、主线程、上传、归因；合并后在 `7068b230` 上与基线同轮重采） | 帧节奏与基线相同；主线程每帧多 0.01–0.13 ms 及其来源 | 慢机器；Canvas2D 回退；减少动态效果档 |

## 逐项验收

| 项 | 状态 | 依据 |
|---|---|---|
| **P1-01** GPU 空几何误计 | PASS | 48 的渲染回报契约（几何级 `Finish`／代际级 `Verdict`，Pixi 两阶段提交）；`-gpu-visible` 15 条、`-render-report` 10 条；真机 GPU_PRIMARY 窗内几何提交 1054、回报拒收 0（`real-host/modes/`） |
| **P1-02** 最终排水态滞后 | PASS | 23 的统一收尾流水线、有界异步收尾只属 `step()` 路径（强排后等待态落地）；`-finalize` 10 条；真机 17 次收尾全部精确到达目标步（重放 0、超时 0） |
| **P1-03** 历史重放 | PASS | 22 的逐步输入历史、GPU 接管与收尾共用 `zuMpmReplaySteps`，缺步如实报 `missing`；`-replay` 6 条 |
| **P1-04** AUTO 后端 | PASS | 24 的分桶采样＋滞回交棒／交回；`-auto-mode` 13 条；真机 AUTO 落 `cpu-only`（探测 0 次、CPU 步 p95 0.2–0.3 ms，交棒线够不着） |
| **P1-05** 檐口质量残差 20.36 | PASS | 根因＝`smoothGapRidge` 按面积搬运不看密度 → 改按质量；测试级追踪 `massTrace`；`-host-mass` 10 条；真机维护者设置下 3 分钟 `massError` 相对 4e-15–9e-15 |
| **P1-06** 真机 GPU_PRIMARY 端到端 | PASS（隔离实例）／**用户实例只读了 AUTO 档** | 同版本 ZCode 4.2.1 隔离实例里四档各采 45 秒：GPU 可用、自检通过；MIRROR_VALIDATE GPU 物理步 2295、回读 2266、几何提交 1038；GPU_PRIMARY 2279／2260／1054，CPU 帧只多 54（合并后重采：2213／1029 与 2411／1097，收尾 19 次全部精确)；性能收益在这台机器上很小（`real-host/README.md` 逐项）。用户正在用的实例上只做只读探测（AUTO → cpu-only），没有强切模式 |
| 铲车雪浪密度场 | PASS | 25／26；场景 01／13／16／17／22／24／`u01`（14／15 在预览几何里被卡片挡住） |
| 活雪岸（分层雪丘） | PASS | 27／46／47；场景 01／`u01` 的近景 `preview/crops/` |
| 材质与光照 | PASS | 坡向明暗只贴雪面、宽窗坡度、层理、风纹；场景 03／04 |
| 雪檐（每侧 1–3、同时断裂 ≤2） | PASS | 28；`maxPerSide` 缺省 3（钳 1–3）、`maxActiveBreaks` 缺省 2；`-cornice` 14 条；场景 05–07 |
| 局部雪崩 | PASS | 29；`-avalanche` 14 条；场景 08–10、录屏 |
| 鼠标分级 | PASS | 31；`-mouse` 7 条；场景 11／12 |
| 性能预算：帧间隔回归 | PASS | 十个常规＋三个重载场景 p50／p95／p99 与基线相同、零掉帧、零长任务（`perf/`，合并后重采同结论） |
| 性能预算：常驻内存 | PASS | CPU 920 KiB ≤ 2 MiB；GPU 67 KiB ≤ 4 MiB |
| **性能预算：主线程每帧成本** | **需裁定** | 合并后重采：+0.01–0.12 ms/帧（常规）、+0.05–0.13 ms/帧（重载），按整页主线程任务算是 +1%–13%（首轮 +0.07–0.16、+6%–18%）；归因在 `perf/profile-attribution.txt`（增量分散在仿真步进、雪花同步、丘层距离场、渲染快照，没有单一热点）。预算条文写的是帧间隔；按 CPU 时间的相对值读是超 5% 的 |
| 热更新与多工作树安全 | PASS | `-hot-reload` 9 条（50 次卸载重挂、A→B→A）；隔离实例连续 5 次 dev-local 热更零泄漏；用户实例 bounce 后 ready |
| 三轮独立对抗审阅 | 完成 | `review-rounds.md` 前三节 |
| 合并前终审（五路，绑定 `be4dd317`） | 完成：五票可合并、0 BLOCKER／0 MAJOR；MINOR 全部修在 `51323765` | `review-rounds.md`「合并前终审」、规格 §15.11、`review/final-common.md` |

## 部署四态（2026-12-25 12:28 终态，已含完全重启后的复核）

| 文件 | 仓库／插件副本 | 运行目录（`~/.zcode/zcode-token-usage-statusbar`） | 热重载 | 冷文件待重启 |
|---|---|---|---|---|
| `src/theme-pack/snowtale/*.js`（42 个分片，13 个新增） | 已改（主题包是独立包，不进运行目录） | **经 dev-local 直连生效**：`dev-local.json` 的 `snowtale` → 本工作树（只改这一条，已备份） | **已验证**（10:20 重启后复核仍在） | — |
| `overlay.js` v889（＋`plugins/…/overlay.js`） | 已同步 | **已部署**（组合协议 `ACTIVE`，事务 tx-08f9a7b1…） | **已验证**：页面 digest `dfb1551b…`＝运行目录字节，`__zusageGen` 1→2，版本串 v889 | — |
| `theme-contract.cjs`（＋插件副本） | 已同步 | **已部署**（`install_file` 点名，缓存同步） | — | 已随 12:25 完全重启生效（复核过） |
| 主线带来的：`quota-client.cjs`、`zusage.py`、`domain-quota-detail.cjs`（#1065／#1070） | 主检出已快进到 `ed07ccb9` | 已部署（热换 VERIFIED／常驻 Python 换新／域第 2 代） | **已验证** | — |
| 主线带来的：`inject-main.cjs`（冷） | 同上 | 已部署（`install_file`） | — | 已随 12:25 完全重启生效（主进程起于冷文件落盘之后，15 域 ACTIVE） |
| `docs/ui/ui-lab.html`、`dist/theme/` | 已重建 | — | — | — |

第一次（08:52）被组合协议判 `CONFLICT`，10:44 用户授权后按干净路径部署成功，过程与根因见 `real-host/README.md`。插件缓存 1.5.41 的同名副本已同步。

## 怎么看

1. 先看 `preview/sheets/01-r2-01-dark-wide.jpg` 与 `preview/crops/01-composer-top.jpg`（左／上＝基线，右／下＝R2）。
2. 动态看 `preview/record/*.mp4`（雪崩 0.7 秒、抬斗卸雪、鼠标快扫）。
3. 用户实际设置下的样子：`preview/sheets/26-u01-user-settings.jpg`、`real-host/modes/settled-user-settings.jpg`。
4. 真机四模式：`real-host/modes/*.json` 与同目录 README 的表。

## 如实说的边界

- 全部数据来自这一台机器（Apple M4 Pro／macOS 27）与这一份设置；Windows／其它 GPU／慢 CPU 没有数据。
- 预览几何里地面车道＝输入卡片跨度，斗前雪浪与地面路线的卸雪／倒车两段拍不到；真机上那段可见，但本次没有在用户窗口上截图
  （会带到聊天内容），只在隔离实例里取了整窗截图。
- 三处已知的观感不足（都不是对基线的回退，见 `preview/README.md`）：初生雪檐近看是尖角、雪崩滑移雪块近看像小方块、雪檐特写拍到的是
  4–9 秒的年轻檐。
- 主线程每帧成本没有做优化，交维护者裁定是否算超预算。
- 合并树回归的唯一红灯是主线自带的 `tests/ignore-reduced-motion.test.cjs`（frostrink 的 `05a-host-gate.js` 含 `prefers-reduced-motion`，
  21eff45c 引入，本线没碰 frostrink）。
