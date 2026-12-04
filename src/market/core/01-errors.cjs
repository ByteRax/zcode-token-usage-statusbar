/* core/01-errors.cjs —— 16 个统一错误码与 mktErr、清洗（总纲 §7、契约分册 §7）。
 * 旧草案的 unsupported_host / unsafe_url / redirect_rejected / too_large / no_source /
 * all_failed / upstream 等 16+1 旧码全部归并：传输层策略拒绝归 network，细节以脱敏
 * detail 附带；错误消息不含凭据、原始请求头、URL 查询串与响应体原文。 */
"use strict";

const MKT_ERRORS = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota",
  "rate_limit", "timeout", "network", "http", "parse", "invalid_data",
  "stale", "budget", "cancelled", "unavailable",
];

class MarketError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MarketError";
    this.code = code;
  }
}

function mktErr(code, message, extra) {
  const safeCode = MKT_ERRORS.indexOf(code) >= 0 ? code : "unavailable";
  const e = new MarketError(message == null ? safeCode : String(message), safeCode);
  if (extra && typeof extra === "object") {
    for (const k of Object.keys(extra)) {
      if (k === "code" || k === "message") continue;
      try { e[k] = extra[k]; } catch (err) { /* 只读属性放弃 */ }
    }
  }
  return e;
}

/* 通用脱敏（core 层）：控制字符清理、Bearer/Authorization 头、查询串里的 token 类参数、
 * 长 hex 串（可能是凭据指纹）一律替换为 "sk-…"，长度截断。金十客户端与源另按
 * Token 原文精确替换（两层独立清洗，见 providers/05-jin10.cjs）。 */
function mktScrubText(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ");
  s = s.replace(/(Bearer\s+)[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/(Basic\s+)[A-Za-z0-9+/=_-]{8,}/gi, "$1sk-\u2026");
  s = s.replace(/(authorization\s*[:=]\s*)(?:\S{1,10}\s+)?[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/([?&](?:token|apikey|api_key|access_token|key|secret|signature|sign)=)[^&\s"']+/gi, "$1sk-\u2026");
  s = s.replace(/\b[0-9a-fA-F]{32,}\b/g, "sk-\u2026");
  if (s.length > 200) s = s.slice(0, 200) + "\u2026";
  return s;
}

/* 错误出口统一过这里：code 收敛到 16 码，message/detail 脱敏，保留 retryAt。 */
function mktScrubErr(err) {
  const code = err && err.code != null && MKT_ERRORS.indexOf(err.code) >= 0 ? err.code : "unavailable";
  const out = mktErr(code, mktScrubText(err && err.message));
  if (err && err.detail != null) out.detail = mktScrubText(err.detail);
  if (err && err.retryAt != null) out.retryAt = err.retryAt;
  if (err && err.httpStatus != null) out.httpStatus = err.httpStatus;
  if (err && err.retryAfterMs != null) out.retryAfterMs = err.retryAfterMs;
  return out;
}
