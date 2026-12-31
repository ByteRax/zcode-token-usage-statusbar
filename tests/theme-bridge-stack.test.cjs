"use strict";
/* 真桥栈（跨层集成，2026-12-17 真机缺陷回归）：真域 → 引导脚本 → 真 SnowTale 包（隔离世界 B）⇄ 真会话
 * 05-theme-session.js（主世界 A）⇄ client 桩。两个世界共享同一份 DOM 桩，彼此只经 postMessage 通信——
 * 每条出站消息先过 structuredClone 再派发给两个世界的监听（浏览器语义：DOM 节点／函数克隆不了，DataCloneError）。
 * 此前各层单测各自为政：域的 themeExec 是桩、会话的 postMessage 不克隆、包用例直接 instance.handle——
 * boot id 8 位对 32 位、mount 载荷带 DOM 元素这两类真机必挂的缺陷都是全绿的。
 * 钉住：trial 事件 → 会话建试用实例 → hello／mount 过桥 → 包挂载出首帧 → 会话发 theme-ready（带 operationId／token）
 * → 提交快照到达 → 转正揭示图层 → promote 过桥。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const webcrypto = require("node:crypto").webcrypto;
const pack = require("./helpers/theme-pack-load.cjs");
const { TEl } = require("./helpers/mini-dom.cjs");
const coreDom = require("./helpers/theme-core-dom.cjs");
const { createCatalogFixture, createFakeStore, loadThemeDomain, makeWindow, clone, realTokensPayload, schemaPackage, trialEvent } = require("./helpers/theme-fixtures.cjs");

const ROOT = path.resolve(__dirname, "..");
const FACTORY = (body) => "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})\n";
/* 依赖桩包（iife-factory 原文，经域的下载链落成对象、逐字拼进引导脚本）：pixi 给 11 名；fx 的运行时桩让 GPU 挂载成功 */
const PIXI_STUB = FACTORY("\n".concat(["Application", "Container", "Sprite", "Graphics", "Texture", "CanvasSource", "Shader", "RendererType", "Rectangle", "Mesh", "Geometry"]
  .map((n) => "__raxExports." + n + " = class " + n + " {};").join("\n")));
const FX_STUB = FACTORY(`
__raxExports.raxCreateShaderLayer = function () { return {}; };
__raxExports.raxCreateSurfaceRegistry = function () { return { replace: function () { return 0; }, findLedge: function () { return null; }, floors: function () { return []; }, list: function () { return []; }, dispose: function () {} }; };
__raxExports.raxCreateThemeFxRuntime = function (opts) {
  var runtime = { opts: opts, scene: null, mounted: false, disposed: false, events: { on: function () { return function () {}; } },
    setScene: function (scene) { this.scene = scene; },
    mount: function () { this.mounted = true; if (this.scene && typeof this.scene.mount === "function") this.scene.mount({ stage: { addChild: function () {} }, app: { renderer: { resolution: 2 } } }); return Promise.resolve(true); },
    getStatus: function () { return { renderer: this.mounted ? "pixi" : "none", frames: 0 }; },
    pause: function () {}, resume: function () {},
    dispose: function () { this.disposed = true; if (this.scene && typeof this.scene.dispose === "function") this.scene.dispose(); } };
  return runtime;
};`);

async function pump(dom, rounds = 8) {
  const fireTimers = () => { for (let id = timerSeq.next; id <= timerSeq.next + 64; id++) dom.win.fireTimer(id); };   // 自适应画质按真实时钟探测：把挂起的定时器一并放行
  const timerSeq = { next: 1 };
  for (let round = 0; round < 4; round++) {
  for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
    const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
    for (const [, fn] of list) fn(i * 50);
  }
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
    const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
    for (const [, fn] of list) fn(500 + i * 50);
  }
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  fireTimers();
  }
}

