'use strict';
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

function identity(provider, userId, fields = {}) {
  return JSON.stringify({ "oauth:active_provider": provider,
    [`oauth:${provider}:user_info`]: JSON.stringify({ user_id: userId }),
    ...(provider !== "bigmodel" ? { zcodejwttoken: "fixture-session" } : {}), ...fields });
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-test-"));
  const home = path.join(root, "desktop");
  const moved = path.join(root, "moved");
  const hostSettings = path.join(home, ".zcode", "v2", "setting.json");
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: path.join(root, "ignored"), ZUSAGE_ACCOUNTS_DIR: path.join(root, "accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  for (const dir of [path.dirname(hostSettings), path.join(moved, ".zcode", "v2")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  const oldCred = path.join(path.dirname(hostSettings), "credentials.json");
  fs.writeFileSync(oldCred, "{}");
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const m of modules) delete require.cache[require.resolve(m)];
    fs.rmSync(root, { recursive: true, force: true });
  });
  const [core, quota] = modules.map((m) => require(m));
  return { core, quota, oldCred, hostSettings, moved };
}

test("migrated accounts save without config, use full namespaced identity, and update legacy snapshots", (t) => {
  const { core, oldCred, moved } = fixture(t);
  const signIn = (provider, id, fields) => fs.writeFileSync(core.CREDENTIALS_FILE, identity(provider, id, fields));
  assert.equal(core.CREDENTIALS_FILE, path.join(moved, ".zcode", "v2", "credentials.json"));
  signIn("bigmodel", "12345678-first");
  assert.equal(fs.existsSync(core.CONFIG_FILE), false);
  core.ensureDataDir();
  fs.mkdirSync(core.STORE_DIR, { recursive: true, mode: 0o755 });
  fs.writeFileSync(core.metaPath("12345678"), JSON.stringify({ id: "12345678", label: "原备注", note: "保留" }), { mode: 0o644 });
  fs.writeFileSync(core.snapPath("12345678"), JSON.stringify({ credentials: identity("bigmodel", "12345678-first") }));
  const first = core.captureSnapshot();
  assert.deepEqual(first, { id: "12345678", updated: true, label: "原备注" });
  assert.equal(core.accountMeta(first.id).note, "保留");
  signIn("bigmodel", "12345678-second");
  const second = core.captureSnapshot();
  signIn("zai", "12345678-second");
  const third = core.captureSnapshot();
  assert.equal(new Set([first.id, second.id, third.id]).size, 3);
  assert.equal(core.listAccounts().length, 3);
  fs.writeFileSync(core.CREDENTIALS_FILE, JSON.stringify({ "oauth:active_provider": "bigmodel" }));
  assert.equal(core.currentAccount(), null);
  assert.throws(() => core.captureSnapshot(), /无法确认/);
  assert.equal(fs.readFileSync(oldCred, "utf8"), "{}");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(core.STORE_DIR).mode & 0o777, 0o700);
    assert.equal(fs.statSync(core.metaPath(first.id)).mode & 0o777, 0o600);
  }
});

test("incomplete snapshots can be retried and failed deletion keeps a recoverable entry", (t) => {
  const { core } = fixture(t);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const { id } = core.captureSnapshot({ label: "keep" });
  fs.unlinkSync(core.snapPath(id));
  assert.equal(core.listAccounts()[0].complete, false);
  assert.equal(core.captureSnapshot().id, id);
  assert.equal(core.accountMeta(id).label, "keep");
  fs.unlinkSync(core.metaPath(id));
  assert.equal(core.listAccounts()[0].id, id);
  assert.equal(core.captureSnapshot().id, id);
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, "unlinkSync", (file) => {
    if (file === core.snapPath(id)) throw new Error("fixture: permission denied");
    return unlink(file);
  });
  assert.throws(() => core.removeSnapshot(id), /无法删除/);
  assert.equal(core.listAccounts()[0].complete, true);
  mock.mock.restore();
  assert.equal(core.removeSnapshot(id), true);
  assert.equal(core.listAccounts().length, 0);
});

test("expired and incomplete account snapshots cannot replace current login", (t) => {
  const { core } = fixture(t);
  const original = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, original);
  const expired = "header." + Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url") + ".tail";
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai", "second", { zcodejwttoken: expired }) }), /已过期/);
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai_cn", "second", { zcodejwttoken: "" }) }), /缺少登录凭据/);
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), original);
  assert.equal(core.hasLastBackup(), false);
});

