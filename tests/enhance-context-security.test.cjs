"use strict";
// v521 issue #553 A09 独立安全集成用例（T11）：VM 切片加载真实 handlePromptEnhanceRequest
// 一族（inject-enhance-context.test.cjs 同款切片），modelPuller 换**真实**
// createModelPuller（记录器 fetchImpl、临时运行目录、dummy 合成 key，参照
// model-puller-enhance.test.cjs 的构造）。覆盖：C02/C06/C07/C09/C13/C15/C16/C17
// 与混载（D06、旧形状逐字段等价）。零真实网络；全部地址为 example.invalid/本地夹具。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

const ROOT = path.join(__dirname, '..');
const MP = require(path.join(ROOT, 'model-puller.cjs'));

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const enhanceAreaBlock = sliceInject('function modelPullerProviderOk(v) {', '\n/* 渠道门控');

const KEY = 'synth-dummy-key';
const CUSTOM_BASE = 'https://relay.example.invalid';
const CUSTOM_URL = CUSTOM_BASE + '/chat/completions';
const ZCODE_BASE = 'https://zcode.z.ai/api/v1/zcode-plan/anthropic';
const ZCODE_URL = ZCODE_BASE + '/v1/messages';
const BIGMODEL_BASE = 'https://open.bigmodel.cn/api/anthropic';
const BIGMODEL_URL = BIGMODEL_BASE + '/v1/messages';
const CANARY = 'SYNTH_A_VISIBLE SYNTH_DUMMY_KEY_DENY';
const routeIdOf = (mode, protocol, base) => JSON.stringify([mode === 'custom' ? 'manual' : 'plan:account:bigmodel-individual-coding-plan', protocol, base]);
const grantsFor = (mode, protocol, ...bases) => Object.fromEntries(bases.map((b) => [routeIdOf(mode, protocol, b), 123]));

function makeContext(over) {
  return Object.assign({ version: 1, requestedTurns: 3, state: 'used', actualTurns: 1, truncated: false,
    messages: [{ role: 'user', content: 'SYNTH_CTX_USER 主按钮改蓝' }, { role: 'assistant', content: 'SYNTH_CTX_ASSISTANT 已改蓝' }] }, over || {});
}

const chatOk = (text) => ({ ok: true, status: 200,
  body: { getReader() { const data = ENC.encode(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { total_tokens: 9 } })); let sent = false;
    return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: data })) }; } } });
const sseOk = (text) => ({ ok: true, status: 200,
  body: { getReader() { const frames = ['data: {"type":"message_start"}\n\n', 'data: {"type":"content_block_start","index":0}\n\n',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"' + text + '"}}\n\n',
    'data: {"type":"content_block_stop","index":0}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n'];
    let i = 0; return { read: async () => (i < frames.length ? { done: false, value: ENC.encode(frames[i++]) } : { done: true }) }; } } });
const ENC = new TextEncoder();

/* 自定义运行时：真实 model-puller + VM 切片主进程。mode:
 * - 'custom'：enhance-provider.json 手动直连（openai-chat-completions）。
 * - 'plan'  ：default 模式 bigmodel 套餐 + runtime 路由（zcode.z.ai 主腿 + open.bigmodel.cn 备腿）
 *             + zcodejwttoken 会话凭据 + GLr location + deviceMid（全部合成、零真实网络）。 */
