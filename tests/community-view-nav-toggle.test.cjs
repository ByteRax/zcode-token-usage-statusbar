'use strict';
/* tests/community-view-nav-toggle.test.cjs —— T024「在左侧导航显示」开关（src/community-view/
 * 53-nav-toggle.js + 52-chrome.js 槽位 + 12-css-chrome.js 样式）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），不读也不写 plugins/ 产物。
 * 覆盖：两处控件（工具栏槽位＋设置浮层槽位）绑定同一状态、启动／浮层打开重读偏好、
 * 乐观更新→CAS 写→成功以回包为准、conflict 以 current 为准单次同步且不自动再写、
 * network/unsupported 回滚＋toast 失败原因（FIX-012：timeout＝结果未知——先重读权威快照
 * 确认未落位才重发恰一次，重发也失败才回滚＋toast）、在途 disabled 防重复、键盘可达、
 * 关导航不关页面、760 容器查询、nav.* 词条对齐、53 分片静态守卫（顶层声明、禁用接口、
 * 无 close(/unmount 自调用/location/reload）、toast 自动隐藏与 unmount 资源释放。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual（赋值后 assert.ok(a === b)）、
 * 不固定 sleep 后断言（假时钟 advance / setImmediate flush）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const LIST_ONE = { ok: true, items: [{ number: 1, title: 'demo' }] };
const PREFS_OFF = { preferences: { sidebarVisible: false, revision: 0 } };
const PREFS_ON = { preferences: { sidebarVisible: true, revision: 2 } };
const TOOLS = {
  community_list: EMPTY_LIST,
  community_ready: { ok: true },
  community_preferences: PREFS_OFF
};

const switches = (view) => view.qa('[role="switch"]');

/* ======================================================================
 * 两处控件、同一状态
 * ====================================================================== */
test('两处控件：工具栏槽位与浮层槽位各有恰一枚 role=switch 按钮，aria-checked 读同一状态', async () => {
  const view = await H.boot(TOOLS);
  assert.equal(callsOf(view, 'community_settings').length, 0, '启动只读不写');
  const bar = view.el('zc-nav-switch');
  assert.ok(bar !== null, '工具栏槽位里是 nav-toggle 填入的开关');
  assert.equal(bar.tag, 'button');
  assert.equal(bar.getAttribute('role'), 'switch');
  assert.ok(bar.getAttribute('aria-checked') === 'false', '与同步到的偏好一致（false/revision 0）');
  assert.equal(switches(view).length, 2, '浮层没开时全页只有工具栏两枚（T066：侧栏＋未读提醒）');
  assert.ok(view.el('zc-unread-switch') !== null, '未读提醒开关在工具栏槽位（T066）');
  assert.ok(view.el('zc-settings-nav-slot') === null, '浮层关闭时浮层槽位不存在');
  view.click('#zc-settings-btn');
  const panelSw = view.el('zc-chrome-nav-switch');
  assert.ok(panelSw !== null, '浮层槽位里有开关');
  assert.ok(panelSw.parentNode === view.el('zc-settings-nav-slot'), '开关挂在 52-chrome 留的浮层槽位里');
  assert.equal(panelSw.tag, 'button');
  assert.equal(panelSw.getAttribute('role'), 'switch');
  const unreadPanel = view.el('zc-chrome-unread-switch');
  assert.ok(unreadPanel !== null && unreadPanel.parentNode === view.el('zc-settings-nav-slot'), '未读提醒开关同格并列（T066）');
  const all = switches(view);
  assert.equal(all.length, 4, '浮层打开后全页恰四枚 role=switch（工具栏＋浮层 × 侧栏＋未读）');
  all.forEach((b) => assert.ok(b.getAttribute('aria-checked') === 'false', '两处读同一份状态（缺省全关）'));
  view.click('#zc-list');   /* 关浮层 */
  assert.equal(switches(view).length, 2, '浮层关闭后只剩工具栏两枚，无残留');
});

