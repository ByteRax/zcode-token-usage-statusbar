"use strict";
/* tests/community-local.test.cjs —— T065 本地收藏与已读／最近访问存储（plugins/zcode-token-usage-statusbar/
 * community-local.cjs）。全部本地临时目录或内存 fs 桩：零真实网络、零 gh（本模块构造上无任何子进程，
 * 源码守卫钉死）；卡面举证「按账号保存／清除历史不丢草稿／离线可查看」的扩展侧落点。
 * 锁定：身份隔离（guest／user:alice／user:bob 三份互不可见）、文件名编码白名单（无冒号）、0600 原子写、
 * 坏文件／缺文件回默认空表、recent 去重置顶与 50 上限、favorites/read 上限有界、clearHistory 保留收藏、
 * clearAll 清空但草稿（community-write 的草稿目录，另一文件族）原样可读、非法输入矩阵零写、
 * 文件内容无凭据与登录名形态、注入 fs 写失败回 write_failed 且旧文件保持原样。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MODULE_PATH = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-local.cjs");
const { createCommunityLocal, normalizeTables, serializeTables, VERSION, FAVORITES_MAX, READ_MAX, RECENT_MAX } = require(MODULE_PATH);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-local-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function makeStore(extra) {
  const base = fs.mkdtempSync(path.join(TMP, "data-"));
  return { base, store: createCommunityLocal(Object.assign({ dataPath: base }, extra || {})) };
}
const localFileOf = (base, identityKey) => {
  const encoded = identityKey === "guest" ? "guest" : "user_" + identityKey.slice(5);
  return path.join(base, "community", "local", encoded + ".json");
};
/* 构造内存 fs 桩（community-write.test.cjs 同款思路）：只实现本模块用到的六个方法。 */
function memFs(state) {
  return {
    files: state.files,
    readFileSync(p) {
      if (Object.prototype.hasOwnProperty.call(state.files, p)) return state.files[p];
      const e = new Error("enoent"); e.code = "ENOENT"; throw e;
    },
    writeFileSync(p, text) {
      if (state.failWrite) { const e = new Error("eio"); e.code = "EIO"; throw e; }
      if (Object.prototype.hasOwnProperty.call(state.files, p)) { const e = new Error("eexist"); e.code = "EEXIST"; throw e; }
      state.files[p] = text;
    },
    renameSync(from, to) {
      if (!Object.prototype.hasOwnProperty.call(state.files, from)) { const e = new Error("enoent"); e.code = "ENOENT"; throw e; }
      state.files[to] = state.files[from];
      delete state.files[from];
    },
    unlinkSync(p) { if (state.files[p] === undefined) { const e = new Error("enoent"); e.code = "ENOENT"; throw e; } delete state.files[p]; },
    mkdirSync() { if (state.failMkdir) { const e = new Error("eacces"); e.code = "EACCES"; throw e; } },
  };
}

/* ======================================================================
 * 一、身份隔离与文件形态
 * ====================================================================== */
test("身份隔离：guest／user:alice／user:bob 三份互不可见；文件名编码无冒号且 0600；内容只有帖号时间戳无登录名", () => {
  const { base, store } = makeStore({ now: () => 1000 });
  assert.deepEqual(store.get("user:alice"), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false }, "缺文件＝空表（unreadRemind 缺省关）");
  assert.deepEqual(store.favorite("user:alice", 7), { ok: true, favorites: [7], read: {}, recent: [], unreadRemind: false });
  assert.deepEqual(store.favorite("user:alice", 7), { ok: true, favorites: [7], read: {}, recent: [], unreadRemind: false }, "重复收藏幂等");
  assert.deepEqual(store.touch("user:alice", 7), { ok: true, favorites: [7], read: {}, recent: [{ issue: 7, ts: 1000 }], unreadRemind: false }, "touch 记最近访问");
  assert.deepEqual(store.markRead("user:alice", 7).read, { "7": 1000 });
  assert.deepEqual(store.get("user:bob").favorites, [], "bob 读不到 alice 的收藏");
  assert.deepEqual(store.get("guest").recent, [], "guest 读不到 alice 的最近访问");
  assert.deepEqual(store.get("user:alice").favorites, [7], "alice 自己的数据还在");

  const file = localFileOf(base, "user:alice");
  assert.equal(fs.existsSync(file), true);
  assert.ok(path.basename(file).indexOf(":") < 0, "文件名不含冒号（只看文件名：Windows 的盘符自带冒号）");
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "0600 落盘");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["favorites", "read", "recent", "unreadRemind", "version"]);
  assert.equal(raw.version, VERSION);
  assert.equal(raw.unreadRemind, false, "未触碰到开关时落盘缺省关");
  assert.equal(JSON.stringify(raw).indexOf("alice") < 0, true, "内容不含登录名原文");
  assert.deepEqual(store.fileOf("guest"), localFileOf(base, "guest"), "fileOf 编码映射");
  assert.equal(store.fileOf("user:ev!l"), null, "白名单外身份无文件");
});

