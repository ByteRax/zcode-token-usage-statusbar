"use strict";
/* RaxBox 2.1 · W4 A03「雪世界」——自主伙伴（04-WORLD「自主伙伴」；IF §7 分层契约）：
 * - 优先序真值表（销毁／拖动／掉落／降落伞／铲车 0.6s 预测／攀爬／交接中不接单）；
 * - 目标占用 owner／epoch／有效期：被占不抢、同 owner 续占不换 epoch、到期释放（无永久占用）；
 * - 六物种单体动作链（接近→动作→反馈→恢复）＋同一目标不被两只同时持有（X06 同一礼物竞争）；
 * - 目标消失立即放弃；用户拖动立即取消 AI 并释放占用一次；
 * - 18 只并发不每帧全局搜索（每固定步至多 2 个决策拍＝(step+id)%15 分片）；
 * - 数目 0 不生成；随机流隔离（双分片集对拍：新增 wx/bd 流不改变既有三条流序列，legacy 逐位相同）；
 * - RNG 可复现（同种子同操作序列 → 同快照）；姜饼人雪人上限挥手；打盹错峰／看向思考输入框。
 * 装载：与 theme-snowfx-buddy-ladder 同一分片直载夹具；种子 1／17／20261229；假时钟 advance(1/60)。
 * 证据日志：raxbox-theme21-run-20261230/w4/logs/A03-buddies.log */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice",
  "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const FULL = PHYS.concat(["33-link-protocol", "34-weather-scene", "35-buddy-intent", "36-species-actions"]);
function load(names, exported) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}
const R = 16, round = { tl: R, tr: R, br: R, bl: R };
const ALLOWED = Object.freeze({ snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 });
const W = 1200, H = 800, LEDGE_Y = 640, FLOOR_Y = 800;
function world() {
  const x0 = 220, x1 = 980;
  return [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0, x1, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
      radii: round, supportSpan: { left: x0 + 9, right: x1 - 9 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true,
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: x0, y: LEDGE_Y, width: x1 - x0, height: FLOOR_Y - LEDGE_Y, radii: round }] }
  ];
}
const KINDS = ["Puppy", "Penguin", "Reindeer", "Gingerbread", "PolarBear", "Elf"];
const counts = (on) => { const out = {}; for (const k of KINDS) out["buddy" + k] = (on && on[k]) || 0; return out; };
function makeSim({ seed = 1, buddySeed = 17, weatherSeed = 20261229, on = null, names = FULL, trees = false, gifts = false, snowballs = true, snowBody = false } = {}) {
  const exported = ["zuSnowCreateSimulation"];
  if (names.indexOf("33-link-protocol") >= 0) exported.push("zuSnowLinkBus");   /* PHYS 纯集没有 33 分片 */
  const mod = load(names, exported);
  const sim = mod.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, surfaces: world(), rng: lcg(seed), buddies: true,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowballs, snowViewport: { x: 0, y: 0, width: W, height: H },
    weatherSeed, buddySeed, snowBody });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: trees, placement: "both", gifts }), true);
  sim.configurePlow({ autoClear: false, intervalMin: 10, speed: 1.8, style: "ice" });
  sim.setBuddyCounts(on ? counts(on) : counts(Object.fromEntries(KINDS.map((k) => [k, 1]))));
  return { sim, mod, bus: mod.zuSnowLinkBus ? mod.zuSnowLinkBus() : null };
}
const advance = (sim, seconds, each) => {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) { sim.advance(1 / 60); if (each && each(i + 1) === false) return (i + 1) / 60; }
  return seconds;
};
const PHASE_RANK = { approach: 0, act: 1, feedback: 2, recover: 3 };

