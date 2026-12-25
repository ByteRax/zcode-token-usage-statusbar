"use strict";
/* SnowFX 5.2 R2 · 第三十节：铲雪车真实卸雪的动力学助手（30-plow-dynamics）＋车辙在两条绘制后端的画法。
 * 覆盖：排空曲线（Σ＝总量、前重后轻、末步补齐）、每趟落点形态（同 tripId 可复现／跨 tripId 不同、
 * 三段覆盖、无丘一条带）、重载侧漏 ≤6%、负载下蹲二阶欠阻尼（过冲 ≤12%、0.6s 内稳定）、
 * 车辙（开始／延长／收口／覆盖加速衰减／扰动核衰减／120s 慢衰减不清零／≤12 段与同面合并／list 复用／确定性）、
 * 绘制（空列表 false＋自 clear；记录型桩收到路径命令；GPU 与 Canvas2D 顶点逐条一致）。
 * 装载照 tests/theme-snowfx-52-plow-wave.test.cjs：fragmentSource＋new Function；miniPixi 桩本地精简版。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const DYN = ["30-plow-dynamics"];
const DYN_DRAW = ["30-plow-dynamics", "39-snow-display"];
function load(names, exported, extra) {
  const globals = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {});
  const keys = Object.keys(globals);
  return new Function(...keys, '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") +
    "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const mkDyn = (exported, seed) => { const d = load(DYN, exported || ["raxSnowPlowDynamicsCreate"]); return { d, pd: d.raxSnowPlowDynamicsCreate({ rng: lcg(seed === undefined ? 11 : seed) }) }; };
/* 迷你 Pixi Graphics：记录路径指令与填充（参考 theme-snowfx-52-plow-wave.test.cjs 的 miniPixi）。 */
function miniGraphics() {
  const g = { ops: [], fills: [], cleared: false };
  g.clear = () => { g.ops = []; g.cleared = true; return g; };
  g.moveTo = (x, y) => { g.ops.push(["m", x, y]); return g; };
  g.lineTo = (x, y) => { g.ops.push(["l", x, y]); return g; };
  g.quadraticCurveTo = (cx, cy, x, y) => { g.ops.push(["q", cx, cy, x, y]); return g; };
  g.closePath = () => { g.ops.push(["z"]); return g; };
  g.fill = (o) => { g.fills.push({ ops: g.ops.slice(), o }); g.ops = []; return g; };
  return g;
}
/* Canvas2D 记录器：path 指令逐条捕获（beginPath 重置），fill 快照路径＋alpha＋样式。 */
function recorder() {
  const fills = [];
  let path = [], alpha = 1, style = null;
  const ctx = { set globalAlpha(v) { alpha = v; }, get globalAlpha() { return alpha; }, set fillStyle(v) { style = v; }, get fillStyle() { return style; },
    beginPath() { path = []; }, moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { path.push(["q", cx, cy, x, y]); }, closePath() { path.push(["z"]); },
    fill() { fills.push({ path: path.slice(), alpha, style }); } };
  return { ctx, fills };
}
/* 造一条已收口的车辙并挂上 topAt／baseY（画面的雪面采样）。 */
function rutWithSurface(pd, x0, x1) {
  pd.rutBegin(0, x0, 1);
  for (let x = x0 + 12; x <= x1; x += 12) pd.rutExtend(0, x);
  pd.rutEnd(0, x1);
  const rut = pd.rutList()[0];
  rut.topAt = (x) => 300 - (x - x0) * 0.05;
  rut.baseY = 320;
  return rut;
}

