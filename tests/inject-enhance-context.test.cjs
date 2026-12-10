"use strict";
// v521 issue #553 主进程会话上下文增强（A05）：config.json enhance_context 策略归一与
// revision、pushPluginState 能力视图、enhance-context-save/targets/grant 三动作、
// prompt-enhance 的 context 白名单判据（固定错误码顺序、零网络、无 detail）、逐腿
// contextGuard、撤销/策略变更 abort、合同 v1.1 reason 收口、历史 meta 白名单与混载矩阵。
// puller 侧（enhanceContextCheck/enhanceContextRoutes/enhanceText 语义）用桩，归 A06。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { sliceInject, getInjectSlice } = require('./helpers/overlay-extract.cjs');

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

/* 增强区全段（实现在 enhance 域 domain-enhance.cjs，切片取域文件正文）：含 v521 策略/动作块、
 * handlePromptEnhanceRequest、历史白名单、增强动作、cancel 与 setEnhanceEnabled。 */
const enhanceAreaBlock = sliceInject('function modelPullerProviderOk(v) {', '\nmodule.exports = { id:', { file: 'domain-enhance.cjs' });
const pushStateBlock = sliceInject('function pushPluginState(wc, state) {', '/* ack 必须先于更新器初始化');

function expectedRevision(policy) {
  const grants = {};
  for (const k of Object.keys(policy.grants).sort()) grants[k] = policy.grants[k];   // 规范化与主进程同序
  return crypto.createHash('sha256').update(JSON.stringify({ enabled: policy.enabled === true, turns: policy.turns, maxChars: policy.maxChars, allowFallback: policy.allowFallback === true, grants }), 'utf8').digest('hex').slice(0, 16);
}

function makeContext(state, extra) {
  return Object.assign({ version: 1, requestedTurns: 3, state: state || 'used', actualTurns: 1, truncated: false, messages: [{ role: 'user', content: 'SYNTH_CONTEXT_USER' }, { role: 'assistant', content: 'SYNTH_CONTEXT_ASSISTANT' }] }, extra || {});
}

/* 构造一个隔离运行时：临时运行目录、可变 config、假 modelPuller（contextCapability/
 * enhanceContextRoutes/enhanceText 记录入参、结果可控）、假 webContents。 */
function makeRuntime(t, opts = {}) {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-ectx-'));
  t.after(() => fs.rmSync(here, { recursive: true, force: true }));
  if (opts.provider) fs.writeFileSync(path.join(here, 'enhance-provider.json'), JSON.stringify(opts.provider), { mode: 0o600 });
  const calls = { deliveries: [], logs: [], enhanceText: [], checks: [], routes: [], updateCalls: [], broadcasts: 0 };
  const state = { base: 'https://api.example.invalid', config: Object.assign({ python_path: 'unused-python' }, opts.config ? JSON.parse(JSON.stringify(opts.config)) : {}) };
  let resolveInFlight = null;
  const wcA = { isDestroyed: () => false };
  const wcB = { isDestroyed: () => false };

  const capability = opts.contextCapability === undefined ? 1 : opts.contextCapability;
  const modelPuller = Object.assign({
    enhanceProviderVersion: 1,
    contextCapability: capability,
    resolveEnhanceHost: () => null,
    enhanceText: (providerId, model, text, o) => {
      calls.enhanceText.push({ providerId, model, text, opts: o });
      if (opts.enhanceTextImpl) return opts.enhanceTextImpl(providerId, model, text, o);
      if (opts.enhanceTextResult) return Promise.resolve(opts.enhanceTextResult);
      if (opts.enhanceTextError) return Promise.reject(opts.enhanceTextError);
      return new Promise((resolve) => { resolveInFlight = resolve; });   // 默认挂起（在途）
    },
  }, capability === 1 ? {
    /* 旧 puller（capability≠1）整套上下文面缺失：不挂 enhanceContextRoutes（真实混载形态） */
    enhanceContextRoutes: (providerId, ropts) => {
      calls.routes.push({ providerId, opts: ropts });
      if (opts.routesFail) return { ok: false, error: 'no route' };
      const routes = opts.noPrimary ? [] : [{ base: state.base, url: state.base + '/v1/messages', route: 'primary' }];
      if (opts.fallbackBase) routes.push({ base: opts.fallbackBase, url: opts.fallbackBase + '/v1/messages', route: 'fallback' });
      return { ok: true, account: state.account || (providerId === 'enhance-custom' ? 'manual' : 'plan:' + providerId), protocol: 'anthropic-messages', routes: routes, capacityTokens: opts.capacityTokens === undefined ? 100000 : opts.capacityTokens };
    },
  } : {});
  const modelPullerModule = {
    enhanceContextCheck: (context, text, capacityTokens, maxChars) => {
      calls.checks.push({ context, text, capacityTokens, maxChars });
      if (opts.checkImpl) return opts.checkImpl(context, text, capacityTokens, maxChars);
      return { ok: true, budget: { limitTokens: 1000, historyTokens: 10 } };
    },
    enhanceContextFixedTokens: () => (opts.fixedTokens === undefined ? 321 : opts.fixedTokens),
  };
  const updateConfig = async (runtime, changes, python, defaults, merge) => {
    calls.updateCalls.push(merge || {});
    if (opts.updateFails) throw new Error('config update failed');
    for (const [k, v] of Object.entries(merge || {})) state.config[k] = JSON.parse(JSON.stringify(v));   // 模拟 runtime_lock：整键替换
    return { ok: true, changed: true };
  };

  const sandbox = vm.createContext({
    process: { platform: process.platform },   // 真实平台：Windows 宿主 fs 恒报 0o666，写死 darwin 会让 win32 本应跳过的权限位检查把 0600 夹具判成不可读
    path, fs, URL,   // URL：validEnhanceUrl/风险目标判定的宿主全局（vm 上下文不带 Node 全局）
    HERE: here,
    LOG: (...a) => calls.logs.push(a.join(' ')),
    pluginUpdaterModule: () => ({ updateConfig }),
    createHash: crypto.createHash,
    readCfgCached: () => state.config,
    pythonArgv: () => ({ exe: state.config.python_path || 'python3', pre: [], source: 'stub', epoch: 0 }),
    reprobePython: () => { },
    invalidateCfgCache: () => {},
    enhanceEnabled: () => opts.enhanceEnabled !== false,
    suggestEnabled: () => true,
    broadcastPluginState: () => { calls.broadcasts++; },
    deliverPluginRequest: (wc, requestId, result) => calls.deliveries.push({ requestId, result }),
    modelPullerNow: () => modelPuller, modelPullerModuleNow: () => modelPullerModule,
    dialog: undefined, BrowserWindow: { fromWebContents: () => null }, execFile: () => ({ stdin: { on() { }, end() { } } }),
    AbortController, setTimeout, clearTimeout,
  });
  vm.runInContext(enhanceAreaBlock + '\nthis.__api = { enhanceContextPolicy, enhanceContextView, resolveEnhanceContextTargets, handleEnhanceContextAction, handlePromptEnhanceRequest, handlePromptEnhanceCancel, handleEnhanceHistoryAction, addEnhanceHistory, enhanceInFlight, enhanceHistory, enhanceContextMetaOf, setEnhanceEnabled };', sandbox);
  const api = sandbox.__api;
  return {
    api, calls, state, wcA, wcB, here,
    resolveInFlight: () => resolveInFlight,
    setBase: (b) => { state.base = b; },
    reply: (requestId) => { for (let i = calls.deliveries.length - 1; i >= 0; i--) { if (calls.deliveries[i].requestId === requestId) return calls.deliveries[i]; } return undefined; },
    ctxRequest: (over) => {
      const policy = api.enhanceContextPolicy();
      return Object.assign({ action: 'prompt-enhance', requestId: 'r1', providerId: 'prov1', modelId: 'm1', text: 'draft text', source: 'chat', context: makeContext('used'), contextRevision: policy.revision }, over || {});
    },
  };
}

