"use strict";
/* sysmon-fastfetch 单元与端到端 schema 回归（specs/fastfetch-sensor-enhancement.md §5/§8/§10）：
 * 1. rcFastfetchParse 纯解析：覆盖 templates/fixtures.synthetic.json 全部 8 个合成用例、根错误对象、
 *    数值边界（显式 0 / -0 / -50 / 150 / NaN / Inf / 字符串 / null）、大小写/类型混淆、GPU 稳定排序与
 *    重名后缀截断、控制字符与 XSS 名称清洗、超 16 条截断、Rosetta 幽灵 GPU 剔除与 A01 真实脱敏样本。
 * 2. rcSampleTemperatureSystem 采集器：未安装 / 完整性失败 / 超时 / abort / busy / 进程失败 / 坏输出 /
 *    无传感器 / 仅 GPU / 提权 GPU-only / 仅 CPU / CPU+GPU（darwin 与 win32 对比）/ signal 与 timeoutMs 透传 /
 *    facade 解析优先级 / Linux 零回归（存在 facade 也不调用 probe）。
 * 3. 端到端 schema 锁：真实 rcSampleTemperatureSystem → mkSample → packV2 逐键校验无字段丢失，caps 派生正确。
 * 4. invalidateGroup("temp") 集成行为：600s retry 即时绕过、其它组隔离、在途旧代丢弃、无订阅零 probe、
 *    clearSample:false 保留样本。 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const mod = require("../sysmon-client.cjs");
const I = mod._internals;

/* A01 实机脱敏样本（采集环境：macOS 27.2 / Apple M4 Pro arm64 / Fastfetch 2.72.0，来源 work/A01/samples/native-bench-report.json） */
const A01_REAL_DARWIN_ARM64_JSON = JSON.stringify([
  {
    type: "CPU",
    result: {
      cpu: "Apple M4 Pro",
      vendor: "Apple",
      packages: 1,
      cores: { physical: 14, logical: 14, online: 14 },
      frequency: { base: 0, max: 4512 },
      temperature: 62.68355369567871,
    },
  },
  {
    type: "GPU",
    result: [
      {
        index: 0,
        name: "Apple M4 Pro",
        vendor: "Apple",
        type: "Integrated",
        coreCount: 20,
        platformApi: "Metal 4",
        temperature: 56.46612739562988,
      },
    ],
  },
]);

/* A01 Rosetta x86_64 实机脱敏样本（同环境：macOS 27.2 / Apple M4 Pro / Fastfetch 2.72.0 x86_64 切片，含第 2 条幽灵 GPU） */
const A01_REAL_ROSETTA_GHOST_JSON = JSON.stringify([
  {
    type: "CPU",
    result: {
      cpu: "Apple M4 Pro",
      vendor: "Apple",
      packages: 1,
      cores: { physical: 14, logical: 14, online: 14 },
      frequency: { base: 2400, max: 2400 },
      temperature: 62.9599609375,
    },
  },
  {
    type: "GPU",
    result: [
      {
        index: 0,
        name: "Apple M4 Pro",
        vendor: "Apple",
        type: "Integrated",
        coreCount: 20,
        platformApi: "Metal 4",
        temperature: 56.44181299209595,
      },
      {
        index: null,
        name: "Unknown Unknown",
        vendor: "AMD",
        type: "Discrete",
        coreCount: null,
        platformApi: "IOKit",
        temperature: null,
      },
    ],
  },
]);

/* templates/fixtures.synthetic.json 全部合成用例（内联，零外部路径依赖） */
const SYNTHETIC = {
  both: JSON.stringify([
    { type: "CPU", result: { cpu: "Synthetic CPU", temperature: 52.6 } },
    { type: "GPU", result: [{ name: "Synthetic GPU A", index: 0, deviceId: 1, temperature: 46.2 }, { name: "Synthetic GPU B", index: 1, deviceId: 2, temperature: 49.8 }] },
  ]),
  gpuOnly: JSON.stringify([
    { type: "CPU", result: { temperature: null } },
    { type: "GPU", result: [{ name: "Synthetic GPU", index: 0, temperature: 46.2 }] },
  ]),
  cpuOnly: JSON.stringify([
    { type: "CPU", result: { temperature: 50 } },
    { type: "GPU", error: "synthetic unsupported" },
  ]),
  none: JSON.stringify([
    { type: "CPU", result: { temperature: null } },
    { type: "GPU", result: [] },
  ]),
  typeConfusion: JSON.stringify([
    { type: "CPU", result: { temperature: "52.6" } },
    { type: "GPU", result: [{ temperature: "45 C" }, { temperature: null }, { temperature: 999 }, { temperature: -99 }, {}] },
  ]),
  escapedLabel: JSON.stringify([
    { type: "CPU", error: "synthetic error" },
    { type: "GPU", result: [{ name: "<img src=x onerror=alert(1)>", temperature: 46 }] },
  ]),
  brokenJson: "[{\"type\":\"CPU\"",
};

function settle() {
  return new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(() => setImmediate(r)))));
}
async function drain(n) {
  for (let i = 0; i < (n || 24); i++) await new Promise((r) => setImmediate(r));
}
async function advance(t, totalMs, stepMs) {
  const step = stepMs || 10000;
  for (let gone = 0; gone < totalMs; gone += step) {
    t.mock.timers.tick(step);
    await drain(8);
  }
}

function pinPlatform(t, platform, extraIo) {
  I.rcSysCmd = Object.assign({
    platform,
    run: async () => { throw new Error("unexpected run on " + platform); },
    readText: async (p) => { throw new Error("unexpected read: " + p); },
    listDir: async (p) => { throw new Error("unexpected list: " + p); },
  }, extraIo || {});
  t.after(() => { delete I.rcSysCmd; });
}

function useFacade(t, facade) {
  I.rcFastfetchFacade = facade;
  t.after(() => { I.rcFastfetchFacade = undefined; });
}

