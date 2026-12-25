"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { spawn, execFile } = require("child_process");
const { promisify } = require("util");
const execute = promisify(execFile);
const { createUpdater, PLUGIN_ID, updateConfig } = require("../plugin-updater.cjs");
const helper = path.resolve(__dirname, "../runtime_lock.py");
const python = process.env.ZUSAGE_PLUGIN_PYTHON || (process.platform === "win32" ? "python" : "python3");
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };

function fixture(t) {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-lock-test-"));
  const children = [];
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    fs.rmSync(runtime, { recursive: true, force: true });
  });
  const start = (command, args) => {
    const child = spawn(command, args, { windowsHide: true, env, stdio: ["pipe", "pipe", "pipe"] });
    children.push(child); child.stdin.on("error", () => {});
    return child;
  };
  return { runtime, lock: path.join(runtime, "plugin-update-v2.lock"), start };
}
function line(child) {
  return new Promise((resolve, reject) => {
    const reader = readline.createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(new Error("child did not become ready")), 5000);
    const finish = (error, text) => {
      clearTimeout(timeout); reader.close(); child.removeListener("error", onError); child.removeListener("exit", onExit);
      error ? reject(error) : resolve(text);
    };
    const onError = (error) => finish(error);
    const onExit = () => finish(new Error("child exited before readiness"));
    child.once("error", onError); child.once("exit", onExit);
    reader.once("line", (text) => finish(null, text));
  });
}
function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("close", resolve));
}
async function readJsonSettled(p, budgetMs = 5000) {
  /* 跨进程写可见性：子进程的 writeFileSync = open(O_CREAT|O_TRUNC) → write → close，open 与 write
   * 之间存在空窗——existsSync 轮询可能在「文件已创建、数据未写」时命中（慢 runner 上子进程随时被
   * 抢占），readFileSync 读到 0 字节，JSON.parse('') 即 Unexpected end of JSON input（CI run
   * 47646377882 macos-x64 :93 实证）。等写入方真正写完（JSON 可解析）再读，断言本身不变。 */
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      if (Date.now() >= deadline) throw e;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}
async function hold(f) {
  const child = f.start(python, [helper, "--hold", f.lock]);
  const data = JSON.parse(await line(child));
  return { child, data };
}
async function markerCommand(runtime, action, data) {
  const args = [helper, action, runtime];
  if (action === "--ack-restart") args.push(JSON.stringify(data));
  const child = spawn(python, args, { windowsHide: true });
  const ready = line(child);
  child.stdin.on("error", () => {});
  child.stdin.end(action === "--record-restart" ? JSON.stringify(data) : undefined);
  const result = JSON.parse(await ready); await exited(child); return result;
}

