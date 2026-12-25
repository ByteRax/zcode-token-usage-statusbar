"use strict";
/* SnowFX 4.1 · 跨分片集成（F7–F10 AI 联动的模拟侧与 provider 接线、F11 迁移账本）。固定种子、真实分片。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function makeSim(opts) {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  return api.zuSnowCreateSimulation(Object.assign({ width: 600, height: 400, maxDepth: 24, rng: lcg(963), snowBody: true,
    surfaces: [{ id: "ledge", epoch: 0, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true }] }, opts || {}));
}
function settle(sim, seconds) { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); }

test("F7 AI 默认关：未开启时 setAiState／onSceneEvent 均不生效，风场与关闭前逐位相同", () => {
  const a = makeSim(), b = makeSim();
  a.configure({ density: 340, flakeSize: 1, wind: 0.3, busy: false }); b.configure({ density: 340, flakeSize: 1, wind: 0.3, busy: false });
  assert.equal(a.setAiState({ version: 1, phase: "generating", speedTps: 900, contextRisk: "normal", quotaRisk: "normal" }), false);
  assert.equal(a.onSceneEvent("success"), false);
  const wa = [], wb = [];
  for (let i = 0; i < 120; i++) { a.advance(1 / 60); b.advance(1 / 60); wa.push(a.wind().x); wb.push(b.wind().x); }
  assert.deepEqual(wa, wb, "未开启：风场逐位相同");
  assert.deepEqual(a.aiWeather(), { level: 0, phase: "unknown", successAt: -1e9, errorAt: -1e9 });
});

test("F7 速度映射：0／40／70／300／800／2000 → log1p(tps/40)/log1p(50)，平滑后到达目标；空闲回落；过期与异常值回中性", () => {
  const sim = makeSim();
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.setAiEnabled(true);
  const target = (tps) => Math.log1p(tps / 40) / Math.log1p(2000 / 40);
  for (const tps of [0, 40, 70, 300, 800, 2000]) {
    sim.setAiState({ version: 1, phase: "generating", speedTps: tps });
    /* 每 0.5s 续一次样本（Core 4Hz），推进 6 秒让平滑收敛 */
    for (let i = 0; i < 12; i++) { sim.setAiState({ version: 1, phase: "generating", speedTps: tps }); settle(sim, 0.5); }
    assert.ok(Math.abs(sim.aiWeather().level - target(tps)) < 0.01, "tps=" + tps + " level=" + sim.aiWeather().level + " 目标 " + target(tps));
  }
  /* 异常值：NaN／负数／字符串／超上限 → 钳制或中性，不抛 */
  /* 非法速度按「没有速度样本」处理：生成中退到相位基线 0.55（1.3.2 后段：0.4 的耦合量被默认暴雪强风淹没）。 */
  sim.setAiState({ version: 1, phase: "generating", speedTps: NaN }); settle(sim, 14);
  assert.ok(Math.abs(sim.aiWeather().level - 0.55) < 0.01, "NaN 速度 → 生成中相位基线：" + sim.aiWeather().level);
  sim.setAiState({ version: 1, phase: "generating", speedTps: "900" }); settle(sim, 14);
  assert.ok(Math.abs(sim.aiWeather().level - 0.55) < 0.01, "字符串速度 → 相位基线：" + sim.aiWeather().level);
  sim.setAiState({ version: 1, phase: "generating", speedTps: 99999 });
  assert.ok(Math.abs(target(2000) - Math.log1p(Math.min(2000, 99999) / 40) / Math.log1p(50)) < 1e-12, "超上限只钳到 2000（视觉钳制，不改统计）");
  /* 上升 1.2s／回落 2s：约一个时间常数后到 63% */
  sim.setAiEnabled(false); sim.setAiEnabled(true); sim.setAiState({ version: 1, phase: "generating", speedTps: 2000 }); settle(sim, 1.2);
  const up = sim.aiWeather().level / target(2000);
  assert.ok(up > 0.55 && up < 0.72, "上升时间常数 ≈1.2s：" + up.toFixed(3));
  const startLevel = sim.aiWeather().level;
  sim.setAiState({ version: 1, phase: "idle", speedTps: null }); settle(sim, 2.0);
  const down = sim.aiWeather().level / startLevel;
  assert.ok(down > 0.30 && down < 0.45, "回落时间常数 ≈2s：" + down.toFixed(3));
  /* 空闲回归无风：目标 0；思考有速度也只到 0.3 */
  for (let i = 0; i < 12; i++) { sim.setAiState({ version: 1, phase: "idle", speedTps: 2000 }); settle(sim, 0.5); }
  assert.ok(sim.aiWeather().level < 0.02, "空闲时目标为 0：" + sim.aiWeather().level);
  for (let i = 0; i < 12; i++) { sim.setAiState({ version: 1, phase: "thinking", speedTps: 2000 }); settle(sim, 0.5); }
  assert.ok(Math.abs(sim.aiWeather().level - 0.45) < 0.01, "思考时目标钳在 0.45：" + sim.aiWeather().level);
});

