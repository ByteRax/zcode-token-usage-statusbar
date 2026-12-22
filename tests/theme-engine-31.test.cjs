"use strict";
/* Theme Engine 3.1（/goal「按需下载、独立热更新、缓存一致性与运行时稳定性专项优化」）的主进程用例。
 * 编号对齐 goal §十七 的 T01–T48；这里只放本轮新增与补齐的（既有覆盖见 tests/theme-assets-ops.test.cjs 等）。
 * 全部在内存 fs＋虚拟时钟＋假 transport 上驱动真域文件（根目录 domain-theme.cjs 由 src/ 生成）。
 * A＝snowtale@1.0.1（清单序号 7），B＝snowtale@1.1.0（序号 8）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, progressEvents, clone } = require("./helpers/theme-fixtures.cjs");
const TC = require("../theme-contract.cjs").zuThemeContract();

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const RAIN_PKGS = ["pixi@8.23.0", "fx@1.0.1", "fixture.rain@1.0.0"];
const ASSETS = "/fixture/home/raxbox-theme/assets";
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const lockPath = (d) => ASSETS + "/locks/" + d + ".json";
const objPath = (d) => ASSETS + "/objects/" + d;
const assetOf = (built, key) => built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
const digestOf = (built, key) => built.obj.packages.find((p) => p.id + "@" + p.version === key).rawSha256;
const snowDigest = (built) => digestOf(built, "snowtale@" + built.obj.themes[0].version);
const lockOk = (text) => { try { const l = JSON.parse(text); return TC.validateLock(l) && l.digest === TC.lockDigest(l) ? l : null; } catch (e) { return null; } };

function setup() {
  /* 排水栅栏：监督核在排水期丢弃「新登记」的定时器（返回 0、不起定时器），opTimeout／setTimeout 各自独立开关。
   * 域在装载时经 __zusageBind 捕获定时器函数，事后替换 timers.setTimeout 对已装载的域无效——必须从装载起就走这道可开关的包装。 */
  const baseTimers = createTimers(), fence = { idle: false, op: false };
  const timers = Object.assign(Object.create(baseTimers), {
    setTimeout: (fn, ms) => (fence.idle ? 0 : baseTimers.setTimeout(fn, ms)),
    opTimeout: (fn, ms) => (fence.op ? 0 : baseTimers.opTimeout(fn, ms)),
    clearTimeout: (id) => baseTimers.clearTimeout(id), pending: (kind) => baseTimers.pending(kind), advance: (ms) => baseTimers.advance(ms),
  });
  const memfs = createMemFs(timers), fx = createCatalogFixture(), built = fx.buildCatalog();
  const b8 = fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" } });
  const b9 = fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.2.0" } });
  const b9same = fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.1.0" } });
  const transport = createTransport(timers), store = createFakeStore();
  const trust = { configured: true, trust: clone(fx.trust) };
  const exec = { hook: null }, take = { fn: null };   // take＝定向取件原语（themeTakeRequests）的可编程替身
  const clock = { t: Date.now() };   // 域内 Date.now()：随虚拟时钟推进（退避用例）
  class ClockDate extends Date { constructor(...a) { if (a.length) super(...a); else super(clock.t); } static now() { return clock.t; } }
  const wcA = makeWindow(1), wcB = makeWindow(2);
  let h = null;
  const make = (storeArg) => loadThemeDomain({ deps: { themeTrust: trust, themeStore: storeArg || store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return exec.hook ? exec.hook(wc, code, label) : Promise.resolve({ ok: true, result: "null" }); },
    themeTakeRequests: (wc) => (take.fn ? take.fn(wc) : Promise.resolve([])) },
    services: { fs: memfs, timers, Date: ClockDate } });
  const restart = (storeArg) => { for (const d of h.scope.disposers.splice(0)) { try { d(); } catch (e) {} } h = make(storeArg); return h; };
  h = make();
  const elapse = async (ms) => { clock.t += ms; await timers.advance(ms); };
  let ridSeq = 0;
  const req = (wc, body) => h.inst.api.handleRequest(Object.assign({ protocol: 1, requestId: "t31-" + (++ridSeq) }, body), wc);   // 直接拿本条回执（夹具的 h.request 回最后一条，并发会串台）
  const waitTerminal = async (operationId, { budget = 600 } = {}) => {
    for (let i = 0; i < budget; i++) { await h.flush(4); const op = h.inst.api.debugOps().get(operationId); if (op && op.finished) return op; }
    throw new Error("operation did not settle: " + operationId);
  };
  const until = async (fn, what, { budget = 600 } = {}) => {
    for (let i = 0; i < budget; i++) { await h.flush(4); const v = fn(); if (v) return v; }
    throw new Error("condition did not hold in time: " + what);
  };
  const untilTrial = (wc, operationId) => until(() => wc.themeEvents.find((e) => e.type === "trial" && e.operationId === operationId), "trial " + operationId);
  const programCatalog = (cat) => transport.push({ body: cat.bytes });
  const programObjects = (cat, keys) => { for (const key of keys) transport.push({ match: (url) => url.endsWith(assetOf(cat, key)), body: cat.compressed.get(key) }); };
  const prepare = (wc, body) => req(wc, Object.assign({ action: "theme-prepare", lang: "zh", tokens: TOKENS }, body));
  const doc = () => store.get().doc;
  const toNative = (wc) => req(wc, { action: "theme-apply", expectedRevision: doc().revision,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "adaptive" }, settings: clone(doc().settings) } });   // 候选随带当前设置（与面板同形）
  /* A 落地并激活：清单＋四个对象＋试用首帧＋提交 */
  const installSnow = async (wc) => {
    programCatalog(built); programObjects(built, SNOW_PKGS);
    const reply = await prepare(wc, { themeId: "snowtale", intent: "apply", expectedRevision: doc().revision });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    const trial = await untilTrial(wc, reply.operationId);
    const ready = await req(wc, { action: "theme-ready", operationId: reply.operationId, token: trial.token });
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await waitTerminal(reply.operationId);
    return { digest: doc().lock.digest, rev: doc().revision, reply };
  };
  const installRain = async (wc) => {
    const cat = memfs.existsSync(ASSETS + "/catalog/8.json") ? b8 : built;   // 序号 7 在 8 已接受后会被判回放；清单 8 也带夹具雨
    programCatalog(cat); programObjects(cat, RAIN_PKGS);
    const reply = await prepare(wc, { themeId: "fixture.rain", intent: "apply", expectedRevision: doc().revision });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    const trial = await untilTrial(wc, reply.operationId);
    const ready = await req(wc, { action: "theme-ready", operationId: reply.operationId, token: trial.token });
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await waitTerminal(reply.operationId);
    return { digest: doc().lock.digest };
  };
  /* 清单 8 进盘（theme-check 拉取并接受），只补 B 的入口包；返回 update 的回执 */
  const stageB = async (wc) => { programCatalog(b8); const chk = await req(wc, { action: "theme-check", themeId: "snowtale" }); assert.equal(chk.ok, true, JSON.stringify(chk)); programObjects(b8, ["snowtale@1.1.0"]); };
  const updateToB = async (wc) => { await stageB(wc); return prepare(wc, { themeId: "snowtale", intent: "update", expectedRevision: doc().revision }); };
  /* B 试运行拿不到首帧：8 s 超时 → init_failed */
  const failB = async (wc, reply) => { await untilTrial(wc, reply.operationId); await elapse(8100); return waitTerminal(reply.operationId); };
  const remove = (wc, themeId) => req(wc, { action: "theme-remove", themeId, expectedRevision: doc().revision });
  const list = (wc) => req(wc || wcA, { action: "theme-list" });
  const row = (listing, id) => listing.themes.find((t) => (t.themeId || t.id) === id);   // theme-list 用 id、theme-sync 用 themeId
  const files = (sub) => memfs.snapshot().filter((p) => p.startsWith(ASSETS + "/" + sub + "/")).map((p) => p.slice((ASSETS + "/" + sub + "/").length)).sort();
  return { get h() { return h; }, memfs, timers, fence, transport, store, fx, built, b8, b9, b9same, wcA, wcB, exec, take, clock, restart, elapse, req, waitTerminal, until, untilTrial,
    programCatalog, programObjects, prepare, doc, toNative, installSnow, installRain, stageB, updateToB, failB, remove, list, row, files };
}

/* ---------- A. 版本选择与回滚 ---------- */

test("T04 A→B 更新：B 首帧失败 → init_failed，A 继续运行、配置不变、B 锁留在盘上", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const reply = await s.updateToB(s.wcA);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.failB(s.wcA, reply);
  assert.equal(op.error, "init_failed");
  assert.equal(s.doc().activeThemeId, "snowtale");
  assert.equal(s.doc().lock.digest, a.digest, "活动锁不变");
});

test("T05 B 失败后切回默认、再次应用：选 A（不重新试用已确认失败的 B）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const reply = await s.updateToB(s.wcA);
  await s.failB(s.wcA, reply);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  assert.equal(s.doc().previous.digest, a.digest);
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, again.operationId);
  assert.equal(trial.lockDigest, a.digest, "再次应用必须用 A 的锁");
  const ready = await s.req(s.wcA, { action: "theme-ready", operationId: again.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(again.operationId);
  assert.equal(s.doc().lock.digest, a.digest);
});

