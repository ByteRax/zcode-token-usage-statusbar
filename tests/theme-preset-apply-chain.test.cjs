"use strict";
/* tests/theme-preset-apply-chain.test.cjs —— W5-A09「真链反例」测试；r7（W5-A09-07）对齐 A08 修复后的真实时序，转为验收线。
 * 真机缺陷（2026-12-31 隔离实例）：设置面板「预设／组合」在要启用当前未激活主题时必失败——
 * 状态行「保存失败，请重试。」、卡片「操作失败（invalid_config）。」。根因：面板 applyCandidate →
 * draft.apply → client.apply("theme-apply")，候选 activeThemeIds 含不在 doc.locks 里的主题；
 * src/theme-contract.cjs applyDoc 要求 c.activeThemeIds.every(id => has(doc.locks, id))
 * （既有合同：apply 不能无锁新增主题，启用必须走 theme-prepare → trial → theme-ready → commit）。
 * 另一表现：预览差异把未变的键全列成「键：旧值 → —」（settingsKeysDiff 对权威设置与预设增量求键并集）。
 *
 * A08 修复后的真实时序（见 run-20261230/w5/A08-r6-report.md §二）：确认应用后，对未激活主题逐个【串行】
 * 发 theme-prepare(intent "apply")（同窗口单在途）→ 受理回执 {ok:true, operationId} → 等该操作的 progress
 * 终态事件（stage done/failed/cancelled，经 __zusageThemeEvent 入口）＋快照落锁（activeOf(doc,id)=true）→
 * 才发下一个；全部落锁后再发一次 theme-apply（候选 ⊆ locks）→ 整体回执 ok 后写 policy／link 与备注
 * 「组合已应用。」；失败时以钉修订的补偿 CAS 还原（revision_conflict 即进冲突态）。
 *
 * 与既有面板测试（theme-presets-combos / overlay-theme-center-w3 把 api.apply 整个桩掉）不同，
 * 这里的「真」在：真合同（src/theme-contract.cjs zuThemeContract）＋真 store（src/theme-store.cjs，
 * 临时目录里的真实 theme-config.json，事务走 src/theme-store-worker.py）＋真面板三件套
 * （05-theme-center / 05-theme-draft / 05-theme-client，按 w3 的 vm 装载法），client 的 theme-apply
 * 直接落到真 store 的 apply（{protocol:1, expectedRevision, candidate}, {schemas}）；
 * theme-prepare／theme-cancel／theme-list 由「假主进程」按真域（src/domain-theme.cjs）时序应答：
 * prepare 同步受理校验＋同窗口单在途 busy 拒（域 :1549-1552），受理即回 {ok:true, operationId}（:1557），
 * 操作异步后行（:1555 run(op)）：resolve 进度事件（run 第一步 step(op)，:1111）→ 真 store.commit 落锁
 * （锁取 previousLocks，模拟 trial 成功后 commit）→ 快照广播（域 cast，先于终态）→ progress 终态事件
 * （finish :1062；事件形状 :775——type/operationId/themeId/intent/seq/stage/received/total/cancellable，
 * 终态 stage ∈ done|failed|cancelled，:772；commit 段 cancellable=false，:1148；resolve 修订不符回
 * revision_conflict，:826）。progress 事件经 __zusageThemeEvent 推送（05-theme-client.js handleEvent
 * 只认 progress|trial 且必带 operationId；面板消费点：05-theme-center.js 全局 onEvent 入 progress 表、
 * 组合链 onEvent 等 c.opId 终态＋subscribe 等快照落锁）。theme-list 的 operations 按真域口径回报
 * （:1511：进行中与已结束记录都带，own/cancellable/error；已结束记录保留——域 KEEP_MS 在测试时距内不过期）。
 * theme-cancel 最小应答（终态 cancelled，形状同 finish）；theme-prefetch 本测试不触达，仍回 unavailable。
 * 结构描述包与锁 schema 均为 src/theme-pack 真实数据（36/50/21 键），预设增量过 contract.validateSettings。
 *
 * 5 个用例即验收线：1／2（启用链逐个串行落锁、收口 CAS 成功、设置增量落盘）、3（预览差异只列会变的键）、
 * 4（对照组：已激活直发 CAS）、5（启用失败补偿：已启用包被停用回原状、无收口 apply、失败口径）。
 * 用例等待按真实时序推进（逐个 prepare → 等收口 theme-apply → 等回执备注），不固定 sleep、不提前收敛。
 * 不桩任何面板行为、不弱化断言。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));
const pack = require(path.join(ROOT, "tests/helpers/theme-pack-load.cjs"));
const { zuThemeContract } = require(path.join(ROOT, "src/theme-contract.cjs"));
const { createThemeStore } = require(path.join(ROOT, "src/theme-store.cjs"));

const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");   /* CV-77：平台回退链，Windows 无 python3 别名 */
const contract = zuThemeContract();
/* 三包真实结构描述（src/theme-pack/<id>/01-config.js 的 spec）：theme-list 的 settingsSchemas 与
 * 真 store apply 的 {schemas} 同源——主进程口径就是「从内容寻址的 <theme>.schema 包里切出」。 */
