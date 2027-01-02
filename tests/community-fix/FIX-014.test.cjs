"use strict";
/* tests/community-fix/FIX-014.test.cjs —— 多窗口一致性（FIX-014）回归。
 * 缺陷（FIX-003 确定性实证交接）：「读→合并→改名」临界区无跨进程互斥——两个扩展进程／两个
 * 窗口各持 createPreferences 实例从相同 revision 出发写不同／相同字段时，后落盘者把先落盘者
 * 已确认（ok:true）的字段无声覆盖、revision 不增甚至回退（CAS 冲突重读兜不住窗口本身）。
 * 修复口径：preferences.json 同目录锁文件（writeFileSync flag:"wx" 独占创建，等价 O_EXCL）＋
 * 持锁方 pid／时间戳落盘＋有界等待（lockWaitMs 预算、2ms 步进）＋残留接管（持锁方 pid 已死
 * ESRCH、或锁龄超 lockStaleMs 防 pid 复用）；本进程 pid 的锁按在途处理不自抢。超预算回
 * write_failed、旧文件完整；非法输入／冲突仍零锁零目录（旧调用语义逐字节不变）。
 * 投影广播（契约 §5.3）：写成功才广播、冲突／失败零广播（失败后下一次成功写重新广播＝自愈）、
 * 投影恒从磁盘现读（重启一致）；Overlay 消费端「只接受严格更高 revision」归主控共享文件核对。
 * 等级说明：本文件全部为离线模拟（注入 fs 交错＋本机 child_process 双进程），按 EVIDENCE.md
 * 等级口径属 L3（模拟集成）；真机双窗实机证据缺失，单列待验，不据此判定 L4。
 * 夹具：临时目录＋真实 createPreferences（fs／lockWaitMs／lockStaleMs 可注入）；工具层用假
 * ctx／deps 的 createCommunityMount（零网络零子进程）；双进程用 spawn 本机 node。禁固定 sleep：
 * 竞争用有界轮询（until），等待预算用注入 lockWaitMs 压到毫秒级。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PLUGIN = path.resolve(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");
const prefsModule = require(path.join(PLUGIN, "community-preferences.cjs"));
const { createPreferences } = prefsModule;
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-fix14-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const LOCK_NAME = ".preferences.lock";
const LOCK_PATH_OF = (dataPath) => path.join(dataPath, "community", LOCK_NAME);
const makeDir = (name) => fs.mkdtempSync(path.join(TMP, name));
const prefsPathOf = (dataPath) => path.join(dataPath, "community", "preferences.json");
const bytesOf = (dataPath) => fs.readFileSync(prefsPathOf(dataPath));
function seedPrefs(dataPath, payloadJson) {
  fs.mkdirSync(path.join(dataPath, "community"), { recursive: true });
  fs.writeFileSync(prefsPathOf(dataPath), payloadJson, "utf8");
}
const SEED = JSON.stringify({ sidebarVisible: false, revision: 0, leftCollapsed: false, keep: 1 });
/* 有界轮询（禁固定 sleep）：条件成立即返，预算耗尽报失败。 */
async function until(expect, budgetMs) {
  const deadline = Date.now() + (budgetMs || 3000);
  for (;;) {
    if (expect()) return true;
    if (Date.now() >= deadline) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    await new Promise((r) => setImmediate(r));
  }
}
function ended(child) {
  /* close 监听须在 spawn 后同步挂上（子进程先退出再挂会漏事件、永久等待）；有界：30 秒未结束即强杀，
   * 随后 close 以非零码结算，用例按失败收口而不是拖死门禁。 */
  return new Promise((resolve) => {
    const guard = setTimeout(() => { child.kill("SIGKILL"); }, 30 * 1000);
    if (typeof guard.unref === "function") guard.unref();
    child.on("close", (code) => { clearTimeout(guard); resolve(code); });
  });
}

