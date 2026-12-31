/* FrostRink Snowman Snowfight mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: snowfight 32s/30fps):
 *   - story: 两队筑掩体 -> 抛物线投球 -> 碎雪命中 -> 补给握手 (build/volley/supply/repair)
 *   - proof: 同次投掷只记一次（每枚雪球 throwId 全场唯一，命中事件 ≤1 次/球，
 *     命中在发射时解析弹道——过墙高度不足判墙、否则落点近敌判雪人、再否则落地）；
 *     回合清场（roundClear 时弹道/雪痕清空、掩体与雪人修复回满）
 *   - preview action: requestAction("throw") 投雪球（排队到下一个投掷时隙，不出声）
 *   - particles/tracks life-capped; render 纯读 */
function zuFrostRinkCreateSnowfightScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 26, SCENE_TAG = "snowfight";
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
  var phase = "build", phaseT = 0; /* build(0-6) -> volley(6-23) -> supply(23-27.5) -> repair(27.5-32) */
  var turn = 0, volleyT = 0, wallLX = 140, wallRX = 500, midY = 62, wallTop = 6;
  var snowmen = [[], []], walls = [1, 1], wallsShown = [0, 0], ammo = [6, 6];
  var balls = [], splats = [], particles = [], throwIdSeq = 0, hits = [0, 0], windup = -1, windupWho = -1;
  var volleyActive = false;
  var attendant = { x: 0, y: 0, sd: 0, walk: 0 };
  /* 预览动作：去抖 + 排到下一个投掷时隙 + 可取消 */
  var ACTION_NAME = "throw", ACTION_CD = 2.5, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 造型 —— */
  function snowmanModel(id, scarf) {
    return { id: id, aK: 1.25, Dd: { S: "#f3f7fa", H: "#f3f7fa", C: scarf, E: "#10141c", N: "#e89236" }, Le: [
      mu("..HH..", ".HHHH.", ".ENNE.", ".SSSS."),
      mu("..HH..", ".HHHH.", ".ENNE.", ".SSSS."),
      mu(".SSSS.", "SSSSSS", "SCCCCS", ".CCCC."),
      mu(".SSSS.", ".SSSS.", ".CCCC.", ".CCCC.")
    ], ef: { x: 3, y: 2, z: 0 } };
  }
  var SNOWMEN_MODELS = [snowmanModel("sf_sm_red", "#bf4a3e"), snowmanModel("sf_sm_teal", "#2e5c62")];
  var WALL = { id: "sf_wall", aK: 1.0, Dd: { S: "#eef4f8", D: "#c9dcea", B: "#a8c4d6" }, Le: [
    mu("..SSSSSS..", ".SSSSSSSS.", "SSDDSSDDSS", "SSSSSSSSSS", ".BBBBBBBB."),
    mu("..SSSSSS..", ".SSSSSSSS.", "SSDDSSDDSS", "SSSSSSSSSS", ".BBBBBBBB.")
  ], ef: { x: 5, y: 2.5, z: 0 } };
  var BALL = { id: "sf_ball", aK: 1.0, Dd: { S: "#f7fbfe", D: "#c9dcea" }, Le: [mu(".SS.", "SSDS", "SDSS", ".SS.")], ef: { x: 2, y: 1, z: 0 } };
  var SLED = { id: "sf_sled", aK: 1.0, Dd: { B: "#8e6b2f", R: "#bf4a3e" }, Le: [mu("BBBBBBBB", "RRRRRRRR", "BBBBBBBB")], ef: { x: 4, y: 1.5, z: 0 } };
  var ATT = { id: "sf_att", aK: 1.25, Dd: { P: "#d2703b", B: "#5d4b3f", E: "#10141c" }, Le: [mu("..PP..", ".PPPP.", ".BBBB.", ".BBBB.", "..BB..")], ef: { x: 3, y: 2.5, z: 0 } };

  function teamCount(width) { return width < 520 ? 2 : 3; }
  function project() {
    midY = Math.round(h * 0.6);
    wallLX = Math.round(w * 0.22); wallRX = Math.round(w * 0.78);
    attendant.x = Math.round(w * 0.5); attendant.y = Math.min(h - 8, midY + 16);
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    for (var tm = 0; tm < 2; tm++) {
      for (var i = 0; i < snowmen[tm].length; i++) {
        var sm = snowmen[tm][i];
        sm.y = clamp(sm.baseYK || midY + (i - 1) * 8, minY, maxY);
      }
    }
  }
  function buildTeams() {
    snowmen = [[], []];
    var n = teamCount(w);
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    for (var tm = 0; tm < 2; tm++) {
      for (var i = 0; i < n; i++) {
        var backX = tm === 0 ? wallLX - 16 - i * 13 : wallRX + 16 + i * 13;
        snowmen[tm].push({
          tm: tm, idx: i, x: clamp(backX, 8, w - 8),
          baseYK: clamp(midY + (i % 3 - 1) * 9, minY, maxY),
          y: 0, scale: 1, wobble: 0, ph: rng() * TAU2
        });
      }
    }
  }
  var TAU2 = Math.PI * 2;
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    var rebuild = snowmen[0].length !== teamCount(w) || snowmen[1].length !== teamCount(w);
    if (rebuild) buildTeams();
    project();
  }
  function resize(nextW, nextH) { /* 只重投影；跨档增删配角；回合进度不重置 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh;
    if (snowmen[0].length !== teamCount(w) || snowmen[1].length !== teamCount(w)) {
      var keepHp = walls.slice(), keepHits = hits.slice();
      buildTeams();
      walls = keepHp; hits = keepHits;
    }
    project();
  }

  function burst(x, y, z, n, col) {
    for (var i = 0; i < n; i++) {
      if (particles.length >= 56) break;
      particles.push({ x: x, y: y, vx: (rng() - 0.5) * 44, vy: (rng() - 0.5) * 18, z: z, vz: 12 + rng() * 18, life: 0.35 + rng() * 0.3, maxLife: 0.65, bt: rng() < 0.4 ? 1.8 : 1.2, color: col || "#f7fbfe" });
    }
  }

  function requestAction(name) { /* 投雪球：去抖、排到下一个投掷时隙、可取消 */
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

  /* 发射时解析弹道：抛物线先按目标解出 vz，再核对过墙高度——不足 → 命中墙
   * （撞击点取墙面前 z(tw)）；否则飞到落点按近远判雪人／地面。
   * 每枚球只在其唯一撞击点亮一次 hit（同次投掷只记一次）。 */
  function launchBall(team, reason) {
    if (ammo[team] <= 0 || snowmen[team].length === 0) return;
    ammo[team]--;
    var thrower = snowmen[team][0];
    var x0 = thrower.x + (team === 0 ? 10 : -10), y0 = thrower.y;
    var enemies = snowmen[team === 0 ? 1 : 0];
    var tgt = enemies[Math.floor(rng() * enemies.length)];
    var wallX = team === 0 ? wallRX : wallLX;
    var enemyWall = team === 0 ? 1 : 0;
    var wallTopZ = wallTop * (0.55 + walls[enemyWall] * 0.45);
    var g = 64;
    var aimSnowman = tgt.scale > 0.55 && rng() < 0.62;
    var tx, ty, T, vz, vx, vy, wallHit = false, Twall = -1;
    if (aimSnowman) {
      tx = tgt.x + (rng() - 0.5) * 6; ty = tgt.baseYK + (rng() - 0.5) * 6;
      T = clamp(Math.abs(tx - x0) / Math.max(60, w * 0.22), 0.55, 1.5);
      vz = (0.5 + 0.5 * g * T * T) / T;
      vx = (tx - x0) / T; vy = (ty - y0) / T;
      Twall = Math.abs(vx) > 0.001 ? (wallX - x0) / vx : -1;
      if (Twall > 0.05 && Twall < T - 0.05) {
        var zAtWall = 3 + vz * Twall - 0.5 * g * Twall * Twall;
        if (zAtWall <= wallTopZ + 0.5) { wallHit = true; T = Twall; }
      }
    } else {
      wallX = wallX + (rng() - 0.5) * 8;
      T = clamp(Math.abs(wallX - x0) / Math.max(60, w * 0.22), 0.55, 1.5);
      vz = (wallTopZ * (0.35 + rng() * 0.55) + 0.5 * g * T * T) / T;
      tx = wallX; ty = midY + (rng() - 0.5) * 8;
      vx = (tx - x0) / T; vy = (ty - y0) / T;
      wallHit = true;
    }
    throwIdSeq++;
    balls.push({
      id: round * 1000 + throwIdSeq, team: team,
      x: x0, y: y0, z: 3, vx: vx, vy: vy, vz: vz,
      tt: 0, T: T, wallHit: wallHit, wallTeam: enemyWall, targetZ: vz * T - 0.5 * g * T * T + 3,
      target: aimSnowman && !wallHit ? tgt : null, done: false, reason: reason || "volley"
    });
    var who = thrower.tm * 10 + thrower.idx;
    emitEvent("throw", { throwId: round * 1000 + throwIdSeq, team: team, who: who, reason: reason || "volley" });
    windup = 0.45; windupWho = who;
    burst(x0, y0, 3, 3, "#f7fbfe");
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt; phaseT += dt;
    if (actionCd > 0) actionCd -= dt;
    if (windup > 0) windup -= dt;
    volleyActive = phase === "volley";

    if (phase === "build") {
      wallsShown[0] = clamp(phaseT / 4.5, 0, 1); wallsShown[1] = clamp((phaseT - 1) / 4.5, 0, 1);
      if (phaseT >= 5.6) emitEventOnceBuild();
      if (phaseT >= 6) { phase = "volley"; phaseT = 0; volleyT = 1.2; }
    } else if (phase === "volley") {
      volleyT -= dt;
      /* 投掷时隙：轮换投掷；动作请求插队（下一时隙立即多投一枚） */
      if (volleyT <= 0) {
        launchBall(turn, actionPending ? "action" : "volley");
        if (actionPending) { actionPending = false; actionCd = ACTION_CD; }
        turn = turn === 0 ? 1 : 0;
        volleyT = 2.0;
      }
      if (phaseT >= 17) { phase = "supply"; phaseT = 0; attendant.walk = 0; }
    } else if (phase === "supply") {
      attendant.walk += dt;
      /* 两队 Snowman 走向中场握手，随后补雪回库 */
      if (phaseT >= 1.6 && !handshaked) {
        handshaked = true;
        emitEvent("handshake", { at: "midfield" });
        burst(attendant.x, attendant.y - 2, 2, 6, "#ffe2a6");
      }
      if (phaseT >= 3.2 && !restocked) {
        restocked = true;
        ammo = [6, 6];
        emitEvent("restock", { ammo: 6 });
      }
      if (phaseT >= 4.5) { phase = "repair"; phaseT = 0; }
    } else if (phase === "repair") {
      walls[0] = clamp(walls[0] + dt * 0.5, 0, 1);
      walls[1] = clamp(walls[1] + dt * 0.5, 0, 1);
      for (var tm2 = 0; tm2 < 2; tm2++) for (var ii = 0; ii < snowmen[tm2].length; ii++) snowmen[tm2][ii].scale = clamp(snowmen[tm2][ii].scale + dt * 0.18, 0, 1);
      if (phaseT >= 3.6 && !cleared) {
        cleared = true;
        balls = []; splats = [];
        emitEvent("roundClear", { balls: 0, splats: 0 });
      }
      if (phaseT >= 4.5) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "build"; phaseT = 0;
        walls = [1, 1]; wallsShown = [0, 0]; ammo = [6, 6];
        handshaked = false; restocked = false; cleared = false; buildEmitted = false;
        for (var tm3 = 0; tm3 < 2; tm3++) for (var ij = 0; ij < snowmen[tm3].length; ij++) snowmen[tm3][ij].scale = 1;
      }
    }

    /* 雪球飞行：命中点在发射时已解析，到达即爆一次 */
    for (var bi = balls.length - 1; bi >= 0; bi--) {
      var b = balls[bi];
      b.tt += dt;
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.z = 3 + b.vz * b.tt - 0.5 * 64 * b.tt * b.tt;
      if (b.tt >= b.T) {
        if (!b.done) {
          b.done = true;
          var wallX = b.wallTeam === 0 ? wallLX : wallRX;
          if (b.wallHit) {
            walls[b.wallTeam] = clamp(walls[b.wallTeam] - 0.34, 0, 1);
            hits[b.team]++;
            emitEvent("hit", { throwId: b.id, team: b.team, target: "wall", count: 1 });
            burst(wallX, b.y, Math.max(1, Math.min(3, b.z)), 8);
          } else if (b.target && b.target.scale > 0.55 && Math.hypot(b.x - b.target.x, b.y - b.target.y) < 8) {
            b.target.scale = clamp(b.target.scale - 0.12, 0.55, 1);
            b.target.wobble = 0.9;
            hits[b.team]++;
            emitEvent("hit", { throwId: b.id, team: b.team, target: "snowman", count: 1 });
            burst(b.x, b.y, 2, 9);
          } else {
            emitEvent("hit", { throwId: b.id, team: b.team, target: "ground", count: 1 });
            splats.push({ x: b.x, y: b.y, life: 2.2, maxLife: 2.2 });
            burst(b.x, b.y, 0.6, 6);
            if (splats.length > 20) splats.shift();
          }
        }
        balls.splice(bi, 1);
      }
    }
    /* 雪人被击中的抖动衰减 */
    for (var tm4 = 0; tm4 < 2; tm4++) for (var im = 0; im < snowmen[tm4].length; im++) {
      var s = snowmen[tm4][im];
      if (s.wobble > 0) s.wobble = Math.max(0, s.wobble - dt);
    }
    for (var si = splats.length - 1; si >= 0; si--) { splats[si].life -= dt; if (splats[si].life <= 0) splats.splice(si, 1); }
    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 50 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
  }
  var handshaked = false, restocked = false, cleared = false, buildEmitted = false;
  function emitEventOnceBuild() {
    if (buildEmitted) return;
    buildEmitted = true;
    emitEvent("fortUp", { walls: 2 });
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [], glows = [];
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    /* 掩体（hp 决定 scale，repair 回满） */
    for (var tm = 0; tm < 2; tm++) {
      var hpShow = Math.min(wallsShown[tm], 0.55 + walls[tm] * 0.45);
      if (hpShow <= 0.02) continue;
      entities.push({
        id: "snowfight:wall-" + tm,
        pos: { x: tm === 0 ? wallLX : wallRX, y: midY, z: 0 },
        aK: 1.0, scale: 0.45 + hpShow * 0.55, layer: "ground",
        parts: [{ id: "wall", model: WALL }]
      });
    }
    /* 雪人（每队 2-3 只） */
    for (var t2 = 0; t2 < 2; t2++) {
      for (var i = 0; i < snowmen[t2].length; i++) {
        var sm = snowmen[t2][i];
        if (sm.y < minY - 1) continue;
        var bob = Math.sin(t * 2.4 + sm.ph) * 0.35;
        var wobble = sm.wobble > 0 ? Math.sin(t * 22) * 0.3 * sm.wobble : 0;
        entities.push({
          id: "snowfight:sm-" + t2 + "-" + i, pos: { x: sm.x, y: sm.y, z: bob * 0.4 },
          ig: wobble, aK: 1.25, scale: 0.62 + sm.scale * 0.3,
          parts: [{ id: "body", model: SNOWMEN_MODELS[t2] }]
        });
      }
    }
    /* 补给员与雪橇（supply 段从右缘进场到中场，结束退场） */
    var ax = attendant.x, ay = attendant.y;
    if (phase === "supply") {
      var kin = clamp(attendant.walk / 1.5, 0, 1);
      var kout = clamp((attendant.walk - 3.6) / 0.9, 0, 1);
      ax = lerp(w + 18, attendant.x, kin) + kout * (w + 18 - attendant.x);
    }
    entities.push({ id: "snowfight:attendant", pos: { x: ax, y: ay, z: 0 }, sd: Math.sin(attendant.walk * 2) * 0.15, ig: Math.sin(t * 3) * 0.08, aK: 1.25, scale: 0.8, parts: [{ id: "body", model: ATT }, { id: "sled", model: SLED, offset: { x: 0, y: 3, z: 0.2 }, pitch: 1.45 }] });
    /* 飞行雪球 */
    for (var bi2 = 0; bi2 < balls.length; bi2++) {
      var b2 = balls[bi2];
      entities.push({ id: "snowfight:ball-" + b2.id, pos: { x: b2.x, y: b2.y, z: Math.max(0.2, b2.z) }, aK: 1.0, scale: 0.6, parts: [{ id: "ball", model: BALL }] });
    }
    /* 雪痕（tracks 衰减） */
    var tracks = [];
    for (var spi = 0; spi < splats.length; spi++) {
      var sp = splats[spi];
      tracks.push({ x0: sp.x - 5, y0: sp.y, x1: sp.x + 5, y1: sp.y, opacity: clamp(sp.life / sp.maxLife, 0, 1) * 0.5, If: 3.2 });
    }
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.92, shape: "pixel", layer: "actor" });
    }
    /* 投掷蓄力提示（windup 时旗标微光） */
    if (windup > 0 && volleyActive) {
      var wm = clamp(windup / 0.45, 0, 1);
      glows.push({ pos: { x: windupWho < 10 ? wallLX - 16 : wallRX + 16, y: midY, z: 0 }, Nja: 12 * cg, color: "rgba(255,226,166,0.5)", opacity: wm * 0.7, space: "air" });
    }
    function iceUnderlay(uCtx, isDark) {
      var line = isDark ? "rgba(176,226,252,0.14)" : "rgba(42,98,142,0.14)";
      uCtx.fillStyle = line;
      uCtx.fillRect(Math.round(w * 0.5), 14, 1, Math.max(2, h - 22)); /* 中线 */
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, tracks: tracks, glows: glows, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
    /* 记分板：两队命中数 */
    V.drawPixelText(ctx, String(Math.min(9, hits[0])), Math.round(w * 0.47), 5, 1.35, "#ff8a73", 0.9);
    V.drawPixelText(ctx, ":", Math.round(w * 0.5), 5, 1.35, dark ? "#cde6f5" : "#244763", 0.8);
    V.drawPixelText(ctx, String(Math.min(9, hits[1])), Math.round(w * 0.52), 5, 1.35, "#7ee0e8", 0.9);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    balls = []; splats = []; particles = [];
    snowmen = [[], []];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : teamCount(w) * 2 + 1; }
  };
}
