"use strict";
/* T061 社区 OAuth 设备码授权（specs/community.md §7、community-bridge-contract.md §6.2）。
 * GitHub Device Flow：start → POST {oauthBase}/login/device/code 拿 user_code／verification_uri；
 * poll → POST {oauthBase}/login/oauth/access_token（authorization_pending 继续、slow_down 退避、
 * access_denied／expired_token 终止），成功取 access_token 再 GET {apiBase}/user 核身份后才落盘。
 * 红线（用户 2026-12-27 解锁口径）：
 *   - client_id 用 GitHub CLI 的公开 OAuth App 常量（公开客户端、无 client_secret、只申请
 *     public_repo）；环境变量 ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID 可覆盖，非 20 位十六进制一律回退常量。
 *   - device_code 只留在模块内存：不进任何返回值、日志、错误文案与落盘文件。
 *   - token 只落 <dataPath>/community/oauth.json 一个专用文件：0600 权限、临时文件＋rename 原子写、
 *     字段最小化（token＋身份三元组＋时间戳）；绝不进配置 JSON、草稿、ext-status、页面与日志。
 *     公开客户端无法代用户撤销服务端授权（需 client_secret）：clear() 只删本地记录，页面文案引导
 *     用户到 GitHub Settings → Applications 手动撤销。
 *   - 网络 transport 可注入（测试用假 transport，零真实请求）；缺省实现走 Node 原生 https，
 *     且 https 模块在首笔真实请求时才加载（与 community-write 的惰性子进程引入同款纪律）。
 *   - 日志只有状态机迁移与错误码（经 redact 脱敏并截断），绝不记 token／device_code／响应体原文。
 *   - bearerExecFactory(token) 返回与 execFile("gh", args, opts, cb) 同回调契约的执行器：只解析
 *     community-write／community-upload 实际用到的 gh api 参数形态（api＋端点、-X METHOD、
 *     --input <文件>、-f key=value、-H 头），出现任何未识别形态直接报错不猜。
 * 顶层零副作用零定时器零子进程：https 在首笔请求时惰性 require，模块加载只定义常量与函数。 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEFAULT_OAUTH_BASE = "https://github.com";
const DEFAULT_API_BASE = "https://api.github.com";
/* GitHub CLI 的公开 OAuth App client_id（20 位十六进制公开值，公开客户端无 client_secret）。 */
const DEFAULT_CLIENT_ID = "178c6fc778ccc68e1d6a";
const CLIENT_ID_RE = /^[0-9a-f]{20}$/;
const ENV_CLIENT_ID_KEY = "ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID";
const OAUTH_SCOPE = "public_repo";
const GRANT_DEVICE = "urn:ietf:params:oauth:grant-type:device_code";
const STORE_DIR_PARTS = ["community"];
const STORE_NAME = "oauth.json";
const RECORD_VERSION = 1;

const DEVICE_CODE_PATH = "/login/device/code";
const TOKEN_PATH = "/login/oauth/access_token";
const USER_PATH = "/user";

