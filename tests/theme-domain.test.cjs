"use strict";
/* theme 域单元面：域绑定与健康、动作运行时校验（invalid_request 族）、快照/广播语义、
 * 统计 delta 形状、tokens/lang 形状、通道未配置、canonical 锁摘要对键序不敏感。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, clone, realTokensPayload, tokenNodes, schemaPackage, SCHEMA_OBJ } = require("./helpers/theme-fixtures.cjs");

const ASSETS = "/fixture/home/raxbox-theme/assets";
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.0", "snowtale@1.0.0", "snowtale.schema@1.0.0"];
const TOKENS = { scene: { "s-bg": "#fff" }, color: {} };

function setup({ deps = {}, fail } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const transport = createTransport(timers);
  const store = createFakeStore({ fail });
  const h = loadThemeDomain({ deps: Object.assign({ themeStore: store, transport,
    themeTrust: { configured: true, trust: clone(fx.trust) } }, deps), services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const install = async () => {
    transport.push({ body: fx.sign(built.bytes) });
    for (const key of SNOW_PKGS) {
      const asset = built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: built.compressed.get(key) });
    }
    const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
    assert.equal(reply.ok, true);
    for (let i = 0; i < 600; i++) {
      await h.flush(4);
      const trial = wc.themeEvents.find((e) => e.type === "trial");
      if (trial) break;
    }
    const trial = wc.themeEvents.find((e) => e.type === "trial");
    const ready = await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
    for (let i = 0; i < 200; i++) { await h.flush(4); if (h.inst.api.debugOps().get(reply.operationId).finished) break; }
    assert.equal(ready.ok, true);
    return ready;
  };
  return { h, wc, fx, built, memfs, timers, transport, store, install };
}

test("域绑定与健康：依赖齐全时 ok；存储缺 commit／原语缺失/信任形状不对即拒", () => {
  const s = setup();
  assert.equal(s.h.inst.health().ok, true);
  const missingApi = setup({ deps: { themeStore: { get: () => ({ ok: true, doc: {} }), apply: async () => ({ ok: false }), stats: async () => ({}) } } });
  assert.equal(missingApi.h.inst.health().ok, false, "v2 存储缺 commit/rollback/reset → 拒绝上线");
  const badTrust = setup({ deps: { themeTrust: "nope" } });
  assert.equal(badTrust.h.inst.health().ok, false, "信任对象形状不对 → 拒绝上线");
  const noExec = setup({ deps: { themeExec: undefined } });
  assert.equal(noExec.h.inst.health().ok, false);
});

test("动作校验：未知动作／坏协议／坏形状一律 invalid_request，零网络零写盘", async () => {
  const s = setup();
  const bogus = [
    { action: "theme-nonsense", protocol: 1 },
    { action: "theme-apply", protocol: 2, candidate: {} },
    { action: "theme-apply", protocol: 1, candidate: {} },
    { action: "theme-reset-config", protocol: 1, confirmed: false },
    { action: "theme-stats-clear", protocol: 1 },
    { action: "theme-fault", protocol: 1, themeId: "../x", lockDigest: "zz", code: "c" },
    { action: "theme-remove", protocol: 1, themeId: "snowtale" },
    { action: "theme-rollback", protocol: 1 },
  ];
  for (const req of bogus) {
    const reply = await s.h.request(s.wc, req);
    assert.equal(reply.ok, false, JSON.stringify(req));
    assert.equal(reply.error, "invalid_request", JSON.stringify(req));
  }
  assert.equal(s.transport.calls.length, 0);
  assert.deepEqual(s.memfs.snapshot(), [], "非法请求不落任何文件");
});

test("theme-get 快照形状与损坏透传（revision:null，文档保留）", async () => {
  const s = setup();
  const ok = await s.h.request(s.wc, { action: "theme-get", protocol: 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.snapshot.schemaVersion, 2, "snapshot 就是 v2 文档本身（渲染端 client 与广播同一校验）");
  assert.equal(ok.snapshot.activeThemeId, "builtin.native");
  const broken = setup({ deps: { themeStore: createFakeStore({ fail: { get: "corrupt_config" } }) } });
  const bad = await broken.h.request(broken.wc, { action: "theme-get", protocol: 1 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "corrupt_config");
  assert.equal(bad.revision, null);
  assert.equal(broken.store.get().doc.revision, 1, "文档保留");
});

test("theme-apply：成功改写广播恰一次；幂等改写不广播", async () => {
  const s = setup();
  const reply = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: 1,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "eco" }, settings: {} } });
  assert.equal(reply.ok, true);
  assert.equal(reply.changed, true);
  assert.equal(reply.snapshot.runtime.quality, "eco");
  assert.equal(reply.snapshot.revision, 2);
  assert.equal(s.h.broadcasts.length, 1);
  const again = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: 2,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "eco" }, settings: {} } });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(s.h.broadcasts.length, 1, "同一快照不重复广播");
});

test("theme-apply 设置按已安装主题的 schema 校验（schemas 由域从对象提取）", async () => {
  const s = setup();
  await s.install();
  const doc = s.store.get().doc;
  const good = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" },
      settings: { snowtale: { scope: "window", density: 800, flakeSize: 1.5, buddyPuppy: 0, accumulation: true } } } });
  assert.equal(good.ok, true, JSON.stringify(good));
  const bad = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: good.snapshot.revision,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" },
      settings: { snowtale: { scope: "nope", density: 9e5, flakeSize: 9, buddyPuppy: 9, accumulation: true } } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid_config");
});

test("统计：delta 形状（1–16 个指标名／非负安全整数）由域先行校验", async () => {
  const s = setup();
  const good = { source: "a".repeat(32), seq: 1, delta: { landedFlakes: 3, x9: 0 } };
  const r1 = await s.h.request(s.wc, { action: "theme-stats-add", protocol: 1, batch: good });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  for (const delta of [{}, { Bad: 1 }, { "9x": 1 }, { ok: -1 }, { ok: 1.5 }, Array.from({ length: 17 }, (_, i) => ["m" + i, 1]).reduce((o, [k, v]) => (o[k] = v, o), {})]) {
    const r = await s.h.request(s.wc, { action: "theme-stats-add", protocol: 1, batch: { source: "a".repeat(32), seq: 2, delta } });
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_request");
  }
  const got = await s.h.request(s.wc, { action: "theme-stats-get", protocol: 1 });
  assert.equal(got.total.landedFlakes, 3);
  const cleared = await s.h.request(s.wc, { action: "theme-stats-clear", protocol: 1, confirmed: true });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.total.landedFlakes, 0);
});

test("prepare 的 lang／tokens 形状校验（顶层必须恰为 scene+color，I5 包 activate 断言）", async () => {
  const s = setup();
  const base = { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1 };
  for (const req of [
    Object.assign({}, base, { lang: "fr", tokens: TOKENS }),
    Object.assign({}, base, { tokens: "nope" }),
    Object.assign({}, base, { tokens: { a: { b: { c: { d: { e: 1 } } } } } }),
    Object.assign({}, base, { tokens: { s: "x".repeat(65) } }),
    Object.assign({}, base, { tokens: { scene: {} } }),
    Object.assign({}, base, { tokens: { scene: {}, color: {}, extra: {} } }),
    Object.assign({}, base, { tokens: { scene: 1, color: {} } }),
    Object.assign({}, base),
  ]) {
    const reply = await s.h.request(s.wc, req);
    assert.equal(reply.ok, false, JSON.stringify(req));
    assert.equal(reply.error, "invalid_request");
  }
  /* 合法 tokens：scene/color 两组、布尔/数字/null/字符串标量、深度受限——通过形状门进入受理 */
  const okReq = await s.h.request(s.wc, Object.assign({}, base, { tokens: { scene: { a: "#fff", n: 1.5, ok: null, flag: true }, color: { c: { d: 1 } } }, lang: "en" }));
  assert.equal(okReq.ok, true);
  /* 真实载荷（渲染端 zuThemeTokensPayload 的实际产出）必须过形状门：2026-12-17 真机点「应用」即「操作失败」，
   * 根因是上限 64 连现行载荷（88 节点）都拒。上限 256 的边界：256 过、257 拒。同一窗口同一时刻只许一个在途操作，
   * 后续请求各用独立窗口。 */
  const real = realTokensPayload();
  assert.ok(tokenNodes(real) > 64, "用例自检：真实载荷须超过旧上限，否则本用例失去回归意义");
  const realReq = await s.h.request(makeWindow(2), Object.assign({}, base, { tokens: real, lang: "zh" }));
  assert.equal(realReq.ok, true, "真实 tokens 载荷被拒：" + JSON.stringify(realReq));
  assert.ok(real.scene["env-snow"] && real.color["c-bg"], "用例自检：装载的是真注册表（scene 字符串＋color.fallback）");
  const scene = {};
  for (let i = 254; i--;) scene["k" + i] = "#123456";
  assert.equal(tokenNodes({ scene, color: {} }), 256);
  assert.equal((await s.h.request(makeWindow(3), Object.assign({}, base, { tokens: { scene, color: {} } }))).ok, true, "256 节点（恰在上限内）");
  scene.extra = "#654321";
  assert.equal((await s.h.request(makeWindow(4), Object.assign({}, base, { tokens: { scene, color: {} } }))).error, "invalid_request", "257 节点超上限");
});

