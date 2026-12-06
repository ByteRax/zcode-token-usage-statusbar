"use strict";
// 会话资源中心 P4（specs/session-assets-actions.md §5）：主进程票据赎回的冷接线回归。
// assets 区块（P2 受理段＋P4 赎回段）真实函数切片直跑：手动时钟、真 fs 临时目录、shell / dialog / clipboard 三个桩。
// 覆盖：监听的启停与冷却、读出即删与重放、票据形状与时效矩阵、开关、窗口数、路径规则（POSIX 与 win32 各一张表）、
// 暂存越界、拒绝清单镜像、真实文件（符号链接 / 目录 / 管道 / 大小）、赎回前的换文件、四个动作的执行与结果形状、
// 打开的两道门（可执行的一律拒绝：后缀表或可执行位；网页类文件先问一次）、
// 另存为全链（取消零残留、不覆盖无确认、不写穿符号链接、同文件拒绝、失败清临时文件）、串行与排队过期、日志与结果不含路径。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");
const { pathToFileURL, fileURLToPath } = require("node:url");

const { sliceInject } = require("./helpers/overlay-extract.cjs");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
const BLOCK = sliceInject("/* ---------- 会话资源中心", "\n/* ---------- 统计详情中心");
const P4BLOCK = BLOCK.slice(BLOCK.indexOf("/* ---------- 会话资源中心 P4"));
const HOT = SOURCE.slice(SOURCE.indexOf("function hotTickBody() {"), SOURCE.indexOf("setInterval(hotTickBody, hotTickMs);"));

const IS_WIN = process.platform === "win32";
const PLATFORM = IS_WIN ? "win32" : (process.platform === "linux" ? "linux" : "darwin");
const POSIX = path.posix;
const WIN = path.win32;
const T0 = 1700000000000;
const hex32 = (n) => n.toString(16).padStart(32, "0");
const TICKET_A = hex32(1);
const TICKET_B = hex32(2);
const TICKET_C = hex32(3);
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const real = (p) => fs.realpathSync(p);
const SKIP_SYMLINK = IS_WIN ? "Windows 上建符号链接要特权：跳过" : false;

function execTable(platform) {   // 从区块里读出某平台的后缀表（不在这里另抄一份）
  const m = new RegExp("\\b" + platform + ": Object\\.freeze\\(\\[([^\\]]*)\\]\\)").exec(BLOCK);
  assert.ok(m, "找不到 " + platform + " 的后缀表");
  return m[1].split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
}

const CLEANUP = [];
test.afterEach(() => { while (CLEANUP.length) CLEANUP.pop()(); });

/* 环境：手动时钟 + 真临时目录 + 三个系统接口的桩。opts.fakeWatch 用假监听计数（不真的 fs.watch）；
 * opts.hooks 覆盖个别 fs 调用（注入竞态）；opts.watchTap 在真 fs.watch 的事件上挂一个观察函数。 */
function makeEnv(opts = {}) {
  const dir = opts.dir || tmp("zu-assets-actions-");
  const work = tmp("zu-assets-actions-work-");
  const home = path.join(work, "home");
  fs.mkdirSync(home);
  const state = {
    clock: T0, dir, work, home, logs: [], watchers: [],
    calls: { openPath: [], showItemInFolder: [], writeText: [], saveDialog: [], messageBox: [] },
    openResult: "", saveAnswer: () => ({ canceled: true }), replaceAnswer: 0,
  };
  state.windows = (opts.windows || [{ id: 7 }]).map((w) => Object.assign({ isDestroyed: () => false }, w));
  let fsx = fs;
  if (opts.hooks || opts.fakeWatch || opts.watchTap) {
    fsx = Object.assign(Object.create(fs), opts.hooks || {});
    if (opts.watchTap) {
      fsx.watch = (target, listener) => fs.watch(target, (eventType, name) => { opts.watchTap(String(name)); listener(eventType, name); });
    }
    if (opts.fakeWatch) {
      fsx.watch = (target, listener) => {
        const w = new EventEmitter();
        w.listener = listener;
        w.closed = false;
        w.close = () => { w.closed = true; };
        state.watchers.push(w);
        return w;
      };
    }
  }
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Map, Set, Buffer,
    Date: { now: () => state.clock },
    fs: fsx, path, fileURLToPath,
    randomBytes: (n) => crypto.randomBytes(n),
    process: { pid: 424242, platform: opts.platform || process.platform, env: opts.env || {}, resourcesPath: path.sep },
    HERE: dir,
    LOG: (...a) => { state.logs.push(a.map((x) => String(x)).join(" ")); },
    webContents: { getAllWebContents: () => state.windows },
    isMainWindowState: (wc) => !wc || !wc.notMain,
    isLocalHostPage: (wc) => !wc || !wc.external,
    readCfgCached: () => (opts.cfg !== undefined ? opts.cfg : { session_assets_enabled: true }),
    broadcastPluginState: () => {},
    app: { getPath: (name) => (name === "home" ? state.home : undefined) },
    shell: {
      openPath: (p) => { state.calls.openPath.push(p); return typeof state.openResult === "function" ? state.openResult() : state.openResult; },
      showItemInFolder: (p) => { state.calls.showItemInFolder.push(p); },
    },
    dialog: {
      showSaveDialog: async (a, b) => { state.calls.saveDialog.push(b || a); return state.saveAnswer(); },
      showMessageBox: async (a, b) => { state.calls.messageBox.push(b || a); return { response: state.replaceAnswer }; },
    },
    clipboard: { writeText: (t) => { state.calls.writeText.push(t); } },
  };
  if (opts.noClipboard) delete sandbox.clipboard;
  const context = vm.createContext(sandbox);
  CLEANUP.push(() => {
    try { sandbox.assetsTicketWatchClose(); } catch (e) { /* 没建过监听 */ }
    for (const d of [dir, work]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  });
  vm.runInContext(BLOCK, context);
  return { state, sandbox, dir, work, home };
}

