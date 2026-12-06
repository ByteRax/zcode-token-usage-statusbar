'use strict';
/* tests/extension-view-assets-items.test.cjs —— 条目区（界面分册 §13）的离线回归。
 * 被测对象：plugins/zcode-token-usage-statusbar/extension-view-assets.js 里 src/assets-view/60-items.js 的行为：
 * 三种布局的行高与 perRow、虚拟化窗口、时间线分组与折叠、选择与键盘、滚动分页与哨兵、
 * 卡片与列表行内容、语言切换、恶意文件名只作文本。
 * 夹具与合成数据来自 tests/helpers/assets-view-harness.cjs；框架区与预览模块的内部实现不在本文件断言范围。 */

const assert = require('node:assert/strict');

const H = require('./helpers/assets-view-harness.cjs');
const { test, flush, snap, asset, assets, page, NO_SESSIONS, readyTools, boot, callsOf, lastCall, setViewport } = H;

/* 与 harness 的 setViewport 配套：真实浏览器里 saItems 自己的 ResizeObserver 会在容器尺寸变化后触发；
 * 离线桩不会自动回调，这里手动补一拍（几何没变时它自己会跳过）。 */
function resize(view, width) {
  setViewport(view, width);
  const observer = view.mods.saItems.resizeObserver;
  if (observer && typeof observer.fn === 'function') observer.fn();
}
function rowsOf(view) { return view.mods.saItems.rows; }
function mountedIds(view) {
  return view.mounted().map((row) => (row.getAttribute('data-sa-group') !== null ? 'head:' + row.getAttribute('data-sa-group') : row.firstChild && row.firstChild.getAttribute('data-sa-id') || row.getAttribute('data-sa-id')));
}
function itemAt(view, id) { return view.doc.querySelectorAll('[data-sa-id="' + id + '"]')[0] || null; }
function timelineTools(items, overrides) {
  return Object.assign({
    assets_snapshot: () => snap(),
    assets_list: () => page(items),
    assets_sessions: () => NO_SESSIONS,
  }, overrides || {});
}

/* ======================================================================
 * 行高常量与 perRow（界面分册 §13 的表）
 * ====================================================================== */
test('四种验收宽度的 perRow 与卡片宽：320/450 两列、760 四列、1280 六列，卡片不小于 140 不大于 220', async () => {
  const view = await boot(readyTools(assets(12)));
  const items = view.mods.saItems;
  [[320, 2, 145, 177], [450, 2, 210, 217], [760, 4, 176.5, 196], [1280, 6, 201, 212]].forEach(([width, per, card, rowH]) => {
    resize(view, width);
    assert.equal(items.perRow, per, width + ' 的列数');
    assert.ok(Math.abs(items.cardW - card) < 0.01, width + ' 的卡片宽，实际 ' + items.cardW);
    assert.equal(items.rowH, rowH, width + ' 的行高');
    assert.ok(items.cardW >= 140 && items.cardW <= 220, width + ' 卡片宽在 140–220 之间');
    const pad = width < 600 ? 20 : 24;
    assert.ok(per * items.cardW + (per - 1) * 10 <= width - pad + 0.01, width + ' 一行总宽不超出容器内容宽');
    const row = view.q('.sa-gridrow');
    assert.equal(row.style.getPropertyValue('height'), rowH + 'px', width + ' 行内联高度与常量一致');
    const cardNode = view.q('.sa-card');
    assert.equal(cardNode.style.getPropertyValue('width'), items.cardW + 'px', width + ' 卡片内联宽度');
    assert.equal(view.q('.sa-thumb').style.getPropertyValue('height'), Math.round(items.cardW * 10 / 16) + 'px', width + ' 缩略图高 = 卡片宽 × 10/16');
  });
});

test('列表行高 48、表头 32；时间线分组头带组间距、条目行 48——行高都写在内联 height', async () => {
  const view = await boot(readyTools(assets(4)));
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const rows = rowsOf(view);
  assert.equal(rows[0].kind, 'head');
  assert.equal(view.q('.sa-row-head').style.getPropertyValue('height'), '32px');
  assert.equal(view.q('.sa-listrow').closest('.sa-row').style.getPropertyValue('height'), '48px');
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const tlRows = rowsOf(view);
  assert.equal(tlRows[0].kind, 'tlhead');
  assert.equal(tlRows[0].h, 46, '分组头行高 = 36 + 组间距 10');
  assert.equal(view.q('.sa-tl-head').style.getPropertyValue('height'), '46px');
  assert.equal(view.q('.sa-tl-head').style.getPropertyValue('padding-top'), '10px');
  const tlItem = view.q('.sa-tl-item');
  assert.equal(tlItem.style.getPropertyValue('height'), '48px');
  assert.equal(tlItem.style.getPropertyValue('transform'), 'translateY(46px)', '首条时间线条目排在分组头之后');
});

