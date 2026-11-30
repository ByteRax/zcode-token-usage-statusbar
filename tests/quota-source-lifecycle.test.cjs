const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Q = require('../quota-client.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, { primary = false, enabled } = {}) {
  let time = 1700000000000, updates = 0;
  let providerUrl = 'https://openrouter.ai/api/v1';
  const secrets = { sources: { openrouter: { apiKey: 'fixture-management-key' } } };
  if (enabled !== undefined) secrets.sources.openrouter.enabled = enabled;
  const calls = [];
  let client;
  client = Q.createQuotaClient({
    env: {}, now: () => time,
    secretsPath: '/virtual/quota-lifecycle/secrets.json',
    credsPath: '/virtual/quota-lifecycle/credentials.json',
    customCfgPath: '/virtual/quota-lifecycle/provider_config.json',
    readFile(p) {
      if (p.endsWith('secrets.json')) return JSON.parse(JSON.stringify(secrets));
      return { config: { providerConfigRules: { providerRules: [{ providerId: 'or',
        config: { api: { baseUrl: providerUrl },
          access: { apiKey: 'fixture-inference-key' } } }] } } };
    },
    fetchImpl(url, options) {
      let resolve;
      const promise = new Promise(r => { resolve = r; });
      calls.push({ url, options, resolve });
      return promise;
    },
    onUpdate() { updates++; client.view(); client.sourcesConfig(); },
  });
  if (primary) client.noteProvider('or');   // 统一调度器：该 provider 持独立复合源 openrouter:or
  t.after(() => client.dispose());
  return { client, secrets, calls, updates: () => updates,
    setProviderUrl: url => { providerUrl = url; },
    advance: () => { time += 16 * 60 * 1000; } };
}
function answer(call, status = 200) {
  call.resolve({ status, text: async () => JSON.stringify({ data: { total_credits: 20, total_usage: 5 } }) });
}

test('a fixed compound source polls without a pane and invalidates its cached value on remap', async t => {
  const x = fixture(t);
  const currentProvider = 'account:bigmodel-individual-coding-plan';
  x.client.setProviders([currentProvider], ['openrouter:or', 'deepseek:or']);
  assert.equal(x.client.tick(), 1);
  answer(x.calls[0]);
  await flush();
  let view = x.client.view();
  assert.equal(view.active, 'bigmodel');
  assert.deepEqual(view.byProvider, { [currentProvider]: 'bigmodel' });
  assert.equal(view.sources['openrouter:or'].balance.amount, 15);
  assert.equal(view.sources['deepseek:or'], undefined);

  x.advance();
  assert.equal(x.client.tick(), 1);
  x.client.setProviders([currentProvider], ['openrouter:or']);
  assert.equal(x.calls[1].options.signal.aborted, false);
  x.setProviderUrl('https://api.deepseek.com/v1');
  x.client.credentialsChanged();
  view = x.client.view();
  assert.equal(view.sources['openrouter:or'].status, 'unsupported');
  assert.equal(view.sources['openrouter:or'].balance, undefined);
  assert.equal(x.calls[1].options.signal.aborted, true);
  assert.equal(x.client.refreshSource('openrouter:or', true), false);
  answer(x.calls[1]);
  await flush();
  assert.equal(x.client.view().sources['openrouter:or'].balance, undefined);
});

test('the floating refresh can request only the bare source while vendor refresh covers every account', async t => {
  const x = fixture(t);
  x.client.setProviders(['or'], ['openrouter']);
  assert.equal(x.client.tick(), 2);
  x.calls.forEach(call => answer(call));
  await flush();

  assert.equal(x.client.refreshSource('openrouter', true), true);
  assert.equal(x.calls.length, 3);
  answer(x.calls[2]);
  await flush();

  assert.equal(x.client.refreshSource('openrouter'), true);
  assert.equal(x.calls.length, 5);
  x.calls.slice(3).forEach(call => answer(call));
  await flush();
});

for (const primary of [false, true]) {
  test(`explicit disable clears value and rejects late result (primary=${primary})`, async t => {
    const x = fixture(t, { primary });
    x.client.tick(); answer(x.calls[0]); await flush();
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].balance.amount, 15);
    x.client.refreshSource('openrouter');
    x.secrets.sources.openrouter.enabled = false;
    x.client.credentialsChanged(); x.client.tick();
    const before = x.updates();
    answer(x.calls[1]); await flush();
    const v = x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'];
    assert.equal(v.status, 'disabled');
    assert.equal(v.balance, undefined);
    assert.equal(v.fetchedAt, 0);
    assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').status, 'disabled');
    assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, false);
    assert.equal(x.calls[1].options.signal.aborted, true);
    assert.equal(x.updates(), before, 'late success and view/settings never recursively notify');
    x.client.refreshSource('openrouter');
    assert.equal(x.calls.length, 2);
    x.secrets.sources.openrouter.enabled = true;
    x.client.credentialsChanged(); x.client.tick();
    assert.equal(x.calls.length, 3, 're-enable permits a fresh query');
    answer(x.calls[2]); await flush();
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].status, 'ok');
  });
}

