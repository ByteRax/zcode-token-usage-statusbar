"use strict";
/* A09（R2 稳定性专项）：清单拉取（fCat）逐跳校验的客户端行为（06 额外审查项「核对发布工具与客户端实际行为」）。
 * 对象下载的重定向规则已由 tests/theme-assets-download.test.cjs 锁定（外部主机／异端口／>3 跳/userinfo）；
 * 这里钉「清单 URL」同一条 open() 路径的缺口：合法跳转放行并走通安装、相对路径 location 按源主机重建 https、
 * 降级 http／外部主机／超长 location／超过 3 跳 → unsafe_redirect（非网络类失败：不切镜像源）、超长清单
 * 中止于 too_large。与发布工具（scripts/theme_pkg.py fetch_live_catalog）的逐跳门同口径，二者由
 * tests/test_theme_pkg.py::TestLiveCatalogHopCheck 与本文件分别从两侧锁定。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createFakeStore, createCatalogFixture, loadThemeDomain,
  makeWindow, clone, ASSETS_ROOT, flush } = require("./helpers/theme-fixtures.cjs");

const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const ASSETS_POSIX = ASSETS_ROOT;
const CATALOG_MAX = 262144;

function setup(t) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog({ sequence: 7 });
  const transport = createTransport(timers);
  const store = createFakeStore();
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } },
    services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const waitTerminal = async (operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const prepare = (req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1, lang: "zh", tokens: TOKENS }, req));
  return { h, wc, memfs, transport, store, fx, built, waitTerminal, prepare };
}

const catalogUrl = () => "https://catalog.test.example/releases/stable.json";

test("合法跳转（redirectHosts 内）→ 清单拉取放行、安装走通", async (t) => {
  const s = setup(t);
  const entry = s.built.obj.packages.find((p) => p.id === "snowtale");
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: "https://objects.test.example/mirror/stable.json" });
  s.transport.push({ match: (url) => url === "https://objects.test.example/mirror/stable.json", body: s.built.bytes });
  for (const key of ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"]) {
    const asset = s.built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built.compressed.get(key) });
  }
  void entry;
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  for (let i = 0; i < 900 && !trialOf(s.wc); i++) await flush(4);
  const trial = trialOf(s.wc);
  assert.ok(trial, "合法跳转后清单被接受、对象下载、试用发生");
  const ready = await s.h.request(s.wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, null, JSON.stringify(op.error));
  assert.equal(s.store.get().doc.locks.snowtale.version, "1.0.1");
});

test("相对路径 location 按源主机重建 https 并放行", async (t) => {
  const s = setup(t);
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: "/files/stable.json" });
  s.transport.push({ match: (url) => url === "https://catalog.test.example/files/stable.json", body: s.built.bytes });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.ok(check.latest, "相对跳转按源主机重建后拉到清单");
});

test("降级 http 的跳转 → unsafe_redirect（非网络类：不切镜像、清单不落盘、配置不动）", async (t) => {
  const s = setup(t);
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: "http://catalog.test.example/files/stable.json" });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check.ok, check.error], [false, "unsafe_redirect"], JSON.stringify(check));
  assert.equal(s.memfs.existsSync(ASSETS_POSIX + "/catalog/7.json"), false, "清单未落盘");
  assert.deepEqual(s.store.get().doc.activeThemeIds, [], "配置不动");
});

test("跳转外部主机 → unsafe_redirect；错误前无接受状态", async (t) => {
  const s = setup(t);
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: "https://evil.example/stable.json" });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check.ok, check.error], [false, "unsafe_redirect"], JSON.stringify(check));
  assert.equal(s.memfs.existsSync(ASSETS_POSIX + "/catalog/7.json"), false);
});

test("超长 location（>2048）→ unsafe_redirect", async (t) => {
  const s = setup(t);
  const long = "https://objects.test.example/" + "a".repeat(2100) + "/stable.json";
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: long });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check.ok, check.error], [false, "unsafe_redirect"], JSON.stringify(check));
});

test("清单跳转超过 3 跳 → unsafe_redirect", async (t) => {
  const s = setup(t);
  s.transport.push({ match: (url) => url === catalogUrl(), redirect: "https://objects.test.example/1/stable.json" });
  s.transport.push({ match: (url) => url === "https://objects.test.example/1/stable.json", redirect: "https://objects.test.example/2/stable.json" });
  s.transport.push({ match: (url) => url === "https://objects.test.example/2/stable.json", redirect: "https://objects.test.example/3/stable.json" });
  s.transport.push({ match: (url) => url === "https://objects.test.example/3/stable.json", redirect: "https://objects.test.example/4/stable.json" });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check.ok, check.error], [false, "unsafe_redirect"], JSON.stringify(check));
});

test("清单超长（>262144 B）→ too_large 中止", async (t) => {
  const s = setup(t);
  s.transport.push({ match: (url) => url === catalogUrl(), body: Buffer.alloc(CATALOG_MAX + 1, 0x20) });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.deepEqual([check.ok, check.error], [false, "too_large"], JSON.stringify(check));
  assert.equal(s.memfs.existsSync(ASSETS_POSIX + "/catalog/7.json"), false, "超长清单不落盘");
});

function trialOf(wc) {
  for (let i = wc.themeEvents.length - 1; i >= 0; i--) if (wc.themeEvents[i].type === "trial") return wc.themeEvents[i];
  return null;
}