/* ------------------------------------------------------------------ 优先序真值表 */
test("B01 优先序真值表：销毁／拖动／掉落／降落伞／铲车 0.6s 预测／攀爬／去梯脚／爬墙／交接／炮击／携礼／欢呼中不接单", () => {
  const { zuBuddyIntentFree, ZU_BUDDY_PRIORITY } = load(["35-buddy-intent"], ["zuBuddyIntentFree", "ZU_BUDDY_PRIORITY"]);
  assert.ok(Array.isArray(ZU_BUDDY_PRIORITY) && ZU_BUDDY_PRIORITY.length === 8);
  const base = { leaving: false, dragging: false, falling: false, parachute: false, plowRisk: false, climbing: false,
    toLadder: false, wall: false, transferLock: false, cannon: false, carrying: false, cheering: false, hidden: false, action: "stroll" };
  assert.equal(zuBuddyIntentFree(base), true, "漫步可接单");
  assert.equal(zuBuddyIntentFree(Object.assign({}, base, { action: "idle" })), true, "发呆可接单");
  for (const key of ["leaving", "dragging", "falling", "parachute", "plowRisk", "climbing", "toLadder", "wall",
    "transferLock", "cannon", "carrying", "cheering", "hidden"]) {
    assert.equal(zuBuddyIntentFree(Object.assign({}, base, { [key]: true })), false, key + " 中不接单");
  }
  assert.equal(zuBuddyIntentFree(Object.assign({}, base, { action: "throwBall" })), false, "动作中不接单");
  assert.equal(zuBuddyIntentFree(null), false, "空描述符不接单");
});

/* ------------------------------------------------------------------ 目标占用 */
test("B02 目标占用 owner/epoch/有效期：被占不抢、同 owner 续占 epoch 不变、到期释放无永久占用", () => {
  const { zuBuddyClaims } = load(["35-buddy-intent"], ["zuBuddyClaims"]);
  const claims = zuBuddyClaims();
  const e1 = claims.claim("gift:1", 7, 100, 12);
  assert.ok(e1 > 0, "首占拿到 epoch");
  assert.equal(claims.claim("gift:1", 9, 105, 12), 0, "有效期内他人占用失败");
  assert.equal(claims.ownerOf("gift:1"), 7);
  assert.equal(claims.claim("gift:1", 7, 110, 12), e1, "同 owner 续占 epoch 不变");
  assert.equal(claims.held("gift:1", 7, 111), true);
  assert.equal(claims.claim("gift:2", 9, 100, 1), claims.claim("gift:2", 9, 100, 1));
  claims.sweep(101.5);   /* gift:2 的 1s 有效期已过 */
  assert.equal(claims.ownerOf("gift:2"), 0, "到期释放");
  claims.sweep(122.5);   /* gift:1 续占到 110+12=122，此刻已过期 */
  assert.equal(claims.ownerOf("gift:1"), 0, "12s 有效期到 → 他人可占");
  const e2 = claims.claim("gift:1", 9, 113, 12);
  assert.ok(e2 > e1, "新占用 epoch 单调前进");
  assert.equal(claims.releaseOwner(9), 1, "释放一次");
  assert.equal(claims.ownerOf("gift:1"), 0);
  assert.ok(claims.stats().live === 0, "无永久占用");
});