/* ---------- 策略归一与 revision ---------- */
test('enhanceContextPolicy: 缺失键归一默认（enabled:false/3/12000），revision=sha256(规范化 JSON) 前 16 位', (t) => {
  const rt = makeRuntime(t);
  const p = rt.api.enhanceContextPolicy();
  assert.equal(p.readable, true);
  assert.equal(p.enabled, false);
  assert.deepEqual([p.turns, p.maxChars, p.allowFallback], [3, 12000, false]);
  assert.deepEqual(Object.keys(p.grants), []);
  assert.equal(p.revision, expectedRevision(p));
  assert.equal(p.revision.length, 16);
  const v = rt.api.enhanceContextView();
  assert.deepEqual(Object.keys(v).sort(), ['allowFallback', 'capability', 'enabled', 'grantCount', 'maxChars', 'readable', 'revision', 'turns']);
  assert.equal(v.enabled, false, '缺省不自动开启');
  assert.equal(v.grantCount, 0);
});

test('enhanceContextPolicy: 任何非法 → readable:false 且 enabled 强制 false（不自动开启）', (t) => {
  for (const bad of [
    'junk', 42, false,
    { enabled: 'yes' }, { enabled: 1 }, { turns: 4 }, { turns: '3' }, { maxChars: 5000 }, { allowFallback: 1 },
    { grants: [] }, { grants: 'x' }, { grants: { a: -1 } }, { grants: { a: 1.5 } }, { grants: { a: 'x' } },
  ]) {
    if (bad === undefined) continue;
    const rt = makeRuntime(t, { config: { enhance_context: bad } });
    const p = rt.api.enhanceContextPolicy();
    assert.equal(p.readable, false, '非法应不可读: ' + JSON.stringify(bad));
    const v = rt.api.enhanceContextView();
    assert.equal(v.enabled, false, '非法时 enabled 强制 false');
    assert.equal(v.grantCount, 0);
  }
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true, turns: 99 } } });
  assert.equal(rt.api.enhanceContextView().enabled, false, 'raw enabled:true 但其余非法 → 视图仍关');
});

test('enhanceContextPolicy: 合法值逐字段归一，grants 键序不影响 revision', (t) => {
  const a = makeRuntime(t, { config: { enhance_context: { enabled: true, turns: 5, maxChars: 8000, allowFallback: true, grants: { b: 2, a: 1 } } } });
  const pa = a.api.enhanceContextPolicy();
  assert.equal(pa.readable, true);
  assert.equal(pa.enabled, true);
  assert.deepEqual([pa.turns, pa.maxChars, pa.allowFallback], [5, 8000, true]);
  const b = makeRuntime(t, { config: { enhance_context: { enabled: true, turns: 5, maxChars: 8000, allowFallback: true, grants: { a: 1, b: 2 } } } });
  assert.equal(pa.revision, b.api.enhanceContextPolicy().revision, 'grants 键排序后 revision 稳定');
  assert.equal(pa.revision, expectedRevision(pa));
});

/* ---------- pushPluginState 能力视图 ---------- */
test('pushPluginState: 载荷新增 enhanceContext 视图（形状/缺省关）；旧 puller capability:0', (t) => {
  const run = (contextCapability) => {
    const here = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-epush-'));
    t.after(() => fs.rmSync(here, { recursive: true, force: true }));
    const captured = [];
    const wc = { isDestroyed: () => false, executeJavaScript: (code) => { captured.push(code); return Promise.resolve(); } };
    const sandbox = vm.createContext({
      __wc: wc,
      process: { platform: process.platform }, path, fs, HERE: here,   // 真实平台，同上
      LOG: () => { }, createHash: crypto.createHash,
      readCfgCached: () => ({}),
      pythonArgv: () => ({ exe: 'python3', pre: [], source: 'stub', epoch: 0 }),
      cfgCache: null,
      isMainWindowState: () => true, isLocalHostPage: () => true,
      app: { getVersion: () => '9.9.9' },
      quotaEnabled: () => true, resetBadgeEnabled: () => true, insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,
      enhanceEnabled: () => true, mobileEnabled: () => false,
      suggestEnabled: () => true,
      quotaClient: null, enginePatcher: null,
      modelPullerNow: () => contextCapability === 1 ? { contextCapability: 1 } : null,
    });
    vm.runInContext(enhanceAreaBlock + '\n' + pushStateBlock + '\npushPluginState(__wc, {});', sandbox);
    const m = captured[0].match(/__zusagePluginUpdate\((.*)\)$/s);
    assert.ok(m, '载荷可解析');
    return JSON.parse(m[1]).enhanceContext;
  };
  const v = run(1);
  assert.deepEqual(Object.keys(v).sort(), ['allowFallback', 'capability', 'enabled', 'grantCount', 'maxChars', 'readable', 'revision', 'turns']);
  assert.equal(v.capability, 1);
  assert.equal(v.readable, true);
  assert.equal(v.enabled, false, '缺省不自动开启');
  assert.deepEqual([v.turns, v.maxChars, v.allowFallback], [3, 12000, false]);
  assert.equal(v.grantCount, 0);
  assert.match(v.revision, /^[0-9a-f]{16}$/);
  assert.equal(run(0).capability, 0, '无 modelPuller / 旧 puller → capability:0');
});