function rtFull(extra) {
  return Object.assign({
    version: "2.72.0",
    source: "managed",
    binary: "/mock/tools/fastfetch/versions/2.72.0/fastfetch",
    cwd: "/mock/tools/fastfetch/versions/2.72.0",
    config: "/mock/tools/fastfetch/versions/2.72.0/sensor-config.json",
    configGpuOnly: "/mock/tools/fastfetch/versions/2.72.0/sensor-config-gpu.json",
    mode: "full",
    identity: "0123456789abcdef",
    prefix: [],
  }, extra || {});
}

async function sampleTemp(t, platform, facade, opts) {
  try { t.mock.timers.reset(); } catch (e) { }
  pinPlatform(t, platform);
  if (facade !== undefined) useFacade(t, facade);
  const frames = [];
  const client = mod.createSysmonClient(Object.assign({
    onFrame: (f) => frames.push(f),
    memFn: async () => ({ state: "ok", total: 1024, used: 512, avail: 512, pct: 50 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
  }, opts && opts.clientOpts ? opts.clientOpts : {}));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    client.applyConfig({
      metrics: { cpu: false, mem: false, disk: false },
      rc: {
        proto: 2,
        metrics: (opts && opts.metrics) || ["temperature"],
        scopes: ["system"],
        intervals: { temp: 10000, net: 2000 },
        details: !!(opts && opts.details),
      },
    }, "");
    client.setSubscribed(true);
    await settle();
    if (opts && opts.flush) {
      t.mock.timers.tick(600);
      await settle();
    }
    return { frames, sample: client.samples()["temperature:system"], caps: client.capabilities() };
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
}

/* ==========================================================================
 * 1. rcFastfetchParse 纯解析回归
 * ========================================================================== */

test("rcFastfetchParse：synthetic 合成用例（both / gpu-only / cpu-only / none / type-confusion / escaped-label / broken-json）", () => {
  // both：不输出 deviceId，CPU + 2 GPU
  const both = I.rcFastfetchParse(SYNTHETIC.both, "darwin");
  assert.deepStrictEqual(both, {
    ok: true,
    cpu: 52.6,
    gpus: [{ name: "Synthetic GPU A", c: 46.2 }, { name: "Synthetic GPU B", c: 49.8 }],
    reason: null,
    sensorState: "available",
  });
  assert.ok(!("deviceId" in both.gpus[0]), "绝不输出 deviceId");

  // gpu-only
  const gpuOnly = I.rcFastfetchParse(SYNTHETIC.gpuOnly, "win32");
  assert.deepStrictEqual(gpuOnly, {
    ok: true,
    cpu: null,
    gpus: [{ name: "Synthetic GPU", c: 46.2 }],
    reason: null,
    sensorState: "partial",
  });

  // cpu-only（GPU 模块带 error 被跳过，不影响 CPU）
  const cpuOnly = I.rcFastfetchParse(SYNTHETIC.cpuOnly, "darwin");
  assert.deepStrictEqual(cpuOnly, {
    ok: true,
    cpu: 50,
    gpus: [],
    reason: null,
    sensorState: "partial",
  });

  // none（合法 JSON、无有效传感器）
  const none = I.rcFastfetchParse(SYNTHETIC.none, "win32");
  assert.deepStrictEqual(none, {
    ok: true,
    cpu: null,
    gpus: [],
    reason: "empty",
    sensorState: "unavailable",
  });

  // type-confusion（字符串/null/999/-99/缺键全部拒绝，绝不转 0）
  const tc = I.rcFastfetchParse(SYNTHETIC.typeConfusion, "win32");
  assert.deepStrictEqual(tc, {
    ok: true,
    cpu: null,
    gpus: [],
    reason: "empty",
    sensorState: "unavailable",
  });

  // escaped-label（保留可读非控制字符、截 40 字，HTML 转义归渲染端 zuRcEsc）
  const esc = I.rcFastfetchParse(SYNTHETIC.escapedLabel, "win32");
  assert.strictEqual(esc.ok, true);
  assert.strictEqual(esc.cpu, null);
  assert.strictEqual(esc.sensorState, "partial");
  assert.deepStrictEqual(esc.gpus, [{ name: "<img src=x onerror=alert(1)>", c: 46 }]);

  // broken-json
  const broken = I.rcFastfetchParse(SYNTHETIC.brokenJson, "darwin");
  assert.deepStrictEqual(broken, {
    ok: false,
    cpu: null,
    gpus: [],
    reason: "parse-failed",
    sensorState: "error",
  });
});

test("rcFastfetchParse：根为 {\"error\":…} 单对象（配置错退出码 0 形态）与非数组/非字符串根 → parse-failed", () => {
  const errObj = I.rcFastfetchParse(JSON.stringify({ error: "Invalid config: modules must be an array" }), "darwin");
  assert.deepStrictEqual(errObj, { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" });

  for (const bad of ["null", "123", "\"str\"", "{}", "", null, undefined, 42]) {
    const r = I.rcFastfetchParse(bad, "darwin");
    assert.strictEqual(r.ok, false, "非数组输入必须失败: " + String(bad));
    assert.strictEqual(r.reason, "parse-failed");
    assert.strictEqual(r.sensorState, "error");
  }
});

test("rcFastfetchParse：显式 0 / -0.01 保留为 +0；null/缺键/字符串/NaN/Inf/-50/150 严格拒绝；(-50,150) 开区间边界", () => {
  const zero = I.rcFastfetchParse(JSON.stringify([
    { type: "cpu", result: { temperature: 0 } },
    { type: "gPu", result: [{ name: "Cold GPU", index: 0, temperature: -0.01 }, { name: "Edge Low", index: 1, temperature: -49.94 }, { name: "Edge High", index: 2, temperature: 149.94 }] },
  ]), "win32");
  assert.strictEqual(zero.ok, true);
  assert.strictEqual(zero.cpu, 0);
  assert.ok(Object.is(zero.cpu, 0), "显式 0 保留为 +0");
  assert.strictEqual(zero.gpus.length, 3);
  assert.ok(Object.is(zero.gpus[0].c, 0), "-0.01 经 r1 归一为 +0 而非 -0");
  assert.strictEqual(zero.gpus[1].c, -49.9, "-49.94 落在 (-50, 150) 内保留");
  assert.strictEqual(zero.gpus[2].c, 149.9, "149.94 落在 (-50, 150) 内保留");

  // 边界与非法类型全部剔除（不转 0）
  const boundaries = I.rcFastfetchParse(JSON.stringify([
    { type: "CPU", result: { temperature: -50 } },
    { type: "GPU", result: [
      { name: "AtNeg50", index: 0, temperature: -50 },
      { name: "At150", index: 1, temperature: 150 },
      { name: "StrZero", index: 2, temperature: "0" },
      { name: "StrNum", index: 3, temperature: "42.5" },
      { name: "Bool", index: 4, temperature: true },
      { name: "Null", index: 5, temperature: null },
      { name: "Missing", index: 6 },
    ] },
  ]), "win32");
  assert.deepStrictEqual(boundaries, { ok: true, cpu: null, gpus: [], reason: "empty", sensorState: "unavailable" });

  // 通过自定义 reviver 无法进 JSON.parse 的 NaN/Infinity 不会在标准 JSON 中出现，
  // 验证模块级 result 类型不符（CPU 非对象、GPU 非数组）时安全跳过不影响另一模块
  const wrongShapes = I.rcFastfetchParse(JSON.stringify([
    { type: "CPU", result: [1, 2, 3] },
    { type: "GPU", result: { temperature: 45 } },
    { type: "cpu", result: { temperature: 61.24 } },
  ]), "darwin");
  assert.deepStrictEqual(wrongShapes, { ok: true, cpu: 61.2, gpus: [], reason: null, sensorState: "partial" });
});

test("rcFastfetchParse：重复 GPU 名 + 缺 index 稳定排序、#2/#3 编号、长名加后缀仍 ≤40 字符、控制字符清洗", () => {
  const longName = "A".repeat(45);
  const json = JSON.stringify([
    {
      type: "GPU",
      result: [
        { name: "RTX\x00\x07  4090\t\n", index: null, deviceId: 901, temperature: 64.11 },
        { name: "Beta GPU", index: 2, deviceId: 902, temperature: 55.04 },
        { name: "RTX 4090", index: 0, deviceId: 903, temperature: 61.06 },
        { name: "Alpha GPU", index: undefined, deviceId: 904, temperature: 50.0 },
        { name: "RTX 4090", index: "0", deviceId: 905, temperature: 65.55 },   // 非数字 index 视为 Infinity，保原始顺序
        { name: "\x00\x1f\x7f   ", index: 1, temperature: 48.0 },              // 纯控制字符回退 "GPU"
        { name: longName, index: 3, temperature: 70.0 },
        { name: longName, index: 4, temperature: 71.0 },
      ],
    },
  ]);
  const r = I.rcFastfetchParse(json, "win32");
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.sensorState, "partial");
  assert.deepStrictEqual(r.gpus, [
    { name: "RTX 4090", c: 61.1 },             // index 0
    { name: "GPU", c: 48 },                    // index 1（纯控制字符回退）
    { name: "Beta GPU", c: 55 },               // index 2
    { name: "A".repeat(40), c: 70 },           // index 3
    { name: "A".repeat(37) + " #2", c: 71 },   // index 4（加 " #2" 后仍 ≤40）
    { name: "Alpha GPU", c: 50 },              // index Infinity，按归一化名排在 RTX 4090 前
    { name: "RTX 4090 #2", c: 64.1 },          // index Infinity，原始位置靠前
    { name: "RTX 4090 #3", c: 65.6 },          // index Infinity（"0" 非数字），原始位置靠后
  ]);
  for (const g of r.gpus) {
    assert.ok(g.name.length <= 40, "GPU 名称不得超过 40 字: " + g.name.length);
    assert.ok(!/[\x00-\x1f\x7f]/.test(g.name), "不得残留控制字符");
    assert.strictEqual("deviceId" in g, false, "绝不输出 deviceId");
  }
});

test("rcFastfetchParse：超 16 张 GPU 截断至 16 条；空数组 [] → empty/unavailable", () => {
  const gpus20 = Array.from({ length: 20 }, (_, i) => ({ name: "GPU " + i, index: 19 - i, temperature: 40 + i }));
  const r = I.rcFastfetchParse(JSON.stringify([{ type: "GPU", result: gpus20 }]), "win32");
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.gpus.length, 16);
  assert.strictEqual(r.gpus[0].name, "GPU 19", "先按 index 排序再截断：index 0 排首位");
  assert.strictEqual(r.gpus[15].name, "GPU 4");

  const empty = I.rcFastfetchParse("[]", "darwin");
  assert.deepStrictEqual(empty, { ok: true, cpu: null, gpus: [], reason: "empty", sensorState: "unavailable" });
});

test("rcFastfetchParse：A01 真实脱敏样本（macOS 27.2 / Apple M4 Pro / Fastfetch 2.72.0）与 Rosetta 幽灵 GPU 剔除", () => {
  const real = I.rcFastfetchParse(A01_REAL_DARWIN_ARM64_JSON, "darwin");
  assert.deepStrictEqual(real, {
    ok: true,
    cpu: 62.7,
    gpus: [{ name: "Apple M4 Pro", c: 56.5 }],
    reason: null,
    sensorState: "available",
  });

  const rosetta = I.rcFastfetchParse(A01_REAL_ROSETTA_GHOST_JSON, "darwin");
  assert.deepStrictEqual(rosetta, {
    ok: true,
    cpu: 63,
    gpus: [{ name: "Apple M4 Pro", c: 56.4 }],   // 第 2 条 Unknown Unknown (temperature:null) 已剔除
    reason: null,
    sensorState: "available",
  });
});

/* ==========================================================================
 * 2. rcSampleTemperatureSystem 采集器全状态与参数契约
 * ========================================================================== */

test("采集器：未安装（无 facade / getRuntime 返回 null）→ fastfetch-not-installed 且零 probe 调用", { timeout: 10000 }, async (t) => {
  // 无 facade
  const r1 = await sampleTemp(t, "darwin", undefined);
  assert.strictEqual(r1.sample.state, "unavailable");
  assert.strictEqual(r1.sample.reason, "fastfetch-not-installed");
  assert.strictEqual(r1.sample.unit, "celsius");
  assert.strictEqual(r1.sample.source, "none");
  assert.strictEqual(r1.sample.retryMs, 600000);

  // facade 存在但 async getRuntime() 返回 null
  let probeCalls = 0;
  const r2 = await sampleTemp(t, "win32", {
    getRuntime: async () => null,
    status: () => ({ component: "absent", error: null }),
    probe: async () => { probeCalls++; return { ok: true, stdout: "[]", durationMs: 1 }; },
    noteSensor: () => { throw new Error("未安装不应调用 noteSensor"); },
  });
  assert.strictEqual(probeCalls, 0, "无运行时绝不调用 probe");
  assert.strictEqual(r2.sample.state, "unavailable");
  assert.strictEqual(r2.sample.reason, "fastfetch-not-installed");
  assert.strictEqual(r2.sample.source, "none");
  assert.strictEqual(r2.sample.retryMs, 600000);
});

test("采集器：完整性失败（async getRuntime 返回 null + status.error 与 probe 返回 integrity-failed 两条路径）→ unavailable integrity-failed", { timeout: 10000 }, async (t) => {
  let probeCalls = 0;
  const r1 = await sampleTemp(t, "darwin", {
    getRuntime: async () => null,
    status: () => ({ component: "failed", error: "integrity-failed" }),
    probe: async () => { probeCalls++; return { ok: true, stdout: "[]", durationMs: 1 }; },
    noteSensor: () => { },
  });
  assert.strictEqual(probeCalls, 0, "getRuntime 返回 null + status 标完整性失败时零 probe 调用");
  assert.strictEqual(r1.sample.state, "unavailable");
  assert.strictEqual(r1.sample.reason, "integrity-failed");
  assert.strictEqual(r1.sample.unit, "celsius");
  assert.strictEqual(r1.sample.source, "none");
  assert.strictEqual(r1.sample.retryMs, 600000);

  // 并发竞态：getRuntime 返回描述符，probe 内复核失败
  const r2 = await sampleTemp(t, "win32", {
    getRuntime: async () => rtFull(),
    probe: async () => ({ ok: false, errorCode: "integrity-failed", durationMs: 2 }),
    noteSensor: () => { },
  });
  assert.strictEqual(r2.sample.state, "unavailable");
  assert.strictEqual(r2.sample.reason, "integrity-failed");
  assert.strictEqual(r2.sample.source, "none");
  assert.strictEqual(r2.sample.retryMs, 600000);

  // 并发卸载竞态：probe 返回 no-runtime → fastfetch-not-installed
  const r3 = await sampleTemp(t, "darwin", {
    getRuntime: async () => rtFull(),
    probe: async () => ({ ok: false, errorCode: "no-runtime", durationMs: 1 }),
    noteSensor: () => { },
  });
  assert.strictEqual(r3.sample.state, "unavailable");
  assert.strictEqual(r3.sample.reason, "fastfetch-not-installed");
  assert.strictEqual(r3.sample.source, "none");

  // F1 防御：getRuntime 返回 null 但 status().operation 非空（或 component 为 uninstalling/authorizing）→ error/busy，绝不带 600s retryMs
  for (const st of [
    { component: "ready", operation: { id: "op1", phase: "committing" }, error: null },
    { component: "uninstalling", operation: null, error: null },
    { component: "authorizing", operation: null, error: null },
  ]) {
    const rBusy = await sampleTemp(t, "darwin", {
      getRuntime: async () => null,
      status: () => st,
      probe: async () => { throw new Error("should not call probe while paused"); },
      noteSensor: () => { },
    });
    assert.strictEqual(rBusy.sample.state, "error");
    assert.strictEqual(rBusy.sample.reason, "busy");
    assert.strictEqual(rBusy.sample.unit, "celsius");
    assert.strictEqual(rBusy.sample.source, "fastfetch");
    assert.strictEqual(rBusy.sample.retryMs, undefined);
  }
});

test("采集器：ProbeResult 错误映射（timeout / aborted / busy / spawn-failed / nonzero-exit / output-too-large / broken-json）与 signal/timeoutMs 透传", { timeout: 10000 }, async (t) => {
  const seenArgs = [];
  for (const [probeRes, wantReason] of [
    [{ ok: false, errorCode: "timeout", durationMs: 3000 }, "timeout"],
    [{ ok: false, errorCode: "aborted", durationMs: 10 }, "aborted"],
    [{ ok: false, errorCode: "busy", durationMs: 0 }, "busy"],
    [{ ok: false, errorCode: "spawn-failed", durationMs: 5 }, "cmd-failed"],
    [{ ok: false, errorCode: "nonzero-exit", durationMs: 12 }, "cmd-failed"],
    [{ ok: false, errorCode: "output-too-large", durationMs: 20 }, "cmd-failed"],
  ]) {
    seenArgs.length = 0;
    const { sample } = await sampleTemp(t, "darwin", {
      getRuntime: () => rtFull(),
      probe: async (arg) => { seenArgs.push(arg); return probeRes; },
      noteSensor: () => { },
    });
    assert.strictEqual(seenArgs.length, 1);
    assert.strictEqual(seenArgs[0].timeoutMs, 3000, "probe timeoutMs 必须为 3000");
    assert.ok(seenArgs[0].signal && typeof seenArgs[0].signal.aborted === "boolean", "必须透传 ctx.signal");
    assert.strictEqual(sample.state, "error", "errorCode=" + probeRes.errorCode);
    assert.strictEqual(sample.reason, wantReason, "errorCode=" + probeRes.errorCode);
    assert.strictEqual(sample.unit, "celsius");
    assert.strictEqual(sample.source, "fastfetch");
  }

  // 坏 JSON 输出 → parse-failed + noteSensor 收到 error
  let noted = null;
  const broken = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull(),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.brokenJson, durationMs: 15 }),
    noteSensor: (p) => { noted = p; },
  });
  assert.strictEqual(broken.sample.state, "error");
  assert.strictEqual(broken.sample.reason, "parse-failed");
  assert.strictEqual(broken.sample.source, "fastfetch");
  assert.strictEqual(noted && noted.sensorState, "error");
  assert.strictEqual(noted && noted.reason, "parse-failed");
});

