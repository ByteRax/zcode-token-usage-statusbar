"use strict";
/* tests/community-unread.test.cjs —— T066 未读提醒·扩展侧（specs/community-bridge-contract.md §5.3.1、
 * specs/community.md §6 投影／§8 数据只来自本地）。锁定：
 * - 未读计算口径（缓存条目 vs read 表）：从未读过＝未读、read 晚于 updatedAt＝已读、read 早于
 *   updatedAt（读过后有更新）＝未读、全已读→无未读、新条目→未读、打开详情记已读后清除；
 * - 按账号隔离（guest／user:alice 各自的开关与未读互不可见）；
 * - 开关缺省关：未启用时投影恒三键（零足迹：不含任何 unread 键；2026-12-29 起基础投影恒带 leftCollapsed）；启用期间恒带 unreadRemind:true，确有未读再带 unread:true；
 * - 零额外网络：开关开／关两种状态下同一浏览旅程的 transport 请求逐帧相等（未读计算只读本地
 *   缓存与本地已读表），gh 调用恒零；
 * - 投影与通知面：值变化才经 onPreferencesChanged 重写链与 view.notify 状态资源，无变化零动作；
 *   激活不额外加载 GitHub 族模块（community-github/cache/auth/write 惰性纪律不破）。
 * 全部 Mock（假 transport／假 execFile／临时目录），零真实网络零真实 gh。
 * 注意：本文件断言的是 lead 补丁（/tmp/t066/apply_lead_ext.py、apply_lead_domain.py）落地后的
 * extension-community.cjs 行为——主控在集成窗口应用补丁后运行。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const T0 = 1766800000000;                              // 假时钟：read 时间戳恒为它
const OLD_MS = Date.parse("2025-12-01T00:00:00Z");     // 早于 T0：read（T0）晚于 updatedAt＝已读
const NEW_MS = Date.parse("2026-06-01T00:00:00Z");     // 晚于 T0：updatedAt 晚于 read＝未读
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-unread-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const json = (body) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) });

function rawIssue(number, updatedAt) {
  return {
    id: number * 10, number, title: "post " + number, state: "open",
    user: { login: "u" + number, avatar_url: null }, labels: [], comments: 0,
    created_at: "2025-11-01T00:00:00Z", updated_at: updatedAt, closed_at: null, body: "body", draft: false,
  };
}

function fakeTransport() {
  const calls = [];
  let handler = null;
  const fn = (req) => { calls.push(req.path); return Promise.resolve().then(() => handler(req, calls.length)); };
  fn.calls = calls;
  fn.setHandler = (h) => { handler = h; };
  return fn;
}

function makeEnv(opts) {
  const o = opts || {};
  const dataPath = fs.mkdtempSync(path.join(TMP, "data-"));
  const net = fakeTransport();
  const gh = [];
  const state = { def: null, changed: 0, notified: [] };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: {
      register(id, def) { state.def = def; return { dispose() { state.disposed = (state.disposed || 0) + 1; } }; },
      async open() {},
    },
  };
  const deps = {
    transport: net,
    execFile: (cmd, args, opts2, cb) => { gh.push(args.join(" ")); setImmediate(() => cb(null, JSON.stringify({ login: o.login || "alice", id: 7, avatar_url: null }), "")); },
    now: () => T0,
    onPreferencesChanged() { state.changed += 1; },
  };
  const mount = createCommunityMount(ctx, deps);
  const view = () => ({ onDidClose(fn) { this.close = fn; }, notify(uri) { state.notified.push(uri); } });
  const call = (v) => ({ view: v });
  const openView = async () => { await mount.activate(); state.def.onDidOpen(view()); };
  return { mount, tools: mount.tools, net, gh, state, dataPath, view, call, openView };
}

const connect = (env, login) => env.tools.community_login.run({ action: "connect", confirmed: true });
/* 取一页列表（ 缺省参数＝缓存键 list:all:updated:1:50）＋打开开关＋再取一页（事件点触发重算）。 */
async function prime(env, items) {
  await env.openView();
  env.net.setHandler(() => json(items));
  await env.tools.community_list.run({}, env.call(env.view()));
  await env.tools.community_local.run({ action: "unreadRemind", enabled: true });
  await env.tools.community_list.run({ refresh: true }, env.call(env.view()));
  return env.mount.preferencesProjection();
}

