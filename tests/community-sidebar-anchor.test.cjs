'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');

/* 侧栏「社区讨论」导航入口 T026 分片（05-sidebar-community-button.js）：
 * 只做启用门控（插件状态帧 community 投影的严格判定）与锚点定位（data-extension-item 与
 * 本插件 insights 条目全局 ID 的严格全等）。反例矩阵：其他插件同名条目、前后缀、大小写、
 * 首尾空白、可见文字（中/英）、缺锚点都不得误命中；多命中取文档序第一个。
 * 本任务不挂按钮（T027）、不调度对账（T028+）：顶层零副作用、零监听、零定时器。
 * 测试读带注释的 src/overlay 分片源码（Source 层），在 vm 里只执行这一段。 */

const PART = '05-sidebar-community-button.js';
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', PART), 'utf8');
const TARGET_ID = 'zcode-token-usage-statusbar/insights';
const OWN_ATTR = 'data-zusage-community-nav';

function makeWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  /* document 桩把查询委托给根元素，缺省 scope（document）路径才能走通 */
  doc.querySelector = (sel) => rootEl.querySelector(sel);
  doc.querySelectorAll = (sel) => rootEl.querySelectorAll(sel);
  const win = {};
  if ('pluginState' in opts) win.__zusagePluginState = opts.pluginState;
  const sb = { window: win, document: doc, console };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  return { doc, rootEl, win, sb };
}

function navItem(value) {
  const el = new TEl('button');
  if (value !== undefined) el.setAttribute('data-extension-item', value);
  return el;
}

/* 夹具侧栏：nav > 若干条目（文档序 = appendChild 顺序） */
function makeSidebar(w, items) {
  const nav = new TEl('nav');
  for (const it of items) nav.appendChild(it);
  w.rootEl.appendChild(nav);
  return nav;
}

const enabledFrame = () => ({ community: { sidebarVisible: true, revision: 1 } });

test('zuCommunityNavTarget：锚点全局 ID 常量集中一处', () => {
  const w = makeWorld({});
  assert.equal(w.sb.zuCommunityNavTarget(), TARGET_ID);
  assert.equal(w.sb.zuCommunityNavTarget(), w.sb.zuCommunityNavTarget(), '重复调用同值');
});

test('锚点只认 data-extension-item 与 insights 全局 ID 的严格全等：同名其他插件、前后缀、大小写、首尾空白都不匹配', () => {
  const w = makeWorld({});
  const nearMisses = [
    'other-plugin/insights',
    'zcode-token-usage-statusbar/insights-extra',
    'zcode-token-usage-statusbar/Insights',
    'ZCODE-TOKEN-USAGE-STATUSBAR/INSIGHTS',
    ' zcode-token-usage-statusbar/insights',
    'zcode-token-usage-statusbar/insights ',
    ' zcode-token-usage-statusbar/insights ',
    'zcode-token-usage-statusbar/insights\n',
  ];
  for (const v of nearMisses) makeSidebar(w, [navItem(v)]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), null,
    '近似值 ' + JSON.stringify(nearMisses) + ' 全部不得命中');
  const exact = navItem(TARGET_ID);
  makeSidebar(w, [exact]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), exact, '精确值必须命中且节点身份一致');
});

test('文本不参与定位：中/英文文字按钮无属性不命中；有正确属性但文字是英文仍命中', () => {
  const w = makeWorld({});
  const zh = new TEl('button');
  zh.textContent = '上下文洞察';
  const en = new TEl('button');
  en.textContent = 'Context Insights';
  const other = navItem('other-plugin/insights');
  other.textContent = '上下文洞察';
  makeSidebar(w, [zh, en, other]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), null, '没有 data-extension-item 的文字按钮不命中');
  en.setAttribute('data-extension-item', TARGET_ID);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), en, '只认属性：文字是英文不影响命中');
});

