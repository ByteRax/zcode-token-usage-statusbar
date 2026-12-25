"use strict";
/* Theme Engine 3.1 R2（/goal「版本一致性、健康状态、缓存回收、热更新与性能专项优化」）的主进程用例。
 * 编号对齐 goal §十八 的 T01–T60；只放本轮新增与补齐的（既有覆盖见 tests/theme-engine-31.test.cjs、theme-assets-ops 等）。
 * 全部经真实入口 h.request（pluginRequest 的同一条分发）驱动真域文件；可 mock 的只有网络、时钟、文件系统故障与窗口。
 * 夹具见 tests/helpers/theme31-harness.cjs：A＝snowtale@1.0.1（清单序号 7），B＝snowtale@1.1.0（序号 8），C＝snowtale@1.2.0（序号 9）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { setup, ASSETS, TOKENS, SNOW_PKGS, lockPath, objPath, snowDigest, lockOk, lockIdent: identOf, catIdent, TC } = require("./helpers/theme31-harness.cjs");
const { clone } = require("./helpers/theme-fixtures.cjs");

const onDisk = (s, digest) => s.memfs.existsSync(lockPath(digest));
const entrySha = (built, id) => built.obj.packages.find((p) => p.id === id).rawSha256;
const bIdent = (s) => catIdent(s.b8, "snowtale");
/* 某主题在盘上的锁文件数（按锁正文里的 themeId 数，不算别的主题） */
const locksOf = (s, themeId) => s.files("locks").filter((name) => { const l = lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + name).toString("utf8")); return l && l.themeId === themeId; }).length;
/* 一次「准备→试用首帧→提交」的完整驱动；返回试用事件 */
async function applyOk(s, wc, themeId, intent = "apply") {
  const reply = await s.prepare(wc, { themeId, intent, expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(wc, reply.operationId);
  const ready = await s.req(wc, { action: "theme-ready", operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(reply.operationId);
  return trial;
}
/* 只走到试用（不发首帧）：返回 { reply, trial }，由用例决定成败 */
async function applyToTrial(s, wc, themeId, intent = "apply") {
  const reply = await s.prepare(wc, { themeId, intent, expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return { reply, trial: await s.untilTrial(wc, reply.operationId) };
}

async function switchRain(s, wc) {
  if (s.doc().locks && s.doc().locks.snowtale) {
    const off = await s.toNative(wc);
    assert.equal(off.ok, true, JSON.stringify(off));
  }
  return s.installRain(wc);
}
/* 带虚拟时钟推进的落定等待（网络类失败要走 1 秒／3 秒的有界重试） */
const settle = async (s, reply) => { for (let i = 0; i < 400; i++) { await s.h.flush(4); const op = s.h.inst.api.debugOps().get(reply.operationId); if (op && op.finished) return op; await s.timers.advance(1200); } throw new Error("operation did not settle: " + reply.operationId); };
const succeed = async (s, wc, reply) => { const t = await s.untilTrial(wc, reply.operationId); return s.req(wc, { action: "theme-ready", operationId: reply.operationId, token: t.token }); };

/* ---------- B. 主动回滚（P1-02） ---------- */

test("T13（P1-02）A→B 成功→主动回滚 A→切回默认→重新应用：必须继续用 A，不得选回被回滚的 B", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest, "切回默认后 A 是回滚锚点、B 已不在文档里");
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "普通应用必须尊重此前的主动回滚：用 A");
  assert.equal((await succeed(s, s.wcA, reply)).ok, true);
  await s.waitTerminal(reply.operationId);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.deepEqual(Object.keys(s.health().held), [bIdent(s)], "普通应用不清除回滚记录");
});

test("T14 回滚后切换夹具雨再应用：仍是 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  await switchRain(s, s.wcA);
  assert.deepEqual([...(s.doc()).activeThemeIds], ["fixture.rain"]);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest);
});

test("T15/T16/T17 回滚 A→切夹具雨→默认→GC→重启→离线应用：A 的锁与对象都在，仍是 A；回滚记录跨重启保留", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  const heldIdent = Object.keys(s.health().held)[0];
  assert.ok(heldIdent && heldIdent.startsWith("snowtale@1.1.0:"), "回滚时记下 B");
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, a.digest), "GC 不得删除用户回滚后依赖的 A 的锁");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "GC 不得删除 A 的入口包对象");
  s.restart();   // 宿主重启：新域实例，同一份盘上状态
  assert.deepEqual(Object.keys(s.health().held), [heldIdent], "回滚记录跨重启保留");
  const net = s.transport.calls.length;
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");   // transport 没有排任何应答＝离线
  assert.equal(trial.lockDigest, a.digest, "重启后离线应用仍是 A");
  assert.equal((await succeed(s, s.wcA, reply)).ok, true);
  await s.waitTerminal(reply.operationId);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.equal(s.transport.calls.length, net, "离线应用不产生任何网络请求");
});

/* ---------- A. 版本选择与健康（P1-01） ---------- */

test("T05/T06（P1-01）A 正常→B 失败→夹具雨→默认→GC：A 的锁与独占对象必须留下，再次应用用 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await s.failB(s.wcA, up)).error, "init_failed");
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  assert.equal(s.doc().locks.snowtale || null, null, "snowtale 已停用");
  s.gc();
  assert.ok(onDisk(s, a.digest), "GC 不得删除 SnowTale 最近正常运行的版本 A 的锁");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "GC 不得删除 A 独占的资源对象");
  assert.ok(s.memfs.existsSync(ASSETS + "/catalog/7.json"), "A 的载入核对要用序号 7 的清单：不能删");
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "再次应用 SnowTale：实际最终版本必须是 A");
  assert.equal((await succeed(s, s.wcA, reply)).ok, true);
  await s.waitTerminal(reply.operationId);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
});

test("T07 T06 之后重启、离线应用：仍是 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  s.restart();
  const net = s.transport.calls.length;
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "重启后离线应用仍是 A");
  assert.equal(s.transport.calls.length, net, "对象都在盘上：零网络");
  assert.equal((await succeed(s, s.wcA, reply)).ok, true);
  await s.waitTerminal(reply.operationId);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
});

test("T08 A 正常→B 失败→C 失败→切夹具雨→默认→GC→应用：A；B/C 的锁被回收、失败候选只留最新的一个", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);
  /* C＝snowtale 1.2.0（清单 9）：更新、试用失败 */
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal(up2.ok, true, JSON.stringify(up2));
  assert.equal((await s.failB(s.wcA, up2)).error, "init_failed");
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "两次更新失败后 A 仍在用");
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, a.digest), "A 留下");
  const snowLocks = locksOf(s, "snowtale");
  assert.equal(snowLocks, 2, "每个主题有界保留：A＋最新的失败候选 C（B 被回收）——实际锁文件数 " + snowLocks);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "应用 A");
});

test("T09 A 正常→B 正常→C 失败→GC：用 B（A 不再是最近健康版本，可回收）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const bDigest = s.doc().locks.snowtale.digest;
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest);
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, up2)).error, "init_failed");
  assert.equal(s.doc().locks.snowtale.digest, bDigest);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, bDigest), "最近健康版本 B 留下");
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, bDigest, "应用 B");
});

/* ---------- C. GC：读错误失败关闭（I16） ---------- */

test("T29 锁目录枚举失败（EACCES／EIO／EMFILE）→GC：不删除任何锁、对象与清单（读不了≠没有）", async () => {
  for (const code of ["EACCES", "EIO", "EMFILE", "EPERM"]) {
    const s = setup();
    const a = await s.installSnow(s.wcA);
    await s.installRain(s.wcA);   // 夹具雨在用、A 是回滚锚点
    assert.equal((await s.toNative(s.wcA)).ok, true);
    /* 切回默认后 previous 指向夹具雨：A 只靠自己的锁文件锚定（GC 必须先读得到锁目录才知道 A 还在） */
    const before = new Map(s.memfs.files.keys().filter((p) => p.startsWith(ASSETS + "/")).map((p) => [p, s.memfs.files.get(p).data.length]));
    s.memfs.failNext("readdirSync", { pathRe: /\/locks$/, code });
    s.gc();
    const after = new Map(s.memfs.files.keys().filter((p) => p.startsWith(ASSETS + "/")).map((p) => [p, s.memfs.files.get(p).data.length]));
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), code + "：锁目录读不了时 GC 不得删任何文件");
    for (const [p, n] of before) assert.equal(after.get(p), n, code + "：" + p);
    assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))) && onDisk(s, a.digest));
  }
});

test("T29 对象目录枚举失败→GC：对象一个不删（锁与清单的回收照常）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const bObj = s.b8.obj.packages.find((p) => p.id === "snowtale").rawSha256;
  assert.ok(s.memfs.existsSync(objPath(bObj)), "B 的入口包在盘上");
  s.memfs.failNext("readdirSync", { pathRe: /\/objects$/, code: "EIO" });
  s.gc();
  assert.ok(s.memfs.existsSync(objPath(bObj)), "对象目录读不了：不知道哪些对象无引用，一个都不删");
  assert.ok(onDisk(s, a.digest));
});

/* ---------- D. 卸载事务：await 之后二次校验（P2-05） ---------- */

test("T37 卸载等待 prunePrevious 期间该主题被别的写者设为活动：返回后必须复查，不删活动主题的锁与对象", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);
  assert.equal(s.doc().previousLocks.snowtale.themeId, "snowtale");
  const lockA = clone(s.doc().previousLocks.snowtale);
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; });
  const hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async prunePrevious(req) { const out = await base.prunePrevious(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-remove", themeId: "snowtale", expectedRevision: s.doc().revision });
  await hit;   // 事务已落盘（previous 已清），回执还停在半路
  /* 等待期间：另一个写者把 snowtale 提交成活动主题（绕过本域的 removing 守卫，如同另一进程直接写配置） */
  const ext = await base.commit({ protocol: 1, expectedRevision: base.doc.revision, themeId: "snowtale", lock: lockA });
  assert.equal(ext.ok, true, JSON.stringify(ext));   // 期望修订号对得上：确实写成了活动主题
  assert.deepEqual([...(base.doc).activeThemeIds], ["fixture.rain", "snowtale"]);
  release();
  const out = await pending;
  assert.equal(out.ok, false, "主题已是活动主题：卸载必须中止——实际 " + JSON.stringify(out));
  assert.ok(onDisk(s, a.digest), "活动主题的锁不得被删");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "活动主题的对象不得被删");
});

/* ---------- A. 全部候选失败（P2-01） ---------- */

test("T10 全部候选失败：不自动激活；列表照实报失败；启动载入不替用户重试；出手应用才再试运行，且不重复下载", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  const first = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, first)).error, "init_failed");
  assert.deepEqual([...(s.doc()).activeThemeIds], [], "首装试用失败：不激活");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "installed", "文件在盘上：仍是已安装（可重试、可修复、可删除）");
  assert.equal(row.installedVersion, "1.0.1");
  assert.deepEqual(JSON.parse(JSON.stringify(row.failed)), { error: "init_failed", count: 1, version: "1.0.1" }, "盘上只剩失败版本时列表也报失败——不能显示成正常的「已下载」");
  assert.equal(row.latest, undefined, "目录里就是这把：没有可更新");
  const load = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });   // 自动路径：不替用户重试
  assert.equal(load.ok, false);
  assert.equal(load.error, "init_failed");
  s.programCatalog(s.built);
  const net = s.transport.calls.length;
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest, null, "自动同步不对判失败的候选报 latest");
  assert.equal(s.transport.calls.length, net + 1, "只拉一次清单");
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });   // 用户点应用＝明确重试
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal((await s.failB(s.wcA, again)).error, "init_failed");
  assert.equal(s.row(await s.list(), "snowtale").failed.count, 2, "失败计数累加（退避随之升级）");
  assert.deepEqual([...(s.doc()).activeThemeIds], []);
  assert.equal(s.transport.calls.length, net + 1, "重试不重复下载（对象都在盘上）");
});

/* ---------- B. 主动回滚：同步与后续版本 ---------- */

test("T12 回滚后切回默认、重启、自动同步：不把 B 更回去；列表报 held（已回滚，可手动重试）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.restart();
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  const r = s.row(sync, "snowtale");
  assert.equal(r.active, false);
  assert.equal(r.current, "1.0.1", "已装版本＝普通应用会用的 A（不是被回滚的 B）");
  assert.equal(r.latest, null, "用户刚回滚过的版本不自动更回去");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.installedVersion, "1.0.1");
  assert.deepEqual(JSON.parse(JSON.stringify(row.held)), { version: "1.1.0" }, "列表照实说：最新候选是被回滚的版本");
  assert.equal(row.latest.version, "1.1.0", "检查更新仍可提示它存在（不自动激活）");
  assert.equal(row.prefetched, undefined, "被回滚的候选不报成「已下载可应用」");
});

test("T18 回滚后用户主动重试 B（更新并应用）：拿到 B、提交成功、解除回滚记录", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.ok(s.health().held[bIdent(s)]);
  await applyOk(s, s.wcA, "snowtale", "update");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0", "明确重选：用 B");
  assert.equal(Object.keys(s.health().held).length, 0, "手动更新提交成功才解除回滚记录");
});

test("T19 回滚 B 后发布 C：自动同步发现 C（回滚只拦 B 这个版本），更新到 C", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  s.programCatalog(s.b9);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest.version, "1.2.0", "回滚不是永久禁止更新：新版本 C 照常发现");
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  await applyOk(s, s.wcA, "snowtale", "update");
  assert.equal(s.doc().locks.snowtale.version, "1.2.0");
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest, "回滚锚点是回滚后的在用版本 A");
});

test("T20 无关主题发版导致目录序号变化：回滚记录与健康记录都不失效", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.ok(s.health().held[bIdent(s)]);
  /* 夹具雨发版：清单 9 里 snowtale 还是 1.1.0（同版本、同字节，序号变了） */
  s.programCatalog(s.b9same);
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" });
  assert.equal(chk.ok, true, JSON.stringify(chk));
  s.restart();
  s.programCatalog(s.b9same);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(s.row(sync, "snowtale").latest, null, "同一个版本的重新编号不解除回滚保护（只认版本身份，不认清单序号）");
  assert.deepEqual(Object.keys(s.health().held), [bIdent(s)], "回滚记录跨清单重新编号保留");
  assert.deepEqual(Object.keys(s.health().good).sort(), [catIdent(s.built, "snowtale"), bIdent(s)].sort(), "健康记录（A、B 都提交过）同样保留");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, a.digest), "A 留下");
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "重新编号后的 B@9 仍是被回滚的版本：应用用 A");
});

/* ---------- E. 预下载（P2-04） ---------- */

async function prefetchB(s, wc) {
  await s.stageB(wc);
  const pf = await s.req(wc, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  assert.equal(pf.ok, true, JSON.stringify(pf));
  const op = await s.waitTerminal(pf.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(op.detail.prefetched, true);
  return op;
}

test("T46 预下载候选不冒充在用版本：活动主题不变、列表仍在用 A 并另报 prefetched；不记「跑过」；GC 两把都保", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "预下载不改活动主题");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "active");
  assert.equal(row.installedVersion, "1.0.1", "实际运行版本＝A（失败候选、预下载候选都不得顶替）");
  assert.deepEqual(JSON.parse(JSON.stringify(row.prefetched)), { version: "1.1.0" }, "B 已下载、未试运行，可应用");
  assert.deepEqual(Object.keys(s.health().good), [identOf(s.doc().locks.snowtale)], "I12：预下载不会被记录为成功运行");
  s.gc();
  assert.ok(onDisk(s, a.digest));
  assert.equal(locksOf(s, "snowtale"), 2, "GC 保留预下载候选（有界的最新一把）");
});

test("T47 预下载后应用不重复下载", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  const net = s.transport.calls.length;
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.notEqual(trial.lockDigest, a.digest);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  const op = await s.waitTerminal(up.operationId);
  assert.equal(op.tr, 0, "对象都在盘上：零传输");
  assert.equal(s.transport.calls.length, net, "零网络请求");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
});

