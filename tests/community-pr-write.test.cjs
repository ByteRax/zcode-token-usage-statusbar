"use strict";
/* tests/community-pr-write.test.cjs —— B-A 提交 PR 工具 community_pr（specs/community-bridge-contract.md §2.2；
 * plugins/zcode-token-usage-statusbar/community-write.cjs 的 createPr 写链与校验纯函数）。
 * 锁定：六条校验各一条（标题／head／base／正文／敏感串／检查单）、检查单三种情形（已含清单／勾选／
 * 未勾选）、成功回执（html_url 白名单）、422「A pull request already exists」只读核对定性（exists 带
 * existingNumber／existingUrl）、unknown_outcome（超时 kill／退出 0 回执不可读）、未连接、confirmed 缺失、
 * 在途闸（busy、inFlightType "pr"）、请求体只经 0600 临时文件（标题正文绝不进命令行参数）、
 * 令牌不进日志与回包。
 * 夹具：可编程假 execFile（gh）＋假时钟；零真实网络、零真实 gh。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));
const writeLib = require(path.join(PLUGIN, "community-write.cjs"));

const T0 = 1766800000000;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-pr-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const settle = async (n) => { for (let i = 0; i < (n || 6); i += 1) await new Promise((r) => setImmediate(r)); };

function fakeGh() {
  const calls = [];
  const pending = [];
  let responder = null;
  const fn = (cmd, args, opts, cb) => {
    const call = { cmd, args: args.slice(), opts: Object.assign({}, opts) };
    calls.push(call);
    const outcome = responder ? responder(call, calls.length) || {} : {};
    if (outcome.hang === true) { pending.push({ call, cb }); return; }
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fn.calls = calls;
  fn.pending = pending;
  fn.setResponder = (r) => { responder = r; };
  fn.release = (i, outcome) => {
    const item = pending.splice(i === undefined ? 0 : i, 1)[0];
    const out = outcome || {};
    item.cb(out.error || null, out.stdout == null ? "" : out.stdout, out.stderr == null ? "" : out.stderr);
  };
  return fn;
}

/* connected: gh responder 应答身份探测（api user → alice）与令牌读取（auth token），并真正建立连接态。 */
async function makeEnv(opts) {
  const o = opts || {};
  const dataPath = fs.mkdtempSync(path.join(TMP, "data-"));
  const tmpDir = fs.mkdtempSync(path.join(TMP, "gh-"));
  const logLines = [];
  const gh = fakeGh();
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info(entry) { logLines.push(typeof entry === "string" ? entry : JSON.stringify(entry)); }, warn() {}, error() {} },
    views: { register(id, def) { this.last = { id, def }; return { dispose() {} }; }, async open() {} },
  };
  const mount = createCommunityMount(ctx, {
    execFile: gh, now: () => T0, tmpDir,
    env: { PATH: "" },
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    onPreferencesChanged() {},
  });
  if (o.connected) {
    gh.setResponder((call) => {
      if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
      if (call.args.join(" ") === "auth token") return { stdout: "ghp_SECRET0123456789ABCDEF" };
      return {};
    });
    const login = await mount.tools.community_login.run({ action: "connect", confirmed: true });
    assert.equal(login.ok, true, "夹具自检：连接成功");
    assert.equal(login.auth, "connected");
  }
  return { mount, tools: mount.tools, gh, logLines, tmpDir, dataPath };
}

const VALID = { head: "alice:feature-patch", base: "main", title: "Fix status bar flicker", body: "This patch fixes the flicker issue." };

/* ======================================================================
 * 一、校验纯函数（导出面直测）
 * ====================================================================== */
