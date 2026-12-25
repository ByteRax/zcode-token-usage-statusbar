"use strict";
/* 操作状态机与端到端用例（specs/theme-on-demand.md §8、§12）：
 * T01–T03、T05–T09、T12、T15–T19、T25。全部在内存 fs + 虚拟时钟 + 假 transport 上驱动真域文件。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, trialEvent, progressEvents, clone, SCHEMA_OBJ, waitOpDone } = require("./helpers/theme-fixtures.cjs");

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const RAIN_PKGS = ["pixi@8.23.0", "fx@1.0.1", "fixture.rain@1.0.0"];
const ASSETS = "/fixture/home/raxbox-theme/assets";
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };

function setup({ doc, fail, themeExec } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const transport = createTransport(timers);
  const store = createFakeStore({ doc, fail });
  const h = loadThemeDomain({
    deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
      themeExec: themeExec || ((wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); }) },
    services: { fs: memfs, timers } });
  const wcA = makeWindow(1), wcB = makeWindow(2);
  const waitTerminal = async (operationId, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const untilTrial = async (wc, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const trial = trialEvent(wc);
      if (trial) return trial;
    }
    throw new Error("trial event did not arrive");
  };
  const until = async (fn, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) { await h.flush(4); if (fn()) return true; }
    throw new Error("condition did not hold in time");
  };
  const programCatalog = (fixture, catalogBuilt) => transport.push({ body: catalogBuilt.bytes });
  /* 对象行为用 match 绑定到目标 assetName：并发 ≤2 下请求到达顺序不定，FIFO 会错位 */
  const programObjects = (catalogBuilt, keys) => {
    for (const key of keys) {
      const asset = catalogBuilt.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: catalogBuilt.compressed.get(key) });
    }
  };
  const prepare = (wc, req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  return { h, wcA, wcB, fx, built, memfs, timers, transport, store, waitTerminal, untilTrial, until, programCatalog, programObjects, prepare };
}
/* 完整安装：catalog + 对象 + 试用 + 就绪，返回 ready 回执 */
async function install(s, wc, { themeId = "snowtale", rev = 1, fixture = s.fx, built = s.built, keys = SNOW_PKGS } = {}) {
  s.programCatalog(fixture, built);
  s.programObjects(built, keys);
  const reply = await s.prepare(wc, { themeId, intent: "apply", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(wc);
  const ready = await s.h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  await s.waitTerminal(reply.operationId);
  return { reply, ready, trial };
}
/* 在既有域实例上跑完整安装（T16 重建段用） */
async function installOn(h, wc, s, { themeId = "snowtale", rev, keys = SNOW_PKGS } = {}) {
  s.programCatalog(s.fx, s.built);
  s.programObjects(s.built, keys);
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId, intent: "apply", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true);
  const trial = await (async () => {
    for (let i = 0; i < 900; i++) { await h.flush(4); const t = trialEvent(wc); if (t) return t; }
    throw new Error("no trial");
  })();
  const ready = await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  for (let i = 0; i < 300; i++) { await h.flush(4); if (h.inst.api.debugOps().get(reply.operationId).finished) break; }
  return { ready };
}
const objectCalls = (transport) => transport.calls.filter((c) => /\.(br|gz)$/.test(c.url));
const matchBuilt = (built, key) => (url) => url.endsWith(built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName);

test("T01 干净根：默认主题零网络、零对象读取、零锁文件", async () => {
  const s = setup();
  const get = await s.h.request(s.wcA, { action: "theme-get", protocol: 1 });
  assert.equal(get.ok, true);
  assert.deepEqual([...get.snapshot.activeThemeIds], []);
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(list.ok, true);
  assert.equal(list.channel, "stable", "信任根已配置：通道名给出");
  assert.equal(list.themes.some((t) => t.id === "snowtale"), true);
  assert.equal(s.transport.calls.length, 0, "零网络");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/objects")).length, 0, "零对象读取");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/locks")).length, 0, "零锁文件");
});

test("T02 首次应用：缺失依赖下载、进度事件、首帧后仅提交一次", async () => {
  const s = setup();
  const out = await install(s, s.wcA);
  assert.equal(out.ready.ok, true, JSON.stringify(out.ready));
  assert.deepEqual([...out.ready.snapshot.activeThemeIds], ["snowtale"]);
  assert.equal(out.ready.snapshot.revision, 2);
  /* 提交恰好一次；同令牌重放被拒 */
  assert.equal(s.store.calls.commit, 1);
  const replay = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: out.reply.operationId, token: out.trial.token });
  assert.equal(replay.ok, false);
  assert.equal(replay.error, "unknown_operation", "一次性令牌");
  assert.equal(s.store.calls.commit, 1);
  /* 进度事件：阶段序、下载字节单调、终态带传输统计 */
  const evts = progressEvents(s.wcA);
  const stages = evts.map((e) => e.stage);
  for (const stage of ["resolve", "download", "verify", "install", "trial", "commit", "done"]) assert.ok(stages.includes(stage), "缺阶段 " + stage);
  const downloads = evts.filter((e) => e.stage === "download");
  const total = SNOW_PKGS.reduce((n, k) => n + s.built.obj.packages.find((p) => p.id + "@" + p.version === k).compressedBytes, 0);
  assert.equal(downloads[0].total, total);
  let last = -1;
  for (const e of downloads) { assert.ok(e.received >= last); last = e.received; }
  assert.equal(last, total, "下载进度最终到达全部字节");
  const done = evts[evts.length - 1];
  assert.equal(done.stage, "done");
  assert.equal(done.transferred, total);
  assert.equal(done.cached, 0);
  assert.ok(evts.every((e, i) => i === 0 || e.seq > evts[i - 1].seq), "seq 单调");
  /* 落盘形态：对象 4 个、锁 1 个、清单 1 份 */
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/objects/")).length, 4);
  const lockDigest = out.ready.snapshot.locks.snowtale.digest;
  assert.equal(s.memfs.existsSync(ASSETS + "/locks/" + lockDigest + ".json"), true);
  assert.ok(s.memfs.existsSync(ASSETS + "/catalog/7.json"));
  /* 广播恰一次（同一快照） */
  assert.equal(s.h.broadcasts.length, 1);
  assert.deepEqual([...s.h.broadcasts[0].activeThemeIds], ["snowtale"]);
});

test("T02 进度节流：同一时刻的滴流只出一条 download 进度（≤10 Hz），终态立即", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const chunks = [];
  for (let i = 0; i < 32; i++) chunks.push(pixi.subarray(Math.floor(i * pixi.length / 32), Math.floor((i + 1) * pixi.length / 32)));
  s.programCatalog(s.fx, s.built);
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: chunks, declared: String(pixi.length) });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const trial = await s.untilTrial(s.wcA);
  await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  await s.waitTerminal(reply.operationId);
  const downloads = progressEvents(s.wcA).filter((e) => e.stage === "download");
  /* 未节流的逐 chunk 推送会到 ~33 条；节流后只有「阶段切换 + 每包完成检查点 + 首个 chunk」量级 */
  assert.ok(downloads.length >= 1 && downloads.length <= SNOW_PKGS.length + 2, "同 instant 滴流被节流：实际 " + downloads.length);
});

test("T03 对象已在盘：再次应用传输 0 字节（缓存命中）", async () => {
  const s = setup();
  await install(s, s.wcA);
  const rev = s.store.get().doc.revision;
  const callsBefore = objectCalls(s.transport).length;
  const out = await install(s, s.wcA, { rev });
  assert.equal(out.ready.ok, true);
  assert.equal(objectCalls(s.transport).length, callsBefore, "零对象请求");
  const evts = progressEvents(s.wcA);
  const done = evts[evts.length - 1];
  assert.equal(done.transferred, 0);
  assert.ok(done.cached > 0);
  assert.equal(out.ready.snapshot.locks.snowtale.digest, s.store.get().doc.locks.snowtale.digest, "幂等：同一把锁");
});

