"use strict";
/* 下载器（specs/theme-on-demand.md §5）：超时、截断、错误摘要、流式/解压超限、逐跳校验
 * （含端口规则）、有界重试、镜像切换、空间预检与 staging 回收（T10、T13）。
 * 失败行为用 match(url) 绑定到目标对象；并发 ≤2 下其余包给正确字节，保证失败 deterministically
 * 落在目标包上。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createCatalogFixture,
  makeWindow, loadThemeDomain } = require("./helpers/theme-fixtures.cjs");

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.0", "snowtale@1.0.0", "snowtale.schema@1.0.0"];
const STAGING_DIR = "/fixture/home/raxbox-theme/assets/staging";
const OBJECTS_DIR = "/fixture/home/raxbox-theme/assets/objects";
const opOf = (h, id) => h.inst.api.debugOps().get(id);
function cloneTrust(trust) { return JSON.parse(JSON.stringify(trust)); }
function withMirror(trust, host) {
  const t = cloneTrust(trust);
  t.sources.push({ id: "test-mirror", redirectHosts: [host], catalog: "https://" + host + "/releases/<channel>.json", objects: "https://" + host + "/<assetName>" });
  return t;
}

function setup({ port = "", trust, freeBytes, catalogOpts } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture({ port });
  const built = fx.buildCatalog(catalogOpts);
  if (freeBytes !== undefined) memfs.state.freeBytes = freeBytes;
  const transport = createTransport(timers);
  transport.push({ body: fx.sign(built.bytes) });   // 目录信封恒是第一个行为
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: trust || cloneTrust(fx.trust) }, transport }, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const entryOf = (key) => built.obj.packages.find((p) => p.id + "@" + p.version === key);
  const matchPkg = (key) => (url) => url.endsWith(entryOf(key).assetName);
  const failPkg = (key, behavior) => transport.push(Object.assign({ match: matchPkg(key) }, behavior));
  const bodyPkg = (key, host = "objects.test.example") => transport.push({ match: (url) => url.includes(host) && url.endsWith(entryOf(key).assetName), body: built.compressed.get(key) });
  const waitTerminal = async (operationId, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const op = opOf(h, operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const prepare = async (themeId = "snowtale", intent = "apply") => {
    const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId, intent, expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
    assert.equal(reply.ok, true, "prepare 受理");
    return reply.operationId;
  };
  const pkgCalls = (key) => transport.calls.filter((c) => c.url.endsWith(entryOf(key).assetName));
  return { h, wc, fx, built, memfs, timers, transport, waitTerminal, prepare, entryOf, matchPkg, failPkg, bodyPkg, pkgCalls };
}

test("超时：单源 3 次尝试（60s 总时限竞态）后按 timeout 失败，有界不再试（T10）", async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) s.failPkg("pixi@8.23.0", { timeout: true });   // 每次尝试各一个悬挂
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  await s.h.flush(12);             // 让目录取回与首个对象请求先落定，再驱动时钟
  await s.timers.advance(60000);   // 第 1 次尝试超时 → 退避 1s
  await s.timers.advance(1000);
  await s.timers.advance(60000);   // 第 2 次 → 退避 3s
  await s.timers.advance(3000);
  await s.timers.advance(60000);   // 第 3 次 → 终态
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "timeout");
  assert.equal(s.pkgCalls("pixi@8.23.0").length, 3, "单源最多 1+2 次尝试");
});

test("截断（Content-Length 与 compressedBytes 不符）→ integrity_failed，不换镜像不重试（T10）", async () => {
  const s = setup();
  s.failPkg("pixi@8.23.0", { declared: "999999", body: Buffer.alloc(8) });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "integrity_failed");
  assert.equal(s.pkgCalls("pixi@8.23.0").length, 1, "校验类错误不重试");
  assert.equal(s.memfs.readdirSync(STAGING_DIR).filter((n) => n.endsWith(".part")).length, 0, "临时文件已回收");
});

test("错误摘要（等长完整字节但 sha256 不符）→ integrity_failed，临时文件回收（T13）", async () => {
  const s = setup();
  const pixi = s.built.compressed.get("pixi@8.23.0");
  const pixiEntry = s.entryOf("pixi@8.23.0");
  s.failPkg("pixi@8.23.0", { body: Buffer.alloc(pixi.length, 0x5a) });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "integrity_failed");
  await s.h.flush(30);   // 兄弟 worker 的在途下载自然收尾
  assert.equal(s.memfs.readdirSync(STAGING_DIR).filter((n) => n.endsWith(".part")).length, 0, "临时文件已回收");
  const objectsOnDisk = s.memfs.snapshot().filter((p) => p.startsWith(OBJECTS_DIR + "/"));
  assert.ok(objectsOnDisk.length >= 1 && objectsOnDisk.length <= 3, "坏对象不落盘、已完成的兄弟对象保留（实际 " + objectsOnDisk.length + "）");
  assert.equal(objectsOnDisk.some((p) => p.endsWith(pixiEntry.rawSha256)), false, "错误摘要的对象不落盘");
});

test("清单的原始摘要与解压字节不符 → integrity_failed（原始层校验独立于压缩层；签名方写错 rawSha256 的情形）", async () => {
  const wrong = "ab".repeat(32);
  const s = setup({ catalogOpts: { mutate: (o) => { const p = o.packages.find((x) => x.id === "fx"); p.rawSha256 = wrong; p.assetName = wrong + ".br"; } } });
  for (const key of SNOW_PKGS) s.bodyPkg(key);   // 压缩字节与压缩摘要都对：只有解压后的原始摘要对不上清单
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "integrity_failed");
  await s.h.flush(30);
  assert.equal(s.memfs.readdirSync(STAGING_DIR).filter((n) => n.endsWith(".part")).length, 0, "临时文件已回收");
  assert.equal(s.memfs.snapshot().filter((p) => p.endsWith(wrong)).length, 0, "原始层不符的对象不落盘");
  assert.equal(s.memfs.existsSync("/fixture/home/raxbox-theme/assets/locks"), false, "不安装");
});

test("流式超限：超过 compressedBytes 立即中止（too_large，T13）", async () => {
  const s = setup();
  const bloated = Buffer.concat([s.built.compressed.get("pixi@8.23.0"), Buffer.alloc(4096, 7)]);
  s.failPkg("pixi@8.23.0", { headers: { "content-length": String(s.entryOf("pixi@8.23.0").compressedBytes) }, body: bloated });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "too_large");
  assert.equal(s.pkgCalls("pixi@8.23.0")[0].aborted, true, "超限即中止流");
});

test("解压超限（声明 rawBytes 小于真实解压输出）→ too_large（T13）", async () => {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog({ mutate: (o) => { o.packages.find((p) => p.id === "pixi").rawBytes = 64; } });
  const transport = createTransport(timers);
  transport.push({ body: fx.sign(built.bytes) });
  for (const key of SNOW_PKGS) transport.push({ match: (url) => url.endsWith(built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName), body: built.compressed.get(key) });
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: cloneTrust(fx.trust) }, transport }, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  const op = await new Promise((resolve) => {
    let n = 0;
    const tick = async () => {
      await h.flush(4);
      const cur = h.inst.api.debugOps().get(reply.operationId);
      if ((cur && cur.finished) || n++ > 600) return resolve(cur);
      setImmediate(tick);
    };
    tick();
  });
  assert.equal(op.error, "too_large");
});

test("重定向越界：外部主机 → unsafe_redirect（T10）", async () => {
  const s = setup();
  s.failPkg("pixi@8.23.0", { redirect: "https://evil.example/downloads/" + s.entryOf("pixi@8.23.0").assetName });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "unsafe_redirect");
  assert.equal(s.pkgCalls("pixi@8.23.0").length, 1);
});

test("端口规则：源带 :8443 时异端口重定向判 unsafe_redirect，同端口放行", async () => {
  const s = setup({ port: ":8443" });
  s.failPkg("pixi@8.23.0", { redirect: "https://objects.test.example:9443/mirror/" + s.entryOf("pixi@8.23.0").assetName });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "unsafe_redirect", "异端口拒绝");
  /* 同端口 + 白名单主机：重定向后拿到对象，pixi 落盘 */
  const good = setup({ port: ":8443" });
  const asset = good.entryOf("pixi@8.23.0").assetName;
  good.transport.push({ match: (url) => url.endsWith(asset), redirect: "https://objects.test.example:8443/mirror/" + asset });
  good.transport.push({ match: (url) => url.endsWith(asset) && url.includes("/mirror/"), body: good.built.compressed.get("pixi@8.23.0") });
  for (const key of SNOW_PKGS.slice(1)) good.bodyPkg(key);
  const id2 = await good.prepare();
  for (let i = 0; i < 600 && !good.memfs.snapshot().some((p) => p === OBJECTS_DIR + "/" + good.entryOf("pixi@8.23.0").rawSha256); i++) await good.h.flush(4);
  assert.ok(good.memfs.snapshot().some((p) => p === OBJECTS_DIR + "/" + good.entryOf("pixi@8.23.0").rawSha256), "同端口重定向后对象落盘");
  await good.h.request(good.wc, { action: "theme-cancel", protocol: 1, operationId: id2 });
});

