'use strict';
/* T027 挂载导航（tasks/T027.md、specs/community.md §3.2、bridge-contract §5.3/§5.4/§8）：
 * 门控为真且锚点（本插件 insights 条目）在位时，在锚点之后挂一枚独立 <button type="button">
 * （data-zusage-community-nav 标记＋代际属性），点击复用 09 分片 openCommunity 同一函数对象。
 * 必须举证（卡面）：100 次 reconcile 仅一个节点；点击一次仅一个请求（openCommunity 恰一次、
 * 零 openHelpUrl 外跳）；门控翻假立即摘除；锚点缺席 fail-closed 不挂；锚点被 React 重建后
 * 自有节点搬到新锚点之后；既有 nav.primary 条目零增删零换序。
 * 挂载逻辑落在 12 分片实例闭包（openCommunity 是实例闭包函数，05 分片够不到；05 分片 T026
 * 纯查询函数零改动原样消费）。手法照 tests/community-sidebar-anchor.test.cjs（真 05 分片＋
 * mini-dom）与 tests/community-open-merge.test.cjs（VM 切片＋桩）：零 sleep、零真实定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { TEl, makeDocument } = require('./helpers/mini-dom.cjs');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const NAV05 = readOverlayPart('05-sidebar-community-button.js');
const SHARD12 = readOverlayPart('12-instance-mount-and-boot.js');
/* 12 分片 T027 块：dispose 之后 → 3.0 热更新状态迁移注释之前（实例闭包内的完整块） */
const T027_BLOCK = sliceOverlay('    /* ==================== T027 社区讨论导航挂载', '    /* 3.0 渲染端热更新状态迁移', { file: 'src/overlay/12-instance-mount-and-boot.js' });
const OWN_ATTR = 'data-zusage-community-nav';
const GEN_ATTR = 'data-zusage-community-nav-gen';
const TARGET_ID = 'zcode-token-usage-statusbar/insights';

/* ---- VM 世界：真 05 分片（门控/锚点/自有查询）＋ 12 分片 T027 块＋计数桩 ---- */
function makeWorld(opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const queries = { q: 0, qa: 0 };
  doc.querySelector = (sel) => { queries.q++; return rootEl.querySelector(sel); };
  doc.querySelectorAll = (sel) => { queries.qa++; return rootEl.querySelectorAll(sel); };
  const openCalls = [];
  const helpCalls = [];
  const iconNames = [];
  const win = { __zusageGen: 7 };
  win.__zusagePluginState = ('frame' in opts) ? opts.frame : { community: { sidebarVisible: true, revision: 1 } };
  const sb = {
    window: win,
    document: doc,
    /* T066：未读位持久槽伴生位（生产闭包里是 00 分片的 state；夹具显式持有供用例翻转） */
    state: { communityPref: null, communityUnread: false },
    MY_GEN: 7,
    stale: function () { return sb.__stale === true; },
    __stale: false,
    mobileMode: false,
    lang: 'zh',
    L: function (zh, en) { return sb.lang === 'en' ? en : zh; },
    openCommunity: function (ev) { openCalls.push(ev); },
    openHelpUrl: function (u) { helpCalls.push(u); },
    zuIcon: function (name, size) { iconNames.push(name); return '<svg data-icon="' + name + '" width="' + (size || 14) + '" height="' + (size || 14) + '"></svg>'; },
    console,
  };
  vm.createContext(sb);
  if (!opts.noGate) vm.runInContext(NAV05, sb, { filename: '05-sidebar-community-button.js' });
  vm.runInContext(T027_BLOCK, sb, { filename: '12-instance-mount-and-boot.js#T027' });
  return { doc, rootEl, win, sb, openCalls, helpCalls, queries, iconNames };
}

function navItem(value) {
  const el = new TEl('button');
  if (value !== undefined) el.setAttribute('data-extension-item', value);
  return el;
}

/* 夹具侧栏：nav > 若干条目（文档序 = appendChild 顺序），返回 nav（锚点的宿主容器） */
function makeSidebar(w, items) {
  const nav = new TEl('nav');
  for (const it of items) nav.appendChild(it);
  w.rootEl.appendChild(nav);
  return nav;
}

