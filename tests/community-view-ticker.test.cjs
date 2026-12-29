'use strict';
/* tests/community-view-ticker.test.cjs —— T054 双道无缝跑马灯（src/community-view/57-ticker.js ＋ 17-css-ticker.js）
 * 的离线回归。夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 ＋ assets-view-dom 的 DOM 桩
 * ＋ 假时钟 ＋ 可编程假 window.zcode.callTool），只读不改。
 * 覆盖（2026-12-28 照参考引擎对齐后）：双道结构与池复制两份、奇偶分半、克隆无障碍隔离、
 * 时长公式（正道 max(30, n×6.2)／慢道 max(38, n×7.4)）与四档速度折算、池序（发射置顶→评论→开帖钳 14）与
 * 总池钳 28、发射弹幕对称插入（不整轨重建、高亮、钳每半 14）、指纹重建边界、播放态（暂停／折叠／隐藏／宽 0
 * 硬停 vs 悬停软停）、T053 残文跳过计数、textContent 与码点安全截断、点击定位、unmount 释放、
 * 分片静态守卫与整页装配联动。跑马灯引擎零定时器：动画全在 CSS 关键帧，假时钟只用于 api 兜底结算。
 * 断言全部对实际值，不查选择器、不固定 sleep（零真实 sleep）。 */

const assert = require('node:assert/strict');
const test = require('node:test').test;
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