test("采集器：仅 GPU / Windows 提权 GPU-only / 仅 CPU / CPU+GPU（darwin vs win32）样本形状、details 与 16 条上限", { timeout: 10000 }, async (t) => {
  // 1) 仅 GPU（普通 win32）
  let noted = null;
  const gpuWin = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull({ mode: "full" }),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.gpuOnly, durationMs: 22 }),
    noteSensor: (p) => { noted = p; },
  }, { details: true });
  assert.strictEqual(gpuWin.sample.state, "ok");
  assert.strictEqual(gpuWin.sample.quality, "partial");
  assert.strictEqual(gpuWin.sample.coverage, "gpu-only");
  assert.strictEqual(gpuWin.sample.value, 46.2);
  assert.strictEqual(gpuWin.sample.values.primaryKind, "gpu");
  assert.strictEqual(gpuWin.sample.values.sensorKind, "acpi-or-unknown");
  assert.deepStrictEqual(gpuWin.sample.values.sensors, [{ name: "Synthetic GPU", c: 46.2, cpu: false, kind: "gpu" }]);
  assert.deepStrictEqual(gpuWin.sample.detail.sensors, gpuWin.sample.values.sensors);
  assert.strictEqual(noted.sensorState, "partial");

  // 2) Windows 提权 GPU-only（mode: "gpu-only"）
  const gpuElev = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull({ mode: "gpu-only" }),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.gpuOnly, durationMs: 22 }),
    noteSensor: () => { },
  });
  assert.strictEqual(gpuElev.sample.state, "ok");
  assert.strictEqual(gpuElev.sample.quality, "partial");
  assert.strictEqual(gpuElev.sample.coverage, "gpu-only");
  assert.strictEqual(gpuElev.sample.values.primaryKind, "gpu");
  assert.strictEqual(gpuElev.sample.values.sensorKind, "elevated-gpu-only");
  assert.strictEqual(gpuElev.sample.detail, undefined, "details=false 时不附 detail");

  // 3) 仅 CPU（darwin）
  const cpuMac = await sampleTemp(t, "darwin", {
    getRuntime: () => rtFull(),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.cpuOnly, durationMs: 20 }),
    noteSensor: () => { },
  });
  assert.strictEqual(cpuMac.sample.state, "ok");
  assert.strictEqual(cpuMac.sample.quality, "partial");
  assert.strictEqual(cpuMac.sample.coverage, "cpu-only");
  assert.strictEqual(cpuMac.sample.value, 50);
  assert.strictEqual(cpuMac.sample.values.primaryKind, "cpu");
  assert.strictEqual(cpuMac.sample.values.sensorKind, "smc");
  assert.deepStrictEqual(cpuMac.sample.values.sensors, [{ name: "CPU", c: 50, cpu: true, kind: "cpu" }]);

  // 4) CPU+GPU：darwin 省略 quality，win32 带 quality:"partial"
  const bothMac = await sampleTemp(t, "darwin", {
    getRuntime: () => rtFull(),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.both, durationMs: 20 }),
    noteSensor: () => { },
  });
  assert.strictEqual(bothMac.sample.state, "ok");
  assert.strictEqual(bothMac.sample.quality, undefined, "darwin CPU+GPU 省略 quality");
  assert.strictEqual(bothMac.sample.coverage, "cpu+gpu");
  assert.strictEqual(bothMac.sample.value, 52.6);
  assert.strictEqual(bothMac.sample.values.primaryKind, "cpu");
  assert.strictEqual(bothMac.sample.values.sensorKind, "smc");
  assert.strictEqual(bothMac.sample.values.sensors.length, 3);

  const bothWin = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull(),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.both, durationMs: 20 }),
    noteSensor: () => { },
  });
  assert.strictEqual(bothWin.sample.state, "ok");
  assert.strictEqual(bothWin.sample.quality, "partial", "win32 CPU+GPU 因来源未确认标 partial");
  assert.strictEqual(bothWin.sample.coverage, "cpu+gpu");
  assert.strictEqual(bothWin.sample.values.primaryKind, "cpu");
  assert.strictEqual(bothWin.sample.values.sensorKind, "acpi-or-unknown");

  // 5) CPU + 18 GPU → 样本层 sensors 总数 ≤ 16（1 CPU + 15 GPU）
  const manyGpus = JSON.stringify([
    { type: "CPU", result: { temperature: 60 } },
    { type: "GPU", result: Array.from({ length: 18 }, (_, i) => ({ name: "G" + i, index: i, temperature: 40 + i })) },
  ]);
  const capped = await sampleTemp(t, "darwin", {
    getRuntime: () => rtFull(),
    probe: async () => ({ ok: true, stdout: manyGpus, durationMs: 20 }),
    noteSensor: () => { },
  }, { details: true });
  assert.strictEqual(capped.sample.values.sensors.length, 16);
  assert.strictEqual(capped.sample.values.sensors[0].kind, "cpu");
  assert.strictEqual(capped.sample.values.sensors[15].name, "G14");
  assert.strictEqual(capped.sample.detail.sensors.length, 16);
});

