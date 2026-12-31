"use strict";
/* tests/community-security-backend.test.cjs —— T058 安全回归（扩展侧）。全部 Mock：gh 走注入的假
 * execFile、HTTP 走注入的假 transport、GitHub 数据走注入的假 githubClient（d.githubClient），
 * 落盘走临时 dataPath；零真实网络、零真实 gh、零真实 GitHub 写入。
 * 覆盖（安全红线逐条）：
 *   1. 注册面：工具只注册在 view 实例上（ctx.views.register("community") 全插件恰一处），
 *      不在任何 Agent 可见注册面上（静态守卫＋行为守卫）。
 *   2. strictInput 全表：每个带键工具对非严格对象／多余键一律 invalid_input 且零请求零子进程。
 *   3. 子进程红线：execFile 调用点唯一且首参为解析出的 gh 路径（community-auth 的 createGhResolver，
 *      解析不到回字面量 gh）；用户内容（title/body）绝不进 argv／环境变量，
 *      只经 0600 临时文件；选项不含 shell/env；无 exec/execSync/spawn/shell:true。
 *   4. 凭据脱敏：回包、日志、落盘文件（preferences/drafts/cache）里没有 gho_/ghp_/github_pat_/
 *      Authorization 形态串；stderr 原文不透出。
 *   5. 草稿按身份隔离；草稿文件名无冒号（T059 hygiene 修复①回归）：恰 ^(new|issue_[1-9][0-9]{0,9})\.json$。
 *   6. internal 兜底不透出异常原文（修复②回归）；quick_issue set 限流失败整包透传 retryAt/retryText（修复④回归）。
 *   7. 写入防重复：在途闸 busy、unknown_outcome 先查再重试（commentVerify）、成功/失败/取消后闸释放。
 *   8. 全部 Mock 的自证守卫：扫描全部社区测试文件禁止真实网络／子进程 require 与真实调用形态；
 *      运行期钩住 Module._load 证明本套件全程零加载 https/http/child_process 等真实通道模块。
 * 变异判别力：见任务卡「变异自证」清单（每项对应本文件用例名）。 */

const nodeTest = require("node:test");
const assert = require("node:assert/strict");
/* 每用例限时（防「在途闸被去掉」类变异把挂起的假 execFile 用例变成无限等待：变异表现＝用例超时变红） */
const test = (name, fn) => nodeTest(name, { timeout: 20000 }, fn);
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const PLUGIN = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const SRC = path.join(__dirname, "..", "src", "community-view");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const ISSUES_ARG = "repos/ByteRax/zcode-token-usage-statusbar/issues";
const URL_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/";
/* 凭据形态全是伪造样例，只用于断言「绝不透出」，不是真实令牌。 */
const FAKE_TOKEN = "gho_FAKEtokenNotReal000000000000";
const TOKEN_LIKE = /gho_[A-Za-z0-9]+|ghp_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|authorization/i;

/* ---------- 夹具 ---------- */

function identityJson(login) {
  return JSON.stringify({ login, id: login === "alice" ? 1 : 2, avatar_url: "https://avatars.githubusercontent.com/u/1.png" });
}
/* 假 execFile：按脚本队列逐笔回放；记录 (cmd,args,opts) 与请求体文件内容与权限位。 */
function makeFakeGh(script) {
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
    const step = script[calls.length - 1] || script[script.length - 1] || {};
    setImmediate(() => cb(step.error || null, step.stdout == null ? "" : step.stdout, step.stderr == null ? "" : step.stderr));
  };
  fake.calls = calls;
  return fake;
}
/* 挂起式假 execFile：每笔挂起，用 pending[i].release(outcome) 放行。 */
function makeGatedGh() {
  const calls = [];
  const pending = [];
  const fake = (cmd, args, opts, cb) => {
    calls.push({ cmd, args: args.slice(), opts: Object.assign({}, opts) });
    pending.push({ release: (step) => setImmediate(() => cb(step.error || null, step.stdout == null ? "" : step.stdout, step.stderr == null ? "" : step.stderr)) });
  };
  fake.calls = calls;
  fake.pending = pending;
  return fake;
}
/* 假 transport：计数并断言用（真实网络零调用）。 */
function makeFakeTransport(responder) {
  const calls = [];
  const fake = (req) => {
    calls.push(req);
    return Promise.resolve((responder && responder(calls.length)) || { status: 200, headers: {}, body: Buffer.from("[]") });
  };
  fake.calls = calls;
  return fake;
}