function makeRuntime(t, { mode = 'custom', grants, config = {}, fetch, enhanceTextError, forceDetailReply } = {}) {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-a09-sec-'));
  t.after(() => fs.rmSync(here, { recursive: true, force: true }));
  const providerCfgPath = path.join(here, 'provider_config.json');
  fs.writeFileSync(providerCfgPath, JSON.stringify({ providerRules: [] }));
  const logs = [];
  const calls = { fetches: [], deliveries: [], fallbackLeg: 0, primaryLeg: 0, glrLeg: 0 };
  let unlock = null;

  if (mode === 'custom') {
    fs.writeFileSync(path.join(here, 'enhance-provider.json'), JSON.stringify({ version: 1, revision: 1, mode: 'custom', source: 'manual', baseUrl: CUSTOM_BASE, protocol: 'openai-chat-completions', model: 'm1', apiKey: KEY }), { mode: 0o600 });
  } else {
    fs.writeFileSync(path.join(here, 'enhance-provider.json'), JSON.stringify({ version: 1, revision: 1, mode: 'default' }), { mode: 0o600 });
    fs.writeFileSync(path.join(here, 'credentials.json'), JSON.stringify({
      'oauth:bigmodel:access_token': 'enc:synth-oauth-token',
      zcodejwttoken: 'synth-zcode-jwt',
      ['project-key-location:v1:' + encodeURIComponent(JSON.stringify(['https://bigmodel.cn', 'bigmodel', 'acct-1', null, 1, 'start']))]: 'enc:' + JSON.stringify({ organizationId: 'org-1', projectId: 'proj-1', apiKeyId: 'key-1' }),
    }), { mode: 0o600 });
    fs.writeFileSync(path.join(here, 'telemetry-state.json'), JSON.stringify({ deviceMid: 'synth-device-mid' }));
    /* 平台段随真实平台：puller 的 GLR_PLATFORM_PREFIX 在 win32 找 windows*、darwin 找 darwin*。 */
    const platDir = (process.platform === 'win32' ? 'windows' : process.platform) + '-test';
    const epDir = path.join(here, 'runtime', 'provider', platDir, '4.0.0', 'endpoint-abc');
    fs.mkdirSync(epDir, { recursive: true });
    fs.writeFileSync(path.join(epDir, 'zcode-builtin.json'), JSON.stringify({ config: { providerConfigRules: { providerRules: [
      { providerId: 'account:bigmodel-individual-coding-plan', config: { api: { baseUrl: ZCODE_BASE } } },
    ] } } }));
  }

  const defaultFetch = async (url, opts) => {
    calls.fetches.push({ url, opts: { headers: opts.headers, body: opts.body, method: opts.method } });
    if (url.indexOf('/access_tokens') >= 0) { calls.glrLeg++; return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { accessToken: 'synth-glr-token', expiresAt: Date.now() + 3600e3 } }), body: { cancel() {} } }; }
    if (url === ZCODE_URL) { calls.primaryLeg++; return fetch && fetch.primary ? fetch.primary(url, opts, calls) : { ok: false, status: 401, text: async () => CANARY, body: { cancel() {} } }; }
    if (url === BIGMODEL_URL) { calls.fallbackLeg++; return fetch && fetch.fallback ? fetch.fallback(url, opts, calls) : sseOk('备用腿成功'); }
    if (url === CUSTOM_URL) { calls.primaryLeg++; return fetch && fetch.primary ? fetch.primary(url, opts, calls) : chatOk('增强后的草稿'); }
    return { ok: false, status: 404, body: { cancel() {} } };
  };
  const fetchImpl = enhanceTextError ? async () => { throw enhanceTextError; } : (fetch && fetch.pending ? (url, opts) => new Promise((resolve, reject) => {
    calls.fetches.push({ url, opts: { headers: opts.headers, body: opts.body, method: opts.method } });
    const fail = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
    if (opts.signal.aborted) return fail();
    opts.signal.addEventListener('abort', fail, { once: true });
    unlock = { resolve, url };
  }) : defaultFetch);

  const rawPuller = MP.createModelPuller({
    customCfgPath: providerCfgPath,
    fetchImpl,
    modelsDevUrl: 'http://models-dev.invalid/models.json',
    modelsDevApiUrl: '',
    credentialsPath: path.join(here, 'credentials.json'),
    decryptValue: (v) => String(v == null ? '' : v).replace(/^enc:/, ''),
    hostVersion: '4.0.0-test',
  });
  /* C16 触达点：真实 enhanceText 会把 fetch 异常吞成 kind:"network" 正常回执——要触达主进程
   * catch（异常 echo 面），包装实例入口让带 context 的调用直接 throw（模拟 puller 之上任何
   * 意外异常）。 */
  const modelPuller = enhanceTextError
    ? Object.assign(Object.create(rawPuller), rawPuller, { enhanceText: async (pid, mid, text, o) => { if (o && o.context) throw enhanceTextError; return rawPuller.enhanceText(pid, mid, text, o); } })
    : forceDetailReply
      ? Object.assign(Object.create(rawPuller), rawPuller, { enhanceText: async (pid, mid, text, o) => { if (o && o.context) return { ok: false, kind: 'balance', detail: forceDetailReply }; return rawPuller.enhanceText(pid, mid, text, o); } })
      : rawPuller;

  const state = { config: Object.assign({ python_path: 'unused-python' }, config) };
  if (grants) state.config.enhance_context = Object.assign({ enabled: true, turns: 3, maxChars: 12000, allowFallback: false }, state.config.enhance_context, { grants });
  const wc = { isDestroyed: () => false };
  const updateConfig = async (rt, changes, py, defaults, merge) => { for (const [k, v] of Object.entries(merge || {})) state.config[k] = JSON.parse(JSON.stringify(v)); return { ok: true, changed: true }; };
  const sandbox = vm.createContext({
    /* 真实平台：readEnhanceProvider 的 POSIX 权限门按 process.platform 走真文件系统的
     * lstat mode——强写 darwin 会让 Windows 实跑（文件无 POSIX 位）恒判 unreadable。 */
    process: { platform: process.platform }, path, fs, URL,
    HERE: here,
    LOG: (...a) => logs.push(a.map(String).join(' ')),
    require: (name) => (name === './plugin-updater.cjs' ? { updateConfig } : require(name)),
    createHash: crypto.createHash,
    readCfgCached: () => state.config,
    pythonArgv: () => ({ exe: state.config.python_path || 'python', pre: [], source: 'stub', epoch: 0 }),   // 主桥切片内的 updateConfig 调用面
    cfgCache: null,
    enhanceEnabled: () => true,
    broadcastPluginState: () => {},
    deliverPluginRequest: (w, requestId, result) => calls.deliveries.push({ requestId, result }),
    modelPuller, modelPullerModule: MP,
    dialog: undefined, BrowserWindow: { fromWebContents: () => null },
    AbortController, setTimeout, clearTimeout,
  });
  vm.runInContext(enhanceAreaBlock + '\nthis.__api = { enhanceContextPolicy, enhanceContextView, resolveEnhanceContextTargets, handleEnhanceContextAction, handlePromptEnhanceRequest, handlePromptEnhanceCancel, addEnhanceHistory, handleEnhanceHistoryAction, enhanceInFlight, enhanceHistory, enhanceContextMetaOf };', sandbox);
  const api = sandbox.__api;
  const deliveryOf = (rid) => { for (let i = calls.deliveries.length - 1; i >= 0; i--) if (calls.deliveries[i].requestId === rid) return calls.deliveries[i].result; return undefined; };
  return { here, api, calls, logs, wc, state, deliveryOf, routeIdOf: (p, b) => routeIdOf(mode, p, b), unlock: () => unlock,
    policy: () => api.enhanceContextPolicy(),
    chatRequest: (over) => Object.assign({ action: mode === 'custom' ? 'prompt-enhance-v2' : 'prompt-enhance', requestId: 'r-' + Math.random().toString(36).slice(2),
      ...(mode === 'custom' ? { revision: 1 } : { providerId: 'account:bigmodel-individual-coding-plan', modelId: 'glm-4.7' }),
      text: '按刚才说的改一下', source: 'chat', contextRevision: api.enhanceContextPolicy().revision }, over || {}) };
}