/* ---------- 白名单分发 ---------- */
test('pollPluginRequests 白名单新增 enhance-context-save/targets/grant 分支', async () => {
  const handled = [];
  const HOST_URL = require('url').pathToFileURL(path.join(path.sep, 'client', 'resources', 'app', 'out', 'main', 'index.js')).href;
  const wc = { isDestroyed: () => false, getURL: () => HOST_URL, executeJavaScript: async () => [
    { action: 'enhance-context-save', policy: { enabled: true }, requestId: 'w1' },
    { action: 'enhance-context-targets', providerId: 'p', requestId: 'w2' },
    { action: 'enhance-context-grant', providerId: 'p', revoke: false, requestId: 'w3' },
  ] };
  vm.runInNewContext(getInjectSlice('pollPluginRequests') + '\npollPluginRequests();', {
    path, fileURLToPath: require('url').fileURLToPath,
    process: { platform: process.platform, resourcesPath: path.join(path.sep, 'client', 'resources') },
    webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    pluginRequestBusy: false,
    pluginUpdater: null, quotaClient: null, enginePatcher: null, modelPuller: null, gitTick: async () => { },
    setAnswerRateLine: () => { }, setRestartNotice: () => { }, setQuotaEnabled: () => { }, setResetBadgeEnabled: () => { },
    handleQuotaProviders: () => { }, handleQuotaSourceRequest: () => { },
    handleModelPullRequest: () => { },
    handlePromptEnhanceRequest: () => { },
    handleEnhanceHistoryAction: () => { },
    handleEnhanceProviderAction: () => { },
    handleEnhanceContextAction: (req) => { handled.push(req); return Promise.resolve(); },
    queryTurnText: () => { }, quotaEnabled: () => true,
    setAutoCompactPatch: () => { }, handleAutoCompactConfig: () => { },
    handleQianwenSigninRequest: () => { },
    deliverPluginRequest: () => { },
    LOG: () => { }, setTimeout, clearTimeout, Promise,
  });
  await settle();
  assert.deepEqual(handled.map(r => r.action), ['enhance-context-save', 'enhance-context-targets', 'enhance-context-grant']);
});

/* ---------- C01 关闭/未授权 ---------- */
test('C01: 策略关闭 → context_changed、enhanceText/check 零调用（零网络）', async (t) => {
  const rt = makeRuntime(t);
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  assert.equal(rt.reply('r1').result.kind, 'context_changed');
  assert.deepEqual(rt.calls.enhanceText, []);
  assert.deepEqual(rt.calls.checks, []);
  assert.equal(rt.reply('r1').result.detail, undefined, '拒绝回执无 detail');
});

test('C01: enabled 且 grants 为空 → 全部路由已授权，上下文请求直接进入 enhanceText', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  assert.equal(rt.calls.enhanceText.length, 1, '无旧授权记录也发送');
  assert.equal(rt.reply('r1'), undefined, '请求在途时不提前回执');
  rt.resolveInFlight()({ ok: true, text: 'ENABLED_MEANS_AUTHORIZED' });
  await settle();
  assert.equal(rt.reply('r1').result.ok, true);
  assert.equal(rt.reply('r1').result.text, 'ENABLED_MEANS_AUTHORIZED');
});

test('C01: enhance_enabled 总开关关 → 既有 disabled 门仍最先', async (t) => {
  const rt = makeRuntime(t, { enhanceEnabled: false, config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  assert.equal(rt.reply('r1').result.kind, 'disabled');
  assert.deepEqual(rt.calls.enhanceText, []);
});

/* ---------- enhance-context-save / targets / grant ---------- */
test('save/targets/grant: 合法保存写回完整对象并保留 grants；广播与回执', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: false, grants: { x: 7 } } } });
  const p0 = rt.api.enhanceContextPolicy();
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { enabled: true, turns: 5 }, requestId: 's1' }, rt.wcA);
  const r = rt.reply('s1').result;
  assert.equal(r.ok, true);
  assert.equal(r.context.enabled, true);
  assert.equal(r.context.turns, 5);
  assert.equal(r.context.grantCount, 1, 'grants 保留');
  assert.equal(rt.state.config.enhance_context.turns, 5);
  assert.equal(rt.state.config.enhance_context.maxChars, 12000, '未提交字段保留原值');
  assert.deepEqual(rt.state.config.enhance_context.grants, { x: 7 });
  assert.ok(rt.calls.broadcasts >= 1, '写后广播');
  assert.equal(rt.api.enhanceContextPolicy().revision !== p0.revision, true, '策略变化 → revision 变');
});

test('save: 非法 policy → invalid policy、零写入零广播（回执让渲染端回滚）', async (t) => {
  for (const policy of [undefined, null, 'x', [], {}, { turns: 4 }, { maxChars: 999 }, { enabled: 'y' }, { allowFallback: null }]) {
    const rt = makeRuntime(t);
    await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy, requestId: 's2' }, rt.wcA);
    assert.equal(rt.reply('s2').result.ok, false, 'policy=' + JSON.stringify(policy));
    assert.equal(rt.reply('s2').result.error, 'invalid policy');
    assert.deepEqual(rt.calls.updateCalls, [], '零配置写入');
    assert.equal(rt.calls.broadcasts, 0, '零广播');
  }
});

