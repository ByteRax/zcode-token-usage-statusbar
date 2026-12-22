/* SnowFX 5.2 · 真实 WebGPU 验证证据的 README 生成器（手动工具，不进任何测试门禁）。
 *
 * evidence/snowfx52/real-gpu/README.md 里的数字全部取自同目录的 JSON（由 scripts/snowfx52_real_gpu.mjs 与
 * 真机冒烟用例的变异记录产出），不手抄——收口审查第二轮 R2 发现手写的表格与重跑后的 JSON 对不上。
 * 固定的叙述文字写在这里；每次重跑证据后执行一次：
 *   node scripts/snowfx52_real_gpu.mjs --out evidence/snowfx52/real-gpu --baseline 34ef1a1d
 *   node scripts/snowfx52_evidence_readme.mjs
 *   （mutations.json 由 scripts/snowfx52_real_gpu_mutations.mjs 产出。）
 * 零 npm 依赖；只读同目录 JSON、只写 README.md。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(import.meta.url), '..');
const DIR = resolve(here, '..', 'evidence', 'snowfx52', 'real-gpu');
const load = (name) => JSON.parse(readFileSync(join(DIR, name), 'utf8'));
const main = load('selftest-and-tiers.json'), cmp = load('substep-compare.json').result, base = load('substep-baseline-34ef1a1d.json').result;
const blade = load('substep-blade.json').result, bself = load('selftest-baseline-34ef1a1d.json').result;
const mutRec = load('mutations.json'), muts = mutRec.mutations;
const r = main.result, st = main.stamp;
const ready = r.states.find((x) => x.s === 'ready').d;
const f = (v, n = 2) => (typeof v === 'number' ? v.toFixed(n) : String(v));
const row = (res, s) => res.rows.find((x) => x.s === s);
const pair = (res, s) => `${f(row(res, s).dPos, 3)} px／${f(row(res, s).dVel, 1)} px/s`;
const fc = cmp.final, fb = base.final, bf = blade.final, all = bf.behindAllSubsteps || { gpu: null, cpu: null, substeps: null };
const tiers = r.tiers.map((t) => `| ${t.n} | ${t.substeps} | ${f(t.cpuStepMs.p50)} / ${f(t.cpuStepMs.p95)} ms | ${f(t.gpuSubmitMs.p50)} / ${f(t.gpuSubmitMs.p95)} ms | ${f(t.readbackLatencyMs.p50, 1)} / ${f(t.readbackLatencyMs.p95, 1)} ms | ${f(t.maxPosDiffPx)} / ${f(t.p95PosDiffPx)} px | ${t.massConserved ? '是' : '否'} / ${t.missingReadbacks === 0 ? '是' : '否'} |`).join('\n');
const le120 = Math.max(...blade.rows.filter((x) => x.s <= 120).map((x) => x.dPos));
const spike = blade.rows.reduce((a, x) => (x.dPos > a.dPos ? x : a), blade.rows[0]);
const late = blade.rows.filter((x) => x.s >= 180).map((x) => x.dPos);
const small = (v) => (v === 0 ? '0' : v.toFixed(6).replace(/0+$/, ''));
const first8 = cmp.rows.slice(0, 8).map((x) => small(x.dPos)).join('、');
const cpuLo = Math.min(...r.tiers.map((t) => t.cpuStepMs.p50)), cpuHi = Math.max(...r.tiers.map((t) => t.cpuStepMs.p50));
const gpuHi = Math.max(...r.tiers.map((t) => Math.max(t.gpuSubmitMs.p50, t.gpuSubmitMs.p95)));
const latLo = Math.min(...r.tiers.map((t) => t.readbackLatencyMs.p50)), latHi = Math.max(...r.tiers.map((t) => t.readbackLatencyMs.p95));
const mutRows = muts.map((m) => `| ${m.mutation} | ${m.killed ? '红' : '**绿（存活）**'} | \`${String(m.message).replace(/\|/g, '\\|')}\` |`).join('\n');
const killed = muts.filter((m) => m.killed).length;

const text = `# SnowFX 5.2 · 真实 WebGPU 验证证据

**层级声明**：以下是「HeadlessChrome 159（Apple M4 Pro，macOS 27.2，Apple Metal 适配器 \`apple/metal-3\`，
\`isFallbackAdapter:false\`）」上的验证，生产源码（\`src/theme-pack/snowtale/17、18、19\`）原样注入。**不是** ZCode 4.2.1
（Electron 44.7.0）隔离世界里的验证——那一层的证据另见 \`evidence/snowfx52/real-host/\`（2026-12-23 经本地直连部署后只读取证：
隔离世界里自检同样通过，\`gpuState: "ready"\`）。

本文件的表格数字由 \`scripts/snowfx52_evidence_readme.mjs\` 从同目录 JSON 生成，不手抄。复现：

\`\`\`sh
node scripts/snowfx52_real_gpu.mjs --out evidence/snowfx52/real-gpu --baseline 34ef1a1d
node scripts/snowfx52_evidence_readme.mjs
\`\`\`

（独立临时 profile 的无头 Chrome，用完即清，不读写、不连正在运行的 Chrome／ZCode；本机没有 WebGPU 或适配器是软件回退时
报 UNVERIFIED 并以非零码退出。）采集时间与环境写在每个 JSON 的 \`stamp\`：本批 ${st.date}，Node ${st.node}，darwin arm64；
被测代码 head ${st.head ? '\`' + st.head + '\`' : '未知（采集处不是 git 仓库）'}，采集时工作树${st.treeClean === null ? '未知' : st.treeClean ? '干净' : '有未提交改动'}；对照组 ${st.baseline ? '\`' + st.baseline + '\`' : '无'}。
日常回归入口是 \`tests/theme-snowfx-52-gpu-real.test.cjs\`（自检＋铲斗段＋退化材料点，约 0.7 s；没有 Chrome／WebGPU 或适配器是
软件回退时用 \`t.skip\` 显式跳过，跳过记为 SKIP、不是通过）。

文件：\`selftest-and-tiers.json\`（生产自检＋五档基准＋扰动）、\`substep-compare.json\`（自由落体 240 子步逐点对照）、
\`substep-blade.json\`（铲斗扫掠段逐子步对照）、\`selftest-baseline-34ef1a1d.json\` 与 \`substep-baseline-34ef1a1d.json\`
（main 34ef1a1d＝本 PR 合并基线的对照组，不参与通过判定）、\`mutations.json\`（真机冒烟用例的变异记录）。

## 1. 基线（main 34ef1a1d，本 PR 的合并基线）的 WGSL 在真机上与自己的 CPU 参考解对不上

\`selftest-baseline-34ef1a1d.json\`：把基线提交的 17＋18＋19 原样注入，跑基线自己的生产自检，结果是
\`${bself.selfTest}\`，原因 \`${bself.lastError.reason}\`（GPU 与 CPU 的最大速度差 ${f(bself.lastError.maxVelDiff, 1)} px/s）。
**基线的 GPU 自检在真机上从未通过**；Node 的假设备执行不了 WGSL，所以既有单测发现不了。

逐子步对照（\`substep-baseline-34ef1a1d.json\` 对 \`substep-compare.json\`）：同一布点（126 点、厚 20 px、7 层）、同一
CPU 参考解、同一参数槽，只有 WGSL 不同。

- 前 4 个子步新旧两版 WGSL 彼此逐位相同（雪块还没落到任何东西上）；新版对 CPU 从第 3 子步起只有单精度舍入差——
  前 8 个子步的最大位置差依次是 ${first8} px。
- 差异从落地接触（约第 26 个子步）开始分岔：

| 指标 | main 34ef1a1d 的 WGSL | SnowFX 5.2 的 WGSL |
|---|---|---|
| 第 40 子步（落地碰撞中）最大位置差 / 速度差 | ${pair(base, 40)} | ${pair(cmp, 40)} |
| 第 60 子步（落地碰撞中）最大位置差 / 速度差 | ${pair(base, 60)} | ${pair(cmp, 60)} |
| 240 子步 位置差 中位数 / RMS / 最大 | ${f(fb.posDiff.p50)} / ${f(fb.posDiff.rms)} / ${f(fb.posDiff.max)} px | ${f(fc.posDiff.p50)} / ${f(fc.posDiff.rms)} / ${f(fc.posDiff.max)} px |
| 240 子步 速度差 RMS | ${f(fb.velDiff.rms, 1)} px/s | ${f(fc.velDiff.rms, 1)} px/s |
| 240 子步 塑性 Jp 差 最大 / 90 分位 | ${fb.jpDiffAbs.max.toFixed(4)} / ${fb.jpDiffAbs.p90.toFixed(4)} | ${fc.jpDiffAbs.max.toExponential(1)} / ${fc.jpDiffAbs.p90.toExponential(1)} |
| 240 子步 质心偏差 | ${f(fb.centroidDiff)} px | ${f(fc.centroidDiff)} px |
| 240 子步 总动能（CPU ${f(fc.kineticCpu, 0)}） | ${f(fb.kineticGpu, 0)}（${(fb.kineticGpu / fc.kineticCpu * 100).toFixed(0)}%） | ${f(fc.kineticGpu, 0)}（${(fc.kineticGpu / fc.kineticCpu * 100).toFixed(0)}%） |

三处根因都在 \`19-gpu-mpm.js\` 的 WGSL 里：

1. 极分解读回的两个下标写反——\`mat2x2\` 是列主序构造，吐出来的是 R 的转置，偏应力的非对角项一直用错。
2. 形变梯度更新写成 \`g*F\`（等于 F·G），CPU 是 \`(I+dt·C)·F\`。
3. 越出内域的粒子 CPU 钳回、GPU 照常求值。

真机冒烟用例的变异记录——由 \`scripts/snowfx52_real_gpu_mutations.mjs\` 在只读副本上产出（每处只改一个 WGSL 片段，其余不动；\`mutations.json\`，head \`${mutRec.head}\`，${mutRec.date}）：

| 变异 | 结果 | 用例报出的原因（「生产自检通过」＝变异后自检仍然通过，用例据此判红） |
|---|---|---|
${mutRows}

${killed}／${muts.length} 被抓；未变异时通过。根因 3（边界钳回）没有单列变异——它的效果并在自检统计里。另：基线自检只查着色器编译错误，
设备校验错误是静默的；旧判据「全部粒子的最大速度差」量的是落地碰撞后的混沌轨迹。5.2 的自检判据换成鲁棒统计
（RMS／中位数／质心／动能比），NaN／Inf／全零／无位移／质量不守恒的判据原样保留。

## 2. SnowFX 5.2 的真机结果（\`selftest-and-tiers.json\`）

- 环境：\`navigator.gpu\` 可用，WebGL2 与 WebGPU 同页共存（\`webgl2Coexists:${r.webgl2Coexists}\`），设备上限
  \`maxComputeInvocationsPerWorkgroup:${r.deviceLimits.maxComputeInvocationsPerWorkgroup}\`、\`maxStorageBufferBindingSize:${r.deviceLimits.maxStorageBufferBindingSize / 1048576} MiB\`；设备校验错误 ${r.gpuErrors.length} 条。
- 生产自检 \`${r.selfTest}\`（${f(r.selfTestMs, 1)} ms）：位置差 RMS ${ready.posDiffRms.toFixed(4)} px、中位数 ${ready.posDiffMedian.toFixed(4)} px、速度差 RMS ${f(ready.velDiffRms)} px/s、
  质心差 ${f(ready.centroidDiff, 4)} px、动能比 ${f(ready.kineticRatio, 3)}、塑性差 ${ready.jpDiff.toExponential(1)}；
  铲斗扫掠段穿透 ${ready.bladePenetration}、推走 ${f(ready.bladePushPx)} px、质心差 ${f(ready.bladeCentroidDiff, 4)} px。
- 扰动：只把第 100 个材料点挪 4 px，回读里它变化 ${f(r.perturbation.movedPointChangePx, 3)} px、其余点最大变化 ${r.perturbation.maxOtherPointChangePx.toExponential(1)} px——GPU 输出确实来自上传的数据。
- 自检后管理器零在册 runner、零缓冲；\`dispose\` 后状态 \`${r.afterDispose.state}\`、计数全零（\`afterDispose\`）。

五档基准（生产布点规则：层厚 20/7 px、列距 5 px；生产时间步计划＝18 的子步上限；60 步，每步等回读）：

| 点数 | 子步 | CPU 步 p50/p95 | GPU 提交 p50/p95 | 回读延迟 p50/p95 | 位置差 max/p95 | 质量守恒 / 每步有回读 |
|---|---|---|---|---|---|---|
${tiers}

## 3. 逐子步对照

**自由落体（\`substep-compare.json\`）**：第 30 子步最大位置差 ${cmp.shortRange[30].maxPosDiff.toFixed(4)} px（RMS ${cmp.shortRange[30].rmsPosDiff.toFixed(4)}）、
最大速度差 ${f(cmp.shortRange[30].maxVelDiff)} px/s；第 100 子步 ${cmp.shortRange[100].maxPosDiff.toFixed(3)} px。240 子步后位置差中位数
${f(fc.posDiff.p50, 3)} px、RMS ${f(fc.posDiff.rms)} px、最大 ${f(fc.posDiff.max)} px——个别粒子在落地碰撞的混沌轨迹上分叉，
绝大多数点贴着 CPU。这不是 GPU 特有的：两份不同精度／优化的实现在这个规模上都会分叉（单精度、原子累加顺序、FMA）。

**铲斗扫掠段（\`substep-blade.json\`）**：贴地 16×16 雪块被斜铲面（tan 0.58）以 90 px/s 推 0.5 s。

- 全程 ${all.substeps} 个子步每一子步都数了「落到铲面后侧」的材料点：GPU 最多 ${all.gpu} 个、CPU 最多 ${all.cpu} 个——**零穿透**。
- 第 30 子步最大位置差 ${blade.shortRange[30].maxPosDiff.toFixed(4)} px、第 120 子步 ${f(row(blade, 120).dPos, 4)} px；第 120 子步之前的采样点（每 20 子步一个）都不超过 ${f(le120, 4)} px；
  第 ${spike.s} 子步有一个粒子分叉到 ${f(spike.dPos)} px，第 180 子步起的采样点都在 ${f(Math.min(...late))}–${f(Math.max(...late))} px；
  240 子步后位置差中位数 / RMS ${f(bf.posDiff.p50, 3)} / ${f(bf.posDiff.rms, 3)} px，质心差 ${f(bf.centroidDiff, 4)} px，塑性差 ${bf.jpDiffAbs.max.toExponential(1)}，动能比 ${(bf.kineticGpu / bf.kineticCpu).toFixed(2)}。

## 4. 结论与分级

| 项目 | 状态 | 依据 |
|---|---|---|
| GPU Compute 实际执行（真实适配器上 dispatch＋回读） | VERIFIED | 零回退适配器、扰动响应、零校验错误 |
| GPU 与 CPU 结果一致（公式与数值） | VERIFIED（有上述混沌分叉的上界） | 自检统计、三段逐子步对照 |
| 铲斗扫掠碰撞在 GPU 上零穿透 | VERIFIED | \`substep-blade.json\` 的 \`behindAllSubsteps\` |
| GPU 替代 CPU 主求解的收益 | 实测无收益 | CPU 64–1024 点 ${f(cpuLo)}–${f(cpuHi)} ms/步（p50），远低于 AUTO 交棒线 4 ms；GPU 提交 ≤${f(gpuHi)} ms 但回读往返 ${latLo.toFixed(1)}–${latHi.toFixed(1)} ms/步 |
| ZCode Electron 隔离世界里的 WebGPU | VERIFIED（自检通过；GPU 主求解仍未启用） | \`../real-host/\`：部署后只读探针读到 \`gpuState: ready\`，统计量与本文件一致 |

AUTO 因此在本机落在 \`cpu-only\`；\`gpu-primary\`（检查点＋质量对账＋超龄接管）与 \`mirror-validate\` 保留为显式可选模式
（\`tests/theme-snowfx-52-gpu-mode.test.cjs\`）。镜像模式下渲染用 GPU 位置、排水用 CPU 位置，长时间会有上表量级的分叉，
所以它只用于诊断，不做生产默认。回读往返约等于 60 Hz 的一帧：更高刷新率的屏幕上 GPU 结果会更旧，会贴着 2 步的
新鲜度上限；这一点没有在真机上按帧节奏量过（已知遗留）。这里的耗时是本机这一台机器的实测，不代表别的设备。
`;

writeFileSync(join(DIR, 'README.md'), text);
process.stdout.write(`README 已生成：${join(DIR, 'README.md')}（${Buffer.byteLength(text)} 字节）\n`);
