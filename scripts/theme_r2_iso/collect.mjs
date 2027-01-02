/* Theme R2 · electron-side hidden-window wake collector (baseline, pre-fix).
 *
 * One wake window per invocation:
 *   pre-read (package world diag via isolated-world contextId + Core main world) ->
 *   real minimize (Browser.setWindowBounds windowState:minimized => visibilityState hidden)
 *   -> silent hidden period (NO CDP traffic, NO page-side timers; only external `ps -o cputime=`
 *   sampling of the instance's renderer PIDs, zero intrusion) -> restore -> post-read.
 *
 * Baseline honesty: package-side wakes fields (A02–A04) and Core zuThemeSession.status()
 * (A05) do not exist at the pre-fix baseline, so unattributable counters are emitted as
 * null with an explicit `wakesFields: 'missing'` marker — never zeros (IF-R2.0 #4).
 * Expected baseline result: NON-zero hidden-period activity (frames/cputime) — recorded as-is.
 *
 * Usage:
 *   node collect.mjs --target-ms 10000 --out E/visual/wakes.jsonl \
 *        --log-dir E/agents/A07/logs [--run NAME] [--port 9405]
 *
 * Side effects: minimizes and restores the ISOLATED instance window (identity checked
 * first, fail closed); appends one JSON line to --out; writes raw evidence to --log-dir.
 */
import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as identity from './identity.mjs';
import * as wakes from './wakes.mjs';
import { inspectorPort } from './roots.mjs';
import { connect, sleep } from './cdp.mjs';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : def;
}

/* parse `ps -o cputime=` output like "01:23.45" or "12:01:02.3" into ms */
export function parseCputime(s) {
  const t = String(s).trim();
  if (!t) return 0;
  const parts = t.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return Math.round(sec * 1000);
}

export function readCputime(pids) {
  if (!pids.length) return 0;
  try {
    const out = execFileSync('ps', ['-o', 'cputime=', '-p', pids.join(',')], { encoding: 'utf8' });
    return out.split('\n').reduce((a, l) => a + parseCputime(l), 0);
  } catch {
    return 0;
  }
}

const DIAG_ENUM = `(() => {
  const reg = window.__raxThemeDiags;
  if (!reg || typeof reg !== 'object') return { registry: false, rows: [] };
  const rows = [];
  for (const k of Object.keys(reg)) {
    const fn = reg[k];
    if (typeof fn !== 'function') continue;
    try { const row = fn(); if (row && typeof row === 'object') rows.push(row); } catch (e) { rows.push({ key: k, error: String(e).slice(0, 120) }); }
  }
  return { registry: true, rows };
})()`;

const CORE_PROBES = [
  ['zuThemeSession.status', '(typeof zuThemeSession !== "undefined" && zuThemeSession && typeof zuThemeSession.status === "function") ? zuThemeSession.status() : null'],
  ['window.__zuThemeSession.status', '(window.__zuThemeSession && typeof window.__zuThemeSession.status === "function") ? window.__zuThemeSession.status() : null'],
  /* W3: the overlay exposes Core status via its diag hook (window.__zusageThemeDiag().status
   * carries { paused, wakes, state, instances, ... }) — the closure-local zuThemeSession
   * binding is not a window global, so the two probes above miss on the real overlay. */
  ['window.__zusageThemeDiag().status', '(window.__zusageThemeDiag && typeof window.__zusageThemeDiag === "function") ? (function(){ try { var d = window.__zusageThemeDiag(); return (d && d.status) ? d.status : null; } catch (e) { return null; } })() : null'],
];

const VIS_INSTALL = `(() => {
  if (window.__isoVisLog) return 'already';
  window.__isoVisLog = [];
  document.addEventListener('visibilitychange', () => {
    try { window.__isoVisLog.push({ t: Math.round(performance.now()), state: document.visibilityState }); } catch (e) {}
  });
  return 'installed';
})()`;

