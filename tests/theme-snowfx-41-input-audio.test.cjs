"use strict";
/* SnowFX 4.1 · F3 场景菜单新三项（流星／发雪球／瞄准炮）、F12 鼠标局部风、F14 AudioBus。
 * 夹具沿用 overlay-theme-snow-input / overlay-theme-snow-audio 的 pack.loadFragments vm 形态；
 * 模拟层用桩（只声明 14-snow-input 消费的方法），音频用受控 AudioContext 桩（tick 交付 onended）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const context = pack.loadFragments(["14-snow-input", "31-mouse-snow", "12-snow-audio"]);

/* ---------- 输入层夹具 ---------- */
function makeTarget() {
  const events = new Map();
  return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); },
    emit(n, event = {}) { const fn = events.get(n); if (fn) fn(event); } };
}
function stubSim() {
  const calls = [];
  const sim = { calls, grabBuddy() { return null; },
    requestMeteor(region, scheduled) { calls.push(["meteor", region, scheduled]); return true; },
    launchSnowball(x, feet, speed) { calls.push(["snowball", x, feet, speed]); return true; },
    cannonFire(x, feet, target) { calls.push(["cannon", x, feet, target]); return true; },
    pointerPulse(x, y, vx, vy) { calls.push(["pulse", x, y, vx, vy]); },
    rollSnow() { calls.push(["roll"]); return null; }, requestSnowman() { return true; } };
  return sim;
}
const LABELS = { toggle: "Menu", plow: "Plow", reset: "Reset", meteor: "召唤流星", snowball: "发雪球", cannon: "瞄准炮" };
function inputFixture(simulation, extra) {
  const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
  const doc = Object.assign(makeTarget(), { visibilityState: "visible",
    createElement() { let captured = null; const attributes = new Map(); return Object.assign(makeTarget(), { style: {},
      setAttribute(k, v) { attributes.set(k, v); }, getAttribute(k) { return attributes.get(k); }, focus() { this.focused = true; },
      setPointerCapture(id) { captured = id; }, hasPointerCapture(id) { return captured === id; },
      releasePointerCapture(id) { if (captured === id) captured = null; },
      remove() { this.parent.children = this.parent.children.filter(item => item !== this); } }); } });
  const win = makeTarget();
  const input = context.zuSnowCreateInput(Object.assign({ document: doc, window: win, root, simulation,
    surfaces: [{ kind: "floor", rect: { x: 0, y: 0, width: 200, height: 100 } }], isCurrent: () => true,
    subscribeInvalidation: () => () => {} }, extra));
  const actions = () => { const map = {}; root.children.forEach(n => { const a = n.getAttribute("data-zu-theme-scene-action"); if (a) map[a] = n; }); return map; };
  const menu = () => root.children.find(n => n.getAttribute("aria-label"));
  const move = (x, y, t, more) => doc.emit("pointermove", Object.assign({ pointerId: 1, button: 0, clientX: x, clientY: y,
    timeStamp: t, pointerType: "mouse", buttons: 0, target: {} }, more));
  return { input, root, doc, win, actions, menu, move };
}
const pulses = (sim) => sim.calls.filter(c => c[0] === "pulse");

/* ---------- F3 场景菜单 ---------- */
test("F3 三项新动作：给标签且模拟有方法才出现，缺标签/缺方法都不出现", () => {
  const with3 = inputFixture(stubSim(), { sceneLabels: LABELS });
  assert.ok(with3.input.mount());
  const actions = with3.actions();
  assert.ok(actions.meteor && actions.snowball && actions.cannon, "三项都在：" + Object.keys(actions).join(","));
  assert.equal(actions.meteor.hidden, true, "初始收起");
  with3.input.dispose();

  const oldLabels = inputFixture(stubSim(), { sceneLabels: { toggle: "Menu", plow: "Plow", reset: "Reset" } });
  assert.ok(oldLabels.input.mount());
  const absent = oldLabels.actions();
  assert.ok(!absent.meteor && !absent.snowball && !absent.cannon, "旧 opts 缺标签：三项不出现");
  oldLabels.input.dispose();

  const noMethod = inputFixture({ grabBuddy() { return null; } }, { sceneLabels: LABELS });
  assert.ok(noMethod.input.mount());
  const bare = noMethod.actions();
  assert.ok(!bare.meteor && !bare.snowball && !bare.cannon, "模拟没有对应方法：三项不出现");
  noMethod.input.dispose();
});

