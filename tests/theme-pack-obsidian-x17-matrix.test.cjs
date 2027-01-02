"use strict";
/* X17（W2 稳定性专项）：obsidian 全套配色×光效 100 组合实例级自动冒烟
 * （matrix.csv X17「全套配色与光效两两组合自动冒烟，100组合无异常且风格可以撤销」）。
 *
 * 期望锚：tests/fixtures/theme-r2/catalog.json 的 palettes(10)×lights(10)（A08 仓库内固定锚）——
 * 组合枚举与逐组合期望全部从 catalog 读取，绝不从 src 枚举反推期望再比对自身。
 * 逐组合（settings.palette2=P × settings.lightFx=L，其余真 spec defaults）实例级断言：
 *  ① 不抛错、不上报 fault（diag phase 保持 ready＝Core 会话侧的 running，绝不 degraded）、
 *     unknownMessages（包侧丢弃账，Core drops.badPayload 的对侧）为 0、firstFrame 正常发出；
 *  ② 配色生效：documentElement 变体属性＝P 对应值（夹具宿主 dark＋follow 默认 → "<base>-dark"），
 *     样式表作用域到该变体选择器且带 --zu-obs-* 令牌；卸载后属性/样式整体摘除、宿主挂载期间
 *     后写的样式存活（风格可撤销）；
 *  ③ 光效生效（对照 catalog.lights proof）：fx 画布（zu-obs-fx-canvas）恰好一张、legacy rim 停泊。
 *     持续动画类（rainbow/aurora/breath/duet/progress）推进若干帧后 2D 笔迹前进（painter 在跑）；
 *     瞬态类 pointer（挂指针→画→离开缓退到 fx 笔迹停增）与 spark（粒子出现）同样有笔迹前进；
 *     静态类 halo/glass/solid 画过一帧后稳定重绘为 0（halo「稳定后重绘为零」；solid 单色单宽无动画；
 *     glass 与 halo/solid 同属 isStaticMode 收敛族，catalog proof 不要求动画，X20 语义下不欠帧）。
 *  ④ 每组合切换到枚举中的下一组合再切回 legacy 默认后 dispose：定时器/rAF 排队/画布台账/诊断
 *     登记表回基线（M28 口径），100 次往返。
 * 另含：四旧配色回归——legacy `palette` 经典四套各自挂载不异常、attr 只落经典枚举不收 2.1 新值、
 * 旧字段白名单保持四套（新 id 拒入旧字段、收于 palette2）。
 * 负向自证：OBS_PACK_DIR 可指向 /tmp 变异副本（删 14-light-fx.js 的 spark 分支），spark 组合必须红。
 * 口径：夹具级冒烟（2D/时钟/Worker 均为桩，无真实 GPU/合成器）——证明脚本层组合无异常与风格可撤销；
 * 真机 100 组合视觉取证另由 A07 承担（本文件不断言像素）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const fx = require("./helpers/obsidian-x17-fixture.cjs");

const CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "theme-r2", "catalog.json"), "utf8"));
const PALETTES = CATALOG.palettes;
const LIGHTS = CATALOG.lights;
assert.equal(PALETTES.length, 10, "catalog palettes = 10");
assert.equal(LIGHTS.length, 10, "catalog lights = 10");

/* 光效家族（实现真相：14-light-fx.js needsFrame/isStaticMode；halo/solid 由 catalog proof 钉死） */
const CONTINUOUS = new Set(["rainbow", "aurora", "breath", "duet", "progress"]);
const TRANSIENT = new Set(["pointer", "spark"]);
/* 静态收敛族：glass 与 halo 同为 isStaticMode（画一帧即稳定）；solid 单色无动画 */
const CONVERGENT = new Set(["halo", "glass", "solid"]);
for (const l of LIGHTS) {
  assert.ok(CONTINUOUS.has(l.id) || TRANSIENT.has(l.id) || CONVERGENT.has(l.id), "catalog light classified: " + l.id);
}

/* 枚举顺序：i = li*10 + pi；下一组合＝i+1（模 100），行界处恰好发生 动画↔静态 双向切换 */
const COMBOS = [];
for (let li = 0; li < LIGHTS.length; li++) {
  for (let pi = 0; pi < PALETTES.length; pi++) COMBOS.push({ P: PALETTES[pi].id, L: LIGHTS[li].id });
}

/* 共享沙箱：100 组合同世界往返（包级状态如变体缓存/登记表随组合自然复用） */
const sbx = fx.loadSandbox();
const contract = sbx.ctx.zuObsidianSettingsContract();

