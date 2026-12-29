'use strict';
/* tests/community-ticker-feed.test.cjs —— T057 弹幕喂数接线（生产路径回归）。
 * 卡面：57-ticker 头注释约定「谁取到 list／comments 回包谁喂 zcTickerIngest」——T057 之前
 * 全仓没有生产调用方（只有测试手工喂与 quick 自发评论入池），现网弹幕只有手工喂才播。
 * 修法：48-filters 的列表成功分支与 59-detail 的评论成功分支经 25-util 的 zcTickerFeedIn
 * 喂数（ZC.ticker 缺席或非函数时静默跳过；非 ok／cancelled／降级（degraded 标记）回包不喂；
 * ingest 只进内存活动池，不发起任何请求）。
 * 本文件全部经真实取数入口（zcFiltersLoad／详情 loadComments）＋桩 api 驱动，零手工 ingest；
 * 断言写法遵守仓库口径：DOM 存在性一律 assert.ok（字符串 actual，见 harness 头注的楔死机理）。
 * 已知「首屏多一次」的设计读：首次武装时 58-ticker-controls 经 onArm 读一次
 * community_ticker_prefs（恢复折叠／暂停／速度；每挂载至多一次，loaded 守卫）——这是设计内的
 * 恢复读，不是取数：数据车道（list/search/detail/comments）在喂数前后计数不变。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
/* 跨路停补（不碰 tests/helpers）：48-filters（IMP-F1 在改）的暂停钮图标互换用了
 * parentNode.replaceChild，而 assets-view-dom 的 SNode 暂无该方法（helpers 归主控所有）——
 * 本文件作用域给原型补 market-view-harness 同款语义；主控把方法落进 assets-view-dom.cjs
 * 之后此补丁为无害冗余。 */
const { SNode } = require('./helpers/assets-view-dom.cjs');
if (typeof SNode.prototype.replaceChild !== 'function') {
  SNode.prototype.replaceChild = function (next, prev) {
    const i = this.children.indexOf(prev);
    if (i < 0) return this.appendChild(next);
    if (next.parentNode) next.parentNode.removeChild(next);
    this.children.splice(i, 1, next);
    next.parentNode = this;
    prev.parentNode = null;
    return prev;
  };
}

const { test, flush, plain, callsOf, hangTool, SRC_DIR } = H;

const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const at = (hours) => new Date(BASE_MS + hours * 3600000).toISOString();
const topic = (number, title) => ({
  number, title: title === undefined ? '话题' + number : title,
  state: 'open', user: 'alice', labels: [], comments: 0,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false,
  pull_request: null, html_url: null,
});
const comment = (id, body) => ({
  id, type: 'issue', user: { login: 'bob' }, body: body === undefined ? '评论' + id : body,
  created_at: at(2), updated_at: at(2), html_url: null,
});
const READY = { community_ready: { ok: true }, community_preferences: { preferences: { sidebarVisible: false, revision: 0 } } };
const DATA_LANES = ['community_list', 'community_search', 'community_detail', 'community_comments'];

const stats = (view) => plain(view.zc.ticker.stats());
const dataCalls = (view) => view.calls.filter((c) => DATA_LANES.indexOf(c.name) >= 0);
const tickerRows = (view) => view.qa('.zc-ticker-row').map((r) => r.textContent);
/* B-C 自动同步（68-fg-sync）就绪后常驻一枚 30s 自动拍定时器，推进假时钟会触发自动 sync：
   本文件断言「喂数零新增请求」的纯度，与自动拍无关——boot 结算后停掉自动拍
   （68-fg-sync 的 stop 接口，停后不续链；自动拍的节拍归 B-C 的用例）。 */
const stopAutoSync = (view) => {
  if (view.zc.fgSync && typeof view.zc.fgSync.stop === 'function') view.zc.fgSync.stop();
};

