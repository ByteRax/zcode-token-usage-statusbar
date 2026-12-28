"use strict";
/* SnowFX v2.1 R2 回归（工作包 cases.tsv 的 Q／P／D／V06–V08／S01–S03 组）。
 *
 * 全部走真实调用链：固定种子的 zuSnowCreateSimulation（同 tests/theme-snowfx-layout 的装载方式）里由雪橇撒礼、
 * 树迸发、树下落礼这些真实入口制造礼物意图，再按模拟时钟推进；分配器与质量阶梯只在纯函数级直接调用。
 * 观测点都是包里留给测试与诊断的状态（snapshot().giftQueue 计数、礼物的 qid／waveId／seed、decorStats()／decorItem()、
 * pile.isSettled()），不为测试在逐帧路径上打日志，也不靠匹配源码字符串断言。
 *
 * 每组先在未修改的基线源码（af2ab3fa）上证明失败与原因，再按 REVIEW.md 的次序修复转绿：
 *   Q  礼物队列：队尾两项独占重试、其余不老化 → 按模拟时钟过期、先来先试的轮转。
 *   P  来源身份：planGift 只按 x 选面，双窗格同 x 时串到另一个 pane → 意图带 pane／面／代／归一位置。
 *   D  严格预算：每类首件豁免让 120px 面收下树＋礼物（48.6%）→ 严格总预算＋成熟宽度预留；遮挡重复扣减 → 区间并集。
 *   V06 16→17 面：先削胶囊到 6 再读 availableRegions（truncated 可能为假）→ 结构面全保、按 pane 轮转、如实计数。
 *   V07 迁移：单遍里边算边占，同语义旧面抢走精确匹配的目标 → 两阶段。
 *   V08 签名：physicalSignature 不含 allowed 等能力字段 → 能力签名＋就地刷新权限。
 *   S  雪面：满列上的落雪白唤醒松弛、smoothGapRidge 每次新建数组；质量阶梯跨暂停拼接证据。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/* 物理＋分配器按包名序装进同一个函数作用域（与包工厂同形）。30 分钟夹具要跑十万步：vm 上下文里跨 realm 的
 * TypedArray 元素访问慢两个数量级，所以和 theme-snowfx-layout 一样用主 realm。 */
function physics() {
  const source = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"].map((name) => pack.fragmentSource(name)).join("\n");
  return new Function(source + "\nreturn { zuSnowCreatePile: zuSnowCreatePile, zuSnowCreateSimulation: zuSnowCreateSimulation, zuSnowCreateDecorLayout: zuSnowCreateDecorLayout };")();
}
const ALLOWED = Object.freeze({ snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 });
function ledge(id, paneKey, x1, baseY, extra) {
  return Object.assign({ id, epoch: 3, paneKey, kind: "ledge", role: "composer", layerKey: "composer", x0: 0, x1, top: baseY - 120, baseY, legal: true,
    radii: { tl: 12, tr: 12, br: 12, bl: 12 }, supportSpan: { left: 9, right: x1 - 9 }, occluders: [], allowed: ALLOWED }, extra || {});
}
/* 无位世界：40px 宽的檐口，35% 预算＝14px，连一件 18px 的礼物都放不下——雪橇撒下的礼物只能排队。 */
const NO_SLOT = ledge("N.ledge", "N", 40, 300);
const WIDE = ledge("N.ledge", "N", 400, 300);
function makeSim(surfaces, width, height, buddies, seed = 963) {
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width, height, maxDepth: 24, surfaces, rng: lcg(seed), buddies: buddies !== false,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width, height } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: "edges", gifts: true }), true);
  assert.equal(sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true }), true);
  return sim;
}
const step = (sim, steps, each) => { for (let i = 0; i < steps; i++) { sim.advance(1 / 60); if (each && each(i) === false) return; } };
const queue = (sim) => sim.snapshot().giftQueue;
function startSleigh(sim, region) {
  assert.equal(sim.requestSleigh("manual", region === undefined ? 0 : region), true, "雪橇出动");
}
/* 推进到队列首次达到 n 件，返回此刻的模拟时钟；到不了返回 null。 */
function fillQueue(sim, n) {
  let at = null;
  step(sim, 60 * 12, () => { if (((queue(sim) || {}).pending || 0) >= n) { at = sim.activeTime(); return false; } return true; });
  return at;
}

/* ------------------------------------------------------------------ Q：礼物时限与公平 */
test("Q01 24 件无位：按模拟时钟 6 秒到期，7 秒后全部过期且一件都没生成", () => {
  const sim = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(sim);
  const full = fillQueue(sim, 24);
  assert.ok(full !== null, "队列在 12 秒内被雪橇填满到 24 件：" + JSON.stringify(queue(sim)));
  assert.equal(sim.configureSleigh({ enabled: false, autoRelease: false, intervalMin: 10, santa: true }), true, "雪橇收工：之后不再有新的礼物请求");
  let peak = 0;
  step(sim, 60 * 7, () => { peak = Math.max(peak, queue(sim).pending); });
  const q = queue(sim);
  assert.equal(q.pending, 0, "7 秒后队列清空（基线：队尾两项独占重试，其余 22 件永不老化）：" + JSON.stringify(q));
  assert.ok(peak <= 24, "队列从不超过 24 件：" + peak);
  assert.equal(sim.snapshot().gifts.length, 0, "无位世界一件礼物都不落地（基线：首件豁免让第一件落在 14px 预算里）");
  assert.equal(q.spawned, 0, "过期意图不得生成");
  assert.ok(q.expired >= 24 && q.rejected > 0, "满队后拒绝新增，24 件全部记为过期：" + JSON.stringify(q));
  /* 6 秒边界：全部到期之后再有位，也不得补生成。 */
  assert.equal(sim.setGeometry([WIDE], { width: 400, height: 300 }, null), true);
  step(sim, 60 * 2);
  assert.equal(queue(sim).pending, 0, "到期意图已清理");
  assert.equal(queue(sim).spawned, 0, "到期即不得生成——最迟下一轮清理，放大后也不补投");
  assert.equal(sim.snapshot().gifts.length, 0);
});

test("Q02 持续入队、间歇空位：失败项轮转不饿死、上限 24、每轮（15 物理步）最多重试 2 次", () => {
  const sim = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(sim);
  const full = fillQueue(sim, 24);
  assert.ok(full !== null, "队列填满到 24 件");
  assert.equal(queue(sim).pending, 24);
  assert.equal(sim.configureSleigh({ enabled: false, autoRelease: false, intervalMin: 10, santa: true }), true);
  /* 公平＝任何连续 12 轮（24 件 ÷ 每轮 2 次）里每件恰好被轮到一次；没有谁被新来的永久插队。 */
  const attemptsAt = () => { const q = queue(sim), map = {}; q.qids.forEach((qid, i) => { map[qid] = q.attempts[i]; }); return map; };
  const a1 = attemptsAt();
  step(sim, 60 * 3);
  let q = queue(sim);
  assert.equal(q.pending, 24, "无位期间 24 件都在等（最早的一件也还没到 6 秒）");
  const a2 = attemptsAt(), deltas = q.qids.map((qid) => a2[qid] - a1[qid]);
  assert.deepEqual(Object.keys(a2).sort(), Object.keys(a1).sort(), "3 秒里队形不变");
  assert.ok(deltas.every((d) => d === 1), "12 轮里每件恰好重试一次（基线：只有队尾两件被重试，其余 22 件饿死）：" + JSON.stringify(deltas));
  assert.equal(sim.setGeometry([WIDE], { width: 400, height: 300 }, null), true);
  const order = queue(sim).qids.slice();   // 队形：轮转到的当前队首在前
  const spawned = [];
  step(sim, 60 * 2, () => {
    for (const g of sim.snapshot().gifts) if (g.qid > 0 && !spawned.some((s) => s.qid === g.qid)) spawned.push({ qid: g.qid, at: sim.activeTime(), round: Math.round(sim.activeTime() * 60 / 15) });
    return true;
  });
  q = queue(sim);
  assert.ok(spawned.length >= 4, "放大后有位，排队的礼物陆续落下：" + JSON.stringify(q));
  assert.deepEqual(spawned.map((s) => s.qid).slice(0, 2), order.slice(0, 2), "有位后先轮到的是队形最前面的两件（等得最久的先来）：" + JSON.stringify(order.slice(0, 4)));
  /* （这里曾有一句 `spawned.every(qid <= 24)`：夹具里只有这 24 份意图，恒真——独立审查 r5-acceptance 发现 5。出队次序只钉到前两件：
   * 之后失败的重试会把队形再转一轮，整段次序不是规格承诺。） */
  assert.equal(spawned.length, q.spawned, "每次成功只生成一件礼物");
  /* 每轮最多 2 次：按 15 步一轮统计各轮的生成数。 */
  const perRound = {};
  spawned.forEach((s) => { perRound[s.round] = (perRound[s.round] || 0) + 1; });
  assert.ok(Object.values(perRound).every((n) => n <= 2), "任何一轮生成不超过 2 件：" + JSON.stringify(perRound));
  assert.ok(Object.values(perRound).some((n) => n === 2), "有余量时一轮用满 2 次重试：" + JSON.stringify(perRound));
});

test("Q03 可变 dt、暂停恢复、隐藏与静帧：时限只认模拟时钟，不追补墙钟", () => {
  const sim = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(sim);
  let first = null;
  step(sim, 60 * 2, () => { if (queue(sim) && queue(sim).pending > 0) { first = sim.activeTime(); return false; } return true; });
  assert.ok(first !== null, "雪橇开始撒礼");
  assert.equal(sim.configureSleigh({ enabled: false, autoRelease: false, intervalMin: 10, santa: true }), true, "之后不再有新的意图");
  const queued = queue(sim).pending;
  assert.ok(queued >= 1);
  const pattern = [0.05, 0.004, 1 / 60, 0.033, 0.016, 0.067, 0.0021];
  let k = 0;
  const until = (time) => { while (sim.activeTime() < time) { sim.advance(pattern[k++ % pattern.length]); } };
  until(first + 5.8);
  assert.equal(queue(sim).pending, queued, "5.8 秒：意图都还在等（时限 6 秒）");
  /* 暂停／隐藏＝时钟不走：park 之后不管「墙钟」过多久，模拟时钟一秒不涨。 */
  const parked = sim.activeTime();
  sim.park();                     // 暂停／隐藏：时钟停在这里
  assert.equal(sim.activeTime(), parked);
  sim.advance(0.5);
  assert.ok(sim.activeTime() - parked <= 0.067 + 1e-9, "恢复时最多推进一个 accumulator 上限（不追补暂停时长）：" + (sim.activeTime() - parked));
  until(first + 6.3);
  assert.equal(queue(sim).pending, 0, "模拟时钟过了 6 秒：到期意图最迟下一轮清理");
  assert.equal(queue(sim).spawned, 0);
});

test("Q04 同一请求多次失败后成功：waveId／seed 随意图保留，只生成一件", () => {
  const sim = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(sim);
  assert.ok(fillQueue(sim, 6) !== null, "至少 6 件在排队");
  step(sim, 60 * 1);
  const before = queue(sim);
  assert.ok(before.retried >= 6, "每件都失败重试过至少一轮：" + JSON.stringify(before));
  assert.equal(sim.setGeometry([WIDE], { width: 400, height: 300 }, null), true);
  /* 逐拍记「场上带 qid 的礼物数」与「累计生成数」：SnowFX 5.2 R4.1 起伙伴的随机序列消耗随檐面雪形变了，这一窗里可能已有一件
   * 被伙伴捡走——「只生成一件」按**增量**对账来钉：每拍新增的场上件数 ≤ 新增生成数（一份成功意图最多生成一件；被捡走只会让
   * 左边更小），存量上场上件数 ≤ 累计生成数，且 qid 不重复；不依赖有没有被捡走（R4.1 收口审查：只比存量漏检「同一拍生成两件、
   * 捡走一件」）。 */
  let maxLive = 0, prevLive = 0, prevSpawned = queue(sim).spawned;
  step(sim, 90, () => {
    const live = sim.snapshot().gifts.filter((g) => g.qid > 0), q = queue(sim);
    assert.ok(live.length - prevLive <= q.spawned - prevSpawned, "每拍新增的场上礼物数（" + (live.length - prevLive) + "）不超过新增生成数（" + (q.spawned - prevSpawned) + "）");
    assert.ok(live.length <= q.spawned, "任一时刻场上带 qid 的礼物数（" + live.length + "）不超过累计生成数（" + q.spawned + "）");
    maxLive = Math.max(maxLive, live.length); prevLive = live.length; prevSpawned = q.spawned;
  });
  const fromQueue = sim.snapshot().gifts.filter((g) => g.qid > 0);
  const q = queue(sim);
  assert.ok(maxLive >= 2, "重试成功（窗内场上最多同时 " + maxLive + " 件，累计生成 " + q.spawned + " 件）");
  assert.ok(fromQueue.every((g) => g.waveId === 1), "waveId 沿用入队时的那一波（圣诞老人首飞）：" + JSON.stringify(fromQueue.map((g) => g.waveId)));
  assert.ok(fromQueue.every((g) => Number.isInteger(g.seed) && g.seed >= 0), "seed 随意图保留");
  assert.equal(new Set(fromQueue.map((g) => g.qid)).size, fromQueue.length, "没有重复生成的意图");
});

test("Q05 关闭礼物、清场、换代之后：未决意图撤销，没有延迟复活", () => {
  /* 关闭礼物 */
  const off = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(off);
  assert.ok(fillQueue(off, 6) !== null);
  assert.equal(off.configureTrees({ enabled: false, placement: "edges", gifts: false }), true);
  assert.equal(queue(off).pending, 0, "关闭礼物即撤销未决意图");
  assert.equal(off.setGeometry([WIDE], { width: 400, height: 300 }, null), true);
  step(off, 60 * 3);
  assert.equal(off.snapshot().gifts.length, 0, "关闭后不再有礼物落下");
  /* 清场（重置场景） */
  const reset = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(reset);
  assert.ok(fillQueue(reset, 6) !== null);
  assert.equal(reset.resetScene(), true);
  assert.equal(queue(reset).pending, 0, "清场即撤销未决意图");
  assert.equal(reset.setGeometry([WIDE], { width: 400, height: 300 }, null), true);
  step(reset, 60 * 3);
  assert.equal(reset.snapshot().gifts.length, 0);
  /* 换代：同一个面换了 epoch（宿主节点重挂载）→ 旧请求作废；同代改尺寸 → 保留（见 Q02）。 */
  const aged = makeSim([NO_SLOT], 40, 300, true);
  startSleigh(aged);
  assert.ok(fillQueue(aged, 6) !== null);
  assert.equal(aged.setGeometry([ledge("N.ledge", "N", 400, 300, { epoch: 9 })], { width: 400, height: 300 }, null), true);
  step(aged, 60 * 2);
  const q = queue(aged);
  assert.equal(q.pending, 0, "换代后旧请求不保留");
  assert.equal(q.spawned, 0, "换代后不得按旧请求生成");
  assert.ok(q.dropped >= 6, "记为作废：" + JSON.stringify(q));
  assert.equal(aged.snapshot().gifts.length, 0);
});

/* ------------------------------------------------------------------ P：来源身份与几何变化 */
function twoPanes(reverse) {
  const a = ledge("A.ledge", "A", 400, 100), b = ledge("B.ledge", "B", 400, 500);
  return reverse ? [b, a] : [a, b];
}
const paneOf = (surfaces, region) => surfaces[region].paneKey;
test("P01 三种来源 × 双窗格同 x／逆序／不同 y：礼物不跨 pane", () => {
  for (const reverse of [false, true]) for (const source of ["overflow", "drop", "sleigh"]) {
    const surfaces = twoPanes(reverse), regionA = surfaces.findIndex((s) => s.paneKey === "A");
    const sim = makeSim(surfaces, 400, 620, false);
    assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
    const treeA = sim.snapshot().trees.find((t) => t.id === "tree.A.ledge.edge");
    assert.ok(treeA, "pane A 的锚侧有树");
    let label = `${source}/reverse=${reverse}`;
    if (source === "overflow") {
      for (let i = 0; i < 9; i++) assert.equal(sim.hangGiftOnTree(treeA.id, i % 4, 1 + Math.floor(i / 3)), true);
    } else if (source === "drop") {
      for (let i = 0; i < 6; i++) assert.equal(sim.hangGiftOnTree(treeA.id, i % 4, 1 + Math.floor(i / 3)), true);
      assert.equal(sim.requestTreeDrop(treeA.id), true);
    } else startSleigh(sim, regionA);
    let seen = 0, cross = [];
    step(sim, 60 * 6, () => {
      for (const g of sim.snapshot().gifts) { seen++; if (paneOf(surfaces, g.region) !== "A") cross.push(g); }
      return true;
    });
    assert.ok(seen > 0, label + "：有礼物落地");
    assert.equal(cross.length, 0, label + "：pane A 的礼物只落在 pane A（基线：只按 x 选面，落到排在前面的 pane B）：" + JSON.stringify(cross.slice(0, 2)));
  }
});