test("orphaned official installer keeps recovery waiting until actual child exit", async (t) => {
  const f = fixture(t); const home = path.join(f.runtime, "home");
  const inventory = path.join(home, ".zcode", "cli", "plugins", "installed_plugins.json");
  const bundle = path.join(f.runtime, "glm", "zcode.cjs");
  const ready = path.join(f.runtime, "installer-ready.json"); const gate = path.join(f.runtime, "installer-release");
  fs.mkdirSync(path.dirname(inventory), { recursive: true }); fs.mkdirSync(path.dirname(bundle), { recursive: true });
  const record = { id: PLUGIN_ID, scope: "user", version: "1.0.0", installPath: path.join(f.runtime, "installed") };
  fs.writeFileSync(inventory, JSON.stringify({ plugins: [record] }));
  fs.writeFileSync(path.join(path.dirname(inventory), "known_marketplaces.json"), JSON.stringify({ marketplaces: [
    { id: "zusage-marketplace", source: { source: "directory", path: home } },
  ] }));
  fs.writeFileSync(path.join(f.runtime, "config.json"), JSON.stringify({ python_path: python }));
  fs.writeFileSync(bundle, `
    const fs=require('fs'); const inventory=${JSON.stringify(inventory)};
    const args=process.argv.slice(3);
    if(args[0]==='marketplace') process.stdout.write(JSON.stringify({diagnostics:[]}));
    else if(args[0]==='list') process.stdout.write(JSON.stringify({installed:[{id:${JSON.stringify(PLUGIN_ID)},version:'1.0.0'}],available:[{id:${JSON.stringify(PLUGIN_ID)},version:'1.1.0'}]}));
    else {
      const data=JSON.parse(fs.readFileSync(inventory)); data.plugins[0].version='1.1.0'; fs.writeFileSync(inventory,JSON.stringify(data));
      const readyTmp=${JSON.stringify(ready + ".tmp")}; fs.writeFileSync(readyTmp,JSON.stringify({pid:process.pid})); fs.renameSync(readyTmp,${JSON.stringify(ready)});
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(gate)})){clearInterval(timer); process.stdout.write(JSON.stringify({ok:true}));}},25);
    }
  `);
  const parent = f.start(process.execPath, ["-e", `
    const {createUpdater}=require(${JSON.stringify(path.resolve(__dirname, "../plugin-updater.cjs"))});
    createUpdater({runtime:${JSON.stringify(f.runtime)},home:${JSON.stringify(home)},resourcesPath:${JSON.stringify(f.runtime)},executable:process.execPath,sync:async()=>({})}).tick();
  `]);
  for (let attempt = 0; attempt < 200 && !fs.existsSync(ready); attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(ready), true);
  const pid = (await readJsonSettled(ready)).pid;
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch (e) {} });
  const persisted = await readJsonSettled(path.join(f.runtime, "plugin-update.json"));
  assert.equal(persisted.pendingPid, pid); assert.equal(persisted.pendingVersion, "1.0.0");
  parent.kill("SIGKILL"); await exited(parent);
  const alive = () => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };
  let calls = 0, syncs = 0;
  const updater = createUpdater({ runtime: f.runtime, home, resourcesPath: f.runtime, executable: process.execPath,
    cli: async () => { calls++; throw new Error("must not dispatch"); }, sync: async () => { syncs++; return {}; } });
  if (process.platform === "win32") {
    // Windows 上非 detached 子进程随父进程的 libuv Job 一起被杀（异步传播，先等它真正退出），
    // 恢复逻辑据此立即继续是正确行为；“等真孤儿退出”只有 POSIX 语义可验证。
    for (let attempt = 0; attempt < 200 && alive(); attempt++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(alive(), false);
    await updater.tick();
    assert.equal(updater.status().phase, "updated"); assert.equal(updater.status().pendingSync, false);
    assert.equal(calls, 0); assert.equal(syncs, 1);
    return;
  }
  assert.equal(alive(), true);
  await updater.tick();
  assert.equal(updater.status().phase, "updating"); assert.equal(updater.status().pendingSync, true);
  assert.equal(calls, 0); assert.equal(syncs, 0);
  fs.writeFileSync(gate, "release");
  for (let attempt = 0; attempt < 200; attempt++) {
    try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") break; }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await updater.tick(); assert.equal(updater.status().phase, "updated"); assert.equal(updater.status().pendingSync, false);
  assert.equal(calls, 0); assert.equal(syncs, 1);
});

