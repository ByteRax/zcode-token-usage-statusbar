#!/usr/bin/env node
/* pngcrop.cjs —— 只依赖 Node 标准库的 PNG 行裁剪 / 放大工具（8 位 RGB / RGBA、非隔行）。
 *   node pngcrop.cjs tail <in.png> <rows> <scale> <out.png>   取底部 rows 行，放大 scale 倍（最近邻），用于检查边缘
 *   node pngcrop.cjs cut-bottom <in.png> <rows> <out.png>     裁掉底部 rows 行 */
"use strict";
const fs = require("fs"), zlib = require("zlib");
function readPng(file) {
  const b = fs.readFileSync(file);
  let p = 8, w = 0, h = 0, ct = 0, bd = 0, idat = [], plte = null, trns = null;
  while (p < b.length) {
    const len = b.readUInt32BE(p), type = b.toString("latin1", p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; if (data[12]) throw new Error("interlaced PNG unsupported"); }
    else if (type === "IDAT") idat.push(data);
    else if (type === "PLTE") plte = Buffer.from(data);
    else if (type === "tRNS") trns = Buffer.from(data);
    p += 12 + len;
    if (type === "IEND") break;
  }
  if (bd !== 8) throw new Error("bit depth " + bd + " unsupported");
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 3 ? 1 : ct === 0 ? 1 : (ct === 4 ? 2 : -1);
  if (bpp < 0) throw new Error("colour type " + ct + " unsupported");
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
      if (ct === 6 || ct === 2) { px[o] = line[s]; px[o + 1] = line[s + 1]; px[o + 2] = line[s + 2]; px[o + 3] = ct === 6 ? line[s + 3] : 255; }
      else if (ct === 0 || ct === 4) { px[o] = px[o + 1] = px[o + 2] = line[s]; px[o + 3] = ct === 4 ? line[s + 1] : 255; }
      else { const i = line[s]; px[o] = plte[i * 3]; px[o + 1] = plte[i * 3 + 1]; px[o + 2] = plte[i * 3 + 2]; px[o + 3] = trns && i < trns.length ? trns[i] : 255; }
    }
    prev = line;
  }
  return { w, h, px };
}
function writePng(file, w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
let CRC = null;
function crc32(buf) {
  if (!CRC) { CRC = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; } }
  let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return c ^ -1;
}
const [cmd, inp, nStr, a, out] = process.argv.slice(2);
const img = readPng(inp), n = Number(nStr);
if (cmd === "cut-bottom") { const h2 = img.h - n; writePng(out, img.w, h2, img.px.subarray(0, img.w * h2 * 4)); console.log(JSON.stringify({ w: img.w, h: img.h, croppedTo: h2, out })); }
else if (cmd === "tail") {
  const sc = Number(a), y0 = Math.max(0, img.h - n), rows = img.h - y0, W = img.w * sc, H = rows * sc, px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const si = ((y0 + (y / sc | 0)) * img.w + (x / sc | 0)) * 4, di = (y * W + x) * 4; px[di] = img.px[si]; px[di + 1] = img.px[si + 1]; px[di + 2] = img.px[si + 2]; px[di + 3] = 255; }
  writePng(out, W, H, px); console.log(JSON.stringify({ w: img.w, h: img.h, rows, scale: sc, out }));
} else throw new Error("usage: tail|cut-bottom");