/* ==================== 一、竞争序列（注入 fs 确定性交错，先红后绿的修复主体） ==================== */

test("竞争序列一（不同字段）：窗口内他方写必须显式失败或生效，不得假成功后覆盖（丢更新修复）", () => {
  const dataPath = makeDir("seq-diff-fields-");
  seedPrefs(dataPath, SEED);
  const a = createPreferences({ dataPath, lockWaitMs: 25 });   // A 在 B 的临界区内写：锁在则快速失败
  /* B 的写临时文件钩子＝「B 已读 rev0、已过 CAS、改名前」的窗口里让 A 完成整笔写（等价跨进程
   * 抢占；真实同进程同步代码不可达，注入 fs 才能构造）。修复前：A 假成功 ok:true rev1，随后 B
   * 以 rev0 基准的整文件替换把 A 已确认的 sidebarVisible:true 无声覆盖，revision 停 1。 */
  let hooked = false;
  const preempted = Object.assign({}, fs, {
    writeFileSync(target, ...rest) {
      if (!hooked && /\.preferences-[0-9a-f]+\.tmp$/.test(String(target))) {
        hooked = true;
        const out = a.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
        /* 修复后语义：A 不得在 B 的锁内假成功——要么显式失败（write_failed，无落盘），失败后
         * 重试以最新状态重判；锁互斥下本序列确定为显式失败。 */
        assert.deepEqual(out, { ok: false, error: "write_failed" }, "窗口内写必须显式失败，不得假成功");
      }
      return fs.writeFileSync(target, ...rest);
    },
  });
  const b = createPreferences({ dataPath, fs: preempted });
  const outB = b.patch({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } });
  assert.equal(outB.ok, true, "B 基于锁内权威读成功");
  assert.equal(outB.revision, 1, "B 的 revision 声称与实际落盘一致");
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.equal(final.revision, 1, "revision 与成功笔数一致：无被丢弃的假成功");
  assert.equal(final.leftCollapsed, true, "B 的字段落盘");
  assert.equal(final.sidebarVisible, false, "A 显式失败零落盘：先落盘确认值不被无声覆盖");
  assert.equal(final.keep, 1, "未知字段不丢");
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).sort(), ["preferences.json"], "锁文件用后即清，无残留");
});

test("竞争序列二（相同字段）：两窗口同字段并发写，输者显式失败、赢者声称即事实", () => {
  const dataPath = makeDir("seq-same-field-");
  seedPrefs(dataPath, SEED);
  const a = createPreferences({ dataPath, lockWaitMs: 25 });
  let hooked = false;
  const preempted = Object.assign({}, fs, {
    writeFileSync(target, ...rest) {
      if (!hooked && /\.preferences-[0-9a-f]+\.tmp$/.test(String(target))) {
        hooked = true;
        const out = a.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
        assert.deepEqual(out, { ok: false, error: "write_failed" }, "同字段竞争：窗口内写显式失败，不得假成功");
      }
      return fs.writeFileSync(target, ...rest);
    },
  });
  const b = createPreferences({ dataPath, fs: preempted });
  const outB = b.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: false } });
  assert.equal(outB.ok, true);
  assert.equal(outB.revision, 1);
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.equal(final.revision, 1, "revision 与成功笔数一致（修复前两笔都假成功、revision 停 1）");
  assert.equal(final.sidebarVisible, false, "赢者（B）的值在盘");
  assert.equal(final.keep, 1);
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).sort(), ["preferences.json"], "锁无残留");
});

/* ==================== 二、真实双进程（spawn 本机 node）：revision 单调、声称即事实 ==================== */

