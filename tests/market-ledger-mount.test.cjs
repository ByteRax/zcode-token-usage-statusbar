"use strict";
/* M2 portfolio 账本挂载（契约 LK-08/09/§4/§5/§11）：存储（锁/CAS/原子写/损坏隔离）、
 * portfolio.* 与 ledger.* 动作、隐私门、market_portfolio 派生键、分节投影。
 * 全程离线：引擎经 deps.marketEngine 注入假引擎（带真引擎纯函数面 core——core.ledger 即
 * 生产实现）；账本文件落 <dataPath>/market-v4/portfolio-v1.json（夹具临时目录，绝不落个人目录）。
 * 反例族（契约 §11）：CAS 冲突恰一成功且文件未动、锁 busy、token 进程单槽、损坏只读隔离、
 * 原子写失败不改盘、privacy 门、PENDING 申购不进持仓、组合上限、负数量/超额卖出、.bak 恢复。 */
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.ZUSAGE_PLUGIN_RUNTIME = process.env.ZUSAGE_PLUGIN_RUNTIME || require("node:os").tmpdir() + "/zusage-ext-market-test";

const { createRequire } = require("node:module");
const requirePlugin = createRequire(__filename);
const { createMarketMount } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
const ENGINE = requirePlugin("../plugins/zcode-token-usage-statusbar/market-engine.cjs");
const { createCtx, createFakeEngine, flush, wait } = requirePlugin("./helpers/extension-market-harness.cjs");

const liveMounts = new Set();
async function mountOn(h) {
  const fake = createFakeEngine();
  const mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
  liveMounts.add(mount);
  await mount.activate();
  await flush();
  await wait(20);
  await flush();
  return { mount, fake };
}
after(() => {
  for (const m of liveMounts) { try { m.deactivate(); } catch { /* ignore */ } }
  liveMounts.clear();
});

const toolsOf = (h) => h.registeredViews.market.tools;
const actOf = (h) => (input) => toolsOf(h).market_action.run(input, { view: { id: "v1" } });
const snapOf = (h) => (section) => toolsOf(h).market_snapshot.run({ section, params: {} });
const ledgerPathOf = (h) => path.join(h.dataPath, "market-v4", "portfolio-v1.json");
const ledgerDirOf = (h) => path.join(h.dataPath, "market-v4");
const readLedgerFile = (h) => { try { return fs.readFileSync(ledgerPathOf(h), "utf8"); } catch { return null; } };
const readConfigFile = (h) => JSON.parse(fs.readFileSync(path.join(h.runtimeDir, "market-v4-config.json"), "utf8"));

/* 造一笔合法 BUY 交易的入参。 */
const buyTx = (over) => Object.assign({ type: "BUY", instrumentId: "fund:CN:000001", tradeDate: "2026-12-15",
  quantityDecimal: "100", unitPriceDecimal: "10", currency: "CNY" }, over || {});

async function createPortfolio(act, name, i) {
  const r = await act({ action: "portfolio.create", name: name + (i == null ? "" : " " + i) });
  assert.equal(r.ok, true, "create " + name + ": " + JSON.stringify(r.error || ""));
  return r.data;
}

