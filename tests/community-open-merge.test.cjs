'use strict';
/* T021 限制重复打开（tasks/T021.md、specs/community-bridge-contract.md §3.4/§3.5/§3.6、BRIDGE.md 打开链）：
 * 按窗口合并在途请求（500ms 合并窗）、防单文件覆盖（按 requestId 在途记录）、慢请求等待提示（1.5s）、
 * 等待上限（18s「未确认」＋手动重试）、迟到回执只计数不驱动 UI、无自动重发。
 * 必须举证（卡面）：模拟 10 秒兜底、15 秒过期、迟到回执、双窗竞争、无自动重发——全部假时钟，零真实 sleep。
 * 手法照 tests/community-settings-entry.test.cjs：VM 切片＋桩记录调用序＋可手拨假时钟；
 * 另含 00 分片回执 seam 的全链切片（pluginRequest→回调表→__zusagePluginResult→done），
 * 验证「accepted 保留回调、终态删除」与既有动作「一次回执即注销」逐字不变。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const SHARD00 = readOverlayPart('00-boot-state-i18n.js');
const SHARD09 = readOverlayPart('09-instance-settings-and-notes.js');
const SHARD12 = readOverlayPart('12-instance-mount-and-boot.js');
/* 00 分片回执 seam 全段：请求队列初始化 → pluginRequestSeq/回调表 → zuRequestSignal → pluginRequest →
 * requestHostAction → forgetPluginRequest → __zusagePluginResult（跨代 prevRequests 回捞循环对空队列天然跳过） */
const SEAM = sliceOverlay('  window.__zusagePluginRequests = [];', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
/* 切片上游的 `var prevRequests`（跨代取消回捞）不在回执链上：照 overlay-settings 的切片拼接先例补声明 */
const SEAM_SRC = 'var prevRequests = null;\n' + SEAM;
const CM_BLOCK = sliceOverlay('    /* ==================== T017 社区讨论打开入口', '    function cleanupMpModal() {', { file: 'src/overlay/09-instance-settings-and-notes.js' });

/* ---- 假时钟：可手拨、按到期时刻排序触发、记录 unref 次数（零真实 sleep） ---- */
function makeClock() {
  const pending = new Map();
  let now = 0;
  let seq = 0;
  function setTimeout(fn, ms) {
    const id = ++seq;
    const entry = { fn, at: now + (typeof ms === 'number' ? ms : 0), unrefCalls: 0 };
    pending.set(id, entry);
    return { id, unref: function () { entry.unrefCalls++; } };
  }
  function clearTimeout(h) { if (h && h.id != null) pending.delete(h.id); }
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let best = null;
      for (const t of pending.values()) {
        if (t.at <= target && (best === null || t.at < best.at)) best = t;
      }
      if (best === null) break;
      let bestId = null;
      for (const [id, t] of pending.entries()) if (t === best) bestId = id;
      pending.delete(bestId);
      if (best.at > now) now = best.at;
      best.fn();
    }
    now = target;
  }
  function unrefCalls() {
    let n = 0;
    for (const t of pending.values()) n += t.unrefCalls;
    return n;
  }
  return { setTimeout, clearTimeout, advance, now: () => now, size: () => pending.size, unrefCalls };
}

