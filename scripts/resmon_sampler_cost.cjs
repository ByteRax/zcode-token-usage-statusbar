#!/usr/bin/env node
/* resmon_sampler_cost.cjs —— 主进程采样器自身开销的隔离测量（QA 用，非分发清单成员）。
 *
 * 在独立的 node 子进程里用与线上相同的配置跑 sysmon-client.cjs（不碰 ZCode、不碰运行目录、不写文件），
 * 测量：父进程自身 CPU（process.cpuUsage，含 user / system）、产生的帧数与样本数；
 * 并对采样器会用到的每条系统命令单独量一次 CPU（/usr/bin/time -l 的 user+sys），按采集周期折算子进程成本。
 * 普通_node_ 环境下没有 Electron 的 app.getAppMetrics，electron / plugin 范围采集器如实降级，
 * 所以这里量到的是「系统范围采集 + 调度」的成本下界；Electron 专属部分由真机 cpu:electron 读数补足。
 *
 * 用法：node scripts/resmon_sampler_cost.cjs [--path <sysmon-client.cjs>] [--seconds 60] [--metrics cpu,memory,...] [--json out.json]
 * 输出：一行 JSON（stdout）。 */
"use strict";
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawnSync } = require("child_process");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const CLIENT = path.resolve(arg("path", path.join(__dirname, "..", "sysmon-client.cjs")));
const SECONDS = Number(arg("seconds", "60"));
const METRICS = arg("metrics", "cpu,memory,storage,network,diskIo,gpu,temperature,battery,processes,uptime").split(",").filter(Boolean);
const OUT = arg("json", "");

/* 子进程命令的 CPU 成本：macOS /usr/bin/time -l 输出 "real … user … sys …"（秒） */
function cmdCost(cmd, args) {
  if (process.platform !== "darwin") return null;
  const r = spawnSync("/usr/bin/time", ["-l", cmd, ...args], { encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  const text = (r && r.stderr) || "";
  const user = parseFloat((/\s([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/.exec(text) || [])[2] || "NaN");
  const sys = parseFloat((/\s([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/.exec(text) || [])[3] || "NaN");
  return { real: parseFloat((RegExp.$1 || "NaN")), userMs: Math.round(user * 1000), sysMs: Math.round(sys * 1000) };
}

(async () => {
  const mod = require(CLIENT);
  const intervals = { cpu: 5000, disk: 60000, dirs: 120000, net: 2000, io: 5000, gpu: 5000, temp: 10000, batt: 30000 };
  const rc = { proto: 2, metrics: METRICS, scopes: ["system", "electron", "plugin"], intervals, details: true };
  let frames = 0, samples = 0, v2 = 0;
  const client = mod.createSysmonClient({ onFrame: () => { frames++; } });
  client.applyConfig({ rc });
  client.setSubscribed(true);
  const cpu0 = process.cpuUsage(), t0 = Date.now();
  await new Promise((ok) => setTimeout(ok, SECONDS * 1000));
  const cpu1 = process.cpuUsage(cpu0), elapsedMs = Date.now() - t0;
  const view = client.view() || {};
  const snap = typeof client.samples === "function" ? client.samples() : {};
  samples = Object.keys(snap).length;
  v2 = view.v2 ? 1 : 0;
  client.dispose();
  const parentMs = (cpu1.user + cpu1.system) / 1000;
  const out = {
    platform: process.platform, release: os.release(), node: process.version, client: path.relative(process.cwd(), CLIENT),
    seconds: Math.round(elapsedMs / 1000), metrics: METRICS, intervals,
    parentCpuMs: Math.round(parentMs), parentCpuUserMs: Math.round(cpu1.user / 1000), parentCpuSysMs: Math.round(cpu1.system / 1000),
    parentCpuPercentOfOneCore: Math.round(parentMs / elapsedMs * 10000) / 100,   // 占单核百分比
    parentCpuPercentOfMachine: Math.round(parentMs / elapsedMs * 10000 / os.cpus().length) / 100,   // 占全机（14 核）百分比
    frames, v2Frames: v2, sampleKeys: samples,
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    commands: []
  };
  if (process.platform === "darwin") {
    for (const [cmd, args, everyMs] of [
      ["/usr/sbin/netstat", ["-ibn"], intervals.net], ["/usr/sbin/vm_stat", [], intervals.cpu],
      ["/usr/sbin/sysctl", ["-n", "vm.loadavg"], intervals.cpu], ["/bin/ps", ["-axo", "pid="], intervals.sys || 5000],
      ["/usr/sbin/ioreg", ["-r", "-c", "IOAccelerator", "-d", "1"], intervals.gpu],
      ["/usr/sbin/ioreg", ["-r", "-c", "AppleSmartBattery", "-d", "1"], intervals.batt],
      ["/usr/sbin/ioreg", ["-r", "-c", "IOBlockStorageDriver", "-d", "1"], intervals.io],
    ]) {
      const cost = cmdCost(cmd, args);
      if (cost) out.commands.push(Object.assign({ cmd: path.basename(cmd) + " " + args.join(" "), everyMs, perMinuteMs: Math.round((cost.userMs + cost.sysMs) * 60000 / everyMs) }, cost));
    }
    out.childrenCpuMsPerMinuteEstimate = out.commands.reduce((a, c) => a + c.perMinuteMs, 0);
  }
  const line = JSON.stringify(out);
  console.log(line);
  if (OUT) fs.writeFileSync(OUT, line + "\n");
})().catch((e) => { console.error("COST_FAIL", e && e.stack || e); process.exit(1); });
