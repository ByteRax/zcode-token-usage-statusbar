"use strict";
/* 自动建议主进程通道（handlePromptSuggestRequest / suggest-context-consent）：
 * 授权链零网络、重复 ID 防御、取消、结算前复读、失败回执不带 detail、输入校验与保结尾截断。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

const enhanceAreaBlock = sliceInject('function modelPullerProviderOk(v) {', '\nmodule.exports = { id:', { file: 'domain-enhance.cjs' });
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

function makeRuntime(t, opts = {}) {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-suggest-'));
  t.after(() => fs.rmSync(here, { recursive: true, force: true }));
  if (opts.provider) fs.writeFileSync(path.join(here, 'enhance-provider.json'), JSON.stringify(opts.provider), { mode: 0o600 });
  const calls = { deliveries: [], logs: [], suggests: [], enhances: [], routes: [], updates: [], broadcasts: 0 };
  const state = { base: 'https://api.example.invalid', config: Object.assign({ python_path: 'unused-python' }, opts.config ? JSON.parse(JSON.stringify(opts.config)) : {}) };
  let resolveInFlight = null;
  const wc = { isDestroyed: () => false, once() { }, removeListener() { } };

  const modelPuller = {
    enhanceProviderVersion: 1,
    contextCapability: opts.contextCapability === undefined ? 1 : opts.contextCapability,
    enhanceText: (providerId, model, text, o) => {
      calls.enhances.push({ providerId, model, text, opts: o });
      return new Promise(() => { });   // 手动增强挂起：验证建议开关不波及它
    },
    suggestNextPrompt: (providerId, model, turns, o) => {
      calls.suggests.push({ providerId, model, turns, opts: o });
      if (opts.suggestImpl) return opts.suggestImpl(providerId, model, turns, o);
      return new Promise((resolve) => { resolveInFlight = resolve; });
    },
    ...(opts.contextCapability === undefined || opts.contextCapability === 1 ? {
      enhanceContextRoutes: (providerId) => {
        calls.routes.push({ providerId });
        return { ok: true, account: 'plan:' + providerId, protocol: 'anthropic-messages',
                 routes: [{ base: state.base, url: state.base + '/v1/messages', route: 'primary' }], capacityTokens: 100000 };
      },
    } : {}),
  };
  const updateConfig = async (runtime, changes, python, defaults, merge) => {
    calls.updates.push(merge || {});
    if (opts.updateFails) throw new Error('config update failed');
    for (const [k, v] of Object.entries(merge || {})) state.config[k] = JSON.parse(JSON.stringify(v));
    return { ok: true, changed: true };
  };

  const sandbox = vm.createContext({
    process: { platform: process.platform },
    path, fs, URL,
    HERE: here,
    LOG: (...a) => calls.logs.push(a.join(' ')),
    pluginUpdaterModule: () => ({ updateConfig }),
    createHash: crypto.createHash,
    readCfgCached: () => state.config,
    pythonArgv: () => ({ exe: 'python3', pre: [], source: 'stub', epoch: 0 }),
    invalidateCfgCache: () => { },
    enhanceEnabled: () => true,
    suggestEnabled: () => opts.suggestEnabled !== false,
    broadcastPluginState: () => { calls.broadcasts++; },
    deliverPluginRequest: (target, requestId, result) => calls.deliveries.push({ requestId, result }),
    modelPullerNow: () => modelPuller,
    modelPullerModuleNow: () => ({
      enhanceContextCheck: () => ({ ok: true, budget: { limitTokens: 1000, historyTokens: 10 } }),
      enhanceContextFixedTokens: () => 321,
    }),
    dialog: undefined, BrowserWindow: { fromWebContents: () => null }, execFile: () => ({ stdin: { on() { }, end() { } } }),
    AbortController, setTimeout, clearTimeout,
  });
  vm.runInContext(enhanceAreaBlock + '\nthis.__api = { enhanceContextPolicy, resolveEnhanceContextTargets, handlePromptSuggestRequest, handleSuggestContextAction, handlePromptEnhanceCancel, handlePromptEnhanceRequest, setSuggestEnabled, suggestContextView, enhanceInFlight };', sandbox);
  const api = sandbox.__api;
  const rt = {
    api, calls, state, wc, here,
    resolveInFlight: () => resolveInFlight,
    reply: (requestId) => { for (let i = calls.deliveries.length - 1; i >= 0; i--) if (calls.deliveries[i].requestId === requestId) return calls.deliveries[i]; return undefined; },
    /* 授权当前目标路由（grants）+ 用途授权 */
    authorize() {
      const resolved = api.resolveEnhanceContextTargets({ providerId: 'prov1', modelId: 'm1' });
      state.config.enhance_context = Object.assign({ enabled: true, turns: 3, maxChars: 12000, allowFallback: false }, state.config.enhance_context || {}, {
        enabled: true,
        grants: Object.fromEntries(resolved.targets.map((x) => [x.id, 1])),
      });
      state.config.suggest_context = { autoConsent: true };
      return resolved;
    },
    req(over) {
      const policy = api.enhanceContextPolicy();
      return Object.assign({
        action: 'prompt-suggest', requestId: 'sg-1', providerId: 'prov1', modelId: 'm1', lang: 'zh-CN',
        contextRevision: policy.revision,
        turns: [{ role: 'user', content: '修一下这个 bug' }, { role: 'assistant', content: '已修复，要跑测试吗？' }],
      }, over || {});
    },
  };
  return rt;
}