test("采集器：ctx.signal 与 probe({signal}) 严格同一对象；facade 优先级 _internals > opts.fastfetch（含动态 getter） > null", { timeout: 10000 }, async (t) => {
  pinPlatform(t, "darwin");
  // 直接经 custom collector wrapper 验证传入 rcSampleTemperatureSystem 的 ctx.signal 与 probe 收到的 signal 是严格同一个引用
  let probeArg = null;
  let capturedCtxSignal = null;
  const optFacade = {
    getRuntime: () => rtFull(),
    probe: async (arg) => { probeArg = arg; return { ok: true, stdout: SYNTHETIC.cpuOnly, durationMs: 10 }; },
    noteSensor: () => { },
  };
  let getterCalls = 0;
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok", total: 1, used: 0, avail: 1, pct: 0 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
    fastfetch: () => { getterCalls++; return optFacade; },
  });
  // 包裹真实温度采集器捕获 ctx.signal，再经实例选项验证动态 getter
  const origFacade = I.rcFastfetchFacade;
  I.rcFastfetchFacade = undefined;
  t.after(() => { I.rcFastfetchFacade = origFacade; client.dispose(); });
  client.applyConfig({ metrics: { cpu: false, mem: false, disk: false }, rc: { proto: 2, metrics: ["temperature"], scopes: ["system"], intervals: { temp: 10000 }, details: false } }, "");
  client.setSubscribed(true);
  await settle();
  assert.ok(getterCalls >= 1, "opts.fastfetch 动态 getter 被调用");
  assert.ok(probeArg && probeArg.signal instanceof AbortSignal, "probe 收到真实 AbortSignal");
  assert.strictEqual(probeArg.timeoutMs, 3000);

  // _internals.rcFastfetchFacade 优先于 opts.fastfetch
  let internalHit = 0;
  I.rcFastfetchFacade = {
    getRuntime: () => rtFull(),
    probe: async (arg) => { internalHit++; capturedCtxSignal = arg.signal; return { ok: true, stdout: SYNTHETIC.gpuOnly, durationMs: 5 }; },
    noteSensor: () => { },
  };
  client.invalidateGroup("temp", { clearSample: true });
  await settle();
  assert.strictEqual(internalHit, 1, "_internals.rcFastfetchFacade 覆盖实例 opts.fastfetch");
  assert.ok(capturedCtxSignal instanceof AbortSignal);
  // 外层 4000ms 超时触发 ctx.signal.abort() 时，传给 probe 的同一个 signal 同步收到 abort 事件
  let probeSignal = null;
  let abortEventCount = 0;
  let releaseHang = null;
  const hangClient = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok", total: 1, used: 0, avail: 1, pct: 0 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
  });
  I.rcFastfetchFacade = {
    getRuntime: () => rtFull(),
    probe: (arg) => {
      probeSignal = arg.signal;
      probeSignal.addEventListener("abort", () => { abortEventCount++; });
      return new Promise((resolve) => { releaseHang = resolve; });
    },
    noteSensor: () => { },
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    hangClient.applyConfig({ metrics: { cpu: false, mem: false, disk: false }, rc: { proto: 2, metrics: ["temperature"], scopes: ["system"], intervals: { temp: 10000 }, details: false } }, "");
    hangClient.setSubscribed(true);
    await settle();
    assert.ok(probeSignal && probeSignal.aborted === false, "超时前未中止");
    t.mock.timers.tick(4000);
    await settle();
    assert.strictEqual(probeSignal.aborted, true, "外层 4000ms 超时经 ctx.signal 直接传导到 probe.signal");
    assert.strictEqual(abortEventCount, 1);
    assert.strictEqual(hangClient.samples()["temperature:system"].state, "error");
    assert.strictEqual(hangClient.samples()["temperature:system"].reason, "timeout");
    if (releaseHang) releaseHang({ ok: false, errorCode: "aborted", durationMs: 4000 });
    await settle();
  } finally {
    hangClient.dispose();
    t.mock.timers.reset();
  }
});