test("T48 预下载候选初始化失败：继续用 A，列表报「更新失败」；A 的资源完好、GC 不动它", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, up)).error, "init_failed");
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "候选失败时自动保留原正常版本");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.installedVersion, "1.0.1");
  assert.deepEqual(JSON.parse(JSON.stringify(row.failed)), { error: "init_failed", count: 1, version: "1.1.0" });
  assert.equal(row.prefetched, undefined, "判失败的候选不再报成「已下载可应用」");
  s.gc();
  assert.ok(onDisk(s, a.digest) && s.memfs.existsSync(objPath(snowDigest(s.built))));
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
});

/* ---------- C. GC 保护集 ---------- */

test("T22/T24 GC 保留活动锁与正在试运行的候选；试用照常完成", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);   // 停在试用阶段
  s.gc();
  assert.ok(onDisk(s, a.digest), "活动锁留下");
  assert.equal(locksOf(s, "snowtale"), 2, "在途试用的候选留下");
  assert.ok(s.memfs.existsSync(objPath(entrySha(s.b8, "snowtale"))), "候选的对象留下");
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
});

test("T23 GC 保留 previous", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest);
  s.gc();
  assert.ok(onDisk(s, a.digest), "回滚锚点留下");
});

test("T25/T27 共享依赖：删除夹具雨后 SnowTale 照常载入，共用的 PixiJS／FX 不回收，释放字节只算夹具雨独占的", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点
  assert.deepEqual([...(s.doc()).activeThemeIds], ["fixture.rain"]);
  const rainBytes = s.built.obj.packages.filter((p) => p.id === "fixture.rain").reduce((n, p) => n + p.rawBytes, 0);
  const pixi = entrySha(s.built, "pixi"), fx = entrySha(s.built, "fx");
  const rm = await s.remove(s.wcA, "fixture.rain");
  assert.equal(rm.ok, false, "在用主题不能删"); assert.equal(rm.error, "busy");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const out = await s.remove(s.wcA, "fixture.rain");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.freed, rainBytes, "只释放夹具雨独占的对象");
  assert.ok(s.memfs.existsSync(objPath(pixi)) && s.memfs.existsSync(objPath(fx)), "与 SnowTale 共用的 PixiJS／FX 不提前释放");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "SnowTale 照常");
});

test("T26 删除 SnowTale 后夹具雨照常", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);
  const out = await s.remove(s.wcA, "snowtale");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(locksOf(s, "snowtale"), 0);
  assert.equal(s.doc().previousLocks.snowtale || null, null, "删除主题后不存在无效回滚引用");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "fixture.rain", lang: "zh", tokens: TOKENS })).ok, true);
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").state, "available");
  assert.equal(s.row(listing, "fixture.rain").state, "active");
});

test("T30 GC 与安装并发：下载途中触发 GC，活动版本与在途操作不受影响；取消后不留半截文件", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);   // 只接受清单，不排 B 的对象
  const name = s.b8.obj.packages.find((p) => p.id === "snowtale").assetName, body = s.b8.compressed.get("snowtale@1.1.0");
  s.transport.push({ match: (url) => url.endsWith(name), drip: [body.subarray(0, 16)], pending: true, declared: String(body.length) });
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.until(() => s.transport.calls.some((c) => c.url.endsWith(name)), "object request");
  await s.h.flush(8);
  s.gc();
  assert.ok(onDisk(s, a.digest), "活动锁留下");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "在用版本的对象留下");
  assert.equal((await s.req(s.wcA, { action: "theme-cancel", operationId: up.operationId })).ok, true);
  const op = await s.waitTerminal(up.operationId);
  assert.equal(op.stage, "cancelled");
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "取消的更新不提交");
  assert.equal(s.files("staging").length, 0, "半截临时文件随取消清掉");
  assert.equal(s.row(await s.list(), "snowtale").installedVersion, "1.0.1");
});

/* ---------- C. 坏锁与 GC（P2-02） ---------- */

/* B 的锁写坏、清单 8 也坏掉：B 成了一把本代修不好的坏锁（A 在用、完好） */
async function brokenB(s, catBreak = "truncate") {
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  if (catBreak === "delete") s.memfs.unlinkSync(ASSETS + "/catalog/8.json");
  else s.memfs.writeFileSync(ASSETS + "/catalog/8.json", s.b8.bytes.subarray(0, 40));
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"the");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);   // 内存 fs 的 mtime 是虚拟钟（极小）：按域的时间戳给，才算「刚坏」
  s.restart();   // 新域实例：坏锁本代还没试过重建
  return { a, bName };
}

test("T28 损坏锁引用无法完整识别：GC 跳过对象回收；坏锁到期清走后照常回收", async () => {
  const s = setup();
  const { a, bName } = await brokenB(s);
  const listing = await s.list();
  assert.equal(listing.diagnostics.corruptLocks, 1, "可诊断：有一把坏锁");
  const orphan = "ab".repeat(32);   // 谁也不引用的对象
  s.memfs.writeFileSync(objPath(orphan), Buffer.from("junk"));
  s.gc();
  assert.ok(s.memfs.existsSync(objPath(orphan)), "坏锁正文截断在摘要之前：不能证明它不引用这个对象——这一轮不回收对象");
  assert.ok(s.memfs.existsSync(ASSETS + "/locks/" + bName), "无人引用的坏锁留 7 天");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t - 8 * 86400e3);
  s.gc();
  assert.equal(s.memfs.existsSync(ASSETS + "/locks/" + bName), false, "到期后清走");
  assert.equal(s.memfs.existsSync(objPath(orphan)), false, "坏锁清走之后对象回收照常");
  assert.ok(onDisk(s, a.digest) && s.memfs.existsSync(objPath(snowDigest(s.built))), "在用的 A 完好");
});

test("T28b 坏锁包表完整（摘要对不上）：它声明的对象受保护，其余无引用对象照常回收", async () => {
  const s = setup();
  const { bName } = await brokenB(s);
  /* 把坏锁改写成「包表完整、但 digest 字段对不上」的形态：引用集合已知 */
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, JSON.stringify({ schema: 1, themeId: "snowtale", version: "1.1.0", hostApi: 1, catalogSequence: 8, catalogDigest: "0".repeat(64), packages: s.b8.obj.packages.filter((p) => p.id !== "fixture.rain").map((p) => ({ id: p.id, version: p.version, rawSha256: p.rawSha256, rawBytes: p.rawBytes })), digest: "f".repeat(64) }));
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  const orphan = "cd".repeat(32);
  s.memfs.writeFileSync(objPath(orphan), Buffer.from("junk"));
  s.restart();   // 坏锁内容变了：新域实例按新内容重新判定
  s.gc();
  assert.ok(s.memfs.existsSync(objPath(entrySha(s.b8, "snowtale"))), "坏锁声明的对象保留");
  assert.equal(s.memfs.existsSync(objPath(orphan)), false, "包表完整＝引用集合已知：无引用的对象照常回收");
});

test("T31 只剩损坏锁时修复：活动锁文件被改坏、受理那次扫描也没能重建——校验并修复把它重建好并报修好一处", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");
  s.memfs.failNext("writeFileSync", { pathRe: /\/locks\//, code: "EACCES" });   // 受理那次扫描重建失败
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(op.detail.repaired, 1, "锁文件一处");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "锁文件恢复自洽");
});

test("T32 只剩损坏锁时卸载：归属经配置文档确认、却重建不了的坏锁——列表显示已安装＋资源损坏，删除把它清走并清掉回滚锚点", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(lockPath(a.digest), s.clock.t);   // 「刚坏」：GC 的 7 天保留期不会替卸载兜底——下面「坏锁清走」只能是被卸载删掉的（审查 R1-B 指出原断言空转）
  s.memfs.unlinkSync(ASSETS + "/catalog/7.json");   // 清单也没了：只能靠配置文档里的锁确认归属
  const block = () => s.memfs.failNext("writeFileSync", { pathRe: /\/locks\//, code: "EACCES" });
  block();
  const listing = await s.list();
  const row = s.row(listing, "snowtale");
  assert.equal(row.state, "installed", "只剩坏锁也算已安装：可修复、可删除");
  assert.equal(row.damaged, 1, "可诊断：这个主题有一处资源损坏");
  assert.equal(row.installedVersion, null, "没有可用的版本");
  assert.equal(row.rollback, false, "回滚锚点的锁文件读不出：不给可执行的回滚");
  /* 对照：不清回滚锚点时，这把「刚坏」的坏锁谁也不删（7 天保留）——卸载之外没有别的路径会删它 */
  s.memfs.failNext("writeFileSync", { pathRe: /\/locks\//, code: "EACCES" });
  s.gc();
  assert.ok(s.files("locks").some((n) => n === a.digest + ".json"), "对照：GC 不动刚坏的坏锁");
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.files("locks").some((n) => n === a.digest + ".json"), false, "坏锁清走");
  assert.equal(s.doc().previousLocks.snowtale || null, null, "回滚锚点一并清掉");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.built))), false, "A 独占的对象回收");
  assert.equal((await s.remove(s.wcA, "snowtale")).error, "not_installed", "重复删除：没有东西可删");
});

test("T33 损坏锁与健康锁混合：列表照常报在用版本；删除清走好锁，归属无法确认的坏锁隔离着留给 GC", async () => {
  const s = setup();
  const { a, bName } = await brokenB(s, "delete");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "active");
  assert.equal(row.installedVersion, "1.0.1");
  assert.equal(row.damaged, undefined, "这把坏锁归属无法确认（配置里没有、清单也没了）：不记到 SnowTale 头上");
  assert.equal(row.prefetched, undefined, "坏锁不算「已下载可应用」的候选");
  assert.equal((await s.remove(s.wcA, "snowtale")).error, "busy");
  await switchRain(s, s.wcA);   // 从清单 7 装夹具雨（清单 8 已删，B 的坏锁修不回来）
  const out = await s.remove(s.wcA, "snowtale");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(onDisk(s, a.digest), false, "好锁清走");
  assert.equal(s.files("locks").some((n) => n === bName), true, "归属无法确认的坏锁不凭「看起来像」删除：隔离着留给 GC（7 天）");
  assert.equal(s.row(await s.list(), "snowtale").state, "available", "SnowTale 已算未安装");
});

test("T33b 清单后来补回：原本修不好的坏锁会再试一次重建，修好之后按好锁参与选择与卸载", async () => {
  const s = setup();
  const { a, bName } = await brokenB(s, "truncate");
  assert.equal((await s.list()).diagnostics.corruptLocks, 1);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, false, "清单 8 是半截：检查更新先失败");
  s.programCatalog(s.b8);   // 联网补回完整的清单 8
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  const listing = await s.list();
  assert.equal(listing.diagnostics.corruptLocks, 0, "按补回的清单重建成功（接受清单那一步的扫描就重建了）");
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()));
  assert.deepEqual(JSON.parse(JSON.stringify(s.row(listing, "snowtale").prefetched)), { version: "1.1.0" }, "重建出来的 B 是已下载、未试运行的候选");
});

/* ---------- D. 缓存损坏与事务 ---------- */

test("T34 health.json 损坏：记录按空表处理，列表与应用照常，下一次写入覆盖坏文件", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":{\"x");
  s.restart();
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.equal(s.row(listing, "snowtale").state, "active");
  await applyOk(s, s.wcA, "snowtale");
  assert.deepEqual(Object.keys(s.health().good), [identOf(s.doc().locks.snowtale)], "坏文件被新的合法记录覆盖");
  assert.ok(onDisk(s, a.digest));
});

test("T35 健康记录写入失败：提交照常成功；下一次写入把记录补上", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  s.memfs.failNext("writeFileSync", { pathRe: /health\.json\.tmp-/ });   // 原子写先写临时文件
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"], "健康记录写不了不影响提交");
  assert.equal(s.memfs.existsSync(ASSETS + "/health.json"), false, "这一次没写出来");
  s.restart();   // 启动补记
  assert.deepEqual(Object.keys(s.health().good), [identOf(s.doc().locks.snowtale)], "配置文档里的锁补记上");
});

test("T36 配置提交成功后广播失败：操作仍按成功收尾，快照由下一次读取对齐", async () => {
  const s = setup();
  const casts = [];
  s.restart(null, { broadcastTheme: (doc) => { casts.push(doc); if (casts.length === 1) throw new Error("broadcast failed"); } });
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  await applyOk(s, s.wcA, "snowtale");
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"], "配置已落盘＝提交成功（广播失败不把提交报成失败）");
  assert.equal(casts.length, 1, "这次提交只广播了一次（失败的那次）");
  const got = await s.req(s.wcA, { action: "theme-get" });
  assert.deepEqual([...(got.snapshot).activeThemeIds], ["snowtale"], "各窗口靠下一次读取对齐");
});

test("T38/T39 删除文件时 EBUSY／EACCES：回 file_in_use、锁还在、可以重试", async () => {
  for (const code of ["EBUSY", "EACCES", "EPERM"]) {
    const s = setup();
    const a = await s.installSnow(s.wcA);
    await switchRain(s, s.wcA);
    s.memfs.failNext("unlinkSync", { pathRe: new RegExp(a.digest), code });
    const out = await s.remove(s.wcA, "snowtale");
    assert.equal(out.ok, false, code);
    assert.equal(out.error, "file_in_use", code + "：稍后可重试");
    assert.ok(onDisk(s, a.digest), code + "：没删掉的锁还在");
    const retry = await s.remove(s.wcA, "snowtale");
    assert.equal(retry.ok, true, JSON.stringify(retry));
    assert.equal(locksOf(s, "snowtale"), 0);
  }
});

test("T40 卸载中断后恢复：锁删到一半进程退出→重启后主题仍是「已安装未启用」，再点一次删除即完成", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点
  s.memfs.unlinkSync(lockPath(a.digest));   // 崩溃现场：第一把锁已删、事务没走完
  s.restart();
  const doc = s.doc();
  assert.equal(doc.previousLocks.snowtale || null, null, "悬空的回滚锚点由启动维护清掉");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "installed");
  assert.equal(row.installedVersion, "1.1.0", "剩下的 B 是可用版本");
  assert.equal((await s.remove(s.wcA, "snowtale")).ok, true);
  assert.equal(s.row(await s.list(), "snowtale").state, "available");
});

test("T40b 安装中断后恢复：锁写了、对象齐、没提交→重启后是「已下载未启用」，离线应用即用", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  s.restart();
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "active");
  assert.equal(row.installedVersion, "1.0.1");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const net = s.transport.calls.length;
  await applyOk(s, s.wcA, "snowtale");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0", "预取的 B 是最新可用版本");
  assert.equal(s.transport.calls.length, net, "离线：零网络");
});

/* ---------- E. 自动同步（P2-03） ---------- */

test("T42 多窗口自动同步去重：两个窗口同时 theme-sync 只拉一次清单", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  const net = s.transport.calls.length;
  const [r1, r2] = await Promise.all([s.req(s.wcA, { action: "theme-sync" }), s.req(s.wcB, { action: "theme-sync" })]);
  assert.equal(r1.ok && r2.skipped, true, JSON.stringify([r1, r2]));
  assert.equal(s.transport.calls.length - net, 1, "清单只拉一次");
});

test("T43 失败后同进程重复请求遵守退避：立刻再同步不打网络，退避期满才再试", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.transport.push({ body: Buffer.from("{}") });   // 结构坏清单：拉得到但不合格
  const first = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(first.ok, false);
  const net = s.transport.calls.length;
  const again = await s.req(s.wcB, { action: "theme-sync" });
  assert.equal(again.ok && again.skipped && again.backoff, true, "失败后的退避对每一次自动调用都生效：" + JSON.stringify(again));
  assert.equal(s.transport.calls.length, net, "退避期内零网络");
  await s.elapse(31000);   // 第一次失败退避 30 秒
  s.programCatalog(s.b8);
  const later = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(later.ok, true, JSON.stringify(later));
  assert.equal(s.row(later, "snowtale").latest.version, "1.1.0");
});

test("T44 失败后重启仍遵守退避；手动检查成功清退避", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.transport.push({ body: Buffer.from("{}") });
  assert.equal((await s.req(s.wcA, { action: "theme-sync" })).ok, false);
  s.restart();
  const net = s.transport.calls.length;
  const again = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(again.ok && again.backoff, true, "退避记在盘上，跨域代（重启）有效：" + JSON.stringify(again));
  assert.equal(s.transport.calls.length, net, "零网络");
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true, "手动检查绕过冷却");
  s.programCatalog(s.b8);
  const after = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(after.ok, true, "手动路径成功即清退避");
});