/* ── 卸雪 ── */
test("卸雪排空：Σ＝斗载总量（末步补齐不留残余）、前 30% 时间卸出 > 40%、卸空后再问不出料", () => {
  const { pd } = mkDyn(undefined, 11);
  const total = 900;
  pd.dumpBegin(1, total, 1, true);
  const N = 37;   /* PLOW_UNLOAD_T 0.62s ≈ 37 个物理步 */
  let sum = 0, early = 0, prev = Infinity;
  for (let i = 1; i <= N; i++) {
    const t01 = i >= N ? 1 : i / N;
    const m = pd.dumpPortion(t01, 1 / 60);
    assert.ok(m >= 0 && m <= total + 1e-9, "portion 在 [0, total]：" + m);
    assert.ok(m <= prev + 1e-9, "前重后轻：单步卸出量不增（" + i + " 步 " + m.toFixed(2) + " ≤ " + prev.toFixed(2) + "）");
    prev = m;
    sum += m;
    if (i / N <= 0.3 + 1e-9) early += m;
  }
  assert.ok(Math.abs(sum - total) < 1e-9, "排空总和＝斗载：" + sum.toFixed(6));
  assert.ok(early > total * 0.4, "前 30% 时间卸出 " + (early / total).toFixed(3) + " > 0.4");
  assert.equal(pd.dumpPortion(1, 1 / 60), 0, "排空后再问不出料");
});

test("落点形态：同 tripId 同种子可复现、跨 tripId 序列不同；带丘时偏移扫过坡脚／坡中／上坡三段", () => {
  const d = load(DYN, ["raxSnowPlowDynamicsCreate"]);
  const mk = () => d.raxSnowPlowDynamicsCreate({ rng: lcg(77) });
  const seq = (pd, trip) => {
    pd.dumpBegin(trip, 500, 1, true);
    const xs = [];
    for (let i = 0; i <= 20; i++) { const t = pd.dumpTarget(i / 20); xs.push([+t.offset.toFixed(3), +t.spread.toFixed(3)]); }
    return xs;
  };
  const sa1 = seq(mk(), 101), sa2 = seq(mk(), 101), sb = seq(mk(), 202);
  assert.deepEqual(sa1, sa2, "同 tripId（同种子）target 序列逐项一致");
  assert.notDeepEqual(sa1, sb, "不同 tripId 的形态不同");
  const offs = sa1.map((p) => p[0]);
  const foot = offs.filter((v) => v < 20), mid = offs.filter((v) => v >= 20 && v < 38), up = offs.filter((v) => v >= 38);
  assert.ok(foot.length > 0 && mid.length > 0 && up.length > 0,
    "坡脚／坡中／上坡三段都有落点：" + foot.length + "/" + mid.length + "/" + up.length);
  assert.ok(Math.min(...offs) >= 2 && Math.max(...offs) <= 62, "偏移在丘内缘往丘里约 6–58px＋抖动：" + Math.min(...offs).toFixed(1) + ".." + Math.max(...offs).toFixed(1));
  assert.ok(sa1.every((p) => p[1] >= 2 && p[1] <= 12), "散布在合理范围（2–12px）：" + sa1.map((p) => p[1]).join(","));
});

test("无丘落点：沿终点外一条带（≈8–68px＋抖动），散布存在", () => {
  const d = load(DYN, ["raxSnowPlowDynamicsCreate"]);
  const pd = d.raxSnowPlowDynamicsCreate({ rng: lcg(5) });
  pd.dumpBegin(7, 300, 1, false);
  const offs = [];
  for (let i = 0; i <= 20; i++) offs.push(pd.dumpTarget(i / 20).offset);
  assert.ok(Math.min(...offs) >= 4 && Math.max(...offs) <= 74,
    "无丘偏移落在终点外一条带：" + Math.min(...offs).toFixed(1) + ".." + Math.max(...offs).toFixed(1));
});

test("落块数：0–3、前半段多于后半段、同趟可复现", () => {
  const d = load(DYN, ["raxSnowPlowDynamicsCreate"]);
  const run = (trip) => {
    const pd = d.raxSnowPlowDynamicsCreate({ rng: lcg(21) });
    pd.dumpBegin(trip, 600, 1, true);
    let first = 0, second = 0;
    const seq = [];
    for (let i = 1; i <= 30; i++) {
      const n = pd.dumpChunks(i / 30);
      assert.ok(Number.isInteger(n) && n >= 0 && n <= 3, "0–3：" + n);
      seq.push(n);
      if (i <= 15) first += n; else second += n;
    }
    return { first, second, seq };
  };
  const a = run(31), b = run(31);
  assert.deepEqual(a.seq, b.seq, "同 tripId 落块序列一致");
  assert.ok(a.first > a.second, "前半段落块多于后半段：" + a.first + "/" + a.second);
});

