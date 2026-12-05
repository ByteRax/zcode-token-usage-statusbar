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
  for (const bad of [{ min_used_percent: 0 }, { min_used_percent: "98" }, { enabled: 1 }, { cooldown_min: 0.5 },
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

test("v623: names inherited from Object.prototype are not whitelist keys (constructor / toString / __proto__)", async () => {
  // 审查自查：AUTO_RESET_CARD_KEYS[k] 对原型链上的名字取到真值（constructor 是函数、__proto__ 是对象），
  // 曾让 {constructor: 5} 这类补丁绕过「未知键静默丢弃」被写进 config.json。
  const only = run(JSON.parse('{"constructor": 5, "toString": 5, "__proto__": 5}'), {});
  await only.done();
  assert.equal(only.calls.replies[0].ok, false, "全是原型链名字：按「没有合法键」拒绝");
  assert.equal(only.calls.updates.length, 0, "不落盘");
  const mixed = run(JSON.parse('{"constructor": 5, "hasOwnProperty": 5, "enabled": true}'), {});
  await mixed.done();
  assert.equal(mixed.calls.replies[0].ok, true);
  const merged = mixed.calls.updates[0].merge.auto_reset_card;
  assert.deepEqual(Object.keys(merged), ["enabled"], "只落合法键");
  assert.equal(typeof merged.constructor, "function", "原型未被改写");
});

test("v632: min_used_percent floor lowered to 1 is accepted; 0 is rejected", async () => {
  const { calls, done } = run({ min_used_percent: 1 }, {});
  await done();
  assert.equal(calls.replies[0].ok, true);
  assert.equal(calls.updates[0].merge.auto_reset_card.min_used_percent, 1);
  const bad = run({ min_used_percent: 0 }, {});
  await bad.done();
  assert.equal(bad.calls.replies[0].ok, false, "0 低于下限 1：整包拒绝");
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

test("v625: a parameter save strips a legacy dry_run key; an enabled-only toggle keeps it", async () => {
  // dry_run 自 v617 整键移除；引擎对「开关开着 + dry_run:true」判配置损坏，出口是设置里保存一次（specs/auto-reset-card.md §2）
  const save = run({ min_used_percent: 95 }, { enabled: true, dry_run: true });
  await save.done();
  assert.equal(save.calls.replies[0].ok, true);
  assert.equal("dry_run" in save.calls.updates[0].merge.auto_reset_card, false, "参数保存清掉存量 dry_run");
  assert.deepEqual(Object.keys(save.calls.updates[0].merge.auto_reset_card).sort(), ["enabled", "min_used_percent"], "其余键原样保留");
  assert.equal("dry_run" in save.calls.replies[0].applied, false, "回执里的 applied 也不带它");
  const mixed = run({ enabled: false, cooldown_min: 20 }, { enabled: true, dry_run: true });
  await mixed.done();
  assert.equal("dry_run" in mixed.calls.updates[0].merge.auto_reset_card, false, "开关键与数值键同在的补丁也算参数保存");
  const toggle = run({ enabled: false }, { enabled: true, dry_run: true });
  await toggle.done();
  assert.equal(toggle.calls.replies[0].ok, true);
  assert.equal(toggle.calls.updates[0].merge.auto_reset_card.dry_run, true, "只拨开关不清：拨关再拨开仍是暂停");
  const clean = run({ min_used_percent: 95 }, { enabled: true });
  await clean.done();
  assert.equal("dry_run" in clean.calls.updates[0].merge.auto_reset_card, false, "delete 对不存在的键无副作用");
});

test("dispatch chain wires the action (whitelist contract)", () => {
  const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
  const dispatch = getInjectSlice("pollPluginRequests");
  assert.ok(dispatch.includes('req.action === "auto-reset-card"'), "pollPluginRequests 白名单含 auto-reset-card");
  assert.ok(dispatch.includes("setAutoResetCardPrefs"), "分发调用处理器");
  assert.ok(dispatch.includes("setAutoResetCardPrefs(req.patch, wc, req.requestId)"), "回执必须传 req.requestId（裸 requestId 在轮询作用域不存在，实测无回执挂死等待确认）");
});
