"use strict";
/* tests/community-fix/FIX-003.test.cjs —— 字段级偏好写入（FIX-003）回归。
 * community-preferences.cjs 新增字段级白名单 patch 写入口（CAS 语义与 write() 同）：
 * · 只改传入字段：白名单恰为 sidebarVisible／leftCollapsed，均须 boolean；其余字段与
 *   extra（未知字段）原样保留，最新值合并后原子替换（临时文件 wx＋rename）；
 * · 校验矩阵：空补丁、未知键、危险键（__proto__／constructor／prototype）、非布尔、
 *   缺 confirmed／expectedRevision、confirmed !== true 一律 invalid_input 且零写（磁盘字节不变）；
 * · 冲突回完整 current（含未知字段）且零写；写失败（writeFileSync／renameSync 抛错）旧文件
 *   字节不变、无临时文件残留；
 * · 旧版整对象写（{expectedRevision, sidebarVisible, confirmed[, leftCollapsed]}）语义不变；
 * · 并发核对：同进程双实例（JS 串行化，CAS 全命中零丢更新）；注入 fs 模拟「读→改名窗口被
 *   抢占」（跨进程无锁时 CAS 兜不住，丢更新实证，交接 FIX-014）；真实双进程同路径并发
 *   （弱不变量＋如实记录观测）。
 * 工具层：community_settings 增补可选 patch 入参（与顶层字段互斥），服务端校验严格，
 * 不加工具、不改权限面；40-api.js 增补页面侧 settingsPatch 封装（给 FIX-004），既有
 * preferences／settings 封装不变。
 * 夹具：临时目录＋真实 createPreferences（fs 可注入）；工具层用假 ctx／deps 的
 * createCommunityMount（零网络零子进程）；页面侧 vm 装载五个核心分片＋假桥。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");

const PLUGIN = path.resolve(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");
const SRC_DIR = path.resolve(__dirname, "..", "..", "src", "community-view");
const prefsModule = require(path.join(PLUGIN, "community-preferences.cjs"));
const { createPreferences, resolveWrite, resolvePatch } = prefsModule;
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-fix3-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

function makeDir(name) {
  return fs.mkdtempSync(path.join(TMP, name));
}
function prefsPathOf(dataPath) {
  return path.join(dataPath, "community", "preferences.json");
}
function seedPrefs(dataPath, payloadJson) {
  fs.mkdirSync(path.join(dataPath, "community"), { recursive: true });
  fs.writeFileSync(prefsPathOf(dataPath), payloadJson, "utf8");
}
const bytesOf = (dataPath) => fs.readFileSync(prefsPathOf(dataPath));

/* ---------- 一、服务层：字段级 patch 基本语义 ---------- */

test("patch 单字段写入：只改传入字段，另一字段与未知字段原样保留", () => {
  const dataPath = makeDir("patch-basic-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: true, revision: 1, leftCollapsed: true, foo: "bar", nested: { a: 1 } }));
  const p = createPreferences({ dataPath });
  const out = p.patch({ expectedRevision: 1, confirmed: true, patch: { leftCollapsed: false } });
  assert.deepEqual(out, { ok: true, revision: 2, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(p.read(), { sidebarVisible: true, revision: 2, leftCollapsed: false, extra: { foo: "bar", nested: { a: 1 } } });
  const onDisk = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.deepEqual(onDisk, { sidebarVisible: true, revision: 2, leftCollapsed: false, foo: "bar", nested: { a: 1 } });
  /* 再单写另一字段：先前字段不回退 */
  const second = p.patch({ expectedRevision: 2, confirmed: true, patch: { sidebarVisible: false } });
  assert.deepEqual(second, { ok: true, revision: 3, sidebarVisible: false, leftCollapsed: false });
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: false, revision: 3, leftCollapsed: false, foo: "bar", nested: { a: 1 } });
});

test("patch 两字段同时传入：都按传入值合并", () => {
  const dataPath = makeDir("patch-two-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: false, revision: 0, leftCollapsed: true, keep: 1 }));
  const p = createPreferences({ dataPath });
  const out = p.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true, leftCollapsed: false } });
  assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 1, leftCollapsed: false, keep: 1 });
});