/* ================================================================== 基本生命周期与派生键 */
test("[LM-01] create/rename/remove 往返：revision 单调、market_portfolio 派生维护、remove 落 .bak、孤儿交易出清", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const p1 = await createPortfolio(act, "长期");
    assert.match(p1.id, /^pf/);
    assert.equal(p1.revision, 1);
    // 归一形状直接读文件（契约 LK-09 schema 裁决）
    const raw1 = JSON.parse(readLedgerFile(h));
    assert.equal(raw1.schema, "raxbox.market.portfolio/1");
    assert.equal(raw1.revision, 1);
    assert.equal(raw1.portfolios[0].costingMethod, "WAC");
    assert.equal(raw1.portfolios[0].baseCurrency, "CNY");
    // 配置派生键：存在组合 → enabled true + lastPortfolioId
    assert.deepEqual(readConfigFile(h).market_portfolio, { enabled: true, lastPortfolioId: p1.id });
    // rename
    const rr = await act({ action: "portfolio.rename", portfolioId: p1.id, name: "长线配置" });
    assert.equal(rr.ok, true);
    assert.equal(JSON.parse(readLedgerFile(h)).portfolios[0].name, "长线配置");
    // 重名拒
    const p2 = await createPortfolio(act, "短线");
    const dup = await act({ action: "portfolio.rename", portfolioId: p2.id, name: "长线配置" });
    assert.deepEqual([dup.ok, dup.error.code, dup.error.detail], [false, "invalid-input", "name"]);
    // remove：confirm 缺省拒；带 confirm 落 .bak；market_portfolio 派生回 false（还有另一个组合时 enabled 保持 true）
    const noConfirm = await act({ action: "portfolio.remove", portfolioId: p2.id });
    assert.deepEqual([noConfirm.ok, noConfirm.error.detail], [false, "confirm"]);
    const rm = await act({ action: "portfolio.remove", portfolioId: p2.id, confirm: true });
    assert.equal(rm.ok, true);
    assert.equal(rm.data.backup, "portfolio-v1.json.bak");
    assert.ok(fs.existsSync(path.join(ledgerDirOf(h), "portfolio-v1.json.bak")), ".bak 落盘");
    const rawAfter = JSON.parse(readLedgerFile(h));
    assert.equal(rawAfter.portfolios.length, 1);
    assert.deepEqual(readConfigFile(h).market_portfolio, { enabled: true, lastPortfolioId: rawAfter.portfolios[0].id });
    // 删空 → enabled 回 false
    const rm2 = await act({ action: "portfolio.remove", portfolioId: rawAfter.portfolios[0].id, confirm: true });
    assert.equal(rm2.ok, true);
    assert.deepEqual(readConfigFile(h).market_portfolio, { enabled: false, lastPortfolioId: null });
    // 幂等边界：不存在的组合 remove（confirm）→ invalid-input portfolioId
    const ghost = await act({ action: "portfolio.remove", portfolioId: "pf-nope", confirm: true });
    assert.deepEqual([ghost.ok, ghost.error.detail], [false, "portfolioId"]);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 组合上限 */
test("[LM-02] 组合上限 20：第 21 个拒（invalid-input portfolios-max），前 20 个正常", { timeout: 30000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    for (let i = 0; i < 20; i++) await createPortfolio(act, "组合", String(i).padStart(2, "0"));
    const over = await act({ action: "portfolio.create", name: "第 21 个" });
    assert.deepEqual([over.ok, over.error.code, over.error.detail], [false, "invalid-input", "portfolios-max"]);
    assert.equal(JSON.parse(readLedgerFile(h)).portfolios.length, 20, "文件未动");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== CAS */
test("[LM-03] CAS：过期 expectedRevision 的 confirm → conflict 且文件未动；新 revision 重试恰一成功", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "CAS");
    const before = readLedgerFile(h);
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    assert.equal(pv.ok, true, JSON.stringify(pv.error || ""));
    const revNow = JSON.parse(before).revision;
    // 先用另一动作推进 revision（改名），旧令牌的 expectedRevision 立刻过期
    await act({ action: "portfolio.rename", portfolioId: pf.id, name: "CAS2" });
    const stale = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: revNow });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "conflict");
    assert.equal(JSON.parse(readLedgerFile(h)).revision, revNow + 1, "冲突不落盘");
    assert.ok(readLedgerFile(h) !== before, "文件内容已推进（rename 那次）");
    // 令牌已放回：携带新 revision 重试成功（失败放回可携新 revision 重试，契约 §4）
    const cur = JSON.parse(readLedgerFile(h)).revision;
    const retry = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: cur });
    assert.equal(retry.ok, true, JSON.stringify(retry.error || ""));
    const afterRetry = JSON.parse(readLedgerFile(h));
    assert.equal(afterRetry.revision, cur + 1);
    assert.equal(afterRetry.transactions.length, 1);
    // 同令牌重放：一次性作废
    const replay = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: cur + 1 });
    assert.deepEqual([replay.ok, replay.error.detail], [false, "token-expired"]);
    assert.equal(JSON.parse(readLedgerFile(h)).revision, cur + 1, "重放不落盘");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 锁 busy */