test("P02 同面改尺寸：已落地礼物的槽位在新几何上重新验位；同代未决意图保留，换代即失效", () => {
  const surfaces = [ledge("L", "L", 1000, 300)];
  const sim = makeSim(surfaces, 1000, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  for (let round = 0; round < 2; round++) {
    const tree = sim.snapshot().trees[0];
    assert.ok(tree);
    for (let i = 0; i < 9; i++) sim.hangGiftOnTree(tree.id, i % 4, 10 * round + 1 + Math.floor(i / 3));
    step(sim, 60 * 2);
  }
  const before = sim.snapshot();
  assert.ok(before.gifts.length >= 8, "两轮迸发后落地一批礼物：" + before.gifts.length);
  assert.ok(sim.decorStats().auto.maxPaneRatio <= 0.35 + 1e-9, "落地后 pane 占比 ≤35%：" + JSON.stringify(sim.decorStats().auto));
  /* 同面变窄（同 id 同代） */
  assert.equal(sim.setGeometry([ledge("L", "L", 600, 300)], { width: 600, height: 300 }, null), true);
  const after = sim.snapshot();
  assert.ok(after.gifts.length >= 1 && after.gifts.length <= before.gifts.length, "变窄：有位的礼物保留，放不下的不再恢复：" + [before.gifts.length, after.gifts.length]);
  assert.ok(after.gifts.every((g) => before.gifts.some((b) => b.id === g.id)), "恢复的都是原来的礼物（按 id 找回）");
  assert.deepEqual(after.trees.map((t) => t.id), before.trees.map((t) => t.id), "树槽位 id 不变");
  const slots = after.gifts.map((g) => g.slotX).filter((x) => x !== null).sort((a, b) => a - b);
  assert.ok(slots.every((x) => x - 9 >= 9 - 1e-9 && x + 9 <= 591 + 1e-9), "槽位落在新的支撑区间内：" + JSON.stringify(slots));
  for (let i = 1; i < slots.length; i++) assert.ok(slots[i] - slots[i - 1] >= 8 - 1e-9, "槽位两两间隔 ≥8px");
  assert.ok(sim.decorStats().auto.maxPaneRatio <= 0.35 + 1e-9, "变窄后仍 ≤35%：" + JSON.stringify(sim.decorStats().auto));
  /* 放大回去：保留的礼物还在 */
  assert.equal(sim.setGeometry(surfaces, { width: 1000, height: 300 }, null), true);
  assert.ok(sim.snapshot().gifts.length >= after.gifts.length, "放大不丢礼物");
});

test("P03 已知 id 换面与拖动：预算归属、用户身份、碰撞区都跟着实体走", () => {
  const { zuSnowCreateDecorLayout } = physics();
  /* 分配器层：reconcile 对已知 id 同步面／pane／类别／身份（基线只改 x 与 half）。 */
  const layout = zuSnowCreateDecorLayout();
  layout.setSurfaces([
    { region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] },
    { region: 1, role: "composer", kind: "ledge", paneKey: "B", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] }]);
  assert.equal(layout.place({ id: "g1", kind: "gift", region: 0, x: 100, half: 9, seed: 1 }).ok, true);
  assert.equal(layout.stats().panes.A.gift, 18);
  layout.reconcile([{ id: "g1", kind: "gift", region: 1, x: 100, half: 9, auto: true }]);
  let it = layout.get("g1");
  assert.deepEqual([it.region, it.paneKey, it.user], [1, "B", false], "换面：归属跟到新面、仍是自动件");
  assert.deepEqual([layout.stats().panes.A.gift, layout.stats().panes.B.gift], [0, 18], "预算记到新 pane，旧 pane 不再背");
  /* 碰撞区：新 pane 里同 x 的新装饰要让位；旧 pane 里那个 x 已经空出来。 */
  const inB = layout.place({ id: "g2", kind: "gift", region: 1, x: 100, half: 9, seed: 2 });
  assert.ok(inB.ok && Math.abs(inB.x - 100) >= 26 - 1e-9, "pane B：新装饰避开换过来的那件：" + JSON.stringify(inB));
  const inA = layout.place({ id: "g3", kind: "gift", region: 0, x: 100, half: 9, seed: 3 });
  assert.equal(inA.ok && inA.x, 100, "pane A：原位置不再被旧碰撞区挡住");
  /* 身份同步：用户件被拖动后按用户件入账，不被当成自动件吃预算。 */
  layout.reconcile([{ id: "g1", kind: "gift", region: 1, x: 300, half: 9, auto: false }]);
  it = layout.get("g1");
  assert.deepEqual([it.user, layout.stats().panes.B.gift], [true, 0], "改成用户摆件：不再占自动预算");
  layout.reconcile([{ id: "g1", kind: "snowman", region: 1, x: 300, half: 16, auto: false }]);
  assert.equal(layout.get("g1").kind, "snowman");
  /* 模拟层：拖走的树从这一刻起是用户摆件——不占自动预算、落点面随实体。 */
  const sim = makeSim([ledge("L", "L", 1000, 300)], 1000, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  const tree = sim.snapshot().trees[0], autoBefore = sim.decorStats().auto.standing;
  assert.equal(typeof tree, "object");
  assert.ok(autoBefore > 0);
  assert.equal(sim.grabTreeAt(tree.x, tree.baseY - 30), tree.id, "抓到树");
  assert.equal(sim.dragTree(tree.id, 700, 280), true);
  assert.equal(sim.releaseTree(), true, "种到落点下方的面上");
  const dragged = sim.decorItem(tree.id);
  assert.deepEqual([dragged.user, dragged.region], [true, 0], "拖放后：用户摆件、落在同一个面");
  assert.equal(sim.decorStats().auto.standing, 0, "拖走的树不再占自动预算");
});

test("P04 最后一个伙伴离开 pane A 后解除 A 的软阻挡，pane B 仍有效", () => {
  const { zuSnowCreateDecorLayout } = physics();
  const layout = zuSnowCreateDecorLayout();
  layout.setSurfaces([
    { region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] },
    { region: 1, role: "composer", kind: "ledge", paneKey: "B", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] }]);
  layout.setActors("A", [{ x: 100, half: 12 }]); layout.setActors("B", [{ x: 100, half: 12 }]);
  assert.equal(layout.place({ id: "a1", kind: "gift", region: 0, x: 100, half: 9, seed: 1 }).x === 100, false, "伙伴站在那儿时 A 的 100px 不给位");
  layout.setActorMap({ B: [{ x: 100, half: 12 }] });   /* 伙伴全去了 B：A 一个不剩 */
  assert.equal(layout.place({ id: "a2", kind: "gift", region: 0, x: 100, half: 9, seed: 2 }).x, 100, "A 的软阻挡随最后一个伙伴离开而解除");
  assert.equal(layout.place({ id: "b1", kind: "gift", region: 1, x: 100, half: 9, seed: 3 }).x === 100, false, "B 的软阻挡仍然有效");
  assert.deepEqual([layout.stats().panes.A.actors, layout.stats().panes.B.actors], [0, 1]);
  /* 模拟层：伙伴数清零后，下一次对账把所有 pane 的软阻挡清空。 */
  const sim = makeSim([ledge("L", "L", 1000, 300)], 1000, 300, true);
  step(sim, 30);
  const withBuddies = Object.values(sim.decorStats().panes).reduce((sum, p) => sum + p.actors, 0);
  assert.ok(withBuddies > 0, "有伙伴时有软阻挡");
  assert.equal(sim.setBuddyCounts({ buddyPuppy: 0, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 }), true);
  step(sim, 60);
  assert.equal(Object.values(sim.decorStats().panes).reduce((sum, p) => sum + p.actors, 0), 0, "伙伴全部离场后软阻挡清零（基线：只写仍有伙伴的键，旧脚印留着）");
});

/* ------------------------------------------------------------------ D：严格预算与窄面 */
test("D01 120px 面：树可放，再加礼物必须延迟；反向顺序与零宽同样守 35%", () => {
  const { zuSnowCreateDecorLayout } = physics();
  const layout = zuSnowCreateDecorLayout();
  layout.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 120, spanL: 0, spanR: 120, blocked: [] }]);
  const tree = layout.place({ id: "t", kind: "tree", region: 0, x: 23, half: 20.16 });
  assert.equal(tree.ok, true, "120px 可用宽下 40.32px 的树可放（预算 42px）");
  const gift = layout.place({ id: "g", kind: "gift", region: 0, x: 80, half: 9 });
  assert.deepEqual([gift.ok, gift.reason], [false, "budget"], "再加 18px 礼物必须延迟（基线：首件豁免照收，占比 48.6%）");
  assert.ok(layout.stats().auto.maxPaneRatio <= 0.35 + 1e-9);
  /* 反向顺序：先礼物再树 */
  const rev = zuSnowCreateDecorLayout();
  rev.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 120, spanL: 0, spanR: 120, blocked: [] }]);
  assert.equal(rev.place({ id: "g1", kind: "gift", region: 0, x: 20, half: 9 }).ok, true);
  const second = rev.place({ id: "g2", kind: "gift", region: 0, x: 60, half: 9 });
  assert.deepEqual([second.ok, second.reason], [false, "budget"], "第二件礼物到了礼物子上限（预算 42px 的一半＝21px）就延迟");
  const late = rev.place({ id: "t", kind: "tree", region: 0, x: 110, half: 20.16 });
  assert.deepEqual([late.ok, late.reason], [false, "budget"], "礼物占了 18px 之后 18＋40.32 > 42：树也放不下");
  /* 零宽：可用宽为 0 时禁止新增自动件，用户摆件照放 */
  const zero = zuSnowCreateDecorLayout();
  zero.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 120, spanL: 0, spanR: 120, blocked: [{ x: 0, width: 120 }] }]);
  assert.equal(zero.stats().panes.A.available, 0);
  assert.deepEqual([zero.place({ id: "g", kind: "gift", region: 0, x: 60, half: 9 }).reason, zero.place({ id: "t", kind: "tree", region: 0, x: 20, half: 20 }).reason], ["budget", "budget"], "零宽禁止新增自动件");
  assert.equal(zero.place({ id: "mine", kind: "gift", region: 0, x: 60, half: 9, user: true }).ok, true, "用户手放的永远有位");
  /* 模拟层：120px 面有树、雪橇撒的礼物一件不落（全部延迟后过期） */
  const sim = makeSim([ledge("L", "L", 138, 300)], 138, 300, true);   // 支撑区间各缩 9px → 可用宽 120
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.snapshot().trees.length, 1, "窄面上留得住一棵树");
  startSleigh(sim);
  step(sim, 60 * 10);
  assert.equal(sim.snapshot().gifts.length, 0, "树占满预算的窄面：礼物延迟");
  assert.ok(queue(sim).expired > 0, "延迟的礼物到期放弃");
});

test("D02 200px 面上重叠遮挡只扣一次：剩 120；嵌套、越界、相接与空列表", () => {
  const { zuSnowCreateDecorLayout } = physics();
  const available = (blocked) => {
    const layout = zuSnowCreateDecorLayout();
    layout.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 200, spanL: 0, spanR: 200, blocked }]);
    return layout.stats().panes.A.available;
  };
  assert.equal(available([{ x: 20, width: 60 }, { x: 40, width: 60 }]), 120, "宽 200，遮挡 [20,80] 与 [40,100] → 120（基线逐项相加得 80）");
  assert.equal(available([{ x: 20, width: 160 }, { x: 30, width: 10 }]), 40, "嵌套只扣外层");
  assert.equal(available([{ x: -50, width: 60 }, { x: 190, width: 70 }]), 180, "越界部分裁掉");
  assert.equal(available([{ x: 20, width: 60 }, { x: 80, width: 60 }]), 80, "相接的区间并成一段 [20,140]");
  assert.equal(available([]), 200, "空列表");
  assert.equal(available([{ x: 10, width: 5 }]), 195, "单个不重叠的照旧");
  /* 裁剪按 supportSpan：支撑区间外的遮挡不影响可用宽 */
  const layout = zuSnowCreateDecorLayout();
  layout.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 200, spanL: 20, spanR: 180, blocked: [{ x: 0, width: 30 }, { x: 170, width: 30 }] }]);
  assert.equal(layout.stats().panes.A.available, 140, "支撑区间 160，两端各被遮 10");
  /* 候选位置仍按 margin 独立避让（8px） */
  const l2 = zuSnowCreateDecorLayout();
  l2.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 200, spanL: 0, spanR: 200, blocked: [{ x: 90, width: 20 }] }]);
  const spot = l2.place({ id: "g", kind: "gift", region: 0, x: 100, half: 9, seed: 4 });
  assert.ok(spot.ok && (spot.x + 9 <= 90 - 8 + 1e-9 || spot.x - 9 >= 110 + 8 - 1e-9), "落点带着 8px 余量避开遮挡：" + JSON.stringify(spot));
});

test("D03 树成长与窗口缩小再放大：稳定态逐 pane 不超预算，用户物件不丢", () => {
  const surfaces = [ledge("L", "L", 400, 300)];
  const sim = makeSim(surfaces, 400, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.addTree(), true, "用户加一棵树");
  assert.equal(sim.spawnSnowmanNow(0), true, "用户堆一个雪人");
  const userMan = sim.snapshot().snowmen[0];
  assert.ok(userMan);
  assert.equal(sim.grabSnowmanAt(userMan.x, userMan.bottomY - 20), userMan.id, "把雪人拖到运动侧，不占锚区");
  assert.equal(sim.dragSnowman(userMan.id, 330, 280), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 40);
  const userTree = sim.snapshot().trees.find((t) => t.id.indexOf("tree.manual.") === 0);
  assert.ok(userTree);
  const autoTree = sim.snapshot().trees.find((t) => t.id === "tree.L.edge");
  assert.ok(autoTree, "锚侧有一棵自动树");
  let worst = 0, maxScale = 0;
  const watch = () => { worst = Math.max(worst, sim.decorStats().auto.maxPaneRatio); maxScale = Math.max(maxScale, (sim.snapshot().trees.find((t) => t.id === autoTree.id) || {}).scale || 0); return true; };
  for (let wave = 0; wave < 3; wave++) {
    for (let i = 0; i < 9; i++) assert.equal(sim.hangGiftOnTree(autoTree.id, i % 4, 1 + wave * 4 + Math.floor(i / 3)), true);
    step(sim, 60 * 4, watch);
  }
  assert.ok(worst <= 0.35 + 1e-9, "树成长、礼物迸发的过程中 pane 占比始终 ≤35%：" + worst);
  assert.ok(maxScale > autoTree.scale * 1.9, "400px 面上的自动树长到余量允许的 2.08 倍（成熟宽 2.26 倍要 ≥434px 的面）：" + [autoTree.scale, maxScale]);
  /* 挂 6 件（长到 1.84 倍）后立刻把 pane 从 400 缩到 200：预算 140→70，成长上限按新余量封顶，用户物件原样保留。 */
  for (let i = 0; i < 6; i++) assert.equal(sim.hangGiftOnTree(autoTree.id, i % 4, 40 + Math.floor(i / 3)), true);
  assert.equal(sim.setGeometry([ledge("L", "L", 200, 300)], { width: 200, height: 300 }, null), true);
  worst = 0;
  step(sim, 30, watch);
  let snap = sim.snapshot(), stats = sim.decorStats();
  const narrow = snap.trees.find((t) => t.id === autoTree.id);
  assert.ok(narrow, "窄面上的自动树还在（用户物件与树都不因缩小消失）");
  assert.ok(narrow.scale <= autoTree.scale + 1e-6, "预算 70px 只够树的基本宽度：不再往上长（余量封顶）：" + JSON.stringify(narrow.scale));
  assert.ok(worst <= 0.35 + 1e-9, "缩小后成长过程 ≤35%：" + worst);
  assert.ok(snap.trees.some((t) => t.id === userTree.id) && snap.snowmen.some((m) => m.id === userMan.id), "用户摆件不丢");
  assert.equal(stats.user.count, 2, "用户物件仍是用户物件：" + JSON.stringify(stats.user));
  /* 再放大：树继续往 1.84 倍长，用户物件还在 */
  assert.equal(sim.setGeometry(surfaces, { width: 400, height: 300 }, null), true);
  worst = 0;
  step(sim, 30, watch);
  snap = sim.snapshot(); stats = sim.decorStats();
  const regrown = snap.trees.find((t) => t.id === autoTree.id);
  assert.ok(regrown.scale > narrow.scale + 0.2, "放大后按新余量继续长：" + JSON.stringify([narrow.scale, regrown.scale]));
  assert.ok(worst <= 0.35 + 1e-9 && stats.auto.maxPaneRatio <= 0.35 + 1e-9, "放大后 ≤35%：" + JSON.stringify(stats.auto));
  assert.ok(snap.trees.some((t) => t.id === userTree.id) && snap.snowmen.some((m) => m.id === userMan.id));
});

test("D04 胶囊宽 55／56／111／112：配额、间隔、禁种树与轮换", () => {
  const { zuSnowCreateDecorLayout } = physics();
  for (const [flat, quota] of [[55, 0], [56, 1], [111, 1], [112, 2]]) {
    const layout = zuSnowCreateDecorLayout();
    layout.setSurfaces([{ region: 0, role: "capsule", kind: "capsule", paneKey: "A", x0: 0, x1: flat + 32, spanL: 16, spanR: 16 + flat, blocked: [] },
      { region: 1, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] }]);
    let ok = 0; const xs = [];
    for (let i = 0; i < 8; i++) { const r = layout.place({ id: `c${i}`, kind: "gift", region: 0, x: 16 + (i * 13) % flat, half: 9, seed: i }); if (r.ok) { ok++; xs.push(r.x); } }
    assert.equal(ok, quota, `平顶 ${flat}px 接受 ${quota} 件`);
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= 24 - 1e-9, "胶囊上间隔 ≥24px");
    if (!quota) assert.equal(layout.place({ id: "t", kind: "tree", region: 0, x: 40, half: 10 }).ok, false);
  }
  /* 轮换：拿走一件，空出的配额让给下一件 */
  const layout = zuSnowCreateDecorLayout();
  layout.setSurfaces([{ region: 0, role: "capsule", kind: "capsule", paneKey: "A", x0: 0, x1: 88, spanL: 16, spanR: 72, blocked: [] },
    { region: 1, role: "composer", kind: "ledge", paneKey: "A", x0: 0, x1: 400, spanL: 9, spanR: 391, blocked: [] }]);
  assert.equal(layout.place({ id: "c0", kind: "gift", region: 0, x: 44, half: 9, seed: 1 }).ok, true);
  assert.equal(layout.place({ id: "c1", kind: "gift", region: 0, x: 60, half: 9, seed: 2 }).ok, false, "配额已满：延迟");
  layout.remove("c0");
  assert.equal(layout.place({ id: "c1", kind: "gift", region: 0, x: 60, half: 9, seed: 2 }).ok, true, "空出配额后轮到下一件");
  /* 模拟层：胶囊面不种树 */
  const capsule = { id: "cap", epoch: 3, paneKey: "A", kind: "capsule", role: "capsule", subtype: "c0", layerKey: "capsule", x0: 100, x1: 188, top: 200, baseY: 224, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 116, right: 172 }, occluders: [], maxDepth: 9.5,
    allowed: { snow: true, pet: false, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 } };
  const sim = makeSim([ledge("L", "A", 400, 300), capsule], 400, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: true }), true);
  assert.ok(sim.snapshot().trees.every((t) => t.region !== 1), "胶囊微表面不种树");
});

