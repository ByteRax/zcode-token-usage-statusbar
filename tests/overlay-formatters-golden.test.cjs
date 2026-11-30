'use strict';
/* 跨端格式化公共纯函数层黄金样本测试（specs/ui-design-system.md §6，Phase 2 W1a）。
 * 样本取自审计 A06（run uigoal-20261130-a7f3）表 1（数字缩写族）、表 2（金额族）、
 * 表 3 相关注记、表 4（时钟族）与表 5（杂项），全部为实测输出原值。
 * 时钟/日期样本依赖时区：必须在载入任何 Date 相关代码之前钉 TZ（audit 实测 offset −480）。 */
process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, SRC_DIR } = require('./helpers/overlay-extract.cjs');

/* vm 沙箱抛的 TypeError 属沙箱 realm，不能 instanceof 宿主 TypeError——按构造器名校验。 */
function throwsTypeError(fn, msg) {
  assert.throws(fn, (err) => !!err && err.constructor && err.constructor.name === 'TypeError', msg);
}

const SHARD = '00-ui-c-formatters.js';
const SHARD_SRC = readOverlayPart(SHARD);
const GUARDED_ENV_KEYS = ['document', 'window', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'clearTimeout', 'fetch'];
const EXPECTED_GLOBALS = ['zuNumTrim2', 'zuNumScale', 'zuNumScaleRounded', 'zuMoney', 'zuEsc', 'zuStampValid', 'zuPctOf'].sort();

function loadShard() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(SHARD_SRC, sandbox, { filename: SHARD });
  return sandbox;
}
const S = loadShard();

/* 桌面 wrapper 的切片（读 src/overlay 分片本体，不读未重建的 overlay.js 产物）；
 * 沙箱里预拼公共分片，否则 zuNumTrim2/zuMoney/zuStampValid 断链（ReferenceError）。 */
function evalSlice(shardFile, startAnchor, endAnchor, extraSetup) {
  const src = fs.readFileSync(path.join(SRC_DIR, shardFile), 'utf8');
  const a = src.indexOf(startAnchor);
  assert.ok(a >= 0, `未找到起始锚点 (${shardFile}): ${startAnchor}`);
  const b = src.indexOf(endAnchor, a + startAnchor.length);
  assert.ok(b > a, `未找到结束锚点 (${shardFile}): ${endAnchor}`);
  const slice = src.slice(a, b);
  const sandbox = extraSetup ? Object.assign({}, extraSetup) : {};
  vm.createContext(sandbox);
  vm.runInContext(SHARD_SRC + '\n' + slice, sandbox, { filename: shardFile + '#slice' });
  return sandbox;
}

test('分片零副作用：无 DOM 桩的 vm 里整份求值不抛错、不碰环境、不挂额外全局', () => {
  const sandbox = {};
  const touched = [];
  for (const name of GUARDED_ENV_KEYS) {
    Object.defineProperty(sandbox, name, {
      configurable: true,
      get() { touched.push(name); throw new Error('shard touched ' + name); }
    });
  }
  vm.createContext(sandbox);
  vm.runInContext(SHARD_SRC, sandbox, { filename: SHARD });
  assert.deepEqual(touched, []);
  const added = Object.keys(sandbox).filter((k) => GUARDED_ENV_KEYS.indexOf(k) < 0).sort();
  assert.deepEqual(added, EXPECTED_GLOBALS);
});

test('时区钉扎生效（样本原值的前提）', () => {
  assert.equal(new Date(1730000000123).getTimezoneOffset(), -480);
});