/* W3 hidden-window instrument (page-side, zero external traffic during the hidden period).
 * On the hidden edge it snapshots every pack's wakes/wakesWorkers (isolated world) or the
 * Core status().wakes (main world), then TWO single-shot alarms snapshot the steady state:
 * at +1.5s (steady start — async worker hard-stop wind-down has settled by then) and near
 * the end of the hidden window. The row deltas are endSnap - startSnap (the hidden steady
 * state proper); the hide->start wind-down is recorded separately as windDownDelta. Three
 * one-shot page-side events per window, no polling, zero external traffic — the electron
 * analogue of the fixture harness's advance(targetMs) + read. */
const EDGE_ISO = (steadyStartMs, steadyEndMs) => `(() => {
  if (window.__isoWakeEdge) { try { window.__isoWakeEdge.dispose(); } catch (e) {} }
  let t1 = null, t2 = null;
  const snap = () => {
    const out = { at: Date.now(), vis: document.visibilityState, packs: {} };
    try {
      const reg = window.__raxThemeDiags;
      if (reg && typeof reg === 'object') {
        for (const k of Object.keys(reg)) {
          const fn = reg[k];
          if (typeof fn !== 'function') continue;
          try {
            const d = fn();
            if (!d || typeof d !== 'object' || !d.themeId) continue;
            const entry = { wakes: (d.wakes && typeof d.wakes === 'object') ? JSON.parse(JSON.stringify(d.wakes)) : null };
            if (d.wakesWorkers && typeof d.wakesWorkers === 'object') entry.wakesWorkers = JSON.parse(JSON.stringify(d.wakesWorkers));
            out.packs[k] = entry;
          } catch (e) {}
        }
      }
    } catch (e) { out.err = String(e).slice(0, 80); }
    return out;
  };
  const onVis = () => {
    try {
      if (document.visibilityState === 'hidden' && t1 === null && t2 === null) {
        window.__isoHideSnap = snap();
        t1 = setTimeout(() => { t1 = null; window.__isoSteadyStartSnap = snap(); }, ${steadyStartMs});
        t2 = setTimeout(() => { t2 = null; window.__isoSteadyEndSnap = snap(); }, ${steadyEndMs});
      }
    } catch (e) {}
  };
  document.addEventListener('visibilitychange', onVis);
  window.__isoWakeEdge = { dispose: () => { try { document.removeEventListener('visibilitychange', onVis); } catch (e) {} for (const t of [t1, t2]) if (t !== null) clearTimeout(t); } };
  return 'installed-iso';
})()`;

const EDGE_MAIN = (steadyStartMs, steadyEndMs) => `(() => {
  if (window.__isoWakeEdgeMain) { try { window.__isoWakeEdgeMain.dispose(); } catch (e) {} }
  let t1 = null, t2 = null;
  const snap = () => {
    const out = { at: Date.now(), vis: document.visibilityState, core: null };
    try {
      if (window.__zusageThemeDiag && typeof window.__zusageThemeDiag === 'function') {
        const d = window.__zusageThemeDiag();
        if (d && d.status && d.status.wakes && typeof d.status.wakes === 'object') out.core = JSON.parse(JSON.stringify(d.status.wakes));
      }
    } catch (e) { out.err = String(e).slice(0, 80); }
    return out;
  };
  const onVis = () => {
    try {
      if (document.visibilityState === 'hidden' && t1 === null && t2 === null) {
        window.__isoHideSnapMain = snap();
        t1 = setTimeout(() => { t1 = null; window.__isoSteadyStartSnapMain = snap(); }, ${steadyStartMs});
        t2 = setTimeout(() => { t2 = null; window.__isoSteadyEndSnapMain = snap(); }, ${steadyEndMs});
      }
    } catch (e) {}
  };
  document.addEventListener('visibilitychange', onVis);
  window.__isoWakeEdgeMain = { dispose: () => { try { document.removeEventListener('visibilitychange', onVis); } catch (e) {} for (const t of [t1, t2]) if (t !== null) clearTimeout(t); } };
  return 'installed-main';
})()`;

function trimDiag(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 64);
    else out[k] = String(v).slice(0, 64);
  }
  return out;
}