function ownNodes(w) { return w.rootEl.querySelectorAll('[' + OWN_ATTR + ']'); }

function fire(el, type, ev) {
  const fns = (el.listeners || []).filter((x) => x[0] === type).map((x) => x[1]);
  for (const fn of fns) fn(ev);
  return fns.length;
}

function makeEvent(key) {
  return {
    key: key || null,
    preventDefaultCalls: 0,
    stopPropagationCalls: 0,
    preventDefault() { this.preventDefaultCalls++; },
    stopPropagation() { this.stopPropagationCalls++; },
  };
}

/* ==================== 挂载：门控真＋锚点在位 ==================== */

test('T027 挂载: 门控真＋锚点在位 → 独立 button 挂在 insights 之后（anchor.nextSibling === 按钮）、恰一个、带标记与可访问名', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  const nav = makeSidebar(w, [navItem('other-plugin/insights'), anchor, navItem('other-plugin/context')]);
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '恰挂一个自有节点，实际 ' + nodes.length);
  const btn = nodes[0];
  assert.ok(anchor.nextSibling === btn, '按钮必须紧跟锚点之后');
  assert.ok(btn.parentNode === nav, '与锚点同级（nav 的子节点），不嵌进锚点内部');
  assert.equal(btn.tagName, 'button', '独立 <button> 元素');
  assert.equal(btn.getAttribute('type'), 'button', 'type="button"');
  assert.equal(btn.getAttribute(OWN_ATTR), '1', '打 data-zusage-community-nav 标记');
  assert.equal(btn.getAttribute(GEN_ATTR), '7', '节点带代际（换代残留可识别）');
  assert.equal(btn.getAttribute('title'), '社区讨论', 'title 走 L() 中文');
  assert.equal(btn.getAttribute('aria-label'), '社区讨论', 'aria-label 走 L() 中文');
  assert.ok(btn.querySelector('svg') !== null, '带图标（夹具 zuIcon 桩产物）');
  assert.deepEqual(w.iconNames, ['messageSquare'], '图标走 ZU_ICONS 的 messageSquare（清单 icon 写作 message-square；登记键只许字母数字，T059 起登记）');
  assert.equal(btn.getAttribute('aria-current'), null, '不是当前项：不加 aria-current');
  assert.equal(btn.getAttribute('aria-pressed'), null, '不是开关：不加 aria-pressed');
});

test('T027 外观: 类名整串借宿主条目（悬停/焦点环/主题随宿主 Token），无自有内联样式', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  anchor.setAttribute('class', 'host-nav-item host-focus-ring text-foreground');
  makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  assert.ok(btn && btn.getAttribute('class') === 'host-nav-item host-focus-ring text-foreground',
    '按钮 class 与锚点条目逐字相同（同款焦点环/悬停态）');
  assert.ok(btn.style && !btn.style.cssText, '零内联样式（无自有颜色/字号/z-index）');
});

/* ==================== 幂等与对账 ==================== */

test('T027 幂等: 100 次 sync 仍恰一个、节点身份不变、零 DOM 写入（卡面：100 次 reconcile 仅一个）', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  const nav = makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  const before = 'attrSets:' + btn.attrSets + ',inserts:' + nav.inserts + ',removes:' + nav.removes + ',html:' + w.rootEl.innerHTML;
  for (let i = 0; i < 100; i++) w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '100 次 sync 后恰一个，实际 ' + nodes.length);
  assert.ok(nodes[0] === btn, '节点身份稳定（不重建不换节点）');
  assert.ok(anchor.nextSibling === btn, '位置稳定（紧跟锚点）');
  const after = 'attrSets:' + btn.attrSets + ',inserts:' + nav.inserts + ',removes:' + nav.removes + ',html:' + w.rootEl.innerHTML;
  assert.equal(after, before, '幂等拍零写入（属性/插入/摘除计数与序列化逐字不变）');
});