test("校验纯函数：validatePrHeadSpec 矩阵（格式／长度／结构规则照参考逐字）", () => {
  const okHead = writeLib.validatePrHeadSpec("alice:feature/x.y_z");
  assert.deepEqual(okHead, { ok: true, head: "alice:feature/x.y_z", owner: "alice", branch: "feature/x.y_z" });
  const bad = [
    "", "   ", "alice", ":branch", "alice:", "-alice:br", "al..ice:br", "al ice:br",
    "alice:`x", "alice:br$x", "alice:br|x", "alice:br;x", "alice:br&x", "alice:<x", "alice:>x",
    'alice:"x', "alice:\\x", "alice:br\nx", "alice-:br", "alice:-br", "alice:br/", "alice:/br",
    "alice:br//x", "alice:br..", "a".repeat(160) + ":br", "alice:" + "b".repeat(160),
  ];
  for (const head of bad) {
    assert.equal(writeLib.validatePrHeadSpec(head).ok, false, "拒绝 " + JSON.stringify(head.slice(0, 24)));
  }
  assert.equal(writeLib.validatePrHeadSpec("a".repeat(79) + ":br").ok, true, "恰 80+3 ≤160 放行");
  assert.equal(writeLib.validatePrHeadSpec(undefined).ok, false);
  assert.equal(writeLib.validatePrHeadSpec(42).ok, false);
});

test("校验纯函数：validatePrBaseSpec 矩阵（空＝main、结构规则、长度）", () => {
  assert.deepEqual(writeLib.validatePrBaseSpec(""), { ok: true, base: "main" });
  assert.deepEqual(writeLib.validatePrBaseSpec(undefined), { ok: true, base: "main" });
  assert.deepEqual(writeLib.validatePrBaseSpec("v1.0.x_y"), { ok: true, base: "v1.0.x_y" });
  for (const bad of ["-dev", "/dev", "dev/", "a..b", "a//b", "de v", "a".repeat(81)]) {
    assert.equal(writeLib.validatePrBaseSpec(bad).ok, false, "拒绝 " + JSON.stringify(String(bad).slice(0, 12)));
  }
  assert.equal(writeLib.validatePrBaseSpec("a".repeat(80)).ok, true, "恰 80 放行");
  assert.equal(writeLib.validatePrBaseSpec(42).ok, false);
});

test("校验纯函数：ensurePrChecklistInBody 三种情形与 formatPrTitle 折行", () => {
  const withItem = "正文\n- [x] 已有清单项";
  assert.equal(writeLib.ensurePrChecklistInBody(withItem, true), withItem, "已有清单项原样");
  const appended = writeLib.ensurePrChecklistInBody("正文", true);
  assert.ok(appended.indexOf("正文\n\n## Checklist\n\n- [x] ") === 0, "缺省勾选 [x]");
  const lines = appended.split("\n").filter((l) => l.indexOf("- [") === 0);
  assert.equal(lines.length, 3, "三条缺省清单");
  assert.deepEqual(lines.map((l) => l.slice(0, 6)), ["- [x] ", "- [x] ", "- [x] "]);
  const unchecked = writeLib.ensurePrChecklistInBody("正文", false);
  assert.ok(unchecked.indexOf("- [ ] ") > 0, "checklistConfirmed:false → [ ]");
  assert.equal(unchecked.indexOf("- [x] "), -1);
  assert.deepEqual(writeLib.formatPrTitle("a\r\nb\0c"), { ok: true, title: "a b c" });
  assert.equal(writeLib.formatPrTitle("ab").ok, false);
  assert.equal(writeLib.formatPrTitle("x".repeat(201)).ok, false);
  assert.equal(writeLib.formatPrTitle("x".repeat(200)).ok, true);
});

/* ======================================================================
 * 二、工具层（community_pr）：闸门与校验次序
 * ====================================================================== */
test("confirmed 缺失与非 true 一律 invalid_input，零 gh 调用", async () => {
  const env = await makeEnv({ connected: true });
  const fixtureCalls = env.gh.calls.length;   // 夹具自身有一次连接探测
  for (const input of [{ head: VALID.head, title: VALID.title, body: VALID.body }, Object.assign({}, VALID, { confirmed: false }), Object.assign({}, VALID, { confirmed: 1 })]) {
    const out = await env.tools.community_pr.run(input);
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.gh.calls.length, fixtureCalls, "零 gh 调用");
});

