"use strict";
/* tests/community-oauth.test.cjs —— T061 OAuth 设备码授权回归（community-oauth.cjs）。全部 Mock：
 * HTTP 走注入的假 transport、时钟走注入的假 now、存储走临时目录（用真实 fs 才能断言 0600 权限位）；
 * 零真实网络（绝不请求 github.com／api.github.com）、零 gh、零子进程。
 * 覆盖：成功链（start→pending→slow_down→authorized→GET /user→0600 落盘）、interval 遵守与 +5s
 * 退避（上限 30s）、expired_token／access_denied／网络错／超时、取消后迟到回包不落盘、在途互斥、
 * 会话过期、坏文件自愈与显式 write/read/clear、token／device_code 绝不进回包与日志（文件是唯一
 * 落点且不含 device_code）、redact 脱敏、bearerExec 对写入／上传链每种 argv 形态（200／403／404／
 * 超时 kill／网络错／未知形态不猜）、环境变量覆盖 client_id（合法生效、非法回退常量）、静态守卫。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-oauth.cjs");
const { createCommunityOAuth, redact } = require(MODULE_PATH);

const DEFAULT_CLIENT_ID = "178c6fc778ccc68e1d6a";   // GitHub CLI 公开 OAuth App client_id（公开值）
const FAKE_TOKEN = "gho_" + "x".repeat(36);         // 明显伪造的样例 token（不是真实凭据）
const DEVICE_CODE = "DEVICECODE1234567890abcdef";   // 伪造 device_code（服务端才有的真实值形态）
const USER_BODY = JSON.stringify({ login: "octocat", id: 583231, avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4" });
const DEVICE_BODY = JSON.stringify({
  device_code: DEVICE_CODE, user_code: "ABCD-1234",
  verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
});

/* ---------- 夹具 ---------- */

/* 假 transport：按队列逐笔回放；记录每笔请求的 url/method/headers/body。零真实网络。 */
function makeTransport() {
  const calls = [];
  const queue = [];
  const fake = (req) => {
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: req.body });
    const step = queue.shift();
    if (!step) return Promise.resolve({ status: 200, headers: {}, body: "{}" });
    if (step.defer) return step.defer.promise;
    if (step.reject) return Promise.reject(step.reject);
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: {}, body: step.body === undefined ? "{}" : step.body });
  };
  fake.calls = calls;
  fake.enqueue = (step) => queue.push(step);
  fake.deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  return fake;
}

function makeOAuth(transport, extra) {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-oauth-test-"));
  const logs = [];
  const clock = { t: 1700000000000 };
  clock.now = () => clock.t;
  clock.advance = (ms) => { clock.t += ms; };
  const instance = createCommunityOAuth(Object.assign({
    dataPath: dataPath,
    transport: transport,
    now: clock.now,
    log: (line) => logs.push(String(line)),
  }, extra || {}));
  return {
    instance, dataPath, logs, clock,
    storePath: path.join(dataPath, "community", "oauth.json"),
    cleanup: () => fs.rmSync(dataPath, { recursive: true, force: true }),
  };
}

function fileMode(file) {
  return fs.statSync(file).mode & 0o777;
}

/* =====================================================================
 * ① 成功链：start → pending → slow_down → authorized（GET /user）→ 0600 落盘
 * ===================================================================== */

