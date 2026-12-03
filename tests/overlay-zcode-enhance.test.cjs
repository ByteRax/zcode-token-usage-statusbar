"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("vm");
const { sliceOverlay } = require("./helpers/overlay-extract.cjs");

/* v582 ZCode 增强·队列卡住自动执行（specs/zcode-enhance-queue-autorun.md）：
 * 分区注册/可见性/开关行为 + zuQueueAutorunTick 触发门与代点动作的切片行为测试。 */

test("ZCode 增强 section sits in basics right after enhance-provider", () => {
  const ctx = {};
  vm.runInNewContext(sliceOverlay("var ZU_SECTIONS = [", "function zuFeatOn"), ctx);
  const ids = ctx.ZU_SECTIONS.map((s) => s.id);
  const at = ids.indexOf("zcode-enhance");
  assert.ok(at > 0, "zcode-enhance 已注册");
  assert.equal(ids[at - 1], "enhance-provider", "紧随提示词增强之后");
  assert.equal(ids[at + 1], "stats", "stats 之前");
  const sec = ctx.ZU_SECTIONS[at];
  assert.equal(sec.group, "basics");
  assert.equal(sec.zh, "ZCode 增强");
  assert.equal(sec.en, "ZCode enhancements");
  assert.ok(sec.icon && sec.icon.indexOf("<svg") === -1, "图标走 ZU_SECTIONS path 串（无 <svg 字面量，UI 棘轮零新指纹）");
});

test("zcode-enhance hides on mobile remote page like resmon/accountHub/mascot", () => {
  const src = sliceOverlay("function zuFeatOn(id) {", "function secHiddenAttr(id) {");
  const hidden = { mobileMode: true, L: (z) => z };
  vm.runInNewContext(src, hidden);
  assert.equal(hidden.zuSectionVisible("zcode-enhance"), false, "mobileMode 下隐藏");
  const shown = { L: (z) => z };
  vm.runInNewContext(src, shown);
  assert.equal(shown.zuSectionVisible("zcode-enhance"), true, "桌面默认可见");
  assert.equal(shown.zuSectionVisible("display"), true);
});

test("section body renders the toggle row before stats", () => {
  const frag = sliceOverlay('data-sec="zcode-enhance"', 'data-sec="stats"');
  assert.ok(frag.indexOf('data-sec="zcode-enhance"') === 0, "切片从本分区起");
  assert.ok(frag.indexOf('data-sec="stats"') === -1, "切片在 stats 分区前结束（端点排除）");
  assert.ok(frag.includes('secHiddenAttr("zcode-enhance")'), "可见性走 secHiddenAttr");
  assert.ok(frag.includes('class="zu-q-autorun"'), "开关行复用 settingRow 的 checkbox");
  assert.ok(frag.includes("L(\"会话结束后自动执行排队问题\""), "中文标题");
  assert.ok(frag.includes("Auto-run stuck queue items"), "英文标题");
});

test("v583 moved rows live in ZCode 增强, not in 通用", () => {
  const moved = [
    'class="zu-task-bg-badge"', 'class="zu-proj-run-spin"', 'class="zu-sess-run-spin"',
    'class="zu-smooth-caret-cfg"', 'class="zu-pico-enable"', 'class="zu-pp-enable"', 'class="zu-cmdk-widen"',
  ];
  const enh = sliceOverlay('data-sec="zcode-enhance"', 'data-sec="stats"');
  for (const cls of moved) assert.ok(enh.includes(cls), cls + " 已迁入 ZCode 增强");
  assert.ok(enh.includes('zu-pico-status-line'), "项目图标状态行随行迁入");
  const general = sliceOverlay('data-sec="general"', 'data-sec="mascot"');
  for (const cls of moved) assert.ok(!general.includes(cls), cls + " 已离开通用区");
  /* 迁入行保留行级 mobileMode 门（远控页不渲染这些行，overlay-settings 有契约）；pp/cmdk 原本无门 */
  assert.ok(enh.includes('mobileMode !== "undefined" && mobileMode ? "" :'), "行级移动端门保留");
  /* pp→cmdk 相对顺序（overlay-cmdk-widen 的 panel 内断言依赖） */
  assert.ok(enh.indexOf('zu-pp-enable') < enh.indexOf('zu-cmdk-widen'), "pp 在 cmdk 之前");
});

