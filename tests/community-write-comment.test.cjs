"use strict";
// T048「回复评论」与先查再重试回归：community-write.cjs 的 createComment／verifyCommentPosted／
// matchPostedComment 全部经注入的假 execFile 运行（绝不真调 gh、绝不发真实 GitHub 写入与读取）。
// 覆盖：校验序（在途 → confirmed → 连接态 → issue → body）、目标编号与用户手势绑定（issue 只进路径、
// body 只经 0600 临时文件）、话题/评论共用在途闸（busy）、错误码映射（locked；maxBuffer 收严为
// unknown_outcome）、先查再重试（since 窗口、GET 形态逐字、命中/未命中、读取失败）、
// matchPostedComment 纯函数矩阵、日志脱敏、静态守卫，以及导出/状态形状与 T052 卫生后一致
// （status()／module 均为普通可枚举属性、createTopic 行为不变；完整回归另跑 tests/community-write.test.cjs）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-write.cjs");
const mod = require(MODULE_PATH);
const { createCommunityWriter, matchPostedComment } = mod;

const REPO = "ByteRax/zcode-token-usage-statusbar";
const ISSUES_ARG = "repos/" + REPO + "/issues";
const URL_PREFIX = "https://github.com/" + REPO + "/issues/";
const NOW_MS = Date.UTC(2026, 11, 27, 12, 0, 0);   // 2026-12-27T12:00:00.000Z（verify 的假时钟）
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// 连接态桩：writer 只读 auth.status() 快照；identity 仅在 connected 时存在（verify 的作者匹配需要 login）。
function authStub(state, login) {
  const resolved = state || "connected";
  return {
    status() {
      return {
        state: resolved,
        identity: resolved === "connected" ? { login: login || "octocat", id: 1, avatarUrl: null } : null,
        lastCheckedAt: 1,
      };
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

test("① 正文反例：空串／纯空白／超 8000（含去空白后超限）／含 NUL／非字符串 → invalid_input 且零 gh 调用；恰 8000 放行；draft 的 body 非字符串归一空串", async () => {
  const badFake = makeFakeGh(() => { throw new Error("被拒的输入不得拉起 gh"); });
  const bad = makeWriter(badFake);
  for (const body of ["", "   ", "\n\t ", "y".repeat(8001), "  " + "y".repeat(8001) + "  ", "a\u0000b", 42, null]) {
    const result = await bad.createComment({ issue: 7, body, confirmed: true });
    const draftBody = typeof body === "string" ? body : "";
    assert.deepEqual(result, { ok: false, error: "invalid_input", draft: { issue: 7, body: draftBody } }, JSON.stringify(body).slice(0, 20));
  }
  assert.equal(badFake.calls.length, 0);

  const okFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 5, html_url: URL_PREFIX + "7#issuecomment-5" }) }));
  const ok = makeWriter(okFake);
  assert.equal((await ok.createComment({ issue: 7, body: "y".repeat(8000), confirmed: true })).ok, true, "恰 8000 应放行");
  assert.equal(okFake.calls.length, 1);
});

test("② issue 非法形态：0／负数／\"12\"／小数／2147483648／NaN／Infinity／null／缺省 → invalid_input 且零调用；draft 原样带回 issue", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const writer = makeWriter(fake);
  for (const issue of [0, -1, -2147483648, "12", 1.5, 2147483648, NaN, Infinity, null, undefined]) {
    const result = await writer.createComment({ issue, body: "正文", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "invalid_input", draft: { issue, body: "正文" } }, `issue=${String(issue)}`);
  }
  for (const bad of [undefined, null, 42, "comment"]) {
    const result = await writer.createComment(bad);
    assert.equal(result.error, "invalid_input", `非对象输入 ${String(bad)}`);
    assert.equal(result.draft.body, "", "非对象输入的 draft.body 归一空串");
  }
  assert.equal(fake.calls.length, 0);
});

test("③ 确认门：confirmed 非 true（含非对象输入）→ invalid_input 且零调用；未连接时 confirmed 缺失仍按 invalid_input（confirmed 先于连接态）", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const writer = makeWriter(fake, { auth: authStub("guest") });
  for (const confirmed of [false, 1, "true", undefined, null]) {
    assert.equal((await writer.createComment({ issue: 7, body: "正文", confirmed })).error, "invalid_input", `confirmed=${JSON.stringify(confirmed)}`);
  }
  for (const bad of [undefined, null, 42]) {
    assert.equal((await writer.createComment(bad)).error, "invalid_input");
  }
  assert.equal(fake.calls.length, 0);
});