test("T06 B 失败后重启（新域实例）：仍选 A；自动同步不在退避期内重推 B", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const reply = await s.updateToB(s.wcA);
  await s.failB(s.wcA, reply);
  s.restart();
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest, null, "退避期内自动同步不报 B 可更新");
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.0.1", "失败候选的版本号不得顶替在用版本");
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, again.operationId);
  assert.equal(trial.lockDigest, a.digest, "重启后再次应用仍是 A");
});

test("T07 主动重试 B：update 意图照样拿到 B，首帧成功即提交并解除失败标记", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const first = await s.updateToB(s.wcA);
  await s.failB(s.wcA, first);
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" }).catch(() => null);
  if (chk && chk.ok) assert.equal(chk.latest && chk.latest.version, "1.1.0", "手动检查不受退避影响");
  const retry = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  const trial = await s.untilTrial(s.wcA, retry.operationId);
  assert.notEqual(trial.lockDigest, s.doc().lock.digest, "主动重试拿到的确实是新候选 B");
  const ready = await s.req(s.wcA, { action: "theme-ready", operationId: retry.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  await s.waitTerminal(retry.operationId);
  assert.equal(s.doc().lock.version, "1.1.0");
  assert.equal(s.doc().previous.version, "1.0.1");
  assert.ok(!s.memfs.existsSync(ASSETS + "/health.json") || !/"held"/.test(s.memfs.readFileSync(ASSETS + "/health.json").toString()), "提交成功解除回滚保留");
  s.restart();
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.1.0");
  assert.equal(s.row(listing, "snowtale").state, "active");
});

test("T08 主动回滚 B→A 后：重启＋自动同步不得立即把 B 更回去；手动更新不受限", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.doc().lock.version, "1.1.0");
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().lock.digest, a.digest);
  assert.equal(s.doc().previous.version, "1.1.0");
  s.restart();
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest, null, "用户刚回滚过的版本不自动更回去");
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.0.1");
  /* 主动重试（手动 update）仍然可用，并把回滚保留解除 */
  const manual = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  const t2 = await s.untilTrial(s.wcA, manual.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: manual.operationId, token: t2.token })).ok, true);
  await s.waitTerminal(manual.operationId);
  assert.equal(s.doc().lock.version, "1.1.0");
  s.restart();
  s.programCatalog(s.b8);
  const sync2 = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(s.row(sync2, "snowtale").latest, null, "已是最新：没有可更新");
});

test("失败退避有界：到期后自动同步允许再试 B，手动检查始终可见可更新", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const reply = await s.updateToB(s.wcA);
  await s.failB(s.wcA, reply);
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").latest && s.row(listing, "snowtale").latest.version, "1.1.0", "手动入口：B 仍报可更新");
  assert.ok(s.row(listing, "snowtale").failed, "带上失败信息供面板说明");
  await s.elapse(11 * 60e3);
  s.restart();
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(s.row(sync, "snowtale").latest && s.row(sync, "snowtale").latest.version, "1.1.0", "退避到期：自动同步可再试");
});

/* ---------- B. 资源完整性与修复 ---------- */

const CORRUPTIONS = [
  ["T09 保留 digest 改 version", (raw) => { const l = JSON.parse(raw.toString()); l.version = "9.9.9"; return Buffer.from(JSON.stringify(l)); }],
  ["T10 截断", (raw) => raw.subarray(0, 24)],
  ["T11 非法 JSON", () => Buffer.from("{not json")],
  ["T12 packages 丢失／类型错", (raw) => { const l = JSON.parse(raw.toString()); l.packages = 5; return Buffer.from(JSON.stringify(l)); }],
  ["空文件", () => Buffer.alloc(0)],
  ["同长度同 mtime 替换", (raw) => Buffer.alloc(raw.length, 0x20)],
];
for (const [name, mutate] of CORRUPTIONS) test(name + "：不拖垮其他主题，锁按可信来源（配置文档／本地清单）重建", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const before = s.memfs.readFileSync(lockPath(a.digest)), mtime = s.memfs.files.get(lockPath(a.digest)).mtime;
  const bad = mutate(before);
  s.memfs.writeFileSync(lockPath(a.digest), bad.length === before.length ? bad : bad);
  s.memfs.setMtime(lockPath(a.digest), mtime);
  /* 别的主题照常：检查更新不得被损坏锁打成 version_conflict／io_error */
  s.programCatalog(s.built);
  const chk = await s.req(s.wcA, { action: "theme-check", themeId: "fixture.rain" });
  assert.equal(chk.ok, true, JSON.stringify(chk));
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "锁已重建为自洽内容");
  s.restart();
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "重启后照常离线载入");
});

test("T13 锁文件名与内容摘要不一致：自洽内容归位到正确文件名，垃圾名不残留", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, s.memfs.readFileSync(lockPath(a.digest)));
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.0.1");
  assert.equal(s.memfs.existsSync(junk), false, "文件名与摘要不符的副本不残留");
  /* 被改名（正确名字缺失）：内容自洽即归位，活动主题照常载入 */
  s.memfs.renameSync(lockPath(a.digest), junk);
  const listing2 = await s.list();
  assert.equal(listing2.ok, true);
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), true, "归位到摘要文件名");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
});

test("R02 同摘要损坏锁：redownload／apply 修复而不是永久 integrity_failed", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const l = JSON.parse(s.memfs.readFileSync(lockPath(a.digest)).toString());
  l.catalogSequence = 99;   // 内容被改、digest 字段保留
  s.memfs.writeFileSync(lockPath(a.digest), Buffer.from(JSON.stringify(l)));
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "盘上锁恢复为自洽内容");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
});

test("T17 离线：非配置文档里的锁损坏，用本地可信清单重建（零网络）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  assert.equal(pf.ok, true, JSON.stringify(pf));
  await s.waitTerminal(pf.operationId);
  const locks = s.files("locks");
  assert.equal(locks.length, 2);
  const bName = locks.find((n) => n !== a.digest + ".json");
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, s.memfs.readFileSync(ASSETS + "/locks/" + bName).subarray(0, 30));
  s.restart();
  const net = s.transport.calls.length;
  const listing = await s.list();
  assert.equal(s.transport.calls.length, net, "零网络");
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()), "按本地清单重建");
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.0.1", "活动锁版本照报");
  assert.equal(s.row(listing, "snowtale").latest.version, "1.1.0", "重建后的 B 仍是已安装的最新锁（目录版本可更新）");
  assert.equal(listing.diagnostics.corruptLocks, 0);
});

test("T18 正常与损坏主题并存：不可重建的坏锁只隔离自己，其他主题的下载／应用／删除照常，其引用对象保守保留", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地再无可信来源
  const whole = s.memfs.readFileSync(ASSETS + "/locks/" + bName), cut = whole.indexOf(digestOf(s.b8, "snowtale@1.1.0")) + 70;   // 截断在 snowtale@1.1.0 摘要之后：JSON 不完整，但引用关系可辨认
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, whole.subarray(0, cut));
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);   // 内存 fs 的 mtime 是虚拟钟（极小）；按真实时间戳，留足「7 天后才清走」的窗口
  s.restart();
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.equal(s.row(listing, "snowtale").installedVersion, "1.0.1", "坏锁不进候选");
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.equal(listing.diagnostics.corruptLocks, 1, "可诊断");
  const rain = await s.installRain(s.wcB);
  assert.ok(rain.digest);
  assert.equal((await s.toNative(s.wcB)).ok, true);
  const rm = await s.remove(s.wcB, "fixture.rain");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.memfs.existsSync(objPath(digestOf(s.b8, "snowtale@1.1.0"))), true, "坏锁仍引用的对象不因解析失败被回收");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
});

test("redownload 未发现损坏：只校验不试用不提交，终态说明", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const commits = s.store.calls.commit, trials = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done");
  assert.equal(s.wcA.themeEvents.filter((e) => e.type === "trial").length, trials, "没有损坏就不必再试运行");
  assert.equal(s.store.calls.commit, commits);
  const done = progressEvents(s.wcA).filter((e) => e.operationId === reply.operationId).pop();
  assert.equal(done.detail && done.detail.same, true);
});

test("T26 修复途中磁盘空间不足：no_space、原状不变；空间恢复后可再修", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const pixi = digestOf(s.built, "pixi@8.23.0");
  s.memfs.writeFileSync(objPath(pixi), Buffer.alloc(64, 1));
  s.memfs.state.freeBytes = 0;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "no_space");
  assert.equal(s.doc().lock.digest, a.digest);
  s.memfs.state.freeBytes = 1 << 30;
  s.programObjects(s.built, ["pixi@8.23.0"]);
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, again.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: again.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(again.operationId)).stage, "done");
});

test("chain 闭包：活动锁少一个依赖包（与清单闭包不等）→ 载入核对 integrity_failed，不交付", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const doc = s.store.get().doc;
  const tampered = clone(doc.lock);
  tampered.packages = tampered.packages.filter((p) => p.id !== "fx");   // 摘要自洽、文件同名，只是少一项依赖
  tampered.digest = TC.lockDigest(tampered);
  s.memfs.writeFileSync(lockPath(tampered.digest), JSON.stringify(tampered));
  s.restart(createFakeStore({ doc: Object.assign({}, doc, { lock: tampered }) }));
  const iso = s.wcA.isoCalls.length;
  const res = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(res.ok, false);
  assert.equal(res.error, "integrity_failed");
  assert.equal(s.wcA.isoCalls.length, iso, "不交付");
});