test("toggle defaults off; explicit LS '1' turns it on; persist writes both", () => {
  const loadSrc = sliceOverlay('if (ls(LS.qAutorun, "") === "1") state.qAutorun = 1;', "if (ls(LS.smoothCaret");
  const off = { state: {}, LS: { qAutorun: "zusage3.qAutorun" }, ls: () => "" };
  vm.runInNewContext(loadSrc, off);
  assert.equal(off.state.qAutorun, undefined, "缺省关");
  const on = { state: {}, LS: { qAutorun: "zusage3.qAutorun" }, ls: (_k, d) => d };
  vm.runInNewContext(loadSrc, on);
  assert.equal(on.state.qAutorun, undefined, "仅显式 \"1\" 开");
  const on1 = { state: {}, LS: { qAutorun: "zusage3.qAutorun" }, ls: () => "1" };
  vm.runInNewContext(loadSrc, on1);
  assert.equal(on1.state.qAutorun, 1);

  const persistSrc = sliceOverlay('lsSet(LS.qAutorun, state.qAutorun ? "1" : "0");', "lsSet(LS.smoothCaret");
  const writes = [];
  const pCtx = { LS: { qAutorun: "zusage3.qAutorun" }, lsSet: (k, v) => writes.push([k, v]) };
  pCtx.state = { qAutorun: 1 };
  vm.runInNewContext(persistSrc, pCtx);
  pCtx.state = {};
  vm.runInNewContext(persistSrc, pCtx);
  assert.deepEqual(writes, [["zusage3.qAutorun", "1"], ["zusage3.qAutorun", "0"]]);
});

test("settings change handler flips state and persists; backfill mirrors state", () => {
  const handlerSrc = sliceOverlay('if (t2.classList.contains("zu-q-autorun")) {', 'if (t2.classList.contains("zu-task-bg-badge")) {');
  const saved = [];
  const mk = (checked) => ({
    state: {}, persist: () => saved.push(1),
    t2: { checked, classList: { contains: (n) => n === "zu-q-autorun" } },
  });
  const on = mk(true);
  vm.runInNewContext("(function(){" + handlerSrc + "})();", on);
  assert.equal(on.state.qAutorun, 1);
  assert.equal(saved.length, 1);
  const off = mk(false);
  vm.runInNewContext("(function(){" + handlerSrc + "})();", off);
  assert.equal(off.state.qAutorun, 0);

  const backfillSrc = sliceOverlay('var qAutorunBox = panel.querySelector(".zu-q-autorun");', "var smoothCaretBox");
  const box = { checked: false };
  const bCtx = { state: { qAutorun: 1 }, panel: { querySelector: (sel) => (sel === ".zu-q-autorun" ? box : null) } };
  vm.runInNewContext(backfillSrc, bCtx);
  assert.equal(box.checked, true);
  const bCtx2 = { state: {}, panel: { querySelector: () => null } };
  vm.runInNewContext(backfillSrc, bCtx2);   // 无元素不抛
});

/* ---------- zuQueueAutorunTick 行为 ---------- */

const tickSrc = sliceOverlay("/* ---------- v582 ZCode 增强：队列卡住自动执行", "/* v349（issue #342，specs/perf-lag-reduction.md 规则 18b）");

