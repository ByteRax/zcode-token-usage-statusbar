"use strict";
// R2 改名工程 A 阶段（2027-01-01）回归：仓库将由 ByteRax/zcode-token-usage-statusbar 原地改名
// ByteRax/RaxBox（owner 与仓库 ID 不变）。本文件锁定三件事：
// ① 历史链接只读双名精确解析——读链响应归一（normalizeComment 的 htmlUrl、isRepoUrl、
//    pullEntryMeta.sameRepo、listRecentComments 的 issue_url 提帖号）同时精确接受旧名与新名，
//    拒绝相似 owner（ByteRaxx／byterax 小写变体）、相似仓名、路径前缀混淆、%2F/%5C 编码分隔符、
//    反斜杠、凭据 URL、非 github.com 主机、http 降级；
// ② 写端点不变性锁——A 阶段 gh api 端点参数与响应回执核对恒为旧名常量（REPO_ISSUES_ARG／
//    ISSUE_URL_PREFIX），写链「新名」只出现在只读解析常量（ISSUE_URL_PREFIX_ALT）与注释；
// ③ 写响应变名 → 待确认（unknown_outcome）与话题链读回（verifyTopicPosted）——超时／回执不可读／
//    响应 html_url 与期望端点不一致一律「先查再重试」，读回为只读 gh 调用、绝不自动重发。
// 全部经注入的假 execFile／假 transport 运行（绝不真调 gh、绝不发真实 GitHub 读写）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const GH_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(GH_PATH);
const WRITE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-write.cjs");
const writeMod = require(WRITE_PATH);
const { createCommunityWriter, matchPostedTopic } = writeMod;

const OWNER = "ByteRax";
const NAME_OLD = "zcode-token-usage-statusbar";
const NAME_NEW = "RaxBox";
const SLUG_OLD = OWNER + "/" + NAME_OLD;
const SLUG_NEW = OWNER + "/" + NAME_NEW;
const ISSUES_ARG = "repos/" + SLUG_OLD + "/issues";
const URL_PREFIX_OLD = "https://github.com/" + SLUG_OLD + "/issues/";
const URL_PREFIX_NEW = "https://github.com/" + SLUG_NEW + "/issues/";
const NOW_MS = Date.UTC(2027, 0, 1, 12, 0, 0);   // 2027-01-01T12:00:00Z（verify 的假时钟）
const HOUR = 60 * 60 * 1000;

// 连接态桩（writer 只读 auth.status()；identity 供读回核对的作者匹配）。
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

// 假 execFile：记录 (cmd, args, opts)，按 responder 回放结果。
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

// 挂起式假 execFile：首笔回调挂起（建模读回在途），pending[i].release(outcome) 释放。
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

function makeWriter(fake, extra) {
  return createCommunityWriter(Object.assign({ auth: authStub("connected"), execFile: fake, now: () => NOW_MS }, extra || {}));
}

/* =====================================================================
 * ① 读链响应归一：htmlUrl / isRepoUrl / sameRepo 双名精确解析
 * ===================================================================== */

test("双名正例（github.com 内两主机名）：normalizeComment.htmlUrl 旧名与新名都保留", () => {
  for (const slug of [SLUG_OLD, SLUG_NEW]) {
    const url = "https://github.com/" + slug + "/issues/12#issuecomment-88";
    const out = gh.normalizeComment({ id: 88, user: { login: "octocat" }, body: "hi", html_url: url });
    assert.equal(out.htmlUrl, url, "保留本仓评论链接 slug=" + slug);
  }
});

