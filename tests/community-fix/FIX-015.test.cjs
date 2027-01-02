"use strict";
/* tests/community-fix/FIX-015.test.cjs —— 切换账号隔离（A09；specs/community.md §6/§7/§9）。
 * 场景＝游客 → 连接 A → 切到 B → 退出；让 A 的某个延迟响应在切到 B（或退出）之后才到。
 * 全部 Mock：gh 走手工定序的假 execFile（回包时机由用例控制，制造「迟到回包」）、OAuth 走假
 * transport、存储走临时目录或内存模式、页面走 community-view-harness（内存拼接分片＋可编程
 * callTool）。零真实登录、零 OAuth 授权、零公开写、零 gh 子进程。
 * 覆盖：
 *   扩展侧（修复点）：① A 的 gh auth token 迟到回包不进 B 会话缓存；② 退出后 A 的令牌迟到
 *   回包不复活缓存（重连重新拉取）；③ A 的 autoConnect 迟到探测不覆盖显式连接的 B 会话。
 *   扩展侧（锁定既有隔离）：④ 退出零子进程、oauth.clear 只删本插件记录；⑤ 退出后未决授权轮询
 *   迟到回包不落盘；⑥ 缓存按账号分桶（A 写 B 读不到、A 失效不动 B、迟到 apply 落 A 桶）；
 *   ⑦ 本地收藏/已读/未读开关按账号分文件；⑧ 草稿按账号目录隔离；⑨ 写在途闸 busy 零子进程、
 *   verify 按当前身份匹配；⑩ 写请求凭据在发起时定格（迟到回包不改变已发请求的身份）。
 *   页面侧：⑪ 身份切换编辑器立即与 A 草稿分离（B 草稿回包失败也不残留）；⑫ A 的失败回包迟到
 *   不回填 B 编辑器、不落 B 草稿桶；⑬ A 的成功回包迟到不删 B 草稿、不清 B 编辑器；⑭ A 的
 *   community_status 迟到快照不把身份翻回 A／不复活已退出身份。
 * 日志纪律：断言日志零令牌字面量。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN_DIR = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityAuth } = require(path.join(PLUGIN_DIR, "community-auth.cjs"));
const { createCommunityOAuth } = require(path.join(PLUGIN_DIR, "community-oauth.cjs"));
const { createCommunityCache } = require(path.join(PLUGIN_DIR, "community-cache.cjs"));
const { createCommunityLocal } = require(path.join(PLUGIN_DIR, "community-local.cjs"));
const { createCommunityWriter, createDraftStore } = require(path.join(PLUGIN_DIR, "community-write.cjs"));
const H = require(path.join(__dirname, "..", "helpers", "community-view-harness.cjs"));

/* ---------- 夹具（扩展侧） ---------- */

const ALICE_BODY = JSON.stringify({ login: "alice", id: 11, avatar_url: null });
const BOB_BODY = JSON.stringify({ login: "bob", id: 22, avatar_url: null });
const TOKEN_A = "gho_" + "a".repeat(36);   // 伪造样例（非真实凭据）
const TOKEN_B = "gho_" + "b".repeat(36);

/* 手工定序假 execFile：每次调用登记 (cmd,args,opts,cb)，用例按序 settle 制造迟到回包。 */
function makeDeferredGh() {
  const calls = [];
  const fake = (cmd, args, opts, cb) => {
    const entry = {
      cmd, args: args.slice(), opts: Object.assign({}, opts), settled: false,
      settle(outcome) {
        if (this.settled) return;
        this.settled = true;
        cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr);
      },
    };
    calls.push(entry);
    return entry;
  };
  fake.calls = calls;
  return fake;
}

function makeAuth(fake, extra) {
  const options = Object.assign({
    execFile: fake,
    env: { PATH: "" },
    fs: { statSync() { const e = new Error("fixture: no fs"); e.code = "ENOENT"; throw e; } },
    platform: "darwin",
  }, extra || {});
  return createCommunityAuth(options);
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fix015-test-"));
}

/* ---------- ① A 的 gh auth token 迟到回包不得进 B 会话缓存 ---------- */