const SCHEMAS = {
  snowtale: pack.packSettingsSpecOf("snowtale"),
  frostrink: pack.packSettingsSpecOf("frostrink"),
  obsidian: pack.packSettingsSpecOf("obsidian"),
};
const THEME_IDS = ["snowtale", "frostrink", "obsidian"];

/* 面板代码装载（与 overlay-theme-center-w3 同一 vm 范式）。 */
const CTX_FILES = ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-draft.js", "05-theme-center.js"];
const ctx = vm.createContext({ setTimeout, clearTimeout, TextEncoder });
globalThis.__themePresetChainCtx = ctx;
for (const name of CTX_FILES) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
}

const clone = (v) => JSON.parse(JSON.stringify(v));

/* 合法锁（theme-store.test.cjs 同法）：包集合取静态目录真版本，digest 用真 contract.lockDigest 计算。 */
function makeLock(entry, seq) {
  const lock = { schema: 1, themeId: entry.id, version: entry.version, hostApi: 1,
    catalogSequence: seq, catalogDigest: "b".repeat(64),
    packages: entry.packages.map((p) => {
      const at = p.lastIndexOf("@");
      return { id: p.slice(0, at), version: p.slice(at + 1), rawSha256: "c".repeat(64), rawBytes: 4096 };
    }) };
  lock.digest = contract.lockDigest(lock);
  assert.equal(contract.validateLock(lock), true, "夹具锁必须过真合同 validateLock：" + entry.id);
  return lock;
}
const LOCKS = {};
THEME_IDS.forEach((id, i) => { LOCKS[id] = makeLock(contract.catalog().find((e) => e.id === id), i + 1); });

/* 种子文档：全关态——locks 空、previousLocks 放三把合法锁（＝三包已装未启用）、settings 为三包 schema defaults。 */
function allOffSeed() {
  return { schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: clone(LOCKS),
    runtime: { quality: "adaptive" },
    settings: { snowtale: clone(SCHEMAS.snowtale.defaults), frostrink: clone(SCHEMAS.frostrink.defaults), obsidian: clone(SCHEMAS.obsidian.defaults) } };
}
/* 对照组种子：三包全部激活（locks 三把、previousLocks 空）。 */
function allActiveSeed() {
  const doc = allOffSeed();
  doc.locks = clone(LOCKS);
  doc.previousLocks = {};
  doc.activeThemeIds = Object.keys(doc.locks).sort();
  return doc;
}

/* 假主进程：只答 theme-get／theme-apply（落到真 store）／theme-prepare（真域时序：同步受理回执，操作异步后行——
 * 真 store commit 落锁（锁取 previousLocks 那把，模拟 trial 成功后 commit）→ 快照广播 → progress 终态事件，
 * 依据见文件头注释的 domain-theme.cjs 行号）／theme-cancel（最小应答，终态 cancelled）／theme-ready／
 * theme-list（按 store 文档现算目录＋三包真实 settingsSchemas＋operations 按真域 :1511 口径）。
 * 回执形状与真域一致（domain-theme.cjs wrap）：ok 恒带 snapshot，changed 时广播快照。
 * failTheme：该主题的操作不落锁、推 failed 终态（真域网络类错误码 offline＝下载段失败口径），供用例 5。 */