function makeTickCtx(opts = {}) {
  const ctx = { __now: 1000000, __fiber: [], __clicks: [], __clickThrows: opts.clickThrows === true };
  ctx.Date = { now: () => ctx.__now };
  ctx.state = { qAutorun: opts.on === false ? 0 : 1 };
  ctx.FATAL = {};
  ctx.handleSnapshot = () => ctx.__snap;
  ctx.__fiberFn = opts.fiberFn === undefined ? (id) => ctx.__fiber.push(id) : opts.fiberFn;
  ctx.fiberPropFrom = () => ctx.__fiberFn;
  /* v584 触发沿实时复核读 bridge.handle.store.getState()（返回 {snapshot}）；默认与主门同态 */
  ctx.__live = opts.live === undefined ? { control: { phase: "completedSuccess" }, inputRouting: { mode: "startNow" } } : opts.live;
  const btn = { isConnected: true, click() { ctx.__clickAttempts = (ctx.__clickAttempts || 0) + 1; if (ctx.__clickThrows) throw new Error("boom"); ctx.__clicks.push(1); } };
  const head = {
    isConnected: true,
    attrs: {
      "data-queue-item-id": opts.headId || "q1",
      "data-dispatch-state": "queued",
      "data-edit-locked": "false",
      "data-edit-pending": "false",
    },
    getAttribute(n) { return this.attrs[n] === undefined ? null : this.attrs[n]; },
    querySelector() { return btn; },
  };
  const panel = {
    isConnected: true,
    attrs: {
      "data-queue-auto-drain": opts.autoDrain === false ? "false" : "true",
      "data-queue-count": String(opts.count === undefined ? 1 : opts.count),
    },
    getAttribute(n) { return this.attrs[n] === undefined ? null : this.attrs[n]; },
    querySelector(sel) { return sel.indexOf("li[") === 0 ? head : null; },
  };
  const pane = { isConnected: true, querySelector() { return panel; } };
  ctx.composer = {
    isConnected: opts.noPanel ? false : true,
    closest() { return opts.noPane ? null : pane; },
    parentElement: opts.noPane ? { querySelector() { return panel; }, parentElement: null } : null,
  };
  ctx.bridge = { handle: opts.noBridge ? null : { dead: false, store: { getState: () => ({ snapshot: ctx.__live }) } } };
  ctx.__snap = opts.snap === undefined ? { control: { phase: "completedSuccess" }, inputRouting: { mode: "startNow" } } : opts.snap;
  ctx.__head = head;
  ctx.__panel = panel;
  ctx.___set = (k, v) => { head.attrs[k] = v; };
  ctx.___setConnected = (v) => { ctx.composer.isConnected = v; };
  vm.runInNewContext(tickSrc, ctx);
  return ctx;
}
const ADVANCE = 8100;
/* 一次完整的「起表 → 滞留满 → 触发」节拍：条件满足的首拍只起表，推进时间后的下一拍才动作 */
function stuckTick(ctx) {
  ctx.zuQueueAutorunTick();   // 起表（或计时已满足时直接动作）
  ctx.__now += ADVANCE;
  ctx.zuQueueAutorunTick();
}

test("tick: toggle off is a full no-op", () => {
  const ctx = makeTickCtx({ on: false });
  stuckTick(ctx); stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, []);
  assert.deepEqual(ctx.__clicks, []);
});

test("tick: fires via fiber onSendNow after the stuck window, then paces per item", () => {
  const ctx = makeTickCtx();
  ctx.zuQueueAutorunTick();                       // 首拍只起表
  assert.deepEqual(ctx.__fiber, []);
  ctx.__now += 7900;                              // 窗内（M07 下界：滞留未满 8s 不动作）
  ctx.zuQueueAutorunTick();
  assert.deepEqual(ctx.__fiber, []);
  ctx.__now += 300;                               // 越窗（8200 ≥ 8000）
  ctx.zuQueueAutorunTick();                       // 代点队首
  assert.deepEqual(ctx.__fiber, ["q1"]);
  assert.equal(ctx.FATAL.qAutorunFired, 1);
  assert.equal(ctx.FATAL.qAutorunLastId, "q1");
  ctx.__now += 100;                               // 动作后计时清零：队首短暂停留也不连点
  ctx.zuQueueAutorunTick();
  assert.deepEqual(ctx.__fiber, ["q1"]);
  ctx.__head.attrs["data-queue-item-id"] = "q2";  // 宿主消费了 q1，q2 成队首 → 重新计时后再代点
  stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, ["q1", "q2"]);
});

test("tick: never fires a deliberately paused queue (autoDrain=false)", () => {
  const ctx = makeTickCtx({ autoDrain: false });
  stuckTick(ctx); stuckTick(ctx); stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, []);
  assert.deepEqual(ctx.__clicks, []);
});

test("tick: idle gate — running phase, non-startNow routing, missing snapshot or bridge all fail closed", () => {
  for (const snap of [
    { control: { phase: "running" }, inputRouting: { mode: "startNow" } },
    { control: { phase: "prewarming" }, inputRouting: { mode: "startNow" } },
    { control: { phase: "completedSuccess" }, inputRouting: { mode: "enqueue" } },
    { control: { phase: "completedSuccess" }, inputRouting: { mode: "choice" } },
    null,
  ]) {
    const ctx = makeTickCtx({ snap });
    stuckTick(ctx); stuckTick(ctx);
    assert.deepEqual(ctx.__fiber, [], "snap=" + JSON.stringify(snap));
  }
  const ctx = makeTickCtx({ noBridge: true });
  stuckTick(ctx); stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, []);
});