/* ---- 最小 DOM 桩：body 直挂提示条；focus 间谍供「迟到回执不抢焦点」断言 ---- */
function makeDom() {
  const created = [];
  let focusTotal = 0;
  const makeEl = function (tag) {
    const el = {
      tagName: tag, className: '', textContent: '', type: '', style: {}, children: [], listeners: {}, parentNode: null, focusCalls: 0,
      appendChild: function (c) { el.children.push(c); c.parentNode = el; return c; },
      removeChild: function (c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c; },
      addEventListener: function (type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
      setAttribute: function () {}, getAttribute: function () { return null; },
      focus: function () { el.focusCalls++; focusTotal++; },
      remove: function () { if (el.parentNode) el.parentNode.removeChild(el); },
    };
    created.push(el);
    return el;
  };
  const body = makeEl('body');
  return { doc: { createElement: makeEl, body: body }, body: body, created: created, focusTotal: () => focusTotal };
}

function hintBarOf(dom) { return dom.body.children[0] || null; }
function hintTextOf(dom) { const bar = hintBarOf(dom); return bar && bar.children[0] ? bar.children[0].textContent : ''; }
function btnOf(dom, i) { const bar = hintBarOf(dom); return bar && bar.children[i] ? bar.children[i] : null; }

/* ---- 09 分片切片夹具：桥打桩（自增 requestId）、假时钟、假 Date、回调表可选注入 ---- */
function fixture(opts) {
  opts = opts || {};
  const calls = [];
  const clock = makeClock();
  const dom = makeDom();
  const dones = [];
  const cbTable = opts.cbTable || {};
  let ridSeq = 0;
  const context = {
    state: { lang: opts.lang || 'zh' },
    document: dom.doc,
    Date: { now: function () { return clock.now(); } },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    closeSettings: function (rf) { calls.push(['closeSettings', rf]); },
    requestHostAction: function (feature, action, args, done) {
      calls.push(['requestHostAction', feature, action, args, done]);
      dones.push(done);
      if (opts.syncUnsupported) { done({ ok: false, kind: 'unsupported' }); return ''; }   // 模拟壳门控同步拒绝
      return 'cm-req-' + (++ridSeq);
    },
    openHelpUrl: function (u) { calls.push(['openHelpUrl', u]); },
    pluginRequestCallbacks: cbTable,
    forgetPluginRequest: function (id) { if (id) delete cbTable[id]; },   // 与 00 分片同款语义（测试只建模一张表）
  };
  context.L = function (zh, en) { return context.state.lang === 'en' ? en : zh; };
  if (opts.drop) for (const key of opts.drop) delete context[key];
  vm.runInNewContext(CM_BLOCK, context);
  return {
    context: context, calls: calls, clock: clock, dom: dom, dones: dones, cbTable: cbTable,
    reqCount: function () { return calls.filter(function (c) { return c[0] === 'requestHostAction'; }).length; },
    doneOf: function (n) { return dones[typeof n === 'number' ? n : dones.length - 1]; },
    ridOf: function (n) { const r = calls.filter(function (c) { return c[0] === 'requestHostAction'; })[n || 0]; return r ? 'cm-req-' + ((n || 0) + 1) : null; },
  };
}

function click(f) {
  f.context.openCommunity({
    target: { closest: function () { return {}; } },
    preventDefault: function () { f.calls.push(['preventDefault']); },
  });
}

/* ---- 00 分片 seam 全链夹具：真 pluginRequest/requestHostAction/回调表/__zusagePluginResult ---- */
function seamFixture(opts) {
  opts = opts || {};
  const calls = [];
  const clock = makeClock();
  const dom = makeDom();
  const context = {
    MY_GEN: opts.gen || 3,
    mobileMode: false,
    FATAL: {},
    zuFeatureEnabled: function () { return true; },
    document: dom.doc,
    Date: { now: function () { return clock.now(); } },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    closeSettings: function (rf) { calls.push(['closeSettings', rf]); },
    openHelpUrl: function (u) { calls.push(['openHelpUrl', u]); },
  };
  context.L = function (zh, en) { return opts.lang === 'en' ? en : zh; };
  context.window = context;
  vm.runInNewContext(SEAM_SRC + '\n' + CM_BLOCK, context);
  return {
    context: context, calls: calls, clock: clock, dom: dom,
    reqCount: function () { return context.window.__zusagePluginRequests.length; },   // 真队列长度＝真实发出请求数
    lastRid: function () { const q = context.window.__zusagePluginRequests; return q.length ? q[q.length - 1].requestId : null; },
    deliver: function (result) { context.window.__zusagePluginResult(result); },
  };
}

function firePointerdown(btn) {
  btn.listeners.pointerdown[0]({ stopPropagation: function () {}, preventDefault: function () {} });
}

/* ==================== 500ms 合并窗（契约 §3.6，自第一次点击起算） ==================== */

test('T021 合并窗: 两次点击间隔 300ms → requestHostAction 恰一次（在途复用不重发），closeSettings 每次点击仍执行', () => {
  const f = fixture();
  click(f);
  f.clock.advance(300);
  click(f);
  assert.ok(f.reqCount() === 1, '合并窗内第二次点击不重发请求，实际: ' + f.reqCount());
  assert.ok(f.calls.filter(function (c) { return c[0] === 'closeSettings'; }).length === 2, '每次点击都先 closeSettings(false)');
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, '合并后的在途正常到终态');
});