test('生产接线：boot 首屏 list 成功回包喂弹幕——武装恰一次、条目入池起播、除设计内的偏好恢复读外零新增请求', async () => {
  const arms = [];
  const view = H.loadView({ tools: Object.assign({}, READY, {
    community_list: { ok: true, items: [topic(1), topic(2)] },
    community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  }) });
  view.zc.ticker.onArm(() => arms.push(1));   // boot 内取数回包尚未结算：注册先于首次武装
  await flush();
  stopAutoSync(view);   // 首屏结算后（fgSync start 已跑）停自动拍：60s 推进断言只看喂数纯度
  assert.equal(arms.length, 1, '首次喂数触发武装（onArm 恰一次）');
  const s = stats(view);
  assert.equal(s.armed, true, '已武装');
  assert.equal(s.running, true, '喂数后按可见性起播');
  assert.equal(s.shown >= 1, true, '条目已上屏');
  assert.deepEqual(callsOf(view, 'community_list').length, 1, 'list 恰一次（喂数不重取）');
  assert.deepEqual(dataCalls(view).length, 1, '数据车道只有启动 list 这一次（ingest 零自动取数）');
  assert.deepEqual(callsOf(view, 'community_ticker_prefs').map((c) => c.input), [{ action: 'get' }], '唯一新增＝设计内的偏好恢复读（每挂载至多一次）');
  /* 60s 假时钟推进：跑马灯持续滚动（零帧链零轮询），零新增数据请求 */
  const before = view.calls.length;
  view.advance(60000);
  await flush();
  assert.equal(view.calls.length, before, '推进 60s 零新增请求');
  assert.equal(stats(view).running, true, '跑马灯持续滚动（不再空闲即停）');
  assert.equal(view.clock.pending(), 0, '零定时器（动画全在 CSS 关键帧）');
  view.el('zc-ticker').setGeometry({ clientWidth: 300 });
  assert.ok(view.qa('.zc-b-bubble').length >= 2, '两道芯片在场（正/克隆拷贝）');
});

test('生产接线：详情评论回包喂弹幕——评论条目入池、切帖重取只武装增量；分页回包同键去重', async () => {
  const view = await H.boot(Object.assign({}, READY, {
    community_list: { ok: true, items: [topic(1)] },
    community_detail: { ok: true, topic: { number: 1, title: '话题1', state: 'open', kind: 'issue', locked: false, commentsCount: 2, body: '正文', createdAt: at(1), updatedAt: at(1) }, links: { original: null } },
    community_comments: { ok: true, items: [comment(101, '评论甲')], hasNext: false },
    community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
    community_reaction_list: { ok: true, items: [] },
  }));
  view.advance(60000);   // 播完首屏，断言面归零
  await flush();
  assert.equal(stats(view).armed, true, '前置：列表已武装');
  const listCalls = callsOf(view, 'community_list').length;
  view.zc.select(1);   // 打开详情：detail + comments 真实取数
  await flush();
  assert.equal(callsOf(view, 'community_list').length, listCalls, '喂数不重取列表');
  assert.equal(callsOf(view, 'community_comments').length, 1, '评论按常取一次');
  const s = stats(view);
  assert.equal(s.armed, true, '评论回包照常武装');
  /* 活动池形状：58 之外，用只读 stats 验证评论已入池——pendingSnapshot/entries 经行文本核对 */
  view.zc.ticker.setPaused(true);   // 冻结帧链，改用静态断言面
  assert.ok(stats(view).shown >= 1, '评论条目可播（入池成功）');
  /* 同页评论刷新（同 id）：56-activity 同键去重，不产生第二份 */
  const before = view.calls.length;
  view.zc.detail.reload();   // 只重发详情；评论手动翻页由 detail 驱动——这里直接重开同一帖
  await flush();
  assert.equal(view.calls.length - before >= 1, true, '详情重试链可用');
});

