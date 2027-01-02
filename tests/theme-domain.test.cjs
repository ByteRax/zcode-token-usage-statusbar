"use strict";
/* theme 域单元面：域绑定与健康、动作运行时校验（invalid_request 族）、快照/广播语义、
 * 统计 delta 形状、tokens/lang 形状、通道未配置、canonical 锁摘要对键序不敏感、
 * theme-diag 只读诊断（资源中心「主题」页签）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs"), path = require("node:path");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, clone, realTokensPayload, tokenNodes, schemaPackage, SCHEMA_OBJ } = require("./helpers/theme-fixtures.cjs");

const ASSETS = "/fixture/home/raxbox-theme/assets";
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const TOKENS = { scene: { "s-bg": "#fff" }, color: {} };

function setup({ deps = {}, fail, services: extra = {} } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const transport = createTransport(timers);
  const store = createFakeStore({ fail });
  const h = loadThemeDomain({ deps: Object.assign({ themeStore: store, transport,
    themeTrust: { configured: true, trust: clone(fx.trust) } }, deps), services: Object.assign({ fs: memfs, timers }, extra) });
  const wc = makeWindow(1);
  const install = async () => {
    transport.push({ body: built.bytes });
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
    { action: "theme-prefetch", protocol: 2, themeId: "snowtale", expectedRevision: 1 },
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
  assert.equal(ok.snapshot.schemaVersion, 3, "snapshot 就是 v3 文档本身（渲染端 client 与广播同一校验）");
  assert.deepEqual([...ok.snapshot.activeThemeIds], []);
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
    candidate: { activeThemeIds: [], runtime: { quality: "eco" }, settings: {} } });
  assert.equal(reply.ok, true);
  assert.equal(reply.changed, true);
  assert.equal(reply.snapshot.runtime.quality, "eco");
  assert.equal(reply.snapshot.revision, 2);
  assert.equal(s.h.broadcasts.length, 1);
  const again = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: [], runtime: { quality: "eco" }, settings: {} } });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(s.h.broadcasts.length, 1, "同一快照不重复广播");
});

test("theme-apply 设置按已安装主题的 schema 校验（schemas 由域从对象提取）", async () => {
  const s = setup();
  await s.install();
  const doc = s.store.get().doc;
  const good = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" },
      settings: { snowtale: { scope: "window", density: 800, flakeSize: 1.5, buddyPuppy: 0, accumulation: true } } } });
  assert.equal(good.ok, true, JSON.stringify(good));
  const bad = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: good.snapshot.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" },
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
  odd.transport.push({ body: oddBuilt.bytes });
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
  tampered.transport.push({ body: tBuilt.bytes });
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
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings } });
  assert.equal(refused.error, "invalid_config", "壳形不符＝没有结构描述：设置改动拒绝");
  const sane = setup();
  await sane.install();
  const okDoc = sane.store.get().doc;
  const fine = await sane.h.request(sane.wc, { action: "theme-apply", protocol: 1, expectedRevision: okDoc.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: { snowtale: Object.assign({}, SCHEMA_OBJ.defaults, { density: 800 }) } } });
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
  const lockDigest = s.store.get().doc.locks.snowtale.digest;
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

test("dev-local 直连：入口包换成工作树源、版本改写为锁版本，依赖行对齐到锁清单（schema 升版后不再「缺包」init_failed）", async () => {
  const scripts = [];
  const s = setup({ deps: { themeExec: async (_wc, code) => { scripts.push(String(code)); return { ok: true, result: "r" }; } } });
  await s.install();
  /* 没有 dev-local.json：引导脚本用已装对象字节 */
  let load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  assert.ok(!scripts.at(-1).includes("/* ext */"), "未配置直连：引导脚本里没有工作树源");
  /* 夹具的 readFileSync 不认编码参数（恒返回 Buffer）；这里按真实 fs 语义补上 "utf8"。 */
  const readFileSync = s.memfs.readFileSync.bind(s.memfs);
  s.memfs.readFileSync = (p, enc) => (enc === "utf8" ? readFileSync(p).toString("utf8") : readFileSync(p));
  const repo = "/dev/repo";
  s.memfs.writeFileSync(repo + "/src/overlay/05-theme-external.js", "/* ext */\n");
  s.memfs.writeFileSync(repo + "/src/theme-pack/snowtale/90-entry.js",
    'var PKG_VERSION = "9.9.9";\nvar S = __raxRequire("snowtale.schema@9.9.9").schema;\nvar P = __raxRequire("pixi@8.23.0");\nvar X = __raxRequire("other.schema@1.0.0");\n');
  s.memfs.writeFileSync(ASSETS.slice(0, ASSETS.lastIndexOf("/")) + "/dev-local.json", JSON.stringify({ snowtale: repo }));
  load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  const boot = scripts.at(-1);
  const lockVersion = s.store.get().doc.locks.snowtale.version;
  assert.ok(boot.includes('var PKG_VERSION = "' + lockVersion + '";'), "入口版本改写为锁版本：工作树的 9.9.9 不进引导脚本");
  assert.ok(boot.includes('__raxRequire("snowtale.schema@1.0.0")'), "依赖行对齐到锁清单里的已装版本（工作树写的是 9.9.9）");
  assert.ok(boot.includes('__raxRequire("pixi@8.23.0")') && boot.includes('__raxRequire("other.schema@1.0.0")'), "不在清单里的依赖行原样保留");
  assert.ok(!boot.includes("9.9.9"), "前移过的版本号不残留");
});

/* dev-local 连 schema 一起取源：夹具——会迁移的存储（get(schemas)／migrate(schemas) 按契约 migrateSettings 走一遍，
 * 与真 store 的 settingsPass 同义）＋ 按标签分流的 themeExec（devschema 标签＝在 node vm 里真求值，模拟隔离世界）。 */
const SPEC_21 = { weatherScene: { type: "enum", values: ["legacy", "natural", "storm"] },
  buddyAutonomy: { type: "enum", values: ["legacy", "quiet"] }, snowDetail: { type: "enum", values: ["legacy", "rich"] } };
