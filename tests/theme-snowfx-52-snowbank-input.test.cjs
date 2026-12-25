"use strict";
/* SnowFX 5.2 · 雪丘交互的输入链路（第十二节 A／B）：鼠标扫风侵蚀、点击出小坑。
 * 不新增监听、不新增 preventDefault、不碰宿主控件；全部挂在 14 既有的 document 级 pointermove／pointerdown／pointerup 通道上。
 * 真实分片（10 物理＋14 输入）＋假 DOM；固定种子。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const context = pack.loadFragments(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "43-decor-layout", "14-snow-input", "12-snow-audio"]);
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const W = 1000, H = 600, CARD = { x: 400, y: 380, width: 300, height: 160, radii: { tl: 16, tr: 16, br: 16, bl: 16 } };
const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true,
  occluders: [{ role: "composer", ...CARD }] }];
function target() {
  const events = new Map();
  return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); },
    emit(n, event = {}) { const fn = events.get(n); if (fn) fn(event); } };
}
/* 带丘的世界：先长出两侧丘（跨度 ≈340 → 峰 ≈70–100px），关掉降雪与铲车让地形静止。 */
function fixture(opts = {}) {
  const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() { return Object.assign(target(), { style: {}, setAttribute() {}, getAttribute() { return null; }, focus() {}, remove() {} }); } });
  const win = target();
  const simSurfaces = opts.simSurfaces || SURF;
  const sim = context.zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: 44, rng: lcg(5210), snowBody: true, surfaces: simSurfaces, snowViewport: { x: 0, y: 0, width: W, height: H } }, opts));
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  sim.setGeometry(simSurfaces, { width: W, height: H }, { x: 0, y: 0, width: W, height: H });
  let current = true;
  const input = context.zuSnowCreateInput({ document: doc, window: win, root, simulation: sim, snowmen: false, snowballs: false, stackLabel: "s", pointerWind: true,   /* 关掉滚雪球：悬停滚球会吸走雪，和扫风侵蚀混在一起 */
    surfaces: opts.inputSurfaces || [{ kind: "floor", rect: { x: 0, y: 0, width: W, height: H } }], isCurrent: () => current,
    subscribeInvalidation() { return () => {}; } });
  assert.equal(input.mount(), true, "输入层挂载");
  const heightAt = (x) => { const p = sim.snapshot().piles[0]; for (let i = 0; i < p.binEdges.length; i++) if (x >= p.binEdges[i][0] && x < p.binEdges[i][1]) return p.heights[i]; return null; };
  const topAt = (x) => sim.surfaceSample(0, x).top;
  const ev = (pointerId, x, y, timeStamp, extra) => Object.assign({ pointerId, button: 0, clientX: x, clientY: y, timeStamp, pointerType: "mouse", buttons: 0, cancelable: true,
    target: { closest: () => null, tagName: "DIV" }, preventDefault() { this.prevented = true; } }, extra || {});
  return { sim, doc, win, input, root, ev, heightAt, topAt, listeners: () => doc.events.size + win.events.size };
}
/* 左丘上一个雪深处（x≈200）。鼠标纵坐标按路径上各点的雪面顶取：
 *   sweepY：比路径最高点低 20px——整条路径都落在「雪面上空 ≤30px」带内；
 *   hitY：比路径最高点低 10px——整条路径都在按下的命中带（雪面顶 −14px 以内）里。 */
function onDune(f, xs = [200]) {
  let top = -Infinity;
  for (const x of xs) { const t = f.topAt(x); assert.ok(H - t > 15, "前提：x=" + x + " 是丘体（雪深 " + (H - t).toFixed(1) + "）"); top = Math.max(top, t); }
  return top;
}
const sweepY = (top) => top - 20, hitY = (top) => top - 10;

