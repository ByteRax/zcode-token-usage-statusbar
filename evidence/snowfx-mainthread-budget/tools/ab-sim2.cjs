"use strict";
// 主线程预算优化的逐位等价 A/B（易失）：真实仿真（固定步长、固定种子）在给定代码树上跑五个场景，落
//   · 每个物理步：账本（JSON 串）的 128 位摘要；
//   · 每秒：全部雪花字段＋全部雪面高度／密度＋雪檐／雪崩列表的摘要，以及显示轮廓（raxSnowBuildPileSegments 的每个采样点）的摘要。
// 用法：node ab-sim2.cjs <仓库根> <输出 json>  —— 在「未改」与「已改」的两棵树上各跑一次，两份 json 逐字节相同＝逐位等价。
const path = require("node:path"), fs = require("node:fs");
const root = path.resolve(process.argv[2]), out = process.argv[3];
const pack = require(path.join(root, "tests/helpers/theme-pack-load.cjs"));
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const names = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
const api = new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {zuSnowCreateSimulation, raxSnowBuildPileSegments};")(pack.PACK_TOKENS);
const buf = new Float64Array(1), u32 = new Uint32Array(buf.buffer);
function mixN(h, v) { buf[0] = v; h[0] = Math.imul(h[0] ^ u32[0], 16777619) >>> 0; h[1] = Math.imul(h[1] ^ u32[1], 16777619) >>> 0; }
function mixS(h, s) { for (let i = 0; i < s.length; i++) { h[0] = Math.imul(h[0] ^ s.charCodeAt(i), 16777619) >>> 0; h[1] = (h[1] + Math.imul(s.charCodeAt(i), 2654435761)) >>> 0; } }
function hx(h) { return h[0].toString(16).padStart(8, "0") + h[1].toString(16).padStart(8, "0"); }
const FLAKE_NUM = ["x", "y", "vx", "vy", "rotation", "tumblePhase", "mass", "radius", "phase", "visualRadius", "baseVx"];
const FLAKE_ANY = ["vKind", "layer", "region", "variant", "sparkle", "automatic", "supportId", "held", "shot"];
function mixPiles(h, piles) {
  for (const p of piles) {
    mixS(h, p.id); mixN(h, p.x0); mixN(h, p.x1); mixN(h, p.baseY);
    for (const key of ["heights", "density", "compaction", "freshCut", "duneZone", "bankFill", "baseProfile"]) {
      const a = p[key]; if (!a) { mixS(h, key + ":-"); continue; }
      mixS(h, key + ":"); for (let i = 0; i < a.length; i++) mixN(h, a[i]);
    }
    const led = p.ledger || {}; mixS(h, JSON.stringify(led));
  }
}
function surfacesPlain(W, H, TOP) {
  const ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  return [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 } },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT,
      supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: H - TOP - 28 }] }];
}
function surfacesCapsule(W, H, TOP) {
  const ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, PILL = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const CX = Math.round(W * 0.42), CW = 220;
  return [
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
      occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: H - TOP - 28 }] },
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 },
      raised: { left: 646, right: 834, y: TOP - 12 }, occluders: [{ role: "capsule.git", x: CX, y: TOP - 56, width: CW, height: 32, radii: PILL }] },
    { id: "p.capsule.git", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: CX, x1: CX + CW, top: TOP - 56, baseY: TOP - 24, legal: true, radii: PILL,
      supportSpan: { left: CX + 16, right: CX + CW - 16 }, maxDepth: 8.96 }];
}
function run(name, o) {
  const W = 1440, H = 900, TOP = 724, SV = { x: 0, y: 0, width: W, height: 872 };
  let surfaces = o.capsule ? surfacesCapsule(W, H, TOP) : surfacesPlain(W, H, TOP);
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: o.maxDepth, rng: lcg(o.seed), snowBody: !!o.body, surfaces, snowViewport: SV }, o.sim || {}));
  sim.configure({ density: o.density, flakeSize: o.flakeSize, wind: o.wind, busy: false });
  sim.configurePlow({ autoClear: o.autoClear, intervalMin: o.intervalMin, speed: o.speed, style: "classic" });
  sim.setGeometry(surfaces, { width: W, height: H }, SV);
  const perStep = [], perSec = [];
  let h;
  const steps = o.seconds * 60;
  for (let f = 0; f < steps; f++) {
    if (o.regeometry && f === o.regeometry) {
      /* 中途改几何（窗口变窄＋下移）：雪堆整批重建、旧雪迁移 */
      const W2 = 1180, TOP2 = 700;
      surfaces = o.capsule ? surfacesCapsule(W2, H, TOP2) : surfacesPlain(W2, H, TOP2);
      const SV2 = { x: 0, y: 0, width: W2, height: 872 };
      sim.setGeometry(surfaces, { width: W2, height: H }, SV2);
    }
    sim.advance(1 / 60);
    h = [2166136261, 362437];
    mixS(h, JSON.stringify(sim.ledger()));
    perStep.push(hx(h));
    if (f % 60 === 59 || f === steps - 1) {
      h = [2166136261, 362437];
      const snap = sim.snapshot();
      mixN(h, snap.flakes.length);
      for (const fl of snap.flakes) { for (const k of FLAKE_NUM) mixN(h, fl[k]); for (const k of FLAKE_ANY) mixS(h, String(fl[k])); }
      mixPiles(h, snap.piles);
      const draw = sim.drawSnapshot(0);
      for (const p of draw.piles) {
        const segs = api.raxSnowBuildPileSegments(p, 24, 2, 1200);
        mixN(h, segs.length);
        for (const s of segs) { mixN(h, s.baseY); mixN(h, s.points.length); for (const pt of s.points) { mixN(h, pt.x); mixN(h, pt.h); mixN(h, pt.slope); mixN(h, pt.base); mixN(h, pt.fb === undefined ? -7 : pt.fb); } }
      }
      mixS(h, JSON.stringify([draw.cornices || [], draw.avalanches || [], draw.ruts || []].map((l) => l.map((it) => JSON.stringify(it, (k, v) => typeof v === "number" ? v : (typeof v === "function" || k === "topAt" || k === "pile") ? "|" : v)))));
      perSec.push(hx(h));
    }
  }
  return { name, steps, perStep, perSec, ledger: sim.ledger() };
}
const R = [];
R.push(run("S1 缺省设置 60s（雪体关、密度 340、无风、composer＋ground）", { seconds: 60, seed: 520252, density: 340, flakeSize: 1, wind: 0, maxDepth: 44, autoClear: true, intervalMin: 3, speed: 1 }));
R.push(run("S2 暴风＋雪体 60s（密度 950、风 0.7、snowBody）", { seconds: 60, seed: 520252, density: 950, flakeSize: 1.65, wind: 0.7, maxDepth: 44, body: true, autoClear: false, intervalMin: 3, speed: 1 }));
R.push(run("S3 胶囊＋抬升檐口 40s（风 −0.8）", { seconds: 40, seed: 777, density: 845, flakeSize: 1.4, wind: -0.8, maxDepth: 36, capsule: true, autoClear: false, intervalMin: 3, speed: 1 }));
R.push(run("S4 自动铲雪 1 分钟档 60s（卸雪触发雪崩、车辙）", { seconds: 60, seed: 520252, density: 950, flakeSize: 1.65, wind: 0.7, maxDepth: 44, body: true, autoClear: true, intervalMin: 1, speed: 1 }));
R.push(run("S5 中途改几何（20s 处窗口 1440→1180）40s", { seconds: 40, seed: 4242, density: 600, flakeSize: 1.2, wind: 0.3, maxDepth: 30, regeometry: 1200, autoClear: false, intervalMin: 3, speed: 1 }));
fs.writeFileSync(out, JSON.stringify(R));
for (const r of R) console.log(r.name, "| 步", r.steps, "| 末步账本摘要", r.perStep[r.perStep.length - 1], "| 末秒状态摘要", r.perSec[r.perSec.length - 1]);
