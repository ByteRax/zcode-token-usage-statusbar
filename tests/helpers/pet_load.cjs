/* 宠物素材库主进程模块的测试加载助手（v554，specs/pet-library.md）。
 *
 * pet-library.cjs 由 scripts/build_pet.py 把 src/pet/[0-9][0-9]-*.cjs 按文件名序逐字节拼接而成，
 * 各分片共享同一作用域。并行开发期间根产物由主 Agent 统一构建，单个分片的测试不能依赖它——
 * 这里直接读分片源码拼接后按 CommonJS 编译，并在末尾追加一段导出全部顶层绑定的收尾，这样
 * 任一分片子集都能单独加载：
 *
 *   const { loadPetLibrary } = require("./helpers/pet_load.cjs");
 *   const pet = loadPetLibrary();                              // 全部分片
 *   const parse = loadPetLibrary({ slices: ["00-parse.cjs"] }); // 只要解析分片
 *
 * opts.extra：把一段测试专用源码追加到全部分片之后、收尾导出之前编译（用于向模块作用域注入
 * 尚未合并分片的替身，如 14-anim-ext 的 petAnimExtRoutePre 桩）。不影响既有调用方。
 *
 * 约束：分片的顶层声明只允许 `function NAME(`、`async function NAME(`、`class NAME`、
 * `const|let|var NAME =`（顶层不许解构声明），否则不会被导出。
 * 根产物与分片拼接是否逐字节一致由 `python3 scripts/build_pet.py --check` 守护，不在这里重复。 */
"use strict";
const fs = require("fs");
const path = require("path");
const Module = require("module");

const ROOT = path.resolve(__dirname, "..", "..");
const PART_RE = /^[0-9]{2}-[A-Za-z0-9_-]+\.cjs$/;

function listSlices(root = ROOT) {
  const dir = path.join(root, "src", "pet");
  return fs.readdirSync(dir).filter((n) => PART_RE.test(n)).sort();
}

function readSlices(slices, root = ROOT) {
  const names = slices && slices.length ? slices : listSlices(root);
  return names.map((n) => {
    if (!PART_RE.test(n)) throw new Error("pet_load: 非法分片名 " + n);
    const file = path.join(root, "src", "pet", n);
    if (!fs.existsSync(file)) throw new Error("pet_load: 分片尚不存在 " + n + "（并行开发中，稍后重试）");
    return fs.readFileSync(file, "utf8");
  });
}

/* 顶层绑定名：行首（零缩进）的 function / async function / class / const|let|var NAME。 */
function topLevelNames(src) {
  const names = [];
  const re = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^class\s+([A-Za-z_$][\w$]*)|^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(src))) names.push(m[1] || m[2] || m[3]);
  return Array.from(new Set(names));
}

function loadPetLibrary(opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  const parts = readSlices(opts.slices, root);
  if (opts.extra) parts.push(String(opts.extra));   // 测试替身注入（见文件头注释）
  const body = parts.join("\n");
  const names = topLevelNames(body);
  const epilogue = "\n/* pet_load.cjs 测试收尾：导出全部顶层绑定 */\nmodule.exports = {\n" +
    names.map((n) => "  " + n + ": typeof " + n + ' === "undefined" ? undefined : ' + n).join(",\n") + "\n};\n";
  const filename = path.join(root, "pet-library.cjs");
  const mod = new Module("pet-library-under-test", null);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(root);
  mod._compile(body + epilogue, filename);
  return mod.exports;
}

module.exports = { loadPetLibrary, listSlices, topLevelNames, ROOT };
