/* 02-image.cjs（D）——图集头部解析与真实解码二次确认。零依赖（nativeImage 经参数注入）。
 * 合同 §8：WebP（RIFF/WEBP、VP8/VP8L/VP8X，VP8X 动画位拒绝）、PNG（IHDR，acTL/APNG 拒绝）；
 * 只认 1536×1872（V1）/ 1536×2288（V2）；魔数 ↔ 扩展名必须一致；PNG 由 Electron
 * nativeImage.createFromBuffer 二次确认尺寸（替身注入，普通 Node 测试可跑）；WebP 不在 nativeImage 的
 * 支持范围（只有 PNG/JPEG，v554 真机验收：对画廊图集直接抛错），真实解码走 petImageVerifyReal 交给
 * 请求方可信渲染进程的 Chromium 解码器。依赖 00-parse 的 petErr。 */

const PET_IMAGE_LIMITS = {
  maxBytes: 16 * 1024 * 1024,
  width: 1536,
  heights: [1872, 2288],
};

function petImageBad(detail) { return petErr("bad_image", detail); }

function petImageU16le(b, o) { return b[o] | (b[o + 1] << 8); }
function petImageU24le(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function petImageU32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

function petImageFourcc(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

/* WebP（RFC 9649）：RIFF 容器遍历。尺寸取自 VP8X 画布（canvas-1，24 位）、VP8 关键帧（14 位原值，
 * RFC 6386 §9.1 不减一）或 VP8L（14 位 minus-one）。动画一律拒绝：VP8X 的 Animation 位是 0x02——
 * 0x10 是 Alpha 位（第一轮审查 J-R1-MAIN-02：此前把透明位当动画位，合法透明静态图集被误拒、动态图
 * 反被放行；测试里手工伪造的缓冲区与实现犯了镜像错误），且见到 VP8X 后继续遍历，任何 ANIM / ANMF
 * chunk 都拒绝。保留位（0xC0 / 0x01）非零同样拒绝。 */
function petImageWebpHeader(buf) {
  if (buf.length < 21) throw petImageBad("webp too small");   // RIFF 头 12 + chunk 头 8 + 最短 payload
  if (petImageFourcc(buf, 0) !== "RIFF" || petImageFourcc(buf, 8) !== "WEBP") throw petImageBad("webp magic");
  if (petImageU32leRiff(buf, 4) !== buf.length - 8) throw petImageBad("riff size mismatch");
  let pos = 12, dims = null, sawImage = false;
  while (pos + 8 <= buf.length) {
    const fourcc = petImageFourcc(buf, pos);
    const size = petImageU32leRiff(buf, pos + 4);
    if (pos + 8 + size > buf.length) throw petImageBad("riff chunk out of range");
    const p = pos + 8;   // payload 起点
    if (fourcc === "ANIM" || fourcc === "ANMF") throw petErr("animated_image", "webp " + fourcc + " chunk");
    if (fourcc === "VP8X") {
      if (dims) throw petImageBad("duplicate image header chunk");
      if (size < 10) throw petImageBad("vp8x too small");
      const flags = buf[p];
      if (flags & 0x02) throw petErr("animated_image", "vp8x animation flag");
      if (flags & 0xC1) throw petImageBad("vp8x reserved flags");
      dims = { width: petImageU24le(buf, p + 4) + 1, height: petImageU24le(buf, p + 7) + 1 };
    } else if (fourcc === "VP8 " || fourcc === "VP8L") {
      if (sawImage) throw petImageBad("multiple image chunks");
      sawImage = true;
      let d;
      if (fourcc === "VP8 ") {
        if (size < 10 || (buf[p] & 1) !== 0) throw petImageBad("vp8 not keyframe");
        if (buf[p + 3] !== 0x9d || buf[p + 4] !== 0x01 || buf[p + 5] !== 0x2a) throw petImageBad("vp8 sync");
        d = { width: petImageU16le(buf, p + 6) & 0x3FFF, height: petImageU16le(buf, p + 8) & 0x3FFF };
      } else {
        if (size < 5 || buf[p] !== 0x2f) throw petImageBad("vp8l signature");
        const b0 = petImageU16le(buf, p + 1);
        const b1 = petImageU16le(buf, p + 3);
        d = { width: (b0 & 0x3FFF) + 1, height: ((b1 & 0x0FFF) << 2 | (b0 >>> 14)) + 1 };
      }
      if (!dims) dims = d;   // 简单格式：图像块自带尺寸；扩展格式以 VP8X 画布为准
    }
    pos += 8 + size + (size & 1);   // RIFF 奇数长度补齐字节
  }
  if (!dims || !sawImage) throw petImageBad("no vp chunk");
  return dims;
}

function petImageU32leRiff(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

/* PNG：签名 + IHDR 尺寸 + acTL（APNG）拒绝。 */
function petImagePngHeader(buf) {
  if (buf.length < 33) throw petImageBad("png too small");
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) { if (buf[i] !== sig[i]) throw petImageBad("png magic"); }
  if (petImageFourcc(buf, 12) !== "IHDR") throw petImageBad("first chunk not IHDR");
  const width = petImageU32be(buf, 16);
  const height = petImageU32be(buf, 20);
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = petImageU32be(buf, pos);
    const type = petImageFourcc(buf, pos + 4);
    if (pos + 12 + len > buf.length) throw petImageBad("png chunk out of range");
    if (type === "acTL") throw petErr("animated_image", "png apng actl");
    if (type === "IEND") break;
    pos += 12 + len;
  }
  return { width, height };
}

/* 头部解析入口：buf + 声明扩展名（"webp"|"png"）→ { format, mime, width, height }。
 * 魔数与扩展名不符、尺寸不在两种合法值内、动画图一律拒绝。 */
function petImageParseHeader(buf, ext) {
  if (!Buffer.isBuffer(buf)) throw petImageBad("not a buffer");
  if (buf.length > PET_IMAGE_LIMITS.maxBytes) throw petImageBad("too large");
  const isWebp = buf.length >= 12 && petImageFourcc(buf, 0) === "RIFF" && petImageFourcc(buf, 8) === "WEBP";
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isWebp && !isPng) throw petImageBad("magic");
  const extNorm = ext === "webp" || ext === "png" ? ext : "";
  if (!extNorm) throw petImageBad("extension");
  if (isWebp && extNorm !== "webp") throw petImageBad("extension mismatch");
  if (isPng && extNorm !== "png") throw petImageBad("extension mismatch");
  const dims = isWebp ? petImageWebpHeader(buf) : petImagePngHeader(buf);
  if (dims.width !== PET_IMAGE_LIMITS.width || PET_IMAGE_LIMITS.heights.indexOf(dims.height) < 0) {
    throw petImageBad("dims " + dims.width + "x" + dims.height);
  }
  return { format: extNorm, mime: extNorm === "webp" ? "image/webp" : "image/png", width: dims.width, height: dims.height };
}

