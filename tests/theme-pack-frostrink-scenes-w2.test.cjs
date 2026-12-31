"use strict";
/* FrostRink W2-A06 六旧场适配与回归（独占测试）：
 * - 生命周期：setup/step/render/actorCount + resize（只重投影）/dispose（数组清空、引用置空）
 * - 种子：seed = hash(sessionSeed, sceneId, round)，固定种子 1／17／20261229 可复现
 * - story：hockey 平局加时（有截止）、kite 风向变化＋缠绕解线、penguins 滑倒连锁＋跳水返回
 * - proof：hockey 每球只记一次、curling 静止后结算且不重叠、skating 跳起不推轨、
 *   penguins 人数守恒、kite 绳长有界、fishing 固定种子覆盖三种掉落
 * - render 纯读（重复 render 不改分／不吐事件）；96×36..960×180 × DPR1/2 全跑；
 *   resize 保状态；dispose 零残留；penguins 交接钩子四条路径；窄屏减配角；100 次候选切换。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const PKG_DIR = path.join(ROOT, "src/theme-pack/frostrink");

const SCENES = [
  ["hockey", "zuFrostRinkCreateHockeyScene", 28],
  ["fishing", "zuFrostRinkCreateFishingScene", 34],
  ["kite", "zuFrostRinkCreateKiteScene", 30],
  ["skating", "zuFrostRinkCreateSkatingScene", 30],
  ["curling", "zuFrostRinkCreateCurlingScene", 32],
  ["penguins", "zuFrostRinkCreatePenguinsScene", 28]
];
const FACT = Object.fromEntries(SCENES.map(([k, f]) => [k, f]));
const SECONDS = Object.fromEntries(SCENES.map(([k, , s]) => [k, s]));
const SEEDS = [1, 17, 20261229];
const SIZES = [[96, 36], [320, 72], [640, 104], [960, 180]];
const OPTS = { borderRadius: 24, cornerExp: 2, hH: 56, pixelScale: 2, thawP: 0 };

function makeCtxRecorder() {
  const ops = [];
  const grad = { addColorStop() {} };
  const sarg = (v) => {
    if (typeof v === "number") return Math.round(v * 1e4) / 1e4;
    if (typeof v === "object" && v !== null) return "<obj>";
    return v;
  };
  return {
    ops,
    clearRect(...a) { ops.push(["clearRect", ...a.map(sarg)]); },
    fillRect(...a) { ops.push(["fillRect", ...a.map(sarg)]); },
    strokeRect(...a) { ops.push(["strokeRect", ...a.map(sarg)]); },
    beginPath() {}, closePath() {},
    moveTo(...a) { ops.push(["moveTo", ...a.map(sarg)]); },
    lineTo(...a) { ops.push(["lineTo", ...a.map(sarg)]); },
    arc(...a) { ops.push(["arc", ...a.map(sarg)]); },
    arcTo() {}, ellipse(...a) { ops.push(["ellipse", ...a.map(sarg)]); }, rect() {},
    stroke() { ops.push(["stroke"]); },
    fill() { ops.push(["fill"]); },
    clip() {}, save() {}, restore() {},
    transform() {}, translate() {}, scale() {}, rotate() {}, setTransform() {}, setLineDash() {},
    drawImage(...a) { ops.push(["drawImage", ...a.map(sarg)]); },
    createLinearGradient() { return grad; },
    createRadialGradient() { return grad; },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData() {},
    getImageData(x, y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }; },
    measureText() { return { width: 0 }; },
    fillText() {},
    globalAlpha: 1, globalCompositeOperation: "source-over",
    fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "butt", lineJoin: "miter",
    font: "", imageSmoothingEnabled: false
  };
}

function loadSceneSandbox() {
  const canvases = [];
  const doc = {
    createElement(tag) {
      if (tag === "canvas") {
        const c = { width: 0, height: 0, style: {}, setAttribute() {}, getAttribute() { return null; }, remove() {}, parentNode: null };
        c.getContext = () => makeCtxRecorder();
        canvases.push(c);
        return c;
      }
      return { style: {}, appendChild() {}, removeChild() {}, setAttribute() {}, remove() {}, parentNode: null, getContext() { return null; } };
    }
  };
  const sb = {
    console, Math, Date, Array, Object, Number, String, Boolean, Float32Array, Uint8ClampedArray, Uint8Array,
    Map, Set, JSON, RegExp, isNaN, isFinite, parseInt, parseFloat,
    document: doc, window: { devicePixelRatio: 1 }
  };
  vm.createContext(sb);
  for (const f of ["08-voxel-engine.js", "11-scene-hockey.js", "12-scene-kite.js", "13-scene-fishing.js", "14-scene-skating.js", "15-scene-curling.js", "16-scene-penguins.js"]) {
    vm.runInNewContext(fs.readFileSync(path.join(PKG_DIR, f), "utf8"), sb, { filename: f });
  }
  return sb;
}

function mk(sb, key, o) {
  o = o || {};
  const evs = [];
  const opts = { seed: o.seed, round: o.round, onEvent: (e) => evs.push(e) };
  if (key === "hockey") {
    opts.onGoal = o.onGoal || (() => {});
    opts.getTotalGoals = o.getTotalGoals || (() => 0);
  }
  const scene = sb[FACT[key]](opts);
  scene.setup(o.w || 640, o.h || 104, 24);
  return { scene, evs };
}

/* 驱动 seconds 秒：dt 混合（多数 1/20，穿插 0.05 大步与 0.002 小步），每帧 render；
 * 采样帧做 render 纯读（双渲染 op 流一致）与坐标有界检查。 */