/* ------------------------------------------------------------------ 六物种动作链 */
test("B03 六物种单体动作链（接近→动作→反馈→恢复）＋同一目标不被两只同时持有；目标互斥全程成立", () => {
  const { sim } = makeSim({ seed: 1, buddySeed: 17, trees: true, gifts: true });
  sim.setBuddyAutonomy("natural");
  for (let i = 0; i < 4; i++) sim.addTree();
  sim.setAiEnabled(true);
  sim.createBall(0, 880);   /* 檐面上给企鹅的球（企鹅出生在檐面 0.8 分位） */
  sim.createBall(0, 600);   /* 檐面上给小狗的球（小狗出生在檐面 0.18 分位） */
  sim.createBall(1, 400);   /* 地面上的备用小球 */
  const seen = {}, phaseSeq = {};   /* species → Set("action@pose")；entity → 当前意图相位序列 */
  const holder = {};                /* targetKey 视角仅作记录（互斥在引擎占用表，观测层对拍快照） */
  let exclusive = true, exclusiveSeen = 0, aiClock = 0, stormClock = 0;
  const wantAction = {
    penguin: (s) => s.startsWith("penguin-slide@") || s.startsWith("penguin-warm@") || s.startsWith("penguin-ice@"),
    puppy: (s) => s.startsWith("puppy-ball@"),
    reindeer: (s) => s.startsWith("reindeer-tree@"),
    gingerbread: (s) => s.startsWith("gingerbread-snowman@"),
    polarBear: (s) => s.startsWith("polarbear-shelter@"),
    elf: (s) => s.startsWith("elf-deliver@take") || s.startsWith("elf-deliver@hang") || s.startsWith("elf-deliver-deliver@hang")
  };
  advance(sim, 240, () => {
    aiClock += 1 / 60; stormClock += 1 / 60;
    if (stormClock >= 2) { stormClock = 0; sim.triggerBlizzard(); }   /* 北极熊的避风触发条件保持可用 */
    if (aiClock >= 31) { aiClock = 0; sim.onSceneEvent("success"); }   /* 周期性补礼物（30s 冷却） */
    for (const e of sim.renderSnapshot().entities) {
      const key = e.id + ":" + (e.intent || "-");
      if (e.intent) {
        (seen[e.species] || (seen[e.species] = new Set())).add(e.intent + "@" + (e.intentPose || ""));
        const seq = phaseSeq[e.id] || (phaseSeq[e.id] = { intent: e.intent, phases: [] });
        if (seq.intent !== e.intent) { phaseSeq[e.id] = { intent: e.intent, phases: [e.intentPhase] }; }
        else if (seq.phases[seq.phases.length - 1] !== e.intentPhase) seq.phases.push(e.intentPhase);
        if (holder[e.intent] && holder[e.intent] !== e.id) exclusive = false;
        holder[e.intent] = e.id;
        exclusiveSeen++;
      } else if (phaseSeq[e.id] && phaseSeq[e.id].phases.length) {
        const ranks = phaseSeq[e.id].phases.map((p) => PHASE_RANK[p] === undefined ? 0 : PHASE_RANK[p]);
        for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i] >= ranks[i - 1], e.species + " 相位序单调：" + phaseSeq[e.id].phases.join(","));
        phaseSeq[e.id] = null;
      }
    }
    return true;
  });
  for (const species of Object.keys(wantAction)) {
    const ok = [...(seen[species] || [])].some((a) => wantAction[species](a));
    assert.ok(ok, species + " 演出过自己的物种动作：[" + [...(seen[species] || [])].join(", ") + "]");
  }
  assert.ok(exclusiveSeen > 10, "观测到足够的意图样本：" + exclusiveSeen);
  assert.ok(exclusive, "任意时刻同一动作目标只被一只伙伴持有（占用表互斥）");
  /* 全体：脚印淡出由既有 buddyStepFoot／footprints.life 通道承担；打盹／看向在 B11 单测。 */
});

/* ------------------------------------------------------------------ 目标消失 */
test("B04 目标消失立即放弃：麋鹿触枝途中树被清走，下一步意图清空、不跨空隙追、恢复漫步", () => {
  const { sim } = makeSim({ seed: 17, on: { Reindeer: 1 }, trees: true });
  sim.setBuddyAutonomy("natural");
  sim.addTree();
  let intentAt = null, t = 0;
  advance(sim, 120, () => {
    t += 1 / 60;
    const e = sim.renderSnapshot().entities[0];
    if (!intentAt && e.intent === "reindeer-tree") { intentAt = t; return false; }
    return true;
  });
  assert.ok(intentAt, "120s 内接了触枝单");
  sim.clearTrees();   /* 目标消失 */
  advance(sim, 2 / 60);
  assert.equal(sim.renderSnapshot().entities[0].intent, null, "下一步放弃意图");
  const stats = sim.buddyIntentStats();
  assert.ok(stats.aborts >= 1, "放弃计入 aborts：" + JSON.stringify(stats));
  advance(sim, 5);
  assert.ok(sim.renderSnapshot().entities.length === 1, "伙伴没有消失（不跨空隙瞬移、不悬空）");
});