test('T021 合并窗: 两次点击间隔 600ms → 恰两次请求；旧记录作废，旧回执（含 superseded）静默不驱动 UI', () => {
  const f = fixture();
  click(f);
  f.clock.advance(600);
  click(f);
  assert.ok(f.reqCount() === 2, '合并窗外第二次点击发新请求，实际: ' + f.reqCount());
  f.doneOf(0)({ id: 'cm-req-1', ok: false, error: 'superseded' });   // 旧请求的归并终态
  assert.ok(f.dom.body.children.length === 0, '旧请求的 superseded 静默（不是用户可见错误，§3.5）');
  assert.ok(f.context.zuCmtyLateCount === 1, '作废记录的回执只进实例计数器，实际: ' + f.context.zuCmtyLateCount);
  f.doneOf(1)({ id: 'cm-req-2', ok: true, phase: 'accepted' });
  f.doneOf(1)({ id: 'cm-req-2', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, '新请求照常成功');
  assert.ok(f.clock.size() === 0, '无残留定时器');
});

test('T021 合并窗边界: 499ms 仍合并、500ms 整点即窗外（< 500ms 为窗内），旧记录在窗外重发时作废', () => {
  const f = fixture();
  click(f);
  f.clock.advance(499);
  click(f);
  assert.ok(f.reqCount() === 1, '499ms 命中合并窗');
  f.clock.advance(1);
  click(f);
  assert.ok(f.reqCount() === 2, '500ms 整点不在窗内（起算自第一次点击）');
  assert.ok(f.clock.size() === 2, '只有新记录的两只一次性定时器（旧的已作废清理）');
});

test('T021 合并窗: 旧记录作废后旧 id 的一切回执不再驱动 UI，新记录互不影响', () => {
  const f = fixture();
  click(f);
  f.clock.advance(600);
  click(f);
  f.doneOf(0)({ id: 'cm-req-1', ok: true, phase: 'opened' });   // 旧请求迟到成功
  assert.ok(f.dom.body.children.length === 0, '旧请求迟到 opened 不显示任何提示');
  f.doneOf(0)({ id: 'cm-req-1', ok: false, error: 'timeout' });   // 旧请求迟到错误
  assert.ok(f.dom.body.children.length === 0, '旧请求迟到 error 不误报');
  assert.ok(f.context.zuCmtyLateCount === 2, '两条旧回执都只计数，实际: ' + f.context.zuCmtyLateCount);
});

/* ==================== 1.5s 等待提示（§3.6） ==================== */

test('T021 等待提示: 1500ms 前无提示节点；到点出现「正在打开社区讨论…」纯文案（无按钮、不自动隐藏），终态到达即收起', () => {
  const f = fixture();
  click(f);
  f.clock.advance(1499);
  assert.ok(f.dom.body.children.length === 0, '1500ms 前无提示节点');
  f.clock.advance(1);
  assert.ok(f.dom.body.children.length === 1, '1.5s 到点出现等待提示条');
  assert.ok(hintTextOf(f.dom).indexOf('正在打开社区讨论') >= 0, '文案为「正在打开社区讨论…」，实际: ' + hintTextOf(f.dom));
  const bar = hintBarOf(f.dom);
  assert.ok(bar.children.length === 1, '等待提示非错误样式：纯文案无按钮，实际子节点: ' + bar.children.length);
  assert.ok(f.clock.size() === 1, '等待提示不挂自动隐藏定时器（只剩 18s 上限一只）');
  f.clock.advance(6000);
  assert.ok(f.dom.body.children.length === 1, '等待提示不随 6s 自动隐藏（只有终态或上限才收）');
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, '终态到达即收起等待提示');
  assert.ok(f.clock.size() === 0, '终态清零全部定时器');
});

test('T021 等待提示: accepted（受理在途）不收等待提示，opened 才收（accepted≠成功，§3.1）', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'accepted' });
  f.clock.advance(1500);
  assert.ok(f.dom.body.children.length === 1, 'accepted 后 1.5s 仍无终态 → 等待提示照常出现');
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, 'opened（非 accepted）才收起等待提示');
});

/* ==================== 18s 上限（§3.6）与注销 ==================== */

test('T021 上限: 18000ms 到点出现「未确认＋重试」按钮；17999ms 到达的 opened 仍算成功（不出现未确认）', () => {
  const f = fixture();
  click(f);
  f.clock.advance(17999);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  f.clock.advance(2);
  assert.ok(f.dom.body.children.length === 0, '17999ms 到达的 opened 按成功静默收起（上限定时器已被终态清掉）');
  assert.ok(f.clock.size() === 0, '无残留定时器');

  const g = fixture();
  click(g);
  g.clock.advance(18000);
  assert.ok(hintTextOf(g.dom).indexOf('未确认') >= 0, '18s 到点提示「未确认」，实际: ' + hintTextOf(g.dom));
  const retry = btnOf(g.dom, 2);
  assert.ok(retry && retry.textContent === '重试', '带手动「重试」按钮（text/GitHub 之后），实际: ' + (retry && retry.textContent));
  assert.ok(btnOf(g.dom, 1) && btnOf(g.dom, 1).textContent === '访问原帖', '仍带「访问原帖」选项');
  assert.ok(g.context.zuCmtyInFlight === null, '上限到点在途记录注销');
});

