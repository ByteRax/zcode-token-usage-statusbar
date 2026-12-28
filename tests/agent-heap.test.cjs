"use strict";
// v907 Agent 堆上限提升回归：
// ① 冷件 agent-heap.cjs 纯函数与 applyAgentHeapEnv 场景（off 不动 env / on 写 env 三键与状态文件 / 越界、缺引擎、缺 Node fail-open）；
// ② domain-settings.cjs 的 setAgentHeapPrefs / getAgentHeapStatus 切片直跑（白名单丢未知键 / 范围整包拒绝 / 回执带 status 快照）；
// ③ inject-main 路由、boot 调用与渲染端接线锚点（字符串在位性）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const AH = require(path.join(ROOT, "agent-heap.cjs"));
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

/* ---------- ① 冷件纯函数 ---------- */
test("heapMaxMiB / normalizeHeapMiB：80% 上限、4192 下限、缺省 12288、越界判坏", () => {
  assert.equal(AH.heapMaxMiB(64 * GIB), 52428);   // 64 GiB×0.8=51.2 GiB=52428.8 MiB 向下取整
  assert.equal(AH.heapMaxMiB(8 * GIB), 6553);   // 6553.6 向下取整
  assert.equal(AH.normalizeHeapMiB(12288, 64 * GIB), 12288);
  assert.equal(AH.normalizeHeapMiB(undefined, 64 * GIB), 12288, "缺省取 12288（实证组合）");
  assert.equal(AH.normalizeHeapMiB(12287.4, 64 * GIB), 12287, "四舍五入到整数");
  assert.equal(AH.normalizeHeapMiB(4191, 64 * GIB), null, "低于 4192 判坏");
  assert.equal(AH.normalizeHeapMiB(12288, 8 * GIB), null, "越过内存 80% 判坏（8GB 机上限 6553）");
  assert.equal(AH.HEAP_MIN_MIB, 4192, "下限与 domain-settings.cjs AGENT_HEAP_MIN_MIB 同值");
});
test("buildArgs / parseNodeVersion：env 三键的参数形状与版本解析", () => {
  assert.deepEqual(AH.buildArgs(12288, "/app/Resources/glm/zcode.cjs"),
    ["--max-old-space-size=12288", "/app/Resources/glm/zcode.cjs", "app-server", "--stdio"]);
  assert.deepEqual(AH.parseNodeVersion("v24.12.0\n"), { major: 24, minor: 12, patch: 0 });
  assert.deepEqual(AH.parseNodeVersion("v18.0.0"), { major: 18, minor: 0, patch: 0 }, "解析只认形状，地板在 probeNode 把关");
  assert.equal(AH.parseNodeVersion("garbage"), null);
});
test("pickNode：地板 v24、取版本最高者、坏候选跳过", () => {
  const run = (p) => { const t = { "/a/node": "v22.9.0", "/b/node": "v24.12.0", "/c/node": "v26.13.0", "/d/node": "garbage" }[p]; if (t === undefined) throw new Error("ENOENT"); return t; };
  const best = AH.pickNode(["/x/node", "/a/node", "/b/node", "/c/node", "/d/node"], run);
  assert.equal(best.path, "/c/node", "v22 低于地板不取，v26 高于 v24 取最高");
  assert.equal(best.version, "v26.13.0");
  assert.equal(AH.pickNode(["/a/node", "/d/node"], run), null, "全部低于地板/坏输出 → null");
});
test("nodeCandidates：固定路径在前、NVM 目录 semver 降序、PATH 扫描兜底且去重", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ah-nvm-"));
  fs.mkdirSync(path.join(home, ".nvm", "versions", "node", "v22.9.0", "bin"), { recursive: true });
  fs.mkdirSync(path.join(home, ".nvm", "versions", "node", "v24.12.0", "bin"), { recursive: true });
  const cands = AH.nodeCandidates({ PATH: "/p1:/p2" }, home);
  assert.equal(cands[0], "/opt/homebrew/bin/node");
  assert.ok(cands.indexOf(path.join(home, ".nvm", "versions", "node", "v24.12.0", "bin", "node"))
    < cands.indexOf(path.join(home, ".nvm", "versions", "node", "v22.9.0", "bin", "node")), "NVM 降序");
  assert.ok(cands.indexOf("/p1/node") > 0 && cands.indexOf("/p2/node") > 0, "PATH 扫描兜底");
  const again = AH.nodeCandidates({ PATH: "/opt/homebrew/bin" }, home);
  assert.equal(again.filter((p) => p === "/opt/homebrew/bin/node").length, 1, "固定路径与 PATH 去重");
  fs.rmSync(home, { recursive: true, force: true });
});

