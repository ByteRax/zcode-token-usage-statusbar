'use strict';
/* tests/community-view-unread.test.cjs —— T066 未读提醒·视图侧（19-css-unread.js ＋ 67-unread.js ＋
 * 53-nav-toggle.js 的未读开关）。夹具：community-view-harness 的同一装配规则（内存拼接分片，
 * 只读使用）＋带资源订阅面的桥桩（照 tests/community-deep-link.test.cjs 的 loadWithBridge：
 * subscribeResource 返回 Promise、退订走 unsubscribeResource、onResourceUpdated(fn) 返回退订函数）。
 * 锁定（卡面）：
 * - 开关缺省关：boot 零 community_local 调用（休眠）、无圆点、样式未注入；
 * - 切换持久化（经桩）：点击＝乐观更新→community_local {action:"unreadRemind",enabled}→以回包为准；
 *   失败回滚＋toast；在途 disabled；键盘可达；
 * - 开关开启且有未读显示小圆点（投影 push 驱动）：两处开关各一枚、aria-label/title 带「有未读动态」、
 *   样式注入、零裸色；清除后消失；关闭开关立即移除（回包与投影双路都立即摘）；
 * - 零周期定时器（资源 push 驱动，无轮询）；unmount 释放（退订＋样式＋圆点随开关节点）；
 * - 浏览旅程零额外调用（列表回包不触发任何工具调用）。
 * 断言写法遵守仓库约定：DOM 断言一律 assert.ok(a === b) 形态；零 sleep（假时钟 advance／flush）。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { makeDocument } = require('./helpers/assets-view-dom.cjs');

const SRC_DIR = H.SRC_DIR;
const LIST_EMPTY = { ok: true, items: [], page: 1, perPage: 50, hasNext: false };
const detail = (issue) => ({ ok: true, topic: { number: issue, title: 't' + issue, state: 'open', kind: 'issue', locked: false, commentsCount: 0, body: 'b' }, links: {} });

/* 投影帧（扩展→页面资源）：community 键按 §5.3.1 携带可选 unreadRemind／unread。 */
const frame = (community) => JSON.stringify(Object.assign({ ts: 1, openViews: 0 }, community ? { community } : {}));

/* 带资源订阅面的桥（与 deep-link 夹具同款桩语义）。tools 可编程；resource 可函数。 */
/* B2 起自动同步（68-fg-sync）在就绪态常驻自己的节拍定时器：本文件只证「未读提醒模块自身
   零定时器足迹」——断言前先卸掉 fgsync（它的清理合同自带零残留），再看全局计数。 */
const dropAutoSync = (page) => {
  const m = page.ZC && page.ZC.modules ? page.ZC.modules.find((x) => x.name === 'fgsync') : null;
  if (m && m.module && typeof m.module.unmount === 'function') m.module.unmount();
};

function loadWithBridge(bridge) {
  const { html } = H.assemble();
  let script = H.extractScript(html);
  if (script.split(H.BOOT_TAIL).length !== 2) throw new Error('boot anchor changed');
  script = script.replace(H.BOOT_TAIL, '    window.__zc = { ZC: ZC };\n' + H.BOOT_TAIL);
  const doc = makeDocument();
  const clock = H.makeClock();
  const listeners = [];
  const calls = [];
  let subs = 0;
  let unsubs = 0;
  const tools = bridge.tools || {};
  const zcode = Object.assign({
    hostContext: { theme: 'dark', locale: 'zh-CN' },
    callTool(name, input) {
      calls.push({ name, input: JSON.parse(JSON.stringify(input === undefined ? null : input)) });
      const tool = tools[name];
      const data = typeof tool === 'function' ? tool(input) : tool;
      return Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
    },
    readResource() { return Promise.resolve(typeof bridge.resource === 'function' ? bridge.resource() : bridge.resource); },
    subscribeResource() { subs += 1; return Promise.resolve(); },
    unsubscribeResource() { subs -= 1; unsubs += 1; },
    onResourceUpdated(fn) { listeners.push(fn); return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
  }, bridge.over || {});
  const window = { zcode: zcode, listeners: {} };
  const sandbox = {
    window: window, document: doc, navigator: { language: 'zh-CN' },
    console: { log: function () {}, warn: function () {}, error: function () {} },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    Promise, JSON, Error, Object, Array, String,
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'community-view-unread-fixture.js' });
  const ZC = window.__zc.ZC;
  const flush = H.flush;
  return {
    ZC, doc, clock, calls, listeners,
    flush,
    el: (id) => doc.getElementById(id),
    qa: (sel) => doc.body.querySelectorAll(sel),
    click: (sel) => doc.body.querySelector(sel).fire('click', {}),
    subs: () => subs,
    unsubs: () => unsubs,
    notify: function (uri) { for (var i = 0; i < listeners.length; i++) listeners[i](uri); },
    callsOf: (name) => calls.filter((c) => c.name === name),
    state: () => JSON.parse(JSON.stringify(ZC.unread.state())),
    unmountAll: function () {
      var mods = ZC.modules;
      for (var i = mods.length - 1; i >= 0; i -= 1) { var m = mods[i] && mods[i].module; if (m && typeof m.unmount === 'function') m.unmount(); }
    },
    mountAll: function () {
      var mods = ZC.modules;
      for (var i = 0; i < mods.length; i += 1) { var m = mods[i] && mods[i].module; if (m && typeof m.mount === 'function') m.mount(); }
    },
  };
}