test("真桥栈：trial → hello/mount 过桥 → 真包首帧 → theme-ready → 提交快照 → 转正揭示 → promote", async () => {
  /* 1) 真域走到试用：清单里的 snowtale 是真包工厂，依赖是桩包，结构描述包与工具同形 */
  const fx = createCatalogFixture();
  /* 结构描述包用真 spec（与工具 node_extract_schema 同源）：包挂载时按它校验 mount.settings，夹具的小 schema 会被包拒绝 */
  const realSpec = JSON.parse(JSON.stringify(pack.loadFragments(["01-config.js"], {}).zuSnowSettingsSpec()));
  const sources = { pixi: PIXI_STUB, fx: FX_STUB, "snowtale.schema": schemaPackage(realSpec, "snowtale.schema@1.0.0"), snowtale: pack.buildPackFactorySource() };
  const built = fx.buildCatalog(Object.assign({ rawText: (id) => sources[id] }, pack.packVersions()));   // 清单版本随真包
  const h = loadThemeDomain({ deps: { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: createFakeStore() } });
  const wc = makeWindow(1);
  h.transport.push({ body: built.bytes });
  for (const p of built.obj.packages) h.transport.push({ match: (url) => url.endsWith(p.assetName), body: built.compressed.get(p.id + "@" + p.version) });
  const tokens = realTokensPayload();
  const reply = await h.request(wc, { action: "theme-prepare", protocol: 1, themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens });
  let trial = null;
  for (let i = 0; i < 600 && !trial; i++) { await h.flush(4); trial = trialEvent(wc); }
  assert.ok(trial, "走到试用");
  const bootPre = wc.isoCalls[wc.isoCalls.length - 2].code, boot = wc.isoCalls[wc.isoCalls.length - 1].code;   /* BOOT 段＋固定脚本体段 */

  /* 2) 两个世界共享一份 DOM；出站消息一律 structuredClone 后派发给两个世界的 message 监听 */
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const made = [];
  const origCreate = dom.doc.createElement;
  dom.doc.createElement = (tag) => {   /* Core 建的图层要带完整的属性面；画布仍走包夹具工厂（带 getContext） */
    if (String(tag).toLowerCase() === "canvas") return origCreate(tag);
    /* 图层用包夹具的元素工厂（包在它上面出首帧），再补 Core 需要的属性面（hasAttribute／removeAttribute／style） */
    const node = dom.makeLayer();
    delete node._attrs["data-zu-theme-layer"];
    node.setAttribute = (name, v) => { node._attrs[name] = String(v); };   // 包夹具的 setAttribute 是空实现；Core 与包都要在这里读写标记
    node.hasAttribute = (name) => Object.hasOwn(node._attrs, name);
    node.removeAttribute = (name) => { delete node._attrs[name]; };
    node.style = { cssText: "", visibility: "" };
    made.push(node);
    return node;
  };
  const origQuery = dom.doc.querySelector;
  dom.doc.querySelector = (sel) => {   /* 包按实例 id 查回 Core 建的图层／设置槽（两个世界看到同一份 DOM） */
    const m = /^\[data-zu-theme-(instance|slot)="([0-9a-f]{32})"\]$/.exec(sel);
    if (m) return made.find((n) => n.getAttribute("data-zu-theme-" + m[1]) === m[2]) || null;
    return origQuery(sel);
  };
  const worlds = [];
  const traffic = [];   // 桥上往来（断言失败时随消息打印，定位用）
  const post = (from, msg) => { const data = structuredClone(msg); traffic.push((data.dir === "host" ? "→包 " : "包→ ") + JSON.stringify(data).slice(0, 240)); for (const w of worlds) for (const fn of w.listeners) fn({ source: w.win, data }); };
  const mkWorld = (base) => {
    const w = { listeners: [], win: base };
    w.win.addEventListener = (type, fn) => { if (type === "message") w.listeners.push(fn); };
    w.win.removeEventListener = (type, fn) => { if (type === "message") w.listeners = w.listeners.filter((x) => x !== fn); };
    w.win.postMessage = (msg) => post(w.win, msg);
    worlds.push(w);
    return w;
  };
  if (process.env.ZU_BRIDGE_DEBUG) {   // 排障开关：包在 rAF／定时器里的异常本来会被吞掉，这里打出来
    const raf = dom.win.requestAnimationFrame, st = dom.win.setTimeout;
    dom.win.requestAnimationFrame = (fn) => raf((t) => { try { fn(t); } catch (e) { console.error("[raf]", e && e.stack || e); } });
    dom.win.setTimeout = (fn, ms) => st(() => { try { fn(); } catch (e) { console.error("[timer]", e && e.stack || e); } }, ms);
    process.on("unhandledRejection", (e) => console.error("[rejection]", e && e.stack || e));
  }
  const packWorld = mkWorld(Object.create(dom.win));   /* 隔离世界：只有标准全局与共享 DOM，没有插件闭包名 */
  const ctxB = vm.createContext({ window: packWorld.win, document: dom.doc, performance: dom.win.performance, setTimeout, clearTimeout, console });
  vm.runInContext(bootPre, ctxB, { filename: "zusage-theme://boot", timeout: 10000 });
  assert.equal(vm.runInContext(boot, ctxB, { filename: "zusage-theme://pkg", timeout: 10000 }), trial.instance, "引导脚本在隔离世界激活真包");
  const mainWorld = mkWorld({ setTimeout, clearTimeout, crypto: webcrypto, performance: dom.win.performance });   /* 主世界：Core 会话 */
  const ctxA = vm.createContext({ window: mainWorld.win, document: dom.doc, setTimeout, clearTimeout });
  for (const name of ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctxA, { filename: name });

  /* 3) 会话：client 桩记录请求；快照先是原生 */
  let doc = { schemaVersion: 2, revision: 1, activeThemeId: "builtin.native", lock: null, previous: null, runtime: { quality: "adaptive" }, settings: {} };
  const requests = [];
  const client = { snapshot: () => JSON.parse(JSON.stringify(doc)), subscribe: (fn) => { client.subs = (client.subs || []).concat(fn); return () => {}; },
    onEvent: (fn) => { client.evt = (client.evt || []).concat(fn); return () => {}; },
    request: (action, payload, done) => { requests.push({ action, payload: JSON.parse(JSON.stringify(payload)), done }); return "r" + requests.length; },
    lang: () => "zh", tokens: () => tokens, loadError: () => null };
  /* 统计队列用桩（真队列的 get 要等主进程回执，本用例的 client 桩不应答）：设置全链只关心 ui／edit／settings 三种帧 */
  const statistics = { recorded: [], record(k, v) { statistics.recorded.push([k, v]); }, query(clear, done) { done({ ok: true, today: {}, total: {} }); } };
  const session = ctxA.zuThemeCreateSession({ client, document: dom.doc, window: mainWorld.win, generation: 1, lang: "zh", statistics });
  const status = () => JSON.parse(JSON.stringify(session.status()));

  /* 4) trial 事件 → 会话建试用实例 → hello／mount 过桥 → 真包挂载 → 首帧 → theme-ready */
  client.evt.forEach((fn) => fn(JSON.parse(JSON.stringify(trial))));
  await pump(dom);
  const layer = made.find((n) => n.getAttribute("data-zu-theme-instance") === trial.instance);
  assert.ok(layer, "Core 建了图层并以实例 id 标记");
  assert.equal(layer.getAttribute("data-zu-theme-layer"), "1", "包给同一个元素打上自己的图层标记（按 id 查回成功）");
  const ready = requests.find((r) => r.action === "theme-ready");
  const packDiag = () => { try { return JSON.stringify(packWorld.win.__raxThemeDiag()); } catch (e) { return "n/a " + e; } };
  assert.ok(ready, "真包首帧后会话发 theme-ready：" + JSON.stringify(status()) + JSON.stringify(session.drops()) + " 包诊断 " + packDiag() + "\n" + traffic.join("\n"));
  assert.deepEqual(ready.payload, { operationId: trial.operationId, token: trial.token });
  assert.equal(layer.hasAttribute("hidden"), true, "试用首帧不揭示图层");
  const dropsMid = JSON.parse(JSON.stringify(session.drops()));
  assert.equal(Object.values(dropsMid).every((v) => v === 0), true, "桥上零丢弃、零投递失败：" + JSON.stringify(dropsMid));   // drops 键集随协议演进（Theme 2.1 增 unknownCap），钉值为零不钉键集

  /* 5) 提交成功：快照切到试用锁 → 转正：揭开展示、promote 过桥 */
  const promoted = [];
  const spy = (event) => { if (event.data.type === "promote") promoted.push(event.data); };
  packWorld.win.addEventListener("message", spy);
  /* 真域走完 theme-ready → 提交：提交后的文档（首次安装已落 schema defaults）就是会话看到的快照 */
  assert.equal((await h.request(wc, { action: "theme-ready", protocol: 1, operationId: trial.operationId, token: trial.token })).ok, true);
  for (let i = 0; i < 200; i++) { await h.flush(4); if (h.inst.api.debugOps().get(trial.operationId).finished) break; }
  assert.equal(h.inst.api.debugOps().get(trial.operationId).stage, "done");
  doc = JSON.parse(JSON.stringify(h.deps.themeStore.get().doc));
  assert.deepEqual(doc.settings.snowtale, realSpec.defaults, "首次提交写入 schema defaults");
  assert.equal(doc.locks.snowtale.digest, trial.lockDigest);
  client.subs.forEach((fn) => fn());
  await pump(dom);
  assert.equal(layer.hasAttribute("hidden"), false, "转正揭示图层");
  assert.equal(promoted.length, 1, "promote 恰一次过桥");
  assert.equal(status().state, "ready");
  assert.deepEqual(status().instances.map((i) => [i.themeId, i.mode]), [["snowtale", "live"]]);
  assert.ok(!requests.some((r) => r.action === "theme-load"), "转正沿用试用实例，不重新载入");
  assert.ok(dom.doc.body.children.includes(layer) || layer.parent === dom.doc.body, "图层挂在文档上");

  /* 6) 设置落盘全链（2026-12-17 隔离宿主 #14）：Core 标记设置槽 → ui 过桥 → 包按 id 查回并渲染真表单 → 用户拖滑块
   * → edit 过桥 → 面板关闭（中心调 applySettingsEdit）→ theme-apply → 真域按签名 schema 校验＋提交 → 快照 →
   * settings 过桥回包 → 重开面板表单回填新值。包自判无效的草稿不提交。 */
  const slot = new TEl("div");
  made.push(slot);
  session.openSettings(slot);
  await pump(dom);
  const frames = (dir, type) => traffic.filter((t) => t.startsWith(dir) && t.includes('"type":"' + type + '"'));
  assert.equal(slot.getAttribute("data-zu-theme-slot"), trial.instance, "Core 在槽元素上写实例 id");
  assert.equal(frames("→包 ", "ui").length >= 1, true, "ui 帧过桥：" + traffic.slice(-6).join("\n"));
  const depth = slot.querySelector('[data-theme-field="maxPileDepth"]');
  assert.ok(depth, "包在同一个槽元素里渲染出表单（按 id 查回）");
  assert.equal(depth.value, "44", "表单初值＝首次提交落盘的 schema defaults");
  const revBefore = doc.revision;
  depth.value = "40";
  slot.listeners.find(([type]) => type === "input")[1]({ target: depth });
  await pump(dom);
  assert.equal(frames("包→ ", "edit").length, 1, "拖滑块即发 edit 草稿");
  let receipt = null;
  assert.equal(session.applySettingsEdit((r) => { receipt = JSON.parse(JSON.stringify(r || null)); }), true, "面板关闭：会话里有草稿才提交");
  const save = requests.find((r) => r.action === "theme-apply");
  assert.ok(save, "草稿经 theme-apply 落盘（此前整条链没有任何调用方）");
  assert.equal(save.payload.expectedRevision, revBefore);
  assert.deepEqual([...save.payload.candidate.activeThemeIds], ["snowtale"]);
  assert.equal(save.payload.candidate.settings.snowtale.maxPileDepth, 40);
  assert.equal(save.payload.candidate.settings.snowtale.density, realSpec.defaults.density, "其余字段随草稿原样");
  const applied = await h.request(wc, Object.assign({ action: "theme-apply" }, save.payload));
  assert.equal(applied.ok, true, "真域按签名 schema 校验后提交：" + JSON.stringify(applied).slice(0, 200));
  save.done(applied);
  assert.deepEqual(receipt && receipt.ok, true, "回执经 done 交回中心");
  doc = JSON.parse(JSON.stringify(h.deps.themeStore.get().doc));
  assert.equal(doc.revision, revBefore + 1);
  assert.equal(doc.settings.snowtale.maxPileDepth, 40);
  client.subs.forEach((fn) => fn());
  await pump(dom);
  assert.ok(frames("→包 ", "settings").some((t) => t.includes('"maxPileDepth":40')), "新设置经 settings 帧过桥回包：" + traffic.slice(-8).join("\n"));
  assert.equal(frames("包→ ", "status").some((t) => t.includes("degraded")), false, "包接受新设置，不降级");
  session.openSettings(slot);
  await pump(dom);
  assert.equal(slot.querySelector('[data-theme-field="maxPileDepth"]').value, "40", "重开面板：表单按新权威快照回填");
  const density = slot.querySelector('[data-theme-field="density"]');
  density.value = "abc";
  slot.listeners.find(([type]) => type === "input")[1]({ target: density });
  await pump(dom);
  assert.equal(session.applySettingsEdit(), false, "包自判无效的草稿（NaN）不提交");
  assert.equal(requests.filter((r) => r.action === "theme-apply").length, 1);
  const dropsEnd = JSON.parse(JSON.stringify(session.drops()));
  assert.equal(Object.values(dropsEnd).every((v) => v === 0), true, JSON.stringify(dropsEnd));
});
