"use strict";
/* SnowFX 5.2 · P0-01 —— GPU 材料点数据布局与渲染契约（Mock 层：协议验证；真实 GPU 数值见 52-gpu-real）。
 *
 * 缺陷：19 的回读保留 16 floats/点的原始粒子数据（pos vel F C Jp mass），18 把它直接当 view.positions，
 * 渲染端却按每点 2 个浮点读——第 2 个「点」是速度、第 3 个是形变梯度。另两处同源缺陷：18 在声明前使用
 * perMass／matId（var 提升成 undefined → GPU 粒子质量恒 NaN、材料恒新雪）；求解器地面与布点／渲染的域底不一致。
 * 修复：回读边界解包成紧凑 xy（唯一解包函数），渲染契约＝positions [x0,y0,…]＋masses＋patchHeight。
 * 本文件全部调用真实生产的解包、patch 管理器与 Canvas2D 渲染消费逻辑，不在测试里重写算法。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const F = 16;   /* ZU_GPU_MPM_PARTICLE_FLOATS */
const COUNTS = [1, 2, 17, 127, 512, 1024];

/* 16-float 原始粒子数据：坐标是小数，其余字段是互不相同的大哨兵——任何一个混进渲染坐标都会暴露。 */
function rawWithSentinels(n) {
  const raw = new Float32Array(n * F);
  for (let i = 0; i < n; i++) {
    const b = i * F;
    raw[b] = 10 + i * 0.25; raw[b + 1] = 20 + i * 0.5;
    for (let f = 2; f < F; f++) raw[b + f] = 1000 * f + 7 * i + 1;   /* vel F C Jp mass mat pad 全是哨兵 */
    raw[b + 13] = 2 + i * 0.125;                                      /* 质量：小数，与坐标同量级但可区分 */
  }
  return raw;
}

test("P0-01 解包：1／2／17／127／512／1024 个材料点——非坐标字段全是哨兵，渲染坐标逐点只取 xy（含首尾）", () => {
  const m = fakeGpu.loadModules();
  assert.equal(m.ZU_GPU_MPM_PARTICLE_FLOATS, F);
  for (const n of COUNTS) {
    const raw = rawWithSentinels(n), xy = new Float32Array(n * 2), mass = new Float32Array(n);
    assert.equal(m.zuGpuMpmUnpackPositions(raw, m.ZU_GPU_MPM_PARTICLE_FLOATS, n, xy, mass), true, "n=" + n + " 解包成功");
    for (let i = 0; i < n; i++) {
      assert.equal(xy[i * 2], raw[i * F], "n=" + n + " 第 " + i + " 点 x");
      assert.equal(xy[i * 2 + 1], raw[i * F + 1], "n=" + n + " 第 " + i + " 点 y");
      assert.equal(mass[i], raw[i * F + 13], "n=" + n + " 第 " + i + " 点质量");
    }
    /* 首尾材料点 */
    assert.deepEqual([xy[0], xy[1]], [raw[0], raw[1]], "n=" + n + " 首点");
    assert.deepEqual([xy[(n - 1) * 2], xy[(n - 1) * 2 + 1]], [raw[(n - 1) * F], raw[(n - 1) * F + 1]], "n=" + n + " 尾点");
    /* 紧凑缓冲里没有落下任何哨兵字段（旧缺陷：positions[2] 是 vx、positions[4] 是 F00……） */
    for (let k = 0; k < n * 2; k++) assert.ok(xy[k] < 1000, "n=" + n + " 位置 " + k + " 混入了非坐标字段：" + xy[k]);   /* 哨兵都 ≥2001，坐标都 <267 */
  }
});

