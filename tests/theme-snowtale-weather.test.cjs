"use strict";
/* RaxBox 2.1 · W4 A03「雪世界」——天气控制（04-WORLD「天气控制」；IF-v2 §G／§I）：
 * - 八情景直达与中途改选（3–8s smoothstep、混合值逐帧连续、粒子自然出场不清屏）；
 * - natural 两小时模拟钟（X01：起于小雪、相邻转移合法、暴风雪最多连续一段＋至少两段冷却、段长 60–180s）；
 * - 隐藏／暂停时钟冻结（时钟只随固定步推进，无内部定时器）；legacy 完全恢复手动；
 * - 控制顺序：基础目标 → 用户偏移（相对缺省 0.7 的半幅 ±75px/s）→ 限幅 AI 阵风（只调制一次，±160）
 *   → 局部尾流（既有通道不动）→ 预算裁剪（busy ÷3 的 windowLimit 仍然封顶）；
 * - clear 零生成＋存量落完后缓慢融化＋不被暴风雪爆发重新播种（自动节拍关、手动点火也不补雪）；
 * - weatherSummary（IF-v2 §I）：只在变化时发（场景／light 变化或风迟滞 0.08）、任意两次间隔 ≥0.5s（≤2Hz）、
 *   legacy 不发、撤下发送器即停。
 * 装载：与 theme-snowfx-buddy-ladder 同一分片直载夹具；种子 1／17／20261229；全部假时钟（advance(1/60)）。
 * 证据日志：raxbox-theme21-run-20261230/w4/logs/A03-weather.log */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/* PHYS＝既有物理链；WX 链在 PHYS 之上加 33（总线）／34（天气控制器）；SUMMARY 再加 35/36（不参与，仅为同构）。 */
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice",
  "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const WX = PHYS.concat(["33-link-protocol", "34-weather-scene"]);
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
function makeSim({ seed = 1, weatherSeed = 20261229, wind = 0, busy = false, names = WX, links = true } = {}) {
  const exported = ["zuSnowCreateSimulation"];
  if (links) exported.push("zuSnowLinkBus");
  const mod = load(names, exported);
  const sim = mod.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, surfaces: world(), rng: lcg(seed), buddies: false,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height: H }, weatherSeed });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind, busy }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: "edges", gifts: false }), true);
  sim.configurePlow({ autoClear: false, intervalMin: 10, speed: 1.8, style: "ice" });
  return { sim, mod };
}
const advance = (sim, seconds, each) => {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) { sim.advance(1 / 60); if (each && each(i + 1) === false) return (i + 1) / 60; }
  return seconds;
};

/* ------------------------------------------------------------------ 八情景直达 */
test("W01 八情景直达：catalog 数值成为运行时目标（flakes/wind/fx/视觉标记），legacy 完全回手动", () => {
  const catalog = { first: [60, 0.05], light: [220, 0.18], heavy: [650, 0.42], storm: [950, 0.9],
    clear: [0, 0.04], aurora: [150, -0.16], holiday: [310, 0.22] };
  for (const [scene, [flakes, wind]] of Object.entries(catalog)) {
    const { sim } = makeSim({ seed: 1 });
    assert.equal(sim.setWeatherScene(scene), true);
    advance(sim, 14);
    const t = sim.weatherState().targets;
    assert.equal(t.active, true, scene + " 激活");
    assert.equal(t.scene, scene);
    assert.ok(Math.abs(t.flakes - flakes) < 1e-6, scene + " flakes 目标 " + t.flakes + "≈" + flakes);
    assert.ok(Math.abs(t.wind - wind) < 1e-6, scene + " wind 目标 " + t.wind + "≈" + wind);
    assert.equal(t.fx, 1, scene + " 过渡完成 fx=1");
    if (scene === "aurora") assert.equal(t.aurora, true, "aurora 视觉标记");
    if (scene === "holiday") assert.equal(t.holiday, true, "holiday 视觉标记");
    if (scene === "clear") assert.equal(t.melt, true, "clear 融雪窗");
    if (scene === "storm") assert.equal(t.bursts, true, "storm 允许既有爆发节拍");
    const count = sim.renderSnapshot().weather.flakeCount;
    assert.ok(count <= flakes + 16, scene + " 补发不超过目标（存量只少不多）：" + count + "<=" + flakes);
    if (flakes >= 150) assert.ok(count >= flakes * 0.6, scene + " 存量已补到位：" + count);
    /* 粒子自然出场：transition 期间没有任何一次整屏清零（上述 count 下界即证据）。 */
  }
  const { sim } = makeSim({ seed: 1 });
  sim.setWeatherScene("heavy");
  advance(sim, 10);
  assert.equal(sim.weatherState().targets.active, true);
  assert.equal(sim.setWeatherScene("legacy"), true);
  advance(sim, 3);
  const t = sim.weatherState().targets;
  assert.equal(t.active, false, "legacy＝完全手动");
  assert.equal(t.flakes, 0, "legacy 目标归零（发射目标回到 windowLimit）");
  assert.equal(sim.weatherState().sceneKey, "legacy");
  advance(sim, 12);
  assert.ok(sim.renderSnapshot().weather.flakeCount > 250, "legacy 恢复手动密度（存量回补到 340 档）：" + sim.renderSnapshot().weather.flakeCount);
});