test("normalizeComment.htmlUrl 反例矩阵：相似 owner／相似仓名／他仓／仿冒主机／http／凭据 URL／%2F 编码／反斜杠 → null", () => {
  for (const url of [
    "https://github.com/byterax/RaxBox/issues/1#issuecomment-1",            // owner 小写变体
    "https://github.com/ByteRaxx/RaxBox/issues/1#issuecomment-1",           // 相似 owner（多 x）
    "https://github.com/ByteRax/raxbox/issues/1#issuecomment-1",            // 新名小写变体
    "https://github.com/ByteRax/RaxBoxx/issues/1#issuecomment-1",           // 相似仓名
    "https://github.com/ByteRax/other-repo/issues/1#issuecomment-1",        // 他仓
    "https://evil.example/ByteRax/RaxBox/issues/1#issuecomment-1",          // 非 github.com 主机
    "http://github.com/ByteRax/RaxBox/issues/1#issuecomment-1",             // http 降级
    "https://user:pw@github.com/ByteRax/RaxBox/issues/1#issuecomment-1",    // 凭据 URL
    "https://github.com/ByteRax%2FRaxBox/issues/1#issuecomment-1",          // %2F 编码分隔符
    "https://github.com\\ByteRax/RaxBox/issues/1#issuecomment-1",           // 反斜杠
    "https://github.com/ByteRax/RaxBox\\issues/1#issuecomment-1",           // 路径内反斜杠
    null, undefined, 42, "",
  ]) {
    const out = gh.normalizeComment({ id: 88, user: { login: "octocat" }, body: "hi", html_url: url });
    assert.equal(out.htmlUrl, null, "白名单外 html_url 置 null: " + String(url));
  }
});

test("isRepoUrl 双名正例：旧名 issues 页与新名 pull 文件页都通过（大小写敏感、协议钉死）", () => {
  assert.equal(gh.isRepoUrl("https://github.com/" + SLUG_OLD + "/issues/1"), true, "旧名 issues/1");
  assert.equal(gh.isRepoUrl("https://github.com/" + SLUG_NEW + "/pull/9/files"), true, "新名 pull/9/files");
  assert.equal(gh.isRepoUrl("https://github.com/" + SLUG_NEW + "/issues/3#comments"), true, "新名锚点");
});

test("isRepoUrl 反例矩阵（≥8 类）：相似 owner／小写变体／相似仓名／编码分隔符 %2F %5C／反斜杠／凭据 URL／非 github 主机／http／点段穿越 → false", () => {
  for (const url of [
    "https://github.com/byterax/" + NAME_NEW + "/issues/1",                 // owner 小写
    "https://github.com/ByteRaxx/" + NAME_NEW + "/issues/1",                // 相似 owner
    "https://github.com/" + OWNER + "/raxbox/issues/1",                     // name 小写
    "https://github.com/" + OWNER + "/RaxBox-evil/issues/1",                // 相似仓名（前缀混淆）
    "https://github.com/ByteRax%2FRaxBox/issues/1",                         // %2F 编码分隔符
    "https://github.com%5CByteRax/RaxBox/issues/1",                         // %5C 编码分隔符
    "https://github.com/" + OWNER + "/" + NAME_NEW + "\\../issues/1",       // 反斜杠
    "https://user:pw@github.com/" + SLUG_NEW + "/issues/1",                 // 凭据 URL
    "https://evil.example/" + SLUG_NEW + "/issues/1",                       // 非 github.com 主机
    "http://github.com/" + SLUG_NEW + "/issues/1",                          // http 降级
    "https://github.com/" + SLUG_NEW + "/../other/issues/1",                // 点段穿越
    "https://github.com/" + SLUG_OLD + "/blob/main/%2e%2e/secret",          // 百分号编码点段
    "https://github.com/" + SLUG_NEW + "/issues/1 extra",                   // 空白
  ]) {
    assert.equal(gh.isRepoUrl(url), false, "白名单外: " + url);
  }
});

