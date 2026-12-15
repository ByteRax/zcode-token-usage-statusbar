"use strict";

/* JSON.parse alone discards duplicate keys; scan the already parsed grammar to
 * reject duplicates, prototype keys and non-finite numbers before returning it. */
function parseThemeJson(text) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 65536) throw new SyntaxError("invalid JSON");
  const result = JSON.parse(text);
  let pos = 0;
  function ws() { while (/[\x20\x09\x0a\x0d]/.test(text[pos] || "\0")) pos++; }
  function string() {
    const start = pos++;
    while (pos < text.length) {
      const c = text[pos++];
      if (c === "\\") pos++;
      else if (c === '"') return JSON.parse(text.slice(start, pos));
    }
    throw new SyntaxError("unterminated string");
  }
  function value(depth) {
    if (depth > 64) throw new SyntaxError("depth");
    ws();
    if (text[pos] === "{") {
      pos++; ws();
      const seen = new Set();
      if (text[pos] === "}") { pos++; return; }
      for (;;) {
        ws(); const key = string();
        if (seen.has(key) || key === "__proto__" || key === "constructor" || key === "prototype") throw new SyntaxError("unsafe key");
        seen.add(key); ws(); pos++; value(depth + 1); ws();
        if (text[pos++] === "}") return;
      }
    }
    if (text[pos] === "[") {
      pos++; ws();
      if (text[pos] === "]") { pos++; return; }
      for (;;) { value(depth + 1); ws(); if (text[pos++] === "]") return; }
    }
    if (text[pos] === '"') { string(); return; }
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(pos));
    if (!match) throw new SyntaxError("invalid value");
    if (match[0] !== "true" && match[0] !== "false" && match[0] !== "null" && !Number.isFinite(Number(match[0]))) throw new SyntaxError("non-finite number");
    pos += match[0].length;
  }
  value(0); ws();
  if (pos !== text.length) throw new SyntaxError("trailing data");
  return result;
}
module.exports = { parseThemeJson };
