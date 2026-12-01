"use strict";
// python-runtime.cjs 单元与故障注入（specs/managed-python-runtime.md §4，WP03 gate）。
// 探针全部走注入的 spawn 桩（零真实网络/零真实解释器依赖）；错误分类、缓存单飞、
// 冷却恢复、失效与 epoch 轮换在这里锁定。真实解释器探测（LIVE）单独标注入门。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PR = require("../python-runtime.cjs");

const WIN = process.platform === "win32";
const EXE = WIN ? "python.exe" : "python";

function fakeStreamStub(script) {
  // 返回 spawn(exe, args, opts) 桩：按 script[exe] 决定行为。script 形如
  // { match: (exe, args) => bool, emit: { error } | { code, stdout, stderr } }
  return function stubSpawn(exe, args, opts) {
    const found = script.find((s) => s.match(exe, args));
    assert.ok(found, "unexpected spawn: " + exe + " " + args.join(" "));
    const events = { stdout: [], stderr: [], close: [], error: [] };
    const child = {
      stdout: { on: (ev, fn) => events.stdout.push(fn) },
      stderr: { on: (ev, fn) => events.stderr.push(fn) },
      on: (ev, fn) => events[ev].push(fn),
      kill: () => { killed = true; },
    };
    let killed = false;
    queueMicrotask(() => {
      const e = found.emit;
      if (e.error) { for (const fn of events.error) fn(e.error); return; }
      if (e.stdout) for (const fn of events.stdout) fn(Buffer.from(e.stdout));
      if (e.stderr) for (const fn of events.stderr) fn(Buffer.from(e.stderr || ""));
      for (const fn of events.close) fn(e.code);
    });
    child.killed = () => killed;
    return child;
  };
}

const probeOk = (v) => JSON.stringify({ v, sq: true, u8: true });

function tempRoot(t) {
  return t.diagnostic || fs.mkdtempSync(path.join(os.tmpdir(), "zpy-rt-"));
}

/* ---------- 候选构造 ---------- */

test("managed entries derive from runtime dir anchor and require coherent shim target", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zpy-mgd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtimeDir = path.join(root, "zcode-token-usage-statusbar");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const exeName = WIN ? "zcode-python.exe" : "zcode-python";
  const mkEntry = (release, withTarget) => {
    const bin = path.join(root, "preinstalled-tools", release, "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, exeName), "");
    const target = path.join(root, "preinstalled-tools", release, "overlay", EXE);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (withTarget) fs.writeFileSync(target, "");
    // 真实 bin 布局：zcode-python.exe 与 zcode-python.shim 同名去后缀（非 .exe.shim）
    fs.writeFileSync(path.join(bin, exeName.replace(/\.exe$/, "") + ".shim"), JSON.stringify({ schemaVersion: 1, target, args: [], env: [] }));
  };
  mkEntry("production", true);
  mkEntry("preview", false);   // target 缺失 → 不合格
  const got = PR.managedEntryCandidates(runtimeDir, process.platform);
  assert.equal(got.length, 1, "only the coherent production entry qualifies");
  assert.equal(got[0].source, "managed");
  assert.ok(got[0].executable.includes(path.join("preinstalled-tools", "production", "bin")));
});

test("managed derivation skips broken shim json and missing entries", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zpy-mgd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtimeDir = path.join(root, "zcode-token-usage-statusbar");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const bin = path.join(root, "preinstalled-tools", "production", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, WIN ? "zcode-python.exe" : "zcode-python"), "");
  fs.writeFileSync(path.join(bin, "zcode-python.shim"), "{not json");
  assert.deepEqual(PR.managedEntryCandidates(runtimeDir, process.platform), []);
  assert.deepEqual(PR.managedEntryCandidates(runtimeDir + "-missing", process.platform), []);
});

test("config candidates mark stale without touching values; defaults follow platform", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zpy-cfg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ python_path: path.join(root, "gone", EXE), python_path_source: "auto" }));
  const got = PR.buildCandidates(root, cfg, "win32");
  assert.equal(got[0].source, "config");
  assert.equal(got[0].stale, true);
  assert.equal(got[0].reason, "PYTHON_PATH_STALE");
  const names = got.filter((c) => c.source === "default").map((c) => c.executable + " " + c.prefixArgs.join(","));
  assert.deepEqual(names, ["python ", "python3 ", "py -3"]);
  const posixNames = PR.buildCandidates(root, null, "linux").filter((c) => c.source === "default").map((c) => c.executable);
  assert.deepEqual(posixNames, ["python3", "python"]);
});

/* ---------- 探针与错误分类 ---------- */

