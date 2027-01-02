"use strict";
/* FrostRink 隐藏期零自主唤醒回归（A02 · 03-ZERO-WAKE §3 / IF-R2.0 §1/§2/§4a/§5 / docs/theme-packages.md §8.3）：
 * - 文档 hidden 后 advance(10000)：实例 scheduled/fired/draw/layout/ipc 增量全为 0，时钟窗口内
 *   定时器零执行（timersRun 差分）、挂账清空（pendingTimers/pendingFrames 为 0），clock.now()
 *   恰推进目标毫秒；4999/5000/5001 与 9999/10000/10001 边界逐点核查；
 * - 隐藏清 pollTimer（5s 轮询与 visibility/focus 恢复监听分离）、idleTimer、wakeTimer；
 *   隐藏处理第一句原子 paused＋换代际令牌；恢复只做一次同步；保冰不解冻（禁止 thaw("gate")）；
 * - waiting／freezing／frozen／wipe 中点／thawing 五态隐藏切换；空闲跨期（≥190s）最多一次结冰；
 *   后台零进球、零轮换；buddyTransfer 隐藏期不发起、不推进；
 * - 按实例 wakes 诊断行（IF-R2.0 §4a）：七字段累计计数、按实例独立、无 Worker/音频包的可归属零。
 * 加载方式：tests/helpers/frostrink-hidden-fixture.cjs（snowfx-test-clock 假钟＋包级拼装）。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFrostRinkHiddenCase } = require("./helpers/frostrink-hidden-fixture.cjs");

const WAKES_KEYS = ["scheduled", "fired", "draw", "layout", "workerTicks", "audio", "ipc"];

/* 隐藏窗口逐点核查：从 t0 起按 4999/5000/5001/…/10000/10001 模拟毫秒推进，每个检查点
 * 断言唤醒账（timersRun/callbacksRun）零增量。 */
function assertSilentWindow(case_, t0, snap0, label) {
  const clock = case_.clock;
  const checkpoints = [4999, 5000, 5001, 9999, 10000, 10001];
  let prev = 0;
  for (const at of checkpoints) {
    clock.advanceTime(at - prev);
    prev = at;
    const sinceT0 = clock.now() - t0;
    assert.ok(sinceT0 === at, label + "：检查点 " + at + "ms 处 now-t0 应恰为 " + at + "，实测 " + sinceT0);
    const snap = case_.snapshot();
    assert.ok(snap.timersRun - snap0.timersRun === 0,
      label + "：隐藏窗口 " + at + "ms 内定时器执行应为 0 次，实测 " + (snap.timersRun - snap0.timersRun));
    assert.ok(snap.callbacksRun - snap0.callbacksRun === 0,
      label + "：隐藏窗口 " + at + "ms 内回调执行应为 0 次，实测 " + (snap.callbacksRun - snap0.callbacksRun));
    assert.ok(snap.pendingTimers === 0, label + "：隐藏期挂账定时器应为 0（" + at + "ms），实测 " + snap.pendingTimers);
    assert.ok(snap.pendingFrames === 0, label + "：隐藏期挂账 rAF 应为 0（" + at + "ms），实测 " + snap.pendingFrames);
    if (snap.wakes) {
      for (const k of WAKES_KEYS) {
        assert.ok(snap.wakes[k] - snap0.wakes[k] === 0,
          label + "：隐藏期 wakes." + k + " 增量应为 0（" + at + "ms），实测 " + (snap.wakes[k] - snap0.wakes[k]));
      }
    }
  }
}