test("FIX-015 ① A 的 gh auth token 迟到回包：切到 B 后结算不进 B 缓存、B 读令牌重新拉取", async () => {
  const lines = [];
  const fake = makeDeferredGh();
  const clock = { t: 1700000000000 };
  const auth = makeAuth(fake, { now: () => clock.t, log: (l) => lines.push(String(l)) });

  // 连接 A（call #1 探测 alice）
  const connectA = auth.connect({ confirmed: true });
  fake.calls[0].settle({ stdout: ALICE_BODY });
  const ra = await connectA;
  assert.equal(ra.ok, true);
  assert.equal(ra.identity.login, "alice");

  // A 会话发起读令牌（call #2，挂起不结算）
  const tokenPromise = auth.readToken();
  assert.equal(fake.calls.length, 2, "gh auth token 已发起");
  assert.deepEqual(fake.calls[1].args, ["auth", "token"]);

  // 切到 B：过新鲜窗 verify 探到换号（call #3）→ 显式连接 B（call #4）
  clock.t += 61 * 1000;
  const verifyPromise = auth.verify();
  fake.calls[2].settle({ stdout: BOB_BODY });
  const rv = await verifyPromise;
  assert.equal(rv.switched, true, "前置：探到账号切换");
  const connectB = auth.connect({ confirmed: true });
  fake.calls[3].settle({ stdout: BOB_BODY });
  const rb = await connectB;
  assert.equal(rb.ok, true);
  assert.equal(auth.cacheKey(), "user:bob", "前置：B 会话已接入");

  // A 的令牌迟到回包：必须被丢弃（不缓存、不返回）
  fake.calls[1].settle({ stdout: TOKEN_A + "\n" });
  const late = await tokenPromise;
  assert.equal(late, null, "A 的迟到令牌不得返回进 B 的读链请求头");

  // B 读令牌：重新拉取（call #5）并只缓存 B 的令牌
  const readB = auth.readToken();
  assert.equal(fake.calls.length, 5, "B 的读令牌重新拉 gh（A 的令牌未污染缓存）");
  fake.calls[4].settle({ stdout: TOKEN_B + "\n" });
  assert.equal(await readB, TOKEN_B);
  assert.equal(await auth.readToken(), TOKEN_B, "第二次走 B 的内存缓存");
  assert.equal(fake.calls.length, 5, "缓存命中零新调用");
  assert.ok(!lines.some((l) => l.includes(TOKEN_A) || l.includes(TOKEN_B)), "日志零令牌字面量");
});

/* ---------- ② 退出后 A 的令牌迟到回包不复活缓存 ---------- */

test("FIX-015 ② 退出（disconnect）后 A 的 gh auth token 迟到回包：不缓存，重连后重新拉取", async () => {
  const fake = makeDeferredGh();
  const auth = makeAuth(fake);

  const connectA = auth.connect({ confirmed: true });
  fake.calls[0].settle({ stdout: ALICE_BODY });
  await connectA;

  const tokenPromise = auth.readToken();   // call #2 挂起
  assert.equal(fake.calls.length, 2);

  auth.disconnect();                        // 退出：清会话
  fake.calls[1].settle({ stdout: TOKEN_A + "\n" });
  const late = await tokenPromise;
  assert.equal(late, null, "退出后的迟到令牌不返回");

  // 重连 A：读令牌必须重新拉取（不复活退出前的缓存）
  const reconnect = auth.connect({ confirmed: true });
  fake.calls[2].settle({ stdout: ALICE_BODY });
  await reconnect;
  const readAgain = auth.readToken();
  assert.equal(fake.calls.length, 4, "重连后读令牌重新拉 gh（迟到回包未写入缓存）");
  fake.calls[3].settle({ stdout: TOKEN_B + "\n" });
  assert.equal(await readAgain, TOKEN_B);
});

/* ---------- ②-bis 回调对账通过后、await 续体前发生退出：续体不得再写缓存 ---------- */