/* ---------- 二、校验矩阵：非法输入零写、磁盘字节不变 ---------- */

test("patch 校验矩阵：非法输入零写，磁盘字节逐字节不变", () => {
  const dataPath = makeDir("patch-invalid-");
  const seeded = JSON.stringify({ sidebarVisible: true, revision: 1, leftCollapsed: true, foo: "bar" });
  seedPrefs(dataPath, seeded);
  const p = createPreferences({ dataPath });
  const dangerous = JSON.parse('{"__proto__":{"x":1},"leftCollapsed":true}');   // JSON.parse 使 __proto__ 成自有键
  const cases = [
    null, "x", 42, [],                                    // 非严格对象
    {},                                                   // 空
    { expectedRevision: 1 },                              // 缺 confirmed 与 patch
    { confirmed: true },                                  // 缺 expectedRevision 与 patch
    { expectedRevision: 1, confirmed: true },             // 缺 patch（＝空补丁）
    { expectedRevision: 1, confirmed: true, patch: {} },  // 空补丁对象
    { expectedRevision: 1, confirmed: true, patch: { bogus: true } },            // 未知键
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true, extra: 1 } },  // 未知键混入
    { expectedRevision: 1, confirmed: true, patch: dangerous },                  // 危险键
    { expectedRevision: 1, confirmed: true, patch: { constructor: 1, leftCollapsed: true } },
    { expectedRevision: 1, confirmed: true, patch: { prototype: 1 } },
    { expectedRevision: 1, confirmed: true, patch: { sidebarVisible: "true" } }, // 非布尔
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: 1 } },
    { expectedRevision: 1, confirmed: true, patch: { sidebarVisible: null } },
    { expectedRevision: 1, confirmed: false, patch: { leftCollapsed: true } },   // confirmed 门
    { expectedRevision: 1, confirmed: "yes", patch: { leftCollapsed: true } },
    { expectedRevision: 1, patch: { leftCollapsed: true } },                     // 缺 confirmed
    { confirmed: true, patch: { leftCollapsed: true } },                         // 缺 expectedRevision
    { expectedRevision: -1, confirmed: true, patch: { leftCollapsed: true } },   // revision 形状
    { expectedRevision: 1.5, confirmed: true, patch: { leftCollapsed: true } },
    { expectedRevision: "1", confirmed: true, patch: { leftCollapsed: true } },
    { expectedRevision: 1, confirmed: true, patch: "x" },                        // patch 非对象
    { expectedRevision: 1, confirmed: true, patch: [] },
    { expectedRevision: 1, confirmed: true, patch: null },
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true }, sidebarVisible: false },  // 顶层多余键（字段混用在工具层拦截，服务层同样拒）
  ];
  for (const request of cases) {
    const out = p.patch(request);
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, "非法输入须 invalid_input：" + JSON.stringify(request));
    assert.deepEqual(bytesOf(dataPath), Buffer.from(seeded), "非法输入零写，字节不变：" + JSON.stringify(request));
  }
  assert.deepEqual(p.read(), { sidebarVisible: true, revision: 1, leftCollapsed: true, extra: { foo: "bar" } });
});

test("patch conflict：返回完整 current（含未知字段），且零写", () => {
  const dataPath = makeDir("patch-conflict-");
  const seeded = JSON.stringify({ sidebarVisible: true, revision: 3, leftCollapsed: true, keep: 1 });
  seedPrefs(dataPath, seeded);
  const p = createPreferences({ dataPath });
  const out = p.patch({ expectedRevision: 2, confirmed: true, patch: { leftCollapsed: false } });
  assert.deepEqual(out, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 3, leftCollapsed: true, extra: { keep: 1 } } });
  assert.deepEqual(bytesOf(dataPath), Buffer.from(seeded));
  /* 冲突后以正确 expectedRevision 重写可成功（冲突重读路径） */
  const retry = p.patch({ expectedRevision: 3, confirmed: true, patch: { leftCollapsed: false } });
  assert.deepEqual(retry, { ok: true, revision: 4, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 4, leftCollapsed: false, keep: 1 });
});

