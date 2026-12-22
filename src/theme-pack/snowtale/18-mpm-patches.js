/* SnowFX 5.0 · 18-mpm-patches — 局部 MPM 区域事务（goal 专项十：唯一权威质量账本下的局部求解）。
 *
 * 职责：铲斗附近高收益区域（goal 11.1 第一优先）的 MPM 生命周期——
 *   REQUESTED → ACTIVE（从高度场保守提取真实质量→材料点→铲斗运动学推进）→ DRAINING（按列聚合
 *   回写高度场/deposit）→ COMMITTED；任何一步失败走 CANCELLED 并全额结算（提取量=回写量+capLoss）。
 *
 * 账本闭环（与 10 的 ledger 对齐）：激活时 pile.extract 的质量记入 patch（场景账本的 active 桶由
 * simulation 侧累加 patch.totalMass()），回写经 pile.deposit（active→pile）；接不住的进 capLoss。
 * 同一时刻至多一个 ACTIVE patch（goal 11.2 默认单个活动区域）；铲斗驶离区域、超时或求解发散即排水。
 *
 * 确定性：不消耗 simulation.rng（材料点初始化是确定性的列分布）。 */

var ZU_MPM_PATCH_W = 96, ZU_MPM_PATCH_H = 56;     /* 区域 CSS 尺寸（goal 11.2：宽 96–192、高 48–96） */
var ZU_MPM_PATCH_GRID_W = 48, ZU_MPM_PATCH_GRID_H = 24, ZU_MPM_PATCH_DX = 2.5;
var ZU_MPM_PATCH_MAX_POINTS = 1024;               /* 均衡档（goal 11.2：512–2048） */
var ZU_MPM_PATCH_MIN_DEPTH = 5;                   /* 前方平均厚度 <5px 不值得激活 */
/* 求解器地面（SnowFX 5.2）：17 的内域只到 base 行 ≤ gridH−4，底上 3 行是边界缓冲、粒子一进去就被钳回。
 * 此前布点、求解器 groundY 与渲染换算都按域高 56 算——雪层一激活就被钳高约 5px，渲染时又悬空 5px
 * （「铲斗前方雪体不连续、车身与雪面接触感不足」的几何根因）。三者统一到这里：地面＝内域最底一行。 */
var ZU_MPM_PATCH_GROUND = (ZU_MPM_PATCH_GRID_H - 4) * ZU_MPM_PATCH_DX;        /* 50：内域底行 */
var ZU_MPM_PATCH_EDGE_X = 2.5 * ZU_MPM_PATCH_DX + 1;                          /* 7.25：内域左界（再靠左的列一进求解器就被钳到 6.25） */
var ZU_MPM_PATCH_MAX_DEPTH = ZU_MPM_PATCH_GROUND - 3 * ZU_MPM_PATCH_DX;      /* 42.5：顶上留 3 行给翻卷与飞溅 */
var ZU_MPM_PATCH_MAX_AGE = 2.2;                   /* 单 patch 寿命上界（s） */
var ZU_MPM_PATCH_KEEP = 0.12;                    /* 激活提取时窗口内留下的薄底比例（雪面不断带） */
var ZU_MPM_BLADE_TAN = 0.58;                     /* 铲面后倾角（≈30°）：雪沿铲面爬升翻卷，不被竖墙平推（17／19 同式） */
var ZU_MPM_BLADE_BAND = 2.5 * ZU_MPM_PATCH_DX;  /* 铲面前方这么多像素以内的材料点算已进铲斗（连续载重与排水同口径） */
var ZU_MPM_PATCH_BIN = 8;                         /* 回写聚合列宽 px */
/* SnowFX 5.2（第一轮审查）：子步上限 4→8。CFL 条件下新雪／压实雪每个物理步需要 7 个子步，上限 4 时 patch 只以
 * ≈57% 实时推进（湿雪 51%、冰壳雪 37%）——材料点相对铲斗偏慢，碰撞靠投影硬推。8 个子步让默认材料跑满实时；
 * CPU 步耗时约翻倍（1024 点 ≈1 ms，仍远低于 AUTO 交棒线）。 */
var ZU_MPM_PATCH_SUBSTEPS = 8;
/* SnowFX 5.2（P0-02）：GPU 结果新鲜度。步差上限先沿用 2 步的兼容基线（按实测调整，不为掩盖延迟放宽）；
 * 墙钟龄上限只拦「物理时钟没走、墙钟走了很久」的陈旧结果（页面暂停／后台恢复），正常 60Hz 下从不触发。 */
