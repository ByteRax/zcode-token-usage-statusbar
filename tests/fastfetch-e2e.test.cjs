"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const https = require("node:https");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");

/* Fastfetch 端到端集成（主控补）：
 *  真实 fastfetch-manager.cjs（官方资产夹具 importZip、真实 runtime_lock.py 跨进程锁、真实二进制执行）
 *  → 真实 sysmon-client.cjs（inject-main.cjs 的 sysmonBlock / fastfetchBlock / fastfetchInitBlock 切片 + domain-sysmon.cjs
 *  正文装配，与生产同一套 facade 与 invalidateGroup 接线）→ 真实 V2 帧 → 真实 IPC 回执形状。
 *  只有原生确认框/选文件对话框与 Python 解析用桩（无 Electron）；下载链由 fastfetch-manager-native 与 CI 原生矩阵覆盖。
 *  Linux 温度恒走 hwmon，不经 Fastfetch：整文件跳过。 */

const REPO = path.resolve(__dirname, "..");
const FIXTURES = {
  "win32-x64": "fastfetch-windows-amd64.zip",
  "win32-arm64": "fastfetch-windows-aarch64.zip",
  "darwin-x64": "fastfetch-macos-universal.zip",
  "darwin-arm64": "fastfetch-macos-universal.zip",
};
const sysmonMod = require("../sysmon-client.cjs");
const ffMod = require("../fastfetch-manager.cjs");
const { MANIFEST, _internals: FF } = ffMod;

const fixtureName = FIXTURES[process.platform + "-" + process.arch];
const fixtureZip = fixtureName ? path.join(REPO, "tests", "fixtures", "fastfetch", fixtureName) : null;
const target = FF.resolveTarget({
  platform: process.platform,
  arch: process.arch,
  osRelease: os.release(),
  manifest: MANIFEST,
  allowUnverifiedTargets: false,
});
const RUN = !!fixtureZip && target.supported && fs.existsSync(fixtureZip);
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

/* 预热解释器（文件级钩子，两个 describe 共用；按用例名单独跑 A05 也会执行）：Windows runner 上 python.exe 的首次冷启动
 * （Defender 扫描）偶发超过取锁超时——那量的是机器，不是被测代码；冷启动本身的时序由管理器单测的取锁超时用例锁住。
 * 兜底定时器 unref()，不拖住事件循环。 */
test.before(async () => {
  await new Promise((resolve) => {
    let child;
    try { child = spawn(PY, ["-c", "import sys"], { stdio: "ignore", windowsHide: true }); } catch { resolve(); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { } resolve(); }, 30000);
    if (typeof timer.unref === "function") timer.unref();
    child.once("error", () => { clearTimeout(timer); resolve(); });
    child.once("close", () => { clearTimeout(timer); resolve(); });
  });
});

const SYSMON_SLICE = getInjectSlice("sysmonBlock") + "\n" + getInjectSlice("sysmonDomain");   // 内核段在前、sysmon 域正文在后（域实现覆盖内核的同名路由）
const FF_INIT = getInjectSlice("fastfetchInitBlock");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 网络硬闸：本文件全程不得发起任何 https 请求（下载链由 fastfetch-manager-native 与 CI 原生矩阵覆盖）。
 * 管理器按调用时属性查找取 https.get/request，故在此替换即对真实模块生效。 */
let netAttempts = 0;
const realHttpsGet = https.get, realHttpsRequest = https.request;
https.get = function blocked() { netAttempts += 1; throw new Error("network blocked in fastfetch e2e"); };
https.request = function blocked() { netAttempts += 1; throw new Error("network blocked in fastfetch e2e"); };
async function waitFor(read, pred, what, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const v = read();
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout waiting for: " + what + " (last=" + JSON.stringify(v).slice(0, 300) + ")");
    await sleep(25);
  }
}
function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}
function listDir(p) {
  try { return fs.readdirSync(p).sort(); } catch { return null; }
}
/* 逐字节改动但保持长度：大小门通过、SHA256 门拒绝 */
function tamperCopy(src, dest) {
  const buf = Buffer.from(fs.readFileSync(src));
  buf[buf.length - 1] ^= 0x5a;
  fs.writeFileSync(dest, buf, { mode: 0o600 });
}
function parsePush(js, fnName) {
  const head = "window." + fnName + " && window." + fnName + "(";
  const i = js.indexOf(head);
  if (i < 0) return null;
  const body = js.slice(i + head.length).replace(/\)\s*$/, "");
  return JSON.parse(body);
}
/* 第二进程持锁：与生产同款 runtime_lock.py --hold 协议 */
async function holdLockFromOtherProcess(lockPath) {
  const child = spawn(PY, [path.join(REPO, "runtime_lock.py"), "--hold", lockPath], { stdio: ["pipe", "pipe", "pipe"] });
  const firstLine = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("lock helper did not answer")), 10000);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
      const nl = out.indexOf("\n");
      if (nl >= 0) { clearTimeout(timer); resolve(out.slice(0, nl).trim()); }
    });
    child.once("error", (e) => { clearTimeout(timer); reject(e); });
    child.once("close", (code) => { clearTimeout(timer); reject(new Error("lock helper exited early: " + code + " " + out)); });
  });
  return {
    firstLine,
    release: () => new Promise((resolve) => {
      child.once("close", () => resolve());
      child.stdin.end();
    }),
  };
}
const validTemp = (v) => typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150;
const SAMPLE_TOP_KEYS = ["state", "sampledAt", "sampleIntervalMs", "unit", "quality", "value", "values", "reason", "coverage", "source", "detail", "retryMs"];

