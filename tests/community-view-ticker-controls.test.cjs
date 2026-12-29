'use strict';
/* tests/community-view-ticker-controls.test.cjs —— T055 弹幕控制（src/community-view/58-ticker-controls.js
 * ＋ 18-css-ticker-controls.js，配合 57-ticker 新增的 freeze／resume／setPaused／setFolded）离线回归。
 * 夹具：tests/helpers/community-view-harness.cjs 只读；community_ticker_prefs 工具用假桥桩（get／set
 * 契约形状见 result.md「给主控的接线说明」）。全部假时钟推进，零真实 sleep。
 * 覆盖（2026-12-29 B3 撤除后口径）：控制条渲染（折叠／暂停图标钮不在场、速度四档在）、
 * 已存 folded／paused 偏好读回一律忽略（不卡折叠／暂停态）、悬停暂停原地冻结、程序化暂停
 * （筛选条入口 ZC.tickerControls.setPaused）优先于悬停离开、四档切换即时生效且在途条目不重复、
 * 四档混速逐帧几何零重叠、减少动态效果下速度控件照常（裁定同款）、
 * 偏好去抖 299／300ms 边界与合并、重挂载经 get 恢复速度（folded／paused 忽略）、get 失败回缺省
 * 不重试、set 失败不改内存态、unmount 释放（含未落盘补丁冲刷）、分片静态守卫与 CSS 棘轮、词条中英对齐。 */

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

