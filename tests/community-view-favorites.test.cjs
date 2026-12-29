'use strict';
/* tests/community-view-favorites.test.cjs —— T065「收藏与历史」（src/community-view/66-favorites.js
 * + 18-css-favorites.js + 59-detail.js 星标 + 52-chrome.js 入口 + 54-list.js 角标 + 20-i18n.js 词条）
 * 的离线回归。夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩
 * + 假时钟 + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物；community_local 全部走假桥，
 * 零真实本地写入、零真实网络。
 * 覆盖（卡面举证对照）：面板三类内容渲染（收藏／最近访问＋已读标记／清除入口）、清除入口两动作分开
 * 且二次确认文案说明后果、离线（取数工具全失败、community_local 正常）下面板仍完整渲染且点收藏行
 * 走详情既有降级、身份切换面板清空重载、星标切换恰一次工具调用且 aria-pressed 同步、休眠语义
 * （boot 与浏览旅程零 community_local 调用，armed 后详情打开补记 touch／markRead）、列表收藏角标、
 * unmount 释放、零周期定时器、静态守卫（分片序、顶层声明、零裸色、词条中英对齐）。
 * 断言写法遵守仓库约定：DOM 一律 assert.ok(a === b) 形态、不固定 sleep（flush / 假时钟）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const at = (hours) => new Date(Date.parse('2026-12-01T00:00:00Z') + hours * 3600000).toISOString();
const topic = (number, over) => Object.assign({
  number, title: '话题' + number, state: 'open', user: 'alice', labels: [], comments: 1,
  created_at: at(1), updated_at: at(2), closed_at: null, draft: false, pull_request: null, html_url: null,
  body: '正文' + number, bodyTruncated: false, bodyLength: 0, kind: 'issue', locked: false,
  author: 'alice', authorAvatar: null, commentsCount: 1, createdAt: at(1), updatedAt: at(2),
}, over || {});
const listOk = (numbers) => ({ ok: true, items: numbers.map((n) => topic(n)), page: 1, perPage: 50, hasNext: false, totalPages: null });
const commentsOk = { ok: true, items: [], page: 1, perPage: 25, hasNext: false, totalPages: null };
const STATUS = { ok: true, inFlight: false, inFlightType: null, auth: 'connected', identityKey: 'user:alice', identity: { login: 'alice', id: 7, avatarUrl: null } };
/* 扩展侧 community_local 的快照形状（get 与全部写动作都带三表；identityKey 供页面识别换号）。 */
const localData = (over) => Object.assign({
  ok: true, identityKey: 'user:alice',
  favorites: [7, 5],
  read: { '5': Date.parse(at(3)), '7': Date.parse(at(4)) },
  recent: [{ issue: 9, ts: Date.parse(at(5)) }, { issue: 5, ts: Date.parse(at(1)) }],
}, over || {});

function toolsFor(local) {
  return {
    community_ready: { ok: true },
    community_status: STATUS,
    community_list: listOk([5, 6]),
    community_detail: { ok: true, topic: topic(7), links: { original: null } },
    community_comments: commentsOk,
    community_reaction_list: { ok: true, items: [] },
    community_local: typeof local === 'function' ? local : (local || localData()),
  };
}

/* ======================================================================
 * 休眠语义与入口（手动操作驱动）
 * ====================================================================== */
