"use strict";
/* tests/community-fix/FIX-013.test.cjs —— 打开请求扫描补偿（A08／FIX-013，契约 §3.2／§10「漏事件兜底」反例）：
 * scanOpenRequests 单飞期间到达的运行目录事件不得被静默丢弃——合并进 dirty 标记，本批结束后有界补扫
 * （持续写入不忙等：补扫轮数封顶，超界触发留给既有兜底：空闲事件／轮询拍／激活首扫）。
 * 夹具与 FIX-011／extension-community-open 同型：临时运行目录真写真读；假宿主 ctx；onRuntimeDirEvent
 * 捕获订阅者；openView 可编程（deferred 首开模拟扫描 A 停在 openView 在途）。全 mock，零网络、零真实宿主。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-fix013-"));
const until = async (fn, ms = 15000) => {
  const deadline = Date.now() + ms;
  for (;;) { if (fn()) return; if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足"); await new Promise((r) => setTimeout(r, 10)); }
};
const rid = (i) => i.toString(16).padStart(32, "0");
const acks = (dir) => fs.readdirSync(dir).filter((n) => /^community-ack-[0-9a-f]{32}\.json$/.test(n));
const reqs = (dir) => fs.readdirSync(dir).filter((n) => /^community-req-\d{12}-[0-9a-f]{32}\.json$/.test(n));
const ackIds = (dir) => acks(dir).map((n) => n.slice("community-ack-".length, -".json".length)).sort();
function readAck(dir, requestId) {
  return JSON.parse(fs.readFileSync(path.join(dir, "community-ack-" + requestId + ".json"), "utf8"));
}
function writeReq(dir, requestId, over) {
  const body = Object.assign({ v: 1, requestId, seq: "000000000001", createdAt: Date.now(), ttlMs: 15000, windowKey: "7", overlayRequestId: "ov-1", viewId: "community" }, over || {});
  const name = "community-req-000000000001-" + requestId + ".json";
  fs.writeFileSync(path.join(dir, name), JSON.stringify(body), "utf8");
  return name;
}

function makeMount(opts) {
  const o = opts || {};
  const dir = o.dir || tmp();
  const listeners = new Set();
  const state = { registrations: 0, def: null };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zu-fix013-data-")) },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { state.def = def; state.registrations += 1; return { dispose() {} }; }, async open() {} },
  };
  const deps = {
    runtimeDir: dir,
    onRuntimeDirEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    openView: Object.prototype.hasOwnProperty.call(o, "openView") ? o.openView : (async () => {}),
  };
  const mount = createCommunityMount(ctx, deps);
  return { mount, dir, state, deps, emit: (name) => { for (const l of [...listeners]) l(name); } };
}
/* 扫描 A 挂在 openView 在途的挂载：首次 openView 挂起（测试显式放行），其后立即成功。
 * 返回 release()／calls()，供「B 落在扫描在途窗口」的用例构造时序。 */
function makeDeferredMount() {
  let release = null;
  let calls = 0;
  const env = makeMount({ openView: () => {
    calls += 1;
    if (calls === 1) return new Promise((r) => { release = r; });   // A：挂起——scanning 停在在途
    return Promise.resolve();                                       // B 及以后：立即成功
  } });
  return { env, release: () => release(), releaseSet: () => release !== null, calls: () => calls };
}

test("FIX-013 核心：扫描 A 停在 openView 在途时落下 B 并触发 → A 批结束后 B 立即被补扫消费（修复前被单飞丢弃）", async () => {
  const h = makeDeferredMount();
  const env = h.env;
  await env.mount.activate();
  const nameA = writeReq(env.dir, rid(1));
  env.emit(nameA);
  await until(() => h.releaseSet(), 3000);                    // A 批在途：scanning === true
  const nameB = writeReq(env.dir, rid(2));                     // 扫描期间 B 落下
  env.emit(nameB);                                             // B 的触发到达
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 0, "在途批未结束：A／B 均无 ACK（单飞正常表现）");
  h.release();                                                 // A 的 openView resolve
  await until(() => fs.existsSync(path.join(env.dir, "community-ack-" + rid(1) + ".json")), 3000);
  await until(() => fs.existsSync(path.join(env.dir, "community-ack-" + rid(2) + ".json")), 3000);
  const b = readAck(env.dir, rid(2));
  assert.deepEqual({ ok: b.ok, ready: b.ready }, { ok: true, ready: false }, "B 不丢：A 批结束后立即补扫消费并回执");
  assert.equal(h.calls(), 2, "B 恰打开一次");
  assert.equal(reqs(env.dir).length, 0, "B 的请求文件已消费删除");
  env.mount.deactivate();
});

test("FIX-013 持续写入不忙等：每轮扫描期间都落新请求并触发 → 补扫轮数有界（首批＋至多 2 轮）", async () => {
  let opens = 0;
  const env = makeMount({ openView: () => {
    opens += 1;
    if (opens <= 8) { writeReq(env.dir, rid(100 + opens)); env.emit(""); }   // 每次打开都模拟「扫描期间又落下新请求并触发」
  } });
  await env.mount.activate();                                  // 激活首扫：空目录
  writeReq(env.dir, rid(1));
  env.emit("");
  await until(() => acks(env.dir).length >= 1, 3000);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(opens, 3, "首批 1＋补扫至多 2 轮＝有界：持续写入不忙等，不无限循环");
  assert.deepEqual(ackIds(env.dir), [rid(1), rid(101), rid(102)], "界内的请求各有回执");
  assert.deepEqual(reqs(env.dir), ["community-req-000000000001-" + rid(103) + ".json"],
    "超出界的触发不立刻追：文件留下等下一次空闲触发（既有兜底不丢）");
  env.emit("");                                                // 空闲后的兜底触发：滞留请求被消费，链再次有界收敛
  await until(() => opens === 6, 3000);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(opens, 6, "再次触发同样 +3 收敛：持续写入始终有界");
  env.mount.deactivate();
});