test("repoSlugMatches 仓库全名精确双名：恰两名为 true，其余（相似 owner／大小写变体／非串）一律 false", () => {
  assert.equal(gh.repoSlugMatches(SLUG_OLD), true);
  assert.equal(gh.repoSlugMatches(SLUG_NEW), true);
  for (const slug of [
    "byterax/" + NAME_NEW, OWNER + "x/" + NAME_NEW, OWNER + "/" + NAME_NEW.toLowerCase(),
    OWNER + "/RaxBoxx", OWNER + "/other-repo", "ByteRax", "", null, undefined, 42,
  ]) {
    assert.equal(gh.repoSlugMatches(slug), false, "拒绝: " + String(slug));
  }
});

test("pullEntryMeta.sameRepo 双名判定：两侧同为旧名／同为新名／混合双名 → true；他仓或相似 owner → false（跨仓降级）", () => {
  const entryOf = (base, head) => gh.pullEntryMeta({ base: { repo: { full_name: base } }, head: { repo: { full_name: head } } }, null);
  assert.equal(entryOf(SLUG_OLD, SLUG_OLD).sameRepo, true, "同旧名");
  assert.equal(entryOf(SLUG_NEW, SLUG_NEW).sameRepo, true, "同新名");
  assert.equal(entryOf(SLUG_OLD, SLUG_NEW).sameRepo, true, "双名混合仍是本仓");
  assert.equal(entryOf(SLUG_NEW, SLUG_OLD).sameRepo, true, "双名混合（反向）");
  assert.equal(entryOf(SLUG_NEW, "other/repo").sameRepo, false, "head 他仓");
  assert.equal(entryOf("byterax/" + NAME_NEW, SLUG_NEW).sameRepo, false, "base owner 小写");
  assert.equal(entryOf(null, SLUG_NEW).sameRepo, false, "base 缺失");
});

/* =====================================================================
 * ② 读链 issue_url 提帖号（listRecentComments 集成，假 transport）
 * ===================================================================== */

test("listRecentComments：改名后响应里 issue_url 反映新名——提帖号双名都认；他仓 issue_url → issueNumber:null", async () => {
  const apiPrefixOld = "https://api.github.com/repos/" + SLUG_OLD + "/issues/";
  const apiPrefixNew = "https://api.github.com/repos/" + SLUG_NEW + "/issues/";
  const rows = [
    { id: 1, user: { login: "a" }, body: "旧名", html_url: URL_PREFIX_OLD + "10#issuecomment-1", issue_url: apiPrefixOld + "10" },
    { id: 2, user: { login: "b" }, body: "新名", html_url: URL_PREFIX_NEW + "20#issuecomment-2", issue_url: apiPrefixNew + "20" },
    { id: 3, user: { login: "c" }, body: "他仓", html_url: null, issue_url: "https://api.github.com/repos/other/repo/issues/30" },
    { id: 4, user: { login: "d" }, body: "相似 owner", html_url: null, issue_url: "https://api.github.com/repos/ByteRaxx/" + NAME_NEW + "/issues/40" },
    { id: 5, user: { login: "e" }, body: "编码", html_url: null, issue_url: "https://api.github.com/repos/ByteRax%2FRaxBox/issues/50" },
  ];
  const paths = [];
  const transport = (req) => {
    paths.push(req.path);
    return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(rows)) });
  };
  const client = gh.createGithubClient({ transport: transport });
  const out = await client.listRecentComments({ perPage: 30 });
  assert.equal(out.ok, true);
  assert.deepEqual(paths, ["/repos/" + SLUG_OLD + "/issues/comments?sort=created&direction=desc&per_page=30"], "读端点仍是旧名常量");
  assert.equal(out.items[0].issueNumber, 10, "旧名 issue_url 提帖号");
  assert.equal(out.items[1].issueNumber, 20, "新名 issue_url 提帖号（改名后响应变名仍可定位）");
  assert.equal(out.items[2].issueNumber, null, "他仓 issue_url → null");
  assert.equal(out.items[3].issueNumber, null, "相似 owner issue_url → null");
  assert.equal(out.items[4].issueNumber, null, "编码分隔符 issue_url → null");
  assert.equal(out.items[1].htmlUrl, URL_PREFIX_NEW + "20#issuecomment-2", "新名网页链接保留");
});

