"use strict";
/* W1-A01（IF-v1 §3.2 / 03 §1「诊断」条）：theme-diag 按实例读取。
 * 旧形状 {} 行为完全不变（仍回 { ok, diag } 单入口快照，脚本不读实例登记表）；
 * 新形状 { instances: [{ instance, themeId }, ...] }（≤8 项）在隔离世界一次执行：
 * 逐 id 读 window.__raxThemeDiags[instance]（新登记位），缺失回退 [themeId]（同主题 live/trial 互覆的旧键），
 * 再回退单入口 window.__raxThemeDiag()，每行标 source: "instance"|"theme"|"legacy"；
 * 三级取值同规则：登记值优先是函数（读取现算，frames／t 前进）则调用取返回值，纯数据对象直接用，其它类型 invalid；
 * 行级白名单（有限数值／布尔／null／≤64 短串／纯数据对象：每层 ≤32 键、嵌套 ≤2 层，拒函数／DOM／数组／原型键）、
 * 单实例抛错隔离、回执 ≤16KiB 截断（truncated:true）、请求形状非法 invalid_request。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, clone } = require("./helpers/theme-fixtures.cjs");

const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32), D = "d".repeat(32);
const json = (v) => JSON.stringify(v);

/* themeExec 替身：把域发来的脚本放进带 window 的 vm 沙箱真执行（隔离世界的最低保真）；
 * exec 参数可整替（测失败面／坏回执）。 */
function setup(iso, exec) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const transport = createTransport(timers);
  const store = createFakeStore();
  const calls = [];
  const themeExec = exec || (async (wc, code, label) => {
    calls.push({ wc, code: String(code), label });
    let result = "null";
    try { result = vm.runInNewContext(String(code), { window: iso || {}, performance: { now: () => 1234 } }); } catch (e) { result = "null"; }
    return { ok: true, result: String(result) };
  });
  const h = loadThemeDomain({ deps: { themeStore: store, transport, themeTrust: { configured: true, trust: clone(fx.trust) }, themeExec }, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  return { h, wc, calls, memfs, transport };
}

test("旧形状 {}：仍走单入口脚本，回执 { ok, diag } 形状与键集完全不变，脚本不读实例登记表", async () => {
  const iso = { __raxThemeDiag: Object.assign(() => ({ instances: 1, tickers: 2, phase: "running" }), { __zuInstance: A }),
    __raxSceneStats: { frames: 3 }, __raxDiag: { stage: "mounted" } };
  const s = setup(iso);
  const r = await s.h.request(s.wc, { action: "theme-diag" });
  assert.equal(r.ok, true, json(r));
  assert.equal(r.diags, undefined, "旧形状不带按实例回执键");
  assert.equal(r.t, undefined);
  assert.equal(json(r.diag), json({ t: 1234, instance: A, theme: { instances: 1, tickers: 2, phase: "running" }, scene: { frames: 3 }, last: { stage: "mounted" } }));
  const code = s.calls[0].code;
  assert.ok(code.includes("__raxThemeDiag"), "仍读单入口");
  assert.ok(!code.includes("__raxThemeDiags"), "旧脚本不读实例登记表");
  assert.ok(!/__raxSnowDebug/.test(code), "纯读：不翻调试开关");
  assert.equal(s.transport.calls.length, 0);
  assert.deepEqual(s.memfs.snapshot(), [], "零写盘");
});

test("新形状 instances：隔离世界按 instance 读 __raxThemeDiags，登记值函数／数据两形态都收，行标 source=instance", async () => {
  const row = { instance: A, themeId: "snowtale", version: "1.5.17", mode: "live", instances: 1, tickers: 3, phase: "running", t: 5 };
  /* 函数形态（IF-v1 §3.1 优先：读取现算，frames／t 前进） */
  const s = setup({ __raxThemeDiags: { [A]: () => row } });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r));
  assert.equal(r.t, 1234);
  assert.equal(json(r.diags), json({ [A]: Object.assign({}, row, { source: "instance" }) }), "回执行＝登记行 + source（跨 realm 按 JSON 文本比）");
  assert.equal(r.errors, undefined, "无错时不带 errors 键");
  assert.equal(r.truncated, undefined);
  assert.equal(s.calls.length, 1, "一次 themeExec 内读完所有请求实例");
  assert.equal(s.calls[0].label, "zusage-theme-diag");
  /* 数据形态（直接用） */
  const s2 = setup({ __raxThemeDiags: { [A]: row } });
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(json(r2.diags[A]), json(Object.assign({}, row, { source: "instance" })));
  /* 非法形态（字符串／函数返回非对象）→ null + errors invalid */
  const s3 = setup({ __raxThemeDiags: { [A]: "not a row", [B]: () => 42 } });
  const r3 = await s3.h.request(s3.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }] });
  assert.deepEqual([r3.diags[A], r3.errors[A]], [null, "invalid"]);
  assert.deepEqual([r3.diags[B], r3.errors[B]], [null, "invalid"]);
});