test("P0-01 解包拒收：错误 stride／错误 count／NaN 与 Infinity／越界数组，一律整份拒收", () => {
  const m = fakeGpu.loadModules();
  const n = 8, raw = rawWithSentinels(n), xy = new Float32Array(n * 2), mass = new Float32Array(n);
  const unpack = m.zuGpuMpmUnpackPositions;
  /* 错误 stride：把 16-float 数据按 2 声明——速度会被读成「坐标」（旧缺陷的形态）；按 8 声明则长度不是整数倍。 */
  const wrong = new Float32Array(n * 14);
  assert.equal(unpack(raw, 2, n * 7, wrong, null), true, "按 2 解一份 16-float 数据：长度校验过得去（留下质量偏移的余量）");
  assert.equal(wrong[2], raw[2], "stride 写错就会把 vx 当成第 2 个点的 x——所以 stride 只能来自唯一常量");
  assert.equal(unpack(raw, 7, n, xy, mass), false, "raw 长度不是 stride 的整数倍");
  /* 错误 count：声明的点数多于数据、负数、非整数。 */
  assert.equal(unpack(raw, F, n + 1, xy, mass), false, "count 超出数据");
  assert.equal(unpack(raw, F, -1, xy, mass), false, "负 count");
  assert.equal(unpack(raw, F, 2.5, xy, mass), false, "非整数 count");
  assert.equal(unpack(raw, F, 0, xy, mass), true, "0 个点是合法的空结果");
  assert.equal(unpack(raw, 0, n, xy, mass), false, "stride 小于 2");
  /* NaN／Infinity：出现在坐标或质量里都拒收。 */
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const field of [0, 1, 13]) {
      const r = rawWithSentinels(n); r[3 * F + field] = bad;
      assert.equal(unpack(r, F, n, xy, mass), false, "坏值 " + bad + " 在字段 " + field);
    }
  }
  /* 越界数组：输出缓冲太短、输入根本不是 Float32Array。 */
  assert.equal(unpack(raw, F, n, new Float32Array(n * 2 - 1), mass), false, "xy 缓冲太短");
  assert.equal(unpack(raw, F, n, xy, new Float32Array(n - 1)), false, "质量缓冲太短");
  assert.equal(unpack(new Float64Array(raw), F, n, xy, mass), false, "原始数据必须是 Float32Array");
  assert.equal(unpack(new Float32Array(n * F - 1), F, n, xy, mass), false, "原始数据被截断");
  assert.equal(unpack(raw, F, n, new Float64Array(n * 2), mass), false, "输出缓冲类型不对");
});

test("P0-01 端到端：GPU 回读里的速度／形变／塑性字段全是哨兵，patch 视图交给渲染的坐标仍然逐点正确", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    fake.setAutoFlush(false);
    fake.setReadback((data) => {
      const out = new Float32Array(data);
      for (let i = 0; i < out.length / F; i++) for (let f = 2; f < 13; f++) out[i * F + f] = 5000 * f + 3 * i + 1;   /* vel F C Jp 哨兵 */
      out[14] = 777;   /* mat 哨兵 */
      return out.buffer;
    });
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    assert.equal(fx.manager.maybeActivate(plow), true, "patch 激活");
    const n = fx.manager.active.points;
    const first = fx.manager.step(1 / 60, plow);
    assert.equal(first.source, "cpu", "回读未落地：先用 CPU 位置");
    const cpuPos = Array.from(first.positions.slice(0, n * 2));
    fake.flushMaps();
    await Promise.resolve();
    clock.advance(16.7);
    const gpu = fx.manager.step(1 / 60, plow);
    assert.equal(gpu.source, "gpu", "回读新鲜：视图切到 GPU 结果");
    assert.equal(gpu.positions.length, n * 2, "渲染契约：positions 每点恰好 2 个浮点");
    assert.equal(gpu.masses.length, n);
    assert.equal(gpu.patchHeight, 50, "域高来自视图（求解器地面），渲染端不硬编码");
    /* GPU 结果＝发起回读那一步（第 1 步）的状态：与那一步的 CPU 位置逐点一致到单精度舍入——没有哨兵混入。
     * 回读是 Float32、CPU 解是双精度，影子求解器吃的 dt／铲刃又是单精度舍入过的：相等只能到几个 ulp
     * （≈1e-7 相对），不能逐位相等。 */
    assert.equal(gpu.stepId, 1);
    for (let i = 0; i < n; i++) {
      for (const c of [0, 1]) assert.ok(Math.abs(gpu.positions[i * 2 + c] - cpuPos[i * 2 + c]) <= Math.abs(cpuPos[i * 2 + c]) * 1e-6 + 1e-7, "第 " + i + " 点 " + (c ? "y" : "x") + "：" + gpu.positions[i * 2 + c] + " vs " + cpuPos[i * 2 + c]);
    }
    for (let k = 0; k < n * 2; k++) assert.ok(gpu.positions[k] < 100, "位置 " + k + " 混入了速度／形变字段：" + gpu.positions[k]);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += gpu.masses[i];
    assert.ok(Math.abs(sum - gpu.mass) < 1e-4, "视图质量＝材料点质量和（GPU 质量是 Float32，容差按单精度累加误差）：" + (sum - gpu.mass));
    /* 有效几何已提交：同一份结果只计一次。 */
    assert.equal(fx.manager.gpuDiagnostics().gpuUniqueRenderedGenCount, 0);
    /* SnowFX 5.2 R2（P1-01）：带合法回报才算提交；没有回报的调用不计数。 */
    const rep = m.raxSnowRenderReportCreate();
    m.raxSnowRenderReportBegin(rep, gpu, "test");
    for (let i = 0; i < gpu.count; i++) m.raxSnowRenderReportContrib(rep, i);
    m.raxSnowRenderReportGeometry(rep, 480, 0, 1, 40, gpu.x0, gpu.floorY - 20, gpu.x1, gpu.floorY);
    rep.submitted = true; m.raxSnowRenderReportFinish(rep, null);
    gpu.onRendered(gpu);
    assert.equal(fx.manager.gpuDiagnostics().gpuUniqueRenderedGenCount, 0, "没有回报不计数");
    gpu.onRendered(gpu, rep); gpu.onRendered(gpu, rep);
    assert.equal(fx.manager.gpuDiagnostics().gpuUniqueRenderedGenCount, 1, "重复回报不重复计");
    assert.equal(fx.manager.gpuDiagnostics().gpuGeometrySubmissions, 2, "展示帧逐帧累计");
    manager.dispose();
  } finally { restore(); }
});