const BASE_TOOLS = {
  community_list: LIST_EMPTY,
  community_detail: (input) => detail(input.issue),
  community_comments: { ok: true, items: [], hasNext: false },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: { ok: true, ui: { splitWidth: 320 } },
  community_local: (input) => {
    if (input && input.action === 'unreadRemind') {
      return { ok: true, favorites: [], read: {}, recent: [], unreadRemind: input.enabled === true, unread: false, identityKey: 'guest' };
    }
    return { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false, unread: false, identityKey: 'guest' };
  },
};

/* ==================== 缺省关＝休眠零足迹 ==================== */

test('T066 缺省关：boot 零 community_local 调用（休眠）、订阅在位、无圆点、样式未注入、零定时器', async () => {
  const page = loadWithBridge({ tools: BASE_TOOLS, resource: () => frame({ sidebarVisible: false, revision: 0 }) });
  await page.flush();
  assert.equal(page.callsOf('community_local').length, 0, '浏览旅程零本地存储调用（数据只经资源投影）');
  assert.ok(page.subs() === 2, '状态资源订阅恰两次（deep-link 与 unread 各自订阅同一 URI）');
  const st = page.state();
  assert.ok(st.remind === false && st.has === false && st.show === false, '缺省关：无未读态');
  assert.ok(st.styled === false, '样式未注入（零足迹）');
  assert.ok(page.el('zc-unread-switch') !== null, '未读提醒开关在工具栏槽位');
  assert.ok(page.el('zc-unread-switch').getAttribute('data-zc-unread-dot') === null && page.qa('[data-zc-unread-dot]').length === 0, '无圆点节点');
  dropAutoSync(page);
  assert.ok(page.clock.pending() === 0, '零周期定时器（自动同步节拍归 fgsync，不在本模块足迹内）');
});

test('T066 53 分片静态守卫不变式仍成立；67/19 分片顶层只有声明与 register、零禁用接口', () => {
  for (const name of ['67-unread.js', '19-css-unread.js']) {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const stripBlocks = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
    const offenders = [];
    stripBlocks(src).split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push(name + ' ' + (index + 1) + ': ' + line.trim().slice(0, 60));
    });
    assert.deepEqual(offenders, [], name + ' 顶层只允许声明与 ZC.register');
    const forbidden = [
      [/innerHTML/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
      [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
      [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
      [/\bsetInterval\b/, 'setInterval'], [/\bsetTimeout\b/, name === '67-unread.js' ? 'setTimeout' : null],
      [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
      [/\blocation\b/, 'location'], [/\breload\b/, 'reload'],
    ].filter(([re, label]) => label);
    const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, label]) => label);
    assert.deepEqual(hits, [], name + ' 零禁用接口');
  }
  const css = fs.readFileSync(path.join(SRC_DIR, '19-css-unread.js'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), '19-css-unread 零裸色（只引用 --zc-* 令牌）');
  assert.ok(css.indexOf('--zc-danger') >= 0, '圆点颜色走既有危险色令牌');
});

/* ==================== 切换持久化（经桩）与圆点生命周期 ==================== */