/* ---------- 表 1：zuNumScale 三条算法（数字列与穿透列；fmt 的 n=n||0 归一留在 fmt，不在此层） ---------- */
const NUM_ROWS = [
  [0, '0', '0', '0'], [-0, '0', '0', '0'], [1, '1', '1', '1'], [0.5, '0.5', '0.5', '0.5'],
  [0.999, '0.999', '0.999', '0.999'], [1.005, '1.005', '1.005', '1.005'], [1.5, '1.5', '1.5', '1.5'],
  [9.99, '9.99', '9.99', '9.99'], [10, '10', '10', '10'], [99.4, '99.4', '99.4', '99.4'],
  [99.5, '99.5', '99.5', '99.5'], [99.95, '99.95', '99.95', '99.95'], [100, '100', '100', '100'],
  [999.4, '999.4', '999.4', '999.4'], [999.5, '999.5', '999.5', '999.5'],
  [1000, '1000', '1.0K', '1.0K'], [1023.9, '1023.9', '1.0K', '1.0K'], [1024, '1024', '1.0K', '1.0K'],
  [9999, '9999', '10.0K', '10.0K'], [9999.5, '9999.5', '10.0K', '10.0K'],
  [10000, '1万', '10.0K', '10.0K'], [12345, '1.23万', '12.3K', '12.3K'],
  [99999, '10万', '100.0K', '100.0K'], [99999.5, '10万', '100.0K', '100.0K'],
  [100000, '10万', '100.0K', '100.0K'], [123456, '12.35万', '123.5K', '123.5K'],
  [999499, '99.95万', '999.5K', '999.5K'], [999500, '99.95万', '999.5K', '999.5K'],
  [1000000, '100万', '1.00M', '1.00M'], [1234567, '123.46万', '1.23M', '1.23M'],
  /* 取整算法边界：迁移前 fmt 的 forceKmb 先按原始 token 数四舍五入再除，直除在这些输入上会少 0.1 */
  [1150, '1150', '1.1K', '1.2K'], [1450, '1450', '1.4K', '1.5K'], [1650, '1650', '1.6K', '1.7K'], [1950, '1950', '1.9K', '2.0K'],
  [1005000, '100.5万', '1.00M', '1.01M'], [1015000, '101.5万', '1.01M', '1.02M'], [1025000, '102.5万', '1.02M', '1.03M'],
  [1.5e7, '1500万', '15.00M', '15.00M'], [1e8, '1亿', '100.00M', '100.00M'],
  [1.23e8, '1.23亿', '123.00M', '123.00M'], [1e12, '10000亿', '1000.00B', '1000.00B'],
  [1e15, '10000000亿', '1000000.00B', '1000000.00B'], [1e21, '10000000000000亿', '1000000000000.00B', '1000000000000.00B'],
  [Infinity, 'Infinity亿', 'InfinityB', 'InfinityB'], [-Infinity, '-Infinity', '-Infinity', '-Infinity'],
  ['abc', 'abc', 'abc', 'abc'], [-1, '-1', '-1', '-1'], [-12345, '-12345', '-12345', '-12345'],
  ['1234', '1234', '1.2K', '1.2K']
];

test('zuNumScale：表 1 三条算法逐样本（cn / kmb / kmbRounded）', () => {
  for (const [n, cn, kmb, kmbRounded] of NUM_ROWS) {
    assert.equal(S.zuNumScale(n, 'cn'), cn, 'cn ' + String(n));
    assert.equal(S.zuNumScale(n, 'kmb'), kmb, 'kmb ' + String(n));
    assert.equal(S.zuNumScale(n, 'kmbRounded'), kmbRounded, 'kmbRounded ' + String(n));
  }
});

test('zuNumScale：归一化不在本层（fmt 的 n=n||0 行为差异显式锁定）', () => {
  /* 表 1 桌面列的 "0" 来自 fmt 的 n=n||0；纯核心按 String 原样呈现（注释契约）。 */
  assert.equal(S.zuNumScale(null, 'cn'), 'null');
  assert.equal(S.zuNumScale(undefined, 'kmb'), 'undefined');
  assert.equal(S.zuNumScale(NaN, 'cn'), 'NaN');
  assert.equal(S.zuNumScale('', 'kmbRounded'), '');
  assert.equal(S.zuNumScale(NaN, 'kmbRounded'), 'NaN');
});