/* 校验入口：头部解析 + 声明尺寸（provider 记录/manifest）对账 + Electron nativeImage 解码确认。
 * dims = {width, height}（可 null：仅做白名单校验）；nativeImage = { createFromBuffer } 或 null。 */
function petImageVerify(buf, ext, dims, nativeImage) {
  const head = petImageParseHeader(buf, ext);
  if (dims && (head.width !== dims.width || head.height !== dims.height)) {
    throw petImageBad("declared dims " + dims.width + "x" + dims.height);
  }
  if (nativeImage && typeof nativeImage.createFromBuffer === "function") {
    let img;
    try { img = nativeImage.createFromBuffer(buf); } catch (e) { throw petImageBad("decode"); }
    if (!img || img.isEmpty()) throw petImageBad("decode");
    const size = img.getSize();
    if (!size || size.width !== head.width || size.height !== head.height) throw petImageBad("decoder dims mismatch");
  }
  return head;
}

/* 服务层用的真实解码入口（返回 Promise<head>）。WebP：头部与声明尺寸先在本进程过，再交
 * decodeInRenderer(buf, "image/webp") → Promise<{width,height}>（Chromium 解码器）对账宽高；
 * 解码器缺席（测试替身 / 无 executeJavaScript 的调用方）时退回 nativeImage——替身能解，真实
 * Electron 会判 bad_image "decode"（fail-closed，不静默放行）。PNG 与其它情况沿用同步的
 * petImageVerify。第 4 参可以是旧形状的 nativeImage，也可以是 {nativeImage, decodeInRenderer}。 */
function petImageVerifyReal(buf, ext, dims, opts) {
  const o = opts && typeof opts === "object" && typeof opts.createFromBuffer !== "function" ? opts : { nativeImage: opts || null };
  const decode = typeof o.decodeInRenderer === "function" ? o.decodeInRenderer : null;
  if (ext !== "webp" || !decode) {
    return Promise.resolve().then(function () { return petImageVerify(buf, ext, dims, o.nativeImage); });
  }
  let head;
  try { head = petImageVerify(buf, ext, dims, null); } catch (e) { return Promise.reject(e); }
  return Promise.resolve().then(function () { return decode(buf, "image/webp"); }).then(function (r) {
    if (!r || r.width !== head.width || r.height !== head.height) throw petImageBad("decoder dims mismatch");
    return head;
  }, function () { throw petImageBad("decode"); });
}