function createFakeMain({ store, broadcast, event, failTheme }) {
  let seq = 0;
  const calls = [];
  const receipts = [];
  const inflight = new Set();
  const ops = new Map();   /* 域 ops 表（:1554 ops.set）：受理即在表；已结束记录保留（KEEP_MS 口径，测试时距内不过期） */
  /* progress 事件（真域 :775 形状逐字段）；终态在 finish 置 finished 之后推（:1053-1062），cancellable 随之收假。 */
  function pushOpEvent(op, stage, patch) {
    op.stage = stage;
    event(Object.assign({ type: "progress", operationId: op.operationId, themeId: op.themeId, intent: op.intent,
      seq: ++op.seq, stage: stage, received: op.received, total: op.total, cancellable: op.cancellable && !op.finished }, patch || {}));
  }
  function finishOp(op, error, patch) {
    if (op.finished) return;
    op.finished = true;
    op.error = error || null;
    op.cancellable = false;
    pushOpEvent(op, op.cx ? "cancelled" : error ? "failed" : "done", Object.assign({ error: error || undefined }, patch || {}));
  }
  /* 真域 run()（:1108 起）的最小等价：resolve 进度 → 校验 → commit 落锁 → 广播 → 终态。download/verify/install/trial
   * 段在缓存命中的真机上也被 PUSH_MS（:773）节流合并，这里只推 resolve 与终态两个事件（形状逐字段同 :775）。 */
  async function runOp(op, expectedRevision) {
    pushOpEvent(op, "resolve");
    const g = store.get();
    const lock = g.ok ? (g.doc.previousLocks[op.themeId] || g.doc.locks[op.themeId] || null) : null;
    if (!g.ok) return finishOp(op, g.error);
    if (!lock) return finishOp(op, "no_previous");
    if (g.doc.revision !== expectedRevision) return finishOp(op, "revision_conflict");   /* 域 resolve() :826 */
    if (failTheme && op.themeId === failTheme) return finishOp(op, "offline");   /* 下载段失败口径（真域网络类错误码） */
    op.cancellable = false;   /* 域 commit 段不可取消（:1148 op.canc = false） */
    const r = await store.commit({ protocol: 1, expectedRevision: expectedRevision, themeId: op.themeId, lock }, { schemas: SCHEMAS });
    if (!r.ok) return finishOp(op, r.error);
    if (r.changed) broadcast(r.doc);   /* 域 cast：快照广播先于终态事件（finish :1062 只在其后推终态） */
    finishOp(op, null, { transferred: 0, cached: 0 });
  }
  function listing() {
    const g = store.get();
    const doc = g.ok ? g.doc : contract.defaults();
    const themes = THEME_IDS.map((id) => {
      const lock = doc.locks[id] || doc.previousLocks[id] || null;
      return { id, state: doc.activeThemeIds.indexOf(id) >= 0 ? "active" : lock ? "installed" : "available",
        installedVersion: lock ? lock.version : null, latest: null, bytes: { raw: 2235979, compressed: 476820 } };
    });
    /* 真域 :1511 口径：进行中与已结束记录都回报（own＝本窗口发起；已结束 cancellable=false）。 */
    const operations = [];
    for (const op of ops.values()) {
      operations.push({ operationId: op.operationId, themeId: op.themeId, intent: op.intent, stage: op.stage,
        seq: op.seq, received: op.received, total: op.total, cancellable: op.cancellable && !op.finished, own: true, error: op.error });
    }
    return { ok: true, themes, operations, settingsSchemas: clone(SCHEMAS), catalog: {}, channel: "stable", diagnostics: {} };
  }
  async function handle(action, payload) {
    calls.push({ action, payload: clone(payload) });
    if (action === "theme-get") {
      const r = store.get();
      return r.ok ? { ok: true, snapshot: r.doc } : { ok: false, error: r.error };
    }
    if (action === "theme-apply") {
      const r = await store.apply(payload, { schemas: SCHEMAS });
      if (!r.ok) return { ok: false, error: r.error };
      if (r.changed) broadcast(r.doc);
      return { ok: true, snapshot: r.doc, changed: !!r.changed };
    }
    if (action === "theme-prepare") {
      /* 受理校验（真域 prepare :1549 的本测试相关子集）＋同窗口单在途 busy 合同（:1552）。 */
      if (!payload || payload.protocol !== 1 || THEME_IDS.indexOf(payload.themeId) < 0 || payload.intent !== "apply"
        || !Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 0) return { ok: false, error: "invalid_request" };
      for (const op of ops.values()) if (!op.finished) return { ok: false, error: "busy" };
      const op = { operationId: "fake-op-" + (++seq), themeId: payload.themeId, intent: payload.intent, stage: "resolve",
        seq: 0, received: 0, total: 0, cancellable: true, own: true, error: null, finished: false, cx: false };
      ops.set(op.operationId, op);
      setTimeout(() => { runOp(op, payload.expectedRevision); }, 0);   /* 受理回执先交付，操作后行（域 prepare 同步回执、run() 异步） */
      return { ok: true, operationId: op.operationId };
    }
    if (action === "theme-cancel") {
      /* 最小应答：按 operationId／themeId 找本窗口未结束且可取消的操作，终态 cancelled（真域 finish :1053 的 cx 分支）。 */
      let hit = null;
      for (const op of ops.values()) {
        if (op.finished || !op.cancellable) continue;
        if ((payload && payload.operationId && op.operationId === payload.operationId)
          || (payload && payload.themeId && op.themeId === payload.themeId)) hit = op;
      }
      if (!hit) return { ok: false, error: "unknown_operation" };
      hit.cx = true;
      finishOp(hit, null);
      return { ok: true };
    }
    if (action === "theme-ready") return { ok: true };
    if (action === "theme-list") return listing();
    return { ok: false, error: "unavailable" };
  }
  return {
    calls, receipts,
    request(action, payload, done) {
      const id = "fake-req-" + (++seq);
      const p = handle(action, payload).then((result) => {
        receipts.push({ action, ok: !!(result && result.ok), error: (result && result.error) || null });
        done(result);
      }, () => {
        receipts.push({ action, ok: false, error: "io_error" });
        done({ ok: false, error: "io_error" });
      });
      const del = () => inflight.delete(p);
      inflight.add(p); p.then(del, del);
      return id;
    },
    /* 等全部在途回执交付（含链式新请求），供轮询条件前排水。 */
    async settle() { for (let i = 0; i < 400 && inflight.size; i++) await Promise.all([...inflight]).catch(() => {}); },
  };
}

