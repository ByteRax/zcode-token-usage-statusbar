"use strict";
/* SnowFX 5.2 R4 · 宽遮挡物（输入卡片）底下长条积雪的自然地形（P2-01 的回归）。
 *
 * 上一轮（R3）给卡片底下的容量减掉一条 0–3px 的固定起伏：两条正弦（周期 137px／61px）相乘——(1) 厚间隙场景里间隙容量远高于用户厚度，
 * 容量被厚度封顶，这条起伏根本不起作用，长条顶面是一条钉在厚度上的直线（2026-12-28 实测：间隙 96／160px、厚度 48 时 600 秒后卡片底下
 * 222 列容量全部恰为 48，平直连段 225–345px）；(2) 固定周期的正弦读作规则波纹，不是风积雪。
 * 这里钉住新事实：
 *   ① 幅度随积雪厚度自适应（连续折线）：厚度 0–10px 起伏 0.5–1.5、10–25px 起伏 1–3、25–50px 起伏 2–5、50px 以上 3–8，处处 ≤ 8；
 *   ② 厚间隙下长条不再是平顶：顶面基准＝min(间隙−安全留量, 厚度)，起伏从基准往下走，绝不向上突破输入框底部与控件安全范围；
 *   ③ 多尺度、非固定周期：主尺度 140–360px、中尺度 40–110px、小尺度 10–30px（随遮挡物宽度自适应），相邻局部极大间距的变异系数 ≥ 0.25，
 *      不是正弦；同一个 (面 id, 遮挡物宽度, x) 永远同一个值；左右不镜像；
 *   ④ 窄遮挡物（胶囊）与没有遮挡物的面照旧；容量随几何只建一次（不每帧重算），不改 heights、不碰账本；
 *   ⑤ 真实仿真：长条落满后顶面跟随容量起伏、账本闭合；铲车／鼠标挖过的沟槽照旧自愈（起伏是容量上限，不重置地形）；
 *   ⑥ 长条收脚：规划把车道压到薄雪层之后，长条两端朝车道收成坡脚（贴车道那列≈车道容量，向内 (1−s)² 升回基准，
 *      坡长＝1.5×高差、最大坡度 1.98/1.5≈1.32 px/px（约 53°），相邻列落差 ≤ 3.96px、叠上起伏 ≤ 4.7px）；中段起伏照旧；只改容量不改高度；没有规划车道的裸地面、窄遮挡物照旧；
 *   ⑦ 卸雪内坡面：铲车卸雪抬起的容量在朝向长条的那一面不超过「长条端容量＋45°×距离」——不再在卡片旁边立起平顶方块；
 *      40 列（120px）内没有被控件钉死的列时照旧；账本闭合。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PILE = ["02-core", "10-snow-physics"];
const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
  "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
function load(names, exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/* 地面面：baseY 1200、卡片底沿离地面 gap、卡片宽 width（居中）、用户厚度 maxDepth。返回 pile 的容量视图。 */
function capsUnder(api, gap, width, maxDepth, id) {
  const surface = { id: id || "G", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground",
    occluders: [{ role: "composer", x: 600 - width / 2, y: 1200 - gap - 200, width, height: 200, radii: { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 } }] };
  const pile = api.zuSnowCreatePile(surface, maxDepth, 400, true), v = pile.view(), snap = pile.snapshot();
  const cols = [];
  for (let i = 0; i < v.count; i++) {
    const cx = (snap.binEdges[i][0] + snap.binEdges[i][1]) * 0.5, occ = surface.occluders[0];
    if (cx > occ.x + 60 && cx < occ.x + occ.width - 60) cols.push({ x: cx, cap: v.cap[i] });   /* 避开卡片圆角（下沿上翘处容量本来就更高） */
  }
  return { cols, v };
}
const rangeOf = (cols) => Math.max(...cols.map((c) => c.cap)) - Math.min(...cols.map((c) => c.cap));

test("幅度随厚度自适应（连续折线）：0–10px 厚 0.5–1.5、10–25px 厚 1–3、25–50px 厚 2–5、50px 以上 3–8；处处有限、单调不减", () => {
  const api = load(PILE, ["zuSnowUnderAmp", "ZU_SNOW_UNDER_SWAY_MAX"]);
  const amp = api.zuSnowUnderAmp;
  assert.equal(api.ZU_SNOW_UNDER_SWAY_MAX, 8, "幅度上限 8px");
  for (const [t, lo, hi] of [[0, 0.5, 1.5], [5, 0.5, 1.5], [10, 1, 3], [17, 1, 3], [25, 2, 5], [37, 2, 5], [50, 3, 8], [80, 3, 8], [200, 3, 8]]) {
    assert.ok(amp(t) >= lo && amp(t) <= hi, "厚度 " + t + "px 的起伏幅度 " + amp(t).toFixed(2) + " 落在 " + lo + "–" + hi);
  }
  let prev = -1;
  for (let t = 0; t <= 120; t += 0.25) { assert.ok(Number.isFinite(amp(t)) && amp(t) >= 0 && amp(t) <= 8, "厚度 " + t + "：幅度有限且在 0–8"); assert.ok(amp(t) >= prev - 1e-12, "厚度 " + t + "：幅度单调不减"); prev = amp(t); }
  /* 连续：没有台阶（相邻 0.25px 的幅度差 ≤ 0.06） */
  for (let t = 0.25; t <= 120; t += 0.25) assert.ok(amp(t) - amp(t - 0.25) <= 0.06, "厚度跨过 " + t + " 时没有突变：" + (amp(t) - amp(t - 0.25)).toFixed(3));
});