test("T05 下载中切回默认（revision 变化）＋迟到回执不激活", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  s.programCatalog(s.fx, s.built);
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: [pixi.subarray(0, 16)], pending: true, declared: String(pixi.length) });   // pixi 停在中途（CL 报全长）
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true);
  await s.until(() => objectCalls(s.transport).length >= 1);
  /* 下载中：用户改设置（revision 1 → 2） */
  const apply = await s.h.request(s.wcB, { action: "theme-apply", protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: [], runtime: { quality: "eco" }, settings: {} } });
  assert.equal(apply.ok, true);
  assert.equal(apply.snapshot.revision, 2);
  /* 取消下载（最后一个等待者离场 → 中止）；迟到回执一律拒绝 */
  const cancel = await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: reply.operationId });
  assert.equal(cancel.ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled", "用户已切走：操作取消而不是激活");
  const late = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: "cafebabe" });
  assert.equal(late.ok, false);
  assert.equal(late.error, "unknown_operation", "迟到/未知回执一律拒绝");
  const doc = s.store.get().doc;
  assert.deepEqual([...doc.activeThemeIds], [], "不激活");
  assert.equal(doc.revision, 2, "不覆盖新设置");
});

test("T07 下载中 revision 变化：提交时 revision_conflict，不覆盖新设置", async () => {
  const s = setup();
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.until(() => objectCalls(s.transport).length >= 1);
  await s.h.request(s.wcB, { action: "theme-apply", protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: [], runtime: { quality: "balanced" }, settings: {} } });
  const trial = await s.untilTrial(s.wcA);
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, false);
  assert.equal(ready.error, "revision_conflict");
  const doc = s.store.get().doc;
  assert.equal(doc.runtime.quality, "balanced", "新设置保留");
  assert.deepEqual([...doc.activeThemeIds], []);
});

test("T06 双窗口共享下载：取消其一另一成功，每摘要恰一次下载", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiAsset = s.built.obj.packages.find((p) => p.id === "pixi").assetName;
  s.programCatalog(s.fx, s.built);
  s.transport.push({ body: s.built.bytes });   // 第二个窗口的 resolve 也要取清单（同序号幂等）
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: [pixi.subarray(0, 16), pixi.subarray(16)], declared: String(pixi.length) });   // 慢流：两窗共享同一飞行
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const a = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const b = await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.until(() => objectCalls(s.transport).filter((c) => c.url.endsWith(pixiAsset)).length >= 1);
  /* 取消 A：B 的等待者仍在，同一下载继续 */
  const cancel = await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: a.operationId });
  assert.equal(cancel.ok, true);
  const opA = await s.waitTerminal(a.operationId);
  assert.equal(opA.stage, "cancelled");
  const trial = await s.untilTrial(s.wcB);
  const ready = await s.h.request(s.wcB, { action: "theme-ready", protocol: 1, operationId: b.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(b.operationId);
  const pixiCalls = objectCalls(s.transport).filter((c) => c.url.endsWith(pixiAsset));
  assert.equal(pixiCalls.length, 1, "每摘要恰一次下载（双窗共享飞行）");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], ["snowtale"]);
});

test("T08 窗口销毁／导航后：无残留订阅、迟到回拒、载入记账清空", async () => {
  const s = setup();
  const out = await install(s, s.wcA);
  assert.equal(out.ready.ok, true);
  const load = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true);
  const list1 = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(list1.diagnostics.loadedWindows, 1);
  /* 窗口销毁（冷层 onWebContentsGone 回调） */
  for (const cb of s.h.goneCallbacks) cb(s.wcA);
  await s.h.flush(8);
  const list2 = await s.h.request(s.wcB, { action: "theme-list", protocol: 1 });
  assert.equal(list2.diagnostics.loadedWindows, 0, "载入记账清空");
  const late = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: out.reply.operationId, token: out.trial.token });
  assert.equal(late.error, "unknown_operation");
  /* did-navigate 走同一回调：wcB 载入后触发同样清账 */
  await install(s, s.wcB, { rev: s.store.get().doc.revision });
  const load2 = await s.h.request(s.wcB, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load2.ok, true);
  for (const cb of s.h.goneCallbacks) cb(s.wcB);
  await s.h.flush(8);
  const list3 = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(list3.diagnostics.loadedWindows, 0);
});

test("T09 离线首次失败保留原主题；重试成功", async () => {
  const s = setup();
  s.programCatalog(s.fx, s.built);
  for (let i = 0; i < 3; i++) s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), reset: true });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.h.flush(12);
  const op0 = s.h.inst.api.debugOps().get(reply.operationId);
  for (let i = 0; i < 12 && !op0.finished; i++) { await s.timers.advance(30000); await s.timers.advance(4000); }
  const op = op0;
  assert.ok(op.finished, "重试有界：退避由虚拟时钟驱动后到达终态");
  assert.equal(op.error, "offline");
  const doc = s.store.get().doc;
  assert.deepEqual([...doc.activeThemeIds], [], "原主题保留");
  assert.equal(doc.revision, 1);
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/locks/")).length, 0, "无锁写入");
  const out = await install(s, s.wcA);
  assert.equal(out.ready.ok, true);
  assert.deepEqual([...s.store.get().doc.activeThemeIds], ["snowtale"]);
});

test("T12 等长同 mtime 替换对象：冷加载 integrity_failed，不执行，活动锁不变；redownload 修复", async () => {
  const s = setup();
  await install(s, s.wcA);
  const pixiDigest = s.built.obj.packages.find((p) => p.id === "pixi").rawSha256;
  const objPath = ASSETS + "/objects/" + pixiDigest;
  const before = s.memfs.readFileSync(objPath);
  const mtime = s.memfs.files.get(objPath).mtime;
  s.memfs.writeFileSync(objPath, Buffer.alloc(before.length, 0x5a));
  s.memfs.setMtime(objPath, mtime);   // 等长同 mtime 替换
  const isoBefore = s.wcA.isoCalls.length;
  const load = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, false);
  assert.equal(load.error, "integrity_failed");
  assert.equal(s.wcA.isoCalls.length, isoBefore, "不执行（冷加载没有新的隔离世界投递）");
  const doc = s.store.get().doc;
  assert.deepEqual([...doc.activeThemeIds], ["snowtale"], "活动锁不变");
  /* 修复入口：redownload 重下损坏对象后恢复 */
  const digest = doc.locks.snowtale.digest;
  const rev = doc.revision;
  s.transport.push({ match: (url) => url.endsWith(pixiDigest + ".br"), body: s.built.compressed.get("pixi@8.23.0") });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true);
  const trialsBefore = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  for (let i = 0; i < 900; i++) { await s.h.flush(4); if (s.wcA.themeEvents.filter((e) => e.type === "trial").length > trialsBefore) break; }
  const trial = s.wcA.themeEvents.filter((e) => e.type === "trial").pop();
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(reply.operationId);
  assert.equal(s.store.get().doc.locks.snowtale.digest, digest, "同一把锁恢复");
  const load2 = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load2.ok, true);
});

test("T15 空间预检（§5.9）：可用空间不足 Σ(compressed+raw)+16 MiB 时动网络前即判 no_space；恰够则放行", async () => {
  const pkg = (built, key) => built.obj.packages.find((x) => x.id + "@" + x.version === key);
  const applyReq = { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS };
  /* 数据根尚未建（首装）：预检查最近的已存在祖先目录，不得因数据根不存在而失败 */
  const s = setup();
  const need = SNOW_PKGS.reduce((n, key) => n + pkg(s.built, key).compressedBytes + pkg(s.built, key).rawBytes, 0) + 16777216;
  s.memfs.state.freeBytes = need - 1;
  s.programCatalog(s.fx, s.built);
  s.programObjects(s.built, SNOW_PKGS);
  const r = await s.prepare(s.wcA, applyReq);
  const op = await s.waitTerminal(r.operationId);
  assert.equal(op.error, "no_space");
  assert.equal(op.tr, 0, "一字节都没传");
  /* 清单取回即校验落盘是 §5 既定顺序（清单先于对象）；除此之外不建目录、不落对象、不进暂存 */
  assert.ok(s.memfs.calls.filter((c) => c.op === "write" || c.op === "rename").every((c) => /\/catalog\/[0-9]+\.json(\.tmp-[0-9a-f]+)?$/.test(c.p)), "除清单外不落任何文件");
  assert.deepEqual(s.memfs.calls.filter((c) => c.op === "mkdir").map((c) => c.p), [ASSETS + "/catalog"]);
  assert.deepEqual([...s.store.get().doc.activeThemeIds], [], "原主题保持");
  /* 恰好够（文件系统按块计：向上取整到 4096 的整块）：预检放行，照常下载到首帧 */
  const ok = setup();
  ok.memfs.state.freeBytes = Math.ceil(need / 4096) * 4096;
  ok.programCatalog(ok.fx, ok.built);
  ok.programObjects(ok.built, SNOW_PKGS);
  const r2 = await ok.prepare(ok.wcA, applyReq);
  const trial = await ok.untilTrial(ok.wcA);
  assert.equal((await ok.h.request(ok.wcA, { action: "theme-ready", protocol: 1, operationId: r2.operationId, token: trial.token })).ok, true);
  assert.equal((await ok.waitTerminal(r2.operationId)).stage, "done");
  assert.deepEqual(ok.memfs.calls.filter((c) => c.op === "mkdir" && !c.recursive), [], "域内目录一律递归建（真机首装教训）");
  assert.ok(ok.memfs.calls.filter((c) => c.op === "mkdir").every((c) => c.mode === 448), "目录 0700（数据根由域先建时须私有）");
});

