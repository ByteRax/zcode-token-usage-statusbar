'use strict';
/* 扩展视图页（extension-view-context / extension-view-insights / extension-view-perf）ZU 设计 Token 别名契约
 * 。静态解析页面 <style> 里的 --zu-ui-c-* 别名，
 * 并从 <script> 切出格式化函数核对审计黄金样本（run uigoal-20261130-a7f3 表 1/表 2/表 5）。 */
process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, ROOT } = require('./helpers/overlay-extract.cjs');

const PAGES = {
  context: 'plugins/zcode-token-usage-statusbar/extension-view-context.js',
  insights: 'plugins/zcode-token-usage-statusbar/extension-view-insights.js',
  perf: 'plugins/zcode-token-usage-statusbar/extension-view-perf.js',
  perfOverview: 'plugins/zcode-token-usage-statusbar/extension-view-perf-overview.js',
  perfModels: 'plugins/zcode-token-usage-statusbar/extension-view-perf-models.js'
};
function pageSrc(name) { return fs.readFileSync(path.join(ROOT, PAGES[name]), 'utf8'); }

function loadTokenKeys() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), sandbox, { filename: '00-ui-a-tokens-and-icons.js' });
  return Object.keys(sandbox.ZU_TOKENS.color);
}
const TOKEN_KEYS = loadTokenKeys();
const COMMON_FIVE = ['c-bg', 'c-surface', 'c-text', 'c-text-subtle', 'c-border'];

function tokenDefs(src) {
  /* 定义行形如 "--zu-ui-c-bg: var(--bg);"；返回 [{ name, value }]（去重，保序）。 */
  const out = [];
  const seen = new Set();
  const re = /--zu-ui-(c-[a-z0-9-]+)\s*:\s*([^;}]+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ name: m[1], value: m[2].trim() });
  }
  return out;
}

test('扩展视图页：--zu-ui-c-* 名字都在 ZU_TOKENS.color 键集合内', () => {
  for (const page of Object.keys(PAGES)) {
    for (const def of tokenDefs(pageSrc(page))) {
      assert.ok(TOKEN_KEYS.indexOf(def.name) >= 0, page + ' 的 --zu-ui-' + def.name + ' 不在注册表');
    }
  }
});

test('扩展视图页：公共五项别名定义文本一致；context 另有 success/warning/danger', () => {
  const common = {};
  for (const page of Object.keys(PAGES)) {
    const defs = tokenDefs(pageSrc(page));
    const byName = new Map(defs.map((d) => [d.name, d.value]));
    common[page] = COMMON_FIVE.map((k) => k + ':' + byName.get(k)).join(';');
    if (page === 'context') {
      for (const extra of ['success', 'warning', 'danger']) {
        assert.ok(byName.has('c-' + extra), 'context 缺 --zu-ui-c-' + extra);
      }
    }
    if (page === 'insights') {
      for (const no of ['success', 'warning', 'danger']) {
        assert.ok(![...byName.keys()].includes('c-' + no), 'insights 不应有 --zu-ui-c-' + no);
      }
    }
  }
  assert.equal(common.context, common.insights, '两页公共五项定义不一致');
  assert.ok(common.context.includes('bg:var(--bg)') || common.context.includes('bg: var(--bg)'));
});

test('扩展视图页：每个别名的值都是 var(--页面既有变量)，且该变量确有定义', () => {
  for (const page of Object.keys(PAGES)) {
    const src = pageSrc(page);
    for (const def of tokenDefs(src)) {
      const m = def.value.match(/^var\(--([a-z0-9-]+)\)$/);
      assert.ok(m, page + ' --zu-ui-c-' + def.name + ' 值应为纯 var(--x) 引用，实际: ' + def.value);
      const ref = m[1];
      const defRe = new RegExp('(?<![a-z0-9-])--' + ref + '\\s*:');
      assert.ok(defRe.test(src), page + ' 被引用的 --' + ref + ' 未在页面定义');
      assert.ok(!/^accent$/.test(ref), '禁止映射 --accent（语义冲突）');
    }
  }
});

