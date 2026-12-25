"use strict";
/* 真栈集成（规格 §5／§6／§8；2026-12-17 隔离实例首装失败后的回归）：
 * 真域（根目录生成副本，与运行目录同一份字节）＋真存储（theme-store.cjs＋Python worker）＋真契约＋真文件系统＋真 TLS 源，
 * 一份数据根从不存在开始走完——首次应用（清单→四对象→校验→安装→试用→提交）→ 目录链由域自建且数据根私有（0700）
 * → 新域实例只凭磁盘离线恢复 → 第二版清单（序号＋1）写入已存在的目录、热更新只下变更包 → 回滚零网络。
 * 夹具替身（内存 fs／假 store／假 transport）各自掩盖过真机缺陷：内存 mkdirSync 从不检查父目录，
 * 首装时非递归建目录的 ENOENT 在替身里不存在；假 store 不查数据根权限。这里全部换成真的。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("https");
const tls = require("./helpers/market-tls-fixture.cjs");
const { createCatalogFixture, makeWindow, loadThemeDomain, realTokensPayload, SCHEMA_OBJ } = require("./helpers/theme-fixtures.cjs");
const contract = require("../theme-contract.cjs");
const { createThemeStore } = require("../src/theme-store.cjs");

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const TOKENS = realTokensPayload();   // 与真机请求体同源：真栈不再用缩水 tokens
const schemaPackageDefaults = JSON.parse(JSON.stringify(SCHEMA_OBJ.defaults));   // 结构描述包（夹具，工具同形工厂壳）的 defaults
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const posix = process.platform !== "win32";
/* 用例的信任包装：只把回环自签证书加进信任材料（夹具证书没有 127.0.0.1 的 SAN，主机名校验在包装里放行）。 */
const trusted = { request(o, cb) { return https.request(Object.assign({}, o, { ca: tls.cert, checkServerIdentity: () => undefined }), cb); } };

async function startOrigin(fx) {
  const state = { built: null, hits: [] };
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const pathname = new URL(req.url, "https://127.0.0.1").pathname;
    state.hits.push(pathname);
    const built = state.built;
    const body = pathname === "/releases/stable.json" ? Buffer.from(built.bytes)
      : (() => { const p = built.obj.packages.find((x) => x.assetName === pathname.slice(1)); return p ? built.compressed.get(p.id + "@" + p.version) : null; })();
    if (!body) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(body.length) });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "https://127.0.0.1:" + server.address().port;
  return Object.assign(state, { base, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) });
}

function listDir(dir) { return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null; }
function walkFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walkFiles(p, out); else out.push(p);
  }
  return out;
}

/* 一套真栈：临时 userData 下的数据根（尚不存在）＋真 store＋真域；域内定时器仍是夹具的虚拟时钟，靠 pump 逐轮推进 */
async function setup(t, { dataRoot } = {}) {
  const parent = dataRoot ? null : fs.mkdtempSync(path.join(os.tmpdir(), "theme-stack-"));
  if (parent) t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent || dataRoot, "userData", "raxbox-theme");
  const fx = createCatalogFixture();
  const origin = await startOrigin(fx);
  t.after(() => origin.close());
  const built = fx.buildCatalog();
  origin.built = built;
  const store = createThemeStore({ root, contract: contract.zuThemeContract(), python: pythonExe() });
  const trust = Object.assign({}, fx.trust, { sources: [{ id: "loopback", redirectHosts: ["127.0.0.1"],
    catalog: origin.base + "/releases/<channel>.json", objects: origin.base + "/<assetName>" }] });
  const mkDomain = ({ configured = true } = {}) => loadThemeDomain({ deps: {
    themeStore: createThemeStore({ root, contract: contract.zuThemeContract(), python: pythonExe() }),
    themeContract: contract.zuThemeContract(),
    themeTrust: { configured, trust },
    assetsRoot: path.join(root, "assets"),
    parseThemeJson: contract.parseThemeJson,
    transport: undefined },   // 生产下载通道（内核 https 服务）
  services: { fs, https: trusted } });
  const h = mkDomain();
  const wc = makeWindow(1);
  const pump = async (fn, what) => {
    /* 存储是真实子进程（数十毫秒级），套接字靠事件循环轮次推进；虚拟时钟每轮 25 ms，预算覆盖 3×60 s 重试上限 */
    for (let i = 0; i < 20000; i++) {
      await h.flush(2);
      const v = fn();
      if (v) return v;
      await h.timers.advance(25);
    }
    throw new Error(what + " did not arrive");
  };
  const prepare = (req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS }, req));
  const trials = () => wc.themeEvents.filter((e) => e.type === "trial");
  const trial = (after = 0) => pump(() => trials().slice(after).pop() || null, "trial");   // after＝此前已有的 trial 事件数（同一窗口多次操作）
  const terminal = (operationId) => pump(() => { const op = h.inst.api.debugOps().get(operationId); return op && op.finished ? op : null; }, "terminal");
  const ready = (operationId, token) => h.request(wc, { action: "theme-ready", protocol: 1, operationId, token });
  const revision = async () => (await store.get()).doc.revision;
  const install = async () => {
    const reply = await prepare({ intent: "apply", expectedRevision: await revision() });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    const first = await trial(trials().length);
    assert.equal((await ready(reply.operationId, first.token)).ok, true);
    const op = await terminal(reply.operationId);
    assert.equal(op.stage, "done", JSON.stringify(op));
    return op;
  };
  return { root, fx, origin, built, store, trust, h, wc, mkDomain, pump, prepare, trials, trial, terminal, ready, revision, install };
}