test("OS lock is non-blocking, EOF releases, and permanent inode is reused", async (t) => {
  const f = fixture(t); const first = await hold(f);
  assert.deepEqual(first.data, { locked: true });
  const inode = fs.statSync(f.lock).ino;
  const blocked = await hold(f); assert.deepEqual(blocked.data, { locked: false }); await exited(blocked.child);
  first.child.stdin.end(); await exited(first.child);
  const next = await hold(f); assert.deepEqual(next.data, { locked: true });
  assert.equal(fs.statSync(f.lock).ino, inode);
  next.child.stdin.end(); await exited(next.child);
  assert.equal(fs.existsSync(f.lock), true);
});
test("killed holder releases OS lock without stale-owner unlink", async (t) => {
  const f = fixture(t); const first = await hold(f); assert.equal(first.data.locked, true);
  first.child.kill("SIGKILL"); await exited(first.child);
  const next = await hold(f); assert.equal(next.data.locked, true);
  next.child.stdin.end(); await exited(next.child);
});
test("parent death closes helper stdin and releases the lock", async (t) => {
  const f = fixture(t);
  const parent = f.start(process.execPath, ["-e", `
    const {spawn}=require('child_process');
    const child=spawn(${JSON.stringify(python)},[${JSON.stringify(helper)},'--hold',${JSON.stringify(f.lock)}],{stdio:['pipe','pipe','pipe']});
    child.stdout.pipe(process.stdout);
    setInterval(()=>{},1000);
  `]);
  assert.deepEqual(JSON.parse(await line(parent)), { locked: true });
  parent.kill("SIGKILL"); await exited(parent);
  let next;
  for (let attempt = 0; attempt < 20; attempt++) {
    next = await hold(f);
    if (next.data.locked) break;
    await exited(next.child); await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(next.data.locked, true); next.child.stdin.end(); await exited(next.child);
});
test("multiple real holder processes have exactly one winner and no unlink race", async (t) => {
  const f = fixture(t); const holders = await Promise.all(Array.from({ length: 12 }, () => hold(f)));
  const winners = holders.filter((h) => h.data.locked); assert.equal(winners.length, 1);
  for (const h of holders) if (!h.data.locked) await exited(h.child);
  winners[0].child.stdin.end(); await exited(winners[0].child);
  const next = await hold(f); assert.equal(next.data.locked, true);
  next.child.stdin.end(); await exited(next.child);
});
test("Python context manager times out then recovers after exceptions", async (t) => {
  const f = fixture(t); const first = await hold(f);
  const code = `import sys,time\nsys.path.insert(0,${JSON.stringify(path.dirname(helper))})\nfrom runtime_lock import file_lock\nstart=time.monotonic()\ntry:\n with file_lock(${JSON.stringify(f.lock)},timeout=0.1): pass\nexcept TimeoutError:\n print(time.monotonic()-start)\n`;
  const result = await execute(python, ["-c", code], { env });
  assert.ok(Number(result.stdout) >= 0.09); assert.ok(Number(result.stdout) < 2);
  first.child.stdin.end(); await exited(first.child);
  const recovery = `import sys\nsys.path.insert(0,${JSON.stringify(path.dirname(helper))})\nfrom runtime_lock import file_lock\ntry:\n with file_lock(${JSON.stringify(f.lock)},timeout=0): raise ValueError('test')\nexcept ValueError: pass\nwith file_lock(${JSON.stringify(f.lock)},timeout=0): print('recovered')\n`;
  assert.equal((await execute(python, ["-c", recovery], { env })).stdout.trim(), "recovered");
});
/* 全面热更新 3.0（S5-a）：配置桥的回执多了修订号 revision（写后配置规范化内容的 sha256 前 16 位，runtime_lock.config_revision）——
   调用方拿它做乐观并发（下一次写入带 expect）。下面四条按新契约断言：ok／changed 照旧，另核对修订号的形状与稳定性。 */
async function bridged(runtime, changes, python, defaults, merge) {
  const r = await updateConfig(runtime, changes, python, defaults, merge);
  assert.equal(r.ok, true);
  assert.match(r.revision, /^[0-9a-f]{16}$/, "回执带写后配置的修订号");
  return r;
}
test("updateConfig bridge forwards merge while preserving unknown config fields", async (t) => {
  const f = fixture(t); const config = path.join(f.runtime, "config.json");
  fs.writeFileSync(config, JSON.stringify({ unknown: { keep: true }, plugin_auto_update: false,
    mobile_relay: { enabled: false, keep: { nested: 1 } } }));
  const merge = { mobile_relay: { enabled: true } };
  const first = await bridged(f.runtime, {}, python, undefined, merge);
  assert.equal(first.changed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), { unknown: { keep: true }, plugin_auto_update: false,
    mobile_relay: { enabled: true, keep: { nested: 1 } } });
  assert.deepEqual(merge, { mobile_relay: { enabled: true } });
  const before = fs.readFileSync(config, "utf8");
  const again = await bridged(f.runtime, {}, python, undefined, merge);
  assert.equal(again.changed, false);
  assert.equal(fs.readFileSync(config, "utf8"), before);
  assert.equal(again.revision, first.revision, "没有写入：修订号不变");
  const third = await bridged(f.runtime, {}, python, undefined, { mobile_relay: { enabled: false } });
  assert.equal(third.changed, true);
  assert.notEqual(third.revision, first.revision, "内容变了：修订号跟着变");
  assert.deepEqual(JSON.parse(fs.readFileSync(config)).mobile_relay, { enabled: false, keep: { nested: 1 } });
});
test("updateConfig bridge persists boolean enabled over equal legacy numbers", async (t) => {
  const f = fixture(t); const config = path.join(f.runtime, "config.json");
  for (const [old, enabled] of [[0, false], [1, true]]) {
    fs.writeFileSync(config, JSON.stringify({ mobile_relay: { enabled: old, keep: 1 } }));
    const merge = { mobile_relay: { enabled } };
    assert.equal((await bridged(f.runtime, {}, python, undefined, merge)).changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(config)), { mobile_relay: { enabled, keep: 1 } });
    assert.equal((await bridged(f.runtime, {}, python, undefined, merge)).changed, false);
  }
});
test("updateConfig bridge keeps legacy defaults and whole-field changes semantics", async (t) => {
  const f = fixture(t); const config = path.join(f.runtime, "config.json");
  fs.writeFileSync(config, JSON.stringify({ plugin_auto_update: false, python_path: "custom",
    mobile_relay: { enabled: true, old: 1 } }));
  assert.equal((await bridged(f.runtime, { mobile_relay: { enabled: false } }, python,
    { plugin_auto_update: true, python_path: "fallback", unknown: 2 })).changed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), { plugin_auto_update: false, python_path: "custom",
    mobile_relay: { enabled: false }, unknown: 2 });
  assert.equal((await bridged(f.runtime, {}, python)).changed, false);
});
test("updateConfig bridge recovers non-object nested fields but preserves corrupt top-level config", async (t) => {
  const f = fixture(t); const config = path.join(f.runtime, "config.json");
  for (const value of [null, false, 0, "legacy", [], [1]]) {
    fs.writeFileSync(config, JSON.stringify({ mobile_relay: value, unknown: true }));
    assert.equal((await bridged(f.runtime, {}, python, undefined, { mobile_relay: { enabled: true } })).changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(config)), { mobile_relay: { enabled: true }, unknown: true });
  }
  for (const input of ["{broken", "[]", "null", "true"]) {
    fs.writeFileSync(config, input);
    await assert.rejects(updateConfig(f.runtime, {}, python, undefined, { mobile_relay: { enabled: true } }));
    assert.equal(fs.readFileSync(config, "utf8"), input);
  }
});
test("updateConfig bridge rejects invalid merge types and prototype keys without writing", async (t) => {
  const f = fixture(t); const config = path.join(f.runtime, "config.json");
  const before = '{"unknown": true, "mobile_relay": {"keep": 1}}';
  fs.writeFileSync(config, before);
  const invalid = [[], false, 1, "bad", ...[null, [], false, 1, "bad"].map((value) => ({ mobile_relay: value }))];
  for (const key of ["__proto__", "constructor", "prototype"]) {
    invalid.push(JSON.parse(`{"${key}":{"enabled":true}}`), JSON.parse(`{"mobile_relay":{"${key}":true}}`));
  }
  for (const merge of invalid) {
    await assert.rejects(updateConfig(f.runtime, {}, python, undefined, merge), /config merge/);
    assert.equal(fs.readFileSync(config, "utf8"), before);
  }
  assert.equal(Object.prototype.enabled, undefined);
});