/* ==========================================================================
 * 3. 端到端 schema 锁（真实 rcSampleTemperatureSystem → mkSample → packV2）
 * ========================================================================== */

test("端到端 schema 锁：A01 真实样本（darwin）/ win32 both / gpu-only / elevated 经 mkSample → packV2 全字段无损且 caps 正确", { timeout: 10000 }, async (t) => {
  // 场景 A：A01 真实脱敏样本（macOS 27.2 / Apple M4 Pro / Fastfetch 2.72.0，async getRuntime）
  const macRes = await sampleTemp(t, "darwin", {
    getRuntime: async () => rtFull(),
    probe: async () => ({ ok: true, stdout: A01_REAL_DARWIN_ARM64_JSON, durationMs: 20 }),
    noteSensor: () => { },
  }, { details: true, flush: true });
  const macV2 = macRes.frames.map((f) => f.v2).filter(Boolean).pop();
  assert.ok(macV2, "应产出 V2 帧");
  const macTemp = macV2.s["temperature:system"];
  assert.strictEqual(macTemp.state, "ok");
  assert.strictEqual(macTemp.quality, undefined, "darwin CPU+GPU 无 quality");
  assert.strictEqual(macTemp.unit, "celsius");
  assert.strictEqual(macTemp.source, "fastfetch");
  assert.strictEqual(macTemp.coverage, "cpu+gpu");
  assert.strictEqual(macTemp.value, 62.7);
  assert.strictEqual(macTemp.values.primaryKind, "cpu");
  assert.strictEqual(macTemp.values.sensorKind, "smc");
  assert.deepStrictEqual(macTemp.values.sensors, [
    { name: "CPU", c: 62.7, cpu: true, kind: "cpu" },
    { name: "Apple M4 Pro", c: 56.5, cpu: false, kind: "gpu" },
  ]);
  assert.deepStrictEqual(macTemp.detail.sensors, macTemp.values.sensors);
  assert.strictEqual(macV2.caps["temperature:system"], "available", "darwin CPU+GPU caps=available");

  // 场景 B：gpu-only → quality:"partial" 且 caps["temperature:system"] === "partial"
  const gpuRes = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull({ mode: "gpu-only" }),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.gpuOnly, durationMs: 25 }),
    noteSensor: () => { },
  }, { details: true, flush: true });
  const gpuV2 = gpuRes.frames.map((f) => f.v2).filter(Boolean).pop();
  const gpuTemp = gpuV2.s["temperature:system"];
  assert.strictEqual(gpuTemp.state, "ok");
  assert.strictEqual(gpuTemp.quality, "partial");
  assert.strictEqual(gpuTemp.unit, "celsius");
  assert.strictEqual(gpuTemp.source, "fastfetch");
  assert.strictEqual(gpuTemp.coverage, "gpu-only");
  assert.strictEqual(gpuTemp.value, 46.2);
  assert.strictEqual(gpuTemp.values.primaryKind, "gpu");
  assert.strictEqual(gpuTemp.values.sensorKind, "elevated-gpu-only");
  assert.deepStrictEqual(gpuTemp.values.sensors, [{ name: "Synthetic GPU", c: 46.2, cpu: false, kind: "gpu" }]);
  assert.deepStrictEqual(gpuTemp.detail.sensors, gpuTemp.values.sensors);
  assert.strictEqual(gpuV2.caps["temperature:system"], "partial", "gpu-only caps 必须派生为 partial");

  // 场景 C：win32 CPU+GPU → quality:"partial" 且 caps === "partial"
  const winBoth = await sampleTemp(t, "win32", {
    getRuntime: () => rtFull({ mode: "full" }),
    probe: async () => ({ ok: true, stdout: SYNTHETIC.both, durationMs: 25 }),
    noteSensor: () => { },
  }, { flush: true });
  const winV2 = winBoth.frames.map((f) => f.v2).filter(Boolean).pop();
  assert.strictEqual(winV2.s["temperature:system"].quality, "partial");
  assert.strictEqual(winV2.s["temperature:system"].coverage, "cpu+gpu");
  assert.strictEqual(winV2.s["temperature:system"].values.primaryKind, "cpu");
  assert.strictEqual(winV2.s["temperature:system"].values.sensorKind, "acpi-or-unknown");
  assert.strictEqual(winV2.caps["temperature:system"], "partial");
});

