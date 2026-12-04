/* pet-zip.test.cjs（D）——01-zip.cjs 的对抗测试：全部恶意 ZIP 用例在测试内手工构造二进制，
 * 零依赖、零联网（合同 §11.7；A04 ZIP 相关项）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const zlib = require("zlib");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary({ slices: ["00-parse.cjs", "01-zip.cjs"] });
const petZipRead = pet.petZipRead;
const crc32 = pet.petZipCrc32;

const MANIFEST_OK = Buffer.from('{"id":"test-pet","displayName":"Test Pet","spritesheetPath":"spritesheet.webp","spriteVersionNumber":1}', "utf8");
const ATLAS_OK = Buffer.alloc(64, 7);

/* 极简 ZIP 构造器：entries = [{name, data, method, flags, extAttr, crc?, usize?, csize?,
 * descCrc/descCsize/descUsize?, localName?}]；opts = {comment, zip64Locator, cdOffset?, cdSize?,
 * totalEntries?}。任何字段不填都按合法值生成。 */
function buildZip(entries, opts) {
  opts = opts || {};
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = e.localName !== undefined ? e.localName : e.name;
    const nameBuf = Buffer.from(name, "latin1");
    const method = e.method || 0;
    let data = e.data;
    let crc;
    let csize;
    let usize;
    if (method === 8) {
      const c = zlib.deflateRawSync(data);
      crc = crc32(data);
      usize = data.length;
      csize = c.length;
      data = c;
    } else {
      crc = e.crc !== undefined ? e.crc : crc32(data);
      csize = e.csize !== undefined ? e.csize : data.length;
      usize = e.usize !== undefined ? e.usize : data.length;
    }
    const flags = e.flags || 0;
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(flags & 8 ? 0 : crc, 14);
    lh.writeUInt32LE(flags & 8 ? 0 : csize, 18);
    lh.writeUInt32LE(flags & 8 ? 0 : usize, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    parts.push(lh, data);
    let extraLen = 0;
    if (flags & 8) {
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(e.descCrc !== undefined ? e.descCrc : crc, 4);
      d.writeUInt32LE(e.descCsize !== undefined ? e.descCsize : csize, 8);
      d.writeUInt32LE(e.descUsize !== undefined ? e.descUsize : usize, 12);
      parts.push(d);
      extraLen = 16;
    }
    const ce = Buffer.alloc(46 + nameBuf.length);
    ce.writeUInt32LE(0x02014b50, 0);
    ce.writeUInt16LE(0x031e, 4);
    ce.writeUInt16LE(20, 6);
    ce.writeUInt16LE(flags, 8);
    ce.writeUInt16LE(method, 10);
    ce.writeUInt32LE(e.declaredCrc !== undefined ? e.declaredCrc : crc, 16);
    ce.writeUInt32LE(e.declaredCsize !== undefined ? e.declaredCsize : csize, 20);
    ce.writeUInt32LE(e.declaredUsize !== undefined ? e.declaredUsize : usize, 24);
    ce.writeUInt16LE(nameBuf.length, 28);
    ce.writeUInt32LE(e.extAttr !== undefined ? e.extAttr : 0, 38);
    ce.writeUInt32LE(offset, 42);
    nameBuf.copy(ce, 46);
    centrals.push(ce);
    offset += lh.length + data.length + extraLen;
  }
  const cdStart = offset;
  const cd = Buffer.concat(centrals);
  parts.push(cd);
  const total = opts.totalEntries !== undefined ? opts.totalEntries : entries.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(total & 0xFFFF, 8);
  eocd.writeUInt16LE(total & 0xFFFF, 10);
  eocd.writeUInt32LE(opts.cdSize !== undefined ? opts.cdSize : cd.length, 12);
  eocd.writeUInt32LE(opts.cdOffset !== undefined ? opts.cdOffset : cdStart, 16);
  eocd.writeUInt16LE(opts.comment ? opts.comment.length : 0, 20);
  parts.push(eocd);
  if (opts.comment) parts.push(Buffer.from(opts.comment, "latin1"));
  if (opts.zip64Locator) {
    const z = Buffer.alloc(20);
    z.writeUInt32LE(0x07064b50, 0);
    parts.push(z);
  }
  return Buffer.concat(parts);
}

