'use strict';
/* A07 · isolated-instance identity verification (pure logic, fail closed). */
const test = require('node:test');
const assert = require('node:assert');

const mod = require('../scripts/theme_r2_iso/identity.mjs');

const EXP = {
  port: 9405,
  modelPort: 9406,
  home: '/tmp/zhmeyT',
  appPrefix: '/private/tmp/zt/ZCode.app/',
  runtimeDir: '/tmp/zhmeyT/.zcode/zcode-token-usage-statusbar',
};

function goodFacts(over = {}) {
  return {
    port: 9405,
    mainPids: [100],
    procTree: [
      { pid: 1, ppid: 0, command: 'launchd' },
      { pid: 100, ppid: 1, command: '/private/tmp/zt/ZCode.app/Contents/MacOS/ZCode' },
      { pid: 200, ppid: 100, command: '/private/tmp/zt/ZCode.app/Contents/Frameworks/ZCode Helper (Renderer).app/Contents/MacOS/ZCode Helper (Renderer) --type=renderer --user-data-dir=/tmp/zhmeyT/Library/Application Support/ZCode --app-path=/private/tmp/zt/ZCode.app/Contents/Resources/app.asar' },
    ],
    rendererPids: [200],
    mainEnv: '/private/tmp/zt/ZCode.app/Contents/MacOS/ZCode HOME=/tmp/zhmeyT ZCODE_DESKTOP_HOME_DIR=/tmp/zhmeyT PATH=/usr/bin',
    rendererEnv: 'Helper HOME=/tmp/zhmeyT ZCODE_DESKTOP_HOME_DIR=/tmp/zhmeyT PATH=/usr/bin',
    pageTargets: [{ type: 'page', url: 'https://zcode.local/app', targetId: 't1' }],
    ...over,
  };
}

test('identity passes on a fully matching fake', () => {
  const v = mod.verifyIdentity(goodFacts(), EXP);
  assert.deepEqual(v.reasons, []);
  assert.equal(v.ok, true);
});

test('port mismatch fails closed', () => {
  const v = mod.verifyIdentity(goodFacts({ port: 9229 }), EXP);
  assert.equal(v.ok, false);
  assert.ok(v.reasons.some((r) => r.startsWith('port-mismatch')));
});

test('real host debugging port 9229 as expected value is rejected', () => {
  const v = mod.verifyIdentity(goodFacts(), { ...EXP, port: 9229 });
  assert.equal(v.ok, false);
  assert.ok(v.reasons.includes('forbidden-real-host-port'));
});

test('ambiguous cdp listener fails closed', () => {
  const v = mod.verifyIdentity(goodFacts({ mainPids: [100, 101] }), EXP);
  assert.ok(v.reasons.some((r) => r.startsWith('cdp-listener-ambiguous')));
});

test('main pid missing from tree fails closed', () => {
  const v = mod.verifyIdentity(goodFacts({ procTree: goodFacts().procTree.slice(2) }), EXP);
  assert.ok(v.reasons.some((r) => r.startsWith('main-pid-not-in-tree')));
});

test('main binary outside the isolated app copy fails closed', () => {
  const tree = goodFacts().procTree;
  tree[1].command = '/Applications/ZCode.app/Contents/MacOS/ZCode';
  const v = mod.verifyIdentity(goodFacts({ procTree: tree }), EXP);
  assert.ok(v.reasons.some((r) => r.startsWith('main-not-isolated-app')));
});

test('unreadable main argv (p_comm fallback) is proven via renderer --app-path', () => {
  const tree = goodFacts().procTree;
  tree[1].command = 'ZCode     '; /* LaunchServices start: ps shows p_comm only */
  const ok = mod.verifyIdentity(goodFacts({ procTree: tree }), EXP);
  assert.equal(ok.ok, true);
  assert.ok(ok.notes.includes('main-args-unreadable'));
  const foreign = JSON.parse(JSON.stringify(tree));
  foreign[2].command = foreign[2].command.replaceAll('/private/tmp/zt/', '/Applications/X/');
  const bad = mod.verifyIdentity(goodFacts({ procTree: foreign }), EXP);
  assert.ok(bad.reasons.some((r) => r.startsWith('renderer-not-isolated-app') || r.startsWith('renderer-app-path')));
});

test('renderer whose ancestry leaves the tree fails closed', () => {
  const tree = goodFacts().procTree;
  tree[2].ppid = 1; /* renderer reparented outside */
  const v = mod.verifyIdentity(goodFacts({ procTree: tree }), EXP);
  assert.ok(v.reasons.some((r) => r.startsWith('renderer-not-in-tree')));
});