test("重载侧漏：load≤0.75 不漏；load>0.75 漏量 >0 且 ≤ 本步切雪量 6%", () => {
  const { pd } = mkDyn(undefined, 3);
  assert.equal(pd.spill(0.5, 100), 0, "轻载不漏");
  assert.equal(pd.spill(0.75, 100), 0, "阈值 0.75 本身不漏（严格大于）");
  assert.equal(pd.spill(0.9, 0), 0, "本步没切雪就不漏");
  for (let i = 0; i < 20; i++) {
    const m = pd.spill(0.9, 100);
    assert.ok(m > 0 && m <= 6.0000001, "重载漏量 0 < " + m.toFixed(3) + " ≤ 6");
  }
});

test("负载下蹲：0→1 阶跃下沉（0.15s 内过半）、过冲 ≤12%（≤1.12）；1→0 释放 0.6s 内稳定归零且不弹穿", () => {
  const { pd } = mkDyn(undefined, 3);
  const s = {};
  let y = 0, peak = 0, at15 = 0, t = 0;
  for (; t < 0.5 - 1e-9; t += 1 / 60) {
    y = pd.squatStep(s, 1, 1 / 60);
    peak = Math.max(peak, y);
    if (t >= 0.15 - 1e-9 && !at15) at15 = y;
  }
  assert.ok(at15 > 0.5, "0.15s 内下沉过半：" + at15.toFixed(3));
  assert.ok(peak > 0.99, "阶跃下沉到位：" + peak.toFixed(3));
  assert.ok(peak <= 1.12 + 1e-9, "过冲 ≤12%：" + peak.toFixed(3));
  let last = 1, minAfter = 1, tailMax = 0, steps = 0;
  for (t = 0; t < 0.6; t += 1 / 60) {
    y = pd.squatStep(s, 0, 1 / 60);
    last = y;
    minAfter = Math.min(minAfter, y);
    steps++;
    if (t >= 0.4) tailMax = Math.max(tailMax, y);   /* 只看末 0.2s：起始瞬态不算「残余」 */
  }
  assert.ok(last < 0.02, "释放 0.6s 内稳定到 0（末值 " + last.toFixed(4) + "）");
  assert.ok(tailMax < 0.02, "末 0.2s 无回弹起伏（max " + tailMax.toFixed(4) + "，" + steps + " 步）");
  assert.ok(minAfter >= 0 && minAfter < 0.5, "回弹克制：不弹穿下限（min " + minAfter.toFixed(3) + "）");
  assert.equal(pd.squatStep(s, 1, 0), pd.squatStep(s, 1, 0), "dt=0 不推进也不 NaN");
});

/* ── 车辙 ── */
test("车辙生命周期：开始／延长／收口成一段；两端雪堤与沿 x 起伏齐备；rutList 复用同一数组", () => {
  const { pd } = mkDyn(undefined, 9);
  pd.rutBegin(0, 100, 1);
  for (let x = 110; x <= 200; x += 10) pd.rutExtend(0, x);
  pd.rutEnd(0, 205);
  const list = pd.rutList();
  assert.equal(list.length, 1, "一段车辙");
  assert.equal(list[0].region, 0);
  assert.ok(Math.abs(list[0].x0 - 100) < 1e-9 && Math.abs(list[0].x1 - 205) < 1e-9,
    "起止＝刃口轨迹：" + list[0].x0 + ".." + list[0].x1);
  assert.ok(list[0].strength > 0.9 && list[0].strength <= 1, "初始强度接近 1：" + list[0].strength);
  assert.ok(list[0].berms.length >= 2, "两端雪堤：" + list[0].berms.length);
  for (const b of list[0].berms) assert.ok(Number.isFinite(b.x) && b.h > 0, "雪堤有位置与高度");
  assert.ok(list[0].uneven.length >= 2, "边缘起伏点已记录：" + list[0].uneven.length);
  assert.ok(list[0].age >= 0, "age 存在");
  assert.equal(pd.rutList(), list, "rutList 返回复用数组");
});

