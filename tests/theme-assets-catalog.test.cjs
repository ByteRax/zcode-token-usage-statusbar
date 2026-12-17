"use strict";
/* 清单、签名信封与信任根（specs/theme-on-demand.md §4）：验签、全部校验规则、失败不安装不执行、
 * 活动锁不被清单类失败改动（T11、T14）。全部走真实 Ed25519 验签与真域文件。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain } = require("./helpers/theme-fixtures.cjs");

const CATALOG_ENV = "/fixture/home/raxbox-theme/assets/catalog/7.env";
const LOCKS_DIR = "/fixture/home/raxbox-theme/assets/locks";
const objectCalls = (transport) => transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length;

/* 标准夹具：信任根就绪、transport 首个行为 = 指定清单信封（skipCatalog 时由用例自排队列） */
/* 冻结钟：域里 Date.now() 恒为 t；无参 new Date() 也取 t（域只用了这两种）。过期与签发上界按秒比，边界用例不能靠真时钟撞秒。 */
function frozenClock(t) {
  return class FrozenDate extends Date {
    constructor(...a) { super(...(a.length ? a : [t])); }
    static now() { return t; }
  };
}

function setup({ catalogOpts, behaviors = [], skipCatalog = false, now } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog(catalogOpts);
  const transport = createTransport(timers);
  if (!skipCatalog) transport.push({ body: fx.sign(built.bytes) });
  for (const b of behaviors) transport.push(b);
  const store = createFakeStore();
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: fx.trust }, themeStore: store, transport }, services: Object.assign({ fs: memfs, timers }, now === undefined ? {} : { Date: frozenClock(now) }) });
  const wc = makeWindow(1);
  const waitTerminal = async (operationId, { budget = 600 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const waitObjectCalls = async (n, { budget = 600 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      if (objectCalls(transport) >= n) return true;
    }
    throw new Error("object calls did not reach " + n);
  };
  return { h, wc, fx, built, memfs, timers, transport, store, waitTerminal, waitObjectCalls };
}

test("验签通过的清单被接受：信封按序号原子落盘，theme-check 给出 latest", async () => {
  const s = setup();
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, true, "验签与校验全过");
  assert.equal(reply.current, null, "未安装无 current");
  assert.equal(reply.latest.version, "1.0.0");
  assert.equal(JSON.parse(s.memfs.readFileSync(CATALOG_ENV, "utf8")).schema, 1, "信封已落盘");
  assert.deepEqual(s.memfs.readdirSync("/fixture/home/raxbox-theme/assets/catalog"), ["7.env"]);
});

test("篡改清单一个字节 → bad_signature：不安装、不下载（T11）", async () => {
  const s = setup({ skipCatalog: true });
  const bytes = Buffer.from(s.built.bytes);
  bytes[20] ^= 0x01;
  const env = JSON.parse(s.fx.sign(s.built.bytes));
  const forged = JSON.stringify({ schema: 1, keyId: env.keyId, algorithm: "Ed25519", signature: env.signature, catalog: bytes.toString("base64") });
  s.transport.push({ body: forged });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "bad_signature");
  assert.equal(objectCalls(s.transport), 0, "零对象下载");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动配置不变");
  assert.equal(s.memfs.existsSync(LOCKS_DIR), false, "无锁文件");
});

test("换签名（别的密钥签同一清单）→ bad_signature；未知 keyId → unknown_key（T11）", async () => {
  const other = createCatalogFixture({ keyId: "other-key" });
  const s = setup({ skipCatalog: true });
  s.transport.push({ body: other.sign(s.built.bytes, { keyId: s.fx.keyId }) });   // keyId 匹配、密钥不对 → bad_signature
  const r1 = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "bad_signature");
  s.transport.push({ body: other.sign(s.built.bytes, { keyId: "nope" }) });
  const r2 = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "unknown_key");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动锁不变");
});

test("过期清单 → expired_catalog：新安装被拦、活动锁不变（T14）", async () => {
  const s = setup({ catalogOpts: { expiresAt: "2020-01-01T00:00:00Z", issuedAt: "2019-12-01T00:00:00Z" } });
  const reply = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  assert.equal(reply.ok, true, "prepare 受理，网络解析阶段判过期");
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "expired_catalog");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动锁不变（T14）");
  assert.equal(s.memfs.existsSync(LOCKS_DIR), false, "不安装");
});