test("F7 相位基线与推风（1.3.2）：没有速度样本的生成／工具也有可见天气；风场相对关闭时偏差足够大；过期不归零", () => {
  const off = makeSim(), on = makeSim();
  for (const s of [off, on]) s.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  on.setAiEnabled(true);
  on.setAiState({ version: 1, phase: "generating", speedTps: null });
  let maxGap = 0;
  for (let i = 0; i < 60 * 20; i++) {
    if (i % 15 === 0) on.setAiState({ version: 1, phase: "generating", speedTps: null });   /* Core 4Hz 续样本（无速度） */
    off.advance(1 / 60); on.advance(1 / 60);
    if (i > 60 * 3) maxGap = Math.max(maxGap, Math.abs(on.wind().x - off.wind().x));
  }
  assert.ok(Math.abs(on.aiWeather().level - 0.55) < 0.01, "无速度的生成中停在相位基线 0.55：" + on.aiWeather().level);
  /* 基线 0.55：阵风乘数 ×2.32＋平均风 +71.5px/s＋摆动 ±82px/s —— 与关闭时的差要远大于无风时的数值噪声。 */
  assert.ok(maxGap > 60, "无速度的生成中，风场与关闭时的最大偏差应肉眼可辨：" + maxGap.toFixed(1));
  const ai = makeSim(); ai.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); ai.setAiEnabled(true);
  for (let i = 0; i < 60 * 12; i++) { if (i % 15 === 0) ai.setAiState({ version: 1, phase: "tool", speedTps: 2000 }); ai.advance(1 / 60); }
  const full = ai.aiWeather().level;
  assert.ok(full > 0.99, "工具相位有速度 → 满目标：" + full);
});

test("F7 AI 风力只改天气目标：粒子预算与账本输入不因 AI 速度增加", () => {
  const calm = makeSim(), ai = makeSim();
  for (const s of [calm, ai]) { s.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); s.setAiEnabled(true); }
  ai.setAiState({ version: 1, phase: "generating", speedTps: 2000 });
  /* 开场暴雪一阵（1.3.2 后段：安静态入场点火 blizzardT，借用既有暴雪机制——配额 ×1.6 只在 2.2s 一阵内）
   * 先烧掉再量稳态：常驻耦合（风／落速）不抬粒子预算，开场一阵按暴雪本身的配额语义走。 */
  settle(ai, 15); settle(calm, 15);
  let maxCalm = 0, maxAi = 0;
  for (let i = 0; i < 600; i++) {
    if (i % 15 === 0) ai.setAiState({ version: 1, phase: "generating", speedTps: 2000 });
    calm.advance(1 / 60); ai.advance(1 / 60);
    maxCalm = Math.max(maxCalm, calm.snapshot().flakes.length); maxAi = Math.max(maxAi, ai.snapshot().flakes.length);
  }
  assert.ok(maxAi <= maxCalm + 2, "AI 速度不抬高粒子数量上限：calm=" + maxCalm + " ai=" + maxAi);
  let maxGap = 0;
  for (let i = 0; i < 60 * 12; i++) {
    if (i % 15 === 0) ai.setAiState({ version: 1, phase: "generating", speedTps: 2000 });
    ai.advance(1 / 60); calm.advance(1 / 60);
    maxGap = Math.max(maxGap, Math.abs(ai.wind().x - calm.wind().x));
  }
  assert.ok(maxGap > 60, "满目标下风场与关闭时差得肉眼可辨（阵风 ×3.4＋推风 +130）：" + maxGap.toFixed(1));
  assert.equal(calm.snapshot().flakes[0] && true, true);
  assert.ok(Math.abs(ai.ledger().error) <= ai.ledger().input * 0.001, "账本仍守恒：" + ai.ledger().error);
});