test("车辙衰减：无新雪 120s 不清零；rutCover 加速衰减；rutDisturb 近处强、段外远处几乎不动", () => {
  const mk = () => mkDyn(undefined, 13).pd;
  const pa = mk();
  pa.rutBegin(0, 0, 1); pa.rutEnd(0, 60);
  for (let i = 0; i < 120 * 60; i++) pa.rutStep(1 / 60);
  const sa = pa.rutList()[0].strength;
  assert.ok(sa > 0, "120s 慢衰减不清零：" + sa.toFixed(3));
  assert.ok(sa < 0.9, "慢衰减确实在衰减：" + sa.toFixed(3));
  /* 覆盖加速 */
  const pb = mk(), pc = mk();
  pb.rutBegin(1, 0, 1); pb.rutEnd(1, 60);
  pc.rutBegin(1, 0, 1); pc.rutEnd(1, 60);
  pb.rutCover(1, 30, 40, 24);
  for (let i = 0; i < 600; i++) { pb.rutStep(1 / 60); pc.rutStep(1 / 60); }
  assert.ok(pb.rutList()[0].strength < pc.rutList()[0].strength,
    "被新雪盖过的车辙衰减更快：" + pb.rutList()[0].strength.toFixed(3) + " < " + pc.rutList()[0].strength.toFixed(3));
  /* 扰动核 */
  const p = mk();
  p.rutBegin(2, 0, 1);
  for (let x = 10; x <= 200; x += 10) p.rutExtend(2, x);
  p.rutEnd(2, 200);
  const s0 = p.rutList()[0].strength;
  p.rutDisturb(2, 100, 12);
  const sNear = p.rutList()[0].strength;
  p.rutDisturb(2, 400, 12);
  const sFar = p.rutList()[0].strength;
  assert.ok(sNear < s0, "段内扰动削弱：" + s0.toFixed(3) + " → " + sNear.toFixed(3));
  assert.ok(Math.abs(sFar - sNear) < 1e-9, "段外远处（dx=300 > 半径核）几乎不影响");
});

test("车辙有界与合并：同面相邻段并成一段；段数上限 12；rutReset 清空", () => {
  const { pd } = mkDyn(undefined, 9);
  pd.rutBegin(0, 100, 1); pd.rutEnd(0, 140);
  pd.rutBegin(0, 155, 1); pd.rutEnd(0, 190);   /* 间隔 15px < 合并阈值 → 并回一段 */
  const merged = pd.rutList();
  assert.equal(merged.length, 1, "相邻两段并成一段");
  assert.ok(Math.abs(merged[0].x0 - 100) < 1e-9 && Math.abs(merged[0].x1 - 190) < 1e-9, "合并后跨度连续");
  const q = mkDyn(undefined, 9).pd;
  for (let k = 0; k < 30; k++) { const r = k % 2; q.rutBegin(r, k * 300, 1); q.rutEnd(r, k * 300 + 80); }
  assert.ok(q.rutList().length <= 12, "有界 ≤12：" + q.rutList().length);
  q.rutReset();
  assert.equal(q.rutList().length, 0, "rutReset 清空");
});

test("车辙确定性：同种子两实例、同一操作序列 → rutList 数值逐项一致", () => {
  const d = load(DYN, ["raxSnowPlowDynamicsCreate"]);
  const run = () => {
    const pd = d.raxSnowPlowDynamicsCreate({ rng: lcg(4242) });
    pd.rutBegin(0, 40, 1);
    for (let x = 52; x <= 180; x += 12) pd.rutExtend(0, x);
    pd.rutEnd(0, 186);
    pd.rutDisturb(0, 90, 14);
    pd.rutCover(0, 100, 30, 20);
    for (let i = 0; i < 240; i++) pd.rutStep(1 / 60);
    return pd.rutList().map((r) => ({ region: r.region, x0: r.x0, x1: r.x1, strength: r.strength, age: +r.age.toFixed(9),
      berms: r.berms.map((b) => [+b.x.toFixed(6), +b.h.toFixed(6)]), uneven: r.uneven.map((u) => [+u.x.toFixed(6), +u.a.toFixed(6)]) }));
  };
  assert.deepEqual(run(), run(), "确定性：序列完全一致");
});