const { flush, plain, assemble, extractScript } = H;

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'community-view');
const SOURCE = fs.readFileSync(path.join(SRC_DIR, '58-ticker-controls.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(SRC_DIR, '18-css-ticker-controls.js'), 'utf8');

const FRAME = 33;
/* 挂载序只钉本路关心的相对顺序（filters → ticker → hub）：并行路会增删／挪动顶层槽位
   （#zc-quick 挪进左列 #zc-list、#zc-resilience 韧性条等），全量逐位快照对并行协作太脆 */
const orderKey = (view) => view.mountOrder().filter((id) => id === 'zc-filters' || id === 'zc-ticker' || id === 'zc-hub');
const ORDER_KEY = ['zc-filters', 'zc-ticker', 'zc-hub'];
const BASE_MS = Date.parse('2026-12-01T00:00:00Z');
const at = (hours) => new Date(BASE_MS + hours * 3600000).toISOString();

/* ---------- 夹具 ---------- */
function makePrefs(store = {}) {
  const prefs = { store: { folded: false, paused: false, speed: 1, ...store }, calls: [], failGet: false, failSet: false };
  const handler = (input) => {
    prefs.calls.push(plain(input));
    if (!input || input.action === 'get') {
      if (prefs.failGet) return { ok: false, error: 'read_failed' };
      return { ok: true, ticker: { ...prefs.store } };
    }
    if (input.action === 'set') {
      if (prefs.failSet) return { ok: false, error: 'write_failed' };
      if (!input.ticker || typeof input.ticker !== 'object') return { ok: false, error: 'invalid_input' };
      Object.assign(prefs.store, input.ticker);
      return { ok: true, ticker: { ...prefs.store } };
    }
    return { ok: false, error: 'invalid_input' };
  };
  return { prefs, handler };
}
const setCalls = (prefs) => prefs.calls.filter((c) => c.action === 'set');
const getCalls = (prefs) => prefs.calls.filter((c) => c.action === 'get');

async function controlsView(prefsBundle, opts = {}) {
  const view = await H.boot({ community_list: { ok: true, items: [] }, community_ready: { ok: true }, community_ticker_prefs: prefsBundle.handler }, opts);
  if (opts.matchMedia) view.window.matchMedia = opts.matchMedia;
  stopAutoSync(view);
  return view;
}
/* B-C 自动同步（68-fg-sync）就绪后常驻一枚 30s 自动拍定时器：本文件只钉控制条／快捷弹幕
   自身的定时器纯度，与自动拍无关——boot 后停掉自动拍（68-fg-sync 的 stop 接口，停后不续链），
   「零定时器」断言维持本模块口径（自动拍的节拍／退避归 B-C 的用例）。 */
function stopAutoSync(view) {
  if (view.zc.fgSync && typeof view.zc.fgSync.stop === 'function') view.zc.fgSync.stop();
}
function topic(number, opts = {}) {
  return {
    number,
    title: opts.title === undefined ? '话题 ' + number : opts.title,
    state: 'open', user: 'alice', labels: [], comments: 0,
    created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null,
  };
}
function listResult(items) {
  return { ok: true, source: 'network', fresh: true, fetchedAt: 0, page: 1, perPage: 25, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, items };
}
function setWidth(view, px) {
  view.el('zc-ticker').setGeometry({ clientWidth: px });
}
const stats = (view) => plain(view.zc.ticker.stats());
function tickerTrack(view) {
  const host = view.el('zc-ticker');
  return host.children.find((c) => c.classList.contains('zc-ticker-track')) || null;
}
function controlsBar(view) {
  return view.el('zc-ticker').children.find((c) => c.classList.contains('zc-tcbar')) || null;
}
function controlButtons(view) {
  /* 控制条＝说明行（W2 照参考 b-meta 重做；2026-12-29 B3 撤两钮后）：
     [meta-left(hint＋guide), meta-right(速度组, pill)] */
  const bar = controlsBar(view);
  assert.ok(bar, '控制条在宿主内');
  const metaRight = bar.children[1];
  const speeds = metaRight.children[0];
  return {
    bar,
    metaLeft: bar.children[0],
    metaRight,
    speeds,
    speedButtons: Array.prototype.slice.call(speeds.children),
    pill: metaRight.children[1],
  };
}
function speedButtonsOf(view) {
  return controlButtons(view).speedButtons.map((b) => Number(b.attrs['data-speed']));
}
function clickSpeed(view, value) {
  const btn = controlButtons(view).speedButtons.find((b) => Number(b.attrs['data-speed']) === value);
  assert.ok(btn, '存在 ' + value + '× 速度按钮');
  btn.fire('click', {});
}
const bubbleText = (row) => {
  const t = row.querySelector('.zc-b-text');
  return t === null ? row.textContent : t.textContent;
};
function unitsOf(text) {
  let units = 0;
  for (const ch of text) units += ch.codePointAt(0) >= 0x2E80 ? 1 : 0.55;
  return units;
}
function estW(row) {
  let w = 102 + Math.min(Math.round(unitsOf(bubbleText(row)) * 12), 240);
  const user = row.querySelector('.zc-b-user');
  if (user !== null) w += Math.round(unitsOf(user.textContent) * 11) + 6;
  if (row.querySelector('.zc-b-badge.is-owner') !== null) w += 40;
  return w;
}
function laneOverlaps(view) {
  const track = tickerTrack(view);
  const hits = [];
  if (!track) return hits;
  for (const lane of track.children) {
    const list = [];
    for (const row of lane.children) {
      list.push({ x: parseFloat(row.style.getPropertyValue('--zc-ticker-x')), w: estW(row), text: bubbleText(row) });
    }
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w) hits.push([a.text.slice(0, 8), b.text.slice(0, 8)]);
      }
    }
  }
  return hits;
}

/* ======================================================================
 * 控制条渲染
 * ====================================================================== */