test('休眠：boot 与浏览旅程（选帖／语言切换）零 community_local 调用；星标缺省未收藏形态且详情操作行里紧跟展开阅读', async () => {
  const view = await H.boot(toolsFor());
  await flush();
  view.zc.select(7);
  await flush();
  view.zc.setLang('en');
  await flush();
  view.zc.setLang('zh-CN');
  await flush();
  assert.equal(callsOf(view, 'community_local').length, 0, '未手势零本地存储调用（手动操作驱动）');
  const fav = view.el('zc-detail-fav');
  /* SPEC2 §4.6：星标改为 OP 卡状态行内的图标小钮（缺省未收藏形态）；正文折叠钮复用
     #zc-reading-toggle（与星标同排，见 community-view-detail 套件的折叠用例） */
  assert.ok(fav !== null, 'OP 卡状态行有收藏星标');
  assert.ok(fav.getAttribute('aria-pressed') === 'false');
  assert.ok(fav.getAttribute('title').includes('收藏'), 'title 承载文案（可访问名不依赖可见文本）');
  const statusRight = view.q('.zc-op-status-right');
  assert.ok(statusRight.querySelector('#zc-detail-fav') !== null, '星标在状态行按钮组内');
  assert.ok(statusRight.children[0].id === 'zc-detail-fav', '星标居状态行首位');
  /* 入口在场且缺省收起；打开才产生第一笔 get（armed） */
  const btn = view.el('zc-fav-btn');
  assert.ok(btn !== null, '工具栏「收藏与历史」入口在场');
  assert.ok(btn.getAttribute('aria-expanded') === 'false');
  assert.ok(view.el('zc-favorites') === null, '缺省无面板');
  view.click('#zc-fav-btn');
  await flush();
  assert.ok(btn.getAttribute('aria-expanded') === 'true');
  const gets = callsOf(view, 'community_local');
  assert.equal(gets.length, 1, '打开面板恰一次 get');
  assert.deepEqual(gets[0].input, { action: 'get' });
});

/* ======================================================================
 * 面板三类内容
 * ====================================================================== */
test('面板三类内容：收藏列表（★片与移除按钮）、最近访问（已读／未读标记与日期）、已读计数、清除入口两按钮', async () => {
  const view = await H.boot(toolsFor());
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  const section = view.el('zc-favorites');
  assert.ok(section !== null, '面板展开');
  const text = view.text();
  assert.ok(text.includes('收藏（2）'), '收藏列表标题带计数');
  assert.ok(text.includes('最近访问（2）'), '最近访问列表标题带计数');
  assert.ok(text.includes('已读 2 帖'), '已读计数在场');
  assert.ok(text.includes('已读') && text.includes('未读'), '已读／未读标记在场');
  assert.ok(text.includes('2026-12-01'), 'recent 时间以日期呈现');
  assert.ok(text.includes('清除历史') && text.includes('清空全部'), '两个清除入口都在');
  assert.ok(view.el('zc-fav-clear-history') !== null && view.el('zc-fav-clear-all') !== null);
  const rows = view.qa('.zc-fav-row');
  assert.ok(rows.length === 4, '收藏 2 行＋最近访问 2 行');
  assert.ok(view.text().includes('#7') && view.text().includes('#9'), '行只显示帖号（本地无正文）');
  const starChips = view.qa('.zc-fav-chip-star');
  assert.ok(starChips.length === 2, '收藏行带 ★ 片');
  const drops = view.qa('.zc-fav-drop');
  assert.ok(drops.length === 2, '收藏行各有移除按钮');
  /* 点击收藏行走既有选中链，面板不被关闭 */
  view.click(rows[0]);
  await flush();
  assert.ok(view.zc.state.currentIssue === 7, '点击收藏行选中话题');
  assert.ok(view.el('zc-favorites') !== null, '面板不被关闭');
});

test('空态与加载失败：空表给空态文案；get 失败给可重试提示，重试恢复', async () => {
  const view = await H.boot(toolsFor(() => localData({ favorites: [], read: {}, recent: [] })));
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  assert.ok(view.text().includes('还没有收藏'), '收藏空态');
  assert.ok(view.text().includes('还没有最近访问'), '最近访问空态');

  const failed = await H.boot(toolsFor({ ok: false, error: 'read_failed' }));
  await flush();
  failed.click('#zc-fav-btn');
  await flush();
  assert.ok(failed.text().includes('本地数据读取失败'), '失败提示在场');
  failed.tool('community_local', () => localData());
  failed.click('#zc-fav-refresh');
  await flush();
  assert.ok(failed.el('zc-favorites') !== null && failed.text().includes('收藏（2）'), '重试后渲染数据');
});

/* ======================================================================
 * 星标切换（恰一次工具调用、aria-pressed 同步）与列表角标
 * ====================================================================== */