test("④ 连接门：未连接（unknown／guest）→ not_connected 且零调用；未连接＋issue 非法 → not_connected（连接态先于 issue 校验）", async () => {
  const fake = makeFakeGh(() => { throw new Error("不应被调用"); });
  for (const state of ["unknown", "guest"]) {
    const writer = makeWriter(fake, { auth: authStub(state) });
    assert.deepEqual(
      await writer.createComment({ issue: 7, body: "正文", confirmed: true }),
      { ok: false, error: "not_connected", draft: { issue: 7, body: "正文" } },
      `state=${state}`,
    );
  }
  const ordered = makeWriter(fake, { auth: authStub("unknown") });
  assert.equal((await ordered.createComment({ issue: 0, body: "正文", confirmed: true })).error, "not_connected", "连接态先于 issue");
  assert.equal(fake.calls.length, 0);
});

test("⑤ 成功：调用形态逐字（gh api 本仓库 issues/<n>/comments ＋ -X POST --input）、opts 无 shell、请求体恰为 {body} 且 0600、返回 {ok,id,number,html_url,body}＋issue 上下界", async () => {
  const testBase = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-comment-test-"));
  try {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 987654321, html_url: URL_PREFIX + "42#issuecomment-987654321" }) }));
    const lines = [];
    const writer = makeWriter(fake, { log: (l) => lines.push(l), tmpDir: testBase });
    const result = await writer.createComment({ issue: 42, body: "  正文内容X  ", confirmed: true });
    assert.equal(fake.calls.length, 1);
    const call = fake.calls[0];
    assert.equal(call.cmd, "gh");
    assert.deepEqual(call.args.slice(0, 5), ["api", ISSUES_ARG + "/42/comments", "-X", "POST", "--input"]);
    assert.equal(typeof call.args[5], "string");
    assert.equal(call.cmd + " " + call.args.slice(0, 5).join(" "), "gh api " + ISSUES_ARG + "/42/comments -X POST --input");
    const opts = call.opts;
    assert.ok(!("shell" in opts), "选项不得含 shell");
    assert.equal(opts.windowsHide, true);
    assert.equal(opts.encoding, "utf8");
    assert.equal(typeof opts.timeout, "number");
    assert.ok(opts.timeout > 0);
    assert.equal(typeof opts.maxBuffer, "number");
    assert.ok(opts.maxBuffer > 0);
    // 请求体只含 body（目标帖号只在路径里，与用户手势绑定），且为去首尾空白后的提交形态；权限 0600。
    assert.deepEqual(call.bodyJson, { body: "正文内容X" });
    /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
    if (process.platform !== "win32") assert.equal(call.fileMode, 0o600);
    assert.equal(path.basename(call.args[5]), "comment.json");
    assert.ok(path.basename(path.dirname(call.args[5])).startsWith("zusage-community-"), "临时目录前缀");
    assert.equal(path.dirname(path.dirname(call.args[5])), testBase, "临时目录建在注入基址下");
    assert.deepEqual(result, { ok: true, id: 987654321, number: 42, html_url: URL_PREFIX + "42#issuecomment-987654321", body: "正文内容X" });
    assert.deepEqual(lines, ["community-write ok number=42"], "日志只有码与编号");
    assert.equal(writer.status().inFlightType, null, "成功后在途解除");
    assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "status 快照形状（T052 卫生后含 inFlightType，两测试文件同步）");
  } finally {
    fs.rmSync(testBase, { recursive: true, force: true });
  }

  const edgeFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 1 }) }));
  const edge = makeWriter(edgeFake);
  assert.equal((await edge.createComment({ issue: 2147483647, body: "顶格", confirmed: true })).number, 2147483647, "issue 上界放行");
  assert.equal((await edge.createComment({ issue: 1, body: "下界", confirmed: true })).number, 1, "issue 下界放行");
  assert.equal(edgeFake.calls[0].args[1], ISSUES_ARG + "/2147483647/comments");
  assert.equal(edgeFake.calls[1].args[1], ISSUES_ARG + "/1/comments");
});