test('控制条：挂在 #zc-ticker 内、persist 标记、速度四档（折叠／暂停图标钮不在场）、不新增挂载点', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  const bar = controlsBar(view);
  assert.ok(bar, '控制条在 #zc-ticker 宿主内');
  assert.equal(bar.attrs['data-zc-ticker-persist'], '1', '带持久标记：轨道重建时保留');
  assert.equal(bar.attrs.role, 'toolbar');
  const { speedButtons, metaLeft, pill } = controlButtons(view);
  /* B3 撤除（2026-12-29）：控制条上只剩速度四档是按钮，折叠／暂停图标钮不再创建 */
  const barButtons = bar.querySelectorAll('button');
  assert.ok(barButtons.length === 4, '控制条恰四枚按钮＝速度四档（折叠／暂停钮不在场）');
  for (const btn of barButtons) {
    assert.ok(btn.attrs['data-speed'] !== undefined, '控制条按钮全是速度档（带 data-speed）');
  }
  assert.deepEqual(speedButtonsOf(view), [0.5, 1, 1.5, 2]);
  assert.equal(speedButtons[1].attrs['aria-pressed'], 'true', '缺省 1× 选中');
  /* 说明行（照参考 b-meta）：左＝计数 hint＋上弹幕指引灰字；右＝速度四档／提示 pill */
  assert.ok(metaLeft.textContent.includes('全仓库实时动态'), '说明行 hint 在场');
  assert.ok(metaLeft.textContent.includes('如何上弹幕'), '说明行指引在场');
  assert.ok(metaLeft.textContent.includes('0 条'), '尚无数据时计数为 0');
  assert.equal(pill.textContent, '悬停驻停 · 点击切帖', '暂停提示 pill 缺省态文案');
  for (const btn of speedButtons) {
    assert.equal(btn.tag, 'button', '原生 button 键盘可达');
    assert.ok(btn.attrs['aria-label'] || btn.textContent, '有可访问名');
  }
  assert.equal(view.clock.pending(), 0, '无数据时零定时器（get 惰性到首次武装）');
  assert.deepEqual(orderKey(view), ORDER_KEY, '弹幕区槽位相对顺序不变（不新增本路挂载点）');
  assert.deepEqual(getCalls(bundle.prefs), [], 'mount 不读偏好（零首屏工具调用）');
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  assert.deepEqual(getCalls(bundle.prefs), [{ action: 'get' }], '首次武装（ingest）读一次偏好');
  assert.equal(view.clock.pending(), 0, '跑马灯零定时器（get 的 api 兜底随微任务结算）');
  /* 悬停驻停 pill：监听挂在轨道容器上（C09），有轨道后才可触发 */
  assert.equal(speedButtons[1].attrs['aria-label'], '弹幕滚动速度 1.0x', '逐钮 aria 前缀＝速度组 aria（参考 danmakuSpeedAria）');
  tickerTrack(view).fire('mouseenter', {});
  assert.equal(pill.textContent, '悬停已驻停 · 点击切入对应讨论串', '悬停驻停态文案（轨道容器悬停）');
  assert.ok(pill.classList.contains('is-hover'));
  tickerTrack(view).fire('mouseleave', {});
  assert.equal(pill.textContent, '悬停驻停 · 点击切帖');
  /* 控制条／说明行上悬停不再驻停（C09）：pill 不变、不冻结 */
  controlButtons(view).bar.fire('mouseenter', {});
  assert.equal(pill.textContent, '悬停驻停 · 点击切帖', '控制条悬停不变 pill 文案');
  assert.ok(!pill.classList.contains('is-hover'));
  assert.equal(stats(view).frozen, false, '控制条悬停不冻结弹幕');
  /* 说明行计数随活动池更新（前面 0 条断言之后喂数） */
  assert.ok(controlButtons(view).metaLeft.textContent.includes('1 条'), '武装后计数随活动池更新');
});

/* ======================================================================
 * 撤除面（B3，2026-12-29）：折叠／暂停图标钮不在场；已存折叠／暂停偏好一律视为未折叠／播放中
 * ====================================================================== */
test('已存折叠偏好读回一律忽略（folded:true 视为未折叠）：照常起播、零定时器', async () => {
  const bundle = makePrefs({ folded: true });
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '短' }), topic(2, { title: '短' }), topic(3, { title: '短' })]));
  await flush();
  await flush();
  assert.ok(stats(view).folded === false, '已存 folded:true 被忽略：未折叠（撤钮后无 UI 可展开，不能卡死）');
  assert.ok(stats(view).running === true, '视为未折叠：照常起播');
  assert.equal(stats(view).shown, 3);
  assert.ok(tickerTrack(view) !== null, '轨道在场（引擎不动，轨道照常）');
  assert.ok(view.el('zc-ticker').classList.contains('is-live'), '宿主带 is-live 播放态');
  assert.equal(view.clock.pending(), 0, '起播后零定时器（动画全在 CSS 关键帧）');
});

/* ======================================================================
 * 悬停暂停（原地冻结帧）与全局暂停
 * ====================================================================== */