test("T49 手动更新与自动同步并发：同一资源只下载一次，两边都正常收尾", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);   // 只接受清单，B 的对象还没下
  s.programObjects(s.b8, ["snowtale@1.1.0"]);
  const name = s.b8.obj.packages.find((p) => p.id === "snowtale").assetName;
  const net = s.transport.calls.length;
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const pf = await s.req(s.wcB, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });   // 另一窗口的自动同步臂
  assert.equal(pf.ok, true, JSON.stringify(pf));
  const trial = await s.untilTrial(s.wcA, up.operationId);
  await s.waitTerminal(pf.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(up.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  assert.equal(s.transport.calls.filter((c) => c.url.endsWith(name)).length, 1, "I14：同一资源的并发请求共用一个航班");
  assert.equal(s.transport.calls.length - net, 1, "整个并发过程只有一次对象请求");
});

/* ---------- C. 清单文件损坏 ---------- */

test("清单文件中途被改坏：钉着它的版本先载入失败，校验并修复按同一版本在更新的清单上重算一把锁；坏清单到期回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);   // A@7 在用
  const b9a = s.fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.0.1" } });   // 同版本、同字节，序号 9
  s.programCatalog(b9a);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));   // A 的锁钉着的那份清单坏了
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "integrity_failed", "载入核对过不去");
  s.programCatalog(b9a);   // 修复时联网补回的只有最新序号那一份
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(op.detail.repaired, 1, "按更新的清单重算了一把锁：算修好一处");
  assert.equal(s.doc().locks.snowtale.version, "1.0.1", "还是同一个版本");
  assert.equal(s.doc().locks.snowtale.catalogSequence, 9, "锁挪到完好的清单上");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "修好之后照常载入");
  assert.equal(s.transport.calls.filter((c) => c.url.includes("themes-objects")).length, 0, "对象都在盘上：零对象下载");
  assert.equal(s.memfs.existsSync(ASSETS + "/catalog/7.json"), true, "坏清单先留 1 小时");
  s.memfs.setMtime(ASSETS + "/catalog/7.json", s.clock.t - 3700e3);
  s.memfs.setMtime(lockPath(a.digest), s.clock.t - 3700e3);
  s.gc();
  assert.equal(onDisk(s, a.digest), false, "旧序号的锁随 GC 回收（同一个版本只留序号最高的那把）");
  assert.equal(s.memfs.existsSync(ASSETS + "/catalog/7.json"), false, "没有锁引用它的坏清单回收");
});

/* ---------- 状态机实测挖出的最小复现（固定为回归） ---------- */

test("来回回滚：回滚到此前也被回滚过的 A——A 是用户此刻的选择，它的回滚记录解除；切回默认再应用仍是 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const roll = async () => { const r = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision }); assert.equal(r.ok, true, JSON.stringify(r)); };
  await roll();   // B→A：B 记回滚
  assert.deepEqual(Object.keys(s.health().held), [bIdent(s)]);
  await roll();   // A→B：A 记回滚、B 解除（B 是此刻的选择）
  assert.deepEqual(Object.keys(s.health().held), [catIdent(s.built, "snowtale")]);
  await roll();   // B→A：A 解除、B 重新记回滚
  assert.deepEqual(Object.keys(s.health().held), [bIdent(s)], "刚回滚到的 A 一边在用、一边不该还挂着回滚记录");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "普通应用仍是 A");
});

test("被回滚的版本与从未跑通的失败版本并存：普通应用选后者去试运行（主动回滚最强），不把被回滚的版本恢复回来", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);   // B：判失败、从没跑通
  const aId = catIdent(s.built, "snowtale");
  const hRaw = JSON.parse(s.memfs.readFileSync(ASSETS + "/health.json").toString("utf8"));
  hRaw.held = Object.assign({}, hRaw.held, { [aId]: { at: s.clock.t } });
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify(hRaw));
  s.restart();
  assert.ok(s.health().held[aId]);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.installedVersion, "1.1.0", "盘上只剩「被回滚的 A」和「判失败的 B」：列出的也是 B（面板同时报失败，不冒充正常）");
  assert.equal(row.failed.version, "1.1.0");
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.notEqual(trial.lockDigest, a.digest, "选的是 B（出手应用＝对失败版本再试运行），不是被回滚的 A");
});

test("锁钉着的清单坏了、盘上没有同版本的新清单：列表报资源损坏；校验并修复退到最新清单上的版本，把主题修到可用", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "active");
  assert.equal(row.damaged, 1, "在用版本钉着坏清单：算资源损坏");
  s.programCatalog(s.b8); s.programObjects(s.b8, ["snowtale@1.1.0"]);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(op.detail.repaired, 2, "重算的锁一处＋补下的一个对象");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0", "同一个版本再没有完好的清单可依：修到最新清单上的版本");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
  assert.equal(s.doc().previousLocks.snowtale || null, null, "旧序号那把同一个「主题」的锁不当回滚锚点（它钉的清单已坏）");
  assert.equal(s.row(await s.list(), "snowtale").damaged, undefined, "修好之后不再报损坏");
  assert.ok(onDisk(s, a.digest), "旧锁此刻还在（等 GC）");
  s.memfs.setMtime(lockPath(a.digest), s.clock.t - 3700e3);
  s.memfs.setMtime(ASSETS + "/catalog/7.json", s.clock.t - 3700e3);
  s.gc();
  assert.equal(onDisk(s, a.digest), false, "旧锁回收");
  assert.equal(s.memfs.existsSync(ASSETS + "/catalog/7.json"), false, "坏清单回收");
});

/* ---------- F. 热更新与资源有界（主进程侧） ---------- */

test("T55 连续切换 100 次（主进程）：载入账本、令牌、锁与对象文件、健康记录都不增长；暖缓存零网络", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await s.installRain(s.wcA);
  const net = s.transport.calls.length, base = { locks: s.files("locks").length, objects: s.files("objects").length };
  for (let i = 0; i < 100; i++) {
    assert.equal((await s.toNative(s.wcA)).ok, true);
    await applyOk(s, s.wcA, i % 2 ? "snowtale" : "fixture.rain");
    if (i % 10 === 9) {   // 每 10 次采样
      const listing = await s.list();
      assert.equal(listing.diagnostics.loadedWindows, 0, "切回默认即清窗口载入账（i=" + i + "）");
      assert.equal(s.files("locks").length, base.locks, "锁文件数不增长（i=" + i + "）");
      assert.equal(s.files("objects").length, base.objects, "对象文件数不增长（i=" + i + "）");
      assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: "x", token: "0".repeat(32) })).error, "unknown_operation", "令牌表不残留可用的旧令牌");
      assert.ok(Object.keys(s.health().good).length <= 2 && Object.keys(s.health().held).length <= 2, "健康记录有界");
      assert.equal(s.transport.calls.length, net, "暖缓存：零网络（i=" + i + "）");
    }
  }
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"]);
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "100 次之后照常载入");
});

test("T56 连续多个版本在同一域实例里热更新（A→B→C→D）：每次提交成功、上一版可回滚、旧版本有界回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const ladder = [[s.b8, "1.1.0"], [s.b9, "1.2.0"], [s.fx.buildCatalog({ sequence: 10, versions: { snowtale: "1.3.0" } }), "1.3.0"]];
  const chain = [a.digest];
  for (const [cat, v] of ladder) {
    s.programCatalog(cat); s.programObjects(cat, ["snowtale@" + v]);
    assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true, "清单先落地");   // 检查更新：接受新清单
    await applyOk(s, s.wcA, "snowtale", "update");
    assert.equal(s.doc().locks.snowtale.version, v);
    assert.equal(s.doc().previousLocks.snowtale.digest, chain[chain.length - 1], "上一版是回滚锚点");
    chain.push(s.doc().locks.snowtale.digest);
    const load = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });   // 渲染端收到快照后重新载入
    assert.equal(load.ok, true, JSON.stringify(load));
    assert.equal(load.version, v);
    assert.equal((await s.list()).diagnostics.loadedWindows, 1, "窗口载入账只记当前这把锁");
  }
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.version, "1.2.0", "回滚到上一版");
  assert.equal(locksOf(s, "snowtale"), 4, "GC 之前四个版本的锁都还在（延迟回收不挡渲染）");
  s.gc();
  assert.ok(locksOf(s, "snowtale") <= 3, "GC 之后每个主题有界保留（实际 " + locksOf(s, "snowtale") + " 把）");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.built))), false, "最早的 A 不再是最近健康版本、也不是回滚锚点：回收");
});

/* ---------- 锁文件「瞬时读不了」≠坏锁（审计实测处置） ---------- */

test("锁文件一次瞬时读失败（EACCES）：GC 不删这把锁、不删它的对象；下一次扫描自己恢复", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.installRain(s.wcA);   // 夹具雨在用，A 是回滚锚点
  assert.equal((await s.toNative(s.wcA)).ok, true);   // A 只靠自己的锁文件锚定
  s.memfs.setMtime(lockPath(a.digest), s.clock.t - 8 * 86400e3);   // 装了有些日子了（超过坏锁的 7 天保留期）
  const before = s.memfs.snapshot().join("\n");
  s.memfs.failNext("readFileSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  s.gc();
  assert.equal(s.memfs.snapshot().join("\n"), before, "读不了≠坏锁：这一轮什么都不删");
  assert.ok(onDisk(s, a.digest) && s.memfs.existsSync(objPath(snowDigest(s.built))));
  /* 读不出、且按可信来源（在表操作手里的同一把锁）也重建不了（这一阵子写不进）：才算一把「此刻读不了」的锁——可诊断；
   * 归属按文件名＝锁摘要对上了可信来源：列表算这个主题一处资源损坏 */
  const br = blockReads(s, new RegExp(a.digest)), bw = blockWrites(s, /\/locks\//);
  const listing = await s.list();
  assert.equal(listing.diagnostics.unreadableLocks, 1, "可诊断：有一把锁此刻读不了");
  assert.deepEqual(JSON.parse(JSON.stringify(listing.diagnostics.corrupt[0])), { name: a.digest.slice(0, 12), themeId: "snowtale", kind: "unreadable", reason: "EACCES", full: false });
  assert.equal(s.row(listing, "snowtale").damaged, 1, "归属可确认：面板给「校验并修复」");
  assert.ok(onDisk(s, a.digest), "读不了的锁不删");
  assert.ok(s.health().unread && s.health().unread[a.digest + ".json"], "读不出期间记下首次读不出的时间");
  br.block(false); bw.block(false);
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "installed", "下一次读得出来：自己恢复");
  assert.equal(row.installedVersion, "1.0.1");
  assert.equal(row.damaged, undefined);
  assert.equal(s.health().unread && Object.keys(s.health().unread).length, 0, "读得出来了：计时清掉——实际 " + JSON.stringify(s.health().unread));
});

test("锁文件瞬时读不了时点回滚：不清回滚指针，按文档里的锁重建后照常回滚", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点
  /* 两次 lstat 都失败（探测那一次、判「在不在」那一次）：文件说不好在不在——按还在处理 */
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "回滚到 A");
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.ok(onDisk(s, a.digest));
});

test("载入收尾那一次读失败不判成「已卸载」：实载实例照常登记", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.exec.hook = () => { s.memfs.failNext("readFileSync", { pathRe: /\/locks\//, code: "EIO" }); return Promise.resolve({ ok: true, result: "null" }); };
  const load = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  assert.equal((await s.list()).diagnostics.loadedWindows, 1, "实例登记在窗口载入账上");
});

test("上一个锁钉着坏清单：不给可执行的回滚（rollback=false）；修改时间在未来的坏锁不算「刚坏」；锁目录下的同名目录不算坏锁", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest);
  assert.equal(s.row(await s.list(), "snowtale").rollback, true);
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));   // A 钉着的清单坏了
  assert.equal(s.row(await s.list(), "snowtale").rollback, false);
  /* 坏锁的修改时间在未来（时钟回拨留下的）：不因为「刚坏」被永久保留 */
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, "{\"schema\":1,\"th");
  s.memfs.setMtime(junk, s.clock.t + 365 * 86400e3);
  s.gc();
  assert.equal(s.memfs.existsSync(junk), false, "未来修改时间不算刚坏：无人引用的坏锁照常回收");
  /* 锁目录下放一个同名的目录：不是锁，不算坏锁，也不动它 */
  s.memfs.mkdirSync(lockPath("cd".repeat(32)), { recursive: true });
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.equal(listing.diagnostics.corruptLocks, 0);
  assert.ok(s.memfs.existsSync(lockPath("cd".repeat(32))), "目录原样不动");
});

/* ---------- 版本身份＝依赖闭包（审计实测处置） ---------- */

test("同版本换了必需依赖（依赖闭包变了）：是要重新验证的新候选——检查／列表／同步都报可更新、更新换到新闭包；旧的回滚记录不沿用到它", async () => {
  const s = setup();
  const F = require("./helpers/theme-fixtures.cjs");
  /* 清单 7：snowtale 1.1.0＋snowtale.schema 1.0.0；清单 8：snowtale 1.1.0（入口包字节完全相同）＋snowtale.schema 1.1.0（内容不同） */
  const schemaAlt = F.schemaPackage(Object.assign({}, F.SCHEMA_OBJ, { defaults: Object.assign({}, F.SCHEMA_OBJ.defaults, { density: 500 }) }), "snowtale.schema@1.1.0");
  const c7 = s.fx.buildCatalog({ sequence: 7, versions: { snowtale: "1.1.0" } });
  const c8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0", schema: "1.1.0" }, rawText: (id) => (id === "snowtale.schema" ? schemaAlt : undefined) });
  const entry7 = c7.obj.packages.find((p) => p.id === "snowtale").rawSha256, entry8 = c8.obj.packages.find((p) => p.id === "snowtale").rawSha256;
  assert.equal(entry7, entry8, "前提：入口包字节相同");
  assert.notEqual(catIdent(c7, "snowtale"), catIdent(c8, "snowtale"), "身份＝依赖闭包摘要：换了必需依赖就是另一个版本");
  const KEYS7 = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.1.0", "snowtale.schema@1.0.0"];
  s.programCatalog(c7); s.programObjects(c7, KEYS7);
  await applyOk(s, s.wcA, "snowtale");   // 闭包 7 在用
  assert.deepEqual(Object.keys(s.health().good), [catIdent(c7, "snowtale")]);
  /* v3 无跨主题回滚锚点：直接让闭包 7 记为「被主动回滚」 */
  const c7Id = catIdent(c7, "snowtale");
  const h7 = JSON.parse(s.memfs.readFileSync(ASSETS + "/health.json").toString("utf8"));
  h7.held = Object.assign({}, h7.held, { [c7Id]: { at: s.clock.t } });
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify(h7));
  s.restart();
  assert.ok(s.health().held[c7Id], "闭包 7 记了回滚");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  /* 清单 8 到了：同一个版本号、新的依赖闭包 */
  s.programCatalog(c8);
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" });
  assert.equal(chk.ok, true, JSON.stringify(chk));
  assert.equal(chk.current, "1.1.0");
  assert.deepEqual(JSON.parse(JSON.stringify(chk.latest)), { version: "1.1.0", sequence: 8 }, "检查更新：同版本换了依赖＝有更新");
  const row = s.row(await s.list(), "snowtale");
  assert.equal(row.state, "update");
  assert.deepEqual(JSON.parse(JSON.stringify(row.latest)), { version: "1.1.0", sequence: 8 }, "列表同口径");
  s.programCatalog(c8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.deepEqual(JSON.parse(JSON.stringify(s.row(sync, "snowtale").latest)), { version: "1.1.0", sequence: 8 }, "自动同步：被回滚的是旧闭包，不拦新闭包");
  /* 更新并应用：换到新闭包（只补下新的 schema 对象） */
  const net = s.transport.calls.length;
  s.programObjects(c8, ["snowtale.schema@1.1.0"]);
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(up.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.ok(!(op.detail && op.detail.same), "不是「已是最新」：确实换了锁");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  assert.ok(s.doc().locks.snowtale.packages.some((p) => p.id === "snowtale.schema" && p.version === "1.1.0"), "锁里的必需依赖是新的");
  assert.ok(s.health().good[catIdent(c8, "snowtale")], "新闭包记了「跑过」");
  assert.equal(s.health().good[catIdent(c7, "snowtale")] !== undefined, true, "旧闭包的记录是它自己的（按闭包分开记）");
  assert.equal(s.transport.calls.length - net, 1, "只补下新 schema 一个对象");
});

/* ---------- 审计 02 余项处置 ---------- */

test("GC 删不掉的锁（EPERM／EBUSY）：这一轮它的对象与清单照旧当被引用，不留悬空锁；下一轮再删", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();   // 先让 B 之外的历史各归各位（此时 B 是最新候选，留着）
  /* 让 B 变成可回收：C 失败成为最新候选之后，B 只是更早的失败候选 */
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.failB(s.wcA, up2);
  const bDigest = s.files("locks").find((n) => n !== a.digest + ".json" && lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + n).toString()).version === "1.1.0");
  assert.ok(bDigest, "前提：B 的锁在盘上");
  const bObj = entrySha(s.b8, "snowtale");
  s.memfs.failNext("unlinkSync", { pathRe: new RegExp(bDigest.slice(0, 12)), code: "EPERM" });
  s.gc();
  assert.ok(s.files("locks").includes(bDigest), "删不掉：锁还在");
  assert.ok(s.memfs.existsSync(objPath(bObj)), "它的对象这一轮不删——不留悬空锁");
  s.gc();
  assert.equal(s.files("locks").includes(bDigest), false, "下一轮删掉");
  assert.equal(s.memfs.existsSync(objPath(bObj)), false, "对象随之回收");
  assert.ok(onDisk(s, a.digest), "A 完好");
});