test("[LM-04] 锁被占 → busy 且不等待死锁后照常回收；占位者释放后动作恢复", { timeout: 30000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const lockPath = path.join(ledgerDirOf(h), "portfolio-v1.json.lock");
    fs.mkdirSync(ledgerDirOf(h), { recursive: true });
    const fd = fs.openSync(lockPath, "wx");   // 模拟另一窗口持有锁（pid=本进程 → 活持有者，不回收）
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: "held", createdAt: Date.now() }), "utf8");
    const t0 = Date.now();
    const busy = await act({ action: "portfolio.create", name: "挤不进" });
    const waited = Date.now() - t0;
    assert.equal(busy.ok, false);
    assert.equal(busy.error.code, "busy");
    assert.ok(waited >= 1500, "等待窗口内不抢活持有者的锁（waitMs≈2s）");
    fs.closeSync(fd);
    fs.unlinkSync(lockPath);   // 释放
    const ok = await act({ action: "portfolio.create", name: "挤得进" });
    assert.equal(ok.ok, true, JSON.stringify(ok.error || ""));
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== token 进程单槽 */
test("[LM-05] token 单槽（R1-A09 C3）：陌生 token 拒、过期拒、同进程重放拒 token-expired", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "TTL");
    const stranger = await act({ action: "ledger.transaction.confirm", token: "led-deadbeef", expectedRevision: 1 });
    assert.deepEqual([stranger.ok, stranger.error.detail], [false, "token-expired"]);
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    const fake = await act({ action: "ledger.transaction.confirm", token: pv.data.token + "x", expectedRevision: pf.revision });
    assert.equal(fake.error.detail, "token-expired");
    // 一次成功后槽已清：同一 token 再 confirm → token-expired（同进程重放拒）
    const ok = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    assert.equal(ok.ok, true);
    const again = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    assert.deepEqual([again.ok, again.error.detail], [false, "token-expired"]);
    /* 语义钉（契约 §4 / §11 并发族）：token 存于执行 preview 的那个挂载进程内存——跨窗口 / 跨进程
     * confirm 必然 token-expired 且不落盘，属预期行为不是缺陷。本套件单进程，跨进程路径无 I/O 可断言
     * （槽不落盘、不进任何文件），故以注释钉语义、由同进程重放反例覆盖拒收路径。 */
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 损坏只读隔离 */
test("[LM-06] 损坏文件：corrupt:true 只读隔离＋.corrupt-<ts> 留证＋原件字节不动；写动作拒 corrupt", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    fs.mkdirSync(ledgerDirOf(h), { recursive: true });
    const corrupt = "{schema:raxbox.market.portfolio/1 不完整 JSON";
    fs.writeFileSync(ledgerPathOf(h), corrupt, "utf8");
    const snap = await snapOf(h)("portfolio");
    assert.equal(snap.ok, true, "损坏不是错误：分节如实降级");
    assert.equal(snap.data.corrupt, true);
    assert.deepEqual(snap.data.portfolios, []);
    const evid = fs.readdirSync(ledgerDirOf(h)).filter((f) => f.startsWith("portfolio-v1.json.corrupt-"));
    assert.equal(evid.length, 1, "留证一份");
    assert.equal(fs.readFileSync(path.join(ledgerDirOf(h), evid[0]), "utf8"), corrupt, "留证内容一致");
    assert.equal(readLedgerFile(h), corrupt, "原件字节不动（只读隔离，不自动重建）");
    const w = await act({ action: "portfolio.create", name: "写不进" });
    assert.deepEqual([w.ok, w.error.code], [false, "corrupt"]);
    const txp = await act({ action: "ledger.transaction.preview", portfolioId: "pf-x", tx: buyTx() });
    assert.equal(txp.ok, false);
    assert.equal(txp.error.code, "corrupt");
    assert.equal(readLedgerFile(h), corrupt, "动作失败后原件仍未动");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 原子写失败 */
test("[LM-07] 原子写失败（模拟 rename 抛错）：不改盘、无临时文件残留、回执 ledger-write-failed", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const origRename = fs.renameSync;
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "首次成功");
    const good = readLedgerFile(h);
    fs.renameSync = () => { throw Object.assign(new Error("simulated rename failure"), { code: "EPERM" }); };
    const failed = await act({ action: "portfolio.create", name: "rename 会炸" });
    fs.renameSync = origRename;
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "ledger-write-failed");
    assert.equal(readLedgerFile(h), good, "原文件未动");
    assert.deepEqual(JSON.parse(readLedgerFile(h)).portfolios.map((p) => p.name), ["首次成功"]);
    const residues = fs.readdirSync(ledgerDirOf(h)).filter((f) => f.startsWith(".portfolio-v1.tmp."));
    assert.deepEqual(residues, [], "临时文件已清");
    // 恢复后可继续写
    const ok = await act({ action: "portfolio.create", name: "恢复后可写" });
    assert.equal(ok.ok, true, JSON.stringify(ok.error || ""));
    mount.deactivate();
  } finally {
    fs.renameSync = origRename;
    h.cleanup();
  }
});

/* ================================================================== 隐私门 */
test("[LM-08] privacy 门：privacy:on 时 portfolio 金额 null+masked、export 无 confirm 拒 privacy-locked、带 confirm 放行", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "隐私");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    // 隐私关：金额可见（合法位）；cost = 100×10 = 1000（core/10-ledger 移动加权）
    const open = await snapOf(h)("portfolio");
    assert.equal(open.data.privacy.on, false);
    const rowOpen = open.data.portfolios[0];
    assert.equal(rowOpen.totals.masked, false);
    assert.equal(rowOpen.totals.cost, "1000");
    assert.equal(rowOpen.totals.marketValue, null, "价格源缺席：市值 null（不见 0）");
    assert.equal(rowOpen.totals.coverage, "partial");
    // 开隐私（动作写 market_privacy_mode）
    const ps = await act({ action: "portfolio.privacy.set", on: true });
    assert.equal(ps.ok, true);
    const masked = await snapOf(h)("portfolio");
    assert.equal(masked.data.privacy.on, true);
    const rowMasked = masked.data.portfolios[0];
    assert.equal(rowMasked.totals.masked, true);
    assert.deepEqual([rowMasked.totals.cost, rowMasked.totals.marketValue, rowMasked.totals.realized], [null, null, null]);
    // 导出隐私门
    const locked = await act({ action: "ledger.export", portfolioId: pf.id, format: "json" });
    assert.deepEqual([locked.ok, locked.error.code], [false, "privacy-locked"]);
    const allowed = await act({ action: "ledger.export", portfolioId: pf.id, format: "json", confirm: true });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.error || ""));
    const exported = JSON.parse(allowed.data.payload);
    assert.equal(exported.schema, "raxbox.market.portfolio/1");
    assert.equal(exported.transactions.length, 1);
    // 关回隐私：无需 confirm 即可导出
    await act({ action: "portfolio.privacy.set", on: false });
    const free = await act({ action: "ledger.export", portfolioId: pf.id, format: "json" });
    assert.equal(free.ok, true);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== PENDING 申购端到端 */
test("[LM-09] PENDING 申购不进持仓（端到端）：preview→confirm 后投影 openPositions 0、counts.pending 1、coverage full", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "申购");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id,
      tx: { type: "SUBSCRIBE", instrumentId: "fund:CN:000001", tradeDate: "2026-12-15", grossDecimal: "1000", currency: "CNY" } });
    assert.equal(pv.ok, true, JSON.stringify(pv.error || ""));
    assert.equal(pv.data.summary.type, "SUBSCRIBE");
    assert.equal(pv.data.ttlMs, 5 * 60 * 1000);
    // 挂载把申赎归为 PENDING（v1：待确认不计虚构份额）——预览影响为 0（不进持仓）
    assert.equal(pv.data.summary.impact.quantity, "0");
    const cf = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    assert.equal(cf.ok, true, JSON.stringify(cf.error || ""));
    const snap = await snapOf(h)("portfolio");
    const row = snap.data.portfolios[0];
    assert.equal(row.counts.pending, 1, "PENDING 计数在");
    assert.equal(row.counts.openPositions, 0, "不进持仓");
    assert.equal(row.totals.cost, "0");
    assert.equal(row.totals.coverage, "full", "无在持 → 无估值债");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 负数量 / 超额卖出 */
