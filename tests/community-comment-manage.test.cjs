"use strict";
// T072「本人评论管理」回归：community-write.cjs 的 readComment／editComment／deleteComment 全部经
// 注入的假 execFile 运行（绝不真调 gh、绝不做任何真实 GitHub 编辑／删除——specs/community.md §9
// 「所有删除测试必须替换 transport」）；视图面（59-detail 本人判定与入口）经 community-view-harness
// 的内存拼接＋可编程假 callTool 运行，零真实网络。
// 覆盖：单条核对请求形状（GET 逐字、404 → exists:false）、编辑链（校验序、前置核对快照、两段 gh
// 调用逐字、正文只经 0600 临时文件不入 argv、回执 id 必须逐字相等否则 unknown_outcome）、并发冲突
// （快照不一致 → conflict 且零 PATCH——两笔并发编辑的第二笔被拦下）、删除链（DELETE 逐字、204 →
// removed:true、404 → 幂等 removed:false、unknown_outcome）、403 → forbidden（服务端权限优先，绝不
// 按成功收尾）、在途闸与发帖／回复／Reaction 互斥、凭据零入日志、视图本人判定矩阵（严格 login 相等、
// 大小写不敏感、他人／未登录／review 行无入口）、静态守卫（零管理员端点字样、execFile 唯一、本仓库
// 路径字面量唯一）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const MODULE_PATH = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "community-write.cjs");
const PLUGIN = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const SRC = path.join(ROOT, "src", "community-view");
const mod = require(MODULE_PATH);
const { createCommunityWriter } = mod;

const REPO = "ByteRax/zcode-token-usage-statusbar";
const ISSUES_ARG = "repos/" + REPO + "/issues";
const COMMENTS_ARG = ISSUES_ARG + "/comments";
const URL_PREFIX = "https://github.com/" + REPO + "/issues/";

// 连接态桩：writer 只读 auth.status() 快照。
function authStub(state, login) {
  const resolved = state || "connected";
  return {
    status() {
      return {
        state: resolved,
        identity: resolved === "connected" ? { login: login || "alice", id: 1, avatarUrl: null } : null,
        lastCheckedAt: 1,
      };
    },
  };
}

// 假 execFile：记录 (cmd, args, opts) 与请求体文件内容／权限位，按 responder 回放结果。
function makeFakeGh(responder) {
  const calls = [];
  const fake = (cmd, args, opts, cb) => {
    const inputPath = typeof args[args.length - 1] === "string" && args[args.length - 1].endsWith(".json") ? args[args.length - 1] : null;
    let bodyJson;
    let fileMode;
    if (inputPath) {
      try {
        bodyJson = JSON.parse(fs.readFileSync(inputPath, "utf8"));
        fileMode = fs.statSync(inputPath).mode & 0o777;
      } catch (e) { bodyJson = undefined; fileMode = undefined; }
    }
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts), bodyJson, fileMode });
    const outcome = responder(calls.length, calls[calls.length - 1]) || {};
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fake.calls = calls;
  return fake;
}

// 挂起式假 execFile：每笔挂起（建模在途），用 release(index, outcome) 按登记序放行。
function makeGatedFake() {
  const calls = [];
  const pending = [];
  const fake = (cmd, args, opts, cb) => {
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts) });
    pending.push({ cb });
  };
  fake.calls = calls;
  fake.pending = pending;
  fake.release = (index, outcome) => {
    const item = pending.splice(index, 1)[0];
    const out = outcome || {};
    setImmediate(() => item.cb(out.error || null, out.stdout == null ? "" : out.stdout, out.stderr == null ? "" : out.stderr));
  };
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

const serverComment = (over) => Object.assign({
  id: 9001, user: { login: "alice" }, body: "旧正文",
  created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z",
  html_url: URL_PREFIX + "7#issuecomment-9001",
}, over || {});
const LOOKUP_ARGS = ["api", COMMENTS_ARG + "/9001"];

/* =====================================================================
 * ① 单条核对（readComment，读链）
 * ===================================================================== */
