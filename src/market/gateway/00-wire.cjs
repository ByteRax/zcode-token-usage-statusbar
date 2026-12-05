// ===== gateway/00-wire.cjs · 网关线上协议：常量与纯函数 =====
// 依据：总纲 market-center.md（git 历史） §4.2（帧上限、握手/请求/应答形状、角色权限）、
// 架构分册 market-architecture.md（git 历史） §6（帧与校验、权限矩阵、限流计数）。
// 本片只引用 core 层符号（MKT_PROTOCOL_VERSION / mktErr / mktScrubText / mktIsOwn），
// 不做任何 I/O；由 10-server 与 20-client 消费。拼接作用域内声明，勿在本片启动任何定时器。

var mktGwCrypto = require("node:crypto");

// ---- 协议常量（总纲 §4.2 / §6 预算表，冻结值） ----
var MKT_GW_PROTOCOL_V = 1; // 与 core 的 MKT_PROTOCOL_VERSION 同值；本片独立常量避免跨层读对象
var MKT_GW_HANDSHAKE_MAX_BYTES = 4096;
var MKT_GW_REQUEST_MAX_BYTES = 16384;
var MKT_GW_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
var MKT_GW_MAX_CONNECTIONS = 8;
var MKT_GW_IDLE_CLOSE_MS = 5000;
var MKT_GW_LEASE_MAX_MS = 120000;
var MKT_GW_CLOSE_GRACE_MS = 500;

var MKT_GW_ROLES = { mcp: 1, peer: 1 };
var MKT_GW_ACTIONS = { query: 1, health: 1 };
// mcp 角色允许的能力子集 = 7 个 MCP 工具所需（架构分册 §6.2）
var MKT_GW_MCP_CAPABILITIES = {
  "quote.latest": 1,
  "quote.batch": 1,
  "chart.intraday": 1,
  "instrument.search": 1,
  "calendar.economic": 1,
  "news.feed": 1,
  "news.search": 1,
};
// 握手失败码（应答 error 字段取值；bad_frame 为快拒分类，同样回给对端便于排查）
var MKT_GW_HANDSHAKE_ERRORS = { unauthorized: 1, bad_version: 1, busy: 1, bad_frame: 1 };

// ---- UTF-8 严格解码（§6.1：失败 → 快拒 bad_frame） ----
var mktGwUtf8Decoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: true }) : null;

function mktGwDecodeUtf8(buf) {
  if (!mktGwUtf8Decoder) return buf.toString("utf8");
  try {
    return mktGwUtf8Decoder.decode(buf);
  } catch (e) {
    throw mktErr("invalid_data", "frame is not valid utf-8");
  }
}

function mktGwIsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// core 的 mktIsOwn 是「查表取值」（值可能是 false / 0 / null）；判断「有没有这个键」必须用本函数。
// 拿 mktIsOwn 当布尔用，值为 false 的键会被当成不存在——白名单键被跳过、总开关关不掉都出自这里。
function mktGwHasOwn(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
}

// 健康快照的 owner 视图：服务层不知道实例身份，role / owner.instanceId / gateway 诊断块
// （快拒计数，架构分册 §6）由网关应答与 lifecycle 的 health() 共用这一处补齐。
function mktGwOwnerHealthView(snap, instanceId, gatewayStats) {
  if (!mktGwIsPlainObject(snap)) return snap;
  var owner = mktGwIsPlainObject(snap.owner) ? Object.assign({}, snap.owner) : {};
  if (owner.instanceId == null) owner.instanceId = instanceId;
  var out = Object.assign({}, snap, { role: "owner", owner: owner });
  if (gatewayStats) out.gateway = Object.assign({}, gatewayStats);
  return out;
}

// 未知键拒绝（§6.1 字段白名单）
function mktGwCheckKeys(obj, allowed) {
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    if (!mktGwHasOwn(obj, keys[i])) continue;
    if (!mktGwHasOwn(allowed, keys[i])) return false;
  }
  return true;
}

// ---- 握手行解析 ----
// → { ok:true, auth, role, instanceId } | { ok:false, error:"bad_frame"|"bad_version" }
function mktGwParseHandshake(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame" };
  if (!mktGwCheckKeys(obj, { v: 1, auth: 1, role: 1, instanceId: 1 })) return { ok: false, error: "bad_frame" };
  if (obj.v !== MKT_GW_PROTOCOL_V) return { ok: false, error: "bad_version" };
  if (typeof obj.auth !== "string" || obj.auth.length < 16 || obj.auth.length > 512 || !/^[0-9a-f]+$/.test(obj.auth)) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktIsOwn(MKT_GW_ROLES, obj.role)) return { ok: false, error: "bad_frame" };
  if (typeof obj.instanceId !== "string" || obj.instanceId.length < 1 || obj.instanceId.length > 128) {
    return { ok: false, error: "bad_frame" };
  }
  return { ok: true, auth: obj.auth, role: obj.role, instanceId: obj.instanceId };
}

