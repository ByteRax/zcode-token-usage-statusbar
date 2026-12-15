// ===== market-gw-load.cjs · gateway/lifecycle 分片的桩拼接装载器 =====
// 真实的 core/transport/providers/services 符号由主 Agent 整合时并入同一拼接作用域；
// 本助手把当前工作树里的桩（core + providers + services）与 gateway → lifecycle 分片
// 拼进同一个函数作用域（new Function），并暴露内部符号供测试断言。
// 也可用 buildMarketGwBundleSource() 生成整份 bundle 源码写到临时目录，
// 用真实 `node <bundle> --selftest|--health` 或子进程驱动器运行（require.main 路径）。

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MARKET_GW_ROOT = path.resolve(__dirname, "..", "..");

const MARKET_GW_SHARDS = [
  "src/market/gateway/00-wire.cjs",
  "src/market/gateway/10-server.cjs",
  "src/market/gateway/20-client.cjs",
  "src/market/lifecycle/00-owner.cjs",
  "src/market/lifecycle/10-engine.cjs",
  "src/market/lifecycle/20-cli.cjs",
  "src/market/lifecycle/90-exports.cjs",
];

// 桩语义按总纲实现：MKT_ERRORS 16 码、mktErr 校验码、scrub 去控制字符并截断、
// mktIsOwn 是安全的 hasOwnProperty；桩 service 记录全部调用、可脚本化返回、
// 默认配置下登记表为空（V4 登记门 fail-closed：配置未显式启用的源不登记）时 query
// 返回 unavailable 且不碰传输层。V4（2026-12-09）：MKT_PROTOCOL_VERSION = 2、
// MARKET_PROVIDER_ADMISSION 与真实受审表同形（数组、14 条、APPROVED/BLOCKED 混合）。
const MARKET_GW_STUB_SOURCE = [
  "var __stubs = (typeof __mktStubsOverride === 'object' && __mktStubsOverride) ? __mktStubsOverride : {};",
  "var __rec = [];",
  "var __mktLastService = null;",
  "var MKT_ERRORS = { disabled: 1, no_owner: 1, unconfigured: 1, unsupported: 1, auth: 1, quota: 1, rate_limit: 1, timeout: 1, network: 1, http: 1, parse: 1, invalid_data: 1, stale: 1, budget: 1, cancelled: 1, unavailable: 1 };",
  // V4 变更：网关协议 1 → 2（与 core/00-const.cjs 的 MKT_PROTOCOL_VERSION、gateway/00-wire.cjs 的
  // MKT_GW_PROTOCOL_V 同值；原桩值 1 会让 v:2 握手全部被误判 bad_version）
  "var MKT_PROTOCOL_VERSION = 2;",
  // 与 core 一致的「查表取值」语义（值可能是 false）；布尔桩曾掩盖「false 值补丁被忽略」的缺陷
  "function mktIsOwn(table, key) { return table && typeof table === 'object' && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined; }",
  "function mktErr(code, message, extra) {",
  "  var c = String(code);",
  "  if (!mktIsOwn(MKT_ERRORS, c)) throw new Error('unknown market error code: ' + c);",
  "  var e = { code: c, message: String(message == null ? '' : message) };",
  "  if (extra && typeof extra === 'object') {",
  "    var ks = Object.keys(extra);",
  "    for (var i = 0; i < ks.length; i++) if (ks[i] !== 'code' && ks[i] !== 'message') e[ks[i]] = extra[ks[i]];",
  "  }",
  "  return e;",
  "}",
  "function mktScrubText(text) {",
  "  var s = String(text == null ? '' : text).replace(/[\\u0000-\\u0008\\u000B-\\u001F\\u007F]/g, ' ');",
  "  return s.length > 4000 ? s.slice(0, 4000) + '...[truncated]' : s;",
  "}",
  "function mktScrubErr(err) {",
  "  if (err && typeof err === 'object' && typeof err.code === 'string') return mktErr(err.code, err.message);",
  "  return mktErr('unavailable', err && err.message ? err.message : String(err));",
  "}",
  // V4 变更：登记表与真实受审表（providers/01-admission.cjs）同形——数组、15 条、每条 {id, admission,
  // approvedAt, updatedAt, needsCredential?, evidence, conditions, maintainerNeeds} 并逐条冻结。
  // 原桩是 4 条全 BLOCKED 的 snap 形态（{version, providers}），V4 已无 exchangerate / freecalendar，
  // jin10 退役为 BLOCKED 离线参考，tickflow / finnhub 为 APPROVED + needsCredential。证据长文本省略，
  // 只留登记门与导出形状需要的键；准入内容本身由 MC-PROV-36 / MC-PROD-01 钉。
  "var MARKET_PROVIDER_ADMISSION = __stubs.admission || (function () {",
  "  function row(id, admission, extra) {",
  "    return Object.freeze(Object.assign({ id: id, admission: admission, approvedAt: admission === 'APPROVED' ? '2026-12-09' : null, updatedAt: '2026-12-09', evidence: [], conditions: [], maintainerNeeds: [] }, extra || {}));",
  "  }",
  "  return Object.freeze([",
  "    row('sina', 'APPROVED'), row('tencent', 'APPROVED'), row('eastmoney', 'APPROVED'),",
  "    row('coingecko', 'APPROVED'), row('coinbase', 'APPROVED'), row('frankfurter', 'APPROVED'),",
  "    row('ustreasury', 'APPROVED'), row('fred', 'APPROVED'), row('fednews', 'APPROVED'), row('builtin-calendar', 'APPROVED'),",
  "    row('tickflow', 'APPROVED', { needsCredential: true }), row('finnhub', 'APPROVED', { needsCredential: true }),",
  "    row('bls', 'BLOCKED'), row('twelvedata', 'BLOCKED'), row('jin10', 'BLOCKED'),",
  "  ]);",
  "})();",
  "function mktBuildRegistry(input) {",
  "  __rec.push(['mktBuildRegistry', input && input.config, input && input.admission]);",
  "  if (__stubs.buildRegistry) return __stubs.buildRegistry(input);",
  "  var providers = [];",
  "  var instruments = [];",
  "  // V4 变更：admission 是数组（旧 {providers:[]} snap 形态仍兼容，供未更新的注入方）；登记门与真实",
  "  // 语义同规（providers/01-admission.cjs）：准入 APPROVED × 配置里显式启用，缺一不登记（fail-closed）。",
  "  var src = input && input.admission && (Array.isArray(input.admission) ? input.admission : input.admission.providers);",
  "  var cfgProviders = input && input.config && input.config.providers;",
  "  if (Array.isArray(src)) {",
  "    for (var i = 0; i < src.length; i++) {",
  "      var rec = src[i];",
  "      var pc = rec && cfgProviders ? cfgProviders[rec.id] : null;",
  "      if (rec && rec.admission === 'APPROVED' && pc && pc.enabled === true) { providers.push(rec); if (Array.isArray(rec.instruments)) instruments = instruments.concat(rec.instruments); }",
  "    }",
  "  }",
  "  return { instruments: instruments, providers: providers, routes: {} };",
  "}",
  "function mktCreateTransport(options) {",
  "  __rec.push(['mktCreateTransport', options]);",
  "  if (__stubs.createTransport) return __stubs.createTransport(options);",
  "  return function stubTransport(url, opts, call) {",
  "    __rec.push(['transport.call', url]);",
  "    return { statusCode: 0, headers: {}, stream: null, abort: function () {}, error: mktErr('network', 'stub transport: providers BLOCKED') };",
  "  };",
  "}",
  "function mktCreateService(deps) {",
  "  // 引擎交的是 config + admission（登记表归服务所有）：没注入 registry 时按 config + admission 建一份，再走可覆盖的 mktBuildRegistry",
  "  var reg = deps && deps.registry;",
  "  if (!reg && deps && deps.config) reg = mktBuildRegistry({ config: deps.config, admission: deps.admission });",
  "  __rec.push(['mktCreateService', reg ? { hasRegistry: true } : null]);   // 只有真拿到登记表（注入或按配置装配）才记 hasRegistry",
  "  if (__stubs.createService) return __stubs.createService(deps);",
  "  var S = { calls: [], script: __stubs.serviceScript || {}, pending: [], gen: 0, enabled: false };",
  "  __mktLastService = S;",
  "  function rec(name) { var a = Array.prototype.slice.call(arguments); S.calls.push(a); __rec.push(['svc.' + name].concat(a.slice(1))); }",
  "  S.upstreamAllowed = deps && deps.upstreamAllowed;",
  "  S.enable = function () { rec('enable'); S.enabled = true; };",
  "  S.disable = function () {",
  "    rec('disable'); S.enabled = false; S.gen++;",
  "    var pend = S.pending.splice(0);",
  "    for (var i = 0; i < pend.length; i++) { try { pend[i].reject(mktErr('cancelled', 'service disabled')); } catch (e) {} }",
  "  };",
  "  S.query = function (query, opts) {",
  "    rec('query', query, opts);",
  "    if (S.script.hangQuery) {",
  "      return new Promise(function (resolve, reject) {",
  "        var entry = { reject: reject };",
  "        S.pending.push(entry);",
  "        var onAbort = function () { var idx = S.pending.indexOf(entry); if (idx >= 0) S.pending.splice(idx, 1); reject(mktErr('cancelled', 'aborted')); };",
  "        if (opts && opts.signal) {",
  "          if (opts.signal.aborted) return onAbort();",
  "          opts.signal.addEventListener('abort', onAbort, { once: true });",
  "        }",
  "      });",
  "    }",
  "    if (S.script.query) return Promise.resolve(typeof S.script.query === 'function' ? S.script.query(query, opts) : S.script.query);",
  "    var providers = reg && reg.providers;",
  "    if (!Array.isArray(providers) || providers.length === 0) {",
  "      return Promise.resolve({ data: null, error: mktErr('unavailable', 'no admitted provider'), quality: { status: 'unavailable', freshness: 'unknown' } });",
  "    }",
  "    return Promise.resolve({ data: null, error: mktErr('unsupported', 'stub service'), quality: { status: 'unavailable', freshness: 'unknown' } });",
  "  };",
  "  S.health = function () {",
  "    rec('health');",
  "    if (S.script.health) return Promise.resolve(typeof S.script.health === 'function' ? S.script.health() : S.script.health);",
  "    return Promise.resolve({ role: 'owner', status: S.enabled ? 'ok' : 'disabled', generation: S.gen, at: 0, gateway: {} });",
  "  };",
  "  S.subscribe = function (demand) {",
  "    rec('subscribe', demand);",
  "    if (S.script.subscribe) return S.script.subscribe(demand);",
  "    return { subscriberId: demand && demand.subscriberId, generation: S.gen, unsubscribe: function () { rec('unsubscribe', demand && demand.subscriberId); } };",
  "  };",
  "  S.unsubscribe = function (id) { rec('unsubscribe', id); };",
  "  S.refresh = function (scope) {",
  "    rec('refresh', scope);",
  "    if (S.script.refresh) return Promise.resolve(typeof S.script.refresh === 'function' ? S.script.refresh(scope) : S.script.refresh);",
  "    return Promise.resolve([]);",
  "  };",
  "  S.probe = function (providerId, capability) {",
  "    rec('probe', providerId, capability);",
  "    if (S.script.probe) return Promise.resolve(typeof S.script.probe === 'function' ? S.script.probe(providerId, capability) : S.script.probe);",
  "    return Promise.resolve({ data: { probed: true }, error: null, quality: { status: 'ok', freshness: 'live' } });",
  "  };",
  "  S.applyConfig = function (c) { rec('applyConfig', c); S.gen++; };",
  "  S.setCredential = function (profileId, value) { rec('setCredential', profileId, typeof value === 'string' ? '<set>' : value); };",
  "  S.cacheEntries = {};",
  "  S.lastGood = null;",
  "  S.budgetUsed = 0;",
  "  S.clearCache = function () { rec('clearCache'); S.cacheEntries = {}; S.lastGood = null; };",
  "  S.dispose = function () { rec('dispose'); S.disable(); };",
  "  S.__emitEvent = function (evt) { if (deps && typeof deps.onEvent === 'function') deps.onEvent(evt); };",
  "  return S;",
  "}",
].join("\n");

