"use strict";
/* A04（R2 稳定性专项 W1）：Obsidian 后台零自主唤醒——隐藏硬停两 Worker（generation+ack 验停）、
 * 主线程回退循环、强制绘制不越暂停、隐藏＋节点卸载＋失焦组合、真实执行 Worker 代码、
 * wakes/wakesWorkers 诊断行契约（IF-R2.0 §4a）、IME 隔离与语义光 TTL。
 * 基线证据：src/theme-pack/obsidian/20-scene-host.js:280–289（未保存 rAF 的 rim resync）、
 * 475–487（gate 未验证早退跳过隐藏处理）、555–570（mutation→强绘路径）、834–837（visibilitychange
 * 只 syncScene，无原子硬停）、882–915（RO/mo/coverMo 观察器）；两 Worker 路径在
 * 12-horizon-glow.js:374–406 与 13-chat-ripple.js:754–792（Blob→createObjectURL→new Worker），
 * 主线程回退循环在 20-scene-host.js:629–644（startLoop/tick）。
 * 断言纪律：actual/expected 一律为数字／字符串／布尔，绝不含 DOM 节点。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fx = require("./helpers/obsidian-hidden-fixture.cjs");

const { makeEl, loadObsidianSandbox, buildStage, activate, mountLive,
  makeScriptedWorkerHarness, installRippleCallCounter, extractWorkerMainSource, spawnRealWorkerMain } = fx;

const WAKES_FIELDS = ["scheduled", "fired", "draw", "layout", "workerTicks", "audio", "ipc"];
const ACK_TIMEOUT_MS = 400; /* 与实现约定的 Worker 验停超时（毫秒） */

function makeMoHarness() {
  const obs = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; this.opts = null; obs.push(this); }
    observe(t, o) { this.target = t; this.opts = o; }
    disconnect() { this.target = null; this.opts = null; }
    fire(records) { if (this.target) this.cb(records, this); }
  }
  return { FakeMutationObserver, obs };
}

function enterHidden(doc) {
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
}

function exitHidden(doc) {
  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
}

function canvasesOf(frame, attr) {
  const out = [];
  const walk = (el) => {
    if (!el) return;
    if (el.getAttribute && el.getAttribute(attr) === "1") out.push(el);
    (el.children || []).forEach(walk);
  };
  walk(frame);
  return out;
}

test("hidden①: 隐藏＋节点卸载组合——第一句原子硬停：双 Worker 收带代际 pause 并 ack，主循环清零、零帧推进", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  assert.equal(harness.created.length, 2, "mount 后恰好 horizon＋ripple 两个 Worker");
  for (const w of harness.created) { w.onmessage({ data: { type: "ready", ok: true } }); w.autoAck = true; }
  clock.pumpFrames(2, 16);
  const f0 = api.status().frames;
  assert.ok(f0 >= 1, "前台真实活跃（正对照：帧推进）");

  /* 先卸载（gate unverified），再隐藏——组合场景不得跳过硬停 */
  stage.root.isConnected = false;
  enterHidden(doc);
  await new Promise((r) => setImmediate(r)); /* 排空 autoAck 微任务 */

  for (const w of harness.created) {
    const pauseMsg = w.sent.find((m) => m.type === "pause");
    assert.ok(pauseMsg, "每个 Worker 都收到 pause（卸载＋隐藏组合不得跳过硬停）");
    assert.equal(typeof pauseMsg.gen, "number", "pause 携带代际令牌");
  }
  const row = api.status();
  assert.ok(typeof row.wakesWorkers.horizonWorker.lastPauseAckMs === "number", "horizon 暂停至 ACK 毫秒数进诊断行");
  assert.ok(typeof row.wakesWorkers.rippleWorker.lastPauseAckMs === "number", "ripple 暂停至 ACK 毫秒数进诊断行");
  assert.equal(row.resources.tickers, 0, "主线程回退循环硬停");
  const f1 = api.status().frames;
  clock.pumpFrames(4, 16);
  assert.equal(api.status().frames, f1, "隐藏期零帧推进（基线在此继续画帧）");
  assert.equal(clock.pendingTimers(), 0, "验停后无驻留定时器（ack 定时器随 ack 清账）");
  api.dispose();
});