async function settleUntil(world, fn, label, budgetMs = 20000) {
  const deadline = Date.now() + budgetMs;
  let hits = 0;
  for (;;) {
    await world.main.settle();
    if (fn()) { hits++; if (hits >= 2) return; } else hits = 0;
    if (Date.now() > deadline) throw new Error("等待超时（" + label + "）");
    await new Promise((r) => setTimeout(r, 30));
  }
}

/* 一套真链世界：临时目录真 store（种子落盘）→ 真客户端（theme-apply 直落 store.apply）→ 真面板。 */
async function makeWorld(t, seed, opts) {
  assert.equal(contract.validate(seed), true, "种子文档必须过真合同 validate");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "theme-preset-chain-"));
  t.after(() => { try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch (e) { } });
  fs.writeFileSync(path.join(dataRoot, "theme-config.json"), JSON.stringify(seed));
  const store = createThemeStore({ root: dataRoot, contract, python: PY });

  const lsStore = {};
  ctx.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
    setItem: (k, v) => { lsStore[k] = String(v); },
    removeItem: (k) => { delete lsStore[k]; },
  };
  ctx.state = { themePolicy: "auto", themeLink: 1 };
  ctx.persist = () => {};
  ctx.zuThemeSession = { policyChanged() {} };

  const target = {};
  let sink = null;
  /* progress 事件通道：真域 pushThemeEvent 把事件送进窗口的 __zusageThemeEvent（05-theme-client.js handleEvent）。 */
  const main = createFakeMain({ store, failTheme: opts && opts.failTheme || null,
    broadcast: (doc) => { if (sink) sink(doc); },
    event: (evt) => { try { target.__zusageThemeEvent(evt); } catch (e) { } } });
  const client = ctx.zuThemeCreateClient({
    target, request: main.request, lang: "zh",
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id),
    isAvailable: () => true,
  });
  sink = (doc) => { try { target.__zusageThemeSnapshot(clone(doc)); } catch (e) { } };
  client.start();
  await settleUntil({ main }, () => client.snapshot() !== null, "client 首份快照落地");

  const w = dom.dialogWorld();
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-chain"));
  const session = { status: () => ({ state: "idle" }) };
  const center = ctx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session, document: w.document, navigate: () => {} });
  assert.equal(center.open(), true);
  const stateTextOf = (id) => { const n = root.querySelector('[data-theme-state="' + id + '"]'); return n ? n.textContent : ""; };
  /* theme-list 回执已落地（目录态从「无目录」变为已装文案）再点预设，installed() 才判得准。 */
  await settleUntil({ main }, () => THEME_IDS.every((id) => stateTextOf(id).length > 0), "theme-list 目录落地");
  const world = {
    root, client, store, main, center,
    statusText() { const n = root.querySelector("[data-theme-status]"); return n ? n.textContent : ""; },
    comboNoteText() { const n = root.querySelector("[data-theme-combo-note]"); return n ? n.textContent : ""; },
    diffText() { const n = root.querySelector("[data-theme-combo-diff]"); return n ? n.textContent : ""; },
    errorTextOf(id) {
      const box = root.querySelector('[data-theme-error="' + id + '"]');
      if (!box || box.hidden) return "";
      const t = box.querySelector("[data-theme-error-text]");
      return t ? t.textContent : "";
    },
    click(sel) { const n = root.querySelector(sel); assert.ok(n, "节点存在：" + sel); root.dispatchEvent("click", n); },
    doc() { const r = store.get(); assert.equal(r.ok, true, "store 可读"); return r.doc; },
    settleUntil: (fn, label) => settleUntil(world, fn, label),
  };
  t.after(() => { try { center.close(); } catch (e) { } try { client.dispose(); } catch (e) { } });
  return world;
}

