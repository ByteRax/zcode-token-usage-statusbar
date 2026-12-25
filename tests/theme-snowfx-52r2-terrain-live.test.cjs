"use strict";
/* SnowFX 5.2 R2 · 雪檐／局部雪崩接进真实仿真后的端到端回归（2026-12-25 首轮预览抓到的三处集成缺陷）。
 *
 * ① ctx.piles 必须是雪堆适配对象（带 view／takeColumns／shiftMass／giveMass／place 的那个），不是 view() 的只读数据：
 *    28／29 先认 typeof pile.view === "function" 才动土——给错成数据视图时雪檐永远不长、雪崩永远不启动，
 *    而两片分片各自的单测喂的是真对象，一直是绿的。
 * ② relax 的流出列不按容量钳：丘区列本来就立在基础容量之上（播种的 86px 丘、容量 44），流出只会让高度下降，
 *    钳到容量等于把容量之上的整段雪抹掉——雪檐从丘肩取雪后丘顶列一流出就丢几十个单位质量。
 * ③ 雪檐块体落地经 place（只收能收的、拒收不入 capLoss）：余量报 lost → retired，一段质量只记一次；
 *    旧写法走 giveMass 先记进本面 capLoss、再记 retired，双计。
 * 口径同 theme-snowfx-52r2-host-mass：error＝input−active−pile−balls−snowmen−cornice−escaped−capLoss−retired−cleared。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
  "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "43-decor-layout", "48-render-report"];
function load(exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const W = 1440, H = 900, TOP = 724;
const ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
const SV = { x: 0, y: 0, width: W, height: 872 };
/* 预览页同款几何：输入卡片是一道檐口，地面贴窗口底、卡片是地面上的实体控件。 */
const surfaces = [
  { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true,
    radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
  { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: 900, legal: true, radii: FLAT,
    supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: 872 - TOP - 28 }] }
];
function world(opts = {}) {
  const api = load(["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: 44, rng: lcg(opts.seed || 520252), snowBody: true, surfaces, snowViewport: SV }, opts.sim || {}));
  sim.configure(Object.assign({ density: 400, flakeSize: 1, wind: 0.9, busy: false }, opts.config || {}));
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, SV), true, "setGeometry");
  return sim;
}
function run(sim, seconds, each) { const n = Math.round(seconds * 60); for (let i = 0; i < n; i++) { sim.advance(1 / 60); if (each && each(i) === false) return i; } return -1; }
function closed(sim, label) {
  const l = sim.ledger();
  const rel = Math.abs(l.error) / Math.max(1, l.input);
  assert.ok(rel <= 1e-12, label + "：账本闭合（相对误差 " + rel.toExponential(2) + "，绝对 " + l.error.toExponential(2) + "）");
  return l;
}
const cornicesOf = (sim) => sim.drawSnapshot(0).cornices;
const avalanchesOf = (sim) => sim.drawSnapshot(0).avalanches;

test("雪檐在真实仿真里会长出来：有风、输入框端部与丘肩起檐，质量从支撑列真实转来，账本闭合", () => {
  const sim = world();
  const hit = run(sim, 30, () => cornicesOf(sim).length > 0 ? false : undefined);
  assert.ok(hit >= 0, "30 秒内出现雪檐（旧缺陷：ctx.piles 给成数据视图，永远不起檐）");
  const list = cornicesOf(sim);
  const l = closed(sim, "起檐时");
  assert.ok(l.cornice > 0, "雪檐桶有质量：" + l.cornice.toFixed(2));
  for (const c of list) {
    assert.ok(c.region === 0 || c.region === 1, "檐挂在输入框或地面上");
    assert.ok(c.length > 0 && c.mass > 0, "檐有长度有质量");
    assert.ok(c.state === "attached" || c.state === "stressed", "新檐是挂着的：" + c.state);
  }
  /* 再跑 60 秒：经历生长、超载断裂、块体落地——账本一路闭合，雪檐质量始终等于列表里的挂檐＋在途块体 */
  run(sim, 60, (i) => {
    if (i % 300 === 299) {
      const lc = closed(sim, "60 秒内第 " + ((i + 1) / 60) + " 秒");
      let listed = 0;
      for (const c of cornicesOf(sim)) { listed += c.mass; for (const b of c.blocks) if (b.r > 0 && !b.landed) listed += b.mass; }
      assert.ok(Math.abs(listed - lc.cornice) <= 1e-6 * Math.max(1, lc.cornice), "雪檐桶＝列表里的挂檐＋在途块体：" + listed.toFixed(2) + " vs " + lc.cornice.toFixed(2));
    }
  });
});