test("F3 点击发射：参数按模拟签名（meteor(region)、launchSnowball(x,feet,speed)、cannonFire(x,feet,target)），点击后收起且回焦", () => {
  const sim = stubSim(), f = inputFixture(sim, { sceneLabels: LABELS });
  assert.ok(f.input.mount());
  f.menu().emit("click");                                    // 展开
  const actions = f.actions();
  assert.equal(actions.meteor.hidden, false);
  actions.meteor.emit("click");
  assert.deepEqual(sim.calls[0], ["meteor", 0, undefined], "requestMeteor(region)");
  f.menu().emit("click");                                    // 点击后自动收起，逐项重新展开再点（菜单收起时不可点）
  actions.snowball.emit("click");
  assert.deepEqual(sim.calls[1], ["snowball", 100, 100, 240], "launchSnowball(表面中点, 表面底边, 240)");
  f.menu().emit("click");
  actions.cannon.emit("click");
  assert.deepEqual(sim.calls[2].slice(0, 3), ["cannon", 100, 100], "cannonFire(muzzle, feet, target)");
  assert.deepEqual({ ...sim.calls[2][3] }, { x: 184, y: 100 }, "target＝同一表面右缘内 16px（vm 沙箱对象展开到本域比较）");
  assert.equal(f.menu().getAttribute("aria-expanded"), "false", "每次点击后菜单收起");
  assert.equal(f.menu().focused, true, "焦点回 ⋯ 按钮");
  f.input.dispose();
});

test("F3 冷却：发射后按钮禁用，冷却内再点不再触发；sceneActionLimits() 优先于本地冷却", async () => {
  const sim = stubSim(), f = inputFixture(sim, { sceneLabels: LABELS });
  assert.ok(f.input.mount());
  f.menu().emit("click");
  f.actions().meteor.emit("click");
  assert.equal(sim.calls.length, 1);
  f.menu().emit("click");                                    // 重新展开（点击后已自动收起）
  assert.equal(f.actions().meteor.disabled, true, "本地冷却 8s：立即禁用");
  f.actions().meteor.emit("click");
  assert.equal(sim.calls.length, 1, "冷却期内点击不触发");
  f.input.dispose();

  const limits = stubSim();
  limits.sceneActionLimits = () => ({ meteor: { cooldown: 20 } });
  const g = inputFixture(limits, { sceneLabels: LABELS });
  assert.ok(g.input.mount());
  g.menu().emit("click");
  g.actions().meteor.emit("click");
  assert.equal(limits.calls.length, 1);
  await new Promise(resolve => setTimeout(resolve, 40));     // 菜单已收起，冷却（20ms）已过
  g.menu().emit("click");                                    // 重新展开才重算禁用态
  assert.equal(g.actions().meteor.disabled, false, "sceneActionLimits 给的 20ms 冷却到点即解禁");
  g.actions().meteor.emit("click");
  assert.equal(limits.calls.length, 2, "冷却过后可再次发射");
  g.input.dispose();
});