test("hidden②: 隐藏＋失焦组合——softPaused 不得替代硬停；隐藏期 invalidate/resize/env 零帧推进、零布局读；回前台恢复", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, win, winListeners, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  for (const w of harness.created) { w.onmessage({ data: { type: "ready", ok: true } }); w.autoAck = true; }
  const reads0 = stage.counters.compRectReads;

  enterHidden(doc);
  winListeners.get("blur")(); /* 失焦叠加：软暂停语义不得顶替硬停 */
  await new Promise((r) => setImmediate(r));
  for (const w of harness.created) {
    assert.ok(w.sent.find((m) => m.type === "pause"), "失焦叠加下仍收到带代际 pause（硬停先于一切）");
  }

  const fHidden = api.status().frames;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  assert.equal(api.status().frames, fHidden, "隐藏期 invalidate 不推进帧（强绘不得越过暂停）");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: true, mobile: false, panelOpen: false });
  assert.equal(stage.counters.compRectReads, reads0, "隐藏期事件不做 DOM 扫描／布局读");
  if (typeof winListeners.get("resize") === "function") winListeners.get("resize")();
  assert.equal(api.status().frames, fHidden, "隐藏期 resize 不推进帧");

  exitHidden(doc);
  assert.ok(api.status().resources.tickers >= 1, "回前台循环恢复");
  const fBefore = api.status().frames;
  clock.pumpFrames(5, 16);
  assert.ok(api.status().frames > fBefore, "回前台后帧继续推进");
  api.dispose();
});

test("hidden③: Worker 无 ack 超时安全销毁——terminate＋onmessage 清空＋超时进诊断行；回前台延后重建并恢复", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, { enableRim: false });
  for (const w of harness.created) w.onmessage({ data: { type: "ready", ok: true } });
  assert.equal(api.status().horizon.mode, "worker-webgl2");

  enterHidden(doc);
  for (const w of harness.created) {
    assert.ok(w.sent.find((m) => m.type === "pause"), "Worker 收到 pause");
  }
  clock.advance(ACK_TIMEOUT_MS + 200); /* 不回 ack：超时必须安全销毁 */
  assert.ok(harness.terminated() >= 2, "两个无 ack 的 Worker 都被 terminate");
  for (const w of harness.created) {
    assert.equal(w.onmessage, null, "terminate 后 onmessage 清空");
  }
  const row = api.status();
  assert.equal(row.wakesWorkers.horizonWorker.pauseTimedOut, true, "horizon 超时进诊断行");
  assert.equal(row.wakesWorkers.rippleWorker.pauseTimedOut, true, "ripple 超时进诊断行");
  assert.equal(canvasesOf(stage.frame, "data-zu-obsidian-horizon").length, 0, "失能画布已移除（等待重建）");
  assert.equal(canvasesOf(stage.frame, "data-zu-obsidian-ripple").length, 0, "ripple 失能画布已移除");

  exitHidden(doc);
  assert.equal(harness.created.length, 4, "回前台延后重建：两个新 Worker");
  assert.ok(harness.created[2].sent.find((m) => m.type === "init"), "新 horizon Worker 收到 init");
  assert.ok(harness.created[3].sent.find((m) => m.type === "init"), "新 ripple Worker 收到 init");
  assert.equal(canvasesOf(stage.frame, "data-zu-obsidian-horizon").length, 1, "重建后 horizon 画布唯一");
  api.dispose();
  assert.ok(harness.terminated() >= 4, "dispose 无孤儿 Worker");
});

