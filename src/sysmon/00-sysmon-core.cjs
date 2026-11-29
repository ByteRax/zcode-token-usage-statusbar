/* src/sysmon/00-sysmon-core.cjs —— 头部、常量、V1 配置归一与通用工具（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* sysmon-client.cjs —— 系统资源采样器（主进程热模块，issue #338 / specs/statusbar-system-status.md）。
 * 单例采样：CPU（os.cpus() tick 差分）、内存（平台口径）、磁盘（fs.statfs + 卷枚举）。
 * 订阅制：setSubscribed(true) 才启动轮询（CPU/内存 intervalMs、磁盘 diskIntervalMs 双链独立）；
 * want→0 停表，最近一帧保留供 view() 回读（渲染端按 ts 判过期）。多窗口/多分栏共享同一份缓存，
 * 绝不为每个 Tooltip/设置页单独采样。配置由渲染端经 inject-main 透传（normalizeSysmonConfig
 * clamp 后运行时生效），不落 config.json。容量一律原始字节，未知值显式 null/降级，绝不用 0 冒充。
 * 数据出口 onFrame(view())——由 inject-main 经 pushOnce 同款信任门推 window.__zusageSysmon。 */
"use strict";
const os = require("os");
const fs = require("fs");
const fsp = fs.promises;
const { execFile } = require("child_process");

const CPU_DEFAULT_MS = 5000, DISK_DEFAULT_MS = 60000;
const CPU_MIN_MS = 2000, CPU_MAX_MS = 60000, DISK_MIN_MS = 30000, DISK_MAX_MS = 600000;
const MAX_VOLS = 8;               // 系统卷/项目卷恒保留，其余本地卷裁到此上限
const STATFS_TIMEOUT_MS = 3000;   // 断连网络盘/慢卷不拖垮采样链
/* 规则 29（specs/perf-lag-reduction.md，issue #518 后台波峰）——与 fork/main 的单文件采样器逐字一致 */
const HIDDEN_MIN_MS = 30000;      // 全部窗口隐藏时采样间隔下限：max(intervalMs, 30000)
const SWAP_CACHE_MS = 60000;      // macOS `sysctl -n vm.swapusage` 结果缓存：子进程派生，60s 内不重复 spawn
const MEM_SUBPROCESS = process.platform === "darwin";   // 内存口径是否子进程派生（vm_stat / sysctl）

function clampInt(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  if (!isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}
/* 渲染端 normalizeSysmonCfg（00 分片）与这里语义对齐：一处管展示持久化、一处管采样运行时。 */
function normalizeSysmonConfig(raw) {
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const bool = (v, dflt) => (v === 0 || v === false ? false : v === 1 || v === true ? true : dflt);
  const th = c.thresholds && typeof c.thresholds === "object" ? c.thresholds : {};
  return {
    metrics: {
      cpu: bool(c.metrics && c.metrics.cpu, true),
      mem: bool(c.metrics && c.metrics.mem, true),
      disk: bool(c.metrics && c.metrics.disk, true),
    },
    format: ["auto", "full", "compact", "minimal"].indexOf(c.format) >= 0 ? c.format : "auto",
    intervalMs: clampInt(c.intervalMs, CPU_MIN_MS, CPU_MAX_MS, CPU_DEFAULT_MS),
    diskIntervalMs: clampInt(c.diskIntervalMs, DISK_MIN_MS, DISK_MAX_MS, DISK_DEFAULT_MS),
    warnColors: bool(c.warnColors, true),
    projectVol: bool(c.projectVol, true),
    systemVol: bool(c.systemVol, true),
    thresholds: {
      cpuWarn: clampInt(th.cpuWarn, 1, 100, 80),
      cpuCrit: clampInt(th.cpuCrit, 1, 100, 90),
      memWarn: clampInt(th.memWarn, 1, 100, 85),
      memCrit: clampInt(th.memCrit, 1, 100, 90),
      diskFreeWarn: clampInt(th.diskFreeWarn, 0, 100, 15),
      diskFreeCrit: clampInt(th.diskFreeCrit, 0, 100, 10),
    },
  };
}
function r1(n) { return Math.round(n * 10) / 10; }
function r2(n) { return Math.round(n * 100) / 100; }

function runCmd(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs || 4000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") }));
    } catch (e) { resolve({ error: e, stdout: "", stderr: "" }); }
  });
}

/* ---------- 资源中心 V2（specs/resource-performance-center.md §4–§7）：指标键、采集需求归一与并集、样本构造。
 * V1 信封（cpu/mem/disk）与 normalizeSysmonConfig 逐字保留；V2 只在其上叠加——订阅者未协商 proto:2 时
 * rc 为 null，整个服务的行为与 V1 完全一致（不排新采集组、帧不带 v2 成员）。 */
