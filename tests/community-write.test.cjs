"use strict";
// T047「新话题」创建写入回归：community-write.cjs 全部经注入的假 execFile 运行（绝不真调 gh、
// 绝不发真实 GitHub 写入）。覆盖：输入校验顺序（confirmed → 连接态 → title → body）、在途防重复（busy）、
// 调用形态（gh api 本仓库 issues 端点逐字断言，tests.md §1 join 整串）、请求体只经 0600 临时 JSON 文件、
// 错误码映射（未安装／未登录／限流／网络／其它／超限）、超时与坏 JSON 按 unknown_outcome、html_url 前缀白名单、
// 失败草稿原样带回、临时目录清理、title/body 与 stderr 原文不进参数／返回值／日志、静态守卫。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-write.cjs");
const { createCommunityWriter } = require(MODULE_PATH);

const ISSUES_ARG = "repos/ByteRax/zcode-token-usage-statusbar/issues";
const URL_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/";
const OK_STDOUT = (n, url) => JSON.stringify({ number: n, html_url: url });

// 连接态桩：writer 只读 auth.status() 快照，本模块绝不为写路径拉起 gh。
function authStub(state) {
  return {
    status() {
      return { state: state || "connected", identity: { login: "octocat", id: 1, avatarUrl: null }, lastCheckedAt: 1 };
    },
  };
}

// 假 execFile：记录 (cmd, args, opts) 与调用时刻的请求体文件内容／权限位，按 responder 回放结果。
function makeFakeGh(responder) {
  const calls = [];
  const fake = (cmd, args, opts, cb) => {
    const inputPath = args[args.length - 1];
    let bodyJson;
    let fileMode;
    try {
      bodyJson = JSON.parse(fs.readFileSync(inputPath, "utf8"));
      fileMode = fs.statSync(inputPath).mode & 0o777;
    } catch (e) {
      bodyJson = undefined;
      fileMode = undefined;
    }
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts), inputPath, bodyJson, fileMode });
    const outcome = responder(calls.length) || {};
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fake.calls = calls;
  return fake;
}

// 手动放行的假 execFile：首笔回调挂起（建模在途），用 pending[i].release(outcome) 释放。
function makeGatedFake() {
  const calls = [];
  const pending = [];
  const fake = (cmd, args, opts, cb) => {
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts) });
    pending.push({ release: (outcome) => setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr)) });
  };
  fake.calls = calls;
  fake.pending = pending;
  return fake;
}

function spawnError(code, extra) {
  const err = new Error("injected spawn failure（夹具文本，不是真实输出）");
  if (code !== undefined) err.code = code;
  return Object.assign(err, extra || {});
}

function makeWriter(fake, extra) {
  return createCommunityWriter(Object.assign({ auth: authStub("connected"), execFile: fake }, extra || {}));
}

test("① 标题反例：空串／纯空白／缺标题／非字符串 → invalid_input 且零 gh 调用；draft 恒为字符串形态（非字符串标题归一空串）", async () => {
  const fake = makeFakeGh(() => { throw new Error("被拒的输入不得拉起 gh"); });
  const writer = makeWriter(fake);
  for (const title of ["", "   ", undefined, null, 42]) {
    const result = await writer.createTopic({ title, body: "正文", confirmed: true });
    const draftTitle = typeof title === "string" ? title : "";
    assert.deepEqual(result, { ok: false, error: "invalid_input", draft: { title: draftTitle, body: "正文" } }, `title=${JSON.stringify(title)}`);
  }
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("② 标题越界：去空白后超 200 字符（T070 口径，原 256）或含控制字符（\\u0007／换行）→ invalid_input；恰 200 字符放行", async () => {
  const badFake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const bad = makeWriter(badFake);
  for (const title of ["x".repeat(201), "x".repeat(257), "删\u007f除", "含\u0007响铃", "两\n行"]) {
    assert.equal((await bad.createTopic({ title, confirmed: true })).error, "invalid_input", JSON.stringify(title));
  }
  assert.equal(badFake.calls.length, 0);

  const okFake = makeFakeGh(() => ({ stdout: OK_STDOUT(1, URL_PREFIX + "1") }));
  const ok = makeWriter(okFake);
  const edge = await ok.createTopic({ title: "x".repeat(200), confirmed: true });
  assert.equal(edge.ok, true, "恰 200 字符（去空白后）应放行");
  assert.equal(okFake.calls.length, 1);
});

test("③ 正文反例：超 15000 字符（T070 口径，原 65536）／含 NUL／非字符串 → invalid_input；恰 15000 与缺省正文放行", async () => {
  const badFake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const bad = makeWriter(badFake);
  for (const body of ["y".repeat(15001), "y".repeat(65537), "a\u0000b", 42]) {
    assert.equal((await bad.createTopic({ title: "标题甲", body, confirmed: true })).error, "invalid_input", JSON.stringify(body).slice(0, 20));
  }
  assert.equal(badFake.calls.length, 0);

  const okFake = makeFakeGh(() => ({ stdout: OK_STDOUT(2, URL_PREFIX + "2") }));
  const ok = makeWriter(okFake);
  assert.equal((await ok.createTopic({ title: "标题甲", body: "y".repeat(15000), confirmed: true })).ok, true, "恰 15000 应放行");
  assert.equal((await ok.createTopic({ title: "标题", confirmed: true })).ok, true, "正文可缺省（按空串，标题走 2 起步的仅标题档）");
  assert.equal(okFake.calls.length, 2);
  assert.deepEqual(okFake.calls[1].bodyJson, { title: "[Feedback] 标题", body: "" });
});

test("④ 确认门：confirmed 非 true（含非对象输入）→ invalid_input 且零调用；未连接时 confirmed 缺失仍按 invalid_input（confirmed 先于连接态）", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const writer = makeWriter(fake, { auth: authStub("guest") });
  for (const confirmed of [false, 1, "true", undefined, null]) {
    assert.equal((await writer.createTopic({ title: "标题", body: "正文", confirmed })).error, "invalid_input", `confirmed=${JSON.stringify(confirmed)}`);
  }
  for (const bad of [undefined, null, "create", 42]) {
    assert.equal((await writer.createTopic(bad)).error, "invalid_input");
  }
  assert.equal(fake.calls.length, 0);
});

test("⑤ 连接门：未连接（unknown／guest）→ not_connected 且零调用；未连接＋坏标题 → not_connected（连接态先于标题校验）", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  for (const state of ["unknown", "guest"]) {
    const writer = makeWriter(fake, { auth: authStub(state) });
    assert.deepEqual(
      await writer.createTopic({ title: "标题", body: "正文", confirmed: true }),
      { ok: false, error: "not_connected", draft: { title: "标题", body: "正文" } },
      `state=${state}`,
    );
  }
  const ordered = makeWriter(fake, { auth: authStub("unknown") });
  assert.equal((await ordered.createTopic({ title: "", confirmed: true })).error, "not_connected", "连接态先于标题");
  assert.equal(fake.calls.length, 0);
});

test("⑥ 成功：调用形态逐字断言（gh api 本仓库 issues ＋ -X POST --input 临时文件）、opts 无 shell、请求体恰为 {title, body} 且 0600、返回 {ok, number, html_url, title}", async () => {
  const fake = makeFakeGh((n) => ({ stdout: OK_STDOUT(42, URL_PREFIX + "42") }));
  const lines = [];
  const writer = makeWriter(fake, { log: (l) => lines.push(l) });
  const result = await writer.createTopic({ title: "  Hello 社区  ", body: "正文内容X", confirmed: true });
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.equal(call.cmd, "gh");
  assert.deepEqual(call.args.slice(0, 5), ["api", ISSUES_ARG, "-X", "POST", "--input"]);
  assert.equal(typeof call.args[5], "string");
  assert.equal(call.cmd + " " + call.args.slice(0, 5).join(" "), "gh api " + ISSUES_ARG + " -X POST --input");
  const opts = call.opts;
  assert.ok(!("shell" in opts), "选项不得含 shell");
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.encoding, "utf8");
  assert.equal(typeof opts.timeout, "number");
  assert.ok(opts.timeout > 0);
  assert.equal(typeof opts.maxBuffer, "number");
  assert.ok(opts.maxBuffer > 0);
  // 请求体只经临时 JSON 文件：内容恰为 {title, body}（标题为「分类前缀＋去首尾空白」的最终形态，
  // T070：缺省 feedback → [Feedback]，权限 0600）。
  assert.deepEqual(call.bodyJson, { title: "[Feedback] Hello 社区", body: "正文内容X" });
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(call.fileMode, 0o600);
  assert.ok(path.basename(path.dirname(call.args[5])).startsWith("zusage-community-"), "临时目录前缀");
  assert.deepEqual(result, { ok: true, number: 42, html_url: URL_PREFIX + "42", title: "[Feedback] Hello 社区", category: "feedback" });
  assert.deepEqual(lines, ["community-write ok number=42"], "日志只有码与 number");
});