/* =====================================================================
 * ③ 写端点不变性锁（A 阶段：gh 端点与回执核对恒为旧名）
 * ===================================================================== */

test("写端点锁：createTopic/createComment/createPr 发出的 gh api 端点参数逐字为旧名常量（无任何 RaxBox 段）", async () => {
  const ok = () => ({ stdout: JSON.stringify({ number: 9, html_url: URL_PREFIX_OLD + "9" }) });
  const topicFake = makeFakeGh(ok);
  (await makeWriter(topicFake).createTopic({ title: "标题文本甲", body: "正文内容乙", confirmed: true }));
  assert.equal(topicFake.calls[0].args[0], "api");
  assert.equal(topicFake.calls[0].args[1], ISSUES_ARG, "话题链端点 = repos/ByteRax/zcode-token-usage-statusbar/issues");
  assert.equal(topicFake.calls[0].args[1].indexOf("RaxBox"), -1, "端点参数不含新名");

  const commentFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 7, html_url: URL_PREFIX_OLD + "9#issuecomment-7" }) }));
  (await makeWriter(commentFake).createComment({ issue: 9, body: "正文内容乙", confirmed: true }));
  assert.equal(commentFake.calls[0].args[1], ISSUES_ARG + "/9/comments", "评论链端点由旧名常量派生");

  const prFake = makeFakeGh(ok);
  (await makeWriter(prFake).createPr({ title: "标题文本甲", head: "alice:branch-x", base: "main", body: "正文内容乙", confirmed: true }));
  assert.equal(prFake.calls[0].args[1], "repos/" + SLUG_OLD + "/pulls", "PR 链端点由旧名常量派生");
});

test("源码锁：写链源码的 RaxBox 只出现在只读解析常量（ISSUE_URL_PREFIX_ALT）与注释——端点常量 REPO_ISSUES_ARG 恒为旧名", () => {
  const source = fs.readFileSync(WRITE_PATH, "utf8");
  const lines = source.split("\n").filter((line) => line.includes("RaxBox"));
  assert.ok(lines.length >= 2, "RaxBox 至少出现在 ALT 常量定义与说明注释");
  for (const line of lines) {
    const t = line.trim();
    assert.ok(t.startsWith("const ") || t.startsWith("*") || t.startsWith("/*"),
      "写链 RaxBox 出现在非定义/注释行: " + t.slice(0, 60));
  }
  assert.equal(source.indexOf("repos/"), source.lastIndexOf("repos/"), "gh 端点路径字面量仍只有旧名常量一处");
  assert.ok(source.includes('const REPO_ISSUES_ARG = "repos/ByteRax/zcode-token-usage-statusbar/issues"'), "A 阶段端点常量逐字锁定");
  assert.ok(source.includes('const ISSUE_URL_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/"'), "A 阶段回执核对前缀逐字锁定");
});

test("源码锁：读链源码 REPO_NAME_ALT 恰一次定义、读端点路径仍由旧名常量拼装", () => {
  const source = fs.readFileSync(GH_PATH, "utf8");
  const altLines = source.split("\n").filter((line) => line.includes('"RaxBox"'));
  assert.equal(altLines.length, 1, "RaxBox 字面量只在 REPO_NAME_ALT 定义一处");
  assert.ok(altLines[0].trim().startsWith("const "), "RaxBox 字面量只在 const 定义行");
  assert.ok(source.includes('const REPO_OWNER = "ByteRax"'), "owner 常量锁定");
  assert.ok(source.includes('const REPO_NAME = "zcode-token-usage-statusbar"'), "A 阶段仓名常量锁定（B 阶段由主控翻转）");
  assert.equal(gh.CONSTANTS.repoOwner, "ByteRax");
  assert.equal(gh.CONSTANTS.repoName, NAME_OLD);
  assert.equal(gh.CONSTANTS.repoBase, "/repos/" + SLUG_OLD);
});