test("三级回退与 source 标记：instance 键 → themeId 键（theme）→ 单入口（legacy）→ 全缺 unavailable；instance 键优先；逐级函数形态", async () => {
  const themeRow = { instances: 2, note: "by-theme" }, legacyRow = { instances: 3, note: "legacy" };
  const s = setup({ __raxThemeDiags: { [B]: () => themeRow, snowtale: themeRow }, __raxThemeDiag: () => legacyRow });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [
    { instance: B, themeId: "snowtale" },               // instance 键命中（函数形态；同世界另有同名 themeId 键也不许串）
    { instance: A, themeId: "snowtale" },               // instance 缺 → 回退 themeId 键（数据形态）
    { instance: C, themeId: "fixture.rain" },           // 两者都缺 → 回退单入口
  ] });
  assert.equal(r.ok, true, json(r));
  assert.equal(json(r.diags[B]), json(Object.assign({}, themeRow, { source: "instance" })));
  assert.equal(json(r.diags[A]), json(Object.assign({}, themeRow, { source: "theme" })), "回退旧 themeId 键标 theme");
  assert.equal(json(r.diags[C]), json(Object.assign({}, legacyRow, { source: "legacy" })), "回退单入口标 legacy");
  assert.equal(r.errors, undefined);
  /* 优先级：instance 键与 themeId 键并存时读 instance 键，不同行不互相覆盖 */
  const s2 = setup({ __raxThemeDiags: { [A]: { mark: "inst" }, snowtale: { mark: "theme" } } });
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r2.diags[A].mark, "inst");
  assert.equal(r2.diags[A].source, "instance");
  /* 全缺（空世界）：diags[id]=null + errors[id]="unavailable" */
  const s3 = setup({});
  const r3 = await s3.h.request(s3.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r3.ok, true);
  assert.equal(r3.diags[A], null);
  assert.equal(json(r3.errors), json({ [A]: "unavailable" }));
});

test("单实例抛错隔离：登记函数抛错／getter 抛错／单入口抛错只记该行 error，其余行照常返回", async () => {
  const diags = {};
  Object.defineProperty(diags, A, { get() { throw new Error("boom"); }, enumerable: true, configurable: true });
  diags[B] = { instances: 1 };
  const s = setup({ __raxThemeDiags: diags });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r));
  assert.equal(r.diags[A], null);
  assert.equal(json(r.errors), json({ [A]: "error" }));
  assert.equal(r.diags[B].instances, 1, "其它行不受影响");
  /* 登记函数形态抛错（包端读取现算的真实失败面） */
  const s2 = setup({ __raxThemeDiags: { [A]: () => { throw new Error("row fn boom"); } } });
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r2.diags[A], null);
  assert.equal(json(r2.errors), json({ [A]: "error" }));
  /* 单入口抛错（legacy 回退）同样只记该行 */
  const s3 = setup({ __raxThemeDiag: () => { throw new Error("legacy boom"); } });
  const r3 = await s3.h.request(s3.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r3.diags[A], null);
  assert.equal(json(r3.errors), json({ [A]: "error" }));
});