test("⑦ 用户内容不进命令行：任何参数都不含标题或正文子串", async () => {
  const title = "机密标题Alpha七四一";
  const body = "机密正文Beta九九零";
  const fake = makeFakeGh(() => ({ stdout: OK_STDOUT(7, URL_PREFIX + "7") }));
  const writer = makeWriter(fake);
  await writer.createTopic({ title, body, confirmed: true });
  assert.equal(fake.calls.length, 1);
  const joined = fake.calls[0].args.join("\u0000");
  assert.ok(!joined.includes(title), "标题不得出现在命令行参数");
  assert.ok(!joined.includes(body), "正文不得出现在命令行参数");
});

test("⑧ 临时目录清理（成功）：请求体目录在 mkdtemp 注入基址下、前缀 zusage-community-，成功后整目录删除", async () => {
  const testBase = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-write-test-"));
  try {
    const fake = makeFakeGh(() => ({ stdout: OK_STDOUT(9, URL_PREFIX + "9") }));
    const writer = makeWriter(fake, { tmpDir: testBase });
    const result = await writer.createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
    assert.equal(result.ok, true);
    const inputPath = fake.calls[0].args[5];
    assert.equal(path.basename(inputPath), "issue.json");
    assert.equal(path.dirname(path.dirname(inputPath)), testBase, "临时目录建在注入基址下");
    assert.equal(fs.existsSync(inputPath), false, "临时文件已删除");
    assert.equal(fs.existsSync(path.dirname(inputPath)), false, "临时目录已整删");
  } finally {
    fs.rmSync(testBase, { recursive: true, force: true });
  }
});

test("⑨ 临时目录清理（失败）＋失败草稿原样带回（标题不额外去空白）", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(1), stderr: "totally unexpected failure" }));
  const writer = makeWriter(fake);
  const title = "  草稿标题  ";
  const body = "草稿正文";
  const result = await writer.createTopic({ title, body, confirmed: true });
  assert.deepEqual(result, { ok: false, error: "write_failed", draft: { title, body } }, "草稿原样（未 trim）带回");
  const inputPath = fake.calls[0].args[5];
  assert.equal(fs.existsSync(inputPath), false, "失败后临时文件也已删除");
  assert.equal(fs.existsSync(path.dirname(inputPath)), false, "失败后临时目录已整删");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "失败后清在途");
});

test("⑩ gh 未安装（ENOENT）→ gh_not_installed，草稿带回、临时目录已清、在途解除", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError("ENOENT") }));
  const writer = makeWriter(fake);
  const result = await writer.createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
  assert.deepEqual(result, { ok: false, error: "gh_not_installed", draft: { title: "标题甲", body: "正文乙" } });
  assert.equal(fs.existsSync(path.dirname(fake.calls[0].args[5])), false);
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("⑪ 非零退出 stderr 映射：未登录／限流／网络／其它 → not_logged_in／rate_limited／network／write_failed，stderr 原文不进返回值与日志", async () => {
  const cases = [
    ["gh: Requires authentication (HTTP 401)", "not_logged_in"],
    ["API rate limit exceeded for 1.2.3.4", "rate_limited"],
    ["you have triggered an abuse detection mechanism", "rate_limited"],
    ["dial tcp 140.82.121.3:443: connect: connection refused", "network"],
    ["post https://api.github.com: no such host", "network"],
    ["some other server error text", "write_failed"],
  ];
  for (const [stderr, expected] of cases) {
    const lines = [];
    const fake = makeFakeGh(() => ({ error: spawnError(1), stderr }));
    const result = await makeWriter(fake, { log: (l) => lines.push(l) }).createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
    assert.deepEqual(result, { ok: false, error: expected, draft: { title: "标题甲", body: "正文乙" } }, `stderr=${stderr}`);
    const all = JSON.stringify(result) + "\n" + lines.join("\n");
    assert.ok(!all.includes(stderr), "不得透出 stderr 原文");
    assert.ok(!lines.join("\n").includes("标题甲") && !lines.join("\n").includes("正文乙"), "用户内容不进日志");
    assert.deepEqual(lines, [`community-write ${expected}`], "日志只有错误码");
  }
});

test("⑫ 超时：execFile 到点 kill（killed=true）→ unknown_outcome＋草稿带回；注入 timeoutMs 原样传入 opts.timeout", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }));
  const writer = makeWriter(fake, { timeoutMs: 1234 });
  const result = await writer.createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
  assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { title: "标题甲", body: "正文乙" } });
  assert.equal(fake.calls[0].opts.timeout, 1234, "超时参数已传入（execFile 负责到点杀子进程）");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("⑬ 在途防重复：首笔挂起时第二笔 → busy 且零新调用；首笔结束后在途解除、可再次创建", async () => {
  const fake = makeGatedFake();
  const lines = [];
  const writer = makeWriter(fake, { log: (l) => lines.push(l) });
  const first = writer.createTopic({ title: "第一笔", body: "正文1", confirmed: true });
  assert.equal(fake.calls.length, 1, "首笔同步发起");
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "topic" });
  const second = await writer.createTopic({ title: "第二笔", body: "正文2", confirmed: true });
  assert.deepEqual(second, { ok: false, error: "busy", draft: { title: "第二笔", body: "正文2" } });
  assert.equal(fake.calls.length, 1, "在途期间不得发第二笔");
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "topic" }, "busy 不解除首笔在途");

  fake.pending[0].release({ stdout: OK_STDOUT(11, URL_PREFIX + "11") });
  const firstResult = await first;
  assert.deepEqual(firstResult, { ok: true, number: 11, html_url: URL_PREFIX + "11", title: "[Feedback] 第一笔", category: "feedback" });
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "成功后清在途");

  const third = writer.createTopic({ title: "第三笔", body: "正文3", confirmed: true });
  assert.equal(fake.calls.length, 2, "首笔结束后可再次创建");
  fake.pending[1].release({ error: spawnError(1), stderr: "Requires authentication (HTTP 401)" });
  assert.equal((await third).error, "not_logged_in", "失败同样清在途，可再试");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("⑭ 退出 0 但回执不可读：坏 JSON／非对象／number 缺失或非正整数 → 一律 unknown_outcome（创建可能已发生，不得当确定性失败诱导重发）", async () => {
  for (const stdout of ["not json", "42", "[]", "null", JSON.stringify({ html_url: URL_PREFIX + "3" }), JSON.stringify({ number: 0 }), JSON.stringify({ number: "3" }), JSON.stringify({ number: 1.5 })]) {
    const fake = makeFakeGh(() => ({ stdout }));
    const result = await makeWriter(fake).createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { title: "标题甲", body: "正文乙" } }, `stdout=${stdout}`);
    assert.equal(fs.existsSync(path.dirname(fake.calls[0].args[5])), false, "unknown_outcome 同样清临时目录");
  }
});

test("⑮ html_url 前缀白名单（R2-A 响应变名核对收紧）：存在但非本仓库 issues 路径（其它仓库／其它主机／http／pull 段）→ 待确认 unknown_outcome（草稿带回）；缺失置 null；本仓库前缀原样保留", async () => {
  const okCases = [
    [URL_PREFIX + "12", URL_PREFIX + "12"],
    [URL_PREFIX + "12#issuecomment-1", URL_PREFIX + "12#issuecomment-1"],
    [undefined, null],
  ];
  for (const [url, expected] of okCases) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ number: 12, html_url: url }) }));
    const result = await makeWriter(fake).createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
    assert.deepEqual(result, { ok: true, number: 12, html_url: expected, title: "[Feedback] 标题甲", category: "feedback" }, `html_url=${String(url)}`);
  }
  /* R2-A：html_url 存在但仓库段不是固定端点（改名后经重定向成功的新名回执、他仓、仿冒主机、
   * 降级 http、错误路径段）——回执与期望端点不一致，一律「待确认」（unknown_outcome：写可能已
   * 发生，先查再重试，绝不按成功放行也绝不静默置 null），草稿原样带回。 */
  for (const url of [
    "https://github.com/other/repo/issues/12",
    "https://github.com/ByteRax/RaxBox/issues/12",
    "https://evil.example/ByteRax/zcode-token-usage-statusbar/issues/12",
    "http://github.com/ByteRax/zcode-token-usage-statusbar/issues/12",
    "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/12",
  ]) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ number: 12, html_url: url }) }));
    const result = await makeWriter(fake).createTopic({ title: "标题甲", body: "正文乙", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { title: "标题甲", body: "正文乙" } }, `html_url=${String(url)}`);
  }
});