/* =====================================================================
 * ④ 话题链读回核对（verifyTopicPosted）：只读、按标题＋时间窗、绝不重发
 * ===================================================================== */

test("verifyTopicPosted 调用形态逐字：api＋旧名 issues 列表端点（since/per_page 查询串）、无 -X 无 --input（纯只读）、不占写闸", async () => {
  const gate = makeGatedFake();
  const writer = makeWriter(gate);
  const pending = writer.verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.equal(gate.calls.length, 1, "恰一笔 gh 调用");
  const call = gate.calls[0];
  assert.equal(call.args[0], "api");
  assert.equal(call.args[1], ISSUES_ARG + "?state=all&sort=created&direction=desc&per_page=100&since=" + new Date(NOW_MS - HOUR).toISOString(), "端点与查询串逐字（旧名常量）");
  assert.equal(call.args.length, 2, "无写入方法与临时文件参数（纯只读）");
  assert.equal(call.args.indexOf("-X"), -1, "无 -X（绝不发写入）");
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "读回不占写入闸");
  gate.pending[0].release({ stdout: "[]" });
  assert.deepEqual(await pending, { ok: true, posted: false, scanned: 0 });
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null }, "读回后写闸仍空闲");
});

test("verifyTopicPosted 校验序与窗口：未连接 not_connected 零调用；title 非法／since 越窗 invalid_input 零调用", async () => {
  const noAuth = createCommunityWriter({ auth: authStub("none"), execFile: makeFakeGh(() => { throw new Error("不应调用"); }), now: () => NOW_MS });
  assert.deepEqual(await noAuth.verifyTopicPosted({ title: "t", since: new Date(NOW_MS - HOUR).toISOString() }), { ok: false, error: "not_connected" });

  const fake = makeFakeGh(() => { throw new Error("非法输入不得拉起 gh"); });
  const writer = makeWriter(fake);
  for (const title of ["", "   ", "x".repeat(201), null, undefined]) {
    assert.deepEqual(await writer.verifyTopicPosted({ title, since: new Date(NOW_MS - HOUR).toISOString() }), { ok: false, error: "invalid_input" }, "title=" + String(title));
  }
  for (const since of ["not-a-date", new Date(NOW_MS + 1).toISOString(), new Date(NOW_MS - 24 * HOUR - 1).toISOString(), undefined]) {
    assert.deepEqual(await writer.verifyTopicPosted({ title: "t", since }), { ok: false, error: "invalid_input" }, "since=" + String(since));
  }
  assert.equal(fake.calls.length, 0);
});