test("FIX-015 ②-bis 令牌回包已过回调对账、await 续体前同轮退出：续体不写缓存、不返回，重连后重新拉取", async () => {
  const fake = makeDeferredGh();
  const auth = makeAuth(fake);

  const connectA = auth.connect({ confirmed: true });
  fake.calls[0].settle({ stdout: ALICE_BODY });
  await connectA;

  const tokenPromise = auth.readToken();   // call #2 挂起
  assert.equal(fake.calls.length, 2);

  // 同一同步轮：先结算回包（回调内纪元对账此时仍通过），紧接着退出（纪元递增）——await 续体在这之后才跑
  fake.calls[1].settle({ stdout: TOKEN_A + "\n" });
  auth.disconnect();
  const late = await tokenPromise;
  assert.equal(late, null, "续体运行前会话已终结：令牌不得返回");
  assert.equal(fake.calls.length, 2, "退出不发起 gh 调用");

  // 重连：读令牌必须重新拉 gh（续体未把 A 的令牌写进缓存）
  const reconnect = auth.connect({ confirmed: true });
  fake.calls[2].settle({ stdout: ALICE_BODY });
  await reconnect;
  const readAgain = auth.readToken();
  assert.equal(fake.calls.length, 4, "重连后读令牌重新拉 gh（await 续体未污染缓存）");
  fake.calls[3].settle({ stdout: TOKEN_B + "\n" });
  assert.equal(await readAgain, TOKEN_B);
  assert.equal(await auth.readToken(), TOKEN_B, "缓存里只有重连后拉到的令牌");
});

/* ---------- ②-ter 并发在途的令牌回包遇 401 拒绝闸：续体不写回已拒令牌 ---------- */

test("FIX-015 ②-ter 两笔在途 readToken，其一被 401 拒绝置闸后，另一笔续体不得把已拒令牌写回缓存", async () => {
  const fake = makeDeferredGh();
  const auth = makeAuth(fake);

  const connectA = auth.connect({ confirmed: true });
  fake.calls[0].settle({ stdout: ALICE_BODY });
  await connectA;

  // 两笔读令牌同时在途（缓存尚未写入，各自拉 gh）
  const first = auth.readToken();   // call #2
  const second = auth.readToken();  // call #3
  assert.equal(fake.calls.length, 3, "两笔在途各拉一次 gh");
  fake.calls[1].settle({ stdout: TOKEN_A + "\n" });
  assert.equal(await first, TOKEN_A, "第一笔正常返回并缓存");

  // 服务端对第一笔的令牌回 401：读链经 onTokenRejected 调 clearToken 置闸；此时第二笔仍在途
  auth.clearToken();
  assert.equal(await auth.readToken(), null, "置闸后新调用回匿名");

  // 第二笔迟到回包：不得把已被拒绝的令牌写回缓存、不得返回
  fake.calls[2].settle({ stdout: TOKEN_A + "\n" });
  assert.equal(await second, null, "已拒令牌不返回进请求头");

  // 重连解除闸后：缓存不得残留已拒令牌，必须重新拉 gh
  const reconnect = auth.connect({ confirmed: true });
  fake.calls[3].settle({ stdout: ALICE_BODY });
  await reconnect;
  const readAgain = auth.readToken();
  assert.equal(fake.calls.length, 5, "重连后重新拉 gh（续体未把已拒令牌写进缓存）");
  fake.calls[4].settle({ stdout: TOKEN_B + "\n" });
  assert.equal(await readAgain, TOKEN_B);
});

/* ---------- ③ A 的 autoConnect 迟到探测不覆盖显式连接 ---------- */

test("FIX-015 ③ A 的 autoConnect 迟到探测：显式连接 B 后结算不得把会话翻回 A", async () => {
  const fake = makeDeferredGh();
  const auth = makeAuth(fake);

  const autoPromise = auth.autoConnect();   // call #1 挂起（游客首读自动接入探测）
  assert.equal(fake.calls.length, 1);

  const connectB = auth.connect({ confirmed: true });   // call #2 显式连接 B
  fake.calls[1].settle({ stdout: BOB_BODY });
  const rb = await connectB;
  assert.equal(rb.ok, true);
  assert.equal(auth.cacheKey(), "user:bob", "前置：显式连接 B 生效");

  fake.calls[0].settle({ stdout: ALICE_BODY });          // A 的探测迟到
  const late = await autoPromise;
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.status().identity.login, "bob", "迟到探测不得覆盖显式连接的会话身份");
  assert.equal(auth.cacheKey(), "user:bob", "缓存键不随迟到探测翻回 A");
  assert.ok(late.ok === false, "迟到探测对调用方按未接入收口（读链自行按当前会话取身份）");
});