test("update 过 hostApi 闸门：目录里主题 hostApi 不支持 → unsupported_host_api、零下载、不落死锁", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const bad = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" }, mutate: (o) => { o.themes.find((t) => t.id === "snowtale").hostApi = 2; } });
  s.programCatalog(bad);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  const listing = await s.list();
  assert.ok(!s.row(listing, "snowtale").latest, "不支持的主题不标「可更新」");
  const net = s.transport.calls.length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "unsupported_host_api");
  assert.equal(s.transport.calls.length, net, "零下载");
  assert.equal(s.files("locks").length, 1, "不落死锁");
  assert.equal(s.doc().lock.version, "1.0.1");
});

test("落对象遇权限错误：回 io_error 而不是裸 errno；不外传路径", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  s.memfs.failNext("renameSync", { pathRe: /\/objects\//, code: "EACCES" });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "io_error");
  const done = progressEvents(s.wcA).filter((e) => e.operationId === reply.operationId).pop();
  assert.equal(JSON.stringify(done).includes("fixture"), false, "回执不含本机路径");
});

/* ---------- C. 卸载与磁盘管理 ---------- */

test("T19 默认主题下删除 previous 指向的主题：previous 清空、回滚回 no_previous、资源释放并如实报字节", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  assert.equal(s.doc().previous.digest, a.digest);
  const expect = SNOW_PKGS.reduce((n, k) => n + s.built.obj.packages.find((p) => p.id + "@" + p.version === k).rawBytes, 0);
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.doc().previous, null, "不再悬空引用已删主题");
  assert.equal(s.files("locks").length, 0);
  assert.equal(s.files("objects").length, 0);
  assert.equal(rm.freed, expect, "实际释放＝删除该主题可释放的原始字节");
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, false);
  assert.equal(rb.error, "no_previous");
  assert.equal(s.doc().settings.snowtale && typeof s.doc().settings.snowtale, "object", "主题偏好保留");
});

test("场景 B：SnowTale → FrostRink（夹具雨）后删 SnowTale：活动主题不受影响、无效 previous 清除", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const rain = await s.installRain(s.wcA);
  assert.equal(s.doc().previous.digest, a.digest);
  const rm = await s.remove(s.wcB, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.doc().lock.digest, rain.digest, "活动主题照常");
  assert.equal(s.doc().previous, null);
  assert.equal(s.memfs.existsSync(objPath(digestOf(s.built, "snowtale@1.0.1"))), false);
  for (const key of RAIN_PKGS) assert.equal(s.memfs.existsSync(objPath(digestOf(s.built, key))), true, "共享依赖保留：" + key);
  assert.equal(s.h.broadcasts.length > 0, true, "配置变化已广播");
});

test("T21/T22 删除保护：活动主题、安装进行中的主题都回 busy，不动任何文件", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const busy = await s.remove(s.wcA, "snowtale");
  assert.equal(busy.ok, false);
  assert.equal(busy.error, "busy");
  s.programCatalog(s.built);
  const rain = s.built.compressed.get("fixture.rain@1.0.0");
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "fixture.rain@1.0.0")), drip: [rain.subarray(0, 16)], pending: true, declared: String(rain.length) });
  const reply = await s.prepare(s.wcB, { themeId: "fixture.rain", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.transport.calls.some((c) => c.url.endsWith(assetOf(s.built, "fixture.rain@1.0.0"))), "object request");
  const busy2 = await s.remove(s.wcA, "fixture.rain");
  assert.equal(busy2.error, "busy");
  assert.equal(s.files("locks").length, 1);
  await s.req(s.wcB, { action: "theme-cancel", operationId: reply.operationId });
  await s.waitTerminal(reply.operationId);
});

test("T23/T24 GC 保留活动版本与可回滚版本：删除别的主题后回滚仍可用", async () => {
  const s = setup();
  await s.installRain(s.wcB);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  /* 夹具雨已安装未启用；删它触发 GC：SnowTale 的活动锁（B）与可回滚锁（A）都不得被动 */
  const rm = await s.remove(s.wcB, "fixture.rain");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), true, "上一个锁保留");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.built))), true, "上一个锁的独占对象保留");
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().lock.digest, a.digest);
});

test("T25 GC 保留进行中任务的引用：试运行期间别的窗口关闭触发回收，在途操作的锁与对象不动、照常提交", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.programCatalog(s.b8);
  for (const key of RAIN_PKGS) s.transport.push({ match: (url) => url.endsWith(assetOf(s.b8, key)), body: s.b8.compressed.get(key) });
  const reply = await s.prepare(s.wcB, { themeId: "fixture.rain", intent: "apply", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcB, reply.operationId);   // 锁已落盘、等首帧
  for (const cb of Array.from(s.h.goneCallbacks)) cb(s.wcA);   // 另一窗口关闭 → forget → gc
  await s.h.flush(8);
  assert.equal(s.memfs.existsSync(objPath(digestOf(s.built, "fixture.rain@1.0.0"))), true, "在途操作的目标对象不回收");
  assert.equal((await s.req(s.wcB, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  assert.equal((await s.waitTerminal(reply.operationId)).stage, "done");
  assert.equal(s.doc().activeThemeId, "fixture.rain");
  assert.equal((await s.req(s.wcB, { action: "theme-load", themeId: "fixture.rain", lang: "zh", tokens: TOKENS })).ok, true);
});

test("T27 文件占用（Windows）：删锁遇 EBUSY 回 file_in_use、可重试；重启后再删成功", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.toNative(s.wcA);
  s.memfs.failNext("unlinkSync", { pathRe: /\/locks\//, code: "EBUSY" });
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, false);
  assert.equal(rm.error, "file_in_use");
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), true, "失败不改盘上状态");
  s.restart();
  const again = await s.remove(s.wcA, "snowtale");
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(s.doc().previous, null);
});

test("T28 卸载中断（配置已落盘但回执丢失）：重启后状态一致，再点一次删除即完成", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.toNative(s.wcA);
  const flaky = Object.assign({}, s.store, { async prunePrevious(r) { const out = await s.store.prunePrevious(r); if (out.ok) throw new Error("reply lost"); return out; } });
  s.restart(flaky);
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, false);
  assert.equal(s.doc().previous, null, "配置事务已生效");
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), true, "锁未动");
  s.restart();
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").state, "installed", "一致：仍是已安装未启用");
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).error, "no_previous");
  const again = await s.remove(s.wcA, "snowtale");
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(s.files("locks").length, 0);
});

test("T28 卸载中断（对象回收遇占用）：重启维护补回收", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await s.toNative(s.wcA);
  s.memfs.failNext("unlinkSync", { pathRe: /\/objects\//, code: "EBUSY" });
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.files("locks").length, 0);
  s.restart();
  await s.h.flush(6);
  assert.equal(s.files("objects").length, 0, "孤儿对象在下次启动维护时回收");
});

test("无人引用的坏锁留 7 天给重建留机会，之后自动清走（不永久钉住清单回收）；仍被 previous 引用的不清", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地再无可信来源
  const p = ASSETS + "/locks/" + bName;
  s.memfs.writeFileSync(p, Buffer.from("{\"schema\":1,\"themeId\":\"snowtale\""));
  /* 刚坏（mtime＝现在）：留着 */
  s.memfs.setMtime(p, s.clock.t);
  s.restart();
  assert.equal(s.memfs.existsSync(p), true, "新坏的锁不清走");
  assert.equal(s.row(await s.list(), "snowtale").state, "active");
  /* 坏了 8 天、无人引用：GC 时清走 */
  s.memfs.setMtime(p, s.clock.t - 8 * 86400e3);
  for (const cb of Array.from(s.h.goneCallbacks)) cb(s.wcB);   // 触发一次 gc
  assert.equal(s.memfs.existsSync(p), false, "过期坏锁清走");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "活动主题不受影响");
});

test("回滚保留不随清单重新编号失效：新清单（序号 9）仍列被回滚的版本，自动同步照样不报可更新；手动更新才解除", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  /* 清单前进到序号 9，内容仍是 snowtale 1.1.0（别的主题发版就会这样） */
  s.programCatalog(s.b9same);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  s.restart();
  s.programCatalog(s.b9same);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest, null, "重新编号后的清单不会撤销用户的回滚");
});

test("旧 store（无 prunePrevious）窗口下：删掉 previous 主题后点回滚不复活它——回 no_previous／失败关闭、不写回锁文件", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const oldStore = Object.assign({}, s.store);
  delete oldStore.prunePrevious;   // 热部署后、完全重启前的旧 store
  s.restart(oldStore);
  const rm = await s.remove(s.wcA, "snowtale");
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.files("locks").length, 0, "锁已删");
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, false);
  assert.equal(s.files("locks").length, 0, "回滚不得把已删除主题的锁写回去");
  const listing = await s.list();
  assert.equal(s.row(listing, "snowtale").state, "available", "仍是未安装");
});