async function sendAndSettle(rt, req) {
  await rt.api.handlePromptEnhanceRequest(req, rt.wc);
  await settle();
  return rt.deliveryOf(req.requestId);
}

/* ---------- C02：授权后真实 puller 收到原样 context，最终 body 是结构化 JSON ---------- */
test('C02: authorized context request reaches the real puller with a structured single user message', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE) });
  const sent = makeContext();
  const res = await sendAndSettle(rt, rt.chatRequest({ context: sent }));
  assert.equal(rt.calls.fetches.length, 1, 'exactly one fetch leg');
  const leg = rt.calls.fetches[0];
  assert.equal(leg.url, CUSTOM_URL);
  const body = JSON.parse(leg.opts.body);
  assert.equal(body.messages.length, 2, 'system + single structured user message');
  assert.ok(body.messages[0].content.indexOf('CONTEXT-AWARE REWRITE RULES') >= 0, 'context rules appended to system');
  assert.ok(body.messages[0].content.indexOf('HARD RULES') >= 0, 'original hard rules preserved');
  const parsed = JSON.parse(body.messages[1].content.replace(/^Source material \(JSON object\):\n/, '').replace(/\n\nRewrite only currentDraft according to the system rules\.$/, ''));
  assert.deepEqual(parsed.referenceConversation, sent.messages, 'context messages passed through verbatim');
  assert.equal(parsed.currentDraft, '按刚才说的改一下', 'draft passed through verbatim');
  assert.ok(!leg.opts.body.includes('rev1'), 'policy revision never reaches the provider');
  assert.ok(res && res.ok && res.contextMeta, 'success reply carries contextMeta');
  assert.equal(res.contextMeta.route, 'primary');
  assert.equal(res.contextMeta.messageCount, 2);
  assert.equal(res.contextMeta.state, 'used');
});