test('缺锚点：空文档、空 scope、只有无关 data-extension-item 都返回 null', () => {
  const w = makeWorld({});
  assert.equal(w.sb.zuCommunityNavFindAnchor(), null, '空文档');
  const empty = new TEl('div');
  assert.equal(w.sb.zuCommunityNavFindAnchor(empty), null, '空 scope');
  const stray = new TEl('div');
  stray.appendChild(navItem('other-plugin/insights'));
  assert.equal(w.sb.zuCommunityNavFindAnchor(stray), null, 'scope 内只有无关条目');
  assert.equal(w.sb.zuCommunityNavFindAnchor(), null, '文档只有无关条目');
});

test('scope 参数生效：锚点在传入子树内命中、不在子树内不命中（即使文档其他位置有锚点）', () => {
  const w = makeWorld({});
  const scopeEl = new TEl('div');
  w.rootEl.appendChild(scopeEl);
  assert.equal(w.sb.zuCommunityNavFindAnchor(scopeEl), null);
  const inside = navItem(TARGET_ID);
  scopeEl.appendChild(inside);
  makeSidebar(w, [navItem(TARGET_ID)]);   // 文档别处也有锚点
  assert.equal(w.sb.zuCommunityNavFindAnchor(scopeEl), inside, '只查传入 scope，不串到文档别处');
});

test('scope 显式传 null：按现行 || 缺省语义落回 document（A01 复核披露行为，钉死防漂移）', () => {
  const w = makeWorld({});
  assert.equal(w.sb.zuCommunityNavFindAnchor(null), null, 'document 无锚点 → null');
  const anchor = navItem(TARGET_ID);
  makeSidebar(w, [anchor]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(null), anchor, 'null scope 落回 document 并命中');
  assert.equal(w.sb.zuCommunityNavOwn(null), null, 'Own 同样落回 document（未挂载 → null）');
});

test('多个匹配：返回文档序第一个', () => {
  const w = makeWorld({});
  const first = navItem(TARGET_ID);
  const second = navItem(TARGET_ID);
  makeSidebar(w, [navItem('other-plugin/insights'), first, second]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), first, '文档序第一个胜出');
});

test('disabled / aria-hidden 的锚点仍原样返回（是否避开由挂载策略决定）', () => {
  const w = makeWorld({});
  const el = navItem(TARGET_ID);
  el.setAttribute('disabled', '');
  el.setAttribute('aria-hidden', 'true');
  makeSidebar(w, [el]);
  assert.equal(w.sb.zuCommunityNavFindAnchor(), el);
});

test('启用门控：sidebarVisible===true 且 revision 为非负安全整数才启用', () => {
  const w = makeWorld({});
  assert.equal(w.sb.zuCommunityNavEnabled(enabledFrame()), true);
  assert.equal(w.sb.zuCommunityNavEnabled({ community: { sidebarVisible: true, revision: 0 } }), true, 'revision 0 是合法起点');
  assert.equal(w.sb.zuCommunityNavEnabled({ community: { sidebarVisible: true, revision: Number.MAX_SAFE_INTEGER } }), true);
});

test('启用门控反例：帧缺失、类型不符、revision 非法一律 false', () => {
  const w = makeWorld({});
  const bad = [
    {},                                                    // 缺 community
    { community: null },                                   // community null
    { community: 'yes' },                                  // community 非对象
    { community: { sidebarVisible: 'true', revision: 1 } },// 字符串 "true"
    { community: { sidebarVisible: 1, revision: 1 } },     // 数字 1
    { community: { sidebarVisible: null, revision: 1 } },  // null
    { community: { sidebarVisible: true, revision: -1 } }, // 负数
    { community: { sidebarVisible: true, revision: '1' } },// 字符串 "1"
    { community: { sidebarVisible: true, revision: 1.5 } },// 非整数
    { community: { sidebarVisible: true, revision: Number.MAX_SAFE_INTEGER + 1 } }, // 超出安全整数
    { community: { sidebarVisible: true } },               // 缺 revision
    { community: { revision: 1 } },                        // 缺 sidebarVisible
    null,                                                  // 显式 null 帧
    false,
  ];
  for (const frame of bad) {
    assert.equal(w.sb.zuCommunityNavEnabled(frame), false, '帧 ' + JSON.stringify(frame) + ' 应判定隐藏');
  }
});