test("⑯ 用户内容不进日志：注入 log 与 console 全通道拦截，成功与失败两路均无标题／正文子串", async () => {
  const title = "秘密标题Gamma";
  const body = "秘密正文Delta";
  const lines = [];
  const captured = [];
  const originals = {};
  for (const key of ["log", "warn", "error", "info"]) {
    originals[key] = console[key];
    console[key] = (...parts) => captured.push(parts.map(String).join(" "));
  }
  let okResult;
  let failResult;
  try {
    const fake = makeFakeGh((n) => (n === 1 ? { stdout: OK_STDOUT(21, URL_PREFIX + "21") } : { error: spawnError(1), stderr: "Requires authentication (HTTP 401)" }));
    const writer = makeWriter(fake, { log: (l) => lines.push(l) });
    okResult = await writer.createTopic({ title, body, confirmed: true });
    failResult = await writer.createTopic({ title, body, confirmed: true });
  } finally {
    for (const key of ["log", "warn", "error", "info"]) console[key] = originals[key];
  }
  assert.equal(okResult.ok, true);
  assert.equal(failResult.error, "not_logged_in");
  // 只查日志通道（注入 log ＋ console 全家）；返回值按契约带回 title/draft，不在禁列。
  const logged = JSON.stringify({ lines, captured });
  assert.ok(!logged.includes(title), "标题不进任何日志通道");
  assert.ok(!logged.includes(body), "正文不进任何日志通道");
  assert.deepEqual(lines, ["community-write ok number=21", "community-write not_logged_in"]);
});

test("⑰ 静态守卫与工厂契约：无 shell／动态执行／env／定时器／凭证与参考仓字样；gh 端点唯一且只指向本仓库；auth 缺失抛 TypeError；创建实例零调用零文件", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  const banned = [
    "shell: true", "shell:true", "eval(", "new Function(", "process.env",
    "auth token", "--show-token", "setInterval(", "setTimeout(",
    "elvisc06/antigravity-context-viewer", "#161",
  ];
  for (const item of banned) {
    assert.ok(!source.includes(item), `源码不得出现 ${item}`);
  }
  // 唯一子进程调用点，首参为解析出的 gh 路径（ghBin()：auth 带解析器时用解析结果，缺席回字面量 gh）；
  // 写入路径只出现本仓库常量（repos/ 恰一处）。
  const callSites = source.match(/execFile\s*\(/g) || [];
  assert.equal(callSites.length, 1, "execFile 调用点必须唯一");
  assert.match(source, /execFile\s*\(\s*ghBin\(\)/);
  assert.equal(source.indexOf("repos/"), source.lastIndexOf("repos/"), "仓库端点常量只出现一处");
  assert.ok(source.includes(JSON.stringify(ISSUES_ARG).slice(1, -1)), "端点为本仓库 issues 路径");
  assert.ok(source.includes('"' + URL_PREFIX + '"'), "html_url 前缀常量为本仓库");
  assert.ok(!source.includes("ByteRax/") || source.includes('"' + ISSUES_ARG + '"'), "仓库引用只经常量");
  // T052 卫生：导出面为可枚举键（T047 三键＋T070/A3 追加的 CONSTANTS／formatIssueTitle／hasSensitiveLeakText
  // ＋B-A 追加 PR 校验四键＋R2-A 追加 matchPostedTopic 话题链读回匹配）。
  assert.deepEqual(Object.keys(require(MODULE_PATH)).sort(),
    ["CONSTANTS", "createCommunityWriter", "createDraftStore", "ensurePrChecklistInBody", "formatIssueTitle", "formatPrTitle", "hasSensitiveLeakText", "matchPostedComment", "matchPostedTopic", "validatePrBaseSpec", "validatePrHeadSpec"]);

  // 工厂契约：auth 缺失／形状不对抛 TypeError（不静默带病运行）。
  for (const bad of [undefined, null, {}, { status: 42 }]) {
    assert.throws(() => createCommunityWriter({ auth: bad }), TypeError);
  }
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), execFile: "x" }), TypeError);
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), timeoutMs: -1 }), TypeError);
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), tmpDir: "" }), TypeError);

  // 创建实例零 gh 调用、零临时文件、在途为 false。
  const fake = makeFakeGh(() => { throw new Error("创建实例不得拉起 gh"); });
  const writer = makeWriter(fake);
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
  assert.equal(fake.calls.length, 0);
});

// 本轮追加：gh 可执行文件解析（真机问题：Dock 启动宿主 PATH 缺 /opt/homebrew/bin，按名字启动
// 直接 ENOENT）。解析器本体（createGhResolver）在 community-auth 的测试里专项覆盖；这里钉住写入
// 链的接线：auth.resolveGh() 的解析结果就是 execFile 首参；解析器缺席（旧注入面）回字面量 gh。
test("写入链 gh 路径解析：execFile 首参＝auth.resolveGh() 的解析结果（参数数组不变）；解析器缺席回字面量 gh", async () => {
  const resolvedAuth = authStub("connected");
  resolvedAuth.resolveGh = () => "/opt/homebrew/bin/gh";
  const fake = makeFakeGh(() => ({ stdout: OK_STDOUT(7, URL_PREFIX + "7") }));
  const writer = createCommunityWriter({ auth: resolvedAuth, execFile: fake });
  assert.equal((await writer.createTopic({ title: "Ttitle", body: "Bbody", confirmed: true })).ok, true);
  assert.equal(fake.calls[0].cmd, "/opt/homebrew/bin/gh", "写入子进程用解析出的 gh 路径");
  assert.equal(fake.calls[0].args.slice(0, 2).join(" "), "api " + ISSUES_ARG, "参数数组不变");

  const fake2 = makeFakeGh(() => ({ stdout: OK_STDOUT(7, URL_PREFIX + "7") }));
  const writer2 = makeWriter(fake2);   // 旧注入面：auth 无 resolveGh
  assert.equal((await writer2.createTopic({ title: "Ttitle", body: "Bbody", confirmed: true })).ok, true);
  assert.equal(fake2.calls[0].cmd, "gh", "解析器缺席回字面量 gh（旧注入面行为不变）");

  // 解析器在场但抛异常／回非字符串：同样回字面量 gh，绝不让注入面异常打断写入链。
  const poisonAuth = authStub("connected");
  poisonAuth.resolveGh = () => { throw new Error("fixture: resolver exploded"); };
  const fake3 = makeFakeGh(() => ({ stdout: OK_STDOUT(7, URL_PREFIX + "7") }));
  const writer3 = createCommunityWriter({ auth: poisonAuth, execFile: fake3 });
  assert.equal((await writer3.createTopic({ title: "Ttitle", body: "Bbody", confirmed: true })).ok, true);
  assert.equal(fake3.calls[0].cmd, "gh", "解析器异常回字面量 gh");
});

/* ======================================================================
 * T070/A3（2026-12-29 参考对齐 meter-community-submit L94/L482–499）：后端第二道敏感串
 * （标题与正文都查，错误码 sensitive，次序在 confirmed／连接之后、长度之前）＋话题分类
 * 枚举与发布标题前缀（[Feedback]/[Feature]/[Bug]/[Discussion]，已带 […] 不重复、截 200）。
 * ====================================================================== */
const { hasSensitiveLeakText, formatIssueTitle, CONSTANTS } = require(MODULE_PATH);

test("A3 敏感串第二道：标题或正文命中 → sensitive 且零 gh 调用；次序在 confirmed／连接之后、长度之前；纯函数矩阵与参考同款", async () => {
  const samples = [
    "C:\\Users\\me\\secret.txt",
    "/etc/passwd",
    "mail me at a.b@example.com please",
    "token ghp_1234567890abcedf12 embedded",
    "github_pat_ABCDEFGHIJ123456",
    "Authorization: Bearer abcdef123456",
    "key sk-abcdefghijklmnop",
    "payload eyJAxyzabcabc12.here",
  ];
  const fake = makeFakeGh(() => { throw new Error("命中敏感串不得拉起 gh"); });
  const writer = makeWriter(fake);
  for (const text of samples) {
    assert.equal((await writer.createTopic({ title: "标题甲", body: text, confirmed: true })).error, "sensitive", `body: ${text}`);
    assert.equal((await writer.createTopic({ title: text, body: "正文乙", confirmed: true })).error, "sensitive", `title: ${text}`);
    assert.equal((await writer.createComment({ issue: 7, body: text, confirmed: true })).error, "sensitive", `comment: ${text}`);
    assert.equal((await writer.editComment({ commentId: 9, body: text, expectedBody: "旧文", confirmed: true })).error, "sensitive", `edit: ${text}`);
  }
  assert.equal(fake.calls.length, 0, "敏感串命中零 gh 调用");
  /* 次序：未连接先报 not_connected、confirmed 缺失先报 invalid_input（两闸都在敏感串之前）。 */
  const gate = makeWriter(makeFakeGh(() => { throw new Error("不应被调用"); }), { auth: authStub("guest") });
  assert.equal((await gate.createTopic({ title: "标题甲", body: "mail a@b.com now", confirmed: true })).error, "not_connected");
  assert.equal((await gate.createComment({ issue: 7, body: "mail a@b.com now", confirmed: true })).error, "not_connected");
  const noConfirm = makeWriter(makeFakeGh(() => { throw new Error("不应被调用"); }));
  assert.equal((await noConfirm.createTopic({ title: "标题甲", body: "mail a@b.com now" })).error, "invalid_input");
  /* 次序：敏感串先于长度——超长正文夹带敏感串报 sensitive 而非 invalid_input。 */
  const both = makeWriter(makeFakeGh(() => { throw new Error("不应被调用"); }));
  assert.equal((await both.createTopic({ title: "标题甲", body: "a@b.com " + "y".repeat(15001), confirmed: true })).error, "sensitive");
  /* 纯函数：undefined／null 跳过、非串按 String() 检查、命中判定与正则语义一致。 */
  assert.equal(hasSensitiveLeakText(undefined, null), false);
  assert.equal(hasSensitiveLeakText("normal text", 42), false);
  assert.equal(hasSensitiveLeakText("see /Volumes/Backups/x"), true);
  assert.equal(CONSTANTS.commentBodyMax, 8000, "评论上限 8000 不动");
});