test('悬停暂停（C09：监听挂轨道容器）：is-frozen 软停（running 不变、宿主类切换），离开解冻；全程零定时器', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '长'.repeat(40) })]));
  await flush();
  const host = view.el('zc-ticker');
  const track = tickerTrack(view);
  assert.equal(stats(view).running, true);
  assert.equal((track.listeners.mouseenter || []).length, 1, '悬停监听挂在轨道容器（不挂宿主）');
  assert.equal((host.listeners.mouseenter || []).length, 0, '宿主无常驻悬停监听');
  track.fire('mouseenter', {});
  assert.equal(stats(view).frozen, true, '悬停冻结');
  assert.equal(stats(view).running, true, '软停不改 running（播放态语义）');
  assert.ok(host.classList.contains('is-frozen'), '宿主带 is-frozen（CSS play-state paused）');
  assert.equal(view.clock.pending(), 0, '悬停暂停零定时器（动画归 CSS）');
  view.advance(600);
  assert.equal(stats(view).frozen, true, '帧推进不改变软停态');
  track.fire('mouseleave', {});
  assert.equal(stats(view).frozen, false, '离开解冻');
  assert.ok(!host.classList.contains('is-frozen'));
  assert.equal(stats(view).running, true);
  assert.equal(view.clock.pending(), 0);
  /* 轨道重建：监听随新轨道重挂（旧轨道摘除），悬停语义不变 */
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '长'.repeat(40) }), topic(2)]));
  await flush();
  const track2 = tickerTrack(view);
  assert.ok(track2 !== track, '前置：整轨重建');
  assert.equal((track.listeners.mouseenter || []).length, 0, '旧轨道监听摘除');
  assert.equal((track2.listeners.mouseenter || []).length, 1, '新轨道重挂');
  track2.fire('mouseenter', {});
  assert.equal(stats(view).frozen, true, '重建后悬停照常冻结');
  track2.fire('mouseleave', {});
  assert.equal(stats(view).frozen, false);
});

test('程序化暂停（筛选条入口 ZC.tickerControls.setPaused）优先于悬停离开：硬停，解除后回放；pill 显示已暂停', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '长'.repeat(40) })]));
  await flush();
  view.zc.tickerControls.setPaused(true);
  view.advance(300);   // 偏好去抖落盘
  await flush();       // api 结算与去抖写都要过微任务
  assert.equal(stats(view).paused, true);
  assert.equal(stats(view).running, false, '暂停硬停');
  assert.equal(stats(view).frozen, false, '暂停不是悬停冻结');
  assert.ok(!view.el('zc-ticker').classList.contains('is-live'));
  assert.equal(view.clock.pending(), 0);
  tickerTrack(view).fire('mouseleave', {});
  assert.equal(stats(view).running, false, '悬停离开不解除全局暂停');
  tickerTrack(view).fire('mouseenter', {});
  assert.equal(stats(view).frozen, false, '暂停期间悬停不产生冻结');
  tickerTrack(view).fire('mouseleave', {});
  view.advance(500);
  assert.equal(stats(view).running, false, '暂停期间保持硬停');
  assert.ok(controlButtons(view).pill.textContent === '双轨已暂停', 'pill 三态文案保留（程序化暂停仍可见）');
  view.zc.tickerControls.setPaused(false);   // 程序化解除（筛选条「暂停双轨」同款链）
  assert.equal(stats(view).paused, false);
  assert.equal(stats(view).running, true, '解除后回放');
  await flush();
  view.advance(300);   // 去抖落盘
  await flush();
  view.advance(400);
  await flush();
  assert.equal(view.clock.pending(), 0);
});

test('程序化暂停下 ingest 只武装不起播；解除后继续', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  view.zc.tickerControls.setPaused(true);
  view.advance(300);   // 偏好去抖落盘
  await flush();       // api 结算与去抖写都要过微任务
  setWidth(view, 300);
  const added = view.zc.ticker.ingest('list', listResult([topic(1), topic(2)]));
  await flush();   // 控制条首次武装读偏好：api 兜底定时器随微任务结算
  assert.equal(added, 2, '数据照常入池');
  const s = stats(view);
  assert.equal(s.armed, true);
  assert.equal(s.running, false, '暂停期间不起播');
  assert.equal(view.clock.pending(), 0);
  view.zc.tickerControls.setPaused(false);
  assert.equal(stats(view).running, true, '解除后起播');
  view.advance(3000);
  assert.equal(stats(view).shown, 2);
});