test('save: updateConfig 失败 → ok:false 且配置未被打开（不自动开启）', async (t) => {
  const rt = makeRuntime(t, { updateFails: true });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { enabled: true }, requestId: 's3' }, rt.wcA);
  assert.equal(rt.reply('s3').result.ok, false);
  assert.equal(rt.state.config.enhance_context, undefined, '失败不得半写');
  assert.equal(rt.api.enhanceContextView().enabled, false);
});

test('targets: 回执形状（mode/targets/capacityTokens/fixedTokens/revision/maxChars），容量参数透传', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'prov1', capacityTokens: 200000, requestId: 't1' }, rt.wcA);
  const r = rt.reply('t1').result;
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'default');
  const tg = r.targets[0];
  assert.equal(tg.id, JSON.stringify(['plan:prov1', 'anthropic-messages', 'https://api.example.invalid']), 'routeId=JSON.stringify([account,protocol,base])');
  assert.equal(tg.route, 'primary');
  assert.equal(tg.account, 'plan:prov1');
  assert.equal(tg.protocol, 'anthropic-messages');
  assert.equal(tg.base, 'https://api.example.invalid');
  assert.equal(tg.url, 'https://api.example.invalid/v1/messages');
  assert.equal(tg.label, 'prov1', 'plan 无 label 时回退归一 id');
  assert.equal(tg.authorized, true, 'enabled 即授权，不看旧 grants');
  assert.equal(r.capacityTokens, 100000);
  assert.equal(r.fixedTokens, 321);
  assert.equal(r.revision, rt.api.enhanceContextPolicy().revision);
  assert.equal(r.maxChars, 12000);
  assert.equal(rt.calls.routes[0].providerId, 'prov1');
  assert.equal(rt.calls.routes[0].opts.capacityTokens, 200000, '容量参数原样传给 puller');
  assert.equal(Object.keys(rt.calls.routes[0].opts).length, 1, 'opts 仅 capacityTokens（跨 realm 不做整体 deepEqual）');
});

test('routes: 只有备用腿、没有 primary → provider 固定码拒绝且零增强调用', async (t) => {
  const rt = makeRuntime(t, { noPrimary: true, fallbackBase: 'https://fallback.example.invalid', config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  const r = rt.reply('r1').result;
  assert.equal(r.kind, 'provider');
  assert.equal(r.error, 'enhance provider unavailable');
  assert.deepEqual(rt.calls.enhanceText, []);
});

test('targets: enabled:false 时目标不得自报 authorized，关闭总开关仍是唯一撤销', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: false, grants: { legacy: 7 } } } });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'prov1', requestId: 't-off' }, rt.wcA);
  const r = rt.reply('t-off').result;
  assert.equal(r.ok, true);
  assert.equal(r.targets[0].authorized, false, '旧 grants 不能越过关闭的总开关');
});

test('targets: 非法 providerId → invalid provider；旧 puller → restart required；无 routes 能力 → restart required', async (t) => {
  const rt = makeRuntime(t);
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'bad\x01id', requestId: 't2' }, rt.wcA);
  assert.equal(rt.reply('t2').result.error, 'invalid provider');
  const old = makeRuntime(t, { contextCapability: 0 });
  await old.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'p', requestId: 't3' }, old.wcA);
  assert.equal(old.reply('t3').result.error, 'restart required');
  await old.api.handleEnhanceContextAction({ action: 'enhance-context-grant', providerId: 'p', revoke: false, requestId: 't4' }, old.wcA);
  assert.equal(old.reply('t4').result.error, 'restart required');
});

test('legacy revoke: 无 routes 能力时「撤销全部」仍能关闭唯一总授权', async (t) => {
  const rt = makeRuntime(t, { contextCapability: 0, config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-grant', revoke: true, requestId: 'g-old-revoke' }, rt.wcA);
  const r = rt.reply('g-old-revoke').result;
  assert.equal(r.ok, true);
  assert.equal(r.context.enabled, false);
  assert.equal(r.targets.length, 0, '无 routes 时没有目标列表');
  assert.equal(rt.state.config.enhance_context.enabled, false);
});

test('legacy revoke: 逐目标解析失败也不能阻断关闭唯一总授权', async (t) => {
  for (const [name, opts, extra] of [
    ['no routes capability', { contextCapability: 0 }, { providerId: 'prov1' }],
    ['invalid provider', {}, { providerId: 'bad\x01id' }],
    ['routes unavailable', { routesFail: true }, { providerId: 'prov1' }],
  ]) {
    const rt = makeRuntime(t, Object.assign({ config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } }, opts));
    await rt.api.handleEnhanceContextAction(Object.assign({ action: 'enhance-context-grant', revoke: true, requestId: 'g-' + name }, extra), rt.wcA);
    const r = rt.reply('g-' + name).result;
    assert.equal(r.ok, true, name + ': revoke still succeeds');
    assert.equal(r.context.enabled, false, name);
    assert.equal(r.targets.length, 0, name + ': unresolved targets are omitted');
    assert.equal(rt.state.config.enhance_context.enabled, false, name);
    assert.deepEqual(rt.state.config.enhance_context.grants, {}, name);
  }
});

test('legacy grant: 授权动作零写入，enabled 与旧记录保持不变；回执 targets 全部已授权', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } });
  const before = rt.api.enhanceContextPolicy();
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-grant', providerId: 'prov1', revoke: false, requestId: 'g1' }, rt.wcA);
  const r = rt.reply('g1').result;
  assert.equal(r.ok, true);
  assert.equal(r.context.grantCount, 1, '旧记录不增不减');
  assert.equal(r.targets[0].authorized, true, 'enabled 即授权');
  assert.deepEqual(rt.state.config.enhance_context.grants, { legacy: 7 });
  assert.deepEqual(rt.calls.updateCalls, [], '兼容授权动作零写入');
  assert.equal(rt.api.enhanceContextPolicy().revision, before.revision, '零写入不推高策略代际');
  assert.deepEqual(rt.calls.enhanceText, [], '授权动作零网络');
});