test("F3 Esc 只在菜单展开期间监听：收起且回焦、不吞宿主控件的 Esc、document 上无残留 keydown", () => {
  const f = inputFixture(stubSim(), { sceneLabels: LABELS });
  assert.ok(f.input.mount());
  assert.equal(f.doc.events.has("keydown"), false, "未展开不挂 keydown");
  f.menu().emit("click");
  assert.equal(f.doc.events.has("keydown"), true, "展开期间才有临时 keydown");
  f.doc.emit("keydown", { key: "Escape", target: { closest() { return {}; } } });
  assert.equal(f.menu().getAttribute("aria-expanded"), "true", "宿主控件上的 Esc 不归场景菜单管");
  f.doc.emit("keydown", { key: "Escape", isComposing: true, target: {} });
  assert.equal(f.menu().getAttribute("aria-expanded"), "true", "输入法合成中的 Esc 不算");
  f.doc.emit("keydown", { key: "Escape", target: {} });
  assert.equal(f.menu().getAttribute("aria-expanded"), "false", "Esc 收起");
  assert.equal(f.menu().focused, true, "焦点回 ⋯ 按钮");
  assert.equal(f.doc.events.has("keydown"), false, "收起即拆，无残留");
  f.menu().emit("click");
  assert.equal(f.doc.events.has("keydown"), true, "再展开再挂");
  f.input.dispose();
  assert.equal(f.doc.events.has("keydown"), false, "开着菜单直接销毁也不残留");
  assert.equal(f.doc.events.size, 0);
  assert.equal(f.win.events.size, 0);
});

/* ---------- F12 鼠标局部风 ---------- */
test("F12 开关关闭时：再密的鼠标移动也零 pointerPulse", () => {
  const sim = stubSim(), f = inputFixture(sim);
  assert.ok(f.input.mount());
  for (let i = 0; i <= 20; i++) f.move(i * 30, i * 10, i * 8);
  assert.equal(pulses(sim).length, 0);
  f.input.dispose();
});

test("F12 开启时限频：10 次 dt=8ms 一拍不发；41 次 320ms 里恰好 4 拍，速度 2000px/s×0.25=500", () => {
  const sim = stubSim(), f = inputFixture(sim, { pointerWind: true });
  assert.ok(f.input.mount());
  for (let i = 0; i < 10; i++) f.move(i * 16, 0, i * 8);
  assert.equal(pulses(sim).length, 0, "80ms 窗口内不发");
  for (let i = 10; i <= 40; i++) f.move(i * 16, 0, i * 8);
  const all = pulses(sim);
  assert.equal(all.length, 4, "320ms 里 ≤ 每 80ms 一拍：" + all.length);
  assert.deepEqual(all.map(p => p[1]), [160, 320, 480, 640], "第一拍在 t=80ms、x=160 处");
  assert.ok(all.every(p => p[2] === 0 && p[3] === 500 && p[4] === 0),
    "位移 160px/80ms = 2000px/s，×0.25 = 500：" + JSON.stringify(all));
  f.input.dispose();
});

test("F12 blur/隐藏即清采样：回来先重新起测不发陈旧速度；输入框等宿主控件与 hardZone 上照采（设置写的就是「扫过输入框」）", () => {
  const sim = stubSim(), f = inputFixture(sim, { pointerWind: true });
  assert.ok(f.input.mount());
  f.move(0, 0, 0); f.move(900, 0, 4);                        // 起测＋一次若不清采样就成了超高速的位移
  f.win.emit("blur");
  f.move(1000, 0, 6); f.move(1016, 0, 60);
  assert.equal(pulses(sim).length, 0, "blur 后清采样：窗口内无陈旧脉冲");
  f.move(1032, 0, 144);
  assert.equal(pulses(sim).length, 1, "重新起测满 80ms 后风恢复");
  const before = pulses(sim).length;
  f.move(1200, 0, 400, { target: { closest() { return {}; } } });
  f.move(1400, 0, 800, { target: { closest() { return {}; } } });
  f.move(1560, 0, 880);
  assert.deepEqual(pulses(sim).slice(before).map(p => p[1]), [1200, 1400, 1560], "宿主控件上的移动也出风（输入框承载盒＝hardZone，此前被整段排除）");
  f.move(320, 0, 1200); f.move(340, 0, 1280);                // 输入框承载盒一带（原 hardZone [300,400]）同样照采
  assert.ok(pulses(sim).some(p => p[1] > 300 && p[1] < 400), "hardZone 内照发");
  f.doc.visibilityState = "hidden"; f.doc.emit("visibilitychange");
  f.move(360, 0, 1400); f.move(380, 0, 1500);
  const visibleCount = pulses(sim).length;
  assert.equal(visibleCount, 6, "到此处共 6 拍");
  f.doc.visibilityState = "hidden"; f.doc.emit("visibilitychange");
  f.move(360, 0, 1400); f.move(380, 0, 1500);
  assert.equal(pulses(sim).length, visibleCount, "visibilitychange 隐藏清空采样：无新脉冲");
  f.input.dispose();
});