test("清单目录读不了时「更新并应用」如实报 io_error（不是离线）；排水期窗口销毁不做 GC；assets 根下的 .tmp-* 与配置读不出时的陈旧 .part 都会被清", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.memfs.failNext("readdirSync", { pathRe: /\/catalog$/, code: "EIO" });
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(up.operationId);   // prepare 一受理就回操作号，错误在终态事件里
  assert.equal(op.error, "io_error");
  /* 排水期：窗口销毁回调不做 GC */
  await s.h.inst.quiesce();
  const before = s.memfs.snapshot().join("\n");
  s.gc();
  assert.equal(s.memfs.snapshot().join("\n"), before, "排水期不回收");
  s.h.inst.resume();
  /* assets 根下的 health.json.tmp-*（原子写被打断）与陈旧 .part：启动维护清掉 */
  s.memfs.writeFileSync(ASSETS + "/health.json.tmp-" + "a".repeat(12), "{}");
  s.memfs.writeFileSync(ASSETS + "/staging/" + "b".repeat(8) + ".part", "x");
  s.memfs.setMtime(ASSETS + "/health.json.tmp-" + "a".repeat(12), 0);
  s.memfs.setMtime(ASSETS + "/staging/" + "b".repeat(8) + ".part", 0);
  s.restart();
  assert.equal(s.memfs.existsSync(ASSETS + "/health.json.tmp-" + "a".repeat(12)), false, "assets 根下的临时文件被回收");
  assert.equal(s.memfs.existsSync(ASSETS + "/staging/" + "b".repeat(8) + ".part"), false, "陈旧的半截下载被回收");
});

/* ---------- 审计 04／10 余项处置（补丁 K） ---------- */

test("健康文件一次读不出（EACCES）：不把空表落盘；期间的改动排队，读得出来后补做——旧的回滚记录不丢", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.deepEqual(Object.keys(s.health().held), [bIdent(s)], "前提：B 的回滚记录在盘上");
  const before = s.memfs.readFileSync(ASSETS + "/health.json").toString("utf8");
  /* 健康文件这一阵子一直读不出（别的进程占着等）：域里每一次读都失败，改动先排队、不落盘 */
  const realRead = s.memfs.readFileSync;
  let blocked = true;
  s.memfs.readFileSync = function (p, ...rest) { if (blocked && /health\.json$/.test(String(p))) throw Object.assign(new Error("EACCES: " + p), { code: "EACCES" }); return realRead.call(s.memfs, p, ...rest); };
  s.restart();
  await s.list();
  const peek = () => realRead.call(s.memfs, ASSETS + "/health.json").toString("utf8");
  assert.equal(peek(), before, "读不出时没有任何写入：不拿空表盖掉真实记录");
  /* 期间再回滚一次（A→B：A 记回滚）——排队 */
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(peek(), before, "排队中：仍不落盘");
  blocked = false;
  /* 下一次读得出来：补做积压的改动后落盘。此时 B 是用户此刻的选择（第二次回滚回到 B），排队的那笔「解除 B 的回滚记录」照做 */
  await applyOk(s, s.wcA, "snowtale");
  s.memfs.readFileSync = realRead;   // 提交成功 → 改健康记录 → 先读（成功）→ 补做 → 写
  const after = s.health();
  assert.ok(after.held[catIdent(s.built, "snowtale")], "排队的那笔（A 记回滚）补上了");
  assert.equal(after.held[bIdent(s)], undefined, "B 是此刻的选择：它的回滚记录解除（排队的那笔 markChosen）");
  assert.ok(after.good[bIdent(s)] && after.good[catIdent(s.built, "snowtale")], "读不出来之前的记录都在（没被空表盖掉）");
});

test("自动同步驱动的更新（auto:true）：候选已被别的窗口判失败进了退避——原地核对后收尾，不试运行；auto 只许 update 意图", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);   // B 判失败（10 分钟退避）
  const net = s.transport.calls.length;
  const auto = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision, auto: true });
  assert.equal(auto.ok, true, JSON.stringify(auto));
  const op = await s.waitTerminal(auto.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.deepEqual(JSON.parse(JSON.stringify(op.detail)), { skipped: "cooling" }, "让路：不换锁、不试用");
  assert.equal(s.wcA.themeEvents.filter((e) => e.type === "trial" && e.operationId === auto.operationId).length, 0, "没有试运行");
  assert.equal(s.doc().locks.snowtale.version, "1.0.1");
  assert.equal(s.transport.calls.length, net, "零网络（用盘上清单原地核对）");
  const bad = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision, auto: true });
  assert.equal(bad.error, "invalid_request");
});

test("等卸载事务期间，别的窗口拉回清单把坏锁重建好：卸载按现在的盘面重算，重建好的那把也删（不再躲过卸载）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);   // A@7 在用
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });   // B@8 预取：非活动、非回滚锚点
  await s.waitTerminal(pf.operationId);
  assert.equal(locksOf(s, "snowtale"), 2, "前提：盘上有 A、B 两把锁");
  await s.elapse(65000);
  await s.list();   // 预取的操作记录过了 60 秒保留期被回收（在表的操作手里的锁也是可信重建来源）
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点（先装：装夹具雨会把清单 8 重新落盘）
  const bName = s.files("locks").find((n) => lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + n).toString()).version === "1.1.0");
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"th");   // B 的锁坏了
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  s.memfs.writeFileSync(ASSETS + "/catalog/8.json", s.b8.bytes.subarray(0, 40));   // 最高序号清单也坏了：B 的锁无从重建、归属无法确认
  assert.equal((await s.list()).diagnostics.corruptLocks, 1, "前提：一把修不好的坏锁");
  assert.equal(JSON.stringify((await s.list()).diagnostics.corrupt[0].themeId), "null", "前提：归属无法确认");
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async prunePrevious(req) { const out = await base.prunePrevious(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-remove", themeId: "snowtale", expectedRevision: s.doc().revision });
  await hit;
  /* 等待期间：别的窗口检查更新把清单 8 补回，随后的列表扫描按它把 B 的锁重建好 */
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcB, { action: "theme-check", themeId: "snowtale" })).ok, true);
  await s.req(s.wcB, { action: "theme-list" });
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()), "等待期间 B 的锁已重建好");
  release();
  const out = await pending;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(s.memfs.existsSync(ASSETS + "/locks/" + bName), false, "重建好的那把也删了");
  assert.equal(locksOf(s, "snowtale"), 0, "主题卸干净");
  assert.equal(s.row(await s.list(), "snowtale").state, "available");
});

test("提交的回执丢了但配置已落盘：按当前文档认账——操作成功收尾、记「跑过」、照常广播", async () => {
  const s = setup();
  const base = s.store;
  const casts = [];
  s.restart(null, { themeStore: Object.assign({}, base, { async commit(req) { await base.commit(req); return { ok: false, error: "io_error" }; } }), broadcastTheme: (doc) => casts.push(doc) });
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  await applyOk(s, s.wcA, "snowtale");
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"], "配置早已落盘");
  assert.deepEqual(Object.keys(s.health().good), [catIdent(s.built, "snowtale")], "记「跑过」");
  assert.equal(casts.length, 1, "各窗口拿到快照");
});

test("自动同步驱动的更新以网络类错误收场：记一笔退避（下一次自动同步不立刻再拉）；回放／过期的清单不解除退避", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);   // 只接受清单，B 的对象还没排
  /* 对象 404：更新以 not_found 收场（不是版本失败） */
  s.transport.push({ match: (url) => url.endsWith(s.b8.obj.packages.find((x) => x.id === "snowtale").assetName), status: 404 });
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(s.row(sync, "snowtale").latest.version, "1.1.0", "同步报了可更新");
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision, auto: true });
  const op = await settle(s, up);
  assert.equal(op.error, "not_found");
  assert.equal(s.health().sync.fails, 1, "记了退避");
  const net = s.transport.calls.length;
  const again = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(again.ok && again.skipped && again.backoff, true, "下一次自动同步受退避约束：" + JSON.stringify(again));
  assert.equal(s.transport.calls.length, net, "零网络");
  /* 回放的清单不算「恢复」：退避还在 */
  s.programCatalog(s.built);   // 序号 7 的旧清单＝回放
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" });
  assert.equal(chk.error, "replayed_catalog");
  const still = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(still.ok && still.backoff, true, "回放不解除退避");
});

test("活动锁的文件暂时不在（扫描不凭文档重建缺失文件）：自动同步仍把这个主题算作已装", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.unlinkSync(lockPath(a.digest));
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").state, "active", "列表按文档报在用");
  s.programCatalog(s.built);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").active, true, "同步认得这个已装主题");
  assert.equal(s.row(sync, "snowtale").current, "1.0.1");
});

test("冷层执行超时（窗口一时没空）是环境问题：操作回 window_busy，不记成版本失败", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  s.exec.hook = () => ({ ok: false, error: "exec_timeout" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "window_busy");
  assert.equal(s.health().failed && Object.keys(s.health().failed).length, 0, "不进失败表");
  s.exec.hook = null;
  await applyOk(s, s.wcA, "snowtale");   // 窗口有空了再来：照常成功
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"]);
});

/* ---------- 变异验证补齐（第一遍存活的变异体＝测试缺口，逐个补上对应用例） ---------- */

/* ---------- 第一轮独立审查（事务与版本一致性）回归：R1-F1～F4 ---------- */

/* 路径先归一成 POSIX 分隔符再匹配 pathRe：域经 path.join 在 Windows 上给出反斜杠路径，这里的 pathRe 都按 "/" 写
 * （内存 fs 的 failNext 同样先归一）——不归一的话「清单此刻读不出」的模拟在 Windows 上从不生效，用例以别的结局失败
 * （每日巡检 2026-12-25 WDA-483）。 */
const slashPath = (p) => (path.sep === "/" ? String(p) : String(p).split(path.sep).join("/"));

/* 让匹配 pathRe 的文件「一直读不出」（EACCES）：返回开关。用于「读不出来≠没有」的失败关闭用例 */
function blockReads(s, pathRe) {
  const realRead = s.memfs.readFileSync, st = { on: true };
  s.memfs.readFileSync = function (p, ...rest) { if (st.on && pathRe.test(slashPath(p))) throw Object.assign(new Error("EACCES: " + p), { code: "EACCES" }); return realRead.call(s.memfs, p, ...rest); };
  return { block(on) { st.on = on; }, peek: (file) => (s.memfs.existsSync(file) ? realRead.call(s.memfs, file).toString("utf8") : null) };
}
/* 让匹配 pathRe 的文件「一直写不进」（EACCES）：返回开关 */
function blockWrites(s, pathRe) {
  const realWrite = s.memfs.writeFileSync, st = { on: true };
  s.memfs.writeFileSync = function (p, ...rest) { if (st.on && pathRe.test(slashPath(p))) throw Object.assign(new Error("EACCES: " + p), { code: "EACCES" }); return realWrite.call(s.memfs, p, ...rest); };
  return { block(on) { st.on = on; } };
}
const noTrial = (s, wc, id) => wc.themeEvents.filter((e) => e.type === "trial" && e.operationId === id).length === 0;

test("R1-F1a 健康文件读不出期间 GC：别的主题的锁一把不删（说不清哪把是最近正常跑过的版本）；非活动主题不做版本选择（io_error）；读得出来后照常", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const bh = blockReads(s, /health\.json$/);
  s.restart();   // 域启动即做维护（含 GC）
  s.gc();
  assert.ok(onDisk(s, a.digest), "A 的锁不删");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "A 独占的对象不删");
  assert.ok(s.memfs.existsSync(ASSETS + "/catalog/7.json"), "A 钉着的清单不删");
  const net = s.transport.calls.length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "io_error", "说不清选哪把：如实回文件系统错误——实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.ok(noTrial(s, s.wcA, reply.operationId), "没有试运行");
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "io_error", "非活动主题的自动载入同样不做选择");
  bh.block(false);
  s.gc();
  assert.ok(onDisk(s, a.digest) && s.memfs.existsSync(objPath(snowDigest(s.built))), "读得出来后：A 是最近正常跑过的版本，留下");
  /* 应用：先试没跑过的 B（照常把门）；B 失败之后用的是 A */
  const first = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, first)).error, "init_failed");
  const second = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, second.operationId);
  assert.equal(trial.lockDigest, a.digest, "B 失败之后：用的是 A");
});

test("R1-F1b 健康文件读不出期间：普通应用不选回被回滚的版本（io_error）、自动同步不驱动、自动更新让路；活动主题照常；读得出来后仍是 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);   // A 在用，B 记了回滚
  const bh = blockReads(s, /health\.json$/), disk = bh.peek(ASSETS + "/health.json");
  s.restart();
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "活动锁来自配置文档：照常载入");
  /* 自动同步驱动的更新：让路（不把用户回滚过的 B 更回去） */
  s.programCatalog(s.b8);
  const auto = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision, auto: true });
  const autoOp = await s.waitTerminal(auto.operationId);
  assert.deepEqual(JSON.parse(JSON.stringify(autoOp.detail)), { skipped: "cooling" }, "自动更新让路——实际 " + JSON.stringify({ stage: autoOp.stage, error: autoOp.error, detail: autoOp.detail }));
  assert.ok(noTrial(s, s.wcA, auto.operationId), "没有试运行");
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  /* 切回默认：A 只靠回滚记录挡住 B——普通应用拒绝选择 */
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal((await s.waitTerminal(reply.operationId)).error, "io_error", "说不清 B 是不是被回滚过的：不做选择");
  assert.ok(noTrial(s, s.wcA, reply.operationId));
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok && !!sync.skipped, true, "自动同步这一轮不驱动——实际 " + JSON.stringify(sync));
  assert.equal((await s.list()).diagnostics.healthError, "unreadable", "可诊断：健康记录此刻读不出");
  assert.equal(bh.peek(ASSETS + "/health.json"), disk, "读不出期间不落盘");
  bh.block(false);
  assert.equal((await s.list()).diagnostics.healthError, null);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "读得出来后：用的是 A，不是被回滚的 B");
});