test("行级白名单：长串／原型键／超 2 层嵌套／数组／超条目丢弃；全灭行回 null+invalid；不产生原型污染", async () => {
  /* 原型键经 JSON.parse 才能成为自有键（模拟跨世界回传的原始 JSON） */
  const raw = '{"t":1,"rows":{"' + A + '":{"source":"instance","row":' + JSON.stringify({
    n: 1, s: "x".repeat(80), b: true, nil: null, f64: "y".repeat(64),
    nest: { a: "z".repeat(70), b: 2 }, deep: { a: { b: 1 } }, arr: [1, 2], big: 1.5e308 * 10,
  }) + "}}}";
  const s = setup(null, async (wc, code, label) => ({ ok: true, result: raw }));
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r));
  assert.equal(json(r.diags[A]), json({ n: 1, b: true, nil: null, f64: "y".repeat(64), nest: { b: 2 }, deep: {}, big: null, source: "instance" }),
    "80/70 字符串、原型键、第 3 层对象、数组整键丢弃；Infinity 经 JSON 本就落成 null（与旧单入口 lights 同口径）放行；嵌套对象全灭留空对象");
  assert.equal(({}).p, undefined, "无原型污染");
  /* 每层条目 ≤32：40 键只留前 32，source 仍附在行上 */
  const wide = {}; for (let i = 0; i < 40; i++) wide["k" + i] = i;
  const raw2 = '{"t":1,"rows":{"' + A + '":{"source":"instance","row":' + JSON.stringify(wide) + "}}}";
  const s2 = setup(null, async () => ({ ok: true, result: raw2 }));
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(Object.keys(r2.diags[A]).length, 33, "32 个白名单键 + source");
  assert.equal(r2.diags[A].k31, 31);
  assert.equal(r2.diags[A].k32, undefined);
  /* 全灭行：null + errors invalid；合法行带未知 source 时保留该行（标签按 legacy 兜底），不因标签毁掉好数据 */
  const raw3 = '{"t":1,"rows":{"' + A + '":{"source":"instance","row":{"bad":"' + "x".repeat(65) + '"}},"' + B + '":{"source":"bogus","row":{"ok":1}}}}';
  const s3 = setup(null, async () => ({ ok: true, result: raw3 }));
  const r3 = await s3.h.request(s3.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }] });
  assert.equal(r3.diags[A], null);
  assert.equal(json(r3.errors), json({ [A]: "invalid" }), "校验全灭的行 null+invalid");
  assert.equal(json(r3.diags[B]), json({ ok: 1, source: "legacy" }), "合法行不因未知 source 丢弃");
});

test("scene 归属：__raxSceneStats() 只挂到 instance 匹配的行（沿用 DIAG_KEYS.scene 白名单），匹配不上不串到任何行", async () => {
  const sceneOf = (inst) => ({ instance: inst, frames: 600, costMs: 0.42, qualityTier: 1, qualityReason: "budget_over_3s", backend: "pixi-webgl2", flakePath: "instanced",
    flakePathFallback: "y".repeat(200), visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160, lights: Infinity,
    grid: [0, 0, 0], debug: null, campfireAt: { x: 10, y: 20 }, logo: "x".repeat(200) });
  /* 函数形态（A03 交付的现算口）＋匹配行得 scene、非匹配行不串 */
  const s = setup({ __raxThemeDiags: { [A]: { instances: 1 }, [B]: { instances: 1 } }, __raxSceneStats: () => sceneOf(A) });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r));
  assert.equal(json(r.diags[A].scene), json({ frames: 600, costMs: 0.42, qualityTier: 1, qualityReason: "budget_over_3s", backend: "pixi-webgl2", flakePath: "instanced",
    flakePathFallback: "y".repeat(80), visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160, lights: null }),
    "scene 沿用既有白名单：长串截 80、非有限数落 null、白名单外（grid／debug／campfireAt／logo／instance）不外传");
  assert.equal(r.diags[B].scene, undefined, "别人的场景统计不串行");
  /* 数据形态（非函数）照常归属 */
  const s2 = setup({ __raxThemeDiags: { [A]: { instances: 1 } }, __raxSceneStats: sceneOf(A) });
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r2.diags[A].scene.frames, 600);
  /* 旧包没有 instance 字段／统计口抛错：不挂到任何行，行本身不受影响 */
  const s3 = setup({ __raxThemeDiags: { [A]: { instances: 1 } }, __raxSceneStats: { frames: 9 } });
  const r3 = await s3.h.request(s3.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r3.diags[A].scene, undefined);
  assert.equal(r3.diags[A].instances, 1);
  const s4 = setup({ __raxThemeDiags: { [A]: { instances: 1 } }, __raxSceneStats: () => { throw new Error("scene boom"); } });
  const r4 = await s4.h.request(s4.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r4.diags[A].scene, undefined);
  assert.equal(r4.diags[A].instances, 1);
  assert.equal(r4.errors, undefined);
});

