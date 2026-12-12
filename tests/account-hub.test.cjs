'use strict';
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const REAL_PLATFORM = process.platform;   // aclFixture 会临时把 process.platform 改成 win32，文件末尾核对已还原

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
  // 数据目录放在假 HOME 下（与真实形态一致）：profile 内走异步 ACL。execFile 在模块加载时被解构捕获，
  // 这里一律换成替身：任何平台都不冷启真实 PowerShell（真实进程会和临时目录的清理赛跑，只在日志里刷
  // Command failed）。ACL 契约本身由下面 aclFixture 的用例覆盖。
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: path.join(root, "ignored"), ZUSAGE_ACCOUNTS_DIR: path.join(home, "zusage-accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  for (const dir of [path.dirname(hostSettings), path.join(moved, ".zcode", "v2")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  const oldCred = path.join(path.dirname(hostSettings), "credentials.json");
  fs.writeFileSync(oldCred, "{}");
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  const aclSpy = t.mock.method(require("child_process"), "execFile", (_program, _args, _options, done) => { done(); });
  t.after(() => {
    aclSpy.mock.restore();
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

test("dead login token falls back to quota-only manual key verification", async (t) => {
  const { core, quota } = fixture(t);
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "a", { "oauth:bigmodel:access_token": "fixture-login" })));
  const ownId = "a".repeat(32);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    seen.push({ url, auth: request.headers.authorization });
    // 登录侧已死：getCustomerInfo 返回业务失败（服务端拒绝后台账号的旧登录 token）
    if (url.endsWith("/getCustomerInfo")) return { ok: true, text: async () => JSON.stringify({ code: 401, msg: "token expired" }) };
    // 额度监控端点用粘贴的 key 查询成功
    return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro" } }) };
  });
  const pasted = ownId + "." + "e".repeat(16);
  const r = await quota.verifyManualKey(channel, pasted);
  assert.equal(r.level, "Pro");
  assert.equal(r.ownershipSkipped, true, "登录侧不可用时应跳过归属校验并在结果中如实标记");
  assert.equal(seen.some((s) => s.url.includes("api_keys")), false, "登录侧失败后不应再尝试 api_keys 归属对账");
  assert.equal(seen.at(-1).auth, pasted, "额度查询应使用粘贴的 key");
  // 登录侧可用的对照：外部 key 仍然严格拒绝（上一条测试已覆盖），这里不再重复
});

// 登录侧拒绝的另一种形态：HTTP 状态线 401 / 403（网关、反代），不是 200 + 业务信封。
// httpJson 给这种错只带 .status 不带 .code；同文件 resolveQueryCredential 早已把它算作 login_expired。
for (const status of [401, 403]) {
  test(`manual key verification treats an HTTP ${status} status line from the login side as a dead login`, async (t) => {
    const { core, quota } = fixture(t);
    const channel = core.readChannel(JSON.parse(identity("bigmodel", "a", { "oauth:bigmodel:access_token": "fixture-login" })));
    const ownId = "a".repeat(32);
    const seen = [];
    t.mock.method(globalThis, "fetch", async (url, request) => {
      seen.push({ url, auth: request.headers.authorization });
      if (url.endsWith("/getCustomerInfo")) return { ok: false, status, text: async () => "" };
      return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro" } }) };
    });
    const pasted = ownId + "." + "f".repeat(16);
    const r = await quota.verifyManualKey(channel, pasted);
    assert.equal(r.level, "Pro");
    assert.equal(r.ownershipSkipped, true, `状态线 ${status} 与信封 401 同义：登录侧不可用，跳过归属校验并如实标记`);
    assert.equal(seen.some((s) => s.url.includes("api_keys")), false, "登录侧失败后不应再尝试 api_keys 归属对账");
    assert.equal(seen.at(-1).auth, pasted, "额度查询应使用粘贴的 key");
  });
}

test("manual key verification still rejects when the login side fails for a non-auth reason", async (t) => {
  const { core, quota } = fixture(t);
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "a", { "oauth:bigmodel:access_token": "fixture-login" })));
  const ownId = "a".repeat(32);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    seen.push({ url, auth: request.headers.authorization });
    // 登录侧瞬时不可用（连不上 / 网关 5xx）：不是「登录已失效」，不得借此跳过归属校验
    if (url.endsWith("/getCustomerInfo")) {
      if (seen.length % 2) throw new Error("ECONNRESET");
      return { ok: false, status: 502, text: async () => "" };
    }
    return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro" } }) };
  });
  const pasted = ownId + "." + "9".repeat(16);
  await assert.rejects(quota.verifyManualKey(channel, pasted), /连接失败/);
  await assert.rejects(quota.verifyManualKey(channel, pasted), /HTTP 502/);
  assert.equal(seen.length, 2, "登录侧非鉴权失败：两次都停在 getCustomerInfo，没有拿粘贴的 key 去查额度");
  assert.ok(seen.every((s) => s.url.endsWith("/getCustomerInfo")));
});