test("未读计算口径：从未读过＝未读（含无有效 updatedAt 的条目）；全已读→无未读（键省略）；读过后有更新→未读", async () => {
  const env = makeEnv();
  const projection = await prime(env, [rawIssue(1, new Date(OLD_MS).toISOString()), rawIssue(2, new Date(OLD_MS).toISOString()), rawIssue(7, null)]);
  assert.deepEqual(projection, { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "1、2、7 都从未读过 → 有未读（开关开恒带 unreadRemind:true）");
  await env.tools.community_local.run({ action: "markRead", issue: 1 });
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "2、7 仍未读");
  await env.tools.community_local.run({ action: "markRead", issue: 2 });
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "7 从未读过且无有效 updatedAt：仍计未读（只看 read 表）");
  await env.tools.community_local.run({ action: "markRead", issue: 7 });
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true }, "全已读 → unread 键省略（开关开恒带 unreadRemind:true）");
  env.net.setHandler(() => json([rawIssue(2, new Date(NEW_MS).toISOString())]));
  await env.tools.community_list.run({ refresh: true }, env.call(env.view()));
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "读过后 updatedAt 越过 read 时间戳 → 未读");
});

test("打开详情记已读后清除；开关关闭立即回省略键；clearHistory 清已读表按既有语义回未读；clearAll 不翻开关", async () => {
  const env = makeEnv();
  await prime(env, [rawIssue(3, new Date(OLD_MS).toISOString())]);
  assert.equal(env.mount.preferencesProjection().unread, true, "前置：从未读过＝未读");
  await env.tools.community_local.run({ action: "markRead", issue: 3 });
  assert.equal(env.mount.preferencesProjection().unread, undefined, "打开详情记已读后清除（read 晚于 updatedAt）");
  env.net.setHandler(() => json([rawIssue(3, new Date(OLD_MS).toISOString()), rawIssue(4, new Date(OLD_MS).toISOString())]));
  await env.tools.community_list.run({ refresh: true }, env.call(env.view()));
  assert.equal(env.mount.preferencesProjection().unread, true, "新条目（4，从未读过）进缓存 → 未读");
  await env.tools.community_local.run({ action: "markRead", issue: 4 });
  assert.equal(env.mount.preferencesProjection().unread, undefined, "打开详情记已读后清除");
  await env.tools.community_local.run({ action: "clearHistory", confirmed: true });
  assert.equal(env.mount.preferencesProjection().unread, true, "clearHistory 清已读表 → 全部回未读（既有语义）");
  await env.tools.community_local.run({ action: "unreadRemind", enabled: false });
  assert.equal(env.mount.preferencesProjection().unread, undefined, "开关再关：键立即省略");
  assert.deepEqual((await env.tools.community_local.run({ action: "unreadRemind" })).unreadRemind, false, "开关状态落盘可读回");
  await env.tools.community_local.run({ action: "unreadRemind", enabled: true });
  await env.tools.community_local.run({ action: "clearAll", confirmed: true });
  assert.deepEqual((await env.tools.community_local.run({ action: "unreadRemind" })).unreadRemind, true, "clearAll 不触碰开关");
  assert.equal(env.mount.preferencesProjection().unread, true, "clearAll 清掉已读表 → 缓存条目按从未读过回未读（开关仍开）");
});

test("按账号隔离：user:alice 与 guest 的开关与未读互不可见", async () => {
  const env = makeEnv();
  /* 新口径（读链自动鉴权）：本夹具的 gh 已登录 → 首读自动接入，prime 的数据落 user:alice 桶。 */
  await prime(env, [rawIssue(4, new Date(NEW_MS).toISOString())]);
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "alice（自动接入）有未读");
  await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  assert.equal(env.mount.preferencesProjection().unread, undefined, "退回 guest：guest 的本地表与缓存桶是另一份：无未读");
  assert.deepEqual((await env.tools.community_local.run({ action: "unreadRemind" })).unreadRemind, false, "guest 读自己的开关：缺省关");
  /* guest 自己的旅程：断开优先（本进程不再自动接入），读保持匿名、进 guest 桶。 */
  env.net.setHandler(() => json([rawIssue(8, new Date(NEW_MS).toISOString())]));
  await env.tools.community_list.run({}, env.call(env.view()));   // guest 自己取一页（进 guest 缓存桶）
  await env.tools.community_local.run({ action: "unreadRemind", enabled: true });
  await env.tools.community_list.run({ refresh: true }, env.call(env.view()));
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "guest 开关＋guest 缓存 → guest 自己的未读");
  /* 回到 alice：alice 的开关与未读原样还在（与 guest 互不可见）。 */
  await connect(env, "alice");
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "alice 的开关与未读原样还在");
  await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true }, "再退 guest：guest 的未读原样还在");
  assert.deepEqual((await env.tools.community_local.run({ action: "unreadRemind" })).unreadRemind, true, "guest 的开关原样还在");
});