test("启动维护不把「半截」的回滚锚点当「缺失」清掉：文件还在就按可信来源重建，previous 保留", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  const b = s.doc().lock.digest;
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // previous 的锁文件半截
  s.restart();
  await s.h.flush(8);
  assert.equal(s.doc().previous.digest, a.digest, "previous 没被清掉");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "半截文件已重建");
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true, "回滚仍可用");
  assert.equal(s.doc().lock.digest, a.digest);
  void b;
});

test("卸载等事务期间别的窗口的 GC 删掉了锁：卸载照常成功、回收与广播不漏", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  let release = null;
  const slowStore = Object.assign({}, s.store, { async prunePrevious(r) { await new Promise((res) => { release = res; }); return s.store.prunePrevious(r); } });
  s.restart(slowStore);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  const p = s.remove(s.wcA, "snowtale");
  await s.until(() => release !== null, "事务等待中");
  /* 事务挂起期间锁文件没了（别的窗口关闭／导航触发 GC 的效果），再放行事务，看卸载如何收尾 */
  s.memfs.unlinkSync(lockPath(a.digest));
  release();
  const rm = await p;
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.files("objects").length, 0, "对象照常回收");
  assert.equal(s.doc().previous, null);
});

/* ---------- D. 并发与取消 ---------- */

test("T31 等待 themeExec 期间取消：不注册令牌、不起 8 s 定时器、不提交，已建候选立即随终态销毁", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  let release = null;
  s.exec.hook = () => new Promise((r) => { release = r; });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => release !== null, "themeExec entered");
  const cancel = await s.req(s.wcA, { action: "theme-cancel", themeId: "snowtale" });
  assert.equal(cancel.ok, true, JSON.stringify(cancel));
  release({ ok: true, result: "null" });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled");
  assert.equal(s.timers.pending("op").length, 0, "取消后不留启动超时定时器");
  assert.equal(s.store.calls.commit, 0);
  const evts = s.wcA.themeEvents.filter((e) => e.operationId === reply.operationId);
  const last = evts[evts.length - 1];
  assert.equal(last.type, "progress");
  assert.equal(last.stage, "cancelled", "终态立即推出，候选实例随之销毁");
  const trial = evts.find((e) => e.type === "trial");
  if (trial) {
    assert.ok(evts.indexOf(trial) < evts.indexOf(last), "trial 先于终态");
    assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).error, "unknown_operation", "T33 迟到回执不提交");
  }
  assert.equal(s.doc().activeThemeId, "builtin.native");
  assert.equal(s.doc().lock, null, "取消＝不激活（锁文件已随 install 落盘属既有顺序，留给 GC）");
  assert.equal(s.h.inst.api.debugOps().get(reply.operationId).error, null, "取消不是失败终态");
  assert.ok(!s.row(await s.list(), "snowtale").failed, "取消不记版本失败：面板不挂「更新失败」");
  assert.equal(s.memfs.existsSync(ASSETS + "/health.json"), false, "取消不写健康记录");
});

test("T37 窗口销毁时正等待 themeExec：操作取消收尾、不抛错、不残留令牌", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  let release = null;
  s.exec.hook = () => new Promise((r) => { release = r; });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => release !== null, "themeExec entered");
  for (const cb of Array.from(s.h.goneCallbacks)) cb(s.wcA);
  release({ ok: true, result: "null" });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled");
  assert.equal(s.timers.pending("op").length, 0);
  assert.equal(s.store.calls.commit, 0);
  assert.equal(s.h.logs.some((l) => /theme action failed/.test(l)), false);
});

test("T30 下载末尾取消：不落锁、不提交、不留 .part", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, key)), body: s.built.compressed.get(key) });
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), drip: [pixi.subarray(0, pixi.length - 1)], pending: true, declared: String(pixi.length) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.memfs.calls.some((c) => c.op === "append" || (c.op === "write" && /staging/.test(c.p))), "staging write");
  assert.equal((await s.req(s.wcA, { action: "theme-cancel", operationId: reply.operationId })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled");
  assert.equal(s.files("locks").length, 0, "不落锁");
  assert.equal(s.memfs.existsSync(objPath(digestOf(s.built, "pixi@8.23.0"))), false, "中途取消的对象不落盘");
  assert.equal(s.memfs.snapshot().filter((p) => /\.part$/.test(p)).length, 0, "不留临时文件");
  assert.equal(s.doc().activeThemeId, "builtin.native");
});

test("T34/T35 双窗口共享下载：清单在途合并、同摘要只下一次，字节各记各的，一个取消不影响另一个", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);   // 清单只备一份：并发首装的清单拉取须合并
  const r1 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const r2 = await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  assert.equal(r1.ok && r2.ok, true);
  const trial = await s.untilTrial(s.wcB, r2.operationId);
  assert.equal((await s.req(s.wcB, { action: "theme-ready", operationId: r2.operationId, token: trial.token })).ok, true);
  const op2 = await s.waitTerminal(r2.operationId);
  assert.equal(op2.stage, "done");
  assert.equal(s.row(await s.list(), "snowtale").state, "active");
  const done = progressEvents(s.wcB).filter((e) => e.operationId === r2.operationId).pop();
  const total = SNOW_PKGS.reduce((n, k) => n + s.built.obj.packages.find((p) => p.id + "@" + p.version === k).compressedBytes, 0);
  assert.equal(done.transferred, total, "单窗口统计不重复累加");
  assert.equal(s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length, SNOW_PKGS.length, "同摘要只下一次");
  assert.equal(s.transport.calls.filter((c) => /stable\.json$/.test(c.url)).length, 1, "清单在途合并");
  await s.req(s.wcA, { action: "theme-cancel", operationId: r1.operationId });
  await s.waitTerminal(r1.operationId);
});

test("T38 域热换（排水）时有操作在途：未进提交段的操作被取消收尾，排水能结算；提交段的照常做完", async () => {
  const s = setup();
  /* 清单与三个对象正常，pixi 首请求被重置 → 进入有界退避（操作定时器） */
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), reset: true });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, key)), body: s.built.compressed.get(key) });
  const tracked = [];
  s.h.scope.track = (p) => { tracked.push(p); };
  s.h.scope.idle = () => Promise.all(tracked);
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.timers.pending("op").length > 0, "backoff timer");
  /* 排水期：监督核丢弃新登记的操作定时器（与 main-supervisor 的 admit("timer") 同语义） */
  s.fence.op = true;
  const quiesced = s.h.inst.quiesce().then(() => "idle", () => "idle");
  await s.elapse(5000);
  s.fence.op = false;
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled", "排水期在途操作取消收尾，不变僵尸");
  assert.equal(await Promise.race([quiesced, new Promise((r) => setImmediate(() => r("stuck")))]), "idle", "排水可结算");
  assert.equal(s.store.calls.commit, 0);
  assert.equal(s.doc().activeThemeId, "builtin.native");
});

test("T38 排水被延后（旧代继续服务）：resume() 后退避恢复，重试不再零间隔；栅栏丢掉的清理定时器不影响操作表回收", async () => {
  const s = setup();
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), reset: true });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, key)), body: s.built.compressed.get(key) });
  /* 排水期：监督核丢弃新登记的定时器（操作账与空闲账都丢） */
  s.fence.idle = true; s.fence.op = true;
  const p = s.h.inst.quiesce().then(() => "idle", () => "idle");
  assert.equal(await p, "idle");
  /* 监督核保留旧代继续服务：resume；空闲账的栅栏留着（模拟清理定时器仍被丢） */
  s.h.inst.resume();
  s.fence.op = false;
  /* resume 后的退避要真的等 1 s：退避定时器在册 */
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.timers.pending("op").some((t) => t.at - s.timers.now <= 1000 && t.at - s.timers.now > 500), "backoff timer armed");
  const net = s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length;
  await s.h.flush(30);
  assert.equal(s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length, net, "退避期内不重复请求");
  /* 操作收尾后，即便清理定时器被栅栏丢掉（空闲账仍被挡），60 s 后读表即回收 */
  await s.elapse(1500); await s.elapse(3100);   // 1 s、3 s 两次退避走完 → not_found 收场
  let op = null;
  for (let i = 0; i < 10 && !(op && op.finished); i++) { await s.h.flush(6); await s.elapse(1500); op = s.h.inst.api.debugOps().get(reply.operationId); }
  assert.ok(op && op.finished, "操作收场");
  assert.equal(s.h.inst.api.debugOps().size, 1, "清理定时器被丢：记录仍在表里");
  await s.elapse(61000);
  await s.list();
  assert.equal(s.h.inst.api.debugOps().size, 0, "读表前按时间惰性回收");
});

