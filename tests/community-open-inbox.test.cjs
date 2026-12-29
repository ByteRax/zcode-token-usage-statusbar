"use strict";
/* tests/community-open-inbox.test.cjs —— 社区讨论打开链主进程侧（T018）：domain-market-settings.cjs 的 community 专有收件箱。
 * 被测对象：market settings 区块切片直跑（tests/helpers/overlay-extract.cjs 的 getInjectSlice("marketSettings")），
 * 真写真读临时目录；时钟与操作定时器注入假实现（契约 §3.6 超时表全部假时钟，禁止真实 sleep）。
 * 覆盖：受理形状（per-ID 文件名、请求体字段、与单槽零交集）、accepted 回执、同窗归并 superseded、容量 busy 与逐出、
 * 应答校验（v／requestId／枚举）与 opened 回执、应答读走即删、超时、过期应答清扫、启动清理、
 * 窗口不可识别不落盘不回执、既有 viewId 行为不变（白名单仍拒 bogus、market 仍走单槽）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
const { createScope } = require("../main-supervisor.cjs");

const BLOCK = getInjectSlice("marketSettings");
const REQ_RE = /^community-req-(\d{12})-([0-9a-f]{32})\.json$/;
const ACK_RE = /^community-ack-([0-9a-f]{32})\.json$/;
const HEX32 = /^[0-9a-f]{32}$/;
const T0 = 1766800000000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-inbox-"));

/* 假时钟＋假操作定时器：advance(ms) 依到期顺序逐个触发，同刻按登记序。 */
function mkClock() {
  const c = { now: T0, timers: [], seq: 0 };
  c.opTimeout = (fn, ms) => { const id = ++c.seq; c.timers.push({ id, due: c.now + ms, fn, order: id }); return id; };
  c.clearTimeout = (id) => { const i = c.timers.findIndex((t) => t.id === id); if (i >= 0) c.timers.splice(i, 1); };
  c.Date = class FakeDate extends Date {
    constructor(...a) { if (a.length === 0) super(c.now); else super(...a); }
    static now() { return c.now; }
  };
  c.advance = (ms) => {
    const target = c.now + ms;
    for (;;) {
      c.timers.sort((a, b) => a.due - b.due || a.order - b.order);
      const t = c.timers[0];
      if (!t || t.due > target) break;
      c.timers.shift();
      c.now = t.due;
      t.fn();
    }
    c.now = target;
  };
  return c;
}

function makeEnv({ dir, clock, mainState = true, localPage = true, extra = {} } = {}) {
  const deliveries = [];
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Date: clock.Date, process,
    fs, path,
    randomBytes: (n) => require("node:crypto").randomBytes(n),
    setTimeout, clearTimeout: clock.clearTimeout, opTimeout: clock.opTimeout,
    scope: createScope(1, { fs, timers: { setTimeout, clearTimeout, setInterval, clearInterval } }),
    HERE: dir || tmp(),
    LOG: () => { },
    deliverPluginRequest: (_wc, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    pushPluginState: () => { },
    webContents: { getAllWebContents: () => [] },
    isMainWindowState: () => mainState,
    isLocalHostPage: () => localPage,
    ...extra,
  };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK, sandbox, { filename: "domain-market-settings.slice.cjs" });
  const wc = { isDestroyed: () => false, id: 7 };
  return { sandbox, deliveries, wc, dir: sandbox.HERE };
}
const resultsOf = (env, requestId) => env.deliveries.filter((d) => d.requestId === requestId).map((d) => d.result);
const reqFiles = (dir) => fs.readdirSync(dir).filter((n) => REQ_RE.test(n)).sort();
const ackFiles = (dir) => fs.readdirSync(dir).filter((n) => ACK_RE.test(n)).sort();
const writeAck = (dir, requestId, body) => fs.writeFileSync(path.join(dir, "community-ack-" + requestId + ".json"), JSON.stringify(body), "utf8");
const acceptedId = (env, requestId) => { const r = resultsOf(env, requestId)[0]; assert.ok(r && r.ok === true && r.phase === "accepted", "首笔回执应为 accepted"); return r.requestId; };

