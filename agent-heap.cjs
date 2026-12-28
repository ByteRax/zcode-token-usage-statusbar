"use strict";
/* v907 Agent 堆上限提升（主进程冷件，由 inject-main.cjs 在入口求值期同步调用；改动需完全重启 ZCode）。
 * 事实链（2026-12-28 源码＋实机双重证实，宿主 4.2.0/4.2.1）：
 *  - 桌面 agent = Host（utilityProcess）用 child_process.spawn(Electron Helper + ELECTRON_RUN_AS_NODE=1)
 *    拉起的 <resources>/glm/zcode.cjs app-server 子进程。Electron 自带 Node 开着 V8 指针压缩，堆上限
 *    焊死 ~4192 MiB（本机诊断实测 heapLimit=4395630592 字节，v8 串带 .electron.0 后缀），
 *    NODE_OPTIONS／argv 传 --max-old-space-size 均无效——只能换不带指针压缩的独立 Node。
 *  - 宿主官方开关：ZCODE_AGENT_SERVER_COMMAND / ZCODE_AGENT_SERVER_ARGS_JSON / ZCODE_AGENT_SERVER_CWD
 *    三个 env 优先级最高（宿主源码 zcodeAgentProcessManager.ts 的 resolveDefaultZCodeAgentCommand；
 *    官方 zcode-server-cli 同款用法）；Main 经 buildHostProcessEnv 把 process.env 全量透传给 Host，
 *    所以只要在 Host fork 之前写进本进程 env 即生效。本文件在入口求值期运行，早于 app ready 与
 *    Host fork（Host 在 app ready 后才拉起），是注入面里唯一保证赶在 fork 之前的同步点。
 * 做法：config.agent_heap.enabled 开启时写 COMMAND=独立 Node、
 * ARGS_JSON=["--max-old-space-size=<heapMiB>", <resources>/glm/zcode.cjs, "app-server", "--stdio"]。
 * 探针：候选 Node 逐个 --version，须 ≥ v24（与 Electron 44 内置 Node 24 同代——唯一实测过的组合），
 * 取版本最高者；引擎文件缺失、Node 不可用、数值越界任一不过都不设键（fail-open，沿宿主原生方式，
 * 绝不弄哑会话启动），结论写 <runtimeDir>/agent-heap-state.json 供 ⚙ ZCode 增强·Agent 堆上限提升
 * 状态行展示。范围与设置面板、domain-settings.cjs 同值（域不得 require 本文件，两处注释互指）：
 * 下限 4192 MiB（=现行焊死值）、上限=系统内存 80%。开关关闭时绝不删除用户从 shell 自带的同名 env。 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const HEAP_MIN_MIB = 4192;
const HEAP_SHARE = 0.8;
const HEAP_DEFAULT_MIB = 12288;   // 截图实证组合：独立 Node 24 + --max-old-space-size=12288 → 实测 12480 MiB
const NODE_MIN_MAJOR = 24;
const STATE_FILE = "agent-heap-state.json";

function heapMaxMiB(totalBytes) { return Math.floor((totalBytes * HEAP_SHARE) / 1048576); }
/* 4192 下限与 domain-settings.cjs AGENT_HEAP_MIN_MIB、上限与 agentHeapMaxMiB 同值同源（注释互指） */
function normalizeHeapMiB(v, totalBytes) {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : HEAP_DEFAULT_MIB;
  if (n < HEAP_MIN_MIB || n > heapMaxMiB(totalBytes)) return null;   // 越界=配置损坏：fail-open 不应用（域写入侧同范围已拦）
  return n;
}
function buildArgs(heapMiB, enginePath) { return ["--max-old-space-size=" + heapMiB, enginePath, "app-server", "--stdio"]; }