test('初始读偏好：启动读 community_preferences（nav-toggle 至少一次；其它模块亦可能读）；true 偏好与损坏／失败回包的取舍', async () => {
  const on = await H.boot(Object.assign({}, TOOLS, { community_preferences: PREFS_ON }));
  assert.ok(callsOf(on, 'community_preferences').length >= 1, '启动读偏好（本模块一次；韧性条等他路模块的读不计入）');
  assert.ok(on.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '同步 true/revision 2');

  const bad = await H.boot(Object.assign({}, TOOLS, {
    community_preferences: { preferences: { sidebarVisible: 'yes', revision: 0 } }
  }));
  assert.ok(bad.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '类型损坏不采纳，按缺省隐藏');

  const err = await H.boot(Object.assign({}, TOOLS, {
    community_preferences: { ok: false, error: 'network' }
  }));
  assert.ok(err.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '读失败保持缺省，不阻塞界面');
});

test('设置浮层每次打开重建开关行并重读偏好：open→close→open 每开必重读，重开后按最新值渲染', async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_settings: { ok: true, revision: 9, sidebarVisible: true }
  }));
  const base = callsOf(view, 'community_preferences').length;   /* 启动基数（本模块一次，他路模块的读不计） */
  view.click('#zc-settings-btn');
  assert.ok(view.el('zc-chrome-nav-switch').getAttribute('aria-checked') === 'false');
  assert.equal(callsOf(view, 'community_preferences').length, base + 1, '打开浮层重读');
  view.click('#zc-list');   /* 关 */
  view.tool('community_preferences', { preferences: { sidebarVisible: true, revision: 9 } });   /* 外部已改 */
  view.click('#zc-settings-btn');   /* 再开 */
  await flush();
  assert.ok(view.el('zc-chrome-nav-switch').getAttribute('aria-checked') === 'true', '重建后按最新偏好渲染');
  assert.equal(callsOf(view, 'community_preferences').length, base + 2, '每次打开都重读');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true', '工具栏开关同拍同步');
});

/* ======================================================================
 * CAS 写：乐观更新 / 成功 / conflict / 回滚
 * ====================================================================== */
test('切换开启：乐观更新 → community_settings 收 {expectedRevision,confirmed,patch:{sidebarVisible}}（FIX-004 字段级 patch）→ 回包为准', async () => {
  const hang = hangTool();
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: hang }));
  const bar = view.el('zc-nav-switch');
  view.click('#zc-nav-switch');
  assert.ok(bar.getAttribute('aria-checked') === 'true', '乐观更新立即生效');
  assert.equal(bar.disabled, true, '在途禁用');
  const calls = callsOf(view, 'community_settings');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, { expectedRevision: 0, confirmed: true, patch: { sidebarVisible: true } });
  hang.resolve({ ok: true, revision: 1, sidebarVisible: true });
  await flush();
  assert.equal(bar.disabled, false, '结算后恢复可用');
  assert.ok(bar.getAttribute('aria-checked') === 'true', '成功以回包 {revision,sidebarVisible} 为准');
  view.click('#zc-settings-btn');
  assert.ok(view.el('zc-chrome-nav-switch').getAttribute('aria-checked') === 'true', '浮层开关渲染同一状态');
});

test('再切回关：载荷带同步后的 revision，浮层与工具栏两处一起回到 false', async () => {
  let writes = 0;
  const settings = () => {
    writes += 1;
    return writes === 1 ? { ok: true, revision: 1, sidebarVisible: true } : { ok: true, revision: 2, sidebarVisible: false };
  };
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: settings }));
  view.click('#zc-nav-switch');   /* false→true，回包落 revision 1 */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'true');
  view.click('#zc-settings-btn');
  const panelSw = view.el('zc-chrome-nav-switch');
  assert.ok(panelSw.getAttribute('aria-checked') === 'true', '浮层开关同一状态');
  view.click('#zc-chrome-nav-switch');   /* true→false，expectedRevision 应为 1 */
  await flush();
  const calls = callsOf(view, 'community_settings');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input, { expectedRevision: 1, confirmed: true, patch: { sidebarVisible: false } });
  assert.ok(panelSw.getAttribute('aria-checked') === 'false', '浮层开关同步（回包 sidebarVisible:false 为准）');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '工具栏开关同步');
});