/* ==========================================================================
 * 4. invalidateGroup("temp") 与真 Fastfetch 采集器联调
 * ========================================================================== */

test("invalidateGroup('temp') 联调：600s retry 绕过、其它组不牵连、在途旧代丢弃、无订阅零 probe、clearSample:false", { timeout: 10000 }, async (t) => {
  let installed = false;
  let probeCalls = 0;
  let netCalls = 0;
  let pendingProbe = null;
  let firstSignal = null;

  pinPlatform(t, "darwin", {
    run: async (cmd, args) => {
      if (cmd === "netstat" && args[0] === "-ibn") {
        netCalls++;
        return { error: new Error("fail"), stdout: "", stderr: "" };
      }
      throw new Error("unexpected cmd: " + cmd);
    },
  });
  const facade = {
    getRuntime: async () => (installed ? rtFull() : null),
    probe: (arg) => {
      probeCalls++;
      if (pendingProbe === "hold") {
        firstSignal = arg.signal;
        return new Promise((resolve) => { pendingProbe = resolve; });
      }
      return Promise.resolve({ ok: true, stdout: A01_REAL_DARWIN_ARM64_JSON, durationMs: 20 });
    },
    noteSensor: () => { },
  };
  const frames = [];
  const client = mod.createSysmonClient({
    onFrame: (f) => frames.push(f),
    memFn: async () => ({ state: "ok", total: 1024, used: 512, avail: 512, pct: 50 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
    fastfetch: facade,
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    client.applyConfig({
      metrics: { cpu: false, mem: false, disk: false },
      rc: { proto: 2, metrics: ["temperature", "network"], scopes: ["system"], intervals: { temp: 10000, net: 2000 }, details: false },
    }, "");
    client.setSubscribed(true);
    await drain();

    // 首拍未安装 → fastfetch-not-installed + 600s retry，零 probe
    assert.strictEqual(probeCalls, 0);
    assert.strictEqual(netCalls, 1);
    assert.strictEqual(client.samples()["temperature:system"].reason, "fastfetch-not-installed");

    // 推进 30s：temp 因 600s retry 不重采
    await advance(t, 30000, 10000);
    assert.strictEqual(probeCalls, 0);
    const netBeforeInvalidate = netCalls;

    // 模拟安装完成并调用 invalidateGroup("temp") → 立即重采拿到真样本，net 零额外调用
    installed = true;
    client.invalidateGroup("temp", { clearSample: true });
    await drain();
    assert.strictEqual(probeCalls, 1, "安装后 invalidateGroup 立即绕过 600s retry 启动 probe");
    assert.strictEqual(netCalls, netBeforeInvalidate, "其它组（net）不受牵连");
    assert.strictEqual(client.samples()["temperature:system"].state, "ok");
    assert.strictEqual(client.samples()["temperature:system"].value, 62.7);

    // 模拟在途旧代被 invalidateGroup 中止并丢弃
    pendingProbe = "hold";
    client.invalidateGroup("temp", { clearSample: false });   // clearSample:false 保留 62.7 并起新拍（挂起）
    await drain();
    assert.strictEqual(probeCalls, 2);
    assert.strictEqual(client.samples()["temperature:system"].value, 62.7, "clearSample:false 保留旧样本");
    assert.strictEqual(firstSignal.aborted, false);

    // 在途期间卸载：invalidateGroup("temp", {clearSample:true}) 立即 abort 旧代
    const resolveStale = pendingProbe;
    pendingProbe = null;
    installed = false;
    client.invalidateGroup("temp", { clearSample: true });
    assert.strictEqual(firstSignal.aborted, true, "在途 probe 的 signal 被立即中止");
    resolveStale({ ok: true, stdout: SYNTHETIC.both, durationMs: 500 });   // 迟到旧结果 52.6
    await drain();
    assert.strictEqual(client.samples()["temperature:system"].state, "unavailable", "旧代 52.6 被丢弃，新代落 fastfetch-not-installed");
    assert.strictEqual(client.samples()["temperature:system"].reason, "fastfetch-not-installed");

    // 退订后无订阅：invalidateGroup("temp") 零 probe 调用
    client.setSubscribed(false);
    installed = true;
    const probeBeforeUnsub = probeCalls;
    client.invalidateGroup("temp", { clearSample: true });
    await drain();
    assert.strictEqual(probeCalls, probeBeforeUnsub, "无订阅时不启动采集（零 probe 调用）");
    assert.strictEqual(client.samples()["temperature:system"], undefined);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ==========================================================================
 * 5. Linux 零回归与模块隔离契约锁
 * ========================================================================== */

test("Linux 零回归：platform='linux' 走 hwmon，即使同时注入 _internals.rcFastfetchFacade 与 opts.fastfetch 也零调用", { timeout: 10000 }, async (t) => {
  let ffTouched = 0;
  const trapFacade = {
    getRuntime: () => { ffTouched++; return rtFull(); },
    probe: async () => { ffTouched++; return { ok: true, stdout: A01_REAL_DARWIN_ARM64_JSON, durationMs: 5 }; },
    noteSensor: () => { ffTouched++; },
  };
  pinPlatform(t, "linux", {
    listDir: async (p) => {
      if (p === "/sys/class/hwmon") return ["hwmon0"];
      if (p === "/sys/class/hwmon/hwmon0") return ["name", "temp1_input", "temp1_label"];
      throw new Error("enoent: " + p);
    },
    readText: async (p) => {
      if (p === "/sys/class/hwmon/hwmon0/name") return "coretemp\n";
      if (p === "/sys/class/hwmon/hwmon0/temp1_label") return "Package id 0";
      if (p === "/sys/class/hwmon/hwmon0/temp1_input") return "47500";
      throw new Error("enoent: " + p);
    },
  });
  useFacade(t, trapFacade);
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok", total: 1, used: 0, avail: 1, pct: 0 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
    fastfetch: trapFacade,
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    client.applyConfig({ metrics: { cpu: false, mem: false, disk: false }, rc: { proto: 2, metrics: ["temperature"], scopes: ["system"], intervals: { temp: 10000 }, details: true } }, "");
    client.setSubscribed(true);
    await settle();
    const s = client.samples()["temperature:system"];
    assert.strictEqual(ffTouched, 0, "Linux 绝不触碰 Fastfetch facade");
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.source, "hwmon");
    assert.strictEqual(s.value, 47.5);
    assert.strictEqual(s.values.sensors[0].name, "Package id 0");
    assert.strictEqual(s.values.sensors[0].cpu, true);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("模块边界锁：sysmon-client.cjs 禁止 require('./fastfetch-manager.cjs')", () => {
  const raw = fs.readFileSync(path.join(__dirname, "..", "sysmon-client.cjs"), "utf8");
  // 剥离块注释与行注释后检查真实代码语句，避免设计说明注释造成误报
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.strictEqual(/require\s*\(\s*['"][^'"]*fastfetch-manager/.test(code), false, "sysmon-client.cjs 不得直接 require fastfetch-manager.cjs");
});

test("采集器：Fastfetch 可运行但没有报出任何温度 → unavailable/no-sensor（source fastfetch、coverage none、retryMs 600000），绝不产出 0°C", { timeout: 10000 }, async (t) => {
  const noTemp = [
    "[]",
    JSON.stringify([{ type: "CPU", result: { name: "CPU" } }, { type: "GPU", result: [{ name: "GPU", temperature: null }, { name: "GPU #2" }] }]),
    JSON.stringify([{ type: "CPU", result: { temperature: "45" } }, { type: "GPU", result: [{ name: "GPU", temperature: NaN }] }]),
  ];
  for (const stdout of noTemp) {
    let noted = null;
    const { sample } = await sampleTemp(t, "darwin", {
      getRuntime: () => rtFull(),
      probe: async () => ({ ok: true, stdout, durationMs: 3 }),
      noteSensor: (p) => { noted = p; },
    });
    assert.strictEqual(sample.state, "unavailable", stdout);
    assert.strictEqual(sample.reason, "no-sensor", stdout);
    assert.strictEqual(sample.unit, "celsius");
    assert.strictEqual(sample.source, "fastfetch");
    assert.strictEqual(sample.coverage, "none", stdout);
    assert.strictEqual(sample.retryMs, 600000);
    assert.strictEqual(sample.value, undefined, "no reading must not become a number: " + stdout);
    assert.strictEqual(sample.quality, undefined, "unavailable samples carry no quality");
    assert.strictEqual(noted && noted.sensorState, "unavailable");
  }
});

test("采集器：getRuntime() 返回 null 但 status 带 source / ready（读取跨越了提交或卸载栅栏）→ error/busy 短退避，绝不落 600s 的「未安装」", { timeout: 10000 }, async (t) => {
  for (const st of [
    { component: "ready", source: "managed", operation: null, error: null },
    { component: "failed", source: "external", operation: null, error: null },
  ]) {
    let probeCalls = 0;
    const { sample } = await sampleTemp(t, "darwin", {
      getRuntime: async () => null,
      status: () => st,
      probe: async () => { probeCalls++; return { ok: true, stdout: "[]", durationMs: 1 }; },
      noteSensor: () => { },
    });
    assert.strictEqual(sample.state, "error", JSON.stringify(st));
    assert.strictEqual(sample.reason, "busy", JSON.stringify(st));
    assert.strictEqual(sample.unit, "celsius");
    assert.strictEqual(sample.source, "fastfetch");
    assert.strictEqual(sample.retryMs, undefined, "busy 不带 600s 退避");
    assert.strictEqual(probeCalls, 0, "没有运行时就不探测");
  }
  // 对照：从未有过运行时（source 为空）才是 fastfetch-not-installed
  const { sample } = await sampleTemp(t, "darwin", {
    getRuntime: async () => null,
    status: () => ({ component: "absent", source: null, operation: null, error: null }),
    probe: async () => { throw new Error("should not probe"); },
  });
  assert.strictEqual(sample.state, "unavailable");
  assert.strictEqual(sample.reason, "fastfetch-not-installed");
  assert.strictEqual(sample.retryMs, 600000);
});