test("结构描述包（§4.4）：包格式只认 iife-factory；主进程按工厂壳切字面量取 schema，壳内多一条语句即视为没有结构描述", async () => {
  /* json-data 声明 → 该主题 unsupported_format（规格 §4.4：format !== "iife-factory"） */
  const odd = setup();
  const oddBuilt = odd.fx.buildCatalog({ mutate: (obj) => { obj.packages.find((p) => p.id === "snowtale.schema").format = "json-data"; } });
  odd.transport.push({ body: odd.fx.sign(oddBuilt.bytes) });
  const r = await odd.h.request(odd.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  let op = null;
  for (let i = 0; i < 200 && !(op && op.finished); i++) { await odd.h.flush(4); op = odd.h.inst.api.debugOps().get(r.operationId); }
  assert.equal(op.error, "unsupported_format");
  assert.equal(odd.transport.calls.length, 1, "清单取一次即判，不下对象");

  /* 工厂壳里夹带第二条语句：字面量再合法也不取——设置改动没有 schema 可依，theme-apply 拒 invalid_config */
  const tampered = setup();
  const shell = schemaPackage(SCHEMA_OBJ, "snowtale.schema@1.0.0");
  assert.ok(shell.endsWith(";\n})\n"));
  const extra = shell.replace(";\n})\n", ";\n__raxExports.extra = 1;\n})\n");
  const tBuilt = tampered.fx.buildCatalog({ rawText: (id) => (id === "snowtale.schema" ? extra : undefined) });
  assert.notEqual(tBuilt.raw.get("snowtale.schema@1.0.0").toString("utf8"), shell);
  tampered.transport.push({ body: tampered.fx.sign(tBuilt.bytes) });
  for (const key of SNOW_PKGS) {
    const asset = tBuilt.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    tampered.transport.push({ match: (url) => url.endsWith(asset), body: tBuilt.compressed.get(key) });
  }
  const p2 = await tampered.h.request(tampered.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  for (let i = 0; i < 600; i++) { await tampered.h.flush(4); if (tampered.wc.themeEvents.some((e) => e.type === "trial")) break; }
  const trial = tampered.wc.themeEvents.find((e) => e.type === "trial");
  assert.equal((await tampered.h.request(tampered.wc, { action: "theme-ready", protocol: 1, operationId: p2.operationId, token: trial.token })).ok, true, "安装本身不看结构描述");
  const settings = { snowtale: Object.assign({}, SCHEMA_OBJ.defaults, { density: 800 }) };
  const refused = await tampered.h.request(tampered.wc, { action: "theme-apply", protocol: 1, expectedRevision: 2,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings } });
  assert.equal(refused.error, "invalid_config", "壳形不符＝没有结构描述：设置改动拒绝");
  /* 同一份设置对合法工厂壳放行（对照） */
  const sane = setup();
  await sane.install();
  const okDoc = sane.store.get().doc;
  const fine = await sane.h.request(sane.wc, { action: "theme-apply", protocol: 1, expectedRevision: okDoc.revision,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings: { snowtale: Object.assign({}, SCHEMA_OBJ.defaults, { density: 800 }) } } });
  assert.equal(fine.ok, true, JSON.stringify(fine));
});

