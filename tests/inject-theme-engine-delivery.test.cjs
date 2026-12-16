"use strict";
/* 2.1 R01/R02/R04/R05 引擎交付链回归：AssetSnapshot 身份一致（R01）、同文档同版本幂等（R02）、
 * 失败退避与有限账（R02）、资格清理与文件可用性解耦（R04）、脚本内卫兵与热换 loaded 事件（R03/R05）。
 * 反例源自 CP1 审查 A01-01/02/03/04（evidence/review/agent-01-main-lazyload-findings.md，
 * /tmp/c1-a01/verify-lazyload.js 的 E1–E4 在本文件转正）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { harness, RT } = require("./helpers/kernel-fixture.cjs");

const TE = path.join(RT, "theme-engine.js");
const CONTRACT = require("../theme-contract.cjs").zuThemeConfigContract();

const snowDocRef = () => ({ current: Object.assign(CONTRACT.defaults(), { activeThemeId: "builtin.snowtale" }) });
const snowStore = (docRef) => ({
  get: () => ({ ok: true, doc: docRef.current }),
  apply: async () => ({ ok: false, error: "unavailable" }),
  stats: async () => ({ ok: false, error: "unavailable" }),
});
/* A01 overlayWindow 同款：捕获核心串（sourceURL 标记）与引擎串（RaxThemeEngine 指纹）。 */
const snowWindow = (h) => {
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  const transfers = [];
  wc.executeJavaScript = async (js) => {
    const text = String(js);
    if (text.includes("//# sourceURL=zusage-overlay.js") || text.includes("window.RaxThemeEngine = {")) transfers.push(text);
    return "null";
  };
  h.emitApp("web-contents-created", {}, wc);
  const fire = (ev) => { for (const fn of handlers.get(ev) || []) fn(); };
  return { wc, fire, transfers };
};
const engineMtimeOf = (h) => (h.state.mtimes[TE] !== undefined ? h.state.mtimes[TE] : 1);

test("R01 快照身份：交付记账与执行字节同源，换代一拍收敛、同版本幂等", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, { themeStore: snowStore(docRef) });
  const w = snowWindow(h);
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 2, "SnowTale：核心+引擎各一串");
  assert.ok(w.transfers[1].includes("window.RaxThemeEngine = {"), "第二串是引擎");
  const diag = h.api.themeEngineDiag();
  assert.equal(diag.windows.length, 1);
  assert.equal(diag.windows[0].appliedMtime, engineMtimeOf(h), "记账=交付时的快照 mtime（R01：无第二次 stat）");
  assert.equal(diag.windows[0].appliedSize, 1);
  assert.equal(diag.snapshot.mtimeMs, engineMtimeOf(h), "快照身份与记账一致");
  assert.equal(diag.windows[0].pending, false);
  /* 版本换代 → 心跳一拍补发新版一次（A5） */
  h.state.mtimes[TE] = 11;
  w.transfers.length = 0;
  h.api.hotTickBody();
  await h.flush();
  assert.equal(w.transfers.length, 1, "换代心跳补发一次");
  assert.ok(w.transfers[0].includes("window.RaxThemeEngine = {"));
  assert.equal(h.api.themeEngineDiag().windows[0].appliedMtime, 11);
  /* 同版本心跳零补发（R02 幂等门） */
  h.api.hotTickBody();
  await h.flush();
  assert.equal(w.transfers.length, 1, "同文档同版本心跳不重执行");
});

test("R02 幂等：同文档重复 kick 不重执行", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, { themeStore: snowStore(docRef) });
  const w = snowWindow(h);
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 2);
  w.transfers.length = 0;
  w.fire("dom-ready");   // 同一 wc 再走一轮核心注入→kick（overlay 记账层会拦截？kick 直接调）
  await h.flush();
  assert.equal(w.transfers.length, 0, "同文档同版本 kick 零重执行（A01-03 反例）");
});

test("R02 幂等：kick 后同版本 theme-engine-load 请求零重执行（A01-03 反例）", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, { themeStore: snowStore(docRef) });
  const w = snowWindow(h);
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 2, "kick 已交付一次引擎");
  w.transfers.length = 0;
  for (let i = 0; i < 3; i++) {
    w.wc.requests.push({ action: "theme-engine-load", protocol: 1, requestId: "r" + i });
    await h.api.pollPluginRequests();
    await h.flush();
  }
  assert.equal(w.transfers.length, 0, "同文档同版本渲染端请求零重执行（旧实现每次重发 1MB）");
});

test("R01 稳定窗：快照构建期间文件被换——本轮不交付不误记账，下轮心跳收敛", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, {
    themeStore: snowStore(docRef),
    kernelPatch: [
      "    if (st2.mtimeMs === st.mtimeMs && st2.size === st.size) {   // 读期间无替换：字节与身份稳定配对（R01）",
      "    if (globalThis.__teFlap === true) { st = st2; continue; }\n    if (st2.mtimeMs === st.mtimeMs && st2.size === st.size) {   // 读期间无替换：字节与身份稳定配对（R01）",
    ],
  });
  const w = snowWindow(h);
  h.sandbox.__teFlap = true;   // 快照两轮都不稳定（模拟写入中途换文件）
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 1, "核心串照常；引擎串本轮不交付");
  assert.equal(h.api.themeEngineDiag().windows[0].appliedMtime, 0, "不误记账（旧实现此处记到换入后的 mtime）");
  h.sandbox.__teFlap = false;
  h.api.hotTickBody();
  await h.flush();
  assert.equal(w.transfers.length, 2, "稳定后心跳交付");
  assert.equal(h.api.themeEngineDiag().windows[0].appliedMtime, engineMtimeOf(h), "记账=交付字节身份");
});