test("扫风侵蚀：中速扫过丘顶起浅沟（调 windScour，不再只认 1800 的高速门槛）；地形改变后保留，鼠标离开不恢复", () => {
  const f = fixture();
  const y = sweepY(onDune(f, [160, 200, 240, 280, 300])), h0 = f.heightAt(200);
  let calls = 0; const orig = f.sim.windScour; f.sim.windScour = function () { calls++; return orig.apply(this, arguments); };
  const erode = f.sim.erodeSnow; let erodeCalls = 0; f.sim.erodeSnow = function () { erodeCalls++; return erode.apply(this, arguments); };
  /* 路径三段与路径外各记一份列高和（收口审查第一轮 R1：此前只断言三处任一处被扫低） */
  const SEGS = [[160, 200], [200, 240], [240, 300]];
  const seg = (a, b) => { let t = 0; for (let x = a; x <= b; x += 3) t += f.heightAt(x); return t; };
  const before = SEGS.map(([a, b]) => seg(a, b)), outside0 = f.heightAt(100);
  /* 80ms 一拍：100ms 内横移 140px ＝ 1400px/s（中速） */
  f.doc.emit("pointermove", f.ev(1, 160, y, 1000));
  f.doc.emit("pointermove", f.ev(1, 300, y, 1100));
  assert.ok(calls >= 3 && calls <= 12, "中速扫过：沿线段每 16px 补一个采样点（140px ≈ 9 个，上限 12）：" + calls);
  assert.equal(erodeCalls, 0, "旧的高速侵蚀入口不再被输入层调用");
  const lowered = SEGS.map(([a, b], i) => seg(a, b) - before[i]);
  assert.ok(lowered.every((d) => d < -3), "路径三段的雪面都被扫低（列高和变化）：" + lowered.map((d) => d.toFixed(1)).join(" / "));
  assert.ok(f.heightAt(200) < h0 - 1, "丘顶采样点被扫低：" + h0.toFixed(2) + " → " + f.heightAt(200).toFixed(2));
  assert.equal(f.heightAt(100), outside0, "路径之外的雪面不动");
  const hAfter = f.heightAt(280);
  for (let i = 0; i < 120; i++) f.sim.advance(1 / 60);
  assert.ok(f.heightAt(280) <= hAfter + 2, "两秒后地形没有恢复原状（只按安息角轻微塌边）：" + hAfter.toFixed(2) + " → " + f.heightAt(280).toFixed(2));
});

test("扫风分档：慢速只扬粉不挖；快速侵蚀更深；拖拽中不发风也不侵蚀", () => {
  const f = fixture();
  const y = sweepY(onDune(f, [100, 140, 200, 250, 280])), h0 = f.heightAt(120);
  /* 慢速：100ms 内 40px ＝ 400px/s */
  f.doc.emit("pointermove", f.ev(1, 100, y, 2000));
  f.doc.emit("pointermove", f.ev(1, 140, y, 2100));
  assert.equal(f.heightAt(120), h0, "慢速不挖");
  /* 快速：100ms 内 180px ＝ 1800px/s 以上 */
  const h250 = f.heightAt(250);
  f.doc.emit("pointermove", f.ev(1, 100, y, 3000));
  f.doc.emit("pointermove", f.ev(1, 280, y, 3100));
  assert.ok(f.heightAt(250) < h250 - 0.3, "快速扫过一路侵蚀：" + h250.toFixed(2) + " → " + f.heightAt(250).toFixed(2));
  /* 拖拽中（buttons=1）：不采样 */
  const h120 = f.heightAt(120);
  f.doc.emit("pointermove", f.ev(1, 100, y, 4000, { buttons: 1 }));
  f.doc.emit("pointermove", f.ev(1, 280, y, 4100, { buttons: 1 }));
  assert.equal(f.heightAt(120), h120, "拖拽中不侵蚀");
});