function mainFixture(t) {
  const paths = fixture(t);
  const { core, quota } = paths;
  const loader = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
  const start = loader.indexOf("let ahPendingSwitch =");
  const end = loader.indexOf("/* 套餐额度开关", start);
  const tailAt = loader.indexOf("function disposePluginOnQuit() {");
  assert.ok(start >= 0 && end > start && tailAt > end);
  const messages = [];
  const timers = new Map();
  const order = [];
  const logs = [];   // loader 的 LOG：降级一类的诊断行在这里可断言
  let settings = { account_hub_enabled: false, account_hub_refresh_minutes: 1 };
  const app = new EventEmitter();
  app.relaunch = t.mock.fn();
  let primary = true;   // 宿主对深链拉起的第二实例 app.quit()：hasSingleInstanceLock() 为 false（issue #638）
  app.hasSingleInstanceLock = () => primary;
  const dialog = { showMessageBoxSync: () => 0 };
  let unrefed = 0;
  const ctx = vm.createContext({
    accountCore: core, accountQuota: quota, app, dialog, pluginUpdater: null, queueMicrotask, AbortController,
    LOG: (...a) => { logs.push(a.map(String).join(" ")); },
    webContents: { getAllWebContents: () => [] }, BrowserWindow: { getAllWindows: () => [] },
    readCfgCached: () => settings, pendingAsarPath: () => null,
    isMainWindowState: () => true, isLocalHostPage: () => true,
    deliverPluginRequest: (_wc, requestId, result) => { messages.push({ requestId, ...result }); return Promise.resolve(true); },
    /* 句柄带 unref()（Electron 里 setTimeout 返回的 Timeout 对象就是这样）：按纪律必须被 unref 的定时器在这里可观测 */
    setTimeout: (fn, ms) => { const handle = { unref() { unrefed++; } }; timers.set(handle, { fn, ms }); return handle; },
    clearTimeout: (handle) => timers.delete(handle),
    /* 文件尾部的真实退出接线会碰到的 loader 级状态：最小替身，只记录先后顺序 */
    shuttingDown: false, mobileDiscovery: 0, mobileTarget: null, mobileRelay: null,
    pendingZipDebounce: 0, pendingZipWatcher: null, pendingZipTimer: null,
    gitWatchTimer: 0, gitWatchers: new Map(),
    /* 主进程业务域（含常驻查询泵）在退出时由监督核一并释放，常驻进程在泵域的 dispose 里停：这里只记录先后顺序 */
    mainRuntime: { shutdown: () => { order.push("stop-resident"); } }, disposeQuotaSubsystem() {},
    /* setAccountHubConfig 用到的 loader 级符号：HERE 是运行目录，pythonArgv 是解释器参数 */
    HERE: __dirname, pythonArgv: () => ({ exe: "python", pre: [], source: "fixture", epoch: 0 }),
    /* 配置写入走 plugin-updater.updateConfig：这里只记录补丁内容，参数校验用例据此判断被拒的值有没有落盘 */
    require: (id) => (id === "./plugin-updater.cjs"
      ? { updateConfig: (_here, patch) => { order.push("config:" + JSON.stringify(patch)); return Promise.resolve(); } }
      : require(id)),
  });
  // 业务段 + 文件尾部的真实监听（before-quit / quit → disposePluginOnQuit / ahApplyPendingSwitch）：
  // 落盘时机、先停监听再写盘、未 armed 不写，都由这两段真实接线决定，夹具不手工挂 quit。
  vm.runInContext(loader.slice(start, end) + "\n" + loader.slice(tailAt), ctx);
  return { ...paths, app, dialog, messages, timers, order, ctx, eval: (script) => vm.runInContext(script, ctx), unrefCount: () => unrefed,
    logs: () => logs,
    setEnabled: (enabled) => { settings = { ...settings, account_hub_enabled: enabled }; },
    setPrimary: (value) => { primary = value; },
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

test("a secondary instance without the single-instance lock never initializes the account hub", async (t) => {
  const h = mainFixture(t);
  h.setPrimary(false);
  const warm = t.mock.method(h.core, "ensureV2KeyWarm", () => Promise.resolve());
  const reconcile = t.mock.method(h.core, "reconcileLastSwitch", () => null);
  const refresh = t.mock.method(h.quota, "queryAccountQuotas", async () => []);
  h.setEnabled(true);
  h.eval("ahApplyAutoRefresh()");
  await new Promise(setImmediate);
  // 深链短命实例：不预热密钥、不对账、不起刷新、不登记定时器（issue #638）
  assert.equal(warm.mock.calls.length, 0);
  assert.equal(reconcile.mock.calls.length, 0);
  assert.equal(refresh.mock.calls.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.eval("ahFrame().enabled"), false);
  assert.equal(await h.eval("ahRefresh()"), false);
  // 主实例照常启用
  h.setPrimary(true);
  h.eval("ahApplyAutoRefresh()");
  await new Promise(setImmediate);
  assert.equal(warm.mock.calls.length, 1);
  assert.equal(reconcile.mock.calls.length, 1);
  assert.equal(refresh.mock.calls.length, 1);
});

test("a throwing or missing single-instance check keeps the hub enabled", (t) => {
  const h = mainFixture(t);
  // 宿主没暴露 hasSingleInstanceLock、或它抛错时按主实例放行：不能因判据不可用就静默关掉账号管家
  h.app.hasSingleInstanceLock = () => { throw new Error("fixture: lock unavailable"); };
  h.setEnabled(true);
  assert.equal(h.eval("ahFrame().enabled"), true);
  h.app.hasSingleInstanceLock = undefined;
  assert.equal(h.eval("ahFrame().enabled"), true);
});

test("a missing account-core module keeps the hub off", (t) => {
  const h = mainFixture(t);
  // 引擎加载失败（inject-main 顶部的 require 抛错 → accountCore 为 null）：开关即使是 true 也不得报启用
  h.ctx.accountCore = null;
  h.setEnabled(true);
  assert.equal(h.eval("ahFrame().enabled"), false);
});

test("a real downgrade to a secondary instance is logged once, not on every check", async (t) => {
  const h = mainFixture(t);
  h.setPrimary(false);
  // 开关没开时不算降级，不记日志（先看开关、再看实例）
  assert.equal(h.eval("ahFrame().enabled"), false);
  assert.equal(h.logs().length, 0);
  h.setEnabled(true);
  // 「账号管家不显示」要能排查：真降级时留一行日志；ahEnabled() 每帧都查，日志不能跟着刷屏
  assert.equal(h.eval("ahFrame().enabled"), false);
  assert.equal(h.eval("ahFrame().enabled"), false);
  assert.equal(await h.eval("ahRefresh()"), false);
  assert.equal(h.logs().filter((line) => line.includes("account hub disabled: secondary instance")).length, 1);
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
      balances: [{ plan_id: "start", meter: "model_usage", total_units: 100, used_units: 40, remaining_units: 60 }],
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

/* ---------- 补测：第 1 轮变异审查的存活项，以及 account-hub.md（git 历史） 里本轮收紧的规则 ---------- */

/* 切换类用例的公共前置：当前登录 first（bigmodel），已保存 second（zai）的快照 */
function switchFixture(t) {
  const h = mainFixture(t);
  h.setEnabled(true);
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("zai", "second"));
  const { id } = h.core.captureSnapshot();
  fs.writeFileSync(h.core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  return Object.assign(h, { targetId: id });
}
async function requestUse(h, id) {
  await h.eval(`handleAccountHubRequest({action:"account-hub-use",requestId:"use",id:${JSON.stringify(id)}}, {})`);
}

test("account ids reject path traversal and deletion validates its targets before unlinking", (t) => {
  const { core } = fixture(t);
  for (const bad of ["../x", "a/b", "a\\b", "", "x".repeat(81), "a.b", null, 7]) {
    assert.throws(() => core.metaPath(bad), /账号 ID 无效/, String(bad));
    assert.throws(() => core.snapPath(bad), /账号 ID 无效/, String(bad));
  }
  assert.throws(() => core.removeSnapshot("../" + "x".repeat(30)), /账号 ID 无效/);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const { id } = core.captureSnapshot();
  // 被硬链接过的快照文件不是单链接普通文件：删除被拒，两个文件都还在
  const linked = path.join(core.STORE_DIR, "linked.snap.json");
  fs.linkSync(core.snapPath(id), linked);
  assert.throws(() => core.removeSnapshot(id), /账号数据文件无效/);
  assert.equal(fs.existsSync(core.snapPath(id)), true);
  assert.equal(fs.existsSync(core.metaPath(id)), true);
  fs.unlinkSync(linked);
  assert.equal(core.removeSnapshot(id), true);
  assert.equal(core.listAccounts().length, 0);
});

test("loading the engine modules reads no file: the host credential path resolves on first use", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-load-"));
  const home = path.join(root, "home");
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZUSAGE_ACCOUNTS_DIR: path.join(root, "accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const m of modules) delete require.cache[require.resolve(m)];
    fs.rmSync(root, { recursive: true, force: true });
  });
  const reads = [];
  const real = fs.readFileSync;
  const spy = t.mock.method(fs, "readFileSync", (file, ...rest) => { reads.push(String(file)); return real(file, ...rest); });
  const core = require(modules[0]);
  require(modules[1]);
  assert.deepEqual(reads.filter((file) => file.startsWith(home)), [], "加载期读了 HOME 下的文件");
  // 首次使用才读 setting.json 并解析凭据路径
  assert.equal(core.CREDENTIALS_FILE, path.join(home, ".zcode", "v2", "credentials.json"));
  assert.ok(reads.includes(path.join(home, ".zcode", "v2", "setting.json")));
  spy.mock.restore();
});

test("safeDecrypt never lets ciphertext of an unknown enc: generation through", (t) => {
  const { core } = fixture(t);
  assert.equal(core.safeDecrypt("enc:v9:secret"), null);
  assert.equal(core.safeDecrypt("enc:v1:not.an.envelope"), null);
  assert.equal(core.safeDecrypt("enc:v2:os:zz.exact.ly"), null);
  assert.equal(core.safeDecrypt("plain-token"), "plain-token");
  assert.equal(core.safeDecrypt(null), null);
  assert.equal(core.safeDecrypt(7), "7");
});

test("the decryptor follows a hot-swapped quota-client module", (t) => {
  const { core } = fixture(t);
  const first = core.ahDec;
  delete require.cache[require.resolve("../quota-client.cjs")];
  t.after(() => { delete require.cache[require.resolve("../quota-client.cjs")]; });
  assert.notEqual(core.ahDec, first);
  assert.equal(core.safeDecrypt("plain"), "plain");
});

test("atomicWrite opens its temp file exclusively and retries a transient Windows rename lock", { skip: process.platform !== "win32" }, (t) => {
  const { core } = fixture(t);
  core.ensureDataDir();
  const target = path.join(core.DATA_DIR, "probe.json");
  const flags = [];
  const realOpen = fs.openSync;
  t.mock.method(fs, "openSync", (file, flag, mode) => { flags.push([flag, mode]); return realOpen(file, flag, mode); });
  core.atomicWrite(target, "a");
  assert.deepEqual(flags, [["wx", 0o600]]);
  // 目标被瞬时占用（EPERM / EBUSY）：短退避后重试成功
  let attempts = 0;
  const realRename = fs.renameSync;
  const transient = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === target && attempts++ < 2) { const err = new Error("fixture: transient lock"); err.code = attempts === 1 ? "EPERM" : "EBUSY"; throw err; }
    return realRename(from, to);
  });
  core.atomicWrite(target, "b");
  transient.mock.restore();
  assert.equal(attempts, 3);
  assert.equal(fs.readFileSync(target, "utf8"), "b");
  // 永久性拒绝：重试耗尽后上抛，临时文件清掉，目标原样
  const blocker = t.mock.method(fs, "renameSync", () => { const err = new Error("fixture: permanent"); err.code = "EACCES"; throw err; });
  assert.throws(() => core.atomicWrite(target, "c"), /permanent/);
  blocker.mock.restore();
  assert.equal(fs.readFileSync(target, "utf8"), "b");
  assert.deepEqual(fs.readdirSync(core.DATA_DIR).filter((name) => name.endsWith(".tmp")), []);
});

/* Windows ACL：execFile / execFileSync 在模块加载时被解构捕获，替身要装在重新加载模块之前。
 * 平台也临时改成 win32：ACL 分支只在 Windows 上走，但契约（profile 下异步、自定义目录 fail-closed、
 * 只设一次）与平台无关，macOS / Linux 的 CI 也要能跑到。 */
function aclFixture(t, exec, { customDir = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-acl-"));
  const home = path.join(root, "home");
  // 默认目录在 profile 下（继承私有 ACL）；customDir 时指向 profile 外（没有可继承的 ACL）
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZUSAGE_ACCOUNTS_DIR: customDir ? path.join(root, "custom-accounts") : path.join(home, "zusage-accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  const spawns = [];
  const syncSpawns = [];
  const spy = t.mock.method(require("child_process"), "execFile", (program, args, options, done) => {
    spawns.push([program, args, options]);
    return exec(program, args, options, done);
  });
  const syncSpy = t.mock.method(require("child_process"), "execFileSync", (program, args, options) => {
    syncSpawns.push([program, args, options]);
    throw new Error("fixture: sync powershell blocked");
  });
  t.after(() => {
    spy.mock.restore();
    syncSpy.mock.restore();
    Object.defineProperty(process, "platform", platform);
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const m of modules) delete require.cache[require.resolve(m)];
    fs.rmSync(root, { recursive: true, force: true });
  });
  const core = require(modules[0]);
  fs.mkdirSync(path.dirname(core.CREDENTIALS_FILE), { recursive: true });
  return { core, spawns, syncSpawns, modules };
}

test("a Windows ACL failure under the profile is logged instead of blocking the account hub", async (t) => {
  const { core, spawns } = aclFixture(t, (_program, _args, _options, done) => { done(new Error("fixture: powershell blocked")); });
  const errors = [];
  t.mock.method(console, "error", (...args) => { errors.push(args); });
  core.ensureDataDir();   // 同步返回：PowerShell 冷启不再占住主线程（issue #638）
  assert.equal(spawns.length, 1);
  await new Promise(setImmediate);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][1] ?? ""), /powershell blocked/);
  // 失败也不重试：重试只会把 1.5–2 秒的主线程阻塞再放大一遍
  core.ensureDataDir();
  assert.equal(spawns.length, 1);
});

test("a custom data directory outside the profile keeps the Windows ACL fail-closed", (t) => {
  const { core, spawns, syncSpawns } = aclFixture(t, (_program, _args, _options, done) => { done(); }, { customDir: true });
  // 自定义目录没有可继承的私有 ACL：收紧失败必须拦下，不能静默写出其他用户可读的数据
  assert.throws(() => core.ensureDataDir(), /无法保护账号数据的 Windows 文件权限/);
  assert.equal(syncSpawns.length, 1);
  assert.equal(spawns.length, 0);
  assert.equal(syncSpawns[0][0].endsWith("powershell.exe"), true);
  // 自定义目录与默认目录用同一份脚本、同一条传路径的通道
  assert.equal(syncSpawns[0][1].at(-1).includes("SetAccessRuleProtection($true,$false)"), true);
  assert.equal(syncSpawns[0][2].env.ZUSAGE_ACCESS_CONTROL_PATH, core.DATA_DIR);
  // 失败不记账：下一次调用仍然拦下（fail-closed 不是一次性的）
  assert.throws(() => core.ensureDataDir(), /无法保护账号数据的 Windows 文件权限/);
  assert.equal(syncSpawns.length, 2);
});