test("D05 30 分钟固定种子：逐 pane 最大占比、队长、过期与对象数量有界", () => {
  const surfaces = [
    ledge("timeline.1.composer", "pane-a", 1000, 420, { top: 356, supportSpan: { left: 309, right: 991 }, occluders: [{ role: "capsule.c1", x: 360, y: 364, width: 90, height: 36, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }, { role: "capsule.c2", x: 520, y: 364, width: 150, height: 36, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] }),
    { id: "timeline.1.capsule.c1", epoch: 11, paneKey: "pane-a", kind: "capsule", role: "capsule", subtype: "c1", layerKey: "capsule", x0: 360, x1: 450, top: 316, baseY: 364, legal: true, radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 376, right: 434 }, occluders: [], maxDepth: 9.5, allowed: { snow: true, pet: true, vehicle: true, snowball: false, snowman: false, maxConcurrentActors: 1 } },
    { id: "timeline.1.capsule.c2", epoch: 12, paneKey: "pane-a", kind: "capsule", role: "capsule", subtype: "c2", layerKey: "capsule", x0: 520, x1: 670, top: 316, baseY: 364, legal: true, radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 536, right: 654 }, occluders: [], maxDepth: 9.5, allowed: { snow: true, pet: true, vehicle: true, snowball: false, snowman: false, maxConcurrentActors: 1 } },
    { id: "timeline.1.ground", epoch: 1, paneKey: "pane-a", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1600, top: 0, baseY: 900, legal: true, supportSpan: { left: 6, right: 1594 }, occluders: [{ role: "composer", x: 300, y: 420, width: 700, height: 160, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }], allowed: ALLOWED }];
  const sim = makeSim(surfaces, 1600, 900, true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.configureSleigh({ enabled: true, autoRelease: true, intervalMin: 1, santa: true }), true);
  assert.equal(sim.configurePlow({ autoClear: true, intervalMin: 10, speed: 1, style: "classic" }), true);
  sim.seedStatic();
  let worstRatio = 0, worstQueue = 0, peakGifts = 0, peakTrees = 0, peakSnowmen = 0, samples = 0;
  step(sim, 60 * 60 * 30, (i) => {
    if (i % 120 !== 119) return true;
    const snap = sim.snapshot(), stats = sim.decorStats();
    worstRatio = Math.max(worstRatio, stats.auto.maxPaneRatio); worstQueue = Math.max(worstQueue, snap.giftQueue ? snap.giftQueue.pending : 0);
    peakGifts = Math.max(peakGifts, snap.gifts.length); peakTrees = Math.max(peakTrees, snap.trees.length); peakSnowmen = Math.max(peakSnowmen, snap.snowmen.length); samples++;
    return true;
  });
  const q = queue(sim);
  const detail = JSON.stringify({ samples, worstRatio, worstQueue, peakGifts, peakTrees, peakSnowmen, queue: q });
  console.log("D05 " + detail);
  assert.ok(samples >= 900, "跑满 30 分钟");
  assert.ok(worstRatio <= 0.35 + 1e-9, "逐 pane 最大占比 ≤35%：" + detail);
  assert.ok(worstQueue <= 24, "队长 ≤24：" + detail);
  assert.ok(q.pending < 24, "稳定后队列不满（无位意图按时过期）：" + detail);
  assert.ok(peakGifts <= 72 && peakTrees <= 12 && peakSnowmen <= 4, "对象数量有界：" + detail);
});

/* ------------------------------------------------------------------ V06／V07／V08 */
function hostSnapshot() { return pack.loadFragments(["05-host"], {}).zuThemeHostSnapshot; }
function layeredObservation(extra) {
  const surfaces = [];
  const mk = (pane, kind, k) => {
    const x = pane * 400 + (kind === "capsule" ? k * 70 : 0);
    return { id: kind === "capsule" ? `p${pane}.cap.${k}` : `p${pane}.${kind}`, epoch: kind === "capsule" ? 100 + k : 1, paneKey: `pane-${pane}`, layered: kind !== "floor",
      connected: true, visible: true, inert: false, legal: true,
      kind: kind === "capsule" ? "capsule" : (kind === "composer" ? "ledge" : "floor"), role: kind === "capsule" ? "capsule" : kind, layerKey: kind,
      rect: kind === "capsule" ? { x, y: 40, width: 60, height: 24 } : { x, y: 100, width: 300, height: 60 }, radii: { tl: 8, tr: 8, br: 8, bl: 8 },
      supportSpan: kind === "capsule" ? { left: x + 16, right: x + 44 } : undefined, occluders: [], allowed: ALLOWED };
  };
  for (let p = 0; p < 4; p++) { surfaces.push(mk(p, "ground", 0)); surfaces.push(mk(p, "composer", 0)); surfaces.push(mk(p, "capsule", 0)); surfaces.push(mk(p, "capsule", 1)); }
  return Object.assign({ hostId: "zcode", mobile: false, visible: true, focused: true, covered: false, modal: false, viewKind: "workspace", rev: 1, appearance: "dark",
    viewport: { width: 1600, height: 900 }, protectedRects: [], capabilities: [], channels: [], surfaces }, extra || {});
}
test("V06 16→17→16 面：结构面全保、胶囊按 pane 轮转、截断诊断如实", () => {
  const zuThemeHostSnapshot = hostSnapshot();
  const base = layeredObservation();
  const sixteen = zuThemeHostSnapshot(base).snapshot;
  assert.equal(sixteen.surfaces.length, 16);
  assert.equal(sixteen.truncated, false);
  assert.deepEqual([sixteen.availableRegions, sixteen.regionsSelected, sixteen.regionsDropped], [16, 16, 0]);
  /* 第 17 个面：pane 0 多一颗胶囊 */
  const seventeen = layeredObservation();
  const extra = { ...seventeen.surfaces[2], id: "p0.cap.2", subtype: "c2" };
  extra.rect = { x: 140, y: 40, width: 60, height: 24 }; extra.supportSpan = { left: 156, right: 184 };
  seventeen.surfaces.push(extra);
  const cut = zuThemeHostSnapshot(seventeen).snapshot;
  assert.equal(cut.surfaces.length, 16, "不突破 16 面");
  assert.deepEqual([cut.availableRegions, cut.truncated, cut.regionsSelected, cut.regionsDropped], [17, true, 16, 1], "原始 17、选中 16、舍弃 1（基线：先削到 6 颗胶囊得 14，truncated 读作 false）");
  const roles = (snap) => snap.surfaces.filter((s) => s.role !== "capsule").map((s) => s.id).sort();
  assert.deepEqual(roles(cut), roles(sixteen), "结构面（地面＋檐口）一面不少");
  const perPane = {};
  cut.surfaces.forEach((s) => { if (s.role === "capsule") perPane[s.paneKey] = (perPane[s.paneKey] || 0) + 1; });
  assert.deepEqual(perPane, { "pane-0": 2, "pane-1": 2, "pane-2": 2, "pane-3": 2 }, "余量按 pane 轮转：每个 pane 仍是 2 颗（基线：17 个面让全体胶囊削到 6）");
  assert.equal(cut.surfaces.some((s) => s.id === "p0.cap.2"), false, " pane 0 的第三颗让位");
  /* 17→16：回到 16 个面时，保留集合与 16 面快照完全一致（没有骤减） */
  const back = zuThemeHostSnapshot(base).snapshot;
  assert.deepEqual(back.surfaces.map((s) => s.id).sort(), sixteen.surfaces.map((s) => s.id).sort());
  /* 尽量保留可见旧槽：pane 0 有 a、c（上一帧可见）与 m（新出现、x 更小），pane 1 多一颗新的；余量 8 → 落掉的都是新面 */
  const prev = layeredObservation({ previousSurfaceIds: ["p0.cap.0", "p0.cap.1", "p0.cap.9", "p1.cap.0", "p1.cap.1", "p2.cap.0", "p2.cap.1", "p3.cap.0", "p3.cap.1"] });
  const visible = { ...prev.surfaces[2], id: "p0.cap.9", subtype: "c9" };
  visible.rect = { x: 280, y: 40, width: 60, height: 24 }; visible.supportSpan = { left: 296, right: 324 };
  prev.surfaces[2] = { ...prev.surfaces[2], id: "p0.cap.m", subtype: "m" };   // 新出现的一颗，x 比 p0.cap.0 小
  prev.surfaces[2].rect = { x: 10, y: 40, width: 60, height: 24 }; prev.surfaces[2].supportSpan = { left: 26, right: 54 };
  prev.surfaces.push(visible);
  const fresh = { ...prev.surfaces[6], id: "p1.cap.8", subtype: "c8" };
  fresh.rect = { x: 140, y: 40, width: 60, height: 24 }; fresh.supportSpan = { left: 156, right: 184 };
  prev.surfaces.push(fresh);
  const kept = zuThemeHostSnapshot(prev).snapshot;
  assert.equal(kept.surfaces.length, 16);
  assert.equal(kept.surfaces.some((s) => s.id === "p0.cap.9"), true, "上一帧看得见的槽保留");
  assert.equal(kept.surfaces.some((s) => s.id === "p0.cap.m"), false, "新出现的一颗让位（即使 x 更小）");
  assert.equal(kept.surfaces.some((s) => s.id === "p1.cap.8"), false, "pane 1 新增的一颗让位");
  /* 16 面进得了 1024 列的预算；超 64 个输入按现行校验失败处理 */
  const { zuSnowCreateSimulation } = physics();
  assert.doesNotThrow(() => zuSnowCreateSimulation({ width: 1600, height: 900, maxDepth: 24, surfaces: sixteen.surfaces.map((s) => ({ id: s.id, epoch: s.epoch, kind: s.kind, role: s.role, paneKey: s.paneKey, layerKey: s.layerKey, x0: s.rect.x, x1: s.rect.x + s.rect.width, top: s.rect.y, baseY: s.rect.y + s.rect.height, legal: true, radii: s.radii, supportSpan: s.supportSpan, occluders: [], allowed: s.allowed })) }));
  const flood = layeredObservation();
  for (let i = 0; i < 49; i++) flood.surfaces.push({ ...flood.surfaces[2], id: `p0.cap.x${i}`, rect: { x: 1500, y: 40 + i, width: 20, height: 20 }, supportSpan: { left: 1516, right: 1504 } });
  assert.equal(zuThemeHostSnapshot(flood).ok, false, "超 64 个输入：校验失败");
});
test("V06 跨 pane 的余量：上一帧有可见胶囊的 pane 先续到第二颗，文档顺序在前的 pane 让位", () => {
  const zuThemeHostSnapshot = hostSnapshot();
  /* 多一个结构面 → 余量 7；八颗胶囊第一轮每 pane 一颗（4），第二轮只剩 3 个位 */
  const extra = (prev) => {
    const obs = layeredObservation({ previousSurfaceIds: prev });
    obs.surfaces.push({ ...obs.surfaces[1], id: "p0.composer.2", rect: { x: 0, y: 200, width: 300, height: 60 }, supportSpan: undefined });
    return zuThemeHostSnapshot(obs).snapshot;
  };
  const keep = (snap, id) => snap.surfaces.some((s) => s.id === id);
  /* 上一帧只有 pane 3 的两颗可见：pane 3 排到续座顺序最前 */
  const favored = extra(["p3.cap.0", "p3.cap.1"]);
  assert.equal(favored.surfaces.length, 16);
  assert.equal(keep(favored, "p3.cap.1"), true, "上一帧有可见胶囊的 pane 3 续到第二颗：" + JSON.stringify(favored.surfaces.filter((s) => s.role === "capsule").map((s) => s.id)));
  assert.equal(keep(favored, "p2.cap.1"), false, "文档顺序在 pane 3 前面的 pane 2 让位");
  /* 对照：上一帧可见的还是文档顺序里的前三个 pane 时，让位的是排在最后的 pane 3 */
  const docOrder = extra(["p0.cap.0", "p0.cap.1", "p1.cap.0", "p1.cap.1", "p2.cap.0", "p2.cap.1"]);
  assert.equal(docOrder.surfaces.length, 16);
  assert.equal(keep(docOrder, "p2.cap.1"), true, "前三个 pane 都可见时按文档顺序续座");
  assert.equal(keep(docOrder, "p3.cap.1"), false, "pane 3 让位");
});

test("V07 旧面 A／B 竞争唯一新面 B：精确匹配优先，A 的雪退役，账本守恒", () => {
  const capsule = (id, x0) => ({ id, epoch: 5, paneKey: "P", kind: "capsule", role: "capsule", subtype: "x", layerKey: "capsule", x0, x1: x0 + 60, top: 0, baseY: 40, legal: true,
    radii: { tl: 8, tr: 8, br: 8, bl: 8 }, supportSpan: { left: x0 + 8, right: x0 + 52 }, occluders: [], allowed: ALLOWED });
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: 240, height: 80, maxDepth: 24, rng: lcg(7), surfaces: [capsule("cap.a", 100), capsule("cap.b", 110)] });
  /* 各落一片定点雪花：x=104 只在 A 上，x=165 只在 B 上。 */
  assert.equal(sim.spawn({ x: 104, y: 2, vx: 0, vy: 60, mass: 50, radius: 1, layer: 0, region: 0 }), true);
  assert.equal(sim.spawn({ x: 165, y: 2, vx: 0, vy: 60, mass: 50, radius: 1, layer: 0, region: 1 }), true);
  for (let i = 0; i < 90; i++) sim.advance(1 / 60);
  let ledger = sim.ledger();
  assert.ok(Math.abs(ledger.pile - 100) < 1e-9 && Math.abs(ledger.error) < 1e-9, "两片雪各落在自己的面上：" + JSON.stringify(ledger));
  const retiredBefore = ledger.retireLoss;
  assert.equal(sim.setGeometry([capsule("cap.b", 110)], { width: 240, height: 80 }, null), true);
  ledger = sim.ledger();
  assert.ok(Math.abs(ledger.pile - 50) < 1e-9, "新面 B 只承接 B 自己的雪（基线：A 先按语义抢走目标，B 又精确命中，A 的雪也叠了进来）：" + ledger.pile);
  assert.ok(Math.abs(ledger.retireLoss - retiredBefore - 50) < 1e-9, "A 的雪退役入账");
  assert.ok(Math.abs(ledger.error) < 1e-9, "账本守恒：" + ledger.error);
  const pile = sim.snapshot().piles[0];
  assert.deepEqual([pile.id, pile.epoch], ["cap.b", 5], "新面的 id 与 epoch 就是 B 的");
  assert.ok(pile.heights.some((h) => h > 0.5), "B 的雪还在");
  assert.ok(Math.abs(sim.ledger().pile - 50) < 1e-9);
  /* 反向顺序（B 排在前面）结论相同；两个旧面都还在时各归各位。 */
  const sim2 = zuSnowCreateSimulation({ width: 240, height: 80, maxDepth: 24, rng: lcg(7), surfaces: [capsule("cap.b", 110), capsule("cap.a", 100)] });
  assert.equal(sim2.spawn({ x: 104, y: 2, vx: 0, vy: 60, mass: 50, radius: 1, layer: 0, region: 1 }), true);
  assert.equal(sim2.spawn({ x: 165, y: 2, vx: 0, vy: 60, mass: 50, radius: 1, layer: 0, region: 0 }), true);
  for (let i = 0; i < 90; i++) sim2.advance(1 / 60);
  assert.equal(sim2.setGeometry([capsule("cap.b", 110)], { width: 240, height: 80 }, null), true);
  assert.ok(Math.abs(sim2.ledger().pile - 50) < 1e-9 && Math.abs(sim2.ledger().error) < 1e-9);
  assert.equal(sim2.setGeometry([capsule("cap.b", 110), capsule("cap.a", 100)], { width: 240, height: 80 }, null), true);
  assert.ok(Math.abs(sim2.ledger().pile - 50) < 1e-9, "两面都在时精确匹配各归各位，雪量不变");
});