const DEF_21 = { weatherScene: "natural", buddyAutonomy: "quiet", snowDetail: "rich" };   // 源码 defaults：与迁移表哨兵 legacy 不同，才分得清「取哨兵」还是「取缺省」
function devLocalSetup(spec, { migrate = true, hang = false } = {}) {
  void spec;
  const scripts = [], warm = [], pending = [];
  const contract = require("../theme-contract.cjs").zuThemeContract();   // 真契约的迁移表（夹具装载的 fakeContract 与之同源）
  const base = createFakeStore();
  const pass = (doc, schemas) => {
    const settings = clone(doc.settings);
    let changed = false;
    for (const key of Object.keys(settings)) {
      const s = schemas && schemas[key];
      if (!s) continue;
      const r = contract.migrateSettings(s, settings[key]);
      if (!r.ok) return { failed: key };
      if (r.changed) { settings[key] = r.value; changed = true; }
    }
    return { changed, settings };
  };
  const store = Object.assign(Object.create(base), migrate ? {   // 原型链挂着 base：doc getter 与 calls 取的是同一份状态
    get(schemas) {
      const r = base.get();
      if (!r.ok || !schemas) return r;
      const p = pass(r.doc, schemas);
      if (p.failed) return { ok: false, error: "corrupt_config" };
      if (!p.changed) return r;
      const next = clone(r.doc);
      next.settings = p.settings;
      next.revision++;
      return { ok: true, doc: next, migrated: true };
    },
    async migrate(schemas) {
      const r = this.get(schemas);
      if (!r.ok) return r;
      if (!r.migrated) return { ok: true, changed: false, doc: r.doc };
      return base.apply({ protocol: 1, expectedRevision: base.doc.revision,
        candidate: { activeThemeIds: base.doc.activeThemeIds, runtime: base.doc.runtime, settings: r.doc.settings } }, { schemas });
    },
  } : {});
  /* 域内退避按 Date.now() 计：冻结域时钟，断言不依赖真机快慢 */
  const at = Date.now();   // 钉在夹具清单签发的同一时刻（清单有效期按真实 now 生成）
  const Clock = class extends Date { constructor(...a) { if (a.length === 0) super(at); else super(...a); } static now() { return at; } };
  const s = setup({ services: { Date: Clock }, deps: { themeStore: store, themeExec: async (_wc, code, label) => {
    if (String(label).indexOf("zusage-theme-devschema") === 0) {
      warm.push(String(code));
      if (hang) return new Promise((resolve) => pending.push(() => resolve({ ok: true, result: vm.runInNewContext(String(code)) })));   // 隔离世界迟迟不回
      try { return { ok: true, result: vm.runInNewContext(String(code)) }; } catch (e) { return { ok: false, error: "compile_failed" }; }
    }
    scripts.push(String(code));
    return { ok: true, result: "r" };
  } } });
  /* 夹具的 readFileSync 不认编码参数（恒返回 Buffer）；按真实 fs 语义补上 "utf8"。 */
  const readFileSync = s.memfs.readFileSync.bind(s.memfs);
  s.memfs.readFileSync = (p, enc) => (enc === "utf8" ? readFileSync(p).toString("utf8") : readFileSync(p));
  const CFG = "/dev/repo/src/theme-pack/snowtale/01-config.js";
  const configOf = (schema) => "/* worktree config */\nfunction zuSnowSettingsSpec() {\n  return " + JSON.stringify(schema) + ";\n}\n";
  const map = (configSource) => {
    s.memfs.writeFileSync("/dev/repo/src/overlay/05-theme-external.js", "/* ext */\n");
    s.memfs.writeFileSync("/dev/repo/src/theme-pack/snowtale/90-entry.js",
      'var PKG_VERSION = "9.9.9";\nvar S = __raxRequire("snowtale.schema@9.9.9").schema;\n');
    s.memfs.writeFileSync(CFG, configSource);
    s.memfs.setMtime(CFG, s.timers.now + 1000);
    s.memfs.writeFileSync(ASSETS.slice(0, ASSETS.lastIndexOf("/")) + "/dev-local.json", JSON.stringify({ snowtale: "/dev/repo" }));
  };
  const get = () => s.h.request(s.wc, { action: "theme-get", protocol: 1 });
  const load = () => s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  const bootSchema = (boot) => { const i = boot.indexOf('__raxRegister("snowtale.schema@1.0.0",'); return boot.slice(i, boot.indexOf("__raxRegister(", i + 10)); };
  return Object.assign(s, { scripts, warm, map, configOf, get, load, bootSchema, CFG, mstore: store, release: () => pending.splice(0).forEach((fn) => fn()) });
}
const withFields = (extra, defaults) => Object.assign(clone(SCHEMA_OBJ), { fields: Object.assign({}, SCHEMA_OBJ.fields, extra), defaults: Object.assign({}, SCHEMA_OBJ.defaults, defaults) });
const KEYS_21 = ["accumulation", "buddyAutonomy", "buddyPuppy", "density", "flakeSize", "scope", "snowDetail", "weatherScene"];

test("dev-local 连 schema 取源：工作树 schema 比锁新 → 快照设置迁到源码键集（缺键取迁移表哨兵）、引导脚本登记源码 schema、新键可写", async () => {
  const s = devLocalSetup(withFields(SPEC_21, DEF_21));
  await s.install();
  assert.equal(Object.keys((await s.get()).snapshot.settings.snowtale).length, 5, "基线：锁里的 schema 5 键");
  s.map(s.configOf(withFields(SPEC_21, DEF_21)));
  const got = await s.get();
  assert.equal(got.ok, true, JSON.stringify(got));
  const st = got.snapshot.settings.snowtale;
  assert.deepEqual(Object.keys(st).sort(), KEYS_21, "设置迁到源码 schema 的键集");
  assert.equal(st.weatherScene, "legacy", "缺键取迁移表哨兵（旧用户旧行为），不是源码 defaults");
  await s.h.flush(8);
  assert.equal(Object.keys(s.mstore.doc.settings.snowtale).length, 8, "迁移结果经 migrate 落盘");
  const load = await s.load();
  assert.equal(load.ok, true, JSON.stringify(load));
  const boot = s.scripts.at(-1);
  assert.ok(boot.includes("/* ext */"), "入口包换成工作树源");
  assert.ok(boot.includes('var PKG_VERSION = "' + s.mstore.doc.locks.snowtale.version + '";'), "入口版本仍改写为锁版本");
  assert.ok(s.bootSchema(boot).includes('"weatherScene"'), "schema 包登记的是源码 schema");
  const apply = async (patch) => { const cur = (await s.get()).snapshot;   // 每次按最新 revision 发 CAS
    return s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: cur.revision,
      candidate: { activeThemeIds: cur.activeThemeIds, runtime: cur.runtime, settings: Object.assign({}, cur.settings, { snowtale: Object.assign({}, cur.settings.snowtale, patch) }) } }); };
  const good = await apply({ weatherScene: "storm", snowDetail: "rich" });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal((await s.get()).snapshot.settings.snowtale.weatherScene, "storm", "新键的值经源码 schema 校验后落盘");
  const bad = await apply({ weatherScene: "nope" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid_config", "写侧按源码 schema 校验：新键的非法值拒绝");
});

test("dev-local 源码改了下一拍重新取：01-config.js 签名变化后键集随之变化", async () => {
  const s = devLocalSetup();
  await s.install();
  s.map(s.configOf(withFields({ weatherScene: SPEC_21.weatherScene }, { weatherScene: "natural" })));
  assert.deepEqual(Object.keys((await s.get()).snapshot.settings.snowtale).sort(), ["accumulation", "buddyPuppy", "density", "flakeSize", "scope", "weatherScene"]);
  s.memfs.writeFileSync(s.CFG, s.configOf(withFields(SPEC_21, DEF_21)));
  s.memfs.setMtime(s.CFG, s.timers.now + 2000);
  assert.deepEqual(Object.keys((await s.get()).snapshot.settings.snowtale).sort(), KEYS_21, "源码签名变化 → 重新求值并迁移");
  assert.equal(s.warm.length, 2);
});