test("a synchronous spawn failure is logged like an async one", async (t) => {
  const { core } = aclFixture(t, () => { throw new Error("fixture: spawn failed"); });
  const errors = [];
  t.mock.method(console, "error", (...args) => { errors.push(args); });
  core.ensureDataDir();   // execFile 同步抛错（参数非法等）也走同一条日志路径，不产生未处理的 rejection
  await new Promise(setImmediate);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][1] ?? ""), /spawn failed/);
});

test("a broken log sink cannot surface as an uncaught exception", async (t) => {
  // 回调要真的异步到达（真实 execFile 总是这样）：同步桩会让异常落进 Promise 执行器的 try/catch，测不到这条路径
  let callbackRan;
  const callbackDone = new Promise((resolve) => { callbackRan = resolve; });
  const { core } = aclFixture(t, (_program, _args, _options, done) => {
    setImmediate(() => { try { done(new Error("fixture: powershell blocked")); } finally { callbackRan(); } });
  });
  const uncaught = [];
  const onUncaught = (error) => { uncaught.push(error); };
  process.on("uncaughtException", onUncaught);
  t.after(() => { process.removeListener("uncaughtException", onUncaught); });
  // 日志通道自身出错（stderr 已关闭等）：execFile 回调里的异常不受 Promise 约束，会直接成为主线程的未捕获异常
  t.mock.method(console, "error", () => { throw new Error("fixture: log sink broken"); });
  core.ensureDataDir();
  // 等回调跑完、再让事件循环转一圈才断言。原先只等一个 0ms 定时器：它和上面的 setImmediate 谁先到不确定，
  // 负载高时定时器先到，断言跑在回调前面——去掉 try/catch 的变异体就靠这个漏网（2026-12-03 变异批跑实证）
  await callbackDone;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(uncaught.map((error) => error.message), []);
});

test("the ACL script takes the target only through the environment and keeps the private, inheritable protection", (t) => {
  const { core, spawns } = aclFixture(t, (_program, _args, _options, done) => { done(); });
  core.ensureDataDir();
  const [program, args, options] = spawns[0];
  const script = args[args.length - 1];   // -Command 的脚本正文
  // 路径只经环境变量与 -LiteralPath 传入：脚本正文与整条命令行里都不出现数据目录路径
  assert.equal(program.endsWith("powershell.exe"), true);
  assert.equal(options.env.ZUSAGE_ACCESS_CONTROL_PATH, core.DATA_DIR);
  assert.equal(args.join(" ").includes(core.DATA_DIR), false);
  assert.match(script, /Set-Acl -LiteralPath \$env:ZUSAGE_ACCESS_CONTROL_PATH/);
  // 仅当前用户：ACE 的主体取自当前进程令牌，切断继承后由目录根向子项传播
  assert.match(script, /\$acl\.SetAccessRuleProtection\(\$true,\$false\)/);
  assert.match(script, /FileSystemAccessRule\(\$sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'\)/);
  assert.equal(options.windowsHide, true);   // 不弹控制台窗口
  assert.equal(options.stdio, "ignore");
});

test("aclInheritsProfile follows the platform's path semantics", (t) => {
  const { core } = fixture(t);
  // 本机 path 是 POSIX：Windows 的大小写不敏感与盘符语义显式用 path.win32 验
  const w = path.win32;
  assert.equal(core.aclInheritsProfile(w, "C:\\Users\\me", "C:\\Users\\me\\.zcode\\zusage-accounts"), true);
  assert.equal(core.aclInheritsProfile(w, "C:\\Users\\me", "c:\\users\\ME\\.zcode\\zusage-accounts"), true);   // 大小写不敏感
  assert.equal(core.aclInheritsProfile(w, "C:\\Users\\me", "D:\\zusage-accounts"), false);                    // 跨盘
  assert.equal(core.aclInheritsProfile(w, "C:\\Users\\me", "C:\\Users\\me\\..evil"), true);                   // 兄弟目录不是上级
  assert.equal(core.aclInheritsProfile(w, "C:\\Users\\me", "C:\\Users\\me\\..\\other"), false);               // 真正的上级
  assert.equal(core.aclInheritsProfile(path, "/home/me", "/home/me"), true);                                  // HOME 本身
  assert.equal(core.aclInheritsProfile(path, "/home/me", "/home/me/.zcode/zusage-accounts"), true);
  assert.equal(core.aclInheritsProfile(path, "/home/me", "/home"), false);                                    // 上级目录
  assert.equal(core.aclInheritsProfile(path, "/home/me", "/home/me/../other"), false);
});

test("the Windows data-directory ACL is set once per process, never per file and never on host files", (t) => {
  const { core, spawns, modules } = aclFixture(t, (_program, _args, _options, done) => { done(); });
  core.ensureDataDir();
  for (let i = 1; i <= 4; i++) {
    fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-" + i));
    core.captureSnapshot();
  }
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("zai", "zai-user"));
  const { id: zaiId } = core.captureSnapshot();
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "user-1"));
  core.switchSnapshot(core.loadSnapshot(zaiId), undefined, { mode: "switch", id: zaiId, label: "zai" });
  core.writeTokenCache({});
  // 只有数据目录根那一次：5 个账号的 10 个文件、缓存、跨家族切换写到的宿主文件，都不再各起一次
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0][0].endsWith("powershell.exe"), true);
  // 新进程的冷路径要扫描 10 个已有文件：同样只再一次
  delete require.cache[require.resolve(modules[0])];
  require(modules[0]).listAccounts();
  assert.equal(spawns.length, 2);
});

test("the switch journal goes pending → done, and the next start reconciles an interrupted family sync", (t) => {
  const { core, hostSettings } = fixture(t);
  const first = identity("bigmodel", "first");
  const second = identity("zai", "second");
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  const { id } = core.captureSnapshot({ label: "zai" });
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(second)));
  fs.writeFileSync(core.CREDENTIALS_FILE, first);
  const base = JSON.parse(fs.readFileSync(hostSettings, "utf8"));
  assert.equal(base.providerFamilyDomain, "bigmodel");
  // 中断场景：跨家族切换写完凭据后、写 setting.json 前断电（待决记录没收尾）
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  core.writeLastSwitch({ state: "pending", mode: "switch", id, label: "zai", at: 1, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
  const healed = JSON.parse(fs.readFileSync(hostSettings, "utf8"));
  assert.equal(healed.providerFamilyDomain, "zai");
  assert.equal(healed.dataBaseDir, base.dataBaseDir);
  assert.equal(healed.other, 123);
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok, core.readLastSwitch().outcome], ["done", true, "repaired"]);
  assert.equal(core.reconcileLastSwitch(), null);   // 没有待决记录
  // 凭据还没换（备份后、凭据前中断）：不碰套餐家族，只把记录收尾
  fs.writeFileSync(core.CREDENTIALS_FILE, first);
  fs.writeFileSync(hostSettings, JSON.stringify(base));
  core.writeLastSwitch({ state: "pending", at: 2, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: false });
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "bigmodel");
  // 正常切换与回滚：记录从 pending 走到 done(ok)
  core.switchSnapshot(core.loadSnapshot(id), undefined, { mode: "switch", id, label: "zai" });
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok, core.readLastSwitch().id], ["done", true, id]);
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "zai");
  core.switchSnapshot(core.readLastBackup(), undefined, { mode: "rollback", id: null, label: "back" });
  assert.equal(core.currentAccount().userId, "first");
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "bigmodel");
  assert.equal(core.readLastSwitch().mode, "rollback");
});

test("a failed switch leaves the previous login in place and records the failure", (t) => {
  const { core } = fixture(t);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("zai", "second"));
  const { id } = core.captureSnapshot();
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const original = fs.readFileSync(core.CREDENTIALS_FILE, "utf8");
  const rename = fs.renameSync;
  const blocker = t.mock.method(fs, "renameSync", (from, to) => { if (to === core.CREDENTIALS_FILE) throw new Error("fixture: blocked"); return rename(from, to); });
  assert.throws(() => core.switchSnapshot(core.loadSnapshot(id), undefined, { mode: "switch", id }), /原登录态已保留/);
  blocker.mock.restore();
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), original);
  const rec = core.readLastSwitch();
  assert.deepEqual([rec.state, rec.ok], ["done", false]);
  assert.equal(rec.error, "切换失败，原登录态已保留");
});

test("a switch aborts when the host or account data changed between the read and the write", (t) => {
  const { core } = fixture(t);
  const original = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, original);
  let reads = 0;
  const real = fs.readFileSync;
  const spy = t.mock.method(fs, "readFileSync", (file, ...rest) => {
    const out = real(file, ...rest);
    // 第 2 次读凭据文件是写前读回：宿主在这期间改了登录态
    if (String(file) === core.CREDENTIALS_FILE && ++reads === 2) return identity("bigmodel", "someone-else");
    return out;
  });
  assert.throws(() => core.switchSnapshot({ credentials: identity("zai", "second") }),
    (e) => /原登录态已保留/.test(e.message) && /宿主或账号数据已变更/.test(e.cause.message));   // 原因挂在 cause 上
  spy.mock.restore();
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), original);
  assert.equal(fs.existsSync(core.BACKUP_FILE), false);   // 已写的备份被逆序回滚删除
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok], ["done", false]);
});

test("labels are trimmed text of at most 24 characters", (t) => {
  const { core } = fixture(t);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  assert.throws(() => core.captureSnapshot({ label: "x".repeat(25) }), /不能超过 24/);
  assert.throws(() => core.captureSnapshot({ label: 7 }), /必须是文本/);
  const { id } = core.captureSnapshot({ label: "  小号A  " });
  assert.equal(core.accountMeta(id).label, "小号A");
  assert.throws(() => core.renameAccount(id, "y".repeat(25)), /不能超过 24/);
  core.renameAccount(id, "  备用  ");
  assert.equal(core.accountMeta(id).label, "备用");
});