test('启用门控缺省路径：无参读 window.__zusagePluginState；未定义时 false 不抛', () => {
  const wNone = makeWorld({});
  assert.doesNotThrow(() => wNone.sb.zuCommunityNavEnabled());
  assert.equal(wNone.sb.zuCommunityNavEnabled(), false, 'window 无状态帧 → false');
  const wOk = makeWorld({ pluginState: enabledFrame() });
  assert.equal(wOk.sb.zuCommunityNavEnabled(), true, '缺省读取命中帧 → true');
  assert.equal(wOk.sb.zuCommunityNavEnabled({ community: { sidebarVisible: true, revision: 2 } }), true, '显式传参优先于 window');
});

/* ==================== T066 未读位门控（zuCommunityNavUnread） ==================== */

test('T066 zuCommunityNavUnread: 持久槽伴生位 communityUnread===true 才真；槽缺席（切片沙箱无 state）一律假不抛', () => {
  const w = makeWorld({});   // 无 state 变量的沙箱＝切片夹具形态
  assert.equal(w.sb.zuCommunityNavUnread(), false, '无 state：假（不抛）');
  w.sb.state = { communityUnread: false };
  assert.equal(w.sb.zuCommunityNavUnread(), false, '位假：假');
  w.sb.state.communityUnread = true;
  assert.equal(w.sb.zuCommunityNavUnread(), true, '位真：真');
  w.sb.state = { communityUnread: 'yes' };
  assert.equal(w.sb.zuCommunityNavUnread(), false, '非布尔真值不采纳（只认 ===true）');
  w.sb.state = null;
  assert.equal(w.sb.zuCommunityNavUnread(), false, 'state null：假');
});

test('zuCommunityNavOwn：按 data-zusage-community-nav 查自有节点；本任务只查询、不创建', () => {
  const w = makeWorld({});
  assert.equal(w.sb.zuCommunityNavOwn(), null, '未挂载时 null');
  const mine = new TEl('button');
  mine.setAttribute(OWN_ATTR, '1');
  makeSidebar(w, [mine, navItem(TARGET_ID)]);
  assert.equal(w.sb.zuCommunityNavOwn(), mine, '命中自有标记节点');
  const other = new TEl('button');
  other.setAttribute('data-zusage-sidebar-arch', '1');
  makeSidebar(w, [other]);
  assert.notEqual(w.sb.zuCommunityNavOwn(), other, '其他 data-zusage-* 标记不认');
});

test('顶层零副作用：裸沙箱只求值不报错、无监听无定时器无节点；window 缺席时门控不抛', () => {
  const sb = {};   // 连 document/window 都没有：顶层若碰它们会当场抛
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  for (const fn of ['zuCommunityNavTarget', 'zuCommunityNavEnabled', 'zuCommunityNavFindAnchor', 'zuCommunityNavOwn']) {
    assert.equal(typeof sb[fn], 'function', fn + ' 应为分片导出的函数');
  }
  assert.doesNotThrow(() => sb.zuCommunityNavEnabled());
  assert.equal(sb.zuCommunityNavEnabled(), false);
  assert.equal(sb.zuCommunityNavFindAnchor(), null, 'window/document 缺席 → null 不抛');
});

test('静态守卫：顶层只 var/function；禁子串包含、可见文字、位置类选择器、React 内部字段、观察器、定时器、监听；含锚点字面量', () => {
  assert.ok(!/^const |^let /m.test(SRC), '顶层只允许 var/function（函数体内 const 不受限）');
  const banned = [
    'contains(', 'includes(', 'innerText', 'textContent', 'nth-child',
    '__react', 'MutationObserver', 'setInterval(', 'setTimeout(', 'addEventListener(',
  ];
  for (const s of banned) {
    assert.ok(!SRC.includes(s), '分片源码（含注释）不得出现 ' + JSON.stringify(s));
  }
  assert.ok(SRC.includes('"' + TARGET_ID + '"'), '锚点全局 ID 字面量必须集中在本分片');
  assert.ok(SRC.includes('"' + OWN_ATTR + '"'), '自有按钮标记常量必须在本分片');
});
