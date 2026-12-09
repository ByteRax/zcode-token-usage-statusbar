"use strict";
// T19 压力（P3 冻结 §5）：合成 1 万跨度库上跑真实 zusage.py perf trace——小页、游标翻页、
// 时间轴次序与过期重查契约。子进程用最小环境与临时 HOME（与 tests/test_perf_ops.py 的
// run_cli 同纪律），不读个人运行目录、不碰真实用户库。
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO = path.resolve(__dirname, "..");
const PY = process.platform === "win32" ? "python" : "python3";
let PY_OK = false;
try {
  cp.execFileSync(PY, ["-c", "import sqlite3, sys; assert sys.version_info >= (3, 8)"], { stdio: "pipe" });
  PY_OK = true;
} catch { /* 无可用解释器：整文件跳过，不假绿 */ }

function runCli(db, args, home) {
  const env = {};
  for (const k of ["PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP"]) if (process.env[k]) env[k] = process.env[k];
  env.ZCODE_SESSION_DB_PATH = String(db);
  env.HOME = home;
  env.USERPROFILE = home;
  return cp.spawnSync(PY, ["-B", path.join(REPO, "zusage.py"), ...args], { encoding: "utf8", env, timeout: 120000 });
}

function buildDb(variant) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-ext-e2e-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perf-ext-home-"));
  const db = cp.execFileSync(PY, ["-B", path.join(REPO, "tests", "helpers", "perf_fixture.py"), dir, variant],
    { encoding: "utf8", timeout: 120000 }).trim();
  return { db, home };
}

test("T19: real perf trace pages through a 10k-span synthetic DB in bounded 200-row pages, in true time order", { skip: !PY_OK, timeout: 300000 }, () => {
  const { db, home } = buildDb("scale:10000");
  const scope = { scope: { kind: "session", session_id: "sess_scale" }, limit: 200 };
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 3; page++) {
    const body = cursor ? { ...scope, cursor } : scope;
    const out = runCli(db, ["perf", "trace", JSON.stringify(body)], home);
    assert.equal(out.status, 0, out.stdout.slice(0, 300) + out.stderr.slice(0, 300));
    const env = JSON.parse(out.stdout);
    assert.equal(env.ok, true, out.stdout.slice(0, 300));
    assert.equal(env.v, 1, "信封 v:1 不变（P3 冻结 §2）");
    if (page === 0) {
      assert.equal(env.data.spans.length, 200, "首页是 200 条小页（extension 钳位与 CLI 默认一致）");
      assert.ok(env.next_cursor, "1 万跨度必有多页游标");
      assert.equal(env.data.root.session_id, "sess_scale");
      const kinds = new Set(env.data.spans.map((s) => s.kind));
      assert.ok(kinds.has("turn") && kinds.has("request"), "首页同时有轮容器与请求叶子（夹具的配套轮行在库）");
      assert.equal(env.coverage.truncated, true, "1 万行触顶：coverage 截断如实");
    }
    // waterfall 的真实时间轴次序：(start, id) 升序；start 同长度的 epoch 毫秒串，字典序即数值序
    seen.push(...env.data.spans.map((s) => s.start + ":" + s.id));
    cursor = env.next_cursor;
  }
  assert.equal(seen.length, 600, "三页 600 条");
  assert.equal(new Set(seen).size, 600, "翻页不重不漏");
  assert.deepEqual(seen, seen.slice().sort(), "按 (start, id) 升序");
});

test("T19: a row change between pages expires the cursor — the real CLI answers INVALID_REQUEST with reason cursor_expired", { skip: !PY_OK, timeout: 120000 }, () => {
  const { db, home } = buildDb("scale:100");
  const scope = { scope: { kind: "session", session_id: "sess_scale" }, limit: 50 };
  const first = runCli(db, ["perf", "trace", JSON.stringify(scope)], home);
  assert.equal(first.status, 0, first.stderr.slice(0, 200));
  const env1 = JSON.parse(first.stdout);
  assert.ok(env1.next_cursor, "前置：有下一页");
  const mutate = cp.spawnSync(PY, ["-B", "-c",
    "import sqlite3, sys; con = sqlite3.connect(sys.argv[1]); con.execute(\"delete from model_usage where id = 's00000000'\"); con.commit()",
    db], { encoding: "utf8", timeout: 30000 });
  assert.equal(mutate.status, 0, mutate.stderr);
  const second = runCli(db, ["perf", "trace", JSON.stringify({ ...scope, cursor: env1.next_cursor })], home);
  // CLI 的失败契约：错误信封到 stdout + 退出码 2。扩展宿主经一次性 execFile 只剩 message，
  // 页面把翻页失败一律按过期显式重查首页（perf-ext-view.test.cjs 的行为侧断言）。
  assert.equal(second.status, 2, "翻页失败退出码 2");
  const env2 = JSON.parse(second.stdout);
  assert.equal(env2.ok, false);
  assert.equal(env2.error.code, "INVALID_REQUEST");
  assert.equal(env2.error.reason, "cursor_expired");
});