/* ---------- C06：bigmodel 双路由，主腿 401 → 备用腿未授权：0 fetch + context_unauthorized ---------- */
test('C06: fallback leg without its own grant is never fetched; reply is context_unauthorized', async (t) => {
  const rt = makeRuntime(t, { mode: 'plan', grants: grantsFor('plan', 'anthropic-messages', ZCODE_BASE) });   // 只授主腿
  const res = await sendAndSettle(rt, rt.chatRequest({ context: makeContext() }));
  assert.equal(rt.calls.glrLeg, 1, 'GLr exchange leg ran (credential leg, no draft)');
  assert.equal(rt.calls.primaryLeg, 1, 'primary leg fetched once');
  assert.equal(rt.calls.fallbackLeg, 0, 'unauthorized fallback leg: zero fetches');
  assert.ok(res && res.ok === false && res.kind === 'context_unauthorized', 'fixed-kind refusal');
  assert.equal(res.route, 'fallback', 'refusal names the fallback leg');
  assert.equal(res.detail, undefined, 'no detail on refusal');
  assert.ok(rt.calls.fetches.every(f => !String(f.opts.body).includes('SYNTH_CTX_USER') || f.url === ZCODE_URL), 'draft+history only ever hit the authorized primary');
});

/* ---------- C07：双腿授权 → 两腿同一有界 payload ---------- */
test('C07: with both legs granted the same bounded payload reaches each leg once', async (t) => {
  const rt = makeRuntime(t, { mode: 'plan', grants: grantsFor('plan', 'anthropic-messages', ZCODE_BASE, BIGMODEL_BASE) });
  const res = await sendAndSettle(rt, rt.chatRequest({ context: makeContext() }));
  assert.equal(rt.calls.primaryLeg, 1);
  assert.equal(rt.calls.fallbackLeg, 1);
  const legs = rt.calls.fetches.filter(f => f.url === ZCODE_URL || f.url === BIGMODEL_URL);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].opts.body, legs[1].opts.body, 'identical bounded payload on both legs');
  assert.ok(legs[1].opts.headers['x-api-key'] === 'synth-glr-token', 'fallback leg uses its own leg credential');
  assert.ok(res && res.ok && res.contextMeta && res.contextMeta.route === 'fallback', 'fallback success reports its route');
});