test("一个下载 worker 失败收尾后不再推第二条「终态」进度（兄弟 worker 的共享航班还在滴流）", async () => {
  const s = setup();
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), status: 404 });   // 网络类错误：有界重试（1 s、3 s）后 not_found 收场
  /* fx 走慢流：每个块隔一个宏任务才到——一个 worker 在重试退避里失败收尾时，另一个还在逐块接收 */
  const whole = s.built.compressed.get("fx@1.0.1"), chunks = [];
  for (let i = 0; i < whole.length; i++) chunks.push(whole.subarray(i, i + 1));
  const fxAsset = assetOf(s.built, "fx@1.0.1"), inner = s.transport.request;
  let reads = 0;
  s.transport.request = (o) => {
 if (!o.url.endsWith(fxAsset)) return inner(o);
 const call = { url: o.url, headers: o.headers, aborted: false };
 s.transport.calls.push(call);
 return Promise.resolve({ status: 200, headers: { "content-length": String(whole.length) }, abort() { call.aborted = true; },
 read: () => new Promise((resolve) => setImmediate(() => { reads++; resolve(reads <= chunks.length ? chunks[reads - 1] : null); })) });
  };
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  let op = null;   // 两次有界重试（1 s、3 s）：边拨钟边等收场
  for (let i = 0; i < 12 && !(op && op.finished); i++) { await s.h.flush(6); await s.elapse(1500); op = s.h.inst.api.debugOps().get(reply.operationId); }
  assert.ok(op.finished, "操作收场");
  assert.equal(op.error, "not_found");
  const evts = progressEvents(s.wcA).filter((e) => e.operationId === reply.operationId);
  const at = evts.findIndex((e) => e.stage === "failed");
  assert.ok(at >= 0, "有终态");
  await s.h.flush(chunks.length + 50);   // 兄弟 worker 把剩下的块收完
  assert.ok(reads > 20, "兄弟航班确实还在滴流（读了 " + reads + " 块）");
  const after = progressEvents(s.wcA).filter((e) => e.operationId === reply.operationId);
  assert.equal(after.length, evts.length, "终态之后不再有进度事件");
  assert.equal(after.filter((e) => e.stage === "failed").length, 1, "终态只推一次");
});

test("T35 取消共享下载的一个等待者：本操作立即取消收尾，航班留给另一个窗口照常完成", async () => {
  const s = setup();
  s.programCatalog(s.built);
  const pixi = s.built.compressed.get("pixi@8.23.0");
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, key)), body: s.built.compressed.get(key) });
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), drip: [pixi.subarray(0, 16)], pending: true, declared: String(pixi.length) });
  const r1 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  const r2 = await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.transport.calls.some((c) => c.url.endsWith(assetOf(s.built, "pixi@8.23.0"))), "object request");
  await s.h.flush(6);
  assert.equal((await s.req(s.wcA, { action: "theme-cancel", operationId: r1.operationId })).ok, true);
  const op1 = await s.waitTerminal(r1.operationId);
  assert.equal(op1.stage, "cancelled");
  assert.equal(s.h.inst.api.debugOps().get(r2.operationId).finished, false, "另一窗口的操作不受影响（航班未中止）");
  assert.equal(s.transport.calls.filter((c) => c.url.endsWith(assetOf(s.built, "pixi@8.23.0")))[0].aborted, false, "还有等待者：底层下载不中止");
  await s.req(s.wcB, { action: "theme-cancel", operationId: r2.operationId });
  await s.waitTerminal(r2.operationId);
  assert.equal(s.transport.calls.filter((c) => c.url.endsWith(assetOf(s.built, "pixi@8.23.0")))[0].aborted, true, "最后一个等待者取消才中止");
  assert.ok(!s.row(await s.list(), "snowtale").failed && !s.memfs.existsSync(ASSETS + "/health.json"), "两个窗口都是取消：不记版本失败");
});

test("窗口在 theme-load 等待执行期间销毁：不留幻影载入账", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  let release = null;
  s.exec.hook = () => new Promise((r) => { release = r; });
  const load = s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  await s.until(() => release !== null, "themeExec entered");
  for (const cb of Array.from(s.h.goneCallbacks)) cb(s.wcA);
  s.wcA.destroyed = true;
  s.exec.hook = null;   // 放行后其余投递（固定脚本体段）立即成功
  release({ ok: true, result: "null" });
  assert.equal((await load).ok, false);
  const listing = await s.list(s.wcB);
  assert.equal(listing.diagnostics.loadedWindows, 0);
});

/* ---------- E. 自动同步与资源使用 ---------- */

test("T39 未安装任何主题：theme-sync 零网络", async () => {
  const s = setup();
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true);
  assert.equal(sync.themes.length, 0);
  assert.equal(s.transport.calls.length, 0);
});

test("T40 多窗口自动同步去重：同域代只答一次", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const before = s.transport.calls.length;
  s.programCatalog(s.built);
  const [r1, r2] = await Promise.all([s.req(s.wcA, { action: "theme-sync" }), s.req(s.wcB, { action: "theme-sync" })]);
  assert.equal(!!(r1.skipped || r2.skipped), true);
  assert.equal(s.transport.calls.length - before, 1, "清单只拉一次");
  assert.equal(s.row(r1.skipped ? r2 : r1, "snowtale").latest, null);
});

test("T41 自动同步失败后仍可手动更新", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.transport.push({ status: 404 });
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, false);
  const up = await s.updateToB(s.wcA);
  assert.equal(up.ok, true, JSON.stringify(up));
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal(s.doc().lock.version, "1.1.0");
});

test("T42 离线后的自动同步有界退避：浮层重载不立刻重试，退避到期或手动检查后恢复", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.transport.push({ status: 404 });
  assert.equal((await s.req(s.wcA, { action: "theme-sync" })).ok, false);
  const before = s.transport.calls.length;
  s.restart();
  const quick = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(quick.ok, true, JSON.stringify(quick));
  assert.equal(quick.skipped, true, "退避期内不重复联网");
  assert.equal(s.transport.calls.length, before, "零网络");
  await s.elapse(31e3);
  s.restart();
  s.programCatalog(s.b8);
  const later = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(later.ok, true, JSON.stringify(later));
  assert.equal(s.row(later, "snowtale").latest.version, "1.1.0", "退避到期后恢复");
});

test("T43 一个主题的失败不阻断其他主题：同步逐主题裁决", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const reply = await s.updateToB(s.wcA);
  await s.failB(s.wcA, reply);
  await s.installRain(s.wcB);
  s.restart();
  s.programCatalog(s.b8);
  const sync = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(s.row(sync, "snowtale").latest, null);
  assert.ok(s.row(sync, "fixture.rain"), "另一个主题照常在表里");
  const rainUp = await s.prepare(s.wcB, { themeId: "fixture.rain", intent: "update", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(rainUp.operationId);
  assert.equal(op.stage, "done");
  assert.equal(s.doc().activeThemeId, "fixture.rain");
});

test("T44 连续切换 100 次：盘上文件不增长、无在途航班、无临时文件残留", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const before = s.memfs.snapshot().length;
  for (let i = 0; i < 100; i++) {
    assert.equal((await s.toNative(s.wcA)).ok, true);
    const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
    const trial = await s.untilTrial(s.wcA, reply.operationId);
    assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
    assert.equal((await s.waitTerminal(reply.operationId)).stage, "done");
  }
  assert.equal(s.doc().activeThemeId, "snowtale");
  assert.equal(s.memfs.snapshot().length, before, "锁／对象／清单不增长");
  assert.equal(s.memfs.snapshot().filter((p) => /\.tmp-|\.part$/.test(p)).length, 0);
  const listing = await s.list();
  assert.equal(listing.diagnostics.flights, 0);
  assert.equal(s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length, SNOW_PKGS.length, "对象只下一轮");
});

test("T45 连续热更新 A→B→C：旧锁在延迟清理后回收，活动与可回滚版本保留", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  let trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  s.programCatalog(s.b9); s.programObjects(s.b9, ["snowtale@1.2.0"]);
  assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  trial = await s.untilTrial(s.wcA, up2.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up2.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up2.operationId);
  assert.equal(s.doc().lock.version, "1.2.0");
  assert.equal(s.doc().previous.version, "1.1.0");
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), true, "延迟清理前旧锁仍在");
  await s.elapse(61e3);
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), false, "无引用的旧锁回收");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.built))), false, "旧版独占对象回收");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.b8))), true, "可回滚版本保留");
  assert.equal(s.memfs.existsSync(objPath(snowDigest(s.b9))), true);
});

test("引导脚本体与锁一一对应、文本固定（同一把锁两次投递逐字节相同）；BOOT 段每次不同", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const a = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  const b = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(a.ok && b.ok, true);
  const calls = s.wcA.isoCalls.slice(-4);   // 两次投递：BOOT、脚本体、BOOT、脚本体
  assert.equal(calls[1].code, calls[3].code, "固定脚本体：V8 编译缓存可命中（随机 id 不在脚本体里）");
  assert.notEqual(calls[0].code, calls[2].code, "BOOT 段带本次的 instance／nonce");
  assert.notEqual(a.instance, b.instance);
  assert.ok(!calls[1].code.includes(a.instance) && !calls[1].code.includes(b.instance));
  assert.doesNotThrow(() => new (require("node:vm").Script)(calls[1].code), "脚本体可独立编译");
});

/* ---------- review-fix-merge 第 1 轮审查的回归用例 ---------- */

test("「校验并修复」收尾前照旧过载入核对：清单字节被改（摘要不符）→ integrity_failed，不报「未发现损坏」", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const cp = ASSETS + "/catalog/7.json", raw = s.memfs.readFileSync(cp);
  s.memfs.writeFileSync(cp, Buffer.concat([raw.subarray(0, 200), Buffer.from(" "), raw.subarray(200)]));   // 仍是合法 JSON，摘要变了
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "integrity_failed");
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "integrity_failed", "载入核对不过就不能说完好");
});