const CHILD_PATCH_SCRIPT = `
"use strict";
const fs = require("fs");
const { createPreferences } = require(process.argv[1]);
const field = process.argv[3];
const rounds = Number(process.argv[4]) || 30;
const p = createPreferences({ dataPath: process.argv[2] });
let okCount = 0; let lastValue = null; let maxClaim = 0;
for (let i = 0; i < rounds; i += 1) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const cur = p.read();
    const want = i % 2 === 0;
    const patch = {}; patch[field] = want;
    const out = p.patch({ expectedRevision: cur.revision, confirmed: true, patch });
    if (out.ok) { okCount += 1; lastValue = want; if (out.revision > maxClaim) maxClaim = out.revision; break; }
    if (out.error !== "conflict") break;
  }
}
process.stdout.write(JSON.stringify({ okCount, lastValue, maxClaim }));
`;

test("双进程不同字段并发：双方成功笔数之和＝终盘 revision，各自字段末次声称值落盘（零丢更新）", async () => {
  const dataPath = makeDir("proc-diff-fields-");
  seedPrefs(dataPath, SEED);
  const child = spawn(process.execPath, ["-e", CHILD_PATCH_SCRIPT, "--", path.join(PLUGIN, "community-preferences.cjs"), dataPath, "leftCollapsed", "30"],
    { stdio: ["ignore", "pipe", "pipe"] });
  let childOut = "";
  child.stdout.on("data", (chunk) => { childOut += chunk; });
  let childErr = "";
  child.stderr.on("data", (chunk) => { childErr += chunk; });
  const childDone = ended(child);   /* 先挂监听，再跑父进程循环 */

  const parent = createPreferences({ dataPath });
  let parentOk = 0;
  let parentLast = null;
  for (let i = 0; i < 30; i += 1) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const cur = parent.read();
      const want = i % 2 === 0;
      const out = parent.patch({ expectedRevision: cur.revision, confirmed: true, patch: { sidebarVisible: want } });
      if (out.ok) { parentOk += 1; parentLast = want; break; }
      if (out.error !== "conflict") break;
    }
    if (i % 4 === 0) await new Promise((r) => setImmediate(r));
  }
  assert.equal(await childDone, 0, "子进程正常退出（stderr：" + childErr.slice(0, 200) + "）");
  const summary = JSON.parse(childOut);
  assert.ok(summary.okCount >= 1 && parentOk >= 1, "双方都至少成功一笔");
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.equal(final.revision, parentOk + summary.okCount, "锁下每笔成功恰推进一次 revision：无丢失、无回退");
  assert.equal(final.keep, 1, "未知字段不丢");
  assert.equal(final.sidebarVisible, parentLast, "父进程末次声称的 sidebarVisible 必须落盘（声称即事实）");
  assert.equal(final.leftCollapsed, summary.lastValue, "子进程末次声称的 leftCollapsed 必须落盘");
});

test("双进程相同字段并发：revision 恰等于成功笔数，终值等于某一方末次声称", async () => {
  const dataPath = makeDir("proc-same-field-");
  seedPrefs(dataPath, SEED);
  const child = spawn(process.execPath, ["-e", CHILD_PATCH_SCRIPT, "--", path.join(PLUGIN, "community-preferences.cjs"), dataPath, "sidebarVisible", "30"],
    { stdio: ["ignore", "pipe", "pipe"] });
  let childOut = "";
  child.stdout.on("data", (chunk) => { childOut += chunk; });
  let childErr = "";
  child.stderr.on("data", (chunk) => { childErr += chunk; });
  const childDone = ended(child);   /* 先挂监听，再跑父进程循环 */

  const parent = createPreferences({ dataPath });
  let parentOk = 0;
  let parentLast = null;
  for (let i = 0; i < 30; i += 1) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const cur = parent.read();
      const want = i % 2 === 1;
      const out = parent.patch({ expectedRevision: cur.revision, confirmed: true, patch: { sidebarVisible: want } });
      if (out.ok) { parentOk += 1; parentLast = want; break; }
      if (out.error !== "conflict") break;
    }
    if (i % 4 === 0) await new Promise((r) => setImmediate(r));
  }
  assert.equal(await childDone, 0, "子进程正常退出（stderr：" + childErr.slice(0, 200) + "）");
  const summary = JSON.parse(childOut);
  const final = JSON.parse(bytesOf(dataPath).toString("utf8"));
  assert.equal(final.revision, parentOk + summary.okCount, "同字段竞争也必须笔笔有账：revision＝成功笔数");
  assert.equal(typeof final.sidebarVisible, "boolean");
  assert.ok(final.sidebarVisible === parentLast || final.sidebarVisible === summary.lastValue,
    "终值等于最后一笔成功写（父或子）的声称值");
  assert.equal(final.keep, 1);
});

