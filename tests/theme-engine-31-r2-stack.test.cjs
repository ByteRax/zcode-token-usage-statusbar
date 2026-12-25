"use strict";
/* Theme Engine 3.1 R2（真栈）：两个 P1 的业务场景在「真存储（Python worker 文件事务）＋真契约＋真文件系统」上重放。
 * 其余 R2 用例跑在内存 fs 与假 store 上（快）；这里只挑配置语义会被假 store 带偏的几条——真契约 commitDoc 从默认主题提交时保留
 * previous、prunePrevious 事务、health.json 落盘后跨「重启」（新 store 客户端＋新城实例）仍生效。网络仍是假通道。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCatalogFixture, createTransport, makeWindow, loadThemeDomain, realTokensPayload } = require("./helpers/theme-fixtures.cjs");
const { createThemeStore } = require("../src/theme-store.cjs");
const contract = require("../theme-contract.cjs");
const { catIdent } = require("./helpers/theme31-harness.cjs");

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"], RAIN_PKGS = ["pixi@8.23.0", "fx@1.0.1", "fixture.rain@1.0.0"];
const TOKENS = realTokensPayload();
const assetOf = (b, k) => b.obj.packages.find((p) => p.id + "@" + p.version === k).assetName;
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

async function setup(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-r2-stack-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "userData", "raxbox-theme"), assets = path.join(root, "assets");
  const fx = createCatalogFixture(), timers = { now: 0, pending: new Map(), seq: 0 };
  /* 域内定时器走虚拟时钟（存储是真实子进程，靠事件循环轮次推进） */
  const clock = {
    setTimeout(fn, ms) { const id = ++timers.seq; timers.pending.set(id, { fn, at: timers.now + ms }); return id; },
    opTimeout(fn, ms) { return clock.setTimeout(fn, ms); },
    clearTimeout(id) { timers.pending.delete(id); },
    async advance(ms) { const until = timers.now + ms; for (const [id, p] of [...timers.pending]) if (p.at <= until) { timers.pending.delete(id); p.fn(); } timers.now = until; },
  };
  const transport = createTransport(null);
  const mk = (store) => loadThemeDomain({ deps: { themeStore: store || createThemeStore({ root, contract: contract.zuThemeContract(), python: pythonExe() }), themeContract: contract.zuThemeContract(),
    themeTrust: { configured: true, trust: fx.trust }, assetsRoot: assets, parseThemeJson: contract.parseThemeJson, transport }, services: { fs, timers: clock } });   // 真文件系统：数据根在临时目录下由域自建
  let h = mk();
  const wc = makeWindow(1), wcB = makeWindow(2);
  let rid = 0;
  const req = (body, w) => h.inst.api.handleRequest(Object.assign({ protocol: 1, requestId: "stk-" + (++rid) }, body), w || wc);
  const pump = async (fn, what) => { for (let i = 0; i < 4000; i++) { await h.flush(2); const v = fn(); if (v) return v; await clock.advance(25); } throw new Error(what + " did not arrive"); };
  const doc = async () => (await h.deps.themeStore.get()).doc;
  const program = (cat, keys) => { transport.push({ body: cat.bytes }); for (const k of keys || []) transport.push({ match: (u) => u.endsWith(assetOf(cat, k)), body: cat.compressed.get(k) }); };   // 不带 keys＝只排清单
  /* 一次「准备→试用→首帧→提交」；trialOk=false 表示不发首帧（8 秒超时判失败） */
  const apply = async (themeId, intent, trialOk = true) => {
    const before = wc.themeEvents.filter((e) => e.type === "trial").length;
    const r = await req({ action: "theme-prepare", themeId, intent, expectedRevision: (await doc()).revision, lang: "zh", tokens: TOKENS });
    assert.equal(r.ok, true, JSON.stringify(r));
    const op = await pump(() => { const o = h.inst.api.debugOps().get(r.operationId); return o && (o.finished || o.stage === "trial") ? o : null; }, "trial");
    if (op.stage !== "trial") return { op, trial: null };
    const trial = wc.themeEvents.filter((e) => e.type === "trial")[before];
    if (!trialOk) { await clock.advance(8100); return { op: await pump(() => { const o = h.inst.api.debugOps().get(r.operationId); return o.finished ? o : null; }, "terminal"), trial }; }
    const rd = await req({ action: "theme-ready", operationId: r.operationId, token: trial.token });
    const done = await pump(() => { const o = h.inst.api.debugOps().get(r.operationId); return o.finished ? o : null; }, "terminal");
    assert.equal(rd.ok && done.stage === "done", true, "首帧回执 " + JSON.stringify(rd).slice(0, 300) + "；终态 " + done.stage + "／" + done.error + "；文档 " + JSON.stringify(await doc()).slice(0, 400) + "；操作锁 " + JSON.stringify(done.lock).slice(0, 200) + "；试用设置 " + JSON.stringify(trial.settings));
    return { op: done, trial };
  };
  const toNative = async () => { const d = await doc(); return req({ action: "theme-apply", expectedRevision: d.revision, candidate: { activeThemeIds: [], runtime: d.runtime, settings: d.settings } }); };
  const gc = () => { for (const cb of h.goneCallbacks) cb(wcB); };
  const restart = () => { for (const d of h.scope.disposers.splice(0)) { try { d(); } catch (e) {} } h = mk(); };
  const onDisk = (dg) => fs.existsSync(path.join(assets, "locks", dg + ".json"));
  const objects = () => (fs.existsSync(path.join(assets, "objects")) ? fs.readdirSync(path.join(assets, "objects")).sort() : []);
  const health = () => { const f = path.join(assets, "health.json"); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { failed: {}, held: {}, good: {}, sync: {} }; };
  return { get h() { return h; }, root, assets, fx, transport, wc, req, pump, doc, program, apply, toNative, gc, restart, onDisk, objects, health };
}