test("T070 分类前缀与发布口径：四分类前缀；已带 […] 不重复；合并后截 200；非法分类 invalid_input；回执带最终 title 与 category", async () => {
  const fake = makeFakeGh(() => ({ stdout: OK_STDOUT(21, URL_PREFIX + "21") }));
  const writer = makeWriter(fake);
  const cases = [
    ["feedback", "普通反馈", "[Feedback] 普通反馈"],
    ["feature", "功能建议甲", "[Feature] 功能建议甲"],
    ["bug", "缺陷报告甲", "[Bug] 缺陷报告甲"],
    ["discussion", "综合讨论帖", "[Discussion] 综合讨论帖"],
  ];
  for (const [category, title, finalTitle] of cases) {
    const r = await writer.createTopic({ title, body: "正文乙", category, confirmed: true });
    assert.deepEqual(r, { ok: true, number: 21, html_url: URL_PREFIX + "21", title: finalTitle, category }, `category=${category}`);
  }
  /* 已带「[…]」开头的标题不重复加前缀（分类仍回传）。 */
  const dup = await writer.createTopic({ title: "[Bug] 已带前缀", body: "正文乙", category: "feedback", confirmed: true });
  assert.deepEqual(dup, { ok: true, number: 21, html_url: URL_PREFIX + "21", title: "[Bug] 已带前缀", category: "feedback" });
  /* 非法分类（工具层之外的第二道）→ invalid_input。 */
  assert.equal((await writer.createTopic({ title: "标题甲", body: "正文乙", category: "spam", confirmed: true })).error, "invalid_input");
  assert.equal(fake.calls.length, 5);
  /* 纯函数（参考 formatIssueTitle 同型）：换行折叠、前缀合并截 200、下限由调用方给定。 */
  const folded = formatIssueTitle("a\nb\r\nc", "bug", 3);
  assert.deepEqual(folded, { ok: true, category: "bug", title: "[Bug] a b c" });
  const long = formatIssueTitle("t".repeat(195), "feature", 3);
  assert.equal(long.ok, true);
  assert.equal(long.title, ("[Feature] " + "t".repeat(195)).slice(0, 200));
  assert.equal(long.title.length, 200);
  assert.equal(formatIssueTitle("ab", "feedback", 3).ok, false, "低于调用方下限拒绝");
  assert.equal(formatIssueTitle("ab", "feedback", 2).ok, true, "仅标题档 2 起步放行");
  assert.equal(formatIssueTitle("ab", "no-such-cat", 2).category, "feedback", "未知分类兜底 feedback");
});

/* ======================================================================
 * T050 草稿存储（createDraftStore）——全部经真实临时目录（或内存 fs 桩）运行，
 * 绝不触碰扩展真实 dataPath、绝不真调 gh。草稿是用户未公开内容（community.md §9）：
 * 路径白名单（防注入）、身份隔离、0600、原子写无残留、容量上限、空草稿等价删除、
 * 删除可控（无自动过期）、日志只有身份键与键名。
 * ====================================================================== */

const { createDraftStore } = require(MODULE_PATH);

function makeStore(extra) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-draft-test-"));
  const store = createDraftStore(Object.assign({ dataPath: base }, extra || {}));
  return { base, store };
}
const withBase = async (base, fn) => {
  try { return await fn(); } finally { fs.rmSync(base, { recursive: true, force: true }); }
};

test("⑱ 草稿键白名单与注入矩阵：身份／帖键的非法输入一律 invalid_input 且零写盘；合法边界放行", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    const badIdentities = ["", "user:", "user:../x", "user:a/b", "user:a b", "user:a.b", "Guest", "guestx", "user:alice!", "user:" + "a".repeat(40), "user:" + "a".repeat(400), "../guest", null, 42, {}, []];
    for (const id of badIdentities) {
      const label = `identity=${String(typeof id === "string" ? id : JSON.stringify(id))}`;
      assert.deepEqual(await store.save(id, "new", { title: "T", body: "B" }), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.load(id, "new"), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.list(id), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.remove(id, "new"), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.clear(id), { ok: false, error: "invalid_input" }, label);
    }
    const badKeys = ["", "NEW", "new ", "issue:", "issue:0", "issue:1e3", "issue:-1", "issue:01", "issue:1.5", "issue:12345678901", "issue:1/../x", "../new", "new.json", null, 7, {}, []];
    for (const key of badKeys) {
      const label = `key=${String(JSON.stringify(key))}`;
      assert.deepEqual(await store.save("guest", key, { title: "T", body: "B" }), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.load("guest", key), { ok: false, error: "invalid_input" }, label);
      assert.deepEqual(await store.remove("guest", key), { ok: false, error: "invalid_input" }, label);
    }
    assert.deepEqual(fs.readdirSync(base), [], "被拒输入不得写盘（无目录无文件）");
    for (const id of ["guest", "user:a", "user:User-Name9", "user:" + "a".repeat(39)]) {
      for (const key of ["new", "issue:1", "issue:9", "issue:1234567890"]) {
        assert.equal((await store.save(id, key, { title: "标题", body: "正文" })).ok, true, `${id}/${key} 应放行`);
      }
    }
    assert.equal((await store.list("user:" + "a".repeat(39))).keys.length, 4, "合法身份四份草稿");
  });
});

test("⑲ save→load 往返：标题正文原文带回（不去空白）、文件 0600、原子写无临时残留、覆盖写更新", async () => {
  const { base, store } = makeStore({ now: () => 1766800000000 });
  await withBase(base, async () => {
    const saved = await store.save("user:alice", "issue:42", { title: "  草稿标题  ", body: "正文一\n正文二" });
    assert.deepEqual(Object.keys(saved), ["ok", "savedAt"], "成功形状恰 {ok, savedAt}");
    assert.equal(saved.savedAt, 1766800000000, "savedAt 取注入时钟");
    // T052 卫生：身份目录名编码为 user_<login>（冒号在 Windows NTFS 是数据流分隔符，建不出目录）。
    const dir = path.join(base, "community", "drafts", "user_alice");
    assert.equal(fs.existsSync(path.join(base, "community", "drafts", "user:alice")), false, "不再出现带冒号的目录名");
    const file = path.join(dir, "issue_42.json");
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "文件 0600");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["issue_42.json"], "无临时文件残留");
    assert.deepEqual(await store.load("user:alice", "issue:42"), {
      ok: true,
      draft: { title: "  草稿标题  ", body: "正文一\n正文二", savedAt: 1766800000000 },
    }, "往返原文带回");
    const again = await store.save("user:alice", "issue:42", { title: "第二版", body: "B2" });
    assert.equal((await store.load("user:alice", "issue:42")).draft.body, "B2", "覆盖写替换内容");
    assert.equal((await store.load("user:alice", "issue:42")).draft.savedAt, again.savedAt, "覆盖写更新 savedAt");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["issue_42.json"], "覆盖写同样无残留");
  });
});

test("⑳ 身份隔离：guest 与 user:a 同键互不可见；load 永不回退别的身份；第三身份读到 null／空清单", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    await store.save("guest", "new", { title: "游客草稿", body: "游客正文" });
    assert.deepEqual(await store.load("user:a", "new"), { ok: true, draft: null }, "另一身份读 guest 键 → null（不回退）");
    await store.save("user:a", "new", { title: "甲的草稿", body: "甲的正文" });
    assert.equal((await store.load("guest", "new")).draft.title, "游客草稿", "写甲不影响游客");
    assert.equal((await store.load("user:a", "new")).draft.title, "甲的草稿");
    assert.deepEqual(await store.list("user:b"), { ok: true, keys: [] }, "第三身份空清单");
    assert.equal((await store.load("user:b", "new")).draft, null, "目录不存在 → null");
    assert.equal((await store.load("guest", "issue:404")).draft, null, "同身份缺帖键 → null");
  });
});

