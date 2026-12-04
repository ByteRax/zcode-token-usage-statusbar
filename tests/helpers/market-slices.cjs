/* tests/helpers/market-slices.cjs —— 行情引擎分片测试装载器。
 * 把指定的层目录（src/market/<layer>/NN-*.cjs，按字典序）拼接进一个函数作用域，
 * 注入只允许 node: 内置模块的 require，并按名暴露指定的内部符号供单测使用。
 * 用法：loadMarket({ layers: ["core", "transport"], expose: ["mktErr", "mktCreateTransport"] })
 * 六个层目录齐全时同样可用（显式传层名；目录不存在就跳过，与 build_market.py 同序）。 */
"use strict";

const fs = require("fs");
const path = require("path");

const ALLOWED_LAYERS = ["core", "transport", "providers", "services", "gateway", "lifecycle"];
const PART_RE = /^\d\d-[A-Za-z0-9_-]+\.cjs$/;

function layerFiles(repoRoot, layer) {
  const dir = path.join(repoRoot, "src", "market", layer);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir).filter((f) => PART_RE.test(f)).sort().map((f) => path.join(dir, f));
}

function loadMarket(opts) {
  const o = opts == null ? {} : opts;
  const layers = Array.isArray(o.layers) ? o.layers : ALLOWED_LAYERS.slice();
  for (const l of layers) {
    if (ALLOWED_LAYERS.indexOf(l) < 0) throw new Error("loadMarket: unknown layer " + l);
  }
  const repoRoot = path.resolve(__dirname, "..", "..");
  const chunks = [];
  for (const layer of layers) {
    for (const file of layerFiles(repoRoot, layer)) chunks.push(fs.readFileSync(file, "utf8"));
  }
  const source = chunks.join("");
  const names = Array.isArray(o.expose) ? o.expose.slice() : [];
  const tail = "\nreturn {" + names.map((n) => JSON.stringify(n) + ": typeof " + n + " === \"undefined\" ? undefined : " + n).join(",") + "};";
  const factory = new Function("require", "module", "exports", source + tail);
  const module = { exports: {} };
  const sandboxRequire = (id) => {
    if (typeof id !== "string" || id.indexOf("node:") !== 0) {
      throw new Error("loadMarket: 只允许 node: 内置模块 require，实际 " + JSON.stringify(id));
    }
    return require(id);
  };
  return factory(sandboxRequire, module, module.exports);
}

module.exports = { loadMarket, ALLOWED_LAYERS };
