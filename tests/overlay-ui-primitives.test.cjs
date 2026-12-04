'use strict';
/* 00-ui-b-primitives 行式 tooltip 原语：零副作用、输出形态、迁移前后逐字节黄金、调用点迁移锁
 * （specs/ui-design-system.md §11.1，Phase 2 W1b）。直接读分片源码并单独载入 vm；不依赖
 * overlay.js 产物（集成拼接前产物尚未包含本分片，build_overlay.py --check 预期失败属正常）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, sliceOverlay, SRC_DIR, unwrapTokens } = require('./helpers/overlay-extract.cjs');

const PRIM_SHARD = '00-ui-b-primitives.js';
const S01 = 'src/overlay/01-git-and-doc-tooltips.js';
const S07 = 'src/overlay/07-instance-render-and-tips.js';
const S08 = 'src/overlay/08-instance-bridge-and-subrate.js';
const S11 = 'src/overlay/11-instance-toolbar-chips.js';
/* readOverlayPart 收裸文件名（拼 SRC_DIR）；sliceOverlay 的 file 选项收相对 ROOT 路径。 */
const S01_NAME = '01-git-and-doc-tooltips.js';
const S07_NAME = '07-instance-render-and-tips.js';
const S08_NAME = '08-instance-bridge-and-subrate.js';
const S11_NAME = '11-instance-toolbar-chips.js';
const GUARDED_ENV_KEYS = ['document', 'window', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'clearTimeout', 'fetch'];
const EXPECTED_GLOBALS = ['zuRtRow', 'zuRtCss', 'zuQuotaSegHtml'].sort();

function primPath(name) { return path.join(SRC_DIR, name); }
function loadPrim() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(primPath(PRIM_SHARD), 'utf8'), sandbox, { filename: PRIM_SHARD });
  return sandbox;
}
const P = loadPrim();

/* 迁移前黄金（W1b 开工时用切片对原实现捕获，写死锁定；捕获法与用例见分片头注释）。 */
const GOLD_ROWS = [
  { args: ['标签', '<i>v</i>'], out: '<div class="rt-row"><b>标签</b><span><i>v</i></span></div>' },
  { args: ['a"b', ''], out: '<div class="rt-row"><b>a"b</b><span></span></div>' },
  { args: ['k', 'v<w>'], out: '<div class="rt-row"><b>k</b><span>v<w></span></div>' },
];
const GOLD_DENSE_QUOTA = '.zusage-quota-tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}' +
  '.zusage-quota-tip .rt-row b{flex:0 0 86px;min-width:0;color:var(--color-tooltip-tag-foreground,#a6a6a6);font-weight:500}' +
  '.zusage-quota-tip .rt-row span{min-width:0;color:var(--color-tooltip-foreground,#fafafa);overflow-wrap:anywhere}';
const GOLD_DENSE_SUB = '.zusage-subrate-tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}' +
  '.zusage-subrate-tip .rt-row b{flex:0 0 86px;min-width:0;color:var(--color-tooltip-tag-foreground,#a6a6a6);font-weight:500}' +
  '.zusage-subrate-tip .rt-row span{min-width:0;color:var(--color-tooltip-foreground,#fafafa);overflow-wrap:anywhere}';
const GOLD_RATE = '.zusage-rate-tip .rt-row{display:flex;gap:10px;margin:3px 0}' +
  '.zusage-rate-tip .rt-row b{flex:0 0 auto;min-width:78px;color:var(--color-tooltip-foreground,#fafafa);font-weight:600}' +
  '.zusage-rate-tip .rt-row span{color:var(--color-tooltip-tag-foreground,#a6a6a6)}';
/* segHtml（11:612-616 原实现）输出：label 已转义、pct 为取整后显示值、bandCls 为完整档位类。 */
const GOLD_SEGS = [
  { args: ['5时', 26, 'zu-qb-calm'], out: '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">5时</span> 26%</span>' },
  { args: ['7天', 0, 'zu-qb-calm'], out: '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">7天</span> 0%</span>' },
  { args: ['half', 1, 'zu-qb-calm'], out: '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">half</span> 1%</span>' },
  { args: ['full', 100, 'zu-qb-exc'], out: '<span class="zu-qseg zu-qb-exc"><span class="zu-qlabel">full</span> 100%</span>' },
  { args: ['over', 106, 'zu-qb-exc'], out: '<span class="zu-qseg zu-qb-exc"><span class="zu-qlabel">over</span> 106%</span>' },
  { args: ['&lt;b&gt;&quot;x&quot;&amp;&lt;/b&gt;', 64, 'zu-qb-mid'], out: '<span class="zu-qseg zu-qb-mid"><span class="zu-qlabel">&lt;b&gt;&quot;x&quot;&amp;&lt;/b&gt;</span> 64%</span>' },
  { args: ['', 90, ''], out: '<span class="zu-qseg "><span class="zu-qlabel"></span> 90%</span>' },
  { args: ['月', 33, 'zu-qb-calm'], out: '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">月</span> 33%</span>' },
  { args: ['Plan', 13, 'zu-qb-calm'], out: '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">Plan</span> 13%</span>' },
];

test('分片零副作用：无 DOM 桩的 vm 里整份求值不抛错、不碰环境、不挂额外全局', () => {
  const sandbox = {};
  const touched = [];
  for (const name of GUARDED_ENV_KEYS) {
    Object.defineProperty(sandbox, name, {
      configurable: true,
      get() { touched.push(name); throw new Error('shard touched ' + name); },
    });
  }
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(primPath(PRIM_SHARD), 'utf8'), sandbox, { filename: PRIM_SHARD });
  assert.deepEqual(touched, []);
  const added = Object.keys(sandbox).filter((k) => GUARDED_ENV_KEYS.indexOf(k) < 0).sort();
  assert.deepEqual(added, EXPECTED_GLOBALS);
});

