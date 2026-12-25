"use strict";
// 金值采集（易失）：在「未改」的树上跑新单测里的固定种子场景，打印要钉进测试的账本、显示轮廓摘要与调用量。
// 用法：node golden-gen.cjs <仓库根>
const path = require("node:path");
const root = path.resolve(process.argv[2]);
const pack = require(path.join(root, "tests/helpers/theme-pack-load.cjs"));
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const names = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
const api = new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") +
  "\nvar __inner = { flake: 0, ball: 0 }, __orig = zuSnowCreatePile;\nzuSnowCreatePile = function () { var p = __orig.apply(this, arguments), oc = p.crossing;\n" +
  "  p.crossing = function (x, y, nx, ny, radius) { if (radius) __inner.ball++; else __inner.flake++; return oc.call(p, x, y, nx, ny, radius); }; return p; };\n" +
  "return { zuSnowCreateSimulation, raxSnowBuildPileSegments, __inner };")(pack.PACK_TOKENS);
const buf = new Float64Array(1), u32 = new Uint32Array(buf.buffer);
function mixN(h, v) { buf[0] = v; h[0] = Math.imul(h[0] ^ u32[0], 16777619) >>> 0; h[1] = Math.imul(h[1] ^ u32[1], 16777619) >>> 0; }
function hx(h) { return h[0].toString(16).padStart(8, "0") + h[1].toString(16).padStart(8, "0"); }
function contourDigest(piles) {
  const h = [2166136261, 362437];
  for (const p of piles) {
    const segs = api.raxSnowBuildPileSegments(p, 24, 2, 1200);
    mixN(h, segs.length);
    for (const s of segs) { mixN(h, s.baseY); mixN(h, s.points.length); for (const pt of s.points) { mixN(h, pt.x); mixN(h, pt.h); mixN(h, pt.slope); mixN(h, pt.base); mixN(h, pt.fb === undefined ? -7 : pt.fb); } }
  }
  return hx(h);
}
const W = 1200, H = 800, TOP = 640, SV = { x: 0, y: 0, width: W, height: H - 28 };
const ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, PILL = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
const surfaces = [
  { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
    occluders: [{ role: "composer", x: 300, y: TOP, width: 600, height: H - TOP - 28 }] },
  { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 300, x1: 900, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 314, right: 886 },
    raised: { left: 520, right: 680, y: TOP - 12 }, occluders: [{ role: "capsule.git", x: 500, y: TOP - 56, width: 200, height: 32, radii: PILL }] },
  { id: "p.capsule.git", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 500, x1: 700, top: TOP - 56, baseY: TOP - 24, legal: true, radii: PILL,
    supportSpan: { left: 516, right: 684 }, maxDepth: 8.96 }];
const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 36, rng: lcg(960096), snowBody: true, surfaces, snowViewport: SV });
if (sim.configure({ density: 600, flakeSize: 1.3, wind: -0.6, busy: false }) !== true) throw new Error("configure 被拒");
sim.setGeometry(surfaces, { width: W, height: H }, SV);
let flakeSteps = 0; const contours = {};
for (let f = 0; f < 600; f++) {
  sim.advance(1 / 60);
  flakeSteps += sim.snapshot().flakes.length;
  if (f === 299 || f === 599) contours[(f + 1) / 60] = contourDigest(sim.drawSnapshot(0).piles);
}
const led = sim.ledger(), snap = sim.snapshot();
console.log(JSON.stringify({ flakeSteps, inner: api.__inner, ratio: api.__inner.flake / flakeSteps, contours, ledger: led, landed: snap.landedFlakes,
  maxH: snap.piles.map((p) => Math.max(...p.heights)), flakes: snap.flakes.length }, null, 1));