const RC_METRICS = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime", "performance"];
const RC_SCOPES = ["system", "electron", "plugin"];
const RC_STATES = ["loading", "ok", "error", "unavailable", "notApplicable"];
/* 采集组 → [下限, 上限, 默认] 毫秒。cpu/disk 两组沿用 V1 定时器与既有常量（这里只为校验 rc.intervals）；
 * 其余为 V2 新增采集组。 */
const RC_GROUPS = {
  cpu: [CPU_MIN_MS, CPU_MAX_MS, CPU_DEFAULT_MS], disk: [DISK_MIN_MS, DISK_MAX_MS, DISK_DEFAULT_MS],
  dirs: [DISK_MIN_MS, DISK_MAX_MS, 120000], net: [2000, CPU_MAX_MS, 5000], io: [2000, CPU_MAX_MS, 5000],   // net 默认 2026-11-30 起 5s（对齐 cpu 拍），下限 2000 保留
  sys: [2000, CPU_MAX_MS, 5000], gpu: [3000, CPU_MAX_MS, 5000], temp: [5000, 120000, 10000], batt: [10000, DISK_MAX_MS, 30000],
  pnet: [10000, 60000, 10000],   // 应用范围的进程级网络（specs/app-scope-process-tree.md）：nettop 单次固定约 5 秒出结果，下限 10 秒
};
const RC_EXTRA_GROUPS = ["sys", "dirs", "net", "io", "gpu", "temp", "batt", "pnet"];   // V2 新增采集组（cpu/disk 走 V1 定时器）
const RC_FLUSH_MS = 500;           // V2 合并冲刷窗口：≤ 1 帧 / 500ms
const RC_FRAME_SOFT = 65536;       // 帧体积软上限：超出先剥离 detail
const RC_TIMEOUT = Symbol("rc-timeout");
var RC_COLLECTORS = [];   // 03/04 分片在模块顶层登记 {key, group, timeoutMs, run(ctx)}
function rcRegisterCollectors(list) { for (const c of list) RC_COLLECTORS.push(c); }
/* 主进程级稳定中继（跨热换存活）：额度 / 模型拉取 / Release 下载等自有请求入口上报收发字节，
 * inject-main 的 spawn 点登记自有常驻子进程。只记方向与字节数 / pid 与出生时刻——绝不记 URL、头、
 * 内容或命令行。采样器每次采 network:plugin 时按累计值差分结算。 */
function rcRelay() {
  const g = globalThis;
  if (!g.__zusageResmon || typeof g.__zusageResmon !== "object") {
    const relay = { txBytes: 0, rxBytes: 0, children: new Map() };   // children: pid → { born }
    relay.tx = (n) => { if (typeof n === "number" && isFinite(n) && n > 0) relay.txBytes += n; };
    relay.rx = (n) => { if (typeof n === "number" && isFinite(n) && n > 0) relay.rxBytes += n; };
    relay.track = (proc, meta) => {
      if (!proc || !(proc.pid > 0)) return;
      relay.children.set(proc.pid, Object.assign({ born: Date.now() }, meta && typeof meta === "object" ? meta : {}));
    };
    relay.untrack = (pid) => { if (pid > 0) relay.children.delete(pid); };
    g.__zusageResmon = relay;
  }
  return g.__zusageResmon;
}
/* 渲染端 sysmon-sub 的 cfg.rc 归一：proto 不是 2 / 非法块 → null（整块忽略，退回 V1 采集）；
 * metrics/scopes 只收白名单枚举且有界，intervals 按组 clamp。 */
