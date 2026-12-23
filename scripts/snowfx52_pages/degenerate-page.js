/* SnowFX 5.2 真实 WebGPU 验证的页面脚本（由 tests/theme-snowfx-52-gpu-real.test.cjs 注入无头 Chrome）。
 * 退化材料点：三个点同在一个子步里——① 正常点 ② 形变梯度全零（det F＝0）③ 位置 NaN。
 *   · ② 的重置时机必须与 CPU（17 的 P2G）同口径：p2g 当场重置、g2p 照常推进。旧 WGSL 在 p2g 只 return、留给 g2p 重置
 *     且把位置留在原地，两侧对同一个退化点走出不同状态（收口审查第一轮 R2）。
 *   · ③ 此前完全没有守卫，floor(NaN) 与 NaN 权重会以未定义的整数写进网格。这里确认它被重置且不污染网格
 *     （③ 在场与缺席时，①② 的结果逐位相同）。
 * 占位符（注入前替换，注释里不写原名——源码字符串里的块注释结束符会提前关掉这段注释）：
 *   SRC＝17/18/19 的生产源码。WGSL 用生产的那一份，不换入对照组。
 * 层级：Chromium 无头＋真实 GPU 适配器——不是 ZCode Electron 隔离世界里的验证。
 * 本文件不是 CommonJS 模块，不被任何测试或构建引用。 */
(async () => {
  const out = { errors: [], wgslErrors: [] };
  const m = new Function(__SRC__ + '\nreturn { zuMpmCreateSolver, ZU_GPU_MPM_WGSL, ZU_GPU_MPM_PARTICLE_FLOATS, ZU_GPU_MPM_MU0, ZU_GPU_MPM_LAMBDA0 };')();
  const F = m.ZU_GPU_MPM_PARTICLE_FLOATS, N = 3, GRID = 48 * 24;
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (ev) => out.errors.push(String(ev.error && ev.error.message || ev.error)));
  const module = device.createShaderModule({ code: m.ZU_GPU_MPM_WGSL });
  const info = await module.getCompilationInfo();
  out.wgslErrors = info.messages.filter((x) => x.type === 'error').map((x) => x.message);
  if (out.wgslErrors.length) { device.destroy(); return out; }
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
  const particles = device.createBuffer({ size: N * F * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const grid = [0, 1, 2].map(() => device.createBuffer({ size: GRID * 4, usage: GPUBufferUsage.STORAGE }));
  const dummy = device.createBuffer({ size: 1024, usage: GPUBufferUsage.STORAGE });
  const params = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const readback = device.createBuffer({ size: N * F * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const bindGroup = device.createBindGroup({ layout: bgl, entries: [
    { binding: 0, resource: { buffer: params, size: 80 } }, { binding: 1, resource: { buffer: particles } },
    { binding: 2, resource: { buffer: grid[0] } }, { binding: 3, resource: { buffer: grid[1] } },
    { binding: 4, resource: { buffer: grid[2] } }, { binding: 5, resource: { buffer: dummy } }] });
  /* 参数与逐子步页同一套：48×24 网格、dx 2.5、dt 1/480、重力 980、地面 50；无铲斗。 */
  const u32 = new Uint32Array(new ArrayBuffer(80)), f32 = new Float32Array(u32.buffer);
  u32[0] = 48; u32[1] = 24; f32[2] = 2.5; f32[3] = 1 / 480; f32[4] = 980; f32[5] = 50 / 2.5;
  u32[6] = N; u32[7] = 0; f32[8] = 12; f32[9] = m.ZU_GPU_MPM_MU0; f32[10] = m.ZU_GPU_MPM_LAMBDA0; f32[11] = 0.03; f32[12] = 0.009;
  f32[13] = 0.35; f32[18] = 4 / (2.5 * 2.5); f32[19] = 50;
  async function substep(init) {
    device.queue.writeBuffer(particles, 0, init);
    device.queue.writeBuffer(params, 0, u32.buffer);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    for (const [p, n] of [[P.clear, GRID], [P.p2g, N], [P.grid, GRID], [P.g2p, N]]) { pass.setPipeline(p); pass.setBindGroup(0, bindGroup, [0]); pass.dispatchWorkgroups(Math.ceil(n / 64)); }
    pass.end();
    enc.copyBufferToBuffer(particles, 0, readback, 0, N * F * 4);
    device.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const raw = new Float32Array(readback.getMappedRange().slice(0));
    readback.unmap();
    return raw;
  }
  const base = (x, y) => { const a = new Float32Array(F); a[0] = x; a[1] = y; a[4] = 1; a[7] = 1; a[12] = 1; a[13] = 1; return a; };
  const A = base(20, 40), B = base(23, 40), C = base(26, 40), ZERO = new Float32Array(F);
  B[4] = 0; B[7] = 0;                 /* ②：det F＝0 */
  C[0] = NaN; C[1] = NaN;             /* ③：位置非有限 */
  const pack = (list) => { const a = new Float32Array(N * F); list.forEach((p, i) => a.set(p, i * F)); return a; };
  const withNaN = await substep(pack([A, B, C]));        /* ③ 在场 */
  const withoutC = await substep(pack([A, B, ZERO]));    /* ③ 缺席（全零＝零质量、退化 F，不贡献） */
  /* CPU：同样的 ①②（形变梯度经 importState 写入；NaN 位置写不进 CPU 求解器，③ 只在 GPU 侧验）。 */
  const cpuSolver = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 980, groundY: 50 });   /* 容量下限 64，只用前两个 */
  for (let k = 0; k < 2; k++) cpuSolver.setParticle(k, 20 + k * 3, 40, 0, 0, 1, 0, 1);
  /* importState 要求整份状态与求解器点数同长：CPU 只有两个点（③ 是 GPU 侧专有的 NaN 位置），按两点打包。 */
  const two = new Float32Array(2 * F); two.set(A, 0); two.set(B, F);
  out.cpuImportOk = cpuSolver.importState(two, F);
  cpuSolver.stepFixed(1 / 480, 1);
  const cpu = new Float32Array(N * F);
  for (let k = 0; k < 2; k++) cpu.set(cpuSolver.debugParticle(k), k * F);
  out.cpuResets = cpuSolver.stats().resets;
  /* 回读经 CDP 的 JSON 传送：NaN 会被序列化成 null，这里写成字符串 'NaN' 保留信息。 */
  const listed = (arr) => Array.from(arr, (v) => (v === v ? v : 'NaN'));
  out.withNaN = listed(withNaN); out.withoutC = listed(withoutC); out.cpu = listed(cpu);
  device.destroy();
  return out;
})()