test("hidden 后 10s 零唤醒：wakes 全零增量、定时器零执行、挂账清空、clock.now() 恰推进 10000；恢复保冰续跑", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey" });
  assert.ok(c.freezeToSteady(10), "前台先冻到稳态");
  const row = c.diag();
  assert.ok(row.wakes, "诊断行必须带 wakes（IF-R2.0 §4a），实例=" + row.instance);
  assert.ok(row.frozen === true, "进入隐藏前 frozen 稳态");

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assertSilentWindow(c, t0, snap0, "frozen 隐藏");

  const mid = c.diag();
  assert.ok(mid.frozen === true, "hidden 保冰不解冻（禁止 thaw(gate) 销毁冰面）");
  assert.ok(mid.animPhase === "frozen", "hidden 保持 frozen 相位，实测 " + mid.animPhase);

  /* 恢复：visibilitychange(visible) 唯一一次同步——循环与 5s 轮询重新挂账，冰面续跑 */
  c.goToVisible();
  const r0 = c.snapshot();
  assert.ok(r0.pendingFrames === 1, "恢复后 rAF 重新挂账（恰好 1 支），实测 " + r0.pendingFrames);
  assert.ok(r0.pendingTimers === 1, "恢复后 5s 轮询重新挂账（恰好 1 支），实测 " + r0.pendingTimers);
  assert.ok(r0.wakes.layout - snap0.wakes.layout === 1, "恢复同步恰执行一次（layout 增量 1），实测 " + (r0.wakes.layout - snap0.wakes.layout));
  assert.ok(r0.frozen === true, "恢复后仍是冻结稳态");

  c.pumpFrames(100);
  const run = c.snapshot();
  assert.ok(run.wakes.fired - r0.wakes.fired > 0, "恢复后帧循环真实续跑（fired 增量 " + (run.wakes.fired - r0.wakes.fired) + "）");
  assert.ok(run.frozen === true, "续跑 100ms 后仍 frozen");
  c.inst.dispose();
});

test("waiting 态隐藏 190s（跨 idle 阈值）：零唤醒；回前台最多启动一次结冰；后台零进球零结冰", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey", settings: { idleSeconds: 180 } });
  const row0 = c.diag();
  assert.ok(row0.frozen === false, "waiting 态进场（未结冰）");

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assertSilentWindow(c, t0, snap0, "waiting 隐藏前 10s");
  c.clock.advanceTime(190000 - 10001);
  const long = c.snapshot();
  assert.ok(long.timersRun - snap0.timersRun === 0, "隐藏 190s 全程定时器零执行，实测 " + (long.timersRun - snap0.timersRun));
  assert.ok(long.pendingTimers === 0, "隐藏 190s 挂账定时器为 0，实测 " + long.pendingTimers);
  assert.ok(long.frozen === false, "隐藏期不得后台结冰");
  assert.ok(long.linkPosted - snap0.linkPosted === 0, "隐藏期零 rinkPhase/transfer 出站");
  assert.ok(long.statsPosted - snap0.statsPosted === 0, "隐藏期零 stats 出站（零进球零结冰计数）");

  /* 回前台：idle 已跨期——只允许启动一次结冰（一次 syncScene 一条冻结链） */
  c.goToVisible();
  const r1 = c.diag();
  assert.ok(r1.animPhase === "freezing" || r1.animPhase === "frozen", "跨期恢复立即进入结冰链，实测 " + r1.animPhase);
  c.pumpFrames(6000);
  const after = c.diag();
  assert.ok(after.frozen === true, "跨期恢复后结冰完成");
  const stats = c.posted.filter((m) => m.type === "stats" && m.delta && m.delta.freezeCount === 1);
  assert.ok(stats.length === 1, "空闲跨期恰好启动一次结冰（freezeCount=1 的消息 " + stats.length + " 条）");
  c.inst.dispose();
});

test("freezing 态隐藏：渐冻中途进后台零唤醒，恢复后渐冻照常走完（不跳满、不销毁）", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey" });
  c.clock.advanceTime(10150);  /* idle 到点 → 冻结链启动 */
  c.pumpFrames(800);           /* 渐冻进行中（freezing，freezeProgress<1） */
  const pre = c.diag();
  assert.ok(pre.animPhase === "freezing", "进入隐藏前处于 freezing，实测 " + pre.animPhase);

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assertSilentWindow(c, t0, snap0, "freezing 隐藏");
  assert.ok(c.diag().animPhase === "freezing", "隐藏期间渐冻相位保持（进度不跳满）");

  c.goToVisible();
  const r0 = c.snapshot();
  assert.ok(r0.pendingFrames === 1, "恢复后 rAF 重新挂账，实测 " + r0.pendingFrames);
  c.pumpFrames(5200);
  const done = c.diag();
  assert.ok(done.animPhase === "frozen", "恢复后渐冻走完到 frozen，实测 " + done.animPhase);
  c.inst.dispose();
});