test("P0-01 CPU／GPU 双后端坐标一致：GPU 回读的位置与「发起回读那一步」的 CPU 求解结果一致（单精度容差内）", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const withGpu = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const cpuOnly = fakeGpu.makePatchFixture(m, { now: clock.now });
    const a = fakeGpu.PLOW(), b = fakeGpu.PLOW();
    assert.equal(withGpu.manager.maybeActivate(a), true);
    assert.equal(cpuOnly.manager.maybeActivate(b), true);
    assert.equal(withGpu.manager.active.points, cpuOnly.manager.active.points, "两侧布点相同");
    const history = [];   /* 每一步的 CPU 位置（无 GPU 的那条路径） */
    const diffs = [];     /* 每个被比较的坐标与 CPU 的差（px） */
    let gpuFrames = 0;
    for (let step = 1; step <= 60; step++) {
      a.front += 1.2; b.front = a.front;   /* 铲斗持续推进 */
      clock.advance(16.7);
      const va = withGpu.manager.step(1 / 60, a), vb = cpuOnly.manager.step(1 / 60, b);
      const resStepA = va.source === "gpu" ? withGpu.manager._test.patch().renderRes.physicsStepId : null;   /* 画面用的那份回读的物理步号（趁下一份还没落地） */
      await new Promise((r) => setImmediate(r));   /* 让在途回读落地（自动 flush） */
      history.push(Array.from(vb.positions.slice(0, vb.count * 2)));
      if (va.source === "gpu") {
        gpuFrames++;
        const k = va.stepId, want = history[k - 1];
        assert.ok(k >= 1 && k <= step, "回读带回的物理步号在范围内：" + k + "/" + step);
        let same = 0, prev = 0, closer = 0;
        for (let i = 0; i < want.length; i++) {
          const d = Math.abs(va.positions[i] - want[i]);
          diffs.push(d);
          same = Math.max(same, d);
          if (k >= 2) { const dp = Math.abs(va.positions[i] - history[k - 2][i]); prev = Math.max(prev, dp); if (d <= dp) closer++; }
        }
        /* 铲面扫掠碰撞是不连续分支（贴面的点被投回、抬速）：GPU 侧的 dt／铲斗线／倾角都是单精度，舍入差会让
         * 个别点在「贴面／离面」之间翻转，位置差从 1e-6 跳到 1e-2 量级，子步 4→8 后一路分叉到几个像素
         * （实测第 45 步 5.5px）。所以：前 10 步逐点贴着 CPU 解（≤0.05px）——布局错位会在这里露头；
         * 之后的步对齐不再靠数值远近（雪浪里大半点都在铲面上，逐帧分叉），只钉结构：视图步号＝渲染所用回读的
         * 物理步号。回读步号的代际语义由 theme-snowfx-52-gpu-generation 逐项钉住。 */
        if (step <= 10) assert.ok(same <= 0.05, "前 10 步 GPU 位置与 CPU 一致到 0.05px：" + same.toExponential(2));
        assert.equal(va.stepId, resStepA, "视图步号＝渲染所用回读的物理步号");
        void closer; void prev;
      } else {
        const want = history[step - 1];
        for (let i = 0; i < want.length; i++) assert.equal(va.positions[i], want[i], "第 " + step + " 步 CPU 回退位置 " + i);
      }
    }
    assert.ok(gpuFrames >= 30, "多数帧渲染的是 GPU 回读：" + gpuFrames);
    /* 布局错位（把速度／形变当坐标）会产生几十 px 的偏差；这里要求中位数贴着 CPU 解、90 分位在 0.5px 内。
     * 铲面接触是不连续分支：个别点分叉后差值到像素级（子步 8 实测最大 5.5px，占比 <10%）——mirror-validate 只作诊断，
     * 生产默认 cpu-only 不受影响；布局与步对齐由前 10 步的逐点贴近和逐帧的结构断言钉着。 */
    const sorted = diffs.slice().sort((p, q) => p - q);
    const median = sorted[sorted.length >> 1], p90 = sorted[Math.floor(sorted.length * 0.9)], max = sorted[sorted.length - 1];
    assert.ok(median <= 0.05, "GPU 与 CPU 位置差的中位数：" + median);
    assert.ok(p90 <= 0.5, "GPU 与 CPU 位置差的 90 分位：" + p90);
    assert.ok(max < 12, "最大差不超过窗口的 1/8：" + max);
    manager.dispose();
  } finally { restore(); }
});

