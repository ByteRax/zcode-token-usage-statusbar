/* transport/03-decode.cjs —— GBK 解码与 JSON 解析（旧 00 分片迁移，parse 脱敏收紧：
 * 不回显响应体原文，只带长度信息）。 */
"use strict";

/* GBK 解码：Node/Electron 官方构建带 full-icu；小 icu 环境回退 latin1（ASCII 数值不受影响，
 * 名称可能乱码——解析以数值字段为主，不因解码器缺席而抛未捕获异常，MC-XPORT-07）。 */
let mktGbkDecoder;   // undefined=未探测, null=不可用, TextDecoder=可用
function mktDecodeGbk(buf) {
  if (buf == null) return "";
  if (mktGbkDecoder === undefined) {
    try { mktGbkDecoder = new TextDecoder("gbk"); } catch (e) { mktGbkDecoder = null; }
  }
  if (mktGbkDecoder) {
    try { return mktGbkDecoder.decode(buf); } catch (e) { /* 落到 latin1 */ }
  }
  return Buffer.from(buf).toString("latin1");
}

/* JSON 解析：异常一律转 SourceError(parse)，消息不含响应体原文（只带长度）。 */
function mktParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}