/* ==================== 三、锁机制：有界等待、pid 接管、残留恢复 ==================== */

test("锁的有界等待：活进程持锁时写按注入预算快速 write_failed，旧文件与外来锁完整", async () => {
  const dataPath = makeDir("lock-bounded-wait-");
  seedPrefs(dataPath, SEED);
  const holder = spawn(process.execPath, ["-e", "setInterval(function(){}, 1000);"], { stdio: "ignore" });
  try {
    assert.ok(holder.pid > 0, "活持锁方进程已起");
    fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: holder.pid, ts: Date.now() }), "utf8");
    const p = createPreferences({ dataPath, lockWaitMs: 40 });
    const before = bytesOf(dataPath);
    const t0 = Date.now();
    const out = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
    const elapsed = Date.now() - t0;
    assert.deepEqual(out, { ok: false, error: "write_failed" }, "预算内拿不到锁：显式失败");
    assert.ok(elapsed < 1000, "等待有界（实测 " + elapsed + "ms，远小于默认预算量级）");
    assert.ok(bytesOf(dataPath).equals(before), "旧文件逐字节不变");
    assert.deepEqual(JSON.parse(fs.readFileSync(LOCK_PATH_OF(dataPath), "utf8")).pid, holder.pid, "活持锁方的锁不被误删");
  } finally {
    holder.kill();
    await ended(holder);
  }
});

test("锁的 pid 校验：本进程 pid 的锁按在途处理，不自抢、快速失败", () => {
  const dataPath = makeDir("lock-own-pid-");
  seedPrefs(dataPath, SEED);
  fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: process.pid, ts: Date.now() }), "utf8");
  const p = createPreferences({ dataPath, lockWaitMs: 30 });
  const out = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(out, { ok: false, error: "write_failed" }, "本进程在途锁不自抢（防注入钩子场景破坏互斥）");
  assert.deepEqual(JSON.parse(fs.readFileSync(LOCK_PATH_OF(dataPath), "utf8")).pid, process.pid, "锁未被误删");
});

test("锁的残留恢复：持锁方 pid 已死（ESRCH）即接管，接管写成功且锁用后即清", async () => {
  const dataPath = makeDir("lock-dead-pid-");
  seedPrefs(dataPath, SEED);
  const corpse = spawn(process.execPath, ["-e", "setInterval(function(){}, 1000);"], { stdio: "ignore" });
  await until(() => corpse.pid > 0, 1000);
  const deadPid = corpse.pid;
  corpse.kill();
  assert.equal(await ended(corpse), null, "持锁方进程已死（signal 终止）");
  fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: deadPid, ts: Date.now() }), "utf8");
  const p = createPreferences({ dataPath, lockWaitMs: 2000 });
  const out = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false }, "死锁残留立即接管并成功");
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).sort(), ["preferences.json"], "锁文件用后即清");
});