test("wipe 中点前隐藏：切场事务零推进（不换场不轮换），恢复后恰好完成一次切换", () => {
  const slots = { playlistMode: "order", pl00Scene: 5, pl00W: 1, pl00D: "1", pl01Scene: 0, pl01W: 1, pl01D: "1" };
  for (let i = 2; i < 14; i++) { const nn = (i < 10 ? "0" : "") + i; slots["pl" + nn + "Scene"] = -1; }
  /* 注册表 hockey 时长钉成 2s：冻结稳态 2s 后必起 wipe（内存补丁，生产文件零改动） */
  const patches = [['{ id: "hockey", nameZh: "冰球", nameEn: "Hockey", seconds: 28,', '{ id: "hockey", nameZh: "冰球", nameEn: "Hockey", seconds: 2,']];
  const c = createFrostRinkHiddenCase({ scene: "hockey", settings: slots, patches });
  assert.ok(c.freezeToSteady(10), "冻结稳态");
  assert.ok(c.diag().scene === "hockey", "冻结首场 hockey");
  const buildsSteady = c.diag().sceneBuilds;  /* mount 场＋首轮避同换场各一建 */

  /* 泵帧直到轮换触发（sceneElapsed 归零＝wipe 已起），再推 ~200ms（<700ms 中点 350ms）进后台 */
  let prevElapsed = -1;
  for (let i = 0; i < 400; i++) {
    c.clock.advanceFrame(16);
    const el = c.diag().sceneElapsed;
    if (prevElapsed >= 1.5 && el < 1) break;
    prevElapsed = el;
  }
  c.pumpFrames(200);
  const preHide = c.diag();
  assert.ok(preHide.scene === "hockey" && preHide.sceneBuilds === buildsSteady, "wipe 中点前未换场（scene=" + preHide.scene + " builds=" + preHide.sceneBuilds + "/" + buildsSteady + "）");

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assertSilentWindow(c, t0, snap0, "wipe 隐藏");
  const mid = c.diag();
  assert.ok(mid.scene === "hockey" && mid.sceneBuilds === buildsSteady, "隐藏期切场事务零推进（scene=" + mid.scene + " builds=" + mid.sceneBuilds + "/" + buildsSteady + "）");

  c.goToVisible();
  for (let i = 0; i < 60 && c.diag().sceneBuilds === buildsSteady; i++) c.clock.advanceFrame(16);  /* 中点换厂 ≤480ms */
  c.pumpFrames(600);  /* wipe 结算段走完 */
  const post = c.diag();
  assert.ok(post.sceneBuilds === buildsSteady + 1, "恢复后恰好完成一次切换（builds=" + (buildsSteady + 1) + "），实测 " + post.sceneBuilds);
  assert.ok(post.scene === "penguins", "order 模式下一场 penguins，实测 " + post.scene);
  assert.ok(post.animPhase === "frozen", "切完仍在冻结稳态");
  c.pumpFrames(1000);  /* penguins tenure 28s：窗口内不得再轮换 */
  assert.ok(c.diag().sceneBuilds === buildsSteady + 1, "结算后无第二次轮换（builds 仍 " + (buildsSteady + 1) + "），实测 " + c.diag().sceneBuilds);
  c.inst.dispose();
});

