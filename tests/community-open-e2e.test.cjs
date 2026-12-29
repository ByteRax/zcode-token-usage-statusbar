"use strict";
/* tests/community-open-e2e.test.cjs —— 社区讨论打开链双端贯通（T020）：主进程域收件箱（domain-market-settings.cjs 的
 * market settings 区块切片直跑）↔ 运行目录文件族（community-req-*／community-ack-*）↔ 扩展挂载模块
 * （extension-community.cjs 真模块，运行目录与域相同）。
 * 临时目录真写真读；域侧等待节拍用注入的假操作定时器推进（契约 §3.6 超时表零真实 sleep）；扩展侧由测试显式投递
 * 运行目录事件（模拟入口的 fs.watch 转发），应答落盘后推进域侧节拍读到。
 * 按 BRIDGE.md 贯通：请求 → accepted → 扩展 views.open → ACK → opened；错 ID 的旧 ACK、打开异常（宿主错误码透传）、
 * 已有就绪实例（ready 折叠）、同窗归并 superseded、双窗各回各窗、扩展缺席超时与迟到 ACK 不翻状态。
 * 零真实宿主、零网络。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
const { createScope } = require("../main-supervisor.cjs");
const { createCommunityMount } = require(path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-community.cjs"));

const BLOCK = getInjectSlice("marketSettings");
const REQ_RE = /^community-req-(\d{12})-([0-9a-f]{32})\.json$/;
const ACK_RE = /^community-ack-([0-9a-f]{32})\.json$/;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-e2e-"));
/* 等待扩展侧异步落盘：真实短轮询（扩展侧同步写文件，几毫秒内完成） */
const until = async (fn, ms = 4000) => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足");
    await new Promise((r) => setTimeout(r, 5));
  }
};

/* 域侧环境：假时钟（起点取真实 now，随节拍推进；域侧用它算 12 秒等待上限）＋假操作定时器驱动的等待节拍（100ms 一拍）。
 * 扩展侧模块跑在测试进程的真实时钟下：请求 createdAt 取域侧假时钟的起点（≈真实 now），有效期判定两端一致。 */
function makeBridge() {
  const dir = tmp();
  let fakeNow = Date.now();
  const clock = { timers: [], seq: 0 };
  clock.opTimeout = (fn, ms) => { const id = ++clock.seq; clock.timers.push({ id, due: ms, fn, order: id }); return id; };
  clock.clearTimeout = (id) => { const i = clock.timers.findIndex((t) => t.id === id); if (i >= 0) clock.timers.splice(i, 1); };
  /* advance(ms)：按登记序逐拍触发，直到累计推进 ms（每拍 100ms）；假时钟随拍前进 */
  clock.advance = (ms) => {
    let elapsed = 0;
    for (;;) {
      clock.timers.sort((a, b) => a.order - b.order);
      const t = clock.timers[0];
      if (!t || elapsed + t.due > ms) break;
      clock.timers.shift();
      elapsed += t.due;
      fakeNow += t.due;
      t.fn();
    }
  };
  clock.Date = class FakeDate extends Date {
    constructor(...a) { if (a.length === 0) super(fakeNow); else super(...a); }
    static now() { return fakeNow; }
  };
  const deliveries = [];
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Date: clock.Date, process, fs, path,
    randomBytes: (n) => require("node:crypto").randomBytes(n),
    setTimeout, clearTimeout: clock.clearTimeout, opTimeout: clock.opTimeout,
    scope: createScope(1, { fs, timers: { setTimeout, clearTimeout, setInterval, clearInterval } }),
    HERE: dir, LOG: () => { },
    deliverPluginRequest: (wc, requestId, result) => { deliveries.push({ wc: wc.id, requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    pushPluginState: () => { }, webContents: { getAllWebContents: () => [] },
    isMainWindowState: () => true, isLocalHostPage: () => true,
  };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK, sandbox, { filename: "domain-market-settings.slice.cjs" });
  /* 扩展侧：真实挂载模块，运行目录与域相同；事件由测试显式投递（模拟入口的 fs.watch 转发） */
  const listeners = new Set();
  const host = { opens: 0, def: null };
  const ctx = {
    extension: { id: "p", path: __dirname, dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-e2e-data-")) },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { host.def = def; return { dispose() {} }; }, async open() {} },
  };
  const deps = { runtimeDir: dir, onRuntimeDirEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }, openView: async () => { host.opens += 1; } };
  const mount = createCommunityMount(ctx, deps);
  const emit = (name) => { for (const l of [...listeners]) l(name); };
  const wcA = { isDestroyed: () => false, id: 3 };
  const wcB = { isDestroyed: () => false, id: 7 };
  const results = (requestId) => deliveries.filter((d) => d.requestId === requestId).map((d) => d.result);
  const reqFiles = () => fs.readdirSync(dir).filter((n) => REQ_RE.test(n)).sort();
  const ackFiles = () => fs.readdirSync(dir).filter((n) => ACK_RE.test(n)).sort();
  const request = (id, wc) => { sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: id, viewId: "community" }, wc || wcA); return results(id)[0]; };
  /* 推进域侧节拍到该请求的回执数达到 count（上限 130 拍＝13 秒，覆盖 12 秒等待上限） */
  const drain = (id, count) => {
    for (let i = 0; i < 130 && results(id).length < (count || 2); i += 1) clock.advance(100);
  };
  return { dir, clock, sandbox, deliveries, mount, emit, host, deps, ctx, listeners, results, reqFiles, ackFiles, request, drain, wcA, wcB };
}

