/* 01-zip.cjs（D）——本地导入 ZIP 读取：零依赖，只信 central directory，只取白名单两文件。
 * 合同 §8：拒绝 zip64、加密位、条目 >128、多余条目（非目录条目集合必须恰为 manifest+图集）、
 * 重复名、大小写折叠冲突、危险路径、symlink/设备、CRC 不符、local/central 不一致、
 * 解压超限（单条 16MiB、总量 32MiB、压缩比 >100×）、data descriptor 与 central 不一致。
 * 布局裁决（P1）：根目录两文件布局与「单一顶层目录 + 两文件」都接受；目录条目只允许那一个
 * 共同前缀；__MACOSX/ 前缀条目（AppleDouble 资源叉）忽略不提取，其余多余条目一律拒绝。
 * 依赖 00-parse 的 petErr。 */
const petZlib = require("zlib");

const PET_ZIP_LIMITS = {
  maxZipBytes: 16 * 1024 * 1024,
  maxEntries: 128,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 100,
  maxManifestBytes: 256 * 1024,
  maxDirName: 64,
};

let PET_ZIP_CRC_TABLE = null;

function petZipBuildCrcTable() {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
}

function petZipCrc32(buf) {
  if (!PET_ZIP_CRC_TABLE) PET_ZIP_CRC_TABLE = petZipBuildCrcTable();
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = PET_ZIP_CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function petZipU16(b, o) { return b[o] | (b[o + 1] << 8); }
function petZipU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function petZipBad(detail) { return petErr("bad_zip", detail); }

/* 安全的 detail：条目名只留可打印 ASCII，截断 */
function petZipSafeName(name) {
  const s = String(name || "").replace(/[^\x20-\x7e]/g, "?");
  return s.slice(0, 60);
}

function petZipFindEocd(buf) {
  const len = buf.length;
  const start = Math.max(0, len - 22 - 65535);
  for (let pos = len - 22; pos >= start; pos--) {
    if (petZipU32(buf, pos) !== 0x06054b50) continue;
    if (petZipU16(buf, pos + 20) !== len - pos - 22) continue;   // 注释长度必须正好补齐到文件尾
    const total = petZipU16(buf, pos + 10);
    const cdSize = petZipU32(buf, pos + 12);
    const cdOffset = petZipU32(buf, pos + 16);
    /* zip64 哨兵：只有紧跟 zip64 end locator 才认可（petZipCentralEntries 里正式拒绝） */
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      if (pos >= 20 && petZipU32(buf, pos - 20) === 0x07064b50) return { zip64: true, pos, total, cdSize, cdOffset, disk: 0 };
      continue;
    }
    /* CD 自洽：central directory 必须紧邻 EOCD——文件中段巧合的 0x06054b50 + commentLen
     * 凑巧相等也不足以冒充 EOCD（对抗截尾/伪造） */
    if (cdOffset + cdSize !== pos) continue;
    return {
      disk: petZipU16(buf, pos + 4),
      total,
      cdSize,
      cdOffset,
      pos,
    };
  }
  return null;
}

/* 解析 central directory 全部条目；违规 throw petErr("bad_zip")。 */
function petZipCentralEntries(buf, eocd) {
  if (eocd.zip64) throw petZipBad("zip64");
  if (eocd.disk !== 0) throw petZipBad("multi-disk");
  /* zip64：EOCD 前的 zip64 end locator，或任何 0xFFFFFFFF 哨兵字段 */
  if (eocd.pos >= 20 && petZipU32(buf, eocd.pos - 20) === 0x07064b50) throw petZipBad("zip64");
  if (eocd.total === 0xFFFF || eocd.cdSize === 0xFFFFFFFF || eocd.cdOffset === 0xFFFFFFFF) throw petZipBad("zip64");
  if (eocd.cdOffset + eocd.cdSize > buf.length) throw petZipBad("cd out of range");
  const entries = [];
  let pos = eocd.cdOffset;
  for (let i = 0; i < eocd.total; i++) {
    if (pos + 46 > buf.length) throw petZipBad("cd truncated");
    if (petZipU32(buf, pos) !== 0x02014b50) throw petZipBad("cd signature");
    const e = {
      flags: petZipU16(buf, pos + 8),
      method: petZipU16(buf, pos + 10),
      crc: petZipU32(buf, pos + 16),
      csize: petZipU32(buf, pos + 20),
      usize: petZipU32(buf, pos + 24),
      nameLen: petZipU16(buf, pos + 28),
      extraLen: petZipU16(buf, pos + 30),
      commentLen: petZipU16(buf, pos + 32),
      extAttr: petZipU32(buf, pos + 38),
      offset: petZipU32(buf, pos + 42),
    };
    if (pos + 46 + e.nameLen + e.extraLen + e.commentLen > buf.length) throw petZipBad("cd entry truncated");
    e.name = buf.toString("latin1", pos + 46, pos + 46 + e.nameLen);
    entries.push(e);
    pos += 46 + e.nameLen + e.extraLen + e.commentLen;
  }
  if (entries.length !== eocd.total) throw petZipBad("cd count mismatch");
  return entries;
}

