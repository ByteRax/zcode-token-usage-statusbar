'use strict';
/* tests/community-view-foreground-sync.test.cjs —— T068 前台同步（68-fg-sync）页面侧夹具级举证。
 * 卡面必须举证：①模拟丢失可见性立即停止（在途 hidden→abortAll，结果静默丢弃，零新请求）；
 * ②切回来不叠加定时器（hidden↔visible 连续 10 次：定时器峰值 ≤1、终态 0、零 setInterval）。
 * 其余触发规则逐条对表：首次可见不触发；仅 hidden→visible 边沿触发恰一次共享刷新（单调用，
 * 列表／动态同键合流不在页面多发）；聚焦 5 秒冷却（B-C：原 30 秒最小间隔改 FOCUS_SYNC_COOLDOWN
 * 语义）；发前微任务复检不可见→放弃且零重试；focus／blur 不触发；退避窗口内零请求并记录下一
 * 次可同步时间；unmount 退订零残留。自动节拍（B-C 新增的 30 秒链）专项在
 * tests/community-view-auto-sync.test.cjs；本文件用例都经 armFg 重挂（unmount 复位自动链资格）
 * 把自动拍隔离在举证面之外。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋assets-view-dom 桩＋假时钟），
 * 零 sleep 零真实定时器、零真实 GitHub 请求（community_list 全 Mock）；时钟经 ZC.fgSync.clock
 * 注入假时钟（community-cache options.now 同一先例），DOM 断言一律 assert.ok(a === b) 形态。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, hangTool, SRC_DIR } = H;

const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const at = (hours) => new Date(BASE_MS + hours * 3600000).toISOString();
const topic = (number) => ({
  number, title: '话题' + number, state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
});
const LIST_OK = { ok: true, items: [topic(1), topic(2), topic(3)], page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false };
const retryIso = (ms) => new Date(Date.now() + ms).toISOString();   /* 真实钟造 ISO，页面侧折回假时钟刻度 */
const LIMITED = () => ({ ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt: retryIso(3600000), retryText: { zh: '限流', en: 'limited' } });

const baseTools = (listTool) => ({
  community_ready: { ok: true },
  community_list: listTool,
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: (input) => (input && input.action === 'set' ? { ok: true, ui: input.ui } : { ok: true, ui: { splitWidth: 320 } }),
  community_quick_issue: { ok: true, quickIssue: null },
});

const LOCAL_TOOLS = {
  community_draft_get: 1, community_local: 1, community_ticker_prefs: 1, community_ui_prefs: 1,
  community_quick_issue: 1, community_settings: 1, community_preferences: 1, community_ready: 1, community_activity: 1,
};
const fgEntry = (view) => {
  const entry = view.zc.modules.find((m) => m.name === 'fgsync');
  assert.ok(entry !== undefined, '前置：fgsync 模块在册');
  return entry;
};
/* 注入假时钟后重挂＝新会话：mount 锚、订阅、计数全部按注入钟重来 */
const armFg = (view) => {
  view.zc.fgSync.clock(() => view.clock.now());
  const entry = fgEntry(view);
  entry.module.unmount();
  entry.module.mount();
};
/* 陈化：越过 mount 锚的 30s 最小间隔（首个边沿才具备触发资格） */
const ageFg = (view) => view.advance(31000);
const fg = (view) => plain(view.zc.fgSync.stats());
const fireVis = (view, value) => { view.doc.visibilityState = value; view.doc.fire('visibilitychange', {}); };
const toggle = (view) => { fireVis(view, 'hidden'); fireVis(view, 'visible'); };
const listCalls = (view) => view.calls.filter((c) => c.name === 'community_list');
const setWidth = (view, px) => view.el('zc-ticker').setGeometry({ clientWidth: px });
/* 桩 window 装焦点监听登记（真宿主 window.addEventListener 在场） */
function installWindowStub(view) {
  const listeners = {};
  view.window.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  view.window.removeEventListener = (type, fn) => {
    const list = listeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
  view.window.__fire = (type) => (listeners[type] || []).slice().forEach((fn) => fn({ type }));
}

/* ==================== 触发规则：边沿／电平／focus-blur ==================== */

test('首次可见不触发: 一直 visible 零边沿，重复 visible 电平与时间推进都不发共享刷新', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  const before = listCalls(view).length;
  assert.ok(before >= 1, '前置：boot 首屏取数在场');
  assert.ok(fg(view).prev === 'visible' && fg(view).counts.edges === 0, 'mount 初判 prev=visible，零边沿');
  view.advance(60000);
  fireVis(view, 'visible');   // 电平重复（非边沿）
  await flush();
  fireVis(view, 'visible');
  view.advance(60000);
  await flush();
  assert.ok(listCalls(view).length === before, '一直可见：零新增请求');
  assert.ok(fg(view).counts.edges === 0 && fg(view).counts.fired === 0, '零边沿零触发');
});