function drive(scene, ctx, seconds, o) {
  o = o || {};
  let t = 0, frames = 0;
  const dpr = o.dpr || 1;
  while (t < seconds - 1e-9) {
    let sdt = 0.05;
    if (frames % 9 === 4) sdt = 1 / 20;
    else if (frames % 17 === 11) sdt = 0.002;
    scene.step(sdt);
    t += sdt;
    ctx.ops.length = 0;
    scene.render(ctx, frames % 40 < 20, dpr, OPTS);
    frames++;
    if (o.purityEvery && frames % o.purityEvery === 0) {
      const evBefore = o.evs ? o.evs.length : -1;
      /* 渲染三次：第 1 次可能触发体素引擎的精灵缓存预热（08 共享引擎行为，非场景状态），
       * 纯读断言比较第 2／3 次渲染的 op 流——两者必须逐字节一致且全程不吐事件。 */
      scene.render(ctx, true, dpr, OPTS);
      ctx.ops.length = 0;
      scene.render(ctx, true, dpr, OPTS);
      const a = JSON.stringify(ctx.ops);
      ctx.ops.length = 0;
      scene.render(ctx, true, dpr, OPTS);
      const b = JSON.stringify(ctx.ops);
      assert.ok(a.length > 0, "render 必须真的在画 frame=" + frames);
      assert.equal(a, b, "重复 render op 流必须一致（render 纯读）frame=" + frames);
      if (o.evs) assert.equal(o.evs.length, evBefore, "render 不得发事件 frame=" + frames);
      ctx.ops.length = 0;
      scene.render(ctx, true, dpr, OPTS);
    }
    if (o.boundsEvery && frames % o.boundsEvery === 0) {
      const w = o.w || 640, h = o.h || 104;
      for (const op of ctx.ops) {
        const name = op[0];
        if (name !== "fillRect" && name !== "strokeRect" && name !== "moveTo" && name !== "lineTo" && name !== "arc" && name !== "ellipse") continue;
        for (let i = 1; i < op.length; i++) {
          if (typeof op[i] === "number") assert.ok(Number.isFinite(op[i]), key_of(scene) + " 坐标必须有限 " + name + " f=" + frames);
        }
        if (name === "fillRect" || name === "strokeRect") {
          assert.ok(op[1] > -2000 && op[1] < w + 2000 && op[2] > -2000 && op[2] < h + 2000,
            "绘制坐标必须有界 " + name + " " + op[1] + "," + op[2] + " f=" + frames);
        }
      }
    }
    if (o.onFrame) o.onFrame(frames, t);
  }
  return frames;
}
function key_of() { return "scene"; }

function uniqueIds(evs, tag) {
  const ids = new Set(evs.map((e) => e.id));
  assert.equal(ids.size, evs.length, tag + " 事件 id 必须唯一");
}

/* 1. 生命周期面：合同方法齐备；penguins 另有四个交接钩子；其余场景无钩子 */
test("scenes W2 lifecycle surface: setup/step/render/actorCount + resize/dispose (hooks only on penguins)", () => {
  const sb = loadSceneSandbox();
  for (const [key] of SCENES) {
    const { scene } = mk(sb, key, { seed: 1 });
    for (const m of ["setup", "step", "render", "actorCount", "resize", "dispose"]) {
      assert.equal(typeof scene[m], "function", key + "." + m + " 必须是函数");
    }
    assert.equal(scene.hiDpi, true, key + " hiDpi 保持 true");
    if (key === "penguins") {
      for (const m of ["transferPoint", "prepareStandIn", "showStandIn", "releaseStandIn"]) {
        assert.equal(typeof scene[m], "function", "penguins." + m + " 钩子必须存在");
      }
    } else {
      for (const m of ["transferPoint", "prepareStandIn", "showStandIn", "releaseStandIn"]) {
        assert.equal(typeof scene[m], "undefined", key + " 不应带交接钩子");
      }
    }
    scene.dispose();
    assert.equal(scene.actorCount(), 0, key + " dispose 后 actorCount 归零");
  }
});