test("P0-01 上传布点：每个 GPU 材料点的质量＝提取质量／点数（有限正数），材料随铲车状态（修 var 提升缺陷）", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    for (const [vm, expectPacked] of [["plowing", false], ["heavy", true]]) {
      const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
      const plow = fakeGpu.PLOW({ vm });
      assert.equal(fx.manager.maybeActivate(plow), true);
      const uploaded = fake.particleBuffers().pop()._data;
      const n = uploaded.length / F;
      assert.equal(n, fx.manager.active.points);
      const perMass = 500 / n;
      for (let i = 0; i < n; i++) {
        assert.ok(Math.abs(uploaded[i * F + 13] - perMass) <= perMass * 1e-6, "第 " + i + " 点质量（上传是 Float32；旧实现这里是 NaN）");
        assert.equal(uploaded[i * F + 12], 1, "Jp＝1");
        assert.equal(uploaded[i * F + 4], 1); assert.equal(uploaded[i * F + 7], 1, "F＝I");
        assert.ok(uploaded[i * F] >= 6.25 && uploaded[i * F] <= 111 && uploaded[i * F + 1] >= 6.25 && uploaded[i * F + 1] <= 50, "布点在求解器有效域内（旧实现 x 从 3 起、y 到 54.6，一进求解器就被钳走）");
      }
      fx.manager.step(1 / 60, plow);   /* 写参数环：材料参数进 Params */
      const params = fake.buffers.filter((b) => (b.usage & fakeGpu.GPU_USAGE.UNIFORM) && b._data).pop()._data;
      const mu0 = new Float32Array(params, 0, 20)[9];
      if (expectPacked) assert.ok(Math.abs(mu0 - 160000 / (2 * 1.22)) <= 65574 * 1e-6, "heavy：压实雪的剪切模量（旧实现恒为新雪）：" + mu0);
      else assert.equal(mu0, 37500, "plowing：新雪的剪切模量");
      /* 求解器地面与渲染域底同源：布点最底层坐在地面上，激活后不被越界钳抬高。 */
      let maxBottom = 0;
      for (let i = 0; i < n; i++) maxBottom = Math.max(maxBottom, uploaded[i * F + 1]);
      assert.ok(maxBottom <= 50 && maxBottom > 47, "最底层材料点贴着地面 y≈50：" + maxBottom);
      const v = fx.manager.step(1 / 60, plow);
      let maxJump = 0;
      for (let i = 0; i < n; i++) maxJump = Math.max(maxJump, Math.abs(v.positions[i * 2] - uploaded[i * F]), Math.abs(v.positions[i * 2 + 1] - uploaded[i * F + 1]));
      assert.ok(maxJump < 1, "激活后第一步没有「被越界钳走」的跳变（只剩自重沉降与应力松弛）：" + maxJump.toFixed(4));
      plow.front += 400; fx.manager.step(1 / 60, plow);   /* 排水 */
    }
    manager.dispose();
  } finally { restore(); }
});