test("未连接 → not_connected（confirmed 在场、零 gh 写调用）", async () => {
  const env = await makeEnv({ connected: false });
  const out = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(out, { ok: false, error: "not_connected" });
  assert.equal(env.gh.calls.length, 0, "未连接零 gh（连接探测也不发生——不拉 gh）");
});

test("六条校验各一条：标题／head／base／正文／敏感串，全部 invalid_input 或 sensitive 且零 gh 写", async () => {
  const env = await makeEnv({ connected: true });
  const fixtureCalls = env.gh.calls.length;   // 夹具自身有一次连接探测
  const cases = [
    ["短标题", Object.assign({}, VALID, { title: "ab" })],
    ["超长标题", Object.assign({}, VALID, { title: "x".repeat(201) })],
    ["坏 head（前导 -）", Object.assign({}, VALID, { head: "-alice:br" })],
    ["坏 head（..）", Object.assign({}, VALID, { head: "alice:br..anch" })],
    ["坏 base（//）", Object.assign({}, VALID, { base: "a//b" })],
    ["短正文", Object.assign({}, VALID, { body: "ab" })],
    ["超长正文", Object.assign({}, VALID, { body: "x".repeat(15001) })],
    ["敏感串（邮箱）", Object.assign({}, VALID, { body: "联系 me@example.com 获取详情" })],
    ["敏感串（令牌形态）", Object.assign({}, VALID, { body: "token ghp_ABCDEFGHIJKLMNOPQRST in body" })],
  ];
  for (const [label, input] of cases) {
    const out = await env.tools.community_pr.run(Object.assign({ confirmed: true }, input));
    assert.equal(out.ok, false, label);
    assert.ok(["invalid_input", "sensitive"].indexOf(out.error) >= 0, label + " → " + out.error);
    if (label.indexOf("敏感串") === 0) assert.equal(out.error, "sensitive", label);
  }
  assert.equal(env.gh.calls.length, fixtureCalls, "校验失败零 gh 调用");
});

/* ======================================================================
 * 三、写链：成功回执、检查单、422 exists、unknown_outcome、在途闸
 * ====================================================================== */