function makeMount(deps) {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-sec-backend-"));
  const logLines = [];
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", path: PLUGIN, dataPath },
    log: { info: (line) => logLines.push(String(line)) },
    views: {
      register(id, def) {
        this.last = { id, def };
        this.calls = (this.calls || 0) + 1;
        return { dispose() {} };
      },
    },
  };
  const mount = createCommunityMount(ctx, Object.assign({
    now: () => 1767100000000,
    /* gh 路径解析器（community-auth 的 createGhResolver）的确定性注入：空 PATH＋stat 恒落空 →
     * 解析不到，子进程首参保持字面量 gh（③ 静态守卫与各行为用例的既有断言不变）。 */
    env: { PATH: "" },
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
  }, deps || {}));
  mount.activate();
  const tools = ctx.views.last.def.tools;
  const cleanup = () => fs.rmSync(dataPath, { recursive: true, force: true });
  return { ctx, mount, tools, logLines, dataPath, cleanup };
}

const FILES_WITH_GH = ["community-auth.cjs", "community-write.cjs", "community-upload.cjs"];
const ALL_COMMUNITY_CJS = [
  "community-auth.cjs", "community-write.cjs", "community-github.cjs",
  "community-cache.cjs", "community-preferences.cjs", "extension-community.cjs",
  "community-oauth.cjs", "community-local.cjs", "community-upload.cjs",   // T061：A09 指出的既有缺口补齐
];
/* 允许读环境变量的唯一例外：community-oauth 的 client_id 覆盖（ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID，
 * 20 位十六进制校验、非法回退常量）；其余模块一律零 process.env。 */
const OAUTH_ENV_KEY = "ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID";
const readPlugin = (name) => fs.readFileSync(path.join(PLUGIN, name), "utf8");

/* =====================================================================
 * ① 注册面：社区内容不流入 Agent（证据一：注册面）
 * ===================================================================== */

