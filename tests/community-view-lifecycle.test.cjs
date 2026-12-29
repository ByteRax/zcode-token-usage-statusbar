'use strict';
/* tests/community-view-lifecycle.test.cjs —— T030 生命周期与资源基线（社区视图页侧）。
 * 卡面必须举证：①视图实例打开↔关闭 50 次后监听（document 级：chrome 的委托 click、ticker 的
 * visibilitychange）、定时器、在途请求、自有 DOM 节点全部归零，且每轮取数增量恒定（无轮询无重试）；
 * ②隐藏（visibilityState=hidden）时弹幕动画停跑、假时钟推进零定时器零网络（未证实可见前不轮询）；
 * ③关闭实例时在途读/写取消、迟到回包丢弃（53-nav-toggle 的挂载代次 epoch 守卫，T030 补强）。
 * 手法：tests/helpers/community-view-harness.cjs（内存拼接分片＋assets-view-dom 桩＋假时钟＋可编程
 * callTool），零 sleep 零真实定时器。unmount 口径＝模块逆序 unmount（45-modules 约定）；生产语义里
 * 关闭视图即整文档销毁，是更强的释放，unmount 路径是「文档保活」场景的兜底证明。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, SRC_DIR } = H;

const LIST_FEW = { ok: true, items: [{ number: 1, title: '话题一' }, { number: 2, title: '话题二' }] };
const PREFS_OFF = { preferences: { sidebarVisible: false, revision: 0 } };
const TOOLS = {
  community_list: LIST_FEW,
  community_ready: { ok: true },
  community_preferences: PREFS_OFF,
};

const FRAME = 33;   // 与 57-ticker ZC_TICKER_FRAME_MS 一致

/* 逆序 unmount（45-modules 约定）与顺序 mount */
const mountAll = (view) => { for (const e of view.zc.modules) { if (e.module && e.module.mount) e.module.mount(); } };
const unmountAll = (view) => { for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) { const m = view.zc.modules[i].module; if (m && m.unmount) m.unmount(); } };
const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
/* 关闭态归零断言：document 级监听 0、挂起定时器 0、head 内样式 0、各槽位模块自有内容 0
 * （工具栏里壳层自有的 <h1> 标题不属任何模块，随文档生命周期走，不算残留） */
function assertClosed(view, tag) {
  assert.equal(docListenerCount(view), 0, tag + ': document 级监听归零');
  assert.equal(view.clock.pending(), 0, tag + ': 挂起定时器归零');
  assert.equal(view.doc.head.children.length, 0, tag + ': head 样式元素归零');
  const toolbar = view.el('zc-toolbar');
  if (toolbar) assert.equal(toolbar.querySelectorAll('.zc-chrome-bar').length, 0, tag + ': chrome 工具条自有内容归零');
  const ticker = view.el('zc-ticker');
  if (ticker) assert.equal(ticker.children.length, 0, tag + ': 弹幕宿主自有内容归零');
  const filters = view.el('zc-filters');
  if (filters) assert.equal(filters.children.length, 0, tag + ': 筛选条自有内容归零');
  assert.ok(view.el('zc-nav-switch') === null, tag + ': 导航开关节点摘除');
}

/* ==================== 单次开↔关：资源面盘点 ==================== */

test('单次打开盘点: 启动取数有限次（ready/list/preferences），关闭后监听/定时器/节点/在途全归零', async () => {
  const view = await H.boot(TOOLS);
  assert.ok(view.phase() === 'ready', '前置：首屏就绪');
  const bootCalls = view.calls.length;
  assert.ok(bootCalls >= 3, '启动至少 ready/list/preferences 三次只读，实际 ' + bootCalls);
  const kinds = {};
  view.calls.forEach((c) => { kinds[c.name] = (kinds[c.name] || 0) + 1; });
  assert.equal(kinds.community_settings, undefined, '启动零写操作');
  assert.ok(docListenerCount(view) >= 1, '挂载态有 document 级监听（chrome 委托 click＋ticker visibilitychange）');
  /* T057 起：首屏 list 成功回包经 zcTickerFeedIn 喂弹幕（生产接线），弹幕动画全在 CSS 关键帧
     （零帧定时器）；B-C 自动同步新口径——可见且就绪＝自动拍链在表：boot 首屏结算后 start()，
     可见稳态恰 1 条 30 秒节拍定时器。先验稳态在表，再停链隔离出「空闲推进零网络」的既有口径
     （节拍行为专项在 tests/community-view-auto-sync.test.cjs）。 */
  assert.ok(H.plain(view.zc.ticker.stats()).running === true, '前置：喂数接线后弹幕在播');
  assert.equal(view.clock.pending(), 1, '可见稳态恰 1 条挂起定时器（自动拍 30 秒链）');
  view.zc.fgSync.stop();   // 停链隔离：空闲口径不受节拍干扰
  view.advance(60000);   // 假时钟大步推进：空闲页不产生任何网络
  await flush();
  assert.ok(view.clock.pending() === 0, '停链后空闲态零挂起定时器（无周期轮询）');
  const drained = view.calls.length;
  view.advance(60000);   // 再推进一拍：停跑后的弹幕不复活、停链后零节拍
  assert.equal(view.calls.length, drained, '空闲推进 60s 零新增请求（无周期网络）');
  assert.equal(view.clock.pending(), 0, '空闲推进 60s 零定时器增长');

  unmountAll(view);
  assertClosed(view, '关闭后');
  const callsAtClose = view.calls.length;
  view.advance(60000);
  assert.equal(view.calls.length, callsAtClose, '关闭后假时钟推进零网络');
  assertClosed(view, '关闭后推进 60s 仍');
  // document 事件派发（已摘监听）不再产生任何副作用
  view.doc.fire('visibilitychange', {});
  assert.equal(view.clock.pending(), 0, '关闭后 visibilitychange 零定时器');
});