test('C07: without the auto-suggest purpose consent there is zero network traffic', async (t) => {
  const rt = makeRuntime(t);
  rt.state.config.enhance_context = { enabled: true, turns: 3, maxChars: 12000, allowFallback: false, grants: {} };
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  assert.equal(rt.calls.suggests.length, 0, '未授权零模型请求');
  assert.equal(rt.reply('sg-1').result.kind, 'context_consent_required');
});

test('C09b: v744 semantics — enabled authorizes all pre-resolved routes even with empty grants', async (t) => {
  const rt = makeRuntime(t);
  rt.state.config.enhance_context = { enabled: true, turns: 3, maxChars: 12000, allowFallback: false, grants: {} };
  rt.state.config.suggest_context = { autoConsent: true };
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  assert.equal(rt.calls.suggests.length, 1, 'enabled 即授权（与增强通道同规则），空 grants 不再拦建议');
  const o = rt.calls.suggests[0].opts;
  assert.equal(await o.contextGuard({ url: 'https://api.example.invalid/v1/messages' }), true, '预解析路由放行');
  assert.equal(await o.contextGuard({ url: 'https://unknown.example.invalid/v1/messages' }), false, '未知 URL 仍拒');
});

test('C11: a stale policy revision or a disabled policy refuses before any network call', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req({ contextRevision: 'stale-revision' }), rt.wc);
  assert.equal(rt.calls.suggests.length, 0);
  assert.equal(rt.reply('sg-1').result.kind, 'context_changed');

  const off = makeRuntime(t);
  off.authorize();
  off.state.config.enhance_context.enabled = false;
  await off.api.handlePromptSuggestRequest(off.req(), off.wc);
  assert.equal(off.calls.suggests.length, 0);
  assert.equal(off.reply('sg-1').result.kind, 'context_policy_disabled', '策略未启用必须是可区分的码（渲染端据此给出可操作提示）');
});

test('I06c: turning the suggest switch off spares a context-carrying manual enhance in-flight', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  const policy = rt.api.enhanceContextPolicy();
  const context = { version: 1, requestedTurns: 3, state: 'used', actualTurns: 1, truncated: false,
    messages: [{ role: 'user', content: 'SYNTH_USER' }, { role: 'assistant', content: 'SYNTH_ASSISTANT' }] };
  /* 带上下文的手动增强（source:chat 走完整授权链）：它是「改回全量中止」这一回归的区分场景 */
  await rt.api.handlePromptEnhanceRequest({
    action: 'prompt-enhance', requestId: 'enh-1', providerId: 'prov1', modelId: 'm1', text: 'draft text',
    source: 'chat', context: context, contextRevision: policy.revision,
  }, rt.wc);
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  const enhanceSignal = rt.calls.enhances[0].opts.signal;
  const suggestSignal = rt.calls.suggests[0].opts.signal;
  assert.equal(rt.calls.enhances.length, 1, '手动增强在途（含上下文）');
  assert.ok(rt.calls.enhances[0].opts.context, '夹具确为带上下文的增强');
  await rt.api.setSuggestEnabled(false, rt.wc, 'toggle-2');
  assert.equal(suggestSignal.aborted, true, '建议在途被中止');
  assert.equal(enhanceSignal.aborted, false, '带上下文的手动增强不受建议开关牵连');
});

test('I06b: turning the suggest switch off aborts the in-flight request in the main process', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  const signal = rt.calls.suggests[0].opts.signal;
  assert.equal(signal.aborted, false);
  await rt.api.setSuggestEnabled(false, rt.wc, 'toggle-1');
  assert.equal(signal.aborted, true, '关闭开关即中止在途（渲染端取消是 best-effort）');
});