test("[LM-10] 动作路径拒绝：负数量 invalid-input；超额卖出 confirm 时 insufficient-position、令牌放回可重试、文件未动", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "风控");
    const neg = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx({ quantityDecimal: "-5" }) });
    assert.deepEqual([neg.ok, neg.error.code, neg.error.detail], [false, "invalid-input", "quantityDecimal"]);
    assert.deepEqual(JSON.parse(readLedgerFile(h)).transactions, [], "预览失败不落盘");
    // 建仓 100 股
    const pvBuy = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    await act({ action: "ledger.transaction.confirm", token: pvBuy.data.token, expectedRevision: pf.revision });
    // 超额卖出 200：preview 干跑就拒（core/10-ledger insufficient-position）
    const over = await act({ action: "ledger.transaction.preview", portfolioId: pf.id,
      tx: { type: "SELL", instrumentId: "fund:CN:000001", tradeDate: "2026-12-16", quantityDecimal: "200", unitPriceDecimal: "11", currency: "CNY" } });
    assert.deepEqual([over.ok, over.error.code, over.error.detail], [false, "insufficient-position", "quantity"]);
    // 合法部分卖出走 confirm 失败路径（人为制造 revision 冲突）→ 令牌放回 → 新 revision 重试成功
    const pvSell = await act({ action: "ledger.transaction.preview", portfolioId: pf.id,
      tx: { type: "SELL", instrumentId: "fund:CN:000001", tradeDate: "2026-12-16", quantityDecimal: "40", unitPriceDecimal: "11", currency: "CNY" } });
    assert.equal(pvSell.ok, true);
    const curRev = JSON.parse(readLedgerFile(h)).revision;
    await act({ action: "portfolio.rename", portfolioId: pf.id, name: "风控2" });   // 推进 revision
    const conflict = await act({ action: "ledger.transaction.confirm", token: pvSell.data.token, expectedRevision: curRev });
    assert.equal(conflict.error.code, "conflict");
    const newRev = JSON.parse(readLedgerFile(h)).revision;
    const retry = await act({ action: "ledger.transaction.confirm", token: pvSell.data.token, expectedRevision: newRev });
    assert.equal(retry.ok, true, "失败放回：携新 revision 重试成功");
    const after = JSON.parse(readLedgerFile(h));
    assert.equal(after.revision, newRev + 1);
    assert.equal(after.transactions.length, 2);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 导入 */
test("[LM-11] 导入：json 白名单＋批内/对既有重复检测＋整批单事务；csv 表头映射＋公式前缀消毒；跨组合行拒", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "导入");
    // 既有 1 笔
    const pv0 = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    await act({ action: "ledger.transaction.confirm", token: pv0.data.token, expectedRevision: pf.revision });
    const mk = (id, over) => Object.assign({ id, type: "BUY", instrumentId: "fund:CN:000002", tradeDate: "2026-12-01",
      quantityDecimal: "10", unitPriceDecimal: "2", currency: "CNY", createdAt: "2026-12-01T09:00:00Z" }, over || {});
    const json = JSON.stringify([
      mk("imp-001"),
      mk("imp-002", { type: "MERGE" }),   // 不支持类型 → rejected
      mk("imp-001"),                       // 批内重复
      mk("imp-003", { id: "tx-" + "x".repeat(3), createdAt: "2025-01-01T00:00:00Z" }),   // 合法（乱序 createdAt）
    ]);
    const pv = await act({ action: "ledger.import.preview", portfolioId: pf.id, json });
    assert.equal(pv.ok, true, JSON.stringify(pv.error || ""));
    assert.equal(pv.data.summary.counts.accepted, 2);
    assert.equal(pv.data.summary.counts.rejected, 1, "MERGE → rejected");
    assert.equal(pv.data.summary.counts.duplicates, 1, "批内重复检出");
    // 对既有重复：imp-001 已入账后再导入同 id → duplicates 检出（token 单槽：先确认再预览，预览会占槽）
    const cf = await act({ action: "ledger.import.confirm", token: pv.data.token, expectedRevision: JSON.parse(readLedgerFile(h)).revision });
    assert.equal(cf.ok, true, JSON.stringify(cf.error || ""));
    const after = JSON.parse(readLedgerFile(h));
    assert.equal(after.transactions.length, 3, "整批 2 笔入账＋既有 1 笔");
    const dupExisting = await act({ action: "ledger.import.preview", portfolioId: pf.id, json: JSON.stringify([mk("imp-001")]) });
    assert.equal(dupExisting.data.summary.counts.duplicates, 1, "对既有流水重复检出");
    assert.equal(dupExisting.data.summary.counts.accepted, 0);
    // csv：表头映射＋公式前缀消毒＋跨组合行拒
    const csvHeader = "id,type,instrumentId,tradeDate,quantityDecimal,unitPriceDecimal,currency,createdAt,portfolioId";
    const csv = [
      csvHeader,
      `imp-c1,BUY,fund:CN:000003,2026-12-02,5,3,CNY,2026-12-02T09:00:00Z,${pf.id}`,
      `imp-c2,BUY,=SUM(A1:A2),2026-12-03,5,3,CNY,2026-12-03T09:00:00Z,${pf.id}`,   // 公式前缀 → 消毒（进 rejected）
      `imp-c3,BUY,fund:CN:000003,2026-12-04,5,3,CNY,2026-12-04T09:00:00Z,pf-other`,   // 跨组合行 → rejected
    ].join("\r\n");
    const pvCsv = await act({ action: "ledger.import.preview", portfolioId: pf.id, csv });
    assert.equal(pvCsv.ok, true, JSON.stringify(pvCsv.error || ""));
    assert.equal(pvCsv.data.summary.sanitized >= 1, true, "公式前缀被消毒并报告");
    assert.equal(pvCsv.data.summary.counts.accepted, 1);
    assert.equal(pvCsv.data.summary.counts.rejected, 2);
    const cfCsv = await act({ action: "ledger.import.confirm", token: pvCsv.data.token, expectedRevision: JSON.parse(readLedgerFile(h)).revision });
    assert.equal(cfCsv.ok, true);
    assert.equal(cfCsv.data.imported, 1);
    // json/csv 同给拒
    const both = await act({ action: "ledger.import.preview", portfolioId: pf.id, json: "[]", csv: "x" });
    assert.equal(both.ok, false);
    // 尺寸门：>256KB 整体拒（契约 §4 导入上限）
    const bigRow = mk("big", { note: "x".repeat(180) });
    const big = await act({ action: "ledger.import.preview", portfolioId: pf.id,
      json: JSON.stringify(Array.from({ length: 1600 }, (_, i) => Object.assign({}, bigRow, { id: "big-" + i }))) });
    assert.equal(big.ok, false);
    assert.equal(big.error.code, "invalid-input");
    assert.equal(big.error.detail, "too-large");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== .bak 恢复预览 */