/* 真实文件（文件引用）：路径取真实路径（macOS 的 /var、Windows 的短名都可能被解析成别的写法） */
function refFile(env, name, content) {
  const file = path.join(env.work, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return { path: real(file), sizeBytes: fs.statSync(file).size, name: path.basename(name), staged: false };
}
/* 暂存文件：形状照扩展进程的落法 */
function stagedFile(env, ticket, name, content) {
  const file = path.join(env.dir, "assets-staging", ticket, name);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
  return { path: file, sizeBytes: fs.statSync(file).size, name, staged: true };
}
function ticketBody(action, target, extra) {
  const body = { v: 1, ticket: target.ticket || TICKET_A, action, createdAt: T0, ttlMs: 60000,
    source: target.staged ? "staged" : "reference", path: target.path, sizeBytes: target.sizeBytes, suggestedName: target.name };
  return Object.assign(body, extra || {});
}
function pingBody(ticket, extra) {
  return Object.assign({ v: 1, ticket: ticket || TICKET_A, action: "ping", createdAt: T0, ttlMs: 60000 }, extra || {});
}
/* 票据号：显式给的优先（文件名用它），其次 body.ticket */
function ticketOf(body, explicit) {
  return explicit || (body && typeof body.ticket === "string" && body.ticket) || TICKET_A;
}
function writeTicket(env, body, raw, ticket) {
  const name = "assets-ticket-" + ticketOf(body, ticket) + ".json";
  fs.writeFileSync(path.join(env.dir, name), raw !== undefined ? raw : JSON.stringify(body));
  return name;
}
function readResult(env, ticket) {
  const file = path.join(env.dir, "assets-result-" + ticket + ".json");
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.unlinkSync(file);
  return body;
}
function noResult(env, ticket) {
  return !fs.existsSync(path.join(env.dir, "assets-result-" + ticket + ".json"));
}
/* 写票据 → 赎回 → 等串行链跑完 → 读结果 */
/* 票据号取 body.ticket；body 不可解析或不带时用 fallback（文件名里的号必须与它一致，否则形状就不合规） */
async function redeem(env, body, raw, fallback) {
  const ticket = ticketOf(body, fallback);
  const name = writeTicket(env, body, raw, ticket);
  env.sandbox.assetsRedeemTicket(name);
  await env.sandbox.assetsActionIdle();
  return readResult(env, ticket);
}
async function waitResult(env, ticket) {   // 真实监听用例：真实定时器轮询，至多 15 秒（满载时内核的事件通知会晚）
  const file = path.join(env.dir, "assets-result-" + ticket + ".json");
  for (let i = 0; i < 750; i += 1) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("15 秒内没有等到结果文件");
}
const listing = (dir) => fs.readdirSync(dir).sort();

/* ---------- 监听的启停 ---------- */

test("监听：接口齐备且开关打开时建立，重复拍不重复；开关关闭即撤销", () => {
  const env = makeEnv({ fakeWatch: true });
  assert.equal(env.sandbox.assetsActionsSupported(), true);
  env.sandbox.assetsTicketWatchSync(true);
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(env.state.watchers.length, 1, "已有监听时不再建");
  env.sandbox.assetsTicketWatchSync(false);
  assert.equal(env.state.watchers[0].closed, true, "关闭即撤销");
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(env.state.watchers.length, 2, "再打开重新建立");
});

test("监听：shell / dialog / clipboard 任一缺失就不建，也不宣称支持", () => {
  const env = makeEnv({ fakeWatch: true, noClipboard: true });
  assert.equal(env.sandbox.assetsActionsSupported(), false);
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(env.state.watchers.length, 0);
});

test("监听：报错即关闭，冷却期内不重建，过了冷却才重建（不新增定时器）", () => {
  const env = makeEnv({ fakeWatch: true });
  env.sandbox.assetsTicketWatchSync(true);
  env.state.watchers[0].emit("error", new Error("watch failed"));
  assert.equal(env.state.watchers[0].closed, true);
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(env.state.watchers.length, 1, "冷却期内不重建");
  env.state.clock += 10001;
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(env.state.watchers.length, 2, "冷却过后重建");
});

test("监听：启停挂在能力帧刷新上——每拍同步一次、早于它的提前返回；assets 区块不新增定时器", () => {
  const env = makeEnv({ fakeWatch: true });
  env.sandbox.assetsFrameRefresh({ session_assets_enabled: true });
  env.sandbox.assetsFrameRefresh({ session_assets_enabled: true });
  assert.equal(env.state.watchers.length, 1);
  env.sandbox.assetsFrameRefresh({ session_assets_enabled: false });
  assert.equal(env.state.watchers[0].closed, true, "开关关着的第一拍就撤掉监听，不受「上一帧也是关就返回」影响");
  const at = BLOCK.indexOf("assetsTicketWatchSync(on);");
  assert.ok(at > 0 && at < BLOCK.indexOf("if (!on && !assetsFrameOn) return;"), "同步调用在提前返回之前");
  assert.ok(HOT.indexOf("assetsFrameRefresh(cfg)") > 0, "刷新点仍在热更节拍里");
  assert.equal(/setInterval\(/.test(BLOCK), false, "assets 区块没有周期定时器");
  assert.equal(/set(Interval|Timeout)\(/.test(P4BLOCK), false, "P4 段连一次性定时器都不加");
});

test("监听：刚建立时把目录里已有的票据补赎一遍；此后只有事件才赎回（不周期扫描）", async () => {
  const env = makeEnv({ fakeWatch: true });
  writeTicket(env, pingBody(TICKET_A));
  env.sandbox.assetsTicketWatchSync(true);
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_A).state, "succeeded", "建立监听时的兜底扫描");
  writeTicket(env, pingBody(TICKET_B));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(noResult(env, TICKET_B), true, "没有事件就不扫");
  env.state.watchers[0].listener("rename", "assets-ticket-" + TICKET_B + ".json");
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_B).state, "succeeded", "文件名匹配的事件触发赎回");
  env.state.watchers[0].listener("rename", "assets-result-" + TICKET_B + ".json");
  env.state.watchers[0].listener("rename", "config.json");
  await env.sandbox.assetsActionIdle();
  assert.equal(noResult(env, TICKET_C), true);
});

test("监听：事件不带文件名时退化为扫一遍", async () => {
  const env = makeEnv({ fakeWatch: true });
  env.sandbox.assetsTicketWatchSync(true);
  writeTicket(env, pingBody(TICKET_A));
  env.state.watchers[0].listener("rename", undefined);
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_A).state, "succeeded");
});

test("监听：建立之后的下一拍补扫一次（fs.watch 刚返回时登记未必生效，那一瞬落盘的票据事件可能丢）；此后各拍不再扫", async () => {
  const hook = { readdirs: 0 };
  const env = makeEnv({ fakeWatch: true, hooks: { readdirSync: (dir, options) => { hook.readdirs += 1; return fs.readdirSync(dir, options); } } });
  const before = hook.readdirs;                  // 区块加载时 P2 的启动清理已经读过目录
  env.sandbox.assetsTicketWatchSync(true);
  const afterCreate = hook.readdirs;
  assert.equal(afterCreate, before + 1, "建立时扫一遍");
  writeTicket(env, pingBody(TICKET_A));   // 假监听不会报事件：当作事件丢了
  env.state.clock = T0 + 499;
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(hook.readdirs, afterCreate, "同一拍里不重复扫");
  assert.equal(noResult(env, TICKET_A), true);
  env.state.clock = T0 + 500;
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(hook.readdirs, afterCreate + 1, "下一拍补扫一次");
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_A).state, "succeeded");
  for (const offset of [2500, 7500, 15000]) {
    env.state.clock = T0 + offset;
    env.sandbox.assetsTicketWatchSync(true);
  }
  assert.equal(hook.readdirs, afterCreate + 1, "此后不再周期扫描");
  env.sandbox.assetsTicketWatchSync(false);
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(hook.readdirs, afterCreate + 2, "撤销后重建：建立时再扫一遍");
  env.state.clock = T0 + 16000;
  env.sandbox.assetsTicketWatchSync(true);
  assert.equal(hook.readdirs, afterCreate + 3, "重建之后的下一拍同样补扫一次");
});

