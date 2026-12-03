/* pet-image.test.cjs（D）——02-image.cjs：手工构造最小 WebP/PNG 头（无真实图集；真图解码
 * 由 B 的合成夹具在集成阶段覆盖，nativeImage 注入替身）。零依赖、零联网。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary({ slices: ["00-parse.cjs", "02-image.cjs"] });
const parseHeader = pet.petImageParseHeader;
const verify = pet.petImageVerify;

/* RIFF/WEBP + VP8X chunk（flags bit4 = ANIM） */
function webpVp8x(width, height, flags) {
  const payload = Buffer.alloc(10);
  payload[0] = flags || 0;                     // RFC 9649：0x20 ICC / 0x10 Alpha / 0x08 EXIF / 0x04 XMP / 0x02 Animation / 0x01 Rsv
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);
  const bits = (width - 1) + ((height - 1) * 16384);
  const img = Buffer.from([0x2f, bits & 0xFF, (bits >>> 8) & 0xFF, (bits >>> 16) & 0xFF, (bits >>> 24) & 0xFF]);
  return riff([["VP8X", payload], ["VP8L", img]]);   // 扩展格式必带图像块；只有 VP8X 的文件不完整
}

function riff(chunks) {
  const body = [Buffer.from("WEBP", "latin1")];
  let size = 4;
  for (const [fourcc, payload] of chunks) {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, "latin1");
    head.writeUInt32LE(payload.length, 4);
    body.push(head, payload);
    if (payload.length & 1) body.push(Buffer.alloc(1));
    size += 8 + payload.length + (payload.length & 1);
  }
  const out = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4)].concat(body));
  out.writeUInt32LE(size, 4);
  return out;
}

/* VP8L：14bit w-1 / h-1 位域 */
function webpVp8l(width, height) {
  const bits = (width - 1) + ((height - 1) * 16384);   // 14bit << 14
  const payload = Buffer.from([0x2f, bits & 0xFF, (bits >>> 8) & 0xFF, (bits >>> 16) & 0xFF, (bits >>> 24) & 0xFF]);
  return riff([["VP8L", payload]]);
}

/* VP8 keyframe：frame tag（bit0=0）+ sync 9d 01 2a + 14bit 尺寸 */
function webpVp8(width, height) {
  const payload = Buffer.alloc(10);
  payload.writeUIntLE(0x002A0000, 0, 3);   // frame tag 3 字节，bit0=0（keyframe），首分区无关
  payload[3] = 0x9d; payload[4] = 0x01; payload[5] = 0x2a;
  payload.writeUInt16LE(width, 6);      // 14 位原值（RFC 6386 §9.1）；此前写成 width-1 与实现犯了镜像错误
  payload.writeUInt16LE(height, 8);
  return riff([["VP8 ", payload]]);
}

/* PNG：签名 + IHDR（+ 可选 acTL APNG + IEND） */
function png(width, height, opts) {
  opts = opts || {};
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;   // 8bit RGBA
  const chunks = [chunk("IHDR", ihdr)];
  if (opts.apng) chunks.push(chunk("acTL", Buffer.alloc(8)));
  chunks.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])].concat(chunks));
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  return out;
}

function codeOf(fn) {
  try { fn(); } catch (e) { return e && e.code; }
  return null;
}

const goodImage = { createFromBuffer: (buf) => ({ isEmpty: () => false, getSize: () => ({ width: 1536, height: 1872 }) }) };

test("webp vp8x still frame at both legal sizes parses", () => {
  assert.deepStrictEqual(parseHeader(webpVp8x(1536, 1872), "webp"), { format: "webp", mime: "image/webp", width: 1536, height: 1872 });
  assert.strictEqual(parseHeader(webpVp8x(1536, 2288), "webp").height, 2288);
});

test("webp vp8x animation flag (0x02) is rejected; alpha (0x10) / exif / xmp / icc are fine; reserved bits rejected", () => {
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 1872, 0x02), "webp")), "animated_image");
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 1872, 0x12), "webp")), "animated_image");
  for (const ok of [0x00, 0x10, 0x08, 0x04, 0x20, 0x3C]) {
    assert.strictEqual(parseHeader(webpVp8x(1536, 1872, ok), "webp").width, 1536, "flags " + ok.toString(16));
  }
  for (const bad of [0x01, 0x40, 0x80, 0xC0]) {
    assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 1872, bad), "webp")), "bad_image", "reserved flags " + bad.toString(16));
  }
});