test("非法输入矩阵：坏身份／坏帖号／越界帖号一律 invalid_input 且零写（目录零文件）", () => {
  const { base, store } = makeStore({ now: () => 5 });
  const identities = [null, undefined, "", "user:", "user:ev!l", "user:" + "a".repeat(40), "alice", 7, "../x", "user:../x"];
  const issues = [0, -1, 1.5, "7", null, 2147483648, Number.MAX_SAFE_INTEGER + 1];
  let calls = 0;
  for (const identity of identities) {
    for (const fn of ["get", "favorite", "unfavorite", "markRead", "touch", "clearHistory", "clearAll"]) {
      const out = fn === "get" || fn === "clearHistory" || fn === "clearAll"
        ? store[fn](identity)
        : store[fn](identity, 7);
      assert.deepEqual(out, { ok: false, error: "invalid_input" }, fn + " " + String(identity));
      calls += 1;
    }
  }
  for (const issue of issues) {
    assert.deepEqual(store.favorite("guest", issue), { ok: false, error: "invalid_input" }, "favorite issue " + String(issue));
    assert.deepEqual(store.markRead("guest", issue), { ok: false, error: "invalid_input" });
    assert.deepEqual(store.touch("guest", issue), { ok: false, error: "invalid_input" });
  }
  const dir = path.join(base, "community", "local");
  assert.equal(fs.existsSync(dir), false, "非法输入零写（连目录都没建）：" + calls + " 次调用");
});

/* ======================================================================
 * 二、坏文件回默认与原子写
 * ====================================================================== */
test("坏文件回默认：垃圾／空文件／形状非法（含 __proto__ 键）一律空表；变更后写出合法文件完成自愈", () => {
  const { base, store } = makeStore({ now: () => 42 });
  const file = localFileOf(base, "guest");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "不是 JSON{{{", "utf8");
  assert.deepEqual(store.get("guest"), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false }, "垃圾文本回默认");
  fs.writeFileSync(file, "", "utf8");
  assert.deepEqual(store.get("guest").favorites, [], "空文件回默认");
  fs.writeFileSync(file, JSON.stringify({ version: 9, favorites: [3, "x", -1, 3, 4], read: { __proto__: 1, "8": "bad", "9": 99, "0": 1 }, recent: [{ issue: 2, ts: -5 }, { issue: 3, ts: 7 }, 5] }), "utf8");
  const got = store.get("guest");
  assert.deepEqual(got.favorites, [3, 4], "favorites 只收合法正整数并去重");
  assert.deepEqual(got.read, { "9": 99 }, "read 只收合法 ts，危险键与坏值丢弃");
  assert.deepEqual(got.recent, [{ issue: 3, ts: 7 }], "recent 只收合法行");
  assert.deepEqual(store.favorite("guest", 5).favorites, [5, 3, 4], "坏文件之上照常变更（合法条目保留、新收藏置顶＝自愈）");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["favorites", "read", "recent", "unreadRemind", "version"], "自愈后的文件形状合法");
});

test("原子写：内存 fs 桩下撞名换名重试、写失败回 write_failed 且旧文件原样、目录创建失败不抛", () => {
  const state = { files: {}, failWrite: false, failMkdir: false };
  const store = createCommunityLocal({ dataPath: "/virtual", fs: memFs(state), now: () => 9 });
  assert.deepEqual(store.favorite("guest", 1), { ok: true, favorites: [1], read: {}, recent: [], unreadRemind: false }, "首次写成功");
  const file = path.join("/virtual", "community", "local", "guest.json");   /* 产品用 path.join 拼路径：Windows 上是反斜杠 */
  assert.equal(state.files[file], JSON.stringify({ version: VERSION, favorites: [1], read: {}, recent: [], unreadRemind: false }));
  state.failWrite = true;
  const failed = store.favorite("guest", 2);
  assert.deepEqual(failed, { ok: false, error: "write_failed" });
  assert.equal(state.files[file], JSON.stringify({ version: VERSION, favorites: [1], read: {}, recent: [], unreadRemind: false }), "写失败旧文件原样");
  assert.deepEqual(store.get("guest").favorites, [1], "读回仍是旧值");
  state.failWrite = false;
  state.failMkdir = true;
  assert.deepEqual(store.touch("guest", 3), { ok: false, error: "write_failed" }, "目录创建失败不抛、按 write_failed 收口");
});

