"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
const context = pack.loadFragments(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "14-snow-input", "12-snow-audio", "43-decor-layout"]);
function fixture(raised) {
  function target() {
    const events = new Map();
    return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); },
      emit(n, event = {}) { const fn = events.get(n); if (fn) fn(event); } };
  }
  const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() { let captured = null; const attributes = new Map(); return Object.assign(target(), { style: {}, setAttribute(key, value) { attributes.set(key, value); }, getAttribute(key) { return attributes.get(key); }, focus() { this.focused = true; },
      setPointerCapture(id) { captured = id; }, hasPointerCapture(id) { return captured === id; },
      releasePointerCapture(id) { if (captured === id) captured = null; },
      remove() { this.parent.children = this.parent.children.filter(item => item !== this); } }); } });
  const win = target(), surface = { id: "edge", epoch: 1, x0: 0, x1: 200, top: 0, baseY: 100, legal: true };
  if (raised) { surface.raised = raised; surface.kind = "ledge"; }
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 100, maxDepth: 24, surfaces: [surface] });
  let current = true, invalidate = null;
  const input = context.zuSnowCreateInput({ document: doc, window: win, root, simulation, snowmen: true, stackLabel: "Stack snowman",
    surfaces: [{ kind: surface.kind, raised, rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => current,
    subscribeInvalidation(fn) { invalidate = fn; return () => { invalidate = null; }; } });
  function event(pointerId, x, y, timeStamp) { return { pointerId, button: 0, clientX: x, clientY: y, timeStamp, cancelable: true, preventDefault() { this.prevented = true; } }; }
  return { input, simulation, root, doc, win, event, stale() { current = false; }, invalidate(reason) { if (invalidate) invalidate(reason); } };
}
test("scene controls work without snowballs, reset releases queued events and preserves completed counts", () => {
  const sample = fixture(), scene = sample.simulation;
  scene.configureSleigh({ enabled: true, intervalMin: 5, santa: true });
  scene.spawn({ x: 80, y: 85, vx: 0, vy: 1200, mass: 5, layer: 0, region: 0 }); scene.advance(1 / 60);
  assert.equal(scene.snapshot().landedFlakes, 1);
  const input = context.zuSnowCreateInput({ document: sample.doc, window: sample.win, root: sample.root, simulation: scene,
    surfaces: [{ rect: { x: 0, y: 0, width: 200, height: 180 } }], isCurrent: () => true, subscribeInvalidation: () => () => {},
    snowballs: false, sleigh: true, sceneLabels: { toggle: "Menu", plow: "Plow", sleigh: "Sleigh", reset: "Reset" } });
  assert.ok(input.mount());
  /* 场景菜单现有 7 个动作（SnowTale 面板对齐）：snowman / blizzard / tree-add / tree-clear / plow / sleigh / reset。
   * 本用例只验证铲车／雪橇／重置三项与原有语义，其余动作在 snow-pile 套件覆盖。 */
  const [menu, , , , , plow, sleigh, reset] = sample.root.children;
  plow.emit("click"); assert.equal(scene.snapshot().plow, null);
  menu.emit("click"); plow.emit("click"); assert.ok(scene.snapshot().plow); assert.ok(menu.focused);
  menu.emit("click"); sleigh.emit("click"); assert.equal(scene.snapshot().queuedEvents, 1);
  menu.emit("click"); reset.emit("click");
  assert.equal(scene.snapshot().queuedEvents, 0); assert.equal(scene.snapshot().plow, null);
  assert.equal(scene.snapshot().cleansCompleted, 0); assert.equal(scene.snapshot().landedFlakes, 1);
  assert.ok(Math.abs(scene.ledger().error) < 1e-8); assert.ok(scene.ledger().pile < 1e-8);
  menu.emit("click"); sleigh.emit("click"); assert.ok(scene.snapshot().sleigh);
  input.dispose(); assert.equal(sample.root.children.length, 0);
});

test("scene controls sit above host content while the owned layer stays click-through", () => {
  const f = fixture(); f.input.mount();
  const nodes = f.root.children.filter(node => node.getAttribute("data-zu-theme-scene-action") || node.getAttribute("aria-label"));
  for (const node of nodes) assert.match(node.style.cssText, /z-index:[23]/);
  assert.ok(nodes.every(node => /pointer-events:auto/.test(node.style.cssText)));
  f.input.dispose();
});

test("owned keyboard stacking waits for stable unequal balls and never consumes IME input", () => {
  const sample = fixture(); sample.input.mount();
  const node = sample.root.children[0], scene = sample.simulation;
  let prevented = 0;
  const key = { key: "Enter", shiftKey: true, preventDefault() { prevented++; } };
  for (const mass of [100, 40, 0]) {
    if (mass) {
      scene.spawn({ x: 90, y: 80, vx: 0, vy: 1800, mass, layer: 1, region: 0 }); scene.advance(1 / 60);
    }
    node.emit("click", { detail: 0 });
    for (let step = 0; step < 7; step++) node.emit("keydown", { key: "ArrowRight", preventDefault() {} });
    assert.equal(scene.snapshot().balls.at(-1).x, 112);
  }
  const before = scene.ledger().balls;
  node.emit("keydown", { ...key, isComposing: true }); assert.equal(prevented, 0);
  assert.ok(scene.snapshot().balls.every(ball => ball.grounded));
  node.emit("keydown", key); assert.equal(prevented, 1);
  assert.equal(scene.snapshot().balls.filter(ball => ball.supportId !== null).length, 2);
  assert.equal(scene.requestSnowman(0), false);
  for (let step = 0; step < 11; step++) scene.advance(1 / 60);
  assert.equal(scene.snapshot().snowmenCreated, 0);
  for (let step = 0; step < 20; step++) scene.advance(1 / 60);
  assert.equal(scene.snapshot().snowmenCreated, 1); assert.equal(scene.snapshot().balls.length, 0);
  assert.ok(Math.abs(scene.ledger().snowmen - before) < 1e-8); sample.input.dispose();
});

test("hover rolling reuses one ball on the same shelf and absorbs swept snow", () => {
  /* SnowTale updateRolling reuses an existing ball within r+10 instead of
    * creating a new one, so sweeping the same shelf grows one ball rather
    * than leaving a trail of balls. */
  const f = fixture({ left: 60, right: 140, y: 65 }); f.input.mount();
  let time = 0;
  function move(x, y) { f.doc.emit("pointermove", { ...f.event(1, x, y, time += 12), pointerType: "mouse", buttons: 0 }); }
  for (const [x, mass] of [[76, 140], [100, 75], [124, 38]]) {
    f.simulation.spawn({ x, y: 40, vx: 0, vy: 1800, mass, layer: 1, region: 0 });
    f.simulation.advance(1 / 60);
    move(x - 9, 64); move(x + 3, 64); move(x, 20);
  }
  for (let i = 0; i < 30; i++) f.simulation.advance(1 / 60);
  const result = f.simulation.snapshot();
  assert.equal(result.balls.length, 1);
  assert.ok(result.balls[0].radius >= 3);
  assert.ok(result.balls[0].y + result.balls[0].radius <= 65 + 1.5 + 1e-9, "ball stays on the raised shelf");
  assert.ok(Math.abs(f.simulation.ledger().error) < 1e-8);
  f.input.dispose();
});

test("leaving a raised capsule cannot pull its snow through the vertical riser", () => {
  const f = fixture({ left: 60, right: 140, y: 65 });
  for (const [x,y] of [[135,40],[146,75]]) f.simulation.spawn({ x, y, vx: 0, vy: 1800, mass: 60, layer: 1, region: 0 });
  f.simulation.advance(1 / 60);
  const before = f.simulation.ledger().pile;
  assert.equal(f.simulation.rollSnow(0, 134, 146, 99, null), null);
  assert.equal(f.simulation.ledger().pile, before);
});

test("hover sweeps real snow along the raised status capsule without taking the pointer or touching the input", () => {
  const f = fixture({ left: 65, right: 135, y: 65 }); f.input.mount();
  function hover(x, y, t) {
    const event = { ...f.event(1, x, y, t), pointerType: "mouse", buttons: 0 };
    f.doc.emit("pointermove", event); assert.ok(!event.prevented);
  }
  hover(90, 64, 0); hover(100, 64, 20); assert.equal(f.simulation.snapshot().balls.length, 0);
  f.simulation.spawn({ x: 100, y: 40, vx: 0, vy: 1800, mass: 120, layer: 1, region: 0 });
  f.simulation.advance(1 / 60); const before = f.simulation.ledger(); assert.ok(before.pile > 0);
  hover(90, 95, 30); hover(100, 95, 40); assert.equal(f.simulation.snapshot().balls.length, 0);
  hover(90, 64, 50); hover(100, 64, 60); const ball = f.simulation.snapshot().balls[0];
  assert.ok(ball.y < 65); assert.ok(f.simulation.ledger().pile < before.pile);
  assert.equal(f.simulation.ledger().input, before.input); assert.ok(Math.abs(f.simulation.ledger().error) < 1e-8);
  f.input.dispose(); assert.equal(f.doc.events.size, 0);
});

test("lifting follows the captured pointer, holds against gravity and cancels onto safe support", () => {
  for (const finish of ["pointercancel", "lostpointercapture", "pointerup"]) {
    const f = fixture(); f.input.mount(); const node = f.root.children[0];
    node.emit("pointerdown", f.event(1, 10, 80, 1));
    node.emit("pointermove", f.event(1, 40, 30, 30));
    const ball = () => f.simulation.snapshot().balls[0];
    assert.equal(ball().y, 47); assert.equal(ball().grounded, false);
    for (let step = 0; step < 30; step++) f.simulation.advance(1 / 60);
    assert.equal(ball().y, 47);
    node.emit(finish, f.event(1, 40, 30, 531));
    assert.equal(node.hasPointerCapture(1), false);
    if (finish === "pointerup") {
      f.simulation.advance(1 / 60); assert.ok(ball().y > 47 && ball().y < 48);
    } else { assert.equal(ball().y, 97); assert.equal(ball().grounded, true); }
    assert.ok(Math.abs(f.simulation.ledger().error) < 1e-9); f.input.dispose();
  }
});

test("edge handle captures only its pointer, rolls and throws with bounded velocity", () => {
  const f = fixture(); assert.equal(f.input.mount(), true); const node = f.root.children[0];
  const down = f.event(1, 10, 80, 1); node.emit("pointerdown", down);
  assert.equal(down.prevented, true); assert.equal(node.hasPointerCapture(1), true);
  node.emit("pointermove", f.event(2, 170, 0, 2));
  assert.equal(f.simulation.snapshot().balls[0].x, 28);
  node.emit("pointermove", f.event(1, 180, 0, 3));
  node.emit("pointerup", f.event(1, 180, 0, 4));
  const ball = f.simulation.snapshot().balls[0];
  assert.equal(ball.x, 172); assert.equal(ball.grounded, false);
  assert.ok(Math.hypot(ball.vx, ball.vy) <= 900.000001);
  assert.equal(node.hasPointerCapture(1), false); assert.ok(Math.abs(f.simulation.ledger().error) < 1e-9);
  f.input.dispose(); assert.equal(f.root.children.length, 0); assert.equal(f.doc.events.size, 0); assert.equal(f.win.events.size, 0);
});
test("host invalidation synchronously removes handles and cancels capture", () => {
  const f = fixture(); f.input.mount(); const node = f.root.children[0];
  node.emit("pointerdown", f.event(1, 10, 80, 1));
  f.invalidate();
  assert.equal(node.hasPointerCapture(1), false); assert.equal(f.root.children.length, 0);
  assert.equal(f.doc.events.size, 0); assert.equal(f.win.events.size, 0);
  assert.equal(f.simulation.snapshot().balls[0].grounded, true);
});
test("synchronous invalidation during subscription unsubscribes and leaves no handles", () => {
  const f = fixture(); let unsubscribed = false;
  const input = context.zuSnowCreateInput({ document: f.doc, window: f.win, root: f.root, simulation: f.simulation,
    surfaces: [{ rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => true,
    subscribeInvalidation(fn) { fn(); return () => { unsubscribed = true; }; } });
  assert.equal(input.mount(), false); assert.equal(unsubscribed, true);
  assert.equal(f.root.children.length, 0); assert.equal(f.doc.events.size, 0); assert.equal(f.win.events.size, 0);
});
test("cancel, blur and stale generation release capture without throwing; keyboard can create", () => {
  for (const kind of ["pointercancel", "blur", "stale"]) {
    const f = fixture(); f.input.mount(); const node = f.root.children[0];
    node.emit("pointerdown", f.event(8, 10, 80, 1)); node.emit("pointermove", f.event(8, 40, 80, 20));
    if (kind === "blur") f.win.emit("blur");
    else if (kind === "stale") { f.stale(); node.emit("pointermove", f.event(8, 70, 80, 30)); }
    else node.emit(kind, f.event(8, 40, 80, 21));
    node.emit("pointerup", f.event(8, 60, 0, 50));
    assert.equal(node.hasPointerCapture(8), false); assert.equal(f.simulation.snapshot().balls[0].grounded, true);
    f.input.dispose();
  }
  const f = fixture(); f.input.mount(); const node = f.root.children[0];
  node.emit("click", { detail: 0 }); node.emit("click", { detail: 1 });
  assert.equal(f.simulation.snapshot().balls.length, 1); f.input.dispose();
});

/* Z12: covered (Popover/dialog) must suspend the interaction layer: every owned handle is hidden
 * and no pointer input reaches the simulation, so the native control keeps full hit priority. */
test("suspend hides every owned handle and blocks pointer input until resume", () => {
  const f = fixture();
  const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
  const input = context.zuSnowCreateInput({ document: f.doc, window: f.win, root, simulation: f.simulation,
    surfaces: [{ kind: "floor", rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => true, subscribeInvalidation: () => () => {},
    snowballs: true, snowmen: true });
  assert.ok(input.mount());
  const before = f.simulation.snapshot().balls.length;
  input.suspend();
  assert.ok(root.children.length > 0);
  assert.ok(root.children.every(node => node.hidden === true), "every handle hidden while covered");
  assert.equal(input.armedHandles(), 0);
  /* A pointerdown on the snow handle must not create a ball while suspended. */
  const handle = root.children.find(node => node.getAttribute("data-zu-theme-snow-handle") !== null);
  assert.ok(handle);
  handle.emit("pointerdown", f.event(1, 40, 90, 1000));
  assert.equal(f.simulation.snapshot().balls.length, before);
  input.resume();
  assert.equal(input.armedHandles() > 0, true, "visible handles come back after resume");
  input.dispose();
});

/* Z12: scene action buttons are created hidden and must stay hidden after a suspend/resume cycle;
 * only the always-visible snow/sound/menu handles are restored. */
test("resume preserves the hidden state of scene action buttons", () => {
  const f = fixture();
  const scene = f.simulation;
  const input = context.zuSnowCreateInput({ document: f.doc, window: f.win, root: f.root, simulation: scene,
    surfaces: [{ rect: { x: 0, y: 0, width: 200, height: 180 } }], isCurrent: () => true, subscribeInvalidation: () => () => {},
    snowballs: true, sleigh: true, sceneLabels: { toggle: "Menu", plow: "Plow", sleigh: "Sleigh", reset: "Reset" } });
  assert.ok(input.mount());
  const actions = f.root.children.filter(node => node.getAttribute("data-zu-theme-scene-action"));
  assert.ok(actions.length > 0);
  assert.ok(actions.every(node => node.hidden === true), "actions start hidden");
  input.suspend();
  assert.ok(f.root.children.every(node => node.hidden === true));
  input.resume();
  assert.ok(actions.every(node => node.hidden === true), "actions stay hidden after resume");
  input.dispose();
});

/* WDA-273（每日巡检 2026-12-16）：document 层的 onUnsafe 以前对滚动／结构变更等「几何过期」原因也发失效通知，
 * 输入层一律 dispose，而 dispose 后无法重挂——首次滚动后 ❄ 与场景菜单永久消失。现在手柄只在宿主根失联时
 * 销毁；几何变了由热迁移 provider.updateHost → updateSurfaces 原地重建。 */
test("updateSurfaces rebuilds the handles at the new rects without accumulating listeners; dispose stays final", () => {
  const f = fixture(); assert.ok(f.input.mount());
  assert.equal(f.root.children.length, 1);
  const docListeners = f.doc.events.size, winListeners = f.win.events.size;
  assert.ok(docListeners + winListeners > 0);
  /* 连续热迁移：手柄与监听都回到单次挂载后的水平，不累积、不丢失 */
  for (let i = 1; i <= 5; i++) {
    assert.equal(f.input.updateSurfaces([{ kind: "floor", rect: { x: 40 * i, y: 300, width: 200, height: 100 } }]), true);
    assert.equal(f.root.children.length, 1, "第 " + i + " 次迁移后手柄数量不变");
    assert.equal(f.doc.events.size, docListeners); assert.equal(f.win.events.size, winListeners);
    assert.ok(f.input.armedHandles() > 0, "手柄在新矩形上");
  }
  const snow = f.root.children[0];
  assert.ok(snow.getAttribute("data-zu-theme-snow-handle") !== null);
  assert.match(snow.style.cssText, /left:200px/, "left 跟随新矩形 x");
  assert.match(snow.style.cssText, /top:372px/, "top 跟随新矩形 y + height - 28");
  assert.equal(f.input.updateSurfaces("not-an-array"), false);
  assert.equal(f.input.updateSurfaces([]), true);
  assert.equal(f.root.children.length, 0, "表面清空就没有手柄");
  assert.equal(f.input.updateSurfaces([{ rect: { x: 0, y: 0, width: 200, height: 100 } }]), true, "表面回来手柄也回来");
  f.invalidate();                    /* document 层只在宿主根失联时才发：不带原因＝真正销毁 */
  assert.equal(f.root.children.length, 0);
  assert.equal(f.input.updateSurfaces([{ rect: { x: 0, y: 0, width: 200, height: 100 } }]), false, "销毁后不可重建");
  assert.equal(f.doc.events.size + f.win.events.size, 0);
});

test("updateSurfaces while suspended keeps every handle hidden and resume restores per-handle visibility", () => {
  const f = fixture(); let invalidate = null;
  const input = context.zuSnowCreateInput({ document: f.doc, window: f.win, root: f.root, simulation: f.simulation,
    surfaces: [{ rect: { x: 0, y: 0, width: 200, height: 180 } }], isCurrent: () => true,
    subscribeInvalidation(fn) { invalidate = fn; return () => { invalidate = null; }; },
    snowballs: true, sleigh: true, sceneLabels: { toggle: "Menu", plow: "Plow", sleigh: "Sleigh", reset: "Reset" } });
  assert.ok(input.mount());
  const count = f.root.children.length;
  input.suspend();                 /* 被遮挡／隐藏：provider 先挂起 */
  assert.equal(input.updateSurfaces([{ rect: { x: 10, y: 20, width: 200, height: 180 } }]), true);   /* 挂起期间宿主几何热迁移 */
  assert.equal(f.root.children.length, count);
  assert.ok(f.root.children.every(node => node.hidden === true), "挂起中重建的手柄保持隐藏");
  assert.equal(input.armedHandles(), 0);
  input.resume();
  const actions = f.root.children.filter(node => node.getAttribute("data-zu-theme-scene-action"));
  assert.ok(actions.length > 0 && actions.every(node => node.hidden === true), "场景动作按钮恢复后仍是隐藏");
  assert.ok(f.root.children.filter(node => node.getAttribute("data-zu-theme-scene-action") === undefined)
    .every(node => node.hidden === false), "雪球与菜单入口恢复可见");
  input.dispose(); assert.equal(f.root.children.length, 0); assert.equal(invalidate, null, "销毁才解除失效订阅");
});

test("wiring: only a detached host revokes the interaction and the hot migration rebuilds surfaces", () => {
  const read = name => pack.fragmentSource(name);
  const documentSource = read("07-document.js"), packSource = read("15-snow-pack.js");
  assert.ok(documentSource.includes('if (invalidation && reason === "detached") invalidation();'), "只有宿主根失联才收回交互手柄");
  assert.ok(!documentSource.includes("if (invalidation) invalidation();") && !documentSource.includes("if (invalidation) invalidation(reason);"),
    "不再对滚动／结构变更等几何过期原因一律销毁");
  assert.ok(/interaction\.updateSurfaces === "function"\) interaction\.updateSurfaces\(nextHost\.surfaces\)/.test(packSource), "热迁移把新表面交给输入层");
});

/* Bell regression: after the dedicated sound button was removed on request, nothing called
 * bell.enable() any more, so the remaining "bell" setting could never create an AudioContext
 * and every ring()/ringSanta() was a silent no-op. The input now unlocks audio on the first
 * trusted pointer press. */
test("bell: the first trusted pointer press unlocks audio so the bell setting can actually ring", async () => {
  const f = fixture(); let created = 0;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = () => ({ connect() {}, disconnect() {}, frequency: param, gain: param, start() {}, stop() {} });
  f.win.AudioContext = function () { created++; this.currentTime = 1; this.state = "running"; this.destination = {}; this.createOscillator = node; this.createGain = node; };
  const bell = context.zuSnowCreateBell(f.win, () => true);
  const input = context.zuSnowCreateInput({ document: f.doc, window: f.win, root: f.root, simulation: f.simulation, bell,
    surfaces: [{ rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => true, subscribeInvalidation: () => () => {}, snowballs: false });
  assert.ok(input.mount());
  const press = async isTrusted => { f.win.emit("pointerdown", { isTrusted, button: 0, clientX: 10, clientY: 10 }); await new Promise(resolve => setImmediate(resolve)); };
  await press(false);
  assert.equal(created, 0, "an untrusted press must not unlock audio"); assert.equal(bell.ring(), false, "nothing to ring on yet");
  await press(true);
  assert.equal(created, 1, "the first trusted press creates the AudioContext"); assert.equal(bell.ring(), true, "later simulation rings are audible");
  await press(true);
  assert.equal(created, 1, "one AudioContext is enough"); assert.equal(bell.ring(), true);
  input.dispose();
  assert.equal(bell.ring(), false, "disposing the input closes the bell");
  await press(true);
  assert.equal(created, 1, "the unlock listener leaves with the input");
});

test("updateSurfaces 内容恒等是 no-op——手柄与订阅原地保留（A03-01：流式输出不打断拖拽/菜单）", () => {
  const f = fixture();
  f.input.mount();
  const childrenBefore = [...f.root.children];
  const winBefore = new Map(f.win.events), docBefore = new Map(f.doc.events);
  /* 与挂载时内容完全相同的表面（新对象身份——热迁移每次给新数组）：不得全拆全建 */
  assert.equal(f.input.updateSurfaces([{ kind: undefined, raised: undefined, rect: { x: 0, y: 0, width: 200, height: 100 } }]), true);
  assert.deepEqual(f.root.children, childrenBefore, "手柄节点身份不变（拖拽中的雪球不被强制回收）");
  assert.equal(f.win.events.size, winBefore.size, "window 订阅不重挂");
  assert.equal(f.doc.events.size, docBefore.size, "document 订阅不重挂");
  for (const [name, fn] of winBefore) assert.equal(f.win.events.get(name), fn, "window 监听身份保持");
  for (const [name, fn] of docBefore) assert.equal(f.doc.events.get(name), fn, "document 监听身份保持");
  /* 内容真变 → 原地重建照旧（几何语义不回退） */
  assert.equal(f.input.updateSurfaces([{ kind: "ledge", raised: { left: 0, right: 200, y: 10 }, rect: { x: 0, y: 0, width: 200, height: 100 } }]), true);
  assert.notDeepEqual(f.root.children, childrenBefore, "几何真变时重建");
  f.input.dispose();
});

/* 雪景 1.2.5：松手速度按松手前窗口（≤120ms）里的位移算。❄ 手柄那条老路同样受益——以前取最后两个采样，而抬起事件与最后一次移动
 * 同位置，速度恒为 0，「甩出去」从来没有真正发生过（隔离实例真鼠标实测）。 */
test("❄手柄快速甩动松手：球真的带着速度飞出（钳 ±600／±400），停住再松手则原地落下", () => {
  const f = fixture(); f.input.mount(); const node = f.root.children[0];
  node.emit("pointerdown", f.event(1, 10, 80, 1));
  node.emit("pointermove", f.event(1, 60, 60, 11));
  node.emit("pointermove", f.event(1, 120, 20, 21));
  node.emit("pointermove", f.event(1, 170, 0, 31));
  node.emit("pointerup", f.event(1, 170, 0, 36));
  const thrown = f.simulation.snapshot().balls[0];
  assert.ok(Math.abs(thrown.vx - 600) < 1e-6 && Math.abs(thrown.vy + 300) < 1e-6 && thrown.grounded === false,
    "窗口 35ms 里位移 (160, −80) → (2667, −1333)px/s×0.5，按 ±600／±400 钳成 (600, −300)：" + JSON.stringify(thrown));
  f.input.dispose();
});

/* 雪景 1.2.5（用户要求）：按在雪球上直接拖、甩出去落地砸散。物理那一段在 theme-snowfx-snowball-drag.test.cjs。 */
test("按在雪球上直接拖动：跟指针走、悬空不吃重力；停住或慢慢挪着松手只算挪位，球落到雪面停住", () => {
  const f = fixture(); assert.equal(f.input.mount(), true); const scene = f.simulation;
  const id = scene.createBall(0, 100); assert.ok(id !== null);
  const ball = () => scene.snapshot().balls.find((item) => item.id === id);
  const down = f.event(1, 102, ball().y, 1); f.doc.emit("pointerdown", down);
  assert.equal(down.prevented, true, "按下被场景消费");
  f.doc.emit("pointermove", f.event(1, 130, 40, 11));
  assert.deepEqual([ball().x, ball().y, ball().grounded], [130, 40, false]);
  for (let i = 0; i < 40; i++) scene.advance(1 / 60);
  assert.deepEqual([ball().x, ball().y], [130, 40], "手里的球不吃重力");
  f.doc.emit("pointermove", f.event(2, 60, 20, 12));
  assert.deepEqual([ball().x, ball().y], [130, 40], "别的指针动不了它");
  f.doc.emit("pointerup", f.event(1, 130, 40, 400));   /* 停住很久再松手：采样窗口里没有位移 */
  for (let i = 0; i < 60; i++) scene.advance(1 / 60);
  assert.deepEqual([ball().x, ball().grounded], [130, true], "挪位松手：落到雪面停住");
  assert.equal(scene.snapshot().clumps.length, 0, "挪位不砸散");
  /* 再抓一次，慢慢挪着松手（48ms 里横竖各挪六七像素，球速不到 100px/s，不到扔的门槛）：仍然只是挪位。 */
  f.doc.emit("pointerdown", f.event(1, 132, ball().y, 500));
  f.doc.emit("pointermove", f.event(1, 134, ball().y - 2, 516));
  f.doc.emit("pointermove", f.event(1, 136, ball().y - 4, 532));
  f.doc.emit("pointerup", f.event(1, 138, ball().y - 6.5, 548));
  for (let i = 0; i < 90; i++) scene.advance(1 / 60);
  assert.ok(ball() && ball().grounded, "慢慢松手的球落定不散：" + JSON.stringify(ball()));
  assert.equal(scene.snapshot().clumps.length, 0);
  assert.ok(Math.abs(scene.ledger().error) < 1e-9);
  f.input.dispose(); assert.equal(f.doc.events.size, 0);
});

test("甩出去：松手前指针在往上走，球带着指针速度飞出窗口顶再掉回来，落到雪面砸散", () => {
  const f = fixture(); f.input.mount(); const scene = f.simulation;
  const id = scene.createBall(0, 100); assert.ok(id !== null);
  const ball = () => scene.snapshot().balls.find((item) => item.id === id);
  const pileBefore = scene.ledger().pile;
  f.doc.emit("pointerdown", f.event(1, 100, ball().y, 1));
  f.doc.emit("pointermove", f.event(1, 100, 70, 11));
  f.doc.emit("pointermove", f.event(1, 100, 30, 21));
  f.doc.emit("pointermove", f.event(1, 100, 10, 31));
  f.doc.emit("pointerup", f.event(1, 100, 10, 36));   /* 真机上抬起事件与最后一次移动同位置、只晚几毫秒 */
  assert.ok(Math.abs(ball().vx) < 1e-9 && Math.abs(ball().vy + 900) < 1e-6 && ball().grounded === false,
    "速度＝松手前 35ms 窗口里的位移（88.5px）算出的 2530px/s×0.5，封顶 900（回归：只取最后两个采样时抬起与最后一次移动同位置，速度恒为 0）：" + JSON.stringify(ball()));
  let minY = Infinity, gone = false;
  for (let i = 0; i < 240 && !gone; i++) { scene.advance(1 / 60); const b = ball(); if (!b) gone = true; else minY = Math.min(minY, b.y); }
  assert.ok(minY < 0, "球飞出了窗口顶：" + minY);
  assert.ok(gone, "掉回雪面后砸散消失");
  assert.ok(scene.snapshot().clumps.length > 0, "有砸散粒子");
  assert.ok(scene.ledger().pile - pileBefore > 0, "球的雪量回到落点");
  assert.ok(Math.abs(scene.ledger().error) < 1e-9);
  /* 球没了以后再来指针事件不得报错、不得凭空生球。 */
  f.doc.emit("pointermove", f.event(1, 100, 50, 900)); f.doc.emit("pointerup", f.event(1, 100, 50, 901));
  assert.equal(scene.snapshot().balls.length, 0);
  f.input.dispose();
});

test("贴着雪面横着快甩也算扔：球带着横向速度离手，就地砸散（落地速度够不上旧的碎裂线，靠的是「甩出去」这个判定）", () => {
  const f = fixture(); f.input.mount(); const scene = f.simulation;
  const id = scene.createBall(0, 100); assert.ok(id !== null);
  const y0 = scene.snapshot().balls[0].y;
  f.doc.emit("pointerdown", f.event(1, 100, y0, 1));
  f.doc.emit("pointermove", f.event(1, 112, y0, 11));
  f.doc.emit("pointermove", f.event(1, 124, y0, 21));
  f.doc.emit("pointermove", f.event(1, 136, y0, 31));
  f.doc.emit("pointerup", f.event(1, 136, y0, 36));   /* 指针横着 1200px/s → 球速 600px/s */
  const thrown = scene.snapshot().balls.find((item) => item.id === id);
  /* 速度＝窗口（按下到抬起 35ms）里的位移 36px 算出的 1029px/s×0.5＝514.3：够得到扔的门槛 250。 */
  assert.ok(Math.abs(thrown.vx - 36 / 0.035 * 0.5) < 1e-9 && thrown.vy === 0, "松手速度＝窗口内位移速度×0.5：" + JSON.stringify(thrown));
  for (let i = 0; i < 12; i++) scene.advance(1 / 60);
  assert.equal(scene.snapshot().balls.some((item) => item.id === id), false, "贴地甩出去的球就地砸散");
  assert.ok(scene.snapshot().clumps.length > 0);
  assert.ok(Math.abs(scene.ledger().error) < 1e-9);
  f.input.dispose();
});

test("取消、失焦、场景失效都不算扔：球从手里落下停住，不砸散", () => {
  for (const kind of ["pointercancel", "blur", "stale"]) {
    const f = fixture(); f.input.mount(); const scene = f.simulation;
    const id = scene.createBall(0, 100); assert.ok(id !== null);
    const ball = () => scene.snapshot().balls.find((item) => item.id === id);
    f.doc.emit("pointerdown", f.event(4, 100, ball().y, 1));
    f.doc.emit("pointermove", f.event(4, 100, 60, 11));
    f.doc.emit("pointermove", f.event(4, 100, 30, 21));
    if (kind === "pointercancel") f.doc.emit("pointercancel", f.event(4, 100, 30, 22));
    else if (kind === "blur") f.win.emit("blur");
    else f.stale();
    f.doc.emit("pointerup", f.event(4, 100, 10, 31));   /* 取消之后、失效之后的松手：只放不扔 */
    for (let i = 0; i < 90; i++) scene.advance(1 / 60);
    assert.ok(ball() && ball().grounded, kind + "：球落回雪面停住：" + JSON.stringify(ball()));
    assert.equal(scene.snapshot().clumps.length, 0, kind + "：没有砸散");
    assert.ok(Math.abs(scene.ledger().error) < 1e-9);
    f.input.dispose();
  }
});

test("按在宿主控件上不抓球（输入守卫照旧优先）", () => {
  const f = fixture(); f.input.mount(); const scene = f.simulation;
  const id = scene.createBall(0, 100); assert.ok(id !== null);
  const onControl = { ...f.event(1, 100, scene.snapshot().balls[0].y, 1), target: { closest() { return {}; } } };
  f.doc.emit("pointerdown", onControl);
  assert.equal(onControl.prevented, undefined, "宿主控件上的按下不被场景消费");
  f.doc.emit("pointermove", f.event(1, 150, 20, 11));
  f.doc.emit("pointerup", f.event(1, 150, 20, 21));
  assert.deepEqual([scene.snapshot().balls[0].x, scene.snapshot().balls[0].grounded], [100, true], "球没被抓起");
  f.input.dispose();
});
