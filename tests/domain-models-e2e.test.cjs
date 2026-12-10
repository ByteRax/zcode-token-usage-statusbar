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

function mkDomain() {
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
      spawns.push({ args, child });
      return child;
    },
    pythonArgv: () => ({ exe: PY, pre: [], source: "real", epoch: 0 }),
    ZUSAGE: path.join(REPO, "zusage.py"), REMOTE_IDENTITY_RE, console,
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
  assert.deepEqual(env.spawns[0].args.slice(0, 4), ["-B", path.join(REPO, "zusage.py"), "perf", "models"], "单 JSON 位置参数、无 shell");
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
  console.log("[A2] PASS");
})().catch((e) => { console.error("[A2] FAIL", e.message); process.exit(1); });