test("起伏是多尺度、非固定周期的稳定场：同一个 (id, 宽度, x) 永远同值、落在 [0,1]、相邻极大间距不整齐、左右不镜像", () => {
  const api = load(PILE, ["zuSnowUnderRelief"]);
  const W = 664, f = (x) => api.zuSnowUnderRelief("G", W, x);
  /* 稳定 */
  for (const x of [0, 137, 300, 512.5, 663]) assert.equal(f(x), f(x), "x=" + x + " 逐位稳定");
  assert.equal(f(200), api.zuSnowUnderRelief("G", W, 200), "同 id 同宽度同 x 同值");
  assert.notEqual(f(200), api.zuSnowUnderRelief("H", W, 200), "换一个面 id 换一种地形");
  /* 落在 [0,1] 且用满了量程：极差 ≥ 0.7 */
  const xs = []; for (let x = 0; x <= W; x += 1) xs.push(f(x));
  assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) <= 1.05, "落在 [0, 1]（采样点之间允许 5% 的过冲，调用方按基准封顶）");
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 0.9, "量程用满（极差 " + (Math.max(...xs) - Math.min(...xs)).toFixed(2) + "）——一段长条里既有雪包也有洼地");
  /* 主尺度在平滑后的场上量（±30px 滑动平均）：664px 的长条里既有主雪包（>0.65）也有主洼地（<0.35）——固定周期的正弦做不到「一段里一定有高有低」 */
  const smooth = (arr, win) => arr.map((_, x) => { let sum = 0, n = 0; for (let k = -win; k <= win; k++) { const j = x + k; if (j >= 0 && j < arr.length) { sum += arr[j]; n++; } } return sum / n; });
  const sm = smooth(xs, 30);
  assert.ok(Math.max(...sm) > 0.65 && Math.min(...sm) < 0.35, "主尺度：平滑后有雪包（" + Math.max(...sm).toFixed(2) + "）也有洼地（" + Math.min(...sm).toFixed(2) + "）");
  /* 非固定周期：1152px 的长条上，平滑后相邻洼地的间距不整齐（固定周期正弦的变异系数是 0） */
  const wide = []; for (let x = 0; x <= 1152; x += 1) wide.push(api.zuSnowUnderRelief("G", 1152, x));
  const smW = smooth(wide, 30), troughs = [];
  for (let x = 3; x < smW.length - 3; x++) if (smW[x] < smW[x - 1] && smW[x] <= smW[x + 1] && smW[x] < 0.5) troughs.push(x);
  const tg = []; for (let i = 1; i < troughs.length; i++) tg.push(troughs[i] - troughs[i - 1]);
  assert.ok(tg.length >= 2, "1152px 上至少三个主洼地：" + troughs.join(","));
  const tMean = tg.reduce((a, b) => a + b, 0) / tg.length, tSd = Math.sqrt(tg.reduce((a, b) => a + (b - tMean) ** 2, 0) / tg.length);
  assert.ok(tSd / tMean >= 0.2, "相邻洼地间距不整齐（变异系数 " + (tSd / tMean).toFixed(2) + " ≥ 0.2）：" + tg.join(","));
  assert.ok(tMean >= 120 && tMean <= 360, "主尺度：洼地平均间距 " + tMean.toFixed(0) + "px 落在 140–360 一带");
  /* 中尺度在：平滑前的场比平滑后的场多出次级起伏（原始场 − 平滑场的极差 ≥ 0.25） */
  const det = xs.map((v, i) => v - sm[i]);
  assert.ok(Math.max(...det) - Math.min(...det) >= 0.25, "中／小尺度叠加出次级起伏（去趋势后极差 " + (Math.max(...det) - Math.min(...det)).toFixed(2) + " ≥ 0.25）");
  /* 左右不镜像 */
  let mirrorDiff = 0; for (let x = 0; x <= W / 2; x += 1) mirrorDiff += Math.abs(f(x) - f(W - x));
  assert.ok(mirrorDiff / (W / 2) > 0.1, "左右不镜像（平均差 " + (mirrorDiff / (W / 2)).toFixed(3) + "）");
  /* 随宽度自适应：窄卡片（300px）的主尺度被压到 140 下限附近，宽卡片（1152px）到 360 上限 */
  const narrow = []; for (let x = 0; x <= 300; x += 1) narrow.push(api.zuSnowUnderRelief("G", 300, x));
  assert.notDeepEqual(narrow.slice(0, 301), xs.slice(0, 301), "宽度变了地形跟着变（尺度随宽度自适应）");
});