test("过期边界：now 等于 expiresAt 的那一秒清单仍有效，下一秒才判过期（规格 §5：now > expiresAt）", async () => {
  const at = (ms) => setup({ catalogOpts: { issuedAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-17T12:00:05Z" }, now: ms });
  const same = at(Date.parse("2026-12-17T12:00:05.000Z"));
  const fresh = await same.h.request(same.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(fresh.ok, true, "相等那一秒未过期");
  assert.equal(fresh.latest.version, "1.0.0");
  const next = at(Date.parse("2026-12-17T12:00:06.000Z"));
  const reply = await next.h.request(next.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "expired_catalog", "过一秒判过期");
});

test("签发时间上界：issuedAt 等于 now+5 分钟的同一秒可接受，再晚一秒才 catalog_invalid", async () => {
  const at = async (issuedAt) => {
    const s = setup({ catalogOpts: { issuedAt, expiresAt: "2027-01-16T12:05:00Z" }, now: Date.parse("2026-12-17T12:00:00Z") });
    return s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  };
  assert.equal((await at("2026-12-17T12:05:00Z")).ok, true, "恰好 now + 5 分钟：接受");
  const reply = await at("2026-12-17T12:05:01Z");
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "catalog_invalid", "超过上界一秒：拒绝");
});

test("过期清单落盘后不再被采信：更新意图 → expired_catalog，列表不提示「有更新」，活动锁照常（T14）", async () => {
  /* 2026-12-17 PR #976 审查：过期信封照常落盘（设计如此），但更新意图与 theme-list 此前不复查有效期——缓存清单
   * 过期后仍能从它装新版本。规格 §5：过期只拦新安装（更新也是新安装），已验证锁离线运行不受影响。 */
  const s = setup();
  for (const key of ["pixi@8.23.0", "fx@1.0.0", "snowtale@1.0.0", "snowtale.schema@1.0.0"]) {
    const asset = s.built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built.compressed.get(key) });
  }
  const shape = { scene: {}, color: {} };
  const apply = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: shape });
  let trial = null;
  for (let i = 0; i < 600 && !trial; i++) { await s.h.flush(4); trial = s.wc.themeEvents.find((e) => e.type === "trial"); }
  assert.ok(trial, "试用事件到达");
  const ready = await s.h.request(s.wc, { action: "theme-ready", protocol: 1, operationId: apply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(apply.operationId);
  const installed = s.store.get().doc;
  assert.equal(installed.activeThemeId, "snowtale");
  /* 更高序号、带新版本、但已过期的清单经 theme-check 取回：expired_catalog；信封落盘成为缓存顶层 */
  const stale = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.1" }, expiresAt: "2020-01-01T00:00:00Z", issuedAt: "2019-12-01T00:00:00Z" });
  s.transport.push({ body: s.fx.sign(stale.bytes) });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, false);
  assert.equal(check.error, "expired_catalog");
  assert.deepEqual(s.memfs.readdirSync("/fixture/home/raxbox-theme/assets/catalog"), ["7.env", "8.env"], "过期信封照常落盘");
  const before = objectCalls(s.transport);
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  const card = list.themes.find((x) => x.id === "snowtale");
  assert.equal(card.state, "active");
  assert.equal(card.latest, undefined, "过期清单不产生「有更新」");
  assert.equal(list.catalog.sequence, 8, "目录摘要仍如实报出缓存顶层（含它的有效期）");
  assert.equal(list.catalog.expiresAt, "2020-01-01T00:00:00Z");
  const up = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "update", expectedRevision: installed.revision, lang: "zh", tokens: shape });
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal((await s.waitTerminal(up.operationId)).error, "expired_catalog");
  assert.equal(objectCalls(s.transport), before, "不从过期清单下载");
  assert.equal(s.store.get().doc.lock.version, "1.0.0", "活动锁不变");
  const load = await s.h.request(s.wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: shape });
  assert.equal(load.ok, true, JSON.stringify(load), "已验证锁离线运行不受影响");
});