test('T021 上限注销: 上限后同 id 回执被忽略且迟到计数 +1（seam 全链：回调表条目已换迟到汇），不抢焦点、不重发', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  f.clock.advance(18000);
  assert.ok(hintTextOf(f.dom).indexOf('未确认') >= 0, '上限提示在场');
  const focusBefore = f.dom.focusTotal();
  const reqBefore = f.reqCount();
  const barTextBefore = hintTextOf(f.dom);
  f.deliver({ id: rid, ok: true, phase: 'opened' });   // 迟到的成功回执
  assert.ok(f.context.zuCmtyLateCount === 1, '迟到 opened 计数 +1，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(f.dom.focusTotal() === focusBefore, '迟到回执不抢焦点（零 focus 调用）');
  assert.ok(f.reqCount() === reqBefore, '迟到回执不触发重发');
  assert.ok(hintTextOf(f.dom) === barTextBefore, '迟到回执不改动未确认提示');
  f.deliver({ id: rid, ok: false, error: 'timeout' });   // 迟到的错误回执同样只计数
  assert.ok(f.context.zuCmtyLateCount === 2, '迟到 error 也只计数，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(f.dom.body.children.length === 1, '不新增节点、不误报');
});

/* ==================== 模拟 10 秒兜底（扩展轮询拍）与 15 秒过期 ==================== */

test('T021 10s 兜底: accepted 后 10.4s 才到 opened（扩展轮询拍兜底）→ 仍按成功静默收起，不误报', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  f.deliver({ id: rid, ok: true, phase: 'accepted' });
  f.clock.advance(10400);
  assert.ok(f.dom.body.children.length === 1, '慢请求期间等待提示在场（1.5s 起）');
  f.deliver({ id: rid, ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, '10.4s 的 opened 仍按成功收起');
  assert.ok(f.context.zuCmtyLateCount === 0, '在途回执不进迟到计数，实际: ' + f.context.zuCmtyLateCount);
  f.clock.advance(18000);
  assert.ok(f.dom.body.children.length === 0, '上限定时器已被终态清掉，不再出现未确认提示');
});

test('T021 15s 过期: 主进程 12s 等待回 {ok:false,error:"timeout"} → 按错误终态处理，带「重试」按钮（请求 15s 有效期由主进程兜底）', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  f.deliver({ id: rid, ok: true, phase: 'accepted' });
  f.clock.advance(12000);
  f.deliver({ id: rid, ok: false, error: 'timeout' });
  assert.ok(hintTextOf(f.dom) === '打开社区未成功（timeout），可重试。', 'timeout 按错误终态映射，实际: ' + hintTextOf(f.dom));
  assert.ok(btnOf(f.dom, 2) && btnOf(f.dom, 2).textContent === '重试', 'timeout 属可重试类，带「重试」按钮');
  assert.ok(f.clock.size() === 1, '只剩错误提示的 6s 自动隐藏定时器（在途两只已清）');
  f.clock.advance(18000);
  assert.ok(f.dom.body.children.length === 0, '错误提示自动隐藏后不再出现未确认（上限定时器已清）');
});

test('T021 15s 过期: 主进程回执根本收不到 → 18s 上限兜底结束等待并提示未确认（无自动重发）', () => {
  const f = seamFixture();
  f.context.openCommunity();
  f.clock.advance(15000);   // 扩展按 ttlMs 丢弃请求、主进程等不到 ACK 的最坏路径：Overlay 收不到任何回执
  assert.ok(f.dom.body.children.length === 1 && hintTextOf(f.dom).indexOf('正在打开') >= 0, '15s 时仍在等待（未超上限）');
  f.clock.advance(3000);
  assert.ok(hintTextOf(f.dom).indexOf('未确认') >= 0, '18s 上限到点提示未确认');
  assert.ok(f.reqCount() === 1, '全程零自动重发');
});

/* ==================== 迟到回执（终态后） ==================== */