function rootEntries(overrides) {
  const mk = (name, data, extra) => Object.assign({ name, data }, extra || {});
  const a = mk("pet.json", MANIFEST_OK, overrides && overrides.manifest);
  const b = mk("spritesheet.webp", ATLAS_OK, overrides && overrides.atlas);
  const list = [a, b];
  if (overrides && overrides.prepend) return overrides.prepend.concat(list);
  if (overrides && overrides.append) return list.concat(overrides.append);
  return list;
}

function codeOf(fn) {
  try {
    fn();
  } catch (e) {
    return e && e.code;
  }
  return null;
}

test("root layout with webp atlas extracts both files", () => {
  const out = petZipRead(buildZip(rootEntries()));
  assert.strictEqual(out.manifestName, "pet.json");
  assert.strictEqual(out.manifestText, MANIFEST_OK.toString("utf8"));
  assert.strictEqual(out.atlasExt, "webp");
  assert.ok(out.atlas.equals(ATLAS_OK));
});

test("root layout with png atlas is accepted", () => {
  const entries = [{ name: "pet.json", data: MANIFEST_OK }, { name: "spritesheet.png", data: ATLAS_OK }];
  const out = petZipRead(buildZip(entries));
  assert.strictEqual(out.atlasExt, "png");
  assert.strictEqual(out.atlasName, "spritesheet.png");
});

test("single top-level directory layout is accepted (with and without dir entry)", () => {
  const withDir = buildZip([
    { name: "pkg/", data: Buffer.alloc(0) },
    { name: "pkg/pet.json", data: MANIFEST_OK },
    { name: "pkg/spritesheet.webp", data: ATLAS_OK },
  ]);
  const out = petZipRead(withDir);
  assert.strictEqual(out.manifestName, "pkg/pet.json");
  assert.strictEqual(out.atlasExt, "webp");
  const noDir = buildZip([
    { name: "pkg/pet.json", data: MANIFEST_OK },
    { name: "pkg/spritesheet.webp", data: ATLAS_OK },
  ]);
  assert.strictEqual(petZipRead(noDir).manifestName, "pkg/pet.json");
});

/* issue #672 回归：petdex 官方 ZIP（macOS 打包上传）带 __MACOSX/ 前缀的 AppleDouble 资源叉
 * 残留条目——布局裁决按前缀忽略（目录与文件都算、不区分大小写）、永不提取；其余多余条目
 * 照旧拒绝，结构校验（加密位等）仍先于布局裁决整包拒绝。 */
const APPLEDOUBLE_BLOB = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]);

test("accepts AppleDouble __MACOSX entries in root layout (ignored, never extracted)", () => {
  const out = petZipRead(buildZip(rootEntries({
    append: [
      { name: "__MACOSX/", data: Buffer.alloc(0) },
      { name: "__MACOSX/._pet.json", data: APPLEDOUBLE_BLOB },
      { name: "__MACOSX/._spritesheet.webp", data: APPLEDOUBLE_BLOB, method: 8 },
    ],
  })));
  assert.strictEqual(out.manifestName, "pet.json");
  assert.strictEqual(out.manifestText, MANIFEST_OK.toString("utf8"));
  assert.strictEqual(out.atlasName, "spritesheet.webp");
  assert.strictEqual(out.atlasExt, "webp");
  assert.ok(out.atlas.equals(ATLAS_OK));
});

test("accepts AppleDouble __MACOSX entries in single top-level directory layout", () => {
  const out = petZipRead(buildZip([
    { name: "pkg/", data: Buffer.alloc(0) },
    { name: "pkg/pet.json", data: MANIFEST_OK },
    { name: "pkg/spritesheet.webp", data: ATLAS_OK },
    { name: "__MACOSX/", data: Buffer.alloc(0) },
    { name: "__MACOSX/._pet.json", data: APPLEDOUBLE_BLOB },
    { name: "__MACOSX/._spritesheet.webp", data: APPLEDOUBLE_BLOB, method: 8 },
  ]));
  assert.strictEqual(out.manifestName, "pkg/pet.json");
  assert.strictEqual(out.atlasExt, "webp");
  assert.ok(out.atlas.equals(ATLAS_OK));
});

