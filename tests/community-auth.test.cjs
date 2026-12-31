"use strict";
// T046 gh 身份回归：community-auth.cjs 全部经注入的假 execFile 运行（绝不真调 gh、绝不读任何
// 凭证）。覆盖：惰性创建、调用形态（join 后整串断言，tests.md §1）、错误码映射（未安装／未登录／
// 超时／输出超限／坏 JSON／spawn 失败）、connect 确认门、新鲜度 60 秒、账号切换、disconnect 只清
// 本插件会话、cacheKey 身份隔离键、静态守卫（无 shell、无动态执行、无凭证字样、首参恒字面量 gh）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-auth.cjs");
const { createCommunityAuth, createGhResolver } = require(MODULE_PATH);

const OK_BODY = JSON.stringify({ login: "octocat", id: 583231, avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4" });
const STDERR_NOT_LOGGED_IN = "not logged into any GitHub hosts (see `gh auth status`)";

// 假 execFile：记录每次调用的 (cmd, args, opts)，按 responder 回放结果，setImmediate 异步回调。
function makeFakeGh(responder) {
  const calls = [];
  const fake = (cmd, args, opts, cb) => {
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts) });
    const outcome = responder(calls.length) || {};
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fake.calls = calls;
  return fake;
}

function okBody(login, id, avatarUrl) {
  return JSON.stringify({ login, id, avatar_url: avatarUrl });
}

function makeClock() {
  const clock = { t: 1700000000000 };
  clock.now = () => clock.t;
  clock.advance = (ms) => { clock.t += ms; };
  return clock;
}

function makeAuth(fake, extra) {
  /* 缺省注入「找不到 gh」的假 fs／空 PATH：解析器回退字面量 gh，既有断言（首参 "gh"）保持确定；
   * 解析器专项用例另行注入假件与路径。 */
  const options = Object.assign({ execFile: fake, env: { PATH: "" }, fs: makeFs({}), platform: "darwin" }, extra || {});
  return createCommunityAuth(options);
}

/* 假 fs：paths 里值为 "file" 的路径 stat 得普通文件，其余（含未登记）一律 ENOENT；记录每次 stat 路径。 */
function makeFs(paths) {
  const stats = [];
  const fake = {
    statSync(p) {
      stats.push(p);
      if (paths[p] !== "file") {
        const e = new Error("fixture: no such file " + p);
        e.code = "ENOENT";
        throw e;
      }
      return { isFile: () => true };
    },
  };
  fake.stats = stats;
  return fake;
}

function spawnError(code, extra) {
  const err = new Error("injected spawn failure（夹具文本，不是真实输出）");
  if (code !== undefined) err.code = code;
  return Object.assign(err, extra || {});
}

test("① 惰性：创建实例零 gh 调用，初始 unknown／identity null／lastCheckedAt 0／cacheKey guest", () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(auth.status(), { state: "unknown", identity: null, lastCheckedAt: 0 });
  assert.equal(auth.cacheKey(), "guest");
  assert.equal(fake.calls.length, 0);
});

test("② check 成功：调用形态 gh api user 整串断言、opts 无 shell 且带 windowsHide/timeout/maxBuffer/encoding，返回 identity 形状", async () => {
  const fake = makeFakeGh(() => ({ stdout: OK_BODY }));
  const clock = makeClock();
  const lines = [];
  const auth = makeAuth(fake, { now: clock.now, log: (l) => lines.push(l) });

  const result = await auth.check();
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.equal(call.cmd, "gh");
  assert.equal(call.args.join(" "), "api user");                       // join 后整串断言
  assert.equal(call.cmd + " " + call.args.join(" "), "gh api user");   // 整条命令串
  assert.deepEqual(call.args, ["api", "user"]);
  const opts = call.opts;
  assert.ok(!("shell" in opts), "选项不得含 shell");
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.encoding, "utf8");
  assert.equal(typeof opts.timeout, "number");
  assert.ok(opts.timeout > 0);
  assert.equal(typeof opts.maxBuffer, "number");
  assert.ok(opts.maxBuffer > 0);

  assert.deepEqual(result, {
    ok: true,
    identity: { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" },
  });
  // check 不改连接态：identity 只回传不入会话，只登记探测时间。
  assert.deepEqual(auth.status(), { state: "unknown", identity: null, lastCheckedAt: clock.t });
  // 日志只有码与公开 login，不回显输出原文。
  assert.deepEqual(lines, ["community-auth identity_ok login=octocat"]);
});

test("③ gh 未安装（ENOENT）→ gh_not_installed，状态不变", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError("ENOENT") }));
  const auth = makeAuth(fake);
  assert.deepEqual(await auth.check(), { ok: false, error: "gh_not_installed" });
  const st = auth.status();
  assert.equal(st.state, "unknown");
  assert.equal(st.identity, null);
  assert.ok(st.lastCheckedAt > 0, "失败探测同样登记时间戳");
  assert.equal(auth.cacheKey(), "guest");
});

test("④ 未登录（退出码 1、stderr 提示未登录）→ not_logged_in，返回值与日志均无 stderr 原文", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(1, { killed: false }), stderr: STDERR_NOT_LOGGED_IN }));
  const lines = [];
  const auth = makeAuth(fake, { log: (l) => lines.push(l) });
  const result = await auth.check();
  assert.deepEqual(result, { ok: false, error: "not_logged_in" });
  const all = JSON.stringify(result) + "\n" + lines.join("\n");
  assert.ok(!all.includes("GitHub hosts"), "不得透出 stderr 原文片段");
  assert.ok(!all.includes("auth status"), "不得透出 stderr 原文片段");
  assert.ok(!all.includes(STDERR_NOT_LOGGED_IN));
  assert.deepEqual(lines, ["community-auth not_logged_in"]);
});

test("⑤ 超时（execFile kill：killed=true）→ timeout", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }));
  const auth = makeAuth(fake);
  assert.deepEqual(await auth.check(), { ok: false, error: "timeout" });
});

