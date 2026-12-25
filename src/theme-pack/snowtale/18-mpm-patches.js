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
 *   "auto"             （SnowFX 5.2 R2 起决策在 24-mpm-auto-mode，这里只在 patch 激活时问一次）按 CPU 步耗时的 p90 实测决定：
 *                      ≥ 4 ms（弱机或更大的 patch）且连续两个 patch 结论都慢才交给 GPU；GPU 连续 4 个 patch 后回 CPU 探测
 *                      一次，连续两个探测都快才交还；中间滞回、最小驻留、失败冷却与端到端判据见 24 头注释。 */
var ZU_MPM_MODES = ["auto", "cpu-only", "gpu-primary", "mirror-validate"];
var ZU_MPM_GPU_TAKEOVER_STEPS = 8;
/* SnowFX 5.2 R2（P1-02）：有界异步收尾的等待上界。只有 step() 路径（plow-gone／out-of-zone／timeout）允许等——
 * 最多 3 个物理步或 80ms 墙钟（先到为准）；超时按「最新有效检查点＋可用后缀重放」收尾并把缺口如实记账。
 * forceDrain／discard／setGpu／设备丢失不走等待，必须同步立即收尾。不得在渲染主循环等 GPU、不得同步阻塞 mapAsync。 */
var ZU_MPM_FINALIZE_MAX_WAIT_STEPS = 3, ZU_MPM_FINALIZE_MAX_WAIT_MS = 80;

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
  var gpuMode = ZU_MPM_MODES.indexOf(opts.gpuMode) >= 0 ? opts.gpuMode : "auto";
  var stats = { activated: 0, drained: 0, cancelled: 0, massConserved: 0, gpuActivations: 0, gpuFallbacks: 0, gpuSteps: 0, gpuFrames: 0, cpuFrames: 0,
    checkpoints: 0, checkpointRejects: 0, takeovers: 0, probes: 0, modes: { "cpu-only": 0, "gpu-primary": 0, "mirror-validate": 0 },
    renderAccepted: 0, renderRejected: 0,
    finalizeExact: 0, finalizeReplayed: 0, finalizeGapSteps: 0, finalizeWaits: 0, finalizeTimeouts: 0,
    replayTakeovers: 0, checkpointImportsFreshAtDrain: 0 };
  /* CPU 求解耗时的固定容量环（诊断读取时才排序，热路径只写一格）。 */
  var cpuRing = { buf: new Float32Array(32), i: 0, n: 0 };
  /* SnowFX 5.2 R2（P1-03／P1-02）：物理输入历史（每 patch 复用同一缓冲，激活时重置——stepId 以 patch 内计，不重置
   * 会串 patch）、有界异步收尾状态机（23）与 AUTO 决策（24，P1-04）。22／23／24／48 是本分片的硬依赖：生产包按名序
   * 全量拼装恒有它们；装载集里缺了任何一个就是装配错误，让它当场抛 ReferenceError，不悄悄退回旧的估计式／旧判定。 */
  var history = zuMpmCreateHistory(16);
  var finalizer = zuMpmCreateFinalizer({ maxWaitSteps: ZU_MPM_FINALIZE_MAX_WAIT_STEPS, maxWaitMs: ZU_MPM_FINALIZE_MAX_WAIT_MS });
  var autoMod = zuMpmCreateAutoMode({ now: now });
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
  /* runner 出册前把它的计数上交（诊断跨 patch／runner 生命周期不丢——接管、排水、设备丢失之后仍可读）。
   * SnowFX 5.2 R2（P1-01）：19 会把 uniqueRendered→uniqueGeometryGenerations、visiblePoints→contributingPoints
   * （每帧有效贡献点累计）并保留旧名别名——两个名字都认，读到新名用新名；几何提交／贡献帧计数读到才加。 */
  var agg = { requested: 0, completed: 0, skipped: 0, rejected: 0, uniqueRendered: 0, visiblePoints: 0, dispatches: 0,
    geometrySubmissions: 0, contributingPointFrames: 0 };
  function handOver(p) {
    if (!p.runner) return;
    var s = p.runner.stats();
    agg.requested += s.readbackRequested; agg.completed += s.readbacks; agg.skipped += s.readbackSkipped;
    agg.rejected += s.readbackRejected + s.timeouts;
    agg.uniqueRendered += s.uniqueGeometryGenerations !== undefined ? s.uniqueGeometryGenerations : s.uniqueRendered;
    agg.visiblePoints += s.contributingPoints !== undefined ? s.contributingPoints : s.visiblePoints;
    agg.geometrySubmissions += s.geometrySubmissions !== undefined ? s.geometrySubmissions : 0;
    agg.contributingPointFrames += s.contributingPointFrames !== undefined ? s.contributingPointFrames : 0;
    agg.dispatches += s.dispatches;
  }
  function dropRunner(p, why) {
    if (!p.runner) return;
    handOver(p);
    p.runner.dispose(); p.runner = null; stats.gpuFallbacks++;
    if (why === "takeover") stats.takeovers++;
    /* SnowFX 5.2 R2（P1-04）：runner 出册＝本 patch 的 GPU 求解结束（接管或设备丢失）。 */
    autoMod.notePatchEnd({ patchId: p.id, mode: p.mode, outcome: why === "takeover" ? "takeover" : "device-lost" });
  }
  /* 检查点导入（GPU_PRIMARY）：有新回读就把完整粒子状态写进 CPU 求解器。物理步与排水前各调一次——
   * 排水前那一次让 drain 用上已经落地的最新状态，少滞后一份回读。返回是否导入成功（推进了 checkpointStep）。 */
  function importCheckpoint(p) {
    /* 只在 GPU 主求解下导入（镜像模式的回读不带 raw，排水前那次此前无条件调用、白记一次检查点拒收）。 */
    if (!p.gpuPrimary || !p.runner) return false;
    var cp = p.runner.peek();
    if (!cp || !cp.raw || cp.requestId === p.lastImportReq) return false;
    p.lastImportReq = cp.requestId;
    /* SnowFX 5.2 R2（P1-02）：比已导入检查点更旧的回读一律忽略——不得用过期回读覆盖（正常老化，不计拒收）。 */
    if (cp.physicsStepId < p.checkpointStep) return false;
    if (cp.physicsStepId >= 0 && cp.physicsStepId <= p.stepSeq && p.solver.importState(cp.raw, ZU_MPM_PARTICLE_FLOATS)) {
      p.checkpointStep = cp.physicsStepId; stats.checkpoints++;
      return true;
    }
    stats.checkpointRejects++;
    return false;
  }
  /* 渲染端提交几何后回调（视图上的 onRendered）：只有通过代际级判定的回报才让 runner 记一次有效提交
   * （来源是 GPU、与被消费的回读同代、确实已提交）——没画出来的帧后端不再调用 onRendered。 */
  function noteRendered(view, report) {
    if (!patch || view !== patch.viewObj || !patch.renderRes || !patch.runner) return;
    /* SnowFX 5.2 R2（P1-01）：判定契约在 48-render-report（raxSnowRenderReportVerdict）；分片不在装载集里时
     * （旧夹具）按拒收记账，不让 runner 把无回报的帧计成有效提交。 */
    if (!raxSnowRenderReportVerdict(report, patch.renderRes)) { stats.renderRejected++; return; }
    stats.renderAccepted++;
    patch.runner.noteRendered(patch.renderRes, report);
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
  /* SnowFX 5.2 R2（P1-04）：质量档位＝patch 质量／（区域满深质量），钳 [0,1]——AUTO 决策与采样的规模特征。 */
  function massTierOf(p) {
    var t = (p ? p.mass : 0) / (ZU_MPM_PATCH_W * ZU_MPM_PATCH_MAX_DEPTH);
    return Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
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
    /* SnowFX 5.2 R2（P1-04）：AUTO 决策（24-mpm-auto-mode）只在 patch 激活这一刻调一次，patch 中途不切。 */
    var mode = gpuMode === "auto" ? autoMod.decide({ gpuReady: gpuReady, pointCount: pts.length, substeps: ZU_MPM_PATCH_SUBSTEPS,
      massTier: massTierOf({ mass: mass }), patchId: seq + 1 }) : gpuMode;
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
    history.reset();   /* SnowFX 5.2 R2（P1-03）：stepId 以 patch 内计——旧 patch 的记录不得串进新 patch */
    patch = { id: ++seq, gen: 0, epoch: runner && Number.isSafeInteger(runner.epoch) ? runner.epoch : -1, region: region,
      plowStyle: plow.style, x0: x0, x1: x0 + ZU_MPM_PATCH_W, patchHeight: ZU_MPM_PATCH_GROUND,
      dir: dir, floorY: floorY, solver: solver, age: 0, mass: mass, points: pts.length, state: "ACTIVE", matId: matId,
      runner: runner, stepSeq: 0, renderRes: null, mode: mode, gpuPrimary: gpuPrimary, checkpointStep: 0, lastImportReq: 0,
      advanced: 0, bladeH: 26 * (plow.scale || 1), rbMeta: { epoch: 0, patchId: 0, stepId: 0 },
      lastReqStep: 0, finalizing: false, drainReason: null, finalTarget: 0 };   /* 连续载重：已转交铲斗的车后质量；rbMeta＝回读元数据（复用）；末三项＝统一收尾状态（P1-02） */
    stats.modes[mode]++;
    stats.activated++;
    return true;
  }

  /* ── SnowFX 5.2 R2（P1-02）：统一收尾 ────────────────────────────────────────────────
   * 流水线：finalizePatch → stopNewSubmission → captureTargetStep → selectLatestValidCheckpoint →
   *         replayMissingSteps → validateState → classifyMaterial → transferMassOnce → releaseResources
   * step() 路径（plow-gone／out-of-zone／timeout）在 GPU 主求解且检查点落后时允许「有界异步收尾」：发起目标步的
   * 最后一次回读（已有在途的不重复发），进入 DRAINING，最多等 ZU_MPM_FINALIZE_MAX_WAIT_STEPS 个物理步或
   * ZU_MPM_FINALIZE_MAX_WAIT_MS；期间不提交 GPU 步、不推进 stepSeq，返回上一帧视图。forceDrain／discard／
   * setGpu／设备丢失（runner 没了）都必须同步立即收尾。 */
  function canFinalizeAsync() {
    return !!(patch && patch.gpuPrimary && patch.runner && patch.viewObj &&
      patch.checkpointStep < patch.stepSeq);
  }
  /* 目标步回读的补发（幂等）：该步在正常求解时已发起过就不重发；在途满被跳过时，收尾等待期间每步补发一次。 */
  function requestFinalReadback() {
    if (!patch || !patch.runner || patch.lastReqStep >= patch.finalTarget) return;
    patch.rbMeta.epoch = patch.epoch; patch.rbMeta.patchId = patch.id; patch.rbMeta.stepId = patch.finalTarget;
    if (patch.runner.requestReadback(patch.rbMeta)) patch.lastReqStep = patch.finalTarget;
  }
  function beginFinalize(reason) {
    patch.finalizing = true; patch.drainReason = reason; patch.finalTarget = patch.stepSeq;
    finalizer.begin(reason);
    stats.finalizeWaits++;
    requestFinalReadback();
    if (patch.viewObj) { patch.viewObj.finalizing = true; patch.viewObj.toBlade = 0; }   /* toBlade 已在原步记过账，清零防调用方重复入账 */
  }
  function finishDrainStep() {
    var drained = drain(patch.drainReason || "timeout");
    return { drained: true, toBlade: drained.toBlade, lost: drained.lost, replayedSteps: drained.replayedSteps, gapSteps: drained.gapSteps };
  }
  function stepFinalizing() {
    importCheckpoint(patch);   /* 目标步（或中间步）的回读到了就导入 */
    if (!patch.runner || patch.checkpointStep >= patch.finalTarget) { finalizer.finish(); return finishDrainStep(); }
    if (finalizer.tick(now()) === "timeout") stats.finalizeTimeouts++;
    if (finalizer.state() === "timeout") return finishDrainStep();   /* 等不到：按最新检查点＋可用后缀重放收尾 */
    requestFinalReadback();    /* 目标步回读还没发出（在途满被跳过）就补发；已发出则 no-op */
    var view = patch.viewObj;
    if (view) { view.finalizing = true; view.toBlade = 0; return view; }
    return finishDrainStep();
  }
  /* 接管补步（P1-03）：从检查点按历史记录的真实输入逐步重放到 stepSeq（22 的 zuMpmReplaySteps，与最终收尾共用）——
   * 铲刃不再用「当前位置往回按匀速估计」（旧式 bladeX − bladeVx·dt·k 还原不了加减速、抬斗与自适应子步）。 */
  function replayTakeover(p) {
    var replayed = zuMpmReplaySteps(p.solver, history, p.checkpointStep, p.stepSeq).replayed;
    stats.replayTakeovers += replayed;
    return replayed;
  }

  /* 每物理步驱动：铲斗线推进、求解。正常返回活动 patch 的只读视图（渲染消费）；
   * drain 发生的那一步返回 { drained: true, toBlade, lost, replayedSteps?, gapSteps? }——车后材料点的质量转交
   * 铲斗（active→active）。 */
  function step(dt, plow) {
    if (!patch) return null;
    /* SnowFX 5.2 R2（P1-02）：DRAINING——有界异步收尾中。 */
    if (patch.finalizing) return stepFinalizing();
    patch.age += dt;
    var gone = !plow || plow.region !== patch.region || (plow.vm !== "plowing" && plow.vm !== "heavy" && plow.vm !== "accel");
    var outOfZone = plow ? (plow.dir > 0 ? plow.front > patch.x1 + 12 : plow.front < patch.x0 - 12) : true;
    if (gone || outOfZone || patch.age >= ZU_MPM_PATCH_MAX_AGE) {
      patch.lastFront = plow ? plow.front : undefined;
      var reason = gone ? "plow-gone" : outOfZone ? "out-of-zone" : "timeout";
      if (canFinalizeAsync()) { beginFinalize(reason); return patch.viewObj; }
      var drained = drain(reason);
      return { drained: true, toBlade: drained.toBlade, lost: drained.lost, replayedSteps: drained.replayedSteps, gapSteps: drained.gapSteps };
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
    /* SnowFX 5.2 R2（P1-03）：每个成功推进的物理步都把真实输入记进历史（GPU 主求解的步也记——接管补步与最终
     * 收尾都要按「当时的输入」重放，而不是拿当前铲刃估计；外脉冲／边界态当前恒 0，留字段）。 */
    if (history) history.record(patch.stepSeq, { dt: dt, substeps: plan.substeps, dtSub: plan.dt, bladeX: bxLocal, bladeTop: bladeTop,
      bladeVx: bladeVx, bladeTan: ZU_MPM_BLADE_TAN, dir: plow.dir, materialId: patch.matId, boundaryState: 0, impulseX: 0, impulseY: 0 });
    var stepGpuOk = false, stepCpOk = false, stepRunner = null;
    if (patch.gpuPrimary) {
      /* GPU 主求解：CPU 不做全量求解。每份新回读把完整粒子状态导入 CPU 求解器作检查点（质量逐点对账，
       * 对不上即拒绝）；连续多步没有新检查点（GPU 停摆、回读全被拒、设备挂起）就从检查点补步接管回 CPU。
       * 重挂换了 GPU 管理器（setGpu）后 runner 已随旧设备释放，同样落进接管分支——不另写一套补步。 */
      if (patch.runner) {
        stepRunner = patch.runner;
        patch.runner.setBlade(bxLocal, bladeTop, bladeVx, ZU_MPM_BLADE_TAN, plow.dir);
        stepGpuOk = patch.runner.step(dt, plan.substeps, plan.dt);
        if (stepGpuOk) {
          stats.gpuSteps++;
          patch.rbMeta.epoch = patch.epoch; patch.rbMeta.patchId = patch.id; patch.rbMeta.stepId = patch.stepSeq;
          if (patch.runner.requestReadback(patch.rbMeta)) patch.lastReqStep = patch.stepSeq;
        } else dropRunner(patch);   /* 设备丢失等：静默回退 CPU */
        stepCpOk = importCheckpoint(patch);
      }
      if (!patch.runner || patch.stepSeq - patch.checkpointStep > ZU_MPM_GPU_TAKEOVER_STEPS) {
        patch.gpuPrimary = false;
        dropRunner(patch, "takeover");
        /* 补上落后的步：从检查点那一步起按历史真实输入逐步重放（P1-03）。 */
        replayTakeover(patch);
      }
    } else {
      patch.solver.stepPlan(plan.dt, plan.substeps);
      var cpuMs = now() - t0;
      ringPush(cpuRing, cpuMs);
      /* SnowFX 5.2 R2（P1-04）：CPU 求解样本喂给 AUTO 决策器（ms 与环里同一次计时）。 */
      autoMod.noteCpuSample({ patchId: patch.id, points: patch.solver.count, substeps: plan.substeps, massTier: massTierOf(patch), ms: cpuMs });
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
      /* 发散：CPU 状态已不可信，同步立即收尾（不进 DRAINING 等回读——等来的也是坏状态）。 */
      var div = drain("diverged");
      return { drained: true, toBlade: div.toBlade, lost: div.lost, replayedSteps: div.replayedSteps, gapSteps: div.gapSteps };
    }
    /* 视图对象复用（审查 P2-8：活动期间 60/s 小分配 → 单对象字段更新）。
     * 渲染契约（SnowFX 5.2 · P0-01）：positions＝[x0,y0,x1,y1,…] 每点恰好 2 个浮点，masses＝每点 1 个；
     * CPU 与 GPU 两条路径同格式。patchHeight 由渲染端读，不得硬编码域高。 */
    var view = patch.viewObj || (patch.viewObj = { id: 0, epoch: 0, x0: 0, x1: 0, floorY: 0, patchHeight: ZU_MPM_PATCH_GROUND, dir: 1,
      count: 0, mass: 0, stepId: 0, source: "cpu", positions: null, masses: null, gpuGen: -1, toBlade: 0, bladeX: NaN, bladeTan: 0, bladeH: 26, finalizing: false, onRendered: noteRendered });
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
    view.finalizing = false;                                 /* 正常步不在收尾中（DRAINING 的视图在 stepFinalizing 里标） */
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
    /* SnowFX 5.2 R2（P1-04）：GPU 步样本（提交／回读耗时、结果是否新鲜、检查点是否导入成功）喂给 AUTO 决策器。
     * runner 可能在同一步被接管丢弃——用 step 里捕获的引用读计数；lastSubmitMs／lastReadbackMs 由 19 提供，读不到按 0。 */
    if (stepGpuOk) {
      autoMod.noteGpuSample({ patchId: patch.id, points: patch.points, substeps: plan.substeps, massTier: massTierOf(patch),
        submitMs: stepRunner && typeof stepRunner.lastSubmitMs === "number" ? stepRunner.lastSubmitMs : 0,
        readbackMs: stepRunner && typeof stepRunner.lastReadbackMs === "number" ? stepRunner.lastReadbackMs : 0,
        fresh: !!gpu, checkpointOk: stepCpOk });
    }
    return view;
  }

  /* 排水（SnowFX 5.2 R2 · P1-02 统一收尾流水线）：
   *   captureTargetStep      目标步＝本 patch 实际完成的最后物理步（stepSeq，只算已提交／已推进的步）；
   *   selectLatestValidCheckpoint  导入最新完成的有效回读（比已导入检查点更旧的回读在 importCheckpoint 里被忽略）；
   *   replayMissingSteps     GPU 主求解下 CPU 状态停在检查点——按历史真实输入重放到目标步（CPU 求解含接管后每步
   *                          都在推进，重放会双倍步进，不做）；缺步如实记 gap，不伪造输入；
   *   validateState          逐字段验有限、质量／塑性为正——坏账不回铺、不转交；
   *   classifyMaterial       车后／车前分桶用目标步那一刻的铲刃位置与姿态（history.get(targetStep)，取不到才退回
   *                          lastFront）；车头前方按 ZU_MPM_PATCH_BIN 聚合回写高度场（active→pile/capLoss）；
   *   transferMassOnce       车后质量转交铲斗 bladeLoad，只补连续载重的差额（可负），patch.advanced 归零一次；
   *   releaseResources       runner 出册并释放。
   * 统一返回 { toBlade, lost, replayedSteps, gapSteps }：toBlade＝车后质量 − 连续载重已转交的量（可为负）、
   * lost＝回铺被拒收（越界）的质量、replayedSteps／gapSteps＝收尾时重放／缺失的物理步数。已排水后再 drain
   * 返回 { toBlade: 0, lost: 0, already: true }，无任何副作用（幂等）。 */
  function drain(reason) {
    if (!patch) return { toBlade: 0, lost: 0, already: true };
    /* 等待态落地：forceDrain／setGpu／设备丢失会在 DRAINING 等待中同步收尾，等待小状态机若留在 waiting，
     * 下一个补丁的 begin 幂等返回、沿用这次的已等待步数与起始墙钟，第一个物理步就判超时（有界等待名存实亡）。
     * 只动状态、不动统计；timeout／done 态由下一次 begin 自行重置。 */
    if (finalizer.state() === "waiting") finalizer.finish();
    var solver = patch.solver;
    var wasGpuPrimary = patch.gpuPrimary;
    /* captureTargetStep。 */
    var target = patch.stepSeq;
    /* selectLatestValidCheckpoint：排水前用上已落地的最新检查点（少滞后一份回读）。 */
    var newest = -1;
    if (patch.runner && typeof patch.runner.peek === "function") { var pk = patch.runner.peek(); if (pk) newest = pk.physicsStepId; }
    importCheckpoint(patch);
    /* 收尾用的检查点＝最新完成的回读（无论它是在本调用里导入的，还是此前的物理步／收尾等待里已导入的）。 */
    if (newest >= 0 && patch.checkpointStep === newest) stats.checkpointImportsFreshAtDrain++;
    /* replayMissingSteps。 */
    var replayed = 0, gap = 0;
    if (wasGpuPrimary) {
      if (patch.checkpointStep < target) {
        var cov = history.coverage(patch.checkpointStep, target);
        var fplan = zuMpmFinalizePlan({ stepSeq: target, checkpointStep: patch.checkpointStep, latestCheckpointStep: newest, historyCoverage: cov });
        if (fplan.replaySteps > 0) {
          var rep = zuMpmReplaySteps(solver, history, fplan.fromStep, fplan.fromStep + fplan.replaySteps);
          replayed = rep.replayed;
          gap = fplan.gapSteps + (fplan.replaySteps - rep.replayed);
        } else gap = fplan.gapSteps;
        stats.finalizeReplayed += replayed;
        stats.finalizeGapSteps += gap;
      }
      /* 目标步状态到位（检查点本身就在目标步，或重放补齐无缺口）＝精确收尾。 */
      if (gap === 0) stats.finalizeExact++;
    }
    /* validateState：分类前验状态（纵深防御；生产链路写入口都挡坏值，走不到拒收分支）。 */
    var vs = solver.validateState();
    /* classifyMaterial：目标步那一刻的铲刃位置（区域局部 → 世界）。 */
    var n = solver.count;
    /* SnowFX 5.1（P1-05）：读写缓冲挂 patch 复用（原来每次排水两块新 TypedArray）。 */
    var pos = patch.posBuf || (patch.posBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS * 2));
    var mass = patch.massBuf || (patch.massBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS));
    solver.readPositions(pos); solver.readMasses(mass);
    var front;
    if (history) { var pose = {}; if (history.get(target, pose) && Number.isFinite(pose.bladeX)) front = patch.x0 + pose.bladeX; }
    if (front === undefined) front = patch.lastFront !== undefined ? patch.lastFront : (patch.dir > 0 ? patch.x1 : patch.x0);
    var toBlade = 0;
    var lost = 0;
    if (!vs.ok) {
      /* 状态验不过（纵深防御）：NaN 不回铺进雪面账；已连续转交的部分按负差额从铲斗扣回，余量如实记 lost。 */
      toBlade = -patch.advanced;
      lost = Number.isFinite(vs.mass) && vs.mass > 0 ? vs.mass : 0;
    } else {
      var bins = {};
      for (var i = 0; i < n; i++) {
        var wx = pos[i * 2] + patch.x0;
        if (behindFace(patch, front, wx, pos[i * 2 + 1])) { toBlade += mass[i]; continue; }
        var key = Math.round(wx / ZU_MPM_PATCH_BIN) * ZU_MPM_PATCH_BIN;
        bins[key] = (bins[key] || 0) + mass[i];
      }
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
      /* transferMassOnce：连续载重已转交的部分只补差额——差额可以为负：材料点从车后回到车前（铲车倒车、翻过斗顶
       * 又落回斗前）时，已记进铲斗的那份在这里扣回，那份雪随后由上面的 deposit 回铺，不双计（第一轮审查：旧写法
       * 钳到 0，多出一份）。 */
      toBlade = toBlade - patch.advanced;
    }
    patch.advanced = 0;
    stats.drained++;
    stats.lastLost = lost;
    if (reason !== "plow-gone" && reason !== "out-of-zone" && reason !== "timeout") stats.cancelled++;
    autoMod.notePatchEnd({ patchId: patch.id, mode: patch.mode,
      outcome: reason === "diverged" ? "diverged" : (reason === "plow-gone" || reason === "out-of-zone" || reason === "timeout") ? "drained" : "cancelled" });
    /* releaseResources：runner 出册并释放（读写缓冲随 patch 丢弃，下次激活重建）。 */
    if (patch.runner) { handOver(patch); patch.runner.dispose(); }
    patch = null;
    return { toBlade: toBlade, lost: lost, replayedSteps: replayed, gapSteps: gap };
  }

  function forceDrain() { return drain("plow-gone"); }

  /* 场景整体重置（resetScene）用：雪面账本即将清零，patch 内质量随场景丢弃、不走 deposit。
   * SnowFX 5.2 R2（P1-02）：同步立即收尾——DRAINING 等待中也直接丢弃，绝不等回读。 */
  function discard() {
    if (patch) {
      autoMod.notePatchEnd({ patchId: patch.id, mode: patch.mode, outcome: "cancelled" });
      if (patch.runner) { handOver(patch); patch.runner.dispose(); }
      if (finalizer.state() === "waiting") finalizer.finish();   /* 同 drain：等待态不留给下一个补丁 */
    }
    patch = null;
  }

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
      /* SnowFX 5.2 R2（P1-02）：换管理器必须同步立即收尾——DRAINING 等的回读随旧 runner 消失，不再等。 */
      if (patch && patch.finalizing) drain(patch.drainReason || "plow-gone");
      return true;
    },
    gpuDiagnostics: function () {
      var rs = patch && patch.runner ? patch.runner.stats() : null, res = patch ? patch.renderRes : null;
      return {
        /* mode＝本 patch 生效的计算模式；solverMode＝本帧渲染实际用的来源。 */
        mode: patch ? patch.mode : gpuMode, requestedMode: gpuMode,
        gpuPrimary: !!(patch && patch.gpuPrimary), checkpointAgeSteps: patch && patch.gpuPrimary ? patch.stepSeq - patch.checkpointStep : null,
        gpuCheckpointImports: stats.checkpoints, gpuCheckpointRejects: stats.checkpointRejects, gpuTakeovers: stats.takeovers,
        modeActivations: Object.assign({}, stats.modes), cpuSolverTimeP95Now: ringP95(cpuRing),
        solverMode: !patch || !patch.runner ? "cpu" : res ? "gpu" : "cpu-mirror",
        activePatchCount: patch ? 1 : 0, activePointCount: patch ? patch.points : 0,
        gpuPhysicsStepCount: stats.gpuSteps, gpuPatchActivations: stats.gpuActivations, gpuFallbackCount: stats.gpuFallbacks,
        gpuRenderedFrames: stats.gpuFrames, cpuRenderedFrames: stats.cpuFrames,
        gpuResultAgeSteps: res ? patch.stepSeq - res.physicsStepId : null,
        gpuResultAgeMs: res ? Math.max(0, now() - res.completedAt) : null,
        gpuVisiblePointCount: agg.visiblePoints + (rs ? (rs.contributingPoints !== undefined ? rs.contributingPoints : rs.visiblePoints) : 0),
        gpuUniqueRenderedGenCount: agg.uniqueRendered + (rs ? (rs.uniqueGeometryGenerations !== undefined ? rs.uniqueGeometryGenerations : rs.uniqueRendered) : 0),
        gpuReadbackRequestedCount: agg.requested + (rs ? rs.readbackRequested : 0), gpuReadbackCompletedCount: agg.completed + (rs ? rs.readbacks : 0),
        gpuReadbackSkippedCount: agg.skipped + (rs ? rs.readbackSkipped : 0),
        gpuReadbackRejectedCount: agg.rejected + (rs ? rs.readbackRejected + rs.timeouts : 0),
        /* SnowFX 5.2 R2（P1-01／P1-02）：几何提交与有效贡献帧计数（19 提供后读到才加，读不到为 0）；
         * 收尾质量计数——exact＝达到目标步精确状态的收尾、replayed／gapSteps＝收尾时重放／缺失的步累计。 */
        gpuGeometrySubmissions: agg.geometrySubmissions + (rs && rs.geometrySubmissions !== undefined ? rs.geometrySubmissions : 0),
        gpuContributingPointFrames: agg.contributingPointFrames + (rs && rs.contributingPointFrames !== undefined ? rs.contributingPointFrames : 0),
        /* SnowFX 5.2 R2（P1-01）：渲染回报的受理／拒收次数（空几何、无贡献点、代际对不上、图层没被渲染的帧不回报）。 */
        gpuRenderAccepted: stats.renderAccepted, gpuRenderRejected: stats.renderRejected,
        finalizeExact: stats.finalizeExact, finalizeReplayed: stats.finalizeReplayed, finalizeGapSteps: stats.finalizeGapSteps,
        finalizeWaits: stats.finalizeWaits, finalizeTimeouts: stats.finalizeTimeouts,
        replayTakeovers: stats.replayTakeovers, checkpointImportsFreshAtDrain: stats.checkpointImportsFreshAtDrain,
        auto: autoMod.status(), autoProbes: autoMod.status().probes,
        /* runner 出册后它自己的原因随之清空，退回管理器级汇总里最近一次原因。 */
        gpuFallbackReason: rs ? rs.fallbackReason : (opts.gpu && typeof opts.gpu.stats === "function" ? opts.gpu.stats().gpuFallbackReason : null),
        gpuReadbackLatencyP95: rs ? rs.readbackLatencyP95 : 0,
        gpuSubmissionTimeP95: rs ? rs.submissionTimeP95 : 0, cpuSolverTimeP95: ringP95(cpuRing),
        patchSubsteps: patch ? patch.solver.stats().lastSubsteps : 0
      };
    },
    stats: function () { return Object.assign({}, stats); },
    /* 调试／测试钩子：fresh 是 GPU 结果新鲜度的纯判定（真值表由回归测试逐项钉住）；history 是物理输入历史
     * （SnowFX 5.2 R2 · P1-03，未装 22 分片时为 null）。 */
    _test: { drain: drain, fresh: fresh, patch: function () { return patch; }, history: function () { return history; } }
  };
}
