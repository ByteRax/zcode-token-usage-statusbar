"use strict";
/* 主进程业务域夹具：整份 vm 加载 inject-main.cjs 的测试接入监督核与域文件的最小接线。
 * 用法（沙箱里各加一个分支）：
 *   readFileSync: file => … : mainRuntime.isRuntimeModule(file) ? mainRuntime.readRuntimeModule(file) : ""
 *   require(name) { if (name === "./main-supervisor.cjs") return mainRuntime.supervisor(); … }
 * 域源码取仓库真文件，监督核是真实模块（只依赖 node 内建）。没接这两处的夹具里各域停用（DISABLED）、
 * 内核照常加载——与残缺安装的降级形态一致。需要驱动热换的用例另配可写的 mock fs，见
 * tests/inject-main-runtime.test.cjs。 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..", "..");
const SUPERVISOR = path.join(ROOT, "main-supervisor.cjs");
const MODULE_RE = /(?:^|[\\/])(?:main-supervisor|domain-[a-z0-9-]+)\.cjs$/;

function isRuntimeModule(file) { return MODULE_RE.test(String(file)); }
function readRuntimeModule(file) { return fs.readFileSync(path.join(ROOT, path.basename(String(file))), "utf8"); }
function supervisor() { return require(SUPERVISOR); }
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

/* 内核重启契约（inject-main.cjs 的 LOADER_TRACKED 字面量）里的文件名；读不到返回空表 */
function trackedModules(kernelSource) {
  const m = /const LOADER_TRACKED = \[([^\]]*)\]/.exec(String(kernelSource || ""));
  const names = m ? m[1].match(/"[^"]+"/g).map((q) => q.slice(1, -1)) : [];
  /* Theme Engine 2.0：theme-engine.js 已退出启动指纹（懒加载），但它仍是真实存在的运行文件，
   * 懒加载链（kick/theme-engine-load/热换）要按需读它——夹具的 mock FS 仍须预置其字节。 */
  if (names.length && !names.includes("theme-engine.js")) names.push("theme-engine.js");
  return names;
}

module.exports = { ROOT, SUPERVISOR, isRuntimeModule, readRuntimeModule, supervisor, sha256, trackedModules };