const { flush, plain, assemble, extractScript, callsOf } = H;

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'community-view');
const SOURCE = fs.readFileSync(path.join(SRC_DIR, '57-ticker.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(SRC_DIR, '17-css-ticker.js'), 'utf8');

const TOOLS_OK = { community_list: { ok: true, items: [] }, community_ready: { ok: true } };
/* 挂载序只钉本路关心的相对顺序（filters → ticker → hub）：并行路会增删／挪动顶层槽位
   （#zc-quick 挪进左列 #zc-list、#zc-resilience 韧性条等），全量逐位快照对并行协作太脆 */
const orderKey = (view) => view.mountOrder().filter((id) => id === 'zc-filters' || id === 'zc-ticker' || id === 'zc-hub');
const ORDER_KEY = ['zc-filters', 'zc-ticker', 'zc-hub'];

/* ---------- 夹具 ---------- */
const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const at = (hours) => new Date(BASE_MS + hours * 3600000).toISOString();

function topic(number, opts = {}) {
  return {
    number,
    title: opts.title === undefined ? '话题 ' + number : opts.title,
    state: 'open',
    user: opts.user === undefined ? 'alice' : opts.user,
    labels: [],
    comments: 0,
    created_at: opts.created_at === undefined ? at(1) : opts.created_at,
    updated_at: opts.created_at === undefined ? at(1) : opts.created_at,
    closed_at: null,
    draft: false,
    pull_request: null,
    html_url: null,
  };
}
function commentItem(id, opts = {}) {
  return {
    id,
    type: 'issue',
    author: 'bob',
    authorAvatar: null,
    body: opts.body === undefined ? '评论 ' + id : opts.body,
    bodyTruncated: false,
    createdAt: at(2),
    updatedAt: at(2),
    htmlUrl: null,
    review: null,
  };
}
function listResult(items) {
  return { ok: true, source: 'network', fresh: true, fetchedAt: 0, page: 1, perPage: 25, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, items };
}
function commentsResult(items) {
  return { ok: true, items };
}

/* B-C 自动同步（68-fg-sync）就绪后常驻一枚 30s 自动拍定时器：本文件只钉跑马灯引擎自身的
   定时器纯度，与自动拍无关——boot 结算后停掉自动拍（68-fg-sync 的 stop 接口，停后不续链），
   「零定时器」断言维持引擎口径（自动拍的节拍／退避归 B-C 的用例）。 */
function stopAutoSync(view) {
  if (view.zc.fgSync && typeof view.zc.fgSync.stop === 'function') view.zc.fgSync.stop();
}
async function tickerView(opts = {}) {
  const view = await H.boot(TOOLS_OK, opts);
  if (opts.matchMedia) view.window.matchMedia = opts.matchMedia;   // 减少动态效果注入（模块读取是惰性的）
  stopAutoSync(view);
  return view;
}
function setWidth(view, px) {
  view.el('zc-ticker').setGeometry({ clientWidth: px });
}
function tickerTrack(view) {
  /* 弹幕轨道元素（T055 起宿主里还有持久化的控制条，按 class 找 track） */
  const host = view.el('zc-ticker');
  return host.children.find((c) => c.classList.contains('zc-ticker-track')) || null;
}
function laneLanes(view) {
  const track = tickerTrack(view);
  return track ? Array.prototype.slice.call(track.children) : [];
}
function laneTracks(view) {
  /* 每道的 marquee 轨（.zc-b-track，内容＝池复制两份） */
  return laneLanes(view).map((lane) => lane.children[0]);
}
function rowsOfLane(laneTrack) {
  return Array.prototype.slice.call(laneTrack.children);
}
const bubbleText = (row) => {
  const t = row.querySelector('.zc-b-text');
  return t === null ? row.textContent : t.textContent;
};
const durOf = (laneTrack) => parseFloat(laneTrack.style.getPropertyValue('--zc-b-dur'));
const isLive = (view) => view.el('zc-ticker').classList.contains('is-live');
const stats = (view) => plain(view.zc.ticker.stats());

/* ======================================================================
 * 接口形状与启动纯度
 * ====================================================================== */
test('接口：boot 后 ZC.ticker 在册，mount 零取数零定时器，弹幕区槽位相对顺序不变', async () => {
  const view = await tickerView();
  const t = view.zc.ticker;
  assert.deepEqual(Object.keys(t).sort(), ['freeze', 'ingest', 'onArm', 'onLocate', 'onPause', 'onTrack', 'resume', 'setFolded', 'setPaused', 'setSpeed', 'speed', 'stats', 'visibility']);
  assert.equal(callsOf(view, 'community_list').length, 1, 'ticker 自己不发 community_list');
  assert.equal(view.clock.pending(), 0, '无数据不起定时器（跑马灯本身零定时器）');
  assert.deepEqual(orderKey(view), ORDER_KEY, '弹幕区槽位相对顺序不变（不新增本路挂载点）');
  assert.ok(tickerTrack(view) === null, '空池时无轨道');
  const bar = view.el('zc-ticker').children.find((c) => c.classList.contains('zc-tcbar'));
  assert.ok(bar, '控制条在宿主内（T055）');
  assert.equal(bar.attrs['data-zc-ticker-persist'], '1', '控制条带持久标记，轨道重建时保留');
  const s = stats(view);
  assert.equal(s.armed, false);
  assert.equal(s.running, false);
  assert.equal(s.pool, 0);
  assert.equal(s.laneCount, 0);
  const entry = view.zc.modules.find((m) => m.name === 'ticker');
  assert.doesNotThrow(() => entry.module.mount(), 'mount 可重复');
  assert.equal(view.clock.pending(), 0);
});

/* ======================================================================
 * 跑马灯结构（参考 buildDualLaneTicker 同款）
 * ====================================================================== */
test('跑马灯结构：双道（第二道 is-slow）、池复制两份同序、奇偶分半、克隆无障碍隔离不吃点击；全程零定时器', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult(Array.from({ length: 5 }, (_, i) => topic(i + 1))));
  await flush();
  const lanes = laneLanes(view);
  assert.equal(lanes.length, 2, '恰两道');
  assert.equal(lanes[1].classList.contains('is-slow'), true, '第二道慢道');
  const l1 = laneTracks(view)[0];
  const l2 = laneTracks(view)[1];
  assert.equal(l1.classList.contains('zc-b-track'), true, '每道一条 marquee 轨');
  assert.equal(l1.children.length, 6, '5 条池：正道 3 条 ×2 份');
  assert.equal(l2.children.length, 4, '5 条池：慢道 2 条 ×2 份');
  const texts1 = rowsOfLane(l1).map(bubbleText);
  assert.deepEqual(texts1.slice(0, 3), texts1.slice(3), '复制两份同序（无缝循环的前半＝后半）');
  const texts2 = rowsOfLane(l2).map(bubbleText);
  assert.deepEqual(texts2.slice(0, 2), texts2.slice(2), '慢道同样两份');
  assert.deepEqual(texts1.slice(0, 3), ['话题 1', '话题 3', '话题 5'], '正道取奇偶位 0/2/4');
  assert.deepEqual(texts2.slice(0, 2), ['话题 2', '话题 4'], '慢道取奇偶位 1/3');
  const clone = l1.children[3];
  assert.equal(clone.getAttribute('aria-hidden'), 'true', '克隆 aria-hidden');
  assert.equal(clone.getAttribute('tabindex'), '-1', '克隆不可聚焦');
  assert.equal(clone.classList.contains('is-clone'), true, '克隆带标记类');
  assert.equal(clone.tag, 'div', '克隆不是 button（无障碍不进焦点序）');
  assert.equal(l1.children[0].tag, 'div', '正本是 div（参考同款；尾部 dock 里有真 button，HTML 不许 button 嵌 button）');
  assert.equal(l1.children[0].getAttribute('role'), 'button', '正本 role=button');
  assert.equal(l1.children[0].getAttribute('tabindex'), '0', '正本可聚焦（键盘可达）');
  const seen = [];
  const off = view.zc.ticker.onLocate((p) => seen.push(plain(p)));
  clone.fire('click', {});
  assert.equal(seen.length, 0, '克隆不吃点击');
  l1.children[0].fire('click', {});
  assert.equal(seen.length, 1, '正本点击发定位');
  off();
  view.advance(15000);   // 结算首次武装读偏好的 api 兜底定时器
  await flush();
  assert.equal(view.clock.pending(), 0, '跑马灯零定时器（动画全在 CSS 关键帧）');
  assert.equal(isLive(view), true, '宿主 is-live 播放态');
  assert.equal(stats(view).running, true);
});

test('单条兜底：某道为空借另一道（每道都有内容），空池不建道', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  const l1 = laneTracks(view)[0];
  const l2 = laneTracks(view)[1];
  assert.deepEqual(rowsOfLane(l1).map(bubbleText), ['话题 1', '话题 1'], '正道 1 条 ×2');
  assert.deepEqual(rowsOfLane(l2).map(bubbleText), ['话题 1', '话题 1'], '慢道借同条 ×2');
  const empty = await tickerView();
  setWidth(empty, 800);
  empty.zc.ticker.ingest('list', listResult([]));
  await flush();
  assert.ok(tickerTrack(empty) === null, '空池不建道（参考 pool.length 为 0 不建）');
  assert.equal(stats(empty).running, false);
});

/* ======================================================================
 * 时长公式与四档速度（参考 makeLane／applyTickerSpeedToTrack 的可见语义）
 * ====================================================================== */
