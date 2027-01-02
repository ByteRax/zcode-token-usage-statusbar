'use strict';
/* A07 · isolated-instance target selection (pure logic).
 * 红线：缺失、多目标一律 fail closed；禁止回退 pages[0]。 */
const test = require('node:test');
const assert = require('node:assert');

const mod = require('../scripts/theme_r2_iso/identity.mjs');

test('single page target selects cleanly', () => {
  const list = [
    { type: 'page', url: 'https://zcode.local/app', title: 'ZCode', targetId: 't1' },
    { type: 'service_worker', url: 'chrome-extension://x/bg.js', targetId: 't2' },
  ];
  const sel = mod.selectPageTargets(list);
  assert.equal(sel.ok, true);
  assert.equal(sel.targets.length, 1);
  assert.equal(sel.targets[0].targetId, 't1');
});

test('zero page targets fails closed (no pages[0] fallback ever)', () => {
  const sel = mod.selectPageTargets([
    { type: 'page', url: 'devtools://devtools/bundled/inspector.html', targetId: 'd1' },
    { type: 'iframe', url: 'https://zcode.local/app', targetId: 't9' },
    { type: 'service_worker', url: 'chrome-extension://x/bg.js', targetId: 't2' },
  ]);
  assert.equal(sel.ok, false);
  assert.equal(sel.reason, 'no-page-target');
  assert.deepEqual(sel.targets, []);
});

test('multiple page targets fail closed with all candidates listed', () => {
  const sel = mod.selectPageTargets([
    { type: 'page', url: 'https://a', targetId: 't1' },
    { type: 'page', url: 'https://b', targetId: 't2' },
  ]);
  assert.equal(sel.ok, false);
  assert.equal(sel.reason, 'multiple-page-targets');
  assert.equal(sel.targets.length, 2);
});

test('devtools windows are excluded from candidates, not chosen as fallback', () => {
  const sel = mod.selectPageTargets([{ type: 'page', url: 'devtools://devtools/bundled/app.html', targetId: 'd' }]);
  assert.equal(sel.ok, false);
  assert.equal(sel.reason, 'no-page-target');
});
