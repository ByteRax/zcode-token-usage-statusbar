'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const { getNamedSlice, readOverlaySource } = require('./helpers/overlay-extract.cjs');
const source = readOverlaySource();   // 带注释的分片拼接：slice 的锚点含注释行，产物不带注释
function slice(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'missing source anchors: ' + start);
  return source.slice(a, b);
}
const helpers = getNamedSlice('barOrderHelpers');
function logic(extra) {
  const context = extra || {};
  vm.runInNewContext(helpers + '\nglobalThis.api = {zuBarOrderNormalize, zuBarPriorityNormalize, zuBarSortItems, zuBarFoldOrder, ZU_BAR_KEYS, ZU_BAR_TITLES};', context);
  return context.api;
}
test('order normalization rejects unknown/duplicate keys without losing new defaults', () => {
  const api = logic();
  const order = Array.from(api.zuBarOrderNormalize(['sub','sub','fake','speed','tools']));
  /* v356：sysmon 缺项补尾（老配置自动追加）；issue 982：quota（状态栏额度格）同款补尾在 sysmon 之后 */
  assert.deepEqual(order, ['sub','speed','tools','turn','win','today','proj','sysmon','quota']);
  assert.equal(new Set(order).size, api.ZU_BAR_KEYS.length);
  /* v356：老用户只有七项配置时 sysmon 自动补尾，不破坏已有相对顺序；issue 982：八项老配置的 quota 补在末尾 */
  const legacy = Array.from(api.zuBarOrderNormalize(['win','speed']));
  assert.deepEqual(legacy.slice(0, 2), ['win','speed']);
  assert.deepEqual(legacy.slice(-2), ['sysmon','quota']);
  const legacy8 = Array.from(api.zuBarOrderNormalize(['win','speed','sysmon']));
  assert.deepEqual(legacy8.slice(-1), ['quota']);
});
test('priority normalization tolerates invalid and legacy storage', () => {
  const api = logic();
  const raw = {speed: 'high', turn: 'low', tools: '__bad__', evil: 'high'};
  const priority = Object.fromEntries(Object.entries(api.zuBarPriorityNormalize(raw)));
  assert.equal(priority.speed, 'high');
  assert.equal(priority.turn, 'low');
  assert.equal(priority.tools, 'low');
  assert.ok(!('evil' in priority));
  /* v352 缺省按设计稿：会话累计=普通、子代理=低（既有持久化值不受影响，仅缺省形态） */
  assert.equal(api.zuBarPriorityNormalize(null).win, 'normal');
  assert.equal(api.zuBarPriorityNormalize(null).sub, 'low');
  assert.equal(api.zuBarPriorityNormalize(null).speed, 'high');
  assert.equal(api.zuBarPriorityNormalize(null).turn, 'high');
  assert.equal(api.zuBarPriorityNormalize(null).tools, 'low');
  /* v356：sysmon 缺省低优先级（默认关，打开后低先折让位给统计格） */
  assert.equal(api.zuBarPriorityNormalize(null).sysmon, 'low');
});
test('sort uses user order while keeping diagnostic warnings ahead of movable cells', () => {
  const api = logic();
  const rows = ['win', 'turn', 'system', 'sub', 'speed'].map((key,index) => ({key,index}));
  const result = Array.from(api.zuBarSortItems(rows,['sub','speed','win','turn','today','proj','tools']), r => r.key);
  assert.deepEqual(result, ['system','sub','speed','win','turn']);
});
test('fold order: low folds first, ties fold right-first, speed and system fold last', () => {
  const api = logic();
  const keys = ['speed','turn','win','today','proj','tools','sub'];
  const prio = {speed:'high', turn:'high', win:'normal', today:'normal', proj:'normal', tools:'low', sub:'low'};
  const order = api.zuBarFoldOrder(keys, prio).map(c => c.key);
  assert.deepEqual(order, ['sub','tools','proj','today','win','turn','speed']);
  /* 全部同优先级：同级按显示序靠右先收，speed 仍在最后 */
  const allHigh = api.zuBarFoldOrder(keys, {speed:'high',turn:'high',win:'high',today:'high',proj:'high',tools:'high',sub:'high'}).map(c => c.key);
  assert.equal(allHigh[0], 'sub');
  assert.equal(allHigh[allHigh.length - 1], 'speed');
  /* system 徽标与 speed 一样排最后候选（rank -1 恒末位，极端挤压下照折非豁免） */
  const withSystem = api.zuBarFoldOrder(['system','turn'], {turn:'low'}).map(c => c.key);
  assert.deepEqual(withSystem, ['turn','system']);
  /* 未知 key 按普通档折叠 */
  const unknown = api.zuBarFoldOrder(['mystery','tools'], {tools:'high'}).map(c => c.key);
  assert.deepEqual(unknown, ['mystery','tools']);
  /* v356 sysmon 参与折叠：默认 low 最先收（右先收在 sysmon 最右）；调高后存活到统计格之后 */
  const keys8 = keys.concat(['sysmon']);
  const low8 = api.zuBarFoldOrder(keys8, Object.assign({}, prio, {sysmon:'low'})).map(c => c.key);
  assert.equal(low8[0], 'sysmon');
  const high8 = api.zuBarFoldOrder(keys8, Object.assign({}, prio, {sysmon:'high'})).map(c => c.key);
  assert.equal(high8.indexOf('sysmon'), high8.indexOf('turn') - 1);   // high 同级右先收：sysmon 在 turn 之前被收
  assert.notEqual(high8[0], 'sysmon');
});
test('menu options carry localized name, live value and the folded cell reference', () => {
  function makeEl(tag) {
    return {
      tag, children: [], dataset: {}, attrs: {}, _text: '', _cls: '',
      set className(v) { this._cls = v; }, get className() { return this._cls; },
      appendChild(c) { this.children.push(c); return c; },
      set textContent(v) { this._text = v; }, get textContent() { return this._text; },
      setAttribute(n, v) { this.attrs[n] = v; },
      querySelector(sel) { return sel === '.zu-more-value' ? this.children.find(c => c._cls === 'zu-more-value') || null : null; },
      querySelectorAll() { return []; },
    };
  }
  const cell = makeEl('span');
  cell.dataset.zuKey = 'win'; cell.dataset.zuFolded = '1';
  cell._text = '58.25万3轮 9次';
  cell.__tip = 'SESSION_TIP';
  const main = { querySelectorAll(sel) { return sel === ':scope > .it' ? [cell] : []; } };
  const morePanel = makeEl('div');
  const context = { main, morePanel, document: { createElement: makeEl }, L: (zh) => zh, ZU_BAR_TITLES: logic().ZU_BAR_TITLES };
  vm.runInNewContext(slice('    function moreEntriesSync() {', '    function syncBarOverflow() {') + '\nmoreEntriesSync();', context);
  assert.equal(morePanel.children.length, 1);   // 标题走 innerHTML 串（桩不解析），子元素仅 option 按钮
  const option = morePanel.children[0];
  assert.equal(option.dataset.zuKey, 'win');
  assert.equal(option._cls, 'zu-more-option');
  const name = option.children.find(c => c._cls === 'zu-more-name');
  const value = option.children.find(c => c._cls === 'zu-more-value');
  assert.ok(name, 'name span exists');
  assert.equal(name.textContent, '会话累计');
  assert.ok(value, 'value span exists');
  assert.equal(value.textContent, '58.25万3轮 9次');
  assert.equal(option.__zuCell, cell, 'option keeps the live cell reference');
  assert.equal(morePanel.__zuSig, 'win');
});
test('drag drop splices in both directions and persists through the dedicated writer', () => {
  const dragSource = getNamedSlice('barOrderHelpers') + '\n' +
    slice('    /* 自定义排序：HTML Drag and Drop', '    panel.addEventListener("click", function (e) {');
  const handlers = {};
  const state = {
    show: {}, lang: 'zh',
    barOrder: ['speed','turn','win','today','proj','tools','sub'],
    barPriority: {speed:'high',turn:'high',win:'normal',today:'normal',proj:'normal',tools:'low',sub:'low'},
  };
  let persisted = 0, renders = 0;
  const context = {
    panel: {
      addEventListener: (t, fn) => { (handlers[t] = handlers[t] || []).push(fn); },
      querySelector: () => null,   // refreshLayoutEditor 无卡可换：直接返回
      querySelectorAll: () => [],
    },
    state,
    persistBarOrder: () => { persisted++; },
    renderAll: () => { renders++; },
    ariaLiveState: { textContent: '' },
    L: (zh) => zh,
    ZU_BAR_TITLES: { sub: ['子代理', 'Sub-agents'] },
    document: { createElement: () => ({ set innerHTML(v) {}, firstElementChild: null, classList: { contains: () => false } }) },
  };
  vm.runInNewContext(dragSource, context);
  assert.ok(handlers.dragstart && handlers.drop && handlers.dragend, 'drag listeners registered');
  const rowFor = key => ({ dataset: { zuLayoutKey: key }, classList: { add() {}, remove() {} }, contains: () => false });
  handlers.dragstart[0]({ target: { closest(sel) { return sel === '.zu-layout-row' ? rowFor('sub') : null; } }, dataTransfer: { setData() {} } });
  const dropOnto = key => handlers.drop[0]({
    target: { closest(sel) { return sel === '.zu-layout-row' ? rowFor(key) : null; } },
    preventDefault() {},
  });
  dropOnto('turn');   // 末位 sub 拖到第 1 位（from=6, to=1）；sysmon 缺项经归一化补尾；issue 982：quota 同款补在 sysmon 之后
  assert.equal(state.barOrder.join('|'), 'speed|sub|turn|win|today|proj|tools|sysmon|quota', '跨 realm 数组断言用 join');
  assert.equal(persisted, 1);
  assert.equal(renders, 1);
  handlers.dragstart[0]({ target: { closest(sel) { return sel === '.zu-layout-row' ? rowFor('sub') : null; } }, dataTransfer: { setData() {} } });
  dropOnto('tools');   // 拖回末位（from=1, to=6：向下滑动的 splice 数学）
  assert.equal(state.barOrder.join('|'), 'speed|turn|win|today|proj|tools|sub|sysmon|quota');
  handlers.drop[0]({ target: { closest: () => null } });   // 无行：忽略不崩
  assert.equal(persisted, 2);
  handlers.dragend[0]({});
});
test('compiled renderer keeps the fold/menu/layout contract tokens', () => {
  for (const token of ['data-zu-layout-key', 'dragstart', 'zuBarSortItems', 'zuBarFoldOrder',
    'function syncBarOverflow()', 'zu-more-option', 'data-zu-folded', 'foldPrioritySig',
    'FOLD_HYS', 'moreEntriesRefresh', 'data-zu-endlead', 'foldTrigger'])
    assert.ok(source.includes(token), token);
  /* v352 折叠触发器必须双向：折叠态 slack≥FOLD_HYS 也要触发重算（单向溢出探针会让
   * 「已折叠且刚好装下」的折叠集在宽度跳变时永久冻结，pill 夹具实证） */
  assert.ok(source.includes('foldedKeys ? ovNow <= 1 - FOLD_HYS : ovNow > 1'), 'bidirectional fold trigger');
  /* speed 固定保护：折叠序纯函数把 speed/system 排最后候选（rank -1，非豁免）；设置页 speed 行用固定徽标替代开关 */
  assert.ok(source.includes('key === "system" || key === "speed"'), 'speed/system fold last');
  assert.ok(source.includes('zu-layout-fixed'), 'speed fixed badge');
  /* v359 结构锁：Grid 五区 + for/id 显式关联 + 容器查询降级；Grid 模板与子项坐标
   * 显式锁 token（变异实证：只锁类名时改列数/坐标全绿） */
  for (const token of ['zu-layout-info', 'zu-layout-vis', 'zu-layout-actions',
    'for="zu-show-', 'id="zu-show-', 'container-name:zu-layout', '@container zu-layout (max-width:440px)',
    'M12 19V5',
    'grid-template-columns:10px minmax(0,1fr) auto auto auto',
    'grid-column:1;grid-row:1', 'grid-column:2;grid-row:1', 'grid-column:3;grid-row:1',
    'grid-column:4;grid-row:1', 'grid-column:5;grid-row:1',
    'grid-row:1/3', 'grid-column:2;grid-row:2', 'grid-column:3/6;grid-row:2'])
    assert.ok(source.includes(token), token);
  /* v359 级联锁：排序卡规则必须带 .zu-settings 前缀（通用 .zu-settings label 后置同分
   * 压制曾把 .zu-layout-ico 拉成 129-167px——不允许裸单类形态回潮）。实现=穷举规则头
   * （每个 { 回溯选择器段至 {};"'` 换行边界），头含 .zu-layout- 时按逗号分段逐段核
   * 前缀——复合头（:has()/后代/属性选择器/伪元素/头中注释）全覆盖，JS 字符串经引号
   * 边界天然隔离；先跑正反自证桩——原 lookbehind 正则 `\\.` 双重转义恒真（匹配字面
   * 反斜杠），对本锁要防的前缀剥除变异全绿，教训：断言必须先证明它能红。 */
  function bareLayoutRules(text) {
    const out = [];
    for (const m of text.matchAll(/\{/g)) {
      let start = m.index;
      while (start > 0 && !'{};"\'`\n'.includes(text[start - 1])) start--;
      const head = text.slice(start, m.index);
      if (!head.includes('.zu-layout-')) continue;
      for (const sel of head.split(',')) {
        if (sel.includes('.zu-layout-') && !sel.includes('.zu-settings')) out.push(sel.trim());
      }
    }
    return out;
  }
  assert.deepEqual(bareLayoutRules('.zu-settings .zu-layout-row{a:b}'), [],
    'cascade lock self-check: prefixed form passes');
  assert.deepEqual(bareLayoutRules('.x{a:b}.zu-layout-row{a:b}.y{c:d}'), ['.zu-layout-row'],
    'cascade lock self-check: bare rule-head caught');
  assert.deepEqual(bareLayoutRules('.zu-settings .a,.zu-layout-row{a:b}'), ['.zu-layout-row'],
    'cascade lock self-check: bare comma piece caught');
  assert.deepEqual(bareLayoutRules('.zu-settings .zu-layout-vis,.zu-settings .zu-layout-fixed{a:b}'), [],
    'cascade lock self-check: prefixed comma list passes');
  assert.deepEqual(bareLayoutRules(source), [], 'layout card rules are .zu-settings prefixed');
  assert.ok(!source.includes('__zuMoreTipKey'), 'dead more-tip marker removed');
  /* v352 分层定案：窄宽三档（shrink 状态机）保留为前层，折叠仅在 shrink===2 仍溢出时接管 */
  assert.ok(source.includes('state.theme !== "default" || shrink !== 2'), 'fold gate on narrow tier');
  assert.ok(source.includes('foldDirty = true;   // 档位切换即重算折叠'), 'shrink tier change bumps foldDirty');
  /* 排序卡排序变更置位（specs 门控清单「排序变更置位」）：锁 09 分片 applyLayoutOrder
   * 的防御置位行——变异实证删行全绿（render 路径 didRebuild 近似兜底），规格与测试网脱节 */
  assert.ok(source.includes('foldDirty = true;   // v359'), 'layout order change bumps foldDirty');
  assert.ok(source.includes('syncBarOverflow();'), 'track calls fold after narrow block');
});
test('v357 windows-compat fixes keep fold-probe isolation, endlead naming and clock guards', () => {
  /* 探针必须剥折叠态再量自然宽：克隆里的 data-zu-folded 命中 display:none 规则把
   * fullWidth 量缩，shrink 档据此误判「完整宽装得下」→ 反复展/折叠震荡 */
  assert.ok(source.includes('probeMain.querySelectorAll("[data-zu-folded]")'), 'probe strips folded state');
  /* 居右 endlead 属性名：dataset 驼峰 zuEndLead 生成 data-zu-end-lead，与 CSS/清理的
   * data-zu-endlead 永不匹配（居右+首格折叠时剩余格被摊满整条不右聚拢） */
  assert.ok(source.includes('dataset.zuEndlead'), 'endlead dataset key matches CSS');
  assert.ok(!source.includes('dataset.zuEndLead'), 'no camelCase endlead residue');
  /* 跳拍门时钟回拨守卫：负差值视为到期（NTP 步进/改时后对账不冻结到墙钟追回） */
  assert.ok(source.includes('nowMs - heavyRunAt >= 0'), 'heavy clock-rollback guard');
  assert.ok(source.includes('nowMs - coordRunAt >= 0'), 'coordinator clock-rollback guard');
  /* 子代理浮层模型名 fit 宽度门控（浮层打开期间不逐帧强制布局）：锁条件行而非簿记
   * 残留——只留 buildSubPop 里的 =0 赋值、拆掉门控判断时旧 token 会假绿（变异实证） */
  assert.ok(source.includes('subPanel.__zuModelFitWidth !== window.innerWidth'), 'subPop fit width gate');
  assert.ok(source.includes('subPanel.__zuModelFitWidth = 0'), 'subPop fit gate reset on rebuild');
  /* 增强历史搜索框 IME 保持（组合期间不整面板重建） */
  assert.ok(source.includes('ehFullSearchHold'), 'history search IME hold');
  /* 速度卡模型表旧 Chromium 滚动条回退（scrollbar-width 需 Chromium 121+） */
  assert.ok(source.includes('.zu-turn-models::-webkit-scrollbar'), 'webkit scrollbar fallback');
});
