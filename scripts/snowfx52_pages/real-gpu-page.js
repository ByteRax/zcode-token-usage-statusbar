/* SnowFX 5.2 真实 WebGPU 验证的页面脚本（由 scripts/snowfx52_real_gpu.mjs 注入无头 Chrome）。
 * 环境核实 → 生产自检 → 五档基准（64–1024 点，真实 runner 对比 CPU 参考解）→ 扰动验证。
 * 占位符（注入前替换，注释里不写原名——源码字符串里的块注释结束符会提前关掉这段注释）：
 *   SRC＝17/18/19 的生产源码；WGSL_OVERRIDE／WGSL_TAG＝对照组的 WGSL 文本与标签。
 * 层级：Chromium 无头＋真实 GPU 适配器——不是 ZCode Electron 隔离世界里的验证。
 * 本文件不是 CommonJS 模块，不被任何测试或构建引用。
 */
// 真实 WebGPU 验证的页面脚本（由 cdp-eval.mjs 注入；__SRC__ 在注入前被替换成 17/18/19 的生产源码）。
// 层级标注：Chromium 无头 + 真实 GPU 适配器（非 ZCode Electron 的隔离世界）。
(async () => {
  const out = { layer: 'chromium-headless-real-webgpu', ua: navigator.userAgent, secure: window.isSecureContext };
  // 生产源码直接用页面的真实 WebGPU 全局（GPUShaderStage.COMPUTE 等），不传任何替身。
  out.shaderStageCompute = GPUShaderStage.COMPUTE;
  const m = new Function(__SRC__ +
    '\nreturn { zuMpmCreateSolver, zuMpmCreatePatchManager, zuGpuMpmCreate, zuGpuMpmUnpackPositions, zuGpuMpmPackParticles, ZU_MPM_PATCH_GROUND, ZU_MPM_PATCH_EDGE_X, ZU_MPM_BLADE_TAN, ZU_MPM_PATCH_SUBSTEPS };')();

  /* 探针（不改生产代码）：包一层 requestDevice 拿到管理器创建的设备，收集未捕获的校验错误。 */
  const gpuErrors = [];
  out.gpuErrors = gpuErrors;
  const realRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
  navigator.gpu.requestAdapter = async function (opts) {
    const ad = await realRequestAdapter(opts);
    const realRequestDevice = ad.requestDevice.bind(ad);
    ad.requestDevice = async function (d) {
      const dev = await realRequestDevice(d);
      dev.addEventListener('uncapturederror', (ev) => { gpuErrors.push(String(ev.error && ev.error.message || ev.error)); });
      out.deviceFeatures = Array.from(dev.features);
      return dev;
    };
    return ad;
  };

  /* ── 0. 环境核实：适配器是否真实设备、WebGL2 与 WebGPU 是否在同一页面共存 ── */
  const adapter = await navigator.gpu.requestAdapter();
  out.adapter = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device,
    description: adapter.info.description, isFallbackAdapter: adapter.info.isFallbackAdapter } : 'no adapter.info';
  const probeDevice = await adapter.requestDevice();
  out.deviceLimits = { maxComputeInvocationsPerWorkgroup: probeDevice.limits.maxComputeInvocationsPerWorkgroup,
    maxStorageBufferBindingSize: probeDevice.limits.maxStorageBufferBindingSize, maxBufferSize: probeDevice.limits.maxBufferSize };
  const glCanvas = document.createElement('canvas');
  out.webgl2Coexists = !!glCanvas.getContext('webgl2');
  probeDevice.destroy();

  /* ── 1. 生产管理器：probe → selfTest（真实 WGSL 编译、真实 dispatch、与 CPU 参考解对照） ── */
  const states = [];
  const manager = m.zuGpuMpmCreate({ onState: (s, d) => states.push({ s, d: d === undefined ? null : d }) });
  let t0 = performance.now();
  out.probe = await manager.probe();
  out.probeMs = performance.now() - t0;
  t0 = performance.now();
  out.selfTest = await manager.selfTest((o) => m.zuMpmCreateSolver(o));
  out.selfTestMs = performance.now() - t0;
  out.lastError = manager.lastError;
  out.states = states;
  if (out.selfTest !== 'ready') { out.aborted = 'selftest not ready'; return out; }

  /* ── 2. 逐档：真实 runner 对比 CPU 参考解（同布点、同铲斗线、同一条时间步计划）＋基准 ── */
  const STATS_STEPS = 60, WARM = 10;
  const pct = (arr, p) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
  /* 布点规则同 18：列距 5px、自地面向上层层布点；层厚取生产厚度 20px／7 层≈2.857px。
   * （层厚恰等于网格间距 2.5px 是 MPM 的不稳定构型——实测舍入差会指数放大，不代表生产布点。） */
  const LAYER = 20 / 7;
  function layout(n) {
    const pts = []; const layers = Math.ceil(n / 18);
    for (let cx = m.ZU_MPM_PATCH_EDGE_X; cx < 93 && pts.length < n; cx += 5)
      for (let ly = 0; ly < layers && pts.length < n; ly++) pts.push({ x: cx, y: m.ZU_MPM_PATCH_GROUND - (ly + 0.5) * LAYER });
    return pts;
  }
  async function waitReadback(runner, stepId, timeoutMs) {
    const t = performance.now();
    for (;;) {
      const res = runner.peek();
      if (res && res.physicsStepId === stepId) return res;
      if (performance.now() - t > timeoutMs) return null;
      await new Promise((r) => requestAnimationFrame(r));
    }
  }
  out.tiers = [];
  for (const n of [64, 128, 256, 512, 1024]) {
    const pts = layout(n);
    const runner = manager.createRunner({ pointCount: n, groundY: m.ZU_MPM_PATCH_GROUND, now: () => performance.now() });
    if (!runner) { out.tiers.push({ n, error: 'runner not created' }); continue; }
    const upload = m.zuGpuMpmPackParticles(pts, 1);
    if (!runner.upload(upload)) { out.tiers.push({ n, error: 'upload rejected' }); continue; }
    const cpu = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: n, gravity: 980, groundY: m.ZU_MPM_PATCH_GROUND });
    for (let i = 0; i < n; i++) cpu.setParticle(i, pts[i].x, pts[i].y, 0, 0, 1, 0, 1);
    const cpuMs = [], gpuMs = [], lat = [], diffs = [];
    let massOk = true, missing = 0, last = null;
    const cpuPos = new Float64Array(n * 2);
    const withBlade = n !== 256;                  // 256 点这一档去掉铲斗做对照：分开「铲刀线放大的分叉」与「系统性差异」
    for (let k = 1; k <= WARM + STATS_STEPS; k++) {
      const bx = withBlade ? 10 + k * 0.9 : 1e9;   // 铲斗线自左向右推进
      cpu.setBlade(bx, 24, 60, m.ZU_MPM_BLADE_TAN); runner.setBlade(bx, 24, 60, m.ZU_MPM_BLADE_TAN);   // 生产的斜铲面（30°）
      const plan = cpu.suggestDt(1 / 60, m.ZU_MPM_PATCH_SUBSTEPS);   // 与生产同一条时间步计划（18 的子步上限）
      let t = performance.now(); cpu.stepPlan(plan.dt, plan.substeps); const c = performance.now() - t;
      t = performance.now(); const stepped = runner.step(1 / 60, plan.substeps, plan.dt); const g = performance.now() - t;
      if (!stepped) { missing = -1; break; }
      runner.requestReadback({ patchId: 1, stepId: k });
      const res = await waitReadback(runner, k, 2000);
      if (!res) { missing++; continue; }
      lat.push(performance.now() - res.submittedAt);
      if (k > WARM) { cpuMs.push(c); gpuMs.push(g); }
      // 回读＝第 k 步之后的状态，与同一时刻的 CPU 位置比
      cpu.readPositions(cpuPos);
      let maxd = 0;
      for (let i = 0; i < n * 2; i++) maxd = Math.max(maxd, Math.abs(res.positions[i] - cpuPos[i]));
      if (k > WARM) diffs.push(maxd);
      let sum = 0; for (let i = 0; i < n; i++) sum += res.masses[i];
      if (Math.abs(sum - n) > 1e-3 * n) massOk = false;
      last = res;
    }
    const st = runner.stats();
    out.tiers.push({ n, blade: withBlade, substeps: cpu.stats().lastSubsteps, missingReadbacks: missing,
      cpuStepMs: { p50: pct(cpuMs, 0.5), p95: pct(cpuMs, 0.95) }, gpuSubmitMs: { p50: pct(gpuMs, 0.5), p95: pct(gpuMs, 0.95) },
      readbackLatencyMs: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: lat.length ? Math.max(...lat) : null },
      maxPosDiffPx: diffs.length ? Math.max(...diffs) : null, p95PosDiffPx: diffs.length ? pct(diffs, 0.95) : null,
      massConserved: massOk, dispatches: st.dispatches, readbacks: st.readbacks, rejected: st.readbackRejected, bufferBytes: st.bufferBytes });
    runner.dispose();
  }

  /* ── 3. D：确定性的输出扰动——只改一个材料点的初始位置，回读里只有它（及近邻）显著变化 ── */
  {
    const n = 256, perturb = 100, shift = 4;
    const run = (pts) => {
      const runner = manager.createRunner({ pointCount: n, groundY: m.ZU_MPM_PATCH_GROUND, now: () => performance.now() });
      runner.upload(m.zuGpuMpmPackParticles(pts, 1));
      runner.setBlade(1e9, 0, 0);
      let res = null;
      const drain = async () => { for (let k = 1; k <= 3; k++) { runner.step(1 / 60, 4, 1 / 240); runner.requestReadback({ patchId: 9, stepId: k }); await waitReadback(runner, k, 2000); } res = runner.peek(); };
      return drain().then(() => { runner.dispose(); return res ? Array.from(res.positions) : null; });
    };
    const base = layout(n), moved = layout(n);
    moved[perturb] = { x: moved[perturb].x + shift, y: moved[perturb].y };
    const a = await run(base), b = await run(moved);
    if (a && b) {
      let self = Math.hypot(b[perturb * 2] - a[perturb * 2], b[perturb * 2 + 1] - a[perturb * 2 + 1]);
      let others = 0;
      for (let i = 0; i < n; i++) if (i !== perturb) others = Math.max(others, Math.hypot(b[i * 2] - a[i * 2], b[i * 2 + 1] - a[i * 2 + 1]));
      out.perturbation = { point: perturb, shiftPx: shift, movedPointChangePx: self, maxOtherPointChangePx: others,
        responds: self > shift * 0.5 };
    } else out.perturbation = { error: 'no readback' };
  }
  out.managerStats = manager.stats();
  manager.dispose();
  out.afterDispose = manager.stats();
  return out;
})()