test("⑥ 正文不进命令行：任何参数都不含原始或去空白后的正文子串；issue 号只出现在路径段", async () => {
  const body = "机密正文Beta九九零";
  const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 7 }) }));
  const writer = makeWriter(fake);
  await writer.createComment({ issue: 7, body: "  " + body + "  ", confirmed: true });
  assert.equal(fake.calls.length, 1);
  const joined = fake.calls[0].args.join("\u0000");
  assert.ok(!joined.includes(body), "正文不得出现在命令行参数");
  assert.ok(!joined.includes(body.trim()), "去空白后的正文不得出现在命令行参数");
  assert.ok(joined.includes("/7/comments"), "目标帖号只出现在路径段");
});

test("⑦ 临时目录清理：成功、确定性失败、unknown_outcome 三种结局后临时文件与目录都已整删；失败草稿原样（不 trim）带回", async () => {
  const outcomes = [
    ["成功", () => makeFakeGh(() => ({ stdout: JSON.stringify({ id: 8 }) }))],
    ["失败", () => makeFakeGh(() => ({ error: spawnError(1), stderr: "totally unexpected failure" }))],
    ["unknown", () => makeFakeGh(() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }))],
  ];
  for (const [kind, make] of outcomes) {
    const fake = make();
    const writer = makeWriter(fake);
    const result = await writer.createComment({ issue: 9, body: "  草稿正文  ", confirmed: true });
    const inputPath = fake.calls[0].args[5];
    assert.equal(fs.existsSync(inputPath), false, `${kind}后临时文件已删除`);
    assert.equal(fs.existsSync(path.dirname(inputPath)), false, `${kind}后临时目录已整删`);
    assert.equal(writer.status().inFlightType, null, `${kind}后在途已清`);
    if (kind === "失败") {
      assert.deepEqual(result, { ok: false, error: "write_failed", draft: { issue: 9, body: "  草稿正文  " } }, "失败草稿原样带回（不 trim）");
    }
  }
});

test("⑧ 锁帖：stderr 含 Issue is locked／Locked／HTTP 423 → locked；「blocked」不误判成锁帖；stderr 原文与用户内容不泄漏", async () => {
  const cases = [
    ["gh: Unable to create comment because issue is locked. (HTTP 423)", "locked"],
    ["gh: Locked (HTTP 423)", "locked"],
    ["gh: HTTP 423 ", "locked"],
    ["you have been blocked from interacting with this repository", "write_failed"],
    ["some other server error text", "write_failed"],
  ];
  for (const [stderr, expected] of cases) {
    const lines = [];
    const fake = makeFakeGh(() => ({ error: spawnError(1), stderr }));
    const result = await makeWriter(fake, { log: (l) => lines.push(l) }).createComment({ issue: 12, body: "锁帖正文甲", confirmed: true });
    assert.deepEqual(result, { ok: false, error: expected, draft: { issue: 12, body: "锁帖正文甲" } }, `stderr=${stderr}`);
    const all = JSON.stringify(result) + "\n" + lines.join("\n");
    assert.ok(!all.includes(stderr), "不得透出 stderr 原文");
    assert.ok(!all.includes("(HTTP 423)"), "不得透出 stderr 原文片段");
    assert.ok(!lines.join("\n").includes("锁帖正文甲"), "用户内容不进日志");
    assert.deepEqual(lines, [`community-write ${expected}`], "日志只有错误码");
  }
});

test("⑨ 其余映射：断网／no such host／未登录／限流／其它 stderr → network／not_logged_in／rate_limited／write_failed；ENOENT → gh_not_installed", async () => {
  const cases = [
    ["dial tcp 140.82.121.3:443: connect: connection refused", "network"],
    ["post https://api.github.com: no such host", "network"],
    ["gh: Requires authentication (HTTP 401)", "not_logged_in"],
    ["API rate limit exceeded for 1.2.3.4", "rate_limited"],
    ["some other server error text", "write_failed"],
  ];
  for (const [stderr, expected] of cases) {
    const fake = makeFakeGh(() => ({ error: spawnError(1), stderr }));
    const result = await makeWriter(fake).createComment({ issue: 13, body: "正文乙", confirmed: true });
    assert.deepEqual(result, { ok: false, error: expected, draft: { issue: 13, body: "正文乙" } }, `stderr=${stderr}`);
    assert.ok(!JSON.stringify(result).includes(stderr), "不得透出 stderr 原文");
  }
  const enoent = makeFakeGh(() => ({ error: spawnError("ENOENT") }));
  assert.deepEqual(
    await makeWriter(enoent).createComment({ issue: 13, body: "正文乙", confirmed: true }),
    { ok: false, error: "gh_not_installed", draft: { issue: 13, body: "正文乙" } },
  );
});