test("T15 ENOSPC／只读／文件占用：对应错误码，原版本可用", async () => {
  /* ENOSPC（staging 写入） */
  let s = setup();
  s.memfs.failNext("writeFileSync", { pathRe: /staging/, code: "ENOSPC" });
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const r1 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const o1 = await s.waitTerminal(r1.operationId);
  assert.equal(o1.error, "no_space");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], []);
  /* 只读（锁文件落盘 EACCES） */
  s = setup();
  s.memfs.failNext("renameSync", { pathRe: /locks/, code: "EACCES" });
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const r2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const o2 = await s.waitTerminal(r2.operationId);   // install 阶段在 trial 之前：EACCES 直接终态
  assert.equal(o2.error, "io_error");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], [], "原版本可用");
  /* 文件占用（对象 rename EBUSY） */
  s = setup();
  s.memfs.failNext("renameSync", { pathRe: /objects/, code: "EBUSY" });   // rename 源是对象目录里的临时文件（wAtom 原子落盘）
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const r3 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const o3 = await s.waitTerminal(r3.operationId);
  assert.equal(o3.error, "file_in_use");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], []);
});

test("T16 各边界中断后重建域：只选完整版本", async () => {
  /* (a) staging 半截文件：重建域清扫陈旧 .part，安装不受影响 */
  const s = setup();
  s.memfs.writeFileSync(ASSETS + "/staging/leftover.part", "half-written");
  s.memfs.setMtime(ASSETS + "/staging/leftover.part", 1);
  const outA = await install(s, s.wcA);
  assert.equal(outA.ready.ok, true);
  /* (b) 锁文件半截（写入中断形态）：重建域后按可信来源（配置文档内嵌的同摘要锁）就地重建、回读复核后才载入
   * （Theme Engine 3.1 R02：能本地恢复的先恢复，不再永久 integrity_failed）； rebuilt 内容必须与文档里的锁逐项一致 */
  const docB = s.store.get().doc;
  assert.deepEqual([...docB.activeThemeIds], ["snowtale"], "重建域仍认完整版本");
  const lockDigest = docB.locks.snowtale.digest;
  s.memfs.writeFileSync(ASSETS + "/locks/" + lockDigest + ".json", "{\"schema\":1,\"themeId\":");
  const h2 = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(s.fx.trust) }, themeStore: s.store, transport: s.transport },
    services: { fs: s.memfs, timers: s.timers } });
  const wc2 = makeWindow(3);
  const load2 = await h2.request(wc2, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load2.ok, true, "半截锁文件按配置文档内嵌的锁重建后可载入");
  assert.equal(load2.lockDigest, lockDigest, "还是同一把锁");
  assert.deepEqual(JSON.parse(s.memfs.readFileSync(ASSETS + "/locks/" + lockDigest + ".json").toString()), docB.locks.snowtale, "盘上锁恢复为与文档一致的自洽内容");
  assert.equal(s.store.get().doc.revision, docB.revision, "修复不改用户配置");
  const rev = s.store.get().doc.revision;
  const out2 = await installOn(h2, wc2, s, { rev });
  assert.equal(out2.ready.ok, true, "重新安装成功");
  const load3 = await h2.request(wc2, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load3.ok, true, "恢复后可载入");
  /* (c) 配置提交中断：commit 失败 → 原版本保持；锁与对象完整在盘 */
  const sF = setup({ fail: { commit: "io_error" } });
  sF.programCatalog(sF.fx, sF.built);
  for (const key of SNOW_PKGS) sF.transport.push({ match: matchBuilt(sF.built, key), body: sF.built.compressed.get(key) });
  const rF = await sF.prepare(sF.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const trialF = await sF.untilTrial(sF.wcA);
  const readyF = await sF.h.request(sF.wcA, { action: "theme-ready", protocol: 1, operationId: rF.operationId, token: trialF.token });
  assert.equal(readyF.ok, false);
  const oF = await sF.waitTerminal(rF.operationId);
  assert.equal(oF.error, "io_error");
  assert.deepEqual([...sF.store.get().doc.activeThemeIds], [], "提交失败保持原版本");
  assert.equal(sF.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/locks/")).length, 1, "锁文件完整在盘（域内完整版本），只是配置未指向");
  assert.ok(sF.memfs.snapshot().some((p) => p.startsWith(ASSETS + "/objects/")), "对象完整落盘");
});

test("T17 只改雪场景：Pixi 不重下；同 PID 提交后广播；设置保留", async () => {
  const s = setup();
  await install(s, s.wcA);
  await s.h.request(s.wcA, { action: "theme-apply", protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" },
      settings: { snowtale: { scope: "window", density: 500, flakeSize: 1.2, buddyPuppy: 2, accumulation: false } } } });
  const rev3 = s.store.get().doc.revision;
  /* 新清单：seq 8，snowtale@1.0.2（pixi/fx/schema 字节不变） */
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  assert.equal(built2.obj.packages.find((p) => p.id === "pixi").rawSha256,
    s.built.obj.packages.find((p) => p.id === "pixi").rawSha256, "pixi 字节不变");
  s.transport.push({ body: built2.bytes });
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true);
  assert.equal(check.latest.version, "1.0.2");
  const callsBefore = objectCalls(s.transport).length;
  s.transport.push({ match: matchBuilt(built2, "snowtale@1.0.2"), body: built2.compressed.get("snowtale@1.0.2") });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev3, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true);
  const trial = await s.untilTrial(s.wcA);
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(reply.operationId);
  const newCalls = objectCalls(s.transport).slice(callsBefore);
  assert.equal(newCalls.length, 1, "只下载 snowtale@1.0.2");
  const doc = s.store.get().doc;
  assert.equal(doc.locks.snowtale.version, "1.0.2");
  assert.deepEqual(doc.settings.snowtale, { scope: "window", density: 500, flakeSize: 1.2, buddyPuppy: 2, accumulation: false }, "设置保留");
  assert.equal(doc.revision, rev3 + 1);
  assert.ok(s.h.broadcasts.length >= 1, "提交后广播");
  /* 同 PID 热换：活动主题 theme-load 交付 1.0.2 引导脚本 */
  const load = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true);
  assert.equal(load.version, "1.0.2");
  assert.ok(s.wcA.isoCalls[s.wcA.isoCalls.length - 1].code.includes("__snowtaleVersion = \"1.0.2\""));
});