test("贯通：请求 → accepted → 扩展打开恰一次 → ACK → opened；请求与应答文件清理干净", async () => {
  const b = makeBridge();
  await b.mount.activate();
  const accepted = b.request("ov-1");
  assert.deepEqual(accepted, { ok: true, phase: "accepted", requestId: accepted.requestId }, "首笔回执 accepted");
  const reqName = b.reqFiles()[0];
  assert.ok(REQ_RE.test(reqName));
  const body = JSON.parse(fs.readFileSync(path.join(b.dir, reqName), "utf8"));
  assert.equal(body.requestId, accepted.requestId);
  assert.equal(body.overlayRequestId, "ov-1");
  b.emit(reqName);                                       // 模拟入口的 fs.watch 转发
  await until(() => b.ackFiles().length === 1);          // 扩展已写 ACK
  assert.equal(b.host.opens, 1, "views.open 恰一次");
  assert.equal(b.reqFiles().length, 0, "请求文件被扩展删除");
  const ackName = "community-ack-" + accepted.requestId + ".json";
  assert.deepEqual(b.ackFiles(), [ackName], "ACK 文件名按 requestId 匹配");
  const ack = JSON.parse(fs.readFileSync(path.join(b.dir, ackName), "utf8"));
  assert.equal(ack.v, 1);
  assert.equal(ack.ok, true);
  b.drain("ov-1");
  assert.deepEqual(b.results("ov-1"), [{ ok: true, phase: "accepted", requestId: accepted.requestId }, { ok: true, phase: "opened", ready: false }], "主进程匹配在途记录并二次回执");
  assert.equal(b.ackFiles().length, 0, "ACK 读走即删");
  assert.equal(b.clock.timers.length, 0, "终态后域侧无节拍");
  assert.equal(fs.readdirSync(b.dir).some((n) => n.indexOf(".community-ack.tmp.") === 0), false, "无临时文件残留");
  b.mount.deactivate();
});

test("贯通·已有就绪实例：opened.ready === true（ready 早于 opened 的折叠）", async () => {
  const b = makeBridge();
  await b.mount.activate();
  const view = { onDidClose() {} };
  b.host.def.onDidOpen(view);
  await b.host.def.tools.community_ready.run({ ready: true }, { view });
  b.request("ov-2");
  b.emit("");
  await until(() => b.ackFiles().length === 1);
  b.drain("ov-2");
  assert.deepEqual(b.results("ov-2")[1], { ok: true, phase: "opened", ready: true });
  b.mount.deactivate();
});

test("贯通·打开异常：宿主错误码（host-unavailable）经 ACK 原样回到发起窗口；无码异常兜底 open_failed", async () => {
  const b = makeBridge();
  const failing = Object.assign({}, b.deps, { openView: async () => { const e = new Error("no window"); e.code = "host-unavailable"; throw e; } });
  const mount = createCommunityMount(b.ctx, failing);
  await mount.activate();
  b.request("ov-3");
  b.emit("");
  await until(() => b.ackFiles().length === 1);
  b.drain("ov-3");
  assert.deepEqual(b.results("ov-3")[1], { ok: false, error: "host-unavailable" }, "枚举内的错误码逐字回传");
  mount.deactivate();

  const b2 = makeBridge();
  const mount2 = createCommunityMount(b2.ctx, Object.assign({}, b2.deps, { openView: async () => { throw new Error("boom"); } }));
  await mount2.activate();
  b2.request("ov-4");
  b2.emit("");
  await until(() => b2.ackFiles().length === 1);
  b2.drain("ov-4");
  assert.deepEqual(b2.results("ov-4")[1], { ok: false, error: "open_failed" }, "无码异常兜底 open_failed，异常原文不进回执");
  mount2.deactivate();
});