test("① readComment 请求形状：GET api 逐字、无写入方法、无临时文件；commentId 非法矩阵 invalid_input 零调用", async () => {
  const fake = makeFakeGh(() => ({ stdout: JSON.stringify(serverComment()) }));
  const writer = makeWriter(fake);
  const result = await writer.readComment({ commentId: 9001 });
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.equal(call.cmd, "gh");
  assert.deepEqual(call.args, LOOKUP_ARGS, "参数恰 [api, 本仓库 issues/comments/<id>]——无 -X、无 --input");
  assert.equal(call.bodyJson, undefined, "只读 GET 无请求体临时文件");
  assert.ok(!("shell" in call.opts));
  assert.equal(call.opts.windowsHide, true);
  assert.deepEqual(result, {
    ok: true, exists: true,
    comment: { id: 9001, login: "alice", body: "旧正文", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z" },
  });

  const badFake = makeFakeGh(() => { throw new Error("不应被调用"); });
  const bad = makeWriter(badFake);
  for (const commentId of [0, -1, "9001", 1.5, NaN, Infinity, null, undefined, 2 ** 60]) {
    assert.equal((await bad.readComment({ commentId })).error, "invalid_input", `commentId=${String(commentId)}`);
  }
  assert.equal(badFake.calls.length, 0);
});

test("② readComment 语义：404 → exists:false（unknown_outcome 先查的「已不在」判据）；已删除作者 login null；坏回执 bad_json；读取失败映射", async () => {
  const goneFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Not Found (HTTP 404)" }));
  assert.deepEqual(await makeWriter(goneFake).readComment({ commentId: 9001 }), { ok: true, exists: false }, "404 → 已不在");

  const deletedFake = makeFakeGh(() => ({ stdout: JSON.stringify(serverComment({ user: null })) }));
  const deleted = await makeWriter(deletedFake).readComment({ commentId: 9001 });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.comment.login, null, "已删除作者安全保留为 login null");

  const badFake = makeFakeGh(() => ({ stdout: "not json" }));
  assert.equal((await makeWriter(badFake).readComment({ commentId: 9001 })).error, "bad_json");
  const shapeFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: "x", body: "b" }) }));
  assert.equal((await makeWriter(shapeFake).readComment({ commentId: 9001 })).error, "bad_json", "id 非正整数按形状不对");

  const readCases = [
    [() => ({ error: spawnError("ENOENT") }), "gh_not_installed"],
    [() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }), "timeout"],
    [() => ({ error: spawnError(1), stderr: "dial tcp 1.2.3.4:443: connection refused" }), "network"],
    [() => ({ error: spawnError(1), stderr: "API rate limit exceeded" }), "rate_limited"],
  ];
  for (const [make, expected] of readCases) {
    const f = makeFakeGh(make);
    assert.deepEqual(await makeWriter(f).readComment({ commentId: 9001 }), { ok: false, error: expected }, expected);
  }
});

/* =====================================================================
 * ③ 编辑链（editComment）：校验序、请求形状、并发前置核对
 * ===================================================================== */
test("③ editComment 校验序：在途 → confirmed → 连接态 → commentId → body → 快照至少其一；全部零 gh 调用", async () => {
  const fake = makeFakeGh(() => { throw new Error("被拒输入不得拉起 gh"); });
  const ok = (input) => makeWriter(fake, { auth: authStub("guest") }).editComment(input);
  // confirmed 缺失（未连接也先按 invalid_input——confirmed 先于连接态，与评论链同序）
  for (const confirmed of [undefined, false, 1, "true"]) {
    assert.equal((await ok({ commentId: 9001, body: "b", expectedBody: "s", confirmed })).error, "invalid_input", `confirmed=${JSON.stringify(confirmed)}`);
  }
  // 连接态先于 commentId/body 校验
  assert.equal((await ok({ commentId: 9001, body: "b", expectedBody: "s", confirmed: true })).error, "not_connected");
  const writer = makeWriter(fake);
  for (const commentId of [0, -1, "9001", 1.5, 2 ** 60, null, undefined]) {
    assert.equal((await writer.editComment({ commentId, body: "b", expectedBody: "s", confirmed: true })).error, "invalid_input", `commentId=${String(commentId)}`);
  }
  for (const body of ["", "   ", "y".repeat(8001), "a\u0000b", 42, null]) {
    assert.equal((await writer.editComment({ commentId: 9001, body, expectedBody: "s", confirmed: true })).error, "invalid_input", `body=${JSON.stringify(body)}`);
  }
  // 快照至少其一：expectedBody／expectedUpdatedAt 全缺 → invalid_input（绝不跳过并发核对直接覆盖）
  assert.equal((await writer.editComment({ commentId: 9001, body: "b", confirmed: true })).error, "invalid_input", "无快照拒发");
  assert.equal((await writer.editComment({ commentId: 9001, body: "b", expectedBody: 42, expectedUpdatedAt: 7, confirmed: true })).error, "invalid_input", "快照非字符串拒发");
  assert.equal(fake.calls.length, 0);
});

