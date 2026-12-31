/* FrostRink Pixel Workers Block-Bridge mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: blocks 30s/24fps):
 *   - story: 像素工人接力搬抽象代码块 -> 搭桥 -> 试走 -> 拆桥 (relay/place/cross/dismantle)
 *   - proof: 方块有支撑（每次 place/plank 事件携带 supportedBy，只能是 "cliff"
 *     或更早放置的方块 id；拆桥严格 LIFO，remove 顺序为放置逆序）；
 *     不读取真实代码——方块表面是从种子流生成的抽象双色像素纹样，
 *     不含任何文本/文件内容（沙箱结构测试钉死无模块与 IO 入口）。
 *   - preview action: requestAction("handBlock") 递方块（接力瞬间免搬运直送，视觉不出声）
 *   - render 纯读；抛接弧线局部坐标；粒子上限 32 */
function zuFrostRinkCreateBlocksScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 31, SCENE_TAG = "blocks";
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
  var xL = 218, xR = 422, cy = 62, blockW = 68, pileX = 64;
  var wkA = { x: 0, y: 0, yaw: 1, carry: -1 }, wkB = { x: 0, y: 0, yaw: -1, carry: -1 };
  var blocks = []; /* {id, k(0..2), plank, placed, supportedBy, x, y} */
  var placedOrder = [];
  var state = "carryA", stateT = 0, k = 0, crossDone = false, dust = [];
  /* 预览动作：去抖 + 排到下一有效时点（搬运段）+ 可取消 */
  var ACTION_NAME = "handBlock", ACTION_CD = 2, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k2 in extra) ev[k2] = extra[k2];
    onEvent(ev);
  }

  /* —— 造型：工人与方块（方块纹样＝种子流生成的抽象双色像素，非文本）—— */
  var WKA = { id: "bl_wka", aK: 1.25, Dd: { H: "#f0b05a", V: "#d2703b", B: "#2e3640", E: "#10141c" }, Le: [
    mu("..HHHH..", ".HHHHHH.", "..VVVV..", ".VBBBBV.", ".VBBBBV.", "..B..B..")
  ], ef: { x: 4, y: 1, z: 0 } };
  var WKB = V.cloneModel(WKA, "bl_wkb", "Worker B", { V: "#2e5c62" });
  var WKC = V.cloneModel(WKA, "bl_wkc", "Inspector", { V: "#5d4b3f", H: "#f3f7fa" });
  var GLYPH_COLS = ["#8ec8f0", "#f0b05a", "#b8e6a0", "#e8a0b8"];
  function blockModel(id, plank, gcol) {
    var r = frRng(frHash3(seed, 5501 + id, plank ? 3 : 0));
    var rows = [];
    var wc = plank ? 9 : 5, hc = plank ? 2 : 4;
    for (var y = 0; y < hc; y++) {
      var row = "";
      for (var x = 0; x < wc; x++) {
        var edge = y === 0 || y === hc - 1 || x === 0 || x === wc - 1;
        row += edge ? "D" : (r() < 0.42 ? "G" : "X");
      }
      rows.push(row);
    }
    return { id: "bl_block_" + id, aK: 1.0, Dd: { X: "#4f5a63", D: "#2e3640", G: gcol }, Le: rows, ef: { x: wc / 2, y: hc / 2, z: 0 } };
  }
  function buildBlocks() {
    blocks = [];
    for (var i = 0; i < 3; i++) {
      blocks.push({ id: "b" + round + "_" + i, k: i, plank: false, placed: false, supportedBy: null, x: pileX - (i % 2) * 4, y: cy + 1 - i * 1.3, model: blockModel(i, false, GLYPH_COLS[(frHash3(seed, 77, i) >>> 2) % GLYPH_COLS.length]) });
    }
    blocks.push({ id: "b" + round + "_p", k: 3, plank: true, placed: false, supportedBy: null, x: pileX + 4, y: cy - 2, model: blockModel(3, true, GLYPH_COLS[(frHash3(seed, 78, 3) >>> 2) % GLYPH_COLS.length]) });
    placedOrder = [];
  }
  function blockPlacePos(b) {
    if (b.plank) return { x: (xL + xR) / 2, y: cy - 2.5 };
    return { x: xL + blockW * (b.k + 0.5), y: cy + 1 };
  }
  function standX(kk) { /* B 的站位：站在上一块或左崖沿 */
    if (kk <= 0) return xL - 3;
    return xL + blockW * (kk - 0.5);
  }
  function project() {
    xL = Math.round(w * 0.34); xR = Math.round(w * 0.66);
    blockW = (xR - xL) / 3;
    pileX = Math.round(w * 0.1);
    cy = Math.round(h * 0.6);
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    cy = clamp(cy, minY, maxY);
    wkA.y = cy; wkB.y = cy;
    wkA.x = clamp(wkA.x || pileX, 6, w - 6);
    wkB.x = clamp(wkB.x || xL - 3, 6, w - 6);
    for (var i = 0; i < blocks.length; i++) {
      if (!blocks[i].placed) continue;
      var p = blockPlacePos(blocks[i]);
      blocks[i].x = p.x; blocks[i].y = p.y;
    }
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    var fresh = blocks.length === 0;
    project();
    if (fresh) { buildBlocks(); wkA.x = pileX; wkB.x = xL - 3; }
  }
  function resize(nextW, nextH) { /* 只重投影：崖宽/块位重排，接力相位与支撑记录不动 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }

  function dustPuff(x, y, n) {
    for (var i = 0; i < n; i++) {
      if (dust.length >= 32) break;
      dust.push({ x: x, y: y, vx: (rng() - 0.5) * 30, vy: (rng() - 0.5) * 10, z: 0.6, vz: 6 + rng() * 8, life: 0.35 + rng() * 0.25, maxLife: 0.6, bt: 1.3 });
    }
  }
  function requestAction(name) { /* 递方块：去抖、搬运段生效、可取消 */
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

  function walkToward(mover, tx, spd, dt) {
    var d = tx - mover.x;
    var stepLen = spd * dt;
    if (Math.abs(d) <= stepLen) { mover.x = tx; return true; }
    mover.x += Math.sign(d) * stepLen;
    mover.yaw = Math.sign(d);
    return false;
  }
  function curBlock() { return blocks[k]; }
  function setState(s) { state = s; stateT = 0; }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt; stateT += dt;
    if (actionCd > 0) actionCd -= dt;
    var fast = actionPending; /* 递方块：搬运段瞬时直送 */

    if (state === "carryA") {
      var b = curBlock();
      b.x = wkA.x + 6; b.y = wkA.y - 3;
      var arrived = fast || walkToward(wkA, xL - 6, w * 0.125, dt);
      if (fast) { actionPending = false; actionCd = ACTION_CD; wkA.x = xL - 6; b.x = wkA.x + 6; b.y = wkA.y - 3; emitEvent("handoff", { fast: true, blockId: b.id }); }
      if (arrived) { setState("toss"); }
      if (stateT > 4) setState("toss");
    } else if (state === "toss") {
      var b2 = curBlock();
      var tx = wkB.x, T = 0.45;
      var u = clamp(stateT / T, 0, 1);
      b2.x = lerp(wkA.x + 6, tx, u);
      b2.y = lerp(wkA.y - 3, wkB.y - 3, u) - Math.sin(u * Math.PI) * 10;
      if (stateT >= T) {
        b2.x = tx; b2.y = wkB.y - 3;
        wkB.carry = k; wkA.carry = -1;
        setState("carryB");
      }
    } else if (state === "carryB") {
      var b3 = curBlock();
      var pPos = blockPlacePos(b3);
      wkB.carry = k;
      b3.x = wkB.x; b3.y = wkB.y - 3;
      var arrived2 = fast || walkToward(wkB, pPos.x, w * 0.105, dt);
      if (fast) { actionPending = false; actionCd = ACTION_CD; wkB.x = pPos.x; b3.x = pPos.x; b3.y = pPos.y; emitEvent("handoff", { fast: true, blockId: b3.id }); }
      if (arrived2 || stateT > 4) setState("place");
    } else if (state === "place") {
      var b4 = curBlock();
      var pp = blockPlacePos(b4);
      var settle = clamp(stateT / 0.4, 0, 1);
      b4.x = lerp(wkB.x, pp.x, settle);
      b4.y = lerp(wkB.y - 3, pp.y, settle) - Math.sin(settle * Math.PI) * 2;
      if (stateT >= 0.4) {
        b4.x = pp.x; b4.y = pp.y;
        b4.placed = true;
        wkB.carry = -1;
        dustPuff(pp.x, pp.y + 2, 5);
        if (b4.plank) {
          var lastPier = placedOrder.length ? placedOrder[placedOrder.length - 1] : null;
          b4.supportedBy = [lastPier ? lastPier.id : "cliff", "cliff"];
          placedOrder.push(b4);
          emitEvent("plank", { blockId: b4.id, supportedBy: b4.supportedBy, span: Math.round(xR - xL) });
        } else {
          b4.supportedBy = b4.k === 0 ? "cliff" : placedOrder[placedOrder.length - 1].id;
          placedOrder.push(b4);
          emitEvent("place", { blockId: b4.id, idx: b4.k, supportedBy: b4.supportedBy });
        }
        k++;
        setState(k > 3 ? "crossWalk" : "returnA");
      }
    } else if (state === "returnA") {
      /* A 从 handoff 回土堆取下一块；B 原地等 */
      var doneA = walkToward(wkA, pileX, w * 0.15, dt);
      if (doneA || stateT > 3.2) setState("carryA");
    } else if (state === "crossWalk") {
      /* 试走：A 踩着 plank 过桥 */
      var tgt = w * 0.78;
      wkA.y = cy - 2;
      var crossed = walkToward(wkA, tgt, w * 0.09, dt);
      if (crossed || stateT > 6) {
        if (!crossDone) {
          crossDone = true;
          emitEvent("cross", { who: "A", from: "left", to: "right", bridgeOk: true });
        }
        setState("pause");
      }
    } else if (state === "pause") {
      if (stateT >= 1.6) {
        setState("dismantle");
        k = 3;
      }
    } else if (state === "dismantle") {
      /* 严格 LIFO：先 plank 后块，从顶往下拆 */
      if (placedOrder.length > 0) {
        var top = placedOrder[placedOrder.length - 1];
        var tp = blockPlacePos(top);
        var near = walkToward(wkB, top.plank ? tp.x + blockW * 0.4 : tp.x, w * 0.12, dt);
        if (near || stateT > 3) {
          placedOrder.pop();
          top.placed = false;
          top.supportedBy = null;
          top.x = pileX; top.y = cy + 1;
          emitEvent("remove", { blockId: top.id, plank: !!top.plank, remaining: placedOrder.length });
          dustPuff(tp.x, tp.y, 4);
          stateT = 0;
        }
      } else {
        walkToward(wkA, pileX, w * 0.15, dt);
        walkToward(wkB, xL - 3, w * 0.12, dt);
        if (stateT > 2.2) {
          round++;
          seed = frHash3(sessionSeed, SCENE_ID, round);
          rng = frRng(seed);
          emitEvent("roundStart", { round: round });
          buildBlocks();
          k = 0; crossDone = false;
          wkA.x = pileX; wkB.x = xL - 3; wkA.y = cy; wkB.y = cy;
          setState("carryA");
        }
      }
    }
    wkA.y = state === "crossWalk" ? cy - 2 : cy;

    for (var di = dust.length - 1; di >= 0; di--) {
      var dp = dust[di]; dp.x += dp.vx * dt; dp.y += dp.vy * dt; dp.z = Math.max(0, dp.z + dp.vz * dt); dp.vz -= 30 * dt; dp.life -= dt;
      if (dp.life <= 0) dust.splice(di, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [];
    var uScale = clamp(0.6 + cg * 0.3, 0.62, 0.95);
    /* 崖体（冰岩边）＋中间冰缝在 underlay 画 */
    entities.push({ id: "blocks:cliffL", pos: { x: xL - 5, y: cy + 1, z: 0 }, aK: 1.0, scale: uScale * 0.9, layer: "ground", parts: [{ id: "rock", model: ROCK }] });
    entities.push({ id: "blocks:cliffR", pos: { x: xR + 5, y: cy + 1, z: 0 }, aK: 1.0, scale: uScale * 0.9, layer: "ground", parts: [{ id: "rock", model: ROCK }] });
    /* 方块（pile 与已放置） */
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.placed && placedOrder.indexOf(b) === -1) continue; /* 已拆回的块画在 pile */
      entities.push({ id: "blocks:" + b.id, pos: { x: b.x, y: b.y, z: 0.2 }, aK: 1.0, scale: uScale * (b.plank ? 0.85 : 0.75), parts: [{ id: "block", model: b.model }] });
    }
    /* 工人 A/B（宽屏加持板检查员） */
    entities.push({ id: "blocks:workerA", pos: { x: wkA.x, y: wkA.y, z: 0 }, sd: V.TU(wkA.yaw, 0), ig: Math.sin(t * 8) * 0.1, aK: 1.25, scale: uScale * 0.8, parts: [{ id: "body", model: WKA }] });
    entities.push({ id: "blocks:workerB", pos: { x: wkB.x, y: wkB.y, z: 0 }, sd: V.TU(wkB.yaw, 0), ig: Math.sin(t * 8 + 1) * 0.1, aK: 1.25, scale: uScale * 0.8, parts: [{ id: "body", model: WKB }] });
    if (w >= 520) {
      entities.push({ id: "blocks:inspector", pos: { x: Math.min(w - 14, xR + 26), y: cy + 5, z: 0 }, sd: V.TU(-1, 0), ig: Math.sin(t * 2) * 0.05, aK: 1.25, scale: uScale * 0.75, parts: [{ id: "body", model: WKC }, { id: "pad", model: PAD, offset: { x: -3.4, y: 1.6, z: 2.4 }, pitch: 0.5 }] });
    }
    for (var di = 0; di < dust.length; di++) {
      var dp = dust[di];
      pParts.push({ pos: { x: dp.x, y: dp.y, z: dp.z }, bt: dp.bt * Math.max(0.8, cg), color: "#c9dcea", opacity: clamp(dp.life / dp.maxLife, 0, 1) * 0.7, shape: "pixel", layer: "actor" });
    }
    function iceUnderlay(uCtx, isDark) {
      /* 冰缝暗带 + 崖缘线 + 已放置块的支撑刻线 */
      var gapScr0 = V.SU({ x: xL, y: cy, z: 0 }), gapScr1 = V.SU({ x: xR, y: cy, z: 0 });
      uCtx.fillStyle = isDark ? "rgba(4,12,20,0.5)" : "rgba(12,30,46,0.32)";
      uCtx.fillRect(Math.round(gapScr0.x), Math.round(gapScr0.y) - 2, Math.max(2, Math.round(gapScr1.x - gapScr0.x)), Math.max(4, Math.round(h - gapScr0.y)));
      uCtx.strokeStyle = isDark ? "rgba(176,226,252,0.3)" : "rgba(42,98,142,0.35)";
      uCtx.lineWidth = 1;
      uCtx.beginPath();
      uCtx.moveTo(Math.round(gapScr0.x) - 6, Math.round(gapScr0.y));
      uCtx.lineTo(Math.round(gapScr0.x), Math.round(gapScr0.y) + 2);
      uCtx.moveTo(Math.round(gapScr1.x) + 6, Math.round(gapScr1.y));
      uCtx.lineTo(Math.round(gapScr1.x), Math.round(gapScr1.y) + 2);
      uCtx.stroke();
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
  }

  var ROCK = { id: "bl_rock", aK: 1.0, Dd: { R: "#5d4b3f", D: "#3e3229", S: "#8eb1cc" }, Le: [
    mu("SRRRRRRS", "RRDRRDRR", "RRRRRDRR", "DRRRRRRR", ".RRDDRR.", "..RRRR..")
  ], ef: { x: 4, y: 2, z: 0 } };
  var PAD = { id: "bl_pad", aK: 1.0, Dd: { C: "#f3f7fa", D: "#5d4b3f" }, Le: [mu("CCCC", "DDDD")], ef: { x: 2, y: 1, z: 0 } };

  function dispose() {
    if (disposed) return;
    disposed = true;
    blocks = []; placedOrder = []; dust = [];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w >= 520 ? 3 + blocks.length : 2 + Math.min(blocks.length, 4)); }
  };
}
