/* transport/00-url.cjs —— URL 路由校验（整仓白名单，无路径规则）。
 * 策略拒绝统一 mktErr("network", …, {detail})（总纲 §7），detail 是脱敏码。
 * 从旧 02-market-transport.cjs 保留：原始串预检 → new URL 归一 → 协议/白名单/路径段。 */
"use strict";

/* new URL() 会把 /a/../b 归一、抹掉 :443、把 %2e 当成 .，归一化之后查不出来，先查原始串。 */
function mktRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control-char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded-separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot-segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit-port";
  return null;
}

/* 校验并返回 URL 对象；违规抛 network + 脱敏 detail。 */
function mktAssertAllowedUrl(raw, isRedirect) {
  const bad = (detail) => mktErr("network", "url policy rejected", { detail: isRedirect ? "redirect-rejected:" + detail : detail });
  if (typeof raw !== "string" || raw === "") throw bad("empty-url");
  if (raw.length > MKT_LIMITS.urlMax) throw bad("url-too-long");
  const problem = mktRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("url-parse"); }
  if (u.protocol !== "https:") throw bad("non-https");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (mktNetIsIP(host)) throw bad("ip-literal");
  if (!mktIsOwn(MKT_HOST_SET, host)) throw bad("host-not-allowed");
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot-segment");
  }
  return u;
}