test("F12 拖拽与按下期间不扰动：抓球拖动不发脉冲也不拦截拖拽；礼物点击不被扫过路径吞掉", () => {
  const sim = stubSim();
  const dragged = [];
  sim.ballAt = () => null; sim.createBall = () => 1; sim.ballX = () => 28;
  sim.moveBall = (id, x) => { dragged.push(x); return true; };
  sim.releaseBall = () => {}; sim.throwBall = () => {};
  const f = inputFixture(sim, { pointerWind: true });
  assert.ok(f.input.mount());
  const handle = f.root.children.find(n => n.getAttribute("data-zu-theme-snow-handle") !== null);
  handle.emit("pointerdown", { pointerId: 3, button: 0, clientX: 40, clientY: 90, timeStamp: 1, cancelable: true, preventDefault() { this.prevented = true; } });
  handle.emit("pointermove", { pointerId: 3, clientX: 80, clientY: 90, timeStamp: 9 });
  f.move(80, 90, 9, { buttons: 1 });
  f.move(160, 90, 90, { buttons: 1 });
  assert.equal(dragged.length, 1, "手柄拖拽照常");
  assert.equal(pulses(sim).length, 0, "拖拽中的移动不发风");
  handle.emit("pointerup", { pointerId: 3, clientX: 80, clientY: 90, timeStamp: 20 });
  f.move(180, 90, 110);
  f.move(200, 90, 200);
  assert.equal(pulses(sim).length, 1, "松手后恢复");
  f.input.dispose();

  /* 礼物：按下抓起 → 按住没动松手回放 openGiftAt 恰好一次；按下期间 buttons=1，扫过（rollSnow）路径整体不运行。 */
  const calls = [];
  const giftSim = { grabBuddy() { return null; }, grabGiftAt(x, y) { calls.push(["grab", x, y]); return 7; },
    dragGift() {}, releaseGift() { calls.push(["release"]); }, openGiftAt(x, y) { calls.push(["open", x, y]); return true; },
    rollSnow() { calls.push(["roll"]); return null; } };
  const g = inputFixture(giftSim);
  assert.ok(g.input.mount());
  const down = { pointerId: 2, button: 0, clientX: 100, clientY: 80, timeStamp: 1, cancelable: true, preventDefault() { this.prevented = true; } };
  g.doc.emit("pointerdown", down);
  assert.equal(down.prevented, true, "按在礼物上被场景消费");
  g.doc.emit("pointermove", { pointerId: 2, clientX: 103, clientY: 81, timeStamp: 11, pointerType: "mouse", buttons: 1, target: {} });
  g.doc.emit("pointerup", { pointerId: 2, clientX: 103, clientY: 81, timeStamp: 30 });
  assert.equal(calls.filter(c => c[0] === "open").length, 1, "openGiftAt 只在 pointerup 回放一次");
  assert.equal(calls.filter(c => c[0] === "roll").length, 0, "按下期间扫过路径不运行（不会吞点击）");
  assert.equal(calls.filter(c => c[0] === "release").length, 0, "点击打开后不再走放下");
  g.input.dispose();
});