test('grant: 授权动作不接受任何 URL 形字段（结构性拒绝）', async (t) => {
  for (const extra of [{ baseUrl: 'https://evil.example.invalid' }, { url: 'https://evil.example.invalid' }, { target: 'x' }, { form: {} }, { formApiKey: 'k' }]) {
    const rt = makeRuntime(t);
    await rt.api.handleEnhanceContextAction(Object.assign({ action: 'enhance-context-grant', providerId: 'p', revoke: false, requestId: 'gu' }, extra), rt.wcA);
    assert.equal(rt.reply('gu').result.ok, false, Object.keys(extra)[0]);
    assert.deepEqual(rt.calls.updateCalls, [], '拒绝时零写入');
  }
});

test('legacy revoke: 撤销即关闭总开关、清空旧记录并 abort 上下文在途；迟到回执按取消收口', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r9' }), rt.wcA);
  const entries = rt.api.enhanceInFlight.get(rt.wcA);
  const entry = entries.get('r9');
  assert.ok(entry, '在途 entry 存在');
  assert.equal(entry.hasContext, true);
  assert.equal(entry.controller.signal.aborted, false);
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-grant', revoke: true, requestId: 'g3' }, rt.wcA);
  const revoked = rt.reply('g3').result;
  assert.equal(entry.controller.signal.aborted, true, '撤销 → abort 在途');
  assert.equal(revoked.context.enabled, false, '唯一授权开关已关闭');
  assert.equal(revoked.context.grantCount, 0);
  assert.equal(revoked.targets.length, 0, '旧「撤销全部」形状不变');
  assert.equal(rt.state.config.enhance_context.enabled, false);
  assert.deepEqual(rt.state.config.enhance_context.grants, {}, '清空旧记录');
  rt.resolveInFlight()({ ok: true, text: 'LATE SUCCESS' });
  await settle();
  assert.equal(rt.reply('r9').result.kind, 'cancelled', '迟到成功回执按取消收口');
  assert.equal(rt.reply('r9').result.text, undefined);
});

test('legacy revoke: 配置写失败仍先 abort 全部在途上下文请求', async (t) => {
  const rt = makeRuntime(t, { updateFails: true, config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r-fail' }), rt.wcA);
  const entry = rt.api.enhanceInFlight.get(rt.wcA).get('r-fail');
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-grant', revoke: true, requestId: 'g-fail' }, rt.wcA);
  assert.equal(rt.reply('g-fail').result.ok, false, '配置写失败如实回执');
  assert.equal(entry.controller.signal.aborted, true, '明确撤销意图不因写失败放弃在途中止');
  assert.equal(rt.state.config.enhance_context.enabled, true, '写失败不伪造已关闭');
  rt.resolveInFlight()({ ok: true, text: 'LATE' });
  await settle();
  assert.equal(rt.reply('r-fail').result.kind, 'cancelled');
});

test('legacy grants: 更换 base 不需要重新授权；带目标的旧撤销也关闭唯一总授权', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true, grants: { legacy: 7 } } } });
  rt.setBase('https://api2.example.invalid');
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r-base2' }), rt.wcA);
  assert.equal(rt.calls.enhanceText.length, 1, '新 base 沿用 enabled 总授权');
  rt.resolveInFlight()({ ok: true, text: 'BASE2_OK' });
  await settle();
  assert.equal(rt.reply('r-base2').result.ok, true);
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-grant', providerId: 'prov1', revoke: true, requestId: 'g5' }, rt.wcA);
  const revoked = rt.reply('g5').result;
  assert.equal(revoked.context.enabled, false, '旧逐目标撤销也必须真实撤销');
  assert.equal(revoked.targets[0].authorized, false);
  assert.deepEqual(rt.state.config.enhance_context.grants, {});
  rt.setBase('https://api.example.invalid');
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r-base1' }), rt.wcA);
  assert.equal(rt.calls.enhanceText.length, 1, '撤销后不再进入增强');
  assert.equal(rt.reply('r-base1').result.kind, 'context_changed');
  assert.equal(rt.calls.deliveries.filter(d => d.result && d.result.kind === 'context_consent').length, 0);
});

test('C09: save 策略变更（turns）→ abort 上下文在途；同窗重复 ID 静默拒绝', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'ra' }), rt.wcA);
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'ra' }), rt.wcA);   // 同窗重复 ID
  const entries = rt.api.enhanceInFlight.get(rt.wcA);
  assert.equal(entries.size, 1, '重复 ID 不新增 entry');
  assert.equal(rt.calls.deliveries.filter(d => d.requestId === 'ra').length, 0, '重复 ID 静默拒绝（无回执）');
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { turns: 10 }, requestId: 's9' }, rt.wcA);
  assert.equal(entries.get('ra').controller.signal.aborted, true, '策略变更 → abort');
});

/* ---------- C02 总开关授权后透传 + contextGuard ---------- */
test('C02: enabled 即授权后 context/contextGuard/capacityTokens 原样传入 enhanceText；guard 按腿判定', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } }, fallbackBase: 'https://open.bigmodel.example.invalid' });
  const req = rt.ctxRequest();
  await rt.api.handlePromptEnhanceRequest(req, rt.wcA);
  assert.equal(rt.calls.enhanceText.length, 1);
  const call = rt.calls.enhanceText[0];
  assert.equal(call.providerId, 'prov1');
  assert.equal(call.opts.context, req.context, 'context 原样透传（同引用）');
  assert.equal(call.opts.capacityTokens, 100000);
  assert.equal(typeof call.opts.contextGuard, 'function');
  assert.deepEqual(rt.calls.checks[0], { context: req.context, text: 'draft text', capacityTokens: 100000, maxChars: 12000 }, 'enhanceContextCheck 以路由容量+策略 maxChars 调用');
  const guard = call.opts.contextGuard;
  assert.equal(await guard({ route: 'primary', url: 'https://api.example.invalid/v1/messages', protocol: 'anthropic-messages' }), true, '主腿放行');
  assert.equal(await guard({ route: 'fallback', url: 'https://open.bigmodel.example.invalid/v1/messages', protocol: 'anthropic-messages' }), true, '备用腿由同一总授权放行');
  assert.equal(await guard({ route: 'primary', url: 'https://evil.example.invalid/v1/messages', protocol: 'anthropic-messages' }), false, '未知 URL 拒');
  assert.equal(await guard({ route: 'primary' }), false, '无 url 拒');
  // 策略关闭 → guard 拒（复读 disabled）；迟到回执按取消收口
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { enabled: false }, requestId: 's5' }, rt.wcA);
  assert.equal(await guard({ route: 'primary', url: 'https://api.example.invalid/v1/messages', protocol: 'anthropic-messages' }), false, '关闭后 guard 拒');
  rt.resolveInFlight()({ ok: true, text: 'LATE' });
  await settle();
  assert.equal(rt.reply('r1').result.kind, 'cancelled', '策略关闭 → 迟到回执取消');
});