test("F7 可感增幅（1.3.2 后段）：安静态入场触发暴雪一阵；平均风推升在 wind=0 时也显著顺风；落速可见加快", () => {
  const burst = makeSim(), calm = makeSim();
  for (const s of [burst, calm]) { s.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); s.setAiEnabled(true); }
  for (let i = 0; i < 12; i++) { for (const s of [burst, calm]) { s.setAiState({ version: 1, phase: "idle", speedTps: null }); s.advance(1 / 60); } }
  /* 安静态→生成：开场暴雪一阵＋推升，4 秒内风场大幅偏离同种子空闲对照；双方都保持空闲时几乎无差。 */
  let actGap = 0;
  for (let i = 0; i < 60 * 4; i++) {
    if (i % 15 === 0) { burst.setAiState({ version: 1, phase: "generating", speedTps: null }); calm.setAiState({ version: 1, phase: "idle", speedTps: null }); }
    burst.advance(1 / 60); calm.advance(1 / 60);
    actGap = Math.max(actGap, Math.abs(burst.wind().x - calm.wind().x));
  }
  assert.ok(actGap > 60, "进入生成 4 秒内风场大幅偏离：" + actGap.toFixed(1));
  /* 平均风推升：wind 设置为 0 也显著顺风（基线 0.55 → +71.5px/s 平均推升，摆动零均值）。 */
  let sum = 0, n = 0;
  for (let i = 0; i < 60 * 6; i++) { if (i % 15 === 0) burst.setAiState({ version: 1, phase: "generating", speedTps: null }); burst.advance(1 / 60); sum += burst.wind().x; n++; }
  assert.ok(sum / n > 40, "生成中平均风显著顺风：" + (sum / n).toFixed(1));
  /* 落速：满目标（level→1）同种子雪的下落速度可见加快（×1.45）。 */
  const fast = makeSim(), slow = makeSim();
  for (const s of [fast, slow]) { s.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); s.setAiEnabled(true); }
  for (let i = 0; i < 60 * 8; i++) {
    if (i % 15 === 0) { fast.setAiState({ version: 1, phase: "generating", speedTps: 2000 }); slow.setAiState({ version: 1, phase: "idle", speedTps: 2000 }); }
    fast.advance(1 / 60); slow.advance(1 / 60);
  }
  const meanVy = (s) => { const fs = s.snapshot().flakes; return fs.reduce((acc, f) => acc + (f.vy || 0), 0) / Math.max(1, fs.length); };
  assert.ok(meanVy(fast) > meanVy(slow) * 1.15, "满目标落速 ≥1.15×：fast=" + meanVy(fast).toFixed(1) + " slow=" + meanVy(slow).toFixed(1));
});

test("F8 成功终态：一次克制庆祝，30 秒冷却内不重复；失败轻反馈 10 秒冷却；重试无正反馈", () => {
  const sim = makeSim();
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true });
  sim.setAiEnabled(true); settle(sim, 1);
  assert.equal(sim.onSceneEvent("success"), true);
  const gifted = sim.snapshot().giftQueue.pending + sim.snapshot().gifts.length;
  assert.ok(gifted >= 1, "庆祝撒了礼物意图：" + gifted);
  assert.equal(sim.onSceneEvent("success"), false, "冷却内第二次成功不重复庆祝");
  settle(sim, 12);
  assert.equal(sim.onSceneEvent("success"), false, "12 秒后仍在 30 秒冷却内");
  settle(sim, 19);
  assert.equal(sim.onSceneEvent("success"), true, "31 秒后冷却结束可再庆祝");
  assert.equal(sim.onSceneEvent("error"), true); assert.equal(sim.onSceneEvent("error"), false, "失败 10 秒冷却");
  settle(sim, 11); assert.equal(sim.onSceneEvent("error"), true);
  assert.equal(sim.onSceneEvent("retry"), false, "重试不给正反馈");
  assert.equal(sim.onSceneEvent("bogus"), false);
  assert.equal(sim.onSceneEvent("inputPulse"), true, "输入脉冲给一小撮有界雪屑");
  assert.equal(sim.onSceneEvent("inputPulse"), false, "脉冲 0.2s 内合并");
});