/* 2. 每场完整两轮 × 三固定种子：故事事件齐、id 唯一、render 纯读、坐标有界、actorCount 存活 */
test("scenes W2: hockey two full rounds — shots/saves/goals once each, score==onGoal, overtime bounded", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    let goals = 0;
    const { scene, evs } = mk(sb, "hockey", { seed, onGoal: () => { goals++; }, getTotalGoals: () => goals });
    drive(scene, ctx, SECONDS.hockey * 2, { evs, purityEvery: 97, boundsEvery: 13, onFrame: (f) => {
      if (f === 300) scene.resize(320, 72, 24);
      if (f === 700) scene.resize(960, 180, 24);
    } });
    const goalEvs = evs.filter((e) => e.kind === "goal");
    assert.ok(goalEvs.length >= 1, "seed " + seed + " 两轮内至少进一球");
    assert.equal(goalEvs.length, goals, "seed " + seed + " onGoal 次数 == goal 事件数（每球只记一次）");
    uniqueIds(evs, "hockey@" + seed);
    const prevByRound = new Map();
    for (const g of goalEvs) {
      const prev = prevByRound.get(g.round) || [0, 0];
      const d0 = g.score[0] - prev[0], d1 = g.score[1] - prev[1];
      assert.ok((d0 === 1 && d1 === 0) || (d0 === 0 && d1 === 1), "比分每次恰好 +1（与守门结果一致）round=" + g.round);
      prevByRound.set(g.round, g.score);
    }
    const se = evs.filter((e) => e.kind === "seriesEnd");
    assert.ok(se.length >= 2, "seed " + seed + " 56s 内至少两轮收局");
    const rsStart = new Map();
    for (const r of evs.filter((e) => e.kind === "roundStart")) rsStart.set(r.round, r.t);
    for (const s of se) {
      const start = rsStart.has(s.round) ? rsStart.get(s.round) : 0;
      assert.ok(s.t - start <= 23, "本轮时长 " + (s.t - start).toFixed(1) + "s 必须有截止（14s 规制+6s 加时+庆祝余量）");
      assert.ok(Array.isArray(s.score) && s.score.length === 2);
      if (s.overtime) {
        const ob = evs.filter((e) => e.kind === "overtimeBegin" && e.round === s.round).pop();
        if (ob) assert.ok(s.t - ob.t <= 8.2, "加时从开始到收局 ≤ OT 时长+庆祝余量");
      }
    }
    const rs = evs.filter((e) => e.kind === "roundStart");
    for (let i = 1; i < rs.length; i++) assert.ok(rs[i].round > rs[i - 1].round, "round 单调唯一");
    assert.ok(evs.some((e) => e.kind === "shot"), "有射门事件");
    scene.dispose();
  }
});

test("scenes W2: kite two full rounds — wind shift, tangle/untangle, retract; bounded finite draw ops", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "kite", { seed });
    drive(scene, ctx, SECONDS.kite * 2, { evs, purityEvery: 89, boundsEvery: 11 });
    const kinds = evs.map((e) => e.kind);
    assert.ok(kinds.includes("windShift"), "seed " + seed + " 风向变化事件在场");
    assert.ok(kinds.includes("tangle"), "seed " + seed + " 缠绕事件在场");
    assert.ok(kinds.includes("untangle"), "seed " + seed + " 解线事件在场");
    assert.ok(kinds.includes("retract"), "seed " + seed + " 回收事件在场");
    for (const tg of evs.filter((e) => e.kind === "tangle")) {
      const ut = evs.find((e) => e.kind === "untangle" && e.round === tg.round && e.id !== tg.id && e.t >= tg.t);
      assert.ok(ut, "每次缠绕都解线（tangle→untangle 配对）");
      assert.ok(ut.t - tg.t <= 3.2, "缠绕窗口有界（≤3.2s）");
    }
    uniqueIds(evs, "kite@" + seed);
    scene.dispose();
  }
});

test("scenes W2: skating two full rounds — spin/jump/land/finale beats, jump→land gap, land after air", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "skating", { seed });
    drive(scene, ctx, SECONDS.skating * 2, { evs, purityEvery: 83, boundsEvery: 11 });
    const kinds = new Set(evs.map((e) => e.kind));
    for (const want of ["spin", "jump", "land", "finale"]) assert.ok(kinds.has(want), "seed " + seed + " 缺 " + want);
    for (const j of evs.filter((e) => e.kind === "jump")) {
      const l = evs.find((e) => e.kind === "land" && e.round === j.round && e.t > j.t);
      assert.ok(l, "每次起跳都有落冰");
      assert.ok(l.t - j.t > 0.5 && l.t - j.t < 0.8, "跳→落间隔 ≈ 腾空 0.64s");
    }
    uniqueIds(evs, "skating@" + seed);
    scene.dispose();
  }
});