test('zuRtRow：输出形态与迁移前黄金逐字节一致；cls 空/非空两态', () => {
  assert.equal(P.zuRtRow('A', 'B'), '<div class="rt-row"><b>A</b><span>B</span></div>');
  assert.equal(P.zuRtRow('A', 'B', undefined), '<div class="rt-row"><b>A</b><span>B</span></div>');
  assert.equal(P.zuRtRow('A', 'B', ''), '<div class="rt-row"><b>A</b><span>B</span></div>');
  assert.equal(P.zuRtRow('A', 'B', 'zu-x'), '<div class="rt-row zu-x"><b>A</b><span>B</span></div>');
  for (const g of GOLD_ROWS) assert.equal(P.zuRtRow(g.args[0], g.args[1]), g.out);
});

test('zuRtRow：收已转义 HTML——输入带 < 与 " 时原样输出、不做转义', () => {
  assert.equal(P.zuRtRow('<a"b', 'c<d"e'), '<div class="rt-row"><b><a"b</b><span>c<d"e</span></div>');
});

test('zuRtCss：dense=true（额度/子代理变体）与迁移前两处内联 CSS 逐字节一致', () => {
  /* v516 起原语的宿主颜色引用包了一层语义 Token（specs/ui-design-system.md）：剥掉包装后与迁移前黄金比较 */
  assert.equal(unwrapTokens(P.zuRtCss('.zusage-quota-tip', true)), GOLD_DENSE_QUOTA);
  assert.equal(unwrapTokens(P.zuRtCss('.zusage-subrate-tip', true)), GOLD_DENSE_SUB);
});

test('zuRtCss：dense=false（rate 变体）与 01 rateTipHTML 现有 CSS 文本逐字节一致（rate 本期不迁）', () => {
  /* v516 起原语与调用点的宿主颜色引用都包了一层语义 Token（specs/ui-design-system.md）：两侧都剥掉包装后与迁移前黄金比较 */
  assert.equal(unwrapTokens(P.zuRtCss('.zusage-rate-tip', false)), GOLD_RATE);
  const slice = sliceOverlay('function rateTipHTML() {', 'function showRateTip', { file: S01 });
  const html = vm.runInNewContext('(function(){function L(zh, en){return zh;}\n' + slice + '\nreturn rateTipHTML();})()');
  assert.ok(unwrapTokens(html).indexOf(GOLD_RATE) >= 0, 'rateTipHTML 输出包含 rate 变体 CSS 原文');
});

test('zuQuotaSegHtml：与迁移前 segHtml 对 9 组输入逐字节一致（含 0/0.5/100/>100/特殊字符/空 bandCls）', () => {
  for (const g of GOLD_SEGS) assert.equal(P.zuQuotaSegHtml(g.args[0], g.args[1], g.args[2]), g.out);
});

test('调用点迁移锁：01 quotaTipHTML 走原语，旧内联行/CSS 不存在', () => {
  const slice = sliceOverlay('function quotaTipHTML(d, el) {', '.qt-note{', { file: S01 });
  assert.match(slice, /var row = function \(label, text\) \{ return zuRtRow\(label, text\); \};/);
  assert.match(slice, /zuRtCss\("\.zusage-quota-tip", true\)/);
  assert.doesNotMatch(slice, /return '<div class="rt-row"><b>' \+ label/);
  assert.doesNotMatch(slice, /\.zusage-quota-tip \.rt-row\{display:flex/);
});

test('调用点迁移锁：08 subRowTipHTML 的 CSS 段走原语，行构造仍走 07 的 ttRow', () => {
  const slice = sliceOverlay('function subRowTipHTML(t) {', 'function wfRunTipHTML(t) {', { file: S08 });
  assert.match(slice, /zuRtCss\("\.zusage-subrate-tip", true\)/);
  assert.doesNotMatch(slice, /\.zusage-subrate-tip \.rt-row\{display:flex/);
  assert.match(slice, /out \+= ttRow\(/, '行构造不经本分片（audit §3 ①(c)：ttRow 留 07 原位）');
  assert.match(readOverlayPart(S07_NAME), /function ttRow\(k, v\)/, 'ttRow 定义留在 07（overlay-subagent-row 切片锚点依赖）');
});

test('调用点迁移锁：11 quotaCandidates.segHtml 走原语，旧内联拼接不存在', () => {
  const slice = sliceOverlay('function quotaCandidates(mode, lang, remain, bands, bandOfFn) {', 'var fullSegs =', { file: S11 });
  assert.match(slice, /zuQuotaSegHtml\(esc\(label\), shownPct\(seg\.pct\), bandOfFn\(bands, seg\.pct\)\)/);
  assert.doesNotMatch(slice, /'<span class="zu-qseg '/);
});

test('四个分片源码语法可解析（node --check 同级校验：编译不执行）', () => {
  for (const name of [PRIM_SHARD, S01_NAME, S07_NAME, S08_NAME, S11_NAME]) {
    const src = name === PRIM_SHARD ? fs.readFileSync(primPath(name), 'utf8') : readOverlayPart(name);
    assert.doesNotThrow(() => new Function(src), '语法解析失败: ' + name);
  }
});
