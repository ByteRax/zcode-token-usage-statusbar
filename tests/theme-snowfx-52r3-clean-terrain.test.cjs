"use strict";
/* SnowFX 5.2 R3 · 纯净新雪——地形回归（2026-12-27 真机取证，CDP 9229 高度场）。
 *
 *  ① 右缘针柱＝setGeometry 的容量迁移把旧列中心就近推入新列（列格混叠梳齿：56.8, 76.8, 76.8, 44.2, 76.8, 37.1, 33.6, 76.8, 26.6；
 *     76.8＝growCap 的天花板 48×1.6，只有这条路径写得出来）→ zuSnowCarryCaps 按新列中心对旧容量剖面线性重采样。
 *  ② 左丘平顶＝drawSnapshot 的 drawPiles 只在几何换代时建一次，displayCap／capProfile 从不刷新：丘体后来长到 111–131.7px，
 *     渲染顶线仍按换代那一刻的 110.6 削平 → copyCaps（容量脏才抄、显示封顶＝max(容量, 实高) 逐帧刷新）。
 *  ③ 塔柱松不掉＝relax 的流入一律钳在接收列容量上，两侧满列时任何来源的细雪柱永久站立 → 窄跑程判定 + 质量守恒放血。
 *  ④ 中央长条平台＝输入卡片底下整条容量同为 gap−2.5，填满后顶线是直线 → 宽遮挡物底下的容量低频起伏（按面 id 派生、按 x 取值）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PILE = ["02-core", "10-snow-physics"];
const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
  "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
function load(names, exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/* 直接写 pile 的活数组（view() 借阅的就是 heights／capProfile／density 本体）：造出确定的塔柱／沟槽／脊，不经落雪核。 */
function flatPile(api, opts) {
  const surface = Object.assign({ id: "G", epoch: 1, x0: 0, x1: 360, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, opts && opts.surface);
  const pile = api.zuSnowCreatePile(surface, 60, 200, true), v = pile.view(), n = v.count;
  for (let i = 0; i < n; i++) { v.heights[i] = opts && opts.h !== undefined ? opts.h : 40; v.density[i] = 1.2; }
  if (!(opts && opts.keepCap)) for (let i = 0; i < n; i++) v.cap[i] = opts && opts.cap !== undefined ? opts.cap : v.heights[i];
  /* 直接写数组不经过落雪／挖雪：relax 的「上一拍有搬运」闸是关着的——从边上铲走 1e-12 的雪把它叫醒（列都满了，落雪叫不醒）。 */
  if (!(opts && opts.wake === false)) pile.extract(0, 3, 1e-12);
  return { pile, v, n };
}
const massOf = (v) => { let s = 0; for (let i = 0; i < v.count; i++) s += v.heights[i] * v.density[i] * v.binW[i]; return s; };
/* 窗口内最大的相邻列台阶 |h[k+1] − h[k]|（塔柱／梳齿／台块的读数；2 列平顶用单列凸起量不出来）。 */
const maxTooth = (h, lo, hi) => { let m = 0; for (let k = Math.max(0, lo); k + 1 <= Math.min(h.length - 1, hi); k++) m = Math.max(m, Math.abs(h[k + 1] - h[k])); return m; };

/* ── ③ 窄塔柱放血 ── */
test("窄塔柱放血：两侧邻列已满到容量时，1–4 列宽的塔柱仍按质量守恒摊成雪裙；接收列的容量跟上实高", () => {
  const api = load(PILE, ["zuSnowCreatePile", "ZU_SNOW_TOWER_DROP"]);
  /* 2026-12-27「全做」：1–2 列的针柱只抬紧邻接收列的容量就能摊平；3–4 列宽的塔（块体落点、卸雪堆）只抬一列会在雪裙边缘
   * 留 19–26px 的台阶——放血抬过容量的雪裙列继续向外摊（relax 的 bleedRaised 判定），相邻落差降到 DROP 以下为止。 */
  for (const width of [1, 2, 3, 4]) {
    const { pile, v, n } = flatPile(api), k = n >> 1;
    for (let d = 0; d < width; d++) { v.heights[k + d] = 76.8; v.cap[k + d] = 76.8; }   /* 真机右缘：36.8px 高的针柱立在填满的坡脚上 */
    const before = massOf(v), tooth0 = maxTooth(v.heights, k - 3, k + width + 2);
    assert.ok(tooth0 > 30, "夹具成立：针柱高出两侧 " + tooth0.toFixed(1) + "px");
    for (let s = 0; s < 240; s++) pile.relax();                                            /* 真实仿真每个物理步松弛一遍 */
    const tooth = maxTooth(v.heights, k - 12, k + width + 11);
    assert.ok(tooth <= 9, width + " 列针柱放血后最大台阶 " + tooth.toFixed(1) + "px ≤ 9（3–4 列此前 19–26，夹具初始 " + tooth0.toFixed(1) + "）");
    assert.ok(Math.abs(massOf(v) - before) <= 1e-9 * before, "放血逐位守恒（Σh·ρ·w 不变）");
    for (let i = k - 12; i <= k + width + 11; i++) assert.ok(v.heights[i] <= v.cap[i] + 1e-9, "接收列容量跟上实高：第 " + i + " 列 h=" + v.heights[i].toFixed(2) + " cap=" + v.cap[i].toFixed(2));
  }
});

test("放血只认窄塔柱：宽丘脚不往填满的车道漏、鼠标推出来的 5 列脊不动、被控件钉死的邻列一粒不收", () => {
  const api = load(PILE, ["zuSnowCreatePile"]);
  /* 宽丘：30–90 列是 100px 高的丘（容量＝实高），两侧车道填满到 40 */
  const mound = flatPile(api), m = mound.v;
  for (let i = 30; i < 90; i++) { m.heights[i] = 100; m.cap[i] = 100; }
  for (let s = 0; s < 120; s++) mound.pile.relax();
  for (let i = 0; i < 30; i++) assert.ok(m.heights[i] <= 40 + 1e-9 && m.heights[m.count - 1 - i] <= 40 + 1e-9, "车道列不被宽丘脚抬过容量：第 " + i + " 列 " + m.heights[i].toFixed(3));
  assert.ok(m.heights[60] >= 99.9, "丘顶不动：" + m.heights[60].toFixed(2));
  /* 鼠标脊：5 列宽、12px 高，两侧填满 */
  const ridge = flatPile(api), r = ridge.v, k = ridge.n >> 1;
  for (let i = k - 2; i <= k + 2; i++) { r.heights[i] = 52; r.cap[i] = 52; }
  const ridgeMass = massOf(r);
  for (let s = 0; s < 120; s++) ridge.pile.relax();
  assert.ok(r.heights[k] >= 51.9, "5 列宽的脊不被放血摊平：" + r.heights[k].toFixed(2));
  assert.ok(Math.abs(massOf(r) - ridgeMass) <= 1e-9 * ridgeMass, "脊的质量守恒");
  /* 控件钉死：左半面在 16px 高的卡片底下（容量 13.5、已填满），紧贴卡片右缘立一根针柱 */
  const capped = flatPile(api, { surface: { occluders: [{ role: "composer", x: 0, y: 184, width: 180, height: 16 }] } }), c = capped.v;
  const kc = c.count >> 1;
  for (let i = 0; i < kc; i++) { c.heights[i] = c.cap[i]; c.density[i] = 1; }
  c.heights[kc] = 76.8; c.cap[kc] = 76.8;
  const capBefore = Array.from(c.cap.slice(0, kc));
  for (let s = 0; s < 120; s++) capped.pile.relax();
  for (let i = 0; i < kc; i++) assert.ok(c.heights[i] <= capBefore[i] + 1e-9 && c.cap[i] === capBefore[i], "控件底下的列一粒不收：第 " + i + " 列");
  assert.ok(c.heights[kc] < 70, "针柱只往自由一侧放血：" + c.heights[kc].toFixed(1));
});

/* ── ③ 交互痕迹：沟槽照旧自愈、车辙两壁不被当成塔柱 ── */
test("交互痕迹保留：挖出的 24px 宽沟槽照旧从两侧自愈、两壁（宽丘）不被放血削矮，全过程质量守恒", () => {
  const api = load(PILE, ["zuSnowCreatePile"]);
  const { pile, v, n } = flatPile(api), k = n >> 1;
  for (let i = k - 4; i <= k + 3; i++) v.heights[i] = 18;                                   /* 鼠标挖出的沟：22px 深 */
  const before = massOf(v), wallL = v.heights[k - 5], wallR = v.heights[k + 4];
  for (let s = 0; s < 60; s++) pile.relax();
  const depth = Math.min(v.heights[k - 5], v.heights[k + 4]) - Math.min(...Array.from(v.heights.slice(k - 4, k + 4)));
  assert.ok(depth < 22 && depth > 0, "沟槽变浅但还在（自愈速度不变）：" + depth.toFixed(1));
  assert.ok(v.heights[k - 5] >= wallL - 10 && v.heights[k + 4] >= wallR - 10, "两壁只按沟槽自愈让出一点（≈9px 的浅碟），不被当成塔柱削平");
  assert.ok(maxTooth(v.heights, k - 10, k + 9) <= 22, "自愈过程里没有新冒出的台阶");
  assert.ok(Math.abs(massOf(v) - before) <= 1e-9 * before, "沟槽自愈守恒");
});

/* ── ① 容量迁移重采样 ── */
test("容量迁移按连续剖面重采样：旧 4px 列格 → 新 3px 列格，新容量剖面无单列竖柱（旧写法隔列命中会梳出 76.8 的方顶）", () => {
  const api = load(PILE, ["zuSnowCreatePile", "zuSnowCarryCaps"]);
  const surface = { id: "G", epoch: 1, x0: 0, x1: 1440, top: 0, baseY: 900, legal: true, kind: "floor", role: "ground" };
  /* 旧几何：360 列 × 4px，容量是一条 20→110 的平滑斜坡（规划轮廓 ×1.25 的形态） */
  const oldN = 360, oldCaps = new Float64Array(oldN), oldEdges = [];
  for (let i = 0; i < oldN; i++) { oldCaps[i] = 20 + i * 0.25; oldEdges.push([i * 4, i * 4 + 4]); }
  const old = { x0: 0, x1: 1440, maxDepth: 48, capProfile: oldCaps, binEdges: oldEdges, binWidth: 4 };
  /* 新几何：480 列 × 3px，规划容量只到 44（新轮廓更低）——旧写法把旧中心 4k 就近推入新列，floor(4k/3) 每三列跳一列 */
  const pile = api.zuSnowCreatePile(surface, 48, 480, true), next = pile.snapshot();
  for (let i = 0; i < next.capProfile.length; i++) { next.capProfile[i] = 44; pile.view().cap[i] = 44; }   /* 新规划更低：只到用户厚度 */
  const carried = api.zuSnowCarryCaps(old, next, pile, 48);
  const v = pile.view(), n = v.count;
  assert.equal(n, 480, "新列格 3px");
  assert.ok(carried > 200, "搬了超过厚度的那段：" + carried + " 列");
  /* 旧写法在同一夹具上的形状（就近推送）会留下 44 与 76.8 交替的梳齿；重采样后任何一列都不比两侧高出一个列距的坡度以上 */
  let worst = 0;
  for (let i = 1; i + 1 < n; i++) worst = Math.max(worst, v.cap[i] - Math.max(v.cap[i - 1], v.cap[i + 1]));
  assert.ok(worst <= 1.6, "新容量剖面没有单列竖柱：最大单列凸起 " + worst.toFixed(2) + "px（旧写法同一夹具 ≈ 32px）");
  assert.ok(v.cap[479] <= 48 + 1e-9, "旧剖面末端之外不搬");
  const mid = v.cap[240];                                                              /* 新列 240 的中心 x＝721.5：旧列 179（718）与 180（722）之间 */
  assert.ok(Math.abs(mid - (20 + 179 * 0.25 + 0.25 * 0.875)) < 0.01, "搬进来的值就是旧剖面在同一 x 的线性插值：" + mid.toFixed(3));
  /* 平台：旧规划在一段里高于 1.6×厚度（90），新规划只有 44。旧写法把这段削到 48×1.6＝76.8 的常数——雪填满就是一条平台
   * （2026-12-27 真机 26 分钟：左丘两翼 18＋38 列、右丘左翼 39 列容量恰为 76.8）。容量迁移搬的是旧几何里已经合法存在的容量，原样搬。 */
  const pile2 = api.zuSnowCreatePile(surface, 48, 480, true), next2 = pile2.snapshot();
  for (let i = 0; i < next2.capProfile.length; i++) { next2.capProfile[i] = 44; pile2.view().cap[i] = 44; }
  const oldCaps2 = new Float64Array(oldN);
  for (let i = 0; i < oldN; i++) oldCaps2[i] = i >= 100 && i < 160 ? 90 : 30;                              /* 旧列 100–159（x 402–638）容量 90 */
  api.zuSnowCarryCaps({ x0: 0, x1: 1440, maxDepth: 48, capProfile: oldCaps2, binEdges: oldEdges, binWidth: 4 }, next2, pile2, 48);
  const v2 = pile2.view();
  assert.equal(v2.cap[176], 90, "旧规划高于 1.6×厚度的段原样搬过来（x≈530）");
  assert.equal(v2.cap[60], 44, "段外仍是新规划");
  assert.ok(Array.from(v2.cap).every((c) => Math.abs(c - 76.8) > 0.01), "没有任何一列停在 1.6×厚度的常数上（平台）");
  assert.equal(pile2.growCap(181.5, 70), true, "不走迁移入口的 growCap 仍受 1.6×厚度标准封顶约束（第 60 列 → 70 ≤ 76.8）");
  assert.equal(pile2.growCap(181.5, 100), true, "两参调用把 100 钳到标准封顶");
  assert.ok(Math.abs(v2.cap[60] - 76.8) < 1e-9, "两参 growCap 的天花板仍是 48×1.6：" + v2.cap[60]);
});

/* ── ② 显示封顶跟实高走 ── */
test("显示封顶 ≥ 实际峰高：快照 displayCap 取 max(容量, 实高)；借阅视图 copyCaps 在容量变脏时抄容量、每帧按实高刷新 displayCap", () => {
  const api = load(PILE, ["zuSnowCreatePile"]);
  const { pile, v, n } = flatPile(api), k = n >> 1;
  for (let i = k - 3; i <= k + 3; i++) v.heights[i] = 131.7;                                  /* 事件落雪把 7 列堆到容量之上（真机左丘） */
  const snap = pile.snapshot();
  assert.ok(snap.displayCap >= 131.7 - 1e-9, "snapshot：displayCap=" + snap.displayCap + " ≥ 实高 131.7（旧写法停在容量 40）");
  /* 借阅视图：建好后再长高（卸雪抬容量、落雪抬高度），copyCaps 必须跟上 */
  const { pile: p2, v: v2 } = flatPile(api), borrowed = p2.snapshot();
  for (let i = 0; i < borrowed.heights.length; i++) borrowed.heights[i] = 0;
  p2.copyCaps(borrowed);
  assert.equal(borrowed.displayCap, 0, "实高与容量都不超过厚度时不外露（分段器走 1.6×厚度兜底）");
  assert.equal(p2.growCap(180, 96), true, "卸雪抬容量（growCap 只升不降，天花板 1.6×厚度）");   /* x＝180 → 第 60 列 */
  for (let i = 57; i < 64; i++) v2.heights[i] = 96;
  p2.copyCaps(borrowed);
  assert.ok(borrowed.displayCap >= 96 - 1e-9, "copyCaps：displayCap=" + borrowed.displayCap + " 跟到实高 96");
  assert.equal(borrowed.capProfile[60], 96, "copyCaps：容量数组抄到最新（growCap 之后）");
});

test("真实仿真里借阅快照的显示封顶始终 ≥ 实高（铲车卸雪把丘体堆到规划容量之上时不被削平）", () => {
  /* 厚度设得很小（12）：规划容量只有 ≈18px，卸雪帽却是 max(2.8×厚度, 96)＝96——铲车几趟就把丘脚堆到规划容量之上，
   * 旧写法的 displayCap 停在第一次 drawSnapshot 的规划值上，渲染顶线把长高的丘削回一条平台。 */
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const SV = { x: 0, y: 0, width: W, height: 872 };
  const surfaces = [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: 900, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: 872 - TOP - 28 }] }
  ];
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 12, rng: lcg(5273), snowBody: true, surfaces, snowViewport: SV });
  sim.configure({ density: 900, flakeSize: 1.4, wind: 0.9, busy: false });
  sim.configurePlow({ autoClear: true, intervalMin: 1, speed: 1.6, style: "classic" });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, SV), true);
  let worst = 0, grew = false;
  for (let i = 0; i < 60 * 75; i++) {
    sim.advance(1 / 60);
    if (i % 30) continue;
    for (const pl of sim.drawSnapshot(0).piles) {
      let hMax = 0; for (const h of pl.heights) if (h > hMax) hMax = h;
      const top = pl.displayCap > 0 ? pl.displayCap : pl.maxDepth * 1.6 + 1;
      worst = Math.max(worst, hMax - top);
      if (hMax > pl.maxDepth) grew = true;
    }
  }
  assert.ok(grew, "夹具成立：75 秒里有雪面长到厚度之上（丘体成形）");
  assert.ok(worst <= 1e-6, "借阅快照的显示封顶从未低于实高：最大差 " + worst.toFixed(2) + "px");
  const l = sim.ledger();
  assert.ok(Math.abs(l.error) / Math.max(1, l.input) <= 1e-9, "账本闭合");
});