test('网格几何变化时行重建：窗格同分档拉伸后卡片宽度更新；几何没变不重建', async () => {
  const view = await boot(readyTools(assets(6)));
  const before = itemAt(view, 'a0');
  resize(view, 415);
  assert.ok(itemAt(view, 'a0') === before, '几何没变：节点原样保留');
  resize(view, 320);
  assert.ok(itemAt(view, 'a0') !== before, '容器变窄：网格行按新几何重建');
  assert.equal(itemAt(view, 'a0').style.getPropertyValue('width'), '145px');
  resize(view, 450);
  assert.equal(itemAt(view, 'a0').style.getPropertyValue('width'), '210px', '同分档（450 也是窄屏）拉伸后卡片宽度跟着变');
});

/* ======================================================================
 * 虚拟化
 * ====================================================================== */
test('虚拟化：只挂载滚动窗口上下 600 像素内的行，滚动后挂载集跟着走；布局切换不取数', async () => {
  let listCalls = 0;
  const tools = timelineTools(assets(120));
  const rawList = tools.assets_list;
  tools.assets_list = (input) => { listCalls += 1; return rawList(input); };
  const view = await boot(tools, { width: 450 });
  view.viewport(450, 743);
  await flush();
  assert.equal(listCalls, 1, '启动只取了一页');
  const topIds = mountedIds(view);
  assert.ok(topIds.length < 60, '挂载行数远小于总行数（121 行），实际 ' + topIds.length);
  assert.ok(topIds.indexOf('a0') >= 0, '顶部行在窗口内');
  const total = rowsOf(view).reduce((sum, row) => sum + row.h, 0);
  view.contentHeight(total + 100);
  view.scrollTo(2000);
  await flush();
  assert.ok(mountedIds(view).indexOf('a12') >= 0, '视口上方 600 像素过扫内的行（第 7 行，a12）仍挂载');
  view.scrollTo(total - 800);
  await flush();
  const bottomIds = mountedIds(view);
  assert.ok(bottomIds.length < 60, '滚动后挂载行数仍有界');
  assert.ok(bottomIds.indexOf('a0') < 0, '顶部行已卸载');
  assert.ok(bottomIds.indexOf('a118') >= 0 || bottomIds.indexOf('a119') >= 0, '底部行已挂载');
  assert.equal(listCalls, 1, '没有游标时滚动不取数');
  const callsBefore = listCalls;
  view.click('[data-sa-set-layout="list"]');
  await flush();
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  assert.equal(listCalls, callsBefore, '布局切换不重取数据');
  const canvasHeight = Number(view.el('sa-canvas').style.getPropertyValue('height').replace('px', ''));
  const totalNow = rowsOf(view).reduce((sum, row) => sum + row.h, 0);
  assert.ok(Math.abs(canvasHeight - totalNow) < 1, '画布高度 = 全部行高之和');
});

test('布局切换重建行结构：列表 ↔ 时间线不复用旧结构的节点，末行标记跟着行走', async () => {
  const items = [
    asset(0, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 30 }),
    asset(1, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 20 }),
    asset(2, { sessionId: 's2', sessionTitle: 'Beta', lastSeenAt: H.T0 + 10 }),
  ];
  const view = await boot(timelineTools(items));
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const listRow = itemAt(view, 'a1');
  assert.equal(listRow.parentElement.className, 'sa-row sa-row-item', '列表行直接坐在普通行上');
  assert.ok(itemAt(view, 'a2').closest('.sa-row').classList.contains('sa-row-last'), '回包末行带末行类');
  assert.equal(itemAt(view, 'a1').closest('.sa-row').classList.contains('sa-row-last'), false, '非末行没有末行类');
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const tlRow = itemAt(view, 'a1');
  assert.equal(tlRow.parentElement.className, 'sa-tlcell', '时间线行包在分组单元里');
  assert.ok(tlRow.closest('.sa-tlrow'), '外层是时间线行');
  assert.ok(tlRow.closest('.sa-tlrow').classList.contains('sa-tl-item'));
  const lastTl = itemAt(view, 'a1').closest('.sa-tlrow');
  assert.ok(lastTl.classList.contains('sa-tl-last'), '组内末行带时间线末行类');
  assert.equal(itemAt(view, 'a0').closest('.sa-tlrow').classList.contains('sa-tl-last'), false, '组内非末行没有末行类');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const backToList = itemAt(view, 'a1');
  assert.equal(backToList.parentElement.className, 'sa-row sa-row-item', '切回列表：时间线的旧结构不复用');
  assert.equal(backToList.closest('.sa-tlcell'), null, '不再包在分组单元里');
});

test('距末尾两屏以内触发取下一页：一半视口的余量要触发，三屏以外不触发', async () => {
  const tools = timelineTools(assets(3));
  tools.assets_list = (input) => (input.cursor ? page([asset(50)], null) : page(assets(3), 'c1'));
  const view = await boot(tools);
  view.viewport(450, 300);
  view.contentHeight(3000);
  view.scrollTo(2350);   // 距底 650 < 两屏 600×2 之内? 距末尾 = 3000-2350-300 = 350 ≤ 600：触发
  await flush();
  assert.equal(view.state().items.length, 4, '距末尾不到两屏：取了下一页');
  const tools2 = timelineTools(assets(3));
  tools2.assets_list = (input) => (input.cursor ? page([asset(50)], null) : page(assets(3), 'c1'));
  const far = await boot(tools2);
  far.viewport(450, 300);
  far.contentHeight(3000);
  far.scrollTo(1500);   // 距末尾 = 3000-1500-300 = 1200 > 600：不触发
  await flush();
  assert.equal(far.state().items.length, 3, '距末尾超过两屏：不取');
});