test("监听：真实 fs.watch 下票据落盘即被赎回", async () => {
  const events = [];
  const env = makeEnv({ watchTap: (name) => events.push(name) });
  env.sandbox.assetsTicketWatchSync(true);
  /* fs.watch 刚建好的一瞬写文件，事件可能丢（本机实测有百分之几）：先写几个名字不像票据的小文件，等监听确实报过事件
     再写票据。这里要验的是「事件到达 → 赎回」，不是 fs.watch 自己的启动竞窗 */
  for (let i = 0; i < 150 && events.length === 0; i += 1) {
    fs.writeFileSync(path.join(env.dir, ".assets-watch-probe-" + i), "x");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.notEqual(events.length, 0, "15 秒内监听没有报过任何事件");
  events.length = 0;
  writeTicket(env, pingBody(TICKET_A));
  const result = await waitResult(env, TICKET_A);
  assert.equal(result.state, "succeeded");
  assert.equal(fs.existsSync(path.join(env.dir, "assets-ticket-" + TICKET_A + ".json")), false, "票据读出即删");
});

/* ---------- 赎回的基本纪律 ---------- */

test("ping：不需要窗口也不碰文件 → succeeded；开关关着 → 不写结果（关闭态零足迹），票据照样删除", async () => {
  const a = makeEnv({ windows: [] });
  assert.deepEqual(await redeem(a, pingBody(TICKET_A)), { v: 1, ticket: TICKET_A, state: "succeeded", at: T0 });
  const b = makeEnv({ cfg: { session_assets_enabled: false } });
  const name = writeTicket(b, pingBody(TICKET_B));
  b.sandbox.assetsRedeemTicket(name);
  await b.sandbox.assetsActionIdle();
  assert.equal(fs.existsSync(path.join(b.dir, name)), false, "票据照样删除");
  assert.equal(noResult(b, TICKET_B), true, "关闭态不写任何文件");
});

test("重放记忆满员逐出最旧：128 条容量是 DoS 防护，洪峰下最近 128 张票据仍在重放保护内，最早超出容量的失去保护", async () => {
  const env = makeEnv();
  for (let i = 1; i <= 130; i += 1) {
    env.state.clock = T0 + i;
    const id = hex32(i);
    env.sandbox.assetsRedeemTicket(writeTicket(env, pingBody(id), undefined, id));
  }
  await env.sandbox.assetsActionIdle();
  // 刚超出容量的最早两张（1、2）已被逐出：60 秒内重写按新票据赎回（容量取舍，分册 §5.2 记录）
  env.state.clock = T0 + 200;
  assert.equal((await redeem(env, pingBody(TICKET_A, { createdAt: T0 + 1 }), undefined, TICKET_A)).state, "succeeded", "被逐出的最旧票据不再有重放保护");
  // 容量内的票据照旧有保护：第 129、130 张（TICKET_B/C 没用上，直接用 hex32(129/130)）
  for (const i of [129, 130]) {
    const id = hex32(i);
    const r = await redeem(env, pingBody(id, { createdAt: T0 + i }), undefined, id);
    assert.deepEqual([r.state, r.error, r.reason], ["failed", "expired", "replayed"], "第 " + i + " 张");
  }
});

test("重放记忆只记通过校验的票据：畸形票洪峰挤不掉合法票据的重放保护（R2 P3-2 的锐化点）", async () => {
  const env = makeEnv();
  env.state.clock = T0 + 1;
  assert.equal((await redeem(env, pingBody(TICKET_A))).state, "succeeded");
  for (let i = 0; i < 128; i += 1) {
    env.state.clock = T0 + 2 + i;
    const id = hex32(200 + i);
    env.sandbox.assetsRedeemTicket(writeTicket(env, pingBody(id), '{"broken"', id));   // 解析失败：形状不过
    await env.sandbox.assetsActionIdle();
  }
  env.state.clock = T0 + 200;
  const r = await redeem(env, pingBody(TICKET_A, { createdAt: T0 + 1 }));
  assert.deepEqual([r.state, r.error, r.reason], ["failed", "expired", "replayed"], "畸形票不占容量，合法票据仍在保护内");
});

test("票据的 suggestedName 带冒号 → invalid_input/bad_ticket（Windows 的盘符 / 备用数据流语法，不进暂存）", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  for (const name of ["C:evil.txt", "a:b.png", ":x"]) {
    const r = await redeem(env, ticketBody("export", Object.assign({}, file, { name, ticket: undefined }), { ticket: hex32(70 + name.length) }));
    assert.deepEqual([r.state, r.error, r.reason], ["failed", "invalid_input", "bad_ticket"], name);
  }
});

test("票据不是普通文件或超过 4 KiB：不读、不写结果、不执行；超限的直接删除", async () => {
  const env = makeEnv();
  const name = writeTicket(env, { ticket: TICKET_A }, JSON.stringify(pingBody(TICKET_A)).padEnd(4097, " "));
  env.sandbox.assetsRedeemTicket(name);
  await env.sandbox.assetsActionIdle();
  assert.equal(fs.existsSync(path.join(env.dir, name)), false, "超限票据被删除");
  assert.equal(noResult(env, TICKET_A), true);
  const dirName = "assets-ticket-" + TICKET_B + ".json";
  fs.mkdirSync(path.join(env.dir, dirName));
  env.sandbox.assetsRedeemTicket(dirName);
  await env.sandbox.assetsActionIdle();
  assert.equal(noResult(env, TICKET_B), true, "目录不当作票据");
});

test("读出即删：赎回开始时票据文件就没了；单次有效", async () => {
  const env = makeEnv();
  const name = writeTicket(env, pingBody(TICKET_A));
  env.sandbox.assetsRedeemTicket(name);
  assert.equal(fs.existsSync(path.join(env.dir, name)), false);
  await env.sandbox.assetsActionIdle();
  env.sandbox.assetsRedeemTicket(name);   // 再来一次：文件已不在，什么都不发生
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_A).state, "succeeded");
  env.state.clock += 1000;
  env.sandbox.assetsRedeemTicket(name);
  await env.sandbox.assetsActionIdle();
  assert.equal(noResult(env, TICKET_A), true, "没有第二份结果");
});

test("重放：记忆期内同一张票据再写一次 → failed expired/replayed，不执行", async () => {
  const env = makeEnv();
  const target = refFile(env, "note.txt", "hello");
  assert.equal((await redeem(env, ticketBody("open", target))).state, "succeeded");
  env.state.clock += 2000;
  const again = await redeem(env, ticketBody("open", Object.assign({}, target, { createdAt: env.state.clock })));
  assert.equal(again.state, "failed");
  assert.equal(again.error, "expired");
  assert.equal(again.reason, "replayed");
  assert.equal(env.state.calls.openPath.length, 1, "只执行了一次");
});

test("票据形状矩阵：键集与类型逐项不对 → failed invalid_input/bad_ticket（文件已删、不执行）", async () => {
  const env = makeEnv();
  const target = refFile(env, "note.txt", "hello");
  const good = ticketBody("open", target);
  const without = (base, key) => { const b = Object.assign({}, base); delete b[key]; return b; };
  const with_ = (base, key, value) => Object.assign({}, base, { [key]: value });
  const goodAt = (id) => Object.assign({}, good, { ticket: id });
  const cases = [   // [说明, 按票据号构造 body 的函数, 原始文本]
    ["JSON 不合法", null, "{not json"],
    ["不是对象（数组）", null, "[1,2]"],
    ["不是对象（数值）", null, "42"],
    ["缺 suggestedName", (id) => without(goodAt(id), "suggestedName")],
    ["缺 path", (id) => without(goodAt(id), "path")],
    ["缺 sizeBytes", (id) => without(goodAt(id), "sizeBytes")],
    ["多一个键", (id) => with_(goodAt(id), "extra", 1)],
    ["v 不是 1", (id) => with_(goodAt(id), "v", 2)],
    ["ticket 与文件名不一致", (id) => with_(goodAt(id), "ticket", TICKET_B)],
    ["action 未知", (id) => with_(goodAt(id), "action", "exec")],
    ["ttlMs 不是 60000", (id) => with_(goodAt(id), "ttlMs", 30000)],
    ["createdAt 是字符串", (id) => with_(goodAt(id), "createdAt", String(T0))],
    ["sizeBytes 是负数", (id) => with_(goodAt(id), "sizeBytes", -1)],
    ["sizeBytes 不是整数", (id) => with_(goodAt(id), "sizeBytes", 1.5)],
    ["source 不在枚举里", (id) => with_(goodAt(id), "source", "link")],
    ["suggestedName 带正斜杠", (id) => with_(goodAt(id), "suggestedName", "a/b.txt")],
    ["suggestedName 带反斜杠", (id) => with_(goodAt(id), "suggestedName", "a\\b.txt")],
    ["suggestedName 是 .", (id) => with_(goodAt(id), "suggestedName", ".")],
    ["suggestedName 是 ..", (id) => with_(goodAt(id), "suggestedName", "..")],
    ["suggestedName 为空", (id) => with_(goodAt(id), "suggestedName", "")],
    ["suggestedName 超过 120 码元", (id) => with_(goodAt(id), "suggestedName", "n".repeat(121))],
    ["suggestedName 带控制字符", (id) => with_(goodAt(id), "suggestedName", "a\u0001b")],
    ["copy-path 却是暂存来源", (id) => Object.assign({}, goodAt(id), { action: "copy-path", source: "staged" })],
    ["ping 多带 path", (id) => Object.assign(pingBody(id), { path: target.path })],
  ];
  for (const [label, build, raw] of cases) {
    const id = hex32(1000 + cases.findIndex((c) => c[0] === label));   // 每条用自己的票据号：同一号再用会被当成重放
    const result = await redeem(env, build ? build(id) : null, raw, id);
    assert.equal(result.state, "failed", label);
    assert.equal(result.error, "invalid_input", label);
    assert.equal(result.reason, "bad_ticket", label);
    assert.equal(fs.existsSync(path.join(env.dir, "assets-ticket-" + id + ".json")), false, label + "：票据已删");
  }
  assert.equal(env.state.calls.openPath.length, 0);
});

