"use strict";
// v684 app.asar 换名消费器回归：请求/ack 契约（形状/新鲜度/归属/尺寸门 + rename + 撤请求）。
// TCC App Management 根治路径：Python 备料落请求，ZCode 自己改自己＝零授权。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const vm = require("vm");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
const slice = getInjectSlice("asarSwap");
assert.ok(slice.includes("renameSync"), "renameSync 必须在切片内（换名契约）");
assert.ok(slice.includes("asar-swap-request.json"), "请求文件名必须在切片内");

const RUNTIME = path.join(path.sep, "data", "runtime");
const RESOURCES = path.join(path.sep, "Applications", "ZCode.app", "Contents", "Resources");
const TARGET = path.join(RESOURCES, "app.asar");
const STAGE = path.join(RESOURCES, "app.asar.zusage.tmp");
const REQ = path.join(RUNTIME, "asar-swap-request.json");
const ACK = path.join(RUNTIME, "asar-swap-ack.json");
const STAGE_BYTES = "new-asar-bytes";

// v684 审查：消费器挂显式开关——源序断言（consume 调用必须在规则 28 暂停门之前，
// 挪到门后=全窗口隐藏时换名饿死，全部测试仍绿的静默回归）
const INJECT_SOURCE = require("fs").readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf-8");
assert.ok(
  INJECT_SOURCE.indexOf("consumeAsarSwapRequest();") > -1
  && INJECT_SOURCE.indexOf("consumeAsarSwapRequest();") < INJECT_SOURCE.indexOf("mainPaused(cfg)) return"),
  "consumeAsarSwapRequest() 调用必须早于规则 28 隐藏暂停门（会话启动窗口必须能换）",
);

function runSwap(files, tweak, cfg = { heal_second_jump_enabled: true }) {
  const calls = { renamed: [], written: [], unlinked: [], logs: [] };
  const nodeFs = {
    readFileSync: (p) => {
      if (!(p in files)) { const e = new Error("ENOENT: " + p); e.code = "ENOENT"; throw e; }
      return files[p];
    },
    writeFileSync: (p, data) => { calls.written.push([p, String(data)]); },
    unlinkSync: (p) => { calls.unlinked.push(p); },
    statSync: (p) => ({ size: (p in files ? String(files[p]).length : 0) }),
    renameSync: (a, b) => { calls.renamed.push([a, b]); },
  };
  if (tweak) tweak(nodeFs);
  vm.runInNewContext(slice + "\nconsumeAsarSwapRequest();", {
    path, HERE: RUNTIME, fs: nodeFs, originalFs: null,
    process: { resourcesPath: RESOURCES },
    LOG: (m) => calls.logs.push(String(m)),
    readCfgCached: () => cfg,
  });
  return { calls, nodeFs };
}

function requestFile(overrides = {}) {
  return JSON.stringify({
    version: 1, id: "req-1", stage: STAGE, target: TARGET,
    size: STAGE_BYTES.length, createdAt: Date.now() - 1000, ...overrides,
  });
}

function ackOf(calls) {
  const hit = calls.written.find(([p]) => p === ACK);
  return hit ? JSON.parse(hit[1]) : null;
}

test("合法请求：rename + ack ok + 撤请求", () => {
  const { calls } = runSwap({ [REQ]: requestFile(), [STAGE]: STAGE_BYTES });
  assert.deepEqual(calls.renamed, [[STAGE, TARGET]]);
  const ack = ackOf(calls);
  assert.equal(ack.version, 1);
  assert.equal(ack.id, "req-1");
  assert.equal(ack.ok, true);
  assert.ok(calls.unlinked.includes(REQ), "ack 后必须撤请求");
});

test("无请求文件：静默返回零动作", () => {
  const { calls } = runSwap({});
  assert.equal(calls.renamed.length, 0);
  assert.equal(calls.written.length, 0);
  assert.equal(calls.unlinked.length, 0);
});

test("形状坏：ack ok=false why=invalid，不 rename", () => {
  const { calls } = runSwap({ [REQ]: '{"version":1}' });
  const ack = ackOf(calls);
  assert.equal(ack.ok, false);
  assert.equal(ack.why, "invalid");
  assert.equal(calls.renamed.length, 0);
  assert.ok(calls.unlinked.includes(REQ));
});

test("过期请求：ack ok=false why=stale", () => {
  const { calls } = runSwap({ [REQ]: requestFile({ createdAt: Date.now() - 11 * 60 * 1000 }) });
  assert.equal(ackOf(calls).why, "stale");
});

test("未来时间戳请求：不得绕过新鲜度窗", () => {
  const { calls } = runSwap({ [REQ]: requestFile({ createdAt: Date.now() + 5 * 60 * 1000 }) });
  assert.equal(ackOf(calls).why, "stale");
});

test("目标不是自己的 app.asar：拒绝（归属门）", () => {
  const { calls } = runSwap({ [REQ]: requestFile({ target: path.join(path.sep, "elsewhere", "Other.app", "Contents", "Resources", "app.asar") }) });
  assert.equal(ackOf(calls).why, "target mismatch");
  assert.equal(calls.renamed.length, 0);
});

test("尺寸不符：拒绝（防半写包）", () => {
  const { calls } = runSwap({ [REQ]: requestFile({ size: 999 }) });
  assert.equal(ackOf(calls).why, "size mismatch");
  assert.equal(calls.renamed.length, 0);
});

test("stat/rename 系统调用失败：ack ok=false 带原因，不抛异常", () => {
  const { calls } = runSwap({ [REQ]: requestFile(), [STAGE]: STAGE_BYTES }, (n) => {
    n.statSync = () => { throw new Error("EIO mock"); };
  });
  const ack = ackOf(calls);
  assert.equal(ack.ok, false);
  assert.ok(ack.why.includes("EIO"));
  assert.equal(calls.renamed.length, 0);
  assert.ok(calls.unlinked.includes(REQ));
});

test("开关未开：连请求文件都不读，零动作（v684 审查：消费器挂显式门）", () => {
  const { calls } = runSwap({ [REQ]: requestFile(), [STAGE]: STAGE_BYTES }, null, {});
  assert.equal(calls.renamed.length, 0);
  assert.equal(calls.written.length, 0);
  assert.equal(calls.unlinked.length, 0);
});

test("createdAt 秒值容错：Python 真实产线单位（<1e11）自动 ×1000 不误判 stale", () => {
  // 回归钉：v684 审查 BLOCKER（Python 写秒、JS 按毫秒判新鲜度→换名链全死）
  const secondsNow = Math.floor(Date.now() / 1000);
  const { calls } = runSwap({ [REQ]: requestFile({ createdAt: secondsNow }), [STAGE]: STAGE_BYTES });
  assert.deepEqual(calls.renamed, [[STAGE, TARGET]]);
  assert.equal(ackOf(calls).ok, true);
});
