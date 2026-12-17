"use strict";
/* 生产下载通道（domain-theme.cjs httpsReq，specs/theme-on-demand.md §5 下载规则 1–3、7、8）。
 * 其余下载用例都注入假 transport；这里不注入——域用内核 https 服务在真 TLS 套接字上跑完整链路：
 * 回环自签源（tests/helpers/market-tls-fixture.cjs）→ 清单 → 对象 → 校验 → 安装 → 试用。
 * 信任材料只经用例的 https 服务包装注入（生产代码路径逐字不变）；「证书不受信」一例用裸 https
 * 模块，断言通道不放宽证书校验。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const https = require("https");
const tls = require("./helpers/market-tls-fixture.cjs");
const { createCatalogFixture, loadThemeDomain, makeWindow, createFakeStore, trialEvent } = require("./helpers/theme-fixtures.cjs");

const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.0", "snowtale@1.0.0", "snowtale.schema@1.0.0"];
/* 用例的信任包装：只把回环自签证书加进信任材料（夹具证书没有 127.0.0.1 的 SAN，主机名校验在包装里放行）。 */
const trusted = { request(o, cb) { return https.request(Object.assign({}, o, { ca: tls.cert, checkServerIdentity: () => undefined }), cb); } };

async function startOrigin(fx, built) {
  const hits = [], faults = new Map();
  const byName = new Map(built.obj.packages.map((p) => [p.assetName, built.compressed.get(p.id + "@" + p.version)]));
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const pathname = new URL(req.url, "https://127.0.0.1").pathname;
    hits.push(pathname);
    const f = faults.get(pathname) || {};
    if (f.status) { res.writeHead(f.status); res.end("nope"); return; }
    if (f.redirect) { res.writeHead(302, { location: f.redirect }); res.end(); return; }
    const moved = pathname.startsWith("/moved-") ? pathname.slice(7) : "";   // 重定向落点：同一对象的别名路径
    const body = pathname === "/releases/stable.json" ? Buffer.from(fx.sign(built.bytes)) : byName.get(moved || pathname.slice(1));
    if (!body) { res.writeHead(404); res.end("not found"); return; }
    const payload = Buffer.from(body);
    if (f.tamper) payload[Math.floor(payload.length / 2)] ^= 1;   // 修改一个字节
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(body.length) });
    if (f.stall) { res.write(payload.subarray(0, 16)); return; }   // 发一小段后停住：不结束、不断开
    if (f.reset) {   // 截断流：声明全长，发一半就断开套接字
      res.write(payload.subarray(0, Math.floor(payload.length / 2)));
      setTimeout(() => res.destroy(), 5);
      return;
    }
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return { port, hits, faults, base: "https://127.0.0.1:" + port,
    asset: (key) => built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName,
    bytes: (key) => built.obj.packages.find((p) => p.id + "@" + p.version === key).compressedBytes,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

async function setup(t, { httpsService = trusted } = {}) {
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const origin = await startOrigin(fx, built);
  t.after(() => origin.close());
  const trust = Object.assign({}, fx.trust, { sources: [{ id: "loopback", redirectHosts: ["127.0.0.1"],
    catalog: origin.base + "/releases/<channel>.json", objects: origin.base + "/<assetName>" }] });
  const store = createFakeStore();
  /* transport 显式置 undefined（缺省注入点）：域必须自建生产下载通道 */
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust }, themeStore: store, transport: undefined },
    services: { https: httpsService } });
  const wc = makeWindow(1);
  /* 真套接字靠事件循环轮次推进；退避与总时长走虚拟时钟，每轮推进一点 */
  const pump = async (fn, what) => {
    /* 每轮推进 25 ms 虚拟时钟；最坏路径＝3 次尝试各等满 60 s 总时长＋退避 4 s，预算留到 200 s 余量 */
    for (let i = 0; i < 20000; i++) {
      await h.flush(2);
      if (fn()) return fn();
      await h.timers.advance(25);
    }
    throw new Error(what + " did not arrive");
  };
  const prepare = (req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1, lang: "zh", tokens: TOKENS }, req));
  const trial = () => pump(() => trialEvent(wc), "trial");
  const terminal = (operationId) => pump(() => { const op = h.inst.api.debugOps().get(operationId); return op && op.finished ? op : null; }, "terminal");
  const ready = (operationId, token) => h.request(wc, { action: "theme-ready", protocol: 1, operationId, token });
  return Object.assign({ h, wc, fx, built, origin, store, prepare, trial, terminal, ready }, origin);
}

test("首次下载走真 TLS：清单 → 四个对象 → 校验 → 安装 → 试用，字节账与命中数逐项对上", async (t) => {
  const s = await setup(t);
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.trial();
  assert.equal(trial.themeId, "snowtale");
  assert.equal((await s.ready(reply.operationId, trial.token)).ok, true);
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "done", JSON.stringify(op));
  const total = SNOW_PKGS.reduce((n, k) => n + s.bytes(k), 0);
  assert.equal(op.tr, total, "实际传输字节＝闭包压缩字节（清单信封另计）");
  for (const key of SNOW_PKGS) {
    assert.equal(s.hits.filter((p) => p === "/" + s.asset(key)).length, 1, key + " 恰好下载一次");
  }
  assert.equal(s.hits.filter((p) => p === "/releases/stable.json").length, 1, "清单取一次");
  assert.equal(s.store.calls.commit, 1, "首帧成功后只提交一次");
  assert.equal(s.h.broadcasts.length, 1);
  assert.equal(s.h.broadcasts[0].activeThemeId, "snowtale");
});