test("thawing 态隐藏：融冰零推进零唤醒；恢复只做一次同步；输入/IME 立即让位", () => {
  /* idleSeconds 180：恢复后 10s+1s 的 elapsed 未跨闲置阈值，融冰走完应停在 waiting（不被立即重冻） */
  const c = createFrostRinkHiddenCase({ scene: "hockey", settings: { idleSeconds: 180 } });
  assert.ok(c.freezeToSteady(180), "冻结稳态");
  c.dom.composer.dispatchEvent({ type: "keydown", target: c.dom.textarea });
  assert.ok(c.diag().animPhase === "thawing", "输入后进入融冰");

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assertSilentWindow(c, t0, snap0, "thawing 隐藏");
  assert.ok(c.diag().animPhase === "thawing", "融冰隐藏期不推进（800ms 融冰在 10s 窗口内必然完成若未停）");

  /* 恢复：visibilitychange＋window focus 双事件——恢复同步只做一次 */
  c.goToVisible();
  c.dom.win.dispatchEvent({ type: "focus" });
  const r0 = c.snapshot();
  assert.ok(r0.wakes.layout - snap0.wakes.layout === 1,
    "恢复双事件只做一次同步（layout 增量 1），实测 " + (r0.wakes.layout - snap0.wakes.layout));
  assert.ok(r0.pendingFrames === 1, "融冰循环恢复（rAF 恰 1 支），实测 " + r0.pendingFrames);
  c.pumpFrames(1000);
  assert.ok(c.diag().animPhase === "waiting", "恢复后融冰走完回 waiting，实测 " + c.diag().animPhase);

  /* 输入/IME 立即让位：回前台后输入即刻完成融冰（无帧也能走完） */
  c.clock.advanceTime(180150);
  c.pumpFrames(6000);
  assert.ok(c.diag().frozen === true, "重新冻结稳态");
  c.dom.composer.dispatchEvent({ type: "keydown", target: c.dom.textarea });
  c.dom.composer.dispatchEvent({ type: "input", target: c.dom.textarea });
  assert.ok(c.diag().frozen === false, "输入立即让位（frozen=false，零帧）");
  c.inst.dispose();
});

test("buddyTransfer 隐藏期不发起不推进：hidden 期 transferPrepare 被丢弃、无出站 link 帧；恢复后协议照常", () => {
  const CREATE_ANCHOR = "function createSceneByKey(key) {";
  const CREATE_PATCHED = 'function createSceneByKey(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return window.__zuStubScenes[key];';
  const stub = {
    name: "penguins", hiDpi: true, setups: 0, resizes: 0, disposes: 0,
    setup() { this.setups++; }, resize() { this.resizes++; }, dispose() { this.disposes++; },
    step() {}, render() {}, actorCount() { return 1; },
    transferPoint: () => ({ x: 10, y: 10 }),
    prepareStandIn() { this.prepared = (this.prepared || 0) + 1; return true; },
    releaseStandIn() { this.released = (this.released || 0) + 1; },
    showStandIn() { this.shown = (this.shown || 0) + 1; }
  };
  const c = createFrostRinkHiddenCase({
    scene: "penguins",
    patches: [[CREATE_ANCHOR, CREATE_PATCHED]],
    stubScenes: { penguins: stub }
  });
  assert.ok(c.freezeToSteady(10), "冻结稳态（penguins 桩）");
  c.clock.advanceTime(5100);  /* 稳态自愈拍：落点就绪 → transferReady（可见期允许发起） */
  const readyCount = c.posted.filter((m) => m.type === "linkReport" && m.kind === "transferReady").length;
  assert.ok(readyCount === 1, "可见期 transferReady 恰好一次，实测 " + readyCount);

  c.goToHidden();
  const t0 = c.clock.now();
  const snap0 = c.snapshot();
  assert.ok(snap0.linkPosted >= 1, "隐藏前已有出站 link 帧");
  /* 隐藏期来的交接推进帧：整帧丢弃（发方 2000ms 超时自abort），不得推进替身 */
  assert.ok(c.link("transferPrepare", 1) === true, "link 帧信封照常受理");
  assert.ok(stub.prepared === undefined, "隐藏期 transferPrepare 不得推进替身（prepared 未调用）");
  const replies = c.posted.filter((m) => m.type === "linkReport" && m.kind === "transferPrepared");
  assert.ok(replies.length === 0, "隐藏期不得回 transferPrepared");
  assertSilentWindow(c, t0, snap0, "transfer 隐藏");
  assert.ok(c.snapshot().linkPosted - snap0.linkPosted === 0, "隐藏期零出站 link 帧（不发起交接）");

  /* 恢复后协议照常：新 token 推进替身并回执（丢弃帧不消费 seq） */
  c.goToVisible();
  c.pumpFrames(32);
  assert.ok(c.link("transferPrepare", 2) === true);
  const replies2 = c.posted.filter((m) => m.type === "linkReport" && m.kind === "transferPrepared").map((m) => m.token);
  assert.ok(replies2.length === 1 && replies2[0] === "tok-2", "恢复后 transferPrepare 照常推进（回执 tok-2），实测 " + JSON.stringify(replies2));
  c.inst.dispose();
});

