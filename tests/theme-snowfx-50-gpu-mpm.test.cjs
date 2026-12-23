'use strict';
/* SnowFX 5.0 · 19-gpu-mpm 的 JS 层单测（工厂校验、状态机、有界回退；真机 dispatch 数值对照在
 * 隔离实例取证，见交付报告——Node 测试环境无 WebGPU，这里验证 probe 的无 WebGPU 路径）。 */

const test = require('node:test');
const assert = require('node:assert');
const { loadFragments } = require('./helpers/theme-pack-load.cjs');

/* SnowFX 5.2：粒子布局的事实源在 17（ZU_MPM_PARTICLE_F），19 引用它——装载时 17 必须在前（与包内名序一致）。 */
const ctx = loadFragments(['17-mpm-solver.js', '19-gpu-mpm.js']);

test('GPU MPM 工厂：参数校验与无 WebGPU 环境的有界失败', async () => {
  assert.throws(() => ctx.zuGpuMpmCreate({}));
  const states = [];
  const g = ctx.zuGpuMpmCreate({ onState: (s) => states.push(s) });
  assert.equal(g.state, 'idle');
  const p = await g.probe();
  /* Node 测试环境无 navigator.gpu → probe 走 no-webgpu 失败路径、计一次失败（上限 2 次内回 idle）。 */
  assert.ok(['failed', 'idle'].includes(p), '无 WebGPU 时如实失败: ' + p);
  assert.ok(g.failCount >= 1);
  await assert.rejects(() => g.selfTest(), '未 probe 不能自检');
  g.dispose();
  assert.equal(g.state, 'idle');
});

test('GPU MPM：失败两次后停止自动探测（有界重试，goal 12.7）', async () => {
  const g = ctx.zuGpuMpmCreate({ onState: () => { } });
  await g.probe();   /* 第一次失败：MAX_FAIL=2 内 → 回 idle 允许重试 */
  await g.probe();   /* 第二次失败 → failed */
  const after2 = g.failCount;
  assert.equal(after2, 2, '两次失败计满: ' + after2);
  await g.probe();   /* failed 状态下 probe 直接返回、不再探测 */
  assert.equal(g.failCount, 2, 'failed 后不再消耗重试');
  g.dispose();
});

test('GPU MPM：WGSL 文本包含关键管线段与定点常量（静态守卫）', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'theme-pack', 'snowtale', '19-gpu-mpm.js'), 'utf8');
  for (const needle of ['fn p2g', 'fn gridStep', 'fn g2p', 'atomicAdd(&gridMass[idx]', '65536.0', 'thetaC', 'polarR',
    'array<atomic<i32>>', 'getCompilationInfo', 'atomicLoad(&gridMass[idx]', 'atomicStore(&gridMomX[idx]']) {
    assert.ok(src.includes(needle), 'WGSL/JS 缺少 ' + needle);
  }
  /* 真机教训（2026-12-22 隔离实例）：WGSL 无 isFinite 内建、atomicAdd 目标必须 atomic<i32>——
   * 编译错误是静默的（dispatch 空转、缓冲恒零），这两类错误由 selfTest 的编译信息检查拦截。 */
  assert.ok(!src.includes('isFinite(detT)'), 'WGSL 里不得使用不存在的 isFinite');
});