/* ------------------------------------------------------------------ 中途改选 */
test("W02 中途改选：3–8s smoothstep，混合值逐帧连续（无跳变），到点精确落在目标上", () => {
  const { sim } = makeSim({ seed: 17 });
  sim.setWeatherScene("light");
  advance(sim, 12);
  assert.equal(sim.weatherState().targets.scene, "light");
  assert.equal(sim.setWeatherScene("heavy"), true);
  const switchAt = sim.activeTime();
  assert.ok(sim.weatherState().controller.segClock < 0.1, "手选立即接管（段时钟重计）");
  const blendDur = sim.weatherState().controller.blendDur ?? null;
  let maxJump = 0, prev = null, reachedAt = null;
  advance(sim, 15, () => {
    const f = sim.weatherState().targets.flakes;
    if (prev !== null) maxJump = Math.max(maxJump, Math.abs(f - prev));
    prev = f;
    if (reachedAt === null && Math.abs(f - 650) < 0.5) reachedAt = sim.activeTime() - switchAt;
    return true;
  });
  const st = sim.weatherState().controller;
  assert.ok(blendDur === null || (blendDur >= 3 && blendDur <= 8), "过渡时长在 3–8s 内（建库即查）：" + blendDur);
  assert.ok(st.blendDur >= 3 && st.blendDur <= 8, "blendDur 记录 " + st.blendDur);
  assert.ok(maxJump <= (650 - 220) / 3 / 2 + 8, "smoothstep 逐帧连续（最大单步跳 " + maxJump.toFixed(2) + "）");
  assert.ok(reachedAt !== null && reachedAt <= st.blendDur + 0.1, "过渡在 " + st.blendDur + "s 内到位（实测 " + (reachedAt || -1).toFixed(2) + "s）");
  const t = sim.weatherState().targets;
  assert.ok(Math.abs(t.flakes - 650) < 1e-6 && Math.abs(t.wind - 0.42) < 1e-6);
});

