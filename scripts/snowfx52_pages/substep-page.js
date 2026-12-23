/* SnowFX 5.2 真实 WebGPU 验证的页面脚本（由 scripts/snowfx52_real_gpu.mjs 注入无头 Chrome）。
 * 逐子步对照：用生产 WGSL 直接建管线，每子步读回全部粒子字段与 CPU 参考解比对。
 * 占位符（注入前替换，注释里不写原名——源码字符串里的块注释结束符会提前关掉这段注释）：
 *   SRC＝17/18/19 的生产源码；WGSL_OVERRIDE／WGSL_TAG＝对照组的 WGSL 文本与标签；
 *   BLADE＝铲斗段参数（null＝自由落体场景；给对象时跑生产自检的铲斗扫掠场景，每子步带铲斗参数）。
 * 层级：Chromium 无头＋真实 GPU 适配器——不是 ZCode Electron 隔离世界里的验证。
 * 本文件不是 CommonJS 模块，不被任何测试或构建引用。
 */
// 单子步级诊断（真实 GPU）：用生产 WGSL 直接建管线，逐子步读回全部粒子字段，对比 CPU 参考解。
(async () => {
  const out = {};
  const BLADE = __BLADE__;   // { x, vx, top, tan, groundY }
  const m = new Function(__SRC__ + '\nreturn { zuMpmCreateSolver, ZU_GPU_MPM_WGSL, ZU_GPU_MPM_PARTICLE_FLOATS, ZU_GPU_MPM_MU0, ZU_GPU_MPM_LAMBDA0 };')();
  const WGSL = __WGSL_OVERRIDE__ || m.ZU_GPU_MPM_WGSL;   // 对照组：换入修复前的 WGSL 文本
  out.wgslTag = __WGSL_TAG__;
  const F16 = m.ZU_GPU_MPM_PARTICLE_FLOATS;
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const errors = [];
  device.addEventListener('uncapturederror', (ev) => errors.push(String(ev.error && ev.error.message || ev.error)));
  const module = device.createShaderModule({ code: WGSL });
  const info = await module.getCompilationInfo();
  out.wgslErrors = info.messages.filter((x) => x.type === 'error').map((x) => x.message);
  const bgl = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 80 } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const pipe = (entry) => device.createComputePipeline({ layout, compute: { module, entryPoint: entry } });
  const P = { clear: pipe('clearGrid'), p2g: pipe('p2g'), grid: pipe('gridStep'), g2p: pipe('g2p') };
  const N = BLADE ? 256 : 126, GRID = 48 * 24, LAYERS = 7, EDGE = 7.25, TH = 20;   // 生产 18 的布点规则：厚 20px、7 层（层厚 2.857px）、列距 5px
  const particles = device.createBuffer({ size: N * F16 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const grid = [0, 1, 2].map(() => device.createBuffer({ size: GRID * 4, usage: GPUBufferUsage.STORAGE }));
  const dummy = device.createBuffer({ size: 1024, usage: GPUBufferUsage.STORAGE });
  const params = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const readback = device.createBuffer({ size: N * F16 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const bindGroup = device.createBindGroup({ layout: bgl, entries: [
    { binding: 0, resource: { buffer: params, size: 80 } }, { binding: 1, resource: { buffer: particles } },
    { binding: 2, resource: { buffer: grid[0] } }, { binding: 3, resource: { buffer: grid[1] } },
    { binding: 4, resource: { buffer: grid[2] } }, { binding: 5, resource: { buffer: dummy } }] });
  const cfg = { gridW: 48, gridH: 24, dx: 2.5, gravity: 980, groundY: 50, hardening: 12, mu0: m.ZU_GPU_MPM_MU0, lambda0: m.ZU_GPU_MPM_LAMBDA0,
    thetaC: 0.03, thetaS: 0.009, groundFriction: 0.35, bladeX: 1e9, bladeVx: 0, bladeTop: 0 };
  if (BLADE) cfg.groundY = BLADE.groundY;
  const dt = 1 / 480;
  const u32 = new Uint32Array(new ArrayBuffer(80)), f32 = new Float32Array(u32.buffer);
  u32[0] = cfg.gridW; u32[1] = cfg.gridH; f32[2] = cfg.dx; f32[3] = dt; f32[4] = cfg.gravity; f32[5] = cfg.groundY / cfg.dx;
  u32[6] = N; u32[7] = 0; f32[8] = cfg.hardening; f32[9] = cfg.mu0; f32[10] = cfg.lambda0; f32[11] = cfg.thetaC; f32[12] = cfg.thetaS;
  f32[13] = cfg.groundFriction; f32[18] = 4 / (cfg.dx * cfg.dx); f32[19] = cfg.groundY;
  // 初始布点＝生产自检的布点（铲斗段：贴地的 16×16 块，首点 y＝53）
  const init = new Float32Array(N * F16);
  for (let k = 0; k < N; k++) {
    const o = k * F16;
    if (BLADE) { init[o] = 20 + (k % 16) * 2.2; init[o + 1] = 53 - Math.floor(k / 16) * 2.2; }
    else { const col = Math.floor(k / LAYERS), ly = k % LAYERS; init[o] = EDGE + col * 5; init[o + 1] = 50 - (ly + 0.5) * (TH / LAYERS); }
    init[o + 4] = 1; init[o + 7] = 1; init[o + 12] = 1; init[o + 13] = 1;
  }
  device.queue.writeBuffer(particles, 0, init);
  const cpu = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: cfg.groundY });
  for (let q = 0; q < N; q++) cpu.setParticle(q, init[q * F16], init[q * F16 + 1], 0, 0, 1, 0, 1);
  const cp = new Float64Array(N * 2), cv = new Float64Array(N * 2), cj = new Float64Array(N);
  const rows = [];
  let sub = 0;
  async function substep() {
    // 每子步写参数槽：与生产 writeParams／17 的逐子步推进同一序列（第 s 个子步的铲刃＝x＋vx·dt·s）
    if (BLADE) { f32[14] = BLADE.x + BLADE.vx * dt * sub; f32[15] = BLADE.vx; f32[16] = BLADE.top; f32[17] = BLADE.tan; }
    device.queue.writeBuffer(params, 0, u32.buffer);
    sub++;
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    for (const [p, n] of [[P.clear, GRID], [P.p2g, N], [P.grid, GRID], [P.g2p, N]]) { pass.setPipeline(p); pass.setBindGroup(0, bindGroup, [0]); pass.dispatchWorkgroups(Math.ceil(n / 64)); }
    pass.end();
    enc.copyBufferToBuffer(particles, 0, readback, 0, N * F16 * 4);
    device.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const raw = new Float32Array(readback.getMappedRange().slice(0));
    readback.unmap();
    return raw;
  }
  const maxOf = (f) => { let m = 0; for (let k = 0; k < N; k++) m = Math.max(m, f(k)); return m; };
  let rawLast = null, shortSnap = null;
  if (BLADE) cpu.setBlade(BLADE.x, BLADE.top, BLADE.vx, BLADE.tan);
  // 铲斗段专用：斗顶以下、落到铲面后侧的点数（GPU／CPU），以及两边的质心
  // 第 step 个子步的碰撞用的是推进前的铲面（X0＋vx·dt·(step−1)）；投影留 0.05px 余量，超过它才算穿透
  const behind = (px, py, step) => { let c = 0; for (let k = 0; k < N; k++) { const h = BLADE.groundY - py[k]; if (py[k] >= BLADE.top - cfg.dx && px[k] < BLADE.x + BLADE.vx * dt * (step - 1) - Math.max(0, h) * BLADE.tan - 0.06) c++; } return c; };
  const centroid = (px, py) => { let x = 0, y = 0; for (let k = 0; k < N; k++) { x += px[k]; y += py[k]; } return [x / N, y / N]; };
  const gx = new Float64Array(N), gy = new Float64Array(N), cxp = new Float64Array(N), cyp = new Float64Array(N);
  /* 铲斗段：每一子步都数「落到铲面后侧」的点数并记全程最大值——采样行（前 8 个与每 20 个一个）只是其中一部分，
     「零穿透」的证据必须是全程的。 */
  const behindAll = { gpu: 0, cpu: 0 };
  for (let s = 1; s <= 240; s++) {
    const raw = await substep();
    rawLast = raw;
    cpu.stepFixed(dt, 1);   // CPU 同步推进到同一子步，再比
    cpu.readPositions(cp); cpu.readVelocities(cv); cpu.readDensityJp(cj);
    if (s === 30 || s === 100) {   // 落地前：纯自由落体＋初始应力松弛，公式错在这里就会露头
      let mp = 0, mv = 0, sp = 0, sv = 0;
      for (let k = 0; k < N; k++) { const dp = Math.hypot(raw[k * F16] - cp[k * 2], raw[k * F16 + 1] - cp[k * 2 + 1]), dv = Math.hypot(raw[k * F16 + 2] - cv[k * 2], raw[k * F16 + 3] - cv[k * 2 + 1]); mp = Math.max(mp, dp); mv = Math.max(mv, dv); sp += dp * dp; sv += dv * dv; }
      (shortSnap = shortSnap || {})[s] = { maxPosDiff: mp, rmsPosDiff: Math.sqrt(sp / N), maxVelDiff: mv, rmsVelDiff: Math.sqrt(sv / N) };
    }
    cpu.readPositions(cp); cpu.readVelocities(cv); cpu.readDensityJp(cj);
    const dPos = maxOf((k) => Math.hypot(raw[k * F16] - cp[k * 2], raw[k * F16 + 1] - cp[k * 2 + 1]));
    const dVel = maxOf((k) => Math.hypot(raw[k * F16 + 2] - cv[k * 2], raw[k * F16 + 3] - cv[k * 2 + 1]));
    const dJp = maxOf((k) => Math.abs(raw[k * F16 + 12] - cj[k]));
    const maxVel = maxOf((k) => Math.hypot(cv[k * 2], cv[k * 2 + 1]));
    // 质量守恒（GPU 侧质量字段不变）
    let mass = 0; for (let k = 0; k < N; k++) mass += raw[k * F16 + 13];
    let nonFinite = 0; for (let k = 0; k < N * F16; k++) if (!Number.isFinite(raw[k])) nonFinite++;
    if (BLADE) {
      for (let k = 0; k < N; k++) { gx[k] = raw[k * F16]; gy[k] = raw[k * F16 + 1]; cxp[k] = cp[k * 2]; cyp[k] = cp[k * 2 + 1]; }
      behindAll.gpu = Math.max(behindAll.gpu, behind(gx, gy, s)); behindAll.cpu = Math.max(behindAll.cpu, behind(cxp, cyp, s));
    }
    if (s <= 8 || s % 20 === 0) {
      const row = { s, dPos: +dPos.toFixed(6), dVel: +dVel.toFixed(4), dJp: +dJp.toExponential(2), maxVel: +maxVel.toFixed(1), mass: +mass.toFixed(6), nonFinite, cpuResets: cpu.stats().resets };
      if (BLADE) {
        const cg = centroid(gx, gy), cc = centroid(cxp, cyp);
        row.blade = { bladeX: +(BLADE.x + BLADE.vx * dt * (s - 1)).toFixed(3), behindGpu: behind(gx, gy, s), behindCpu: behind(cxp, cyp, s), centroidGpu: cg.map((v) => +v.toFixed(3)), centroidCpu: cc.map((v) => +v.toFixed(3)) };
      }
      rows.push(row);
    }
    if ((BLADE ? [120, 160, 168, 172, 176, 180, 200] : [1, 2, 10, 60]).includes(s)) {   // 差异最大的粒子：GPU 与 CPU 的 16 个字段逐个对比
      let worst = 0, worstD = -1;
      for (let k = 0; k < N; k++) { const d = Math.hypot(raw[k * F16] - cp[k * 2], raw[k * F16 + 1] - cp[k * 2 + 1]); if (d > worstD) { worstD = d; worst = k; } }
      const g = Array.from(raw.slice(worst * F16, worst * F16 + 16)), c = cpu.debugParticle(worst);
      const names = ['px', 'py', 'vx', 'vy', 'F00', 'F01', 'F10', 'F11', 'C00', 'C01', 'C10', 'C11', 'Jp', 'mass', 'mat', 'pad'];
      (out.worst = out.worst || []).push({ s, k: worst, fields: names.map((n, i) => [n, +g[i].toFixed(6), +c[i].toFixed(6), +(g[i] - c[i]).toExponential(2)]) });
    }
  }
  out.rows = rows;
  // 鲁棒统计（240 子步后）：RMS／中位数／90 分位，质心与总动能——对个别粒子的混沌分叉不敏感
  {
    const stat = (f) => { const a = []; for (let k = 0; k < N; k++) a.push(f(k)); a.sort((x, y) => x - y); const q = (p) => a[Math.min(N - 1, Math.floor(N * p))];
      return { max: a[N - 1], p90: q(0.9), p50: q(0.5), rms: Math.sqrt(a.reduce((s2, v) => s2 + v * v, 0) / N) }; };
    const raw0 = init;
    const dispG = (k) => Math.hypot(raw0[k * F16] - 0, 0);
    out.final = {
      posDiff: stat((k) => Math.hypot(rawLast[k * F16] - cp[k * 2], rawLast[k * F16 + 1] - cp[k * 2 + 1])),
      velDiff: stat((k) => Math.hypot(rawLast[k * F16 + 2] - cv[k * 2], rawLast[k * F16 + 3] - cv[k * 2 + 1])),
      jpDiffAbs: stat((k) => Math.abs(rawLast[k * F16 + 12] - cj[k])),
      centroidDiff: Math.hypot(rawLast.reduce((s, v, i) => i % F16 === 0 ? s + v : s, 0) / N - Array.from(cp).filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0) / N,
        rawLast.reduce((s, v, i) => i % F16 === 1 ? s + v : s, 0) / N - Array.from(cp).filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0) / N),
      kineticGpu: rawLast.reduce((s, v, i) => i % F16 === 2 ? s + v * v : (i % F16 === 3 ? s + v * v : s), 0) / 2,
      kineticCpu: cv.reduce((s, v) => s + v * v, 0) / 2,
      // 落地前的短程一致性（第 100 子步的快照）
    };
    out.shortRange = shortSnap;
    out.final.behindAllSubsteps = BLADE ? { gpu: behindAll.gpu, cpu: behindAll.cpu, substeps: 240 } : null;   // 全程每一子步的铲面后侧点数最大值
  }
  out.errors = errors;
  out.cpuStats = cpu.stats();
  device.destroy();
  return out;
})()