/* ======================================================================
 * 三、上限与去重
 * ====================================================================== */
test("recent：去重置顶（re-touch 提到最前并更新 ts）；50 条上限丢最旧", () => {
  const { store } = makeStore({ now: () => 0 });
  for (let i = 1; i <= RECENT_MAX + 10; i += 1) {
    store.touch("guest", i);
  }
  let got = store.get("guest");
  assert.equal(got.recent.length, RECENT_MAX, "recent 收口到 50");
  assert.equal(got.recent[0].issue, RECENT_MAX + 10, "最新在前");
  assert.equal(got.recent[RECENT_MAX - 1].issue, 11, "最旧的 1..10 被逐出");
  store.touch("guest", 40);
  got = store.get("guest");
  assert.equal(got.recent[0].issue, 40, "重复访问置顶");
  assert.equal(got.recent.filter((row) => row.issue === 40).length, 1, "去重后恰一条");
  assert.equal(got.recent.length, RECENT_MAX, "上限不变");
});

test("favorites 200 上限与 read 500 上限有界；normalize 对非法形状收口", () => {
  const { store } = makeStore({ now: () => 1 });
  for (let i = 1; i <= FAVORITES_MAX + 25; i += 1) store.favorite("guest", i);
  const got = store.get("guest");
  assert.equal(got.favorites.length, FAVORITES_MAX, "favorites 收口到 200");
  assert.equal(got.favorites[0], FAVORITES_MAX + 25, "新收藏在前");
  for (let i = 1; i <= READ_MAX + 30; i += 1) store.markRead("guest", i);
  const read = store.get("guest").read;
  assert.equal(Object.keys(read).length, READ_MAX, "read 收口到 500");
  assert.equal(Object.prototype.hasOwnProperty.call(read, String(1)), false, "最旧的已读被逐出");
  /* 纯函数面：normalizeTables／serializeTables 往返一致 */
  const tables = { favorites: [2, 2, 3], read: { "2": 5 }, recent: [{ issue: 2, ts: 5 }] };
  assert.deepEqual(normalizeTables(tables), { favorites: [2, 3], read: { "2": 5 }, recent: [{ issue: 2, ts: 5 }], unreadRemind: false }, "favorites 去重");
  assert.deepEqual(normalizeTables(JSON.parse(serializeTables(tables))), { favorites: [2, 3], read: { "2": 5 }, recent: [{ issue: 2, ts: 5 }], unreadRemind: false }, "序列化往返");
  assert.deepEqual(normalizeTables(null).favorites, []);
  assert.deepEqual(normalizeTables("x").recent, []);
});

/* ======================================================================
 * 四、清除语义与「清除历史不丢草稿」（卡面举证）
 * ====================================================================== */
test("clearHistory 保留收藏只清最近访问与已读；clearAll 清全部；两者后再 get 是空表形态", () => {
  const { store } = makeStore({ now: () => 77 });
  store.favorite("guest", 11);
  store.touch("guest", 12);
  store.markRead("guest", 12);
  const history = store.clearHistory("guest");
  assert.deepEqual(history.favorites, [11], "收藏保留");
  assert.deepEqual(history.recent, [], "最近访问清空");
  assert.deepEqual(history.read, {}, "已读清空");
  store.touch("guest", 13);
  const all = store.clearAll("guest");
  assert.deepEqual({ favorites: all.favorites, read: all.read, recent: all.recent }, { favorites: [], read: {}, recent: [] }, "clearAll 清全部");
});