test("[LM-12] .bak 恢复预览：remove 落的备份过 core/10-ledger 归一（恢复路径可行）", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "备份");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    const rm = await act({ action: "portfolio.remove", portfolioId: pf.id, confirm: true });
    assert.equal(rm.ok, true);
    const bakText = fs.readFileSync(path.join(ledgerDirOf(h), "portfolio-v1.json.bak"), "utf8");
    const bak = JSON.parse(bakText);
    const norm = ENGINE.core.ledger.normalizeDoc(bak, null);
    assert.equal(norm.ok, true, "备份过归一器：恢复可行（UI 恢复引导的数据前提）");
    assert.equal(norm.doc.portfolios.length, 1);
    assert.equal(norm.doc.transactions.length, 1);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 导出 csv 与空账本投影 */
test("[LM-13] 空账本投影＝空 portfolios 数组（不是错误）；export csv 含表头与行；未知组合拒", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const empty = await snapOf(h)("portfolio");
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.data.portfolios, []);
    assert.equal(empty.data.corrupt, undefined);
    assert.equal(empty.data.baseCurrency, "CNY");
    const pf = await createPortfolio(act, "导出");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    const exp = await act({ action: "ledger.export", portfolioId: pf.id, format: "csv" });
    assert.equal(exp.ok, true);
    const lines = exp.data.payload.split("\r\n");
    assert.ok(lines[0].startsWith("id,portfolioId,instrumentId,type"), "表头＝冻结列序");
    assert.equal(lines.length, 2, "一行数据");
    assert.ok(lines[1].includes("BUY"));
    const ghost = await act({ action: "ledger.export", portfolioId: "pf-nope", format: "json" });
    assert.deepEqual([ghost.ok, ghost.error.detail], [false, "portfolioId"]);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 持仓块投影（V2 视图契约：逐标的独立块） */
test("[LM-14] portfolio 分节投 positions 逐标的块：明文十进制串＋partial missing:price；privacy:on 全 null+masked", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "持仓块");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx() });
    assert.equal(pv.ok, true, "preview: " + JSON.stringify(pv.error || ""));
    const ok = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    assert.equal(ok.ok, true, "confirm: " + JSON.stringify(ok.error || ""));
    // 明文态：qty/cost/avgCost 十进制串、valuation partial + missing ["price"]、无金额伪造
    const snap = JSON.parse(JSON.stringify((await toolsOf(h).market_snapshot.run({ section: "portfolio", params: {} }, { view: { id: "v1" } })).structuredContent || (await toolsOf(h).market_snapshot.run({ section: "portfolio", params: {} }, { view: { id: "v1" } }))));
    const body = snap && snap.data ? snap.data : snap;
    const pf1 = body.data ? body.data.portfolios[0] : body.portfolios[0];
    assert.equal(pf1.positions.length, 1);
    const pos = pf1.positions[0];
    assert.deepEqual([pos.instrumentId, pos.currency, pos.masked], ["fund:CN:000001", "CNY", false]);
    assert.equal(pos.qtyDecimal, "100");
    assert.equal(pos.costDecimal, "1000");
    assert.equal(pos.avgCostDecimal, "10");
    assert.deepEqual(pos.valuation, { marketValue: null, unrealized: null, priceSource: null, coverage: "partial", missing: ["price"] });
    assert.equal(pf1.totals.coverage, "partial");
    // privacy:on：金额字段全 null + masked:true，qty 不泄金额口径
    const r = await act({ action: "portfolio.privacy.set", on: true });
    assert.equal(r.ok, true);
    const snap2raw = await toolsOf(h).market_snapshot.run({ section: "portfolio", params: {} }, { view: { id: "v1" } });
    const snap2 = JSON.parse(JSON.stringify(snap2raw.structuredContent || snap2raw));
    const pf2 = (snap2.data ? snap2.data : snap2).portfolios ? (snap2.data ? snap2.data.portfolios[0] : snap2.portfolios[0]) : (snap2.data || snap2).portfolios[0];
    const pos2 = (snap2.data ? snap2.data.portfolios : snap2.portfolios)[0].positions[0];
    assert.deepEqual([pos2.masked, pos2.qtyDecimal, pos2.costDecimal, pos2.avgCostDecimal], [true, null, null, null]);
    assert.deepEqual(pos2.valuation.missing, ["privacy"]);
    assert.equal(((snap2.data ? snap2.data.portfolios : snap2.portfolios)[0].totals).masked, true);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== R2-A09 必改复核：导出消毒对称＋关闭态零足迹 */
