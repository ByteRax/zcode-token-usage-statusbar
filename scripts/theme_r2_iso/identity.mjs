/* Theme R2 isolated instance (eighth set) · identity verification.
 *
 * Isolation red line (04-ELECTRON.md §隔离): before any sampling, verify
 *   PID/process tree, profile (synthetic HOME), ports, and the unique page target.
 * ANY mismatch => fail closed (exit non-zero, no sampling). Never fall back to pages[0].
 *
 * Pure functions are exported for unit tests (tests/theme-r2-iso-identity.test.cjs,
 * tests/theme-r2-iso-targets.test.cjs); the process-fact collectors at the bottom shell
 * out to lsof/ps and are used by check.mjs / collect.mjs.
 */

import { appPrefix, cdpPort, home, modelPort, runtimeDir } from './roots.mjs';

/* Roots are environment-driven (see roots.mjs): unset TR2_HOME/TR2_ISO_ROOT yield null
 * entries here, and verifyIdentity() fails closed on them. */
export const EXPECTED = Object.freeze({
  port: cdpPort(),
  modelPort: modelPort(),
  home: home(),
  appPrefix: appPrefix(),
  runtimeDir: runtimeDir(),
});

/* ---- target selection (pure) ---- */

export function selectPageTargets(targetList) {
  const list = Array.isArray(targetList) ? targetList : [];
  const pages = list.filter((t) => t && t.type === 'page' && !/devtools/i.test(String(t.url || '')));
  if (pages.length === 0) return { ok: false, reason: 'no-page-target', targets: [] };
  if (pages.length > 1) {
    return { ok: false, reason: 'multiple-page-targets', targets: pages.map(describeTarget) };
  }
  return { ok: true, reason: null, targets: pages.map(describeTarget) };
}

export function describeTarget(t) {
  return { targetId: t.targetId || t.id || null, url: String(t.url || ''), title: String(t.title || '') };
}

/* ---- process facts parsing (pure) ---- */

/* Parse `ps -eo pid,ppid,command` (without header) into [{pid, ppid, command}]. */
export function parseProcTree(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
  }
  return rows;
}

/* Parse `ps eww -p PID` output: command line + space-joined environment.
 * Only token-bounded matches are trusted; HOME=$TR2_HOME must not be confused with
 * ZCODE_DESKTOP_HOME_DIR=$TR2_HOME (the latter would end with HOME=… as a substring). */