test("㉑ 空草稿等价删除：去空白后都为空 → remove 语义（removed 布尔、文件真删）；单边为空仍是合法草稿", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    await store.save("guest", "new", { title: "有内容", body: "正文" });
    assert.deepEqual(await store.save("guest", "new", { title: "   ", body: "" }), { ok: true, removed: true }, "空白标题＋空正文 → 删除");
    assert.equal((await store.load("guest", "new")).draft, null);
    assert.deepEqual(await store.save("guest", "new", { title: "", body: "  " }), { ok: true, removed: false }, "本来就没有 → removed:false");
    await store.save("guest", "new", { title: "", body: "只有正文" });
    assert.equal((await store.load("guest", "new")).draft.body, "只有正文", "空标题不触发删除");
    await store.save("guest", "new", { title: "只有标题", body: "" });
    assert.equal((await store.load("guest", "new")).draft.title, "只有标题", "空正文不触发删除");
  });
});

test("㉒ 内容校验同写入服务：标题去空白超 256／控制字符、正文超 65536／NUL、非字符串字段 → invalid_input 且零写盘；恰边界放行", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    const bads = [
      { title: "x".repeat(257), body: "B" },
      { title: "含\u0007响铃", body: "B" },
      { title: "两\n行", body: "B" },
      { title: "T", body: "y".repeat(65537) },
      { title: "T", body: "a\u0000b" },
      { title: 42, body: "B" },
      { title: "T", body: null },
      { title: "T" },
      {},
      null,
    ];
    for (const draft of bads) {
      const label = JSON.stringify(draft).slice(0, 30);
      assert.deepEqual(await store.save("guest", "new", draft), { ok: false, error: "invalid_input" }, label);
    }
    assert.deepEqual(fs.readdirSync(base), [], "被拒草稿不落盘");
    assert.equal((await store.save("guest", "new", { title: "x".repeat(256), body: "y".repeat(65536) })).ok, true, "恰边界放行");
  });
});

test("㉓ 容量上限：超 maxDrafts 丢最旧（按 savedAt）；超 maxBytes 丢最旧；刚保存的永不逐出", async () => {
  let tick = 100;
  const first = makeStore({ now: () => (tick += 1), maxDrafts: 3 });
  await withBase(first.base, async () => {
    for (let i = 1; i <= 4; i += 1) await first.store.save("guest", "issue:" + i, { title: "T" + i, body: "B" + i });
    assert.deepEqual((await first.store.list("guest")).keys, ["issue:2", "issue:3", "issue:4"], "最旧 issue:1 被逐出");
    assert.equal(fs.existsSync(path.join(first.base, "community", "drafts", "guest", "issue_1.json")), false);
    assert.equal((await first.store.load("guest", "issue:4")).draft.body, "B4", "刚保存的保留");
  });
  const second = makeStore({ now: () => 5, maxBytes: 400 });
  await withBase(second.base, async () => {
    await second.store.save("guest", "issue:1", { title: "T", body: "x".repeat(200) });
    await second.store.save("guest", "issue:2", { title: "T", body: "y".repeat(200) });
    await second.store.save("guest", "issue:3", { title: "T", body: "z".repeat(200) });
    assert.deepEqual((await second.store.list("guest")).keys, ["issue:3"], "超字节逐出到只剩刚保存的这份");
  });
});

test("㉔ 坏文件与缺失目录：坏 JSON／形状不对 → draft null 不抛；文件缺失 → null；目录缺失 → null／空清单", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    const dir = path.join(base, "community", "drafts", "guest");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "new.json"), "{not json", { mode: 0o600 });
    assert.deepEqual(await store.load("guest", "new"), { ok: true, draft: null }, "坏 JSON → null");
    fs.writeFileSync(path.join(dir, "issue_5.json"), JSON.stringify({ title: 42, body: "B", savedAt: 1 }), { mode: 0o600 });
    assert.equal((await store.load("guest", "issue:5")).draft, null, "字段形状不对 → null");
    fs.writeFileSync(path.join(dir, "issue_6.json"), JSON.stringify(["数组"]), { mode: 0o600 });
    assert.equal((await store.load("guest", "issue:6")).draft, null, "数组 → null");
    assert.deepEqual((await store.list("guest")).keys.sort(), ["issue:5", "issue:6", "new"], "坏文件按现存计（savedAt 视 0，会被优先逐出）");
    assert.deepEqual(await store.load("guest", "issue:9"), { ok: true, draft: null }, "文件缺失 → null");
    assert.deepEqual(await store.list("user:b"), { ok: true, keys: [] }, "目录缺失 → 空清单");
    assert.deepEqual(await store.clear("user:b"), { ok: true, removed: 0 }, "目录缺失 clear → 0");
    assert.deepEqual(await store.remove("guest", "new"), { ok: true, removed: true }, "坏文件也能被显式删除");
    assert.equal(fs.existsSync(path.join(dir, "new.json")), false);
  });
});

test("㉕ remove／clear 只影响本身份：user:a 的删除与清空不碰 guest 的草稿", async () => {
  const { base, store } = makeStore();
  await withBase(base, async () => {
    await store.save("guest", "new", { title: "游客", body: "B" });
    await store.save("guest", "issue:1", { title: "", body: "游客回复" });
    await store.save("user:a", "new", { title: "甲", body: "B" });
    assert.deepEqual(await store.remove("user:a", "new"), { ok: true, removed: true });
    assert.deepEqual(await store.remove("user:a", "new"), { ok: true, removed: false }, "重复删除 removed:false");
    assert.equal((await store.load("guest", "new")).draft.title, "游客", "guest 草稿不受影响");
    await store.save("user:a", "issue:1", { title: "", body: "甲回复" });
    assert.deepEqual(await store.clear("user:a"), { ok: true, removed: 1 }, "clear 只数本身份");
    assert.equal((await store.load("guest", "issue:1")).draft.body, "游客回复", "guest 回复草稿原样");
    assert.deepEqual(await store.clear("user:a"), { ok: true, removed: 0 }, "已空再清 → 0");
    assert.deepEqual((await store.list("guest")).keys.sort(), ["issue:1", "new"], "guest 两份俱在");
  });
});

test("㉖ 日志只记身份键与键名：save／逐出／remove／clear／invalid_input 均无 title／body 子串", async () => {
  const lines = [];
  const { base, store } = makeStore({ log: (l) => lines.push(l), maxDrafts: 1 });
  await withBase(base, async () => {
    const title = "机密标题Epsilon";
    const body = "机密正文Zeta";
    await store.save("user:alice", "issue:7", { title, body });
    await store.save("user:alice", "issue:8", { title, body });   // 触发逐出
    await store.save("user:alice", "bad key", { title, body });   // invalid_input
    await store.save("guest", "issue:9", { title: "x".repeat(300), body });   // 内容校验 invalid_input
    await store.save("guest", "issue:9", { title: "", body: "访客回复" });   // 合法，供 clear 计数
    await store.remove("user:alice", "issue:8");
    await store.clear("guest");
    const all = lines.join("\n");
    assert.ok(!all.includes(title) && !all.includes(body) && !all.includes("x".repeat(300)), "内容不进日志");
    assert.ok(lines.every((l) => l.startsWith("community-draft ")), "统一前缀");
    assert.ok(lines.includes("community-draft save user:alice issue:7"), "save 日志只含身份与键");
    assert.ok(lines.includes("community-draft evict user:alice issue:7"), "逐出日志只含身份与键");
    assert.ok(lines.includes("community-draft remove user:alice issue:8"));
    assert.ok(lines.includes("community-draft clear guest n=1"));
    assert.deepEqual(lines.filter((l) => l === "community-draft invalid_input").length, 2, "两条被拒路径各记一条码");
  });
});