test("真栈首装：数据根不存在→首次应用自建私有目录链，清单与四对象落盘并提交进真存储；新域实例只凭磁盘离线恢复", async (t) => {
  const s = await setup(t);
  assert.equal(fs.existsSync(s.root), false, "用例自检：数据根尚未建");
  const rev0 = await s.revision();
  const list0 = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list0.ok, true, JSON.stringify(list0));
  assert.equal(fs.existsSync(s.root), false, "只读动作（theme-list／theme-get）不在磁盘初始化数据根");
  assert.equal(list0.themes.find((x) => x.id === "snowtale").state, "available");

  const op = await s.install();
  /* 目录链由域自建（此前非递归 mkdir 在缺父链时报 ENOENT＝io_error，首装必败） */
  const assets = path.join(s.root, "assets");
  assert.deepEqual(listDir(assets), ["catalog", "health.json", "locks", "objects", "staging"]);   // health.json＝提交成功记下的「跑过」版本（Theme Engine 3.1 R2，GC 的保护锚点）
  if (posix) {
    assert.equal(fs.statSync(s.root).mode & 0o777, 0o700, "数据根由域先建时必须是私有目录（存储 worker 的 private root 检查）");
    for (const f of walkFiles(s.root)) assert.equal(fs.statSync(f).mode & 0o777, 0o600, "文件一律 0600：" + f);
  }
  assert.deepEqual(listDir(path.join(assets, "catalog")), ["7.json"], "清单按序号落盘");
  assert.equal(listDir(path.join(assets, "objects")).length, 4, "闭包四对象各一份");
  assert.equal(listDir(path.join(assets, "locks")).length, 1, "一把锁");
  assert.deepEqual(listDir(path.join(assets, "staging")), [], "暂存目录清空");
  assert.ok(!walkFiles(s.root).some((f) => /\.tmp-|\.part$/.test(f)), "无临时文件残留");
  const total = SNOW_PKGS.reduce((n, k) => n + s.built.obj.packages.find((p) => p.id + "@" + p.version === k).compressedBytes, 0);
  assert.equal(op.tr, total, "实际传输字节＝闭包压缩字节");
  const doc = (await s.store.get()).doc;
  assert.deepEqual(doc.activeThemeIds, ["snowtale"]);
  assert.equal(doc.locks.snowtale.version, "1.0.1");
  assert.equal(doc.revision, rev0 + 1, "真存储提交恰一次");
  /* 首次安装：文档里还没有该主题的设置 → 提交时落结构描述的 defaults（包挂载要求设置键齐全；空设置会被包判 invalid mount payload） */
  assert.deepEqual(JSON.parse(JSON.stringify(doc.settings.snowtale)), JSON.parse(JSON.stringify(schemaPackageDefaults)), "首次提交写入 schema defaults");
  assert.deepEqual(Object.keys(doc.settings), ["snowtale"]);

  /* 模拟重启：新域实例＋新 store 客户端，通道关闭（信任根占位），只凭磁盘恢复 */
  const again = s.mkDomain({ configured: false });
  const wc2 = makeWindow(1);
  const got = await again.request(wc2, { action: "theme-get", protocol: 1 });
  assert.equal(got.ok, true);
  assert.deepEqual([...got.snapshot.activeThemeIds], ["snowtale"]);
  assert.equal(got.snapshot.locks.snowtale.version, "1.0.1");
  const load = await again.request(wc2, { action: "theme-load", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(load.ok, true, JSON.stringify(load));
  assert.equal(load.version, "1.0.1");
  assert.deepEqual(wc2.isoCalls.map((c) => c.worldId), [1010, 1010], "下载字节只在隔离世界 1010 执行（BOOT 段＋固定脚本体段）");
  assert.ok(wc2.isoCalls[0].code.includes(JSON.stringify(TOKENS).slice(0, 24)), "引导脚本内嵌同一份 tokens");
  assert.equal(s.origin.hits.length, 5, "首装＝清单 1 次＋对象 4 次；离线恢复零网络");
});

test("真栈更新试用失败：盘上留下新版锁文件，theme-list／theme-check 仍以运行中的版本为准并标可更新（2026-12-17 隔离宿主 #17）", async (t) => {
  const s = await setup(t);
  await s.install();
  const next = s.fx.buildCatalog({ versions: { snowtale: "1.0.2" }, sequence: 8 });
  s.origin.built = next;
  const rev = await s.revision();
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(check.ok, true, JSON.stringify(check));
  const seen = s.trials().length;
  const reply = await s.prepare({ intent: "update", expectedRevision: rev });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  await s.trial(seen);
  const op = await s.terminal(reply.operationId);   // 不回 theme-ready：试用 8 s 超时
  assert.equal(op.stage, "failed", JSON.stringify(op));
  assert.equal(op.error, "init_failed");
  const doc = (await s.store.get()).doc;
  assert.equal(doc.locks.snowtale.version, "1.0.1", "原版本保持活动");
  assert.equal(doc.revision, rev, "失败的更新不提交");
  assert.equal(listDir(path.join(s.root, "assets", "locks")).length, 2, "新版锁文件随 install 阶段落盘并留存（重试不必重下）");
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  const theme = list.themes.find((x) => x.id === "snowtale");
  assert.equal(theme.state, "active");
  assert.equal(theme.installedVersion, "1.0.1", "活动主题的已安装版本＝运行中的版本，不是盘上最新锁");
  assert.deepEqual(JSON.parse(JSON.stringify(theme.latest)), { version: "1.0.2", sequence: 8 }, "仍标可更新（重试入口不丢）");
  const again = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.current, "1.0.1");
  assert.equal(again.latest.version, "1.0.2");
});