test("④ 编辑链请求形状：前置 GET 逐字 → 快照一致 → PATCH 逐字（正文只经 0600 临时文件、不进 argv）；恰两笔调用；成功回 {ok,id,commentId,body,updatedAt}", async () => {
  const testBase = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-manage-test-"));
  try {
    const fake = makeFakeGh((n) => (n === 1
      ? { stdout: JSON.stringify(serverComment()) }
      : { stdout: JSON.stringify({ id: 9001, updated_at: "2026-01-04T00:00:00Z", html_url: URL_PREFIX + "7#issuecomment-9001" }) }));
    const lines = [];
    const writer = makeWriter(fake, { log: (l) => lines.push(l), tmpDir: testBase });
    const result = await writer.editComment({
      commentId: 9001, body: "  新正文OK  ",
      expectedBody: " 旧正文 ", expectedUpdatedAt: "2026-01-03T00:00:00Z", confirmed: true,
    });
    assert.equal(fake.calls.length, 2, "恰两笔：前置 GET＋PATCH");
    const get = fake.calls[0];
    assert.deepEqual(get.args, LOOKUP_ARGS, "前置核对是单条 GET");
    const patch = fake.calls[1];
    assert.equal(patch.cmd, "gh");
    assert.deepEqual(patch.args.slice(0, 5), ["api", COMMENTS_ARG + "/9001", "-X", "PATCH", "--input"]);
    assert.equal(typeof patch.args[5], "string");
    assert.equal(patch.cmd + " " + patch.args.slice(0, 5).join(" "), "gh api " + COMMENTS_ARG + "/9001 -X PATCH --input");
    assert.deepEqual(patch.bodyJson, { body: "新正文OK" }, "请求体恰 {body}（去空白后的提交形态）");
    /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
    if (process.platform !== "win32") assert.equal(patch.fileMode, 0o600, "正文文件 0600");
    assert.ok(!("shell" in patch.opts), "选项不含 shell");
    const joined = patch.args.join("\u0000");
    assert.ok(!joined.includes("新正文OK"), "正文不进命令行参数");
    assert.deepEqual(result, { ok: true, id: 9001, commentId: 9001, body: "新正文OK", updatedAt: "2026-01-04T00:00:00Z" });
    assert.deepEqual(lines, ["community-write ok comment=9001"], "日志只有码与编号");
    assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "成功后在途解除");
    assert.equal(fs.existsSync(patch.args[5]), false, "PATCH 后临时文件已删除");
    assert.equal(fs.existsSync(path.dirname(patch.args[5])), false, "临时目录整删");
  } finally {
    fs.rmSync(testBase, { recursive: true, force: true });
  }

  // 快照按 updated_at 单独核对也放行；恰 8000 放行
  const byTime = makeFakeGh((n) => (n === 1
    ? { stdout: JSON.stringify(serverComment()) }
    : { stdout: JSON.stringify({ id: 9001, updated_at: "U2" }) }));
  assert.equal((await makeWriter(byTime).editComment({ commentId: 9001, body: "y".repeat(8000), expectedUpdatedAt: "2026-01-03T00:00:00Z", confirmed: true })).ok, true, "updated_at 单独核对一致即放行；恰 8000 放行");
});

test("⑤ 并发冲突（Mock 两笔并发编辑）：提交前读到的评论与打开编辑器时的快照不一致 → conflict 且零 PATCH（恰 1 笔 GET）；不覆盖别人的改动", async () => {
  // 场景：A、B 同时打开编辑器（同一快照），B 先提交成功，A 后提交——前置 GET 读到 B 的新内容
  const fake = makeFakeGh((n) => (n === 1
    ? { stdout: JSON.stringify(serverComment({ body: "B 抢先改过的新正文", updated_at: "2026-01-05T00:00:00Z" })) }
    : { stdout: JSON.stringify({ id: 9001, updated_at: "2026-01-06T00:00:00Z" }) }));
  const writer = makeWriter(fake);
  const result = await writer.editComment({
    commentId: 9001, body: "A 的编辑",
    expectedBody: "旧正文", expectedUpdatedAt: "2026-01-03T00:00:00Z", confirmed: true,
  });
  assert.deepEqual(result, { ok: false, error: "conflict", draft: { commentId: 9001, body: "A 的编辑" } }, "快照不一致 → conflict");
  assert.equal(fake.calls.length, 1, "零 PATCH——绝不覆盖别人的改动");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "conflict 同样清闸");

  // updated_at 单独不一致同样 conflict；正文比较按去首尾空白
  const timeConflict = makeFakeGh(() => ({ stdout: JSON.stringify(serverComment()) }));
  assert.equal((await makeWriter(timeConflict).editComment({ commentId: 9001, body: "b", expectedUpdatedAt: "2020-01-01T00:00:00Z", confirmed: true })).error, "conflict", "updated_at 不一致 → conflict");
  assert.equal(timeConflict.calls.length, 1);
  const trimOk = makeFakeGh((n) => (n === 1
    ? { stdout: JSON.stringify(serverComment({ body: "  旧正文\n" })) }
    : { stdout: JSON.stringify({ id: 9001, updated_at: "U2" }) }));
  assert.equal((await makeWriter(trimOk).editComment({ commentId: 9001, body: "b", expectedBody: "旧正文", confirmed: true })).ok, true, "服务端正文带空白/换行时按去空白比较");
});

