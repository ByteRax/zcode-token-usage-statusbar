/* FrostRink Penguin Express Delivery mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: delivery 28s/30fps):
 *   - story: 仓库取代码包 -> 避开冰洞 -> 滑倒捡起(错过) -> 交付盖章 (5 beats per cycle)
 *   - proof: 包裹单一所有者（depot -> courier -> ground -> depot -> courier -> delivered，
 *     同一刻全场仅一个包裹）；错过重试（包裹脱手必然先滑过客户门槛判 miss，
 *     courier 回仓库重取 attempt=2 后才允许 deliver 盖章）
 *   - buddyTransfer hooks（IF-v1.1 §B.2，与 penguins 同签名）：transferPoint 返回仓库门口
 *     落点（courier 离台的 travel/slip/deliver 段），pickup/retry/settle 段无落点
 *   - preview action: requestAction("express") 加急配送（视觉提示，不出声）
 *   - ice holes via sceneOut.holes; particles/tracks life-capped; render 纯读 */
function zuFrostRinkCreateDeliveryScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 18, SCENE_TAG = "delivery";
  function frHash3(a, b, c) {
    var h = 2166136261 >>> 0;
    h = Math.imul(h ^ (a | 0), 16777619) >>> 0;
    h = Math.imul(h ^ (b | 0), 16777619) >>> 0;
    h = Math.imul(h ^ (c | 0), 16777619) >>> 0;
    return (h ^ (h >>> 13)) >>> 0;
  }
  function frRng(s) {
    var b = s >>> 0;
    return function () {
      b = (b + 0x6D2B79F5) >>> 0;
      var c = Math.imul(b ^ (b >>> 15), 1 | b);
      c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
      return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
    };
  }
  var onEvent = opts && typeof opts.onEvent === "function" ? opts.onEvent : function () { };
  var sessionSeed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261230;
  var round = opts && Number.isFinite(opts.round) ? (opts.round >>> 0) : 0;
  var seed = frHash3(sessionSeed, SCENE_ID, round);
  var rng = frRng(seed);
  var w = 640, h = 104, t = 0, phase = "pickup", phaseT = 0;
  var disposed = false, eventSeq = 0;
  /* 包裹单一所有者：pkgOwner ∈ depot|courier|ground|delivered；attempt 从 1 计 */
  var pkgOwner = "depot", attempt = 0, misses = 0, slipped = false;
  var courier = { x: 0, y: 0, yaw: -Math.PI * 0.5, slipT: 0, waddle: 0 };
  var keeper = { x: 0, y: 0, yaw: Math.PI * 0.5, wave: 0 };
  var helper = { x: 0, y: 0, yaw: Math.PI * 0.5, wave: 0 };
  var pkg = { x: 0, y: 0, vx: 0, spin: 0, angle: 0, z: 0 };
  var particles = [], tracks = [], popups = [];
  var doorX = 80, doorY = 64, custX = 560, custY = 58, holeA = { x: 260, y: 74 }, holeB = { x: 420, y: 55 };
  var expressK = 0; /* 加急配送剩余时长 */
  var dodgeA = false, dodgeB = false;
  /* 预览动作（IF-v2 §J）：去抖 + 排到下一个有效时点（travel/deliver 段）+ 可取消 */
  var ACTION_NAME = "express", ACTION_CD = 2.5, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t, owner: pkgOwner };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 造型（原创小模型）—— */
  var BODY_D = { id: "deli_body", aK: 1.25, Dd: { K: "#232a36", W: "#eef2f5", O: "#e89236", S: "#2e5c62", E: "#10141c" }, Le: [mu("..OO.OO.", "..OO.OO."), mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."), mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."), mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."), mu(".SSSSSS.", "SSSSSSSS", "SSSSSSSS", ".SSSSSS."), mu(".KKKKKK.", "KWWWWWWK", "KEWWWEWK", "KWWOOWWK", ".KKKKKK."), mu("..KKKK..", ".KKKKKK.", ".KKKKKK.", "..KKKK..")], ef: { x: 4, y: 2.5, z: 0 } };
  var BODY_K = V.cloneModel(BODY_D, "deli_body_keeper", "Keeper", { S: "#bf4a3e" });
  var BODY_H = V.cloneModel(BODY_D, "deli_body_helper", "Helper", { S: "#cc9d45" });
  var CAP = { id: "deli_cap", aK: 1.25, Dd: { C: "#d2703b", B: "#8e6b2f" }, Le: [mu(".CCCCCC.", "CCCCCCCC", "CCCCCCCC", ".BBBBBB.")], ef: { x: 4, y: 1.5, z: 0 } };
  var BAG = { id: "deli_bag", aK: 1.25, Dd: { B: "#8e6b2f", S: "#f0b05a" }, Le: [mu(".BBBB.", "BSSSSB", "BSSSSB", "BSSSSB", ".BBBB.")], ef: { x: 2.5, y: 2.5, z: 0 } };
  var CRATE = { id: "deli_crate", aK: 1.0, Dd: { W: U.fR, D: U.Wj, G: "#8ec8f0" }, Le: [mu(".DDDDDD.", "DWWWWWWD", "DWGGWWWD", "DWWWWWWD", "DWGGWWWD", "DWWWWWWD", ".DDDDDD.")], ef: { x: 4, y: 3.5, z: 0 } };
  var HUT = { id: "deli_hut", aK: 1.0, Dd: { R: "#bf4a3e", W: U.Xe, D: U.Wj, G: "#f0b05a" }, Le: [mu("....RRRRRR....", "..RRRRRRRRRR..", "RRRRRRRRRRRRRR", ".WWWWWWWWWWWW.", ".WWDWWWGWWWDW.", ".WWDWWWGWWWDW.", ".WWWWWWWWWWWW.")], ef: { x: 7, y: 3.5, z: 0 } };
  var SIGN = V.cloneModel(HUT, "deli_sign", "Customer hut", { R: "#2e5c62", G: "#8ec8f0" });

  function project() {
    var midY = Math.round(h * 0.6), minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    doorX = Math.round(w * 0.12); custX = Math.round(w * 0.87);
    doorY = clamp(midY, minY, maxY); custY = clamp(midY - 6, minY, maxY);
    holeA.x = Math.round(w * 0.38); holeB.x = Math.round(w * 0.62);
    holeA.y = clamp(midY + 10, minY, maxY); holeB.y = clamp(midY - 9, minY, maxY);
    courier.y = clamp(courier.y || midY, minY, maxY);
    keeper.x = doorX + 16; keeper.y = doorY - 2;
    helper.x = doorX + 30; helper.y = clamp(doorY + 12, minY, maxY);
    pkg.y = clamp(pkg.y || midY, minY, maxY);
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    project();
    if (courier.x === 0) { courier.x = doorX; courier.y = doorY; pkg.x = doorX; pkg.y = doorY; }
    else { courier.x = clamp(courier.x, 8, w - 8); pkg.x = clamp(pkg.x, 8, w - 8); }
  }
  function resize(nextW, nextH) { /* 只重投影，不重置计时／所有者／attempt */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }

  function puff(x, y, n, col) {
    for (var i = 0; i < n; i++) {
      if (particles.length >= 48) break;
      particles.push({ x: x, y: y, vx: (rng() - 0.5) * 36, vy: (rng() - 0.5) * 16, z: 0.8, vz: 10 + rng() * 12, life: 0.36 + rng() * 0.24, maxLife: 0.6, bt: rng() < 0.4 ? 1.8 : 1.2, color: col || "#e6f2fa" });
    }
  }

  /* —— buddyTransfer 场景侧钩子（与 penguins 同签名；落点＝仓库门口）—— */
  var standIn = null; /* 同一刻 ≤1；替身不计入 actorCount */
  function transferPoint() {
    if (disposed) return null;
    /* courier 离台（travel/slip/deliver 赶路段）才有明确接收点：仓库门口 */
    if (phase === "travel" || phase === "slip" || phase === "deliver") {
      return { x: Math.round(doorX + 6), y: Math.round(doorY), phase: phase, round: round };
    }
    return null;
  }
  function prepareStandIn(token) {
    if (disposed || typeof token !== "string" || !token) return false;
    if (standIn) return standIn.token === token;
    var pt = transferPoint();
    if (!pt) return false;
    standIn = { token: token, x: pt.x, y: pt.y, visible: false };
    return true;
  }
  function showStandIn(token) {
    if (disposed || !standIn || standIn.token !== token) return false;
    standIn.visible = true;
    return true;
  }
  function releaseStandIn(token) {
    if (disposed || !standIn) return false;
    if (token !== undefined && token !== null && standIn.token !== token) return false;
    standIn = null;
    return true;
  }

  function requestAction(name) { /* 加急配送：去抖、排到下一个有效时点、可取消、零声音 */
    if (disposed || name !== ACTION_NAME) return false;
    if (actionPending || actionCd > 0) return false;
    actionPending = true;
    return true;
  }
  function cancelAction() {
    if (disposed || !actionPending) return false;
    actionPending = false;
    return true;
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt; phaseT += dt;
    if (actionCd > 0) actionCd -= dt;
    if (expressK > 0) expressK -= dt;
    keeper.wave += dt; helper.wave += dt;
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    var runSpd = w * 0.108 * (expressK > 0 ? 1.55 : 1); /* 速度随宽度伸缩，节奏与尺寸无关 */

    if (phase === "pickup") {
      courier.x = lerp(courier.x, doorX + 2, Math.min(1, dt * 5));
      courier.y = lerp(courier.y, doorY, Math.min(1, dt * 5));
      courier.yaw = Math.PI * 0.5;
      pkg.x = courier.x; pkg.y = courier.y; pkg.z = 0;
      if (phaseT >= 2.0 && pkgOwner === "depot") {
        attempt++;
        pkgOwner = "courier";
        emitEvent("pickup", { attempt: attempt, from: "depot", to: "courier" });
      }
      if (phaseT >= 2.8) { phase = "travel"; phaseT = 0; }
    } else if (phase === "travel" || phase === "deliver") {
      var targetX = phase === "travel" ? custX - 26 : custX - 4;
      var dirx = targetX > courier.x ? 1 : -1;
      courier.x += dirx * runSpd * dt;
      courier.yaw = dirx > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      /* 避开冰洞：接近洞时沿 y 绕行（局部坐标侧偏），每洞记一次 dodge */
      var weave = Math.sin(t * 3.1) * 5;
      var nearA = Math.abs(courier.x - holeA.x) < 30, nearB = Math.abs(courier.x - holeB.x) < 30;
      var avoid = 0;
      if (nearA) { avoid = (courier.y > holeA.y ? 1 : -1) * (30 - Math.abs(courier.x - holeA.x)) * 0.5; if (!dodgeA) { dodgeA = true; emitEvent("dodge", { hole: 0 }); puff(courier.x, courier.y, 3); } }
      else if (nearB) { avoid = (courier.y > holeB.y ? 1 : -1) * (30 - Math.abs(courier.x - holeB.x)) * 0.5; if (!dodgeB) { dodgeB = true; emitEvent("dodge", { hole: 1 }); puff(courier.x, courier.y, 3); } }
      courier.y = clamp(Math.round(h * 0.6) + weave + avoid, minY, maxY);
      courier.waddle += dt * (expressK > 0 ? 13 : 9);
      if (pkgOwner === "courier") { pkg.x = courier.x + 8; pkg.y = courier.y; pkg.z = Math.max(0, Math.sin(courier.waddle * 0.8)) * 0.6; }
      tracks.push({ x0: courier.x - dirx * 4, y0: courier.y - 2, x1: courier.x, y1: courier.y - 2, opacity: 0.4, If: 0.9 });
      if (tracks.length > 48) tracks.splice(0, 2);
      /* 有效时点执行加急动作（travel/deliver 赶路段） */
      if (actionPending && phaseT > 0.3) {
        actionPending = false; actionCd = ACTION_CD; expressK = 3;
        puff(courier.x - dirx * 6, courier.y, 6, "#ffe2a6");
        emitEvent("action", { action: ACTION_NAME });
      }
      if (phase === "travel" && !slipped && attempt === 1 && (courier.x >= custX - 30 || phaseT > 12)) {
        /* 越过滑倒位置阈值（快到门口的冰面暗缝）——主动作变化拍；仅首次 attempt 滑倒 */
        slipped = true;
        phase = "slip"; phaseT = 0;
        courier.slipT = 1.1;
        if (pkgOwner === "courier") {
          pkgOwner = "ground";
          pkg.x = Math.min(courier.x + 10, custX - 12); pkg.y = courier.y; pkg.z = 0;
          /* 确定性错过：滑速 max(w*0.097,34) 远大于摔后爬速 w*0.04，且捡取窗口晚 0.75s */
          pkg.vx = Math.max(w * 0.097, 34); pkg.spin = 5;
          emitEvent("slip", { who: "courier" });
          emitEvent("drop", { attempt: attempt, from: "courier", to: "ground" });
          puff(courier.x, courier.y, 8);
        }
      } else if (phase === "travel" && courier.x >= targetX) {
        phase = "deliver"; phaseT = 0;
      } else if (phase === "deliver" && courier.x >= targetX - 1) {
        if (pkgOwner === "courier") {
          pkgOwner = "delivered";
          emitEvent("deliver", { attempt: attempt, stamp: true, misses: misses });
          popups.push({ x: custX, y: custY - 16, life: 1.2, maxLife: 1.2, color: "#8ec8f0" });
          puff(custX, custY, 8, "#b8e6ff");
          phase = "settle"; phaseT = 0;
        }
      }
    } else if (phase === "slip") {
      courier.slipT = Math.max(0, courier.slipT - dt);
      courier.x = Math.min(courier.x + w * 0.04 * dt, w - 10);
      courier.waddle += dt * 3;
      /* 包裹脱手滑行（快物体分步 ≤4px），越过客户门槛仍无主 → miss（错过重试） */
      if (pkgOwner === "ground") {
        var steps = Math.max(1, Math.ceil(Math.abs(pkg.vx) * dt / 4));
        var sdt = dt / steps;
        for (var ss = 0; ss < steps; ss++) {
          pkg.x += pkg.vx * sdt;
          pkg.vx -= pkg.vx * 1.4 * sdt;
          pkg.angle += pkg.spin * sdt;
          pkg.spin *= Math.pow(0.6, sdt);
          if (pkg.x >= custX - 6) {
            pkgOwner = "depot"; misses++;
            emitEvent("miss", { attempt: attempt, misses: misses, to: "depot" });
            puff(pkg.x, pkg.y, 6);
            pkg.x = doorX; pkg.y = doorY; pkg.vx = 0; pkg.z = 0; pkg.angle = 0;
            break;
          }
        }
      }
      if (phaseT >= 2.2) {
        phase = pkgOwner === "depot" ? "retry" : "deliver";
        phaseT = 0;
      }
    } else if (phase === "retry") {
      courier.yaw = Math.PI * 0.5;
      courier.x -= Math.max(w * 0.15, 60) * dt;
      courier.waddle += dt * 9;
      courier.y = clamp(Math.round(h * 0.6) + Math.sin(t * 2.4) * 4, minY, maxY);
      if (courier.x <= doorX + 4) { courier.x = doorX + 4; phase = "pickup"; phaseT = 0; }
    } else if (phase === "settle") {
      courier.yaw = Math.PI * 0.5;
      courier.x = lerp(courier.x, doorX, Math.min(1, dt * 2.5));
      courier.y = lerp(courier.y, doorY, Math.min(1, dt * 2.5));
      if (phaseT >= 1.6) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "pickup"; phaseT = 0;
        dodgeA = false; dodgeB = false; slipped = false;
        attempt = 0; misses = 0;
        courier.x = doorX; courier.y = doorY; courier.slipT = 0;
        pkgOwner = "depot";
        pkg.x = doorX; pkg.y = doorY; pkg.z = 0; pkg.vx = 0; pkg.angle = 0;
      }
    }

    for (var ti = tracks.length - 1; ti >= 0; ti--) { tracks[ti].opacity -= dt * 0.3; if (tracks[ti].opacity <= 0.02) tracks.splice(ti, 1); }
    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 44 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
    for (var pui = popups.length - 1; pui >= 0; pui--) { popups[pui].life -= dt; if (popups[pui].life <= 0) popups.splice(pui, 1); }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h), pal = V.SV[dark ? "dark" : "light"];
    var entities = [], pParts = [];
    entities.push({ id: "delivery:depot", pos: { x: Math.max(26, doorX - 12), y: Math.max(20, h * 0.32), z: 0 }, aK: 1.0, scale: 0.85, layer: "ground", parts: [{ id: "hut", model: HUT }] });
    entities.push({ id: "delivery:customer", pos: { x: Math.min(w - 24, custX + 10), y: Math.max(20, h * 0.32), z: 0 }, aK: 1.0, scale: 0.85, layer: "ground", parts: [{ id: "hut", model: SIGN }] });
    var wave = Math.sin(keeper.wave * 3) * 0.3;
    entities.push({ id: "delivery:keeper", pos: { x: keeper.x, y: keeper.y, z: 0 }, sd: keeper.yaw, ig: wave * 0.2, aK: 1.25, scale: 0.9, parts: [
      { id: "body", model: BODY_K, children: [{ id: "cap", model: CAP, offset: { x: 0, y: 0, z: 5.4 }, ig: wave, Bh: 0.3 }] }
    ] });
    if (w >= 520) {
      entities.push({ id: "delivery:helper", pos: { x: helper.x, y: helper.y, z: 0 }, sd: helper.yaw, ig: Math.sin(helper.wave * 2.2) * 0.12, aK: 1.25, scale: 0.8, parts: [{ id: "body", model: BODY_H }] });
    }
    var slipK = courier.slipT > 0 ? Math.sin((1.1 - courier.slipT) / 1.1 * Math.PI) : 0;
    entities.push({
      id: "delivery:courier", pos: { x: courier.x, y: courier.y, z: slipK * 1.4 },
      sd: courier.yaw, pitch: 0.05 + slipK * 1.25, ig: slipK > 0 ? Math.sin(t * 16) * 0.4 * slipK : Math.sin(courier.waddle) * 0.2,
      aK: 1.25, scale: 0.95,
      parts: [
        { id: "body", model: BODY_D, children: [
          { id: "cap", model: CAP, offset: { x: 0, y: 0, z: 5.4 }, pitch: slipK * -0.8, Bh: 0.3 },
          { id: "bag", model: BAG, offset: { x: -3.6, y: 2.2, z: 3.2 }, ig: Math.sin(courier.waddle * 2) * 0.2 }
        ] }
      ]
    });
    /* 包裹：单一实体，随所有者显隐（ground 段画在地上，courier 段画在身侧） */
    entities.push({ id: "delivery:package", pos: { x: pkg.x, y: pkg.y, z: pkg.z + (pkgOwner === "courier" ? 2.2 : 0) }, sd: pkg.angle, aK: 1.0, scale: 0.8, parts: [{ id: "crate", model: CRATE }] });
    /* 交接替身（可见才画，不可见阶段零绘制） */
    if (standIn && standIn.visible) {
      entities.push({ id: "delivery:stand-in", pos: { x: standIn.x, y: standIn.y, z: Math.max(0, Math.sin(t * 1.6)) * 0.7 }, sd: Math.PI * 0.5, aK: 1.25, scale: 0.85, parts: [{ id: "body", model: BODY_H }] });
    }
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.9, shape: "pixel", layer: "actor" });
    }
    function iceUnderlay(uCtx, isDark) {
      var dScr = V.SU({ x: doorX, y: doorY, z: 0 }), cScr = V.SU({ x: custX, y: custY, z: 0 });
      uCtx.fillStyle = isDark ? "rgba(184,230,255,0.16)" : "rgba(42,98,142,0.16)";
      uCtx.fillRect(Math.round(dScr.x) - 14, Math.round(dScr.y) + 4, 28, 2);
      uCtx.fillRect(Math.round(cScr.x) - 14, Math.round(cScr.y) + 4, 28, 2);
    }
    var holes = [
      { x: holeA.x, y: holeA.y, radius: 13, progress: 1, seed: V.BU(seed, 31), ripples: [{ progress: (t * 0.35) % 1, strength: 0.5 }] },
      { x: holeB.x, y: holeB.y, radius: 10, progress: 1, seed: V.BU(seed, 67), ripples: [{ progress: (t * 0.3 + 0.5) % 1, strength: 0.4 }] }
    ];
    V.drawFrame(ctx, { entities: entities, particles: pParts, tracks: tracks, holes: holes, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
    for (var i = 0; i < popups.length; i++) {
      var pop = popups[i];
      V.drawPixelText(ctx, "!", Math.round(pop.x), Math.round(pop.y), 1.6, pop.color, clamp(pop.life / pop.maxLife, 0, 1));
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    particles = []; tracks = []; popups = [];
    standIn = null;
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    transferPoint: transferPoint, prepareStandIn: prepareStandIn, showStandIn: showStandIn, releaseStandIn: releaseStandIn,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w >= 520 ? 5 : 4); }
  };
}