/* documentElement 变体属性读取（absent 规整为 null，与 DOM getAttribute 语义一致） */
function paletteAttr() {
  return sbx.docElAttrs.has("data-zu-obsidian-palette") ? sbx.docElAttrs.get("data-zu-obsidian-palette") : null;
}
function fxCanvasesOf(stage) {
  return stage.compParent.children.filter((c) => c.getAttribute && c.getAttribute("data-zu-obsidian-fx") === "1");
}
function rimCanvasesOf(stage) {
  return stage.compParent.children.filter((c) => c.getAttribute && c.getAttribute("data-zu-obsidian-rim") === "1");
}

/* 单组合全流程：挂载 → 逐 proof 断言取证 → 切下一组合 → 切回 legacy → dispose → 回基线。
 * 返回纯数据记录（字符串/计数），断言actual/expected 绝不放 DOM 节点。任何路径都保证 dispose。 */
function runCombo(P, L, nextP, nextL) {
  const posted = [];
  const rec = { palette: P, light: L };
  const stage = fx.buildStage(sbx.doc);
  const { api, inst, nonce } = fx.activate(sbx.ctx, posted);
  try {
    fx.mountLive(sbx.ctx, api, inst, nonce, { palette2: P, lightFx: L });
    rec.faults = posted.filter((m) => m && m.type === "fault").length;
    rec.phase = api.status().phase;
    rec.unknown = api.status().unknownMessages;
    rec.firstFrame = posted.some((m) => m && m.type === "firstFrame");
    rec.attr = paletteAttr();
    const themeStyle = sbx.styles.get("zu-obsidian-theme-style");
    rec.styleText = themeStyle ? String(themeStyle.textContent) : "";
    rec.fxCount = fxCanvasesOf(stage).length;
    rec.rimParked = rimCanvasesOf(stage).length;
    /* 宿主在主题挂载期间写入自己的样式（风格可撤销的对照物） */
    sbx.head.appendChild({ id: "zu-host-x17-style", textContent: ".x17-host{color:inherit}" });

    const cv = fxCanvasesOf(stage)[0];
    const c2d = cv && cv._ctx;
    const strokeCount = () => (c2d ? c2d.ops.filter((o) => o.op === "stroke").length : 0);
    const arcCount = () => (c2d ? c2d.ops.filter((o) => o.op === "arc").length : 0);
    const opsCount = () => (c2d ? c2d.ops.length : 0);
    /* 绘制类 op（真画笔迹）；setTransform/clearRect 等前置开销不算——fx 在宿主循环里空转时仍会有前置 op */
    const paintCount = () => (c2d ? c2d.ops.filter((o) => o.op === "stroke" || o.op === "arc" || o.op === "fill" || o.op === "fillRect" || o.op === "fillText").length : 0);
    const strokesAtMount = strokeCount();
    rec.mountStrokes = strokesAtMount;
    if (CONTINUOUS.has(L)) {
      sbx.clock.pumpFrames(8, 16);
      rec.painted = strokeCount() > strokesAtMount; /* 持续动画：笔迹随帧前进 */
    } else if (L === "pointer") {
      sbx.doc.emit("pointermove", { type: "pointermove", clientX: 400, clientY: 560, target: fx.makeEl("div") });
      sbx.clock.pumpFrames(8, 16);
      rec.painted = strokeCount() > 0; /* 投影高光被画出 */
      sbx.doc.emit("pointerleave", { type: "pointerleave" });
      /* 离开缓退＝fx 绘制笔迹停止增长（真 spec defaults 下 horizon 环境光仍占宿主帧、fx 每帧只余
       * setTransform/clearRect 前置开销，fx 单项收敛才是本组合 proof；宿主循环在 dispose 后回零由
       * ④ 的 baseline 断言覆盖）。 */
      let guard = 0, stableRun = 0, lastPaint = paintCount();
      while (guard++ < 300 && stableRun < 4) {
        sbx.clock.pumpFrames(1, 16);
        const nowPaint = paintCount();
        if (nowPaint === lastPaint) stableRun++; else { stableRun = 0; lastPaint = nowPaint; }
      }
      rec.pointerSettled = stableRun >= 4;
    } else if (L === "spark") {
      sbx.clock.pumpFrames(12, 16);
      rec.painted = arcCount() > 0; /* 粒子被画出 */
    } else {
      const opsAt = opsCount();
      sbx.clock.pumpFrames(8, 16);
      rec.stableRedrawOps = opsCount() - opsAt; /* 稳定后零重绘 */
      rec.painted = strokesAtMount > 0; /* 挂载帧确实画过 */
      if (L === "solid") {
        const strokes = c2d.ops.filter((o) => o.op === "stroke");
        rec.solidStyles = [...new Set(strokes.map((s) => String(s.style)))].length;
        rec.solidWidths = [...new Set(strokes.map((s) => Number(s.width)))].length;
      }
    }

    /* ④a 切换到下一组合（palette 与 lightFx 同时换挡，含动画↔静态行界） */
    api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings",
      settings: Object.assign(contract.defaults(), { palette2: nextP, lightFx: nextL }),
      runtime: { quality: "adaptive" } });
    rec.nextAttr = paletteAttr();
    rec.nextFxCount = fxCanvasesOf(stage).length;
    /* ④b 切回 legacy 默认 */
    api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings",
      settings: contract.defaults(), runtime: { quality: "adaptive" } });
    rec.legacyAttr = paletteAttr();
    rec.legacyFxCount = fxCanvasesOf(stage).length;
    rec.legacyRimCount = rimCanvasesOf(stage).length;
    /* ④c dispose → M28 口径回基线 */
    api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "dispose" });
    rec.baseTimers = sbx.clock.pendingTimers();
    rec.baseRaf = sbx.clock.pendingRaf();
    rec.aliveCanvases = fx.aliveCanvases(sbx.canvases);
    rec.diagKeys = Object.keys(sbx.win.__raxThemeDiags || {}).length;
    rec.zeroInstances = typeof sbx.win.__raxThemeDiag === "function" ? sbx.win.__raxThemeDiag().instances : -1;
    rec.attrGone = paletteAttr() === null;
    rec.styleGone = !sbx.styles.has("zu-obsidian-theme-style");
    const hostStyle = sbx.styles.get("zu-host-x17-style");
    rec.hostStyleSurvives = !!hostStyle && hostStyle.textContent === ".x17-host{color:inherit}";
    rec.faults = posted.filter((m) => m && m.type === "fault").length; /* 全程重计 */
  } finally {
    try { api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "dispose" }); } catch (e) { }
    fx.resetCanvasRecords(sbx.canvases);
  }
  return rec;
}