test('C08: an authorized request carries hasContext and a per-leg guard', async (t) => {
  const rt = makeRuntime(t);
  const resolved = rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  assert.equal(rt.calls.suggests.length, 1);
  const o = rt.calls.suggests[0].opts;
  assert.equal(o.hasContext, true, '上下文请求必须标记 hasContext');
  assert.equal(typeof o.contextGuard, 'function', '逐腿授权守卫必须在位');
  const primaryUrl = resolved.targets[0].url;
  assert.equal(await o.contextGuard({ url: primaryUrl }), true, '预解析路由放行（v744：enabled 即授权）');
  assert.equal(await o.contextGuard({ url: 'https://evil.example.invalid/v1/messages' }), false, '未知腿零 fetch');
});

test('C10: revoking the purpose consent before settlement cancels the request', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  assert.equal(rt.calls.suggests.length, 1);
  rt.state.config.suggest_context = { autoConsent: false };
  rt.resolveInFlight()({ ok: true, kind: 'suggestion', suggestion: '继续' });
  await settle();
  assert.equal(rt.reply('sg-1').result.kind, 'cancelled');
});

test('I07: a duplicate request id never overwrites the original entry', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);   // 同 ID 再来一次
  assert.equal(rt.calls.suggests.length, 1, '重复 ID 不再发第二个模型请求');
  rt.resolveInFlight()({ ok: true, kind: 'suggestion', suggestion: '继续' });
  await settle();
  assert.equal(rt.calls.deliveries.filter((d) => d.requestId === 'sg-1').length, 1, '原请求仍能回执');
});

test('I06: cancel by the real transport id aborts the in-flight request', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  const signal = rt.calls.suggests[0].opts.signal;
  assert.equal(signal.aborted, false);
  rt.api.handlePromptEnhanceCancel({ requestId: 'sg-1' }, rt.wc);
  assert.equal(signal.aborted, true, '取消真正中止主进程网络请求');
});

test('C12: a failed receipt never carries upstream detail', async (t) => {
  const rt = makeRuntime(t, { suggestImpl: () => Promise.resolve({ ok: false, kind: 'network', error: 'suggest failed', detail: 'SECRET-UPSTREAM-BODY' }) });
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  await settle();
  const res = rt.reply('sg-1').result;
  assert.equal(res.ok, false);
  assert.equal(res.detail, undefined, '上下文请求失败回执不带 detail');
  assert.ok(!JSON.stringify(rt.calls.logs).includes('SECRET-UPSTREAM-BODY'), '日志不含上游正文');
});

test('input validation: bad turns never reach the model', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  const cases = [
    { turns: [{ role: 'user', content: 'u' }] },                                   // 末条非 assistant
    { turns: Array.from({ length: 13 }, () => ({ role: 'user', content: 'u' })) },  // 超上限
    { turns: [{ role: 'system', content: 'x' }, { role: 'assistant', content: 'a' }] },
    { turns: [{ role: 'user', content: 42 }, { role: 'assistant', content: 'a' }] },
  ];
  for (const over of cases) {
    await rt.api.handlePromptSuggestRequest(rt.req(Object.assign({ requestId: 'sg-' + JSON.stringify(over).length }, over)), rt.wc);
  }
  assert.equal(rt.calls.suggests.length, 0);
  for (const d of rt.calls.deliveries) assert.equal(d.result.kind, 'invalid_input');
});

test('assistant text keeps its ending; user text keeps its beginning', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  const longAssistant = 'A'.repeat(5000) + 'TAIL-MARKER';
  const longUser = 'HEAD-MARKER' + 'U'.repeat(5000);
  await rt.api.handlePromptSuggestRequest(rt.req({ turns: [{ role: 'user', content: longUser }, { role: 'assistant', content: longAssistant }] }), rt.wc);
  const turns = rt.calls.suggests[0].turns;
  assert.ok(turns[0].content.startsWith('HEAD-MARKER'), '用户正文保开头');
  assert.ok(turns[1].content.endsWith('TAIL-MARKER'), '助手正文保结尾（结论与待确认问题在结尾）');
});