test('renderer from another app bundle fails closed', () => {
  const tree = goodFacts().procTree;
  tree[2].command = '/Applications/ZCode.app/Contents/Frameworks/ZCode Helper (Renderer).app/Contents/MacOS/ZCode Helper (Renderer) --type=renderer';
  const v = mod.verifyIdentity(goodFacts({ procTree: tree }), EXP);
  assert.ok(v.reasons.some((r) => r.startsWith('renderer-not-isolated-app')));
});

test('renderer HOME env missing fails closed', () => {
  const v = mod.verifyIdentity(goodFacts({ rendererEnv: 'Helper PATH=/usr/bin' }), EXP);
  assert.ok(v.reasons.includes('renderer-home-env-mismatch'));
});

test('ZCODE_DESKTOP_HOME_DIR alone does not satisfy the HOME check (substring trap)', () => {
  const v = mod.verifyIdentity(goodFacts({ rendererEnv: 'Helper ZCODE_DESKTOP_HOME_DIR=/tmp/zhmeyT PATH=/usr/bin' }), EXP);
  assert.ok(v.reasons.includes('renderer-home-env-mismatch'));
});

test('wrong ZCODE_DESKTOP_HOME_DIR fails closed even with right HOME', () => {
  const v = mod.verifyIdentity(goodFacts({ rendererEnv: 'Helper HOME=/tmp/zhmeyT ZCODE_DESKTOP_HOME_DIR=/Users/hmey PATH=/usr/bin' }), EXP);
  assert.ok(v.reasons.includes('renderer-desktop-home-env-mismatch'));
});

test('renderer --user-data-dir must point into the synthetic HOME', () => {
  const tree = goodFacts().procTree;
  tree[2].command = tree[2].command.replace('--user-data-dir=/tmp/zhmeyT/', '--user-data-dir=/Users/hmey/');
  const v = mod.verifyIdentity(goodFacts({ procTree: tree }), EXP);
  assert.ok(v.reasons.includes('renderer-user-data-dir-mismatch'));
});

test('readable-but-wrong main HOME env fails closed; unreadable main env is a note only', () => {
  const wrong = mod.verifyIdentity(goodFacts({ mainEnv: 'CMD HOME=/Users/hmey PATH=/bin' }), EXP);
  assert.ok(wrong.reasons.includes('main-home-env-mismatch'));
  const unreadable = mod.verifyIdentity(goodFacts({ mainEnv: 'ZCode     ' }), EXP);
  assert.ok(unreadable.notes.includes('main-env-unreadable'));
  assert.equal(unreadable.ok, true);
});

test('target problems are surfaced through verifyIdentity', () => {
  const v1 = mod.verifyIdentity(goodFacts({ pageTargets: [] }), EXP);
  assert.ok(v1.reasons.some((r) => r === 'target-no-page-target'));
  const v2 = mod.verifyIdentity(goodFacts({ pageTargets: [{ type: 'page', url: 'https://a', targetId: '1' }, { type: 'page', url: 'https://b', targetId: '2' }] }), EXP);
  assert.ok(v2.reasons.some((r) => r === 'target-multiple-page-targets'));
});

test('parseProcTree parses ps output rows', () => {
  const rows = mod.parseProcTree('  100   1 /App/ZCode\n  200 100 /App/Helper --type=renderer\njunk\n');
  assert.deepEqual(rows, [
    { pid: 100, ppid: 1, command: '/App/ZCode' },
    { pid: 200, ppid: 100, command: '/App/Helper --type=renderer' },
  ]);
});

test('extractEnvToken finds token-bounded HOME only', () => {
  const env = 'CMD ZCODE_DESKTOP_HOME_DIR=/tmp/zhmeyT HOME=/tmp/zhmeyT X=1';
  assert.equal(mod.extractEnvToken(env, 'HOME'), '/tmp/zhmeyT');
  assert.equal(mod.extractEnvToken(env, 'ZCODE_DESKTOP_HOME_DIR'), '/tmp/zhmeyT');
  assert.equal(mod.extractEnvToken('CMD AHOME=/tmp/zhmeyT', 'HOME'), null);
});

test('ancestorChain returns null on cycles', () => {
  const rows = [
    { pid: 5, ppid: 6, command: 'a' },
    { pid: 6, ppid: 5, command: 'b' },
  ];
  assert.equal(mod.ancestorChain(rows, 5), null);
});
