// ===== lifecycle/20-cli.cjs · 命令行自检与健康查询（引擎分册 §3） =====
// 只有离线 --selftest 与经网关的 --health 两个入口；不读任何环境变量（D14）。
// 退出码：--selftest 0 通过 / 2 失败；--health 0 正常 / 3 网关不可达 / 4 认证失败 / 5 代际不符。
// 命令行逻辑收在 mktRunCli 内，可在注入桩的情况下测试；仅 require.main === module 时真正运行。

function mktCliSilentLog() {
  return { info: function () {}, warn: function () {}, error: function () {} };
}

function mktCliFlagValue(args, flag) {
  var idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return String(args[idx + 1]);
}

var MKT_ERROR_CODE_EXPECTED = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota", "rate_limit",
  "timeout", "network", "http", "parse", "invalid_data", "stale", "budget", "cancelled", "unavailable",
];

// 离线自检（零联网、零写盘）：→ Promise<0|2>
async function mktCliSelftest() {
  await null; // 拼接作用域里 90-exports 的 VERSION 在本片之后赋值；让过模块体再自检
  var results = [];
  function check(name, ok) {
    results.push({ name: name, ok: !!ok });
  }
  check("symbol_mktErr", typeof mktErr === "function");
  check("symbol_mktScrubText", typeof mktScrubText === "function");
  check("symbol_mktScrubErr", typeof mktScrubErr === "function");
  check("symbol_mktIsOwn", typeof mktIsOwn === "function");
  check("symbol_mktCreateService", typeof mktCreateService === "function");
  check("symbol_mktBuildRegistry", typeof mktBuildRegistry === "function");
  check("symbol_mktCreateTransport", typeof mktCreateTransport === "function");
  check("symbol_mktCreateGateway", typeof mktCreateGateway === "function");
  check("symbol_connectGateway", typeof connectGateway === "function");
  check("symbol_mktCreateLifecycle", typeof mktCreateLifecycle === "function");
  // V4：协议 1 → 2（NO_MCP）。同时核对网关片与核心常量是同一个数——两处各写各的，升级时漏一处自检也该红。
  check("protocol_version", MKT_PROTOCOL_VERSION === 2 && MKT_GW_PROTOCOL_V === MKT_PROTOCOL_VERSION);
  check("version", typeof VERSION === "string" && VERSION.length > 0);
  check(
    "provider_admission_snapshot",
    Array.isArray(PROVIDER_ADMISSION) && PROVIDER_ADMISSION.length > 0 && Object.isFrozen(PROVIDER_ADMISSION)
      && PROVIDER_ADMISSION.every(function (rec) { return Object.isFrozen(rec); })
  );
  var errorCodeCount = Array.isArray(MKT_ERRORS) ? MKT_ERRORS.length : Object.keys(MKT_ERRORS).length;
  var allCodes = true;
  for (var i = 0; i < MKT_ERROR_CODE_EXPECTED.length; i++) {
    if ((Array.isArray(MKT_ERRORS) ? MKT_ERRORS : Object.keys(MKT_ERRORS)).indexOf(MKT_ERROR_CODE_EXPECTED[i]) < 0) allCodes = false;
  }
  check("error_code_table_complete", allCodes && errorCodeCount === 16);

  // 准入 × 启用 fail-closed（D08）：配置里没有显式启用的源 → 登记源数为 0、任一查询返回 unavailable、传输层零调用
  // （用空配置装配真实登记表：已准入的源没被用户启用也不登记）
  var transportCalls = 0;
  var baseTransport = mktCreateTransport({});
  var countingTransport = function (url, opts, call) {
    transportCalls++;
    return baseTransport(url, opts, call);
  };
  var admission = typeof MARKET_PROVIDER_ADMISSION === "undefined" ? null : MARKET_PROVIDER_ADMISSION;
  var reg = mktBuildRegistry({ config: {}, admission: admission });
  check("admission_fail_closed_registry_empty", Array.isArray(reg.providers) && reg.providers.length === 0);
  var svc = mktCreateService({ now: Date.now, transport: countingTransport, registry: reg, log: mktCliSilentLog(), onEvent: function () {} });
  var queryRes = null;
  try {
    svc.enable(); // 模块启用后仍须 fail-closed（未启用时回 disabled，验不到准入）
    queryRes = await svc.query({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD" });
    svc.disable();
  } catch (e) {
    queryRes = null;
  }
  check("query_unavailable_without_registered_provider", !!(queryRes && queryRes.error && queryRes.error.code === "unavailable"));
  check("zero_transport_calls_without_registered_provider", transportCalls === 0);

  var failed = [];
  for (var j = 0; j < results.length; j++) {
    if (!results[j].ok) failed.push(results[j].name);
  }
  if (failed.length > 0) {
    try { process.stderr.write(mktScrubText("selftest failed: " + failed.join(",")) + "\n"); } catch (e2) { /* 尽力 */ }
    return 2;
  }
  return 0;
}

// 机器协议的 JSON 输出不进 mktScrubText：那是日志行脱敏（截到 200 字符、遮盖长 hex），
// 套在 JSON 上会把输出截成坏 JSON。JSON.stringify 自身已转义 C0 控制字符；这里只兜掉
// DEL / C1 控制字符与行分隔符（替换成空格不会破坏 JSON），不截断、不改任何数值。
function mktCliJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, " ");
}