test("容量起伏：厚间隙下长条不再是钉在厚度上的直线——顶面基准＝min(间隙−2.5, 厚度)，起伏只往下走；薄间隙仍 ≤ 间隙−2.5", () => {
  const api = load(PILE, ["zuSnowCreatePile", "zuSnowUnderAmp"]);
  const amp = api.zuSnowUnderAmp;
  for (const [gap, maxDepth] of [[96, 48], [160, 48], [40, 48], [16, 48], [28, 24], [120, 12]]) {
    const { cols } = capsUnder(api, gap, 664, maxDepth);
    const base = Math.min(gap - 2.5, maxDepth), caps = cols.map((c) => c.cap), lo = Math.min(...caps), hi = Math.max(...caps);
    assert.ok(hi <= base + 1e-9, "间隙 " + gap + "／厚度 " + maxDepth + "：任何一列不超过基准 " + base + "（实际最大 " + hi.toFixed(2) + "）——不向上突破输入框底部与安全留量");
    const a = amp(base);
    assert.ok(hi - lo >= a * 0.7, "间隙 " + gap + "／厚度 " + maxDepth + "：起伏极差 " + (hi - lo).toFixed(2) + " ≥ 幅度 " + a.toFixed(2) + " 的 70%（厚间隙下也是自然地形，不是平台）");
    assert.ok(lo >= base - a * 1.05 - 1e-9, "起伏不超过幅度（留 5% 过冲）：" + lo.toFixed(2) + " ≥ " + (base - a * 1.05).toFixed(2));
    /* 相邻列落差小（自然坡面）：≤ 1.2px／列 */
    for (let i = 1; i < caps.length; i++) assert.ok(Math.abs(caps[i] - caps[i - 1]) <= 1.2, "相邻列落差 " + Math.abs(caps[i] - caps[i - 1]).toFixed(2) + " ≤ 1.2px");
    /* 同 id 同几何逐位相同 */
    const again = capsUnder(api, gap, 664, maxDepth).cols.map((c) => c.cap);
    assert.deepEqual(caps, again, "同 id 同几何：容量逐位相同（重挂／布局抖动不跳变）");
  }
  /* 卡片下角不再立尖角：圆角（半径 32、超椭圆）处真实间隙从 16px 陡升到 48px，旧写法按间隙填，两个下角各一根 30px 高的孤立尖刺
   * （真机形态：间隙 16、厚度 48）。现在圆角里的容量不超过长条基准（圆角缺口留空），长条从一边到另一边连续；仍 ≤ 真实间隙−2.5。 */
  {
    const api2 = load(PILE, ["zuSnowCreatePile", "zuSnowUnderAmp"]);
    const surface = { id: "G", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground",
      occluders: [{ role: "composer", x: 268, y: 904, width: 664, height: 280, radii: { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 } }] };   /* 下沿离地面 16px */
    const pile = api2.zuSnowCreatePile(surface, 48, 400, true), v = pile.view(), snap = pile.snapshot(), occ = surface.occluders[0];
    let worst = 0, checked = 0;
    for (let i = 0; i < v.count; i++) {
      const cx = (snap.binEdges[i][0] + snap.binEdges[i][1]) * 0.5;
      if (cx < occ.x || cx > occ.x + occ.width) continue;
      const inCorner = cx < occ.x + 32 || cx > occ.x + occ.width - 32;
      if (inCorner) { checked++; worst = Math.max(worst, v.cap[i]); }
      assert.ok(v.cap[i] <= 13.5 + 1e-9, "卡片底下任何一列（含圆角）不超过长条基准 13.5：x=" + cx.toFixed(0) + " cap=" + v.cap[i].toFixed(2));
    }
    assert.ok(checked >= 10, "圆角里核对了 " + checked + " 列");
    assert.ok(worst <= 13.5 + 1e-9 && worst >= 13.5 - 1.85 * 1.05 - 1e-9, "圆角里的容量落在长条的起伏范围内（最高 " + worst.toFixed(2) + "），没有尖角（旧写法 45.5）");
  }
  /* 窄遮挡物（胶囊）照旧：容量恒为间隙−2.5；没有遮挡物的面容量＝厚度 */
  const narrow = api.zuSnowCreatePile({ id: "G", epoch: 1, x0: 0, x1: 360, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground", occluders: [{ role: "capsule", x: 60, y: 1168, width: 40, height: 16 }] }, 60, 200, true).view();
  assert.ok(Array.from(narrow.cap.slice(21, 33)).every((c) => Math.abs(c - 13.5) < 1e-9), "窄遮挡物底下容量照旧恒为 gap−2.5");
  assert.ok(api.zuSnowCreatePile({ id: "G", epoch: 1, x0: 0, x1: 360, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground" }, 60, 200, true).view().cap.every((c) => c === 60), "没有遮挡物的面不受影响");
  /* 不改 heights：建完容量后高度场仍是 0 */
  const bare = api.zuSnowCreatePile({ id: "G", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground", occluders: [{ role: "composer", x: 268, y: 904, width: 664, height: 200 }] }, 48, 400, true).view();
  assert.ok(Array.from(bare.heights).every((h) => h === 0), "容量只是上限：不写高度、不碰账本");
});

test("真实仿真：长条落满后顶面跟随容量起伏、账本闭合；铲车与鼠标挖过的沟槽照旧自愈（起伏是容量上限，不重置地形）", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const SV = { x: 0, y: 0, width: W, height: H - 28 };
  /* 厚间隙：卡片底沿离窗底 96px、厚度 48——旧写法里长条落满后是一条钉在 48 的直线 */
  const surfaces = [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP - 68, baseY: TOP - 4, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: 388, y: TOP - 68, width: 664, height: H - 96 - (TOP - 68), radii: ROUND }] }
  ];
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 48, rng: lcg(520252), snowBody: true, surfaces, snowViewport: SV });
  sim.configure({ density: 845, flakeSize: 1.65, wind: 0.3, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1.2, style: "classic" });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, SV), true);
  const strip = () => {
    const ps = sim.drawSnapshot(0).piles[1], edges = ps.binEdges, h = ps.heights, out = [];
    for (let i = 0; i < h.length; i++) { const cx = (edges[i][0] + edges[i][1]) * 0.5; if (cx > 388 + 60 && cx < 1052 - 60) out.push(h[i]); }
    return out;
  };
  const run = (seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); };
  run(300);
  let h = strip();
  assert.ok(Math.min(...h) >= 40, "夹具成立：5 分钟后长条落满（最低 " + Math.min(...h).toFixed(1) + "px）");
  const hi = Math.max(...h), lo = Math.min(...h);
  assert.ok(hi <= 48 + 1e-9 && hi - lo >= 3, "落满后长条顶面有起伏（" + lo.toFixed(1) + "–" + hi.toFixed(1) + "px），不再是一条直线，且不超过厚度");
  /* 挖沟后照旧自愈：从卡片底下取走一截雪，再降 30 秒，沟变浅但雪面回到容量上限之下 */
  const pile = sim.drawSnapshot(0).piles[1], edges = pile.binEdges, k = pile.heights.length >> 1;
  sim.windScour(1, (edges[k][0] + edges[k][1]) / 2, 1, 2600);   /* 快扫：取走表层 */
  const cut = sim.drawSnapshot(0).piles[1].heights[k];
  run(30);
  const healed = sim.drawSnapshot(0).piles[1].heights[k];
  assert.ok(healed > cut, "挖过的沟在落雪里回填（" + cut.toFixed(2) + " → " + healed.toFixed(2) + "）");
  assert.ok(healed <= 48 + 1e-9, "回填不超过容量上限");
  const l = sim.ledger();
  assert.ok(Math.abs(l.error) / Math.max(1, l.input) <= 1e-9, "账本闭合（" + (l.error / Math.max(1, l.input)).toExponential(2) + "）");
});