test("R1-F2 健康文件读不出期间积压的改动：读得出来后的第一次读就补做并落盘——哪怕其后没有任何要写的改动；域重启不丢", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const bh = blockReads(s, /health\.json$/), disk = bh.peek(ASSETS + "/health.json");
  s.restart();
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);   // 回滚记录排队
  assert.equal(bh.peek(ASSETS + "/health.json"), disk, "读不出：不落盘");
  bh.block(false);
  await s.list();   // 读得出来：这一读就把积压的改动补做并落盘
  assert.ok(JSON.parse(bh.peek(ASSETS + "/health.json")).held[bIdent(s)], "积压的回滚记录落盘——实际 " + bh.peek(ASSETS + "/health.json"));
  s.restart();
  assert.ok(s.health().held[bIdent(s)], "域重启后仍在");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "切回默认再应用：仍是 A");
});

test("R1-F3a 清单文件一次瞬时读不出（EACCES）：应用在用的健康版本回 io_error——不记版本失败、不联网；下一次照常", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const net = s.transport.calls.length;
  s.memfs.failNext("readFileSync", { pathRe: /\/catalog\/7\.json$/, code: "EACCES" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.equal(s.transport.calls.length, net, "零网络（不联网补拉清单）");
  assert.equal(Object.keys(s.health().failed || {}).length, 0, "不记版本失败——实际 " + JSON.stringify(s.health().failed));
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  await applyOk(s, s.wcA, "snowtale");
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
});

test("R1-F3b 对象文件一次瞬时读不出（EACCES）：不当成缺失去重下——io_error、零网络、不记失败", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);   // 非活动：走完整的计划—核对
  const net = s.transport.calls.length;
  s.memfs.failNext("readFileSync", { pathRe: /\/objects\//, code: "EACCES" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.equal(Object.keys(s.health().failed || {}).length, 0, JSON.stringify(s.health()));
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest);
});

test("R1-F3c 非活动主题的载入核对遇到对象读不出：回 io_error 而不是 integrity_failed——完好的版本不被误拒", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.memfs.failNext("readFileSync", { pathRe: /\/objects\//, code: "EACCES" });
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "io_error");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "下一次读得出来：照常载入");
});

test("R1-F3d 非活动主题应用时清单读不出：io_error、不记失败——之后的自动载入照常（不把完好的版本拒之门外）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await s.installRain(s.wcA);
  const net = s.transport.calls.length;
  s.memfs.failNext("readFileSync", { pathRe: /\/catalog\/7\.json$/, code: "EACCES" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal((await settle(s, reply)).error, "io_error");
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.equal(Object.keys(s.health().failed || {}).length, 0, JSON.stringify(s.health()));
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "自动载入照常");
});

test("R1-F3e 「校验并修复」遇到在用版本钉着的清单读不出：io_error——不联网、不换版本、不清回滚锚点", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest);   // B 在用，A 是回滚锚点
  const rev = s.doc().revision, net = s.transport.calls.length;
  s.memfs.failNext("readFileSync", { pathRe: /\/catalog\/8\.json$/, code: "EACCES" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.equal(s.doc().revision, rev, "配置没动");
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest, "回滚锚点不清");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0", "不换版本");
});

test("最高序号的清单此刻读不出：「更新并应用」回 io_error——不拿旧的当最新、也不判「已是最新」", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);   // 盘上有清单 8（B）
  const bc = blockReads(s, /\/catalog\/8\.json$/);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error, detail: op.detail }));
  assert.equal(s.doc().locks.snowtale.version, "1.0.1");
  bc.block(false);
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, again.operationId);
  assert.notEqual(trial.lockDigest, s.doc().locks.snowtale.digest, "读得出来后：照常更新到 B");
});

test("R1-F4 卸载等清锚点事务期间域进了排水（换代中途）：旧代回 unavailable、不动盘——之后重试即完成", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async prunePrevious(req) { const out = await base.prunePrevious(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-remove", themeId: "snowtale", expectedRevision: s.doc().revision });
  await hit;   // 事务已落盘，回执停在半路
  await s.h.inst.quiesce();   // 旧代排水：换代中途（新代可能已在应用同一主题）
  release();
  const out = await pending;
  assert.equal(out.ok, false, "实际 " + JSON.stringify(out));
  assert.equal(out.error, "unavailable");
  assert.ok(onDisk(s, a.digest), "锁没被删");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "对象没被删");
  assert.equal(s.doc().previousLocks.snowtale || null, null, "配置事务已落盘（无妨）");
  s.h.inst.resume();
  assert.equal((await s.remove(s.wcA, "snowtale")).ok, true, "重试即完成");
  assert.equal(onDisk(s, a.digest), false);
});

test("T53 试用令牌已发出后取消：被取消的实例带着有效令牌迟到的 theme-ready——拒收、不提交配置、不记失败", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");   // 停在首帧之前，令牌已随试用事件发出
  assert.ok(trial && trial.token, "前提：令牌已发出");
  assert.equal((await s.req(s.wcA, { action: "theme-cancel", operationId: reply.operationId })).ok, true);
  assert.equal((await s.waitTerminal(reply.operationId)).stage, "cancelled");
  const late = await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token });
  assert.equal(late.ok, false, "迟到的首帧回执必须拒收——实际 " + JSON.stringify(late));
  assert.equal(late.error, "unknown_operation");
  assert.deepEqual([...(s.doc()).activeThemeIds], [], "取消＝不激活");
  assert.equal(s.doc().locks.snowtale || null, null);
  assert.equal(s.store.calls.commit, 0, "没有提交");
  assert.equal(Object.keys(s.health().failed || {}).length + Object.keys(s.health().good || {}).length, 0, "不记失败、不记「跑过」");
  assert.equal(s.h.inst.api.debugOps().get(reply.operationId).stage, "cancelled", "终态不被迟到回执改写");
  /* 同一把锁之后正常应用照常成功 */
  await applyOk(s, s.wcA, "snowtale");
  assert.deepEqual([...(s.doc()).activeThemeIds], ["snowtale"]);
});

test("T21 A 跑过→预下载 B（没试运行）→切夹具雨→默认→GC：最近正常运行的 A 留下（此刻「选中」的是 B，A 只靠健康记录保护）；B 试运行失败后用 A", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  assert.deepEqual(Object.keys(s.health().good), [identOf(s.doc().locks.snowtale)], "前提：A 记了「跑过」");
  await prefetchB(s, s.wcA);
  await switchRain(s, s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  assert.equal(s.doc().locks.snowtale || null, null, "snowtale 已停用");
  s.gc();
  assert.ok(onDisk(s, a.digest), "GC 不得删除最近正常运行的 A：它不是此刻选中的版本（B 还没试运行过），但它是 B 失败时的退路");
  assert.ok(s.memfs.existsSync(objPath(snowDigest(s.built))), "A 独占的资源对象也留下");
  assert.ok(s.memfs.existsSync(ASSETS + "/catalog/7.json"), "A 的载入核对要用序号 7 的清单");
  /* 离线：选中的 B 试运行失败——再应用用的是 A */
  const net = s.transport.calls.length;
  const first = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, first)).error, "init_failed");
  const second = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, second.operationId);
  assert.equal(trial.lockDigest, a.digest, "B 失败之后：用的是 A");
  assert.equal((await succeed(s, s.wcA, second)).ok, true);
  await s.waitTerminal(second.operationId);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.equal(s.transport.calls.length, net, "全程离线");
});

/* 卸载等「清回滚锚点」事务期间，别的窗口给这个主题落了一把新锁（B@8）——受理那次扫描没见过它。parked 夹具：事务落盘后回执停在半路，
 * 等用例把 B 的锁写回盘上再放行。 */
async function removeWithLateLock(s, blockUnlink) {
  const a = await s.installSnow(s.wcA);   // A@7 在用
  await prefetchB(s, s.wcA);   // B@8 预取：非活动、非回滚锚点
  assert.equal(locksOf(s, "snowtale"), 2, "前提：盘上有 A、B 两把锁");
  const bName = s.files("locks").find((n) => n !== a.digest + ".json" && lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + n).toString()).version === "1.1.0");
  const bBytes = s.memfs.readFileSync(ASSETS + "/locks/" + bName);
  const bObj = entrySha(s.b8, "snowtale"), bObjBytes = s.memfs.readFileSync(objPath(bObj));
  s.memfs.unlinkSync(ASSETS + "/locks/" + bName);   // 卸载受理时 B 的锁不在盘上
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点（卸载要先等清锚点的事务）
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async prunePrevious(req) { const out = await base.prunePrevious(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-remove", themeId: "snowtale", expectedRevision: s.doc().revision });
  await hit;
  /* 等待期间：别的窗口的应用走完下载、落了 B 的锁和它独占的对象（它的操作不在本代的表里，受理那次扫描也没见过这把锁；
   * 下面的新城实例启动时做过一轮回收——那把没了锁的对象已被清掉，所以对象也要一起写回） */
  s.memfs.writeFileSync(objPath(bObj), bObjBytes);
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, bBytes);
  if (blockUnlink) s.memfs.failNext("unlinkSync", { pathRe: new RegExp(bName.slice(0, 12)), code: "EBUSY" });   // 新落的这把删不掉（victim 里 A 在前、B 在后：第一把删得掉的是 A，失败的正是 B）
  const before = objectBytes(s);
  release();
  const out = await pending;
  return { a, bName, bObj, before, out };
}
const objectBytes = (s) => { const m = new Map(); for (const name of s.files("objects")) m.set(name, s.memfs.readFileSync(objPath(name)).length); return m; };

test("等卸载事务期间，别的窗口给这个主题落了一把新锁：返回后按现在的盘面重算——新锁一起清掉，释放字节把它独占的对象也算进去", async () => {
  const s = setup();
  const { out, bObj, before } = await removeWithLateLock(s, false);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(locksOf(s, "snowtale"), 0, "等待期间新落的锁也清掉");
  assert.equal(s.memfs.existsSync(objPath(bObj)), false, "它的独占对象随之回收");
  assert.equal(s.row(await s.list(), "snowtale").state, "available", "主题卸干净，不残留「已下载」");
  const after = objectBytes(s), deleted = [...before.keys()].filter((n) => !after.has(n)).reduce((n, name) => n + before.get(name), 0);
  assert.ok(deleted > 0, "前提：确实回收了对象");
  assert.equal(out.freed, deleted, "释放字节＝实际删掉的对象字节（含等待期间那把新锁独占的对象）");
});

test("等卸载事务期间新落的锁删不掉（EBUSY）：如实回 file_in_use、它的对象留着——不说成卸载成功", async () => {
  const s = setup();
  const before = objectBytes(s);
  const { bName, bObj, out } = await removeWithLateLock(s, true);
  assert.equal(out.error, "file_in_use", "实际 " + JSON.stringify(out));
  assert.equal(s.memfs.existsSync(ASSETS + "/locks/" + bName), true, "删不掉：锁还在");
  assert.equal(s.memfs.existsSync(objPath(bObj)), true, "它的对象这一轮不删——不留悬空锁");
  const gone = [...before.keys()].filter((name) => !s.memfs.existsSync(objPath(name)));
  assert.equal(gone.includes(bObj), false);
  assert.equal(out.freed, undefined, "中止的卸载不报释放字节");
  /* 障碍过去再点一次：完成 */
  const again = await s.remove(s.wcA, "snowtale");
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(locksOf(s, "snowtale"), 0);
  assert.equal(s.memfs.existsSync(objPath(bObj)), false);
});

test("排水期窗口销毁不做 GC——有东西可删时也不删（旧代不知道新代在途操作手里的锁）；恢复后照常回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);
  /* C 失败成为最新候选之后，B 只是更早的失败候选：可回收 */
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.failB(s.wcA, up2);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json" && lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + n).toString()).version === "1.1.0");
  assert.ok(bName, "前提：B 的锁在盘上");
  const bObj = entrySha(s.b8, "snowtale");
  await s.h.inst.quiesce();
  const before = s.memfs.snapshot().join("\n");
  s.gc();
  assert.equal(s.memfs.snapshot().join("\n"), before, "排水期：窗口销毁不回收");
  s.h.inst.resume();
  s.gc();
  assert.equal(s.files("locks").includes(bName), false, "对照：恢复后 B 的锁可回收（上一条断言不是空转）");
  assert.equal(s.memfs.existsSync(objPath(bObj)), false, "对象随之回收");
  assert.ok(onDisk(s, a.digest), "A 完好");
});

test("上一个版本的锁文件确实不在了、可这一刻连它都探测不了（EACCES）：说不清在不在——按还在处理，按文档里的锁重建后照常回滚，不清回滚指针", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);   // 夹具雨在用，A 是回滚锚点
  s.memfs.unlinkSync(lockPath(a.digest));   // 文件确实不在了
  /* 两次 lstat 都失败（探测那一次、判「在不在」那一次）：只有 ENOENT 才算「不在」——EACCES 是说不好 */
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "回滚到 A");
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "A 的锁按文档重建");
});

test("回滚锚点的锁探测不了也重建不了（写不进）：失败关闭——回滚回 integrity_failed，回滚指针不清", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await switchRain(s, s.wcA);
  const rev = s.doc().revision;
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  s.memfs.failNext("lstatSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  s.memfs.failNext("writeFileSync", { pathRe: /\/locks\//, code: "EACCES" });
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: rev });
  assert.equal(rb.error, "integrity_failed");
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest, "回滚指针原样保留（没有走清锚点的事务）");
  assert.equal(s.doc().revision, rev, "配置没动");
  /* 障碍过去之后：文件读得出来，照常回滚 */
  const rb2 = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: rev });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
});

test("锁钉着的清单坏了：更新的几份清单里同版本的那份优先（修复不跨版本）——最新清单上是别的版本时，仍按同版本重算", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);   // A@7（1.0.1）在用
  const same8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.1" } });   // 同版本、同字节，序号 8
  s.programCatalog(same8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programCatalog(s.b9);   // 序号 9：SnowTale 1.2.0
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));   // A 的锁钉着的那份清单坏了
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "integrity_failed", "载入核对过不去");
  s.programCatalog(s.b9);   // 修复时联网补回的只有最新序号那一份
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal(trial.lockDigest !== a.digest, true, "换了一把锁");
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(s.doc().locks.snowtale.version, "1.0.1", "修的还是同一个版本：不借修复之名跨到 1.2.0");
  assert.equal(s.doc().locks.snowtale.catalogSequence, 8, "挪到同版本的那份完好清单上");
  assert.equal(s.transport.calls.filter((c) => c.url.includes("themes-objects")).length, 0, "对象都在盘上：零对象下载");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "修好之后照常载入");
});

/* ---------- 第二、三轮独立审查（对抗 R3–R5、性能 R2-01）回归 ---------- */

test("对抗 R3：「校验并修复」能修到的只有用户回滚过的版本——不试运行、不提交、不解除回滚记录（rolled_back）；「更新并应用」才是明确重选", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);   // A 在用，B 记了回滚
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));   // A 钉着的清单坏了
  s.programCatalog(s.b8);   // 修复时联网补回的只有最新序号（8）——上面的版本正是 B
  const rev = s.doc().revision;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev });
  const op = await settle(s, reply);
  assert.equal(op.error, "rolled_back", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.ok(noTrial(s, s.wcA, reply.operationId), "没有试运行");
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "在用版本不变");
  assert.equal(s.doc().revision, rev, "没有提交");
  assert.ok(s.health().held[bIdent(s)], "回滚记录不解除");
  assert.equal(Object.keys(s.health().failed || {}).length, 0, "不记版本失败");
  /* 明确重选：「更新并应用」照常换到 B，提交成功才解除回滚记录 */
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, up2.operationId);
  assert.notEqual(trial.lockDigest, a.digest);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up2.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(up2.operationId)).stage, "done");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  assert.equal(s.health().held[bIdent(s)], undefined, "明确重选并提交成功：解除");
});