/* ---------- C09：撤销授权 → 在途 abort、迟到回执作废、后续 0 fetch ---------- */
test('C09: revoking grants aborts the in-flight context request; late completion is discarded', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE), fetch: { pending: true } });
  const req = rt.chatRequest({ requestId: 'r-inflight', context: makeContext() });
  const done = rt.api.handlePromptEnhanceRequest(req, rt.wc);
  await settle();
  assert.equal(rt.calls.fetches.length, 1, 'one fetch pending');
  const revoke = { action: 'enhance-context-grant', requestId: 'rv', revoke: true };
  await rt.api.handleEnhanceContextAction(revoke, rt.wc);
  await settle();
  assert.ok(rt.state.config.enhance_context && Object.keys(rt.state.config.enhance_context.grants || {}).length === 0, 'grants cleared');
  await done;
  await settle();
  const res = rt.deliveryOf('r-inflight');
  assert.ok(res && res.ok === false && res.kind === 'cancelled', 'in-flight request cancelled');
  assert.equal(rt.calls.fetches.length, 1, 'no further fetch after revoke');
  assert.ok(!rt.deliveryOf('r-inflight').ok, 'late receipt stays settled');
});

/* ---------- C13：攻击夹具 → 固定码拒绝、零 fetch、无原型污染、无外抛 ---------- */
test('C13: hostile context payloads are rejected with fixed codes, zero network, no prototype pollution', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE) });
  const huge = 'a'.repeat(80001);
  const protoPoison = JSON.parse('{"version":1,"requestedTurns":3,"state":"used","actualTurns":1,"truncated":false,"messages":[{"role":"user","content":"x"},{"role":"assistant","content":"y"}],"__proto__":{"injected":1}}');
  const cases = [
    ['bad role', makeContext({ messages: [{ role: 'system', content: 'x' }, { role: 'assistant', content: 'y' }] }), 'role'],
    ['count mismatch', makeContext({ actualTurns: 1, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] }), 'count'],
    ['non-string content', makeContext({ messages: [{ role: 'user', content: 42 }, { role: 'assistant', content: 'y' }] }), 'content'],
    ['proto own key', protoPoison, 'keys'],
    ['unknown version', makeContext({ version: 2 }), 'version'],
    ['unknown key', Object.assign(makeContext(), { evil: 'x' }), 'keys'],
    ['over-bytes-undominated', makeContext({ messages: [{ role: 'user', content: huge }, { role: 'assistant', content: 'y' }] }), 'size'],   // 3 字节/UTF-16 单元上限下 bytes 分支被 size 支配（20000×3<80000 不可能；80001 chars 必先撞 size）
    ['over-size', makeContext({ messages: [{ role: 'user', content: 'x'.repeat(20001) }, { role: 'assistant', content: 'y' }] }), 'size'],
    ['used+truncated without budget reason', makeContext({ truncated: true }), 'context reason'],   // 主进程 reason 收口先于 puller check，固定码 'context reason'
    ['partial without window_truncated', makeContext({ state: 'partial', reason: undefined, truncated: false }), 'context reason'],
    ['array context', [], 'shape'],
    ['budget too large', makeContext({ messages: [{ role: 'user', content: 'b'.repeat(5500) }, { role: 'assistant', content: 'y'.repeat(5500) }] }), 'budget'],   // 11000 chars ≤ limitChars 但未知容量 8192 下 token 预算不足
  ];
  for (const [name, context, expectedCode] of cases) {
    const req = rt.chatRequest({ requestId: 'atk-' + Math.random().toString(36).slice(2), context, capacityTokens: undefined });
    const res = await sendAndSettle(rt, req);
    assert.ok(res && res.ok === false && res.kind === 'context_invalid', name + ': rejected');
    assert.equal(res.error, expectedCode, name + ': fixed code');
    assert.equal(res.detail, undefined, name + ': no detail');
  }
  assert.equal(rt.calls.fetches.length, 0, 'zero network across all hostile payloads');
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.injected, undefined, 'Object.prototype not polluted');
  assert.equal(typeof {}.hasOwnProperty, 'function');
});

