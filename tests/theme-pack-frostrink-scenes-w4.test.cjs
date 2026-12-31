"use strict";
/* FrostRink W4-A06 八新场（独占测试）：
 * - 场景合同面：setup/step/render/actorCount + resize/dispose + requestAction/cancelAction；
 *   setWind 仅 camp/train；buddyTransfer 钩子仅 delivery（与 penguins 同签名）
 * - 逐项 catalog proof（断言钉死）：
 *   delivery  包裹单一所有者＋错过重试（miss 后 attempt=2 才允许 deliver 盖章）
 *   racing    依检查点顺序计圈（cp1→cp2→cp3→lap 每车独立可复算）＋侧滑可回正（drift→grip ≤3.5s）
 *   snowfight 同次投掷只记一次（throwId 唯一、每球 ≤1 hit）＋回合清场（roundClear）
 *   train     弧长采样保持车厢间距（spacing 事件弧差恒 = gap、弦距不换位）＋到站顺序
 *   repair    裂口局部缩小（patch len 轮内严格递减、末次 ≤ len0*0.4）＋不触真实输入（结构测试）
 *   camp      风向影响烟迹（setWind ±0.9 → census.meanVx 变号）＋粒子不累积（count ≤ cap）
 *   bearfish  不用鱼竿，只有爪与鱼影重叠才捕获（pounce 事件 angDiff 可复算 overlap；catch ⊆ caught）
 *   blocks    方块有支撑（supportedBy ∈ cliff|更早方块；拆桥 LIFO）＋不读取真实代码（沙箱结构）
 * - 固定种子 1/17/20261229；每场完整两轮＋100 次候选切换；四尺寸×DPR1/2；
 *   resize 保状态；dispose 零残留；render 纯读（同帧 2/3 次渲染逐字节一致）；动作去抖/可取消。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const PKG_DIR = path.join(ROOT, "src/theme-pack/frostrink");

const SCENES = [
  ["delivery", "zuFrostRinkCreateDeliveryScene", 28],
  ["racing", "zuFrostRinkCreateRacingScene", 36],
  ["snowfight", "zuFrostRinkCreateSnowfightScene", 32],
  ["train", "zuFrostRinkCreateTrainScene", 34],
  ["repair", "zuFrostRinkCreateRepairScene", 30],
  ["camp", "zuFrostRinkCreateCampScene", 36],
  ["bearfish", "zuFrostRinkCreateBearfishScene", 32],
  ["blocks", "zuFrostRinkCreateBlocksScene", 30]
];
const FACT = Object.fromEntries(SCENES.map(([k, f]) => [k, f]));
const SECONDS = Object.fromEntries(SCENES.map(([k, , s]) => [k, s]));
const SEEDS = [1, 17, 20261229];
const SIZES = [[96, 36], [320, 72], [640, 104], [960, 180]];
const OPTS = { borderRadius: 24, cornerExp: 2, hH: 56, pixelScale: 2, thawP: 0 };
const ACTIONS = {
  delivery: "express", racing: "launch", snowfight: "throw", train: "whistle",
  repair: "patch", camp: "stoke", bearfish: "pounce", blocks: "handBlock"
};
const ACTION_EVENTS = {
  delivery: "action", racing: "action", snowfight: "throw", train: "whistle",
  repair: "patch", camp: "action", bearfish: "pounce", blocks: "handoff"
};
/* 动作触发最长等待（秒）：覆盖该场最近的「下一个有效时点」 */
const ACTION_WAIT = {
  delivery: 12, racing: 8, snowfight: 11, train: 5, repair: 12, camp: 13, bearfish: 3, blocks: 4
};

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
  const createdTags = [];
  const doc = {
    createElement(tag) {
      createdTags.push(String(tag));
      if (tag === "canvas") {
        const c = { width: 0, height: 0, style: {}, setAttribute() {}, getAttribute() { return null; }, remove() {}, parentNode: null };
        c.getContext = () => makeCtxRecorder();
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
  for (const f of ["08-voxel-engine.js", "18-scene-delivery.js", "19-scene-racing.js", "26-scene-snowfight.js", "27-scene-train.js", "28-scene-repair.js", "29-scene-camp.js", "30-scene-bearfish.js", "31-scene-blocks.js"]) {
    vm.runInContext(fs.readFileSync(path.join(PKG_DIR, f), "utf8"), sb, { filename: f });
  }
  sb.__createdTags = createdTags;
  return sb;
}

function mk(sb, key, o) {
  o = o || {};
  const evs = [];
  const scene = sb[FACT[key]]({ seed: o.seed, round: o.round, onEvent: (e) => evs.push(e) });
  scene.setup(o.w || 640, o.h || 104, 24);
  return { scene, evs };
}

/* 驱动 seconds 秒：dt 混合（0.05 大步为主，穿插 1/20 与 0.002），每帧 render；
 * 采样帧做 render 纯读（2/3 次渲染 op 流一致）与坐标有界检查。 */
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
      /* 第 1 次渲染可能预热体素引擎精灵缓存（08 共享引擎行为），比较第 2/3 次 */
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
          if (typeof op[i] === "number") assert.ok(Number.isFinite(op[i]), "坐标必须有限 " + name + " f=" + frames);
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

function uniqueIds(evs, tag) {
  const ids = new Set(evs.map((e) => e.id));
  assert.equal(ids.size, evs.length, tag + " 事件 id 必须唯一");
}
function byRound(evs, round) { return evs.filter((e) => e.round === round); }

/* 1. 合同面：方法齐备；可选能力只在约定场景出现 */
test("scenes W4 lifecycle surface: contract methods, requestAction/cancelAction, setWind only camp+train, hooks only delivery", () => {
  const sb = loadSceneSandbox();
  for (const [key] of SCENES) {
    const { scene } = mk(sb, key, { seed: 1 });
    for (const m of ["setup", "step", "render", "actorCount", "resize", "dispose", "requestAction", "cancelAction"]) {
      assert.equal(typeof scene[m], "function", key + "." + m + " 必须是函数");
    }
    assert.equal(scene.hiDpi, true, key + " hiDpi 保持 true");
    assert.equal(typeof scene.setWind, key === "camp" || key === "train" ? "function" : "undefined", key + " setWind 归属");
    if (key === "delivery") {
      for (const m of ["transferPoint", "prepareStandIn", "showStandIn", "releaseStandIn"]) {
        assert.equal(typeof scene[m], "function", "delivery." + m + " 交接钩子必须存在");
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

/* 2. delivery：两轮 × 3 种子 —— 包裹单一所有者、错过重试、交付盖章 */
test("scenes W4 delivery: single-owner package chain, miss->retry(attempt 2)->deliver stamp, dodge beats", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "delivery", { seed });
    drive(scene, ctx, SECONDS.delivery * 2 + 8, { evs, purityEvery: 113, boundsEvery: 17, onFrame: (f) => {
      if (f === 300) scene.resize(320, 72, 24);
      if (f === 700) scene.resize(960, 180, 24);
    } });
    uniqueIds(evs, "delivery@" + seed);
    const rs = evs.filter((e) => e.kind === "roundStart");
    assert.ok(rs.length >= 2, "seed " + seed + " 至少完整两轮");
    /* 只对「已收官」的轮断言（存在 deliver 的轮） */
    const done = [];
    for (let r = 0; r < rs.length; r++) if (byRound(evs, r).some((e) => e.kind === "deliver")) done.push(r);
    assert.ok(done.length >= 2, "seed " + seed + " 至少两轮完整交付");
    for (const r of done) {
      const revs = byRound(evs, r);
      const pickups = revs.filter((e) => e.kind === "pickup");
      const drops = revs.filter((e) => e.kind === "drop");
      const miss = revs.filter((e) => e.kind === "miss");
      const deliver = revs.filter((e) => e.kind === "deliver");
      assert.equal(pickups.length, 2, "r" + r + " 恰两次取包（首次＋重试）");
      assert.equal(pickups[0].attempt, 1, "r" + r + " 首取 attempt=1");
      assert.equal(pickups[1].attempt, 2, "r" + r + " 重取 attempt=2");
      assert.ok(drops.length === 1 && miss.length === 1, "r" + r + " 滑倒掉包且判 miss 一次");
      assert.equal(deliver.length, 1, "r" + r + " 恰一次交付盖章");
      assert.equal(deliver[0].attempt, 2, "r" + r + " 只有重试_attempt2 允许盖章（错过重试）");
      /* 所有者链：depot→courier→ground→depot→courier→delivered，无分叉（单一所有者） */
      assert.equal(pickups[0].owner, "courier", "r" + r + " pickup.owner");
      assert.equal(drops[0].owner, "ground", "r" + r + " drop.owner");
      assert.equal(miss[0].owner, "depot", "r" + r + " miss.owner（退回仓库）");
      assert.equal(deliver[0].owner, "delivered", "r" + r + " deliver.owner");
      assert.ok(deliver[0].stamp === true, "r" + r + " 盖章标记");
      /* 事件时序：pickup1 < drop < miss < pickup2 < deliver */
      const seq = [pickups[0].id, drops[0].id, miss[0].id, pickups[1].id, deliver[0].id];
      const idx = seq.map((id) => evs.findIndex((e) => e.id === id));
      for (let i = 1; i < idx.length; i++) assert.ok(idx[i] > idx[i - 1], "r" + r + " 事件链顺序 pickup<drop<miss<pickup<deliver");
      assert.ok(revs.some((e) => e.kind === "dodge"), "r" + r + " 有避开冰洞拍");
    }
    scene.dispose();
  }
});

/* 2b. delivery 交接钩子四条路径（与 penguins 同签名；落点＝仓库门口） */
test("scenes W4 delivery: buddyTransfer hooks — four paths, idempotent token, single stand-in at depot door", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  const { scene } = mk(sb, "delivery", { seed: 17 });
  /* pickup 段：courier 在门口，无落点 */
  assert.equal(scene.transferPoint(), null, "pickup 段无落点");
  assert.equal(scene.prepareStandIn("tok-A"), false, "无落点时拒绝建替身");
  /* 步进到 travel 段（取包完成、courier 离台） */
  let guard = 0;
  while (scene.transferPoint() === null && guard++ < 200) scene.step(0.05);
  const pt = scene.transferPoint();
  assert.ok(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y), "travel 段仓库门口有落点");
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
  /* slip→retry→pickup 段无落点；再入 travel 恢复；dispose 清替身 */
  guard = 0;
  while (guard++ < 400 && scene.transferPoint() !== null) scene.step(0.05); /* slip 结束进 retry */
  assert.equal(scene.transferPoint(), null, "retry/pickup 段（courier 回门口）无落点");
  guard = 0;
  while (guard++ < 400 && scene.transferPoint() === null) scene.step(0.05); /* 再次离台 */
  assert.ok(scene.transferPoint(), "再次 travel 恢复落点");
  scene.dispose();
  assert.equal(scene.transferPoint(), null, "dispose 后无落点");
  assert.equal(scene.prepareStandIn("tok-C"), false, "dispose 后拒绝建替身");
  assert.equal(scene.showStandIn("tok-A"), false, "dispose 后 show 拒绝");
  assert.equal(scene.releaseStandIn("tok-A"), false, "dispose 后替身已随场释放");
});

/* 3. racing：检查点顺序计圈、侧滑回正、超车与冲线领奖 */
test("scenes W4 racing: per-car checkpoint order before laps, drift->grip recovery, overtake, finish/podium", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "racing", { seed });
    drive(scene, ctx, SECONDS.racing * 2 + 2, { evs, purityEvery: 127, boundsEvery: 19 });
    uniqueIds(evs, "racing@" + seed);
    const finishes = evs.filter((e) => e.kind === "finish");
    assert.ok(finishes.length >= 2, "seed " + seed + " 两轮两次冲线");
    for (const fin of finishes) {
      assert.ok(Array.isArray(fin.order) && fin.order.length === 3, "冲线名次三元");
      const pod = evs.find((e) => e.kind === "podium" && e.round === fin.round);
      assert.ok(pod, "每轮冲线后领奖");
      assert.deepEqual(pod.order, fin.order, "领奖席名次与冲线一致");
    }
    /* 每车事件流（按轮分组）：cp 序必须 1→2→3 后才允许 lap（依检查点顺序计圈）；
     * 冲线旗后车辆减速滑行，未过线的半圈顺延到下一轮重置（round 边界允许重置） */
    for (const car of [0, 1, 2]) {
      const stream = evs.filter((e) => (e.kind === "checkpoint" || e.kind === "lap") && e.car === car);
      let expect = 1, curRound = stream.length ? stream[0].round : -1;
      for (const e of stream) {
        if (e.round !== curRound) { curRound = e.round; expect = 1; }
        if (e.kind === "checkpoint") {
          assert.equal(e.cp, expect, "car " + car + " r" + e.round + " 检查点必须按序（expect " + expect + " got " + e.cp + "）");
          expect = (e.cp + 1) % 4;
        } else {
          assert.equal(expect, 0, "car " + car + " r" + e.round + " 只有 cp3 之后才允许计圈");
          assert.equal(e.orderOk, true, "lap.orderOk 钉住");
          expect = 1;
        }
      }
      const laps = evs.filter((e) => e.kind === "lap" && e.car === car);
      assert.ok(laps.length >= 2, "car " + car + " 两轮 ≥2 圈");
    }
    /* 侧滑可回正：drift 后 grip ≤3.5s；偏移不出半宽 */
    for (const d of evs.filter((e) => e.kind === "drift")) {
      assert.ok(Math.abs(d.off) <= d.hw * 0.96, "drift 偏移不出赛道半宽");
      const g = evs.find((e) => e.kind === "grip" && e.round === d.round && e.car === d.car && e.id !== d.id && e.t > d.t);
      assert.ok(g, "drift(car " + d.car + " r" + d.round + ") 后必须回正");
      assert.ok(g.t - d.t <= 3.5, "回正窗口 ≤3.5s（实际 " + (g.t - d.t).toFixed(2) + "s）");
    }
    assert.ok(evs.some((e) => e.kind === "overtake"), "seed " + seed + " 有超车拍");
    assert.ok(evs.some((e) => e.kind === "start"), "发车拍在场");
    scene.dispose();
  }
});