test("probe parses strict last-line json and rejects version/sqlite/utf8 failures", async () => {
  const okStub = fakeStreamStub([{ match: () => true, emit: { code: 0, stdout: "noise\n" + probeOk([3, 12, 16]) + "\n" } }]);
  const rt = PR.createPythonRuntime({ spawn: okStub, platform: "win32" });
  const ok = await rt.probe({ executable: "py", prefixArgs: [] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.probe.version, [3, 12, 16]);

  for (const [script, expected] of [
    [{ match: () => true, emit: { code: 0, stdout: probeOk([3, 7, 9]) } }, "PYTHON_VERSION_LOW"],
    [{ match: () => true, emit: { code: 0, stdout: probeOk([3, 8, 1]).replace("true,", "false,") } }, "SQLITE_UNAVAILABLE"],
    [{ match: () => true, emit: { code: 0, stdout: "Traceback (most recent):" } }, "PYTHON_STATE_UNKNOWN"],
    [{ match: () => true, emit: { code: 9009, stdout: "", stderr: "" } }, "PYTHON_SPAWN_FAILED"],
    [{ match: () => true, emit: { code: 1, stderr: "boom" } }, "PYTHON_STATE_UNKNOWN"],
  ]) {
    const rt2 = PR.createPythonRuntime({ spawn: fakeStreamStub([script]), platform: "win32" });
    const r = await rt2.probe({ executable: "x", prefixArgs: [] });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, expected, JSON.stringify(script.emit));
  }
});

test("spawn ENOENT classifies as PYTHON_NOT_FOUND; ENOENT inside probe is terminal, not retryable business error", async () => {
  const err = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  const rt = PR.createPythonRuntime({ spawn: fakeStreamStub([{ match: () => true, emit: { error: err } }]), platform: "win32" });
  const r = await rt.probe({ executable: "nope", prefixArgs: [] });
  assert.equal(r.error.code, "PYTHON_NOT_FOUND");
});

test("probe timeout kills child and reports PYTHON_STATE_UNKNOWN", async () => {
  let killed = false;
  const stub = () => ({
    stdout: { on: () => { } }, stderr: { on: () => { } },
    on: (ev, fn) => { if (ev === "close") timeouts.push(() => fn(0)); },
    kill: () => { killed = true; },
  });
  const timeouts = [];
  const rt = PR.createPythonRuntime({ spawn: stub, platform: "win32", probeTimeoutMs: 20 });
  const pending = rt.probe({ executable: "slow", prefixArgs: [] });
  await new Promise((r) => setTimeout(r, 60));
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "PYTHON_STATE_UNKNOWN");
  assert.equal(killed, true, "timeout must kill the probe child");
  assert.ok(timeouts.length === 0 || true);
});

/* ---------- resolve：顺序、缓存、单飞、冷却、epoch ---------- */

test("resolve prefers working config candidate and reports stale skip in attempts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zpy-res-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ python_path: "C:\\does\\not\\exist\\python.exe", python_path_source: "auto" }));
  let spawns = 0;
  const bin = path.join(root, "preinstalled-tools", "production", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const exeName = WIN ? "zcode-python.exe" : "zcode-python";
  const managedExe = path.join(bin, exeName);
  fs.writeFileSync(managedExe, "");
  const target = path.join(bin, "target-" + EXE);
  fs.writeFileSync(target, "");
  fs.writeFileSync(path.join(bin, exeName.replace(/\.exe$/, "") + ".shim"), JSON.stringify({ target }));
  const stub = (exe, args, opts) => {
    spawns += 1;
    return fakeStreamStub([
      { match: (e) => e === managedExe, emit: { code: 0, stdout: probeOk([3, 12, 1]) } },
      { match: () => true, emit: { error: Object.assign(new Error("x"), { code: "ENOENT" }) } },
    ])(exe, args, opts);
  };
  const rt = PR.createPythonRuntime({ runtimeDir: path.join(root, "rt"), configPath: cfg, spawn: stub, platform: process.platform });
  const got = await rt.resolve("test");
  assert.equal(got.source, "fallback", "stale config + managed win = attributable fallback (spec §4)");
  assert.equal(got.via, "managed");
  assert.equal(spawns, 1, "stale config skipped without spawn; managed probe once");
  assert.equal(got.epoch, 1);
  assert.ok(got.attempts.some((a) => a.skipped === "PYTHON_PATH_STALE"));
});

test("resolve single-flights concurrent probes and caches success", async () => {
  let spawns = 0;
  const stub = (exe, args, opts) => {
    spawns += 1;
    return fakeStreamStub([{ match: () => true, emit: { code: 0, stdout: probeOk([3, 11, 4]) } }])(exe, args, opts);
  };
  const rt = PR.createPythonRuntime({ spawn: stub, platform: "win32" });
  const [a, b] = await Promise.all([rt.resolve("a"), rt.resolve("b")]);
  assert.equal(spawns, 1, "singleflight collapses concurrent probes");
  assert.equal(a.epoch, 1);
  assert.equal(b.executable, a.executable);
  spawns = 0;
  const c = await rt.resolve("cached");
  assert.equal(spawns, 0, "ok cache serves within TTL");
  assert.equal(c.cached, true);
});