test("无风（风设置 0、只有阵风）不起檐：檐要风持续把雪吹过棱线", () => {
  const sim = world({ config: { wind: 0, density: 0 } });
  run(sim, 30);
  assert.equal(cornicesOf(sim).length, 0, "阵风峰值 ≈22 低于起檐风速 24");
  const sim2 = world({ config: { wind: 0, density: 0 } });
  assert.ok(Math.abs(sim2.wind().x) < 24, "前提：风设置 0、密度 0 时基风＋阵风不超过 24：" + sim2.wind().x.toFixed(1));
});

test("局部雪崩在真实仿真里会启动：挖出的陡坡＋触发 → 接管区间出现、质量只在列间滑移、账本闭合", () => {
  const sim = world({ config: { wind: 0, density: 0 } });
  const ground = 1;
  assert.ok(sim.digSnow(ground, 250, 330) > 0, "前提：在左丘坡上挖出一道沟（两侧堆起陡坡）");
  sim.avalancheNotify("plow-dump", ground, 330, 1);
  const hit = run(sim, 4, () => avalanchesOf(sim).length > 0 ? false : undefined);
  assert.ok(hit >= 0, "触发后出现活动区（旧缺陷：ctx.piles 给成数据视图，雪崩永远不启动）");
  const a = avalanchesOf(sim)[0];
  assert.equal(a.region, ground);
  assert.ok(a.x1 > a.x0 && a.x0 >= 0 && a.x1 <= W, "接管区间在面上：" + a.x0.toFixed(0) + "–" + a.x1.toFixed(0));
  closed(sim, "启动时");
  run(sim, 6);
  closed(sim, "滑移结束后");
  assert.ok(avalanchesOf(sim).length === 0 || avalanchesOf(sim).every((q) => q.phase === "settle"), "有界：几秒内结算");
});

test("鼠标快扫只起局部塌落：接管不超过鼠标上限（16 列），不带动整面丘坡；扫出的沟不被重新填平", () => {
  const sim = world({ config: { wind: 0, density: 0 } });
  const at = (x) => sim.surfaceSample(1, x).top;
  /* 在左侧丘顶扫出一条沟（经真实输入通道的同一入口：风蚀） */
  const peakX = 200, y = sim.surfaceSample(1, peakX).top - 20;
  for (let k = 0; k <= 9; k++) sim.windScour(1, 160 + k * 16, 1400, y);
  const dug = at(280);
  for (let x = 160; x <= 300; x += 8) sim.avalancheNotify("mouse-fast", 1, x, 0.4);
  let widest = 0;
  run(sim, 3, () => { for (const a of avalanchesOf(sim)) widest = Math.max(widest, a.x1 - a.x0); });
  assert.ok(widest > 0, "前提：确实起过局部塌落");
  assert.ok(widest <= 16 * 3.01 + 1e-6, "鼠标起的区最宽 " + widest.toFixed(0) + "px ≤ 16 列（48px）——旧写法并成 194px 的整面坡");
  assert.ok(at(280) <= dug + 2, "两秒后沟还在（只按安息角轻微塌边）：" + dug.toFixed(2) + " → " + at(280).toFixed(2));
  closed(sim, "塌落后");
});