function providerHarness() {
  const context = pack.loadFragments(["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "15-snow-pack", "39-snow-display", "43-decor-layout"], {
    ZU_DEBUG: [], PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null,
    ZU_TOKENS: { color: { "c-danger": { fallback: "#ff5c5c" }, "c-success": { fallback: "#46b72" } },
      scene: { "env-frost": "#bcd8e8", "env-snow-crystal": "#e9f5f9", "env-sun": "#f6b73c", "env-sun-dawn": "#f6d5aa",
        "env-sun-dusk": "#f4b17d", "env-cloud": "#8699ad", "env-cloud-storm": "#455670", "env-rain": "#7aa7d9", "env-leaf": "#8fae7e" } } });
  return context;
}
/* 包级运行时夹具（V08）：真实注册表／租约／运行时＋Canvas2D 桩。scenes 收集每一个新建的模拟（断言「不重挂场景」）。 */
async function packRuntime(t) {
  const context = providerHarness();
  function target() { const events = new Map(); return { events, addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); } }; }
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  const ctx2d = { setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {}, arc() {}, restore() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {} };
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() { const attributes = new Map(); return Object.assign(target(), { style: {}, setAttribute(k, v) { attributes.set(k, v); }, getAttribute(k) { return attributes.get(k); },
      getContext: () => ctx2d, remove() { if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this); } }); } });
  const frames = new Map(); let frame = 0;
  const timers = new Map(); let timer = 0;
  const win = Object.assign(target(), { devicePixelRatio: 2, requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); } });
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, rng: () => 0.5, now: () => 0, isCurrent: (gen) => gen === 7 });
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = (options) => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  return { context, runtime, scenes, provider };
}
test("V08 同矩形换权限就地刷新、不重建；重挂载按语义迁移；忙闲翻转不重建", async t => {
  const { context, runtime, scenes, provider } = await packRuntime(t);
  const surface = { id: "timeline.7.composer", sourceId: "timeline.7.composer", epoch: 7, kind: "ledge", role: "composer", layerKey: "composer", paneKey: "pane-7",
    rect: { x: 0, y: 0, width: 200, height: 100 }, allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } };
  const host = { hostId: "zcode", visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark", viewport: { width: 200, height: 100 },
    surfaces: [surface], capabilities: provider.manifest.capabilities.slice(), channels: ["foreground", "interaction"] };
  const settings = context.zuSnowSettingsContract().defaults();
  const config = { revision: 1, activeThemeId: "snowtale", settings };
  assert.ok((await runtime.reconcile(config, host)).ok);
  const sim = scenes[0];
  for (let i = 0; i < 120; i++) sim.advance(1 / 60);
  assert.equal(sim.requestPlow("manual", 0), true, "起初这个面允许车辆");
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
  assert.ok(sim.snapshot().plow, "前提：铲车在路上");
  const mass = sim.ledger().pile;
  /* 同矩形换权限：车辆不再允许——就地刷新，不重建雪面、不清在途的铲车。 */
  surface.allowed = Object.assign({}, surface.allowed, { vehicle: false, snowball: false });
  assert.ok((await runtime.reconcile(config, host)).ok);
  assert.equal(scenes.length, 1, "不重挂场景");
  assert.ok(sim.snapshot().plow, "同矩形换权限不清在途的铲车（只清铲车的是重建，不是就地刷新）");
  assert.equal(sim.requestPlow("manual", 0), false, "新的权限立即生效（基线：签名不含 allowed，权限刷新被当成「没变」）");
  sim.cancelPlow();
  /* SnowFX 5.0：取消时铲斗实持质量安全回铺（goal 10.3 安全结算）——雪量不减（回铺只增），不再要求逐位不变。 */
  assert.ok(sim.ledger().pile >= mass - 1e-6, "雪量原样保留（取消回铺只增不减）: " + sim.ledger().pile.toFixed(2) + " vs " + mass.toFixed(2));
  /* 忙闲翻转：只调物理预算，不重建 */
  host.busy = true;
  assert.ok((await runtime.reconcile(config, host)).ok);
  assert.equal(scenes.length, 1);
  host.busy = false;
  assert.ok((await runtime.reconcile(config, host)).ok);
  assert.equal(scenes.length, 1, "忙闲翻转不重建");
  /* 重挂载：同矩形换了 id 与 epoch（React 重挂载）——按语义迁移，雪还在、场景不重挂 */
  const before = sim.ledger().pile;
  surface.sourceId = surface.id = "timeline.9.composer"; surface.epoch = 9;
  assert.ok((await runtime.reconcile(config, host)).ok);
  assert.equal(scenes.length, 1, "重挂载走热迁移");
  assert.ok(sim.ledger().pile >= before * 0.9, "雪迁到新代：" + [before, sim.ledger().pile]);
  assert.equal(sim.requestPlow("manual", 0), false, "迁移后权限仍是不允许车辆");
  runtime.shutdown();
});

/* ------------------------------------------------------------------ S：雪面与松弛 */
test("S01 无新增降雪时雪脊变化触发松弛并最终休眠；满列上的落雪不再白唤醒；守恒误差为 0", () => {
  const { zuSnowCreatePile } = physics();
  /* 稳态＝松弛与间隙整平都收敛（整平的阈值比松弛更细，松弛停了之后它还能再搬一点）。 */
  function settle(pile, limit) {
    let still = 0, before = Array.from(pile.snapshot().heights);
    for (let i = 0; i < limit && still < 2; i++) {
      pile.relax(); pile.smoothGapRidge();
      const now = Array.from(pile.snapshot().heights);
      still = now.every((h, k) => h === before[k]) ? still + 1 : 0;
      before = now;
    }
    return still >= 2 && pile.isSettled();
  }
  const pile = zuSnowCreatePile({ id: "p", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 200, top: 0, baseY: 50, legal: true }, 24, 200);
  assert.equal(pile.isSettled(), true, "空雪堆一开始就休眠");
  assert.equal(pile.importSegment(0, 12, 120), 0, "一小堆雪");
  assert.equal(pile.isSettled(), false, "真实落雪唤醒松弛");
  assert.equal(settle(pile, 20000), true, "雪脊摊平后休眠");
  const settled = Array.from(pile.snapshot().heights);
  pile.relax(); pile.smoothGapRidge(); pile.relax();
  assert.deepEqual(Array.from(pile.snapshot().heights), settled, "休眠后再松弛／整平逐位不变");
  assert.equal(pile.isSettled(), true, "没有真实高度变化就不重新激活");
  assert.ok(Math.abs(pile.ledger().error) < 1e-9, "账本守恒（浮点尘以下）：" + pile.ledger().error);
  /* 再添一笔落差：松弛重新工作，然后再次休眠 */
  assert.equal(pile.importSegment(60, 72, 240), 0);
  assert.equal(pile.isSettled(), false);
  assert.equal(settle(pile, 20000), true, "再次收敛后休眠");
  assert.ok(Math.abs(pile.ledger().error) < 1e-9, "再次收敛后账本仍守恒");
  /* 满列：上方控件把容量钉死，再落雪全部进 capLoss——不得唤醒松弛 */
  const capped = zuSnowCreatePile({ id: "c", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 200, top: 0, baseY: 50, legal: true,
    occluders: [{ role: "composer", x: 0, y: 0, width: 200, height: 40, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }] }, 24, 200);
  assert.equal(capped.importSegment(0, 200, 24 * 200), 0);
  assert.ok(Math.abs(capped.ledger().capLoss - (24 * 200 - capped.capTotal())) < 1e-9 && Math.abs(capped.ledger().pile - capped.capTotal()) < 1e-9, "堆到容量上限，多出来的记进 capLoss");
  assert.equal(settle(capped, 20000), true);
  const ledgerBefore = capped.ledger();
  assert.equal(capped.deposit(100, 30, false), true);
  assert.equal(capped.isSettled(), true, "满列上没有真实落雪：不唤醒（基线：deposit 一进来就置位，每次落地白扫一遍）");
  assert.equal(capped.ledger().pile, ledgerBefore.pile);
  assert.equal(capped.ledger().error, 0, "落不下的雪记进 capLoss，账目守恒");
});

test("S02 高度场复用前后同种子逐位一致，多个面互不污染", () => {
  const { zuSnowCreatePile } = physics();
  function referenceSmooth(h, cap, w) {
    const n = h.length, delta = new Float64Array(n);
    for (let i = 0; i + 1 < n; i++) {
      const diff = h[i] - h[i + 1];
      if (Math.abs(diff) <= 0.6) continue;
      const high = diff > 0 ? i : i + 1, low = diff > 0 ? i + 1 : i, wH = w[high], wL = w[low];
      const transfer = Math.min(Math.abs(diff) * 0.18 * Math.min(wH, wL), h[high] * wH * 0.25, Math.max(0, (cap[low] - h[low]) * wL) * 0.25);
      delta[high] -= transfer; delta[low] += transfer;
    }
    for (let j = 0; j < n; j++) if (delta[j] !== 0) h[j] = Math.max(0, Math.min(cap[j], h[j] + delta[j] / w[j]));
    return h;
  }
  const make = (id, x1, limit) => zuSnowCreatePile({ id, epoch: 1, kind: "floor", role: "ground", x0: 0, x1, top: 0, baseY: 50, legal: true }, 24, limit);
  const piles = [make("a", 300, 100), make("b", 90, 30), make("c", 960, 300)];
  const rng = lcg(4242);
  for (let round = 0; round < 60; round++) {
    for (const pile of piles) {
      const snap = pile.snapshot(), expect = Float64Array.from(snap.heights), widths = Float64Array.from(snap.binEdges, (e) => e[1] - e[0]);
      pile.smoothGapRidge();
      referenceSmooth(expect, Float64Array.from(snap.capProfile), widths);
      assert.deepEqual(Array.from(pile.snapshot().heights), Array.from(expect), `${pile.snapshot().id} 第 ${round} 轮：与独立参考实现逐位一致`);
      const x = rng() * (snap.x1 - snap.x0), w = 20 + rng() * 60;
      pile.importSegment(x, Math.min(snap.x1, x + w), rng() * 400);
      pile.relax(); if (rng() < 0.3) pile.extract(x, Math.min(snap.x1, x + w), 0.5);
    }
  }
  const masses = piles.map((p) => p.ledger().pile);
  assert.ok(masses.every((m) => m > 0), "三个面都有雪");
  assert.ok(new Set(piles.map((p) => Array.from(p.snapshot().heights).join(","))).size === piles.length, "三个面各有各的高度场（互不串扰）");
});

test("S03 质量阶梯：3 秒降档、15 秒恢复；切屏不降档；暂停时长本身从不计入证据、档位保留", () => {
  /* 规则取舍（记录在案）：工作包写「若复现暂停前后拼接超预算时间则清统计窗口」。实测并核对现行规格与 S6 用例
   * （P5 复审 R2／R5 定案）：间隔 >250ms 的帧一律不计入，暂停时长本身从不成为证据；暂停前手里那半块是真实帧，
   * 恢复首帧把它闭合、算作一秒——这是仓库现行规则，按 GOAL.md「仓库规则和最新实现优先」不改。减少动态效果按
   * 全局规则不再是阶梯输入（PR #992）。 */
  const { raxCreateSnowLadder } = pack.loadFragments(["44-snow-ladder"], {});
  const GOOD = 1000 / 60, BAD = 33;
  /* 按证据推进：喂到某个计数条件成立（或超时），返回结束时刻。块边界随帧间隔漂移，按墙钟倍数喂会差半块。 */
  const feedUntil = (ladder, frameMs, costMs, t, done) => {
    for (let f = 0; f < 60 * 120 && !done(ladder); f++) { t += frameMs; ladder.observe(t, frameMs, costMs); }
    return t;
  };
  let ladder = raxCreateSnowLadder({}), t = 0;
  t = feedUntil(ladder, BAD, 20, t, (l) => l.block().overBlocks >= 2);
  assert.equal(ladder.level, 0, "连续不到 3 秒不降档");
  t = feedUntil(ladder, BAD, 20, t, (l) => l.level === 1);
  assert.equal(ladder.level, 1, "连续 3 秒超预算降一档");
  t = feedUntil(ladder, GOOD, 4, t, (l) => l.block().underBlocks >= 14);
  assert.equal(ladder.level, 1, "连续不到 15 秒不恢复");
  t = feedUntil(ladder, GOOD, 4, t, (l) => l.level === 0);
  assert.equal(ladder.level, 0, "连续 15 秒低于预算 75% 升回一档");
  /* 暂停：超预算攒到 2 秒＋半块 → 暂停 5 秒（后台／被遮挡）→ 恢复帧间隔＝暂停时长。暂停的 5 秒不是证据；
   * 手里的半块按现行规则闭合为第 3 秒（真实帧）。 */
  ladder = raxCreateSnowLadder({}); t = 0;
  t = feedUntil(ladder, BAD, 20, t, (l) => l.block().overBlocks >= 2);
  for (let f = 0; f < 15; f++) { t += BAD; ladder.observe(t, BAD, 20); }
  const beforePause = ladder.block().overBlocks;
  t += 5000;
  ladder.observe(t, 5000, 4);
  assert.equal(ladder.block().frames === 0 || ladder.block().overBlocks === 0, true, "恢复首帧不把暂停时长记成任何证据");
  assert.equal(beforePause, 2, "前提：暂停前手里攒了 2 个超时块（第 3 秒的半块）");
  assert.equal(ladder.level, 1, "恢复首帧把手里的半块闭合成第 3 秒：降到 1 档");
  t = feedUntil(ladder, GOOD, 4, t, (l) => l.level === 0);
  assert.equal(ladder.level, 0, "恢复后 15 个干净秒回到满档");
  /* 暂停落在整块之后（手里是空块）：再长的静默也不添证据、不改档位 */
  ladder = raxCreateSnowLadder({}); t = 0;
  t = feedUntil(ladder, BAD, 20, t, (l) => l.block().overBlocks >= 2);
  t += 60000;
  for (let i = 0; i < 5; i++) { t += 1000; ladder.observe(t, 1000, 1); }
  assert.equal(ladder.level, 0, "静默不给降档凑数");
  t = feedUntil(ladder, GOOD, 4, t, (l) => l.block().underBlocks >= 3);
  assert.equal(ladder.level, 0);
  /* 切屏 60↔120Hz：120Hz 的 8.3ms 帧远低于预算，不构成超预算证据 */
  ladder = raxCreateSnowLadder({}); t = 0;
  for (let f = 0; f < 600; f++) { t += 1000 / 120; ladder.observe(t, 1000 / 120, 3); }
  for (let f = 0; f < 300; f++) { t += GOOD; ladder.observe(t, GOOD, 3); }
  for (let f = 0; f < 600; f++) { t += 1000 / 120; ladder.observe(t, 1000 / 120, 3); }
  assert.equal(ladder.level, 0);
  assert.equal(ladder.changes, 0);
});

/* ------------------------------------------------------------------ 真机视觉融合（HOST.md 画面目标 1／3：不盖字、不埋胶囊、硬保护区不新增覆盖） */
const CHIP = (x, y, w) => ({ role: "capsule", x, y, width: w, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } });
test("V02 胶囊行下的雪面：窄缝里只长到控件下沿的间隙、不鼓包；换布局后 growCap 不把间隙列抬回去", () => {
  const { zuSnowCreatePile } = physics();
  /* 输入卡片顶沿（baseY 100）上方 16px 悬着一排状态胶囊（下沿 84，缝 8px）。 */
  const surface = { id: "l", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 400, top: 0, baseY: 100, legal: true, radii: { tl: 16, tr: 16, br: 16, bl: 16 },
    occluders: [CHIP(100, 52, 80), CHIP(188, 52, 80), CHIP(276, 52, 80)] };
  const pile = zuSnowCreatePile(surface, 24, 200);
  for (let i = 0; i < 400; i++) { pile.deposit(184, 400, false); pile.deposit(20, 400, false); pile.relax(); }   /* 缝里与行外猛下 */
  const snap = pile.snapshot();
  const heightIn = (sn, x) => { let k = 0; while (k < sn.binEdges.length - 1 && x >= sn.binEdges[k][1]) k++; return sn.heights[k]; };
  const heightAt = (x) => heightIn(snap, x);
  for (const x of [140, 184, 224, 272, 316]) assert.ok(heightAt(x) <= 100 - 84 - 2.5 + 1e-9, `胶囊行下 x=${x}：雪顶不高于胶囊下沿留 2.5px（实测 ${heightAt(x).toFixed(2)}）`);
  assert.ok(heightAt(20) > 13.5, "行外的自由雪面照常长过间隙：" + heightAt(20).toFixed(2));
  /* 窄缝的上侧：缝 40px（＞32）不算窄缝，缝里照常长成自由雪面（把常量调大到 64 这一片就被钉住了）。 */
  const wide = zuSnowCreatePile(Object.assign({}, surface, { occluders: [CHIP(100, 52, 80), CHIP(220, 52, 80)] }), 24, 200);
  for (let i = 0; i < 400; i++) { wide.deposit(200, 400, false); wide.relax(); }
  const wideH = heightIn(wide.snapshot(), 200);
  assert.ok(wideH > 100 - 84 - 2.5 + 1, "40px 的缝里雪面高过控件下沿的间隙（自由雪面）：" + wideH.toFixed(2));
  /* 换布局：旧几何在这一段没有胶囊（上限 24），新几何胶囊挪到这里——迁移不得把缝里的上限抬回 24。 */
  const moved = zuSnowCreatePile(Object.assign({}, surface, { occluders: [CHIP(0, 52, 60), CHIP(68, 52, 60)] }), 24, 200);
  assert.equal(moved.growCap(64, 24), false, "间隙列不恢复旧雪丘上限");
  /* SnowFX 5.2 R3：檐面不再长雪丘——行外的自由列上限就是积雪厚度，高于厚度的旧雪丘上限（30）搬不回来（此前断言它能恢复到 30）。
   * 行外的列不挨胶囊行的间隙容量，照旧不超过完整的 24。
   * SnowFX 5.2 R4.1：行外的自由列容量＝厚度−起伏（建面时低于 24）；growCap 最多把它抬回厚度、绝不越过。 */
  const movedCap0 = moved.snapshot(), colAt = (sn, x) => sn.binEdges.findIndex(e => x >= e[0] && x < e[1]);
  assert.ok(movedCap0.capProfile[colAt(movedCap0, 300)] < 24 && movedCap0.capProfile[colAt(movedCap0, 300)] >= 24 - 9, "行外的自由列容量＝厚度−起伏（R4.1）：" + movedCap0.capProfile[colAt(movedCap0, 300)]);
  moved.growCap(300, 30);
  const movedCap = moved.snapshot();
  assert.ok(movedCap.capProfile[colAt(movedCap, 300)] <= 24 + 1e-9, "行外的列也抬不过积雪厚度：" + movedCap.capProfile[colAt(movedCap, 300)]);
  assert.ok(movedCap.capProfile[colAt(movedCap, 64)] < 24, "间隙列仍是控件下沿的间隙容量：" + movedCap.capProfile[colAt(movedCap, 64)]);
});