test('conflict：current 校准＋重放仍有效的意图至多一次（FIX-004）；已同步不重放、重放再冲突即停；下次点击带新 revision', async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_settings: { ok: false, error: 'conflict', current: { sidebarVisible: true, revision: 3 } }
  }));
  view.click('#zc-nav-switch');   /* false→true，expected 0 → 冲突；current side=true 已是目标值 → 校准即同步，不重放 */
  await flush();
  const bar = view.el('zc-nav-switch');
  assert.ok(bar.getAttribute('aria-checked') === 'true', '以 current.sidebarVisible 为准');
  assert.equal(bar.disabled, false, '冲突结算后恢复可用');
  const toast = view.el('zc-toast');
  assert.equal(toast.hidden, false, '冲突给出提示');
  assert.ok(toast.textContent.includes('设置已在别处更新，已同步'));
  assert.equal(callsOf(view, 'community_settings').length, 1, '校准后已是目标值：不重放');
  await flush();
  assert.equal(callsOf(view, 'community_settings').length, 1, '仍只有一次写');
  view.click('#zc-settings-btn');
  assert.ok(view.el('zc-chrome-nav-switch').getAttribute('aria-checked') === 'true', '浮层开关同样以 current 为准');
  view.click('#zc-settings-btn');
  view.click('#zc-nav-switch');   /* true→false，expected 应为 3 → 冲突 → 重放一次 → 再冲突 → 停 */
  await flush();
  const calls = callsOf(view, 'community_settings');
  assert.equal(calls.length, 3, '首写＋重放恰一笔（连续冲突不无限重放）');
  assert.deepEqual(calls[1].input, { expectedRevision: 3, confirmed: true, patch: { sidebarVisible: false } }, '首写 revision 已按 current 更新，载荷为 patch 形态');
  assert.deepEqual(calls[2].input, { expectedRevision: 3, confirmed: true, patch: { sidebarVisible: false } }, '重放以同一最新基准发出');
  assert.ok(bar.getAttribute('aria-checked') === 'true', '重放再冲突仍以 current 为准');
  assert.ok(toast.textContent.includes('设置已在别处更新，已同步'), '重放终败给出冲突提示');
});