test("回执 ≤16KiB：超限截尾、被截行置 null+unavailable、标 truncated:true，总字节不超上限", async () => {
  const fat = {}; for (let i = 0; i < 32; i++) fat["k" + i] = "v".repeat(64);
  const diags = {}; for (const id of [A, B, C, "d".repeat(32), "e".repeat(32), "f".repeat(32), "0".repeat(32), "1".repeat(32)]) diags[id] = Object.assign({}, fat);
  const s = setup({ __raxThemeDiags: diags });
  const ids = Object.keys(diags);
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: ids.map((id) => ({ instance: id, themeId: "snowtale" })) });
  assert.equal(r.ok, true, json(r).slice(0, 200));
  assert.equal(r.truncated, true, "超限标 truncated");
  assert.ok(Buffer.byteLength(json(r), "utf8") <= 16384, "回执总字节 ≤16KiB");
  const kept = ids.filter((id) => r.diags[id] !== null);
  assert.ok(kept.length >= 1 && kept.length < ids.length, "保留前缀行、截掉尾部行");
  for (const id of ids.slice(kept.length)) assert.deepEqual([r.diags[id], r.errors[id]], [null, "unavailable"], "被截行 null+unavailable");
  assert.equal(r.diags[kept[0]].k0, "v".repeat(64), "保留行完整");
});

test("请求形状非法一律 invalid_request（不发隔离世界执行）：条数、十六进制、未知主题、多余键", async () => {
  const s = setup({ __raxThemeDiags: { [A]: { instances: 1 } } });
  const bad = [
    { instances: "x" },
    { instances: {} },
    { instances: null },
    { instances: new Array(9).fill({ instance: A, themeId: "snowtale" }) },
    { instances: [{ instance: "XYZ", themeId: "snowtale" }] },
    { instances: [{ instance: "a".repeat(31), themeId: "snowtale" }] },
    { instances: [{ instance: "A".repeat(32), themeId: "snowtale" }] },
    { instances: [{ instance: A, themeId: "nope" }] },
    { instances: [{ instance: A, themeId: "frostrink" }] },
    { instances: [{ instance: A, themeId: "builtin.native" }] },
    { instances: [{ instance: A, themeId: "../snowtale" }] },
    { instances: [{ instance: A }] },
    { instances: [{ instance: A, themeId: "snowtale", extra: 1 }] },
    { instances: [{ instance: 123, themeId: "snowtale" }] },
    { instances: [{ instance: A, themeId: 5 }] },
  ];
  for (const req of bad) {
    const r = await s.h.request(s.wc, Object.assign({ action: "theme-diag" }, req));
    assert.equal(r.ok, false, json(req));
    assert.equal(r.error, "invalid_request", json(req));
  }
  assert.equal(s.calls.length, 0, "非法请求不进隔离世界");
  /* 合法边界：恰 8 项放行；空数组放行（回空 diags） */
  const eight = new Array(8).fill(0).map((_, i) => ({ instance: String(i).repeat(32), themeId: "snowtale" }));
  const r8 = await s.h.request(s.wc, { action: "theme-diag", instances: eight });
  assert.equal(r8.ok, true, json(r8).slice(0, 120));
  assert.equal(Object.keys(r8.diags).length, 8);
  const r0 = await s.h.request(s.wc, { action: "theme-diag", instances: [] });
  assert.equal(r0.ok, true);
  assert.equal(json(r0.diags), "{}");
});

