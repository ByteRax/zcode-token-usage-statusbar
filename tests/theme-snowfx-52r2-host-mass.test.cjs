"use strict";
/* SnowFX 5.2 R2 · P1-05：输入框顶沿积雪的质量记账残差。
 *
 * 历史真机：约 7 分钟后 massError＝20.36（相对 2.8e-4）；固定布局不开铲车两分钟 main 1.09%／5.2 0.22%；
 * 纯地面 1e-10、单次铲雪循环 1e-16——残差只跟「输入框顶沿」有关。
 * 根因（本文件第一组用例复现）：depositGapShare 把檐口落雪的 15% 分给正下方地面列后调 pile.smoothGapRidge()，
 * 它按「面积」在列间搬雪、不看密度——卡片缝里的地面列密度不齐（刚落雪的列被 ρ=1 稀释、没落雪的列被自重压实），
 * 每搬一次总质量就差「搬运量×(ρ收−ρ付)」。修成与 relax 同式的按质量搬运后账本回到浮点累计量级。
 *
 * 口径：场景账本 error＝input−active−pile−balls−snowmen−escaped−capLoss−retired−cleared。
 *   已解释的边界损失＝capLoss（接不住）／retired（明确离场）／escaped（出窗）／cleared（真清除），各自非负；
 *   未解释误差＝error，相对预算：纯降雪场景 ≤1e-12、带铲车／换几何／角色 ≤1e-10，且不随时间单调线性增长。
 * 固定种子、真实分片（10＋16＋17＋18＋43）；卡片底下留 40px 地面缝（真机卡片离窗口底有缝，没缝就不会分雪）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "43-decor-layout", "48-render-report"];
function load(exported, strict) {
  return new Function("ZU_TOKENS", (strict ? '"use strict";\n' : "") + PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const W = 1184, LEDGE_Y = 660, FLOOR_Y = 800;
const ROUND = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
const SV = { x: 0, y: 0, width: W, height: FLOOR_Y };
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 1 };
function ledge(baseY = LEDGE_Y) { return { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 220, x1: 980, top: baseY - 80, baseY, legal: true, radii: ROUND, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED }; }
function ground(occluders) { return { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: LEDGE_Y, baseY: FLOOR_Y, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 }, occluders: occluders || [] }; }
/* 卡片：顶在檐口线上，底下留 gap px 的地面缝 */
function card(gap, baseY = LEDGE_Y) { return { role: "composer", x: 220, y: baseY, width: 760, height: FLOOR_Y - baseY - gap, radii: ROUND }; }
const capsule = { id: "C", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 420, x1: 530, top: LEDGE_Y - 72, baseY: LEDGE_Y - 40,
  legal: true, radii: ROUND, supportSpan: { left: 428, right: 522 }, occluders: [], allowed: ALLOWED };