/* ---------- 三、写失败：旧文件字节不变 ---------- */

test("patch 写失败（writeFileSync 抛错）：write_failed、旧文件字节不变、无临时文件残留", () => {
  const dataPath = makeDir("patch-fail-w-");
  const seeded = JSON.stringify({ sidebarVisible: true, revision: 0, leftCollapsed: false, keep: 1 });
  seedPrefs(dataPath, seeded);
  const exploding = Object.assign({}, fs, {
    writeFileSync() { throw new Error("fixture: 写盘爆炸"); },
  });
  const p = createPreferences({ dataPath, fs: exploding });
  const out = p.patch({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } });
  assert.deepEqual(out, { ok: false, error: "write_failed" });
  assert.deepEqual(bytesOf(dataPath), Buffer.from(seeded));
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")), ["preferences.json"]);
});

test("patch 写失败（renameSync 抛错）：write_failed、旧文件字节不变、临时文件已清理", () => {
  const dataPath = makeDir("patch-fail-r-");
  const seeded = JSON.stringify({ sidebarVisible: true, revision: 0, leftCollapsed: false });
  seedPrefs(dataPath, seeded);
  const exploding = Object.assign({}, fs, {
    renameSync() { throw new Error("fixture: rename 爆炸"); },
  });
  const p = createPreferences({ dataPath, fs: exploding });
  const out = p.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: false } });
  assert.deepEqual(out, { ok: false, error: "write_failed" });
  assert.deepEqual(bytesOf(dataPath), Buffer.from(seeded));
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")), ["preferences.json"], "临时文件必须被清理");
});

/* ---------- 四、旧版整对象写回归（语义不变） ---------- */

test("旧版 write() 回归：整对象 CAS 语义不变，extra 保留，conflict current 形状不变", () => {
  const dataPath = makeDir("write-regression-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: false, revision: 0, legacy: "v" }));
  const p = createPreferences({ dataPath });
  /* 不带 leftCollapsed：保持原值（缺省 false） */
  const first = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(first, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
  /* 带 leftCollapsed：显式写入 */
  const second = p.write({ expectedRevision: 1, sidebarVisible: true, leftCollapsed: true, confirmed: true });
  assert.deepEqual(second, { ok: true, revision: 2, sidebarVisible: true, leftCollapsed: true });
  /* extra 保留 */
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 2, leftCollapsed: true, legacy: "v" });
  /* conflict 回 current 三字段（旧形状，不带 extra）——与既有 community-preferences 测试同口径 */
  const conflict = p.write({ expectedRevision: 0, sidebarVisible: false, confirmed: true });
  assert.deepEqual(conflict, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 2, leftCollapsed: true } });
  /* 旧形状校验不变：键数、confirmed 门、非布尔 */
  assert.deepEqual(resolveWrite({ sidebarVisible: false, revision: 0 }, { expectedRevision: 0, sidebarVisible: true }), { ok: false, error: "invalid_input" });
  assert.deepEqual(p.write({ expectedRevision: 2, sidebarVisible: true, confirmed: false }), { ok: false, error: "invalid_input" });
  assert.deepEqual(p.write({ expectedRevision: 2, sidebarVisible: "true", confirmed: true }), { ok: false, error: "invalid_input" });
  /* resolvePatch 纯函数与 write 并存：extra 带入 next */
  const decided = resolvePatch({ sidebarVisible: false, revision: 5, leftCollapsed: true, extra: { a: 1 } }, { expectedRevision: 5, confirmed: true, patch: { sidebarVisible: true } });
  assert.deepEqual(decided, { ok: true, next: { sidebarVisible: true, revision: 6, leftCollapsed: true, extra: { a: 1 } } });
});

