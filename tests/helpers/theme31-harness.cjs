"use strict";
/* Theme Engine 3.1／3.1 R2 主进程用例的共用夹具（tests/theme-engine-31.test.cjs、tests/theme-engine-31-r2.test.cjs、theme-r2-state-machine.test.cjs 共用）。
 * 全部在内存 fs＋虚拟时钟＋假 transport 上驱动真域文件（根目录 domain-theme.cjs 由 src/ 生成）。
 * A＝snowtale@1.0.1（清单序号 7），B＝snowtale@1.1.0（序号 8），C＝snowtale@1.2.0（序号 9）。 */
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, progressEvents, clone } = require("./theme-fixtures.cjs");
const TC = require("../../theme-contract.cjs").zuThemeContract();
const assert = require("node:assert/strict");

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
/* 触发一次 GC：模拟一个没有在途操作的窗口销毁（forget → gc），不取消 wcA 的操作 */
const gcOf = (s) => { for (const cb of s.h.goneCallbacks) cb(s.wcB); };
/* 版本身份（Theme Engine 3.1 R2）：主题@版本:依赖闭包摘要——与域同式，测试侧按格式定义重算（闭包＝主题全部包的「id@版本:字节摘要」排序拼接，
 * 取 sha256 前 32 位十六进制），不经域的代码 */
const crypto = require("node:crypto");
const closureId = (pairs) => crypto.createHash("sha256").update(pairs.slice().sort().join("\n")).digest("hex").slice(0, 32);
const lockIdent = (lock) => lock.themeId + "@" + lock.version + ":" + closureId(lock.packages.map((p) => p.id + "@" + p.version + ":" + p.rawSha256));
const catIdent = (built, themeId) => { const th = built.obj.themes.find((t) => t.id === themeId); return th.id + "@" + th.version + ":" + closureId(th.packages.map((k) => k + ":" + built.obj.packages.find((x) => x.id + "@" + x.version === k).rawSha256)); };
/* 盘上的健康记录（assets/health.json）；没有文件时给空表 */
const healthOf = (s) => { const f = s.memfs.files.get(ASSETS + "/health.json"); return f ? JSON.parse(f.data.toString("utf8")) : { failed: {}, held: {}, sync: {}, good: {} }; };

function setup(opts) {
  const t0 = (opts && opts.now) || Date.now();   // opts.now＝固定时钟起点（状态机用：清单签发时间、锁摘要都由它派生，同一颗种子每次跑得一样）
  /* 排水栅栏：监督核在排水期丢弃「新登记」的定时器（返回 0、不起定时器），opTimeout／setTimeout 各自独立开关。
   * 域在装载时经 __zusageBind 捕获定时器函数，事后替换 timers.setTimeout 对已装载的域无效——必须从装载起就走这道可开关的包装。 */
  const baseTimers = createTimers(), fence = { idle: false, op: false };
  const timers = Object.assign(Object.create(baseTimers), {
    setTimeout: (fn, ms) => (fence.idle ? 0 : baseTimers.setTimeout(fn, ms)),
    opTimeout: (fn, ms) => (fence.op ? 0 : baseTimers.opTimeout(fn, ms)),
    clearTimeout: (id) => baseTimers.clearTimeout(id), pending: (kind) => baseTimers.pending(kind), advance: (ms) => baseTimers.advance(ms),
  });
  const memfs = createMemFs(timers), fx = createCatalogFixture({ now: t0 }), built = fx.buildCatalog();
  const b8 = fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.1.0" } });
  const b9 = fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.2.0" } });
  const b9same = fx.buildCatalog({ sequence: 9, versions: { snowtale: "1.1.0" } });
  const transport = createTransport(timers), store = createFakeStore();
  const trust = { configured: true, trust: clone(fx.trust) };
  const exec = { hook: null }, take = { fn: null };   // take＝定向取件原语（themeTakeRequests）的可编程替身
  const clock = { t: t0 };   // 域内 Date.now()：随虚拟时钟推进（退避用例）
  class ClockDate extends Date { constructor(...a) { if (a.length) super(...a); else super(clock.t); } static now() { return clock.t; } }
  const wcA = makeWindow(1), wcB = makeWindow(2);
  let h = null;
  const make = (storeArg, extra) => loadThemeDomain({ deps: Object.assign({ themeTrust: trust, themeStore: storeArg || store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return exec.hook ? exec.hook(wc, code, label) : Promise.resolve({ ok: true, result: "null" }); },
    themeTakeRequests: (wc) => (take.fn ? take.fn(wc) : Promise.resolve([])) }, extra || {}),
    services: { fs: memfs, timers, Date: ClockDate } });
  const restart = (storeArg, extra) => { for (const d of h.scope.disposers.splice(0)) { try { d(); } catch (e) {} } h = make(storeArg, extra); return h; };   // extra＝覆盖注入点（如 broadcastTheme）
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
    /* 清单按盘上已接受的最高序号给（更低序号会被判回放）；三份清单都带夹具雨 */
    const cat = memfs.existsSync(ASSETS + "/catalog/9.json") ? b9 : memfs.existsSync(ASSETS + "/catalog/8.json") ? b8 : built;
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
  const base = { get h() { return h; }, memfs, timers, fence, transport, store, fx, built, b8, b9, b9same, wcA, wcB, exec, take, clock, restart, elapse, req, waitTerminal, until, untilTrial,
    programCatalog, programObjects, prepare, doc, toNative, installSnow, installRain, stageB, updateToB, failB, remove, list, row, files };
  const gc = () => gcOf(base);   // 每个用例拿当次的域实例
  return Object.assign(base, { gc, health: () => healthOf(base) });
}

module.exports = { TC, SNOW_PKGS, RAIN_PKGS, ASSETS, TOKENS, lockPath, objPath, assetOf, digestOf, snowDigest, lockOk, lockIdent, catIdent, setup, gcOf, healthOf };