test("T17b/H03 FX 与场景同时变化：按新锁只补缺失的 fx＋snowtale 两个对象，Pixi／schema 按摘要命中；previous 留旧锁；设置保留", async () => {
  const s = setup();
  await install(s, s.wcA);
  /* 主题保持活动，只改设置（通用 theme-apply 保存设置不改锁）：更新要在「旧版本还在用」的前提下发生，才有 previous 锁可留 */
  await s.h.request(s.wcA, { action: "theme-apply", protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: { scope: "window", density: 500, flakeSize: 1.2, buddyPuppy: 2, accumulation: false } } } });
  const rev3 = s.store.get().doc.revision, oldLock = s.store.get().doc.locks.snowtale;
  assert.equal(oldLock && oldLock.version, "1.0.1", "更新前旧锁在位");
  /* 新清单：seq 8，fx 1.0.1→1.1.0（接口变了）＋snowtale 1.0.1→1.0.2（依赖 fx@1.1.0）；pixi／schema 字节不变 */
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2", fx: "1.1.0" } });
  const pkg = (b, id) => b.obj.packages.find((p) => p.id === id);
  assert.equal(pkg(built2, "pixi").rawSha256, pkg(s.built, "pixi").rawSha256); assert.equal(pkg(built2, "snowtale.schema").rawSha256, pkg(s.built, "snowtale.schema").rawSha256);
  assert.notEqual(pkg(built2, "fx").rawSha256, pkg(s.built, "fx").rawSha256, "fx 内容变了"); assert.notEqual(pkg(built2, "snowtale").rawSha256, pkg(s.built, "snowtale").rawSha256, "场景内容变了");
  assert.deepEqual(pkg(built2, "snowtale").deps, ["pixi@8.23.0", "fx@1.1.0", "snowtale.schema@1.0.0"], "新场景依赖新 fx");
  s.transport.push({ body: built2.bytes });
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true); assert.deepEqual([check.current, check.latest.version], ["1.0.1", "1.0.2"], "检查更新：当前 1.0.1、可更新到 1.0.2");
  const callsBefore = objectCalls(s.transport).length, trialsBefore = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  s.programObjects(built2, ["fx@1.1.0", "snowtale@1.0.2"]);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev3, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  await s.until(() => s.wcA.themeEvents.filter((e) => e.type === "trial").length > trialsBefore);   /* 两个对象都要下完才试用：等新的试用事件，不吃首装的旧事件 */
  const trial = trialEvent(s.wcA);
  /* 试用脚本里依赖解析的是 fx@1.1.0：旧 fx@1.0.1 不能顶替 */
  const bootCode = s.wcA.isoCalls.map((c) => c.code).filter(Boolean).filter((code) => code.includes('__snowtaleVersion')).at(-1);   /* 最近一次引导脚本＝这次试用 */
  assert.ok(bootCode && bootCode.includes('fx@1.1.0') && bootCode.includes('__snowtaleVersion = "1.0.2"'), "试用用新 fx＋新场景");
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(reply.operationId);
  const newCalls = objectCalls(s.transport).slice(callsBefore);
  assert.equal(newCalls.length, 2, "只下载两个对象：" + JSON.stringify(newCalls.map((c) => c.url.slice(-20))));
  for (const key of ["fx@1.1.0", "snowtale@1.0.2"]) assert.ok(newCalls.some((c) => matchBuilt(built2, key)(c.url)), "取了 " + key);
  assert.ok(!newCalls.some((c) => matchBuilt(built2, "pixi@8.23.0")(c.url) || matchBuilt(built2, "snowtale.schema@1.0.0")(c.url)), "Pixi 与 schema 按摘要命中，不重下");
  const evts = progressEvents(s.wcA), done = evts[evts.length - 1];
  assert.equal(done.transferred, pkg(built2, "fx").compressedBytes + pkg(built2, "snowtale").compressedBytes, "传输字节＝两个缺失对象的压缩字节");
  assert.ok(done.cached === pkg(built2, "pixi").rawBytes + pkg(built2, "snowtale.schema").rawBytes || done.cached === pkg(built2, "pixi").compressedBytes + pkg(built2, "snowtale.schema").compressedBytes,
    "缓存命中记账＝pixi＋schema：" + done.cached);
  const doc = s.store.get().doc;
  assert.deepEqual([doc.locks.snowtale.version, doc.previousLocks.snowtale.version, doc.previousLocks.snowtale.digest], ["1.0.2", oldLock.version, oldLock.digest], "新锁 1.0.2，previous 留着旧锁（回滚锚）");
  assert.deepEqual(doc.locks.snowtale.packages.map((p) => p.id + "@" + p.version).sort(), ["fx@1.1.0", "pixi@8.23.0", "snowtale.schema@1.0.0", "snowtale@1.0.2"], "锁里的依赖闭包前移到 fx@1.1.0");
  assert.deepEqual(doc.settings.snowtale, { scope: "window", density: 500, flakeSize: 1.2, buddyPuppy: 2, accumulation: false }, "设置保留");
  assert.equal(doc.revision, rev3 + 1);
  assert.ok(s.h.broadcasts.length >= 1, "提交后广播");
  const load = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.version, "1.0.2", "同 PID 热换：交付 1.0.2");
  assert.ok(s.wcA.isoCalls[s.wcA.isoCalls.length - 1].code.includes('fx@1.1.0'), "引导脚本按新锁取 fx@1.1.0");
});

test("T18 引擎异常／首帧超时 → init_failed 原版本保持；提交后可条件回滚", async () => {
  /* 引擎执行失败 */
  let s = setup({ themeExec: () => Promise.resolve({ ok: false, error: "exec_failed" }) });
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const r1 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const o1 = await s.waitTerminal(r1.operationId);
  assert.equal(o1.error, "init_failed");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], [], "原版本保持");
  /* 首帧超时（8s 无 theme-ready） */
  s = setup();
  s.programCatalog(s.fx, s.built);
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const r2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.untilTrial(s.wcA);
  await s.timers.advance(8000);
  const o2 = await s.waitTerminal(r2.operationId);
  assert.equal(o2.error, "init_failed");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], []);
  /* 两版提交后回滚 */
  s = setup();
  await install(s, s.wcA);
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  s.transport.push({ body: built2.bytes });
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true);
  const rev = s.store.get().doc.revision;
  s.transport.push({ match: matchBuilt(built2, "snowtale@1.0.2"), body: built2.compressed.get("snowtale@1.0.2") });
  const r3 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  const trial3 = await s.untilTrial(s.wcA);
  const ready3 = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: r3.operationId, token: trial3.token });
  assert.equal(ready3.ok, true);
  await s.waitTerminal(r3.operationId);
  const before = s.store.get().doc;
  assert.equal(before.locks.snowtale.version, "1.0.2");
  assert.equal(before.previousLocks.snowtale.version, "1.0.1");
  const rb = await s.h.request(s.wcA, { action: "theme-rollback", protocol: 1, expectedRevision: before.revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(rb.snapshot.locks.snowtale.version, "1.0.1", "回到上一版本");
  assert.equal(s.store.get().doc.previousLocks.snowtale.version, "1.0.2");
});