test("tick: head guards — edit locked, edit pending, non-queued dispatch, empty queue, no panel", () => {
  const guardCases = [
    ["data-edit-locked", "true"],
    ["data-edit-pending", "true"],
    ["data-dispatch-state", "reserved"],
  ];
  for (const [k, v] of guardCases) {
    const ctx = makeTickCtx();
    ctx.___set(k, v);
    stuckTick(ctx); stuckTick(ctx);
    assert.deepEqual(ctx.__fiber, [], k + "=" + v);
  }
  const empty = makeTickCtx({ count: 0 });
  stuckTick(empty); stuckTick(empty);
  assert.deepEqual(empty.__fiber, []);
  const gone = makeTickCtx({ noPanel: true });
  stuckTick(gone); stuckTick(gone);
  assert.deepEqual(gone.__fiber, []);
});

test("tick: same head id fires at most twice, fresh id resets the budget", () => {
  const ctx = makeTickCtx();
  stuckTick(ctx);                                  // fire #1 (q1)
  stuckTick(ctx);                                  // fire #2 (q1)
  stuckTick(ctx);                                  // 同 id 第三次：停手
  assert.deepEqual(ctx.__fiber, ["q1", "q1"]);
  ctx.__head.attrs["data-queue-item-id"] = "q9";    // 队首换了：预算重置（计时仍满，立即动作）
  ctx.zuQueueAutorunTick();
  assert.deepEqual(ctx.__fiber, ["q1", "q1", "q9"]);
});

test("tick: DOM click fallback when the fiber prop is unavailable", () => {
  const ctx = makeTickCtx({ fiberFn: null });
  stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, []);
  assert.deepEqual(ctx.__clicks, [1]);
  assert.equal(ctx.FATAL.qAutorunFired, 1);
});

test("tick: pane-less composer finds the panel via bounded ancestor climb", () => {
  const ctx = makeTickCtx({ noPane: true });
  stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, ["q1"]);
});

test("v584: live-snapshot veto at the fire edge prevents preempting a just-started turn", () => {
  const ctx = makeTickCtx();
  ctx.__live = { control: { phase: "running" }, inputRouting: { mode: "startNow" } };   // 缓存已判空闲、实时已开跑
  stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, [], "实时 running 否决触发");
  ctx.__live = { control: { phase: "completedSuccess" }, inputRouting: { mode: "startNow" } };
  stuckTick(ctx);
  assert.deepEqual(ctx.__fiber, ["q1"], "实时回到空闲后照常动作");
});

test("v584: live snapshot shape missing vetoes, live read throw does not amplify", () => {
  const miss = makeTickCtx({ live: null });
  stuckTick(miss); stuckTick(miss);
  assert.deepEqual(miss.__fiber, [], "实时快照形状缺失按否决");
  const throwing = makeTickCtx();
  throwing.bridge.handle.store.getState = () => { throw new Error("x"); };
  stuckTick(throwing);
  assert.deepEqual(throwing.__fiber, ["q1"], "读取本身抛错不放大（主门已放行）");
});

test("v585: live snapshot missing control sub-object vetoes (partial shape fail-closed)", () => {
  const partial = makeTickCtx({ live: { inputRouting: { mode: "startNow" } } });   // control 缺失
  stuckTick(partial); stuckTick(partial);
  assert.deepEqual(partial.__fiber, [], "局部形状缺失同样否决");
});

test("v584: one-tick panel disconnect keeps the per-id attempt budget", () => {
  const ctx = makeTickCtx();
  stuckTick(ctx);                                        // fire #1 (q1)
  ctx.___setConnected(false); ctx.zuQueueAutorunTick();  // React 重渲染断连一拍：只清计时
  ctx.___setConnected(true);
  stuckTick(ctx);                                        // 预算保留 → fire #2
  stuckTick(ctx);                                        // 同 id 第三次：拦
  assert.deepEqual(ctx.__fiber, ["q1", "q1"]);
});

test("v584: double-throw counts as an attempt, capped at two without per-tick retry", () => {
  const ctx = makeTickCtx({ fiberFn: null, clickThrows: true });
  stuckTick(ctx); stuckTick(ctx); stuckTick(ctx);
  assert.deepEqual(ctx.__clicks, []);
  assert.deepEqual(ctx.__fiber, []);
  assert.equal(ctx.__clickAttempts, 2, "尝试次数被封顶在 2（M09：变异体为 3）");
  assert.equal(ctx.FATAL.qAutorunFired, undefined, "未送达不计入 fired 计数");
  assert.ok(String(ctx.FATAL.qAutorunErr || "").indexOf("boom") >= 0, "异常有取证");
});