test("⑩ 超时：execFile 到点 kill（killed=true）→ unknown_outcome＋draft{issue,body} 带回；注入 timeoutMs 原样传入 opts.timeout", async () => {
  const fake = makeFakeGh(() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }));
  const writer = makeWriter(fake, { timeoutMs: 4321 });
  const result = await writer.createComment({ issue: 21, body: "超时正文", confirmed: true });
  assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { issue: 21, body: "超时正文" } });
  assert.equal(fake.calls[0].opts.timeout, 4321, "超时参数已传入（execFile 负责到点杀子进程）");
  assert.equal(writer.status().inFlightType, null);
});

test("⑪ unknown_outcome 收严：maxBuffer（原 output_too_large）与退出 0 的坏回执一律 unknown_outcome（写入可能已发生，先查再重试），且不得回退成 output_too_large", async () => {
  const maxbufCases = [
    () => ({ error: spawnError("ERR_CHILD_PROCESS_STDIO_MAXBUFFER") }),
    () => ({ error: spawnError(null, { message: "stdout maxBuffer length exceeded" }) }),
  ];
  for (const make of maxbufCases) {
    const lines = [];
    const fake = makeFakeGh(make);
    const result = await makeWriter(fake, { log: (l) => lines.push(l) }).createComment({ issue: 31, body: "超限正文", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { issue: 31, body: "超限正文" } }, "maxBuffer 必须归 unknown_outcome");
    assert.deepEqual(lines, ["community-write unknown_outcome"], "评论链不得回退成 output_too_large");
  }
  const receipts = ["not json", "42", "[]", "null", JSON.stringify({ html_url: URL_PREFIX + "3#issuecomment-1" }), JSON.stringify({ id: 0 }), JSON.stringify({ id: "9" }), JSON.stringify({ id: 1.5 }), JSON.stringify({ number: 3 })];
  for (const stdout of receipts) {
    const fake = makeFakeGh(() => ({ stdout }));
    const result = await makeWriter(fake).createComment({ issue: 3, body: "正文", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { issue: 3, body: "正文" } }, `stdout=${stdout}`);
    assert.equal(fs.existsSync(path.dirname(fake.calls[0].args[5])), false, "unknown_outcome 同样清临时目录");
  }
});

test("⑫ html_url 前缀白名单（R2-A 响应变名核对收紧）：存在但未锚定本次目标帖（其它帖锚点／他仓／新名回执／仿冒主机／http）→ 待确认 unknown_outcome（草稿带回）；缺失置 null", async () => {
  const okCases = [
    [URL_PREFIX + "12#issuecomment-77", URL_PREFIX + "12#issuecomment-77"],
    [undefined, null],
  ];
  for (const [url, expected] of okCases) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 77, html_url: url }) }));
    const result = await makeWriter(fake).createComment({ issue: 12, body: "正文", confirmed: true });
    assert.deepEqual(result, { ok: true, id: 77, number: 12, html_url: expected, body: "正文" }, `html_url=${String(url)}`);
  }
  /* R2-A：html_url 存在但前缀不符（他帖锚点＝锚定失败、他仓、改名后的新名回执、仿冒主机、http）
   * ——回执与期望端点不一致，一律「待确认」（unknown_outcome），草稿原样带回，绝不按成功放行。 */
  for (const url of [
    "https://github.com/" + REPO + "/issues/11#issuecomment-77",
    "https://github.com/other/repo/issues/12#issuecomment-77",
    "https://github.com/ByteRax/RaxBox/issues/12#issuecomment-77",
    "https://evil.example/" + REPO + "/issues/12#issuecomment-77",
    "http://github.com/" + REPO + "/issues/12#issuecomment-77",
  ]) {
    const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 77, html_url: url }) }));
    const result = await makeWriter(fake).createComment({ issue: 12, body: "正文", confirmed: true });
    assert.deepEqual(result, { ok: false, error: "unknown_outcome", draft: { issue: 12, body: "正文" } }, `html_url=${String(url)}`);
  }
});