test('C02: 策略在写动作之外变化时，逐腿守卫仍按 enabled/revision 拒绝', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  const guard = rt.calls.enhanceText[0].opts.contextGuard;
  const primary = { route: 'primary', url: 'https://api.example.invalid/v1/messages', protocol: 'anthropic-messages' };
  assert.equal(await guard(primary), true);
  rt.state.config.enhance_context.enabled = false;   // 不经 save：没有 controller.abort 兜底
  assert.equal(await guard(primary), false, '关闭后逐腿拒绝');
  rt.state.config.enhance_context.enabled = true;
  rt.state.config.enhance_context.turns = 5;   // 不经 save：revision 变化同样没有 abort
  assert.equal(await guard(primary), false, '策略代际变化后逐腿拒绝');
});

test('C02: 合同 v1.1 reason 收口（used+truncated+reason:"budget" 通过；partial 缺 reason 拒；used+window_truncated 拒；used+truncated 无 reason 拒）', async (t) => {
  const ok = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await ok.api.handlePromptEnhanceRequest(ok.ctxRequest({ context: makeContext('used', { truncated: true, reason: 'budget' }) }), ok.wcA);
  assert.equal(ok.calls.enhanceText.length, 1, 'used+truncated+budget 合法通过（进入 enhanceText）');

  const partial = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await partial.api.handlePromptEnhanceRequest(partial.ctxRequest({ context: makeContext('partial', { actualTurns: 1 }) }), partial.wcA);
  assert.equal(partial.reply('r1').result.kind, 'context_invalid', 'partial 缺 reason=window_truncated → 拒');
  assert.equal(partial.reply('r1').result.error, 'context reason');
  assert.deepEqual(partial.calls.enhanceText, []);

  await partial.api.handlePromptEnhanceRequest(partial.ctxRequest({ requestId: 'r2', context: makeContext('used', { reason: 'window_truncated' }) }), partial.wcA);
  assert.equal(partial.reply('r2').result.kind, 'context_invalid', 'used+window_truncated → 拒');

  await partial.api.handlePromptEnhanceRequest(partial.ctxRequest({ requestId: 'r3', context: makeContext('used', { truncated: true }) }), partial.wcA);
  assert.equal(partial.reply('r3').result.kind, 'context_invalid', 'used+truncated 无 reason → 拒');

  await partial.api.handlePromptEnhanceRequest(partial.ctxRequest({ requestId: 'r4', context: makeContext('used', { reason: 'other' }) }), partial.wcA);
  assert.equal(partial.reply('r4').result.kind, 'context_invalid', '未知 reason → 拒');
  assert.deepEqual(partial.calls.enhanceText, [], '整组拒绝零 enhanceText');
});

/* ---------- C10/C11/C12/C13 ---------- */
test('C11: 旧 revision 请求被拒 context_changed', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ contextRevision: 'stale0000000000' }), rt.wcA);
  assert.equal(rt.reply('r1').result.kind, 'context_changed');
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { turns: 5 }, requestId: 's6' }, rt.wcA);
  const oldRevision = rt.api.enhanceContextPolicy().revision;
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-save', policy: { turns: 10 }, requestId: 's7' }, rt.wcA);
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r5', contextRevision: oldRevision }), rt.wcA);
  assert.equal(rt.reply('r5').result.kind, 'context_changed', '保存前的 revision 立即失效');
});

test('C12: form/formApiKey/source:test/无 source 夹带 context → 拒绝、enhanceText 零调用', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  const base = rt.ctxRequest();
  const cases = [
    ['form', Object.assign({}, base, { action: 'prompt-enhance-v2', revision: 0, form: { source: 'manual', baseUrl: 'https://manual.example.invalid', protocol: 'openai-chat-completions', model: 'm1' }, formApiKey: 'k' })],
    ['source:test', Object.assign({}, base, { source: 'test' })],
    ['无 source', Object.assign({}, base, { source: undefined })],
    ['source:chat 之外', Object.assign({}, base, { source: 'chatx' })],
    // 结构性拒绝先于表单供应商解析：解析不出供应商的表单夹带 context 也回 context_invalid（此前回 provider；真机验收偏差观察 B）
    ['form（供应商不可解析）', Object.assign({}, base, { action: 'prompt-enhance-v2', revision: 0, form: { source: 'host', providerId: 'nope' }, formApiKey: undefined })],
    ['form 空对象', Object.assign({}, base, { action: 'prompt-enhance-v2', revision: 0, form: {} })],
  ];
  for (const [name, req] of cases) {
    await rt.api.handlePromptEnhanceRequest(req, rt.wcA);
    assert.equal(rt.reply('r1').result.kind, 'context_invalid', name);
    assert.deepEqual(rt.calls.enhanceText, [], name + ' 零网络');
  }
});