test("wakes 诊断行契约（IF-R2.0 §4a）：七字段、按实例独立、前台真实增量、无 Worker/音频包的可归属零", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey" });
  const row = c.diag();
  assert.ok(row.wakes && typeof row.wakes === "object", "row.wakes 存在");
  const keys = Object.keys(row.wakes).sort();
  assert.ok(keys.length === WAKES_KEYS.length && WAKES_KEYS.every((k) => keys.indexOf(k) >= 0),
    "wakes 恰含七字段，实测 " + JSON.stringify(keys));
  for (const k of WAKES_KEYS) {
    const v = row.wakes[k];
    assert.ok(typeof v === "number" && Number.isFinite(v) && v >= 0 && Math.floor(v) === v,
      "wakes." + k + " 必须是非负有限整数，实测 " + v);
  }
  assert.ok(row.wakes.workerTicks === 0, "FrostRink 无 Worker：workerTicks 可归属零");
  assert.ok(row.wakes.audio === 0, "FrostRink 无音频：audio 可归属零");

  assert.ok(c.freezeToSteady(10), "先冻结到稳态（帧链在跑）");

  /* 前台真实增量：出帧 → scheduled/fired/draw；invalidate → layout；冻结计数 → ipc */
  const s0 = c.snapshot();
  assert.ok(s0.wakes.scheduled > 0 && s0.wakes.fired > 0, "冻结链在跑（scheduled/fired 累计 >0）");
  assert.ok(s0.wakes.draw > 0, "实际绘制累计 >0");
  assert.ok(s0.wakes.ipc > 0, "主题自发 postMessage 累计 >0");
  c.pumpFrames(160);
  const s1 = c.snapshot();
  assert.ok(s1.wakes.scheduled - s0.wakes.scheduled > 0, "前台出帧 scheduled 增量 >0");
  assert.ok(s1.wakes.fired - s0.wakes.fired > 0, "前台出帧 fired 增量 >0");
  assert.ok(s1.wakes.draw - s0.wakes.draw > 0, "前台出帧 draw 增量 >0");
  c.inst.handle(c.msg("invalidate"));
  const s2 = c.snapshot();
  assert.ok(s2.wakes.layout - s1.wakes.layout >= 1, "invalidate 驱动一次强制布局读（layout 增量 ≥1），实测 " + (s2.wakes.layout - s1.wakes.layout));
  c.dom.composer.dispatchEvent({ type: "keydown", target: c.dom.textarea });  /* 输入解冻：thawCount 统计自发上行 */
  const s3 = c.snapshot();
  assert.ok(s3.wakes.ipc - s2.wakes.ipc >= 1, "解冻链自发 postMessage（ipc 增量 ≥1），实测 " + (s3.wakes.ipc - s2.wakes.ipc));

  /* 按实例独立：另一实例前台出帧，本实例 wakes 不动（禁止全局单例） */
  const c2 = createFrostRinkHiddenCase({ scene: "fishing" });
  assert.ok(c2.freezeToSteady(10), "实例 B 也冻结到稳态（帧链在跑）");
  c2.pumpFrames(160);
  const s4 = c.snapshot();
  assert.ok(s4.wakes.fired === s3.wakes.fired, "实例 B 活动不得污染实例 A 的 wakes（禁全局单例）");
  assert.ok(c2.snapshot().wakes.fired > 0, "实例 B 自身 wakes 真实累计");
  c.inst.dispose();
  c2.inst.dispose();
});

test("恢复同步后真实 refocus（blur→focus 周期）照常醒一次：恢复合并不吞后续焦点同步", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey" });
  assert.ok(c.freezeToSteady(10), "冻结稳态");
  c.goToHidden();
  c.goToVisible();
  c.dom.win.dispatchEvent({ type: "focus" });  /* 恢复双事件的第二事件：吞掉 */
  const s0 = c.snapshot();
  assert.ok(s0.wakes.layout >= 1, "恢复同步已做一次");
  c.dom.win.dispatchEvent({ type: "blur" });
  c.dom.win.dispatchEvent({ type: "focus" });  /* 真实重聚焦：必须照常同步 */
  const s1 = c.snapshot();
  assert.ok(s1.wakes.layout - s0.wakes.layout === 1, "重聚焦醒一次（layout 增量 1），实测 " + (s1.wakes.layout - s0.wakes.layout));
  assert.ok(s1.frozen === true, "重聚焦同步不解冻");
  c.inst.dispose();
});