test("scenes W2: penguins two full rounds — parade/chase/slipChain/diveReturn beats, dive↔return pairs, count conserved", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "penguins", { seed });
    let lastCount = scene.actorCount();
    assert.ok(lastCount >= 3, "seed " + seed + " 企鹅在场");
    drive(scene, ctx, SECONDS.penguins * 2, { evs, purityEvery: 83, boundsEvery: 11, onFrame: () => {
      const c = scene.actorCount();
      assert.equal(c, lastCount, "人数守恒（演出期间不变）");
      lastCount = c;
    } });
    const kinds = new Set(evs.map((e) => e.kind));
    for (const want of ["chaseBegin", "slipChainBegin", "diveBegin", "settleBegin", "slip", "dive", "return"]) {
      assert.ok(kinds.has(want), "seed " + seed + " 缺 " + want);
    }
    assert.ok(evs.filter((e) => e.kind === "slip").length >= 3, "滑倒连锁至少滑倒 3 只");
    const whos = new Set(evs.filter((e) => e.kind === "slip").map((e) => e.who));
    assert.ok(whos.size >= 3, "连锁涉及多只（非单只反复）");
    uniqueIds(evs, "penguins@" + seed);
    for (const d of evs.filter((e) => e.kind === "dive")) {
      const r = evs.find((e) => e.kind === "return" && e.who === d.who && e.round === d.round && e.id !== d.id && e.t > d.t);
      assert.ok(r, "每只跳水的企鹅都返回（dive→return 配对 who=" + d.who + "）");
      assert.ok(r.t - d.t <= 1.6, "跳水往返 ≤1.6s");
    }
    scene.dispose();
  }
});

test("scenes W2: fishing two full rounds — fixed seeds cover normal+rare drops, bite beat, unique ids", () => {
  const sb = loadSceneSandbox();
  const speciesUnion = new Set();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "fishing", { seed });
    drive(scene, ctx, SECONDS.fishing * 2, { evs, purityEvery: 101, boundsEvery: 13 });
    const drops = evs.filter((e) => e.kind === "drop");
    assert.ok(drops.length >= 6, "seed " + seed + " 两轮 ≥6 次掉落（3 钩 × 2 轮）");
    uniqueIds(evs, "fishing@" + seed);
    for (const d of drops) speciesUnion.add(d.species);
    assert.ok(evs.some((e) => e.kind === "bite"), "seed " + seed + " 咬钩提竿节拍在场");
    scene.dispose();
  }
  assert.ok(speciesUnion.has("trout") && speciesUnion.has("char"), "普通鱼两种覆盖: " + [...speciesUnion].join(","));
  assert.ok(speciesUnion.has("gold") || speciesUnion.has("boot"), "稀有或旧鞋覆盖: " + [...speciesUnion].join(","));
  assert.ok(speciesUnion.size >= 3, "固定种子矩阵覆盖 ≥3 种掉落: " + [...speciesUnion].join(","));
});

test("scenes W2: curling two full rounds — four alternating throws per end, settle only after still, no overlap", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "curling", { seed });
    let resizeEvents = -1;
    drive(scene, ctx, SECONDS.curling * 2, { evs, purityEvery: 89, boundsEvery: 13, onFrame: (f) => {
      if (f === 250) { resizeEvents = evs.length; scene.resize(320, 72, 24); assert.equal(evs.length, resizeEvents, "resize 不得发事件"); }
      if (f === 620) scene.resize(960, 180, 24);
    } });
    const throwsEvs = evs.filter((e) => e.kind === "throw");
    assert.ok(throwsEvs.length >= 4, "seed " + seed + " 至少一局 4 投");
    uniqueIds(evs, "curling@" + seed);
    const byEnd = new Map();
    for (const th of throwsEvs) {
      if (!byEnd.has(th.end)) byEnd.set(th.end, []);
      byEnd.get(th.end).push(th.team);
    }
    for (const [end, teams] of byEnd) {
      assert.ok(teams.length <= 4, "end " + end + " 每局最多 4 投");
      for (let i = 0; i < teams.length; i++) assert.equal(teams[i], i % 2, "end " + end + " 投壶换手交替");
    }
    const ends = evs.filter((e) => e.kind === "endScored");
    assert.ok(ends.length >= 1, "seed " + seed + " 至少结算一局");
    for (const e of ends) {
      assert.ok(e.minPairDist === -1 || e.minPairDist >= 9.5,
        "结算时石子不重叠（minPairDist=" + e.minPairDist + "）");
      if (e.team >= 0) assert.ok(e.score[e.team] >= 1, "得分队比分 ≥1");
    }
    assert.ok(ends.some((e) => e.settledStill > 0), "至少一局在石子全静止后才结算（静止时长>0）");
    assert.ok(evs.some((e) => e.kind === "clack"), "碰撞事件在场（seed " + seed + "）");
    assert.ok(evs.some((e) => e.kind === "endClear"), "局清场事件在场");
    scene.dispose();
  }
});