test("⑬ 双击不重复写＋共用闸：评论在途时第二笔评论与创建话题都 busy（零新调用）；话题在途时评论 busy；成功/失败都清闸", async () => {
  const fake = makeGatedFake();
  const writer = makeWriter(fake);
  const first = writer.createComment({ issue: 5, body: "第一笔", confirmed: true });
  assert.equal(fake.calls.length, 1, "首笔同步发起");
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "comment" });
  assert.equal(writer.status().inFlightType, "comment", "在途类型为 comment");

  const second = await writer.createComment({ issue: 6, body: "第二笔", confirmed: true });
  assert.deepEqual(second, { ok: false, error: "busy", draft: { issue: 6, body: "第二笔" } }, "双击被闸拦下");
  const topicWhileComment = await writer.createTopic({ title: "跨类型", body: "正文", confirmed: true });
  assert.deepEqual(topicWhileComment, { ok: false, error: "busy", draft: { title: "跨类型", body: "正文" } }, "评论在途时创建话题同样 busy");
  assert.equal(fake.calls.length, 1, "在途期间不得发新请求");

  fake.pending[0].release({ stdout: JSON.stringify({ id: 55, html_url: URL_PREFIX + "5#issuecomment-55" }) });
  assert.deepEqual(await first, { ok: true, id: 55, number: 5, html_url: URL_PREFIX + "5#issuecomment-55", body: "第一笔" });
  assert.equal(writer.status().inFlightType, null, "成功后清闸");

  const topic = writer.createTopic({ title: "话题", confirmed: true });
  assert.equal(fake.calls.length, 2, "清闸后话题可发起");
  assert.equal(writer.status().inFlightType, "topic", "在途类型为 topic");
  const commentWhileTopic = await writer.createComment({ issue: 6, body: "再试", confirmed: true });
  assert.equal(commentWhileTopic.error, "busy", "话题在途时评论同样 busy");
  assert.equal(fake.calls.length, 2);
  fake.pending[1].release({ error: spawnError(1), stderr: "Requires authentication (HTTP 401)" });
  assert.equal((await topic).error, "not_logged_in", "失败同样清闸");
  assert.equal(writer.status().inFlightType, null);
});