test("① 成功链：start 请求形状与回包、pending 原样退避、slow_down +5s、authorized 前先 GET /user 核身份、0600 落盘", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: DEVICE_BODY });
  transport.enqueue({ body: JSON.stringify({ error: "authorization_pending", error_description: "not yet" }) });
  transport.enqueue({ body: JSON.stringify({ error: "slow_down", error_description: "slower" }) });
  transport.enqueue({ body: JSON.stringify({ access_token: FAKE_TOKEN, token_type: "bearer", scope: "public_repo" }) });
  transport.enqueue({ body: USER_BODY });
  const env = makeOAuth(transport);
  try {
    const initial = env.instance.status();
    assert.deepEqual(initial, { state: "none", identity: null, pendingSince: null });
    const start = await env.instance.start();
    assert.equal(start.ok, true);
    assert.equal(start.userCode, "ABCD-1234");
    assert.equal(start.verificationUri, "https://github.com/login/device");
    assert.equal(start.expiresIn, 900000);
    assert.equal(start.interval, 5000);
    assert.equal(typeof start.sessionId, "string");
    const startReq = transport.calls[0];
    assert.equal(startReq.url, "https://github.com/login/device/code");
    assert.equal(startReq.method, "POST");
    assert.equal(startReq.headers.Accept, "application/json");
    assert.ok(startReq.body.indexOf("client_id=" + DEFAULT_CLIENT_ID) >= 0, "start 请求带常量 client_id");
    assert.ok(startReq.body.indexOf("scope=public_repo") >= 0, "start 只申请 public_repo");
    assert.ok(!JSON.stringify(start).includes(DEVICE_CODE), "start 回包绝不含 device_code");
    const pendingSnap = env.instance.status();
    assert.equal(pendingSnap.state, "pending");
    assert.equal(pendingSnap.pendingSince, env.clock.now());
    assert.equal(pendingSnap.identity, null);

    const pollOne = await env.instance.poll(start.sessionId);
    assert.deepEqual(pollOne, { ok: true, status: "pending", interval: 5000 });
    const pollTwo = await env.instance.poll(start.sessionId);
    assert.deepEqual(pollTwo, { ok: true, status: "pending", interval: 10000 }, "slow_down：interval +5s 退避");
    const tokenReq = transport.calls[2];
    assert.equal(tokenReq.url, "https://github.com/login/oauth/access_token");
    assert.ok(tokenReq.body.indexOf("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code") >= 0, "token 请求带 device grant_type");
    assert.ok(tokenReq.body.indexOf("device_code=" + encodeURIComponent(DEVICE_CODE)) >= 0, "token 请求携带 device_code（只发往服务端）");
    assert.ok(!tokenReq.headers.Authorization, "token 请求不带 Authorization");

    const done = await env.instance.poll(start.sessionId);
    assert.equal(done.ok, true);
    assert.equal(done.status, "authorized");
    assert.deepEqual(done.identity, { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" });
    assert.equal(done.identityKey, "user:octocat");
    assert.ok(!JSON.stringify(done).includes(FAKE_TOKEN), "authorized 回包绝不含 token");
    const userReq = transport.calls[4];
    assert.equal(userReq.url, "https://api.github.com/user");
    assert.equal(userReq.method, "GET");
    assert.equal(userReq.headers.Authorization, "Bearer " + FAKE_TOKEN);
    assert.equal(userReq.headers.Accept, "application/vnd.github+json");

    assert.equal(env.instance.status().state, "connected");
    assert.deepEqual(env.instance.status().identity, { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" });
    const record = env.instance.record();
    assert.equal(record.token, FAKE_TOKEN);
    assert.equal(record.login, "octocat");

    /* 落盘：恰一个专用文件、0600、字段最小化、绝不含 device_code */
    assert.equal(fs.existsSync(env.storePath), true);
    /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
    if (process.platform !== "win32") assert.equal(fileMode(env.storePath), 0o600, "凭据文件 0600");
    const stored = JSON.parse(fs.readFileSync(env.storePath, "utf8"));
    assert.equal(stored.token, FAKE_TOKEN);
    assert.equal(stored.login, "octocat");
    assert.equal(stored.id, 583231);
    assert.ok(!("deviceCode" in stored) && !("device_code" in stored), "落盘绝不含 device_code");
    assert.deepEqual(Object.keys(stored).sort(), ["avatarUrl", "id", "login", "token", "updatedAt", "v"], "字段最小化");

    /* 日志只有状态机迁移与错误码：全程无 token／device_code */
    const joined = env.logs.join("\n");
    assert.ok(!joined.includes(FAKE_TOKEN), "日志无 token");
    assert.ok(!joined.includes(DEVICE_CODE), "日志无 device_code");
    assert.ok(joined.includes("authorized login=octocat"), "日志有公开 login 的迁移记录");
    /* 再读盘（模拟重启载入）：状态恢复 connected */
    const fresh = createCommunityOAuth({ dataPath: env.dataPath, transport, now: env.clock.now, log: () => {} });
    assert.equal(fresh.status().state, "connected");
    assert.equal(fresh.record().token, FAKE_TOKEN);
  } finally { env.cleanup(); }
});

test("①b slow_down 连续退避到上限 30s；服务端 interval 缺省 5s、异常值回退", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: JSON.stringify({ device_code: DEVICE_CODE, user_code: "XY12-34ZY", verification_uri: "https://github.com/login/device" }) });
  for (let i = 0; i < 6; i += 1) transport.enqueue({ body: JSON.stringify({ error: "slow_down" }) });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    assert.equal(start.interval, 5000, "interval 缺省：服务端未给按 5s");
    let last = start.interval;
    for (let i = 0; i < 6; i += 1) {
      const out = await env.instance.poll(start.sessionId);
      assert.equal(out.ok, true);
      last = out.interval;
    }
    assert.equal(last, 30000, "+5s 逐步退避，上限 30s");
  } finally { env.cleanup(); }
});