test("㉗ 工厂契约：dataPath／注入项形状不对抛 TypeError；fs 可注入（内存桩完整往返，不动真实磁盘）", async () => {
  assert.throws(() => createDraftStore(), TypeError);
  assert.throws(() => createDraftStore({}), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "" }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: 42 }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", fs: "x" }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", now: 1 }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", maxDrafts: 0 }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", maxDrafts: 1.5 }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", maxBytes: -1 }), TypeError);
  assert.throws(() => createDraftStore({ dataPath: "/tmp/x", log: "x" }), TypeError);

  const mem = new Map();
  const missing = () => { const e = new Error("ENOENT 注入桩"); e.code = "ENOENT"; return e; };
  const memFs = {
    mkdirSync: () => {},
    readdirSync: (dir) => [...mem.keys()].filter((k) => k.startsWith(dir + "/") || k.startsWith(dir + path.sep)).map((k) => path.basename(k)),   /* 产品用 path.join 拼键：Windows 上是反斜杠 */
    readFileSync: (file) => { if (!mem.has(file)) throw missing(); return mem.get(file); },
    writeFileSync: (file, text, opts) => {
      if (opts && opts.flag === "wx" && mem.has(file)) { const e = new Error("EEXIST 注入桩"); e.code = "EEXIST"; throw e; }
      mem.set(file, text);
    },
    renameSync: (from, to) => { const text = mem.get(from); mem.delete(from); mem.set(to, text); },
    unlinkSync: (file) => { if (!mem.delete(file)) throw missing(); },
    statSync: (file) => ({ size: (mem.get(file) || "").length, mode: 0o600 }),
  };
  const store = createDraftStore({ dataPath: "/virtual", fs: memFs, now: () => 7, maxDrafts: 2 });
  await store.save("guest", "new", { title: "内存桩", body: "B1" });
  await store.save("guest", "issue:1", { title: "", body: "B2" });
  await store.save("guest", "issue:2", { title: "", body: "B3" });   // 同刻时钟：按键名字典序逐出 issue:1
  assert.deepEqual(await store.load("guest", "issue:1"), { ok: true, draft: null }, "内存桩下逐出生效");
  assert.equal((await store.load("guest", "new")).draft.body, "B1", "其余两份保留");
  assert.deepEqual(await store.load("guest", "issue:2"), { ok: true, draft: { title: "", body: "B3", savedAt: 7 } });
  assert.deepEqual(await store.remove("guest", "issue:1"), { ok: true, removed: false }, "已逐出的键 remove → false");
});

test("㉘ list 按 savedAt 从旧到新、同刻按键名；键集只含白名单键", async () => {
  let tick = 5;
  const { base, store } = makeStore({ now: () => (tick += 10) });
  await withBase(base, async () => {
    await store.save("guest", "issue:9", { title: "", body: "b" });
    await store.save("guest", "new", { title: "t", body: "b" });
    await store.save("guest", "issue:1", { title: "", body: "b" });
    assert.deepEqual((await store.list("guest")).keys, ["issue:9", "new", "issue:1"], "按保存先后（savedAt 升序）");
    const same = makeStore({ now: () => 1 });
    await withBase(same.base, async () => {
      await same.store.save("guest", "issue:2", { title: "", body: "b" });
      await same.store.save("guest", "issue:10", { title: "", body: "b" });
      assert.deepEqual((await same.store.list("guest")).keys, ["issue:10", "issue:2"], "同刻按键名字典序（确定序）");
    });
    // 外来文件不进清单：手放一个非白名单名与子目录
    const dir = path.join(base, "community", "drafts", "guest");
    fs.writeFileSync(path.join(dir, ".issue_1.json.9.0.tmp"), "junk", { mode: 0o600 });
    fs.writeFileSync(path.join(dir, "hacker.json"), "junk", { mode: 0o600 });
    assert.deepEqual((await store.list("guest")).keys, ["issue:9", "new", "issue:1"], "临时文件与外来文件不进清单");
    assert.equal(fs.existsSync(path.join(dir, "hacker.json")), true, "外来文件不被触碰");
  });
});

/* ======================================================================
 * T051 Reaction（addReaction／removeReaction／listReactions）——全部经注入的假 execFile
 * 运行（绝不真调 gh、绝不发真实 GitHub 写入）。content 是 GitHub 八种枚举的白名单
 * （非自由文本，作为 -f content=<枚举> 进命令行是安全的）；目标 issue／commentId 恰有其一；
 * 与话题／评论共用在途闸；失败映射沿用话题链；读链（list）超时按 timeout。
 * ====================================================================== */

const REACTION_LIST = ["+1", "-1", "laugh", "hooray", "confused", "heart", "rocket", "eyes"];
const RX_STDOUT = (id, content) => JSON.stringify({ id: id, content: content });
const COMMENT_RX_ARG = (cid) => "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/" + cid + "/reactions";
const ISSUE_RX_ARG = (n) => "repos/ByteRax/zcode-token-usage-statusbar/issues/" + n + "/reactions";
const DELETE_RX_ARG = (id) => "repos/ByteRax/zcode-token-usage-statusbar/reactions/" + id;

test("㉙ content 白名单与注入矩阵：非白名单（含空格／分号／换行／自由文本／非字符串）→ invalid_input 零调用、失败形状不含 draft；八种枚举全放行", async () => {
  const bad = ["", " ", "+1 ", " +1", "+1;x", "a b", "content=+1", "--input", "-X", "DELETE", "thumbsup", "👍", "+1\n", "smile", 42, null, undefined, {}, []];
  for (const content of bad) {
    const fake = makeFakeGh(() => { throw new Error("被拒的 content 不得拉起 gh"); });
    const result = await makeWriter(fake).addReaction({ issue: 42, content: content, confirmed: true });
    assert.equal(result.error, "invalid_input", `content=${JSON.stringify(content)}`);
    assert.equal("draft" in result, false, "Reaction 失败不带 draft 键");
    assert.equal(fake.calls.length, 0);
  }
  const okFake = makeFakeGh((n) => ({ stdout: RX_STDOUT(100 + n, "+1") }));
  const ok = makeWriter(okFake);
  for (const content of REACTION_LIST) {
    assert.equal((await ok.addReaction({ issue: 1, content: content, confirmed: true })).ok, true, `content=${content} 应放行`);
  }
  assert.equal(okFake.calls.length, 8, "八种枚举各发一笔");
  assert.deepEqual(okFake.calls.map((c) => c.args[5]), REACTION_LIST.map((c) => "content=" + c), "-f content=<枚举> 逐字");
});

test("㉚ 目标校验：issue 与 commentId 恰有其一（都给／都不给 → invalid_input）；各自须为正整数；issue 守 31 位上界，commentId 允许超 32 位全局 id", async () => {
  const fake = makeFakeGh(() => { throw new Error("被拒的目标不得拉起 gh"); });
  for (const target of [{ issue: 42, commentId: 7 }, {}, { commentId: undefined }, { issue: null, commentId: null }]) {
    const result = await makeWriter(fake).addReaction(Object.assign({ content: "+1", confirmed: true }, target));
    assert.equal(result.error, "invalid_input", `target=${JSON.stringify(target)}`);
    assert.equal(fake.calls.length, 0);
  }
  for (const badIssue of ["42", 0, -1, 1.5, NaN, Infinity, 2147483648, null]) {
    assert.equal((await makeWriter(fake).addReaction({ issue: badIssue, content: "+1", confirmed: true })).error, "invalid_input", `issue=${String(badIssue)}`);
  }
  for (const badComment of ["7", 0, -3, 2.5, NaN, Infinity, null]) {
    assert.equal((await makeWriter(makeFakeGh(() => ({ stdout: RX_STDOUT(1, "+1") }))).addReaction({ commentId: badComment, content: "+1", confirmed: true })).error, "invalid_input", `commentId=${String(badComment)}`);
  }
  const edge = makeFakeGh((n) => ({ stdout: RX_STDOUT(200 + n, "+1") }));
  const writer = makeWriter(edge);
  assert.equal((await writer.addReaction({ issue: 1, content: "+1", confirmed: true })).ok, true, "issue=1 放行");
  assert.equal((await writer.addReaction({ issue: 2147483647, content: "+1", confirmed: true })).ok, true, "issue=2147483647 放行");
  assert.equal((await writer.addReaction({ commentId: 1, content: "+1", confirmed: true })).ok, true, "commentId=1 放行");
  assert.equal((await writer.addReaction({ commentId: 3000000000, content: "+1", confirmed: true })).ok, true, "commentId 超 32 位放行（GitHub 全局 id）");
  assert.equal(edge.calls[3].args[1], COMMENT_RX_ARG(3000000000), "全局 id 原样进路径段");
});

test("㉛ addReaction 调用形态逐字（issue 与 comment 两条路径）：gh api …reactions -X POST -f content=<枚举>；opts 无 shell；无临时文件（args 恰 6 段）", async () => {
  const fake = makeFakeGh((n) => ({ stdout: RX_STDOUT(300 + n, "heart") }));
  const writer = makeWriter(fake);
  await writer.addReaction({ issue: 42, content: "heart", confirmed: true });
  await writer.addReaction({ commentId: 987654321, content: "heart", confirmed: true });
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[0].cmd, "gh");
  assert.deepEqual(fake.calls[0].args, ["api", ISSUE_RX_ARG(42), "-X", "POST", "-f", "content=heart"]);
  assert.deepEqual(fake.calls[1].args, ["api", COMMENT_RX_ARG(987654321), "-X", "POST", "-f", "content=heart"]);
  for (const call of fake.calls) {
    assert.ok(!("shell" in call.opts), "选项不得含 shell");
    assert.equal(call.opts.windowsHide, true);
    assert.equal(call.opts.encoding, "utf8");
    assert.equal(typeof call.opts.timeout, "number");
    assert.ok(call.opts.timeout > 0);
    assert.equal(call.args.length, 6, "无 --input／无临时文件路径段");
    assert.equal(call.bodyJson, undefined, "请求体不经临时文件");
  }
  const injectedFake = makeFakeGh(() => ({ stdout: RX_STDOUT(1, "+1") }));
  const injected = makeWriter(injectedFake, { timeoutMs: 4321 });
  await injected.addReaction({ issue: 9, content: "+1", confirmed: true });
  assert.equal(injectedFake.calls[0].opts.timeout, 4321, "注入 timeoutMs 原样传入 opts.timeout");
});