/* ==================== 举证 B：50 次打开↔关闭归零 ==================== */

test('50 次打开↔关闭: 每轮取数增量恒定（无轮询无重试）、终态监听/定时器/节点/订阅全归零、登记序稳定', async () => {
  const view = await H.boot(TOOLS);
  const names = view.zc.modules.map((e) => e.name).join(',');
  unmountAll(view);
  await flush();
  const callsAtStart = view.calls.length;
  let perCycle = null;
  for (let i = 1; i <= 50; i++) {
    const callsBefore = view.calls.length;
    mountAll(view);   // 「打开」：模块顺序 mount（同文档 remount＝保活场景的重开路径）
    await flush();   // 让本轮 mount 触发的只读结算（微任务），再盘点
    view.advance(1000);   // 每轮留一拍：任何意外重试/轮询都会改增量
    const delta = view.calls.length - callsBefore;
    if (perCycle === null) perCycle = delta;
    assert.equal(delta, perCycle, '第 ' + i + ' 轮打开的取数增量与前轮恒定（' + delta + ' vs ' + perCycle + '）——无轮询无重试');
    unmountAll(view);   // 「关闭」：模块逆序 unmount
    await flush();
    assertClosed(view, '第 ' + i + ' 轮关闭后');
  }
  assert.equal(view.calls.length - callsAtStart, perCycle * 50, '50 轮总增量＝单轮×50（零隐藏开销）');
  assert.equal(view.zc.modules.map((e) => e.name).join(','), names, '模块登记序稳定（无重复登记）');
  assertClosed(view, '50 轮终态');
  // 订阅面：关闭态下状态通知与弹幕事件无消费者——ingest 后不武装不起播（host 已摘、无定时器）
  view.zc.ticker.ingest('list', { ok: true, items: [{ number: 9, title: '晚到数据' }] });
  await flush();
  const stats = H.plain(view.zc.ticker.stats());
  assert.equal(stats.running, false, '关闭后 ingest 不起播');
  assert.equal(view.clock.pending(), 0, '关闭后 ingest 零定时器');
  assertClosed(view, 'ingest 后仍归零');
});

/* ==================== 隐藏暂停：无定时器、无定时网络 ==================== */

test('隐藏暂停: visibilityState=hidden 后弹幕停跑定时器归零，隐藏期假时钟推进零网络；恢复可见续播', async () => {
  const view = await H.boot(TOOLS);
  view.el('zc-ticker').setGeometry({ clientWidth: 300 });
  view.zc.ticker.ingest('list', {
    ok: true,
    items: [
      { number: 1, title: '短' }, { number: 2, title: '短' }, { number: 3, title: '短' },
    ],
  });
  await flush();
  const beforeCalls = view.calls.length;
  assert.equal(view.clock.pending(), 1, '前置：跑马灯零定时器（动画全在 CSS 关键帧），自动拍链恰 1 条在表');
  view.doc.visibilityState = 'hidden';
  view.doc.fire('visibilitychange', {});
  assert.equal(view.clock.pending(), 0, '隐藏即停：自动拍与弹幕全停，零定时器');
  assert.equal(H.plain(view.zc.ticker.stats()).running, false, '隐藏即停：调度器停');
  view.advance(60000);
  assert.equal(view.calls.length, beforeCalls, '隐藏期 60s 零网络（无定时取数）');
  assert.equal(view.clock.pending(), 0, '隐藏期零定时器复活');
  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});
  assert.equal(H.plain(view.zc.ticker.stats()).running, true, '恢复可见续播');
  assert.equal(view.clock.pending(), 1, '恢复后自动拍链续表（恰 1 条）');
  unmountAll(view);
  assertClosed(view, '隐藏场景关闭后');
});