test("rejects when only __MACOSX/._pet.json exists without a real pet.json", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip([
    { name: "__MACOSX/._pet.json", data: APPLEDOUBLE_BLOB },
    { name: "spritesheet.webp", data: ATLAS_OK },
  ]))), "bad_zip");
});

test("still rejects extra unrelated top-level files alongside __MACOSX entries", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [
      { name: "__MACOSX/", data: Buffer.alloc(0) },
      { name: "__MACOSX/._pet.json", data: APPLEDOUBLE_BLOB },
      { name: "readme.txt", data: Buffer.from("x") },
    ],
  })))), "bad_zip");
});

test("rejects a plain top-level file named __MACOSX (no trailing slash)", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [{ name: "__MACOSX", data: Buffer.from("x") }],
  })))), "bad_zip");
});

test("ignores __macosx prefix variants case-insensitively", () => {
  const lower = petZipRead(buildZip(rootEntries({
    append: [{ name: "__macosx/._x", data: APPLEDOUBLE_BLOB }],
  })));
  assert.strictEqual(lower.manifestName, "pet.json");
  const mixed = petZipRead(buildZip(rootEntries({
    append: [
      { name: "__MacOSX/", data: Buffer.alloc(0) },
      { name: "__macOSX/._x", data: APPLEDOUBLE_BLOB, method: 8 },
    ],
  })));
  assert.strictEqual(mixed.manifestName, "pet.json");
  assert.strictEqual(mixed.atlasExt, "webp");
});

test("rejects encrypted __MACOSX entries (structural validation before layout ignore)", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [{ name: "__MACOSX/._pet.json", data: APPLEDOUBLE_BLOB, flags: 1 }],
  })))), "bad_zip");
});

test("rejects extra files beyond the two expected entries", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [{ name: "extra.txt", data: Buffer.from("x") }],
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    prepend: [{ name: "readme.md", data: Buffer.from("x") }],
  })))), "bad_zip");
});

test("rejects multiple top-level directories and mixed root+dir layouts", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip([
    { name: "a/pet.json", data: MANIFEST_OK },
    { name: "b/spritesheet.webp", data: ATLAS_OK },
  ]))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip([
    { name: "pet.json", data: MANIFEST_OK },
    { name: "d/spritesheet.webp", data: ATLAS_OK },
  ]))), "bad_zip");
});

test("rejects unexpected directory entries in dir layout and any dir entry in root layout", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip([
    { name: "pkg/", data: Buffer.alloc(0) },
    { name: "other/", data: Buffer.alloc(0) },
    { name: "pkg/pet.json", data: MANIFEST_OK },
    { name: "pkg/spritesheet.webp", data: ATLAS_OK },
  ]))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [{ name: "zz/", data: Buffer.alloc(0) }],
  })))), "bad_zip");
});

test("rejects encrypted flag", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { flags: 1 },
  })))), "bad_zip");
});

test("rejects zip64 locator and 0xFFFFFFFF sentinel fields", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries(), { zip64Locator: true }))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries(), { cdOffset: 0xFFFFFFFF }))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries(), { totalEntries: 0xFFFF }))), "bad_zip");
});

test("rejects more than 128 entries", () => {
  const many = [];
  for (let i = 0; i < 129; i++) many.push({ name: "d" + i + "/", data: Buffer.alloc(0) });
  assert.strictEqual(codeOf(() => petZipRead(buildZip(many))), "bad_zip");
});

test("rejects duplicate names and casefold collisions", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    append: [{ name: "pet.json", data: MANIFEST_OK }],
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip([
    { name: "Foo/", data: Buffer.alloc(0) },
    { name: "foo/", data: Buffer.alloc(0) },
    { name: "Foo/pet.json", data: MANIFEST_OK },
    { name: "foo/spritesheet.webp", data: ATLAS_OK },
  ]))), "bad_zip");
});

test("rejects symlink and device entry types via external attributes", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { extAttr: 0xA1FF0000 },   // S_IFLNK | 0777
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { extAttr: 0x26440000 },      // S_IFCHR | 0644
  })))), "bad_zip");
});