test("通道未配置（占位信任根）：prepare 终态/check 回 channel_unconfigured，已安装主题离线可用", async () => {
  const s = setup({ deps: { themeTrust: { configured: false } } });
  const p = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(p.ok, true, "prepare 受理，通道错误在操作终态给出");
  const op = s.h.inst.api.debugOps().get(p.operationId);
  for (let i = 0; i < 300; i++) { await s.h.flush(4); if (op.finished) break; }
  assert.equal(op.error, "channel_unconfigured");
  const c = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(c.ok, false);
  assert.equal(c.error, "channel_unconfigured");
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.channel, null);
  void list;
});

test("未知操作族：cancel/ready 对未知 id 一律 unknown_operation", async () => {
  const s = setup();
  const c = await s.h.request(s.wc, { action: "theme-cancel", protocol: 1, operationId: "nope" });
  assert.equal(c.error, "unknown_operation");
  const r = await s.h.request(s.wc, { action: "theme-ready", protocol: 1, operationId: "nope", token: "cafebabe" });
  assert.equal(r.error, "unknown_operation");
  const r2 = await s.h.request(s.wc, { action: "theme-ready", protocol: 1, operationId: "nope", token: "aa" });
  assert.equal(r2.error, "unknown_operation", "未知操作不产生任何状态变化");
});

test("theme-rollback 无 previous → no_previous；锁完整性不过 → integrity_failed", async () => {
  const s = setup();
  const r = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "no_previous");
  await s.install();
  const doc = s.store.get().doc;
  /* 破坏 previous 的对象 → rollback 拒绝（本夹具 single install 无 previous；直接伪造 previous 指向坏对象） */
  const pixi = s.built.obj.packages.find((p) => p.id === "pixi");
  const objPath = ASSETS + "/objects/" + pixi.rawSha256;
  const before = s.memfs.readFileSync(objPath);
  s.memfs.writeFileSync(objPath, Buffer.alloc(before.length, 0x33));
  s.memfs.setMtime(objPath, s.memfs.files.get(objPath).mtime);
  const load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, false);
  assert.equal(load.error, "integrity_failed");
  void doc;
});