/* ---------- applyAgentHeapEnv 场景 ---------- */
function fakeRuntime(opts) {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ah-run-"));
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "ah-res-"));
  if (!opts.noEngine) fs.mkdirSync(path.join(resources, "glm"), { recursive: true }), fs.writeFileSync(path.join(resources, "glm", "zcode.cjs"), "// engine\n");
  const env = Object.assign({}, opts.env);
  const logs = [];
  const decision = AH.applyAgentHeapEnv(Object.assign({
    runtimeDir, resourcesPath: resources, env, home: opts.home || runtimeDir,
    readCfg: () => opts.cfg || {},
    runVersion: opts.run || (() => { throw new Error("no node"); }),
    totalBytes: opts.totalBytes !== undefined ? opts.totalBytes : 64 * GIB,
    log: (...a) => logs.push(a.join(" ")),
  }, opts.extra || {}));
  return { decision, env, logs, runtimeDir, resources };
}
test("apply：关闭时不动 env（也不清用户自带的同键），状态文件记 off", () => {
  const { decision, env, runtimeDir } = fakeRuntime({
    env: { ZCODE_AGENT_SERVER_COMMAND: "/user/own/node" },
    cfg: { agent_heap: { enabled: false, heapMiB: 12288 } },
  });
  assert.equal(decision.applied, false);
  assert.equal(decision.reason, "off");
  assert.equal(env.ZCODE_AGENT_SERVER_COMMAND, "/user/own/node", "关着时绝不覆盖/删除用户自带 env");
  assert.equal(env.ZCODE_AGENT_SERVER_ARGS_JSON, undefined);
  assert.equal(AH.readState(runtimeDir).reason, "off");
});
test("apply：开启且探针通过 → env 三键就位、参数形状正确、状态文件可读", () => {
  const { decision, env, runtimeDir } = fakeRuntime({
    cfg: { agent_heap: { enabled: true, heapMiB: 12288 } },
    run: (p) => ({ "/opt/homebrew/bin/node": "v26.13.0" })[p],
  });
  assert.equal(decision.applied, true);
  assert.equal(decision.node, "/opt/homebrew/bin/node");
  assert.equal(decision.nodeVersion, "v26.13.0");
  assert.equal(decision.heapMiB, 12288);
  assert.equal(env.ZCODE_AGENT_SERVER_COMMAND, "/opt/homebrew/bin/node");
  assert.deepEqual(JSON.parse(env.ZCODE_AGENT_SERVER_ARGS_JSON),
    ["--max-old-space-size=12288", decision.engine, "app-server", "--stdio"],
    "ARGS_JSON = [--max-old-space-size, 引擎路径, app-server, --stdio]");
  const state = AH.readState(runtimeDir);
  assert.equal(state.applied, true);
  assert.equal(state.heapMiB, 12288);
  assert.ok(state.engine.endsWith(path.join("glm", "zcode.cjs")));
});
test("apply：fail-open 三连——数值越界 / 引擎缺失 / 无合适 Node 都不设键", () => {
  for (const [opts, reason] of [
    [{ cfg: { agent_heap: { enabled: true, heapMiB: 999999 } }, run: () => "v24.0.0" }, "bad-config"],
    [{ cfg: { agent_heap: { enabled: true } }, noEngine: true, run: () => "v24.0.0" }, "engine-missing"],
    [{ cfg: { agent_heap: { enabled: true } }, run: () => "v20.11.0" }, "node-not-found"],
  ]) {
    const { decision, env } = fakeRuntime(opts);
    assert.equal(decision.applied, false, reason);
    assert.equal(decision.reason, reason);
    assert.equal(env.ZCODE_AGENT_SERVER_COMMAND, undefined);
  }
});
test("apply：heapMiB 缺省走 12288；探针抛错按无候选处理", () => {
  const a = fakeRuntime({ cfg: { agent_heap: { enabled: true } }, run: () => "v24.12.0" });
  assert.equal(a.decision.heapMiB, 12288);
  const b = fakeRuntime({ cfg: { agent_heap: { enabled: true } } });   // run 恒抛 → 全部候选失败
  assert.equal(b.decision.reason, "node-not-found");
});