/* ======================================================================
 * 四档速度（卡面举证：0.5／1／1.5／2 切换无重复）
 * ====================================================================== */
test('四档切换即时生效：时长折算只改 --zc-b-dur 不改结构（轨道身份保留），池条目不重复', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '长'.repeat(40) })]));
  await flush();
  const trackBefore = tickerTrack(view);
  const laneBefore = tickerTrack(view).children[0].children[0];
  const baseDur = parseFloat(laneBefore.style.getPropertyValue('--zc-b-dur'));
  assert.equal(baseDur, Math.max(30, 1 * 6.2), '单条正道取下限 30');
  for (const speed of [0.5, 1, 1.5, 2]) {
    clickSpeed(view, speed);
    assert.equal(stats(view).speed, speed, '切换即时生效 ' + speed + '×');
    assert.deepEqual(stats(view).activeKeys, ['topic:1'], '池条目不变（key 不重复出现）');
    assert.equal(tickerTrack(view), trackBefore, '调速不重建轨道');
    const laneNow = tickerTrack(view).children[0].children[0];
    assert.equal(laneNow, laneBefore, 'marquee 轨身份保留');
    assert.equal(parseFloat(laneNow.style.getPropertyValue('--zc-b-dur')), Math.max(30, 1 * 6.2) / speed, speed + '× 时长折算');
  }
  view.advance(300);
  assert.equal(setCalls(bundle.prefs).length >= 1, true, '速度操作进入去抖写');
});

test('四档混速全程：结构稳定、池零重复、零定时器（动画全在 CSS 关键帧）', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  setWidth(view, 300);
  const speeds = [0.5, 1, 1.5, 2];
  view.zc.ticker.ingest('list', listResult([
    topic(1, { title: '长'.repeat(40) }),
    topic(2, { title: '短' }),
    topic(3, { title: '中等长度弹幕' }),
  ]));
  await flush();   // 控制条首次武装读偏好：api 结算后放行首播
  const trackBefore = tickerTrack(view);
  for (let k = 0; k < speeds.length * 3; k += 1) {
    clickSpeed(view, speeds[k % speeds.length]);
    const keys = stats(view).activeKeys;
    assert.equal(new Set(keys).size, keys.length, '第 ' + k + ' 轮池条目零重复');
    assert.equal(stats(view).pool, 3, '池大小稳定');
  }
  assert.equal(tickerTrack(view), trackBefore, '混速全程不重建轨道');
  await flush();   // 混速期间的去抖写与 api 超时兜底都要在微任务里结算
  view.advance(400);   // 追平可能晚到的去抖写
  await flush();   // 该去抖写触发的 api 调用同样要在微任务里结算
  assert.equal(view.clock.pending(), 0);
});

/* ======================================================================
 * 减少动态效果：速度控件照常（裁定同款）
 * ====================================================================== */
test('减少动态效果：速度按钮照常可用（动画忽略 reduce）', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle, { matchMedia: () => ({ matches: true }) });
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  const { speedButtons } = controlButtons(view);
  for (const btn of speedButtons) {
    assert.equal(btn.attrs.disabled, undefined, '速度按钮不禁用（动画忽略 reduce）');
  }
  clickSpeed(view, 2);
  assert.equal(stats(view).speed, 2, 'reduce 下调速生效');
});

/* ======================================================================
 * 偏好：去抖写、重开恢复、失败路径
 * ====================================================================== */
test('偏好去抖：操作后 299ms 未写、第 300ms 写一次，多操作合并为一个补丁', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  view.zc.tickerControls.setPaused(true);   // 程序化暂停（筛选条入口）仍走同一条持久化链
  clickSpeed(view, 2);
  view.advance(299);
  assert.equal(setCalls(bundle.prefs).length, 0, '300ms 内不落盘');
  view.advance(1);
  const sets = setCalls(bundle.prefs);
  assert.equal(sets.length, 1, '去抖合并成一次写');
  assert.deepEqual(sets[0], { action: 'set', ticker: { paused: true, speed: 2 } });
  view.advance(1000);
  assert.equal(setCalls(bundle.prefs).length, 1, '不重复写');
});