function nodeCandidates(env, home) {
  const out = [];
  const push = (p) => { if (p && out.indexOf(p) < 0) out.push(p); };
  /* 固定路径在前（Homebrew 两个前缀、系统目录），NVM 版本目录按 semver 降序随后，PATH 扫描兜底 */
  push("/opt/homebrew/bin/node");
  push("/usr/local/bin/node");
  push("/usr/bin/node");
  push("/bin/node");
  try {
    const base = path.join(home || os.homedir(), ".nvm", "versions", "node");
    const vkey = (d) => d.replace(/^v/, "").split(".").map((x) => +x);
    const dirs = fs.readdirSync(base)
      .filter((d) => /^v\d+\.\d+\.\d+$/.test(d))
      .sort((a, b) => { const A = vkey(a), B = vkey(b); for (let i = 0; i < 3; i++) { if (A[i] !== B[i]) return B[i] - A[i]; } return 0; });
    for (const d of dirs) push(path.join(base, d, "bin", "node"));
  } catch (e) { /* 无 NVM：跳过 */ }
  const exe = process.platform === "win32" ? "node.exe" : "node";
  const dirs = String((env && env.PATH) || "").split(path.delimiter);
  for (const d of dirs) { if (d) push(path.join(d, exe)); }
  if (process.platform === "win32" && env && env.ProgramFiles) push(path.join(env.ProgramFiles, "nodejs", "node.exe"));
  return out;
}
function parseNodeVersion(out) {
  const m = /^v(\d+)\.(\d+)\.(\d+)\s*$/.exec(String(out).trim());
  return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null;
}
function probeNode(p, run) {
  let out;
  try { out = run(p); } catch (e) { return null; }   // 不存在/不可执行/超时：一律换下一个
  const v = parseNodeVersion(out);
  if (!v || v.major < NODE_MIN_MAJOR) return null;
  return { path: p, ver: v, version: "v" + v.major + "." + v.minor + "." + v.patch };
}
function verGt(a, b) {
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  return a.patch > b.patch;
}
function pickNode(cands, run) {
  let best = null;
  for (const p of cands) {
    const r = probeNode(p, run);
    if (r && (!best || verGt(r.ver, best.ver))) best = r;
  }
  return best;
}

function readState(runtimeDir) {
  try { return JSON.parse(fs.readFileSync(path.join(runtimeDir, STATE_FILE), "utf8")); } catch (e) { return null; }
}
function writeState(runtimeDir, state) {
  try {
    const p = path.join(runtimeDir, STATE_FILE);
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state) + "\n");
    fs.renameSync(tmp, p);
  } catch (e) { /* 状态文件只是展示面，写不进去不拦启动 */ }
}
/* 唯一副作用入口：按配置把 env 三键写进本进程（enabled 关或校验不过 = 不写）。同步、幂等。 */
function applyAgentHeapEnv(opts) {
  const env = opts.env || process.env;
  const readCfg = opts.readCfg;
  const log = opts.log || (() => { });
  const run = opts.runVersion || ((p) => execFileSync(p, ["--version"], { timeout: 3000, windowsHide: true }).toString());
  const at = Date.now();
  let decision = { applied: false, reason: "off", at };
  try {
    const cfg = readCfg() || {};
    const ah = cfg.agent_heap && typeof cfg.agent_heap === "object" && !Array.isArray(cfg.agent_heap) ? cfg.agent_heap : {};
    decision.config = { enabled: ah.enabled === true, heapMiB: Number.isFinite(ah.heapMiB) ? ah.heapMiB : null };
    if (ah.enabled === true) {
      const total = opts.totalBytes !== undefined ? opts.totalBytes : os.totalmem();   // totalBytes/home/enginePath/runVersion：测试缝
      const heapMiB = normalizeHeapMiB(ah.heapMiB, total);
      const engine = opts.enginePath || path.join(String(opts.resourcesPath || ""), "glm", "zcode.cjs");
      if (heapMiB === null) decision = { applied: false, reason: "bad-config", config: decision.config, at };
      else if (!opts.resourcesPath || !fs.existsSync(engine)) decision = { applied: false, reason: "engine-missing", config: decision.config, at };
      else {
        const node = pickNode(nodeCandidates(env, opts.home), run);
        if (!node) decision = { applied: false, reason: "node-not-found", config: decision.config, at };
        else {
          env.ZCODE_AGENT_SERVER_COMMAND = node.path;
          env.ZCODE_AGENT_SERVER_ARGS_JSON = JSON.stringify(buildArgs(heapMiB, engine));
          decision = { applied: true, node: node.path, nodeVersion: node.version, heapMiB, heapMaxMiB: heapMaxMiB(total), engine, config: decision.config, at };
        }
      }
    }
  } catch (e) {
    decision = { applied: false, reason: "error", detail: String((e && e.message) || e).slice(0, 120), at };
  }
  writeState(opts.runtimeDir, decision);
  log(decision.applied
    ? "agent heap: applying " + decision.heapMiB + " MiB via " + decision.node + " (" + decision.nodeVersion + ")"
    : "agent heap: not applied (" + decision.reason + ")");
  return decision;
}

module.exports = { applyAgentHeapEnv, heapMaxMiB, normalizeHeapMiB, buildArgs, nodeCandidates, parseNodeVersion, pickNode, readState, HEAP_MIN_MIB, HEAP_DEFAULT_MIB, NODE_MIN_MAJOR, HEAP_SHARE, STATE_FILE };