test("hidden④: 真实执行 Worker 代码（node:worker_threads）——pause→ack 同代际回声（两 Worker 主函数）", async () => {
  const horizonSrc = extractWorkerMainSource("12-horizon-glow.js", "zuObsidianHorizonWorkerMain");
  const rippleSrc = extractWorkerMainSource("13-chat-ripple.js", "zuObsidianRippleWorkerMain");
  const h = spawnRealWorkerMain(horizonSrc);
  const r = spawnRealWorkerMain(rippleSrc);
  try {
    h.send({ type: "pause", gen: 41 });
    r.send({ type: "pause", gen: 42 });
    const ha = await h.waitMessage((m) => m.type === "ack", 2000);
    const ra = await r.waitMessage((m) => m.type === "ack", 2000);
    assert.equal(ha.gen, 41, "horizon Worker 真实执行 pause 处理并回同代际 ack");
    assert.equal(ra.gen, 42, "ripple Worker 真实执行 pause 处理并回同代际 ack");
  } finally {
    await h.close();
    await r.close();
  }
});

test("hidden⑤: wakes/wakesWorkers 诊断行契约（IF-R2.0 §4a）——七字段累计整数按实例前进；Worker 计数随 stats 合并", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, win, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, { enableRim: true });
  const hz = harness.created[0], rp = harness.created[1];
  hz.onmessage({ data: { type: "ready", ok: true } });
  rp.onmessage({ data: { type: "ready", ok: false } }); /* ripple 立即失败 → 主线程回退，主线程 draw 可计 */
  clock.pumpFrames(2, 16); /* rim 静态轮廓持续重绘：主线程 draw 实计在帧拍上前进 */
  const row0 = api.status();
  assert.ok(row0.wakes && typeof row0.wakes === "object", "diag row 新增 wakes");
  assert.ok(row0.wakesWorkers && row0.wakesWorkers.horizonWorker && row0.wakesWorkers.rippleWorker, "diag row 新增 wakesWorkers 双槽");
  for (const f of WAKES_FIELDS) {
    assert.ok(Number.isSafeInteger(row0.wakes[f]) && row0.wakes[f] >= 0, "wakes." + f + " 为非负安全整数");
    assert.ok(Number.isSafeInteger(row0.wakesWorkers.horizonWorker[f]) && row0.wakesWorkers.horizonWorker[f] >= 0, "horizonWorker." + f + " 为非负安全整数");
    assert.ok(Number.isSafeInteger(row0.wakesWorkers.rippleWorker[f]) && row0.wakesWorkers.rippleWorker[f] >= 0, "rippleWorker." + f + " 为非负安全整数");
  }
  assert.ok(row0.wakes.scheduled >= 1, "主线程 rAF 登记实计");
  assert.ok(row0.wakes.fired >= 1, "主线程 rAF 回调实计");
  assert.ok(row0.wakes.draw >= 1, "主线程实际绘制实计");
  assert.ok(row0.wakes.layout >= 1, "强制布局读写实计");
  assert.ok(row0.wakes.ipc >= 1, "主题自发 postMessage 实计");

  const before = api.status();
  hz.onmessage({ data: { type: "stats", frames: 7, t: 2.5, ct: { scheduled: 9, fired: 8, draw: 7, ticks: 8 } } });
  const after = api.status();
  assert.equal(after.wakesWorkers.horizonWorker.workerTicks, 8, "Worker 帧节拍实计入槽");
  assert.equal(after.wakesWorkers.horizonWorker.draw, 7, "Worker 实际绘制实计入槽");
  assert.ok(after.wakes.workerTicks >= 8, "row.wakes.workerTicks 聚合两 Worker");

  clock.pumpFrames(4, 16); /* 回退侧继续推进：真实活跃生产者 */
  const row2 = api.status();
  assert.ok(row2.wakes.fired > before.wakes.fired, "rAF 回调实计前进");
  assert.ok(row2.wakes.draw > before.wakes.draw, "主线程 draw 实计前进（ripple 已回退）");
  api.dispose();
});