test("the snapshot keeps a verified config key in the host's own stored form and copies no other provider key", (t) => {
  const { core } = fixture(t);
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const foreign = "f".repeat(32) + "." + "z".repeat(16);
  const config = { provider: { old: { enabled: true, options: { apiKey: key } }, other: { options: { apiKey: foreign } } } };
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  const channel = core.currentChannel();
  core.rememberToken(core.planKeyOf(channel), channel, { keyId: "a".repeat(32), accessToken: "t", expiresAt: Date.now() + 3600000 });
  // 原存储形态原样返回（宿主存密文就是密文、存明文就是明文），解密只发生在归属判定
  assert.deepEqual(core.pickConfigKeyEntry(config, core.planKeyOf(channel)), { raw: key, plain: key });
  assert.equal(core.pickConfigKey(config, core.planKeyOf(channel)), key);
  fs.writeFileSync(core.CONFIG_FILE, JSON.stringify(config));
  const { id } = core.captureSnapshot();
  const snap = core.loadSnapshot(id);
  assert.equal(JSON.parse(snap.config).provider.account.options.apiKey, key);
  assert.equal(JSON.stringify(snap).includes(foreign), false);
});

test("the quota cache keeps the last good summary of the same credential source and marks it stale", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, credentials);
  let fail = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!fail && url.endsWith("/usage/quota/limit")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 41 }] } }) };
    throw new Error("fixture: offline");
  });
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const source = { id: "one", snapshot: { credentials }, apiKey: key };
  const [good] = await quota.queryAccountQuotas([source], { force: true });
  assert.equal(good.ok, true);
  const fetchedAt = quota.getSavedQuota("one", source.snapshot, key).fetchedAt;
  fail = true;
  const [bad] = await quota.queryAccountQuotas([source], { force: true });
  assert.equal(bad.ok, false);
  const kept = quota.getSavedQuota("one", source.snapshot, key);
  assert.equal(kept.limits.length, 1);
  assert.equal(kept.stale, true);
  assert.ok(kept.error);
  assert.equal(kept.fetchedAt, fetchedAt);
  // 来源变了（换了 Key）：没有可保留的同来源摘要，只剩错误
  const otherKey = "c".repeat(32) + "." + "d".repeat(16);
  await quota.queryAccountQuotas([{ id: "one", snapshot: { credentials }, apiKey: otherKey }], { force: true });
  const fresh = quota.getSavedQuota("one", source.snapshot, otherKey);
  assert.equal(fresh.limits, undefined);
  assert.ok(fresh.error);
  assert.equal(fresh.stale, undefined);
});

test("monitor success needs a business-ok envelope and an empty monitor falls through to Start Plan", async (t) => {
  const { quota } = fixture(t);
  // 直连 bigmodel 能确认套餐账号，手填 Key 才会真正打到监控口径
  const direct = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  // 只登了 Z.ai 国内通道、没关联 BigModel：确认不了套餐账号，只能走 Start Plan
  const startOnly = JSON.parse(identity("zai_cn", "first", { zcodejwttoken: "fixture-zcode-session" }));
  const key = "a".repeat(32) + "." + "b".repeat(16);
  assert.equal(quota.isBizOk({ code: 0, success: false }), false);
  // code 0 + success:false：主口径按失败处理，不把 data 当额度
  let mock = t.mock.method(globalThis, "fetch", async (url) => url.endsWith("/usage/quota/limit")
    ? { ok: true, text: async () => JSON.stringify({ code: 0, success: false, data: { level: "Pro" } }) }
    : Promise.reject(new Error("fixture: offline")));
  await assert.rejects(quota.quotaForSource({ credentials: direct, apiKey: key }), /apiKey 查询失败/);
  mock.mock.restore();
  // 只开了 Start Plan（监控口径 limits 为空且无 level）：落到 balance 兜底
  mock = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/usage/quota/limit")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: { limits: [] } }) };
    if (url.includes("/zcode-plan/billing/balance")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: {
      server_time: Date.now() / 1000,
      plans: [{ plan_id: "start", name: "Start Plan", status: "active" }],
      balances: [{ plan_id: "start", meter: "model_usage", total_units: 100, used_units: 40, remaining_units: 60 }],
    } }) };
    throw new Error("fixture: offline");
  });
  const result = await quota.quotaForSource({ credentials: startOnly });
  assert.equal(result.source, "balance");
  assert.equal(result.level, "start");
  assert.equal(result.startPlan.remainingUnits, 60);
  mock.mock.restore();
  // 兜底也没有：监控口径的空壳原样返回（isEmpty），不报错也不编造额度；mcp/usage 兜底时已试过一次，不再重复请求
  let shellMcp = 0;
  const directWithJwt = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login", zcodejwttoken: "s" }));
  mock = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/mcp/usage")) { shellMcp++; throw new Error("fixture: offline"); }
    return url.endsWith("/usage/quota/limit") ? { ok: true, text: async () => JSON.stringify({ code: 0, data: { limits: [] } }) } : Promise.reject(new Error("fixture: offline"));
  });
  const empty = await quota.quotaForSource({ credentials: directWithJwt, apiKey: key });
  assert.equal(shellMcp, 1);   // tryMcpUsage 一次；附带数据不再打同一端点
  assert.equal(empty.source, "monitor");
  assert.equal(empty.isEmpty, true);
  // 监控口径为空、Start Plan 查不到，但 ZCode 后端凭据齐全：落到 MCP 今日额度兜底，且 mcp/usage 只请求一次
  mock.mock.restore();
  const withJwt = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login", zcodejwttoken: "s" }));
  let mcpCalls = 0;
  mock = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/usage/quota/limit")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: { limits: [] } }) };
    if (url.endsWith("/mcp/usage")) { mcpCalls++; return { ok: true, text: async () => JSON.stringify({ code: 0, data: { total_usage: { used: 1, limit: 10, remaining: 9 } } }) }; }
    throw new Error("fixture: offline");
  });
  const viaMcp = await quota.quotaForSource({ credentials: withJwt, apiKey: key });
  assert.equal(viaMcp.source, "mcp-usage");
  assert.equal(viaMcp.fallback, true);
  assert.equal(mcpCalls, 1);
  assert.deepEqual([viaMcp.mcpDaily.used, viaMcp.mcpDaily.limit, viaMcp.mcpDaily.remaining, viaMcp.mcpDaily.nextResetAt], [1, 10, 9, null]);
});

test("each login family only ever talks to its own hosts", async (t) => {
  const { core, quota } = fixture(t);
  assert.deepEqual(core.FAMILY_HOST, { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" });
  assert.deepEqual([core.CHANNELS.bigmodel.host, core.CHANNELS.zai_cn.host, core.CHANNELS.zai.host], ["https://bigmodel.cn", "https://bigmodel.cn", "https://api.z.ai"]);
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url) => { hosts.push(new URL(url).host); throw new Error("fixture: offline"); });
  await assert.rejects(quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first")), apiKey: key }));
  assert.deepEqual([...new Set(hosts)], ["bigmodel.cn"]);
  hosts.length = 0;
  await assert.rejects(quota.quotaForSource({ credentials: JSON.parse(identity("zai", "second", { zcodejwttoken: "fixture-session", "oauth:zai:access_token": "t" })), apiKey: key }));
  assert.ok(hosts.length > 0);
  assert.ok(hosts.every((host) => host === "api.z.ai" || host === "zcode.z.ai"), hosts.join(","));
});

test("an expiring or expired login JWT is never sent, and the issue backoff thaws when the credential changes", async (t) => {
  const { core, quota } = fixture(t);
  const jwt = (payload) => "a." + Buffer.from(JSON.stringify(payload)).toString("base64url") + ".b";
  assert.equal(core.jwtExpiring(jwt({ exp: Math.floor(Date.now() / 1000) + 30 }), 60000), true);
  assert.equal(core.jwtExpiring(jwt({ exp: Math.floor(Date.now() / 1000) + 3600 }), 60000), false);
  assert.equal(core.jwtExpiring("opaque-token", 60000), false);
  // 登录令牌已过期：不外发，按登录过期退避
  let calls = [];
  let mock = t.mock.method(globalThis, "fetch", async (url) => { calls.push(url); throw new Error("fixture: offline"); });
  const expired = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": jwt({ user_id: "first", exp: 1 }) })));
  const out = await quota.resolveQueryCredential({ channel: expired });
  assert.deepEqual([out.ok, out.reason], [false, "login_expired"]);
  assert.equal(calls.length, 0);
  // 同一份登录令牌在退避窗内：不再签发
  let denied = await quota.resolveQueryCredential({ channel: expired, retry: true });
  assert.equal(denied.ok, false);
  assert.equal(calls.length, 0);
  // 重新登录换了令牌：指纹不同，立即解冻重试
  const live = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": jwt({ user_id: "first", sub: "c1" }) })));
  await quota.resolveQueryCredential({ channel: live });
  assert.ok(calls.length > 0);
  // 新令牌也被服务端拒（401）：记到新指纹上，窗内冻结；再换令牌又解冻
  mock.mock.restore();
  calls = [];
  mock = t.mock.method(globalThis, "fetch", async (url) => { calls.push(url); return { ok: false, status: 401, text: async () => "" }; });
  await quota.resolveQueryCredential({ channel: live, retry: true });
  const n = calls.length;
  assert.ok(n > 0);
  await quota.resolveQueryCredential({ channel: live });
  assert.equal(calls.length, n);
  const relogin = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": jwt({ user_id: "first", sub: "c2" }) })));
  await quota.resolveQueryCredential({ channel: relogin });
  assert.equal(calls.length, n + 1);
});

test("tokens inside the safety margin are not reused and a rejected cached token is re-issued at most once", async (t) => {
  const { core, quota } = fixture(t);
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const planKey = core.planKeyOf(channel);
  core.rememberToken(planKey, channel, { keyId: "a".repeat(32), accessToken: "short-lived", expiresAt: Date.now() + 60000 });
  assert.equal(core.cachedToken(planKey), null);   // 剩余不足 5 分钟：视同过期
  // 缓存令牌被拒 → 重签的新令牌仍被拒：只再试一次就收手，不无限重签
  let mints = 0, monitor = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/getCustomerInfo")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: { organizations: [{ organizationId: "org", projects: [{ projectId: "project" }] }] } }) };
    if (url.endsWith("/api_keys")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key" }] }) };
    if (url.endsWith("/access_tokens")) { mints++; return { ok: true, text: async () => JSON.stringify({ code: 0, data: { accessToken: "fresh-token", expiresIn: 3600 } }) }; }
    if (url.endsWith("/usage/quota/limit")) { monitor++; return { ok: true, text: async () => JSON.stringify({ code: 403 }) }; }
    throw new Error("fixture: offline");
  });
  core.rememberToken(planKey, channel, { keyId: "a".repeat(32), accessToken: "rejected", expiresAt: Date.now() + 3600000 });
  await assert.rejects(quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) }), /额度查询失败/);
  assert.equal(mints, 1);
  assert.equal(monitor, 2);   // 旧令牌一次 + 新签令牌一次
  assert.equal(core.cachedToken(planKey), null);
});

