'use strict';
/* 「查看全部」历史面板外壳走树同步（zuHtmlSync）后的真实浏览器表单语义（DOM 性能批，DOM-09 历史）：
   增强历史外壳的标记形态（搜索框带 value 属性、四个带 selected 的下拉、可滚动的表格）在隔离无头 Chrome 里
   连续同步三种状态，核实规则 35 原语对表单的约束——
   ① 下拉的选中项跟着 selected 属性走：选到某项、再全部摘掉时回到第一项（浏览器 ask-for-a-reset）；
   ② 搜索框已输入的值不被标记里的 value 属性改写（dirty value 标志），焦点与选区原地保留；
   ③ 搜索框 / 下拉 / 滚动容器跨同步不换节点；行集合随标记增删；
   ④ 中文输入法组合进行中发生重建：树同步下组合、焦点与上屏不受影响（对照组整写会打断组合、丢掉上屏的字）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skipReason, startBrowser } = require('./helpers/pill-theme-fixture.cjs');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

const HELPERS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
/* 与真实外壳同形的标记生成器：query＝搜索框 value 属性；provider／model＝选中的供应商 / 模型（空串＝「全部」首项写 selected）；rows＝行数。
   标记里的 selected 始终镜像筛选状态——真实面板每次用户改下拉都会经 onchange 写回状态再重建，不存在「选中了却没进状态」的轮次 */
const SHELL = `(query, provider, model, nRows) => '<div class="zu-eh-full-head"><span class="zu-eh-total">共 ' + nRows + ' 条</span></div>' +
  '<div class="zu-eh-full-filter"><input class="zu-eh-search" type="search" value="' + query + '">' +
  '<select class="zu-eh-filter zu-eh-f-prov" data-f="provider"><option value=""' + (provider === '' ? ' selected' : '') + '>全部供应商</option><option value="a"' + (provider === 'a' ? ' selected' : '') + '>A</option><option value="b"' + (provider === 'b' ? ' selected' : '') + '>B</option></select>' +
  '<select class="zu-eh-filter zu-eh-f-model" data-f="model"><option value=""' + (model === '' ? ' selected' : '') + '>全部模型</option>' + (provider === 'a' ? '<option value="m1"' + (model === 'm1' ? ' selected' : '') + '>M1</option>' : '<option value="m1"' + (model === 'm1' ? ' selected' : '') + '>M1</option><option value="m2"' + (model === 'm2' ? ' selected' : '') + '>M2</option>') + '</select></div>' +
  '<div class="zu-eh-table-wrap"><table class="zu-eh-table"><tbody>' + Array.from({ length: nRows }, (_, i) => '<tr class="zu-eh-row" data-id="r' + i + '"><td>orig-' + i + '</td></tr>').join('') + '</tbody></table></div>'`;

test('history shell via zuHtmlSync in a real browser: select follows its selected attributes, a typed search value is never clobbered, nodes persist', { skip: skipReason, timeout: 120000 }, async (t) => {
  const b = await startBrowser(t);
  await b.evaluate(HELPERS + '\nwindow.__shell = ' + SHELL + ';\ntrue');
  const r = await b.evaluate(`(() => {
    const panel = document.createElement('div'); panel.className = 'tip zusage-enhance-full';
    panel.innerHTML = window.__shell('', '', '', 5); document.body.appendChild(panel);
    const out = {};
    const input0 = panel.querySelector('.zu-eh-search'), prov0 = panel.querySelector('.zu-eh-f-prov'), model0 = panel.querySelector('.zu-eh-f-model'), wrap0 = panel.querySelector('.zu-eh-table-wrap');
    out.initial = { prov: prov0.value, provSelected: [...prov0.options].map((o) => o.selected), models: model0.options.length, rows: panel.querySelectorAll('.zu-eh-row').length };
    // ① 选到供应商 A：selected 属性迁到 A，模型选项联动只剩一个，行集合变 2
    zuHtmlSync(panel, window.__shell('', 'a', '', 2));
    out.afterA = { sameInput: panel.querySelector('.zu-eh-search') === input0, sameProv: panel.querySelector('.zu-eh-f-prov') === prov0, sameModel: panel.querySelector('.zu-eh-f-model') === model0, sameWrap: panel.querySelector('.zu-eh-table-wrap') === wrap0,
      prov: prov0.value, provSelected: [...prov0.options].map((o) => o.selected), models: model0.options.length, model: model0.value, rows: panel.querySelectorAll('.zu-eh-row').length, total: panel.querySelector('.zu-eh-total').textContent };
    // 用户把模型选到 M1（经 onchange 进状态、重建后 M1 带 selected），再把供应商切回「全部」：状态里模型已清空 → 两个下拉都回到第一项
    zuHtmlSync(panel, window.__shell('', 'a', 'm1', 2));
    out.pickedM1 = { model: model0.value, modelSelected: [...model0.options].map((o) => o.selected) };
    zuHtmlSync(panel, window.__shell('', '', '', 5));
    out.afterAll = { prov: prov0.value, provSelected: [...prov0.options].map((o) => o.selected), models: model0.options.length, model: model0.value, modelSelected: [...model0.options].map((o) => o.selected), rows: panel.querySelectorAll('.zu-eh-row').length };
    // ② 搜索框已有输入（脏值）与选区：标记里的 value 属性还是旧查询词，同步后值与选区都不得被改写
    input0.value = 'abcd'; input0.focus(); input0.setSelectionRange(1, 3);
    zuHtmlSync(panel, window.__shell('ab', '', '', 5));
    out.typed = { value: input0.value, attr: input0.getAttribute('value'), sel: [input0.selectionStart, input0.selectionEnd], focused: document.activeElement === input0, sameInput: panel.querySelector('.zu-eh-search') === input0 };
    // 查询词追上输入值后：value 属性对齐，输入值不变
    zuHtmlSync(panel, window.__shell('abcd', '', '', 1));
    out.caughtUp = { value: input0.value, attr: input0.getAttribute('value'), sel: [input0.selectionStart, input0.selectionEnd], focused: document.activeElement === input0, rows: panel.querySelectorAll('.zu-eh-row').length };
    out.writes = panel.__zuHtmlSync ? 'cached' : 'none';
    panel.remove();
    return out; })()`);
  assert.deepEqual(r.initial, { prov: '', provSelected: [true, false, false], models: 3, rows: 5 }, '初始：「全部」首项显式 selected');
  assert.deepEqual(r.afterA, { sameInput: true, sameProv: true, sameModel: true, sameWrap: true, prov: 'a', provSelected: [false, true, false], models: 2, model: '', rows: 2, total: '共 2 条' }, '选到 A：下拉跟随 selected 属性，模型选项联动，行集合与计数更新，节点不换');
  assert.deepEqual(r.pickedM1, { model: 'm1', modelSelected: [false, true] }, '模型选到 M1：状态驱动，selected 属性在 M1 上');
  assert.deepEqual(r.afterAll, { prov: '', provSelected: [true, false, false], models: 3, model: '', modelSelected: [true, false, false], rows: 5 }, '切回全部：「全部」首项显式 selected、M1 的 selected 摘掉 → 两个下拉都回到第一项（模型筛选状态已清空，界面跟得上）');
  assert.deepEqual(r.typed, { value: 'abcd', attr: 'ab', sel: [1, 3], focused: true, sameInput: true }, '已输入的值、选区、焦点不被标记里的旧 value 属性改写');
  assert.deepEqual(r.caughtUp, { value: 'abcd', attr: 'abcd', sel: [1, 3], focused: true, rows: 1 }, '查询词追上后 value 属性对齐，输入值与选区不动');
});