/* 从 <script> 切出 esc/fmtCompact/fmtCost/pctOf 一段求值（页面脚本无顶层副作用区段）。 */
function evalPageFns(page) {
  const src = pageSrc(page);
  const start = src.indexOf('      function esc(s) {');
  assert.ok(start >= 0, page + ' 未找到 esc 锚点');
  const endMark = '      function pctOf(a, b) { return b > 0 ? (a / b * 100).toFixed(1) + "%" : "—"; }';
  const end = src.indexOf(endMark, start);
  assert.ok(end > start, page + ' 未找到 pctOf 锚点');
  const slice = src.slice(start, end + endMark.length);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(slice, sandbox, { filename: PAGES[page] + '#fns' });
  return sandbox;
}
const CTX = evalPageFns('context');
const INS = evalPageFns('insights');

/* 审计表 1 扩展列原值（guard 后的最终呈现，null/NaN/Infinity/"abc" → "-"）。 */
const COMPACT_ZH = [
  [0, '0'], [1, '1'], [0.5, '1'], [0.999, '1'], [9.99, '10'], [999.5, '1000'],
  [10000, '1.00万'], [12345, '1.23万'], [99999, '10.00万'], [123456, '12.35万'],
  [999499, '99.95万'], [1000000, '100.00万'], [1234567, '123.46万'], [1e8, '1.00亿'],
  [1.23e8, '1.23亿'], [1e12, '10000.00亿'], [1e21, '10000000000000.00亿'],
  [-1, '-1'], [-12345, '-12345'], [null, '-'], [undefined, '-'], [NaN, '-'],
  [Infinity, '-'], [-Infinity, '-'], ['abc', '-'], ['1234', '-']
];
const COMPACT_EN = [
  [0, '0'], [1, '1'], [999.5, '1000'], [1000, '1.0K'], [1024, '1.0K'], [9999, '10.0K'],
  [10000, '10.0K'], [12345, '12.3K'], [1000000, '1.00M'], [1234567, '1.23M'],
  [1e12, '1000000.00M'], [1e15, '1000000000.00M'], [Infinity, '-'], [null, '-']
];

test('扩展两页 fmtCompact：审计表 1 zh/en 样本逐字节，两页输出一致', () => {
  for (const [n, want] of COMPACT_ZH) {
    assert.equal(INS.fmtCompact(n, true), want, 'ins zh ' + String(n));
    assert.equal(CTX.fmtCompact(n, true), want, 'ctx zh ' + String(n));
  }
  for (const [n, want] of COMPACT_EN) {
    assert.equal(INS.fmtCompact(n, false), want, 'ins en ' + String(n));
    assert.equal(CTX.fmtCompact(n, false), want, 'ctx en ' + String(n));
  }
});

test('扩展两页 pctOf/esc 同码（审计表 5）；fmtCost 双精度形态逐字节（表 2）', () => {
  for (const [a, b, want] of [[1, 3, '33.3%'], [0, 0, '—'], [5, 0, '—'], [2, 8, '25.0%'], [null, 10, '0.0%']]) {
    assert.equal(INS.pctOf(a, b), want);
    assert.equal(CTX.pctOf(a, b), want);
  }
  const raw = 'He said "hi" & <b>粗</b> > 真的';
  const escWant = 'He said &quot;hi&quot; &amp; &lt;b&gt;粗&lt;/b&gt; &gt; 真的';
  assert.equal(INS.esc(raw), escWant);
  assert.equal(CTX.esc(raw), escWant);
  /* insights 2dp / context 4dp（审计差异 5，双形态并存） */
  assert.equal(INS.fmtCost(1, 7.25), '¥7.25');
  assert.equal(INS.fmtCost(0.001, 7.25), '¥0.01');
  assert.equal(INS.fmtCost(0.001, 0), '$0.00');
  assert.equal(INS.fmtCost(999.995, 7.25), '¥7249.96');
  assert.equal(INS.fmtCost(null, 7.25), '-');
  assert.equal(CTX.fmtCost(0.001, 7.25), '¥0.0073');
  assert.equal(CTX.fmtCost(0.001, 0), '$0.0010');
  assert.equal(CTX.fmtCost(1, 7.25), '¥7.2500');
  assert.equal(CTX.fmtCost(1234.5678, 7.25), '¥8950.6166');
  assert.equal(CTX.fmtCost(null, 0), '-');
});