function createCallResponder(env, sink) {
  env.gh.setResponder((call) => {
    const joined = call.args.join(" ");
    if (joined === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (joined.indexOf("repos/ByteRax/zcode-token-usage-statusbar/pulls -X POST --input") >= 0) {
      const payload = JSON.parse(fs.readFileSync(call.args[call.args.length - 1], "utf8"));
      if (sink) sink.payload = payload;
      if (sink && sink.createError) return { error: sink.createError.error, stdout: "", stderr: sink.createError.stderr };
      if (sink && sink.createStdout !== undefined) return { stdout: sink.createStdout };
      return { stdout: JSON.stringify({ number: 42, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/42" }) };
    }
    if (joined.indexOf("repos/ByteRax/zcode-token-usage-statusbar/pulls?head=") >= 0) {
      if (sink) sink.probeCalls += 1;
      return { stdout: sink && sink.probeStdout !== undefined ? sink.probeStdout : "[]" };
    }
    return {};
  });
}

test("成功回执：请求体只经临时文件（标题／正文不在命令行）、html_url 白名单、标题归一", async () => {
  const env = await makeEnv({ connected: true });
  const sink = {};
  createCallResponder(env, sink);
  const out = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID, { title: "Fix\r\nstatus\nbar flicker" }));
  assert.deepEqual(out, { ok: true, number: 42, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/42", title: "Fix status bar flicker" });
  const create = env.gh.calls.find((c) => c.args.join(" ").indexOf("--input") >= 0);
  assert.equal(create.args[1], "repos/ByteRax/zcode-token-usage-statusbar/pulls", "端点常量");
  assert.equal(create.args[2], "-X");
  assert.equal(create.args[3], "POST");
  assert.equal(create.args[4], "--input");
  assert.ok(create.args[5].indexOf(env.tmpDir) === 0, "请求体经临时目录下的文件传递");
  const argvText = create.args.slice(0, 5).join(" ");
  assert.equal(argvText.indexOf("Fix"), -1, "标题不进命令行参数");
  assert.equal(argvText.indexOf("flicker"), -1, "正文不进命令行参数");
  assert.deepEqual(sink.payload, { title: "Fix status bar flicker", head: "alice:feature-patch", base: "main", body: VALID.body + "\n\n## Checklist\n\n- [x] " + writeLib.CONSTANTS.checklistLines[0] + "\n- [x] " + writeLib.CONSTANTS.checklistLines[1] + "\n- [x] " + writeLib.CONSTANTS.checklistLines[2] });
  /* html_url 白名单（R2-A 响应变名核对收紧）：存在但非本仓库 pull 前缀（他主机）→ 回执与期望端点
     不一致，按「待确认」（unknown_outcome）收口——写可能已发生，先查再重试，绝不按成功放行；
     缺失仍按原口径 html_url:null。 */
  const sink2 = { createStdout: JSON.stringify({ number: 43, html_url: "https://evil.example/pull/43" }) };
  createCallResponder(env, sink2);
  const out2 = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(out2, { ok: false, error: "unknown_outcome" }, "白名单外 html_url → 待确认（unknown_outcome）");
  const sink3 = { createStdout: JSON.stringify({ number: 44 }) };
  createCallResponder(env, sink3);
  const out3 = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(out3, { ok: true, number: 44, html_url: null, title: VALID.title }, "html_url 缺失置 null 且成功口径不变");
});

test("检查单三种情形：已含清单原样、缺省勾 [x]、checklistConfirmed:false 勾 [ ]；追加后上限放宽", async () => {
  const env = await makeEnv({ connected: true });
  const sink = {};
  createCallResponder(env, sink);
  /* ① 已含清单项：正文原样（去首尾空白） */
  await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID, { body: "描述\n- [x] my own item" }));
  assert.equal(sink.payload.body, "描述\n- [x] my own item", "已含清单不追加");
  /* ② 缺省（checklistConfirmed 缺省＝勾选） */
  await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.equal(sink.payload.body.indexOf("\n\n## Checklist\n\n- [x] ") > 0, true);
  /* ③ checklistConfirmed:false → [ ] */
  await env.tools.community_pr.run(Object.assign({ confirmed: true, checklistConfirmed: false }, VALID));
  assert.equal(sink.payload.body.indexOf("- [ ] ") > 0, true);
  assert.equal(sink.payload.body.indexOf("- [x] "), -1);
  /* ④ 追加后上限放宽：15000 正文＋检查单（≈277 字符）放行 */
  const longBody = "x".repeat(15000);
  const out = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID, { body: longBody }));
  assert.equal(out.ok, true, "15000 正文＋检查单 ≤20000 放行");
  assert.equal(sink.payload.body.length > 15000 && sink.payload.body.length <= 20000, true);
});