/* ---------- ② domain-settings 切片 ---------- */
const SRC = fs.readFileSync(path.join(ROOT, "domain-settings.cjs"), "utf8");
const FROM = "/* ---------- v907 Agent 堆上限提升";
const at = SRC.indexOf(FROM);
const end = SRC.indexOf("module.exports", at);
assert.ok(at > 0 && end > at, "v907 处理器切片锚点在场");
const slice = SRC.slice(at, end);
assert.ok(slice.includes("async function setAgentHeapPrefs") && slice.includes("function getAgentHeapStatus"), "两个处理器都在切片内");

function runDomain(snippet, opts) {
  const calls = { updates: [], broadcasts: 0, invalidations: 0, replies: [], logs: [] };
  const home = opts.home || path.join(os.tmpdir(), "ah-home-none-" + Date.now());
  const ctx = {
    console: { log: () => { } },
    LOG: (...a) => calls.logs.push(a.join(" ")),
    fs,   // 真 fs：boot 状态文件与诊断 jsonl 都走真实临时目录
    path,
    os: { homedir: () => home, totalmem: () => (opts.totalBytes !== undefined ? opts.totalBytes : 64 * GIB) },
    Buffer,
    readCfgCached: () => opts.cfg || {},
    pythonArgv: () => ({ exe: "py3", pre: [], source: "stub", epoch: 0 }),
    pluginUpdaterModule: () => ({ updateConfig: async (runtime, changes, py, defaults, merge, expect) => { calls.updates.push({ changes, expect }); } }),
    broadcastPluginState: () => { calls.broadcasts++; },
    deliverPluginRequest: (wc, requestId, result) => calls.replies.push(result),
    invalidateCfgCache: () => { calls.invalidations++; },
    HERE: opts.here || "/runtime",
    Object, Number, Array, JSON, Math,
  };
  vm.runInNewContext(slice + "\n;" + snippet, ctx);
  return { calls, done: () => new Promise((r) => setTimeout(r, 30)) };
}
test("域：合法补丁整键落盘并带 status 快照回执；未知键丢弃；越界整包拒绝", async () => {
  const { calls, done } = runDomain("setAgentHeapPrefs({ enabled: true, heapMiB: 8192, evil: 1 }, null, 'r1')",
    { cfg: { agent_heap: { enabled: false, heapMiB: 12288 } }, here: "/runtime" });
  await done();
  assert.equal(calls.updates.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].changes)), { agent_heap: { enabled: true, heapMiB: 8192 } }, "未知键丢弃、已知键合并");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].expect)), { agent_heap: { enabled: false, heapMiB: 12288 } }, "期望值=读到的原值（WDA-477 同款）");
  assert.deepEqual([calls.broadcasts, calls.invalidations], [1, 1]);
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies[0].ok, true);
  assert.equal(calls.replies[0].applied.heapMiB, 8192);
  assert.ok(calls.replies[0].status && calls.replies[0].status.config
    && typeof calls.replies[0].status.config.enabled === "boolean"
    && calls.replies[0].status.maxMiB === 52428, "回执带整份 status 快照（桩缓存不反映写入，enabled 仍读旧值属预期）");
});
test("域：范围 [4192, 内存 80%] 越界与非整数整包拒绝不落盘；空补丁拒绝", async () => {
  for (const patch of [{ heapMiB: 4191 }, { heapMiB: 12288.5 }, { heapMiB: 999999 }, { evil: 1 }, "bad"]) {
    const { calls, done } = runDomain("setAgentHeapPrefs(" + JSON.stringify(patch) + ", null, 'r')", { here: "/runtime" });
    await done();
    assert.equal(calls.updates.length, 0, JSON.stringify(patch) + " 拒绝");
    assert.equal(calls.replies[0].ok, false);
  }
});
test("域：状态回执——config 真值 + 上下限 + boot 结论 + 实测 heapLimit（诊断末行样本）", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ah-dg-"));
  const dgDir = path.join(home, ".zcode", "cli", "memory-diagnostics");
  fs.mkdirSync(dgDir, { recursive: true });
  const line = JSON.stringify({ format: "zcode-cli-memory-v1", pid: 92783, node: "24.21.0", timestamp: 1798447248231, samples: [{ at: 1, heapUsed: 1, heapLimit: 4395630592 }] });
  fs.writeFileSync(path.join(dgDir, "memory-1.jsonl"), line + "\n");
  fs.writeFileSync(path.join(dgDir, "notes.txt"), "ignore me\n");
  const here = fs.mkdtempSync(path.join(os.tmpdir(), "ah-here-"));
  fs.writeFileSync(path.join(here, "agent-heap-state.json"), JSON.stringify({ applied: true, node: "/opt/homebrew/bin/node", nodeVersion: "v26.13.0", heapMiB: 12288 }));
  const { calls, done } = runDomain("getAgentHeapStatus(null, 'r2')", {
    here, home, totalBytes: 64 * GIB,
    cfg: { agent_heap: { enabled: true, heapMiB: 12288 } },
  });
  await done();
  const r = calls.replies[0];
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.config)), { enabled: true, heapMiB: 12288 });
  assert.equal(r.minMiB, 4192);
  assert.equal(r.maxMiB, 52428);
  assert.equal(r.memTotalMiB, 65536);
  assert.equal(r.boot.applied, true, "boot 结论从 agent-heap-state.json 读出");
  assert.equal(r.live.newest.heapMiB, 4192, "诊断末行样本 heapLimit 折算 MiB");
  assert.equal(r.live.newest.pid, 92783);
  assert.equal(r.live.agents, 1);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(here, { recursive: true, force: true });
});