test("T19 夹具主题共享 Pixi：删一方不破坏另一方；窗口载入记账只对活动锁有效（文档换锁即清账）", async () => {
  const s = setup();
  /* 先装 rain（活动）并由 wcB 载入运行：活动主题不可删（busy），载入记账在场 */
  await install(s, s.wcA, { themeId: "fixture.rain", keys: RAIN_PKGS });
  const loadRain = await s.h.request(s.wcB, { action: "theme-load", protocol: 1, themeId: "fixture.rain", lang: "zh", tokens: TOKENS });
  assert.equal(loadRain.ok, true, "运行窗口已载入 rain");
  const listActive = await s.h.request(s.wcA, { action: "theme-list" });
  assert.equal(listActive.diagnostics.loadedWindows, 1, "活动锁的窗口记账在场");
  const preActive = s.store.get().doc;
  const busy = await s.h.request(s.wcA, { action: "theme-remove", protocol: 1, themeId: "fixture.rain", expectedRevision: preActive.revision });
  assert.equal(busy.error, "busy", "活动主题不可删");
  /* 再装 snowtale：活动切走（previous = rain 锁）。文档换锁时清窗口账本——旧锁的实例由各窗口会话在快照到达时销毁，
   * 主进程收不到卸载消息；不清账则旧锁永远当可达锚点（2026-12-17 隔离宿主 #19：切回原生后删除，承诺可释放的字节没释放、还被误报共用）。 */
  await install(s, s.wcA, { themeId: "snowtale", rev: s.store.get().doc.revision });
  const listSwitched = await s.h.request(s.wcA, { action: "theme-list" });
  assert.equal(listSwitched.diagnostics.loadedWindows, 1, "v3 并存：安装 snowtale 不停用 rain，wcB 的 rain 记账保留");
  /* 全部停用：清掉所有窗口账本 */
  const pre = s.store.get().doc;
  const back = await s.h.request(s.wcA, { action: "theme-apply", protocol: 1, expectedRevision: pre.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true);
  assert.equal((await s.h.request(s.wcA, { action: "theme-list" })).diagnostics.loadedWindows, 0, "停用后 wcB 的 rain 记账已清");
  const pixiDigest = s.built.obj.packages.find((p) => p.id === "pixi").rawSha256;
  const rainPkg = s.built.obj.packages.find((p) => p.id === "fixture.rain");
  /* 面板删除确认用的口径（CONTRACT「显示实际可释放大小，区分共享依赖」）：
   * rain 独享对象可释放；与 snowtale 共用的 Pixi/fx 标记为共用、保留。 */
  const listHeld = await s.h.request(s.wcA, { action: "theme-list" });
  const held = listHeld.themes.find((t) => t.id === "fixture.rain");
  assert.equal(held.shared, true, "与 snowtale 共用 Pixi/fx");
  assert.equal(held.reclaimable, rainPkg.rawBytes, "可释放＝rain 独享对象（不再是 0）");
  const rev = s.store.get().doc.revision;
  const rm = await s.h.request(s.wcA, { action: "theme-remove", protocol: 1, themeId: "fixture.rain", expectedRevision: rev });
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(rm.freed, rainPkg.rawBytes, "实际释放字节＝面板承诺的可释放字节");
  assert.equal(s.memfs.existsSync(ASSETS + "/objects/" + pixiDigest), true, "共享 Pixi 不被回收");
  assert.equal(s.memfs.existsSync(ASSETS + "/objects/" + rainPkg.rawSha256), false, "独享对象随删除立即回收");
  const loadSnow = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(loadSnow.ok, true, "另一方完好");
  const gone = await s.h.request(s.wcA, { action: "theme-load", protocol: 1, themeId: "fixture.rain", lang: "zh", tokens: TOKENS });
  assert.equal(gone.ok, false);
  assert.equal(gone.error, "not_installed");
});

test("删除上一个主题（可回滚锚点）会真正释放其独占对象，previous 同步清空（此后回滚 no_previous）", async () => {
  const s = setup();
  await install(s, s.wcA);
  const pre = s.store.get().doc;
  const back = await s.h.request(s.wcA, { action: "theme-apply", protocol: 1, expectedRevision: pre.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true);
  assert.equal(s.store.get().doc.previousLocks.snowtale.themeId, "snowtale", "切回默认后 snowtale 锁仍是回滚锚点");
  const all = s.built.obj.packages.filter((p) => ["pixi", "fx", "snowtale", "snowtale.schema"].includes(p.id));
  const list = await s.h.request(s.wcA, { action: "theme-list" });
  const info = list.themes.find((t) => t.id === "snowtale");
  assert.equal(info.state, "installed");
  assert.equal(info.shared, false, "没有别的主题共用它的依赖");
  assert.equal(info.reclaimable, all.reduce((n, p) => n + p.rawBytes, 0), "可释放大小＝整条闭包的未压缩字节");
  for (const p of all) assert.equal(s.memfs.existsSync(ASSETS + "/objects/" + p.rawSha256), true);
  const rm = await s.h.request(s.wcA, { action: "theme-remove", protocol: 1, expectedRevision: s.store.get().doc.revision });
  assert.equal(rm.themeId, undefined);   // 请求缺 themeId 的形状守卫（下一行才是真正的删除）
  assert.equal(rm.ok, false);
  const rm2 = await s.h.request(s.wcA, { action: "theme-remove", protocol: 1, themeId: "snowtale", expectedRevision: s.store.get().doc.revision });
  assert.equal(rm2.ok, true, JSON.stringify(rm2));
  assert.equal(rm2.freed, info.reclaimable, "实际释放与面板预告一致");
  for (const p of all) assert.equal(s.memfs.existsSync(ASSETS + "/objects/" + p.rawSha256), false, "显式删除后对象全部回收，不再因 previous 保留");
  const rb = await s.h.request(s.wcA, { action: "theme-rollback", protocol: 1, expectedRevision: s.store.get().doc.revision });
  assert.deepEqual(s.store.get().doc.previousLocks, {}, "卸载事务：previousLocks 不再悬空引用已删除的主题");
  assert.equal(rb.ok, false);
  assert.equal(rb.error, "no_previous", "回滚锚点已随卸载清除：不复活已删除的主题");
  const after = await s.h.request(s.wcA, { action: "theme-list" });
  assert.equal(after.themes.find((t) => t.id === "snowtale").state, "available", "删除后回到未安装");
});

test("T25 非法窗口消息、任意路径、绕过试用直接提交均被拒", async () => {
  const s = setup();
  const bogus = [
    { action: "theme-ready", protocol: 1, operationId: "nope", token: "deadbeef" },
    { action: "theme-cancel", protocol: 1, operationId: "nope" },
    { action: "theme-prepare", protocol: 1, themeId: "../evil", intent: "apply", expectedRevision: 1 },
    { action: "theme-prepare", protocol: 1, themeId: "builtin.native", intent: "apply", expectedRevision: 1 },
    { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "download", expectedRevision: 1 },
    { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "fr", tokens: TOKENS },
    { action: "theme-load", protocol: 1, themeId: "snowtale", tokens: { deep: { a: { b: { c: { d: { e: 1 } } } } } } },
    { action: "theme-load", protocol: 1, themeId: "snowtale", tokens: { scene: {} } },
    { action: "theme-load", protocol: 1, themeId: "snowtale" },
    { action: "theme-commit", protocol: 1 },
    { action: "theme-stats-add", protocol: 1, batch: { source: "x", seq: 1, delta: { "bad metric!": 1 } } },
    { action: "theme-unknown", protocol: 1 },
  ];
  for (const req of bogus) {
    const reply = await s.h.request(s.wcA, req);
    assert.equal(reply.ok, false, JSON.stringify(req));
    assert.ok(["unknown_operation", "invalid_request"].includes(reply.error), req.action + " → " + reply.error);
  }
  assert.equal(s.memfs.snapshot().filter((p) => !p.startsWith("/fixture/home/raxbox-theme")).length, 0, "请求字符串未生成路径");
  assert.equal(s.transport.calls.length, 0, "非法请求零网络");
  const out = await install(s, s.wcA);
  assert.equal(s.store.calls.commit, 1, "提交只能经一次性试用令牌触达");
  void out;
});

test("同窗口单操作（busy）；不同窗口同主题并行先到先得", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiAsset = s.built.obj.packages.find((p) => p.id === "pixi").assetName;
  s.programCatalog(s.fx, s.built);
  s.transport.push({ body: s.built.bytes });   // B 的 resolve 取清单（幂等）
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: [pixi.subarray(0, 16), pixi.subarray(16)], declared: String(pixi.length) });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const a = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const busy = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(busy.ok, false);
  assert.equal(busy.error, "busy");
  /* 双窗口并行：A 取消，B 先到先得拿到提交 */
  const b = await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(b.ok, true);
  await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: a.operationId });
  const opA = await s.waitTerminal(a.operationId);
  assert.equal(opA.stage, "cancelled");
  const trialB = await s.untilTrial(s.wcB);
  const readyB = await s.h.request(s.wcB, { action: "theme-ready", protocol: 1, operationId: b.operationId, token: trialB.token });
  assert.equal(readyB.ok, true);
  await s.waitTerminal(b.operationId);
  assert.equal(objectCalls(s.transport).filter((c) => c.url.endsWith(pixiAsset)).length, 1, "共享下载只发生一次");
});

