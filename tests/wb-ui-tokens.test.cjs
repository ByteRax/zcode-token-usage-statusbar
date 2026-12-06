'use strict';
/* WorkBuddy（wb-overlay.cjs）ZU 设计 Token 定义契约与格式化黄金样本
 * （ui-design-system.md（git 历史） §6，Phase 2 W1a；审计 run uigoal-20261130-a7f3 表 1/表 2）。 */
process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, ROOT } = require('./helpers/overlay-extract.cjs');

const WB_PATH = path.join(ROOT, 'wb-overlay.cjs');
const WB_SRC = fs.readFileSync(WB_PATH, 'utf8');

function loadTokenKeys() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), sandbox, { filename: '00-ui-a-tokens-and-icons.js' });
  return Object.keys(sandbox.ZU_TOKENS.color);
}
const TOKEN_KEYS = loadTokenKeys();

/* vm 沙箱抛的 TypeError 属沙箱 realm，按构造器名校验。 */
function throwsTypeError(fn, msg) {
  assert.throws(fn, (err) => !!err && err.constructor && err.constructor.name === 'TypeError', msg);
}

function tokenDefs(src) {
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

test('wb：--zu-ui-c-* 名字 ⊆ ZU_TOKENS.color 键集合，每个值非空', () => {
  const defs = tokenDefs(WB_SRC);
  assert.ok(defs.length >= 6, 'wb Token 定义过少: ' + defs.length);
  for (const def of defs) {
    assert.ok(TOKEN_KEYS.indexOf(def.name) >= 0, '--zu-ui-' + def.name + ' 不在注册表');
    assert.ok(def.value.length > 0, '--zu-ui-' + def.name + ' 值为空');
    /* WorkBuddy 页面没有宿主 --color-* 变量：Token 值就是字面量本身，不得套 var(--color-*, …) 回退
     * （那会让检查器把它当成「回退位」漏计，也暗示存在并不存在的宿主变量）。 */
    assert.ok(!/^var\(--color-/.test(def.value), '--zu-ui-' + def.name + ' 不得包装宿主变量: ' + def.value);
    /* 状态档位色与模型分类色不进 Token（不应出现的名字哨兵）。 */
    assert.ok(['crit', 'high', 'mid', 'norm', 'calm', 'stale', 'active', 'warm', 'teal', 'sky', 'violet', 'hot'].indexOf(def.name) < 0,
      '--zu-ui-' + def.name + ' 属状态/分类色，禁止进 Token');
  }
});

test('wb：PAGE_VERSION 已从 wb-2.9.1 升位', () => {
  const m = WB_SRC.match(/const PAGE_VERSION = '([^']+)'/);
  assert.ok(m, '未找到 PAGE_VERSION');
  assert.notEqual(m[1], 'wb-2.9.1', 'PAGE_VERSION 未升位');
  assert.match(m[1], /^wb-2\.9\.\d+$/);
});

/* 从 PAGE_SCRIPT 切出 fmt / money / moneyOr 求值；fmt 依赖全局 prefs，money 依赖全局 fxRate。 */
function evalWbFns(cnNum, fxRate) {
  const sandbox = { prefs: { cnNum: cnNum }, fxRate: fxRate };
  vm.createContext(sandbox);
  function slice(startAnchor, endAnchor) {
    const a = WB_SRC.indexOf(startAnchor);
    assert.ok(a >= 0, '未找到起始锚点: ' + startAnchor);
    const b = WB_SRC.indexOf(endAnchor, a + startAnchor.length);
    assert.ok(b > a, '未找到结束锚点: ' + endAnchor);
    return WB_SRC.slice(a, b);
  }
  const fmtSrc = slice('  var fmt = function(n){', '  var num = function(n)');
  const moneySrc = slice('  function money(usd){', '  var band = function(p){');
  const moneyOrSrc = slice('  function moneyOr(usd) {', '\n');
  vm.runInContext(fmtSrc + '\n' + moneySrc + '\n' + moneyOrSrc, sandbox, { filename: 'wb-overlay.cjs#fns' });
  return sandbox;
}

/* 审计表 1 wb 列原值（cnNum=1 / cnNum=0；wb 归一 Number(n)||0、en 有 B 档）。 */
const WB_ZH = [
  [0, '0'], [1, '1'], [0.5, '1'], [0.999, '1'], [9.99, '10'], [999.5, '1000'], [9999, '9999'],
  [10000, '1.00万'], [12345, '1.23万'], [99999, '10.00万'], [123456, '12.35万'], [999499, '99.95万'],
  [1000000, '100.00万'], [1234567, '123.46万'], [1e8, '1.00亿'], [1.23e8, '1.23亿'],
  [1e12, '10000.00亿'], [1e21, '10000000000000.00亿'], [Infinity, 'Infinity亿'],
  [-1, '-1'], [-12345, '-12345'], [null, '0'], [undefined, '0'], [NaN, '0'], ['abc', '0'], ['1234', '1234']
];
const WB_EN = [
  [0, '0'], [1, '1'], [999.5, '1000'], [1000, '1.0K'], [1024, '1.0K'], [9999, '10.0K'],
  [10000, '10.0K'], [12345, '12.3K'], [1000000, '1.00M'], [1234567, '1.23M'],
  [1e12, '1000.00B'], [Infinity, 'InfinityB'], [null, '0'], [NaN, '0'], ['abc', '0']
];

test('wb fmt：审计表 1 cnNum=1 / cnNum=0 列逐字节', () => {
  const zh = evalWbFns(true, 0);
  const en = evalWbFns(false, 0);
  for (const [n, want] of WB_ZH) assert.equal(zh.fmt(n), want, 'wb zh ' + String(n));
  for (const [n, want] of WB_EN) assert.equal(en.fmt(n), want, 'wb en ' + String(n));
});

test('wb money/moneyOr：审计表 2 对应列逐字节（含 "—" 守卫与字符串 TypeError 面）', () => {
  const rich = evalWbFns(false, 7.25);
  const none = evalWbFns(false, 0);
  /* $ 口径（fxRate=0） */
  assert.equal(none.money(0), '$0.00');
  assert.equal(none.money(0.001), '<$0.01');
  assert.equal(none.money(0.005), '<$0.01');
  assert.equal(none.money(0.01), '$0.01');
  assert.equal(none.money(1), '$1.00');
  assert.equal(none.money(1.005), '$1.00');
  assert.equal(none.money(123.456), '$123.46');
  assert.equal(none.money(999.995), '$1000.00');
  assert.equal(none.money(-1), '$-1.00');
  assert.equal(none.money(-12.345), '$-12.35');
  /* ¥ 口径（fxRate=7.25） */
  assert.equal(rich.money(0), '¥0.00');
  assert.equal(rich.money(0.001), '<¥0.01');
  assert.equal(rich.money(0.0099), '¥0.07');
  assert.equal(rich.money(1), '¥7.25');
  assert.equal(rich.money(123.456), '¥895.06');
  assert.equal(rich.money(1234.5678), '¥8950.62');
  assert.equal(rich.money('12.3'), '¥89.18');
  /* 空值 "—" 与字符串穿透 TypeError（wb 差异 6 原样） */
  for (const bad of [null, undefined, NaN, Infinity]) {
    assert.equal(rich.money(bad), '—', '¥ guard ' + String(bad));
    assert.equal(none.money(bad), '—', '$ guard ' + String(bad));
  }
  throwsTypeError(() => none.money('12.3'), 'wb money $ 字符串穿透 TypeError');
  /* moneyOr：显式空值前端（NaN 经 money 也是 "—"） */
  assert.equal(none.moneyOr(null), '—');
  assert.equal(none.moneyOr(undefined), '—');
  assert.equal(none.moneyOr(NaN), '—');
  assert.equal(none.moneyOr(0), '$0.00');
  assert.equal(none.moneyOr(1), '$1.00');
  assert.equal(rich.moneyOr(1), '¥7.25');
});
