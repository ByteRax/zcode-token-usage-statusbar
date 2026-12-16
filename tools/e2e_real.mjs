#!/usr/bin/env node
/* tools/e2e_real.mjs —— S9 真实网络端到端验证轮（RaxBox Market × Leek Fund）。
 * 真引擎（plugins/zcode-token-usage-statusbar/market-engine.cjs 全量产物，经挂载层惰性 require，
 * 同 tests/market-product.test.cjs MC-PROD-05 的真实引擎模式）＋真挂载（extension-market.cjs
 * createMarketMount）＋真实启用源（tiantian / eastmoney-data / sina-boards / eastmoney-emdatah5，consent 记录在册）。
 *
 * 纪律（goal 指令冻结）：
 * - 隔离：运行目录 / 数据目录全部 mkdtemp 于 /private/tmp/ 短路径；不触碰真实用户环境与运行中实例。
 * - 真实网络只由引擎真实 transport 出网（诚实 UA RaxBox-Market/4.0）；脚本自身零直连。
 * - 总网关查询 ≤25（脚本硬顶）；相邻查询间隔 ≥2s（默认 2.1s）；引擎子查询与网关查询一一对应（7 条链 7 发）。
 * - 连续 2 个场景网络层失败（引擎 unavailable/timeout 类回执，非断言失败）→ 停轮。
 * - 证据脱敏：只留字段清单＋样例行（≤3 行/场景；公开行情字段可留值），不落全量原文。
 *
 * 用法：node tools/e2e_real.mjs --out <证据目录>
 * 退出码：0 全 PASS；1 有 FAIL；2 装配失败；3 纪律中止（预算/连续网络失败）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "market-engine.cjs");
const MOUNT = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs");
const HARNESS = path.join(ROOT, "tests", "helpers", "extension-market-harness.cjs");

/* ---------- 参数 ---------- */
const argOut = (() => {
  const i = process.argv.indexOf("--out");
  return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : null;
})();
if (!argOut) { console.error("usage: node tools/e2e_real.mjs --out <证据目录>"); process.exit(2); }
fs.mkdirSync(argOut, { recursive: true });

