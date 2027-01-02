/* Theme R2 · electron-side wake window line (wakes.jsonl) — pure formatting & validation.
 *
 * Field contract: /Users/hmey/Downloads/ThemeR2/wakes.py docstring + progress.md IF-R2.0.
 *   line: { run, candidate(64hex), kind:'electron'|'fixture', targetMs 10000|190000,
 *           elapsedMs (electron: >= targetMs; fixture: == targetMs),
 *           rows: [ { producer ∈ six, before >= 0, resumed >= 0 (W3B: real visible-window
 *                     work counts, not presence booleans), chains==1,
 *                     pendingStart, pendingEnd,
 *                     scheduled, fired, draw, layout, workerTicks, audio, ipc } ] }
 *
 * Baseline honesty rule (IF-R2.0 #4): counters that cannot be attributed are NEVER
 * filled with 0. At the pre-fix baseline the package-side `wakes` fields and the Core
 * `zuThemeSession.status()` do not exist yet (A02–A05 deliver them in W2), so the
 * collector emits rows with `wakesFields: 'missing'` and null counters; the baseline
 * profile of validateLine() accepts exactly that shape and nothing else.
 */

export const PRODUCERS = Object.freeze(['core', 'snowtale', 'frostrink', 'obsidian', 'horizonWorker', 'rippleWorker']);
export const WAKE_FIELDS = Object.freeze(['scheduled', 'fired', 'draw', 'layout', 'workerTicks', 'audio', 'ipc']);

const HEX64 = /^[0-9a-f]{64}$/;

export function isNonNegInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

export function isCountOrNull(v) {
  return v === null || isNonNegInt(v);
}

/* Build one producer row. counters: map field->number|null (null = not attributable).
 * meta: extra per-producer evidence (diag snapshot/diff, wakesFields marker).
 * W3B positive-control upgrade: before/resumed are REAL visible-window work counts
 * (non-negative integers; designated per producer by collect.mjs) — no more presence
 * booleans ("在场=1"). Fixtures still carry 1, which is a valid count. */
function ctlCount(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  return v ? 1 : 0; /* legacy boolean fallback */
}
export function buildProducerRow(producer, { before, resumed, counters = {}, meta = {} }) {
  const row = {
    producer,
    before: ctlCount(before),
    resumed: ctlCount(resumed),
    chains: 1,
    pendingStart: counters.pendingStart === undefined ? null : counters.pendingStart,
    pendingEnd: counters.pendingEnd === undefined ? null : counters.pendingEnd,
  };
  for (const f of WAKE_FIELDS) row[f] = counters[f] === undefined ? null : counters[f];
  if (meta && Object.keys(meta).length) row.meta = meta;
  return row;
}

export function buildWakeLine({ run, candidate, kind, targetMs, elapsedMs, rows, extra = {} }) {
  const line = {
    run: String(run),
    candidate: String(candidate),
    kind,
    targetMs,
    elapsedMs,
    rows,
    ...extra,
  };
  return line;
}

/* profile 'baseline': counters may be null (unattributable, field missing pre-fix);
 * profile 'acceptance': mirrors wakes.py — every counter must be an int == 0. */
export function validateLine(line, profile = 'baseline') {
  const errs = [];
  const push = (m) => errs.push(m);
  if (!line || typeof line !== 'object') return ['line-not-object'];
  if (!line.run || typeof line.run !== 'string') push('run-empty');
  if (!HEX64.test(String(line.candidate || ''))) push('candidate-not-64hex');
  if (line.kind !== 'electron' && line.kind !== 'fixture') push('kind-invalid:' + line.kind);
  if (line.targetMs !== 10000 && line.targetMs !== 190000) push('targetMs-invalid:' + line.targetMs);
  if (!isNonNegInt(line.elapsedMs)) push('elapsedMs-not-int');
  else if (line.kind === 'fixture' && line.elapsedMs !== line.targetMs) push('fixture-elapsed-exact');
  else if (line.kind === 'electron' && line.elapsedMs < line.targetMs) push('electron-elapsed-short');
  const rows = Array.isArray(line.rows) ? line.rows : [];
  const names = rows.map((r) => r.producer).sort();
  if (JSON.stringify(names) !== JSON.stringify([...PRODUCERS].sort())) {
    push('producers-mismatch:' + names.join(','));
  }
  for (const r of rows) {
    const p = r.producer;
    /* W3B: before/resumed are real visible-window work counts (non-negative int);
     * zero is structurally valid but is surfaced by collect.mjs as a positive-control
     * warning (wakes.py's acceptance profile still requires >0). */
    if (!isNonNegInt(r.before) || !isNonNegInt(r.resumed)) push(p + ':before/resumed-not-int');
    if (r.chains !== 1) push(p + ':chains-must-be-1');
    for (const f of ['pendingStart', 'pendingEnd', ...WAKE_FIELDS]) {
      if (profile === 'acceptance') {
        if (!isNonNegInt(r[f])) push(p + ':' + f + '-not-int');
        else if (r[f] !== 0) push(p + ':' + f + '-nonzero');
      } else if (!isCountOrNull(r[f])) push(p + ':' + f + '-bad-value');
    }
  }
  return errs;
}

/* File-level checks: unique run names, single candidate across the file. */
export function validateFile(lines, profile = 'baseline') {
  const errs = [];
  const seen = new Set();
  let candidate = null;
  for (const [i, line] of lines.entries()) {
    for (const e of validateLine(line, profile)) errs.push('line' + (i + 1) + ':' + e);
    if (seen.has(line.run)) errs.push('line' + (i + 1) + ':duplicate-run:' + line.run);
    seen.add(line.run);
    if (candidate === null) candidate = line.candidate;
    else if (candidate !== line.candidate) errs.push('line' + (i + 1) + ':mixed-candidate');
  }
  return errs;
}

/* Difference of two numeric snapshots ({key: number}), null-safe. */
export function diffCounters(beforeSnap, afterSnap) {
  const out = {};
  const keys = new Set([...Object.keys(beforeSnap || {}), ...Object.keys(afterSnap || {})]);
  for (const k of keys) {
    const b = beforeSnap ? beforeSnap[k] : undefined;
    const a = afterSnap ? afterSnap[k] : undefined;
    if (typeof b === 'number' && typeof a === 'number') out[k] = a - b;
    else out[k] = null; /* missing on either end => not attributable */
  }
  return out;
}
