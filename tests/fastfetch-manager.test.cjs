"use strict";

const { describe, it } = require("node:test");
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

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return sha256Buf(fs.readFileSync(filePath));
}

async function mkTmpDir(prefix = "ff-test-") {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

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
    assert.equal(MANIFEST.assets["win32-arm64"].enabled, false);
    assert.equal(ERROR_CODES.MANIFEST_UNAPPROVED, "manifest-unapproved");
    assert.equal(ERROR_CODES.TOO_LATE, "too-late");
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

    const winArmDisabled = _internals.resolveTarget({ platform: "win32", arch: "arm64", osRelease: "10.0.26100" });
    assert.equal(winArmDisabled.supported, false);
    assert.equal(winArmDisabled.reason, "target-disabled");

    const winArmAllowed = _internals.resolveTarget({
      platform: "win32", arch: "arm64", osRelease: "10.0.26100", allowUnverifiedTargets: true,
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

      // Idle timeout
      r = await _internals.downloadPinned({
        url: BASE_URL,
        destPath: path.join(tmp, "idle.zip"),
        expectedSize: GOOD_BODY.length,
        expectedSha256: GOOD_SHA,
        idleTimeoutMs: 50,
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
    const tmp = await mkTmpDir("ff-ext-");
    const extBin = path.join(tmp, "ext-fastfetch");
    await fsp.writeFile(extBin, "fake-binary");
    let spawnCount = 0;
    let fakeVer = "2.71.0";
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
      await new Promise((r) => setTimeout(r, 20));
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
        platform: "darwin",
        arch: "arm64",
        osRelease: "24.3.0",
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
      // 等待进入 testing 并卡在 --version-raw
      for (let i = 0; i < 50 && !releaseTesting; i++) await new Promise((r) => setTimeout(r, 10));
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
    if (process.platform === "win32") return;
    const tmp = await mkTmpDir("ff-sb2-");
    const victimDir = await mkTmpDir("ff-sb2-victim-");
    const preciousDir = path.join(victimDir, "precious-folder");
    const preciousFile = path.join(preciousDir, "secret.txt");
    try {
      await fsp.mkdir(preciousDir, { recursive: true });
      await fsp.writeFile(preciousFile, "keep-me");
      const ffRoot = path.join(tmp, "tools", "fastfetch");
      await fsp.mkdir(ffRoot, { recursive: true });
      await fsp.symlink(victimDir, path.join(ffRoot, "versions"));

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
        await fsp.symlink(path.join(outside, "tools"), path.join(tmp2, "tools"));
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
      assert.ok(Date.now() - t0 < 2500, "output overflow must fail fast instead of waiting for the 5s acquire timeout");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("external candidates: owner must be the current uid or root; /tmp is never a candidate", async () => {
    if (process.platform === "win32" || typeof process.getuid !== "function") return;
    const uid = process.getuid();
    const file = (over) => Object.assign({ isFile: () => true, isSymbolicLink: () => false, isDirectory: () => false, mode: 0o100755, uid }, over);
    const dir = (over) => Object.assign({ isFile: () => false, isSymbolicLink: () => false, isDirectory: () => true, mode: 0o40755, uid }, over);
    const detect = async (binPath, fSt, dSt) => {
      const fsPromises = {
        stat: async () => fSt,
        realpath: async (p) => p,
        lstat: async (p) => (p === binPath ? fSt : dSt),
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
  });

  it("external candidates: a world-writable file in a safe dir and a safe file in a world-writable dir are both rejected; perms are re-checked at authorization", async () => {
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
    if (process.platform === "win32") return;
    const home = await fsp.mkdtemp(path.join(os.homedir(), ".ff-r3-extcfg-"));
    const bin = path.join(home, "fastfetch");
    await fsp.writeFile(bin, "#!/bin/sh\necho 2.72.0\n");
    await fsp.chmod(bin, 0o755);
    let spawns = 0;
    const mgr = createFastfetchManager(mgrOpts(home, {
      confirm: async () => true,
      _deps: {
        isolatedSlot: true,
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

      // external binary overwritten in place with the same size and the mtime restored at nanosecond precision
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
});
