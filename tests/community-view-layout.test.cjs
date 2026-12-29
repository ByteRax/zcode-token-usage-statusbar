'use strict';
/* tests/community-view-layout.test.cjs —— 响应式布局（src/community-view/45-modules.js 的
 * layout 模块 + 10-css-shell.js 整页栅格）的断点层回归（W2 照参考页单一阈值重做后口径）。
 * 覆盖：模式纯函数（≤880 single｜>880 split，含非法输入）、八个必验宽度的 JS 模式判定、
 * CSS 静态断言（网格轨道 340–382/1fr、display:contents 槽位、≤880 单列堆叠、<520 收弹幕
 * 已撤（2026-12-29 B3）、≤640 收窄）、跨工作流属性契约（data-zc-mode="new-issue"／
 * data-zc-left="collapsed" 的网格规则只在双列档）、旧机制退场（分隔条／--zc-split／
 * community_ui_prefs 零出现）、深浅色令牌纪律（10-css-shell 零裸色字面量、浅色主题令牌翻转
 * 表在场）、z-index 只在浮层、全局样式对齐（IMP-G3：toast 右下 emerald＋160ms 过渡、行高
 * 1.42＋全局 tabular-nums、≤640 搜索框通栏、页面隐藏停旋转、列表卡骨架 88/74/62）。
 * 断点语义：>880 双列（参考 layout §9 固定分栏）；≤880 单列堆叠（与容器查询 max-width: 880px
 * 同界）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const TOOLS_OK = { community_list: EMPTY_LIST, community_ready: { ok: true } };

const SHELL_CSS = () => fs.readFileSync(path.join(SRC_DIR, '10-css-shell.js'), 'utf8');
const TOKENS_CSS = () => fs.readFileSync(path.join(SRC_DIR, '05-css-tokens.js'), 'utf8');
const MODULES_SRC = () => fs.readFileSync(path.join(SRC_DIR, '45-modules.js'), 'utf8');

/* 按 花括号配对 抠出一个 @container 块（比「首个 }」口径稳：块内首条规则不一定是被断言的那条） */
function containerBlock(src, header) {
  const at = src.indexOf(header);
  if (at < 0) return null;
  const start = src.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/* ======================================================================
 * 模式纯函数与断点常量
 * ====================================================================== */
test('mode 纯函数：单一阈值 880，≤880 single、>880 split（与容器查询 max-width: 880px 同界），非法输入落 single', async () => {
  const view = await H.boot(TOOLS_OK);
  const mode = view.zc.layout.mode;
  assert.equal(mode(0), 'single');
  assert.equal(mode(415), 'single');
  assert.equal(mode(519.9), 'single', '<520 也属单列档（收弹幕规则已撤，520 只是兼容常量）');
  assert.equal(mode(759), 'single');
  assert.equal(mode(879), 'single');
  assert.equal(mode(880), 'single', '880 落在容器查询 max-width: 880px 内＝单列');
  assert.equal(mode(881), 'split', '>880 双列');
  assert.equal(mode(880.5), 'split', '小数宽度同界判定');
  assert.equal(mode(1024), 'split');
  assert.equal(mode(1280), 'split');
  assert.equal(mode(9999), 'split');
  assert.equal(mode(-1), 'single', '负数不猜档');
  assert.equal(mode(NaN), 'single');
  assert.equal(mode(undefined), 'single');
  assert.equal(mode('800'), 'single', '字符串宽度不采纳');
  const widths = view.zc.layout.widths;
  assert.equal(widths.dual, 880, '唯一断点 880（参考 layout §9.3 同值）');
  assert.equal(widths.ticker, 520, 'ticker 断点常量保留（收弹幕规则已撤，仅历史口径）');
});

/* ======================================================================
 * 八个必验宽度：JS 模式判定（运行链）
 * ====================================================================== */
const EIGHT_WIDTHS = [
  [420, 'single'], [640, 'single'], [800, 'single'], [880, 'single'],
  [881, 'split'], [1024, 'split'], [1280, 'split'], [1920, 'split'],
];

test('八个必验宽度：容器宽度驱动运行链模式判定，state() 与之同步', async () => {
  for (const [width, expected] of EIGHT_WIDTHS) {
    const view = await H.boot(TOOLS_OK);
    view.doc.body.setGeometry({ clientWidth: width });
    view.zc.layout.refresh();
    assert.equal(view.zc.layout.state().mode, expected, '宽度 ' + width + ' → ' + expected);
    assert.equal(view.zc.layout.state().observed, false, 'DOM 桩无 ResizeObserver：退化口径');
  }
});

/* ======================================================================
 * CSS 静态断言：网格、槽位、响应式
 * ====================================================================== */
test('整页栅格：.zc-app 是 Grid，列＝minmax(340px,382px) minmax(0,1fr)；hub/quick 槽位 display:contents', () => {
  const src = SHELL_CSS();
  assert.ok(src.includes('grid-template-columns: minmax(340px, 382px) minmax(0, 1fr);'), '双列轨道照参考 layout §9.1');
  assert.ok(src.includes('#zc-hub, #zc-quick { display: contents; }'), '槽位不占网格，子元素直接落位');
  assert.ok(src.includes('#zc-list { grid-column: 1; grid-row: 6 / span 2; }'), '列表跨主区与编辑器两行（快捷建话题行并入列表内部后栅格收掉独立一行，参考 CL L13083–13137 同款）');
  assert.ok(src.includes('#zc-detail { grid-column: 2; grid-row: 6; }'), '详情占右列主区（与左列列表同一行起）');
  assert.ok(src.includes('#zc-detail { min-width: 0; min-height: 0; overflow-x: hidden; overflow-y: auto;'), '右列是滚动容器（参考唯一滚动容器同款；overflow hidden 时鼠标滚轮滚不动，2026-12-28 真机）');
  assert.ok(src.includes('#zc-composer { grid-column: 2; grid-row: 7; }'), '编辑器钉在右列底部行');
  assert.ok(src.includes('#zc-qk-row { grid-column: 1 / -1; grid-row: 5; }'), '发弹幕行在弹幕区之后、主区之前');
  assert.ok(!/\.zc-quick \{ grid-column/.test(src), '快捷建话题行不再是独立网格项（宿主 #zc-quick-topic 在 #zc-list 内、面板头之下）');
  assert.ok(src.includes('#zc-toolbar { grid-column: 1 / -1; grid-row: 1; }'), '页头第一行');
  assert.ok(!/--zc-split/.test(src), '分隔宽度变量随参考一并移除');
  assert.ok(!/zc-splitbar/.test(src), '分隔条样式随参考一并移除');
});

test('420 与 640（单列档）：≤880 单列堆叠规则在场（列表限高 310、详情保底 380、order 顺序）；<520 收弹幕规则已撤（B3）', () => {
  const src = SHELL_CSS();
  const stack = containerBlock(src, '@container zc-shell (max-width: 880px)');
  assert.ok(stack !== null, '单列（≤880）布局块存在');
  assert.ok(stack.includes('grid-template-columns: minmax(0, 1fr);'), '单列网格');
  assert.ok(stack.includes('#zc-list { order: 6; height: 310px; min-height: 310px;'), '单列：列表定高 310px（参考 §9.3 的限高口径；定高才不会被栅格压扁）');
  /* 2026-12-29 真浏览器实测修正（单列档行高）：应用恒 100vh，行轨道 auto 时超出视口的部分把弹幕／列表／工具条第二排压扁 */
  assert.ok(stack.includes('grid-auto-rows: min-content; overflow-y: auto;'), '单列：行轨道取 min-content，应用自身纵向滚动');
  assert.ok(stack.includes('#zc-app #zc-ticker { order: 4; overflow: visible; }'), '单列：弹幕宿主放开 overflow（自动最小尺寸回到内容高度；#zc-app 前缀压过 17 分片的 hidden）');
  assert.ok(stack.includes('.zc-toast { position: fixed; }'), '单列：toast 固定定位（应用成滚动容器后绝对定位会随内容滚走）');
  assert.ok(stack.includes('#zc-app[data-zc-mode="new-pr"] .zc-prs { grid-column: 1 / -1; grid-row: auto; order: 7;'), '单列：提交 PR 抽屉通栏、排在列表之后');
  assert.ok(stack.includes('#zc-detail { order: 7; min-height: 380px; }'), '单列：详情最小高 380px');
  assert.ok(stack.includes('#zc-toolbar { order: 1; }') && stack.includes('#zc-composer { order: 8; }'), 'order 排出堆叠顺序（快捷建话题行随列表，不单列一项）');
  const narrow = containerBlock(src, '@container zc-shell (max-width: 519px)');
  assert.ok(narrow === null, '<520 块已整块撤除（2026-12-29 B3 裁决：窄屏弹幕照常显示）');
  assert.ok(!/#zc-ticker \{ display: none; \}/.test(src), '10-css-shell 不再有隐藏 #zc-ticker 的规则');
  const tight = containerBlock(src, '@container zc-shell (max-width: 640px)');
  assert.ok(tight !== null && tight.includes('padding-left: 10px'), '≤640 收窄内边距（参考 §9.3）');
});

test('属性契约（静态断言）：data-zc-mode="new-issue" 与 data-zc-left="collapsed" 的网格规则只在双列档', () => {
  const src = SHELL_CSS();
  const contract = containerBlock(src, '@container zc-shell (min-width: 881px)');
  assert.ok(contract !== null, '契约规则收在双列档（≤880 单列时不生效）');
  assert.ok(contract.includes('#zc-app[data-zc-mode="new-issue"] #zc-detail { display: none; }'), '抽屉打开隐藏详情');
  assert.ok(contract.includes('#zc-app[data-zc-mode="new-issue"] #zc-composer { grid-row: 6 / span 2; min-height: 0; overflow: auto; }'), '编辑器跨右列、可滚');
  assert.ok(contract.includes('#zc-app[data-zc-left="collapsed"] #zc-list { display: none; }') && !/collapsed"] #zc-quick/.test(contract), '折叠左列＝列表隐藏（其内的快捷建话题行随之隐藏；弹幕行不受影响）');
  assert.ok(contract.includes('#zc-app[data-zc-left="collapsed"] { grid-template-columns: minmax(0, 1fr); }'), '折叠后栅格变单列');
  assert.ok(contract.includes('#zc-app[data-zc-left="collapsed"] #zc-detail,') && contract.includes('#zc-app[data-zc-left="collapsed"] #zc-composer { grid-column: 1 / -1; }'), '右列铺满单列');
});

test('旧机制退场：45 分片零分隔条/零 community_ui_prefs/零折叠窗格；兼容钩子保留为 no-op', async () => {
  const view = await H.boot(TOOLS_OK);
  const code = MODULES_SRC().replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));   /* 剥块注释（头注里的移除说明不算） */
  assert.ok(!/zc-splitbar|splitWidth|--zc-split/.test(code), '分隔条与 splitWidth 读写随参考一并移除');
  assert.ok(!/community_ui_prefs/.test(code), '布局不再读写偏好（挂载零调用）');
  assert.ok(!/data-zc-pane/.test(code), '折叠窗格（一次一栏）取消');
  assert.equal(typeof view.zc.layout.clampSplit, 'undefined', '分隔宽度纯函数退场');
  assert.equal(typeof view.zc.layout.effective, 'undefined', '收窄纯函数退场');
  assert.equal(view.zc.layout.showList(), 'single', 'showList 兼容钩子 no-op（deep-link/list/detail 的防御式调用不抛）');
  assert.equal(view.zc.layout.cardActivated(), 'single', 'cardActivated 兼容钩子 no-op');
  assert.deepEqual(view.calls.map((c) => c.name).filter((n) => n === 'community_ui_prefs'), [],
    '启动零 community_ui_prefs 调用');
});

/* ======================================================================
 * CSS 卫生与令牌
 * ====================================================================== */
test('壳层 CSS 卫生：颜色只经 --zc-*、字号无绝对长度、无 font-family；z-index 只在浮层且 <1000', () => {
  const raw = SHELL_CSS();
  const cssSrc = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  const zRules = [...cssSrc.matchAll(/([^{}]+)\{[^{}]*z-index\s*:\s*(\d+)/g)].map((m) => [m[1].trim(), Number(m[2])]);
  assert.ok(zRules.length >= 3, '浮层层级规则在场（面板／对话框容器／toast）');
  for (const [selector, value] of zRules) {
    assert.ok(value < 1000, '层级 <1000：' + selector);
    assert.ok(/^(#zc-mine, #zc-favorites|\.zc-dialog|\.zc-toast)$/.test(selector), '只有浮层可以写 z-index：' + selector);
  }
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0), [], '本分片 CSS 令牌只用 --zc-* 族（含 --zc-cl-*）');
});

test('深浅色：栅格与状态卡消费的令牌在浅色主题整体翻转（宿主颜色优先）', () => {
  const tokens = TOKENS_CSS();
  const lightAt = tokens.indexOf('html[data-theme="light"] {');
  assert.ok(lightAt > 0, '浅色覆盖块在场');
  const lightBlock = tokens.slice(lightAt, tokens.indexOf('\n    }', lightAt));
  assert.ok(lightBlock.includes('--zc-cl-bg-card:'), '参考页卡片底浅色有翻转定义');
  assert.ok(lightBlock.includes('--zc-cl-surface-hover:'), '悬停面浅色有翻转定义');
  assert.ok(tokens.indexOf('--zc-cl-avatar-1:') > 0, '头像六色轮盘（W2 追加令牌）在场');
  const hostFirst = (tokens.match(/--color-[a-z-]+/g) || []).length;
  assert.ok(hostFirst >= 20, '令牌表以宿主 --color-* 变量优先（回退位才允许字面量）');
});

/* ======================================================================
 * 全局样式对齐（IMP-G3）
 * ====================================================================== */
test('全局基准：body 行高 1.42＋全局 tabular-nums 一条（参考 CL L2511–2513）', () => {
  const src = TOKENS_CSS();
  const at = src.indexOf('body {\n      margin: 0;');
  assert.ok(at > 0, 'body 基准块在场');
  const body = src.slice(at, src.indexOf('}', at));
  assert.ok(body.includes('line-height: 1.42;'), '整页行高照参考 1.42（原 1.5）');
  assert.ok(body.includes('font-variant-numeric: tabular-nums;'), '数字等宽全局一条（局部已声明处同值无害）');
  assert.ok(!src.includes('line-height: 1.5;'), '旧行高 1.5 退场');
});

test('toast：右下 emerald 面、.896em、160ms 过渡、is-shown 显形（参考 CL L4274–4295、契约 1）', () => {
  const src = SHELL_CSS();
  const at = src.lastIndexOf('.zc-toast {');   /* 基态规则；单列档里的 .zc-toast { position: fixed } 覆盖在它之前 */
  assert.ok(at > 0, '.zc-toast 规则在场');
  const block = src.slice(at, src.indexOf('}', at));
  assert.ok(block.includes('position: absolute; right: 14px; bottom: 54px;'), '挂 #zc-app 定位面右下（.zc-app 已 position:relative，不破坏既有浮层）');
  assert.ok(!/position:\s*fixed/.test(block), '不再 fixed 底部居中');
  assert.ok(block.includes('background: var(--zc-cl-surface-2);'), '底面 surface-2');
  assert.ok(block.includes('border: 1px solid var(--zc-cl-emerald-border);'), '描边 emerald');
  assert.ok(block.includes('color: var(--zc-cl-emerald-fg);'), '字色 emerald-fg');
  assert.ok(block.includes('font-size: .896em;'), '11.2px 等值换算 .896em（整页基准 12.5px）');
  assert.ok(block.includes('opacity: 0;') && block.includes('transform: translate3d(0, 6px, 0);'), '基态透明下沉 6px');
  assert.ok(block.includes('transition: opacity 160ms ease, transform 160ms ease;'), 'opacity/transform 各 160ms 过渡');
  assert.ok(block.includes('z-index: 610;'), '浮层层级仍 610（<1000 约定）');
  const shownAt = src.indexOf('.zc-toast.is-shown {');
  assert.ok(shownAt > at, '.zc-toast.is-shown 规则在场（契约 1 的类名，非参考的 is-visible）');
  const shown = src.slice(shownAt, src.indexOf('}', shownAt));
  assert.ok(shown.includes('opacity: 1;') && shown.includes('transform: translate3d(0, 0, 0);'), 'is-shown＝显形归位');
  const btnAt = src.indexOf('.zc-toast .zc-comp-toast-btn {');
  assert.ok(btnAt > 0, '动作钮 emerald 微调在场（照参考 .ag-cl-toast-link）');
  assert.ok(src.slice(btnAt, src.indexOf('}', btnAt)).includes('background: var(--zc-cl-emerald-bg);'), '动作钮底 emerald-bg');
  assert.ok(TOKENS_CSS().includes('[hidden] { display: none !important; }'), '[hidden] 全局收口不变（05-css-tokens）');
});

test('≤640：搜索框外层通栏（参考 CL L5031–5044），#zc-app 前缀压过运行时后挂的同名规则', () => {
  const src = SHELL_CSS();
  const tight = containerBlock(src, '@container zc-shell (max-width: 640px)');
  assert.ok(tight !== null, '≤640 块在场');
  assert.ok(tight.includes('#zc-app #zc-search-bar { width: 100%; flex-basis: 100%; max-width: 100%; }'),
    '搜索框通栏；#zc-search-style 由 49-search 运行时后挂 head（同特异性后者胜），须双 id 特异性取胜并放开 max-width:340px');
  assert.ok(tight.includes('padding-left: 10px'), '页头收窄照既有');
});

test('隐藏态停动画：data-zc-page-hidden 时停 zc-spin（10-css-shell 内唯一 animation）', () => {
  const src = SHELL_CSS();
  const cssSrc = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(cssSrc.includes('.zc-state-title.is-spinning .zc-icon-state { animation: zc-spin .9s linear infinite; }'), '旋转规则照旧在场');
  assert.ok(cssSrc.includes('#zc-app[data-zc-page-hidden="true"] .zc-state-title.is-spinning .zc-icon-state { animation: none; }'),
    '页面隐藏停旋转（属性由 65-visibility 置，参考 CL 3283–3288 同构）');
  assert.equal((cssSrc.match(/animation\s*:/g) || []).length, 2, '本分片 animation 声明仅「旋转＋其停转规则」两条');
});

test('骨架宽度：容器 is-list 时三根 88/74/62，缺省 84/66/52 保留给右侧卡（参考 CL 10324／13657）', () => {
  const src = SHELL_CSS();
  assert.ok(src.includes('.zc-skel-lines.is-list .zc-skeleton-row:nth-child(1) { width: 88%; }'), '列表卡骨架 88%');
  assert.ok(src.includes('.zc-skel-lines.is-list .zc-skeleton-row:nth-child(2) { width: 74%; }'), '列表卡骨架 74%');
  assert.ok(src.includes('.zc-skel-lines.is-list .zc-skeleton-row:nth-child(3) { width: 62%; }'), '列表卡骨架 62%');
  assert.ok(src.includes('.zc-skeleton-row:nth-child(1) { width: 84%; }')
    && src.includes('.zc-skeleton-row:nth-child(2) { width: 66%; }')
    && src.includes('.zc-skeleton-row:nth-child(3) { width: 52%; }'), '缺省阶梯不动（右侧卡）');
});

test('E1 注释更正：不再有「reduced-motion 由全局兜底」口径，裁定语在场且零媒体查询', () => {
  const src = SHELL_CSS();
  assert.ok(!src.includes('reduced-motion 由全局兜底'), '过时兜底说法退场');
  assert.ok(src.includes('动画忽略系统减少动态效果（2026-12-18 裁定）'), '裁定口径照写');
  assert.ok(!/prefers-reduced-motion/.test(src) && !/prefers-reduced-motion/.test(TOKENS_CSS()), '两分片均不出现该媒体查询');
});

/* ======================================================================
 * 接口面
 * ====================================================================== */
test('接口面：ZC.layout 具备 mode/refresh/showList/showDetail/cardActivated/widths/state', async () => {
  const view = await H.boot(TOOLS_OK);
  const layout = view.zc.layout;
  for (const key of ['mode', 'refresh', 'showList', 'showDetail', 'cardActivated', 'widths', 'state']) {
    assert.ok(layout[key] !== undefined, 'ZC.layout.' + key + ' 在场');
  }
  const st = layout.state();
  assert.equal(st.mode, 'single');
  assert.equal(st.observed, false, 'DOM 桩无 ResizeObserver：退化口径（refresh 手动重判）');
});