/* ---------- 五、并发核对 ---------- */

test("同进程双实例同路径交替写：JS 串行化窗口内 CAS 全命中，零丢更新", () => {
  const dataPath = makeDir("patch-concurrent-sync-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: false, revision: 0, leftCollapsed: false, keep: 1 }));
  const a = createPreferences({ dataPath });
  const b = createPreferences({ dataPath });
  for (let i = 0; i < 4; i += 1) {
    const ca = a.read();
    const outA = a.patch({ expectedRevision: ca.revision, confirmed: true, patch: { leftCollapsed: i % 2 === 0 } });
    assert.equal(outA.ok, true, "A 第 " + i + " 轮应成功（同进程写间无交叉窗口）");
    const cb = b.read();
    const outB = b.write({ expectedRevision: cb.revision, sidebarVisible: i % 2 === 1, confirmed: true });
    assert.equal(outB.ok, true, "B 第 " + i + " 轮应成功（CAS 以最新值判定）");
  }
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.deepEqual(final, { sidebarVisible: true, revision: 8, leftCollapsed: false, keep: 1 });
});

test("读→改名窗口被跨进程锁互斥（FIX-014）：窗口内他方写显式失败，不再假成功后无声覆盖", () => {
  const dataPath = makeDir("patch-concurrent-window-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: false, revision: 0, leftCollapsed: false, keep: 1 }));
  /* FIX-014 起「读→合并→改名」临界区由同目录锁互斥（见 community-preferences.cjs FIX-014 注释）。
   * 本用例原为「无跨进程锁时窗口丢更新」的确定性实证（A 假成功后 B 无声覆盖、revision 停 1）；
   * 修复后同一时序下 A 在 B 的锁内拿不到锁，按注入预算显式失败（write_failed、零落盘），失败
   * 方可按最新状态重判——不再存在被丢弃的假成功。lockWaitMs 注入只为把等待压到毫秒级。 */
  const a = createPreferences({ dataPath, lockWaitMs: 20 });
  let hooked = false;
  const preempted = Object.assign({}, fs, {
    writeFileSync(target, ...rest) {
      if (!hooked && String(target).includes(".preferences-")) {
        hooked = true;
        const out = a.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
        assert.deepEqual(out, { ok: false, error: "write_failed" }, "B 持锁期间 A 的写显式失败（不再假成功）");
      }
      return fs.writeFileSync(target, ...rest);
    },
  });
  const b = createPreferences({ dataPath, fs: preempted });
  const outB = b.patch({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } });
  assert.equal(outB.ok, true, "B 的 CAS 以锁内权威读判定，成功");
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  /* 无覆盖：A 显式失败零落盘，唯一成功者 B 的声称与磁盘一致。 */
  assert.equal(outB.revision, 1);
  assert.equal(final.revision, 1, "revision 与成功笔数一致：无被丢弃的假成功");
  assert.equal(final.leftCollapsed, true, "后落盘者（B）的字段在");
  assert.equal(final.sidebarVisible, false, "A 显式失败零落盘：已确认字段不被无声覆盖（旧缺陷消除）");
  assert.equal(final.keep, 1);
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).sort(), ["preferences.json"], "锁文件用后即清，无残留");
});

const CHILD_SCRIPT = `
"use strict";
/* node -e SCRIPT -- A B C 的 process.argv＝[execPath, A, B, C]（-- 被消费，A 从 1 起）。 */
const { createPreferences } = require(process.argv[1]);
const p = createPreferences({ dataPath: process.argv[2] });
const rounds = Number(process.argv[4]) || 40;
let okCount = 0;
let maxClaim = 0;
let minClaim = Infinity;
for (let i = 0; i < rounds; i += 1) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const cur = p.read();
    const out = p.patch({ expectedRevision: cur.revision, confirmed: true, patch: { leftCollapsed: okCount % 2 === 0 } });
    if (out.ok) {
      okCount += 1;
      maxClaim = Math.max(maxClaim, out.revision);
      minClaim = Math.min(minClaim, out.revision);
      break;
    }
    if (out.error !== "conflict") break;
  }
}
process.stdout.write(JSON.stringify({ okCount, maxClaim, minClaim }));
`;