test("relax 流出列不按容量钳：立在容量之上的丘顶列向挖出的坑流雪后，总质量不变（旧写法把丘顶钳回容量、丢几十个单位）", () => {
  const api = load(["zuSnowCreatePile"]);
  /* 薄地面（承载线到面顶只有 40px）：丘区容量抬不上去，规划轮廓播下的 80px 丘立在 44px 的基础容量之上。 */
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 60, baseY: 100, legal: true, kind: "floor", role: "ground" }, 44, 60, true);
  const view = pile.view(), targets = new Float64Array(view.count);
  for (let i = 18; i <= 30; i++) targets[i] = 80;
  assert.ok(pile.shapeDune(targets, true) > 0, "前提：播下一道丘");
  pile.extract(170, 210, 1);
  const snap = () => pile.snapshot();
  const total = () => { const s = snap(); let m = 0; for (let i = 0; i < s.heights.length; i++) m += s.heights[i] * (s.density ? s.density[i] : 1) * (s.binEdges ? s.binEdges[i][1] - s.binEdges[i][0] : s.binWidth); return m; };
  const before = total(), hBefore = snap().heights, capBefore = snap().capProfile;
  let peak = 0, over = 0;
  for (let i = 0; i < hBefore.length; i++) { peak = Math.max(peak, hBefore[i]); if (hBefore[i] > capBefore[i] + 1e-6) over++; }
  assert.ok(over > 0, "前提：有立在容量之上的列（最高 " + peak.toFixed(1) + "px、容量 " + Math.max(...capBefore).toFixed(1) + "）");
  for (let i = 0; i < 80; i++) pile.relax();
  const after = total(), hAfter = snap().heights;
  assert.ok(Math.abs(after - before) <= before * 1e-12, "relax 前后 Σh·ρ·w 不变：" + before.toFixed(6) + " → " + after.toFixed(6));
  assert.ok(hAfter.some((h, i) => Math.abs(h - hBefore[i]) > 0.01), "前提：确实流了雪（高度场有变化）");
});

test("雪檐块体落地：place 只收能收的，拒收不入 capLoss——余量报 lost 一次、场景账本记 retired 一次（不双计）", () => {
  const api = load(["raxSnowCorniceCreate"]);
  function fakePile(accept) {
    const bins = [], heights = [], binW = [];
    for (let i = 0; i < 40; i++) { bins.push({ left: i * 3, right: i * 3 + 3 }); heights.push(i < 20 ? 30 : 2); binW.push(3); }   /* 第 20 列起是一道 28px 的陡肩 */
    const view = { id: "L", role: "ground", count: 40, bins, binW, heights, density: null, base: heights.map(() => 100), x0: 0, x1: 120, raised: null };
    return { view: () => view, given: 0, placed: 0, placeCalls: 0, giveCalls: 0,
      takeColumns: () => 40, giveMass(x, m) { this.giveCalls++; this.given += m; return m; },
      place(x, m) { this.placeCalls++; const got = m * accept; this.placed += got; return got; } };
  }
  const pile = fakePile(0.5);
  const co = api.raxSnowCorniceCreate({ rng: lcg(7) });
  const events = [];
  const ctx = { wind: { x: 120 }, piles: [pile], regions: [{ x0: 0, x1: 120 }], tier: 3,
    depositBelow: () => 0, impact: () => {}, avalanche: () => {}, spawnPowder: () => {} };
  let lost = 0, landed = 0, broke = 0, breaks = 0;
  for (let i = 0; i < 900; i++) {
    if (i % 30 === 0) co.notify("mouse-fast", 0, 60, 1);   /* 快扫不停：损伤累积到断裂 */
    const evs = co.step(1 / 60, ctx);
    for (const e of evs) { if (e.type === "lost") lost += e.mass; if (e.type === "land") landed += e.mass; if (e.type === "break") { breaks++; broke += e.mass; } }
  }
  assert.ok(breaks > 0, "前提：雪檐断过（" + breaks + " 次）");
  assert.ok(pile.placeCalls > 0, "块体经 place 落地");
  assert.equal(pile.giveCalls, 0, "不再走 giveMass（它会把拒收记进 capLoss）");
  assert.ok(Math.abs(landed - pile.placed) <= 1e-9, "落地事件的质量＝place 收下的：" + landed.toFixed(2));
  assert.ok(Math.abs(lost - pile.placed) <= 1e-9, "接不住的余量＝被拒收的一半，只报一次：" + lost.toFixed(2));
  assert.ok(Math.abs(landed + lost - broke) <= 1e-9 * Math.max(1, broke), "断下来的质量＝落回雪面的＋报 lost 的，一段质量只记一次：" + broke.toFixed(2));
});