test("switch and rollback keep host config, family and private permissions even after a failed write", (t) => {
  const { core, hostSettings } = fixture(t);
  const previous = identity("bigmodel", "first");
  const target = identity("zai", "second");
  const oldSnapshot = identity("zai", "second", { "ssh:worktree": "discard-stale", "ssh:unrelated": "do-not-add" });
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first", { "ssh:worktree": "keep-current" }), { mode: 0o600 });
  const config = '{"provider":{"custom":{"enabled":true}}}';
  fs.writeFileSync(core.CONFIG_FILE, config);
  core.switchSnapshot({ credentials: oldSnapshot, config: "{}" });
  assert.equal(core.currentAccount().userId, "second");
  assert.equal(core.readLastBackup().credentials, previous);
  assert.equal(JSON.parse(fs.readFileSync(core.CREDENTIALS_FILE))["ssh:worktree"], "keep-current");
  assert.equal(JSON.parse(fs.readFileSync(core.CREDENTIALS_FILE))["ssh:unrelated"], undefined);
  assert.equal(JSON.parse(fs.readFileSync(hostSettings)).providerFamilyDomain, "zai");
  core.switchSnapshot(core.readLastBackup());
  assert.equal(core.currentAccount().userId, "first");
  assert.equal(core.readLastBackup().credentials, target);
  assert.equal(JSON.parse(fs.readFileSync(hostSettings)).providerFamilyDomain, "bigmodel");
  assert.equal(JSON.parse(fs.readFileSync(hostSettings)).other, 123);
  assert.equal(fs.readFileSync(core.CONFIG_FILE, "utf8"), config);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === hostSettings) throw new Error("fixture: blocked settings write");
    return rename(from, to);
  });
  assert.throws(() => core.switchSnapshot({ credentials: target }), /原登录态已保留/);
  mock.mock.restore();
  assert.equal(core.currentAccount().userId, "first");
  assert.equal(core.readLastBackup().credentials, target);
  const realBackup = path.join(core.BACKUP_DIR, "snapshot.json");
  const blocker = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === realBackup) throw new Error("fixture: blocked backup write");
    return rename(from, to);
  });
  assert.throws(() => core.switchSnapshot({ credentials: target }), /原登录态已保留/);
  blocker.mock.restore();
  assert.equal(core.currentAccount().userId, "first");
  assert.throws(() => core.switchSnapshot({ credentials: target }, () => { throw new Error("fixture: relaunch failed"); }), /原登录态已保留/);
  assert.equal(core.currentAccount().userId, "first");
  assert.equal(core.readLastBackup().credentials, target);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(core.CREDENTIALS_FILE).mode & 0o777, 0o600);
    assert.equal(fs.statSync(realBackup).mode & 0o777, 0o600);
  }
});

test("failure to restore keeps the original credentials available in the latest backup", (t) => {
  const { core, hostSettings } = fixture(t);
  const initial = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, initial);
  const rename = fs.renameSync;
  let credsWrites = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === hostSettings || (to === core.CREDENTIALS_FILE && ++credsWrites === 2)) throw new Error("fixture: permission lost");
    return rename(from, to);
  });
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai", "second") }), /自动恢复未完成/);
  assert.equal(core.readLastBackup().credentials, initial);
});

test("changing the data location in the running host blocks switching before touching files", (t) => {
  const { core, hostSettings, moved } = fixture(t);
  const before = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, before);
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: path.join(moved, "another-base") }));
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai", "second") }), /先完成迁移重启/);
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), before);
  assert.equal(fs.existsSync(core.BACKUP_DIR), false);
});

test("an empty logged-out host can use a snapshot without advertising an empty rollback", (t) => {
  const { core } = fixture(t);
  assert.equal(fs.existsSync(core.CREDENTIALS_FILE), false);
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai", "second") }, () => { throw new Error("restart failure"); }), /已保留/);
  assert.equal(fs.existsSync(core.CREDENTIALS_FILE), false);
  core.switchSnapshot({ credentials: identity("zai", "second") });
  assert.equal(core.currentAccount().userId, "second");
  assert.equal(core.hasLastBackup(), false);
});