test("dev-local 源码 schema 的缺键不在迁移表 → 不采用（留锁里的 schema）：文档照读、键集不变、引导脚本用已装 schema 对象", async () => {
  const s = devLocalSetup();
  await s.install();
  s.map(s.configOf(withFields({ brandNew: { type: "boolean" } }, { brandNew: false })));
  const got = await s.get();
  assert.equal(got.ok, true, "不因采用失败的 schema 把存量设置判 corrupt_config");
  assert.equal(Object.keys(got.snapshot.settings.snowtale).length, 5);
  assert.equal((await s.load()).ok, true);
  const reg = s.bootSchema(s.scripts.at(-1));
  assert.ok(!reg.includes("brandNew") && reg.includes('"buddyPuppy"'), "schema 包仍取锁里的已装对象");
});

test("dev-local 源码有错／运行中的 store 没有迁移能力：不采用，文档照读，取不到的签名不随每次请求重试", async () => {
  const broken = devLocalSetup();
  await broken.install();
  broken.map("function zuSnowSettingsSpec() { return {;");
  for (let i = 0; i < 5; i++) assert.equal((await broken.get()).ok, true);
  assert.equal(Object.keys(broken.mstore.doc.settings.snowtale).length, 5);
  assert.equal(broken.warm.length, 1, "取不到的签名 2 s 内不重试");
  const cold = devLocalSetup(null, { migrate: false });
  await cold.install();
  cold.map(cold.configOf(withFields(SPEC_21, DEF_21)));
  const got = await cold.get();
  assert.equal(got.ok, true);
  assert.equal(Object.keys(got.snapshot.settings.snowtale).length, 5, "热换窗口（旧 store 没有 migrate）：设置本来就过不了源码 schema → 留锁里的");
  assert.equal((await cold.load()).ok, true);
  assert.ok(!cold.bootSchema(cold.scripts.at(-1)).includes('"weatherScene"'));
});

test("dev-local 取源往返超时：这次请求照常应答（用锁里的 schema），迟到的成功结果进缓存、下一拍采用", async () => {
  const s = devLocalSetup(withFields(SPEC_21, DEF_21), { hang: true });
  await s.install();
  s.map(s.configOf(withFields(SPEC_21, DEF_21)));
  let settled = false;
  const p = s.get().then((r) => { settled = true; return r; });
  await s.h.flush(8);
  assert.equal(settled, false, "取源没回来之前这次请求等着");
  await s.timers.advance(260);
  const got = await p;
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(Object.keys(got.snapshot.settings.snowtale).length, 5, "250 ms 上限到：这一拍用锁里的 schema 照常应答");
  assert.equal(s.timers.pending("op").length, 0, "上限定时器已撤，不留操作定时器");
  s.release();
  await s.h.flush(8);
  assert.deepEqual(Object.keys((await s.get()).snapshot.settings.snowtale).sort(), KEYS_21, "迟到的成功结果进缓存：下一拍采用");
  assert.equal(s.warm.length, 1);
});

test("dev-local 连 schema 取源：重新应用（试用挂载）的设置也按源码 schema——trial 事件键集＝源码键集", async () => {
  const s = devLocalSetup(withFields(SPEC_21, DEF_21));
  await s.install();
  s.map(s.configOf(withFields(SPEC_21, DEF_21)));
  assert.deepEqual(Object.keys((await s.get()).snapshot.settings.snowtale).sort(), KEYS_21, "先采用并迁移");
  const prep = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: s.mstore.doc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(prep.ok, true, JSON.stringify(prep));
  let trial = null;
  for (let i = 0; i < 600 && !trial; i++) { await s.h.flush(4); trial = s.wc.themeEvents.filter((e) => e.type === "trial" && e.operationId === prep.operationId).pop() || null; }
  assert.ok(trial, "试用事件到达");
  assert.deepEqual(Object.keys(trial.settings).sort(), KEYS_21, "试用挂载的设置键集＝源码 schema（入口包是源码构建，包内按 exact 键集校验）");
  const ready = await s.h.request(s.wc, { action: "theme-ready", protocol: 1, operationId: prep.operationId, token: trial.token });
  for (let i = 0; i < 200; i++) { await s.h.flush(4); if (s.h.inst.api.debugOps().get(prep.operationId).finished) break; }
  assert.equal(ready.ok, true, JSON.stringify(ready));
  assert.equal(s.h.inst.api.debugOps().get(prep.operationId).error, null, "试用不被设置键集打断");
});