test("theme-ready 形状校验与引导脚本（隔离世界交付面）", async () => {
  const s = setup();
  const out = await install(s, s.wcA);
  const trial = out.trial;
  assert.match(trial.instance, /^[0-9a-f]{32}$/, "§9.2：instance 为 32 位小写十六进制（包 activate 断言；原用例钉成 8 位，把真机缺陷钉进了测试）");
  assert.match(trial.nonce, /^[0-9a-f]{32}$/, "§9.2：nonce 为 32 位小写十六进制");
  assert.match(trial.token, /^[0-9a-f]{32}$/);
  assert.equal(trial.themeId, "snowtale");
  assert.equal(trial.lockDigest, s.store.get().doc.locks.snowtale.digest);
  /* 首次安装：试用事件带结构描述的 defaults（包挂载要求设置键齐全；空设置会被包判 invalid mount payload——真机新装即 fault） */
  assert.deepEqual(trial.settings, SCHEMA_OBJ.defaults);
  assert.deepEqual(trial.runtime, { quality: "adaptive" });
  /* theme-load 的引导脚本（I5 定稿）：位置卫兵只由冷层 themeExec 前置（inject-theme-delivery.test.cjs 直证），
   * 域拼装件不再自带一份；message 监听/消息校验/未知类型丢弃由包自装——
   * 脚本不含 addEventListener 与类型白名单；boot.post 单参投递；boot.instance 先于 activate 取真值；收尾返回 instance */
  const iso = s.wcA.isoCalls[s.wcA.isoCalls.length - 1];
  const code = iso.code;
  assert.equal(code.includes("location.protocol"), false, "域脚本不重复自带位置卫兵（唯一归属冷层）");
  assert.ok(code.startsWith("(function(){"), "域脚本以引导闭包开头");
  assert.ok(code.includes("window.postMessage(m,'*')"), "boot.post 单参投递");
  assert.equal(code.includes("addEventListener"), false, "脚本不装 message 监听（包自装）");
  assert.equal(code.includes("HOST_TYPES"), false, "类型白名单归包");
  assert.ok(/activate\(\{instance:BOOT\.instance/.test(code), "activate 的 boot.instance 先于调用取真值");
  assert.ok(code.includes("return BOOT.instance;"), "收尾返回 instance 供主进程对账");
  assert.ok(code.includes(s.built.raw.get("pixi@8.23.0").toString("utf8").slice(0, 64)), "pixi 原文逐字嵌入");
  assert.ok(code.includes("__raxRequire") && code.includes("__raxRegister"));
  assert.ok(code.includes(".activate("));
  assert.ok(code.includes("lockDigest"), "boot 携带 lockDigest");
  assert.doesNotThrow(() => new vm.Script(code, { filename: "check" }), "引导脚本可编译");
  /* Theme Engine 3.1 R08：BOOT（随机 instance／nonce、lang、tokens）单独一段先写进隔离世界的 window；脚本体与锁一一对应、文本固定 */
  const pre = s.wcA.isoCalls[s.wcA.isoCalls.length - 2].code;
  assert.ok(pre.startsWith("window.__raxBoot="), "BOOT 段");
  assert.ok(pre.includes(JSON.stringify(TOKENS).slice(0, 24)), "boot.tokens 为请求传入的纯数据字面量");
  assert.ok(code.includes("var BOOT=window.__raxBoot;"), "脚本体从 window 取 BOOT");
});

/* ---------- P5 反向审查修复（多窗口／离线／磁盘） ---------- */
test("P5 取消后另一窗口立刻重试：退避中的旧航班（最后等待者已放手）不被复用，不误报 offline", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiAsset = s.built.obj.packages.find((p) => p.id === "pixi").assetName;
  s.programCatalog(s.fx, s.built);
  s.transport.push({ body: s.built.bytes });   // 另一窗口 resolve 再取一次清单
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), reset: true });   // 首连被重置 → 航班进入退避
  for (const key of SNOW_PKGS) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const a = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.until(() => objectCalls(s.transport).some((c) => c.url.endsWith(pixiAsset)));
  await s.h.flush(6);   // 重置回执到达：航班在 1 s 退避定时器上等待
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: a.operationId })).ok, true);
  /* 旧航班 promise 仍未落定（定时器没走）：此刻另一窗口发起同主题应用 */
  const b = await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(b.ok, true, JSON.stringify(b));
  await s.h.flush(12);
  await s.timers.advance(1000);   // 旧航班的退避到点
  const opA = await s.waitTerminal(a.operationId);
  assert.equal(opA.stage, "cancelled");
  const trial = await s.untilTrial(s.wcB);
  const ready = await s.h.request(s.wcB, { action: "theme-ready", protocol: 1, operationId: b.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const opB = await s.waitTerminal(b.operationId);
  assert.equal(opB.error, null, "新操作不搭旧航班的 cancelled，不被改写成 offline");
  assert.equal(opB.stage, "done");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], ["snowtale"]);
  assert.equal(objectCalls(s.transport).filter((c) => c.url.endsWith(pixiAsset)).length, 2, "新航班自己下载一次");
});

test("P5 旧航班落定只清自己：另起的新航班仍在表里，不被旧 promise 的收尾误删", async () => {
  /* 2026-12-17 PR #976 审查：flights.delete(key) 曾无条件执行——退避中的旧航班落定时，同键的新航班被一并删出表，
   * 再来的操作会另起一趟并发重复下载（内容经校验、原子落盘，不损坏，只浪费带宽）。 */
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiAsset = s.built.obj.packages.find((p) => p.id === "pixi").assetName;
  s.programCatalog(s.fx, s.built);
  s.transport.push({ body: s.built.bytes });
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), reset: true });   // A 的首连被重置 → 旧航班进入 1 s 退避
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: [pixi.subarray(0, 16)], pending: true, declared: String(pixi.length) });   // B 的新航班停在中途
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: matchBuilt(s.built, key), body: s.built.compressed.get(key) });
  const req = { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS };
  const a = await s.prepare(s.wcA, req);
  await s.until(() => objectCalls(s.transport).some((c) => c.url.endsWith(pixiAsset)));
  await s.h.flush(6);
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: a.operationId })).ok, true);
  const b = await s.prepare(s.wcB, req);
  assert.equal(b.ok, true, JSON.stringify(b));
  await s.until(() => objectCalls(s.transport).filter((c) => c.url.endsWith(pixiAsset)).length >= 2);
  await s.h.flush(6);
  const flightsNow = async () => (await s.h.request(s.wcB, { action: "theme-list", protocol: 1 })).diagnostics.flights;
  assert.equal(await flightsNow(), 1, "B 的新航班在表");
  await s.timers.advance(1000);   // 旧航班的退避到点、promise 落定
  await s.h.flush(12);
  assert.equal(await flightsNow(), 1, "旧航班落定只清自己：新航班仍在表里");
  assert.equal((await s.waitTerminal(a.operationId)).stage, "cancelled");
  assert.equal((await s.h.request(s.wcB, { action: "theme-cancel", protocol: 1, operationId: b.operationId })).ok, true);
  assert.equal((await s.waitTerminal(b.operationId)).stage, "cancelled");
});

test("P5 他窗视角：theme-list 的 cancellable 只对发起窗口为真；他窗 theme-cancel 回 unknown_operation", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiAsset = s.built.obj.packages.find((p) => p.id === "pixi").assetName;
  s.programCatalog(s.fx, s.built);
  s.transport.push({ match: matchBuilt(s.built, "pixi@8.23.0"), drip: [pixi.subarray(0, 16)], declared: String(pixi.length), pending: true });   // 停在下载中途
  const a = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  await s.until(() => s.h.inst.api.debugOps().get(a.operationId).stage === "download" && s.h.inst.api.debugOps().get(a.operationId).rcv > 0);
  const own = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  const other = await s.h.request(s.wcB, { action: "theme-list", protocol: 1 });
  assert.equal(own.operations.find((o) => o.operationId === a.operationId).cancellable, true, "发起窗口可取消");
  assert.equal(other.operations.find((o) => o.operationId === a.operationId).cancellable, false, "他窗只读进度，不显示取消");
  assert.equal(other.operations.find((o) => o.operationId === a.operationId).stage, "download", "进度照常可见");
  const foreign = await s.h.request(s.wcB, { action: "theme-cancel", protocol: 1, operationId: a.operationId });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.error, "unknown_operation");
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: a.operationId })).ok, true);
  assert.equal((await s.waitTerminal(a.operationId)).stage, "cancelled");
});

test("P5 提交段的取消不受理：回 unknown_operation，操作照常提交并以 done 收尾（不谎报已取消）", async () => {
  const s = setup();
  s.programCatalog(s.fx, s.built);
  s.programObjects(s.built, SNOW_PKGS);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const trial = await s.untilTrial(s.wcA);
  /* 提交悬住：真存储的写事务是异步的 */
  const realCommit = s.store.commit.bind(s.store);
  let release = null;
  s.store.commit = (req) => new Promise((resolve) => { release = () => resolve(realCommit(req)); });
  const readyReply = s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });   // 回执等操作终态才到（§8.3）
  await s.until(() => s.h.inst.api.debugOps().get(reply.operationId).stage === "commit" && release);
  const late = await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: reply.operationId });
  assert.equal(late.ok, false);
  assert.equal(late.error, "unknown_operation", "提交段不可取消");
  const listed = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(listed.operations.find((o) => o.operationId === reply.operationId).cancellable, false);
  release();
  assert.equal((await readyReply).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", "提交既已开始就让做完");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], ["snowtale"]);
  assert.equal(progressEvents(s.wcA).filter((e) => e.operationId === reply.operationId).pop().stage, "done");
});