/* 收尾轮真机：篝火点燃后伙伴会坐到火边——按下链里篝火命中（半径 22px）必须排在伙伴抓取之前，否则第二次点击被当成抓伙伴、熄不灭。 */
test("F15-a 篝火命中排在伙伴抓取之前：伙伴贴着火堆时连点两次仍能点燃再熄灭", () => {
  const calls = []; let lit = false;
  const sim = { grabBuddy() { calls.push(["grabBuddy"]); return 3; }, dragBuddy() {}, releaseBuddy() { calls.push(["releaseBuddy"]); },
    campfireAt() { lit = !lit; calls.push(["campfire", lit]); return true; }, rollSnow() { return null; } };
  const f = inputFixture(sim);
  assert.ok(f.input.mount());
  const down = (t) => ({ pointerId: 5, button: 0, clientX: 460, clientY: 896, timeStamp: t, cancelable: true, preventDefault() { this.prevented = true; } });
  const d1 = down(1); f.doc.emit("pointerdown", d1);
  f.doc.emit("pointerup", { pointerId: 5, clientX: 460, clientY: 896, timeStamp: 20 });
  const d2 = down(400); f.doc.emit("pointerdown", d2);
  f.doc.emit("pointerup", { pointerId: 5, clientX: 460, clientY: 896, timeStamp: 420 });
  assert.deepEqual(calls.filter((c) => c[0] === "campfire"), [["campfire", true], ["campfire", false]], "两次点击：点燃→熄灭");
  assert.equal(calls.filter((c) => c[0] === "grabBuddy").length, 0, "火堆 22px 内的点击不会被当成抓伙伴");
  f.input.dispose();
});

test("收尾补做：菜单展开时点菜单与 ⋯ 之外也收起（临时 pointerdown，收起即拆，不 preventDefault）", () => {
  const f = inputFixture(stubSim(), { sceneLabels: LABELS });
  assert.ok(f.input.mount());
  f.menu().emit("click");
  assert.equal(f.menu().getAttribute("aria-expanded"), "true");
  const onBtn = { pointerId: 1, button: 0, clientX: 5, clientY: 5, timeStamp: 1, cancelable: true, preventDefault() { this.prevented = true; }, target: f.menu() };
  f.doc.emit("pointerdown", onBtn);
  assert.equal(f.menu().getAttribute("aria-expanded"), "true", "点在 ⋯ 上不收（交给它自己的 click）");
  const outside = { pointerId: 1, button: 0, clientX: 300, clientY: 200, timeStamp: 2, cancelable: true, preventDefault() { this.prevented = true; }, target: {} };
  f.doc.emit("pointerdown", outside);
  assert.equal(f.menu().getAttribute("aria-expanded"), "false", "点别处收起");
  assert.equal(outside.prevented, undefined, "不 preventDefault");
  f.menu().emit("click");
  assert.equal(f.menu().getAttribute("aria-expanded"), "true", "可再次展开");
  f.input.dispose();
});

/* ---------- F14 AudioBus ---------- */
function audioFixture(state0 = "running") {
  const counts = { created: 0, closed: 0, buffers: 0, connected: 0 };
  const live = new Set(), instances = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
  function makeNode(kind) {
    const n = { kind, onended: null, frequency: param(), gain: param(), Q: param(), buffer: null, loop: false, stopped: false,
      connect() { counts.connected++; }, disconnect() { counts.connected--; live.delete(n); },
      start() { live.add(n); }, stop() { n.stopped = true; } };
    return n;
  }
  class AudioContext {
    constructor() { counts.created++; instances.push(this); this.currentTime = 1; this.sampleRate = 8000; this.state = state0; this.destination = {}; }
    resume() { this.state = "running"; return Promise.resolve(); }
    close() { counts.closed++; }
    createOscillator() { return makeNode("osc"); }
    createGain() { return makeNode("gain"); }
    createBiquadFilter() { return makeNode("filter"); }
    createBufferSource() { return makeNode("source"); }
    createBuffer(ch, len) { counts.buffers++; return { length: len, getChannelData() { return new Float32Array(len); } }; }
  }
  /* 模拟真实 onended：stop 过的源在 tick 里交付结束回调（不 tick ＝ 节点滞留，用来压 24 上限）。 */
  const tick = () => { for (const n of [...live]) if (n.stopped && n.onended) { const f = n.onended; n.onended = null; live.delete(n); f(); } };
  return { counts, live, instances, tick, bell: context.zuSnowCreateBell({ AudioContext }, () => true) };
}
const unlocked = async (f) => { assert.equal(await f.bell.enable({ isTrusted: true }), true); f.tick(); };