test('时长公式：正道 max(30, n×6.2)、慢道 max(38, n×7.4)；速度倍率折进 --zc-b-dur（只改时长不改结构）', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3), topic(4)]));
  await flush();
  assert.equal(durOf(laneTracks(view)[0]), Math.max(30, 2 * 6.2) / 1, '短池取下限 30');
  assert.equal(durOf(laneTracks(view)[1]), Math.max(38, 2 * 7.4) / 1, '慢道下限 38');
  const big = await tickerView();
  setWidth(big, 800);
  big.zc.ticker.ingest('comments', commentsResult(Array.from({ length: 20 }, (_, i) => commentItem(600 + i))), { issue: 3 });
  await flush();
  big.zc.ticker.ingest('list', listResult(Array.from({ length: 30 }, (_, i) => topic(i + 1))));
  await flush();
  assert.equal(stats(big).pool, 28, '评论 20＋开帖 8 → 钳 28');
  assert.equal(durOf(laneTracks(big)[0]), 14 * 6.2, '满道 14 条取 n×6.2 支');
  assert.equal(durOf(laneTracks(big)[1]), 14 * 7.4, '满道慢道 n×7.4');
  assert.equal(stats(big).pool, 28, '池钳 28');
  const beforeTrack = laneTracks(big)[0];
  big.zc.ticker.setSpeed(2);
  assert.equal(laneTracks(big)[0], beforeTrack, '调速不重建轨道（不闪跳）');
  assert.equal(durOf(laneTracks(big)[0]), 14 * 6.2 / 2, '2× 时长减半');
  assert.equal(durOf(laneTracks(big)[1]), 14 * 7.4 / 2);
  assert.equal(big.zc.ticker.setSpeed(10), 4, '上夹 4');
  assert.equal(durOf(laneTracks(big)[0]), 14 * 6.2 / 4);
  assert.equal(big.zc.ticker.setSpeed(0), 0.25, '下夹 0.25');
  assert.equal(big.zc.ticker.setSpeed('x'), 0.25, '非法值保持原值');
  assert.equal(big.zc.ticker.speed(), 0.25);
});

test('C11 WAAPI：getAnimations 可用时时长保持基准、速度写进 playbackRate（变速连续不跳位）；桩回退时长折算', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3), topic(4)]));
  await flush();
  const lane = laneTracks(view)[0];
  const base = Math.max(30, 2 * 6.2);
  assert.equal(durOf(lane), base, '建轨只写基准时长（1× 无折算差）');
  const anim = { playbackRate: 1 };
  lane.getAnimations = () => [anim];   // 桩补 WAAPI 面：走 playbackRate 路径
  view.zc.ticker.setSpeed(2);
  assert.equal(durOf(lane), base, 'WAAPI 路径时长保持基准（不再写 speed 折算）');
  assert.equal(anim.playbackRate, 2, '速度写进 playbackRate');
  assert.ok(lane === laneTracks(view)[0], '调速不重建轨道（currentTime 连续）');
  view.zc.ticker.setSpeed(0.5);
  assert.equal(anim.playbackRate, 0.5, '再调速只改速率');
  assert.equal(durOf(lane), base);
  /* 无 getAnimations 的桩（其余用例）走时长折算回退：上面「时长公式」用例已钉 */
});

test('C09 onTrack：订阅即回当前轨道、建轨／重建再通知、退订后不再通知', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  const seen = [];
  const off = view.zc.ticker.onTrack((t) => seen.push(t));
  assert.equal(seen.length, 0, '订阅时无轨道：不回调');
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  assert.equal(seen.length, 1, '建轨通知一次');
  assert.ok(seen[0] === tickerTrack(view), '回调收到轨道容器本体');
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2)]));
  await flush();
  assert.equal(seen.length, 2, '指纹变化整轨重建后再通知');
  assert.ok(seen[1] === tickerTrack(view));
  assert.ok(seen[0] !== seen[1], '新轨道替换旧轨道（旧监听由订阅方摘除）');
  off();
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3)]));
  await flush();
  assert.equal(seen.length, 2, '退订后不再通知');
});

/* ======================================================================
 * 池序与上限（参考 buildTickerItems：shots → recentComments → threads 前 14，总钳 28）
 * ====================================================================== */
test('池序：评论先于开帖、开帖钳 14、总池钳 28；发射弹幕置顶', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult(Array.from({ length: 20 }, (_, i) => topic(i + 1))));
  await flush();
  view.zc.ticker.ingest('comments', commentsResult([commentItem(501), commentItem(502)]), { issue: 7 });
  await flush();
  const keys = stats(view).activeKeys;
  assert.deepEqual(keys.slice(0, 2), ['comment:501', 'comment:502'], '评论排在开帖之前');
  assert.equal(keys[2], 'topic:1', '开帖垫底');
  assert.equal(stats(view).pool, 16, '评论 2＋开帖钳 14');
  assert.equal(keys.indexOf('topic:15'), -1, '开帖钳制生效');

  const full = await tickerView();
  setWidth(full, 800);
  full.zc.ticker.ingest('comments', commentsResult(Array.from({ length: 20 }, (_, i) => commentItem(600 + i))), { issue: 3 });
  await flush();
  full.zc.ticker.ingest('list', listResult(Array.from({ length: 30 }, (_, i) => topic(i + 1))));
  await flush();
  const k2 = stats(full).activeKeys;
  assert.equal(stats(full).pool, 28, '评论 20＋开帖 8 → 钳 28');
  assert.equal(k2[0], 'comment:600');
  assert.equal(k2.lastIndexOf('topic:8'), k2.length - 1, '开帖补足到池顶');
  assert.equal(k2.indexOf('topic:9'), -1, '开帖钳制生效（第 9 条起不入池）');
});

/* ======================================================================
 * 发射弹幕即时上屏（参考 insertSymmetricDanmakuIntoTrack）
 * ====================================================================== */
