# SnowFX 5.2 · 真实 WebGPU 验证证据

**层级声明**：以下是「HeadlessChrome 159（Apple M4 Pro，macOS 27.2，Apple Metal 适配器 `apple/metal-3`，
`isFallbackAdapter:false`）」上的验证，生产源码（`src/theme-pack/snowtale/17、18、19`）原样注入。**不是** ZCode 4.2.1
（Electron 44.7.0）隔离世界里的验证——那一层的证据另见 `evidence/snowfx52/real-host/`（2026-12-23 经本地直连部署后只读取证：
隔离世界里自检同样通过，`gpuState: "ready"`）。

本文件的表格数字由 `scripts/snowfx52_evidence_readme.mjs` 从同目录 JSON 生成，不手抄。复现：

```sh
node scripts/snowfx52_real_gpu.mjs --out evidence/snowfx52/real-gpu --baseline 34ef1a1d
node scripts/snowfx52_evidence_readme.mjs
```

（独立临时 profile 的无头 Chrome，用完即清，不读写、不连正在运行的 Chrome／ZCode；本机没有 WebGPU 或适配器是软件回退时
报 UNVERIFIED 并以非零码退出。）采集时间与环境写在每个 JSON 的 `stamp`：本批 2026-12-22T21:59:43Z，Node v26.13.0，darwin arm64；
被测代码 head `e3e6ff50f7e6a406dcd68cdd7331bea74c41c007`，采集时工作树干净；对照组 `34ef1a1d`。
日常回归入口是 `tests/theme-snowfx-52-gpu-real.test.cjs`（自检＋铲斗段＋退化材料点，约 0.7 s；没有 Chrome／WebGPU 或适配器是
软件回退时用 `t.skip` 显式跳过，跳过记为 SKIP、不是通过）。

文件：`selftest-and-tiers.json`（生产自检＋五档基准＋扰动）、`substep-compare.json`（自由落体 240 子步逐点对照）、
`substep-blade.json`（铲斗扫掠段逐子步对照）、`selftest-baseline-34ef1a1d.json` 与 `substep-baseline-34ef1a1d.json`
（main 34ef1a1d＝本 PR 合并基线的对照组，不参与通过判定）、`mutations.json`（真机冒烟用例的变异记录）。

## 1. 基线（main 34ef1a1d，本 PR 的合并基线）的 WGSL 在真机上与自己的 CPU 参考解对不上

`selftest-baseline-34ef1a1d.json`：把基线提交的 17＋18＋19 原样注入，跑基线自己的生产自检，结果是
`selftest-failed`，原因 `cpu-diff 6532.5`（GPU 与 CPU 的最大速度差 6532.5 px/s）。
**基线的 GPU 自检在真机上从未通过**；Node 的假设备执行不了 WGSL，所以既有单测发现不了。

逐子步对照（`substep-baseline-34ef1a1d.json` 对 `substep-compare.json`）：同一布点（126 点、厚 20 px、7 层）、同一
CPU 参考解、同一参数槽，只有 WGSL 不同。

- 前 4 个子步新旧两版 WGSL 彼此逐位相同（雪块还没落到任何东西上）；新版对 CPU 从第 3 子步起只有单精度舍入差——
  前 8 个子步的最大位置差依次是 0、0、0.000001、0.000019、0.000317、0.001087、0.002396、0.004364 px。
- 差异从落地接触（约第 26 个子步）开始分岔：

| 指标 | main 34ef1a1d 的 WGSL | SnowFX 5.2 的 WGSL |
|---|---|---|
| 第 40 子步（落地碰撞中）最大位置差 / 速度差 | 0.269 px／10.2 px/s | 0.015 px／0.8 px/s |
| 第 60 子步（落地碰撞中）最大位置差 / 速度差 | 1.217 px／40.3 px/s | 0.012 px／0.5 px/s |
| 240 子步 位置差 中位数 / RMS / 最大 | 1.66 / 2.45 / 7.47 px | 0.08 / 0.90 / 2.91 px |
| 240 子步 速度差 RMS | 13.3 px/s | 5.8 px/s |
| 240 子步 塑性 Jp 差 最大 / 90 分位 | 0.0386 / 0.0386 | 9.9e-4 / 6.0e-8 |
| 240 子步 质心偏差 | 0.63 px | 0.08 px |
| 240 子步 总动能（CPU 8840） | 4991（56%） | 9501（107%） |

三处根因都在 `19-gpu-mpm.js` 的 WGSL 里：

1. 极分解读回的两个下标写反——`mat2x2` 是列主序构造，吐出来的是 R 的转置，偏应力的非对角项一直用错。
2. 形变梯度更新写成 `g*F`（等于 F·G），CPU 是 `(I+dt·C)·F`。
3. 越出内域的粒子 CPU 钳回、GPU 照常求值。