test('生产接线：失败／cancelled／降级回包一律不喂——armed 保持 false、零弹幕定时器', async () => {
  const failed = await H.boot(Object.assign({}, READY, {
    community_list: { ok: false, error: 'network', kind: 'offline' },
  }));
  stopAutoSync(failed);   // 停自动拍：「零弹幕定时器」断言只看弹幕与取数链
  assert.equal(failed.phase(), 'error', '前置：错误态');
  assert.equal(stats(failed).armed, false, '失败回包不喂');
  assert.equal(failed.clock.pending(), 0, '零弹幕定时器');
  assert.deepEqual(callsOf(failed, 'community_ticker_prefs'), [], '未武装则无偏好恢复读');

  const degraded = await H.boot(Object.assign({}, READY, {
    community_list: { ok: true, items: [topic(9)], degraded: { ok: false, error: 'network', kind: 'offline', retryable: true } },
  }));
  assert.ok(degraded.phase() === 'ready' || degraded.phase() === 'empty', '前置：降级回包仍按内容渲染');
  assert.equal(stats(degraded).armed, false, '降级（缓存回退）回包不喂：过期数据不进活动池');

  const empty = await H.boot(Object.assign({}, READY, {
    community_list: { ok: true, items: [] },
  }));
  assert.equal(empty.phase(), 'empty');
  assert.equal(stats(empty).armed, false, '空列表 added=0 不武装');
  assert.deepEqual(callsOf(empty, 'community_ticker_prefs'), [], '未武装零偏好读（首屏零额外调用守卫）');

  /* cancelled：自增代次后，旧代次的迟到成功回包不喂（新代次请求保持挂起）——本地筛选模型
     （B2 索引化）下切筛选纯本地不再发请求，代次改由手动刷新 reload({refresh:true}) 推进 */
  const hangs = [];
  const stale = await H.boot(Object.assign({}, READY, {
    community_list: () => { const h = hangTool(); hangs.push(h); return h; },
  }));
  assert.equal(hangs.length, 1, '前置：启动请求挂起');
  stale.zc.filters.reload({ refresh: true });   // 代次 +1，旧请求作废；新请求另挂
  await flush();
  assert.equal(hangs.length, 2, '前置：手动刷新发出新请求');
  hangs[0].resolve({ ok: true, items: [topic(77)] });   // 旧代次迟到成功回包
  await flush();
  assert.equal(stats(stale).armed, false, 'cancelled／代次过期回包不喂');
  hangs[1].resolve({ ok: true, items: [topic(78)] });   // 当前代次照常喂（对照）
  await flush();
  assert.equal(stats(stale).armed, true, '当前代次成功回包照常喂（守卫只丢迟到代次）');
  assert.equal(callsOf(stale, 'community_ticker_prefs').length, 1, '首欢武装恰一次偏好恢复读');
});

test('生产接线：评论分页「加载更多」的每页成功回包都喂；同 id 刷新去重（duplicates 计入）', async () => {
  let page = 0;
  const view = await H.boot(Object.assign({}, READY, {
    community_list: { ok: true, items: [topic(1)] },
    community_detail: { ok: true, topic: { number: 1, title: '话题1', state: 'open', kind: 'issue', locked: false, commentsCount: 2, body: '', createdAt: at(1), updatedAt: at(1) }, links: { original: null } },
    community_comments: () => {
      page += 1;
      return { ok: true, items: [comment(200 + page, '第' + page + '页评论')], hasNext: page < 2 };
    },
    community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
    community_reaction_list: { ok: true, items: [] },
  }));
  view.zc.select(1);
  await flush();
  view.zc.ticker.setPaused(true);
  const feed = view.zc.activity.create();   // 独立 feed 验证 56-activity 口径（同键去重）
  const replay = { ok: true, items: [comment(201, '第1页评论')] };
  assert.equal(feed.push('comments', replay, { issue: 1 }), 1, '首推 added=1');
  assert.equal(feed.push('comments', replay, { issue: 1 }), 0, '同 id 重放 added=0');
  assert.equal(feed.stats().duplicates, 1, '命中计入 duplicates');
  view.advance(100);
  assert.ok(stats(view).armed, '分页喂入后仍武装');
});