/* ---------- ③ 接线锚点 ---------- */
test("inject-main：boot 调用、os 服务、settings 组扩展、两动作路由与分发在位", () => {
  const im = fs.readFileSync(path.join(ROOT, "inject-main.cjs"), "utf8");
  assert.ok(im.includes('require("./agent-heap.cjs").applyAgentHeapEnv('), "boot 期调用冷件");
  assert.ok(im.includes('services: ["LOG", "fs", "path", "os"]'), "settings 组补 fs/path/os 服务");
  assert.ok(/services:\s*\{ LOG, fs, path, os,/.test(im), "内核服务表补 os 模块");
  assert.ok(im.includes('function setAgentHeapPrefs(patch, wc, requestId)') && im.includes('function getAgentHeapStatus(wc, requestId)'), "稳定路由在位");
  assert.ok(im.includes('req.action === "agent-heap"') && im.includes('req.action === "agent-heap-status"'), "请求分发分支在位");
});
test("渲染端：行在自定义项目图标上方、接线与 syncPanel 挂钩在位、VERSION 升 v907", () => {
  const s06 = fs.readFileSync(path.join(ROOT, "src", "overlay", "06-instance-dom-and-styles.js"), "utf8");
  assert.ok(s06.indexOf('class="zu-heap-enable"') > 0 && s06.indexOf('class="zu-heap-enable"') < s06.indexOf('class="zu-pico-enable"'), "Agent 堆行在自定义项目图标上方");
  assert.ok(/var VERSION = "v907"/.test(s06), "VERSION 升 v907");
  assert.ok(s06.includes(".zu-heap-params.zu-heap-off"), "置灰样式在位");
  const s09 = fs.readFileSync(path.join(ROOT, "src", "overlay", "09-instance-settings-and-notes.js"), "utf8");
  assert.ok(s09.includes('t2.classList.contains("zu-heap-enable")'), "change 委托分支在位");
  assert.ok(s09.includes('e.target.closest(".zu-heap-save")'), "保存按钮委托在位");
  assert.ok(s09.includes("if (typeof fetchAgentHeapStatus === \"function\") fetchAgentHeapStatus();"), "syncPanel 挂钩在位");
});