/* 4. snowfight：同次投掷只记一次、回合清场 */
test("scenes W4 snowfight: one hit per throwId max, roundClear per round, supply handshake beats", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "snowfight", { seed });
    drive(scene, ctx, SECONDS.snowfight * 2 + 2, { evs, purityEvery: 109, boundsEvery: 17 });
    uniqueIds(evs, "snowfight@" + seed);
    const throws_ = evs.filter((e) => e.kind === "throw");
    const hits = evs.filter((e) => e.kind === "hit");
    assert.ok(throws_.length >= 8, "seed " + seed + " 两轮 ≥8 投");
    const ids = new Set(throws_.map((e) => e.throwId));
    assert.equal(ids.size, throws_.length, "throwId 全场唯一");
    const hitIds = hits.map((e) => e.throwId);
    assert.equal(new Set(hitIds).size, hitIds.length, "同次投掷只记一次（hit throwId 不重复）");
    for (const h of hitIds) assert.ok(ids.has(h), "hit 的 throwId 必须来自真实投掷");
    assert.ok(hits.some((h) => h.target === "wall") && hits.some((h) => h.target !== "wall"), "墙/人/地命中分布非单一");
    const clears = evs.filter((e) => e.kind === "roundClear");
    assert.ok(clears.length >= 2, "两轮各有回合清场");
    for (const c of clears) assert.equal(c.balls, 0, "清场后无余球");
    for (const [key, kind] of [["fortUp", "fortUp"], ["handshake", "handshake"], ["restock", "restock"]]) {
      assert.ok(evs.filter((e) => e.kind === kind).length >= 2, kind + " 每轮在场");
    }
    scene.dispose();
  }
});