test('C13: 攻击夹具有界拒绝：__proto__/坏结构/check 抛错 → context_invalid、原型未污染、无异常外抛', async (t) => {
  const rt = makeRuntime(t, {
    config: { enhance_context: { enabled: true } },
    checkImpl: (context) => {
      if (!context || context.__broken) throw new Error('check exploded SYNTH_CHECK_CANARY');
      return { ok: false, error: 'shape' };
    },
  });
  const evil = JSON.parse('{"version":1,"requestedTurns":3,"state":"used","actualTurns":1,"truncated":false,"messages":[],"__proto__":{"zupolluted":1}}');
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ context: evil }), rt.wcA);
  assert.equal(rt.reply('r1').result.kind, 'context_invalid');
  assert.equal(({}).zupolluted, undefined, 'Object.prototype 未被污染');
  assert.deepEqual(rt.calls.enhanceText, []);
  // 载荷校验器抛错 → 有界拒绝，不外抛
  const boom = makeContext('used', { __broken: true });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'r6', context: boom }), rt.wcA);
  assert.equal(rt.reply('r6').result.kind, 'context_invalid');
  assert.equal(rt.reply('r6').result.error, 'context invalid');
  assert.ok(!rt.calls.logs.join('\n').includes('SYNTH_CHECK_CANARY'), '异常消息不进日志');
  assert.ok(rt.calls.logs.join('\n').includes('prompt enhance context rejected'), '只记固定串');
});

/* ---------- C14 跨 webContents ---------- */
test('C14: A 窗 cancel 不影响 B 窗；跨窗 requestId 互不消费', async (t) => {
  const rt = makeRuntime(t, { config: { enhance_context: { enabled: true } } });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'shared' }), rt.wcA);
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest({ requestId: 'shared' }), rt.wcB);   // B 窗同 ID 独立
  const aEntry = rt.api.enhanceInFlight.get(rt.wcA).get('shared');
  const bEntry = rt.api.enhanceInFlight.get(rt.wcB).get('shared');
  assert.ok(aEntry && bEntry, '两窗各自在途');
  rt.api.handlePromptEnhanceCancel({ requestId: 'shared' }, rt.wcB);
  assert.equal(bEntry.controller.signal.aborted, true, 'B 窗 cancel 只杀 B');
  assert.equal(aEntry.controller.signal.aborted, false, 'A 窗在途不受影响');
  rt.api.handlePromptEnhanceCancel({ requestId: 'shared' }, rt.wcA);
  assert.equal(aEntry.controller.signal.aborted, true);
});

/* ---------- C15/C16 detail/canary ---------- */
test('C15: puller 失败回执带 detail → hasContext 删除 detail；旧形状保留（逐字节等价）', async (t) => {
  const ctx = makeRuntime(t, {
    config: { enhance_context: { enabled: true } },
    enhanceTextResult: { ok: false, kind: 'http', status: 401, error: 'HTTP 401', detail: 'echo SYNTH_A_VISIBLE SYNTH_DUMMY_KEY_DENY' },
  });
  await ctx.api.handlePromptEnhanceRequest(ctx.ctxRequest(), ctx.wcA);
  await settle();
  const r = ctx.reply('r1').result;
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'http');
  assert.equal(r.detail, undefined, '上下文失败回执无 detail');
  assert.ok(!JSON.stringify(ctx.calls.deliveries).includes('SYNTH_A_VISIBLE'), '回执零 canary');
  assert.ok(!ctx.calls.logs.join('\n').includes('SYNTH_A_VISIBLE'), '日志零 canary');

  const old = makeRuntime(t, { enhanceTextResult: { ok: false, kind: 'http', status: 401, error: 'HTTP 401', detail: 'echo SYNTH_A_VISIBLE' } });
  await old.api.handlePromptEnhanceRequest({ action: 'prompt-enhance', requestId: 'o1', providerId: 'prov1', modelId: 'm1', text: 'draft' }, old.wcA);
  await settle();
  assert.equal(old.reply('o1').result.detail, 'echo SYNTH_A_VISIBLE', '无 context 的旧形状失败回执 detail 保留（行为不变）');
});

test('C16: enhanceText reject(Error 含 canary) → 回执固定串、LOG 不带 e.message', async (t) => {
  const rt = makeRuntime(t, {
    config: { enhance_context: { enabled: true } },
    enhanceTextError: new Error('disk leak SYNTH_CANARY_LEAK /secret/path'),
  });
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  await settle();
  const r = rt.reply('r1').result;
  assert.deepEqual(Object.keys(r).sort(), ['error', 'kind', 'ok'], '回执仅三键（无 detail）');
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'network');
  assert.equal(r.error, 'enhance failed');
  const logs = rt.calls.logs.join('\n');
  assert.ok(!logs.includes('SYNTH_CANARY_LEAK') && !logs.includes('/secret/path'), '日志零 canary');
  assert.ok(logs.includes('prompt enhance failed (context)'), '固定串日志');
});