test('边沿触发恰一次: hidden→visible 恰一次共享刷新（refresh:true 单调用，列表／动态同键不多打）', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  const before = listCalls(view).length;
  fireVis(view, 'hidden');
  assert.ok(view.zc.visibility.state() === 'hidden', 'hidden 收敛');
  fireVis(view, 'visible');
  await flush();
  const calls = listCalls(view).slice(before);
  assert.ok(calls.length === 1, '恰一次共享刷新，实际 ' + calls.length);
  assert.ok(calls[0].input.refresh === true, '走工具层 refresh 通道（条件刷新链入口）');
  assert.ok(JSON.stringify(Object.keys(calls[0].input)) === JSON.stringify(['refresh']), '参数与当前筛选一致且仅追加 refresh');
  /* community_counts（W2）：会话内首个列表成功回包后恰一次的分段计数只读——本用例的边沿刷新
     恰好带来首个成功列表，这一笔是会话级引导读，不计入「同一拍多发」 */
  const readCalls = view.calls.filter((c) => c.name.indexOf('community_') === 0 && !LOCAL_TOOLS[c.name] && c.name !== 'community_list' && c.name !== 'community_status' && c.name !== 'community_counts');
  assert.ok(readCalls.length === 0, '列表／动态同一拍只打列表键（零 community_activity 等多发；community_status 是 identity 挂载的启动只读、community_counts 是首列表成功后的会话级恰一次只读）：' + JSON.stringify(readCalls.map((c) => c.name)));
  const stats = fg(view);
  assert.ok(stats.counts.edges === 1 && stats.counts.fired === 1 && stats.counts.succeeded === 1, '边沿／触发／成功各计 1');
  assert.ok(stats.lastSyncAt === view.clock.now(), '成功锚推进到当前假时钟');
  assert.ok(view.phase() === 'ready', '回包照常应用（共享入口语义不变）');
});

test('focus／blur 不触发: 切换应用信号面（零 visibilitychange）绝不引起共享刷新', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  installWindowStub(view);
  const before = listCalls(view).length;
  view.window.__fire('blur');
  view.window.__fire('focus');
  view.advance(60000);
  await flush();
  assert.ok(listCalls(view).length === before, 'focus／blur 零请求');
  assert.ok(fg(view).counts.edges === 0 && fg(view).counts.fired === 0, 'focus／blur 不是边沿');
  assert.ok(view.zc.visibility.state() === 'visible', '页面保持 visible（blur 不是隐藏）');
});

/* ==================== 聚焦冷却与复检 ==================== */

test('聚焦冷却 5 秒: 冷却内重复边沿跳过不补发；超过 ZC_FG_MIN_INTERVAL_MS(5s) 后新边沿照常一次', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  const before = listCalls(view).length;
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '第一次边沿触发');
  const firstAt = fg(view).lastAttemptAt;
  assert.ok(firstAt === view.clock.now(), '尝试锚＝边沿时刻');

  view.advance(2000);
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '2s 后的边沿落在 5s 聚焦冷却内：跳过零请求');
  assert.ok(fg(view).counts.skippedInterval === 1, '冷却跳过计 1');
  assert.ok(fg(view).lastAttemptAt === firstAt, '跳过不改尝试锚');

  view.advance(3500);   // 距首次尝试累计 5.5s ≥ 5s
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 2, '冷却已过：新边沿恰再触发一次');
  assert.ok(fg(view).counts.skippedInterval === 1, '冷却计数不增');
});