/* ---------- 表 1：zuNumScaleRounded（扩展 fmtCompact 算法 / wb zh 分支同款） ---------- */
const ROUNDED_ZH = [
  [0, '0'], [1, '1'], [0.5, '1'], [0.999, '1'], [1.5, '2'], [9.99, '10'], [99.4, '99'], [99.5, '100'],
  [99.95, '100'], [999.4, '999'], [999.5, '1000'], [9999, '9999'], [9999.5, '10000'],
  [10000, '1.00万'], [12345, '1.23万'], [99999, '10.00万'], [99999.5, '10.00万'], [100000, '10.00万'],
  [123456, '12.35万'], [999499, '99.95万'], [999500, '99.95万'], [1000000, '100.00万'],
  [1234567, '123.46万'], [1.5e7, '1500.00万'], [1e8, '1.00亿'], [1.23e8, '1.23亿'],
  [1e12, '10000.00亿'], [1e15, '10000000.00亿'], [1e21, '10000000000000.00亿'],
  [Infinity, 'Infinity亿'], [-1, '-1'], [-12345, '-12345']
];
const ROUNDED_EN = [
  [0, '0'], [1, '1'], [0.5, '1'], [9.99, '10'], [999.5, '1000'], [1000, '1.0K'], [1023.9, '1.0K'],
  [1024, '1.0K'], [9999, '10.0K'], [9999.5, '10.0K'], [10000, '10.0K'], [12345, '12.3K'],
  [99999, '100.0K'], [123456, '123.5K'], [1000000, '1.00M'], [1234567, '1.23M'], [1.5e7, '15.00M'],
  [1e8, '100.00M'], [1e12, '1000000.00M'], [1e15, '1000000000.00M'], [-1, '-1'], [-12345, '-12345']
];

test('zuNumScaleRounded：zh/en 逐样本（下位 Math.round、中文尾零、en 无 B 档）', () => {
  for (const [n, want] of ROUNDED_ZH) assert.equal(S.zuNumScaleRounded(n, true), want, 'zh ' + String(n));
  for (const [n, want] of ROUNDED_EN) assert.equal(S.zuNumScaleRounded(n, false), want, 'en ' + String(n));
  /* 核心无守卫：en ≥1e9 不升 B（差异 3）；Infinity 的呈现由各端守卫决定（ext "-"、wb "InfinityB" 有 B 档不在本核心）。 */
  assert.equal(S.zuNumScaleRounded(Infinity, false), 'InfinityM');
  assert.equal(S.zuNumScaleRounded(-Infinity, true), '-Infinity');
});

/* ---------- 表 2：zuMoney 四方言 ---------- */
const M_NONE = [
  /* [输入, fx=7.25 ¥ 列, fx=0 $ 列] —— 桌面 fmtMoney 原值 */
  [0, '¥0.00', '$0.00'], [0.001, '<¥0.01', '<$0.01'], [0.005, '¥0.04', '<$0.01'],
  [0.009, '¥0.07', '<$0.01'], [0.0099, '¥0.07', '<$0.01'], [0.01, '¥0.07', '$0.01'],
  [0.05, '¥0.36', '$0.05'], [0.5, '¥3.63', '$0.50'], [1, '¥7.25', '$1.00'],
  [1.005, '¥7.29', '$1.00'], [9.99, '¥72.43', '$9.99'], [10.005, '¥72.54', '$10.01'],
  [123.456, '¥895.06', '$123.46'], [999.995, '¥7249.96', '$1000.00'],
  [1234.5678, '¥8950.62', '$1234.57'], [1e15, '¥7250000000000000.00', '$1000000000000000.00'],
  [-1, '¥-7.25', '$-1.00'], [-0.005, '¥-0.04', '$-0.01'], [-12.345, '¥-89.50', '$-12.35'],
  [NaN, '¥NaN', '$NaN'], [Infinity, '¥Infinity', '$Infinity'],
  [null, '¥0.00', 'THROW'], [undefined, '¥NaN', 'THROW'], ['12.3', '¥89.18', 'THROW']
];
const M_RAW = [
  /* fxTip 牌价卡口径（rawUsdDollars）：无门、$ 4 位舍入原值无 toFixed */
  [0, '¥0.00', '$0'], [0.001, '¥0.01', '$0.001'], [0.005, '¥0.04', '$0.005'],
  [0.009, '¥0.07', '$0.009'], [0.0099, '¥0.07', '$0.0099'], [0.01, '¥0.07', '$0.01'],
  [0.05, '¥0.36', '$0.05'], [0.5, '¥3.63', '$0.5'], [1, '¥7.25', '$1'],
  [1.005, '¥7.29', '$1.005'], [9.99, '¥72.43', '$9.99'], [10.005, '¥72.54', '$10.005'],
  [123.456, '¥895.06', '$123.456'], [999.995, '¥7249.96', '$999.995'],
  [1234.5678, '¥8950.62', '$1234.5678'], [1e15, '¥7250000000000000.00', '$1000000000000000'],
  [-1, '¥-7.25', '$-1'], [-0.005, '¥-0.04', '$-0.005'], [-12.345, '¥-89.50', '$-12.345'],
  [NaN, '¥NaN', '$NaN'], [Infinity, '¥Infinity', '$Infinity'],
  [null, '¥0.00', '$0'], [undefined, '¥NaN', '$NaN'], ['12.3', '¥89.18', '$12.3']
];
test('zuMoney：guard "none"（fmtMoney 口径，含 TypeError 面与 <¥0.01/<$0.01 门）', () => {
  const opt = { dp: 2, guard: 'none' };
  for (const [usd, cny, usdCol] of M_NONE) {
    assert.equal(S.zuMoney(usd, 7.25, opt), cny, '¥ ' + String(usd));
    if (usdCol === 'THROW') {
      throwsTypeError(() => S.zuMoney(usd, 0, opt), '$ throw ' + String(usd));
    } else {
      assert.equal(S.zuMoney(usd, 0, opt), usdCol, '$ ' + String(usd));
    }
  }
});