test('选中项滚出窗口卸载、滚回来重挂后选中状态还在', async () => {
  const view = await boot(readyTools(assets(120)), { width: 450 });
  view.viewport(450, 743);
  await flush();
  view.click('[data-sa-id="a2"]');
  await flush();
  assert.equal(view.state().selectedId, 'a2');
  view.contentHeight(6000);
  view.scrollTo(4800);
  await flush();
  assert.equal(itemAt(view, 'a2'), null, '选中项已随窗口卸载');
  assert.equal(view.state().selectedId, 'a2', '状态里的选中不动');
  view.scrollTo(0);
  await flush();
  const card = itemAt(view, 'a2');
  assert.ok(card, '重新挂载');
  assert.ok(card.classList.contains('sa-selected'), '重挂后仍有选中类');
  assert.equal(card.getAttribute('aria-selected'), 'true', '重挂后 aria-selected 为 true');
});

/* ======================================================================
 * 滚动分页与末尾哨兵
 * ====================================================================== */
test('末尾哨兵只在还有下一页时出现；取下一页期间显示加载中文案', async () => {
  let release = null;
  const tools = timelineTools(assets(3));
  tools.assets_list = (input) => {
    if (!input.cursor) return page(assets(3), 'c1');
    return new Promise((resolve) => { release = resolve; });
  };
  const view = await boot(tools);
  assert.equal(view.qa('.sa-more').length, 1, '还有下一页：哨兵行存在');
  assert.equal(view.q('.sa-more').textContent, '', '不在加载中时哨兵没有文字');
  view.contentHeight(500);
  view.scrollTo(500);
  await flush();
  assert.equal(view.state().moreLoading, true, '距末尾两屏内触发取下一页');
  assert.equal(view.q('.sa-more').textContent, '加载中…');
  release(page([asset(50)], null));
  await flush();
  assert.equal(view.qa('.sa-more').length, 0, '取完最后一页：哨兵消失');
  assert.equal(view.state().items.length, 4);
});

test('筛选与排序变化回到顶部；选中项不在新结果里才取消；同代际刷新保持滚动位置', async () => {
  let done = false;
  const all = () => {
    const out = assets(done ? 60 : 40);
    out.forEach((a, i) => { a.type = i < 10 ? 'image' : 'document'; });
    return out;
  };
  const tools = {
    assets_snapshot: () => snap(done ? {} : { progress: { state: 'scanning', doneSessions: 2, totalSessions: 6, discoveredAssets: 40 } }),
    // 照数据层的行为：类型筛选只留该类型的资源
    assets_list: (input) => {
      const type = input.filter && input.filter.type;
      const out = all();
      return page(type ? out.filter((a) => a.type === type) : out, null, { complete: done });
    },
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools, { width: 450 });
  view.viewport(450, 743);
  await flush();
  view.click('[data-sa-set-layout="list"]');
  await flush();
  view.contentHeight(2200);
  view.scrollTo(900);
  await flush();
  view.click('[data-sa-id="a5"]');
  await flush();
  assert.equal(view.state().selectedId, 'a5');
  // 筛选变化：回顶；选中项仍在新结果里（图片）就保留
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(view.el('sa-scroll').scrollTop, 0, '筛选变化后回到滚动顶部');
  assert.equal(view.state().selectedId, 'a5', '选中项仍在新结果里就保留');
  // 选中项不在新结果里才取消
  view.click('[data-sa-type="document"]');
  await flush();
  assert.equal(view.state().selectedId, '', '选中项不在新结果里就取消');
  // 同代际刷新（扫描完成）：滚动与选中保留
  view.click('[data-sa-type=""]');
  await flush();
  view.contentHeight(3400);
  view.scrollTo(800);
  await flush();
  view.click('[data-sa-id="a7"]');
  await flush();
  done = true;
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().items.length, 60);
  assert.equal(view.el('sa-scroll').scrollTop, 800, '同代际刷新保持滚动位置');
  assert.equal(view.state().selectedId, 'a7', '同代际刷新保留仍然存在的选中项');
});

/* ======================================================================
 * 时间线分组与折叠
 * ====================================================================== */