/* 中文输入法组合：搜索框自己触发的重建有 isComposing 守卫，但在途回包等非搜索触发的重建会落在组合进行中。
   外壳整写会把聚焦中的输入框连同组合一起销毁（实测：失焦、组合文本清空、随后上屏的字丢失）；
   树同步保住节点，组合、焦点与上屏都不受影响。对照组用同一份标记做整写。 */
const MK = `(id) => { const panel = document.createElement('div'); panel.id = id; panel.className = 'tip zusage-enhance-full';
  panel.innerHTML = window.__shell('', '', '', 5); document.body.appendChild(panel);
  const input = panel.querySelector('.zu-eh-search'), comp = { start: 0, end: 0, blur: 0 };
  input.addEventListener('compositionstart', () => comp.start++); input.addEventListener('compositionend', () => comp.end++); input.addEventListener('blur', () => comp.blur++);
  input.focus(); window.__ime = window.__ime || {}; window.__ime[id] = { input, comp }; return document.activeElement === input; }`;
const STATE = `(id) => { const panel = document.getElementById(id), input = panel.querySelector('.zu-eh-search'), st = window.__ime[id];
  return { same: input === st.input, focused: document.activeElement === input, value: input.value, comp: Object.assign({}, st.comp), rows: panel.querySelectorAll('.zu-eh-row').length }; }`;
const REBUILD = { sync: 'zuHtmlSync(panel, window.__shell(\'\', \'\', \'\', 3))', rewrite: 'panel.innerHTML = window.__shell(\'\', \'\', \'\', 3)' };

test('history shell in a real browser: an in-progress IME composition survives a tree-sync rebuild; a whole rewrite cancels it and drops the committed text', { skip: skipReason, timeout: 120000 }, async (t) => {
  const b = await startBrowser(t);
  await b.evaluate(HELPERS + '\nwindow.__shell = ' + SHELL + ';\ntrue');
  const out = {};
  for (const mode of ['sync', 'rewrite']) {
    const id = 'p-' + mode;
    assert.ok(await b.evaluate(`(${MK})(${JSON.stringify(id)})`), '搜索框已聚焦');
    await b.call('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
    out[mode] = { composing: await b.evaluate(`(${STATE})(${JSON.stringify(id)})`) };
    await b.evaluate(`(() => { const panel = document.getElementById(${JSON.stringify(id)}); ${REBUILD[mode]}; return true; })()`);
    out[mode].after = await b.evaluate(`(${STATE})(${JSON.stringify(id)})`);
    await b.call('Input.insertText', { text: '中' });   // 候选词上屏
    out[mode].committed = await b.evaluate(`(${STATE})(${JSON.stringify(id)})`);
  }
  assert.deepEqual(out.sync.composing, { same: true, focused: true, value: 'zhong', comp: { start: 1, end: 0, blur: 0 }, rows: 5 }, '组合进行中：组合文本在输入框里');
  assert.deepEqual(out.sync.after, { same: true, focused: true, value: 'zhong', comp: { start: 1, end: 0, blur: 0 }, rows: 3 }, '树同步重建落在组合期间：节点、焦点、组合文本都在，compositionend 未触发，行集合照常更新');
  assert.deepEqual(out.sync.committed, { same: true, focused: true, value: '中', comp: { start: 1, end: 1, blur: 0 }, rows: 3 }, '候选词正常上屏');
  assert.deepEqual(out.rewrite.after, { same: false, focused: false, value: '', comp: { start: 1, end: 0, blur: 1 }, rows: 3 }, '对照——整写落在组合期间：输入框被换、失焦、组合文本丢失');
  assert.deepEqual(out.rewrite.committed, { same: false, focused: false, value: '', comp: { start: 1, end: 0, blur: 1 }, rows: 3 }, '对照——整写后上屏的字丢失');
});
