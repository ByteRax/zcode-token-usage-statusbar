"use strict";
/* SnowFX 4.1 · W1 基础修复与资源保障（工作包 FEATURES 1、2、5、6）。固定种子、真实分片；每组先在未改的 1.2.5 上证明失败。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./helpers/theme-pack-load.cjs");
const ROOT = path.join(__dirname, "..", "src", "theme-pack", "snowtale");
const read = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function LCG(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

/* ---------- F1 雪晶：crysSeeds/mkRng 真被消费；六枝同参；四种固定 seed 可区分；图集仍只有一张源 ---------- */
function recordCanvas() {
  const calls = [];
  const gradient = { addColorStop() {} };
  const record = {
    arc(x, y, r) { calls.push(["arc", r]); }, moveTo(x, y) { calls.push(["move", +x.toFixed(4), +y.toFixed(4)]); },
    lineTo(x, y) { calls.push(["line", +x.toFixed(4), +y.toFixed(4)]); }, stroke() { calls.push(["stroke", this.lineWidth]); },
    createRadialGradient() { return gradient; }, createLinearGradient() { return gradient; }
  };
  /* 其余画布方法一律空操作：这里只关心晶体单元格的线段记录。 */
  const c = new Proxy({ lineWidth: 0 }, { get(target, key) { return key in record ? record[key] : (key in target ? target[key] : () => {}); },
    set(target, key, value) { target[key] = value; return true; } });
  return { c, calls };
}
function fakePixi() {
  class Texture { constructor(o) { this.source = o.source; this.frame = o.frame; } static from(v) { return new Texture({ source: { resource: v } }); } destroy() { this.destroyed = true; } }
  return { Texture, CanvasSource: class { constructor(o) { this.resource = o.resource; } }, Rectangle: class { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } } };
}
function bakeAtlas() {
  const Pixi = fakePixi(), made = [], strokes = [];
  const doc = { createElement() { const rec = recordCanvas(); made.push(rec); return { width: 0, height: 0, getContext() { return rec.c; } }; } };
  const api = load(["39-snow-display", "40-scene-assets"], ["raxCreateSnowTaleAssets"]);
  const assets = api.raxCreateSnowTaleAssets(Pixi, doc, null);
  const out = {};
  const get = (key) => { try { return assets.get(key); } catch (e) { if (!/built|mount/i.test(String(e.message))) throw e; return null; } };
  return { Pixi, made, assets, get };
}
test("F1 四种固定 seed 的雪晶图案可区分，且六枝共用同一组参数（六重对称）", () => {
  const { made, assets } = bakeAtlas();
  /* buildAll 在首次 get 时触发；取图集画布的调用记录（第一个创建的 canvas）。 */
  assets.get("flake.crys.0");
  const calls = made[0].calls;
  /* 晶体单元格：每枚 6 枝，每枝 1 条主干＋4 条分枝＝30 条线，共 4 枚＝120 条 lineTo 段落在晶体区间。
     六重对称：把 6 枝的线段按 60° 旋转归一后应完全重合（同一枚内）。 */
  const lines = []; let cx = 0, cy = 0, cell = 64, tx = 0, ty = 0;
  const strokeWidths = new Set();
  calls.forEach((k) => {
    if (k[0] === "move") { tx = k[1]; ty = k[2]; }
    else if (k[0] === "line") lines.push([tx, ty, k[1], k[2]]);
    else if (k[0] === "stroke") strokeWidths.add(k[1]);
  });
  /* 只取晶体段：从第 4 soft + 6 floc 之后开始画不了区分，改用「每 30 段一组、取最后 4 组」。 */
  const segsPerCrystal = 6 * 5;
  assert.ok(lines.length >= segsPerCrystal * 4, "有 4 枚晶体 × 6 枝 × 5 段的线段：" + lines.length);
  const groups = [0, 1, 2, 3].map((i) => lines.slice(lines.length - segsPerCrystal * (4 - i), lines.length - segsPerCrystal * (3 - i)));
  function armLengths(group) {   /* 每枝主干长度（move(0,0)→line） */
    const out = []; for (let a = 0; a < 6; a++) { const s = group[a * 5]; out.push(Math.hypot(s[2] - s[0], s[3] - s[1])); } return out; }
  const sigs = groups.map((g) => JSON.stringify(armLengths(g).map((v) => v.toFixed(3))));
  assert.equal(new Set(sigs).size, 4, "四种固定 seed 的臂长图案两两不同：" + sigs.join(" "));
  groups.forEach((g, i) => {
    const lens = armLengths(g);
    assert.ok(lens.every((v) => Math.abs(v - lens[0]) < 1e-3), "晶体 " + i + " 六枝等长（共用同一组参数）：" + lens.map((v) => v.toFixed(3)).join(","));
    /* 六重对称：第 a 枝的分枝起点绕原点旋转 -a·60° 后落在同一位置 */
    const norm = (a, seg) => { const th = -a * Math.PI / 3, x = seg[2], y = seg[3]; return [x * Math.cos(th) - y * Math.sin(th), x * Math.sin(th) + y * Math.cos(th)]; };
    for (let a = 1; a < 6; a++) for (let s = 1; s < 5; s++) {
      const p0 = norm(0, g[s]), p1 = norm(a, g[a * 5 + s]);
      assert.ok(Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) < 2e-4, "晶体 " + i + " 枝 " + a + " 段 " + s + " 与枝 0 旋转对称");
    }
  });
  /* 图集只有一个 TextureSource，子帧共用；没有逐帧纹理生成 */
  const sources = new Set([0, 1, 2, 3].map((i) => assets.get("flake.crys." + i).source));
  assert.equal(sources.size, 1);
  assert.equal(assets.get("flake.crys.2").source, assets.get("flake.soft.0").source);
});