test("重定向超过 3 跳、带 userinfo → unsafe_redirect", async () => {
  const s = setup();
  const asset = s.entryOf("pixi@8.23.0").assetName;
  s.transport.push({ match: (url) => url.endsWith(asset), redirect: "https://objects.test.example/1.br" });
  s.transport.push({ match: (url) => url.endsWith("1.br"), redirect: "https://objects.test.example/2.br" });
  s.transport.push({ match: (url) => url.endsWith("2.br"), redirect: "https://objects.test.example/3.br" });
  s.transport.push({ match: (url) => url.endsWith("3.br"), redirect: "https://objects.test.example/4.br" });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "unsafe_redirect");
  const s2 = setup();
  s2.failPkg("pixi@8.23.0", { redirect: "https://user:pass@objects.test.example/x.br" });
  for (const key of SNOW_PKGS.slice(1)) s2.bodyPkg(key);
  const id2 = await s2.prepare();
  const op2 = await s2.waitTerminal(id2);
  assert.equal(op2.error, "unsafe_redirect");
});

test("有界重试：网络类错误（reset/404/timeout）同源最多重试 2 次", async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) s.failPkg("pixi@8.23.0", { reset: true });
  for (const key of SNOW_PKGS.slice(1)) s.bodyPkg(key);
  const id = await s.prepare();
  await s.h.flush(12);
  await s.timers.advance(1000);
  await s.timers.advance(3000);
  const op = await s.waitTerminal(id);
  assert.equal(op.error, "offline");
  assert.equal(s.pkgCalls("pixi@8.23.0").length, 3);
  const s404 = setup();
  s404.failPkg("pixi@8.23.0", { status: 404 });
  for (const key of SNOW_PKGS.slice(1)) s404.bodyPkg(key);
  const id2 = await s404.prepare();
  await s404.h.flush(12);
  await s404.timers.advance(1000);
  await s404.timers.advance(3000);
  const op2 = await s404.waitTerminal(id2);
  assert.equal(op2.error, "not_found");
  assert.equal(s404.pkgCalls("pixi@8.23.0").length, 3, "404 属网络类：同源有界重试");
});

