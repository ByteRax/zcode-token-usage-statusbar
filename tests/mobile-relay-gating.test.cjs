/* mobile-relay 门控和配置握手：显示项由同一桌面 overlay 消费，主进程只投影原始统计。
 * spawnProc 替身模拟常驻查询，不访问真实数据库。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createMobileRelay } = require('../mobile-relay.cjs');

function decodeEventFireJson(frame) {
  const b = frame.buffer;
  let i = 1;
  const readVQL = () => { let v = 0, sh = 0; for (;;) { const byte = b[i++]; v |= (byte & 0x7f) << sh; if (!(byte & 0x80)) return v >>> 0; sh += 7; } };
  const n = readVQL();
  for (let k = 0; k < n; k++) { i++; readVQL(); }
  assert.equal(b[i++], 5, "帧体是 Object(JSON)");
  const len = readVQL();
  return JSON.parse(b.toString("utf8", i, i + len));
}

const CANNED = JSON.stringify({
  today: { total: 100, turns: 2, requests: 3 },
  recent: [{
    sid: "sess_x", title: "t", total: 90, turns: 2, requests: 3, tool_calls: 7,
    avg_tps: 40, last: { tps: 55 }, last_turn: { total: 1000, requests: 1 },
    project: { total: 500, sessions: 1, requests: 9 },
    sub: { total: 2000, requests: 2 },
    tools: { errors: 1 },
  }],
});

function makeRelay(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-gate-"));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const sent = [];
  let stdoutCb = null;
  const proc = {
    stdin: { writable: true, on: () => { }, write: () => { setImmediate(() => { if (stdoutCb) stdoutCb(Buffer.from(CANNED + "\n", "utf8")); }); } },
    stdout: { on: (ev, cb) => { if (ev === "data") stdoutCb = cb; } },
    stderr: { on: () => { } }, on: () => { }, kill: () => { },
  };
  const bridge = { p: { send: (f) => sent.push(decodeEventFireJson(f)) }, b: { readyAnnounced: true } };
  bridge.b.relayProtocol = { protocol: bridge.p };
  globalThis.__zusageRelayStash = [bridge];
  function uplink(frame) { globalThis.__zusageRelayUplinkQueue = [{ frame, b: bridge.b, relay: bridge.b.relayProtocol }]; }
  const relay = createMobileRelay(Object.assign({ strictOptIn: true, isEnabled: () => true, diagPath: path.join(dir, 'diag.json'), spawnProc: () => proc }, opts || {}));
  t.after(() => {
    relay.dispose();
    delete globalThis.__zusageRelayStash;
    delete globalThis.__zusageRelayUplinkQueue;
  });
  return { relay, sent, uplink };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("门控：未收到手机配置时不查库不推送（仅建通道不推）", async (t) => {
  const { relay, sent, uplink } = makeRelay(t);
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(150);
  assert.equal(relay.status().clientReady, false);
  assert.equal(relay.status().queryRuns, 0, "无配置：零查询");
  assert.equal(sent.length, 0, "无配置：零推送");
});

test("门控：收到配置后开始推送，且下行帧带 zuUpCap/cfgGen 握手字段", async (t) => {
  const { relay, sent, uplink } = makeRelay(t);
  uplink({ zuUp: 2, zuCfg: { gen: 1, prefs: { show: "{}" } } });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(200);
  assert.equal(relay.status().clientReady, true);
  assert.ok(sent.length >= 1, "有配置：推送");
  const body = sent[0];
  assert.equal(body.zuUpCap, 2);
  assert.equal(body.cfgGen, 1);
});

test("限频与桌面同源：默认 1500ms（activity_min_ms），可由 options 注入", async (t) => {
  // 注入 300ms 下限值：两次 pump 间隔 <300 只查一次
  const fast = makeRelay(t, { minIntervalMs: 300 });
  fast.uplink({ zuUp: 2, zuCfg: { gen: 1, prefs: { show: "{}" } } });
  fast.relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(150);
  const n1 = fast.relay.status().queryRuns;
  fast.relay.pump(); fast.relay.pump();
  await wait(80);
  assert.equal(fast.relay.status().queryRuns, n1, "300ms 窗口内不重复查询");
  await wait(500);
  assert.ok(fast.relay.status().queryRuns > n1, "窗口过后补拍执行");
});

test("限频 getter 热生效：改配置后下一拍即用新值（无需重建）", async (t) => {
  let limit = 2000;
  const { relay, uplink } = makeRelay(t, { getMinIntervalMs: () => limit });
  uplink({ zuUp: 2, zuCfg: { gen: 1, prefs: { show: "{}" } } });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(120);
  const n1 = relay.status().queryRuns;
  relay.pump();
  await wait(60);
  assert.equal(relay.status().queryRuns, n1, "2s 限频内不查");
  limit = 300;               // 用户改 config.json → getter 读新值
  relay.pump();
  await wait(400);
  assert.ok(relay.status().queryRuns > n1, "改小限频后补拍即生效");
});

test("事件驱动：pump() 即对账（DB 写入触发路径），节流内补拍", async (t) => {
  const { relay, uplink } = makeRelay(t, { minIntervalMs: 300 });
  uplink({ zuUp: 2, zuCfg: { gen: 1, prefs: { show: "{}" } } });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(150);
  const n1 = relay.status().queryRuns;
  // 立即连发两次 pump：1s 节流内只应再查一次（补拍），不会每次 pump 都查
  relay.pump(); relay.pump();
  await wait(600);
  const n2 = relay.status().queryRuns;
  assert.ok(n2 === n1 + 1, `节流窗口内补拍一次（实际 ${n1} → ${n2}）`);
});

test("显示项交给桌面 overlay，投影不再发送第二套 chips", async (t) => {
  const { relay, sent, uplink } = makeRelay(t);
  uplink({
    zuUp: 2,
    zuCfg: { gen: 1, prefs: { show: JSON.stringify({ turn: 0, win: 0, today: 1, proj: 0, sub: 0, tools: 0 }) } },
  });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(200);
  const body = sent.find((b) => b.snap);
  assert.ok(body, "有受限快照");
  assert.equal(body.chips, undefined);
  assert.equal(body.snap.session.total, 90);
  assert.equal(body.snap.session.tool_calls, 7);
  assert.equal(body.snap.today.total, 100);
});

test("损坏显示配置不影响受限统计快照和能力回执", async (t) => {
  const { relay, sent, uplink } = makeRelay(t);
  uplink({ zuUp: 2, zuCfg: { gen: 1, prefs: { show: "{broken" } } });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(200);
  const body = sent.find((b) => b.snap);
  assert.ok(body);
  assert.equal(body.snap.session.last_turn.total, 1000);
  assert.equal(body.snap.session.tool_calls, 7);
  assert.equal(body.cfgGen, 1);
});

test("gen 幂等：旧 gen 的配置帧不覆盖新配置", async (t) => {
  const { relay, uplink } = makeRelay(t);
  uplink({ zuUp: 2, zuCfg: { gen: 5, prefs: { show: "{}" } } });
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  await wait(150);
  assert.equal(relay.status().clientCfgGen, 5);
  uplink({ zuUp: 2, zuCfg: { gen: 3, prefs: { show: '{"turn":0}' } } });
  relay.pump();
  await wait(120);
  assert.equal(relay.status().clientCfgGen, 5, "旧 gen 忽略");
});

/* F-01 规则 29（specs/perf-lag-reduction.md）：mobile_relay.enabled 不是显式 true（缺省关）时
 * mobile-relay.cjs 不注册任何定时器/心跳、不派生常驻 Python；启用边沿才登记四个节拍，关闭即全部
 * 注销。关闭态仍同步装一次上行安全拦截（zuUp 帧被拦截并吞掉，属安全门，不属节拍）。 */