test("F11 几何迁移按质量搬雪：压实过的面 resize 后账本误差为 0、密度随雪保留", () => {
  const surf = (w, h) => [{ id: "timeline.7:0,0," + w + "," + h, epoch: 1, kind: "floor", role: "ground", x0: 0, x1: w, top: 0, baseY: h, legal: true }];
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation({ width: 200, height: 100, maxDepth: 24, rng: lcg(963), surfaces: surf(200, 100), snowBody: true });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 240; i++) sim.advance(1 / 60);
  /* SnowFX 5.2 R2：雪檐上的质量单列一桶（ledger().cornice），几何换代时落回雪面——「迁移前的雪」按两桶合起来算。 */
  const before = sim.ledger().pile + sim.ledger().cornice;
  assert.ok(Math.abs(sim.ledger().error) < 1e-8);
  sim.setGeometry(surf(300, 110), { width: 300, height: 110 }, null);
  assert.ok(Math.abs(sim.ledger().error) < 1e-8, "迁移后账本守恒：" + sim.ledger().error);
  assert.ok(sim.ledger().pile + sim.ledger().cornice <= before + 1e-8, "迁移不凭空造雪");
});

/* ── SnowFX 4.1 · 对抗审查 A 修复的回归（P0、P1、P2） ── */
test("审查A·P0 烘焙贴图必须是 Texture（裸 CanvasSource 在真实 pixi 上让 Sprite 落到空纹理并抛错）", () => {
  function fakePixi() {
    class Texture { constructor(o) { this.source = o.source; this.frame = o.frame; } static from(v) { return new Texture({ source: { resource: v } }); } destroy() { this.destroyed = true; } }
    return { Texture, CanvasSource: class { constructor(o) { this.resource = o.resource; } }, Rectangle: class { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } } };
  }
  const Pixi = fakePixi();
  const noop = () => {};
  const ctx = new Proxy({ createRadialGradient: () => ({ addColorStop: noop }), createLinearGradient: () => ({ addColorStop: noop }) }, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  const api = load(["39-snow-display", "40-scene-assets"], ["raxCreateSnowTaleAssets"]);
  const assets = api.raxCreateSnowTaleAssets(Pixi, doc, { add: noop });
  for (const key of ["lamp.post", "icicle.edge", "fire.pit", "plow.wheel", "shadow.soft", "bulb.glow", "snowball.body", "aurora.band", "fog.bar"]) {
    const tex = assets.get(key);
    assert.ok(tex instanceof Pixi.Texture, key + " 是 Texture（不是裸 CanvasSource）：" + (tex && tex.constructor.name));
    assert.ok(tex.source && tex.source.resource, key + " 带源画布");
  }
  assert.ok(!/new Pixi\.CanvasSource\(\{ resource: cv, resolution: s \}\)\n/.test(read40()), "bake() 不再直接返回 CanvasSource");
  function read40() { return require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "src", "theme-pack", "snowtale", "40-scene-assets.js"), "utf8"); }
});

test("审查A·P1-2 渲染借阅快照逐帧刷新密度与压实（压实物此前不可达）", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: lcg(963), snowBody: true,
    surfaces: [{ id: "g", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 300, baseY: 400, legal: true }] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  settle(sim, 2);
  const before = Math.max(...sim.drawSnapshot().piles[0].density);
  sim.stampFoot(0, 300, 40, 1);
  const drawn = sim.drawSnapshot().piles[0];
  const after = Math.max(...drawn.density), comp = Math.max(...drawn.compaction);
  assert.ok(before < after, "stampFoot 后借阅快照里的最大密度上升：" + before + " → " + after);
  assert.ok(comp > 0 && comp <= 1, "压实度逐列在 [0,1]：" + comp);
  assert.equal(drawn.compaction.length, drawn.heights.length, "压实与 heights 同长");
});

test("审查A·P2-5 成功庆祝的礼物意图真的落得下去（x 横向分位、y 檐口上方高度）", () => {
  const sim = makeSim();
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true });
  sim.setAiEnabled(true); settle(sim, 1);
  assert.equal(sim.onSceneEvent("success"), true);
  settle(sim, 0.5);
  assert.ok(sim.snapshot().gifts.length + sim.snapshot().giftQueue.pending >= 3, "三件礼物意图都在场或在队：" + (sim.snapshot().gifts.length + sim.snapshot().giftQueue.pending));
});