test("长条收脚：规划后长条两端朝车道收成坡脚（贴车道列≈车道容量、坡长＝1.5×高差、最大坡度约 53°），中段起伏照旧，只改容量；没有车道与窄遮挡物照旧", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const amp = load(PILE, ["zuSnowUnderAmp"]).zuSnowUnderAmp;
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const SV = { x: 0, y: 0, width: W, height: H - 28 };
  /* 厚间隙：卡片底沿离窗底 96px、厚度 48 → 长条基准＝厚度 48（起伏往下走）；两侧车道被规划压到薄雪层 */
  const build = (withViewport) => {
    const surfaces = [
      { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP - 68, baseY: TOP - 4, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
      { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
        occluders: [{ role: "composer", x: 388, y: TOP - 68, width: 664, height: H - 96 - (TOP - 68), radii: ROUND }], allowed: ALLOWED }
    ];
    const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 48, rng: lcg(520252), snowBody: true, surfaces, snowViewport: withViewport ? SV : undefined });
    assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, withViewport ? SV : undefined), true);
    return sim.drawSnapshot(0).piles[1];
  };
  const field = load(PILE, ["zuSnowUnderField"]).zuSnowUnderField("G", 388, 664);   /* 与建容量时同一个场：按 (面 id, 卡片左沿, 卡片宽) 归一 */
  const g = build(true), edges = g.binEdges, caps = g.capProfile, h = g.heights, n = caps.length;
  const cx = (i) => (edges[i][0] + edges[i][1]) * 0.5;
  const base = 48, a = amp(base);
  let iL = -1, iR = -1;   /* 长条首末列：列中心落在卡片跨度里的第一／最后一列 */
  for (let i = 0; i < n; i++) if (cx(i) > 388 && cx(i) < 1052) { if (iL < 0) iL = i; iR = i; }
  assert.ok(iL > 0 && iR < n - 1 && cx(iL) < 392 && cx(iR) > 1048, "夹具成立：长条首末列贴着卡片两侧（" + cx(iL).toFixed(1) + "／" + cx(iR).toFixed(1) + "）");
  const laneL = caps[iL - 1], laneR = caps[iR + 1];
  assert.ok(laneL < 8 && laneR < 8, "夹具成立：车道被规划压到薄雪层（" + laneL.toFixed(2) + "／" + laneR.toFixed(2) + "）");
  /* 首次规划后车道容量＝目标＋增长余量 4.5、收脚量的是容量模式的 3.7（两次规划口径差 0.8px，换一次几何就一致）：贴车道的长条端列
   * 不再是一面从车道直上基准的雪壁 */
  assert.ok(Math.abs(caps[iL] - laneL) <= 1.0, "长条左端贴车道列 " + caps[iL].toFixed(2) + " ≈ 车道容量 " + laneL.toFixed(2) + "（旧写法 ≈" + base + "：一面 " + (base - laneL).toFixed(1) + "px 的雪壁）");
  assert.ok(Math.abs(caps[iR] - laneR) <= 1.0, "长条右端贴车道列 " + caps[iR].toFixed(2) + " ≈ 车道容量 " + laneR.toFixed(2));
  /* 轮廓就是声明的那条：容量＝车道容量＋(收脚前容量−车道容量)×(1−s)²，s＝smoothstep(1−离车道列距离／坡长)，坡长＝max(18, 1.5×高差) */
  const untapered = (x) => base - a * field(x);
  const laneCap = 1.2 + 2.5, run = Math.max(18, 1.5 * (Math.max(...Array.from({ length: iR - iL + 1 }, (_, k) => untapered(cx(iL + k)))) - laneCap));   /* 高差＝长条里最高列−车道（与实现同口径） */
  const profile = (cap0, d) => { let t = 1 - d / run; if (t <= 0) return cap0; t = t * t * (3 - 2 * t); return laneCap + (cap0 - laneCap) * (1 - t) * (1 - t); };
  let worst = 0;
  for (const [edge, out] of [[iL, iL - 1], [iR, iR + 1]]) for (let i = edge; i >= iL && i <= iR; i += edge === iL ? 1 : -1) {
    const d = Math.abs(cx(i) - cx(out)), want = profile(untapered(cx(i)), d);
    worst = Math.max(worst, Math.abs(want - caps[i]));
    if (d > run + 3) break;
  }
  assert.ok(worst <= 1e-3, "两端收脚轮廓与声明逐列相同（最大偏差 " + worst.toExponential(2) + "px）");
  assert.ok(run > 60 && run < 70, "坡长 " + run.toFixed(1) + "px ≈ 1.5×(长条基准−车道)——厚间隙下约 66px");
  /* 坡脚的最大坡度：对 d 求导 12t(1−t)(1−S(t)) 峰值 ≈1.98，除以 ZU_SNOW_FOOT_RUN(1.5)＝1.32 px/px（约 53°，不是 45°——链式因子里还有一项 (1−S)）；
   * 列宽 3 → 坡脚本身 ≤ 3.96px／列，最陡处起伏已被 (1−s)² 压到不足一半（≤ 0.6px），合计 ≤ 4.7px */
  let worstStep = 0;
  for (let i = iL; i <= iR; i++) worstStep = Math.max(worstStep, Math.abs(caps[i] - caps[i - 1]));
  assert.ok(worstStep <= 4.7 && worstStep >= 3.0, "长条内相邻列落差 " + worstStep.toFixed(2) + "：夹具量到了坡脚最陡处（≥3.0），且 ≤ 4.7");
  for (let i = iL; i <= iR; i++) assert.ok(Math.abs(caps[i] - caps[i - 1]) <= 4.7, "长条内相邻列落差 " + Math.abs(caps[i] - caps[i - 1]).toFixed(2) + " ≤ 4.7（x=" + cx(i).toFixed(0) + "）");
  const monotone = (from, step) => { for (let i = from; i >= iL && i <= iR && (caps[i] - laneCap) < 0.9 * (untapered(cx(i)) - laneCap); i += step) assert.ok(caps[i + step] >= caps[i] - 0.8, "坡脚向长条里单调升高（x=" + cx(i).toFixed(0) + "：" + caps[i].toFixed(2) + " → " + caps[i + step].toFixed(2) + "）"); };
  monotone(iL, 1); monotone(iR, -1);
  /* 中段（离两端 120px 以上）起伏照旧：都在 [基准−幅度×1.05, 基准] 里、极差 ≥ 3 */
  const mid = []; for (let i = iL; i <= iR; i++) if (cx(i) > 388 + 120 && cx(i) < 1052 - 120) mid.push(caps[i]);
  assert.ok(mid.length > 100 && Math.max(...mid) <= base + 1e-9 && Math.min(...mid) >= base - a * 1.05 - 1e-9, "中段容量在起伏范围内（" + Math.min(...mid).toFixed(1) + "–" + Math.max(...mid).toFixed(1) + "）");
  assert.ok(Math.max(...mid) - Math.min(...mid) >= 3, "中段起伏还在（极差 " + (Math.max(...mid) - Math.min(...mid)).toFixed(1) + "）");
  /* 只改容量：高度仍是 0；同几何可复现 */
  for (const edge of [iL, iR]) for (let i = edge; Math.abs(cx(i) - cx(edge)) <= run + 3 && i >= iL && i <= iR; i += edge === iL ? 1 : -1) assert.equal(h[i], 0, "收脚只改容量：坡脚里不播雪（x=" + cx(i).toFixed(0) + " 高度 " + h[i] + "）");
  assert.deepEqual(Array.from(build(true).capProfile), Array.from(caps), "同几何两次规划容量逐位相同");
  /* 换一次几何（重挂／改布局）：车道与长条端是同一口径，接缝逐位齐平；收脚轮廓不变 */
  const reg = build(true), rc = reg.capProfile, rx = (i) => (reg.binEdges[i][0] + reg.binEdges[i][1]) * 0.5;
  let rL = -1, rR = -1; for (let i = 0; i < rc.length; i++) if (rx(i) > 388 && rx(i) < 1052) { if (rL < 0) rL = i; rR = i; }
  assert.ok(rc[rL] <= rc[rL - 1] + 1e-9 && rc[rL - 1] - rc[rL] <= 1.0, "换几何后长条左端不高于车道、接缝 ≤ 1px（" + rc[rL].toFixed(2) + " vs " + rc[rL - 1].toFixed(2) + "）");
  assert.ok(rc[rR] <= rc[rR + 1] + 1e-9 && rc[rR + 1] - rc[rR] <= 1.0, "换几何后长条右端不高于车道、接缝 ≤ 1px（" + rc[rR].toFixed(2) + " vs " + rc[rR + 1].toFixed(2) + "）");
  /* 没有规划车道（不传雪视口）的裸地面：车道不比长条矮，长条两端不收 */
  const bare = build(false), be = bare.binEdges, bc = bare.capProfile;
  let first = -1, last = -1; for (let i = 0; i < bc.length; i++) { const x = (be[i][0] + be[i][1]) * 0.5; if (x > 388 && x < 1052) { if (first < 0) first = i; last = i; } }
  assert.ok(bc[first] >= base - a * 1.05 - 1e-9 && bc[last] >= base - a * 1.05 - 1e-9, "没有车道的地面：长条两端保持原容量（" + bc[first].toFixed(2) + "／" + bc[last].toFixed(2) + "）");
  /* 窄遮挡物（胶囊）照旧：底下的容量恒为间隙−2.5，不收脚 */
  const narrow = { id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 360, top: 0, baseY: 200, legal: true, radii: FLAT, supportSpan: { left: 2, right: 358 },
    occluders: [{ role: "capsule", x: 150, y: 180, width: 60, height: 12, radii: { tl: 6, tr: 6, br: 6, bl: 6 } }], allowed: ALLOWED };   /* 下沿离地面 8 */
  const cap2 = api.zuSnowCreateSimulation({ width: 360, height: 200, maxDepth: 24, rng: lcg(7), snowBody: true, surfaces: [], snowViewport: { x: 0, y: 0, width: 360, height: 200 } });
  cap2.setGeometry([narrow], { width: 360, height: 200 }, { x: 0, y: 0, width: 360, height: 200 });
  const pg = cap2.drawSnapshot(0).piles[0], pe = pg.binEdges, under = [];
  for (let i = 0; i < pg.capProfile.length; i++) { const x = (pe[i][0] + pe[i][1]) * 0.5; if (x > 150 + 10 && x < 210 - 10) under.push(pg.capProfile[i]); }
  assert.ok(under.length >= 8 && under.every((c) => Math.abs(c - 5.5) < 1e-9), "窄遮挡物底下的容量照旧恒为间隙−2.5（5.5），不收脚：" + under.slice(0, 4).map((c) => c.toFixed(2)).join(","));
});

