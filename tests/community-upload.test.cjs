"use strict";
// T062「图片传输」扩展侧回归：community-upload.cjs 全部经注入的假 execFile 运行（绝不真调 gh、
// 绝不发真实 GitHub 请求、绝不上传任何图片）。覆盖：存储目标缺省无 → 上传禁用（no_target 零请求）；
// 设目标必须 confirmed:true 且回显公开地址（https://github.com/<owner>/<repo>）；目标形状白名单
// （owner/repo/path/branch，. ／ .. ／绝对路径一律拒）；绝不自动创建仓库（静态＋假 execFile 断言
// 全程无 user/repos／POST /repos）；上传请求的端点／方法／请求体形态／文件名生成（时间戳＋内容哈希
// ＋白名单扩展名）／大小上限／类型白名单（MIME＋魔数双校验，svg 拒）；unknown_outcome（超时 kill、
// maxBuffer、退出 0 坏回执）不盲重试；回包 download_url／html_url 只认 https＋GitHub 主机＋本仓库
// 路径；在途闸（同一时刻一笔，busy 零请求）；凭据与目标内容零入日志；临时文件 0600 且用后即删。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-upload.cjs");
const { createUploadTargetStore, createUploader, createUploads, sniffImageType, imageFamilyOf } = require(MODULE_PATH);

const T0 = 1766800000000;   // 2025-12-27T03:46:40Z（注入假时钟，文件名时间戳确定）
const OWNER = "octocat";
const REPO = "pics";
const DIR = "img";
const BRANCH = "main";
const TARGET = { kind: "github-repo", owner: OWNER, repo: REPO, path: DIR, branch: BRANCH };
/* store.set 的入参形状（工具层会把 action 剥掉、补 kind 后传入）：kind＋四段＋confirmed。 */
const SET_OK = { kind: "github-repo", owner: OWNER, repo: REPO, path: DIR, branch: BRANCH, confirmed: true };

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), Buffer.alloc(64, 7)]);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);
const GIF_BYTES = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(64, 1)]);
const WEBP_BYTES = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4, 0), Buffer.from("WEBP", "latin1"), Buffer.alloc(64, 9)]);
const b64 = (bytes) => bytes.toString("base64");

function authStub(state) {
  return {
    status() {
      return { state: state || "connected", identity: { login: OWNER, id: 1, avatarUrl: null }, lastCheckedAt: 1 };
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
    const outcome = responder(calls.length, calls[calls.length - 1]) || {};
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fake.calls = calls;
  return fake;
}

// 手动放行的假 execFile：回调挂起（建模在途），用 pending[i](outcome) 释放。
function makeGatedFake() {
  const calls = [];
  const pending = [];
  const fake = (cmd, args, opts, cb) => {
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts) });
    pending.push((outcome) => setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr)));
  };
  fake.calls = calls;
  fake.pending = pending;
  return fake;
}

function makeEnv(over) {
  const o = over || {};
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-upload-"));
  const log = [];
  const store = createUploadTargetStore({ dataPath, now: () => T0, log: (m) => log.push(m) });
  const execFile = o.execFile !== undefined ? o.execFile : makeFakeGh(() => o.outcome || {});
  const uploader = createUploader({
    store, auth: authStub(o.authState), execFile, now: () => T0,
    log: (m) => log.push(m), maxBytes: o.maxBytes, tmpDir: o.tmpDir,
  });
  return { dataPath, store, uploader, execFile, log };
}

function setupTarget(store) {
  return store.set(Object.assign({}, SET_OK));
}

function okStdout(name) {
  return JSON.stringify({
    content: {
      name, path: DIR + "/" + name, sha: "deadbeef", size: 128,
      html_url: "https://github.com/" + OWNER + "/" + REPO + "/blob/" + BRANCH + "/" + DIR + "/" + name,
      download_url: "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + DIR + "/" + name,
    },
  });
}