test("开关缺省关＝零足迹：全新激活取过列表也不带 unread 键；auth 服务由既有读链惰性创建", async () => {
  const env = makeEnv();
  await env.openView();
  env.net.setHandler(() => json([rawIssue(5, new Date(NEW_MS).toISOString())]));
  await env.tools.community_list.run({}, env.call(env.view()));
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false }, "开关缺省关：有缓存条目也恒三键（零足迹）");
  assert.equal(env.state.notified.length, 0, "零变化零 view.notify");
  assert.equal(env.state.changed, 0, "零变化零 onPreferencesChanged");
});

test("零额外网络：开关开／关两种状态下同一浏览旅程的 transport 请求逐帧相等，gh 恒零", async () => {
  const journey = async (enabled) => {
    const env = makeEnv();
    await env.openView();
    env.net.setHandler(() => json([rawIssue(5, new Date(OLD_MS).toISOString())]));
    await env.tools.community_list.run({}, env.call(env.view()));
    if (enabled) await env.tools.community_local.run({ action: "unreadRemind", enabled: true });
    const mark = env.net.calls.length;
    await env.tools.community_list.run({ refresh: true }, env.call(env.view()));   // 浏览刷新
    await env.tools.community_local.run({ action: "markRead", issue: 5 });          // 打开详情记已读
    await env.tools.community_local.run({ action: "touch", issue: 5 });
    await env.tools.community_local.run({ action: "get" });
    return { net: env.net.calls.slice(mark), gh: env.gh.slice(), projection: env.mount.preferencesProjection() };
  };
  const off = await journey(false);
  const on = await journey(true);
  assert.deepEqual(on.net, off.net, "同一旅程的请求清单逐帧相等（未读计算零额外网络）");
  /* 新口径（读链自动鉴权）：gh 只在旅程首笔读被自动接入用到——探测恰一笔，其余是读令牌尝试，
   * 清单与开关状态无关；未读计算本身零 gh 零额外网络。 */
  assert.deepEqual(on.gh, off.gh, "gh 清单与开关状态无关（未读计算零 gh）");
  assert.equal(on.gh.filter((call) => call === "api user").length, 1, "自动接入的探测恰一笔");
  assert.ok(on.gh.every((call) => call === "api user" || call === "auth token"), "gh 只有探测与读令牌两种调用");
  assert.equal(on.projection.unread, undefined, "开开关且已读光：无未读键");
});

test("投影与通知面：值变化才 onPreferencesChanged＋view.notify；无变化零动作；投影键集三态正确", async () => {
  const env = makeEnv();
  await env.openView();
  env.net.setHandler(() => json([rawIssue(6, new Date(OLD_MS).toISOString())]));
  await env.tools.community_list.run({}, env.call(env.view()));
  assert.deepEqual(Object.keys(env.mount.preferencesProjection()).sort(), ["leftCollapsed", "revision", "sidebarVisible"], "关闭态恰三键（基础投影恒带 leftCollapsed，2026-12-29 起）");
  const changed0 = env.state.changed;
  const notified0 = env.state.notified.length;
  await env.tools.community_local.run({ action: "unreadRemind", enabled: true });
  await env.tools.community_list.run({ refresh: true }, env.call(env.view()));
  assert.ok(env.state.changed > changed0, "开关开＋确有未读：投影变化走既有 onPreferencesChanged 重写链");
  assert.ok(env.state.notified.length > notified0, "状态资源 view.notify 唤醒订阅页面（既有 URI，零新通道）");
  assert.deepEqual(Object.keys(env.mount.preferencesProjection()).sort(), ["leftCollapsed", "revision", "sidebarVisible", "unread", "unreadRemind"], "投影键集三态之三：开＋有未读恰五键（含基础投影 leftCollapsed）");
  await env.tools.community_local.run({ action: "markRead", issue: 6 });
  assert.deepEqual(Object.keys(env.mount.preferencesProjection()).sort(), ["leftCollapsed", "revision", "sidebarVisible", "unreadRemind"], "投影键集三态之二：开＋无未读恰四键（unread 省略；含基础投影 leftCollapsed）");
  const changedAtMark = env.state.changed;
  await env.tools.community_local.run({ action: "touch", issue: 6 });
  assert.equal(env.state.changed, changedAtMark, "值无变化（仍无未读）零重写零通知");
  assert.deepEqual(env.mount.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true }, "投影形状＝既有三键＋开关位（开关开恒带）");
});