function makeHarness(runtimeDir, pickSource) {
  const pushes = [], deliveries = [], dialogs = [], logs = [];
  const owner = { isDestroyed: () => false };
  const wc = {
    id: 7, getType: () => "window", isDestroyed: () => false, __local: true,
    executeJavaScript: async (js) => { pushes.push(js); return undefined; },
  };
  const sb = {
    sysmonSubs: new Map(), sysmonConfigs: new Map(), sysmonPaths: new Map(), sysmonRcProto: new Map(),
    sysmonAdmittedPaths: [], sysmonClient: null, sysmonSubMeta: null, ahPendingSwitch: null, loadedHashes: {},
    webContents: { getAllWebContents: () => [wc] },
    BrowserWindow: { fromWebContents: () => owner },
    dialog: {
      showMessageBox: async (o, cfg) => { dialogs.push({ kind: "confirm", cfg }); return { response: 1 }; },   // 1 = 确认键（0 恒为取消/默认）
      showOpenDialog: async (o, cfg) => { dialogs.push({ kind: "open", cfg }); return { canceled: false, filePaths: [pickSource()] }; },
    },
    process,
    isMainWindowState: (w) => !!w && typeof w.getType === "function" && w.getType() === "window",
    isLocalHostPage: (w) => !!w && w.__local === true,
    /* 只保留真实 deliverPluginRequest 的 JSON 可序列化约束（排队/轮询不在本切片） */
    deliverPluginRequest: (w, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); },
    path, LOG: (...a) => { logs.push(a.join(" ")); },
    /* sysmon 域经绑定拿到的名字：统计链库文件解析、Fastfetch 门面与隐藏档取值函数、采样器模块现取、热模块摘要表 */
    hostDbFile: () => path.join(runtimeDir, "db.sqlite"),
    hiddenNow: () => false,
    sysmonClientModule: () => sysmonMod,
    forgetModuleHash: (name) => { delete sb.loadedHashes[name]; },
    JSON, Date, Map, Set, Array, Object, Promise, Error, RegExp, Number, String, Boolean, Buffer, Math,
    setTimeout, clearTimeout, setInterval, clearInterval,
    HERE: runtimeDir,
    pyRuntime: { resolve: async () => ({ executable: PY, prefixArgs: [] }) },
    require: (id) => {
      if (id === "./sysmon-client.cjs") return sysmonMod;
      if (id === "./fastfetch-manager.cjs") return ffMod;
      throw new Error("unexpected require: " + id);
    },
  };
  /* 内核的同步视图 sysmonSync 经监督核转发：没有监督核，用最小替身把调用直接交给采样器实例（域不在用 = 采样器缺席） */
  sb.mainRuntime = { ready: (group) => group === "sysmon" && !!sb.sysmonClient, callSync: (group, method, args) => sb.sysmonClient[method](...args) };
  const ctx = vm.createContext(sb);
  /* 组件管理器是 fastfetchInitBlock 切片里的词法绑定（let fastfetchManager），宿主侧读 sb.fastfetchManager 是 undefined：
   * 域的取值函数须经上下文求值（生产里它是内核脚本作用域里的同名变量，闭包直接读得到） */
  sb.fastfetchManagerNow = () => vm.runInContext("fastfetchManager", ctx);
  /* sysmonBlock 已含 Fastfetch IPC/推送/原生对话适配段（fastfetchBlock 是它的子区间，不重复装） */
  vm.runInContext(SYSMON_SLICE, ctx, { filename: "sysmonBlock.js" });
  vm.runInContext(FF_INIT, ctx, { filename: "fastfetchInitBlock.js" });
  return { sb, wc, pushes, deliveries, dialogs, logs };
}