const MARKET_GW_CAPTURE_NAMES = [
  "MKT_ERRORS", "MKT_PROTOCOL_VERSION", "mktErr", "mktScrubText", "mktScrubErr", "mktIsOwn",
  "MARKET_PROVIDER_ADMISSION", "mktBuildRegistry", "mktCreateTransport", "mktCreateService",
  "MKT_GW_PROTOCOL_V", "MKT_GW_HANDSHAKE_MAX_BYTES", "MKT_GW_REQUEST_MAX_BYTES", "MKT_GW_RESPONSE_MAX_BYTES",
  "MKT_GW_MAX_CONNECTIONS", "MKT_GW_IDLE_CLOSE_MS", "MKT_GW_LEASE_MAX_MS", "MKT_GW_CLOSE_GRACE_MS",
  // V4 变更：MKT_GW_MCP_CAPABILITIES 已随 NO_MCP 删除，不再捕获（用例改以「取值为 undefined」断言其不存在）
  "mktGwParseHandshake", "mktGwParseRequest", "mktGwAuthEqual", "mktGwCheckPermission", "mktGwHasOwn", "mktGwOwnerHealthView",
  "mktGwEffectiveLeaseMs", "mktGwEncodeLine", "mktGwHandshakeOk", "mktGwHandshakeError",
  "mktGwRequestOk", "mktGwRequestError", "mktGwDecodeUtf8",
  "mktCreateGateway", "connectGateway",
  "mktElectOwner", "mktConfirmOwnership", "mktProbeOwner", "mktStaleEndpointCleanup",
  "mktIsClearNoListenerCode", "mktReadDescriptor", "mktWriteDescriptorSync", "mktReadAuthFile",
  "mktWriteAuthFileSync", "mktGenToken", "mktEndpointIno", "mktPrepareMarketDir", "mktMarketDirOf",
  "mktEndpointForDir", "mktResolveMarketDir", "mktDirTrust", "mktDirTrustOf", "mktFinalDirTrustOf",
  "mktReleaseDescriptorSync", "mktReleaseDescriptorIfOwn", "mktCleanupStaleMarkers",
  "mktRetireEndpoint", "mktPlaceholderHeal", "mktPlaceholderRemove",
  "mktIsWindows", "mktPipeNameForDir", "mktCanonicalWinDir", "mktIsPipeName", "MKT_GW_DUMMY_AUTH", "mktGwVerifyOwner", "mktGwOwnerProof",
  "mktCreateLifecycle", "mktRunCli", "mktCliSelftest", "VERSION",
];