test("dev-local 取源脚本对三包真实 01-config.js 都取得合法结构描述（与构建器同口径：只执行 01-config.js、空全局）", () => {
  const root = path.join(__dirname, "..");
  const contract = require("../theme-contract.cjs").zuThemeContract(), parse = require("../theme-json.cjs").parseThemeJson;
  for (const id of ["snowtale", "frostrink", "obsidian"]) {
    const src = fs.readFileSync(path.join(root, "src", "theme-pack", id, "01-config.js"), "utf8");
    const fns = new Set(); let m;
    const re = /function (zu[A-Za-z0-9]*SettingsSpec)\s*\(/g;
    while ((m = re.exec(src))) fns.add(m[1]);
    assert.equal(fns.size, 1, id + "：恰一处 zu*SettingsSpec 声明");
    const code = "(function(){" + src + "\n;return JSON.stringify(" + Array.from(fns)[0] + "());})()";
    assert.ok(contract.validateSchemaAsset(parse(vm.runInNewContext(code, {}), 65536)), id + "：隔离世界求值结果过 validateSchemaAsset");
  }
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
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "revision_conflict");
  assert.deepEqual(JSON.parse(JSON.stringify(reply.snapshot)), doc, "冲突回执携带权威文档");
  const plainFail = setup({ deps: { themeStore: createFakeStore({ fail: { apply: "io_error" } }) } });
  const bad = await plainFail.h.request(plainFail.wc, { action: "theme-apply", protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(bad.error, "io_error");
  assert.equal(bad.snapshot, undefined, "普通失败不带快照");
});

/* ---------- 自动同步（插件发版后把已装主题包更到最新，§8.1／§8.2 增补）：theme-sync／theme-prefetch ---------- */
test("theme-sync：未装主题零网络；同代重复调用 skipped；已装但通道未配置拒且不置位；失败后的自动重试受退避、手动检查清退避", async () => {
  const s = setup();
  const empty = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(empty.ok, true);
  assert.equal(empty.themes.length, 0);
  assert.equal(s.transport.calls.length, 0, "没装过主题就不碰网络");
  const again = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(again.ok && again.themes.length === 0, true, "没装主题：重复调用照常零网络（Theme Engine 3.1 R2 起不占门——同代里后来装了主题，下次调用照常受理）");
  assert.equal(s.transport.calls.length, 0, "两次都没碰网络");
  const off = setup();
  await off.install();   // 先装（通道开着）：装好之后才关通道
  off.h.deps.themeTrust.configured = false;
  const refused = await off.h.request(off.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, "channel_unconfigured");
  const retry = await off.h.request(off.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(retry.error, "channel_unconfigured", "失败不置位：同代内仍可重试");
  /* 并发门：清单响应挂起期间第二窗口一律 skipped；超时失败回滚后同代可重试 */
  const c = setup();
  await c.install();
  const doc = c.store.get().doc;
  const back = await c.h.request(c.wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true, JSON.stringify(back));
  c.transport.push({ timeout: true });   // 清单响应悬挂（request 本体不落定）：race 的单请求总时长超时才生效（pending 挂在读流上，fCat 读循环无时钟保护）
  const first = c.h.request(c.wc, { action: "theme-sync", protocol: 1 });   // 在途（响应挂起）
  const second = await c.h.request(makeWindow(2), { action: "theme-sync", protocol: 1 });
  assert.equal(second.skipped, true, "先占门：并发第二窗口不重复驱动");
  await c.timers.advance(70000);   // 单请求总时长超时 → fail(timeout) 且回滚旗标
  const firstReply = await first;
  assert.equal(firstReply.ok, false);
  assert.equal(firstReply.error, "timeout");
  const good8 = () => c.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 8 }).bytes;
  c.transport.push({ body: good8() });
  const netBefore = c.transport.calls.length;
  const cooled = await c.h.request(c.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(cooled.ok && cooled.skipped && cooled.backoff, true, "Theme Engine 3.1 R2：失败后的退避对每一次自动调用都生效——同代立刻重试不打网络（" + JSON.stringify(cooled) + "）");
  assert.equal(c.transport.calls.length, netBefore, "退避期内零网络");
  /* 手动路径任何一次成功拉取都清掉退避（Theme Engine 3.1 R2 T45）：之后同代内的自动同步即可接续 */
  const chk = await c.h.request(c.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(chk.ok, true, JSON.stringify(chk));
  c.transport.push({ body: good8() });
  const retried = await c.h.request(c.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(retried.ok, true, "手动检查成功清退避：同代内可重试");
  assert.equal(retried.themes.find((t) => t.themeId === "snowtale").latest.version, "1.2.4");
  /* 回放与过期的回滚路径：fail 后旗标回滚，同代内推上正常清单即可接续成功 */
  const rp = setup();
  await rp.install();   // seq 7 清单已落盘
  const replayed = rp.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 7,
    mutate: (obj) => { obj.issuedAt = new Date(Date.now() - 7200e3).toISOString().replace(/\.\d{3}Z$/, "Z"); } });   // 同号不同字节＝回放
  rp.transport.push({ body: replayed.bytes });
  const r1 = await rp.h.request(rp.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "replayed_catalog");
  const cool = async (h, wc, body) => {   // 失败之后的自动调用先受退避（不打网络），手动检查成功清退避后才能接续
    h.transport.push({ body: body() });
    const skipped = await h.h.request(wc, { action: "theme-sync", protocol: 1 });
    assert.equal(skipped.ok && skipped.skipped && skipped.backoff, true, "失败后的退避拦住同代内的自动重试（" + JSON.stringify(skipped) + "）");
    const net = h.transport.calls.length;
    assert.equal(await h.h.request(wc, { action: "theme-check", protocol: 1, themeId: "snowtale" }).then((r) => r.ok), true, "手动检查成功");
    assert.ok(h.transport.calls.length > net, "手动路径绕过冷却，照常联网");
    h.transport.push({ body: body() });
    return h.h.request(wc, { action: "theme-sync", protocol: 1 });
  };
  const r1b = await cool(rp, rp.wc, () => rp.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 8 }).bytes);
  assert.equal(r1b.ok, true, "replayed 回滚：清退避后同代内可接续成功");
  assert.equal(r1b.themes.find((t) => t.themeId === "snowtale").latest.version, "1.2.4");
  const ex = setup();
  await ex.install();
  const stale = ex.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 9,
    issuedAt: new Date(Date.now() - 7200e3).toISOString().replace(/\.\d{3}Z$/, "Z"),
    expiresAt: new Date(Date.now() - 3600e3).toISOString().replace(/\.\d{3}Z$/, "Z") });
  ex.transport.push({ body: stale.bytes });
  const r2 = await ex.h.request(ex.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "expired_catalog");
  const r2b = await cool(ex, ex.wc, () => ex.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 10 }).bytes);
  assert.equal(r2b.ok, true, "expired 回滚：清退避后同代内可接续成功");
  assert.equal(r2b.themes.find((t) => t.themeId === "snowtale").latest.version, "1.2.4");
});

test("theme-sync：装旧版后报新版（活动与非激活同报）；目录下架的主题不带 latest", async () => {
  const s = setup();
  await s.install();   // snowtale 1.0.1 激活
  const doc = s.store.get().doc;
  const back = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true, JSON.stringify(back));
  const v2 = s.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 8 });
  s.transport.push({ body: v2.bytes });
  const r = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const snow = r.themes.find((t) => t.themeId === "snowtale");
  assert.equal(snow.active, false, "切回默认后是非激活已装主题");
  assert.equal(snow.current, "1.0.1");
  assert.equal(snow.latest.version, "1.2.4");
  const repeat = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(repeat.skipped, true);
  /* 下架：seq 9 清单删掉 snowtale 主题条目（新夹具、新域代） */
  const t = setup();
  await t.install();
  const gone = t.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 9,
    mutate: (obj) => { obj.themes = obj.themes.filter((x) => x.id !== "snowtale"); } });
  t.transport.push({ body: gone.bytes });
  const g = await t.h.request(t.wc, { action: "theme-sync", protocol: 1 });
  const gsnow = g.themes.find((x) => x.themeId === "snowtale");
  assert.ok(gsnow, "已装主题仍在列");
  assert.equal(gsnow.latest, null, "目录下架＝不带 latest，渲染端不会动它（照常离线可用）");
  /* hostApi 不符（目录主题条目 hostApi≠1）：同样不带 latest（inst 守卫），渲染端不会空发注定失败的驱动 */
  const u = setup();
  await u.install();
  const bad = u.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 9,
    mutate: (obj) => { obj.themes.find((x) => x.id === "snowtale").hostApi = 2; } });
  u.transport.push({ body: bad.bytes });
  const ur = await u.h.request(u.wc, { action: "theme-sync", protocol: 1 });
  const usnow = ur.themes.find((x) => x.themeId === "snowtale");
  assert.ok(usnow, "已装主题仍在列");
  assert.equal(usnow.latest, null, "hostApi 不符＝不带 latest");
  /* 活动主题分支（cur 取 doc.lock）：装后不切回直接同步，active 与 latest 都按运行中的锁给出 */
  const a = setup();
  await a.install();
  a.transport.push({ body: a.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 8 }).bytes });
  const ar = await a.h.request(a.wc, { action: "theme-sync", protocol: 1 });
  const asnow = ar.themes.find((x) => x.themeId === "snowtale");
  assert.equal(asnow.active, true, "激活中的主题 active 标记为真");
  assert.equal(asnow.current, "1.0.1");
  assert.equal(asnow.latest.version, "1.2.4", "活动主题同样报可更新");
});

