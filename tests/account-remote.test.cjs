'use strict';
/* account-remote.cjs（移动端远控身份桥）单元测试：fail-open 各路径、身份缓存、
 * 状态文件内容（绝不含 JWT）与落盘节流（v547 审查收口：按内容比对，checkedAt 不参与）。
 * accountCore 以最小替身注入，不读真实账号数据目录。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MOD = path.join(__dirname, "..", "account-remote.cjs");

function fixture(t, { settings } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-remote-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = {
    snapshot: null,                    // null → loadSnapshot throw（账号缺失）
    decoded: null,                     // decodeJwt 结果；无 exp 即按官方语义交服务端判过期
    channel: { label: "B号", userId: "u1", zcodeJwt: "hdr.pAY.sig" },
  };
  let snapshotCalls = 0;
  const writes = [];
  const core = {
    DATA_DIR: dir,
    loadSnapshot(id) {
      snapshotCalls++;
      if (id !== "acc1") throw new Error("account not found");
      if (!state.snapshot) throw new Error("snapshot missing");
      return state.snapshot;
    },
    parseJsonText: (text) => JSON.parse(text),
    readChannel: (cred) => cred.channel,
    decodeJwt: () => state.decoded,
    atomicWrite(file, body) { writes.push({ file, body }); fs.writeFileSync(file, body, "utf8"); },
    readJsonFile: (file) => JSON.parse(fs.readFileSync(file, "utf8")),
  };
  delete require.cache[require.resolve(MOD)];
  const mod = require(MOD);
  let cfg = Object.assign({ account_hub_enabled: true, remote_control_enabled: true, remote_control_account_id: "acc1" }, settings);
  mod.init({ readCfg: () => cfg, log: () => {}, core });
  return {
    mod, writes, state,
    snapshotCalls: () => snapshotCalls,
    setState(patch) { Object.assign(state, patch); },
    setCfg(patch) { cfg = Object.assign({}, cfg, patch); },
    statePath: () => path.join(dir, "remote-control-state.json"),
    savedSnap() { state.snapshot = { credentials: JSON.stringify({ channel: state.channel }) }; },
  };
}

/* ---------- fail-open：任何不可用路径都返回 undefined，且不写状态文件 ---------- */

test("remoteLogin fails open before init, when the hub or feature is off, and for the current account", async (t) => {
  delete require.cache[require.resolve(MOD)];
  const bare = require(MOD);
  assert.equal(bare.remoteStatus(), null);    // 未 init：状态投影也是 null
  const h = fixture(t);
  assert.equal(h.mod.remoteStatus(), null);   // 未调用过 remoteLogin：无状态文件
  h.setCfg({ account_hub_enabled: false });
  assert.equal(await h.mod.remoteLogin(), undefined);
  h.setCfg({ account_hub_enabled: true, remote_control_enabled: false });
  assert.equal(await h.mod.remoteLogin(), undefined);
  h.setCfg({ remote_control_enabled: true, remote_control_account_id: "" });
  assert.equal(await h.mod.remoteLogin(), undefined);
  h.setCfg({ remote_control_account_id: "current" });
  assert.equal(await h.mod.remoteLogin(), undefined);
  assert.equal(h.writes.length, 0);
});

/* ---------- 身份判定与状态文件 ---------- */

test("returns the snapshot identity, writes a state file that never contains the JWT", async (t) => {
  const h = fixture(t);
  h.setState({ decoded: { iat: 1700000000 } });
  h.savedSnap();
  assert.deepEqual(await h.mod.remoteLogin(), { userId: "u1", jwt: "hdr.pAY.sig" });
  assert.equal(h.writes.length, 1);
  const body = fs.readFileSync(h.statePath(), "utf8");
  assert.ok(!body.includes("hdr.pAY.sig"), "JWT 不得落盘");
  const parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.label, "B号");
  assert.equal(parsed.issuedAt, 1700000000000);
  assert.deepEqual(Object.keys(h.mod.remoteStatus()), ["ok", "reason", "label", "expiresAt", "issuedAt", "checkedAt"]);
  assert.equal(h.mod.remoteStatus().ok, true);
});

test("expired exp, missing snapshot and missing credentials each fail open with a distinct reason", async (t) => {
  const h = fixture(t);
  h.setState({ decoded: { exp: Math.floor(Date.now() / 1000) - 3600 } });
  h.savedSnap();
  assert.equal(await h.mod.remoteLogin(), undefined);
  assert.equal(JSON.parse(fs.readFileSync(h.statePath(), "utf8")).reason, "jwt_expired");

  const missing = fixture(t);
  assert.equal(await missing.mod.remoteLogin(), undefined);
  assert.equal(JSON.parse(fs.readFileSync(missing.statePath(), "utf8")).reason, "account_missing");

  const noCred = fixture(t);
  noCred.setState({ decoded: { iat: 1 }, channel: { label: "B号" } });
  noCred.savedSnap();
  assert.equal(await noCred.mod.remoteLogin(), undefined);
  assert.equal(JSON.parse(fs.readFileSync(noCred.statePath(), "utf8")).reason, "identity_missing");
});