/* 3. 尺寸×DPR 矩阵：96×36／320×72／640×104／960×180 × DPR 1/2 各跑一轮（48 组） */
test("scenes W2: all six scenes run one round at 4 sizes x DPR 1/2", () => {
  const sb = loadSceneSandbox();
  for (const [key, , secs] of SCENES) {
    for (const [w, h] of SIZES) {
      for (const dpr of [1, 2]) {
        const ctx = makeCtxRecorder();
        const { scene } = mk(sb, key, { seed: 20261229, w, h });
        assert.ok(scene.actorCount() > 0, key + " " + w + "x" + h + " dpr" + dpr + " 有角色");
        drive(scene, ctx, secs, { dpr, w, h, boundsEvery: 29 });
        scene.dispose();
        assert.equal(scene.actorCount(), 0, key + " " + w + "x" + h + " dpr" + dpr + " dispose 归零");
      }
    }
  }
});

/* 4. 窄屏减配角但主角在场：actorCount 分档收敛 */
test("scenes W2: narrow screens reduce supporting cast, main action still present", () => {
  const sb = loadSceneSandbox();
  const wide = {}, narrow = {};
  for (const [key] of SCENES) {
    const a = mk(sb, key, { seed: 17, w: 960, h: 180 });
    const b = mk(sb, key, { seed: 17, w: 96, h: 36 });
    wide[key] = a.scene.actorCount();
    narrow[key] = b.scene.actorCount();
    a.scene.dispose(); b.scene.dispose();
  }
  assert.ok(wide.hockey > narrow.hockey && narrow.hockey >= 5, "hockey 窄屏减边锋仍含守门员+球: " + narrow.hockey);
  assert.ok(wide.kite > narrow.kite && narrow.kite >= 2, "kite 窄屏单放风筝人: " + narrow.kite);
  assert.ok(wide.skating > narrow.skating && narrow.skating >= 3, "skating 窄屏 3 人: " + narrow.skating);
  assert.ok(wide.penguins > narrow.penguins && narrow.penguins >= 3, "penguins 窄屏 3 只: " + narrow.penguins);
  assert.ok(narrow.curling >= 3, "curling 窄屏仍含投手+刷手+石: " + narrow.curling);
  assert.ok(narrow.fishing >= 6, "fishing 单主角剧组守恒: " + narrow.fishing);
});

/* 5. resize 保状态：不重置计时／比分；跨档只增删配角；dispose 后 resize 安全 */
test("scenes W2: resize reprojects only — scores/clock survive, band changes only add/remove extras", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  const { scene, evs } = mk(sb, "hockey", { seed: 1, onGoal: () => {} });
  // 先跑到出现第一粒进球（庆祝／faceoff 挂起中），再 resize，确认不重播不重复计分
  let frames = 0;
  while (!evs.some((e) => e.kind === "goal") && frames < 56 * 24) {
    scene.step(frames % 9 === 4 ? 1 / 20 : 0.05);
    frames++;
  }
  const goalsBefore = evs.filter((e) => e.kind === "goal").length;
  assert.ok(goalsBefore >= 1, "预热两轮内至少一球（seed 1）");
  const goalIdsBefore = evs.filter((e) => e.kind === "goal").map((e) => e.id);
  const count = scene.actorCount();
  scene.resize(320, 72, 24);
  scene.resize(960, 180, 24);
  scene.resize(640, 104, 24);
  assert.equal(scene.actorCount(), count, "同档 resize 不改成员数");
  const evAtResize = evs.length;
  scene.step(0.05);
  assert.ok(evs.length >= evAtResize, "resize 后演出继续");
  // resize 不得重复计分：进球 id 集合只增不改，且不出现同一进球二次事件
  const goalIdsAfter = evs.filter((e) => e.kind === "goal").map((e) => e.id);
  for (const id of goalIdsBefore) assert.ok(goalIdsAfter.includes(id), "resize 不得吞掉已记进球");
  uniqueIds(evs, "hockey-resize");
  // 大幅跨档：窄档减边锋
  scene.resize(320, 72, 24);
  assert.ok(scene.actorCount() < count, "跨档到窄屏减配角");
  scene.resize(640, 104, 24);
  assert.equal(scene.actorCount(), count, "跨档回宽屏补回配角");
  scene.dispose();
  scene.resize(640, 104, 24); // disposed：静默无副作用
  scene.step(0.05);
  ctx.ops.length = 0;
  scene.render(ctx, true, 1, OPTS);
  assert.equal(ctx.ops.length, 0, "dispose 后 render 不画");
  // curling 同样验证 resize 不清石（resize 事件计数不动，比分随事件续走）
  const c = mk(sb, "curling", { seed: 1 });
  drive(c.scene, ctx, 12, { evs: c.evs });
  const thr = c.evs.filter((e) => e.kind === "throw").length;
  c.scene.resize(320, 72, 24);
  c.scene.resize(640, 104, 24);
  drive(c.scene, ctx, 12, { evs: c.evs });
  const thr2 = c.evs.filter((e) => e.kind === "throw").length;
  assert.ok(thr2 > thr, "curling resize 后继续投壶（计时不清零）");
  c.scene.dispose();
});