/* 5. train：弧长采样保持车厢间距与到站顺序 */
test("scenes W4 train: arc-length spacing invariant (unitArcs diff == gap), station order per round", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "train", { seed });
    drive(scene, ctx, SECONDS.train * 2 + 2, { evs, purityEvery: 131, boundsEvery: 19, onFrame: (f) => {
      if (f === 400) scene.resize(320, 72, 24);
    } });
    uniqueIds(evs, "train@" + seed);
    const spacing = evs.filter((e) => e.kind === "spacing");
    assert.ok(spacing.length >= 2, "seed " + seed + " 每轮一次 spacing");
    for (const sp of spacing) {
      const arcs = sp.unitArcs;
      assert.ok(arcs.length >= 2, "spacing 至少机车＋一节车厢");
      for (let i = 1; i < arcs.length; i++) {
        const d = arcs[i - 1] - arcs[i];
        assert.ok(Math.abs(d - sp.gap) < 1e-3, "车厢弧位差恒等于 gap（" + d.toFixed(4) + " vs " + sp.gap + "）");
        const p0 = sp.chords[i - 1], p1 = sp.chords[i];
        const chord = Math.hypot(p0.x - p1.x, p0.y - p1.y);
        assert.ok(chord <= sp.gap * 1.2 + 0.5, "弦距 ≤ 弧距（不换位、不拉伸）");
        assert.ok(chord >= Math.min(6, sp.gap * 0.4), "弦距 > 0（车厢分离）");
      }
      assert.ok(sp.speed > 0, "行驶中采样（speed>0）");
    }
    /* 到站顺序：每轮恰好一次 arrive，且 unload/board 依次跟随 */
    const arrives = evs.filter((e) => e.kind === "arrive");
    assert.ok(arrives.length >= 2, "两轮两次进站");
    let prevRound = -1;
    for (const a of arrives) {
      assert.ok(a.round > prevRound, "到站按轮次单调（到站顺序稳定）");
      prevRound = a.round;
      assert.equal(a.station, "west", "同一车站");
      const r = byRound(evs, a.round);
      const unload = r.find((e) => e.kind === "unload");
      const board = r.find((e) => e.kind === "board");
      const wh = r.find((e) => e.kind === "whistle" && e.reason === "dwell");
      assert.ok(unload && board && wh, "r" + a.round + " unload/board/whistle 依次在场");
      const idx = (e) => evs.findIndex((x) => x.id === e.id);
      assert.ok(idx(a) < idx(unload) && idx(unload) < idx(board) && idx(board) < idx(wh), "r" + a.round + " 停站事件顺序 arrive<unload<board<whistle");
    }
    scene.dispose();
  }
});