真机冒烟用例的变异记录——由 `scripts/snowfx52_real_gpu_mutations.mjs` 在只读副本上产出（每处只改一个 WGSL 片段，其余不动；`mutations.json`，head `e3e6ff50f7e6a406dcd68cdd7331bea74c41c007`，2026-12-22T22:00:00Z）：

| 变异 | 结果 | 用例报出的原因（「生产自检通过」＝变异后自检仍然通过，用例据此判红） |
|---|---|---|
| 极分解读回转置 | 红 | `生产自检通过：{"reason":"cpu-diff pos-median 1.7601,vel-rms 335.7,centroid 1.729,kinetic 2150.538","maxVelDiff":336.0639634791428,"posDiffRms":1.7514202488901311,"posDiffMedian":1.760059708618926,"velDiffRms":335.7193593635736,"jpDiff":5.960464477539063e-8,"centroidDiff":1.7285168822052517,"kineticRatio":2150.538002469458}` |
| F 更新乘法序 | 红 | `生产自检通过：{"reason":"cpu-diff pos-rms 13.192,pos-median 11.1839,vel-rms 480.3,jp 3.86e-2,centroid 8.664,kinetic 4370.933","maxVelDiff":531.2955026709843,"posDiffRms":13.191633548286319,"posDiffMedian":11.183935427471214,"velDiffRms":480.31971038268625,"jpDiff":0.03859508037567139,"centroidDiff":8.663557514587332,"kineticRatio":4370.933007834679}` |
| 删铲面扫掠碰撞 | 红 | `生产自检通过：{"reason":"blade penetration -16.87","maxVelDiff":0.5401928948930166,"posDiffRms":0.007766341503040368,"posDiffMedian":0.004464664380637378,"velDiffRms":0.2063687880203386,"jpDiff":5.960464477539063e-8,"centroidDiff":0.005963803618000803,"kineticRatio":0.966793423841878,"bladePenetration":-16.866251678466796,"bladePushPx":-0.004123494029045105,"bladeCentroidDiff":15.581411349243824,"bladePo` |
| 投回方向翻转 | 红 | `生产自检通过：{"reason":"blade centroid 0.771","maxVelDiff":0.5401928948930166,"posDiffRms":0.007766341503040368,"posDiffMedian":0.004464664380637378,"velDiffRms":0.2063687880203386,"jpDiff":5.960464477539063e-8,"centroidDiff":0.005963803618000803,"kineticRatio":0.966793423841878,"bladePenetration":-0.05000099182129247,"bladePushPx":14.937373727560043,"bladeCentroidDiff":0.771063892791225,"bladePosDiffRm` |
| 删偏应变上限 | 红 | `生产自检通过：{"reason":"cpu-diff kinetic 3.148","maxVelDiff":62.56003582425234,"posDiffRms":0.441816535718554,"posDiffMedian":0.04128552107687452,"velDiffRms":11.535464519864304,"jpDiff":5.960464477539063e-8,"centroidDiff":0.038303156391872525,"kineticRatio":3.147616918934099}` |
| 速度上限 480→999 | 红 | `主段位置差 RMS：0.1514` |
| p2g 退化 F 不重置（旧写法） | 红 | `退化材料点页 点 1 字段 3：GPU 0 vs CPU 1.5414583683013916` |
| p2g 去掉 NaN 位置守卫 | 红 | `③ 的位置原样保留（NaN）` |

8／8 被抓；未变异时通过。根因 3（边界钳回）没有单列变异——它的效果并在自检统计里。另：基线自检只查着色器编译错误，
设备校验错误是静默的；旧判据「全部粒子的最大速度差」量的是落地碰撞后的混沌轨迹。5.2 的自检判据换成鲁棒统计
（RMS／中位数／质心／动能比），NaN／Inf／全零／无位移／质量不守恒的判据原样保留。

## 2. SnowFX 5.2 的真机结果（`selftest-and-tiers.json`）

- 环境：`navigator.gpu` 可用，WebGL2 与 WebGPU 同页共存（`webgl2Coexists:true`），设备上限
  `maxComputeInvocationsPerWorkgroup:256`、`maxStorageBufferBindingSize:128 MiB`；设备校验错误 0 条。
- 生产自检 `ready`（86.3 ms）：位置差 RMS 0.0078 px、中位数 0.0045 px、速度差 RMS 0.21 px/s、
  质心差 0.0060 px、动能比 0.967、塑性差 6.0e-8；
  铲斗扫掠段穿透 0、推走 15.36 px、质心差 0.0730 px。