test('T027 认领: 同代已有节点（同窗另一实例先挂）→ 只认领不重建，仍恰一个', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const first = ownNodes(w)[0];
  w.sb.zuCmtyNavNode = null;   // 模拟同代第二实例：全新实例闭包的缓存为空
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '多实例仍恰一个，实际 ' + nodes.length);
  assert.ok(nodes[0] === first, '认领既有同代节点，不建第二个');
});

test('T027 换代自愈: 上一代残留（gen 不同）被新一代摘除并以新代际重建，仍恰一个', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const oldNode = ownNodes(w)[0];
  w.sb.MY_GEN = 8;             // 热重载：新一代
  w.win.__zusageGen = 8;
  w.sb.zuCmtyNavNode = null;   // 新一代实例闭包缓存为空
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '换代后恰一个，实际 ' + nodes.length);
  assert.ok(nodes[0] !== oldNode, '旧代残留被摘除，不是原节点');
  assert.equal(nodes[0].getAttribute(GEN_ATTR), '8', '新节点带新代际');
});

test('T027 锚点缺席: 不挂、不抛、无自有节点；锚点出现后下一次 sync 挂上', () => {
  const w = makeWorld();
  makeSidebar(w, [navItem('other-plugin/insights')]);   // 只有无关条目
  assert.doesNotThrow(() => w.sb.zuCommunityNavSync(), '锚点缺席不得抛');
  assert.ok(ownNodes(w).length === 0, 'fail-closed：不挂');
  const anchor = navItem(TARGET_ID);
  const nav = w.rootEl.children[0];
  nav.appendChild(anchor);
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '锚点出现后下一次 sync 挂上');
  assert.ok(anchor.nextSibling === nodes[0], '挂在锚点之后');
});

test('T027 锚点重建: 锚点被替换为新节点 → 自有节点搬到新锚点之后、恰一个、监听随节点存活', () => {
  const w = makeWorld();
  const oldAnchor = navItem(TARGET_ID);
  const nav = makeSidebar(w, [navItem('a-plugin/x'), oldAnchor, navItem('b-plugin/y')]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  // React 重建：新锚点出现在容器末尾，旧锚点移除
  const newAnchor = navItem(TARGET_ID);
  nav.appendChild(newAnchor);
  nav.removeChild(oldAnchor);
  w.sb.zuCommunityNavSync();
  const nodes = ownNodes(w);
  assert.ok(nodes.length === 1, '搬移后恰一个，实际 ' + nodes.length);
  assert.ok(nodes[0] === btn, '同一节点搬移（监听与身份保留，不重建）');
  assert.ok(newAnchor.nextSibling === btn, '搬到新锚点之后');
  const ev = makeEvent();
  assert.equal(fire(btn, 'click', ev), 1, '搬移后点击监听仍在');
  assert.ok(w.openCalls.length === 1, '搬移后点击仍走 openCommunity');
});

/* ==================== 门控翻假与零开销 ==================== */

test('T027 门控假: 初始为假 → 不挂、零 DOM 查询（桩计数为 0）、零监听', () => {
  const w = makeWorld({ frame: { community: { sidebarVisible: false, revision: 0 } } });
  makeSidebar(w, [navItem(TARGET_ID)]);
  w.sb.zuCommunityNavSync();
  assert.ok(ownNodes(w).length === 0, '门控假不挂');
  assert.ok(w.queries.q === 0 && w.queries.qa === 0, '零 DOM 查询（querySelector=' + w.queries.q + '，querySelectorAll=' + w.queries.qa + '）');
});

test('T027 门控翻假: 更高 revision 的 sidebarVisible:false → 立即摘除自有节点，且该路径零 DOM 查询', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  assert.ok(btn, '前置：已挂载');
  const qBefore = w.queries.q, qaBefore = w.queries.qa;   // 挂载阶段已花掉的查询不计入：只看翻假拍的增量
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };   // 用户关开关（更高 revision）
  w.sb.zuCommunityNavSync();
  assert.ok(ownNodes(w).length === 0, '翻假后摘除');
  assert.ok(btn.parentNode === null, '节点脱离文档（监听随节点消失）');
  assert.ok(w.queries.q === qBefore && w.queries.qa === qaBefore, '摘除走实例缓存，零 DOM 查询增量');
  w.sb.zuCommunityNavSync();
  assert.ok(ownNodes(w).length === 0, '持续为假保持摘净');
  assert.ok(w.queries.q === qBefore && w.queries.qa === qaBefore, '持续为假同样零查询');
});