test("P5 更新而清单不比已装新：不起试用实例、不提交，直接 done；缺失／损坏对象照常重下补齐", async () => {
  const s = setup();
  await install(s, s.wcA);
  const rev = s.store.get().doc.revision, commits = s.store.calls.commit, boots = s.wcA.isoCalls.length, casts = s.h.broadcasts.length, objects = objectCalls(s.transport).length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done");
  assert.equal(s.wcA.themeEvents.filter((e) => e.type === "trial" && e.operationId === reply.operationId).length, 0, "不起试用实例");
  assert.equal(s.store.calls.commit, commits, "不提交");
  assert.equal(s.wcA.isoCalls.length, boots, "不执行引导脚本");
  assert.equal(s.h.broadcasts.length, casts, "不广播");
  assert.equal(objectCalls(s.transport).length, objects, "零对象传输");
  assert.equal(s.store.get().doc.revision, rev);
  /* 完整性没有被跳过：对象被等长替换（哈希不符）→ 当缺失重下补齐，同样不起试用实例、不提交 */
  const pixi = s.built.obj.packages.find((p) => p.id === "pixi");
  const objPath = ASSETS + "/objects/" + pixi.rawSha256, good = s.memfs.readFileSync(objPath);
  s.memfs.writeFileSync(objPath, Buffer.alloc(good.length, 0x5a));
  s.transport.push({ match: (url) => url.endsWith(pixi.rawSha256 + ".br"), body: s.built.compressed.get("pixi@8.23.0") });
  const reply2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  const op2 = await s.waitTerminal(reply2.operationId);
  assert.equal(op2.stage, "done");
  assert.equal(objectCalls(s.transport).length, objects + 1, "只重下哈希不符的那一个对象");
  assert.equal(s.wcA.themeEvents.filter((e) => e.type === "trial" && e.operationId === reply2.operationId).length, 0, "补齐对象同样不起试用实例");
  assert.ok(Buffer.from(s.memfs.readFileSync(objPath)).equals(Buffer.from(good)), "对象已补齐");
  assert.equal(s.store.calls.commit, commits, "仍不提交");
});

test("P5 清单取回被重置（ECONNRESET）：theme-check 与 prepare 终态都归「离线」类（§10）", async () => {
  const s = setup();
  for (let i = 0; i < 4; i++) s.transport.push({ reset: true });   // 清单请求每次都被重置
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, false);
  assert.equal(check.error, "offline");
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "offline");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], []);
});

/* ---------- 2026-12-19 SnowFX v2.1 R2 验收演练里撞出的域行为 ---------- */
test("theme-check 只把比已装更新的版本报成 latest（与 theme-list 同口径）：更高序号、更低版本号的目录不算「有更新」——此前照样报，面板据此标「可更新」、点更新却被按「已是最新」原地保持", async () => {
  const s = setup();
  await install(s, s.wcA);
  const lower = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.0" } });   // 撤回一次发布：序号更高、版本号更低
  s.transport.push({ body: lower.bytes });
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.deepEqual([check.current, check.latest], ["1.0.1", null], "目录版本比已装的低：latest 为空");
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(list.themes.find((x) => x.id === "snowtale").latest, undefined, "theme-list 本来就不提示（口径一致）");
  const higher = s.fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.0.2" } });
  s.transport.push({ body: higher.bytes });
  const check2 = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check2.current, check2.latest.version, check2.latest.sequence], ["1.0.1", "1.0.2", 9], "确实更新才报");
});

test("theme-cancel 按主题取消：面板刚发出 theme-prepare、还拿不到 operationId 时也能取消；别的窗口取消不了；没有在途操作照旧 unknown_operation", async () => {
  const s = setup();
  await install(s, s.wcA);
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  s.transport.push({ body: built2.bytes });
  await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  const pkg = built2.compressed.get("snowtale@1.0.2"), asset = built2.obj.packages.find((p) => p.id === "snowtale").assetName;
  s.transport.push({ match: (url) => url.endsWith(asset), drip: [pkg.subarray(0, 16)], pending: true, declared: String(pkg.length) });   // 停在中途
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.store.get().doc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  await s.until(() => objectCalls(s.transport).some((c) => c.url.endsWith(asset)));
  const before = s.store.get().doc;
  assert.equal((await s.h.request(s.wcB, { action: "theme-cancel", protocol: 1, themeId: "snowtale" })).error, "unknown_operation", "别的窗口取消不了这一窗口的操作");
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, themeId: "no-such-theme" })).error, "unknown_operation");
  await s.h.flush(8);
  assert.equal(s.h.inst.api.debugOps().get(reply.operationId).finished, false, "前两次取消都没碰到的操作仍在途");
  const cancel = await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, themeId: "snowtale" });   // 不带 operationId
  assert.deepEqual(JSON.parse(JSON.stringify(cancel)), { ok: true }, JSON.stringify(cancel));   // vm realm 的对象过不了 deepStrictEqual
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled", "下载当场取消");
  assert.equal(objectCalls(s.transport).filter((c) => c.url.endsWith(asset))[0].aborted, true, "在途下载被中止");
  assert.deepEqual(s.store.get().doc, before, "不提交：配置原样");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/locks/")).length, 1, "不落新锁");
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, themeId: "snowtale" })).error, "unknown_operation", "没有在途操作时照旧");
});

test("操作在途期间域按短节拍定向取件：窗口队列里的 theme-cancel 不等内核的常规取件节拍（聚焦 1s、失焦最长 5s）就进域，下载当场中止；试运行起与操作结束后停", async () => {
  const timers = createTimers(), memfs = createMemFs(timers), fx = createCatalogFixture(), built = fx.buildCatalog();
  const transport = createTransport(timers), store = createFakeStore();
  const page = { queue: [], takes: 0, fail: 0, hold: false, release: null };
  const takeRequests = (wc) => {   // 页内一次性 splice 的替身；page.fail／page.hold 用来注入异常与挂起
    page.takes++;
    if (page.hold) { page.hold = false; return new Promise((resolve) => { page.release = () => resolve(page.queue.splice(0)); }); }
    const mode = page.fail; page.fail = 0;
    if (mode === 1) throw new Error("boom");
    if (mode === 2) return Promise.reject(new Error("rejected"));
    if (mode === 3) return "not-an-array";
    return Promise.resolve(page.queue.splice(0));
  };
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport, themeTakeRequests: takeRequests },
    services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const until = async (fn) => { for (let i = 0; i < 900; i++) { await h.flush(4); if (fn()) return; } throw new Error("condition did not hold in time"); };
  const prepare = (req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1, lang: "zh", tokens: TOKENS }, req));
  /* (a) 下载在途：排进窗口队列的取消，下一个定向取件节拍（≤500ms）就被取走 */
  transport.push({ body: built.bytes });
  const pixi = built.compressed.get("pixi@8.23.0"), pixiAsset = built.obj.packages.find((p) => p.id === "pixi").assetName;
  transport.push({ match: (url) => url.endsWith(pixiAsset), drip: [pixi.subarray(0, 16)], pending: true, declared: String(pixi.length) });
  for (const key of SNOW_PKGS.slice(1)) transport.push({ match: matchBuilt(built, key), body: built.compressed.get(key) });
  const reply = await prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  await until(() => objectCalls(transport).length >= 1);
  assert.equal(page.takes, 0, "受理之后、第一个节拍之前不取件");
  page.queue.push({ action: "theme-list", protocol: 1, requestId: "list-1" }, { action: "theme-cancel", protocol: 1, operationId: reply.operationId, requestId: "cancel-1" });
  await timers.advance(499);
  assert.equal(page.takes, 0, "节拍是 500ms");
  await timers.advance(1);
  assert.equal(page.takes, 1, "到拍即取");
  assert.equal(h.replies.find((r) => r.requestId === "list-1").result.ok, true, "取走的请求经原路进域并回执");
  assert.deepEqual(JSON.parse(JSON.stringify(h.replies.find((r) => r.requestId === "cancel-1").result)), { ok: true });
  const op = await (async () => { for (let i = 0; i < 900; i++) { await h.flush(4); const o = h.inst.api.debugOps().get(reply.operationId); if (o.finished) return o; } throw new Error("not settled"); })();
  assert.equal(op.stage, "cancelled", "下载当场取消");
  await h.flush(8);
  assert.equal(timers.pending().filter((t) => t.at - timers.now <= 500).length, 0, "操作一结束，定向取件的节拍定时器就撤掉（不是留到下一拍空转）");
  const takesAfterOp = page.takes;
  await timers.advance(3000);
  assert.equal(page.takes, takesAfterOp, "操作结束后定向取件停");
  /* (b) 走到试运行：试运行一交给内核的定向取件（#32），域自己这一份就停 */
  page.queue.length = 0;
  transport.push({ body: built.bytes });   // 上一个操作没装成：这次 apply 重新取清单、重新下对象
  for (const key of SNOW_PKGS) transport.push({ match: matchBuilt(built, key), body: built.compressed.get(key) });
  const reply2 = await prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  assert.equal(reply2.ok, true, JSON.stringify(reply2));
  let trial = null;
  for (let i = 0; i < 900 && !trial; i++) { await h.flush(4); trial = trialEvent(wc); }
  assert.ok(trial, "试用事件到达");
  await h.flush(8);
  assert.equal(timers.pending().filter((t) => t.at - timers.now <= 500).length, 0, "试运行一交接，域自己这一份取件节拍就撤掉");
  const takesAtTrial = page.takes;
  /* 虚拟时钟下对象即时送达：下载阶段不占时间、节拍没到就进了试运行（在途取件由 (a) 证明） */
  await timers.advance(2000);
  assert.equal(page.takes, takesAtTrial, "试运行等待期间不再自己取件");
});