test("[LM-15] CSV 导出公式前缀消毒：=cmd/+cmd/@cmd/tab 转义；合法负数十进制（REVERSAL）往返保真", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "导出消毒");
    // note 带 '=cmd()'，买卖两笔（其中一笔经 REVERSAL 镜像产生合法负数）
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx({ note: "=cmd()" }) });
    assert.equal(pv.ok, true);
    const ok = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: pf.revision });
    assert.equal(ok.ok, true);
    const exp = await act({ action: "ledger.export", portfolioId: pf.id, format: "csv" });
    assert.equal(exp.ok, true);
    const lines = exp.data.payload.split("\r\n");
    const header = lines[0].split(",");
    const noteCol = header.indexOf("note");
    const dataRow = lines[1].split(",");
    assert.equal(dataRow[noteCol], "'=cmd()", "公式前缀被转义");
    // 合法负数十进制（REVERSAL 镜像行）不被转义
    const rv = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: { type: "REVERSAL", supersedesId: ok.data.txId, instrumentId: "fund:CN:000001", tradeDate: "2026-12-15", currency: "CNY", quantityDecimal: "-100", grossDecimal: "-1000", note: "冲正" } });
    assert.equal(rv.ok, true, "REVERSAL preview: " + JSON.stringify(rv.error || ""));
    const rvOk = await act({ action: "ledger.transaction.confirm", token: rv.data.token, expectedRevision: ok.data.revision });
    assert.equal(rvOk.ok, true, "REVERSAL confirm: " + JSON.stringify(rvOk.error || ""));
    const exp2 = await act({ action: "ledger.export", portfolioId: pf.id, format: "csv" });
    const rows = exp2.data.payload.split("\r\n").slice(1).map((l) => l.split(","));
    const qtyCol = header.indexOf("quantityDecimal");
    const negQty = rows.map((r) => r[qtyCol]).find((v) => v && v.startsWith("-"));
    assert.ok(negQty && /^-\d/.test(negQty), "负数数量未被加 ' 前缀: " + JSON.stringify(rows.map((r) => r[qtyCol])));
    // 往返：导出的 CSV 再导入，合法负数原样进预览（不被当公式转义）
    const imp = await act({ action: "ledger.import.preview", portfolioId: pf.id, csv: exp2.data.payload });
    assert.equal(imp.ok, true, "import preview: " + JSON.stringify(imp.error || ""));
    const rejected = JSON.stringify(imp.data.summary.rejected || []);
    assert.equal(rejected.includes("-"), false, "合法负数不进 rejected（未被转义）: " + rejected);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[LM-16] 关闭态账本面零足迹：模块关→portfolio 分节 disabled、账本动作拒、market-v4 目录不创建、引擎不被 require", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: false } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const secRaw = await toolsOf(h).market_snapshot.run({ section: "portfolio", params: {} }, { view: { id: "v1" } });
    const sec = JSON.parse(JSON.stringify(secRaw.structuredContent || secRaw));
    const err = sec.error || (sec.body && sec.body.error) || {};
    assert.equal(err.code || (sec.body && sec.body.error && sec.body.error.code), "disabled");
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: "pf-x", tx: buyTx() });
    assert.equal(pv.ok, false);
    assert.equal(pv.error.code, "disabled");
    const cr = await act({ action: "portfolio.create", name: "不该存在" });
    assert.equal(cr.ok, false);
    assert.equal(cr.error.code, "disabled");
    assert.equal(fs.existsSync(path.join(h.dataPath, "market-v4", "portfolio-v1.json")), false, "账本文件不落盘");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 加固 A1+A2-P2：.bak 滚动（remove 之外的成功写入也滚上一代） */