test("verifyTopicPosted 命中：同 login＋标题（含分类前缀剥离）→ posted:true；html_url 双名白名单（新名保留、他仓置 null）", async () => {
  const listFor = (htmlUrl) => JSON.stringify([
    { number: 31, title: "[Feedback] 我的话题", user: { login: "octocat" }, state: "open", created_at: new Date(NOW_MS - 30 * 60 * 1000).toISOString(), html_url: htmlUrl },
  ]);
  const hitNew = makeFakeGh(() => ({ stdout: listFor(URL_PREFIX_NEW + "31") }));
  const outNew = await makeWriter(hitNew).verifyTopicPosted({ title: " 我的话题 ", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.deepEqual(outNew, {
    ok: true, posted: true,
    topic: { number: 31, html_url: URL_PREFIX_NEW + "31", created_at: new Date(NOW_MS - 30 * 60 * 1000).toISOString(), title: "[Feedback] 我的话题" },
  }, "分类前缀剥离匹配＋新名 html_url 保留（改名后读回列表反映新名）");

  const hitOld = makeFakeGh(() => ({ stdout: listFor(URL_PREFIX_OLD + "31") }));
  const outOld = await makeWriter(hitOld).verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.equal(outOld.posted, true);
  assert.equal(outOld.topic.html_url, URL_PREFIX_OLD + "31", "旧名 html_url 同样保留");

  const otherRepo = makeFakeGh(() => ({ stdout: listFor("https://github.com/other/repo/issues/31") }));
  const outOther = await makeWriter(otherRepo).verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.equal(outOther.posted, true);
  assert.equal(outOther.topic.html_url, null, "他仓 html_url 置 null（不定跳转）");
});

test("verifyTopicPosted 未命中与失败分流：不同作者／不同标题 → posted:false；读取超时 → timeout（读可重试）；坏 JSON → bad_json", async () => {
  const rows = JSON.stringify([
    { number: 31, title: "[Feedback] 我的话题", user: { login: "someone-else" }, created_at: new Date(NOW_MS - 30 * 60 * 1000).toISOString(), html_url: URL_PREFIX_OLD + "31" },
    { number: 32, title: "完全不同", user: { login: "octocat" }, created_at: new Date(NOW_MS - 20 * 60 * 1000).toISOString(), html_url: URL_PREFIX_OLD + "32" },
  ]);
  const missFake = makeFakeGh(() => ({ stdout: rows }));
  const miss = await makeWriter(missFake).verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.deepEqual(miss, { ok: true, posted: false, scanned: 2 }, "他人同名帖与自己不同标题都不算命中");

  const timeoutFake = makeFakeGh(() => ({ error: Object.assign(new Error("killed"), { killed: true }) }));
  const timeoutOut = await makeWriter(timeoutFake).verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() });
  assert.deepEqual(timeoutOut, { ok: false, error: "timeout" }, "读超时确定性可重试，不是 unknown_outcome");

  const badFake = makeFakeGh(() => ({ stdout: "not json" }));
  assert.deepEqual(await makeWriter(badFake).verifyTopicPosted({ title: "我的话题", since: new Date(NOW_MS - HOUR).toISOString() }), { ok: false, error: "bad_json" });
});

test("matchPostedTopic 纯函数矩阵：标题两侧归一（折空白 trim）、剥一个分类前缀、已删除作者跳过、多篇命中取最新（created_at 平手取大号）、异常形状安全", () => {
  const row = (number, title, login, createdAt) => ({ number, title, user: login === null ? null : { login }, created_at: createdAt });
  const t1 = new Date(NOW_MS - 3600 * 1000).toISOString();
  const t2 = new Date(NOW_MS - 600 * 1000).toISOString();
  const list = [
    row(11, "[Bug]  标题文本甲", "octocat", t1),         // 归一后匹配（多空白＋前缀剥离）
    row(12, "标题文本甲", "someone", t2),                // 作者不同
    row(13, "别的标题内容", "octocat", t2),              // 标题不同
    row(14, "标题文本甲", null, t2),                     // 已删除作者
    row(15, "标题文本甲", "octocat", t2),                // 最新命中
  ];
  const hit = matchPostedTopic(list, { login: "octocat", title: "标题文本甲" });
  assert.equal(hit.number, 15, "取最新一条命中");
  assert.deepEqual(matchPostedTopic([], { login: "octocat", title: "标题文本甲" }), null);
  assert.equal(matchPostedTopic(null, { login: "octocat", title: "标题文本甲" }), null);
  assert.equal(matchPostedTopic(list, { login: "", title: "标题文本甲" }), null);
  assert.equal(matchPostedTopic(list, { login: "octocat", title: "" }), null);
  assert.equal(matchPostedTopic(list, null), null);
  assert.equal(matchPostedTopic([row(1, "[这个前缀内部内容超过二十四个字符所以绝不剥离xyz] 标题文本甲", "octocat", t1)], { login: "octocat", title: "标题文本甲" }), null, "超过 24 字符的标签不是分类前缀（防误剥）");
});