test("rejects crc mismatch", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { crc: 0xDEADBEEF },
  })))), "bad_zip");
});

test("rejects data descriptor inconsistent with central directory", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { flags: 8, descCrc: 0x12345678 },
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { flags: 8, descCsize: 1 },
  })))), "bad_zip");
});

test("rejects local header name mismatch", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { localName: "evil.json" },
  })))), "bad_zip");
});

test("rejects unsupported compression method", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { method: 12 },
  })))), "bad_zip");
});

test("rejects declared single-entry size above 16MiB", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { method: 8, declaredUsize: 17 * 1024 * 1024, data: Buffer.alloc(64, 1) },
  })))), "bad_zip");
});

test("rejects compression ratio above 100x (declared bomb)", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { method: 8, declaredUsize: 32 * 1024 * 1024, data: Buffer.alloc(64, 1) },
  })))), "bad_zip");
});

test("rejects inflate output exceeding declared size (maxOutputLength guard)", () => {
  // 实际 deflate 解出 100000 字节，central 谎报 usize=5000 → inflate 超 maxOutputLength 抛出
  const z = buildZip([
    { name: "pet.json", data: MANIFEST_OK },
    { name: "spritesheet.webp", data: Buffer.alloc(100000, 9), method: 8 },
  ]);
  const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const first = z.indexOf(sig);
  const idx = z.indexOf(sig, first + 1);
  assert.ok(idx > 0);
  z.writeUInt32LE(5000, idx + 24);   // 第二个 central entry 的 uncompressed size 字段
  assert.strictEqual(codeOf(() => petZipRead(z)), "bad_zip");
});

test("rejects store entry with declared size smaller than data (declared-size guard)", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { usize: 5 },
  })))), "bad_zip");
});

test("rejects manifest above 256KiB", () => {
  const big = Buffer.alloc(256 * 1024 + 2, 0x7b);
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { usize: big.length, data: big },
  })))), "bad_zip");
});

test("rejects missing EOCD; comment-length lies either reject or resolve to identical content", () => {
  const z = buildZip(rootEntries());
  assert.strictEqual(codeOf(() => petZipRead(z.subarray(0, z.length - 22))), "bad_zip");
  const z2 = buildZip(rootEntries(), { comment: "hello" });
  z2.writeUInt16LE(99, z2.length - 2);   // commentLen 声明与实际不符
  // 任何被采纳的 EOCD 候选都必须通过 CD 紧邻自洽 + CRC 校验，所以这里要么整体拒绝，
  // 要么解析出的内容与原 zip 逐字节一致（不会把恶意数据当真）。
  let out;
  try { out = petZipRead(z2); } catch (e) { assert.strictEqual(e && e.code, "bad_zip"); out = null; }
  if (out) {
    assert.strictEqual(out.manifestText, MANIFEST_OK.toString("utf8"));
    assert.ok(out.atlas.equals(ATLAS_OK));
    assert.strictEqual(out.atlasExt, "webp");
  }
});

test("rejects cd offset lies and tiny buffers", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries(), { cdOffset: 999999 }))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(Buffer.alloc(4))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead("not a buffer")), "bad_zip");
});

test("rejects zip larger than 16MiB", () => {
  const z = buildZip(rootEntries());
  const fake = Buffer.alloc(17 * 1024 * 1024);
  z.copy(fake, 0);
  assert.strictEqual(codeOf(() => petZipRead(fake)), "bad_zip");
});

/* 第一轮审查 J-R1-MAIN-14 的回归：条目类型白名单（FIFO / socket 也要拒） */
test("rejects FIFO and socket entry types via external attributes (type allowlist, not a blacklist)", () => {
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { extAttr: 0x11A40000 },   // S_IFIFO | 0644
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    atlas: { extAttr: 0xC1A40000 },      // S_IFSOCK | 0644
  })))), "bad_zip");
  assert.strictEqual(codeOf(() => petZipRead(buildZip(rootEntries({
    manifest: { extAttr: 0x81A40000 },   // S_IFREG | 0644：普通文件照常通过
  })))), null, "regular file is accepted");
});