/* =====================================================================
 * ② 终止路径：access_denied／expired_token／网络错／超时／会话过期
 * ===================================================================== */

test("② access_denied 与 expired_token 终止会话：结构化错误码、状态归 none、零落盘", async () => {
  for (const [serverError, want] of [["access_denied", "denied"], ["expired_token", "expired"]]) {
    const transport = makeTransport();
    transport.enqueue({ body: DEVICE_BODY });
    transport.enqueue({ body: JSON.stringify({ error: serverError }) });
    const env = makeOAuth(transport);
    try {
      const start = await env.instance.start();
      const out = await env.instance.poll(start.sessionId);
      assert.deepEqual(out, { ok: false, error: want }, serverError);
      assert.deepEqual(env.instance.status(), { state: "none", identity: null, pendingSince: null });
      assert.equal(fs.existsSync(env.storePath), false, "终止路径零落盘");
    } finally { env.cleanup(); }
  }
});

test("② 网络错可重试：poll 网络失败会话保留，下一笔成功照常 authorized；start 网络失败状态归 none", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: DEVICE_BODY });
  transport.enqueue({ reject: Object.assign(new Error("injected"), { code: "network" }) });
  transport.enqueue({ body: JSON.stringify({ access_token: FAKE_TOKEN, token_type: "bearer", scope: "public_repo" }) });
  transport.enqueue({ body: USER_BODY });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    const failed = await env.instance.poll(start.sessionId);
    assert.deepEqual(failed, { ok: false, error: "network_error" });
    assert.equal(env.instance.status().state, "pending", "网络错：会话保留可重试");
    const done = await env.instance.poll(start.sessionId);
    assert.equal(done.ok, true);
    assert.equal(done.status, "authorized");

    const transport2 = makeTransport();
    transport2.enqueue({ reject: Object.assign(new Error("injected"), { code: "network" }) });
    const env2 = makeOAuth(transport2);
    try {
      const start2 = await env2.instance.start();
      assert.deepEqual(start2, { ok: false, error: "network_error" });
      assert.equal(env2.instance.status().state, "none");
      assert.equal(fs.existsSync(env2.storePath), false);
    } finally { env2.cleanup(); }
  } finally { env.cleanup(); }
});

test("② 超时与协议错：transport 超时按 timeout（可重试）、坏响应按 protocol、token 形状不合不落盘", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: DEVICE_BODY });
  transport.enqueue({ reject: Object.assign(new Error("injected"), { code: "timeout" }) });
  transport.enqueue({ status: 502, body: "<html>bad gateway</html>" });
  transport.enqueue({ body: JSON.stringify({ access_token: "not-a-github-token-shape", token_type: "bearer" }) });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "timeout" });
    assert.equal(env.instance.status().state, "pending", "超时可重试");
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "protocol" });
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "protocol" }, "token 形状不合按 protocol，绝不落盘");
    assert.equal(fs.existsSync(env.storePath), false);
    assert.equal(env.instance.status().state, "pending", "协议错会话保留（页面可重试或返回）");
  } finally { env.cleanup(); }
});

test("② 会话过期：超过 expires_in 后 poll 回 expired、状态归 none；status() 过期后归 none", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: JSON.stringify({ device_code: DEVICE_CODE, user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 }) });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    assert.equal(env.instance.status().state, "pending");
    env.clock.advance(901 * 1000);
    assert.equal(env.instance.status().state, "none", "status 过期即 none");
    const out = await env.instance.poll(start.sessionId);
    assert.deepEqual(out, { ok: false, error: "expired" });
  } finally { env.cleanup(); }
});

/* =====================================================================
 * ③ 取消：纪元推进，迟到回包绝不落盘；在途互斥 busy；重复发起作废旧会话
 * ===================================================================== */