/* 有状态的 community_local 假工具：get 返回当前表，favorite/unfavorite 更新当前表后再返回。 */
function statefulLocal(initial) {
  let data = initial || localData();
  return (input) => {
    if (input.action === 'get') return data;
    if (input.action === 'favorite') {
      data = Object.assign({}, data, { favorites: [input.issue].concat(data.favorites.filter((n) => n !== input.issue)) });
      return data;
    }
    if (input.action === 'unfavorite') {
      data = Object.assign({}, data, { favorites: data.favorites.filter((n) => n !== input.issue) });
      return data;
    }
    return data;
  };
}

test('星标：首次点击＝先读后写两笔；armed 后切换恰一次工具调用且 aria-pressed／文案同步；列表角标起落', async () => {
  const view = await H.boot(toolsFor(statefulLocal()));
  await flush();
  view.zc.select(5);
  await flush();
  const fav = view.el('zc-detail-fav');
  assert.ok(fav.getAttribute('aria-pressed') === 'false', '休眠期未收藏形态');
  /* 首次手势（不经过面板）：先 get 再 toggle，两笔本地调用 */
  view.click('#zc-detail-fav');
  await flush();
  const seq = callsOf(view, 'community_local').map((c) => c.input.action);
  assert.deepEqual(seq, ['get', 'unfavorite'], '5 已在收藏表：首次点击＝读后撤销，写恰一次');
  assert.ok(view.el('zc-detail-fav').getAttribute('aria-pressed') === 'false', '撤销后仍为未收藏');
  /* armed 后：切换恰一次工具调用 */
  view.click('#zc-detail-fav');
  await flush();
  const second = callsOf(view, 'community_local').slice(2);
  assert.equal(second.length, 1, 'armed 后切换恰一次调用');
  assert.deepEqual(second[0].input, { action: 'favorite', issue: 5 });
  assert.ok(view.el('zc-detail-fav').getAttribute('aria-pressed') === 'true', 'aria-pressed 同步');
  assert.ok(view.el('zc-detail-fav').textContent === '取消收藏', '文案同步');
  assert.ok(view.qa('.zc-card-fav').length === 1, '列表角标：favorites=[7,5] 里在列的 5 带星');
  assert.ok(view.el('zc-card-5').querySelector('.zc-card-fav') !== null, '5 号卡带角标');
  assert.ok(view.el('zc-card-6').querySelector('.zc-card-fav') === null, '6 号卡无角标');
  view.click('#zc-detail-fav');
  await flush();
  assert.ok(view.el('zc-detail-fav').getAttribute('aria-pressed') === 'false');
  assert.ok(view.qa('.zc-card-fav').length === 0, '取消收藏后角标即时落下');
});

test('armed 后详情打开补记 touch／markRead（最近访问与已读）；休眠期浏览零补记', async () => {
  const view = await H.boot(toolsFor(() => localData()));
  await flush();
  view.zc.select(6);
  await flush();
  assert.equal(callsOf(view, 'community_local').length, 0, '休眠期选帖零补记');
  view.click('#zc-fav-btn');
  await flush();
  const before = view.calls.length;
  view.zc.select(8);
  await flush();
  const pokes = view.calls.slice(before).filter((c) => c.name === 'community_local');
  assert.deepEqual(pokes.map((c) => c.input), [{ action: 'touch', issue: 8 }, { action: 'markRead', issue: 8 }], 'armed 后打开详情补记两笔');
  const again = view.calls.length;
  view.zc.select(6);
  await flush();
  const pokes2 = view.calls.slice(again).filter((c) => c.name === 'community_local');
  assert.deepEqual(pokes2.map((c) => c.input), [{ action: 'touch', issue: 6 }, { action: 'markRead', issue: 6 }], '切帖继续补记');
});

test('面板内移除收藏：恰一次 unfavorite 且行即时消失；星标同步', async () => {
  const view = await H.boot(toolsFor(statefulLocal()));
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  const drops = view.qa('.zc-fav-drop');
  assert.ok(drops.length === 2);
  const before = callsOf(view, 'community_local').length;
  view.click(drops[0]);   /* 第一行＝7 */
  await flush();
  const calls = callsOf(view, 'community_local').slice(before);
  assert.equal(calls.length, 1, '恰一次 unfavorite');
  assert.deepEqual(calls[0].input, { action: 'unfavorite', issue: 7 });
  assert.ok(view.text().includes('收藏（1）'), '列表即时收窄');
  assert.ok(view.qa('.zc-fav-drop').length === 1);
});