test("时效：过期 → failed expired/ticket_ttl；创建时刻领先超过 5 秒 → 同；领先 3 秒内照常接受", async () => {
  const env = makeEnv();
  const stale = await redeem(env, pingBody(TICKET_A, { createdAt: T0 - 60001 }));
  assert.deepEqual([stale.state, stale.error, stale.reason], ["failed", "expired", "ticket_ttl"]);
  const future = await redeem(env, pingBody(TICKET_B, { createdAt: T0 + 5001 }));
  assert.deepEqual([future.state, future.error, future.reason], ["failed", "expired", "ticket_ttl"]);
  const ok = await redeem(env, pingBody(TICKET_C, { createdAt: T0 + 3000 }));
  assert.equal(ok.state, "succeeded");
});

test("开关：赎回时开关已关 → 票据删除、不写结果、不碰文件、不调接口（关闭态零足迹）", async () => {
  const env = makeEnv({ cfg: { session_assets_enabled: false } });
  const target = refFile(env, "note.txt", "hello");
  const name = writeTicket(env, ticketBody("open", target));
  env.sandbox.assetsRedeemTicket(name);
  await env.sandbox.assetsActionIdle();
  assert.equal(fs.existsSync(path.join(env.dir, name)), false, "票据已删");
  assert.equal(noResult(env, TICKET_A), true, "不写结果");
  assert.equal(env.state.calls.openPath.length, 0);
  assert.equal(fs.readFileSync(target.path, "utf8"), "hello");
});

test("票据是符号链接：不跟随、不读、不写结果", { skip: SKIP_SYMLINK }, async () => {
  const env = makeEnv();
  const elsewhere = refFile(env, "elsewhere.json", JSON.stringify(pingBody(TICKET_A)));
  const name = "assets-ticket-" + TICKET_A + ".json";
  fs.symlinkSync(elsewhere.path, path.join(env.dir, name), "file");
  env.sandbox.assetsRedeemTicket(name);
  await env.sandbox.assetsActionIdle();
  assert.equal(noResult(env, TICKET_A), true);
  assert.equal(fs.readFileSync(elsewhere.path, "utf8").length > 2, true, "链接指向的文件原样留着");
});

test("窗口：受信主窗口 0 个或 2 个 → failed multi_window，不碰文件；恰好 1 个才执行", async () => {
  const none = makeEnv({ windows: [] });
  const file = refFile(none, "note.txt", "hello");
  const r0 = await redeem(none, ticketBody("open", file));
  assert.deepEqual([r0.state, r0.error], ["failed", "multi_window"]);
  assert.equal(none.state.calls.openPath.length, 0);
  const two = makeEnv({ windows: [{ id: 7 }, { id: 8 }] });
  const r2 = await redeem(two, ticketBody("open", file));
  assert.deepEqual([r2.state, r2.error], ["failed", "multi_window"]);
  assert.equal(two.state.calls.openPath.length, 0);
  const counted1 = makeEnv({ windows: [{ id: 7 }, { id: 8, external: true }, { id: 9, notMain: true }] });
  const r1 = await redeem(counted1, ticketBody("open", file));
  assert.equal(r1.state, "succeeded", "外部页与非主窗口状态不计入");
});

/* ---------- 路径规则（两套平台各一张表） ---------- */

test("路径形状 · POSIX：绝对、规范化后与自身相同、不以 // 开头、无控制字符、不超长", () => {
  const env = makeEnv();
  const check = (p) => env.sandbox.assetsPathCheck(p, POSIX);
  for (const bad of ["", "relative.txt", "/a/../b", "/a/./b", "/a//b", "/a/b/", "//server/share", "/a/b\u0000c", "/a/b\n", "/" + "x".repeat(4096), 42, null]) {
    assert.equal(check(bad), "invalid_path", JSON.stringify(bad));
  }
  for (const ok of ["/", "/a/b.txt", "/Users/x/文件 名.txt", "/a/.hidden", "/a/..b", "/" + "x".repeat(4095)]) {
    assert.equal(check(ok), null, JSON.stringify(ok));
  }
});

test("路径形状 · win32：只认「盘符 + 分隔符」的绝对路径；UNC、设备命名空间、备用数据流、保留设备名、盘符相对、根相对都拒绝", () => {
  const env = makeEnv();
  const check = (p) => env.sandbox.assetsPathCheck(p, WIN);
  for (const bad of ["C:foo", "\\foo", "\\\\server\\share\\x", "\\\\?\\C:\\x", "\\\\.\\C:\\x", "C:\\x:stream", "C:\\x::$DATA",
    "c:\\x:ads", "C:\\CON", "C:\\foo\\nul.txt", "C:\\com1", "C:\\x\\con.docx", "C:\\lpt9 ", "C:\\a\\..\\b", "C:\\a\\.\\b", "C:\\a\\\\b",
    "C:/a/b", "C:\\a\\b\\", "C:", "D:relative"]) {
    assert.equal(check(bad), "invalid_path", JSON.stringify(bad));
  }
  for (const ok of ["C:\\", "D:\\a\\b.txt", "c:\\users\\x", "C:\\a\\console.txt", "C:\\CONSOLE.txt", "C:\\x\\nulx.txt"]) {
    assert.equal(check(ok), null, JSON.stringify(ok));
  }
});

test("拒绝清单 · POSIX：家目录下的敏感目录、系统设备目录、敏感文件名，不分大小写；别处的同名文件不拒", () => {
  const env = makeEnv();
  const home = "/Users/tester";
  const deny = (p) => env.sandbox.assetsDenyCheck(p, POSIX, {}, home);
  for (const p of ["/Users/tester/.zcode/cli/x.json", "/users/TESTER/.SSH/id_rsa", "/Users/tester/.aws/credentials",
    "/Users/tester/.config/gcloud/a", "/Users/tester/.docker/a", "/Users/tester/Library/Keychains/login.keychain-db",
    "/Users/tester/.local/share/keyrings/x", "/Users/tester/.AWS/notes.txt", "/Users/TESTER/.DOCKER/x.yml", "/dev/zero", "/proc/self/environ",
    "/sys/x", "/tmp/cert.pem", "/tmp/id_ed25519_pub",
    "/tmp/.envrc", "/tmp/.netrc", "/tmp/creds/credentials", "/tmp/server.key", "/tmp/site.p12", "/tmp/a.pfx", "/tmp/vault.kdbx",
    "/tmp/id_rsa.txt", "/tmp/id_ecdsa_backup"]) {
    assert.equal(deny(p), "deny_list", p);
  }
  for (const ok of ["/Users/other/.ssh/x", "/Users/tester/.sshrc", "/Users/tester/projects/cert.pem.txt", "/tmp/environment.txt",
    "/tmp/credentials.txt", "/tmp/rsa_id.txt", "/tmp/my.env.example.txt"]) {
    assert.equal(deny(ok), null, ok);
  }
  assert.equal(env.sandbox.assetsDenyCheck("/Users/tester/.ssh/x", POSIX, {}, null), null, "取不到家目录时不按家目录猜");
  assert.equal(env.sandbox.assetsDenyCheck("/dev/zero", POSIX, {}, null), "deny_list", "系统目录与家目录无关");
});