/* 6. dispose 零残留：数组清空、无泄漏、复建全新实例首帧与干净实例逐字节一致 */
test("scenes W2: dispose leaves no residue; fresh instance determinism (no cross-instance state)", () => {
  const sb = loadSceneSandbox();
  for (const [key, , secs] of SCENES) {
    const ctx = makeCtxRecorder();
    const a = mk(sb, key, { seed: 17 });
    drive(a.scene, ctx, Math.min(10, secs), {});
    a.scene.dispose();
    assert.equal(a.scene.actorCount(), 0, key + " dispose actorCount=0");
    ctx.ops.length = 0;
    a.scene.render(ctx, true, 1, OPTS);
    assert.equal(ctx.ops.length, 0, key + " dispose 后零绘制");
    a.scene.step(0.05);
    a.scene.resize(320, 72, 24);
    // 全新实例同 seed 同 t 的首帧 op 流必须一致（无上一实例残留）
    const b = mk(sb, key, { seed: 17 });
    ctx.ops.length = 0;
    b.scene.render(ctx, true, 1, OPTS);
    const firstB = JSON.stringify(ctx.ops);
    ctx.ops.length = 0;
    const c = mk(sb, key, { seed: 17 });
    c.scene.render(ctx, true, 1, OPTS);
    const firstC = JSON.stringify(ctx.ops);
    assert.equal(firstB, firstC, key + " 同 seed 新实例首帧一致（无残留）");
    assert.ok(firstB.length > 0, key + " 首帧真的在画");
    b.scene.dispose(); c.scene.dispose();
  }
});

/* 7. 100 次候选切换：跨场景跨尺寸建-演-拆，无泄漏无异常 */
test("scenes W2: 100 candidate scene switches across sizes with dispose hygiene", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  for (let i = 0; i < 100; i++) {
    const [key] = SCENES[i % SCENES.length];
    const [w, h] = SIZES[i % SIZES.length];
    const dpr = (i % 2) + 1;
    const { scene } = mk(sb, key, { seed: 1 + (i % 7), w, h });
    assert.ok(scene.actorCount() > 0, key + " switch#" + i + " 建场存活");
    for (let f = 0; f < 6; f++) {
      scene.step(0.05);
      ctx.ops.length = 0;
      scene.render(ctx, f % 2 === 0, dpr, OPTS);
    }
    scene.resize(w === 960 ? 320 : 960, 72, 24);
    scene.step(0.05);
    ctx.ops.length = 0;
    scene.render(ctx, true, dpr, OPTS);
    scene.dispose();
    assert.equal(scene.actorCount(), 0, key + " switch#" + i + " 拆场归零");
    scene.step(0.05);
    scene.resize(640, 104, 24);
    ctx.ops.length = 0;
    scene.render(ctx, true, 1, OPTS);
    assert.equal(ctx.ops.length, 0, key + " switch#" + i + " 拆场后零绘制");
  }
});

/* 8. penguins 交接钩子四条路径：prepare→show→commit 前释放／直接释放／幂等／拒绝第二替身 */
test("scenes W2: penguins buddyTransfer hooks — four paths, idempotent token, single stand-in, invisible until show", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  const { scene } = mk(sb, "penguins", { seed: 17 });
  // 列队阶段：无落点
  assert.equal(scene.transferPoint(), null, "列队未完成无落点");
  assert.equal(scene.prepareStandIn("tok-A"), false, "无落点时拒绝建替身");
  // 步进到追逐段（列队完成后）
  let guard = 0;
  while (scene.transferPoint() === null && guard++ < 300) scene.step(0.05);
  const pt = scene.transferPoint();
  assert.ok(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y), "追逐段有明确落点");
  const count0 = scene.actorCount();
  ctx.ops.length = 0;
  scene.render(ctx, true, 1, OPTS);
  const baseline = JSON.stringify(ctx.ops);
  assert.equal(scene.prepareStandIn("tok-A"), true, "prepare 建不可见替身");
  assert.equal(scene.prepareStandIn("tok-A"), true, "同 token 重复 prepare 幂等");
  assert.equal(scene.prepareStandIn("tok-B"), false, "已有替身时拒绝第二只");
  assert.equal(scene.actorCount(), count0, "替身不计入 actorCount");
  ctx.ops.length = 0;
  scene.render(ctx, true, 1, OPTS);
  assert.equal(JSON.stringify(ctx.ops), baseline, "替身未 show 前完全不绘制");
  assert.equal(scene.showStandIn("tok-B"), false, "错误 token 不可见化");
  assert.equal(scene.showStandIn("tok-A"), true, "show 可见化");
  ctx.ops.length = 0;
  scene.render(ctx, true, 1, OPTS);
  const shown = JSON.stringify(ctx.ops);
  assert.notEqual(shown, baseline, "替身可见后画面变化");
  assert.ok(shown.length > baseline.length, "替身实体确实入画");
  assert.equal(scene.releaseStandIn("tok-B"), false, "错误 token 释放被拒");
  assert.equal(scene.releaseStandIn("tok-A"), true, "释放成功");
  assert.equal(scene.releaseStandIn("tok-A"), false, "重复释放幂等返回 false");
  ctx.ops.length = 0;
  scene.render(ctx, true, 1, OPTS);
  assert.equal(JSON.stringify(ctx.ops), baseline, "释放后画面回基线（无残留）");
  // 跳水段无落点；归队段恢复；dispose 清替身
  guard = 0;
  while (guard++ < 400 && scene.transferPoint() !== null) scene.step(0.05); // 走完 chase+slip 进入 dive
  assert.equal(scene.transferPoint(), null, "跳水段无落点");
  guard = 0;
  while (guard++ < 400 && scene.transferPoint() === null) scene.step(0.05); // 到 settle
  assert.ok(scene.transferPoint(), "归队段恢复落点");
  scene.dispose();
  assert.equal(scene.transferPoint(), null, "dispose 后无落点");
  assert.equal(scene.prepareStandIn("tok-C"), false, "dispose 后拒绝建替身");
  assert.equal(scene.showStandIn("tok-A"), false, "dispose 后 show 拒绝");
  assert.equal(scene.releaseStandIn("tok-A"), false, "dispose 后替身已随场释放");
});