test("两窗口对同一主题并行更新：按主题取消各取消各的，受理先后不影响（此前扫描不按窗口过滤，先受理的窗口会摸到别的窗口晚受理的操作、再被归属守卫拒掉）", async () => {
  const s = setup();
  await install(s, s.wcA);
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  s.transport.push({ body: built2.bytes });
  await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  const pkg = built2.compressed.get("snowtale@1.0.2"), asset = built2.obj.packages.find((p) => p.id === "snowtale").assetName;
  s.transport.push({ match: (url) => url.endsWith(asset), drip: [pkg.subarray(0, 16)], pending: true, declared: String(pkg.length) });   // 两窗共享同一飞行，停在中途
  const rev = s.store.get().doc.revision;
  const a = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  const b = await s.prepare(s.wcB, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(b.ok, true, JSON.stringify(b));
  await s.until(() => objectCalls(s.transport).some((c) => c.url.endsWith(asset)));
  assert.equal((await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, operationId: 123, themeId: "snowtale" })).error, "unknown_operation", "带了 operationId（哪怕不是字符串）就不走按主题取消");
  assert.equal(s.h.inst.api.debugOps().get(a.operationId).finished, false, "前一条没有碰到任何操作");
  assert.deepEqual(JSON.parse(JSON.stringify(await s.h.request(s.wcA, { action: "theme-cancel", protocol: 1, themeId: "snowtale" }))), { ok: true }, "先受理的窗口 A 取消的是自己的");
  await s.h.flush(8);
  assert.equal(s.h.inst.api.debugOps().get(a.operationId).cx, true, "A 的操作已标取消（共享下载还有 B 在等，飞行不止损，终态要等飞行结束）");
  assert.equal(s.h.inst.api.debugOps().get(b.operationId).cx, false, "B 的操作不受影响");
  assert.deepEqual(JSON.parse(JSON.stringify(await s.h.request(s.wcB, { action: "theme-cancel", protocol: 1, themeId: "snowtale" }))), { ok: true });
  assert.equal((await s.waitTerminal(a.operationId)).stage, "cancelled");
  assert.equal((await s.waitTerminal(b.operationId)).stage, "cancelled");
  assert.equal(s.store.get().doc.locks.snowtale.version, "1.0.1", "都不提交");
});

test("定向取件被替身搅乱也不拖垮：同步抛错、返回被拒的 Promise、返回非数组之后下一拍照常取件；取件挂起期间操作结束，取走的请求仍被分发、之后不再续排", async () => {
  const timers = createTimers(), memfs = createMemFs(timers), fx = createCatalogFixture(), built = fx.buildCatalog();
  const transport = createTransport(timers), store = createFakeStore();
  const page = { queue: [], takes: 0, fail: 0, hold: false, release: null };
  const takeRequests = (wc) => {
    page.takes++;
    if (page.hold) { page.hold = false; return new Promise((resolve) => { page.release = () => resolve(page.queue.splice(0)); }); }
    const mode = page.fail; page.fail = 0;
    if (mode === 1) throw new Error("boom");
    if (mode === 2) return Promise.reject(new Error("rejected"));
    if (mode === 3) return "not-an-array";
    return Promise.resolve(page.queue.splice(0));
  };
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport, themeTakeRequests: takeRequests }, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  transport.push({ body: built.bytes });
  const pixi = built.compressed.get("pixi@8.23.0"), pixiAsset = built.obj.packages.find((p) => p.id === "pixi").assetName;
  transport.push({ match: (url) => url.endsWith(pixiAsset), drip: [pixi.subarray(0, 16)], pending: true, declared: String(pixi.length) });
  for (const key of SNOW_PKGS.slice(1)) transport.push({ match: matchBuilt(built, key), body: built.compressed.get(key) });
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  for (let i = 0; i < 900 && objectCalls(transport).length < 1; i++) await h.flush(4);
  for (const mode of [1, 2, 3]) {
    page.fail = mode;
    await timers.advance(500);
    assert.equal(page.takes, mode, "第 " + mode + " 拍照样去取");
  }
  await h.flush(8);
  assert.equal(h.replies.length, 1, "出错的那三拍没有分发任何请求（只有 prepare 的回执）");
  page.queue.push({ action: "theme-get", protocol: 1, requestId: "g-1" });
  await timers.advance(500); await h.flush(8);
  assert.deepEqual([page.takes, h.replies.filter((r) => r.requestId === "g-1").length], [4, 1], "恢复后取走并分发");
  /* 取件挂起期间操作结束：那一次取走（尚未返回）的请求仍要分发，之后不再续排 */
  page.hold = true;
  await timers.advance(500);
  assert.equal(typeof page.release, "function", "这一拍的取件挂起");
  await h.request(wc, { action: "theme-cancel", protocol: 1, operationId: reply.operationId });
  await waitOpDone(h, reply.operationId);
  page.queue.push({ action: "theme-get", protocol: 1, requestId: "g-2" });
  page.release(); page.release = null;
  await h.flush(12);
  assert.equal(h.replies.filter((r) => r.requestId === "g-2").length, 1, "操作已结束，挂起取件带走的请求照样回执");
  const takes = page.takes;
  await timers.advance(3000);
  assert.equal(page.takes, takes, "操作结束后不再续排");
});

test("域判「目录不比已装新」的更新：done 收尾并带 detail.same，不下载、不换锁", async () => {
  const s = setup();
  await install(s, s.wcA);
  const rolledBack = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.0" } });   // 更高序号、更低版本号
  s.transport.push({ body: rolledBack.bytes });
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.latest, null);
  const before = objectCalls(s.transport).length, doc = s.store.get().doc;
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: doc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(up.ok, true, JSON.stringify(up));
  const op = await s.waitTerminal(up.operationId);
  assert.equal(op.stage, "done"); assert.equal(op.error, null);
  const done = progressEvents(s.wcA).filter((e) => e.operationId === up.operationId && e.stage === "done");
  assert.deepEqual(JSON.parse(JSON.stringify(done.map((e) => e.detail))), [{ same: true }], "终态进度带 detail.same");
  assert.equal(objectCalls(s.transport).length, before, "零对象下载");
  assert.equal(s.store.get().doc.locks.snowtale.digest, doc.locks.snowtale.digest);
});
