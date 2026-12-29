'use strict';
/* tests/community-visibility.test.cjs —— T067 可见性状态机（65-visibility）夹具级收敛与释放。
 * 卡面必须举证：各场景信号的事件日志（真机部分见 evidence/T067-15913c42e546/result.md）；
 * 本文件证夹具级语义：状态机对 visibilitychange／pagehide／pageshow／focus／blur 的收敛、
 * 隐藏即停（订阅者停跑）、恢复不叠加定时器、unmount 释放、零周期定时器、登记位不破坏卸载序。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋assets-view-dom 桩＋假时钟），
 * 零 sleep 零真实定时器；DOM 断言一律 assert.ok(a === b) 形态（楔死规避，见 harness 头注）。
 * 真机对照（隔离实例 9385，phase A）：停放／最小化触发 hidden、恢复触发 visible、切换应用仅
 * focus／blur 页面保持 visible 照跑、关闭即销毁（pagehide 后不可观测）——本套件的
 * closed／focus／blur 语义与之逐条对应。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, SRC_DIR } = H;

const FRAME = 33;   // 与 57-ticker ZC_TICKER_FRAME_MS 一致
const LIST_ONE = { ok: true, items: [{ number: 1, title: '话题一' }, { number: 2, title: '话题二' }, { number: 3, title: '话题三' }] };
const TOOLS = {
  community_list: LIST_ONE,
  community_ready: { ok: true },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
};

const visEntry = (view) => {
  const entry = view.zc.modules.find((m) => m.name === 'visibility');
  assert.ok(entry !== undefined, '前置：visibility 模块在册');
  return entry;
};
const stats = (view) => plain(view.zc.visibility.stats());
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const setWidth = (view, px) => view.el('zc-ticker').setGeometry({ clientWidth: px });

/* 给桩 window 装一对 focus／blur 监听登记（真宿主 window.addEventListener 在场；桩缺省没有，
 * 用例自装后再重挂机器，才能走 winListeners 分支） */
function installWindowStub(view) {
  const listeners = {};
  view.window.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  view.window.removeEventListener = (type, fn) => {
    const list = listeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
  view.window.__fire = (type) => (listeners[type] || []).slice().forEach((fn) => fn({ type }));
  return listeners;
}

/* ==================== 收敛：visibilitychange → visible／hidden ==================== */

test('收敛: visibilitychange 按 document.visibilityState 收敛为 visible／hidden，重复同值不重发', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  assert.ok(stats(view).state === 'visible', '初值＝document.visibilityState（夹具 visible）');
  assert.ok(stats(view).docListeners === 3, 'document 恰三条监听（visibilitychange／pagehide／pageshow）');
  assert.ok(stats(view).winListeners === 0, '桩 window 无 addEventListener：退化为零 window 监听');
  assert.ok(stats(view).subs === 3, 'boot 后恰三条订阅（弹幕＋T068 fgsync＋壳的倒计时 resume 各经 mount 订阅一条）');

  const seen = [];
  const unsub = view.zc.visibility.subscribe((state) => seen.push(state));
  assert.ok(stats(view).subs === 4, '新订阅登记后恰四条');

  fireVis(view, 'hidden');
  assert.ok(stats(view).state === 'hidden', 'hidden 收敛');
  fireVis(view, 'hidden');
  fireVis(view, 'hidden');
  assert.ok(seen.length === 1 && seen[0] === 'hidden', '同值重复事件不重发（恰一次通知）');
  assert.ok(stats(view).counts.hidden === 1, 'hidden 计数恰 1');

  fireVis(view, 'visible');
  assert.ok(stats(view).state === 'visible' && stats(view).counts.visible === 1, '恢复 visible 收敛');
  assert.ok(seen.length === 2 && seen[1] === 'visible', '恢复通知恰一次');

  view.doc.visibilityState = 'weird';   // 非法值按非 visible 处理为 hidden 面
  view.doc.fire('visibilitychange', {});
  assert.ok(stats(view).state === 'hidden', '非 visible 的 visibilityState 收敛为 hidden（宁停勿跑）');
  unsub();
  assert.ok(stats(view).subs === 3, '退订后剩弹幕＋fgsync＋壳的订阅在册');
});

test('初值: mount 时按 document.visibilityState 定初态（后台挂载初态即 hidden，不发通知）', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  const entry = view.zc.modules.find((m) => m.name === 'visibility');
  const seen = [];
  view.zc.visibility.subscribe((state) => seen.push(state));
  entry.module.unmount();
  view.doc.visibilityState = 'hidden';
  entry.module.mount();   // 重挂＝新会话：hidden 环境下初值即 hidden
  assert.ok(stats(view).state === 'hidden', 'mount 初值按当前 visibilityState');
  assert.ok(seen.length === 0, 'mount 初值不通知订阅者（订阅者自行初判）');
  entry.module.unmount();
  entry.module.mount();
  assert.ok(stats(view).counts.hidden === 0 && stats(view).counts.visible === 0, '重挂计数复位（新会话语义）');
});