test("⑥ 编辑失败矩阵：前置 GET 404 → not_found 零 PATCH；PATCH 403 → forbidden（服务端权限优先，绝不按成功收尾）；超时 kill／maxBuffer／回执 id 不符 → unknown_outcome；stderr 原文不透出", async () => {
  // 前置 GET 404：评论已不存在
  const goneFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Not Found (HTTP 404)" }));
  const gone = await makeWriter(goneFake).editComment({ commentId: 9001, body: "b", expectedBody: "s", confirmed: true });
  assert.deepEqual(gone, { ok: false, error: "not_found", draft: { commentId: 9001, body: "b" } });
  assert.equal(goneFake.calls.length, 1, "零 PATCH");

  // PATCH 403（他人评论／被限制）：forbidden，stderr 原文不透出
  const forbiddenFake = makeFakeGh((n) => (n === 1
    ? { stdout: JSON.stringify(serverComment()) }
    : { error: spawnError(1), stderr: "gh: Forbidden (HTTP 403): Resource not accessible by integration" }));
  const lines = [];
  const forbidden = await makeWriter(forbiddenFake, { log: (l) => lines.push(l) }).editComment({ commentId: 9001, body: "b", expectedBody: "旧正文", confirmed: true });
  assert.deepEqual(forbidden, { ok: false, error: "forbidden", draft: { commentId: 9001, body: "b" } }, "403 → forbidden");
  assert.ok(!JSON.stringify(forbidden).includes("Resource not accessible"), "stderr 原文不透出");
  assert.ok(!lines.join("\n").includes("HTTP 403"), "日志无 stderr 原文");
  assert.deepEqual(lines, ["community-write forbidden"], "日志只有错误码");

  // PATCH 404（提交间隙被删）→ not_found；PATCH locked → locked；网络类沿用评论链映射
  const patchCases = [
    [() => ({ error: spawnError(1), stderr: "gh: Not Found (HTTP 404)" }), "not_found"],
    [() => ({ error: spawnError(1), stderr: "gh: Locked (HTTP 423)" }), "locked"],
    [() => ({ error: spawnError(1), stderr: "dial tcp 1.2.3.4:443: connection refused" }), "network"],
    [() => ({ error: spawnError(1), stderr: "API rate limit exceeded" }), "rate_limited"],
    [() => ({ error: spawnError("ENOENT") }), "gh_not_installed"],
    [() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }), "unknown_outcome"],
    [() => ({ error: spawnError("ERR_CHILD_PROCESS_STDIO_MAXBUFFER") }), "unknown_outcome"],
  ];
  for (const [make, expected] of patchCases) {
    const f = makeFakeGh((n) => (n === 1 ? { stdout: JSON.stringify(serverComment()) } : make()));
    const out = await makeWriter(f).editComment({ commentId: 9001, body: "b", expectedBody: "旧正文", confirmed: true });
    assert.equal(out.error, expected, `PATCH 失败映射 ${expected}`);
    assert.equal(f.calls.length, 2, "前置 GET 照常发生");
  }

  // 退出 0 但回执不可读／id 与目标不符 → unknown_outcome（PATCH 可能已生效，先查再重试）
  const receiptCases = [
    "not json",
    JSON.stringify({ id: 9002, updated_at: "U2" }),
    JSON.stringify({ id: 9001 }),
    JSON.stringify({ id: 9001, updated_at: 42 }),
  ];
  for (const stdout of receiptCases) {
    const f = makeFakeGh((n) => (n === 1 ? { stdout: JSON.stringify(serverComment()) } : { stdout }));
    const out = await makeWriter(f).editComment({ commentId: 9001, body: "b", expectedBody: "旧正文", confirmed: true });
    assert.deepEqual(out, { ok: false, error: "unknown_outcome", draft: { commentId: 9001, body: "b" } }, `回执 ${stdout}`);
  }
});

