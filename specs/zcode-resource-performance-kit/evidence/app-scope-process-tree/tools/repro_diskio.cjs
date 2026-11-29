// 复现 diskIo:electron 的 helper-failed：用成品模块 + 真实 ps（根 = ZCode 主进程）+ 运行目录的 config.json（python_path）
// 在 Electron 之外跑同一采集器，并把命令出口的 error / stderr 打出来（只读：只跑 ps 与内嵌 Python 读计数器）。
const path = require("path");
const WT = process.env.RC_WT || (process.env.HOME + "/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center");   // 工作树：RC_WT 或 HOME 下默认位置
const RT = process.env.HOME + "/.zcode/zcode-token-usage-statusbar";
const rootPid = Number(process.argv[2] || 0);
const mod = require(path.join(WT, "sysmon-client.cjs"));
const EL = globalThis.__zusageResmon.electron;
const I = mod._internals;
const { execFile } = require("child_process");
// 命令出口的注入缝（单测同款）：包一层真实的 execFile，把 error / stderr 打出来
I.rcSysCmd = {
  run: (cmd, args, t) => new Promise((resolve) => {
    const t0 = Date.now();
    execFile(cmd, args, { timeout: t || 4000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (cmd !== "ps") {
        console.log("[run]", cmd, JSON.stringify(args.slice(0, 4)).slice(0, 120), "| argv4.len=", args[4] ? args[4].length : 0, "| ms=", Date.now() - t0,
          "| error=", error ? { code: error.code, killed: error.killed, signal: error.signal, msg: String(error.message).slice(0, 300) } : null,
          "| stdout=", JSON.stringify(String(stdout || "")).slice(0, 200), "| stderr=", JSON.stringify(String(stderr || "")).slice(0, 900));
      }
      resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  }),
  readText: (q) => require("fs").promises.readFile(q, "utf8"),
  listDir: (q) => require("fs").promises.readdir(q),
};
EL.here = RT;            // rcPythonCmd 读运行目录 config.json 的 python_path
EL.rootPid = rootPid;    // 树根 = 真实 ZCode 主进程
const list = EL.collectors.filter((c) => c.key === "diskIo:electron" || c.key === "processes:electron");
const client = mod.createSysmonClient({ onFrame: () => { }, log: (...a) => console.log("[log]", ...a), collectors: list });
client.applyConfig({ metrics: { cpu: false, mem: false, disk: false },
  rc: { proto: 2, metrics: ["diskIo", "processes"], scopes: ["electron"], intervals: { io: 3000, sys: 2000 }, details: true } });
client.setSubscribed(true);
(async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = client.samples()["diskIo:electron"], p = client.samples()["processes:electron"];
    if (i % 3 === 2 || (s && s.state === "error")) {
      console.log(`t+${i + 1}s diskIo:`, s && { state: s.state, reason: s.reason, values: s.values, source: s.source, coverage: s.coverage });
      console.log(`       processes:`, p && { state: p.state, value: p.value, source: p.source, coverage: p.coverage });
    }
    if (i >= 8 && s && s.state === "ok") break;
  }
  const p = client.samples()["processes:electron"];
  if (p && p.detail && p.detail.list) console.log("树成员:", p.detail.list.map((r) => (r.type === "Process" ? r.service : r.type) + "#" + r.pid).join(" "));
  client.dispose(); process.exit(0);
})();