test('发射弹幕：对称插入第一道轨头（不整轨重建不闪跳）、is-fresh/is-danmaku-shot 高亮、时长随条数更新', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult(Array.from({ length: 10 }, (_, i) => topic(i + 1))));
  await flush();
  const trackBefore = tickerTrack(view);
  const laneBefore = laneTracks(view)[0];
  const durBefore = durOf(laneBefore);   // lane1 5 条 → 5×6.2 = 31
  assert.equal(durBefore, 5 * 6.2);
  view.zc.ticker.ingest('comments', commentsResult([commentItem(901, { body: '我的弹幕' })]), { issue: 1102, shot: true });
  await flush();
  assert.equal(tickerTrack(view), trackBefore, '轨道节点身份不变（不闪跳）');
  assert.equal(laneTracks(view)[0], laneBefore, '第一道轨也不重建（对称插入）');
  const l1 = laneTracks(view)[0];
  const rows = rowsOfLane(l1);
  assert.equal(bubbleText(rows[0]), '我的弹幕', '正本插最前');
  assert.equal(rows[0].classList.contains('is-fresh'), true, 'is-fresh 高亮');
  assert.equal(rows[0].classList.contains('is-danmaku-shot'), true, 'is-danmaku-shot 标记');
  assert.equal(rows[0].getAttribute('data-bubble-thread'), '1102', '带所属帖号');
  const cloneIdx = rows.findIndex((r) => r.classList.contains('is-clone'));
  assert.equal(bubbleText(rows[cloneIdx]), '我的弹幕', '克隆半段最前也是这条');
  assert.equal(rows[cloneIdx].classList.contains('is-fresh'), true, '克隆同样高亮');
  assert.equal(rows[cloneIdx].getAttribute('aria-hidden'), 'true', '克隆无障碍隔离');
  assert.equal(durOf(l1), Math.max(30, 6 * 6.2), '时长按新条数重算（6×6.2）');
  assert.equal(stats(view).activeKeys[0], 'comment:901', '置顶进池');
  /* 再发一条：同样插入不重建，两条发射弹幕按最近在前 */
  view.zc.ticker.ingest('comments', commentsResult([commentItem(902, { body: '第二条' })]), { issue: 1102, shot: true });
  await flush();
  assert.equal(tickerTrack(view), trackBefore);
  const rows2 = rowsOfLane(laneTracks(view)[0]);
  assert.equal(bubbleText(rows2[0]), '第二条', '最新发射在最前');
  assert.equal(bubbleText(rows2[1]), '我的弹幕', '上一发次之');
});

test('发射弹幕：每半钳 14（裁尾不裁头），轨道缺席（空池首发）时由建轨带上', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('comments', commentsResult(Array.from({ length: 20 }, (_, i) => commentItem(600 + i))), { issue: 3 });
  await flush();
  view.zc.ticker.ingest('list', listResult(Array.from({ length: 30 }, (_, i) => topic(i + 1))));
  await flush();
  assert.equal(stats(view).pool, 28, '满池 28');
  const l1 = laneTracks(view)[0];
  assert.equal(rowsOfLane(l1).filter((r) => !r.classList.contains('is-clone')).length, 14, '满道 14 正本');
  view.zc.ticker.ingest('comments', commentsResult([commentItem(901, { body: '插队弹幕' })]), { issue: 1102, shot: true });
  await flush();
  const origs = rowsOfLane(l1).filter((r) => !r.classList.contains('is-clone'));
  assert.equal(origs.length, 14, '插队后仍钳 14（尾部正本被裁）');
  assert.equal(bubbleText(origs[0]), '插队弹幕', '发射弹幕在道首');

  const fresh = await tickerView();
  setWidth(fresh, 800);
  fresh.zc.ticker.ingest('comments', commentsResult([commentItem(901, { body: '首发弹幕' })]), { issue: 1102, shot: true });
  await flush();
  assert.ok(tickerTrack(fresh) !== null, '空池首发：建轨自然带上');
  assert.equal(stats(fresh).activeKeys[0], 'comment:901');
  assert.equal(bubbleText(laneTracks(fresh)[0].children[0]), '首发弹幕');
});

/* ======================================================================
 * 指纹重建（参考 syncPersistentTickerStage：fp 不变保留轨道）
 * ====================================================================== */
test('指纹重建：数据新增才整轨重建；发射弹幕不进指纹（插入不触发重建）', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3), topic(4)]));
  await flush();
  const trackBefore = tickerTrack(view);
  view.zc.ticker.ingest('comments', commentsResult([commentItem(901, { body: '弹幕' })]), { issue: 5, shot: true });
  await flush();
  assert.equal(tickerTrack(view), trackBefore, '只有发射弹幕变化：不重建');
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3), topic(4), topic(9)]));
  await flush();
  assert.notEqual(tickerTrack(view), trackBefore, '池子新增条目：整轨重建');
});

test('C12 fresh 契约：编辑器回复只加 is-fresh（不带 is-danmaku-shot）且照常进指纹（整轨重建，与 shot 的豁免相反）', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2), topic(3), topic(4)]));
  await flush();
  const trackBefore = tickerTrack(view);
  view.zc.ticker.ingest('comments', commentsResult([commentItem(901, { body: '编辑器回复' })]), { issue: 3, fresh: true });
  await flush();
  assert.notEqual(tickerTrack(view), trackBefore, 'fresh 评论照常进指纹：整轨重建');
  const rows = rowsOfLane(laneTracks(view)[0]).concat(rowsOfLane(laneTracks(view)[1]));
  const mine = rows.filter((r) => bubbleText(r) === '编辑器回复');
  assert.equal(mine.length, 2, '正本＋克隆各一枚（普通入池，不插轨头）');
  assert.ok(mine[0].classList.contains('is-fresh'), 'is-fresh 高亮');
  assert.ok(!mine[0].classList.contains('is-danmaku-shot'), '不带发射弹幕标记（参考两 class 独立）');
  assert.ok(mine[0].classList.contains('is-clone') === false, '第一枚是正本');
});

