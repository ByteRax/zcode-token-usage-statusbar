'use strict';
/* A07 · electron wake line format (pure logic) + collector helpers.
 * 契约见 /Users/hmey/Downloads/ThemeR2/wakes.py 文档串与 progress.md IF-R2.0。 */
const test = require('node:test');
const assert = require('node:assert');

const wakes = require('../scripts/theme_r2_iso/wakes.mjs');
const collect = require('../scripts/theme_r2_iso/collect.mjs');

const STAMP = '3487c33bd8e3526889aa73de3c42714a196be7dc9e4d9938e3f37b5d93d81142';

function baselineLine(over = {}) {
  const counters = Object.fromEntries(wakes.WAKE_FIELDS.map((f) => [f, null]));
  const rows = wakes.PRODUCERS.map((p) => wakes.buildProducerRow(p, {
    before: true, resumed: true,
    counters: { ...counters, pendingStart: null, pendingEnd: null },
    meta: p === 'core' ? { coreStatus: 'missing' } : { wakesFields: 'missing' },
  }));
  return wakes.buildWakeLine({
    run: 'iso-baseline-1', candidate: STAMP, kind: 'electron',
    targetMs: 10000, elapsedMs: 10042, rows, ...over,
  });
}

test('baseline electron line validates (null counters allowed, elapsed >= target)', () => {
  assert.deepEqual(wakes.validateLine(baselineLine(), 'baseline'), []);
});

test('electron elapsed below target rejects', () => {
  const line = baselineLine({ elapsedMs: 9999 });
  assert.ok(wakes.validateLine(line, 'baseline').some((e) => e === 'electron-elapsed-short'));
});

test('fixture windows require exact elapsed', () => {
  const line = baselineLine({ kind: 'fixture', targetMs: 10000, elapsedMs: 10000 });
  assert.deepEqual(wakes.validateLine(line, 'baseline'), []);
  const bad = baselineLine({ kind: 'fixture', targetMs: 10000, elapsedMs: 10500 });
  assert.ok(wakes.validateLine(bad, 'baseline').some((e) => e === 'fixture-elapsed-exact'));
});

test('candidate must be 64 hex; runs must be non-empty', () => {
  assert.ok(wakes.validateLine(baselineLine({ candidate: 'xyz' }), 'baseline').some((e) => e === 'candidate-not-64hex'));
  assert.ok(wakes.validateLine(baselineLine({ run: '' }), 'baseline').some((e) => e === 'run-empty'));
});

test('exactly the six producers, nothing else', () => {
  const line = baselineLine();
  line.rows = line.rows.slice(1); /* drop one */
  assert.ok(wakes.validateLine(line, 'baseline').some((e) => e.startsWith('producers-mismatch')));
  const line2 = baselineLine();
  line2.rows.push(wakes.buildProducerRow('ghost', { before: true, resumed: true, counters: {} }));
  assert.ok(wakes.validateLine(line2, 'baseline').some((e) => e.startsWith('producers-mismatch')));
});

test('acceptance profile rejects non-zero and null counters (wakes.py mirror)', () => {
  const line = baselineLine();
  assert.ok(wakes.validateLine(line, 'acceptance').some((e) => e.endsWith('-not-int')));
  const zeroLine = baselineLine();
  for (const r of zeroLine.rows) for (const f of wakes.WAKE_FIELDS) r[f] = 0;
  for (const r of zeroLine.rows) { r.pendingStart = 0; r.pendingEnd = 0; }
  assert.deepEqual(wakes.validateLine(zeroLine, 'acceptance'), []);
  const noisy = baselineLine();
  for (const r of noisy.rows) for (const f of wakes.WAKE_FIELDS) r[f] = 0;
  noisy.rows[1].fired = 2; /* pre-fix reality: hidden-period wake (rows[1] = snowtale) */
  assert.ok(wakes.validateLine(noisy, 'acceptance').some((e) => e === 'snowtale:fired-nonzero'));
});

test('rows with before/resumed != 1 or chains != 1 reject', () => {
  const line = baselineLine();
  line.rows[0].chains = 2;
  assert.ok(wakes.validateLine(line, 'baseline').some((e) => e === 'core:chains-must-be-1'));
});

test('file checks: unique runs, single candidate', () => {
  assert.deepEqual(wakes.validateFile([baselineLine(), baselineLine({ run: 'iso-baseline-2', targetMs: 190000, elapsedMs: 190001 })], 'baseline'), []);
  const dup = wakes.validateFile([baselineLine(), baselineLine()], 'baseline');
  assert.ok(dup.some((e) => e.startsWith('line2:duplicate-run')));
  const mixed = wakes.validateFile([baselineLine(), baselineLine({ run: 'r2', candidate: 'a'.repeat(64) })], 'baseline');
  assert.ok(mixed.some((e) => e.endsWith('mixed-candidate')));
});

test('diffCounters yields null when either side lacks the key (no fabricated zeros)', () => {
  assert.deepEqual(wakes.diffCounters({ a: 1, b: 5 }, { a: 4, b: 5 }), { a: 3, b: 0 });
  assert.deepEqual(wakes.diffCounters(null, { a: 4 }), { a: null });
  assert.deepEqual(wakes.diffCounters({ a: 1 }, { b: 2 }), { a: null, b: null });
});

test('parseCputime handles mm:ss.hh and hh:mm:ss', () => {
  assert.equal(collect.parseCputime('01:23.45'), 83450);
  assert.equal(collect.parseCputime('12:01:02'), 43262000);
  assert.equal(collect.parseCputime('0:00.00'), 0);
  assert.equal(collect.parseCputime(''), 0);
});

test('buildProducerRow keeps unattributable counters null and meta attached', () => {
  const row = wakes.buildProducerRow('obsidian', { before: true, resumed: true, counters: {}, meta: { wakesFields: 'missing' } });
  assert.equal(row.chains, 1);
  assert.equal(row.draw, null);
  assert.deepEqual(row.meta, { wakesFields: 'missing' });
});