test("门控：关闭态零定时器零派生；启用边沿登记节拍、关闭即全部注销", async (t) => {
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  const live = new Set(), spawned = [];
  let enabled = false;
  globalThis.setInterval = (fn, ms) => { const id = { ms }; live.add(id); return id; };
  globalThis.clearInterval = (id) => { live.delete(id); };
  const bridge = { p: { send: () => { } }, b: { readyAnnounced: true } };
  bridge.b.relayProtocol = { protocol: bridge.p, acceptPayload() { return "original"; } };
  globalThis.__zusageRelayStash = [bridge];
  const relay = createMobileRelay({ strictOptIn: true, isEnabled: () => enabled,
    spawnProc: () => { spawned.push(1); return { stdin: { on() {}, write() {} }, stdout: { on() {} }, stderr: { on() {} }, on() {}, kill() {} }; } });
  t.after(() => {
    relay.dispose();
    globalThis.setInterval = realSet; globalThis.clearInterval = realClear;
    delete globalThis.__zusageRelayStash; delete globalThis.__zusageRelayUplinkQueue;
  });
  assert.equal(live.size, 0, "创建于关闭态：不注册任何 interval（改前：1s / 2.5s / 10s / 30s 四个常驻）");
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  relay.pump();
  relay.disable();
  assert.equal(live.size, 0);
  assert.equal(spawned.length, 0, "关闭态不派生常驻/一次性 Python");
  /* 关闭态的上行安全拦截仍在：zuUp 帧被吞掉、不入队、不交给宿主 */
  const relayProtocol = bridge.b.relayProtocol;
  assert.equal(typeof relayProtocol.acceptPayload, "function", "关闭态也装了上行拦截");
  assert.equal(relayProtocol.__zusageUplinkDispatcherV2, relayProtocol.acceptPayload);
  assert.equal(relayProtocol.acceptPayload({ zuUp: 2, zuCfg: { gen: 1 } }), true);
  assert.equal((globalThis.__zusageRelayUplinkQueue || []).length, 0, "关闭态不应用也不排队");
  /* 启用边沿：任一入口（这里是目标发现 push）观察到开启即登记节拍 */
  enabled = true;
  relay.push({ zm: 1, ts: Date.now(), target: { taskId: "sess_x", workspaceIdentity: "" } });
  assert.deepEqual([...live].map((x) => x.ms).sort((a, b) => a - b), [1000, 2500, 10000, 30000], "启用边沿登记四个节拍");
  relay.pump();
  assert.equal(live.size, 4, "重复入口不重复登记");
  enabled = false;
  relay.pump();
  assert.equal(live.size, 0, "关闭即全部注销");
  assert.equal(spawned.length, 0, "未收到页面配置的门控下始终不派生");
  enabled = true;
  relay.pump();
  assert.equal(live.size, 4, "再次开启重新登记");
  relay.dispose();
  assert.equal(live.size, 0, "dispose 后零定时器");
});