for (const enabled of [undefined, true]) {
  test(`deleting management key clears automatic/explicit source (enabled=${enabled})`, async t => {
    const x = fixture(t, { enabled });
    x.client.tick(); answer(x.calls[0]); await flush();
    x.client.refreshSource('openrouter');
    delete x.secrets.sources.openrouter.apiKey;
    x.client.credentialsChanged(); // Must revoke without tick, including when the global switch is off.
    answer(x.calls[1]); await flush();
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].status, 'not_configured');
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].balance, undefined);
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].fetchedAt, 0);
    assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').keyConfigured, false);
    x.client.tick(); assert.equal(x.calls.length, 2);
    x.secrets.sources.openrouter.apiKey = 'replacement-fixture-key';
    x.client.credentialsChanged(); x.client.tick();
    assert.equal(x.calls.length, 3);
    answer(x.calls[2]); await flush();
    assert.equal(x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'].balance.amount, 15);
  });
}

test('view and settings alone revoke deleted credentials without network or callbacks', async t => {
  const x = fixture(t, { primary: true });
  x.client.tick();
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, true);
  answer(x.calls[0]); await flush();
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, false);
  const before = x.updates();
  delete x.secrets.sources.openrouter.apiKey;
  const v = x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'];
  assert.equal(v.status, 'not_configured');
  assert.equal(v.balance, undefined);
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').status, 'not_configured');
  assert.equal(x.calls.length, 1);
  assert.equal(x.updates(), before);
});

test('network failure preserves the last successful value and stale timestamp', async t => {
  const x = fixture(t);
  x.client.tick(); answer(x.calls[0]); await flush();
  const fetchedAt = x.client.view().sources.openrouter.fetchedAt;
  x.advance(); x.client.tick(); answer(x.calls[1], 503); await flush();
  const v = x.client.view().sources[x.client.view().byProvider['or'] || 'openrouter'];
  assert.equal(v.status, 'network_error');
  assert.equal(v.balance.amount, 15);
  assert.equal(v.fetchedAt, fetchedAt);
  assert.equal(v.stale, true);
});

test('writeQuotaSecrets pushes revoked quota immediately, but never fetches with global switch off', () => {
  const source = fs.readFileSync(require.resolve('../inject-main.cjs'), 'utf8');
  const start = source.indexOf('function writeQuotaSecrets(mutate) {');
  const end = source.indexOf('\nfunction handleQuotaSourceRequest', start);
  for (const enabled of [false, true]) {
    const events = [], pushes = [], lastGood = { fixture: true };
    const sandbox = {
      readQuotaSecrets: () => ({ sources: {} }), HERE: '/virtual/runtime',
      path: require('node:path'), fs: { writeFileSync() {}, renameSync() {}, chmodSync() {} },
      LOG() {}, quotaEnabled: () => enabled, quotaDataEnabled: () => enabled,   // v135：writeQuotaSecrets 的补推门控改为 quota||reset 双开关
      quotaClient: { credentialsChanged: () => events.push('changed'), tick: () => events.push('tick'),
        view: () => ({ sources: { openrouter: { status: 'disabled' } } }) },
      lastGoodPayload: lastGood, webContents: { getAllWebContents: () => ['window'] },
      /* 补推基帧由 quotaPushBase 统一取（specs/quota-independent-of-stats.md）；本切片只验「已有快照」这一侧，
       * 无快照时改用空壳的行为见 tests/inject-quota-without-stats.test.cjs */
      quotaPushBase: () => lastGood,
      pushOnce: (wc, payload) => pushes.push(payload), broadcastPluginState: () => events.push('settings'),
    };
    vm.runInNewContext(source.slice(start, end) + '\nwriteQuotaSecrets(sec => { sec.openrouter = {enabled:false}; });', sandbox);
    assert.deepEqual(events, enabled ? ['changed', 'tick', 'settings'] : ['changed', 'settings']);
    assert.equal(pushes.length, enabled ? 1 : 0);
    if (enabled) assert.equal(pushes[0].quota.sources.openrouter.status, 'disabled');
  }
});


test('query busy flags cover start, duplicate guard, failure and pane revocation', async t => {
  const x = fixture(t, { primary: true });
  x.client.tick();
  const id = x.client.view().byProvider.or;
  assert.equal(x.client.view().sources[id].busy, true);
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, true);
  x.client.refreshSource('openrouter');
  assert.equal(x.calls.length, 1, 'same-source refresh cannot start a concurrent request');
  answer(x.calls[0], 503); await flush();
  assert.equal(x.client.view().sources[id].busy, false);
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, false);
  x.client.refreshSource(id);
  assert.equal(x.calls.length, 2);
  x.client.setProviders([]);
  assert.equal(x.calls[1].options.signal.aborted, true);
  assert.equal(x.client.sourcesConfig().find(s => s.id === 'openrouter').busy, false);
  answer(x.calls[1]); await flush();
  assert.equal(x.client.view().sources[id].busy, false);
});