/* ======================================================================
 * 播放态：硬停（暂停／折叠／隐藏／宽 0）与软停（悬停冻结）
 * ====================================================================== */
test('播放态：暂停／折叠／隐藏／宽 0 都硬停（摘 is-live），恢复回放；悬停软停不改 running', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(1), topic(2)]));
  await flush();
  assert.equal(isLive(view), true);
  assert.equal(stats(view).running, true);
  /* 全局暂停：硬停；悬停在暂停期不生效（freeze 只在 running 时动作）。C09：悬停监听挂
     轨道容器（.zc-ticker-track），不挂宿主 */
  view.zc.ticker.setPaused(true);
  assert.equal(stats(view).running, false);
  assert.equal(isLive(view), false);
  assert.equal(stats(view).frozen, false, '暂停是硬停不是悬停冻结');
  tickerTrack(view).fire('mouseenter', {});
  assert.equal(stats(view).frozen, false, '暂停期间悬停不冻结');
  tickerTrack(view).fire('mouseleave', {});
  view.zc.ticker.setPaused(false);
  assert.equal(stats(view).running, true);
  assert.equal(isLive(view), true);
  /* 折叠：硬停；展开回放 */
  view.zc.ticker.setFolded(true);
  assert.equal(stats(view).running, false);
  assert.equal(isLive(view), false);
  view.zc.ticker.setFolded(false);
  assert.equal(stats(view).running, true);
  /* 页面隐藏：硬停；恢复回放（T067 状态机与直挂两条路都收口在 apply） */
  view.doc.visibilityState = 'hidden';
  view.doc.fire('visibilitychange', {});
  assert.equal(stats(view).running, false);
  assert.equal(isLive(view), false);
  view.doc.visibilityState = 'visible';
  view.doc.fire('visibilitychange', {});
  assert.equal(stats(view).running, true);
  /* 容器宽 0：硬停；恢复回放（T055 折叠走同一入口） */
  setWidth(view, 0);
  view.zc.ticker.visibility();
  assert.equal(stats(view).running, false);
  setWidth(view, 800);
  view.zc.ticker.visibility();
  assert.equal(stats(view).running, true);
  /* 悬停软停（C09：挂在轨道容器上）：is-frozen 只停播放面，running 语义仍是播放态；离开解冻 */
  tickerTrack(view).fire('mouseenter', {});
  assert.equal(stats(view).frozen, true, '轨道容器悬停冻结');
  assert.equal(stats(view).running, true, '软停不改 running');
  assert.ok(view.el('zc-ticker').classList.contains('is-frozen'), '宿主带 is-frozen（CSS 暂停动画）');
  tickerTrack(view).fire('mouseleave', {});
  assert.equal(stats(view).frozen, false);
  assert.ok(!view.el('zc-ticker').classList.contains('is-frozen'));
});

/* ======================================================================
 * 安全：全角残文不进池并计数；textContent 与码点安全截断
 * ====================================================================== */
test('安全：含 ＜／＞（T053 全角残文）的条目不进池并计数；空文本另计；标签标题归一成纯文本照常进池', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([
    topic(1, { title: '弹幕 ＜img onerror=alert(1) src=x＞boom' }),
    topic(2, { title: '<script>alert(1)</script>' }),
    topic(3, { title: '正常短弹幕' }),
    topic(4, { title: '   ' }),
  ]));
  await flush();
  const s = stats(view);
  assert.equal(s.skippedUnsafe, 1, '全角残文条目不进池并计数');
  assert.equal(s.skippedEmpty, 1, '空文本条目另计');
  assert.deepEqual(s.activeKeys, ['topic:2', 'topic:3'], 'ASCII 标签标题已被 T053 归一成纯文本，照常进池');
  const origs1 = rowsOfLane(laneTracks(view)[0]).filter((r) => !r.classList.contains('is-clone'));
  const origs2 = rowsOfLane(laneTracks(view)[1]).filter((r) => !r.classList.contains('is-clone'));
  assert.deepEqual(origs1.concat(origs2).map(bubbleText), ['alert(1)', '正常短弹幕'], '文本节点经 textContent，无标签形态（两道各分到一条）');
});

test('安全：弹幕文本一律 textContent，超长文本两级截断收口（56 摘要 120 码点先行，57 的 160 闸＝安全网）；芯片结构照参考', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('comments', commentsResult([commentItem(9, { body: '评'.repeat(200) })]), { issue: 5 });
  await flush();
  const row = rowsOfLane(laneTracks(view)[0])[0];
  const text = bubbleText(row);
  /* 管线口径：56-activity 摘要先把正文钳到 120 码点（超出以 … 收尾），57 的
     ZC_TICKER_TEXT_MAX=160（参考 sanitizePlainText 上限）对 ≤120 的摘要不触发，只作
     其他来路的安全网——上屏文本永远 ≤120，与 240px CSS 省略双保险。 */
  assert.equal(text.length, 120);
  assert.ok(text.endsWith('…'));
  const textSpan = row.querySelector('.zc-b-text');
  assert.equal(textSpan.children.length, 0, '文本 span 没有元素子节点（纯 textContent）');
  /* 芯片结构（照参考 makeTickerBubbleNode）：头像＋[#n] 等宽徽标＋作者＋文本 */
  assert.ok(row.querySelector('.zc-avatar') !== null, '头像节点在场（色盘兜底）');
  assert.ok(row.querySelector('.zc-avatar-fallback') !== null, '首字母兜底在场（夹具无头像 URL）');
  const badge = row.querySelector('.zc-b-badge.is-mono');
  assert.ok(badge !== null, '[#n] 等宽徽标在场');
  assert.ok(badge.textContent.includes('#5'), '评论芯片带所属帖号 #5');
  assert.ok(badge.classList.contains('is-muted'), '评论条目无父帖状态 → muted tone（不猜状态）');
  assert.equal(row.querySelector('.zc-b-user').textContent, 'bob', '作者名经 textContent');
});