/* 逐条通用校验：加密 / 方法 / 条目类型（symlink、设备）/ 尺寸上限 / 重复与大小写折叠。 */
function petZipValidateEntries(entries) {
  const fold = new Map();
  let total = 0;
  for (const e of entries) {
    if (e.flags & 1) throw petZipBad("encrypted: " + petZipSafeName(e.name));
    if (e.method !== 0 && e.method !== 8) throw petZipBad("method: " + petZipSafeName(e.name));
    /* 条目类型白名单：外部属性高 16 位只许 0（DOS / 未标）或普通文件 0x8000；符号链接、字符/块设备、FIFO、
     * socket 一律拒绝（此前是黑名单，漏了 FIFO 与 socket——第一轮审查 J-R1-MAIN-14） */
    const fmt = (e.extAttr >>> 16) & 0xF000;
    if (fmt !== 0 && fmt !== 0x8000) throw petZipBad("entry type: " + petZipSafeName(e.name));
    const isDir = e.name.endsWith("/");
    if (!isDir && (e.extAttr & 0x10)) throw petZipBad("dos dir flag: " + petZipSafeName(e.name));
    if (!isDir) {
      if (e.usize > PET_ZIP_LIMITS.maxFileBytes) throw petZipBad("entry too large: " + petZipSafeName(e.name));
      total += e.usize;
      if (total > PET_ZIP_LIMITS.maxTotalBytes) throw petZipBad("total too large");
      /* 压缩比炸弹：声明级检查（解压级由 maxOutputLength 与 CRC 兜底） */
      if (e.method === 8 && e.usize > PET_ZIP_LIMITS.maxRatio * Math.max(e.csize, 1)) {
        throw petZipBad("ratio: " + petZipSafeName(e.name));
      }
    } else if (e.method !== 0 || e.usize !== 0) {
      throw petZipBad("dir entry: " + petZipSafeName(e.name));
    }
    const foldKey = e.name.normalize("NFC").toLowerCase();
    if (fold.has(foldKey)) throw petZipBad("duplicate: " + petZipSafeName(e.name));
    fold.set(foldKey, e.name);
  }
}

/* 布局裁决：根布局（pet.json + spritesheet.webp|png）或单一顶层目录布局。
 * 返回 { manifestName, atlasName, atlasExt, dirPrefix(null=根) }；违规 throw。 */