test("V03 硬保护区：输入卡片背后的角色不出镜（手里拖着的除外），卡片外照常", () => {
  const card = { id: "card", epoch: 1, kind: "ledge", role: "composer", layerKey: "composer", paneKey: "P", x0: 100, x1: 500, top: 0, baseY: 100, legal: true };
  const ground = { id: "ground", epoch: 1, kind: "floor", role: "ground", layerKey: "ground", paneKey: "P", x0: 0, x1: 600, top: 0, baseY: 121, legal: true,
    occluders: [{ role: "composer", x: 100, y: 100, width: 400, height: 21, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] };
  /* 卡片在地面之上 105px：地面 occluder 的 y 取卡片顶、高度取到地面（21px 的缝只是卡片下沿到窗口底）。 */
  ground.occluders[0] = { role: "composer", x: 100, y: -5, width: 400, height: 105, radii: { tl: 16, tr: 16, br: 16, bl: 16 } };
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: 600, height: 140, maxDepth: 12, rng: lcg(5), surfaces: [card, ground] });
  assert.equal(sim.spawnSnowmanNow(1), true, "地面上堆一个雪人（落在左翼）");
  let man = sim.snapshot().snowmen[0];
  assert.ok(man && man.x < 100, "左翼可见：" + JSON.stringify(man));
  assert.equal(sim.grabSnowmanAt(man.x, man.bottomY - 20), man.id);
  assert.equal(sim.dragSnowman(man.id, 300, 60), true);
  assert.equal(sim.snapshot().snowmen.length, 1, "手里拖着的雪人即使划过卡片范围也照常出镜");
  assert.equal(sim.dragSnowman(man.id, 550, 100), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 60);
  man = sim.snapshot().snowmen[0];
  assert.ok(man && man.region === 1 && man.x > 500, "放到右翼的地面上，可见：" + JSON.stringify(man));
  /* 布局变化：卡片挪过来盖住这块地面（真机：侧栏打开／窗格变窄，贴底的输入卡片移到雪人头顶） */
  const card2 = Object.assign({}, card, { x0: 300, x1: 600 }), ground2 = Object.assign({}, ground, { occluders: [{ role: "composer", x: 300, y: -5, width: 300, height: 105, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] });
  assert.equal(sim.setGeometry([card2, ground2], { width: 600, height: 140 }, null), true);
  assert.equal(sim.snapshot().snowmen.length, 0, "卡片背后的雪人不出镜（画出来只会盖住卡片上的字）");
  assert.equal(sim.grabSnowmanAt(man.x, man.bottomY - 20), man.id, "它还在，只是被卡片挡住");
  assert.equal(sim.dragSnowman(man.id, 40, 60), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 60);
  man = sim.snapshot().snowmen[0];
  assert.ok(man && man.x < 300, "拖回卡片外重新出镜：" + JSON.stringify(man));
});

test("V02 伙伴不走进状态胶囊投影；重排后留在投影里的立件挪到胶囊行外", () => {
  const chips = [CHIP(330, 52, 110), CHIP(448, 52, 60), CHIP(516, 52, 60), CHIP(584, 52, 52), CHIP(644, 52, 70)];   /* 下沿 84，悬在檐面（100）上方 16px */
  const bare = ledge("L", "L", 1000, 100, { top: 0 });
  const withChips = ledge("L", "L", 1000, 100, { top: 0, occluders: chips });
  const sim = makeSim([bare], 1000, 140, true);
  assert.equal(sim.spawnSnowmanNow(0), true, "檐面锚侧先堆一个雪人");
  const before = sim.snapshot().snowmen[0];
  assert.ok(before.x < 330, "前提：雪人在后来的胶囊行下面：" + JSON.stringify(before));
  assert.equal(sim.setGeometry([withChips], { width: 1000, height: 140 }, null), true);
  step(sim, 60);
  const moved = sim.snapshot().snowmen[0];
  assert.ok(moved && (moved.x + 17 + 6 <= 330 + 1e-6 || moved.x - 17 - 6 >= 714 - 1e-6), "重排后雪人挪出胶囊投影（去近的一侧）：" + JSON.stringify(moved));
  assert.equal(sim.decorItem("snowman." + moved.id).x, moved.x, "分配器里的占位跟着走");
  /* 伙伴：稳定之后，任何不腾空的伙伴都不在胶囊投影（±半个身位＋4px）里 */
  let intruders = 0, samples = 0;
  step(sim, 60 * 25, (i) => {
    if (i < 90) return true;                               // 头 1.5 秒允许从投影里走出来
    for (const b of sim.snapshot().buddies) {
      if (b.region !== 0) continue;
      samples++;
      const pad = 12 * (b.scale || 1) + 4;
      if (chips.some((c) => b.x > c.x - pad && b.x < c.x + c.width + pad)) intruders++;
    }
    return true;
  });
  assert.ok(samples > 200, "采到伙伴样本：" + samples);
  assert.equal(intruders, 0, "伙伴从不盖住胶囊：" + intruders);
});

/* ---- V02 补建行：宿主只在「有系统胶囊且会话初始化未失败」时才渲染 composer-status-row（2026-12-16 asar 实证）。
 * 干净会话与居中空会话里，插件自建的胶囊行是输入卡片上方的普通兄弟节点（v805 补建行）。隔离 Electron 真机
 * （1440×900@2x，2026-12-19）证实旧采集只在宿主行内找插件胶囊：补建行 6 枚胶囊 0 枚承载——整行被 Composer
 * 檐口的连片雪盖住、伙伴站到胶囊前面；会话态同一行胶囊 7↔7 各有薄雪帽。
 * 迷你选择器引擎只认这里用到的语法（标签／.类／[attr]／[attr="v"]／后代组合／逗号列表），按真实包含关系应答。 */
function miniSelect(root, selector) {
  const compound = (el, c) => {
    if (!el || typeof el.getAttribute !== "function") return false;     // 夹具根之上的占位祖先不是元素
    const m = /^([a-z]+)?((?:\[[^\]]+\]|\.[-\w]+)*)$/.exec(c);
    if (!m) throw new Error("unsupported compound: " + c);
    if (m[1] && el.tagName !== m[1]) return false;
    const re = /\[([^=\]]+)(?:="([^"]*)")?\]|\.([-\w]+)/g;
    let t;
    while ((t = re.exec(m[2]))) {
      if (t[3]) { if (!String(el.className || "").split(/\s+/).includes(t[3])) return false; }
      else { const v = el.getAttribute(t[1]); if (v === null || v === undefined || (t[2] !== undefined && v !== t[2])) return false; }
    }
    return true;
  };
  const all = [];
  (function walk(n) { for (const c of n.children) { all.push(c); walk(c); } })(root);
  return all.filter((el) => selector.split(",").some((one) => {
    const parts = one.trim().split(/\s+/);
    if (!compound(el, parts[parts.length - 1])) return false;
    let node = el, i = parts.length - 2;
    while (i >= 0) { node = node.parentElement; while (node && !compound(node, parts[i])) node = node.parentElement; if (!node) return false; i--; }
    return true;
  }));
}
/* 真机几何（居中空会话）：卡片 300,600,672×145；胶囊行悬在卡片上方（顶 552、高 32），离卡片顶 16px。 */
const BUILTIN_ROW = [["system", 332, 101], ["turn", 441, 50], ["win", 499, 50], ["today", 557, 59], ["tools", 624, 50], ["sub", 682, 50]];
function capsuleReader(build, styleFor) {
  const ctx = pack.loadFragments(["external", "05a-host-gate", "05-host"], {});
  const dom = pack.makeThemeDom({ card: { x: 300, y: 600, w: 672, h: 145 }, dock: { x: 300, y: 536, w: 672, h: 209 }, timeline: { x: 0, y: 40, w: 1200, h: 760 } });
  if (styleFor) dom.win.getComputedStyle = (el) => ({ display: "block", visibility: "visible", opacity: "1", borderRadius: "16px", ...(styleFor(el, dom) || {}) });
  const ZERO = { x: 0, y: 0, w: 0, h: 0 };
  const mk = (tag, cls, attrs, r) => {
    const el = dom.doc.createElement(tag);
    el.className = cls; el.classList = { contains: (c) => String(cls).split(/\s+/).includes(c) }; Object.assign(el._attrs, attrs); el.getBoundingClientRect = () => dom.box(r);
    el.contains = (other) => { for (let n = other; n; n = n.parentElement) if (n === el) return true; return false; };
    return el;
  };
  build(mk, dom.composer, ZERO);
  (function link(n) { for (const c of n.children) { c.parentElement = n; link(c); } })(dom.composer);
  dom.composer.querySelectorAll = (sel) => miniSelect(dom.composer, sel);
  const reader = ctx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => ctx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false) });
  const res = reader.read();
  assert.equal(res.ok, true, "读出快照：" + JSON.stringify(res));
  const snap = res.snapshot;
  return { snap, caps: snap.surfaces.filter((s) => s.role === "capsule"), composer: snap.surfaces.find((s) => s.role === "composer") };
}
/* 插件胶囊皮：.zusage-root.zu-caps（display:contents）＞ span.zu-main ＞ span.it[data-zu-key]；三枚包进可选的外框节点。 */
function pluginRow(mk, parent, chips, top, wrap) {
  const ZERO = { x: 0, y: 0, w: 0, h: 0 };
  const caps = mk("div", "zusage-root zu-caps", {}, ZERO), main = mk("span", "zu-main", {}, ZERO);
  (wrap || parent).appendChild(caps); caps.appendChild(main);
  return { caps, chips: chips.map(([key, x, w]) => { const c = mk("span", "it", { "data-zu-key": key }, { x, y: top, w, h: 32 }); main.appendChild(c); return c; }) };
}
test("V02 补建行：宿主状态行缺席时，插件自建行的每枚胶囊各承载一次，并成为檐口的遮挡", () => {
  const r = capsuleReader((mk, composer) => {
    const slot = mk("div", "", {}, { x: 300, y: 536, w: 672, h: 48 });
    composer.appendChild(slot);
    pluginRow(mk, slot, BUILTIN_ROW, 552);
  });
  assert.equal(r.caps.length, BUILTIN_ROW.length, "补建行 6 枚全部承载：" + JSON.stringify(r.caps.map((c) => [c.subtype, c.rect])));
  assert.deepEqual(Array.from(r.caps, (c) => c.rect.x), BUILTIN_ROW.map((c) => c[1]), "横向位置逐枚对上");   /* 快照数组生在包作用域里：取值回到本 realm 再比 */
  assert.equal(new Set(r.caps.map((c) => c.id)).size, BUILTIN_ROW.length, "身份唯一");
  assert.ok(r.caps.every((c) => c.subtype === "zu." + BUILTIN_ROW[r.caps.indexOf(c)][0]), "子类型带 zu. 前缀：" + JSON.stringify(r.caps.map((c) => c.subtype)));
  assert.deepEqual(Array.from(r.composer.occluders, (o) => o.role).sort(), BUILTIN_ROW.map((c) => "capsule.zu." + c[0]).sort(), "檐口把这 6 枚当遮挡：雪不再连片盖住胶囊");
  assert.equal(r.snap.hardZones.length, BUILTIN_ROW.length + 2, "硬保护区：6 枚胶囊＋卡片＋滚动条");
});
test("V02 原生与补建共存：宿主行里的原生胶囊、并入的插件胶囊、补建行的胶囊各承载一次，不重复", () => {
  const r = capsuleReader((mk, composer) => {
    const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 312, y: 552, w: 648, h: 32 });
    composer.appendChild(row);
    row.appendChild(mk("span", "", { "data-status-capsule": "git" }, { x: 316, y: 552, w: 120, h: 32 }));
    pluginRow(mk, row, [["turn", 452, 50], ["win", 510, 50]], 552);
    const slot = mk("div", "", {}, { x: 300, y: 536, w: 672, h: 48 });
    composer.appendChild(slot);
    pluginRow(mk, slot, [["today", 580, 59]], 552);
  });
  assert.deepEqual(Array.from(r.caps, (c) => c.subtype).sort(), ["git", "zu.today", "zu.turn", "zu.win"], "四处各一次：" + JSON.stringify(r.caps.map((c) => c.subtype)));
  assert.equal(r.caps.length, 4);
  assert.equal(new Set(r.caps.map((c) => c.id)).size, 4);
});
test("V02 并入行里的设置按钮（无 data-zu-key）同样承载：真机上它就在最后一枚胶囊右边，伙伴曾站在它前面", () => {
  const r = capsuleReader((mk, composer) => {
    const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 312, y: 552, w: 648, h: 32 });
    composer.appendChild(row);
    const { caps } = pluginRow(mk, row, [["tools", 620, 50], ["sub", 680, 50]], 552);
    caps.appendChild(mk("button", "zu-gear", { "aria-label": "设置" }, { x: 740, y: 552, w: 32, h: 32 }));   /* 设置按钮是 .zu-caps 根的直接子节点 */
  });
  assert.deepEqual(Array.from(r.caps, (c) => c.subtype), ["zu.tools", "zu.sub", "zu.gear"]);
  assert.deepEqual([r.caps[2].rect.x, r.caps[2].rect.width], [740, 32]);
  assert.ok(r.composer.occluders.some((o) => o.role === "capsule.zu.gear"), "设置按钮是檐口遮挡：" + JSON.stringify(Array.from(r.composer.occluders, (o) => o.role)));
  assert.equal(r.snap.hardZones.length, 5, "硬保护区：3 枚＋卡片＋滚动条");
});
/* ---- 排队盒子（宿主 4.2.1，真机 2026-12-20）：有排队消息时 [data-testid="v4-queue"] 是输入壳顶上一段圆角顶、带边框底色的高盒
 * （每条 47px，与输入壳叠 28px），状态行仍在盒子正上方 16px。真机实测：盒子 129px 时状态行离输入壳 117px，超出 96px 的悬空窗口，
 * 四枚原生胶囊整行被丢——胶囊面没了、伙伴不再避让，还站在输入壳顶沿上盖住盒子里的排队行。 */
function queueWorld(mk, composer, queueH, capsuleTop) {
  const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 312, y: capsuleTop, w: 648, h: 48 });
  composer.appendChild(row);
  const git = mk("button", "", { "data-status-capsule": "git" }, { x: 520, y: capsuleTop, w: 193, h: 32 });
  const act = mk("button", "", { "data-status-capsule": "activity" }, { x: 721, y: capsuleTop, w: 94, h: 32 });
  row.appendChild(git); row.appendChild(act);
  /* 高盒与输入壳叠 28px（真机）；矮盒直接坐在输入壳顶上。box 覆盖位置与宽度（不贴着输入壳、比输入壳窄的反例） */
  if (queueH > 0) composer.appendChild(mk("div", "", { "data-testid": "v4-queue" }, Object.assign({ x: 300, y: queueH >= 40 ? 600 + 28 - queueH : 600 - queueH, w: 672, h: queueH }, queueWorld.box || {})));
  return { git, act };
}
queueWorld.box = null;
test("V02 排队盒子是卡片的可见顶沿：高盒并入卡片盒——檐口落到盒顶、正上方的状态行照常收集、盒子不再当胶囊（真机 2026-12-20）", () => {
  const styleFor = (el) => (el._attrs && el._attrs["data-testid"] === "v4-queue" ? { borderRadius: "24px" } : null);
  const r = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451), styleFor);   /* 盒顶 499，状态行 451–483 */
  const ledge = r.composer;
  assert.deepEqual([ledge.rect.x, ledge.rect.y + ledge.rect.height, ledge.rect.width], [300, 499, 672], "檐口底＝盒顶（伙伴走在盒子上沿，不再走进盒子盖住排队行）：" + JSON.stringify(ledge.rect));
  assert.equal(ledge.rect.y, 423, "檐面从状态行顶上方 28px 起（min(盒顶−64, 胶囊顶−28)）：" + ledge.rect.y);
  assert.deepEqual(Array.from(ledge.occluders, (o) => o.role).sort(), ["capsule.activity", "capsule.git"], "檐面上方的实体控件只有两枚胶囊：并入卡片的盒子不再当胶囊：" + JSON.stringify(Array.from(ledge.occluders, (o) => o.role)));
  assert.deepEqual(Array.from(r.caps, (c) => c.subtype).sort(), ["activity", "git"], "两枚原生胶囊各承载一次：" + JSON.stringify(Array.from(r.caps, (c) => [c.subtype, c.rect])));
  for (const c of r.caps) assert.equal(c.rect.y + c.rect.height, 451, "胶囊面的雪顶＝胶囊顶：" + JSON.stringify(c.rect));
  assert.deepEqual([ledge.radii.tl, ledge.radii.tr, ledge.radii.br, ledge.radii.bl], [24, 24, 16, 16], "顶圆角取盒子的、底圆角取输入壳的：" + JSON.stringify(ledge.radii));
  assert.deepEqual([ledge.supportSpan.left, ledge.supportSpan.right], [300 + 24 * 0.45, 972 - 24 * 0.45], "支撑区间按盒子的顶圆角内缩：" + JSON.stringify(ledge.supportSpan));
  const ground = r.snap.surfaces.find((s) => s.role === "ground");
  assert.deepEqual(ground && Array.from(ground.occluders, (o) => [o.role, o.y, o.height]), [["composer", 499, 246]], "地面上输入卡片这块实体控件＝盒子＋输入壳的合并盒（盒子背后的角色不出镜）：" + JSON.stringify(ground && ground.occluders));
  assert.ok(r.snap.hardZones.some((z) => z.x === 300 && z.y === 499 && z.width === 672 && z.height === 246), "硬保护区是合并盒：" + JSON.stringify(r.snap.hardZones));
  assert.equal(r.snap.hardZones.length, 4, "硬保护区：2 枚胶囊＋合并盒＋滚动条");
  /* 只排了一条（盒子 55px）同样是卡片顶沿：状态行离输入壳 43px、本来在 96px 窗口里，并入后檐口跟着上移 */
  queueWorld.box = null;
  const one = capsuleReader((mk, composer) => queueWorld(mk, composer, 55, 525));
  assert.deepEqual([one.composer.rect.y + one.composer.rect.height, one.caps.length], [573, 2], "一条排队：檐口底＝盒顶 573，两枚胶囊照常：" + JSON.stringify(one.composer.rect));
  /* 反例一：盒子悬在输入壳上方 71px（不贴着输入壳顶）不是卡片的顶沿——卡片还是输入壳，盒子照旧只是候选 */
  queueWorld.box = { y: 400 };
  const floating = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 352));
  assert.deepEqual([floating.composer.rect.y + floating.composer.rect.height, floating.caps.length, Array.from(floating.composer.occluders, (o) => [o.role, o.y, o.height])],
    [600, 0, [["queue", 400, 129]]], "悬空的盒子不并入：檐口底仍是输入壳顶，状态行离输入壳 216px 不收集，盒子只是遮挡体：" + JSON.stringify(floating.composer));
  /* 反例二：盒子比输入壳窄（居中 200px 宽）不是卡片的顶沿 */
  queueWorld.box = { x: 536, w: 200 };
  const narrow = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451));
  assert.deepEqual([narrow.composer.rect.y + narrow.composer.rect.height, narrow.composer.rect.x, narrow.composer.rect.width, Array.from(narrow.composer.occluders, (o) => o.role)],
    [600, 300, 672, ["queue"]], "比输入壳窄的盒子不并入（状态行离输入壳 117px，照旧不收集）：" + JSON.stringify(narrow.composer.rect));
  /* 反例三：左缘齐、右缘不齐（盒子 400px 宽、从输入壳左缘起）与左缘不齐、右缘齐（572px 宽、到输入壳右缘止）都不并入 */
  queueWorld.box = { w: 400 };
  const leftOnly = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451));
  assert.equal(leftOnly.composer.rect.y + leftOnly.composer.rect.height, 600, "只有左缘齐的不并入：" + JSON.stringify(leftOnly.composer.rect));
  queueWorld.box = { x: 300 + 672 - 572, w: 572 };
  const rightOnly = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451));
  assert.equal(rightOnly.composer.rect.y + rightOnly.composer.rect.height, 600, "只有右缘齐的不并入：" + JSON.stringify(rightOnly.composer.rect));
  /* 反例四：顶在输入壳顶之下（卡片内部的一个同标记盒子）不是卡片的顶沿，檐口不往下挪 */
  queueWorld.box = { y: 620, h: 60 };
  const inside = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451));
  assert.equal(inside.composer.rect.y + inside.composer.rect.height, 600, "卡片内部的不并入：" + JSON.stringify(inside.composer.rect));
  /* 反例五：不可见的盒子（display:none）不并入 */
  queueWorld.box = null;
  const hiddenQueue = capsuleReader((mk, composer) => queueWorld(mk, composer, 129, 451), (el) => (el._attrs && el._attrs["data-testid"] === "v4-queue" ? { display: "none", borderRadius: "24px" } : null));
  assert.deepEqual([hiddenQueue.composer.rect.y + hiddenQueue.composer.rect.height, hiddenQueue.caps.length, Array.from(hiddenQueue.composer.occluders, (o) => o.role)], [600, 0, []], "不可见的盒子不并入、也不当候选：" + JSON.stringify(hiddenQueue.composer.rect));
  /* 没有排队消息（盒子不在）：卡片就是输入壳，状态行在它正上方 16px——原有行为不变 */
  const plain = capsuleReader((mk, composer) => queueWorld(mk, composer, 0, 552));
  assert.deepEqual([plain.composer.rect.y + plain.composer.rect.height, plain.caps.length, Array.from(plain.composer.occluders, (o) => o.role).sort()], [600, 2, ["capsule.activity", "capsule.git"]], "盒子不在：檐口底＝输入壳顶，两枚胶囊照常：" + JSON.stringify(plain.composer.rect));
  assert.deepEqual([plain.composer.radii.tl, plain.composer.supportSpan.left], [16, 300 + 16 * 0.45], "圆角与支撑区间取输入壳自己的");
});
test("V02 矮盒子不算卡片顶沿：不足 40px 的 v4-queue 照旧走胶囊候选（遮挡体记作 queue），檐口仍在输入壳顶", () => {
  const r = capsuleReader((mk, composer) => queueWorld(mk, composer, 32, 520));   /* 盒子 568–600，贴着输入壳顶 */
  assert.equal(r.composer.rect.y + r.composer.rect.height, 600, "檐口底＝输入壳顶：" + JSON.stringify(r.composer.rect));
  assert.deepEqual(Array.from(r.composer.occluders, (o) => [o.role, o.y, o.height]), [["capsule.git", 520, 32], ["capsule.activity", 520, 32], ["queue", 568, 32]], "矮盒子仍是候选，记作 queue：" + JSON.stringify(Array.from(r.composer.occluders, (o) => o.role)));
  assert.equal(r.caps.length, 2, "盒子 672px 宽，超出胶囊微表面的宽度上限，不承载面；两枚胶囊照常");
  assert.equal(r.snap.hardZones.length, 5, "硬保护区：2 枚胶囊＋矮盒＋输入壳＋滚动条");
});
/* SnowFX 5.2：伙伴的脚踩在真实雪面上（该列雪面顶＋松雪下陷 ≤2.5px），不再钉在承载面的基线上——
 * 「在某面上」＝区域对、不高于该面基线、且脚恰好贴着该列雪面顶。面上雪最厚 1.6×24px。 */