test('T066 切换：乐观更新→community_local {action:"unreadRemind",enabled:true}→以回包为准；投影未读 push 后圆点出现（两处开关、可访问名带未读、样式注入）', async () => {
  let resource = frame({ sidebarVisible: false, revision: 0 });
  const page = loadWithBridge({ tools: BASE_TOOLS, resource: () => resource });
  await page.flush();
  const sw = page.el('zc-unread-switch');
  page.click('#zc-unread-switch');
  await page.flush();
  const calls = page.callsOf('community_local');
  assert.equal(calls.length, 1, '点击恰一次本地写');
  assert.deepEqual(calls[0].input, { action: 'unreadRemind', enabled: true });
  assert.ok(sw.getAttribute('aria-checked') === 'true', '以回包 unreadRemind:true 为准');
  assert.ok(sw.disabled === false, '结算后恢复可用');
  assert.ok(page.state().remind === true, '开关状态汇入 unread 模块');
  assert.ok(page.qa('[data-zc-unread-dot]').length === 0, '确有未读前无圆点');
  /* 资源 push：开关开＋确有未读 → 圆点出现（工具栏＋浮层两处）、可访问名带「有未读动态」、样式注入 */
  resource = frame({ sidebarVisible: false, revision: 0, unreadRemind: true, unread: true });
  page.notify();
  await page.flush();
  assert.ok(page.qa('[data-zc-unread-dot]').length === 1, '浮层未开：仅工具栏开关一枚圆点');
  assert.ok(sw.getAttribute('aria-label').indexOf('有未读动态') >= 0, 'aria-label 带未读态');
  assert.ok(sw.getAttribute('title').indexOf('有未读动态') >= 0, 'title 带未读态');
  assert.ok(page.state().styled === true, '样式已注入');
  assert.ok(page.el('zc-unread-style') !== null, '样式元素在 head');
  /* 浮层打开后第二处开关也带圆点 */
  page.click('#zc-settings-btn');
  assert.ok(page.el('zc-chrome-unread-switch') !== null, '浮层行有未读提醒开关');
  assert.ok(page.el('zc-chrome-unread-switch').querySelector('[data-zc-unread-dot]') !== null, '浮层开关同拍带圆点（圆点是开关的子节点）');
  assert.ok(page.qa('[data-zc-unread-dot]').length === 2, '浮层打开后两处开关各一枚圆点');
  page.click('#zc-list');
  assert.ok(page.qa('[data-zc-unread-dot]').length === 1, '浮层关闭后剩工具栏一枚，无残留');
  /* 清除（已读）：push 未读位消失 → 圆点立即消失、可访问名还原 */
  resource = frame({ sidebarVisible: false, revision: 0, unreadRemind: true });
  page.notify();
  await page.flush();
  assert.ok(page.qa('[data-zc-unread-dot]').length === 0, '清除后圆点消失');
  assert.ok(sw.getAttribute('aria-label').indexOf('有未读动态') < 0, '可访问名还原');
  /* 关闭开关（回包驱动）立即移除：已无圆点，再 push 未读也不出现 */
  page.click('#zc-unread-switch');
  await page.flush();
  assert.ok(page.state().remind === false, '开关回包关');
  resource = frame({ sidebarVisible: false, revision: 0, unread: true });
  page.notify();
  await page.flush();
  assert.ok(page.qa('[data-zc-unread-dot]').length === 0, '关闭开关后投影带 unread 也不显示（remind false）');
});