/* 6. repair：裂口局部缩小（patch 单调递减、末次 ≤40% len0） */
test("scenes W4 repair: crack shrinks monotonically, final <= 40% of first sight, cones and polish beats", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "repair", { seed });
    drive(scene, ctx, SECONDS.repair * 2 + 2, { evs, purityEvery: 101, boundsEvery: 17 });
    uniqueIds(evs, "repair@" + seed);
    const spots = evs.filter((e) => e.kind === "spot");
    assert.ok(spots.length >= 2, "seed " + seed + " 每轮发现裂缝");
    /* 只断言已修完（polish 在场）的轮 */
    const done = spots.filter((sp) => byRound(evs, sp.round).some((e) => e.kind === "polish"));
    assert.ok(done.length >= 2, "seed " + seed + " 至少两轮完整施工");
    for (const sp of done) {
      const patches = byRound(evs, sp.round).filter((e) => e.kind === "patch");
      assert.ok(patches.length >= 3, "r" + sp.round + " ≥3 次铺冰推进");
      let prev = sp.len0;
      for (const p of patches) {
        assert.ok(p.len < prev, "r" + sp.round + " 剩余裂长严格递减（" + prev + " -> " + p.len + "）");
        prev = p.len;
      }
      assert.ok(patches[patches.length - 1].len <= sp.len0 * 0.4, "r" + sp.round + " 末次 ≤ len0*40%（" + patches[patches.length - 1].len + " vs " + sp.len0 + "）");
      const cones = byRound(evs, sp.round).filter((e) => e.kind === "cone");
      assert.ok(cones.length >= 2, "r" + sp.round + " 两端放锥");
      const uncones = byRound(evs, sp.round).filter((e) => e.kind === "uncone");
      assert.ok(uncones.length >= 2, "r" + sp.round + " 撤场收锥");
      assert.ok(byRound(evs, sp.round).some((e) => e.kind === "polish"), "r" + sp.round + " 抛光拍在场");
    }
    scene.dispose();
  }
});