/* ---------- 缓存与节流 ---------- */

test("identity cache avoids re-decryption within TTL and invalidate clears it", async (t) => {
  const h = fixture(t);
  h.setState({ decoded: { iat: 1700000000 } });
  h.savedSnap();
  assert.ok(await h.mod.remoteLogin());
  assert.ok(await h.mod.remoteLogin());
  assert.equal(h.snapshotCalls(), 1, "TTL 内第二次走缓存，不重读快照");
  h.mod.invalidate();
  assert.ok(await h.mod.remoteLogin());
  assert.equal(h.snapshotCalls(), 2);
});

test("state flush throttles by content on the getLogin hot path; invalidate re-arms one rewrite", async (t) => {
  const h = fixture(t);
  h.setState({ decoded: { iat: 1700000000 } });
  h.savedSnap();
  assert.ok(await h.mod.remoteLogin());
  assert.equal(h.writes.length, 1);
  assert.ok(await h.mod.remoteLogin());   // 缓存命中路径同样过 writeState
  assert.equal(h.writes.length, 1, "内容未变：热路径不重复落盘（v547 节流修复）");
  // 轮换 JWT 后经 invalidate 重算：热身份换成新值，落盘仍只写投影、且只重写这一次
  h.setState({ channel: { label: "B号", userId: "u1", zcodeJwt: "hdr.NEW.sig" } });
  h.savedSnap();   // 快照重捕：凭据序列化随新 JWT 更新
  h.mod.invalidate();
  assert.deepEqual(await h.mod.remoteLogin(), { userId: "u1", jwt: "hdr.NEW.sig" });
  assert.equal(h.writes.length, 2, "失效后重写一次，刷新 checkedAt");
  for (const w of h.writes) assert.ok(!w.body.includes("hdr."), "任何一次落盘都不得含 JWT");
});

/* ---------- 巡检修复（WDA-68/69/70） ---------- */

test("WDA-68/69/70: warms v2 key before decrypting, ensures data dir on write, binds status to accountId, and unlinks on invalidate", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-remote-wda-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const nested = path.join(dir, "fresh-data");   // 尚未创建的数据目录
  let warmed = 0, ensured = 0;
  let warmSeenInLoad = false;
  const core = {
    DATA_DIR: nested,
    async ensureV2KeyWarm() { warmed++; },
    ensureDataDir() { ensured++; fs.mkdirSync(nested, { recursive: true }); },
    loadSnapshot(id) {
      warmSeenInLoad = warmed > 0;
      if (id !== "acc1") throw new Error("missing");
      return { credentials: JSON.stringify({ channel: { label: "B号", userId: "u1", zcodeJwt: "h.p.s" } }) };
    },
    parseJsonText: (text) => JSON.parse(text),
    readChannel: (cred) => cred.channel,
    decodeJwt: () => ({ iat: 1700000000 }),
    atomicWrite(file, body) { fs.writeFileSync(file, body, "utf8"); },
    readJsonFile: (file) => JSON.parse(fs.readFileSync(file, "utf8")),
  };
  delete require.cache[require.resolve(MOD)];
  const mod = require(MOD);
  mod.init({ readCfg: () => ({ account_hub_enabled: true, remote_control_enabled: true, remote_control_account_id: "acc1" }), log: () => {}, core });
  assert.deepEqual(await mod.remoteLogin(), { userId: "u1", jwt: "h.p.s" });
  assert.equal(warmed, 1, "冷启动前先预热 v2 密钥");
  assert.equal(warmSeenInLoad, true, "读快照解密时 v2 密钥已预热");
  assert.equal(ensured, 1, "写状态前确保数据目录就绪");
  assert.equal(mod.remoteStatus("acc1").ok, true);
  assert.deepEqual(Object.keys(mod.remoteStatus("acc1")), ["ok", "reason", "label", "expiresAt", "issuedAt", "checkedAt"]);
  assert.equal(mod.remoteStatus("acc2"), null, "切换目标账号后不误显上一账号状态");
  mod.invalidate();
  assert.equal(fs.existsSync(path.join(nested, "remote-control-state.json")), false, "invalidate 同步移除旧状态文件");
  assert.equal(mod.remoteStatus("acc1"), null);

  // 预热期间若发生 invalidate()：不得再把过时账号写入状态文件或返回旧 JWT
  let releaseWarm;
  core.ensureV2KeyWarm = () => new Promise((res) => { releaseWarm = res; });
  const inFlight = mod.remoteLogin();
  mod.invalidate();
  releaseWarm();
  assert.equal(await inFlight, undefined, "预热期间 invalidate 后本次结果被丢弃");
  assert.equal(fs.existsSync(path.join(nested, "remote-control-state.json")), false, "不把已作废账号写回状态文件");
});