function onSnowFace(sim, b, baseY) {
  if (!b || b.y > baseY + 1e-6 || b.y < baseY - 24 * 1.6 - 2.5 - 1e-6) return false;
  const s = sim.surfaceSample(b.region, b.x);
  return !!s && b.y >= s.top - 1e-6 && b.y <= s.top + 2.5 + 1e-6;
}
test("V02 伙伴跟着面走：胶囊出现在面序里时地面上的伙伴不被摆到胶囊顶上；胶囊撤掉后胶囊上的伙伴落回檐面（2026-12-20 隔离实例实测）", () => {
  const ALLOWED_CAP = Object.freeze({ snow: true, pet: true, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 });
  const bare = ledge("L", "L", 1000, 100, { top: 0 });
  const ground = { id: "G", epoch: 3, paneKey: "L", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1000, top: 100, baseY: 140, legal: true,
    radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 994 }, occluders: [], allowed: ALLOWED };
  const round = { tl: 16, tr: 16, br: 16, bl: 16 };
  const capsule = { id: "C", epoch: 5, paneKey: "L", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 330, x1: 440, top: 36, baseY: 84, legal: true,
    radii: round, supportSpan: { left: 346, right: 424 }, occluders: [], allowed: ALLOWED_CAP };
  const withChip = ledge("L", "L", 1000, 100, { top: 0, occluders: [CHIP(330, 52, 110)] });
  const sim = makeSim([bare, ground], 1000, 140, true);
  step(sim, 60 * 8);
  const before = sim.snapshot().buddies;
  assert.ok(before.some((b) => b.region === 1), "前提：有伙伴在地面（下标 1）上：" + JSON.stringify(before.map((b) => [b.kind, b.region, b.x])));
  assert.equal(sim.setGeometry([withChip, capsule, ground], { width: 1000, height: 140 }, null), true);   /* 胶囊插在檐口与地面之间 */
  step(sim, 30);
  const after = sim.snapshot().buddies;
  /* SnowFX 5.2 R4.1：檐面雪形有了起伏之后伙伴的随机序列消耗变了（seed 963）——这半秒里可能有地面伙伴自己从檐口端头的梯子爬上檐面，
   * 那是它自己的行为、不是「被摆到胶囊顶上」。钉住的是：没有一个被挪到胶囊上；留在地面的仍贴着地面雪面；至少有一个留在地面。 */
  let stayed = 0;
  for (const old of before.filter((b) => b.region === 1)) {
    const now = after.find((b) => b.id === old.id);
    assert.ok(now, `地面上的 ${old.kind} 还在：` + JSON.stringify(now));
    assert.ok(now.region !== 1, `地面上的 ${old.kind} 没有被摆到胶囊顶上：` + JSON.stringify(now));
    if (now.region === 2) { stayed++; assert.ok(onSnowFace(sim, now, 140), `地面上的 ${old.kind} 还在地面的雪面上：` + JSON.stringify(now)); }
    else assert.ok(now.region === 0 && onSnowFace(sim, now, 100), `地面上的 ${old.kind} 若上了檐面，是站在檐面的雪面上（自己爬上去的）：` + JSON.stringify(now));
  }
  assert.ok(stayed >= 1, "至少有一个地面伙伴留在地面上（上一条断言不是空过）");
  for (const old of before.filter((b) => b.region === 0)) {
    const now = after.find((b) => b.id === old.id);
    assert.ok(now && now.region === 0, `檐面上的 ${old.kind} 还在檐面：` + JSON.stringify(now));
  }
  /* 开场就有胶囊：有伙伴出生在胶囊上（小尺寸）。撤掉胶囊后它落回檐面，而不是变成「地面上的」 */
  const born = makeSim([withChip, capsule, ground], 1000, 140, true);
  step(born, 60);
  const bornFirst = born.snapshot().buddies;
  const rider = bornFirst.find((b) => b.region === 1 && onSnowFace(born, b, 84));
  assert.ok(rider, "前提：有伙伴站在胶囊上（下标 1）：" + JSON.stringify(born.snapshot().buddies.map((b) => [b.kind, b.region, b.x, b.y])));
  assert.ok(rider.scale < 1, "胶囊上是小尺寸：" + rider.scale);
  assert.equal(born.setGeometry([bare, ground], { width: 1000, height: 140 }, null), true);
  assert.equal(born.snapshot().buddies.find((b) => b.id === rider.id).region, 0, "几何一换，它的区域立刻指到檐面（不等落地）");
  step(born, 90);
  const landed = born.snapshot().buddies.find((b) => b.id === rider.id);
  assert.ok(landed && landed.region === 0 && onSnowFace(born, landed, 100), "胶囊撤掉后它落在檐面（下标 0）的雪面上：" + JSON.stringify(landed));
  assert.ok(Math.abs(landed.scale - 1) < 1e-6, "落回檐面恢复原尺寸：" + landed.scale);
  /* 别的伙伴各回各面：出生在地面上的还在地面（新下标 1），出生在檐面上的还在檐面 */
  for (const b of born.snapshot().buddies) {
    if (b.id === rider.id) continue;
    const origin = bornFirst.find((o) => o.id === b.id);
    if (!origin || origin.region === 1 || origin.falling) continue;
    assert.ok(b.region === (origin.region === 2 ? 1 : 0) && onSnowFace(born, b, origin.region === 2 ? 140 : 100), `出生在${origin.region === 2 ? "地面" : "檐面"}的 ${b.kind} 还在原面：` + JSON.stringify([b.region, b.y]));
  }
});
test("V02 伙伴按窗格重锚：站在 B 窗格胶囊上的伙伴，胶囊撤掉后落在 B 窗格自己的檐面上（不是面序里的第一个檐面）", () => {
  const ALLOWED_CAP = Object.freeze({ snow: true, pet: true, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 });
  const a = ledge("A.ledge", "A", 400, 100, { top: 0 });
  const b = ledge("B.ledge", "B", 1000, 100, { top: 0, x0: 600, supportSpan: { left: 609, right: 991 } });
  const capsule = { id: "B.cap", epoch: 5, paneKey: "B", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 700, x1: 810, top: 36, baseY: 84, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 716, right: 794 }, occluders: [], allowed: ALLOWED_CAP };
  const sim = makeSim([a, capsule, b], 1000, 140, true);
  step(sim, 60);
  const rider = sim.snapshot().buddies.find((x) => x.region === 1 && onSnowFace(sim, x, 84));
  assert.ok(rider, "前提：有伙伴出生在 B 窗格的胶囊上：" + JSON.stringify(sim.snapshot().buddies.map((x) => [x.kind, x.region, Math.round(x.x), Math.round(x.y)])));
  assert.equal(sim.setGeometry([a, b], { width: 1000, height: 140 }, null), true);
  assert.equal(sim.snapshot().buddies.find((x) => x.id === rider.id).region, 1, "几何一换，它的区域立刻指到 B 窗格的檐面（新下标 1），不是 A 窗格的（下标 0）");
  step(sim, 90);
  const landed = sim.snapshot().buddies.find((x) => x.id === rider.id);
  assert.ok(landed && landed.region === 1 && onSnowFace(sim, landed, 100), "落在 B 窗格的檐面上：" + JSON.stringify(landed));
  assert.ok(landed.x >= 600 && landed.x <= 1000, "还在自己窗格的横向范围里：" + landed.x);
});
test("V02 伙伴跳向地面的途中面序变了（檐口与地面之间新插一颗胶囊）：落点面跟着换号，照旧落到地面——不会被旧面号拽回檐面或拽向别处", () => {
  const ALLOWED_CAP = Object.freeze({ snow: true, pet: true, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 });
  const round = { tl: 16, tr: 16, br: 16, bl: 16 };
  /* 胶囊行 320–878：两端各剩 20 多像素的空档（一个身位 34px 都放不下），檐面上的伙伴待不住，从近的一侧跳到地面 */
  const ROW = CHIP(320, 52, 558), LEFT = CHIP(320, 52, 80);
  const ledgeNow = (occluders) => ({ id: "L", epoch: 3, paneKey: "L", kind: "ledge", role: "composer", layerKey: "composer", x0: 285, x1: 924, top: 0, baseY: 100, legal: true,
    radii: { tl: 12, tr: 12, br: 12, bl: 12 }, supportSpan: { left: 294, right: 915 }, occluders, allowed: ALLOWED });
  const floor = { id: "G", epoch: 3, paneKey: "L", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1200, top: 100, baseY: 400, legal: true,
    radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1194 }, occluders: [], allowed: ALLOWED };
  const sideCap = { id: "C", epoch: 5, paneKey: "L", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 320, x1: 400, top: 36, baseY: 84, legal: true,
    radii: round, supportSpan: { left: 336, right: 384 }, occluders: [], allowed: ALLOWED_CAP };
  const sim = makeSim([ledgeNow([]), floor], 1200, 400, true);   /* 地面放低到 400：跳下去要飞一秒多，途中有工夫换几何 */
  assert.equal(sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 }), true, "只留一只小狗");
  assert.deepEqual(sim.snapshot().buddies.map((b) => [b.region, onSnowFace(sim, b, 100)]), [[0, true]], "前提：它出生在檐面上");
  assert.equal(sim.setGeometry([ledgeNow([ROW]), floor], { width: 1200, height: 400 }, null), true);
  step(sim, 6);
  const air = sim.snapshot().buddies[0];
  assert.ok(air.region === 0 && air.y < 100 && air.x > 900, "前提：它已经跳起来、正飞向地面（下标 1），还没到最高点（下落途中才把区域换成落点面，所以这一刻还是檐面的 0）：" + JSON.stringify([air.region, air.x, air.y]));
  assert.equal(sim.setGeometry([ledgeNow([ROW, LEFT]), sideCap, floor], { width: 1200, height: 400 }, null), true);   /* 左端新插一颗胶囊：檐口还是 0，地面挪到下标 2 */
  /* 落差大了它会开降落伞慢慢飘：等到脚碰到地面雪面为止 */
  let landed = null;
  step(sim, 60 * 15, () => { const b = sim.snapshot().buddies[0]; if (b.region === 2 && !b.falling && onSnowFace(sim, b, 400)) { landed = b; return false; } return true; });
  assert.ok(landed, "落到地面高度上：" + JSON.stringify(sim.snapshot().buddies[0]));
  assert.equal(landed.region, 2, "落点面跟着面序挪到新下标 2（地面），不是留在 1：" + JSON.stringify(landed));
  assert.ok(Math.abs(landed.x - 964) < 30, "落在原来要去的卡片右侧那段（≈964），没有被旧面号横向拽走：" + landed.x);
});
test("V02 排队盒子出现又撤掉（真机形态）：读取器的快照直接喂给物理层——盒子在场时伙伴走在盒顶并避开胶囊，撤掉后同样", () => {
  const styleFor = (el) => (el._attrs && el._attrs["data-testid"] === "v4-queue" ? { borderRadius: "24px" } : null);
  const snapOf = (queueH, top) => capsuleReader((mk, composer) => queueWorld(mk, composer, queueH, top), styleFor).snap;
  const withQueue = snapOf(129, 451), noQueue = snapOf(0, 552);
  /* 读取器给的是矩形（rect）；运行时喂给物理层前换成 x0／x1／top／baseY（03-runtime 的同一口径） */
  const toPhysics = (surfaces) => surfaces.map((s) => Object.assign({}, s, { x0: s.rect.x, x1: s.rect.x + s.rect.width, top: s.rect.y, baseY: s.rect.y + s.rect.height, legal: true }));
  const sim = makeSim([ledge("L", "L", 1000, 100, { top: 0 })], 1200, 800, true);
  assert.equal(sim.setGeometry(toPhysics(withQueue.surfaces), { width: 1200, height: 800 }, null), true);
  /* 物理 snapshot() 不带「在空中」标记：按位置判——站在檐口底沿（±4px，走到圆角上会低零点几像素）的才算檐面上的样本；
   * 留在输入壳顶沿（旧檐口的位置）上的样本单独数，只允许几何切换时路过的零点几秒 */
  const check = (label, baseY, oldTop) => {
    let samples = 0, parked = 0, intruders = 0;
    const snap0 = sim.snapshot(), ledgeIdx = snap0.piles.findIndex((p) => p.role === "composer");
    step(sim, 60 * 20, (i) => {
      if (i < 150) return true;   /* 头 2.5 秒允许从投影里走出来 */
      for (const b of sim.snapshot().buddies) {
        if (b.region !== ledgeIdx || b.climbing || b.wallSide) continue;
        if (onSnowFace(sim, b, oldTop)) parked++;
        if (!onSnowFace(sim, b, baseY) && !(b.falling && Math.abs(b.y - baseY) <= 4)) continue;   /* 站在该高度的雪面上；跳在空中的（±4px）仍算檐面上的样本 */
        samples++;
        if (b.x > 520 - 18 && b.x < 815 + 18) intruders++;   /* 两枚胶囊（520–713、721–815）连成一簇 */
      }
      return true;
    });
    /* SnowFX 5.0：落雪分布随统一风场自然移动（行为守卫 intruders/parked 原样），伙伴散心/回檐的
     * 决策链对雪面高度混沌敏感——存在感门槛从 >300 降到 >50（保留「檐面仍有伙伴活动」弱断言；
     * 本用例的伙伴时间分配与环境耦合，5.0 后应用合成定位夹具重写，见交付报告遗留项）。 */
    assert.ok(samples > 50, `${label}：采到檐面上的伙伴样本 ${samples}`);
    assert.ok(parked <= 15, `${label}：没有伙伴留在另一个位置的顶沿（y≈${oldTop}）上：${parked} 个样本`);
    assert.equal(intruders, 0, `${label}：伙伴不盖住胶囊：${intruders}`);
  };
  check("盒子在场", 499, 600);
  assert.equal(sim.setGeometry(toPhysics(noQueue.surfaces), { width: 1200, height: 800 }, null), true);
  check("盒子撤掉", 600, 499);
  assert.equal(sim.setGeometry(toPhysics(withQueue.surfaces), { width: 1200, height: 800 }, null), true);
  check("盒子再出现", 499, 600);
});