test("拒绝清单 · win32：凭据目录按环境变量；每一段尾部的点与空格绕不过", () => {
  const env = makeEnv();
  const vars = { APPDATA: "C:\\Users\\t\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\t\\AppData\\Local" };
  const deny = (p) => env.sandbox.assetsDenyCheck(p, WIN, vars, "C:\\Users\\t");
  for (const p of ["C:\\Users\\t\\AppData\\Roaming\\Microsoft\\Credentials\\a", "c:\\users\\t\\appdata\\roaming\\microsoft\\protect\\a",
    "C:\\Users\\t\\AppData\\Local\\Microsoft\\Credentials\\a", "C:\\Users\\t\\AppData\\Local\\Microsoft\\Protect\\S-1\\a",
    "C:\\Users\\t\\.SSH.\\id_rsa.", "C:\\Users\\t\\.aws\\x", "C:\\tmp\\a.PEM", "C:\\tmp\\.env.", "C:\\tmp\\credentials"]) {
    assert.equal(deny(p), "deny_list", p);
  }
  for (const ok of ["C:\\Users\\t\\AppData\\Roaming\\Microsoft\\Other\\a", "C:\\tmp\\a.pem.txt", "C:\\dev\\zero", "C:\\Users\\t\\Documents\\a"]) {
    assert.equal(deny(ok), null, ok);
  }
});

test("拒绝清单在执行链上：文件引用落在拒绝清单里 → failed denied/deny_list，不交给系统接口", async () => {
  const env = makeEnv();
  const secret = path.join(env.home, ".ssh");
  fs.mkdirSync(secret, { recursive: true });
  const file = path.join(secret, "id_test_key");
  fs.writeFileSync(file, "not really a key");
  const target = { path: file, sizeBytes: 16, name: "id_test_key", staged: false };
  const result = await redeem(env, ticketBody("copy-path", target));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "denied", "deny_list"]);
  assert.equal(env.state.calls.writeText.length, 0);
});

/* ---------- 可执行 / 脚本后缀 ---------- */

test("可执行后缀：本平台的表命中；大小写、全角（NFKC）、尾部的点与空格都绕不过；别平台的表不在本平台生效", () => {
  const env = makeEnv();
  const impl = IS_WIN ? WIN : POSIX;
  const isExec = (p) => env.sandbox.assetsIsExecutablePath(p, impl);
  const table = execTable(PLATFORM);
  assert.ok(table.length > 0);
  for (const ext of table) {
    assert.equal(isExec(impl.join(impl.sep, "dir", "x." + ext)), true, ext);
    assert.equal(isExec(impl.join(impl.sep, "dir", "x." + ext.toUpperCase())), true, ext + " 大小写");
  }
  assert.ok(["darwin", "win32", "linux"].every((p) => execTable(p).includes("jar")), "jar 在三张表里都有");
  assert.equal(isExec(impl.join(impl.sep, "dir", "x.ｊａｒ")), true, "全角字母按 NFKC 归一");
  if (!IS_WIN) {
    assert.equal(isExec("/dir/x.jar."), true, "尾部的点");
    assert.equal(isExec("/dir/x.jar "), true, "尾部的空格");
  }
  const foreign = PLATFORM === "win32" ? "command" : "bat";
  assert.equal(isExec(impl.join(impl.sep, "dir", "x." + foreign)), false, "别平台的后缀");
  for (const ok of ["x.jar.txt", "x.txt", "jar", "/dir.command/x.txt"]) {
    assert.equal(isExec(IS_WIN ? WIN.join("C:\\", ok) : POSIX.join("/", ok)), false, ok);
  }
});

/* ---------- 真实文件 ---------- */

test("真实文件：不存在 → local_missing；符号链接、目录、管道 → unavailable/not_regular_file；都不交给系统接口", async (t) => {
  const env = makeEnv();
  const missing = { path: path.join(real(env.work), "nope.txt"), sizeBytes: 0, name: "nope.txt", staged: false };
  const r1 = await redeem(env, ticketBody("open", missing));
  assert.deepEqual([r1.state, r1.error], ["failed", "local_missing"]);
  const dirTarget = { path: real(env.work), sizeBytes: 0, name: "work", staged: false };
  const r2 = await redeem(env, ticketBody("open", Object.assign({}, dirTarget, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "unavailable", "not_regular_file"]);
  if (IS_WIN) return t.diagnostic("Windows 上不建符号链接与管道：这两条由 POSIX 平台覆盖");
  const realFile = refFile(env, "real.txt", "hello");
  const link = path.join(env.work, "link.txt");
  fs.symlinkSync(realFile.path, link, "file");
  const r3 = await redeem(env, ticketBody("open", { path: link, sizeBytes: 5, name: "link.txt", staged: false, ticket: TICKET_C }));
  assert.deepEqual([r3.state, r3.error, r3.reason], ["failed", "unavailable", "not_regular_file"]);
  const fifo = path.join(env.work, "pipe");
  execFileSync("mkfifo", [fifo]);
  const r4 = await redeem(env, ticketBody("open", { path: fifo, sizeBytes: 0, name: "pipe", staged: false, ticket: hex32(4) }));
  assert.deepEqual([r4.state, r4.error, r4.reason], ["failed", "unavailable", "not_regular_file"]);
  assert.equal(env.state.calls.openPath.length, 0);
});

test("大小：与票据不符 → changed/size_mismatch；超过上限 → too_large", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const r1 = await redeem(env, ticketBody("open", Object.assign({}, file, { sizeBytes: file.sizeBytes + 1 })));
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "changed", "size_mismatch"]);
  const big = path.join(env.work, "big.bin");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, 33 * 1024 * 1024);   // 稀疏文件：不真写 33 MiB
  const r2 = await redeem(env, ticketBody("open", { path: real(big), sizeBytes: 33 * 1024 * 1024, name: "big.bin", staged: false, ticket: TICKET_B }));
  assert.deepEqual([r2.state, r2.error], ["failed", "too_large"]);
  assert.equal(env.state.calls.openPath.length, 0);
});

test("赎回前的换文件：写票据之后文件被截短 → changed；换成符号链接 → not_regular_file；都不执行", async (t) => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const body = ticketBody("open", file);
  fs.writeFileSync(file.path, "hey");   // 票据还写着 5 字节
  const r1 = await redeem(env, body);
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "changed", "size_mismatch"]);
  if (IS_WIN) return t.diagnostic("Windows 上不建符号链接：这一条由 POSIX 平台覆盖");
  const other = refFile(env, "other.txt", "other");
  fs.rmSync(file.path);
  fs.symlinkSync(other.path, file.path, "file");
  const r2 = await redeem(env, ticketBody("open", Object.assign({}, file, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "unavailable", "not_regular_file"]);
  assert.equal(env.state.calls.openPath.length, 0);
});

/* ---------- 暂存 ---------- */

test("暂存：路径不是 <运行目录>/assets-staging/<ticket>/<name> → denied/outside_staging；形状对才执行，且交给系统的是真实路径", async () => {
  const env = makeEnv();
  const stray = refFile(env, "stray.png", "png");
  const r1 = await redeem(env, ticketBody("open", { path: stray.path, sizeBytes: 3, name: "stray.png", staged: true }));
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "denied", "outside_staging"]);
  const inA = stagedFile(env, TICKET_A, "shot.png", "png");   // 文件在 <TICKET_A>/ 下，票据却自称 TICKET_B
  const r2 = await redeem(env, ticketBody("open", Object.assign({}, inA, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "denied", "outside_staging"], "票据号与目录名不一致");
  const stagedOk = stagedFile(env, TICKET_C, "shot.png", "png");
  const r3 = await redeem(env, ticketBody("open", Object.assign({}, stagedOk, { ticket: TICKET_C })));
  assert.equal(r3.state, "succeeded");
  assert.deepEqual(env.state.calls.openPath, [real(stagedOk.path)]);
});