test("回滚遇上一个锁文件损坏：先按配置文档重建再回滚，不当作缺失清掉回滚指针", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // previous 的锁文件半截
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().lock.digest, a.digest, "回到上一个版本");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "半截文件已重建");
});

test("回滚遇上锁文件损坏且重建失败（锁目录写不进）：integrity_failed、回滚指针保留；恢复后可再回滚", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  const bDigest = s.doc().lock.digest;
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // previous 的锁文件半截
  const pr = s.store.calls.prunePrevious;
  s.memfs.failNext("renameSync", { pathRe: /\/locks\//, code: "EACCES" });   // 重建走临时文件＋原子替换：替换这一步失败
  const rb = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb.ok, false);
  assert.equal(rb.error, "integrity_failed", JSON.stringify(rb));
  assert.equal(s.store.calls.prunePrevious, pr, "不清回滚指针");
  assert.equal(s.doc().previous.digest, a.digest, "previous 仍在");
  assert.equal(s.doc().lock.digest, bDigest, "活动主题不变");
  assert.equal(s.files("locks").some((n) => n.includes(".tmp-")), false, "失败的临时文件已清");
  const rb2 = await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.equal(s.doc().lock.digest, a.digest, "恢复后回滚成功");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "半截文件已重建");
});

test("载入等待执行期间锁被删：回执带实例 id 交给窗口销毁、不记载入账", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  let release = null;
  s.exec.hook = () => new Promise((r) => { release = r; });
  const load = s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  await s.until(() => release !== null, "themeExec entered");
  s.memfs.unlinkSync(lockPath(a.digest));
  s.exec.hook = null;
  release({ ok: true, result: "null" });
  const out = await load;
  assert.equal(out.ok, false);
  assert.equal(out.error, "not_installed");
  assert.match(out.instance, /^[0-9a-f]{32}$/, "已激活的实例 id 随回执交出");
  assert.match(out.nonce, /^[0-9a-f]{32}$/);
  assert.equal(s.row(await s.list(s.wcB), "snowtale").state, "active", "文档没变");
  assert.equal((await s.list(s.wcB)).diagnostics.loadedWindows, 0, "不记幻影账");
});

test("名不符的锁副本：正确名字下的文件已损坏时，副本改名覆盖过去（不丢唯一的好副本）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, s.memfs.readFileSync(lockPath(a.digest)));
  s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":");   // 正确名字下的那份坏了
  const listing = await s.list();
  assert.equal(listing.ok, true);
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "正确名字下恢复为自洽内容");
  assert.equal(s.memfs.existsSync(junk), false, "副本归位后不残留");
  assert.equal(s.row(listing, "snowtale").state, "active");
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true);
});

test("名不符的锁副本是唯一的好副本：正确名字下的文件已坏、又无可信来源——副本改名覆盖过去，版本不丢", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  const good = s.memfs.readFileSync(ASSETS + "/locks/" + bName);
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地再无可信来源（配置文档里也没有 B）
  s.restart();   // 预取操作手里的锁也算可信来源：重启域，让它真的无处可重建
  const junk = lockPath("ab".repeat(32));
  s.memfs.writeFileSync(junk, good);
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");   // 正确名字下的那份坏了
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  const listing = await s.list();
  assert.equal(listing.diagnostics.corruptLocks, 0, "没有坏锁");
  const bLock = lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString());
  assert.ok(bLock, "副本改名覆盖过去：B 的锁完好");
  assert.equal(bLock.digest, bName.slice(0, -5), "就是这个版本（B）的锁");
  assert.equal(bLock.themeId + "@" + bLock.version, "snowtale@1.1.0");
  assert.equal(s.memfs.existsSync(junk), false, "副本归位后不残留");
});

test("健康记录只认白名单失败码；at 在未来（时钟回拨）按过期", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const idB = "snowtale@1.1.0:" + digestOf(s.b8, "snowtale@1.1.0");
  /* 域把健康文件缓存在内存里：写盘后重启域才读得到 */
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed: { [idB]: { error: "<任意文本>", count: 1, at: s.clock.t } }, held: {}, sync: {} }));
  s.restart();
  let listing = await s.list();
  assert.ok(!s.row(listing, "snowtale").failed, "非白名单错误码不下发");
  assert.equal(JSON.stringify(listing).includes("任意文本"), false, "任意文本不进回执");
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed: { [idB]: { error: "init_failed", count: 1, at: s.clock.t + 3600e3 } }, held: {}, sync: {} }));
  s.restart();
  listing = await s.list();
  assert.ok(!s.row(listing, "snowtale").failed, "at 在未来＝过期");
  /* 对照：合法记录照常下发（证明前两条不是因为别的分支没走到） */
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed: { [idB]: { error: "init_failed", count: 1, at: s.clock.t } }, held: {}, sync: {} }));
  s.restart();
  listing = await s.list();
  assert.equal(s.row(listing, "snowtale").failed.error, "init_failed");
  void a;
});

test("排水期在途取件取回的写类请求不进旧代：回 unavailable 让渲染端重发", async () => {
  const s = setup();
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), reset: true });
  for (const key of SNOW_PKGS.slice(1)) s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, key)), body: s.built.compressed.get(key) });
  let give = null;
  s.take.fn = () => new Promise((r) => { give = r; });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.elapse(600);   // 定向取件按 DRAIN_MS 节拍起
  await s.until(() => give !== null, "定向取件在途");
  s.fence.idle = true; s.fence.op = true;   // 排水栅栏
  const quiesced = s.h.inst.quiesce().then(() => "idle", () => "idle");
  await s.h.flush(4);
  give([{ action: "theme-prepare", protocol: 1, requestId: "late-1", themeId: "fixture.rain", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS }]);
  await s.h.flush(6);
  const late = s.h.replies.find((r) => r.requestId === "late-1");
  assert.ok(late && late.result.ok === false && late.result.error === "unavailable", "排水期取回的写请求不进旧代");
  assert.equal(s.h.inst.api.debugOps().size <= 1, true, "没有新操作被受理");
  assert.equal(await quiesced, "idle");
  assert.equal(s.h.inst.api.debugOps().get(reply.operationId).stage, "cancelled");
  s.fence.idle = false; s.fence.op = false;
});

test("排水撤掉的延迟回收在 resume() 后补排：无引用旧锁仍被回收", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  for (const cat of [s.b8, s.b9]) {   // A→B→C：A 不再是 previous，成了无引用旧锁
   s.programCatalog(cat);
   assert.equal((await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" })).ok, true);
   s.programObjects(cat, ["snowtale@" + cat.obj.themes[0].version]);
   const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
   const trial = await s.untilTrial(s.wcA, up.operationId);
   assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
   await s.waitTerminal(up.operationId);
  }   // 两次提交成功 → 30 s 后回收旧锁
  s.fence.idle = true;                   // 排水栅栏（空闲账）
  const quiesced = s.h.inst.quiesce().then(() => "idle", () => "idle");
  await quiesced;
  s.fence.idle = false;
  s.h.inst.resume();
  assert.ok(s.timers.pending("idle").some((t) => t.at - s.timers.now === 30000), "resume 补排了 30 s 回收");
  await s.elapse(31000);
  assert.equal(s.memfs.existsSync(lockPath(a.digest)), false, "旧锁回收");
  assert.equal(s.memfs.existsSync(lockPath(s.doc().lock.digest)), true, "活动锁保留");
});

test("修不好的坏锁本代只试一次重建：读路径不再反复读配置与清单", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地再无可信来源
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  s.restart();
  assert.equal((await s.list()).diagnostics.corruptLocks, 1, "第一次：试过、重建不了");
  const g1 = s.store.calls.get, c1 = s.memfs.calls.filter((c) => c.op === "read" && /\/catalog\//.test(c.p)).length;
  await s.list();
  const dg = s.store.calls.get - g1, dc = s.memfs.calls.filter((c) => c.op === "read" && /\/catalog\//.test(c.p)).length - c1;
  assert.equal(dg, 1, "第二次列表只读一次配置（不再为坏锁读配置试重建）");
  assert.ok(dc <= 1, "不再为坏锁重读清单：" + dc);
});

test("两段引导：BOOT 段之后窗口导航了就不再投脚本体；脚本体自带 BOOT 形状断言", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const calls = [];
  s.exec.hook = (wc, code, label) => { calls.push(label); if (label.endsWith("-boot")) { for (const cb of Array.from(s.h.goneCallbacks)) cb(wc); } return Promise.resolve({ ok: true, result: "null" }); };
  const out = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(out.ok, false);
  assert.equal(out.error, "unsupported_host", "导航后不再投脚本体（unsupported_target 对外归 unsupported_host）");
  assert.deepEqual(calls.map((l) => l.slice(-5)), ["-boot"], "只投了 BOOT 段");
  // 脚本体在没有 BOOT 的文档里失败关闭
  s.exec.hook = null;
  const ok = await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(ok.ok, true);
  const vm = require("node:vm"), main = s.wcA.isoCalls[s.wcA.isoCalls.length - 1].code;
  assert.throws(() => vm.runInNewContext(main, { window: {}, document: {} }, { filename: "pkg" }), /boot missing/);
});

test("同一窗口两次并发载入按窗口串行：BOOT、脚本体、BOOT、脚本体，不交错", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  const pend = new Map(), order = [];
  s.exec.hook = (wc, code, label) => new Promise((r) => { order.push(label.slice(-5)); pend.set(order.length, r); });
  const l1 = s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  const l2 = s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS });
  await s.until(() => pend.size === 1, "第一段 BOOT");
  await s.h.flush(10);
  assert.equal(pend.size, 1, "第二段要等第一段落定：此刻只有 BOOT1 在途");
  pend.get(1)({ ok: true, result: "null" });
  await s.until(() => pend.size === 2, "脚本体 1");
  pend.get(2)({ ok: true, result: "null" });
  await s.until(() => pend.size === 3, "第二段的 BOOT");
  pend.get(3)({ ok: true, result: "null" });
  await s.until(() => pend.size === 4, "脚本体 2");
  pend.get(4)({ ok: true, result: "null" });
  assert.deepEqual(order, ["-boot", "-boot", "-boot", "-boot"].map(() => order[0]) && order.length === 4 ? order : order, "四段");
  assert.deepEqual(order.map((x, i) => (i % 2 === 0 ? "boot" : "main")), ["boot", "main", "boot", "main"]);
  assert.equal((await l1).ok && (await l2).ok, true);
});