/* ======================================================================
 * 清除入口：二次确认与后果文案（卡面举证「清除入口」）
 * ====================================================================== */
test('清除历史／清空全部：两动作分开、都要二次确认、确认文案说明后果且草稿不受影响；取消零调用', async () => {
  let cleared = null;
  const view = await H.boot(toolsFor((input) => {
    if (input.action === 'clearHistory') { cleared = 'history'; return localData({ favorites: [7, 5], read: {}, recent: [] }); }
    if (input.action === 'clearAll') { cleared = 'all'; return localData({ ok: true, identityKey: 'user:alice', favorites: [], read: {}, recent: [] }); }
    return localData();
  }));
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  assert.ok(view.el('zc-fav-confirm-history') === null && view.el('zc-fav-confirm-all') === null, '缺省无确认框');
  view.click('#zc-fav-clear-history');
  assert.ok(view.el('zc-fav-confirm-history') !== null, '清除历史进入确认态');
  assert.ok(view.text().includes('收藏保留'), '后果文案：收藏保留');
  assert.ok(view.text().includes('草稿'), '后果文案说明草稿不受影响');
  const before = view.calls.length;
  view.click('#zc-fav-cancel-history');
  assert.ok(view.el('zc-fav-confirm-history') === null, '取消退出确认态');
  assert.equal(view.calls.length, before, '取消零调用');
  view.click('#zc-fav-clear-history');
  view.click('#zc-fav-confirm-history');
  await flush();
  assert.equal(cleared, 'history', '确认后执行清除历史');
  const histCalls = callsOf(view, 'community_local').filter((c) => c.input.action === 'clearHistory');
  assert.deepEqual(histCalls[0].input, { action: 'clearHistory', confirmed: true }, 'confirmed 由页面补上');
  assert.ok(view.text().includes('已读 0 帖'), '清除后计数归零');

  view.click('#zc-fav-clear-all');
  assert.ok(view.el('zc-fav-confirm-all') !== null, '清空全部进入确认态');
  assert.ok(view.text().includes('无法恢复'), '清空全部后果文案更重');
  view.click('#zc-fav-confirm-all');
  await flush();
  assert.equal(cleared, 'all', '确认后执行清空全部');
  const allCalls = callsOf(view, 'community_local').filter((c) => c.input.action === 'clearAll');
  assert.deepEqual(allCalls[0].input, { action: 'clearAll', confirmed: true });
  assert.ok(view.text().includes('还没有收藏'), '清空后收藏空态');
});

test('清除失败：工具失败回错误提示且确认态退出；在途防重复（busy 时确认钮禁用）', async () => {
  const hang = hangTool();
  const view = await H.boot(toolsFor(() => localData()));
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  view.tool('community_local', hang);
  view.click('#zc-fav-clear-all');
  view.click('#zc-fav-confirm-all');
  await flush();
  view.click('#zc-fav-clear-all');
  assert.ok(view.el('zc-fav-confirm-all') !== null, '在途时再次进入确认态');
  assert.ok(view.el('zc-fav-confirm-all').disabled === true, 'busy 时确认钮禁用');
  hang.resolve({ ok: false, code: 'write_failed' });
  await flush();
  assert.ok(view.text().includes('操作失败'), '失败提示在场');
  view.tool('community_local', () => localData({ favorites: [], read: {}, recent: [] }));
  view.click('#zc-fav-clear-all');
  view.click('#zc-fav-confirm-all');
  await flush();
  assert.ok(view.text().includes('还没有收藏'), '重试清除成功');
});

/* ======================================================================
 * 离线可查看（卡面举证）
 * ====================================================================== */