test("点击出小坑：按下没动、600ms 内松手 → pokeSnow；拖动是挖沟不点坑；按太久不算点击；宿主控件上不点", () => {
  const f = fixture();
  const y = hitY(onDune(f, [160, 220, 260, 280])), h0 = f.heightAt(220);
  let pokes = 0; const orig = f.sim.pokeSnow; f.sim.pokeSnow = function () { pokes++; return orig.apply(this, arguments); };
  /* 点击 */
  f.doc.emit("pointerdown", f.ev(1, 220, y, 1000, { buttons: 1 }));
  f.doc.emit("pointerup", f.ev(1, 220, y, 1200));
  assert.equal(pokes, 1, "点击调了一次 pokeSnow");
  assert.ok(f.heightAt(220) < h0 - 0.5, "坑出现了：" + h0.toFixed(2) + " → " + f.heightAt(220).toFixed(2));
  /* 拖动：是挖沟（digSnow），不是点坑 */
  const h1 = f.heightAt(260);
  f.doc.emit("pointerdown", f.ev(1, 260, y, 2000, { buttons: 1 }));
  f.doc.emit("pointermove", f.ev(1, 275, y, 2050, { buttons: 1 }));
  f.doc.emit("pointerup", f.ev(1, 275, y, 2100));
  assert.equal(pokes, 1, "拖过不算点击");
  assert.ok(f.heightAt(262) < h1 - 0.5, "拖动是挖沟：" + h1.toFixed(2) + " → " + f.heightAt(262).toFixed(2));
  /* 按太久（>600ms）没动就松手：不算点击 */
  const h2 = f.heightAt(160);
  f.doc.emit("pointerdown", f.ev(1, 160, y, 3000, { buttons: 1 }));
  f.doc.emit("pointerup", f.ev(1, 160, y, 3800));
  assert.equal(pokes, 1, "按太久不算点击");
  assert.equal(f.heightAt(160), h2, "地形没动");
  /* 宿主控件上按下：不触发任何雪面互动 */
  const ctrl = { closest: () => ({}), tagName: "BUTTON" };
  f.doc.emit("pointerdown", f.ev(1, 220, y, 4000, { buttons: 1, target: ctrl }));
  f.doc.emit("pointerup", f.ev(1, 220, y, 4100, { target: ctrl }));
  assert.equal(pokes, 1, "宿主控件上不点坑");
});

test("输入安全不变：没有新增监听，移动路径不 preventDefault，只有按下命中雪面时才 preventDefault", () => {
  const f = fixture();
  const before = f.listeners();
  const y = hitY(onDune(f, [100, 200]));
  const move = f.ev(1, 100, y, 1000);
  f.doc.emit("pointermove", move);
  assert.equal(move.prevented, undefined, "移动不 preventDefault");
  const down = f.ev(1, 200, y, 2000, { buttons: 1 });
  f.doc.emit("pointerdown", down);
  assert.equal(down.prevented, true, "按下命中雪面时 preventDefault（避免选字，既有行为）");
  f.doc.emit("pointerup", f.ev(1, 200, y, 2100));
  assert.equal(f.listeners(), before, "监听数不变");
  f.input.dispose();
  assert.equal(f.doc.events.size + f.win.events.size, 0, "dispose 后监听清零");
});

/* ══ 第二轮审查（视觉与交互）回归 ══ */
test("扫风经过宿主控件：不挖雪，但风照采（F12 契约：扫过输入框也出风）", () => {
  const f = fixture();
  const y = sweepY(onDune(f, [160, 200, 240, 280])), h0 = f.heightAt(200), h280 = f.heightAt(280);
  let scours = 0, pulses = 0;
  const s0 = f.sim.windScour; f.sim.windScour = function () { scours++; return s0.apply(this, arguments); };
  const p0 = f.sim.pointerPulse; f.sim.pointerPulse = function () { pulses++; return p0.apply(this, arguments); };
  const ctrl = { closest: () => ({}), tagName: "TEXTAREA" };
  f.doc.emit("pointermove", f.ev(1, 160, y, 1000));
  f.doc.emit("pointermove", f.ev(1, 300, y, 1100, { target: ctrl }));   /* 中速，整段落在控件上 */
  assert.equal(scours, 0, "控件上不侵蚀雪面（与挖沟路径同一道守卫）");
  assert.ok(pulses >= 1, "风照采：" + pulses);
  assert.equal(f.heightAt(200), h0); assert.equal(f.heightAt(280), h280);
  /* 回到雪面上：侵蚀恢复 */
  f.doc.emit("pointermove", f.ev(1, 160, y, 2000));
  f.doc.emit("pointermove", f.ev(1, 300, y, 2100));
  assert.ok(scours >= 3, "回到雪面照常侵蚀：" + scours);
});