test("R02 有限重试：退避门拦住连续心跳重发，失败计入有限账，换代重置", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, { themeStore: snowStore(docRef) });
  const w = snowWindow(h);
  w.wc.executeJavaScript = async (js) => {
    const text = String(js);
    if (text.includes("//# sourceURL=zusage-overlay.js")) return "null";
    if (text.includes("window.RaxThemeEngine = {")) { w.transfers.push(text); throw new Error("boom"); }
    return "null";
  };
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 1, "kick 首试失败");
  assert.ok(h.api.themeEngineDiag().windows[0].failCount >= 1, "失败计入有限账");
  for (let i = 0; i < 12; i++) { h.api.hotTickBody(); await h.flush(); }
  assert.equal(w.transfers.length, 1, "退避期内连续心跳不重发（A01-04 反例：无限重试）");
  /* 换版本重置重试账 → 心跳再交付（成功路径） */
  h.state.mtimes[TE] = 31;
  w.wc.executeJavaScript = async (js) => {
    const text = String(js);
    if (text.includes("//# sourceURL=zusage-overlay.js") || text.includes("window.RaxThemeEngine = {")) { w.transfers.push(text); return "null"; }
    return "null";
  };
  h.api.hotTickBody();
  await h.flush();
  const diag = h.api.themeEngineDiag();
  assert.equal(diag.windows[0].appliedMtime, 31, "换代重置账并收敛");
  assert.equal(diag.windows[0].failCount, 0, "成功清零失败账");
});

test("R04 清理解耦：引擎文件缺失时资格清理照走（A01-02 反例）", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, {
    themeStore: snowStore(docRef),
    kernelPatch: [
      "  let st = null;\n  try { st = fs.statSync(THEME_ENGINE); } catch (e) { return null; }",
      '  let st = null;\n  try { if (globalThis.__teGone === true) throw new Error("engine gone"); st = fs.statSync(THEME_ENGINE); } catch (e) { return null; }',
    ],
  });
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  const transfers = [];
  wc.executeJavaScript = async (js) => {
    const text = String(js);
    if (text.includes("//# sourceURL=zusage-overlay.js") || text.includes("window.RaxThemeEngine = {")) transfers.push(text);
    return "null";
  };
  h.emitApp("web-contents-created", {}, wc);
  const fire = (ev) => { for (const fn of handlers.get(ev) || []) fn(); };
  fire("dom-ready");
  await h.flush();
  assert.equal(transfers.length, 2, "引擎在场时正常交付");
  assert.equal(h.api.themeEngineDiag().windows.length, 1);
  /* 切回 native ＋ 引擎文件「消失」（快照首 stat 抛错）→ 心跳仍要摘账（旧实现整段跳过） */
  docRef.current = Object.assign(CONTRACT.defaults(), { activeThemeId: "builtin.native" });
  h.sandbox.__teGone = true;
  h.api.hotTickBody();
  await h.flush();
  assert.equal(h.api.themeEngineDiag().windows.length, 0, "资格清理与文件可用性解耦：native 窗口被摘账");
  /* 恢复雪景＋文件恢复 → 心跳重新交付（goal §5.8/§8.9） */
  docRef.current = Object.assign(CONTRACT.defaults(), { activeThemeId: "builtin.snowtale" });
  h.sandbox.__teGone = false;
  h.api.hotTickBody();
  await h.flush();
  assert.equal(h.api.themeEngineDiag().windows.length, 1, "重新启用恢复正常交付");
  assert.equal(transfers.length, 3);
});

test("R03/R05 交付载荷：脚本内 file: 卫兵先行、尾部带热换 loaded 事件", async (t) => {
  const docRef = snowDocRef();
  const h = harness(t, { themeStore: snowStore(docRef) });
  const w = snowWindow(h);
  w.fire("dom-ready");
  await h.flush();
  assert.equal(w.transfers.length, 2);
  const enginePayload = w.transfers[1];
  assert.ok(
    enginePayload.startsWith('if (typeof location === "undefined" || String(location.protocol) !== "file:" || String(location.href).split("#")[0].split("?")[0] !== '),
    "卫兵必须在引擎字节之前（协议＋已验证宿主页 URL 全形自检，A09-02＋R1a-01 跨平台形态）",
  );
  assert.ok(enginePayload.includes('location.href'), "URL 全形比较在场（win32 pathname 形态错位不复发）");
  assert.ok(enginePayload.includes('zusage-theme-engine-loaded'), "交付尾带 loaded 事件（活跃场景受控重建的触发器）");
  assert.ok(enginePayload.includes("__build"), "载荷携带引擎构建版本戳");
});