test("对抗 R3：盘上可用的只有用户回滚过的版本（不在用）——修复不替用户重选（修好就会把回滚掉的版本换回来）；点「应用」才是明确重选", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const bLock = s.doc().locks.snowtale.digest;
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);   // A、B 都不在文档里
  await s.elapse(65000);   // 在表的操作记录过了 60 秒保留期（它们手里的锁也是可信重建来源）
  /* A 的锁坏了、它的清单也没了（重建不了）；B 的锁也坏了——这一阵子锁目录写不进，重建不了：盘上没有可用的锁 */
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(lockPath(a.digest), s.clock.t);
  s.memfs.writeFileSync(lockPath(bLock), "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(lockPath(bLock), s.clock.t);
  s.memfs.unlinkSync(ASSETS + "/catalog/7.json");
  const bw = blockWrites(s, /\/locks\//);
  assert.ok(s.health().held[bIdent(s)], "前提：B 的回滚记录还在（有坏锁在时不清记录）");
  s.programCatalog(s.b8);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const op = await settle(s, reply);
  assert.equal(op.error, "rolled_back", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.ok(noTrial(s, s.wcA, reply.operationId));
  assert.equal(s.doc().locks.snowtale || null, null, "没有提交");
  assert.ok(s.health().held[bIdent(s)], "回滚记录不解除");
  bw.block(false);
  /* 点「应用」＝明确重选：重装 B、试运行、提交 */
  s.programCatalog(s.b8);
  const ap = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, ap.operationId);
  assert.notEqual(trial.lockDigest, a.digest);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: ap.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(ap.operationId)).stage, "done");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  assert.equal(s.health().held[bIdent(s)], undefined);
});

test("对抗 R4：同步退避只记在自动链上——自动链第二条的网络类失败不因门闩已被放开而漏记；手动操作的网络类失败不占自动同步的退避", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  /* 同步成功：门闩占上 */
  s.programCatalog(s.b8);
  const sync1 = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync1.ok && !sync1.skipped, true, "自动同步照常——实际 " + JSON.stringify(sync1));
  /* 自动链第一条：更新以非网络类错误收场（门闩被它放开），不记退避 */
  s.programObjects(s.b8, ["snowtale@1.1.0"]);
  const auto = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision, auto: true });
  assert.equal((await s.failB(s.wcA, auto)).error, "init_failed");
  assert.equal(s.health().sync && s.health().sync.fails, undefined, "非网络类失败不记退避");
  /* 自动链第二条：预取以网络类错误收场——门闩已经放开，退避照样要记（此前漏记，下一次同步立刻再打网络） */
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);   // 清单 9（C）进盘；C 的对象不排＝离线
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision, auto: true });
  const pfOp = await settle(s, pf);
  assert.ok(pfOp.error === "offline" || pfOp.error === "not_found", "前提：网络类错误收场——实际 " + pfOp.error);
  assert.equal(s.health().sync.fails, 1, "自动链的网络类失败记退避");
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-sync" })).backoff, true, "下一次自动同步受退避约束");
  /* 手动检查成功：清退避；同步再次占上门闩 */
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-sync" })).ok, true);
  /* 手动应用以网络类错误收场：不占自动同步的退避（此前误记，自动同步随后被退避拦住） */
  const manual = await s.prepare(s.wcA, { themeId: "fixture.rain", intent: "apply", expectedRevision: s.doc().revision });
  const mOp = await settle(s, manual);
  assert.ok(mOp.error === "offline" || mOp.error === "not_found", "前提：网络类错误收场——实际 " + mOp.error);
  assert.equal(s.health().sync && s.health().sync.fails, undefined, "手动失败不占自动同步的退避——实际 " + JSON.stringify(s.health().sync));
  s.programCatalog(s.b9);
  const sync2 = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync2.ok && !sync2.backoff, true, "自动同步不受影响——实际 " + JSON.stringify(sync2));
  assert.equal((await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision, auto: "yes" })).error, "invalid_request", "auto 只许布尔");
});

test("对抗 R5：下载阶段就判失败的候选（锁不在盘）——失败记录不被 GC 清掉：退避保住；版本不再发布后记录才清", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.transport.push({ match: (u) => u.endsWith(s.b8.obj.packages.find((p) => p.id === "snowtale").assetName), body: Buffer.from("not the real package bytes") });
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal((await settle(s, up)).error, "integrity_failed");
  assert.equal(locksOf(s, "snowtale"), 1, "前提：B 的锁没落盘");
  assert.ok(Object.keys(s.health().failed)[0].startsWith("snowtale@1.1.0:"), "记了 B 的失败——实际 " + JSON.stringify(s.health().failed));
  s.gc();
  assert.equal(Object.keys(s.health().failed).length, 1, "GC 不清掉还在发布的版本的失败记录");
  s.programCatalog(s.b8);
  assert.equal(s.row(await s.req(s.wcA, { action: "theme-sync" }), "snowtale").latest, null, "退避期内：自动同步不重推 B");
  /* 清单 9 上 B 不再发布：记录随之清掉 */
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.gc();
  assert.equal(Object.keys(s.health().failed).length, 0, "实际 " + JSON.stringify(s.health().failed));
});

test("性能 R2-01：一直读不出、没人引用、也认不出来的锁——记下首次读不出的时间；不满 7 天留着（哪怕修改时间很旧），满 7 天当坏锁清走", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, "{\"schema\":1,\"themeId\":\"snowtale\"}");
  s.memfs.setMtime(junk, s.clock.t - 30 * 86400e3);   // 修改时间很旧：不能据此判「坏了很久」
  blockReads(s, new RegExp("ab".repeat(32)));
  s.gc();
  assert.ok(s.memfs.existsSync(junk), "不满 7 天：留着");
  assert.ok(onDisk(s, a.digest), "活动主题完好");
  assert.ok(s.health().unread && s.health().unread["ab".repeat(32) + ".json"], "记下首次读不出的时间——实际 " + JSON.stringify(s.health().unread));
  await s.elapse(8 * 86400e3);
  s.gc();
  assert.equal(s.memfs.existsSync(junk), false, "连续 7 天读不出、没人引用：清走");
  assert.equal(s.health().unread && s.health().unread["ab".repeat(32) + ".json"], undefined, "计时随之清掉");
  assert.ok(onDisk(s, a.digest), "活动主题完好");
});

test("性能 R2-01：在用主题的锁文件一直读不出、重建不了——按文件名对上配置文档里的锁：归属可确认（列表报资源损坏）、GC 不删；卸载能把它清走", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  blockReads(s, new RegExp(a.digest));
  let listing = await s.list();
  assert.equal(s.row(listing, "snowtale").damaged, 1, "归属可确认：算一处资源损坏——实际 " + JSON.stringify(s.row(listing, "snowtale")));
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.deepEqual(JSON.parse(JSON.stringify(listing.diagnostics.corrupt[0])), { name: a.digest.slice(0, 12), themeId: "snowtale", kind: "unreadable", reason: "EACCES", full: false });
  await s.elapse(8 * 86400e3);
  s.gc();
  assert.ok(s.memfs.existsSync(lockPath(a.digest)), "被配置文档引用：读不出也不删");
  await switchRain(s, s.wcA);   // 夹具雨在用；读不出的 A 是回滚锚点
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), false, "卸载把读不出的锁清走");
});

test("瞬时读不出、可信来源里有同一把锁：当场按可信来源重建好——不多报一处损坏，载入照常", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.failNext("readFileSync", { pathRe: new RegExp(a.digest), code: "EACCES" });
  const listing = await s.list();
  assert.equal(listing.diagnostics.unreadableLocks + listing.diagnostics.corruptLocks, 0, "已重建好：" + JSON.stringify(listing.diagnostics.corrupt));
  assert.equal(s.row(listing, "snowtale").damaged, undefined);
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
  assert.equal(s.health().unread && Object.keys(s.health().unread).length, 0, "不留计时");
});

/* ---------- 审查修复的边界（变异验证补齐） ---------- */

test("同版本的那份清单此刻读不出：修复不退到更新版本（说不清同版本在不在）——io_error、不改文档", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);   // A@7（1.0.1）在用
  const same8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.1" } });   // 同版本同字节，序号 8
  s.programCatalog(same8);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programCatalog(s.b9);   // 序号 9：SnowTale 1.2.0
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.memfs.writeFileSync(ASSETS + "/catalog/7.json", s.built.bytes.subarray(0, 50));   // A 钉着的清单坏了
  const bc = blockReads(s, /\/catalog\/8\.json$/), rev = s.doc().revision, net = s.transport.calls.length;
  s.programCatalog(s.b9);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "不借修复之名换到 1.2.0");
  assert.equal(s.doc().revision, rev);
  assert.equal(s.transport.calls.filter((u) => u.url.includes("themes-objects")).length, 0, "零对象下载");
  bc.block(false);
  s.programCatalog(s.b9);
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, again.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: again.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(again.operationId)).stage, "done", "读得出来后：同版本重算修复照常");
  assert.equal(s.doc().locks.snowtale.version, "1.0.1");
  assert.equal(s.doc().locks.snowtale.catalogSequence, 8);
});

test("对抗 R3：盘上可用的只有回滚过的版本（它的锁完好、不在用）——修复同样不替用户重选；点「应用」才是明确重选", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await succeed(s, s.wcA, up); await s.waitTerminal(up.operationId);
  const bLock = s.doc().locks.snowtale.digest;
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  await switchRain(s, s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);   // A、B 都不在文档里
  await s.store.prunePrevious({ protocol: 1, expectedRevision: s.doc().revision, themeId: "snowtale" });
  await s.elapse(65000);   // 在表的操作记录过了保留期
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // A 的锁坏了、清单 7 没了：重建不了
  s.memfs.setMtime(lockPath(a.digest), s.clock.t);
  s.memfs.unlinkSync(ASSETS + "/catalog/7.json");
  assert.equal(s.row(await s.list(), "snowtale").installedVersion, "1.1.0", "前提：盘上可用的只有 B");
  const rev = s.doc().revision;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev });
  const op = await settle(s, reply);
  assert.equal(op.error, "rolled_back", "实际 " + JSON.stringify({ stage: op.stage, error: op.error, detail: op.detail }));
  assert.ok(noTrial(s, s.wcA, reply.operationId), "修好了也不试运行、不提交");
  assert.equal(s.doc().locks.snowtale || null, null);
  assert.ok(s.health().held[bIdent(s)], "回滚记录不解除");
  const ap = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, ap.operationId);
  assert.equal(trial.lockDigest, bLock, "点「应用」＝明确重选 B");
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: ap.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(ap.operationId)).stage, "done");
  assert.equal(s.doc().locks.snowtale.version, "1.1.0");
  assert.equal(s.health().held[bIdent(s)], undefined);
});

test("读不出计时已满 7 天、但文件是几天前重写的：按修改时间留着；自那次写入起再满 7 天才清", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, "{\"schema\":1}");
  blockReads(s, new RegExp("ab".repeat(32)));
  s.gc();   // 第一次读到它读不出：记时
  await s.elapse(6 * 86400e3);
  s.memfs.writeFileSync(junk, "{\"schema\":1,\"x\":1}");   // 6 天后被重写过（比如按可信来源重建），仍读不出：计时不重置
  s.memfs.setMtime(junk, s.clock.t);
  await s.elapse(2 * 86400e3);
  s.gc();
  assert.ok(s.memfs.existsSync(junk), "计时虽满 7 天，文件是 2 天前写的：留着（修改时间在 7 天内）");
  assert.ok(onDisk(s, a.digest));
  await s.elapse(6 * 86400e3);
  s.gc();
  assert.equal(s.memfs.existsSync(junk), false, "自那次写入起又满 7 天读不出、没人引用：清走");
});

test("盘上只剩修不好的坏锁、最高序号的清单此刻读不出：修复回 io_error（说不清该按哪份修），不改文档", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);   // 清单 8 进盘，B 不装
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  await s.elapse(65000);
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // A 的锁坏了、清单 7 没了：重建不了
  s.memfs.setMtime(lockPath(a.digest), s.clock.t);
  s.memfs.unlinkSync(ASSETS + "/catalog/7.json");
  const bc = blockReads(s, /\/catalog\/8\.json$/), rev = s.doc().revision;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev });
  const op = await settle(s, reply);
  assert.equal(op.error, "io_error", "实际 " + JSON.stringify({ stage: op.stage, error: op.error }));
  assert.equal(s.doc().revision, rev);
  bc.block(false);
});

test("健康文件内容损坏：记录按空表用（应用照常），但损坏时盘上的锁这一代都留着（启动维护会用空表重写文件，保护不随之消失）；下一代起照常回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  await switchRain(s, s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  await s.store.prunePrevious({ protocol: 1, expectedRevision: s.doc().revision, themeId: "snowtale" });
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":");   // 内容坏了（不是读不出）
  s.restart();
  s.gc();
  assert.ok(onDisk(s, a.digest) && s.memfs.existsSync(objPath(snowDigest(s.built))), "说不清哪把是最近正常跑过的版本：别的主题的锁与对象都不删");
  /* 应用照常（按空表：没跑过的 B 先试）；提交成功后健康文件被重写 */
  const { reply, trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.notEqual(trial.lockDigest, a.digest, "记录没了：先试没跑过的 B");
  assert.equal((await succeed(s, s.wcA, reply)).ok, true);
  await s.waitTerminal(reply.operationId);
  assert.ok(s.health().good[bIdent(s)] && !s.health().good[catIdent(s.built, "snowtale")], "健康文件已被重写：只记得文档里的锁与这次提交，A 的旧记录回不来");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, a.digest), "这一代：损坏时盘上的锁都留着");
  s.restart();   // 下一代：健康文件完好了，按记录来
  s.gc();
  assert.equal(onDisk(s, a.digest), false, "A 没有记录、不是选中版本：回收");
});

/* ---------- 收口审查与状态机实测补齐（2026-12-23） ---------- */

/* 某主题某版本在盘上的锁（没有＝null） */
const versionLock = (s, themeId, version) => { for (const name of s.files("locks")) { const l = lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + name).toString("utf8")); if (l && l.themeId === themeId && l.version === version) return l; } return null; };
/* C＝snowtale 1.2.0（清单 9）预下载落锁，不试运行 */
async function prefetchC(s, wc) {
  s.programCatalog(s.b9);
  assert.equal((await s.req(wc, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const pf = await s.req(wc, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  assert.equal(pf.ok, true, JSON.stringify(pf));
  const op = await s.waitTerminal(pf.operationId);
  assert.equal(op.detail.prefetched, true, op.error);
}

test("时钟回拨后 A→B→预下载 C→切夹具雨→默认→GC：最近成功运行的 B 留下、更早的 A 回收——「跑过」的先后按只增不减的序号，不按墙钟时间", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.clock.t -= 20 * 60e3;   // 系统时钟往回拨 20 分钟
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  const g = s.health().good;
  assert.equal(s.health().n, 2);
  assert.ok(g[bIdent(s)].k > g[catIdent(s.built, "snowtale")].k, "B 晚于 A 跑通：序号只增不减，墙钟回拨不改变先后（此前比时间，回拨后 A 反而排在前面）");
  assert.ok(g[bIdent(s)].at < g[catIdent(s.built, "snowtale")].at, "前提：按墙钟时间 A 确实更晚");
  await prefetchC(s, s.wcA);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(versionLock(s, "snowtale", "1.1.0"), "B 留下：它是最近成功运行的版本（C 还没试运行过，B 是 C 失败时的退路）");
  assert.equal(versionLock(s, "snowtale", "1.2.0") ? onDisk(s, versionLock(s, "snowtale", "1.2.0").digest) : false, true, "C 留下：选中版本＝最新候选");
  assert.equal(onDisk(s, a.digest), false, "A 是更早跑通的版本：回收");
});

test("回滚到的版本算「最近成功运行的版本」：A→B→回滚 A→预下载 C→切夹具雨→默认→GC，A 留下（用户主动回滚到的版本也在回收的保护内）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
  await prefetchC(s, s.wcA);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, a.digest), "A 是用户刚回滚到的版本：留下（此前只解除它的记录、不记先后，回收时把它当成比 B 更早的版本清掉）");
  assert.equal(versionLock(s, "snowtale", "1.1.0"), null, "B 被回滚过、又不在文档里：回收");
});