test('项目范围按主会话分组：键是 sessionId、显示名是 sessionTitle，组间按组内最新时间降序', async () => {
  const T = H.T0;
  const items = [
    asset(0, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: T + 100 }),
    asset(1, { sessionId: 's2', sessionTitle: 'Beta', lastSeenAt: T + 300 }),
    asset(2, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: T + 500 }),
    asset(3, { sessionId: 's3', sessionTitle: 'Beta', lastSeenAt: T + 50 }),      // 同名不同会话：不并组
    asset(4, { sessionId: '', sessionTitle: '', lastSeenAt: T + 10 }),            // 没有主会话：退回标题（空→未命名）
  ];
  const view = await boot(timelineTools(items));
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const heads = view.qa('[data-sa-group]');
  assert.equal(heads.length, 4, 's1、s2、s3、未命名共四组');
  const labels = heads.map((head) => head.querySelector('.sa-tltitle').textContent);
  assert.deepEqual(labels, ['Alpha', 'Beta', 'Beta', '未命名会话'], '按组内最新时间降序（s1 最新 500 > s2 300 > s3 50 > 未命名 10）；空标题落到未命名');
  const keys = heads.map((head) => head.getAttribute('data-sa-group'));
  assert.ok(keys[1] !== keys[2], '同名不同 sessionId 是两个分组键');
  const counts = heads.map((head) => head.querySelector('.sa-tlcount').textContent);
  assert.deepEqual(counts, ['2 个资源', '1 个资源', '1 个资源', '1 个资源']);
});

test('会话范围按日期分组：今天、昨天在前，其余按日期；组内保持当前排序', async () => {
  const noon = new Date(); noon.setHours(12, 0, 0, 0);   // 锚定本地正午：墙钟相对偏移在 0 点附近会跨日（满载全量里假红过）
  const now = noon.getTime();
  const items = [
    asset(0, { lastSeenAt: now - 3 * 86400000 }),   // 三天前
    asset(1, { lastSeenAt: now - 2 * 3600000 }),    // 今天早上
    asset(2, { lastSeenAt: now - 3600000 }),        // 今天更近
    asset(3, { lastSeenAt: now - 26 * 3600000 }),   // 昨天
  ];
  const tools = timelineTools(items);
  tools.assets_snapshot = () => snap({ scope: { kind: 'session', label: 'One Session', sessions: 1, membersComplete: true } });
  const view = await boot(tools);
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const heads = view.qa('[data-sa-group]');
  assert.equal(heads.length, 3, '今天、昨天、三天前共三组');
  const labels = heads.map((head) => head.querySelector('.sa-tltitle').textContent);
  assert.equal(labels[0], '今天');
  assert.equal(labels[1], '昨天');
  assert.ok(/^(\d{2}-\d{2}|\d{4}-\d{2}-\d{2})$/.test(labels[2]), '更早的组用日期做标题：' + labels[2]);
  const flat = rowsOf(view);
  const firstGroupIds = [];
  for (let i = 1; i < flat.length && flat[i].kind === 'row'; i += 1) firstGroupIds.push(flat[i].asset.assetId);
  assert.deepEqual(firstGroupIds, ['a1', 'a2'], '组内沿用当前排序（这里是回包顺序），不自行按时间重排');
});

test('分组可折叠：折叠后组内行卸载、后续行偏移正确、展开恢复；换代际后折叠记忆清空', async () => {
  let generation = 7;
  const items = [
    asset(0, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 400 }),
    asset(1, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 300 }),
    asset(2, { sessionId: 's2', sessionTitle: 'Beta', lastSeenAt: H.T0 + 200 }),
    asset(3, { sessionId: 's2', sessionTitle: 'Beta', lastSeenAt: H.T0 + 100 }),
  ];
  const tools = timelineTools(items);
  tools.assets_snapshot = () => snap({ generation });
  tools.assets_list = () => page(items, null, { generation });
  const view = await boot(tools);
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  assert.equal(rowsOf(view).length, 6, '两个分组头 + 四条');
  const firstHead = view.q('[data-sa-group]');
  const secondHead = view.qa('[data-sa-group]')[1];
  const secondTop = Number(secondHead.closest('.sa-row').style.getPropertyValue('transform').replace('translateY(', '').replace('px)', ''));
  assert.equal(secondTop, 46 + 48 * 2, '展开时第二组排在第一组之后');
  firstHead.fire('click', {});
  await flush();
  const headAfter = view.q('[data-sa-group]');
  assert.equal(headAfter.getAttribute('data-sa-group'), firstHead.getAttribute('data-sa-group'), '折叠后分组头还在');
  assert.equal(headAfter.getAttribute('aria-expanded'), 'false', 'aria-expanded 同步');
  assert.ok(headAfter.closest('.sa-tlrow').classList.contains('sa-collapsed'), '折叠标记类落在分组头行上');
  assert.equal(rowsOf(view).length, 4, '折叠组的三行（头+两条）变一组头一行');
  assert.equal(view.qa('[data-sa-id]').length, 2, '只剩第二组的两条');
  const secondAfter = view.qa('[data-sa-group]')[1];
  const secondTopAfter = Number(secondAfter.closest('.sa-row').style.getPropertyValue('transform').replace('translateY(', '').replace('px)', ''));
  assert.equal(secondTopAfter, 46, '折叠后第二组的偏移 = 分组头行高');
  headAfter.fire('click', {});
  await flush();
  assert.equal(view.qa('[data-sa-id]').length, 4, '再点展开恢复');
  // 键盘也能折叠
  const head4 = view.qa('[data-sa-group]')[0];
  view.key(head4, ' ');
  assert.equal(rowsOf(view).length, 4, '空格折叠分组');
  assert.equal(view.qa('[data-sa-group]')[0].fire('keydown', { key: ' ' }).defaultPrevented, true, '空格默认行为被接管');
  // 换代际（换范围同路径）：折叠记忆清空
  generation = 8;
  view.qa('[data-sa-group]')[0].fire('click', {});
  await flush();
  assert.ok(view.state().groupsCollapsed && Object.keys(view.state().groupsCollapsed).length >= 0);
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().generation, 8);
  assert.equal(Object.keys(view.state().groupsCollapsed).length, 0, '折叠记忆按代际隔离');
  assert.equal(view.qa('[data-sa-id]').length, 4, '新代际里全部展开');
});