test('zuMoney：rawUsdDollars（fxTip 牌价卡口径，无门、$ 原始舍入）', () => {
  const opt = { dp: 2, guard: 'none', rawUsdDollars: true };
  for (const [usd, cny, usdCol] of M_RAW) {
    assert.equal(S.zuMoney(usd, 7.25, opt), cny, '¥ raw ' + String(usd));
    assert.equal(S.zuMoney(usd, 0, opt), usdCol, '$ raw ' + String(usd));
    assert.equal(S.zuMoney(usd, -3, opt), usdCol, '$ raw(rate<0) ' + String(usd));
  }
});

test('zuMoney：guard "dash"（wb money 口径）与 guard "hyphen"（扩展 fmtCost 口径）', () => {
  const dash = { dp: 2, guard: 'dash' };
  assert.equal(S.zuMoney(0, 7.25, dash), '¥0.00');
  assert.equal(S.zuMoney(0, 0, dash), '$0.00');
  assert.equal(S.zuMoney(0.001, 7.25, dash), '<¥0.01');
  assert.equal(S.zuMoney(0.001, 0, dash), '<$0.01');
  assert.equal(S.zuMoney(1, 7.25, dash), '¥7.25');
  assert.equal(S.zuMoney(123.456, 7.25, dash), '¥895.06');
  assert.equal(S.zuMoney(123.456, 0, dash), '$123.46');
  assert.equal(S.zuMoney(-1, 7.25, dash), '¥-7.25');
  assert.equal(S.zuMoney(null, 7.25, dash), '—');
  assert.equal(S.zuMoney(undefined, 0, dash), '—');
  assert.equal(S.zuMoney(NaN, 7.25, dash), '—');
  assert.equal(S.zuMoney(Infinity, 0, dash), '—');
  /* 字符串穿透与 TypeError 面原样（wb 差异：isFinite 强转通过，$ 分支 toFixed 抛） */
  assert.equal(S.zuMoney('12.3', 7.25, dash), '¥89.18');
  throwsTypeError(() => S.zuMoney('12.3', 0, dash), 'dash string passthrough');

  const hyphen2 = { dp: 2, guard: 'hyphen' };
  assert.equal(S.zuMoney(0, 0, hyphen2), '$0.00');
  assert.equal(S.zuMoney(0, 7.25, hyphen2), '¥0.00');
  assert.equal(S.zuMoney(0.001, 0, hyphen2), '$0.00');
  assert.equal(S.zuMoney(0.001, 7.25, hyphen2), '¥0.01');
  assert.equal(S.zuMoney(0.01, 0, hyphen2), '$0.01');
  assert.equal(S.zuMoney(1, 0, hyphen2), '$1.00');
  assert.equal(S.zuMoney(1.005, 0, hyphen2), '$1.00');
  assert.equal(S.zuMoney(999.995, 7.25, hyphen2), '¥7249.96');
  assert.equal(S.zuMoney(1e15, 0, hyphen2), '$1000000000000000.00');
  assert.equal(S.zuMoney(-12.345, 0, hyphen2), '$-12.35');
  for (const bad of [null, undefined, NaN, Infinity, '12.3']) {
    assert.equal(S.zuMoney(bad, 7.25, hyphen2), '-', 'hyphen ' + String(bad));
  }

  const hyphen4 = { dp: 4, guard: 'hyphen' };
  assert.equal(S.zuMoney(0, 7.25, hyphen4), '¥0.0000');
  assert.equal(S.zuMoney(0, 0, hyphen4), '$0.0000');
  assert.equal(S.zuMoney(0.001, 7.25, hyphen4), '¥0.0073');
  assert.equal(S.zuMoney(0.001, 0, hyphen4), '$0.0010');
  assert.equal(S.zuMoney(0.005, 7.25, hyphen4), '¥0.0362');
  assert.equal(S.zuMoney(1, 7.25, hyphen4), '¥7.2500');
  assert.equal(S.zuMoney(999.995, 7.25, hyphen4), '¥7249.9637');
  assert.equal(S.zuMoney(999.995, 0, hyphen4), '$999.9950');
  assert.equal(S.zuMoney(1234.5678, 7.25, hyphen4), '¥8950.6166');
  assert.equal(S.zuMoney(1234.5678, 0, hyphen4), '$1234.5678');
  assert.equal(S.zuMoney(-12.345, 7.25, hyphen4), '¥-89.5012');
  assert.equal(S.zuMoney(1e15, 7.25, hyphen4), '¥7250000000000000.0000');
  assert.equal(S.zuMoney(null, 0, hyphen4), '-');
});