test("③ 取消后迟到回包不落盘：poll 在途时 cancel，token＋身份回包被丢弃、零写盘、再 poll 为 no_session", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: DEVICE_BODY });
  const gate = transport.deferred();
  transport.enqueue({ defer: gate });
  transport.enqueue({ body: USER_BODY });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    const polling = env.instance.poll(start.sessionId);
    await new Promise((r) => setImmediate(r));
    const cancel = env.instance.cancel(start.sessionId);
    assert.deepEqual(cancel, { ok: true });
    gate.resolve({ status: 200, headers: {}, body: JSON.stringify({ access_token: FAKE_TOKEN, token_type: "bearer", scope: "public_repo" }) });
    await new Promise((r) => setImmediate(r));
    const late = await polling;
    assert.deepEqual(late, { ok: false, error: "cancelled" }, "迟到回包按 cancelled 丢弃");
    assert.equal(fs.existsSync(env.storePath), false, "取消后迟到回包绝不落盘");
    assert.deepEqual(env.instance.status(), { state: "none", identity: null, pendingSince: null });
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "no_session" });
    assert.deepEqual(env.instance.cancel(start.sessionId), { ok: false, error: "no_session" });
  } finally { env.cleanup(); }
});

test("③ 在途互斥：poll 挂起时再 poll 回 busy；再次 start 作废旧会话（迟到回包不写盘）", async () => {
  const transport = makeTransport();
  transport.enqueue({ body: DEVICE_BODY });
  const gate = transport.deferred();
  transport.enqueue({ defer: gate });
  const env = makeOAuth(transport);
  try {
    const start = await env.instance.start();
    const first = env.instance.poll(start.sessionId);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "busy" }, "在途互斥");
    /* 再次 start：旧会话作废；旧 poll 回包只算 cancelled */
    transport.enqueue({ body: DEVICE_BODY });
    const start2 = await env.instance.start();
    assert.equal(start2.ok, true);
    assert.notEqual(start2.sessionId, start.sessionId);
    gate.resolve({ status: 200, headers: {}, body: JSON.stringify({ error: "authorization_pending" }) });
    const late = await first;
    assert.deepEqual(late, { ok: false, error: "cancelled" });
    assert.deepEqual(await env.instance.poll(start.sessionId), { ok: false, error: "no_session" }, "旧会话已作废");
    transport.enqueue({ body: JSON.stringify({ error: "authorization_pending" }) });
    const still = await env.instance.poll(start2.sessionId);
    assert.equal(still.ok, true, "新会话照常轮询");
  } finally { env.cleanup(); }
});

/* =====================================================================
 * ④ 存储：坏文件自愈、显式 write／read／clear、无效形状拒写
 * ===================================================================== */

test("④ 坏文件自愈：坏 JSON／形状不对按无记录收口；下次成功授权原子替换；clear 幂等", async () => {
  const transport = makeTransport();
  const env = makeOAuth(transport);
  try {
    fs.mkdirSync(path.join(env.dataPath, "community"), { recursive: true });
    fs.writeFileSync(env.storePath, "{not json", { mode: 0o600 });
    assert.equal(env.instance.read(), null, "坏 JSON 自愈为无记录");
    assert.equal(env.instance.status().state, "none");
    fs.writeFileSync(env.storePath, JSON.stringify({ token: "garbage", login: "x", id: -5 }), { mode: 0o600 });
    assert.equal(env.instance.read(), null, "形状不对自愈为无记录");
    /* 显式 write：形状校验后落盘 0600；无效形状拒绝且零写盘 */
    const bad = env.instance.write({ token: "short", login: "octocat", id: 1, avatarUrl: null });
    assert.deepEqual(bad, { ok: false, error: "invalid_input" });
    const good = env.instance.write({ token: FAKE_TOKEN, login: "octocat", id: 583231, avatarUrl: "https://github.com/avatars/1.png", updatedAt: 42 });
    assert.equal(good.ok, true);
    if (process.platform !== "win32") assert.equal(fileMode(env.storePath), 0o600, "write 落盘 0600");
    assert.equal(env.instance.status().state, "connected");
    assert.equal(env.instance.read().updatedAt, 42);
    /* 头像白名单外置 null（身份仍成立） */
    assert.deepEqual(env.instance.write({ token: FAKE_TOKEN, login: "octocat", id: 1, avatarUrl: "https://evil.example/a.png" }),
      { ok: true });
    assert.equal(env.instance.read().avatarUrl, null, "白名单外头像置 null");
    /* clear：删文件＋清内存；再 clear 幂等 */
    const cleared = env.instance.clear();
    assert.deepEqual(cleared, { ok: true, cleared: true });
    assert.equal(fs.existsSync(env.storePath), false);
    assert.equal(env.instance.status().state, "none");
    assert.equal(env.instance.record(), null);
    assert.deepEqual(env.instance.clear(), { ok: true, cleared: false }, "clear 幂等");
  } finally { env.cleanup(); }
});