/* ---------- C15b：上游失败回执自带 detail（旧 puller/异常路径）——主进程结算必剥 ---------- */
test('C15b: a failure receipt carrying detail from the puller loses it on a context request', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE), forceDetailReply: CANARY });
  const res = await sendAndSettle(rt, rt.chatRequest({ context: makeContext() }));
  assert.ok(res && res.ok === false, 'failure reply');
  assert.equal(res.detail, undefined, 'detail stripped at settlement');
  assert.ok(!JSON.stringify(res).includes('SYNTH_A_VISIBLE'), 'no canary in receipt');
});

/* ---------- C12（主进程侧）：source 非 chat / 带 form 夹带 context 一律结构性拒绝 ---------- */
test('C12-main: context with a non-chat source or a form is refused with zero network', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE) });
  let res = await sendAndSettle(rt, rt.chatRequest({ source: undefined, context: makeContext() }));
  assert.equal(res.kind, 'context_invalid', 'missing source refused');
  res = await sendAndSettle(rt, rt.chatRequest({ source: 'test', context: makeContext() }));
  assert.equal(res.kind, 'context_invalid', 'test source refused');
  res = await sendAndSettle(rt, rt.chatRequest({ form: { source: 'manual', baseUrl: CUSTOM_BASE, protocol: 'openai-chat-completions', model: 'm1' }, context: makeContext() }));
  assert.equal(res.kind, 'context_invalid', 'form-bearing request refused');
  res = await sendAndSettle(rt, rt.chatRequest({ formApiKey: 'k', context: makeContext() }));
  assert.equal(res.kind, 'context_invalid', 'formApiKey refused');
  assert.equal(rt.calls.fetches.length, 0, 'zero network across all smuggled contexts');
});

/* ---------- 授权动作形状拒绝：任何 URL 形字段一律 invalid request ---------- */
test('grant/save actions refuse URL-shaped fields', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom' });
  for (const extra of [{ url: 'https://evil.example.invalid/x' }, { baseUrl: 'https://evil.example.invalid' }, { target: 'x' }, { form: {} }, { formApiKey: 'k' }]) {
    const req = Object.assign({ action: 'enhance-context-grant', requestId: 'g-' + Math.random().toString(36).slice(2), revoke: false }, extra);
    await rt.api.handleEnhanceContextAction(req, rt.wc);
    await settle();
    assert.equal(rt.deliveryOf(req.requestId).error, 'invalid request', JSON.stringify(extra) + ' refused');
  }
  const save = { action: 'enhance-context-save', requestId: 'sv', policy: { enabled: 'yes' } };
  await rt.api.handleEnhanceContextAction(save, rt.wc);
  await settle();
  assert.equal(rt.deliveryOf('sv').error, 'invalid policy', 'bad policy refused');
  assert.equal(rt.calls.fetches.length, 0);
});

/* ---------- C15：上游 4xx body echo —— 回执/日志/历史零 canary、无 detail ---------- */
test('C15: upstream error body echoing the canary never reaches reply, log or history', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE), fetch: { primary: async (url, opts, calls) => { calls.primaryLeg++; return { ok: false, status: 401, text: async () => CANARY, body: { cancel() {} } }; } } });
  const res = await sendAndSettle(rt, rt.chatRequest({ context: makeContext() }));
  assert.ok(res && res.ok === false, 'failure reply');
  assert.equal(res.detail, undefined, 'no detail on context failure');
  assert.ok(!JSON.stringify(res).includes('SYNTH_A_VISIBLE') && !JSON.stringify(res).includes('SYNTH_DUMMY_KEY_DENY'), 'no canary in reply');
  assert.ok(rt.logs.every(l => !l.includes('SYNTH_A_VISIBLE') && !l.includes('SYNTH_DUMMY_KEY_DENY')), 'no canary in captured LOG');
  const histPath = path.join(rt.here, 'enhance-history.json');
  assert.ok(!fs.existsSync(histPath), 'no history persisted by the main process');
});