const SETTLED_STATUS = ["配置已同步。", "保存失败，请重试。"];

test("真链反例 1（验收线）：全关态应用预设「冬日」——未激活主题经 prepare 链逐个串行落锁，收口 CAS 成功，store 落 ['frostrink','snowtale']、面板无错误、备注「组合已应用。」", async (t) => {
  const world = await makeWorld(t, allOffSeed());
  world.click('[data-theme-preset="winter"]');
  world.click("[data-theme-combo-confirm]");
  /* 等待按真实时序推进：逐个 prepare（受理即回执、操作后行）→ 全部落锁后的收口 theme-apply → 整体回执与成功备注。 */
  await world.settleUntil(() => world.main.calls.filter((c) => c.action === "theme-prepare").length >= 2, "两个 theme-prepare 依次发出");
  await world.settleUntil(() => world.main.calls.some((c) => c.action === "theme-apply"), "全部落锁后收口 theme-apply 已发出");
  await world.settleUntil(() => world.comboNoteText() === "组合已应用。", "整体回执 ok 与成功备注落地");
  const preps = world.main.calls.filter((c) => c.action === "theme-prepare");
  assert.deepEqual(preps.map((c) => c.payload.themeId), ["snowtale", "frostrink"], "prepare 恰按链序各发一次（串行、无重试）");
  assert.equal(world.main.receipts.filter((r) => r.action === "theme-prepare").length, 2, "prepare 受理回执恰两笔");
  assert.ok(world.main.receipts.every((r) => r.ok), "无任何请求被 busy 等拒收（串行链不与同窗口单在途合同冲突）");
  const applyCalls = world.main.calls.filter((c) => c.action === "theme-apply");
  assert.equal(applyCalls.length, 1, "收口只发一次 theme-apply");
  const doc = world.doc();
  assert.deepEqual(doc.activeThemeIds, ["frostrink", "snowtale"], "最终 store 文档 activeThemeIds");
  assert.equal(doc.locks.snowtale.themeId, "snowtale", "snowtale 已落锁");
  assert.equal(doc.locks.frostrink.themeId, "frostrink", "frostrink 已落锁");
  assert.equal(doc.locks.snowtale.digest, LOCKS.snowtale.digest, "snowtale 落的就是 previousLocks 那把锁");
  assert.equal(doc.locks.frostrink.digest, LOCKS.frostrink.digest, "frostrink 落的就是 previousLocks 那把锁");
  for (const id of ["builtin.native", "snowtale", "frostrink", "obsidian"]) {
    assert.equal(world.errorTextOf(id), "", "错误区无文字：" + id);
  }
  assert.equal(world.statusText(), "配置已同步。", "状态行为成功文案");
  assert.equal(world.comboNoteText(), "组合已应用。", "备注为成功文案");
});