test("受理：写 per-ID 请求文件（名与体逐字符合契约）、立即回 accepted、不碰单槽", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: "zusage-3-12", viewId: "community" }, env.wc);
  const files = reqFiles(env.dir);
  assert.equal(files.length, 1);
  const m = REQ_RE.exec(files[0]);
  assert.ok(m, "文件名形如 community-req-<12 位>-<32 位十六进制>.json");
  assert.equal(m[1], "000000000001", "seq 从 1 起、12 位零填充");
  assert.ok(HEX32.test(m[2]));
  const body = JSON.parse(fs.readFileSync(path.join(env.dir, files[0]), "utf8"));
  assert.deepEqual(body, { v: 1, requestId: m[2], seq: "000000000001", createdAt: T0, ttlMs: 15000, windowKey: "7",
    overlayRequestId: "zusage-3-12", viewId: "community" });
  const rs = resultsOf(env, "zusage-3-12");
  assert.equal(rs.length, 1, "此刻只有 accepted");
  assert.deepEqual(rs[0], { ok: true, phase: "accepted", requestId: m[2] });
  assert.equal(fs.existsSync(path.join(env.dir, "ext-open-request.json")), false, "社区请求不写单槽");
  assert.equal(fs.readdirSync(env.dir).some((n) => n.indexOf(".community-req.tmp.") === 0), false, "无临时文件残留");
  assert.equal(clock.timers.length, 1, "恰一个等待节拍在册");
});

test("T073 受理·issue 定位：合法正整数写入请求文件并由 accepted 回显；非法类型与其它键一律不进文件（旧形状逐字节不变）", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: "t073-ok", viewId: "community", issue: 1234 }, env.wc);
  let files = reqFiles(env.dir);
  assert.equal(files.length, 1);
  let m = REQ_RE.exec(files[0]);
  let body = JSON.parse(fs.readFileSync(path.join(env.dir, files[0]), "utf8"));
  assert.deepEqual(body, { v: 1, requestId: m[2], seq: "000000000001", createdAt: T0, ttlMs: 15000, windowKey: "7",
    overlayRequestId: "t073-ok", viewId: "community", issue: 1234 }, "合法 issue 原样入文件且不夹带其它键");
  assert.deepEqual(resultsOf(env, "t073-ok")[0], { ok: true, phase: "accepted", requestId: m[2], issue: 1234 }, "accepted 带 issue 回显");
  fs.unlinkSync(path.join(env.dir, files[0]));

  const bad = [0, -5, 1.5, "7", "", null, 2147483648, Number.MAX_SAFE_INTEGER];
  for (let i = 0; i < bad.length; i += 1) {
    const badRid = "t073-bad" + i;
    env.sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: badRid, viewId: "community", issue: bad[i], junk: "x" }, env.wc);
    files = reqFiles(env.dir);
    assert.equal(files.length, 1, "请求照常受理（非法 issue 只是不带字段，不拒绝打开）");
    m = REQ_RE.exec(files[0]);
    body = JSON.parse(fs.readFileSync(path.join(env.dir, files[0]), "utf8"));
    assert.deepEqual(body, { v: 1, requestId: m[2], seq: String(i + 2).padStart(12, "0"), createdAt: T0, ttlMs: 15000, windowKey: "7",
      overlayRequestId: badRid, viewId: "community" }, "非法 issue (" + String(bad[i]) + ") 与 junk 键不进文件，形状与 T073 前逐字节相同");
    assert.deepEqual(resultsOf(env, badRid)[0], { ok: true, phase: "accepted", requestId: m[2] }, "accepted 不带 issue 回显");
    fs.unlinkSync(path.join(env.dir, files[0]));
  }
});