test("暂存：票据目录被换成指向别处的符号链接 → 真实路径对不上 → denied/outside_staging", { skip: SKIP_SYMLINK }, async () => {
  const env = makeEnv();
  const elsewhere = path.join(env.work, "elsewhere");
  fs.mkdirSync(elsewhere);
  const outside = path.join(elsewhere, "shot.png");
  fs.writeFileSync(outside, "png");
  const staging = path.join(env.dir, "assets-staging");
  fs.mkdirSync(staging, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(staging, TICKET_A), "dir");
  const target = { path: path.join(staging, TICKET_A, "shot.png"), sizeBytes: 3, name: "shot.png", staged: true, ticket: TICKET_A };
  const result = await redeem(env, ticketBody("open", target));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "denied", "outside_staging"]);
  assert.equal(env.state.calls.openPath.length, 0);
});

test("启动清理：上一代留下的暂存目录整目录删除", () => {
  const dir = tmp("zu-assets-actions-pre-");
  fs.mkdirSync(path.join(dir, "assets-staging", "abc"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets-staging", "abc", "x.png"), "x");
  fs.writeFileSync(path.join(dir, ".assets-result.tmp.1.abc"), "{");
  fs.writeFileSync(path.join(dir, ".assets-keep.json"), "{}");
  makeEnv({ dir });
  assert.equal(fs.existsSync(path.join(dir, "assets-staging")), false);
  assert.equal(fs.existsSync(path.join(dir, ".assets-result.tmp.1.abc")), false, "写到一半的临时文件一并清掉");
  assert.equal(fs.existsSync(path.join(dir, ".assets-keep.json")), true, "不是临时文件的照留");
  fs.writeFileSync(path.join(dir, ".assets-req.tmp.other"), "{}");
  makeEnv({ dir });
  assert.equal(fs.existsSync(path.join(dir, ".assets-req.tmp.other")), true, "别的写入方的临时文件不归主进程这一段清");
});

/* ---------- 四个动作 ---------- */

test("打开：普通文件 → shell.openPath(真实路径) 恰一次并记成功；返回错误串或抛异常 → unavailable/open_failed，错误串不进日志", async () => {
  const a = makeEnv();
  const file = refFile(a, "note.txt", "hello");
  assert.equal((await redeem(a, ticketBody("open", file))).state, "succeeded");
  assert.deepEqual(a.state.calls.openPath, [file.path]);
  const b = makeEnv();
  b.state.openResult = "Failed to open path " + file.path + " (no application)";
  const r2 = await redeem(b, ticketBody("open", Object.assign({}, file, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "unavailable", "open_failed"]);
  assert.equal(b.state.logs.join("\n").includes("Failed to open"), false, "系统接口的错误串不进日志");
  const c = makeEnv();
  c.state.openResult = () => { throw new Error("boom " + file.path); };
  const r3 = await redeem(c, ticketBody("open", Object.assign({}, file, { ticket: TICKET_C })));
  assert.deepEqual([r3.state, r3.error, r3.reason], ["failed", "unavailable", "open_failed"]);
  assert.equal(c.state.logs.join("\n").includes("boom"), false);
});

test("打开：可执行 / 脚本后缀 → denied/executable_file，不调 shell.openPath；同一个文件另存为不受限", async () => {
  const env = makeEnv();
  const file = refFile(env, "run.jar", "PK");
  const r1 = await redeem(env, ticketBody("open", file));
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "denied", "executable_file"]);
  assert.equal(env.state.calls.openPath.length, 0);
  const dest = path.join(real(env.work), "copy.jar");
  env.state.saveAnswer = () => ({ canceled: false, filePath: dest });
  const r2 = await redeem(env, ticketBody("export", Object.assign({}, file, { ticket: TICKET_B })));
  assert.equal(r2.state, "succeeded");
  assert.equal(fs.readFileSync(dest, "utf8"), "PK");
});

test("打开：没有扩展名但带可执行位的文件 → denied/executable_file，不调 shell.openPath；去掉可执行位的脚本文本照常打开；定位不受限", { skip: IS_WIN ? "Windows 没有可执行位：跳过" : false }, async () => {
  const env = makeEnv();
  const file = refFile(env, "build-bin", "#!/bin/sh\necho hi\n");
  fs.chmodSync(file.path, 0o755);
  const r1 = await redeem(env, ticketBody("open", file));
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "denied", "executable_file"]);
  assert.equal(env.state.calls.openPath.length, 0);
  assert.equal((await redeem(env, ticketBody("reveal", Object.assign({}, file, { ticket: TICKET_B })))).state, "succeeded");
  const b = makeEnv();
  const text = refFile(b, "notes.txt", "#!/bin/sh\necho hi\n");
  assert.equal((await redeem(b, ticketBody("open", text))).state, "succeeded", "带 shebang 但没有可执行位的文本文件照常打开（交给编辑器）");
  assert.equal(b.state.calls.messageBox.length, 0);
});

test("打开：HTML / SVG 这类网页文件先问一次——默认与 Esc 都是取消（不调 shell.openPath、结果 cancelled），选打开才交给系统；其余动作不问", async () => {
  const a = makeEnv();
  const page = refFile(a, "report.html", "<p>hi</p>");
  a.state.replaceAnswer = 0;
  const r1 = await redeem(a, ticketBody("open", page));
  assert.equal(r1.state, "cancelled");
  assert.equal(a.state.calls.openPath.length, 0);
  assert.equal(a.state.calls.messageBox.length, 1);
  const box = a.state.calls.messageBox[0];
  assert.equal(box.type, "warning");
  assert.deepEqual(Array.from(box.buttons), ["Cancel", "Open"]);
  assert.equal(box.defaultId, 0);
  assert.equal(box.cancelId, 0);
  assert.equal(JSON.stringify(box).includes(page.path), false, "确认框的文字里不出现路径");
  a.state.replaceAnswer = 1;
  const r2 = await redeem(a, ticketBody("open", Object.assign({}, page, { ticket: TICKET_B })));
  assert.equal(r2.state, "succeeded");
  assert.deepEqual(a.state.calls.openPath, [page.path]);
  const names = ["a.svg", "b.SVG", "c.htm", "d.xhtml", "e.mhtml", "f.webarchive", "g.svgz", "h.ＨＴＭＬ"];
  if (!IS_WIN) names.push("i.html ", "j.html.");   // 结尾的空格与点：系统不替我们吞掉，判断时要自己去掉
  for (const name of names) {
    const env = makeEnv();
    env.state.replaceAnswer = 0;
    const r = await redeem(env, ticketBody("open", refFile(env, name, "x")));
    assert.equal(r.state, "cancelled", name);
    assert.equal(env.state.calls.messageBox.length, 1, name);
    assert.equal(env.state.calls.openPath.length, 0, name);
  }
  const staged = makeEnv();
  staged.state.replaceAnswer = 0;
  const shot = stagedFile(staged, TICKET_A, "preview.svg", "<svg/>");
  assert.equal((await redeem(staged, ticketBody("open", shot))).state, "cancelled", "附件（暂存来源）同样先问");
  assert.equal(staged.state.calls.messageBox.length, 1);
  const b = makeEnv();
  const page2 = refFile(b, "report.html", "<p>hi</p>");
  assert.equal((await redeem(b, ticketBody("reveal", page2))).state, "succeeded");
  assert.equal((await redeem(b, ticketBody("copy-path", Object.assign({}, page2, { ticket: TICKET_B })))).state, "succeeded");
  assert.equal(b.state.calls.messageBox.length, 0, "定位与复制路径不执行内容，不问");
  const plain = makeEnv();
  assert.equal((await redeem(plain, ticketBody("open", refFile(plain, "notes.txt", "x")))).state, "succeeded");
  assert.equal(plain.state.calls.messageBox.length, 0, "普通文件不问");
  const c = makeEnv();
  c.sandbox.dialog.showMessageBox = async () => { throw new Error("no window " + page.path); };
  const r3 = await redeem(c, ticketBody("open", refFile(c, "r.html", "x")));
  assert.equal(r3.state, "cancelled", "问不成就不打开");
  assert.equal(c.state.calls.openPath.length, 0);
  assert.equal(c.state.logs.join("\n").includes("no window"), false, "确认框的错误串不进日志");
});