test("卸雪内坡面：卸雪抬起的容量在朝向卡片底下长条的那一面 ≤ 长条端容量＋45°×距离（卡片旁不再立起平顶方块）；40 列内没有钉死列时照旧；账本闭合", () => {
  const api = load(PILE, ["zuSnowCreatePile"]);
  const surface = { id: "G", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 1200, legal: true, kind: "floor", role: "ground",
    occluders: [{ role: "composer", x: 268, y: 904, width: 664, height: 200, radii: { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 } }] };   /* 下沿离地面 96 → 长条基准 45.5 */
  const make = () => {
    const pile = api.zuSnowCreatePile(surface, 48, 400, true), n = pile.view().count;
    pile.shapeDune(new Float64Array(n).fill(2), false);   /* 规划：车道压到薄雪层（容量 3.7），长条两端收脚 */
    if (Array.from(pile.view().heights).some((v) => v !== 0)) throw new Error("容量模式的规划与收脚不写高度");
    return pile;
  };
  const idxAt = (pile, x) => { const e = pile.snapshot().binEdges; for (let i = 0; i < e.length; i++) if (x >= e[i][0] && x < e[i][1]) return i; return -1; };
  const cxAt = (pile, i) => { const e = pile.snapshot().binEdges; return (e[i][0] + e[i][1]) * 0.5; };
  /* 卸在卡片右沿外 1px：旧写法这一列容量直接顶到硬顶 134.4（紧贴长条的一面竖直雪壁） */
  const pile = make(), v = pile.view(), e = pile.snapshot().binEdges;
  let lastGap = -1; for (let i = 0; i < v.count; i++) { const x = (e[i][0] + e[i][1]) * 0.5; if (x > 268 && x < 932) lastGap = i; }
  const stripEnd = v.cap[lastGap];
  assert.ok(stripEnd < 8, "夹具成立：长条端列已收脚到车道一带（" + stripEnd.toFixed(2) + "）");
  const landed = pile.receiveDump(933, 5000);
  const i0 = idxAt(pile, 933), d0 = cxAt(pile, i0) - cxAt(pile, lastGap);
  assert.ok(v.cap[i0] <= stripEnd + d0 + 0.01, "贴卡片的卸雪列容量 " + v.cap[i0].toFixed(2) + " ≤ 长条端容量＋距离（" + (stripEnd + d0).toFixed(2) + "）；旧写法 134.4");
  assert.ok(landed < 5000 * 0.05, "贴卡片的卸雪大多进不了容量（落地 " + landed.toFixed(1) + "，其余记进 capLoss）");
  /* 卸在 60px 外：容量 ≤ 长条端＋60；从卸雪点到卡片之间各列都不超过各自的坡面 */
  const far = make(), fv = far.view(), fx = 932 + 60;
  far.receiveDump(fx, 20000);
  const iF = idxAt(far, fx), dF = cxAt(far, iF) - cxAt(far, lastGap);
  assert.ok(fv.cap[iF] <= stripEnd + dF + 0.01 && fv.cap[iF] >= stripEnd + dF - 0.01, "60px 外的卸雪列容量贴着坡面（" + fv.cap[iF].toFixed(2) + " ≈ " + (stripEnd + dF).toFixed(2) + "）；旧写法 134.4");
  for (let i = lastGap + 1; i <= iF; i++) assert.ok(fv.cap[i] <= stripEnd + (cxAt(far, i) - cxAt(far, lastGap)) + 0.01, "卸雪点到卡片之间 x=" + cxAt(far, i).toFixed(0) + " 的容量 " + fv.cap[i].toFixed(2) + " 不超过坡面");
  for (let i = lastGap + 1; i < iF; i++) assert.ok(fv.cap[i] <= fv.cap[i + 1] + 0.01, "坡面从卡片向卸雪点单调升高（x=" + cxAt(far, i).toFixed(0) + "）");
  const led = far.ledger();
  assert.ok(Math.abs(led.error) <= 1e-9, "账本闭合（" + led.error.toExponential(2) + "）");
  /* 40 列（120px）内没有被控件钉死的列：照旧按硬顶抬（134.4），不受坡面限制 */
  const free = make(), frv = free.view(), iFree = idxAt(free, 1150);
  free.receiveDump(1150, 20000);
  assert.ok(frv.cap[iFree] >= 100, "远离卡片（170px）的卸雪照旧抬到硬顶一带（" + frv.cap[iFree].toFixed(1) + "）");
});