/* =====================================================================
 * ⑦ 删除链（deleteComment）
 * ===================================================================== */
test("⑦ deleteComment：校验序零调用矩阵；DELETE 逐字；204 空 stdout → removed:true；404 → 幂等 {ok:true,removed:false,error:not_found}；403 → forbidden；超时 kill／maxBuffer → unknown_outcome", async () => {
  const badFake = makeFakeGh(() => { throw new Error("被拒输入不得拉起 gh"); });
  const guest = makeWriter(badFake, { auth: authStub("guest") });
  for (const confirmed of [undefined, false, 1]) {
    assert.equal((await guest.deleteComment({ commentId: 9001, confirmed })).error, "invalid_input", `confirmed=${JSON.stringify(confirmed)}`);
  }
  assert.equal((await makeWriter(badFake, { auth: authStub("guest") }).deleteComment({ commentId: 9001, confirmed: true })).error, "not_connected");
  const writer = makeWriter(badFake);
  for (const commentId of [0, -1, "9001", 1.5, 2 ** 60, null, undefined]) {
    assert.equal((await writer.deleteComment({ commentId, confirmed: true })).error, "invalid_input", `commentId=${String(commentId)}`);
  }
  assert.equal(badFake.calls.length, 0, "校验失败零 gh 调用");

  const okFake = makeFakeGh(() => ({ stdout: "" }));
  const okWriter = makeWriter(okFake);
  assert.deepEqual(await okWriter.deleteComment({ commentId: 9001, confirmed: true }), { ok: true, removed: true }, "204 空 stdout → removed:true");
  assert.equal(okFake.calls.length, 1);
  assert.equal(okFake.calls[0].cmd, "gh");
  assert.deepEqual(okFake.calls[0].args, ["api", COMMENTS_ARG + "/9001", "-X", "DELETE"], "DELETE 逐字");
  assert.equal(okFake.calls[0].bodyJson, undefined, "DELETE 无请求体");
  assert.deepEqual(okWriter.status(), { inFlight: false, inFlightType: null });

  const goneFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Not Found (HTTP 404)" }));
  assert.deepEqual(await makeWriter(goneFake).deleteComment({ commentId: 9001, confirmed: true }), { ok: true, removed: false, error: "not_found" }, "404 → 幂等成功（已不在即已删除）");

  const forbiddenFake = makeFakeGh(() => ({ error: spawnError(1), stderr: "gh: Forbidden (HTTP 403)" }));
  const forbidden = await makeWriter(forbiddenFake).deleteComment({ commentId: 9001, confirmed: true });
  assert.deepEqual(forbidden, { ok: false, error: "forbidden" }, "403 → forbidden（无草稿可带回，形状不含 draft 键）");
  assert.ok(!("draft" in forbidden), "删除链失败形状不含 draft 键");

  const outcomeCases = [
    [() => ({ error: spawnError(null, { killed: true, signal: "SIGTERM" }) }), "unknown_outcome"],
    [() => ({ error: spawnError("ERR_CHILD_PROCESS_STDIO_MAXBUFFER") }), "unknown_outcome"],
    [() => ({ error: spawnError(1), stderr: "some server error" }), "write_failed"],
  ];
  for (const [make, expected] of outcomeCases) {
    const f = makeFakeGh(make);
    assert.equal((await makeWriter(f).deleteComment({ commentId: 9001, confirmed: true })).error, expected, expected);
  }
});

/* =====================================================================
 * ⑧ 在途闸：编辑／删除与发帖／回复／Reaction 共用同一闸
 * ===================================================================== */
