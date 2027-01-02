/* roots.mjs — single source of truth for the theme-r2 isolated-instance roots and ports.
 *
 * Root paths come ONLY from the environment: repo convention CV-29 forbids hardcoded
 * temp-dir paths in scripts/**, and mktemp self-provisioning cannot guarantee the
 * equal-length HOME contract (the asar loader file:// path is rewritten in place at
 * equal byte length), so missing roots resolve to null and every consumer fails
 * closed instead of guessing. Ports fall back to the eighth-set defaults.
 */
import { realpathSync } from 'node:fs';

function intEnv(name, dflt) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(name + ' must be a positive integer, got: ' + raw);
  return n;
}

export function cdpPort() { return intEnv('TR2_CDP_PORT', 9405); }
export function modelPort() { return intEnv('TR2_MODEL_PORT', 9406); }
export function inspectorPort() { return intEnv('TR2_INSPECTOR_PORT', 9407); }
export function originPort() { return intEnv('TR2_ORIGIN_PORT', 8471); }

/* Synthetic HOME of the isolated instance (TR2_HOME), as given — deliberately NOT
 * realpath'd: the renderer env shows the literal value passed at launch. */
export function home() { return process.env.TR2_HOME || null; }

/* Isolated app-copy root (TR2_ISO_ROOT); the instance app lives at <root>/ZCode.app. */
export function isoRoot() { return process.env.TR2_ISO_ROOT || null; }

/* App bundle prefix as process commands show it (realpath'd when the copy exists,
 * because macOS exposes the resolved temp path in ps output). */
export function appPrefix() {
  const root = isoRoot();
  if (!root) return null;
  const asGiven = root.replace(/\/+$/, '') + '/ZCode.app/';
  try { return realpathSync(root + '/ZCode.app') + '/'; } catch { return asGiven; }
}

export function runtimeDir() {
  const h = home();
  return h ? h + '/.zcode/zcode-token-usage-statusbar' : null;
}

export function tlsDir() {
  const root = isoRoot();
  return root ? root.replace(/\/+$/, '') + '/tls' : null;
}