/* ---------- C16：异常 message echo —— 主进程 catch 固定串、无 detail ---------- */
test('C16: an exception message carrying the canary is reduced to a fixed string', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE), enhanceTextError: new Error('gateway said: ' + CANARY) });
  const res = await sendAndSettle(rt, rt.chatRequest({ context: makeContext() }));
  assert.ok(res && res.ok === false && res.kind === 'network', 'network-kind failure');
  assert.equal(res.error, 'enhance failed', 'fixed phrase');
  assert.equal(res.detail, undefined, 'no exception message leaked');
  assert.ok(rt.logs.some(l => l.indexOf('prompt enhance failed (context)') >= 0), 'log uses the fixed context string');
  assert.ok(rt.logs.every(l => !l.includes('SYNTH_A_VISIBLE')), 'no canary in log');
});

/* ---------- C17：历史落盘键集合 == 白名单、无 raw context ---------- */
test('C17: history persistence keeps only whitelisted keys and bounded context meta', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE) });
  const add = (record) => { rt.api.addEnhanceHistory(record); return rt.api.enhanceHistory[0]; };
  const good = add({ requestId: 'h1', source: 'chat', providerName: 'p', modelId: 'm', originalText: 'd', enhancedText: 'e', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, createdAt: '2026-11-30T00:00:00Z', durationMs: 12,
    context: { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 120, truncated: true },
    rawHistory: 'SYNTH_RAW_CONTEXT_DENY', messages: [{ role: 'user', content: 'SYNTH_RAW_DENY' }], scope: '/home/user/secret' });
  assert.deepEqual(Object.keys(good).sort(), ['context', 'createdAt', 'durationMs', 'enhancedText', 'id', 'modelId', 'originalText', 'providerName', 'requestId', 'source', 'status', 'usage']);
  assert.deepEqual(Object.keys(good.context).sort(), ['actualTurns', 'contextChars', 'messageCount', 'mode', 'requestedTurns', 'state', 'truncated']);
  const badState = add({ requestId: 'h2', source: 'chat', providerName: 'p', modelId: 'm', originalText: 'd', enhancedText: 'e', createdAt: '2026-11-30T00:00:00Z', context: { mode: 'context', state: 'empty', requestedTurns: 3, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false } });
  assert.equal(badState.context, undefined, 'inconsistent meta omitted entirely');
  const testRec = add({ requestId: 'h3', source: 'test', providerName: 'p', modelId: 'm', originalText: 'd', enhancedText: 'e', createdAt: '2026-11-30T00:00:00Z', context: { mode: 'context', state: 'used', requestedTurns: 1, actualTurns: 1, messageCount: 2, contextChars: 5, truncated: false } });
  assert.equal(testRec.context, undefined, 'test source never persists context meta');
  await settle();
  const histPath = path.join(rt.here, 'enhance-history.json');
  assert.ok(fs.existsSync(histPath), 'history file written');
  const raw = fs.readFileSync(histPath, 'utf8');
  assert.ok(!raw.includes('SYNTH_RAW_CONTEXT_DENY') && !raw.includes('SYNTH_RAW_DENY') && !raw.includes('/home/user/secret'), 'no raw context/scope on disk');
  const onDisk = JSON.parse(raw);
  assert.ok(onDisk.every(r => !r.messages && !r.rawHistory), 'no message arrays on disk');
});