test("wakes.ipc 口径（三包统一，W2 裁定）：post 抛错的出站尝试也计入 ipc——桥死一拍不少计（A10 P2-F3）", () => {
  const c = createFrostRinkHiddenCase({ scene: "hockey" });
  assert.ok(c.freezeToSteady(10), "冻结稳态（出站链路真实活跃）");
  const s0 = c.snapshot();
  /* 桥死一拍：下一次 post 抛错（只抛一次，随后的 degraded 回执照常入账） */
  const origPush = c.posted.push;
  c.posted.push = function () { c.posted.push = origPush; throw new Error("bridge dead"); };
  c.inst.handle(c.msg("hello", { hostApi: 1 }));   /* hello → send("ready")：这一次 post 必抛 */
  const s1 = c.snapshot();
  const delta = s1.wakes.ipc - s0.wakes.ipc;
  assert.ok(delta >= 1, "post 抛错的出站尝试也必须计入 ipc（口径＝出站尝试次数含失败；「成功才计」旧口径实测增量 " + delta + "）");
  assert.ok(c.posted.filter((m) => m.type === "ready").length === 1,
    "失败的尝试不得伪计入已送达（ready 送达仍只夹具建实例时 1 封），实测 " + c.posted.filter((m) => m.type === "ready").length);
  c.inst.dispose();
});

test("idle 陈旧唤醒换代令牌对账（IF-R2.0 §5）：跨隐藏周期的旧代 idle 定时器到点不得触发场景同步（A10 P2-F4）", () => {
  /* 夹具内存补丁剥离第一层守卫（pauseForHidden 不清 idleTimer、scheduleIdleCheck 不 clear-first），
   * 让换代前的旧代 idle 定时器存活到恢复之后——换代令牌（epochAtArm === hiddenEpoch）成为唯一防线。
   * 生产文件零改动；无补丁时两层守卫行为等价（A10 P2-F4 判读），此用例把注释宣称的令牌语义钉成可测契约。 */
  const DROP_CLEAR_ON_PAUSE = ["    stopLoop();\n    clearIdleTimer();\n    disarmScanTimers();", "    stopLoop();\n    disarmScanTimers();"];
  const DROP_CLEAR_ON_ARM = ["  function scheduleIdleCheck(delayMs) {\n    clearIdleTimer();", "  function scheduleIdleCheck(delayMs) {\n    /* 变异：clear-first 撤销 */"];
  const c = createFrostRinkHiddenCase({ scene: "hockey", settings: { idleSeconds: 10 }, patches: [DROP_CLEAR_ON_PAUSE, DROP_CLEAR_ON_ARM] });
  assert.ok(c.diag().frozen === false, "waiting 态（idle 定时器挂账中）");

  c.clock.advanceTime(3000);
  c.goToHidden();            /* 旧代 idle 定时器（epoch 0）存活＝变异前提 */
  c.clock.advanceTime(2200);
  c.goToVisible();           /* 恢复链：epoch 0→2，重挂新代 idle 定时器（同一 deadline 10000） */
  const r0 = c.snapshot();
  assert.ok(r0.pendingTimers === 3, "前提：恢复后挂账＝5s 轮询 1＋新代 idle 1＋旧代 idle 1＝3，实测 " + r0.pendingTimers);

  const s0 = c.snapshot();
  c.clock.advanceTime(4800); /* 恰到原 deadline：旧代 T1 与新代 T2 同刻到期（轮询下拍 10200 未到） */
  const s1 = c.snapshot();
  assert.ok(s1.wakes.layout - s0.wakes.layout === 1,
    "恰一次同步：旧代唤醒必须被换代令牌对账丢弃，只有新代定时器执行同步，实测 " + (s1.wakes.layout - s0.wakes.layout));
  assert.ok(s1.frozen === true, "结冰链恰好启动一次");
  const stats = c.posted.filter((m) => m.type === "stats" && m.delta && m.delta.freezeCount === 1);
  assert.ok(stats.length === 1, "freezeCount 恰一条（无重复冻结链），实测 " + stats.length);
  c.inst.dispose();
});