test('T021 迟到回执: 终态成功后再来 opened／error → 不驱动 UI、不抢焦点、不重发、计数 +1', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  const focusBefore = f.dom.focusTotal();
  const reqBefore = f.reqCount();
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'open_failed' });
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'accepted' });
  assert.ok(f.context.zuCmtyLateCount === 3, '三条迟到回执各计数一次，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(f.dom.body.children.length === 0, '终态后迟到回执零 UI');
  assert.ok(f.dom.focusTotal() === focusBefore, '零 focus 调用（不抢焦点）');
  assert.ok(f.reqCount() === reqBefore, '零自动重发');
  assert.ok(f.clock.size() === 0, '零残留定时器');
});

test('T021 迟到回执: 错误终态提示期间再来的回执同样只计数，不改动已有提示、不新增节点', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'timeout' });
  const textBefore = hintTextOf(f.dom);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(hintTextOf(f.dom) === textBefore, '迟到 opened 不把错误提示翻成别的状态');
  assert.ok(f.dom.body.children.length === 1, '不新增节点');
  assert.ok(f.context.zuCmtyLateCount === 1, '计数 +1，实际: ' + f.context.zuCmtyLateCount);
});

/* ==================== 双窗竞争（契约 §7 例 4 的 Overlay 侧） ==================== */

test('T021 双窗竞争: 两个实例（不同 MY_GEN）各自在途互不影响；A 窗回执送进 B 窗 seam → B 静默忽略、零 UI、零重发', () => {
  const a = seamFixture({ gen: 3 });
  const b = seamFixture({ gen: 7 });
  a.context.openCommunity();
  b.context.openCommunity();
  const ridA = a.lastRid();
  const ridB = b.lastRid();
  assert.ok(ridA !== ridB, '两窗 requestId 不同（gen 段不同）');
  b.deliver({ id: ridA, ok: true, phase: 'opened' });   // A 的回执误入 B 窗：seam 无此 id 的回调 → 整条丢弃
  assert.ok(b.context.zuCmtyLateCount === 0, 'seam 层直接丢弃（到不了实例处理器），实际: ' + b.context.zuCmtyLateCount);
  assert.ok(b.dom.body.children.length === 0, 'B 不因他窗回执驱动 UI');
  assert.ok(b.reqCount() === 1, 'B 不因他窗回执重发');
  b.deliver({ id: ridB, ok: true, phase: 'accepted' });
  b.deliver({ id: ridB, ok: true, phase: 'opened' });
  assert.ok(b.dom.body.children.length === 0, 'B 自己的回执照常处理');
  assert.ok(b.context.zuCmtyLateCount === 0, 'B 的在途回执不进迟到计数');
  a.deliver({ id: ridA, ok: true, phase: 'accepted' });
  a.deliver({ id: ridA, ok: true, phase: 'opened' });
  assert.ok(a.context.zuCmtyLateCount === 0, 'A 不受 B 窗事件影响');
  assert.ok(a.dom.body.children.length === 0, 'A 正常成功静默');
});

test('T021 双窗竞争: 他窗回执若抵达处理器（直调 done 面）→ 与未匹配 id 同规：只计数、零 UI', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'other-window-req', ok: true, phase: 'opened' });
  assert.ok(f.context.zuCmtyLateCount === 1, '非本窗在途的 id 只计数，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(f.dom.body.children.length === 0, '零 UI');
  assert.ok(f.clock.size() === 2, '本窗在途不受影响');
});

/* ==================== 无自动重发（卡面硬要求） ==================== */

test('T021 无自动重发: timeout／superseded／未确认之后不点击时请求数不再增加；点「重试」才 +1（同 openCommunity 路径）', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'timeout' });
  assert.ok(f.reqCount() === 1, '错误终态后不自动重发');
  firePointerdown(btnOf(f.dom, 2));   // 用户点「重试」（提示条 6s 自动隐藏前）
  assert.ok(f.reqCount() === 2, '点重试恰好 +1');
  assert.ok(f.dom.body.children.length === 0, '重发即清旧错误提示条');
  assert.ok(f.clock.size() === 2, '重发后是新在途的两只一次性定时器');
  f.clock.advance(30000);
  assert.ok(f.reqCount() === 2, '重试后继续等待仍零自动重发');

  const g = fixture();
  click(g);
  g.clock.advance(600);
  click(g);   // 窗外重发：旧记录作废（superseded 路径）
  assert.ok(g.reqCount() === 2, '窗外重发两次请求');
  g.clock.advance(30000);
  assert.ok(g.reqCount() === 2, 'superseded／作废后零自动重发');

  const h = fixture();
  click(h);
  h.clock.advance(18000);   // 未确认上限路径
  assert.ok(h.reqCount() === 1, '上限到点零自动重发');
  firePointerdown(btnOf(h.dom, 2));
  assert.ok(h.reqCount() === 2, '未确认后的重试同样只在用户点击时 +1');
  h.clock.advance(30000);
  assert.ok(h.reqCount() === 2, '未确认重试后继续等待仍零自动重发');

  const k = fixture();
  click(k);
  k.doneOf()({ id: 'cm-req-1', ok: false, error: 'timeout' });
  k.clock.advance(6000);   // 不重试：错误提示 6s 自动隐藏，之后更不会自行重发
  assert.ok(k.dom.body.children.length === 0, '错误提示到点自动隐藏');
  k.clock.advance(30000);
  assert.ok(k.reqCount() === 1, '提示消失后长时间静置仍零自动重发');
});