test("time handling: reset cards accept seconds or milliseconds, missing refresh times stay null, Start Plan follows the server clock", async (t) => {
  const { core, quota } = fixture(t);
  const now = Date.now();
  const cards = quota.resetCardsOf({ code: 0, data: {
    available_five_hour_resets: [{ expire_at: (now + 3600000) / 1000 }, { expire_at: now + 7200000 }, { expire_at: (now - 1000) / 1000 }],
    available_week_resets: [],
    latest_five_hour_reset_history: { used_at: (now - 5000) / 1000 },
    server_time: now / 1000,
  } }, now);
  assert.equal(cards.fiveHour.length, 2);   // 秒级与毫秒级都认，已过期的不留
  assert.ok(Math.abs(cards.fiveHour[0] - (now + 3600000)) < 2 && Math.abs(cards.fiveHour[1] - (now + 7200000)) < 2);
  assert.ok(Math.abs(cards.lastFiveHour - (now - 5000)) < 2);
  assert.ok(Math.abs(cards.serverTime - now) < 2);
  // mcp/usage：next_refresh_at 缺失 → null（不是 0 / 1970）；秒级 → 毫秒
  const channel = core.readChannel(JSON.parse(identity("zai", "first", { zcodejwttoken: "s", "oauth:zai:access_token": "t" })));
  let next = null;
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => JSON.stringify({ code: 0, data: { total_usage: { used: 1, limit: 10, remaining: 9 }, next_refresh_at: next } }) }));
  assert.equal((await quota.fetchMcpDaily(channel)).nextResetAt, null);
  next = (now + 86400000) / 1000;
  assert.ok(Math.abs((await quota.fetchMcpDaily(channel)).nextResetAt - (now + 86400000)) < 2);
  // Start Plan：以 server_time 判过期；只聚合 model_usage、总额为正、归属生效中套餐且未到期的桶
  const sp = quota.normalizeStartPlan({ code: 0, data: {
    server_time: (now + 40 * 86400000) / 1000,   // 服务端时钟比本机快 40 天
    plans: [
      { plan_id: "start", name: "Start Plan", status: "active", ends_at: (now + 30 * 86400000) / 1000 },   // 按本机还有 30 天，按服务端已过期
      { plan_id: "pro", name: "Pro", status: "active", ends_at: (now + 60 * 86400000) / 1000 },
    ],
    balances: [
      { plan_id: "pro", meter: "model_usage", total_units: 100, used_units: 40, remaining_units: 60 },
      { plan_id: "pro", meter: "model_usage", total_units: 50, used_units: 10, remaining_units: 40, expires_at: (now + 3600000) / 1000 },
      { plan_id: "pro", meter: "tool_usage", total_units: 999, used_units: 1, remaining_units: 998 },
      { plan_id: "pro", meter: "model_usage", total_units: 0, used_units: 0, remaining_units: 0 },
      { plan_id: "ghost", meter: "model_usage", total_units: 70, used_units: 1, remaining_units: 69 },
      { meter: "model_usage", total_units: 5, used_units: 1, remaining_units: 4 },
    ],
  } });
  assert.equal(sp.plans.find((p) => p.id === "start").status, "expired");
  assert.equal(sp.plan.id, "pro");
  assert.equal(sp.totalUnits, 105);
  assert.equal(sp.remainingUnits, 64);
});

test("subscription validity trusts only the unique current-period entry and never back-calculates from the billing cycle", async (t) => {
  const { core, quota } = fixture(t);
  const now = new Date(2026, 5, 15, 10, 0, 0).getTime();   // 固定在本地上午 10 点，让日界断言不随跑测试的时刻漂移
  t.mock.method(Date, "now", () => now);
  const day = (offset) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "t" })));
  const payload = { code: 0, data: [
    // 提前续费后官方给出的「下一期」：起始日在未来，不是当前期
    { productName: "GLM Coding Max", version: "v2", status: "VALID", inCurrentPeriod: false, billingCycle: "annually", autoRenew: 1, valid: `${day(30)} 10:00:00-${day(395)} 10:00:00` },
    { productName: "GLM Coding Pro", version: "v1", status: "VALID", inCurrentPeriod: true, billingCycle: "monthly", autoRenew: 0,
      valid: `${day(-10)} 10:00:00-${day(20)} 10:00:00`, nextRenewTime: `${day(20)} 10:00:00` },
  ] };
  let mock = t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => JSON.stringify(payload) }));
  const summary = await quota.fetchSubscription(channel, "key");
  assert.equal(summary.active.length, 1);
  assert.deepEqual([summary.active[0].productName, summary.active[0].autoRenew, summary.active[0].validStart, summary.active[0].validEnd],
    ["GLM Coding Pro", false, day(-10), day(20)]);   // 非自动续费：nextRenewTime 即当前权益结束日
  assert.equal(summary.active[0].daysLeft, 21);   // 服务端日历日（UTC+8）右开：续费日当天整天过后才清零
  assert.equal(summary.all.length, 2);
  // 下一期条目不能按 billingCycle 倒推一年冒充当前期：没有 inCurrentPeriod 就没有 active
  mock.mock.restore();
  payload.data[1].inCurrentPeriod = false;
  mock = t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => JSON.stringify(payload) }));
  assert.equal((await quota.fetchSubscription(channel, "key")).active.length, 0);
  // 明细：非当前期条目原样展示 valid 的首尾日期
  const detail = await quota.fetchSubscriptionsDetail("https://bigmodel.cn", "key");
  assert.deepEqual([detail[0].validStart, detail[0].validEnd], [day(30), day(395)]);
});

test("the primary progress prefers the busiest window quota over the tool quota", async (t) => {
  const { quota } = fixture(t);
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "max", limits: [
    { type: "TIME_LIMIT", unit: 1, number: 1, percentage: 1 },
    { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 41 },
    { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 100 },
  ] } }) }));
  const overview = await quota.fetchMonitorQuota("https://bigmodel.cn", "k");
  assert.deepEqual([overview.primary.unit, overview.primary.percentage], [3, 100]);
});

test("httpJson treats non-JSON, oversized and interrupted bodies as errors instead of empty data", async (t) => {
  const { quota } = fixture(t);
  let mock = t.mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, text: async () => "<html>login</html>" }));
  await assert.rejects(quota.httpJson("GET", "https://bigmodel.cn/x"), (e) => e.code === "parse_error");
  mock.mock.restore();
  // 超过 4MB 的响应体：按字节上限截断
  const big = "x".repeat(quota.MAX_BODY_BYTES + 1024);
  mock = t.mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, body: { getReader() {
    let sent = false;
    return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: new TextEncoder().encode(big) })), cancel: async () => {}, releaseLock() {} };
  } } }));
  await assert.rejects(quota.httpJson("GET", "https://bigmodel.cn/x"), (e) => e.code === "body_too_large");
  const streamOf = (text) => ({ ok: true, status: 200, body: { getReader() {
    let sent = false;
    return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: new TextEncoder().encode(text) })), cancel: async () => {}, releaseLock() {} };
  } } });
  const padded = (size) => '{"pad":"' + "x".repeat(size - 10) + '"}';   // 恰好 size 字节的合法 JSON
  mock = t.mock.method(globalThis, "fetch", async () => streamOf(padded(quota.MAX_BODY_BYTES)));
  assert.deepEqual(await quota.httpJson("GET", "https://bigmodel.cn/x"), { pad: "x".repeat(quota.MAX_BODY_BYTES - 10) });   // 正好压线照常返回
  mock.mock.restore();
  mock = t.mock.method(globalThis, "fetch", async () => streamOf(padded(quota.MAX_BODY_BYTES + 1)));
  await assert.rejects(quota.httpJson("GET", "https://bigmodel.cn/x"), (e) => e.code === "body_too_large");   // 多 1 字节就拒绝
  mock.mock.restore();
  // 读体中途断开：按网络错误（code:"network"），不抛原生异常
  mock = t.mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, text: async () => { throw new TypeError("terminated"); } }));
  await assert.rejects(quota.httpJson("GET", "https://bigmodel.cn/x"), (e) => e.code === "network");
  mock.mock.restore();
  // 非 200：带 status
  mock = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 403, text: async () => "" }));
  await assert.rejects(quota.httpJson("GET", "https://bigmodel.cn/x"), (e) => e.status === 403);
});

/* ---------- 主进程接线（带文件尾部真实的 before-quit / quit 监听） ---------- */

test("quota refresh is single-flight, and stays off once a switch is pending", async (t) => {
  const h = switchFixture(t);
  const pending = [];
  const queries = t.mock.method(h.quota, "queryAccountQuotas", () => new Promise((resolve) => { pending.push(resolve); }));
  t.mock.method(h.quota, "getCurrentQuotaCached", async () => ({ ok: false }));
  const first = h.eval("ahRefresh()");
  const second = h.eval("ahRefresh()");
  assert.equal(queries.mock.calls.length, 1);   // 单飞：第二拍不得再起一轮查询
  assert.equal(await second, false);
  pending.forEach((done) => done([]));
  assert.equal(await first, true);
  // 切换受理：在途工作被中止，待退出期间不再起刷新
  h.app.quit = () => {};
  await requestUse(h, h.targetId);
  assert.equal(h.eval("ahWork"), null);
  const during = h.eval("ahRefresh()");
  assert.equal(queries.mock.calls.length, 1);   // 待切换期间不得再起查询
  assert.equal(await during, false);
});