test("updateConfig bridge keeps the decisive last line of a long helper traceback (the tail, not the head)", async (t) => {
  const f = fixture(t);
  // 助手把结论写在 stderr 末尾，前面是很长的栈——Windows 上安装路径更长、源码行里的中文经区域代码页后也更长，
  // 真实 runtime_lock.py 的 traceback 就超过 1000 字符。此前桥只留开头 1000 字符：结论行被挤出窗口，
  // 调用方认不出是哪一种拒绝（每日巡检 2026-12-25 WDA-478）。{exe, pre} 让解释器先跑这段替身：结论在末尾。
  const noise = "x".repeat(1500);
  const verdict = "ValueError: config merge must map safe string keys to JSON objects";
  const pre = ["-c", `import sys; sys.stderr.write(${JSON.stringify(noise)} + "\\n${verdict}\\n"); sys.exit(1)`];
  let failure = null;
  await assert.rejects(updateConfig(f.runtime, {}, { exe: python, pre }), (e) => {
    failure = e;
    return e.message.endsWith(verdict) && e.message.length <= 1000;
  }, "错误消息是 stderr 的尾部：结论行在场、总长不超过上限");
  // 截短的只有 message：挂在错误上的 stderr 仍是完整原文（调用方要看全栈时靠它）。审查第 1 轮变异实测：把
  // failure.stderr 也截成尾部时，本文件其余用例全绿——没有这条断言就没人拦。换行按 LF 比（Windows 文本模式是 CRLF）。
  assert.equal(String(failure.stderr).replace(/\r\n/g, "\n"), noise + "\n" + verdict + "\n",
    "只有 message 被截短：挂在错误上的 stderr 是完整原文");
  assert.equal(fs.existsSync(path.join(f.runtime, "config.json")), false, "助手失败：没有写盘");
});

