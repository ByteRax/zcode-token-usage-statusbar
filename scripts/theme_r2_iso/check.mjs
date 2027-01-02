/* Theme R2 isolated instance · standalone identity check (fail closed).
 * Collects PID/process tree, profile (HOME env), port ownership, unique page target;
 * prints JSON evidence; exit 0 only when every field matches the eighth-set constants.
 *
 * Usage: node check.mjs [--port 9405] [--out evidence.json]
 * Side effects: none beyond read-only lsof/ps and /json/list.
 */
import { writeFileSync } from 'node:fs';
import * as identity from './identity.mjs';

async function main() {
  const argv = process.argv.slice(2);
  const portIdx = argv.indexOf('--port');
  const port = portIdx > -1 ? Number(argv[portIdx + 1]) : identity.EXPECTED.port;
  const outIdx = argv.indexOf('--out');
  const { facts, verdict } = await identity.preflight(port, identity.EXPECTED, (tag, msg) => console.error('[' + tag + '] ' + msg));
  const evidence = {
    at: new Date().toISOString(),
    expected: identity.EXPECTED,
    ok: verdict.ok,
    reasons: verdict.reasons,
    targets: verdict.targets,
    mainPids: facts.mainPids,
    rendererPids: facts.rendererPids,
    procTree: facts.procTree.filter((r) => facts.mainPids.includes(r.pid) || facts.rendererPids.includes(r.pid)),
  };
  const text = JSON.stringify(evidence, null, 1);
  if (outIdx > -1) writeFileSync(argv[outIdx + 1], text);
  console.log(text);
  process.exit(verdict.ok ? 0 : 1);
}

main().catch((e) => { console.error('check failed:', e && e.message || e); process.exit(1); });