test('发前复检: 边沿后排定微任务时已不可见 → 放弃本次且零请求零重试，后续边沿是新的一次', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  const before = listCalls(view).length;
  fireVis(view, 'visible');   // 电平：无边沿（保持 prev=visible）
  fireVis(view, 'hidden');
  fireVis(view, 'visible');   // 边沿：排定复检微任务
  fireVis(view, 'hidden');    // 同一任务内再 hidden：复检执行时已不可见
  await flush();
  assert.ok(listCalls(view).length === before, '复检失败：零请求');
  assert.ok(fg(view).counts.abandoned === 1, '放弃计 1');
  assert.ok(fg(view).counts.fired === 0, '零触发（不重试）');

  view.advance(60000);
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '之后的新边照常触发（非重试，新的一次）');
  assert.ok(fg(view).counts.abandoned === 1, '放弃计数不因新边沿变化');
});

/* ==================== 卡面举证①：模拟丢失可见性立即停止 ==================== */

test('在途停止: 同步在途时 hidden → abortAll 即停（超时兜底定时器清零）、迟到结果静默、切回恢复刷新收敛 loading', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  setWidth(view, 0);   // 弹幕停跑：定时器计数隔离到在途调用
  const hangs = [];
  view.tool('community_list', () => { const p = hangTool(); hangs.push(p); return p; });
  fireVis(view, 'hidden');
  fireVis(view, 'visible');
  await flush();
  assert.ok(hangs.length === 1 && fg(view).inFlight === true, '前置：共享刷新在途（挂起回包）');
  assert.ok(view.clock.pending() === 1, '前置：在途调用持有一次性超时兜底定时器');

  fireVis(view, 'hidden');
  const stats = fg(view);
  assert.ok(stats.counts.stopped === 1 && stats.inFlight === false, 'hidden 即停：停止计 1、在途复位');
  assert.ok(view.clock.pending() === 0, 'abortAll 清掉超时兜底定时器（隐藏期间零定时器）');

  hangs[0].resolve(LIST_OK);   // 迟到回包
  await flush();
  assert.ok(view.phase() === 'loading', '结果静默丢弃：loading 不被迟到回包改写（无渲染副作用）');
  assert.ok(fg(view).counts.stopped === 1 && fg(view).counts.succeeded === 0, '停止后结果不计成功');

  const before = listCalls(view).length;
  fireVis(view, 'visible');   // 切回：遗留 loading 走恢复刷新（豁免去抖，退避仍生效）
  await flush();
  assert.ok(listCalls(view).length === before + 1, '恢复刷新恰一次');
  assert.ok(fg(view).stalled === false && fg(view).counts.recovered === 1, '恢复路径计 1、stalled 复位');
  hangs[1].resolve(LIST_OK);
  await flush();
  assert.ok(view.phase() === 'ready', '恢复回包照常应用，页面收敛 ready');
  assert.ok(fg(view).counts.succeeded === 1 && fg(view).counts.stopped === 1, '恢复成功计 1，停止史保留');
});

/* ==================== 卡面举证②：切回来不叠加定时器 ==================== */

test('定时器不叠加: hidden↔visible 连续 10 次，定时器峰值 ≤1、终态 0；快速切换去抖仍只一次请求', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  setWidth(view, 0);   // 弹幕收宽停跑：定时器计数隔离到前台同步链路
  armFg(view);
  ageFg(view);
  const before = listCalls(view).length;
  let peak = 0;
  const orig = view.clock.setTimeout;
  view.clock.setTimeout = function (fn, ms) {
    if (view.clock.pending() + 1 > peak) peak = view.clock.pending() + 1;
    return orig.call(view.clock, fn, ms);
  };
  try {
    for (let i = 0; i < 10; i += 1) {
      fireVis(view, 'hidden');
      assert.ok(view.clock.pending() === 0, '第 ' + (i + 1) + ' 次隐藏：隐藏期间零定时器');
      fireVis(view, 'visible');
      view.advance(50);
      await flush();
    }
  } finally {
    view.clock.setTimeout = orig;
  }
  assert.ok(peak <= 1, '定时器峰值 ≤1（实际 ' + peak + '，叠加实现会到 10）');
  assert.ok(view.clock.pending() === 0, '终态零挂起定时器');
  assert.ok(fg(view).counts.edges === 10, '10 次边沿全数收敛');
  assert.ok(listCalls(view).length === before + 1, '快速切换下去抖仍只放行第一次：恰 1 次请求');
  assert.ok(fg(view).counts.skippedInterval === 9, '其余 9 次边沿全部去抖跳过');
});