test('偏好恢复：速度照常恢复；已存 paused:true／folded:true 一并忽略（读回形状向后兼容不报错）', async () => {
  const bundle = makePrefs({ folded: true, paused: true, speed: 1.5 });
  const view = await controlsView(bundle);
  assert.deepEqual(getCalls(bundle.prefs), [], 'mount 不读偏好（惰性到首次武装）');
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '短' })]));
  await flush();
  await flush();
  const s = stats(view);
  assert.ok(s.folded === false, '已存 folded:true 被忽略：未折叠');
  assert.ok(s.paused === false, '已存 paused:true 被忽略：播放中（撤钮后无 UI 可恢复，不能卡暂停态）');
  assert.ok(s.running === true, '照常起播');
  assert.ok(s.speed === 1.5, '速度恢复');
  assert.deepEqual(speedButtonsOf(view), [0.5, 1, 1.5, 2], '控制条仍有速度四档');
  const pressed = controlButtons(view).speedButtons.map((b) => b.attrs['aria-pressed']);
  assert.deepEqual(pressed, ['false', 'false', 'true', 'false'], '1.5× 按钮选中态恢复');
  assert.deepEqual(getCalls(bundle.prefs), [{ action: 'get' }], '首次武装读一次');
  view.advance(FRAME);
  assert.ok(stats(view).running === true, '起播持续');
});

test('偏好 get 失败：回缺省且不重试（不采用远端旧值）', async () => {
  const bundle = makePrefs({ speed: 2, folded: true });
  bundle.prefs.failGet = true;
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  assert.equal(stats(view).speed, 1, '缺省速度（不用远端旧值 2）');
  assert.equal(stats(view).folded, false, '缺省展开');
  assert.equal(stats(view).paused, false, '缺省播放');
  view.advance(60000);   // 芯片估宽比旧文本行长：留足播完时间再断言零定时器
  assert.equal(getCalls(bundle.prefs).length, 1, '只读一次，不重试');
  assert.equal(view.clock.pending(), 0);
});

test('偏好 set 失败：内存态保持、用户操作不受影响', async () => {
  const bundle = makePrefs();
  bundle.prefs.failSet = true;
  const view = await controlsView(bundle);
  clickSpeed(view, 2);
  view.advance(400);
  assert.equal(setCalls(bundle.prefs).length, 1, '写已发出');
  assert.equal(bundle.prefs.store.speed, 1, '远端未变');
  assert.equal(stats(view).speed, 2, '内存态保持用户选择');
  clickSpeed(view, 1.5);
  view.advance(400);
  assert.equal(stats(view).speed, 1.5, '后续操作照常');
});

/* ======================================================================
 * unmount 释放
 * ====================================================================== */
test('unmount：控制条与样式摘除、监听归零（含轨道容器上的悬停监听）、去抖定时器清零并冲刷未落盘补丁；重挂可再用', async () => {
  const bundle = makePrefs();
  const view = await controlsView(bundle);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1)]));
  await flush();
  clickSpeed(view, 2);   // 产生待落盘补丁（折叠钮已撤，调速操作同链）
  const track = tickerTrack(view);
  const entry = view.zc.modules.find((m) => m.name === 'ticker-controls');
  entry.module.unmount();
  await flush();   // 卸载冲刷的 set 调用与其 api 超时兜底都在微任务里结算
  assert.ok(controlsBar(view) === null, '控制条摘除');
  assert.ok(view.doc.getElementById('zc-tc-style') === null, '样式元素摘除');
  assert.equal((track.listeners.mouseenter || []).length, 0, '轨道容器悬停监听移除（C09）');
  assert.equal((track.listeners.mouseleave || []).length, 0);
  assert.equal(view.clock.pending(), 0, '去抖定时器清零');
  assert.equal(setCalls(bundle.prefs).length, 1, '未落盘补丁在卸载时冲刷');
  entry.module.mount();
  assert.ok(controlsBar(view) !== null, '重挂后控制条回来');
  assert.deepEqual(getCalls(bundle.prefs).length >= 2, true, '重挂重新读偏好');
});