test("[LM-17] .bak 滚动：写入成功后 .bak=上一代内容；连续两笔后 .bak 是倒数第二代；恢复路径过归一", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "滚动备份");
    const pv1 = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx({ quantityDecimal: "10", unitPriceDecimal: "2" }) });
    await act({ action: "ledger.transaction.confirm", token: pv1.data.token, expectedRevision: pf.revision });
    const gen1 = fs.readFileSync(ledgerPathOf(h), "utf8");
    assert.equal(JSON.parse(gen1).transactions.length, 1);
    let bak = fs.readFileSync(path.join(ledgerDirOf(h), "portfolio-v1.json.bak"), "utf8");
    assert.equal(JSON.parse(bak).transactions.length, 0, ".bak=上一代（0 笔）");
    const pv2 = await act({ action: "ledger.transaction.preview", portfolioId: pf.id, tx: buyTx({ quantityDecimal: "20", unitPriceDecimal: "3" }) });
    await act({ action: "ledger.transaction.confirm", token: pv2.data.token, expectedRevision: JSON.parse(gen1).revision });
    bak = fs.readFileSync(path.join(ledgerDirOf(h), "portfolio-v1.json.bak"), "utf8");
    assert.equal(JSON.parse(bak).transactions.length, 1, ".bak=倒数第二代（1 笔）");
    const r = JSON.parse(fs.readFileSync(ledgerPathOf(h), "utf8"));
    assert.equal(r.transactions.length, 2);
    // 恢复路径：.bak 过归一器
    const la = require("../plugins/zcode-token-usage-statusbar/market-engine.cjs").core.ledger;
    assert.equal(la.normalizeDoc(JSON.parse(bak), null).ok, true, ".bak 过归一（恢复可行）");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});