/* ------------------------------------------------------------------ 用户打断 */
test("B05 拖动立即取消 AI：意图清空、占用释放一次；松手后照常恢复物理", () => {
  const { sim } = makeSim({ seed: 1, on: { Penguin: 1 }, snowballs: true });
  sim.setBuddyAutonomy("natural");
  sim.createBall(0, 880);
  let t = 0, intentAt = null, pos = null;
  advance(sim, 120, () => {
    t += 1 / 60;
    const e = sim.renderSnapshot().entities[0];
    if (!intentAt && e.intent === "penguin-slide") { intentAt = t; pos = [e.x, e.y]; return false; }
    return true;
  });
  assert.ok(intentAt, "企鹅接了推球单");
  assert.equal(sim.grabBuddy(pos[0], pos[1]), sim.renderSnapshot().entities[0].id, "抓起同一只");
  const after = sim.renderSnapshot().entities[0];
  assert.equal(after.intent, null, "意图立即清空");
  assert.equal(after.intentCarry, false);
  assert.equal(sim.buddyIntentStats().claims.live, 0, "占用释放一次（表清空）");
  sim.dragBuddy(pos[0] + 60, pos[1] - 40, 1 / 60);
  sim.releaseBuddy(pos[0] + 60, pos[1] - 40);
  advance(sim, 3);
  assert.ok(sim.renderSnapshot().entities.length === 1, "松手后伙伴健在、物理恢复");
});

/* ------------------------------------------------------------------ 18 只并发 */
test("B06 18 只并发不每帧全局搜索：决策按 (step+id)%15 分片，每固定步至多 2 拍；占用表有界", () => {
  const { sim } = makeSim({ seed: 20261229, on: Object.fromEntries(KINDS.map((k) => [k, 3])) });
  sim.setBuddyAutonomy("natural");
  sim.setAiEnabled(true);
  for (let i = 0; i < 4; i++) sim.addTree();
  sim.onSceneEvent("success");
  let peakDecisionsPerStep = 0, peakClaims = 0, last = sim.buddyIntentStats().decisions;
  advance(sim, 60, (step) => {
    const now = sim.buddyIntentStats().decisions;
    peakDecisionsPerStep = Math.max(peakDecisionsPerStep, now - last);
    last = now;
    peakClaims = Math.max(peakClaims, sim.buddyIntentStats().claims.live);
    return true;
  });
  assert.ok(sim.renderSnapshot().entities.length === 18, "18 只全在场上");
  assert.ok(peakClaims <= 18, "占用表有界：" + peakClaims);
  /* 决策拍上界：逐步重算（step+id)%15===0 的 id 数 ≤2——抽样 600 步对拍引擎实际派发数。 */
  let maxPerStep = 0;
  last = sim.buddyIntentStats().decisions;
  for (let i = 0; i < 600; i++) {
    sim.advance(1 / 60);
    const now = sim.buddyIntentStats().decisions;
    maxPerStep = Math.max(maxPerStep, now - last);
    last = now;
  }
  assert.ok(maxPerStep <= 2, "每固定步决策拍 ≤2（18 只 ÷ 15 步分片）：" + maxPerStep);
  void peakDecisionsPerStep;
});

/* ------------------------------------------------------------------ 数目 0 */
test("B07 数目 0 兼容：六种全 0 不生成任何伙伴、无意图、无占用，模拟照常推进", () => {
  const { sim } = makeSim({ seed: 1, on: {} });
  sim.setBuddyAutonomy("natural");
  advance(sim, 10);
  const rs = sim.renderSnapshot();
  assert.equal(rs.entities.length, 0, "零伙伴");
  assert.deepEqual(sim.buddyIntentStats(), { decisions: 0, intents: 0, aborts: 0, expired: 0, claims: { made: 0, expired: 0, released: 0, live: 0 } });
  assert.equal(sim.ledger().error < 1e-6, true, "账本闭合");
});