test("真链反例 2（验收线）：全关态应用「自然冬日」——三包逐个落锁激活、设置增量随收口 CAS 落盘，未列键保持 defaults", async (t) => {
  const world = await makeWorld(t, allOffSeed());
  world.click('[data-theme-preset="natural"]');
  world.click("[data-theme-combo-confirm]");
  await world.settleUntil(() => world.main.calls.filter((c) => c.action === "theme-prepare").length >= 3, "三个 theme-prepare 依次发出");
  await world.settleUntil(() => world.main.calls.some((c) => c.action === "theme-apply"), "全部落锁后收口 theme-apply 已发出");
  await world.settleUntil(() => world.comboNoteText() === "组合已应用。", "整体回执 ok 与成功备注落地");
  const preps = world.main.calls.filter((c) => c.action === "theme-prepare");
  assert.deepEqual(preps.map((c) => c.payload.themeId), ["snowtale", "frostrink", "obsidian"], "prepare 恰按链序各发一次（串行、无重试）");
  assert.ok(world.main.receipts.every((r) => r.ok), "无任何请求被 busy 等拒收（串行链不与同窗口单在途合同冲突）");
  const applyCalls = world.main.calls.filter((c) => c.action === "theme-apply");
  assert.equal(applyCalls.length, 1, "收口只发一次 theme-apply");
  const doc = world.doc();
  assert.deepEqual(doc.activeThemeIds, ["frostrink", "obsidian", "snowtale"], "三包全部激活");
  assert.equal(doc.locks.snowtale.themeId, "snowtale", "snowtale 已落锁");
  assert.equal(doc.locks.frostrink.themeId, "frostrink", "frostrink 已落锁");
  assert.equal(doc.locks.obsidian.themeId, "obsidian", "obsidian 已落锁");
  assert.equal(doc.revision, 5, "三次启用 commit＋一次收口 apply：revision 1 → 5");
  assert.equal(doc.settings.snowtale.weatherScene, "natural", "snowtale.weatherScene");
  assert.equal(doc.settings.frostrink.playlistMode, "order", "frostrink.playlistMode");
  assert.equal(doc.settings.obsidian.palette2, "arctic", "obsidian.palette2");
  /* 未列键保持 defaults（抽样：snowtale 的 density／frostrink 的 pl00W／obsidian 的 lightFx 均不在预设增量里）。 */
  assert.equal(doc.settings.snowtale.density, SCHEMAS.snowtale.defaults.density, "snowtale 未列键保持 defaults");
  assert.equal(doc.settings.frostrink.pl00W, SCHEMAS.frostrink.defaults.pl00W, "frostrink 未列键保持 defaults");
  assert.equal(doc.settings.obsidian.lightFx, SCHEMAS.obsidian.defaults.lightFx, "obsidian 未列键保持 defaults");
  for (const id of ["builtin.native", "snowtale", "frostrink", "obsidian"]) {
    assert.equal(world.errorTextOf(id), "", "错误区无文字：" + id);
  }
  assert.equal(world.statusText(), "配置已同步。", "状态行为成功文案");
  assert.equal(world.comboNoteText(), "组合已应用。", "备注为成功文案");
});

test("真链反例 3：「极光露营」预览差异只列会变的键——含 weatherScene／pl00Scene／palette2，不含「→ —」占位（预期红）", async (t) => {
  const world = await makeWorld(t, allOffSeed());
  world.click('[data-theme-preset="aurora"]');
  const text = world.diffText();
  assert.ok(text.includes("weatherScene"), "差异列出会变的键 weatherScene");
  assert.ok(text.includes("pl00Scene"), "差异列出会变的键 pl00Scene");
  assert.ok(text.includes("palette2"), "差异列出会变的键 palette2");
  assert.ok(!text.includes("→ —"), "未变键不得列成「旧值 → —」占位");
});