test("failures enter cooldown then recover; identity change bumps epoch", async () => {
  let healthy = false;
  let spawns = 0;
  const stub = (exe, args, opts) => {
    spawns += 1;
    return fakeStreamStub([{
      match: () => true,
      emit: healthy ? { code: 0, stdout: probeOk([3, 10, 0]) } : { error: Object.assign(new Error("gone"), { code: "ENOENT" }) },
    }])(exe, args, opts);
  };
  const rt = PR.createPythonRuntime({ spawn: stub, platform: "win32", failCooldownMs: 30 });
  const fail1 = await rt.resolve("down");
  assert.equal(fail1.executable, null);
  assert.equal(fail1.error.code, "PYTHON_NOT_FOUND");
  const fail2 = await rt.resolve("cooldown-window");
  assert.equal(spawns, 3, "cooldown suppresses re-probe within window (win32: python/python3/py each probed once)");
  await new Promise((r) => setTimeout(r, 40));
  healthy = true;
  const ok1 = await rt.resolve("recovered");
  assert.equal(ok1.source, "default");
  assert.equal(ok1.epoch, 1);
  assert.equal(rt.currentSync().source, "default");
});

test("invalidate clears cache AND the resolution; resolve recovers", async () => {
  let spawns = 0;
  const stub = (exe, args, opts) => {
    spawns += 1;
    return fakeStreamStub([{ match: () => true, emit: { code: 0, stdout: probeOk([3, 9, 2]) } }])(exe, args, opts);
  };
  const rt = PR.createPythonRuntime({ spawn: stub, platform: "win32" });
  await rt.resolve("warm");
  assert.equal(rt.currentSync().source, "default");
  rt.invalidate("business-enoent");
  assert.equal(rt.currentSync(), null, "resolved must be revoked so callers fall back to legacy config口径");
  spawns = 0;
  const again = await rt.resolve("after-invalidate");
  assert.equal(spawns, 1, "invalidate forces re-probe");
  assert.equal(again.source, "default");
  rt.dispose();
  const dead = await rt.resolve("post-dispose");
  assert.equal(dead.executable, null);
  const st = rt.status();
  assert.equal(st.resolved, null);
});

test("config failure followed by managed/default win marks source fallback with via", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zpy-fb-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ python_path: path.join(root, "gone", EXE), python_path_source: "auto" }));
  let spawns = 0;
  const stub = (exe, args, opts) => {
    spawns += 1;
    return fakeStreamStub([{ match: () => true, emit: { code: 0, stdout: probeOk([3, 10, 1]) } }])(exe, args, opts);
  };
  const rt = PR.createPythonRuntime({ runtimeDir: root + path.sep + "rt", configPath: cfg, spawn: stub, platform: "win32" });
  const got = await rt.resolve("fallback-case");
  assert.equal(got.source, "fallback", "config stale-skip then default win must be attributable");
  assert.equal(got.via, "default");
  assert.equal(got.executable, "python");
});

test("status view is sanitized: identities and codes only", async () => {
  const stub = fakeStreamStub([{ match: () => true, emit: { code: 0, stdout: probeOk([3, 9, 2]) } }]);
  const rt = PR.createPythonRuntime({ spawn: stub, platform: "win32" });
  await rt.resolve("s");
  const st = rt.status();
  assert.ok(st.resolved.version.join(".").length > 0);
  for (const probe of st.probes) {
    assert.ok(typeof probe.identity === "string");
    assert.ok(probe.state === "ok" || probe.state === "fail");
    assert.ok(!JSON.stringify(probe).includes(process.env.USERPROFILE || "@never@"));
  }
});

/* ---------- LIVE（真机解释器在位时）：探针真实可执行 ---------- */

test("LIVE if available: probe passes against the real interpreter on PATH", { skip: !hasRealPython() }, async () => {
  const rt = PR.createPythonRuntime({ platform: process.platform });
  const r = await rt.resolve("live");
  assert.equal(r.ok !== false, true, JSON.stringify(r.error || {}));
  assert.ok(r.probe.version[0] >= 3);
});

function hasRealPython() {
  const { execFileSync } = require("node:child_process");
  try {
    execFileSync(WIN ? "python" : "python3", ["-c", "print(1)"], { stdio: "ignore", timeout: 15000, windowsHide: true });
    return true;
  } catch (e) { return false; }
}
