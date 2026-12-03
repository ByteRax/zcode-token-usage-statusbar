  // ---------- Pet 3.0 统一物理纯函数层（specs/smart-pet-physics.md） ----------
  // 算法概念（半隐式弹簧、释放速度基准/峰值/加速度软钳、弹弓拉距力度、互撞冲量与半程分离、
  // 挤压恢复曲线）参考 dsh-pet src/shared/physics/{spring,release,collide,squash}.ts
  // （MIT, Copyright (c) 2026 PC2005-cloud, pin bea9f734），按小舞台重新校准并独立编写实现。
  // 边界：顶层零副作用，只声明常量与函数；单位一律 px / px/s / 秒 / 毫秒时间戳，
  // 运行时的 px/tick 旧飞行单位在 05-pixel-mascot 接线层换算（1 px/tick = 1000/16.6 px/s）。
  var ZU_PET_PHYS_PRESETS = {
    steady: { k: 140, c: 34, restitution: 0.55, power: 0.85, squash: 0.35 },
    bouncy: { k: 200, c: 26, restitution: 0.68, power: 1.0, squash: 0.45 },
    playful: { k: 300, c: 20, restitution: 0.80, power: 1.2, squash: 0.55 }
  };
  var ZU_PET_PHYS_TRAIL_MS = 200;          // 轨迹保留窗
  var ZU_PET_PHYS_RELEASE_MS = 150;        // 释放估计窗
  var ZU_PET_PHYS_RELEASE_STALE_MS = 150;  // 最后样本距释放超过即视为放下
  var ZU_PET_PHYS_MIN_SPAN_MS = 20;        // 窗口最小跨度
  var ZU_PET_PHYS_SEG_MIN_MS = 8;          // 分段速度最小 dt（合并过密采样）
  var ZU_PET_PHYS_DEAD_ZONE = 350;         // px/s，低于不抛
  var ZU_PET_PHYS_MAX_SPEED = 1600;        // px/s 软上限 cap*(1-e^(-s/cap))
  var ZU_PET_PHYS_PEAK_WEIGHT = 0.5;       // 初速=端点均*(1-w)+窗口峰值*w
  var ZU_PET_PHYS_ACCEL_REF = 8000;        // px/s² 参考加速度
  var ZU_PET_PHYS_ACCEL_GAIN = 0.6;        // 加速度增益上限
  var ZU_PET_PHYS_SLING_WIN_MS = 280;      // 双按候选窗（裁决：不按 dsh 200ms）
  var ZU_PET_PHYS_SLING_DIST_PX = 12;      // 双按位置容差
  var ZU_PET_PHYS_SLING_REF_RATIO = 0.6;   // 一倍力度参考拉距 = actor 宽 × 0.6
  var ZU_PET_PHYS_SLING_ANCHOR_SPEED = 900; // px/s，power=1 的力度锚点（小舞台校准）
  var ZU_PET_PHYS_SLING_POWER_CAP = 2.2;   // 力度软限幅
  var ZU_PET_PHYS_SQUASH_MS = 220;         // Q 弹恢复时长
  var ZU_PET_PHYS_SQUASH_SOFT_SPEED = 300; // px/s 轻落下限
  var ZU_PET_PHYS_SQUASH_HARD_SPEED = 1500; // px/s 重砸上限
  var ZU_PET_PHYS_COLLIDE_ITER_MAX = 8;    // 迭代/子步上限
  var ZU_PET_PHYS_PAIR_COOL_MS = 260;      // 接触反馈 per-pair 冷却

  function zuPetPhysPreset(name) {
    return (ZU_PET_PHYS_PRESETS[name]) || ZU_PET_PHYS_PRESETS.bouncy;
  }

  function zuPetPhysSoftClampSpeed(speed, cap) {
    if (!(speed > 0)) return 0;
    return cap * (1 - Math.exp(-speed / cap));
  }

  /* 半隐式欧拉弹簧：v += (k*(t-x)-c*v)*dt（k/c 同乘 power，形态不变收敛变快），调用方随后 x += v*dt。
     就地更新该物理体并返回；dt 负值按 0、>0.05 钳 0.05；非有限入参原样返回不动。 */
  function zuPetPhysStepSpring(phys, targetX, targetY, preset, dtSec) {
    if (!phys || !preset) return phys;
    var dt = dtSec;
    if (!isFinite(dt) || dt < 0) dt = 0;
    if (dt > 0.05) dt = 0.05;
    if (!isFinite(phys.x) || !isFinite(phys.y) || !isFinite(phys.vx) || !isFinite(phys.vy) ||
        !isFinite(targetX) || !isFinite(targetY)) return phys;
    var p = preset.power && isFinite(preset.power) && preset.power > 0 ? preset.power : 1;
    var k = preset.k, c = preset.c;
    phys.vx += ((targetX - phys.x) * k - phys.vx * c) * p * dt;
    phys.vy += ((targetY - phys.y) * k - phys.vy * c) * p * dt;
    phys.x += phys.vx * dt;
    phys.y += phys.vy * dt;
    return phys;
  }

  /* 轨迹采样：非有限分量与时间倒序丢弃，裁 200ms 窗外旧样本，长度 ≤24。 */
  function zuPetPhysTrailPush(trail, sample, now) {
    if (!trail || !sample) return trail || [];
    var t = sample.t, x = sample.x, y = sample.y;
    if (isFinite(t) && isFinite(x) && isFinite(y)) {
      var last = trail[trail.length - 1];
      if (!last || t >= last.t) trail.push({ t: t, x: x, y: y });
    }
    var cutoff = now - ZU_PET_PHYS_TRAIL_MS;
    while (trail.length && trail[0].t < cutoff) trail.shift();
    while (trail.length > 24) trail.shift();
    return trail;
  }

  /* 释放速度（px/s）：最近 150ms 窗；停滞/短跨度/纯抖动→{0,0}；段<8ms 合并；端点方向 + 峰值混合 +
     加速度增益，软钳后低于死区同样视为放下。方向取端点位移（抗抖）。 */
  function zuPetPhysReleaseVelocity(trail, now) {
    if (!trail || !trail.length) return { vx: 0, vy: 0 };
    var last = trail[trail.length - 1];
    if (!last || !isFinite(last.t) || now - last.t > ZU_PET_PHYS_RELEASE_STALE_MS) return { vx: 0, vy: 0 };
    var win = [];
    for (var i = 0; i < trail.length; i++) {
      var s = trail[i];
      if (s && isFinite(s.t) && isFinite(s.x) && isFinite(s.y) && now - s.t <= ZU_PET_PHYS_RELEASE_MS) win.push(s);
    }
    if (win.length < 2) return { vx: 0, vy: 0 };
    var s0 = win[0], s1 = win[win.length - 1];
    var spanMs = s1.t - s0.t;
    if (spanMs < ZU_PET_PHYS_MIN_SPAN_MS) return { vx: 0, vy: 0 };
    var baseVx = (s1.x - s0.x) / spanMs * 1000;
    var baseVy = (s1.y - s0.y) / spanMs * 1000;
    var baseSpeed = Math.hypot(baseVx, baseVy);
    if (!(baseSpeed > 1e-6)) return { vx: 0, vy: 0 };
    // 分段速度：dt ≥ 8ms 才记一段（过密样本并入当前段基点），峰值与首末段加速度给快挥加成。
    var segs = [];
    var segBase = win[0];
    for (var j = 1; j < win.length; j++) {
      var b = win[j];
      var dt = b.t - segBase.t;
      if (dt >= ZU_PET_PHYS_SEG_MIN_MS) {
        segs.push({ t: b.t, v: Math.hypot(b.x - segBase.x, b.y - segBase.y) / dt * 1000 });
        segBase = b;
      }
    }
    var peak = baseSpeed;
    for (var q = 0; q < segs.length; q++) if (segs[q].v > peak) peak = segs[q].v;
    var accel = 0;
    if (segs.length >= 2) {
      var dtA = (segs[segs.length - 1].t - segs[0].t) / 1000;
      if (dtA > 0) accel = (segs[segs.length - 1].v - segs[0].v) / dtA;
    }
    var mixed = ((1 - ZU_PET_PHYS_PEAK_WEIGHT) * baseSpeed + ZU_PET_PHYS_PEAK_WEIGHT * peak) *
      (1 + Math.min(Math.max(accel, 0) / ZU_PET_PHYS_ACCEL_REF, 1) * ZU_PET_PHYS_ACCEL_GAIN);
    var speed = zuPetPhysSoftClampSpeed(mixed, ZU_PET_PHYS_MAX_SPEED);
    if (speed < ZU_PET_PHYS_DEAD_ZONE) return { vx: 0, vy: 0 };
    return { vx: baseVx / baseSpeed * speed, vy: baseVy / baseSpeed * speed };
  }

  /* 弹弓候选：两次按下 Δt<280ms 且距离 ≤12px（同 actor 由调用方按每 actor 字段保证）。 */
  function zuPetPhysSlingCandidate(prevDown, down) {
    if (!prevDown || !down) return false;
    if (!isFinite(prevDown.t) || !isFinite(down.t) || down.t < prevDown.t) return false;
    if (down.t - prevDown.t >= ZU_PET_PHYS_SLING_WIN_MS) return false;
    if (!isFinite(prevDown.x) || !isFinite(prevDown.y) || !isFinite(down.x) || !isFinite(down.y)) return false;
    return Math.hypot(down.x - prevDown.x, down.y - prevDown.y) <= ZU_PET_PHYS_SLING_DIST_PX;
  }

  /* 弹弓力度：拉距/(0.6×actorW) 软限幅，速度=锚速×力度软值×preset.power 再软钳；反向发射；零拉距全零。 */
  function zuPetPhysSlingPower(anchor, pointer, actorW, preset) {
    var w = actorW && isFinite(actorW) && actorW > 0 ? actorW : 72;
    var pw = 1;
    if (preset && preset.power && isFinite(preset.power) && preset.power > 0) pw = preset.power;
    if (!anchor || !pointer || !isFinite(anchor.x) || !isFinite(anchor.y) ||
        !isFinite(pointer.x) || !isFinite(pointer.y)) return { power: 0, speed: 0, vx: 0, vy: 0, dist: 0 };
    var pullX = pointer.x - anchor.x, pullY = pointer.y - anchor.y;
    var dist = Math.hypot(pullX, pullY);
    if (dist < 1e-3) return { power: 0, speed: 0, vx: 0, vy: 0, dist: dist };
    var power = dist / (w * ZU_PET_PHYS_SLING_REF_RATIO);
    var powerSoft = zuPetPhysSoftClampSpeed(power, ZU_PET_PHYS_SLING_POWER_CAP);
    var speed = zuPetPhysSoftClampSpeed(ZU_PET_PHYS_SLING_ANCHOR_SPEED * powerSoft * pw, ZU_PET_PHYS_MAX_SPEED);
    return {
      power: powerSoft,
      speed: speed,
      vx: -pullX / dist * speed,
      vy: -pullY / dist * speed,
      dist: dist
    };
  }

  /* 互撞：AABB 严格重叠；冲量按动量守恒（质量∝w*h、恢复系数、vrel≤0 跳过防增能），
     分离按重叠更浅轴半程推（零距离取确定轴 X、按 id 定符号）；movable:false 是静止障碍；
     exempt(a,b) 豁免（叠塔 pair）；迭代≤8、bodies>16 原样返回；逐对跳过非有限值。
     不改入参；impacts 经 opts.pairs 冷却门控（物理照解，只门控上报）。 */
  function zuPetPhysCollide(bodies, opts) {
    var list = bodies && bodies.length ? bodies : [];
    var out = [];
    for (var r = 0; r < list.length; r++) {
      var src = list[r];
      out.push(src ? {
        id: src.id, x: src.x, y: src.y, w: src.w, h: src.h,
        vx: src.movable === false ? 0 : src.vx,   // 静止障碍输出速度恒零（不受冲量，specs §2）
        vy: src.movable === false ? 0 : src.vy,
        movable: src.movable !== false, mass: src.mass
      } : src);
    }
    var result = { bodies: out, impacts: [] };
    if (out.length < 2 || out.length > 16) return result;
    var e = 0.68;
    var iterations = 8;
    var cool = 260;
    var exempt = null;
    var pairCool = null;
    var nowMs = 0;
    if (opts) {
      if (opts.restitution && isFinite(opts.restitution)) e = Math.min(0.9, Math.max(0.55, opts.restitution));
      if (opts.iterations && isFinite(opts.iterations)) iterations = Math.min(ZU_PET_PHYS_COLLIDE_ITER_MAX, Math.max(1, Math.floor(opts.iterations)));
      if (typeof opts.exempt === "function") exempt = opts.exempt;
      if (opts.pairs && typeof opts.pairs === "object") pairCool = opts.pairs;
      if (isFinite(opts.now)) nowMs = opts.now;
      if (isFinite(opts.cooldownMs)) cool = Math.max(0, opts.cooldownMs);
    }
    var impacts = [];
    for (var it = 0; it < iterations; it++) {
      var moved = false;
      for (var i = 0; i < out.length; i++) {
        var a = out[i];
        if (!a || !isFinite(a.x) || !isFinite(a.y)) continue;
        for (var j = i + 1; j < out.length; j++) {
          var b = out[j];
          if (!b || !isFinite(b.x) || !isFinite(b.y)) continue;
          if (exempt && exempt(a, b)) continue;
          var ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          var oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          if (!(ox > 0) || !(oy > 0)) continue;   // 严格不等：贴边不算
          // 分离轴：重叠更浅者（完全重合时 ox===oy → 恒取确定轴 X），符号按中心、重合按 id 定
          var alongX = ox <= oy;
          var sign;
          if (alongX) sign = a.x + a.w / 2 !== b.x + b.w / 2 ? (a.x + a.w / 2 > b.x + b.w / 2 ? 1 : -1) : (String(a.id) <= String(b.id) ? 1 : -1);
          else sign = a.y + a.h / 2 !== b.y + b.h / 2 ? (a.y + a.h / 2 > b.y + b.h / 2 ? 1 : -1) : (String(a.id) <= String(b.id) ? 1 : -1);
          if (a.movable) { a.x += (alongX ? ox : 0) * sign / 2; a.y += (alongX ? 0 : oy) * sign / 2; moved = true; }
          if (b.movable) { b.x -= (alongX ? ox : 0) * sign / 2; b.y -= (alongX ? 0 : oy) * sign / 2; moved = true; }
          // 冲量：只对接近的法向相对速度解（分离中不再弹）；n 是 a→b 的单位法向
          var ma = a.movable ? (a.mass && isFinite(a.mass) && a.mass > 0 ? a.mass : a.w * a.h) : 1e9;
          var mb = b.movable ? (b.mass && isFinite(b.mass) && b.mass > 0 ? b.mass : b.w * b.h) : 1e9;
          var nx = alongX ? -sign : 0;
          var ny = alongX ? 0 : -sign;
          var vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
          if (vrel > 0 && isFinite(vrel)) {
            var v1n = a.vx * nx + a.vy * ny, v2n = b.vx * nx + b.vy * ny;
            var m1 = ma, m2 = mb;
            var v1n2 = ((m1 - e * m2) * v1n + (1 + e) * m2 * v2n) / (m1 + m2);
            var v2n2 = ((m2 - e * m1) * v2n + (1 + e) * m1 * v1n) / (m1 + m2);
            if (a.movable) {
              a.vx += (v1n2 - v1n) * nx;
              a.vy += (v1n2 - v1n) * ny;
            }
            if (b.movable) {
              b.vx += (v2n2 - v2n) * nx;
              b.vy += (v2n2 - v2n) * ny;
            }
            moved = true;
            var key = String(a.id) < String(b.id) ? String(a.id) + "|" + String(b.id) : String(b.id) + "|" + String(a.id);
            if (!pairCool || !(pairCool[key] >= 0) || nowMs - pairCool[key] >= cool) {
              impacts.push({ a: a.id, b: b.id, speed: vrel, key: key });
              if (pairCool) pairCool[key] = nowMs;
            }
          }
        }
      }
      if (!moved) break;
    }
    result.impacts = impacts;
    return result;
  }

  /* 冲击速度 → 挤压幅度（0=轻落不压）与 220ms 恢复时长。 */
  function zuPetPhysSquashFor(speed, preset) {
    var sq = preset && preset.squash && isFinite(preset.squash) ? Math.max(0, Math.min(0.9, preset.squash)) : 0.45;
    var v = Math.abs(speed);
    if (!isFinite(v) || v <= ZU_PET_PHYS_SQUASH_SOFT_SPEED) return { amount: 0, durationMs: ZU_PET_PHYS_SQUASH_MS };
    var t = (v - ZU_PET_PHYS_SQUASH_SOFT_SPEED) / (ZU_PET_PHYS_SQUASH_HARD_SPEED - ZU_PET_PHYS_SQUASH_SOFT_SPEED);
    t = Math.max(0, Math.min(1, t));
    return { amount: sq * (0.35 + 0.65 * t), durationMs: ZU_PET_PHYS_SQUASH_MS };
  }

  /* 挤压恢复曲线：u∈[0,1]，下压段 ease-in 到 sy=1-amount，回弹 ease-out-back 过冲 ≤1.08；
     sx=1/sy（钳 [0.5,1.35]）面积近似保持。 */
  function zuPetPhysSquashScale(amount, u) {
    var amt = isFinite(amount) ? Math.max(0, Math.min(0.9, amount)) : 0;
    var t = isFinite(u) ? Math.max(0, Math.min(1, u)) : 1;
    var sy;
    if (amt <= 0 || t >= 1) sy = 1;
    else if (t < 0.4) {
      var p = t / 0.4;
      sy = 1 - amt * p * p;
    } else {
      var q = (t - 0.4) / 0.6;
      var c1 = 1.70158, c3 = c1 + 1;
      var f = 1 + c3 * Math.pow(q - 1, 3) + c1 * Math.pow(q - 1, 2);
      sy = 1 - amt + amt * Math.max(0, Math.min(1.2, f));
      sy = Math.max(0.5, Math.min(1.08, sy));
    }
    var sx = 1 / Math.max(0.45, sy);   // 体积保持（面积近似恒等，钳位只作非有限/极端安全网）
    sx = Math.max(0.5, Math.min(2.3, sx));
    return { sx: sx, sy: sy };
  }

  /* 区域钳制：位置钳进 region（空间小于身体钳到 x0/y0），撞边按 bounce 反弹法向速度（缺省贴住）。
     不改入参，返回新 phys；hit 列出撞到的边。 */
  function zuPetPhysClampRegion(phys, region) {
    var b = {
      x: phys && isFinite(phys.x) ? phys.x : 0,
      y: phys && isFinite(phys.y) ? phys.y : 0,
      w: phys && isFinite(phys.w) && phys.w > 0 ? phys.w : 0,
      h: phys && isFinite(phys.h) && phys.h > 0 ? phys.h : 0,
      vx: phys && isFinite(phys.vx) ? phys.vx : 0,
      vy: phys && isFinite(phys.vy) ? phys.vy : 0,
      bounce: phys && isFinite(phys.bounce) ? phys.bounce : 0
    };
    var hit = [];
    var x0 = region && isFinite(region.x0) ? region.x0 : -Infinity;
    var y0 = region && isFinite(region.y0) ? region.y0 : -Infinity;
    var x1 = region && isFinite(region.x1) ? region.x1 : Infinity;
    var y1 = region && isFinite(region.y1) ? region.y1 : Infinity;
    if (x1 < x0 + b.w) x1 = x0 + b.w;
    if (y1 < y0 + b.h) y1 = y0 + b.h;
    if (b.x < x0) { b.x = x0; if (b.vx < 0) b.vx = -b.vx * b.bounce; hit.push("left"); }
    else if (b.x > x1 - b.w) { b.x = x1 - b.w; if (b.vx > 0) b.vx = -b.vx * b.bounce; hit.push("right"); }
    if (b.y < y0) { b.y = y0; if (b.vy < 0) b.vy = -b.vy * b.bounce; hit.push("top"); }
    else if (b.y > y1 - b.h) { b.y = y1 - b.h; if (b.vy > 0) b.vy = -b.vy * b.bounce; hit.push("bottom"); }
    b.hit = hit;
    return b;
  }