// 认证材料比对：先比长度再常数时间比较（§6.1 / §5.5）
function mktGwAuthEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  var a = Buffer.from(provided, "utf8");
  var b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return mktGwCrypto.timingSafeEqual(a, b);
}

// ---- 请求行解析（一个连接一次请求；白名单外的动作不存在，§4.2） ----
// → { ok:true, id, generation, action, query?, leaseMs? } | { ok:false, error:"bad_frame", id:"" }
function mktGwParseRequest(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame", id: "" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame", id: "" };
  if (!mktGwCheckKeys(obj, { id: 1, generation: 1, action: 1, query: 1, leaseMs: 1 })) {
    return { ok: false, error: "bad_frame", id: typeof obj.id === "string" ? obj.id : "" };
  }
  var id = typeof obj.id === "string" && obj.id.length >= 1 && obj.id.length <= 128 && /^[\x20-\x7e]*$/.test(obj.id) ? obj.id : null;
  if (id == null) return { ok: false, error: "bad_frame", id: "" };
  if (typeof obj.generation !== "number" || !Number.isFinite(obj.generation) || obj.generation < 0 || Math.floor(obj.generation) !== obj.generation) {
    return { ok: false, error: "bad_frame", id: id };
  }
  if (!mktIsOwn(MKT_GW_ACTIONS, obj.action)) return { ok: false, error: "bad_frame", id: id };
  if (obj.action === "query" && !mktGwIsPlainObject(obj.query)) return { ok: false, error: "bad_frame", id: id };
  if (mktGwHasOwn(obj, "leaseMs") && (typeof obj.leaseMs !== "number" || !Number.isFinite(obj.leaseMs) || obj.leaseMs < 0 || obj.leaseMs > MKT_GW_LEASE_MAX_MS)) {
    return { ok: false, error: "bad_frame", id: id };
  }
  var out = { ok: true, id: id, generation: obj.generation, action: obj.action };
  if (obj.action === "query") out.query = obj.query;
  if (mktGwHasOwn(obj, "leaseMs")) out.leaseMs = obj.leaseMs;
  return out;
}

// ---- 角色权限矩阵（架构分册 §6.2） ----
// → null（允许）| { code, message }；mcp 关闭（market_mcp_enabled=false）时查询回 disabled（总纲 §9.4 门 2）
function mktGwCheckPermission(role, action, query, isMcpEnabled) {
  if (action === "health") return null;
  if (action !== "query" || !mktGwIsPlainObject(query)) return { code: "invalid_data", message: "bad request" };
  if (role === "mcp") {
    if (isMcpEnabled === false) return { code: "disabled", message: "market mcp is disabled" };
    var cap = typeof query.capability === "string" ? query.capability : "";
    if (cap.length === 0 || !mktIsOwn(MKT_GW_MCP_CAPABILITIES, cap)) {
      return { code: "unsupported", message: "capability not allowed for role mcp" };
    }
  }
  return null;
}

// 需求租约：mcp 一律按 0（§6.2「忽略并按 0 处理」）；peer 限 0..120000
function mktGwEffectiveLeaseMs(role, leaseMs) {
  if (role !== "peer") return 0;
  var n = Number(leaseMs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
}

// ---- 协议层错误 ----
// unauthorized / bad_version / busy / stale_generation / no_owner / timeout / cancelled 不在
// 总纲 §7 的 16 个 MarketResult 错误码表内，是网关协议层错误；绝不能经 core 的 mktErr 构造
// （mktErr 对表外码抛错）。引擎把它映射进 16 码表（见 10-engine 的 resultFromError）。
function mktGwProtocolError(code, message) {
  var e = new Error(mktScrubText(String(message || code)));
  e.code = String(code);
  e.protocol = true;
  return e;
}

// ---- 应答构造（文本一律经 mktScrubText；认证材料从不进入任何应答字段） ----
function mktGwEncodeLine(value) {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}

function mktGwHandshakeOk(generation, instanceId) {
  return { v: MKT_GW_PROTOCOL_V, ok: true, generation: generation, instanceId: mktScrubText(String(instanceId == null ? "" : instanceId)) };
}

function mktGwHandshakeError(error) {
  var code = mktIsOwn(MKT_GW_HANDSHAKE_ERRORS, error) ? error : "bad_frame";
  return { v: MKT_GW_PROTOCOL_V, ok: false, error: code };
}

function mktGwRequestOk(id, generation, result) {
  return { id: id, generation: generation, result: result };
}

function mktGwRequestError(id, generation, code, message) {
  var msg = mktScrubText(String(message == null ? "" : message));
  if (msg.length > 500) msg = msg.slice(0, 500) + "…";
  return { id: id, generation: generation, error: { code: String(code), message: msg } };
}

function mktGwLineFits(buf) {
  return buf.length <= MKT_GW_RESPONSE_MAX_BYTES;
}