/* ==================== 收敛：focus／blur 只记账不改状态 ==================== */

test('收敛: focus／blur 只进计数与时间戳，不改 visible／hidden（真机：切换应用页面保持 visible 照跑）', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  installWindowStub(view);
  const entry = visEntry(view);
  entry.module.unmount();
  entry.module.mount();   // 重挂：此刻 window.addEventListener 已在场，走 winListeners 分支
  const tickerEntry = view.zc.modules.find((m) => m.name === 'ticker');
  tickerEntry.module.unmount();
  tickerEntry.module.mount();   // 机器重挂清空订阅表：弹幕按自己的 mount 重新订阅（同生产整页重挂序）
  assert.ok(stats(view).subs === 1, '弹幕重挂后恰一条订阅（重复订阅会被这里抓红）');
  assert.ok(stats(view).winListeners === 2, 'window 恰两条监听（focus／blur）');

  view.window.__fire('blur');
  assert.ok(stats(view).state === 'visible', 'blur 不改状态（blur 不是隐藏）');
  assert.ok(stats(view).counts.blur === 1, 'blur 记账恰 1');
  view.window.__fire('focus');
  assert.ok(stats(view).state === 'visible' && stats(view).counts.focus === 1, 'focus 记账恰 1');
  assert.ok(stats(view).lastBlurAt > 0 && stats(view).lastFocusAt >= stats(view).lastBlurAt, '时间戳推进');

  fireVis(view, 'hidden');
  assert.ok(stats(view).state === 'hidden', 'blur 之后真正的 hidden 信号照常收敛');
  view.window.__fire('focus');
  assert.ok(stats(view).state === 'hidden', 'hidden 态下 focus 不复活状态');
});

/* ==================== C47：#zc-app 的 data-zc-page-hidden 随状态机置／摘 ==================== */

test('C47: hidden 置 data-zc-page-hidden、visible／closed／unmount 摘；后台重挂按初值落位', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  const app = view.el('zc-app');
  const hiddenAttr = () => app.getAttribute('data-zc-page-hidden');
  assert.ok(hiddenAttr() === null, '前置：visible 态无属性');
  fireVis(view, 'hidden');
  assert.ok(hiddenAttr() === 'true', 'hidden 置属性');
  fireVis(view, 'visible');
  assert.ok(hiddenAttr() === null, 'visible 摘属性');
  view.doc.fire('pagehide', { persisted: false });
  assert.ok(hiddenAttr() === null, 'closed 摘属性（不留残留）');

  const entry = visEntry(view);
  entry.module.unmount();
  view.doc.visibilityState = 'hidden';
  entry.module.mount();   // 后台重挂：初值即 hidden，属性按初值落位
  assert.ok(hiddenAttr() === 'true', '后台挂载初值 hidden 置属性');
  entry.module.unmount();
  assert.ok(hiddenAttr() === null, 'unmount 复位摘属性');
});

/* ==================== closed：pagehide 释放＋pageshow 回迁 ==================== */

test('closed: pagehide 通知 closed 并摘除全部监听；pageshow（bfcache 回迁）重挂并按当前可见性重判', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  const seen = [];
  view.zc.visibility.subscribe((state) => seen.push(state));
  view.doc.fire('pagehide', { persisted: false });
  assert.ok(stats(view).state === 'closed', 'pagehide 收敛为 closed');
  assert.ok(seen.length === 1 && seen[0] === 'closed', '订阅者恰收到一次 closed（释放窗口）');
  assert.ok(stats(view).docListeners === 1, 'closed 后仅留 pageshow 一条（bfcache 复活通道）');
  assert.ok(stats(view).winListeners === 0, 'window 监听全摘');
  assert.ok(stats(view).counts.pagehide === 1, 'pagehide 计数恰 1');

  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});   // 监听已摘：closed 后事件不再收敛
  assert.ok(stats(view).state === 'closed', 'closed 后 visibilitychange 不再改状态');
  assert.ok(seen.length === 1, 'closed 后不再通知');

  view.doc.fire('pageshow', { persisted: true });   // bfcache 回迁
  assert.ok(stats(view).docListeners === 3, 'pageshow 重挂 document 三条监听');
  assert.ok(stats(view).state === 'visible', '回迁后按当前 visibilityState 重判');
  assert.ok(seen.length === 2 && seen[1] === 'visible', '回迁通知恰一次');
  assert.ok(stats(view).counts.pageshow === 1, 'pageshow 计数恰 1');
});