test("截断流（声明全长、发一半断开）归网络类：有界重试后 offline，不落半包对象", async (t) => {
  const s = await setup(t);
  const victim = s.asset("fx@1.0.0");
  s.faults.set("/" + victim, { reset: true });
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "failed");
  assert.equal(op.error, "offline");
  assert.equal(s.hits.filter((p) => p === "/" + victim).length, 3, "单源首试＋2 次有界重试");
  assert.equal(s.store.calls.commit, 0, "失败不提交");
  assert.equal(s.h.broadcasts.length, 0, "原主题（默认）保持，不广播");
  assert.equal(Object.keys(s.h.memfs.snapshot().filter((p) => p.includes("/staging/"))).length, 0, "无 staging 残留");
});

test("修改一个字节：integrity_failed，校验类错误不重试、不换源", async (t) => {
  const s = await setup(t);
  const victim = s.asset("fx@1.0.0");
  s.faults.set("/" + victim, { tamper: true });
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "failed");
  assert.equal(op.error, "integrity_failed");
  assert.equal(s.hits.filter((p) => p === "/" + victim).length, 1, "摘要不符即终止");
  assert.equal(s.store.calls.commit, 0);
});

test("发一半后停住：总时长 60 s 裁决 timeout，有界重试后仍超时则 offline", async (t) => {
  const s = await setup(t);
  const victim = s.asset("fx@1.0.0");
  s.faults.set("/" + victim, { stall: true });
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "failed");
  assert.equal(op.error, "timeout");
  assert.equal(s.hits.filter((p) => p === "/" + victim).length, 3);
  assert.equal(s.store.calls.commit, 0);
});

test("空闲超时走 socket 空闲计时：停住的响应按 timeout 上抛", async (t) => {
  let idleMs = null;
  const fast = { request(o, cb) {
    const req = trusted.request(o, cb);
    const real = req.setTimeout.bind(req);
    req.setTimeout = (ms, fn) => { idleMs = ms; return real(60, fn); };   // 用例只缩短空闲窗口，生产回调原样
    return req;
  } };
  const s = await setup(t, { httpsService: fast });
  const victim = s.asset("fx@1.0.0");
  s.faults.set("/" + victim, { stall: true });
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await s.terminal(reply.operationId);
  assert.equal(idleMs, 30000, "连接/空闲窗口 30 s（规格 §5.3）");
  assert.equal(op.stage, "failed");
  assert.equal(op.error, "timeout");
});

test("证书不受信：裸 https 模块下握手失败归 offline，通道不放宽证书校验", async (t) => {
  const s = await setup(t, { httpsService: https });
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await s.terminal(reply.operationId);
  assert.equal(op.stage, "failed");
  assert.equal(op.error, "offline");
  assert.equal(s.hits.length, 0, "握手都没过：源端零命中");
  assert.equal(s.store.calls.commit, 0);
});

test("同主机同端口的一跳重定向照常跟随（每跳过白名单）", async (t) => {
  const s = await setup(t);
  const victim = s.asset("fx@1.0.0");
  const moved = "/moved-" + victim;
  s.faults.set("/" + victim, { redirect: s.base + moved });
  s.faults.set(moved, {});
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const trial = await s.trial();
  assert.equal((await s.ready(reply.operationId, trial.token)).ok, true);
  assert.equal((await s.terminal(reply.operationId)).stage, "done", "同主机同端口的一跳重定向照常下载");
  assert.equal(s.hits[0], "/releases/stable.json");
  assert.ok(s.hits.indexOf(moved) > s.hits.indexOf("/" + victim), "先命中 302 再落到重定向地址（并发 2 下对象到达顺序不定，只比对先后）");
});

test("越界重定向（外域／异端口）与 404：不越过允许源，终态给出对应错误", async (t) => {
  const evil = await setup(t);
  const a = evil.asset("fx@1.0.0");
  evil.faults.set("/" + a, { redirect: "https://evil.example/" + a });
  const first = await evil.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  assert.equal((await evil.terminal(first.operationId)).error, "unsafe_redirect");
  assert.equal(evil.hits.filter((p) => p === "/" + a).length, 1, "校验类错误不重试");
  assert.equal(evil.store.calls.commit, 0);

  const missing = await setup(t);
  const b = missing.asset("fx@1.0.0");
  missing.faults.set("/" + b, { status: 404 });
  const second = await missing.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: 1 });
  const op = await missing.terminal(second.operationId);
  assert.equal(op.error, "not_found");
  assert.equal(missing.hits.filter((p) => p === "/" + b).length, 3, "not_found 属网络类：有界重试后终止");
});
