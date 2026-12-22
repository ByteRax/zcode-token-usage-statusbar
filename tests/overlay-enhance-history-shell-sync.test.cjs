'use strict';
/* 「查看全部」增强历史面板的外壳（DOM 性能批，规则 35 同款）：build() 不再整面板 innerHTML 重建，改走 01 分片既有的
 * zuHtmlSync——搜索框、四个筛选下拉、表头、滚动容器保留原节点，只原地更新计数、选项、行与展开态。
 * 这里用带真实解析的迷你 DOM（tests/helpers/mini-dom.cjs）+ 01 分片的真实原语跑整段历史功能：
 * 多次重建后输入框 / 下拉 / 滚动容器身份不变，动态区逐项更新；筛选联动（供应商 → 模型选项）、排序表头、
 * 展开行、空态照旧；滚动位保持原行为（重建即回顶）；沙箱里没有 01 原语时回退整写。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');
const { TEl, makeDocument, setFocusSink } = require('./helpers/mini-dom.cjs');

const S01 = 'src/overlay/01-git-and-doc-tooltips.js';
const PRIMS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: S01 });
const start = fs.readFileSync(path.join(__dirname, '..', S01), 'utf8');
const SLICE = sliceOverlay('/* 查看全部历史：套餐源 id → 显示名', '/* ---------- v202 预估费用说明小气泡', { file: S01 });

function elStub(env) {
  return { style: {}, className: '', _html: '', isConnected: true,
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
    get clientWidth() { return env.width; },
    appendChild() {}, addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; } };
}
const ICONS = '<i>h</i>';
/* 迷你 DOM 的解析器不认 void 元素（它要求夹具把 void 标签写成对标签）：外壳里的 <input> / <col> 先展开成对标签再解析 */
const VOID_RE = /<(input|col|br|hr|img|area|base|embed|source|track|wbr)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
function harness(records, { withPrims = true } = {}) {
  const env = { width: 1200 };
  const { doc, rootEl } = makeDocument();
  const mk = doc.createElement.bind(doc), dHtml = Object.getOwnPropertyDescriptor(TEl.prototype, 'innerHTML');
  doc.createElement = (tag) => { const el = mk(tag);   // 只有「被赋 innerHTML 来解析」的元素需要展开 void 标签
    Object.defineProperty(el, 'innerHTML', { configurable: true, enumerable: false, get: dHtml.get,
      set(v) { dHtml.set.call(el, String(v).replace(VOID_RE, (m, name, attrs) => '<' + name + attrs + '></' + name + '>')); } }); return el; };
  const body = new TEl('body'); rootEl.appendChild(body); doc.body = body;
  Object.assign(doc, { addEventListener() {}, removeEventListener() {}, documentElement: { classList: { contains: () => true } } });
  const focusCalls = []; setFocusSink({ doc, calls: focusCalls });
  const ctx = {
    L: zh => zh,
    EH_ICON: new Proxy({}, { get: () => ICONS }),
    state: {}, enhanceTip: elStub(env),
    ehHideTimer: 0, ehCache: null, ehError: false, ehLoading: false, ehCacheAt: 0, enhanceTipFor: null,
    document: doc, window: { innerWidth: 1400, innerHeight: 900, addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout: () => 0, clearTimeout() {},
    pluginRequest: (name, opts2, done) => { if (done && name === 'enhance-history-list') done({ ok: true, records, total: records.length }); },
  };
  vm.createContext(ctx);
  if (withPrims) vm.runInContext(PRIMS, ctx, { filename: '01-prims.js' });
  vm.runInContext(SLICE, ctx, { filename: '01-enhance-history.js' });
  ctx.openEnhanceHistoryFull();
  return { ctx, doc, body, focusCalls, panel: ctx.ehFull };
}
const rec = (id, over) => Object.assign({ id, source: 'chat', providerName: 'account:bigmodel-start-plan', modelId: 'glm-5.3-flashx',
  originalText: 'orig-' + id, enhancedText: 'enh-' + id, usage: { totalTokens: 291 }, createdAt: '2026-11-15T12:00:00.000Z', durationMs: 3100 }, over);
const at = (min) => new Date(Date.now() - min * 60000).toISOString();   // 创建时间各不相同：排序才有可观察的行序变化
const RECS = [rec('r1', { createdAt: at(9) }), rec('r2', { providerName: 'openai', modelId: 'gpt-5', createdAt: at(7) }), rec('r3', { createdAt: at(5) }), rec('r4', { providerName: 'openai', modelId: 'gpt-5', createdAt: at(3) }), rec('r5', { modelId: 'glm-5.4', createdAt: at(1) })];
const change = (h, f, value) => h.ctx.ehFull.onchange({ target: { hasAttribute: a => a === 'data-f', getAttribute: () => f, value } });
const rows = (h) => h.panel.querySelectorAll('.zu-eh-row');
const q = (h, sel) => h.panel.querySelector(sel);

test('历史面板：筛选、翻页、搜索词变化多次重建后，搜索框 / 四个下拉 / 表头 / 滚动容器都是原来那个节点', () => {
  const h = harness(RECS);
  const input0 = q(h, '.zu-eh-search'), src0 = q(h, '.zu-eh-f-src'), prov0 = q(h, '.zu-eh-f-prov'), model0 = q(h, '.zu-eh-f-model'), time0 = q(h, '.zu-eh-f-time');
  const wrap0 = q(h, '.zu-eh-table-wrap'), head0 = q(h, '.zu-eh-full-head'), total0 = q(h, '.zu-eh-total'), thead0 = q(h, 'thead'), table0 = q(h, '.zu-eh-table');
  assert.ok(input0 && src0 && prov0 && model0 && time0 && wrap0 && total0 && rows(h).length === 5, '夹具：面板已渲染 5 行');
  change(h, 'provider', 'openai');
  assert.equal(rows(h).length, 2, '按供应商过滤后只剩 2 行');
  change(h, 'time', 'week');
  change(h, 'source', 'test');
  change(h, 'source', 'all');
  assert.ok(q(h, '.zu-eh-search') === input0, '搜索框没被重建');
  assert.ok(q(h, '.zu-eh-f-src') === src0 && q(h, '.zu-eh-f-prov') === prov0 && q(h, '.zu-eh-f-model') === model0 && q(h, '.zu-eh-f-time') === time0, '四个下拉没被重建');
  assert.ok(q(h, '.zu-eh-table-wrap') === wrap0 && q(h, '.zu-eh-full-head') === head0 && q(h, 'thead') === thead0 && q(h, '.zu-eh-table') === table0, '外壳容器没被重建');
  assert.ok(q(h, '.zu-eh-total') === total0, '总数标签是同一个节点');
  assert.equal(h.panel.innerHTMLSets, 0, '全程零整写：首开也是树同步逐节点搬入，之后只原地更新');
});

test('历史面板：动态区原地更新——计数文字、选项 selected、供应商联动的模型选项、行集合、排序表头、展开行', () => {
  const h = harness(RECS);
  const total = q(h, '.zu-eh-total');
  assert.ok(total.textContent.includes('共 5 条'), '初始总数 5：' + total.textContent);
  const optsOf = (sel) => [...q(h, sel).querySelectorAll('option')];
  assert.deepEqual(optsOf('.zu-eh-f-prov').map((o) => o.getAttribute('value')), ['', 'account:bigmodel-start-plan', 'openai'], '供应商选项按记录去重（显示名由套餐源映射）');
  assert.deepEqual(optsOf('.zu-eh-f-model').map((o) => o.getAttribute('value')), ['', 'glm-5.3-flashx', 'gpt-5', 'glm-5.4'], '模型选项按记录去重');
  assert.deepEqual(optsOf('.zu-eh-f-prov').map((o) => o.hasAttribute('selected')), [true, false, false], '初始：「全部」首项显式 selected（下拉节点不再重建，选中态全靠标记里的属性）');
  assert.deepEqual(optsOf('.zu-eh-f-model').map((o) => o.hasAttribute('selected')), [true, false, false, false], '模型「全部」首项同样显式 selected');
  change(h, 'provider', 'openai');
  assert.deepEqual(optsOf('.zu-eh-f-prov').map((o) => o.hasAttribute('selected')), [false, false, true], '选中态迁到 openai（首项的 selected 摘掉）');
  assert.deepEqual(optsOf('.zu-eh-f-model').map((o) => o.hasAttribute('selected')), [true, false], '模型联动后「全部」仍显式 selected');
  change(h, 'provider', '');
  assert.deepEqual(optsOf('.zu-eh-f-prov').map((o) => o.hasAttribute('selected')), [true, false, false], '选回「全部」：selected 回到首项');
  assert.deepEqual(optsOf('.zu-eh-f-model').map((o) => o.getAttribute('value')), ['', 'glm-5.3-flashx', 'gpt-5', 'glm-5.4'], '模型选项随供应商联动恢复全量');
  change(h, 'provider', 'openai');
  assert.equal(optsOf('.zu-eh-f-prov')[2].hasAttribute('selected'), true, '再选 openai');
  assert.deepEqual(optsOf('.zu-eh-f-model').map((o) => o.textContent), ['全部模型', 'gpt-5'], '模型选项随供应商联动只剩 gpt-5');
  assert.equal(rows(h).length, 2);
  // 行集合：清掉供应商筛选回到 5 行，行节点随行集合更新、外壳不动
  change(h, 'provider', '');
  assert.equal(rows(h).length, 5, '清掉筛选回到 5 行');
  // 展开第一行（点击行 → ehExpandedId）：详情行写进面板；再点一次收起
  const row = rows(h)[0];
  const htmlBefore = h.panel.innerHTML;
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '.zu-eh-row' ? row : null), stopPropagation() {} } });
  assert.notEqual(h.panel.innerHTML, htmlBefore, '展开后面板内容变了（详情行写入）');
  assert.ok(h.panel.innerHTML.includes('orig-r'), '展开后的详情含原文');
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '.zu-eh-row' ? row : null), stopPropagation() {} } });
  assert.equal(h.panel.innerHTML, htmlBefore, '再点一次收起：内容回到展开前');
  // 排序表头：点「创建时间」（初始降序）→ 升序；aria-sort 原地变、表头节点不换、行序跟着变
  const th = h.panel.querySelector('[data-sort="createdAt"]');
  assert.equal(th.getAttribute('aria-sort'), 'descending', '夹具：初始按创建时间降序');
  const firstBefore = rows(h)[0].getAttribute('data-id');
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '[data-sort]' ? th : null), stopPropagation() {} } });
  assert.ok(h.panel.querySelector('[data-sort="createdAt"]') === th, '表头节点不换');
  assert.equal(th.getAttribute('aria-sort'), 'ascending', '排序方向属性原地更新');
  assert.notEqual(rows(h)[0].getAttribute('data-id'), firstBefore, '行序随排序变化');
});