test("真链对照组：三包已激活时应用「极光露营」只改设置——真 store CAS 应用成功（现在就应绿）", async (t) => {
  const world = await makeWorld(t, allActiveSeed());
  world.click('[data-theme-preset="aurora"]');
  world.click("[data-theme-combo-confirm]");
  await world.settleUntil(() => SETTLED_STATUS.indexOf(world.statusText()) >= 0, "应用流程收敛（状态行到终态）");
  const doc = world.doc();
  assert.deepEqual(doc.activeThemeIds, ["frostrink", "obsidian", "snowtale"], "激活集不变");
  assert.equal(doc.revision, 2, "真 store 落盘 revision 前进（1 → 2）");
  assert.equal(doc.settings.snowtale.weatherScene, "aurora", "snowtale.weatherScene 落盘");
  assert.equal(doc.settings.frostrink.pl00Scene, 12, "frostrink.pl00Scene 落盘");
  assert.equal(doc.settings.obsidian.palette2, "aurora", "obsidian.palette2 落盘");
  for (const id of ["builtin.native", "snowtale", "frostrink", "obsidian"]) {
    assert.equal(world.errorTextOf(id), "", "错误区无文字：" + id);
  }
  assert.equal(world.statusText(), "配置已同步。", "状态行为成功文案");
});

test("真链用例 5：启用失败补偿——第二个启用 failed 终态后，已启用的第一包被补偿 CAS 停用回原状（activeThemeIds 回 []），组合收口 theme-apply 未发出，面板显示失败口径", async (t) => {
  const world = await makeWorld(t, allOffSeed(), { failTheme: "frostrink" });
  world.click('[data-theme-preset="winter"]');
  world.click("[data-theme-combo-confirm]");
  await world.settleUntil(() => world.main.calls.filter((c) => c.action === "theme-prepare").length >= 2, "两个 theme-prepare 依次发出（第二个失败前链停止）");
  await world.settleUntil(() => world.comboNoteText() === "组合应用失败，请重试。", "失败口径备注落地（补偿完成后）");
  const preps = world.main.calls.filter((c) => c.action === "theme-prepare");
  assert.deepEqual(preps.map((c) => c.payload.themeId), ["snowtale", "frostrink"], "第二个启用失败后不再有后续 prepare");
  assert.ok(world.main.receipts.every((r) => r.ok), "第二个启用是受理后的操作失败（failed 终态），不是受理被拒");
  const applyCalls = world.main.calls.filter((c) => c.action === "theme-apply");
  assert.equal(applyCalls.length, 1, "组合收口 theme-apply 未发出：只有一笔 theme-apply＝补偿 CAS");
  assert.deepEqual(applyCalls[0].payload.candidate.activeThemeIds, [], "补偿候选＝当前活动集去掉已启用包（停用还原）");
  assert.equal(applyCalls[0].payload.expectedRevision, 2, "补偿 CAS 钉在本次启用后的修订（draft.apply wantRev）");
  const doc = world.doc();
  assert.deepEqual(doc.activeThemeIds, [], "store 激活集回到原状（已启用的第一包被停用）");
  assert.deepEqual(Object.keys(doc.locks), [], "locks 回到原状（无残留锁）");
  assert.equal(doc.previousLocks.snowtale.digest, LOCKS.snowtale.digest, "snowtale 的锁回到 previousLocks");
  assert.equal(doc.previousLocks.frostrink.digest, LOCKS.frostrink.digest, "frostrink 从未落锁（失败的启用不落锁）");
  assert.ok(world.errorTextOf("frostrink").length > 0, "frostrink 卡错误区显示失败口径");
  assert.ok(world.errorTextOf("frostrink").indexOf("离线") >= 0, "错误文案按真域错误码映射（offline → 离线，无法连接主题源）");
  assert.equal(world.errorTextOf("snowtale"), "", "snowtale 卡错误区无文字");
  assert.equal(world.statusText(), "配置已同步。", "补偿落盘后状态行收敛");
});