test("hidden⑥: IME 组合隔离＋菜单回车区分＋取消不庆祝＋过期成功光不回补", async () => {
  const mo = makeMoHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ mutationObserver: mo.FakeMutationObserver });
  const stage = buildStage(doc);
  const rippleCalls = installRippleCallCounter(ctx);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  const composerTarget = makeEl("div");
  composerTarget.closest = (s) => (String(s).indexOf("[data-composer-layout]") === 0 ? stage.compShell : null);

  /* (a) 组合期间 Enter／keyCode 229 不触发提交；上屏恰一次轻波；组合后再 input 不叠加 */
  doc.emit("compositionstart", { target: composerTarget });
  doc.emit("compositionupdate", { target: composerTarget, data: "ni" });
  doc.emit("keydown", { key: "Enter", keyCode: 229, isComposing: true, shiftKey: false, target: composerTarget });
  assert.equal(rippleCalls.liftoff, 0, "IME 组合期间 Enter 不触发提交波");
  doc.emit("compositionend", { target: composerTarget, data: "你好" });
  doc.emit("input", { target: composerTarget });
  assert.ok(rippleCalls.keyRipple >= 1, "IME 上屏触发一次轻波");
  const afterCommit = rippleCalls.keyRipple;
  doc.emit("input", { target: composerTarget });
  assert.equal(rippleCalls.keyRipple, afterCommit, "组合后普通 input 不再叠加（armed 单发）");

  /* (b) 取消（空 data）为零波 */
  doc.emit("compositionstart", { target: composerTarget });
  doc.emit("compositionend", { target: composerTarget, data: "" });
  doc.emit("input", { target: composerTarget });
  assert.equal(rippleCalls.keyRipple, afterCommit, "IME 取消（空 data）不产生波");

  /* (c) 菜单回车 vs 真实发送 */
  const menuNode = makeEl("div");
  const origQ = doc.querySelector;
  doc.querySelector = (s) => (String(s).indexOf("[data-radix-popper-content-wrapper]") === 0 ? menuNode : origQ(s));
  doc.emit("keydown", { key: "Enter", keyCode: 13, isComposing: false, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, target: composerTarget });
  assert.equal(rippleCalls.liftoff, 0, "候选菜单打开时 Enter 不触发提交波");
  doc.querySelector = origQ;
  doc.emit("keydown", { key: "Enter", keyCode: 13, isComposing: false, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, target: composerTarget });
  assert.ok(rippleCalls.liftoff >= 1, "无菜单的真实发送触发 liftoff");

  /* (d) retry/cancelled 不触发成功光（语义保持提交后的 running，不被改写为庆祝）；success 触发庆祝 */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 2, kind: "retry" });
  assert.equal(api.status().horizon.semantic, "running", "retry 不改写语义（无成功光）");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 3, kind: "cancelled" });
  assert.equal(api.status().horizon.semantic, "running", "cancelled（白名单外）不改写语义（无成功光）");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 4, kind: "success" });
  assert.equal(api.status().horizon.semantic, "long-task-complete", "success 触发庆祝光");

  /* (e) 成功光 TTL 用到期时间：隐藏＋卸载下到达的 success 不注入，过期后回前台不得回补 */
  stage.root.isConnected = false;
  enterHidden(doc);
  const tideBefore = rippleCalls.tide;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 5, kind: "success" });
  assert.equal(rippleCalls.tide, tideBefore, "隐藏＋卸载下 success 不注入 tide（硬停后触发被守卫）");
  clock.advance(5000); /* 远超 1400ms 庆祝 TTL */
  exitHidden(doc);
  assert.equal(api.status().horizon.semantic, "idle", "过期成功光回前台不回补（TTL 到期回落 idle）");
  api.dispose();
});