const DEFAULT_TIMEOUT_MS = 15 * 1000;        // 单笔 OAuth 请求超时
const DEFAULT_EXPIRES_MS = 900 * 1000;       // 服务端缺省会话时长（GitHub 缺省 900 秒）
const DEFAULT_INTERVAL_MS = 5 * 1000;        // 服务端缺省轮询间隔
const INTERVAL_MAX_MS = 30 * 1000;           // slow_down 退避上限
const SLOW_DOWN_STEP_MS = 5 * 1000;          // slow_down 固定加 5 秒
const MAX_BODY_BYTES = 1024 * 1024;          // OAuth／user 回包大小上限
/* 响应字段白名单形状（宁可拒绝，不放宽）。 */
const DEVICE_CODE_RE = /^[A-Za-z0-9._~-]{8,256}$/;
const USER_CODE_RE = /^[A-Z0-9-]{4,16}$/;
const LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;                       // 与 community-auth 同规格
const TOKEN_RE = /^gh[opusr]_[A-Za-z0-9]{20,255}$/;            // GitHub token 家族形态
const AVATAR_PREFIXES = ["https://github.com/", "https://avatars.githubusercontent.com/"];
const ENDPOINT_RE = /^[A-Za-z0-9._~:/?=&+-]+$/;                // bearerExec 端点白名单（无空白无控制符）
const API_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"];
/* bearerExec 的网络失败按 OS 类字符串码回（gh 从不产生这些码，消费方分类器据此归 network）。 */
const NETWORK_CODES = ["ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ETIMEDOUT", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"];

/* 脱敏（模块内统一出口）：token 家族形态与 Bearer 头一律替换为 [REDACTED]，再截断。 */
function redact(text) {
  let msg = String(text == null ? "" : text).replace(/[\r\n]+/g, " ").trim();
  msg = msg
    .replace(/gh[opusr]_[A-Za-z0-9_]+/g, "[REDACTED]")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/g, "Bearer [REDACTED]");
  return msg.slice(0, 200);
}

/* 环境覆盖只此一处（ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID）：非 20 位十六进制静默回退常量；
 * env 读取仅服务于该覆盖（下行为全模块唯一的环境读取点，安全守卫逐行核对），绝不外泄。 */
function envClientId() {
  try {
    if (typeof process !== "object" || process === null) return "";
    const raw = typeof process.env[ENV_CLIENT_ID_KEY] === "string" ? process.env["ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID"].trim() : "";
    return CLIENT_ID_RE.test(raw) ? raw : "";
  } catch (e) { return ""; }
}

function copyIdentity(identity) {
  return identity ? { login: identity.login, id: identity.id, avatarUrl: identity.avatarUrl } : null;
}

/* options = { dataPath, transport?, https?, fs?, now?, log?, clientId?, oauthBase?, apiBase?, timeoutMs? }。
 * transport 可注入（测试用假 transport，零真实网络）；缺省实现走 Node 原生 https（deps.https 仅供
 * 缺省传输的测试替换）。fs 注入只用于凭据文件读写。全部注入点缺省时行为确定。 */