test('安全：57 截断按码点进行，不在代理对中间下刀；没丢内容的文本不假装截断（emoji 边界）', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  view.zc.ticker.ingest('comments', commentsResult([commentItem(9, { body: '👍'.repeat(100) })]), { issue: 5 });
  await flush();
  const text = bubbleText(rowsOfLane(laneTracks(view)[0])[0]);
  const points = Array.from(text);
  /* 100 个 emoji＝100 码点 ≤120（56 摘要不钳）；UTF-16 长度 200 > 160 但码点未超——
     57 的 160 闸整体放行且不补省略号（没丢内容不得假装截断） */
  assert.equal(points.length, 100, 'emoji 整体放行（按码点计不超限）');
  assert.equal(text.length, 200, 'UTF-16 码元数与码点数一致（无孤立代理）');
  assert.ok(!text.endsWith('…'), '无截断不补省略号');
  for (const ch of points) {
    const code = ch.codePointAt(0);
    assert.ok(!(code >= 0xD800 && code <= 0xDBFF) && !(code >= 0xDC00 && code <= 0xDFFF), '不残留孤立代理码元');
  }
});

/* ======================================================================
 * 点击定位（T043 消费；本模块不做外跳）
 * ====================================================================== */
test('点击定位：话题与评论的字段准确；退订与 url 缺失不外跳', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  const seen = [];
  const offMain = view.zc.ticker.onLocate((p) => seen.push(plain(p)));
  view.zc.ticker.ingest('list', listResult([topic(42)]));
  await flush();   // 控制条首次武装读偏好：api 兜底随微任务结算
  const rows = rowsOfLane(laneTracks(view)[0]).filter((r) => !r.classList.contains('is-clone'));
  assert.equal(rows.length, 1);
  rows[0].fire('click', {});
  assert.deepEqual(seen, [{ key: 'topic:42', kind: 'topic', number: 42 }]);
  assert.deepEqual(Object.keys(seen[0]), ['key', 'kind', 'number'], '话题 payload 缺省键不建（无 issue／commentId 键）');
  view.zc.ticker.ingest('comments', commentsResult([commentItem(9)]), { issue: 7 });
  await flush();
  /* 点击语义（A06 过渡假设适配）：点击只把定位事件分发给 onLocate 的订阅者——页面自身
     不发 callTool；T043 落地后其消费方发起的 community_detail／community_comments 调用
     属合法跳转链调用，由 T043 的用例另行断言。 */
  const callsAtClick = view.calls.length;
  const commentRows = rowsOfLane(laneTracks(view)[0]).filter((r) => !r.classList.contains('is-clone'));
  commentRows[0].fire('click', {});
  assert.equal(view.calls.length, callsAtClick, '点击自身不发 callTool');
  assert.deepEqual(seen[1], { key: 'comment:9', kind: 'comment', issue: 7, commentId: 9 });
  assert.deepEqual(Object.keys(seen[1]), ['key', 'kind', 'issue', 'commentId'], '评论 payload 缺省键不建（无 number 键）');
  let hits = 0;
  const offA = view.zc.ticker.onLocate(() => { hits += 1; });
  const offB = view.zc.ticker.onLocate(() => { hits += 1; });
  commentRows[0].fire('click', {});
  assert.equal(hits, 2, '两个新订阅者各收一次');
  assert.equal(seen.length, 3, '原订阅者照常');
  offA();
  commentRows[0].fire('click', {});
  assert.equal(hits, 3, '退订 A 后只剩 B 与原订阅者');
  assert.equal(seen.length, 4);
  offB();
  offMain();
  const seenAtEnd = seen.length;
  const hitsAtEnd = hits;
  commentRows[0].fire('click', {});
  assert.equal(hits, hitsAtEnd);
  assert.equal(seen.length, seenAtEnd, '退订的订阅者不再收事件');
  /* 结算显式在途 api 兜底（zcApiCall 的 15s 定时器）后，弹幕区自身零定时器 */
  view.advance(15000);
  await flush();
  assert.equal(view.clock.pending(), 0, '除显式在途 api 兜底外零定时器');
});

/* ======================================================================
 * 尾部 dock（C06，参考 makeTickerBubbleNode L9834–9847）
 * ====================================================================== */