/* 7. camp：风向影响烟迹（census.meanVx 随 setWind 变号）＋粒子不累积 */
test("scenes W4 camp: wind flips smoke drift (census meanVx), particle count capped, story beats", () => {
  const sb = loadSceneSandbox();
  for (const dir of [-0.9, 0.9]) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "camp", { seed: 17 });
    scene.setWind(dir);
    drive(scene, ctx, SECONDS.camp * 1 + 3, { evs, purityEvery: 97, boundsEvery: 19 });
    const census = evs.filter((e) => e.kind === "census");
    assert.ok(census.length >= 3, "wind " + dir + " 烟迹普查在场");
    for (const c of census) assert.ok(c.count <= c.cap, "烟粒数不累积（" + c.count + " ≤ " + c.cap + "）");
    const hit = census.some((c) => dir < 0 ? c.meanVx < -3 : c.meanVx > 3);
    assert.ok(hit, "wind " + dir + " 烟迹平均速度随风向（meanVx " + census.map((c) => c.meanVx).join(",") + "）");
    for (const kind of ["tentUp", "ignite", "aurora", "packUp"]) assert.ok(evs.some((e) => e.kind === kind), kind + " 拍在场");
    scene.dispose();
  }
  /* 平风对照：不设风时 meanVx 明显小于强风情形 */
  const ctx = makeCtxRecorder();
  const { scene, evs } = mk(sb, "camp", { seed: 17 });
  drive(scene, ctx, SECONDS.camp * 1 + 3, { evs });
  const census = evs.filter((e) => e.kind === "census");
  assert.ok(census.every((c) => Math.abs(c.meanVx) < 8), "无风时烟迹不整体漂移");
  scene.dispose();
});

/* 8. bearfish：不用鱼竿，只有爪与鱼影重叠才能捕获 */
test("scenes W4 bearfish: paw-overlap-only catch (angDiff recomputable), first pounce miss then catch, share", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "bearfish", { seed });
    drive(scene, ctx, SECONDS.bearfish * 2 + 2, { evs, purityEvery: 107, boundsEvery: 19 });
    uniqueIds(evs, "bearfish@" + seed);
    for (let r = 0; r < 2; r++) {
      const pounces = byRound(evs, r).filter((e) => e.kind === "pounce");
      assert.ok(pounces.length >= 2, "seed " + seed + " r" + r + " 至少两次伸爪（扑空→命中）");
      for (const p of pounces) {
        /* overlap 与角差一一对应（|angDiff| < 0.55 才算重叠） */
        const expect = p.angDiff < 0.55;
        assert.equal(p.overlap, expect, "r" + r + " overlap 必须等于角差判定（" + p.angDiff + "）");
        const raw = (p.tipAngle - p.fishAngle) % (Math.PI * 2);
        const recomp = Math.abs((raw + Math.PI * 3) % (Math.PI * 2) - Math.PI);
        assert.ok(Math.abs(recomp - p.angDiff) < 0.01, "r" + r + " angDiff 可由 tipAngle/fishAngle 复算");
      }
      const caught = pounces.filter((p) => p.caught);
      assert.equal(caught.length, 1, "r" + r + " 恰一次捕获");
      assert.equal(caught[0].overlap, true, "捕获必须发生在重叠时");
      const catches = byRound(evs, r).filter((e) => e.kind === "catch");
      assert.equal(catches.length, 1, "r" + r + " 恰一条 catch 事件");
      const idxP = evs.findIndex((e) => e.id === caught[0].id);
      const idxC = evs.findIndex((e) => e.id === catches[0].id);
      assert.ok(idxP < idxC, "catch 紧随其捕获扑击");
      assert.ok(byRound(evs, r).some((e) => e.kind === "share"), "r" + r + " 分享拍在场");
      /* 第一扑（主动作前）必扑空：story 铺垫→主动作 */
      const first = pounces[0];
      assert.equal(first.caught, false, "r" + r + " 首扑扑空");
    }
    scene.dispose();
  }
});