async function switchBackToNative(s) {   // 装好 snowtale 后切回默认：造「已装非激活」现场，返回切回后的 revision
  const doc = s.store.get().doc;
  const back = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: doc.revision,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true, JSON.stringify(back));
  return back.snapshot.revision;
}
function pushNewCatalog(s, seq, mutate) {   // 新清单落盘（theme-sync accept 的同款语义：sequence 更大即被接受）
  const v2 = s.fx.buildCatalog(Object.assign({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: seq }, mutate ? { mutate } : {}));
  s.transport.push({ body: v2.bytes });
  return v2;
}
async function settleOp(s, operationId) {
  let op = s.h.inst.api.debugOps().get(operationId);
  for (let i = 0; i < 400 && !(op && op.finished); i++) { await s.h.flush(4); if (i % 8 === 7) await s.timers.advance(2000); op = s.h.inst.api.debugOps().get(operationId); }   // 网络类失败走 RETRY 退避：虚拟时钟要推进
  assert.ok(op && op.finished, "操作未落定");
  return op;
}

test("theme-prefetch：非激活已装主题落新锁与字节即止——不试用不提交、文档不动；下次应用即新版", async () => {
  const s = setup();
  await s.install();
  const rev = await switchBackToNative(s);
  const v2 = pushNewCatalog(s, 8);
  const synced = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  const snow = synced.themes.find((t) => t.themeId === "snowtale");
  assert.equal(snow.active, false);
  assert.ok(snow.latest, JSON.stringify(snow));
  for (const key of ["fx@1.1.0", "snowtale@1.2.4", "fixture.rain@1.0.1"]) {   // 盘上已有 pixi@8.23.0 与 snowtale.schema@1.0.0
    const asset = v2.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: v2.compressed.get(key) });
  }
  const pf = await s.h.request(s.wc, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: rev });
  assert.equal(pf.ok, true, JSON.stringify(pf));
  const commitsBefore = s.store.calls.commit;
  const op = await settleOp(s, pf.operationId);
  assert.equal(op.error, null, JSON.stringify(op.error));
  assert.equal(op.detail && op.detail.prefetched, true, "终态带 prefetched");
  assert.ok(!s.wc.themeEvents.some((e) => e.type === "trial" && e.operationId === pf.operationId), "不试运行（trial 是窗口内交付，预取没有语义；install 自带的 trial 不算）");
  assert.equal(s.store.calls.commit, commitsBefore, "不提交（提交＝应用，绝不静默切换活动主题）");
  const doc = s.store.get().doc;
  assert.equal(doc.revision, rev, "文档零改动");
  assert.deepEqual(doc.activeThemeIds, []);
  assert.deepEqual(doc.locks, {});
  const load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  assert.equal(load.version, "1.2.4", "下次应用取该主题最高序号锁＝预取的新版（试运行照常兜底）");
});

test("theme-prefetch：下载失败即 failed——盘上旧锁保留，下次 load 仍是旧版；revision 冲突在操作内报", async () => {
  const s = setup();
  await s.install();
  const rev = await switchBackToNative(s);
  pushNewCatalog(s, 8);
  await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  const pf = await s.h.request(s.wc, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: rev });
  assert.equal(pf.ok, true);
  const op = await settleOp(s, pf.operationId);
  assert.equal(op.error, "not_found", "资产未提供（404）→ 失败；锁未落盘");
  const load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true);
  assert.equal(load.version, "1.0.1", "失败不落新锁：盘上还是旧版");
  const badRev = await s.h.request(s.wc, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: 99 });
  assert.equal(badRev.ok, true, "revision 冲突受理照常（与其他意图同口径：冲突在操作内报）");
  const badOp = await settleOp(s, badRev.operationId);
  assert.equal(badOp.error, "revision_conflict");
});

test("theme-prefetch：同窗口在途互斥（busy）；可被 theme-cancel 中止", async () => {
  const s = setup();
  await s.install();
  const rev = await switchBackToNative(s);
  const v2 = pushNewCatalog(s, 8);
  await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  for (const key of ["fx@1.1.0", "snowtale@1.2.4"]) {   // 两路下载都挂起：操作稳定在途
    const asset = v2.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), pending: true });
  }
  const pf1 = await s.h.request(s.wc, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: rev });
  assert.equal(pf1.ok, true);
  const pf2 = await s.h.request(s.wc, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: rev });
  assert.equal(pf2.ok, false);
  assert.equal(pf2.error, "busy", "与 prepare 同一口径：同窗口单在途操作");
  const c = await s.h.request(s.wc, { action: "theme-cancel", protocol: 1, operationId: pf1.operationId });
  assert.equal(c.ok, true, JSON.stringify(c));
  const op = await settleOp(s, pf1.operationId);
  assert.equal(op.stage, "cancelled");
});