- 扰动：只把第 100 个材料点挪 4 px，回读里它变化 4.000 px、其余点最大变化 4.2e-5 px——GPU 输出确实来自上传的数据。
- 自检后管理器零在册 runner、零缓冲；`dispose` 后状态 `idle`、计数全零（`afterDispose`）。

五档基准（生产布点规则：层厚 20/7 px、列距 5 px；生产时间步计划＝18 的子步上限；60 步，每步等回读）：

| 点数 | 子步 | CPU 步 p50/p95 | GPU 提交 p50/p95 | 回读延迟 p50/p95 | 位置差 max/p95 | 质量守恒 / 每步有回读 |
|---|---|---|---|---|---|---|
| 64 | 8 | 0.10 / 0.20 ms | 0.00 / 0.10 ms | 16.5 / 16.7 ms | 0.48 / 0.46 px | 是 / 是 |
| 128 | 8 | 0.20 / 0.30 ms | 0.00 / 0.10 ms | 16.4 / 16.9 ms | 5.77 / 5.70 px | 是 / 是 |
| 256 | 7 | 0.40 / 0.50 ms | 0.00 / 0.10 ms | 16.2 / 16.4 ms | 4.57 / 4.56 px | 是 / 是 |
| 512 | 8 | 0.60 / 0.80 ms | 0.00 / 0.10 ms | 16.0 / 16.2 ms | 8.94 / 8.83 px | 是 / 是 |
| 1024 | 8 | 1.20 / 1.60 ms | 0.10 / 0.10 ms | 15.4 / 15.6 ms | 9.89 / 9.73 px | 是 / 是 |

## 3. 逐子步对照

**自由落体（`substep-compare.json`）**：第 30 子步最大位置差 0.0198 px（RMS 0.0050）、
最大速度差 1.04 px/s；第 100 子步 0.103 px。240 子步后位置差中位数
0.076 px、RMS 0.90 px、最大 2.91 px——个别粒子在落地碰撞的混沌轨迹上分叉，
绝大多数点贴着 CPU。这不是 GPU 特有的：两份不同精度／优化的实现在这个规模上都会分叉（单精度、原子累加顺序、FMA）。

**铲斗扫掠段（`substep-blade.json`）**：贴地 16×16 雪块被斜铲面（tan 0.58）以 90 px/s 推 0.5 s。

- 全程 240 个子步每一子步都数了「落到铲面后侧」的材料点：GPU 最多 0 个、CPU 最多 0 个——**零穿透**。
- 第 30 子步最大位置差 0.0014 px、第 120 子步 0.0997 px；第 120 子步之前的采样点（每 20 子步一个）都不超过 0.0997 px；
  第 160 子步有一个粒子分叉到 1.78 px，第 180 子步起的采样点都在 0.06–0.28 px；
  240 子步后位置差中位数 / RMS 0.073 / 0.073 px，质心差 0.0730 px，塑性差 6.0e-8，动能比 1.05。

## 4. 结论与分级

| 项目 | 状态 | 依据 |
|---|---|---|
| GPU Compute 实际执行（真实适配器上 dispatch＋回读） | VERIFIED | 零回退适配器、扰动响应、零校验错误 |
| GPU 与 CPU 结果一致（公式与数值） | VERIFIED（有上述混沌分叉的上界） | 自检统计、三段逐子步对照 |
| 铲斗扫掠碰撞在 GPU 上零穿透 | VERIFIED | `substep-blade.json` 的 `behindAllSubsteps` |
| GPU 替代 CPU 主求解的收益 | 实测无收益 | CPU 64–1024 点 0.10–1.20 ms/步（p50），远低于 AUTO 交棒线 4 ms；GPU 提交 ≤0.10 ms 但回读往返 15.4–16.9 ms/步 |
| ZCode Electron 隔离世界里的 WebGPU | VERIFIED（自检通过；GPU 主求解仍未启用） | `../real-host/`：部署后只读探针读到 `gpuState: ready`，统计量与本文件一致 |

AUTO 因此在本机落在 `cpu-only`；`gpu-primary`（检查点＋质量对账＋超龄接管）与 `mirror-validate` 保留为显式可选模式
（`tests/theme-snowfx-52-gpu-mode.test.cjs`）。镜像模式下渲染用 GPU 位置、排水用 CPU 位置，长时间会有上表量级的分叉，
所以它只用于诊断，不做生产默认。回读往返约等于 60 Hz 的一帧：更高刷新率的屏幕上 GPU 结果会更旧，会贴着 2 步的
新鲜度上限；这一点没有在真机上按帧节奏量过（已知遗留）。这里的耗时是本机这一台机器的实测，不代表别的设备。