/* ==================== 点击与键盘 ==================== */

test('T027 点击: preventDefault＋openCommunity(event) 恰一次（同一函数对象注入的 spy）、不冒泡、零 openHelpUrl 外跳（点击一次仅一个请求）', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  const ev = makeEvent();
  assert.equal(fire(btn, 'click', ev), 1, '恰注册一个 click 监听');
  assert.ok(w.openCalls.length === 1, 'openCommunity 恰一次（不另起请求通道）');
  assert.ok(w.openCalls[0] === ev, '事件对象原样传入 openCommunity');
  assert.ok(ev.preventDefaultCalls === 1, 'click preventDefault（不成宿主点击）');
  assert.ok(ev.stopPropagationCalls === 1, 'click stopPropagation（不冒泡进宿主导航容器）');
  assert.ok(w.helpCalls.length === 0, '零 openHelpUrl 外跳（复用打开链，不走原反馈外跳）');
});

test('T027 键盘: Enter／Space 等价点击（preventDefault 抑制原生二次 click）；其他键不触发；pointerdown 只不冒泡不触发请求', () => {
  const w = makeWorld();
  makeSidebar(w, [navItem(TARGET_ID)]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  const enter = makeEvent('Enter');
  fire(btn, 'keydown', enter);
  assert.ok(w.openCalls.length === 1 && enter.preventDefaultCalls === 1, 'Enter 等价点击且 preventDefault');
  const space = makeEvent(' ');
  fire(btn, 'keydown', space);
  assert.ok(w.openCalls.length === 2 && space.preventDefaultCalls === 1, 'Space 等价点击且 preventDefault');
  const esc = makeEvent('Escape');
  fire(btn, 'keydown', esc);
  assert.ok(w.openCalls.length === 2, '其他键不触发');
  const pd = makeEvent();
  fire(btn, 'pointerdown', pd);
  assert.ok(w.openCalls.length === 2, 'pointerdown 不触发请求（响应只在 click/键盘等价路径）');
  assert.ok(pd.stopPropagationCalls === 1 && pd.preventDefaultCalls === 0, 'pointerdown 只 stopPropagation（不 preventDefault——会连带取消后续 click）');
});

test('T027 打开链: 连续两次点击在 500ms 合并窗语义下仍只重复走 openCommunity（窗口语义归 09 分片，入口不自建在途）', () => {
  const w = makeWorld();
  makeSidebar(w, [navItem(TARGET_ID)]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  fire(btn, 'click', makeEvent());
  fire(btn, 'click', makeEvent());
  assert.ok(w.openCalls.length === 2, '入口只调 openCommunity，两次点击两次调用（合并/在途由打开链负责）');
  assert.ok(w.helpCalls.length === 0, '零外跳');
});

/* ==================== 宿主 nav.primary 零扰动 ==================== */

test('T027 宿主条目: 挂载前后既有 nav.primary 条目集合逐元素相同（不增不删不换序），只插入一枚兄弟节点', () => {
  const w = makeWorld();
  const i1 = navItem('other-plugin/insights');
  const anchor = navItem(TARGET_ID);
  const i2 = navItem('other-plugin/context');
  const nav = makeSidebar(w, [i1, anchor, i2]);
  const before = nav.children.slice();
  w.sb.zuCommunityNavSync();
  const after = nav.children;
  assert.ok(after.length === before.length + 1, '只多出按钮这一枚节点');
  for (let i = 0; i < before.length; i++) {
    const at = after.indexOf(before[i]);
    assert.ok(at >= 0, '既有条目 ' + i + ' 仍在容器里');
    for (let j = 0; j < before.length; j++) {
      if (j === i) continue;
      assert.ok((after.indexOf(before[j]) > at) === (j > i), '既有条目相对顺序不变');
    }
  }
  assert.ok(after[1] === anchor && after[2] === ownNodes(w)[0], '按钮插在锚点紧后（索引 2）');
});

/* ==================== 语言跟随与 build 容错 ==================== */

test('T027 语言切换: L() 词条变化后 title/aria-label/可见文字节点跟随', () => {
  const w = makeWorld();
  makeSidebar(w, [navItem(TARGET_ID)]);
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  w.sb.lang = 'en';
  w.sb.zuCommunityNavSync();
  assert.equal(btn.getAttribute('title'), 'Community', 'title 跟随英文');
  assert.equal(btn.getAttribute('aria-label'), 'Community', 'aria-label 跟随英文');
  const texts = btn.childNodes.filter((n) => n.nodeType === 3).map((n) => n.data);
  assert.deepEqual(texts, ['Community'], '可见文字节点换英文、旧中文不残留');
});

test('T027 容错: createElement 不可用（造不出节点）→ fail-closed 不挂、不抛', () => {
  const w = makeWorld();
  makeSidebar(w, [navItem(TARGET_ID)]);
  w.doc.createElement = function () { throw new Error('dom unavailable'); };
  assert.doesNotThrow(() => w.sb.zuCommunityNavSync(), '造不出节点不得抛');
  assert.ok(ownNodes(w).length === 0, 'fail-closed 不挂');
});

test('T027 容错: 05 分片缺席的切片沙箱（无门控函数）→ 按隐藏处理、不抛、零挂载', () => {
  const w = makeWorld({ noGate: true });   // 不加载 05 分片：zuCommunityNavEnabled／FindAnchor／Own 全缺席
  makeSidebar(w, [navItem(TARGET_ID)]);
  assert.doesNotThrow(() => w.sb.zuCommunityNavSync());
  assert.ok(ownNodes(w).length === 0, '门控函数缺席按隐藏处理');
  assert.ok(w.queries.q === 0 && w.queries.qa === 0, '零 DOM 查询（typeof 守卫早退）');
});

/* ==================== 接线与静态守卫 ==================== */

test('T027 接线: api.syncUpdate 包装（先原样 syncUpdate 再幂等 nav sync）＋spawn 尾首拍，恰三条引用路径', () => {
  const wiring = 'syncUpdate: function () { syncUpdate(); try { if (typeof zuCommunityNavSync === "function") zuCommunityNavSync(); } catch (eCmtyNavSync) { } }';
  assert.ok(SHARD12.includes(wiring), 'api.syncUpdate 必经包装（T025 槽变化→实例通知全走 inst.syncUpdate）');
  assert.ok(SHARD12.includes('if (typeof zuCommunityNavSync === "function") zuCommunityNavSync(); } catch (e) { }'),
    'spawn 尾首拍幂等 sync（typeof 守卫，分片缺席沙箱跳过）');
  assert.ok(SHARD12.includes('if (typeof zuCommunityPrefBootOnce === "function") zuCommunityPrefBootOnce();'),
    'T025 启动只读接线不被本任务破坏');
  assert.equal(T027_BLOCK.split('function zuCommunityNavSync').length - 1, 1, '块内恰一处定义');
});

test('T027 静态守卫: 块内零定时器/零 document 级监听/零 React 内部字段/零文本匹配/零 requestHostAction/零 aria 状态位/零裸色；观察器仅条件性局部一处（T029 等强适配）', () => {
  const banned = [
    'setInterval(', 'setTimeout(',
    'document.addEventListener', 'window.addEventListener',
    '__react', 'contains(', 'includes(', 'innerText', 'textContent', 'nth-child',
    'requestHostAction', 'data-extension-item', 'aria-current', 'aria-pressed', 'z-index',
  ];
  for (const s of banned) {
    assert.ok(!T027_BLOCK.includes(s), 'T027 块（含注释）不得出现 ' + JSON.stringify(s));
  }
  /* T029：观察器只在局部容器观察处出现——typeof 守卫＋new 恰各一次，无第三处；rAF 只作回调合并 */
  assert.equal(T027_BLOCK.split('MutationObserver').length - 1, 2, 'MutationObserver 恰两处（typeof 守卫＋new），实际 ' + (T027_BLOCK.split('MutationObserver').length - 1));
  assert.ok(T027_BLOCK.includes('new MutationObserver('), '观察器构造恰在块内');
  assert.ok(T027_BLOCK.includes('requestAnimationFrame'), 'rAF 用于回调合并（无 setTimeout/setInterval）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(T027_BLOCK), '零裸色（注释里 #NNN 也算）');
  assert.ok(!/\b(const |let )/.test(T027_BLOCK), '块内只用 var（实例闭包切片沙箱兼容约定）');
  assert.ok(T027_BLOCK.includes('openCommunity(ev)'), '点击复用 openCommunity（同一函数对象）');
  assert.ok(T027_BLOCK.includes('ZU_COMMUNITY_NAV_ATTR'), '自有标记复用 05 分片常量（不重复定义字面量）');
  assert.ok(NAV05.includes('"' + OWN_ATTR + '"'), '自有按钮标记常量仍集中在 05 分片（T026 契约）');
});

/* ==================== T066 未读小圆点（specs/community.md §6「仅社区入口」） ==================== */

const DOT_ATTR = 'data-zusage-community-nav-dot';

test('T066 圆点: 持久槽未读位真 → 按钮出现恰一枚圆点子节点（aria-hidden、宿主 Token 上色零裸色）；位假/缺席 → 无圆点、可访问名无后缀', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  const nav = makeSidebar(w, [anchor]);
  w.sb.zuCommunityNavSync();
  let btn = ownNodes(w)[0];
  assert.ok(btn.querySelector('[' + DOT_ATTR + ']') === null, '未读位假（缺省）：无圆点');
  assert.ok(btn.getAttribute('title') === '社区讨论', '可访问名无未读后缀');
  assert.ok(btn.getAttribute('aria-label') === '社区讨论', 'aria-label 无未读后缀');
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();
  btn = ownNodes(w)[0];
  const dots = btn.querySelectorAll('[' + DOT_ATTR + ']');
  assert.ok(dots.length === 1, '未读位真：恰一枚圆点，实际 ' + dots.length);
  const dot = dots[0];
  assert.ok(dot.parentNode === btn, '圆点是按钮的子节点（随按钮同生共死）');
  assert.ok(dot.getAttribute('aria-hidden') === 'true', '装饰性：aria-hidden');
  const color = dot.style.backgroundColor || '';
  assert.ok(color.indexOf('var(--zu-ui-c-danger') === 0, '上色走宿主语义色变量链（零裸色）：' + color);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(color), '零裸色（无十六进制字面量）');
  assert.ok(btn.getAttribute('title').indexOf('有未读动态') >= 0, 'title 带「有未读动态」');
  assert.ok(btn.getAttribute('aria-label').indexOf('有未读动态') >= 0, 'aria-label 带「有未读动态」');
  const lastOf = (el) => (el.lastChild !== undefined ? el.lastChild : el.lastElementChild);   /* mini-dom 无 lastChild，退化到 lastElementChild（文字节点不算元素） */
  assert.ok(dot.parentNode === btn && lastOf(btn) === dot, '圆点在按钮末尾（图标与文字之后）');
  assert.ok(nav.children.length === 2, '圆点不新增 nav 层级（只在按钮内部）');
});

test('T066 圆点幂等: 带圆点 100 次 sync 零 DOM 写入（属性/插入/摘除与序列化逐字不变）；未读翻假 → 圆点摘除、可访问名还原、翻真再挂恰一枚', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  const nav = makeSidebar(w, [anchor]);
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();
  const btn = ownNodes(w)[0];
  const before = 'attrSets:' + btn.attrSets + ',inserts:' + btn.inserts + ',removes:' + btn.removes + ',nav:' + nav.inserts + '/' + nav.removes + ',html:' + w.rootEl.innerHTML;
  for (let i = 0; i < 100; i++) w.sb.zuCommunityNavSync();
  const after = 'attrSets:' + btn.attrSets + ',inserts:' + btn.inserts + ',removes:' + btn.removes + ',nav:' + nav.inserts + '/' + nav.removes + ',html:' + w.rootEl.innerHTML;
  assert.equal(after, before, '带圆点幂等拍零写入');
  w.sb.state.communityUnread = false;
  w.sb.zuCommunityNavSync();
  assert.ok(btn.querySelector('[' + DOT_ATTR + ']') === null, '未读翻假：圆点摘除');
  assert.ok(btn.getAttribute('title') === '社区讨论', '可访问名还原');
  const mid = w.rootEl.innerHTML;
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();
  const dots = btn.querySelectorAll('[' + DOT_ATTR + ']');
  assert.ok(dots.length === 1, '翻真再挂恰一枚（不叠加），实际 ' + dots.length);
  assert.ok(mid !== w.rootEl.innerHTML, '翻真确实重建圆点');
});

