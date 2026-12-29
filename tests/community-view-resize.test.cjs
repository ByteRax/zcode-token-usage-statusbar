'use strict';
/* tests/community-view-resize.test.cjs —— 容器宽度变化与整页栅格（45-modules.js 的 layout 模块
 * + 10-css-shell.js）的交互回归（W2 照参考页重做后口径：固定双列、无可拖分隔条、无折叠窗格）。
 * 覆盖：容器宽度变化 → 单列/双列模式切换（880 边界两侧）；hub 子结构恒定（分隔条永不挂载）；
 * 偏好零读写（community_ui_prefs 全程零调用）；假观察器注入（remount）验证 observe 只挂根容器、
 * 回调驱动重判、unmount 断开；兼容钩子（showList/showDetail/cardActivated）在任意宽度都是
 * no-op 且不抛；属性契约（data-zc-mode／data-zc-left）属 #zc-app，布局模块全程不置不移除。
 * 夹具：tests/helpers/community-view-harness.cjs（DOM 桩不产生 ResizeObserver——恰好用于验证
 * 退化口径；假观察器由本文件自备最小桩，经模块 remount 注入，helpers 只读使用）。 */

const assert = require('node:assert/strict');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain } = H;

const LIST_OK = {
  ok: true, items: [
    { number: 1, title: '话题一' },
    { number: 2, title: '话题二' },
  ],
};
const TOOLS = {
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
};
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS, tools || {}), opts);
const layout = (view) => view.zc.layout;
const st = (view) => plain(layout(view).state());
const setWidth = (view, width) => {
  view.doc.body.setGeometry({ clientWidth: width });
  layout(view).refresh();
};
const hub = (view) => view.el('zc-hub');
const app = (view) => view.el('zc-app');
const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
const docBase = (view) => docListenerCount(view);
/* 首屏 list 成功喂弹幕（在播帧链）：零定时器断言前先推进播完归零（条目出屏即停，非轮询） */
const drainTicker = (view) => view.advance(60000);

/* 可注入的假 ResizeObserver：记录回调与观察目标，disconnect 打标记（经模块 remount 生效） */
function makeFakeRO() {
  const instances = [];
  const FakeRO = function (cb) {
    this.cb = cb;
    this.target = null;
    this.disconnected = false;
    instances.push(this);
  };
  FakeRO.prototype.observe = function (target) { this.target = target; };
  FakeRO.prototype.disconnect = function () { this.disconnected = true; };
  FakeRO.instances = instances;
  return FakeRO;
}

/* ======================================================================
 * 宽度链：模式切换与栅格子结构
 * ====================================================================== */
test('宽度变化走完整链：880 单列 → 881 双列 → 600 单列 → 回 1024 双列；hub 子结构恒定（分隔条永不挂载）', async () => {
  const view = await boot();
  for (const [width, expected] of [[880, 'single'], [881, 'split'], [600, 'single'], [1024, 'split']]) {
    setWidth(view, width);
    assert.equal(st(view).mode, expected, '宽度 ' + width + ' → ' + expected);
    assert.deepEqual(hub(view).children.map((n) => n.id), ['zc-list', 'zc-detail'],
      '宽度 ' + width + '：hub 恰 list+detail（无分隔条节点）');
    assert.ok(view.el('zc-splitbar') === null, '宽度 ' + width + '：分隔条不存在');
    assert.equal(hub(view).style.getPropertyValue('--zc-split'), '', '宽度 ' + width + '：不写分隔宽度变量');
    assert.equal(app(view).getAttribute('data-zc-mode'), null, 'data-zc-mode 契约属 #zc-app（W1 专用），布局模块不写');
    assert.equal(app(view).getAttribute('data-zc-left'), null, 'data-zc-left 契约属 #zc-app（W3 专用），布局模块不写');
  }
  drainTicker(view);
  assert.deepEqual(view.calls.map((c) => c.name).filter((n) => n === 'community_ui_prefs'), [],
    '全程零 community_ui_prefs 调用（旧分隔宽度链已随参考移除）');
});

test('边界两侧连续抖动：881/880 高频切换模式判定稳定、零定时器零监听增量', async () => {
  const view = await boot();
  const base = docBase(view);
  for (let i = 0; i < 10; i += 1) {
    setWidth(view, i % 2 === 0 ? 881 : 880);
    assert.equal(st(view).mode, i % 2 === 0 ? 'split' : 'single');
  }
  drainTicker(view);
  assert.equal(view.clock.pending(), 0, '零定时器（无去抖写、无轮询）');
  assert.equal(docListenerCount(view), base, '零监听增量');
});

/* ======================================================================
 * 假观察器注入（remount）
 * ====================================================================== */
test('假观察器注入（remount）：observe 只挂根容器，回调驱动模式切换，unmount disconnect', async () => {
  const view = await boot();
  const FakeRO = makeFakeRO();
  view.window.ResizeObserver = FakeRO;
  const entry = view.zc.modules.find((m) => m.name === 'layout');
  entry.module.unmount();
  entry.module.mount();
  await flush();
  assert.equal(st(view).observed, true, '重挂后走观察器口径');
  assert.equal(FakeRO.instances.length, 1, '恰建一个观察器');
  assert.equal(FakeRO.instances[0].target, view.doc.body, '只观察根容器（body＝container query 的容器）');

  view.doc.body.setGeometry({ clientWidth: 1024 });
  FakeRO.instances[0].cb();   // 模拟宿主回调：容器尺寸变化
  assert.equal(st(view).mode, 'split', '回调驱动重判模式');

  drainTicker(view);
  entry.module.unmount();
  assert.equal(FakeRO.instances[0].disconnected, true, 'unmount 断开观察器');
  assert.equal(st(view).observed, false);
  assert.equal(docListenerCount(view), docBase(view), '零布局模块监听残留');
  assert.equal(view.clock.pending(), 0, '零定时器残留');
  assert.deepEqual(hub(view).children.map((n) => n.id), ['zc-list', 'zc-detail'], '子结构不变');
});

/* ======================================================================
 * 兼容钩子与属性契约的运行链
 * ====================================================================== */
test('兼容钩子：showList/showDetail/cardActivated 在单列与双列都是 no-op 且不抛、不写属性', async () => {
  const view = await boot();
  for (const width of [800, 1024]) {
    setWidth(view, width);
    assert.doesNotThrow(() => {
      view.zc.layout.showList();
      view.zc.layout.showDetail();
      view.zc.layout.cardActivated();
    }, '宽度 ' + width + '：兼容钩子不抛');
    assert.ok(hub(view).getAttribute('data-zc-pane') === null, '不存在窗格互斥属性（旧机制退场）');
  }
});

test('属性契约运行链：布局模块永不置/移除 #zc-app 的 data-zc-mode 与 data-zc-left（属 W1/W3）', async () => {
  const view = await boot();
  setWidth(view, 1024);
  /* 外部（模拟 W1/W3）置上契约属性后，布局模块的刷新不得碰它们 */
  app(view).setAttribute('data-zc-mode', 'new-issue');
  app(view).setAttribute('data-zc-left', 'collapsed');
  setWidth(view, 800);
  setWidth(view, 1280);
  assert.equal(app(view).getAttribute('data-zc-mode'), 'new-issue', '刷新不清外部契约属性');
  assert.equal(app(view).getAttribute('data-zc-left'), 'collapsed', '刷新不清外部契约属性');
});
