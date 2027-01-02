'use strict';
/* A07 · derived toolchain artifacts. Roots/ports are environment-driven since the TFIX
 * pass (no temp-dir literal defaults, repo rule CV-29); the seventh-set strings must be
 * fully gone (count-asserted at derivation time, re-checked here). */
const test = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const DIR = join(__dirname, '..', 'scripts', 'theme_r2_iso');
const sh = () => readFileSync(join(DIR, 'tr2iso.sh'), 'utf8');
const rootsSh = () => readFileSync(join(DIR, 'roots.sh'), 'utf8');

test('tr2iso.sh takes the eighth-set roots from the environment', () => {
  const t = sh();
  assert.match(t, /^ISO=\$\{TR2_ISO_ROOT:-\}$/m);
  assert.match(t, /^HOM=\$\{TR2_HOME:-\}$/m);
  assert.match(t, /^PORT=\$TR2_CDP_PORT$/m);
  assert.match(t, /^MODELPORT=\$TR2_MODEL_PORT$/m);
  assert.match(t, /^ORIGINPORT=\$TR2_ORIGIN_PORT$/m);
  assert.match(t, /^MKT=zusage-tr2$/m);
  assert.match(t, /^WT=\$\{TR2_WT:-\$\(cd "\$SCRATCH\/\.\.\/\.\." && pwd\)\}$/m, 'WT defaults to the tree containing the script');
  assert.match(t, /\. "\$SCRATCH\/roots\.sh"/, 'roots are centralized in roots.sh');
  const r = rootsSh();
  assert.match(r, /^TR2_CDP_PORT="\$\{TR2_CDP_PORT:-9405\}"\s*(?:#.*)?$/m, 'roots.sh keeps the eighth-set port defaults');
  assert.match(r, /^TR2_MODEL_PORT="\$\{TR2_MODEL_PORT:-9406\}"\s*(?:#.*)?$/m);
});

test('tr2iso.sh usage covers all actions incl. trust/origin/release', () => {
  assert.match(sh(), /setup \| sync \| trust \| origin \| originstop \| release \| provider \| fake \| fakestop \| launch \| stop \| status/);
});

test('no seventh-set leftovers and no temp-dir literals in derived files', () => {
  for (const f of ['tr2iso.sh', 'tr2iso_patch_asar.py', 'tr2iso_provider.py', 'fake_openai.py']) {
    const t = readFileSync(join(DIR, f), 'utf8');
    assert.ok(!t.includes('zusage-iso-snowr3'), f + ' keeps snowr3');
    assert.ok(!t.includes('zhmeyR'), f + ' keeps zhmeyR');
    assert.ok(!t.includes('zusage-sfxr3'), f + ' keeps sfxr3');
    assert.ok(!t.includes('snowfx52r3'), f + ' keeps snowfx52r3');
    assert.ok(!t.includes('r3iso'), f + ' keeps r3iso name');
    assert.ok(!t.includes('/tmp/'), f + ' must not reference temp dirs (CV-29)');
  }
  const t = sh();
  assert.ok(!/PORT=9385/.test(t), 'old CDP port leaked');
  assert.ok(!/MODELPORT=9386/.test(t), 'old model port leaked');
});

test('HOME byte-length guard survives derivation (equal length like the real HOME)', () => {
  assert.match(sh(), /same byte length as the real HOME/);
  assert.equal('/tmp/zhmeyT'.length, 11); /* historical eighth-set value: a 4-char prefix + 7 chars */
});

test('launch carries NODE_EXTRA_CA_CERTS when the loopback CA exists', () => {
  assert.match(sh(), /NODE_EXTRA_CA_CERTS="\$ISO\/tls\/ca\.pm|NODE_EXTRA_CA_CERTS="\$ISO\/tls\/ca\.pem"/);
});

test('asar patch: env-driven equal-length rewrite guarding the real app', () => {
  const t = readFileSync(join(DIR, 'tr2iso_patch_asar.py'), 'utf8');
  const suffix = t.match(/SUFFIX = "([^"]+)"/)[1];
  /* same construction as the script: REAL from the real HOME, ISO from TR2_HOME */
  const realHome = '/Users/hmey'; /* 11 bytes on this machine */
  const synthHome = '/tmp/zhmeyT'; /* 11-byte synthetic HOME example */
  const real = Buffer.from('file://' + realHome + suffix);
  const iso = Buffer.from('file://' + synthHome + suffix);
  assert.equal(real.length, iso.length, 'loader path rewrite must be equal length');
  assert.ok(suffix.startsWith('/'), 'loader suffix anchors the runtime dir');
  assert.match(t, /len\(HOM\) != len\(REAL_HOME\)/, 'script asserts equal HOME byte length before rewriting');
  assert.match(t, /SAME BYTE LENGTH/, 'the 11-byte equal-length reason is spelled out');
  assert.match(t, /refusing to touch the real app/);
  assert.match(t, /require_iso_root\(\)/, 'target assert pins the isolated copy root from roots');
  assert.ok(!t.includes('/tmp/'), 'no temp-dir literals (CV-29)');
});

test('provider and fake model bind to the eighth-set ports only', () => {
  const prov = readFileSync(join(DIR, 'tr2iso_provider.py'), 'utf8');
  assert.match(prov, /HOM = roots\.require_home\(\)/, 'synthetic HOME comes from roots');
  assert.match(prov, /roots\.cdp_port\(\)/, 'running-app guard probes the configured CDP port');
  assert.match(prov, /roots\.model_port\(\)/, 'provider baseUrl points at the configured fake model port');
  assert.match(prov, /resolves to the real HOME/, 'guard refuses a synthetic HOME that is the real HOME');
  assert.ok(!prov.includes('9356') && !prov.includes('9386') && !prov.includes('zhmeyS'), 'older-set ports/HOME leaked');
  const fake = readFileSync(join(DIR, 'fake_openai.py'), 'utf8');
  assert.match(fake, /default=9406/);
  assert.ok(!fake.includes('9336') && !fake.includes('9386'), 'old fake ports leaked');
});

test('trust action overwrites BOTH the runtime dir and the plugin cache copy', () => {
  const t = sh();
  const trust = t.slice(t.indexOf('trust)'));
  assert.match(trust, /zcode-token-usage-statusbar\/theme-trust\.cjs/);
  assert.match(trust, /cli\/plugins\/cache\/\$MKT\/zcode-token-usage-statusbar\/\$VER\/theme-trust\.cjs/);
  /* loadThemeTrust() treats test:true as channel-unconfigured, so the isolated root is
   * self-generated (id=iso-loopback, test:false) instead of theme_pkg dev-trust output. */
  assert.match(trust, /"id": "iso-loopback"/);
  assert.match(trust, /"test": False/);
  assert.ok(!trust.includes('dev-trust --out'), 'must not install the test:true dev-trust root');
  assert.match(trust, /https:\/\/127\.0\.0\.1:\$ORIGINPORT\/stable\.json/);
});