test('T021 无自动重发: 重试按钮走 openCommunity 同一路径（closeSettings 先行、同字面请求），键盘 Enter 等价', () => {
  const f = fixture();
  click(f);
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'timeout' });
  const before = f.calls.length;
  const retry = btnOf(f.dom, 2);
  retry.listeners.keydown[0]({ key: 'Enter', preventDefault: function () {} });
  const recent = f.calls.slice(before);
  assert.ok(recent.some(function (c) { return c[0] === 'closeSettings' && c[1] === false; }), '重试同样先 closeSettings(false)');
  const req = recent.filter(function (c) { return c[0] === 'requestHostAction'; });
  assert.ok(req.length === 1 && req[0][1] === 'nativeContext' && req[0][2] === 'open-ext-view' &&
    req[0][3].viewId === 'community', '重试请求字面与首次点击完全一致');
});

/* ==================== 回执通道（00 分片 seam，契约 §3.4） ==================== */

test('T021 seam: accepted 保留回调（二次投递可送达）、终态删除；回调表随终态清空', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  assert.ok(f.context.pluginRequestCallbacks[rid], '请求发出后回调在表');
  f.deliver({ id: rid, ok: true, phase: 'accepted' });
  assert.ok(f.context.pluginRequestCallbacks[rid], 'accepted（受理在途）保留回调等终态');
  f.clock.advance(2000);   // 等待提示在场，证明第二段投递有真实 UI 链路可走
  assert.ok(hintTextOf(f.dom).indexOf('正在打开') >= 0, 'accepted 后 1.5s 等待提示出现');
  f.deliver({ id: rid, ok: true, phase: 'opened' });
  assert.ok(!f.context.pluginRequestCallbacks[rid], '终态删除回调（seam 自清）');
  assert.ok(f.dom.body.children.length === 0, '第二段终态送达并收起等待提示');
});

test('T021 seam: 非 open-ext-view 既有动作仍是「一次回执即注销」（不带 phase 的回执行为逐字不变）', () => {
  const f = seamFixture();
  const seen = [];
  f.context.pluginRequest('need-full-snapshot', null, function (res) { seen.push(res); });
  const rid = f.context.window.__zusagePluginRequests[0].requestId;
  f.deliver({ id: rid, ok: true });
  f.deliver({ id: rid, ok: true });
  assert.ok(seen.length === 1, '不带 phase 的回执一次送达即注销（第二次找不到回调被丢弃），实际: ' + seen.length);
  f.context.pluginRequest('need-full-snapshot', null, function (res) { seen.push(res); });
  const rid2 = f.context.window.__zusagePluginRequests[1].requestId;
  f.deliver({ id: rid2, ok: true, phase: 'accepted' });
  f.deliver({ id: rid2, ok: true, phase: 'opened' });
  assert.ok(seen.length === 3, '保留规则按回执形状判定、与动作无关：accepted 保留、终态送达');
  assert.ok(!f.context.pluginRequestCallbacks[rid2] && !f.context.pluginRequestCallbacks[rid], '终态后两表无残留');
});

test('T021 seam: 旧主进程单回执 ok:true（无 phase）即终态——静默收起等待 UI 并清定时器；其后回执被 seam 丢弃（保留至终态为止）', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  f.deliver({ id: rid, ok: true });
  assert.ok(f.dom.body.children.length === 0, '无 phase 的 ok:true 按终态成功静默');
  assert.ok(f.clock.size() === 0, '在途定时器随终态清零');
  assert.ok(!f.context.pluginRequestCallbacks[rid], '终态即注销（seam 自清，契约 §3.4「保留至终态」）');
  f.deliver({ id: rid, ok: false, error: 'timeout' });
  assert.ok(f.context.zuCmtyLateCount === 0, '终态后的重复投递在 seam 层丢弃（不到处理器）');
  assert.ok(f.dom.body.children.length === 0, '零误报零 UI');
});

