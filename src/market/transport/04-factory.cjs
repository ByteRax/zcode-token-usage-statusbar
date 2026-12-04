/* transport/04-factory.cjs —— mktCreateTransport（总纲 §4.1 冻结签名）。
 * 返回可调用对象：t(url, opts, call) → {statusCode, headers, stream, abort}（单跳），
 * 同时挂运行时 API（对象属性，非跨层作用域符号）：
 *   t.fetch(url, opts, call) → {statusCode, headers, bytes}——白名单/逐跳重验/DNS 守卫/
 *     大小上限/deadline/Retry-After 全套（providers 层经 call.transport.fetch 出网）。
 *   t.decodeGbk(buf) / t.decodeText(buf) —— GBK 与 UTF-8 解码（迁移自旧 core 分片）。
 * opts = { lookupImpl?, proxy? }；加载期零副作用。 */
"use strict";

function mktCreateTransport(opts) {
  const o = opts == null ? {} : opts;
  const lookup = mktMakeGuardedLookup(o.lookupImpl);
  const proxy = o.proxy && o.proxy.host ? o.proxy : null;

  function request(urlStr, reqOpts, call) {
    const c = call == null ? {} : call;
    return mktHttpsRequest(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      lookup,
      proxy,
      signal: c.signal,
      idleMs: reqOpts && reqOpts.idleMs != null ? reqOpts.idleMs : MKT_LIMITS.idleMs,
    });
  }

  function fetch(urlStr, reqOpts, call) {
    return mktFetchBounded(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      limitBytes: reqOpts == null ? null : reqOpts.limitBytes,
      lookupImpl: o.lookupImpl,
      proxy,
      signal: c_signal(call),
    }, call);
  }
  function c_signal(call) { return call == null ? null : call.signal; }

  function decodeGbk(buf) { return mktDecodeGbk(buf); }
  function decodeText(buf) { return buf == null ? "" : Buffer.from(buf).toString("utf8"); }

  const t = request;
  t.request = request;
  t.fetch = fetch;
  t.decodeGbk = decodeGbk;
  t.decodeText = decodeText;
  return t;
}
