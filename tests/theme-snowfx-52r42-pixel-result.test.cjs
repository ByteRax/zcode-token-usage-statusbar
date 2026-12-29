"use strict";
/* SnowFX 5.2 R4.2 · P2-01：真实像素测量的 PASS／FAIL／SKIP／PARTIAL 语义（三份像素用例共用的判定）。
 *
 * 历史缺陷（2026-12-28 审查复现）：theme-snowfx-52r4-material-parity 写的是
 *   if (!m || !m.results) { t.skip('页面没有返回测量结果'); return; }
 * 把求值器换成 async () => ({}) 之后，两条本该失败的用例被记成 2 条跳过（tests 3／pass 1／fail 0／skipped 2）。
 * 现在判定只有一份（helpers/pixel-validation-result.cjs），三份像素用例都调它；这里把它钉死：
 *   ① 纯判定矩阵（不依赖浏览器）：goal §10.3 逐行——{}／null／undefined／{results:{}}／{results:[]}／{results:{dark:{}}}／缺主题／缺后端／
 *      缺字段／缺样本／NaN／Infinity／负样本数／字符串数值／部分有效后端／明确上下文缺失／上下文与跳过原因冲突；
 *   ② 往三份用例的真实断言里注入同样的故障（helpers/snowfx-material-parity-page 的两条断言、52r3 口径、canvas-depth 口径）：
 *      一律抛断言错误、一次都不许 t.skip；求值器抛错（CDP 超时／页面异常／浏览器先退）原样传给用例＝失败；
 *   ③ 部分覆盖：只有 WebGL2 时验 WebGL2 相关的部分并把 WebGL1 明确记为未覆盖；只有 Canvas2D 时跑它的绝对门槛、把与 WebGL 的
 *      一致性记为未覆盖；上下文全缺才允许 SKIP。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyPixelValidation, assertPixelMeasurement, validateMeasurement, PARITY_FIELDS } = require("./helpers/pixel-validation-result.cjs");
const { assertTwoBackendParity, assertFourBackendParity } = require("./helpers/snowfx-material-parity-page.cjs");

const BOTH = { gl2: "webgl2", gl1: "webgl", c2d: "canvas2d" };
const THEMES = ["dark", "light"];
const CTX = (webgl2 = true, webgl = true, canvas2d = true) => ({ webgl2, webgl, canvas2d });
const GOOD = { surfaceMean: 0.9, topRange: 0.08, upperRange: 0.07, deepRange: 0.004, topMean: 0.93, innerMean: 0.9, contactMean: 0.82, interiorStd: 0.01, lowFreqStd: 0.002,
  blotch: 0.01, streak: 0.001, b6Mean: 0.9, b16Mean: 0.9, litMean: 0.93, leeMean: 0.88, litN: 40, leeN: 40, leftMean: 0.9, rightMean: 0.9, cool: 0.05, samples: 20000 };
const SAT = { leftTop: 0.03, rightTop: 0.03, deep34: 0.01, streak: 0.001 };
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const inlinePage = (dark, light) => Object.assign(full(dark, light), { usesPilesCanvas: false });
const page = (contexts, results, extra) => Object.assign({ contexts, results }, extra || {});
const themePage = (contexts, dark, light, extra) => page(contexts, { dark, light }, extra);
const full = (dark = {}, light = {}) => themePage(CTX(), Object.assign({ gl2: clone(GOOD), gl1: clone(GOOD), c2d: clone(GOOD), saturated: clone(SAT) }, dark),
  Object.assign({ gl2: clone(GOOD), gl1: clone(GOOD), c2d: clone(GOOD), saturated: clone(SAT) }, light), { usesPilesCanvas: true, version: 1 });
const SKIP300 = { skipped: "no webgl2 context in this headless Chrome" }, SKIP100 = { skipped: "no webgl1 context in this headless Chrome" };

/* ① 严格结果矩阵（goal §10.3 逐行；四后端形态）。 */
const MATRIX = [
  ["四条后端都有效 → PASS", full(), "pass"],
  ["{} → FAIL（历史缺陷：旧逻辑在这一格 SKIP）", {}, "fail"],
  ["null → FAIL（历史缺陷：旧逻辑 SKIP）", null, "fail"],
  ["undefined → FAIL（历史缺陷：旧逻辑 SKIP）", undefined, "fail"],
  ["数组 → FAIL", [GOOD], "fail"],
  ["{ results: {} } → FAIL", { results: {} }, "fail"],
  ["{ results: [] } → FAIL", { results: [] }, "fail"],
  ["{ contexts, results: { dark: {} } } → FAIL（缺 light、dark 里没有后端）", page(CTX(), { dark: {} }), "fail"],
  ["缺 dark → FAIL", page(CTX(), { light: { gl2: GOOD } }), "fail"],
  ["缺 light → FAIL", page(CTX(), { dark: { gl2: GOOD } }), "fail"],
  ["缺 gl2（上下文可用）→ FAIL", themePage(CTX(), { gl1: GOOD }, { gl1: GOOD }), "fail"],
  ["缺 gl1（上下文可用）→ FAIL", themePage(CTX(), { gl2: GOOD }, { gl2: GOOD }), "fail"],
  ["缺 c2d（上下文可用）→ FAIL", themePage(CTX(), { gl2: GOOD }, { gl2: GOOD }), "fail"],
  ["缺 brightness（surfaceMean）→ FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { surfaceMean: undefined, samples: 20000 }), clone(GOOD)), "fail"],
  ["缺 samples → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { samples: undefined }), clone(GOOD)), "fail"],
  ["NaN → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { innerMean: NaN }), clone(GOOD)), "fail"],
  ["Infinity → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { topRange: Infinity }), clone(GOOD)), "fail"],
  ["-Infinity → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { streak: -Infinity }), clone(GOOD)), "fail"],
  ["负样本数 → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { samples: -5 }), clone(GOOD)), "fail"],
  ["小数样本数 → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { samples: 12.5 }), clone(GOOD)), "fail"],
  ["错误字符串（\"0.9\"）→ FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { surfaceMean: "0.9" }), clone(GOOD)), "fail"],
  ["错误字符串（\"\"）→ FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { cool: "" }), clone(GOOD)), "fail"],
  ["null 字段 → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { blotch: null }), clone(GOOD)), "fail"],
  ["true 字段 → FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { litN: true, leeN: 40 }), clone(GOOD)), "fail"],
  ["样本不足（< 1000）→ FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { samples: 999 }), clone(GOOD)), "fail"],
  ["零有效像素（samples 0）→ FAIL", themePage(CTX(), Object.assign({}, clone(GOOD), { samples: 0, litN: 0, leeN: 0 }), clone(GOOD)), "fail"],
  ["测量是数组 → FAIL", themePage(CTX(), [GOOD], clone(GOOD)), "fail"],
  ["{ ok: true } 这种别的协议混进来 → FAIL（缺全部字段）", themePage(CTX(), { ok: true }, clone(GOOD)), "fail"],
  ["部分有效后端：gl1 报 skipped 且页面如实报 webgl:false → PARTIAL", themePage(CTX(true, false, true), { gl2: GOOD, gl1: SKIP100, c2d: GOOD }, { gl2: GOOD, gl1: SKIP100, c2d: GOOD }), "partial"],
  ["部分有效后端：gl1 整个缺失、页面如实报 webgl:false → PARTIAL", themePage(CTX(true, false, true), { gl2: GOOD, c2d: GOOD }, { gl2: GOOD, c2d: GOOD }), "partial"],
  ["部分有效后端：gl2 缺、gl1 在 → PARTIAL", themePage(CTX(false, true, true), { gl1: GOOD, c2d: GOOD }, { gl1: GOOD, c2d: GOOD }), "partial"],
  ["两条 WebGL 都明确缺失、Canvas2D 在 → PARTIAL（Canvas2D 的部分仍要验）", themePage(CTX(false, false, true), { c2d: GOOD }, { c2d: GOOD }), "partial"],
  ["上下文全缺且没有任何测量 → SKIP", themePage(CTX(false, false, false), {}, {}), "skip"],
  ["明确上下文缺失但没有报 contexts → FAIL（没有事实可对账）", themePage(undefined, { gl2: SKIP300, gl1: SKIP100 }, { gl2: SKIP300, gl1: SKIP100 }), "fail"],
  ["上下文与跳过原因冲突：gl2 报 skipped，contexts.webgl2 却是 true → FAIL", themePage(CTX(true, true, true), { gl2: SKIP300, gl1: GOOD }, { gl2: SKIP300, gl1: GOOD }), "fail"],
  ["上下文与跳过原因冲突：c2d 报 skipped，contexts.canvas2d 却是 true → FAIL", themePage(CTX(), { gl2: GOOD, c2d: { skipped: "no 2d context" } }, { gl2: GOOD, c2d: GOOD }), "fail"],
  ["skipped 是数字 → FAIL", themePage(CTX(true, false, true), { gl2: GOOD, gl1: { skipped: 1 } }, { gl2: GOOD, gl1: SKIP100 }), "fail"],
  ["skipped 是空字符串 → FAIL", themePage(CTX(true, false, true), { gl2: GOOD, gl1: { skipped: "" } }, { gl2: GOOD, gl1: SKIP100 }), "fail"],
  ["上下文报 false 却返回了有效测量 → 按测量判定（PASS，诊断里记一笔）", themePage(CTX(true, false, true), { gl2: GOOD, gl1: clone(GOOD), c2d: GOOD }, { gl2: GOOD, gl1: clone(GOOD), c2d: GOOD }), "pass"],
  ["部分后端里有一条测量无效 → FAIL（不会因为别的后端有效而放行）", themePage(CTX(), { gl2: GOOD, gl1: Object.assign({}, clone(GOOD), { samples: NaN }) }, { gl2: GOOD, gl1: GOOD }), "fail"],
  ["浅色里一条测量无效 → FAIL", full({}, { c2d: Object.assign({}, clone(GOOD), { surfaceMean: NaN }) }), "fail"],
  ["required 点名的后端明确缺上下文 → FAIL", themePage(CTX(true, true, false), { gl2: GOOD }, { gl2: GOOD }), "fail", { backends: BOTH, themes: THEMES, required: ["c2d"] }],
];
test("① 严格结果矩阵：只有明确的环境缺失才允许 SKIP／PARTIAL，其余一律 FAIL", () => {
  for (const [label, out, expected, spec] of MATRIX) {
    const verdict = classifyPixelValidation(out, spec || { backends: BOTH, themes: THEMES });
    assert.equal(verdict.status, expected, label + "：" + JSON.stringify({ status: verdict.status, reason: verdict.reason, failures: verdict.failures }));
    if (expected === "fail") assert.ok(verdict.failures.length >= 1 && verdict.reason, label + "：失败必须带原因");
    if (expected === "pass") { assert.deepEqual(verdict.failures, []); assert.deepEqual(verdict.envMissing, []); assert.equal(verdict.measured.length, 6, label + "：两条主题 × 三条后端都量到"); }
    if (expected === "partial") assert.ok(verdict.envMissing.length >= 1 && verdict.measured.length >= 1, label + "：既记了未覆盖项、也记了量到的：" + JSON.stringify(verdict));
  }
});

test("① 单条测量：每个字段必须是有限数，计数是非负整数，样本数有下限；缺一个就红并点名", () => {
  assert.deepEqual(validateMeasurement(GOOD), [], "完整有效的测量没有问题");
  for (const field of PARITY_FIELDS) {
    const entry = clone(GOOD); delete entry[field];
    const problems = validateMeasurement(entry);
    assert.deepEqual(problems, ["缺字段 " + field], field);
    for (const bad of [NaN, Infinity, -Infinity, "0.9", null, undefined, {}, []]) {
      const broken = clone(GOOD); broken[field] = bad;
      const p2 = validateMeasurement(broken);
      assert.equal(p2.length, 1, field + "＝" + JSON.stringify(bad) + "：" + p2.join("；"));
      assert.ok(p2[0].startsWith(field), field + "：问题要点名字段：" + p2[0]);
    }
  }
  assert.deepEqual(validateMeasurement(Object.assign({}, clone(GOOD), { samples: 20000, litN: 0, leeN: 0 })), [], "迎光坡／背光坡样本为 0 是合法计数（阈值由用例另断言）");
  assert.deepEqual(validateMeasurement(null), ["测量不是对象：null"]);
  const withSkip = validateMeasurement({ skipped: "x", samples: 20000 });
  assert.equal(withSkip[0], '带 skipped："x"', "带 skipped 的对象即使有 samples 也算问题");
  assert.ok(withSkip.length > 1, "缺的字段也逐个点名：" + withSkip.length);
});

/* ② 往真实断言里注入故障：三份用例的判定都必须抛断言错误，且一次都不许 t.skip。 */
function fakeReport() { const r = { skipped: [], diagnostics: [] }; r.skip = (m) => r.skipped.push(m); r.diagnostic = (m) => r.diagnostics.push(m); return r; }
const FAULTS = [
  ["{}", {}], ["null", null], ["undefined", undefined], ["{ results: {} }", { results: {} }], ["{ results: [] }", { results: [] }],
  ["{ results: { dark: {} } }", { results: { dark: {} } }], ["{ contexts, results: { dark: { gl2: GOOD, c2d: GOOD } } }（缺 light）", page(CTX(), { dark: { gl2: GOOD, c2d: GOOD } })],
  ["缺 gl2", themePage(CTX(), { c2d: GOOD }, { gl2: GOOD, c2d: GOOD })], ["缺 c2d", themePage(CTX(), { gl2: GOOD }, { gl2: GOOD, c2d: GOOD })],
  ["缺 surfaceMean", themePage(CTX(), { gl2: Object.assign({}, clone(GOOD), { surfaceMean: undefined }), c2d: GOOD }, { gl2: GOOD, c2d: GOOD })],
  ["缺 samples", themePage(CTX(), { gl2: Object.assign({}, clone(GOOD), { samples: undefined }), c2d: GOOD }, { gl2: GOOD, c2d: GOOD })],
  ["NaN", themePage(CTX(), { gl2: Object.assign({}, clone(GOOD), { surfaceMean: NaN }), c2d: GOOD }, { gl2: GOOD, c2d: GOOD })],
  ["Infinity", themePage(CTX(), { gl2: GOOD, c2d: Object.assign({}, clone(GOOD), { upperRange: Infinity }) }, { gl2: GOOD, c2d: GOOD })],
  ["负样本数", themePage(CTX(), { gl2: Object.assign({}, clone(GOOD), { samples: -1 }), c2d: GOOD }, { gl2: GOOD, c2d: GOOD })],
  ["字符串数值", themePage(CTX(), { gl2: GOOD, c2d: Object.assign({}, clone(GOOD), { innerMean: "0.9" }) }, { gl2: GOOD, c2d: GOOD })],
  ["上下文与跳过原因冲突（gl2 skipped 但 webgl2:true）", themePage(CTX(), { gl2: SKIP300, c2d: GOOD }, { gl2: SKIP300, c2d: GOOD })],
  ["页面没报 contexts", { results: { dark: { gl2: GOOD, c2d: GOOD }, light: { gl2: GOOD, c2d: GOOD } } }],
];
/* 只有四后端用例才量的饱和场景 */
const SAT_FAULTS = [["饱和场景的测量缺失", full({ saturated: {} })], ["饱和场景 leftTop 是 NaN", full({ saturated: Object.assign({}, clone(SAT), { leftTop: NaN }) })], ["饱和场景带 skipped", full({ saturated: { skipped: "x", leftTop: 1, rightTop: 1, deep34: 0, streak: 0 } })]];
test("② 双后端一致性断言：每种故障都抛断言错误，report.skip 一次都没被调；真实测量值超阈值同样 FAIL", () => {
  for (const [label, out] of FAULTS) {
    const report = fakeReport();
    assert.throws(() => assertTwoBackendParity(report, Object.assign({ usesPilesCanvas: true, version: 1 }, out)), (e) => e.code === "ERR_ASSERTION", label);
    assert.deepEqual(report.skipped, [], label + "：没有把故障记成跳过");
  }
  const over = full({ gl2: Object.assign({}, clone(GOOD), { deepRange: 0.03 }) });
  assert.throws(() => assertTwoBackendParity(fakeReport(), over), /WebGL 28px 以下的逐列亮度差/, "真实测量值超阈值 → FAIL");
  const ok = fakeReport();
  assert.equal(assertTwoBackendParity(ok, full()).status, "pass", "有效测量通过");
  assert.deepEqual(ok.skipped, []);
});

test("② 四后端分区断言：同上；缺内联页或内联页的测量无效同样 FAIL", () => {
  for (const [label, out] of FAULTS.concat(SAT_FAULTS)) {
    const report = fakeReport();
    assert.throws(() => assertFourBackendParity(report, Object.assign({ usesPilesCanvas: true }, clone(out)), Object.assign({ usesPilesCanvas: false }, clone(out))), (e) => e.code === "ERR_ASSERTION", label);
    assert.deepEqual(report.skipped, [], label);
  }
  for (const badInline of [{}, null, undefined, { results: {} }, { contexts: CTX(), usesPilesCanvas: false, results: { dark: {}, light: {} } }, themePage(CTX(), { c2d: { skipped: "x" } }, { c2d: GOOD })]) {
    const report = fakeReport();
    assert.throws(() => assertFourBackendParity(report, full(), badInline), (e) => e.code === "ERR_ASSERTION", "内联页：" + String(JSON.stringify(badInline)).slice(0, 60));
    assert.deepEqual(report.skipped, []);
  }
  const report = fakeReport();
  const v = assertFourBackendParity(report, full(), inlinePage());
  assert.equal(v.main.status, "pass"); assert.equal(v.inline.status, "pass");
  assert.deepEqual(report.skipped, []);
});

test("② 52r3 口径（单后端 WebGL2）与 canvas-depth 口径（扁平表）：空结果／缺字段／NaN 一律 FAIL，不记跳过", () => {
  const R3 = { backends: { gl2: "webgl2" }, fields: ["interiorMean", "interiorStd", "lowFreqStd", "blotch", "streak", "topMean", "topMinusInner", "cool", "whiteFrac"], counts: ["samples"], minSamples: 10000 };
  const good3 = { contexts: { webgl2: true }, results: { gl2: { interiorMean: 0.9, interiorStd: 0.01, lowFreqStd: 0.002, blotch: 0.01, streak: 0.001, topMean: 0.92, topMinusInner: 0.02, cool: 0.05, whiteFrac: 0.01, samples: 20000, renderer: "fake" } } };
  assert.equal(assertPixelMeasurement(fakeReport(), good3, R3).status, "pass");
  for (const [label, out] of [["{}", {}], ["null", null], ["{ skipped: 'no webgl2' }（老页面写法：没有上下文事实）", { skipped: "no webgl2" }], ["缺 samples", { contexts: { webgl2: true }, results: { gl2: Object.assign({}, good3.results.gl2, { samples: undefined }) } }],
    ["NaN", { contexts: { webgl2: true }, results: { gl2: Object.assign({}, good3.results.gl2, { cool: NaN }) } }], ["样本不足", { contexts: { webgl2: true }, results: { gl2: Object.assign({}, good3.results.gl2, { samples: 9999 }) } }]]) {
    const report = fakeReport();
    assert.throws(() => assertPixelMeasurement(report, out, R3), (e) => e.code === "ERR_ASSERTION", "52r3：" + label);
    assert.deepEqual(report.skipped, [], "52r3：" + label);
  }
  const report = fakeReport();
  assertPixelMeasurement(report, { contexts: { webgl2: false }, results: {} }, R3);
  assert.equal(report.skipped.length, 1, "页面明确报没有 WebGL2：允许跳过这一次");
  const DEPTH = { everyEntry: true, context: "canvas2d", fields: ["top", "upper", "mid", "deep", "rowStep", "F0", "F1"], counts: [], minSamples: 0 };
  const goodDepth = { contexts: { canvas2d: true }, results: { "dark:wave": { top: 0.05, upper: 0.04, mid: 0.02, deep: 0.003, rowStep: 0.001, F0: 6, F1: 26 }, "light:flatThick": { top: 0, upper: 0, mid: 0, deep: 0, rowStep: 0, F0: 6, F1: 26 } } };
  assert.equal(assertPixelMeasurement(fakeReport(), goodDepth, DEPTH).status, "pass");
  for (const [label, out] of [["{}", {}], ["null", null], ["{ skipped }（老写法）", { skipped: "no 2d context" }], ["有 results 但是空表、上下文可用", { contexts: { canvas2d: true }, results: {} }],
    ["某一项缺 deep", { contexts: { canvas2d: true }, results: { "dark:wave": { top: 0.05, upper: 0.04, mid: 0.02, rowStep: 0.001, F0: 6, F1: 26 } } }], ["某一项 NaN", { contexts: { canvas2d: true }, results: { "dark:wave": Object.assign({}, goodDepth.results["dark:wave"], { top: NaN }) } }]]) {
    const r = fakeReport();
    assert.throws(() => assertPixelMeasurement(r, out, DEPTH), (e) => e.code === "ERR_ASSERTION", "canvas-depth：" + label);
    assert.deepEqual(r.skipped, [], "canvas-depth：" + label);
  }
  const r2 = fakeReport();
  assertPixelMeasurement(r2, { contexts: { canvas2d: false }, results: {} }, DEPTH);
  assert.equal(r2.skipped.length, 1, "页面明确报 2D 上下文无法创建：允许跳过");
});

test("② 求值器抛错（CDP 超时／页面异常／浏览器先退／启动失败）：原样传给用例＝失败，不会被任何路径转成跳过", async () => {
  for (const code of ["CDP_TIMEOUT", "CDP_CLOSED", "PAGE_EXCEPTION", "CHROME_EXITED", "CHROME_START_FAILED", "CHROME_UNAVAILABLE", "CDP_PROTOCOL"]) {
    const report = fakeReport();
    const evaluate = async () => { throw Object.assign(new Error("simulated " + code), { code }); };
    await assert.rejects(async () => { const m = await evaluate(); assertTwoBackendParity(report, m); }, (e) => e.code === code, code + "：错误码原样抛出");
    await assert.rejects(async () => { const m = await evaluate(); const inline = await evaluate(); assertFourBackendParity(report, m, inline); }, (e) => e.code === code, code + "：四后端同样");
    assert.deepEqual(report.skipped, [], code + "：没有记成跳过");
  }
});

test("③ 部分覆盖：只有 WebGL2 时验 WebGL2 相关的部分并把 WebGL1 明确记为未覆盖；只有 Canvas2D 时跑绝对门槛、把与 WebGL 的一致性记为未覆盖；上下文全缺才 SKIP", () => {
  /* 只有 WebGL2＋Canvas2D（WebGL1 明确缺失） */
  let report = fakeReport();
  let m = full({ gl1: SKIP100 }, { gl1: SKIP100 }); m.contexts = CTX(true, false, true);
  let v = assertTwoBackendParity(report, m);
  assert.equal(v.status, "pass", "用例一不需要 WebGL1：照常 PASS");
  v = assertFourBackendParity(report, m, inlinePage());
  assert.equal(v.main.status, "partial", "用例二：PARTIAL");
  assert.ok(v.main.envMissing.some((item) => /WebGL1/.test(item)), "未覆盖项点名 WebGL1");
  assert.deepEqual(report.skipped, [], "部分覆盖不记跳过");
  /* 只有 WebGL1＋Canvas2D（WebGL2 明确缺失）：参照后端退到 WebGL1 */
  m = full({ gl2: SKIP300 }, { gl2: SKIP300 }); m.contexts = CTX(false, true, true);
  report = fakeReport();
  v = assertFourBackendParity(report, m, inlinePage());
  assert.equal(v.main.status, "partial");
  assert.ok(v.main.envMissing.some((item) => /WebGL2/.test(item)));
  report = fakeReport();
  v = assertTwoBackendParity(report, m);
  assert.equal(v.status, "partial", "用例一需要 WebGL2：PARTIAL——只验了 Canvas2D 的绝对门槛");
  assert.ok(report.diagnostics.some((d) => /与 WebGL2 的一致性未验证/.test(d)), "把未验证的部分写进诊断");
  assert.deepEqual(report.skipped, []);
  /* 两条 WebGL 都缺：Canvas2D 的绝对门槛与饱和场景照验，联合比较记为未覆盖 */
  m = full({ gl2: SKIP300, gl1: SKIP100 }, { gl2: SKIP300, gl1: SKIP100 }); m.contexts = CTX(false, false, true);
  report = fakeReport();
  v = assertFourBackendParity(report, m, inlinePage());
  assert.equal(v.main.status, "partial");
  assert.ok(report.diagnostics.some((d) => /两条 WebGL 都没有覆盖/.test(d)));
  /* Canvas2D 的绝对门槛不因为 WebGL 缺席而放松 */
  const weak = full({ gl2: SKIP300, gl1: SKIP100, c2d: Object.assign({}, clone(GOOD), { surfaceMean: 0.7 }) }, { gl2: SKIP300, gl1: SKIP100 }); weak.contexts = CTX(false, false, true);
  assert.throws(() => assertTwoBackendParity(fakeReport(), weak), /保持洁净新雪的量级/, "Canvas2D 自己的门槛照常断言");
  /* 上下文全缺：SKIP（这是唯一允许的跳过） */
  report = fakeReport();
  v = assertPixelMeasurement(report, themePage(CTX(false, false, false), {}, {}), { backends: BOTH, themes: THEMES });
  assert.equal(v.status, "skip");
  assert.equal(report.skipped.length, 1);
  assert.match(report.skipped[0], /全部是明确的环境缺失/, "跳过原因写明是哪几项环境缺失：" + report.skipped[0]);
});