test('C06 尾部 dock：hover 显形的「外链 #n」pill 点击 stopPropagation＋宿主 openExternal；克隆与缺 url 条目不带', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  const opened = [];
  view.window.zcode.openExternal = (input) => opened.push(input && input.href);
  const repo = 'https://github.com/ByteRax/zcode-token-usage-statusbar/';
  const withUrl = topic(42);
  withUrl.html_url = repo + 'issues/42';
  const noUrl = topic(43);   // html_url 缺失：话题回退网页前缀拼 /issues/<n>
  view.zc.ticker.ingest('list', listResult([withUrl, noUrl]));
  await flush();
  const l1 = rowsOfLane(laneTracks(view)[0]);   // 池 [42, 43] → 正道只 42（正本＋克隆）
  const orig = l1[0];
  const clone = l1[1];
  assert.equal(orig.classList.contains('is-clone'), false);
  const dock = orig.querySelector('.zc-b-dock');
  assert.ok(dock !== null, '正本带尾部 dock');
  const pill = orig.querySelector('.zc-b-reply-pill');
  assert.ok(pill !== null, 'dock 内是外链 pill');
  assert.ok(pill.textContent.indexOf('#42') >= 0, 'pill 文本带帖号');
  assert.equal(pill.getAttribute('type'), 'button');
  /* 话题缺 html_url：urlPrefix 是网页前缀（56-activity），回退拼 /issues/<n> */
  const noUrlRow = rowsOfLane(laneTracks(view)[1])[0];
  const noUrlPill = noUrlRow.querySelector('.zc-b-reply-pill');
  assert.ok(noUrlPill !== null, '缺 html_url 的话题条目也挂 dock（回退 URL）');
  const seen = [];
  view.zc.ticker.onLocate((p) => seen.push(plain(p)));
  noUrlPill.fire('click', {});
  assert.deepEqual(opened, [repo + 'issues/43'], '回退 URL 经宿主 openExternal({href}) 外跳');
  assert.equal(seen.length, 0, 'pill 点击 stopPropagation：不触发行定位');
  orig.querySelector('.zc-b-reply-pill').fire('click', {});
  assert.deepEqual(opened, [repo + 'issues/43', repo + 'issues/42'], '条目自带 html_url 直接外跳');
  assert.equal(seen.length, 0);
  l1[0].fire('click', {});
  assert.equal(seen.length, 1, '行本体点击照常只发定位');
  assert.ok(clone.querySelector('.zc-b-dock') === null, '克隆不带 dock');
  /* 评论条目：有受信 htmlUrl 才挂 dock；缺（多数回包）不挂 */
  view.zc.ticker.ingest('comments', commentsResult([
    { id: 9, type: 'issue', author: 'bob', authorAvatar: null, body: '评论九', bodyTruncated: false, createdAt: at(2), updatedAt: at(2), htmlUrl: repo + 'issues/42#issuecomment-9', review: null },
  ]), { issue: 42 });
  await flush();
  const commentRow = rowsOfLane(laneTracks(view)[0]).filter((r) => bubbleText(r) === '评论九')[0];
  assert.ok(commentRow.querySelector('.zc-b-dock') !== null, '带受信 html_url 的评论挂 dock');
  commentRow.querySelector('.zc-b-reply-pill').fire('click', {});
  assert.equal(opened.length, 3);
  assert.equal(opened[2], repo + 'issues/42#issuecomment-9');
  view.zc.ticker.ingest('comments', commentsResult([commentItem(10, { body: '评论十' })]), { issue: 7 });
  await flush();
  const noHrefRow = rowsOfLane(laneTracks(view)[1]).filter((r) => bubbleText(r) === '评论十')[0];
  assert.ok(noHrefRow.querySelector('.zc-b-dock') === null, '缺 html_url 的评论不挂 dock（无有效外跳目标）');
});

/* ======================================================================
 * unmount 释放与重挂
 * ====================================================================== */
test('unmount：节点／样式／document 监听／订阅全释放；重挂后可再用', async () => {
  const view = await tickerView();
  setWidth(view, 800);
  const seen = [];
  view.zc.ticker.onLocate(() => seen.push(1));
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '长'.repeat(40) })]));
  await flush();
  assert.equal(stats(view).pool, 1);
  const entry = view.zc.modules.find((m) => m.name === 'ticker');
  entry.module.unmount();
  assert.ok(tickerTrack(view) === null, '卸载后轨道移除（持久控制条归 controls 模块自管）');
  assert.ok(view.doc.getElementById('zc-ticker-style') === null, '样式元素摘除');
  assert.ok(!view.el('zc-ticker').classList.contains('is-live'), '播放态 class 摘除');
  /* T067 起可见性监听归 65-visibility 状态机所有（弹幕只持订阅）：弹幕卸载后 document 上的
     visibilitychange 监听剩机器一条；机器卸载（整页逆序卸载的最后一步）后归零。 */
  assert.equal((view.doc.listeners.visibilitychange || []).length, 1, '弹幕卸载后仅剩可见性状态机的 document 监听');
  view.zc.modules.find((m) => m.name === 'visibility').module.unmount();
  assert.equal((view.doc.listeners.visibilitychange || []).length, 0, '状态机卸载后 document 监听归零');
  view.zc.modules.find((m) => m.name === 'visibility').module.mount();
  assert.equal(stats(view).armed, false, '武装态复位');
  entry.module.mount();
  assert.ok(tickerTrack(view) === null, '重挂后未喂数不建道（armed 复位）');
  setWidth(view, 800);
  view.zc.ticker.ingest('list', listResult([topic(2)]));
  await flush();
  assert.equal(stats(view).running, true, '重挂后可再用');
  assert.equal(stats(view).pool, 2, 'unmount 清池：feed 数据按当前回包重建');
  assert.ok(tickerTrack(view) !== null);
  assert.equal(rowsOfLane(laneTracks(view)[0]).filter((r) => !r.classList.contains('is-clone')).length, 1, '第一道 1 正本');
});

/* ======================================================================
 * 分片静态守卫（与骨架守卫同口径）
 * ====================================================================== */
function stripComments(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out.push('\n');
        i += 1;
      }
      i += 2;
      out.push(' ');
    } else if (c === '\'' || c === '"' || c === '`') {
      const quote = c;
      out.push(c);
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        out.push(src[i]);
        i += 1;
      }
      out.push(quote);
      i += 1;
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join('');
}