async function readDiags(cdp) {
  const isoCtx = await cdp.themeContextId();
  if (!isoCtx) return { worldFound: false, rows: [] };
  const r = await cdp.evaluate(DIAG_ENUM, { contextId: isoCtx });
  if (r && r.__error) return { worldFound: true, rows: [], error: r.__error };
  return { worldFound: true, rows: (r && r.rows) || [] };
}

async function readCore(cdp) {
  for (const [name, expr] of CORE_PROBES) {
    const r = await cdp.evaluate(expr);
    if (r && !r.__error && r && typeof r === 'object') return { probe: name, found: true, status: r };
  }
  return { probe: null, found: false, status: null };
}

/* Real minimize/restore via the instance's own main process (Electron BrowserWindow API).
 * History: the prescribed Browser.getWindowForTarget/setWindowBounds path was removed from
 * this Chromium build (152) — both methods answer -32601 on page and browser sockets alike.
 * The main-process inspector (--inspect=$TR2_INSPECTOR_PORT, loopback) drives the same
 * OS-level minimize (document.visibilityState flips to hidden). Fail-closed guards: the
 * inspector target must be process.type==='browser' AND its process.pid must equal the
 * CDP listener pid. */
export const INSPECTOR_PORT = inspectorPort();

async function mainInspector(expectedMainPid) {
  if (INSPECTOR_PORT === 9229) throw new Error('refusing 9229');
  const targets = await (await fetch('http://127.0.0.1:' + INSPECTOR_PORT + '/json')).json();
  const node = targets.find((t) => t.type === 'node');
  if (!node) throw new Error('no node target on inspector ' + INSPECTOR_PORT);
  const ws = new WebSocket(node.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('inspector ws error')); });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((r) => {
    const id = ++seq;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evRaw = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: 'JSON.stringify((function(){ ' + expr + ' })())', returnByValue: true });
    if (r.error) throw new Error('inspector: ' + JSON.stringify(r.error).slice(0, 120));
    const v = r.result && r.result.result ? r.result.result.value : null;
    try { return v === null ? null : JSON.parse(v); } catch { return v; }
  };
  const pid = Number(await evRaw('return process.pid;'));
  if (pid !== Number(expectedMainPid)) {
    ws.close();
    throw new Error('inspector pid ' + pid + ' != cdp main pid ' + expectedMainPid + ' (fail closed)');
  }
  const type = await evRaw('return String(process.type);');
  if (type !== 'browser') { ws.close(); throw new Error('inspector target is not the browser main process: ' + type); }
  return {
    minimize: async () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); const w = e.BrowserWindow.getAllWindows()[0]; w.minimize(); return JSON.stringify({ id: w.id, min: w.isMinimized() });'),
    restore: async () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); const w = e.BrowserWindow.getAllWindows()[0]; w.restore(); return JSON.stringify({ id: w.id, min: w.isMinimized(), visible: w.isVisible() });'),
    focus: async () => evRaw('const e = process.mainModule ? process.mainModule.require("electron") : require("electron"); const w = e.BrowserWindow.getAllWindows()[0]; w.focus(); return JSON.stringify({ focused: w.isFocused() });'),
    close: () => { try { ws.close(); } catch { } },
  };
}