/* ==================== 订阅者口径：隐藏即停、恢复不叠加、closed 释放 ==================== */

test('订阅者: 弹幕经状态机隐藏即停、恢复续播、closed 停跑；跑马灯全程零定时器', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  setWidth(view, 300);
  assert.ok(plain(view.zc.ticker.stats()).running === true, '前置：首屏喂数后弹幕在播');
  assert.ok(view.clock.pending() === 1, '前置：跑马灯零定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');

  fireVis(view, 'hidden');
  assert.ok(stats(view).state === 'hidden', '状态机 hidden');
  assert.ok(plain(view.zc.ticker.stats()).running === false, '弹幕停跑');
  assert.ok(view.clock.pending() === 0, '隐藏即停：零定时器');
  view.advance(60000);
  assert.ok(view.calls.length >= 0, '隐藏期推进零异常');

  fireVis(view, 'visible');
  assert.ok(stats(view).state === 'visible', '状态机恢复 visible');
  assert.ok(plain(view.zc.ticker.stats()).running === true, '弹幕续播');
  fireVis(view, 'visible');
  view.advance(FRAME * 2);
  assert.ok(view.clock.pending() === 1, '重复 visible 事件零定时器（跑马灯无帧链可叠加）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');

  view.doc.fire('pagehide', { persisted: false });
  assert.ok(plain(view.zc.ticker.stats()).running === false && view.clock.pending() === 0, 'closed：弹幕停跑释放');
});

/* ==================== 订阅者健壮性与兜底 ==================== */

test('订阅: 单个订阅者异常不阻断其他订阅者；退订后不再收到通知', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  const seen = [];
  const boom = view.zc.visibility.subscribe(() => { throw new Error('subscriber boom'); });
  const unsubOk = view.zc.visibility.subscribe((state) => seen.push(state));
  fireVis(view, 'hidden');
  assert.ok(stats(view).state === 'hidden' && seen.length === 1, '异常订阅者不影响状态机与其他订阅者');
  boom();
  unsubOk();
  fireVis(view, 'visible');
  assert.ok(seen.length === 1, '退订后零通知');
});

test('兜底: ZC.visibility 缺席时弹幕回退直挂 document visibilitychange（语义同旧版）', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  setWidth(view, 300);
  const tickerEntry = view.zc.modules.find((m) => m.name === 'ticker');
  tickerEntry.module.unmount();
  const before = (view.doc.listeners.visibilitychange || []).length;
  const subscribe = view.zc.visibility.subscribe;
  view.zc.visibility.subscribe = undefined;   // 模拟机器接口缺席
  tickerEntry.module.mount();
  assert.ok((view.doc.listeners.visibilitychange || []).length === before + 1, '兜底：弹幕自挂 document visibilitychange');
  view.zc.visibility.subscribe = subscribe;
  view.zc.ticker.ingest('list', { ok: true, source: 'network', fresh: true, fetchedAt: 0, page: 1, perPage: 25, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, items: [{ number: 7, title: '兜底话题', state: 'open', user: 'alice', labels: [], comments: 0, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', closed_at: null, draft: false, pull_request: null, html_url: null }] });
  await flush();
  assert.ok(plain(view.zc.ticker.stats()).running === true, '前置：重挂＋喂数后在播');
  fireVis(view, 'hidden');
  assert.ok(plain(view.zc.ticker.stats()).running === false, '兜底路径同样隐藏即停');
  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});
  assert.ok(plain(view.zc.ticker.stats()).running === true, '兜底路径恢复续播');
  tickerEntry.module.unmount();
  assert.ok((view.doc.listeners.visibilitychange || []).length === before, '兜底监听随 unmount 摘除');
});

/* ==================== 释放与纯度 ==================== */

test('unmount 释放: document／window 监听全摘、订阅表清空、事件不再产生任何副作用', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  installWindowStub(view);
  const entry = visEntry(view);
  entry.module.unmount();
  entry.module.mount();
  view.zc.visibility.subscribe(() => {});
  assert.ok(stats(view).docListeners === 3 && stats(view).winListeners === 2, '前置：监听在场');
  assert.ok(stats(view).subs === 1, '前置：订阅在场');

  entry.module.unmount();
  assert.ok(stats(view).docListeners === 0, 'document 监听全摘');
  assert.ok(stats(view).winListeners === 0, 'window 监听全摘');
  assert.ok(stats(view).subs === 0, '订阅表清空');
  fireVis(view, 'hidden');
  view.window.__fire('blur');
  view.doc.fire('pagehide', { persisted: false });
  assert.ok(stats(view).state === 'visible' && stats(view).counts.hidden === 0 && stats(view).counts.pagehide === 0, '卸载后事件零收敛（监听已摘，状态停在卸载时重判值）');
});