test("⑥ 输出超限：maxBuffer 专用错误码与 message 兜底都映射 output_too_large", async () => {
  const byCode = makeFakeGh(() => ({ error: spawnError("ERR_CHILD_PROCESS_STDIO_MAXBUFFER", { killed: true }) }));
  assert.deepEqual(await makeAuth(byCode).check(), { ok: false, error: "output_too_large" });
  const byMessage = makeFakeGh(() => ({ error: spawnError(undefined, { message: "stdout maxBuffer length exceeded" }) }));
  assert.deepEqual(await makeAuth(byMessage).check(), { ok: false, error: "output_too_large" });
});

test("⑦ 坏 JSON：残缺文本与非对象 JSON（42／[]／null）都回 bad_json", async () => {
  for (const stdout of ['{"login":"octocat","id":1', "42", "[]", "null", '"x"', ""]) {
    const fake = makeFakeGh(() => ({ stdout }));
    assert.deepEqual(await makeAuth(fake).check(), { ok: false, error: "bad_json" }, `stdout=${stdout}`);
  }
});

test("⑧ 字段反例矩阵：login 缺失／非字符串／空串、id 非正整数都 bad_json；avatar_url 缺失或 null 则通过且 avatarUrl=null", async () => {
  const bad = [
    '{"id":1}',
    '{"login":42,"id":1}',
    '{"login":"","id":1}',
    '{"login":"octocat"}',
    '{"login":"octocat","id":0}',
    '{"login":"octocat","id":-1}',
    '{"login":"octocat","id":"1"}',
    '{"login":"octocat","id":1.5}',
  ];
  for (const stdout of bad) {
    const fake = makeFakeGh(() => ({ stdout }));
    assert.deepEqual(await makeAuth(fake).check(), { ok: false, error: "bad_json" }, `stdout=${stdout}`);
  }
  const noAvatar = makeFakeGh(() => ({ stdout: okBody("octocat", 7, null) }));
  assert.deepEqual(await makeAuth(noAvatar).check(), {
    ok: true,
    identity: { login: "octocat", id: 7, avatarUrl: null },
  });
});

test("⑨ 其它 spawn 失败（EACCES／无码）→ spawn_failed，错误码不透原文", async () => {
  const eacces = makeFakeGh(() => ({ error: spawnError("EACCES") }));
  assert.deepEqual(await makeAuth(eacces).check(), { ok: false, error: "spawn_failed" });
  const noCode = makeFakeGh(() => ({ error: spawnError(undefined) }));
  assert.deepEqual(await makeAuth(noCode).check(), { ok: false, error: "spawn_failed" });
});

test("⑩ connect 无 confirmed → invalid_input 且零 gh 调用（confirmed 必须 === true）", async () => {
  const fake = makeFakeGh(() => ({ stdout: OK_BODY }));
  const auth = makeAuth(fake);
  for (const confirmed of [false, 1, "true", undefined, null]) {
    assert.deepEqual(await auth.connect({ confirmed }), { ok: false, error: "invalid_input" }, `confirmed=${JSON.stringify(confirmed)}`);
  }
  for (const bad of [undefined, null, "connect", 42]) {
    assert.deepEqual(await auth.connect(bad), { ok: false, error: "invalid_input" });
  }
  assert.equal(fake.calls.length, 0, "被拒的 connect 不得拉起 gh");
});

test("⑪ connect 成功 → connected、switched:false、status 为浅拷贝、cacheKey user:login、探测失败不改已连接态", async () => {
  const fake = makeFakeGh((n) => (n === 1 ? { stdout: OK_BODY } : { error: spawnError(1) }));
  const auth = makeAuth(fake);
  assert.deepEqual(await auth.connect({ confirmed: true }), {
    ok: true, switched: false, identity: { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" },
  });
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.cacheKey(), "user:octocat");

  // 浅拷贝：改返回值不影响内部。
  const snapshot = auth.status();
  snapshot.state = "guest";
  snapshot.lastCheckedAt = -1;
  snapshot.identity.login = "mallory";
  snapshot.identity.id = -1;
  const after = auth.status();
  assert.equal(after.state, "connected");
  assert.equal(after.identity.login, "octocat");
  assert.equal(after.identity.id, 583231);
  assert.ok(after.lastCheckedAt > 0);

  // 已连接时 check 失败不拆线（探测失败不是换号证据）。
  assert.deepEqual(await auth.check(), { ok: false, error: "not_logged_in" });
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.cacheKey(), "user:octocat");
});

