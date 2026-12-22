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
var ZU_MPM_PATCH_MAX_AGE = 2.2;                   /* 单 patch 寿命上界（s） */
var ZU_MPM_PATCH_BIN = 8;                         /* 回写聚合列宽 px */

function zuMpmCreatePatchManager(opts) {
  if (!opts || typeof opts.extract !== "function" || typeof opts.deposit !== "function" ||
      typeof opts.thicknessAt !== "function" || typeof opts.floorAt !== "function") throw new TypeError("invalid patch manager hooks");
  /* hooks 首参都是 region——排水时铲车对象可能已经离场（plow=null），回写必须按 patch 自记的
   * 承载面分发，不能借道 plow 引用。regionBounds 可选：排水回铺钳到承载面边界用。 */
  var extract = opts.extract, deposit = opts.deposit, thicknessAt = opts.thicknessAt, floorAt = opts.floorAt,
    regionBounds = typeof opts.regionBounds === "function" ? opts.regionBounds : null;
  var patch = null, seq = 0;
  var stats = { activated: 0, drained: 0, cancelled: 0, massConserved: 0, gpuActivations: 0 };

  /* SnowFX 5.1（goal 13）：材料参数 → GPU Params（17 的 ZU_MPM_MATERIALS 经 zuMpmLame 折算）。 */
  function gpuMaterialCfg(matId) {
    var m = ZU_MPM_MATERIALS[matId === 1 ? "packed" : "powder"], lame = zuMpmLame(m.E0, m.nu);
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
    for (var cx = x0 + 3; cx < x0 + ZU_MPM_PATCH_W - 3 && pts.length < ZU_MPM_PATCH_MAX_POINTS; cx += 5) {
      var th = thicknessAt(region, cx);
      if (!Number.isFinite(th) || th <= 0.5) continue;
      th = Math.min(th, ZU_MPM_PATCH_H - 6);
      var layers = Math.max(1, Math.min(8, Math.round(th / 3)));
      for (var ly = 0; ly < layers && pts.length < ZU_MPM_PATCH_MAX_POINTS; ly++) {
        pts.push({ x: cx - x0, y: ZU_MPM_PATCH_H - (ly + 0.5) * (th / layers) });
      }
    }
    if (pts.length < 8) return false;
    var mass = extract(region, x0, x0 + ZU_MPM_PATCH_W, 1, undefined, false);
    if (!Number.isFinite(mass) || mass <= 1) {
      /* 审查 M7：已提取的 (0,1] 质量原路回铺——active 不留无主窗口。 */
      if (Number.isFinite(mass) && mass > 0) deposit(region, x0 + ZU_MPM_PATCH_W * 0.5, mass, false);
      return false;
    }
    var floorY = floorAt(region, front + dir * ZU_MPM_PATCH_W * 0.5);
    /* SnowFX 5.1（goal 13，P0-08）：GPU 生产接入——runner 只在 probe+selfTest 通过（"ready"）时创建。
     * CPU 求解器保持质量权威（drain 的质量路由恒走 CPU 位置）；runner 镜像同一初始状态，每物理步
     * 同步步进＋异步回读，最新回读（代际新鲜）替换渲染视图的材料点位置。任何失败静默回退 CPU。 */
    var runner = null;
    if (opts.gpu && typeof opts.gpu.createRunner === "function" && opts.gpu.state === "ready") {
      runner = opts.gpu.createRunner(Object.assign({ pointCount: pts.length, groundY: ZU_MPM_PATCH_H, groundFriction: 0.35 }, gpuMaterialCfg(matId)));
      if (runner) {
        var packed = new Float32Array(pts.length * 16);
        for (var pk = 0; pk < pts.length; pk++) {
          var o16 = pk * 16;
          packed[o16] = pts[pk].x; packed[o16 + 1] = pts[pk].y;
          packed[o16 + 4] = 1; packed[o16 + 7] = 1;   /* F = I */
          packed[o16 + 12] = 1; packed[o16 + 13] = perMass;   /* Jp=1 mass=perMass */
        }
        if (!runner.upload(packed)) { runner.dispose(); runner = null; }
        else stats.gpuActivations++;
      }
    }
    var solver = zuMpmCreateSolver({ gridW: ZU_MPM_PATCH_GRID_W, gridH: ZU_MPM_PATCH_GRID_H, dx: ZU_MPM_PATCH_DX,
      capacity: ZU_MPM_PATCH_MAX_POINTS, gravity: 980, groundY: ZU_MPM_PATCH_H });
    var perMass = mass / pts.length;
    var matId = plow.vm === "heavy" ? 1 : 0;
    for (var i = 0; i < pts.length; i++) {
      solver.setParticle(i, pts[i].x, pts[i].y, 0, 0, perMass, matId, 1);
    }
    patch = { id: ++seq, gen: 0, region: region, plowStyle: plow.style, x0: x0, x1: x0 + ZU_MPM_PATCH_W,
      dir: dir, floorY: floorY, solver: solver, age: 0, mass: mass, points: pts.length, state: "ACTIVE",
      runner: runner, stepSeq: 0 };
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
    /* 铲斗线在区域局部坐标：solver 域 x = 世界 x − x0、地面 = 域底（建时已设 groundY=H）。 */
    var bxLocal = plow.front - patch.x0;
    patch.solver.setBlade(bxLocal, ZU_MPM_PATCH_H - 26 * plow.scale, plow.vx || 0);
    patch.solver.step(dt, 4);
    /* SnowFX 5.1（goal 13.4）：GPU 镜像步进——同一状态、同一子步数；回读异步在途 ≤1，代际随 stepSeq 递增。 */
    if (patch.runner) {
      patch.runner.setBlade(bxLocal, ZU_MPM_PATCH_H - 26 * plow.scale, plow.vx || 0);
      if (patch.runner.step(dt, 4)) { patch.stepSeq++; patch.runner.requestReadback(); }
      else { patch.runner.dispose(); patch.runner = null; }   /* 设备丢失等：静默回退 CPU */
    }
    if (!Number.isFinite(patch.solver.totalMass()) || patch.solver.stats().resets > 40) {
      var div = drain("diverged");
      return { drained: true, toBlade: div.toBlade, lost: div.lost };
    }
    /* 视图对象复用（审查 P2-8：活动期间 60/s 小分配 → 单对象字段更新）。
     * SnowFX 5.1：视图补 masses（密度加权渲染）；修一个审查漏网的真缺陷——readPositions 的返回值
     * 是 count（数字）不是数组，原写法把视图 positions 存成了 count，borrowed 视图从未带过坐标。 */
    var view = patch.viewObj || (patch.viewObj = { id: 0, x0: 0, x1: 0, floorY: 0, dir: 1, count: 0, mass: 0, positions: null, masses: null, gpuGen: -1 });
    view.id = patch.id; view.x0 = patch.x0; view.x1 = patch.x1; view.floorY = patch.floorY; view.dir = patch.dir;
    view.count = patch.solver.count; view.mass = patch.solver.totalMass();
    var viewMass = patch.massBuf || (patch.massBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS));
    patch.solver.readMasses(viewMass);
    view.masses = viewMass;
    /* 渲染位置：GPU 最新回读（代际新鲜 ≤2 步）优先——GPU 结果真实进入可见画面（消费计数）；
     * 回读迟到或 GPU 不在时用 CPU 位置，语义不变。 */
    var gpuRead = null;
    if (patch.runner) {
      var gPeek = patch.runner.peek();
      if (gPeek && patch.stepSeq - gPeek.gen <= 2 && gPeek.pointCount === view.count) gpuRead = patch.runner.takeForRender();
    }
    if (gpuRead) {
      view.positions = gpuRead.positions;
      view.gpuGen = gpuRead.gen;
    } else {
      var viewPos = patch.posBuf || (patch.posBuf = new Float64Array(ZU_MPM_PATCH_MAX_POINTS * 2));
      patch.solver.readPositions(viewPos);
      view.positions = viewPos;
      view.gpuGen = -1;
    }
    return view;
  }

  /* 排水：材料点按 ZU_MPM_PATCH_BIN 聚合——车头前方的回写高度场（active→pile/capLoss），
   * 车后（已被铲斗越过）的质量转交铲斗 bladeLoad（active→active，随铲车卸载结算）。
   * 统一返回 { toBlade, lost }：toBlade 转交铲斗的质量、lost 回铺被拒收（越界）的质量，
   * 由 simulation 记 retired——消费端（step/forceDrain/10 的四处）都按此形状解构。 */
  function drain(reason) {
    if (!patch) return { toBlade: 0, lost: 0 };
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
      var behind = patch.dir > 0 ? wx < front : wx > front;
      if (behind) { toBlade += mass[i]; continue; }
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
    stats.drained++;
    stats.lastLost = lost;
    if (reason !== "plow-gone" && reason !== "out-of-zone" && reason !== "timeout") stats.cancelled++;
    if (patch.runner) patch.runner.dispose();
    patch = null;
    return { toBlade: toBlade, lost: lost };
  }

  function forceDrain() { return drain("plow-gone"); }

  /* 场景整体重置（resetScene）用：雪面账本即将清零，patch 内质量随场景丢弃、不走 deposit。 */
  function discard() { if (patch && patch.runner) patch.runner.dispose(); patch = null; }

  return {
    maybeActivate: maybeActivate,
    step: step,
    forceDrain: forceDrain,
    discard: discard,
    get active() { return patch ? { id: patch.id, region: patch.region, mass: patch.mass, points: patch.points, x0: patch.x0, x1: patch.x1 } : null; },
    get totalMass() { return patch ? patch.solver.totalMass() : 0; },
    get gpuStats() { return patch && patch.runner ? patch.runner.stats() : null; },
    stats: function () { return Object.assign({}, stats); },
    _test: { drain: drain }
  };
}