test("真实双进程同路径并发：文件始终可解析、字段与 revision 完整；丢更新按观测如实记录", async () => {
  const dataPath = makeDir("patch-concurrent-proc-");
  seedPrefs(dataPath, JSON.stringify({ sidebarVisible: false, revision: 0, leftCollapsed: false, keep: 1 }));
  const child = spawn(process.execPath, ["-e", CHILD_SCRIPT, "--", path.join(PLUGIN, "community-preferences.cjs"), dataPath, "60"], { stdio: ["ignore", "pipe", "pipe"] });
  let childOut = "";
  child.stdout.on("data", (chunk) => { childOut += chunk; });
  let childErr = "";
  child.stderr.on("data", (chunk) => { childErr += chunk; });
  /* close 监听必须在 spawn 后同步挂上（子进程可能在父进程写循环期间就退出，晚挂会漏事件永久挂起）；
   * 等待有界：30 秒未结束即强杀，随后 close 以非零码结算，用例按失败收口而不是拖死门禁。 */
  const childClosed = new Promise((resolve) => {
    const guard = setTimeout(() => { child.kill("SIGKILL"); }, 30 * 1000);
    if (typeof guard.unref === "function") guard.unref();
    child.on("close", (code) => { clearTimeout(guard); resolve(code); });
  });
  /* 父进程同时用旧整对象写循环写 sidebarVisible（CAS＋冲突重试），期间让出事件循环给子进程。 */
  const parent = createPreferences({ dataPath });
  let parentOk = 0;
  let parentMaxClaim = 0;
  for (let i = 0; i < 60; i += 1) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const cur = parent.read();
      const out = parent.write({ expectedRevision: cur.revision, sidebarVisible: parentOk % 2 === 1, confirmed: true });
      if (out.ok) { parentOk += 1; parentMaxClaim = Math.max(parentMaxClaim, out.revision); break; }
      if (out.error !== "conflict") break;
    }
    if (i % 4 === 0) await new Promise((r) => setImmediate(r));
  }
  const exitCode = await childClosed;
  assert.equal(exitCode, 0, "子进程正常退出（stderr：" + childErr.slice(0, 200) + "）");
  const summary = JSON.parse(childOut);
  const raw = bytesOf(dataPath).toString("utf8");
  const final = JSON.parse(raw);   // 并发全程结束后文件必须可解析
  assert.equal(typeof final.sidebarVisible, "boolean");
  assert.equal(typeof final.leftCollapsed, "boolean");
  assert.equal(Number.isInteger(final.revision) && final.revision >= 0, true);
  assert.equal(final.keep, 1, "未知字段在双进程并发下不丢");
  assert.equal(final.revision >= 1, true, "至少一笔写落盘");
  /* FIX-014 起临界区由同目录锁互斥：每笔成功写恰推进一次 revision，声称上限＝磁盘终值
   * （零丢更新从「观测记录」升格为硬断言；无锁时代的窗口实证见上一用例的修复前史）。 */
  const claimedMax = Math.max(parentMaxClaim, summary.maxClaim);
  const lostObserved = claimedMax - final.revision;
  assert.equal(lostObserved, 0, "锁下零丢更新：声称的每笔 revision 都在盘上");
  console.log("[FIX-003 并发观测] parentOk=" + parentOk + " childOk=" + summary.okCount
    + " claimedMax=" + claimedMax + " finalRevision=" + final.revision
    + " lostUpdates=" + lostObserved + " (claims 可回退＝CAS 无跨进程锁的剩余窗口)");
  assert.equal(summary.okCount >= 1, true, "子进程至少成功一笔");
  assert.equal(parentOk >= 1, true, "父进程至少成功一笔");
});