/* ---------- ④ 退出零子进程；oauth.clear 只删本插件记录 ---------- */

test("FIX-015 ④ 退出只清本插件会话：disconnect 零 gh 子进程；oauth.clear 不动其他应用的文件", async () => {
  const fake = makeDeferredGh();
  const auth = makeAuth(fake);
  const connectA = auth.connect({ confirmed: true });
  fake.calls[0].settle({ stdout: ALICE_BODY });
  await connectA;
  const before = fake.calls.length;
  auth.disconnect();
  assert.equal(fake.calls.length, before, "disconnect 不拉起任何 gh 子进程（不触碰全局 gh 登录，不删其他应用授权）");
  assert.equal(auth.cacheKey(), "guest");

  const dir = tempDir();
  try {
    const sibling = path.join(dir, "other-app-credential.json");
    fs.writeFileSync(sibling, "{}", { encoding: "utf8", mode: 0o600 });
    const oauth = createCommunityOAuth({
      dataPath: dir,
      transport: () => Promise.resolve({ status: 200, headers: {}, body: "{}" }),
    });
    const written = oauth.write({ token: TOKEN_A, login: "alice", id: 11, avatarUrl: null });
    assert.equal(written.ok, true, "前置：本插件 OAuth 记录已落盘");
    assert.equal(fs.existsSync(path.join(dir, "community", "oauth.json")), true);
    const cleared = oauth.clear();
    assert.equal(cleared.ok, true);
    assert.equal(fs.existsSync(path.join(dir, "community", "oauth.json")), false, "只删本插件的 oauth.json");
    assert.equal(fs.existsSync(sibling), true, "同目录其他应用的文件原样不动");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- ⑤ 退出后未决授权轮询的迟到回包不落盘 ---------- */

test("FIX-015 ⑤ clear（退出）后未决授权轮询的迟到 authorized 回包：不落盘、不进内存", async () => {
  const calls = [];
  let deferredToken = null;
  const DEVICE_BODY = JSON.stringify({
    device_code: "DEVICECODE1234567890abcdef", user_code: "ABCD-1234",
    verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5,
  });
  const USER_BODY = JSON.stringify({ login: "alice", id: 11, avatar_url: null });
  const transport = (req) => {
    calls.push(req.url);
    if (req.url.indexOf("/login/device/code") >= 0) return Promise.resolve({ status: 200, headers: {}, body: DEVICE_BODY });
    if (req.url.indexOf("/login/oauth/access_token") >= 0) {
      return new Promise((resolve) => { deferredToken = resolve; });
    }
    return Promise.resolve({ status: 200, headers: {}, body: USER_BODY });
  };
  const dir = tempDir();
  try {
    const oauth = createCommunityOAuth({ dataPath: dir, transport });
    const started = await oauth.start();
    assert.equal(started.ok, true, "前置：设备码会话已发起");
    const pollPromise = oauth.poll(started.sessionId);
    assert.ok(deferredToken === null || typeof deferredToken === "function");
    const cleared = oauth.clear();   // 用户退出：清本地记录并取消在途会话
    assert.equal(cleared.ok, true);
    deferredToken({ status: 200, headers: {}, body: JSON.stringify({ access_token: TOKEN_A }) });
    const outcome = await pollPromise;
    assert.equal(outcome.ok, false, "迟到的授权回包按取消收口");
    assert.equal(oauth.status().state, "none");
    assert.equal(oauth.read(), null, "磁盘记录不被迟到回包重建");
    assert.equal(fs.existsSync(path.join(dir, "community", "oauth.json")), false);
    assert.equal(calls.filter((u) => u.indexOf("/user") >= 0).length, 0, "迟到回包不再核身份（零额外请求）");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- ⑥ 缓存按账号分桶（锁定） ---------- */

test("FIX-015 ⑥ GitHub 缓存按账号分桶：A 写 B 读不到；A 的失效不动 B；迟到 apply 只落 A 桶", () => {
  const clock = { t: 1700000000000 };
  const cache = createCommunityCache({ now: () => clock.t });   // 内存模式
  cache.set("user:alice", "topic:7", { marker: "alice-cache" });
  assert.equal(cache.get("user:bob", "topic:7").hit, false, "B 读不到 A 的缓存条目");
  assert.equal(cache.get("guest", "topic:7").hit, false, "游客读不到 A 的缓存条目");
  assert.equal(cache.get("user:alice", "topic:7").hit, true);

  // A 的迟到读响应（请求发起于 A 会话）：只落 A 桶
  const applied = cache.apply("user:alice", "list:all:1", { ok: true, data: { items: [1] }, etag: '"e1"' });
  assert.equal(applied.ok, true);
  assert.equal(cache.get("user:bob", "list:all:1").hit, false);
  assert.equal(cache.get("user:alice", "list:all:1").hit, true);

  // B 桶失效（含清全部前缀）不动 A 桶
  cache.set("user:bob", "topic:8", { marker: "bob-cache" });
  cache.invalidatePrefix("user:bob", "topic:");
  assert.equal(cache.get("user:bob", "topic:8").hit, false);
  assert.equal(cache.get("user:alice", "topic:7").hit, true, "A 的条目不随 B 的失效丢失");
  cache.invalidate("user:bob");
  assert.equal(cache.get("user:alice", "topic:7").hit, true, "invalidate(B) 不动 A 桶");
  cache.invalidate("user:alice");
  assert.equal(cache.get("user:alice", "topic:7").hit, false, "invalidate(A) 只清 A 桶");
});

/* ---------- ⑦ 本地收藏/已读/未读开关按账号分文件（锁定） ---------- */

test("FIX-015 ⑦ 本地存储按账号分文件：A 的收藏/已读/未读开关 B 读不到；clearAll(A) 不动 B", () => {
  const dir = tempDir();
  try {
    const local = createCommunityLocal({ dataPath: dir });
    local.favorite("user:alice", 7);
    local.markRead("user:alice", 7);
    local.setUnreadRemind("user:alice", true);
    const bobView = local.get("user:bob");
    assert.deepEqual(bobView.favorites, [], "B 看不到 A 的收藏");
    assert.deepEqual(bobView.read, {}, "B 看不到 A 的已读");
    assert.equal(bobView.unreadRemind, false, "B 的未读开关不受 A 影响");
    const guestView = local.get("guest");
    assert.deepEqual(guestView.favorites, [], "游客读不到 A 的收藏");
    assert.equal(local.get("user:alice").favorites[0], 7);
    assert.equal(local.get("user:alice").unreadRemind, true);

    local.favorite("user:bob", 9);
    local.clearAll("user:alice");
    assert.equal(local.get("user:alice").favorites.length, 0, "clearAll(A) 只清 A");
    assert.equal(local.get("user:bob").favorites[0], 9, "clearAll(A) 不动 B 的文件");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- ⑧ 草稿按账号目录隔离（锁定） ---------- */

test("FIX-015 ⑧ 草稿按账号目录隔离：A 存 B 读不到；clear(A) 不删 B 的草稿", async () => {
  const dir = tempDir();
  try {
    const drafts = createDraftStore({ dataPath: dir });
    await drafts.save("user:alice", "new", { title: "A 标题", body: "A 的私有正文" });
    await drafts.save("user:bob", "new", { title: "B 标题", body: "B 的正文" });
    const bobDraft = await drafts.load("user:bob", "new");
    assert.equal(bobDraft.ok, true);
    assert.equal(bobDraft.draft.title, "B 标题", "B 读到的是 B 自己的草稿");
    const guestDraft = await drafts.load("guest", "new");
    assert.equal(guestDraft.draft, null, "游客读不到 A/B 的草稿");
    const aliceList = await drafts.list("user:alice");
    assert.deepEqual(aliceList.keys, ["new"]);
    const bobList = await drafts.list("user:bob");
    assert.deepEqual(bobList.keys, ["new"]);
    await drafts.clear("user:alice");
    assert.equal((await drafts.load("user:alice", "new")).draft, null, "clear(A) 清 A 的草稿");
    assert.equal((await drafts.load("user:bob", "new")).draft.title, "B 标题", "clear(A) 不删 B 的草稿");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- ⑨ 写在途闸与 verify 的身份口径（锁定） ---------- */

test("FIX-015 ⑨ 写入在途闸：在途期间再写 busy 零子进程（不以新凭据排队重发）；verify 按当前身份匹配", async () => {
  const execCalls = [];
  const callbacks = [];
  const execFile = (cmd, args, opts, cb) => { execCalls.push({ cmd, args }); callbacks.push(cb); };
  const auth = { status: () => ({ state: "connected", identity: { login: "bob", id: 22, avatarUrl: null } }) };
  const writer = createCommunityWriter({ auth, execFile });

  const first = writer.createComment({ issue: 7, body: "A 会话发出的内容", confirmed: true });
  assert.equal(execCalls.length, 1, "第一笔写已发起");
  const second = writer.createComment({ issue: 8, body: "B 会话的新内容", confirmed: true });
  const r2 = await second;
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "busy", "在途期间第二笔按 busy 拒绝（不排队＝不会以 B 的凭据重发 A 的写）");
  assert.equal(execCalls.length, 1, "busy 零子进程");

  callbacks[0](null, JSON.stringify({ id: 1, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/7#issuecomment-1" }), "");
  const r1 = await first;
  assert.equal(r1.ok, true);

  // A 的 unknown_outcome 先查：当前身份是 bob，A 的评论（作者 alice）不算「已发出」——
  // 页面据此只提示未发出，绝不自动以 B 重发 A 的内容。
  const verify = writer.verifyCommentPosted({ issue: 7, body: "A 会话发出的内容", since: new Date(Date.now() - 60 * 1000).toISOString() });
  const verifyCall = execCalls[execCalls.length - 1];
  assert.ok(verifyCall.args[1].indexOf("issues/7/comments?since=") > 0, "verify 只读链打到目标帖");
  callbacks[callbacks.length - 1](null, JSON.stringify([
    { id: 1, user: { login: "alice" }, body: "A 会话发出的内容", created_at: new Date().toISOString() },
  ]), "");
  const rv = await verify;
  assert.equal(rv.ok, true);
  assert.equal(rv.posted, false, "verify 按当前身份（bob）匹配：A 的评论不冒认");
});

/* ---------- ⑩ 写请求凭据在发起时定格（锁定） ---------- */

test("FIX-015 ⑩ 写请求凭据定格：OAuth 记录换人后的迟到回包不改变已发出的请求身份", async () => {
  const execCalls = [];
  const callbacks = [];
  const execFile = (cmd, args, opts, cb) => { execCalls.push({ cmd, args }); callbacks.push(cb); };
  let record = { token: TOKEN_A, login: "alice", id: 11 };
  const oauth = {
    status: () => record ? { state: "connected", identity: { login: record.login, id: record.id, avatarUrl: null } } : { state: "none", identity: null },
    record: () => record,
    bearerExecFactory: (token) => (cmd, args, opts, cb) => {
      execCalls.push({ cmd, args, bearer: token });
      callbacks.push(cb);
    },
  };
  const auth = { status: () => oauth.status() };
  const writer = createCommunityWriter({ auth, bearer: () => (record ? oauth.bearerExecFactory(record.token) : null), execFile });

  const pending = writer.createComment({ issue: 7, body: "发起时定格的内容", confirmed: true });
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].bearer, TOKEN_A, "发起时以 A 的令牌构造 Bearer 执行器");

  record = { token: TOKEN_B, login: "bob", id: 22 };   // 发起之后 OAuth 记录换人
  callbacks[0](null, JSON.stringify({ id: 2, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/7#issuecomment-2" }), "");
  const r = await pending;
  assert.equal(r.ok, true);
  assert.equal(execCalls.length, 1, "迟到窗口内无第二笔请求（同一请求不会以 B 的令牌重发）");
});

/* ---------- 页面侧夹具 ---------- */

const EMPTY_LIST = { ok: true, items: [] };
const viewSnap = (login) => login === null
  ? { auth: "guest", identityKey: "guest", identity: null }
  : { auth: "connected", identityKey: "user:" + login, identity: { login, id: 11, avatarUrl: null } };
const statusTool = (login) => Object.assign({ ok: true, inFlight: null, inFlightType: null }, viewSnap(login));
function draftTools(rec) {
  return {
    community_draft_get: (input) => { rec.get.push(input); return { ok: true, draft: rec.draftBody === undefined ? null : { title: "", body: rec.draftBody } }; },
    community_draft_set: (input) => { rec.set.push(input); return { ok: true }; },
    community_draft_drop: (input) => { rec.drop.push(input); return { ok: true, removed: true }; },
  };
}
async function bootWith(tools) {
  const view = await H.boot(Object.assign({ community_list: EMPTY_LIST, community_ready: { ok: true } }, tools));
  await H.flush();
  return view;
}
/* 游客→alice：挂载 status 快照并入 */
async function connectAsAlice(view) {
  view.tool("community_status", statusTool("alice"));
  view.zc.identity.refresh();
  await H.flush();
  assert.equal(view.zc.identity.current(), "user:alice", "前置：页面身份已并入 alice");
}
/* alice→bob：换快照桩并刷新身份 */
async function switchToBob(view) {
  view.tool("community_status", statusTool("bob"));
  view.zc.identity.refresh();
  await H.flush();
  assert.equal(view.zc.identity.current(), "user:bob", "前置：页面身份已切到 bob");
}

/* ---------- ⑪ 身份切换：编辑器立即与 A 草稿分离 ---------- */

test("FIX-015 ⑪ 切到 B：编辑器立即不再显示 A 的草稿内容（B 草稿回包失败也不残留）", async () => {
  const rec = { get: [], set: [], drop: [] };
  const view = await bootWith(Object.assign({ community_status: statusTool("guest") }, draftTools(rec)));
  await connectAsAlice(view);
  const ta = view.el("zc-comp-body");
  assert.ok(ta !== null, "前置：回复编辑器在册");
  ta.value = "alice 的私有草稿内容";
  ta.fire("input", {});
  await H.flush();
  assert.equal(view.el("zc-comp-body").value, "alice 的私有草稿内容", "前置：A 的内容在编辑器");

  // B 的草稿拉取失败（扩展侧读失败）：编辑器也不得残留 A 的内容
  view.tool("community_draft_get", () => ({ ok: false, error: "read_failed" }));
  await switchToBob(view);
  assert.equal(view.el("zc-comp-body").value, "", "切到 B 后编辑器为空（A 的内容不残留）");
  assert.notEqual(view.zc.composer.identityKey(), "user:alice");
});

/* ---------- ⑫ A 的失败回包迟到：不回填 B 编辑器、不落 B 草稿桶 ---------- */

test("FIX-015 ⑫ A 的写失败回包在切到 B 后到达：B 编辑器不被 A 内容回填、B 草稿桶零写入", async () => {
  const rec = { get: [], set: [], drop: [] };
  const commentInputs = [];
  const hang = H.hangTool();
  const view = await bootWith(Object.assign({ community_status: statusTool("guest") }, draftTools(rec), {
    community_comment: (input) => { commentInputs.push(input); return hang; },
  }));
  await connectAsAlice(view);
  let ta = view.el("zc-comp-body");
  ta.value = "alice 的私有草稿内容";
  ta.fire("input", {});
  await H.flush();
  view.click("#zc-comp-publish");
  await H.flush();
  assert.equal(commentInputs.length, 1, "前置：A 会话的写请求已发出");

  await switchToBob(view);
  ta = view.el("zc-comp-body");   // 身份切换会重渲染编辑器：取新节点
  const setCountAtSwitch = rec.set.length;
  const dropCountAtSwitch = rec.drop.length;

  // A 的失败回包迟到（限流，回包按服务端契约带回 A 的草稿）
  hang.resolve({ ok: false, error: "rate_limited", draft: { issue: commentInputs[0].issue, body: "alice 的私有草稿内容" } });
  await H.flush();
  assert.equal(ta.value, "", "A 的内容不回填 B 的编辑器");
  assert.equal(rec.set.length, setCountAtSwitch, "失败结算不向 B 的草稿桶落盘");
  assert.equal(rec.drop.length, dropCountAtSwitch, "失败结算不误删 B 的草稿");
  const bobSets = rec.set;
  assert.ok(bobSets.every((call) => call.body !== "alice 的私有草稿内容"), "B 名下零 A 的草稿内容");
});

/* ---------- ⑬ A 的成功回包迟到：不删 B 草稿、不清 B 编辑器 ---------- */

test("FIX-015 ⑬ A 的写成功回包在切到 B 后到达：不删 B 的草稿、不清 B 的编辑器", async () => {
  const rec = { get: [], set: [], drop: [], draftBody: undefined };
  const commentInputs = [];
  const hang = H.hangTool();
  const view = await bootWith(Object.assign({ community_status: statusTool("guest") }, draftTools(rec), {
    community_comment: (input) => { commentInputs.push(input); return hang; },
  }));
  await connectAsAlice(view);
  let ta = view.el("zc-comp-body");
  ta.value = "alice 的私有草稿内容";
  ta.fire("input", {});
  await H.flush();
  view.click("#zc-comp-publish");
  await H.flush();
  assert.equal(commentInputs.length, 1, "前置：A 会话的写请求已发出");

  // 切到 B；B 名下已有一份自己的草稿
  rec.draftBody = "bob 自己的草稿";
  await switchToBob(view);
  ta = view.el("zc-comp-body");
  assert.equal(ta.value, "bob 自己的草稿", "前置：B 的草稿已回显");
  const dropCountAtSwitch = rec.drop.length;
  const setCountAtSwitch = rec.set.length;

  hang.resolve({ ok: true, data: { id: 9, number: commentInputs[0].issue, body: "alice 的私有草稿内容", html_url: null } });
  await H.flush();
  assert.equal(rec.drop.length, dropCountAtSwitch, "A 的成功结算不删 B 名下同键草稿");
  assert.equal(rec.set.length, setCountAtSwitch, "A 的成功结算不写 B 的草稿桶");
  assert.equal(view.el("zc-comp-body").value, "bob 自己的草稿", "B 的编辑器内容不被 A 的成功回包清空");
});

/* ---------- ⑭ A 的 community_status 迟到快照不翻回 A／不复活已退出身份 ---------- */

test("FIX-015 ⑭ 迟到的身份快照：登录手势更新后不把身份翻回 A；退出后不复活 user 身份", async () => {
  const view = await bootWith({ community_status: statusTool("alice") });
  assert.equal(view.zc.identity.current(), "user:alice", "前置：alice 已并入");

  // 发起一次新快照（挂起＝迟到回包的载体）
  const hang = H.hangTool();
  view.tool("community_status", hang);
  view.zc.identity.refresh();
  await H.flush();

  // 快照在途期间发生登录手势：退出（community_login 回包归 guest）
  view.tool("community_login", Object.assign({ ok: false }, viewSnap(null)));
  await view.zc.api.call("community_login", { action: "disconnect" });
  await H.flush();
  assert.equal(view.zc.identity.current(), "guest", "前置：退出后身份归 guest");

  // A 的迟到快照到达：不得复活 user:alice
  hang.resolve(Object.assign({ ok: true }, viewSnap("alice")));
  await H.flush();
  assert.equal(view.zc.identity.current(), "guest", "退出后的迟到快照不复活已退出身份");

  // 再验证「翻回旧账号」方向：重新连上 bob，让 alice 的快照迟到到达
  const hang2 = H.hangTool();
  view.tool("community_status", hang2);
  view.zc.identity.refresh();
  await H.flush();
  view.tool("community_login", Object.assign({ ok: true }, viewSnap("bob")));
  await view.zc.api.call("community_login", { action: "connect" });
  await H.flush();
  assert.equal(view.zc.identity.current(), "user:bob", "前置：手势并入 bob");
  hang2.resolve(Object.assign({ ok: true }, viewSnap("alice")));
  await H.flush();
  assert.equal(view.zc.identity.current(), "user:bob", "alice 的迟到快照不把身份翻回旧账号");
});