test("account-hub requests validate their parameters before touching storage", async (t) => {
  const h = mainFixture(t);
  h.setEnabled(true);
  const last = () => h.messages.at(-1);
  await h.eval('handleAccountHubRequest({action:"account-hub-capture",requestId:"a",name:7}, {})');
  assert.equal(last().ok, false);
  assert.match(last().error, /必须是文本/);
  await h.eval('handleAccountHubRequest({action:"account-hub-capture",requestId:"b",name:"' + "x".repeat(25) + '"}, {})');
  assert.equal(last().ok, false);
  assert.match(last().error, /24/);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"c",key:"enabled",value:"yes"}, {})');
  assert.equal(last().ok, false);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"d",key:"refreshMinutes",value:0}, {})');
  assert.equal(last().ok, false);
  assert.match(last().error, /1 到 60/);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"d2",key:"refreshMinutes",value:61}, {})');
  assert.equal(last().ok, false);
  await h.eval('handleAccountHubRequest({action:"account-hub-rename",requestId:"e",id:"nope",label:5}, {})');
  assert.equal(last().ok, false);
  assert.match(last().error, /必须是文本/);
  assert.deepEqual(h.order, []);   // 被拒的参数一个都没落盘
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"ok1",key:"enabled",value:false}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"ok2",key:"refreshMinutes",value:7}, {})');
  assert.equal(last().ok, true);
  assert.deepEqual(h.order, ['config:{"account_hub_enabled":false}', 'config:{"account_hub_refresh_minutes":7}']);
});

test("remote bridge and capsule preference writes clamp and default like the frame reader", async (t) => {
  const h = mainFixture(t);
  h.setEnabled(true);
  const last = () => h.messages.at(-1);
  // 额度条夹取：0..3 之外按边界收，非法输入归 0；布尔项严格布尔
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"b1",key:"capsuleBars",value:9}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"b2",key:"capsuleBars",value:"x"}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"b3",key:"capsuleBars",value:-1}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"b4",key:"capsuleDot",value:"yes"}, {})');
  assert.equal(last().ok, true);
  assert.deepEqual(h.order, ['config:{"ah_capsule_bars":3}', 'config:{"ah_capsule_bars":0}',
    'config:{"ah_capsule_bars":0}', 'config:{"ah_capsule_dot":false}']);
  // 预设一键写全四键；未知的方案值不落盘
  h.order.length = 0;
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"p1",key:"capsuleScheme",value:"minimal"}, {})');
  assert.equal(last().ok, true);
  assert.deepEqual(h.order, ['config:{"ah_capsule_dot":true,"ah_capsule_name":true,"ah_capsule_tier":false,"ah_capsule_bars":0}']);
  h.order.length = 0;
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"p2",key:"capsuleScheme",value:"fancy"}, {})');
  assert.equal(last().ok, false);
  assert.deepEqual(h.order, []);
  // 远控开关严格布尔；账号缺省归 current、字符串去空白
  h.order.length = 0;
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"r1",key:"remoteControl",value:"yes"}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"r2",key:"remoteAccount",value:null}, {})');
  assert.equal(last().ok, true);
  await h.eval('handleAccountHubRequest({action:"account-hub-set",requestId:"r3",key:"remoteAccount",value:" acc1 "}, {})');
  assert.equal(last().ok, true);
  assert.deepEqual(h.order, ['config:{"remote_control_enabled":false}', 'config:{"remote_control_account_id":"current"}',
    'config:{"remote_control_account_id":"acc1"}']);
  // 帧读取端：缺省键=全开 3 条，非法 bars 夹取；沙箱切片内桥未声明也不能炸（ahFrame 不抛）
  h.order.length = 0;
  const plain = (v) => JSON.parse(JSON.stringify(v));   // 跨 VM realm 的对象先落回本 realm 再比
  const frame = await h.eval('ahFrame()');
  assert.deepEqual(plain(frame.settings.capsule), { dot: true, name: true, tier: true, bars: 3 });
  assert.deepEqual(plain(frame.remote), { enabled: false, accountId: "current", state: null });
  await h.eval('readCfgCached().ah_capsule_bars = 9; readCfgCached().ah_capsule_tier = false;');
  assert.deepEqual(plain(await h.eval('ahCapsulePrefs()')), { dot: true, name: true, tier: false, bars: 3 });
  // 桥懒加载（切片内未 require）时不得把已开启的远控设置显示成关；state 为 null 走「尚未生效」
  await h.eval('readCfgCached().remote_control_enabled = true; readCfgCached().remote_control_account_id = " acc9 ";');
  assert.deepEqual(plain(await h.eval('ahFrame().remote')), { enabled: true, accountId: "acc9", state: null });
});

test("an unarmed switch is dropped by a plain quit: the first before-quit stage never writes", async (t) => {
  const h = switchFixture(t);
  h.app.quit = () => {};   // 退出挂起：回执后的 30ms 定时器没到，pending 还没 armed
  await requestUse(h, h.targetId);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.eval("ahPendingSwitch.armed"), false);
  h.app.emit("before-quit");
  assert.equal(h.eval("ahPendingSwitch"), null);
  assert.equal(h.timers.size, 0);
  h.app.emit("quit", {}, 0);
  assert.equal(h.core.currentAccount().userId, "first");
  assert.equal(h.app.relaunch.mock.calls.length, 0);
});

test("at the final quit the plugin stops its resident work before the login files are written", async (t) => {
  const h = switchFixture(t);
  h.app.quit = () => {};
  const real = h.core.switchSnapshot;
  t.mock.method(h.core, "switchSnapshot", (...args) => { h.order.push("switch"); return real(...args); });
  await requestUse(h, h.targetId);
  h.fire(30);
  assert.equal(h.eval("ahPendingSwitch.armed"), true);
  h.app.emit("before-quit");
  assert.deepEqual(h.order, []);   // 首拍可能被宿主取消：不写盘，也不提前停常驻
  assert.equal(h.eval("shuttingDown"), false);
  h.app.emit("quit", {}, 0);
  assert.deepEqual(h.order, ["stop-resident", "switch"]);
  assert.equal(h.core.currentAccount().userId, "second");
  assert.deepEqual([h.core.readLastSwitch().state, h.core.readLastSwitch().ok], ["done", true]);
  assert.equal(h.app.relaunch.mock.calls.length, 1);
  assert.equal(h.eval("ahRefreshTimer"), null);
  assert.equal(h.timers.size, 0);
});

test("a host cancel on an asynchronous quit prompt cancels the switch at once", async (t) => {
  const h = switchFixture(t);
  const prompt = async (opts) => ({ response: opts.cancelId });
  h.dialog.showMessageBox = prompt;
  h.app.quit = () => { h.dialog.showMessageBox({ type: "question", cancelId: 1 }); };
  await requestUse(h, h.targetId);
  h.fire(30);
  assert.equal(h.dialog.showMessageBox, prompt);   // 包装已在 app.quit() 返回后还原
  assert.equal(h.eval("ahPendingSwitch !== null"), true);   // 异步框还没答
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.equal(h.eval("ahPendingSwitch"), null);
  assert.equal(h.eval("ahMessage"), "账号切换已取消");
  assert.equal(h.timers.size, 0);
  h.app.emit("quit", {}, 0);   // 之后用户主动退出：不会触发已取消的切换
  assert.equal(h.core.currentAccount().userId, "first");
  assert.equal(h.app.relaunch.mock.calls.length, 0);
});

test("the first frame is pushed to a window after injection only while enabled, stamped for ordering", (t) => {
  const h = mainFixture(t);
  const wc = { isDestroyed: () => false, executeJavaScript: t.mock.fn(() => Promise.resolve()) };
  h.ctx.wc = wc;
  h.eval("ahPushFrame(wc)");
  assert.equal(wc.executeJavaScript.mock.calls.length, 0);   // 未启用：零请求
  h.setEnabled(true);
  h.eval("ahPushFrame(wc)");
  const js = wc.executeJavaScript.mock.calls[0].arguments[0];
  const head = "window.__zuAhFrame && window.__zuAhFrame(";
  assert.equal(js.startsWith(head), true);
  const frame = JSON.parse(js.slice(head.length, -1));
  assert.equal(frame.enabled, true);
  assert.equal(typeof frame.at, "number");
});

test("enabling the hub reconciles an interrupted switch before the first refresh", async (t) => {
  const h = mainFixture(t);
  t.mock.method(h.core, "ensureV2KeyWarm", () => Promise.resolve());
  const reconcile = t.mock.method(h.core, "reconcileLastSwitch", () => ({ interrupted: true, repaired: true }));
  const refresh = t.mock.method(h.quota, "queryAccountQuotas", async () => []);
  t.mock.method(h.quota, "getCurrentQuotaCached", async () => ({ ok: false }));
  h.setEnabled(true);
  h.eval("ahApplyAutoRefresh()");
  await new Promise(setImmediate);
  assert.equal(reconcile.mock.calls.length, 1);
  assert.equal(h.eval("ahMessage"), "上次切换被中断，已按当前登录态补齐套餐家族");
  assert.equal(refresh.mock.calls.length, 1);
});

test("only a strict boolean true enables the hub; every other value stays off", async (t) => {
  const h = mainFixture(t);
  for (const value of ["true", 1, "yes", null, {}, undefined]) {
    h.setEnabled(value);
    assert.equal(h.eval("ahFrame().enabled"), false, String(value));
    assert.equal(await h.eval("ahRefresh()"), false, String(value));
  }
  h.setEnabled(true);
  assert.equal(h.eval("ahFrame().enabled"), true);
  assert.equal(h.eval("ahFrame().at > 0"), true);
});