/* ======================================================================
 * 分片静态守卫（与骨架守卫同口径）与词条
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

test('分片顶层只有声明与一行 ZC.register(，禁用接口、存储与轮询零出现', () => {
  for (const [name, src] of [['58-ticker-controls.js', SOURCE], ['18-css-ticker-controls.js', CSS_SOURCE]]) {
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
    /* T056 起本分片承载两个模块：ticker-controls ＋ quick（快捷弹幕），恰两处 register */
    assert.equal((CODE.match(/ZC\.register\(/g) || []).length, name === '58-ticker-controls.js' ? 2 : 0, name + ' 的 ZC.register 数量');
  }
  assert.ok(!/github\.com/i.test(SOURCE) && !/github\.com/i.test(CSS_SOURCE), '分片源码不出现连续仓库域名');
  assert.ok(!/https?:\/\//.test(SOURCE) && !/https?:\/\//.test(CSS_SOURCE), '分片源码不出现协议串');
  assert.ok(!/(?<!\w)161(?!\w)/.test(SOURCE) && !/(?<!\w)161(?!\w)/.test(CSS_SOURCE), '分片源码不出现孤立帖号');
});

test('CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family、无 z-index、无裸色注释', () => {
  const cssSrc = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
  /* C10：手动暂停 pill 只换文案不变色（参考仅悬停态 amber，L3218） */
  assert.ok(!/\.zc-tc-pause-pill\.is-paused/.test(cssSrc), '手动暂停无琥珀着色规则');
  assert.ok(/\.zc-tc-pause-pill\.is-hover/.test(cssSrc), '悬停驻停 amber 保留');
  /* B3 撤除（2026-12-29）：暂停图标钮不在场，pause↔play 图标互换规则一并删除 */
  assert.ok(!/zc-tc-ico-(play|pause)/.test(cssSrc), '暂停图标钮的互换规则已撤（无孤儿样式）');
  /* E1：reduce 块与死规则（速度钮恒可点）已删（.zc-qk .zc-btn:disabled 的禁用灰是活规则，不在其列） */
  assert.ok(!/prefers-reduced-motion/i.test(cssSrc), '零 reduce 媒体查询（裁定：动画忽略系统减少动态效果）');
  assert.ok(!/\.zc-tc-speed:disabled/.test(cssSrc), '速度钮 :disabled 死规则已删（恒可点）');
});

test('词条：tickerctl.* 中英键集一致、占位符一致、代码引用的键都存在', () => {
  const tableMatch = SOURCE.match(/var ZC_TICKER_CONTROLS_STRINGS = (\{[\s\S]*?\n    \});\n/);
  assert.ok(tableMatch, '找到词条表 ZC_TICKER_CONTROLS_STRINGS');
  const table = vm.runInNewContext('(' + tableMatch[1] + ')');
  const zh = Object.keys(table.zh).sort();
  const en = Object.keys(table.en).sort();
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key));
  const used = [];
  const re = /zcTcT\("([a-zA-Z0-9.]+)"/g;
  let m;
  while ((m = re.exec(SOURCE))) used.push(m[1]);
  assert.deepEqual([...new Set(used)].sort(), ['bar', 'meta.guide', 'meta.hint', 'pill.default', 'pill.hover', 'pill.paused', 'speeds', 'speeds.title'], '代码引用的键收集齐全');
  used.forEach((key) => {
    assert.ok(table.zh['tickerctl.' + key] !== undefined, 'zh 缺 tickerctl.' + key);
    assert.ok(table.en['tickerctl.' + key] !== undefined, 'en 缺 tickerctl.' + key);
  });
});

/* ======================================================================
 * 整页装配联动
 * ====================================================================== */