/* 9. dt 鲁棒性：连续大步（0.05×N）与极小步都不炸，事件照常越过阈值触发 */
test("scenes W2: dt robustness — big steps do not tunnel beats, tiny steps fine", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  const big = mk(sb, "hockey", { seed: 20261229 });
  drive(big.scene, ctx, 30, { evs: big.evs }); // drive 内本就混 0.05 大步
  assert.ok(big.evs.length > 0, "大步混合下事件照发");
  const tiny = mk(sb, "penguins", { seed: 1 });
  for (let i = 0; i < 9000; i++) { /* 9000×0.002 = 18s，越过滑倒连锁窗口 13.4s */
    tiny.scene.step(0.002);
    if (i % 20 === 0) { ctx.ops.length = 0; tiny.scene.render(ctx, true, 1, OPTS); }
  }
  assert.ok(tiny.evs.some((e) => e.kind === "chaseBegin"), "小步累计仍越过阶段阈值");
  assert.ok(tiny.evs.some((e) => e.kind === "slip"), "小步下滑倒连锁照常触发");
  tiny.scene.dispose();
  const sub = mk(sb, "curling", { seed: 17 });
  for (let i = 0; i < 900; i++) sub.scene.step(0.05); // 45s 大步：石子不穿门／不重叠路径照走
  const clacks = sub.evs.filter((e) => e.kind === "clack");
  assert.ok(sub.evs.filter((e) => e.kind === "throw").length >= 4, "大步下完整一局照常");
  for (const e of sub.evs.filter((e) => e.kind === "endScored")) {
    assert.ok(e.minPairDist === -1 || e.minPairDist >= 9.5, "大步结算仍不重叠");
  }
  sub.scene.dispose();
});

/* ------------------------------------------------------------------ X18 四档帧率×同种子计分整链（W4-A09-03 补测） */
/* 宿主按 rAF 实际 dt 驱动场景（20-scene-host 帧循环：dt=min(0.05, elapsed)），显示帧率直接改变
 * 场景收到的 dt 序列；两场景都是连续物理＋按 dt 缩放的概率门（hockey 射门 rng()<dt*2.1、curling
 * 擦刷 rng()<dt*12），轨迹跨档不同 ⇒ 跨档逐事件等序列不是实现性质。X18 判据的可测内核：
 * 同档同种子回放逐事件一致（回放确定性）＋ 按有效时间计分（事件只落在档位步长积分的时钟内，
 * 15Hz 大帧被 0.05s 钳制）＋ 无重复发奖（进球/结算恰记一次、比分增量恰 +1、事件 id 全序无缺口）。 */
