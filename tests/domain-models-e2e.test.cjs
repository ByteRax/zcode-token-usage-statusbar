"use strict";
const test = require("node:test");
/* P2 域 models 真实 e2e（R2 审查收编）：真实 zusage.py + scale 合成库 + perf-models（域真实 spawn
 * 路径）+ 缓存命中 + 同键单飞。合成库由 perf_fixture 现搭于临时目录，不读真实用户库。 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const REPO = path.resolve(__dirname, "..");
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === "win32" ? "python" : "python3");
const CASE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "perf-models-e2e-"));
cp.execFileSync(PY, ["-B", path.join(REPO, "tests", "helpers", "perf_fixture.py"), CASE_DIR, "scale:300"], { stdio: "pipe" });
const DB = path.join(CASE_DIR, "db.sqlite");

const DOMAIN_SRC = fs.readFileSync(path.join(REPO, "domain-performance.cjs"), "utf8");
const BIND_LINE = DOMAIN_SRC.split("\n").find((l) => l.includes("__zusageBind(module)"));
const BODY = DOMAIN_SRC.replace(BIND_LINE + "\n", "");
const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;

const plain = (x) => JSON.parse(JSON.stringify(x));
function mkDomain(kernelDir) {   // kernelDir 缺省＝仓库根；常驻通道那段用复制出去的内核（见下）
  const deliveries = [], pending = new Map(), spawns = [];
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array,
    setTimeout, clearTimeout,
    deliverPluginRequest: (w, requestId, result) => {
      deliveries.push({ requestId, result: { ...result } });
      const p = pending.get(requestId);
      if (p) { pending.delete(requestId); p(result); }
      return Promise.resolve(true);
    },
    spawn: (exe, args, opts) => {
      const child = cp.spawn(exe, args, Object.assign({}, opts, {
        env: Object.assign({}, process.env, { PYTHONUTF8: "1", ZCODE_SESSION_DB_PATH: DB, HOME: CASE_DIR }),
      }));
      spawns.push({ args, opts, child });
      return child;
    },
    pythonArgv: () => ({ exe: PY, pre: [], source: "real", epoch: 0 }),
    ZUSAGE: path.join(kernelDir || REPO, "zusage.py"), REMOTE_IDENTITY_RE, console,
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(BODY, sandbox, { filename: "domain-performance.cjs" });
  const target = { isDestroyed: () => false, id: 42 };
  const send = (req) => new Promise((resolve) => {
    pending.set(req.requestId, (result) => resolve(result));
    sandbox.handlePerfRequest(req, target);
  });
  return { sandbox, send, deliveries, spawns };
}

(async () => {
  const env = mkDomain();
  const query = { scope: { kind: "session", session_id: "sess_scale" }, limit: 200, query_id: "r2-a2" };
  const t0 = Date.now();
  const first = await env.send({ action: "perf-models", requestId: "m1", query });
  const ms1 = Date.now() - t0;
  assert.equal(first.ok, true, "壳 ok:true");
  assert.equal(first.perf.ok, true, "真实 models 信封 ok");
  assert.equal(first.perf.op, "models");
  assert.equal(first.cached, undefined, "首发未命中缓存");
  assert.equal(first.sessionId, undefined);
  const groups = first.perf.data.groups;
  console.log("[A2] models groups:", groups.length, "spawn count:", env.spawns.length, "real argv:", env.spawns[0].args.slice(0, 5).join(" ").slice(0, 120));
  assert.equal(env.spawns.length, 1);
  /* 内核以模块方式启动（2026-12-12）：脚本方式对主脚本从不用字节码缓存、每次现场编译；模块方式读部署时刷新的缓存。
     本用例是真实内核：能跑出结果就证明模块方式可用。 */
  assert.deepEqual(env.spawns[0].args.slice(0, 5), ["-B", "-m", "zusage", "perf", "models"], "模块方式，单 JSON 位置参数、无 shell");
  assert.equal(env.spawns[0].opts.cwd, REPO, "工作目录＝内核所在目录");
  // 组内手算抽查：scale 库全部同模型同窗口 → 单组、n=300、weighted = Σout×1000/Σms
  assert.equal(groups.length, 1, "scale 库单一可比组");
  const g = groups[0];
  const nDb = cp.spawnSync(PY, ["-B", "-c",
    "import sqlite3,sys; con=sqlite3.connect(sys.argv[1]); print(con.execute(\"select count(*), sum(output_tokens), sum(completed_at-first_token_at) from model_usage where session_id='sess_scale' and status='completed'\").fetchone())", DB],
    { encoding: "utf8" }).stdout.trim();
  console.log("[A2] db aggregates (n, sum_out, sum_gen_ms):", nDb);
  const tupleMatch = nDb.match(/\((\d+),\s*(\d+),\s*(\d+)\)/);
  assert.ok(tupleMatch, "db aggregate tuple parsed");
  const expectedWeighted = tupleMatch.slice(1).map(Number);
  assert.equal(g.n, expectedWeighted[0], "组 n 与库内行数一致");
  const w = g.tps.weighted;
  const expectTps = expectedWeighted[1] * 1000 / expectedWeighted[2];
  assert.ok(Math.abs(w.value - expectTps) < 0.001, "weighted = Σout×1000÷Σms（" + w.value + " vs " + expectTps + "）");
  // 缓存命中：同键再发（TTL 60s 内），不再 spawn、cached:true、原文一致
  const t1 = Date.now();
  const second = await env.send({ action: "perf-models", requestId: "m2", query: { scope: { kind: "session", session_id: "sess_scale" }, limit: 200 } });
  const ms2 = Date.now() - t1;
  assert.equal(env.spawns.length, 1, "缓存命中不再 spawn");
  assert.equal(second.cached, true, "cached:true");
  assert.deepEqual(second.perf, first.perf, "缓存回放原文");
  assert.equal(second.requestId, "m2", "回执带各自 requestId");
  console.log("[A2] first spawn", ms1 + "ms, cache hit", ms2 + "ms, cache entries:",
    vm.runInContext("perfCache.size", env.sandbox));
  // 单飞：同键并发两发只 spawn 一次、各回一份
  const env2 = mkDomain();
  const [f1, f2] = await Promise.all([
    env2.send({ action: "perf-history", requestId: "h1", query: { scope: { kind: "all" } } }),
    env2.send({ action: "perf-history", requestId: "h2", query: { scope: { kind: "all" } } }),
  ]);
  assert.equal(env2.spawns.length, 1, "单飞同键只 spawn 一次");
  assert.equal(f1.perf.ok && f2.perf.ok, true, "两份回执都 ok");
  assert.notStrictEqual(f1.requestId, f2.requestId);
  console.log("[A2] single-flight: spawns=1, both replies ok; history buckets:",
    f1.perf.data.buckets.length);
  /* 常驻通道的端到端（第一轮审查补）：真实 zusage serve 走域侧行协议——沙箱里常驻默认关闭，这里显式打开。
     内核复制到临时目录，并放一份关掉价表联网的 config.json：serve 启动时会按 TTL 拉新价表（真实联网，
     还会把缓存写进内核目录），回归不出网。 */
  const KDIR = path.join(CASE_DIR, "kernel");
  fs.mkdirSync(KDIR);
  for (const f of ["zusage.py", "token_pricing.py", "usage_stats.py", "token_rate.py", "wb_usage.py"]) fs.copyFileSync(path.join(REPO, f), path.join(KDIR, f));
  fs.writeFileSync(path.join(KDIR, "config.json"), JSON.stringify({ pricing: { fetch: false } }));
  const envR = mkDomain(KDIR);
  vm.runInContext("perfResidentHooks.enabled = true", envR.sandbox);
  const bad = { scope: { kind: "session", session_id: "sess_scale" }, limit: 50, cursor: "not-a-cursor", query_id: "r-bad" };
  const viaOneShot = await env.send({ action: "perf-models", requestId: "m-bad", query: bad });   // env＝一次性通道（带 cursor 不进缓存）
  const okR = await envR.send({ action: "perf-models", requestId: "m1", query });
  assert.deepEqual(envR.spawns.map((x) => x.args.slice(0, 4)), [["-B", "-m", "zusage", "serve"]], "首条查询拉起真实内核的常驻服务（模块方式）");
  assert.equal(envR.spawns[0].opts.cwd, KDIR, "工作目录＝内核所在目录");
  assert.equal(okR.ok, true, "壳 ok:true " + JSON.stringify(okR).slice(0, 200));
  assert.equal(okR.perf.ok, true, "真实 models 信封经常驻通道到达");
  assert.equal(okR.perf.op, "models");
  const viaResident = await envR.send({ action: "perf-models", requestId: "m-bad", query: bad });
  assert.deepEqual(plain(viaResident), plain(viaOneShot), "失败的查询：两条通道给飞行班同一个回执形状");
  assert.deepEqual(plain(viaResident), { ok: false, status: "error", reason: "bad_output" }, "内核退出码 2 → bad_output（失败信封不进 perf）");
  const again = await envR.send({ action: "perf-history", requestId: "h1", query: { scope: { kind: "all" }, query_id: "r-again" } });
  assert.equal(again.ok, true, "失败之后进程没被换掉");
  assert.equal(envR.spawns.length, 1, "继续复用同一个常驻进程");
  vm.runInContext("perfResidentStop()", envR.sandbox);   // 收掉真实常驻进程
  console.log("[A2] resident channel e2e: ok + bad_output via one process");
  console.log("[A2] PASS");
})().catch((e) => { console.error("[A2] FAIL", e.message); process.exit(1); });
