'use strict';
/* A06 · resmon_live_probe.cjs 契约钉（04「修正测量」／01-REVIEW「P1 探针」）。
 *
 * 钉住的契约：
 * - 目标必须唯一且匹配 app.asar renderer 特征；0 匹配/多匹配一律非零退出；禁止回退 pages[0]（历史缺陷）。
 * - 必须显式 --port（无缺省端口——探针不得自带可默认连上用户真机窗口的端口）。
 * - 只测前台：document.hidden（visibilityState !== 'visible'）时拒绝采样并说明。
 * - require.main 守卫：单测可安全 require，不触发探针执行。
 *
 * 负向变异纪律：A06_RESMON_MODULE 指向把 pages[0] 回退加回来的临时副本时，本文件必须转红。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MODULE_PATH = process.env.A06_RESMON_MODULE ||
  path.join(__dirname, '..', 'scripts', 'resmon_live_probe.cjs');
const SRC = fs.readFileSync(MODULE_PATH, 'utf8');
const CONTRACT_READY = /require\.main\s*===\s*module/.test(SRC) && !/\|\|\s*pages\[0\]/.test(SRC);
const load = () => {
  delete require.cache[require.resolve(MODULE_PATH)];
  return require(MODULE_PATH);
};

test('source: pages[0] 回退禁止回归；require.main 守卫与 app.asar 特征必须存在', () => {
  assert.ok(!/\|\|\s*pages\[0\]/.test(SRC), '错误窗口回退 || pages[0] 回归：目标必须唯一且匹配 app.asar renderer');
  assert.ok(/require\.main\s*===\s*module/.test(SRC), '必须有 require.main 守卫，单测才可安全 require');
  assert.ok(SRC.includes('app.asar'), 'app.asar renderer 特征缺失');
});

test('exports: parseArgs/selectPage/visibilityRefusal 契约导出面', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：resmon_live_probe 契约未实现（回退未删或无 require.main 守卫）');
  const m = load();
  assert.equal(typeof m.parseArgs, 'function', '缺少 parseArgs');
  assert.equal(typeof m.selectPage, 'function', '缺少 selectPage');
  assert.equal(typeof m.visibilityRefusal, 'function', '缺少 visibilityRefusal');
});

test('parseArgs: --port 必须显式（缺省为空），window/runs 缺省保留', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：resmon_live_probe 契约未实现');
  const m = load();
  const none = m.parseArgs([]);
  assert.equal(none.port, null, '不显式给 --port 必须解析为空（main 非零退出），不得默认 9229');
  assert.equal(none.windowMs, 30000);
  assert.equal(none.runs, 3);
  const explicit = m.parseArgs(['--port', '9405', '--window', '15000', '--runs', '2', '--label', 'B']);
  assert.equal(explicit.port, 9405);
  assert.equal(explicit.windowMs, 15000);
  assert.equal(explicit.runs, 2);
  assert.equal(explicit.label, 'B');
});

test('selectPage: 唯一 app.asar renderer 匹配；0/多匹配拒绝；无关页面不顶数', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：resmon_live_probe 契约未实现');
  const m = load();
  const renderer = { type: 'page', id: 'T1', url: 'file:///opt/ZCode/app.asar/out/renderer/index.html' };
  assert.equal(m.selectPage([renderer]).id, 'T1');
  assert.equal(m.selectPage([{ type: 'page', id: 'X', url: 'chrome-extension://x/y.html' }, renderer]).id, 'T1',
    '无关页面存在时不顶数、不回退');
  assert.throws(() => m.selectPage([{ type: 'page', id: 'X', url: 'chrome-extension://x/y.html' }]),
    /0 个|未找到|app\.asar/, '0 匹配必须非零退出（pages[0] 回退被此用例拦截）');
  assert.throws(() => m.selectPage([renderer, { type: 'page', id: 'T2', url: 'file:///other/app.asar/out/renderer/index.html' }]),
    /多个|唯一|2/, '多匹配必须拒绝（无法证明独占目标）');
});

test('visibilityRefusal: 隐藏窗拒绝采样并说明（只测前台）', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：resmon_live_probe 契约未实现');
  const m = load();
  const hidden = m.visibilityRefusal('hidden');
  assert.equal(typeof hidden, 'string', 'hidden 必须给出拒绝原因');
  assert.ok(/前台|visible|隐藏/.test(hidden), '拒绝原因必须说明前台专用语义');
  assert.ok(m.visibilityRefusal('visible') === null, 'visible 不拒绝');
  assert.ok(m.visibilityRefusal('prerender') !== null, '非 visible 一律拒绝');
});