test("hidden⑦: 单 Worker 失效／双 Worker 失效——每态真实活跃生产者可归属（wakes 实计）", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, win, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, { enableRim: false });
  const hz = harness.created[0], rp = harness.created[1];
  hz.onmessage({ data: { type: "ready", ok: true } });
  rp.onmessage({ data: { type: "ready", ok: true } });

  /* 单 Worker 失效：horizon 死亡 → 单后端回退、ripple 仍 offloaded */
  hz.onerror();
  assert.equal(api.status().horizon.mode, "2d", "horizon 回退 2d");
  assert.equal(api.status().horizon.workerErrors, 1);
  assert.equal(api.status().ripple.mode, "worker-webgl2", "ripple 仍 offloaded");
  clock.pumpFrames(3, 16);
  const s1 = api.status();
  assert.ok(s1.wakes.draw >= 1, "单失效态主线程 horizon 实绘计入 wakes（真实活跃生产者）");

  /* 双 Worker 失效：全回退，主线程驱动两效果 */
  rp.onerror();
  assert.equal(api.status().ripple.mode, "2d", "ripple 回退 2d");
  const before = api.status().wakes.draw;
  clock.pumpFrames(4, 16);
  assert.ok(api.status().wakes.draw > before, "全回退态主线程 draw 持续实计");
  assert.ok(api.status().resources.tickers >= 1, "全回退态主循环在跑");
  api.dispose();
});

test("hidden⑧: 无 GPU（无 Offscreen 能力）——Worker 不创建、直接 2d 后端、零 Worker 泄漏", () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: false });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  assert.equal(harness.created.length, 0, "无 transferControlToOffscreen 不建 Worker");
  assert.equal(api.status().horizon.mode, "2d");
  assert.equal(api.status().ripple.mode, "2d");
  api.dispose();
  assert.equal(harness.terminated(), 0);
});

test("hidden⑨: 隐藏中 policy 帧→applyBudgetStep→configureControllers(lastPaused=false)——控制器 paused 态不得被解除（A10 P2-F1 纵深）", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  for (const w of harness.created) { w.onmessage({ data: { type: "ready", ok: true } }); w.autoAck = true; }
  clock.pumpFrames(2, 16);
  assert.ok(api.status().frames >= 1, "前台真实活跃（正对照）");

  enterHidden(doc);
  await new Promise((r) => setImmediate(r));
  for (const w of harness.created) {
    assert.ok(w.sent.find((m) => m.type === "pause"), "硬停 pause 已带代际下发");
  }

  /* 隐藏中投递合法 policy 帧：onPolicyFrame→syncScene(隐藏分支)→stepPolicyToward 逐级
   * applyBudgetStep→configureControllers(lastPaused=false, lastSoftPaused=false)——
   * IF-R2.0 §5：隐藏期任何配置下发都不得解除硬停（configureControllers 的 hiddenPaused 钳制）。 */
  const cut = harness.created.map((w) => w.sent.length);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy",
    version: 1, generation: 1, seq: 1, mode: "eco", level: 2, reason: "hidden" });
  clock.advance(200); /* 一次只改一级：0→1 即时，1→2 在 120ms 步进定时器上 */
  assert.equal(api.status().policyLevel, 2, "policy 步进确实到位（排除「帧被丢弃」的假绿）");
  harness.created.forEach((w, i) => {
    const fresh = w.sent.slice(cut[i]).filter((m) => m.type === "state" || m.type === "cfg");
    assert.ok(fresh.length >= 3, "隐藏期确有多轮配置下发（syncScene 一次＋每级 budget 一次），实测 " + fresh.length);
    for (const m of fresh) {
      const paused = m.type === "state" ? m.paused : m.cfg.paused;
      assert.equal(paused, true, "隐藏期配置下发的 paused 恒 true（lastPaused=false 的预算步进不得解除硬停），实测 " + String(paused));
    }
  });
  const fHidden = api.status().frames;
  clock.pumpFrames(4, 16);
  assert.equal(api.status().frames, fHidden, "隐藏期零帧推进");
  api.dispose();
});