test("seq 单调递增；两窗并发的请求文件互不覆盖", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "a1", viewId: "community" }, env.wc);
  env.sandbox.handleOpenExtViewRequest({ requestId: "b1", viewId: "community" }, { isDestroyed: () => false, id: 9 });
  const names = reqFiles(env.dir);
  assert.equal(names.length, 2);
  assert.equal(REQ_RE.exec(names[0])[1], "000000000001");
  assert.equal(REQ_RE.exec(names[1])[1], "000000000002");
  const bodies = names.map((n) => JSON.parse(fs.readFileSync(path.join(env.dir, n), "utf8")));
  assert.deepEqual(bodies.map((b) => b.windowKey).sort(), ["7", "9"]);
});

test("应答 ok：读到即删、二次回执 opened（含 ready 位）、等待节拍清零", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "r1", viewId: "community" }, env.wc);
  const rid = acceptedId(env, "r1");
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ready: true, ts: T0 });
  clock.advance(100);
  assert.deepEqual(resultsOf(env, "r1"), [{ ok: true, phase: "accepted", requestId: rid }, { ok: true, phase: "opened", ready: true }]);
  assert.equal(ackFiles(env.dir).length, 0, "应答读走即删");
  assert.equal(clock.timers.length, 0, "终态后不再有节拍");
  /* 终态后的迟到应答不再回执 */
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ready: true, ts: T0 });
  clock.advance(20000);
  assert.equal(resultsOf(env, "r1").length, 2, "终态后不再回执");
});

test("应答失败：枚举内错误码原样回执；不在枚举的按没有应答处理", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "r2", viewId: "community" }, env.wc);
  const rid = acceptedId(env, "r2");
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: false, error: "not-a-code", ts: T0 });
  clock.advance(300);
  assert.equal(resultsOf(env, "r2").length, 1, "枚举外错误码不认");
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: false, error: "host-unavailable", ts: T0 });
  clock.advance(100);
  assert.deepEqual(resultsOf(env, "r2")[1], { ok: false, error: "host-unavailable" });
  assert.equal(clock.timers.length, 0);
});

test("应答校验：v 不是 1、requestId 不符、坏 JSON 一律忽略（继续等）", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "r3", viewId: "community" }, env.wc);
  const rid = acceptedId(env, "r3");
  const other = "f".repeat(32);
  writeAck(env.dir, rid, { v: 2, requestId: rid, ok: true, ts: T0 });
  clock.advance(100);
  writeAck(env.dir, other, { v: 1, requestId: other, ok: true, ts: T0 });   // 上一代遗留的错 ID 应答
  clock.advance(100);
  fs.writeFileSync(path.join(env.dir, "community-ack-" + rid + ".json"), "{not json", "utf8");
  clock.advance(100);
  assert.equal(resultsOf(env, "r3").length, 1, "三种畸形应答都不回执");
  assert.equal(clock.timers.length, 1, "仍在等");
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ready: false, ts: T0 });
  clock.advance(100);
  assert.deepEqual(resultsOf(env, "r3")[1], { ok: true, phase: "opened", ready: false });
  assert.ok(ackFiles(env.dir).includes("community-ack-" + other + ".json"), "错 ID 的应答不归本请求删（留给 60 秒清扫）");
});

test("应答校验：文件名正确但体内 requestId 不符 → 忽略（不删文件、不回执）；v 不是 1 或 ok 非布尔的应答同样忽略", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "r3b", viewId: "community" }, env.wc);
  const rid = acceptedId(env, "r3b");
  writeAck(env.dir, rid, { v: 1, requestId: "f".repeat(32), ok: true, ts: T0 });     // 体内 requestId 与文件名不符
  clock.advance(100);
  assert.equal(resultsOf(env, "r3b").length, 1, "体内 requestId 不符的应答不认");
  assert.ok(ackFiles(env.dir).includes("community-ack-" + rid + ".json"), "不合规应答不被本请求删除（留给 60 秒清扫）");
  fs.rmSync(path.join(env.dir, "community-ack-" + rid + ".json"));
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: "yes", ts: T0 });               // ok 非布尔
  clock.advance(100);
  writeAck(env.dir, rid, { v: 2, requestId: rid, ok: true, ts: T0 });                // v 不是 1
  clock.advance(100);
  assert.equal(resultsOf(env, "r3b").length, 1, "形状不合规的应答都不回执");
  assert.equal(clock.timers.length, 1, "仍在等");
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ready: false, ts: T0 });
  clock.advance(100);
  assert.deepEqual(resultsOf(env, "r3b")[1], { ok: true, phase: "opened", ready: false });
});