export function envTokenMatches(ewwText, key) {
  const text = String(ewwText || '');
  const re = new RegExp('(?:^|\\s)' + key.replace(/[$()*+.?[\\^{|]/g, '\\$&') + '=(\\S*)', 'g');
  const out = [];
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

export function extractEnvToken(ewwText, key) {
  const all = envTokenMatches(ewwText, key);
  return all.length ? all[0] : null;
}

/* Walk the parent chain of `pid` inside `rows`; returns null if the chain leaves the set
 * (meaning the process does not belong to this instance's tree). */
export function ancestorChain(rows, pid) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const chain = [];
  let cur = byPid.get(pid);
  const seen = new Set();
  while (cur) {
    if (seen.has(cur.pid)) return null; /* cycle => treat as foreign */
    seen.add(cur.pid);
    chain.push(cur);
    if (cur.ppid === 0 || cur.ppid === 1) return chain;
    cur = byPid.get(cur.ppid);
  }
  return chain.length ? chain : null;
}

/* ---- identity verification (pure, fail closed) ---- */

/* facts: {
 *   port, mainPids: [pid],
 *   procTree: [{pid,ppid,command}],
 *   rendererPids: [pid],        (already scoped to this instance's tree)
 *   mainEnv: string,            (ps eww of main pid; may be unreadable for LaunchServices starts)
 *   rendererEnv: string,        (ps eww of one in-tree renderer — readable, carries the profile env)
 *   pageTargets: raw target list from /json/list,
 * }
 * expected: subset override of EXPECTED (tests use tiny fake values). */
export function verifyIdentity(facts, expected = EXPECTED) {
  const reasons = [];
  const notes = [];
  const exp = { ...EXPECTED, ...expected };

  if (facts.port !== exp.port) reasons.push('port-mismatch:' + facts.port + '!=' + exp.port);
  if (exp.port === 9229) reasons.push('forbidden-real-host-port');

  /* roots must be configured (roots.mjs); fail closed instead of guessing. */
  if (!exp.home) reasons.push('home-unset:TR2_HOME-not-configured');
  if (!exp.appPrefix) reasons.push('iso-root-unset:TR2_ISO_ROOT-not-configured');
  const rootsOk = !!(exp.home && exp.appPrefix);

  const pids = facts.mainPids || [];
  if (pids.length !== 1) reasons.push('cdp-listener-ambiguous:' + pids.join(','));

  const tree = facts.procTree || [];
  const inTreeRenderers = (facts.rendererPids || [])
    .map((pid) => tree.find((r) => r.pid === pid))
    .filter(Boolean);

  if (pids.length === 1) {
    const main = tree.find((r) => r.pid === pids[0]);
    if (!main) reasons.push('main-pid-not-in-tree:' + pids[0]);
    else {
      /* ps cannot read argv of LaunchServices-started app bundles (p_comm fallback like
       * "ZCode"). In that case the app-bundle binding is proven by an in-tree renderer's
       * --app-path, which must point into the isolated copy. */
      const mainReadable = !/\s{2,}/.test(main.command) && main.command.includes('/');
      if (mainReadable) {
        if (rootsOk && (!main.command.startsWith(exp.appPrefix) || !main.command.includes('/Contents/MacOS/'))) {
          reasons.push('main-not-isolated-app:' + main.command.slice(0, 120));
        }
      } else {
        notes.push('main-args-unreadable');
        if (rootsOk && !inTreeRenderers.some((r) => r.command.includes('--app-path=' + exp.appPrefix))) {
          reasons.push('renderer-app-path-does-not-prove-isolated-bundle');
        }
      }
    }
  }

  /* every renderer must descend from the main pid and run from the isolated app bundle */
  for (const rp of facts.rendererPids || []) {
    const chain = ancestorChain(tree, rp);
    if (!chain || !chain.some((r) => pids.includes(r.pid))) reasons.push('renderer-not-in-tree:' + rp);
    const row = tree.find((r) => r.pid === rp);
    if (rootsOk && (!row || !(row.command.startsWith(exp.appPrefix) || row.command.includes('--app-path=' + exp.appPrefix)))) {
      reasons.push('renderer-not-isolated-app:' + rp);
    }
  }

  /* profile (synthetic HOME) binding, proven by the in-tree renderer's readable env/args.
   * The main process env is only enforced when ps can actually read it. */
  if (exp.home) {
    const rEnv = String(facts.rendererEnv || '');
    const homeMatches = envTokenMatches(rEnv, 'HOME');
    if (!homeMatches.includes(exp.home)) reasons.push('renderer-home-env-mismatch');
    const dHome = envTokenMatches(rEnv, 'ZCODE_DESKTOP_HOME_DIR');
    if (dHome.length && !dHome.includes(exp.home)) reasons.push('renderer-desktop-home-env-mismatch');
    if (dHome.length === 0) notes.push('renderer-desktop-home-env-absent');
    const udd = '--user-data-dir=' + exp.home + '/Library/Application';
    if (inTreeRenderers.length && !inTreeRenderers.some((r) => r.command.includes(udd))) {
      reasons.push('renderer-user-data-dir-mismatch');
    }
    const mainEnv = String(facts.mainEnv || '');
    const mainHome = envTokenMatches(mainEnv, 'HOME');
    if (mainEnv && mainHome.length && !mainHome.includes(exp.home)) reasons.push('main-home-env-mismatch');
    else if (mainEnv && mainHome.length === 0) notes.push('main-env-unreadable');
  }

  const sel = selectPageTargets(facts.pageTargets || []);
  if (!sel.ok) reasons.push('target-' + sel.reason);

  return { ok: reasons.length === 0, reasons, notes, targets: sel.ok ? sel.targets : sel.targets };
}

/* ---- process-fact collectors (side effects: read-only lsof/ps) ---- */

import { execFileSync } from 'node:child_process';

export function lsofListenerPids(port) {
  try {
    const out = execFileSync('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
    return [...new Set(out.split('\n').map((s) => s.trim()).filter(Boolean))].map(Number);
  } catch {
    return [];
  }
}

export function procTreeAll() {
  try {
    const out = execFileSync('ps', ['-eo', 'pid,ppid,command'], { encoding: 'utf8' });
    const lines = out.split('\n').slice(1);
    return parseProcTree(lines.join('\n'));
  } catch {
    return [];
  }
}

export function procEnv(pid) {
  try {
    return execFileSync('ps', ['eww', '-p', String(pid)], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

/* Full fail-closed preflight used before any sampling session. */
export function collectFacts(port, fetchImpl = fetch) {
  const mainPids = lsofListenerPids(port);
  const tree = procTreeAll();
  /* renderers are scoped to THIS instance's tree only — system-wide --type=renderer
   * processes (Chrome, Codex, …) must never enter the verdict. */
  const rendererPids = mainPids.length
    ? tree
        .filter((r) => /--type=renderer(\s|$)/.test(r.command))
        .filter((r) => {
          const chain = ancestorChain(tree, r.pid);
          return !!chain && chain.some((x) => mainPids.includes(x.pid));
        })
        .map((r) => r.pid)
    : [];
  const mainEnv = mainPids.length ? procEnv(mainPids[0]) : '';
  const rendererEnv = rendererPids.length ? procEnv(rendererPids[0]) : '';
  return { port, mainPids, procTree: tree, rendererPids, mainEnv, rendererEnv, pageTargets: [], fetchImpl };
}

export async function fetchPageTargets(port, fetchImpl = fetch) {
  const res = await fetchImpl('http://127.0.0.1:' + port + '/json/list');
  if (!res.ok) throw new Error('json/list HTTP ' + res.status);
  return res.json();
}

export async function preflight(port, expected, log = () => {}) {
  const facts = collectFacts(port);
  facts.pageTargets = await fetchPageTargets(port);
  const verdict = verifyIdentity(facts, expected);
  log('identity', JSON.stringify({ ok: verdict.ok, reasons: verdict.reasons, mainPids: facts.mainPids, rendererPids: facts.rendererPids, targets: verdict.targets }));
  return { facts, verdict };
}