/* ---------- D06：旧 puller（capability≠1）带 context 请求被拒，零网络 ---------- */
test('D06: an old puller without contextCapability refuses context requests with zero network', async (t) => {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-a09-old-'));
  t.after(() => fs.rmSync(here, { recursive: true, force: true }));
  fs.writeFileSync(path.join(here, 'provider_config.json'), JSON.stringify({ providerRules: [] }));
  fs.writeFileSync(path.join(here, 'enhance-provider.json'), JSON.stringify({ version: 1, revision: 1, mode: 'custom', source: 'manual', baseUrl: CUSTOM_BASE, protocol: 'openai-chat-completions', model: 'm1', apiKey: KEY }), { mode: 0o600 });
  const calls = { fetches: [], deliveries: [] };
  const oldPuller = { enhanceProviderVersion: 1, contextCapability: 0, resolveEnhanceHost: () => null,
    enhanceText: async () => ({ ok: true, text: 'x' }) };
  const state = { config: { python_path: 'unused-python', enhance_context: { enabled: true, turns: 3, maxChars: 12000, allowFallback: false, grants: { [JSON.stringify(['manual', 'openai-chat-completions', CUSTOM_BASE])]: 1 } } } };
  const sandbox = vm.createContext({
    /* 真实平台：readEnhanceProvider 的 POSIX 权限门按 process.platform 走真文件系统的
     * lstat mode——强写 darwin 会让 Windows 实跑（文件无 POSIX 位）恒判 unreadable。 */
    process: { platform: process.platform }, path, fs, URL, HERE: here,
    LOG: () => {}, require: (name) => (name === './plugin-updater.cjs' ? { updateConfig: async () => ({ ok: true }) } : require(name)),
    createHash: crypto.createHash, readCfgCached: () => state.config, cfgCache: null,
    enhanceEnabled: () => true, broadcastPluginState: () => {},
    deliverPluginRequest: (w, requestId, result) => calls.deliveries.push({ requestId, result }),
    modelPuller: oldPuller, modelPullerModule: null,
    dialog: undefined, BrowserWindow: { fromWebContents: () => null }, AbortController, setTimeout, clearTimeout,
  });
  vm.runInContext(enhanceAreaBlock + '\nthis.__api = { enhanceContextPolicy, handlePromptEnhanceRequest };', sandbox);
  const req = { action: 'prompt-enhance-v2', requestId: 'old-1', revision: 1, text: '草稿', source: 'chat', context: makeContext(), contextRevision: sandbox.__api.enhanceContextPolicy().revision };
  await sandbox.__api.handlePromptEnhanceRequest(req, { isDestroyed: () => false });
  await settle();
  const res = calls.deliveries.find(d => d.requestId === 'old-1').result;
  assert.equal(res.kind, 'context_unsupported', 'fixed refusal code');
  assert.equal(calls.fetches.length, 0, 'zero network');
});

/* ---------- 旧形状请求与 v344 逐字节等价（真实 puller，无 context） ---------- */
test('legacy shape: no context keeps the v344 body byte-equivalent (no rules addendum, JSON-string user content)', async (t) => {
  const rt = makeRuntime(t, { mode: 'custom', grants: grantsFor('custom', 'openai-chat-completions', CUSTOM_BASE) });
  const res = await sendAndSettle(rt, { action: 'prompt-enhance-v2', requestId: 'legacy-1', revision: 1, text: '只发草稿', source: 'chat', contextRevision: rt.policy().revision });
  assert.equal(rt.calls.fetches.length, 1);
  const body = JSON.parse(rt.calls.fetches[0].opts.body);
  assert.ok(!body.messages[0].content.includes('CONTEXT-AWARE REWRITE RULES'), 'no context rules without context');
  assert.equal(body.messages[1].content, 'User draft (JSON string):\n"只发草稿"\n\nEnhance the draft into a clearer, more specific prompt.', 'v344 user content verbatim');
  assert.ok(res && res.ok && res.contextMeta === undefined, 'no contextMeta on legacy success');
});