function normalizeRc(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!r || r.proto !== 2) return null;
  const pick = (v, allowed, max) => Array.isArray(v)
    ? Array.from(new Set(v.filter((x) => typeof x === "string" && allowed.indexOf(x) >= 0))).slice(0, max) : [];
  const srcIv = r.intervals && typeof r.intervals === "object" && !Array.isArray(r.intervals) ? r.intervals : {};
  const intervals = {};
  for (const g of Object.keys(RC_GROUPS)) {
    const n = Number(srcIv[g]);
    if (isFinite(n) && n > 0) intervals[g] = clampInt(n, RC_GROUPS[g][0], RC_GROUPS[g][1], RC_GROUPS[g][2]);
  }
  return { proto: 2, metrics: pick(r.metrics, RC_METRICS, 16), scopes: pick(r.scopes, RC_SCOPES, 4), intervals, details: r.details === true };
}
function rcRcSig(rc) {
  return rc ? rc.metrics.join(",") + "|" + rc.scopes.join(",") + "|" + JSON.stringify(rc.intervals) + "|" + (rc.details ? 1 : 0) : "";
}
/* 多窗并集（inject-main 用）：metrics/scopes 并、intervals 每组取声明者中的最小、details 或；无人协商 → null */
function unionRc(list) {
  const rcs = (Array.isArray(list) ? list : []).map(normalizeRc).filter(Boolean);
  if (!rcs.length) return null;
  const intervals = {};
  for (const g of Object.keys(RC_GROUPS)) {
    const vals = rcs.map((x) => x.intervals[g]).filter((v) => typeof v === "number");
    if (vals.length) intervals[g] = Math.min(...vals);
  }
  return {
    proto: 2,
    metrics: RC_METRICS.filter((m) => rcs.some((x) => x.metrics.indexOf(m) >= 0)),
    scopes: RC_SCOPES.filter((s) => rcs.some((x) => x.scopes.indexOf(s) >= 0)),
    intervals, details: rcs.some((x) => x.details),
  };
}
/* 采集意愿 = 指标被需要 ∩ 范围被需要（纯展示配置不参与） */
function rcNeeds(rc, key) {
  if (!rc) return false;
  const i = key.indexOf(":");
  return i > 0 && rc.metrics.indexOf(key.slice(0, i)) >= 0 && rc.scopes.indexOf(key.slice(i + 1)) >= 0;
}
function rcInterval(rc, group) {
  if (rc && typeof rc.intervals[group] === "number") return rc.intervals[group];
  return (RC_GROUPS[group] || [0, 0, 5000])[2];
}
/* 样本值清洗：非有限数 → null（不进帧）、数组/对象有界（深度 ≤ 4、每层 ≤ 64 项）、字符串截 128、undefined 丢弃 */
function rcClean(v, depth) {
  const d = depth || 0;
  if (v === null) return null;
  const t = typeof v;
  if (t === "number") return isFinite(v) ? v : null;
  if (t === "boolean") return v;
  if (t === "string") return v.slice(0, 128);
  if (d >= 4) return null;
  if (Array.isArray(v)) return v.slice(0, 64).map((x) => rcClean(x, d + 1));
  if (t === "object") {
    const out = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (n++ >= 64) break;
      const c = rcClean(v[k], d + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}
/* 样本构造：state 与 quality 正交；ok 且非 measured 才带 quality；retryMs 供调度器延长该采集器的重探间隔 */
function mkSample(metricId, scope, f) {
  f = f && typeof f === "object" ? f : {};
  const state = RC_STATES.indexOf(f.state) >= 0 ? f.state : "error";
  const sample = { state, sampledAt: typeof f.sampledAt === "number" && isFinite(f.sampledAt) ? f.sampledAt : Date.now() };
  if (state === "ok" && (f.quality === "estimated" || f.quality === "partial")) sample.quality = f.quality;
  if (typeof f.sampleIntervalMs === "number" && isFinite(f.sampleIntervalMs)) sample.sampleIntervalMs = f.sampleIntervalMs;
  if (typeof f.unit === "string") sample.unit = f.unit.slice(0, 24);
  if (f.value !== undefined) sample.value = typeof f.value === "number" && isFinite(f.value) ? f.value : null;
  if (f.values !== undefined && f.values !== null) sample.values = rcClean(f.values, 0) || {};
  if (state !== "ok" && f.reason) sample.reason = String(f.reason).slice(0, 40);
  if (f.coverage) sample.coverage = String(f.coverage).slice(0, 40);
  if (f.source) sample.source = String(f.source).slice(0, 48);
  if (f.detail !== undefined && f.detail !== null) sample.detail = rcClean(f.detail, 0);
  if (typeof f.retryMs === "number" && isFinite(f.retryMs) && f.retryMs > 0) sample.retryMs = Math.min(Math.round(f.retryMs), 3600000);
  return sample;
}
/* 双时钟：单调毫秒（hrtime，睡眠期间停走）+ 墙钟毫秒。差分一律除以单调间隔。 */
function rcClock() {
  let mono = Date.now();
  try { mono = Number(process.hrtime.bigint() / 1000000n); } catch (e) { }
  return { monoMs: mono, wallMs: Date.now() };
}
/* 差分门（规格见 specs/resource-metrics.md）：时钟回拨 / 睡眠唤醒 → 返回 null，
 * 调用方重置基线并记 loading（不填 0、不出负数、不产假尖峰）。计数器回退由各采集器按源粒度自查。 */
function rcDelta(prev, cur, intervalMs) {
  if (!prev || !cur) return null;
  const wall = cur.wallMs - prev.wallMs, mono = cur.monoMs - prev.monoMs;
  if (!(mono > 0) || wall < 0 || wall < mono * 0.5) return null;                 // 回拨 / 墙钟异常
  if (wall > 3 * (intervalMs || 5000) && wall > mono * 2 + 1000) return null;    // 睡眠唤醒：单调钟几乎没走而墙钟大幅前进
  return mono;
}