/* ======================================================================
 * 选择与键盘
 * ====================================================================== */
test('单击与空格选中并同步详情态；已选中时回车、双击打开预览', async () => {
  const tools = timelineTools(assets(3));
  tools.assets_references = () => ({ generation: 7, items: [], nextCursor: null });
  const view = await boot(tools);
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.equal(view.state().selectedId, 'a1', '单击选中');
  const card = itemAt(view, 'a1');
  assert.ok(card.classList.contains('sa-selected'), '选中类');
  assert.equal(card.getAttribute('aria-selected'), 'true');
  view.key(card, 'Enter');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false, '已选中时回车打开预览');
  view.key(view.q('[data-sa-action="lb-close"]'), 'Escape');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, true);
  assert.equal(view.state().selectedId, 'a1');
  // 未选中的卡片上回车：只选中
  const card2 = itemAt(view, 'a2');
  view.key(card2, 'Enter');
  await flush();
  assert.equal(view.state().selectedId, 'a2', '回车先选中');
  assert.equal(view.el('sa-lightbox').hidden, true, '不直接开预览');
  view.key(itemAt(view, 'a2'), 'Enter');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false, '再按回车开预览');
  view.key(view.q('[data-sa-action="lb-close"]'), 'Escape');
  await flush();
  // 空格选中，且默认滚动被接管
  const spaceEvent = itemAt(view, 'a0').fire('keydown', { key: ' ' });
  assert.equal(spaceEvent.defaultPrevented, true, '空格默认行为被接管');
  assert.equal(view.state().selectedId, 'a0', '空格选中');
  // 双击打开预览
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-lightbox').hidden, false, '双击打开预览');
});