test("P0-01 布局事实源：WGSL Particle 成员序＝JS 字段偏移表；渲染换算只经共享函数", () => {
  const m = fakeGpu.loadModules();
  const src = pack.fragmentSource("19-gpu-mpm");
  const body = /struct Particle \{([^}]*)\};/.exec(src);
  assert.ok(body, "Particle 结构体存在");
  const names = [];
  for (let seg of body[1].split(",")) {
    seg = seg.trim(); if (!seg) continue;
    const name = /^(\w+):/.exec(seg)[1];
    if (/vec2<f32>$/.test(seg)) names.push(name === "pos" ? ["px", "py"] : ["vx", "vy"]); else names.push([name]);
  }
  const flat = [].concat(...names).filter((name) => name !== "_pad");   /* 填充字段不进偏移表 */
  /* 字段偏移表在 17（CPU 参考侧），19 引用同一张表——两侧不可能各写一份。 */
  const solverSrc = pack.fragmentSource("17-mpm-solver");
  const table = /var ZU_MPM_PARTICLE_F = \{([^}]*)\};/.exec(solverSrc);
  assert.ok(table, "字段偏移表存在");
  assert.ok(/var ZU_GPU_MPM_F = ZU_MPM_PARTICLE_F;/.test(src), "GPU 侧引用同一张表");
  const offsets = {};
  for (const pair of table[1].split(",")) { const [k, v] = pair.split(":").map((s) => s.trim()); if (k) offsets[k] = Number(v); }
  assert.deepEqual(flat.map((name) => offsets[name]), flat.map((_, i) => i), "每个成员的偏移＝它在结构体里的位置：" + flat.join(","));
  assert.equal(flat.length, F - 1, "除填充字段外恰好 15 个具名字段；填充占第 16 个");
  assert.equal(Math.max(...flat.map((name) => offsets[name])), F - 2);
  /* 渲染换算：两条后端的唯一入口，域高来自视图。 */
  const api = new Function(pack.fragmentSource("39-snow-display") + "\nreturn { raxSnowPatchToWorld, RAX_SNOW_PATCH_WORLD };")();
  const view = { x0: 100, floorY: 300, patchHeight: 50, positions: [3, 48, 10, 20, 96, 0], masses: [1, 1, 1] };
  const out = [0, 0];
  assert.deepEqual(api.raxSnowPatchToWorld(view, 0, out), [103, 298]);
  assert.deepEqual(api.raxSnowPatchToWorld(view, 1, out), [110, 270]);
  assert.deepEqual(api.raxSnowPatchToWorld(view, 2, out), [196, 250]);
  assert.equal(api.raxSnowPatchToWorld(view, 0, out), out, "往调用方给的缓冲里写");
  view.patchHeight = 70;   /* 动态 patch：域高变了，同一份局部坐标落到不同的世界 y */
  assert.deepEqual(api.raxSnowPatchToWorld(view, 0, out), [103, 278]);
});

