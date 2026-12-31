/* FrostRink Polar Bear Icefishing mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: bearfish 32s/24fps):
 *   - story: 趴伏观察水下鱼影 -> 伸爪扑空 -> 再扑命中 -> 分享 (stalk/pounce/creep/pounce/share)
 *   - proof: 不用鱼竿——只有爪尖与鱼影重叠才允许捕获（每次 pounce 事件携带
 *     tipAngle／fishAngle／overlap，overlap = |角差| < 0.55 纯由事件可复算；
 *     catch 事件只在 caught 且 overlap 的扑击后发出，全程无杆实体）。
 *   - preview action: requestAction("pounce") 扑鱼（排队到鱼影进入可及角的下一时点）
 *   - fish shadow via sceneOut.holes[].rfb；伴影为纯视觉（不可捕获）；render 纯读 */
function zuFrostRinkCreateBearfishScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 30, SCENE_TAG = "bearfish", TAU = Math.PI * 2;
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
  var phase = "stalk", phaseT = 0; /* stalk(0-9) pounce1(9-12) creep(12-15) pounce2(15-18) share(18-28) settle(28-32) */
  var hx = 220, hy = 70, hr = 14, bx = 380, by = 62, bearLean = 0;
  var fishCaught = false, fishA0 = 0, fishSpd = 0.9, strikeAnim = 0, strikeTarget = 0;
  var fox = { active: false, x: 0, y: 0, eating: false };
  var particles = [];
  var pounced1 = false, pounced2 = false, shared = false, fishInit = false;
  /* 预览动作：去抖 + 排到下一有效时点 + 可取消 */
  var ACTION_NAME = "pounce", ACTION_CD = 2.5, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }
  function fishAngleAt(ts) { return fishA0 + fishSpd * ts; }
  function angDiff(a, b) {
    var d = (a - b) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return d;
  }
  function fishPosAt(ts) {
    var fa = fishAngleAt(ts);
    return { x: hx + Math.cos(fa) * hr * 0.5, y: hy + Math.sin(fa) * hr * 0.3, a: fa };
  }

  /* —— 造型 —— */
  var BEAR = { id: "bf_bear", aK: 1.25, Dd: { W: "#f3f7fa", D: "#d5e2ec", E: "#10141c", N: "#5a6977" }, Le: [
    mu("..WWWWWWWW....", ".WWWWWWWWWWW..", "WWEWWWWWWWWWW.", "WWWWWDDDWWWWN.", ".WWWWDDDDWWW..", ".WW..WW..WW...")
  ], ef: { x: 7, y: 1.5, z: 0 } };
  var PAW = { id: "bf_paw", aK: 1.25, Dd: { W: "#f3f7fa", D: "#d5e2ec", C: "#1d2b38" }, Le: [
    mu("WWW", "WWW", "CCC"),
    mu("WWW", "WDW", "CCC")
  ], ef: { x: 1.5, y: 1, z: 0 } };
  var FOX = { id: "bf_fox", aK: 1.25, Dd: { W: "#f3f7fa", O: "#e8b26b", E: "#10141c" }, Le: [
    mu(".O....O.", ".OOOOOO.", "OOEOOEOO", "OOOOOOOO", ".O....O.")
  ], ef: { x: 4, y: 1, z: 0 } };
  var FISH = { id: "bf_fish", aK: 1.0, Dd: { B: "#7db3d4", D: "#4f7f9f", E: "#10141c" }, Le: [
    mu("..BB..", ".BEED.", "BBBBBD", ".BBBB.", "..D.D.")
  ], ef: { x: 3, y: 1, z: 0 } };
  var GULL = { id: "bf_gull", aK: 1.25, Dd: { W: "#f3f7fa", E: "#10141c", O: "#e89236" }, Le: [
    mu("W......W", "WWW..WWW", ".WWEEWW.", "..OOOO..")
  ], ef: { x: 4, y: 1, z: 0 } };

  function project() {
    hx = Math.round(w * 0.34); hy = Math.round(Math.min(h - 12, h * 0.66));
    hr = clamp(Math.round(Math.min(w, h * 2.4) * 0.045), 9, 18);
    bx = clamp(Math.round(hx + w * 0.24), hx + hr + 12, w - 24);
    by = Math.round(Math.min(h - 10, hy - 4));
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    project();
    if (!fishInit) {
      fishInit = true;
      fishA0 = rng() * TAU;
      fishSpd = 0.75 + rng() * 0.5;
    }
  }
  function resize(nextW, nextH) { /* 只重投影：洞口/熊位重排，扑击进度与鱼影相位不动 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }

  function splash(x, y, n) {
    for (var i = 0; i < n; i++) {
      if (particles.length >= 44) break;
      particles.push({ x: x, y: y, vx: (rng() - 0.5) * 50, vy: (rng() - 0.5) * 20, z: 0.8, vz: 12 + rng() * 14, life: 0.4 + rng() * 0.3, maxLife: 0.7, bt: rng() < 0.4 ? 1.8 : 1.2, color: rng() < 0.5 ? "#b8e6ff" : "#e6f2fa" });
    }
  }
  /* 一次扑击：爪尖角 = 期望角 + 瞄准误差；overlap 纯由角差判定（< 0.55）。
   * catch 事件只在 caught=true（即 overlap）时发出。 */
  function doPounce(err, src) {
    var ts = t + 0.32; /* 爪落到水面的时刻 */
    var fishA = fishAngleAt(ts);
    strikeTarget = fishA + err;
    strikeAnim = 0.55;
    var overlap = Math.abs(angDiff(strikeTarget, fishA)) < 0.55;
    var caught = overlap && !fishCaught;
    splash(hx + Math.cos(strikeTarget) * hr * 0.55, hy + Math.sin(strikeTarget) * hr * 0.33, caught ? 10 : 6);
    emitEvent("pounce", {
      src: src || phase, caught: caught, overlap: overlap,
      tipAngle: Math.round(strikeTarget * 1000) / 1000,
      fishAngle: Math.round(fishA * 1000) / 1000,
      angDiff: Math.round(Math.abs(angDiff(strikeTarget, fishA)) * 1000) / 1000
    });
    if (caught) {
      fishCaught = true;
      emitEvent("catch", { overlap: true, tipAngle: Math.round(strikeTarget * 1000) / 1000 });
    }
    return caught;
  }
  function requestAction(name) { /* 扑鱼：去抖、排到鱼影可及的下一时点、可取消 */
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
    if (strikeAnim > 0) strikeAnim -= dt;

    if (phase === "stalk") {
      bearLean = Math.sin(t * 1.4) * 0.05;
      if (actionPending) { /* 有效时点：鱼影在巡游、爪可及 */
        actionPending = false; actionCd = ACTION_CD;
        doPounce(0.3, "action");
      }
      if (phaseT >= 9) { phase = "pounce1"; phaseT = 0; }
    } else if (phase === "pounce1") {
      if (!pounced1 && phaseT >= 0.2) {
        pounced1 = true;
        doPounce(1.35, "pounce1"); /* 瞄滞后：必定扑空 */
      }
      if (phaseT >= 3) { phase = "creep"; phaseT = 0; }
    } else if (phase === "creep") {
      bx -= w * 0.012 * dt * 12;
      bearLean = 0.12;
      if (phaseT >= 2.2) emitEvent("creep", { closer: true });
      if (actionPending && !strikeAnim) {
        actionPending = false; actionCd = ACTION_CD;
        doPounce(0.2, "action");
      }
      if (phaseT >= 3) { phase = "pounce2"; phaseT = 0; }
    } else if (phase === "pounce2") {
      if (!pounced2 && phaseT >= 0.2) {
        pounced2 = true;
        doPounce(0, "pounce2"); /* 领先量修正：必定命中 */
      }
      if (phaseT >= 3) {
        phase = "share"; phaseT = 0;
        fox.active = true; fox.x = w + 14; fox.y = Math.min(h - 8, by + 8);
      }
    } else if (phase === "share") {
      if (fox.active) {
        fox.x += (bx + 26 - fox.x) * Math.min(1, dt * 1.6);
        if (!shared && Math.abs(fox.x - (bx + 26)) < 4) {
          shared = true;
          fox.eating = true;
          emitEvent("share", { with: "fox", fish: 1 });
        }
      }
      if (actionPending && fishCaught === false) { /* 没抓到时的补扑（可能仍扑空） */
        actionPending = false; actionCd = ACTION_CD;
        doPounce(0.15, "action");
      }
      if (phaseT >= 9.5) { phase = "settle"; phaseT = 0; fox.eating = false; }
    } else if (phase === "settle") {
      if (fox.active) {
        fox.x += w * 0.06 * dt;
        if (fox.x > w + 16) fox.active = false;
      }
      if (phaseT >= 3.6) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "stalk"; phaseT = 0;
        fishCaught = false; pounced1 = false; pounced2 = false; shared = false;
        fox.active = false; fox.eating = false;
        fishA0 = rng() * TAU;
        fishSpd = 0.75 + rng() * 0.5;
      }
    }

    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 46 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [], glows = [];
    var uScale = clamp(0.6 + cg * 0.28, 0.65, 0.95);
    /* 北极熊：趴伏（pitch 侧躺观感），扑击时前爪挥出 */
    var pawSwing = strikeAnim > 0 ? Math.sin((0.55 - strikeAnim) / 0.55 * Math.PI) : 0;
    var bear = {
      id: "bearfish:bear", pos: { x: bx, y: by, z: 0 },
      sd: V.TU(-1, 0), pitch: 0.12 + pawSwing * 0.2, ig: bearLean, aK: 1.25, scale: uScale,
      parts: [
        { id: "body", model: BEAR, children: [
          { id: "paw", model: PAW, offset: { x: -7 - pawSwing * 6, y: 1.5, z: 1.2 + pawSwing * 2.4 }, ig: -0.5 - pawSwing * 1.1 }
        ] }
      ]
    };
    if (fishCaught) {
      bear.parts[0].children.push({ id: "fish", model: FISH, offset: { x: -10 - pawSwing * 4, y: 0.5, z: 2.4 }, ig: Math.sin(t * 9) * 0.2 });
    }
    entities.push(bear);
    if (fox.active) {
      entities.push({ id: "bearfish:fox", pos: { x: fox.x, y: fox.y, z: 0 }, sd: V.TU(fox.eating ? 1 : -1, 0), ig: fox.eating ? Math.sin(t * 7) * 0.08 : 0, aK: 1.25, scale: uScale * 0.7, parts: [{ id: "body", model: FOX }] });
    }
    /* 宽屏配角：盘旋的鸥（纯背景） */
    if (w >= 520) {
      var gx = w * 0.62 + Math.sin(t * 0.7) * w * 0.16;
      var gy = Math.max(10, h * 0.24) + Math.sin(t * 1.1) * 3;
      entities.push({ id: "bearfish:gull", pos: { x: gx, y: gy, z: 10 * cg }, sd: V.TU(Math.cos(t * 0.7) > 0 ? 1 : -1, 0), ig: Math.sin(t * 9) * 0.15, aK: 1.25, scale: uScale * 0.5, layer: "sky", parts: [{ id: "body", model: GULL }] });
    }
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.92, shape: "pixel", layer: "actor" });
    }
    /* 呼吸雾气（扑击后的喘息） */
    if (strikeAnim > 0.2) {
      glows.push({ pos: { x: bx - 10, y: by - 2, z: 3 }, Nja: 6 * cg, color: "rgba(224,240,252,0.5)", opacity: 0.4, space: "air" });
    }
    function iceUnderlay(uCtx, isDark) {
      var fScr = V.SU({ x: hx, y: hy, z: 0 });
      /* 观察聚焦圈（stalk 段呼吸） */
      if (phase === "stalk" || phase === "creep") {
        var k = (Math.sin(t * 2.2) * 0.5 + 0.5);
        uCtx.strokeStyle = isDark ? "rgba(176,226,252," + (0.12 + k * 0.1).toFixed(3) + ")" : "rgba(42,98,142," + (0.12 + k * 0.1).toFixed(3) + ")";
        uCtx.lineWidth = 1;
        uCtx.beginPath();
        if (typeof uCtx.ellipse === "function") uCtx.ellipse(Math.round(fScr.x), Math.round(fScr.y), hr + 8, (hr + 8) * 0.62, 0, 0, TAU);
        uCtx.stroke();
      }
    }
    var fishA = fishAngleAt(t);
    var holes = [{
      x: hx, y: hy, radius: hr, progress: 1,
      seed: V.BU(seed, 77),
      rfb: { angle: fishA, opacity: fishCaught ? 0 : 0.85 },
      ripples: [{ progress: strikeAnim > 0 ? clamp(1 - strikeAnim / 0.55, 0, 1) : (t * 0.3) % 1, strength: strikeAnim > 0 ? 0.9 : 0.35 }]
    }];
    V.drawFrame(ctx, { entities: entities, particles: pParts, glows: glows, holes: holes, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    particles = [];
    fox.active = false;
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w >= 520 ? 4 : 3); }
  };
}