var ZU_MPM_GPU_MAX_AGE_STEPS = 2, ZU_MPM_GPU_MAX_AGE_MS = 1000;
/* 计算模式（SnowFX 5.2 · 十六节）：本 patch 的求解由谁做，在生命周期边界（激活）决定，不在 patch 中途切换。
 *   "cpu-only"         CPU 求解，不建 GPU runner。真机基准（Chromium 159／Apple Metal）：64–1024 点按生产子步上限 8
 *                      CPU 约 0.1–1.3 ms/步（p50），GPU 提交 ≤0.2 ms 但回读往返约 15–18 ms/步——这个规模上 GPU 主求解没有收益，AUTO 落在这里。
 *   "gpu-primary"      GPU 步进求解，CPU 不做全量求解；每份新回读把完整粒子状态导入 CPU 求解器作检查点（质量逐点对账），
 *                      drain 用检查点；GPU 连续 ZU_MPM_GPU_TAKEOVER_STEPS 步给不出新检查点即从检查点补步接管回 CPU。
 *   "mirror-validate"  两侧都算：CPU 是质量权威，渲染用新鲜的 GPU 回读——只用于诊断与短时验证，不默认启用。
 *   "auto"             按 CPU 步耗时的 p90 实测决定：> 4 ms（弱机或更大的 patch）且连续两个 patch 都慢才交给 GPU；
 *                      GPU 连续 4 个 patch 后回 CPU 探测一次，连续两个都快才交还，中间滞回（见 autoMode 头注释）。 */
var ZU_MPM_MODES = ["auto", "cpu-only", "gpu-primary", "mirror-validate"];
var ZU_MPM_CPU_SLOW_MS = 4, ZU_MPM_CPU_FAST_MS = 2, ZU_MPM_GPU_TAKEOVER_STEPS = 8;
var ZU_MPM_AUTO_PROBE_EVERY = 4;   /* AUTO：GPU 主求解连续这么多 patch 后，下一个 patch 回 CPU 探测一次耗时（GPU 模式下采不到 CPU 样本） */