test("a decryptor rebuilt after a quota-client hot swap warms its key at once", (t) => {
  const { core } = fixture(t);
  assert.equal(core.safeDecrypt("plain"), "plain");   // 首次构建不预热（启用时由 ensureV2KeyWarm 负责）
  const resolved = require.resolve("../quota-client.cjs");
  delete require.cache[resolved];
  t.after(() => { delete require.cache[resolved]; });
  const fresh = require(resolved);
  const warm = t.mock.fn();
  t.mock.method(fresh, "makeHostDecryptor", () => ({ ensureKey: warm, decrypt: (v) => "decoded:" + v }));
  assert.equal(core.safeDecrypt("first"), "decoded:first");   // 发现模块换了：重建并立刻预热
  assert.equal(core.safeDecrypt("second"), "decoded:second");
  assert.equal(warm.mock.calls.length, 1);   // 只在重建那一拍预热一次
});

test("a reconcile that hits a transient error keeps the pending record for the next start", (t) => {
  const { core, hostSettings } = fixture(t);
  const second = identity("zai", "second");
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(second)));
  core.writeLastSwitch({ state: "pending", at: 1, targetKey });
  const real = fs.readFileSync;
  let busy = true;
  const spy = t.mock.method(fs, "readFileSync", (file, ...rest) => {
    if (busy && String(file) === hostSettings) { const err = new Error("fixture: file is busy"); err.code = "EBUSY"; throw err; }
    return real(file, ...rest);
  });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: false, failed: true });
  busy = false;
  spy.mock.restore();
  assert.equal(core.readLastSwitch().state, "pending");   // 瞬态错误不收尾
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "bigmodel");
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });   // 下次启动补齐
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "zai");
  assert.equal(core.readLastSwitch().state, "done");
});

/* ---------- 第 2 轮复审（主进程状态机）的补充用例 ---------- */

test("a late auto-refresh start does nothing once the plugin is shutting down", async (t) => {
  const h = mainFixture(t);
  let warm;
  t.mock.method(h.core, "ensureV2KeyWarm", () => new Promise((resolve) => { warm = resolve; }));
  const reconcile = t.mock.method(h.core, "reconcileLastSwitch", () => null);
  const queries = t.mock.method(h.quota, "queryAccountQuotas", async () => []);
  h.setEnabled(true);
  h.eval("ahApplyAutoRefresh()");
  h.app.emit("before-quit");   // 普通退出：插件开始收尾，密钥预热还没回来
  warm();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(reconcile.mock.calls.length, 0);
  assert.equal(queries.mock.calls.length, 0);
  assert.equal(h.eval("ahRefreshTimer"), null);
  assert.equal(h.timers.size, 0);
});

test("no fallback timer is registered once the pending switch has been cancelled", async (t) => {
  const h = switchFixture(t);
  h.app.quit = () => {};
  let deliver;
  h.ctx.deliverPluginRequest = (_wc, requestId, result) => { h.messages.push({ requestId, ...result }); return new Promise((resolve) => { deliver = resolve; }); };
  await requestUse(h, h.targetId);
  assert.equal(h.eval("ahPendingSwitch !== null"), true);
  h.eval("ahCancelSwitch(ahPendingSwitch, 'cancelled')");
  assert.equal(h.timers.size, 0);   // 800ms 兜底随取消清掉
  deliver(true);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(h.timers.size, 0);   // 迟到的回执不再登记 30ms 兜底
});

test("a confirmed switch that cannot be applied at exit leaves a failure record", async (t) => {
  const h = switchFixture(t);
  h.app.quit = () => {};
  await requestUse(h, h.targetId);
  h.fire(30);
  assert.equal(h.eval("ahPendingSwitch.armed"), true);
  h.setEnabled(false);   // 确认退出后、最终退出前功能被关掉
  h.app.emit("quit", {}, 0);
  assert.equal(h.core.currentAccount().userId, "first");   // 没写
  assert.equal(h.app.relaunch.mock.calls.length, 0);
  assert.deepEqual([h.core.readLastSwitch().state, h.core.readLastSwitch().ok, h.core.readLastSwitch().error],
    ["done", false, "switch not applied: disabled"]);   // 留一条失败记录
});

test("a skipped switch does not erase the pending journal of an interrupted switch", async (t) => {
  const h = switchFixture(t);
  h.app.quit = () => {};
  // 上次切换停在写盘中途、对账还没完成：待决记录仍在盘上，是下次启动补齐套餐家族的唯一依据
  const pendingRecord = { state: "pending", at: 1, mode: "switch", id: "older", label: "older", targetKey: "k".repeat(40) };
  h.core.writeLastSwitch(pendingRecord);
  await requestUse(h, h.targetId);
  h.fire(30);
  assert.equal(h.eval("ahPendingSwitch.armed"), true);
  h.setEnabled(false);
  h.app.emit("quit", {}, 0);
  assert.equal(h.core.currentAccount().userId, "first");
  assert.deepEqual(h.core.readLastSwitch(), pendingRecord);   // 失败记录不得抹掉待决记录
});

test("an oversized manual key is rejected before any request", async (t) => {
  const h = switchFixture(t);
  h.setEnabled(true);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("fixture: must not be called"); });
  await h.eval(`handleAccountHubRequest({action:"account-hub-apikey",requestId:"key",id:${JSON.stringify(h.targetId)},key:"${"k".repeat(300)}"}, {})`);
  assert.equal(h.messages.at(-1).ok, false);
  assert.match(h.messages.at(-1).error, /过长/);
  assert.equal(fetchMock.mock.calls.length, 0);
});

test("a reconcile does not overwrite host settings that changed while it was reading", (t) => {
  const { core, hostSettings } = fixture(t);
  const second = identity("zai", "second");
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  core.writeLastSwitch({ state: "pending", at: 1, targetKey: core.accountKeyOf(core.readChannel(JSON.parse(second))) });
  const real = fs.readFileSync;
  let reads = 0;
  const spy = t.mock.method(fs, "readFileSync", (file, ...rest) => {
    const out = real(file, ...rest);
    // 第 2 次读（写前读回）时宿主已经又写了一次设置
    return String(file) === hostSettings && ++reads === 2 ? out.replace('"other":123', '"other":123,"hostNewer":1') : out;   // JSON.stringify 的默认分隔符没有空格
  });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: false, conflict: true });
  spy.mock.restore();
  assert.equal(core.readLastSwitch().state, "pending");   // 没收尾，下次启动再试
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "bigmodel");
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
});

/* ---------- 第 2 轮复审（测试有效性）锁住的契约 ---------- */

test("reconcile never rewrites the plan family for a login that is not the switch target", (t) => {
  const { core, hostSettings } = fixture(t);
  const second = identity("zai", "second");
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(second)));
  // 当前登录仍是 bigmodel「first」，而设置里的套餐家族已经是 zai（与当前登录不一致）：
  // 这不是「目标已换、家族没同步」，对账不得按非目标登录改写宿主设置
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const base = JSON.parse(fs.readFileSync(hostSettings, "utf8"));
  fs.writeFileSync(hostSettings, JSON.stringify({ ...base, providerFamilyDomain: "zai" }));
  core.writeLastSwitch({ state: "pending", at: 1, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: false });
  assert.equal(JSON.parse(fs.readFileSync(hostSettings, "utf8")).providerFamilyDomain, "zai");
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok, core.readLastSwitch().outcome], ["done", false, "not-applied"]);
});

test("reconcile only closes the record when the family is already in sync", (t) => {
  const { core } = fixture(t);
  const second = identity("zai", "second");
  fs.writeFileSync(core.CREDENTIALS_FILE, second);
  const targetKey = core.accountKeyOf(core.readChannel(JSON.parse(second)));
  core.writeLastSwitch({ state: "pending", at: 1, targetKey });
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: true });
  core.writeLastSwitch({ state: "pending", at: 2, targetKey });   // 家族已同步：只收尾
  assert.deepEqual(core.reconcileLastSwitch(), { interrupted: true, repaired: false });
  assert.deepEqual([core.readLastSwitch().outcome, core.readLastSwitch().ok], ["consistent", true]);
});

test("the pending journal is on disk before the backup is written", (t) => {
  const { core } = fixture(t);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("zai", "second"));
  const { id } = core.captureSnapshot();
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("bigmodel", "first"));
  const rename = fs.renameSync;
  const journalAtBackup = [];
  const spy = t.mock.method(fs, "renameSync", (from, to) => {
    // 写备份那一刻，待决记录必须已经落盘：写盘中途崩溃后 reconcile 才有依据
    if (to === core.BACKUP_FILE) journalAtBackup.push(JSON.parse(fs.readFileSync(core.LAST_SWITCH_FILE, "utf8")).state);
    return rename(from, to);
  });
  core.switchSnapshot(core.loadSnapshot(id), undefined, { mode: "switch", id, label: "zai" });
  spy.mock.restore();
  assert.deepEqual(journalAtBackup, ["pending"]);
  assert.equal(core.readLastSwitch().state, "done");
});

/* ---------- 巡检修复（WDA-68/71/75） ---------- */

test("WDA-68: ensureDataDir allows remote-control-state.json on cold start and still rejects foreign files", (t) => {
  const { core } = fixture(t);
  // 必须在首次 ensureDataDir（privateReady===false）之前先写入文件，才能真正走到 cacheFile 白名单扫描
  fs.mkdirSync(core.DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(core.DATA_DIR, "remote-control-state.json"), JSON.stringify({ ok: true }));
  assert.doesNotThrow(() => core.ensureDataDir());

  // 负对照：全新夹具下未登记的陌生文件必须被 ensureDataDir 拒绝
  const { core: core2 } = fixture(t);
  fs.mkdirSync(core2.DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(core2.DATA_DIR, "stranger.json"), "{}");
  assert.throws(() => core2.ensureDataDir(), /独立的数据目录/);
});