/* 9. blocks：方块有支撑（supportedBy 链）＋拆桥 LIFO＋不读取真实代码（结构性） */
test("scenes W4 blocks: support chain (cliff or earlier block), plank last on, LIFO dismantle, cross after bridge", () => {
  const sb = loadSceneSandbox();
  for (const seed of SEEDS) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, "blocks", { seed });
    drive(scene, ctx, SECONDS.blocks * 2 + 4, { evs, purityEvery: 113, boundsEvery: 19 });
    uniqueIds(evs, "blocks@" + seed);
    const rounds = evs.filter((e) => e.kind === "roundStart");
    assert.ok(rounds.length >= 2, "seed " + seed + " 至少完整两轮");
    /* 只断言已拆完（4 次 remove）的轮 */
    const doneRounds = [];
    for (let r = 0; r < rounds.length; r++) {
      if (byRound(evs, r).filter((e) => e.kind === "remove").length >= 4) doneRounds.push(r);
    }
    assert.ok(doneRounds.length >= 2, "seed " + seed + " 至少两轮完整搭拆");
    for (const r of doneRounds) {
      const places = byRound(evs, r).filter((e) => e.kind === "place");
      const planks = byRound(evs, r).filter((e) => e.kind === "plank");
      const removes = byRound(evs, r).filter((e) => e.kind === "remove");
      assert.equal(places.length, 3, "r" + r + " 三块桥墩");
      assert.equal(planks.length, 1, "r" + r + " 一块桥板最后搭");
      /* 支撑链：place 的 supportedBy ∈ {cliff, 更早放置的 blockId} */
      const placedIds = [];
      for (const p of places) {
        assert.ok(p.supportedBy === "cliff" || placedIds.includes(p.supportedBy), "r" + r + " " + p.blockId + " 支撑合法（" + p.supportedBy + "）");
        placedIds.push(p.blockId);
      }
      const pl = planks[0];
      assert.ok(Array.isArray(pl.supportedBy) && pl.supportedBy.length === 2, "r" + r + " 桥板双支撑");
      for (const sup of pl.supportedBy) {
        assert.ok(sup === "cliff" || placedIds.includes(sup), "r" + r + " 桥板支撑合法（" + sup + "）");
      }
      placedIds.push(pl.blockId);
      /* 试走在成桥之后 */
      const cross = byRound(evs, r).find((e) => e.kind === "cross");
      assert.ok(cross, "r" + r + " 试走拍在场");
      assert.equal(cross.bridgeOk, true, "试走成功");
      const idxPlank = evs.findIndex((e) => e.id === pl.id);
      const idxCross = evs.findIndex((e) => e.id === cross.id);
      assert.ok(idxPlank < idxCross, "r" + r + " 先搭板后试走");
      /* LIFO：remove 顺序 == 放置逆序 */
      assert.equal(removes.length, placedIds.length, "r" + r + " 全部拆回");
      for (let i = 0; i < removes.length; i++) {
        const expect = placedIds[placedIds.length - 1 - i];
        assert.equal(removes[i].blockId, expect, "r" + r + " 拆桥严格 LIFO（#" + i + " " + removes[i].blockId + " != " + expect + "）");
      }
      assert.ok(removes[0].plank === true, "r" + r + " 先拆桥板");
    }
    scene.dispose();
  }
});

/* 10. 尺寸×DPR 矩阵：8 场 × 4 尺寸 × DPR1/2 各跑一轮（64 组） */
test("scenes W4: all eight scenes run one round at 4 sizes x DPR 1/2 (64 combos)", () => {
  const sb = loadSceneSandbox();
  for (const [key, , secs] of SCENES) {
    for (const [w, h] of SIZES) {
      for (const dpr of [1, 2]) {
        const ctx = makeCtxRecorder();
        const { scene } = mk(sb, key, { seed: 20261229, w, h });
        assert.ok(scene.actorCount() > 0, key + " " + w + "x" + h + " dpr" + dpr + " 有角色");
        drive(scene, ctx, secs + 1, { dpr, w, h, boundsEvery: 37 });
        scene.dispose();
        assert.equal(scene.actorCount(), 0, key + " " + w + "x" + h + " dpr" + dpr + " dispose 归零");
      }
    }
  }
});

/* 11. 窄屏减配角但主角在场：actorCount 分档收敛 */
test("scenes W4: narrow screens reduce supporting cast, main action still present", () => {
  const sb = loadSceneSandbox();
  const wide = {}, narrow = {};
  for (const [key] of SCENES) {
    const a = mk(sb, key, { seed: 17, w: 960, h: 180 });
    const b = mk(sb, key, { seed: 17, w: 96, h: 36 });
    wide[key] = a.scene.actorCount();
    narrow[key] = b.scene.actorCount();
    a.scene.dispose(); b.scene.dispose();
  }
  for (const [key] of SCENES) {
    assert.ok(wide[key] > narrow[key], key + " 宽屏配角更多（" + wide[key] + " > " + narrow[key] + "）");
    assert.ok(narrow[key] >= 3, key + " 窄屏仍保留主角阵容（" + narrow[key] + "）");
  }
});