test.describe("Fastfetch end-to-end: real manager + real sysmon + inject-main slices + real binary", { skip: RUN ? false : "需要本平台官方资产夹具且目标已启用（Linux 走 hwmon；ARM64 目标已启用）" }, () => {
  let tmp, runtimeDir, h, mgr, asset, binName, pick;
  const lastTempFrames = () => h.pushes.map((js) => parsePush(js, "__zusageSysmon")).filter(Boolean).map((f) => f.v2 && f.v2.s && f.v2.s["temperature:system"]);
  const lastTemp = () => { const a = lastTempFrames(); return a[a.length - 1]; };
  const lastCaps = () => { const a = h.pushes.map((js) => parsePush(js, "__zusageSysmon")).filter(Boolean); return a[a.length - 1].v2.caps; };
  const ffPushes = () => h.pushes.map((js) => parsePush(js, "__zusageFastfetch")).filter(Boolean);
  let probeCalls = 0;
  let realProbe;   // 真实 probe 在 mgr 上包裹计数（观测缝，不改行为）
  const ipc = async (action, extra) => {
    const requestId = "r-" + action + "-" + (h.deliveries.length + 1);
    const before = h.deliveries.length;
    const req = Object.assign({ action, requestId }, extra || {});
    if (action.indexOf("sysmon-") === 0) h.sb.handleSysmonRequest(req, h.wc);   // 订阅走 sysmon-sub 专属入口（同步）
    else await h.sb.handleResmonRequest(req, h.wc);
    const d = h.deliveries.slice(before).find((x) => x.requestId === requestId);
    assert.ok(d, "IPC 回执缺失: " + action);
    return d.result;
  };

  test.before(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "ff-e2e-"));
    // 解释器预热在文件级 test.before（两个 describe 共用）
    runtimeDir = path.join(tmp, "runtime");
    await fsp.mkdir(runtimeDir, { recursive: true });
    await fsp.copyFile(path.join(REPO, "runtime_lock.py"), path.join(runtimeDir, "runtime_lock.py"));
    pick = { file: fixtureZip };
    h = makeHarness(runtimeDir, () => pick.file);
    mgr = h.sb.initFastfetchManager();
    assert.ok(mgr && typeof mgr.getRuntime === "function", "initFastfetchManager 应装配真实管理器");
    realProbe = mgr.probe;
    mgr.probe = function (o) { probeCalls += 1; return realProbe.call(this, o); };
    const st = mgr.status();
    asset = MANIFEST.assets[st.asset.id];
    binName = asset.binaryName;
  });

  test.after(async () => {
    try { if (mgr) await mgr.dispose(); } catch { }
    try { if (h && h.sb.sysmonClient) h.sb.sysmonClient.dispose(); } catch { }
    https.get = realHttpsGet; https.request = realHttpsRequest;
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => { });
    assert.equal(netAttempts, 0, "e2e 不得触达网络");
  });

  test("boot: status IPC returns pinned manifest for this platform and nothing is installed", async () => {
    const r = await ipc("resmon-fastfetch-status");
    assert.equal(r.ok, true);
    assert.equal(r.status.apiVersion, 1);
    assert.ok(["absent", "external-found"].includes(r.status.component), "未安装时组件态: " + r.status.component);
    assert.equal(r.status.pinnedVersion, "2.72.0");
    assert.equal(r.status.platform.supported, true);
    assert.deepEqual({ id: r.status.asset.id, name: r.status.asset.name, bytes: r.status.asset.bytes },
      { id: asset.id, name: asset.name, bytes: asset.size });
    assert.equal(r.status.operation, null);
    assert.equal(fs.existsSync(path.join(runtimeDir, "tools", "fastfetch", "current.json")), false);
  });

  test("subscribe via sysmon-sub: temperature is unavailable/fastfetch-not-installed with zero probes", async () => {
    const r = await ipc("sysmon-sub", { want: true, cfg: { rc: { proto: 2, metrics: ["temperature"], scopes: ["system"], intervals: { temp: 10000 }, details: true } } });
    assert.equal(r.ok, true, JSON.stringify(r) + " logs=" + JSON.stringify(h.logs.slice(-5)));
    assert.equal(h.sb.sysmonRcProto.get(h.wc.id), 2);
    const s = await waitFor(lastTemp, (v) => v && v.state === "unavailable" && v.reason === "fastfetch-not-installed", "未安装样本");
    assert.equal(s.source, "none");
    assert.equal(s.unit, "celsius");
    assert.equal(s.retryMs, undefined, "retryMs 是采样器内部退避量，不上 wire");
    assert.equal(h.sb.sysmonClient.samples()["temperature:system"].retryMs, 600000);
    assert.equal(probeCalls, 0, "无运行时不得起 probe（纯内存判定）");
    assert.equal(lastCaps()["temperature:system"], "unavailable");
  });

  test("tampered import (same size, one byte flipped) fails checksum-mismatch and leaves nothing installed", async () => {
    const bad = path.join(tmp, "tampered.zip");
    tamperCopy(fixtureZip, bad);
    pick = { file: bad };
    const r = await ipc("resmon-fastfetch-import");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.operationId, /^[0-9a-f]{32}$/);
    await mgr._waitForIdle();
    const st = mgr.status();
    assert.equal(st.component, "failed");
    assert.equal(st.error, "checksum-mismatch");
    assert.equal(st.lastOperation.errorCode, "checksum-mismatch");
    assert.equal(fs.existsSync(path.join(runtimeDir, "tools", "fastfetch", "current.json")), false);
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    assert.deepEqual(listDir(path.join(ffRoot, "versions")) || [], []);
    assert.deepEqual(listDir(path.join(ffRoot, "staging")) || [], [], "失败后 staging 清空");
    assert.equal(probeCalls, 0);
    assert.ok(ffPushes().some((p) => p.operation && p.operation.phase === "verifying"), "导入应经过 verifying 相位");
  });

  test("official import installs, commits, invalidates temp and yields a real V2 temperature sample", async () => {
    pick = { file: fixtureZip };
    const pushesBefore = ffPushes().length;
    const r = await ipc("resmon-fastfetch-import");
    assert.equal(r.ok, true, JSON.stringify(r));
    await mgr._waitForIdle();
    const st = mgr.status();
    assert.equal(st.component, "ready");
    assert.equal(st.source, "managed");
    assert.equal(st.version, "2.72.0");
    assert.equal(st.error, null);
    assert.ok(["available", "partial", "unavailable"].includes(st.sensor), "sensor: " + st.sensor);
    assert.equal(st.operation, null);
    assert.equal(st.lastOperation.phase, "done");

    // 相位序列与终态推送
    const phases = ffPushes().slice(pushesBefore).map((p) => p.operation && p.operation.phase).filter(Boolean);
    for (const ph of ["verifying", "extracting", "testing", "committing"]) assert.ok(phases.includes(ph), "缺相位 " + ph + ": " + phases.join(">"));
    assert.equal(ffPushes().at(-1).operation, null);

    // 磁盘布局：只装清单内运行文件 + 两份受控配置 + install.json
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    const pointer = JSON.parse(fs.readFileSync(path.join(ffRoot, "current.json"), "utf8"));
    assert.equal(pointer.schemaVersion, 1);
    assert.equal(pointer.source, "managed");
    assert.equal(pointer.version, "2.72.0");
    assert.equal(pointer.assetId, asset.id);
    assert.match(pointer.dir, /^versions\/2\.72\.0-[a-z0-9-]+-[0-9a-f]{8}$/);
    const verDir = path.join(ffRoot, pointer.dir);
    const expected = asset.runtimeFiles.map((f) => f.installName).concat(["sensor-config.json", "sensor-config-gpu.json", "install.json"]);
    assert.deepEqual(listDir(verDir), Array.from(new Set(expected)).sort());
    assert.deepEqual(listDir(path.join(ffRoot, "staging")) || [], []);
    const binPath = path.join(verDir, binName);
    assert.equal(sha256File(binPath), asset.runtimeFiles[0].sha256, "安装后二进制与钉死的逐文件 SHA256 一致");
    assert.equal(sha256File(path.join(verDir, "LICENSE")), asset.runtimeFiles[1].sha256);
    if (process.platform !== "win32") assert.equal(fs.statSync(binPath).mode & 0o111, 0o111, "类 Unix 可执行位");
    const rec = JSON.parse(fs.readFileSync(path.join(verDir, "install.json"), "utf8"));
    assert.equal(rec.commit, MANIFEST.commit);
    assert.equal(rec.archiveSha256, asset.sha256);
    assert.equal(rec.files[binName].sha256, asset.runtimeFiles[0].sha256);
    const cfg = JSON.parse(fs.readFileSync(path.join(verDir, "sensor-config.json"), "utf8"));
    assert.ok(Array.isArray(cfg.modules) && cfg.modules.some((m) => m.type === "cpu" && m.temp === true));

    // 真实 V2 样本：来自真实二进制；有读数 → ok，无读数 → unavailable/no-sensor（绝不 0°C、绝不 error）
    const s = await waitFor(lastTemp, (v) => v && (v.state === "ok" || (v.state === "unavailable" && v.reason === "no-sensor")), "安装后真实样本");
    assert.equal(s.source, "fastfetch");
    assert.ok(probeCalls >= 1, "安装后 invalidateGroup 应立即起真实 probe");
    for (const k of Object.keys(s)) assert.ok(SAMPLE_TOP_KEYS.includes(k), "样本顶层出现白名单外键: " + k);
    if (s.state === "ok") {
      const sensors = s.values.sensors;
      assert.ok(Array.isArray(sensors) && sensors.length >= 1 && sensors.length <= 16);
      for (const x of sensors) {
        assert.ok(validTemp(x.c), "读数越界: " + JSON.stringify(x));
        assert.ok(typeof x.cpu === "boolean" && (x.kind === "cpu") === x.cpu);
        assert.ok(x.name.length >= 1 && x.name.length <= 40 && !/[\x00-\x1f\x7f]/.test(x.name));
      }
      const cpu = sensors.find((x) => x.cpu === true);
      assert.equal(s.coverage, cpu ? (sensors.length > 1 ? "cpu+gpu" : "cpu-only") : "gpu-only");
      assert.equal(s.values.primaryKind, cpu ? "cpu" : "gpu");
      if (cpu) assert.equal(cpu.name, "CPU");
      assert.equal(s.value, cpu ? cpu.c : sensors[0].c, "主值 = CPU（有则）否则首个 GPU");
      assert.equal(s.quality === undefined, process.platform !== "win32" && s.coverage === "cpu+gpu");
      assert.ok(["smc", "acpi-or-unknown", "elevated-gpu-only"].includes(s.values.sensorKind));
      if (s.values.sensorKind === "elevated-gpu-only") { assert.equal(process.platform, "win32"); assert.equal(s.coverage, "gpu-only"); }
      if (process.platform === "win32" && s.values.sensorKind !== "elevated-gpu-only") assert.equal(s.values.sensorKind, "acpi-or-unknown");
      if (process.platform === "darwin") assert.equal(s.values.sensorKind, "smc");
      assert.equal(s.retryMs, undefined);
      assert.equal(s.sampleIntervalMs, 10000);
      assert.deepEqual(s.detail, { sensors });
      assert.equal(lastCaps()["temperature:system"], s.quality === "partial" ? "partial" : "available");
      // 与直接执行同一二进制交叉核对：设备名集合一致，读数量级一致（两次运行间温度可漂移）
      const direct = await new Promise((resolve, reject) => {
        execFile(binPath, ["--config", path.join(verDir, "sensor-config.json"), "--format", "json", "--pipe", "true"],
          { cwd: verDir, timeout: 15000, maxBuffer: 1024 * 1024, env: { NO_CONFIG: "1", NO_COLOR: "1", PATH: process.env.PATH } }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
      });
      const parsed = sysmonMod._internals.rcFastfetchParse(direct, process.platform);
      assert.equal(parsed.ok, true);
      assert.deepEqual(sensors.map((x) => x.name), [parsed.cpu !== null ? "CPU" : null].concat(parsed.gpus.map((g) => g.name)).filter(Boolean));
      const byName = Object.fromEntries(sensors.map((x) => [x.name, x.c]));
      for (const g of parsed.gpus) assert.ok(Math.abs(byName[g.name] - g.c) < 8, g.name + " 两次读数差异过大");
    } else {
      assert.equal(s.coverage, "none");
      assert.equal(s.retryMs, undefined, "retryMs 是内部退避参数，不上 wire");
      assert.equal(h.sb.sysmonClient.samples()["temperature:system"].retryMs, 600000);
      assert.equal(s.values, undefined);
      assert.equal(lastCaps()["temperature:system"], "unavailable");
    }

    // test 动作回执：清洗后的样本形状
    const tr = await ipc("resmon-fastfetch-test");
    assert.equal(tr.ok, true, JSON.stringify(tr));
    assert.ok(["available", "partial", "unavailable"].includes(tr.sample.sensorState));
    assert.equal(typeof tr.sample.cpu === "number" ? validTemp(tr.sample.cpu) : tr.sample.cpu === null, true);
    for (const g of tr.sample.gpus) { assert.ok(validTemp(g.c)); assert.ok(g.name.length <= 40 && !/[\x00-\x1f\x7f]/.test(g.name)); }
    assert.equal(tr.status.component, "ready");
  });

  test("integrity: tampering the installed binary → unavailable/integrity-failed (no spawn); restoring it recovers to ready", async () => {
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    const pointer = JSON.parse(fs.readFileSync(path.join(ffRoot, "current.json"), "utf8"));
    const binPath = path.join(ffRoot, pointer.dir, binName);
    const original = fs.readFileSync(binPath);
    const probesBefore = probeCalls;
    try {
      fs.appendFileSync(binPath, Buffer.from([0x00]));
      h.sb.sysmonClient.invalidateGroup("temp", { clearSample: true });
      const s = await waitFor(lastTemp, (v) => v && v.state === "unavailable" && v.reason === "integrity-failed", "完整性失败样本");
      assert.equal(s.source, "none");
      assert.equal(probeCalls, probesBefore, "完整性失败在起进程前判定");
      const r = await ipc("resmon-fastfetch-status");
      assert.equal(r.status.component, "failed");
      assert.equal(r.status.error, "integrity-failed");
    } finally {
      fs.writeFileSync(binPath, original);
    }
    // 文件还原（字节一致、元数据变化）→ 重算 SHA256 通过 → 清失败态
    const rt = await mgr.getRuntime();
    assert.ok(rt && rt.binary === binPath, "还原后应重新给出运行时");
    assert.equal(mgr.status().component, "ready");
    assert.equal(mgr.status().error, null);
    h.sb.sysmonClient.invalidateGroup("temp", { clearSample: true });
    await waitFor(lastTemp, (v) => v && (v.state === "ok" || (v.state === "unavailable" && v.reason === "no-sensor")), "还原后样本");
  });

  test("stray file in the version dir breaks closure → integrity-failed; removing it recovers", async () => {
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    const pointer = JSON.parse(fs.readFileSync(path.join(ffRoot, "current.json"), "utf8"));
    const stray = path.join(ffRoot, pointer.dir, "lua55.dll");
    const probesBefore = probeCalls;
    fs.writeFileSync(stray, "x");
    try {
      assert.equal(await mgr.getRuntime(), null);
      assert.equal(mgr.status().error, "integrity-failed");
      h.sb.sysmonClient.invalidateGroup("temp", { clearSample: true });
      await waitFor(lastTemp, (v) => v && v.reason === "integrity-failed", "封闭性破坏样本");
      assert.equal(probeCalls, probesBefore);
    } finally {
      fs.unlinkSync(stray);
    }
    assert.ok(await mgr.getRuntime());
    assert.equal(mgr.status().component, "ready");
  });

  test("cross-process install mutex: another process holding the lock makes import fail busy, releasing unblocks it", async () => {
    const lockPath = path.join(runtimeDir, "tools", "fastfetch", "locks", "install.lock");
    const holder = await holdLockFromOtherProcess(lockPath);
    assert.equal(holder.firstLine, '{"locked":true}');
    const stBefore = mgr.status().component;
    const r = await ipc("resmon-fastfetch-import");
    assert.equal(r.ok, true, JSON.stringify(r));
    await mgr._waitForIdle();
    assert.equal(mgr.status().lastOperation.errorCode, "busy");
    assert.equal(mgr.status().component, stBefore, "已安装态下被拒不得降级组件态");
    assert.equal(holder.firstLine, '{"locked":true}');
    await holder.release();
    const r2 = await ipc("resmon-fastfetch-import");
    assert.equal(r2.ok, true, JSON.stringify(r2));
    await mgr._waitForIdle();
    assert.equal(mgr.status().component, "ready");
    assert.equal(mgr.status().lastOperation.phase, "done");
    assert.deepEqual(listDir(path.join(runtimeDir, "tools", "fastfetch", "versions")).length, 1, "重装后只剩一个版本目录");
  });

  test("F1 e2e: a failure inside the sampling-paused window while ready never sticks at fastfetch-not-installed (600s); the chain recovers by itself", async (t) => {
    if (process.platform === "win32") {
      t.skip("用只读目录让指针落盘失败来制造「采样暂停窗口内失败」，Windows 不认目录权限位；暂停窗口的 busy 归一由 sysmon/manager 单测覆盖");
      return;
    }
    const fsp = fs.promises;
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    const versionsDir = path.join(ffRoot, "versions");
    const sampleNow = () => h.sb.sysmonClient.samples()["temperature:system"];
    const origPick = h.sb.dialog.showOpenDialog;
    h.sb.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixtureZip] });
    try {
      let sawPausedBusy = false;
      for (let attempt = 0; attempt < 3 && !sawPausedBusy; attempt++) {
        // tools/fastfetch 只读：staging/ 与 versions/ 已存在，testing 的栅栏照常经过，到提交时指针的临时文件写不出来 → 必然失败
        await fsp.chmod(ffRoot, 0o500);
        const framesBefore = lastTempFrames().length;
        const r = await ipc("resmon-fastfetch-import");
        assert.equal(r.ok, true);
        // 等事务进入 testing/committing（此时 samplingPaused === true），再清掉旧样本并触发一拍
        const t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          const op = mgr.status().operation;
          if (!op || op.phase === "testing" || op.phase === "committing") break;
          await new Promise((res) => setImmediate(res));
        }
        const inFlight = !!mgr.status().operation;
        h.sb.sysmonClient.invalidateGroup("temp", { clearSample: true });
        for (let i = 0; i < 50 && !sampleNow(); i++) await new Promise((res) => setImmediate(res));
        const during = sampleNow();
        if (inFlight && during && during.reason === "busy") sawPausedBusy = true;
        await mgr._waitForIdle();
        await fsp.chmod(ffRoot, 0o700);
        assert.equal(mgr.status().component, "ready", "失败的事务不动已安装态");
        assert.equal(mgr.status().lastOperation.phase, "failed");
        const frames = lastTempFrames().slice(framesBefore);
        assert.equal(frames.some((x) => x && x.reason === "fastfetch-not-installed"), false, "全程不得出现 fastfetch-not-installed");
        // 旧样本已被清掉：这里等到的 ok 样本只能是 op-failed → invalidateGroup 之后新采的
        const s = await waitFor(sampleNow, (v) => v && (v.state === "ok" || (v.state === "unavailable" && v.reason === "no-sensor")), "失败事务后自动恢复真实样本");
        assert.equal(s.source, "fastfetch");
        assert.notEqual(s.reason, "busy");
      }
      assert.equal(sawPausedBusy, true, "至少一次在采样暂停窗口内采到 busy 样本（而不是 600s 的未安装）");
    } finally {
      await fsp.chmod(ffRoot, 0o700).catch(() => {});
      h.sb.dialog.showOpenDialog = origPick;
      // 提交阶段失败会把新解压的版本目录留在 versions/（下次成功事务或卸载才清）：这里手动清掉，不污染后续用例
      const ptrPath = path.join(ffRoot, "current.json");
      let keep = null;
      try { keep = JSON.parse(fs.readFileSync(ptrPath, "utf8")).dir; } catch { keep = null; }
      for (const name of listDir(versionsDir) || []) {
        if (keep !== "versions/" + name) fs.rmSync(path.join(versionsDir, name), { recursive: true, force: true });
      }
    }
  });

  test("uninstall (confirm accepted) removes managed files, keeps lock dir, and temperature returns to not-installed", async () => {
    const dialogsBefore = h.dialogs.length;
    const r = await ipc("resmon-fastfetch-uninstall");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.status.component, "absent");
    assert.equal(h.dialogs.length, dialogsBefore + 1);
    assert.equal(h.dialogs.at(-1).kind, "confirm");
    const dlg = h.dialogs.at(-1).cfg;
    assert.deepEqual(Array.from(dlg.buttons), ["取消", "卸载"]);
    assert.equal(dlg.defaultId, 0, "默认键与取消键同一（回车/关闭即取消）");
    assert.equal(dlg.cancelId, 0);
    assert.match(dlg.message, /卸载/);
    const ffRoot = path.join(runtimeDir, "tools", "fastfetch");
    assert.equal(fs.existsSync(path.join(ffRoot, "current.json")), false);
    assert.deepEqual(listDir(path.join(ffRoot, "versions")) || [], []);
    assert.equal(fs.existsSync(path.join(ffRoot, "locks", "install.lock")), true, "OS advisory 锁文件按仓库约定永久保留");
    const s = await waitFor(lastTemp, (v) => v && v.state === "unavailable" && v.reason === "fastfetch-not-installed", "卸载后样本");
    assert.equal(s.source, "none");
    const again = await ipc("resmon-fastfetch-uninstall");
    assert.deepEqual(again, { ok: false, errorCode: "not-installed" });
  });

  test("declined confirm leaves nothing changed: install → user-declined", async () => {
    const orig = h.sb.dialog.showMessageBox;
    h.sb.dialog.showMessageBox = async (o, cfg) => { h.dialogs.push({ kind: "confirm", cfg }); return { response: 0 }; };
    try {
      const r = await ipc("resmon-fastfetch-install");
      assert.deepEqual(r, { ok: false, errorCode: "user-declined" });
      const dlg = h.dialogs.at(-1).cfg;
      assert.deepEqual(Array.from(dlg.buttons), ["取消", "安装"]);
      assert.equal(dlg.defaultId, 0);
      assert.equal(dlg.cancelId, 0);
      assert.match(dlg.message, /安装到本机（/);
      assert.match(dlg.detail, /校验 SHA256/);
      assert.match(dlg.detail, /不安装驱动、不提权、不修改系统 PATH/);
      assert.equal(mgr.status().component, "absent");
      assert.equal(fs.existsSync(path.join(runtimeDir, "tools", "fastfetch", "current.json")), false);
      assert.equal(mgr.isBusy(), false);
    } finally {
      h.sb.dialog.showMessageBox = orig;
    }
  });

  test("unsubscribed: sysmon-sub want=false stops sampling and invalidateGroup starts no probe", async () => {
    const r = await ipc("sysmon-sub", { want: false });
    assert.equal(r.ok, true);
    await sleep(120);
    const before = probeCalls;
    h.sb.sysmonClient.invalidateGroup("temp", { clearSample: true });
    await sleep(150);
    assert.equal(probeCalls, before, "无订阅零进程");
  });
});

