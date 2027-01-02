"use strict";
/* tests/community-fix/FIX-011.test.cjs —— 就绪回执隔离（A07／FIX-011，契约 §3.2/§3.3/§4.1/§4.3）：
 * opened ACK 的 ready 位只折「与本次打开请求对应的 view 实例」的就绪（open 期间新登记的实例；
 * 复用聚焦时仅在恰有一个存活实例可归属时折叠），禁止拿任意存活实例代答；无法关联＝未确认（false），不是 true。
 * 夹具：临时运行目录真写真读；假宿主 ctx；onRuntimeDirEvent 捕获订阅者；openView 可编程
 * （可模拟宿主 open 期间新登记实例＝新窗新开，或什么都不登记＝复用聚焦）；deferred ready。
 * 全 mock，不碰真实宿主；webContents 归主进程域侧（community-open-e2e.test.cjs 已覆盖按窗回执）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-fix011-"));
const until = async (fn, ms = 15000) => {
  const deadline = Date.now() + ms;
  for (;;) { if (fn()) return; if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足"); await new Promise((r) => setTimeout(r, 10)); }
};
const rid = (i) => i.toString(16).padStart(32, "0");
const acks = (dir) => fs.readdirSync(dir).filter((n) => /^community-ack-[0-9a-f]{32}\.json$/.test(n));
function readAck(dir, requestId) {
  return JSON.parse(fs.readFileSync(path.join(dir, "community-ack-" + requestId + ".json"), "utf8"));
}
function writeReq(dir, requestId) {
  fs.writeFileSync(path.join(dir, "community-req-000000000001-" + requestId + ".json"),
    JSON.stringify({ v: 1, requestId, seq: "000000000001", createdAt: Date.now(), ttlMs: 15000, windowKey: "7", overlayRequestId: "ov-1", viewId: "community" }), "utf8");
}
function makeView() { const v = { onDidClose(fn) { this.close = fn; } }; return v; }

function makeMount(opts) {
  const o = opts || {};
  const dir = o.dir || tmp();
  const listeners = new Set();
  const state = { opens: 0, def: null };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zu-fix011-data-")) },
    log: { info() {}, warn() {}, error() {} },
    views: {
      register(id, def) { state.def = def; return { dispose() {} }; },
      async open() {},
    },
  };
  const deps = {
    runtimeDir: dir,
    onRuntimeDirEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    openView: Object.prototype.hasOwnProperty.call(o, "openView") ? o.openView : (async () => { state.opens += 1; }),
  };
  const mount = createCommunityMount(ctx, deps);
  return { mount, dir, state, deps, emit: (name) => { for (const l of [...listeners]) l(name); } };
}
/* 打开一个 view 实例并（可选）就绪登记 */
async function openAndReady(env, view) {
  env.state.def.onDidOpen(view);
  if (view) await env.state.def.tools.community_ready.run({ ready: true }, { view });
}

test("FIX-011 双窗缺陷：窗 A 已 ready、窗 B 新开（open 期间新实例登记）→ B 的 ACK ready 不得误报 true", async () => {
  const viewB = makeView();
  const env = makeMount({ openView: async () => { env.state.def.onDidOpen(viewB); } });   // 宿主为窗 B 新建实例
  await env.mount.activate();
  await openAndReady(env, makeView());                       // 窗 A：已打开、已 community_ready
  writeReq(env.dir, rid(1));                                 // 窗 B 的打开请求
  env.emit("community-req-000000000001-" + rid(1) + ".json");
  await until(() => acks(env.dir).length === 1);
  const ack = readAck(env.dir, rid(1));
  assert.deepEqual({ ok: ack.ok, ready: ack.ready }, { ok: true, ready: false },
    "B 的实例未就绪：ready 必须是 false（修复前 anyReady 拿窗 A 代答成 true）");
  assert.equal(typeof ack.ready, "boolean", "ACK ready 保持布尔（主进程与旧桥形状不变）");
  env.mount.deactivate();
});

test("FIX-011 open 挂起期间目标实例 ready 早到（先于 open resolve）→ ACK ready:true（目标归属，非代答）", async () => {
  let release = null;
  const env = makeMount({ openView: () => new Promise((r) => { release = r; }) });
  await env.mount.activate();
  writeReq(env.dir, rid(2));
  env.emit("community-req-000000000001-" + rid(2) + ".json");
  await until(() => typeof release === "function");
  const view = makeView();
  await openAndReady(env, view);                             // open 在途：目标实例先就绪
  release();
  await until(() => acks(env.dir).length === 1);
  assert.deepEqual({ ok: readAck(env.dir, rid(2)).ok, ready: readAck(env.dir, rid(2)).ready }, { ok: true, ready: true },
    "open 期间登记的新实例就绪＝本次请求的目标就绪");
  env.mount.deactivate();
});

test("FIX-011 复用聚焦（无新实例）且恰一个就绪实例 → ready:true（契约例 6a：ready 早于 opened 的折叠保持）", async () => {
  const env = makeMount();
  await env.mount.activate();
  await openAndReady(env, makeView());                       // 已停放并就绪的旧实例
  writeReq(env.dir, rid(3));
  env.emit("");                                              // 复用聚焦：openView 不登记新实例
  await until(() => acks(env.dir).length === 1);
  assert.deepEqual({ ok: readAck(env.dir, rid(3)).ok, ready: readAck(env.dir, rid(3)).ready }, { ok: true, ready: true });
  env.mount.deactivate();
});