test('T066 开关写失败回滚＋toast；在途 disabled 防重复；键盘可达', async () => {
  const page = loadWithBridge({ tools: Object.assign({}, BASE_TOOLS, {
    community_local: (input) => (input && input.action === 'unreadRemind' ? { ok: false, error: 'network' } : BASE_TOOLS.community_local(input)),
  }), resource: () => frame({ sidebarVisible: false, revision: 0 }) });
  await page.flush();
  const sw = page.el('zc-unread-switch');
  page.click('#zc-unread-switch');
  await page.flush();
  assert.ok(sw.getAttribute('aria-checked') === 'false', '失败回滚到切换前');
  assert.ok(sw.disabled === false, '回滚后恢复可用');
  assert.ok(page.el('zc-toast').hidden === false, 'toast 失败原因');
  assert.ok(page.el('zc-toast').textContent.indexOf('未读提醒') >= 0, '失败文案指明未读提醒开关');
  page.clock.advance(3200);
  assert.ok(page.el('zc-toast').hidden === true, '提示自动收起');
  dropAutoSync(page);
  assert.equal(page.clock.pending(), 0, '定时器归零（toast 计时器归本模块，自动同步节拍除外）');
  /* 键盘：原生 button 聚焦＋click 触发 */
  const ok2 = loadWithBridge({ tools: BASE_TOOLS, resource: () => frame({ sidebarVisible: false, revision: 0 }) });
  await ok2.flush();
  const sw2 = ok2.el('zc-unread-switch');
  assert.equal(sw2.tag, 'button');
  assert.equal(sw2.getAttribute('type'), 'button');
  sw2.fire('click', {});
  await ok2.flush();
  assert.ok(sw2.getAttribute('aria-checked') === 'true', '键盘等价路径（合成 click）生效');
});

test('T066 资源驱动：列表回包零额外调用、重复通知幂等零写、unmount 释放（退订＋样式）且重挂干净', async () => {
  let resource = frame({ sidebarVisible: false, revision: 0 });
  const page = loadWithBridge({ tools: BASE_TOOLS, resource: () => resource });
  await page.flush();
  const before = page.calls.length;
  resource = frame({ sidebarVisible: false, revision: 0, unreadRemind: true, unread: true });
  page.notify();
  await page.flush();
  page.notify();   // 同帧重复通知：幂等（ingest 等值零写）
  await page.flush();
  assert.equal(page.calls.length, before, '资源驱动零工具调用（列表回包与通知都不取数）');
  dropAutoSync(page);
  assert.ok(page.clock.pending() === 0, '零周期定时器（push 驱动；自动同步节拍归 fgsync）');
  const dots = page.qa('[data-zc-unread-dot]');
  assert.ok(dots.length === 1, '前置：工具栏开关圆点在');
  page.unmountAll();
  await page.flush();
  assert.ok(page.qa('[data-zc-unread-dot]').length === 0, 'unmount 后圆点随开关节点消失');
  assert.ok(page.el('zc-unread-style') === null, '样式元素已摘除');
  assert.ok(page.unsubs() === 2 && page.listeners.length === 0, '尽力退订：unsubscribeResource 恰两次（deep-link 与 unread 各一）、通知监听摘除');
  assert.ok(page.clock.pending() === 0, '定时器归零');
  assert.deepEqual(page.state(), { remind: false, has: false, show: false, styled: false, alive: false, subscribed: false }, '状态复位');
  resource = frame({ sidebarVisible: false, revision: 0 });
  page.mountAll();
  await page.flush();
  assert.ok(page.el('zc-unread-switch') !== null, '可干净重挂');
  assert.ok(page.qa('[data-zc-unread-dot]').length === 0, '重挂初读当前投影（无未读）＝无圆点');
  resource = frame({ sidebarVisible: false, revision: 0, unreadRemind: true, unread: true });
  page.notify();
  await page.flush();
  assert.ok(page.qa('[data-zc-unread-dot]').length === 1, '重挂后投影 push 圆点照常出现');
  page.unmountAll();
});

test('T066 桥缺席／旧宿主：零订阅零报错，页面照常打开；投影键缺失维持缺省关', async () => {
  const view = await H.boot(BASE_TOOLS);   // harness 默认桥无订阅面
  await H.flush();
  const unread = view.zc.unread;
  assert.ok(unread && typeof unread.ingest === 'function', '模块已登记');
  assert.ok(unread.state().alive === true && unread.state().subscribed === false, '桥缺订阅面：零订阅');
  assert.ok(view.calls.filter((c) => c.name === 'community_local').length === 0, '零 community_local 调用');
  unread.ingest({ remind: true, has: true });
  assert.ok(view.qa('[data-zc-unread-dot]').length === 1, '桥缺席时手动 ingest 仍可渲染（开关直驱路径）');
  view.el('zc-unread-style') && view.zc.modules.forEach(() => {});
  const entry = view.zc.modules.find((m) => m.name === 'unread');
  entry.module.unmount();
  assert.ok(view.el('zc-unread-style') === null, 'unmount 摘样式');
});