test("F14 autoplay 拒绝＝安静降级：无上下文/非可信手势/allowed 为假一律 false；suspended 经 resume 解锁", async () => {
  const f = audioFixture();
  assert.equal(f.bell.play("snowball"), false, "没有上下文");
  assert.equal(f.bell.play("wind"), false);
  assert.equal(f.bell.setWind(0.5), false);
  assert.equal(await f.bell.enable({ isTrusted: false }), false, "非可信手势不解锁");
  assert.equal(f.bell.play("gift"), false);
  assert.equal(f.counts.created, 0);
  const refused = context.zuSnowCreateBell({ AudioContext: function () { throw new Error("should not create"); } }, () => false);
  assert.equal(await refused.enable({ isTrusted: true }), false, "allowed() 为假：不建上下文");
  assert.equal(refused.play("plow"), false);
  const suspended = audioFixture("suspended");
  assert.equal(await suspended.bell.enable({ isTrusted: true }), true, "resume 后解锁");
  assert.equal(suspended.bell.play("plow"), true);
});

test("F14 冷却与并发：snowball 120ms/gift 200ms/plow 2s，每 name 并发 1", async () => {
  const f = audioFixture(); await unlocked(f);
  const ctx = f.instances[0];
  assert.equal(f.bell.play("snowball"), true);
  assert.equal(f.bell.play("snowball"), false, "同一时刻冷却内");
  ctx.currentTime += 0.05;
  assert.equal(f.bell.play("snowball"), false, "120ms 未满");
  ctx.currentTime += 0.08;                                   // 冷却已过，但前一声（0.18s）还没结束
  assert.equal(f.bell.play("snowball"), false, "并发上限 1：前一声没完不再发");
  f.tick();
  assert.equal(f.bell.play("snowball"), true, "前一声结束后即可再发");
  assert.equal(f.bell.play("plow"), true);
  ctx.currentTime += 1.5; f.tick();
  assert.equal(f.bell.play("plow"), false, "plow 冷却 2s 未满");
  ctx.currentTime += 0.6;
  assert.equal(f.bell.play("plow"), true);
  assert.equal(f.bell.play("gift"), true);
  ctx.currentTime += 0.19; f.tick(); f.tick();
  assert.equal(f.bell.play("gift"), false, "200ms 未满");
  ctx.currentTime += 0.05;
  assert.equal(f.bell.play("gift"), true);
});

test("F14 节点上限 24：滞留节点累积触顶后，任何声部（含 ring 与 wind 的 3 节点）都直接不出，回收后恢复", async () => {
  const f = audioFixture(); await unlocked(f);
  const ctx = f.instances[0];
  ctx.currentTime = 1.5;
  assert.equal(f.bell.play("snowball"), true);               // 4
  ctx.currentTime += 0.3;
  assert.equal(f.bell.play("gift"), true);                   // 8
  ctx.currentTime += 0.3;
  assert.equal(f.bell.play("plow"), true);                   // 11
  assert.equal(f.bell.setWind(0.5), true);                   // 14
  assert.equal(f.bell.ringSanta(), true, "琶音部分音符挤进上限");   // 14→24：收 5 音
  assert.equal(f.counts.connected, 24, "不 tick 即不回收，正好 24：" + f.counts.connected);
  assert.equal(f.bell.play("snowball"), false, "22+4 超限不出");
  assert.equal(f.bell.play("gift"), false);
  assert.equal(f.bell.play("plow"), false, "24+3 也超限");
  assert.equal(f.bell.ring(), false, "铃也在同一上限内");
  f.tick();
  assert.equal(f.bell.play("snowball"), true, "节点回收后恢复");
  f.bell.dispose();
});