/* 验收 A05：运行根含空格 / 中文 / 重音字母 / 括号方括号，且路径较长——真实管理器 + 真实跨进程锁 + 真实二进制。
 * 参数一律按 argv 数组传、不经 shell；状态快照与 IPC 回执不得出现任何绝对路径。 */
test.describe("A05: a runtime root with spaces / CJK / accented letters / brackets (real binary)", { skip: RUN ? false : "需要本平台官方资产夹具且目标已启用（Linux 走 hwmon；ARM64 目标已启用）" }, () => {
  let tmp, runtimeDir, h, mgr;
  test.before(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "ff-e2e-a05-"));
    /* 「长目录」的重复次数按临时根的实际长度折算——写死次数会把夹具搭到 Windows MAX_PATH 边界上：
     * Fastfetch（2.72.0 实测）打不开 ≥ 260 字符的 --config 路径（exit 414「couldn't find config」，相对写法同样受限），
     * 而导入事务把配置写在 tools\fastfetch\staging\<32 位 opId>\payload\ 下，比运行根长 84 字符（GPU 配置再长 4）；
     * 不同环境的 TEMP 可能是长写法（C:\Users\<name>）也可能是 8.3 短写法（C:\Users\NAME~1），只差几个字符结果就翻转。
     * 目标：运行根约 160 字符——明显长于默认运行根，又给 Fastfetch 留足余量。本用例验的是特殊字符 + 较长路径，不是长路径支持。 */
    const head = path.join(tmp, "空 格 ünïcödé ✓ (x) [y]");
    const repeat = Math.max(1, Math.ceil((160 - head.length - 1 - "runtime".length) / 3));
    runtimeDir = path.join(head, "长目录".repeat(repeat), "runtime");
    await fsp.mkdir(runtimeDir, { recursive: true });
    await fsp.copyFile(path.join(REPO, "runtime_lock.py"), path.join(runtimeDir, "runtime_lock.py"));
    h = makeHarness(runtimeDir, () => fixtureZip);
    mgr = h.sb.initFastfetchManager();
  });
  test.after(async () => {
    try { if (mgr) await mgr.dispose(); } catch { }
    try { if (h && h.sb.sysmonClient) h.sb.sysmonClient.dispose(); } catch { }
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => { });
    assert.equal(netAttempts, 0, "e2e 不得触达网络");
  });
  test("import, integrity check, real --version-raw and a real sample all run from that root; no path leaks into the snapshot", { timeout: 60000 }, async () => {
    assert.ok(runtimeDir.includes(" ") && /[^\x00-\x7f]/.test(runtimeDir) && /[\[\]()]/.test(runtimeDir), "control: the root really carries special characters");
    assert.ok(runtimeDir.length > 120, "control: the root is clearly longer than the default runtime root (" + runtimeDir.length + " chars)");
    /* 导入事务里 Fastfetch 要自己打开的最长路径 = 配置文件（GPU 配置再长 4 字符）：必须留在 MAX_PATH 之内且两端都有余量——
     * 离边界太近会随 TEMP 写法翻转（见 before 的说明），太短则这条用例失去「路径较长」的意义 */
    const longestCfg = path.join(runtimeDir, "tools", "fastfetch", "staging", "0".repeat(32), "payload", "sensor-config-gpu.json");
    assert.ok(longestCfg.length > 230 && longestCfg.length < 256, "control: the longest config path Fastfetch must open stays inside MAX_PATH with margin on both sides (" + longestCfg.length + " chars)");
    // 走生产同款的 IPC 通道：原生文件选择框挂在发起请求的本地窗口上（直接调 mgr.importZip() 没有 owner 窗口，会被当成用户取消）
    const before = h.deliveries.length;
    await h.sb.handleResmonRequest({ action: "resmon-fastfetch-import", requestId: "r-a05-import" }, h.wc);
    const reply = h.deliveries.slice(before).find((x) => x.requestId === "r-a05-import");
    assert.ok(reply && reply.result.ok, JSON.stringify(reply && reply.result));
    await mgr._waitForIdle();
    const st = mgr.status();
    assert.equal(st.component, "ready", JSON.stringify(st.lastOperation));
    assert.equal(st.source, "managed");
    const ptr = JSON.parse(await fsp.readFile(path.join(runtimeDir, "tools", "fastfetch", "current.json"), "utf8"));
    const binName = MANIFEST.assets[st.asset.id].binaryName;
    assert.equal(fs.existsSync(path.join(runtimeDir, "tools", "fastfetch", ptr.dir, binName)), true, "the binary is installed under that root");
    assert.ok(await mgr.getRuntime(), "integrity check passes under that root");
    const pr = await mgr.probe();             // 真实二进制：版本核对 + 采样（有没有温度读数取决于机器）
    assert.equal(pr.ok, true, JSON.stringify(pr));
    assert.ok(typeof pr.stdout === "string" && pr.stdout.length > 2, "real Fastfetch output came back through that path");
    const checked = await mgr.test();
    assert.equal(checked.ok, true, JSON.stringify(checked));
    /* 这条路径上真实二进制读到的配置必须能正常解析：sample.ok 恒为 true；sensorState 只接受 Fastfetch 正常运行时的三种结果
     * （读全 / 读到一部分 / 本机没有可读传感器——CI 虚拟机常见）。「error」只在解析失败时出现，放行它等于把故障蒙成绿灯。 */
    assert.equal(checked.sample.ok, true, JSON.stringify(checked.sample));
    assert.ok(["available", "partial", "unavailable"].includes(checked.sample.sensorState), "sensor state is a normal-run value: " + checked.sample.sensorState);
    const snap = JSON.stringify(mgr.status());
    assert.equal(snap.includes(runtimeDir), false, "status snapshot carries no absolute path");
    assert.equal(snap.includes("长目录"), false);
  });
});