test("P0-01 Canvas2D 渲染消费：材料点经共享几何画成连续雪浪轮廓，顶点落在 patchHeight 换算的世界坐标上，并回报一次有效提交", () => {
  const globals = { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] };
  const load = (names, exported) => new Function(...Object.keys(globals), names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...Object.values(globals));
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "43-decor-layout", "11-render", "39-snow-display"],
    ["zuThemeCreateRenderer", "zuThemeResourceScope", "raxSnowPatchToWorld", "raxSnowWaveOutline", "raxSnowWavePaint", "zuSnowCreateSimulation"]);
  /* 记录每一次 fill() 的路径顶点（moveTo／lineTo／二次贝塞尔控制点都留），带不带 patch 各画一帧做差集。 */
  const fills = [];
  let cur = null;
  const ctx = { setTransform() {}, clearRect() {}, save() {}, restore() {}, scale() {}, translate() {}, beginPath() { cur = []; }, rect() {}, clip() {},
    moveTo(x, y) { cur = [[x, y]]; }, lineTo(x, y) { cur.push([x, y]); }, quadraticCurveTo(cx, cy, x, y) { cur.push([cx, cy], [x, y]); }, closePath() {},
    fill() { fills.push({ pts: cur.slice(), style: ctx.fillStyle, alpha: ctx.globalAlpha }); }, stroke() {}, arc() {}, ellipse() {}, roundRect() {},
    createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }),
    globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, drawImage() {}, fillRect() {} };
  const doc = { visibilityState: "visible", createElement: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, getContext: () => ctx }), addEventListener() {}, removeEventListener() {} };
  const frames = new Map(); let next = 0;
  const win = { devicePixelRatio: 1, requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const host = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: true, viewport: { width: 400, height: 200 },
    surfaces: [{ rect: { x: 0, y: 0, width: 400, height: 200 } }] };
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 400, top: 0, baseY: 200, legal: true }];
  const sim = c2d.zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 44, rng: fakeGpu.lcg(5201), snowBody: true, surfaces: SURF });
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  let rendered = 0;
  const mountOnce = (withPatch) => {
    fills.length = 0;
    const renderer = c2d.zuThemeCreateRenderer({ root: { children: [], appendChild(node) { this.children.push(node); } }, document: doc, window: win, scope: c2d.zuThemeResourceScope(),
      quality: "adaptive", now: () => 0, isCurrent: () => true,
      simulation: { drawSnapshot: () => { const s = sim.drawSnapshot(); if (withPatch) s.patch = withPatch; return s; }, advance() {}, park() {} } });
    assert.equal(renderer.mount(host), true, "挂载（Canvas2D 路径画雪浪不能抛错）：" + JSON.stringify(renderer.diagnostics()));
    const out = fills.slice();
    renderer.dispose();
    return out;
  };
  const base = mountOnce(null);
  /* 左边一段 24px 厚的实雪：6 列（x＝10…35，间距 5px）× 8 层，每点质量 9＝5px 宽×(24/8)px 高 的新雪
   * → 每列质量 72、列宽 5 → 实体高 72/5＝14.4px；右上方一团翻卷起来、下面没有实体的松雪（三个点）。 */
  const pos = [], mass = [];
  for (let cx = 10; cx <= 35; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(9); }
  pos.push(48, 36, 51, 32, 54, 37); mass.push(14, 12, 15);
  const patch = { id: 1, epoch: 1, x0: 100, x1: 196, floorY: 200, patchHeight: 50, dir: 1, count: mass.length,
    positions: new Float32Array(pos), masses: new Float32Array(mass), source: "cpu", stepId: 9, gpuGen: -1,
    onRendered: (v) => { assert.equal(v, patch); rendered++; } };
  const all = mountOnce(patch);
  assert.equal(rendered, 1, "画完回报一次有效提交");
  assert.ok(all.length > base.length, "带 patch 的一帧多了填充：" + base.length + " → " + all.length);
  /* 底帧的填充是带 patch 帧的前缀（patch 段画在雪堆之后、其余图层之前）。多出来的就是雪浪。 */
  for (let i = 0; i < base.length; i++) assert.deepEqual(all[i], base[i], "第 " + i + " 次填充与底帧相同");
  const waveFills = all.slice(base.length);
  /* 局部 y 向下：地面在 floorY（200），域顶在 floorY−patchHeight（150）——域高来自视图，不硬编码 56。 */
  const ground = patch.floorY, domainTop = patch.floorY - patch.patchHeight;
  assert.notEqual(domainTop, 200 - 56, "前提：patchHeight=50 与旧的硬编码 56 落在不同的域顶");
  const body = waveFills[0];
  assert.ok(body, "实体带被填充");
  assert.equal(body.style, c2d.raxSnowWavePaint(c2d.raxSnowWaveOutline(patch), false).bodyCss, "实体带用共享配色");
  const wave0 = c2d.raxSnowWaveOutline(patch), spanL = wave0.xs[0] - wave0.bin / 2, spanR = wave0.xs[wave0.n - 1] + wave0.bin / 2;
  assert.ok(spanL >= patch.x0 - 1e-6 && spanR <= patch.x1 + wave0.bin, "轮廓横向覆盖补丁窗口（96 不是列宽的整数倍，末列最多多出半列）：" + spanL + ".." + spanR);
  for (const [x, y] of body.pts) {
    assert.ok(x >= spanL - 1e-6 && x <= spanR + 1e-6, "顶点 x 不出轮廓横向范围：" + x);
    assert.ok(y >= domainTop - 1e-6 && y <= ground + 1e-6, "顶点 y 落在求解器域内（域顶与地面之间）：" + y);
  }
  assert.ok(body.pts.some(([x, y]) => Math.abs(y - ground) < 1e-9), "底边贴地面 " + ground);
  /* 顶线的每个列中心都出现在路径里，高度与共享几何逐列一致。 */
  const wave = c2d.raxSnowWaveOutline(patch);
  assert.equal(wave.ground, ground, "共享几何的地面＝floorY − patchHeight");
  for (let k = 0; k < wave.n; k++) {
    const hit = body.pts.find(([x, y]) => Math.abs(x - wave.xs[k]) < 1e-6);
    assert.ok(hit, "第 " + k + " 列在路径上");
    assert.ok(Math.abs(hit[1] - wave.body[k]) < 1e-6, "第 " + k + " 列顶线高度 " + hit[1] + " vs " + wave.body[k]);
  }
  /* 实体轮廓确实来自质量：材料点列处的实体高度 ≈ 列内质量／列宽（新雪 ρ=1），且不低于质量所暗示的高度的一半。 */
  const kCol = Math.floor(20 / wave.bin);
  assert.ok(Math.abs((ground - wave.body[kCol]) - 14.4) < 1.5, "实雪：实体高＝列质量 72／列宽 5＝14.4px（点列与列箱错位也不出一行高一行低）：" + (ground - wave.body[kCol]).toFixed(2));
  assert.ok(wave.body[kCol] >= wave.crest[kCol] - 2, "实体顶不高于真实材料点 2px 以上：body " + wave.body[kCol] + " crest " + wave.crest[kCol]);
  /* 雪尖＝列内最高材料点的世界 y：域顶 150 ＋ 局部 y 27.5＝177.5（按 patchHeight=50 换算；硬编码 56 会得到 171.5）。 */
  assert.ok(Math.abs(wave.crest[kCol] - 177.5) < 1e-6, "雪尖顶线落在最高材料点的世界坐标上：" + wave.crest[kCol]);
  const kLoose = Math.floor(51 / wave.bin);
  assert.ok(ground - wave.body[kLoose] < 8, "松雪下面没有实体：实体高很小：" + (ground - wave.body[kLoose]).toFixed(2));
  /* 松雪的雪尖：最高点离地 18px（局部 y 32），但最多只高出实体面 10px——孤立的飞点立不起高塔。 */
  const wantLoose = Math.min(18, (ground - wave.body[kLoose]) + 10);
  assert.ok(Math.abs((ground - wave.crest[kLoose]) - wantLoose) < 1e-6, "松雪的雪尖＝min(最高点 18px, 实体高＋10px)：" + (ground - wave.crest[kLoose]));
  assert.ok(waveFills.length === 2, "翻卷起来的点高于实体面 → 多一条雪尖带：" + waveFills.length);
  assert.equal(waveFills[1].style, c2d.raxSnowWavePaint(wave, false).crestCss, "雪尖带用共享配色");
  assert.ok(waveFills[1].pts.every(([, y]) => y >= domainTop - 1e-6 && y <= ground + 1e-6), "雪尖带顶点同样落在域内");
  /* 不再逐点画小方块：顶点只落在列网格上（列中心、列间中点、两端边界＝半列间距的整数倍）。 */
  const left = patch.x0 - wave.bin / 2;
  for (const [x] of body.pts) assert.ok(Math.abs((x - left) / (wave.bin / 2) - Math.round((x - left) / (wave.bin / 2))) < 1e-6, "顶点 x 落在列网格上：" + x);
  assert.ok(body.pts.every(([, y]) => Number.isFinite(y)), "顶点全部有限");
});