/* 真实编码字节（Pillow 生成，见 webp-samples.json）：手工伪造缓冲区曾与实现犯同样的错而假绿 */
const REAL = JSON.parse(require("node:fs").readFileSync(require("node:path").join(__dirname, "fixtures", "pet-gallery", "webp-samples.json"), "utf8")).samples;
const realBuf = (name) => {
  const s = REAL[name];
  const buf = Buffer.from(s.b64, "base64");
  assert.strictEqual(buf.length, s.bytes, name + " bytes");
  assert.strictEqual(require("node:crypto").createHash("sha256").update(buf).digest("hex"), s.sha256, name + " sha256");
  return buf;
};
test("real Pillow WebP: lossless alpha, lossy alpha (VP8X 0x10 + ALPH + VP8) and opaque lossy all parse at contract dims", () => {
  assert.deepStrictEqual(parseHeader(realBuf("vp8l-alpha-lossless-v1"), "webp"), { format: "webp", mime: "image/webp", width: 1536, height: 1872 });
  assert.deepStrictEqual(parseHeader(realBuf("vp8x-alph-vp8-lossy-v2"), "webp"), { format: "webp", mime: "image/webp", width: 1536, height: 2288 });
  assert.deepStrictEqual(parseHeader(realBuf("vp8-opaque-lossy-v1"), "webp"), { format: "webp", mime: "image/webp", width: 1536, height: 1872 });
});
test("real Pillow animated WebP (VP8X 0x12 + ANIM + ANMF) is rejected as animated_image", () => {
  assert.strictEqual(codeOf(() => parseHeader(realBuf("animated-2frame-v1"), "webp")), "animated_image");
});

test("webp vp8l and vp8 headers parse", () => {
  assert.strictEqual(parseHeader(webpVp8l(1536, 1872), "webp").height, 1872);
  assert.strictEqual(parseHeader(webpVp8(1536, 2288), "webp").height, 2288);
});

test("webp with illegal dimensions is rejected", () => {
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 2000), "webp")), "bad_image");
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1024, 1872), "webp")), "bad_image");
});

test("png parses; apng (acTL) is rejected as animated_image", () => {
  assert.deepStrictEqual(parseHeader(png(1536, 2288), "png"), { format: "png", mime: "image/png", width: 1536, height: 2288 });
  assert.strictEqual(codeOf(() => parseHeader(png(1536, 1872, { apng: true }), "png")), "animated_image");
});

test("magic must match declared extension", () => {
  assert.strictEqual(codeOf(() => parseHeader(png(1536, 1872), "webp")), "bad_image");
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 1872), "png")), "bad_image");
  assert.strictEqual(codeOf(() => parseHeader(Buffer.from("not an image at all!!"), "webp")), "bad_image");
  assert.strictEqual(codeOf(() => parseHeader(webpVp8x(1536, 1872), "jpg")), "bad_image");
});

test("truncated/lying RIFF size is rejected", () => {
  const buf = webpVp8x(1536, 1872);
  buf.writeUInt32LE(buf.length - 7, 4);
  assert.strictEqual(codeOf(() => parseHeader(buf, "webp")), "bad_image");
});

test("oversized buffers and non-buffers are rejected", () => {
  assert.strictEqual(codeOf(() => parseHeader("nope", "webp")), "bad_image");
});

test("verify reconciles declared dims", () => {
  assert.strictEqual(verify(webpVp8x(1536, 1872), "webp", { width: 1536, height: 1872 }, null).height, 1872);
  assert.strictEqual(codeOf(() => verify(webpVp8x(1536, 1872), "webp", { width: 1536, height: 2288 }, null)), "bad_image");
  assert.strictEqual(codeOf(() => verify(webpVp8x(1536, 1872), "webp", null, null)), null);
});

