"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const os = require("node:os");
const { createFastfetchManager, MANIFEST } = require("../fastfetch-manager.cjs");

const ENABLED = process.env.ZUSAGE_FASTFETCH_REAL_ASSET === "1";

function minimalParse(stdout) {
  const arr = JSON.parse(stdout);
  if (!Array.isArray(arr)) return { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" };
  let cpu = null;
  const gpus = [];
  for (const m of arr) {
    if (!m || typeof m.type !== "string" || m.error) continue;
    const t = m.type.toLowerCase();
    if (t === "cpu" && m.result && typeof m.result.temperature === "number" && Number.isFinite(m.result.temperature)) {
      cpu = m.result.temperature;
    } else if (t === "gpu" && Array.isArray(m.result)) {
      for (const g of m.result) {
        if (g && typeof g.temperature === "number" && Number.isFinite(g.temperature)) {
          gpus.push({ name: g.name || "GPU", c: g.temperature });
        }
      }
    }
  }
  if (cpu !== null && gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "available" };
  if (cpu !== null || gpus.length > 0) return { ok: true, cpu, gpus, reason: null, sensorState: "partial" };
  return { ok: true, cpu: null, gpus: [], reason: "empty", sensorState: "unavailable" };
}

describe("Fastfetch native real-asset verification", () => {
  it("downloads official asset, installs, runs --version-raw, and probes 20x", async (t) => {
    if (!ENABLED) {
      t.skip("ZUSAGE_FASTFETCH_REAL_ASSET!=1: 跳过真实联网下载与原生二进制执行测试");
      return;
    }

    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "ff-native-"));
    try {
      await fsp.copyFile(path.join(__dirname, "..", "runtime_lock.py"), path.join(tmp, "runtime_lock.py"));
      const pyCmd = process.platform === "win32" ? "python" : "python3";

      const mgr = createFastfetchManager({
        runtimeDir: tmp,
        parse: minimalParse,
        python: async () => ({ cmd: pyCmd, args: [] }),
        confirm: async () => true,
      });

      const inst = await mgr.install("install");
      assert.equal(inst.ok, true);
      await mgr._waitForIdle();

      const st = mgr.status();
      assert.equal(st.component, "ready");
      assert.equal(st.version, MANIFEST.version);

      // 连续 20 次探测统计 p50/p95
      const times = [];
      let lastSample = null;
      for (let i = 0; i < 20; i++) {
        const p = await mgr.probe();
        assert.equal(p.ok, true);
        times.push(p.durationMs);
        lastSample = minimalParse(p.stdout);
      }
      times.sort((a, b) => a - b);
      const p50 = times[Math.floor(times.length * 0.5)];
      const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];

      const currentJson = JSON.parse(await fsp.readFile(path.join(tmp, "tools", "fastfetch", "current.json"), "utf8"));
      const installJson = JSON.parse(await fsp.readFile(path.join(tmp, "tools", "fastfetch", currentJson.dir, "install.json"), "utf8"));

      console.log("[native-summary]", JSON.stringify({
        version: st.version,
        sensor: lastSample.sensorState,
        cpu: lastSample.cpu,
        gpuCount: lastSample.gpus.length,
        p50Ms: p50,
        p95Ms: p95,
        currentJson,
        installJsonFiles: Object.keys(installJson.files),
      }));

      await mgr.dispose();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});