test("镜像切换：网络类错误切第二源成功；校验类错误不切换", async () => {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const trust = withMirror(fx.trust, "mirror.test.example");
  const transport = createTransport(timers);
  transport.push({ body: fx.sign(built.bytes) });
  const asset = (key) => built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
  transport.push({ match: (url) => url.includes("objects.test.example") && url.endsWith(asset("pixi@8.23.0")), reset: true });
  transport.push({ match: (url) => url.includes("mirror.test.example") && url.endsWith(asset("pixi@8.23.0")), body: built.compressed.get("pixi@8.23.0") });
  for (const key of SNOW_PKGS.slice(1)) transport.push({ match: (url) => url.endsWith(asset(key)), body: built.compressed.get(key) });
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust }, transport }, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  assert.equal(reply.ok, true);
  const op = h.inst.api.debugOps().get(reply.operationId);
  await h.flush(12);   // 目录与首批对象请求落定后再驱动时钟
  for (let i = 0; i < 8 && !op.finished; i++) {
    await timers.advance(60000);
    await timers.advance(4000);
  }
  assert.ok(op.finished, "操作已终态");
  assert.notEqual(op.error, "offline", "镜像接住后不再离线");
  assert.notEqual(op.error, "timeout");
  assert.ok(transport.calls.some((c) => c.url.includes("mirror.test.example") && /\.(br|gz)$/.test(c.url)), "镜像源下载了对象");
  /* 校验类错误不切镜像：pixi 截断，镜像零调用 */
  const transport2 = createTransport(timers);
  transport2.push({ body: fx.sign(built.bytes) });
  transport2.push({ match: (url) => url.includes("objects.test.example") && url.endsWith(asset("pixi@8.23.0")), declared: "999999", body: Buffer.alloc(8) });
  transport2.push({ match: (url) => url.includes("mirror.test.example") && url.endsWith(asset("pixi@8.23.0")), body: built.compressed.get("pixi@8.23.0") });
  for (const key of SNOW_PKGS.slice(1)) transport2.push({ match: (url) => url.endsWith(asset(key)), body: built.compressed.get(key) });
  const h2 = loadThemeDomain({ deps: { themeTrust: { configured: true, trust }, transport: transport2 }, services: { fs: createMemFs(timers), timers } });
  const wc2 = makeWindow(1);
  const reply2 = await h2.request(wc2, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: { scene: {}, color: {} } });
  assert.equal(reply2.ok, true);
  const op2 = await new Promise((resolve) => {
    let n = 0;
    const tick = async () => {
      await h2.flush(4);
      const cur = h2.inst.api.debugOps().get(reply2.operationId);
      if ((cur && cur.finished) || n++ > 600) return resolve(cur);
      setImmediate(tick);
    };
    tick();
  });
  assert.equal(op2.error, "integrity_failed");
  assert.equal(transport2.calls.filter((c) => c.url.includes("mirror.test.example")).length, 0, "校验失败不切镜像");
});

test("staging 清扫：仅回收 mtime 早于 1 小时的 .part；近期文件保留", async () => {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  memfs.writeFileSync(STAGING_DIR + "/old.part", "junk");
  memfs.writeFileSync(STAGING_DIR + "/fresh.part", "junk");
  memfs.setMtime(STAGING_DIR + "/old.part", Date.now() - 2 * 3600e3);
  memfs.setMtime(STAGING_DIR + "/fresh.part", Date.now());
  const h = loadThemeDomain({ deps: {}, services: { fs: memfs, timers } });
  await h.flush(8);
  assert.deepEqual(memfs.readdirSync(STAGING_DIR).sort(), ["fresh.part"], "只回收陈旧 .part");
  assert.deepEqual(memfs.snapshot().filter((p) => p.startsWith(OBJECTS_DIR + "/")), [], "不动对象");
});