/* ==================== 在途取消与迟到回包丢弃（T030 补强的 epoch 守卫） ==================== */

test('在途写＋关闭: 超时定时器随关闭清零；迟到回包（含冲突）被丢弃（不提示不重试不落地），重开后按重读值回放', async () => {
  const hang = hangTool();
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: hang }));
  view.click('#zc-nav-switch');   // 乐观更新：false→true，写请求挂起
  assert.equal(callsOf(view, 'community_settings').length, 1, '前置：写已发出');
  assert.ok(view.clock.pending() >= 1, '前置：写超时定时器在场');
  unmountAll(view);   // 关闭实例（在途写不结算）
  await flush();
  assert.equal(view.clock.pending(), 0, '关闭即清在途写定时器（T030 epoch 守卫＋unmount 兜底）');
  hang.resolve({ ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 3 } });   // 迟到的冲突回包
  await flush();
  assert.equal(view.el('zc-toast').hidden, true, '迟到回包不产生任何提示（无守卫时会弹冲突 toast）');
  assert.equal(view.clock.pending(), 0, '迟到回包不排任何定时器（无守卫时会排 toast 定时器）');
  assert.equal(callsOf(view, 'community_settings').length, 1, '迟到回包不触发重试');
  mountAll(view);   // 重开
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '重开按重新只读的已提交值（false/rev 0）回放');
  assert.ok(callsOf(view, 'community_preferences').length >= 2, '重开重新只读偏好');
  unmountAll(view);
  await flush();
  assertClosed(view, '写竞态场景关闭后');
});

test('在途读＋关闭: 迟到读回包不回写界面；关闭后至多剩 40-api 的 15s 一次性超时兜底（结算即清），重开后重新读', async () => {
  const hang = hangTool();
  const view = await H.boot(Object.assign({}, TOOLS, { community_preferences: hang }));
  await flush();
  assert.ok(callsOf(view, 'community_preferences').length >= 1, '前置：启动读挂起（导航开关与左列折叠等启动只读族共用同一挂起工具）');
  unmountAll(view);
  await flush();
  assert.equal(view.clock.pending(), 0, '关闭即取消全部在途读（T057 abortAll）：超时兜底定时器归零，实际 ' + view.clock.pending());
  hang.resolve({ preferences: { sidebarVisible: true, revision: 7 } });   // 迟到读回包（先于超时到达）
  await flush();
  assert.ok(view.el('zc-nav-switch') === null, '迟到读不回写（节点已摘，无复活）');
  view.advance(15000);   // 即便读永不回包：超时兜底结算后定时器也归零
  await flush();
  assert.equal(view.clock.pending(), 0, '超时兜底结算后零挂起定时器');
  mountAll(view);
  await flush();
  assert.ok(callsOf(view, 'community_preferences').length >= 2, '重开重新读偏好');
  /* 正向对照：同一份 true/7 载荷——关闭前到达被 epoch 丢弃，重开后随新一次读照常生效
    （守卫只丢「卸载前发出的」在途回包，不伤新代次的正常读） */
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '重开后新代次读照常生效（回放 true/7）');
  unmountAll(view);
  await flush();
  assertClosed(view, '读竞态场景关闭后');
});

/* ==================== 静态守卫：自有视图分片的网络与轮询面 ==================== */

test('静态守卫: 自有分片（90/53/45/25）零周期定时器零观察器零直连网络；全页分片零 setInterval（无周期轮询）', () => {
  const own = ['90-boot.js', '53-nav-toggle.js', '45-modules.js', '25-util.js'];
  for (const name of own) {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    for (const banned of ['setInterval(', 'MutationObserver', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'new Function(', 'eval(']) {
      assert.ok(!code.includes(banned), name + ' 不得出现 ' + JSON.stringify(banned));
    }
  }
  const boot = fs.readFileSync(path.join(SRC_DIR, '90-boot.js'), 'utf8');
  assert.equal(boot.split('document.addEventListener').length - 1, 1, '90 分片 document 级监听恰一处（DOMContentLoaded 自限一次性）');
  // 全页：任何分片（含他人分片）零 setInterval——「无周期网络轮询」的静态底线
  const parts = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-[A-Za-z0-9_-]+\.js$/.test(n));
  for (const name of parts) {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    assert.ok(!code.includes('setInterval'), name + ' 零 setInterval');
  }
});