test("真栈热更新：第二版清单写入已存在的目录链、只下变更包；回滚零网络", async (t) => {
  const s = await setup(t);
  await s.install();
  const next = s.fx.buildCatalog({ versions: { snowtale: "1.0.2" }, sequence: 8 });
  s.origin.built = next;
  const snow = (b) => b.obj.packages.find((p) => p.id === "snowtale");
  assert.notEqual(snow(next).rawSha256, snow(s.built).rawSha256, "用例自检：新版包字节确实不同");
  const rev = await s.revision();
  const hits0 = s.origin.hits.length;
  /* check 拉新清单：清单 8 写进已存在的 catalog 目录（此前非递归 mkdir 报 EEXIST＝io_error，二次清单必败） */
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale", lang: "zh", tokens: TOKENS });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.deepEqual(JSON.parse(JSON.stringify(check.latest)), { version: "1.0.2", sequence: 8 }, "回执来自域所在的 vm realm，按值比较");
  assert.deepEqual(listDir(path.join(s.root, "assets", "catalog")), ["7.json", "8.json"]);
  assert.deepEqual(s.origin.hits.slice(hits0), ["/releases/stable.json"], "check 只取清单");
  const seen = s.trials().length;
  const reply = await s.prepare({ intent: "update", expectedRevision: rev });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const first = await s.trial(seen);
  assert.equal((await s.ready(reply.operationId, first.token)).ok, true);
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "done", JSON.stringify(op));
  assert.deepEqual(JSON.parse(JSON.stringify((await s.store.get()).doc.settings.snowtale)), schemaPackageDefaults, "已有设置的更新不覆盖：设置原样保留");
  assert.deepEqual(s.origin.hits.slice(hits0 + 1), ["/" + snow(next).assetName], "热更新只下载变更包（pixi／fx／schema 不重下）");
  assert.equal(op.tr, snow(next).compressedBytes);
  const doc = (await s.store.get()).doc;
  assert.equal(doc.locks.snowtale.version, "1.0.2");
  assert.equal(doc.previousLocks.snowtale && doc.previousLocks.snowtale.version, "1.0.1", "上一版留作回滚锚点");
  assert.equal(listDir(path.join(s.root, "assets", "objects")).length, 5, "新旧 snowtale 对象并存，共享对象不重复");
  assert.deepEqual(listDir(path.join(s.root, "assets", "staging")), []);

  const hits1 = s.origin.hits.length;
  const back = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: doc.revision });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.snapshot.locks.snowtale.version, "1.0.1", "回滚到上一版");
  assert.equal(s.origin.hits.length, hits1, "回滚零网络");
});