test("㉜ 校验序（任务卡钉死）：在途 → confirmed → 连接态 → 目标 → content（逐级翻转断言）", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const gated = makeGatedFake();
  const busyWriter = makeWriter(gated);
  const inFlight = busyWriter.addReaction({ issue: 1, content: "+1", confirmed: true });
  assert.deepEqual(busyWriter.status(), { inFlight: true, inFlightType: "reaction" });
  assert.equal(busyWriter.status().inFlightType, "reaction", "在途类型标记 reaction（普通可枚举字段）");
  assert.equal((await busyWriter.addReaction({ issue: 1, content: "+1", confirmed: false })).error, "busy", "在途先于 confirmed（confirmed:false 也回 busy）");
  gated.pending[0].release({ stdout: RX_STDOUT(400, "+1") });
  assert.equal((await inFlight).ok, true, "首笔结束后清闸");

  const guest = makeWriter(fake, { auth: authStub("guest") });
  assert.equal((await guest.addReaction({ issue: 1, content: "+1", confirmed: false })).error, "invalid_input", "confirmed 先于连接态");
  assert.equal((await guest.addReaction({ issue: 1, content: "+1", confirmed: true })).error, "not_connected", "连接态先于目标");
  assert.equal((await guest.addReaction({ issue: 0, content: "+1", confirmed: true })).error, "not_connected", "坏目标在未连接时仍按 not_connected");
  const ordered = makeWriter(fake);
  assert.equal((await ordered.addReaction({ issue: 0, commentId: 0, content: "nope", confirmed: true })).error, "invalid_input", "目标先于 content（双目标＋坏 content 仍 invalid_input）");
  assert.equal(fake.calls.length, 0, "以上全部零 gh 调用");
});

test("㉝ addReaction 成功解析与 html_url 白名单（R2-A：前缀不符 → 待确认 unknown_outcome，缺失置 null）；退出 0 但回执不可读 → unknown_outcome；成功日志只有 ok reaction=<id>", async () => {
  const lines = [];
  const prefix = URL_PREFIX;
  const okCases = [
    [prefix + "42", prefix + "42"],
    [prefix + "42#reaction-77", prefix + "42#reaction-77"],
    [undefined, null],
  ];
  for (const [url, expected] of okCases) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 77, content: "+1", html_url: url }) }));
    const result = await makeWriter(fake).addReaction({ issue: 42, content: "+1", confirmed: true });
    assert.deepEqual(result, { ok: true, reaction: { id: 77, content: "+1", html_url: expected } }, `html_url=${String(url)}`);
  }
  /* R2-A：html_url 存在但仓库前缀不符（新名回执／他仓／仿冒主机／http）→ 待确认，不按成功放行。 */
  for (const url of [
    "https://github.com/other/repo/issues/42",
    "https://github.com/ByteRax/RaxBox/issues/42",
    "https://evil.example/ByteRax/zcode-token-usage-statusbar/issues/42",
    "http://github.com/ByteRax/zcode-token-usage-statusbar/issues/42",
  ]) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 77, content: "+1", html_url: url }) }));
    const result = await makeWriter(fake).addReaction({ issue: 42, content: "+1", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome" }, `html_url=${String(url)}`);
  }
  const okWriter = makeWriter(makeFakeGh(() => ({ stdout: RX_STDOUT(77, "heart") })), { log: (l) => lines.push(l) });
  assert.deepEqual(await okWriter.addReaction({ issue: 42, content: "heart", confirmed: true }), { ok: true, reaction: { id: 77, content: "heart", html_url: null } });
  assert.deepEqual(lines, ["community-write ok reaction=77"], "日志只有码与 id");
  for (const stdout of ["not json", "42", "[]", "null", JSON.stringify({ content: "+1" }), JSON.stringify({ id: 0 }), JSON.stringify({ id: "7" }), JSON.stringify({ id: 1.5 })]) {
    const badFake = makeFakeGh(() => ({ stdout: stdout }));
    const result = await makeWriter(badFake).addReaction({ issue: 42, content: "+1", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome" }, `stdout=${stdout}`);
  }
});

test("㉞ addReaction 失败映射沿用话题链：ENOENT／未登录／限流／断网／其它 → 各码；killed=true → unknown_outcome；stderr 原文不进返回值与日志", async () => {
  const cases = [
    [{ error: spawnError("ENOENT") }, "gh_not_installed"],
    [{ error: spawnError(1), stderr: "gh: Requires authentication (HTTP 401)" }, "not_logged_in"],
    [{ error: spawnError(1), stderr: "API rate limit exceeded" }, "rate_limited"],
    [{ error: spawnError(1), stderr: "dial tcp 140.82.121.3:443: connect: connection refused" }, "network"],
    [{ error: spawnError(1), stderr: "some other server error text" }, "write_failed"],
    [{ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }, "unknown_outcome"],
  ];
  for (const [outcome, expected] of cases) {
    const lines = [];
    const fake = makeFakeGh(() => outcome);
    const writer = makeWriter(fake, { log: (l) => lines.push(l) });
    const result = await writer.addReaction({ issue: 42, content: "rocket", confirmed: true });
    assert.deepEqual(result, { ok: false, error: expected }, `expected=${expected}`);
    const all = JSON.stringify(result) + "\n" + lines.join("\n");
    if (outcome.stderr) assert.ok(!all.includes(outcome.stderr), "不得透出 stderr 原文");
    assert.ok(!all.includes("rocket"), "content 枚举也不进失败日志");
    assert.deepEqual(lines, [`community-write ${expected}`], "日志只有错误码");
    assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "失败后清在途");
  }
});

test("㉟ removeReaction：调用形态逐字（gh api …reactions/<id> -X DELETE）；204 空 stdout → removed:true；404 → removed:false+not_found（幂等）；无效 reactionId／未确认 → invalid_input 零调用", async () => {
  const badFake = makeFakeGh(() => { throw new Error("被拒输入不得拉起 gh"); });
  for (const reactionId of ["77", 0, -1, 1.5, NaN, Infinity, null, undefined]) {
    assert.equal((await makeWriter(badFake).removeReaction({ reactionId: reactionId, confirmed: true })).error, "invalid_input", `reactionId=${String(reactionId)}`);
  }
  for (const confirmed of [false, 1, "true", undefined, null]) {
    assert.equal((await makeWriter(badFake).removeReaction({ reactionId: 77, confirmed: confirmed })).error, "invalid_input", `confirmed=${JSON.stringify(confirmed)}`);
  }
  assert.equal((await makeWriter(badFake, { auth: authStub("guest") }).removeReaction({ reactionId: 77, confirmed: true })).error, "not_connected");
  assert.equal(badFake.calls.length, 0);

  const okFake = makeFakeGh(() => ({ stdout: "" }));
  const lines = [];
  const okWriter = makeWriter(okFake, { log: (l) => lines.push(l) });
  assert.deepEqual(await okWriter.removeReaction({ reactionId: 77, confirmed: true }), { ok: true, removed: true }, "204 空回执 → removed:true");
  assert.deepEqual(okFake.calls[0].args, ["api", DELETE_RX_ARG(77), "-X", "DELETE"], "DELETE 路径逐字");
  assert.ok(!("shell" in okFake.calls[0].opts));
  assert.equal(okFake.calls[0].args.length, 4, "无请求体无临时文件");

  const nfFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Not Found (HTTP 404)" }));
  const nfLines = [];
  assert.deepEqual(await makeWriter(nfFake, { log: (l) => nfLines.push(l) }).removeReaction({ reactionId: 404, confirmed: true }), { ok: true, removed: false, error: "not_found" }, "404 幂等：已不存在视为已撤销");
  assert.deepEqual(nfLines, ["community-write remove reaction=404 not_found"], "404 日志不透 stderr 原文");
  assert.ok(!JSON.stringify(nfLines).includes("Not Found (HTTP 404)"));
  assert.deepEqual(lines, ["community-write remove reaction=77"], "成功日志只有码与 id");
});