test("贯通·错 ID 的旧 ACK：主进程不认、继续等；合规 ACK 到达后正常 opened；旧 ACK 不归本请求删", async () => {
  const b = makeBridge();
  await b.mount.activate();
  b.request("ov-5");
  const stale = "e".repeat(32);
  fs.writeFileSync(path.join(b.dir, "community-ack-" + stale + ".json"), JSON.stringify({ v: 1, requestId: stale, ok: true, ts: Date.now() }), "utf8");
  b.clock.advance(300);
  assert.equal(b.results("ov-5").length, 1, "错 ID 的旧 ACK 不认");
  assert.equal(b.reqFiles().length, 1, "仍在等合规 ACK，请求文件保留");
  b.emit("");
  await until(() => b.ackFiles().length === 2);
  b.drain("ov-5");
  assert.equal(b.results("ov-5")[1].phase, "opened");
  assert.deepEqual(b.ackFiles(), ["community-ack-" + stale + ".json"], "只删自己的 ACK，旧 ACK 留给 60 秒清扫");
  b.mount.deactivate();
});

test("贯通·同窗归并：旧请求 superseded，新请求走完全程且不被旧请求的应答误认", async () => {
  const b = makeBridge();
  await b.mount.activate();
  const old = b.request("old");
  const fresh = b.request("new");
  b.clock.advance(100);
  assert.deepEqual(b.results("old")[1], { ok: false, error: "superseded" }, "同窗新请求把旧请求归并");
  assert.equal(b.reqFiles().length, 2, "两份请求文件都在（旧请求的文件由容量清扫回收）");
  b.emit("");
  await until(() => b.ackFiles().length >= 1);
  b.drain("new");
  assert.equal(b.results("new")[1] && b.results("new")[1].phase, "opened");
  assert.equal(b.results("old").length, 2, "被归并的旧请求不再回执");
  assert.notEqual(fresh.requestId, old.requestId);
  b.mount.deactivate();
});

test("贯通·双窗竞争：两窗各发各的请求，应答各回各窗，互不串线", async () => {
  const b = makeBridge();
  await b.mount.activate();
  const a = b.request("win-a", b.wcA);
  const c = b.request("win-b", b.wcB);
  assert.notEqual(a.requestId, c.requestId);
  const bodies = b.reqFiles().map((n) => JSON.parse(fs.readFileSync(path.join(b.dir, n), "utf8")));
  assert.deepEqual(bodies.map((x) => x.windowKey).sort(), ["3", "7"]);
  b.emit("");
  await until(() => b.ackFiles().length === 2);
  assert.equal(b.host.opens, 2);
  b.drain("win-a");
  b.drain("win-b");
  assert.deepEqual(b.deliveries.filter((d) => d.requestId === "win-a").map((d) => d.wc), [3, 3], "A 的回执只回 A 窗");
  assert.deepEqual(b.deliveries.filter((d) => d.requestId === "win-b").map((d) => d.wc), [7, 7], "B 的回执只回 B 窗");
  assert.equal(b.results("win-a")[1].phase, "opened");
  assert.equal(b.results("win-b")[1].phase, "opened");
  b.mount.deactivate();
});

test("贯通·扩展缺席：无 ACK → 域侧 12 秒到期 timeout（终态）；随后迟到的 ACK 不翻状态", async () => {
  const b = makeBridge();            // 不激活扩展
  const accepted = b.request("ov-6");
  b.emit("");                         // 无订阅者：事件落空
  b.clock.advance(11900);
  assert.equal(b.results("ov-6").length, 1, "上限前不回 timeout");
  b.clock.advance(200);
  assert.deepEqual(b.results("ov-6")[1], { ok: false, error: "timeout" });
  assert.equal(b.clock.timers.length, 0, "终态后节拍清零");
  fs.writeFileSync(path.join(b.dir, "community-ack-" + accepted.requestId + ".json"), JSON.stringify({ v: 1, requestId: accepted.requestId, ok: true, ts: Date.now() }), "utf8");
  b.clock.advance(2000);
  assert.equal(b.results("ov-6").length, 2, "迟到 ACK 不翻状态");
});

test("贯通·扩展停用后：订阅已退订，事件不再触发消费，请求按超时收尾", async () => {
  const b = makeBridge();
  await b.mount.activate();
  b.mount.deactivate();
  assert.equal(b.listeners.size, 0, "停用即退订");
  b.request("ov-7");
  b.emit("");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(b.ackFiles().length, 0, "退订后事件不再触发消费");
  assert.equal(b.host.opens, 0);
  b.drain("ov-7");
  assert.deepEqual(b.results("ov-7")[1], { ok: false, error: "timeout" }, "无人消费按超时收尾");
});