test("渲染端 zuThemeAutoSync 编排：按操作终态串行、活动主题发 update、非激活/身份不符发 prefetch、busy 直接放弃、skipped 不驱动", async () => {
  const fs2 = require("node:fs"), path2 = require("node:path"), vm = require("node:vm");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs2.readFileSync(path2.join(__dirname, "..", "src", "overlay", "05-theme-client.js"), "utf8"), sandbox, { filename: "05-theme-client.js" });
  const sent = [];
  /* fake client：受理回执带递增 operationId；事件面（onEvent/fire）驱动链的终态等待；failAction 模拟 busy 拒绝。
   * 沙箱无 window：120 s 兜底分支被 typeof 守卫跳过，链纯靠事件放行。 */
  const mkClient = (themes, skipped, activeId, sink, failAction) => { const box = sink || sent, evtSubs = []; return { sent: box,
    snapshot: () => ({ revision: 5, activeThemeIds: [activeId || "snowtale"], locks: { [activeId || "snowtale"]: { themeId: activeId || "snowtale", digest: "d" } } }), lang: () => "zh", tokens: () => ({ scene: {}, color: {} }),
    onEvent(fn) { evtSubs.push(fn); return function () { const i = evtSubs.indexOf(fn); if (i >= 0) evtSubs.splice(i, 1); }; },
    fire(evt) { for (const fn of evtSubs.slice()) fn(evt); },
    request(action, payload, done) { box.push({ action, payload });
      if (action === "theme-sync") done(skipped ? { ok: true, skipped: true } : { ok: true, themes });
      else if (failAction && action === failAction) done({ ok: false, error: "busy" });
      else done({ ok: true, operationId: "op-" + box.length }); } }; };
  const c1 = mkClient([
    { themeId: "snowtale", current: "1.0.1", active: true, latest: { version: "1.2.4", sequence: 8 } },
    { themeId: "fixture.rain", current: "1.0.0", active: false, latest: { version: "1.0.1", sequence: 8 } },
    { themeId: "gone", current: "1.0.0", active: false, latest: null }]);
  sandbox.zuThemeAutoSync(c1);
  assert.deepEqual(sent.map((x) => x.action), ["theme-sync", "theme-prepare"], "第一项受理后停住等终态：域同窗口单在途操作，提前发第二项必 busy");
  assert.equal(sent[1].payload.themeId, "snowtale");
  assert.equal(sent[1].payload.intent, "update", "活动主题走 update 全链（试运行＋提交）");
  assert.equal(sent[1].payload.expectedRevision, 5, "revision 执行时现取");
  assert.equal(sent[1].payload.auto, true, "自动同步链发起的更新带 auto：主进程据此在候选已进退避／被回滚时让路（Theme Engine 3.1 R2）");
  c1.fire({ type: "progress", operationId: "op-2", stage: "done" });
  assert.deepEqual(sent.map((x) => x.action), ["theme-sync", "theme-prepare", "theme-prefetch"], "终态事件放行第二项");
  c1.fire({ type: "progress", operationId: "op-2", stage: "done" });
  assert.equal(sent.length, 3, "同 op 迟到的重复终态不再触发（moved 守卫）：next 不双调");
  assert.equal(sent[2].payload.themeId, "fixture.rain");
  assert.equal(sent[2].payload.intent, undefined, "prefetch 不带 intent（域内固定 update 语义）");
  assert.equal(sent[2].payload.auto, true, "自动同步链的预取也带 auto：网络类失败同样进退避（Theme Engine 3.1 R2 审查修复）");
  /* sync 期间活动主题已被切换：执行时按现取快照定臂，旧活动主题降级为预取（绝不静默切回） */
  const sent2 = [];
  const c2 = mkClient([{ themeId: "snowtale", current: "1.0.1", active: true, latest: { version: "1.2.4", sequence: 8 } }], false, "fixture.rain", sent2);
  sandbox.zuThemeAutoSync(c2);
  assert.deepEqual(sent2.map((x) => x.action), ["theme-sync", "theme-prefetch"], "身份不符：降级预取，不静默切回");
  /* 受理失败（busy）：直接放弃该项，链继续 */
  const sent3 = [];
  sandbox.zuThemeAutoSync(mkClient([
    { themeId: "snowtale", current: "1.0.1", active: true, latest: { version: "1.2.4", sequence: 8 } },
    { themeId: "fixture.rain", current: "1.0.0", active: false, latest: { version: "1.0.1", sequence: 8 } }], false, "snowtale", sent3, "theme-prepare"));
  assert.deepEqual(sent3.map((x) => x.action), ["theme-sync", "theme-prepare", "theme-prefetch"], "busy 拒绝直接放行下一项");
  sandbox.zuThemeAutoSync(mkClient([], true));
  assert.equal(sent.length, 4, "skipped：只发 sync 本身，不驱动后续（主链尾项 prefetch 仍挂着等终态）");
  assert.equal(sent[3].action, "theme-sync");
  sandbox.zuThemeAutoSync(mkClient(null, false));
  assert.equal(sent.length, 5, "sync 失败回执不驱动");
  assert.equal(sent[4].action, "theme-sync");
});

test("SnowFX 4.1 热换安全：运行中的旧 store／contract（没有 migrate／migrateSettings）时，迁移整体不跑、文档原样应答、不抛错", async () => {
  const oldStore = createFakeStore();
  delete oldStore.migrate;                                   /* 旧代 store：启动时被冷层加载、还没有 migrate */
  const oldContract = require("../src/theme-contract.cjs").zuThemeContract();
  delete oldContract.migrateSettings;                        /* 旧代 contract */
  /* 让文档看起来「需要迁移」：若域误判新能力在场，就会去调不存在的 themeStore.migrate → 同步抛错。
   * 桩在 get 时返回 migrated:true 是最坏情况——能力探测必须让它走旧路径、原样应答。 */
  const realGet = oldStore.get.bind(oldStore);
  let getCalls = 0;
  oldStore.get = (...args) => { getCalls++; const got = realGet(...args); if (got && got.ok) got.migrated = true; return got; };
  const s = setup({ deps: { themeStore: oldStore, themeContract: oldContract } });
  const got = await s.h.request(s.wc, { action: "theme-get", protocol: 1 });
  assert.equal(got.ok, true, "theme-get 仍应答（没有因调用不存在的 migrate 而抛错）");
  assert.ok(got.snapshot, "带快照（" + Object.keys(got.snapshot).join(",") + "）");
  const listed = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(listed.ok, true, "theme-list 仍应答");
  for (let i = 0; i < 50; i++) await s.h.flush(4);
  assert.equal(s.h.inst.health().ok, true, "域健康；异步路径上也没有抛错");
  assert.ok(getCalls >= 1, "读路径确实走过 store.get");
});

/* ---------- 自动同步门闩回滚（2026-12-21 真机）：清单同步成功后的更新以错误收场，同代内下次 theme-sync 不得 skipped ---------- */
test("theme-sync：同步成功后自动更新失败（对象校验不过）→ 门闩放开，同代重试不 skipped；用户取消的不放开", async () => {
  const s = setup();
  await s.install();   // snowtale 1.0.1 激活，seq 7 清单已落盘
  const v2 = s.fx.buildCatalog({ versions: { snowtale: "1.2.4", fx: "1.1.0" }, sequence: 8 });
  s.transport.push({ body: v2.bytes });
  const r = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.themes.find((t) => t.themeId === "snowtale").latest.version, "1.2.4");
  assert.equal((await s.h.request(s.wc, { action: "theme-sync", protocol: 1 })).skipped, true, "成功同步之后、更新之前照常占门");

  /* 渲染端 zuThemeAutoSync 随即对活动主题发 update；新版本对象字节不对 → integrity_failed 收场 */
  const doc = s.store.get().doc;
  const asset = v2.obj.packages.find((p) => p.id + "@" + p.version === "snowtale@1.2.4").assetName;
  s.transport.push({ match: (url) => url.endsWith(asset), body: Buffer.alloc(64, 7) });
  const p = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "update",
    expectedRevision: doc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(p.ok, true, JSON.stringify(p));
  for (let i = 0; i < 400; i++) { await s.h.flush(8); if (s.h.inst.api.debugOps().get(p.operationId).finished) break; }
  const op = s.h.inst.api.debugOps().get(p.operationId);
  assert.equal(op.finished, true);
  assert.ok(op.error && op.error !== "cancelled", "更新以真实错误收场：" + op.error);

  /* 门闩已放开：同代再同步不被 skipped（同号同字节清单幂等接受） */
  s.transport.push({ body: v2.bytes });
  const again = await s.h.request(s.wc, { action: "theme-sync", protocol: 1 });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.notEqual(again.skipped, true, "更新失败后同代 theme-sync 必须重跑，不能等到宿主重启");

  /* 用户取消的更新：不放开（下次启动不自动重试） */
  const c = setup();
  await c.install();
  c.transport.push({ body: v2.bytes });
  assert.equal((await c.h.request(c.wc, { action: "theme-sync", protocol: 1 })).ok, true);
  const cdoc = c.store.get().doc;
  const cp = await c.h.request(c.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "update",
    expectedRevision: cdoc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(cp.ok, true, JSON.stringify(cp));
  const cancelled = await c.h.request(c.wc, { action: "theme-cancel", protocol: 1, operationId: cp.operationId });
  for (let i = 0; i < 200; i++) { await c.h.flush(8); if (c.h.inst.api.debugOps().get(cp.operationId).finished) break; }
  const cop = c.h.inst.api.debugOps().get(cp.operationId);
  assert.equal(cop.stage, "cancelled", "取消收场（theme-cancel 回执 " + JSON.stringify(cancelled) + "）");
  assert.equal((await c.h.request(c.wc, { action: "theme-sync", protocol: 1 })).skipped, true, "用户取消不放开门闩");
});