function createCommunityOAuth(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  if (typeof opts.dataPath !== "string" || opts.dataPath === "") throw new TypeError("community-oauth: dataPath 必须是非空字符串");
  if (opts.transport !== undefined && typeof opts.transport !== "function") throw new TypeError("community-oauth: transport 必须是函数");
  if (opts.fs !== undefined && (!opts.fs || typeof opts.fs !== "object")) throw new TypeError("community-oauth: fs 必须是对象");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-oauth: now 必须是函数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-oauth: log 必须是函数");
  if (opts.clientId !== undefined && (typeof opts.clientId !== "string" || !CLIENT_ID_RE.test(opts.clientId))) {
    throw new TypeError("community-oauth: clientId 必须是 20 位十六进制");
  }
  if (opts.oauthBase !== undefined && (typeof opts.oauthBase !== "string" || opts.oauthBase.indexOf("https://") !== 0)) {
    throw new TypeError("community-oauth: oauthBase 必须是 https URL");
  }
  if (opts.apiBase !== undefined && (typeof opts.apiBase !== "string" || opts.apiBase.indexOf("https://") !== 0)) {
    throw new TypeError("community-oauth: apiBase 必须是 https URL");
  }
  if (opts.timeoutMs !== undefined && (typeof opts.timeoutMs !== "number" || !(opts.timeoutMs > 0))) {
    throw new TypeError("community-oauth: timeoutMs 必须是正数");
  }

  const implFs = opts.fs && typeof opts.fs === "object" ? opts.fs : fs;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const oauthBase = (typeof opts.oauthBase === "string" ? opts.oauthBase : DEFAULT_OAUTH_BASE).replace(/\/+$/, "");
  const apiBase = (typeof opts.apiBase === "string" ? opts.apiBase : DEFAULT_API_BASE).replace(/\/+$/, "");
  const clientId = typeof opts.clientId === "string" && CLIENT_ID_RE.test(opts.clientId)
    ? opts.clientId
    : (envClientId() || DEFAULT_CLIENT_ID);
  const storeFile = path.join(opts.dataPath, ...STORE_DIR_PARTS, STORE_NAME);

  /* 缺省传输：https 模块首笔真实请求时才加载（注入 transport 的测试全程不触碰真实通道）。 */
  let httpsLib = null;
  function needHttps() {
    if (httpsLib === null) httpsLib = (opts.https && typeof opts.https === "object" ? opts.https : null) || require("node:https");
    return httpsLib;
  }
  const transport = typeof opts.transport === "function"
    ? opts.transport
    : function defaultTransport(req) {
      return new Promise((resolve, reject) => {
        let parsed;
        try { parsed = new URL(req.url); } catch (e) {
          reject(Object.assign(new Error("community-oauth: 请求地址无效"), { code: "network" }));
          return;
        }
        if (parsed.protocol !== "https:") {
          reject(Object.assign(new Error("community-oauth: 只允许 https"), { code: "network" }));
          return;
        }
        let settled = false;
        const done = (err, res) => {
          if (settled) return;
          settled = true;
          if (err) reject(err); else resolve(res);
        };
        let request;
        try {
          request = needHttps().request(parsed, { method: req.method || "GET", headers: req.headers || {} });
        } catch (e) {
          done(Object.assign(new Error(redact(e && e.message)), { code: "network", cause: e && typeof e.code === "string" ? e.code : null }));
          return;
        }
        request.setTimeout(timeoutMs, () => {
          try { request.destroy(); } catch (e) { /* 已销毁 */ }
          done(Object.assign(new Error("community-oauth: 请求超时"), { code: "timeout" }));
        });
        request.on("error", (e) => {
          done(Object.assign(new Error(redact(e && e.message)), { code: "network", cause: e && typeof e.code === "string" ? e.code : null }));
        });
        request.on("response", (response) => {
          const chunks = [];
          let total = 0;
          let oversize = false;
          response.on("data", (chunk) => {
            if (oversize) return;
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
              oversize = true;
              try { response.destroy(); } catch (e) { /* 已销毁 */ }
              done(Object.assign(new Error("community-oauth: 响应超过大小上限"), { code: "response_too_large" }));
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () => {
            if (oversize) return;
            done(null, { status: response.statusCode, headers: response.headers || {}, body: Buffer.concat(chunks).toString("utf8") });
          });
          response.on("error", () => {
            done(Object.assign(new Error("community-oauth: 响应中断"), { code: "network" }));
          });
        });
        if (typeof req.body === "string") request.end(req.body);
        else request.end();
      });
    };

  let memRecord = null;      // 内存权威记录（含 token，只在扩展侧；status()/read() 不含 token）
  let active = null;         // 单活授权会话（device_code 只在这里）
  let starting = false;      // start 在途互斥
  let sessionSeq = 0;

  function logLine(message) {
    try { log("community-oauth " + message); } catch (e) { /* 注入的日志不能打断调用链 */ }
  }

  /* ---------- 存储：<dataPath>/community/oauth.json，0600＋临时文件＋rename 原子写 ---------- */

  function validRecordShape(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (typeof data.token !== "string" || !TOKEN_RE.test(data.token)) return null;
    if (typeof data.login !== "string" || !LOGIN_RE.test(data.login)) return null;
    if (!Number.isInteger(data.id) || data.id <= 0) return null;
    let avatarUrl = null;
    if (typeof data.avatarUrl === "string" && data.avatarUrl !== "") {
      avatarUrl = AVATAR_PREFIXES.some((prefix) => data.avatarUrl.indexOf(prefix) === 0) ? data.avatarUrl : null;
    }
    return {
      v: RECORD_VERSION,
      token: data.token,
      login: data.login,
      id: data.id,
      avatarUrl: avatarUrl,
      updatedAt: typeof data.updatedAt === "number" && Number.isFinite(data.updatedAt) ? data.updatedAt : now(),
    };
  }

  /* 读盘并校验形状：缺文件／坏 JSON／形状不对一律 null（坏文件自愈——下次成功写盘原子替换）。 */
  function readStore() {
    let raw;
    try { raw = implFs.readFileSync(storeFile, "utf8"); } catch (e) { return null; }
    let data;
    try { data = JSON.parse(raw); } catch (e) { return null; }
    return validRecordShape(data);
  }

  /* 0600＋wx 独占创建＋rename 的原子写；临时名只含常量、时钟与随机串，无任何用户文本。 */
  function writeStore(record) {
    const dir = path.dirname(storeFile);
    const tmp = path.join(dir, "." + STORE_NAME.replace(/\.json$/, "") + "-" + String(now()) + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
    try {
      implFs.mkdirSync(dir, { recursive: true });
      implFs.writeFileSync(tmp, JSON.stringify(record), { encoding: "utf8", mode: 0o600, flag: "wx" });
      implFs.renameSync(tmp, storeFile);
    } catch (e) {
      try { implFs.unlinkSync(tmp); } catch (e2) { /* 清理失败不改变结果 */ }
      throw e;
    }
    try { implFs.chmodSync(storeFile, 0o600); } catch (e) { /* 已按 0600 创建：补chmod失败不改变结果 */ }
  }

  function clearStore() {
    try {
      implFs.unlinkSync(storeFile);
    } catch (e) {
      if (e && e.code === "ENOENT") return false;
      throw e;
    }
    return true;
  }

  /* ---------- 公开面 ---------- */

  /* 数据面用（只在扩展侧内存：读 transport 的 tokenGetter、bearerExec 提供者）。含 token。 */
  function record() {
    return memRecord ? {
      v: memRecord.v, token: memRecord.token, login: memRecord.login, id: memRecord.id,
      avatarUrl: memRecord.avatarUrl, updatedAt: memRecord.updatedAt,
    } : null;
  }

  /* 状态快照（页面与 community-auth 消费）：绝不含 token。 */
  function status() {
    if (memRecord) return { state: "connected", identity: { login: memRecord.login, id: memRecord.id, avatarUrl: memRecord.avatarUrl }, pendingSince: null };
    if (active !== null && now() < active.expiresAt) return { state: "pending", identity: null, pendingSince: active.startedAt };
    return { state: "none", identity: null, pendingSince: null };
  }

  /* 发起：POST {oauthBase}/login/device/code。device_code 只留在会话对象里。 */
  function start() {
    if (starting) return Promise.resolve({ ok: false, error: "busy" });
    if (active !== null) {   // 单活：再次发起即作废旧会话（迟到回包按纪元丢弃）
      active.epoch += 1;
      active.cancelled = true;
      active = null;
      logLine("superseded");
    }
    starting = true;
    const body = "client_id=" + encodeURIComponent(clientId) + "&scope=" + encodeURIComponent(OAUTH_SCOPE);
    return transport({
      url: oauthBase + DEVICE_CODE_PATH,
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(Buffer.byteLength(body, "utf8")),
      },
      body: body,
    }).then((res) => {
      starting = false;
      if (!res || typeof res.status !== "number" || res.status < 200 || res.status > 299 || typeof res.body !== "string") {
        logLine("start protocol");
        return { ok: false, error: "protocol" };
      }
      let data;
      try { data = JSON.parse(res.body); } catch (e) { data = null; }
      if (!data || typeof data !== "object"
        || typeof data.device_code !== "string" || !DEVICE_CODE_RE.test(data.device_code)
        || typeof data.user_code !== "string" || !USER_CODE_RE.test(data.user_code)
        || typeof data.verification_uri !== "string" || data.verification_uri.indexOf("https://") !== 0
        || data.verification_uri.length > 200) {
        logLine("start protocol");
        return { ok: false, error: "protocol" };
      }
      const expiresSec = typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0 ? data.expires_in : DEFAULT_EXPIRES_MS / 1000;
      const intervalSec = typeof data.interval === "number" && Number.isFinite(data.interval) && data.interval > 0 ? data.interval : DEFAULT_INTERVAL_MS / 1000;
      sessionSeq += 1;
      active = {
        id: "s" + String(sessionSeq),
        deviceCode: data.device_code,           // 只留内存：不进任何返回值／日志／落盘
        userCode: data.user_code,
        verificationUri: data.verification_uri,
        startedAt: now(),
        expiresAt: now() + Math.min(expiresSec * 1000, 24 * 60 * 60 * 1000),
        intervalMs: Math.min(Math.max(intervalSec * 1000, 1000), 120 * 1000),
        epoch: 0,
        cancelled: false,
        busy: false,
      };
      logLine("start session=" + active.id);
      return {
        ok: true,
        sessionId: active.id,
        userCode: active.userCode,
        verificationUri: active.verificationUri,
        expiresIn: active.expiresAt - active.startedAt,
        interval: active.intervalMs,
      };
    }, (err) => {
      starting = false;
      const code = err && err.code === "timeout" ? "timeout" : "network_error";
      logLine("start " + code);
      return { ok: false, error: code };
    });
  }

  /* 解析 token 端点回包：JSON 优先，表单编码兜底（GitHub 两种都有）。 */
  function parseTokenBody(body) {
    try {
      const data = JSON.parse(body);
      if (data && typeof data === "object") return data;
    } catch (e) { /* 表单编码兜底 */ }
    try {
      const params = new URLSearchParams(body);
      const obj = {};
      for (const [key, value] of params) obj[key] = value;
      return Object.keys(obj).length ? obj : null;
    } catch (e) { return null; }
  }

  /* Bearer 拉取公开身份（login 过白名单、id 正整数、头像走 community-auth 同款主机白名单）。 */
  function fetchIdentity(token) {
    return transport({
      url: apiBase + USER_PATH,
      method: "GET",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "User-Agent": "zcode-token-usage-statusbar community",
      },
      body: null,
    }).then((res) => {
      if (!res || typeof res.status !== "number" || res.status < 200 || res.status > 299 || typeof res.body !== "string") return null;
      let data;
      try { data = JSON.parse(res.body); } catch (e) { return null; }
      if (!data || typeof data !== "object") return null;
      if (typeof data.login !== "string" || !LOGIN_RE.test(data.login)) return null;
      if (!Number.isInteger(data.id) || data.id <= 0) return null;
      let avatarUrl = null;
      if (typeof data.avatar_url === "string" && data.avatar_url !== "") {
        avatarUrl = AVATAR_PREFIXES.some((prefix) => data.avatar_url.indexOf(prefix) === 0) ? data.avatar_url : null;
      }
      return { login: data.login, id: data.id, avatarUrl: avatarUrl };
    }, () => null);
  }

  /* 轮询：每次只发一笔 token 请求；pending／slow_down 由页面按回包 interval 再排下一轮。 */
  function poll(sessionId) {
    const session = active;
    if (!session || session.id !== sessionId || session.cancelled) {
      return Promise.resolve({ ok: false, error: "no_session" });
    }
    if (session.busy) return Promise.resolve({ ok: false, error: "busy" });
    if (now() >= session.expiresAt) {
      active = null;
      logLine("expired session=" + sessionId);
      return Promise.resolve({ ok: false, error: "expired" });
    }
    session.busy = true;
    const myEpoch = session.epoch;
    const isLive = () => active === session && session.epoch === myEpoch && !session.cancelled;
    const body = "client_id=" + encodeURIComponent(clientId)
      + "&device_code=" + encodeURIComponent(session.deviceCode)
      + "&grant_type=" + encodeURIComponent(GRANT_DEVICE);
    return transport({
      url: oauthBase + TOKEN_PATH,
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(Buffer.byteLength(body, "utf8")),
      },
      body: body,
    }).then(async (res) => {
      if (!isLive()) return { ok: false, error: "cancelled" };
      if (!res || typeof res.status !== "number" || res.status < 200 || res.status > 299 || typeof res.body !== "string") {
        logLine("poll protocol");
        return { ok: false, error: "protocol" };
      }
      const data = parseTokenBody(res.body);
      const errCode = data && typeof data.error === "string" ? data.error : "";
      if (errCode === "authorization_pending") {
        logLine("poll pending");
        return { ok: true, status: "pending", interval: session.intervalMs };
      }
      if (errCode === "slow_down") {
        session.intervalMs = Math.min(session.intervalMs + SLOW_DOWN_STEP_MS, INTERVAL_MAX_MS);
        logLine("poll slow_down interval=" + session.intervalMs);
        return { ok: true, status: "pending", interval: session.intervalMs };
      }
      if (errCode === "access_denied") {
        active = null;
        logLine("denied session=" + sessionId);
        return { ok: false, error: "denied" };
      }
      if (errCode === "expired_token") {
        active = null;
        logLine("expired session=" + sessionId);
        return { ok: false, error: "expired" };
      }
      const accessToken = data && typeof data.access_token === "string" ? data.access_token : "";
      if (errCode !== "" || !TOKEN_RE.test(accessToken)) {
        logLine("poll protocol");
        return { ok: false, error: "protocol" };
      }
      if (!isLive()) return { ok: false, error: "cancelled" };
      const identity = await fetchIdentity(accessToken);
      if (!isLive()) return { ok: false, error: "cancelled" };
      if (!identity) {
        active = null;
        logLine("identity_failed session=" + sessionId);
        return { ok: false, error: "identity_failed" };
      }
      const nextRecord = validRecordShape({
        v: RECORD_VERSION,
        token: accessToken,
        login: identity.login,
        id: identity.id,
        avatarUrl: identity.avatarUrl,
        updatedAt: now(),
      });
      if (!nextRecord) {
        active = null;
        logLine("protocol");
        return { ok: false, error: "protocol" };
      }
      try {
        writeStore(nextRecord);   // 纪元在写前同步复查：取消后迟到回包绝不落盘
      } catch (e) {
        active = null;
        logLine("write_failed");
        return { ok: false, error: "write_failed" };
      }
      active = null;
      memRecord = nextRecord;
      logLine("authorized login=" + identity.login);
      return {
        ok: true, status: "authorized",
        identity: { login: identity.login, id: identity.id, avatarUrl: identity.avatarUrl },
        identityKey: "user:" + identity.login,
      };
    }, (err) => {
      if (!isLive()) return { ok: false, error: "cancelled" };
      const code = err && err.code === "timeout" ? "timeout" : "network_error";
      logLine("poll " + code);
      return { ok: false, error: code };
    }).then((outcome) => {
      if (session.epoch === myEpoch && active === session) session.busy = false;
      return outcome;
    }, (e) => {
      if (session.epoch === myEpoch && active === session) session.busy = false;
      return { ok: false, error: "network_error" };   // 兜底：轮询链任何异常都结构化，绝不外抛
    });
  }

  /* 取消：推进纪元，迟到回包不写盘。 */
  function cancel(sessionId) {
    const session = active;
    if (!session || session.id !== sessionId) return { ok: false, error: "no_session" };
    session.epoch += 1;
    session.cancelled = true;
    active = null;
    logLine("cancel session=" + sessionId);
    return { ok: true };
  }

  /* 断开：清本地记录与会话（公开客户端无法撤销服务端授权——页面文案引导 GitHub Settings）。 */
  function clear() {
    if (active !== null) {
      active.epoch += 1;
      active.cancelled = true;
      active = null;
    }
    memRecord = null;
    let removed = false;
    try { removed = clearStore(); } catch (e) {
      logLine("write_failed");
      return { ok: false, error: "write_failed" };
    }
    logLine(removed ? "clear" : "clear absent");
    return { ok: true, cleared: removed };
  }

  /* 显式写盘（工具层不直接用；测试与未来扩展面用）：形状校验后才落盘并更新内存。 */
  function write(input) {
    const next = validRecordShape(input);
    if (!next) return { ok: false, error: "invalid_input" };
    try { writeStore(next); } catch (e) {
      logLine("write_failed");
      return { ok: false, error: "write_failed" };
    }
    memRecord = next;
    logLine("save");
    return { ok: true };
  }

  function read() {
    return readStore();
  }

  /* ---------- Bearer 执行器：与 execFile("gh", args, opts, cb) 同回调契约 ----------
   * 只支持 community-write／community-upload 实际用到的参数形态：
   *   ["api", <端点>]                                                  （GET，端点可带查询串）
   *   ["api", <端点>, "-X", <METHOD>]                                   （无请求体写）
   *   ["api", <端点>, "-X", <METHOD>, "--input", <0600 请求体文件>]      （JSON 请求体）
   *   ["api", <端点>, "-X", "POST", "-f", "content=<枚举>"]             （表单字段）
   *   ["api", "-X", <METHOD>, <端点>, "-H", "Content-Type: …", "--input", <文件>]（上传链顺序）
   * 出现任何其它形态（未知旗标、双端点、缺端点等）直接回 invalid_input 类错误，不猜。 */
  function parseGhArgs(args) {
    if (!Array.isArray(args) || args.length < 2 || args[0] !== "api") return null;
    let method = "GET";
    let endpoint = null;
    let inputPath = null;
    const formFields = [];
    const headerList = [];
    let i = 1;
    while (i < args.length) {
      const a = args[i];
      if (a === "-X" || a === "--method") {
        if (typeof args[i + 1] !== "string" || !/^[A-Za-z]{3,10}$/.test(args[i + 1])) return null;
        method = args[i + 1].toUpperCase();
        i += 2;
      } else if (a === "--input") {
        if (typeof args[i + 1] !== "string" || args[i + 1] === "" || args[i + 1].charAt(0) === "-") return null;
        inputPath = args[i + 1];
        i += 2;
      } else if (a === "-f" || a === "-F") {
        if (typeof args[i + 1] !== "string" || args[i + 1].indexOf("=") < 1) return null;
        formFields.push(args[i + 1]);
        i += 2;
      } else if (a === "-H" || a === "--header") {
        if (typeof args[i + 1] !== "string" || !/^[\w-]+: ?[^\r\n]+$/.test(args[i + 1])) return null;
        headerList.push(args[i + 1]);
        i += 2;
      } else if (typeof a === "string" && a.length > 1 && a.charAt(0) === "-") {
        return null;   // 未识别旗标：不猜
      } else if (endpoint === null && typeof a === "string" && a !== "") {
        endpoint = a;
        i += 1;
      } else {
        return null;   // 第二个位置参数或非字符串：不猜
      }
    }
    if (endpoint === null) return null;
    if (API_METHODS.indexOf(method) < 0) return null;
    if (!ENDPOINT_RE.test(endpoint) || endpoint.indexOf("..") >= 0) return null;
    return { method: method, endpoint: endpoint, inputPath: inputPath, formFields: formFields, headerList: headerList };
  }

  function bearerExecFactory(token) {
    if (typeof token !== "string" || !TOKEN_RE.test(token)) {
      throw new TypeError("community-oauth: bearerExecFactory 需要 shape 合法的 token");
    }
    return function bearerExec(cmd, args, execOpts, cb) {
      const parsed = parseGhArgs(args);
      if (!parsed) {
        setImmediate(() => cb(Object.assign(new Error("invalid_input"), { code: "EINVAL" }), "", "gh: unsupported argument form"));
        return;
      }
      const timeout = execOpts && typeof execOpts.timeout === "number" && execOpts.timeout > 0 ? execOpts.timeout : timeoutMs;
      const maxBuffer = execOpts && typeof execOpts.maxBuffer === "number" && execOpts.maxBuffer > 0 ? execOpts.maxBuffer : MAX_BODY_BYTES;
      let body = null;
      let contentType = null;
      if (parsed.inputPath !== null) {
        try {
          body = implFs.readFileSync(parsed.inputPath, "utf8");
          contentType = "application/json";   // 请求体恒为 JSON（写入／上传链的 0600 临时文件）
        } catch (e) {
          setImmediate(() => cb(Object.assign(new Error(redact(e && e.message)), { code: "ENOENT" }), "", "gh: request body file unreadable"));
          return;
        }
      } else if (parsed.formFields.length) {
        const params = new URLSearchParams();
        for (const field of parsed.formFields) {
          const at = field.indexOf("=");
          params.append(field.slice(0, at), field.slice(at + 1));
        }
        body = params.toString();
        contentType = "application/x-www-form-urlencoded";
      }
      const headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "User-Agent": "zcode-token-usage-statusbar community",
        "X-GitHub-Api-Version": "2022-11-28",
      };
      if (body !== null) headers["Content-Type"] = contentType;
      for (const header of parsed.headerList) {   // args 里的 -H 后到先得：显式头可覆盖上面的缺省
        const at = header.indexOf(":");
        headers[header.slice(0, at).trim()] = header.slice(at + 1).trim();
      }
      let settled = false;
      let timer = null;
      const finish = (error, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (timer !== null) { clearTimeout(timer); timer = null; }
        try { cb(error, stdout, stderr); } catch (e) { /* 消费方回调异常不外抛 */ }
      };
      timer = setTimeout(() => {
        // execFile 超时语义：killed=true → 消费方按 timeout／unknown_outcome 收口
        finish(Object.assign(new Error("command timed out"), { killed: true, signal: "SIGTERM" }), "", "");
      }, timeout);
      if (timer && typeof timer.unref === "function") timer.unref();
      transport({
        url: apiBase + "/" + parsed.endpoint.replace(/^\/+/, ""),
        method: parsed.method,
        headers: headers,
        body: body,
      }).then((res) => {
        const text = res && typeof res.body === "string" ? res.body : "";
        if (Buffer.byteLength(text, "utf8") > maxBuffer) {
          finish(Object.assign(new Error("stdout maxBuffer exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }), "", "");
          return;
        }
        if (!res || typeof res.status !== "number" || res.status < 200 || res.status > 299) {
          const status = res && typeof res.status === "number" ? res.status : 0;
          let message = "";
          try {
            const data = JSON.parse(text);
            if (data && typeof data.message === "string") message = data.message;
          } catch (e) { message = ""; }
          // 形态对齐 gh：gh: HTTP <status>: <message> (<url>) —— 消费方既有分类器按它识别
          // forbidden／not_found／requires authentication 等（redact 兜底防响应体夹带 token）。
          const stderr = "gh: HTTP " + String(status) + ": " + (message ? redact(message) : "request failed") + " (" + apiBase + "/" + parsed.endpoint + ")";
          finish(Object.assign(new Error("http " + String(status)), { code: 1 }), "", stderr);
          return;
        }
        finish(null, text, "");
      }, (err) => {
        if (err && err.code === "timeout") {
          finish(Object.assign(new Error("command timed out"), { killed: true, signal: "SIGTERM" }), "", "");
          return;
        }
        const cause = err && (typeof err.code === "string" && NETWORK_CODES.indexOf(err.code) >= 0
          ? err.code
          : (typeof err.cause === "string" && NETWORK_CODES.indexOf(err.cause) >= 0 ? err.cause : null));
        finish(Object.assign(new Error("network"), { code: cause || "ECONNRESET" }), "", "");
      });
    };
  }

  /* 构造即从盘载入一次（坏文件按 null 收口，不抛）。 */
  memRecord = readStore();

  return { start, poll, cancel, clear, status, record, read, write, redact, bearerExecFactory };
}

module.exports = { createCommunityOAuth, redact };