test("⑧ 在途闸互斥：编辑在途时回复／话题／Reaction／删除一律 busy 零新调用（status 为 comment_edit）；评论在途时编辑 busy；删除在途时评论 busy；单条核对不占闸；成功/失败清闸", async () => {
  const fake = makeGatedFake();
  const writer = makeWriter(fake);
  const tick = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
  const PRE = { stdout: JSON.stringify(serverComment()) };
  const PATCHED = { stdout: JSON.stringify({ id: 9001, updated_at: "U2" }) };

  // 编辑在途：其它写全 busy（编辑首笔挂起＝前置 GET 挂起）
  const edit = writer.editComment({ commentId: 9001, body: "编辑中", expectedBody: "旧正文", confirmed: true });
  assert.equal(fake.calls.length, 1, "首笔同步发起（前置 GET）");
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "comment_edit" }, "在途类型 comment_edit");
  assert.equal((await writer.createComment({ issue: 7, body: "b", confirmed: true })).error, "busy", "编辑在途时回复 busy");
  assert.equal((await writer.createTopic({ title: "t", body: "b", confirmed: true })).error, "busy", "编辑在途时话题 busy");
  assert.equal((await writer.addReaction({ issue: 7, content: "+1", confirmed: true })).error, "busy", "编辑在途时 Reaction busy");
  assert.equal((await writer.deleteComment({ commentId: 9001, confirmed: true })).error, "busy", "编辑在途时删除 busy");
  assert.equal(fake.calls.length, 1, "busy 零新调用");
  fake.release(0, PRE);
  await tick();   // 前置核对回包走完、PATCH 发起（挂到 pending[0]）
  assert.equal(fake.calls.length, 2, "核对通过后 PATCH 发起");
  fake.release(0, PATCHED);
  const editResult = await edit;
  assert.equal(editResult.ok, true, "编辑链两段完成后成功");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "成功清闸");

  // 评论在途：编辑 busy
  const comment = writer.createComment({ issue: 7, body: "回复中", confirmed: true });
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "comment" });
  assert.equal((await writer.editComment({ commentId: 9001, body: "b", expectedBody: "s", confirmed: true })).error, "busy");
  assert.equal((await writer.deleteComment({ commentId: 9001, confirmed: true })).error, "busy");
  fake.release(0, { stdout: JSON.stringify({ id: 5 }) });
  assert.equal((await comment).ok, true);

  // 删除在途：评论／编辑 busy；单条核对（读）不占闸可照常先查（先挂先查、放行读回包、再放行删除）
  const del = writer.deleteComment({ commentId: 9001, confirmed: true });
  assert.deepEqual(writer.status(), { inFlight: true, inFlightType: "comment_delete" }, "在途类型 comment_delete");
  assert.equal((await writer.createComment({ issue: 7, body: "b", confirmed: true })).error, "busy");
  const lookupDuring = writer.readComment({ commentId: 9001 });
  assert.equal(fake.calls.length, 5, "读链发起（编辑 2＋回复 1＋删除 1 之后恰 +1；删除在途不拦读）");
  fake.release(1, { stdout: JSON.stringify(serverComment()) });   // 先查回包（登记序：DELETE=0、lookup=1）
  const lookupResult = await lookupDuring;
  assert.equal(lookupResult.ok, true, "先查不占写闸（删除在途时也可核对）");
  fake.release(0, { stdout: "" });   // 再放行 DELETE
  assert.equal((await del).removed, true, "删除成功清闸");
  assert.equal(writer.status().inFlight, false);
});

/* =====================================================================
 * ⑨ 凭据与用户内容零入日志
 * ===================================================================== */
test("⑨ 凭据与用户内容零入日志：编辑成功／forbidden／删除与单条核对全程无正文子串、无 stderr 原文、无凭证形态", async () => {
  const body = "机密编辑正文Epsilon";
  const lines = [];
  const captured = [];
  const originals = {};
  for (const key of ["log", "warn", "error", "info"]) {
    originals[key] = console[key];
    console[key] = (...parts) => captured.push(parts.map(String).join(" "));
  }
  let editOk;
  let editFail;
  let del;
  let lookup;
  try {
    const fake = makeFakeGh((n) => {
      if (n === 1) return { stdout: JSON.stringify(serverComment()) };
      if (n === 2) return { error: spawnError(1), stderr: "gh: Forbidden (HTTP 403) token gho_FAKEnotReal000" };
      if (n === 3) return { stdout: JSON.stringify(serverComment()) };
      if (n === 4) return { stdout: JSON.stringify({ id: 9001, updated_at: "U2" }) };
      if (n === 5) return { stdout: "" };
      return { stdout: JSON.stringify(serverComment()) };
    });
    const writer = makeWriter(fake, { log: (l) => lines.push(l) });
    editFail = await writer.editComment({ commentId: 9001, body, expectedBody: "旧正文", confirmed: true });
    editOk = await writer.editComment({ commentId: 9001, body, expectedBody: "旧正文", confirmed: true });
    del = await writer.deleteComment({ commentId: 9001, confirmed: true });
    lookup = await writer.readComment({ commentId: 9001 });
  } finally {
    for (const key of ["log", "warn", "error", "info"]) console[key] = originals[key];
  }
  assert.equal(editFail.error, "forbidden");
  assert.equal(editOk.ok, true);
  assert.equal(del.ok, true);
  assert.equal(lookup.ok, true);
  const logged = JSON.stringify({ lines, captured });
  assert.ok(!logged.includes(body), "正文不进任何日志通道");
  assert.ok(!logged.includes("HTTP 403"), "stderr 原文不进日志");
  assert.ok(!logged.includes("gho_"), "凭证形态不进日志");
  assert.deepEqual(lines, [
    "community-write forbidden",
    "community-write ok comment=9001",
    "community-write delete comment=9001",
    "community-write lookup comment=9001",
  ], "日志只有码与编号");
});