/* ==================== 退避（配额）与回包计数 ==================== */

test('退避窗口: 限流 retryAt 学到退避，窗口内边沿零请求并记录下一次可同步时间；窗口后恢复', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  view.tool('community_list', LIMITED);
  const before = listCalls(view).length;
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '第一次边沿发出（学会退避）');
  const stats = fg(view);
  assert.ok(stats.counts.failed === 1 && stats.backoffUntil > view.clock.now(), '限流回包折算退避锚');
  assert.ok(stats.nextEligibleAt === stats.backoffUntil, '下一次可同步时间＝退避锚');

  view.advance(60000);
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '退避窗口内边沿零请求');
  assert.ok(fg(view).counts.skippedBackoff === 1, '退避跳过计 1');
  assert.ok(fg(view).counts.fired === 1, '窗口内零触发');

  view.advance(7200000);   // 越过 1h 退避窗
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 2, '窗口过后新边沿恢复请求');
  assert.ok(fg(view).counts.skippedBackoff === 1, '退避计数不增');
});

test('304 与降级: unchanged 计「未变更」不覆盖；degraded 回包计降级并把 retryAt 折算退避', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  ageFg(view);
  view.tool('community_list', () => Object.assign({}, LIST_OK, { unchanged: true, source: 'cache', fresh: true }));
  toggle(view);
  await flush();
  assert.ok(fg(view).counts.unchanged === 1 && fg(view).counts.succeeded === 0, '304 计未变更（数据未被覆盖）');
  assert.ok(fg(view).lastSyncAt === view.clock.now(), '未变更同样推进成功锚（条件刷新完成）');

  view.advance(31000);
  view.tool('community_list', () => Object.assign({}, LIST_OK, { degraded: { ok: false, error: 'rate_limited', kind: 'limited', retryable: true, retryAt: retryIso(3600000) } }));
  toggle(view);
  await flush();
  const stats = fg(view);
  assert.ok(stats.counts.degraded === 1 && stats.counts.succeeded === 1, '降级回包计降级（缓存保留成功）');
  assert.ok(stats.backoffUntil > view.clock.now(), '降级恢复时刻折算退避（窗口内前台同步静默跳过）');

  view.advance(60000);
  toggle(view);
  await flush();
  assert.ok(fg(view).counts.skippedBackoff === 1, '退避窗口内的边沿零请求');
});

/* ==================== 搜索现场与卸载释放 ==================== */

test('搜索模式跳过: 搜索现场不打断（列表取数会整组替换搜索结果），边沿静默跳过零请求', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  view.zc.filters.beginSearch('local');
  view.zc.filters.applyLocal([topic(9)], 1);
  const before = listCalls(view).length;
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before, '搜索现场零请求');
  assert.ok(fg(view).counts.skippedSearch === 1 && fg(view).counts.fired === 0, '搜索跳过计 1');
  assert.ok(view.zc.filters.mode() === 'local', '搜索现场未被共享刷新打断');
});

