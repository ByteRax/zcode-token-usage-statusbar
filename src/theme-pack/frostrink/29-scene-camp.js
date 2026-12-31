/* FrostRink Aurora Camp mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: camp 36s/20fps):
 *   - story: 搭帐篷 -> 生篝火 -> 热汽与极光 -> 收营 (tent/fire/aurora/pack)
 *   - proof: 风向影响烟迹（setWind 平滑进 windK，烟粒 vx 随风向，census 事件携带
 *     meanVx 可观测方向）＋粒子不累积（烟 ≤36 粒、寿命 ≤2.6s、火星 ≤24、≤1.2s，
 *     census.count ≤ cap 全程钉住）
 *   - setWind(w)（IF-v2 §I）；preview action: requestAction("stoke") 添柴（视觉不出声）
 *   - 极光画在场景自身 drawFrame 之前的背景层（纯读，逐字节可复现） */
function zuFrostRinkCreateCampScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 29, SCENE_TAG = "camp", TAU = Math.PI * 2;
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
  var w = 640, h = 104, t = 0, disposed = false, eventSeq = 0;
  var phase = "tent", phaseT = 0; /* tent(0-7) fire(7-13) aurora(13-27) pack(27-36) */
  var tentX = 190, fireX = 350, midY = 62, tentK = 0, fireK = 0, fireBoost = 0;
  var smoke = [], capSmoke = 36, smokeAcc = 0;
  var windK = 0, windTarget = 0;
  var campers = [], lanternOn = false;
  var c1 = false, c2 = false, c3 = false, cA = false;
  /* 预览动作：去抖 + 排到下一个有效时点（火燃期）+ 可取消 */
  var ACTION_NAME = "stoke", ACTION_CD = 3, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 造型 —— */
  var TENT = { id: "cp_tent", aK: 1.25, Dd: { C: "#d2703b", D: "#a8562c", I: "#f3f7fa", P: "#5d4b3f" }, Le: [
    mu(".......P.......", "......CCC......", ".....CCCCC.....", "....CCCICCC....", "...CCCIIICCC...", "..CCCIIIICCCC..", ".CCCCIIIIICCCC.", "DDDDDDDDDDDDDDD")
  ], ef: { x: 8, y: 1, z: 0 } };
  var FIRE = { id: "cp_fire", aK: 1.0, Dd: { L: "#8e6b2f", D: "#5d4b3f", S: "#8eb1cc", E: "#e8703b" }, Le: [
    mu("S......S", ".S....S.", "S.LLLL.S", ".SLEEEL.", "S.LLLL.S", ".DDDDDD.")
  ], ef: { x: 4, y: 1, z: 0 } };
  var CAMPER = { id: "cp_camper", aK: 1.25, Dd: { H: "#f0b05a", P: "#7b8ea2", B: "#2e5c62", E: "#10141c", W: "#eef2f5" }, Le: [
    mu("..HHHH..", ".PPEEPP.", ".PPPPPP.", ".BBBBBB.", ".BBBBBB.", "..B..B..")
  ], ef: { x: 4, y: 1, z: 0 } };
  var CAMPER2 = V.cloneModel(CAMPER, "cp_camper2", "Camper 2", { B: "#bf4a3e", P: "#b8ad9d" });
  var LANTERN = { id: "cp_lantern", aK: 1.0, Dd: { P: "#5d4b3f", L: "#ffe2a6" }, Le: [mu("LL", "PP", "LP", ".P.")], ef: { x: 1, y: 1, z: 0 } };
  var STICK = { id: "cp_stick", aK: 1.0, Dd: { W: "#8e6b2f", M: "#f3f7fa" }, Le: [mu("MM", "WW", "WW", "WW", "WW")], ef: { x: 1, y: 1, z: 0 } };

  function project() {
    tentX = Math.round(w * 0.3); fireX = Math.round(w * 0.55);
    midY = Math.round(h * 0.62);
    var wide = w >= 520;
    var want = wide ? 2 : 1;
    while (campers.length > want) campers.pop();
    while (campers.length < want) campers.push({ idx: campers.length, ph: rng() * TAU, roast: false });
    lanternOn = wide;
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    project();
  }
  function resize(nextW, nextH) { /* 只重投影：营位比例定位，相位/火候/粒子不动 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }
  function setWind(v) {
    if (!Number.isFinite(v)) return;
    windTarget = clamp(v, -1, 1);
  }
  function census() {
    var meanVx = 0;
    for (var i = 0; i < smoke.length; i++) meanVx += smoke[i].vx;
    meanVx = smoke.length ? Math.round(meanVx / smoke.length * 100) / 100 : 0;
    emitEvent("census", { count: smoke.length, cap: capSmoke, meanVx: meanVx, wind: Math.round(windK * 100) / 100 });
  }
  function requestAction(name) { /* 添柴：去抖、火燃期生效、可取消 */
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
    if (fireBoost > 0) fireBoost -= dt;
    windK += (windTarget - windK) * Math.min(1, dt * 1.2);

    if (phase === "tent") {
      tentK = clamp(phaseT / 5.5, 0, 1);
      if (phaseT >= 6.5) emitEvent("tentUp", { k: 1 });
      if (phaseT >= 7) { phase = "fire"; phaseT = 0; }
    } else if (phase === "fire") {
      fireK = clamp((phaseT - 1.2) / 1.4, 0, 1);
      if (phaseT >= 1.2 && fireK > 0 && !campers[0].lit) {
        campers[0].lit = true;
        emitEvent("ignite", { heat: 1 });
      }
      if (actionPending && fireK >= 1) { /* 有效时点：火已燃 */
        actionPending = false; actionCd = ACTION_CD; fireBoost = 4;
        emitEvent("action", { action: ACTION_NAME });
      }
      if (phaseT >= 6) { phase = "aurora"; phaseT = 0; for (var i = 0; i < campers.length; i++) campers[i].roast = true; }
    } else if (phase === "aurora") {
      fireK = 1;
      if (phaseT >= 1 && !cA) { cA = true; emitEvent("aurora", { bands: 3 }); }
      if (actionPending) { /* 火燃期继续有效 */
        actionPending = false; actionCd = ACTION_CD; fireBoost = 4;
        emitEvent("action", { action: ACTION_NAME });
      }
      /* 风向烟迹普查（粒子不累积：count ≤ cap） */
      if (!c1 && phaseT >= 3) { c1 = true; census(); }
      if (!c2 && phaseT >= 9) { c2 = true; census(); }
      if (!c3 && phaseT >= 13.4) { c3 = true; census(); }
      if (phaseT >= 14) { phase = "pack"; phaseT = 0; }
    } else if (phase === "pack") {
      fireK = clamp(1 - phaseT / 1.5, 0, 1);
      tentK = clamp(1 - (phaseT - 2) / 4, 0, 1);
      if (phaseT >= 0.6 && campers[0].lit) {
        campers[0].lit = false;
        for (var i2 = 0; i2 < campers.length; i2++) campers[i2].roast = false;
        emitEvent("packUp", { steam: 1 });
        /* 灭火蒸汽（白汽短寿命） */
        for (var st = 0; st < 10; st++) {
          if (smoke.length >= capSmoke) smoke.shift();
          smoke.push({ x: fireX + (rng() - 0.5) * 6, y: midY - 2, z: 1, vx: windK * 14 + (rng() - 0.5) * 4, vy: (rng() - 0.5) * 3, vz: 12 + rng() * 8, life: 1.1 + rng() * 0.5, maxLife: 1.6, bt: 2.0, steam: true });
        }
      }
      if (phaseT >= 8.6) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "tent"; phaseT = 0;
        tentK = 0; fireK = 0; fireBoost = 0;
        c1 = false; c2 = false; c3 = false; cA = false;
      }
    }

    /* 篝火烟：火燃期节流生成（风向决定漂移；寿命与数量双上限 → 不累积） */
    if (fireK > 0.3 && (phase === "fire" || phase === "aurora")) {
      smokeAcc += dt * (fireBoost > 0 ? 2.2 : 1);
      while (smokeAcc > 0.34) {
        smokeAcc -= 0.34;
        if (smoke.length >= capSmoke) smoke.shift();
        smoke.push({ x: fireX + (rng() - 0.5) * 4, y: midY - 3, z: 2 + rng() * 2, vx: windK * 20 + (rng() - 0.5) * 4, vy: (rng() - 0.5) * 2, vz: 10 + rng() * 6, life: 1.6 + rng() * 1.0, maxLife: 2.6, bt: 1.6 + rng() * 0.8 });
      }
    }
    for (var si = smoke.length - 1; si >= 0; si--) {
      var sp = smoke[si];
      sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z += sp.vz * dt;
      sp.vz *= Math.pow(0.72, dt);
      sp.vx += (windK * 22 - sp.vx) * Math.min(1, dt * 0.7); /* 烟迹顺风 relaxation */
      sp.life -= dt;
      if (sp.life <= 0) smoke.splice(si, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h), pal = V.SV[dark ? "dark" : "light"];
    /* 极光背景（画面最先画，被 drawFrame 角色覆盖：纯函数 of t/windK，不消耗场景 rng） */
    var auroraI = phase === "aurora" ? clamp(Math.min(phaseT / 1.5, (14 - phaseT) / 2 + 0.35), 0, 1) : 0;
    if (auroraI > 0.01) {
      var bandCols = dark
        ? ["rgba(96,232,180,0.30)", "rgba(120,180,255,0.24)", "rgba(196,140,255,0.20)"]
        : ["rgba(96,200,160,0.26)", "rgba(130,170,230,0.22)", "rgba(180,140,220,0.18)"];
      var skyTop = 2, skyBot = Math.min(h * 0.5, 40);
      ctx.save();
      for (var b = 0; b < 3; b++) {
        ctx.globalAlpha = auroraI;
        ctx.strokeStyle = bandCols[b];
        ctx.lineWidth = Math.max(2.5, h * 0.055 - b);
        ctx.beginPath();
        var yBase = skyTop + (skyBot - skyTop) * (0.25 + b * 0.24);
        for (var x = 0; x <= w; x += Math.max(6, w / 40)) {
          var yy = yBase + Math.sin(x * 0.012 + t * (0.5 + b * 0.13) + b * 2.1 + windK * 1.2) * (4 + b * 2) * Math.max(0.5, cg);
          if (x === 0) ctx.moveTo(0, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    var entities = [], pParts = [], glows = [];
    var uScale = clamp(0.55 + cg * 0.3, 0.6, 0.95);
    /* 帐篷（搭起/收拢动画） */
    if (tentK > 0.02) {
      entities.push({ id: "camp:tent", pos: { x: tentX, y: midY + 2, z: 0 }, aK: 1.25, scale: uScale * (0.25 + tentK * 0.75), layer: "ground", parts: [{ id: "tent", model: TENT }] });
    }
    /* 篝火（石圈＋木柴，火候缩放） */
    entities.push({ id: "camp:fire", pos: { x: fireX, y: midY, z: 0 }, aK: 1.0, scale: uScale * 0.9, layer: "ground", parts: [{ id: "fire", model: FIRE }] });
    /* 露营者（围火而坐，aurora 段举签烤棉花糖） */
    for (var i = 0; i < campers.length; i++) {
      var cm = campers[i];
      var side = i === 0 ? -1 : 1;
      var parts = [{ id: "body", model: i === 0 ? CAMPER : CAMPER2 }];
      if (cm.roast) parts.push({ id: "stick", model: STICK, offset: { x: side * 4.2, y: 1.5, z: 2.6 }, pitch: side * 0.5 + Math.sin(t * 2 + cm.ph) * 0.06 });
      entities.push({
        id: "camp:camper-" + i, pos: { x: fireX + side * (16 + i * 6), y: midY + 6, z: 0 },
        sd: V.TU(-side, 0), ig: Math.sin(t * 1.8 + cm.ph) * 0.06, aK: 1.25, scale: uScale * 0.8,
        parts: parts
      });
    }
    if (lanternOn) {
      entities.push({ id: "camp:lantern", pos: { x: lerp(tentX, fireX, 0.55), y: midY + 12, z: 0 }, aK: 1.0, scale: uScale * 0.7, parts: [{ id: "lantern", model: LANTERN }] });
    }
    /* 火光（冰面暖光 + 空中火舌闪烁光） */
    if (fireK > 0.05) {
      var flick = 0.82 + Math.sin(t * 11) * 0.1 + Math.sin(t * 17.3) * 0.08;
      var boost = fireBoost > 0 ? 1.35 : 1;
      glows.push({ pos: { x: fireX, y: midY, z: 0 }, Nja: (14 + fireK * 10) * cg * flick * boost, color: dark ? "rgba(255,166,84,0.55)" : "rgba(255,178,102,0.5)", opacity: fireK * 0.8, space: "ice" });
      glows.push({ pos: { x: fireX, y: midY - 3, z: 4 * cg }, Nja: 8 * cg * boost, color: "rgba(255,220,140,0.6)", opacity: fireK * flick, space: "air" });
    }
    if (lanternOn) glows.push({ pos: { x: lerp(tentX, fireX, 0.55), y: midY + 12, z: 3 }, Nja: 7 * cg, color: "rgba(255,226,166,0.5)", opacity: 0.55, space: "air" });
    /* 火舌（程序化寿命窗口，windK 顺风偏摆；不消耗场景 rng，纯读） */
    if (fireK > 0.05) {
      var boost2 = fireBoost > 0 ? 1.4 : 1;
      var cyc = Math.floor(t / 0.5) * 0.5;
      V.IU({ Pt: t, JJ: cyc, eM: 0.5, count: 5, seed: V.BU(seed, 911) + Math.floor(cyc * 2) * 131, emit: function (idx, age, u, r2) {
        var fx = fireX + (r2() - 0.5) * 5 + windK * 10 * u;
        pParts.push({ pos: { x: fx, y: midY - 2 + Math.sin(u * Math.PI) * 1.5, z: (1 + u * (6 + fireK * 5) * boost2) * Math.max(0.7, cg) }, bt: (idx % 2 === 0 ? 2.1 : 1.5) * Math.max(0.75, cg), color: u < 0.4 ? "#ffd470" : "#ff8a4a", opacity: (1 - u) * 0.9 * fireK, shape: "circle", layer: "actor" });
      } });
      /* 火星：位置由确定性哈希导出（不用场景 rng，capSpark 封顶） */
      var sparkN = 3 + (fireBoost > 0 ? 2 : 0);
      for (var kb = 0; kb < sparkN; kb++) {
        var hsh = V.BU(Math.floor(t * 6), 3301 + kb * 17);
        var sx = (hsh % 100) / 100;
        pParts.push({ pos: { x: fireX + (sx - 0.5) * 5 + windK * 14 * (0.3 + sx), y: midY - 3, z: (4 + (hsh % 7)) * Math.max(0.7, cg) }, bt: 1.2, color: "#ffe2a6", opacity: 0.7 * fireK, shape: "pixel", layer: "actor" });
      }
    }
    /* 烟迹（风向往左＝meanVx<0） */
    for (var spi = 0; spi < smoke.length; spi++) {
      var sp = smoke[spi];
      pParts.push({
        pos: { x: sp.x, y: sp.y, z: sp.z },
        bt: sp.bt * Math.max(0.8, cg),
        color: sp.steam ? "#f7fbfe" : (dark ? "rgba(210,228,240,0.5)" : "rgba(120,140,155,0.42)"),
        opacity: clamp(sp.life / sp.maxLife, 0, 1) * (sp.steam ? 0.8 : 0.6),
        shape: "circle", layer: "sky"
      });
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, glows: glows }, w, h, dark, dpr || 2, opts2);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    smoke = []; campers = [];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    setWind: setWind,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w >= 520 ? 5 : 3); }
  };
}