/* ---------- 表 4：zuStampValid 有效域 + 无效域 ---------- */
test('zuStampValid：有效域 YYYY-MM-DD HH:MM:SS 与 Invalid Date → null', () => {
  assert.equal(S.zuStampValid(1730000000123), '2024-10-27 11:33:20');
  assert.equal(S.zuStampValid(999), '1970-01-01 08:00:00');
  assert.equal(S.zuStampValid(1000), '1970-01-01 08:00:01');
  assert.equal(S.zuStampValid(59999), '1970-01-01 08:00:59');
  assert.equal(S.zuStampValid(60000), '1970-01-01 08:01:00');
  assert.equal(S.zuStampValid(3599000), '1970-01-01 08:59:59');
  assert.equal(S.zuStampValid(3600000), '1970-01-01 09:00:00');
  assert.equal(S.zuStampValid(86399000), '1970-01-02 07:59:59');
  assert.equal(S.zuStampValid(86400000), '1970-01-02 08:00:00');
  assert.equal(S.zuStampValid(-1), '1970-01-01 07:59:59');
  /* 0/null 不是 Invalid（epoch 起点）；空值呈现留给各端 wrapper（差异 9）。 */
  assert.equal(S.zuStampValid(0), '1970-01-01 08:00:00');
  assert.equal(S.zuStampValid(null), '1970-01-01 08:00:00');
  for (const bad of [NaN, undefined, Infinity, 'abc', {}]) {
    assert.equal(S.zuStampValid(bad), null, 'invalid ' + String(bad));
  }
});

/* ---------- 表 5：zuEsc 三方言实体集 与 zuPctOf ---------- */
test('zuEsc：gt/quote 组合覆盖 ttEsc、扩展 esc、wb esc 三方言', () => {
  const raw = 'He said "hi" & <b>粗</b> > 真的';
  assert.equal(S.zuEsc(raw, { gt: true }), 'He said "hi" &amp; &lt;b&gt;粗&lt;/b&gt; &gt; 真的');
  assert.equal(S.zuEsc(raw, { gt: true, quote: true }), 'He said &quot;hi&quot; &amp; &lt;b&gt;粗&lt;/b&gt; &gt; 真的');
  assert.equal(S.zuEsc(raw, {}), 'He said "hi" &amp; &lt;b>粗&lt;/b> > 真的');
  assert.equal(S.zuEsc(raw), 'He said "hi" &amp; &lt;b>粗&lt;/b> > 真的');
  assert.equal(S.zuEsc('glm-5.3-flashx-turbo-ultra-超长模型名称占位-padding-0123456789', { gt: true, quote: true }),
    'glm-5.3-flashx-turbo-ultra-超长模型名称占位-padding-0123456789');
  assert.equal(S.zuEsc('<x>&"y', { quote: true }), '&lt;x>&amp;&quot;y');
});

test('zuPctOf：扩展两页 pctOf 同码（表 5）', () => {
  assert.equal(S.zuPctOf(1, 3), '33.3%');
  assert.equal(S.zuPctOf(0, 0), '—');
  assert.equal(S.zuPctOf(5, 0), '—');
  assert.equal(S.zuPctOf(1, 0), '—');
  assert.equal(S.zuPctOf(2, 8), '25.0%');
  assert.equal(S.zuPctOf(null, 10), '0.0%');
  assert.equal(S.zuPctOf(100, 100), '100.0%');
});