test("marker merge and acknowledgement remove only loaded hashes", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  // 盘检语义要求待办 digest 有真实盘上字节支撑：伪 digest 会因文件缺失被按「已被超越」剔除
  fs.writeFileSync(path.join(f.runtime, "inject-main.cjs"), "next loader bytes");
  const nextDigest = crypto.createHash("sha256").update("next loader bytes").digest("hex");
  await markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": "old", "plugin-updater.cjs": "same" } });
  await markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": nextDigest } });
  let data = JSON.parse(fs.readFileSync(marker));
  assert.deepEqual(data.hashes, { "inject-main.cjs": nextDigest, "plugin-updater.cjs": "same" });
  assert.equal((await markerCommand(f.runtime, "--ack-restart", { "inject-main.cjs": "old", "plugin-updater.cjs": "same" })).cleared, false);
  data = JSON.parse(fs.readFileSync(marker)); assert.deepEqual(data.hashes, { "inject-main.cjs": nextDigest });
  assert.equal((await markerCommand(f.runtime, "--ack-restart", { "inject-main.cjs": nextDigest })).cleared, true);
  assert.equal(fs.existsSync(marker), false); assert.equal(fs.existsSync(path.join(f.runtime, "plugin-restart.lock")), true);
});
test("superseded digest on disk is dropped so a stale marker can still clear", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  // 记录后运行文件被第三方覆盖（preserved 开发部署）：digest 永加载不到，按已被超越剔除
  const target = path.join(f.runtime, "inject-main.cjs");
  fs.writeFileSync(target, "recorded bytes");
  const recorded = crypto.createHash("sha256").update("recorded bytes").digest("hex");
  await markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": recorded } });
  fs.writeFileSync(target, "newer deploy supersedes recorded bytes");
  const ack = await markerCommand(f.runtime, "--ack-restart", { _loadedAt: Date.now() + 1000 });
  assert.equal(ack.cleared, true);
  assert.equal(fs.existsSync(marker), false);
});
test("startup snapshot cannot acknowledge a newer marker even with matching hashes", async (t) => {
  const f = fixture(t); const loadedAt = Date.now() - 1000;
  await markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": "same" } });
  assert.equal((await markerCommand(f.runtime, "--ack-restart", { _loadedAt: loadedAt, "inject-main.cjs": "same" })).cleared, false);
  assert.equal((await markerCommand(f.runtime, "--ack-restart", { _loadedAt: Date.now() + 1000, "inject-main.cjs": "same" })).cleared, true);
});
test("legacy marker obeys startup time boundary and supports old acknowledgement", async (t) => {
  const f = fixture(t);
  await markerCommand(f.runtime, "--record-restart", {});
  assert.equal((await markerCommand(f.runtime, "--ack-restart", { _loadedAt: Date.now() - 1000 })).cleared, false);
  assert.equal((await markerCommand(f.runtime, "--ack-restart", {})).cleared, true);
});
test("hot-loaded modules clear a marker written after process start", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  const loadedAt = Date.now() - 5000;
  await markerCommand(f.runtime, "--record-restart", { hashes: { "quota-client.cjs": "qc1", "model-puller.cjs": "mp1" } });
  const loaded = { _loadedAt: loadedAt, "quota-client.cjs": "qc1", "model-puller.cjs": "mp1" };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", loaded)).cleared, false);   // 无热证据：启动快照早于 marker
  loaded._hotLoadedAt = { "quota-client.cjs": Date.now(), "model-puller.cjs": Date.now() };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", loaded)).cleared, true);
  assert.equal(fs.existsSync(marker), false);
});
test("partial or weak hot evidence keeps the marker byte-identical", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  const loadedAt = Date.now() - 5000;
  await markerCommand(f.runtime, "--record-restart", { hashes: { "quota-client.cjs": "qc1", "inject-main.cjs": "im1" } });
  const before = fs.readFileSync(marker, "utf8");
  // loader 条目不参与热销账：即便 digest 匹配也不能靠热时间戳清整单
  const withLoader = { _loadedAt: loadedAt, "quota-client.cjs": "qc1", "inject-main.cjs": "im1",
    _hotLoadedAt: { "quota-client.cjs": Date.now(), "inject-main.cjs": Date.now() } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", withLoader)).cleared, false);
  assert.equal(fs.readFileSync(marker, "utf8"), before);
  // digest 不匹配（热加载的不是 marker 记录的字节）：保留
  const foreign = { _loadedAt: loadedAt, "quota-client.cjs": "qc2", "inject-main.cjs": "im1",
    _hotLoadedAt: { "quota-client.cjs": Date.now() } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", foreign)).cleared, false);
  // 热时间戳早于 marker 创建（热更后又来了新同步）：保留
  const createdAt = JSON.parse(before).createdAt;
  const tooOld = { _loadedAt: loadedAt, "quota-client.cjs": "qc1", "inject-main.cjs": "im1",
    _hotLoadedAt: { "quota-client.cjs": (createdAt - 1) * 1000 } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", tooOld)).cleared, false);
  // 非数值/布尔时间戳：保留
  const weird = { _loadedAt: loadedAt, "quota-client.cjs": "qc1", "inject-main.cjs": "im1",
    _hotLoadedAt: { "quota-client.cjs": true, "inject-main.cjs": "1719999999999" } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", weird)).cleared, false);
  assert.equal(fs.readFileSync(marker, "utf8"), before);
});
test("stale hot stamps keep the marker even without loader entries", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  const loadedAt = Date.now() - 5000;
  await markerCommand(f.runtime, "--record-restart", { hashes: { "quota-client.cjs": "qc1", "model-puller.cjs": "mp1" } });
  const before = fs.readFileSync(marker, "utf8");
  const createdAt = JSON.parse(before).createdAt;
  // 全部条目都可热换（无 inject-main 条目短路）：一个过期戳即整单保留
  const loaded = { _loadedAt: loadedAt, "quota-client.cjs": "qc1", "model-puller.cjs": "mp1",
    _hotLoadedAt: { "quota-client.cjs": (createdAt - 1) * 1000, "model-puller.cjs": Date.now() } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", loaded)).cleared, false);
  assert.equal(fs.readFileSync(marker, "utf8"), before);
});
test("published pending-install still requires a post-publication process start", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  const now = Date.now();
  fs.writeFileSync(marker, JSON.stringify({
    createdAt: now / 1000 - 3, state: "pending-install",
    installation: { asar: "/x/app.asar", entryHash: "h" }, publishedAt: now - 1000,
    hashes: { "quota-client.cjs": "qc1" },
  }));
  const loaded = { _loadedAt: now - 5000, "quota-client.cjs": "qc1", _hotLoadedAt: { "quota-client.cjs": now } };
  assert.equal((await markerCommand(f.runtime, "--ack-restart", loaded)).cleared, false);   // 热证据不绕过安装意图门控
  loaded._loadedAt = now + 5000;
  assert.equal((await markerCommand(f.runtime, "--ack-restart", loaded)).cleared, true);   // 真重启后按 digest 正常销账
  assert.equal(fs.existsSync(marker), false);
});
test("concurrent record and stale ack never lose an unmatched notification", async (t) => {
  const f = fixture(t); const marker = path.join(f.runtime, ".plugin-restart-required");
  // record-first 交错下 ack 会读到合并后的新条目：新 digest 需盘上字节支撑才能保留
  fs.writeFileSync(path.join(f.runtime, "inject-main.cjs"), "next loader bytes");
  const nextDigest = crypto.createHash("sha256").update("next loader bytes").digest("hex");
  await markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": "old" } });
  await Promise.all([
    markerCommand(f.runtime, "--record-restart", { hashes: { "inject-main.cjs": nextDigest } }),
    markerCommand(f.runtime, "--ack-restart", { "inject-main.cjs": "old" }),
  ]);
  assert.equal(JSON.parse(fs.readFileSync(marker)).hashes["inject-main.cjs"], nextDigest);
});