/* ---------- F5 双后端：流星尘埃与围巾摆动走同一份参数 ---------- */
test("F5 流星尘埃与围巾摆动：GPU 与 Canvas2D 共用同一组数值（同一时刻相位一致）", () => {
  const api = load(["39-snow-display"], ["raxSnowMeteorDustAt", "raxSnowScarfSwing", "raxSnowHash"]);
  const meteor = { x: 300, y: 120, age: 0.86 }, origin = { x: 120, y: 60 }, vel = { x: 360, y: -140 };
  let born = 0; const first = [];
  for (let k = 0; k < 14; k++) { const d = api.raxSnowMeteorDustAt(meteor, origin, vel, k); if (d) { born++; first.push(d); } }
  assert.equal(born, 8, "同时在世 8 颗（每 0.06s 一颗、各活 0.5s）");
  const seen = new Set(); for (let a = 0; a <= 1.2; a += 0.01) for (let k = 0; k < 14; k++) if (api.raxSnowMeteorDustAt({ x: 300, y: 120, age: a }, origin, vel, k)) seen.add(k);
  assert.equal(seen.size, 14, "整个生命周期里 14 个尘埃位都出过场");
  assert.deepEqual(first, first.map((d) => ({ ...d })), "同一输入两次求值结果一致（确定性）");
  const again = []; for (let k = 0; k < 14; k++) { const d = api.raxSnowMeteorDustAt(meteor, origin, vel, k); if (d) again.push(d); }
  assert.deepEqual(again, first);
  assert.equal(api.raxSnowMeteorDustAt({ x: 0, y: 0, age: 0.05 }, origin, vel, 0), null, "第 0 颗 0.06s 才出生");
  /* 围巾：无风时只有自身摆动；有风时随风偏移，两个后端读同一个 wind() */
  const calm = api.raxSnowScarfSwing({ x: 0, t: 0 }, 0, 3);
  assert.ok(Math.abs(calm - Math.sin(3) * 1.2) < 1e-9);
  const windy = api.raxSnowScarfSwing({ x: 150, t: 0 }, 0, 3);
  assert.ok(Math.abs(windy - (Math.sin(3) * 1.2 + 5)) < 1e-9, "风偏钳在 ±5px：" + windy);
  assert.ok(!/Math\.sin\(animTime \* 3\.5/.test(read("42-scene.js")), "GPU 围巾不再用本地时钟自摆，改读共享风场");
  assert.ok(!/function rnd\(seed\) \{ var v = Math\.sin\(seed \* 12\.9898/.test(read("11-render.js")), "Canvas2D 流星尘埃不再自算，改用共享函数");
  assert.ok(/raxSnowMeteorDustAt\(/.test(read("42-scene.js")), "GPU 侧补上了尘埃尾迹");
});

/* ---------- F5 共享风场：模拟对两个后端暴露 wind() ---------- */
test("F5 模拟的 wind() 是两个绘制后端共用的风场来源，快照形状不变", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"], ["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: LCG(963), surfaces: [{ id: "a", epoch: 0, x0: 0, x1: 600, top: 300, baseY: 400, legal: true }] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0.6, busy: false });
  const keys = Object.keys(sim.snapshot()).sort();
  for (let i = 0; i < 180; i++) sim.advance(1 / 60);
  const w = sim.wind();
  assert.deepEqual(Object.keys(w).sort(), ["t", "x"], "wind() 只给 {x,t}");
  assert.ok(w.x > 0, "右风下风场为正：" + w.x);
  assert.deepEqual(Object.keys(sim.snapshot()).sort(), keys, "快照键集不变（既有固定种子回归逐位不变）");
  assert.equal(w.t, sim.activeTime(), "风场时间＝模拟钟");
});

/* ---------- F6 阶梯预算显式；死代码已删 ---------- */
test("F6 质量阶梯：预算显式传入（缺省 60Hz），调用方给目标周期就用调用方的", () => {
  assert.ok(/budgetMs: Number\.isFinite\(opts\.budgetMs\)/.test(read("42-scene.js")), "42-scene 调用阶梯时显式传 budgetMs");
  assert.ok(!/function depositGroundGap|depositGroundGap\(stepSize\)|gapDepositClock/.test(read("10-snow-physics.js")), "空的 depositGroundGap（及其每步调用与闲置计数器）已删除");
  assert.ok(/depositGapShare/.test(read("10-snow-physics.js")), "真实的底缝雪源 depositGapShare 保留");
  const api = load(["44-snow-ladder"], ["raxCreateSnowLadder"]);
  assert.equal(api.raxCreateSnowLadder({}).budgetMs, 1000 / 60);
  assert.equal(api.raxCreateSnowLadder({ budgetMs: 1000 / 30 }).budgetMs, 1000 / 30);
  assert.equal(api.raxCreateSnowLadder({ budgetMs: 1000 / 144 }).budgetMs, 1000 / 144);
});

test("F6 高刷不误降档：120Hz 屏上全部按时到达的帧在 60Hz 预算下不降档", () => {
  const api = load(["44-snow-ladder"], ["raxCreateSnowLadder"]);
  const ladder = api.raxCreateSnowLadder({});
  let t = 1000;
  for (let sec = 0; sec < 40; sec++) for (let f = 0; f < 120; f++) { ladder.observe(t, 1000 / 120, 1.2); t += 1000 / 120; }
  assert.equal(ladder.level, 0, "40 秒 120Hz 满帧：档位保持 0");
});

/* ---------- F2 bell 是总静音：关掉即停全部声音（含圣诞老人进场琶音），节点数有上限，默认不建 AudioContext ---------- */
function audioFixture() {
  const counts = { created: 0, closed: 0, started: 0, stopped: 0, connected: 0 };
  const live = new Set();
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  function node(osc) {
    const n = { onended: null, frequency: param, gain: param,
      connect() { counts.connected++; }, disconnect() { counts.connected--; if (osc) live.delete(n); },
      start() { counts.started++; if (osc) live.add(n); }, stop() { counts.stopped++; } };
    return n;
  }
  class AudioContext {
    constructor() { counts.created++; this.currentTime = 1; this.state = "running"; }
    resume() { return Promise.resolve(); }
    close() { counts.closed++; }
    createOscillator() { return node(true); }
    createGain() { return node(false); }
  }
  return { counts, live, AudioContext };
}
test("F2 bell 总门控：进场琶音的多枚振荡器在静音时立即全停；同时发声有上限；默认不建上下文", async () => {
  const { counts, live, AudioContext } = audioFixture();
  const api = load(["12-snow-audio"], ["zuSnowCreateBell"]);
  const bell = api.zuSnowCreateBell({ AudioContext }, () => true, { add() {} });
  assert.equal(counts.created, 0, "构造时不创建 AudioContext（默认静音）");
  assert.equal(bell.ringSanta(), false); assert.equal(bell.ring(), false);
  assert.equal(await bell.enable({ isTrusted: false }), false); assert.equal(counts.created, 0, "非可信手势不创建");
  assert.equal(await bell.enable({ isTrusted: true }), true);
  assert.equal(bell.ringSanta(), true);
  assert.equal(live.size, 9, "解锁时的那一声铃＋进场琶音 8 枚振荡器在响：" + live.size);
  bell.mute();
  assert.equal(live.size, 0, "静音即停：进场琶音一枚不剩");
  assert.equal(counts.connected, 0, "全部节点断开");
  assert.equal(bell.ringSanta(), false); assert.equal(counts.closed, 1);
  /* 上限：重复触发不叠加超过 16 枚 */
  const second = api.zuSnowCreateBell({ AudioContext }, () => true, { add() {} });
  await second.enable({ isTrusted: true });
  second.ringSanta(); second.ringSanta();
  assert.ok(live.size <= 16, "同时发声不超过 16 枚：" + live.size);
  second.dispose();
  assert.equal(live.size, 0, "销毁即清");
});
test("F2 设置面板：bell 的标签如实写成总开关、默认静音", () => {
  const api = load(["01-config", "21-settings-ui"], ["zuSnowSettingsSpec", "zuThemeSettingsHtml"], { ZU_TOKENS: null });
  const L = (zh) => zh;
  const html = api.zuThemeSettingsHtml(L);
  assert.ok(html.indexOf("场景音效（总开关，默认静音）") > 0);
  assert.equal(api.zuSnowSettingsSpec().defaults.bell, false);
});