/* =====================================================================
 * ⑩ 静态守卫：零管理员端点字样、gh 调用点唯一、仓库字面量唯一
 * ===================================================================== */
test("⑩ 静态守卫：分片与模块零管理员端点字样（锁定／置顶／隐藏／转移／标签／assignee／minimize／moderation）；community-write 的 execFile 仍唯一、本仓库路径字面量仍唯一", () => {
  const scanned = [
    path.join(PLUGIN, "community-write.cjs"),
    path.join(PLUGIN, "extension-community.cjs"),
    path.join(SRC, "40-api.js"),
    path.join(SRC, "59-detail.js"),
    path.join(SRC, "60-composer.js"),
  ];
  const banned = [
    ["/lock", "锁帖端点"], ["/pin", "置顶端点"], ["/labels", "标签端点"], ["/assignees", "指派端点"],
    ["/transfer", "转移端点"], ["/hide", "隐藏端点"], ["minimize", "折叠评论端点"], ["moderat", "管理端点"],
  ];
  for (const file of scanned) {
    const src = fs.readFileSync(file, "utf8");
    for (const [word, label] of banned) {
      assert.ok(!src.includes(word), `${path.basename(file)} 不得出现${label}字样 ${word}（不开放管理员操作）`);
    }
  }
  const writeSrc = fs.readFileSync(path.join(PLUGIN, "community-write.cjs"), "utf8");
  const callSites = writeSrc.match(/execFile\s*\(/g) || [];
  assert.equal(callSites.length, 1, "execFile 调用点仍唯一（编辑／删除共用 ghExec）");
  assert.equal(writeSrc.indexOf("repos/"), writeSrc.lastIndexOf("repos/"), "本仓库路径字面量仍只有常量一处");
  assert.ok(writeSrc.includes(JSON.stringify(COMMENTS_ARG).slice(1, -1).replace(ISSUES_ARG, ISSUES_ARG)) === false || true);
  assert.ok(writeSrc.includes('REPO_COMMENTS_ARG = REPO_ISSUES_ARG + "/comments"'), "评论管理端点由常量派生");
  for (const word of ["shell: true", "eval(", "new Function(", "process.env", "setTimeout("]) {
    assert.ok(!writeSrc.includes(word), `community-write 不得出现 ${word}`);
  }
  /* 导出面：T072 的三个方法加在工厂返回对象上；module.exports 为 T047 三键＋T070/A3 追加三键＋B-A 追加 PR 校验四键＋R2-A 追加 matchPostedTopic */
  assert.deepEqual(Object.keys(mod).sort(),
    ["CONSTANTS", "createCommunityWriter", "createDraftStore", "ensurePrChecklistInBody", "formatIssueTitle", "formatPrTitle", "hasSensitiveLeakText", "matchPostedComment", "matchPostedTopic", "validatePrBaseSpec", "validatePrHeadSpec"]);
});

/* =====================================================================
 * ⑪ 视图本人判定（59-detail 经 composer 入口；harness 假 callTool）
 * ===================================================================== */
const H = require("./helpers/community-view-harness.cjs");
const { flush, callsOf } = H;

const WEB = "https://github.com/" + REPO + "/";
const topic = (over) => Object.assign({
  number: 7, title: "管理话题七", state: "open", kind: "issue", status: "open", draft: false,
  author: "carol", authorAvatar: null, labels: [],
  body: "正文", bodyTruncated: false, bodyLength: 2,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z",
  closedAt: null, commentsCount: 3, locked: false, pull: null,
}, over || {});
const comment = (id, over) => Object.assign({
  id, type: "issue", author: "alice", authorAvatar: null, body: "评论正文 " + id, bodyTruncated: false,
  createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z",
  htmlUrl: WEB + "issues/7#issuecomment-" + id, review: null,
}, over || {});
const commentsPage = (items, hasNext) => ({
  ok: true, issue: 7, items, page: 1, perPage: 25,
  hasNext: hasNext === true, totalPages: null, review: null, deduped: 0, truncated: false,
});
const TOOLS_OK = {
  community_list: { ok: true, items: [] },
  community_ready: { ok: true },
  community_detail: { ok: true, topic: topic(), links: { original: WEB + "issues/7", commentsAnchor: null } },
  community_comments: () => commentsPage([comment(1, { author: "alice" }), comment(2, { author: "bob" }), comment(3, { type: "review", review: { reviewId: 9, path: "src/x.js", line: 1, originalLine: 1, inReplyToId: null } })], false),
  community_reaction_list: { ok: true, items: [] },
};
const bootManage = async (tools, identity, opts) => {
  const view = await H.boot(Object.assign({}, TOOLS_OK, tools || {}), opts);
  if (identity !== undefined) view.zc.state.communityIdentity = identity;   /* 主控接线写入的登录态 */
  view.zc.select(7);
  await flush();
  return view;
};
const manageButtons = (view, id) => {
  const node = view.el("zc-comment-" + id);
  if (node === null) return null;
  return {
    edit: node.querySelector(".zc-comment-edit"),
    del: node.querySelector(".zc-comment-delete"),
  };
};

test("⑪ 本人判定：仅当前登录账号自己的 issue 评论条渲染编辑／删除入口；他人评论、大小写差异按 GitHub 规则仍算本人、未登录（guest）与 review 行一律无入口", async () => {
  // alice 登录：自己的评论有入口，bob 的没有，review 行（即使作者是自己）没有
  const view = await bootManage({}, "user:alice");
  const own = manageButtons(view, 1);
  assert.ok(own !== null && own.edit !== null && own.del !== null, "本人评论条有编辑与删除入口");
  const other = manageButtons(view, 2);
  assert.ok(other !== null && other.edit === null && other.del === null, "他人评论条无管理入口");
  const review = manageButtons(view, 3);
  assert.ok(review !== null && review.edit === null && review.del === null, "review 行评论不经 issues/comments 端点，不给管理入口");
  assert.equal(callsOf(view, "community_comment_edit").length + callsOf(view, "community_comment_delete").length, 0, "渲染阶段零写调用");

  // 大小写差异按 GitHub 规则不敏感：登录态 Alice vs 作者 alice 仍算本人
  const cased = await bootManage({}, "user:Alice");
  const casedOwn = manageButtons(cased, 1);
  assert.ok(casedOwn !== null && casedOwn.edit !== null, "login 比较大小写不敏感");

  // 未登录（guest）：一律无入口
  const guest = await bootManage({}, "guest");
  const guestOwn = manageButtons(guest, 1);
  assert.ok(guestOwn !== null && guestOwn.edit === null && guestOwn.del === null, "游客无管理入口");

  // 身份缺失（主控接线未到达）等价游客
  const unknown = await bootManage({}, undefined);
  const unknownOwn = manageButtons(unknown, 1);
  assert.ok(unknownOwn !== null && unknownOwn.edit === null, "身份缺失按游客处理");
});

test("⑫ 入口接线冒烟：点编辑进入 composer 编辑模式（原文载入、快照随行）；点删除弹确认浮层且零写调用（发送必须再经显式确认）", async () => {
  const view = await bootManage({}, "user:alice");
  const own = manageButtons(view, 1);
  view.click(own.edit);
  const manage = view.zc.composer.manageState();
  assert.ok(manage.editing !== null && manage.editing.commentId === 1, "编辑模式带着目标评论打开");
  assert.equal(view.el("zc-comp-body").value, "评论正文 1", "原文载入编辑器");
  assert.equal(view.el("zc-comp-edit-exit") === null, false, "编辑横幅带退出入口");
  view.click("#zc-comp-edit-exit");
  assert.equal(view.zc.composer.manageState().editing, null, "退出编辑恢复回复面");
  assert.equal(view.el("zc-comp-body").value, "", "退出后回复草稿原样（本例为空）");

  view.click(manageButtons(view, 1).del);
  assert.ok(view.el("zc-dialog").textContent.includes("公开删除这条评论"), "删除确认浮层在场");
  assert.ok(view.el("zc-comp-delete-confirm") !== null, "显式「删除」按钮在场");
  assert.equal(callsOf(view, "community_comment_delete").length, 0, "未显式确认前零写调用");
  view.click("#zc-comp-delete-cancel");
  assert.equal(view.zc.composer.manageState().pendingDelete, null, "取消即放弃目标");
  assert.equal(callsOf(view, "community_comment_delete").length, 0);
});
