// ===== gateway/00-wire.cjs · 网关线上协议：常量与纯函数 =====
// 依据：总纲 specs/market-center.md §4.2（帧上限、握手/请求/应答形状、角色权限）、
// 架构分册 specs/market-architecture.md §6（帧与校验、权限矩阵、限流计数）。
// 本片只引用 core 层符号（MKT_PROTOCOL_VERSION / mktErr / mktScrubText / mktIsOwn），
// 不做任何 I/O；由 10-server 与 20-client 消费。拼接作用域内声明，勿在本片启动任何定时器。

var mktGwCrypto = require("node:crypto");

// ---- 协议常量（总纲 §4.2 / §6 预算表，冻结值） ----
var MKT_GW_PROTOCOL_V = 2; // 与 core 的 MKT_PROTOCOL_VERSION 同值；本片独立常量避免跨层读对象（V4.0：2，移除 mcp 角色）
var MKT_GW_HANDSHAKE_MAX_BYTES = 4096;
var MKT_GW_REQUEST_MAX_BYTES = 16384;
var MKT_GW_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
var MKT_GW_MAX_CONNECTIONS = 8;
var MKT_GW_IDLE_CLOSE_MS = 5000;
var MKT_GW_LEASE_MAX_MS = 120000;
var MKT_GW_CLOSE_GRACE_MS = 500;
var MKT_GW_DUMMY_AUTH = "0000000000000000000000000000000000000000000000000000000000000000"; // 服务端身份预核用的哑认证材料（64 个 0：形状合法、必不对）

// 角色：V4.0（NO_MCP）起只有 peer。market MCP 服务与其角色一并移除；旧角色名在握手即被拒（bad_frame）。
var MKT_GW_ROLES = { peer: 1 };
var MKT_GW_ACTIONS = { query: 1, health: 1 };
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

// ---- 角色权限（架构分册 §6.2；V4.0 起仅 peer 一个角色，无按角色裁剪的能力子集） ----
// → null（允许）| { code, message }。query 的 capability 只做形态校验（非空字符串）；能力是否存在、参数是否
// 在白名单内由服务层 validateQuery 判（网关层不持有能力表，避免两处漂移）。未知角色一律拒绝（纵深防御）。
function mktGwCheckPermission(role, action, query) {
  if (role !== "peer") return { code: "unauthorized", message: "unknown role" };
  if (action === "health") return null;
  if (action !== "query" || !mktGwIsPlainObject(query)) return { code: "invalid_data", message: "bad request" };
  if (typeof query.capability !== "string" || query.capability === "" || query.capability.length > 40) {
    return { code: "invalid_data", message: "bad request" };
  }
  return null;
}

// 需求租约：peer 限 0..120000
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

// 服务端证知（challenge–response）：认证不过的握手，服务端在 unauthorized 应答里带上
// proof = HMAC-SHA256(认证材料, "zusage-market-gw-owner-proof/v1|" + 握手里的 instanceId 当 nonce)。
// 只持有认证材料的进程（同一用户的 owner）算得出；应答不透露认证材料，也不透露任何可复用的身份标签——
// 客户端每次换随机 nonce，录下来的旧应答对不上新 nonce。win32 的管道名字空间全机共享，客户端据此在交出认证材料
// 之前先核对服务端身份（gateway/20-client mktGwVerifyOwner、lifecycle/00-owner mktProbeOwner）。
// 不经 mktScrubText：它是逐字节核对的消息认证码，不是给人看的文本。
function mktGwOwnerProof(token, nonce) {
  if (typeof token !== "string" || !token || typeof nonce !== "string" || !nonce) return "";
  return mktGwCrypto.createHmac("sha256", token).update("zusage-market-gw-owner-proof/v1|" + nonce, "utf8").digest("hex");
}

// unauthorized 的应答带 proof（见 mktGwOwnerProof；extra.proof 缺省或为空时不带这个字段）；其余失败码的应答形状不变。
function mktGwHandshakeError(error, extra) {
  var code = mktIsOwn(MKT_GW_HANDSHAKE_ERRORS, error) ? error : "bad_frame";
  var out = { v: MKT_GW_PROTOCOL_V, ok: false, error: code };
  if (code === "unauthorized" && extra && typeof extra.proof === "string" && extra.proof) out.proof = extra.proof;
  return out;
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