test("F5 行级 stringify 隔离：循环引用行／getter 抛错行只废该行（errors=error），其它行照常；不再因单行 stringify 抛错整批 diag_failed", async () => {
  /* 循环引用：登记函数返回自引用对象——旧脚本末尾整包 JSON.stringify 抛 TypeError → 整批 diag_failed；新脚本逐行 stringify */
  const circ = { instances: 1 }; circ.self = circ;
  const diags = {};
  Object.defineProperty(diags, B, { get() { throw new Error("boom"); }, enumerable: true, configurable: true });
  diags[A] = () => circ;
  diags[C] = { instances: 3 };
  const s = setup({ __raxThemeDiags: diags });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [
    { instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }, { instance: C, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r));
  assert.deepEqual([r.diags[A], r.errors[A]], [null, "error"], "循环引用行＝error");
  assert.deepEqual([r.diags[B], r.errors[B]], [null, "error"], "getter 抛错行＝error");
  assert.equal(r.diags[C].instances, 3, "好行照常");
  assert.equal(r.errors[C], undefined);
  /* scene 统计口自引用：只丢 scene 段，行不受影响 */
  const scene = { frames: 1 }; scene.self = scene;
  const s2 = setup({ __raxThemeDiags: { [A]: { instances: 1 } }, __raxSceneStats: scene });
  const r2 = await s2.h.request(s2.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
  assert.equal(r2.ok, true, json(r2));
  assert.equal(r2.diags[A].instances, 1);
  assert.equal(r2.diags[A].scene, undefined, "scene 不可序列化＝不挂段（不整批失败）");
});

test("F5 世界回执超预算：世界脚本按预算丢超限行（置 unavailable＋truncated），不整批 diag_failed；其它行照常", async () => {
  const huge = { instances: 1, blob: "x".repeat(70000) };   // 单行原始 JSON ≈70KiB，世界回执预算装不下
  const s = setup({ __raxThemeDiags: { [A]: { instances: 2 }, [B]: huge } });
  const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }, { instance: B, themeId: "snowtale" }] });
  assert.equal(r.ok, true, json(r).slice(0, 200));
  assert.deepEqual([r.diags[B], r.errors[B]], [null, "unavailable"], "装不下的行置 unavailable（不整批失败）");
  assert.equal(r.truncated, true, "世界侧丢行标 truncated");
  assert.equal(r.diags[A].instances, 2, "好行照常");
});

test("执行失败面沿用既有分类；回执坏／超长（>64KiB）回 diag_failed；同窗口同形状单飞", async () => {
  for (const [error, want] of [["exec_timeout", "window_busy"], ["unsupported_target", "unsupported_host"]]) {
    const s = setup(null, async () => ({ ok: false, error }));
    const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
    assert.equal(r.ok, false, error);
    assert.equal(r.error, want, error);
  }
  for (const result of ["null", "not json", '{"t":1}', '{"t":1,"rows":"x"}', '{"t":1,"rows":{"' + A + '":"' + "x".repeat(70000) + '"}}']) {
    const s = setup(null, async () => ({ ok: true, result }));
    const r = await s.h.request(s.wc, { action: "theme-diag", instances: [{ instance: A, themeId: "snowtale" }] });
    assert.equal(r.ok, false, "回执应被拒：" + result.slice(0, 24));
    assert.equal(r.error, "diag_failed");
  }
  /* 同窗口同形状并发只读一次；形状不同（实例表不同）各读各的 */
  const resolvers = [], seen = [];
  const s2 = setup(null, (wc, code, label) => { seen.push(code.length); return new Promise((resolve) => { resolvers.push(() => resolve({ ok: true, result: '{"t":7,"rows":{}}' })); }); });
  const l1 = [{ instance: A, themeId: "snowtale" }], l2 = [{ instance: B, themeId: "snowtale" }];
  const p1 = s2.h.inst.api.handleRequest({ action: "theme-diag", requestId: "a", instances: l1 }, s2.wc);
  const p2 = s2.h.inst.api.handleRequest({ action: "theme-diag", requestId: "b", instances: l1 }, s2.wc);
  const p3 = s2.h.inst.api.handleRequest({ action: "theme-diag", requestId: "c", instances: l2 }, s2.wc);
  assert.deepEqual(seen.length, 2, "同形状合并、异形状分飞");
  resolvers.forEach((release) => release());
  const [q1, q2, q3] = await Promise.all([p1, p2, p3]);
  assert.equal(q1.ok, true); assert.equal(q2.ok, true); assert.equal(q3.ok, true);
});