test('T066 insights 徽标零触碰: 挂载/未读翻转/卸载/重挂全周期，insights 条目序列化逐字节不变、属性逐字未动', () => {
  const w = makeWorld();
  const anchor = navItem(TARGET_ID);
  anchor.setAttribute('class', 'host-nav-item text-foreground');
  const nav = makeSidebar(w, [anchor]);
  const anchorSnapshot = JSON.stringify(anchor.attrs) + '|' + anchor.innerHTML;
  const navSnapshot = () => nav.innerHTML;
  const baselineNav = navSnapshot();
  w.sb.zuCommunityNavSync();   // 挂载（无圆点）
  assert.ok(JSON.stringify(anchor.attrs) + '|' + anchor.innerHTML === anchorSnapshot, '挂载后 insights 条目逐字节不变');
  w.sb.state.communityUnread = true;
  w.sb.zuCommunityNavSync();   // 圆点出现（只动自有按钮内部）
  assert.ok(JSON.stringify(anchor.attrs) + '|' + anchor.innerHTML === anchorSnapshot, '未读翻转后 insights 条目逐字节不变');
  w.sb.state.communityUnread = false;
  w.sb.zuCommunityNavSync();   // 圆点摘除
  w.win.__zusagePluginState = { community: { sidebarVisible: false, revision: 2 } };
  w.sb.zuCommunityNavSync();   // 卸载
  assert.ok(JSON.stringify(anchor.attrs) + '|' + anchor.innerHTML === anchorSnapshot, '卸载后 insights 条目逐字节不变');
  w.win.__zusagePluginState = { community: { sidebarVisible: true, revision: 3 } };
  w.sb.zuCommunityNavSync();   // 重挂
  assert.ok(JSON.stringify(anchor.attrs) + '|' + anchor.innerHTML === anchorSnapshot, '重挂后 insights 条目逐字节不变');
  assert.ok(navSnapshot() !== baselineNav, '前置自检：全周期里确有自有按钮在场（断言不是空转）');
});

test('T059 图标登记：ZU_ICONS 真有 messageSquare 键（登记名不带连字符——zuUiLocalShape 只认字母数字；错名会静默落 dot 占位）', () => {
  const sandbox = { window: {}, state: { lang: 'zh' }, FATAL: {}, instances: [], L: (zh, en) => en };
  vm.createContext(sandbox);
  vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), sandbox, { filename: '00-ui-a-tokens-and-icons.js' });
  const body = sandbox.ZU_ICONS.messageSquare;
  assert.equal(typeof body, 'string', 'ZU_ICONS 应有 messageSquare');
  assert.equal(vm.runInContext('typeof zuUiLocalShape === "function" ? zuUiLocalShape(null, ZU_ICONS) : "no-shape-check"', sandbox), null, '登记表过形状检查（随包图标就地更新的前置）');
  assert.ok(body.indexOf('<path d="M22 17a2 2 0 0 1-2 2H6.828') === 0, body);
  assert.ok(sandbox.ZU_ICONS.chat, '既有 chat 键保留');
  assert.ok(sandbox.zuIcon('messageSquare', 16, 'size-4').indexOf('width="16"') >= 0, '工厂能出图');
});