function zuMpmCreatePatchManager(opts) {
  if (!opts || typeof opts.extract !== "function" || typeof opts.deposit !== "function" ||
      typeof opts.thicknessAt !== "function" || typeof opts.floorAt !== "function") throw new TypeError("invalid patch manager hooks");
  /* hooks 首参都是 region——排水时铲车对象可能已经离场（plow=null），回写必须按 patch 自记的
   * 承载面分发，不能借道 plow 引用。regionBounds 可选：排水回铺钳到承载面边界用。now 可选（测试时钟）。 */
  var extract = opts.extract, deposit = opts.deposit, thicknessAt = opts.thicknessAt, floorAt = opts.floorAt,
    regionBounds = typeof opts.regionBounds === "function" ? opts.regionBounds : null;
  var now = typeof opts.now === "function" ? opts.now : function () {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  };
  var patch = null, seq = 0;
  var gpuMode = ZU_MPM_MODES.indexOf(opts.gpuMode) >= 0 ? opts.gpuMode : "auto", lastAuto = "cpu-only", gpuStreak = 0, slowStreak = 0, fastStreak = 0;
  var stats = { activated: 0, drained: 0, cancelled: 0, massConserved: 0, gpuActivations: 0, gpuFallbacks: 0, gpuSteps: 0, gpuFrames: 0, cpuFrames: 0,
    checkpoints: 0, checkpointRejects: 0, takeovers: 0, probes: 0, modes: { "cpu-only": 0, "gpu-primary": 0, "mirror-validate": 0 } };
  /* CPU 求解耗时的固定容量环（诊断读取时才排序，热路径只写一格）。 */
  var cpuRing = { buf: new Float32Array(32), i: 0, n: 0 };
  function ringPush(ring, v) { ring.buf[ring.i] = v; ring.i = (ring.i + 1) % ring.buf.length; if (ring.n < ring.buf.length) ring.n++; }
  function ringQuantile(ring, q) {
    if (!ring.n) return 0;
    var a = Array.prototype.slice.call(ring.buf, 0, ring.n).sort(function (p, q) { return p - q; });
    return a[Math.min(ring.n - 1, Math.max(0, Math.ceil(ring.n * q) - 1))];   /* 最近秩：n 小时不再落到第 2 大值上 */
  }
  function ringP95(ring) { return ringQuantile(ring, 0.95); }

  /* GPU 结果新鲜度（P0-02）：时间基准统一到固定物理步。结果带回发起回读时的 stepId——代际一致
   * （sessionEpoch／patchId）、点数一致、步差不来自未来且 ≤ ZU_MPM_GPU_MAX_AGE_STEPS、墙钟龄 ≤ ZU_MPM_GPU_MAX_AGE_MS。
   * 回读被跳过（在途满）只会让手头这份结果更旧，不会累积成永久代际漂移：下一次有效回读完成后即可重新消费。 */
  function fresh(p, res) {
    if (!res || res.sessionEpoch !== p.epoch || res.patchId !== p.id) return false;
    if (res.pointCount !== p.solver.count || !(res.positions && res.positions.length === res.pointCount * 2)) return false;
    var ageSteps = p.stepSeq - res.physicsStepId, ageMs = now() - res.completedAt;
    if (!(ageSteps >= 0 && ageSteps <= ZU_MPM_GPU_MAX_AGE_STEPS)) return false;
    if (!(ageMs >= 0 && ageMs <= ZU_MPM_GPU_MAX_AGE_MS)) return false;
    return true;
  }
  /* AUTO 的决策（见文件头的真机基准）：GPU 主求解期间不采 CPU 耗时样本，避免在两种模式间抖动。
   * SnowFX 5.2（第三轮审查）：判据用 p90 而不是 p95——32 格的窗口里 p95 取到的是第 2 大值，两个偶发尖峰
   * （激活那一步的布点与上传、GC）就能把 patch 交给 GPU；而且要连续两个 patch 都慢才交棒、连续两个都快才交还。
   * GPU 主求解连续几个 patch 后安排一个 CPU patch 探测，负载降下来才能交还；探测样本落在滞回区就保持原决定。 */
  function autoMode(gpuReady) {
    if (!gpuReady) { lastAuto = "cpu-only"; gpuStreak = 0; slowStreak = 0; fastStreak = 0; return "cpu-only"; }
    if (lastAuto === "gpu-primary" && gpuStreak >= ZU_MPM_AUTO_PROBE_EVERY) {
      lastAuto = "cpu-only"; gpuStreak = 0; slowStreak = 0; stats.probes++;
      return "cpu-only";
    }
    if (cpuRing.n >= 16) {
      var p = ringQuantile(cpuRing, 0.9);
      if (p > ZU_MPM_CPU_SLOW_MS) { slowStreak++; fastStreak = 0; }
      else if (p < ZU_MPM_CPU_FAST_MS) { fastStreak++; slowStreak = 0; }
      else { slowStreak = 0; fastStreak = 0; }
      if (lastAuto === "cpu-only" && slowStreak >= 2) lastAuto = "gpu-primary";
      else if (lastAuto === "gpu-primary" && fastStreak >= 2) lastAuto = "cpu-only";
    }
    if (lastAuto === "gpu-primary") gpuStreak++; else gpuStreak = 0;
    return lastAuto;
  }
  /* runner 出册前把它的计数上交（诊断跨 patch／runner 生命周期不丢——接管、排水、设备丢失之后仍可读）。 */
  var agg = { requested: 0, completed: 0, skipped: 0, rejected: 0, uniqueRendered: 0, visiblePoints: 0, dispatches: 0 };
  function handOver(p) {
    if (!p.runner) return;
    var s = p.runner.stats();
    agg.requested += s.readbackRequested; agg.completed += s.readbacks; agg.skipped += s.readbackSkipped;
    agg.rejected += s.readbackRejected + s.timeouts; agg.uniqueRendered += s.uniqueRendered; agg.visiblePoints += s.visiblePoints;
    agg.dispatches += s.dispatches;
  }
  function dropRunner(p, why) {
    if (!p.runner) return;
    handOver(p);
    p.runner.dispose(); p.runner = null; stats.gpuFallbacks++;
    if (why === "takeover") stats.takeovers++;
  }
  /* 检查点导入（GPU_PRIMARY）：有新回读就把完整粒子状态写进 CPU 求解器。物理步与排水前各调一次——
   * 排水前那一次让 drain 用上已经落地的最新状态，少滞后一份回读。 */
  function importCheckpoint(p) {
    /* 只在 GPU 主求解下导入（镜像模式的回读不带 raw，排水前那次此前无条件调用、白记一次检查点拒收）。 */
    if (!p.gpuPrimary || !p.runner) return;
    var cp = p.runner.peek();
    if (!cp || !cp.raw || cp.requestId === p.lastImportReq) return;
    p.lastImportReq = cp.requestId;
    if (cp.physicsStepId >= 0 && cp.physicsStepId <= p.stepSeq && p.solver.importState(cp.raw, ZU_MPM_PARTICLE_FLOATS)) {
      p.checkpointStep = cp.physicsStepId; stats.checkpoints++;
    } else stats.checkpointRejects++;
  }
  /* 渲染端提交几何后回调（视图上的 onRendered）：只有「当前视图确实用的是这份 GPU 结果」才计一次有效提交。 */
  function noteRendered(view) {
    if (patch && view === patch.viewObj && patch.renderRes && patch.runner) patch.runner.noteRendered(patch.renderRes);
  }

  /* 「车后」判定（SnowFX 5.2，第一轮审查）：材料点在它所在高度的铲面背后才算车后——铲面向后上方倾斜，沿面爬升的
   * 点 x 也小于铲刃 front，按铲刃竖线判会把仍在雪浪里的点提前记进铲斗；它翻回斗前后排水又回铺一次，同一份雪算两遍。
   * 这里与求解器的碰撞面是同一条线：面在高度 h 处的 x＝front − dir·min(h, 斗高)·tan。 */
  function behindFace(p, front, wx, ly) {
    var h = Math.max(0, p.patchHeight - ly), face = front - p.dir * Math.min(h, p.bladeH) * ZU_MPM_BLADE_TAN;
    /* 紧贴铲面前方一格（2.5×dx）以内的点算「斗里」：它们就是被推着走的雪浪，排水时随斗载走——否则胶囊微表面
   * 的末端会剩一层（「chip caps must end visually clean」）。渲染端画雪浪只按严格的铲面线剔除，这层照画。 */
    return p.dir * (wx - face) < ZU_MPM_BLADE_BAND;
  }
  /* SnowFX 5.1（goal 13）：材料参数 → GPU Params（17 的 ZU_MPM_MATERIALS 经 zuMpmLame 折算）。 */
  function gpuMaterialCfg(matId) {
    var m = ZU_MPM_MATERIALS[ZU_MPM_MATERIAL_ORDER[matId]] || ZU_MPM_MATERIALS.powder, lame = zuMpmLame(m.E0, m.nu);
    return { hardening: m.hardening, mu0: lame.mu, lambda0: lame.lambda, thetaC: m.thetaC, thetaS: m.thetaS };
  }

  /* 前方平均厚度（采样 7 点）。 */
  function aheadThickness(region, x, dir) {
    var sum = 0, n = 0;
    for (var k = 1; k <= 7; k++) {
      var t = thicknessAt(region, x + dir * k * 12);
      if (Number.isFinite(t)) { sum += t; n++; }
    }
    return n ? sum / n : 0;
  }

  /* 激活判定（simulation 每 4 物理步问一次）：铲车作业中、前方有足够厚雪、无活动 patch。
   * 顺序：先布点（零副作用）再提取——提取失败原路回铺会撞容量/钉死列，绝不先取雪。 */
  function maybeActivate(plow) {
    if (patch || !plow || (plow.vm !== "plowing" && plow.vm !== "heavy")) return false;
    var dir = plow.dir, front = plow.front, region = plow.region;
    if (aheadThickness(region, front, dir) < ZU_MPM_PATCH_MIN_DEPTH) return false;
    /* 区域以铲斗前沿为中心向前开 96px；材料点按列厚度布点（每列 1–8 层），solver 用区域局部坐标。 */
    var x0 = dir > 0 ? front : front - ZU_MPM_PATCH_W;
    var pts = [];
    for (var cx = x0 + ZU_MPM_PATCH_EDGE_X; cx < x0 + ZU_MPM_PATCH_W - 3 && pts.length < ZU_MPM_PATCH_MAX_POINTS; cx += 5) {
      var th = thicknessAt(region, cx);
      if (!Number.isFinite(th) || th <= 0.5) continue;
      th = Math.min(th, ZU_MPM_PATCH_MAX_DEPTH);
      var layers = Math.max(1, Math.min(8, Math.round(th / 3)));
      for (var ly = 0; ly < layers && pts.length < ZU_MPM_PATCH_MAX_POINTS; ly++) {
        pts.push({ x: cx - x0, y: ZU_MPM_PATCH_GROUND - (ly + 0.5) * (th / layers) });   /* 自地面向上一层层布点 */
      }
    }
    if (pts.length < 8) return false;
    /* SnowFX 5.2：窗口里留一层薄底（12% 高度）——旧版整窗 100% 提取，雪面在补丁窗口处整段断开，露出一个
     * 96px 的洞（分段器在 h≈0 处断带）。薄底让雪面连续：窗口看上去是「铲车过后留的压实残道」，材料点
     * 轮廓叠画在其上。留下的 12% 仍在 pile 账内，提取量按比例少记，账本不变。 */
    var mass = extract(region, x0, x0 + ZU_MPM_PATCH_W, 1 - ZU_MPM_PATCH_KEEP, undefined, false);
    if (!Number.isFinite(mass) || mass <= 1) {
      /* 审查 M7：已提取的 (0,1] 质量原路回铺——active 不留无主窗口。 */
      if (Number.isFinite(mass) && mass > 0) deposit(region, x0 + ZU_MPM_PATCH_W * 0.5, mass, false);
      return false;
    }
    var floorY = floorAt(region, front + dir * ZU_MPM_PATCH_W * 0.5);
    var solver = zuMpmCreateSolver({ gridW: ZU_MPM_PATCH_GRID_W, gridH: ZU_MPM_PATCH_GRID_H, dx: ZU_MPM_PATCH_DX,
      capacity: ZU_MPM_PATCH_MAX_POINTS, gravity: 980, groundY: ZU_MPM_PATCH_GROUND });
    var perMass = mass / pts.length;
    /* 材料按「铲刀前方雪的真实状态」选（SnowFX 5.2，四种材料）：simulation 经 materialHint 按压实度／融雪条件给基材
     * （新雪／压实雪／湿雪／冰壳雪），重载时新雪升级为压实雪；没有钩子的旧调用方保持「重载＝压实雪、否则新雪」。 */
    var matId = typeof opts.materialHint === "function" ? opts.materialHint(region, front) : 0;
    if (!Number.isInteger(matId) || matId < 0 || matId >= ZU_MPM_MATERIAL_ORDER.length) matId = 0;
    if (plow.vm === "heavy" && matId === 0) matId = 1;
    /* SnowFX 5.2：perMass／matId 先于 GPU 打包定义。此前两句写在打包之后——var 提升让上传读到 undefined，
     * GPU 粒子质量恒 NaN、材料恒新雪，镜像从没推过雪（第三次独立审查发现，随 P0-01 一并修）。 */
    for (var i = 0; i < pts.length; i++) {
      solver.setParticle(i, pts[i].x, pts[i].y, 0, 0, perMass, matId, 1);
    }
    /* SnowFX 5.1（goal 13，P0-08）：GPU 生产接入——runner 只在 probe+selfTest 通过（"ready"）时创建。
     * CPU 求解器保持质量权威（drain 的质量路由恒走 CPU 位置）；runner 镜像同一初始状态，每物理步
     * 同一条时间步计划步进＋异步回读，新鲜（P0-02）的最新回读替换渲染视图的材料点位置。
     * 上传只经 zuGpuMpmPackParticles（16-float 布局不出 19）；任何失败静默回退 CPU。 */
    var gpuReady = !!(opts.gpu && typeof opts.gpu.createRunner === "function" && opts.gpu.state === "ready");
    var mode = gpuMode === "auto" ? autoMode(gpuReady) : gpuMode;
    if (mode === "gpu-primary" && (!gpuReady || typeof solver.importState !== "function")) mode = "cpu-only";
    var runner = null, gpuPrimary = mode === "gpu-primary";
    if (gpuReady && mode !== "cpu-only") {
      runner = opts.gpu.createRunner(Object.assign({ pointCount: pts.length, groundY: ZU_MPM_PATCH_GROUND, groundFriction: 0.35,
        now: now, keepRaw: gpuPrimary }, gpuMaterialCfg(matId)));
      if (runner) {
        if (!runner.upload(zuGpuMpmPackParticles(pts, perMass))) { runner.dispose(); runner = null; gpuPrimary = false; }
        else stats.gpuActivations++;
      } else gpuPrimary = false;
    }
    patch = { id: ++seq, gen: 0, epoch: runner && Number.isSafeInteger(runner.epoch) ? runner.epoch : -1, region: region,
      plowStyle: plow.style, x0: x0, x1: x0 + ZU_MPM_PATCH_W, patchHeight: ZU_MPM_PATCH_GROUND,
      dir: dir, floorY: floorY, solver: solver, age: 0, mass: mass, points: pts.length, state: "ACTIVE", matId: matId,
      runner: runner, stepSeq: 0, renderRes: null, mode: mode, gpuPrimary: gpuPrimary, checkpointStep: 0, lastImportReq: 0,
      advanced: 0, bladeH: 26 * (plow.scale || 1), rbMeta: { epoch: 0, patchId: 0, stepId: 0 } };   /* 连续载重：已转交铲斗的车后质量；rbMeta＝回读元数据（复用） */
    stats.modes[mode]++;
    stats.activated++;
    return true;
  }

  /* 每物理步驱动：铲斗线推进、求解。正常返回活动 patch 的只读视图（渲染消费）；
   * drain 发生的那一步返回 { drained: true, toBlade }——车后材料点的质量转交铲斗（active→active）。 */
  function step(dt, plow) {
    if (!patch) return null;
    patch.age += dt;
    var gone = !plow || plow.region !== patch.region || (plow.vm !== "plowing" && plow.vm !== "heavy" && plow.vm !== "accel");
    var outOfZone = plow ? (plow.dir > 0 ? plow.front > patch.x1 + 12 : plow.front < patch.x0 - 12) : true;
    if (gone || outOfZone || patch.age >= ZU_MPM_PATCH_MAX_AGE) {
      patch.lastFront = plow ? plow.front : undefined;
      var drained = drain(gone ? "plow-gone" : outOfZone ? "out-of-zone" : "timeout");
      return { drained: true, toBlade: drained.toBlade, lost: drained.lost };
    }
    patch.lastFront = plow.front;
    /* 物理时钟（P0-02）：固定物理步只在这里推进；GPU 代际与它同基，回读受理与否不影响。 */
    patch.stepSeq++;
    /* 铲斗线在区域局部坐标：solver 域 x = 世界 x − x0、地面 = 域底（建时已设 groundY=H）。 */
    var bxLocal = plow.front - patch.x0, bladeTop = ZU_MPM_PATCH_GROUND - 26 * plow.scale, bladeVx = plow.vx || 0;
    patch.solver.setBlade(bxLocal, bladeTop, bladeVx, ZU_MPM_BLADE_TAN, plow.dir);
    /* CPU 与 GPU 共用 suggestDt 的同一条时间步计划（此前 CPU 走 CFL 自适应、GPU 恒 4 子步 × dt/4——
     * 两侧模拟速率不同，镜像必然漂移）。CPU 行为与旧 step(dt, 4) 逐位相同。 */
    var plan = patch.solver.suggestDt(dt, ZU_MPM_PATCH_SUBSTEPS), t0 = now();
    if (patch.gpuPrimary) {
      /* GPU 主求解：CPU 不做全量求解。每份新回读把完整粒子状态导入 CPU 求解器作检查点（质量逐点对账，
       * 对不上即拒绝）；连续多步没有新检查点（GPU 停摆、回读全被拒、设备挂起）就从检查点补步接管回 CPU。
       * 重挂换了 GPU 管理器（setGpu）后 runner 已随旧设备释放，同样落进接管分支——不另写一套补步。 */
      if (patch.runner) {
        patch.runner.setBlade(bxLocal, bladeTop, bladeVx, ZU_MPM_BLADE_TAN, plow.dir);
        if (patch.runner.step(dt, plan.substeps, plan.dt)) {
          stats.gpuSteps++;
          patch.rbMeta.epoch = patch.epoch; patch.rbMeta.patchId = patch.id; patch.rbMeta.stepId = patch.stepSeq;
          patch.runner.requestReadback(patch.rbMeta);
        } else dropRunner(patch);
        importCheckpoint(patch);
      }
      if (!patch.runner || patch.stepSeq - patch.checkpointStep > ZU_MPM_GPU_TAKEOVER_STEPS) {
        patch.gpuPrimary = false;
        dropRunner(patch, "takeover");
        /* 补上落后的步：从检查点那一步起逐步推进，铲刃按每个物理步的真实推进量回拨（此前一次补 k 步都停在当前
         * 铲刃位置上，补完的铲刃比 GPU 超前 k 步——第一轮审查）。 */
        for (var k = patch.stepSeq - patch.checkpointStep - 1; k >= 0; k--) {
          patch.solver.setBlade(bxLocal - bladeVx * dt * k, bladeTop, bladeVx, ZU_MPM_BLADE_TAN, plow.dir);
          patch.solver.stepPlan(plan.dt, plan.substeps);
        }
      }
    } else {
      patch.solver.stepPlan(plan.dt, plan.substeps);
      ringPush(cpuRing, now() - t0);
      if (patch.runner) {
        patch.runner.setBlade(bxLocal, bladeTop, bladeVx, ZU_MPM_BLADE_TAN, plow.dir);
        if (patch.runner.step(dt, plan.substeps, plan.dt)) {
          stats.gpuSteps++;
          patch.rbMeta.epoch = patch.epoch; patch.rbMeta.patchId = patch.id; patch.rbMeta.stepId = patch.stepSeq;
          patch.runner.requestReadback(patch.rbMeta);   /* 发起时的物理步号 */
        } else dropRunner(patch);   /* 设备丢失等：静默回退 CPU */
      }
    }
    if (!Number.isFinite(patch.solver.totalMass()) || patch.solver.resetCount > 40) {
      var div = drain("diverged");
      return { drained: true, toBlade: div.toBlade, lost: div.lost };
    }
    /* 视图对象复用（审查 P2-8：活动期间 60/s 小分配 → 单对象字段更新）。
     * 渲染契约（SnowFX 5.2 · P0-01）：positions＝[x0,y0,x1,y1,…] 每点恰好 2 个浮点，masses＝每点 1 个；
     * CPU 与 GPU 两条路径同格式。patchHeight 由渲染端读，不得硬编码域高。 */
    var view = patch.viewObj || (patch.viewObj = { id: 0, epoch: 0, x0: 0, x1: 0, floorY: 0, patchHeight: ZU_MPM_PATCH_GROUND, dir: 1,
      count: 0, mass: 0, stepId: 0, source: "cpu", positions: null, masses: null, gpuGen: -1, toBlade: 0, bladeX: NaN, bladeTan: 0, bladeH: 26, onRendered: noteRendered });
    view.id = patch.id; view.epoch = patch.epoch; view.x0 = patch.x0; view.x1 = patch.x1;
    view.floorY = patch.floorY; view.patchHeight = patch.patchHeight; view.dir = patch.dir;
    view.stepId = patch.stepSeq;
    /* 铲面的 patch 局部参数：渲染端据此不画已转交铲斗的车后材料点（判在同一条铲面线上，不是铲刃竖线）。 */
    view.bladeX = plow.front - patch.x0; view.bladeTan = ZU_MPM_BLADE_TAN; view.bladeH = patch.bladeH;
    /* 连续载重（SnowFX 5.2）：车后（已被铲斗越过、翻过斗顶落回头后）的材料点质量每个物理步转交铲斗
     * bladeLoad（active→active），不等排水时一次性结算——铲车的负载感、受阻减速与雪浪高度随推雪过程连续变化。
     * patch.advanced 记已转交量：排水只补差额；totalMass 相应扣减（场景账本的 active 桶里这部分已在 bladeLoad）。
     * 位置取 CPU 求解器（质量权威）——GPU 回读可能滞后一两步，不拿它记账。 */
    var posA = patch.posBuf || (patch.posBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS * 2));
    var massA = patch.massBuf || (patch.massBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS));
    /* CPU 位置与质量每个物理步只读一次：记账用它，CPU 视图也直接用它（GPU 视图用回读缓冲）。 */
    patch.solver.readPositions(posA); patch.solver.readMasses(massA);
    var nA = patch.solver.count, behindNow = 0;
    for (var a = 0; a < nA; a++) {
      if (behindFace(patch, plow.front, posA[a * 2] + patch.x0, posA[a * 2 + 1])) behindNow += massA[a];
    }
    var gain = behindNow - patch.advanced;
    if (gain > 1e-9) { patch.advanced += gain; view.toBlade = gain; }
    else view.toBlade = 0;
    view.mass = patch.solver.totalMass() - patch.advanced;   /* 转交之后结账：视图质量＋已转交量＝求解器质量 */
    /* 渲染位置：GPU 最新回读——代际与新鲜度都过（fresh）才用（GPU 结果真实进入可见画面）；
     * 回读迟到、被跳过、布局或质量对账不过、GPU 不在时用 CPU 位置，语义不变。 */
    var gpu = patch.runner && fresh(patch, patch.runner.peek()) ? patch.runner.takeForRender() : null;
    if (gpu) {
      patch.renderRes = gpu;
      view.count = gpu.pointCount;
      view.positions = gpu.positions; view.masses = gpu.masses;
      view.source = "gpu"; view.gpuGen = gpu.physicsStepId; view.stepId = gpu.physicsStepId;
      stats.gpuFrames++;
    } else {
      patch.renderRes = null;
      view.count = nA;
      view.positions = posA; view.masses = massA;
      view.source = "cpu"; view.gpuGen = -1;
      stats.cpuFrames++;
    }
    return view;
  }

  /* 排水：材料点按 ZU_MPM_PATCH_BIN 聚合——车头前方的回写高度场（active→pile/capLoss），
   * 车后（铲面背后）的质量转交铲斗 bladeLoad（active→active，随铲车卸载结算）。
   * 统一返回 { toBlade, lost }：toBlade＝车后质量 − 连续载重已转交的量（可为负，见下）、lost 回铺被拒收（越界）的质量，
   * 由 simulation 记 retired——消费端（step/forceDrain/10 的四处）都按此形状解构，负的 toBlade 从铲斗里扣回。 */
  function drain(reason) {
    if (!patch) return { toBlade: 0, lost: 0 };
    importCheckpoint(patch);   // GPU 主求解：排水前用上已落地的最新检查点
    var solver = patch.solver;
    var n = solver.count;
    /* SnowFX 5.1（P1-05）：读写缓冲挂 patch 复用（原来每次排水两块新 TypedArray）。 */
    var pos = patch.posBuf || (patch.posBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS * 2));
    var mass = patch.massBuf || (patch.massBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS));
    solver.readPositions(pos); solver.readMasses(mass);
    var front = patch.lastFront !== undefined ? patch.lastFront : (patch.dir > 0 ? patch.x1 : patch.x0);
    var toBlade = 0;
    var bins = {};
    for (var i = 0; i < n; i++) {
      var wx = pos[i * 2] + patch.x0;
      if (behindFace(patch, front, wx, pos[i * 2 + 1])) { toBlade += mass[i]; continue; }
      var key = Math.round(wx / ZU_MPM_PATCH_BIN) * ZU_MPM_PATCH_BIN;
      bins[key] = (bins[key] || 0) + mass[i];
    }
    var lost = 0;
    Object.keys(bins).forEach(function (key) {
      var mx = Number(key);
      /* 审查 M5：bin 同时钳到 patch 与承载面边界——patch 窗口可越出 pile.x1，越界部分 deposit
       * 会静默拒收（返回 false 不吸收质量），显式计入 lost 交 simulation 记 retired。 */
      var bounds = regionBounds ? regionBounds(patch.region) : null;
      var lo = Math.max(patch.x0 + 2, bounds ? bounds.x0 + 2 : patch.x0 + 2);
      var hi = Math.min(patch.x1 - 2, bounds ? bounds.x1 - 2 : patch.x1 - 2);
      mx = Math.max(lo, Math.min(hi, mx));
      var got = deposit(patch.region, mx, bins[key], false);
      if (got === false || got === null) lost += bins[key];
    });
    /* 连续载重已转交的部分只补差额——差额可以为负：材料点从车后回到车前（铲车倒车、翻过斗顶又落回斗前）时，
     * 已记进铲斗的那份在这里扣回，那份雪随后由下面的 deposit 回铺，不双计（第一轮审查：旧写法钳到 0，多出一份）。 */
    toBlade = toBlade - patch.advanced;
    patch.advanced = 0;
    stats.drained++;
    stats.lastLost = lost;
    if (reason !== "plow-gone" && reason !== "out-of-zone" && reason !== "timeout") stats.cancelled++;
    if (patch.runner) { handOver(patch); patch.runner.dispose(); }
    patch = null;
    return { toBlade: toBlade, lost: lost };
  }

  function forceDrain() { return drain("plow-gone"); }

  /* 场景整体重置（resetScene）用：雪面账本即将清零，patch 内质量随场景丢弃、不走 deposit。 */
  function discard() { if (patch && patch.runner) { handOver(patch); patch.runner.dispose(); } patch = null; }

  return {
    maybeActivate: maybeActivate,
    step: step,
    forceDrain: forceDrain,
    discard: discard,
    get active() { return patch ? { id: patch.id, region: patch.region, mass: patch.mass, points: patch.points, x0: patch.x0, x1: patch.x1, material: patch.matId } : null; },
    /* 活动补丁的远端挡墙（SnowFX 5.2）：窗口里只剩薄底，窗口外的前方雪若按安息角流进来，补丁前沿会
     * 越冲越宽、材料点轮廓与雪面接不上。simulation 让 pile.relax 在这个 x 上不跨列搬运。无补丁返回 undefined。 */
    wallAt: function (region) { return patch && patch.region === region ? (patch.dir > 0 ? patch.x1 : patch.x0) : undefined; },
    /* 场景账本的 active 桶：patch 内质量减去已转交铲斗的部分（那部分在 bladeLoad 里）。 */
    get totalMass() { return patch ? Math.max(0, patch.solver.totalMass() - patch.advanced) : 0; },
    get gpuStats() { return patch && patch.runner ? patch.runner.stats() : null; },
    /* SnowFX 5.2：GPU 链路诊断（低频读取，经 simulation 的诊断入口外露）。solverMode 区分本 patch 的求解来源：
     * gpu＝GPU 镜像在步进且渲染正在用 GPU 回读；cpu-mirror＝GPU 在步进但渲染回退 CPU 位置（回读迟到／被拒）；
     * cpu＝没有 GPU。计数字段区分「已读取／已选中（takes）／有效几何已提交（uniqueRendered）」，同一份结果不重复计。 */
    get gpuMode() { return gpuMode; },
    /* 运行时切换计算模式（调试／诊断入口，不占设置键）：下一个激活的 patch 生效。 */
    setGpuMode: function (mode) {
      if (ZU_MPM_MODES.indexOf(mode) < 0) return false;
      gpuMode = mode;
      return true;
    },
    /* SnowFX 5.2（第三轮审查追查）：几何被保留的重挂里模拟对象跨 provider 存活，GPU 管理器却归 provider 所有——
     * 旧 provider 卸载时把自己的管理器连同设备释放了，保留下来的模拟还攥着那个已释放的管理器，此后整个会话静默退回
     * CPU（5.1 起就有）。新 provider 挂载时把新管理器交进来：换引用、丢掉属于旧设备的 runner（主求解的 patch 下一步
     * 按接管补步交回 CPU；镜像模式的 CPU 本就是权威，无感）。下一个激活的 patch 用新管理器重建 runner。 */
    setGpu: function (gpu) {
      if (gpu === opts.gpu) return false;
      opts.gpu = gpu || null;
      if (patch && patch.runner) { handOver(patch); patch.runner.dispose(); patch.runner = null; }
      return true;
    },
    gpuDiagnostics: function () {
      var rs = patch && patch.runner ? patch.runner.stats() : null, res = patch ? patch.renderRes : null;
      return {
        /* mode＝本 patch 生效的计算模式；solverMode＝本帧渲染实际用的来源。 */
        mode: patch ? patch.mode : gpuMode, requestedMode: gpuMode,
        gpuPrimary: !!(patch && patch.gpuPrimary), checkpointAgeSteps: patch && patch.gpuPrimary ? patch.stepSeq - patch.checkpointStep : null,
        gpuCheckpointImports: stats.checkpoints, gpuCheckpointRejects: stats.checkpointRejects, gpuTakeovers: stats.takeovers, autoProbes: stats.probes,
        modeActivations: Object.assign({}, stats.modes), cpuSolverTimeP95Now: ringP95(cpuRing),
        solverMode: !patch || !patch.runner ? "cpu" : res ? "gpu" : "cpu-mirror",
        activePatchCount: patch ? 1 : 0, activePointCount: patch ? patch.points : 0,
        gpuPhysicsStepCount: stats.gpuSteps, gpuPatchActivations: stats.gpuActivations, gpuFallbackCount: stats.gpuFallbacks,
        gpuRenderedFrames: stats.gpuFrames, cpuRenderedFrames: stats.cpuFrames,
        gpuResultAgeSteps: res ? patch.stepSeq - res.physicsStepId : null,
        gpuResultAgeMs: res ? Math.max(0, now() - res.completedAt) : null,
        gpuVisiblePointCount: agg.visiblePoints + (rs ? rs.visiblePoints : 0), gpuUniqueRenderedGenCount: agg.uniqueRendered + (rs ? rs.uniqueRendered : 0),
        gpuReadbackRequestedCount: agg.requested + (rs ? rs.readbackRequested : 0), gpuReadbackCompletedCount: agg.completed + (rs ? rs.readbacks : 0),
        gpuReadbackSkippedCount: agg.skipped + (rs ? rs.readbackSkipped : 0),
        gpuReadbackRejectedCount: agg.rejected + (rs ? rs.readbackRejected + rs.timeouts : 0),
        /* runner 出册后它自己的原因随之清空，退回管理器级汇总里最近一次原因。 */
        gpuFallbackReason: rs ? rs.fallbackReason : (opts.gpu && typeof opts.gpu.stats === "function" ? opts.gpu.stats().gpuFallbackReason : null),
        gpuReadbackLatencyP95: rs ? rs.readbackLatencyP95 : 0,
        gpuSubmissionTimeP95: rs ? rs.submissionTimeP95 : 0, cpuSolverTimeP95: ringP95(cpuRing),
        patchSubsteps: patch ? patch.solver.stats().lastSubsteps : 0
      };
    },
    stats: function () { return Object.assign({}, stats); },
    /* 调试／测试钩子：fresh 是 GPU 结果新鲜度的纯判定（真值表由回归测试逐项钉住）。 */
    _test: { drain: drain, fresh: fresh, patch: function () { return patch; } }
  };
}