/* ── 车辙绘制（两后端） ── */
test("车辙绘制：空列表／undefined 先 clear 再返回 false；有列表时 GPU 桩与 makeCtxStub 收到路径命令；缺 topAt 不画", () => {
  const d = load(DYN_DRAW, ["raxSnowPlowDynamicsCreate", "raxSnowRutsDraw", "raxSnowRutsDrawCanvas"]);
  const pd = d.raxSnowPlowDynamicsCreate({ rng: lcg(9) });
  const rut = rutWithSurface(pd, 100, 260);
  const opts = { appearance: "dark", light: false, dpr: 1, clock: 0 };
  const g0 = miniGraphics();
  assert.equal(d.raxSnowRutsDraw(g0, [], opts), false, "空列表返回 false");
  assert.equal(g0.cleared, true, "空列表也先 clear");
  assert.equal(d.raxSnowRutsDraw(g0, undefined, opts), false, "undefined 返回 false");
  const g1 = miniGraphics();
  g1.cleared = false;
  assert.equal(d.raxSnowRutsDraw(g1, [rut], opts), true, "有列表画了东西");
  assert.equal(g1.cleared, true, "画之前自己 clear");
  assert.ok(g1.fills.length >= 1, "至少一次填充（压实带）：" + g1.fills.length);
  assert.ok(g1.fills[0].ops.some((o) => o[0] === "m"), "收到 moveTo");
  assert.ok(g1.fills[0].ops.some((o) => o[0] === "q"), "收到 quadraticCurveTo");
  assert.ok(g1.fills[0].o.alpha > 0 && g1.fills[0].o.alpha <= 0.3, "压实带 alpha 克制（≤0.3）：" + g1.fills[0].o.alpha);
  const ctx = pack.makeCtxStub();
  assert.equal(d.raxSnowRutsDrawCanvas(ctx, [rut], { light: false }), true, "Canvas2D 也画了");
  assert.ok(ctx.calls.paints.length >= 1, "makeCtxStub 收到填充");
  const bare = { region: 0, x0: 0, x1: 50, strength: 1, berms: [], uneven: [] };
  assert.equal(d.raxSnowRutsDraw(miniGraphics(), [bare], opts), false, "拿不到 topAt/baseY 的段不画");
  assert.equal(d.raxSnowRutsDrawCanvas(pack.makeCtxStub(), [bare], { light: true }), false, "Canvas2D 同口径");
});

test("两后端路径顶点一致：GPU Graphics 与 Canvas2D 记录器收到同一串路径指令与同一组透明度", () => {
  const d = load(DYN_DRAW, ["raxSnowPlowDynamicsCreate", "raxSnowRutsDraw", "raxSnowRutsDrawCanvas"]);
  const pd = d.raxSnowPlowDynamicsCreate({ rng: lcg(9) });
  const rut = rutWithSurface(pd, 100, 260);
  const g = miniGraphics();
  d.raxSnowRutsDraw(g, [rut], { appearance: "light", light: true, dpr: 2, clock: 5 });
  const rec = recorder();
  d.raxSnowRutsDrawCanvas(rec.ctx, [rut], { light: true });
  assert.ok(g.fills.length >= 1 && rec.fills.length >= 1, "两后端都有填充");
  assert.deepEqual(g.fills.map((f) => f.ops), rec.fills.map((f) => f.path), "路径指令逐条一致（共享同一个 trace）");
  assert.deepEqual(g.fills.map((f) => f.o.alpha), rec.fills.map((f) => f.alpha), "透明度同一组数值");
  const gDark = miniGraphics(), gLight = miniGraphics();
  d.raxSnowRutsDraw(gDark, [rut], { light: false });
  d.raxSnowRutsDraw(gLight, [rut], { light: true });
  assert.notEqual(gDark.fills[0].o.color, gLight.fills[0].o.color, "深浅主题配色不同");
  assert.ok(gDark.fills.every((f) => f.o.alpha <= 0.4), "深色主题不过曝（压实带 0.26／雪堤 0.36 封顶）");
});