function assertCombo(rec, nextP, nextL) {
  const tag = rec.palette + " × " + rec.light;
  /* ① 无异常 */
  assert.equal(rec.faults, 0, tag + ": no fault posted (never degraded)");
  assert.equal(rec.phase, "ready", tag + ": phase ready (=running at core side)");
  assert.equal(rec.unknown, 0, tag + ": unknownMessages/drops-side count 0");
  assert.ok(rec.firstFrame, tag + ": firstFrame posted");
  /* ② 配色生效且可撤销 */
  assert.equal(rec.attr, rec.palette + "-dark", tag + ": documentElement variant attr = palette");
  assert.ok(rec.styleText.includes('html[data-zu-obsidian-palette="' + rec.palette + '-dark"]'), tag + ": css scoped to variant");
  assert.ok(rec.styleText.includes("--zu-obs-warn:"), tag + ": zu-obs tokens present");
  /* ③ 光效生效（catalog.lights proof 口径） */
  assert.equal(rec.fxCount, 1, tag + ": exactly one fx canvas (zu-obs-fx-canvas)");
  assert.equal(rec.rimParked, 0, tag + ": legacy rim parked while fx active");
  assert.ok(rec.painted, tag + ": fx painter painted (proof path reached render branch)");
  if (CONVERGENT.has(rec.light)) {
    assert.equal(rec.stableRedrawOps, 0, tag + ": stable → zero redraw");
  }
  if (rec.light === "pointer") assert.equal(rec.pointerSettled, true, tag + ": pointer glow stops painting after leave (retract converges)");
  if (rec.light === "solid") {
    assert.equal(rec.solidStyles, 1, tag + ": solid single color");
    assert.equal(rec.solidWidths, 1, tag + ": solid single stroke width");
  }
  /* ④ 往返：下一组合生效 → legacy 默认回旧渲染 → dispose 回基线 */
  assert.equal(rec.nextAttr, nextP + "-dark", tag + ": switch to next combo applies its palette");
  assert.equal(rec.nextFxCount, 1, tag + ": fx canvas survives combo switch");
  assert.equal(rec.legacyFxCount, 0, tag + ": fx canvas removed on legacy switch");
  assert.equal(rec.legacyRimCount, 1, tag + ": legacy rim canvas restored");
  assert.equal(rec.legacyAttr, "obsidian", tag + ": legacy default palette attr");
  assert.equal(rec.baseTimers, 0, tag + ": timers back to baseline");
  assert.equal(rec.baseRaf, 0, tag + ": rAF queue back to baseline");
  assert.equal(rec.aliveCanvases, 0, tag + ": canvases back to baseline");
  assert.equal(rec.diagKeys, 0, tag + ": diag registry cleared");
  assert.equal(rec.zeroInstances, 0, tag + ": zero-resource diag snapshot");
  assert.equal(rec.attrGone, true, tag + ": palette attr revoked on dispose");
  assert.equal(rec.styleGone, true, tag + ": theme style revoked on dispose");
  assert.equal(rec.hostStyleSurvives, true, tag + ": host style written during mount survives uninstall");
}