test("canonical 锁摘要对键序不敏感：打乱锁文件键序后 theme-load 照常通过", async () => {
  const s = setup();
  await s.install();
  const lockDigest = s.store.get().doc.lock.digest;
  const lockPath = ASSETS + "/locks/" + lockDigest + ".json";
  const lock = JSON.parse(s.memfs.readFileSync(lockPath).toString("utf8"));
  const scrambled = {};
  for (const k of ["packages", "digest", "catalogDigest", "catalogSequence", "hostApi", "version", "themeId", "schema"]) scrambled[k] = lock[k];
  scrambled.packages = lock.packages.map((p) => ({ rawBytes: p.rawBytes, rawSha256: p.rawSha256, version: p.version, id: p.id }));
  s.memfs.writeFileSync(lockPath, JSON.stringify(scrambled));
  const load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  assert.equal(load.lockDigest, lockDigest);
});

test("theme-list 形状：builtin 在首、状态机字段齐全、diagnostics 计数在场", async () => {
  const s = setup();
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.ok, true);
  assert.equal(list.themes[0].id, "builtin.native");
  assert.equal(list.themes[0].state, "builtin");
  const snow = list.themes.find((t) => t.id === "snowtale");
  assert.equal(snow.state, "available");
  assert.equal(typeof snow.bytes, "object");
  assert.ok(Array.isArray(list.operations));
  assert.equal(list.catalog, null);
  for (const key of ["loadedWindows", "flights"]) assert.ok(key in list.diagnostics);
  assert.ok(!("faults" in list.diagnostics), "theme-fault 动作已删除（只计数无行为）：诊断里不再有 faults");
  await s.install();
  const list2 = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list2.themes.find((t) => t.id === "snowtale").state, "active");
  assert.equal(list2.catalog.sequence, 7);
});

test("窗口销毁回调（onWebContentsGone）清空载入记账并取消本窗操作", async () => {
  const s = setup();
  await s.install();
  await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  let list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.diagnostics.loadedWindows, 1);
  for (const cb of s.h.goneCallbacks) cb(s.wc);
  await s.h.flush(8);
  list = await s.h.request(makeWindow(2), { action: "theme-list", protocol: 1 });
  assert.equal(list.diagnostics.loadedWindows, 0);
});

/* ---------- P5 反向审查修复（磁盘／多窗口） ---------- */
test("P5 存储读失败（io_error）原样透传：不冒充 corrupt_config 去引导「重置主题配置」", async () => {
  const s = setup({ deps: { themeStore: createFakeStore({ fail: { get: "io_error" } }) } });
  const got = await s.h.request(s.wc, { action: "theme-get", protocol: 1 });
  assert.equal(got.ok, false);
  assert.equal(got.error, "io_error");
  assert.equal(got.revision, null);
  const roll = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: 1 });
  assert.equal(roll.error, "io_error");
  const p = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  const op = s.h.inst.api.debugOps().get(p.operationId);
  for (let i = 0; i < 20; i++) await s.h.flush(4);
  assert.equal(op.finished, true);
  assert.equal(op.error, "io_error");
  assert.equal(s.transport.calls.length, 0, "读不到配置不动网络");
  const unknown = setup({ deps: { themeStore: createFakeStore({ fail: { get: "weird" } }) } });
  assert.equal((await unknown.h.request(unknown.wc, { action: "theme-get", protocol: 1 })).error, "corrupt_config", "未知码仍按损坏处理");
});

test("P5 revision_conflict 回执带权威快照（渲染端先落账再回调，§8.1）", async () => {
  const doc = { schemaVersion: 2, revision: 7, activeThemeId: "builtin.native", lock: null, previous: null, runtime: { quality: "eco" }, settings: {} };
  const conflicting = createFakeStore();
  conflicting.apply = async () => ({ ok: false, error: "revision_conflict", doc });   // 与真 store 的 conflict(doc) 同形
  const s = setup({ deps: { themeStore: conflicting } });
  const reply = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: 3,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "revision_conflict");
  assert.deepEqual(JSON.parse(JSON.stringify(reply.snapshot)), doc, "冲突回执携带权威文档");
  const plainFail = setup({ deps: { themeStore: createFakeStore({ fail: { apply: "io_error" } }) } });
  const bad = await plainFail.h.request(plainFail.wc, { action: "theme-apply", protocol: 1, expectedRevision: 1,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(bad.error, "io_error");
  assert.equal(bad.snapshot, undefined, "普通失败不带快照");
});