/* 12. resize 保状态：进度/所有权/圈数/比分不动，只重投影 */
test("scenes W4: resize reprojects only — delivery chain, train spacing, blocks support survive", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  /* delivery：resize 前后 owner 链延续、无重复事件 id */
  const d = mk(sb, "delivery", { seed: 1 });
  drive(d.scene, ctx, 12, { evs: d.evs });
  const dIds = d.evs.map((e) => e.id);
  d.scene.resize(320, 72, 24);
  d.scene.resize(960, 180, 24);
  drive(d.scene, ctx, 20, { evs: d.evs });
  const dIds2 = d.evs.map((e) => e.id);
  assert.ok(new Set(dIds2).size === dIds2.length, "delivery resize 无重复事件 id");
  for (const id of dIds) assert.ok(dIds2.includes(id), "resize 不吞已有事件");
  assert.ok(d.evs.some((e) => e.kind === "deliver"), "resize 后照常交付");
  d.scene.dispose();
  /* train：resize 后 spacing 差仍恒等 gap，到站顺序继续 */
  const tr = mk(sb, "train", { seed: 17 });
  drive(tr.scene, ctx, 36, { evs: tr.evs });
  tr.scene.resize(960, 180, 24);
  drive(tr.scene, ctx, 36, { evs: tr.evs });
  const sp2 = tr.evs.filter((e) => e.kind === "spacing");
  assert.ok(sp2.length >= 2, "train resize 前后均有 spacing");
  for (const sp of sp2) {
    for (let i = 1; i < sp.unitArcs.length; i++) {
      assert.ok(Math.abs((sp.unitArcs[i - 1] - sp.unitArcs[i]) - sp.gap) < 1e-3, "resize 后弧距仍恒定");
    }
  }
  tr.scene.dispose();
  /* blocks：resize 不打断支撑链 */
  const bl = mk(sb, "blocks", { seed: 17 });
  drive(bl.scene, ctx, 16, { evs: bl.evs });
  bl.scene.resize(320, 72, 24);
  drive(bl.scene, ctx, SECONDS.blocks * 2, { evs: bl.evs });
  const placed = bl.evs.filter((e) => e.kind === "place" || e.kind === "plank");
  assert.ok(placed.length >= 4, "blocks resize 后完成搭桥");
  bl.scene.dispose();
  /* dispose 后 resize/step 安全 */
  const dz = mk(sb, "camp", { seed: 1 });
  dz.scene.dispose();
  dz.scene.resize(320, 72, 24);
  dz.scene.step(0.05);
  ctx.ops.length = 0;
  dz.scene.render(ctx, true, 1, OPTS);
  assert.equal(ctx.ops.length, 0, "dispose 后 render 不画");
});