test("FIX-013 同一 ID 至多一次回执：已消费的 ID 文件在扫描在途窗口重现不二次回执", async () => {
  const h = makeDeferredMount();
  const env = h.env;
  await env.mount.activate();
  const name = writeReq(env.dir, rid(5));
  env.emit(name);
  await until(() => h.releaseSet(), 3000);
  fs.writeFileSync(path.join(env.dir, name), JSON.stringify({ v: 1, requestId: rid(5), createdAt: Date.now(), ttlMs: 15000, viewId: "community" }), "utf8");
  env.emit(name); env.emit("");                                // 重现文件的多次触发全部落在在途窗口
  h.release();
  await until(() => acks(env.dir).length === 1, 3000);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 1, "同 ID 只回一次 ACK");
  assert.equal(h.calls(), 1, "去重表跳过：不二次打开");
  env.mount.deactivate();
});

test("FIX-013 重复事件不重复处理：B 的多次事件（含补扫期间的）只打开并回执一次", async () => {
  const h = makeDeferredMount();
  const env = h.env;
  await env.mount.activate();
  const nameA = writeReq(env.dir, rid(3));
  env.emit(nameA);
  await until(() => h.releaseSet(), 3000);
  const nameB = writeReq(env.dir, rid(4));
  env.emit(nameB); env.emit(nameB); env.emit(nameB); env.emit("");   // 重复触发全落在扫描在途窗口
  h.release();
  await until(() => acks(env.dir).length === 2, 3000);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 2, "A、B 各恰好一份 ACK");
  assert.equal(h.calls(), 2, "B 恰打开一次（重复事件合并进同一标记）");
  env.mount.deactivate();
});

test("FIX-013 过期／非法请求：落在扫描在途窗口 → 被补扫消费删除但不回执、不派发", async () => {
  const h = makeDeferredMount();
  const env = h.env;
  await env.mount.activate();
  const nameA = writeReq(env.dir, rid(6));
  env.emit(nameA);
  await until(() => h.releaseSet(), 3000);
  writeReq(env.dir, rid(7), { createdAt: Date.now() - 16000 });      // 过期
  fs.writeFileSync(path.join(env.dir, "community-req-000000000002-" + rid(8) + ".json"), "{not json", "utf8");   // 坏 JSON
  fs.writeFileSync(path.join(env.dir, "community-req-000000000003-" + rid(9) + ".json"),
    JSON.stringify({ v: 1, requestId: rid(99), createdAt: Date.now(), ttlMs: 15000, viewId: "community" }), "utf8");   // requestId 与文件名不符
  env.emit("");
  h.release();
  await until(() => fs.existsSync(path.join(env.dir, "community-ack-" + rid(6) + ".json")), 3000);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ackIds(env.dir), [rid(6)], "过期／非法一律无回执");
  assert.equal(reqs(env.dir).length, 0, "不合规请求文件被补扫删除（主进程按 timeout 收尾）");
  assert.equal(h.calls(), 1, "不派发");
  env.mount.deactivate();
});

test("FIX-013 停用后不扫描：在途窗口设过标记但已停用 → 批末不补扫；文件留给下一代激活首扫", async () => {
  const h = makeDeferredMount();
  const env = h.env;
  await env.mount.activate();
  const nameA = writeReq(env.dir, rid(10));
  env.emit(nameA);
  await until(() => h.releaseSet(), 3000);
  const nameB = writeReq(env.dir, rid(11));
  env.emit(nameB);                                             // 在途窗口：B 触发置标记
  env.mount.deactivate();                                      // 停用：退订；在途 A 批继续收尾
  h.release();
  await until(() => fs.existsSync(path.join(env.dir, "community-ack-" + rid(10) + ".json")), 3000);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fs.existsSync(path.join(env.dir, "community-ack-" + rid(11) + ".json")), false,
    "停用后批末不补扫（B 无 ACK）");
  assert.deepEqual(reqs(env.dir), [nameB], "B 的文件不删不消费，留给下一代");
  await env.mount.activate();                                  // 再激活：激活首扫兜底
  await until(() => fs.existsSync(path.join(env.dir, "community-ack-" + rid(11) + ".json")), 3000);
  assert.deepEqual({ ok: readAck(env.dir, rid(11)).ok }, { ok: true }, "B 由激活首扫正常打开（不是 disposed）");
  assert.equal(h.calls(), 2, "A、B 各打开一次");
  env.mount.deactivate();
});

test("FIX-013 扫描抛错后 scanning 复位：目录不可读吞错不卡死，恢复后仍可扫", async () => {
  const env = makeMount();
  await env.mount.activate();
  env.deps.runtimeDir = path.join(env.dir, "not-a-dir");       // readdirSync ENOTDIR：外层吞错
  writeReq(env.dir, rid(12));
  env.emit("");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 0, "目录不可读：本批不回执");
  env.deps.runtimeDir = env.dir;                               // 恢复后再次触发：证明 scanning 已复位
  env.emit("");
  await until(() => acks(env.dir).length === 1, 3000);
  assert.equal(env.state.def != null, true, "挂载仍存活");
  env.mount.deactivate();
});