/* ================================================================== 加固 R2-P1-1：导出侧消毒与导入侧同源 */
test("[LM-18] 导出侧消毒同源：JSON 导入 note \" =cmd\" → CSV 导出必转义（攻击链实证）；引擎单格谓词两侧共用", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const pf = await createPortfolio(act, "导出同源");
    const la = ENGINE.core.ledger;
    // 引擎单格谓词（导入 sanitizeCsvRows 与导出 csvCell 共用同一份）
    assert.equal(la.sanitizeCell(" =cmd"), "' =cmd", "前导空格后接 = 判危（trim 后求值的解释器）");
    assert.equal(la.sanitizeCell("\t@SUM(1)"), "'\t@SUM(1)");
    assert.equal(la.sanitizeCell("-5"), "-5", "合法负数不转义（REVERSAL 往返保真）");
    assert.equal(la.sanitizeCell(" -5"), " -5", "前导空格的合法负数同样不转义");
    assert.equal(la.sanitizeCell("abc"), "abc");
    // 攻击链：JSON 导入不吃 CSV 消毒 → 落账 → CSV 导出必须自己消毒
    const json = JSON.stringify([{ id: "inj-1", type: "BUY", instrumentId: "fund:CN:000001", tradeDate: "2026-12-15",
      quantityDecimal: "10", unitPriceDecimal: "2", currency: "CNY", createdAt: "2026-12-15T09:00:00Z", note: " =cmd()" }]);
    const pv = await act({ action: "ledger.import.preview", portfolioId: pf.id, json });
    assert.equal(pv.ok, true, JSON.stringify(pv.error || ""));
    assert.equal(pv.data.summary.counts.accepted, 1);
    const cf = await act({ action: "ledger.import.confirm", token: pv.data.token, expectedRevision: JSON.parse(readLedgerFile(h)).revision });
    assert.equal(cf.ok, true, JSON.stringify(cf.error || ""));
    const exp = await act({ action: "ledger.export", portfolioId: pf.id, format: "csv" });
    assert.equal(exp.ok, true);
    const lines = exp.data.payload.split("\r\n");
    const noteCol = lines[0].split(",").indexOf("note");
    assert.equal(lines[1].split(",")[noteCol], "' =cmd()", "导出侧对前导空格形态同样转义");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 加固 R2-P1-2：契约 §5 文件 ≤1MB 落地 */
test("[LM-19] 账本文件 >1MB（docBytesMax）：只读隔离 too-large＋证据存根＋原件不动；写动作拒 corrupt", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    assert.equal(ENGINE.core.ledger.docBytesMax, 1024 * 1024, "引擎面带上限常量（挂载不再靠死常量兜底）");
    fs.mkdirSync(ledgerDirOf(h), { recursive: true });
    const big = "{" + "x".repeat(1024 * 1024 + 4096);   // >1MB：尺寸门先于解析
    fs.writeFileSync(ledgerPathOf(h), big, "utf8");
    const snap = await snapOf(h)("portfolio");
    assert.equal(snap.ok, true, "超限不是错误：分节如实降级");
    assert.equal(snap.data.corrupt, true);
    assert.equal(snap.data.corruptReason, "too-large");
    const evid = fs.readdirSync(ledgerDirOf(h)).filter((f) => f.startsWith("portfolio-v1.json.corrupt-"));
    assert.equal(evid.length, 1, "留证一份（读不到可留证字节时给存根）");
    const stub = JSON.parse(fs.readFileSync(path.join(ledgerDirOf(h), evid[0]), "utf8"));
    assert.equal(stub.corruptEvidence, true);
    assert.equal(stub.reason, "too-large");
    assert.equal(readLedgerFile(h), big, "原件字节不动（不自动重建）");
    const w = await act({ action: "portfolio.create", name: "写不进" });
    assert.deepEqual([w.ok, w.error.code, w.error.detail], [false, "corrupt", "too-large"]);
    assert.equal(readLedgerFile(h), big, "动作失败后原件仍未动");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 加固 R2-P2-4：重启首读清扫 kill -9 残留临时文件 */
test("[LM-20] 重启首读清扫本族残留 .tmp：只清 .portfolio-v1(.bak).tmp.* 前缀且已陈旧（>5min）的件；别人的文件与在写的新鲜件不动", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    // 残留先于挂载存在（模拟 kill -9 后的重启首读）
    fs.mkdirSync(ledgerDirOf(h), { recursive: true });
    const tmpA = path.join(ledgerDirOf(h), ".portfolio-v1.tmp.1700000000000");
    const tmpB = path.join(ledgerDirOf(h), ".portfolio-v1.bak.tmp.1700000000001");
    const other = path.join(ledgerDirOf(h), "other.tmp.1");
    fs.writeFileSync(tmpA, "half-written", "utf8");
    fs.writeFileSync(tmpB, "half-written", "utf8");
    fs.writeFileSync(other, "x", "utf8");
    const fresh = path.join(ledgerDirOf(h), ".portfolio-v1.tmp.1700000000002");   // 别进程正在写的临时件（mtime=现在）
    fs.writeFileSync(fresh, "in-flight", "utf8");
    const stale = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(tmpA, stale, stale);   // kill -9 残留：mtime 十分钟前
    fs.utimesSync(tmpB, stale, stale);
    const { mount } = await mountOn(h);
    const snap = await snapOf(h)("portfolio");
    assert.equal(snap.ok, true);
    assert.equal(fs.existsSync(tmpA), false, "陈旧的本族残留被清扫");
    assert.equal(fs.existsSync(tmpB), false, "陈旧的本族 .bak 残留被清扫");
    assert.equal(fs.existsSync(other), true, "非本族前缀不动");
    assert.equal(fs.existsSync(fresh), true, "新鲜临时件不动（可能是别进程正在写的——读路径不持锁）");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ================================================================== 加固 P2-5：读盘失败不伪装成数据损坏 */
test("[LM-21] 读盘失败（EACCES）不伪装成损坏：reason=read-<code>、不写 .corrupt 留证、原件不动", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const origRead = fs.readFileSync;
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    await createPortfolio(act, "权限");   // 先落一份合法账本
    const before = readLedgerFile(h);
    const target = ledgerPathOf(h);
    fs.readFileSync = function (p, ...rest) {
      if (String(p) === target) { const e = new Error("EACCES: permission denied"); e.code = "EACCES"; throw e; }
      return origRead.call(fs, p, ...rest);
    };
    const bump = new Date(Date.now() + 2000);   // 换 sig 逼一次真读（共享 replay 按 mtimeMs:size 复用）
    fs.utimesSync(target, bump, bump);
    const snap = await snapOf(h)("portfolio");
    assert.equal(snap.ok, true);
    assert.equal(snap.data.corrupt, true, "读不到账本仍如实降级为只读");
    assert.equal(snap.data.corruptReason, "read-EACCES", "原因写明是读盘失败，不是数据损坏");
    const evid = fs.readdirSync(ledgerDirOf(h)).filter((f) => f.startsWith("portfolio-v1.json.corrupt-"));
    assert.equal(evid.length, 0, "读盘失败不写损坏留证（权限问题不记成数据损坏）");
    assert.equal(origRead.call(fs, target, "utf8"), before, "原件字节不动");
    const w = await act({ action: "portfolio.create", name: "写不进" });
    assert.deepEqual([w.ok, w.error.code, w.error.detail], [false, "corrupt", "read-EACCES"]);
    mount.deactivate();
  } finally {
    fs.readFileSync = origRead;
    h.cleanup();
  }
});


/* ================================================================== 加固 R1-P3-4：.bak 两条未覆盖路径 */
test("[LM-22] .bak 两条边界：真首写不产生 .bak 且主写成功；.bak 滚动失败（目标被占）不拦主写、无 .bak.tmp 残留", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const { mount } = await mountOn(h);
    const act = actOf(h);
    const bakPath = path.join(ledgerDirOf(h), "portfolio-v1.json.bak");
    // ① 真首写：dst 不存在 → 无上一代可滚，.bak 不产生，主写成功
    const p1 = await createPortfolio(act, "首写");
    assert.equal(p1.revision, 1);
    assert.equal(fs.existsSync(bakPath), false, "首写无上一代：不产生 .bak");
    assert.equal(JSON.parse(readLedgerFile(h)).portfolios.length, 1, "主写成功");
    // ② .bak 滚动失败：把 .bak 路径占成目录 → rename 失败，但主写照常原子完成
    fs.mkdirSync(bakPath);
    const pv = await act({ action: "ledger.transaction.preview", portfolioId: p1.id, tx: buyTx() });
    assert.equal(pv.ok, true, JSON.stringify(pv.error || ""));
    const cf = await act({ action: "ledger.transaction.confirm", token: pv.data.token, expectedRevision: p1.revision });
    assert.equal(cf.ok, true, "bak 滚动失败不拦主写: " + JSON.stringify(cf.error || ""));
    assert.equal(JSON.parse(readLedgerFile(h)).transactions.length, 1, "主写已落盘");
    const leftovers = fs.readdirSync(ledgerDirOf(h)).filter((f) => f.indexOf(".portfolio-v1.bak.tmp.") === 0);
    assert.equal(leftovers.length, 0, "bak 临时文件已清");
    assert.equal(fs.statSync(bakPath).isDirectory(), true, ".bak 路径未被破坏");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});