test("JWT identities cannot share a token, and backoff retains an owned config key", async (t) => {
  const { core, quota } = fixture(t);
  const channelFor = (user) => core.readChannel({ "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "a." + Buffer.from(JSON.stringify({ user_id: user })).toString("base64url") + ".b" });
  const first = channelFor("a");
  const second = channelFor("b");
  const id = "a".repeat(32);
  const key = id + "." + "b".repeat(16);
  const now = Date.now();
  core.rememberToken(core.planKeyOf(first), first, { keyId: id, expiresAt: now + 3600000, accessToken: "first-only" });
  core.writeTokenCache({ ...core.readTokenCache(), __current__: { token: "legacy-shared", expiresAt: now + 3600000 } });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline fixture"); });
  assert.equal((await quota.resolveQueryCredential({ channel: first })).authorization, "first-only");
  assert.equal((await quota.resolveQueryCredential({ channel: second })).ok, false);
  assert.equal((await quota.resolveQueryCredential({ channel: core.readChannel({ "oauth:active_provider": "bigmodel" }) })).ok, false);
  core.writeTokenCache({ [core.planKeyOf(first)]: { keyId: id, lastError: "login_expired", lastTriedAt: now } });
  const config = { provider: { unrelated: { options: { apiKey: "f".repeat(32) + "." + "z".repeat(16) } }, owned: { options: { apiKey: key } } } };
  const result = await quota.resolveQueryCredential({ channel: first, config });
  assert.equal(result.authorization, key);
  assert.equal(result.via, "config-key");
});

test("manual verification requires project ownership before querying with a new key", async (t) => {
  const { core, quota } = fixture(t);
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "a", { "oauth:bigmodel:access_token": "fixture-login" })));
  const ownId = "a".repeat(32);
  const foreignId = "b".repeat(32);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    seen.push({ url, auth: request.headers.authorization });
    const data = url.endsWith("/getCustomerInfo") ? { organizations: [{ organizationId: "org", projects: [{ projectId: "project" }] }] }
      : url.endsWith("/api_keys") ? [{ apiKey: ownId }] : { level: "Pro" };
    return { ok: true, text: async () => JSON.stringify({ code: 0, data }) };
  });
  await assert.rejects(quota.verifyManualKey(channel, foreignId + "." + "c".repeat(16)), /归属|属于/);
  assert.equal(seen.length, 2);
  const ownedKey = ownId + "." + "d".repeat(16);
  assert.equal((await quota.verifyManualKey(channel, ownedKey)).level, "Pro");
  assert.equal(seen.at(-1).auth, ownedKey);
});

