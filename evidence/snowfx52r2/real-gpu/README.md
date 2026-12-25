# SnowFX 5.2 R2 · 真实 WebGPU 验证证据（无头 Chrome 真机数据与基线对照）

**层级声明**：以下是 **Chromium 159 无头＋真实 GPU**（Apple M4 Pro，ANGLE Metal，`metal-3`）上的取证——真实 WebGPU 适配器、真实 compute shader、
真实派发与回读。**不是** ZCode Electron 隔离世界；那一层在 `../real-host/`。数据是 `selftest-and-tiers.json`、`substep-compare.json`、
`substep-blade.json`、`selftest-baseline-ac7c5c1a.json`、`substep-baseline-ac7c5c1a.json`，控制台原样输出在 `run.log`。

复现：`node scripts/snowfx52_real_gpu.mjs --out <目录> --baseline ac7c5c1a`（约 6 秒；独立临时 profile 的无头 Chrome，不读写、不连正在运行的
Chrome／ZCode）。每个 JSON 带 `stamp`（被测提交 `c30a370c`、工作树不干净＝R2 未提交、对照组 `ac7c5c1a`）。

## 采集时点

**最终一次：2026-12-25 15:0x（+08:00）在提交 `51323765`（终审修正，工作树干净，`stamp` 记 head 与 treeClean）上重采**，脚本退出码 0、
14 项 `VERIFIED`（`run.log`）。相对上一版只动了计时（自检 85.1 ms、回读延迟 p95 17–18 ms），逐点位置差、质量、铲斗段与基线对照的数值
逐位相同——终审修正没有碰 17／19 的 WGSL 与 CPU 求解器（`../stamp.json` 的 sha256 一节可对照）。

此前：2026-12-25 13:5x（+08:00）在提交 `41ac3a04`（工作树干净，`stamp` 记 head 与 treeClean）上采集；代码＝`fork/main 60ba7183` ＋ R2，
snowtale 1.5.11。07:27 在未提交的冻结快照上采过一次（基线 `c30a370c`），结论逐项相同、只有计时抖动——两次之间主题包分片、
17／19 的 WGSL 与 CPU 求解器字节都没变（`../stamp.json` 的 sha256 一节可逐个对照）。被测 WGSL 与 CPU 求解器在 R2 里只动了接入与
计数（P1-01 的几何提交计数、P1-04 的单 encoder 单 submit），核心算法没改——所以下面的数值与对照组逐位相同。

## 结果（全部 `VERIFIED`，脚本退出码 0）

| 项目 | 结果 | 怎么取的 |
|---|---|---|
| 真实 GPU 适配器 | `vendor: apple`、`architecture: metal-3`、非回退适配器；安全上下文、compute shader 阶段 4 | `navigator.gpu.requestAdapter()` |
| 与 WebGL2 共存 | `webgl2Coexists: true`（主题的 PixiJS WebGL2 与 WebGPU 计算在同一页面） | 同页再开 WebGL2 上下文 |
| 探测→自检 | `probing → probed → selftest → ready`，探测 0.4 ms，自检 85.1 ms | 管理器状态机 |
| **生产自检** | **ready**：位置差 RMS 0.0078 px、中位 0.0045 px，质心差 0.006 px，铲斗段零穿透、推雪 15.36 px，Jp 差 6e-8 | 256 点 × 30 帧 × 8 子步，GPU 对 CPU 参考解 |
| 五个规模档（n＝64／128／256／512／1024） | 每档质量守恒、每步都有回读（`missingReadbacks: 0`、`rejected: 0`），设备校验错误 0，非有限值 0 | 每档 70 帧真实派发 |
| 扰动验证 | 把第 100 个点挪 4 px：该点位移 4.000 px，其余点最大变化 0.00004 px（输出确实跟着输入走，不是缓存或空转） | `perturbation` |
| 生产 WGSL 编译 | 零错误（`wgslErrors: []`，compute 阶段 4 个入口） | `createShaderModule` ＋ `getCompilationInfo` |
| 落地前 GPU＝CPU | 第 30 子步前逐点位置差 ≤0.026 px（126 点自由落体） | `substep-compare.json` 逐子步回读对 CPU `stepFixed` |
| 铲斗段 | 240 子步每一子步都没有材料点落到铲面后侧（GPU 0／CPU 0）；质心 GPU 51.859,49.83 对 CPU 51.877,49.901 | `substep-blade.json` |
| 基线 ac7c5c1a 自己的自检 | ready，统计量与 R2 逐项相同 | `selftest-baseline-ac7c5c1a.json` |
| 基线 ac7c5c1a 的 240 子步对照（不参与判定） | 末步位置差 max 2.9125 px、RMS 0.90 px——与 R2 **逐位相同** | `substep-baseline-ac7c5c1a.json` |

## 性能档位（这台机器上 GPU 划不划算的原始数据）

| 点数 | CPU 步 p50／p95 | GPU 提交 p50／p95 | 回读延迟 p50／p95 | 70 帧后 GPU 对 CPU 位置差 max | 缓冲字节 |
|---|---|---|---|---|---|
| 64 | 0.1／0.2 ms | 0.0／0.2 ms | 16.2／18.2 ms | 0.48 px | 36 KiB |
| 128 | 0.2／0.3 ms | 0.0／0.1 ms | 16.3／18.0 ms | 5.77 px | 52 KiB |
| 256 | 0.3／0.3 ms | 0.0／0.1 ms | 16.2／17.9 ms | 4.57 px | 84 KiB |
| 512 | 0.6／0.7 ms | 0.0／0.1 ms | 15.7／17.8 ms | 8.94 px | 148 KiB |
| 1024 | 1.1／1.2 ms | 0.0／0.1 ms | 15.6／17.1 ms | 9.89 px | 276 KiB |

读法：GPU 每步只省 0.1–1.1 ms 的主线程时间，却把结果推迟 15–18 ms（一帧）才回到画面；AUTO 的交棒线（CPU p90 ≥4 ms 且端到端 ≤33.4 ms）
在这台机器上够不着，落 `cpu-only` 是正确结论（真机上的 AUTO 证据见 `../real-host/`）。「位置差」是 F32 GPU 对 F64 CPU 参考解在几百子步后的
发散（颗粒碰撞是混沌的），不是误差界；质量两边都守恒。

## 如实说的边界

- 这一层证明的是「生产 WGSL 在真实 GPU 上能编译、能跑、自检链路如实、落地前与 CPU 一致」。它**不**证明 ZCode 的隔离世界里 WebGPU 可用——
  那一层的证据（ZCode 4.2.1 隔离实例里 `gpuState: ready`、四种计算模式的采样）在 `../real-host/`。
- 五个规模档的缓冲字节合计 <300 KiB，离 ≤4 MiB 的预算很远；没有测更大的点数（补丁上限 1024 点，`ZU_MPM_PATCH_MAX_POINTS`）。
- 只在 Apple M4 Pro／macOS 27 上跑过；别的 GPU（尤其 Windows 的 D3D12／Intel 驱动）没有数据。