function marketGwShardFiles() {
  return MARKET_GW_SHARDS.filter((rel) => fs.existsSync(path.join(MARKET_GW_ROOT, rel)));
}

function buildMarketGwBundleSource(stubOverridesJson) {
  const parts = [];
  if (stubOverridesJson) parts.push("__mktStubsOverride = " + stubOverridesJson + ";");
  parts.push(MARKET_GW_STUB_SOURCE);
  for (const rel of marketGwShardFiles()) {
    parts.push("/* ==== " + rel + " ==== */");
    parts.push(fs.readFileSync(path.join(MARKET_GW_ROOT, rel), "utf8"));
  }
  const lines = MARKET_GW_CAPTURE_NAMES.map(
    (n) => "o['" + n + "'] = (typeof " + n + " !== 'undefined') ? " + n + " : undefined;"
  );
  parts.push(
    "if (typeof __mktCapture === 'function') __mktCapture((function () { var o = {};\n" +
      lines.join("\n") +
      "\no['__rec'] = __rec; o['__stubs'] = __stubs; o['lastService'] = function () { return __mktLastService; };\n" +
      "return o; })());"
  );
  return parts.join("\n;\n");
}

function loadMarketGw(stubOverrides) {
  const src = buildMarketGwBundleSource(stubOverrides ? JSON.stringify(stubOverrides) : null);
  const bundleFn = new Function(
    "require", "module", "exports", "__filename", "__dirname", "__mktCapture",
    src
  );
  const mod = { exports: {} };
  const captured = {};
  bundleFn(
    require, mod, mod.exports,
    path.join(MARKET_GW_ROOT, "market-gw-bundle.cjs"),
    MARKET_GW_ROOT,
    (obj) => Object.assign(captured, obj)
  );
  return {
    exports: mod.exports,
    internals: captured,
    rec: captured.__rec || [],
    stubs: captured.__stubs || {},
    lastService: captured.lastService || (() => null),
  };
}

module.exports = { loadMarketGw, buildMarketGwBundleSource, marketGwShardFiles, MARKET_GW_ROOT };