test("FIX-011 无法关联＝unknown 不代答：A ready、B 存活未 ready，无新实例的聚焦请求 → ready:false", async () => {
  const env = makeMount();
  await env.mount.activate();
  await openAndReady(env, makeView());                       // 窗 A ready
  env.state.def.onDidOpen(makeView());                       // 窗 B 已打开、未 ready
  writeReq(env.dir, rid(4));
  env.emit("");                                              // 无法判断聚焦落在哪一窗
  await until(() => acks(env.dir).length === 1);
  assert.equal(readAck(env.dir, rid(4)).ready, false, "两个存活实例时无法归属：明确未确认，禁止拿窗 A 代答");
  env.mount.deactivate();
});

test("FIX-011 ready 晚到不回改已发出的 ACK；晚到 ready 也不产生第二份／错误 ACK", async () => {
  const env = makeMount();
  await env.mount.activate();
  writeReq(env.dir, rid(5));
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  assert.equal(readAck(env.dir, rid(5)).ready, false, "纯新开时序：ACK 先以 ready:false 发出");
  await openAndReady(env, makeView());                       // ACK 落盘后 ready 才到
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 1, "不产生第二份 ACK");
  assert.equal(readAck(env.dir, rid(5)).ready, false, "已发出的回执不被迟到 ready 改写（§4.3）");
  env.mount.deactivate();
});

test("FIX-011 关闭重开：旧实例的 ready 不跟随到新实例；新实例就绪后复用聚焦恢复 ready:true", async () => {
  const viewA2 = makeView();
  const env = makeMount({ openView: async () => { env.state.def.onDidOpen(viewA2); } });
  await env.mount.activate();
  const viewA1 = makeView();
  await openAndReady(env, viewA1);
  viewA1.close();                                            // 关标签 → dispose → 注销登记
  writeReq(env.dir, rid(6));
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  assert.equal(readAck(env.dir, rid(6)).ready, false, "重开的新实例未就绪：不继承旧实例的 ready");
  await env.state.def.tools.community_ready.run({ ready: true }, { view: viewA2 });
  writeReq(env.dir, rid(7));
  env.emit("");
  await until(() => acks(env.dir).length === 2);
  assert.equal(readAck(env.dir, rid(7)).ready, true, "新实例就绪后（复用聚焦、恰一个实例）恢复折叠 ready:true");
  env.mount.deactivate();
});

test("FIX-011 重复聚焦：单就绪实例连发两次请求各回 ready:true，打开调用照常逐次发生", async () => {
  const env = makeMount();
  await env.mount.activate();
  await openAndReady(env, makeView());
  for (const id of [rid(8), rid(9)]) {
    writeReq(env.dir, id);
    env.emit("");
    await until(() => acks(env.dir).length >= 1 && fs.existsSync(path.join(env.dir, "community-ack-" + id + ".json")));
    assert.deepEqual({ ok: readAck(env.dir, id).ok, ready: readAck(env.dir, id).ready }, { ok: true, ready: true });
  }
  assert.equal(env.state.opens, 2, "打开语义不变：每次请求都 views.open（复用聚焦由宿主决定）");
  env.mount.deactivate();
});

test("FIX-011 超时／过期请求：不派发、不回执（ready 语义不参与）", async () => {
  const env = makeMount();
  await env.mount.activate();
  await openAndReady(env, makeView());                       // 即便有就绪实例，过期请求也不回执
  fs.writeFileSync(path.join(env.dir, "community-req-000000000001-" + rid(10) + ".json"),
    JSON.stringify({ v: 1, requestId: rid(10), createdAt: Date.now() - 16000, ttlMs: 15000, viewId: "community" }), "utf8");
  env.emit("");
  await until(() => fs.readdirSync(env.dir).filter((n) => /^community-req-/.test(n)).length === 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 0, "过期请求无 ACK：就绪位不改变超时收尾语义");
  env.mount.deactivate();
});

test("FIX-011 旧桥兼容：无 view 上下文的 community_ready 不改变归属；旧形状请求（仅必需键）ACK 形状不变", async () => {
  const env = makeMount();
  await env.mount.activate();
  env.state.def.onDidOpen(makeView());
  const res = await env.state.def.tools.community_ready.run({ ready: true }, {});   // 旧宿主：call 无 view
  assert.equal(res.ok, true, "无实例上下文仍结构化回 ok（不抛）");
  fs.writeFileSync(path.join(env.dir, "community-req-000000000001-" + rid(11) + ".json"),
    JSON.stringify({ v: 1, requestId: rid(11), createdAt: Date.now(), ttlMs: 15000, viewId: "community" }), "utf8");   // 旧桥：无 windowKey／overlayRequestId
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  const ack = readAck(env.dir, rid(11));
  assert.deepEqual({ v: ack.v, ok: ack.ok, ready: ack.ready }, { v: 1, ok: true, ready: false },
    "无 view 上下文的 ready 不计入任何实例：ACK ready:false、形状不变");
  assert.deepEqual(Object.keys(ack).sort(), ["ok", "ready", "requestId", "ts", "v"], "ACK 键集不变");
  env.mount.deactivate();
});

test("FIX-011 失败路径：open 抛错 → ok:false、ready:false；ready 位严格跟随 ok 的布尔转换", async () => {
  const env = makeMount({ openView: async () => { throw new Error("boom"); } });
  await env.mount.activate();
  await openAndReady(env, makeView());                       // 即便存在就绪实例，失败 ACK 也不带 ready
  writeReq(env.dir, rid(12));
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  const ack = readAck(env.dir, rid(12));
  assert.deepEqual({ ok: ack.ok, ready: ack.ready, error: ack.error }, { ok: false, ready: false, error: "open_failed" });
  env.mount.deactivate();
});