test("catalog anchor: pack settings enums cover the catalog palettes/lights (expectations come from catalog)", () => {
  for (const p of PALETTES) {
    assert.ok(contract.spec.fields.palette2.values.includes(p.id), "palette2 enum has " + p.id);
  }
  for (const l of LIGHTS) {
    assert.ok(contract.spec.fields.lightFx.values.includes(l.id), "lightFx enum has " + l.id);
  }
  assert.equal(COMBOS.length, 100, "enumerated combo count = 100");
});

test("X17 matrix: palette×light 100 combos mount clean, effects follow their proof, every style revocable, legacy round-trip back to baseline", async (t) => {
  for (let i = 0; i < COMBOS.length; i++) {
    const cur = COMBOS[i];
    const next = COMBOS[(i + 1) % COMBOS.length];
    await t.test(cur.P + " × " + cur.L, () => {
      const rec = runCombo(cur.P, cur.L, next.P, next.L);
      assertCombo(rec, next.P, next.L);
    });
  }
});

test("X17 matrix: shared sandbox at baseline after the 100 round-trips (M28)", () => {
  assert.equal(sbx.clock.pendingTimers(), 0, "no pending timers after 100 combos");
  assert.equal(sbx.clock.pendingRaf(), 0, "no pending rAF after 100 combos");
  assert.equal(fx.aliveCanvases(sbx.canvases), 0, "no live canvases after 100 combos");
  assert.equal(Object.keys(sbx.win.__raxThemeDiags || {}).length, 0, "diag registry empty after 100 combos");
});

test("legacy palette field: four classic palettes mount clean, attr stays classic, old enum never takes 2.1 values", () => {
  const c = contract;
  const LEGACY_FOUR = ["obsidian", "warm", "crystal", "alabaster"];
  const LEGACY_DARK_PAIRING = { obsidian: "obsidian", warm: "warm", crystal: "obsidian", alabaster: "warm" };
  /* 旧字段白名单仍是经典四套；catalog 新 id 拒入旧字段、收于 palette2 */
  assert.deepEqual(JSON.parse(JSON.stringify(c.spec.fields.palette.values)), LEGACY_FOUR);
  for (const p of PALETTES) {
    assert.equal(c.validateSettings(Object.assign(c.defaults(), { palette: p.id })), false, "new id rejected in legacy palette field: " + p.id);
    assert.equal(c.validateSettings(Object.assign(c.defaults(), { palette2: p.id })), true, "new id accepted in palette2: " + p.id);
  }
  for (const id of LEGACY_FOUR) {
    const posted = [];
    const stage = fx.buildStage(sbx.doc);
    const { api, inst, nonce } = fx.activate(sbx.ctx, posted);
    fx.mountLive(sbx.ctx, api, inst, nonce, { palette: id, palette2: "legacy", lightFx: "legacy" });
    assert.equal(posted.filter((m) => m && m.type === "fault").length, 0, id + ": no fault on legacy mount");
    assert.equal(api.status().phase, "ready", id + ": phase ready");
    assert.equal(api.status().unknownMessages, 0, id + ": no unknown frames");
    const attr = String(paletteAttr());
    assert.equal(attr, LEGACY_DARK_PAIRING[id], id + ": classic pairing under dark host");
    assert.ok(LEGACY_FOUR.includes(attr), id + ": attr within classic enum");
    assert.equal(/-(dark|light)$/.test(attr), false, id + ": attr is not a 2.1 variant id");
    assert.equal(fxCanvasesOf(stage).length, 0, id + ": no fx canvas in legacy mode");
    assert.equal(rimCanvasesOf(stage).length, 1, id + ": legacy rim canvas present");
    sbx.head.appendChild({ id: "zu-host-x17-legacy-style", textContent: ".x17-legacy{color:inherit}" });
    api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "dispose" });
    assert.equal(sbx.clock.pendingTimers(), 0, id + ": timers baseline");
    assert.equal(sbx.clock.pendingRaf(), 0, id + ": rAF baseline");
    assert.equal(fx.aliveCanvases(sbx.canvases), 0, id + ": canvases baseline");
    assert.equal(Object.keys(sbx.win.__raxThemeDiags || {}).length, 0, id + ": diag registry cleared");
    assert.equal(sbx.styles.has("zu-obsidian-theme-style"), false, id + ": theme style revoked");
    assert.equal(paletteAttr(), null, id + ": palette attr revoked");
    const hostStyle = sbx.styles.get("zu-host-x17-legacy-style");
    assert.ok(hostStyle && hostStyle.textContent === ".x17-legacy{color:inherit}", id + ": host style survives uninstall");
    fx.resetCanvasRecords(sbx.canvases);
  }
});