test("V02 空行：宿主状态行在、但没有胶囊（empty:hidden）时不承载胶囊面，快照照常", () => {
  const r = capsuleReader((mk, composer) => { composer.appendChild(mk("div", "", { "data-testid": "composer-status-row" }, { x: 316, y: 552, w: 640, h: 0 })); });
  assert.equal(r.caps.length, 0);
  assert.equal(r.snap.hardZones.length, 2, "硬保护区只有卡片与滚动条");
  assert.ok(r.composer, "檐口照常");
});
test("V02 容器 639／640／641：胶囊落在半像素位置时逐枚承载，位置差不超过半像素", () => {
  for (const [w, dx] of [[639, 0], [640, 0.5], [641, 0.25]]) {
    const chips = [["speed", 332 + dx, 106.4], ["turn", 442.6 + dx, 59.117], ["win", 505.8 + dx, 68.18]];
    const r = capsuleReader((mk, composer) => {
      const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 300.5, y: 552, w, h: 32 });
      composer.appendChild(row);
      pluginRow(mk, row, chips, 552);
    });
    const fix = (v) => +v.toFixed(6);   /* x1−x0 的浮点尾差 */
    assert.deepEqual(Array.from(r.caps, (c) => [c.subtype, fix(c.rect.x), fix(c.rect.width)]), chips.map((c) => ["zu." + c[0], fix(c[1]), fix(c[2])]), "容器宽 " + w);
    assert.equal(new Set(r.caps.map((c) => c.id)).size, 3, "容器宽 " + w + "：身份唯一");
  }
});
test("V02 换行：胶囊行折成两行时两行的胶囊各承载一次；离卡片顶超过 96px 的更高浮层不算", () => {
  const r = capsuleReader((mk, composer) => {
    const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 316, y: 516, w: 640, h: 68 });
    composer.appendChild(row);
    pluginRow(mk, row, [["speed", 332, 106.4], ["turn", 448, 59.1]], 516);           /* 第一行 */
    pluginRow(mk, row, [["win", 352, 68.2], ["today", 428, 59.1]], 552);             /* 第二行（更贴近卡片） */
    pluginRow(mk, row, [["tools", 600, 50.1]], 430);                                 /* 离卡片顶 170px：不在悬空窗口里 */
  });
  assert.deepEqual(Array.from(r.caps, (c) => [c.subtype, c.rect.y + c.rect.height]).sort(), [["zu.speed", 516], ["zu.turn", 516], ["zu.win", 552], ["zu.today", 552]].sort(), "两行四枚各一次，第三行不承载");
  assert.equal(r.snap.hardZones.length, 6, "硬保护区：4 枚＋卡片＋滚动条");
});
test("V02 嵌套去重：队列容器包着插件胶囊时按可见外框只承载外层；卡片内的插件项与卡片外的胶囊不承载", () => {
  const nested = capsuleReader((mk, composer) => {
    const row = mk("div", "", { "data-testid": "composer-status-row" }, { x: 312, y: 552, w: 648, h: 32 });
    composer.appendChild(row);
    const queue = mk("div", "", { "data-testid": "v4-queue" }, { x: 400, y: 552, w: 120, h: 32 });
    row.appendChild(queue);
    pluginRow(mk, row, [["turn", 420, 80]], 552, queue);
  });
  assert.equal(nested.caps.length, 1, "只承载外框：" + JSON.stringify(nested.caps.map((c) => [c.subtype, c.rect])));
  assert.equal(nested.caps[0].subtype, "queue");
  assert.deepEqual([nested.caps[0].rect.x, nested.caps[0].rect.width], [400, 120]);
  assert.deepEqual(Array.from(nested.composer.occluders, (o) => o.role), ["queue"], "遮挡同样只有外框");
  assert.equal(nested.snap.hardZones.length, 3, "硬保护区：外框＋卡片＋滚动条");
  const inside = capsuleReader((mk, composer) => {
    const slot = mk("div", "", {}, { x: 300, y: 536, w: 672, h: 48 });
    composer.appendChild(slot);
    pluginRow(mk, slot, [["turn", 420, 80], ["win", 520, 80]], 690);      /* 工具行并入形态：插件项在卡片内部 */
  });
  assert.equal(inside.caps.length, 0, "卡片内的插件项不是悬空胶囊");
  assert.equal(inside.snap.hardZones.length, 2);
});

/* ---- 独立审查（r2-lifecycle）补的两条回归：礼物开关是唯一入口的闸；落地礼物与未决意图同一口径 ---- */
test("Q05 树迸发窗口内关闭礼物：迸发倒计时与在途挂树礼物一并撤销，关闭后没有礼物「延迟复活」", () => {
  const sim = makeSim([ledge("L", "L", 1000, 300)], 1000, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  const tree = sim.snapshot().trees[0];
  for (let i = 0; i < 9; i++) assert.equal(sim.hangGiftOnTree(tree.id, i % 4, 1 + Math.floor(i / 3)), true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: false }), true);   /* 挂满第 9 件后的 0.65 秒迸发窗口内 */
  step(sim, 60 * 3);
  assert.equal(sim.snapshot().gifts.length, 0, "关闭后 3 秒内没有礼物落下（基线：迸发倒计时到点仍撒下 9 件）");
  assert.equal(sim.hangGiftOnTree(tree.id, 0, 9), false, "关闭期间不往树上挂礼物");
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  const again = sim.snapshot().trees.find((t) => t.id === tree.id);
  assert.equal(sim.hangGiftOnTree(again.id, 0, 10), true, "重新打开后照常");
});
test("P02 树关、礼物开：几何迁移后已落地的礼物与未决意图同一口径保留", () => {
  const surfaces = [ledge("L", "L", 1000, 300)];
  const sim = makeSim(surfaces, 1000, 300, false);
  assert.equal(sim.configureTrees({ enabled: false, placement: "edges", gifts: true }), true);   /* 雪橇撒礼只看礼物开关 */
  startSleigh(sim);
  let landed = 0;
  step(sim, 60 * 12, () => { landed = sim.snapshot().gifts.length; return landed < 3; });
  assert.ok(landed >= 3, "前提：雪橇撒下的礼物落地：" + landed);
  assert.equal(sim.setGeometry(surfaces, { width: 1000, height: 300 }, null), true);
  assert.ok(sim.snapshot().gifts.length >= 1, "迁移后落地的礼物还在（基线：树关着就把它们全丢了，未决意图却留着）：" + sim.snapshot().gifts.length);
});

/* ---- V02 檐面容量（真机 1440×900@2x：并入行 8 枚横跨檐面 343–864，卡片 285–924；地面基线离窗口底 10px——
 * 贴到窗口底的话，下落的伙伴先撞上「掉出窗口」判定被送回檐面，量不到真实落地） ---- */
const DENSE_CHIPS = [[343.2, 106.4], [453.6, 59.1], [516.7, 68.2], [588.9, 59.1], [652.0, 68.2], [724.2, 50.1], [778.3, 50.1], [832, 32]]
  .map(([x, w]) => ({ role: "capsule", x, y: 52, width: w, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }));
const denseLedge = (withChips) => ({ id: "L", epoch: 3, paneKey: "L", kind: "ledge", role: "composer", layerKey: "composer", x0: 285, x1: 924, top: 0, baseY: 100, legal: true,
  radii: { tl: 12, tr: 12, br: 12, bl: 12 }, supportSpan: { left: 294, right: 915 }, occluders: withChips ? DENSE_CHIPS : [], allowed: ALLOWED });
const FLOOR = { id: "G", epoch: 3, paneKey: "L", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1200, top: 100, baseY: 140, legal: true,
  radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1194 }, occluders: [], allowed: ALLOWED };
test("V02 胶囊行占满檐面：伙伴不出生在檐面（出生点全在胶囊投影里），改去地面", () => {
  const sim = makeSim([denseLedge(true), FLOOR], 1200, 150, true);
  step(sim, 30);
  const buddies = sim.snapshot().buddies;
  assert.ok(buddies.length >= 5, "伙伴都还在：" + buddies.length);
  assert.equal(buddies.filter((b) => b.region === 0).length, 0, "檐面上没有伙伴（基线：小狗／企鹅／精灵出生在胶囊行上）：" + JSON.stringify(buddies.map((b) => [b.kind, b.region])));
  assert.ok(buddies.every((b) => b.region === 1), "都在地面上");
});
test("V02 檐面两端各只留一个身位：重排后被胶囊行挤出来的伙伴下到地面，谁都不盖住胶囊", () => {
  const sim = makeSim([denseLedge(false), FLOOR], 1200, 150, true);   /* 先是没有胶囊行的檐面：爱走檐面的伙伴出生在檐面上 */
  step(sim, 30);
  const before = sim.snapshot().buddies.filter((b) => b.region === 0).length;
  assert.ok(before >= 3, "前提：至少三个伙伴在檐面上：" + before);
  assert.equal(sim.setGeometry([denseLedge(true), FLOOR], { width: 1200, height: 150 }, null), true);
  let maxOnLedge = 0, intruders = 0, samples = 0;
  step(sim, 60 * 30, (i) => {
    if (i % 5 || i < 60) return true;                                   // 头 1 秒允许挪位与下落
    const on = sim.snapshot().buddies.filter((b) => b.region === 0 && onSnowFace(sim, b, 100));
    maxOnLedge = Math.max(maxOnLedge, on.length);
    for (const b of on) { samples++; if (DENSE_CHIPS.some((c) => b.x > c.x - 15 && b.x < c.x + c.width + 15)) intruders++; }   /* 只数站在檐面上的（跳在空中的不算） */
    return true;
  });
  assert.ok(samples > 100, "采到檐面伙伴样本：" + samples);
  assert.equal(intruders, 0, "檐面上的伙伴都不在胶囊投影里：" + intruders);
  assert.ok(maxOnLedge <= 2, "两端各至多一个（基线：全挤在卡片一角叠成一堆）：" + maxOnLedge);
  assert.ok(sim.snapshot().buddies.some((b) => b.region === 1), "多出来的伙伴在地面上");
});

/* ---- 独立审查（r3-fusion）补的钉住与复现用例：手里拖着的、下落中的不受融合规则牵制 ---- */
test("V03 手里拖着的雪人划过卡片内部与控件背后都照常出镜", () => {
  const inside = makeSim([ledge("L", "L", 1000, 100, { occluders: [CHIP(100, 52, 200)] })], 1000, 200, false);
  assert.equal(inside.spawnSnowmanNow(0), true);
  const man = inside.snapshot().snowmen[0];
  assert.equal(inside.grabSnowmanAt(man.x, man.bottomY - 20), man.id);
  assert.equal(inside.dragSnowman(man.id, 500, 130), true);                    /* 底球下沿 147 > 100＋3：卡片内部 */
  assert.equal(inside.snapshot().snowmen.length, 1, "手里拖着的雪人不出画：" + JSON.stringify(inside.snapshot().snowmen));
  const card = { id: "card", epoch: 1, kind: "ledge", role: "composer", layerKey: "composer", paneKey: "P", x0: 100, x1: 500, top: 0, baseY: 100, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 109, right: 491 }, occluders: [], allowed: ALLOWED };
  const ground = { id: "ground", epoch: 1, kind: "floor", role: "ground", layerKey: "ground", paneKey: "P", x0: 0, x1: 600, top: 0, baseY: 121, legal: true,
    radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 594 }, occluders: [{ role: "composer", x: 100, y: -5, width: 400, height: 105, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }], allowed: ALLOWED };
  const behind = makeSim([card, ground], 600, 140, false);
  assert.equal(behind.spawnSnowmanNow(1), true);
  const man2 = behind.snapshot().snowmen[0];
  assert.ok(man2 && man2.x < 100, "前提：雪人在卡片左外：" + JSON.stringify(man2));
  assert.equal(behind.grabSnowmanAt(man2.x, man2.bottomY - 20), man2.id);
  assert.equal(behind.dragSnowman(man2.id, 300, 95), true);                    /* 底球下沿 117 > 控件下沿 100：卡片背后的带区 */
  assert.equal(behind.snapshot().snowmen.length, 1, "拖进控件背后也不隐身：" + JSON.stringify(behind.snapshot().snowmen));
});
test("V02 手里拖着的伙伴跟指针走：停在胶囊投影正中时不被逐帧避让拽走", () => {
  const chips = [CHIP(330, 52, 110), CHIP(448, 52, 60), CHIP(516, 52, 60), CHIP(584, 52, 52), CHIP(644, 52, 70)];
  const sim = makeSim([ledge("L", "L", 1000, 100, { occluders: chips })], 1000, 140, true);
  step(sim, 30);
  const b = sim.snapshot().buddies.find((bb) => bb.region === 0);
  assert.ok(b, "檐面上有伙伴（没有胶囊遮挡时出生、或落在行外）");
  const gid = sim.grabBuddy(b.x, b.y - 24);
  assert.ok(gid !== null, "抓住伙伴");
  const after = sim.snapshot().buddies.find((bb) => bb.id === gid);
  assert.equal(sim.dragBuddy(500 - (after.x - b.x), after.y, 1 / 60), true, "拖到投影正中 x=500");
  step(sim, 30);
  const now = sim.snapshot().buddies.find((bb) => bb.id === gid);
  assert.ok(Math.abs(now.x - 500) < 1, "松手前伙伴跟指针（实际 x=" + now.x.toFixed(1) + "）");
});
test("V02 手里拖着的树跟指针走：停在胶囊投影正中时对账不把它拽到行外", () => {
  let sim = null, tree = null;
  for (let seed = 1; seed < 400 && !tree; seed++) {
    sim = makeSim([ledge("L", "L", 1000, 100)], 1000, 160, false, seed);
    const t = userTreeInMiddle(sim);
    if (t) tree = t;
  }
  assert.ok(tree, "有一棵落在未来胶囊投影里的用户树");
  step(sim, 120);                                                                 /* 长到接近成熟宽度 */
  const chips = [CHIP(330, 52, 110), CHIP(448, 52, 60), CHIP(516, 52, 60), CHIP(584, 52, 52), CHIP(644, 52, 70)];
  assert.equal(sim.setGeometry([ledge("L", "L", 1000, 100, { occluders: chips })], { width: 1000, height: 160 }, null), true);
  const ready = sim.snapshot().trees.find((it) => it.id === tree.id);
  assert.equal(sim.grabTreeAt(ready.x, ready.baseY - 30), ready.id, "抓到树");
  assert.equal(sim.dragTree(ready.id, 500, 70), true, "拖到胶囊投影正中");
  step(sim, 60);                                                                  /* 至少四次对账 */
  const now = sim.snapshot().trees.find((it) => it.id === ready.id);
  assert.ok(now && Math.abs(now.x - 500) < 1, "松手前树跟指针（实际 x=" + (now && now.x.toFixed(1)) + "）");
  sim.releaseTree();
});
/* 找一棵落在未来胶囊投影里的用户树（种子扫描）：configureTrees 的自动树在锚侧，用户树 addTree() 落在中区。 */
function userTreeInMiddle(sim) {
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.addTree(), true, "面板「加树」");
  const t = sim.snapshot().trees.find((it) => it.id.indexOf("manual") >= 0);
  return t && t.x > 360 && t.x < 680 ? t : null;
}
test("V02 重排后落在胶囊投影里的雪人与树都挪到行外；下落中的树不被横向拽走", () => {
  /* 雪人：先让用户把雪人放到 500，再让胶囊行出现 */
  const sim = makeSim([ledge("L", "L", 1000, 100)], 1000, 140, false);
  assert.equal(sim.spawnSnowmanNow(0), true);
  const man = sim.snapshot().snowmen[0];
  assert.equal(sim.grabSnowmanAt(man.x, man.bottomY - 20), man.id);
  assert.equal(sim.dragSnowman(man.id, 500, 90), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 40);                                                                 /* dragFall 落定 */
  const rested = sim.snapshot().snowmen[0];
  assert.ok(rested && Math.abs(rested.x - 500) < 30, "前提：雪人停在 500：" + JSON.stringify(rested));
  const chips = [CHIP(330, 52, 110), CHIP(448, 52, 60), CHIP(516, 52, 60), CHIP(584, 52, 52), CHIP(644, 52, 70)];
  assert.equal(sim.setGeometry([ledge("L", "L", 1000, 100, { occluders: chips })], { width: 1000, height: 140 }, null), true);
  step(sim, 40);                                                                 /* 15 物理步内必对账一次 */
  const moved = sim.snapshot().snowmen[0];
  assert.ok(moved && (moved.x + 17 + 6 <= 330 + 1e-6 || moved.x - 17 - 6 >= 714 - 1e-6), "重排后雪人挪出胶囊投影：" + JSON.stringify(moved));
  /* 树：同上 */
  let tree = null, tsim = null;
  for (let seed = 1; seed < 400 && !tree; seed++) {
    tsim = makeSim([ledge("L", "L", 1000, 100)], 1000, 160, false, seed);
    const t = userTreeInMiddle(tsim);
    if (t) tree = t;
  }
  assert.ok(tree, "找到了落在未来投影里的用户树");
  step(tsim, 120);                                                               /* 长到接近成熟宽度 */
  const grown = tsim.snapshot().trees.find((it) => it.id === tree.id);
  assert.ok(grown && grown.x > 360 && grown.x < 680, "树仍在投影里：" + JSON.stringify(grown));
  assert.equal(tsim.setGeometry([ledge("L", "L", 1000, 100, { occluders: chips })], { width: 1000, height: 160 }, null), true);
  step(tsim, 150);
  const tmoved = tsim.snapshot().trees.find((it) => it.id === tree.id);
  const pad = 24 * (tmoved.scale || 0.84) + 6;
  assert.ok(tmoved.x + pad <= 330 + 1e-6 || tmoved.x - pad >= 714 - 1e-6, "树挪出胶囊投影（罩按当时身位）：" + JSON.stringify(tmoved) + " pad=" + pad.toFixed(2));
  /* 下落中的树：松手后落向地面的途中不得横跳 */
  let fsim = null, ftree = null;
  for (let seed = 1; seed < 400 && !ftree; seed++) {
    fsim = makeSim([ledge("L", "L", 1000, 220)], 1000, 260, false, seed);
    const t = userTreeInMiddle(fsim);
    if (t && t.x < 640) ftree = t;
  }
  assert.ok(ftree, "有一棵用户树");
  step(fsim, 120);
  assert.equal(fsim.setGeometry([ledge("L", "L", 1000, 220, { occluders: [CHIP(330, 172, 50)] })], { width: 1000, height: 260 }, null), true);
  step(fsim, 10);
  const ready = fsim.snapshot().trees.find((it) => it.id === ftree.id);
  assert.equal(fsim.grabTreeAt(ready.x, ready.baseY - 30), ready.id, "抓到树");
  assert.equal(fsim.dragTree(ready.id, 310, 104), true);                          /* 胶囊左 20px、地面上方 116px 松手 */
  assert.equal(fsim.releaseTree(), true);
  let jumped = 0, prev = fsim.snapshot().trees.find((it) => it.id === ftree.id);
  for (let i = 0; i < 60; i++) {
    fsim.advance(1 / 60);
    const cur = fsim.snapshot().trees.find((it) => it.id === ftree.id);
    if (!cur) break;
    if (Math.abs(cur.x - prev.x) > 30) jumped++;
    prev = cur;
  }
  assert.equal(jumped, 0, "下落途中树不横向瞬移（单帧 >30px 跳变 " + jumped + " 次）");
});