test("厚雪车道上铲车重载：满列旁漏出的雪被拒收时只记一次（旧写法先记 capLoss 再记 retired，一趟双计 4–17 个单位）", () => {
  const sim = world({ plow: { autoClear: true, intervalMin: 1, speed: 1.4, style: "classic" } });
  if (typeof sim.preRoll === "function") sim.preRoll(90);   /* 车道先积 90 秒雪：满列挨着铲刃 */
  closed(sim, "预滚后");
  assert.equal(sim.requestPlow("manual", 0), true, "出车");
  let heavy = false, spills = 0;
  run(sim, 45, () => {
    const s = sim.drawSnapshot(0);
    if (s.plow && (s.plow.vm === "heavy" || (s.plow.vm === "unloading" && s.plow.unloadTotal > 5000))) heavy = true;
    if (heavy && s.plow && s.plow.vm === "unloading" && s.plow.vmT > 0.5) { spills++; return spills >= 2 ? false : undefined; }
  });
  assert.ok(heavy, "前提：进入过重载／大斗载卸雪");
  const l = closed(sim, "重载铲雪后");
  assert.ok(l.retireLoss >= 0, "漏出被拒收的部分在 retired 里（非负）：" + l.retireLoss.toFixed(2));
});

test("脚印深度有上限：深雪里伙伴的一步最多陷 2.5px×体型（旧写法按列高比例压实，60px 雪里一步陷十几像素、踩出一排尖刺）", () => {
  const api = load(["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 44, 60, true);
  const view = pile.view(), targets = new Float64Array(view.count).fill(60);
  assert.ok(pile.shapeDune(targets, true) > 0, "播下一面 60px 的深雪");
  const before = pile.snapshot(), idx = 30, x = (view.bins[idx].left + view.bins[idx].right) / 2;
  const mass0 = before.heights[idx] * before.density[idx];
  assert.ok(pile.stamp(x, 8, 0.25, 2.5), "盖章");
  const after = pile.snapshot(), drop = before.heights[idx] - after.heights[idx];
  assert.ok(drop > 0.2 && drop <= 2.5 + 1e-9, "单步下陷 " + drop.toFixed(2) + "px ≤ 2.5px");
  assert.ok(Math.abs(after.heights[idx] * after.density[idx] - mass0) <= 1e-9 * Math.max(1, mass0), "列质量不变（压实只换密度）");
  assert.ok(after.density[idx] > before.density[idx], "密度上升");
  /* 不传上限时沿用比例压实（深雪里明显更深）——显式 API（测试／落地冲击）的旧语义不变 */
  const pile2 = api.zuSnowCreatePile({ id: "G2", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 44, 60, true);
  pile2.shapeDune(targets, true);
  const b2 = pile2.snapshot(); pile2.stamp(x, 8, 0.25);
  assert.ok(b2.heights[idx] - pile2.snapshot().heights[idx] > 2.5, "比例压实更深：" + (b2.heights[idx] - pile2.snapshot().heights[idx]).toFixed(1));
});