function petZipPickLayout(entries) {
  /* __MACOSX/ 前缀条目（AppleDouble 资源叉，目录与文件条目都算）忽略不提取、不参与布局裁决，
   * 前缀匹配不区分大小写；其余多余条目照旧拒绝（issue #672）。 */
  const live = entries.filter((e) => !/^__macosx\//i.test(e.name));
  const files = live.filter((e) => !e.name.endsWith("/"));
  const dirs = live.filter((e) => e.name.endsWith("/"));
  const roots = new Set(files.map((f) => (f.name.includes("/") ? f.name.slice(0, f.name.indexOf("/") + 1) : "")));
  if (roots.size > 1) throw petZipBad("multiple top-level dirs");
  const prefix = roots.size === 1 ? roots.values().next().value : "";
  const want = new Set([prefix + "pet.json", prefix + "spritesheet.webp"]);
  const wantAlt = new Set([prefix + "pet.json", prefix + "spritesheet.png"]);
  const names = files.map((f) => f.name);
  const match = (set) => names.length === set.size && names.every((n) => set.has(n));
  if (!match(want) && !match(wantAlt)) throw petZipBad("layout: " + petZipSafeName(names.join(",")));
  const atlasName = prefix + (match(want) ? "spritesheet.webp" : "spritesheet.png");
  /* 目录条目只允许那一个共同前缀（根布局时一个都不许有） */
  for (const d of dirs) {
    if (d.name !== prefix) throw petZipBad("extra dir entry: " + petZipSafeName(d.name));
  }
  if (prefix) {
    const dirName = prefix.slice(0, -1);
    if (!dirName || dirName.length > PET_ZIP_LIMITS.maxDirName || dirName.includes("/")) throw petZipBad("bad top dir");
    if (dirName === "." || dirName === ".." || /[\\:\x00-\x1f]/.test(dirName)) throw petZipBad("bad top dir");
    if (!/^[\x21-\x7e]+$/.test(dirName)) throw petZipBad("bad top dir");
  }
  return {
    manifestName: prefix + "pet.json",
    atlasName,
    atlasExt: match(want) ? "webp" : "png",
    dirPrefix: prefix || null,
  };
}

/* 提取单个条目：local header 与 central 对账，解压限长，CRC 校验，descriptor 对账。 */
function petZipExtractEntry(buf, e) {
  if (e.offset >= buf.length) throw petZipBad("local offset out of range");
  if (petZipU32(buf, e.offset) !== 0x04034b50) throw petZipBad("local signature");
  const nameLen = petZipU16(buf, e.offset + 26);
  const extraLen = petZipU16(buf, e.offset + 28);
  const localFlags = petZipU16(buf, e.offset + 6);
  const localMethod = petZipU16(buf, e.offset + 8);
  const localName = buf.toString("latin1", e.offset + 30, e.offset + 30 + nameLen);
  if (localName !== e.name) throw petZipBad("name mismatch: " + petZipSafeName(e.name));
  if (localMethod !== e.method) throw petZipBad("method mismatch: " + petZipSafeName(e.name));
  const localCsize = petZipU32(buf, e.offset + 18);
  const localUsize = petZipU32(buf, e.offset + 22);
  const localCrc = petZipU32(buf, e.offset + 14);
  const hasDescriptor = (localFlags & 8) !== 0;
  const descriptorPlaceholders = hasDescriptor && localCsize === 0 && localUsize === 0 && localCrc === 0;
  if (!descriptorPlaceholders && (localCsize !== e.csize || localUsize !== e.usize || (!hasDescriptor && localCrc !== e.crc))) {
    throw petZipBad("local/central mismatch: " + petZipSafeName(e.name));
  }
  const dataStart = e.offset + 30 + nameLen + extraLen;
  if (dataStart + e.csize > buf.length) throw petZipBad("data out of range: " + petZipSafeName(e.name));
  const data = buf.subarray(dataStart, dataStart + e.csize);
  let out;
  if (e.method === 0) {
    if (data.length !== e.usize) throw petZipBad("store size: " + petZipSafeName(e.name));
    out = Buffer.from(data);   // 拷贝一份，避免持有整包引用
  } else {
    try {
      out = petZlib.inflateRawSync(data, { maxOutputLength: e.usize });
    } catch (err) {
      throw petZipBad("inflate: " + petZipSafeName(e.name));
    }
    if (!Buffer.isBuffer(out) || out.length !== e.usize) throw petZipBad("inflate size: " + petZipSafeName(e.name));
  }
  if (petZipCrc32(out) !== e.crc) throw petZipBad("crc: " + petZipSafeName(e.name));
  if (hasDescriptor) {
    const dStart = dataStart + e.csize;
    if (dStart + 16 > buf.length) throw petZipBad("descriptor out of range");
    let dOff = dStart;
    if (petZipU32(buf, dOff) === 0x08074b50) dOff += 4;
    if (petZipU32(buf, dOff) !== e.crc || petZipU32(buf, dOff + 4) !== e.csize || petZipU32(buf, dOff + 8) !== e.usize) {
      throw petZipBad("descriptor mismatch: " + petZipSafeName(e.name));
    }
  }
  return out;
}

/* 入口：buf = ZIP 全部字节 → { manifestText, manifestName, atlas, atlasName, atlasExt }。
 * 任何违规 throw petErr("bad_zip", detail)。 */
function petZipRead(buf) {
  if (!Buffer.isBuffer(buf)) throw petZipBad("not a buffer");
  if (buf.length < 22) throw petZipBad("too small");
  if (buf.length > PET_ZIP_LIMITS.maxZipBytes) throw petZipBad("zip too large");
  const eocd = petZipFindEocd(buf);
  if (!eocd) throw petZipBad("no eocd");
  const entries = petZipCentralEntries(buf, eocd);
  if (entries.length > PET_ZIP_LIMITS.maxEntries) throw petZipBad("too many entries");
  petZipValidateEntries(entries);
  const layout = petZipPickLayout(entries);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const manifestEntry = byName.get(layout.manifestName);
  const atlasEntry = byName.get(layout.atlasName);
  if (manifestEntry.usize > PET_ZIP_LIMITS.maxManifestBytes) throw petZipBad("manifest too large");
  const atlasBuf = petZipExtractEntry(buf, atlasEntry);
  const manifestBuf = petZipExtractEntry(buf, manifestEntry);
  return {
    manifestText: manifestBuf.toString("utf8"),
    manifestName: layout.manifestName,
    atlas: atlasBuf,
    atlasName: layout.atlasName,
    atlasExt: layout.atlasExt,
  };
}