test('分片顶层只有声明与一行 ZC.register(，禁用接口、 observers 与存储零出现', () => {
  for (const [name, src] of [['57-ticker.js', SOURCE], ['17-css-ticker.js', CSS_SOURCE]]) {
    const CODE = stripComments(src);
    const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\()/;
    const offenders = [];
    CODE.split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push(name + ' ' + (index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], name + ' 顶层出现声明以外的语句');
    const forbidden = [
      [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
      [/\binnerHTML\b/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
      [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
      [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'],
      [/\bsetInterval\b/, 'setInterval'], [/requestAnimationFrame/, 'requestAnimationFrame'],
      [/MutationObserver/, 'MutationObserver'], [/IntersectionObserver/, 'IntersectionObserver'],
      [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
      [/javascript:/i, '伪协议字面量'], [/window\.parent/, 'window.parent'], [/postMessage/, 'postMessage'],
    ];
    const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, label]) => label);
    assert.deepEqual(hits, [], name + ' 出现禁用接口: ' + hits.join('、'));
    assert.equal((CODE.match(/ZC\.register\(/g) || []).length, name === '57-ticker.js' ? 1 : 0, name + ' 的 ZC.register 数量');
  }
  assert.ok(!/github\.com/i.test(SOURCE) && !/github\.com/i.test(CSS_SOURCE), '分片源码不出现连续仓库域名');
  assert.ok(!/https?:\/\//.test(SOURCE) && !/https?:\/\//.test(CSS_SOURCE), '分片源码不出现协议串');
  assert.ok(!/(?<!\w)161(?!\w)/.test(SOURCE) && !/(?<!\w)161(?!\w)/.test(CSS_SOURCE), '分片源码不出现孤立帖号');
  assert.ok(!/elvisc06|antigravity/i.test(SOURCE) && !/elvisc06|antigravity/i.test(CSS_SOURCE), '不出现参考仓库痕迹');
});

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family／z-index／裸色注释；跑马灯关键帧在场', () => {
  const cssSrc = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc.replace(/font-family:\s*var\(--font-[a-z-]+,[^;}]*(;|$)/g, '')), '字族只经 var(--font-* 写（等宽徽标）');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  assert.ok(cssSrc.includes('@keyframes zc-ticker-marquee'), '跑马灯关键帧在场（translate3d 0→-50%）');
  assert.ok(cssSrc.includes('animation: zc-ticker-marquee var(--zc-b-dur, 42s) linear infinite'), '无限线性循环');
  assert.ok(cssSrc.includes('animation-play-state: paused'), '悬停软暂停走 play-state');
  assert.ok(cssSrc.includes('.zc-ticker-lane.is-slow .zc-b-track { animation-delay: -6s; }'), '慢道 -6s 错峰');
  assert.ok(!/prefers-reduced-motion/i.test(cssSrc), '弹幕动画忽略系统减少动态效果（裁定同款，2026-12-28）：分片 CSS 零 reduce 媒体查询');
});

test('词条：ticker.* 中英键集一致、占位符一致、代码引用的键都存在', () => {
  const tableMatch = SOURCE.match(/var ZC_TICKER_STRINGS = (\{[\s\S]*?\n    \});\n/);
  assert.ok(tableMatch, '找到词条表 ZC_TICKER_STRINGS');
  const table = vm.runInNewContext('(' + tableMatch[1] + ')');
  const zh = Object.keys(table.zh).sort();
  const en = Object.keys(table.en).sort();
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key));
  const used = [];
  const re = /zcTickerT\("([a-zA-Z0-9.]+)"\)/g;
  let m;
  while ((m = re.exec(SOURCE))) used.push(m[1]);
  assert.deepEqual(used.sort(), ['badge.author', 'track.label'], '代码引用的键收集齐全');
  used.forEach((key) => {
    assert.ok(table.zh['ticker.' + key] !== undefined, 'zh 缺 ticker.' + key);
    assert.ok(table.en['ticker.' + key] !== undefined, 'en 缺 ticker.' + key);
  });
});

/* ======================================================================
 * 整页装配联动
 * ====================================================================== */
test('整页装配：17／57 分片参与拼接、顺序在预定区间、脚本可解析、boot 后模块在册', async () => {
  const { html, parts } = assemble();
  assert.ok(parts.includes('17-css-ticker.js') && parts.includes('57-ticker.js'), '两个新分片参与拼接');
  assert.ok(parts.indexOf('17-css-ticker.js') > parts.indexOf('15-css-search.js'), 'CSS 分片在 search 样式之后');
  assert.ok(parts.indexOf('17-css-ticker.js') < parts.indexOf('20-i18n.js'), 'CSS 分片在 i18n 之前');
  assert.ok(parts.indexOf('57-ticker.js') > parts.indexOf('56-activity.js'), '模块分片在 activity 之后');
  assert.ok(parts.indexOf('57-ticker.js') < parts.indexOf('60-composer.js'), '模块分片在 composer 之前');
  assert.equal((html.match(/<script>/g) || []).length, 1, '仍是单 script 文档');
  const script = extractScript(html);
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'community-view-ticker-assembled.js' }), '拼接脚本可解析');
  assert.ok(!/github\.com/i.test(html) && !/https?:\/\//.test(html), '拼接文档无敏感字面量');

  const view = await H.boot(TOOLS_OK);
  stopAutoSync(view);
  const entry = view.zc.modules.find((m) => m.name === 'ticker');
  assert.ok(entry, 'ticker 模块经 boot 在册');
  assert.equal(typeof view.zc.ticker.ingest, 'function');
  assert.deepEqual(orderKey(view), ORDER_KEY, '不改本路挂载点相对顺序');
  assert.equal(view.clock.pending(), 0, 'boot 后零定时器');
  assert.equal(callsOf(view, 'community_list').length, 1, 'boot 取数与 T053/T039 语义一致，ticker 不加请求');
});