test("⑭ verify 只读形态：GET 参数逐字（api＋since/per_page 查询串，无写入方法、无临时文件）、since 规格化为 UTC、窗口边界双向、非法入参零调用", async () => {
  const fake = makeFakeGh(() => ({ stdout: "[]" }));
  const writer = makeWriter(fake, { now: () => NOW_MS });
  const result = await writer.verifyCommentPosted({ issue: 42, body: "正文", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.equal(call.cmd, "gh");
  assert.deepEqual(call.args, ["api", ISSUES_ARG + "/42/comments?since=" + new Date(NOW_MS - HOUR).toISOString() + "&per_page=100"]);
  assert.equal(call.bodyJson, undefined, "只读 GET 无请求体临时文件");
  assert.ok(!("shell" in call.opts));
  assert.equal(call.opts.windowsHide, true);
  assert.deepEqual(result, { ok: true, posted: false, scanned: 0 });

  // 非整点时区串规格化为 UTC ISO 后拼进查询串
  const fake2 = makeFakeGh(() => ({ stdout: "[]" }));
  await makeWriter(fake2, { now: () => NOW_MS }).verifyCommentPosted({ issue: 42, body: "正文", since: "2026-12-27T20:00:00+08:00" });
  assert.equal(fake2.calls[0].args[1], ISSUES_ARG + "/42/comments?since=2026-12-27T12:00:00.000Z&per_page=100", "since 统一规格化");

  // 窗口边界：since=now 与 since=now-24h 放行
  const boundFake = makeFakeGh(() => ({ stdout: "[]" }));
  const bound = makeWriter(boundFake, { now: () => NOW_MS });
  assert.equal((await bound.verifyCommentPosted({ issue: 42, body: "正文", since: new Date(NOW_MS).toISOString() })).ok, true, "since=now 放行");
  assert.equal((await bound.verifyCommentPosted({ issue: 42, body: "正文", since: new Date(NOW_MS - DAY).toISOString() })).ok, true, "since=now-24h 放行");
  assert.equal(boundFake.calls.length, 2);

  // 非法 since（缺省/非字符串/不可解析/未来/超 24h）与非法 issue/body → invalid_input 零调用
  const badFake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const bad = makeWriter(badFake, { now: () => NOW_MS });
  for (const since of [undefined, null, 42, "not-a-date", new Date(NOW_MS + 1).toISOString(), new Date(NOW_MS - DAY - 1).toISOString()]) {
    assert.equal((await bad.verifyCommentPosted({ issue: 42, body: "正文", since })).error, "invalid_input", `since=${String(since)}`);
  }
  assert.equal((await bad.verifyCommentPosted({ issue: "42", body: "正文", since: new Date(NOW_MS).toISOString() })).error, "invalid_input", "issue 非法");
  assert.equal((await bad.verifyCommentPosted({ issue: 42, body: "   ", since: new Date(NOW_MS).toISOString() })).error, "invalid_input", "body 纯空白");
  assert.equal((await bad.verifyCommentPosted({ issue: 42, body: "z".repeat(8001), since: new Date(NOW_MS).toISOString() })).error, "invalid_input", "body 超 8000");
  assert.equal(badFake.calls.length, 0);
});

test("⑮ verify 语义：命中当前身份且正文相等 → posted:true；同正文不同作者／已删除作者 → posted:false＋scanned；命中但回执链接指向他帖 → 置 null；读取失败 → 结构化错误；未连接 → not_connected 零调用", async () => {
  const T = new Date(NOW_MS - HOUR).toISOString();
  const commentOf = (login, body, extra) => Object.assign({ id: 1, user: login === null ? null : { login }, body, created_at: T, html_url: URL_PREFIX + "42#issuecomment-1" }, extra || {});
  const call = (fake) => makeWriter(fake, { now: () => NOW_MS }).verifyCommentPosted({ issue: 42, body: "草稿正文", since: new Date(NOW_MS - HOUR).toISOString() });

  // 命中：作者=当前 login、正文去空白相等（列表里带前后空白也命中）
  const hitFake = makeFakeGh(() => ({ stdout: JSON.stringify([commentOf("someone", "别的评论"), commentOf("octocat", "  草稿正文  ")]) }));
  assert.deepEqual(await call(hitFake), { ok: true, posted: true, comment: { id: 1, html_url: URL_PREFIX + "42#issuecomment-1", created_at: T } });

  // 未命中矩阵
  const missCases = [
    [commentOf("robot", "草稿正文"), "同正文但作者不同"],
    [commentOf(null, "草稿正文"), "作者为 null（已删除）"],
    [{ id: 2, body: "草稿正文", created_at: T }, "user 缺失"],
    [commentOf("octocat", "别的正文"), "正文不同"],
  ];
  for (const [only, label] of missCases) {
    const missFake = makeFakeGh(() => ({ stdout: JSON.stringify([only]) }));
    assert.deepEqual(await call(missFake), { ok: true, posted: false, scanned: 1 }, label);
  }

  // 命中但 html_url 指向他帖锚点 → 置 null（不可信回执不定跳转）
  const badUrlFake = makeFakeGh(() => ({ stdout: JSON.stringify([commentOf("octocat", "草稿正文", { html_url: URL_PREFIX + "41#issuecomment-1" })]) }));
  assert.deepEqual(
    await call(badUrlFake),
    { ok: true, posted: true, comment: { id: 1, html_url: null, created_at: T } },
  );

  // 读取失败 → 结构化错误（页面据此只允许「稍后再查」）
  const readCases = [
    [() => ({ error: spawnError("ENOENT") }), "gh_not_installed"],
    [() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }), "timeout"],
    [() => ({ error: spawnError(1), stderr: "dial tcp 1.2.3.4:443: connection refused" }), "network"],
    [() => ({ error: spawnError(1), stderr: "API rate limit exceeded" }), "rate_limited"],
    [() => ({ stdout: "not json" }), "bad_json"],
    [() => ({ stdout: JSON.stringify({ message: "Not Found" }) }), "bad_json"],
  ];
  for (const [make, expected] of readCases) {
    const f = makeFakeGh(make);
    assert.deepEqual(await call(f), { ok: false, error: expected }, expected);
  }

  // 未连接 → not_connected 零调用（且先于入参校验）
  const connFake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const guest = makeWriter(connFake, { auth: authStub("guest"), now: () => NOW_MS });
  assert.equal((await guest.verifyCommentPosted({ issue: 0, body: "", since: "bad" })).error, "not_connected", "连接态先于入参校验");
  assert.equal(connFake.calls.length, 0);
});

