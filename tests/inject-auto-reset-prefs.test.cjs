"use strict";
// v613 自动使用重置卡·主进程写动作回归：setAutoResetCardPrefs 切片直跑——
// 键白名单丢弃未知键 / 非法值整包拒绝 / 深合并 updateConfig 整键替换 / 广播+tick+回执。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
const FROM = "const AUTO_RESET_CARD_KEYS = {";
const TO = "/* 侧边栏「上下文洞察」入口开关";
const at = SRC.indexOf(FROM);
const end = SRC.lastIndexOf(TO);   // 该注释在文件早段还有一处，取紧邻处理器的最后一次
assert.ok(at > 0 && end > at, "切片锚点在场（处理器紧邻 insights-entry 动作）");
const slice = SRC.slice(at, end);
assert.ok(slice.includes("async function setAutoResetCardPrefs"), "处理器在切片内");

function run(patch, cur) {
  const calls = { updates: [], broadcasts: 0, ticks: 0, replies: [], logs: [] };
  const ctx = {
    console: { log: () => {} },
    LOG: (...a) => calls.logs.push(a.join(" ")),
    readCfgCached: () => ({ python_path: "py3", auto_reset_card: cur ? JSON.parse(JSON.stringify(cur)) : undefined }),
    require: (p) => {
      assert.equal(p, "./plugin-updater.cjs");
      return { updateConfig: async (runtime, changes, py, defaults, merge) => { calls.updates.push({ changes, py, merge }); } };
    },
    broadcastPluginState: () => { calls.broadcasts++; },
    quotaClient: { tick: () => { calls.ticks++; } },
    deliverPluginRequest: (wc, requestId, result) => calls.replies.push(result),
    cfgCache: "sentinel",
    HERE: "/runtime",
    Object, Number, Array, JSON,
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(slice + "\nsetAutoResetCardPrefs(" + JSON.stringify(patch) + ", null, 'req-1');", ctx);
  return { calls, done: () => new Promise((resolve) => setTimeout(resolve, 30)) };
}

test("valid patch merges onto existing config via updateConfig whole-key replace, then broadcasts and ticks", async () => {
  const { calls, done } = run({ enabled: true, min_used_percent: 95 }, { enabled: false, min_used_percent: 98 });
  await done();
  assert.equal(calls.updates.length, 1);
  assert.equal(calls.updates[0].py, "py3");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].merge)), { auto_reset_card: { enabled: true, min_used_percent: 95 } });
  assert.deepEqual([calls.broadcasts, calls.ticks], [1, 1]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.replies)), [{ ok: true, applied: { enabled: true, min_used_percent: 95 } }]);
});

test("invalid value rejects the whole patch without writing", async () => {
  for (const bad of [{ min_used_percent: 9 }, { min_used_percent: "98" }, { enabled: 1 }, { cooldown_min: 0.5 },
    { min_reset_remain_min: 0 }, { max_card_expire_min: 0 }, { high_water_poll_sec: 29 }]) {   // v621：五键下限 1、快查 30
    const { calls, done } = run(bad, { enabled: false });
    await done();
    assert.equal(calls.updates.length, 0, JSON.stringify(bad) + " 应拒绝");
    assert.equal(calls.replies[0].ok, false);
  }
});

test("unknown keys are dropped, valid sibling keys still apply; empty patch rejected", async () => {
  const { calls, done } = run({ enabled: true, rogue_key: "x" }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.equal("rogue_key" in calls.updates[0].merge.auto_reset_card, false);
  const empty = run({ rogue_only: 1 }, {});
  await empty.done();
  assert.equal(empty.calls.replies[0].ok, false);
  assert.match(empty.calls.replies[0].error, /no valid keys/);
});

test("v617: min_used_percent floor lowered to 10 is accepted", async () => {
  const { calls, done } = run({ min_used_percent: 10 }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.equal(calls.updates[0].merge.auto_reset_card.min_used_percent, 10);
});

test("v621: floor-1 thresholds and 30s poll are accepted", async () => {
  const { calls, done } = run({ min_reset_remain_min: 1, max_card_expire_min: 1, high_water_poll_sec: 30 }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.updates[0].merge.auto_reset_card)), { min_reset_remain_min: 1, max_card_expire_min: 1, high_water_poll_sec: 30 });
});

test("dispatch chain wires the action (whitelist contract)", () => {
  const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
  const dispatch = getInjectSlice("pollPluginRequests");
  assert.ok(dispatch.includes('req.action === "auto-reset-card"'), "pollPluginRequests 白名单含 auto-reset-card");
  assert.ok(dispatch.includes("setAutoResetCardPrefs"), "分发调用处理器");
  assert.ok(dispatch.includes("setAutoResetCardPrefs(req.patch, wc, req.requestId)"), "回执必须传 req.requestId（裸 requestId 在轮询作用域不存在，实测无回执挂死等待确认）");
});