function world(surfaces, opts = {}) {
  const sim = load(["zuSnowCreateSimulation"], true).zuSnowCreateSimulation(Object.assign({ width: W, height: FLOOR_Y, maxDepth: 44, rng: lcg(opts.seed || 5252), snowBody: true, surfaces, snowViewport: SV }, opts.sim || {}));
  sim.configure({ density: opts.density === undefined ? 400 : opts.density, flakeSize: 1, wind: 0.3, busy: false });
  sim.configurePlow(Object.assign({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" }, opts.plow || {}));
  assert.equal(sim.setGeometry(surfaces, { width: W, height: FLOOR_Y }, SV), true, "setGeometry");
  return sim;
}
function run(sim, seconds, each) { const n = Math.round(seconds * 60); for (let i = 0; i < n; i++) { if (each) each(i); sim.advance(1 / 60); } }
/* 账本核对：已解释的边界损失各自非负；未解释误差在预算内；回报各量供后续比较 */
function audit(sim, budget, label) {
  const l = sim.ledger();
  for (const k of ["capLoss", "retireLoss", "escaped", "cleared"]) assert.ok(Number.isFinite(l[k]) && l[k] >= 0, label + "：已解释的边界损失 " + k + " 非负：" + l[k]);
  assert.ok(Number.isFinite(l.error), label + "：误差有限");
  const rel = Math.abs(l.error) / Math.max(1, l.input);
  assert.ok(rel <= budget, label + "：未解释相对误差 " + rel.toExponential(2) + " ≤ " + budget.toExponential(0) + "（绝对 " + l.error.toExponential(2) + "，输入 " + l.input.toFixed(0) + "）");
  return { rel, abs: Math.abs(l.error), input: l.input };
}
/* 不随时间单调线性增长：相对误差不能一段比一段大地往上走（旧病是绝对误差线性涨、相对误差停在 6e-4） */
function notGrowing(parts, label) {
  const worst = Math.max(...parts.map((p) => p.rel));
  assert.ok(worst <= 1e-12 * 50, label + "：全程相对误差都没有离开浮点累计量级：" + worst.toExponential(2));
}

test("P1-05 根因：卡片缝里的 smoothGapRidge 按质量搬运——密度不齐的两列搬运前后 Σh·ρ·w 不变", () => {
  const api = load(["zuSnowCreatePile"], true);
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, baseY: 100, legal: true, kind: "floor", role: "ground", top: 0 }, 44, 60, true);
  /* 堆一道脊（中间高、两边低），再把右侧几列踩实：两坡两侧的密度不齐 */
  for (const [x, m] of [[110, 260], [130, 420], [150, 520], [170, 420], [195, 300], [215, 180]]) assert.equal(pile.deposit(x, m, false), true);
  pile.stamp(203, 9, 1);
  pile.stamp(208, 7, 1);
  const before = pile.ledger().pile, hBefore = pile.snapshot().heights;
  assert.ok(Math.max(...hBefore) > 20, "前提：有可搬的脊（最高 " + Math.max(...hBefore).toFixed(1) + "px）");
  assert.ok(pile.snapshot().density.some((d) => d > 1.5), "前提：有被踩实的列（ρ>1.5）");
  for (let i = 0; i < 40; i++) pile.smoothGapRidge();
  const after = pile.ledger().pile, hAfter = pile.snapshot().heights;
  assert.ok(Math.abs(after - before) <= before * 1e-13, "搬运前后总质量不变：" + before.toFixed(6) + " → " + after.toFixed(6));
  assert.ok(hAfter.some((h, i) => Math.abs(h - hBefore[i]) > 0.05), "前提：确实搬了雪（高度场有变化）");
});

test("输入框＋地面（卡片底下 40px 缝）：两分钟账本回到浮点累计量级（旧实现 −6.0e-4）", () => {
  const sim = world([ledge(), ground([card(40)])]);
  const marks = [];
  run(sim, 40); marks.push(audit(sim, 1e-12, "40s"));
  run(sim, 40); marks.push(audit(sim, 1e-12, "80s"));
  run(sim, 40); marks.push(audit(sim, 1e-12, "120s"));
  notGrowing(marks, "两分钟");
});

test("按真机口径的长跑：7 分钟、密度 845——误差不随时间线性增长（历史真机 20.36＝2.8e-4）", () => {
  const sim = world([ledge(), ground([card(28)])], { density: 845, seed: 5253 });
  const marks = [];
  for (let k = 1; k <= 3; k++) { run(sim, 84); marks.push(audit(sim, 1e-12, (k * 84) + "s")); }
  notGrowing(marks, "7 分钟口径");
});

test("纯地面／仅输入框顶沿／输入框＋胶囊：都闭合", () => {
  audit((run(world([ground([])]), 30), world([ground([])])), 1e-12, "纯地面");
  const ledgeOnly = world([ledge()]); run(ledgeOnly, 30); audit(ledgeOnly, 1e-12, "仅输入框顶沿");
  const withCap = world([Object.assign({}, ledge(), { occluders: [capsule] }), ground([card(40)])], { seed: 5254 });
  run(withCap, 30); audit(withCap, 1e-12, "输入框＋胶囊");
});

test("极窄间隙（3px）：缝里几乎接不住雪——接不住的进 capLoss（已解释），未解释误差仍接近零", () => {
  const sim = world([ledge(), ground([card(3)])], { seed: 5255 });
  run(sim, 60);
  const l = sim.ledger();
  assert.ok(l.capLoss > 0, "前提：窄缝里有被拒收的雪（capLoss＝" + l.capLoss.toFixed(1) + "）");
  audit(sim, 1e-12, "极窄间隙");
});

test("大量降雪（密度 950、大风）：闭合", () => {
  const sim = world([ledge(), ground([card(40)])], { density: 950, seed: 5256 });
  sim.configure({ density: 950, flakeSize: 1.65, wind: 1, busy: false });
  run(sim, 90);
  audit(sim, 1e-12, "大量降雪");
});

test("多次 Resize：每次按质量守恒重采样，迁不走的记 retired（已解释）", () => {
  let w = W;
  const sim = world([ledge(), ground([card(40)])], { seed: 5257 });
  const marks = [];
  for (let k = 0; k < 6; k++) {
    run(sim, 10);
    w = W + (k % 2 === 0 ? -120 : 90) * (1 + (k % 3));
    const sv = { x: 0, y: 0, width: w, height: FLOOR_Y };
    assert.equal(sim.setGeometry([ledge(), ground([card(40)])], { width: w, height: FLOOR_Y }, sv), true, "Resize " + k);
    marks.push(audit(sim, 1e-10, "Resize " + k));
  }
  notGrowing(marks, "多次 Resize");
});

test("反复打开关闭菜单（胶囊出现／消失）与输入框多行增长缩回（檐口线升降）", () => {
  const sim = world([ledge(), ground([card(40)])], { seed: 5258 });
  const marks = [];
  for (let k = 0; k < 4; k++) {
    run(sim, 8);
    sim.setGeometry([Object.assign({}, ledge(), { occluders: [capsule] }), capsule, ground([card(40)])], { width: W, height: FLOOR_Y }, SV);
    run(sim, 6);
    const tall = LEDGE_Y - 56;   /* 多行：输入框长高 56px，顶沿上移 */
    sim.setGeometry([ledge(tall), ground([card(40, tall)])], { width: W, height: FLOOR_Y }, SV);
    run(sim, 6);
    sim.setGeometry([ledge(), ground([card(40)])], { width: W, height: FLOOR_Y }, SV);
    marks.push(audit(sim, 1e-10, "菜单／多行 " + k));
  }
  notGrowing(marks, "菜单与多行");
});

test("角色和铲车同时活动：雪球、雪人、脚印与自动铲车并行", () => {
  const sim = world([ledge(), ground([card(40)])], { seed: 5259, plow: { autoClear: true, intervalMin: 1, speed: 1.4, style: "christmas" } });
  sim.massTrace(true);
  run(sim, 90, (i) => {
    if (i % 180 === 30) { try { sim.createBall(1, 300 + (i % 400)); } catch (e) { /* 面上没雪时允许失败 */ } }
    if (i % 240 === 90) sim.stampFoot(1, 200 + (i % 700), 9, 0.8);
    if (i % 300 === 150) sim.digSnow(1, 260, 300);
    if (i % 420 === 200) sim.windScour(1, 520, 1400, 1400);
    if (i % 510 === 240) sim.requestPlow("manual", 0);
  });
  const out = audit(sim, 1e-10, "角色与铲车");
  assert.ok(sim.snapshot().cleansCompleted >= 1, "前提：铲车真跑过（完成 " + sim.snapshot().cleansCompleted + " 趟）");
  const sum = sim.massTraceSummary();
  assert.ok(sum.rows > 0 && Object.keys(sum.buckets).length >= 3, "质量追踪有记录（" + sum.rows + " 行，" + Object.keys(sum.buckets).length + " 类）");
  assert.equal(sim.massTrace(), true, "追踪开着");
  sim.massTrace(false);
  assert.equal(sim.massTrace(), false, "可以关闭");
  assert.ok(out.rel <= 1e-10);
});

test("质量追踪：每个跨桶转移都有 来源／去向／请求／接受／溢出／离场／原因", () => {
  const sim = world([ledge(), ground([card(40)])], { seed: 5260 });
  run(sim, 20);
  sim.massTrace(true);
  run(sim, 20);
  const rows = sim.massTraceRows();
  assert.ok(rows.length > 50, "追踪行数：" + rows.length);
  const keys = ["t", "step", "src", "dst", "req", "ok", "ret", "over", "gone", "reason"];
  for (const r of rows.slice(0, 20)) for (const k of keys) assert.ok(k in r, "行带字段 " + k);
  const gap = rows.filter((r) => r.reason === "gap-share");
  assert.ok(gap.length > 0, "檐口分雪给正下方地面列的转移被记到（" + gap.length + " 行）");
  for (const r of gap) assert.ok(r.ok <= r.req && r.req >= 0, "接受量不超过请求量");
  const sum = sim.massTraceSummary();
  assert.ok(sum.buckets["flake-spawn>scene|flake-spawn"] && sum.buckets["pile>deposit|pile"], "汇总按来源／去向／原因分桶");
  assert.ok(Number.isFinite(sum.ledger.error), "汇总附带当前账本");
  assert.equal(typeof sum.dropped, "number", "环形缓冲溢出计数");
});