test("verify with injected nativeImage confirms decode and dims", () => {
  assert.strictEqual(verify(webpVp8x(1536, 1872), "webp", null, goodImage).format, "webp");
  const empty = { createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) };
  assert.strictEqual(codeOf(() => verify(webpVp8x(1536, 1872), "webp", null, empty)), "bad_image");
  const wrongSize = { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 512, height: 512 }) }) };
  assert.strictEqual(codeOf(() => verify(webpVp8x(1536, 1872), "webp", null, wrongSize)), "bad_image");
  const broken = { createFromBuffer: () => { throw new Error("decoder exploded"); } };
  assert.strictEqual(codeOf(() => verify(webpVp8x(1536, 1872), "webp", null, broken)), "bad_image");
});

/* v554 真机验收：Electron nativeImage 只解 PNG/JPEG，对画廊 WebP 图集直接抛错（两画廊的宠物都装不进去）。
 * 真实解码改交请求方可信渲染进程的 Chromium 解码器；这里锁 verifyReal 的分流与 fail-closed 语义。 */
const verifyReal = pet.petImageVerifyReal;
test("verifyReal: WebP is confirmed by the renderer decoder and must agree with the header", async () => {
  const dec = async (buf, mime) => { assert.strictEqual(mime, "image/webp"); assert.ok(Buffer.isBuffer(buf)); return { width: 1536, height: 2288 }; };
  assert.strictEqual((await verifyReal(webpVp8x(1536, 2288), "webp", null, { decodeInRenderer: dec })).format, "webp");
  await assert.rejects(verifyReal(webpVp8x(1536, 2288), "webp", null, { decodeInRenderer: async () => ({ width: 1536, height: 1872 }) }),
    (e) => e.code === "bad_image" && e.detail === "decoder dims mismatch");
  await assert.rejects(verifyReal(webpVp8x(1536, 2288), "webp", null, { decodeInRenderer: async () => { throw new Error("window gone"); } }), (e) => e.code === "bad_image");
  await assert.rejects(verifyReal(webpVp8x(1536, 2288), "webp", null, { decodeInRenderer: async () => null }), (e) => e.code === "bad_image");
  // 头部 / 声明尺寸先在本进程过：不过就不碰解码器
  let called = 0;
  await assert.rejects(verifyReal(webpVp8x(1536, 1872), "webp", { width: 1536, height: 2288 }, { decodeInRenderer: async () => { called++; return { width: 1536, height: 2288 }; } }),
    (e) => e.code === "bad_image");
  assert.strictEqual(called, 0);
  await assert.rejects(verifyReal(webpVp8x(1536, 1000), "webp", null, { decodeInRenderer: async () => { called++; return { width: 1536, height: 1000 }; } }), (e) => e.code === "bad_image");
  assert.strictEqual(called, 0, "non-contract size never reaches the renderer");
  // 没有解码器 → 退回 nativeImage：真实 Electron 对 WebP 抛错即 bad_image（不静默放行）；替身能解则通过
  await assert.rejects(verifyReal(webpVp8x(1536, 2288), "webp", null, { nativeImage: { createFromBuffer: () => { throw new Error("webp unsupported"); } } }), (e) => e.code === "bad_image");
  assert.strictEqual((await verifyReal(webpVp8x(1536, 1872), "webp", null, { nativeImage: goodImage })).format, "webp");
  // 旧形状的第 4 参（直接传 nativeImage）照旧
  assert.strictEqual((await verifyReal(webpVp8x(1536, 1872), "webp", null, goodImage)).format, "webp");
  // PNG 不走渲染端解码器
  let pngCalled = 0;
  assert.strictEqual((await verifyReal(png(1536, 1872), "png", null, { nativeImage: goodImage, decodeInRenderer: async () => { pngCalled++; return { width: 1, height: 1 }; } })).format, "png");
  assert.strictEqual(pngCalled, 0);
});

test("extended WebP without an image chunk, or with two image chunks, is rejected", () => {
  const onlyVp8x = riff([["VP8X", (() => { const b = Buffer.alloc(10); b.writeUIntLE(1535, 4, 3); b.writeUIntLE(1871, 7, 3); return b; })()]]);
  assert.strictEqual(codeOf(() => parseHeader(onlyVp8x, "webp")), "bad_image");
  const two = riff([["VP8L", Buffer.from([0x2f, 255, 255, 255, 255, 0])], ["VP8 ", webpVp8(1536, 1872).slice(20, 30)]]);
  assert.strictEqual(codeOf(() => parseHeader(two, "webp")), "bad_image");
});