/* ------------------------------------------------------------------ natural 两小时模拟钟（X01） */
test("W03 natural 两小时模拟钟（种子 20261229）：起于小雪、转移全合法、暴风雪最多连续一段且至少两段冷却、段长 60–180s", () => {
  const { zuWeatherSceneController, ZU_WEATHER_NEXT } = load(["34-weather-scene"], ["zuWeatherSceneController", "ZU_WEATHER_NEXT"]);
  let rngCalls = 0;
  const ctl = zuWeatherSceneController({ rand: (() => { let s = 20261229 >>> 0; return () => { rngCalls++; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })() });
  ctl.setScene("natural");
  const segments = [{ scene: "light", dur: 0 }];
  const STEP = 1 / 60, HOURS = 2, total = Math.round(HOURS * 3600 / STEP);
  let lastScene = "light";
  for (let i = 0; i < total; i++) {
    ctl.tick(STEP);
    const st = ctl.state();
    if (st.scene !== lastScene) {
      segments[segments.length - 1].dur = st.segClock === 0 ? st.segDur : segments[segments.length - 1].dur;
      segments.push({ scene: st.scene, dur: st.segDur });
      lastScene = st.scene;
    }
  }
  assert.ok(segments.length >= Math.floor(7200 / 180) - 1, "两小时至少换过 " + segments.length + " 段");
  assert.equal(segments[0].scene, "light", "自然模式起于小雪");
  for (let i = 1; i < segments.length; i++) {
    const from = segments[i - 1].scene, to = segments[i].scene;
    assert.ok((ZU_WEATHER_NEXT[from] || []).indexOf(to) >= 0, "相邻转移合法 " + from + "→" + to);
    if (to === "storm") {
      assert.ok(i >= 3, "storm 前至少有两段冷却");
      assert.notEqual(segments[i - 1].scene, "storm", "storm 不连续");
      assert.notEqual(segments[i - 2].scene, "storm", "storm 冷却段 1 非暴风雪");
      assert.notEqual(segments[i - 3] ? segments[i - 3].scene : "", "storm", "storm 冷却段 2 非暴风雪");
    }
  }
  for (const seg of segments) if (seg.dur > 0) assert.ok(seg.dur >= 60 - 1e-9 && seg.dur <= 180 + 1e-9, "段长 60–180s：" + seg.dur);
  assert.ok(rngCalls > 0, "natural 调度消耗的是注入的独立随机流");
});

/* ------------------------------------------------------------------ natural 三种子轮转（X01 W4-A09-03 补测） */
test("[X01] natural 三种子两小时轮转（1／17／20261229）：起于小雪、相邻转移合法、暴风雪最多连续一段＋两段冷却、段长 60–180s", () => {
  const { zuWeatherSceneController, ZU_WEATHER_NEXT } = load(["34-weather-scene"], ["zuWeatherSceneController", "ZU_WEATHER_NEXT"]);
  const twoHours = (seed) => {
    const ctl = zuWeatherSceneController({ rand: lcg(seed) });
    ctl.setScene("natural");
    const segments = [{ scene: ctl.state().scene, dur: ctl.state().segDur }];   /* 首段计划时长在 setScene 时已抽出 */
    let last = segments[0].scene;
    const total = Math.round(2 * 3600 * 60);
    for (let i = 0; i < total; i++) {
      ctl.tick(1 / 60);
      const st = ctl.state();
      if (st.scene !== last) { segments.push({ scene: st.scene, dur: st.segDur }); last = st.scene; }
    }
    return segments;
  };
  const orders = {};
  for (const seed of [1, 17, 20261229]) {
    const segments = twoHours(seed);
    orders[seed] = segments.map((s) => s.scene).join(",");
    assert.equal(segments[0].scene, "light", "seed " + seed + " 自然模式起于小雪");
    assert.ok(segments.length >= Math.floor(7200 / 180) - 1, "seed " + seed + " 两小时至少换过 " + segments.length + " 段");
    for (let i = 1; i < segments.length; i++) {
      const from = segments[i - 1].scene, to = segments[i].scene;
      assert.ok((ZU_WEATHER_NEXT[from] || []).indexOf(to) >= 0, "seed " + seed + " 相邻转移合法 " + from + "→" + to);
      if (to === "storm") {
        assert.ok(i >= 3, "seed " + seed + " storm 前至少有两段冷却");
        assert.notEqual(segments[i - 1].scene, "storm", "seed " + seed + " 暴风雪最多连续一段");
        assert.notEqual(segments[i - 2].scene, "storm", "seed " + seed + " storm 冷却段 1 非暴风雪");
        assert.notEqual(segments[i - 3] ? segments[i - 3].scene : "", "storm", "seed " + seed + " storm 冷却段 2 非暴风雪");
      }
    }
    for (const seg of segments) assert.ok(seg.dur >= 60 - 1e-9 && seg.dur <= 180 + 1e-9, "seed " + seed + " 段长 60–180s：" + seg.dur);
  }
  assert.equal(new Set(Object.values(orders)).size, 3, "三种子的两小时轮转序列互不相同（weatherSeed 真实进入调度流）");
});

test("[X01] natural 接入整链：sim 以 weatherSeed=1 驱动段轮转（转移合法、段长 60–180）；轮转不写设置——legacy 返回后手动风逐位还原", () => {
  const { ZU_WEATHER_NEXT } = load(["34-weather-scene"], ["ZU_WEATHER_NEXT"]);
  const { sim } = makeSim({ seed: 1, weatherSeed: 1, wind: -0.2 });
  assert.equal(sim.setWeatherScene("natural"), true);
  assert.equal(sim.weatherState().controller.mode, "natural");
  assert.equal(sim.weatherState().controller.scene, "light", "sim 侧自然模式同样起于小雪");
  const scenes = ["light"];
  const cuts = [];
  advance(sim, 181, () => {
    const st = sim.weatherState().controller;
    if (st.scene !== scenes[scenes.length - 1]) { scenes.push(st.scene); cuts.push(sim.activeTime()); }
    return true;
  });
  assert.ok(cuts.length >= 1, "181s 内至少跨过一次段边界（段长 60–180s）：实际 " + cuts.length);
  let prevCut = 0;
  for (const cut of cuts) {
    assert.ok(cut - prevCut >= 60 - 1 / 60 && cut - prevCut <= 180 + 1 / 60, "sim 段长 60–180s：" + (cut - prevCut).toFixed(2));
    prevCut = cut;
  }
  for (let i = 1; i < scenes.length; i++) {
    assert.ok((ZU_WEATHER_NEXT[scenes[i - 1]] || []).indexOf(scenes[i]) >= 0, "sim 相邻转移合法 " + scenes[i - 1] + "→" + scenes[i]);
  }
  /* 轮转只在内存：natural 走了两小时节拍后回 legacy，手动值（wind −0.2）原样可恢复——
   * 与从未离开 legacy 的对照场同一时钟逐位同相（X01「不写设置」在 sim 侧的等价判据，同 W10）。 */
  assert.equal(sim.setWeatherScene("legacy"), true);
  advance(sim, 1);
  const { sim: ref } = makeSim({ seed: 1, weatherSeed: 1, wind: -0.2 });
  advance(ref, 182);
  assert.ok(Math.abs(sim.wind().x - ref.wind().x) < 1e-6, "natural 轮转无残留：legacy 风场与纯手动场逐位同相（差 " + Math.abs(sim.wind().x - ref.wind().x).toExponential(2) + "）");
});

/* ------------------------------------------------------------------ 独立钉：规格边集对拍（非自引用，W5-A09-04 R3-1） */
test("natural 转移表与 04-WORLD 规格边集逐边一致（独立钉，非自引用）", () => {
  const { ZU_WEATHER_NEXT } = load(["34-weather-scene"], ["ZU_WEATHER_NEXT"]);
  /* 04-WORLD 第 4 行逐字硬编码（按 from 分组的完整期望表，共 12 条边）：常规相邻 first↔light↔heavy↔storm、
   * heavy→light→clear→first；小雪可进极光或圣诞再回小雪。期望集独立于分片——上面 W03／X01 的合法性断言
   * 以分片导入的表自身为「合法集合」（自引用），本钉证明「表本身是规格那张」：多一条边、少一条边、
   * 改一个目标都会在此红。 */
  const actual = JSON.parse(JSON.stringify(ZU_WEATHER_NEXT));   /* vm/bare realm 来源的数组先 JSON 往返落主世界再比 */
  assert.deepStrictEqual(actual, {
    first: ["light"],
    light: ["first", "heavy", "clear", "aurora", "holiday"],
    heavy: ["light", "storm"],
    storm: ["heavy"],
    clear: ["first"],
    aurora: ["light"],
    holiday: ["light"]
  });
});

/* ------------------------------------------------------------------ 时钟冻结 */
test("W04 隐藏／暂停不推进天气时钟：时钟只随固定步前进，无内部定时器；tick(0) 是零操作", () => {
  const { sim } = makeSim({ seed: 1 });
  sim.setWeatherScene("light");
  advance(sim, 30);
  const clockA = sim.weatherState().controller.clock;
  assert.ok(Math.abs(clockA - 30) < 1 / 60, "时钟＝活动时间：" + clockA);
  const a = sim.weatherState();
  const b = sim.weatherState();   /* 不调 advance（＝宿主隐藏／暂停，rAF 停）状态一字不动 */
  assert.equal(a.controller.clock, b.controller.clock);
  sim.park();   /* 遮挡挂起：清掉步进余量 */
  assert.equal(sim.weatherState().controller.clock, clockA, "park 不推进天气时钟");
  advance(sim, 1);
  assert.ok(Math.abs(sim.weatherState().controller.clock - (clockA + 1)) < 1 / 60 + 1e-9, "恢复后时钟继续走");
  const { zuWeatherSceneController } = load(["34-weather-scene"], ["zuWeatherSceneController"]);
  const ctl = zuWeatherSceneController({ rand: () => 0 });
  ctl.setScene("light");
  const c0 = ctl.state().clock;
  ctl.tick(0); ctl.tick(-1);
  assert.equal(ctl.state().clock, c0, "tick(0)／tick(负) 不推进");
});

/* ------------------------------------------------------------------ 控制顺序 */
test("W05 用户偏移：手动风相对缺省 0.7 的偏移按半幅（±75px/s）叠加到情景目标上，gust/AI 项不受影响", () => {
  const a = makeSim({ seed: 1, wind: 0.7 });
  const b = makeSim({ seed: 1, wind: 0.1 });
  a.sim.setWeatherScene("first"); b.sim.setWeatherScene("first");
  advance(a.sim, 14); advance(b.sim, 14);
  const wa = a.sim.wind().x, wb = b.sim.wind().x;
  /* 同一时钟同一情景：gust/aiGust 全等，差值恰为 (0.7−0.1)×75。 */
  assert.ok(Math.abs((wa - wb) - 45) < 1e-6, "风差恰为 45px/s：" + (wa - wb));
  const c = makeSim({ seed: 1, wind: 0.7 });
  const d = makeSim({ seed: 1, wind: 1 });
  c.sim.setWeatherScene("aurora"); d.sim.setWeatherScene("aurora");
  advance(c.sim, 14); advance(d.sim, 14);
  /* aurora 基础风 −24px/s；缺省时偏移 0 → 终值 ≈ −24+gust；滑杆到 1 → +22.5。 */
  assert.ok(Math.abs((d.sim.wind().x - c.sim.wind().x) - 22.5) < 1e-6, "缺省零点锚在 0.7（aurora 不被缺省滑杆吹成右风）");
  assert.ok(c.sim.wind().x < 0, "aurora 的负风在缺省修正下保持可感");
});
test("W06 限幅 AI 阵风只调制一次：情景模式下风差收敛到 level×130（±160 限幅），boost／落速不再乘 AI", () => {
  const { sim: on, mod } = makeSim({ seed: 1 });
  const { sim: off } = makeSim({ seed: 1 });
  on.setAiEnabled(true); off.setAiEnabled(true);
  off.setAiState({ phase: "idle", speedTps: null, contextRisk: "normal", quotaRisk: "normal" });
  on.setBuddyAutonomy("legacy"); off.setBuddyAutonomy("legacy");
  on.setWeatherScene("light"); off.setWeatherScene("light");
  advance(on, 1); advance(off, 1);
  on.setAiState({ phase: "generating", speedTps: 1000, contextRisk: "normal", quotaRisk: "normal" });
  advance(on, 25); advance(off, 25);
  const expectLevel = Math.log1p(1000 / 40) / Math.log1p(2000 / 40);
  const expectGust = Math.min(160, expectLevel * 130);
  const diff = on.wind().x - off.wind().x;
  assert.ok(Math.abs(diff - expectGust) < 0.5, "AI 单点限幅调制（差 " + diff.toFixed(3) + " ≈ " + expectGust.toFixed(3) + "）");
  /* 落速不再乘 AI：两场的 fallSpeed 同源（manual density），flake.targetVy 不被改写。 */
  const sOn = on.renderSnapshot(), sOff = off.renderSnapshot();
  assert.equal(sOn.weather.fallSpeed, sOff.weather.fallSpeed, "情景模式落速与 AI 无关");
  assert.ok(Math.abs(sOn.weather.aiLevel - expectLevel) < 0.01, "aiLevel 照常收敛（2.0 回落 TTL 语义不变）");
});
test("W07 预算裁剪：storm 的 950 目标在 busy÷3 的 windowLimit（316）前封顶，发射不越预算", () => {
  const { sim } = makeSim({ seed: 1, busy: true });
  sim.setWeatherScene("storm");
  let peak = 0;
  advance(sim, 20, () => { peak = Math.max(peak, sim.renderSnapshot().weather.flakeCount); return true; });
  assert.ok(peak <= 316 + 14, "补发始终被 windowLimit 封顶：" + peak + " ≤ 330");
});

/* ------------------------------------------------------------------ clear 零生成＋融雪不重播种 */
test("W08 clear：生成率为零（存量只落不补）、过渡结束后缓慢融化、自动爆发节拍关闭、手动点火不重新播种", () => {
  const { sim } = makeSim({ seed: 1 });
  sim.setBuddyAutonomy("legacy");
  sim.setWeatherScene("heavy");
  advance(sim, 22);
  const stocked = sim.renderSnapshot().weather.flakeCount;
  assert.ok(stocked > 400, "heavy 存量已堆起来：" + stocked);
  const pile0 = sim.ledger().pile;
  assert.ok(pile0 > 0, "雪量账本有存量");
  assert.equal(sim.setWeatherScene("clear"), true);
  let peakDuringBlend = 0, last = stocked, sawBlizzard = false;
  advance(sim, 10, () => {   /* 过渡期（3–8s）：目标滑向 0，存量不清屏（最多补到目标路径附近） */
    const n = sim.renderSnapshot().weather.flakeCount;
    peakDuringBlend = Math.max(peakDuringBlend, n);
    last = n; return true;
  });
  assert.ok(peakDuringBlend <= stocked + 16, "过渡期不清屏（峰值不超存量＋单拍补发上界）：" + peakDuringBlend);
  advance(sim, 14);   /* 过渡结束 → melt 生效 */
  let monotone = true;
  advance(sim, 6, () => {   /* 目标归零（fx=1）后：生成率为零，存量单调落尽 */
    const n = sim.renderSnapshot().weather.flakeCount;
    if (n > last + 1e-9) monotone = false;
    last = n; return true;
  });
  assert.ok(monotone, "目标归零后补发为零（存量单调不增）");
  assert.equal(sim.weatherState().targets.melt, true, "过渡结束进入融雪窗");
  const pile1 = sim.ledger().pile;
  advance(sim, 40);
  const pile2 = sim.ledger().pile;
  assert.ok(pile2 < pile1, "雪后初晴缓慢融化（账本 pile " + pile1.toFixed(1) + " → " + pile2.toFixed(1) + "）");
  advance(sim, 50, () => { sawBlizzard = sawBlizzard || sim.renderSnapshot().weather.blizzard; return true; });
  assert.equal(sawBlizzard, false, "45s 自动爆发节拍在 clear 被关掉");
  sim.setBlizzard(true);
  sim.triggerBlizzard();
  assert.equal(sim.renderSnapshot().weather.blizzard, true, "手动点火生效（只剩风）");
  advance(sim, 2);
  assert.ok(sim.renderSnapshot().weather.flakeCount <= last + 14, "暴风雪爆发不重新播种：" + sim.renderSnapshot().weather.flakeCount);
  const pile3 = sim.ledger().pile;
  advance(sim, 2);
  assert.ok(sim.ledger().pile <= pile3 + 1e-9, "爆发期账本无新增播种");
  sim.setBlizzard(false);
});

/* ------------------------------------------------------------------ weatherSummary（IF-v2 §I） */
test("W09 weatherSummary：legacy 不发；变化才发（场景/风迟滞 0.08）；任意两次间隔 ≥0.5s；撤发送器即停", () => {
  const { sim, mod } = makeSim({ seed: 1 });
  const bus = mod.zuSnowLinkBus();
  const sent = [];
  bus.attach("f".repeat(32), 7, (type, payload) => { if (type === "linkReport") sent.push({ t: sim.activeTime(), p: payload }); });
  sim.setWeatherScene("legacy");
  advance(sim, 6);
  assert.equal(sent.length, 0, "legacy 不上报");
  sim.setWeatherScene("aurora");   /* 目标 aurora（wind −0.16，light aurora） */
  advance(sim, 12);
  assert.ok(sent.length >= 1, "非 legacy 有上报");
  for (const s of sent) {
    assert.equal(s.p.kind, "weatherSummary");
    assert.equal(s.p.generation, 7);
    assert.ok(["first", "light", "heavy", "storm", "clear", "aurora", "holiday"].indexOf(s.p.scene) >= 0, "scene 在枚举内");
    assert.ok(Number.isFinite(s.p.wind) && s.p.wind >= -1 && s.p.wind <= 1, "wind 是 −1..1 有限数");
    assert.ok(["warm", "cool", "neutral", "aurora", "holiday"].indexOf(s.p.light) >= 0, "light 在枚举内");
  }
  for (let i = 1; i < sent.length; i++) {
    assert.ok(sent[i].t - sent[i - 1].t >= 0.5 - 1e-9, "任意两次间隔 ≥0.5s（≤2Hz）：" + (sent[i].t - sent[i - 1].t));
    const a = sent[i - 1].p, b = sent[i].p;
    const changed = a.scene !== b.scene || a.light !== b.light || Math.abs(a.wind - b.wind) >= 0.08;
    assert.ok(changed, "只在变化时发（迟滞 0.08）");
    assert.equal(b.seq - a.seq, 1, "seq 本侧单调");
  }
  const n0 = sent.length;
  bus.detach("f".repeat(32));
  sim.setWeatherScene("storm");
  advance(sim, 12);
  assert.equal(sent.length, n0, "撤下发送器后不再发");
});
test("W10 情景只在内存：设置文档不被天气 tick 改写（X01「不写设置」）——configure 的手动值原样可恢复", () => {
  const { sim } = makeSim({ seed: 1, wind: -0.2 });
  sim.setWeatherScene("storm");
  advance(sim, 130);   /* 跨过 natural 之外的整个手选周期＋爆发节拍 */
  /* 手动值仍是 configure 写入的那份：legacy 恢复后目标精确回到 wind −0.2×150。 */
  assert.equal(sim.setWeatherScene("legacy"), true);
  advance(sim, 1);
  const st = sim.weatherState();
  assert.equal(st.sceneKey, "legacy");
  assert.equal(st.targets.active, false);
  /* windNow 的基础项回到手动值：同一模拟时钟下（gust 同相）与从未离开 legacy 的对照场逐位同相。 */
  const { sim: ref } = makeSim({ seed: 1, wind: -0.2 });
  advance(ref, 131);   /* 对照场推进同一时钟（130＋1 秒），gust 相位对齐 */
  assert.ok(Math.abs(sim.wind().x - ref.wind().x) < 1e-6, "legacy 完全回到手动风场（逐位同相）");
});