test("锁的残留恢复（真实崩溃）：子进程持锁中被硬杀，父进程接管写成功", async () => {
  const dataPath = makeDir("lock-crash-child-");
  seedPrefs(dataPath, SEED);
  const CHILD_CRASH = `
"use strict";
const fs = require("fs");
const { createPreferences } = require(process.argv[1]);
const p = createPreferences({ dataPath: process.argv[2], fs: Object.assign({}, fs, { renameSync() { process.exit(7); } }) });
p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
process.stdout.write("unreachable");
`;
  const child = spawn(process.execPath, ["-e", CHILD_CRASH, "--", path.join(PLUGIN, "community-preferences.cjs"), dataPath], { stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(await ended(child), 7, "子进程在临界区（已持锁）内硬退出");
  assert.ok(await until(() => fs.existsSync(LOCK_PATH_OF(dataPath)), 2000), "锁残留已在盘（持锁方 pid 已死）");
  const parent = createPreferences({ dataPath });
  const out = parent.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false }, "崩溃残留由 pid 校验接管，写自愈");
  assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).includes(LOCK_NAME), false, "接管后锁用后即清");
  /* 崩溃者遗留的临时文件属既有硬崩语义（本卡不追溯清理），偏好本体不受影响： */
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 1, leftCollapsed: false, keep: 1 });
});

test("锁的释放 pid 校验（FIX-019 补钉）：临界区内锁被接管顶掉后，旧持锁方苏醒释放不得误删新锁", () => {
  /* A09 复核 M2 覆盖缺口：releaseLock 仅在「内容仍是本 pid」才删（community-preferences.cjs
   * 释放前校验）；若去掉该校验改无条件 unlink，本用例两处断言皆红（锁文件被删／后续写越权入临界区）。 */
  const dataPath = makeDir("lock-release-pid-");
  seedPrefs(dataPath, SEED);
  const holder = spawn(process.execPath, ["-e", "setInterval(function(){}, 1000);"], { stdio: "ignore" });
  try {
    assert.ok(holder.pid > 0, "接管者进程已起（外来活 pid）");
    let swapped = false;
    const hooked = Object.assign({}, fs, {
      writeFileSync(target, ...rest) {
        if (!swapped && /\.preferences-[0-9a-f]+\.tmp$/.test(String(target))) {
          swapped = true;
          /* 临界区内（A 已持锁、写临时文件在途）锁被接管者删旧换新——等价 lockIsStale 接管的净效果；
           * 随后 A 的 finally 释放面对的已是别人的锁。 */
          fs.unlinkSync(LOCK_PATH_OF(dataPath));
          fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: holder.pid, ts: Date.now() }), "utf8");
        }
        return fs.writeFileSync(target, ...rest);
      },
    });
    const p = createPreferences({ dataPath, fs: hooked });
    const out = p.patch({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } });
    assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: false, leftCollapsed: true }, "旧持锁方的写本身照常落盘");
    assert.deepEqual(JSON.parse(fs.readFileSync(LOCK_PATH_OF(dataPath), "utf8")).pid, holder.pid,
      "释放前 pid 校验在册：旧持锁方苏醒后不得误删接管者的新锁");
    /* 被顶掉后的锁仍真实归属接管者：后续写按外来活锁有界失败，不得越权进入临界区 */
    const q = createPreferences({ dataPath, lockWaitMs: 25 });
    assert.deepEqual(q.patch({ expectedRevision: 1, confirmed: true, patch: { sidebarVisible: true } }),
      { ok: false, error: "write_failed" }, "接管者的锁继续生效：后来写显式失败");
  } finally {
    holder.kill();
    fs.rmSync(LOCK_PATH_OF(dataPath), { force: true });
  }
});