test("WDA-71: quota cache retains stale summary across consecutive failures and fetchDetail rejects expiring family token", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, credentials);
  let fail = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!fail && url.endsWith("/usage/quota/limit")) return { ok: true, text: async () => JSON.stringify({ code: 0, data: { level: "Pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 41 }] } }) };
    throw new Error("fixture: offline");
  });
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const source = { id: "one", snapshot: { credentials }, apiKey: key };
  await quota.queryAccountQuotas([source], { force: true });
  fail = true;
  await quota.queryAccountQuotas([source], { force: true });
  const after1 = quota.getSavedQuota("one", source.snapshot, key);
  assert.equal(after1.stale, true);
  assert.equal(after1.limits.length, 1);
  // 第二次连续失败仍必须保留上次成功摘要（不能因前一次 previous.error 存在而清空 limits）
  await quota.queryAccountQuotas([source], { force: true });
  const after2 = quota.getSavedQuota("one", source.snapshot, key);
  assert.equal(after2.stale, true, "第二次连续失败仍保留上次成功摘要");
  assert.equal(after2.limits.length, 1);
  assert.ok(after2.error);

  // fetchDetail：familyToken 临期（<60s）时，降级拉资料腿不得调用 getCustomerInfo
  const hitUrls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    hitUrls.push(String(url));
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: {} }) };
  });
  const expSoon = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 10 })).toString("base64url");
  const expiringJwt = `eyJhbGciOiJIUzI1NiJ9.${expSoon}.sig`;
  const expCreds = identity("bigmodel", "exp", { "oauth:bigmodel:access_token": expiringJwt });
  const detail = await quota.fetchDetail({ id: "exp", snapshot: { credentials: expCreds } });
  assert.equal(hitUrls.some((u) => u.includes("getCustomerInfo")), false, "临期 familyToken 不得在详情降级腿外发 getCustomerInfo");
  assert.equal(detail.customer, null);
});

test("WDA-75: remoteAccount rejects invalid account ids before writing config and accepts valid ids", async (t) => {
  const h = switchFixture(t);
  h.setEnabled(true);
  for (const bad of ["../escape", "a b", "bad/id", "x".repeat(81)]) {
    await h.eval(`handleAccountHubRequest({action:"account-hub-set",key:"remoteAccount",value:${JSON.stringify(bad)},requestId:"r1"}, {})`);
    const msg = h.messages.at(-1);
    assert.equal(msg.ok, false, "非法远控账号 ID 被拒: " + bad);
    assert.equal(msg.error, "远控账号标识不合法", "命中的是 remoteAccount 白名单校验而非 unknown action");
  }
  for (const okId of ["acc_1-ok", "current"]) {
    await h.eval(`handleAccountHubRequest({action:"account-hub-set",key:"remoteAccount",value:${JSON.stringify(okId)},requestId:"r2"}, {})`);
    assert.equal(h.messages.at(-1).ok, true, "合法远控账号 ID 放行: " + okId);
  }
});


test("a backup or settings file changed between read and write aborts the switch at that step", (t) => {
  const { core } = fixture(t);
  fs.writeFileSync(core.CREDENTIALS_FILE, identity("zai", "second"));
  const { id } = core.captureSnapshot();
  const original = identity("bigmodel", "first");
  fs.writeFileSync(core.CREDENTIALS_FILE, original);
  const real = fs.readFileSync;
  // (1) 备份文件读完就被别人写了：第一步就中止，凭据不动
  fs.mkdirSync(core.BACKUP_DIR, { recursive: true });
  fs.writeFileSync(core.BACKUP_FILE, "old");
  let backupReads = 0;
  let spy = t.mock.method(fs, "readFileSync", (file, ...rest) => {
    const out = real(file, ...rest);
    return String(file) === core.BACKUP_FILE && ++backupReads === 2 ? "someone-else" : out;
  });
  assert.throws(() => core.switchSnapshot(core.loadSnapshot(id), undefined, { mode: "switch", id }), /原登录态已保留/);
  spy.mock.restore();
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), original);
  assert.equal(fs.readFileSync(core.BACKUP_FILE, "utf8"), "old");
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok], ["done", false]);
  // (2) 跨家族切换写到设置那一步才发现宿主改了设置：凭据回滚，备份撤掉
  fs.unlinkSync(core.BACKUP_FILE);
  let settingReads = 0;
  spy = t.mock.method(fs, "readFileSync", (file, ...rest) => {
    const out = real(file, ...rest);
    return String(file) === core.SETTING_FILE && ++settingReads === 2 ? out.replace('"providerFamilyDomain":"bigmodel"', '"providerFamilyDomain":"zai","hostNewer":1') : out;
  });
  assert.throws(() => core.switchSnapshot(core.loadSnapshot(id), undefined, { mode: "switch", id }), /原登录态已保留/);
  spy.mock.restore();
  assert.equal(fs.readFileSync(core.CREDENTIALS_FILE, "utf8"), original);
  assert.equal(fs.existsSync(core.BACKUP_FILE), false);
  assert.deepEqual([core.readLastSwitch().state, core.readLastSwitch().ok], ["done", false]);
});

test("a failure only keeps a previous summary that actually carries quota bars", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" });
  const key = "a".repeat(32) + "." + "b".repeat(16);
  const source = { id: "one", snapshot: { credentials }, apiKey: key };
  const { key: cacheKey, sourceTag } = quota.savedQuotaSource("one", source.snapshot, key);
  core.ensureDataDir();
  fs.writeFileSync(core.QUOTA_CACHE_FILE, JSON.stringify({ [cacheKey]: { fetchedAt: 1, sourceTag, level: "Pro" } }));   // 没有额度行的残留条目
  t.mock.method(globalThis, "fetch", async () => { throw new Error("fixture: offline"); });
  await quota.queryAccountQuotas([source]);   // 缓存不新鲜 → 真去查 → 失败
  const entry = quota.getSavedQuota("one", source.snapshot, key);
  assert.equal(entry.stale, undefined);   // 没有可保留的摘要：只留错误
  assert.equal(entry.level, undefined);
  assert.ok(entry.error);
});

test("a credential change during manual key verification is not saved", async (t) => {
  const h = switchFixture(t);
  h.setEnabled(true);
  const key = "a".repeat(32) + "." + "b".repeat(16);
  t.mock.method(h.quota, "verifyManualKey", async () => {   // 验证期间快照被重新保存
    fs.writeFileSync(h.core.snapPath(h.targetId), JSON.stringify({ credentials: identity("zai", "second", { zcodejwttoken: "renewed" }) }));
  });
  await h.eval(`handleAccountHubRequest({action:"account-hub-apikey",requestId:"key",id:${JSON.stringify(h.targetId)},key:"${key}"}, {})`);
  assert.equal(h.messages.at(-1).ok, false);
  assert.match(h.messages.at(-1).error, /账号状态已更新/);
  const planKey = h.core.planKeyOf(h.core.readChannel(h.core.parseJsonText(h.core.loadSnapshot(h.targetId).credentials)));
  assert.equal(h.core.getApiKey(h.targetId, planKey), null);
});

test("every fallback and polling timer of the account hub is unreferenced", async (t) => {
  const h = switchFixture(t);
  t.mock.method(h.core, "ensureV2KeyWarm", () => Promise.resolve());
  const queries = t.mock.method(h.quota, "queryAccountQuotas", async () => []);
  t.mock.method(h.quota, "getCurrentQuotaCached", async () => ({ ok: false }));
  h.app.quit = () => {};
  assert.equal(h.unrefCount(), 0);
  h.eval("ahApplyAutoRefresh()");   // 10 秒兜底
  assert.equal(h.unrefCount(), 1);
  h.fire(10000);                    // 周期拍
  await new Promise(setImmediate);
  assert.equal(h.unrefCount(), 2);
  assert.equal(queries.mock.calls.length, 1);
  await requestUse(h, h.targetId);  // 800ms 兜底 + 回执后的 30ms 兜底
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(h.unrefCount(), 4);
  h.fire(30);                       // 进入退出确认：30 秒过期兜底
  assert.equal(h.eval("ahPendingSwitch.armed"), true);
  assert.equal(h.unrefCount(), 5);
});

/* ---------- 贡献者追加提交（d4541ae6）并入后的契约 ---------- */

test("the account display name prefers a nickname over an email-style label", (t) => {
  const { core } = fixture(t);
  const withUser = (extra) => identity("zai", "second", { "oauth:zai:user_info": JSON.stringify({ user_id: "second", displayName: "阿刻", ...extra }) });
  // 新快照：指纹 label 昵称优先（手机号登录的邮箱是 xxx@phone.local，不当显示名）
  fs.writeFileSync(core.CREDENTIALS_FILE, withUser({ email: "13800000000@phone.local" }));
  const { id } = core.captureSnapshot();
  assert.equal(core.listAccounts()[0].label, "阿刻");
  // 旧快照：label 当年按邮箱存——含 s 的域名也是邮箱，有昵称就用昵称
  for (const old of ["13800000000@phone.local", "abc@sina.com", "someone@sample.org"]) {
    const meta = JSON.parse(fs.readFileSync(core.metaPath(id), "utf8"));
    fs.writeFileSync(core.metaPath(id), JSON.stringify({ ...meta, label: old }));
    assert.equal(core.listAccounts()[0].label, "阿刻", old);
  }
  // 手填备注照常优先（备注经改名接口写入；重新保存快照不动已有备注）
  core.renameAccount(id, "工作号");
  assert.equal(core.listAccounts().find((a) => a.id === id).label, "工作号");
});

test("subscription detail passes the paid and renewal price through as numbers only", async (t) => {
  const { quota } = fixture(t);
  const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => JSON.stringify({ code: 0, data: [
    { productName: "GLM Coding Max", version: "v2", status: "VALID", inCurrentPeriod: true, billingCycle: "annually", autoRenew: 1,
      valid: `${day(-10)} 10:00:00-${day(355)} 10:00:00`, initialPrice: 5628, actualPrice: 4999, renewPrice: "5628" },
  ] }) }));
  const [entry] = await quota.fetchSubscriptionsDetail("https://bigmodel.cn", "key");
  // 单位是元，原样透传；非数值不透传
  assert.deepEqual([entry.initialPrice, entry.actualPrice, entry.renewPrice], [5628, 4999, null]);
});

test("the Windows ACL fixture leaves the real platform behind for the rest of the file", () => {
  // aclFixture 把 process.platform 强制成 win32 才能走到 ACL 分支：收尾必须还原，否则 macOS / Linux 上
  // 后面的用例都会按 Windows 分支跑（在 Windows 上本用例恒绿，由 POSIX 的 CI 兜底）
  assert.equal(process.platform, REAL_PLATFORM);
});