/* ── ④ 宽遮挡物底下的容量起伏 ── */
test("输入卡片底下的长条积雪：容量随稳定的地形起伏只往下走（幅度随厚度自适应）、同一 x 永远同一个值、仍 ≤ 间隙−2.5；窄遮挡物（胶囊）照旧", () => {
  /* SnowFX 5.2 R3：0–3px 固定正弦。SnowFX 5.2 R4（P2-01）：改成基准 min(间隙−2.5, 厚度) 往下、幅度随基准自适应的多尺度值噪声——
   * 幅度／尺度／非周期的断言在 theme-snowfx-52r4-natural-cap，这里钉这一夹具下的边界：不越过间隙留量、有起伏、逐位稳定、窄遮挡物不受影响。 */
  const api = load(PILE, ["zuSnowCreatePile", "zuSnowUnderAmp"]);
  const wide = { role: "composer", x: 60, y: 984, width: 240, height: 200 };                 /* 卡片底沿离地面 16px */
  const mk = (occluders) => flatPile(api, { surface: { x0: 0, x1: 360, baseY: 1200, occluders }, h: 0, keepCap: true, wake: false });
  const a = mk([wide]), b = mk([wide]);
  const under = (v) => Array.from(v.cap.slice(28, 92));                                        /* 卡片正下方、避开两端圆角（x≈84–276） */
  const ua = under(a.v), base = 13.5, amp = api.zuSnowUnderAmp(base);
  assert.deepEqual(ua, under(b.v), "同 id 同几何：起伏逐位相同（重挂／布局抖动不跳变）");
  assert.ok(Math.max(...ua) <= base + 1e-9 && Math.min(...ua) >= base - amp * 1.05 - 1e-9, "起伏落在 [" + (base - amp * 1.05).toFixed(2) + ", " + base + "]：实际 " + Math.min(...ua).toFixed(2) + "–" + Math.max(...ua).toFixed(2));
  assert.ok(Math.max(...ua) - Math.min(...ua) >= amp * 0.5, "确实有起伏（极差 " + (Math.max(...ua) - Math.min(...ua)).toFixed(2) + "px ≥ 幅度 " + amp.toFixed(2) + " 的一半），不是一条直线");
  const narrow = mk([{ role: "capsule", x: 60, y: 1168, width: 40, height: 16 }]);   /* 底沿离地面同样 16px */
  assert.ok(narrow.v.cap.slice(21, 33).every((c) => Math.abs(c - 13.5) < 1e-9), "窄遮挡物底下容量照旧恒为 gap−2.5");   /* x 63–99 在胶囊正下方 */
  const bare = mk([]);
  assert.ok(bare.v.cap.every((c) => c === 60), "没有遮挡物的面不受影响");
});