test("锁的默认预算（FIX-019 补钉）：不注入 lockWaitMs 时按源码常量 2000ms 有界等待（加速时钟验证，不真等 2 秒）", () => {
  /* A09 复核 M3 覆盖缺口：全部既有锁时序用例均注入 lockWaitMs，「默认改无限但保留注入」的变异
   * 可存活。本用例静态钉常量＋行为钉默认预算：Date.now 加速时钟（每次调用推进 500ms）让 2000ms
   * 预算在数调用内耗尽，真实耗时毫秒级（Atomics.wait 2ms 步进仅数轮）。预算检查被去掉的变异在
   * 同一加速时钟下会走到 30s 超龄接管而假成功 ok:true，本用例即红（非挂死）。 */
  const src = fs.readFileSync(path.join(PLUGIN, "community-preferences.cjs"), "utf8");
  assert.match(src, /LOCK_WAIT_DEFAULT_MS = 2000/, "默认等待预算常量＝2000ms 在册");
  assert.match(src, /LOCK_RETRY_MS = 2/, "等待步进常量＝2ms 在册");
  const dataPath = makeDir("lock-default-budget-");
  seedPrefs(dataPath, SEED);
  const holder = spawn(process.execPath, ["-e", "setInterval(function(){}, 1000);"], { stdio: "ignore" });
  const realNow = Date.now;
  try {
    assert.ok(holder.pid > 0, "活持锁方进程已起");
    let fake = realNow();
    Date.now = () => (fake += 500);
    fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: holder.pid, ts: fake }), "utf8");
    const p = createPreferences({ dataPath });   /* 关键：不注入 lockWaitMs，走默认预算 */
    const before = bytesOf(dataPath);
    const out = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
    assert.deepEqual(out, { ok: false, error: "write_failed" }, "默认预算内拿不到活锁：显式失败（不无限等、不超龄抢活锁）");
    assert.ok(bytesOf(dataPath).equals(before), "失败零落盘");
    assert.deepEqual(JSON.parse(fs.readFileSync(LOCK_PATH_OF(dataPath), "utf8")).pid, holder.pid, "活持锁方的锁完整");
  } finally {
    Date.now = realNow;
    holder.kill();
    fs.rmSync(LOCK_PATH_OF(dataPath), { force: true });
  }
});

test("锁的超龄兜底：活 pid 但锁龄超注入上限（防 pid 复用）即接管", async () => {
  const dataPath = makeDir("lock-stale-age-");
  seedPrefs(dataPath, SEED);
  const holder = spawn(process.execPath, ["-e", "setInterval(function(){}, 1000);"], { stdio: "ignore" });
  try {
    assert.ok(holder.pid > 0);
    fs.writeFileSync(LOCK_PATH_OF(dataPath), JSON.stringify({ pid: holder.pid, ts: Date.now() - 60000 }), "utf8");
    const p = createPreferences({ dataPath, lockStaleMs: 500, lockWaitMs: 2000 });
    const out = p.write({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
    assert.deepEqual(out, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false }, "超龄锁按残留接管（pid 复用兜底）");
    assert.deepEqual(fs.readdirSync(path.join(dataPath, "community")).sort(), ["preferences.json"], "锁用后即清");
  } finally {
    holder.kill();
    await ended(holder);
  }
});

/* ==================== 四、投影广播（契约 §5.3）：过期写者零广播、失败自愈、重启一致 ==================== */

function makeMount(dataPath, changed) {
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: { register() { return { dispose() {} }; }, async open() {} },
  };
  const deps = {
    transport() { throw new Error("fixture: 偏好用例不应发网络"); },
    execFile() { throw new Error("fixture: 偏好用例不应起子进程"); },
    tmpDir: makeDir("fix14-toolgh-"),
    env: { PATH: "" },
    platform: "darwin",
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    oauthTransport() { throw new Error("fixture: 偏好用例不应发网络"); },
    onPreferencesChanged(projection) { changed.push(projection); },
  };
  return createCommunityMount(ctx, deps);
}