test("⑯ matchPostedComment 纯函数矩阵：去空白匹配、已删除作者跳过、多篇同正文取最新（created_at 平手取大 id）、缺时间按最早、异常形状安全", () => {
  const c = (id, login, body, createdAt, htmlUrl) => ({
    id,
    user: login === null ? null : { login },
    body,
    created_at: createdAt === undefined ? null : createdAt,
    html_url: htmlUrl === undefined ? URL_PREFIX + "9#issuecomment-" + id : htmlUrl,
  });
  const T1 = "2026-12-27T10:00:00.000Z";
  const T2 = "2026-12-27T11:00:00.000Z";

  // 非数组与空目标
  assert.equal(matchPostedComment(null, { login: "octocat", body: "hi" }), null);
  assert.equal(matchPostedComment(undefined, { login: "octocat", body: "hi" }), null);
  assert.equal(matchPostedComment([], null), null);
  assert.equal(matchPostedComment([], {}), null);
  assert.equal(matchPostedComment([], { login: "", body: "hi" }), null);
  assert.equal(matchPostedComment([], { login: "octocat", body: "  " }), null);

  // 去空白匹配
  assert.deepEqual(
    matchPostedComment([c(1, "octocat", "  hi \n", T1)], { login: "octocat", body: "hi" }),
    { id: 1, html_url: URL_PREFIX + "9#issuecomment-1", created_at: T1 },
  );

  // 作者侧安全跳过：user 为 null／user.login 非字符串／作者不同／user 缺失
  assert.equal(matchPostedComment([c(1, null, "hi", T1)], { login: "octocat", body: "hi" }), null);
  assert.equal(matchPostedComment([{ id: 1, user: { login: 42 }, body: "hi", created_at: T1 }], { login: "octocat", body: "hi" }), null);
  assert.equal(matchPostedComment([c(1, "robot", "hi", T1)], { login: "octocat", body: "hi" }), null);
  assert.equal(matchPostedComment([{ id: 1, body: "hi", created_at: T1 }], { login: "octocat", body: "hi" }), null);

  // 多篇同正文取最新：created_at 最大者胜；平手取大 id；非同正文者不干扰
  const multi = [c(1, "octocat", "hi", T1), c(2, "robot", "hi", T2), c(3, "octocat", "hi", T2), c(4, "octocat", "other", T2)];
  assert.deepEqual(
    matchPostedComment(multi, { login: "octocat", body: "hi" }),
    { id: 3, html_url: URL_PREFIX + "9#issuecomment-3", created_at: T2 },
  );
  assert.deepEqual(
    matchPostedComment([c(5, "octocat", "hi", T1), c(9, "octocat", "hi", T1)], { login: "octocat", body: "hi" }).id,
    9,
    "created_at 平手取大 id",
  );
  assert.deepEqual(
    matchPostedComment([c(9, "octocat", "hi", T1), c(5, "octocat", "hi", T1)], { login: "octocat", body: "hi" }).id,
    9,
    "平手取大 id 与列表顺序无关",
  );
  assert.deepEqual(
    matchPostedComment([c(1, "octocat", "hi", null), c(2, "octocat", "hi", T1)], { login: "octocat", body: "hi" }).id,
    2,
    "缺/坏 created_at 按最早（0）参与比较",
  );

  // 异常形状安全：body 非字符串、id/html_url 非字符串或非整数 → 字段置 null；非对象元素跳过
  assert.deepEqual(
    matchPostedComment(["x", 42, null, { id: "9", user: { login: "octocat" }, body: 42, created_at: T1 }, { id: "8", user: { login: "octocat" }, body: "hi", created_at: T1, html_url: 42 }], { login: "octocat", body: "hi" }),
    { id: null, html_url: null, created_at: T1 },
  );
});

test("⑰ 用户内容不进日志：注入 log 与 console 全通道拦截，写入成功/失败与 verify 三路均无正文子串、无 stderr 原文", async () => {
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
  let verifyResult;
  try {
    const fake = makeFakeGh((n) => (n === 1
      ? { stdout: JSON.stringify({ id: 21, html_url: URL_PREFIX + "21#issuecomment-21" }) }
      : n === 2
        ? { error: spawnError(1), stderr: "gh: Locked (HTTP 423)" }
        : { stdout: "[]" }));
    const writer = makeWriter(fake, { log: (l) => lines.push(l), now: () => NOW_MS });
    okResult = await writer.createComment({ issue: 21, body, confirmed: true });
    failResult = await writer.createComment({ issue: 21, body, confirmed: true });
    verifyResult = await writer.verifyCommentPosted({ issue: 21, body, since: new Date(NOW_MS - HOUR).toISOString() });
  } finally {
    for (const key of ["log", "warn", "error", "info"]) console[key] = originals[key];
  }
  assert.equal(okResult.ok, true);
  assert.equal(failResult.error, "locked");
  assert.deepEqual(verifyResult, { ok: true, posted: false, scanned: 0 });
  const logged = JSON.stringify({ lines, captured });
  assert.ok(!logged.includes(body), "正文不进任何日志通道");
  assert.ok(!logged.includes("(HTTP 423)"), "stderr 原文不进任何日志通道");
  assert.deepEqual(lines, [
    "community-write ok number=21",
    "community-write locked",
    "community-write verify_ok issue=21 posted=false",
  ], "日志只有码与编号");
});