/* ── 檐面雪丘上限（2026-12-27 用户：76.8 这个上限可以改） ── */
test("檐面不长雪丘：卡片顶的自由列落满后容量停在积雪厚度以下（R4.1 起带起伏、最高处仍可到厚度），容量迁移也带不回旧几何的 1.6×；同一夹具下地面照旧长到 1.6×", () => {
  const api = load(PILE, ["zuSnowCreatePile", "zuSnowCarryCaps", "ZU_SNOW_LEDGE_MOUND_GROW", "zuSnowLedgeAmp"]);
  const depth = 48, geometry = { id: "C", epoch: 1, x0: 0, x1: 1152, top: 0, baseY: 76, legal: true };
  /* 真机 2026-12-27：76px 高的卡片（圆角 32）、厚度 48；在卡片正中反复落雪——旧写法里 ≥94% 满的自由列把容量沿抬顶锥抬到 48×1.6 */
  const ledge = api.zuSnowCreatePile(Object.assign({ kind: "ledge", role: "composer", radii: { tl: 32, tr: 32, br: 32, bl: 32 } }, geometry), depth, 320, true);
  for (let i = 0; i < 400; i++) ledge.deposit(576, 60);
  const v = ledge.view(), mid = v.count >> 1;
  assert.ok(v.heights[mid] >= v.cap[mid] * 0.999, "夹具成立：卡片正中的列已经落满到自己的容量（" + v.heights[mid].toFixed(2) + "px／容量 " + v.cap[mid].toFixed(2) + "）");
  let ledgeCapMax = 0; for (let i = 0; i < v.count; i++) ledgeCapMax = Math.max(ledgeCapMax, v.cap[i]);
  assert.ok(ledgeCapMax <= depth + 1e-9, "檐面容量不超过积雪厚度：" + ledgeCapMax.toFixed(2) + "px（此前 76.8）");
  /* SnowFX 5.2 R4.1：自由列容量＝厚度−起伏（只往下走）——落满后不再是钉在厚度上的一整条平台；落雪也不会把满列抬回厚度 */
  const amp = api.zuSnowLedgeAmp(depth);
  assert.ok(Math.abs(amp - Math.min(depth * 0.5, Math.max(1, Math.min(9, depth * 0.18)))) < 1e-9 && amp > 8, "48px 厚的起伏幅度＝厚度的 18%（钳 1–9）：" + amp.toFixed(2));
  let lo = Infinity; for (let i = 0; i < v.count; i++) { const x = (v.bins[i].left + v.bins[i].right) * 0.5; if (x >= 400 && x < 752) lo = Math.min(lo, v.cap[i]); }
  assert.ok(lo >= depth - amp * 1.05 - 1e-9 && ledgeCapMax - lo >= amp * 0.6, "自由列的容量有起伏（极差 ≥ 幅度的 60%：" + (ledgeCapMax - lo).toFixed(2) + "px），最低处不低于厚度−幅度：" + lo.toFixed(2));
  assert.equal(ledge.snapshot().displayCap, 0, "檐面没有超过厚度的容量，显示封顶回落到缺省（0）");
  /* 对照：同一几何当作地面（真机地面的左右雪丘就是这条路径长的）——容量必须长过厚度，否则上面的断言什么也没证明 */
  const ground = api.zuSnowCreatePile(Object.assign({ kind: "floor", role: "ground" }, geometry, { baseY: 200 }), depth, 320, true);
  for (let i = 0; i < 400; i++) ground.deposit(576, 60);
  const g = ground.view(), gMid = g.count >> 1;
  assert.ok(g.cap[gMid] > depth && g.cap[gMid] <= depth * 1.6 + 1e-9, "地面的雪丘上限照旧是 1.6×厚度：" + g.cap[gMid].toFixed(2));
  /* 容量迁移：旧几何（3px 列格）上按 1.6× 长过的檐面容量（x 400–752 一段 76.8）搬到新几何（4px 列格）——不得原样回来 */
  const oldEdges = [], oldCaps = new Float64Array(384);
  for (let i = 0; i < 384; i++) { oldEdges.push([i * 3, i * 3 + 3]); oldCaps[i] = i * 3 >= 400 && i * 3 < 752 ? 76.8 : depth; }
  const fresh = api.zuSnowCreatePile(Object.assign({ kind: "ledge", role: "composer" }, geometry), depth, 288, true), next = fresh.snapshot();
  const carried = api.zuSnowCarryCaps({ x0: 0, x1: 1152, maxDepth: depth, capProfile: oldCaps, binEdges: oldEdges, binWidth: 3 }, next, fresh, depth);
  const f = fresh.view();
  assert.ok(f.cap.every((c) => c <= depth + 1e-9), "迁移后檐面容量仍 ≤ 厚度（旧几何的 1.6× 带不回来；R4.1 起 76.8 最多把列抬回厚度）：" + carried + " 列被抬");
  /* R4.1：旧几何里不超过厚度的容量一列也不搬——换几何／热更新后檐面按新的起伏封顶，已有的雪不被削（只是满列暂时不再接新雪） */
  const flatOld = new Float64Array(384).fill(depth), again = api.zuSnowCreatePile(Object.assign({ kind: "ledge", role: "composer" }, geometry), depth, 288, true);
  const carriedFlat = api.zuSnowCarryCaps({ x0: 0, x1: 1152, maxDepth: depth, capProfile: flatOld, binEdges: oldEdges, binWidth: 3 }, again.snapshot(), again, depth);
  assert.equal(carriedFlat, 0, "旧几何里 ≤ 厚度的容量一列也不搬");
  const plain = api.zuSnowCreatePile(Object.assign({ kind: "ledge", role: "composer" }, geometry), depth, 288, true);
  assert.deepEqual(Array.from(again.view().cap), Array.from(plain.snapshot().capProfile), "搬过（旧值 ≤ 厚度）与没搬过的檐面容量逐位相同（起伏不会被迁移抹平）");
  fresh.growCap(576, 76.8);
  assert.ok(f.cap[fresh.view().count >> 1] <= depth + 1e-9, "不走迁移入口的 growCap 也抬不过厚度");
  fresh.growCap(576, 76.8, true);
  assert.ok(f.cap.every((c) => c <= depth + 1e-9), "迁移入口（unbounded）在檐面上同样被厚度封顶");
  /* 文本契约：deposit 的雪丘生长显式跳过檐面；容量迁移（growCap）按檐面倍率封顶；倍率常量只有一处定义 */
  const source = pack.fragmentSource("10-snow-physics.js");
  assert.equal((source.match(/role === "composer" \? ZU_SNOW_LEDGE_MOUND_GROW : 1\.6/g) || []).length, 1, "growCap 认檐面倍率");
  assert.match(source, /if \(role !== "capsule" && role !== "composer" && \(/, "deposit 的雪丘生长显式跳过檐面（R4.1：檐面容量有起伏后不能再靠数值相等来挡）");
  assert.equal((source.match(/var ZU_SNOW_LEDGE_MOUND_GROW = /g) || []).length, 1, "倍率常量唯一定义");
  assert.equal(api.ZU_SNOW_LEDGE_MOUND_GROW, 1, "檐面雪丘倍率＝1.0（按积雪厚度封顶）");
});

/* ── 檐面遮挡物边缘渐变（2026-12-27「全做」：消掉胶囊行两端的竖直雪壁） ── */
test("檐面遮挡物边缘渐变：胶囊两端自由列的容量从该胶囊的间隙容量按 cosine 升到自由列容量（R4.1 起＝厚度−起伏），落雪抬顶与容量迁移都抬不回去；地面同款逐位不变", () => {
  const api = load(PILE, ["zuSnowCreatePile", "zuSnowCarryCaps", "zuSnowLedgeSway", "zuSnowLedgeAmp"]);
  const depth = 24, chip = (x) => ({ role: "capsule", x, y: 52, width: 80, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } });
  const surface = { id: "l", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 400, top: 0, baseY: 100, legal: true, occluders: [chip(100), chip(188), chip(276)] };
  const pile = api.zuSnowCreatePile(surface, depth, 200, true), v = pile.view(), snap = pile.snapshot();
  const col = (x) => snap.binEdges.findIndex((e) => x >= e[0] && x < e[1]);
  const cx = (i) => (snap.binEdges[i][0] + snap.binEdges[i][1]) * 0.5;
  const gapCap = 100 - 84 - 2.5, taper = Math.min(56, Math.max(28, depth * 2.1));            /* 胶囊下沿 84、留 2.5 */
  const freeCap = (x) => depth - api.zuSnowLedgeSway("l", 0, 400, x, depth);   /* R4.1：自由列容量＝厚度−起伏 */
  const expectAt = (d, x) => d >= taper ? freeCap(x) : gapCap + (freeCap(x) - gapCap) * (0.5 - 0.5 * Math.cos(Math.PI * d / taper));   /* d＝离胶囊边缘的距离 */
  for (const x of [140, 184, 228, 272, 316]) assert.ok(Math.abs(v.cap[col(x)] - gapCap) < 1e-9, "胶囊底下与窄缝里仍是间隙容量：x=" + x + " " + v.cap[col(x)].toFixed(3));   /* 圆头下沿两端上翘处的容量本来就更高，只钉平底段与缝 */
  assert.ok(v.cap.every((c, i) => cx(i) < 100 || cx(i) > 356 || c <= depth + 1e-9), "胶囊底下任何一列不超过厚度");
  /* 第一枚胶囊左缘（x=100）：紧贴处＝间隙容量，往左按 cosine 升到厚度；胶囊行右端（356→400 不足一个渐变长度）：升起来但到不了厚度 */
  /* 列格约 3px（1024 列预算按宽度分）：逐列核对中心严格在胶囊行两端外侧的列（骑在胶囊端头上的那一列按圆头下沿算，是主线既有行为，不在这里钉） */
  let tapered = 0;
  for (let i = 0; i < snap.binEdges.length; i++) {
    const x = cx(i);
    if (x >= 100 && x <= 356) continue;
    const d = x < 100 ? 100 - x : x - 356;
    assert.ok(Math.abs(v.cap[i] - expectAt(d, x)) < 1e-9, "渐变带 x=" + x.toFixed(1) + "：" + v.cap[i].toFixed(3) + "（公式 " + expectAt(d, x).toFixed(3) + "）");
    if (d < taper) tapered++;
  }
  assert.ok(tapered >= 30, "渐变带覆盖了 " + tapered + " 列");
  /* 渐变分量（扣掉各列自己的起伏之后）朝胶囊单调上升 */
  const comp = (i) => (v.cap[i] - gapCap) / (freeCap(cx(i)) - gapCap);
  for (let i = 1; i < snap.binEdges.length; i++) if (cx(i) < 100 && cx(i - 1) < 100) assert.ok(comp(i) <= comp(i - 1) + 1e-9, "行左端的渐变分量朝胶囊单调收小：第 " + i + " 列");
  assert.ok(Math.abs(v.cap[col(20)] - freeCap(cx(col(20)))) < 1e-9 && v.cap[col(20)] <= depth && v.cap[col(20)] >= depth - api.zuSnowLedgeAmp(depth) * 1.05 - 1e-9, "远离胶囊边缘的自由列＝厚度−起伏（按列中心取值）：" + v.cap[col(20)].toFixed(3));
  const last = v.count - 1;
  assert.ok(v.cap[last] > gapCap && v.cap[last] < depth - 0.1, "行右端不足一个渐变长度：升到 " + v.cap[last].toFixed(2) + "，到不了厚度");
  /* 在渐变带里猛下：落满后容量不被抬顶锥抬回厚度（渐变列同 gapCapped：不参与抬顶） */
  const caps0 = Array.from(v.cap), xT = 75, iT = col(xT);
  for (let i = 0; i < 400; i++) { pile.deposit(xT, 30); pile.relax(); }
  assert.ok(v.heights[iT] >= v.cap[iT] * 0.999, "夹具成立：渐变列落满（" + v.heights[iT].toFixed(2) + "px）");
  assert.deepEqual(Array.from(v.cap), caps0, "落雪落满渐变列后容量逐位不变（不被抬回厚度）");
  /* 容量迁移：旧几何（这次改动之前）渐变带里是完整厚度——搬不回来 */
  const fresh = api.zuSnowCreatePile(surface, depth, 200, true), fv = fresh.view();
  const capsFresh = Array.from(fv.cap), oldCaps = new Float64Array(snap.binEdges.length).fill(depth);
  const carried = api.zuSnowCarryCaps({ x0: 0, x1: 400, maxDepth: depth, capProfile: oldCaps, binEdges: snap.binEdges, binWidth: snap.binEdges[0][1] - snap.binEdges[0][0] }, fresh.snapshot(), fresh, depth);
  assert.equal(carried, 0, "旧几何的完整厚度一列也搬不进渐变带");
  assert.deepEqual(Array.from(fv.cap), capsFresh, "迁移后容量逐位不变");
  assert.equal(fresh.growCap(75, depth), false, "不走迁移入口的 growCap 同样不抬渐变列");
  /* 地面同款逐位不变：独立重算同一公式（卡片 300–900 压在地面上，下沿离地面 20px → 间隙容量 17.5）；避开窗缘自身的锥形收束 */
  const ground = api.zuSnowCreatePile({ id: "g", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 800, legal: true, kind: "floor", role: "ground",
    occluders: [{ role: "composer", x: 300, y: 700, width: 600, height: 80, radii: { tl: 32, tr: 32, br: 32, bl: 32 } }] }, depth, 600, true).view();
  const gSnap = api.zuSnowCreatePile({ id: "g", epoch: 1, x0: 0, x1: 1200, top: 0, baseY: 800, legal: true, kind: "floor", role: "ground",
    occluders: [{ role: "composer", x: 300, y: 700, width: 600, height: 80, radii: { tl: 32, tr: 32, br: 32, bl: 32 } }] }, depth, 600, true).snapshot();
  const gGap = 800 - 780 - 2.5, gExpect = (d) => d >= taper ? depth : gGap + (depth - gGap) * (0.5 - 0.5 * Math.cos(Math.PI * d / taper));
  let checked = 0;
  for (let i = 0; i < gSnap.binEdges.length; i++) {
    const x = (gSnap.binEdges[i][0] + gSnap.binEdges[i][1]) * 0.5;
    if (x < 70 || x > 1130 || (x > 290 && x < 910)) continue;
    const d = x < 300 ? 300 - x : x - 900;
    assert.ok(Math.abs(ground.cap[i] - gExpect(d)) < 1e-9, "地面渐变 x=" + x.toFixed(1) + "：" + ground.cap[i].toFixed(4) + "（公式 " + gExpect(d).toFixed(4) + "）");
    checked++;
  }
  assert.ok(checked > 80, "地面渐变带核对了 " + checked + " 列");
});