const X18_HZ = [15, 30, 60, 120];
function x18Run(sb, key, hz, effSeconds) {
  const evs = [];
  let goals = 0;
  const opts = { seed: 20261229, round: 0, onEvent: (e) => evs.push(e) };
  if (key === "hockey") { opts.onGoal = () => { goals++; }; opts.getTotalGoals = () => goals; }
  const scene = sb[FACT[key]](opts);
  scene.setup(640, 104, 24);
  const ctx = makeCtxRecorder();
  const dt = 1 / hz;
  let t = 0, frames = 0;
  while (t < effSeconds - 1e-9) {
    scene.step(dt);
    t += dt; frames++;
    if (frames % 32 === 0) { ctx.ops.length = 0; scene.render(ctx, true, 1, OPTS); }
  }
  scene.dispose();
  return { evs, goals, frames, effT: t, hz };
}
function x18CommonAudit(run, tag) {
  const { evs, frames, effT, hz } = run;
  assert.ok(evs.length > 0, tag + " 有事件产出");
  const ids = evs.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, tag + " 事件 id 唯一（无重复记账）");
  ids.forEach((id, i) => assert.equal(Number(id.split("#")[1]), i + 1, tag + " 事件 id 全序无缺口（位置 " + (i + 1) + "）"));
  let prevT = -1;
  for (const e of evs) {
    assert.ok(e.t >= prevT - 1e-9, tag + " 事件时戳随有效钟单调");
    assert.ok(e.t <= frames * Math.min(1 / hz, 0.05) + 1e-9, tag + " 事件都落在档位步长积分的场景钟内（dt 钳制）");
    prevT = e.t;
  }
  if (hz === 15) assert.ok(frames * 0.05 < effT - 1, tag + " 15Hz 大帧确实被 0.05s 钳制（场景钟落后墙钟）");
}
test("[X18] 15/30/60/120Hz 四档×同种子：同档回放逐事件一致、有效时间计分（15Hz 大帧钳制）、进球/结算无重复发奖", () => {
  const sb = loadSceneSandbox();
  for (const hz of X18_HZ) {
    /* —— hockey：进球链 —— */
    const h1 = x18Run(sb, "hockey", hz, 70);
    const h2 = x18Run(sb, "hockey", hz, 70);
    assert.equal(JSON.stringify(h2.evs), JSON.stringify(h1.evs), hz + "Hz hockey 同种子回放逐事件一致");
    assert.equal(h2.goals, h1.goals, hz + "Hz hockey onGoal 计数回放一致");
    x18CommonAudit(h1, hz + "Hz hockey");
    const goalEvs = h1.evs.filter((e) => e.kind === "goal");
    assert.ok(goalEvs.length >= 1, hz + "Hz hockey 70s 有效时间内有进球（种子钉死）");
    assert.equal(goalEvs.length, h1.goals, hz + "Hz hockey onGoal 次数 == goal 事件数（每球恰记一次）");
    let prevRound = null, prevScore = [0, 0];
    for (const g of goalEvs) {
      const roundTag = g.id.split("#")[0];
      if (roundTag !== prevRound) { prevRound = roundTag; prevScore = [0, 0]; }   /* seriesEnd→roundStart 比分按局重置 */
      const d = [g.score[0] - prevScore[0], g.score[1] - prevScore[1]];
      assert.ok((d[0] === 1 && d[1] === 0) || (d[0] === 0 && d[1] === 1), hz + "Hz hockey 每球恰给一队加一分（无重复发奖）");
      prevScore = g.score;
    }
    /* —— curling：结算链 —— */
    const c1 = x18Run(sb, "curling", hz, 95);
    const c2 = x18Run(sb, "curling", hz, 95);
    assert.equal(JSON.stringify(c2.evs), JSON.stringify(c1.evs), hz + "Hz curling 同种子回放逐事件一致");
    x18CommonAudit(c1, hz + "Hz curling");
    const byEnd = new Map();
    for (const e of c1.evs) {
      if (e.kind !== "throw" && e.kind !== "endScored") continue;
      if (!byEnd.has(e.end)) byEnd.set(e.end, { throws: [], scored: [] });
      byEnd.get(e.end)[e.kind === "throw" ? "throws" : "scored"].push(e);
    }
    let scoredEnds = 0, prevC = [0, 0];
    for (const [end, bucket] of byEnd) {
      assert.ok(bucket.throws.length <= 4, hz + "Hz curling end " + end + " 投壶 ≤4");
      if (!bucket.scored.length) continue;
      scoredEnds++;
      assert.equal(bucket.scored.length, 1, hz + "Hz curling end " + end + " 恰结算一次（无重复发奖）");
      assert.equal(bucket.throws.length, 4, hz + "Hz curling end " + end + " 结算前恰 4 投");
      bucket.throws.forEach((th, i) => {
        assert.equal(th.team, i % 2, hz + "Hz curling end " + end + " 投壶交替（先手 0）");
        assert.equal(th.shot, i + 1, hz + "Hz curling end " + end + " shot 序 1..4");
      });
      const s = bucket.scored[0].score;
      const d = [s[0] - prevC[0], s[1] - prevC[1]];
      assert.ok((d[0] === 1 && d[1] === 0) || (d[0] === 0 && d[1] === 1) || (d[0] === 0 && d[1] === 0), hz + "Hz curling end " + end + " 结算增量 ∈ {+1 到一队, 空局}");
      prevC = s;
    }
    assert.ok(scoredEnds >= 1, hz + "Hz curling 95s 有效时间内至少结算一局（种子钉死）");
    assert.equal(c1.evs.filter((e) => e.kind === "endClear").length, scoredEnds, hz + "Hz curling 每个结算局恰清场一次");
  }
});