const MAX_TOTAL = 25;
const GAP_MS = Math.max(2000, Number(process.env.E2E_GAP_MS || 2100));   // 相邻网关查询间隔（≥2000 硬纪律；复跑可用 5200 对齐冒烟口径）
const GW_TIMEOUT_MS = 20000;
const NETWORK_FAIL_CODES = new Set(["unavailable", "timeout", "parse", "budget", "blocked", "circuit-open", "upstream-blocked", "rate-limited"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const log = (...a) => console.log(nowIso(), ...a);

/* ---------- 北京时间 / 最近交易日 ---------- */
function bjParts(ms) {
  const iso = new Date(ms + 8 * 3600e3).toISOString();
  return { date: iso.slice(0, 10), hour: Number(iso.slice(11, 13)) };
}
function isWeekend(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const wd = d.getUTCDay();
  return wd === 0 || wd === 6;
}
function prevTradingDay(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  for (;;) {
    d.setUTCDate(d.getUTCDate() - 1);
    if (!isWeekend(d.toISOString().slice(0, 10))) return d.toISOString().slice(0, 10);
  }
}
/* 最近已收盘交易日：A 股 15:00 收盘，LHB/净值披露在盘后；北京 19 点前按上一交易日口径 */
function lastSettledTradingDay(nowMs) {
  const p = bjParts(nowMs == null ? Date.now() : nowMs);
  let day = p.date;
  if (p.hour < 19 || isWeekend(day)) day = prevTradingDay(day);
  while (isWeekend(day)) day = prevTradingDay(day);
  return day;
}
function daysAgoIso(days, nowMs) {
  const d = new Date((nowMs == null ? Date.now() : nowMs) - days * 86400e3 + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}

/* ---------- 断言与记录 ---------- */
const scenarios = [];
let scenario = null;
function beginScenario(id, name) { scenario = { id, name, verdict: "PASS", assertions: [], request: null, networkFail: false }; scenarios.push(scenario); log(`\n== ${id} ${name} ==`); }
function assertChk(name, ok, detail) {
  scenario.assertions.push({ name, ok: !!ok, detail: String(detail) });
  log(`  ${ok ? "ok" : "FAIL"} ${name}${detail == null ? "" : " — " + detail}`);
  if (!ok) scenario.verdict = "FAIL";
  return !!ok;
}
function netFail(code, detail) {
  scenario.networkFail = true;
  scenario.assertions.push({ name: "network", ok: false, detail: `code=${code} ${detail}` });
  scenario.verdict = "FAIL";
}
/* 纪律判据（即时）：连续 2 场景网络层失败 → 停轮，后续场景不再发起 */
function netStopCheck() {
  const n = scenarios.length;
  if (n >= 2 && scenarios[n - 1].networkFail && scenarios[n - 2].networkFail && !aborted) {
    aborted = true; abortReason = "连续 2 场景网络层失败，按纪律停轮";
    log("== " + abortReason + " ==");
  }
  return aborted;
}
/* 脱敏样例：只保留白名单字段与 ≤3 行（公开行情字段留值，其余裁掉） */
function sampleRows(rows, fields, max = 3) {
  return rows.slice(0, max).map((r) => Object.fromEntries(fields.filter((f) => f in (r || {})).map((f) => [f, r[f] == null ? null : r[f]])));
}
const FIELDS = {
  search: ["code", "name", "category", "jp"],
  nav: ["instrumentId", "navDate", "unitNav", "accumulatedNav", "dailyReturn"],
  history: ["date", "unitNav", "accumulatedNav", "dailyReturn"],
  lhb: ["code", "name", "date", "close", "changeRate", "dealAmt", "netAmt", "reason"],
  sector: ["sectorId", "name", "changePercent", "candidateId"],
  members: ["code", "name", "trade", "changepercent", "turnoverratio"],
};

/* ---------- 引擎装配（隔离环境） ---------- */
const product = require(PRODUCT);           // 真实产物（唯一一份，测试与生产同件）
const stub = "/private/tmp/";               // 隔离根（mkdtemp 短路径，UDS sun_path 预算充裕）
const runtimeDir = fs.mkdtempSync(path.join(stub, "e2ereal-run-"));
const dataPath = fs.mkdtempSync(path.join(stub, "e2ereal-data-"));
const consentAt = Date.now();
const ENABLED = ["tiantian", "eastmoney-data", "sina-boards", "eastmoney-emdatah5"];
const marketConfig = {
  market_enabled: true,
  market_providers: Object.fromEntries(ENABLED.map((id) => [id, { enabled: true }])),
  market_provider_consents: Object.fromEntries(ENABLED.map((id) => [id, { admission: "APPROVED", at: consentAt }])),
};

const { createCtx } = require(HARNESS);
const { createMarketMount } = require(MOUNT);
let mount = null, h = null;
let aborted = false, abortReason = "";
let totalRequests = 0;
let pickedCode = null, pickedName = "";
const gwLog = [];

function marketDir() { return path.join(dataPath, "market"); }
function readDescriptor() {
  try { return JSON.parse(fs.readFileSync(path.join(marketDir(), "owner.json"), "utf8")); } catch { return null; }
}
function readToken() {
  try { return fs.readFileSync(path.join(marketDir(), "auth"), "utf8").trim(); } catch { return null; }
}
function endpointOf(desc) {
  return (desc && typeof desc.endpoint === "string" && desc.endpoint) || path.join(marketDir(), "gw.sock");
}
/* 网关 peer 客户端：同 mktCliHealth 模式——每查一连（generation 现读 descriptor，避免配置代际漂移） */
async function gwQuery(capability, params, topInstrumentId) {
  if (aborted) throw new Error("aborted");
  if (totalRequests >= MAX_TOTAL) { aborted = true; abortReason = "总查询预算 25 用尽"; throw new Error("budget-exhausted"); }
  totalRequests += 1;
  const desc = readDescriptor();
  const token = readToken();
  const client = product.connectGateway(endpointOf(desc), { auth: token, role: "peer", instanceId: "e2e-real", timeoutMs: GW_TIMEOUT_MS });
  const t0 = Date.now();
  try {
    const reply = await client.request({
      id: "e2e-" + totalRequests,
      generation: typeof desc.generation === "number" ? desc.generation : 0,
      action: "query",
      query: { capability, params: params || {}, instrumentId: topInstrumentId != null ? topInstrumentId : null, requestId: "e2e-r" + totalRequests },
    });
    const latencyMs = Date.now() - t0;
    const res = reply && Object.prototype.hasOwnProperty.call(reply, "result") ? reply.result : reply;
    const errCode = res && res.error && res.error.code ? res.error.code : null;
    gwLog.push({ n: totalRequests, at: nowIso(), capability, latencyMs, error: errCode, source: res && res.source ? res.source.providerId : null });
    log(`  -> gw#${totalRequests} ${capability} ${latencyMs}ms src=${(res && res.source && res.source.providerId) || "-"}${errCode ? " err=" + errCode : ""}`);
    return res;
  } catch (e) {
    const code = (e && e.code) || "gw-error";
    gwLog.push({ n: totalRequests, at: nowIso(), capability, error: code, detail: String(e && e.message || e).slice(0, 160) });
    log(`  -> gw#${totalRequests} ${capability} FAILED code=${code}`);
    throw Object.assign(new Error(String((e && e.message) || e)), { code });
  } finally {
    try { client.close(); } catch { /* ignore */ }
  }
}
const gap = async () => { await sleep(GAP_MS); };

try {
  /* ---------- S1 隔离装配 + 挂载激活（真实引擎成为 owner） ---------- */
  beginScenario("S1", "隔离装配＋挂载激活（真实引擎 owner，四源启用＋consent）");
  h = createCtx({ dataPath, runtimeDir, marketConfig });   // config 落运行目录 market-v4-config.json（version:4）
  mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  await mount.activate();
  await sleep(1200);   // 引擎装载＋首拍状态写
  const desc = readDescriptor();
  assertChk("owner.descriptor", !!desc && desc.state === "owner", JSON.stringify(desc ? { state: desc.state, generation: desc.generation, instanceId: desc.instanceId } : null));
  assertChk("owner.in-process", !!desc && typeof desc.instanceId === "string" && desc.instanceId.length > 0,
    `宿主进程 pid=${process.pid}（引擎经挂载层惰性 require 真实产物成为进程内 owner，MC-PROD-05 同款真实引擎模式；无引擎子进程）`);
  const cfgOnDisk = JSON.parse(fs.readFileSync(path.join(runtimeDir, "market-v4-config.json"), "utf8"));
  assertChk("config.enabled", cfgOnDisk.market_enabled === true, "market_enabled=true");
  assertChk("config.providers", ENABLED.every((id) => cfgOnDisk.market_providers && cfgOnDisk.market_providers[id] && cfgOnDisk.market_providers[id].enabled === true), "tiantian/eastmoney-data/sina-boards/eastmoney-emdatah5 enabled:true");
  assertChk("config.consents", ENABLED.every((id) => cfgOnDisk.market_provider_consents && cfgOnDisk.market_provider_consents[id] && cfgOnDisk.market_provider_consents[id].admission === "APPROVED"), "三源 consent 记录在册");
  const settings = await h.registeredViews.market.tools.market_snapshot.run({ section: "settings" });
  const provById = Object.fromEntries((settings.data && settings.data.providers || []).map((p) => [p.id, p]));
  assertChk("settings.registered", ENABLED.every((id) => provById[id] && provById[id].registered === true),
    JSON.stringify(Object.fromEntries(ENABLED.map((id) => [id, provById[id] ? { registered: provById[id].registered, gate: provById[id].gateReason } : null]))));
  const act = (input) => h.registeredViews.market.tools.market_action.run(input);
  await gap();

  /* ---------- S2 fund.search("华夏") ---------- */
  beginScenario("S2", 'fund.search("华夏") 真实候选行');
  let res = null;
  try {
    res = await gwQuery("fund.search", { keyword: "华夏", limit: 10 });
    const items = res && !res.error && (Array.isArray(res.data) ? res.data : res.data && Array.isArray(res.data.items) ? res.data.items : null);
    if (!assertChk("reply.ok", !!items, items ? "items=" + items.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无候选数组（形状=" + (res && typeof res.data) + "）"))) throw Object.assign(new Error("fund.search empty"), { code: "assert" });
    scenario.request = { sample: sampleRows(items, FIELDS.search), fields: Object.keys(items[0] || {}) };
    assertChk("rows.nonempty", items.length > 0, `rows=${items.length}`);
    assertChk("code.six-digit", items.every((it) => /^\d{6}$/.test(String(it.code))), "候选全部 6 位代码");
    assertChk("name.chinese", items.some((it) => /[\u4e00-\u9fa5]/.test(String(it.name || ""))), "候选含中文名");
    const pick = items.find((it) => it.code === "000001") || items[0];
    scenario.request.picked = { code: pick.code, name: pick.name };
    log(`  选中候选 fund:CN:${pick.code}（${pick.name}）`);
    pickedCode = pick.code; pickedName = String(pick.name || pick.code);
  } catch (e) {
    if (!NETWORK_FAIL_CODES.has(e.code)) assertChk("scenario", false, "异常：" + e.message);
    else netFail(e.code, e.message);
    pickedCode = null;
  }
  await gap(); netStopCheck();

  /* ---------- S3 watch.add（candidateId 落自定义资产） + fund.nav.latest ---------- */
  let fundId = pickedCode ? "fund:CN:" + pickedCode : null;
  if (!aborted) beginScenario("S3", "watch.add（candidateId 落自定义资产）→ fund.nav.latest");
  if (!aborted) try {
    if (!fundId) throw Object.assign(new Error("S2 未产出候选，S3 无输入"), { code: "assert" });
    const addCustom = await act({ action: "instrument.custom.add", id: fundId,
      name: { zh: pickedName, en: pickedName }, providerSymbols: { tiantian: pickedCode } });
    assertChk("custom.add", !!(addCustom && addCustom.ok), JSON.stringify(addCustom && addCustom.error || null));
    const addWatch = await act({ action: "watch.add", instrumentId: fundId });
    assertChk("watch.add", !!(addWatch && addWatch.ok && addWatch.data && addWatch.data.added === true), JSON.stringify(addWatch && (addWatch.data || addWatch.error)));
    const cfgAfter = JSON.parse(fs.readFileSync(path.join(runtimeDir, "market-v4-config.json"), "utf8"));
    assertChk("config.custom-asset", Array.isArray(cfgAfter.market_instruments_custom) && cfgAfter.market_instruments_custom.some((x) => x.id === fundId),
      "candidateId 已落 market_instruments_custom");
    assertChk("config.watchlist", Array.isArray(cfgAfter.market_watchlist && cfgAfter.market_watchlist.items) && cfgAfter.market_watchlist.items.indexOf(fundId) >= 0,
      "watchlist items 含 " + fundId);
    res = await gwQuery("fund.nav.latest", { instrumentIds: [fundId] });
    const nav = res && !res.error && res.data && Array.isArray(res.data.navs) ? res.data.navs.find((n) => n && n.instrumentId === fundId) : null;
    if (!assertChk("reply.ok", !!nav, nav ? "navs=1 id=" + fundId + " navDate=" + nav.navDate
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "navs 无该 id（failures=" + JSON.stringify(res && res.data && res.data.failures) + "）"))) throw Object.assign(new Error("nav.latest no row"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { fields: Object.keys(nav || {}), sample: sampleRows([nav], FIELDS.nav) };
    const today = bjParts(Date.now()).date;
    const navDate = nav.navDate ? String(nav.navDate).slice(0, 10) : null;
    const navAgeDays = navDate ? Math.round(Math.abs(new Date(today + "T00:00:00Z") - new Date(navDate + "T00:00:00Z")) / 86400e3) : Infinity;
    assertChk("navDate.recent", navDate != null && navAgeDays <= 7, `navDate=${navDate}（距今 ${navAgeDays} 天，锚 ${today}）`);
    assertChk("unitNav.positive", typeof nav.unitNav === "number" && isFinite(nav.unitNav) && nav.unitNav > 0, `unitNav=${nav.unitNav}`);
    assertChk("source.tiantian", res.source && res.source.providerId === "tiantian", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S4 fund.profile ---------- */
  if (!aborted) beginScenario("S4", "fund.profile 管理人/成立日字段形状");
  if (!aborted) try {
    if (!fundId) throw Object.assign(new Error("无基金 id"), { code: "assert" });
    res = await gwQuery("fund.profile", { instrumentId: fundId }, fundId);
    const prof = res && !res.error && res.data ? (res.data.profile && typeof res.data.profile === "object" ? res.data.profile : res.data) : null;
    if (!assertChk("reply.ok", !!prof, prof ? "profile keys=" + Object.keys(prof).length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无 profile"))) throw Object.assign(new Error("profile missing"), { code: res && res.error ? res.error.code : "assert" });
    const keys = Object.keys(prof);
    scenario.request = { fields: keys, sample: { instrumentId: prof.instrumentId != null ? prof.instrumentId : fundId, manager: prof.manager ?? null, establishedDate: prof.establishedDate ?? null } };
    assertChk("shape.manager", keys.indexOf("manager") >= 0, `manager 键在（值形=${prof.manager === null ? "null" : typeof prof.manager}）`);
    assertChk("shape.establishedDate", keys.indexOf("establishedDate") >= 0, `establishedDate 键在（值形=${prof.establishedDate === null ? "null" : typeof prof.establishedDate}）`);
    assertChk("instrumentId.echo", prof.instrumentId == null || prof.instrumentId === fundId, `instrumentId=${prof.instrumentId}`);
    if (prof.establishedDate != null) assertChk("establishedDate.format", /^\d{4}-\d{2}-\d{2}/.test(String(prof.establishedDate)), `establishedDate=${prof.establishedDate}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S5 fund.nav.history（近 3 个月） ---------- */
  if (!aborted) beginScenario("S5", "fund.nav.history 近 3 个月窗口（升序/窗内/无插值标记）");
  if (!aborted) try {
    if (!fundId) throw Object.assign(new Error("无基金 id"), { code: "assert" });
    const to = lastSettledTradingDay();
    const from = daysAgoIso(92);
    res = await gwQuery("fund.nav.history", { instrumentId: fundId, from, to });
    const hist = res && !res.error && res.data && Array.isArray(res.data.rows) ? res.data : null;
    if (!assertChk("reply.ok", !!hist, hist ? "rows=" + hist.rows.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无 rows"))) throw Object.assign(new Error("history missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { from, to, rowCount: hist.rows.length, fields: Object.keys(hist.rows[0] || {}), sample: sampleRows(hist.rows, FIELDS.history) };
    assertChk("rows.nonempty", hist.rows.length > 0, `rows=${hist.rows.length}（${from}..${to}）`);
    const dates = hist.rows.map((r) => String(r.date || "").slice(0, 10));
    let asc = true;
    for (let i = 1; i < dates.length; i++) if (!(dates[i - 1] < dates[i])) { asc = false; break; }
    assertChk("dates.ascending", asc, "points 升序（严格递增，无重复日）");
    assertChk("dates.in-window", dates.every((d) => d >= from && d <= to), `全部 FSRQ 日期在 [${from}, ${to}] 窗口内`);
    assertChk("rows.no-interpolation", hist.rows.every((r) => Object.keys(r).every((k) => ["date", "unitNav", "accumulatedNav", "dailyReturn"].indexOf(k) >= 0)),
      "行字段仅 {date,unitNav,accumulatedNav,dailyReturn}（无插值/缺口补点标记）");
    assertChk("unitNav.positive", hist.rows.every((r) => r.unitNav == null || (typeof r.unitNav === "number" && r.unitNav > 0)), "unitNav 为正小数或 null（货基口径）");
    assertChk("source.tiantian", res.source && res.source.providerId === "tiantian", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S6 disclosure.list(lhb, 最近交易日) ---------- */
  if (!aborted) beginScenario("S6", "disclosure.list(lhb) 最近交易日龙虎榜");
  if (!aborted) try {
    const dcDate = lastSettledTradingDay();
    res = await gwQuery("disclosure.list", { list: "lhb", date: dcDate, offset: 0, limit: 20 });
    const dc = res && !res.error && res.data && Array.isArray(res.data.rows) ? res.data : null;
    if (!assertChk("reply.ok", !!dc, dc ? "rows=" + dc.rows.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无 rows"))) throw Object.assign(new Error("lhb missing"), { code: res && res.error ? res.error.code : "assert" });
    const LHB_KEYS = ["code", "market", "name", "date", "close", "changeRate", "turnoverRate", "freeCap", "dealAmt", "buyAmt", "sellAmt", "netAmt", "dealRatio", "reason", "buySeat", "sellSeat"];
    scenario.request = { date: dc.date || dcDate, rowCount: dc.rows.length, total: dc.page && dc.page.total != null ? dc.page.total : null, sample: sampleRows(dc.rows, FIELDS.lhb) };
    assertChk("rows.nonempty", dc.rows.length > 0, `rows=${dc.rows.length}（date=${dc.date || dcDate}）`);
    assertChk("fields.whitelist", dc.rows.every((r) => LHB_KEYS.every((k) => k in r)), "行字段白名单齐全（16 键）");
    assertChk("date.echo", dc.date == null || dc.date === dcDate, `回执 date=${dc.date}，请求 date=${dcDate}`);
    assertChk("source.eastmoney-data", res.source && res.source.providerId === "eastmoney-data", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S6b disclosure.list(dazong) 大宗交易（加固轮：LF-073 live 记录） ---------- */
  if (!aborted) beginScenario("S6b", "disclosure.list(dazong) 最近交易日大宗交易");
  if (!aborted) try {
    const dcDate2 = lastSettledTradingDay();
    res = await gwQuery("disclosure.list", { list: "dazong", date: dcDate2, offset: 0, limit: 20 });
    const dz = res && !res.error && res.data && Array.isArray(res.data.rows) ? res.data : null;
    if (!assertChk("reply.ok", !!dz, dz ? "rows=" + dz.rows.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无 rows"))) throw Object.assign(new Error("dazong missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { date: dz.date || dcDate2, rowCount: dz.rows.length, total: dz.page && dz.page.total != null ? dz.page.total : null };
    assertChk("rows.nonempty", dz.rows.length > 0, `rows=${dz.rows.length}`);
    assertChk("source.eastmoney-data", res.source && res.source.providerId === "eastmoney-data", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S7 sector.list(industry) + sector.members ---------- */
  if (!aborted) beginScenario("S7", "sector.list(industry)＋sector.members(hangye_ZA01)");
  if (!aborted) try {
    res = await gwQuery("sector.list", { taxonomy: "SINA", type: "industry", offset: 0, limit: 30 });
    const sectors = res && !res.error && res.data && Array.isArray(res.data.items) ? res.data : null;
    if (!assertChk("reply.ok", !!sectors, sectors ? "items=" + sectors.items.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 无 items"))) throw Object.assign(new Error("sector.list missing"), { code: res && res.error ? res.error.code : "assert" });
    const items = sectors.items;
    scenario.request = { itemCount: items.length, sample: sampleRows(items, FIELDS.sector) };
    assertChk("items.hangye", items.some((it) => /^hangye_/.test(String(it.sectorId || ""))), `industry 板块含 hangye_*（如 ${items.map((i) => i.sectorId).find((s) => /^hangye_/.test(String(s)))}）`);
    assertChk("candidateId.form", items.every((it) => it.candidateId == null || /^sector:SINA:/.test(String(it.candidateId))), "candidateId 为 sector:SINA:<nodeId> 形状");
    const pctNum = items.filter((it) => typeof it.changePercent === "number" && isFinite(it.changePercent));
    assertChk("changePercent.numeric", pctNum.length > 0 && items.every((it) => it.changePercent === null || typeof it.changePercent === "number"),
      `changePercent 数值行 ${pctNum.length}/${items.length}（其余如实 null）`);
    await gap();
    const mres = await gwQuery("sector.members", { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 10 });
    const members = mres && !mres.error && mres.data && Array.isArray(mres.data.rows) ? mres.data : (mres && mres.data && Array.isArray(mres.data.members) ? mres.data : null);
    const mrows = members ? (members.rows || members.members) : null;
    if (!assertChk("members.reply.ok", !!mrows, mrows ? "rows=" + mrows.length + " src=" + (mres.source && mres.source.providerId)
      : (mres && mres.error ? "error=" + JSON.stringify(mres.error) : "data 无 rows"))) throw Object.assign(new Error("members missing"), { code: mres && mres.error ? mres.error.code : "assert" });
    scenario.request.members = { rowCount: mrows.length, fields: Object.keys(mrows[0] || {}), sample: sampleRows(mrows, FIELDS.members) };
    assertChk("members.fields", mrows.every((r) => ("code" in r) && ("name" in r) && ("trade" in r)), "成分行含 code/name/trade");
    assertChk("members.trade.numeric", mrows.some((r) => typeof r.trade === "number" && isFinite(r.trade)), `trade 数值行存在（如 ${mrows.find((r) => typeof r.trade === "number") ? mrows.find((r) => typeof r.trade === "number").name : "-"}）`);
    assertChk("members.source.sina-boards", mres.source && mres.source.providerId === "sina-boards", `providerId=${mres.source && mres.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S7b market.breadth 真涨跌家数（加固轮：LF-065 live） ---------- */
  if (!aborted) beginScenario("S7b", "market.breadth(CN) 真涨跌家数");
  if (!aborted) try {
    res = await gwQuery("market.breadth", { market: "CN" });
    const bd = res && !res.error && res.data ? res.data : null;
    if (!assertChk("reply.ok", !!bd, bd ? "up=" + bd.up + " down=" + bd.down + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 缺"))) throw Object.assign(new Error("breadth missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { up: bd.up, down: bd.down, asOf: bd.asOf, coverage: bd.coverage };
    assertChk("updown.numeric", Number.isFinite(bd.up) && Number.isFinite(bd.down), `up=${bd.up} down=${bd.down}`);
    assertChk("limit.null.honest", bd.limitUp === null && bd.limitDown === null, "limitUp/limitDown 如实 null（字段语义未解）");
    assertChk("source.emdatah5", res.source && res.source.providerId === "eastmoney-emdatah5", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S7c market.hotTheme 热点主题（加固轮：LF-070 live） ---------- */
  if (!aborted) beginScenario("S7c", "market.hotTheme 热点主题");
  if (!aborted) try {
    res = await gwQuery("market.hotTheme", { limit: 10 });
    const ht = res && !res.error && res.data && Array.isArray(res.data.rows) ? res.data : null;
    if (!assertChk("reply.ok", !!ht, ht ? "rows=" + ht.rows.length + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 缺 rows"))) throw Object.assign(new Error("hottheme missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { rowCount: ht.rows.length, sample: sampleRows(ht.rows, ["categoryCode", "categoryName", "changePercent", "securityCode", "securityName", "szdf"]) };
    assertChk("rows.nonempty", ht.rows.length > 0, `rows=${ht.rows.length}`);
    assertChk("fields decoded", ht.rows.every((r) => "categoryName" in r && "changePercent" in r), "行含 categoryName/changePercent（上游渲染码确证字段）");
    assertChk("source.emdatah5", res.source && res.source.providerId === "eastmoney-emdatah5", `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S7d quote.latest 指数（矩阵收口：LF-004 真实数据证据） ---------- */
  if (!aborted) beginScenario("S7d", "quote.latest(index:SSE:000001) 真指数报价");
  if (!aborted) try {
    res = await gwQuery("quote.latest", {}, "index:SSE:000001");
    const qi = res && !res.error && res.data ? res.data : null;
    if (!assertChk("reply.ok", !!qi, qi ? "price=" + qi.price + " name=" + qi.name + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 缺"))) throw Object.assign(new Error("index quote missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { instrumentId: qi.instrumentId, name: qi.name, price: qi.price, change: qi.change, changePercent: qi.changePercent,
      currency: qi.currency, quoteUnit: qi.quoteUnit, status: res.status, missing: res.missing };
    assertChk("instrument.echo", qi.instrumentId === "index:SSE:000001", "instrumentId 回显一致（不串标的）");
    assertChk("price.numeric", typeof qi.price === "number" && isFinite(qi.price) && qi.price > 0, `price=${qi.price}`);
    assertChk("unit.present", qi.currency != null || qi.quoteUnit != null, `currency=${qi.currency} quoteUnit=${qi.quoteUnit}（点位/币种单位如实）`);
    assertChk("source.free", !!(res.source && res.source.providerId), `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S7e quote.latest 海外连续期货（矩阵收口：LF-006 真实数据证据） ---------- */
  if (!aborted) beginScenario("S7e", "quote.latest(futures:NYMEX:CL:continuous) 真连续合约报价");
  if (!aborted) try {
    res = await gwQuery("quote.latest", {}, "futures:NYMEX:CL:continuous");
    const qf = res && !res.error && res.data ? res.data : null;
    if (!assertChk("reply.ok", !!qf, qf ? "price=" + qf.price + " name=" + qf.name + " src=" + (res.source && res.source.providerId)
      : (res && res.error ? "error=" + JSON.stringify(res.error) : "data 缺"))) throw Object.assign(new Error("futures quote missing"), { code: res && res.error ? res.error.code : "assert" });
    scenario.request = { instrumentId: qf.instrumentId, name: qf.name, price: qf.price, change: qf.change, changePercent: qf.changePercent,
      currency: qf.currency, quoteUnit: qf.quoteUnit, status: res.status, missing: res.missing };
    assertChk("instrument.echo", qf.instrumentId === "futures:NYMEX:CL:continuous", "instrumentId 回显一致（连续合约不与现货互代）");
    assertChk("price.numeric", typeof qf.price === "number" && isFinite(qf.price) && qf.price > 0, `price=${qf.price}`);
    assertChk("source.free", !!(res.source && res.source.providerId), `providerId=${res.source && res.source.providerId}`);
  } catch (e) {
    if (NETWORK_FAIL_CODES.has(e.code)) netFail(e.code, e.message);
    else assertChk("scenario", false, "异常：" + e.message);
  }
  await gap(); netStopCheck();

  /* ---------- S8 关停：deactivate → 引擎停、零残留 ---------- */
  if (!aborted) beginScenario("S8", "deactivate 关停：网关失联、owner 摘除、零残留");
  if (!aborted) try {
    mount.deactivate();
    await sleep(800);
    const descAfter = readDescriptor();
    const ownerGone = !descAfter || descAfter.state !== "owner";
    assertChk("descriptor.owner-removed", ownerGone, descAfter ? `state=${descAfter.state}` : "owner.json 已摘除");
    const sockGone = !fs.existsSync(path.join(marketDir(), "gw.sock"));
    assertChk("socket.removed", sockGone, "gw.sock 已清理");
    let probeErr = "";
    try {
      const d2 = readDescriptor();
      const tok = readToken();
      if (!d2 || !tok || !d2.endpoint) probeErr = "no-owner-material";
      else {
        const c2 = product.connectGateway(d2.endpoint, { auth: tok, role: "peer", instanceId: "e2e-probe", timeoutMs: 4000 });
        try { await c2.request({ id: "e2e-probe", generation: d2.generation || 0, action: "health" }); probeErr = "still-serving"; }
        finally { try { c2.close(); } catch { /* ignore */ } }
      }
    } catch (e) { probeErr = "connect-failed:" + ((e && e.code) || "error"); }
    assertChk("gateway.down", probeErr !== "still-serving", `停用后健康探测=${probeErr}`);
    assertChk("config.retained", fs.existsSync(path.join(runtimeDir, "market-v4-config.json")), "配置/证据文件保留（非数据销毁）");
  } catch (e) {
    assertChk("scenario", false, "异常：" + e.message);
  }
} catch (e) {
  if (!scenario) beginScenario("S0", "装配");
  assertChk("fatal", false, "致命：" + (e && e.stack || e));
  aborted = true; abortReason = abortReason || String(e && e.message || e);
} finally {
  /* 双保险清场：deactivate 未成功时强制停挂载，进程退出即释放一切句柄（引擎为进程内 owner，无子进程） */
  if (mount) { try { mount.deactivate(); } catch { /* ignore */ } }
}

/* ---------- 纪律判据：连续 2 场景网络层失败 → 停轮（exit 3） ---------- */
let consecNet = 0, stoppedByNet = false;
for (const s of scenarios) {
  if (s.networkFail) { consecNet += 1; if (consecNet >= 2) { stoppedByNet = true; break; } }
  else consecNet = 0;
}

/* ---------- 证据落盘（脱敏） ---------- */
const result = {
  meta: {
    tool: "tools/e2e_real.mjs",
    round: "S9 real-e2e（真实网络端到端验证轮）",
    startedAt: scenarios.length ? scenarios[0].id : "",
    finishedAt: nowIso(),
    isolation: { runtimeDir, dataPath, note: "mkdtemp 短路径；引擎为挂载层进程内真实产物 owner（MC-PROD-05 同款），无引擎子进程" },
    discipline: { maxTotalRequests: MAX_TOTAL, totalRequests, gapMs: GAP_MS, engineUa: "RaxBox-Market/4.0（引擎真实 transport）", aborted, abortReason },
    consecutiveNetworkFailures: consecNet, stoppedByNetworkRule: stoppedByNet,
    providersEnabled: ENABLED,
  },
  scenarios: scenarios.map((s) => ({ id: s.id, name: s.name, verdict: s.verdict, assertions: s.assertions, sample: s.request || null })),
  gatewayLog: gwLog,
  engineLogExcerpt: (h ? h.logLines : []).slice(-40).map((l) => l.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")).join("\n").slice(0, 8000),
};
fs.writeFileSync(path.join(argOut, "result.json"), JSON.stringify(result, null, 2));
fs.writeFileSync(path.join(argOut, "raw-gw.log"),
  gwLog.map((g) => `[${g.at}] gw#${g.n} ${g.capability} latency=${g.latencyMs}ms source=${g.source ?? "-"} error=${g.error ?? "-"}${g.detail ? " detail=" + g.detail : ""}`).join("\n") + "\n");
log(`\n== 证据已写入 ${argOut}（result.json / raw-gw.log） 总查询 ${totalRequests}/${MAX_TOTAL} ==`);
for (const s of scenarios) log(`  ${s.verdict === "PASS" ? "PASS" : "FAIL"}  ${s.id} ${s.name}`);

if (!scenarios.length || scenarios[0].id === "S0") { log("== 装配失败 =="); process.exitCode = 2; }
else if (stoppedByNet) { log("== 连续 2 场景网络层失败，按纪律停轮 =="); process.exitCode = 3; }
else if (aborted) process.exitCode = 3;
else process.exitCode = scenarios.some((s) => s.verdict !== "PASS") ? 1 : 0;