test("F14 wind：循环持续、增益随风场连续、≤0.02 停源；mute 即停（含循环源）、enable 重建、噪声缓冲只建一次", async () => {
  const f = audioFixture(); await unlocked(f);
  assert.equal(f.counts.connected, 0, "解锁铃已自然结束");
  assert.equal(f.bell.setWind(0.5), true);
  assert.equal(f.counts.connected, 3, "source+filter+gain 三节点常驻");
  assert.ok(f.bell.windInput() !== null, "windInput() 给出接入点");
  assert.equal(f.bell.setWind(0.8), true);
  assert.equal(f.counts.connected, 3, "连续调级不新建节点");
  assert.ok(Math.abs(f.bell.windInput().gain.value - 0.04) < 1e-9, "增益＝level×0.05：" + f.bell.windInput().gain.value);
  assert.equal(f.counts.buffers, 1, "白噪声缓冲只建一次");
  assert.equal(f.bell.setWind(0.01), true, "≤0.02 属合法静风状态");
  assert.equal(f.counts.connected, 0, "停源即断开");
  f.bell.setWind(0.6);
  assert.equal(f.bell.play("snowball"), true);
  f.bell.mute();
  assert.equal(f.counts.connected, 0, "静音即停全部（含 wind 循环源）");
  assert.equal(f.live.size, 0);
  assert.equal(f.bell.play("snowball"), false);
  assert.equal(f.bell.setWind(0.4), false);
  assert.equal(await f.bell.enable({ isTrusted: true }), true, "mute 后再次 enable 可恢复");
  assert.equal(f.counts.created, 2, "mute 关掉了旧上下文，enable 重建一份（不多建）");
  assert.equal(f.bell.setWind(0.6), true);
  assert.equal(f.counts.buffers, 1, "缓冲跨静音周期沿用（不重复生成）");
  f.bell.dispose();
  assert.equal(f.counts.connected, 0);
});

test("F14 dispose：wind＋铃声＋琶音全部断开，connected=0，之后 play/setWind/enable 全部拒绝", async () => {
  const f = audioFixture(); await unlocked(f);
  assert.equal(f.bell.setWind(0.7), true);
  assert.equal(f.bell.ringSanta(), true);
  assert.ok(f.counts.connected > 0);
  f.bell.dispose(); f.bell.dispose();
  assert.equal(f.counts.connected, 0, "全部节点断开");
  assert.equal(f.live.size, 0);
  assert.equal(f.counts.closed, 1);
  assert.equal(f.bell.play("snowball"), false);
  assert.equal(f.bell.play("wind"), false);
  assert.equal(f.bell.setWind(0.9), false);
  assert.equal(await f.bell.enable({ isTrusted: true }), false, "销毁后不可再解锁");
});

test("终版复验·Esc：焦点在本层自己的 ⋯／菜单按钮上（它们也是 <button>）时 Esc 照样收起菜单", () => {
  const f = inputFixture(stubSim(), { sceneLabels: LABELS });
  assert.ok(f.input.mount());
  f.menu().emit("click");
  assert.equal(f.menu().getAttribute("aria-expanded"), "true");
  /* 真机：点开菜单后焦点留在 ⋯ 按钮上，它是 <button>——守卫会把它当宿主控件。本层句柄必须放行。 */
  const ownButton = { closest() { return {}; } };
  f.doc.emit("keydown", { key: "Escape", target: { closest() { return {}; }, __own: true } });
  assert.equal(f.menu().getAttribute("aria-expanded"), "true", "非本层句柄的宿主控件：不归菜单管");
  const real = f.menu();
  f.doc.emit("keydown", { key: "Escape", target: real });
  assert.equal(real.getAttribute("aria-expanded"), "false", "焦点在 ⋯ 上按 Esc：收起");
  assert.equal(f.doc.events.has("keydown"), false, "收起后临时监听已拆");
  void ownButton;
  f.input.dispose();
});