test('纯度: 状态机全链路零定时器（事件处理不 setTimeout）、零网络', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  let timers = 0;
  const origSetTimeout = view.clock.setTimeout;
  view.clock.setTimeout = function (fn, ms) { timers += 1; return origSetTimeout.call(view.clock, fn, ms); };
  try {
    fireVis(view, 'hidden');
    fireVis(view, 'visible');
    view.doc.fire('pagehide', { persisted: false });
    view.doc.fire('pageshow', { persisted: true });
    view.window.__fire && view.window.__fire('blur');
    view.advance(60000);
  } finally {
    view.clock.setTimeout = origSetTimeout;
  }
  assert.ok(timers === 0, '状态机事件链零定时器（零轮询的实现面）');
  assert.ok(view.clock.pending() === 0, '终态零挂起定时器');
  /* community_counts（W2）：会话内首个列表成功回包后的分段计数恰一次（会话级引导读，非可见性链路） */
  const BOOT_CALLS = ['community_ready', 'community_status', 'community_list', 'community_preferences', 'community_quick_issue', 'community_draft_get', 'community_ticker_prefs', 'community_counts', 'community_activity'];
  assert.ok(view.calls.every((c) => BOOT_CALLS.includes(c.name)), '零新增网络（仅启动只读族含 identity 的连接态快照与 W2 的计数恰一次，无可见性链路调用）');
});

/* ==================== 登记位与卸载序（security-regression 钉住的保住面）==================== */

test('登记位: visibility 登记在 layout 与 composer 之间（相对次序，不钉绝对位置与模块总数），卸载序钉住面不破', async () => {
  const view = await H.boot(TOOLS);
  await flush();
  /* T063 media（62-media，登记在 composer 之后）等并行任务的新登记模块不占死位置：
     只断言 indexOf 相对次序（security-regression 卸载序钉住同式），不断言任何绝对下标
     与模块总数——visibility 的判别目标：登记位挪到 layout 之前则本用例红。 */
  const names = view.zc.modules.map((m) => m.name);
  assert.ok(names.includes('layout') && names.includes('visibility') && names.includes('composer') && names.includes('shell'), '前置：layout／visibility／composer／shell 都在登记面');
  assert.ok(names.indexOf('visibility') > names.indexOf('layout'), 'visibility 登记晚于 layout（挪到 layout 之前则此断言红）');
  assert.ok(names.indexOf('visibility') < names.indexOf('composer'), 'visibility 登记早于 composer');
  assert.ok(names[names.length - 1] === 'shell', 'shell 仍最后登记（逆序卸载时最先卸载）');
  assert.ok(new Set(names).size === names.length, '模块名唯一');

  const order = [];
  for (const entry of view.zc.modules) {
    const orig = entry.module && typeof entry.module.unmount === 'function' ? entry.module.unmount : null;
    entry.module.unmount = function () { order.push(entry.name); return orig ? orig.call(this) : undefined; };
  }
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) view.zc.modules[i].module.unmount();
  assert.ok(order[0] === 'shell', '壳最先卸载');
  assert.ok(order[order.length - 1] === 'layout', '最早登记的业务模块最后卸载');
  assert.ok(order.indexOf('composer') < order.indexOf('visibility'), 'visibility 卸载序在 composer 之后（＝登记早于 composer；security-regression 同式 indexOf 相对断言）');
  assert.ok(order.indexOf('visibility') < order.indexOf('layout'), 'visibility 卸载序在 layout 之前（＝登记晚于 layout；挪到 layout 之前则此断言红）');
  assert.ok(order.length === view.zc.modules.length, '全部模块恰卸载一次');
});

test('静态: 65-visibility 分片零周期 API（setInterval 零处）、登记走 at 位；57-ticker 仍保留兜底分支', () => {
  const vis = fs.readFileSync(path.join(SRC_DIR, '65-visibility.js'), 'utf8');
  assert.ok(vis.indexOf('setInterval') === -1, '零 setInterval');
  assert.ok(vis.indexOf('setTimeout') === -1, '零 setTimeout');
  assert.ok(vis.indexOf('fetch(') === -1 && vis.indexOf('XMLHttpRequest') === -1, '零直连通道');
  assert.ok(vis.indexOf('ZC.register("visibility"') !== -1, '模块登记在场');
  const ticker = fs.readFileSync(path.join(SRC_DIR, '57-ticker.js'), 'utf8');
  assert.ok(ticker.indexOf('ZC.visibility.subscribe') !== -1, '弹幕订阅状态机');
  assert.ok(ticker.indexOf('addEventListener("visibilitychange"') !== -1, '兜底直挂分支保留');
});