test("㊱ removeReaction 失败映射：未登录／限流／断网／其它／killed → unknown_outcome；removeReaction 也在在途时被 busy 拦下", async () => {
  const cases = [
    [{ error: spawnError(1), stderr: "gh: Requires authentication (HTTP 401)" }, "not_logged_in"],
    [{ error: spawnError(1), stderr: "API rate limit exceeded" }, "rate_limited"],
    [{ error: spawnError(1), stderr: "dial tcp: connect: connection refused" }, "network"],
    [{ error: spawnError(1), stderr: "weird failure text" }, "write_failed"],
    [{ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }, "unknown_outcome"],
  ];
  for (const [outcome, expected] of cases) {
    const fake = makeFakeGh(() => outcome);
    const result = await makeWriter(fake).removeReaction({ reactionId: 77, confirmed: true });
    assert.deepEqual(result, { ok: false, error: expected }, `expected=${expected}`);
    if (outcome.stderr) assert.ok(!JSON.stringify(result).includes(outcome.stderr), "stderr 原文不泄漏");
  }
  const gated = makeGatedFake();
  const writer = makeWriter(gated);
  const first = writer.addReaction({ issue: 1, content: "+1", confirmed: true });
  assert.equal((await writer.removeReaction({ reactionId: 1, confirmed: true })).error, "busy", "reaction 增删共用在途闸");
  gated.pending[0].release({ stdout: RX_STDOUT(9, "+1") });
  await first;
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("㊲ listReactions（只读）：两条路径逐字（?per_page=100）＋归一（id/content/login；已删除作者 login null；白名单外丢弃）＋bad_json＋killed → timeout＋不占在途闸", async () => {
  const fake = makeFakeGh((n) => ({
    stdout: JSON.stringify([
      { id: 11, content: "+1", user: { login: "alice" } },
      { id: 12, content: "heart", user: null },
      { id: 13, content: "rocket" },
      { id: 14, content: "nope", user: { login: "bob" } },
      { id: 0, content: "+1", user: { login: "bob" } },
      { id: "15", content: "+1", user: { login: "bob" } },
      "junk",
    ]),
  }));
  const lines = [];
  const writer = makeWriter(fake, { log: (l) => lines.push(l) });
  assert.deepEqual(await writer.listReactions({ issue: 42 }), {
    ok: true,
    items: [
      { id: 11, content: "+1", login: "alice" },
      { id: 12, content: "heart", login: null },
      { id: 13, content: "rocket", login: null },
    ],
  }, "归一：白名单外与非正整数条目丢弃、已删除作者 login null");
  assert.deepEqual(fake.calls[0].args, ["api", ISSUE_RX_ARG(42) + "?per_page=100"], "issue 路径逐字");
  const second = await writer.listReactions({ commentId: 555 });
  assert.deepEqual(second, {
    ok: true,
    items: [
      { id: 11, content: "+1", login: "alice" },
      { id: 12, content: "heart", login: null },
      { id: 13, content: "rocket", login: null },
    ],
  }, "comment 目标同样归一");
  assert.deepEqual(fake.calls[1].args, ["api", COMMENT_RX_ARG(555) + "?per_page=100"], "comment 路径逐字");
  assert.deepEqual(lines.slice(-1), ["community-write list reactions n=3"], "日志只有码与条数");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "只读不占写入在途闸");

  for (const target of [{ issue: 1, commentId: 2 }, {}, { issue: 0 }, { commentId: 0 }, { issue: "1" }]) {
    assert.equal((await writer.listReactions(target)).error, "invalid_input", `target=${JSON.stringify(target)}`);
  }
  assert.equal(fake.calls.length, 2, "非法目标零调用");

  const badFake = makeFakeGh(() => ({ stdout: "not json" }));
  assert.equal((await makeWriter(badFake).listReactions({ issue: 1 })).error, "bad_json", "非数组回执 → bad_json");
  const killFake = makeFakeGh(() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }));
  assert.equal((await makeWriter(killFake).listReactions({ issue: 1 })).error, "timeout", "读链超时按 timeout（可安全重试，非 unknown_outcome）");
  const authFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Requires authentication (HTTP 401)" }));
  assert.equal((await makeWriter(authFake).listReactions({ issue: 1 })).error, "not_logged_in");
});

test("㊳ 共用在途闸：Reaction 在途时创建话题／发评论 → busy 且零新调用；话题在途时 addReaction 同样 busy；释放后解除", async () => {
  const gated = makeGatedFake();
  const lines = [];
  const writer = makeWriter(gated, { log: (l) => lines.push(l) });
  const rxInFlight = writer.addReaction({ issue: 42, content: "eyes", confirmed: true });
  assert.equal(gated.calls.length, 1, "reaction 同步发起");
  assert.deepEqual(await writer.createTopic({ title: "标题", body: "正文", confirmed: true }), { ok: false, error: "busy", draft: { title: "标题", body: "正文" } }, "reaction 在途 → 话题 busy");
  assert.deepEqual(await writer.createComment({ issue: 42, body: "回复", confirmed: true }), { ok: false, error: "busy", draft: { issue: 42, body: "回复" } }, "reaction 在途 → 评论 busy");
  assert.equal(gated.calls.length, 1, "busy 零新调用");
  gated.pending[0].release({ stdout: RX_STDOUT(501, "eyes") });
  assert.deepEqual(await rxInFlight, { ok: true, reaction: { id: 501, content: "eyes", html_url: null } });
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "释放后在途解除");

  const topicInFlight = writer.createTopic({ title: "T2title", body: "B2body", confirmed: true });
  assert.equal((await writer.addReaction({ issue: 42, content: "+1", confirmed: true })).error, "busy", "话题在途 → reaction busy");
  gated.pending[1].release({ stdout: OK_STDOUT(8, URL_PREFIX + "8") });
  assert.equal((await topicInFlight).ok, true);
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("㊴ 日志无自由文本：add／remove／list 成功与失败多路日志只含码与编号，content 枚举与 stderr 均不出现（console 四通道反证）", async () => {
  const lines = [];
  const captured = [];
  const originals = {};
  for (const key of ["log", "warn", "error", "info"]) {
    originals[key] = console[key];
    console[key] = (...parts) => captured.push(parts.map(String).join(" "));
  }
  try {
    const fake = makeFakeGh((n) => (n === 1
      ? { stdout: RX_STDOUT(601, "hooray") }
      : n === 2
        ? { error: spawnError(1), stderr: "Requires authentication (HTTP 401)" }
        : n === 4
          ? { stdout: "[]" }
          : { stdout: "" }));
    const writer = makeWriter(fake, { log: (l) => lines.push(l) });
    assert.equal((await writer.addReaction({ issue: 7, content: "hooray", confirmed: true })).ok, true);
    assert.equal((await writer.addReaction({ commentId: 9, content: "hooray", confirmed: true })).error, "not_logged_in");
    assert.equal((await writer.removeReaction({ reactionId: 601, confirmed: true })).ok, true);
    assert.equal((await writer.listReactions({ issue: 7 })).ok, true);
  } finally {
    for (const key of ["log", "warn", "error", "info"]) console[key] = originals[key];
  }
  const logged = JSON.stringify({ lines: lines, captured: captured });
  assert.ok(!logged.includes("hooray"), "content 枚举不进日志");
  assert.ok(!logged.includes("Requires authentication"), "stderr 原文不进日志");
  assert.deepEqual(lines, [
    "community-write ok reaction=601",
    "community-write not_logged_in",
    "community-write remove reaction=601",
    "community-write list reactions n=0",
  ], "四路日志逐字");
});

test("㊵ Reaction 静态与冻结面：execFile 调用点仍唯一且首参 gh；本仓库路径字面量仍只一处；DELETE 端点由常量派生；module.exports 可枚举面不变", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  const callSites = source.match(/execFile\s*\(/g) || [];
  assert.equal(callSites.length, 1, "子进程调用点仍唯一（Reaction 三路共用 ghExec）");
  assert.equal(source.indexOf("repos/"), source.lastIndexOf("repos/"), "仓库路径字面量仍只有常量一处");
  assert.ok(source.includes('"' + URL_PREFIX + '"'));
  assert.ok(source.includes("REACTION_CONTENTS"), "白名单常量在场");
  assert.ok(source.includes('"-X", "DELETE"'), "DELETE 方法字面量在场");
  assert.deepEqual(Object.keys(require(MODULE_PATH)).sort(),
    ["CONSTANTS", "createCommunityWriter", "createDraftStore", "ensurePrChecklistInBody", "formatIssueTitle", "formatPrTitle", "hasSensitiveLeakText", "matchPostedComment", "matchPostedTopic", "validatePrBaseSpec", "validatePrHeadSpec"],
    "module.exports 可枚举面（T052 三键＋T070/A3 追加三键＋B-A 追加 PR 校验四键＋R2-A 追加 matchPostedTopic）");
});