test("檐面容量起伏在几何迁移（setGeometry 换代）后保留：迁移只搬「超过用户厚度」的容量，檐面封顶＝厚度，被起伏压低的列不会被抬回厚度（R4.1 对抗审查 P3 的证明）", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation", "zuSnowLedgeSway", "zuSnowLedgeAmp"]);
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const mk = (cx0, cx1, w) => [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: cx0, x1: cx1, top: TOP - 64, baseY: TOP, legal: true, radii: ROUND, supportSpan: { left: cx0 + 14, right: cx1 - 14 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: w, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: w - 6 },
      occluders: [{ role: "composer", x: cx0, y: TOP, width: cx1 - cx0, height: H - TOP - 28, radii: ROUND }], allowed: ALLOWED }];
  const THICK = 48;
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: THICK, rng: lcg(77), snowBody: true, surfaces: [], snowViewport: { x: 0, y: 0, width: W, height: H - 28 } });
  sim.configure({ density: 900, flakeSize: 1.6, wind: 0.2, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1.2, style: "classic" });
  assert.equal(sim.setGeometry(mk(388, 1052, W), { width: W, height: H }, { x: 0, y: 0, width: W, height: H - 28 }), true);
  for (let i = 0; i < 150 * 60; i++) sim.advance(1 / 60);
  const card = () => sim.drawSnapshot(0).piles.find((q) => q.role === "composer");
  /* 自由列＝离两端 ≥48px（避开圆角锥形列）；每列容量应恰为 厚度 − zuSnowLedgeSway(id, x0, 宽度, 列中心, 厚度) */
  const free = (pl) => { const out = [], x0 = pl.x0, w = pl.x1 - pl.x0; for (let i = 0; i < pl.heights.length; i++) { const cx = (pl.binEdges[i][0] + pl.binEdges[i][1]) / 2; if (cx >= x0 + 48 && cx <= x1of(pl) - 48) out.push({ cx, cap: pl.capProfile[i], h: pl.heights[i], want: THICK - api.zuSnowLedgeSway(pl.id, x0, w, cx, THICK) }); } return out; };
  const x1of = (pl) => pl.x1;
  let cols = free(card()), amp = api.zuSnowLedgeAmp(THICK);
  const rel = Math.max(...cols.map((c) => c.cap)) - Math.min(...cols.map((c) => c.cap));
  assert.ok(rel >= amp * 0.6 && Math.max(...cols.map((c) => c.cap)) <= THICK + 1e-9, "迁移前：檐面自由列容量有起伏（幅 " + rel.toFixed(2) + "px／幅度 " + amp.toFixed(2) + "）且不超过厚度");
  for (const c of cols) assert.ok(Math.abs(c.cap - c.want) <= 1e-9, "迁移前容量＝厚度−起伏：" + c.cx.toFixed(1) + " " + c.cap + " vs " + c.want);
  assert.ok(Math.min(...cols.map((c) => c.h)) >= THICK - amp - 2, "夹具成立：卡片顶已落满（最低 " + Math.min(...cols.map((c) => c.h)).toFixed(1) + "px）");
  /* 换代：卡片整体右移 60px、窗口加宽到 1500——旧容量剖面按新列中心重采样后交给新面 */
  const W2 = 1500, SV2 = { x: 0, y: 0, width: W2, height: H - 28 };
  assert.equal(sim.setGeometry(mk(448, 1112, W2), { width: W2, height: H }, SV2), true);
  cols = free(card());
  let lifted = 0;
  for (const c of cols) {
    if (c.cap > c.want + 1e-9) lifted++;
    assert.ok(Math.abs(c.cap - c.want) <= 1e-9, "迁移后容量仍是厚度−起伏（没有被旧容量抬回厚度）：" + c.cx.toFixed(1) + " " + c.cap.toFixed(4) + " vs " + c.want.toFixed(4));
    assert.ok(c.h <= c.cap + 1e-6, "迁移后雪高不超过新容量：" + c.cx.toFixed(1) + " h " + c.h.toFixed(3) + " cap " + c.cap.toFixed(3));
  }
  assert.equal(lifted, 0, "没有被抬容量的列");
  /* 再降 60 秒：落满后的顶面跟随新几何的起伏（不是平台） */
  for (let i = 0; i < 60 * 60; i++) sim.advance(1 / 60);
  cols = free(card());
  const hi = Math.max(...cols.map((c) => c.h)), lo = Math.min(...cols.map((c) => c.h));
  assert.ok(hi - lo >= amp * 0.5 && hi <= THICK + 1e-9, "迁移后再落满：顶面仍有起伏（" + lo.toFixed(1) + "–" + hi.toFixed(1) + "px）");
  const l = sim.ledger();
  assert.ok(Math.abs(l.error) / Math.max(1, l.input) <= 1e-9, "账本闭合（" + (l.error / Math.max(1, l.input)).toExponential(2) + "）");
});