test("卡面举证「清除历史不丢草稿」：真实 createDraftStore 草稿在 clearAll／clearHistory 后原样可读", async () => {
  const { createDraftStore } = require(path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-write.cjs"));
  const { base, store } = makeStore({ now: () => 500 });
  const drafts = createDraftStore({ dataPath: base, now: () => 400 });
  assert.deepEqual(await drafts.save("user:alice", "issue:7", { title: "草稿标题", body: "草稿正文，清除收藏绝不能动它" }), { ok: true, savedAt: 400 });
  store.favorite("user:alice", 7);
  store.touch("user:alice", 7);
  assert.deepEqual(store.clearAll("user:alice").ok, true, "clearAll 成功");
  const draft = await drafts.load("user:alice", "issue:7");
  assert.deepEqual(draft, { ok: true, draft: { title: "草稿标题", body: "草稿正文，清除收藏绝不能动它", savedAt: 400 } }, "草稿原样可读");
  assert.equal(fs.existsSync(path.join(base, "community", "drafts", "user_alice", "issue_7.json")), true, "草稿文件原样在盘");
  /* 清除历史同理，且草稿与本地存储是两个文件族 */
  store.favorite("user:alice", 9);
  store.touch("user:alice", 9);
  assert.deepEqual(store.clearHistory("user:alice").favorites, [9], "clearHistory 保留收藏");
  const draft2 = await drafts.load("user:alice", "issue:7");
  assert.equal(draft2.draft.body.indexOf("草稿正文"), 0, "clearHistory 后草稿仍原样");
});

/* ======================================================================
 * 四之二、「未读提醒」开关（T066）：按账号布尔、缺省关、只认字面量 true、清除语义不触碰
 * ====================================================================== */
test("T066 unreadRemind：setUnreadRemind 开关按账号落盘；缺文件／坏值缺省关；clearHistory／clearAll 不触碰开关；favorite 等其它变更保留开关", () => {
  const { base, store } = makeStore({ now: () => 300 });
  const fileOf = (id) => store.fileOf(id);
  /* 缺省关；非法输入（非布尔）零写（目录未建） */
  assert.deepEqual(store.get("guest").unreadRemind, false, "缺省关");
  assert.deepEqual(store.setUnreadRemind("guest", "yes"), { ok: false, error: "invalid_input" }, "字符串不采纳");
  assert.deepEqual(store.setUnreadRemind("guest", 1), { ok: false, error: "invalid_input" }, "数字不采纳");
  assert.equal(fs.existsSync(fileOf("guest")), false, "非法输入零写（文件未建）");
  /* 开（guest）与关（alice）互不影响：按账号隔离 */
  assert.deepEqual(store.setUnreadRemind("guest", true), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: true }, "guest 开");
  assert.deepEqual(store.setUnreadRemind("user:alice", false), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false }, "alice 显式关");
  assert.deepEqual(store.get("guest").unreadRemind, true, "guest 读回开");
  assert.deepEqual(store.get("user:alice").unreadRemind, false, "alice 读回关");
  /* 旧文件无该键：读回 false；其它变更（favorite）保留既有开关值；clear 系不清开关 */
  fs.mkdirSync(path.dirname(fileOf("guest")), { recursive: true });
  fs.writeFileSync(fileOf("guest"), JSON.stringify({ version: 1, favorites: [3], read: {}, recent: [] }), "utf8");
  assert.deepEqual(store.get("guest"), { ok: true, favorites: [3], read: {}, recent: [], unreadRemind: false }, "旧文件缺键按关读回");
  store.setUnreadRemind("guest", true);
  assert.deepEqual(store.favorite("guest", 4).unreadRemind, true, "favorite 保留开关");
  assert.deepEqual(store.markRead("guest", 4).unreadRemind, true, "markRead 保留开关");
  assert.deepEqual(store.clearHistory("guest").unreadRemind, true, "clearHistory 不触碰开关");
  assert.deepEqual(store.clearAll("guest").unreadRemind, true, "clearAll 不触碰开关");
  const raw = JSON.parse(fs.readFileSync(fileOf("guest"), "utf8"));
  assert.equal(raw.unreadRemind, true, "落盘为布尔 true");
  assert.deepEqual(Object.keys(raw).sort(), ["favorites", "read", "recent", "unreadRemind", "version"], "文件形状固定五键");
});

/* ======================================================================
 * 五、构造纪律与零网络零 gh
 * ====================================================================== */
test("构造与纪律：参数类型检查抛 TypeError；源码零子进程／零网络／零定时器（零 gh 零 transport 由构造保证）", () => {
  assert.throws(() => createCommunityLocal(), TypeError);
  assert.throws(() => createCommunityLocal({}), TypeError);
  assert.throws(() => createCommunityLocal({ dataPath: "" }), TypeError);
  assert.throws(() => createCommunityLocal({ dataPath: 42 }), TypeError);
  assert.throws(() => createCommunityLocal({ dataPath: "/x", fs: "x" }), TypeError);
  assert.throws(() => createCommunityLocal({ dataPath: "/x", now: 1 }), TypeError);
  assert.throws(() => createCommunityLocal({ dataPath: "/x", log: "x" }), TypeError);
  const src = fs.readFileSync(MODULE_PATH, "utf8");
  for (const bad of ["child_process", "execFile", "spawn", "http", "fetch(", "XMLHttpRequest", "setTimeout", "setInterval", "gh ", "process.env"]) {
    assert.equal(src.includes(bad), false, "community-local.cjs 不得出现 " + bad);
  }
});