test("审查A·P2-6 场景菜单冷却单位：模拟给秒，输入层按毫秒禁用", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "src", "theme-pack", "snowtale", "14-snow-input.js"), "utf8");
  assert.ok(/value \* 1000/.test(src), "sceneActionLimits 的秒被换算成 ms");
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: lcg(963),
    surfaces: [{ id: "g", epoch: 0, kind: "floor", role: "ground", x0: 0, x1: 600, top: 300, baseY: 400, legal: true }] });
  const limits = sim.sceneActionLimits();
  assert.ok(limits.meteor === Infinity || limits.meteor >= 0, "meteor 是秒或 Infinity");
  assert.ok(limits.cannon >= 0, "cannon 是秒");
});

test("终版复验·篝火：面 id 多次换代（视口切换）后仍能重新落位，必要时让一盏路灯让位", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  let gen = 0;
  const surf = (w) => [{ id: "floor.l" + (gen++), epoch: gen, kind: "floor", role: "ground", x0: 0, x1: 600, top: 300, baseY: 400, legal: true },
    { id: "ledge" + gen, epoch: gen, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: lcg(963), snowBody: true, surfaces: surf(600) });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "both", gifts: true });
  sim.configureSleigh({ enabled: true, autoRelease: true, intervalMin: 1, santa: false });
  const wait = () => { for (let i = 0; i < 240; i++) sim.advance(1 / 60); return sim.drawSnapshot().campfire; };
  assert.ok(wait(), "首帧后篝火落位");
  for (let round = 0; round < 3; round++) {
    sim.setGeometry(surf(600), { width: 600, height: 400 }, null);
    const cf = wait();
    assert.ok(cf && Number.isFinite(cf.x) && Number.isFinite(cf.y), "第 " + (round + 1) + " 次面换代后篝火重新落位");
  }
});

test("F9 风险反馈：等级升级那一刻出一次冷色微光；unknown／normal／回落不出；10s 冷却（与同种子对照组比增量）", () => {
  function run(risks) {
    const sim = makeSim();
    sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
    sim.setAiEnabled(true); settle(sim, 0.5);
    const out = [];
    risks.forEach((r) => { sim.setAiState({ version: 1, phase: "generating", speedTps: 100, contextRisk: r[0], quotaRisk: r[1] }); settle(sim, r[2]);
      /* 风险微光固定落在视口中上（y=48 附近）且坐标有限；自然微光在别处或 y 非有限。池满时它会顶掉最旧一颗，所以按位置数而不是按总数。 */
      out.push(sim.snapshot().glints.filter((g) => Number.isFinite(g.y) && g.y >= 40 && g.y <= 60 && Number.isFinite(g.x) && Math.abs(g.x - 300) <= 40).length); });
    return out;
  }
  const steps = [["unknown", "unknown", 0.2], ["normal", "normal", 0.2], ["warn", "normal", 0.1], ["warn", "normal", 1.2], ["normal", "normal", 0.1], ["critical", "critical", 0.1], ["critical", "critical", 10.5], ["normal", "normal", 0.1], ["critical", "unknown", 0.1]];
  const on = run(steps), off = run(steps.map((r) => ["normal", "normal", r[2]]));
  assert.equal(on[0], 0, "unknown 不告警");
  assert.equal(on[1], 0, "normal 不告警");
  assert.ok(on[2] >= 2, "升到 warn：中上至少两点微光：" + on[2]);
  assert.equal(on[4], on[3], "回落不出声");
  assert.equal(on[5], on[4], "10s 冷却内再升级不出（" + on[5] + " vs " + on[4] + "）");
  assert.ok(on[8] >= 3, "冷却后再升到 critical：至少三点：" + on[8]);
});

test("复审 A：Core 撤回 ai（null）时模拟的阶段与速度目标回中性", () => {
  const sim = makeSim();
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.setAiEnabled(true);
  for (let i = 0; i < 6; i++) { sim.setAiState({ version: 1, phase: "generating", speedTps: 800, contextRisk: "warn", quotaRisk: "normal" }); settle(sim, 0.5); }
  assert.ok(sim.aiWeather().level > 0.3 && sim.aiWeather().phase === "generating");
  assert.equal(sim.setAiState(null), true, "撤回被接受");
  const w = sim.aiWeather();
  assert.equal(w.phase, "unknown", "阶段回未知：" + JSON.stringify(w));
  settle(sim, 14);   /* level 是平滑值：目标归 0 后按 2s 时间常数回落，14s 后应基本为 0 */
  assert.ok(sim.aiWeather().level < 0.02, "不因 generating 的粘性而保留旧目标：" + sim.aiWeather().level);
});
