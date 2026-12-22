"use strict";
/* 引导脚本 ⇄ 真包 对拍（2026-12-17 真机缺陷回归）：域拼装的引导脚本必须在 node vm 空沙箱里真把 SnowTale 包激活。
 * 此前域单测的 themeExec 是桩，包从不真正执行：域给的 instance／nonce 只有 8 位十六进制，而包 activate 按 §9.2
 * 断言 32 位——真机一点「应用」就在隔离世界里抛 invalid boot ids，面板只见「场景初始化失败」。
 * 这里用真域（内存 fs＋假 transport）走完首装到试用，取 themeExec 收到的脚本原文，放进只有 DOM 桩的沙箱执行；
 * 包原文取 src/theme-pack/snowtale 的工厂拼装（与构建工具同序），tokens 用渲染端的真实载荷。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
const { createCatalogFixture, createFakeStore, loadThemeDomain, makeWindow, clone, realTokensPayload, schemaPackage, SCHEMA_OBJ, trialEvent } = require("./helpers/theme-fixtures.cjs");

const STUB = (body) => "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})\n";

test("域拼装的引导脚本在空沙箱里激活真包：boot id 32 位十六进制、tokens 为真实载荷、入口返回 instance", async () => {
  const fx = createCatalogFixture();
  const sources = {
    pixi: STUB(""),
    fx: STUB("__raxExports.raxCreateThemeFxRuntime = __raxExports.raxCreateShaderLayer = __raxExports.raxCreateSurfaceRegistry = function () {};"),
    "snowtale.schema": schemaPackage(SCHEMA_OBJ, "snowtale.schema@1.0.0"),
    snowtale: pack.buildPackFactorySource(),
  };
  const built = fx.buildCatalog(Object.assign({ rawText: (id) => sources[id] }, pack.packVersions()));   // 清单版本随真包（PKG_VERSION 与 fx 依赖键）
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: createFakeStore() } });
  const wc = makeWindow(1);
  h.transport.push({ body: built.bytes });
  for (const p of built.obj.packages) h.transport.push({ match: (url) => url.endsWith(p.assetName), body: built.compressed.get(p.id + "@" + p.version) });
  const tokens = realTokensPayload();
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  let trial = null;
  for (let i = 0; i < 600 && !trial; i++) { await h.flush(4); trial = trialEvent(wc); }
  assert.ok(trial, "走到试用");
  assert.match(trial.instance, /^[0-9a-f]{32}$/, "instance 为 32 位小写十六进制（§9.2）");
  assert.match(trial.nonce, /^[0-9a-f]{32}$/, "nonce 为 32 位小写十六进制（§9.2）");
  /* Theme Engine 3.1 R08：引导分两段——先写 BOOT（随机 instance／nonce），再投与锁一一对应的固定脚本体（V8 编译缓存可命中） */
  assert.equal(wc.isoCalls.length, 2, "BOOT 一段＋固定脚本体一段");
  assert.deepEqual(wc.isoCalls.map((c) => c.worldId), [1010, 1010]);
  assert.ok(!wc.isoCalls[1].code.includes(trial.instance), "随机 id 不再出现在固定脚本体里（否则每次都是新字符串，编译缓存永不命中）");
  assert.ok(wc.isoCalls[0].code.includes(trial.instance) && wc.isoCalls[0].code.includes(trial.nonce), "随机 id 随 BOOT 段传入");

  /* 隔离世界语义的沙箱：只有 DOM 桩与标准全局，没有插件闭包名（ZU_TOKENS／L 由 BOOT.tokens／BOOT.lang 带入） */
  const dom = pack.makeThemeDom();
  const sandbox = { window: dom.win, document: dom.doc, performance: dom.win.performance, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  vm.runInContext(wc.isoCalls[0].code, sandbox, { filename: "zusage-theme://boot", timeout: 10000 });
  const result = vm.runInContext(wc.isoCalls[1].code, sandbox, { filename: "zusage-theme://pkg", timeout: 10000 });
  assert.equal(result, trial.instance, "引导脚本返回 BOOT.instance");
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "真包被激活了一个实例");
  const diag = dom.win.__raxThemeDiag();
  assert.equal(diag.phase, "ready", "激活后尚未 mount：握手就绪态（§9.1 loading→ready 由首帧驱动）");
});