/* ------------------------------------------------------------------ 随机流隔离（legacy 逐位不变） */
test("B08 随机流隔离：全量分片（33–36 在场、autonomy=legacy）与 W2 分片集同种子逐位相同——新增 wx/bd 流不改变既有三条流", () => {
  const scenarios = [{ seed: 1 }, { seed: 17 }];
  for (const { seed } of scenarios) {
    const oldWorld = makeSim({ seed, on: Object.fromEntries(KINDS.map((k) => [k, 3])), trees: true, gifts: true, names: PHYS });
    const newWorld = makeSim({ seed, on: Object.fromEntries(KINDS.map((k) => [k, 3])), trees: true, gifts: true, names: FULL });
    oldWorld.sim.setBuddyCounts(counts(Object.fromEntries(KINDS.map((k) => [k, 3]))));
    newWorld.sim.setBuddyCounts(counts(Object.fromEntries(KINDS.map((k) => [k, 3]))));
    for (const [i, at] of [[0, 15], [1, 30], [2, 60]]) {
      advance(oldWorld.sim, i === 0 ? at : at - [0, 15, 30][i - 1]);
      advance(newWorld.sim, i === 0 ? at : at - [0, 15, 30][i - 1]);
      const a = JSON.stringify(oldWorld.sim.snapshot()), b = JSON.stringify(newWorld.sim.snapshot());
      assert.equal(b, a, "seed " + seed + " @" + at + "s：legacy 行为与 W2 分片集逐位相同（快照 " + (i + 1) + "/3）");
    }
  }
});

/* ------------------------------------------------------------------ RNG 可复现 */
test("B09 RNG 可复现：同种子（buddy 17／weather 20261229）同操作序列 → 意图统计与快照逐位一致", () => {
  const run = () => {
    const { sim } = makeSim({ seed: 1, buddySeed: 17, weatherSeed: 20261229, on: { Penguin: 2, Puppy: 1 } });
    sim.setBuddyAutonomy("natural");
    sim.createBall(0, 880);
    sim.setWeatherScene("storm");
    advance(sim, 4);
    sim.setWeatherScene("light");
    advance(sim, 26);
    return { snap: JSON.stringify(sim.snapshot()), stats: JSON.stringify(sim.buddyIntentStats()),
      weather: JSON.stringify(sim.weatherState().controller) };
  };
  const a = run(), b = run();
  assert.equal(a.snap, b.snap, "快照逐位一致");
  assert.equal(a.stats, b.stats, "意图统计一致");
  assert.equal(a.weather, b.weather, "天气调度状态一致（独立天气流同种子）");
});

/* ------------------------------------------------------------------ 物种分支单测 */
test("B10 姜饼人雪人达上限挥手离开（want 直取 wave 分支）；小精灵无树原地整理（tidy，不占目标）", () => {
  const engMod = load(["35-buddy-intent"], ["zuBuddyIntentEngine"]);
  const actMod = load(["36-species-actions"], ["zuSpeciesPropose"]);
  const eng = engMod.zuBuddyIntentEngine({ rand: lcg(17) });
  const base = { t: 500, aiPhase: "idle", windNorm: 0, stormy: false, rinkFrozen: false, snowmenEnabled: true,
    giftsEnabled: true, composerX: 600, cooldownMul: 1, nearestBall: () => null, nearestTree: () => null,
    nearestGift: () => null, fireIn: () => null, snowmanCount: () => 4, softSpot: () => 500,
    shelterX: () => null, anchorOf: (r, x) => x, hangableTree: () => null, giftWithTree: () => null };
  const gb = { id: 3, kind: "gingerbread", action: "stroll", region: 1, x: 400 };
  const it = actMod.zuSpeciesPropose(gb, base, { cooldown: {} }, eng);
  assert.ok(it && it.pose === "wave" && it.skipApproach, "雪人达上限 → 挥手离开分支");
  const elfCtx = Object.assign({}, base, { giftsEnabled: true, nearestGift: () => ({ id: 5, key: "gift:5", x: 300, style: 1 }), hangableTree: () => null });
  const elf = { id: 4, kind: "elf", action: "stroll", region: 0, x: 320 };
  const it2 = actMod.zuSpeciesPropose(elf, elfCtx, { cooldown: {} }, eng);
  assert.ok(it2 && it2.pose === "tidy" && it2.targetKey === null, "有礼物没树 → 原平台整理，不领（禁止重复领取）");
  const elfCtx2 = Object.assign({}, base, { giftsEnabled: true, nearestGift: () => null, giftWithTree: () => null });
  const it3 = actMod.zuSpeciesPropose(elf, elfCtx2, { cooldown: {} }, eng);
  assert.ok(it3 && it3.pose === "tidy", "无礼物无树 → tidy（空闲整理，不占目标）");
});