/* ---------- v852 资源中心「主题」页签：theme-diag 只读诊断 ---------- */
/* 回执对象生在域的 vm 域里，跨 realm 不能 deepEqual：按 JSON 文本比（键序即白名单顺序） */
const json = (v) => JSON.stringify(v);
function makeIsoWorld() {
  /* 模拟隔离世界：钩子形状取自 snowtale 的 20-scene-host／13-engine-bridge；夹带的 ai／eventDrops／gl／长串都不该外传 */
  const iso = {
    __raxThemeDiag: Object.assign(() => ({ instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: "running", scene: "ready", sceneReason: null,
      appearance: "dark", dropped: 0, generation: 7, ai: { speedTps: 900 }, eventDrops: { stale: 1 } }), { __zuInstance: "a".repeat(32) }),
    __raxDiag: { stage: "mounted", renderer: "pixi", at: 1700000000000, failures: 0, status: { renderer: "pixi", gl: { renderer: "Apple M2" } } },
  };
  Object.defineProperty(iso, "__raxSceneStats", { get: () => ({ frames: 600, costMs: 0.42, qualityTier: 1, qualityReason: "budget_over_3s", backend: "pixi-webgl2", flakePath: "instanced",
    flakePathFallback: "y".repeat(200), visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160, lights: Infinity,
    grid: [0, 0, 0], debug: null, campfireAt: { x: 10, y: 20 }, logo: "x".repeat(200) }) });
  return iso;
}