test("卸载当场清掉这个主题的回滚记录与「跑过」记录——盘上有修不好的坏锁、这一轮回收不清记录时也一样", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.ok(s.health().held[bIdent(s)] && s.health().good[identOf(s.doc().locks.snowtale)], "前提：B 记了回滚、A 记了跑过");
  await switchRain(s, s.wcA);
  /* 在用主题的锁文件被改坏、这一轮里一直重建不了：回收见「有坏锁在」就不清记录 */
  const rain = s.doc().locks["fixture.rain"].digest;
  s.memfs.writeFileSync(lockPath(rain), "{\"schema\":1,\"th");
  for (let i = 0; i < 8; i++) s.memfs.failNext("writeFileSync", { pathRe: /\/locks\/.*\.tmp-/, code: "EACCES" });
  const out = await s.remove(s.wcA, "snowtale");
  s.memfs.failQueue.length = 0;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(lockOk(s.memfs.readFileSync(lockPath(rain)).toString("utf8")), null, "前提：坏锁还在（这一轮没修好）");
  const h = s.health();
  assert.equal(Object.keys(h.held).filter((k) => k.startsWith("snowtale@")).length, 0, "回滚记录当场清：卸载＝忘掉这个主题（否则装回同一版本时再冒出来，仍被当成「刚回滚过」）");
  assert.equal(Object.keys(h.good).filter((k) => k.startsWith("snowtale@")).length, 0, "「跑过」记录当场清");
});

test("被回收锁的记录同一轮就清：连续两次 GC 盘上完全一样（此前记录要等下一轮才清）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.equal(onDisk(s, a.digest), false, "A 回收：B 才是最近成功运行的版本");
  assert.equal(s.health().good[catIdent(s.built, "snowtale")], undefined, "A 的「跑过」记录同一轮就清");
  const snap = s.memfs.snapshot().join("\n");
  s.gc();
  assert.equal(s.memfs.snapshot().join("\n"), snap, "再回收一次，盘上什么都不变");
});

test("最新清单看不清（盘上的清单都坏了）时不清失败记录：清单补回来之后自动同步不会整包重下", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);   // B 落锁并记失败
  await switchRain(s, s.wcA);
  assert.equal((await s.remove(s.wcA, "snowtale")).ok, true);   // 锁都没了；B 仍在发布，失败记录留着
  assert.ok(s.health().failed[bIdent(s)], "前提：仍在发布的失败候选，记录留着");
  for (const n of s.files("catalog")) { const p = ASSETS + "/catalog/" + n, bytes = s.memfs.readFileSync(p); s.memfs.writeFileSync(p, bytes.subarray(0, Math.floor(bytes.length / 2))); }
  s.gc();
  assert.ok(s.health().failed[bIdent(s)], "说不清哪些版本仍在发布：失败记录不清");
});

test("回滚时上一个锁的对象此刻读不出（EACCES）：如实回 io_error——不记版本失败、不清回滚指针；下一次照常", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  s.memfs.failNext("readFileSync", { pathRe: new RegExp(entrySha(s.built, "snowtale").slice(0, 16)), code: "EACCES" });
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.error, "io_error", JSON.stringify(rb));
  assert.equal(s.doc().previousLocks.snowtale.digest, a.digest, "回滚指针不清");
  assert.equal(Object.keys(s.health().failed).length, 0, "不记版本失败");
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.digest, a.digest);
});

test("锁目录枚举不了：非活动主题的载入回 io_error（不是「没装」）、手动检查回 io_error（不把已装的当没装报「可更新」）、「校验并修复」回 io_error（不按「没有可用的锁」重算）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  /* 每次注入只挡一次枚举；读文档、看盘上的锁各自会枚举锁目录，所以一次排几个，用完清掉剩下的 */
  const blind = (n) => { for (let i = 0; i < n; i++) s.memfs.failNext("readdirSync", { pathRe: /\/locks$/, code: "EACCES" }); };
  const see = () => { s.memfs.failQueue.length = 0; };
  blind(2);
  const load = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.error, "io_error", JSON.stringify(load));
  see();
  s.programCatalog(s.b8);   // 手动检查先拉清单：新序号的清单被接受之后才轮到看盘上的锁
  blind(4);
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" });
  assert.equal(chk.error, "io_error", JSON.stringify(chk));
  see();
  blind(2);
  const fix = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  see();
  assert.equal(fix.ok, true, JSON.stringify(fix));
  assert.equal((await settle(s, fix)).error, "io_error");
  assert.deepEqual([...(s.doc()).activeThemeIds], [], "不改文档");
  assert.equal(Object.keys(s.health().failed).length, 0, "不记失败");
});

test("健康文件内容损坏、同一拍锁目录又枚举不了：保护集按「全留」建，不建成空集——这一代回收一个锁都不删", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await prefetchB(s, s.wcA);
  await switchRain(s, s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  await s.store.prunePrevious({ protocol: 1, expectedRevision: s.doc().revision, themeId: "snowtale" });
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":");
  for (let i = 0; i < 2; i++) s.memfs.failNext("readdirSync", { pathRe: /\/locks$/, code: "EACCES" });   // 新一代读文档、读健康文件那两拍锁目录都枚举不了（回收那一拍恢复了）
  s.restart();
  assert.equal(s.memfs.failQueue.length, 0, "前提：两次注入都被新一代的启动消耗了");
  s.gc();
  assert.ok(onDisk(s, a.digest), "说不清盘上有哪些锁：这一代全留");
  s.restart();   // 下一代：健康文件完好了，按记录来
  s.gc();
  assert.equal(onDisk(s, a.digest), false, "A 没有记录、不是选中版本：回收");
});

test("「跑过」的序号计数落盘；文件被改写得计数倒退时按表里最大的续——两次记「跑过」序号不重复", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  assert.equal(s.health().n, 1);
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify(Object.assign(s.health(), { n: 0 })));
  s.restart();
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.health().good[bIdent(s)].k, 2);
  assert.equal(s.health().n, 2);
});

test("记录丢失后的启动补记：回滚锚点先记、当前锁后记——当前在用的版本才是「最近跑过的版本」，回收时保它", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  const b = s.doc().locks.snowtale;
  await prefetchC(s, s.wcA);
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":");   // 记录全丢
  s.restart();   // 启动维护补记：回滚锚点 A 先、当前锁 B 后（这一代损坏时盘上的锁都留着）
  const g = s.health().good;
  assert.ok(g[identOf(b)].k > g[catIdent(s.built, "snowtale")].k, "当前锁后补记：序号更大");
  s.restart();   // 下一代：按补记后的记录来
  await s.installRain(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  s.gc();
  assert.ok(onDisk(s, b.digest), "B 是刚才还在用的版本：留下（C 还没试运行过，B 是它失败时的退路）");
  assert.equal(onDisk(s, a.digest), false, "A 是更早的版本：回收");
});

/* 盘上留两份清单：夹具雨的锁钉着清单 8（不会被回收），清单 9 是最新的；C（只在清单 9 上发布）已判失败、主题随后被卸载——
 * C 的失败记录「不在场、但仍在最新清单上发布」。清单 9 看不清时说不清 C 还发不发布 */
async function stagedFailedCandidate(s) {
  await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  await switchRain(s, s.wcA);
  s.programCatalog(s.b9);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, up)).error, "init_failed");   // C 落锁并记失败
  assert.equal((await s.remove(s.wcA, "snowtale")).ok, true);   // 锁都没了；C 仍在最新清单上发布，失败记录留着
  const cIdent = catIdent(s.b9, "snowtale");
  assert.ok(s.health().failed[cIdent], "前提：仍在发布的失败候选，记录留着");
  assert.deepEqual(s.files("catalog"), ["8.json", "9.json"], "前提：盘上有更早的完好清单 8 与最新的清单 9");
  return cIdent;
}

test("最高序号的清单此刻读不出、盘上还有更早的完好清单：说不清哪些版本仍在发布——失败记录不清（读不出来≠没有）", async () => {
  const s = setup();
  const cIdent = await stagedFailedCandidate(s);
  s.memfs.failNext("readFileSync", { pathRe: /\/catalog\/9\.json$/, code: "EACCES" });
  s.gc();
  assert.ok(s.health().failed[cIdent], "最高序号的清单读不出：可见的最高序号不一定是真的最高——按清单 8 算 C 已不再发布，也不清它的失败记录");
  s.gc();
  assert.ok(s.health().failed[cIdent], "清单读得出来之后：C 仍在发布，照旧留着");
});

test("最新的清单不合格（被改坏）、盘上还有更早的完好清单：同样说不清哪些版本仍在发布——失败记录不清", async () => {
  const s = setup();
  const cIdent = await stagedFailedCandidate(s);
  const p9 = ASSETS + "/catalog/9.json", bytes = s.memfs.readFileSync(p9);
  s.memfs.writeFileSync(p9, bytes.subarray(0, Math.floor(bytes.length / 2)));
  s.gc();
  assert.ok(s.health().failed[cIdent], "最新的清单坏了：按清单 8 算 C 已不再发布，也不清它的失败记录");
});

test("回滚等事务期间域进了排水（换代中途）：旧代随后补记的回滚记录按盘上现状重读再写——不覆盖新代写过的记录，自己也不丢", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async rollback(req) { const out = await base.rollback(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  await hit;   // 配置事务已落盘，回执停在半路
  await s.h.inst.quiesce();   // 旧代排水：换代中途
  const other = "fixture.other@1.0.0:" + "e".repeat(32);
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify(Object.assign(s.health(), { good: Object.assign({}, s.health().good, { [other]: { at: s.clock.t, k: 50 } }), n: 50 })));   // 换代后新代记下的一笔
  release();
  const out = await pending;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "回滚已落盘");
  const h = s.health();
  assert.ok(h.good[other], "新代写过的记录没被旧代盖掉");
  assert.ok(h.held[bIdent(s)], "旧代这一笔回滚记录也落了盘");
  assert.ok(h.good[identOf(s.doc().locks.snowtale)] && h.good[identOf(s.doc().locks.snowtale)].k > 50, "补记的序号接在盘上最大的后面");
});

test("换代中途（新代先起来读了缓存，旧代排水期才补记回滚）：新代随后一次请求就看到这条回滚记录，普通应用不选回滚掉的版本；新代写盘也不把它盖掉", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async rollback(req) { const out = await base.rollback(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  await hit;   // 配置事务已落盘，回执停在半路
  await s.h.inst.quiesce();   // 旧代排水
  s.restart();   // 新代先起来：此刻读健康文件并缓存（里面还没有这次回滚的记录）
  release();     // 旧代的回执这才回来：排水期补记回滚记录
  assert.equal((await pending).ok, true);
  assert.ok(s.health().held[bIdent(s)], "盘上此刻有旧代补记的回滚记录");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "新代的下一次请求就看到这条记录：普通应用用 A，不选回滚掉的 B");
});

test("运行中健康文件被改坏（读得出来、解析不了）：下一次请求按这一代手里的完好缓存把它修回来，失败记录与「跑过」记录都不丢", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);   // B 落锁并记失败
  assert.ok(s.health().failed[bIdent(s)] && s.health().good[catIdent(s.built, "snowtale")], "前提：失败记录与「跑过」记录都在盘上");
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":{\"x");   // 盘上被改坏；这一代内存里的记录还完好
  assert.equal((await s.list(s.wcA)).ok, true);
  const after = s.health();
  assert.ok(after.failed[bIdent(s)] && after.good[catIdent(s.built, "snowtale")], "修回来了：两条记录都在");
  const writes = () => s.memfs.calls.filter((c) => c.op === "write" && String(c.p).indexOf(ASSETS + "/health.json") === 0).length;   // 数写盘次数：虚拟时钟不走，改写后修改时间也不变，比不出「有没有再写」
  assert.ok(writes() > 0, "前提：修回来时写过盘");
  const n = writes();
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal(writes(), n, "修好之后不再反复重写");
});

test("写盘前按内容核对：盘上被改过而修改时间与大小都没变（别的代在同一个时间戳里写过），也先采纳盘上的再写", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const hp = ASSETS + "/health.json", aI = catIdent(s.built, "snowtale");
  const mtime = s.memfs.statSync(hp).mtimeMs, text = s.memfs.readFileSync(hp).toString("utf8");
  const at = s.health().good[aI].at, patched = String(at).slice(0, -1) + (String(at).endsWith("0") ? "1" : "0");   // 同样长短：只改最后一位数字
  assert.notEqual(patched, String(at), "前提：改过的值与原值不同");
  s.memfs.writeFileSync(hp, text.replace(String(at), patched));   // 大小、修改时间都没变
  assert.equal(s.memfs.statSync(hp).mtimeMs, mtime, "前提：修改时间没变");
  const up = await s.updateToB(s.wcA);   // 随后一次写入（提交成功）
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.health().good[aI].at, Number(patched), "盘上被改过的那一条没被旧缓存盖回去");
});

test("「读不出」计时：清掉它的那次改动落笔之前，盘上的健康文件恰好被别的代改过（缓存作废重读）——内存里的计时集合仍与盘上一致，下次读不出照常再记", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.installRain(s.wcA);   // 夹具雨在用，A 是回滚锚点
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const name = a.digest + ".json", hp = ASSETS + "/health.json";
  const br = blockReads(s, new RegExp(a.digest)), bw = blockWrites(s, /\/locks/);
  await s.list();   // 读不出、也重建不了：记下首次读不出的时间
  assert.ok(s.health().unread && s.health().unread[name], "前提：计时已记");
  br.block(false); bw.block(false);
  const realRead = s.memfs.readFileSync; let armed = true;
  s.memfs.readFileSync = function (p, ...rest) {   // 清计时的那次改动落笔之前读盘：这一次读到的盘上内容已被别的代改过
    if (armed && slashPath(p) === hp) { armed = false; const h = JSON.parse(realRead.call(s.memfs, p).toString("utf8")); h.unread[name].at += 1; s.memfs.writeFileSync(hp, JSON.stringify(h)); }
    return realRead.call(s.memfs, p, ...rest);
  };
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal(armed, false, "前提：落笔前确实读到了被改过的盘");
  assert.equal(s.health().unread && s.health().unread[name], undefined, "读得出来了：计时清掉");
  br.block(true);
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.ok(s.health().unread && s.health().unread[name], "再次读不出照常再记（内存里没残留「已记」的旧状态）");
});

test("健康记录读一次就缓存：写盘后签名跟着更新，盘上没变时后续请求不再读它（只在入口看一眼签名）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);   // 提交成功写过一次健康记录
  const hp = ASSETS + "/health.json", mark = s.memfs.calls.length;
  const before = s.health().good[catIdent(s.built, "snowtale")];
  assert.ok(before, "前提：记了「跑过」");
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal((await s.list(s.wcA)).ok, true);
  const reads = s.memfs.calls.slice(mark).filter((c) => c.op === "read" && c.p === hp).length;
  const stats = s.memfs.calls.slice(mark).filter((c) => c.op === "lstat" && c.p === hp).length;
  assert.equal(reads, 0, "两次列表都没有再读健康文件");
  assert.equal(stats, 2, "每次请求只在入口看一眼签名");
  s.restart();   // 新一代启动时读的是盘上现成的健康文件（这一次没有写盘跟着）：读过一次同样记下签名
  const mark2 = s.memfs.calls.length;
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal(s.memfs.calls.slice(mark2).filter((c) => c.op === "read" && c.p === hp).length, 0, "启动时读过一次之后，后续请求不再读它");
  const bytes = s.memfs.readFileSync(hp), text = bytes.toString("utf8");   // 盘上被别的代改过、大小没变（换了一条同样长的记录）、修改时间变了
  s.memfs.writeFileSync(hp, text.replace(/\"at\":(\d)/, (m, d) => '"at":' + (d === "0" ? "1" : "0")));
  s.memfs.setMtime(hp, s.clock.t + 5);
  const mark3 = s.memfs.calls.length;
  assert.equal((await s.list(s.wcA)).ok, true);
  assert.equal(s.memfs.calls.slice(mark3).filter((c) => c.op === "read" && c.p === hp).length, 1, "签名变了：下一次请求重读");
});

test("主题列表遇到锁目录枚举不了：回 io_error（带 diagnostics.scanError）——不把已装的主题报成「未安装」；枚举恢复后照常", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const before = await s.list(s.wcA);
  assert.equal(before.themes.find((r) => r.id === "snowtale").state, "installed");
  s.memfs.failNext("readdirSync", { pathRe: /\/locks$/, code: "EACCES" });
  const bad = await s.list(s.wcA);
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal(bad.error, "io_error");
  assert.equal(bad.diagnostics.scanError, "EACCES");
  assert.equal(before.themes.length, (await s.list(s.wcA)).themes.length, "枚举恢复后照常");
});