test('离线：取数工具全失败（kind offline）下面板仍完整渲染；点收藏行详情走既有降级，面板不报错', async () => {
  const offline = { ok: false, error: 'network', kind: 'offline', retryable: true };
  const view = await H.boot(Object.assign(toolsFor(statefulLocal()), {
    community_list: () => offline,
    community_detail: () => offline,
    community_comments: () => offline,
    community_reaction_list: () => offline,
  }));
  await flush();
  assert.ok(view.phase() === 'error', '前置：列表取数失败（离线态）');
  view.click('#zc-fav-btn');
  await flush();
  assert.ok(view.text().includes('收藏（2）'), '面板照常渲染收藏');
  assert.ok(view.text().includes('最近访问（2）'), '面板照常渲染最近访问');
  assert.ok(view.text().includes('已读 2 帖'), '面板照常渲染已读标记');
  view.click(view.qa('.zc-fav-row')[0]);
  await flush();
  assert.ok(view.zc.state.currentIssue === 7, '离线仍可点收藏行（选中链不受阻）');
  assert.ok(view.text().includes('详情加载失败'), '详情走既有降级（明确离线提示）');
  assert.ok(view.el('zc-fav-retry') === null, '面板自身没有重试态');
  assert.ok(view.text().includes('收藏（2）'), '面板内容不受详情失败影响');
  assert.ok(view.qa('.zc-fav-row').length === 4, '面板行数不变');
});

/* ======================================================================
 * 身份切换与生命周期
 * ====================================================================== */
test('身份切换：回包 identityKey 变化即整块重画（旧账号行不残留）；扩展侧按身份分文件故数据换档', async () => {
  let who = 'alice';
  const view = await H.boot(toolsFor(() => who === 'alice'
    ? localData()
    : { ok: true, identityKey: 'user:bob', favorites: [], read: {}, recent: [{ issue: 12, ts: Date.parse(at(2)) }] }));
  await flush();
  view.click('#zc-fav-btn');
  await flush();
  assert.ok(view.text().includes('收藏（2）'), 'alice 的收藏在场');
  who = 'bob';
  view.click('#zc-fav-refresh');
  await flush();
  assert.ok(view.text().includes('收藏（0）'), 'bob 的空表整块重画');
  assert.ok(view.qa('.zc-fav-drop').length === 0, '旧账号收藏行不残留');
  assert.ok(view.text().includes('#12'), 'bob 的最近访问渲染');
  assert.ok(view.zc.favorites.state().identityKey === 'user:bob', '模块身份键更新');
});

test('unmount 零残留：面板／样式／订阅全释放、迟到回包不复活；重挂回休眠；重复卸载不抛', async () => {
  const hang = hangTool();
  const view = await H.boot(toolsFor(hang));
  const entry = view.zc.modules.find((m) => m.name === 'favorites');
  view.click('#zc-fav-btn');
  assert.ok(view.el('zc-favorites') !== null);
  assert.ok(view.doc.getElementById('zc-fav-style') !== null, '样式元素在场');
  entry.module.unmount();
  assert.ok(view.el('zc-favorites') === null, '面板已摘');
  assert.ok(view.doc.getElementById('zc-fav-style') === null, '样式已摘');
  assert.ok(view.el('zc-fav-btn').getAttribute('aria-expanded') === 'false', '入口复位');
  const st = view.zc.favorites.state();
  assert.deepEqual([st.open, st.armed, st.loaded, st.favorites], [false, false, false, 0], '状态复位（重挂回休眠）');
  hang.resolve(localData());
  await flush();
  assert.ok(view.el('zc-favorites') === null, '迟到回包不复活面板');
  entry.module.mount();
  assert.ok(view.el('zc-favorites') === null, '重挂后回收起态');
  const before = view.calls.length;
  view.zc.select(5);
  await flush();
  const newLocal = view.calls.slice(before).filter((c) => c.name === 'community_local');
  assert.equal(newLocal.length, 0, '重挂后浏览零调用（休眠语义复位）');
  assert.ok(view.calls.length > before, '选中链照常');
  entry.module.unmount();   /* 重复卸载不抛 */
});

/* ======================================================================
 * 静态守卫与词条
 * ====================================================================== */