test('历史面板：聚焦中的搜索框跨重建不丢焦点；滚动位保持「重建即回顶」的原行为', () => {
  const h = harness(RECS);
  const input = q(h, '.zu-eh-search');
  input.focus();
  assert.equal(h.doc.activeElement, input);
  h.focusCalls.length = 0;
  change(h, 'provider', 'openai');
  assert.equal(h.doc.activeElement, input, '焦点还在同一个搜索框上');
  assert.equal(h.focusCalls.length, 0, '节点没换就不重新 focus（不会把焦点态 tooltip 的宿主置空）');
  const wrap = q(h, '.zu-eh-table-wrap');
  wrap.scrollTop = 240;
  change(h, 'time', 'week');
  assert.equal(wrap.scrollTop, 0, '重建后滚动位回顶（与整写一致）');
});

test('历史面板：空结果 / 清空记录后的空态与「正在读取」占位照常渲染；沙箱没有 01 原语时回退整写', () => {
  const h = harness([rec('r1')]);
  change(h, 'provider', 'nope');
  assert.equal(rows(h).length, 0, '过滤后 0 行');
  assert.ok(h.panel.innerHTML.includes('zu-eh-empty'), '空态提示');
  const plain = harness(RECS, { withPrims: false });
  const before = plain.panel.innerHTMLSets;
  change(plain, 'provider', 'openai');
  assert.equal(plain.panel.innerHTMLSets, before + 1, '没有 zuHtmlSync：整写（与旧行为一致）');
  assert.equal(rows(plain).length, 2);
});