function mainFixture(t) {
  const paths = fixture(t);
  const { core, quota } = paths;
  const loader = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
  const start = loader.indexOf("let ahPendingSwitch =");
  const end = loader.indexOf("/* 套餐额度开关", start);
  assert.ok(start >= 0 && end > start);
  const messages = [];
  const timers = new Map();
  let timerSeq = 0;
  let settings = { account_hub_enabled: false, account_hub_refresh_minutes: 1 };
  const app = new EventEmitter();
  app.relaunch = t.mock.fn();
  const dialog = { showMessageBoxSync: () => 0 };
  const ctx = vm.createContext({
    accountCore: core, accountQuota: quota, app, dialog, pluginUpdater: null, LOG() {}, queueMicrotask, AbortController,
    webContents: { getAllWebContents: () => [] }, BrowserWindow: { getAllWindows: () => [] },
    readCfgCached: () => settings, pendingAsarPath: () => null,
    deliverPluginRequest: (_wc, requestId, result) => { messages.push({ requestId, ...result }); return Promise.resolve(true); },
    setTimeout: (fn, ms) => { timers.set(++timerSeq, { fn, ms }); return timerSeq; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(loader.slice(start, end) +
    '\napp.on("quit", (_event, exitCode) => ahApplyPendingSwitch(exitCode));', ctx);
  return { ...paths, app, dialog, messages, timers, eval: (script) => vm.runInContext(script, ctx),
    setEnabled: (enabled) => { settings = { ...settings, account_hub_enabled: enabled }; },
    fire: (ms) => { const [id, timer] = [...timers].find(([, timer]) => timer.ms === ms); timers.delete(id); timer.fn(); },
  };
}

test("an aborted quit cannot switch; an accepted two-stage quit writes only at final exit", async (t) => {
  const h = mainFixture(t);
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("zai", "second"));
  const { id } = h.core.captureSnapshot();
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  h.setEnabled(true);
  h.dialog.showMessageBoxSync = () => 1;
  h.app.quit = () => h.dialog.showMessageBoxSync({ type: "question", cancelId: 1 });
  await h.eval(`handleAccountHubRequest({action:"account-hub-use",requestId:"switch",id:${JSON.stringify(id)}},{})`);
  h.fire(30);
  assert.equal(h.eval("ahPendingSwitch"), null);
  assert.equal(h.core.currentAccount().userId, "first");
  assert.equal(h.app.relaunch.mock.calls.length, 0);
  h.dialog.showMessageBoxSync = () => 0;
  await h.eval(`handleAccountHubRequest({action:"account-hub-use",requestId:"switch",id:${JSON.stringify(id)}},{})`);
  h.fire(30);
  assert.equal(h.core.currentAccount().userId, "first");
  h.app.emit("quit", {}, 0);
  assert.equal(h.core.currentAccount().userId, "second");
  assert.equal(h.app.relaunch.mock.calls.length, 1);
});

test("retired key-warm callbacks cannot start timers, and configured interval bypasses quota TTL", async (t) => {
  const h = mainFixture(t);
  let warm;
  t.mock.method(h.core, "ensureV2KeyWarm", () => new Promise((resolve) => { warm = resolve; }));
  const refresh = t.mock.method(h.quota, "queryAccountQuotas", async (_accounts, opts) => { assert.equal(opts.force, true); return []; });
  t.mock.method(h.quota, "getCurrentQuotaCached", async () => ({ ok: true }));
  h.setEnabled(true);
  h.eval("ahApplyAutoRefresh()");
  h.setEnabled(false);
  h.eval("ahApplyAutoRefresh()");
  warm();
  await Promise.resolve();
  assert.equal(h.timers.size, 0);
  h.setEnabled(true);
  h.eval("ahApplyAutoRefresh()");
  warm();
  await new Promise(setImmediate);
  assert.equal(refresh.mock.calls.length, 1);
  h.fire(60000);
  await new Promise(setImmediate);
  assert.equal(refresh.mock.calls.length, 2);
});

test("storage failure still returns enabled state so the hub can be disabled", async (t) => {
  const h = mainFixture(t);
  h.setEnabled(true);
  t.mock.method(h.core, "listAccounts", () => { throw new Error("fixture: ACL denied"); });
  await h.eval('handleAccountHubRequest({action:"account-hub-state", requestId:"state"}, {})');
  assert.equal(h.messages.at(-1).enabled, true);
  assert.match(h.messages.at(-1).storageError, /访问权限/);
  h.setEnabled(false);
  await h.eval('handleAccountHubRequest({action:"account-hub-state", requestId:"state"}, {})');
  assert.equal(h.messages.at(-1).enabled, false);
});

test("manual key validation failure leaves previous key and rename replies omit it", async (t) => {
  const h = mainFixture(t);
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const { id } = h.core.captureSnapshot();
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const accountKey = h.core.currentAccount().planKey;
  h.core.setApiKey(id, key, accountKey);
  h.setEnabled(true);
  t.mock.method(h.quota, "verifyManualKey", async () => { throw new Error("fixture query failed"); });
  await h.eval(`handleAccountHubKey({action:"account-hub-apikey", id:${JSON.stringify(id)}, key:"new", requestId:"key"}, {})`);
  assert.equal(h.messages.at(-1).ok, false);
  assert.equal(h.core.getApiKey(id, accountKey), key);
  await h.eval(`handleAccountHubRequest({action:"account-hub-rename", id:${JSON.stringify(id)}, label:"changed", requestId:"rename"}, {})`);
  assert.equal(h.messages.at(-1).frame.accounts[0].label, "changed");
  assert.equal(JSON.stringify(h.messages).includes(key), false);
});

test("changing the linked billing customer retires tokens, manual keys and current quota", async (t) => {
  const { core, quota } = fixture(t);
  const own = "zai_cn";
  const account = "same-zcode-user";
  const withLink = (customerId) => identity(own, account, { "oauth:linked_bigmodel":
    JSON.stringify({ userId: account, customerId, accessToken: "business-" + customerId }) });
  fs.writeFileSync(core.CREDENTIALS_FILE, withLink("a"));
  const { id } = core.captureSnapshot();
  const first = core.currentAccount();
  const firstChannel = core.currentChannel();
  const key = "a".repeat(32) + "." + "b".repeat(16);
  core.setApiKey(id, key, first.planKey);
  core.rememberToken(first.planKey, firstChannel, { keyId: "a".repeat(32), expiresAt: Date.now() + 3600000, accessToken: "first-only" });
  fs.writeFileSync(core.CREDENTIALS_FILE, withLink("b"));
  const second = core.currentAccount();
  assert.equal(first.accountKey, second.accountKey);
  assert.notEqual(first.planKey, second.planKey);
  assert.equal(core.captureSnapshot().id, id);
  assert.equal(core.getApiKey(id, second.planKey), null);
  assert.equal(core.cachedToken(second.planKey), null);
  const saved = [{ planKey: first.planKey, apiKey: key }];
  const firstView = quota.currentQuotaView(first.accountKey, first.planKey, saved);
  assert.equal(firstView.apiKey, key);
  assert.notEqual(quota.currentQuotaView(second.accountKey, second.planKey, saved).key, firstView.key);
  assert.equal(quota.currentQuotaView(second.accountKey, second.planKey, saved).apiKey, null);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity(own, account));
  assert.equal(core.currentAccount().planKey, null);
});

test("revoked cached project tokens are replaced once and a failed renewal falls back to a verified key", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  const channel = core.readChannel(credentials);
  const planKey = core.planKeyOf(channel);
  const keyId = "a".repeat(32);
  const key = keyId + "." + "b".repeat(16);
  core.rememberToken(planKey, channel, { keyId, accessToken: "expired-token", expiresAt: Date.now() + 3600000 });
  let revoked = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/getCustomerInfo")) throw new Error("fixture: could not renew");
    if (url.endsWith("/usage/quota/limit") && opts.headers.authorization === "expired-token") {
      revoked++;
      return { ok: true, text: async () => JSON.stringify({ code: 403 }) };
    }
    assert.equal(opts.headers.authorization, key);
    return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro" } }) };
  });
  const result = await quota.quotaForSource({ credentials, config: { provider: { old: { options: { apiKey: key } } } } });
  assert.equal(result.level, "Pro");
  assert.equal(result.via, "config-key");
  assert.equal(revoked, 1);
  assert.equal(core.cachedToken(planKey), null);
});