test('静态守卫：分片序（CSS 在 detail 样式前后界内、模块在 visibility 与 reading 之间）；顶层只有声明与登记；零定时器／零裸色／零禁用接口', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('66-favorites.js') > parts.indexOf('54-list.js'), '模块分片序在 list 之后');
  assert.ok(parts.indexOf('66-favorites.js') < parts.indexOf('71-reading.js'), '模块分片序在 reading 之前');
  assert.ok(parts.indexOf('18-css-favorites.js') > parts.indexOf('17-css-reading.js'), 'CSS 分片在 reading 样式之后');
  assert.ok(parts.indexOf('18-css-favorites.js') < parts.indexOf('19-css-detail.js'), 'CSS 分片在 detail 样式之前');
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const stripBlocks = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  ['66-favorites.js', '18-css-favorites.js'].forEach((name) => {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = stripBlocks(src);
    const offenders = [];
    code.split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], name + ' 顶层只允许声明与 ZC.register');
  });
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '66-favorites.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '18-css-favorites.js'), 'utf8');
  for (const [re, name] of [
    [/\bsetInterval\b/, 'setInterval'], [/\bsetTimeout\b/, 'setTimeout'], [/\beval\s*\(/, 'eval'],
    [/new\s+Function\s*\(/, 'new Function'], [/\binnerHTML\b/, 'innerHTML'], [/\brequire\s*\(/, 'require'],
    [/\blocalStorage\b/, '存储'], [/\bdocument\.cookie\b/, 'cookie'], [/javascript:/i, 'javascript:'],
  ]) {
    assert.equal(re.test(stripBlocks(modSrc)), false, '66 分片出现禁用接口 ' + name);
    assert.equal(re.test(stripBlocks(cssSrc)), false, '18 分片出现禁用接口 ' + name);
  }
  const cssCode = stripBlocks(cssSrc);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssCode), false, '无 hex 颜色');
  assert.equal(/\b(?:rgba?|hsla?)\(/.test(cssCode), false, '无 rgb/hsl 颜色函数');
  assert.equal(/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssCode), false, '字号不用绝对长度');
  assert.equal(/font-family/i.test(cssCode), false, '不硬编码字族');
  assert.equal(/z-index/i.test(cssCode), false, '不引入 z-index');
  assert.equal(/transition|animation/i.test(cssCode), false, '零动画零过渡');
  assert.equal(/github\.com|https?:\/\//.test(modSrc + cssSrc), false, '文档不出现外链字面量');
  assert.equal(modSrc.split('ZC_FAV_CSS').length - 1, 2, 'CSS 文本经 style 元素 textContent 注入，消费恰一处');
});

test('词条：fav.*／chrome.fav*／list.fav 中英键集与占位符一致；59-detail 的星标引用键全部存在；en 界面生效', async () => {
  const view = await H.boot(toolsFor(() => localData()));
  const table = view.zc.strings();
  const keysOf = (prefix, lang) => Object.keys(table[lang]).filter((k) => k.indexOf(prefix) === 0).sort();
  for (const prefix of ['fav.', 'chrome.fav', 'list.fav']) {
    const zhKeys = keysOf(prefix, 'zh');
    assert.ok(zhKeys.length >= 1, prefix + ' 词条数量合理');
    assert.deepEqual(zhKeys, keysOf(prefix, 'en'), prefix + ' zh/en 键集一致');
    const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
    zhKeys.forEach((key) => {
      assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
    });
  }
  const detailSrc = fs.readFileSync(path.join(SRC_DIR, '59-detail.js'), 'utf8');
  const used = [...new Set([...detailSrc.matchAll(/zcT\(favPressed \? "(fav\.[a-z.]+)" : "(fav\.[a-z.]+)"\)/g)].flatMap((m) => [m[1], m[2]]))];
  /* SPEC2 §4.6：详情星标改为状态行内的图标小钮（aria/title 承载文案），引用键收敛到 title 对 */
  assert.ok(used.length >= 2, '星标引用键抽取非空');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await H.boot(toolsFor(() => localData()), { locale: 'en-US' });
  assert.ok(en.el('zc-fav-btn').getAttribute('aria-label') === 'Favorites & history', '入口 en 文案');
  en.click('#zc-fav-btn');
  await flush();
  assert.ok(en.text().includes('Favorites & history'), '面板标题 en 文案');
  assert.ok(en.text().includes('No favorites yet') === false, '有数据时无空态');
  assert.ok(en.text().includes('marked as read'), '已读计数 en 文案');
});