test("① 存储目标缺省无 → 上传禁用：no_target 且零 gh 调用；无目标时 no_target 先于连接态", async () => {
  const env = makeEnv({ execFile: makeFakeGh(() => { throw new Error("禁用态不得拉起 gh"); }) });
  assert.deepEqual(env.store.get(), { ok: true, target: null, publicUrl: null, enabled: false });
  assert.deepEqual(env.uploader.status(), { inFlight: false, enabled: false, target: null, publicUrl: null });
  for (const input of [{ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" }, { data: b64(PNG_BYTES), contentType: "image/png" }, {}]) {
    const out = await env.uploader.upload(input);
    assert.deepEqual(out, { ok: false, error: input.confirmed === true ? "no_target" : "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.execFile.calls.length, 0, "禁用态零请求");
  const guest = makeEnv({ authState: "guest" });
  await guest.store.set(Object.assign({}, SET_OK));
  assert.deepEqual(await guest.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" }), { ok: false, error: "not_connected" });
  const none = makeEnv({ authState: "guest" });
  assert.deepEqual(await none.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" }), { ok: false, error: "no_target" }, "无目标先于连接态");
});

test("② 设目标：必须 confirmed:true；回显公开地址；文件 0600 原子落盘；读取往返；clear 可清可重复", async () => {
  const env = makeEnv();
  for (const bad of [{ action: "set", owner: OWNER, repo: REPO, path: DIR, branch: BRANCH }, Object.assign({}, SET_OK, { confirmed: false }), Object.assign({}, SET_OK, { confirmed: "yes" })]) {
    assert.deepEqual(await env.store.set(bad), { ok: false, error: "invalid_input" }, JSON.stringify(bad));
  }
  const file = path.join(env.dataPath, "community", "upload-target.json");
  assert.equal(fs.existsSync(file), false, "未确认不落盘");
  const ok = await env.store.set(Object.assign({}, SET_OK));
  assert.deepEqual(ok, { ok: true, target: TARGET, publicUrl: "https://github.com/" + OWNER + "/" + REPO, enabled: true });
  assert.equal(fs.existsSync(file), true);
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "0600 落盘");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual({ v: raw.v, target: raw.target, confirmedAt: raw.confirmedAt }, { v: 1, target: TARGET, confirmedAt: T0 });
  assert.deepEqual(env.store.get(), { ok: true, target: TARGET, publicUrl: "https://github.com/" + OWNER + "/" + REPO, enabled: true });
  assert.deepEqual(await env.store.clear(), { ok: true, cleared: true });
  assert.deepEqual(env.store.get(), { ok: true, target: null, publicUrl: null, enabled: false });
  assert.deepEqual(await env.store.clear(), { ok: true, cleared: false }, "重复清除幂等");
});

test("③ 目标形状白名单：kind／owner／repo／path／branch 越形一律 invalid_input 且零写盘", async () => {
  const env = makeEnv();
  const bads = [
    Object.assign({}, SET_OK, { kind: "gist" }),
    Object.assign({}, SET_OK, { owner: "octo.cat" }),
    Object.assign({}, SET_OK, { owner: "" }),
    Object.assign({}, SET_OK, { owner: "a".repeat(40) }),
    Object.assign({}, SET_OK, { repo: ".." }),
    Object.assign({}, SET_OK, { repo: "a b" }),
    Object.assign({}, SET_OK, { repo: "" }),
    Object.assign({}, SET_OK, { path: "../escape" }),
    Object.assign({}, SET_OK, { path: "/abs" }),
    Object.assign({}, SET_OK, { path: "a//b" }),
    Object.assign({}, SET_OK, { path: "a/" }),
    Object.assign({}, SET_OK, { path: "" }),
    Object.assign({}, SET_OK, { path: "." }),
    Object.assign({}, SET_OK, { path: "a/".concat("b/").concat("c/").concat("d/").concat("e/").concat("f/").concat("g/").concat("h/").concat("i/").concat("j/").concat("k/").concat("l/").concat("m/").concat("n/").concat("o/") }),
    Object.assign({}, SET_OK, { branch: ".." }),
    Object.assign({}, SET_OK, { branch: "  " }),
    Object.assign({}, SET_OK, { branch: "feat x" }),
    Object.assign({}, SET_OK, { owner: 7, repo: REPO, path: DIR, branch: BRANCH }),
  ];
  for (const bad of bads) {
    const input = Object.assign({}, bad);
    delete input.action;
    delete input.confirmed;
    assert.deepEqual(await env.store.set(Object.assign(input, { confirmed: true })), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "upload-target.json")), false, "全部拒绝零写盘");
  const good = await env.store.set(Object.assign({}, SET_OK, { branch: "feat/x", path: "docs/img" }));
  assert.equal(good.ok, true, "多段 branch／path 合法");
  assert.deepEqual(good.target, { kind: "github-repo", owner: OWNER, repo: REPO, path: "docs/img", branch: "feat/x" });
});

test("④ 上传请求形态：gh api PUT contents 端点逐段断言；请求体只经 0600 临时 JSON 文件且用后即删；文件名＝时间戳＋内容哈希＋白名单扩展名", async () => {
  const seen = [];
  const env = makeEnv({
    execFile: makeFakeGh((i, call) => {
      seen.push(call);
      return { stdout: okStdout(call.args[3].split("/").pop()) };
    }),
  });
  await setupTarget(env.store);
  const out = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
  assert.equal(out.ok, true, JSON.stringify(out));
  const call = seen[0];
  assert.equal(call.cmd, "gh");
  const remote = call.args[3].split("/").pop();
  assert.ok(/^zc-20251227T014640Z-[0-9a-f]{12}\.png$/.test(remote), "插件生成文件名：" + remote);
  assert.deepEqual(call.args.slice(0, 7), ["api", "-X", "PUT", "repos/" + OWNER + "/" + REPO + "/contents/" + DIR + "/" + remote, "-H", "Content-Type: application/json", "--input"]);
  assert.ok(/[\\/]zusage-community-upload-.*upload\.json$/.test(call.inputPath), "请求体在随机临时目录（分隔符两种都认：Windows 是反斜杠）");
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(call.fileMode, 0o600, "请求体 0600");
  assert.deepEqual({ message: call.bodyJson.message, content: call.bodyJson.content, branch: call.bodyJson.branch }, {
    message: "zcode community upload: " + remote, content: b64(PNG_BYTES), branch: BRANCH,
  });
  assert.equal(call.bodyJson.message.indexOf("\u0000"), -1);
  assert.equal(fs.existsSync(call.inputPath), false, "临时文件用后即删");
  assert.equal(fs.existsSync(path.dirname(call.inputPath)), false, "临时目录整删");
  assert.deepEqual(out, {
    ok: true,
    url: "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + DIR + "/" + remote,
    html_url: "https://github.com/" + OWNER + "/" + REPO + "/blob/" + BRANCH + "/" + DIR + "/" + remote,
    path: DIR + "/" + remote, name: remote, bytes: PNG_BYTES.length,
    alt: remote,
    markdown: "![" + remote + "](https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + DIR + "/" + remote + ")",
  });
  assert.equal(env.uploader.status().inFlight, false, "成功后在途闸解除");
});

/* =====================================================================
 * T072（2026-12-29 参考对齐 sanitizeUploadedImageAltText）：altText 可选入参——
 * 净化（剥 [ ] ( ) < > ` 与换行/制表/NUL、折叠空白、截 80）、敏感串或空回退 "image"、
 * markdown 用净化后的 alt；缺省（不带 altText）行为不变。
 * ===================================================================== */
const { sanitizeImageAltText } = require(MODULE_PATH);

test("T072 altText：净化后作回包 alt 与 markdown alt；缺省行为不变（alt＝生成名）", async () => {
  const seen = [];
  const env = makeEnv({
    execFile: makeFakeGh((i, call) => {
      seen.push(call);
      return { stdout: okStdout(call.args[3].split("/").pop()) };
    }),
  });
  await setupTarget(env.store);
  const out = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png", altText: "  我的 截图[ v1](beta) <img>`x`\n\t第二行  " });
  assert.equal(out.ok, true, JSON.stringify(out));
  const remote = seen[0].args[3].split("/").pop();
  assert.equal(out.alt, "我的 截图 v1 beta img x 第二行", "特殊字符剥除、空白折叠（先后顺序按参考实现）");
  assert.equal(out.markdown, "![" + out.alt + "](" + out.url + ")", "markdown 用净化后的 alt");
  /* 80 截断 */
  const out2 = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png", altText: "长".repeat(90) });
  assert.equal(out2.alt, "长".repeat(80), "超 80 截断");
  /* 缺省（不带 altText）行为不变 */
  const out3 = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
  const remote3 = seen[2].args[3].split("/").pop();
  assert.equal(out3.alt, remote3, "不带 altText：alt＝插件生成名（旧行为）");
  assert.equal(out3.markdown, "![" + remote3 + "](" + out3.url + ")");
  /* 非字符串 → invalid_input 零请求 */
  const bad = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png", altText: 42 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid_input");
  assert.equal(seen.length, 3, "非法 altText 零 gh 调用");
});

test("T072 sanitizeImageAltText 纯函数：空／敏感串／净化后为空回退 image；大小写不敏感", () => {
  assert.equal(sanitizeImageAltText("hello.png"), "hello.png");
  assert.equal(sanitizeImageAltText(""), "image");
  assert.equal(sanitizeImageAltText("   "), "image");
  assert.equal(sanitizeImageAltText(undefined), "image");
  assert.equal(sanitizeImageAltText(42), "image");
  assert.equal(sanitizeImageAltText("mail a@b.com x"), "image", "敏感串（邮箱）回退");
  assert.equal(sanitizeImageAltText("shot ghp_1234567890abcedf12"), "image", "敏感串（令牌形态）回退");
  assert.equal(sanitizeImageAltText("[]()<>`"), "image", "剥特殊字符后为空回退");
  assert.equal(sanitizeImageAltText("a\r\nb\tc\0d"), "a b c d");
  assert.equal(sanitizeImageAltText("x".repeat(100)).length, 80);
});

test("⑤ 类型白名单（svg 拒）与魔数双校验；base64 形状与大小上限；全部零请求", async () => {
  let calls = 0;
  const env = makeEnv({
    execFile: makeFakeGh(() => { calls += 1; return { stdout: okStdout("zc-x.png") }; }),
    maxBytes: 256,
  });
  await setupTarget(env.store);
  const rejects = [
    [{ confirmed: true, data: b64(Buffer.from("<svg xmlns='x'></svg>")), contentType: "image/svg+xml" }, "unsupported_type", "svg MIME"],
    [{ confirmed: true, data: b64(Buffer.from("<svg/>")), contentType: "image/png" }, "unsupported_type", "svg 内容冒充 png（魔数）"],
    [{ confirmed: true, data: b64(JPEG_BYTES), contentType: "image/png" }, "unsupported_type", "声明 png 实为 jpeg"],
    [{ confirmed: true, data: b64(PNG_BYTES), contentType: "image/jpg" }, "unsupported_type", "非规范 MIME"],
    [{ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png " }, "unsupported_type", "MIME 尾随空白"],
    [{ confirmed: true, data: b64(PNG_BYTES) }, "unsupported_type", "缺 contentType"],
    [{ confirmed: true, data: "not base64!!", contentType: "image/png" }, "invalid_data", "base64 形状"],
    [{ confirmed: true, data: "YWJj", contentType: "image/png" }, "unsupported_type", "太短的伪 base64（嗅探不出）"],
    [{ confirmed: true, data: b64(Buffer.concat([GIF_BYTES, Buffer.alloc(300, 1)])), contentType: "image/gif" }, "too_large", "超小上限"],
    [{ confirmed: true, data: "", contentType: "image/png" }, "invalid_data", "空数据"],
    [{ confirmed: true, data: b64(PNG_BYTES).slice(0, b64(PNG_BYTES).length - 1), contentType: "image/png" }, undefined, "截尾 base64：要么形状拒要么嗅探拒，绝不上请求"],
  ];
  for (const [input, code, why] of rejects) {
    const out = await env.uploader.upload(input);
    assert.equal(out.ok, false, why);
    if (code) assert.equal(out.error, code, why + " → " + out.error);
    if (code === "unsupported_type" || code === "invalid_data" || code === "too_large") assert.equal(out.error, code);
  }
  assert.equal(calls, 0, "全部校验拒绝零 gh 调用");
  assert.deepEqual(sniffImageType(PNG_BYTES), "png");
  assert.deepEqual(sniffImageType(JPEG_BYTES), "jpeg");
  assert.deepEqual(sniffImageType(GIF_BYTES), "gif");
  assert.deepEqual(sniffImageType(WEBP_BYTES), "webp");
  assert.deepEqual(sniffImageType(Buffer.from("hello")), null);
  assert.deepEqual(imageFamilyOf("image/png"), "png");
  assert.deepEqual(imageFamilyOf("image/jpeg"), "jpeg");
  assert.deepEqual(imageFamilyOf("image/gif"), "gif");
  assert.deepEqual(imageFamilyOf("image/webp"), "webp");
  assert.deepEqual(imageFamilyOf("image/svg+xml"), null, "svg 不在 MIME 白名单（第一道类型闸）");
  assert.deepEqual(imageFamilyOf("IMAGE/PNG"), null, "MIME 精确匹配，大小写不容错");
  assert.deepEqual(await env.uploader.upload({ confirmed: true, data: b64(Buffer.concat([WEBP_BYTES, Buffer.alloc(300, 1)])), contentType: "image/webp" }), { ok: false, error: "too_large" });
});

test("⑥ 大小上限 5MB 边界：恰好 5MB 可走请求，5MB+1B 拒 too_large", async () => {
  const big = Buffer.concat([PNG_BYTES, Buffer.alloc(5 * 1024 * 1024 - PNG_BYTES.length, 1)]);
  let paths = [];
  const env = makeEnv({
    execFile: makeFakeGh((i, call) => { paths.push(call.args[3]); return { stdout: okStdout(call.args[3].split("/").pop()) }; }),
  });
  await setupTarget(env.store);
  const okOut = await env.uploader.upload({ confirmed: true, data: b64(big), contentType: "image/png" });
  assert.equal(okOut.ok, true, "恰好 5MB 放行");
  assert.equal(okOut.bytes, 5 * 1024 * 1024);
  const over = Buffer.concat([PNG_BYTES, Buffer.alloc(5 * 1024 * 1024 - PNG_BYTES.length + 1, 1)]);
  const out = await env.uploader.upload({ confirmed: true, data: b64(over), contentType: "image/png" });
  assert.deepEqual(out, { ok: false, error: "too_large" });
  assert.equal(paths.length, 1, "超限零请求");
});

test("⑦ unknown_outcome 不盲重试：超时 kill／maxBuffer／退出 0 坏回执都按未知结果；恰一次请求，闸随后解除", async () => {
  for (const outcome of [
    { error: Object.assign(new Error("timeout kill"), { killed: true, code: 124 }) },
    { error: Object.assign(new Error("maxbuffer"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }) },
    { stdout: "not json at all" },
    { stdout: JSON.stringify({ content: { download_url: "https://raw.githubusercontent.com/other/repo/main/x.png" } }) },
  ]) {
    const env = makeEnv({ execFile: makeFakeGh(() => outcome) });
    await setupTarget(env.store);
    const out = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
    assert.deepEqual(out, { ok: false, error: "unknown_outcome" }, JSON.stringify(outcome).slice(0, 80));
    assert.equal(env.execFile.calls.length, 1, "零自动重试：" + JSON.stringify(outcome).slice(0, 40));
    assert.equal(env.uploader.status().inFlight, false, "未知结果后闸解除（是否重传由用户决定，重传会另存新文件名）");
  }
});

test("⑧ 回包链接主机与路径白名单：https＋GitHub 主机＋本仓库前缀才接受；html_url 不可信置 null 不影响成功", async () => {
  const mk = (body) => makeEnv({ execFile: makeFakeGh(() => ({ stdout: JSON.stringify(body) })) });
  const cases = [
    [{ content: { download_url: "http://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + DIR + "/x.png" } }, false, "http 拒"],
    [{ content: { download_url: "https://evil.example/" + OWNER + "/" + REPO + "/x.png" } }, false, "他主机拒"],
    [{ content: { download_url: "https://raw.githubusercontent.com/evil/x.png" } }, false, "路径不属本仓库拒"],
    [{ content: { download_url: "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/x.png" } }, false, "缺 branch 段拒"],
    [{ content: {} }, false, "缺 download_url 拒"],
    [{}, false, "缺 content 拒"],
    [{ content: { download_url: "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + DIR + "/x.png", html_url: "https://evil.example/x" } }, true, "html_url 不可信置 null"],
  ];
  for (const [body, good, why] of cases) {
    const env = mk(body);
    await setupTarget(env.store);
    const out = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
    assert.equal(out.ok, good, why);
    if (good) assert.equal(out.html_url, null, why + "（html_url 置 null）");
    else assert.equal(out.error, "unknown_outcome", why + " → " + out.error);
  }
});

test("⑨ 在途闸：在途期间再调 busy 且零新请求；同一张图不并发两次；失败也解除", async () => {
  const fake = makeGatedFake();
  const env = makeEnv({ execFile: fake });
  await setupTarget(env.store);
  const first = env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
  await new Promise((r) => setImmediate(r));
  const second = await env.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" });
  assert.deepEqual(second, { ok: false, error: "busy" });
  assert.equal(fake.calls.length, 1, "busy 零新请求");
  assert.equal(env.uploader.status().inFlight, true);
  await fake.pending[0]({ stdout: okStdout("zc-a.png") });
  const done = await first;
  assert.equal(done.ok, true);
  assert.equal(env.uploader.status().inFlight, false);
  const failEnv = makeEnv({ execFile: makeFakeGh(() => ({ error: Object.assign(new Error("gh exited 1"), { code: 1 }) })) });
  await setupTarget(failEnv.store);
  assert.deepEqual(await failEnv.uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" }), { ok: false, error: "write_failed" });
  assert.equal(failEnv.uploader.status().inFlight, false, "失败后闸解除");
});

test("⑩ 凭据与目标内容零入日志：日志只有错误码／ok 与字节数；目标 owner/repo/path/branch 与 base64 不出现", async () => {
  const seen = [];
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zu-upload-log-"));
  const tap = (m) => seen.push(m);
  const store = createUploadTargetStore({ dataPath, now: () => T0, log: tap });
  const execFile = makeFakeGh(() => ({ error: Object.assign(new Error("gh exited 1"), { code: 1 }) }));
  const uploader = createUploader({ store, auth: authStub("connected"), execFile, now: () => T0, log: tap });
  assert.deepEqual(await store.set(Object.assign({}, SET_OK)), { ok: true, target: TARGET, publicUrl: "https://github.com/" + OWNER + "/" + REPO, enabled: true });
  assert.deepEqual(await uploader.upload({ confirmed: true, data: b64(PNG_BYTES), contentType: "image/png" }), { ok: false, error: "write_failed" });
  assert.deepEqual(await store.clear(), { ok: true, cleared: true });
  const secrets = [OWNER, REPO, DIR, BRANCH, b64(PNG_BYTES).slice(0, 24), "gh ", "token", "upload.json", "github.com"];
  for (const secret of secrets) {
    for (const line of seen) {
      assert.equal(line.indexOf(secret), -1, "日志泄漏「" + secret + "」：" + line);
    }
  }
  for (const line of seen) {
    assert.ok(/^(community-upload(-target)?) [a-z_0-9= .]+$/.test(line), "日志只有码与计数：" + line);
  }
  assert.ok(seen.indexOf("community-upload-target set") >= 0 && seen.indexOf("community-upload write_failed") >= 0 && seen.indexOf("community-upload-target clear") >= 0, "日志确实记录了事件：" + JSON.stringify(seen));
});

test("⑪ 绝不自动创建仓库：模块源码无 user/repos／POST /repos／createRepo 字样；假 transport 全程零真实网络", async () => {
  const src = fs.readFileSync(MODULE_PATH, "utf8");
  assert.equal(src.includes("user/repos"), false, "不得出现 user/repos 端点");
  assert.equal(/POST\s+\/repos/.test(src), false, "不得出现 POST /repos");
  assert.equal(/create[-_]?repo/i.test(src), false, "不得出现建仓调用");
  assert.equal(src.includes("child_process.execFile") || src.includes('require("node:child_process")'), true, "唯一进程通道是 execFile(gh)");
  assert.equal((src.match(/execFile\(ghBin\(\)/g) || []).length, 1, "gh 启动点恰一处（首参＝解析出的 gh 路径）");
  assert.equal((src.match(/setInterval|setTimeout/g) || []).length, 0, "零定时器");
});

// 本轮追加：上传链 gh 路径解析的接线（解析器本体在 community-auth 测试专项覆盖）——
// auth.resolveGh() 的解析结果就是 execFile 首参；解析器缺席（旧注入面）回字面量 gh。
test("⑪b 上传链用 auth.resolveGh() 的解析路径启动子进程；解析器缺席回字面量 gh；png 照常上传成功", async () => {
  const okOutcome = () => ({ stdout: okStdout("zc-ok.png") });
  const resolvedAuth = authStub("connected");
  resolvedAuth.resolveGh = () => "/opt/homebrew/bin/gh";
  const dataPath1 = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-upload-"));
  const store1 = createUploadTargetStore({ dataPath: dataPath1, now: () => T0, log: () => {} });
  const fake = makeFakeGh(okOutcome);
  const uploader = createUploader({ store: store1, auth: resolvedAuth, execFile: fake, now: () => T0, log: () => {} });
  await store1.set(Object.assign({}, SET_OK));
  const out = await uploader.upload({ data: b64(PNG_BYTES), contentType: "image/png", confirmed: true });
  assert.equal(out.ok, true);
  assert.equal(fake.calls[0].cmd, "/opt/homebrew/bin/gh", "上传子进程用解析出的 gh 路径");
  assert.equal(fake.calls[0].args[0], "api", "参数数组不变");

  const dataPath2 = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-upload-"));
  const store2 = createUploadTargetStore({ dataPath: dataPath2, now: () => T0, log: () => {} });
  const fake2 = makeFakeGh(okOutcome);
  const uploader2 = createUploader({ store: store2, auth: authStub("connected"), execFile: fake2, now: () => T0, log: () => {} });
  await store2.set(Object.assign({}, SET_OK));
  assert.equal((await uploader2.upload({ data: b64(PNG_BYTES), contentType: "image/png", confirmed: true })).ok, true);
  assert.equal(fake2.calls[0].cmd, "gh", "解析器缺席回字面量 gh（旧注入面行为不变）");
  fs.rmSync(dataPath1, { recursive: true, force: true });
  fs.rmSync(dataPath2, { recursive: true, force: true });
});

test("⑫ 组合工厂 createUploads：target 与 upload 一体且共享状态；工厂参数校验", async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-upload-"));
  const combined = createUploads({ dataPath, auth: authStub("connected"), now: () => T0 });
  assert.deepEqual(Object.keys(combined).sort(), ["target", "upload"]);
  assert.equal(combined.upload.status().enabled, false);
  await combined.target.set(Object.assign({}, SET_OK));
  assert.equal(combined.upload.status().enabled, true);
  assert.equal(combined.upload.status().publicUrl, "https://github.com/" + OWNER + "/" + REPO);
  assert.throws(() => createUploader({ auth: authStub("connected") }), TypeError, "缺 store 拒");
  assert.throws(() => createUploader({ store: combined.target }), TypeError, "缺 auth 拒");
  assert.throws(() => createUploadTargetStore({}), TypeError, "缺 dataPath 拒");
  const badStore = createUploadTargetStore({ dataPath, now: () => T0 });
  assert.equal(fs.readFileSync(path.join(dataPath, "community", "upload-target.json"), "utf8").length > 0, true, "目标文件确已落盘");
  assert.deepEqual(badStore.get().ok, true);
});