/* ---------- wrapper 等价：切片 + 预拼，断言审计原值逐字节不变 ---------- */
test('wrapper 等价：07 cnUnit / 01 unit2 与 zuNumTrim2 逐字节（表 1 cn 列样本）', () => {
  const cn = evalSlice('07-instance-render-and-tips.js', '    function cnUnit(x)', '    function sec(');
  const u2 = evalSlice('01-git-and-doc-tooltips.js', '  function unit2(x)', '  function gitNum(n) {');
  const samples = [[58.25, '58.25'], [142, '142'], [1, '1'], [99.9499, '99.95'], [123.4567, '123.46'],
    [999.5, '999.5'], [1234.5, '1234.5'], [1.005, '1'], [58, '58']];
  for (const [x, want2] of samples) {
    assert.equal(cn.cnUnit(x), want2, 'cnUnit ' + x);
    assert.equal(u2.unit2(x), want2, 'unit2 ' + x);
    assert.equal(u2.unit2(x), cn.cnUnit(x), 'unit2≡cnUnit ' + x);
  }
});

test('wrapper 等价：07 fmtMoney 与表 2 桌面列逐字节（含 TypeError 现状锁）', () => {
  const rich = evalSlice('07-instance-render-and-tips.js', '    function fxRate() {', '    function costTipRow(',
    { state: { data: { fx: { rate: 7.25 } } } });
  const none = evalSlice('07-instance-render-and-tips.js', '    function fxRate() {', '    function costTipRow(',
    { state: { data: {} } });
  for (const [usd, cny, usdCol] of M_NONE) {
    assert.equal(rich.fmtMoney(usd), cny, '¥ fmtMoney ' + String(usd));
    if (usdCol === 'THROW') throwsTypeError(() => none.fmtMoney(usd), '$ fmtMoney throw ' + String(usd));
    else assert.equal(none.fmtMoney(usd), usdCol, '$ fmtMoney ' + String(usd));
  }
  assert.equal(rich.fmtMoney(0.001), '<¥0.01');
});

test('wrapper 等价：01 fxTip money 与表 2 牌价卡列逐字节', () => {
  const withRate = evalSlice('01-git-and-doc-tooltips.js', '    function money(n) {', '    var unitTag = rate > 0', { rate: 7.25 });
  const noRate = evalSlice('01-git-and-doc-tooltips.js', '    function money(n) {', '    var unitTag = rate > 0', { rate: 0 });
  for (const [n, cny, usdCol] of M_RAW) {
    assert.equal(withRate.money(n), cny, '¥ fxTip ' + String(n));
    assert.equal(noRate.money(n), usdCol, '$ fxTip ' + String(n));
  }
});

test('wrapper 等价：07 fmtStartS 与表 4 列逐字节（空值 "?"、无效 NaN 串原样）', () => {
  const fss = evalSlice('07-instance-render-and-tips.js', '    function fmtStartS(ms) {', '    /* v222');
  assert.equal(fss.fmtStartS(1730000000123), '2024-10-27 11:33:20');
  assert.equal(fss.fmtStartS(999), '1970-01-01 08:00:00');
  assert.equal(fss.fmtStartS(1000), '1970-01-01 08:00:01');
  assert.equal(fss.fmtStartS(59999), '1970-01-01 08:00:59');
  assert.equal(fss.fmtStartS(60000), '1970-01-01 08:01:00');
  assert.equal(fss.fmtStartS(3599000), '1970-01-01 08:59:59');
  assert.equal(fss.fmtStartS(3600000), '1970-01-01 09:00:00');
  assert.equal(fss.fmtStartS(86399000), '1970-01-02 07:59:59');
  assert.equal(fss.fmtStartS(86400000), '1970-01-02 08:00:00');
  assert.equal(fss.fmtStartS(-1), '1970-01-01 07:59:59');
  assert.equal(fss.fmtStartS(0), '?');
  assert.equal(fss.fmtStartS(NaN), '?');
  assert.equal(fss.fmtStartS(undefined), '?');
  assert.equal(fss.fmtStartS(null), '?');
  assert.equal(fss.fmtStartS('abc'), 'NaN-NaN-NaN NaN:NaN:NaN');
  assert.equal(fss.fmtStartS(Infinity), 'NaN-NaN-NaN NaN:NaN:NaN');
});