test('失败回滚：network／timeout／unsupported 都回到切换前的值并 toast 失败原因', async () => {
  const net = await H.boot(Object.assign({}, TOOLS, { community_settings: { ok: false, error: 'network' } }));
  net.click('#zc-nav-switch');
  await flush();
  assert.ok(net.el('zc-nav-switch').getAttribute('aria-checked') === 'false', 'network：回滚到切换前');
  assert.equal(net.el('zc-nav-switch').disabled, false, '回滚后控件恢复可用');
  assert.equal(net.el('zc-toast').hidden, false);
  assert.ok(net.el('zc-toast').textContent.includes('导航开关保存失败'));
  assert.ok(net.el('zc-toast').textContent.includes('网络异常'), '失败原因带 error.network 文案');
  assert.equal(callsOf(net, 'community_settings')[0].input.patch.sidebarVisible, true, '发出的仍是切换目标值（patch 形态）');

  const hang = hangTool();
  const slow = await H.boot(Object.assign({}, TOOLS, { community_settings: hang }));
  slow.click('#zc-nav-switch');
  assert.ok(slow.el('zc-nav-switch').getAttribute('aria-checked') === 'true', 'timeout：在途保持乐观值');
  slow.advance(15000);
  await flush();
  /* FIX-012 超时幂等：超时＝结果未知，不再立即回滚——先重读权威快照（side=false）校准，
     确认未落位才重发恰一笔（承最新意图），提示延后到重发也失败才给 */
  assert.ok(slow.el('zc-nav-switch').getAttribute('aria-checked') === 'true', 'timeout：重读确认未落位→重发，最新意图的乐观值保持');
  assert.equal(slow.el('zc-nav-switch').disabled, true, '重发在途控件仍禁用');
  assert.equal(callsOf(slow, 'community_settings').length, 2, 'timeout：重读确认未落位才重发（首写＋重发恰两笔）');
  assert.equal(callsOf(slow, 'community_preferences').length, 3, 'timeout：先重读权威快照恰一次（启动读 2 次＋超时重读 1 次）');
  assert.equal(slow.el('zc-toast').hidden, true, '重发在途零提示（结果仍在争取）');
  slow.advance(15000);
  await flush();
  assert.ok(slow.el('zc-nav-switch').getAttribute('aria-checked') === 'false', 'timeout：重发也超时（至多一次，不二次重发）→回滚');
  assert.ok(slow.el('zc-toast').textContent.includes('请求超时'), '失败原因带 error.timeout 文案');
  /* toast 自 2026-12-29 起由编辑器统一管理（ZC.composer.toast）：16ms 后加显形类、2600ms 后先摘类、
     再 180ms 才收起（给全局样式的入场／退场过渡留时间）——写超时定时器已清 */
  assert.equal(slow.clock.pending(), 3, '写超时定时器已清，只剩 toast 的显形定时器与自动收起定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  slow.advance(16);
  assert.equal(slow.clock.pending(), 2, '显形后只剩自动收起定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  assert.ok(slow.el('zc-toast').classList.contains('is-shown'), '显形类已加（全局样式靠它做入场过渡）');
  slow.advance(2600);
  assert.equal(slow.clock.pending(), 2, '到点先摘类、排退场收起定时器（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  assert.ok(!slow.el('zc-toast').classList.contains('is-shown'), '先摘显形类（退场过渡）');
  assert.equal(slow.el('zc-toast').hidden, false, '退场过渡期间仍占位');
  slow.advance(180);
  assert.equal(slow.clock.pending(), 1, '提示收起后定时器归零（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  assert.equal(slow.el('zc-toast').hidden, true);

  const unsup = await H.boot(Object.assign({}, TOOLS, { community_settings: { ok: false, error: 'unsupported' } }));
  unsup.click('#zc-nav-switch');
  await flush();
  assert.ok(unsup.el('zc-nav-switch').getAttribute('aria-checked') === 'false', 'unsupported：回滚');
  assert.ok(unsup.el('zc-toast').textContent.includes('当前宿主不支持'), '失败原因带 error.unsupported 文案');

  const noBridge = await H.boot(TOOLS, { bridge: false });
  noBridge.click('#zc-nav-switch');
  await flush();
  assert.ok(noBridge.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '整桥缺席：同样回滚不抛异常');
  assert.ok(noBridge.el('zc-toast').textContent.includes('当前宿主不支持'));
});

test('在途期间控件 disabled，重复点击不发第二次请求，结算后可再切换', async () => {
  const hang = hangTool();
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: hang }));
  view.click('#zc-nav-switch');
  view.click('#zc-nav-switch');   /* 桩不拦 disabled 的点击：处理器自带在途防御 */
  view.click('#zc-nav-switch');
  assert.equal(callsOf(view, 'community_settings').length, 1, '在途重复点击不重复提交');
  hang.resolve({ ok: true, revision: 1, sidebarVisible: true });
  await flush();
  assert.equal(view.el('zc-nav-switch').disabled, false);
  view.click('#zc-nav-switch');
  assert.equal(callsOf(view, 'community_settings').length, 2, '结算后可再次切换');
});

/* ======================================================================
 * 键盘与「关导航不关页」
 * ====================================================================== */
test('键盘可用：两处开关都是原生 button，可聚焦，Enter／Space 合成 click 触发切换', async () => {
  let writes = 0;
  const settings = () => {
    writes += 1;
    return writes === 1 ? { ok: true, revision: 1, sidebarVisible: true } : { ok: true, revision: 2, sidebarVisible: false };
  };
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: settings }));
  const bar = view.el('zc-nav-switch');
  assert.equal(bar.tag, 'button', '原生 button：Tab 可达、Enter／Space 可触发');
  assert.equal(bar.getAttribute('type'), 'button');
  assert.ok(bar.focus(), '工具栏开关可聚焦');
  assert.ok(view.doc.activeElement === bar);
  bar.fire('click', {});   /* 真实浏览器 Enter／Space 对 button 派发 click，这里合成同一事件 */
  await flush();
  assert.ok(bar.getAttribute('aria-checked') === 'true', '键盘触发生效');
  view.click('#zc-settings-btn');
  const panelSw = view.el('zc-chrome-nav-switch');
  assert.equal(panelSw.tag, 'button');
  assert.equal(panelSw.getAttribute('type'), 'button');
  assert.ok(panelSw.focus(), '浮层开关可聚焦');
  assert.ok(view.doc.activeElement === panelSw);
  panelSw.fire('click', {});
  await flush();
  assert.ok(panelSw.getAttribute('aria-checked') === 'false', '第二次键盘切换生效');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '两处一致');
});