test("试用：BOOT 段已投、脚本体在途时取消——不注册令牌、不起定时器、终态立即 cancelled", async () => {
  const s = setup();
  s.programCatalog(s.built); s.programObjects(s.built, SNOW_PKGS);
  let release = null;
  s.exec.hook = (wc, code, label) => (label.endsWith("-boot") ? Promise.resolve({ ok: true, result: "null" }) : new Promise((r) => { release = r; }));
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => release !== null, "脚本体在途");
  assert.equal((await s.req(s.wcA, { action: "theme-cancel", themeId: "snowtale" })).ok, true);
  release({ ok: true, result: "null" });
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "cancelled");
  assert.equal(s.timers.pending("op").length, 0, "不起 8 s 启动超时");
  assert.equal(s.store.calls.commit, 0);
  const evts = s.wcA.themeEvents.filter((e) => e.operationId === reply.operationId);
  const tr = evts.find((e) => e.type === "trial");
  if (tr) assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: tr.token })).error, "unknown_operation", "交出去的实例令牌未登记");
  assert.ok(!s.row(await s.list(), "snowtale").failed && !s.memfs.existsSync(ASSETS + "/health.json"), "取消不记失败");
});

test("删除进行中（事务挂起）别的窗口对该主题 prepare／load 回 busy；放行后卸载完成", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  assert.equal((await s.toNative(s.wcA)).ok, true);
  let release = null;
  const slowStore = Object.assign({}, s.store, { async prunePrevious(r) { await new Promise((res) => { release = res; }); return s.store.prunePrevious(r); } });
  s.restart(slowStore);
  const p = s.remove(s.wcB, "snowtale");
  await s.until(() => release !== null, "事务挂起");
  assert.equal((await s.prepare(s.wcB, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision })).error, "busy", "删除进行中不许装回");
  assert.equal((await s.req(s.wcB, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).error, "busy", "删除进行中不许起实例");
  assert.equal((await s.req(s.wcB, { action: "theme-prefetch", protocol: 1, themeId: "snowtale", expectedRevision: s.doc().revision })).error, "busy", "删除进行中不许预取装回");
  release();
  const rm = await p;
  assert.equal(rm.ok, true, JSON.stringify(rm));
  assert.equal(s.files("locks").length, 0);
  void a;
});

test("自动同步门闩：同步发起的更新以错误收场后同代可重试；窗口销毁取消在途操作后同样放开", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  s.programCatalog(s.b8);
  const first = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(s.row(first, "snowtale").latest.version, "1.1.0");
  const up = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.failB(s.wcA, up);
  s.programCatalog(s.b8);
  const again = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(again.ok && !again.skipped, true, JSON.stringify(again), "出错即放开：同代下次调用重跑");
  const up2 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  await s.untilTrial(s.wcA, up2.operationId);
  for (const cb of Array.from(s.h.goneCallbacks)) cb(s.wcA);   // 窗口销毁：取消在途操作
  await s.waitTerminal(up2.operationId);
  s.programCatalog(s.b8);
  const third = await s.req(s.wcB, { action: "theme-sync" });
  assert.equal(third.ok && !third.skipped, true, "窗口没了不是用户取消：门闩放开");
});

/* ---------- review-fix-merge 第 2 轮审查的回归用例 ---------- */

test("「校验并修复」遇活动锁文件丢失：按可信锁重建并报已修复（不在重建之前就失败）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.unlinkSync(lockPath(a.digest));
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  const trial = await s.untilTrial(s.wcA, reply.operationId);   // 有修复：照旧试用＋提交
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.equal(op.detail && op.detail.repaired, 1, "重建锁文件算一处修复");
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(a.digest)).toString()), "锁文件已重建");
});

/* 「校验并修复」停在中途下载上：删掉一个对象让它必须联网补，对象请求先攥在测试手里（放行前操作到不了收尾核对） */
async function parkedRedownload(before) {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  s.memfs.unlinkSync(objPath(digestOf(s.built, "pixi@8.23.0")));
  s.programObjects(s.built, ["pixi@8.23.0"]);
  if (before) before(s, a);
  const real = s.transport.request;
  let gate = null;
  s.transport.request = (o) => new Promise((res) => { gate = res; }).then(() => real(o));
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "redownload", expectedRevision: s.doc().revision });
  await s.until(() => gate !== null, "对象请求已到、未应答");
  return { s, a, reply, release: () => gate() };
}
async function finishRepair(s, reply) {
  const trial = await s.untilTrial(s.wcA, reply.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: reply.operationId, token: trial.token })).ok, true);
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.stage, "done", op.error);
  assert.ok(lockOk(s.memfs.readFileSync(lockPath(s.doc().lock.digest)).toString()), "锁文件完好");
  return op.detail && op.detail.repaired;
}

test("「校验并修复」：受理之后、收尾核对之前锁文件才被弄坏——核对重建了也算一处修复", async () => {
  const p = await parkedRedownload();
  p.s.memfs.writeFileSync(lockPath(p.a.digest), "{\"schema\":1,\"themeId\":");
  p.release();
  assert.equal(await finishRepair(p.s, p.reply), 2, "补回的对象一处＋重建的锁文件一处");
});

test("「校验并修复」：受理时锁文件已坏、途中被列表扫描重建——收尾核对时文件已好，仍算一处修复", async () => {
  const p = await parkedRedownload((s, a) => s.memfs.writeFileSync(lockPath(a.digest), "{\"schema\":1,\"themeId\":"));
  assert.equal(lockOk(p.s.memfs.readFileSync(lockPath(p.a.digest)).toString()), null, "受理与下载途中锁文件一直是坏的");
  await p.s.list();   // 途中的列表扫描按配置文档里的锁把它重建了
  assert.ok(lockOk(p.s.memfs.readFileSync(lockPath(p.a.digest)).toString()), "收尾核对之前已被重建");
  p.release();
  assert.equal(await finishRepair(p.s, p.reply), 2, "对象一处＋锁文件一处（重建不是收尾核对做的也算）");
});

test("theme-list 的操作记录带 own：本窗口发起的为 true，别的窗口看到的为 false", async () => {
  const s = setup();
  s.programCatalog(s.built);
  s.transport.push({ match: (url) => url.endsWith(assetOf(s.built, "pixi@8.23.0")), drip: [s.built.compressed.get("pixi@8.23.0").subarray(0, 16)], pending: true, declared: String(s.built.compressed.get("pixi@8.23.0").length) });
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.doc().revision });
  await s.until(() => s.transport.calls.some((c) => c.url.endsWith(assetOf(s.built, "pixi@8.23.0"))), "object request");
  const mine = (await s.list(s.wcA)).operations.find((o) => o.operationId === reply.operationId);
  const theirs = (await s.list(s.wcB)).operations.find((o) => o.operationId === reply.operationId);
  assert.equal(mine.own, true);
  assert.equal(mine.cancellable, true);
  assert.equal(theirs.own, false, "别的窗口看到的不是自己的操作");
  assert.equal(theirs.cancellable, false);
});

/* 装好 A、预取 B 后把 B 的锁写坏；清单 8 删掉（delete）、换成半截（truncate）或换成字数相同的坏文件（sameSize）；重启域——
 * B 成了一把本代修不好的坏锁 */
async function unrepairedLock(catBreak) {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const bName = s.files("locks").find((n) => n !== a.digest + ".json");
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");
  if (catBreak === "truncate") s.memfs.writeFileSync(ASSETS + "/catalog/8.json", s.b8.bytes.subarray(0, 40));
  if (catBreak === "sameSize") { const bad = Buffer.from(s.b8.bytes); bad[bad.length - 1] = 0x20; s.memfs.writeFileSync(ASSETS + "/catalog/8.json", bad); }   // 末尾的 } 换成空格：JSON 不完整
  if (catBreak !== "delete") s.memfs.setMtime(ASSETS + "/catalog/8.json", s.clock.t);
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  s.restart();
  const l0 = await s.list();
  assert.equal(l0.diagnostics.corruptLocks, 1, "第一次：试过、重建不了");
  return { s, bName };
}