test("点击只认横竖都没动：竖着拖 40px 再松手不算点击，不出坑", () => {
  const f = fixture();
  const y = hitY(onDune(f, [160, 220, 260, 280])), h0 = f.heightAt(220);
  let pokes = 0; const orig = f.sim.pokeSnow; f.sim.pokeSnow = function () { pokes++; return orig.apply(this, arguments); };
  f.doc.emit("pointerdown", f.ev(1, 220, y, 1000, { buttons: 1 }));
  f.doc.emit("pointerup", f.ev(1, 220, y + 40, 1100));
  assert.equal(pokes, 0, "竖向拖动后松手不算点击");
  assert.equal(f.heightAt(220), h0, "地形没动");
  f.doc.emit("pointerdown", f.ev(1, 220, y, 2000, { buttons: 1 }));
  f.doc.emit("pointerup", f.ev(1, 222, y + 2, 2100));
  assert.equal(pokes, 1, "横竖都在 5px 内才算点击");
});

test("扫风的宿主控件判定只在快扫那一拍做：慢速与节流期内的 pointermove 不调 closest（不扫 DOM）", () => {
  const f = fixture();
  let closestCalls = 0;
  const target = { closest() { closestCalls++; return null; } };
  const y = sweepY(onDune(f, [160, 200, 240, 320]));
  f.doc.emit("pointermove", f.ev(1, 160, y, 1000, { target }));   /* 起测 */
  f.doc.emit("pointermove", f.ev(1, 165, y, 1020, { target }));   /* 节流期内（20ms） */
  f.doc.emit("pointermove", f.ev(1, 180, y, 1100, { target }));   /* 慢速 200px/s */
  f.doc.emit("pointermove", f.ev(1, 182, y, 1180, { target }));   /* 慢速 */
  assert.equal(closestCalls, 0, "慢速与节流期内不做宿主控件判定");
  f.doc.emit("pointermove", f.ev(1, 322, y, 1260, { target }));   /* 快扫 1400px/s */
  assert.equal(closestCalls, 1, "快扫那一拍判一次");
});

test("多个承载面（输入框檐面＋地面）：在哪个面上快扫就侵蚀哪个面，不是只有列表里第一个合格的面", () => {
  const LEDGE = { id: "composer", epoch: 1, kind: "ledge", role: "composer", x0: CARD.x, x1: CARD.x + CARD.width, top: CARD.y, baseY: CARD.y + CARD.height, legal: true };
  const GROUND = { id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, occluders: [{ role: "composer", ...CARD }] };
  for (const order of [[LEDGE, GROUND], [GROUND, LEDGE]]) {
    const f = fixture({ simSurfaces: order, inputSurfaces: order.map((s) => ({ kind: s.kind, rect: { x: s.x0, y: s.top, width: s.x1 - s.x0, height: s.baseY - s.top } })) });
    const gi = order.indexOf(GROUND);                    /* 地面在模拟里的区域号 */
    const calls = [];
    const orig = f.sim.windScour; f.sim.windScour = function (region, x) { calls.push([region, Math.round(x)]); return orig.apply(this, arguments); };
    const top = f.sim.surfaceSample(gi, 200).top, y = top - 10;   /* 地面左丘的雪面上空 10px */
    f.doc.emit("pointermove", f.ev(1, 160, y, 1000));
    f.doc.emit("pointermove", f.ev(1, 300, y, 1100));   /* 100ms 内 140px ＝ 1400px/s */
    assert.ok(calls.length >= 3 && calls.every(([region]) => region === gi), "地面在列表里排第 " + (gi + 1) + " 位时照样被侵蚀：" + JSON.stringify(calls.slice(0, 3)));
    f.input.dispose();
  }
});