test('关闭导航不关闭页面：只写偏好刷新控件，phase 不变、页面结构不动、不重取列表', async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_list: LIST_ONE,
    community_preferences: PREFS_ON,
    community_settings: { ok: true, revision: 3, sidebarVisible: false }
  }));
  assert.ok(view.phase() === 'ready');
  const listCalls = callsOf(view, 'community_list').length;
  assert.ok(view.q('.zc-chrome-bar') !== null);
  view.click('#zc-nav-switch');   /* true→false：关掉左侧导航入口 */
  await flush();
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false');
  assert.ok(view.phase() === 'ready', 'phase 不因关导航改变');
  assert.ok(view.q('.zc-chrome-bar') !== null, '工具栏仍在');
  assert.ok(view.q('.zc-chrome-banner') !== null, '公告仍在');
  assert.equal(view.el('zc-dialog').hidden, true, '浮层未被牵连打开');
  assert.ok(view.el('zc-chrome-panel') === null, '页面没有被卸载重建');
  assert.equal(callsOf(view, 'community_list').length, listCalls, '不触发重取（页面没有重载）');
});

/* ======================================================================
 * 样式、词条、静态守卫与资源释放
 * ====================================================================== */
test('开关槽位：两个开关恒住设置浮层——工具栏槽全宽隐藏、浮层行全宽显示（760 断点切换取消）；焦点环在场，reduce 降档已删', () => {
  const raw = fs.readFileSync(path.join(SRC_DIR, '12-css-chrome.js'), 'utf8');
  assert.ok(raw.includes('#zc-toolbar-nav-slot { display: none; }'), '工具栏槽位全宽隐藏（开关收进设置浮层）');
  assert.ok(raw.includes('#zc-settings-nav-slot { display: flex; }'), '浮层行全宽显示');
  assert.ok(!raw.includes('760px'), '760 断点切换取消（不再按容器宽度换槽位）');
  assert.ok(raw.includes('.zc-nav-toggle:focus-visible'), '开关焦点环');
  assert.ok(raw.includes('.zc-nav-toggle[aria-checked="true"]'), '开启视觉态');
  assert.ok(raw.includes('.zc-chrome-switch:disabled'), '禁用视觉态复用既有规则');
  assert.ok(!raw.includes('prefers-reduced-motion'), 'reduce 降档块已整块删除（2026-12-18 裁定：动画忽略系统减少动态效果）');
});

test('词条：nav.* zh/en 键集与占位符一致，源码引用键全存在，文案为「在左侧导航显示」／「Show in sidebar」', async () => {
  const view = await H.boot(TOOLS);
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('nav.') === 0).sort();
  const zhKeys = keysOf('zh');
  assert.ok(zhKeys.length >= 3, 'nav 词条数量合理');
  assert.deepEqual(zhKeys, keysOf('en'), 'zh/en 键集一致');
  assert.equal(table.zh['nav.label'], '在左侧导航显示');
  assert.equal(table.en['nav.label'], 'Show in sidebar');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '53-nav-toggle.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcNavT\("([a-z0-9.]+)"/g)].map((m) => 'nav.' + m[1]))];
  assert.ok(used.length >= 2, '源码字面量引用的 nav 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await H.boot(TOOLS, { locale: 'en-US' });
  assert.equal(en.el('zc-nav-switch').getAttribute('aria-label'), 'Show in sidebar', 'en 界面生效');
});