/* ---------- 六、工具层：community_settings 增补 patch 入参 ---------- */

function makeToolEnv(opts) {
  const o = opts || {};
  const dataPath = o.noData ? "" : makeDir("toolenv-");
  const state = { changed: [] };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: { register() { return { dispose() {} }; }, async open() {} },
  };
  const deps = {
    transport() { throw new Error("fixture: 偏好用例不应发网络"); },
    execFile() { throw new Error("fixture: 偏好用例不应起子进程"); },
    tmpDir: makeDir("toolgh-"),
    env: { PATH: "" },
    platform: "darwin",
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    oauthTransport() { throw new Error("fixture: 偏好用例不应发网络"); },
    onPreferencesChanged(projection) { state.changed.push(projection); },
  };
  const mount = createCommunityMount(ctx, deps);
  return { tools: mount.tools, state, dataPath };
}

test("工具层 patch：成功回新状态并通知投影；旧读法 community_preferences 不变", async () => {
  const env = makeToolEnv();
  const out = await env.tools.community_settings.run({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
  assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(env.state.changed, [{ sidebarVisible: true, revision: 1, leftCollapsed: false }], "写成功后通知投影（§5.3）");
  assert.deepEqual(await env.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: true, revision: 1, leftCollapsed: false } });
  const second = await env.tools.community_settings.run({ expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true } });
  assert.deepEqual(second, { ok: true, revision: 2, sidebarVisible: true, leftCollapsed: true });
  assert.deepEqual(env.state.changed[1], { sidebarVisible: true, revision: 2, leftCollapsed: true });
  const conflict = await env.tools.community_settings.run({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: false } });
  assert.deepEqual(conflict, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 2, leftCollapsed: true } }, "冲突回完整 current（文件无未知字段则不带 extra）");
  assert.equal(env.state.changed.length, 2, "冲突不通知投影");
});

test("工具层 patch 校验矩阵：非法形状 invalid_input 零写；patch 与顶层字段混用拒绝", async () => {
  const env = makeToolEnv();
  seedPrefs(env.dataPath, JSON.stringify({ sidebarVisible: true, revision: 1, leftCollapsed: false, keep: 1 }));
  const before = bytesOf(env.dataPath);
  const cases = [
    { expectedRevision: 1, confirmed: true, patch: {} },
    { expectedRevision: 1, confirmed: true, patch: { bogus: true } },
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: "yes" } },
    { expectedRevision: 1, confirmed: false, patch: { leftCollapsed: true } },
    { expectedRevision: 1, confirmed: true, patch: "x" },
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true }, sidebarVisible: false },   // 字段混用
    { expectedRevision: 1, confirmed: true, patch: { leftCollapsed: true }, leftCollapsed: false },     // 字段混用
  ];
  for (const input of cases) {
    const out = await env.tools.community_settings.run(input);
    assert.equal(out.ok, false, "非法 patch 须失败：" + JSON.stringify(input));
    assert.equal(out.error, "invalid_input", "非法 patch 须 invalid_input：" + JSON.stringify(input));
  }
  assert.deepEqual(bytesOf(env.dataPath), before, "非法 patch 零写");
  assert.equal(env.state.changed.length, 0, "零投影通知");
  /* 无 dataPath：patch 写回 write_failed */
  const bare = makeToolEnv({ noData: true });
  assert.deepEqual(await bare.tools.community_settings.run({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } }), { ok: false, error: "write_failed" });
});