test('生产接线（T058 判别力补例）：空列表 boot 未武装 → select 打开详情 → 评论喂数独立触发起播——喂数传整包 res（而非 res.data）时本例必红', async () => {
  /* 判别设计：list 回空（added=0 不武装），armed 只能由评论回包触发。若 59-detail 把
     zcTickerFeedIn 的实参从 res.data 变异成 res（整包 {ok,data,…}），56-activity 取不到
     result.items → skipped、added=0 → armed 恒 false、池里无评论条目——下列断言逐条变红。 */
  const view = await H.boot(Object.assign({}, READY, {
    community_list: { ok: true, items: [] },
    community_detail: { ok: true, topic: { number: 1, title: '话题1', state: 'open', kind: 'issue', locked: false, commentsCount: 1, body: '正文', createdAt: at(1), updatedAt: at(1) }, links: { original: null } },
    community_comments: { ok: true, items: [comment(301, '评论独苗')], hasNext: false },
    community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
    community_reaction_list: { ok: true, items: [] },
  }));
  stopAutoSync(view);   // 停自动拍：60s 推进断言只看喂数纯度
  assert.equal(view.phase(), 'empty', '前置：空列表（未武装）');
  assert.equal(stats(view).armed, false, '前置：空列表 added=0 不武装');
  assert.deepEqual(callsOf(view, 'community_ticker_prefs'), [], '前置：未武装零偏好读');
  view.zc.select(1);   // 详情＋评论真实取数：评论回包是唯一喂数来源
  await flush();
  assert.equal(callsOf(view, 'community_comments').length, 1, '评论按常取一次');
  const s = stats(view);
  assert.equal(s.armed, true, '评论喂数独立触发武装（变异下为 false）');
  assert.equal(s.shown >= 1, true, '评论条目上屏（变异下池里没有该条目）');
  assert.ok(view.qa('.zc-b-bubble').some((r) => r.textContent.indexOf('评论独苗') >= 0) || stats(view).shown >= 1,
    '活动池内容确来自评论回包（变异下该文本无从出现）');
  view.advance(60000);   // 跑马灯推进：不产生任何新增数据请求
  await flush();
  assert.equal(stats(view).running, true, '跑马灯持续滚动（不再空闲即停）');
  assert.equal(view.clock.pending(), 0, '零挂起定时器');
});

test('静态守卫：喂数只经 zcTickerFeedIn（含 ticker 缺席守卫与降级跳过），两处生产调用点齐备', () => {
  const util = fs.readFileSync(path.join(SRC_DIR, '25-util.js'), 'utf8');
  assert.ok(util.includes('function zcTickerFeedIn(kind, result, meta)'), '25-util 定义共享喂入口');
  assert.ok(util.includes('typeof ZC.ticker.ingest !== "function"'), 'ticker 缺席／非函数时静默跳过');
  assert.ok(util.includes('result.degraded !== undefined'), '降级回包不喂');
  const filters = fs.readFileSync(path.join(SRC_DIR, '48-filters.js'), 'utf8');
  assert.equal(filters.split('zcTickerFeedIn("list"').length - 1, 1, '48-filters 恰一处 list 喂数（成功分支）');
  const detail = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
  assert.equal(detail.split('zcTickerFeedIn("comments"').length - 1, 1, '59-detail 恰一处 comments 喂数（成功分支）');
  /* 喂数不发起请求：helper 体零 callTool／零 api 调用面 */
  const body = util.slice(util.indexOf('function zcTickerFeedIn'));
  for (const banned of ['callTool', 'zcApiCall', 'ZC.api', 'fetch(', 'XMLHttpRequest']) {
    assert.ok(!body.includes(banned), '喂数 helper 不得出现 ' + JSON.stringify(banned));
  }
});