test('suggest-context-consent writes the purpose flag, broadcasts and rejects URL-shaped input', async (t) => {
  const rt = makeRuntime(t);
  await rt.api.handleSuggestContextAction({ action: 'suggest-context-consent', requestId: 'c1', consent: true }, rt.wc);
  await settle();
  assert.deepEqual(rt.state.config.suggest_context, { autoConsent: true });
  assert.equal(rt.calls.broadcasts, 1);
  assert.equal(rt.reply('c1').result.ok, true);
  assert.equal(rt.reply('c1').result.suggestContext.autoConsent, true);

  await rt.api.handleSuggestContextAction({ action: 'suggest-context-consent', requestId: 'c2', consent: true, url: 'https://x.invalid' }, rt.wc);
  await rt.api.handleSuggestContextAction({ action: 'suggest-context-consent', requestId: 'c3', consent: 'yes' }, rt.wc);
  await settle();
  assert.equal(rt.reply('c2').result.ok, false);
  assert.equal(rt.reply('c3').result.ok, false);
  assert.deepEqual(rt.state.config.suggest_context, { autoConsent: true }, '非法入参不改配置');
});

test('SUG21-A01: policy turns=1 rejects a two-turn payload with zero network', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  rt.state.config.enhance_context.turns = 1;
  await rt.api.handlePromptSuggestRequest(rt.req({ turns: [
    { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' }, { role: 'assistant', content: 'a2' },
  ] }), rt.wc);
  assert.equal(rt.calls.suggests.length, 0, '超出策略轮数零网络');
  assert.equal(rt.reply('sg-1').result.kind, 'context_budget_exceeded');
});

test('SUG21-A02: policy maxChars rejects oversized conversation text', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  rt.state.config.enhance_context.maxChars = 4000;
  await rt.api.handlePromptSuggestRequest(rt.req({ turns: [
    { role: 'user', content: '汉'.repeat(3000) }, { role: 'assistant', content: '汉'.repeat(3000) },
  ] }), rt.wc);
  assert.equal(rt.calls.suggests.length, 0, '超出策略字符预算零网络');
  assert.equal(rt.reply('sg-1').result.kind, 'context_budget_exceeded');
});

test('SUG21-A03: malformed role shapes are rejected before any network call', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  const cases = [
    [{ role: 'assistant', content: 'a' }, { role: 'user', content: 'u' }],        // 首条非 user
    [{ role: 'user', content: 'u1' }, { role: 'user', content: 'u2' }, { role: 'assistant', content: 'a' }],  // 不交替
    [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'assistant', content: 'a2' }],  // 连续 assistant
  ];
  for (let i = 0; i < cases.length; i++) {
    await rt.api.handlePromptSuggestRequest(rt.req({ requestId: 'sg-shape-' + i, turns: cases[i] }), rt.wc);
  }
  assert.equal(rt.calls.suggests.length, 0);
  for (const d of rt.calls.deliveries) assert.equal(d.result.kind, 'invalid_input');
});

test('SUG21-A12: default-mode insecure endpoints follow the same risk rule as custom', async (t) => {
  const rt = makeRuntime(t);
  rt.authorize();
  rt.state.base = 'http://192.168.1.5';
  const policy = rt.api.enhanceContextPolicy();
  await rt.api.handlePromptSuggestRequest(rt.req({ contextRevision: policy.revision }), rt.wc);
  assert.equal(rt.calls.suggests.length, 0, '默认模式 HTTP/私网端点同样拒绝');
  assert.equal(rt.reply('sg-1').result.kind, 'risk_target');
});

test('SUG21-D09: allowDowngrade=false rejects a proven model downgrade', async (t) => {
  const rt = makeRuntime(t, {
    provider: { version: 1, revision: 1, mode: 'default', allowDowngrade: false },
    suggestImpl: () => Promise.resolve({ ok: true, kind: 'suggestion', suggestion: '继续', serverModel: 'glm-4.6-air' }),
  });
  rt.authorize();
  await rt.api.handlePromptSuggestRequest(rt.req(), rt.wc);
  assert.equal(rt.calls.suggests.length, 1);
  await settle();
  console.log('[dbg] providerFile=' + (() => { try { return require('node:fs').readFileSync(path.join(rt.here, 'enhance-provider.json'), 'utf8'); } catch (e) { return 'FAIL ' + e.message; } })());
  console.log('[dbg] reply=' + JSON.stringify(rt.reply('sg-1') && rt.reply('sg-1').result));
  assert.equal(rt.reply('sg-1').result.kind, 'downgraded', '不允许降级时拒绝已证实的模型切换');
});

test('suggestContextView defaults to not authorized', (t) => {
  const rt = makeRuntime(t);
  /* 跨 realm 对象不能直接 deepEqual：先 JSON 往返 */
  const view = JSON.parse(JSON.stringify(rt.api.suggestContextView()));
  assert.deepEqual(view, { readable: true, autoConsent: false, revision: rt.api.enhanceContextPolicy().revision, enabled: false, grantCount: 0 });
});
