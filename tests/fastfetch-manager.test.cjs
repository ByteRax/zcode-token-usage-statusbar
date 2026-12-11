"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const managerMod = require("../fastfetch-manager.cjs");
const { createFastfetchManager, MANIFEST, API_VERSION, ERROR_CODES, _internals } = managerMod;

const FIXTURES_DIR = path.join(__dirname, "fixtures", "fastfetch");

/* 被测模块的兜底超时定时器一律 unref()（不许拖住宿主事件循环）。Node 22 的测试运行器在某个用例只剩
 * unref 定时器在等待时会判定事件循环已空，把该文件剩余用例全部记为 cancelled——CI 的 Node 22 矩阵因此在
 * 下载器那组用例处整文件中止（本机 Node 26 不复现）。测试期间持有一个常驻句柄把循环撑住，文件结束后释放。 */
let testLoopKeepAlive = null;
before(() => { testLoopKeepAlive = setInterval(() => {}, 1000); });
after(() => { clearInterval(testLoopKeepAlive); });

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return sha256Buf(fs.readFileSync(filePath));
}

async function mkTmpDir(prefix = "ff-test-") {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

/* 递归列出目录下所有文件名（只要文件名）：断言「没有残留临时文件」用 */
async function listFilesUnder(dir) {
  const out = [];
  const walk = async (d) => {
    let entries = [];
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) await walk(path.join(d, e.name));
      else out.push(e.name);
    }
  };
  await walk(dir);
  return out;
}

/* 真实文件系统 + 平台桩：桩要跟宿主一致。第四轮起外部二进制要求「规范绝对路径」，Windows 宿主上的 darwin 桩
 * 给出的是 C:\… 路径，过不了 POSIX 绝对路径检查（CI 的 Windows 两格曾因此红）；Linux 恒走 hwmon */
const HOST_PLATFORM_OPTS = process.platform === "win32"
  ? { platform: "win32", arch: "x64", osRelease: "10.0.22631" }
  : { platform: "darwin", arch: "arm64", osRelease: "24.3.0" };

/**
 * 构造自定义 ZIP Buffer，用于安全攻击矩阵测试。
 * entries: [{ name, data, method=0, flags=0, extAttr=0, madeBy=3, crcOverride, compSizeOverride, uncompSizeOverride, localNameOverride, localMethodOverride, extraField, zip64Eocd }]
 */
function buildZip(entries, opts = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const localNameBuf = Buffer.from(e.localNameOverride !== undefined ? e.localNameOverride : e.name, "utf8");
    const rawData = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || "", "utf8");
    const method = e.method !== undefined ? e.method : 0;
    const localMethod = e.localMethodOverride !== undefined ? e.localMethodOverride : method;
    const compData = method === 8 ? zlib.deflateRawSync(rawData) : rawData;
    const crc = e.crcOverride !== undefined ? e.crcOverride : _internals.crc32(rawData);
    const compSize = e.compSizeOverride !== undefined ? e.compSizeOverride : compData.length;
    const uncompSize = e.uncompSizeOverride !== undefined ? e.uncompSizeOverride : rawData.length;
    const flags = e.flags || 0;
    const extra = e.extraField ? Buffer.from(e.extraField) : Buffer.alloc(0);

    // Local file header (30 bytes)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(localMethod, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc >>> 0, 14);
    lh.writeUInt32LE(compSize >>> 0, 18);
    lh.writeUInt32LE(uncompSize >>> 0, 22);
    lh.writeUInt16LE(localNameBuf.length, 26);
    lh.writeUInt16LE(extra.length, 28);

    const localChunk = Buffer.concat([lh, localNameBuf, extra, compData]);
    localParts.push(localChunk);

    // Central directory header (46 bytes)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    const madeBy = e.madeBy !== undefined ? e.madeBy : 3;
    cd.writeUInt16LE((madeBy << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc >>> 0, 16);
    cd.writeUInt32LE(compSize >>> 0, 20);
    cd.writeUInt32LE(uncompSize >>> 0, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE((e.extAttr || 0) >>> 0, 38);
    cd.writeUInt32LE(offset >>> 0, 42);

    cdParts.push(Buffer.concat([cd, nameBuf, extra]));
    offset += localChunk.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const count = opts.zip64Eocd ? 0xffff : entries.length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(opts.zip64Eocd ? 0xffffffff : cdBuf.length, 12);
  eocd.writeUInt32LE(opts.zip64Eocd ? 0xffffffff : offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeMockHttps(handler) {
  return {
    get(url, opts, cb) {
      if (typeof opts === "function") {
        cb = opts;
        opts = {};
      }
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = (err) => {
        if (req.destroyed) return;
        req.destroyed = true;
        if (err) process.nextTick(() => req.emit("error", err));
      };
      process.nextTick(() => {
        if (req.destroyed) return;
        handler(url, opts, req, cb);
      });
      return req;
    },
  };
}

function makeFakeSpawn(responder) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 99999;
    child.exitCode = null;
    child.signalCode = null;
    child.killed = false;
    child.kill = (sig) => {
      child.killed = true;
      child.signalCode = sig || "SIGTERM";
      if (responder.onKill) responder.onKill(child, sig);
      else process.nextTick(() => child.emit("close", null, sig || "SIGTERM"));
    };
    process.nextTick(() => {
      // 自动模拟 runtime_lock.py --hold 协议
      if (Array.isArray(args) && args.includes("--hold")) {
        if (responder.onLock) {
          responder.onLock(cmd, args, opts, child);
        } else {
          child.stdout.write('{"locked":true}\n');
          child.stdin.on("end", () => {
            child.exitCode = 0;
            child.emit("close", 0, null);
          });
          child.stdin.resume();
        }
        return;
      }
      responder(cmd, args, opts, child);
    });
    return child;
  };
}

const mockPython = async () => ({ cmd: "python3", args: [] });

/* 永不回就绪行的锁 helper：模拟解释器冷启动 / 挂死（fastfetch 二进制的其余调用照常应答） */
function makeStalledLockSpawn(onHelper) {
  const responder = (cmd, args, opts, child) => {
    child.stdout.end("2.72.0\n");
    child.emit("close", 0, null);
  };
  responder.onLock = (cmd, args, opts, child) => { if (onHelper) onHelper(child); };
  return makeFakeSpawn(responder);
}

/* 记录型假信号：数 abort 监听的挂载与解绑（真实 AbortSignal 不暴露监听表） */
function makeRecordingSignal() {
  const listeners = new Set();
  const signal = {
    aborted: false,
    addEventListener(type, fn) { assert.equal(type, "abort"); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "abort"); listeners.delete(fn); },
    abort() { signal.aborted = true; for (const fn of [...listeners]) fn(); },
    listenerCount: () => listeners.size,
  };
  return signal;
}

function defaultParse(stdout) {
  const arr = JSON.parse(stdout);
  if (!Array.isArray(arr)) return { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" };
  let cpu = null;
  const gpus = [];
  for (const m of arr) {
    if (!m || typeof m.type !== "string" || m.error) continue;
    const t = m.type.toLowerCase();
    if (t === "cpu" && m.result && typeof m.result.temperature === "number") cpu = m.result.temperature;
    if (t === "gpu" && Array.isArray(m.result)) {
      for (const g of m.result) {
        if (g && typeof g.temperature === "number") gpus.push({ name: g.name || "GPU", c: g.temperature });
      }
    }
  }
  if (cpu !== null && gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "available" };
  if (cpu !== null || gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "partial" };
  return { ok: true, cpu: null, gpus: [], reason: "empty", sensorState: "unavailable" };
}

// =============================================================================
// 1. 清单与平台映射
// =============================================================================
describe("MANIFEST & platform resolution", () => {
  it("exports frozen MANIFEST, API_VERSION=1, ERROR_CODES", () => {
    assert.equal(API_VERSION, 1);
    assert.equal(MANIFEST.approved, true);
    assert.equal(MANIFEST.version, "2.72.0");
    assert.equal(Object.isFrozen(MANIFEST), true);
    assert.equal(Object.isFrozen(MANIFEST.assets), true);
    assert.equal(Object.isFrozen(MANIFEST.assets["win32-x64"]), true);
    assert.equal(MANIFEST.assets["win32-arm64"].enabled, true);
    assert.equal(ERROR_CODES.MANIFEST_UNAPPROVED, "manifest-unapproved");
    assert.equal(ERROR_CODES.TOO_LATE, "too-late");
    assert.equal(Object.isFrozen(_internals), true, "the test seam is read-only");
  });

  it("validateManifest rejects unapproved or null/placeholder manifest", () => {
    assert.equal(_internals.validateManifest(MANIFEST).ok, true);
    assert.equal(_internals.validateManifest({ ...MANIFEST, approved: false }).errorCode, "manifest-unapproved");
    assert.equal(_internals.validateManifest({ ...MANIFEST, version: null }).errorCode, "manifest-unapproved");
    const badAssets = { ...MANIFEST.assets, "win32-x64": { ...MANIFEST.assets["win32-x64"], sha256: "TBD" } };
    assert.equal(_internals.validateManifest({ ...MANIFEST, assets: badAssets }).errorCode, "manifest-unapproved");
  });

  it("resolveTarget covers all platform/arch/osRelease cases", () => {
    const winX64 = _internals.resolveTarget({ platform: "win32", arch: "x64", osRelease: "10.0.22631" });
    assert.equal(winX64.supported, true);
    assert.equal(winX64.target, "win32-x64");
    assert.equal(winX64.asset.name, "fastfetch-windows-amd64.zip");

    // Windows ARM64 已在 GitHub windows-11-arm 原生 runner 上经本仓安装器真实下载、安装、校验并运行通过：清单 enabled 为真
    const winArm = _internals.resolveTarget({ platform: "win32", arch: "arm64", osRelease: "10.0.26100" });
    assert.equal(winArm.supported, true);
    assert.equal(winArm.target, "win32-arm64");
    assert.equal(winArm.asset.name, "fastfetch-windows-aarch64.zip");

    // 清单把某个目标标成未验证（enabled:false）时默认关闭，只有带测试专用开关才放行
    const armOff = { ...MANIFEST, assets: { ...MANIFEST.assets, "win32-arm64": { ...MANIFEST.assets["win32-arm64"], enabled: false } } };
    const winArmDisabled = _internals.resolveTarget({ platform: "win32", arch: "arm64", osRelease: "10.0.26100", manifest: armOff });
    assert.equal(winArmDisabled.supported, false);
    assert.equal(winArmDisabled.reason, "target-disabled");
    const winArmAllowed = _internals.resolveTarget({
      platform: "win32", arch: "arm64", osRelease: "10.0.26100", manifest: armOff, allowUnverifiedTargets: true,
    });
    assert.equal(winArmAllowed.supported, true);
    assert.equal(winArmAllowed.target, "win32-arm64");

    const macArm = _internals.resolveTarget({ platform: "darwin", arch: "arm64", osRelease: "24.3.0" });
    assert.equal(macArm.supported, true);
    assert.equal(macArm.asset.name, "fastfetch-macos-universal.zip");

    const macIntel = _internals.resolveTarget({ platform: "darwin", arch: "x64", osRelease: "24.0.0" });
    assert.equal(macIntel.supported, true);
    assert.equal(macIntel.target, "darwin-x64");

    const macOld = _internals.resolveTarget({ platform: "darwin", arch: "arm64", osRelease: "23.6.0" });
    assert.equal(macOld.supported, false);
    assert.equal(macOld.reason, "os-too-old");

    const linux = _internals.resolveTarget({ platform: "linux", arch: "x64", osRelease: "6.8.0" });
    assert.equal(linux.supported, false);
    assert.equal(linux.reason, "linux-hwmon");

    const unknown = _internals.resolveTarget({ platform: "freebsd", arch: "x64", osRelease: "14.0" });
    assert.equal(unknown.supported, false);
    assert.equal(unknown.reason, "unknown-platform");
  });
});

// =============================================================================
// 2. 官方 ZIP 夹具校验与解析
// =============================================================================
describe("Official ZIP fixtures", () => {
  const cases = [
    ["win32-x64", "fastfetch-windows-amd64.zip"],
    ["win32-arm64", "fastfetch-windows-aarch64.zip"],
    ["darwin-universal", "fastfetch-macos-universal.zip"],
  ];

  for (const [assetId, fileName] of cases) {
    it(`accepts and extracts official ${fileName} with exact SHA256`, async () => {
      const zipPath = path.join(FIXTURES_DIR, fileName);
      const asset = MANIFEST.assets[assetId];
      assert.equal(fs.statSync(zipPath).size, asset.size);
      assert.equal(sha256File(zipPath), asset.sha256);

      const inspected = await _internals.inspectArchive(zipPath);
      assert.equal(inspected.ok, true);
      assert.ok(inspected.entries.length > 0);

      const tmp = await mkTmpDir("ff-fixture-");
      try {
        const res = await _internals.extractFiles(zipPath, tmp, asset.runtimeFiles);
        assert.equal(res.ok, true);
        for (const rf of asset.runtimeFiles) {
          const outPath = path.join(tmp, rf.installName);
          assert.equal(fs.statSync(outPath).size, rf.size);
          assert.equal(sha256File(outPath), rf.sha256);
        }
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    });
  }
});

// =============================================================================
// 3. 恶意 ZIP 攻击矩阵
// =============================================================================
describe("Malicious ZIP attack matrix", () => {
  const badZips = [
    ["Zip Slip ../", () => buildZip([{ name: "../evil.txt", data: "x" }])],
    ["Nested ../", () => buildZip([{ name: "a/../../evil.txt", data: "x" }])],
    ["Absolute path /", () => buildZip([{ name: "/etc/passwd", data: "x" }])],
    ["UNC path", () => buildZip([{ name: "//server/share/a", data: "x" }])],
    ["Drive prefix C:", () => buildZip([{ name: "C:evil.exe", data: "x" }])],
    ["Backslash", () => buildZip([{ name: "dir\\evil.exe", data: "x" }])],
    ["Windows ADS colon", () => buildZip([{ name: "fastfetch.exe:stream", data: "x" }])],
    ["Windows reserved device CON", () => buildZip([{ name: "CON", data: "x" }])],
    ["Windows reserved device NUL.txt", () => buildZip([{ name: "sub/nul.txt", data: "x" }])],
    ["Trailing dot", () => buildZip([{ name: "fastfetch.", data: "x" }])],
    ["Trailing space", () => buildZip([{ name: "fastfetch ", data: "x" }])],
    ["NUL byte in name", () => buildZip([{ name: "fast\x00fetch", data: "x" }])],
    ["NFC vs NFD collision", () => buildZip([
      { name: "caf\u00e9.txt", data: "a" },
      { name: "cafe\u0301.txt", data: "b" },
    ])],
    ["Case-fold collision", () => buildZip([
      { name: "README.txt", data: "a" },
      { name: "readme.txt", data: "b" },
    ])],
    ["File/directory prefix conflict", () => buildZip([
      { name: "bin", data: "a" },
      { name: "bin/fastfetch", data: "b" },
    ])],
    ["Duplicate entry", () => buildZip([
      { name: "LICENSE", data: "a" },
      { name: "LICENSE", data: "b" },
    ])],
    ["Unix symlink", () => buildZip([{ name: "link", data: "/etc/passwd", extAttr: (0o120777 << 16) }])],
    ["Unix FIFO special file", () => buildZip([{ name: "fifo", data: "", extAttr: (0o010644 << 16) }])],
    ["Windows reparse point bit", () => buildZip([{ name: "junc", data: "", madeBy: 0, extAttr: 0x0400 }])],
    ["Encrypted entry bit", () => buildZip([{ name: "LICENSE", data: "secret", flags: 0x0001 }])],
    ["ZIP64 EOCD marker", () => buildZip([{ name: "LICENSE", data: "ok" }], { zip64Eocd: true })],
    ["Unsupported method 9", () => buildZip([{ name: "LICENSE", data: "ok", method: 9 }])],
    ["Local header mismatch", () => buildZip([{ name: "LICENSE", data: "ok", localNameOverride: "OTHER" }])],
    ["Bad CRC32", () => buildZip([{ name: "LICENSE", data: "hello", crcOverride: 0x12345678 }])],
    ["Truncated archive", () => buildZip([{ name: "LICENSE", data: "hello" }]).subarray(0, 40)],
    ["Compression bomb ratio > 200", () => {
      const zeros = Buffer.alloc(1024 * 1024, 0);
      return buildZip([{ name: "bomb.bin", data: zeros, method: 8 }]);
    }],
    ["Entry count > 512", () => {
      const many = [];
      for (let i = 0; i < 513; i++) many.push({ name: `f${i}.txt`, data: "x" });
      return buildZip(many);
    }],
    ["Total uncompressed > 64 MiB", () => buildZip([
      { name: "a.bin", data: "x", uncompSizeOverride: 33 * 1024 * 1024 },
      { name: "b.bin", data: "x", uncompSizeOverride: 33 * 1024 * 1024 },
    ])],
    ["Trailing bytes after EOCD", () => Buffer.concat([
      buildZip([{ name: "LICENSE", data: "hello" }]),
      Buffer.from("TRAILING"),
    ])],
  ];

  for (const [label, makeBuf] of badZips) {
    it(`rejects ${label} with archive-invalid and zero writes`, async () => {
      const tmp = await mkTmpDir("ff-malzip-");
      const outDir = path.join(tmp, "out");
      await fsp.mkdir(outDir, { recursive: true });
      const zipPath = path.join(tmp, "bad.zip");
      await fsp.writeFile(zipPath, makeBuf());
      try {
        const res = await _internals.extractFiles(zipPath, outDir, [
          { archivePath: "LICENSE", installName: "LICENSE", size: 5, sha256: sha256Buf(Buffer.from("hello")), mode: 0o644 },
        ]);
        assert.equal(res.ok, false);
        assert.equal(res.errorCode, ERROR_CODES.ARCHIVE_INVALID);
        const remaining = await fsp.readdir(outDir);
        assert.deepEqual(remaining, []);
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    });
  }
});

// =============================================================================
// 4. 下载器安全与超时/中止测试
// =============================================================================
describe("downloadPinned security & resilience", () => {
  const GOOD_BODY = Buffer.from("pinned-archive-bytes");
  const GOOD_SHA = sha256Buf(GOOD_BODY);
  const BASE_URL = "https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/test.zip";

  it("rejects redirect to untrusted host, HTTP, userinfo, and >5 redirects", async () => {
    const cases = [
      "https://evil.example.com/a.zip",
      "http://github.com/a.zip",
      "https://user:pass@github.com/a.zip",
      "https://github.com:8443/a.zip",
    ];
    for (const loc of cases) {
      const tmp = await mkTmpDir("ff-dl-");
      const httpsImpl = makeMockHttps((url, opts, req, cb) => {
        const res = new PassThrough();
        res.statusCode = 302;
        res.headers = { location: loc };
        cb(res);
        res.end();
      });
      try {
        const r = await _internals.downloadPinned({
          url: BASE_URL,
          destPath: path.join(tmp, "a.zip"),
          expectedSize: GOOD_BODY.length,
          expectedSha256: GOOD_SHA,
          httpsImpl,
        });
        assert.equal(r.ok, false);
        assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    }

    // 6th redirect rejected
    const tmp = await mkTmpDir("ff-dl6-");
    let hops = 0;
    const httpsImpl = makeMockHttps((url, opts, req, cb) => {
      hops++;
      const res = new PassThrough();
      res.statusCode = 302;
      res.headers = { location: `https://objects.githubusercontent.com/hop${hops}` };
      cb(res);
      res.end();
    });
    try {
      const r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "a.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl,
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("rejects non-200, Content-Length mismatch, oversized stream, idle timeout, abort", async () => {
    const tmp = await mkTmpDir("ff-dlerr-");
    try {
      // Non-200
      let r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "404.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 404;
          res.headers = {};
          cb(res);
          res.end("not found");
        }),
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);

      // Content-Length mismatch
      r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "cl.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = { "content-length": String(GOOD_BODY.length + 10) };
          cb(res);
          res.end(GOOD_BODY);
        }),
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);

      // Oversized stream without Content-Length
      r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "over.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = {};
          cb(res);
          res.end(Buffer.concat([GOOD_BODY, Buffer.from("EXTRA")]));
        }),
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);

      // Idle timeout（网络超时属瞬时失败：按新契约会重试，测试注入零退避保持快速；终码不变）
      r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "idle.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        idleTimeoutMs: 50,
        retryDelaysMs: [0, 0],
        retryJitter: 0,
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = {};
          cb(res);
          // never end
        }),
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_TIMEOUT);

      // Abort mid-stream
      const ac = new AbortController();
      r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "abort.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        signal: ac.signal,
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = {};
          cb(res);
          res.write(Buffer.from("part"));
          setTimeout(() => ac.abort(), 20);
        }),
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.CANCELLED);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