test("回放：同序号同内容幂等；同序号不同内容、更低序号 → replayed_catalog（T14）", async () => {
  const s = setup();
  await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.ok(s.memfs.existsSync(CATALOG_ENV));
  s.transport.push({ body: s.fx.sign(s.built.bytes) });
  const r1 = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(r1.ok, true, "同序号同摘要幂等：视为已是最新");
  const other = s.fx.buildCatalog({ sequence: 7, mutate: (o) => { o.themes[0].name.zh = "改"; } });
  s.transport.push({ body: s.fx.sign(other.bytes) });
  const r2 = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "replayed_catalog");
  const lower = s.fx.buildCatalog({ sequence: 6 });
  s.transport.push({ body: s.fx.sign(lower.bytes) });
  const r3 = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "replayed_catalog");
  assert.deepEqual(s.memfs.readdirSync("/fixture/home/raxbox-theme/assets/catalog"), ["7.env"], "不落盘新信封");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动锁不变");
});

test("依赖环 → catalog_invalid（T14）", async () => {
  const s = setup({ catalogOpts: { mutate: (o) => {
    o.packages.find((p) => p.id === "fx").deps = ["pixi@8.23.0", "snowtale@1.0.0"];
  } } });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "catalog_invalid");
  assert.equal(s.memfs.existsSync("/fixture/home/raxbox-theme/assets/catalog"), false, "结构错误整份拒绝不落盘");
});

test("缺包（依赖指向不存在的包）→ catalog_invalid（T14）", async () => {
  const s = setup({ catalogOpts: { mutate: (o) => { o.packages = o.packages.filter((p) => p.id !== "fx"); } } });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "catalog_invalid");
});

test("歧义：同一主题闭包内同一包 id 两个版本 → catalog_invalid（T14）", async () => {
  const s = setup({ catalogOpts: { mutate: (o) => {
    o.themes.find((t) => t.id === "fixture.rain").packages = ["pixi@8.23.0", "pixi@8.24.0", "fx@1.0.0", "fixture.rain@1.0.0"];
    o.packages.find((p) => p.id === "fx").deps = ["pixi@8.23.0", "pixi@8.24.0"];
    const dup = JSON.parse(JSON.stringify(o.packages.find((p) => p.id === "pixi")));
    dup.version = "8.24.0";
    dup.deps = [];
    o.packages.push(dup);
  } } });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "fixture.rain" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "catalog_invalid");
});

test("同版本不同内容 → version_conflict 整份拒绝（T14）", async () => {
  const s = setup();
  await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  /* 同一信任根签的更高序号清单：pixi@8.23.0 换了内容（rawSha256 变化） */
  const rebuilt = s.fx.buildCatalog({ sequence: 8, mutate: (o) => {
    const pixi = o.packages.find((p) => p.id === "pixi");
    pixi.rawSha256 = "aa".repeat(32);
    pixi.assetName = "aa".repeat(32) + ".br";
  } });
  s.transport.push({ body: s.fx.sign(rebuilt.bytes) });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "version_conflict");
  assert.deepEqual(s.memfs.readdirSync("/fixture/home/raxbox-theme/assets/catalog"), ["7.env"], "冲突清单不落盘");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动锁不变");
});