/* =====================================================================
 * ⑤ 写响应变名 → 待确认（unknown_outcome）：与期望端点不一致绝不放行成功
 * ===================================================================== */

test("变名回执矩阵：四条写链回执 html_url 指向新名仓库段 → 一律 unknown_outcome（待确认，草稿按链路带回），绝不定性成功", async () => {
  /* 话题链：新名回执 → unknown_outcome + draft 带回 */
  const topicFake = makeFakeGh(() => ({ stdout: JSON.stringify({ number: 21, html_url: URL_PREFIX_NEW + "21" }) }));
  const topicOut = await makeWriter(topicFake).createTopic({ title: "标题文本甲", body: "正文内容乙", confirmed: true });
  assert.deepEqual(topicOut, { ok: false, error: "unknown_outcome", draft: { title: "标题文本甲", body: "正文内容乙" } });

  /* 评论链：新名回执 → unknown_outcome + draft 带回 */
  const commentFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 22, html_url: URL_PREFIX_NEW + "9#issuecomment-22" }) }));
  const commentOut = await makeWriter(commentFake).createComment({ issue: 9, body: "正文内容乙", confirmed: true });
  assert.deepEqual(commentOut, { ok: false, error: "unknown_outcome", draft: { issue: 9, body: "正文内容乙" } });

  /* Reaction 链：新名回执 → unknown_outcome */
  const reactionFake = makeFakeGh(() => ({ stdout: JSON.stringify({ id: 23, content: "+1", html_url: URL_PREFIX_NEW + "9" }) }));
  const reactionOut = await makeWriter(reactionFake).addReaction({ issue: 9, content: "+1", confirmed: true });
  assert.deepEqual(reactionOut, { ok: false, error: "unknown_outcome" });

  /* PR 链：新名回执 → unknown_outcome */
  const prFake = makeFakeGh(() => ({ stdout: JSON.stringify({ number: 24, html_url: URL_PREFIX_NEW + "24" }) }));
  const prOut = await makeWriter(prFake).createPr({ title: "标题文本甲", head: "alice:branch-x", base: "main", body: "正文内容乙", confirmed: true });
  assert.deepEqual(prOut, { ok: false, error: "unknown_outcome" });

  /* 待确认后写闸解除：允许用户按「先查再重试」流程后续手势驱动（本框架无自动重发）。 */
  const writer = makeWriter(topicFake);
  await writer.createTopic({ title: "标题文本甲", body: "正文内容乙", confirmed: true });
  assert.deepEqual(writer.status(), { inFlight: false, inFlightType: null });
});

test("读链重定向仍钉死固定 API 源：transport 回 301 到新名路径（同主机）→ 读链同源跟随成功；跨主机 Location → redirect_rejected", async () => {
  const sameHost = (req) => {
    if (hops++ === 0) {
      return Promise.resolve({ status: 301, headers: { location: "https://api.github.com/repos/" + SLUG_NEW + "/issues/5" }, body: Buffer.alloc(0) });
    }
    assert.equal(req.path, "/repos/" + SLUG_NEW + "/issues/5", "同源跟随到新名路径");
    return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify({ number: 5 })) });
  };
  let hops = 0;
  const clientSame = gh.createGithubClient({ transport: sameHost });
  const outSame = await clientSame.request({ endpoint: "issue", number: 5 });
  assert.equal(outSame.ok, true, "同主机（api.github.com）301 跟随后成功——读链不因改名断链");

  const crossHost = () => Promise.resolve({ status: 301, headers: { location: "https://evil.example/repos/" + SLUG_NEW + "/issues/5" }, body: Buffer.alloc(0) });
  const clientCross = gh.createGithubClient({ transport: crossHost });
  const outCross = await clientCross.request({ endpoint: "issue", number: 5 });
  assert.equal(outCross.ok, false);
  assert.equal(outCross.error, "redirect_rejected", "跨主机重定向一律拒绝");
});