test("theme-load 的引导脚本同样带 32 位 boot id，且隔离世界脚本里不出现插件闭包名", async () => {
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: createFakeStore() } });
  const wc = makeWindow(1);
  h.transport.push({ body: built.bytes });
  for (const key of ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"]) {
    const p = built.obj.packages.find((x) => x.id + "@" + x.version === key);
    h.transport.push({ match: (url) => url.endsWith(p.assetName), body: built.compressed.get(key) });
  }
  const tokens = realTokensPayload();
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "en", tokens });
  let trial = null;
  for (let i = 0; i < 600 && !trial; i++) { await h.flush(4); trial = trialEvent(wc); }
  assert.equal((await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token })).ok, true);
  for (let i = 0; i < 200; i++) { await h.flush(4); if (h.inst.api.debugOps().get(reply.operationId).finished) break; }
  const loaded = await h.request(wc, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "en", tokens });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.match(loaded.instance, /^[0-9a-f]{32}$/);
  assert.match(loaded.nonce, /^[0-9a-f]{32}$/);
  const boot = wc.isoCalls[wc.isoCalls.length - 2].code, code = wc.isoCalls[wc.isoCalls.length - 1].code;
  assert.ok(boot.startsWith("window.__raxBoot="), "BOOT 段写进隔离世界的 window");
  assert.ok(boot.includes('"lang":"en"'), "语言随 boot 传入");
  assert.ok(boot.includes('"tokens":{"scene":{"env-sun"'), "tokens 真实载荷随 boot 传入");
  assert.ok(code.includes("var BOOT=window.__raxBoot;"), "固定脚本体从 window 取 BOOT");
  /* 引导头（第一个 __raxRegister 之前）只有加载器与 BOOT：主世界的插件闭包名一个都不得出现 */
  const head = code.slice(0, code.indexOf("__raxRegister("));
  for (const banned of ["__zusagePluginRequests", "__zusageTheme", "zuTheme", "ZU_TOKENS"]) assert.ok(!head.includes(banned), "引导头不得出现主世界闭包名：" + banned);
});

test("桥 id 宽度三处同宽：主进程 rid(16)、渲染端会话校验、包 activate 断言都是 32 位小写十六进制（§9.2）", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
  const session = read("src/overlay/05-theme-session.js"), entry = read("src/theme-pack/snowtale/90-entry.js"), domain = read("src/domain-theme.cjs");
  const WIDE = "/^[0-9a-f]{32}$/", NARROW = "[0-9a-f]{8}";
  assert.ok(session.includes(WIDE + ".test(v)"), "会话 zuThemeHexId 认 32 位");
  assert.ok(!session.includes(NARROW), "会话里不得残留 8 位 id 校验（2026-12-17：它把真机 trial 事件当坏载荷丢弃，试用永远没有首帧）");
  assert.ok(entry.includes(WIDE + ".test(String(boot.instance))") && entry.includes(WIDE + ".test(String(boot.nonce))"), "包 activate 断言 32 位");
  assert.equal(domain.split("op.instance = rid(16);").length - 1, 1, "试用 instance 取 16 字节");
  assert.equal(domain.split("op.nonce = rid(16);").length - 1, 1, "试用 nonce 取 16 字节");
  assert.ok(domain.includes("const instance = rid(16), nonce = rid(16);"), "theme-load 同宽");
  for (const narrow of ["op.instance = rid(4)", "op.nonce = rid(4)", "instance = rid(4), nonce = rid(4)"]) assert.ok(!domain.includes(narrow), "域里不得再用 4 字节 boot id：" + narrow);
});