test("超时：12 秒内无应答 → timeout 终态；到期后到达的应答不再回执", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "r4", viewId: "community" }, env.wc);
  const rid = acceptedId(env, "r4");
  clock.advance(11900);
  assert.equal(resultsOf(env, "r4").length, 1, "12 秒前不回 timeout");
  clock.advance(200);
  assert.deepEqual(resultsOf(env, "r4")[1], { ok: false, error: "timeout" });
  assert.equal(clock.timers.length, 0);
  writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ts: T0 });
  clock.advance(5000);
  assert.equal(resultsOf(env, "r4").length, 2, "迟到应答不翻状态");
});

test("同窗归并：新请求把旧在途置为 superseded（旧等待停掉），两窗互不归并", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "old", viewId: "community" }, env.wc);
  const oldRid = acceptedId(env, "old");
  env.sandbox.handleOpenExtViewRequest({ requestId: "new", viewId: "community" }, { isDestroyed: () => false, id: 9 });
  assert.equal(resultsOf(env, "old").length, 1, "别的窗口的请求不归并本窗");
  env.sandbox.handleOpenExtViewRequest({ requestId: "new2", viewId: "community" }, env.wc);
  assert.deepEqual(resultsOf(env, "old")[1], { ok: false, error: "superseded" });
  assert.equal(clock.timers.length, 2, "旧的等待已停：只剩 new 与 new2 两笔");
  writeAck(env.dir, oldRid, { v: 1, requestId: oldRid, ok: true, ts: T0 });
  clock.advance(100);
  assert.equal(resultsOf(env, "old").length, 2, "被归并的旧请求不再回执");
});

test("容量：满 32 且无可逐出 → busy 不落盘；已过期或已有应答的可逐出", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  const seed = (i, createdAt, withAck) => {
    const rid = i.toString(16).padStart(32, "0");
    const name = "community-req-" + String(i + 100).padStart(12, "0") + "-" + rid + ".json";
    fs.writeFileSync(path.join(env.dir, name), JSON.stringify({ v: 1, requestId: rid, createdAt, ttlMs: 15000 }), "utf8");
    if (withAck) writeAck(env.dir, rid, { v: 1, requestId: rid, ok: true, ts: T0 });
  };
  for (let i = 0; i < 32; i++) seed(i, T0, false);
  env.sandbox.handleOpenExtViewRequest({ requestId: "busy1", viewId: "community" }, env.wc);
  assert.deepEqual(resultsOf(env, "busy1"), [{ ok: false, error: "busy" }]);
  assert.equal(reqFiles(env.dir).length, 32, "busy 不落盘");
  assert.equal(clock.timers.length, 0);
  seed(1, T0 - 16000, false);   // 1 号改为已过期
  writeAck(env.dir, (2).toString(16).padStart(32, "0"), { v: 1, requestId: (2).toString(16).padStart(32, "0"), ok: true, ts: T0 });   // 2 号已有应答
  env.sandbox.handleOpenExtViewRequest({ requestId: "ok1", viewId: "community" }, env.wc);
  const r = resultsOf(env, "ok1")[0];
  assert.ok(r && r.ok === true && r.phase === "accepted", "逐出两条后有余量，受理成功");
  assert.equal(reqFiles(env.dir).length, 31, "32 − 2 逐出 + 1 新写");
});