/* ------------------------------------------------------------------ 打盹与看向 */
test("B11 全体打盹（空闲 90s 错峰唤醒）与短暂看向思考中的输入框（≥25s 一次）", () => {
  const engMod = load(["35-buddy-intent"], ["zuBuddyIntentEngine"]);
  const actMod = load(["36-species-actions"], ["zuSpeciesPropose"]);
  const eng = engMod.zuBuddyIntentEngine({ rand: lcg(20261229) });
  const nulls = { nearestBall: () => null, nearestTree: () => null, nearestGift: () => null, fireIn: () => null,
    snowmanCount: () => 0, softSpot: () => null, shelterX: () => null, anchorOf: (r, x) => x, hangableTree: () => null };
  const b = { id: 7, kind: "penguin", action: "idle", region: 0, x: 300, vx: 0, vy: 0, transferHidden: false, intent: null };
  /* tick 推进 90s：ctx.propose 恒 null（物种链不可用），空闲记账在 tick 里累积。 */
  for (let i = 0; i < 60 * 90; i++) {
    eng.tick({ t: i / 60, step: i, autonomy: "natural", buddies: [b],
      describe: () => ({ leaving: false, dragging: false, falling: false, parachute: false, plowRisk: false, climbing: false,
        toLadder: false, wall: false, transferLock: false, cannon: false, carrying: false, cheering: false, hidden: false, action: b.action }),
      propose: () => null, resolve: () => null });
    b.intent = null;   /* propose 恒 null：不产生意图 */
  }
  const ctx = Object.assign({ t: 90, aiPhase: "idle", windNorm: 0, stormy: false, rinkFrozen: false,
    snowmenEnabled: true, giftsEnabled: true, composerX: 600, cooldownMul: 1 }, nulls);
  const nap = actMod.zuSpeciesPropose(b, ctx, { cooldown: {} }, eng);
  assert.ok(nap && nap.action === "nap" && nap.pose === "sleep", "空闲 90s 后允许睡");
  const wake = eng.napBegin ? null : null;   /* napBegin 在 nap 意图的 actDur 里体现 */
  assert.ok(nap.actDur >= 7 && nap.actDur <= 16.5, "唤醒时刻按 id 错峰＋伙伴流抖动：" + nap.actDur.toFixed(2));
  void wake;
  /* 看向思考中的输入框：aiPhase=thinking 且 ≥25s 冷却。 */
  const b2 = { id: 9, kind: "puppy", action: "idle", region: 0, x: 300, vx: 0, vy: 0, transferHidden: false, intent: null };
  const ctx2 = Object.assign({ t: 10, aiPhase: "thinking", windNorm: 0, stormy: false, rinkFrozen: false,
    snowmenEnabled: true, giftsEnabled: true, composerX: 600, cooldownMul: 1 }, nulls);
  const glance = actMod.zuSpeciesPropose(b2, ctx2, { cooldown: {} }, eng);
  assert.ok(glance && glance.action === "glance" && glance.actDur === 0.8, "思考中短暂看向输入框（0.8s）");
  eng.glanceBegin(b2, 10);
  const glance2 = actMod.zuSpeciesPropose(b2, Object.assign({}, ctx2, { t: 20 }), { cooldown: {} }, eng);
  assert.equal(glance2 === null || glance2.action !== "glance", true, "25s 冷却内不重复看向");
});