/* 真契约的设置键只认真实目录里的主题（snowtale／frostrink），夹具雨提交不过 invalid_config——所以「A 离开文档」这一步用
 * 重置主题配置（文档回默认）来走；回滚场景里真契约切回默认时 previous 保留的是当前锁本身（B 被挤出文档）。 */
test("真栈：A 正常→B 首帧失败→重置主题配置（A 离开文档）→GC→再应用：A 的锁与对象都在，用的是 A", async (t) => {
  const s = await setup(t);
  const built = s.fx.buildCatalog(), b8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" } });
  s.program(built, SNOW_PKGS);
  const a = (await s.apply("snowtale", "apply")).trial.lockDigest;
  s.program(b8); await s.req({ action: "theme-check", themeId: "snowtale" }); s.program(b8, ["snowtale@1.1.0"]);
  const up = await s.apply("snowtale", "update", false);
  assert.equal(up.op.error, "init_failed");
  assert.equal((await s.doc()).locks.snowtale.digest, a);
  const reset = await s.req({ action: "theme-reset-config", confirmed: true });
  assert.equal(reset.ok, true, JSON.stringify(reset));
  assert.equal((await s.doc()).locks.snowtale || null, null, "A 已不在文档里");
  const objectsBefore = s.objects().length;
  s.gc();
  assert.ok(s.onDisk(a), "GC 后 A 的锁还在（health=" + JSON.stringify(s.health()).slice(0, 200) + "）");
  assert.equal(s.objects().length, objectsBefore, "对象一个不少");
  const again = await s.apply("snowtale", "apply");
  assert.equal(again.trial.lockDigest, a, "再应用用的是 A");
  assert.equal((await s.doc()).locks.snowtale.digest, a);
  assert.equal(s.transport.calls.filter((u) => u.url.includes("themes-objects")).length, 0, "全程零重复下载");
});

test("真栈：A→B 成功→主动回滚 A→默认→再应用仍是 A；GC、重启（新 store 客户端）、离线应用仍是 A", async (t) => {
  const s = await setup(t);
  const built = s.fx.buildCatalog(), b8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" } });
  s.program(built, SNOW_PKGS);
  const a = (await s.apply("snowtale", "apply")).trial.lockDigest;
  s.program(b8); await s.req({ action: "theme-check", themeId: "snowtale" }); s.program(b8, ["snowtale@1.1.0"]);
  await s.apply("snowtale", "update");
  assert.equal((await s.doc()).locks.snowtale.version, "1.1.0");
  const rb = await s.req({ action: "theme-rollback", expectedRevision: (await s.doc()).revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal((await s.doc()).locks.snowtale.digest, a);
  assert.ok(s.health().held[catIdent(b8, "snowtale")], "回滚记录落盘（" + JSON.stringify(s.health()).slice(0, 200) + "）");
  assert.equal((await s.toNative()).ok, true);
  const again = await s.apply("snowtale", "apply");
  assert.equal(again.trial.lockDigest, a, "切回默认再应用：仍是 A");
  await s.apply("snowtale", "apply");
  assert.equal((await s.toNative()).ok, true);
  s.gc();
  assert.ok(s.onDisk(a), "GC 后 A 的锁还在");
  s.restart();   // 宿主重启：新 store 客户端＋新城实例，只凭磁盘
  const net = s.transport.calls.length;
  const offline = await s.apply("snowtale", "apply");
  assert.equal(offline.trial.lockDigest, a, "重启后离线应用仍是 A");
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.ok(s.health().held[catIdent(b8, "snowtale")], "回滚记录跨重启保留");
});

test("真栈：删除作为回滚锚点的版本（同主题的上一版）——prunePrevious 事务清掉 previous，重启后状态一致", async (t) => {
  const s = await setup(t);
  const built = s.fx.buildCatalog(), b8 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" } });
  s.program(built, SNOW_PKGS);
  const a = (await s.apply("snowtale", "apply")).trial.lockDigest;
  s.program(b8); await s.req({ action: "theme-check", themeId: "snowtale" }); s.program(b8, ["snowtale@1.1.0"]);
  const up = await s.apply("snowtale", "update");
  const b = up.trial.lockDigest;
  assert.equal((await s.doc()).previousLocks.snowtale.digest, a, "回滚锚点是 A");
  assert.equal((await s.req({ action: "theme-rollback", expectedRevision: (await s.doc()).revision })).ok, true);
  assert.equal((await s.doc()).previousLocks.snowtale.digest, b);
  const rm = await s.req({ action: "theme-remove", protocol: 1, themeId: "snowtale", expectedRevision: (await s.doc()).revision });
  assert.equal(rm.error, "busy", "在用主题不能删");
  assert.equal((await s.toNative()).ok, true);
  const rm2 = await s.req({ action: "theme-remove", protocol: 1, themeId: "snowtale", expectedRevision: (await s.doc()).revision });
  assert.equal(rm2.ok, true, JSON.stringify(rm2));
  assert.equal((await s.doc()).previousLocks.snowtale || null, null, "回滚锚点由事务清掉");
  assert.equal(s.onDisk(a) || s.onDisk(b), false, "两把锁都删了");
  s.restart();
  const listing = await s.req({ action: "theme-list" });
  assert.equal(listing.themes.find((x) => x.id === "snowtale").state, "available");
  assert.equal((await s.doc()).previousLocks.snowtale || null, null);
});