test("hostApi 不匹配只拦该主题（unsupported_host_api），另一主题照常可装（T11/T14）", async () => {
  const s = setup({ catalogOpts: { mutate: (o) => { o.themes.find((t) => t.id === "snowtale").hostApi = 2; } } });
  const bad = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  assert.equal(bad.ok, true, "prepare 受理，错误在操作终态给出");
  const badOp = await s.waitTerminal(bad.operationId);
  assert.equal(badOp.error, "unsupported_host_api");
  assert.equal(objectCalls(s.transport), 0, "坏主题零下载");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native");
  s.transport.push({ body: s.fx.sign(s.built.bytes) });   // 未安装主题的 apply 重新取清单（同序号同摘要幂等）
  for (const key of ["pixi@8.23.0", "fx@1.0.0", "fixture.rain@1.0.0"]) s.transport.push({ body: s.built.compressed.get(key) });
  const good = await s.h.request(s.wc, { action: "theme-prepare", protocol: 1, themeId: "fixture.rain", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  assert.equal(good.ok, true);
  await s.waitObjectCalls(3, "好主题下载推进（不被坏主题拖累）");
  await s.h.request(s.wc, { action: "theme-cancel", protocol: 1, operationId: good.operationId });
});

test("格式不支持 → 该主题 unsupported_format（T14）", async () => {
  const s = setup({ catalogOpts: { mutate: (o) => { o.packages.find((p) => p.id === "fx").format = "wasm"; } } });
  const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "unsupported_format");
  assert.equal(s.store.get().doc.activeThemeId, "builtin.native", "活动锁不变");
  assert.equal(s.memfs.existsSync(LOCKS_DIR), false);
});

test("assetName 重复/错位、主题或包重复、摘要非 64 位十六进制 → catalog_invalid", async () => {
  const mutations = [
    ["assetName 摘要错位", (o) => { o.packages.find((p) => p.id === "fx").assetName = "zz".repeat(32) + ".br"; }],
    ["assetName 压缩后缀不符", (o) => { o.packages.find((p) => p.id === "fx").assetName = o.packages.find((p) => p.id === "fx").rawSha256 + ".gz"; }],
    ["assetName 重复", (o) => { o.packages.find((p) => p.id === "fx").assetName = o.packages.find((p) => p.id === "pixi").assetName; }],
    ["主题 id 重复", (o) => { o.themes.push(JSON.parse(JSON.stringify(o.themes[0]))); }],
    ["包 id@version 重复", (o) => { o.packages.push(JSON.parse(JSON.stringify(o.packages[0]))); }],
    ["摘要非十六进制", (o) => { o.packages.find((p) => p.id === "fx").rawSha256 = "g".repeat(64); }],
    ["字节数非正整数", (o) => { o.packages.find((p) => p.id === "fx").rawBytes = 0; }],
    ["压缩上限超出", (o) => { o.packages.find((p) => p.id === "fx").compressedBytes = 9 * 1024 * 1024; }],
  ];
  for (const [name, mutate] of mutations) {
    const s = setup({ catalogOpts: { mutate } });
    const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
    assert.equal(reply.ok, false, name);
    assert.equal(reply.error, "catalog_invalid", name);
  }
});

test("入口不在 packages、闭包与 packages 不相等 → catalog_invalid", async () => {
  const mutations = [
    ["入口缺失", (o) => { o.themes.find((t) => t.id === "snowtale").entry = "ghost@1.0.0"; }],
    ["packages 少列", (o) => { o.themes.find((t) => t.id === "snowtale").packages = ["pixi@8.23.0"]; }],
    ["packages 多列", (o) => { o.themes.find((t) => t.id === "snowtale").packages.push("fixture.rain@1.0.0"); }],
  ];
  for (const [name, mutate] of mutations) {
    const s = setup({ catalogOpts: { mutate } });
    const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
    assert.equal(reply.ok, false, name);
    assert.equal(reply.error, "catalog_invalid", name);
  }
});

test("清单结构坏：schema/channel/sequence/时间不合法 → catalog_invalid", async () => {
  const mutations = [
    ["schema 错", (o) => { o.schema = 2; }],
    ["channel 错", (o) => { o.channel = "beta"; }],
    ["sequence 0", (o) => { o.sequence = 0; }],
    ["sequence 非整数", (o) => { o.sequence = 1.5; }],
    ["时间格式错", (o) => { o.issuedAt = "2026/12/17 00:00:00"; }],
    ["expires <= issued", (o) => { o.expiresAt = o.issuedAt; }],
    ["签发时间在未来 10 分钟外", (o) => { o.issuedAt = "2126-12-17T00:00:00Z"; }],
  ];
  for (const [name, mutate] of mutations) {
    const s = setup({ catalogOpts: { mutate } });
    const reply = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
    assert.equal(reply.ok, false, name);
    assert.equal(reply.error, "catalog_invalid", name);
  }
});

test("解析层防复用：重复键、__proto__ 键、尾随数据 → catalog_invalid", async () => {
  for (const patch of [
    ["重复键", (bytes) => Buffer.from(JSON.stringify(JSON.parse(String(bytes))).replace(/"sequence":7/, '"sequence":7,"sequence":8'))],
    ["原型键", (bytes) => Buffer.from(String(bytes).replace(/"schema":1/, '"schema":1,"__proto":{}'))],
    ["尾随数据", (bytes) => Buffer.concat([bytes, Buffer.from(" {}")])],
  ]) {
    const fx = createCatalogFixture();
    const built = fx.buildCatalog();
    const bad = patch[1](built.bytes);
    const timers = createTimers();
    const transport = createTransport(timers);
    transport.push({ body: fx.sign(bad) });
    const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: fx.trust }, transport }, services: { fs: createMemFs(timers), timers } });
    const reply = await h.request(makeWindow(1), { action: "theme-check", protocol: 1, themeId: "snowtale" });
    assert.equal(reply.ok, false, patch[0]);
    assert.equal(reply.error, "catalog_invalid", patch[0]);
  }
});