test("⑱ 静态守卫与冻结面：无 shell／动态执行／env／定时器／凭证与参考仓字样；gh 调用点唯一只指本仓库；T047 冻结的可枚举面原样；工厂契约不变；createTopic 行为抽检不变", async () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  const banned = [
    "shell: true", "shell:true", "eval(", "new Function(", "process.env",
    "auth token", "--show-token", "setInterval(", "setTimeout(",
    "elvisc06/antigravity-context-viewer", "#161",
  ];
  for (const item of banned) {
    assert.ok(!source.includes(item), `源码不得出现 ${item}`);
  }
  // 唯一子进程调用点（写入 POST 与只读 GET 共用），首参为解析出的 gh 路径（ghBin()：auth 带
  // 解析器时用解析结果，缺席回字面量 gh）；仓库端点常量只出现一处。
  const callSites = source.match(/execFile\s*\(/g) || [];
  assert.equal(callSites.length, 1, "execFile 调用点必须唯一（T047 ⑰ 冻结）");
  assert.match(source, /execFile\s*\(\s*ghBin\(\)/);
  assert.equal(source.indexOf("repos/"), source.lastIndexOf("repos/"), "仓库端点常量只出现一处");
  assert.ok(source.includes(JSON.stringify(ISSUES_ARG).slice(1, -1)), "端点为本仓库 issues 路径");
  assert.ok(source.includes('"' + URL_PREFIX + '"'), "html_url 前缀常量为本仓库");
  assert.ok(!source.includes("ByteRax/") || source.includes('"' + ISSUES_ARG + '"'), "仓库引用只经常量");

  // T052 卫生：module 可枚举键恰为十一件（T047 三键＋T070/A3 的 CONSTANTS／formatIssueTitle／hasSensitiveLeakText
  // ＋B-A 2026-12-29 的 PR 校验纯函数四件＋R2-A 2027-01-01 的话题链读回匹配 matchPostedTopic）。
  assert.deepEqual(Object.keys(mod).sort(),
    ["CONSTANTS", "createCommunityWriter", "createDraftStore", "ensurePrChecklistInBody", "formatIssueTitle", "formatPrTitle", "hasSensitiveLeakText", "matchPostedComment", "matchPostedTopic", "validatePrBaseSpec", "validatePrHeadSpec"]);
  assert.equal(typeof matchPostedComment, "function");
  assert.equal(typeof mod.createDraftStore, "function");

  // 工厂契约（T047 ⑰）：auth／注入项形状不对抛 TypeError，不静默带病运行。
  for (const bad of [undefined, null, {}, { status: 42 }]) {
    assert.throws(() => createCommunityWriter({ auth: bad }), TypeError);
  }
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), execFile: "x" }), TypeError);
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), timeoutMs: -1 }), TypeError);
  assert.throws(() => createCommunityWriter({ auth: authStub("connected"), tmpDir: "" }), TypeError);

  // T052 卫生：status() 返回 {inFlight, inFlightType} 普通可枚举对象；创建实例零 gh 调用。
  const fake = makeFakeGh(() => ({ stdout: JSON.stringify({ number: 1, html_url: URL_PREFIX + "1" }) }));
  const writer = makeWriter(fake);
  assert.deepEqual(Object.keys(writer.status()), ["inFlight", "inFlightType"], "status 两键均可枚举（T052）");
  assert.equal(writer.status().inFlightType, null, "空闲时 inFlightType=null");
  assert.equal(fake.calls.length, 0, "创建实例零 gh 调用");

  // createTopic 行为抽检（T047 回归的补充保险；完整回归在 tests/community-write.test.cjs）。
  // T070：成功回执 title 为「分类前缀＋trim 后标题」（缺省 feedback）、另带 category。
  const topicResult = await writer.createTopic({ title: "  标题甲  ", body: "正文乙", confirmed: true });
  assert.deepEqual(topicResult, { ok: true, number: 1, html_url: URL_PREFIX + "1", title: "[Feedback] 标题甲", category: "feedback" });
  assert.equal(fake.calls[0].cmd, "gh");
  assert.deepEqual(fake.calls[0].args.slice(0, 5), ["api", ISSUES_ARG, "-X", "POST", "--input"]);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});