test("两窗口（双 mount 同 dataPath）：过期写者冲突零广播不覆盖新投影，重新对齐后成功即自愈广播", async () => {
  const dataPath = makeDir("projection-two-windows-");
  const changedA = [];
  const changedB = [];
  const mountA = makeMount(dataPath, changedA);
  const mountB = makeMount(dataPath, changedB);
  const writeA = await mountA.tools.community_settings.run({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
  assert.deepEqual(writeA, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
  assert.deepEqual(changedA, [{ sidebarVisible: true, revision: 1, leftCollapsed: false }], "成功写恰广播一次");
  assert.deepEqual(changedB, [], "另一窗口零无辜广播");

  /* 窗口 B 以旧快照（rev0）写：冲突零写零广播——旧投影不能覆盖新投影（扩展侧保证＝过期写者无广播） */
  const stale = await mountB.tools.community_settings.run({ expectedRevision: 0, confirmed: true, patch: { leftCollapsed: true } });
  assert.equal(stale.ok, false);
  assert.equal(stale.error, "conflict");
  assert.deepEqual(changedB, [], "冲突零广播");
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 1, leftCollapsed: false }, "过期写零落盘");

  /* B 按冲突回包的 current 重新对齐后写成功：广播恢复＝失败后自愈 */
  const healed = await mountB.tools.community_settings.run({ expectedRevision: stale.current.revision, confirmed: true, patch: { leftCollapsed: true } });
  assert.deepEqual(healed, { ok: true, revision: 2, sidebarVisible: true, leftCollapsed: true });
  assert.deepEqual(changedB, [{ sidebarVisible: true, revision: 2, leftCollapsed: true }], "下一次成功写重新广播（自愈）");
  assert.deepEqual(changedA, [{ sidebarVisible: true, revision: 1, leftCollapsed: false }], "窗口 A 不被 B 的成功波及（各自只广播自己的成功）");
});

test("重启一致：新进程语义的新 mount 实例投影与磁盘逐字段一致；读失败按隐藏不广播", async () => {
  const dataPath = makeDir("projection-restart-");
  fs.mkdirSync(path.join(dataPath, "community"), { recursive: true });
  fs.writeFileSync(prefsPathOf(dataPath), JSON.stringify({ sidebarVisible: true, revision: 7, leftCollapsed: true }), "utf8");
  const changed = [];
  const mount = makeMount(dataPath, changed);
  assert.deepEqual(mount.preferencesProjection(), { sidebarVisible: true, revision: 7, leftCollapsed: true }, "投影从磁盘现读：重启后与磁盘一致");
  assert.deepEqual(changed, [], "纯读零广播");
  assert.deepEqual((await mount.tools.community_preferences.run({})).preferences, { sidebarVisible: true, revision: 7, leftCollapsed: true }, "读工具同源");

  const corrupt = makeDir("projection-corrupt-");
  fs.mkdirSync(path.join(corrupt, "community"), { recursive: true });
  fs.writeFileSync(prefsPathOf(corrupt), "{broken", "utf8");
  const mount2 = makeMount(corrupt, changed);
  assert.deepEqual(mount2.preferencesProjection(), { sidebarVisible: false, revision: 0, leftCollapsed: false }, "损坏按隐藏（revision 0），不覆盖他窗更高投影");
});

test("写失败自愈：注入 fs 先失败后恢复，同一实例失败零落盘、恢复后写成功且 revision 只按成功推进", () => {
  const dataPath = makeDir("self-heal-");
  seedPrefs(dataPath, SEED);
  let failRename = true;
  const flaky = Object.assign({}, fs, {
    renameSync(target, dest) {
      if (failRename) { failRename = false; throw new Error("fixture: rename 首笔失败"); }
      return fs.renameSync(target, dest);
    },
  });
  const p = createPreferences({ dataPath, fs: flaky, lockWaitMs: 25 });
  const before = bytesOf(dataPath);
  const failed = p.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
  assert.deepEqual(failed, { ok: false, error: "write_failed" }, "失败显式回包（零广播的对称保证）");
  assert.ok(bytesOf(dataPath).equals(before), "失败零落盘");
  const healed = p.patch({ expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
  assert.deepEqual(healed, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false }, "下一笔成功写＝自愈，revision 从盘上事实推进");
  assert.deepEqual(JSON.parse(bytesOf(dataPath).toString("utf8")), { sidebarVisible: true, revision: 1, leftCollapsed: false, keep: 1 });
});