test('整页装配：58／18 分片参与拼接、顺序在预定区间、脚本可解析、boot 后模块在册', async () => {
  const bundle = makePrefs();
  const { html, parts } = assemble();
  assert.ok(parts.includes('58-ticker-controls.js') && parts.includes('18-css-ticker-controls.js'), '两个新分片参与拼接');
  assert.ok(parts.indexOf('18-css-ticker-controls.js') > parts.indexOf('17-css-ticker.js'), 'CSS 分片在 ticker 样式之后');
  assert.ok(parts.indexOf('18-css-ticker-controls.js') < parts.indexOf('20-i18n.js'), 'CSS 分片在 i18n 之前');
  assert.ok(parts.indexOf('58-ticker-controls.js') > parts.indexOf('57-ticker.js'), '模块分片在 ticker 之后');
  assert.ok(parts.indexOf('58-ticker-controls.js') < parts.indexOf('60-composer.js'), '模块分片在 composer 之前');
  assert.equal((html.match(/<script>/g) || []).length, 1, '仍是单 script 文档');
  const script = extractScript(html);
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'community-view-ticker-controls-assembled.js' }), '拼接脚本可解析');
  assert.ok(!/github\.com/i.test(html) && !/https?:\/\//.test(html), '拼接文档无敏感字面量');

  const view = await H.boot({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
    community_ticker_prefs: bundle.handler,
  });
  stopAutoSync(view);
  const entry = view.zc.modules.find((m) => m.name === 'ticker-controls');
  assert.ok(entry, 'ticker-controls 模块经 boot 在册');
  assert.ok(controlsBar(view) !== null, '控制条随 boot 挂载');
  assert.deepEqual(orderKey(view), ORDER_KEY, '不改本路挂载点相对顺序');
  assert.equal(view.clock.pending(), 0, 'boot 后零定时器');
  assert.equal(typeof view.zc.tickerControls.state, 'function', '接口面在');
});

/* ======================================================================
 * 桩／真机语义一致性（A06 复核修正）：分片禁止读取测试桩专有字段
 * ====================================================================== */
test('桩一致性：src/community-view 分片不读 .attrs（测试桩专有字段，真实 DOM 恒 undefined）', () => {
  const fs2 = require('node:fs');
  const offenders = [];
  for (const name of fs2.readdirSync(SRC_DIR)) {
    if (!/^\d\d-[A-Za-z0-9_-]+\.js$/.test(name)) continue;
    const src = fs2.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    if (/\.attrs\b/.test(code)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], '读 .attrs 的分片（真实 DOM 无此字段）: ' + offenders.join('、') + '——属性读取一律走 getAttribute');
});

/* ======================================================================
 * 首播闸：读偏好期间不起播（显式命名用例，A06 建议）
 * ====================================================================== */
test('首播闸：community_ticker_prefs 的 get 挂起期间不起播，放行后按恢复的偏好起播', async () => {
  let release;
  const hang = new Promise((resolve) => { release = () => resolve({ ok: true, ticker: { folded: false, paused: false, speed: 2 } }); });
  const calls = [];
  const view = await H.boot({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
    community_ticker_prefs: (input) => {
      calls.push(plain(input));
      return input && input.action === 'get' ? hang : { ok: true, ticker: { ...{ folded: false, paused: false, speed: 2 } } };
    },
  });
  stopAutoSync(view);
  setWidth(view, 300);
  view.zc.ticker.ingest('list', listResult([topic(1, { title: '短' })]));
  await flush();   // 微任务跑完：get 仍挂起
  assert.deepEqual(calls, [{ action: 'get' }]);
  assert.equal(stats(view).running, false, '读偏好期间不起播');
  assert.equal(stats(view).armed, true, '数据已武装');
  assert.ok(!view.el('zc-ticker').classList.contains('is-live'), '首播闸期间宿主无 is-live');
  assert.equal(view.clock.pending(), 1, '仅 get 的 15s 兜底定时器在场');
  view.advance(600);
  assert.equal(stats(view).running, false, '挂起期间不播放');
  release();       // 放行 get：恢复 speed 2 → 首播闸放行
  await flush();
  assert.equal(stats(view).running, true, '读完放行起播');
  assert.equal(stats(view).speed, 2, '恢复的偏好已生效');
  assert.equal(stats(view).shown, 1, '条目在道（跑马灯池）');
  assert.equal(view.clock.pending(), 0, '跑马灯零定时器，get 兜底随放行结算');
  view.advance(20000);
  await flush();
  assert.equal(view.clock.pending(), 0, '定时器全部归零');
});