test('T021 seam: 匹配在途的 superseded 终态静默（防御路径：§3.4 归并语义），记录注销、零 UI', () => {
  const f = seamFixture();
  f.context.openCommunity();
  const rid = f.lastRid();
  f.deliver({ id: rid, ok: true, phase: 'accepted' });
  f.deliver({ id: rid, ok: false, error: 'superseded' });
  assert.ok(f.dom.body.children.length === 0, 'superseded 不是用户可见错误');
  assert.ok(f.context.zuCmtyInFlight === null, '记录注销');
  assert.ok(f.clock.size() === 0, '定时器清零');
  assert.ok(f.context.zuCmtyLateCount === 0, '匹配在途的终态不算迟到');
});

/* ==================== dispose 接线（12 分片） ==================== */

test('T021 dispose: 实例 dispose 后提示节点被摘、定时器清零、在途回调注销、后续回执只计数', () => {
  const f = fixture();
  click(f);
  const rid = f.ridOf(0);
  assert.ok(f.clock.size() === 2, 'dispose 前两只在途定时器在场（等待提示＋上限）');
  f.clock.advance(2000);
  assert.ok(f.dom.body.children.length === 1, 'dispose 前等待提示在场');
  assert.ok(f.clock.size() === 1, '等待提示定时器已自清，只剩上限一只');
  f.context.zuCommunityOpenDispose();
  assert.ok(f.dom.body.children.length === 0, 'dispose 摘走提示节点');
  assert.ok(f.clock.size() === 0, 'dispose 清零全部定时器');
  assert.ok(f.context.zuCmtyInFlight === null, '在途记录清空');
  assert.ok(!f.cbTable[rid], '在途回调已从回调表注销');
  f.doneOf()({ id: rid, ok: true, phase: 'opened' });
  assert.ok(f.context.zuCmtyLateCount === 1, 'dispose 后的回执只计数，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(f.dom.body.children.length === 0, 'dispose 后回执零 UI');
});

test('T021 dispose: 上限迟到汇的残留条目随 dispose 兜底清理（两表无泄漏）', () => {
  const f = fixture();
  click(f);
  const rid = f.ridOf(0);
  f.clock.advance(18000);
  assert.ok(typeof f.cbTable[rid] === 'function', '上限到点原回调已换迟到汇（原 done 失效）');
  f.cbTable[rid]({ id: rid, ok: true });
  assert.ok(f.context.zuCmtyLateCount === 1, '汇只计数不驱动 UI');
  f.context.zuCommunityOpenDispose();
  assert.ok(!f.cbTable[rid], '始终未等到迟到终态的汇条目由 dispose 摘除');
});

test('T021 dispose 静态守卫: 12 分片 dispose() 以 typeof 守卫接线 zuCommunityOpenDispose（与 zuAhSettingsDispose 同款）', () => {
  const i = SHARD12.indexOf('function dispose() {');
  assert.ok(i >= 0, '12 分片 dispose() 存在');
  const body = SHARD12.slice(i, SHARD12.indexOf('restoreModelPuller()', i));
  assert.ok(body.includes('if (typeof zuCommunityOpenDispose === "function") zuCommunityOpenDispose();'),
    'dispose() 内有社区打开清理接线（typeof 守卫）');
  assert.ok(body.indexOf('zuCommunityOpenDispose') > body.indexOf('zuAhSettingsDispose'), '接线紧跟既有设置清理同段');
});

/* ==================== 静态守卫（本任务不改的字面与禁区） ==================== */

test('T021 静态守卫: requestHostAction 字面不变、恰一处；无周期定时器；无 eval/new Function；无中文文本匹配宿主导航', () => {
  /* T073：请求字面升级为 issue 三元负载——不带 issue 的形状 { viewId: "community" } 仍在同一字面里逐字保留。 */
  const reqLiteral = 'requestHostAction("nativeContext", "open-ext-view", issue ? { viewId: "community", issue: issue } : { viewId: "community" }, zuCommunityOpenResult)';
  assert.ok((SHARD09.match(new RegExp(reqLiteral.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 1,
    '09 分片内请求字面恰一处');
  assert.ok((SHARD09.match(/function openCommunity\(opts\)/g) || []).length === 1, 'openCommunity(opts) 恰一处');
  assert.ok(CM_BLOCK.includes('closeSettings(false);'), '入口先 closeSettings(false)');
  assert.ok(!CM_BLOCK.includes('setInterval(') && !SEAM.includes('setInterval('), '零周期定时器（overlay 分片纪律）');
  assert.ok(!CM_BLOCK.includes('eval(') && !CM_BLOCK.includes('new Function'), '无 eval/new Function');
  assert.ok(!/querySelector\([^)]*[\u4e00-\u9fff]/.test(CM_BLOCK) && !/closest\([^)]*[\u4e00-\u9fff]/.test(CM_BLOCK),
    '不以中文文本匹配宿主导航');
  assert.ok(!CM_BLOCK.includes('data-extension-item'), '不触碰宿主导航锚点属性');
  assert.ok((CM_BLOCK.match(/addEventListener\("pointerdown"/g) || []).length === 2, 'GitHub 与重试按钮都 pointerdown 即响应');
  assert.ok(!CM_BLOCK.includes('innerHTML'), '提示条构建零 innerHTML');
});

test('T021 静态守卫: 在途两只定时器与提示条自动隐藏定时器全部 unref；提示条样式仍走 Token（z-modal 层级）', () => {
  const f = fixture();
  click(f);
  assert.ok(f.clock.unrefCalls() === 2, '在途两只一次性定时器都 unref，实际: ' + f.clock.unrefCalls());
  f.clock.advance(1500);
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'timeout' });
  assert.ok(f.dom.body.children.length === 1, '错误提示在场');
  const bar = hintBarOf(f.dom);
  assert.ok(String(bar.style.cssText).includes('var(--zu-ui-z-modal'), '提示条 z-index 走 Token（棘轮形态不回退）');
});

test('T021 门控: 壳门控同步拒绝（空 requestId＋同步 unsupported 回执）不挂在途定时器，回执直呈；requestHostAction 缺席按 unsupported 直呈', () => {
  const f = fixture({ syncUnsupported: true });
  click(f);
  assert.ok(f.dom.body.children.length === 1, '门控拒绝的同步回执直呈 unsupported 提示');
  assert.ok(hintTextOf(f.dom).indexOf('暂不支持在此打开社区') >= 0, '同步回执文案为 unsupported 解释');
  assert.ok(f.clock.size() === 1, '只有该提示的自动隐藏定时器（无在途定时器）');

  const g = fixture({ drop: ['requestHostAction'] });
  click(g);
  assert.ok(g.calls.every(function (c) { return c[0] !== 'requestHostAction'; }), '桥缺席不发请求');
  assert.ok(hintTextOf(g.dom).indexOf('暂不支持在此打开社区') >= 0, '桥缺席按 unsupported 解释');

  const h = fixture({ syncUnsupported: true });
  click(h);
  assert.ok(h.dom.body.children.length === 1, '首次门控拒绝直呈提示');
  h.clock.advance(6000);
  click(h);   // 再次点击：同步回执发生在发请求的过程中（非迟到），仍直呈
  assert.ok(h.dom.body.children.length === 1 && hintTextOf(h.dom).indexOf('暂不支持在此打开社区') >= 0,
    '再次门控拒绝同样直呈提示（不误判迟到）');
  assert.ok(h.context.zuCmtyLateCount === 0, '同步门控回执不进迟到计数');
});

test('T021 双语: 等待与未确认文案随语言切换（communityOpenHint 纯函数保持双语映射）', () => {
  const f = fixture({ lang: 'en' });
  click(f);
  f.clock.advance(1500);
  assert.ok(hintTextOf(f.dom) === 'Opening community discussion…', '英文等待文案，实际: ' + hintTextOf(f.dom));
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'unconfirmed' });
  assert.ok(hintTextOf(f.dom).indexOf("wasn't confirmed in time") >= 0, '英文未确认文案，实际: ' + hintTextOf(f.dom));
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'busy' }).retry === true, 'busy 属可重试枚举');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'open_failed' }).retry === true, 'open_failed 属可重试枚举');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'internal' }).retry === true, 'internal 属可重试枚举');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'host-unavailable' }).retry === true, 'host-unavailable 属可重试枚举');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'not-declared' }).retry === false, '白名单外错误不给重试');
  assert.ok(f.context.communityOpenHint({ ok: false, kind: 'unsupported' }).retry === undefined, 'unsupported 家族不给重试（给 GitHub 选项）');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'superseded' }).text.indexOf('superseded') >= 0, '映射函数本身不含 superseded 特判（静默在终态出口做，此处只是通用错误文案）');
});