test("注册面：views.register(\"community\") 全插件恰一处、工具键全部 community_ 前缀、重复激活不重复注册；工具集不经任何其它 ctx 面暴露", () => {
  const { ctx, mount, tools, cleanup } = makeMount({});
  try {
    assert.equal(ctx.views.calls, 1, "激活恰注册一次");
    assert.equal(ctx.views.last.id, "community");
    mount.activate();
    assert.equal(ctx.views.calls, 1, "重复激活不重复注册");
    const names = Object.keys(tools);
    assert.ok(names.length >= 18, "工具面齐全");
    for (const name of names) assert.match(name, /^community_/);
    /* 注册 def 里 tools 只挂在 view 定义内；mount 返回对象不向外另开注册通道 */
    const src = readPlugin("extension-community.cjs");
    assert.equal((src.match(/ctx\.views\.register\(/g) || []).length, 1, "本模块恰一处 views.register");
    for (const banned of ["registerTool", "agentTools", "tools.register", "ctx.tools", "registerMcp", "mcpServers", "subagent", "registerAgent"]) {
      assert.ok(!src.includes(banned), `扩展挂载模块不得出现 ${banned}`);
    }
  } finally { cleanup(); }
});

test("静态守卫：插件全部 .cjs 中 views.register(\"community\") 恰一处且在挂载模块；其余视图注册不携带 community 工具", () => {
  const dir = PLUGIN;
  let total = 0;
  let holder = null;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".cjs"))) {
    const src = fs.readFileSync(path.join(dir, name), "utf8");
    const hits = (src.match(/views\.register\(\s*["']community["']/g) || []).length;
    if (hits > 0) { total += hits; holder = name; }
  }
  assert.equal(total, 1, "全插件恰一处 community 注册");
  assert.equal(holder, "extension-community.cjs");
  /* extension-main.cjs 是宿主入口（只读核对）：不得 require 工具集或按名调用社区工具 */
  const mainSrc = fs.readFileSync(path.join(dir, "extension-main.cjs"), "utf8");
  for (const tool of ["community_list", "community_comment", "community_topic", "community_login", "community_draft_set"]) {
    assert.ok(!mainSrc.includes(tool), `宿主入口不得引用 ${tool}（工具只在视图实例内）`);
  }
});

/* =====================================================================
 * ② strictInput 全表：严格对象与白名单键
 * ===================================================================== */

test("strictInput 全表：每个带键工具对 undefined／null／标量／数组／多余键一律 invalid_input，且零 gh 子进程、零 HTTP", async () => {
  const gh = makeFakeGh([]);
  const transport = makeFakeTransport(() => { throw new Error("被拒输入不得发起 HTTP"); });
  const { tools, cleanup } = makeMount({ execFile: gh, transport });
  try {
    const keyed = {
      community_ready: [{ ready: true, extra: 1 }],
      community_settings: [{ expectedRevision: 0, sidebarVisible: true, confirmed: true, extra: 1 }],
      community_list: [{ state: "all", extra: 1 }],
      community_detail: [{ issue: 1, extra: 1 }],
      community_comments: [{ issue: 1, extra: 1 }],
      community_activity: [{ limit: 5, extra: 1 }],
      community_search: [{ q: "x", extra: 1 }],
      community_login: [{ action: "check", confirmed: true, extra: 1 }],
      community_topic: [{ title: "T", confirmed: true, extra: 1 }],
      community_comment: [{ issue: 1, body: "b", confirmed: true, extra: 1 }],
      community_comment_verify: [{ issue: 1, body: "b", since: "2026-12-27T00:00:00.000Z", extra: 1 }],
      community_draft_get: [{ key: "new", extra: 1 }],
      community_draft_set: [{ key: "new", title: "", body: "", extra: 1 }],
      community_draft_drop: [{ key: "new", extra: 1 }],
      community_quick_issue: [{ action: "get", extra: 1 }],
      community_ticker_prefs: [{ action: "get", extra: 1 }],
      community_ui_prefs: [{ action: "get", extra: 1 }],
      community_reaction_list: [{ issue: 1, commentId: 2, extra: 1 }],
      community_reaction_add: [{ issue: 1, content: "+1", confirmed: true, extra: 1 }],
      community_reaction_drop: [{ reactionId: 1, confirmed: true, extra: 1 }],
      community_reaction: [{ issue: 1, content: "+1", confirmed: true, extra: 1 }],
    };
    /* T072 评论管理三工具（编辑／删除／单条核对）：注册面在 extension-community.cjs（并行 lead 冻结面），
     * 由 /tmp/t072/apply_lead_ext.py 落地——工具在场即纳入守卫（集成树上等强生效），缺席时跳过不红。 */
    keyed.community_comment_edit = [{ commentId: 1, body: "b", expectedBody: "s", confirmed: true, extra: 1 }];
    keyed.community_comment_delete = [{ commentId: 1, confirmed: true, extra: 1 }];
    keyed.community_comment_lookup = [{ commentId: 1, extra: 1 }];
    /* T061 OAuth 设备码工具：同为主控 lead 注册面（/tmp/t061/apply_lead_ext.py），缺席时跳过不红。 */
    keyed.community_oauth = [{ action: "status", extra: 1 }];
    for (const name of ["community_comment_edit", "community_comment_delete", "community_comment_lookup", "community_oauth"]) {
      if (!tools[name]) delete keyed[name];
    }
    const hostile = [undefined, null, "x", 42, [], [{}], true];
    for (const [name, extraKeyInput] of Object.entries(keyed)) {
      const run = tools[name].run;
      for (const input of hostile) {
        const reply = await run(input, { view: {} });
        assert.deepEqual(reply, { ok: false, error: "invalid_input" }, `${name} 输入 ${JSON.stringify(input)}`);
      }
      const extra = await run(extraKeyInput[0], { view: {} });
      assert.equal(extra.ok, false, `${name} 多余键被拒`);
      assert.equal(extra.error, "invalid_input", `${name} 多余键错误码`);
    }
    assert.equal(gh.calls.length, 0, "全表零子进程");
    assert.equal(transport.calls.length, 0, "全表零 HTTP");
  } finally { cleanup(); }
});

test("数值与枚举矩阵：帖号／分页／每页数／排序／搜索词越界一律 invalid_input 零请求；恰边界放行", async () => {
  const transport = makeFakeTransport(() => { throw new Error("越界输入不得发起 HTTP"); });
  const client = {
    async getTopic(input) {
      assert.ok(Number.isInteger(input.issue) && input.issue >= 1, "客户端只收到经校验的整数帖号");
      return { ok: true, status: 200, topic: { number: input.issue, title: "T", state: "open", kind: "issue", locked: false, body: "", createdAt: "", updatedAt: "" }, links: null };
    },
    async searchIssues(input) {
      assert.equal(typeof input.q, "string", "客户端只收到字符串搜索词");
      return { ok: true, status: 200, items: [], page: input.page || 1, perPage: input.perPage || 50, totalCount: 0, incompleteResults: false };
    },
  };
  const { tools, cleanup } = makeMount({ execFile: makeFakeGh([]), transport, githubClient: client });
  const call = { view: {} };
  try {
    for (const bad of [0, -1, 1.5, "3", 2147483648, NaN, Infinity, null]) {
      assert.equal((await tools.community_detail.run({ issue: bad }, call)).error, "invalid_input", `issue=${String(bad)}`);
    }
    for (const bad of ["2", 0, 501, 1.5]) {
      assert.equal((await tools.community_list.run({ page: bad }, call)).error, "invalid_input", `page=${String(bad)}`);
    }
    for (const bad of [7, 33, "50", 25.5]) {
      assert.equal((await tools.community_comments.run({ issue: 1, perPage: bad }, call)).error, "invalid_input", `perPage=${String(bad)}`);
    }
    for (const bad of ["hot", "NEW", 2]) {
      assert.equal((await tools.community_list.run({ sort: bad }, call)).error, "invalid_input", `sort=${String(bad)}`);
    }
    for (const q of ["repo:a", "x repo:y", "REPO:z", "a\tb", "a\nb", " ".repeat(257)]) {
      const reply = await tools.community_search.run({ q }, call);
      assert.equal(reply.error, "invalid_input", `搜索词 ${JSON.stringify(q).slice(0, 20)} 必须拒绝（repo: 限定符／控制字符／超长）`);
    }
    /* 恰边界放行：合法搜索词与帖号打到注入的假客户端（仍零 transport——数据面被整体替换） */
    assert.equal((await tools.community_search.run({ q: "hello world" }, call)).ok, true);
    assert.equal((await tools.community_detail.run({ issue: 2147483647 }, call)).ok, true);
    assert.equal(transport.calls.length, 0, "注入 githubClient 后零 HTTP 路径");
  } finally { cleanup(); }
});

/* =====================================================================
 * ③ 子进程红线（证据二：子进程链）
 * ===================================================================== */

test("子进程静态守卫：execFile 调用点唯一且首参字面量 gh；无 exec/execSync/spawn/shell/env/动态执行", () => {
  for (const name of ALL_COMMUNITY_CJS) {
    const src = readPlugin(name);
    for (const banned of ["execSync", "spawn(", "shell: true", "shell:true", "eval(", "new Function(", "--show-token"]) {
      assert.ok(!src.includes(banned), `${name} 不得出现 ${banned}`);
    }
    if (name === "community-oauth.cjs") {
      /* T061 唯一环境读取例外：process.env 只出现在 client_id 覆盖的访问器行内（用户解锁口径），
       * 覆盖值必须过 20 位十六进制校验；其余任何模块零 process.env。 */
      const envLines = src.split("\n").filter((line) => line.includes("process.env"));
      assert.ok(envLines.length === 1 && envLines[0].includes(OAUTH_ENV_KEY), "oauth 的 env 读取仅限 client_id 覆盖一行");
      assert.ok(src.includes(OAUTH_ENV_KEY) && src.includes("/^[0-9a-f]{20}$/"), "client_id 覆盖带形状校验");
    } else {
      assert.ok(!src.includes("process.env"), `${name} 不得出现 process.env`);
    }
    /* child_process.exec 只会以命令字符串首参出现；RegExp#exec(变量) 是合法用法，不误伤 */
    assert.ok(!/\bexec\s*\(\s*["']/.test(src), `${name} 不得以 exec(<命令串>) 走 shell`);
  }
  for (const name of FILES_WITH_GH) {
    const src = readPlugin(name);
    const sites = src.match(/execFile\s*\(/g) || [];
    /* community-auth 本轮新增读链令牌通道：恰两处调用点（gh api user 身份探测＋gh auth token
     * 读令牌），其余 gh 文件仍唯一；首参＝解析出的 gh 路径（ghBin——community-auth 的
     * createGhResolver：env 覆盖 → PATH → 常见安装位置，解析不到回字面量 gh，仍不经 shell）。 */
    const expected = name === "community-auth.cjs" ? 2 : 1;
    assert.equal(sites.length, expected, `${name} execFile 调用点数`);
    assert.match(src, /execFile\s*\(\s*ghBin/, `${name} 子进程首参恒为解析出的 gh 路径（ghBin）`);
    const childRequire = (src.match(/require\(\s*["']node:child_process["']\s*\)/g) || []).length;
    assert.equal(childRequire, 1, `${name} child_process 只为 execFile 引入一次`);
  }
  for (const name of ALL_COMMUNITY_CJS.filter((n) => !FILES_WITH_GH.includes(n))) {
    assert.ok(!readPlugin(name).includes("child_process"), `${name} 不接触子进程模块`);
  }
  const github = readPlugin("community-github.cjs");
  assert.equal((github.match(/require\(\s*["']node:https["']\s*\)/g) || []).length, 1, "HTTP 模块只在缺省 transport 内引入一次");
  assert.ok(!github.includes("require(\"node:http\")") && !github.includes("fetch("), "只经 node:https，无其它网络通道");
});

test("评论正文／标题绝不进 argv 与环境变量：参数逐字、请求体只经 0600 临时文件、选项键白名单", async () => {
  const hostileTitle = "标题; rm -rf / #";
  /* T070/A3 后：令牌形态串（gh[pousr]_＋8 位以上词字符）会命中后端第二道敏感串闸被拒绝
   * （专项用例在 community-write.test.cjs），本用例关注 argv 泄露面——改用 ghx_ 形态的
   * 等长占位（'x' 不在 gh[pousr]_ 前缀集内，不触闸，泄漏断言语义不变）。 */
  const secretFragment = "ghx_FAKEtokenNotReal000000000000";
  const hostileBody = "正文\n$(gh auth token)\n`id` --input; " + secretFragment;
  const gh = makeFakeGh([
    { stdout: identityJson("alice") },
    { stdout: JSON.stringify({ number: 7, html_url: URL_PREFIX + "7" }) },
    { stdout: JSON.stringify({ id: 9, html_url: URL_PREFIX + "5#issuecomment-9" }) },
  ]);
  const { tools, cleanup } = makeMount({ execFile: gh });
  const call = { view: {} };
  try {
    assert.equal((await tools.community_login.run({ action: "connect", confirmed: true }, call)).ok, true);
    const topic = await tools.community_topic.run({ title: hostileTitle, body: hostileBody, confirmed: true }, call);
    assert.equal(topic.ok, true);
    const comment = await tools.community_comment.run({ issue: 5, body: hostileBody, confirmed: true }, call);
    assert.equal(comment.ok, true);
    assert.equal(gh.calls.length, 3);
    for (const c of gh.calls.slice(1)) {
      assert.equal(c.cmd, "gh");
      const joined = c.args.join("\u0000");
      assert.ok(!joined.includes(hostileTitle), "标题不进 argv");
      assert.ok(!joined.includes(hostileBody) && !joined.includes("rm -rf") && !joined.includes(secretFragment), "正文与其片段不进 argv");
      assert.deepEqual(Object.keys(c.opts).sort(), ["encoding", "maxBuffer", "timeout", "windowsHide"], "选项恰四键——无 shell 无 env");
      /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
      if (process.platform !== "win32") assert.equal(c.fileMode, 0o600, "请求体文件 0600");
    }
    assert.deepEqual(gh.calls[1].bodyJson, { title: "[Feedback] " + hostileTitle.trim(), body: hostileBody }, "话题请求体恰 {title, body}（标题带 T070 分类前缀）");
    assert.deepEqual(gh.calls[2].bodyJson, { body: hostileBody.trim() }, "评论请求体恰 {body}");
    assert.deepEqual(gh.calls[2].args.slice(0, 5), ["api", ISSUES_ARG + "/5/comments", "-X", "POST", "--input"], "评论 argv 逐字（issue 只以整数进路径段）");
  } finally { cleanup(); }
});

/* =====================================================================
 * ④ 凭据脱敏：回包／日志／落盘
 * ===================================================================== */

test("凭据脱敏：登录回包只有 login/id/avatarUrl；带凭证形态的 stderr 绝不进回包与日志；落盘文件扫描零凭据形态", async () => {
  const gh = makeFakeGh([
    { stdout: identityJson("alice") },
    { error: Object.assign(new Error("injected"), { code: 1 }), stderr: "fatal: could not read Password for 'https://" + FAKE_TOKEN + "@github.com': ghp_" + FAKE_TOKEN },
    { stdout: identityJson("alice") },
  ]);
  const { tools, logLines, dataPath, cleanup } = makeMount({ execFile: gh });
  const call = { view: {} };
  try {
    const ok = await tools.community_login.run({ action: "connect", confirmed: true }, call);
    assert.equal(ok.ok, true);
    const replyText = JSON.stringify(ok);
    assert.ok(!TOKEN_LIKE.test(replyText), "登录回包无凭证形态：" + replyText.slice(0, 120));
    assert.deepEqual(Object.keys(ok.identity || {}).sort(), ["avatarUrl", "id", "login"], "身份三元组恰三键");
    const bad = await tools.community_login.run({ action: "connect", confirmed: true }, call);
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "not_logged_in");
    const badText = JSON.stringify(bad) + "\n" + logLines.join("\n");
    assert.ok(!TOKEN_LIKE.test(badText), "失败回包与日志无凭证形态");
    assert.ok(!badText.includes("could not read Password"), "stderr 原文不透出");
    /* 落盘面（preferences/drafts/cache）全扫描：零凭证形态、无 Authorization 头残留 */
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });
    await tools.community_draft_set.run({ key: "issue:5", title: "t", body: "b" }, call);
    await tools.community_list.run({}, call).then(() => {}, () => {});
    const files = walk(dataPath);
    assert.ok(files.length >= 1, "夹具确有落盘");
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      assert.ok(!TOKEN_LIKE.test(text), `${file} 无凭证形态`);
    }
  } finally { cleanup(); }
});

/* =====================================================================
 * ⑤ 草稿按身份隔离＋文件名去冒号（修复①回归）
 * ===================================================================== */

test("草稿隔离与文件名卫生：文件名恰 ^(new|issue_[1-9][0-9]{0,9})\\.json$ 且绝不含冒号；账号切换不串草稿、退出后草稿不丢、非法键拒且零写盘", async () => {
  const gh = makeFakeGh([
    { stdout: identityJson("alice") },
    { stdout: identityJson("bob") },
    { stdout: identityJson("alice") },
  ]);
  const { tools, dataPath, cleanup } = makeMount({ execFile: gh });
  const call = { view: {} };
  const draftNamesOk = (identityDir) => {
    const dir = path.join(dataPath, "community", "drafts", identityDir);
    const names = fs.readdirSync(dir);
    assert.ok(names.length >= 1, identityDir + " 应有草稿文件");
    for (const name of names) {
      assert.match(name, /^(new|issue_[1-9][0-9]{0,9})\.json$/, `文件名 ${name} 必须过白名单`);
      assert.ok(!name.includes(":"), `文件名 ${name} 不得含冒号（NTFS 数据流分隔符）`);
    }
  };
  try {
    assert.equal((await tools.community_login.run({ action: "connect", confirmed: true }, call)).ok, true);
    assert.equal((await tools.community_draft_set.run({ key: "issue:5", title: "甲", body: "alice 的草稿" }, call)).ok, true);
    assert.equal((await tools.community_draft_set.run({ key: "new", title: "新帖", body: "alice 的新帖草稿" }, call)).ok, true);
    draftNamesOk("user_alice");
    assert.equal(fs.existsSync(path.join(dataPath, "community", "drafts", "user:alice")), false, "目录名同样无冒号");

    await tools.community_login.run({ action: "disconnect", confirmed: true }, call);
    assert.deepEqual(await tools.community_draft_get.run({ key: "issue:5" }, call), { ok: true, draft: null }, "游客不可见 alice 草稿");
    assert.equal((await tools.community_login.run({ action: "connect", confirmed: true }, call)).identityKey, "user:bob");
    assert.deepEqual(await tools.community_draft_get.run({ key: "issue:5" }, call), { ok: true, draft: null }, "bob 不可见 alice 草稿");
    assert.equal((await tools.community_login.run({ action: "connect", confirmed: true }, call)).identityKey, "user:alice");
    assert.equal((await tools.community_draft_get.run({ key: "issue:5" }, call)).draft.body, "alice 的草稿", "回到 alice 草稿还在（退出登录不丢不串）");

    const before = fs.readdirSync(path.join(dataPath, "community", "drafts", "user_alice")).length;
    for (const bad of ["issue:0", "issue:01", "issue:-1", "issue:1.5", "issue:1/2", "issue:1:2", "issue:12345678901", "../new", "new\n", "NEW"]) {
      assert.equal((await tools.community_draft_set.run({ key: bad, title: "t", body: "b" }, call)).error, "invalid_input", `非法键 ${JSON.stringify(bad)}`);
    }
    assert.equal(fs.readdirSync(path.join(dataPath, "community", "drafts", "user_alice")).length, before, "非法键零写盘");
    draftNamesOk("user_alice");
  } finally { cleanup(); }
});

/* =====================================================================
 * ⑥ internal 兜底（修复②回归）＋ quick_issue 限流透传（修复④回归）
 * ===================================================================== */

test("internal 兜底不透出异常原文：含路径与凭证形态的异常只回安全字符 detail（≤60，[A-Za-z0-9_.-]）", async () => {
  const leak = () => {
    const e = new Error("EACCES: permission denied, open /Users/hmey/.config/gh/hosts.yml token " + FAKE_TOKEN);
    return e;
  };
  const poison = { get kind() { throw leak(); } };
  const mountA = makeMount({ execFile: makeFakeGh([]), githubClient: { async getTopic() { return { ok: true, status: 200, topic: poison, links: null }; } } });
  try {
    const reply = await mountA.tools.community_quick_issue.run({ action: "set", issue: 5, confirmed: true }, { view: {} });
    assert.equal(reply.ok, false);
    assert.equal(reply.error, "internal");
    const text = JSON.stringify(reply);
    assert.ok(!text.includes("/Users/"), "回包不含路径片段");
    assert.ok(!TOKEN_LIKE.test(text), "回包不含凭证形态");
    assert.equal(reply.detail, "Error", "无 code 的异常只留错误名");
    assert.match(reply.detail, /^[A-Za-z0-9_.-]{0,60}$/);
  } finally { mountA.cleanup(); }

  const coded = { get kind() { throw Object.assign(new Error("boom /Users/x/y"), { code: "EACCES" }); } };
  const mountB = makeMount({ execFile: makeFakeGh([]), githubClient: { async getTopic() { return { ok: true, status: 200, topic: coded, links: null }; } } });
  try {
    const reply = await mountB.tools.community_quick_issue.run({ action: "set", issue: 6, confirmed: true }, { view: {} });
    assert.deepEqual(reply, { ok: false, error: "internal", detail: "EACCES" }, "有 code 的异常只留错误码");
  } finally { mountB.cleanup(); }
});

test("quick_issue set 限流失败整包透传：retryAt（ISO）与 retryText（zh/en）与列表/详情同口径（修复④回归）", async () => {
  const nowMs = 1767100000000;
  const resetIso = new Date(nowMs + 60000).toISOString();
  const limited = makeMount({
    now: () => nowMs,
    execFile: makeFakeGh([]),
    githubClient: { async getTopic() { return { ok: false, error: "rate_limited", status: 403, resetAt: resetIso }; } },
  });
  try {
    const reply = await limited.tools.community_quick_issue.run({ action: "set", issue: 5, confirmed: true }, { view: {} });
    assert.equal(reply.ok, false);
    assert.equal(reply.error, "rate_limited");
    assert.equal(reply.kind, "limited");
    assert.equal(reply.retryable, true);
    assert.equal(reply.retryAt, resetIso, "修复④：限流回包带 retryAt（缺失即本用例红）");
    assert.equal(typeof reply.retryText.zh, "string");
    assert.equal(typeof reply.retryText.en, "string");
    assert.ok(reply.retryText.zh.includes("恢复"), "retryText.zh 是恢复文案");
  } finally { limited.cleanup(); }

  const offline = makeMount({
    now: () => nowMs,
    execFile: makeFakeGh([]),
    githubClient: { async getTopic() { return { ok: false, error: "network" }; } },
  });
  try {
    const reply = await offline.tools.community_quick_issue.run({ action: "set", issue: 5, confirmed: true }, { view: {} });
    assert.equal(reply.kind, "offline");
    assert.equal(reply.retryText.zh, "网络不可用，稍后重试", "断网回包带固定文案");
  } finally { offline.cleanup(); }
});

/* =====================================================================
 * ⑦ 写入防重复：在途闸、unknown_outcome 先查再重试、闸释放
 * ===================================================================== */

test("写入防重复：评论在途时第二笔评论与 Reaction 一律 busy 零新调用；unknown_outcome 先查再重试；成功／失败后闸释放", async () => {
  const gated = makeGatedGh();
  let nowMs = 1767100000000;
  const { tools, cleanup } = makeMount({ execFile: gated, now: () => nowMs });
  const call = { view: {} };
  try {
    /* 第一笔：gh api user（登录），第二笔：评论 POST 挂起。execFile 在 run() 内同步登记 pending。 */
    const login = tools.community_login.run({ action: "connect", confirmed: true }, call);
    assert.equal(gated.calls.length, 1, "登录探测已同步发起");
    gated.pending[0].release({ stdout: identityJson("alice") });
    assert.equal((await login).ok, true);
    const first = tools.community_comment.run({ issue: 5, body: "只有一笔", confirmed: true }, call);
    await new Promise((r) => setImmediate(r));
    assert.equal(gated.calls.length, 2, "评论已同步发起");
    /* 先断言调用计数（在途闸被变异去掉时会立即变红），再等第二笔回包（busy 即时结算，不挂起） */
    const second = tools.community_comment.run({ issue: 5, body: "重复提交", confirmed: true }, call);
    await new Promise((r) => setImmediate(r));
    assert.equal(gated.calls.length, 2, "busy 零新调用（在途闸在，第二笔零 execFile）");
    assert.deepEqual(await second, { ok: false, error: "busy", draft: { issue: 5, body: "重复提交" } }, "连点第二笔 busy");
    assert.equal((await tools.community_reaction.run({ issue: 5, content: "+1", confirmed: true }, call)).error, "busy", "Reaction 共用在途闸");

    gated.pending[1].release({ error: Object.assign(new Error("injected"), { killed: true, signal: "SIGTERM" }) });
    assert.equal((await first).error, "unknown_outcome", "超时 kill：结果未知");
    /* 先查再重试（commentVerify，只读不占写闸）：查到已发出（读入口先经 autoConnect——已连接即
     * 立即收口，但让出微任务，核对调用在一拍 settle 后才同步发起） */
    const since = new Date(1767100000000 - 3600000).toISOString();
    const verify = tools.community_comment_verify.run({ issue: 5, body: "只有一笔", since }, call);
    await new Promise((r) => setImmediate(r));
    gated.pending[2].release({ stdout: JSON.stringify([{ id: 9, user: { login: "alice" }, body: "只有一笔", created_at: since, html_url: URL_PREFIX + "5#issuecomment-9" }]) });
    const verdict = await verify;
    assert.equal(verdict.ok, true);
    assert.equal(verdict.posted, true, "核对：确实已发出（页面据此不得重发）");
    /* 闸已释放：新评论可再次发起，失败同样释放 */
    const third = tools.community_comment.run({ issue: 5, body: "第二笔", confirmed: true }, call);
    await new Promise((r) => setImmediate(r));
    assert.equal(gated.calls.length, 4, "闸释放后新调用成立");
    gated.pending[3].release({ error: Object.assign(new Error("injected"), { code: 1 }), stderr: "API rate limit exceeded" });
    assert.equal((await third).error, "rate_limited", "失败释放闸");
    /* rate_limited 回喂闸门（noteLimited）：在途闸已清（status.inFlight=false），限流窗过后可再写 */
    assert.equal((await tools.community_status.run({}, call)).inFlight, false, "失败后在途闸已清");
    nowMs += 61 * 1000;   // 越过缺省限流窗
    const reactionCall = tools.community_reaction.run({ issue: 5, content: "heart", confirmed: true }, call);
    await new Promise((r) => setImmediate(r));
    assert.equal(gated.calls.length, 5, "限流窗过后写入恢复");
    gated.pending[4].release({ stdout: JSON.stringify({ id: 601, content: "heart" }) });
    assert.equal((await reactionCall).ok, true, "限流窗过后 Reaction 可发");
  } finally { cleanup(); }
});

/* =====================================================================
 * ⑧ 全部 Mock 的自证守卫
 * ===================================================================== */

test("Mock 守卫（静态）：全部社区测试文件零真实网络通道 require 与零 gh／外联命令调用", () => {
  const dir = path.join(__dirname);
  const files = fs.readdirSync(dir).filter((n) => /^(community-.*|extension-community.*)\.test\.cjs$/.test(n));
  assert.ok(files.includes("community-security-backend.test.cjs") && files.includes("community-security-regression.test.cjs"), "守卫覆盖含本任务两个新套件");
  /* require 前如有引号，说明是既有测试里「禁用词清单」的字面量（如 'require("http")'），不算真实引用。
   * child_process 的既有合法用法只有本地只读 `git show HEAD:<path>`（T017 冻结夹具，零网络零 gh）；
   * 红线针对的是真实 gh 调用与网络命令，单独禁命令形态。 */
  const requireBan = /(^|[^'"`\w])require\s*\(\s*["'](node:)?(http|https|http2|net|tls|dns|cluster)["']\s*\)/;
  const callBanHttps = /(^|[^'"`\w])https?\s*\.\s*(request|get)\s*\(/;
  const callBanFetch = /(^|[^'"`\w])fetch\s*\(/;
  const ghCmdBan = /(execFile|execFileSync|exec|execSync|spawn|spawnSync)\s*\(\s*["'](gh|curl|wget|ssh|nc|ncat|telnet|ftp)["']/;
  for (const name of files) {
    const src = fs.readFileSync(path.join(dir, name), "utf8");
    assert.ok(!requireBan.test(src), `${name} 不得 require 真实网络模块`);
    assert.ok(!callBanHttps.test(src), `${name} 不得直接调用 http(s) 客户端`);
    assert.ok(!callBanFetch.test(src), `${name} 不得直接调用 fetch`);
    assert.ok(!ghCmdBan.test(src), `${name} 不得真实调用 gh／网络命令（gh 只能经注入的假 execFile）`);
  }
});

test("Mock 守卫（运行期）：本套件全程零加载 https/http/child_process 等真实通道模块（Module._load 钩子证明）", async () => {
  const banned = new Set(["http", "https", "http2", "net", "tls", "dns", "child_process", "cluster"]);
  const normalize = (request) => String(request).replace(/^node:/, "");
  const already = new Set(Object.keys(require.cache).map((f) => path.basename(f, ".js")));
  const seen = new Set();
  const origLoad = Module._load;
  let hits = [];
  Module._load = function (request, parent, isMain) {
    const bare = normalize(request);
    if (banned.has(bare) && !already.has(bare) && !seen.has(bare)) {
      seen.add(bare);
      hits.push(bare + " @ " + (parent && parent.filename ? path.basename(parent.filename) : "?"));
    }
    return origLoad.call(Module, request, parent, isMain);
  };
  try {
    /* 真实通道只能从缺省路径进入：显式注入假 transport 的客户端不会 require node:https；
     * 显式注入假 execFile 的服务不会 require node:child_process。全流程走一遍。 */
    const transport = makeFakeTransport(() => ({ status: 200, headers: {}, body: Buffer.from("[]") }));
    const gh = makeFakeGh([{ stdout: identityJson("alice") }]);
    const run = makeMount({ execFile: gh, transport });
    try {
      const call = { view: {} };
      await run.tools.community_login.run({ action: "connect", confirmed: true }, call);
      await run.tools.community_list.run({}, call);
      await run.tools.community_detail.run({ issue: 3 }, call);
      await run.tools.community_comment_verify.run({ issue: 3, body: "x", since: new Date(1767100000000 - 1000).toISOString() }, call);
      await run.tools.community_draft_set.run({ key: "new", title: "t", body: "b" }, call);
    } finally { run.cleanup(); }
    const direct = require(path.join(PLUGIN, "community-github.cjs"));
    const client = direct.createGithubClient({ transport, now: () => 1767100000000 });
    await client.listIssues({ page: 1, perPage: 25 });
    const writer = require(path.join(PLUGIN, "community-write.cjs")).createCommunityWriter({
      auth: { status: () => ({ state: "connected", identity: { login: "a", id: 1, avatarUrl: null } }) },
      execFile: (cmd, args, opts, cb) => setImmediate(() => cb(null, "", "")),
    });
    await writer.listReactions({ issue: 1 });
    const authSvc = require(path.join(PLUGIN, "community-auth.cjs")).createCommunityAuth({
      execFile: (cmd, args, opts, cb) => setImmediate(() => cb(null, identityJson("a"), "")),
    });
    await authSvc.check();
  } finally {
    Module._load = origLoad;
  }
  assert.deepEqual(hits, [], "全程零真实通道模块加载" + (hits.length ? "：" + hits.join(", ") : ""));
});