test('列表与时间线：上下键在条目间移动焦点，到头不越界；分组头不参与', async () => {
  const items = [
    asset(0, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 30 }),
    asset(1, { sessionId: 's1', sessionTitle: 'Alpha', lastSeenAt: H.T0 + 20 }),
    asset(2, { sessionId: 's2', sessionTitle: 'Beta', lastSeenAt: H.T0 + 10 }),
  ];
  const view = await boot(timelineTools(items));
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const row1 = itemAt(view, 'a1');
  row1.focus();
  view.key(row1, 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a2'), '下移到下一行');
  view.key(itemAt(view, 'a2'), 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a2'), '到末行不再下移');
  view.key(itemAt(view, 'a2'), 'ArrowUp');
  assert.ok(view.doc.activeElement === itemAt(view, 'a1'), '上移回来');
  view.key(itemAt(view, 'a1'), 'ArrowLeft');
  assert.ok(view.doc.activeElement === itemAt(view, 'a1'), '列表里左右不动焦点');
  // 时间线：方向键跳过分组头；折叠的组整组跳过
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const first = itemAt(view, 'a0');
  first.focus();
  view.key(first, 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a1'), '组内下移');
  view.key(itemAt(view, 'a1'), 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a2'), '跨组下移（跳过分组头）');
  view.key(itemAt(view, 'a2'), 'ArrowUp');
  assert.ok(view.doc.activeElement === itemAt(view, 'a1'));
  // 折叠第一组后从第二组往上：焦点不进折叠组
  const head = view.q('[data-sa-group]');
  head.fire('click', {});
  await flush();
  const beta = itemAt(view, 'a2');
  beta.focus();
  view.key(beta, 'ArrowUp');
  assert.ok(view.doc.activeElement === itemAt(view, 'a2'), '上面的组已折叠：焦点留在原地不越界');
});

test('网格四向移动：跨行保持列、行尾不越界、首末行到头停住', async () => {
  const view = await boot(readyTools(assets(7)), { width: 450 });   // 两列，共 4 行（最后一行 1 张）
  view.viewport(450, 743);
  await flush();
  const card0 = itemAt(view, 'a0');
  card0.focus();
  view.key(card0, 'ArrowRight');
  assert.ok(view.doc.activeElement === itemAt(view, 'a1'), '右移');
  view.key(itemAt(view, 'a1'), 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a3'), '下移保持列');
  view.key(itemAt(view, 'a3'), 'ArrowLeft');
  assert.ok(view.doc.activeElement === itemAt(view, 'a2'), '左移');
  view.key(itemAt(view, 'a2'), 'ArrowUp');
  assert.ok(view.doc.activeElement === itemAt(view, 'a0'), '上移保持列');
  const card6 = itemAt(view, 'a6');
  card6.focus();
  view.key(card6, 'ArrowDown');
  assert.ok(view.doc.activeElement === itemAt(view, 'a6'), '末行下移停住');
  view.key(card6, 'ArrowRight');
  assert.ok(view.doc.activeElement === itemAt(view, 'a6'), '行尾右移停住');
  view.key(card6, 'Home');
  assert.ok(view.doc.activeElement === itemAt(view, 'a0'), 'Home 到第一个条目');
  view.key(itemAt(view, 'a0'), 'ArrowUp');
  assert.ok(view.doc.activeElement === itemAt(view, 'a0'), '首行上移停住');
  view.key(itemAt(view, 'a0'), 'ArrowLeft');
  assert.ok(view.doc.activeElement === itemAt(view, 'a0'), '行首左移停住');
  view.key(itemAt(view, 'a0'), 'End');
  assert.ok(view.doc.activeElement === itemAt(view, 'a6'), 'End 到最后一个条目');
  view.key(itemAt(view, 'a6'), 'Home');
  assert.ok(view.doc.activeElement === itemAt(view, 'a0'), 'Home 到第一个条目');
});

/* ======================================================================
 * 卡片与列表行内容
 * ====================================================================== */
test('卡片：占位图带类型图标与扩展名、引用标签、大小·来源、项目范围的会话行、时间行；不可用有警示', async () => {
  const T = H.T0;
  const items = [
    asset(0, { name: 'design-spec-v2.md', referenceCount: 3, sizeBytes: 1000, source: 'upload', lastSeenAt: T }),
    asset(1, { name: 'no-ext', availability: 'missing', sessionId: 's1', sessionTitle: 'Session One' }),
    asset(2, { name: 'photo.png', type: 'image', mime: 'image/png', referenceCount: 1 }),
  ];
  const view = await boot(timelineTools(items));
  const card0 = itemAt(view, 'a0');
  assert.equal(card0.getAttribute('role'), 'button');
  assert.equal(card0.getAttribute('tabindex'), '0');
  assert.equal(card0.getAttribute('aria-label'), 'design-spec-v2.md', '卡片的可访问名称是完整文件名');
  assert.equal(card0.querySelector('.sa-fname').title, 'design-spec-v2.md', '文件名 title 给全文');
  const art0 = card0.querySelector('.sa-fileart');
  assert.ok(art0, '非图片（或不可用图片）走占位图');
  assert.ok(art0.querySelector('svg'), '占位图里有类型图标');
  assert.equal(art0.querySelector('.sa-fileart-caption').textContent, 'MD', '占位图标注扩展名');
  assert.equal(card0.querySelector('.sa-tag').textContent, '3 次引用');
  assert.ok(card0.querySelector('.sa-tag').classList.contains('sa-num'), '标签数字 tabular');
  const metaLines = card0.querySelectorAll('.sa-meta-line');
  assert.equal(metaLines.length, 2, '大小·来源一行 + 项目范围的会话标题一行');
  assert.equal(metaLines[0].textContent, '1000 B · 用户上传');
  assert.equal(metaLines[1].textContent, 'Session One');
  assert.ok(card0.querySelector('.sa-meta-end .sa-num').textContent.length > 0, '末行有时间');
  assert.equal(card0.querySelectorAll('.sa-warn-text').length, 0, '可用资源没有警示');
  const card1 = itemAt(view, 'a1');
  assert.equal(card1.querySelector('.sa-tag').textContent, '不可用');
  assert.ok(card1.querySelector('.sa-tag').classList.contains('sa-tag-warn'), '不可用标签用警示色');
  const warns = card1.querySelectorAll('.sa-warn-text');
  assert.equal(warns.length, 1, '末行的可用性说明是警示文字（标签用 sa-tag-warn）');
  assert.equal(warns[0].textContent, '缺失');
  const card2 = itemAt(view, 'a2');
  const thumbBox = card2.querySelector('.sa-thumb');
  assert.ok(thumbBox, '卡片有缩略图区');
  assert.equal(thumbBox.style.getPropertyValue('height'), Math.round(view.mods.saItems.cardW * 10 / 16) + 'px');
  assert.ok(card2.querySelector('[data-sa-thumb="a2"]'), '缩略图管线交接的 media 子层带着资源 id');
  // 缩略图管线跑一拍：占位只重画 media 子层，.sa-thumb 区与左下角的引用标签必须原样保留
  view.advance(32);
  await flush();
  [itemAt(view, 'a0'), card1, card2].forEach((card, index) => {
    const area = card.querySelector('.sa-thumb');
    assert.ok(area.classList.contains('sa-thumb'), '管线渲染后缩略图区仍有 .sa-thumb 类（第 ' + index + ' 张）');
    assert.ok(area.querySelector('.sa-tag'), '管线渲染后引用标签还在（第 ' + index + ' 张）');
    const media = area.querySelector('[data-sa-thumb]');
    assert.ok(media.classList.contains('sa-thumb-media'), '管线只改写 media 子层（第 ' + index + ' 张）');
  });
  assert.equal(card1.querySelector('.sa-tag').textContent, '不可用', '管线渲染后警示标签文案不变');
  const note = card2.querySelector('[data-sa-thumb] .sa-fileart-note');
  assert.ok(note, '缩略图失败时占位图改写成原因');
  assert.equal(note.textContent, '缩略图暂不可用');
});

test('列表行：表头六列、行内五列与文件列；会话范围也有会话列；窄屏规则留给样式分片', async () => {
  const view = await boot(readyTools(assets(2)));
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const headCols = view.qa('.sa-listhead .sa-col');
  assert.equal(headCols.length, 6);
  assert.deepEqual(headCols.map((col) => col.textContent), ['名称', '来源', '会话', '大小', '时间', '状态']);
  const row = itemAt(view, 'a0');
  assert.equal(row.getAttribute('aria-label'), 'notes-0.md');
  assert.ok(row.querySelector('.sa-listfile svg'), '文件列有类型图标');
  assert.equal(row.querySelector('.sa-fname').textContent, 'notes-0.md');
  assert.equal(row.querySelector('.sa-listsub').textContent, '1 次引用');
  const cols = row.querySelectorAll('.sa-col');
  assert.equal(cols.length, 5, '来源/会话/大小/时间/状态五列');
  assert.equal(cols[0].textContent, '用户上传');
  assert.equal(cols[1].textContent, 'Session One');
  assert.equal(cols[2].textContent, '1000 B');
  assert.ok(cols[2].classList.contains('sa-num') && cols[3].classList.contains('sa-num'), '大小与时间 tabular');
  assert.equal(cols[4].textContent, '可用');
  assert.equal(row.querySelectorAll('.sa-col-status').length, 1);
});

test('时间线行：也有状态列（宽屏五列），缺失资源显示缺失；分组头的可访问名称是分组名与计数', async () => {
  const items = [
    asset(0, { sessionId: 's1', sessionTitle: 'Alpha', availability: 'missing' }),
    asset(1, { sessionId: 's1', sessionTitle: 'Alpha' }),
  ];
  const view = await boot(timelineTools(items));
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const missingRow = itemAt(view, 'a0');
  assert.equal(missingRow.querySelectorAll('.sa-col-status').length, 1, '时间线行带状态列');
  assert.equal(missingRow.querySelector('.sa-col-status').textContent, '缺失');
  assert.ok(missingRow.querySelector('.sa-col-status').classList.contains('sa-warn-text'));
  assert.equal(itemAt(view, 'a1').querySelector('.sa-col-status').textContent, '可用');
  const head = view.q('[data-sa-group]');
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.ok(head.textContent.indexOf('Alpha') >= 0 && head.textContent.indexOf('2 个资源') >= 0, '分组头内容是分组名与计数（可访问名称来自内容）');
  assert.equal(head.getAttribute('aria-label'), null, '不再用通用文案覆盖可访问名称');
});

test('列表行与时间线行的次要行：已知不可用的资源带「· 缺失」警示，可用与核对前的引用不带；语言切换一起换', async () => {
  // 状态列在中屏（时间线在中屏与窄屏）由样式收起，收起后行里就没有任何提示了；原型的次要行同样带「· 缺失」
  const items = [
    asset(0, { availability: 'missing' }),
    asset(1, { availability: 'unknown' }),
    asset(2, { availability: 'denied' }),
    asset(3),
  ];
  const view = await boot(timelineTools(items));
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const sub = itemAt(view, 'a0').querySelector('.sa-listsub');
  assert.equal(sub.textContent, '1 次引用 · 缺失', '缺失资源的次要行带原因');
  const warn = sub.querySelector('.sa-warn-text');
  assert.equal(warn !== null && warn.textContent, ' · 缺失', '只有后缀带警示色');
  assert.equal(itemAt(view, 'a1').querySelector('.sa-listsub').textContent, '1 次引用', '核对前的引用不算不可用');
  assert.equal(itemAt(view, 'a1').querySelector('.sa-listsub .sa-warn-text'), null, '核对前的引用不带警示');
  assert.equal(itemAt(view, 'a2').querySelector('.sa-listsub').textContent, '1 次引用 · 无权限', '原因照状态列的口径');
  assert.equal(itemAt(view, 'a3').querySelector('.sa-listsub').textContent, '1 次引用', '可用资源只有引用数');
  assert.equal(itemAt(view, 'a3').querySelector('.sa-listsub .sa-warn-text'), null);
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  assert.equal(itemAt(view, 'a0').querySelector('.sa-listsub').textContent, '1 次引用 · 缺失', '时间线行同结构');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(itemAt(view, 'a0').querySelector('.sa-listsub').textContent, '1 use · Missing', '后缀跟着语言切换');
  assert.equal(itemAt(view, 'a3').querySelector('.sa-listsub').textContent, '1 use');
});

/* ======================================================================
 * 语言切换与单复数
 * ====================================================================== */
test('语言切换即时重渲染条目区文案；单复数与来源、状态一起换', async () => {
  const items = [
    asset(0, { referenceCount: 1 }),
    asset(1, { referenceCount: 3 }),
    asset(2, { referenceCount: 2, availability: 'missing' }),
  ];
  const view = await boot(timelineTools(items));
  assert.equal(itemAt(view, 'a0').querySelector('.sa-tag').textContent, '1 次引用');
  assert.equal(itemAt(view, 'a1').querySelector('.sa-tag').textContent, '3 次引用');
  assert.equal(itemAt(view, 'a2').querySelector('.sa-tag').textContent, '不可用');
  view.setContext({ locale: 'en-US' });
  await flush();
  assert.equal(itemAt(view, 'a0').querySelector('.sa-tag').textContent, '1 use', '单数');
  assert.equal(itemAt(view, 'a1').querySelector('.sa-tag').textContent, '3 uses', '复数');
  assert.equal(itemAt(view, 'a2').querySelector('.sa-tag').textContent, 'Unavailable', '警示标签也换语言');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const row = itemAt(view, 'a0');
  assert.equal(row.querySelector('.sa-listsub').textContent, '1 use', '列表行的引用数也换了语言');
  assert.equal(row.querySelector('.sa-col-source').textContent !== '用户上传', true, '来源列换成英文');
  assert.equal(row.querySelector('.sa-col-status').textContent, 'Available', '状态列换成英文');
  view.setContext({ locale: 'zh-CN' });
  await flush();
  assert.equal(itemAt(view, 'a1').querySelector('.sa-listsub').textContent, '3 次引用', '切回中文');
  assert.equal(itemAt(view, 'a2').querySelector('.sa-col-status').textContent, '缺失', '状态列切回中文');
  view.click('[data-sa-set-layout="grid"]');
  await flush();
  assert.equal(itemAt(view, 'a1').querySelector('.sa-tag').textContent, '3 次引用', '切回网格后标签文案正确');
  assert.equal(itemAt(view, 'a2').querySelector('.sa-tag').textContent, '不可用', '切回网格后警示标签正确');
});

/* ======================================================================
 * 骨架屏与 XSS
 * ====================================================================== */
test('扫描中且尚无条目：状态层是 12 个骨架占位；有条目后骨架退场', async () => {
  const scanning = { progress: { state: 'scanning', doneSessions: 2, totalSessions: 6, discoveredAssets: 3 } };
  const view = await boot({
    assets_snapshot: () => snap(scanning),
    assets_list: () => page([], null, { complete: false }),
    assets_sessions: () => NO_SESSIONS,
  });
  assert.equal(view.state().phase, 'loading');
  assert.equal(view.el('sa-overlay').hidden, false);
  assert.equal(view.qa('.sa-skel').length, 12, '12 个骨架占位');
  assert.ok(view.el('sa-overlay').textContent.indexOf('3') >= 0, '骨架旁标出已发现数量');
  const partial = await boot({
    assets_snapshot: () => snap(scanning),
    assets_list: () => page(assets(2), null, { complete: false }),
    assets_sessions: () => NO_SESSIONS,
  });
  assert.equal(partial.state().phase, 'partial');
  assert.equal(partial.el('sa-overlay').hidden, true, '已有条目时状态层整体退场');
});

test('恶意文件名与会话标题在三种布局里都只作文本：不产生新元素、没有属性注入、data-sa-id 只是资源 id', async () => {
  const payload = '"><img src=x onerror=window.__pwned=1><script>window.__pwned=2</script>';
  const items = [
    asset(0, { name: payload }),
    asset(1, { name: 'ok.md', sessionId: 's9', sessionTitle: payload }),
  ];
  const view = await boot(timelineTools(items));
  const check = (label) => {
    const canvas = view.el('sa-canvas');
    ['script', 'img', 'a', 'iframe', 'style'].forEach((tag) => {
      assert.equal(canvas.querySelectorAll(tag).length, 0, label + '：条目区没有 ' + tag + ' 元素');
    });
    const bad = [];
    (function walk(node) {
      (node.children || []).forEach((child) => {
        Object.keys(child.attrs || {}).forEach((name) => {
          if (/^on/i.test(name) || ['href', 'srcdoc', 'formaction', 'action'].indexOf(name) >= 0) bad.push(name + '=' + child.attrs[name]);
        });
        walk(child);
      });
    })(canvas);
    assert.deepEqual(bad, [], label + '：条目区没有事件属性与地址属性');
    const ids = [];
    canvas.querySelectorAll('[data-sa-id]').forEach((node) => ids.push(node.getAttribute('data-sa-id')));
    assert.deepEqual(ids.sort(), ['a0', 'a1'], label + '：data-sa-id 只是资源 id');
    assert.ok(canvas.textContent.indexOf(payload) >= 0, label + '：恶意内容原样作为文本可见');
  };
  check('网格');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  check('列表');
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  check('时间线');
  assert.equal(view.state().selectedId, '', '没有意外选中');
});