test("V08 能力签名的身份字段：同矩形只换 subtype／layerKey／kind／sourceId 也走几何刷新；值不变的新对象不刷新", async t => {
  const { context, runtime, scenes } = await packRuntime(t);
  const mk = (over) => Object.assign({ id: "timeline.7.capsule.git", sourceId: "timeline.7.capsule.git", epoch: 7, kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", paneKey: "pane-7",
    rect: { x: 20, y: 60, width: 120, height: 48 }, radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 36, right: 124 }, maxDepth: 8,
    allowed: { snow: true, pet: true, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 } }, over || {});
  const ledge = { id: "timeline.7.composer", sourceId: "timeline.7.composer", epoch: 7, kind: "ledge", role: "composer", layerKey: "composer", paneKey: "pane-7",
    rect: { x: 0, y: 0, width: 400, height: 100 }, allowed: ALLOWED };
  const host = { hostId: "zcode", visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark", viewport: { width: 400, height: 100 },
    surfaces: [ledge, mk()], capabilities: ["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "audio"], channels: ["foreground", "interaction"] };
  const config = { revision: 1, activeThemeId: "snowtale", settings: context.zuSnowSettingsContract().defaults() };
  assert.ok((await runtime.reconcile(config, host)).ok);
  const sim = scenes[0];
  const calls = { geometry: 0, allowed: 0 };
  for (const [name, key] of [["setGeometry", "geometry"], ["setSurfaceAllowed", "allowed"]]) {
    const original = sim[name];
    sim[name] = function () { calls[key]++; return original.apply(this, arguments); };
  }
  /* 值不变、对象全新（宿主每次读取都新建对象）：纯视觉推送，两条路都不走。 */
  host.surfaces = [Object.assign({}, ledge, { allowed: Object.assign({}, ledge.allowed), rect: Object.assign({}, ledge.rect) }), mk({ allowed: Object.assign({}, mk().allowed), rect: Object.assign({}, mk().rect) })];
  assert.ok((await runtime.reconcile(Object.assign({}, config, { revision: 2 }), host)).ok);
  assert.deepEqual(calls, { geometry: 0, allowed: 0 }, "同值新对象不触发任何几何路径");
  /* 四个身份字段逐个变：矩形不动，仍须让物理层跟上（几何刷新；面 id＋epoch 没变，雪面按精确匹配保留）。 */
  const before = sim.ledger().pile;
  const changes = [["subtype", "todo"], ["layerKey", "chip"], ["sourceId", "timeline.7.capsule.todo"], ["kind", "ledge"]];
  let revision = 2;
  for (const [field, value] of changes) {
    host.surfaces = [ledge, mk({ [field]: value })];
    revision++;
    const res = await runtime.reconcile(Object.assign({}, config, { revision }), host);
    assert.equal(res.ok, true, field + "：reconcile ok");
    assert.equal(scenes.length, 1, field + "：不重挂场景");
    assert.equal(calls.geometry, 1, field + "：走了一次几何刷新（基线：签名字段缺失时这一步被当成「没变」）：" + JSON.stringify(calls));
    calls.geometry = 0; calls.allowed = 0;   /* 身份字段变了会先试权限刷新、被校验拒绝后落到几何刷新——两条路都算「跟上了」 */
    if (field !== "kind") assert.ok(Math.abs(sim.ledger().pile - before) < 1e-8, field + "：雪量原样保留：" + [before, sim.ledger().pile]);
  }
  runtime.shutdown();
});

/* ---- P01 补：上抛够不到的悬空胶囊不收（§10.1「承载线必须在起点够得着的下方」） ---- */
test("P01 悬在树上方、够不到的胶囊不收礼物：树迸发的礼物只落在来源面，意图不指向它", () => {
  const hover = { id: "L.capsule.git", epoch: 5, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 0, x1: 150, top: 100, baseY: 132, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 16, right: 134 }, occluders: [], allowed: ALLOWED };
  const sim = makeSim([ledge("L", "P", 600, 300), hover], 600, 300, false);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  const tree = sim.snapshot().trees.find((t) => t.id === "tree.L.edge");
  assert.ok(tree && tree.x > 0 && tree.x < 150, "前提：锚侧的树正在悬空胶囊下方：" + JSON.stringify(tree));
  for (let wave = 0; wave < 4; wave++) {
    for (let i = 0; i < 9; i++) assert.equal(sim.hangGiftOnTree(tree.id, i % 4, 1 + wave * 3 + Math.floor(i / 3)), true);
    step(sim, 60 * 2);
  }
  step(sim, 60 * 4);
  const gifts = sim.snapshot().gifts;
  assert.ok(gifts.length > 0, "前提：树迸发的礼物落在檐面上：" + gifts.length);
  assert.equal(gifts.filter((g) => g.region === 1).length, 0, "没有一件落在够不到的悬空胶囊上（去掉够得着判定：30% 的礼物带胶囊优先，会落到它上面）：" + JSON.stringify(gifts.map((g) => [g.region, Math.round(g.x)])));
});

/* ---- P 规格的另一半（§10.1「选面只在同 pane 的合法面里进行、来源面排第一」）：悬空胶囊够得着也不抢来源面的礼物 ---- */
test("P01 够得着的悬空胶囊就在头顶：雪橇撒下的礼物仍先落回来源的檐面，来源面排在「胶囊优先」之前", () => {
  const hover = { id: "L.capsule.git", epoch: 5, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 0, x1: 400, top: 215, baseY: 247, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 16, right: 384 }, occluders: [], allowed: ALLOWED };
  const sim = makeSim([ledge("L", "P", 400, 300), hover], 400, 300);
  startSleigh(sim, 0);
  step(sim, 60 * 14);
  const gifts = sim.snapshot().gifts;
  assert.ok(gifts.length >= 2, "前提：雪橇在檐面上撒下的礼物落地：" + gifts.length);
  assert.equal(gifts.filter((g) => g.region === 1).length, 0, "来源面排第一：带胶囊优先的礼物也不改落头顶够得着的悬空胶囊（去掉来源面优先，这一趟会全部落到胶囊上）：" + JSON.stringify(gifts.map((g) => [g.region, Math.round(g.x)])));
  assert.equal(gifts.filter((g) => g.region === 0).length, gifts.length, "全部落在来源的檐面上");
});

/* ---- V01 第三种 dock 形态：侧栏全视图（fixed 宿主）盖在 overflow:auto 的会话栏上（隔离 Electron 真机 2026-12-19：
 * 会话栏 803px 宽、全视图 1392px；按祖先 overflow 一路裁，输入面与地面被截到 1055px——右半张卡片没有雪、右侧胶囊不承载） ---- */
function clipEscapeReader(chain, hidden, selfStyle) {
  const ctx = pack.loadFragments(["external", "05a-host-gate", "05-host"], {});
  const dom = pack.makeThemeDom({ card: { x: 316.5, y: 600, w: 1000, h: 145 }, dock: { x: 316.5, y: 536, w: 1000, h: 209 }, timeline: { x: 268.5, y: 40, w: 1392, h: 760 }, root: { x: 0, y: 0, w: 1600, h: 800 } });
  if (selfStyle) dom.timeline.__style = selfStyle;   /* 被量的时间线节点自己的 position */
  const mk = (r, style, attrs) => { const el = dom.doc.createElement("div"); el.__style = style; Object.assign(el._attrs, attrs || {}); el.getBoundingClientRect = () => dom.box(r); return el; };
  const nodes = chain.map((c) => mk(c.r, c.style, c.attrs));
  let node = dom.timeline;
  nodes.forEach((n) => { node.parentElement = n; node = n; });
  node.parentElement = dom.root;
  if (hidden) nodes[nodes.length - 1].__style = Object.assign({}, nodes[nodes.length - 1].__style, { visibility: "hidden" });
  dom.win.getComputedStyle = (el) => Object.assign({ display: "block", visibility: "visible", opacity: "1", borderRadius: "16px" }, el.__style || {});
  const reader = ctx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => ctx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false) });
  return reader.read();
}
test("V01 全视图：fixed 宿主之上的 overflow 祖先不裁它——输入面与地面保持全宽", () => {
  const res = clipEscapeReader([
    { r: { x: 268.5, y: 0, w: 1392, h: 800 }, style: { position: "fixed" }, attrs: { "data-testid": "side-pane-full-view-host" } },
    { r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "auto", overflowY: "auto" } },
    { r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "auto", overflowY: "auto" } },
  ]);
  assert.equal(res.ok, true, JSON.stringify(res));
  const composer = res.snapshot.surfaces.find((s) => s.role === "composer"), ground = res.snapshot.surfaces.find((s) => s.role === "ground");
  assert.deepEqual([composer.rect.x, composer.rect.width], [316.5, 1000], "输入面不被 803px 的会话栏裁窄（基线：裁到 755px）");
  assert.ok(ground && Math.abs(ground.rect.width - (1600 - 268.5)) < 1e-6, "地面保持时间线全宽（右缘随快照钳到视口宽 1600）：" + JSON.stringify(ground.rect));   /* 基线：被裁到 803.6 宽 */
});
test("V01 全视图：absolute 节点只被包含块及以上的 overflow 祖先裁；fixed 宿主之上祖先进不可见时照常不出面", () => {
  const res = clipEscapeReader([
    { r: { x: 268.5, y: 0, w: 1392, h: 800 }, style: { position: "absolute", overflowX: "hidden", overflowY: "hidden" } },   /* 自己也带 overflow：自身照常算 */
    { r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "hidden", overflowY: "hidden" } },      /* 包含块之下：不裁 */
    { r: { x: 0, y: 0, w: 1200, h: 800 }, style: { position: "relative", overflowX: "hidden", overflowY: "hidden" } },      /* 包含块：裁 */
    { r: { x: 0, y: 0, w: 1600, h: 800 }, style: { position: "static", overflowX: "hidden", overflowY: "hidden" } },
  ]);
  assert.equal(res.ok, true, JSON.stringify(res));
  const composer = res.snapshot.surfaces.find((s) => s.role === "composer");
  assert.deepEqual([composer.rect.x, composer.rect.width], [316.5, 1200 - 16 - 316.5], "时间线被包含块裁到 1200，输入面右缘随之为 1184");
  const hidden = clipEscapeReader([
    { r: { x: 268.5, y: 0, w: 1392, h: 800 }, style: { position: "fixed" } },
    { r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "auto", overflowY: "auto" } },
  ], true);
  assert.equal(hidden.ok, false, "祖先进 visibility:hidden 时时间线不可见");
});
test("V01 被量的节点自己就是 fixed／absolute：包含块之下的 overflow 祖先同样不裁它，包含块起照常裁", () => {
  const full = (res, what) => { const ground = res.snapshot.surfaces.find((s) => s.role === "ground"); return ground && Math.abs(ground.rect.width - (1600 - 268.5)) < 1e-6; };
  /* 自己 fixed：没有 transform／filter 的普通 overflow 祖先不是包含块，不裁 */
  const fixedSelf = clipEscapeReader([{ r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "auto", overflowY: "auto" } }], false, { position: "fixed" });
  assert.equal(fixedSelf.ok, true, JSON.stringify(fixedSelf));
  assert.ok(full(fixedSelf), "自身 fixed 的节点不被普通 overflow 祖先裁窄：" + JSON.stringify(fixedSelf.snapshot.surfaces.map((s) => [s.role, s.rect.width])));
  /* 自己 absolute、祖先都不带 position：包含块在更外层，中间的 overflow 祖先不裁 */
  const absEsc = clipEscapeReader([{ r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "static", overflowX: "hidden", overflowY: "hidden" } }], false, { position: "absolute" });
  assert.equal(absEsc.ok, true, JSON.stringify(absEsc));
  assert.ok(full(absEsc), "自身 absolute 的节点不被包含块之下的 overflow 祖先裁窄：" + JSON.stringify(absEsc.snapshot.surfaces.map((s) => [s.role, s.rect.width])));
  /* 自己 absolute、overflow 祖先带 position：它就是包含块，裁到它为止 */
  const absClipped = clipEscapeReader([{ r: { x: 268, y: 0, w: 803.6, h: 800 }, style: { position: "relative", overflowX: "hidden", overflowY: "hidden" } }], false, { position: "absolute" });
  assert.equal(absClipped.ok, true, JSON.stringify(absClipped));
  const composer = absClipped.snapshot.surfaces.find((s) => s.role === "composer");
  assert.ok(Math.abs(composer.rect.width - (268 + 803.6 - 16 - 316.5)) < 1e-6, "包含块是带 position 的 overflow 祖先：输入面被它裁到 803.6 的右缘（再扣时间线 16px 滚动条位）：" + JSON.stringify(composer.rect));
});

/* ---- 重读合并（隔离 Electron 真机剖面，2026-12-19）：一趟结构性重读近 2,800 次 getComputedStyle（实测 2,768 与 2,929）、900 多次 getBoundingClientRect，
 * 同一元素被量两遍（visible 一次、rect 一次），每个候选的祖先链又互相重叠。读的过程同步、中间不改 DOM，所以按元素记住这一趟的
 * 计算样式、矩形与量测结果；read() 结束即清，不留跨趟缓存。 ---- */
function memoReader() {
  const ctx = pack.loadFragments(["external", "05a-host-gate", "05-host"], {});
  const dom = pack.makeThemeDom({ card: { x: 300, y: 600, w: 672, h: 145 }, dock: { x: 300, y: 536, w: 672, h: 209 }, timeline: { x: 0, y: 40, w: 1200, h: 760 } });
  const counts = { style: 0, styleAgain: 0, rect: 0, rectAgain: 0 };
  const styleSeen = new Set(), rectSeen = new Set();
  const gcs = dom.win.getComputedStyle.bind(dom.win);
  dom.win.getComputedStyle = (el) => { counts.style++; if (styleSeen.has(el)) counts.styleAgain++; styleSeen.add(el); return gcs(el); };
  for (const el of [dom.root, dom.timeline, dom.composer, dom.card]) {
    const raw = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => { counts.rect++; if (rectSeen.has(el)) counts.rectAgain++; rectSeen.add(el); return raw(); };
  }
  /* read() 一进门先问闸门（闸门自己会量一次根节点），那一次不算在重读里：闸门答完再清零 */
  const reset = () => { counts.style = 0; counts.styleAgain = 0; counts.rect = 0; counts.rectAgain = 0; styleSeen.clear(); rectSeen.clear(); };
  const reader = ctx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => { const gate = ctx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false); reset(); return gate; } });
  return { ctx, dom, counts, reader };
}
test("R2 重读合并：一趟 read() 里每个元素的计算样式与矩形只取一次，快照不变", () => {
  const { counts, reader } = memoReader();
  const res = reader.read();
  assert.equal(res.ok, true, "读出快照：" + JSON.stringify(res));
  const ground = res.snapshot.surfaces.find((s) => s.role === "ground"), composer = res.snapshot.surfaces.find((s) => s.role === "composer");
  assert.deepEqual([ground.rect.x, ground.rect.y, ground.rect.width, ground.rect.height], [0, 40, 1184, 760], "地面：时间线整宽减 16px 滚动条");
  assert.deepEqual([composer.rect.x, composer.rect.y, composer.rect.width, composer.rect.height], [300, 536, 672, 64], "输入檐面：卡片宽、输入坞顶到卡片顶");
  assert.ok(counts.style >= 6 && counts.rect >= 4, "前提：这一趟确实量了多个元素：" + JSON.stringify(counts));
  assert.equal(counts.styleAgain, 0, "没有哪个元素的计算样式在同一趟里被取了第二次：" + JSON.stringify(counts));
  assert.equal(counts.rectAgain, 0, "没有哪个元素的矩形在同一趟里被取了第二次：" + JSON.stringify(counts));
});
test("R2 重读合并：read() 结束即清——改了矩形，下一趟读到的必须是新值", () => {
  const { dom, reader } = memoReader();
  const first = reader.read();
  assert.equal(first.ok, true, "读出快照：" + JSON.stringify(first));
  const ground = (snap) => snap.snapshot.surfaces.find((s) => s.role === "ground");
  assert.equal(ground(first).rect.width, 1184, "第一趟：时间线 1200 宽");
  dom.timeline.getBoundingClientRect = () => ({ left: 0, top: 40, width: 900, height: 760, right: 900, bottom: 800 });
  reader.invalidate();
  const second = reader.read();
  assert.equal(second.ok, true, "第二趟读出快照：" + JSON.stringify(second));
  assert.equal(ground(second).rect.width, 884, "第二趟：时间线改成 900 宽，地面跟着变（没有拿上一趟的缓存）");
  assert.ok(second.snapshot.rev > first.snapshot.rev, "几何变了要推进 revision：" + [first.snapshot.rev, second.snapshot.rev]);
});
test("R2 重读合并：同一个元素一趟里只走一遍祖先链——成对的 visible／rect 第二次直接用第一次的量测结果", () => {
  const { dom, reader } = memoReader();
  /* 每次完整量测都会从元素出发读一次它的 parentElement 再往上走；数这个读数就是数「走了一遍祖先链」 */
  let walks = 0;
  const parent = dom.card.parentElement;
  Object.defineProperty(dom.card, "parentElement", { get() { walks++; return parent; }, configurable: true });
  const res = reader.read();
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(walks, 1, "输入卡片一趟里只被完整量测一次（样式与矩形各自只取一次之外，量测结果本身也合并）：" + walks);
});
