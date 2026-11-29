#!/usr/bin/env node
/* pngedge.cjs —— 只依赖 Node 标准库的 PNG 边缘工具（8 位 RGB / RGBA、非隔行）。给浮层截图的 2px 边距做体检与清理：
 *   node pngedge.cjs scan  <in.png> <margin>            统计外框 margin 圈里「与内侧对应像素颜色差很大」的像素数（= 边距里露出的底层内容）
 *   node pngedge.cjs zoom  <in.png> <x> <y> <w> <h> <scale> <out.png>   取一块放大（最近邻），用来看边缘
 *   node pngedge.cjs clamp <in.png> <margin> <out.png>  把外框 margin 圈的像素换成内侧最近像素的颜色（贴边延伸），浮层自身的内容不变 */
"use strict";
const fs = require("fs"), zlib = require("zlib");
function readPng(file) {
  const b = fs.readFileSync(file);
  let p = 8, w = 0, h = 0, ct = 0, bd = 0, idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), type = b.toString("latin1", p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; if (data[12]) throw new Error("interlaced PNG unsupported"); }
    else if (type === "IDAT") idat.push(data);
    p += 12 + len;
    if (type === "IEND") break;
  }
  if (bd !== 8 || (ct !== 6 && ct !== 2)) throw new Error("only 8-bit RGB/RGBA supported (bd=" + bd + " ct=" + ct + ")");
  const bpp = ct === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      if (f === 1) line[i] = (line[i] + a) & 255;
      else if (f === 2) line[i] = (line[i] + up) & 255;
      else if (f === 3) line[i] = (line[i] + ((a + up) >> 1)) & 255;
      else if (f === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255; }
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * bpp;
      px[o] = line[s]; px[o + 1] = line[s + 1]; px[o + 2] = line[s + 2]; px[o + 3] = ct === 6 ? line[s + 3] : 255;
    }
    prev = line;
  }
  return { w, h, px };
}
function writePng(file, w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0, 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}
let CRC = null;
function crc32(buf) {
  if (!CRC) { CRC = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; } }
  let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return c ^ -1;
}
const [cmd, inp] = process.argv.slice(2);
const img = readPng(inp);
const at = (x, y) => (y * img.w + x) * 4;
function ring(x, y) { return Math.min(x, y, img.w - 1 - x, img.h - 1 - y); }   // 0 = 最外圈
if (cmd === "scan") {
  const m = Number(process.argv[4]) || 2, TH = 48;
  const per = [], samples = [];
  for (let r = 0; r < m; r++) per[r] = { px: 0, diff: 0 };
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const r = ring(x, y);
    if (r >= m) continue;
    const cx = Math.max(m, Math.min(img.w - 1 - m, x)), cy = Math.max(m, Math.min(img.h - 1 - m, y));
    const o = at(x, y), q = at(cx, cy);
    const d = Math.max(Math.abs(img.px[o] - img.px[q]), Math.abs(img.px[o + 1] - img.px[q + 1]), Math.abs(img.px[o + 2] - img.px[q + 2]));
    per[r].px++;
    if (d > TH) { per[r].diff++; if (samples.length < 6) samples.push({ x, y, d, rgb: [img.px[o], img.px[o + 1], img.px[o + 2]], inner: [img.px[q], img.px[q + 1], img.px[q + 2]] }); }
  }
  console.log(JSON.stringify({ file: inp.split("/").pop(), w: img.w, h: img.h, margin: m, perRing: per, samples }));
} else if (cmd === "zoom") {
  const [x0, y0, w, h, sc] = process.argv.slice(4, 9).map(Number), out = process.argv[9];
  const W = w * sc, H = h * sc, px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const si = at(x0 + (x / sc | 0), y0 + (y / sc | 0)), di = (y * W + x) * 4; px[di] = img.px[si]; px[di + 1] = img.px[si + 1]; px[di + 2] = img.px[si + 2]; px[di + 3] = 255; }
  writePng(out, W, H, px); console.log(JSON.stringify({ out, w: W, h: H }));
} else if (cmd === "clamp") {
  const m = Number(process.argv[4]) || 2, out = process.argv[5], px = Buffer.from(img.px);
  let changed = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    if (ring(x, y) >= m) continue;
    const cx = Math.max(m, Math.min(img.w - 1 - m, x)), cy = Math.max(m, Math.min(img.h - 1 - m, y));
    const o = at(x, y), q = at(cx, cy);
    if (img.px[o] !== img.px[q] || img.px[o + 1] !== img.px[q + 1] || img.px[o + 2] !== img.px[q + 2]) changed++;
    px[o] = img.px[q]; px[o + 1] = img.px[q + 1]; px[o + 2] = img.px[q + 2]; px[o + 3] = 255;
  }
  writePng(out, img.w, img.h, px); console.log(JSON.stringify({ out, w: img.w, h: img.h, margin: m, changed }));
} else if (cmd === "where") {
  const m = Number(process.argv[4]) || 2, TH = 48, sides = { top: [], bottom: [], left: [], right: [] };
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const r = ring(x, y);
    if (r >= m) continue;
    const cx = Math.max(m, Math.min(img.w - 1 - m, x)), cy = Math.max(m, Math.min(img.h - 1 - m, y));
    const o = at(x, y), q = at(cx, cy);
    const d = Math.max(Math.abs(img.px[o] - img.px[q]), Math.abs(img.px[o + 1] - img.px[q + 1]), Math.abs(img.px[o + 2] - img.px[q + 2]));
    if (d <= TH) continue;
    const side = y < m ? "top" : y >= img.h - m ? "bottom" : x < m ? "left" : "right";
    sides[side].push(side === "left" || side === "right" ? y : x);
  }
  const ranges = (a) => { a.sort((p, q) => p - q); const out = []; let s = null, prev = null; for (const v of a) { if (s === null) { s = prev = v; continue; } if (v <= prev + 3) { prev = v; continue; } out.push(s === prev ? String(s) : s + "-" + prev); s = prev = v; } if (s !== null) out.push(s === prev ? String(s) : s + "-" + prev); return out.join(","); };
  console.log(JSON.stringify({ file: inp.split("/").pop(), w: img.w, h: img.h, top: ranges(sides.top), bottom: ranges(sides.bottom), left: ranges(sides.left), right: ranges(sides.right) }));
} else if (cmd === "round") {
  /* node pngedge.cjs round <in.png> <margin设备像素> <圆角半径设备像素> <out.png>
   * 浮层矩形 = 四周各缩进 margin；矩形之外（含圆角外与四周边距）的像素换成「边界上最近点再向内 1.5px」那个像素的颜色；
   * 跨边的抗锯齿像素按覆盖度混合。浮层矩形内部的像素一律不动。 */
  const m = Number(process.argv[4]), R = Number(process.argv[5]), out = process.argv[6];
  const px = Buffer.from(img.px), W = img.w - 2 * m, H = img.h - 2 * m, cx = img.w / 2, cy = img.h / 2;
  const half = { x: W / 2 - R, y: H / 2 - R };
  const sdf = (x, y) => { const qx = Math.abs(x + 0.5 - cx) - half.x, qy = Math.abs(y + 0.5 - cy) - half.y; const ox = Math.max(qx, 0), oy = Math.max(qy, 0); return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - R; };
  let outside = 0, blended = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const d = sdf(x, y);
    if (d <= 0) continue;
    /* 最近边界点：内矩形角圆心 → 沿径向投到圆上；直边 → 法向投到边上 */
    let nx, ny;
    const px_ = x + 0.5 - cx, py_ = y + 0.5 - cy, sx = px_ < 0 ? -1 : 1, sy = py_ < 0 ? -1 : 1;
    if (Math.abs(px_) > half.x && Math.abs(py_) > half.y) { const ccx = sx * half.x, ccy = sy * half.y, vx = px_ - ccx, vy = py_ - ccy, L = Math.sqrt(vx * vx + vy * vy) || 1; nx = ccx + vx / L * (R - 1.5); ny = ccy + vy / L * (R - 1.5); }
    else if (Math.abs(py_) >= half.y) { nx = Math.max(-half.x, Math.min(half.x, px_)); ny = sy * (H / 2 - 1.5); }
    else { nx = sx * (W / 2 - 1.5); ny = Math.max(-half.y, Math.min(half.y, py_)); }
    const sxp = Math.max(m, Math.min(img.w - 1 - m, Math.round(cx + nx - 0.5))), syp = Math.max(m, Math.min(img.h - 1 - m, Math.round(cy + ny - 0.5)));
    const o = at(x, y), q = at(sxp, syp), cov = Math.max(0, Math.min(1, 1 - d));
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(cov * img.px[o + c] + (1 - cov) * img.px[q + c]);
    px[o + 3] = 255;
    if (cov > 0) blended++; else outside++;
  }
  writePng(out, img.w, img.h, px); console.log(JSON.stringify({ out, w: img.w, h: img.h, margin: m, radius: R, filled: outside, blended }));
} else if (cmd === "edge") {
  /* node pngedge.cjs edge <in.png> <crop> <R> <out.png>
   * 四周各裁掉 crop 个设备像素（把截图边距连同边上混着底层页面的抗锯齿像素一起去掉），再把结果图里
   * 「落在圆角矩形之外、或贴着矩形边缘 1px 的环」的像素换成「边界最近点向内 1.5px」处的颜色——直边变成取相邻内侧一环的颜色，
   * 圆角外变成边框色。做完之后图里只剩浮层自己的像素。 */
  const c = Number(process.argv[4]), R = Number(process.argv[5]), out = process.argv[6];
  const w = img.w - 2 * c, h = img.h - 2 * c, src = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) img.px.copy(src, y * w * 4, ((y + c) * img.w + c) * 4, ((y + c) * img.w + c + w) * 4);
  const cx = w / 2, cy = h / 2, hx = w / 2 - R, hy = h / 2 - R, px = Buffer.from(src);
  const at2 = (x, y) => (y * w + x) * 4;
  let replaced = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const qx = Math.abs(x + 0.5 - cx) - hx, qy = Math.abs(y + 0.5 - cy) - hy, ox = Math.max(qx, 0), oy = Math.max(qy, 0);
    const d = Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - R;
    if (d <= -2) continue;   /* 多吃进 2px：真实浮层边缘相对裁剪后图像可能偏 1px 左右，把混着底色的抗锯齿环一并换掉 */
    const vx = x + 0.5 - cx, vy = y + 0.5 - cy, sx = vx < 0 ? -1 : 1, sy = vy < 0 ? -1 : 1;
    let nx, ny;
    if (Math.abs(vx) > hx && Math.abs(vy) > hy) { const ccx = sx * hx, ccy = sy * hy, dx = vx - ccx, dy = vy - ccy, L = Math.sqrt(dx * dx + dy * dy) || 1; nx = ccx + dx / L * (R - 1.5); ny = ccy + dy / L * (R - 1.5); }
    else if (Math.abs(vy) >= hy) { nx = Math.max(-hx, Math.min(hx, vx)); ny = sy * (h / 2 - 1.5); }   /* 直边：边在距中心 w/2、h/2 处（不是角圆心线 hx、hy） */
    else { nx = sx * (w / 2 - 1.5); ny = Math.max(-hy, Math.min(hy, vy)); }
    const sxp = Math.max(0, Math.min(w - 1, Math.round(cx + nx - 0.5))), syp = Math.max(0, Math.min(h - 1, Math.round(cy + ny - 0.5)));
    /* 取样点周围 5×5 里最亮的像素：浮层边缘相对裁剪后的图可能偏 1px 左右，单点取样会落到混着深色底色的抗锯齿像素上；
     * 浮层的边框 / 内层底色都比底下的页面和投影亮，边缘 2px 内也不会有文字，取最亮的即得浮层自己的颜色 */
    let q = at2(sxp, syp), best = -1;
    for (let yy = Math.max(0, syp - 2); yy <= Math.min(h - 1, syp + 2); yy++) for (let xx = Math.max(0, sxp - 2); xx <= Math.min(w - 1, sxp + 2); xx++) {
      const k = at2(xx, yy), lum = src[k] + src[k + 1] + src[k + 2];
      if (lum > best) { best = lum; q = k; }
    }
    const o = at2(x, y);
    px[o] = src[q]; px[o + 1] = src[q + 1]; px[o + 2] = src[q + 2]; px[o + 3] = 255;
    replaced++;
  }
  writePng(out, w, h, px); console.log(JSON.stringify({ out, w, h, crop: c, radius: R, replaced }));
} else if (cmd === "band") {
  /* node pngedge.cjs band <in.png> <n> [lum]：四条外边带（各 n 像素宽）里亮度超过 lum 的像素数——找边距里有没有文字 */
  const n = Number(process.argv[4]), TH = Number(process.argv[5] || 90), b = { top: 0, bottom: 0, left: 0, right: 0 };
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const r = ring(x, y);
    if (r >= n) continue;
    const o = at(x, y);
    if (img.px[o] + img.px[o + 1] + img.px[o + 2] > TH * 3) { if (y < n) b.top++; else if (y >= img.h - n) b.bottom++; else if (x < n) b.left++; else b.right++; if (!b.pts) b.pts = []; if (b.pts.length < 12) b.pts.push([x, y, img.px[o], img.px[o + 1], img.px[o + 2]]); }
  }
  console.log(JSON.stringify({ file: inp.split("/").pop(), w: img.w, h: img.h, n, ...b }));
} else if (cmd === "enh") {
  /* node pngedge.cjs enh <in.png> <x> <y> <w> <h> <scale> <k> <out.png>：取一块放大并做对比度增强（看半透明面板底下透了什么） */
  const [x0, y0, w, h, sc, k] = process.argv.slice(4, 10).map(Number), out = process.argv[10];
  let mn = [255, 255, 255], mx = [0, 0, 0];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const o = at(x, y); for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], img.px[o + c]); mx[c] = Math.max(mx[c], img.px[o + c]); } }
  const W = w * sc, H = h * sc, px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const si = at(x0 + (x / sc | 0), y0 + (y / sc | 0)), di = (y * W + x) * 4; for (let c = 0; c < 3; c++) px[di + c] = Math.max(0, Math.min(255, Math.round(k * (img.px[si + c] - mn[c])))); px[di + 3] = 255; }
  writePng(out, W, H, px); console.log(JSON.stringify({ out, w: W, h: H, min: mn, max: mx }));
} else throw new Error("usage: scan|zoom|clamp|where|round|edge|band|enh");