/* =====================================================================
 * ⑤ 脱敏：redact 单元；错误响应体夹带 token 形态时 stderr 已脱敏
 * ===================================================================== */

test("⑤ redact：token 家族形态与 Bearer 头替换 [REDACTED] 并截断；日志与错误文案全程无原文", () => {
  assert.equal(redact("login failed for gho_ABCDEFGHIJKLMNOPQRSTUV ghp_XYZ1234567890123456"),
    "login failed for [REDACTED] [REDACTED]");
  assert.equal(redact("Authorization: Bearer abcdef.ghijkl.123456 rejected"), "Authorization: Bearer [REDACTED] rejected");
  assert.equal(redact("github_pat_XXXXXXXXXXXXXX_YYY leaked"), "[REDACTED] leaked");
  assert.ok(redact("x".repeat(500)).length <= 200, "超长截断到 200");
  assert.equal(redact(""), "");
  assert.equal(redact(null), "");
});

/* =====================================================================
 * ⑥ bearerExec：write／upload 用到的每种 argv 形态
 * ===================================================================== */

function makeExecFixture() {
  const transport = makeTransport();
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-oauth-exec-"));
  const instance = createCommunityOAuth({ dataPath, transport, now: () => 1700000000000, log: () => {} });
  const exec = instance.bearerExecFactory(FAKE_TOKEN);
  const cleanup = () => fs.rmSync(dataPath, { recursive: true, force: true });
  return { transport, instance, exec, cleanup };
}