test('静态守卫：53 分片顶层只有声明与 ZC.register，禁用接口与关页痕迹零出现', () => {
  const parts = listParts();
  /* T053：紧邻改顺序——区间内允许插入新分片，相对次序不变 */
  assert.ok(parts.indexOf('53-nav-toggle.js') > parts.indexOf('52-chrome.js'), 'nav 分片在 chrome 分片之后');
  const src = fs.readFileSync(path.join(SRC_DIR, '53-nav-toggle.js'), 'utf8');
  const stripBlocks = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const offenders = [];
  stripBlocks(src).split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, [], '分片顶层只允许声明与 ZC.register');
  const forbidden = [
    [/innerHTML/, 'innerHTML'], [/outerHTML/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bsetInterval\b/, 'setInterval'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/\blocation\b/, 'location'], [/\breload\b/, 'reload'], [/close\s*\(/, 'close 调用'],
  ];
  const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, name]) => name);
  assert.deepEqual(hits, [], '53 分片出现禁用接口或关页／跳转痕迹');
  assert.equal(src.split(/zcNavUnmount\s*\(/).length - 1, 1, 'zcNavUnmount 只出现在声明处（无自调用）');
});

test('toast 自动隐藏；unmount 清计时器与提示、摘自有节点、可干净重挂', async () => {
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: { ok: false, error: 'network' } }));
  view.click('#zc-nav-switch');
  await flush();
  assert.equal(view.el('zc-toast').hidden, false, '提示在场');
  view.advance(3200);
  assert.equal(view.el('zc-toast').hidden, true, '提示按时自动收起');
  const entry = view.zc.modules.find((m) => m.name === 'nav-toggle');
  assert.ok(entry, 'nav-toggle 模块已登记（登记顺序在 chrome 之后）');
  entry.module.unmount();
  assert.ok(view.el('zc-nav-switch') === null, '工具栏开关已摘除');
  assert.ok(view.q('[role="switch"]') === null, '无残留开关节点');
  assert.equal(view.clock.pending(), 1, 'toast 定时器已清（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  entry.module.mount();
  assert.ok(view.el('zc-nav-switch') !== null, '可干净重挂');
  assert.ok(view.el('zc-nav-switch').getAttribute('aria-checked') === 'false', '重挂后按偏好回放');
});

test('D1 写句柄槽位（CX6 交错回归）：W1 在途→关闭→重开→toggle 发 W2→W1 迟到结算→再关闭，W2 超时定时器随关闭清零不残留', async () => {
  const hangs = [];
  const tool = () => { const h = hangTool(); hangs.push(h); return h; };
  const view = await H.boot(Object.assign({}, TOOLS, { community_settings: tool }));
  const entry = view.zc.modules.find((m) => m.name === 'nav-toggle');
  view.click('#zc-nav-switch');   /* W1 在途 */
  assert.equal(callsOf(view, 'community_settings').length, 1, '前置：W1 已发出');
  assert.ok(view.clock.pending() >= 1, '前置：W1 的 15s 兜底定时器在场');
  entry.module.unmount();   /* 关闭：W1 定时器随卸载清零（T030 epoch 守卫），W1 承诺仍在途 */
  entry.module.mount();     /* 重开：新 epoch，重新只读偏好并回放控件 */
  await flush();
  assert.ok(view.el('zc-nav-switch') !== null, '前置：重开后开关在场');
  view.click('#zc-nav-switch');   /* toggle 发 W2 */
  assert.equal(callsOf(view, 'community_settings').length, 2, '前置：W2 已发出');
  hangs[0].resolve({ ok: true, revision: 1, sidebarVisible: true });   /* W1 迟到结算：无条件清槽会把 W2 的句柄抹掉 */
  await flush();
  entry.module.unmount();   /* 再关闭：写句柄槽位若已被 W1 抹空，W2 的定时器清不到 */
  await flush();
  assert.equal(view.clock.pending(), 1, 'D1 修复：W2 的 15s 超时定时器随关闭清零（settle 只清自己的槽位）（2026-12-29 B：自动同步常驻 1 枚 30s 节拍定时器，计入）');
  hangs[1].resolve({ ok: true, revision: 2, sidebarVisible: false });   /* 收尾：W2 结算（epoch 已换代，丢弃） */
  await flush();
});