test("定位：文件引用 → shell.showItemInFolder(真实路径) 一次并记成功；暂存来源 → denied/no_original_file", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  assert.equal((await redeem(env, ticketBody("reveal", file))).state, "succeeded");
  assert.deepEqual(env.state.calls.showItemInFolder, [file.path]);
  const staged = stagedFile(env, TICKET_B, "shot.png", "png");
  const r2 = await redeem(env, ticketBody("reveal", Object.assign({}, staged, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "denied", "no_original_file"]);
  assert.equal(env.state.calls.showItemInFolder.length, 1);
});

test("复制路径：clipboard.writeText(真实路径) 一次并记成功", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  assert.equal((await redeem(env, ticketBody("copy-path", file))).state, "succeeded");
  assert.deepEqual(env.state.calls.writeText, [file.path]);
});

/* ---------- 另存为 ---------- */

test("另存为：取消 → cancelled，磁盘上没有任何新文件，也不问覆盖", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  env.state.saveAnswer = () => ({ canceled: true, filePath: path.join(destDir, "out.txt") });
  const result = await redeem(env, ticketBody("export", file));
  assert.equal(result.state, "cancelled");
  assert.equal(result.error, undefined);
  assert.deepEqual(listing(destDir), []);
  assert.equal(env.state.calls.messageBox.length, 0);
});

test("另存为：保存面板的选项——默认名就是票据里的名字（至多 120 码元）、带建立目录与覆盖提示两个属性", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  env.state.saveAnswer = () => ({ canceled: true });
  await redeem(env, ticketBody("export", Object.assign({}, file, { name: "n".repeat(116) + ".txt" })));
  assert.equal(env.state.calls.saveDialog.length, 1);
  assert.equal(env.state.calls.saveDialog[0].defaultPath, "n".repeat(116) + ".txt");
  assert.deepEqual(Array.from(env.state.calls.saveDialog[0].properties), ["createDirectory", "showOverwriteConfirmation"]);
});

test("另存为：新路径 → 内容逐字节等于源文件、临时文件不残留、结果 succeeded 且不含路径", async () => {
  const env = makeEnv();
  const content = Buffer.alloc(3 * 1024 * 1024 + 17);   // 跨过 1 MiB 的拷贝块
  for (let i = 0; i < content.length; i += 1) content[i] = i % 251;
  const file = refFile(env, "big.bin", content);
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, "out.bin");
  env.state.saveAnswer = () => ({ canceled: false, filePath: dest });
  const result = await redeem(env, ticketBody("export", file));
  assert.equal(result.state, "succeeded");
  assert.deepEqual(fs.readFileSync(dest), content);
  assert.deepEqual(listing(destDir), ["out.bin"]);
  assert.equal(JSON.stringify(result).includes(dest), false, "结果里没有路径");
  assert.equal(JSON.stringify(result).includes("out.bin"), false, "结果里没有文件名");
});

test("另存为：目标已存在 → 先问一次（默认与 Esc 都是取消）；选替换才覆盖并沿用原权限位；选取消原文件不变", async () => {
  const a = makeEnv();
  const file = refFile(a, "note.txt", "new content");
  const destDir = path.join(a.work, "dest");
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, "out.txt");
  fs.writeFileSync(dest, "OLD");
  if (!IS_WIN) fs.chmodSync(dest, 0o640);
  a.state.saveAnswer = () => ({ canceled: false, filePath: dest });
  a.state.replaceAnswer = 0;
  const r1 = await redeem(a, ticketBody("export", file));
  assert.equal(r1.state, "cancelled");
  assert.equal(fs.readFileSync(dest, "utf8"), "OLD");
  assert.deepEqual(listing(destDir), ["out.txt"]);
  assert.equal(a.state.calls.messageBox.length, 1);
  const box = a.state.calls.messageBox[0];
  assert.equal(box.type, "warning");
  assert.deepEqual(Array.from(box.buttons), ["Cancel", "Replace"]);   // 沙箱里建出来的数组原型不同：先搬出来再比
  assert.equal(box.defaultId, 0);
  assert.equal(box.cancelId, 0);
  a.state.replaceAnswer = 1;
  const r2 = await redeem(a, ticketBody("export", Object.assign({}, file, { ticket: TICKET_B })));
  assert.equal(r2.state, "succeeded");
  assert.equal(fs.readFileSync(dest, "utf8"), "new content");
  if (!IS_WIN) assert.equal(fs.statSync(dest).mode & 0o777, 0o640, "沿用原文件的权限位");
  assert.deepEqual(listing(destDir), ["out.txt"]);
});

test("另存为：目标是符号链接或目录 → denied/unsafe_destination，不写穿、不留临时文件", { skip: SKIP_SYMLINK }, async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "new content");
  const victim = refFile(env, "victim.txt", "VICTIM");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  const link = path.join(destDir, "out.txt");
  fs.symlinkSync(victim.path, link, "file");
  env.state.saveAnswer = () => ({ canceled: false, filePath: link });
  const r1 = await redeem(env, ticketBody("export", file));
  assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "denied", "unsafe_destination"]);
  assert.equal(fs.readFileSync(victim.path, "utf8"), "VICTIM", "没有顺着符号链接写穿");
  assert.equal(env.state.calls.messageBox.length, 0);
  const destSub = path.join(destDir, "sub");
  fs.mkdirSync(destSub);
  env.state.saveAnswer = () => ({ canceled: false, filePath: destSub });
  const r2 = await redeem(env, ticketBody("export", Object.assign({}, file, { ticket: TICKET_B })));
  assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "denied", "unsafe_destination"]);
  assert.deepEqual(listing(destDir), ["out.txt", "sub"]);
});

test("另存为：目标就是源文件 → denied/same_file，不问覆盖", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  env.state.saveAnswer = () => ({ canceled: false, filePath: file.path });
  const result = await redeem(env, ticketBody("export", file));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "denied", "same_file"]);
  assert.equal(env.state.calls.messageBox.length, 0);
  assert.equal(fs.readFileSync(file.path, "utf8"), "hello");
});

test("受信主窗口：已销毁的、或者不是本机页面的主窗口不计数 → multi_window；好的窗口恰好剩一个才执行", async () => {
  const seed = makeEnv();
  const file = refFile(seed, "note.txt", "hello");   // 只借一个真实文件；下面每个环境各建各的窗口表
  const cases = [
    ["只有一个是已销毁的主窗口", [{ id: 7, isDestroyed: () => true }], ["failed", "multi_window", undefined]],
    ["只有一个是外部页面的窗口", [{ id: 7, external: true }], ["failed", "multi_window", undefined]],
    ["一个好的加一个已销毁的", [{ id: 7 }, { id: 8, isDestroyed: () => true }], ["succeeded", undefined, undefined]],
    ["一个好的加一个外部页面的", [{ id: 7 }, { id: 8, external: true }], ["succeeded", undefined, undefined]],
  ];
  for (const [index, [label, windows, expected]] of cases.entries()) {
    const env = makeEnv({ windows });
    const r = await redeem(env, ticketBody("open", Object.assign({}, file, { ticket: hex32(60 + index) })));
    assert.deepEqual([r.state, r.error, r.reason], expected, label);
    assert.equal(env.state.calls.openPath.length, expected[0] === "succeeded" ? 1 : 0, label);
  }
});