test("422「A pull request already exists」：只读核对定性为 exists（带 existingNumber／existingUrl 常量拼装）", async () => {
  const env = await makeEnv({ connected: true });
  const sink = {
    createError: { error: Object.assign(new Error("gh exited 1"), { code: 1 }), stderr: "gh: Validation Failed (HTTP 422)" },
    probeStdout: JSON.stringify([{ number: 77, state: "open", title: "old pr" }]),
    probeCalls: 0,
  };
  createCallResponder(env, sink);
  const out = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(out, { ok: false, error: "write_failed", reason: "exists", existingNumber: 77, existingUrl: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/77" });
  assert.equal(sink.probeCalls, 1, "恰一笔只读核对");
  const probe = env.gh.calls.find((c) => c.args[1] && String(c.args[1]).indexOf("?head=") >= 0);
  assert.equal(probe.args[1], "repos/ByteRax/zcode-token-usage-statusbar/pulls?head=alice%3Afeature-patch&state=open&per_page=1", "核对只按已校验 head 查开放 PR");
  /* 422 但核对未命中（一般校验失败）→ write_failed */
  const sink2 = { createError: { error: Object.assign(new Error("gh exited 1"), { code: 1 }), stderr: "gh: HTTP 422: Validation Failed (https://api.github.com/repos)" }, probeStdout: "[]" };
  createCallResponder(env, sink2);
  const out2 = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(out2, { ok: false, error: "write_failed" });
});

test("unknown_outcome：超时 kill 与退出 0 回执不可读都按未知结果收口（绝不诱导重发）", async () => {
  const env = await makeEnv({ connected: true });
  const sink = { createError: { error: Object.assign(new Error("command timed out"), { killed: true, signal: "SIGTERM" }), stderr: "" } };
  createCallResponder(env, sink);
  const killed = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(killed, { ok: false, error: "unknown_outcome" });
  const sink2 = { createStdout: "not json at all" };
  createCallResponder(env, sink2);
  const unreadable = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(unreadable, { ok: false, error: "unknown_outcome" });
  const sink3 = { createStdout: JSON.stringify({ html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/44" }) };
  createCallResponder(env, sink3);
  const noNumber = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(noNumber, { ok: false, error: "unknown_outcome" }, "number 不可读同样未知结果");
});

test("在途闸：同一时刻只允许一笔写入（busy、inFlightType \"pr\"），完成后解除", async () => {
  const env = await makeEnv({ connected: true });
  const sink = { hang: true };
  env.gh.setResponder((call) => {
    const joined = call.args.join(" ");
    if (joined === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (joined.indexOf("pulls -X POST --input") >= 0) return { hang: true };
    return {};
  });
  const first = env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  await settle(2);
  const statusDuring = await env.tools.community_status.run({});
  assert.deepEqual({ inFlight: statusDuring.inFlight, inFlightType: statusDuring.inFlightType }, { inFlight: true, inFlightType: "pr" });
  const second = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.deepEqual(second, { ok: false, error: "busy" });
  env.gh.release(0, { stdout: JSON.stringify({ number: 42, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/42" }) });
  const done = await first;
  assert.equal(done.ok, true);
  const statusAfter = await env.tools.community_status.run({});
  assert.deepEqual({ inFlight: statusAfter.inFlight, inFlightType: statusAfter.inFlightType }, { inFlight: false, inFlightType: null });
  void sink;
});

/* ======================================================================
 * 四、红线：令牌与内容不进日志／回包
 * ====================================================================== */
test("令牌不进日志与回包：带令牌会话提交 PR 后零泄漏痕迹；失败草稿不外泄敏感串", async () => {
  const env = await makeEnv({ connected: true });
  const sink = { createStdout: JSON.stringify({ number: 42, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/pull/42" }) };
  createCallResponder(env, sink);
  const ok = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID));
  assert.equal(ok.ok, true);
  assert.ok(JSON.stringify(ok).indexOf("ghp_SECRET") < 0, "成功回包零令牌");
  /* 敏感串失败的失败负载（无 draft 键）：不回显命中内容 */
  const sensitive = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID, { body: "contact me@example.com" }));
  assert.equal(sensitive.ok, false);
  assert.equal(sensitive.error, "sensitive");
  assert.ok(JSON.stringify(sensitive).indexOf("me@example.com") < 0, "敏感串失败负载不回显命中内容");
  const ghErr = await env.tools.community_pr.run(Object.assign({ confirmed: true }, VALID, { body: "描述 body secret-token-text" }));
  void ghErr;
  const createCall = env.gh.calls.find((c) => c.args.join(" ").indexOf("--input") >= 0);
  assert.equal(createCall.args.join(" ").indexOf("me@example.com"), -1, "命令行参数零用户内容");
  assert.ok(env.logLines.join("\n").indexOf("me@example.com") < 0, "日志零用户内容");
  assert.ok(env.logLines.join("\n").indexOf("ghp_SECRET") < 0, "日志零令牌");
});