async function main() {
  const targetMs = Number(arg('target-ms', 0));
  const outPath = arg('out');
  const logDir = arg('log-dir', '.');
  const runName = arg('run', 'iso-baseline-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13) + '-' + targetMs);
  const port = Number(arg('port', identity.EXPECTED.port));
  const candidateStamp = arg('candidate', '');
  if (!/^[0-9a-f]{64}$/.test(candidateStamp)) {
    console.error('collect: --candidate <64hex> is required (the frozen run stamp; no hardcoded default since W3)');
    process.exit(2);
  }
  if (![10000, 190000].includes(targetMs)) {
    console.error('collect: --target-ms must be 10000 or 190000');
    process.exit(2);
  }
  mkdirSync(logDir, { recursive: true });

  const cdp = await connect(port, { expected: identity.EXPECTED, log: (tag, msg) => console.log('[identity]', msg) });
  const facts = identity.collectFacts(port);
  facts.pageTargets = await identity.fetchPageTargets(port);
  const verdict = identity.verifyIdentity(facts, identity.EXPECTED);
  if (!verdict.ok) {
    console.error('collect: identity re-check failed:', verdict.reasons.join('; '));
    cdp.close();
    process.exit(1);
  }
  const rendererPids = facts.rendererPids;

  await cdp.refreshContexts();

  /* ---------- pre state ---------- */
  const pre = {};
  pre.diag = await readDiags(cdp);
  pre.core = await readCore(cdp);
  pre.perf = await cdp.metrics();
  pre.layout = await cdp.layoutMetrics();
  pre.env = await cdp.evaluate(`({ dpr: window.devicePixelRatio, vw: innerWidth, vh: innerHeight, dark: matchMedia('(prefers-color-scheme: dark)').matches, vis: document.visibilityState })`);
  const visInstalled = await cdp.evaluate(VIS_INSTALL);
  if (visInstalled.__error) {
    console.error('collect: cannot install visibility recorder:', visInstalled.__error);
    cdp.close();
    process.exit(1);
  }
  const steadyStartMs = 1500;
  const steadyEndMs = Math.max(4000, targetMs - 1500);
  const isoCtxEdge = await cdp.themeContextId();
  if (!isoCtxEdge) {
    console.error('collect: no isolated world for the edge instrument; aborting');
    cdp.close();
    process.exit(1);
  }
  const edgeIso = await cdp.evaluate(EDGE_ISO(steadyStartMs, steadyEndMs), { contextId: isoCtxEdge });
  if (edgeIso !== 'installed-iso') {
    console.error('collect: edge instrument (iso) failed:', JSON.stringify(edgeIso).slice(0, 160));
    cdp.close();
    process.exit(1);
  }
  const edgeMain = await cdp.evaluate(EDGE_MAIN(steadyStartMs, steadyEndMs));
  if (edgeMain !== 'installed-main') {
    console.error('collect: edge instrument (main) failed:', JSON.stringify(edgeMain).slice(0, 160));
    cdp.close();
    process.exit(1);
  }

  const diagKey = (rows, themeId) => rows.find((r) => r && (r.themeId === themeId || r.key === themeId)) || null;
  const preRows = pre.diag.rows;
  const preVisLogLen = (await cdp.evaluate('(window.__isoVisLog || []).length')) || 0;

  /* ---------- W3B visible positive-control window (>=2s real work, no injection) ----------
   * Endpoint A: ctlPre (driver-side diag + Core read, visible, panel OPEN). Endpoint B:
   * the page-side hidden-edge snapshots (hideSnapIso / hideSnapMain) — captured by the
   * packs' atomic pause at the hidden edge, so the window [ctlPre, hidden edge] is purely
   * visible time. before = designated per-producer counter delta across this window (real
   * work counts, never presence booleans). The panel is closed right after ctlPre: a real
   * panelOpen env edge gives the core row genuine self-initiated work (150ms env debounce
   * arm->fired + env ipc frames), and frostrink's SCENE restart latency after a panel
   * close was measured at ~6s on this build (visibility resume path is immediate), so the
   * window is 12s to cover that latency with margin. The steady hidden window is unchanged
   * (startSnap->endSnap); resumed is the visible resume window (steady end ->
   * post-restore read, >=2.4s, window re-focused via BrowserWindow.focus()). */
  const ctlWindowMs = 12000;
  const ctlPre = { diag: await readDiags(cdp), core: await readCore(cdp) };
  const ctlPreAt = new Date().toISOString();
  /* Real visible edge INSIDE the control window: the settings panel is expected to be open
   * when collect starts (opened by the driver beforehand); closing it here fires a genuine
   * panelOpen env edge (core arms the 150ms env debounce -> fired + env ipc frames), giving
   * the core row a real-work positive control instead of a fabricated count. */
  const panelClose = await cdp.evaluate('(() => { const x = document.querySelector(".panel.zu-settings.open .zu-settings-close"); if (!x) return "no-panel-open"; x.click(); return "closed"; })()');
  await sleep(ctlWindowMs);

  /* ---------- minimize (real, via main process; pid-guarded) ---------- */
  const window = await mainInspector(facts.mainPids[0]);
  await window.minimize();
  await sleep(700);
  /* single confirmation read (not a polling loop) */
  const hiddenCheck = await cdp.evaluate(`({ vis: document.visibilityState, log: window.__isoVisLog })`);
  if (!hiddenCheck || hiddenCheck.__error || hiddenCheck.vis !== 'hidden') {
    await window.restore().catch(() => {});
    console.error('collect: window did not reach visibilityState=hidden; aborting this window (fail closed).', JSON.stringify(hiddenCheck).slice(0, 200));
    cdp.close();
    process.exit(1);
  }
  const t0 = process.hrtime.bigint();
  const t0Wall = new Date().toISOString();

  /* ---------- silent hidden period: external zero-intrusion sampling only ---------- */
  const psSamples = [];
  const every = 1000;
  psSamples.push({ t: 0, ms: readCputime(rendererPids) });
  for (;;) {
    await sleep(200);
    const elapsed = Number((process.hrtime.bigint() - t0) / 1000000n);
    if (elapsed - psSamples[psSamples.length - 1].t >= every) {
      psSamples.push({ t: elapsed, ms: readCputime(rendererPids) });
    }
    if (elapsed >= targetMs) break;
  }
  await window.restore();
  /* re-focus so blur-gated producers (obsidian blurPaused) resume real work — the resumed
   * positive control must measure visible work, not a focus artifact; a real OS-level
   * BrowserWindow.focus(), not an injected JS focus event. */
  await window.focus().catch(() => {});
  await sleep(2400); /* visible resume window for the resumed positive control (>=2s) */
  window.close();
  const t1 = process.hrtime.bigint();
  const elapsedMs = Number((t1 - t0) / 1000000n);
  if (elapsedMs < targetMs) {
    console.error('collect: elapsed ' + elapsedMs + ' < target ' + targetMs);
    cdp.close();
    process.exit(1);
  }

  /* ---------- post state ---------- */
  const post = {};
  const postVis = await cdp.evaluate(`({ vis: document.visibilityState, log: window.__isoVisLog || [] })`);
  post.diag = await readDiags(cdp);
  post.core = await readCore(cdp);
  post.perf = await cdp.metrics();
  const postRows = post.diag.rows;
  const isoCtxPost = await cdp.themeContextId();
  const hideSnapIso = await cdp.evaluate('window.__isoHideSnap || null', { contextId: isoCtxPost });
  const startSnapIso = await cdp.evaluate('window.__isoSteadyStartSnap || null', { contextId: isoCtxPost });
  const endSnapIso = await cdp.evaluate('window.__isoSteadyEndSnap || null', { contextId: isoCtxPost });
  const hideSnapMain = await cdp.evaluate('window.__isoHideSnapMain || null');
  const startSnapMain = await cdp.evaluate('window.__isoSteadyStartSnapMain || null');
  const endSnapMain = await cdp.evaluate('window.__isoSteadyEndSnapMain || null');
  /* screen-state validity: the appended visibility log must be exactly one hide (minimize)
   * then one show (our restore). Extra transitions mean display sleep/wake or window-server
   * interference mixed visible time into the "hidden" window — the sample is not a hidden
   * steady state; fail loudly and keep nothing in the jsonl. */
  const appendedVis = (postVis.log || []).slice(preVisLogLen).map((e) => e.state);
  const screenValid = appendedVis.join(',') === 'hidden,visible';
  if (!screenValid) {
    console.error('collect: mixed screen state during the window (visibility transitions: ' +
      JSON.stringify(appendedVis) + '); not a hidden steady state — discarding this window.');
    writeFileSync(logDir + '/wakes-raw-' + runName + '-INVALID.json',
      JSON.stringify({ run: runName, appendedVis, visibilityLog: postVis.log || [] }, null, 1));
    cdp.close();
    process.exit(1);
  }

  const perfDiff = {};
  for (const k of new Set([...Object.keys(pre.perf), ...Object.keys(post.perf)])) {
    perfDiff[k] = (post.perf[k] ?? null) === null || (pre.perf[k] ?? null) === null ? null : post.perf[k] - pre.perf[k];
  }

  /* ---------- build the six producer rows ---------- */
  /* Hidden-window deltas come from the page-side edge instrument: hideSnap (hidden edge,
   * after the packs' atomic pause) -> hiddenEndSnap (single one-shot alarm near the end of
   * the hidden window). Excludes the pre-hide visible burst and the post-restore resume
   * burst that boundary reads cannot separate; those are kept in meta as cycleDelta. */
  /* pending semantics (IF-R2.0 #4): stock at the window ends OF WORK SCHEDULED WITHIN the
   * window. Start is 0 by construction (the window opens with no in-window schedule yet);
   * end is max(0, scheduledDelta - firedDelta) over the steady window — the in-window
   * scheduled work still outstanding at its far end. Not the since-activation stock. */
  const wakesRow = (producer, bW, aW, before, resumed, provenance, extraMeta) => {
    const has = !!(bW && aW && typeof bW === 'object' && typeof aW === 'object');
    const counters = has
      ? wakes.diffCounters(bW, aW)
      : Object.fromEntries(wakes.WAKE_FIELDS.map((f) => [f, null]));
    const pendingEnd = (has && typeof counters.scheduled === 'number' && typeof counters.fired === 'number')
      ? Math.max(0, counters.scheduled - counters.fired)
      : (has ? 0 : null);
    const countersMerged = { ...counters, pendingStart: has ? 0 : null, pendingEnd };
    return wakes.buildProducerRow(producer, {
      before, resumed, counters: countersMerged,
      meta: { wakesFields: has ? 'present' : 'missing', provenance, ...(extraMeta || {}) },
    });
  };

  const rows = [];
  const packDiag = (rowsIn, themeId) => rowsIn.find((r) => r && (r.themeId === themeId || r.key === themeId)) || null;
  const packEntry = (snap, themeId) => {
    if (!snap || !snap.packs || typeof snap.packs !== 'object') return null;
    const hit = Object.keys(snap.packs).find((k) => snap.packs[k] && snap.packs[k].wakes &&
      (snap.packs[k].themeId === themeId || k === themeId || (typeof snap.packs[k].themeId === 'string' && snap.packs[k].themeId === themeId)));
    return hit ? snap.packs[hit] : null;
  };
  const edgeOk = !!(hideSnapIso && startSnapIso && endSnapIso);

  /* W3B designated per-producer visible-window real-work counts (positive control):
   * snowtale/obsidian -> draw; frostrink -> scheduled+fired; workers -> workerTicks;
   * core -> fired+ipc (self-initiated work units: armed-timer fires +自发 postMessage
   * 帧, the closest counters to「有效 policy/env 帧」exposed by status().wakes).
   * Missing/non-numeric fields count as 0 but the full diff is kept in meta for audit. */
  const DESIGNATED = { snowtale: 'draw', frostrink: 'scheduled+fired', obsidian: 'draw', horizonWorker: 'workerTicks', rippleWorker: 'workerTicks', core: 'fired+ipc' };
  const ctlNum = (v) => (typeof v === 'number' && v >= 0 ? v : 0);
  const designatedCtl = (producer, dW) => {
    if (!dW || typeof dW !== 'object') return 0;
    if (producer === 'frostrink') return ctlNum(dW.scheduled) + ctlNum(dW.fired);
    if (producer === 'core') return ctlNum(dW.fired) + ctlNum(dW.ipc);
    if (producer === 'horizonWorker' || producer === 'rippleWorker') return ctlNum(dW.workerTicks);
    return ctlNum(dW.draw);
  };

  for (const themeId of ['snowtale', 'frostrink', 'obsidian']) {
    const b = packDiag(preRows, themeId);
    const a = packDiag(postRows, themeId);
    const eB = packEntry(hideSnapIso, themeId);
    const eA = packEntry(endSnapIso, themeId);
    const sB = packEntry(startSnapIso, themeId);
    const ctlB = packDiag(ctlPre.diag.rows, themeId);
    const dBefore = wakes.diffCounters(ctlB && ctlB.wakes, eB && eB.wakes);
    const dResumed = wakes.diffCounters(eA && eA.wakes, a && a.wakes);
    rows.push(wakesRow(themeId, eB && eB.wakes, eA && eA.wakes, designatedCtl(themeId, dBefore), designatedCtl(themeId, dResumed),
      edgeOk ? 'steady-snap:diag.wakes' : 'edge-snap-missing:fallback',
      {
        diagPre: b ? trimDiag(b) : null,
        diagPost: a ? trimDiag(a) : null,
        windDownDelta: wakes.diffCounters(eB && eB.wakes, sB && sB.wakes),
        cycleDelta: wakes.diffCounters(b && b.wakes, a && a.wakes),
        ctlBefore: { designated: DESIGNATED[themeId], window: 'ctlPre->hiddenEdge', windowMs: ctlWindowMs, ctlPreAt, diff: dBefore },
        ctlResumed: { designated: DESIGNATED[themeId], window: 'steadyEnd->postRestore', diff: dResumed },
      }));
  }
  const obsB = packDiag(preRows, 'obsidian');
  const obsA = packDiag(postRows, 'obsidian');
  const ctlObs = packDiag(ctlPre.diag.rows, 'obsidian');
  const eObsB = packEntry(hideSnapIso, 'obsidian');
  const eObsA = packEntry(endSnapIso, 'obsidian');
  const sObsB = packEntry(startSnapIso, 'obsidian');
  const sObsA = packEntry(endSnapIso, 'obsidian');
  for (const worker of ['horizonWorker', 'rippleWorker']) {
    const bW = sObsB && sObsB.wakesWorkers && sObsB.wakesWorkers[worker];
    const aW = sObsA && sObsA.wakesWorkers && sObsA.wakesWorkers[worker];
    const hW = eObsB && eObsB.wakesWorkers && eObsB.wakesWorkers[worker];
    const ctlW = ctlObs && ctlObs.wakesWorkers && ctlObs.wakesWorkers[worker];
    const postW = obsA && obsA.wakesWorkers && obsA.wakesWorkers[worker];
    const dBefore = wakes.diffCounters(ctlW, hW);
    const dResumed = wakes.diffCounters(aW, postW);
    rows.push(wakesRow(worker, bW, aW, designatedCtl(worker, dBefore), designatedCtl(worker, dResumed),
      edgeOk ? 'steady-snap:diag.wakesWorkers.' + worker : 'edge-snap-missing:fallback',
      {
        windDownDelta: wakes.diffCounters(hW, bW),
        cycleDelta: wakes.diffCounters(obsB && obsB.wakesWorkers && obsB.wakesWorkers[worker], obsA && obsA.wakesWorkers && obsA.wakesWorkers[worker]),
        ctlBefore: { designated: DESIGNATED[worker], window: 'ctlPre->hiddenEdge', windowMs: ctlWindowMs, ctlPreAt, diff: dBefore },
        ctlResumed: { designated: DESIGNATED[worker], window: 'steadyEnd->postRestore', diff: dResumed },
      }));
  }
  const coreB = startSnapMain && startSnapMain.core;
  const coreA = endSnapMain && endSnapMain.core;
  const ctlCore = ctlPre.core.found && ctlPre.core.status && ctlPre.core.status.wakes;
  const postCore = post.core.found && post.core.status && post.core.status.wakes;
  const dCoreBefore = wakes.diffCounters(ctlCore, hideSnapMain && hideSnapMain.core);
  const dCoreResumed = wakes.diffCounters(coreA, postCore);
  rows.push(wakesRow('core', coreB, coreA, designatedCtl('core', dCoreBefore), designatedCtl('core', dCoreResumed),
    (startSnapMain && endSnapMain) ? 'steady-snap:core-status' : 'edge-snap-missing:fallback',
    {
      probe: post.core.probe,
      windDownDelta: wakes.diffCounters(hideSnapMain && hideSnapMain.core, coreB),
      cycleDelta: wakes.diffCounters(pre.core.found && pre.core.status && pre.core.status.wakes, post.core.found && post.core.status && post.core.status.wakes),
      ctlBefore: { designated: DESIGNATED.core, window: 'ctlPre->hiddenEdge', windowMs: ctlWindowMs, ctlPreAt, diff: dCoreBefore },
      ctlResumed: { designated: DESIGNATED.core, window: 'steadyEnd->postRestore', diff: dCoreResumed },
    }));

  /* W3B positive-control audit: zero designated counts are structurally valid but are
   * positive-control failures for the acceptance profile — surfaced here, kept honest. */
  const ctlWarnings = rows.filter((r) => r.before === 0 || r.resumed === 0)
    .map((r) => r.producer + ':' + (r.before === 0 ? 'before=0' : '') + (r.resumed === 0 ? ' resumed=0' : ''));
  for (const w of ctlWarnings) console.warn('[collect] POSITIVE-CTL WARN', w);

  const line = wakes.buildWakeLine({
    run: runName,
    candidate: candidateStamp,
    kind: 'electron',
    targetMs,
    elapsedMs,
    rows,
    extra: {
      startedUtc: t0Wall, endedUtc: new Date().toISOString(),
      hiddenConfirmed: true, visibilityLog: postVis && postVis.log ? postVis.log : [],
      visFinal: postVis && postVis.vis,
      ps: { rendererPids, samples: psSamples.length, cputimeStartMs: psSamples[0].ms, cputimeEndMs: psSamples[psSamples.length - 1].ms, cputimeDeltaMs: psSamples[psSamples.length - 1].ms - psSamples[0].ms },
      edge: {
        steadyStartMs, steadyEndMs,
        hideIsoAt: hideSnapIso && hideSnapIso.at, startIsoAt: startSnapIso && startSnapIso.at, endIsoAt: endSnapIso && endSnapIso.at,
        hideMainAt: hideSnapMain && hideSnapMain.at, startMainAt: startSnapMain && startSnapMain.at, endMainAt: endSnapMain && endSnapMain.at,
        hiddenSteadyMs: (startSnapIso && endSnapIso) ? (endSnapIso.at - startSnapIso.at) : null,
      },
      perfDiff,
      ctl: { windowMs: ctlWindowMs, ctlPreAt, panelClose, designated: DESIGNATED, warnings: ctlWarnings },
      pre: { diagWorldFound: pre.diag.worldFound, diagRows: preRows.map(trimDiag), core: pre.core, env: pre.env },
      post: { diagWorldFound: post.diag.worldFound, diagRows: postRows.map(trimDiag), core: post.core },
      note: 'W3B candidate: hidden-steady deltas from diag.wakes / diag.wakesWorkers / Core status().wakes (startSnap->endSnap, contract expects all-zero); before/resumed are real visible-window designated work counts (ctlPre->hiddenEdge and steadyEnd->postRestore), full per-field diffs in row.meta.ctlBefore/ctlResumed; pack windDownDelta = hiddenEdge->steadyStart (same-source self-subtraction defect fixed).',
    },
  });

  const errs = wakes.validateLine(line, 'baseline');
  if (errs.length) {
    console.error('collect: line validation failed:', errs.join('; '));
    cdp.close();
    process.exit(1);
  }
  appendFileSync(outPath, JSON.stringify(line) + '\n');
  const rawPath = logDir + '/wakes-raw-' + runName + '.json';
  writeFileSync(rawPath, JSON.stringify({ line, psSamples }, null, 1));
  console.log('[collect] wrote', outPath, 'run=' + runName, 'elapsed=' + elapsedMs + 'ms', 'cputimeDelta=' + line.ps.cputimeDeltaMs + 'ms',
    'ctl(before/resumed)=' + JSON.stringify(Object.fromEntries(rows.map((r) => [r.producer, [r.before, r.resumed]]))),
    'steadyNonZero=' + JSON.stringify(rows.map((r) => ({ p: r.producer, nz: ['scheduled', 'fired', 'draw', 'layout', 'workerTicks', 'audio', 'ipc', 'pendingStart', 'pendingEnd'].filter((f) => r[f]) })).filter((x) => x.nz.length)));
  cdp.close();
}

if (import.meta.url === 'file://' + process.argv[1]) {
  main().catch((e) => { console.error('collect failed:', e && e.stack || e); process.exit(1); });
}