// --health --dir <market 目录>（任务冻结形状）：读 owner.json 与 auth，以 peer 角色连网关发 health。
// 同时接受 --socket <端点路径>（引擎分册 §3 的形状）：端点直接给定，auth 与描述符取其所在目录。
// win32 的端点是命名管道名、不在任何目录里（推不出 market 目录）：须同时给 --dir。
async function mktCliHealth(args, io) {
  var dir = mktCliFlagValue(args, "--dir");
  var socketOverride = mktCliFlagValue(args, "--socket");
  if (!dir && socketOverride && !mktIsPipeName(socketOverride)) dir = mktPath.dirname(socketOverride);
  if (!dir) {
    io.err(mktCliJson({ error: { code: "invalid_data", message: "missing --dir <market-dir> (or --socket <endpoint>)" } }));
    return 2;
  }
  var desc = mktReadDescriptor(dir);
  var token = mktReadAuthFile(dir);
  var endpoint = socketOverride || (desc && desc.endpoint);
  if (!endpoint || !token) {
    io.err(mktCliJson({ error: { code: "no_owner", message: "no owner descriptor or auth material" } }));
    return 3;
  }
  var client;
  try {
    // win32：先核对服务端确实持有认证材料（HMAC 质询–应答；核不上不发认证材料，按网关不可达退出）
    client = connectGateway(endpoint, Object.assign({ auth: token, role: "peer", instanceId: "market-health-cli", timeoutMs: 5000 },
      mktIsWindows() ? { verifyOwner: true } : {}));
  } catch (e) {
    io.err(mktCliJson({ error: { code: (e && e.code) || "no_owner" } }));
    return 3;
  }
  try {
    var reply = await client.request({ id: "health", generation: desc && typeof desc.generation === "number" ? desc.generation : 0, action: "health" });
    if (reply && reply.error) {
      var code0 = reply.error.code || "unavailable";
      io.err(mktCliJson({ error: { code: code0 } }));
      return code0 === "stale_generation" ? 5 : 3;
    }
    io.out(mktCliJson(reply && mktGwHasOwn(reply, "result") ? reply.result : reply));
    return 0;
  } catch (e) {
    var code = (e && e.code) || "no_owner";
    // 核身阶段服务端有应答、proof 却对不上（bad_frame）：我们手里的认证材料与 owner 的不一致——语义上就是 unauthorized
    if (code === "no_owner" && e && e.detail === "bad_frame") code = "unauthorized";
    io.err(mktCliJson({ error: { code: code } }));
    if (code === "unauthorized") return 4;
    if (code === "stale_generation") return 5;
    return 3; // no_owner / timeout / busy / bad_version 等：网关不可达族
  } finally {
    try { client.close(); } catch (e2) { /* 尽力 */ }
  }
}

// → Promise<exitCode>；io = { out(str), err(str) }（缺省接 process.stdout/stderr）
function mktRunCli(argv, io) {
  var out = io && typeof io.out === "function" ? io.out : function (s) { try { process.stdout.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var err = io && typeof io.err === "function" ? io.err : function (s) { try { process.stderr.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var consoleIo = { out: out, err: err };
  var args = Array.isArray(argv) ? argv : [];
  if (args[0] === "--selftest") {
    return mktCliSelftest().then(function (code) {
      if (code === 0) out("selftest ok");
      return code;
    });
  }
  if (args[0] === "--health") return mktCliHealth(args.slice(1), consoleIo);
  err("usage: market-engine.cjs --selftest | --health --dir <market-dir>");
  return Promise.resolve(2);
}

if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  mktRunCli(typeof process !== "undefined" ? process.argv.slice(2) : []).then(
    function (code) {
      if (typeof process !== "undefined") process.exitCode = Number(code) || 0;
    },
    function (e) {
      if (typeof process !== "undefined") {
        try { process.stderr.write(mktScrubText(String((e && e.message) || e)) + "\n"); } catch (e2) { /* 尽力 */ }
        process.exitCode = 2;
      }
    }
  );
}
