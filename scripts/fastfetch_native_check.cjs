#!/usr/bin/env node
"use strict";

/**
 * CI 原生矩阵验证驱动：
 * node scripts/fastfetch_native_check.cjs --runtime-root <dir> [--allow-unverified-targets]
 * stdout 输出单行 JSON 摘要：{ok, platform, arch, target, version, durationMs, sensor, error}
 */

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { createFastfetchManager } = require("../fastfetch-manager.cjs");

function parseArgs(argv) {
  let runtimeRoot = null;
  let allowUnverifiedTargets = false;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--runtime-root" && i + 1 < argv.length) {
      runtimeRoot = argv[++i];
    } else if (argv[i] === "--allow-unverified-targets") {
      allowUnverifiedTargets = true;
    }
  }
  return { runtimeRoot, allowUnverifiedTargets };
}

function minimalParse(stdout) {
  let arr;
  try {
    arr = JSON.parse(stdout);
  } catch {
    return { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" };
  }
  if (!Array.isArray(arr)) {
    return { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" };
  }
  let cpu = null;
  const gpus = [];
  for (const item of arr) {
    if (!item || typeof item.type !== "string" || item.error) continue;
    const t = item.type.toLowerCase();
    if (t === "cpu" && item.result && typeof item.result === "object") {
      const v = item.result.temperature;
      if (typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150) cpu = v;
    } else if (t === "gpu" && Array.isArray(item.result)) {
      for (const g of item.result) {
        if (g && typeof g.temperature === "number" && Number.isFinite(g.temperature) && g.temperature > -50 && g.temperature < 150) {
          gpus.push({ name: typeof g.name === "string" ? g.name : "GPU", c: g.temperature });
        }
      }
    }
  }
  if (cpu !== null && gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "available" };
  if (cpu !== null || gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "partial" };
  return { ok: true, cpu: null, gpus: [], reason: "empty", sensorState: "unavailable" };
}

async function resolvePythonCmd() {
  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  return { cmd: candidates[0], args: [] };
}

async function main() {
  const { runtimeRoot, allowUnverifiedTargets } = parseArgs(process.argv);
  const started = Date.now();
  const baseOut = {
    ok: false,
    platform: process.platform,
    arch: process.arch,
    target: null,
    version: null,
    durationMs: 0,
    sensor: "unknown",
    error: null,
  };

  if (!runtimeRoot) {
    baseOut.error = "missing --runtime-root";
    process.stdout.write(JSON.stringify(baseOut) + "\n");
    process.exit(1);
  }

  const absRoot = path.resolve(runtimeRoot);
  await fsp.mkdir(absRoot, { recursive: true });

  // 确保 runtime_lock.py 位于临时运行目录
  const repoLockPy = path.join(__dirname, "..", "runtime_lock.py");
  const dstLockPy = path.join(absRoot, "runtime_lock.py");
  if (!fs.existsSync(dstLockPy)) {
    await fsp.copyFile(repoLockPy, dstLockPy);
  }

  const mgr = createFastfetchManager({
    runtimeDir: absRoot,
    allowUnverifiedTargets,
    parse: minimalParse,
    python: resolvePythonCmd,
    confirm: async () => true,
  });

  try {
    const s0 = mgr.status();
    baseOut.target = s0.platform.target;
    if (!s0.platform.supported) {
      baseOut.error = s0.platform.reason || "unsupported-platform";
      baseOut.durationMs = Date.now() - started;
      process.stdout.write(JSON.stringify(baseOut) + "\n");
      process.exit(1);
    }

    const inst = await mgr.install("install");
    if (!inst.ok) {
      baseOut.error = inst.errorCode;
      baseOut.durationMs = Date.now() - started;
      process.stdout.write(JSON.stringify(baseOut) + "\n");
      process.exit(1);
    }
    await mgr._waitForIdle();

    const s1 = mgr.status();
    if (s1.component !== "ready") {
      baseOut.error = s1.error || (s1.lastOperation && s1.lastOperation.errorCode) || "install-failed";
      baseOut.durationMs = Date.now() - started;
      process.stdout.write(JSON.stringify(baseOut) + "\n");
      process.exit(1);
    }

    const testRes = await mgr.test();
    baseOut.durationMs = Date.now() - started;
    baseOut.version = s1.version;
    baseOut.sensor = testRes.ok ? testRes.status.sensor : s1.sensor;
    if (!testRes.ok) {
      baseOut.error = testRes.errorCode;
      process.stdout.write(JSON.stringify(baseOut) + "\n");
      process.exit(1);
    }

    baseOut.ok = true;
    process.stdout.write(JSON.stringify(baseOut) + "\n");
  } finally {
    await mgr.dispose();
  }
}

main().catch((err) => {
  process.stdout.write(JSON.stringify({
    ok: false,
    platform: process.platform,
    arch: process.arch,
    target: null,
    version: null,
    durationMs: 0,
    sensor: "unknown",
    error: err && err.message ? err.message : "unexpected-error",
  }) + "\n");
  process.exit(1);
});