test("另存为的目标路径形状：与引用路径同一套规则（绝对、规范化、结尾不带分隔符、无控制字符；Windows 不带备用数据流与保留设备名），只多放开 UNC", () => {
  const env = makeEnv({ fakeWatch: true });
  const check = (p, impl) => env.sandbox.assetsDestCheck(p, impl);
  const long = "a".repeat(4097);
  for (const p of ["/Users/t/out.txt", "/tmp/a b/c.png", "/out.txt", "/"]) assert.equal(check(p, POSIX), null, p);
  for (const p of ["", "out.txt", "./out.txt", "/tmp/x/../out.txt", "/tmp/./out.txt", "/tmp//out.txt", "/tmp/out.txt/", "/tmp/\u0001", long, null, 5, {}]) {
    assert.equal(check(p, POSIX), "invalid_path", String(p));
  }
  for (const p of ["C:\\Users\\t\\out.txt", "D:\\a b\\c.png", "C:\\out.txt", "C:\\", "\\\\server\\share\\out.txt", "\\\\server\\share\\d\\e.txt"]) {
    assert.equal(check(p, WIN), null, p);
  }
  for (const p of ["", "out.txt", "C:out.txt", "\\out.txt", "C:\\tmp\\x\\..\\out.txt", "C:\\tmp\\.\\out.txt", "C:\\tmp\\\\out.txt", "C:\\tmp\\out.txt\\",
    "C:\\tmp\\out.txt:stream", "C:\\con.txt", "C:\\x\\nul.log", "C:\\x\\COM1.txt", "C:\\x\\lpt9 .txt", "\\\\.\\C\\x.txt", "\\\\?\\C:\\x\\y.txt",
    "\\\\?\\UNC\\server\\share\\x.txt", "\\\\server\\share\\x.txt:stream", "\\\\server\\con\\x.txt", "C:\\tmp\\out\u0001.txt", "C:\\" + long,
    "//server/share/x.txt"]) {
    assert.equal(check(p, WIN), "invalid_path", p);
  }
  /* 引用路径不放开 UNC：同一个函数、同一个入参，差在第三个参数 */
  assert.equal(env.sandbox.assetsPathCheck("\\\\server\\share\\out.txt", WIN), "invalid_path");
  assert.equal(env.sandbox.assetsPathCheck("\\\\server\\share\\out.txt", WIN, true), null);
});

test("另存为：面板回的路径不合形状（带 .. 段）→ denied/invalid_path，不问覆盖、不写盘", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  env.state.saveAnswer = () => ({ canceled: false, filePath: destDir + "/../dest/out.txt" });   // 字符串拼接：不替它规范化
  const r = await redeem(env, ticketBody("export", file));
  assert.deepEqual([r.state, r.error, r.reason], ["failed", "denied", "invalid_path"]);
  assert.deepEqual(listing(destDir), []);
  assert.equal(env.state.calls.messageBox.length, 0);
});

test("另存为：拷贝途中源文件被截短（读到一半就没得读）→ changed/size_mismatch，目标不产生、不留临时文件", async () => {
  let reads = 0;
  const env = makeEnv({ hooks: { readSync: (fd, buffer, offset, length, position) => {
    if (position !== null) return fs.readSync(fd, buffer, offset, length, position);   // 票据读取照常；拷贝用的是顺序读（position 为 null）
    reads += 1;
    return reads > 1 ? 0 : fs.readSync(fd, buffer, offset, length, position);
  } } });
  const file = refFile(env, "big.bin", Buffer.alloc(1024 * 1024 + 4096));   // 要读两块，第二块读不到
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, "out.bin");
  env.state.saveAnswer = () => ({ canceled: false, filePath: dest });
  const r = await redeem(env, ticketBody("export", file));
  assert.deepEqual([r.state, r.error, r.reason], ["failed", "changed", "size_mismatch"]);
  assert.equal(reads, 2);
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(listing(destDir), []);
});

test("另存为：面板关闭之后目标才冒出来 → denied/unsafe_destination（没经用户确认不覆盖），冒出来的文件原样留着", async () => {
  const hook = { dest: null };
  const env = makeEnv({ hooks: { fsyncSync: (fd) => { fs.fsyncSync(fd); if (hook.dest) fs.writeFileSync(hook.dest, "APPEARED"); } } });
  const file = refFile(env, "note.txt", "hello");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  hook.dest = path.join(destDir, "out.txt");   // 落盘与改名之间，目标被别处建出来
  const dest = hook.dest;
  env.state.saveAnswer = () => ({ canceled: false, filePath: dest });
  const result = await redeem(env, ticketBody("export", file));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "denied", "unsafe_destination"]);
  assert.equal(fs.readFileSync(dest, "utf8"), "APPEARED");
  assert.deepEqual(listing(destDir), ["out.txt"]);
});

test("另存为：写不进去（目标所在的「目录」其实是个文件）→ unavailable/write_failed，不留临时文件", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const notDir = refFile(env, "not-a-dir", "x");
  env.state.saveAnswer = () => ({ canceled: false, filePath: path.join(notDir.path, "out.txt") });
  const result = await redeem(env, ticketBody("export", file));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "unavailable", "write_failed"]);
  assert.deepEqual(listing(real(env.work)).filter((n) => n.includes(".tmp")), []);
});

test("另存为：源文件在面板开着的时候被改了 → changed/size_mismatch，目标不产生", async () => {
  const env = makeEnv();
  const file = refFile(env, "note.txt", "hello");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  const dest = path.join(destDir, "out.txt");
  env.state.saveAnswer = () => { fs.writeFileSync(file.path, "changed!"); return { canceled: false, filePath: dest }; };
  const result = await redeem(env, ticketBody("export", file));
  assert.deepEqual([result.state, result.error, result.reason], ["failed", "changed", "size_mismatch"]);
  assert.deepEqual(listing(destDir), []);
});

/* ---------- 串行、排队、日志 ---------- */

test("串行：一次只执行一个动作；后面排队的票据轮到时已过期 → failed expired/ticket_ttl", async () => {
  const env = makeEnv();
  const first = refFile(env, "first.txt", "first");
  const second = refFile(env, "second.txt", "second");
  const destDir = path.join(env.work, "dest");
  fs.mkdirSync(destDir);
  let release = null;
  env.state.saveAnswer = () => new Promise((resolve) => { release = () => resolve({ canceled: false, filePath: path.join(destDir, "first.txt") }); });
  const nameA = writeTicket(env, ticketBody("export", Object.assign({}, first, { ticket: TICKET_A })));
  env.sandbox.assetsRedeemTicket(nameA);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof release, "function", "第一个动作停在保存面板上");
  const nameB = writeTicket(env, ticketBody("open", Object.assign({}, second, { ticket: TICKET_B })));
  env.sandbox.assetsRedeemTicket(nameB);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.state.calls.openPath.length, 0, "后面的排队，不抢");
  env.state.clock += 61001;
  release();
  await env.sandbox.assetsActionIdle();
  assert.equal(readResult(env, TICKET_A).state, "succeeded");
  const late = readResult(env, TICKET_B);
  assert.deepEqual([late.state, late.error, late.reason], ["failed", "expired", "ticket_ttl"]);
  assert.equal(env.state.calls.openPath.length, 0);
});

test("结果与日志：键集随状态而定、不含路径与文件名；日志只有票据号与结果码", async () => {
  const env = makeEnv();
  const file = refFile(env, "secret-name.txt", "hello");
  const ok = await redeem(env, ticketBody("open", file));
  assert.deepEqual(Object.keys(ok).sort(), ["at", "state", "ticket", "v"]);
  const bad = await redeem(env, ticketBody("open", Object.assign({}, file, { sizeBytes: 99, ticket: TICKET_B })));
  assert.deepEqual(Object.keys(bad).sort(), ["at", "error", "reason", "state", "ticket", "v"]);
  const logs = env.state.logs.join("\n");
  assert.equal(logs.includes(file.path), false, "日志里没有路径");
  assert.equal(logs.includes("secret-name"), false, "日志里没有文件名");
  assert.ok(logs.includes(TICKET_A + " -> succeeded"), "日志有票据号与结果");
  assert.ok(logs.includes(TICKET_B + " -> failed:changed/size_mismatch"), "日志有错误码与原因标记");
});