test("工具层旧形态回归：不带 patch 键的整对象写与既有行为一致", async () => {
  const env = makeToolEnv();
  const on = await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(on, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(env.state.changed, [{ sidebarVisible: true, revision: 1, leftCollapsed: false }]);
  const conflict = await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: false, confirmed: true });
  assert.deepEqual(conflict, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 1, leftCollapsed: false } });
  assert.equal((await env.tools.community_settings.run({ expectedRevision: 1, sidebarVisible: false, leftCollapsed: "yes", confirmed: true })).error, "invalid_input");
  /* 未知键仍拒（strictInput 键集只是扩了 patch，未放宽其他） */
  assert.equal((await env.tools.community_settings.run({ expectedRevision: 1, sidebarVisible: false, confirmed: true, quickIssue: 7 })).error, "invalid_input");
});

test("工具层 inputSchema：community_settings 增 patch 属性，顶层 additionalProperties 仍 false", () => {
  const env = makeToolEnv();
  const schema = env.tools.community_settings.inputSchema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.properties.patch, {
    type: "object",
    properties: { sidebarVisible: { type: "boolean" }, leftCollapsed: { type: "boolean" } },
    additionalProperties: false,
  });
  assert.deepEqual(schema.required, ["expectedRevision", "sidebarVisible", "confirmed"]);
});

/* ---------- 七、页面侧封装（40-api.js，给 FIX-004） ---------- */

function loadApiSandbox(bridgeCalls) {
  const names = ["20-i18n.js", "25-util.js", "30-state.js", "40-api.js", "45-modules.js"];
  const source = names.map((name) => fs.readFileSync(path.join(SRC_DIR, name), "utf8")).join("");
  const window = {};
  const sandbox = { window, console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "community-api-fixture.js" });
  assert.ok(window.ZC && window.ZC.api, "装载后 window.ZC.api 必须存在");
  window.zcode = {
    callTool(name, input) {
      bridgeCalls.push({ name, input });
      return Promise.resolve({ ok: true, revision: 9, sidebarVisible: true, leftCollapsed: false });
    },
  };
  return window.ZC.api;
}

/* vm 沙箱里的对象带着另一 realm 的原型，assert/strict 的 deepEqual 会拒绝；
   过一遍 JSON 往返落回宿主 realm 再比（口径同 tests/community-activity.test.cjs 的 plain）。 */
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));

test("ZC.api.settingsPatch：只发 patch 键集＋confirmed，白名单外字段不携带", async () => {
  const calls = [];
  const api = loadApiSandbox(calls);
  const res = await api.settingsPatch({ leftCollapsed: true }, 3);
  await settle();
  assert.equal(res.ok, true, "回包经 zcApiNormalize 落 {ok:true,data}");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "community_settings");
  assert.deepEqual(plain(calls[0].input), { expectedRevision: 3, confirmed: true, patch: { leftCollapsed: true } });
  const calls2 = [];
  const api2 = loadApiSandbox(calls2);
  await api2.settingsPatch({ sidebarVisible: false, leftCollapsed: true }, 0);
  await settle();
  assert.deepEqual(plain(calls2[0].input), { expectedRevision: 0, confirmed: true, patch: { sidebarVisible: false, leftCollapsed: true } });
  const calls3 = [];
  const api3 = loadApiSandbox(calls3);
  await api3.settingsPatch({ leftCollapsed: "yes" }, 1);   // 非布尔不携带 → 空 patch 由服务端 invalid_input 零写
  await settle();
  assert.deepEqual(plain(calls3[0].input), { expectedRevision: 1, confirmed: true, patch: {} });
});

test("ZC.api 既有封装不变：settings 整对象、preferences 读原样", async () => {
  const calls = [];
  const api = loadApiSandbox(calls);
  await api.settings({ expectedRevision: 2, sidebarVisible: true });
  await settle();
  assert.deepEqual(plain(calls[0]), { name: "community_settings", input: { expectedRevision: 2, sidebarVisible: true, confirmed: true } }, "旧 settings 封装不带 patch 键");
  await api.preferences();
  await settle();
  assert.deepEqual(plain(calls[1]), { name: "community_preferences", input: {} });
});
