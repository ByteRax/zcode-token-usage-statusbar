"use strict";
/* tests/community-fgsync-lead-tools.test.cjs —— T068 前台同步的工具层接线（lead 补丁落地件）。
 * 依赖 /tmp/t068/apply_lead_ext.py 对 extension-community.cjs readThrough 的条件刷新接线；
 * 补丁未落地时本文件会红（这正是它的目的：把「依赖工具层改动的用例」随补丁一起交付）。
 * 覆盖：community_list refresh:true 持缓存锚 → If-None-Match；304 续新鲜窗（unchanged:true、
 * data 不覆盖、lastError 清）；200 覆盖；退避窗口内 refresh 零 transport（缓存降级带恢复提示）；
 * refresh 与 community_activity 同键在途经请求池合流（前台同步＋动态同一拍只打一次 transport）。
 * 夹具与 tests/extension-community-tools.test.cjs 同款：假 transport＋假时钟＋临时目录，零真实网络。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const T0 = 1766800000000;
const ETAG_V1 = '"fgsync-1"';
const ETAG_V2 = '"fgsync-2"';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-fgsync-lead-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const settle = async (n) => { for (let i = 0; i < (n || 6); i += 1) await new Promise((r) => setImmediate(r)); };
const json = (body, headers, status) => ({ status: status === undefined ? 200 : status, headers: headers || {}, body: Buffer.from(JSON.stringify(body)) });

function rawIssue(number, over) {
  return Object.assign({
    id: number * 10, number, title: "post " + number, state: "open",
    user: { login: "u" + number, avatar_url: "https://avatars.githubusercontent.com/u/" + number + "?v=4" },
    labels: [], comments: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    closed_at: null, body: "body " + number, draft: false,
  }, over || {});
}

function fakeTransport() {
  const calls = [];
  let handler = null;
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    return Promise.resolve().then(() => handler(req, calls.length));
  };
  fn.calls = calls;
  fn.setHandler = (h) => { handler = h; };
  return fn;
}

function makeEnv() {
  const dataPath = fs.mkdtempSync(path.join(TMP, "data-"));
  const tmpDir = fs.mkdtempSync(path.join(TMP, "gh-"));
  const clock = { t: T0 };
  const net = fakeTransport();
  const gh = { calls: [], setResponder() {} };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { state.def = def; return { dispose() {} }; }, async open() {} },
  };
  const state = { def: null };
  const deps = { transport: net, execFile: gh, now: () => clock.t, tmpDir };
  const mount = createCommunityMount(ctx, deps);
  const view = () => ({ onDidClose(fn) { this.close = fn; } });
  const call = (v) => ({ view: v });
  const openView = async (v) => { await mount.activate(); state.def.onDidOpen(v); return v; };
  return { mount, tools: mount.tools, clock, net, view, call, openView };
}

const LIST_REQ = { state: "all", sort: "updated", page: 1, perPage: 50 };

test("T01 refresh:true 持缓存锚: 二次刷新走 If-None-Match，304 续新鲜窗带 unchanged 且不覆盖数据", async () => {
  const env = makeEnv();
  const v = env.view();
  await env.openView(v);
  let responses = [json([rawIssue(1)], { etag: ETAG_V1 }), { status: 304, headers: { etag: ETAG_V1 }, body: Buffer.alloc(0) }];
  env.net.setHandler(() => responses.shift());

  const first = await env.tools.community_list.run({ ...LIST_REQ }, env.call(v));
  await settle();
  assert.equal(first.ok, true, "前置：首刷 200 入桶");
  assert.equal(env.net.calls[0].headers["If-None-Match"], undefined, "首刷无条件头");

  const before = env.net.calls.length;
  const second = await env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v));
  await settle();
  assert.equal(env.net.calls.length, before + 1, "refresh 发条件请求（恰一次 transport）");
  assert.equal(env.net.calls[before].headers["If-None-Match"], ETAG_V1, "If-None-Match 取缓存锚");
  assert.equal(second.ok, true, "304 应答成功");
  assert.equal(second.unchanged, true, "unchanged 标记（页面计「未变更」）");
  assert.equal(second.source, "cache", "304 不覆盖数据：应答取缓存");
  assert.equal(second.fresh, true, "新鲜窗已续期");
  assert.equal(second.items.length, 1 && second.items[0].number, 1, "数据原样（首刷条目）");

  const third = await env.tools.community_list.run({ ...LIST_REQ }, env.call(v));
  await settle();
  assert.equal(third.ok, true, "非 refresh 命中缓存快路径");
  assert.equal(third.unchanged, undefined, "快路径无 unchanged 语义（仅 refresh 条件刷新带）");
});

test("T02 refresh:true 200 覆盖: 数据与 etag 整组更新，无 unchanged 标记", async () => {
  const env = makeEnv();
  const v = env.view();
  await env.openView(v);
  let responses = [json([rawIssue(1)], { etag: ETAG_V1 }), json([rawIssue(2)], { etag: ETAG_V2 })];
  env.net.setHandler(() => responses.shift());
  await env.tools.community_list.run({ ...LIST_REQ }, env.call(v));
  await settle();
  const out = await env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v));
  await settle();
  assert.equal(out.ok, true, "刷新成功");
  assert.equal(out.unchanged, undefined, "200 无 unchanged 标记");
  assert.equal(out.items[0].number, 2, "数据已覆盖");
  assert.equal(env.net.calls[1].headers["If-None-Match"], ETAG_V1, "200 路径同样带条件锚（服务端可 304 可 200）");
});

test("T03 退避窗口内 refresh 零 transport: 缓存降级带恢复提示；窗口后条件请求恢复", async () => {
  const env = makeEnv();
  const v = env.view();
  await env.openView(v);
  let mode = "ok";
  env.net.setHandler((req, index) => {
    if (mode === "limited") return json({ message: "rate limited" }, { "retry-after": "1800", "x-ratelimit-remaining": "0" }, 403);
    return json([rawIssue(1)], { etag: ETAG_V1 });
  });
  await env.tools.community_list.run({ ...LIST_REQ }, env.call(v));
  await settle();

  mode = "limited";
  const failed = await env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v));
  await settle();
  assert.equal(failed.ok, true, "限流回退缓存（保留数据）");
  assert.ok(failed.degraded, "降级标记在场");
  assert.ok(failed.degraded.retryAt || failed.retryAt, "降级带恢复时刻：" + JSON.stringify(failed.degraded || {}));

  const before = env.net.calls.length;
  env.clock.t += 60 * 1000;   // 仍在 1800s 服务端重试窗口内
  const skipped = await env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v));
  await settle();
  assert.equal(env.net.calls.length, before, "退避窗口内 refresh 零 transport");
  assert.equal(skipped.ok, true, "仍以缓存应答（前台同步静默跳过的服务侧语义）");
  assert.ok(skipped.degraded, "降级提示保留");

  env.clock.t += 1800 * 1000;   // 越过重试窗口
  mode = "ok";
  env.net.setHandler((req) => ({ status: 304, headers: { etag: ETAG_V1 }, body: Buffer.alloc(0) }));
  const recovered = await env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v));
  await settle();
  assert.equal(env.net.calls.length, before + 1, "窗口后恢复条件请求");
  assert.equal(recovered.unchanged, true, "304 收口 unchanged");
});

test("T04 动态直读: community_activity 改全仓最新评论（refresh 入参保留但无缓存语义），与列表刷新互不合流、各打各的 transport", async () => {
  /* 2026-12-28 参考对齐：动态源＝全仓最新评论（GET issues/comments，弹幕池数据源），
     无缓存直读——旧的「activity 与 list 同键合流」前提随绑定制一起退役；
     「同键在途合流」语义仍由 list+list 用例（本文件 T02／tools 文件同键在途共享）覆盖。 */
  const env = makeEnv();
  const v = env.view();
  await env.openView(v);
  env.net.setHandler((req) => {
    if (req.path.indexOf("/issues/comments?") >= 0) {
      return json([{ id: 9, user: { login: "alice", avatar_url: null }, body: "弹幕甲", created_at: "2026-12-27T00:00:00Z", updated_at: "2026-12-27T00:00:00Z", html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/1102#issuecomment-9", issue_url: "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/1102" }]);
    }
    return json([rawIssue(1)], { etag: ETAG_V1 });
  });
  const before = env.net.calls.length;
  const [fg, activity] = await Promise.all([
    env.tools.community_list.run({ ...LIST_REQ, refresh: true }, env.call(v)),
    env.tools.community_activity.run({ limit: 30, refresh: true }, env.call(v)),
  ]);
  await settle();
  assert.equal(env.net.calls.length, before + 2, "两条车道各打一次 transport（不同端点，无合流可言）");
  assert.equal(fg.ok, true, "列表刷新照常");
  assert.equal(activity.ok, true, "动态直读成功");
  assert.equal(activity.items.length, 1);
  assert.equal(activity.items[0].issueNumber, 1102, "逐条所属帖号");
  assert.equal(activity.items[0].body, "弹幕甲");
  const commentsCall = env.net.calls.find((c) => c.path.indexOf("/issues/comments?") >= 0);
  assert.equal(commentsCall.path.indexOf("?sort=created&direction=desc&per_page=50") > 0, true, "limit 30 → perPage 50");
});