test("「跑过」表超出 64 条时丢序号最早的——不按墙钟时间（时钟回拨后序号最大的那版不能被丢）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const good = {}, fake = (k) => "fixture.t" + k + "@1.0.0:" + String(k).padStart(32, "0");
  for (let k = 1; k <= 64; k++) good[fake(k)] = { at: 1798000000000 - k, k };   // at 故意倒着写：序号越大、墙钟时间越早
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed: {}, held: {}, sync: {}, good, n: 64 }));
  const junk = ASSETS + "/locks/" + "ab".repeat(32) + ".json";
  s.memfs.writeFileSync(junk, "{\"schema\":1,\"th");
  s.memfs.setMtime(junk, s.clock.t);   // 刚坏的、归属认不出的坏锁：有它在，回收不清记录（否则这些不在场的身份第一轮回收就被清掉）
  s.restart();   // 启动维护给 A 补记一条（序号 65），表第一次超出上限
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  const g = s.health().good;
  assert.equal(Object.keys(g).length, 64);
  assert.equal(g[catIdent(s.built, "snowtale")].k, 65, "启动时补记的 A 留下");
  assert.equal(g[bIdent(s)].k, 66, "新记的 B 留下");
  assert.ok(g[fake(64)] && g[fake(63)], "序号最大（墙钟时间最早）的两条留下");
  assert.equal(g[fake(1)], undefined, "序号最早（墙钟时间最晚）的那条被丢");
  assert.equal(g[fake(2)], undefined, "第二次超出上限再丢序号次早的");
});

test("健康文件读不出期间排队的补记按先后补做：回滚锚点先、当前锁后——后补记的序号更大", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.version, "1.0.1", "前提：回滚到 A，锚点是 B");
  const aI = catIdent(s.built, "snowtale"), bI = bIdent(s);
  for (let i = 0; i < 400; i++) s.memfs.failNext("readFileSync", { pathRe: /health\.json$/, code: "EACCES" });
  s.restart();   // 新一代第一次读健康文件就读不出：启动维护的两笔补记排队
  assert.ok(s.memfs.failQueue.length > 0, "前提：启动期间一直读不出");
  s.memfs.failQueue.length = 0;   // 文件读得出来了
  s.gc();   // 第一次读：按先后补做积压的改动并落盘
  const g = s.health().good;
  assert.ok(g[aI] && g[bI], "两条都补记了");
  assert.ok(g[aI].k > g[bI].k, "当前锁 A 后补记：序号更大（A=" + g[aI].k + " B=" + g[bI].k + "）");
  assert.ok(g[bI].k > 3, "序号接着盘上最大的续，不与读不出之前的记录撞号（B=" + g[bI].k + "）");
});

test("健康文件读不出期间排队的补记按先后补做：回滚锚点先、当前锁后，提交成功的「跑过」排在最后；序号接着盘上最大的续", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.equal(s.doc().locks.snowtale.version, "1.0.1", "前提：回滚到 A，锚点是 B；读不出之前 B 的序号是 2、A 是 3（回滚到 A 时又记了一次），计数到 3");
  const aI = catIdent(s.built, "snowtale"), bI = bIdent(s);
  for (let i = 0; i < 400; i++) s.memfs.failNext("readFileSync", { pathRe: /health\.json$/, code: "EACCES" });   // 每次读都消耗一次注入：操作期间读很多遍
  s.restart();   // 新一代第一次读健康文件就读不出：启动维护的两笔补记排队（回滚锚点 B 先、当前锁 A 后）
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });   // 活动主题照常：更新到 B 并提交成功，这一笔「跑过」排在后面
  assert.equal((await succeed(s, s.wcA, up2)).ok, true);
  await s.waitTerminal(up2.operationId);
  assert.ok(s.memfs.failQueue.length > 0, "前提：直到提交成功健康文件都读不出（三笔改动都在排队）");
  s.memfs.failQueue.length = 0;   // 文件读得出来了
  s.gc();   // 第一次读：按先后补做积压的改动并落盘
  const g = s.health().good;
  assert.equal(g[bI].k, 6, "B 被补记（4）、又被提交成功重记（6）：序号在补做那一刻才取，接着盘上最大的续");
  assert.equal(g[aI].k, 5, "当前锁 A 后补记：序号更大");
  assert.equal(s.health().n, 6);
});

test("失败表与回滚表超出 64 条时丢时间最早的（三张表各有上限）", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const failed = {}, held = {}, base = Date.now() - 1000;   // 比现在早：新记的条目时间最晚
  for (let k = 1; k <= 64; k++) {
    failed["fixture.f" + k + "@1.0.0:" + String(k).padStart(32, "0")] = { error: "init_failed", count: 1, at: base + k };
    held["fixture.h" + k + "@1.0.0:" + String(k).padStart(32, "0")] = { at: base + k };
  }
  const h0 = s.health();
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed, held, sync: {}, good: h0.good, n: h0.n }));
  const junk = ASSETS + "/locks/" + "cd".repeat(32) + ".json";
  s.memfs.writeFileSync(junk, "{\"schema\":1,\"th");
  s.memfs.setMtime(junk, s.clock.t);   // 刚坏的、归属认不出的坏锁：有它在，回收不清记录
  s.restart();
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);   // B 记进回滚表（第 65 条）
  let h = s.health();
  assert.equal(Object.keys(h.held).length, 64);
  assert.ok(h.held[bIdent(s)], "新记的回滚留下");
  assert.equal(h.held["fixture.h1@1.0.0:" + "1".padStart(32, "0")], undefined, "回滚表丢时间最早的");
  s.programObjects(s.b8, ["snowtale@1.1.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal((await s.failB(s.wcA, up2)).error, "init_failed");   // B 再判失败（失败表第 65 条）
  h = s.health();
  assert.equal(Object.keys(h.failed).length, 64);
  assert.ok(h.failed[bIdent(s)], "新记的失败留下");
  assert.equal(h.failed["fixture.f1@1.0.0:" + "1".padStart(32, "0")], undefined, "失败表丢时间最早的");
});

test("GC 删不掉的锁钉着一份只有它引用的清单：这一轮清单也不删（不留一把钉着已删清单的锁）；下一轮一起回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.installRain(s.wcA);   // 夹具雨按序号 7 的清单落锁：序号 8 的清单之后只有 B 的锁引用
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const up = await s.updateToB(s.wcA);
  await s.failB(s.wcA, up);   // B 落锁（序号 8）并记失败
  s.programCatalog(s.b9);   // C 失败成为最新候选之后，B 只是更早的失败候选
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.programObjects(s.b9, ["snowtale@1.2.0"]);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.failB(s.wcA, up2);
  const bDigest = s.files("locks").find((n) => n !== a.digest + ".json" && lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + n).toString()).version === "1.1.0");
  assert.ok(bDigest, "前提：B 的锁在盘上");
  assert.equal(s.files("locks").filter((l) => { const k = lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + l).toString()); return k && k.catalogSequence === 8; }).length, 1, "前提：序号 8 的清单只有 B 的锁引用");
  s.memfs.failNext("unlinkSync", { pathRe: new RegExp(bDigest.slice(0, 12)), code: "EPERM" });
  s.gc();
  assert.ok(s.files("locks").includes(bDigest), "删不掉：锁还在");
  assert.ok(s.files("catalog").includes("8.json"), "它钉着的清单这一轮也不删");
  s.gc();
  assert.equal(s.files("locks").includes(bDigest), false, "下一轮删掉");
  assert.equal(s.files("catalog").includes("8.json"), false, "清单随之回收");
});

/* 这一代读过健康记录之后，健康文件才读不出来（此前只覆盖了「新一代启动时就读不出」）：写盘前按内容核对时读不出来不能抛出去——
 * 改动照常排队，读得出来后的第一次读就补做落盘（终审前自查：此前回滚请求回 io_error 而配置已落盘，回滚记录没排队、丢了） */
const UNREAD = (s, n = 400) => { for (let i = 0; i < n; i++) s.memfs.failNext("readFileSync", { pathRe: /health\.json$/, code: "EACCES" }); };

test("这一代读过健康记录之后健康文件才读不出：主动回滚照常成功，回滚记录排队、读得出来后补记——普通应用仍不选回被回滚的版本", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.ok(Object.keys(s.health().good).length, "前提：这一代已经读过健康记录（缓存在手）");
  UNREAD(s);
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, "回滚照常成功，不因健康文件此刻读不出而报错：" + JSON.stringify(rb));
  assert.equal(s.doc().locks.snowtale.digest, a.digest, "回滚已落盘");
  assert.equal(s.memfs.failQueue.length > 0, true, "前提：这期间一直读不出");
  s.memfs.failQueue.length = 0;   // 文件读得出来了
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");   // 读得出来的第一次读：先补做积压的改动，再按记录选版本
  assert.ok(s.health().held[bIdent(s)], "回滚记录补上了");
  assert.equal(trial.lockDigest, a.digest, "B 已记成被回滚：普通应用用 A");
});

test("这一代读过健康记录之后健康文件才读不出：提交成功的回执照常，「跑过」记录排队、读得出来后补记", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.ok(Object.keys(s.health().good).length, "前提：这一代已经读过健康记录");
  UNREAD(s);
  const ready = await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token });
  assert.equal(ready.ok, true, "提交成功的回执照常：" + JSON.stringify(ready));
  await s.waitTerminal(up.operationId);
  assert.equal(s.doc().locks.snowtale.version, "1.1.0", "主题已换到 B");
  assert.equal(s.health().good[bIdent(s)], undefined, "这期间读不出：还没记上");
  s.memfs.failQueue.length = 0;
  await s.list(s.wcA);   // 下一次请求读得出来：补做
  const g = s.health().good[bIdent(s)];
  assert.ok(g, "「跑过」记录补上了");
  assert.ok(g.k > 1, "序号接着续（k=" + g.k + "）");
});

test("这一代读过健康记录之后健康文件才读不出：自动同步失败照常回执，退避记录排队、读得出来后补记", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  assert.ok(Object.keys(s.health().good).length, "前提：这一代已经读过健康记录");
  UNREAD(s);
  s.transport.push({ status: 404 });
  const out = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.equal(out.error, "not_found", "照常按「没找到」回执，不是 io_error：" + JSON.stringify(out));
  assert.equal(s.health().sync.fails, undefined, "这期间读不出：还没记上");
  s.memfs.failQueue.length = 0;
  await s.list(s.wcA);
  assert.ok(s.health().sync.fails >= 1, "退避记录补上了：" + JSON.stringify(s.health().sync));
});

test("这一代读过健康记录之后健康文件被外部删掉：按缓存修回来，回滚记录不丢——普通应用仍不选回被回滚的版本", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.ok(s.health().held[bIdent(s)], "前提：B 已记成被回滚");
  s.memfs.unlinkSync(ASSETS + "/health.json");   // 外部把健康文件删了（本代只在记录清空时才自己删它，此刻缓存不是空的）
  assert.equal((await s.toNative(s.wcA)).ok, true);   // 下一次请求的入口发现文件不在了
  assert.ok(s.memfs.existsSync(ASSETS + "/health.json"), "健康文件按缓存修回来了");
  assert.ok(s.health().held[bIdent(s)], "回滚记录没丢");
  const { trial } = await applyToTrial(s, s.wcA, "snowtale");
  assert.equal(trial.lockDigest, a.digest, "普通应用仍用 A，不选回被回滚的 B");
});

test("排水期（换代中途）健康文件被清空删掉：旧代采纳空表，不把换代前的旧记录修回来", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.ok(s.health().good[bIdent(s)], "前提：换代前 B 有「跑过」记录");
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async rollback(req) { const out = await base.rollback(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  await hit;   // 配置事务已落盘，回执停在半路
  await s.h.inst.quiesce();   // 旧代排水：换代中途
  s.memfs.unlinkSync(ASSETS + "/health.json");   // 新代把记录清空、文件删掉了
  release();     // 旧代的回执这才回来：补记回滚记录
  assert.equal((await pending).ok, true);
  const h = s.health();
  assert.ok(h.held[bIdent(s)], "旧代补记的回滚记录在");
  assert.equal(h.good[bIdent(s)], undefined, "换代前 B 的「跑过」记录没被旧代修回来");
});

test("回收开始前先与盘上对齐：别的代写过的记录不被这一轮回收整份盖掉，锁已不在的旧记录照常清", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const aI = catIdent(s.built, "snowtale"), stale = "fixture.stale@1.0.0:" + "f".repeat(32);
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify(Object.assign(s.health(), { good: Object.assign({}, s.health().good, { [aI]: { at: s.clock.t, k: 50 } }), held: { [stale]: { at: s.clock.t } }, n: 50 })));   // 别的代把 A 的「跑过」序号改成了 50，外加一条锁已不在盘上的旧记录（回收有东西可清才会写盘）
  s.gc();   // 定时器触发的回收：不经请求入口
  const h = s.health();
  assert.equal(h.good[aI] && h.good[aI].k, 50, "别的代写过的记录还在：没被这一轮回收按换代前的缓存整份盖掉");
  assert.equal(h.held[stale], undefined, "锁已不在的旧记录照常清掉");
});

test("回收开始前按内容核对：盘上被改过而修改时间与大小都没变，也先采纳盘上的再清", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const hp = ASSETS + "/health.json", aI = catIdent(s.built, "snowtale"), stale = "fixture.stale@1.0.0:" + "f".repeat(32);
  const v1 = JSON.stringify({ schema: 1, failed: {}, held: { [stale]: { at: s.clock.t } }, good: { [aI]: { at: s.clock.t, k: 1 } }, sync: {}, unread: {}, n: 1, pad: "0".repeat(40) });   // 别的代写的：A 的序号 1，外加一条锁已不在盘上的旧记录（回收有东西可清才会写盘）
  s.memfs.writeFileSync(hp, v1);
  assert.equal((await s.list(s.wcA)).ok, true);   // 请求入口采纳它
  const mtime = s.memfs.statSync(hp).mtimeMs, v2 = v1.replace('"k":1', '"k":7');   // 同样长短：只改一个数字
  assert.notEqual(v2, v1);
  assert.equal(v2.length, v1.length);
  s.memfs.writeFileSync(hp, v2);   // 大小、修改时间都没变
  assert.equal(s.memfs.statSync(hp).mtimeMs, mtime, "前提：修改时间没变");
  s.gc();   // 定时器触发的回收：不经请求入口
  const h = s.health();
  assert.equal(h.good[aI].k, 7, "回收按盘上改过的内容算，不按缓存里的旧值");
  assert.equal(h.held[stale], undefined, "锁已不在的旧记录照常清掉");
});

test("排水期健康文件被改坏：旧代照样按缓存修回来再补记，换代前的「跑过」记录不丢", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  assert.equal((await succeed(s, s.wcA, up)).ok, true);
  await s.waitTerminal(up.operationId);
  assert.ok(s.health().good[bIdent(s)], "前提：换代前 B 有「跑过」记录");
  const base = s.store;
  let release = null, reached = null;
  const parked = new Promise((r) => { release = r; }), hit = new Promise((r) => { reached = r; });
  const slow = Object.assign({}, base, { async rollback(req) { const out = await base.rollback(req); reached(); await parked; return out; } });
  s.restart(slow);
  const pending = s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  await hit;   // 配置事务已落盘，回执停在半路
  await s.h.inst.quiesce();   // 旧代排水：换代中途
  s.memfs.writeFileSync(ASSETS + "/health.json", "{\"schema\":1,\"failed\":{\"x");   // 文件被改坏（不是删掉）
  release();     // 旧代的回执这才回来：补记回滚记录
  assert.equal((await pending).ok, true);
  const h = s.health();
  assert.ok(h.held[bIdent(s)], "旧代补记的回滚记录在");
  assert.ok(h.good[bIdent(s)], "按缓存修回来了：换代前 B 的「跑过」记录没丢（没按空表写）");
});