function execPromise(exec, args, opts) {
  return new Promise((resolve) => {
    exec.call(null, "gh", args, opts || {}, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
}

test("⑥ bearerExec 成功链：话题 POST --input／评论 GET（带 since 查询串）／PATCH --input／DELETE／-f 表单／上传 PUT -H --input —— URL、方法、头与请求体逐项核对", async () => {
  const fx = makeExecFixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-oauth-body-"));
  try {
    /* 形态 1：话题创建 ["api", <端点>, "-X", "POST", "--input", <file>] */
    const topicFile = path.join(dir, "issue.json");
    fs.writeFileSync(topicFile, JSON.stringify({ title: "T", body: "B" }), { mode: 0o600 });
    fx.transport.enqueue({ body: JSON.stringify({ number: 7 }) });
    const topic = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues", "-X", "POST", "--input", topicFile], { timeout: 15000 });
    assert.equal(topic.error, null);
    assert.equal(topic.stdout, JSON.stringify({ number: 7 }));
    assert.equal(topic.stderr, "");
    let req = fx.transport.calls[0];
    assert.equal(req.url, "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.Authorization, "Bearer " + FAKE_TOKEN);
    assert.equal(req.headers.Accept, "application/vnd.github+json");
    assert.equal(req.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.equal(req.headers["Content-Type"], "application/json");
    assert.equal(req.body, fs.readFileSync(topicFile, "utf8"), "请求体即 --input 文件内容");

    /* 形态 2：先查再重试的 GET（端点带查询串） */
    fx.transport.enqueue({ body: "[]" });
    const list = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/5/comments?since=2026-12-27T00:00:00.000Z&per_page=100"]);
    assert.equal(list.error, null);
    req = fx.transport.calls[1];
    assert.equal(req.method, "GET");
    assert.equal(req.url, "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/5/comments?since=2026-12-27T00:00:00.000Z&per_page=100");
    assert.equal(req.body, null, "GET 无请求体");
    assert.equal(req.headers["Content-Type"], undefined);

    /* 形态 3：编辑 PATCH --input */
    const patchFile = path.join(dir, "comment-edit.json");
    fs.writeFileSync(patchFile, JSON.stringify({ body: "edited" }), { mode: 0o600 });
    fx.transport.enqueue({ body: JSON.stringify({ id: 9, updated_at: "2026-01-01T00:00:00Z" }) });
    const patched = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9", "-X", "PATCH", "--input", patchFile]);
    assert.equal(patched.error, null);
    req = fx.transport.calls[2];
    assert.equal(req.method, "PATCH");
    assert.equal(req.body, JSON.stringify({ body: "edited" }));

    /* 形态 4：删除 DELETE（gh 对 204 回空 stdout） */
    fx.transport.enqueue({ status: 200, body: "" });
    const deleted = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9", "-X", "DELETE"]);
    assert.equal(deleted.error, null);
    assert.equal(deleted.stdout, "");
    req = fx.transport.calls[3];
    assert.equal(req.method, "DELETE");
    assert.equal(req.body, null);

    /* 形态 5：Reaction 的 -f 表单（content 进 URL 编码表单体，不经文件） */
    fx.transport.enqueue({ body: JSON.stringify({ id: 601 }) });
    const reaction = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/5/reactions", "-X", "POST", "-f", "content=+1"]);
    assert.equal(reaction.error, null);
    req = fx.transport.calls[4];
    assert.equal(req.method, "POST");
    assert.equal(req.headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(req.body, "content=%2B1", "-f 字段进 URL 编码表单体");

    /* 形态 6：上传链 ["api", "-X", "PUT", <端点>, "-H", "Content-Type: application/json", "--input", <file>] */
    const uploadFile = path.join(dir, "upload.json");
    fs.writeFileSync(uploadFile, JSON.stringify({ message: "m", content: "QUJD", branch: "main" }), { mode: 0o600 });
    fx.transport.enqueue({ body: JSON.stringify({ content: { download_url: "https://raw.githubusercontent.com/o/r/main/a.png" } }) });
    const uploaded = await execPromise(fx.exec, ["api", "-X", "PUT", "repos/o/r/contents/img/a.png", "-H", "Content-Type: application/json", "--input", uploadFile]);
    assert.equal(uploaded.error, null);
    req = fx.transport.calls[5];
    assert.equal(req.method, "PUT");
    assert.equal(req.url, "https://api.github.com/repos/o/r/contents/img/a.png");
    assert.equal(req.headers["Content-Type"], "application/json", "args 里的 -H 生效");
    assert.equal(req.body, fs.readFileSync(uploadFile, "utf8"));
  } finally { fx.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("⑥ bearerExec 失败链：403 stderr 带 gh 形态（forbidden 特征可判）且响应体 token 脱敏；404 同理；网络错带 OS 类码；超时 kill 带 killed:true；maxBuffer 超限；未知 argv 形态一律 EINVAL 不猜", async () => {
  const fx = makeExecFixture();
  try {
    /* 403：消息含敏感形态 → stderr 只留脱敏后的 gh 形态文案 */
    fx.transport.enqueue({ status: 403, body: JSON.stringify({ message: "Resource not accessible by integration gho_SECRETVALUE1234567890" }) });
    const denied = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/5/comments", "-X", "POST", "-f", "content=+1"]);
    assert.equal(typeof denied.error.code, "number", "HTTP 错误按数字退出码回（gh 同款）");
    assert.equal(denied.error.code, 1);
    assert.equal(denied.stdout, "");
    assert.ok(denied.stderr.indexOf("gh: HTTP 403: ") === 0, "stderr 带 gh: HTTP <status> 形态");
    assert.ok(/not accessible/i.test(denied.stderr), "403 消息保留（分类器可判 forbidden）");
    assert.ok(!denied.stderr.includes("gho_SECRETVALUE1234567890"), "响应体里的 token 形态已脱敏");
    assert.ok(denied.stderr.includes("[REDACTED]"));
    assert.ok(denied.stderr.includes("(https://api.github.com/"), "stderr 带端点 URL");

    fx.transport.enqueue({ status: 404, body: JSON.stringify({ message: "Not Found" }) });
    const missing = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9"]);
    assert.ok(/HTTP 404: Not Found/.test(missing.stderr), "404 文案（分类器可判 not_found）");

    fx.transport.enqueue({ reject: Object.assign(new Error("injected"), { code: "network", cause: "ENOTFOUND" }) });
    const netFail = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues"]);
    assert.equal(netFail.error.code, "ENOTFOUND", "网络错带 OS 类字符串码（分类器归 network）");
    assert.equal(netFail.stdout, "");

    /* 超时 kill：transport 挂起，execOpts.timeout 到点按 killed:true 回（→ unknown_outcome 语义） */
    const gate = fx.transport.deferred();
    fx.transport.enqueue({ defer: gate });
    const startedAt = Date.now();
    const slow = execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues"], { timeout: 40 });
    const killed = await slow;
    assert.ok(Date.now() - startedAt >= 30, "超时真的等了 timeout 毫秒");
    assert.equal(killed.error.killed, true, "超时 kill：killed=true");
    assert.equal(killed.stdout, "");

    /* maxBuffer：200 但回包超限 → ERR_CHILD_PROCESS_STDIO_MAXBUFFER（消费方按 output_too_large／unknown_outcome） */
    fx.transport.enqueue({ body: "y".repeat(2048) });
    const tooBig = await execPromise(fx.exec, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues"], { maxBuffer: 1024 });
    assert.equal(tooBig.error.code, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");

    /* 未知形态不猜：未知旗标／双端点／缺端点／未知命令／越界字符 */
    for (const bad of [
      ["api"],
      ["api", "repos/o/r/issues", "-Z", "x"],
      ["api", "repos/o/r/issues", "repos/o/r/pulls"],
      ["api", "-X", "POST"],
      ["git", "status"],
      ["api", "repos/o/r/issues; rm -rf /"],
      ["api", "../etc/passwd"],
      ["api", "repos/o/r/issues", "--input"],
      [],
      null,
    ]) {
      const out = await execPromise(fx.exec, bad);
      assert.equal(out.error.code, "EINVAL", "未知形态 EINVAL：" + JSON.stringify(bad));
      assert.equal(out.stdout, "");
    }
  } finally { fx.cleanup(); }
});

/* =====================================================================
 * ⑦ client_id：环境变量覆盖（合法生效、非法回退常量）
 * ===================================================================== */

test("⑦ 环境变量覆盖 client_id：20 位十六进制生效于 start 请求；非法值回退常量", async () => {
  const KEY = "ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID";
  const saved = process.env[KEY];
  try {
    process.env[KEY] = "0123456789abcdef0123";
    const transport = makeTransport();
    transport.enqueue({ body: DEVICE_BODY });
    const env = makeOAuth(transport);
    await env.instance.start();
    assert.ok(transport.calls[0].body.indexOf("client_id=0123456789abcdef0123") >= 0, "合法覆盖生效");

    const transport2 = makeTransport();
    transport2.enqueue({ body: DEVICE_BODY });
    process.env[KEY] = "not-hex!!";   // 先置非法值再建实例：clientId 在工厂构造时定死
    const env2 = makeOAuth(transport2);
    await env2.instance.start();
    assert.ok(transport2.calls[0].body.indexOf("client_id=" + DEFAULT_CLIENT_ID) >= 0, "非法值回退常量");
    env.cleanup(); env2.cleanup();
  } finally {
    if (saved === undefined) delete process.env[KEY];
    else process.env[KEY] = saved;
  }
});

/* =====================================================================
 * ⑧ 静态守卫：零子进程、零 shell、零动态执行、零明文 token 字面量
 * ===================================================================== */

test("⑧ 静态守卫：模块零 child_process／零 shell／零 eval／零明文 token 字面量；导出面恰为工厂＋redact", () => {
  const src = fs.readFileSync(MODULE_PATH, "utf8");
  for (const banned of ["child_process", "shell: true", "shell:true", "execSync", "eval(", "new Function(", "--show-token"]) {
    assert.ok(!src.includes(banned), "community-oauth.cjs 不得出现 " + banned);
  }
  assert.ok(!/gho_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}/.test(src), "零明文 token 字面量");
  assert.ok(src.includes(DEFAULT_CLIENT_ID), "公开 client_id 常量在位");
  assert.equal((src.match(/require\(\s*["']node:https["']\s*\)/g) || []).length, 1, "https 只在缺省传输内引入一次（惰性）");
  assert.deepEqual(Object.keys(require(MODULE_PATH)).sort(), ["createCommunityOAuth", "redact"]);
});
