"use strict";
// 易失：显示轮廓金值——手工拼的宽列雪堆（8px 列 → 每个节点间 3 个采样点，节点间插值真的被用到），在给定代码树上出摘要。
// 用法：node display-golden.cjs <仓库根>
const path = require("node:path");
const root = path.resolve(process.argv[2]);
const pack = require(path.join(root, "tests/helpers/theme-pack-load.cjs"));
const ctx = pack.loadFragments(["39-snow-display"]);
const buf = new Float64Array(1), u32 = new Uint32Array(buf.buffer);
function digest(segs) {
  const h = [2166136261, 362437];
  const mix = (v) => { buf[0] = v; h[0] = Math.imul(h[0] ^ u32[0], 16777619) >>> 0; h[1] = Math.imul(h[1] ^ u32[1], 16777619) >>> 0; };
  mix(segs.length);
  for (const s of segs) { mix(s.baseY); mix(s.points.length); for (const pt of s.points) { mix(pt.x); mix(pt.h); mix(pt.slope); mix(pt.base); mix(pt.fb === undefined ? -7 : pt.fb); } }
  return h[0].toString(16).padStart(8, "0") + h[1].toString(16).padStart(8, "0");
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const n = 40, binEdges = Array.from({ length: n }, (_, i) => [i * 8, (i + 1) * 8]);
const rnd = lcg(8181);
const heights = Array.from({ length: n }, () => 1 + rnd() * 13);
for (const i of [12, 13, 27]) heights[i] = 0;                 // 两处空列 → 多段
const baseFlat = new Array(n).fill(120);
const baseHump = Array.from({ length: n }, (_, i) => 120 - 18 * Math.sin(Math.PI * i / (n - 1)) - (i >= 32 ? 30 : 0));   // 隆起＋右侧台阶
const bankFill = Array.from({ length: n }, (_, i) => 120 + 5 * Math.sin(i / 2.5));
const piles = {
  "平基线·无堤体": { x0: 0, x1: 320, top: 0, baseY: 120, raised: null, binWidth: 8, binEdges, baseProfile: baseFlat, bankFill: null, heights, maxDepth: 24 },
  "隆起基线＋台阶·带堤体": { x0: 0, x1: 320, top: 0, baseY: 120, raised: null, binWidth: 8, binEdges, baseProfile: baseHump, bankFill, heights, maxDepth: 24 },
  "抬升檐口（两段承载线）": { x0: 0, x1: 320, top: 0, baseY: 120, raised: { left: 128, right: 224, y: 90 }, binWidth: 8, binEdges, baseProfile: baseHump, bankFill, heights, maxDepth: 24 }
};
const out = {};
for (const [k, p] of Object.entries(piles)) {
  const segs = ctx.raxSnowBuildPileSegments(p, 24, 2, 1200);
  out[k] = { digest: digest(segs), segs: segs.length, points: segs.reduce((a, s) => a + s.points.length, 0) };
}
console.log(JSON.stringify(out));