/* ---------- 历史白名单（addEnhanceHistory） ---------- */
test('C17: 历史 meta 白名单——合法保留、非法省略、test 恒省略、落盘键集合等于白名单', (t) => {
  const rt = makeRuntime(t);
  const good = { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 800, truncated: false };
  const r1 = rt.api.addEnhanceHistory({ id: 'h1', source: 'chat', originalText: 'o', enhancedText: 'e', context: good });
  assert.equal(r1.ok, true);
  assert.deepEqual(Object.keys(r1.record.context || {}).sort(), Object.keys(good).sort(), '合法 meta 保留（键集合）');
  if (r1.record.context) {
    assert.deepEqual(JSON.parse(JSON.stringify(r1.record.context)), good, '合法 meta 逐值保留');
  }

  const bads = [
    { mode: 'raw', state: 'used', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 1, truncated: false },   // mode 越界
    { mode: 'context', state: 'empty', requestedTurns: 3, actualTurns: 2, messageCount: 2, contextChars: 1, truncated: false },   // context 模式 state 越界
    { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 0, messageCount: 2, contextChars: 1, truncated: false },   // actualTurns 0
    { mode: 'draft', state: 'empty', requestedTurns: 11, actualTurns: 0, messageCount: 2, contextChars: 1, truncated: false },   // 轮数越界
    { mode: 'draft', state: 'empty', requestedTurns: 3, actualTurns: 0, messageCount: 21, contextChars: 1, truncated: false },   // 条数越界
    { mode: 'draft', state: 'empty', requestedTurns: 3, actualTurns: 0, messageCount: 2, contextChars: 20001, truncated: false },   // 字符越界
    { mode: 'draft', state: 'empty', requestedTurns: 3, actualTurns: 0, messageCount: 2, contextChars: 1, truncated: 'no' },   // 非布尔
    { mode: 'draft', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 100, truncated: false },   // draft 模式不冒充带历史（第二轮变异审查 M7：used 只属于 context 模式）
    { mode: 'draft', state: 'partial', requestedTurns: 3, actualTurns: 1, messageCount: 2, contextChars: 100, truncated: false },   // 同上 partial
    'raw string',   // 整体非对象
  ];
  for (const [i, bad] of bads.entries()) {
    const r = rt.api.addEnhanceHistory({ id: 'bad' + i, source: 'chat', originalText: 'o', enhancedText: 'e', context: bad });
    assert.equal(r.ok, true, 'meta 非法不拒整条记录');
    assert.equal(r.record.context, undefined, '非法 meta 省略: ' + JSON.stringify(bad));
  }
  const rTest = rt.api.addEnhanceHistory({ id: 'ht', source: 'test', originalText: 'o', enhancedText: 'e', context: good });
  assert.equal(rTest.record.context, undefined, 'test 来源恒省略');
  const rNone = rt.api.addEnhanceHistory({ id: 'hn', source: 'chat', originalText: 'o', enhancedText: 'e' });
  assert.deepEqual(Object.keys(rNone.record).sort(), ['createdAt', 'durationMs', 'enhancedText', 'id', 'modelId', 'originalText', 'providerName', 'requestId', 'source', 'status', 'usage'], '无 meta 记录键集合等于既有白名单');
  const onDisk = JSON.parse(fs.readFileSync(path.join(rt.here, 'enhance-history.json'), 'utf8'));
  const withCtx = onDisk.find(r => r.id === 'h1');
  assert.deepEqual(Object.keys(withCtx.context).sort(), ['actualTurns', 'contextChars', 'messageCount', 'mode', 'requestedTurns', 'state', 'truncated'], '落盘 context 键集合等于白名单');
  assert.ok(!onDisk.some(r => r.id && r.id.startsWith('bad') && r.context), '落盘无非法 meta');
  assert.ok(JSON.stringify(onDisk).indexOf('SYNTH') === -1, '无正文外泄位');
});

/* ---------- C19/D05-D08 混载 ---------- */
test('D06: 旧 puller（contextCapability 缺失）→ 视图 capability:0、带 context 请求 context_unsupported、零网络', async (t) => {
  const rt = makeRuntime(t, { contextCapability: 0, config: { enhance_context: { enabled: true } } });
  assert.equal(rt.api.enhanceContextView().capability, 0);
  await rt.api.handlePromptEnhanceRequest(rt.ctxRequest(), rt.wcA);
  assert.equal(rt.reply('r1').result.kind, 'context_unsupported');
  assert.deepEqual(rt.calls.enhanceText, []);
  assert.deepEqual(rt.calls.checks, []);
});

test('C19/D07: 无 context 的旧形状请求行为不变（新/旧 puller 同断言）', async (t) => {
  for (const contextCapability of [1, 0]) {
    const rt = makeRuntime(t, { contextCapability, enhanceTextResult: { ok: true, text: 'ENH', model: 'm1', serverModel: 'm1' } });
    await rt.api.handlePromptEnhanceRequest({ action: 'prompt-enhance', requestId: 'old1', providerId: 'prov1', modelId: 'm1', text: 'draft' }, rt.wcA);
    await settle();
    assert.equal(rt.calls.enhanceText.length, 1);
    const o = rt.calls.enhanceText[0].opts;
    assert.deepEqual(Object.keys(o), ['signal'], 'opts 仅 signal（逐键等价）');
    assert.equal(o.context, undefined && o.contextGuard, undefined, '无 context/contextGuard 键');
    assert.equal(rt.reply('old1').result.ok, true);
    assert.deepEqual(rt.calls.checks, [], '零上下文校验');
  }
});

test('C19: 旧 puller + enhance-context-targets/grant → restart required（无假成功）', async (t) => {
  const rt = makeRuntime(t, { contextCapability: 0 });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'p', requestId: 'm1' }, rt.wcA);
  assert.equal(rt.reply('m1').result.error, 'restart required');
});

test('D08: custom 已保存模式 targets 按已保存配置解析并忽略入参；v2 custom 带 context 走 enhance-custom', async (t) => {
  const rt = makeRuntime(t, {
    config: { enhance_context: { enabled: true } },
    provider: { version: 1, revision: 3, mode: 'custom', source: 'manual', baseUrl: 'https://custom.example.invalid', protocol: 'anthropic-messages', model: 'm1', apiKey: 'k' },
  });
  await rt.api.handleEnhanceContextAction({ action: 'enhance-context-targets', providerId: 'ignored', capacityTokens: 8192, requestId: 'c1' }, rt.wcA);
  const r = rt.reply('c1').result;
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'custom');
  assert.equal(rt.calls.routes[0].providerId, 'enhance-custom', 'custom 模式按已保存配置解析');
  const ep = rt.calls.routes[0].opts.enhanceProvider;
  assert.deepEqual(ep && { baseUrl: ep.baseUrl, protocol: ep.protocol, apiKey: ep.apiKey }, { baseUrl: 'https://custom.example.invalid', protocol: 'anthropic-messages', apiKey: 'k' }, 'enhanceProvider 为已保存值');
  assert.equal(rt.calls.routes[0].opts.capacityTokens, undefined, 'custom 模式忽略入参容量');
  assert.equal(r.targets[0].kind, 'manual');
  assert.equal(r.targets[0].label, '', 'manual 只回 kind，label 留空由渲染端本地化');
  await rt.api.handlePromptEnhanceRequest({
    action: 'prompt-enhance-v2', requestId: 'c3', revision: 3, modelId: 'm1', text: 'draft', source: 'chat',
    context: makeContext('used'), contextRevision: rt.api.enhanceContextPolicy().revision,
  }, rt.wcA);
  assert.equal(rt.calls.enhanceText.length, 1);
  assert.equal(rt.calls.enhanceText[0].providerId, 'enhance-custom');
  assert.ok(rt.calls.enhanceText[0].opts.enhanceProvider, 'custom 凭据照常透传');
  assert.ok(rt.calls.enhanceText[0].opts.contextGuard, 'custom 上下文守卫在位');
});