// =============================================================================
// 4b. 下载有界重试（fastfetch-sensor-enhancement.md（git 历史） §7「下载有界重试」：仅瞬时幂等失败，
// 最多再试 2 次、退避带抖动、退避总预算有界；确定性失败与取消不重试）
// =============================================================================
describe("downloadPinned bounded retry", () => {
  const GOOD_BODY = Buffer.from("pinned-archive-bytes");
  const GOOD_SHA = sha256Buf(GOOD_BODY);
  const BASE_URL = "https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/test.zip";
  const FAST = { retryDelaysMs: [1, 1], retryJitter: 0 };   // 离线加速：不真实等待退避

  it("retries transient failures (stream cut by reset, HTTP 503) then succeeds from scratch", async () => {
    const tmp = await mkTmpDir("ff-retry-ok-");
    let calls = 0;
    const attemptsSeen = [];
    const httpsImpl = makeMockHttps((url, opts, req, cb) => {
      calls++;
      const res = new PassThrough();
      if (calls === 1) {
        // 先落半截再连接被重置（瞬时形态：残缺临时文件必须被丢弃后从头下载）
        res.statusCode = 200;
        res.headers = { "content-length": String(GOOD_BODY.length) };
        cb(res);
        res.write(Buffer.from("partial"));
        process.nextTick(() => res.destroy(Object.assign(new Error("connection reset"), { code: "ECONNRESET" })));
        return;
      }
      if (calls === 2) {
        res.statusCode = 503;
        res.headers = {};
        cb(res);
        res.end();
        return;
      }
      res.statusCode = 200;
      res.headers = { "content-length": String(GOOD_BODY.length) };
      cb(res);
      res.end(GOOD_BODY);
    });
    try {
      const r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "a.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl,
        ...FAST,
        onAttempt: (n) => attemptsSeen.push(n),
      });
      assert.equal(r.ok, true);
      assert.equal(r.attempts, 3, "初次 + 2 次重试");
      assert.equal(calls, 3);
      assert.deepEqual(attemptsSeen, [1, 2, 3]);
      assert.equal((await fsp.readFile(path.join(tmp, "a.zip"))).length, GOOD_BODY.length,
        "最终落盘的是完整包（残缺临时文件已被丢弃，否则 wx 独占创建会 EEXIST 失败）");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("429 counts as transient; deterministic failures never retry", async () => {
    const tmp = await mkTmpDir("ff-retry-no-");
    try {
      let calls = 0;
      const r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "a.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          calls++;
          const res = new PassThrough();
          if (calls === 1) {
            res.statusCode = 429;
            res.headers = {};
            cb(res);
            res.end();
            return;
          }
          res.statusCode = 200;
          res.headers = { "content-length": String(GOOD_BODY.length) };
          cb(res);
          res.end(GOOD_BODY);
        }),
        ...FAST,
      });
      assert.equal(r.ok, true);
      assert.equal(r.attempts, 2, "429 属瞬时失败，重试一次后成功");

      const notFound = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "b.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 404;
          res.headers = {};
          cb(res);
          res.end("nope");
        }),
        ...FAST,
      });
      assert.equal(notFound.ok, false);
      assert.equal(notFound.errorCode, ERROR_CODES.NETWORK_FAILED);
      assert.equal(notFound.attempts, 1, "404 是确定性失败，不重试");

      const clBad = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "c.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = { "content-length": String(GOOD_BODY.length + 7) };
          cb(res);
          res.end(GOOD_BODY);
        }),
        ...FAST,
      });
      assert.equal(clBad.ok, false);
      assert.equal(clBad.attempts, 1, "Content-Length 矛盾不重试");

      const shaBad = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "d.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = { "content-length": String(GOOD_BODY.length) };
          cb(res);
          res.end(Buffer.from("totally-different"));
        }),
        ...FAST,
      });
      assert.equal(shaBad.ok, false);
      assert.equal(shaBad.errorCode, ERROR_CODES.CHECKSUM_MISMATCH);
      assert.equal(shaBad.attempts, 1, "校验和不符不重试");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("stops after the retry cap (3 attempts total)", async () => {
    const tmp = await mkTmpDir("ff-retry-cap-");
    let calls = 0;
    try {
      const r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "a.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          calls++;
          const res = new PassThrough();
          res.statusCode = 500;
          res.headers = {};
          cb(res);
          res.end();
        }),
        ...FAST,
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.NETWORK_FAILED);
      assert.equal(calls, 3);
      assert.equal(r.attempts, 3);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("cancel during the backoff sleep settles cancelled without another request", async () => {
    const tmp = await mkTmpDir("ff-retry-abort-");
    let calls = 0;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);   // 初次失败立即结算，10ms 后取消正落在 30ms 退避等待里
    try {
      const r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "a.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        httpsImpl: makeMockHttps((url, opts, req, cb) => {
          calls++;
          const res = new PassThrough();
          res.statusCode = 503;
          res.headers = {};
          cb(res);
          res.end();
        }),
        retryDelaysMs: [30, 30],
        retryJitter: 0,
        signal: ac.signal,
      });
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(r.attempts, 1);
      assert.equal(calls, 1, "退避中被取消不再发起新请求");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