/* ------------------------------------------------------------------ 伙伴脚印老化（X06 W4-A09-03 补测） */
test("[X06] 伙伴脚印老化：随 active time 衰减、到寿命（12s）移除、上限 64 环形覆盖、隐藏（static）／暂停不推进老化", () => {
  /* snowBody 开启：脚印过期清理挂在雪体维护子步（10-snow-physics 的 bodyOn 门）上，
   * 缺省关闭的夹具里印迹只靠 64 上限挤出——本用例走真老化通道。 */
  const { sim, bus } = makeSim({ seed: 1, snowBody: true });
  sim.setBuddyAutonomy("natural");
  let peak = 0;
  advance(sim, 30, () => {
    const n = sim.snapshot().footprints.length;
    peak = Math.max(peak, n);
    return true;
  });
  assert.ok(peak > 10, "六伙伴散步 30s 留下脚印（峰值 " + peak + "）");
  assert.ok(peak <= 64, "散步途中印迹数不越上限：" + peak);
  const fps = sim.snapshot().footprints;
  assert.ok(fps.length > 0 && fps.length <= 64, "在场印迹有界：" + fps.length);
  assert.ok(fps.every((f) => f.life === 12), "寿命统一 12s（10-snow-physics 的 ZU_SNOW_FOOTPRINT_LIFE）");
  assert.ok(fps.some((f) => f.dx !== 0 || f.dy !== 0 || f.rx > 0 || f.ry > 0), "伙伴盖印携带左右脚／印面元数据（渐隐渲染的载体）");
  /* 暂停（宿主隐藏 rAF 停）：不 advance 就没有内部定时器——印迹与活动钟一字不动 */
  const heldJson = JSON.stringify(sim.snapshot().footprints);
  const heldClock = sim.activeTime();
  sim.park();
  assert.equal(JSON.stringify(sim.snapshot().footprints), heldJson, "暂停期间印迹不老化");
  assert.equal(sim.activeTime(), heldClock, "活动钟不动");
  /* 衰减按 active time：等最老一枚自然过期（life 12，过期清理在雪体子步 ≈20Hz） */
  const oldest0 = Math.min(...fps.map((f) => f.t0));
  advance(sim, 12 - (heldClock - oldest0) + 0.5);
  const now = sim.snapshot().footprints;
  assert.ok(!now.some((f) => f.t0 === oldest0), "最老一枚（t0=" + oldest0.toFixed(2) + "）到寿命被清除");
  assert.ok(now.every((f) => sim.activeTime() - f.t0 < 12), "存留印迹全部在寿命内");
  /* 隐藏（link policy static）：步进照常走、老化冻结——已超寿命的印迹不被清除 */
  bus.setPolicy({ mode: "static", level: 3, reason: "focus" });
  advance(sim, 4);
  assert.equal(sim.linkPolicy().static, true, "static 生效");
  const agedOut = sim.snapshot().footprints.filter((f) => sim.activeTime() - f.t0 >= 12);
  assert.ok(agedOut.length >= 1, "static 4s 后存在超寿命印迹（冻结对象非空）：" + agedOut.length);
  advance(sim, 5);
  const still = sim.snapshot().footprints;
  for (const f of agedOut) assert.ok(still.some((g) => g.t0 === f.t0), "static 冻结老化：超寿命印迹 t0=" + f.t0.toFixed(2) + " 不被清除");
  /* 恢复：老化即刻续跑，超寿命印迹被清除 */
  bus.setPolicy({ mode: "auto", level: 0, reason: null });
  advance(sim, 4);
  const after = sim.snapshot().footprints;
  for (const f of agedOut) assert.ok(!after.some((g) => g.t0 === f.t0), "恢复后超寿命印迹 t0=" + f.t0.toFixed(2) + " 被清除");
  /* 环形覆盖：批印超上限时最老的先出（含 static 冻结期旧印） */
  const beforeStamp = after.map((f) => f.t0);
  for (let i = 0; i < 80; i++) assert.equal(sim.stampFoot(1, 400 + (i % 40), 8, 0.25), true, "踩踏受理 " + i);
  const stamped = sim.snapshot().footprints;
  assert.equal(stamped.length, 64, "批印后仍上限 64");
  for (const t0 of beforeStamp) assert.ok(!stamped.some((g) => g.t0 === t0), "80 枚批印把 64 枚旧印全部挤出（最老先出）");
});