test("an unlinked China login can query Start Plan and picks up a device identity created later", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = JSON.parse(identity("zai_cn", "first", { zcodejwttoken: "fixture-zcode-session" }));
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    seen.push(url);
    if (seen.length === 2) assert.equal(request.headers["x-device-mid"], "fixture-device");
    assert.equal(request.headers.authorization, "Bearer fixture-zcode-session");
    return { ok: true, text: async () => JSON.stringify({ code: 0, data: {
      plans: [{ plan_id: "start", name: "Start Plan", status: "active" }],
      balances: [{ plan_id: "start", total_units: 100, used_units: 40, remaining_units: 60 }],
    } }) };
  });
  const result = await quota.quotaForSource({ credentials });
  assert.equal(result.startPlan.remainingUnits, 60);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /billing\/balance/);
  fs.writeFileSync(path.join(core.ZCODE_V2_DIR, "telemetry-state.json"), JSON.stringify({ deviceMid: "fixture-device" }));
  await quota.quotaForSource({ credentials });
  assert.equal(seen.length, 2);
});

test("disable aborts an in-flight monitor query and prevents subsequent requests and cache writes", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login", zcodejwttoken: "fixture-session" });
  const channel = core.readChannel(JSON.parse(credentials));
  const signalOwner = new AbortController();
  core.rememberToken(core.planKeyOf(channel), channel, { accessToken: "cached", expiresAt: Date.now() + 3600000 });
  const mock = t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.match(url, /quota\/limit/);
    assert.equal(request.signal.aborted, false);
    signalOwner.abort();
    assert.equal(request.signal.aborted, true);
    return { ok: true, text: async () => JSON.stringify({ code: 403 }) };
  });
  await assert.rejects(quota.withSignal(signalOwner.signal, () => quota.queryAccountQuotas([{ id: "one", snapshot: { credentials } }], { force: true })), /aborted/i);
  assert.equal(mock.mock.calls.length, 1);
  assert.equal(fs.existsSync(core.QUOTA_CACHE_FILE), false);
  assert.equal(core.cachedToken(core.planKeyOf(channel)).token, "cached");
});