test('unmount 释放: 退订状态机、计数复位、事件零副作用；重挂等同新会话；登记位不破卸载序', async () => {
  const view = await H.boot(baseTools(LIST_OK));
  await flush();
  armFg(view);
  const docBefore = Object.values(view.doc.listeners).reduce((n, l) => n + l.length, 0);
  assert.ok(view.zc.visibility.stats().subs === 3, '前置：弹幕＋fgsync＋壳（倒计时 resume）三条订阅');
  toggle(view);
  await flush();
  assert.ok(fg(view).counts.edges === 1, '前置：一次边沿已发生');

  fgEntry(view).module.unmount();
  assert.ok(view.zc.visibility.stats().subs === 2, '退订后剩弹幕＋壳两条');
  assert.ok(Object.values(view.doc.listeners).reduce((n, l) => n + l.length, 0) === docBefore, '零 document 监听增减（本模块从不挂 document）');
  const before = listCalls(view).length;
  fireVis(view, 'hidden');
  fireVis(view, 'visible');
  view.advance(60000);
  await flush();
  assert.ok(listCalls(view).length === before, '卸载后边沿零请求');
  assert.ok(fg(view).counts.edges === 0 && fg(view).prev === null, '卸载复位（零残留计数）');

  fgEntry(view).module.mount();
  assert.ok(view.zc.visibility.stats().subs === 3, '重挂重新订阅（弹幕＋fgsync＋壳）');
  assert.ok(fg(view).lastSyncAt === view.clock.now(), '重挂锚定当前时刻（新会话）');
  view.advance(31000);
  toggle(view);
  await flush();
  assert.ok(listCalls(view).length === before + 1, '新会话边沿照常一次');

  const names = view.zc.modules.map((m) => m.name);
  assert.ok(names.indexOf('fgsync') > names.indexOf('visibility') && names.indexOf('fgsync') < names.indexOf('shell'), '登记在 visibility 之后、shell 之前');
  const order = [];
  for (const entry of view.zc.modules) {
    const orig = entry.module && typeof entry.module.unmount === 'function' ? entry.module.unmount : null;
    entry.module.unmount = function () { order.push(entry.name); return orig ? orig.call(this) : undefined; };
  }
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) view.zc.modules[i].module.unmount();
  assert.ok(order[0] === 'shell', '壳最先卸载');
  assert.ok(order[order.length - 1] === 'layout', '最早登记的业务模块最后卸载');
  assert.ok(new Set(order).size === order.length, '每模块恰卸载一次');
});

/* ==================== 纯度静态守卫 ==================== */

test('静态: 68-fg-sync 单链 setTimeout／零 setInterval／零直连通道；自动同步接口面与守卫在册', () => {
  const src = fs.readFileSync(path.join(SRC_DIR, '68-fg-sync.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  assert.ok(code.indexOf('setInterval') === -1, '零 setInterval');
  assert.ok(code.indexOf('setTimeout(') !== -1, '自动节拍＝setTimeout 单链（B-C 新口径：可见稳态恰一枚）');
  assert.ok(src.indexOf('fetch(') === -1 && src.indexOf('XMLHttpRequest') === -1, '零直连通道');
  assert.ok(src.indexOf('ZC.visibility.subscribe') !== -1, '订阅 65-visibility 状态机');
  assert.ok(src.indexOf('ZC.register("fgsync"') !== -1, '模块自登记');
  assert.ok(src.indexOf('abortAll') !== -1, '在途停止走 T057 abortAll');
  assert.ok(src.indexOf('ZC_FG_AUTO_INTERVAL_MS = 30000') !== -1, '自动节拍常量 30s 在册');
  assert.ok(src.indexOf('ZC_FG_MIN_INTERVAL_MS = 5000') !== -1, '聚焦冷却常量 5s 在册（ZC_FG_MIN_INTERVAL_MS 名保留）');
  assert.ok(src.indexOf('typeof ZC.filters.sync === "function"') !== -1, '自动拍走 ZC.filters.sync 守卫');
  assert.ok(src.indexOf('backoffStepsMs') !== -1 && src.indexOf('start:') !== -1 && src.indexOf('stop:') !== -1, '接口面 intervalMs／backoffStepsMs／start／stop 在册');
  const filters = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  assert.ok(filters.indexOf('force: true') !== -1, '共享刷新经唯一取数入口透传 force（B-B 索引条件请求链）');
  assert.ok(src.indexOf('zcFiltersLoad({ refresh: true })') !== -1, 'sync 缺席回退在 68 分片（48 不承担前台同步语义）');
});