test("过期应答清扫：处理请求时顺带删 60 秒前的应答，新鲜的保留", () => {
  const clock = mkClock();
  const dir = tmp();
  const oldRid = "a".repeat(32), freshRid = "b".repeat(32);
  writeAck(dir, oldRid, { v: 1, requestId: oldRid, ok: true, ts: T0 });
  fs.utimesSync(path.join(dir, "community-ack-" + oldRid + ".json"), new Date(T0 - 61000), new Date(T0 - 61000));
  writeAck(dir, freshRid, { v: 1, requestId: freshRid, ok: true, ts: T0 });
  const env = makeEnv({ clock, dir });
  env.sandbox.handleOpenExtViewRequest({ requestId: "sw1", viewId: "community" }, env.wc);
  assert.deepEqual(ackFiles(dir), ["community-ack-" + freshRid + ".json"], "过期应答被清扫、新鲜保留");
});

test("激活清理：按各自 TTL 清掉过期的请求与应答、读不出的请求；上一代仍在途的有效文件与无关文件不碰", () => {
  const clock = mkClock();
  const dir = tmp();
  const expiredReq = "1".repeat(16) + "0".repeat(16), freshReq = "2".repeat(16) + "0".repeat(16);
  const brokenReq = "3".repeat(32);
  const writeReqFile = (rid, createdAt) => fs.writeFileSync(path.join(dir, "community-req-000000000001-" + rid + ".json"),
    JSON.stringify({ v: 1, requestId: rid, createdAt, ttlMs: 15000, viewId: "community" }), "utf8");
  writeReqFile(expiredReq, T0 - 16000);                                     // 已过期
  writeReqFile(freshReq, T0);                                               // 上一代在途、仍在有效期
  fs.writeFileSync(path.join(dir, "community-req-000000000002-" + brokenReq + ".json"), "{not json", "utf8");   // 读不出
  const oldAck = "a".repeat(32), freshAck = "b".repeat(32);
  writeAck(dir, oldAck, { v: 1, requestId: oldAck, ok: true, ts: T0 });
  fs.utimesSync(path.join(dir, "community-ack-" + oldAck + ".json"), new Date(T0 - 61000), new Date(T0 - 61000));
  writeAck(dir, freshAck, { v: 1, requestId: freshAck, ok: true, ts: T0 });
  fs.writeFileSync(path.join(dir, "assets-req-000000000009-" + "c".repeat(32) + ".json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "ext-open-request.json"), "{}", "utf8");
  const env = makeEnv({ clock, dir });
  assert.equal(typeof env.sandbox.communityStartupSweep, "function", "清理函数在切片内可调用");
  env.sandbox.communityStartupSweep();
  const left = fs.readdirSync(dir).sort();
  assert.ok(left.includes("community-req-000000000001-" + freshReq + ".json"), "上一代在途的有效请求保留");
  assert.ok(left.includes("community-ack-" + freshAck + ".json"), "新鲜应答保留");
  assert.ok(left.includes("assets-req-000000000009-" + "c".repeat(32) + ".json"), "别的功能的文件不碰");
  assert.ok(left.includes("ext-open-request.json"), "单槽不碰");
  assert.equal(left.includes("community-req-000000000001-" + expiredReq + ".json"), false, "过期请求被清");
  assert.equal(left.includes("community-req-000000000002-" + brokenReq + ".json"), false, "读不出的请求被清");
  assert.equal(left.includes("community-ack-" + oldAck + ".json"), false, "过期应答被清");
  /* 幂等：再跑一次不抛、不再删有效文件 */
  env.sandbox.communityStartupSweep();
  assert.ok(fs.existsSync(path.join(dir, "community-req-000000000001-" + freshReq + ".json")));
  /* 源文件层面：activate() 必须调用清理，且顶层不得有副作用语句（监督核静态守卫） */
  const src = fs.readFileSync(path.join(__dirname, "..", "domain-market-settings.cjs"), "utf8");
  assert.ok(/activate\(\) \{ communityStartupSweep\(\); zuMarketWatchStart\(\); \}/.test(src), "activate() 先清收件箱再起监听");
  assert.equal(/\(function communityStartupSweep\(\)/.test(src), false, "清理不得以顶层 IIFE 形式存在");
});

test("窗口不可识别（已销毁／非主窗口态／非宿主本地页／缺 requestId）：不落盘、不回执", () => {
  for (const kind of ["destroyed", "notMain", "notLocal", "noId"]) {
    const clock = mkClock();
    const env = makeEnv({ clock, mainState: kind !== "notMain", localPage: kind !== "notLocal" });
    const wc = kind === "destroyed" ? { isDestroyed: () => true, id: 7 } : env.wc;
    const req = kind === "noId" ? { viewId: "community" } : { requestId: "x", viewId: "community" };
    env.sandbox.handleOpenExtViewRequest(req, wc);
    assert.equal(env.deliveries.length, 0, kind + "：不回执");
    assert.equal(fs.existsSync(env.dir) ? reqFiles(env.dir).length : 0, 0, kind + "：不落盘");
    assert.equal(clock.timers.length, 0, kind + "：无等待");
  }
});

test("落盘失败 → internal（不回 accepted、不留在途）", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  const realMkdir = fs.mkdirSync;
  env.sandbox.fs = Object.assign(Object.create(fs), { mkdirSync: () => { throw new Error("EACCES"); } });
  void realMkdir;
  env.sandbox.handleOpenExtViewRequest({ requestId: "w1", viewId: "community" }, env.wc);
  assert.deepEqual(resultsOf(env, "w1"), [{ ok: false, error: "internal" }]);
  assert.equal(clock.timers.length, 0);
  /* 下一笔同窗请求不会被幽灵在途归并 */
  env.sandbox.fs = fs;
  env.sandbox.handleOpenExtViewRequest({ requestId: "w2", viewId: "community" }, env.wc);
  const r = resultsOf(env, "w2")[0];
  assert.ok(r && r.phase === "accepted");
});

test("白名单：community 走专有收件箱；bogus 仍 invalid viewId；market 仍走单槽（既有行为不变）", () => {
  const clock = mkClock();
  const env = makeEnv({ clock });
  env.sandbox.handleOpenExtViewRequest({ requestId: "m1", viewId: "market" }, env.wc);
  assert.deepEqual(resultsOf(env, "m1"), [{ ok: true }]);
  assert.equal(reqFiles(env.dir).length, 0);
  assert.ok(fs.existsSync(path.join(env.dir, "ext-open-request.json")), "market 仍写单槽");
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.dir, "ext-open-request.json"), "utf8")).viewId, "market");
  env.sandbox.handleOpenExtViewRequest({ requestId: "b1", viewId: "bogus" }, env.wc);
  assert.deepEqual(resultsOf(env, "b1"), [{ ok: false, error: "invalid viewId" }]);
  assert.equal(clock.timers.length, 0, "既有 viewId 不产生等待");
});

test("静态守卫：域文件含 community 许可、收件箱正则与常量表；不引入 shell/eval/env", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "domain-market-settings.cjs"), "utf8");
  assert.ok(src.indexOf('req.viewId === "community" ? "community"') >= 0, "白名单链上以同样三元链形式追加");
  for (const s of ['/^community-req-(\\d{12})-([0-9a-f]{32})\\.json$/', 'var COMMUNITY_ACK_WAIT_MS = 12000;', 'var COMMUNITY_REQ_MAX = 32;',
    'var COMMUNITY_REQ_TTL_MS = 15000;', 'var COMMUNITY_ACK_POLL_MS = 100;']) assert.ok(src.includes(s), s);
  for (const bad of ["child_process", "shell: true", "eval(", "new Function(", "process.env."]) assert.equal(src.includes(bad), false, bad);
  assert.equal(/elvisc06\/antigravity-context-viewer|#161\b/.test(src), false);
});