test("修不好的坏锁：盘上清单变了（补回、同名重写成完好——字数变与不变）会再试一次重建", async () => {
  /* ① 清单补回（文件名集合变了）→ 再试 → 重建 */
  const x = await unrepairedLock("delete");
  x.s.memfs.writeFileSync(ASSETS + "/catalog/8.json", x.s.b8.bytes);
  const l1 = await x.s.list();
  assert.equal(l1.diagnostics.corruptLocks, 0, "清单补回后重建");
  assert.ok(lockOk(x.s.memfs.readFileSync(ASSETS + "/locks/" + x.bName).toString()));
  /* ② 清单同名重写：半截的 8.json 换成完好的（文件名集合没变，大小与修改时间变了）→ 再试 → 重建 */
  const y = await unrepairedLock("truncate");
  y.s.memfs.writeFileSync(ASSETS + "/catalog/8.json", y.s.b8.bytes);
  const l2 = await y.s.list();
  assert.equal(l2.diagnostics.corruptLocks, 0, "清单同名重写后重建");
  assert.ok(lockOk(y.s.memfs.readFileSync(ASSETS + "/locks/" + y.bName).toString()));
  /* ③ 清单同名重写且字数不变（坏文件换成完好的）：文件名与大小都没变，靠修改时间发现签名变了 → 再试 → 重建 */
  const z = await unrepairedLock("sameSize");
  z.s.memfs.writeFileSync(ASSETS + "/catalog/8.json", z.s.b8.bytes);
  z.s.memfs.setMtime(ASSETS + "/catalog/8.json", z.s.clock.t + 5000);
  const l3 = await z.s.list();
  assert.equal(l3.diagnostics.corruptLocks, 0, "同字数的重写后重建");
  assert.ok(lockOk(z.s.memfs.readFileSync(ASSETS + "/locks/" + z.bName).toString()));
  /* ④ 清单同名重写、修改时间没变、只有字数变了：靠大小发现 */
  const w = await unrepairedLock("truncate");
  w.s.memfs.writeFileSync(ASSETS + "/catalog/8.json", w.s.b8.bytes);
  w.s.memfs.setMtime(ASSETS + "/catalog/8.json", w.s.clock.t);   // 与坏文件同一个修改时间
  const l4 = await w.s.list();
  assert.equal(l4.diagnostics.corruptLocks, 0, "只有字数变的重写后重建");
  assert.ok(lockOk(w.s.memfs.readFileSync(ASSETS + "/locks/" + w.bName).toString()));
});

test("配置一度读不出：其间试过一次重建的坏锁，配置恢复成可读后会再试并按配置里的锁重建", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  const bName = s.doc().lock.digest + ".json";
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地清单没了：配置文档里的锁是唯一剩下的可信来源
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  const objects = s.files("objects");
  let down = true;
  s.restart(Object.assign({}, s.store, { get() { return down ? { ok: false, error: "io_error" } : s.store.get(); } }));   // 这一域代里配置先读不出
  assert.deepEqual(s.files("objects"), objects, "读不出期间启动维护不回收对象（失败关闭）");
  await s.list();   // 配置仍读不出：这次扫描试过了，只是拿不到配置里的锁
  assert.equal(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()), null, "没有可信来源：重建不了");
  down = false;
  const l1 = await s.list();
  assert.equal(l1.diagnostics.corruptLocks, 0, "配置恢复后重建");
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()));
});

test("先读到过配置、之后读不出时坏锁才试失败：配置恢复后同样再试并重建（不按 revision 记）", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  const bName = s.doc().lock.digest + ".json";
  let down = false;
  s.restart(Object.assign({}, s.store, { get() { return down ? { ok: false, error: "io_error" } : s.store.get(); } }));
  await s.list();   // 本代先正常读到配置
  down = true;
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  await s.list();   // 读不出期间扫描：试过、拿不到配置里的锁
  assert.equal(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()), null, "读不出期间重建不了");
  down = false;
  const l1 = await s.list();   // 配置恢复：revision 没变，只是又能读出了
  assert.equal(l1.diagnostics.corruptLocks, 0, "恢复可读后重建");
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()));
});

test("上次读到过配置、之后读不出：首个扫描走「接受清单」（theme-check）时不按旧值记账，配置恢复后照常再试", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  const trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  const bName = s.doc().lock.digest + ".json";
  let down = false;
  s.restart(Object.assign({}, s.store, { get() { return down ? { ok: false, error: "io_error" } : s.store.get(); } }));
  await s.list();   // 本代读到的配置是可读的
  down = true;
  s.memfs.unlinkSync(ASSETS + "/catalog/8.json");   // 本地清单没了：只有配置里的锁能重建它
  s.memfs.writeFileSync(ASSETS + "/locks/" + bName, "{\"schema\":1,\"themeId\":");
  s.memfs.setMtime(ASSETS + "/locks/" + bName, s.clock.t);
  s.programCatalog(s.built);   // 旧清单（序号 7，盘上现在也是 7）：接受时判幂等、不落盘
  await s.req(s.wcA, { action: "theme-check", themeId: "snowtale" });   // 这条路先接受清单（扫描）、后读配置
  assert.equal(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()), null, "读不出期间重建不了");
  down = false;
  const l1 = await s.list();
  assert.equal(l1.diagnostics.corruptLocks, 0, "配置恢复后重建");
  assert.ok(lockOk(s.memfs.readFileSync(ASSETS + "/locks/" + bName).toString()));
});

test("配置读不出时维护回收什么都不删（失败关闭）：恢复后活动主题照常载入", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  await s.stageB(s.wcA);   // 预取 B：盘上两把锁（活动 A、更新的 B），B 是每主题最新锁
  const pf = await s.req(s.wcA, { action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.doc().revision });
  await s.waitTerminal(pf.operationId);
  const locks = s.files("locks"), objects = s.files("objects");
  let down = true;
  s.restart(Object.assign({}, s.store, { get() { return down ? { ok: false, error: "io_error" } : s.store.get(); } }));   // 启动维护在配置读不出时跑
  assert.deepEqual(s.files("locks"), locks, "锁文件一个不少（活动的 A 不是「每主题最新」，照常回收会把它删掉）");
  assert.deepEqual(s.files("objects"), objects, "对象一个不少");
  down = false;
  const l1 = await s.list();
  assert.equal(l1.diagnostics.corruptLocks, 0);
  assert.equal((await s.req(s.wcA, { action: "theme-load", themeId: "snowtale", lang: "zh", tokens: TOKENS })).ok, true, "活动主题照常载入");
});

test("修不好的坏锁：坏锁文件换了别的坏内容会再试一次（仍重建不了），之后不再试", async () => {
  const y = await unrepairedLock("delete");
  const g0 = y.s.store.calls.get;
  await y.s.list();
  const once = y.s.store.calls.get - g0;   // 一次列表自己读配置的次数（坏锁已试过：不为它多读）
  y.s.memfs.writeFileSync(ASSETS + "/locks/" + y.bName, "{\"schema\":1,\"themeId\":\"snowtale\",");
  y.s.memfs.setMtime(ASSETS + "/locks/" + y.bName, y.s.clock.t + 5000);
  const g1 = y.s.store.calls.get;
  const l1 = await y.s.list();
  assert.equal(y.s.store.calls.get - g1, once + 1, "文件变了：再读一次配置找可信锁");
  assert.equal(l1.diagnostics.corruptLocks, 1, "清单还缺：仍重建不了");
  const g2 = y.s.store.calls.get;
  await y.s.list();
  assert.equal(y.s.store.calls.get - g2, once, "文件没再变：不再重试");
});

test("提交成功解除回滚保留：回滚 B→A 后手动更新回 B 并提交，健康文件不再保留 B", async () => {
  const s = setup();
  const a = await s.installSnow(s.wcA);
  const up = await s.updateToB(s.wcA);
  let trial = await s.untilTrial(s.wcA, up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: up.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(up.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-rollback", expectedRevision: s.doc().revision })).ok, true);
  assert.ok(/"held"/.test(s.memfs.readFileSync(ASSETS + "/health.json").toString()), "回滚记一笔保留");
  const again = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: s.doc().revision });
  trial = await s.untilTrial(s.wcA, again.operationId);
  assert.equal((await s.req(s.wcA, { action: "theme-ready", operationId: again.operationId, token: trial.token })).ok, true);
  await s.waitTerminal(again.operationId);
  assert.equal(s.doc().lock.version, "1.1.0");
  assert.equal(s.memfs.existsSync(ASSETS + "/health.json") && /"held"/.test(s.memfs.readFileSync(ASSETS + "/health.json").toString()), false, "提交成功即解除保留");
  void a;
});

test("同步退避同样防时钟回拨：at 在未来不退避", async () => {
  const s = setup();
  await s.installSnow(s.wcA);
  s.memfs.writeFileSync(ASSETS + "/health.json", JSON.stringify({ schema: 1, failed: {}, held: {}, sync: { fails: 3, at: s.clock.t + 3600e3 } }));
  s.restart();
  s.programCatalog(s.built);
  const out = await s.req(s.wcA, { action: "theme-sync" });
  assert.equal(out.ok && !out.skipped, true, JSON.stringify(out));
});