// =============================================================================
// 5. 跨进程锁（runtime_lock.py --hold 协议）与 Data Descriptor 校验
// =============================================================================
describe("acquireInstallLock & Data Descriptor", () => {
  it("returns dependency-unavailable when python is missing", async () => {
    const tmp = await mkTmpDir("ff-lock-dep-");
    try {
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "install.lock"),
        python: async () => null,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("returns busy when lock helper outputs locked:false", async () => {
    const tmp = await mkTmpDir("ff-lock-busy-");
    const spawnImpl = makeFakeSpawn(Object.assign(() => {}, {
      onLock(cmd, args, opts, child) {
        child.stdout.end('{"locked":false}\n');
        child.exitCode = 0;
        child.emit("close", 0, null);
      },
    }));
    try {
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "install.lock"),
        python: mockPython,
        spawnImpl,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.BUSY);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquires and releases lock cleanly via stdin.end()", async () => {
    const tmp = await mkTmpDir("ff-lock-ok-");
    const spawnImpl = makeFakeSpawn(() => {});
    try {
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "install.lock"),
        python: mockPython,
        spawnImpl,
      });
      assert.equal(res.ok, true);
      await res.release();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("rejects Data Descriptor mismatch with central directory", () => {
    // 构造带 flag_bits=0x08 和错误描述符 CRC 的 ZIP
    const raw = Buffer.from("hello");
    const goodCrc = _internals.crc32(raw);
    const nameBuf = Buffer.from("LICENSE", "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0008, 6); // data descriptor flag
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(nameBuf.length, 26);
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE((goodCrc ^ 1) >>> 0, 4); // tampered CRC in descriptor
    dd.writeUInt32LE(raw.length, 8);
    dd.writeUInt32LE(raw.length, 12);
    const localChunk = Buffer.concat([lh, nameBuf, raw, dd]);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0008, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(goodCrc >>> 0, 16);
    cd.writeUInt32LE(raw.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(0, 42);
    const cdBuf = Buffer.concat([cd, nameBuf]);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(localChunk.length, 16);

    const parsed = _internals.parseCentralDirectory(Buffer.concat([localChunk, cdBuf, eocd]));
    assert.equal(parsed.ok, false);
    assert.equal(parsed.errorCode, ERROR_CODES.ARCHIVE_INVALID);
  });
});

// =============================================================================
// 6. 状态机、事务、取消、更新保留旧版、身份核对、外部版本、提权
// =============================================================================
describe("createFastfetchManager end-to-end (offline)", () => {
  const MAC_FIXTURE = path.join(FIXTURES_DIR, "fastfetch-macos-universal.zip");
  const MAC_BYTES = fs.readFileSync(MAC_FIXTURE);

  function makeGoodSpawn(ver = "2.72.0", jsonOut = '[{"type":"CPU","result":{"temperature":52.5}},{"type":"GPU","result":[{"name":"Apple M3","temperature":48.0}]}]') {
    return makeFakeSpawn((cmd, args, opts, child) => {
      if (args.includes("--version-raw")) {
        child.stdout.end(`${ver}\n`);
        child.emit("close", 0, null);
      } else {
        child.stdout.end(jsonOut);
        child.emit("close", 0, null);
      }
    });
  }

  function makeDownloadMock(buf = MAC_BYTES) {
    return makeMockHttps((url, opts, req, cb) => {
      const res = new PassThrough();
      res.statusCode = 200;
      res.headers = { "content-length": String(buf.length) };
      cb(res);
      res.end(buf);
    });
  }

  it("installs, verifies status shape (no abs paths), probes, and uninstalls", async () => {
    const tmp = await mkTmpDir("ff-mgr-");
    const events = [];
    const runtimeChanges = [];
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        onEvent: (s) => events.push(s),
        onRuntimeChanged: (r) => runtimeChanges.push(r),
        _deps: {
          httpsImpl: makeDownloadMock(),
          spawnImpl: makeGoodSpawn(),
          isolatedSlot: true,
        },
      });

      const s0 = mgr.status();
      assert.equal(s0.component, "absent");
      assert.equal(s0.apiVersion, 1);
      assert.equal(JSON.stringify(s0).includes(tmp), false);

      const inst = await mgr.install("install");
      assert.equal(inst.ok, true);
      assert.ok(inst.operationId);

      // Wait until not busy
      await mgr._waitForIdle();

      const s1 = mgr.status();
      assert.equal(s1.component, "ready");
      assert.equal(s1.sensor, "available");
      assert.equal(s1.version, "2.72.0");
      assert.equal(s1.source, "managed");
      assert.equal(runtimeChanges.includes("commit"), true);
      assert.equal(JSON.stringify(s1).includes(tmp), false);

      // Seq strictly monotonic
      for (let i = 1; i < events.length; i++) {
        assert.ok(events[i].seq > events[i - 1].seq);
      }

      // Runtime identity check passes
      const rt = await mgr.getRuntime();
      assert.ok(rt);
      assert.equal(rt.version, "2.72.0");
      assert.equal(rt.mode, "full");

      // Tampering binary triggers integrity-failed
      await fsp.appendFile(rt.binary, "tamper");
      const rtBad = await mgr.getRuntime();
      assert.equal(rtBad, null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);

      // Uninstall removes managed files
      const un = await mgr.uninstall();
      assert.equal(un.ok, true);
      assert.equal(mgr.status().component, "absent");
      assert.equal(runtimeChanges.includes("uninstall"), true);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("keeps component=ready when update fails", async () => {
    const tmp = await mkTmpDir("ff-upd-");
    let failNet = false;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        _deps: {
          httpsImpl: makeMockHttps((u, o, req, cb) => {
            const res = new PassThrough();
            if (failNet) {
              res.statusCode = 500;
              res.headers = {};
              cb(res);
              res.end();
              return;
            }
            res.statusCode = 200;
            res.headers = { "content-length": String(MAC_BYTES.length) };
            cb(res);
            res.end(MAC_BYTES);
          }),
          spawnImpl: makeGoodSpawn(),
          isolatedSlot: true,
        },
      });

      await mgr.install("install");
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");

      failNet = true;
      await mgr.install("reinstall");
      await mgr._waitForIdle();
      const s = mgr.status();
      assert.equal(s.component, "ready");
      assert.equal(s.lastOperation.phase, "failed");
      assert.equal(s.lastOperation.errorCode, ERROR_CODES.NETWORK_FAILED);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("supports cancel during download and returns stale-operation for wrong id", async () => {
    const tmp = await mkTmpDir("ff-cancel-");
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        _deps: {
          httpsImpl: makeMockHttps((u, o, req, cb) => {
            const res = new PassThrough();
            res.statusCode = 200;
            res.headers = { "content-length": String(MAC_BYTES.length) };
            cb(res);
            res.write(MAC_BYTES.subarray(0, 1024));
            // stall
          }),
          spawnImpl: makeGoodSpawn(),
          isolatedSlot: true,
        },
      });

      const started = await mgr.install("install");
      assert.equal(started.ok, true);

      const stale = await mgr.cancel("wrong-op-id");
      assert.equal(stale.ok, false);
      assert.equal(stale.errorCode, ERROR_CODES.STALE_OPERATION);

      const cancelled = await mgr.cancel(started.operationId);
      assert.equal(cancelled.ok, true);
      assert.equal(cancelled.cancelled, true);

      await mgr._waitForIdle();
      assert.equal(mgr.status().lastOperation.phase, "cancelled");
      assert.equal(mgr.status().component, "absent");
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  /* 第六轮（技能收口）：取锁等待接上事务的 AbortSignal。此前取消 / dispose() 要干等满取锁超时（已放宽到 10s），
   * 且安装事务把「等锁期间被取消、随后 helper 超时」记成 failed / dependency-unavailable。用例超时给到 8s：
   * 旧行为要等 10s 才收尾，必然超时变红。 */
  function makeManagerWaitingForLock(tmp, onHelper) {
    return createFastfetchManager({
      runtimeDir: tmp,
      platform: "darwin",
      arch: "arm64",
      osRelease: "24.3.0",
      parse: defaultParse,
      python: mockPython,
      confirm: async () => true,
      _deps: {
        httpsImpl: makeDownloadMock(),
        spawnImpl: makeStalledLockSpawn(onHelper),
        isolatedSlot: true,
      },
    });
  }

  it("cancel while the lock helper is still starting settles as cancelled within a second — helper killed, nothing staged", { timeout: 8000 }, async () => {
    const tmp = await mkTmpDir("ff-cancel-lock-");
    let helper = null;
    try {
      const mgr = makeManagerWaitingForLock(tmp, (child) => { helper = child; });
      const started = await mgr.install("install");
      assert.equal(started.ok, true);
      await new Promise((r) => setTimeout(r, 150));   // 让事务走到「等 helper 回就绪行」
      assert.ok(helper, "the lock helper has been spawned");
      assert.equal(mgr.status().operation && mgr.status().operation.phase, "resolving");

      const t0 = Date.now();
      const cancelled = await mgr.cancel(started.operationId);
      assert.equal(cancelled.ok, true);
      assert.equal(cancelled.cancelled, true);
      await mgr._waitForIdle();
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 1500, "cancel must interrupt the lock wait at once (took " + elapsed + "ms)");
      assert.equal(mgr.status().lastOperation.phase, "cancelled", "a user cancel is never reported as dependency-unavailable");
      assert.equal(mgr.status().component, "absent");
      assert.equal(helper.killed, true, "the stalled helper is killed");
      assert.equal(fs.existsSync(path.join(tmp, "tools", "fastfetch", "staging")), false, "the transaction never entered the critical section");
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("dispose() while the lock helper is still starting interrupts it and returns within a second", { timeout: 8000 }, async () => {
    const tmp = await mkTmpDir("ff-dispose-lock-");
    let helper = null;
    try {
      const mgr = makeManagerWaitingForLock(tmp, (child) => { helper = child; });
      const started = await mgr.install("install");
      assert.equal(started.ok, true);
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(helper, "the lock helper has been spawned");

      const t0 = Date.now();
      await mgr.dispose();
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 1500, "dispose() must not wait for the acquire timeout (took " + elapsed + "ms)");
      assert.equal(helper.killed, true, "the stalled helper is killed");
      assert.equal(mgr.status().lastOperation.phase, "cancelled");
      assert.equal(mgr.status().component, "absent");
      assert.equal((await mgr.install("install")).errorCode, ERROR_CODES.CANCELLED, "disposed instance stays fail-closed");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("test(): output the parser rejects is a failure (execution-failed), never ok with an error sample", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-test-parse-");
    let sampleOut = '[{"type":"CPU","result":{"temperature":52.5}},{"type":"GPU","result":[{"name":"Apple M3","temperature":48.0}]}]';
    /* 生产里的 rcFastfetchParse 对任何输出都不抛、只回 {ok:false}：这里的简化解析器遇到非法 JSON 会抛，按生产契约兜住 */
    const parseLikeProduction = (stdout) => {
      try { return defaultParse(stdout); } catch { return { ok: false, cpu: null, gpus: [], reason: "broken-json", sensorState: "error" }; }
    };
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: parseLikeProduction,
        python: mockPython,
        confirm: async () => true,
        _deps: {
          httpsImpl: makeDownloadMock(),
          spawnImpl: makeFakeSpawn((cmd, args, opts, child) => {
            if (args.includes("--version-raw")) {
              child.stdout.end("2.72.0\n");
              child.emit("close", 0, null);
              return;
            }
            child.stdout.end(sampleOut);
            child.emit("close", 0, null);   // Fastfetch 报错时退出码仍可能为 0：只有输出形状能说明失败
          }),
          isolatedSlot: true,
        },
      });
      await mgr.install("install");
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");

      const good = await mgr.test();
      assert.equal(good.ok, true);
      assert.equal(good.sample.ok, true);
      assert.equal(good.sample.sensorState, "available");

      sampleOut = '{"error":"failed to parse config"}';
      const bad = await mgr.test();
      assert.equal(bad.ok, false, "an unparseable sample must not be reported as a successful re-detect");
      assert.equal(bad.errorCode, ERROR_CODES.EXECUTION_FAILED);
      assert.equal(bad.sample, undefined);
      assert.equal(mgr.status().sensor, "error", "the sensor state is still noted for the card");

      sampleOut = "not json at all";
      const worse = await mgr.test();
      assert.equal(worse.ok, false);
      assert.equal(worse.errorCode, ERROR_CODES.EXECUTION_FAILED);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("install()/importZip(): a native dialog that throws after dispose() answers cancelled (same as uninstall/useExternal)", async () => {
    const tmp = await mkTmpDir("ff-dialog-throw-");
    try {
      let rejectDialog = null;
      const pendingDialog = () => new Promise((_, reject) => { rejectDialog = reject; });
      const base = {
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      };

      const a = createFastfetchManager(Object.assign({}, base, { confirm: pendingDialog }));
      const pInstall = a.install("install");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(typeof rejectDialog, "function");
      await a.dispose();
      rejectDialog(new Error("owner window destroyed"));
      assert.deepEqual(await pInstall, { ok: false, errorCode: ERROR_CODES.CANCELLED });

      rejectDialog = null;
      const b = createFastfetchManager(Object.assign({}, base, { pickFile: pendingDialog }));
      const pImport = b.importZip();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(typeof rejectDialog, "function");
      await b.dispose();
      rejectDialog(new Error("owner window destroyed"));
      assert.deepEqual(await pImport, { ok: false, errorCode: ERROR_CODES.CANCELLED });
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("importZip installs from local pinned ZIP and rejects user-declined", async () => {
    const tmp = await mkTmpDir("ff-imp-");
    let pickResult = null;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => pickResult,
        _deps: {
          spawnImpl: makeGoodSpawn(),
          isolatedSlot: true,
        },
      });

      const r1 = await mgr.importZip();
      assert.equal(r1.ok, false);
      assert.equal(r1.errorCode, ERROR_CODES.USER_DECLINED);

      pickResult = MAC_FIXTURE;
      const r2 = await mgr.importZip();
      assert.equal(r2.ok, true);
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("external fastfetch: never executes during detect, rejects version mismatch, uninstall preserves binary", async () => {
    if (process.platform === "linux") return;   // Linux 恒走 hwmon：没有安装 / 外部授权入口
    const tmp = await mkTmpDir("ff-ext-");
    const extBin = path.join(tmp, "ext-fastfetch");
    await fsp.writeFile(extBin, "fake-binary");
    let spawnCount = 0;
    let fakeVer = "2.71.0";
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        ...HOST_PLATFORM_OPTS,
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        _deps: {
          externalPaths: [{ path: extBin, label: "homebrew-arm" }],
          spawnImpl: makeFakeSpawn((cmd, args, opts, child) => {
            spawnCount++;
            if (args.includes("--version-raw")) {
              child.stdout.end(`${fakeVer}\n`);
            } else {
              child.stdout.end('[{"type":"CPU","result":{"temperature":50}}]');
            }
            child.emit("close", 0, null);
          }),
          isolatedSlot: true,
        },
      });

      const det = await mgr.detect();
      assert.equal(det.ok, true);
      assert.equal(spawnCount, 0);
      assert.equal(det.status.external.length, 1);
      const cid = det.status.external[0].candidateId;

      // Version mismatch rejected
      const badUse = await mgr.useExternal(cid);
      assert.equal(badUse.ok, false);
      assert.equal(badUse.errorCode, ERROR_CODES.VERSION_MISMATCH);

      // Exact pin version accepted
      fakeVer = "2.72.0";
      const okUse = await mgr.useExternal(cid);
      assert.equal(okUse.ok, true);
      assert.equal(mgr.status().source, "external");
      assert.equal(mgr.status().component, "ready");

      // Uninstall does NOT delete external binary
      const un = await mgr.uninstall();
      assert.equal(un.ok, true);
      assert.equal(fs.existsSync(extBin), true);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("Windows x64 elevated uses gpu-only mode; non-elevated uses full", async () => {
    const tmp = await mkTmpDir("ff-elev-");
    const WIN_FIXTURE = path.join(FIXTURES_DIR, "fastfetch-windows-amd64.zip");
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "win32",
        arch: "x64",
        osRelease: "10.0.22631",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => WIN_FIXTURE,
        _deps: {
          spawnImpl: makeGoodSpawn(),
          isElevatedImpl: async () => true,
          isolatedSlot: true,
        },
      });
      await mgr.importZip();
      await mgr._waitForIdle();
      const rt = await mgr.getRuntime();
      assert.ok(rt);
      assert.equal(rt.mode, "gpu-only");
      assert.equal(mgr.status().elevated, true);

      // 同目录旁落非清单文件 VERSION.dll → getRuntime() 返回 null + integrity-failed
      await fsp.writeFile(path.join(rt.cwd, "VERSION.dll"), "evil-dll");
      const rtPoisoned = await mgr.getRuntime();
      assert.equal(rtPoisoned, null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("concurrent install() invokes confirm() only once and rejects second with busy", async () => {
    const tmp = await mkTmpDir("ff-conc-");
    let confirmCalls = 0;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => {
          confirmCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return false;
        },
        _deps: {
          httpsImpl: makeDownloadMock(),
          spawnImpl: makeGoodSpawn(),
          isolatedSlot: true,
        },
      });
      const [r1, r2] = await Promise.all([mgr.install("install"), mgr.install("install")]);
      assert.equal(confirmCalls, 1);
      assert.equal(r1.ok, false);
      assert.equal(r1.errorCode, ERROR_CODES.USER_DECLINED);
      assert.equal(r2.ok, false);
      assert.equal(r2.errorCode, ERROR_CODES.BUSY);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("importZip verifies staged copy (prevents TOCTOU) and fails with checksum-mismatch + zero extraction", async () => {
    const tmp = await mkTmpDir("ff-toctou-");
    let spawnCalled = false;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => MAC_FIXTURE,
        _deps: {
          // 模拟原文件在复制瞬间被替换为同大小篡改字节
          copyImportImpl: async (src, dst) => {
            const tampered = Buffer.from(MAC_BYTES);
            tampered[0] ^= 0xff;
            await fsp.writeFile(dst, tampered);
          },
          spawnImpl: makeFakeSpawn((cmd, args, opts, child) => {
            spawnCalled = true;
            child.stdout.end("2.72.0\n");
            child.emit("close", 0, null);
          }),
          isolatedSlot: true,
        },
      });
      const r = await mgr.importZip();
      assert.equal(r.ok, true);
      await mgr._waitForIdle();
      assert.equal(mgr.status().error, ERROR_CODES.CHECKSUM_MISMATCH);
      assert.equal(spawnCalled, false);
      assert.equal(fs.existsSync(path.join(tmp, "tools", "fastfetch", "versions")), false);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("probe() returns busy during uninstall sampling barrier instead of no-runtime", async () => {
    const tmp = await mkTmpDir("ff-barrier-");
    let releaseFirstProbe;
    let probeCalls = 0;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        pickFile: async () => MAC_FIXTURE,
        _deps: {
          spawnImpl: makeFakeSpawn((cmd, args, opts, child) => {
            if (args.includes("--version-raw")) {
              child.stdout.end("2.72.0\n");
              child.emit("close", 0, null);
              return;
            }
            probeCalls += 1;
            if (probeCalls === 2) {
              // 第一次手动 probe 挂起，等待卸载屏障触发
              releaseFirstProbe = () => {
                child.stdout.end('[{"type":"CPU","result":{"temperature":50}}]');
                child.emit("close", 0, null);
              };
              return;
            }
            child.stdout.end('[{"type":"CPU","result":{"temperature":50}}]');
            child.emit("close", 0, null);
          }),
          isolatedSlot: true,
        },
      });
      await mgr.importZip();
      await mgr._waitForIdle();

      const p1 = mgr.probe();
      // 等第一次手动 probe 真正起进程（而不是睡固定 20ms：机器负载高时 getRuntime() 还没返回，卸载栅栏看不到它）
      // ——按截止时间有界等真实落地（5s）：固定 400×5ms 迭代窗在负载下会先于 spawn 链到期（与 :1713 同族）；
      // 等不到照红，不吞真失败。
      const spawnDeadline = Date.now() + 5000;
      while (probeCalls < 2 && Date.now() < spawnDeadline) await new Promise((r) => setTimeout(r, 5));
      assert.equal(probeCalls, 2, "manual probe must have spawned before uninstall starts");
      const unPromise = mgr.uninstall();
      await new Promise((r) => setTimeout(r, 20));

      // 屏障期间再次 probe 应立即返回 busy
      const pDuringBarrier = await mgr.probe();
      assert.equal(pDuringBarrier.ok, false);
      assert.equal(pDuringBarrier.errorCode, "busy");

      releaseFirstProbe();
      await p1;
      const un = await unPromise;
      assert.equal(un.ok, true);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("getRuntime() detects current.json updates written by another instance without invalidate()", async () => {
    const tmp = await mkTmpDir("ff-fresh-");
    try {
      const mgrA = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      });
      // 初始未安装
      assert.equal(await mgrA.getRuntime(), null);

      // 另一实例安装完成写入 current.json
      const mgrB = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => MAC_FIXTURE,
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      });
      await mgrB.importZip();
      await mgrB._waitForIdle();

      // mgrA 无需 invalidate() 即刻发现新指针
      const rt = await mgrA.getRuntime();
      assert.ok(rt);
      assert.equal(rt.version, "2.72.0");
      await mgrA.dispose();
      await mgrB.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("writeExclusiveFile rejects existing file (wx)", async () => {
    const tmp = await mkTmpDir("ff-wx-");
    const target = path.join(tmp, "sensor-config.json");
    try {
      await _internals.writeExclusiveFile(target, "{}", 0o644);
      await assert.rejects(() => _internals.writeExclusiveFile(target, "{}", 0o644), { code: "EEXIST" });
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("B2: seq stays strictly monotonic across hot-reload non-isolated managers", async () => {
    const tmp = await mkTmpDir("ff-b2-seq-");
    const prevSlot = globalThis.__zusageFastfetchManagerSlot;
    delete globalThis.__zusageFastfetchManagerSlot;
    try {
      const mgr1 = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        _deps: { spawnImpl: makeGoodSpawn() },
      });
      const s1a = mgr1.status();
      const s1b = mgr1.status();
      assert.ok(s1b.seq > s1a.seq);
      await mgr1.dispose();

      const mgr2 = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        _deps: { spawnImpl: makeGoodSpawn() },
      });
      const s2a = mgr2.status();
      assert.ok(s2a.seq > s1b.seq, `hot-reloaded manager seq (${s2a.seq}) must exceed previous (${s1b.seq})`);
      await mgr2.dispose();
    } finally {
      if (prevSlot === undefined) delete globalThis.__zusageFastfetchManagerSlot;
      else globalThis.__zusageFastfetchManagerSlot = prevSlot;
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("F1: failed/cancelled install transaction and failed useExternal invoke onRuntimeChanged", async () => {
    const tmp = await mkTmpDir("ff-f1-notify-");
    const reasons = [];
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => path.join(tmp, "missing.zip"),
        onRuntimeChanged: (reason) => reasons.push(reason),
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      });
      await mgr.importZip();
      await mgr._waitForIdle();
      assert.ok(reasons.includes("op-failed"), `expected op-failed, got ${JSON.stringify(reasons)}`);

      // useExternal 失败后也应通知 onRuntimeChanged
      const extBin = path.join(tmp, "fastfetch");
      await fsp.writeFile(extBin, "#!/bin/sh\necho 0.0.1\n", { mode: 0o755 });
      const badSpawn = (cmd, args) => {
        if (args && args.includes("--version-raw")) {
          const ee = new EventEmitter();
          ee.stdout = new PassThrough();
          ee.stderr = new PassThrough();
          ee.stdin = new PassThrough();
          ee.kill = () => {};
          process.nextTick(() => { ee.stdout.end("0.0.1\n"); ee.stderr.end(); ee.emit("close", 0, null); });
          return ee;
        }
        return makeGoodSpawn()(cmd, args);
      };
      const extReasons = [];
      const extEvents = [];
      const mgr2 = createFastfetchManager({
        runtimeDir: tmp,
        ...HOST_PLATFORM_OPTS,
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        onEvent: (s) => extEvents.push(s.component),
        onRuntimeChanged: (reason) => extReasons.push(reason),
        _deps: { spawnImpl: badSpawn, externalPaths: [{ path: extBin, label: "homebrew-arm" }], isolatedSlot: true },
      });
      const det = await mgr2.detect();
      assert.equal(det.ok, true);
      const res = await mgr2.useExternal(det.status.external[0].candidateId);
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.VERSION_MISMATCH);
      assert.ok(extEvents.includes("authorizing"), `expected authorizing transition, got ${JSON.stringify(extEvents)}`);
      assert.equal(mgr2.status().component, "external-found", "failed useExternal restores previous component");
      assert.ok(extReasons.includes("op-failed"), `expected op-failed on failed useExternal, got ${JSON.stringify(extReasons)}`);

      await mgr.dispose();
      await mgr2.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("M4 & F3: uninstall emits uninstalling; probe returns busy during testing (uninstall degrades to partialCleanup instead of failing once entered)", async () => {
    const tmp = await mkTmpDir("ff-m4-f3-");
    const events = [];
    let releaseTesting = null;
    let probeDuringTesting = null;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        pickFile: async () => MAC_FIXTURE,
        onEvent: (s) => events.push(s.component),
        _deps: {
          isolatedSlot: true,
          spawnImpl: (cmd, args, opts) => {
            if (args && args.includes("--version-raw")) {
              const ee = new EventEmitter();
              ee.stdout = new PassThrough();
              ee.stderr = new PassThrough();
              ee.stdin = new PassThrough();
              ee.kill = () => {};
              new Promise((r) => { releaseTesting = r; }).then(() => {
                ee.stdout.end("2.72.0\n");
                ee.stderr.end();
                ee.emit("close", 0, null);
              });
              return ee;
            }
            return makeGoodSpawn()(cmd, args, opts);
          },
        },
      });
      const imp = await mgr.importZip();
      assert.equal(imp.ok, true);
      // 等待进入 testing 并卡在 --version-raw：按截止时间有界等真实落地（5s）——固定 50×10ms
      // 迭代窗在慢 runner/负载下会先于 mock spawn 异步链到期（围猎 r3 实证 2 绿 1 红）；
      // 等不到照红，不吞真失败。
      const testingDeadline = Date.now() + 5000;
      while (!releaseTesting && Date.now() < testingDeadline) await new Promise((r) => setTimeout(r, 10));
      assert.ok(releaseTesting, "should reach testing phase");
      probeDuringTesting = await mgr.probe();
      assert.equal(probeDuringTesting.ok, false);
      assert.equal(probeDuringTesting.errorCode, "busy");
      releaseTesting();
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");

      events.length = 0;
      const un = await mgr.uninstall();
      assert.equal(un.ok, true);
      assert.ok(events.includes("uninstalling"), `expected uninstalling transition, got ${JSON.stringify(events)}`);
      assert.equal(mgr.status().component, "absent");
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("R2 Security Red-Team Regressions (S-B1..S-m3)", () => {
  const MAC_FIXTURE = path.join(FIXTURES_DIR, "fastfetch-macos-universal.zip");

  function defaultParse(stdout) {
    const arr = JSON.parse(stdout);
    const hasCpu = arr.some((m) => m.type === "CPU" && m.result && typeof m.result.temperature === "number");
    return { ok: true, sensorState: hasCpu ? "available" : "unavailable" };
  }

  const mockPython = async () => ({ cmd: process.execPath, args: [] });

  function makeGoodSpawn() {
    return (cmd, args) => {
      const ee = new EventEmitter();
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.stdin = new PassThrough();
      ee.kill = () => {};
      process.nextTick(() => {
        if (args && args.includes("--hold")) {
          ee.stdout.write('{"locked":true}\n');
          ee.stdin.on("end", () => ee.emit("close", 0, null));
          return;
        }
        if (args && args.includes("--version-raw")) {
          ee.stdout.end("2.72.0\n");
        } else {
          ee.stdout.end(JSON.stringify([{ type: "CPU", result: { temperature: 45 } }]));
        }
        ee.stderr.end();
        ee.emit("close", 0, null);
      });
      return ee;
    };
  }

  it("S-B1: update/reinstall require managed ready state and native confirm", async () => {
    const tmp = await mkTmpDir("ff-sb1-");
    let confirmCalls = 0;
    let confirmAllow = false;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => { confirmCalls += 1; return confirmAllow; },
        pickFile: async () => MAC_FIXTURE,
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      });
      // absent 态调 reinstall/update → not-installed，confirmCalls === 0
      const r1 = await mgr.install("reinstall");
      assert.deepEqual(r1, { ok: false, errorCode: ERROR_CODES.NOT_INSTALLED });
      const r2 = await mgr.install("update");
      assert.deepEqual(r2, { ok: false, errorCode: ERROR_CODES.NOT_INSTALLED });
      assert.equal(confirmCalls, 0);
      assert.equal(mgr.status().component, "absent");

      // 先正常导入至 ready
      const imp = await mgr.importZip();
      assert.equal(imp.ok, true);
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");

      // ready 态调 reinstall 且 confirm=false → user-declined、状态零变化
      confirmAllow = false;
      const r3 = await mgr.install("reinstall");
      assert.deepEqual(r3, { ok: false, errorCode: ERROR_CODES.USER_DECLINED });
      assert.equal(confirmCalls, 1);
      assert.equal(mgr.status().component, "ready");
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("S-B2: symlinked versions/ or tools/ cannot write/wipe outside runtimeDir or bypass getRuntime", async () => {
    // Windows：目录符号链接改用 junction（无需提权；libuv lstat 把挂载点报为 symlink），
    // 守卫是宿主 fs 层的 lstat/realpath 链，与参数 platform 无关——规格 §12「符号链接或 junction」对齐
    const dirLink = (target, link) =>
      fsp.symlink(target, link, process.platform === "win32" ? "junction" : undefined);
    const tmp = await mkTmpDir("ff-sb2-");
    const victimDir = await mkTmpDir("ff-sb2-victim-");
    const preciousDir = path.join(victimDir, "precious-folder");
    const preciousFile = path.join(preciousDir, "secret.txt");
    try {
      await fsp.mkdir(preciousDir, { recursive: true });
      await fsp.writeFile(preciousFile, "keep-me");
      const ffRoot = path.join(tmp, "tools", "fastfetch");
      await fsp.mkdir(ffRoot, { recursive: true });
      await dirLink(victimDir, path.join(ffRoot, "versions"));

      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async () => true,
        pickFile: async () => MAC_FIXTURE,
        _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
      });
      await mgr.importZip();
      await mgr._waitForIdle();
      assert.equal(fs.existsSync(preciousFile), true, "import must not wipe symlinked versions target");
      assert.equal(mgr.status().lastOperation.phase, "failed");

      // 卸载也不得删外部目录
      await fsp.writeFile(path.join(ffRoot, "current.json"), JSON.stringify({
        schemaVersion: 1,
        source: "managed",
        version: "2.72.0",
        assetId: "darwin-universal",
        dir: "versions/precious-folder",
      }));
      await mgr.uninstall();
      assert.equal(fs.existsSync(preciousFile), true, "uninstall must not delete outside runtimeDir");
      await mgr.dispose();

      // 场景 3：正常安装后把 tools/ 换成符号链接 → getRuntime 必须返回 null + integrity-failed
      const tmp2 = await mkTmpDir("ff-sb2-tools-");
      const outside = await mkTmpDir("ff-sb2-out-");
      try {
        const mgr2 = createFastfetchManager({
          runtimeDir: tmp2,
          platform: "darwin",
          arch: "arm64",
          osRelease: "24.3.0",
          parse: defaultParse,
          python: mockPython,
          pickFile: async () => MAC_FIXTURE,
          _deps: { spawnImpl: makeGoodSpawn(), isolatedSlot: true },
        });
        await mgr2.importZip();
        await mgr2._waitForIdle();
        assert.ok(await mgr2.getRuntime());
        await fsp.rename(path.join(tmp2, "tools"), path.join(outside, "tools"));
        await dirLink(path.join(outside, "tools"), path.join(tmp2, "tools"));
        assert.equal(await mgr2.getRuntime(), null);
        assert.equal(mgr2.status().error, ERROR_CODES.INTEGRITY_FAILED);
        await mgr2.dispose();
      } finally {
        await fsp.rm(tmp2, { recursive: true, force: true });
        await fsp.rm(outside, { recursive: true, force: true });
      }
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
      await fsp.rm(victimDir, { recursive: true, force: true });
    }
  });

  it("S-B3: tampered sensor-config.json or forged binary+install.json rejected by getRuntime with zero spawns", async () => {
    const tmp = await mkTmpDir("ff-sb3-");
    let spawns = 0;
    try {
      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        pickFile: async () => MAC_FIXTURE,
        _deps: {
          isolatedSlot: true,
          spawnImpl: (cmd, args, opts) => {
            if (args && !args.includes("--hold")) spawns += 1;
            return makeGoodSpawn()(cmd, args, opts);
          },
        },
      });
      await mgr.importZip();
      await mgr._waitForIdle();
      const rt = await mgr.getRuntime();
      assert.ok(rt);
      spawns = 0;

      // 1. 篡改 sensor-config.json（注入 command 模块）
      const origCfg = await fsp.readFile(rt.config, "utf8");
      await fsp.writeFile(rt.config, JSON.stringify({ logo: { type: "none" }, modules: [{ type: "command", text: "echo pwned" }] }));
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      const pr1 = await mgr.probe();
      assert.equal(pr1.ok, false);
      assert.equal(spawns, 0);
      await fsp.writeFile(rt.config, origCfg);
      assert.ok(await mgr.getRuntime());

      // 2. 伪造二进制 + 伪造 install.json 哈希
      const forgedBin = Buffer.from("#!/bin/sh\necho forged\n");
      const forgedSha = sha256Buf(forgedBin);
      await fsp.writeFile(rt.binary, forgedBin);
      const installJsonPath = path.join(rt.cwd, "install.json");
      const rec = JSON.parse(await fsp.readFile(installJsonPath, "utf8"));
      rec.files.fastfetch.sha256 = forgedSha;
      await fsp.writeFile(installJsonPath, JSON.stringify(rec));
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      const pr2 = await mgr.probe();
      assert.equal(pr2.ok, false);
      assert.equal(spawns, 0);
      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("S-M1: isElevated uses absolute System32\\whoami.exe with safe cwd/env and fallback SystemRoot", async () => {
    const calls = [];
    const fakeExec = (file, args, opts, cb) => {
      calls.push({ file, args, opts });
      cb(null, "S-1-16-8192");
    };
    const r1 = await _internals.isElevated({ platform: "win32", env: { SystemRoot: "D:\\Win" }, execFileImpl: fakeExec });
    assert.equal(r1, false);
    assert.equal(calls[0].file, "D:\\Win\\System32\\whoami.exe");
    assert.equal(calls[0].opts.cwd, "D:\\Win\\System32");
    assert.equal(calls[0].opts.env.SystemRoot, "D:\\Win");

    // 非法 SystemRoot 回退 C:\Windows
    const r2 = await _internals.isElevated({ platform: "win32", env: { SystemRoot: "..\\..\\evil" }, execFileImpl: fakeExec });
    assert.equal(r2, false);
    assert.equal(calls[1].file, "C:\\Windows\\System32\\whoami.exe");
    assert.equal(calls[1].opts.cwd, "C:\\Windows\\System32");
  });

  it("S-M2: copyRegularFileExclusive rejects Windows UNC and device paths before any FS call", async () => {
    const tmp = await mkTmpDir("ff-sm2-");
    let fsTouched = 0;
    const fakeFsp = {
      open: async () => { fsTouched += 1; throw new Error("should not open"); },
      lstat: async () => { fsTouched += 1; throw new Error("should not lstat"); },
    };
    try {
      for (const badPath of [
        "\\\\attacker.example\\share\\ff.zip",
        "//attacker.example/share/ff.zip",
        "\\\\?\\UNC\\attacker.example\\share\\ff.zip",
        "\\\\.\\PhysicalDrive0",
      ]) {
        await assert.rejects(
          () => _internals.copyRegularFileExclusive(badPath, path.join(tmp, "out.zip"), 1024, "win32", fakeFsp),
          (err) => err && err.errorCode === ERROR_CODES.ARCHIVE_INVALID
        );
      }
      assert.equal(fsTouched, 0);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("S-M3: ZIP parser rejects all 8 R2 red-team vectors (DD non-zero LFH, CD-EOCD gap, SFX, flags, sticky, volume label, names)", () => {
    // 1. DD matches CD but LFH non-zero forged
    const data = Buffer.from("hello");
    const crc = _internals.crc32(data);
    const ddBuf = buildZip([{ name: "a.txt", data, flags: 0x0008, crcOverride: crc, compSizeOverride: data.length, uncompSizeOverride: data.length }]);
    // buildZip puts crc/size in LFH directly; with flags&0x08 our parser must reject non-zero LFH
    assert.equal(_internals.parseCentralDirectory(ddBuf).ok, false);

    // 2. gap between CD and EOCD
    const base = buildZip([{ name: "a.txt", data: "hi" }]);
    const eocdOff = base.length - 22;
    const gapZip = Buffer.concat([base.subarray(0, eocdOff), Buffer.from("GAP!"), base.subarray(eocdOff)]);
    assert.equal(_internals.parseCentralDirectory(gapZip).ok, false);

    // 3. leading SFX prefix before LFH0
    const sfxBase = buildZip([{ name: "a.txt", data: "hi" }]);
    const sfxPrefix = Buffer.from("MZ_SFX_PREFIX");
    const sfxCdOff = sfxBase.readUInt32LE(sfxBase.length - 6);
    const sfxZip = Buffer.concat([sfxPrefix, sfxBase]);
    sfxZip.writeUInt32LE(sfxCdOff + sfxPrefix.length, sfxZip.length - 6);
    // fix CD localHeaderOffset
    sfxZip.writeUInt32LE(sfxPrefix.length, sfxCdOff + sfxPrefix.length + 42);
    assert.equal(_internals.parseCentralDirectory(sfxZip).ok, false);

    // 4. CD encrypted bit13 (0x2000) & 5. patched data bit5 (0x0020)
    assert.equal(_internals.parseCentralDirectory(buildZip([{ name: "a.txt", data: "hi", flags: 0x2000 }])).ok, false);
    assert.equal(_internals.parseCentralDirectory(buildZip([{ name: "a.txt", data: "hi", flags: 0x0020 }])).ok, false);

    // 6. Sticky bit 0o101755
    assert.equal(_internals.parseCentralDirectory(buildZip([{ name: "a.txt", data: "hi", extAttr: (0o101755 << 16) >>> 0 }])).ok, false);

    // 7. DOS volume label 0x0008
    assert.equal(_internals.parseCentralDirectory(buildZip([{ name: "a.txt", data: "hi", extAttr: 0x0008 }])).ok, false);

    // 8. NTFS COM0/LPT0/superscripts/illegal chars/C1 control chars
    for (const badName of ["COM0", "LPT0.txt", "COM\u00b9.txt", "LPT\u00b2", "a<b.txt", "a>b.txt", 'a"b.txt', "a|b.txt", "a?b.txt", "a*b.txt", "a\x85b.txt"]) {
      assert.equal(_internals.validateEntryName(badName).ok, false, `expected ${JSON.stringify(badName)} to be rejected`);
    }
  });

  it("S-M4: detectExternal rejects world-writable binary/dir and /tmp targets; useExternal passes realpath to confirm", async () => {
    // win32 宿主保留跳过：world-writable mode bit / uid / POSIX_UNSAFE_PREFIXES 属 darwin/linux 分支语义，
    // Windows 文件恒 stat 0666、目录恒 0777，构造不出 darwin 信任门接受的夹具（宿主 fs 固有限制）；
    // win32 信任分支（路径形态+realpath）由下方 NF-2c/R4-1b/R4-1d 的 win32 参数版本覆盖。
    if (process.platform === "win32") return;
    const homeBase = await fsp.mkdtemp(path.join(os.homedir(), ".ff-sm4-test-"));
    try {
      // world-writable file/dir rejected
      const badDir = path.join(homeBase, "ww");
      await fsp.mkdir(badDir, { mode: 0o777 });
      await fsp.chmod(badDir, 0o777);
      const badBin = path.join(badDir, "fastfetch");
      await fsp.writeFile(badBin, "#!/bin/sh\necho 2.72.0\n", { mode: 0o777 });
      await fsp.chmod(badBin, 0o777);
      const foundBad = await _internals.detectExternal({
        platform: "darwin",
        externalPaths: [{ path: badBin, label: "ww-test" }],
      });
      assert.equal(foundBad.length, 0, "world-writable target must be rejected");

      // safe dir/file accepted and confirm receives realpath
      const safeDir = path.join(homeBase, "safe");
      await fsp.mkdir(safeDir, { mode: 0o755 });
      const safeBin = path.join(safeDir, "fastfetch");
      await fsp.writeFile(safeBin, "#!/bin/sh\necho 2.72.0\n", { mode: 0o755 });
      const safeReal = await fsp.realpath(safeBin);
      let confirmInfo = null;
      const mgr = createFastfetchManager({
        runtimeDir: homeBase,
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
        parse: defaultParse,
        python: mockPython,
        confirm: async (kind, info) => { confirmInfo = { kind, info }; return false; },
        _deps: { spawnImpl: makeGoodSpawn(), externalPaths: [{ path: safeBin, label: "safe-ext" }], isolatedSlot: true },
      });
      const det = await mgr.detect();
      assert.equal(det.status.external.length, 1);
      const res = await mgr.useExternal(det.status.external[0].candidateId);
      assert.equal(res.errorCode, ERROR_CODES.USER_DECLINED);
      assert.equal(confirmInfo.kind, "use-external");
      assert.equal(confirmInfo.info.realpath, safeReal);
      await mgr.dispose();
    } finally {
      await fsp.rm(homeBase, { recursive: true, force: true });
    }
  });

  it("S-m1(2): acquireInstallLock does not duplicate py -3 when both pre and args exist", async () => {
    const tmp = await mkTmpDir("ff-sm1-");
    let spawnedArgs = null;
    try {
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: async () => ({ cmd: "py", args: ["-3"], pre: ["-3"] }),
        spawnImpl: (cmd, args) => {
          spawnedArgs = args;
          const ee = new EventEmitter();
          ee.stdout = new PassThrough();
          ee.stderr = new PassThrough();
          ee.stdin = new PassThrough();
          ee.kill = () => {};
          process.nextTick(() => {
            ee.stdout.write('{"locked":true}\n');
            ee.stdin.on("end", () => ee.emit("close", 0, null));
          });
          return ee;
        },
      });
      assert.equal(res.ok, true);
      assert.deepEqual(spawnedArgs, [
        "-3",
        path.join(tmp, "runtime_lock.py"),
        "--hold",
        path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
      ]);
      await res.release();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("S-m2: validateManifest rejects short commit and traversal installName", () => {
    const clone = JSON.parse(JSON.stringify(MANIFEST));
    clone.commit = "1234abcd";
    assert.equal(_internals.validateManifest(clone).ok, false);

    const clone2 = JSON.parse(JSON.stringify(MANIFEST));
    clone2.assets["darwin-universal"].runtimeFiles[0].installName = "../evil";
    assert.equal(_internals.validateManifest(clone2).ok, false);
  });

  it("S-m3: downloadPinned rejects truncated stream with res.complete === false", async () => {
    const tmp = await mkTmpDir("ff-sm3-");
    try {
      const res = await _internals.downloadPinned({
        url: "https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/a.zip",
        destPath: path.join(tmp, "a.zip"),
        expectedSize: 5,
        expectedSha256: sha256Buf(Buffer.from("hello")),
        allowedHosts: ["github.com"],
        httpsImpl: {
          get: (url, opts, cb) => {
            const req = new EventEmitter();
            req.destroy = () => {};
            setImmediate(() => {
              const r = new EventEmitter();
              r.statusCode = 200;
              r.headers = { "content-length": "5" };
              r.complete = false;
              r.pause = () => {};
              r.resume = () => {};
              r.destroy = () => {};
              cb(r);
              setImmediate(() => {
                r.emit("data", Buffer.from("hello"));
                r.emit("end");
              });
            });
            return req;
          },
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.NETWORK_FAILED);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("R3 hardening locks: mutation survivors turned into regressions", () => {
  const MAC_FIXTURE = path.join(FIXTURES_DIR, "fastfetch-macos-universal.zip");
  const mockPython = async () => ({ cmd: process.execPath, args: [] });
  function defaultParse(stdout) {
    const arr = JSON.parse(stdout);
    const hasCpu = arr.some((m) => m.type === "CPU" && m.result && typeof m.result.temperature === "number");
    return { ok: true, sensorState: hasCpu ? "available" : "unavailable" };
  }
  function fakeProc(respond) {
    const ee = new EventEmitter();
    ee.stdout = new PassThrough();
    ee.stderr = new PassThrough();
    ee.stdin = new PassThrough();
    ee.kill = () => {};
    process.nextTick(() => respond(ee));
    return ee;
  }
  function goodSpawn() {
    return (cmd, args) => fakeProc((ee) => {
      if (args && args.includes("--hold")) {
        ee.stdout.write('{"locked":true}\n');
        ee.stdin.on("end", () => ee.emit("close", 0, null));
        return;
      }
      ee.stdout.end(args && args.includes("--version-raw") ? "2.72.0\n" : JSON.stringify([{ type: "CPU", result: { temperature: 45 } }]));
      ee.stderr.end();
      ee.emit("close", 0, null);
    });
  }
  function mgrOpts(runtimeDir, extra) {
    return Object.assign({
      runtimeDir,
      platform: "darwin",
      arch: "arm64",
      osRelease: "24.3.0",
      parse: defaultParse,
      python: mockPython,
      pickFile: async () => MAC_FIXTURE,
      _deps: { spawnImpl: goodSpawn(), isolatedSlot: true },
    }, extra || {});
  }
  async function importToReady(mgr) {
    assert.equal((await mgr.importZip()).ok, true);
    await mgr._waitForIdle();
    assert.equal(mgr.status().component, "ready");
  }

  it("ZIP strictness: every rule rejects an input that is valid for all the other rules", () => {
    const P = _internals.parseCentralDirectory;
    assert.equal(P(buildZip([{ name: "a.txt", data: "hi" }])).ok, true, "control: builder output parses");

    // DOS directory attribute on a file entry / reparse point attribute
    assert.equal(P(buildZip([{ name: "a.txt", data: "hi", extAttr: 0x0010 }])).ok, false);
    assert.equal(P(buildZip([{ name: "a.txt", data: "hi", extAttr: 0x0400 }])).ok, false);

    // multi-disk EOCD (disk number 1)
    const multi = buildZip([{ name: "a.txt", data: "hi" }]);
    multi.writeUInt16LE(1, multi.length - 22 + 4);
    assert.equal(P(multi).ok, false);

    // unparsed bytes inside the central directory span (cdSize inflated so CD still ends at EOCD)
    const base = buildZip([{ name: "a.txt", data: "hi" }]);
    const trailing = Buffer.concat([base.subarray(0, base.length - 22), Buffer.from("junk"), base.subarray(base.length - 22)]);
    trailing.writeUInt32LE(base.readUInt32LE(base.length - 10) + 4, trailing.length - 10);
    assert.equal(P(trailing).ok, false);

    // declared compressed size (LFH and CD agree) runs into the central directory
    assert.equal(P(buildZip([{ name: "a.txt", data: "hi", compSizeOverride: 100 }])).ok, false);

    // entry 1's declared size swallows entry 2's whole local record
    assert.equal(P(buildZip([{ name: "a.txt", data: "AAAA", compSizeOverride: 41 }, { name: "b.txt", data: "BB" }])).ok, false);
    assert.equal(P(buildZip([{ name: "a.txt", data: "AAAA" }, { name: "b.txt", data: "BB" }])).ok, true, "control: honest sizes parse");

    // local header name differs from central directory name (same length)
    assert.equal(P(buildZip([{ name: "a.txt", data: "hi", localNameOverride: "b.txt" }])).ok, false);

    // entry name bytes are not valid UTF-8
    const badName = Buffer.from([0x61, 0x80, 0x81, 0x2e, 0x74, 0x78, 0x74]);
    assert.equal(P(buildZip([{ name: badName, data: "hi" }])).ok, false);

    // valid data descriptor but non-zero crc/sizes in the local header
    const data = Buffer.from("hello");
    const crc = _internals.crc32(data);
    const mkLh = (forged) => {
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x0008, 6);
      lh.writeUInt32LE(forged ? crc : 0, 14);
      lh.writeUInt32LE(forged ? 5 : 0, 18);
      lh.writeUInt32LE(forged ? 5 : 0, 22);
      lh.writeUInt16LE(5, 26);
      return lh;
    };
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    dd.writeUInt32LE(5, 8);
    dd.writeUInt32LE(5, 12);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0008, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(5, 20);
    cd.writeUInt32LE(5, 24);
    cd.writeUInt16LE(5, 28);
    const cdBuf = Buffer.concat([cd, Buffer.from("a.txt")]);
    const mkZip = (lh) => {
      const local = Buffer.concat([lh, Buffer.from("a.txt"), data, dd]);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(1, 8);
      eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(local.length, 16);
      return Buffer.concat([local, cdBuf, eocd]);
    };
    assert.equal(P(mkZip(mkLh(true))).ok, false, "forged LFH fields with a valid descriptor");
    assert.equal(P(mkZip(mkLh(false))).ok, true, "control: zeroed LFH fields with the same descriptor");
  });

  it("downloadPinned pins TLS options and identity encoding; rejects non-identity Content-Encoding", async () => {
    const body = Buffer.from("hello");
    const run = async (headers) => {
      const tmp = await mkTmpDir("ff-r3-dl-");
      let seenOpts = null;
      const httpsImpl = makeMockHttps((url, opts, req, cb) => {
        seenOpts = opts;
        const res = new PassThrough();
        res.statusCode = 200;
        res.headers = headers;
        res.complete = true;
        cb(res);
        res.write(body);
        res.end();
      });
      try {
        const r = await _internals.downloadPinned({
          url: "https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/a.zip",
          destPath: path.join(tmp, "a.zip"),
          expectedSize: body.length,
          expectedSha256: sha256Buf(body),
          httpsImpl,
        });
        return { r, seenOpts };
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    };
    const ok = await run({ "content-length": "5" });
    assert.equal(ok.r.ok, true);
    assert.equal(ok.seenOpts.rejectUnauthorized, true);
    assert.equal(ok.seenOpts.minVersion, "TLSv1.2");
    assert.equal(ok.seenOpts.headers["Accept-Encoding"], "identity");
    const gz = await run({ "content-length": "5", "content-encoding": "gzip" });
    assert.equal(gz.r.ok, false);
    assert.equal(gz.r.errorCode, ERROR_CODES.NETWORK_FAILED);
  });

  it("safeEnv whitelists PATH and pins NO_CONFIG on both platforms", () => {
    const win = _internals.safeEnv("win32", "C:\\x", { PATH: "C:\\evil", SystemRoot: "D:\\Win", NODE_OPTIONS: "--require C:\\evil.js", TEMP: "C:\\T" });
    assert.equal(win.PATH, "D:\\Win\\System32;D:\\Win");
    assert.equal(win.NO_CONFIG, "1");
    assert.equal(win.NO_COLOR, "1");
    assert.equal(win.NODE_OPTIONS, undefined);
    assert.equal(win.TEMP, "C:\\T");
    const posix = _internals.safeEnv("darwin", "/tmp/x", { PATH: "/evil", NODE_OPTIONS: "--require /evil.js", HOME: "/real" });
    assert.equal(posix.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
    assert.equal(posix.NO_CONFIG, "1");
    assert.equal(posix.NO_COLOR, "1");
    assert.equal(posix.NODE_OPTIONS, undefined);
    assert.equal(posix.HOME, "/tmp/x");
  });

  it("both spawn sites use shell:false + windowsHide:true; operation ids are 128-bit hex", async () => {
    const tmp = await mkTmpDir("ff-r3-spawn-");
    const seen = [];
    const spawnImpl = (cmd, args, opts) => {
      seen.push({ args: Array.from(args || []), opts });
      return goodSpawn()(cmd, args);
    };
    const mgr = createFastfetchManager(mgrOpts(tmp, { _deps: { spawnImpl, isolatedSlot: true } }));
    try {
      const imp = await mgr.importZip();
      assert.equal(imp.ok, true);
      assert.match(imp.operationId, /^[0-9a-f]{32}$/);
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");
      const lockSpawn = seen.find((s) => s.args.includes("--hold"));
      const ffSpawn = seen.find((s) => s.args.includes("--version-raw"));
      assert.ok(lockSpawn && ffSpawn, "both the lock helper and fastfetch were spawned");
      for (const s of [lockSpawn, ffSpawn]) {
        assert.equal(s.opts.shell, false);
        assert.equal(s.opts.windowsHide, true);
      }
    } finally {
      await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("copyRegularFileExclusive: exact size both ways, symlink source rejected (POSIX), sha256 returned", async () => {
    const tmp = await mkTmpDir("ff-r3-copy-");
    const src = path.join(tmp, "src.zip");
    try {
      await fsp.writeFile(src, "hello");
      const isMismatch = (e) => e && e.errorCode === ERROR_CODES.CHECKSUM_MISMATCH;
      await assert.rejects(() => _internals.copyRegularFileExclusive(src, path.join(tmp, "o1.zip"), 4, "darwin", fsp), isMismatch);
      await assert.rejects(() => _internals.copyRegularFileExclusive(src, path.join(tmp, "o2.zip"), 6, "darwin", fsp), isMismatch);
      if (process.platform !== "win32") {
        const link = path.join(tmp, "link.zip");
        await fsp.symlink(src, link);
        await assert.rejects(() => _internals.copyRegularFileExclusive(link, path.join(tmp, "o3.zip"), 5, "darwin", fsp),
          (e) => e && e.errorCode === ERROR_CODES.ARCHIVE_INVALID);
      }
      const res = await _internals.copyRegularFileExclusive(src, path.join(tmp, "ok.zip"), 5, "darwin", fsp);
      assert.equal(res.bytes, 5);
      assert.equal(res.sha256, sha256Buf(Buffer.from("hello")));
      assert.equal(await fsp.readFile(path.join(tmp, "ok.zip"), "utf8"), "hello");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: helper that overflows stdout without a verdict line is dependency-unavailable", async () => {
    const tmp = await mkTmpDir("ff-r3-lock-");
    try {
      const t0 = Date.now();
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: mockPython,
        spawnImpl: () => fakeProc((ee) => {
          ee.stdout.write("x".repeat(2000));
          ee.stdin.on("end", () => ee.emit("close", 0, null));
        }),
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.ok(Date.now() - t0 < 2500, "output overflow must fail fast instead of waiting for the 10s acquire timeout");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: the default wait for the ready line is never below 10s (a Windows interpreter cold start can exceed 5s)", () => {
    assert.equal(typeof _internals.LOCK_ACQUIRE_TIMEOUT_MS, "number");
    assert.ok(_internals.LOCK_ACQUIRE_TIMEOUT_MS >= 10000, "LOCK_ACQUIRE_TIMEOUT_MS=" + _internals.LOCK_ACQUIRE_TIMEOUT_MS);
  });

  it("acquireInstallLock: a helper that never answers the ready line is killed at timeoutMs → dependency-unavailable", { timeout: 10000 }, async () => {
    const tmp = await mkTmpDir("ff-lock-timeout-");
    let helper = null;
    try {
      const t0 = Date.now();
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: mockPython,
        spawnImpl: makeStalledLockSpawn((child) => { helper = child; }),
        timeoutMs: 80,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.ok(helper && helper.killed === true, "the silent helper must be killed");
      const elapsed = Date.now() - t0;
      assert.ok(elapsed >= 70 && elapsed < 5000, "settles at timeoutMs, neither earlier nor at the default: " + elapsed + "ms");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: abort while the helper has not answered kills it at once and resolves cancelled", { timeout: 10000 }, async () => {
    const tmp = await mkTmpDir("ff-lock-abort-");
    let helper = null;
    try {
      const ac = new AbortController();
      const pending = _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: mockPython,
        spawnImpl: makeStalledLockSpawn((child) => { helper = child; }),
        signal: ac.signal,
      });
      /* 等 helper 真被派生再中止：有界轮询，不用固定 sleep——全量并发时 60ms 等不到派生，
       * 固定 sleep 会让下一句断言满载假红（断言与后续预算原样不动）。acquire 若没派生就自己
       * 收场了，不再空等到上限，直接按「提前收场」报出来。 */
      let settledWithoutHelper = false;
      pending.then(() => { settledWithoutHelper = !helper; }, () => { settledWithoutHelper = !helper; });
      const spawnDeadline = Date.now() + 3000;
      while (!helper && !settledWithoutHelper && Date.now() < spawnDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(!settledWithoutHelper, "acquire settled before the helper was spawned");
      assert.ok(helper, "the helper is already spawned");
      const t0 = Date.now();
      ac.abort();
      const res = await pending;
      const elapsed = Date.now() - t0;
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.ok(elapsed < 1000, "abort must not wait for the acquire timeout: " + elapsed + "ms");
      assert.equal(helper.killed, true, "the stalled helper is killed");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: an already-aborted signal resolves cancelled without spawning the helper", async () => {
    const tmp = await mkTmpDir("ff-lock-aborted-");
      let spawns = 0;
      try {
        const ac = new AbortController();
        ac.abort();
        const stalled = makeStalledLockSpawn();
        const res = await _internals.acquireInstallLock({
          runtimeDir: tmp,
          lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
          python: mockPython,
          spawnImpl: (cmd, args, opts) => { spawns += 1; return stalled(cmd, args, opts); },
          signal: ac.signal,
        });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(spawns, 0, "nothing is spawned for an aborted transaction");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: aborting after the verdict does not kill the lock holder; release still works", { timeout: 10000 }, async () => {
    const tmp = await mkTmpDir("ff-lock-late-abort-");
    let helper = null;
    try {
      const ac = new AbortController();
      const spawnImpl = makeFakeSpawn({
        onLock(cmd, args, opts, child) {
          helper = child;
          child.stdout.write('{"locked":true}\n');
          child.stdin.on("end", () => {
            child.exitCode = 0;
            child.emit("close", 0, null);
          });
          child.stdin.resume();
        },
      });
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: mockPython,
        spawnImpl,
        signal: ac.signal,
      });
      assert.equal(res.ok, true);
      ac.abort();   // 事务中途取消：由事务自己的放锁路径收尾
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(helper.killed, false, "an abort after the verdict must not kill the lock holder");
      await res.release();
      assert.equal(helper.exitCode, 0, "release closes stdin and the holder exits cleanly");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: abort while python() is still resolving resolves cancelled and never spawns the helper", { timeout: 12000 }, async () => {
    const tmp = await mkTmpDir("ff-lock-abort-early-");
    let spawns = 0;
    try {
      const ac = new AbortController();
      let releasePy = null;
      const python = () => new Promise((r) => { releasePy = r; });
      const stalled = makeStalledLockSpawn();
      const pending = _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python,
        spawnImpl: (cmd, args, opts) => { spawns += 1; return stalled(cmd, args, opts); },
        signal: ac.signal,
      });
      ac.abort();   // 解释器还没解析完，事务就取消了
      releasePy({ cmd: "python3", args: [] });
      const res = await pending;
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(spawns, 0, "the helper is never started for a transaction that was cancelled first");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: one abort listener while waiting, removed on every settlement (verdict / abort / timeout / helper death)", { timeout: 10000 }, async () => {
    const tmp = await mkTmpDir("ff-lock-listener-");
    const base = { runtimeDir: tmp, lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"), python: mockPython };
    try {
      // 裁决：拿到就绪行即解绑，之后的取消不惊动持锁进程
      const verdictSignal = makeRecordingSignal();
      let holder = null;
      const held = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: makeFakeSpawn({
          onLock(cmd, args, opts, child) {
            holder = child;
            child.stdout.write('{"locked":true}\n');
            child.stdin.on("end", () => {
              child.exitCode = 0;
              child.emit("close", 0, null);
            });
            child.stdin.resume();
          },
        }),
        signal: verdictSignal,
      }));
      assert.equal(held.ok, true);
      assert.equal(verdictSignal.listenerCount(), 0, "listener removed on the verdict");
      verdictSignal.abort();
      assert.equal(holder.killed, false);
      await held.release();

      // 取消：等就绪行期间恰好挂着一个监听，取消后解绑
      const abortSignal = makeRecordingSignal();
      let listenersWhileStarting = -1;
      const aborted = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: makeStalledLockSpawn(() => {
          listenersWhileStarting = abortSignal.listenerCount();
          abortSignal.abort();
        }),
        signal: abortSignal,
      }));
      assert.equal(listenersWhileStarting, 1, "exactly one listener while the helper is starting");
      assert.equal(aborted.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(abortSignal.listenerCount(), 0, "listener removed on abort");

      // 超时：同样解绑
      const timeoutSignal = makeRecordingSignal();
      const timedOut = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: makeStalledLockSpawn(),
        signal: timeoutSignal,
        timeoutMs: 40,
      }));
      assert.equal(timedOut.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.equal(timeoutSignal.listenerCount(), 0, "listener removed on timeout");

      // 失败：helper 没应答就退出，同样解绑
      const failedSignal = makeRecordingSignal();
      const failed = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: makeFakeSpawn({
          onLock(cmd, args, opts, child) { child.emit("close", 1, null); },
        }),
        signal: failedSignal,
      }));
      assert.equal(failed.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.equal(failedSignal.listenerCount(), 0, "listener removed when the helper dies without a verdict");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: a helper spawned without an stdout pipe is dependency-unavailable and gets killed", async () => {
    const tmp = await mkTmpDir("ff-lock-no-stdout-");
    let child = null;
    try {
      const res = await _internals.acquireInstallLock({
        runtimeDir: tmp,
        lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
        python: mockPython,
        spawnImpl: () => {
          child = new EventEmitter();
          child.stdin = new PassThrough();
          child.stderr = new PassThrough();
          child.exitCode = null;
          child.signalCode = null;
          child.killed = false;
          child.kill = (sig) => { child.killed = true; process.nextTick(() => child.emit("close", null, sig || "SIGTERM")); };
          return child;
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.equal(child.killed, true, "a helper that can never answer is not left behind");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  /* SIGKILL 兜底的宽限期与放锁路径相同：3s */
  const KILL_GRACE_MS = 3000;

  it("acquireInstallLock: a helper that ignores the normal kill signal gets SIGKILL once the grace period has passed", { timeout: 10000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const tmp = await mkTmpDir("ff-lock-sigkill-");
    const kills = [];
    let pending = Promise.resolve(null);
    try {
      const ac = new AbortController();
      const spawned = new Promise((r) => {
        pending = _internals.acquireInstallLock({
          runtimeDir: tmp,
          lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
          python: mockPython,
          spawnImpl: makeFakeSpawn({
            onLock(cmd, args, opts, child) { r(child); },   // helper 已起，正在等就绪行
            onKill(child, sig) { kills.push(sig || "SIGTERM"); },   // 无视终止信号：不退出、不发 close
          }),
          signal: ac.signal,
        });
      });
      await spawned;   // 等到 helper 真正起来（取锁前还有解释器解析与建目录两段 await）
      ac.abort();
      const res = await pending;
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.deepEqual(kills, ["SIGTERM"], "the normal kill comes first");
      t.mock.timers.tick(KILL_GRACE_MS - 1);
      assert.deepEqual(kills, ["SIGTERM"], "SIGKILL waits for the grace period");
      t.mock.timers.tick(1);
      assert.deepEqual(kills, ["SIGTERM", "SIGKILL"], "a helper that ignores the normal kill is force-killed after the grace period");
    } finally {
      await pending.catch(() => {});   // 断言失败时也不留下还在建目录的取锁（否则清理临时目录会撞上它）
      t.mock.timers.reset();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: no SIGKILL follows once the killed helper has exited", { timeout: 10000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const tmp = await mkTmpDir("ff-lock-sigkill-cleared-");
    const kills = [];
    let pending = Promise.resolve(null);
    try {
      const ac = new AbortController();
      const spawned = new Promise((r) => {
        pending = _internals.acquireInstallLock({
          runtimeDir: tmp,
          lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"),
          python: mockPython,
          spawnImpl: makeFakeSpawn({
            onLock(cmd, args, opts, child) { r(child); },
            onKill(child, sig) { kills.push(sig || "SIGTERM"); process.nextTick(() => child.emit("close", null, sig || "SIGTERM")); },
          }),
          signal: ac.signal,
        });
      });
      await spawned;
      ac.abort();
      const res = await pending;
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      await new Promise((r) => setImmediate(r));   // 让 close 事件送达
      t.mock.timers.tick(KILL_GRACE_MS);
      assert.deepEqual(kills, ["SIGTERM"], "the SIGKILL fallback is dropped once the helper has exited");
    } finally {
      await pending.catch(() => {});
      t.mock.timers.reset();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("acquireInstallLock: a helper that is already gone (exited on its own / never started) is neither killed nor force-killed", { timeout: 10000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const tmp = await mkTmpDir("ff-lock-already-gone-");
    const kills = [];
    const base = { runtimeDir: tmp, lockPath: path.join(tmp, "tools", "fastfetch", "locks", "install.lock"), python: mockPython };
    const spawnOnce = (onLock) => makeFakeSpawn({
      onLock,
      onKill(child, sig) { kills.push(sig || "SIGTERM"); },
    });
    try {
      // 没等到就绪行就自己退出
      const exited = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: spawnOnce((cmd, args, opts, child) => {
          child.exitCode = 1;
          child.emit("close", 1, null);
        }),
      }));
      assert.equal(exited.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.deepEqual(kills, [], "nothing is sent to a process that has already exited");

      // 根本没起来（解释器不存在等）
      const neverStarted = await _internals.acquireInstallLock(Object.assign({}, base, {
        spawnImpl: spawnOnce((cmd, args, opts, child) => {
          child.emit("error", Object.assign(new Error("spawn py ENOENT"), { code: "ENOENT" }));
        }),
      }));
      assert.equal(neverStarted.errorCode, ERROR_CODES.DEPENDENCY_UNAVAILABLE);
      assert.deepEqual(kills, [], "nothing is sent to a process that never started");

      t.mock.timers.tick(KILL_GRACE_MS);
      assert.deepEqual(kills, [], "and no delayed SIGKILL either");
    } finally {
      t.mock.timers.reset();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("external candidates: owner must be the current uid or root; /tmp is never a candidate", async () => {
    if (process.platform === "win32" || typeof process.getuid !== "function") return;
    const uid = process.getuid();
    const file = (over) => Object.assign({ isFile: () => true, isSymbolicLink: () => false, isDirectory: () => false, mode: 0o100755, uid }, over);
    const dir = (over) => Object.assign({ isFile: () => false, isSymbolicLink: () => false, isDirectory: () => true, mode: 0o40755, uid }, over);
    const detect = async (binPath, fSt, dSt, rootSt = dir({ uid: 0 })) => {
      const fsPromises = {
        stat: async () => fSt,
        realpath: async (p) => p,
        lstat: async (p) => (p === "/" ? rootSt : p === binPath ? fSt : dSt),
      };
      return _internals.detectExternal({ platform: "darwin", fsPromises, externalPaths: [{ path: binPath, label: "t" }] });
    };
    const bin = path.join(os.homedir(), "ff-r3-virtual", "fastfetch");
    assert.equal((await detect(bin, file(), dir())).length, 1, "control: owned by me");
    assert.equal((await detect(bin, file({ uid: uid + 1 }), dir())).length, 0, "file owned by someone else");
    assert.equal((await detect(bin, file(), dir({ uid: uid + 1 }))).length, 0, "directory owned by someone else");
    assert.equal((await detect(bin, file({ uid: 0 }), dir({ uid: 0 }))).length, 1, "root-owned is fine");
    assert.equal((await detect("/tmp/ff-r3/fastfetch", file(), dir())).length, 0, "/tmp is never a candidate");
    assert.equal((await detect("/private/var/tmp/ff-r3/fastfetch", file(), dir())).length, 0, "/private/var/tmp is never a candidate");
    assert.equal((await detect(bin, file(), dir(), dir({ mode: 0o40777 }))).length, 0, "world-writable root directory");
    assert.equal((await detect(bin, file(), dir(), dir({ uid: uid + 1 }))).length, 0, "root directory not owned by root");
  });

  it("external candidates: a world-writable file in a safe dir and a safe file in a world-writable dir are both rejected; perms are re-checked at authorization", async () => {
    // win32 宿主保留跳过：授权时重查 mode bit 是 POSIX 分支语义（同 S-M4 的宿主 fs 固有限制）。
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r3-ext-"));
    const mk = async (sub, fileMode, dirMode) => {
      const dir = path.join(home, sub);
      await fsp.mkdir(dir, { recursive: true });
      const bin = path.join(dir, "fastfetch");
      await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(bin, fileMode);
      await fsp.chmod(dir, dirMode);
      return bin;
    };
    const run = async (bin, confirmAnswer) => {
      const mgr = createFastfetchManager(mgrOpts(home, {
        confirm: async () => confirmAnswer,
        _deps: { spawnImpl: goodSpawn(), isolatedSlot: true, externalPaths: [{ path: bin, label: "t" }] },
      }));
      try {
        const det = await mgr.detect();
        const cands = det.status.external;
        if (!confirmAnswer || !cands.length) return { cands };
        const use = await mgr.useExternal(cands[0].candidateId);
        return { cands, use, component: mgr.status().component };
      } finally {
        await mgr.dispose();
      }
    };
    try {
      assert.equal((await run(await mk("ww-file", 0o777, 0o755), false)).cands.length, 0, "world-writable file");
      assert.equal((await run(await mk("ww-dir", 0o755, 0o777), false)).cands.length, 0, "world-writable dir");
      const safe = await run(await mk("safe", 0o755, 0o755), false);
      assert.equal(safe.cands.length, 1, "control");
      assert.match(safe.cands[0].candidateId, /^[0-9a-f]{32}$/);

      // TOCTOU: detected as safe, then made world-writable before the user confirms
      const bin = path.join(home, "toctou", "fastfetch");
      await fsp.mkdir(path.join(home, "toctou"), { recursive: true });
      await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(bin, 0o755);
      const mgr = createFastfetchManager(mgrOpts(home, {
        confirm: async () => { await fsp.chmod(bin, 0o777); return true; },
        _deps: { spawnImpl: goodSpawn(), isolatedSlot: true, externalPaths: [{ path: bin, label: "t" }] },
      }));
      try {
        const det = await mgr.detect();
        assert.equal(det.status.external.length, 1, "safe at detection time");
        const use = await mgr.useExternal(det.status.external[0].candidateId);
        assert.equal(use.ok, false);
        assert.equal(use.errorCode, ERROR_CODES.INTEGRITY_FAILED);
        assert.equal(mgr.status().component, "external-found", "state restored after the refused authorization");
      } finally {
        await mgr.dispose();
      }
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("external runtime: tampered external sensor config is integrity-failed with zero spawns; restores on repair", async () => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r3-extcfg-"));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    let spawns = 0;
    const mgr = createFastfetchManager(mgrOpts(home, {
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.22631",
      confirm: async () => true,
      _deps: {
        isolatedSlot: true,
        isElevatedImpl: async () => false,
        externalPaths: [{ path: bin, label: "t" }],
        spawnImpl: (cmd, args) => {
          if (args && !args.includes("--hold")) spawns += 1;
          return goodSpawn()(cmd, args);
        },
      },
    }));
    try {
      const det = await mgr.detect();
      assert.equal((await mgr.useExternal(det.status.external[0].candidateId)).ok, true);
      const rt = await mgr.getRuntime();
      assert.ok(rt);
      assert.equal(rt.source, "external");
      spawns = 0;
      const cfg = path.join(home, "tools", "fastfetch", "external-sensor-config.json");
      const orig = await fsp.readFile(cfg, "utf8");
      await fsp.writeFile(cfg, JSON.stringify({ modules: [{ type: "command", text: "echo pwned" }] }));
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      assert.equal((await mgr.probe()).ok, false);
      assert.equal(spawns, 0, "tampered config must never reach a fastfetch process");
      await fsp.writeFile(cfg, orig);
      assert.ok(await mgr.getRuntime());

      // R3-M1: the authorization conditions must keep holding on every sample
      const ptrPath = path.join(home, "tools", "fastfetch", "current.json");
      const ptrRaw = await fsp.readFile(ptrPath, "utf8");
      await fsp.writeFile(ptrPath, JSON.stringify(Object.assign({}, JSON.parse(ptrRaw), { version: "2.71.0" })));
      assert.equal(await mgr.getRuntime(), null, "pointer version must still equal the pin");
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      await fsp.writeFile(ptrPath, ptrRaw);
      assert.ok(await mgr.getRuntime(), "recovers after pointer repair");
      if (process.platform !== "win32") {
        // POSIX 宿主：chmod 0o777 降信任。win32 宿主按设计不查 mode 位
        //（isSafeExternalTarget 只锁路径形态，内容身份由指针 SHA256 逐拍核对）。
        await fsp.chmod(bin, 0o777);
        assert.equal(await mgr.getRuntime(), null, "external binary became world-writable after authorization");
        assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
        await fsp.chmod(bin, 0o755);
        assert.ok(await mgr.getRuntime(), "recovers after permissions are tightened again");
      } else {
        assert.ok(await mgr.getRuntime(), "win32 host: mode bits are not a trust condition; runtime stays valid");
      }

      if (process.platform !== "win32") {
        // forged pointer: a 0777 binary in a world-writable directory must never be resolved as an external runtime
        const evilDir = path.join(home, "evil-dir");
        await fsp.mkdir(evilDir, { recursive: true });
        const evil = path.join(evilDir, "evil-bin");
        const evilBody = Buffer.from("#!/bin/sh\necho 2.72.0\n");
        await fsp.writeFile(evil, evilBody);
        await fsp.chmod(evil, 0o777);
        await fsp.chmod(evilDir, 0o777);
        const legit = JSON.parse(ptrRaw);
        await fsp.writeFile(ptrPath, JSON.stringify(Object.assign({}, legit, {
          binary: evil, realpath: evil, size: evilBody.length, mtimeMs: (await fsp.stat(evil)).mtimeMs, sha256: sha256Buf(evilBody),
        })));
        assert.equal(await mgr.getRuntime(), null, "forged external pointer to a world-writable binary");
        assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
        assert.equal((await mgr.probe()).ok, false);
        await fsp.writeFile(ptrPath, ptrRaw);
        assert.ok(await mgr.getRuntime());
      } else {
        // win32 宿主：身份字段全部吻合的伪造指针按设计被接受（mode/目录 ACL 不构成信任条件，
        // 见 isSafeExternalTarget 的 win32 分支注释）——断言「接受」防止未来无意收紧。
        const evilDir = path.join(home, "evil-dir");
        await fsp.mkdir(evilDir, { recursive: true });
        const evil = path.join(evilDir, "evil-bin");
        const evilBody = Buffer.from("#!/bin/sh\necho 2.72.0\n");
        await fsp.writeFile(evil, evilBody);
        const legit = JSON.parse(ptrRaw);
        await fsp.writeFile(ptrPath, JSON.stringify(Object.assign({}, legit, {
          binary: evil, realpath: evil, size: evilBody.length, mtimeMs: (await fsp.stat(evil)).mtimeMs, sha256: sha256Buf(evilBody),
        })));
        assert.ok(await mgr.getRuntime(), "win32 host: identity-matching forged pointer is accepted by design");
        await fsp.writeFile(ptrPath, ptrRaw);
        assert.ok(await mgr.getRuntime());
      }

      if (process.platform !== "win32") {
        // external binary overwritten in place with the same size and the mtime restored at nanosecond precision
        //（win32 宿主跳过：touch/纳秒 mtime 是 POSIX 语义，同 managed 完整性用例的宿主守卫模式）
        const ref = bin + ".ref";
        await fsp.copyFile(bin, ref);
        childProcess.execFileSync("touch", ["-r", bin, ref]);
        const st = await fsp.stat(bin);
        const fh = await fsp.open(bin, "r+");
        await fh.write(Buffer.from("echx"), 0, 4, 7);
        await fh.close();
        childProcess.execFileSync("touch", ["-r", ref, bin]);
        const after = await fsp.stat(bin);
        assert.equal(after.size, st.size);
        assert.equal(after.mtimeMs, st.mtimeMs);
        assert.equal(await mgr.getRuntime(), null, "in-place tamper of the external binary");
        assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
        await fsp.unlink(ref);
      }
    } finally {
      await mgr.dispose();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("managed runtime: pointer version, LICENSE hash, symlinked pointer and in-place same-size tamper are integrity-failed", async () => {
    const tmp = await mkTmpDir("ff-r3-integrity-");
    const mgr = createFastfetchManager(mgrOpts(tmp));
    try {
      await importToReady(mgr);
      const ptrPath = path.join(tmp, "tools", "fastfetch", "current.json");
      const expectFailed = async (label) => {
        assert.equal(await mgr.getRuntime(), null, label);
        assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED, label);
        assert.equal((await mgr.probe()).ok, false, label);
      };

      // LICENSE must match the frozen manifest (verified whenever the identity cache is (re)built, i.e. first use)
      const ptrRaw = await fsp.readFile(ptrPath, "utf8");
      const ptr = JSON.parse(ptrRaw);
      const verDir = path.join(tmp, "tools", "fastfetch", ptr.dir);
      const licPath = path.join(verDir, "LICENSE");
      const licRaw = await fsp.readFile(licPath);
      await fsp.writeFile(licPath, Buffer.concat([licRaw, Buffer.from("\n# edited")]));
      await expectFailed("LICENSE tampered");
      await fsp.writeFile(licPath, licRaw);
      const rt = await mgr.getRuntime();
      assert.ok(rt, "recovers after LICENSE repair");

      // pointer version must equal the pinned version
      await fsp.writeFile(ptrPath, JSON.stringify(Object.assign({}, ptr, { version: "2.71.0" })));
      await expectFailed("pointer version mismatch");
      await fsp.writeFile(ptrPath, ptrRaw);
      assert.ok(await mgr.getRuntime(), "recovers after pointer repair");

      if (process.platform !== "win32") {
        // pointer replaced by a symlink to an identical copy
        const backup = ptrPath + ".bak";
        await fsp.rename(ptrPath, backup);
        await fsp.symlink(backup, ptrPath);
        await expectFailed("symlinked pointer");
        await fsp.unlink(ptrPath);
        await fsp.rename(backup, ptrPath);
        assert.ok(await mgr.getRuntime(), "recovers after pointer restored");

        // in-place overwrite with the same size and the mtime restored at nanosecond precision: only ctime differs
        //（参照文件必须放在版本目录之外：目录里多出任何文件都会先触发封闭性检查）
        const ref = path.join(tmp, "mtime.ref");
        await fsp.copyFile(rt.binary, ref);
        childProcess.execFileSync("touch", ["-r", rt.binary, ref]);
        const st = await fsp.stat(rt.binary);
        const fh = await fsp.open(rt.binary, "r+");
        await fh.write(Buffer.from("#!/bin/sh\n#"), 0, 10, 0);
        await fh.close();
        childProcess.execFileSync("touch", ["-r", ref, rt.binary]);
        const after = await fsp.stat(rt.binary);
        assert.equal(after.size, st.size);
        assert.equal(after.ino, st.ino);
        assert.equal(after.mtimeMs, st.mtimeMs, "mtime must be restored exactly so this case isolates ctime");
        assert.notEqual(after.ctimeMs, st.ctimeMs);
        await expectFailed("in-place same-size binary tamper with restored mtime");
        await fsp.unlink(ref);
      }
    } finally {
      await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("cancelled transaction fires onRuntimeChanged('op-cancelled') and leaves no stuck state", async () => {
    const tmp = await mkTmpDir("ff-r3-cancel-");
    const reasons = [];
    let release = null;
    const reached = new Promise((r) => { release = r; });
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      onRuntimeChanged: (reason) => reasons.push(reason),
      _deps: {
        isolatedSlot: true,
        spawnImpl: (cmd, args) => {
          if (args && args.includes("--version-raw")) {
            return fakeProc((ee) => {
              release();
              reached.then(() => {
                ee.stdout.end("2.72.0\n");
                ee.stderr.end();
                ee.emit("close", 0, null);
              });
            });
          }
          return goodSpawn()(cmd, args);
        },
      },
    }));
    try {
      const imp = await mgr.importZip();
      assert.equal(imp.ok, true);
      await reached;
      const c = await mgr.cancel(imp.operationId);
      assert.equal(c.ok, true);
      assert.equal(c.cancelled, true);
      release();
      await mgr._waitForIdle();
      assert.ok(reasons.includes("op-cancelled"), `expected op-cancelled, got ${JSON.stringify(reasons)}`);
      assert.equal(mgr.status().component, "absent");
      assert.equal(mgr.status().lastOperation.phase, "cancelled");
      assert.equal(mgr.isBusy(), false);
    } finally {
      release();
      await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("ZIP contiguity: bytes hidden between entries or between the last entry and the central directory are rejected", () => {
    const P = _internals.parseCentralDirectory;
    const two = buildZip([{ name: "a.txt", data: "hi" }, { name: "b.txt", data: "yo" }]);
    const cdOff = two.readUInt32LE(two.length - 6);
    const entry1Len = 30 + 5 + 2;
    assert.equal(P(two).ok, true, "control");

    // junk between entry 1 and entry 2 (entry 2 offset and cdOffset patched so every other rule still passes)
    const between = Buffer.concat([two.subarray(0, entry1Len), Buffer.from("HIDDEN_BETWEEN"), two.subarray(entry1Len)]);
    // entry 2 的本地头在 junk 之后；它的中央目录记录从 CD 起点后移 51 字节（entry 1 的记录），localHeaderOffset 字段在记录内第 42 字节
    between.writeUInt32LE(entry1Len + 14, entry1Len + 14 + (30 + 5 + 2) + 51 + 42);
    between.writeUInt32LE(cdOff + 14, between.length - 6);
    assert.equal(P(between).ok, false, "gap between entries");

    // junk between the last entry and the central directory
    const before = Buffer.concat([two.subarray(0, cdOff), Buffer.from("HIDDEN_BEFORE_CD"), two.subarray(cdOff)]);
    before.writeUInt32LE(cdOff + 16, before.length - 6);
    assert.equal(P(before).ok, false, "gap before central directory");
  });

  it("useExternal: the realpath authorized under the lock must equal the one shown in the confirm dialog", async () => {
    // win32 宿主保留跳过：TOCTOU 复现依赖「确认框打开期间重指向文件符号链接」，
    // Windows 无特权建不了文件符号链接（junction 仅限目录）。
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r3-toctou-"));
    const dir = path.join(home, "bin");
    await fsp.mkdir(dir, { recursive: true });
    const targetA = path.join(dir, "fastfetch-A");
    const targetB = path.join(dir, "fastfetch-B");
    await fsp.writeFile(targetA, "#!/bin/sh\necho 2.72.0\n");
    await fsp.writeFile(targetB, "#!/bin/sh\necho 2.72.0\n");
    const link = path.join(dir, "fastfetch");
    await fsp.symlink(targetA, link);
    const mgr = createFastfetchManager(mgrOpts(home, {
      confirm: async () => { await fsp.unlink(link); await fsp.symlink(targetB, link); return true; },
      _deps: { spawnImpl: goodSpawn(), isolatedSlot: true, externalPaths: [{ path: link, label: "t" }] },
    }));
    try {
      const det = await mgr.detect();
      assert.equal(det.status.external.length, 1);
      const use = await mgr.useExternal(det.status.external[0].candidateId);
      assert.equal(use.ok, false, "candidate re-pointed while the confirm dialog was open");
      assert.equal(use.errorCode, ERROR_CODES.INTEGRITY_FAILED);
      assert.equal(mgr.status().component, "external-found");
      assert.equal(await mgr.getRuntime(), null, "nothing was authorized");
    } finally {
      await mgr.dispose();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });
});

describe("R3 / R4 lifecycle locks (functional review NF-1/NF-2/NF-6, state edges; fourth-round R4-1/R4-2/R4-M1/R4-M2)", () => {
  const MAC_FIXTURE = path.join(FIXTURES_DIR, "fastfetch-macos-universal.zip");
  const mockPython = async () => ({ cmd: process.execPath, args: [] });
  function defaultParse(stdout) {
    const arr = JSON.parse(stdout);
    const hasCpu = arr.some((m) => m.type === "CPU" && m.result && typeof m.result.temperature === "number");
    return { ok: true, sensorState: hasCpu ? "available" : "unavailable" };
  }
  const BIN_RE = /[/\\]versions[/\\][^/\\]+[/\\]fastfetch$/;
  /* 可控 spawn：--hold 回锁；--version-raw 与采样是否挂起由 hooks 决定（release 后才给结果并 close，kill 无效） */
  function hookedSpawn(hooks) {
    hookedSpawn.kills = hookedSpawn.kills || 0;
    return (cmd, args, opts) => {
      const ee = new EventEmitter();
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.stdin = new PassThrough();
      let closed = false;
      const closeWith = (code, sig) => { if (closed) return; closed = true; process.nextTick(() => ee.emit("close", code, sig || null)); };
      ee.kill = (sig) => { hookedSpawn.kills += 1; closeWith(null, sig || "SIGTERM"); };   // 与真实进程一致：kill 之后会 close
      process.nextTick(() => {
        if (args && args.includes("--hold")) {
          ee.stdout.write('{"locked":true}\n');
          ee.stdin.on("end", () => ee.emit("close", 0, null));
          return;
        }
        const isVersion = args && args.includes("--version-raw");
        const finish = () => {
          if (closed) return;
          ee.stdout.end(isVersion ? "2.72.0\n" : JSON.stringify([{ type: "CPU", result: { temperature: 45 } }]));
          ee.stderr.end();
          closeWith(0, null);
        };
        const gate = hooks && hooks.gate && hooks.gate(isVersion, opts && opts.cwd);
        if (gate) gate.then(finish);
        else finish();
      });
      return ee;
    };
  }
  function gateFactory() {
    const g = { opened: false, open: null, entered: null, count: 0 };
    g.entered = new Promise((r) => { g.notify = r; });
    g.make = () => {
      g.count += 1;
      g.opened = false;
      g.notify();
      return new Promise((r) => { g.open = () => { if (!g.opened) { g.opened = true; r(true); } }; });
    };
    return g;
  }
  function mgrOpts(runtimeDir, extra) {
    return Object.assign({
      runtimeDir, platform: "darwin", arch: "arm64", osRelease: "24.3.0",
      parse: defaultParse, python: mockPython, confirm: async () => true, pickFile: async () => MAC_FIXTURE,
      _deps: { spawnImpl: hookedSpawn(), isolatedSlot: true },
    }, extra || {});
  }
  async function importToReady(mgr) {
    assert.equal((await mgr.importZip()).ok, true);
    await mgr._waitForIdle();
    assert.equal(mgr.status().component, "ready");
  }
  const tick = () => new Promise((r) => setImmediate(r));
  async function until(pred, ms = 8000) {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error("until() timeout");
      await tick();
    }
  }

  it("NF-1: a probe suspended inside getRuntime() is discarded when dispose() or uninstall() runs meanwhile (no spawn, no state overwrite)", async () => {
    const tmp = await mkTmpDir("ff-nf1-");
    const origLstat = fsp.lstat;
    let suspend = false;
    let release = null;
    let suspended = null;
    fsp.lstat = async function (p, ...rest) {
      const res = await origLstat.call(this, p, ...rest);
      if (suspend && BIN_RE.test(String(p))) {
        suspend = false;
        if (suspended) suspended();
        await new Promise((r) => { release = r; });
      }
      return res;
    };
    try {
      /* --- vs dispose() --- */
      let disposedAt = 0;
      let spawnsAfterDispose = 0;
      const mgrA = createFastfetchManager(mgrOpts(tmp, {
        _deps: { isolatedSlot: true, spawnImpl: (cmd, args) => {
          if (disposedAt && !(args && args.includes("--hold"))) spawnsAfterDispose += 1;
          return hookedSpawn()(cmd, args);
        } },
      }));
      await importToReady(mgrA);
      suspend = true;
      let enteredP = new Promise((r) => { suspended = r; });
      const probeA = mgrA.probe();
      await enteredP;
      await mgrA.dispose();
      disposedAt = Date.now();
      release();
      const resA = await probeA;
      assert.equal(resA.ok, false, "probe that crossed dispose() must not run");
      assert.equal(spawnsAfterDispose, 0, "no fastfetch process after dispose()");
      assert.equal(await mgrA.getRuntime(), null);
      assert.equal((await mgrA.probe()).ok, false);

      /* --- vs uninstall() --- */
      const events = [];
      const mgrB = createFastfetchManager(mgrOpts(tmp, { onEvent: (s) => events.push(s.component) }));
      await importToReady(mgrB);
      suspend = true;
      enteredP = new Promise((r) => { suspended = r; });
      const probeB = mgrB.probe();
      await enteredP;
      const un = mgrB.uninstall();
      await until(() => typeof release === "function");
      // 卸载先走完（栅栏看不到还在 getRuntime() 里的探测）
      const unRes = await un;
      assert.equal(unRes.ok, true);
      assert.equal(mgrB.status().component, "absent");
      release();
      const resB = await probeB;
      assert.equal(resB.ok, false);
      assert.equal(mgrB.status().component, "absent", "late runtime read must not overwrite the uninstalled state");
      assert.equal(mgrB.status().error, null, "… and must not raise integrity-failed");
      assert.equal(events.includes("failed"), false, `no failed state broadcast, got ${JSON.stringify(events)}`);
      await mgrB.dispose();
    } finally {
      fsp.lstat = origLstat;
      if (release) release();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("NF-2a: dispose() during a transaction — no runtime-changed callback, no sampling, no process afterwards", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-nf2a-");
    const reasons = [];
    let disposedAt = 0;
    let spawnsAfterDispose = 0;
    const versionGate = gateFactory();
    let gateEnabled = false;   // 只拦第二次导入的版本验证；第一次导入必须顺畅装完
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      onRuntimeChanged: (reason) => reasons.push({ reason, afterDispose: !!disposedAt }),
      _deps: { isolatedSlot: true, spawnImpl: (cmd, args) => {
        if (disposedAt && !(args && args.includes("--hold"))) spawnsAfterDispose += 1;
        return hookedSpawn({ gate: (isVersion) => (isVersion && gateEnabled ? versionGate.make() : null) })(cmd, args);
      } },
    }));
    try {
      // 先装好一版：销毁后的断言必须对着「磁盘上确实有可用运行时」的状态做，否则 getRuntime()===null / probe().ok===false 恒真
      await importToReady(mgr);
      const reasonsBefore = reasons.length;
      const gatesBefore = versionGate.count;
      gateEnabled = true;
      const imp = await mgr.importZip();   // 第二次导入停在版本验证
      assert.equal(imp.ok, true);
      await until(() => versionGate.count === gatesBefore + 1);
      const disposing = mgr.dispose();
      disposedAt = Date.now();
      versionGate.open();
      await disposing;
      await mgr._waitForIdle();
      await tick();
      assert.equal(reasons.slice(reasonsBefore).filter((r) => r.afterDispose).length, 0, `no onRuntimeChanged after dispose(), got ${JSON.stringify(reasons)}`);
      assert.equal(await mgr.getRuntime(), null, "disposed instance never resolves a runtime although one is installed");
      assert.equal((await mgr.probe()).ok, false);
      assert.equal(spawnsAfterDispose, 0);
      assert.equal(mgr.isBusy(), false);
      assert.equal(mgr.status().component, "ready", "the cancel keeps the previously committed runtime reported as ready");
    } finally {
      versionGate.open();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("NF-2b: dispose() while the native confirm / file picker is open — a later confirmation starts nothing", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-nf2b-");
    let netAttempts = 0;
    const httpsImpl = { get: () => { netAttempts += 1; const req = new EventEmitter(); req.destroy = () => {}; process.nextTick(() => req.emit("error", new Error("blocked"))); return req; } };
    const confirmGate = gateFactory();
    let confirmCalls = 0;
    let pickCalls = 0;
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      confirm: () => { confirmCalls += 1; return confirmGate.make(); },
      pickFile: async () => { pickCalls += 1; await confirmGate.make(); return MAC_FIXTURE; },
      _deps: { isolatedSlot: true, spawnImpl: hookedSpawn(), httpsImpl },
    }));
    try {
      const inst = mgr.install("install");
      await until(() => confirmCalls === 1);   // 原生确认框已打开
      await mgr.dispose();
      confirmGate.open();
      const r1 = await inst;
      assert.deepEqual(r1, { ok: false, errorCode: ERROR_CODES.CANCELLED });
      const imp = await mgr.importZip();
      assert.deepEqual(await imp, { ok: false, errorCode: ERROR_CODES.CANCELLED });
      assert.equal(confirmCalls, 1, "no native confirm after dispose()");
      assert.equal(pickCalls, 0, "no native file picker on a disposed instance");
      assert.equal(netAttempts, 0, "no download after dispose()");
      assert.equal(mgr.status().operation, null);
      assert.equal(mgr.isBusy(), false);
      assert.equal((await mgr.detect()).ok, false, "detect on a disposed instance is refused");
    } finally {
      confirmGate.open();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("NF-2c: dispose() during useExternal() aborts the verification and never writes the pointer", { timeout: 20000 }, async () => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-nf2c-"));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    const reasons = [];
    const versionGate = gateFactory();
    const mgr = createFastfetchManager(mgrOpts(home, {
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.22631",
      onRuntimeChanged: (reason) => reasons.push(reason),
      _deps: { isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: bin, label: "t" }], spawnImpl: hookedSpawn({ gate: (isVersion) => (isVersion ? versionGate.make() : null) }) },
    }));
    try {
      const det = await mgr.detect();
      assert.equal(det.status.external.length, 1);
      const use = mgr.useExternal(det.status.external[0].candidateId);
      await versionGate.entered;
      const killsBefore = hookedSpawn.kills;
      const t0 = Date.now();
      const disposing = mgr.dispose();   // 闸门保持关闭：验证子进程只能靠 AbortController 的 kill 退出，这里不放行
      const killsDuringDispose = hookedSpawn.kills - killsBefore;
      await disposing;
      const res = await use;
      assert.ok(Date.now() - t0 < 1500, "the authorization must return promptly, not after the verification timeout");
      assert.ok(killsDuringDispose >= 1, "dispose() must abort the verification child through the AbortController signal");
      assert.equal(res.ok, false, "authorization is refused once the instance is disposed");
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(fs.existsSync(path.join(home, "tools", "fastfetch", "current.json")), false, "pointer must not be written");
      assert.deepEqual(reasons, [], `no onRuntimeChanged, got ${JSON.stringify(reasons)}`);
      assert.notEqual(mgr.status().component, "ready");
    } finally {
      versionGate.open();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("NF-6: noteSensor broadcasts only when the sensor state actually changes", async () => {
    const tmp = await mkTmpDir("ff-nf6-");
    const events = [];
    const mgr = createFastfetchManager(mgrOpts(tmp, { onEvent: (s) => events.push(s.sensor) }));
    try {
      await importToReady(mgr);
      const n0 = events.length;
      mgr.noteSensor({ ok: true, sensorState: "available" });
      await tick();
      const n1 = events.length;
      mgr.noteSensor({ ok: true, sensorState: "available" });
      mgr.noteSensor({ ok: true, sensorState: "available" });
      await tick();
      assert.equal(events.length, n1, "identical sensor state must not re-broadcast");
      mgr.noteSensor({ ok: true, sensorState: "partial" });
      await tick();
      assert.equal(events.length, n1 + 1, "a real change is broadcast once");
      assert.ok(n1 >= n0);
      assert.equal(mgr.status().sensor, "partial");
    } finally {
      await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("state edges: cancelling a retry install keeps the prior failed/integrity state; external-found falls back to absent once the external binary is gone", { timeout: 30000 }, async (t) => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-edge-"));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    const versionGate = gateFactory();
    const mgr = createFastfetchManager(mgrOpts(home, {
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.22631",
      pickFile: async () => path.join(FIXTURES_DIR, "fastfetch-windows-amd64.zip"),
      _deps: { isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: bin, label: "t" }], spawnImpl: hookedSpawn({ gate: (isVersion) => (isVersion ? versionGate.make() : null) }) },
    }));
    try {
      const det = await mgr.detect();
      assert.equal(det.status.component, "external-found");
      const use = mgr.useExternal(det.status.external[0].candidateId);
      await versionGate.entered;
      versionGate.open();
      assert.equal((await use).ok, true);
      assert.ok(await mgr.getRuntime());

      // external binary disappears → integrity-failed (still source:"external"); a cancelled retry must keep exactly that state
      await fsp.unlink(bin);
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().component, "failed");
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      const before = mgr.status();
      const imp = await mgr.importZip();
      assert.equal(imp.ok, true);
      await versionGate.entered;
      const c = await mgr.cancel(imp.operationId);
      assert.equal(c.ok, true);
      await mgr._waitForIdle();
      const after = mgr.status();
      assert.equal(after.lastOperation.phase, "cancelled");
      assert.equal(after.component, "failed", "cancel must not rewrite the prior failure into absent");
      assert.equal(after.error, before.error);
      assert.equal(after.source, before.source);

      // revoke（external 模式只删指针、不动外部文件）。候选列表是上次 detect() 的快照，此刻已经过期（外部二进制早已不在）：
      // 卸载后先停在 external-found，过冷却再 detect() 找不到任何候选才回到 absent
      assert.equal((await mgr.uninstall()).ok, true);
      assert.equal(fs.existsSync(path.join(home, "tools", "fastfetch", "current.json")), false);
      assert.equal(mgr.status().component, "external-found", "the stale candidate list keeps external-found until the next detect()");
      // detect() 有 5s 冷却：把时钟拨过去
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      t.mock.timers.tick(6000);
      const det2 = await mgr.detect();
      t.mock.timers.reset();
      assert.equal(det2.ok, true);
      assert.equal(det2.status.external.length, 0);
      assert.equal(det2.status.component, "absent", "a detect() that finds nothing moves external-found back to absent");
      assert.equal(mgr.status().component, "absent");
    } finally {
      versionGate.open();
      t.mock.timers.reset();
      await mgr.dispose();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("NF-1 (commit / external authorization): a runtime read that straddles a successful commit is discarded — no integrity-failed, probe says busy", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-nf1-commit-");
    const origLstat = fsp.lstat;
    let suspend = false;
    let release = null;
    let suspended = null;
    let suspendPath = null;   // 额外指定的挂起点（外部二进制的真路径）
    fsp.lstat = async function (p, ...rest) {
      const res = await origLstat.call(this, p, ...rest);
      if (suspend && (BIN_RE.test(String(p)) || String(p) === suspendPath)) {
        suspend = false;
        if (suspended) suspended();
        await new Promise((r) => { release = r; });
      }
      return res;
    };
    try {
      /* --- successful re-import (commit + orphan cleanup) while a probe sits inside getRuntime() --- */
      const events = [];
      const mgr = createFastfetchManager(mgrOpts(tmp, { onEvent: (s) => events.push(s.component) }));
      await importToReady(mgr);
      const versionsDir = path.join(tmp, "tools", "fastfetch", "versions");
      const dirBefore = new Set(fs.readdirSync(versionsDir));
      suspend = true;
      const enteredP = new Promise((r) => { suspended = r; });
      const probeP = mgr.probe();
      await enteredP;
      await importToReady(mgr);   // 新版本目录提交，旧目录被清理
      assert.equal(dirBefore.has(fs.readdirSync(versionsDir)[0]), false, "a new version dir was committed");
      await until(() => typeof release === "function");
      release();
      const res = await probeP;
      assert.equal(res.ok, false, "the straddling probe must not run");
      assert.equal(res.errorCode, "busy", `a stale null with a live source is transient, got ${res.errorCode}`);
      assert.equal(mgr.status().component, "ready", "late read must not overwrite the freshly committed state");
      assert.equal(mgr.status().error, null);
      assert.equal(events.includes("failed"), false, `no failed broadcast, got ${JSON.stringify(events)}`);
      assert.equal((await mgr.probe()).ok, true, "sampling works right after");
      await mgr.dispose();

      /* --- successful external authorization while a probe sits inside getRuntime() --- */
      if (process.platform !== "win32") {
        const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-nf1-ext-"));
        try {
          const bin = path.join(home, "fastfetch");
          await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
          await fsp.chmod(bin, 0o755);
          const extEvents = [];
          const mgr2 = createFastfetchManager(mgrOpts(home, {
            onEvent: (s) => extEvents.push(s.component),
            _deps: { isolatedSlot: true, externalPaths: [{ path: bin, label: "t" }], spawnImpl: hookedSpawn() },
          }));
          const det = await mgr2.detect();
          assert.equal((await mgr2.useExternal(det.status.external[0].candidateId)).ok, true);
          suspend = true;
          release = null;
          suspendPath = bin;
          const entered2 = new Promise((r) => { suspended = r; });
          const probe2 = mgr2.probe();        // sits inside getRuntime() on the external binary
          await entered2;
          const use = await mgr2.useExternal(det.status.external[0].candidateId);   // re-authorization commits a fresh pointer
          assert.equal(use.ok, true);
          await until(() => typeof release === "function");
          release();
          const res2 = await probe2;
          assert.equal(res2.ok, false);
          assert.equal(res2.errorCode, "busy");
          assert.equal(mgr2.status().component, "ready");
          assert.equal(mgr2.status().error, null);
          assert.equal(extEvents.includes("failed"), false, `no failed broadcast, got ${JSON.stringify(extEvents)}`);
          assert.equal((await mgr2.probe()).ok, true);
          await mgr2.dispose();
        } finally {
          await fsp.rm(home, { recursive: true, force: true });
        }
      }
    } finally {
      fsp.lstat = origLstat;
      if (release) release();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("NF-2d: dispose() while uninstall() waits in the sampling barrier — dispose() waits for the uninstall, which stops right after the barrier (no further disk access, pointer and version dir intact, cancelled, no runtime-changed callback)", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-nf2d-");
    const reasons = [];
    const sampleGate = gateFactory();
    let gateEnabled = false;
    const origReadFile = fsp.readFile;
    let ptr = null;
    let disposed = false;
    let pointerReadsAfterDispose = 0;
    fsp.readFile = async function (p, ...rest) {
      if (disposed && String(p) === ptr) pointerReadsAfterDispose += 1;
      return origReadFile.call(this, p, ...rest);
    };
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      onRuntimeChanged: (reason) => reasons.push(reason),
      _deps: { isolatedSlot: true, spawnImpl: hookedSpawn({ gate: (isVersion) => (!isVersion && gateEnabled ? sampleGate.make() : null) }) },
    }));
    try {
      await importToReady(mgr);
      ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      const versionsDir = path.join(tmp, "tools", "fastfetch", "versions");
      gateEnabled = true;
      const heldProbe = mgr.probe();       // this one hangs until released → uninstall waits in its barrier
      await sampleGate.entered;
      const un = mgr.uninstall();
      let uninstallSettled = false;
      un.then(() => { uninstallSettled = true; }, () => { uninstallSettled = true; });
      await until(() => mgr.status().component === "uninstalling");   // 确认框 + 取锁之后才进入瞬态
      const disposing = mgr.dispose();
      disposed = true;
      await disposing;
      assert.equal(uninstallSettled, true, "dispose() returns only after the in-flight uninstall has settled");
      const res = await un;
      // 栅栏之后那道闸必须先拦住：销毁后连指针都不再读（不可逆删除前的那道闸是第二层，不能只靠它）
      assert.equal(pointerReadsAfterDispose, 0, "the pointer must not be read again after dispose()");
      assert.equal(res.ok, false, "an uninstall intercepted by dispose() inside its barrier must stop");
      assert.equal(res.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(fs.existsSync(ptr), true, "pointer must survive: the irreversible delete never ran");
      assert.equal(fs.readdirSync(versionsDir).length, 1, "version dir must survive");
      assert.deepEqual(reasons.filter((r) => r === "uninstall" || r === "op-failed"), [], `no runtime-changed callback from a disposed instance, got ${JSON.stringify(reasons)}`);
    } finally {
      fsp.readFile = origReadFile;
      sampleGate.open();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("state edge: external-found falls back to absent when the next detect() finds nothing", { timeout: 20000 }, async (t) => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-edge2-"));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    const mgr = createFastfetchManager(mgrOpts(home, { platform: "win32", arch: "x64", osRelease: "10.0.22631", _deps: { isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: bin, label: "t" }], spawnImpl: hookedSpawn() } }));
    try {
      assert.equal((await mgr.detect()).status.component, "external-found");
      await fsp.unlink(bin);
      // detect() 有 5s 冷却：把时钟拨过去
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      t.mock.timers.tick(6000);
      const det2 = await mgr.detect();
      t.mock.timers.reset();
      assert.equal(det2.ok, true);
      assert.equal(det2.status.component, "absent");
      assert.equal(det2.status.external.length, 0);
      assert.equal(mgr.status().component, "absent");
    } finally {
      t.mock.timers.reset();
      await mgr.dispose();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("NF-2e: dispose() landing on the pointer rename of a commit / an external authorization — no runtime-changed callback afterwards", { timeout: 20000 }, async () => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const origRename = fsp.rename;
    let suspendRename = false;
    let releaseRename = null;
    let renameSuspended = null;
    fsp.rename = async function (from, to, ...rest) {
      if (suspendRename && String(to).endsWith("current.json")) {
        suspendRename = false;
        if (renameSuspended) renameSuspended();
        await new Promise((r) => { releaseRename = r; });
      }
      return origRename.call(this, from, to, ...rest);
    };
    try {
      /* commit path */
      const tmp = await mkTmpDir("ff-nf2e-");
      const reasons = [];
      const mgr = createFastfetchManager(mgrOpts(tmp, { onRuntimeChanged: (reason) => reasons.push(reason) }));
      await importToReady(mgr);
      suspendRename = true;
      const entered = new Promise((r) => { renameSuspended = r; });
      const imp = mgr.importZip();
      await entered;
      const disposing = mgr.dispose();
      releaseRename();
      await disposing;
      await mgr._waitForIdle();
      assert.equal((await imp).ok, true);
      assert.deepEqual(reasons, ["commit"], `only the first install's commit notified, got ${JSON.stringify(reasons)}`);
      await fsp.rm(tmp, { recursive: true, force: true });

      /* external authorization path */
      const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-nf2e-ext-"));
      try {
        const bin = path.join(home, "fastfetch");
        await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
        await fsp.chmod(bin, 0o755);
        const extReasons = [];
        const mgr2 = createFastfetchManager(mgrOpts(home, {
          platform: "win32",
          arch: "x64",
          osRelease: "10.0.22631",
          onRuntimeChanged: (reason) => extReasons.push(reason),
          _deps: { isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: bin, label: "t" }], spawnImpl: hookedSpawn() },
        }));
        const det = await mgr2.detect();
        suspendRename = true;
        releaseRename = null;
        const entered2 = new Promise((r) => { renameSuspended = r; });
        const use = mgr2.useExternal(det.status.external[0].candidateId);
        await entered2;
        const disposing2 = mgr2.dispose();
        releaseRename();
        await disposing2;
        const res = await use;
        assert.deepEqual(extReasons, [], `no notification from a disposed instance, got ${JSON.stringify(extReasons)}`);
        assert.ok(res.ok === false || res.ok === true);   // 指针写入已在途，结果不限定；要限定的是销毁后不再通知
      } finally {
        if (releaseRename) releaseRename();
        await fsp.rm(home, { recursive: true, force: true });
      }
    } finally {
      fsp.rename = origRename;
    }
  });

  /* ---------- 第四轮复核（R4 functional / security）：销毁闭环、永久 busy 陷阱、路径规范化 ---------- */

  /* 在用户目录下造一个「位置可信」的外部 Fastfetch 替身：临时目录下不行，/tmp 一族被前缀检查拒绝 */
  async function mkExternalHome(prefix) {
    const home = await fsp.mkdtemp(path.join(os.homedir(), prefix));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    return { home, bin };
  }
  const blockedHttps = () => ({ get: () => { const req = new EventEmitter(); req.destroy = () => {}; process.nextTick(() => req.emit("error", new Error("blocked"))); return req; } });
  const cancelledResult = (r, label) => assert.deepEqual(r, { ok: false, errorCode: ERROR_CODES.CANCELLED }, label);

  it("R4-1a: a disposed instance refuses every entry point — no native dialog, no lock helper, no process, nothing deleted", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4entry-");
    let ext = null;
    if (process.platform !== "win32") ext = await mkExternalHome(".ff-r4entry-ext-");
    const calls = { confirm: 0, pick: 0, python: 0, spawn: 0 };
    let disposedAt = 0;
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      confirm: async () => { calls.confirm += 1; return true; },
      pickFile: async () => { calls.pick += 1; return MAC_FIXTURE; },
      python: async () => { calls.python += 1; return { cmd: process.execPath, args: [] }; },
      _deps: {
        isolatedSlot: true,
        externalPaths: ext ? [{ path: ext.bin, label: "t" }] : [],
        spawnImpl: (cmd, args) => { if (disposedAt) calls.spawn += 1; return hookedSpawn()(cmd, args); },
      },
    }));
    try {
      await importToReady(mgr);          // 磁盘上有已提交的运行时：销毁后的入口必须仍然全部拒绝
      let cid = null;
      if (ext) cid = (await mgr.detect()).status.external[0].candidateId;
      await mgr.dispose();
      disposedAt = Date.now();
      const before = { ...calls };
      cancelledResult(await mgr.install("install"), "install");
      cancelledResult(await mgr.install("reinstall"), "reinstall");
      cancelledResult(await mgr.importZip(), "importZip");
      cancelledResult(await mgr.uninstall(), "uninstall");
      if (cid) cancelledResult(await mgr.useExternal(cid), "useExternal with a real candidate");
      cancelledResult(await mgr.detect(), "detect");
      assert.equal((await mgr.probe()).ok, false, "probe");
      assert.equal((await mgr.test()).ok, false, "test");
      assert.equal(await mgr.getRuntime(), null, "getRuntime");
      assert.deepEqual(calls, before, "no native dialog, no lock helper, no process after dispose()");
      assert.equal(mgr.isBusy(), false);
      assert.equal(fs.existsSync(path.join(tmp, "tools", "fastfetch", "current.json")), true, "pointer untouched");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
      if (ext) await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("R4-1b: useExternal() parked at the native confirm box — dispose(), then the user confirms: no lock directory, no lock helper, no process", { timeout: 20000 }, async () => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const ext = await mkExternalHome(".ff-r4conf-");
    const confirmGate = gateFactory();
    const calls = { confirm: 0, python: 0, spawn: 0 };
    const mgr = createFastfetchManager(mgrOpts(ext.home, {
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.22631",
      confirm: () => { calls.confirm += 1; return confirmGate.make(); },
      python: async () => { calls.python += 1; return { cmd: process.execPath, args: [] }; },
      _deps: {
        isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: ext.bin, label: "t" }],
        spawnImpl: (cmd, args) => { calls.spawn += 1; return hookedSpawn()(cmd, args); },
      },
    }));
    try {
      const det = await mgr.detect();
      assert.equal(det.status.external.length, 1);
      const use = mgr.useExternal(det.status.external[0].candidateId);
      await until(() => calls.confirm === 1);   // 原生确认框已打开
      await mgr.dispose();                       // 对话框阶段没有在途事务：dispose() 立即返回
      confirmGate.open();                        // 用户在实例销毁之后才点了「确认」
      cancelledResult(await use);
      assert.equal(calls.python, 0, "the lock helper must never start after dispose()");
      assert.equal(calls.spawn, 0, "no fastfetch process after dispose()");
      assert.equal(fs.existsSync(path.join(ext.home, "tools", "fastfetch", "locks")), false, "no lock directory");
      assert.equal(fs.existsSync(path.join(ext.home, "tools", "fastfetch", "current.json")), false, "no pointer");
      assert.equal(mgr.isBusy(), false);
    } finally {
      confirmGate.open();
      await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("R4-1c: uninstall() parked while reading current.json — dispose() waits for it; the uninstall stops and the pointer and version dir survive", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4unrd-");
    const origReadFile = fsp.readFile;
    let suspend = false;
    let release = null;
    let suspended = null;
    let ptr = null;
    fsp.readFile = async function (p, ...rest) {
      if (suspend && String(p) === ptr) {
        suspend = false;
        if (suspended) suspended();
        await new Promise((r) => { release = r; });
      }
      return origReadFile.call(this, p, ...rest);
    };
    try {
      const reasons = [];
      const mgr = createFastfetchManager(mgrOpts(tmp, { onRuntimeChanged: (reason) => reasons.push(reason) }));
      await importToReady(mgr);
      const reasonsBefore = reasons.length;   // 首次安装的 commit 通知是合法的，只看销毁之后的
      ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      const versionsDir = path.join(tmp, "tools", "fastfetch", "versions");
      suspend = true;
      const entered = new Promise((r) => { suspended = r; });
      const un = mgr.uninstall();
      await until(() => mgr.status().component === "uninstalling");
      await entered;
      let disposeReturned = false;
      const disposing = mgr.dispose().then(() => { disposeReturned = true; });
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(disposeReturned, false, "dispose() must wait for the in-flight uninstall");
      release();
      await disposing;
      cancelledResult(await un);
      assert.equal(fs.existsSync(ptr), true, "pointer must survive: the irreversible delete never ran");
      assert.equal(fs.readdirSync(versionsDir).length, 1, "version dir must survive");
      assert.deepEqual(reasons.slice(reasonsBefore), [], `no runtime-changed callback after dispose(), got ${JSON.stringify(reasons)}`);
    } finally {
      fsp.readFile = origReadFile;
      if (release) release();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-1d: useExternal() re-authorization parked in the sampling barrier or in the verification sample run — dispose(): cancelled, the pointer is not re-committed, no process afterwards", { timeout: 20000 }, async () => {
    if (process.platform !== "win32") return;   // win32 参数语义：POSIX 宿主造不出带盘符的外部候选（isAbsoluteFor 预筛必拒），非 win32 宿主跳过
    const ext = await mkExternalHome(".ff-r4usex-");
    const ptr = path.join(ext.home, "tools", "fastfetch", "current.json");
    const sampleGate = gateFactory();
    let gateEnabled = false;
    let disposedAt = 0;
    let spawnsAfterDispose = 0;
    const origRealpath = fsp.realpath;
    let realpathAfterDispose = 0;
    fsp.realpath = async function (p, ...rest) {
      if (disposedAt && String(p) === ext.bin) realpathAfterDispose += 1;
      return origRealpath.call(this, p, ...rest);
    };
    const reasons = [];
    const spawnImpl = (cmd, args) => {
      if (disposedAt && !(args && args.includes("--hold"))) spawnsAfterDispose += 1;
      return hookedSpawn({ gate: (isVersion) => (!isVersion && gateEnabled ? sampleGate.make() : null) })(cmd, args);
    };
    const mk = () => createFastfetchManager(mgrOpts(ext.home, { platform: "win32", arch: "x64", osRelease: "10.0.22631", onRuntimeChanged: (reason) => reasons.push(reason), _deps: { isolatedSlot: true, isElevatedImpl: async () => false, externalPaths: [{ path: ext.bin, label: "t" }], spawnImpl } }));
    try {
      // 先完成一次正常授权：磁盘上有可用运行时，probe() 才会真的起子进程
      let mgr = mk();
      let det = await mgr.detect();
      assert.equal((await mgr.useExternal(det.status.external[0].candidateId)).ok, true);
      const firstAuthorizedAt = JSON.parse(await fsp.readFile(ptr, "utf8")).authorizedAt;
      const reasonsBefore = reasons.length;

      /* --- 重新授权停在采样栅栏（一个探测挂在闸门上）--- */
      gateEnabled = true;
      const held = mgr.probe();
      await until(() => sampleGate.count === 1);
      const use = mgr.useExternal(det.status.external[0].candidateId);
      let useSettled = false;
      use.then(() => { useSettled = true; }, () => { useSettled = true; });
      await until(() => mgr.status().component === "authorizing");
      disposedAt = Date.now();
      await mgr.dispose();                    // lifeAbort 杀掉挂着的探测 → 栅栏放行 → 执行体看到已销毁
      assert.equal(useSettled, true, "dispose() returns only after the in-flight re-authorization has settled (barrier case)");
      // 栅栏之后那道闸必须先拦住：销毁后连候选路径都不再解析（后面的闸是第二层，不能只靠它）
      assert.equal(realpathAfterDispose, 0, "the candidate must not be resolved again after dispose() (barrier case)");
      realpathAfterDispose = 0;
      cancelledResult(await use);
      assert.equal((await held).ok, false);
      assert.equal(JSON.parse(await fsp.readFile(ptr, "utf8")).authorizedAt, firstAuthorizedAt, "pointer re-committed after dispose() (barrier case)");
      sampleGate.open();
      gateEnabled = false;
      disposedAt = 0;

      /* --- 重新授权停在验证的采样子进程上 --- */
      mgr = mk();
      det = await mgr.detect();
      gateEnabled = true;
      const use2 = mgr.useExternal(det.status.external[0].candidateId);
      let use2Settled = false;
      use2.then(() => { use2Settled = true; }, () => { use2Settled = true; });
      await until(() => sampleGate.count === 2);   // 新的闸门：这次授权的采样子进程
      disposedAt = Date.now();
      await mgr.dispose();
      assert.equal(use2Settled, true, "dispose() returns only after the in-flight re-authorization has settled (sample-run case)");
      cancelledResult(await use2);
      assert.equal(JSON.parse(await fsp.readFile(ptr, "utf8")).authorizedAt, firstAuthorizedAt, "pointer re-committed after dispose() (sample-run case)");
      assert.equal(spawnsAfterDispose, 0, "no fastfetch process after dispose()");
      assert.deepEqual(reasons.slice(reasonsBefore), [], `no runtime-changed callback after dispose(), got ${JSON.stringify(reasons)}`);
    } finally {
      fsp.realpath = origRealpath;
      sampleGate.open();
      await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("R4-M2: the import copy honours the abort signal — nothing is read once cancelled, an interrupted copy stops, a cancel before the copy never starts it", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4copy-");
    const origMkdir = fsp.mkdir;
    let copyCalls = 0;
    let mgr = null;
    let opId = null;
    try {
      /* (a) 进入复制前 signal 已中止：一个字节都不读 */
      const ac = new AbortController();
      ac.abort();
      const touched = { open: 0, read: 0 };
      const spy = new Proxy({}, { get: (t, prop) => (Object.prototype.hasOwnProperty.call(touched, prop) ? async () => { touched[prop] += 1; throw new Error("must not touch the filesystem"); } : t[prop]) });
      await assert.rejects(
        _internals.copyRegularFileExclusive(MAC_FIXTURE, path.join(tmp, "a.zip"), fs.statSync(MAC_FIXTURE).size, process.platform, spy, ac.signal),
        (err) => err && err.errorCode === ERROR_CODES.CANCELLED,
      );
      assert.deepEqual(touched, { open: 0, read: 0 });

      /* (b) 复制中途中止：读完第一块就 abort，下一圈即停，目标文件只是残片 */
      const mid = new AbortController();
      const dst = path.join(tmp, "partial.zip");
      const wrappedFsp = Object.assign(Object.create(null), fsp, {
        open: async (...a) => {
          const fh = await fsp.open(...a);
          const origRead = fh.read.bind(fh);
          fh.read = async (...r) => { const out = await origRead(...r); mid.abort(); return out; };
          return fh;
        },
      });
      await assert.rejects(
        _internals.copyRegularFileExclusive(MAC_FIXTURE, dst, fs.statSync(MAC_FIXTURE).size, process.platform, wrappedFsp, mid.signal),
        (err) => err && err.errorCode === ERROR_CODES.CANCELLED,
      );
      assert.ok(fs.statSync(dst).size < fs.statSync(MAC_FIXTURE).size, "the copy stopped early");

      /* (c) 事务层：staging 建好之后、复制开始之前取消 → 复制从未被调用，事务以 cancelled 收尾 */
      fsp.mkdir = async function (p, ...rest) {
        const res = await origMkdir.call(this, p, ...rest);
        if (typeof p === "string" && path.basename(p) === "payload") {
          assert.equal((await mgr.cancel(opId)).ok, true);
        }
        return res;
      };
      mgr = createFastfetchManager(mgrOpts(tmp, { _deps: { isolatedSlot: true, spawnImpl: hookedSpawn(), copyImportImpl: async () => { copyCalls += 1; } } }));
      const imp = await mgr.importZip();
      opId = imp.operationId;
      await mgr._waitForIdle();
      assert.equal(copyCalls, 0, "the copy must never start after the cancel");
      assert.equal(mgr.status().lastOperation.phase, "cancelled");
      assert.equal(mgr.status().lastOperation.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(mgr.status().component, "absent");
    } finally {
      fsp.mkdir = origMkdir;
      if (mgr) await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-2: a pointer deleted while a reinstall is downloading — the failed transaction leaves no ready+source:null half state; sampling says no-runtime and the management entries do not lock up", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4p1-");
    const macBytes = fs.readFileSync(MAC_FIXTURE);
    let hang = false;
    let dropDl = null;
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      _deps: {
        isolatedSlot: true, spawnImpl: hookedSpawn(),
        httpsImpl: makeMockHttps((u, o, req, cb) => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = { "content-length": String(macBytes.length) };
          cb(res);
          if (hang) {
            dropDl = () => res.destroy(new Error("connection dropped"));
            return;
          }
          res.end(macBytes);
        }),
      },
    }));
    const ptr = path.join(tmp, "tools", "fastfetch", "current.json");
    try {
      await importToReady(mgr);
      hang = true;
      assert.equal((await mgr.install("reinstall")).ok, true);
      await until(() => typeof dropDl === "function");
      assert.equal(mgr.status().operation.phase, "downloading");   // 下载期采样未暂停：一拍 getRuntime() 会看到指针已没了
      await fsp.unlink(ptr);
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().component, "absent");
      dropDl();
      await mgr._waitForIdle();
      const s = mgr.status();
      assert.equal(s.lastOperation.phase, "failed");
      assert.equal(s.lastOperation.errorCode, ERROR_CODES.NETWORK_FAILED);
      assert.equal(s.source, null);
      assert.notEqual(s.component, "ready", "must not restore ready from the stale prevReady snapshot");
      const pr = await mgr.probe();
      assert.equal(pr.ok, false);
      assert.equal(pr.errorCode, "no-runtime", `sampling must not be stuck on busy, got ${pr.errorCode}`);
      assert.equal((await mgr.uninstall()).errorCode, ERROR_CODES.NOT_INSTALLED, "uninstall reflects the real state instead of being locked");
      hang = false;
      assert.equal((await mgr.install("install")).ok, true, "a fresh install is offered again");
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "ready");
    } finally {
      hang = false;
      if (dropDl) dropDl();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-2: a malformed pointer source and a permission error on current.json are integrity failures — never a silent null, never a cleared state face; both recover once the file is sound again", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4p2-");
    const origLstat = fsp.lstat;
    let ptr = null;
    let denyPointer = false;
    fsp.lstat = async function (p, ...rest) {
      if (denyPointer && String(p) === ptr) {
        const err = new Error("EACCES: permission denied");
        err.code = "EACCES";
        throw err;
      }
      return origLstat.call(this, p, ...rest);
    };
    try {
      const mgr = createFastfetchManager(mgrOpts(tmp));
      await importToReady(mgr);
      ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      const good = await fsp.readFile(ptr);

      /* source 非法 */
      await fsp.writeFile(ptr, JSON.stringify({ schemaVersion: 1, source: "bogus" }));
      mgr.invalidate();
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().component, "failed");
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      const pr = await mgr.probe();
      assert.equal(pr.ok, false);
      assert.equal(pr.errorCode, "integrity-failed", `not busy forever, got ${pr.errorCode}`);

      /* 还原 → 自动恢复 ready */
      await fsp.writeFile(ptr, good);
      assert.ok(await mgr.getRuntime());
      assert.equal(mgr.status().component, "ready");
      assert.equal(mgr.status().error, null);

      /* lstat(current.json) 报 EACCES：不是「指针不存在」，状态面不得被清空 */
      denyPointer = true;
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().component, "failed");
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);
      assert.equal(mgr.status().source, "managed", "the state face must not be cleared by a permission error");
      assert.equal((await mgr.probe()).errorCode, "integrity-failed");
      denyPointer = false;
      assert.ok(await mgr.getRuntime());
      assert.equal(mgr.status().component, "ready");
      assert.equal(mgr.status().error, null);
    } finally {
      fsp.lstat = origLstat;
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-3: integrity-failed, then a failed offline retry, then the binary restored — the status face follows the sampling face back to ready and keeps the failure record", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4rec-");
    const mgr = createFastfetchManager(mgrOpts(tmp, { _deps: { isolatedSlot: true, spawnImpl: hookedSpawn(), httpsImpl: blockedHttps() } }));
    try {
      await importToReady(mgr);
      const versionsDir = path.join(tmp, "tools", "fastfetch", "versions");
      const bin = path.join(versionsDir, fs.readdirSync(versionsDir)[0], "fastfetch");
      const good = await fsp.readFile(bin);
      await fsp.writeFile(bin, Buffer.concat([good, Buffer.from("tampered")]));
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED);

      // 离线重试安装：下载被挡 → failed / network-failed（source 仍是 managed）
      assert.equal((await mgr.install("install")).ok, true);
      await mgr._waitForIdle();
      assert.equal(mgr.status().component, "failed");
      assert.equal(mgr.status().error, ERROR_CODES.NETWORK_FAILED);

      // 磁盘上的旧版本被还原：采样面恢复出数，状态面必须跟上
      await fsp.writeFile(bin, good);
      assert.ok(await mgr.getRuntime());
      assert.equal((await mgr.probe()).ok, true);
      assert.equal(mgr.status().component, "ready", "status face must not stay on failed while sampling works");
      assert.equal(mgr.status().error, null);
      assert.equal(mgr.status().lastOperation.phase, "failed", "the failure record stays in lastOperation");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-m1: a runtime read that is disposed in the middle of validation leaves no half-written state face", { timeout: 20000 }, async () => {
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r4half-"));
    const origRealpath = fsp.realpath;
    let suspend = false;
    let suspendPath = null;   // 伪造指针里的外部二进制路径
    let release = null;
    let suspended = null;
    fsp.realpath = async function (p, ...rest) {
      if (suspend && suspendPath && String(p) === suspendPath) {
        suspend = false;
        if (suspended) suspended();
        await new Promise((r) => { release = r; });
      }
      return origRealpath.call(this, p, ...rest);
    };
    try {
      const mgr = createFastfetchManager(mgrOpts(home, { _deps: { isolatedSlot: true, spawnImpl: hookedSpawn() } }));
      assert.equal(mgr.status().component, "absent");
      // absent 起步之后出现一份伪造指针：指向全局可写目录里的 0777 文件
      const ww = path.join(home, "ww");
      await fsp.mkdir(ww, { mode: 0o777 });
      await fsp.chmod(ww, 0o777);
      const badBin = path.join(ww, "fastfetch");
      await fsp.writeFile(badBin, "#!/bin/sh\necho 2.72.0\n", { mode: 0o777 });
      await fsp.chmod(badBin, 0o777);
      const rootDir = path.join(home, "tools", "fastfetch");
      await fsp.mkdir(rootDir, { recursive: true });
      await fsp.writeFile(path.join(rootDir, "current.json"), JSON.stringify({
        schemaVersion: 1, source: "external", version: MANIFEST.version, realpath: badBin, sha256: sha256File(badBin),
      }));
      suspend = true;
      suspendPath = badBin;
      const entered = new Promise((r) => { suspended = r; });
      const rt = mgr.getRuntime();
      await entered;
      await mgr.dispose();
      release();
      assert.equal(await rt, null);
      assert.equal(mgr.status().component, "absent", "a read that went stale mid-validation must not leave ready behind");
      assert.equal(mgr.status().source, null);
      assert.equal(mgr.status().error, null);
    } finally {
      fsp.realpath = origRealpath;
      if (release) release();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("R4-M1: getRuntime() refuses non-canonical spellings of the external realpath (dot segment, relative, intermediate symlink) and world-writable ancestors; the canonical spelling recovers", { timeout: 20000 }, async () => {
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r4m1-"));
    const mgr = createFastfetchManager(mgrOpts(home, {
      _deps: { isolatedSlot: true, externalPaths: [{ path: path.join(home, "fastfetch"), label: "t" }], spawnImpl: hookedSpawn() },
    }));
        const origRealpath = fsp.realpath;
        let watchedPath = null;
        let realpathCalls = 0;
        fsp.realpath = async function (p, ...rest) {
          if (watchedPath !== null && String(p) === watchedPath) realpathCalls += 1;
          return origRealpath.call(this, p, ...rest);
        };
    try {
      const bin = path.join(home, "fastfetch");
      await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(bin, 0o755);
      const link = path.join(home, "link");
      await fsp.symlink(home, link);
      const g777 = path.join(home, "g777");
      await fsp.mkdir(g777, { mode: 0o777 });
      await fsp.chmod(g777, 0o777);
      const sub = path.join(g777, "sub");
      await fsp.mkdir(sub, { mode: 0o755 });
      const gbin = path.join(sub, "fastfetch");
      await fsp.writeFile(gbin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(gbin, 0o755);

      const det = await mgr.detect();
      assert.equal(det.status.external.length, 1);
      assert.equal((await mgr.useExternal(det.status.external[0].candidateId)).ok, true);
      assert.ok(await mgr.getRuntime());
      const ptr = path.join(home, "tools", "fastfetch", "current.json");
      const good = JSON.parse(await fsp.readFile(ptr, "utf8"));
      const variants = [
        ["dot segment", home + "/./fastfetch", home + "/./fastfetch"],
        ["relative", "fastfetch", bin],
        ["intermediate symlink", path.join(link, "fastfetch"), path.join(link, "fastfetch")],
        ["world-writable grandparent", gbin, gbin],
      ];
      for (const [label, realpath, hashSource] of variants) {
        // 文件内容哈希给对：只让「路径写法」这一项不满足
        await fsp.writeFile(ptr, JSON.stringify({ ...good, realpath, sha256: sha256File(hashSource) }));
        mgr.invalidate();
        watchedPath = realpath;
        realpathCalls = 0;
        assert.equal(await mgr.getRuntime(), null, label);
        watchedPath = null;
        if (label === "relative") {
          assert.equal(realpathCalls, 0, "a non-absolute pointer path is refused before any filesystem access");
        } else {
          assert.ok(realpathCalls >= 1, `${label}: the spelling is resolved first and then compared`);
        }
        assert.equal(mgr.status().component, "failed", label);
        assert.equal(mgr.status().error, ERROR_CODES.INTEGRITY_FAILED, label);
      }
      await fsp.writeFile(ptr, JSON.stringify(good));
      mgr.invalidate();
      assert.ok(await mgr.getRuntime());
      assert.equal(mgr.status().component, "ready", "the canonical spelling is accepted again");
      assert.equal(mgr.status().error, null);
    } finally {
      fsp.realpath = origRealpath;
      await mgr.dispose();
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("R4-6: dispose() kills an in-flight probe child at once instead of waiting for the probe timeout", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4kill-");
    const sampleGate = gateFactory();
    let gateEnabled = false;
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      _deps: { isolatedSlot: true, spawnImpl: hookedSpawn({ gate: (isVersion) => (!isVersion && gateEnabled ? sampleGate.make() : null) }) },
    }));
    try {
      await importToReady(mgr);
      gateEnabled = true;
      const held = mgr.probe();
      await sampleGate.entered;
      const killsBefore = hookedSpawn.kills;
      const t0 = Date.now();
      await mgr.dispose();                 // 闸门不放行：探测子进程只能被 dispose() 杀掉
      const elapsed = Date.now() - t0;
      assert.ok(hookedSpawn.kills - killsBefore >= 1, "dispose() must kill the in-flight probe child");
      assert.ok(elapsed < 1500, `dispose() must not wait for the probe timeout, took ${elapsed}ms`);
      assert.equal((await held).ok, false);
    } finally {
      sampleGate.open();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });


  it("R4-1e: uninstall() parked at the native confirm box — dispose(), then the user confirms: no lock, nothing deleted", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4unconf-");
    const confirmGate = gateFactory();
    const calls = { confirm: 0, python: 0 };
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      confirm: () => { calls.confirm += 1; return confirmGate.make(); },
      python: async () => { calls.python += 1; return { cmd: process.execPath, args: [] }; },
    }));
    try {
      await importToReady(mgr);             // 导入不过确认框：confirm 只会被卸载调用；导入自己取过一次锁
      const pythonBefore = calls.python;
      const ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      const versionsDir = path.join(tmp, "tools", "fastfetch", "versions");
      const un = mgr.uninstall();
      await until(() => calls.confirm === 1);   // 原生确认框已打开
      await mgr.dispose();                       // 对话框阶段没有在途事务：dispose() 立即返回
      confirmGate.open();                        // 用户在实例销毁之后才点了「确认卸载」
      cancelledResult(await un);
      assert.equal(calls.python, pythonBefore, "the lock helper must never start after dispose()");
      assert.equal(fs.existsSync(ptr), true, "pointer must survive");
      assert.equal(fs.readdirSync(versionsDir).length, 1, "version dir must survive");
      assert.equal(mgr.isBusy(), false);
    } finally {
      confirmGate.open();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-1f: dispose() landing right before the pointer write of an external authorization — no pointer, cancelled", { timeout: 20000 }, async () => {
    if (process.platform === "win32") return;
    const ext = await mkExternalHome(".ff-r4last-");
    let disposing = null;
    const mgr = createFastfetchManager(mgrOpts(ext.home, {
      // parse() 在验证采样成功之后、落指针之前被同步调用：在这里销毁，正好卡在「提交前最后一道闸」上
      parse: (stdout) => { disposing = mgr.dispose(); return defaultParse(stdout); },
      _deps: { isolatedSlot: true, externalPaths: [{ path: ext.bin, label: "t" }], spawnImpl: hookedSpawn() },
    }));
    try {
      const det = await mgr.detect();
      cancelledResult(await mgr.useExternal(det.status.external[0].candidateId));
      await disposing;
      assert.equal(fs.existsSync(path.join(ext.home, "tools", "fastfetch", "current.json")), false, "pointer must not be written once disposed");
      assert.equal(mgr.isBusy(), false);
    } finally {
      if (disposing) await disposing;
      await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("R4-1h: uninstall() whose native confirm box throws after dispose() — reported as cancelled, nothing deleted", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4unthrow-");
    let disposing = null;
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      confirm: async () => { disposing = mgr.dispose(); throw new Error("dialog failed"); },
    }));
    try {
      await importToReady(mgr);             // 导入不过确认框：confirm 只会被卸载调用
      const ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      assert.deepEqual(await mgr.uninstall(), { ok: false, errorCode: ERROR_CODES.CANCELLED });
      await disposing;
      assert.equal(fs.existsSync(ptr), true, "pointer must survive");
      assert.equal(mgr.isBusy(), false);
    } finally {
      if (disposing) await disposing;
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("A14: disk full while the pointer of a new install is being replaced — the previous runtime stays installed and usable, the pointer is byte-identical, and the uncommitted version dir is removed by the next successful install", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-a14nospc-");
    const origRename = fsp.rename;
    const ff = path.join(tmp, "tools", "fastfetch");
    const ptr = path.join(ff, "current.json");
    const versionsDir = path.join(ff, "versions");
    let failPointer = false;
    let mgr = null;
    fsp.rename = async function (a, b, ...rest) {
      if (failPointer && b === ptr) {
        const err = new Error("simulated disk full");
        err.code = "ENOSPC";
        throw err;
      }
      return origRename.call(this, a, b, ...rest);
    };
    try {
      mgr = createFastfetchManager(mgrOpts(tmp));
      await importToReady(mgr);
      const firstText = await fsp.readFile(ptr, "utf8");
      const first = JSON.parse(firstText);
      failPointer = true;
      assert.equal((await mgr.importZip()).ok, true);
      await mgr._waitForIdle();
      failPointer = false;
      assert.equal(mgr.status().lastOperation.phase, "failed");
      assert.equal(mgr.status().lastOperation.errorCode, ERROR_CODES.DISK_SPACE);
      assert.equal(mgr.status().component, "ready", "the previous runtime is still the installed one");
      assert.equal(mgr.status().source, "managed");
      assert.equal(await fsp.readFile(ptr, "utf8"), firstText, "pointer byte-identical (raw text): only the temp copy is unlinked");
      assert.equal((await fsp.readdir(versionsDir)).length, 2, "the renamed-but-uncommitted version dir stays until the next locked cleanup");
      assert.equal((await fsp.readdir(path.join(ff, "staging"))).length, 0, "staging is empty");
      assert.deepEqual((await listFilesUnder(ff)).filter((n) => n.endsWith(".tmp")), [], "no temp file is left anywhere under tools/fastfetch");
      assert.ok(await mgr.getRuntime(), "the previous runtime still validates");
      assert.equal((await mgr.probe()).ok, true, "the previous runtime still samples");
      await importToReady(mgr);               // 下一次成功安装：持锁清理没有指针引用的版本目录
      assert.equal((await fsp.readdir(versionsDir)).length, 1, "only the newly committed version dir is left");
    } finally {
      fsp.rename = origRename;
      if (mgr) await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("A14: staging / trash / unreferenced version dirs left behind by a crashed install are never trusted nor executed, and are removed by the next install that holds the lock", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-a14orphan-");
    const ff = path.join(tmp, "tools", "fastfetch");
    const dirs = { staging: path.join(ff, "staging"), trash: path.join(ff, "trash"), versions: path.join(ff, "versions") };
    const spawned = [];
    const inner = hookedSpawn();
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      _deps: Object.assign({}, mgrOpts(tmp)._deps, {
        spawnImpl: (cmd, args, opts) => { spawned.push(String(cmd)); return inner(cmd, args, opts); },
      }),
    }));
    try {
      await importToReady(mgr);
      // 模拟上一次事务在提交前崩溃：staging 里留着半截 payload，trash 里留着没删完的目录，versions 里多出一个没有指针引用的目录
      const plant = async (dir, name) => {
        await fsp.mkdir(path.join(dir, name), { recursive: true });
        await fsp.writeFile(path.join(dir, name, "fastfetch"), "#!/bin/sh\necho pwned\n");
      };
      await plant(dirs.staging, "deadbeefdeadbeefdeadbeefdeadbeef");
      await plant(dirs.trash, "1234-abcd");
      await plant(dirs.versions, "0.0.0-dead-00000000");
      mgr.invalidate();
      spawned.length = 0;
      assert.equal((await mgr.getRuntime()).version, MANIFEST.version, "only the committed runtime validates");
      assert.equal((await mgr.probe()).ok, true);
      assert.equal(spawned.some((c) => /deadbeef|1234-abcd|0\.0\.0-dead/.test(c)), false, `nothing from the leftovers is ever executed, got ${JSON.stringify(spawned)}`);
      await importToReady(mgr);               // 下一次成功安装：持锁清理
      assert.equal((await fsp.readdir(dirs.staging)).length, 0, "staging cleaned");
      assert.equal((await fsp.readdir(dirs.trash)).length, 0, "trash cleaned");
      assert.equal((await fsp.readdir(dirs.versions)).length, 1, "only the newly committed version dir is left");
    } finally {
      await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("A14: a busy rename at commit — a transient EPERM is retried and the install succeeds; a rename that stays busy fails cleanly with the previous runtime intact", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-a14busy-");
    const origRename = fsp.rename;
    const ff = path.join(tmp, "tools", "fastfetch");
    const ptr = path.join(ff, "current.json");
    const versionsDir = path.join(ff, "versions");
    let busyBudget = 0;                     // > 0：版本目录的改名还能失败这么多次
    let mgr = null;
    fsp.rename = async function (a, b, ...rest) {
      if (busyBudget > 0 && typeof b === "string" && b.startsWith(versionsDir + path.sep)) {
        busyBudget -= 1;
        const err = new Error("simulated file busy");
        err.code = "EPERM";
        throw err;
      }
      return origRename.call(this, a, b, ...rest);
    };
    try {
      mgr = createFastfetchManager(mgrOpts(tmp));
      await importToReady(mgr);
      const first = JSON.parse(await fsp.readFile(ptr, "utf8"));
      busyBudget = 2;                        // 瞬时忙：重试后成功
      await importToReady(mgr);
      assert.equal(busyBudget, 0, "both transient EPERM were absorbed by the retry ladder");
      const second = JSON.parse(await fsp.readFile(ptr, "utf8"));
      assert.notEqual(second.dir, first.dir, "the version dir was really replaced through the retried rename");
      assert.equal((await fsp.readdir(versionsDir)).length, 1, "the committed version dir replaced the previous one through the normal cleanup");
      busyBudget = 99;                       // 一直忙：重试耗尽后干净失败
      assert.equal((await mgr.importZip()).ok, true);
      await mgr._waitForIdle();
      busyBudget = 0;
      assert.equal(mgr.status().lastOperation.phase, "failed");
      assert.equal(mgr.status().lastOperation.errorCode, ERROR_CODES.READ_ONLY_PATH);
      assert.equal(mgr.status().component, "ready", "the previous runtime is still the installed one");
      assert.deepEqual(JSON.parse(await fsp.readFile(ptr, "utf8")), second, "pointer untouched");
      assert.equal((await fsp.readdir(versionsDir)).length, 1, "no half-moved version dir is left behind");
      assert.equal((await fsp.readdir(path.join(ff, "staging"))).length, 0, "the payload is removed with its staging dir");
      assert.equal((await mgr.probe()).ok, true, "the previous runtime still samples");
    } finally {
      fsp.rename = origRename;
      if (mgr) await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-M2: (d) transaction level — a cancel seen by the real import copy stops the transaction as cancelled before anything is committed", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4copytx-");
    const origOpen = fsp.open;
    let opId = null;
    let mgr = null;
    let readsAfterCancel = 0;
    // 只包「导入源」那一个句柄：读完第一块就取消事务，复制循环必须在下一圈看到 abort
    fsp.open = async function (p, ...rest) {
      const fh = await origOpen.call(this, p, ...rest);
      if (typeof p === "string" && p === MAC_FIXTURE) {
        const origRead = fh.read.bind(fh);
        let cancelledOnce = false;
        fh.read = async (...r) => {
          // 取消之后的每一圈读取都记一笔：signal 必须真的传进复制循环，不能等整份拷完才在后面的事务闸停下
          if (cancelledOnce) readsAfterCancel += 1;
          const out = await origRead(...r);
          if (!cancelledOnce) { cancelledOnce = true; await mgr.cancel(opId); }
          return out;
        };
      }
      return fh;
    };
    try {
      mgr = createFastfetchManager(mgrOpts(tmp));   // 不注入 copyImportImpl：走真实的 copyRegularFileExclusive
      const imp = await mgr.importZip();
      opId = imp.operationId;
      await mgr._waitForIdle();
      assert.equal(mgr.status().lastOperation.phase, "cancelled");
      assert.equal(mgr.status().lastOperation.errorCode, ERROR_CODES.CANCELLED);
      assert.equal(mgr.status().component, "absent");
      assert.equal(readsAfterCancel, 0, "no further chunk is read from the import source after the cancel: the copy loop itself sees the abort");
      assert.equal(fs.existsSync(path.join(tmp, "tools", "fastfetch", "current.json")), false, "nothing committed");
    } finally {
      fsp.open = origOpen;
      if (mgr) await mgr.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-m1: the state face follows a runtime committed by another instance while this one is already running — and only after validation passes", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-r4face-");
    const observer = createFastfetchManager(mgrOpts(tmp));
    const actor = createFastfetchManager(mgrOpts(tmp));
    try {
      assert.equal(observer.status().component, "absent");
      await importToReady(actor);
      assert.equal(observer.status().component, "absent", "nothing is noticed before the next runtime read");
      assert.ok(await observer.getRuntime());
      assert.equal(observer.status().component, "ready");
      assert.equal(observer.status().source, "managed");
      assert.equal(observer.status().version, MANIFEST.version);
    } finally {
      await actor.dispose();
      await observer.dispose();
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("R4-m2: the state face follows an external runtime authorized by another instance — external-found → ready/external only after validation passes", { timeout: 20000 }, async () => {
    if (process.platform === "win32") return;
    const ext = await mkExternalHome(".ff-r4faceext-");
    const mk = () => createFastfetchManager(mgrOpts(ext.home, {
      _deps: { isolatedSlot: true, externalPaths: [{ path: ext.bin, label: "t" }], spawnImpl: hookedSpawn() },
    }));
    const observer = mk();
    const actor = mk();
    try {
      const det = await observer.detect();
      assert.equal(observer.status().component, "external-found");
      assert.equal(observer.status().source, null, "a detected candidate alone is not a runtime");
      const detActor = await actor.detect();
      assert.equal((await actor.useExternal(detActor.status.external[0].candidateId)).ok, true);
      assert.equal(observer.status().component, "external-found", "nothing is noticed before the next runtime read");
      assert.ok(await observer.getRuntime());
      assert.equal(observer.status().component, "ready");
      assert.equal(observer.status().source, "external");
      assert.equal(observer.status().version, MANIFEST.version);
    } finally {
      await actor.dispose();
      await observer.dispose();
      await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("R4-6: a runtime read whose hash straddles a commit is discarded as stale; the re-committed pointer invalidates the identity cache (the next read hashes again) while an unchanged runtime is served from it", { timeout: 20000 }, async () => {
    if (process.platform === "win32") return;
    const ext = await mkExternalHome(".ff-r4cache-");
    const mgr = createFastfetchManager(mgrOpts(ext.home, {
      _deps: { isolatedSlot: true, externalPaths: [{ path: ext.bin, label: "t" }], spawnImpl: hookedSpawn() },
    }));
    const origOpen = fsp.open;
    let armed = false;            // true：二进制的下一次哈希读取挂起，直到放行
    let watching = false;         // true：统计二进制被打开的次数（每重新哈希一次打开一次）
    let opensOfBinary = 0;
    let releaseHash = null;
    let enteredHash = null;
    const hashEntered = new Promise((r) => { enteredHash = r; });
    fsp.open = async function (p, ...rest) {
      const fh = await origOpen.call(this, p, ...rest);
      if (p !== ext.bin) return fh;
      if (watching) opensOfBinary += 1;
      if (armed) {
        armed = false;
        const released = new Promise((r) => { releaseHash = r; });
        const origRead = fh.read.bind(fh);
        let paused = false;
        fh.read = async (...r) => {
          if (!paused) { paused = true; enteredHash(); await released; }
          return origRead(...r);
        };
      }
      return fh;
    };
    try {
      const det = await mgr.detect();
      assert.equal((await mgr.useExternal(det.status.external[0].candidateId)).ok, true);
      mgr.invalidate();                                   // 下一次读取必须重新哈希

      armed = true;
      const straddled = mgr.getRuntime();                 // 哈希挂在第一块读取上
      await hashEntered;
      assert.equal((await mgr.useExternal(det.status.external[0].candidateId)).ok, true, "re-authorization commits while the read is parked in its hash");
      releaseHash();
      assert.equal(await straddled, null, "the straddled read is discarded as stale");

      watching = true;
      assert.ok(await mgr.getRuntime());
      // 指针被重新提交（mtime / inode 变了）：身份缓存随之作废，这一次读取必须重新哈希二进制
      assert.equal(opensOfBinary, 1, "the pointer was re-committed: the identity cache is invalidated and the binary is hashed again");
      opensOfBinary = 0;
      assert.ok(await mgr.getRuntime());
      assert.equal(opensOfBinary, 0, "control: with an unchanged runtime the identity cache does serve the next read");
    } finally {
      fsp.open = origOpen;
      if (releaseHash) releaseHash();
      await mgr.dispose();
      await fsp.rm(ext.home, { recursive: true, force: true });
    }
  });

  it("NF-3: the uninstall sampling barrier gives up after PROBE_BARRIER_TIMEOUT_MS even when the probe child ignores the kill", { timeout: 20000 }, async () => {
    const tmp = await mkTmpDir("ff-nf3-");
    const base = hookedSpawn();
    let sampleSpawns = 0;
    // 无视 SIGTERM / SIGKILL 的采样替身：6s 后才自行退出（晚于栅栏超时）
    const stubbornSample = () => {
      const ee = new EventEmitter();
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.stdin = new PassThrough();
      ee.kill = () => {};
      setTimeout(() => {
        ee.stdout.end(JSON.stringify([{ type: "CPU", result: { temperature: 45 } }]));
        ee.emit("close", 0, null);
      }, 6000);
      return ee;
    };
    const mgr = createFastfetchManager(mgrOpts(tmp, {
      _deps: {
        isolatedSlot: true,
        spawnImpl: (cmd, args) => {
          if (!(args && args.includes("--hold")) && !(args && args.includes("--version-raw"))) { sampleSpawns += 1; return stubbornSample(); }
          return base(cmd, args);
        },
      },
    }));
    try {
      await importToReady(mgr);
      const ptr = path.join(tmp, "tools", "fastfetch", "current.json");
      const held = mgr.probe();
      await until(() => sampleSpawns === 2);   // 第 1 次采样来自提交前的验证；这次是挂在闸门上的探测
      const t0 = Date.now();
      const res = await mgr.uninstall();
      const elapsed = Date.now() - t0;
      assert.equal(res.ok, true);
      assert.equal(fs.existsSync(ptr), false);
      // 栅栏 4000ms 放行 → 卸载在 4s 出头完成；若干等子进程（6s）或栅栏被改短都会落在窗口之外
      assert.ok(elapsed >= 3800, `barrier must wait up to its 4s budget, uninstall returned after ${elapsed}ms`);
      assert.ok(elapsed < 5600, `barrier must give up before the stubborn child exits (6s), uninstall returned after ${elapsed}ms`);
      assert.equal((await held).ok, false);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

// =============================================================================
// 第四轮复核（安全 R4-M1 / R4-m2）：UNC 与设备路径的全部写法、候选路径预筛、空归档前置字节
// =============================================================================
describe("R4 path & archive hardening (security review R4-M1 / R4-m2)", () => {
  const BS = String.fromCharCode(92);
  const NUL = String.fromCharCode(0);
  const NO_TOUCH = { open: 0, stat: 0, realpath: 0, lstat: 0, read: 0 };
  // 一碰就抛的 fsPromises 替身：用来证明被测代码在拒绝之前没有触发任何文件系统调用（Windows 上一次 open 就可能触发出站 SMB 认证）
  function spyFs() {
    const calls = { ...NO_TOUCH };
    const fsSpy = new Proxy({}, {
      get(target, prop) {
        if (Object.prototype.hasOwnProperty.call(calls, prop)) {
          return async () => { calls[prop] += 1; throw new Error("must not touch the filesystem: " + String(prop)); };
        }
        return target[prop];
      },
    });
    return { fsSpy, calls };
  }

  it("R4-M1: copyRegularFileExclusive refuses every UNC / device-path spelling (mixed slashes, NT prefixes, NUL) before touching the filesystem", async () => {
    const bad = [
      BS + BS + "evil" + BS + "share" + BS + "a.zip",
      "//evil/share/a.zip",
      BS + "/evil" + BS + "share" + BS + "a.zip",
      "/" + BS + "evil" + BS + "share" + BS + "a.zip",
      BS + BS + "?" + BS + "UNC" + BS + "evil" + BS + "share" + BS + "a.zip",
      BS + "??" + BS + "UNC" + BS + "evil" + BS + "share" + BS + "a.zip",
      BS + BS + "." + BS + "PhysicalDrive1",
      BS + "??/UNC/evil/share/a.zip",
      "/??" + BS + "UNC" + BS + "evil" + BS + "share" + BS + "a.zip",
      "/??/UNC/evil/share/a.zip",
      BS + "./pipe/evil",
      "C:" + BS + "safe" + BS + "a" + NUL + ".zip",
    ];
    for (const src of bad) {
      const { fsSpy, calls } = spyFs();
      await assert.rejects(
        _internals.copyRegularFileExclusive(src, path.join("dest", "a.zip"), 10, "win32", fsSpy),
        (err) => err && err.errorCode === ERROR_CODES.ARCHIVE_INVALID,
        `must refuse: ${JSON.stringify(src)}`,
      );
      assert.deepEqual(calls, NO_TOUCH, JSON.stringify(src));
    }
  });

  it("R4-M1: detectExternal never stats a UNC / device-path / relative candidate — mixed slashes and NT prefixes included; a legitimate absolute candidate does reach stat", async () => {
    const cases = [
      { platform: "win32", env: { USERPROFILE: BS + BS + "evil" + BS + "share" } },
      { platform: "win32", env: { USERPROFILE: BS + "/evil" + BS + "share" } },
      { platform: "win32", env: { LOCALAPPDATA: "//evil/share" } },
      { platform: "win32", env: { ProgramFiles: BS + "??" + BS + "evil" + BS + "share" } },
      { platform: "win32", env: { ProgramFiles: BS + "??/UNC/evil/share" } },
      { platform: "win32", env: { USERPROFILE: BS + "foo" } },
      { platform: "win32", env: { USERPROFILE: "/foo" } },
      { platform: "win32", env: { USERPROFILE: "C:foo" } },
      { platform: "darwin", externalPaths: [{ path: "relative/fastfetch", label: "rel" }] },
      { platform: "darwin", externalPaths: [{ path: BS + BS + "evil" + BS + "share" + BS + "fastfetch", label: "unc" }] },
    ];
    for (const c of cases) {
      const { fsSpy, calls } = spyFs();
      const found = await _internals.detectExternal({ platform: c.platform, env: c.env || {}, externalPaths: c.externalPaths, fsPromises: fsSpy });
      assert.deepEqual(found, [], JSON.stringify(c));
      assert.deepEqual(calls, NO_TOUCH, JSON.stringify(c));
    }
    // 对照：合法的绝对路径候选会走到 stat（替身抛错 → 静默忽略，等价于文件不存在）
    const legit = spyFs();
    assert.deepEqual(await _internals.detectExternal({ platform: "darwin", externalPaths: [{ path: "/opt/homebrew/bin/fastfetch", label: "brew" }], fsPromises: legit.fsSpy }), []);
    assert.equal(legit.calls.stat, 1, "a legitimate candidate is probed");
    // 对照：带盘符根的 Windows 候选同样会走到 stat
    const legitWin = spyFs();
    assert.deepEqual(await _internals.detectExternal({ platform: "win32", env: { USERPROFILE: "C:" + BS + "Users" + BS + "bob" }, fsPromises: legitWin.fsSpy }), []);
    assert.equal(legitWin.calls.stat, 1, "a drive-root candidate is probed");
  });

  it("R4-m2: an empty archive must not carry leading bytes; a bare empty central directory is fine", () => {
    const empty = buildZip([]);
    const parsed = _internals.parseCentralDirectory(empty);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.entries, []);
    const prefix = Buffer.alloc(64, 0x4d);
    const withPrefix = Buffer.concat([prefix, empty]);
    withPrefix.writeUInt32LE(prefix.length, withPrefix.length - 22 + 16);   // cdOffset 指向前置字节之后（中央目录本身为空）
    const r = _internals.parseCentralDirectory(withPrefix);
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, ERROR_CODES.ARCHIVE_INVALID);
    assert.match(r.reason, /leading prefix/);
  });
  it("R4-M1: isSafeExternalTarget() is self-contained — relative and UNC / device spellings are refused without a single filesystem call, a non-canonical spelling is refused after exactly one realpath(); the canonical spelling of the same file is accepted", async () => {
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r4safe-"));
    const safe = _internals.isSafeExternalTarget;
    assert.equal(typeof safe, "function");
    let fsCalls = 0;
    const countingFs = new Proxy(fsp, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => { fsCalls += 1; return value.apply(target, args); };
      },
    });
    try {
      await fsp.mkdir(path.join(home, "bin"));
      const bin = path.join(home, "bin", "fastfetch");
      await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(bin, 0o755);

      fsCalls = 0;
      assert.equal(await safe("bin/fastfetch", "darwin", countingFs), false, "relative spelling");
      assert.equal(await safe("//server/share/fastfetch", "darwin", countingFs), false, "UNC spelling with forward slashes");
      assert.equal(await safe("\\\\.\\device\\path", "darwin", countingFs), false, "device-path spelling");
      assert.equal(fsCalls, 0, "relative and UNC / device spellings are refused before any filesystem call");

      fsCalls = 0;
      assert.equal(await safe(home + "/bin/../bin/fastfetch", "darwin", countingFs), false, "non-canonical spelling (dot segment) of a safe file");
      assert.equal(fsCalls, 1, "the non-canonical spelling costs exactly one realpath() and is then refused");
      assert.equal(await safe(bin, "darwin", countingFs), true, "the canonical spelling of the same file is accepted");
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });


  it("R5-m1: isSafeExternalTarget() on win32 only accepts a drive-root spelling — root-relative, drive-relative, alternate-data-stream and single-slash NT-prefix spellings are refused without a single filesystem call; on POSIX a world-writable or non-root-owned root directory refuses an otherwise safe file", async () => {
    const safe = _internals.isSafeExternalTarget;
    const refused = [
      BS + "foo" + BS + "fastfetch.exe",
      "/foo/fastfetch.exe",
      "C:foo" + BS + "fastfetch.exe",
      "C:" + BS + "dir" + BS + "fastfetch.exe:stream",
      BS + "??/UNC/evil/share/fastfetch.exe",
    ];
    for (const p of refused) {
      const { fsSpy, calls } = spyFs();
      assert.equal(await safe(p, "win32", fsSpy), false, JSON.stringify(p));
      assert.deepEqual(calls, NO_TOUCH, JSON.stringify(p));
    }
    // 对照：带盘符根的规范写法在 win32 下走到 lstat 就被接受（目录 ACL 不看 mode 位）
    const probed = [];
    const okFs = {
      realpath: async (p) => p,
      lstat: async (p) => { probed.push(p); return { isFile: () => true, isSymbolicLink: () => false }; },
    };
    const driveRoot = "C:" + BS + "Users" + BS + "bob" + BS + "fastfetch.exe";
    assert.equal(await safe(driveRoot, "win32", okFs), true);
    assert.deepEqual(probed, [driveRoot]);

    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r5root-"));
    try {
      const bin = path.join(home, "fastfetch");
      await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
      await fsp.chmod(bin, 0o755);
      // 只替换对根目录的 lstat：文件与中间目录仍用真实文件系统
      const withRoot = (rootStat) => new Proxy(fsp, {
        get(target, key) {
          if (key === "lstat") return async (p, ...rest) => (p === "/" ? rootStat : target.lstat(p, ...rest));
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const dir = (mode, uid) => ({ isDirectory: () => true, isSymbolicLink: () => false, mode, uid });
      assert.equal(await safe(bin, "darwin", withRoot(dir(0o40755, 0))), true, "control: root 0755 owned by root");
      assert.equal(await safe(bin, "darwin", withRoot(dir(0o40777, 0))), false, "world-writable root");
      assert.equal(await safe(bin, "darwin", withRoot(dir(0o40755, process.getuid() + 1))), false, "root not owned by root");
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });
});