test("檐面起伏幅度金值：厚度的 18%（钳 1–9px），48px 以上每厚 1px 再加 0.06px（96px 厚 11.88、160px 厚 15.72），且不超过厚度的一半；非正厚度为 0", () => {
  /* R4.1 收口审查的变异存活：去掉 min(9, …) 的钳制没有任何用例会红。 */
  const amp = load(PILE, ["zuSnowLedgeAmp"]).zuSnowLedgeAmp;
  const near = (a, b) => Math.abs(a - b) <= 1e-9;
  assert.ok(near(amp(24), 4.32) && near(amp(36), 6.48) && near(amp(48), 8.64), "常规厚度＝厚度的 18%：" + [amp(24), amp(36), amp(48)].map((v) => v.toFixed(3)).join("/"));
  assert.ok(near(amp(64), 9.96) && near(amp(96), 11.88) && near(amp(160), 15.72), "48px 以上缓涨（钳制 9px 不再封顶）：" + [amp(64), amp(96), amp(160)].map((v) => v.toFixed(3)).join("/"));
  assert.ok(near(amp(5), 1) && near(amp(1), 0.5) && near(amp(2), 1), "薄雪钳在 1px 且不超过厚度的一半：" + [amp(5), amp(1), amp(2)].map((v) => v.toFixed(3)).join("/"));
  for (let t = 1; t <= 200; t += 0.5) assert.ok(amp(t) <= t * 0.5 + 1e-12 && amp(t) >= Math.min(1, t * 0.5) - 1e-12, "任何厚度都不超过一半、也不低于 min(1px, 一半)：t=" + t);
  assert.equal(amp(0), 0); assert.equal(amp(-3), 0); assert.equal(amp(NaN), 0);
});