/* 13. dispose 零残留＋跨实例确定性（同 seed 首帧逐字节一致） */
test("scenes W4: dispose leaves no residue; fresh instance determinism", () => {
  const sb = loadSceneSandbox();
  for (const [key, , secs] of SCENES) {
    const ctx = makeCtxRecorder();
    const a = mk(sb, key, { seed: 17 });
    drive(a.scene, ctx, Math.min(12, secs), {});
    a.scene.dispose();
    assert.equal(a.scene.actorCount(), 0, key + " dispose actorCount=0");
    ctx.ops.length = 0;
    a.scene.render(ctx, true, 1, OPTS);
    assert.equal(ctx.ops.length, 0, key + " dispose 后零绘制");
    a.scene.step(0.05);
    a.scene.resize(320, 72, 24);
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

/* 14. 100 次候选切换：跨场景跨尺寸建-演-拆，无泄漏无异常 */
test("scenes W4: 100 candidate scene switches across sizes with dispose hygiene", () => {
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
    if (typeof scene.setWind === "function") scene.setWind(((i % 5) - 2) / 2);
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

/* 15. 预览动作：每场一个入口——去抖、排到下一个有效时点、可取消、恰好触发一次 */
function isActionEvent(key, e) {
  if (key === "snowfight" || key === "train") return e.kind === ACTION_EVENTS[key] && e.reason === "action";
  if (key === "repair") return e.kind === ACTION_EVENTS[key] && e.src === "action";
  return e.kind === ACTION_EVENTS[key];
}
test("scenes W4: preview actions — debounce, queue-to-next-valid-point, cancellable, fires exactly once", () => {
  const sb = loadSceneSandbox();
  for (const [key] of SCENES) {
    const ctx = makeCtxRecorder();
    const { scene, evs } = mk(sb, key, { seed: 1 });
    const name = ACTIONS[key];
    assert.equal(scene.requestAction("nope"), false, key + " 未知动作拒绝");
    assert.equal(scene.requestAction(name), true, key + " 动作入队");
    assert.equal(scene.requestAction(name), false, key + " 去抖：进行中不再接受");
    assert.equal(scene.cancelAction(), true, key + " 取消成功（可取消）");
    assert.equal(scene.cancelAction(), false, key + " 重复取消幂等 false");
    assert.equal(scene.requestAction(name), true, key + " 取消后可重新入队");
    /* 排到下一个有效时点：最多 ACTION_WAIT 秒内触发；触发瞬间冷却去抖生效 */
    const before = evs.length;
    let t = 0, firedAt = -1;
    while (t < ACTION_WAIT[key]) {
      scene.step(0.05);
      t += 0.05;
      ctx.ops.length = 0;
      scene.render(ctx, true, 1, OPTS);
      if (firedAt < 0 && evs.length > before && evs.slice(before).some((e) => isActionEvent(key, e))) {
        firedAt = t;
        assert.equal(scene.requestAction(name), false, key + " 触发瞬间冷却去抖");
        assert.equal(scene.cancelAction(), false, key + " 无待取消项");
        break;
      }
    }
    assert.ok(firedAt >= 0, key + " 动作在 " + ACTION_WAIT[key] + "s 内排到有效时点触发");
    /* 冷却过后可再次入队（可重复使用的键盘入口） */
    let t2 = 0, again = false;
    while (t2 < 4.2) {
      scene.step(0.05);
      t2 += 0.05;
      if (scene.requestAction(name) === true) { scene.cancelAction(); again = true; break; }
    }
    assert.ok(again, key + " 冷却后恢复可入队");
    scene.dispose();
    assert.equal(scene.requestAction(name), false, key + " dispose 后拒绝动作");
    assert.equal(scene.cancelAction(), false, key + " dispose 后取消拒绝");
  }
});

/* 16. dt 鲁棒性：连续大步不吞节拍；极小步累计仍越阈 */
test("scenes W4: dt robustness — big steps keep beats, tiny steps cross thresholds", () => {
  const sb = loadSceneSandbox();
  const ctx = makeCtxRecorder();
  /* 大步：delivery 仍完整 miss→retry→deliver；train 仍到站；blocks 仍成桥 */
  const d = mk(sb, "delivery", { seed: 20261229 });
  for (let i = 0; i < 1400; i++) d.scene.step(0.05); /* 70s */
  assert.ok(d.evs.filter((e) => e.kind === "deliver").length >= 2, "大步下 delivery 照常盖章");
  uniqueIds(d.evs, "delivery-bigdt");
  d.scene.dispose();
  const tr = mk(sb, "train", { seed: 1 });
  for (let i = 0; i < 1400; i++) tr.scene.step(0.05);
  assert.ok(tr.evs.filter((e) => e.kind === "arrive").length >= 2, "大步下 train 照常到站");
  for (const sp of tr.evs.filter((e) => e.kind === "spacing")) {
    for (let i = 1; i < sp.unitArcs.length; i++) {
      assert.ok(Math.abs((sp.unitArcs[i - 1] - sp.unitArcs[i]) - sp.gap) < 1e-3, "大步下弧距恒等");
    }
  }
  tr.scene.dispose();
  const bl = mk(sb, "blocks", { seed: 17 });
  for (let i = 0; i < 1300; i++) bl.scene.step(0.05);
  assert.ok(bl.evs.some((e) => e.kind === "cross"), "大步下 blocks 照常试走");
  bl.scene.dispose();
  /* 小步：bearfish 越过扑击阈值；camp 烟 census 正常 */
  const bf = mk(sb, "bearfish", { seed: 1 });
  for (let i = 0; i < 9000; i++) { /* 18s，越过首扑 9.2s */
    bf.scene.step(0.002);
    if (i % 25 === 0) { ctx.ops.length = 0; bf.scene.render(ctx, true, 1, OPTS); }
  }
  assert.ok(bf.evs.some((e) => e.kind === "pounce"), "小步累计仍越过扑击阈值");
  bf.scene.dispose();
  const cp = mk(sb, "camp", { seed: 17 });
  for (let i = 0; i < 12000; i++) cp.scene.step(0.002); /* 24s 覆盖 census 窗口 */
  assert.ok(cp.evs.some((e) => e.kind === "census"), "小步下 census 照发");
  cp.scene.dispose();
});

/* 17. 结构安全：场景只经引擎建 canvas，不改 window 面，不触输入元素/模块/帧循环 */
const FILE_OF = {
  delivery: "18-scene-delivery.js", racing: "19-scene-racing.js", snowfight: "26-scene-snowfight.js",
  train: "27-scene-train.js", repair: "28-scene-repair.js", camp: "29-scene-camp.js",
  bearfish: "30-scene-bearfish.js", blocks: "31-scene-blocks.js"
};
test("scenes W4: sandbox structure — only canvas elements created, window surface untouched, no require/fs/process/timers", () => {
  const sb = loadSceneSandbox();
  const winKeys = Object.keys(sb.window).sort().join(",");
  const ctx = makeCtxRecorder();
  for (const [key, , secs] of SCENES) {
    const { scene } = mk(sb, key, { seed: 1, w: 320, h: 72 });
    drive(scene, ctx, Math.min(10, secs), {});
    scene.dispose();
  }
  for (const tag of sb.__createdTags) assert.equal(tag, "canvas", "场景链路只允许创建 canvas（got " + tag + "）");
  assert.equal(Object.keys(sb.window).sort().join(","), winKeys, "window 表面未被场景修改");
  for (const key of Object.keys(FILE_OF)) {
    const src = fs.readFileSync(path.join(PKG_DIR, FILE_OF[key]), "utf8");
    assert.ok(!/\brequire\s*\(/.test(src), FILE_OF[key] + " 不得 require");
    assert.ok(!/\bprocess\b/.test(src), FILE_OF[key] + " 不得触 process");
    assert.ok(!/(fetch|XMLHttpRequest|WebSocket|import\s*\()/.test(src), FILE_OF[key] + " 不得远程素材");
    assert.ok(!/(requestAnimationFrame|setInterval|setTimeout)\s*\(/.test(src), FILE_OF[key] + " 不得私设帧循环/计时器");
    assert.ok(!/(addEventListener|removeEventListener)/.test(src), FILE_OF[key] + " 不得挂监听（输入不接管）");
  }
});