test("⑫ 新鲜度 60 秒：窗口内 verify 复用结果不再调 gh、status 永不调 gh、拨过 60 秒才真调；connect 总是真探测", async () => {
  const fake = makeFakeGh(() => ({ stdout: OK_BODY }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.verify();
  assert.equal(fake.calls.length, 1);
  const first = await auth.verify();
  assert.deepEqual(first, {
    ok: true, switched: false, identity: { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" },
  });
  auth.status();
  assert.equal(fake.calls.length, 1, "窗口内 verify/status 不得再调 gh");

  clock.advance(59 * 1000);
  await auth.verify();
  assert.equal(fake.calls.length, 1, "59s 仍在窗口内");
  clock.advance(2 * 1000);
  await auth.verify();
  assert.equal(fake.calls.length, 2, "过窗后 verify 真调 gh");

  // connect 是用户主动动作：窗口内也重新真探测。
  await auth.connect({ confirmed: true });
  assert.equal(fake.calls.length, 3);
  assert.equal(auth.status().state, "connected");
});

test("⑬ 账号切换：verify 换号 → switched:true、旧身份清空写入新身份、状态回 guest、cacheKey 回 guest；同号 switched:false；connect 跨号同样发 switched", async () => {
  const fake = makeFakeGh((n) => ({ stdout: n === 1 ? okBody("alice", 11, "https://avatars.githubusercontent.com/u/11?v=4") : okBody("bob", 22, null) }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  assert.deepEqual(await auth.connect({ confirmed: true }), {
    ok: true, switched: false, identity: { login: "alice", id: 11, avatarUrl: "https://avatars.githubusercontent.com/u/11?v=4" },
  });
  assert.equal(auth.cacheKey(), "user:alice");

  clock.advance(61 * 1000);
  assert.deepEqual(await auth.verify(), { ok: true, switched: true, identity: { login: "bob", id: 22, avatarUrl: null } });
  const st = auth.status();
  assert.equal(st.state, "guest", "切换后先清空已连接会话");
  assert.deepEqual(st.identity, { login: "bob", id: 22, avatarUrl: null });
  assert.equal(auth.cacheKey(), "guest");

  // 同号：connected 态 verify 相同 login → switched:false 且连接保持。
  clock.advance(61 * 1000);
  assert.deepEqual(await auth.connect({ confirmed: true }), {
    ok: true, switched: false, identity: { login: "bob", id: 22, avatarUrl: null },
  });
  clock.advance(61 * 1000);
  assert.deepEqual(await auth.verify(), { ok: true, switched: false, identity: { login: "bob", id: 22, avatarUrl: null } });
  assert.equal(auth.status().state, "connected");

  // 已连接时 connect 探测到换号 → switched:true 并落到新账号的 connected。
  const secondFake = makeFakeGh((n) => ({ stdout: n === 1 ? okBody("dave", 44, null) : okBody("carol", 33, null) }));
  const auth2 = makeAuth(secondFake, { now: clock.now });
  await auth2.connect({ confirmed: true });
  assert.equal(auth2.cacheKey(), "user:dave");
  clock.advance(61 * 1000);
  assert.deepEqual(await auth2.connect({ confirmed: true }), {
    ok: true, switched: true, identity: { login: "carol", id: 33, avatarUrl: null },
  });
  assert.equal(auth2.status().state, "connected");
  assert.equal(auth2.cacheKey(), "user:carol");
});

test("⑭ disconnect：回 guest、identity null、清探测缓存（verify 立即重探）、全程零 gh 清登录调用", async () => {
  const fake = makeFakeGh((n) => ({ stdout: okBody("octocat", 583231, null) }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.connect({ confirmed: true });
  assert.deepEqual(auth.disconnect(), { ok: true });
  assert.deepEqual(auth.status(), { state: "guest", identity: null, lastCheckedAt: 0 });
  assert.equal(auth.cacheKey(), "guest");
  assert.equal(fake.calls.length, 1, "disconnect 本身零 gh 调用");

  await auth.verify();
  assert.equal(fake.calls.length, 2, "断开连探测缓存一并清空：verify 立即重探而非复活旧结果");

  for (const call of fake.calls) {
    assert.deepEqual(call.args, ["api", "user"], "本模块只允许 gh api user 一种调用");
    const joined = call.cmd + " " + call.args.join(" ");
    for (const banned of ["auth logout", "auth revoke", "auth token"]) {
      assert.ok(!joined.includes(banned), `不得出现 ${banned}`);
    }
  }
});

test("⑮ check 失败不改状态：guest 保持 guest；unknown 保持 unknown", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(1) }));
  const auth = makeAuth(fake);
  await auth.check();
  assert.equal(auth.status().state, "unknown");
  assert.equal(auth.status().identity, null);
  assert.deepEqual(auth.disconnect(), { ok: true });
  await auth.check();
  assert.equal(auth.status().state, "guest");
  assert.equal(auth.status().identity, null);
  assert.equal(auth.cacheKey(), "guest");
});

test("⑯ cacheKey：unknown/guest → guest、connected → user:<login>（不含任何凭证形态）", async () => {
  const fake = makeFakeGh(() => ({ stdout: okBody("octocat", 1, null) }));
  const auth = makeAuth(fake);
  assert.equal(auth.cacheKey(), "guest");
  await auth.connect({ confirmed: true });
  assert.equal(auth.cacheKey(), "user:octocat");
  auth.disconnect();
  assert.equal(auth.cacheKey(), "guest");
});

test("⑰ verify 失败：过窗后未登录 → ok:false 且已连接态保持（瞬时 gh 失败不拆线）", async () => {
  const fake = makeFakeGh((n) => (n === 1 ? { stdout: okBody("octocat", 1, null) } : { error: spawnError(1) }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.connect({ confirmed: true });
  clock.advance(61 * 1000);
  assert.deepEqual(await auth.verify(), { ok: false, error: "not_logged_in" });
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.status().identity.login, "octocat");
  assert.equal(auth.cacheKey(), "user:octocat");
});

test("⑱ 静态守卫：无 shell／动态执行／env／定时器／凭证与参考仓字样；execFile 恰两处且首参为解析出的 gh 路径（ghBin）、参数恒字面量数组", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  const banned = [
    "shell: true", "shell:true", "eval(", "new Function(", "process.env",
    "--show-token", "hosts.yml", "auth logout", "auth revoke",
    "setInterval(", "setTimeout(", "ghp_", "client_id",
    "elvisc06/antigravity-context-viewer", "#161",
  ];
  for (const item of banned) {
    assert.ok(!source.includes(item), `源码不得出现 ${item}`);
  }
  // execFile 调用点恰两处（身份探测＋读链令牌），第一个参数恒为解析出的 gh 路径（ghBin()），
  // 参数均为字面量数组；解析不到时 ghBin 内部回字面量 "gh"。
  const callSites = source.match(/execFile\s*\(/g) || [];
  assert.equal(callSites.length, 2, "execFile 调用点必须恰两处（api user／auth token）");
  assert.match(source, /execFile\s*\(\s*ghBin\(\)\s*,\s*IDENTITY_ARGS/);
  assert.match(source, /execFile\s*\(\s*ghBin\(\)\s*,\s*TOKEN_ARGS/);
  assert.ok(source.includes('["api", "user"]'), "身份探测参数必须为字面量数组");
  assert.ok(source.includes('["auth", "token"]'), "令牌参数必须为字面量数组");
  assert.deepEqual(Object.keys(require(MODULE_PATH)).sort(), ["createCommunityAuth", "createGhResolver"]);
});

// ---- T047 追加：A09 加固三项的回归（evidence/T046-4d398040e735/A09.md §四.3/4、§八.2）----

test("⑲ 加固①login 白名单：空格／点号／下划线／Unicode／控制字符／超 39 字符都 bad_json，39 字符边界通过", async () => {
  const bad = [
    "octo cat",      // 空格
    "octo.cat",      // 点号
    "octo_cat",      // 下划线不在服务端字符集
    "章鱼猫",         // 非 ASCII
    "o\tcat",        // 控制字符（日志注入面）
    "a".repeat(40),  // 超 GitHub 上限 39
  ];
  for (const login of bad) {
    const stdout = okBody(login, 1, null);
    const fake = makeFakeGh(() => ({ stdout }));
    assert.deepEqual(await makeAuth(fake).check(), { ok: false, error: "bad_json" }, `login=${JSON.stringify(login)}`);
  }
  const edge = makeFakeGh(() => ({ stdout: okBody("a".repeat(39), 1, null) }));
  assert.deepEqual(await makeAuth(edge).check(), {
    ok: true, identity: { login: "a".repeat(39), id: 1, avatarUrl: null },
  });
});

test("⑳ 加固②avatar 主机白名单：github.com／avatars.githubusercontent.com 的 https 形态保留，其余（含 http、仿冒前缀、非字符串）一律置 null 且身份成立", async () => {
  const kept = [
    "https://github.com/identicons/9.png",
    "https://avatars.githubusercontent.com/u/9?v=4",
  ];
  for (const url of kept) {
    const fake = makeFakeGh(() => ({ stdout: okBody("octocat", 9, url) }));
    assert.deepEqual(await makeAuth(fake).check(), { ok: true, identity: { login: "octocat", id: 9, avatarUrl: url } }, url);
  }
  const nulled = [
    "https://evil.example/a.png",          // 任意其它 https 主机
    "http://github.com/a.png",             // 协议不对
    "https://github.com.evil.com/a.png",   // 前缀仿冒（非 github.com/ 开头）
    "https://avatars.githubusercontent.com.evil.com/u/9", // 同上
    "javascript:alert(1)",
    42,                                     // 非字符串：置 null，不再整体验 bad_json
  ];
  for (const url of nulled) {
    const stdout = JSON.stringify({ login: "octocat", id: 9, avatar_url: url });
    const fake = makeFakeGh(() => ({ stdout }));
    assert.deepEqual(await makeAuth(fake).check(), { ok: true, identity: { login: "octocat", id: 9, avatarUrl: null } }, JSON.stringify(url));
  }
});

test("㉑ 加固③网络特征区分：退出码 1 且 stderr 含 dial tcp／no such host／EOF → network 而非 not_logged_in，stderr 原文不进返回值与日志", async () => {
  const cases = [
    ["dial tcp 140.82.121.3:443: connect: connection refused", "network"],
    ["lookup github.com: no such host", "network"],
    ["unexpected EOF", "network"],
    ["getsockopt: connection refused", "network"],
  ];
  for (const [stderr, expected] of cases) {
    const lines = [];
    const fake = makeFakeGh(() => ({ error: spawnError(1, { killed: false }), stderr }));
    const result = await makeAuth(fake, { log: (l) => lines.push(l) }).check();
    assert.deepEqual(result, { ok: false, error: expected }, `stderr=${stderr}`);
    const all = JSON.stringify(result) + "\n" + lines.join("\n");
    assert.ok(!all.includes("dial tcp") && !all.includes("no such host") && !all.includes("refused") && !all.includes("EOF"), "不得透出 stderr 原文片段");
  }
  // 非网络文案仍按未登录（保守默认不放宽）。
  const plain = makeFakeGh(() => ({ error: spawnError(1), stderr: "some unrelated failure text" }));
  assert.deepEqual(await makeAuth(plain).check(), { ok: false, error: "not_logged_in" });
});

test("㉒ 加固③不影响既定语义：connect/verify 的网络失败回 network 且不改连接态；空 stderr 非零退出仍 not_logged_in", async () => {
  const netStderr = "dial tcp 127.0.0.1:443: connect: connection refused";
  const fake = makeFakeGh((n) => (n === 1 ? { stdout: okBody("octocat", 1, null) } : { error: spawnError(1), stderr: netStderr }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.connect({ confirmed: true });
  assert.equal(auth.status().state, "connected");
  clock.advance(61 * 1000);
  assert.deepEqual(await auth.verify(), { ok: false, error: "network" });
  assert.equal(auth.status().state, "connected", "网络失败不是换号证据，不拆线");
  assert.equal(auth.cacheKey(), "user:octocat");

  // connect 撞上网络失败：不置 connected、身份不入会话。
  const downFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "no such host" }));
  const fresh = makeAuth(downFake);
  assert.deepEqual(await fresh.connect({ confirmed: true }), { ok: false, error: "network" });
  assert.equal(fresh.status().state, "unknown");

  // stderr 缺省（空）的非零退出保持旧行为 not_logged_in。
  const noStderr = makeFakeGh(() => ({ error: spawnError(1) }));
  assert.deepEqual(await makeAuth(noStderr).check(), { ok: false, error: "not_logged_in" });
});

// ---- T061 追加：OAuth 设备码授权在位时的优先级（oauth 依赖可注入；未注入时 gh 链逐字节不变）----

/* 假 oauth：status() 返回 {state, identity, pendingSince} 形状（与 community-oauth 同规格，绝不含 token）。 */
function makeOauth(login) {
  const calls = [];
  const holder = { login };
  return {
    calls,
    status() {
      calls.push("status");
      return holder.login
        ? { state: "connected", identity: { login, id: 7, avatarUrl: "https://avatars.githubusercontent.com/u/7.png" }, pendingSince: null }
        : { state: "none", identity: null, pendingSince: null };
    },
    clear() {
      calls.push("clear");
      holder.login = null;   // 与真模块一致：清除后 status 归 none（断言 cacheKey 归 guest 的依据）
      return { ok: true, cleared: true };
    },
  };
}

test("㉓ OAuth 优先：已连接时 check/verify/connect 零 gh 调用并给身份；未连接时回落 gh 链", async () => {
  // 已连接：check/verify/connect 全部走 oauth 快照，gh 假件断言零调用。
  const oauth = makeOauth("octocat");
  const fake = makeFakeGh(() => { throw new Error("OAuth 已连接时不得拉起 gh"); });
  const auth = makeAuth(fake, { oauth });
  assert.deepEqual(await auth.check(), { ok: true, identity: { login: "octocat", id: 7, avatarUrl: "https://avatars.githubusercontent.com/u/7.png" } });
  assert.deepEqual(await auth.verify(), { ok: true, switched: false, identity: { login: "octocat", id: 7, avatarUrl: "https://avatars.githubusercontent.com/u/7.png" } });
  const connect = await auth.connect({ confirmed: true });
  assert.equal(connect.ok, true);
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.cacheKey(), "user:octocat");
  assert.equal(fake.calls.length, 0, "全程零 gh");

  // 未连接：回落 gh 链（探测仍发一笔 gh api user），行为与未注入 oauth 时一致。
  const guest = makeOauth(null);
  const ghFake = makeFakeGh(() => ({ stdout: okBody("ghuser", 5, null) }));
  const auth2 = makeAuth(ghFake, { oauth: guest });
  assert.deepEqual(await auth2.check(), { ok: true, identity: { login: "ghuser", id: 5, avatarUrl: null } });
  assert.equal(ghFake.calls.length, 1, "未连接回落 gh 探测");
  assert.equal(auth2.cacheKey(), "guest", "check 只探测不改会话态（既有语义）");
  const connect2 = await auth2.connect({ confirmed: true });
  assert.equal(connect2.ok, true);
  assert.equal(auth2.cacheKey(), "user:ghuser", "connect 后按 gh 身份身份化");
});

test("㉔ OAuth 状态快照与 cacheKey：connected 时 status() 直接 connected（零探测）；白名单外身份宁可回退 gh 链", async () => {
  const oauth = makeOauth("octocat");
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const auth = makeAuth(fake, { oauth });
  assert.deepEqual(auth.status(), {
    state: "connected",
    identity: { login: "octocat", id: 7, avatarUrl: "https://avatars.githubusercontent.com/u/7.png" },
    lastCheckedAt: 0,
  }, "零探测即 connected（lastCheckedAt 不动）");
  assert.equal(auth.cacheKey(), "user:octocat", "cacheKey 不经 verify 即可身份化");

  // OAuth 身份形状不合法（login 带点号）：宁可回退 gh 链，不放宽白名单。
  const weird = { status: () => ({ state: "connected", identity: { login: "bad.login", id: 7, avatarUrl: null }, pendingSince: null }), clear: () => ({ ok: true }) };
  const ghFake = makeFakeGh(() => ({ stdout: okBody("ghuser", 5, null) }));
  const auth2 = makeAuth(ghFake, { oauth: weird });
  assert.deepEqual(await auth2.check(), { ok: true, identity: { login: "ghuser", id: 5, avatarUrl: null } }, "白名单外回退 gh");
  assert.equal(auth2.cacheKey(), "guest", "check 只探测不改会话态（既有语义，回退后同样成立）");

  // status() 抛异常：静默回退 gh 链（注入面异常不连累调用方）。
  const poison = { status() { throw new Error("injected"); }, clear: () => ({ ok: true }) };
  const auth3 = makeAuth(makeFakeGh(() => ({ error: spawnError(1) })), { oauth: poison });
  assert.deepEqual(await auth3.check(), { ok: false, error: "not_logged_in" });
});

test("㉕ disconnect 同时清 OAuth 记录（oauth.clear 恰一次）；gh 全局登录不被触碰的语义不变", async () => {
  const oauth = makeOauth("octocat");
  const auth = makeAuth(makeFakeGh(() => { throw new Error("不应被调用"); }), { oauth });
  await auth.connect({ confirmed: true });
  assert.equal(auth.status().state, "connected");
  assert.deepEqual(auth.disconnect(), { ok: true });
  assert.deepEqual(oauth.calls, ["status", "status", "status", "clear"], "disconnect 恰清一次 OAuth 记录（connect 记身份来源时多读一次零成本内存快照）");
  assert.equal(auth.status().state, "guest");
  assert.equal(auth.cacheKey(), "guest", "OAuth 记录已清：cacheKey 归 guest");
  // 未注入 oauth：disconnect 行为逐字节不变。
  assert.deepEqual(makeAuth(makeFakeGh(() => { throw new Error("不应被调用"); })).disconnect(), { ok: true });
});

// ---- 本轮追加：读请求鉴权的 gh 令牌（对齐参考项目 resolveLoungeReadAuth 的 gh 已连接档）----

/* 假令牌（非真实凭据）：gho_ 前缀＋36 个字符，过 readToken 的形状白名单 */
const FAKE_TOKEN = "gho_" + "x".repeat(36);

test("㉖ readToken 成功：gh auth token 字面量整串、opts 纪律同探测、trim＋形状校验、内存缓存（第二次零 gh）", async () => {
  const fake = makeFakeGh(idx => (fake.calls[idx - 1].args.join(" ") === "auth token" ? { stdout: "  " + FAKE_TOKEN + "\n" } : { stdout: OK_BODY }));
  const lines = [];
  const auth = makeAuth(fake, { log: (l) => lines.push(l) });
  assert.deepEqual(await auth.connect({ confirmed: true }), { ok: true, switched: false, identity: JSON.parse(JSON.stringify({ login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" })) });

  const token = await auth.readToken();
  assert.equal(token, FAKE_TOKEN, "trim 后返回形状合法的令牌");
  const call = fake.calls[1];
  assert.equal(call.cmd, "gh");
  assert.equal(call.cmd + " " + call.args.join(" "), "gh auth token");   // 整条命令串
  assert.deepEqual(call.args, ["auth", "token"]);
  assert.ok(!("shell" in call.opts), "选项不得含 shell");
  assert.equal(call.opts.windowsHide, true);
  assert.equal(call.opts.encoding, "utf8");
  assert.equal(typeof call.opts.timeout, "number");
  assert.equal(typeof call.opts.maxBuffer, "number");

  const again = await auth.readToken();
  assert.equal(again, FAKE_TOKEN);
  assert.equal(fake.calls.length, 2, "第二次读内存缓存，不再拉起 gh");
  // 日志零令牌字面量（只有错误码与公开 login）；令牌本身只经返回值交给调用方放进请求头。
  assert.ok(!lines.some((l) => l.includes(FAKE_TOKEN)), "日志不含令牌");
  assert.ok(!lines.some((l) => l.includes("gho_")), "日志不含令牌前缀形态");
});

test("㉗ readToken 失败矩阵：非零退出／超时／形状不合／spawn 异常都回 null、不改会话态、不缓存（下次重取）", async () => {
  const outcomes = [
    { error: spawnError(1, { killed: false }), stderr: STDERR_NOT_LOGGED_IN },
    { error: spawnError(null, { killed: true, signal: "SIGTERM" }) },
    { stdout: "not a token at all" },
    { stdout: "" },
    { stdout: "gho_short" },
  ];
  for (const outcome of outcomes) {
    const fake = makeFakeGh(idx => (fake.calls[idx - 1].args.join(" ") === "auth token" ? outcome : { stdout: OK_BODY }));
    const auth = makeAuth(fake);
    await auth.connect({ confirmed: true });
    assert.equal(await auth.readToken(), null, JSON.stringify(outcome).slice(0, 60));
    assert.equal(auth.status().state, "connected", "失败不改会话态");
    assert.equal(await auth.readToken(), null, "失败不缓存：每次重取");
  }
  // spawn 抛异常（注入面）：同样收口 null。
  const throwing = (cmd, args, opts, cb) => { throw new Error("injected spawn failure"); };
  const auth2 = makeAuth(throwing);
  await auth2.connect({ confirmed: true });
  assert.equal(await auth2.readToken(), null);
});

test("㉘ 清理点：disconnect／clearToken／账号切换（verify switched）都清内存令牌缓存；未连接与 OAuth 会话不出令牌", async () => {
  let who = "alice";
  // disconnect 清缓存：清后 readToken 重新拉 gh。
  const fake = makeFakeGh(idx => (fake.calls[idx - 1].args.join(" ") === "auth token"
    ? { stdout: FAKE_TOKEN + "\n" }
    : { stdout: okBody(who, who === "alice" ? 11 : 22, null) }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.connect({ confirmed: true });
  assert.equal(await auth.readToken(), FAKE_TOKEN);
  auth.disconnect();
  assert.equal(await auth.readToken(), null, "断开后不再出令牌（state=guest）");
  assert.equal(fake.calls.length, 2, "guest 态短路：不拉 gh auth token");

  // clearToken（401 拒绝闸）：清缓存并置闸——此后 readToken 恒 null（后续请求回匿名），
  // 重新 connect 解除闸后照常取令牌。
  await auth.connect({ confirmed: true });
  assert.equal(await auth.readToken(), FAKE_TOKEN);
  assert.equal(fake.calls.length, 4);
  auth.clearToken();
  assert.equal(await auth.readToken(), null, "拒绝闸置位：后续请求回匿名");
  assert.equal(fake.calls.length, 4, "置位后不再拉 gh auth token");
  await auth.connect({ confirmed: true });
  assert.equal(await auth.readToken(), FAKE_TOKEN, "重连解除拒绝闸");
  assert.equal(fake.calls.length, 6, "重连后重新取令牌（api user＋auth token 各一笔）");

  // 账号切换（verify switched）：旧令牌作废（换号后的 readToken 重新拉 gh 而非复用缓存）。
  who = "bob";
  clock.advance(61 * 1000);
  const verified = await auth.verify();
  assert.equal(verified.switched, true, "探到换号");
  await auth.connect({ confirmed: true });
  const beforeSwitch = fake.calls.length;
  assert.equal(await auth.readToken(), FAKE_TOKEN);
  assert.equal(fake.calls.length, beforeSwitch + 1, "换号后重新拉 gh auth token（缓存已被 switched 清掉）");

  // 未连接（unknown/guest）：恒 null 且零 gh。
  const fresh = makeFakeGh(() => { throw new Error("未连接不得拉 gh auth token"); });
  const auth2 = makeAuth(fresh);
  assert.equal(await auth2.readToken(), null);
  assert.equal(fresh.calls.length, 0);
});

test("㉙ OAuth 记录在场：readToken 恒 null（令牌归 OAuth 链）；gh 身份会话不受影响", async () => {
  const oauth = makeOauth("octocat");
  const fake = makeFakeGh(idx => (fake.calls[idx - 1].args.join(" ") === "auth token" ? { stdout: FAKE_TOKEN } : { stdout: okBody("octocat", 7, null) }));
  const auth = makeAuth(fake, { oauth });
  await auth.connect({ confirmed: true });   // OAuth 身份连接
  assert.equal(await auth.readToken(), null, "OAuth 会话不出 gh 令牌");
  assert.equal(fake.calls.length, 0, "零 gh auth token 调用");

  // gh 身份会话（OAuth 未连接）正常出令牌。
  const guest = makeOauth(null);
  const auth2 = makeAuth(fake, { oauth: guest });
  await auth2.connect({ confirmed: true });
  assert.equal(await auth2.readToken(), FAKE_TOKEN, "gh 会话照常取 gh 令牌");
});

// ---- 本轮追加：gh 可执行文件解析器（真机问题：Dock 启动宿主 PATH 不含 /opt/homebrew/bin，
// 按名字启动直接 ENOENT → gh_not_installed。解析顺序＝ZUSAGE_COMMUNITY_GH_PATH
// → PATH 逐目录 → 常见安装位置；成功结果内存缓存、未找到负缓存 60 秒；fs/env/platform/now 注入）----

test("㉚ 解析器：PATH 命中即用（首个命中目录优先）＋成功结果缓存；createCommunityAuth 的探测与读令牌都用解析出的路径", async () => {
  const fsp = makeFs({ "/bin/gh": "file", "/usr/bin/gh": "file" });
  const resolveGh = createGhResolver({ fs: fsp, env: { PATH: "/bin:/usr/bin" }, platform: "darwin" });
  assert.equal(resolveGh(), "/bin/gh", "PATH 按序首个命中");
  assert.equal(fsp.stats.length, 1, "命中即停：不再看后续候选");
  assert.equal(resolveGh(), "/bin/gh");
  assert.equal(fsp.stats.length, 1, "成功结果缓存：重复解析不再扫盘");

  // auth 接线：探测与 gh auth token 都以解析出的路径为首参（参数数组仍是字面量）。
  const fake = makeFakeGh((n) => (n === 1 ? { stdout: OK_BODY } : { stdout: FAKE_TOKEN }));
  const auth = makeAuth(fake, { env: { PATH: "/usr/bin" }, fs: makeFs({ "/usr/bin/gh": "file" }) });
  assert.deepEqual(await auth.connect({ confirmed: true }), { ok: true, switched: false, identity: { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" } });
  assert.equal(await auth.readToken(), FAKE_TOKEN);
  assert.equal(fake.calls[0].cmd, "/usr/bin/gh", "身份探测用解析路径");
  assert.equal(fake.calls[1].cmd, "/usr/bin/gh", "读令牌用解析路径");
  assert.deepEqual(fake.calls[0].args, ["api", "user"]);
  assert.deepEqual(fake.calls[1].args, ["auth", "token"]);
  assert.equal(typeof auth.resolveGh(), "string", "resolveGh 导出给写链／上传链复用");
});

test("㉛ 解析器：PATH 无命中时回退常见安装位置——macOS /opt/homebrew/bin 优先、/usr/local/bin 兜底（Dock 启动宿主主场景）", () => {
  const arm = createGhResolver({ fs: makeFs({ "/opt/homebrew/bin/gh": "file" }), env: { PATH: "" }, platform: "darwin" });
  assert.equal(arm(), "/opt/homebrew/bin/gh");
  const intel = createGhResolver({ fs: makeFs({ "/usr/local/bin/gh": "file" }), env: { PATH: "" }, platform: "darwin" });
  assert.equal(intel(), "/usr/local/bin/gh");
});

test("㉜ 解析器：全部落选 → null 且负缓存 60 秒（窗口内不重复扫盘、过窗重扫）；auth 链解析不到仍按 gh_not_installed 收口", async () => {
  const fsp = makeFs({});
  const clock = makeClock();
  const resolveGh = createGhResolver({ fs: fsp, env: { PATH: "/bin" }, platform: "darwin", now: clock.now });
  assert.equal(resolveGh(), null);
  const scanned = fsp.stats.length;
  assert.ok(scanned > 0, "确实扫过候选");
  assert.equal(resolveGh(), null);
  assert.equal(fsp.stats.length, scanned, "负缓存窗口内不重复扫盘");
  clock.advance(59 * 1000);
  assert.equal(resolveGh(), null);
  assert.equal(fsp.stats.length, scanned, "59s 仍在窗口内");
  clock.advance(2 * 1000);
  assert.equal(resolveGh(), null);
  assert.ok(fsp.stats.length > scanned, "过窗重扫");

  // auth 全链：解析不到仍以字面量 gh 启动（假 execFile 的 ENOENT → 既有 gh_not_installed）。
  const fake = makeFakeGh(() => ({ error: spawnError("ENOENT") }));
  const auth = makeAuth(fake, { env: { PATH: "" }, fs: makeFs({}) });
  assert.deepEqual(await auth.check(), { ok: false, error: "gh_not_installed" });
  assert.equal(fake.calls[0].cmd, "gh", "解析不到回字面量 gh（ENOENT 语义不变）");
  assert.deepEqual(fake.calls[0].args, ["api", "user"]);
});

test("㉝ 解析器：环境变量 ZUSAGE_COMMUNITY_GH_PATH 指定路径优先；不存在的值忽略（继续 PATH／常见位置）、空白视同未设置", () => {
  const override = createGhResolver({
    fs: makeFs({ "/opt/tools/gh": "file", "/usr/bin/gh": "file" }),
    env: { PATH: "/usr/bin", ZUSAGE_COMMUNITY_GH_PATH: " /opt/tools/gh " },
    platform: "linux",
  });
  assert.equal(override(), "/opt/tools/gh", "合法覆盖值（trim 后）优先于 PATH");
  const ignored = createGhResolver({
    fs: makeFs({ "/usr/bin/gh": "file" }),
    env: { PATH: "/usr/bin", ZUSAGE_COMMUNITY_GH_PATH: "/nope/gh" },
    platform: "linux",
  });
  assert.equal(ignored(), "/usr/bin/gh", "非法值忽略，PATH 照常命中");
  const blank = createGhResolver({ fs: makeFs({}), env: { PATH: "", ZUSAGE_COMMUNITY_GH_PATH: "   " }, platform: "linux" });
  assert.equal(blank(), null, "空白值视同未设置");
});

test("㉞ 解析器：Windows 形态（platform 注入）——gh.exe、「;」分隔、Program Files／LOCALAPPDATA 候选", () => {
  const viaPath = createGhResolver({ fs: makeFs({ "D:\\Tools\\gh.exe": "file" }), env: { PATH: "C:\\Bin;D:\\Tools" }, platform: "win32" });
  assert.equal(viaPath(), "D:\\Tools\\gh.exe");
  const viaProgramFiles = createGhResolver({
    fs: makeFs({ "C:\\Program Files\\GitHub CLI\\gh.exe": "file" }),
    env: { PATH: "", ProgramFiles: "C:\\Program Files" }, platform: "win32",
  });
  assert.equal(viaProgramFiles(), "C:\\Program Files\\GitHub CLI\\gh.exe");
  const viaLocalAppData = createGhResolver({
    fs: makeFs({ "C:\\Users\\u\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe": "file" }),
    env: { PATH: "", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, platform: "win32",
  });
  assert.equal(viaLocalAppData(), "C:\\Users\\u\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe");
});

test("㉟ 解析器：Linux 常见位置 /usr/bin／/snap／~/.local/bin；解析绝不抛（statSync 恒炸也回 null）", () => {
  assert.equal(createGhResolver({ fs: makeFs({ "/usr/bin/gh": "file" }), env: { PATH: "" }, platform: "linux" })(), "/usr/bin/gh");
  assert.equal(createGhResolver({ fs: makeFs({ "/snap/bin/gh": "file" }), env: { PATH: "" }, platform: "linux" })(), "/snap/bin/gh");
  assert.equal(
    createGhResolver({ fs: makeFs({ "/home/u/.local/bin/gh": "file" }), env: { PATH: "", HOME: "/home/u" }, platform: "linux" })(),
    "/home/u/.local/bin/gh",
  );
  const bomb = { statSync() { throw new TypeError("fixture: stat 探针恒炸"); } };
  assert.equal(createGhResolver({ fs: bomb, env: { PATH: "/bin" }, platform: "linux" })(), null, "解析绝不抛：异常按未找到收口");
});

// ---- 本轮追加：读请求自动接入 autoConnect（对齐参考项目 resolveLoungeReadAuth：
//      gh 已登录的读鉴权不依赖「已连接」会话态；断开优先；在途去重；新鲜窗复用）----

test("㊱ autoConnect：gh 已登录的未知会话首调即接入——connected、cacheKey user:<login>、status connected；已接入零重探；接入即出读令牌", async () => {
  let fake = null;
  fake = makeFakeGh((n) => (fake.calls[n - 1].args.join(" ") === "auth token" ? { stdout: FAKE_TOKEN } : { stdout: OK_BODY }));
  const auth = makeAuth(fake);
  assert.equal(auth.status().state, "unknown", "前置：未连接");
  const out = await auth.autoConnect();
  assert.equal(out.ok, true);
  assert.equal(out.switched, false);
  assert.deepEqual(out.identity, { login: "octocat", id: 583231, avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4" });
  assert.equal(fake.calls.length, 1, "恰一次探测");
  assert.equal(fake.calls[0].args.join(" "), "api user");
  assert.equal(auth.status().state, "connected", "与手动连接等价：state connected");
  assert.equal(auth.cacheKey(), "user:octocat");
  assert.equal(auth.status().identity.login, "octocat");
  await auth.autoConnect();
  assert.equal(fake.calls.length, 1, "已接入：再次 autoConnect 立即收口零新探测");
  assert.equal(await auth.readToken(), FAKE_TOKEN, "接入后读令牌可用（读链鉴权链路）");
});

test("㊲ autoConnect 失败矩阵：未登录／未安装 → 保持原态 resolve 不抛；新鲜窗内零重复探测（不重试风暴）；过窗才再探", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(1, { killed: false }), stderr: STDERR_NOT_LOGGED_IN }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  for (let i = 0; i < 5; i += 1) {
    assert.deepEqual(await auth.autoConnect(), { ok: false, error: "not_logged_in" }, "第 " + (i + 1) + " 次 resolve 不抛");
  }
  assert.equal(fake.calls.length, 1, "新鲜窗内复用失败结果：零重试风暴");
  assert.equal(auth.status().state, "unknown");
  assert.equal(auth.cacheKey(), "guest");
  assert.equal(await auth.readToken(), null, "未接入不出令牌（读回匿名）");
  clock.advance(61 * 1000);
  await auth.autoConnect();
  assert.equal(fake.calls.length, 2, "过窗后才再探一笔");

  const miss = makeFakeGh(() => ({ error: spawnError("ENOENT") }));
  const auth2 = makeAuth(miss);
  assert.deepEqual(await auth2.autoConnect(), { ok: false, error: "gh_not_installed" });
  assert.equal(auth2.status().state, "unknown");
  assert.equal(auth2.cacheKey(), "guest");
});

test("㊳ autoConnect 并发在途去重：同刻三笔共享同一次探测", async () => {
  const fake = makeFakeGh(() => ({ stdout: OK_BODY }));
  const auth = makeAuth(fake);
  const results = await Promise.all([auth.autoConnect(), auth.autoConnect(), auth.autoConnect()]);
  assert.equal(fake.calls.length, 1, "并发首调共享一次探测（在途去重）");
  for (const r of results) assert.equal(r.ok, true);
  assert.equal(auth.cacheKey(), "user:octocat");
});

test("㊴ disconnect 置 autoOff：本进程 autoConnect 不再接入（零探测、读回匿名）；显式 connect 成功解除", async () => {
  let fake = null;
  fake = makeFakeGh((n) => (fake.calls[n - 1].args.join(" ") === "auth token" ? { stdout: FAKE_TOKEN } : { stdout: okBody("octocat", 1, null) }));
  const clock = makeClock();
  const auth = makeAuth(fake, { now: clock.now });
  await auth.connect({ confirmed: true });
  assert.equal(auth.status().state, "connected");
  auth.disconnect();
  assert.deepEqual(await auth.autoConnect(), { ok: false, error: "disconnected" });
  assert.equal(fake.calls.length, 1, "断开后零探测（显式断开优先于自动接入）");
  assert.equal(await auth.readToken(), null, "读回匿名");

  // 显式连接成功：autoOff 解除，自动接入恢复（等价手动连接语义）。
  clock.advance(61 * 1000);
  const again = await auth.connect({ confirmed: true });
  assert.equal(again.ok, true);
  const resumed = await auth.autoConnect();
  assert.equal(resumed.ok, true);
  assert.equal(fake.calls.filter((c) => c.args.join(" ") === "api user").length, 2, "connect 真探测一笔，autoConnect 零新探测");
  assert.equal(auth.cacheKey(), "user:octocat");

  // 显式连接失败不解除 autoOff（只有成功才清）：断开后连接失败，自动接入仍被拒。
  const flaky = makeAuth(makeFakeGh(() => ({ error: spawnError(1, { killed: false }), stderr: STDERR_NOT_LOGGED_IN })));
  await flaky.connect({ confirmed: true });   // 探测失败：未接入
  flaky.disconnect();                          // autoOff 置位
  assert.deepEqual(await flaky.autoConnect(), { ok: false, error: "disconnected" }, "失败连接不解除 autoOff");
});

test("㊵ autoConnect：OAuth 记录在场 → 零 gh 直接接入（读令牌仍归 OAuth 链）；接入落地前被断开则放弃", async () => {
  const oauth = makeOauth("octocat");
  const fake = makeFakeGh(() => { throw new Error("OAuth 记录在场时不得拉起 gh"); });
  const auth = makeAuth(fake, { oauth });
  const out = await auth.autoConnect();
  assert.equal(out.ok, true);
  assert.equal(out.identity.login, "octocat");
  assert.equal(fake.calls.length, 0, "零 gh 接入");
  assert.equal(auth.status().state, "connected");
  assert.equal(auth.cacheKey(), "user:octocat");
  assert.equal(await auth.readToken(), null, "OAuth 会话不出 gh 令牌（既有优先级不变）");

  // 接入在途被显式断开：落地检查 autoOff，放弃本次接入（断开优先）。
  const auth2 = makeAuth(makeFakeGh(() => { throw new Error("不应拉起 gh"); }), { oauth: makeOauth("octocat") });
  const pending = auth2.autoConnect();
  auth2.disconnect();
  assert.deepEqual(await pending, { ok: false, error: "disconnected" });
  assert.equal(auth2.status().state, "guest");
});