test("theme-diag：只读脚本经 themeExec 在发起窗口的隔离世界读一次现成钩子；回执只留白名单标量，零网络零写盘", async () => {
  let seen = null;
  const iso = makeIsoWorld();
  const s = setup({ deps: { themeExec: async (wc, code, label) => {
    seen = { wc, code: String(code), label };
    return { ok: true, result: vm.runInNewContext(String(code), { window: iso, performance: { now: () => 1234.5 } }) };
  } } });
  const r = await s.h.request(s.wc, { action: "theme-diag" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seen.wc, s.wc, "读的是发起窗口的隔离世界");
  assert.equal(seen.label, "zusage-theme-diag");
  assert.ok(!/__raxSnowDebug/.test(seen.code), "纯读：不翻调试开关（它会装 GL 计数器）");
  assert.equal(iso.__raxSceneStats.frames, 600, "读钩子不改被测对象");
  assert.equal(r.diag.t, 1234.5);
  assert.equal(r.diag.instance, "a".repeat(32), "钩子所属实例随回执带上（试用实例会顶掉实载实例的钩子，渲染端要分得清）");
  assert.equal(json(r.diag.theme), json({ instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: "running", scene: "ready", sceneReason: null, appearance: "dark", dropped: 0, generation: 7 }));
  assert.equal(r.diag.scene.frames, 600);
  assert.equal(r.diag.scene.qualityReason, "budget_over_3s");
  assert.equal(r.diag.scene.totalFlakes, 312);
  /* scene 段整段锁（第 2 轮变异复审）：白名单删任一字段（costMs／backend／flakePath／visibleFlakes…）渲染端会静默少显示，零散抽查不红 */
  assert.equal(json(r.diag.scene), json({ frames: 600, costMs: 0.42, qualityTier: 1, qualityReason: "budget_over_3s", backend: "pixi-webgl2", flakePath: "instanced",
    flakePathFallback: "y".repeat(80), visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160, lights: null }));
  assert.equal(r.diag.scene.flakePathFallback, "y".repeat(80), "长字符串截到 80");
  assert.equal(r.diag.scene.lights, null, "非有限数按 null 外传（JSON 里 Infinity 本就落成 null）");
  for (const k of ["grid", "debug", "campfireAt", "logo"]) assert.ok(!(k in r.diag.scene), "scene." + k + " 不在白名单：不外传");
  assert.equal(json(r.diag.last), json({ stage: "mounted", at: 1700000000000, failures: 0 }));
  assert.equal(s.transport.calls.length, 0);
  assert.deepEqual(s.memfs.snapshot(), [], "只读诊断不落任何文件");
});

test("theme-diag 空世界：隔离世界里没有包钩子时三段都是 null（渲染端据此画「包未在窗口内运行」）", async () => {
  const s = setup({ deps: { themeExec: async (_wc, code) => ({ ok: true, result: vm.runInNewContext(String(code), { window: {}, performance: { now: () => 7 } }) }) } });
  const r = await s.h.request(s.wc, { action: "theme-diag" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(json(r.diag), json({ t: 7, instance: null, theme: null, scene: null, last: null }));
});

test("theme-diag 失败面：执行原语失败沿用既有分类；回执不是对象 JSON（含超长）回 diag_failed", async () => {
  for (const [error, want] of [["unsupported_target", "unsupported_host"], ["compile_failed", "integrity_failed"], ["exec_failed", "init_failed"], ["exec_timeout", "window_busy"]]) {   // Theme Engine 3.1 R2：冷层执行超时＝窗口一时没空，是环境问题，不记成版本失败
    const s = setup({ deps: { themeExec: async () => ({ ok: false, error }) } });
    const r = await s.h.request(s.wc, { action: "theme-diag" });
    assert.equal(r.ok, false, error);
    assert.equal(r.error, want, error);
  }
  for (const result of ["null", "not json", JSON.stringify({ t: 1, theme: { note: "x".repeat(17000) } })]) {
    const s = setup({ deps: { themeExec: async () => ({ ok: true, result }) } });
    const r = await s.h.request(s.wc, { action: "theme-diag" });
    assert.equal(r.ok, false, "回执应被拒：" + result.slice(0, 24));
    assert.equal(r.error, "diag_failed");
  }
});

test("theme-diag 同窗口单飞：上一拍没回来时同窗口的重复请求共用一次隔离世界读取，不同窗口各读各的，回来后放行", async () => {
  const resolvers = [], seen = [];
  const s = setup({ deps: { themeExec: (wc) => { seen.push(wc.id); return new Promise((resolve) => { resolvers.push(() => resolve({ ok: true, result: JSON.stringify({ t: 7, theme: null, scene: null, last: null }) })); }); } } });
  const other = makeWindow(2);
  const p1 = s.h.inst.api.handleRequest({ action: "theme-diag", requestId: "a" }, s.wc);
  const p2 = s.h.inst.api.handleRequest({ action: "theme-diag", requestId: "b" }, s.wc);
  const p3 = s.h.inst.api.handleRequest({ action: "theme-diag", requestId: "c" }, other);
  assert.deepEqual(seen, [1, 2], "同窗口两次并发只读一次，另一窗口各自一次");
  assert.equal(resolvers.length, 2);
  resolvers.forEach((release) => release());
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  for (const r of [r1, r2, r3]) { assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.diag.t, 7); }
  assert.deepEqual(s.h.replies.slice(-3).map((x) => x.requestId), ["a", "b", "c"], "三个请求都各自拿到回执");
  const p4 = s.h.inst.api.handleRequest({ action: "theme-diag", requestId: "d" }, s.wc);
  assert.deepEqual(seen, [1, 2, 1], "上一拍回来后放行：新的请求重新读一次");
  resolvers[2]();
  assert.equal((await p4).ok, true);
});

test("渲染端 zuThemeAutoSync（有 window 定时器）：终态早于回执→回执一到就放行；回执后 15 s 查操作表按阶段补判；仍在途则等 120 s 兜底", async () => {
  const fs2 = require("node:fs"), path2 = require("node:path"), vm = require("node:vm");
  const sandbox = {};
  vm.createContext(sandbox);
  /* 可控 window 定时器：只记不跑，用 run(ms) 按延时到点 */
  const timers = new Map(); let tid = 0;
  sandbox.window = { setTimeout(fn, ms) { timers.set(++tid, { fn, ms }); return tid; }, clearTimeout(id) { timers.delete(id); } };
  const run = (ms) => { for (const [id, t] of Array.from(timers)) if (t.ms === ms) { timers.delete(id); t.fn(); } };
  vm.runInContext(fs2.readFileSync(path2.join(__dirname, "..", "src", "overlay", "05-theme-client.js"), "utf8"), sandbox, { filename: "05-theme-client.js" });
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  const themes = [{ themeId: "snowtale", current: "1.0.1", active: true, latest: { version: "1.2.0", sequence: 8 } }, { themeId: "fixture.rain", current: "1.0.0", active: false, latest: { version: "1.0.1", sequence: 8 } }];
  const mkClient = (opts) => { const sent = [], evtSubs = [], issued = []; let n = 0; return { sent,
    snapshot: () => ({ revision: 5, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", digest: "d" } } }), lang: () => "zh", tokens: () => ({ scene: {}, color: {} }),
    onEvent(fn) { evtSubs.push(fn); return function () { const i = evtSubs.indexOf(fn); if (i >= 0) evtSubs.splice(i, 1); }; },
    fire(evt) { for (const fn of evtSubs.slice()) fn(evt); },
    request(action, payload, done) { if (action === "theme-sync") { sent.push({ action, payload }); done({ ok: true, themes }); return; }
      const id = "op-" + (++n); sent.push({ action, payload, id });
      if (action !== "theme-list") issued.push(id);
      if (opts.asyncReceipt && action === "theme-prepare") { setImmediate(() => done({ ok: true, operationId: id })); return; }   // 回执晚于事件到达
      if (action === "theme-list") { done({ ok: true, themes: [], operations: opts.listOps ? opts.listOps(issued[issued.length - 1]) : [] }); return; }   // 查的是在途的那条操作
      done({ ok: true, operationId: id }); } }; };
  /* ① 终态早于回执：秒级完成的操作（已是最新／全缓存预取）——回执一到立即放行下一项，不等 15 s */
  const c1 = mkClient({ asyncReceipt: true });
  sandbox.zuThemeAutoSync(c1);
  assert.deepEqual(c1.sent.map((x) => x.action), ["theme-sync", "theme-prepare"]);
  c1.fire({ type: "progress", operationId: "op-1", stage: "done" });   // 回执还没到，终态先到
  await flush();
  assert.deepEqual(c1.sent.map((x) => x.action), ["theme-sync", "theme-prepare", "theme-prefetch"], "回执到达即放行第一项（不等 15 s）");
  assert.equal([...timers.values()].filter((t) => t.ms === 120000).length, 1, "此刻的定时器是为第二项（预取，在等它自己的终态）起的");
  c1.fire({ type: "progress", operationId: c1.sent[2].id, stage: "done" });
  await flush();
  assert.equal(timers.size, 0, "两项都落定：没有残留定时器");
  /* ② 终态事件丢失：回执后 15 s 查操作表，记录已是终态 → 放行 */
  const c2 = mkClient({ listOps: (id) => [{ operationId: id, stage: "done", cancellable: false }] });
  sandbox.zuThemeAutoSync(c2);
  assert.equal(c2.sent.length, 2, "受理后等终态");
  assert.ok([...timers.values()].some((t) => t.ms === 15000) && [...timers.values()].some((t) => t.ms === 120000), "起了 15 s 补判与 120 s 兜底");
  run(15000);
  await flush();
  assert.deepEqual(c2.sent.map((x) => x.action), ["theme-sync", "theme-prepare", "theme-list", "theme-prefetch"], "补判看到已结束：放行");
  assert.equal([...timers.values()].filter((t) => t.ms === 120000).length, 1, "第一项的兜底随放行清掉，剩的一个是第二项的");
  c2.fire({ type: "progress", operationId: c2.sent[3].id, stage: "done" });
  await flush();
  assert.equal(timers.size, 0, "没有残留定时器");
  /* ③ 15 s 时操作仍在途：不放行；120 s 兜底放行 */
  const c3 = mkClient({ listOps: (id) => [{ operationId: id, stage: "download", received: 1, total: 2, cancellable: true }] });
  sandbox.zuThemeAutoSync(c3);
  run(15000);
  await flush();
  assert.equal(c3.sent.filter((x) => x.action === "theme-prefetch").length, 0, "仍在途：不放行");
  assert.equal([...timers.values()].filter((t) => t.ms === 120000).length, 1, "兜底定时器还在");
  run(120000);
  await flush();
  assert.equal(c3.sent.filter((x) => x.action === "theme-prefetch").length, 1, "兜底放行");
  c3.fire({ type: "progress", operationId: c3.sent[3].id, stage: "done" });
  await flush();
  assert.equal(timers.size, 0, "没有残留定时器");
  /* ④ 已结束记录保留 60 s（仍在表里）不算在途：补判看阶段 */
  const c4 = mkClient({ listOps: (id) => [{ operationId: id, stage: "failed", error: "offline", cancellable: false }] });
  sandbox.zuThemeAutoSync(c4);
  run(15000);
  await flush();
  assert.equal(c4.sent.filter((x) => x.action === "theme-prefetch").length, 1, "失败终态也算结束");
  c4.fire({ type: "progress", operationId: c4.sent[3].id, stage: "done" });
  await flush();
  assert.equal(timers.size, 0, "没有残留定时器");
  /* ⑤ 取消也是终态：补判放行 */
  const c5 = mkClient({ listOps: (id) => [{ operationId: id, stage: "cancelled", cancellable: false }] });
  sandbox.zuThemeAutoSync(c5);
  run(15000);
  await flush();
  assert.equal(c5.sent.filter((x) => x.action === "theme-prefetch").length, 1, "取消终态也算结束");
  c5.fire({ type: "progress", operationId: c5.sent[3].id, stage: "done" });
  await flush();
  assert.equal(timers.size, 0, "没有残留定时器");
});
