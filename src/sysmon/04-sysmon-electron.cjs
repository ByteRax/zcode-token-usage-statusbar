/* src/sysmon/04-sysmon-electron.cjs —— 应用（ZCode 进程树）/ 插件范围采集器：进程树探针、进程 CPU·内存·明细、进程级网络 / 磁盘 I/O / GPU、事件循环延迟、自有请求字节、受控目录扫描、自有子进程归属（由 scripts/build_sysmon.py 拼接进根 sysmon-client.cjs） */
/* ---------- 资源中心：Electron 与插件范围。
 * Electron 语义（v44.7.0 文档）：CPUUsage.cumulativeCPUUsage 单位「秒」（进程启动以来累计，
 * 推荐差分原语）、percentCPUUsage 每次调用重开测量窗；MemoryInfo 单位 KB、privateBytes 仅
 * Windows；ProcessMetric.creationTime 毫秒 epoch，与 pid 组成官方 PID 复用防护键；type 含 Tab。
 * getAppMetrics() 每次调用把所有进程的测量窗重开——整个主进程只允许这里在 sys 组拍点调用一次
 * （2000ms 同拍窗口内四个 electron 采集器共享一次结果）。归一化 CPU = ΣΔ累计秒 ÷ (Δt 秒 ×
 * os.cpus().length) × 100，不再除核数。 */
const RC_EL_WINDOW_MS = 2000;      // getAppMetrics / 插件探针的同拍共享窗（同拍各采集器 now 相差毫秒级）
const RC_RETRY_STABLE = 600000;    // 稳定结论（无 Electron / 平台不支持）的延长重探
const RC_MAX_ROWS = 40;            // 进程明细行上限（超过截断并标 truncated）
const RC_LINUX_CLK_TCK = 100;      // Linux 用户态 _SC_CLK_TCK 几乎恒为 100（/proc stat tick 换算）
const RC_DIR_MAX_ENTRIES = 20000;  // 受控目录扫描条目上限
const RC_DIR_MAX_DEPTH = 8;        // 受控目录扫描深度上限
const RC_DIR_TIMEOUT_MS = 10000;   // 受控目录扫描单轮总时限（采集器超时另有 20s 兜底）
const RC_DIR_CONCURRENCY = 4;      // 受控目录扫描并发目录数
/* userData 只扫这些固定子目录名，绝不扫 userData 根（宿主会话数据可能在根下，只认具名子集） */
const RC_USER_SUBDIRS = ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"];
const RC_USER_LABELS = {
  "Cache": "网页缓存 / Web cache", "Code Cache": "代码缓存 / Code cache", "GPUCache": "GPU 缓存 / GPU cache",
  "Session Storage": "会话存储 / Session storage", "Local Storage": "本地存储 / Local storage", "IndexedDB": "IndexedDB",
};
/* 模块级注入缝：生产为 null/undefined（走真实实现）；单测经 globalThis.__zusageResmon.electron
 * 替换假 app / 假 fs / 假 ps 输出，绝不触真实系统命令。metricsGen/probeGen 供测试强制跨拍重探。 */
var RC_EL = {
  app: undefined,        // undefined=未解析（rcElectronApp 惰性 require）；null=确认无；对象=注入替身
  metrics: null,         // getAppMetrics 单例缓存 { at, gen, list }
  metricsGen: 0,
  probe: null,           // 插件子进程探针缓存 { at, gen, pidsKey, platform, kids, procs, failed }
  probeGen: 0,
  scanFs: null,          // 目录扫描 / /proc 读取的 fs.promises 替身
  ps: null,              // async (cmd,args,timeoutMs) => ({ error, stdout }) 替身
  platform: null,        // 覆盖 process.platform（单测强制 linux/win32 分支）
  here: null,            // 覆盖 __dirname（storage:plugin 运行目录根）
  pluginCache: null,     // 覆盖插件缓存目录定位（空串=定位不到）
  tree: null,            // 进程树探针缓存 { at, gen, platform, ok, source, tree, electron, rows }（同拍共享）
  treePending: null,     // 在途的进程树探测（同拍并发调用共享同一个 promise）
  treeErr: null,          // 最近一次探测自身抛出的错误（诊断用；正常为 null）
  treeGen: 0,            // 进程树探针代际（单测强制跨拍重探）
  treeProbe: null,       // 覆盖进程树探针：(now) => 快照 | null（null = 走真实实现；单测默认给「探针失败」替身，不触真实 ps）
  rootPid: null,         // 覆盖进程树的根 pid（缺省 process.pid = 运行本采样器的 Electron 主进程）
  python: null,          // 覆盖磁盘 I/O 助手的 Python 解释器命令
  pythonCmd: null,       // 解析结果缓存（config.json 的 python_path → 平台默认）
  pythonCmdPending: null, // 解析在途去重（rcPythonCmd 异步化后防并发双读）
  rusageWorker: null,    // 常驻磁盘 I/O 助手（rcRusageWorkerState 惰性建；随 RC_EL 换代）
  rusageWorkerLastErr: null, // 上一次 spawn 失败的原始 code（error 事件早于首次 ask 时还原用）——实际挂在 rusageWorker.lastErrCode
  rusageSpawn: null,     // 覆盖常驻助手的 spawn（单测注入假 child 验生命周期；空 = 生产真实 spawn）
  scanTimeoutMs: null,   // 覆盖扫描时限（单测收紧以验证超时 partial）
  collectors: null,      // 顶层登记后的 RC_COLLECTORS 引用（单测按键过滤，不触 03 分片采集器）
  hostDbFile: null,      // 宿主用量库路径来源：() => string（inject-main 经 createSysmonClient 传入与统计链同源的解析结果）；null = 独立运行，走内置镜像
};
var RC_EV = { h: null, enabled: false };   // 事件循环延迟直方图（懒创建；启停由 05 分片调度器按订阅状态驱动）
function rcFs() { return RC_EL.scanFs || fsp; }
function rcPathJoin() {
  const parts = [];
  for (let i = 0; i < arguments.length; i++) { const s = String(arguments[i] || ""); if (s) parts.push(s); }
  return parts.length ? parts.join("/").replace(/\/{2,}/g, "/") : "";
}
/* Electron 取用守卫（phase0 §2）：字符串（误装 electron npm 包）与非对象一律当无 Electron；
 * MODULE_NOT_FOUND（纯 Node 测试）→ null → 采集器降级 unavailable，绝不抛。require 结果被 Node
 * 缓存，热换 purge 本仓文件不受影响。 */
function rcElectronApp() {
  if (RC_EL.app !== undefined) return RC_EL.app;
  let found = null;
  try {
    const e = require("electron");
    found = e && typeof e === "object" && e.app && typeof e.app.getAppMetrics === "function" ? e.app : null;
  } catch (e) { found = null; }
  RC_EL.app = found;
  return found;
}
/* getAppMetrics() 单例：同一拍（RC_EL_WINDOW_MS 窗内、同代际）只调用一次，四个 electron 采集器
 * 共用结果。任何第二处调用都会打碎 percentCPUUsage 的测量窗（phase0 §1），这里不允许第二处。 */
function rcElectronMetrics(now) {
  const gen = RC_EL.metricsGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const cached = RC_EL.metrics;
  if (cached && typeof cached.at === "number" && cached.gen === gen
    && (at - cached.at) <= RC_EL_WINDOW_MS && (cached.list === null || Array.isArray(cached.list))) return cached.list;
  const app = rcElectronApp();
  let list = null;
  if (app) { try { const got = app.getAppMetrics(); list = Array.isArray(got) ? got : null; } catch (e) { list = null; } }
  RC_EL.metrics = { at, gen, list };
  return list;
}
/* 事件循环延迟（perf_hooks 标准库，非 Electron 特有）：20ms 分辨率直方图，读数即 reset（口径为
 * 「本采样周期内」而非启动以来累计）。启停契约（review 01 M-1）：由 05 分片调度器按订阅状态统一
 * 驱动——任一订阅方需要 cpu:electron 且 sys 组在跑才 enable（幂等）；全部 V2 组停采或 dispose
 * 必须 disable（幂等）。本分片采集器只读数，绝不在此启停（采集拍会停，惰性 disable 无从发生）。 */
function rcEvHistogram() {
  if (RC_EV.h !== null) return RC_EV.h;
  try {
    const ph = require("perf_hooks");
    RC_EV.h = ph && typeof ph.monitorEventLoopDelay === "function" ? ph.monitorEventLoopDelay({ resolution: 20000000 }) : null;
  } catch (e) { RC_EV.h = null; }
  return RC_EV.h;
}
function rcEvEnsure() {
  const h = rcEvHistogram();
  if (!h || RC_EV.enabled) return;
  try { h.enable(); RC_EV.enabled = true; } catch (e) { RC_EV.enabled = false; }
}
function rcEvDisable() {
  const h = RC_EV.h;
  if (!h || !RC_EV.enabled) return;
  try { h.disable(); } catch (e) { }
  RC_EV.enabled = false;
}
function rcEvReadMs() {
  const h = RC_EV.h;
  if (!h || !RC_EV.enabled) return { p95: null, max: null, empty: true };
  let count = -1;
  try { count = typeof h.count === "number" ? h.count : -1; } catch (e) { count = -1; }
  let p95 = null, max = null;
  try { p95 = h.percentile(95) / 1e6; } catch (e) { p95 = null; }   // 纳秒 → 毫秒
  try { max = h.max / 1e6; } catch (e) { max = null; }
  try { h.reset(); } catch (e) { }
  if (count === 0) return { p95: null, max: null, empty: true };   // 首拍无样本：不发假 0（review m-4）
  return { p95: typeof p95 === "number" && isFinite(p95) ? p95 : null, max: typeof max === "number" && isFinite(max) ? max : null, empty: false };
}
/* ---------- 插件自有子进程归属：中继登记（inject-main 的 spawn 点 track / 退出 untrack）+ 探针。
 * macOS：ps pcpu 是衰减均值不是窗口差分 → quality partial；Linux：/proc utime+stime tick 差分
 * （measured 窗口）+ VmRSS；Windows：内嵌 Python ctypes 助手一次读 GetProcessTimes（CPU 累计
 * 100ns）+ GetProcessMemoryInfo（工作集 / PrivateUsage）+ GetProcessIoCounters（传输字节），
 * 每拍一个 -c 子进程（不复用 macOS 常驻 worker：那个机制与 proc_pid_rusage 助手源、单请求等待
 * 槽绑定，与 io 组 diskIo:electron worker 并发争用；resource-metrics.md（git 历史） §4 插件范围平台差异）。
 * Windows 的 PID 会被复用：助手输出内核创建时间，与登记 born 比对（±5s 容差：登记发生在 spawn
 * 返回后的毫秒级窗口，另留调度与计时粒度裕量），对不上按 pid-reused 跳过并标 detail。进程消失即
 * 从 relay 摘除。 */
function rcPlatformOf(ctx) { return RC_EL.platform || ctx.platform || process.platform; }
function rcPluginKids() {
  const relay = rcRelay();
  const kids = [], dead = [];
  for (const [pid, meta] of relay.children) {
    let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = !!(e && e.code === "EPERM"); }
    if (!alive) { dead.push(pid); continue; }
    kids.push({
      pid,
      born: meta && typeof meta.born === "number" && meta.born > 0 ? meta.born : null,
      id: meta && typeof meta.id === "string" && meta.id ? meta.id : "pid:" + pid,
    });
  }
  for (const pid of dead) relay.untrack(pid);
  return kids;
}
function rcPlugEtimeSec(s) {
  const d = /^([0-9]+)-([0-9]+):([0-9]+):([0-9]+)$/.exec(s), h = /^([0-9]+):([0-9]+):([0-9]+)$/.exec(s), m = /^([0-9]+):([0-9]+)$/.exec(s);
  if (d) return (+d[1] * 24 + +d[2]) * 3600 + +d[3] * 60 + +d[4];
  if (h) return +h[1] * 3600 + +h[2] * 60 + +h[3];
  if (m) return +m[1] * 60 + +m[2];
  return null;
}
function rcPlugParsePs(out) {
  const rows = [];
  for (const line of String(out || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length < 4) continue;
    const pid = Number(t[0]), pcpu = Number(t[1]), rssKB = Number(t[2]);
    if (!(pid > 0) || !isFinite(pcpu) || !isFinite(rssKB)) continue;
    rows.push({ pid, pcpu: Math.max(0, pcpu), rssKB: Math.max(0, rssKB), etimeSec: rcPlugEtimeSec(t.slice(3).join(":")) });
  }
  return rows;
}
/* /proc/<pid>/stat：comm 可含空格与括号，取最后一个 ")" 之后；其后第 11/12 个字段是 utime/stime */
function rcPlugParseStatTicks(txt) {
  const rest = String(txt || "").slice(String(txt || "").lastIndexOf(")") + 1).trim().split(/\s+/);
  if (rest.length < 13) return null;
  const ut = Number(rest[11]), st = Number(rest[12]);
  return isFinite(ut) && isFinite(st) && ut >= 0 && st >= 0 ? ut + st : null;
}
function rcPlugParseStatusRss(txt) {
  const m = /^VmRSS:[ \t]*([0-9]+)[ \t]*kB/m.exec(String(txt || ""));
  return m ? Number(m[1]) : null;
}
function rcPlugParseIoBytes(txt) {
  const r = /^read_bytes:[ \t]*([0-9]+)/m.exec(String(txt || "")), w = /^write_bytes:[ \t]*([0-9]+)/m.exec(String(txt || ""));
  return r && w ? { read: Number(r[1]), write: Number(w[1]) } : null;
}
/* 同拍探针共享（与 getAppMetrics 同纪律）：ps / /proc / win32 助手每拍只探一次，cpu/memory/diskIo:plugin 共用 */
async function rcPluginProbe(now) {
  const kids = rcPluginKids();
  const platform = RC_EL.platform || process.platform;
  const pidsKey = kids.map((k) => k.pid).join(",");
  const gen = RC_EL.probeGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const cached = RC_EL.probe;
  if (cached && cached.gen === gen && cached.pidsKey === pidsKey && cached.platform === platform
    && typeof cached.at === "number" && (at - cached.at) <= RC_EL_WINDOW_MS) return cached;
  const probe = { at, gen, pidsKey, platform, kids, procs: new Map(), failed: false, helperState: "", helperReason: "", reused: [] };
  if (kids.length && platform === "darwin") {
    const args = ["-o", "pid=,pcpu=,rss=,etime=", "-p", pidsKey];
    const res = RC_EL.ps ? await RC_EL.ps("ps", args, 4000) : await runCmd("ps", args, 4000);
    const rows = res && !res.error ? rcPlugParsePs(res.stdout) : null;
    if (!rows) probe.failed = true;
    else for (const row of rows) probe.procs.set(row.pid, row);
  } else if (kids.length && platform === "linux") {
    const F = rcFs();
    for (const kid of kids) {
      let statTxt = null, statusTxt = null;
      try { statTxt = await F.readFile("/proc/" + kid.pid + "/stat", "utf8"); } catch (e) { statTxt = null; }
      try { statusTxt = await F.readFile("/proc/" + kid.pid + "/status", "utf8"); } catch (e) { statusTxt = null; }
      const ticks = statTxt ? rcPlugParseStatTicks(statTxt) : null;
      const rssKB = statusTxt ? rcPlugParseStatusRss(statusTxt) : null;
      if (ticks !== null || rssKB !== null) probe.procs.set(kid.pid, { pid: kid.pid, ticks, rssKB });
    }
  } else if (kids.length && platform === "win32") {
    const res = await rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_WINPROBE, pidsKey], 4000);
    if (res && res.error) {
      const code = res.error && res.error.code;
      if (code === "ENOENT" || code === 3 || code === "3" || code === 9009 || code === "9009") probe.helperState = "no-helper";   // 起不来解释器 / 无 winapi / Windows Store 存根（零输出退出 9009）：环境里没有解释器，不是瞬时错误
      else { probe.failed = true; probe.helperReason = "helper-failed"; }   // 非零退出 / 超时 / 崩溃
    } else {
      const rows = res ? rcParseWinProbe(res.stdout) : null;
      if (!rows || (!rows.size && kids.length)) { probe.failed = true; probe.helperReason = "parse-failed"; }   // 退出 0 但一个 pid 都没读到：不冒充「无占用」
      else for (const kid of kids) {
        const row = rows.get(kid.pid);
        if (!row) continue;   // OpenProcess 失败（权限）/ 进程恰在退出：只跳过该 pid
        if (kid.born !== null && Math.abs(row.bornMs - kid.born) > RC_WIN_PID_TOL_MS) { probe.reused.push(kid.pid); continue; }   // PID 复用守卫
        probe.procs.set(kid.pid, row);
      }
    }
  }
  RC_EL.probe = probe;
  return probe;
}
function rcPlugRows(probe, perPid) {
  const wall = rcClock().wallMs;
  const rows = [];
  for (const kid of probe.kids) {
    const raw = probe.procs.get(kid.pid) || null;
    const diffCpu = perPid && typeof perPid.get(kid.pid) === "number" ? perPid.get(kid.pid) : null;
    const row = {
      id: kid.id, pid: kid.pid,
      cpu: raw && typeof raw.pcpu === "number" ? raw.pcpu : diffCpu,
      rss: raw && typeof raw.rssKB === "number" ? raw.rssKB * 1024 : raw && typeof raw.wsBytes === "number" ? raw.wsBytes : null,
      ageSec: kid.born ? Math.max(0, Math.round((wall - kid.born) / 1000)) : null,
    };
    if (probe.reused && probe.reused.indexOf(kid.pid) >= 0) row.reused = true;   // PID 复用守卫跳过（win32）：明细里标出
    rows.push(row);
  }
  rows.sort((a, b) => (b.cpu || 0) - (a.cpu || 0));
  return rows.slice(0, RC_MAX_ROWS);
}
/* ---------- ZCode 进程树：应用范围 = 运行本采样器的 Electron 主进程及其
 * 全部后代（渲染 / GPU / 网络服务、Host / Agent CLI、它们拉起的任务与 MCP 进程）。macOS 用 ps -axo 取
 * pid / ppid / rss / 累计 CPU 时间 / 可执行名，Linux 扫 /proc/<pid>/stat；Windows 没有轻量进程表 → 进程树不可用，
 * 当拍退回「仅 Electron 自身进程」并在 coverage 标明，不整拍作废。
 * 与 getAppMetrics 同拍共享（RC_EL_WINDOW_MS 窗内只探一次）；非 sys 组的采集器只读缓存，绝不在别的组拍点
 * 触发 getAppMetrics。只取 pid / ppid / rss / 累计 CPU / 可执行名基名——不读命令行参数、环境变量与任何文件内容。 */
const RC_PS_TREE_ARGS = ["-axo", "pid=,ppid=,rss=,cputime=,lstart=,comm="];
const RC_NETTOP_ARGS = ["-P", "-L", "1", "-x", "-J", "bytes_in,bytes_out"];
const RC_TREE_MAX = 2048;          // 进程树节点上限（异常进程表 / 环不空转）
const RC_RETRY_HELPER = 60000;     // Python 助手暂不可用时的重探间隔
/* 磁盘 I/O 助手：Python 标准库 ctypes 调 libproc 的 proc_pid_rusage（Node / Electron 没有这个接口）。
 * 参数：逗号分隔的 pid 列表；输出每行「pid 读字节 写字节」（物理磁盘 I/O 累计值，命中缓存的读不计）。
 * 找不到 libproc 或符号时输出 no-libproc 并以 3 退出（调用方判 unavailable no-helper，不是瞬时错误）；
 * 结构体大小对不上或内核写得比声明的多时输出 bad-layout / overflow 并以 4 退出（调用方判 unavailable helper-mismatch）。
 * 源码内嵌在分片里经 -c 传入：不新增分发文件。
 * **请求的 flavor 必须与声明的结构体版本严格一致**：内核按 flavor 把该版本整个结构写进缓冲区，且同一个 flavor
 * 的大小随系统版本增长（macOS 27 的 v6 在 uuid 之后有 56 个 uint64）。这里逐字段声明 rusage_info_v2（磁盘计数从 v2
 * 起才有；v2 布局自 10.9 冻结）并请求 RUSAGE_INFO_V2。曾请求 6 却只声明到 v3 的字段——内核越界写坏栈，助手段错误，
 * 只传 1 个 pid 时碰巧不崩，单测因此是绿的。结构体后面另放哨兵，运行期再核对一次。 */
const RC_PY_RUSAGE = [
  "import ctypes, sys",
  "F = ['ri_uuid', 'ri_user_time', 'ri_system_time', 'ri_pkg_idle_wkups', 'ri_interrupt_wkups', 'ri_pageins', 'ri_wired_size', 'ri_resident_size', 'ri_phys_footprint', 'ri_proc_start_abstime', 'ri_proc_exit_abstime', 'ri_child_user_time', 'ri_child_system_time', 'ri_child_pkg_idle_wkups', 'ri_child_interrupt_wkups', 'ri_child_pageins', 'ri_child_elapsed_abstime', 'ri_diskio_bytesread', 'ri_diskio_byteswritten']",
  "FLAVOR = 2",
  "class R(ctypes.Structure):",
  "    _fields_ = [('ri_uuid', ctypes.c_uint8 * 16)] + [(n, ctypes.c_uint64) for n in F[1:]]",
  "SIZE = ctypes.sizeof(R)",
  "if SIZE != 16 + 18 * 8:",
  "    sys.stdout.write('bad-layout\\n')",
  "    sys.exit(4)",
  "try:",
  "    lib = ctypes.CDLL('/usr/lib/libproc.dylib')",
  "    fn = lib.proc_pid_rusage",
  "except Exception:",
  "    sys.stdout.write('no-libproc\\n')",
  "    sys.exit(3)",
  "fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]",
  "fn.restype = ctypes.c_int",
  "TAIL = b'\\xa5' * 64",
  "out = []",
  "for a in sys.argv[1].split(','):",
  "    pid = int(a)",
  "    buf = ctypes.create_string_buffer(SIZE + len(TAIL))",
  "    ctypes.memmove(ctypes.addressof(buf) + SIZE, TAIL, len(TAIL))",
  "    ri = R.from_buffer(buf)",
  "    if fn(pid, FLAVOR, ctypes.byref(ri)) == 0:",
  "        if ctypes.string_at(ctypes.addressof(buf) + SIZE, len(TAIL)) != TAIL:",
  "            sys.stdout.write('overflow\\n')",
  "            sys.exit(4)",
  "        out.append('%d %d %d' % (pid, ri.ri_diskio_bytesread, ri.ri_diskio_byteswritten))",
  "sys.stdout.write('\\n'.join(out) + ('\\n' if out else ''))",
].join("\n");
/* 常驻助手（2026-11-30 空载治理）：diskIo:electron 被订阅
 * 期间只按需起**一个**长驻 stdin/stdout Python 子进程，循环读一行逗号分隔 pid、输出同款「pid 读 写」行 +
 * 哨兵行 END——省掉每拍 ~10-80ms 的解释器冷启动。声明头（flavor/字段/哨兵）与单次版逐字共享：三道锁
 * （静态契约、多 pid 真跑、越界哨兵替身）对两个形态同样成立。stdin EOF（父进程关流 / 退出 / 崩溃）即
 * 优雅退出；no-libproc / bad-layout 仍在启动期以 3 / 4 退出。 */
const RC_PY_RUSAGE_WORKER = [
  "import ctypes, sys",
  "F = ['ri_uuid', 'ri_user_time', 'ri_system_time', 'ri_pkg_idle_wkups', 'ri_interrupt_wkups', 'ri_pageins', 'ri_wired_size', 'ri_resident_size', 'ri_phys_footprint', 'ri_proc_start_abstime', 'ri_proc_exit_abstime', 'ri_child_user_time', 'ri_child_system_time', 'ri_child_pkg_idle_wkups', 'ri_child_interrupt_wkups', 'ri_child_pageins', 'ri_child_elapsed_abstime', 'ri_diskio_bytesread', 'ri_diskio_byteswritten']",
  "FLAVOR = 2",
  "class R(ctypes.Structure):",
  "    _fields_ = [('ri_uuid', ctypes.c_uint8 * 16)] + [(n, ctypes.c_uint64) for n in F[1:]]",
  "SIZE = ctypes.sizeof(R)",
  "if SIZE != 16 + 18 * 8:",
  "    sys.stdout.write('bad-layout\\n')",
  "    sys.exit(4)",
  "try:",
  "    lib = ctypes.CDLL('/usr/lib/libproc.dylib')",
  "    fn = lib.proc_pid_rusage",
  "except Exception:",
  "    sys.stdout.write('no-libproc\\n')",
  "    sys.exit(3)",
  "fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]",
  "fn.restype = ctypes.c_int",
  "TAIL = b'\\xa5' * 64",
  "w = sys.stdout",
  "while True:",
  "    line = sys.stdin.readline()",
  "    if not line:",
  "        break",
  "    out = []",
  "    for a in line.strip().split(','):",
  "        if not a:",
  "            continue",
  "        try:",
  "            pid = int(a)",
  "        except Exception:",
  "            continue",
  "        buf = ctypes.create_string_buffer(SIZE + len(TAIL))",
  "        ctypes.memmove(ctypes.addressof(buf) + SIZE, TAIL, len(TAIL))",
  "        ri = R.from_buffer(buf)",
  "        if fn(pid, FLAVOR, ctypes.byref(ri)) == 0:",
  "            if ctypes.string_at(ctypes.addressof(buf) + SIZE, len(TAIL)) != TAIL:",
  "                w.write('overflow\\n')",
  "                w.flush()",
  "                sys.exit(4)",
  "            out.append('%d %d %d' % (pid, ri.ri_diskio_bytesread, ri.ri_diskio_byteswritten))",
  "    w.write('\\n'.join(out) + ('\\n' if out else '') + 'END\\n')",
  "    w.flush()",
].join("\n");
/* Windows 插件范围助手（2026-12-04）：Python 标准库
 * ctypes 调 kernel32 / psapi——OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) + GetProcessTimes
 * （创建时刻与内核 / 用户 CPU 累计，100ns 单位）+ GetProcessMemoryInfo（工作集与 PrivateUsage，
 * PROCESS_MEMORY_COUNTERS_EX 布局，cb=sizeof 填满即得）+ GetProcessIoCounters（Read/WriteTransferCount
 * 传输字节——含命名管道 / 网络 / 设备 I/O，不等于物理磁盘，只在 diskIo:plugin 以 partial +
 * process-io-counters 呈现并在 Tooltip 注明）。参数：逗号分隔 pid（argv[1]，与 macOS 助手同形）；
 * 输出每行「pid 创建时刻(epoch ms) 内核100ns 用户100ns 工作集字节 PrivateUsage字节 读传输 写传输」。
 * ARM64 / x64 同源：句柄一律 wintypes.HANDLE、计数 c_size_t / c_uint64，不写死指针宽度。
 * OpenProcess 失败（权限）只跳过该 pid；kernel32 / psapi 取不到（非 Windows 误调）输出 no-winapi
 * 并以 3 退出（调用方按 no-helper 分类）。源码内嵌在分片里经 -c 传入：不新增分发文件；按拍单次
 * 冷启动，不复用 macOS 常驻 worker（等待槽与助手源绑定，理由见 rcPluginProbe 注释）。 */
const RC_PY_WINPROBE = [
  "import ctypes, ctypes.wintypes as wt, sys",
  "try:",
  "    k32 = ctypes.WinDLL('kernel32')",
  "    psapi = ctypes.WinDLL('psapi')",
  "except Exception:",
  "    sys.stdout.write('no-winapi\\n')",
  "    sys.exit(3)",
  "PROCESS_QUERY_LIMITED_INFORMATION = 0x1000",
  "class PMC(ctypes.Structure):",
  "    _fields_ = [('cb', wt.DWORD), ('PageFaultCount', wt.DWORD), ('PeakWorkingSetSize', ctypes.c_size_t), ('WorkingSetSize', ctypes.c_size_t), ('QuotaPeakPagedPoolUsage', ctypes.c_size_t), ('QuotaPagedPoolUsage', ctypes.c_size_t), ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t), ('QuotaNonPagedPoolUsage', ctypes.c_size_t), ('PagefileUsage', ctypes.c_size_t), ('PeakPagefileUsage', ctypes.c_size_t), ('PrivateUsage', ctypes.c_size_t)]",
  "class IOC(ctypes.Structure):",
  "    _fields_ = [(n, ctypes.c_uint64) for n in ('ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount', 'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount')]",
  "op = k32.OpenProcess",
  "op.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]",
  "op.restype = wt.HANDLE",
  "gt = k32.GetProcessTimes",
  "gt.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]",
  "gt.restype = wt.BOOL",
  "gm = psapi.GetProcessMemoryInfo",
  "gm.argtypes = [wt.HANDLE, ctypes.c_void_p, wt.DWORD]",
  "gm.restype = wt.BOOL",
  "gio = k32.GetProcessIoCounters",
  "gio.argtypes = [wt.HANDLE, ctypes.c_void_p]",
  "gio.restype = wt.BOOL",
  "ch = k32.CloseHandle",
  "ch.argtypes = [wt.HANDLE]",
  "ch.restype = wt.BOOL",
  "out = []",
  "for a in sys.argv[1].split(','):",
  "    try:",
  "        pid = int(a)",
  "    except Exception:",
  "        continue",
  "    h = op(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)",
  "    if not h:",
  "        continue",
  "    try:",
  "        ct = wt.FILETIME(); et = wt.FILETIME(); kt = wt.FILETIME(); ut = wt.FILETIME()",
  "        if not gt(h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)):",
  "            continue",
  "        born = int(((ct.dwHighDateTime << 32) | ct.dwLowDateTime) // 10000) - 11644473600000",
  "        ker = (kt.dwHighDateTime << 32) | kt.dwLowDateTime",
  "        usr = (ut.dwHighDateTime << 32) | ut.dwLowDateTime",
  "        ws = 0; pr = 0",
  "        pmc = PMC(); pmc.cb = ctypes.sizeof(PMC)",
  "        if gm(h, ctypes.byref(pmc), ctypes.sizeof(PMC)):",
  "            ws = pmc.WorkingSetSize; pr = pmc.PrivateUsage",
  "        rdb = 0; wrb = 0",
  "        ic = IOC()",
  "        if gio(h, ctypes.byref(ic)):",
  "            rdb = ic.ReadTransferCount; wrb = ic.WriteTransferCount",
  "        out.append('%d %d %d %d %d %d %d %d' % (pid, born, ker, usr, ws, pr, rdb, wrb))",
  "    finally:",
  "        ch(h)",
  "sys.stdout.write('\\n'.join(out) + ('\\n' if out else ''))",
].join("\n");
/* Windows 的 PID 复用守卫容差：登记 born 是 spawn 返回后 track 点的系统时钟读数，助手输出的是内核
 * 创建时刻——同源时钟相差毫秒级，另留调度迟滞与 Windows 计时粒度（~15.6ms）裕量；同 pid 在 5 秒内
 * 被系统复用在 Windows 的 PID 分配下实际不可遇，容差取 ±5000ms。 */
const RC_WIN_PID_TOL_MS = 5000;
/* 常驻助手的父进程侧状态（挂 RC_EL 随热换换新一代；下一代顶层会把上一代的在册实例关掉）。
 * 异常退出回退单次模式并指数退避（30s×2^n，封顶 300s——封顶值与调度器退避同族），正常应答清零；
 * 空闲 120s 自关（io 组最长间隔 60s（clamp 上限）×2 拍留裕量，退订/停采由 stopExtras 立即收）。
 * 单请求应答窗 3s（远小于采集器 6s 超时）。 */
const RC_RUSAGE_WORKER_IDLE_MS = 120000;
const RC_RUSAGE_WORKER_ASK_MS = 3000;
function rcRusageWorkerState() {
  if (!RC_EL.rusageWorker) {
    RC_EL.rusageWorker = { child: null, buf: "", wait: null, failures: 0, nextSpawnAt: 0, lastUsedAt: 0, idleTimer: null, closed: false };
  }
  return RC_EL.rusageWorker;
}
function rcRusageWorkerAlive() {
  const w = RC_EL.rusageWorker;
  return !!(w && w.child && w.child.exitCode === null && !w.closed && typeof w.child.kill === "function");
}
function rcRusageWorkerIdleArm(w) {
  if (w.idleTimer || typeof setTimeout !== "function") return;
  w.idleTimer = setTimeout(() => {
    w.idleTimer = null;
    if (Date.now() - w.lastUsedAt >= RC_RUSAGE_WORKER_IDLE_MS) rcRusageRelease();
    else rcRusageWorkerIdleArm(w);
  }, RC_RUSAGE_WORKER_IDLE_MS);
  if (w.idleTimer && typeof w.idleTimer.unref === "function") w.idleTimer.unref();
}
/* 关 stdin + SIGTERM；等进程自然退出（stdin EOF 或 SIGTERM），不补 SIGKILL——Python 循环对两种路径都会退，
 * 残留兜底是进程退出时的 EOF。句柄随即摘除，退出事件只清状态不再复发。 */
function rcRusageWorkerKill(w) {
  const child = w.child;
  w.child = null;
  w.buf = "";
  w.closed = true;
  /* 在途请求立即按助手故障结算（wait 契约是 (ev, payload)：kill 的迟到 exit 由 spawn 的 wasLive 门挡住） */
  if (w.wait) { const r = w.wait; w.wait = null; r("exit", { code: "helper-failed" }); }
  if (!child) return;
  try { if (child.stdin && typeof child.stdin.end === "function") child.stdin.end(); } catch (e) { }
  try { if (typeof child.kill === "function") child.kill(); } catch (e) { }
}
function rcRusageRelease() {
  const w = rcRusageWorkerState();
  if (w.idleTimer) { try { if (typeof clearTimeout === "function") clearTimeout(w.idleTimer); } catch (e) { } w.idleTimer = null; }
  if (w.child) rcRusageWorkerKill(w);
}
function rcRusageBackoffMs(failures) {
  return Math.min(30000 * Math.pow(2, Math.max(0, failures)), 300000);   // 30s、60s、120s…封顶 300s
}
function rcRusageWorkerSpawn(cmd) {
  return new Promise((resolve) => {
    let child = null;
    try {
      const spawnFn = RC_EL.rusageSpawn || require("child_process").spawn;   // 单测注入缝：假 child（生命周期用例）不触真实进程
      child = spawnFn(cmd, ["-B", "-I", "-c", RC_PY_RUSAGE_WORKER], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) { resolve({ spawnErr: e }); return; }
    if (!child || !child.stdout || typeof child.on !== "function") { resolve({ spawnErr: new Error("no child") }); return; }
    const w = rcRusageWorkerState();
    w.child = child;
    w.buf = "";
    w.closed = false;
    /* stderr 只排空不读（traceback 写满 64KB 管道会卡死 worker；主进程 stderr 本就看不到，不进日志）。
     * stdout 数据 / exit / error 三个事件都以「w.child === child」为门：被 kill 或已被换代的旧 child
     * 迟到事件不得污染新一代的缓冲与在途请求（kill 已把该代的等待结算过）。 */
    /* 流上的异步 error 与 spawn 同类（EPIPE 等，try/catch 接不到）：stdin 写进已死进程的窄窗口里落在
     * Writable 上——吞掉并把在途请求按助手故障结算；stdout/stderr 各挂空 error 兜底。 */
    if (child.stdin && typeof child.stdin.on === "function") {
      child.stdin.on("error", () => {
        if (w.child === child && w.wait) { const r = w.wait; w.wait = null; r("exit", { code: "helper-failed" }); }
      });
    }
    if (child.stdout && typeof child.stdout.on === "function") child.stdout.on("error", () => { });
    if (child.stderr && typeof child.stderr.on === "function") { child.stderr.on("data", () => { }); child.stderr.on("error", () => { }); }
    child.stdout.on("data", (chunk) => {
      if (w.child !== child) return;
      w.buf += String(chunk);
      if (w.wait) { const r = w.wait; w.wait = null; r("data"); }
    });
    child.on("exit", (code) => {
      const wasLive = w.child === child;
      if (wasLive) { w.child = null; w.closed = true; }
      if (wasLive && w.wait) { const r = w.wait; w.wait = null; r("exit", { code }); }
    });
    /* spawn 失败（ENOENT 等）走异步 error 事件，try/catch 接不到：不带监听就是主进程未捕获异常。
     * 在途请求带原始 code 结算（调用方照旧 ENOENT → no-helper 分类）；失败/退避统一由 rcRusageRead
     * 记账（wait 在场时这里不双计），无在途请求的迟到失败就地记账，防止退避窗内连续重 spawn。 */
    child.on("error", (e) => {
      if (w.child !== child) return;
      w.child = null;
      w.closed = true;
      w.lastErrCode = (e && e.code) || "helper-failed";   // spawn 与首次 ask 之间就失败时，read 用它还原原始 code
      if (w.wait) { const r = w.wait; w.wait = null; r("exit", { code: e && e.code }); }
      else { w.failures++; w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures); }
    });
    resolve({ child });
  });
}
/* 单次应答：写一行 pid，等 stdout 出现 END 哨兵；期间进程退出（含启动期 no-libproc=3 / bad-layout=4）立即带
 * 退出码结算，超时按助手故障结算并杀进程。错误形状与单次模式一致：{code:3|4|"ENOENT"…} 由调用方分类。
 * 失败计数与退避一律归 rcRusageRead 记账，ask 自身只结算不计数。 */
function rcRusageWorkerAsk(w, pidLine) {
  return new Promise((resolve) => {
    let timer = null, settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      w.wait = null;
      resolve(res);
    };
    w.wait = (ev, payload) => {
      if (ev === "exit") { finish({ stdout: "", error: { code: payload && payload.code } }); return; }
      const end = w.buf.indexOf("END\n");
      if (end < 0) return;   // 还没到哨兵：继续等下一块 stdout
      const out = w.buf.slice(0, end);
      w.buf = w.buf.slice(end + 4);
      finish({ stdout: out, error: null });
    };
    timer = setTimeout(() => {
      rcRusageWorkerKill(w);
      finish({ stdout: "", error: { code: "helper-failed" } });
    }, RC_RUSAGE_WORKER_ASK_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
    try { w.child.stdin.write(pidLine + "\n"); } catch (e) { finish({ stdout: "", error: { code: "helper-failed" } }); return; }
    w.wait("data");   // 已有半截缓冲（理论上不该有）先试一次
  });
}
/* diskIo:electron 的助手读出口（单次模式与常驻模式的共同门面，2026-11-30 起常驻优先）：
 * 注入缝（单测）走单次模式——RC_EL.ps 是既有替身夹具的命令出口、RC_EL.rusageSpawn 覆盖 worker 的
 * spawn（生命周期单测用）；生产（两者皆空）才起真实常驻进程。在册 worker 活着 → 走单次应答；没有且
 * 不在退避窗 → 先解析解释器（异步缓存）再按需起一个（起失败按原 error 返回，调用方分类 no-helper）；
 * 异常退出后的退避窗内回退单次模式（现拍数据不断流）。永不 reject。 */
async function rcRusageRead(pidLine) {
  if (RC_EL.ps) {   // 单测替身（既有 ps 夹具）：单次模式同一出口；生产为空才起真实常驻进程
    return rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_RUSAGE, pidLine], 4000);
  }
  const w = rcRusageWorkerState();
  if (rcRusageWorkerAlive()) {
    const r = await rcRusageWorkerAsk(w, pidLine);
    if (r.error) {
      w.failures++;
      w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures);
    } else {
      w.failures = 0;
      w.lastUsedAt = Date.now();
      rcRusageWorkerIdleArm(w);
    }
    return r;
  }
  if (Date.now() >= w.nextSpawnAt) {
    const cmd = await rcPythonCmd();
    const { child, spawnErr } = await rcRusageWorkerSpawn(cmd);
    if (child) {
      if (!rcRusageWorkerAlive()) {   // spawn 的异步 error 在首次 ask 前就到（ENOENT 等）：带原始 code 返回
        return { stdout: "", error: { code: w.lastErrCode || "helper-failed" } };
      }
      const r = await rcRusageWorkerAsk(w, pidLine);
      if (r.error) {
        w.failures++;
        w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures);
      } else {
        w.failures = 0;
        w.lastUsedAt = Date.now();
        rcRusageWorkerIdleArm(w);
      }
      return r;
    }
    if (spawnErr) return { stdout: "", error: spawnErr };   // 起不来（ENOENT 等）：调用方按原分类落 no-helper
  }
  /* 退避窗内：回退单次模式（每拍冷启动由调度器退避限频） */
  return rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_RUSAGE, pidLine], 4000);
}
/* 命令出口：单测优先走 RC_EL.ps 替身（与插件探针同一签名），生产走 03 分片的 rcSysIo（可被 _internals.rcSysCmd 覆盖） */
async function rcElRun(cmd, args, timeoutMs) {
  if (RC_EL.ps) return RC_EL.ps(cmd, args, timeoutMs);
  return rcSysIo().run(cmd, args, timeoutMs);
}
/* ps 的累计 CPU 时间：[[dd-]hh:]mm:ss[.cc]——分钟数不封顶（73:50.59），10ms 分辨率；解析不了回 null */
function rcParsePsCpuSec(v) {
  const m = /^(?:(\d+)-)?((?:\d+:)?\d+:\d+(?:\.\d+)?)$/.exec(String(v || "").trim());
  if (!m) return null;
  const parts = m[2].split(":");
  let sec = 0;
  for (let i = 0; i < parts.length; i++) sec = sec * 60 + Number(parts[i]);
  return isFinite(sec) ? sec + (m[1] ? Number(m[1]) * 86400 : 0) : null;
}
function rcBaseName(comm) {
  const c = String(comm || "").trim();
  return c.slice(Math.max(c.lastIndexOf("/"), c.lastIndexOf("\\")) + 1).slice(0, 40);
}
/* 进程树：根及其全部后代（按父进程号广度优先）；有界且对环 / 自指免疫 */
function rcTreeFromRows(rows, rootPid) {
  const kids = new Map();
  for (const row of rows.values()) {
    if (!kids.has(row.ppid)) kids.set(row.ppid, []);
    kids.get(row.ppid).push(row.pid);
  }
  const tree = new Set(), queue = [rootPid];
  for (let i = 0; i < queue.length && i < RC_TREE_MAX; i++) {
    const pid = queue[i];
    if (tree.has(pid)) continue;
    tree.add(pid);
    const ks = kids.get(pid);
    if (ks) for (let k = 0; k < ks.length; k++) if (!tree.has(ks[k])) queue.push(ks[k]);
  }
  return tree;
}
/* `ps -axo pid=,ppid=,rss=,cputime=,lstart=,comm=`：可执行名含空格（ZCode Helper (Renderer)），取前 4 列数字之后是
 * lstart，其余整体为 comm。lstart 用区域相关的 %c 格式、字段数与字段顺序随宿主语言变（英文「Sat Nov 28 23:46:43 2026」、
 * 中文「六 11月/28 23:46:43 2026」、12 小时制多一个 AM/PM），所以不按字段数、也不按英文月名切：以其中的「时刻」字段
 * （时:分:秒）为锚，时刻之后紧挨的年字段（可隔一个 AM/PM）一并并入；年写在日期里的布局到时刻为止。
 * 认不出时刻（横线 / 突变格式 / 不带 lstart 的旧格式行）→ ident 留空、整段当 comm。
 * lstart 是进程创建时刻——存活期间不变，作 PID 复用防护键（与 /proc 的 starttime、Electron 的 creationTime 同义）：
 * 同名进程在两次采样之间复用了同一 pid 时键不同，不拿旧进程的累计 CPU 当基线。 */
const RC_PS_TOKEN = /(\S+)(\s+|$)/g;                       // 逐字段推进（连同其后的空白）
const RC_PS_TIME = /^\d{1,2}:\d{2}:\d{2}$/;               // lstart 的时刻字段
const RC_PS_YEAR = /^(?:\D*(?:19|20)\d{2}\D*)$/;          // 独立四位年或带分隔符的年：2026 / 28/11/2026
const RC_PS_AMPM = /^[AP]\.?M\.?$/i;
function rcSplitPsLstart(rest) {
  const toks = [], ends = [];
  RC_PS_TOKEN.lastIndex = 0;
  let m;
  while (toks.length < 8 && (m = RC_PS_TOKEN.exec(rest)) !== null && m[0].length) { toks.push(m[1]); ends.push(RC_PS_TOKEN.lastIndex); }
  for (let k = 1; k < toks.length && k <= 4; k++) {
    if (!RC_PS_TIME.test(toks[k])) continue;
    let end = k;
    if (k + 1 < toks.length && RC_PS_YEAR.test(toks[k + 1])) end = k + 1;
    else if (k + 2 < toks.length && RC_PS_AMPM.test(toks[k + 1]) && RC_PS_YEAR.test(toks[k + 2])) end = k + 2;
    if (ends[end] < rest.length) return { ident: rest.slice(0, ends[end]).trim(), comm: rest.slice(ends[end]) };   // lstart 之后必须还有 comm
    break;
  }
  return { ident: "", comm: /^-(?:\s+|$)/.test(rest) ? rest.replace(/^-(?:\s+|$)/, "") : rest };   // 取不到创建时刻（横线）时横线不混进可执行名
}
function rcParsePsTree(out, rootPid) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    if (!line.trim()) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]), rssKB = Number(m[3]);
    if (!(pid > 0) || !isFinite(ppid) || !isFinite(rssKB)) continue;
    const split = rcSplitPsLstart(m[5]);
    rows.set(pid, { pid, ppid, rssKB: Math.max(0, rssKB), cpuSec: rcParsePsCpuSec(m[4]), name: rcBaseName(split.comm), ident: split.ident });
  }
  return { rows, tree: rcTreeFromRows(rows, rootPid) };
}
/* /proc/<pid>/stat：comm 之后的第 2 个字段是 ppid，第 20 个是 starttime（PID 复用防护键） */
function rcParseProcStatRow(txt) {
  const t = String(txt || "");
  const close = t.lastIndexOf(")");
  if (close < 0) return null;
  const head = /^\s*(\d+)\s+\(/.exec(t);
  const rest = t.slice(close + 1).trim().split(/\s+/);
  if (!head || rest.length < 20) return null;
  const pid = Number(head[1]), ppid = Number(rest[1]), ut = Number(rest[11]), st = Number(rest[12]);
  if (!(pid > 0) || !isFinite(ppid) || !isFinite(ut) || !isFinite(st)) return null;
  return { pid, ppid, rssKB: 0, cpuSec: (ut + st) / RC_LINUX_CLK_TCK, name: t.slice(head[0].length, close).slice(0, 40), ident: String(Number(rest[19])) };
}
/* 同拍共享：同组采集器并发启动时缓存还没落地，必须共享同一个在途探测（否则各起一个 ps）。
 * 快照里并入了 getAppMetrics 的同拍缓存（Electron 进程的精确累计 CPU / 工作集），缓存键必须跟着那份缓存走：
 * 同窗内 metricsGen 推进重取了新的 getAppMetrics 结果时，旧快照不能复用（否则 Δ 恒 0）。 */
function rcTreeProbe(now) {
  const platform = RC_EL.platform || process.platform;
  const gen = RC_EL.treeGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const mc = RC_EL.metrics;
  const metricsAt = mc && typeof mc.at === "number" ? mc.at : -1;
  const metricsGen = mc ? (mc.gen === undefined ? -1 : mc.gen) : -1;
  const same = (x) => x && x.gen === gen && x.platform === platform && x.metricsAt === metricsAt && x.metricsGen === metricsGen;
  const cached = RC_EL.tree;
  if (same(cached) && typeof cached.at === "number" && (at - cached.at) <= RC_EL_WINDOW_MS) return Promise.resolve(cached);
  const pending = RC_EL.treePending;
  if (pending && same(pending) && pending.promise) return pending.promise;
  const entry = { gen, platform, metricsAt, metricsGen, promise: null };
  RC_EL.treeErr = null;
  /* 探测自身抛错不外溢（退回空快照 → 仅 Electron 自身进程），但把错误留痕给诊断，不静默吞掉 */
  entry.promise = rcTreeProbeRun(at, gen, platform, metricsAt, metricsGen)
    .catch((e) => { RC_EL.treeErr = String((e && e.message) || e).slice(0, 120); return { at, gen, platform, metricsAt, metricsGen, ok: false, source: "", tree: new Set(), electron: new Map(), rows: new Map() }; });
  RC_EL.treePending = entry;
  return entry.promise;
}
async function rcTreeProbeRun(at, gen, platform, metricsAt, metricsGen) {
  const snap = { at, gen, platform, metricsAt, metricsGen, ok: false, source: "", tree: new Set(), electron: new Map(), rows: new Map() };
  let rootPid = 0;
  try { rootPid = RC_EL.rootPid || process.pid; } catch (e) { rootPid = 0; }
  if (!(rootPid > 0)) { RC_EL.tree = snap; return snap; }
  /* Electron 自身进程：只读 getAppMetrics 的同拍缓存，不在非 sys 组的拍点触发新调用 */
  const mc = RC_EL.metrics;
  const list = mc && typeof mc.at === "number" && (at - mc.at) <= RC_EL_WINDOW_MS && Array.isArray(mc.list) ? mc.list : null;
  if (list) {
    for (const p of list) {
      if (!p || typeof p !== "object" || !(p.pid > 0)) continue;
      const ct = typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0 ? p.creationTime : 0;
      const cum = p.cpu && typeof p.cpu.cumulativeCPUUsage === "number" && isFinite(p.cpu.cumulativeCPUUsage) && p.cpu.cumulativeCPUUsage >= 0 ? p.cpu.cumulativeCPUUsage : null;
      const wsKB = p.memory && typeof p.memory.workingSetSize === "number" && isFinite(p.memory.workingSetSize) && p.memory.workingSetSize > 0 ? p.memory.workingSetSize : 0;
      snap.electron.set(p.pid, { key: p.pid + ":" + ct, creationTime: ct || null, cum, wsKB,
        type: typeof p.type === "string" && p.type ? p.type : "Unknown",
        service: (typeof p.serviceName === "string" && p.serviceName) || (typeof p.name === "string" && p.name) || null });
    }
  }
  if (RC_EL.treeProbe) {
    /* 单测替身只替换「系统进程表」这一半；Electron 自身进程的合并与退回路径照常走 */
    try {
      const o = await RC_EL.treeProbe({ monoMs: at, wallMs: Date.now() });
      if (o && o.rows && o.tree && o.rows.size) { snap.rows = o.rows; snap.tree = o.tree; snap.ok = true; snap.source = o.source || "override"; }
    } catch (e) { }
  } else if (platform === "darwin") {
    const res = await rcElRun("ps", RC_PS_TREE_ARGS, 4000);
    if (!res.error) {
      const parsed = rcParsePsTree(res.stdout, rootPid);
      if (parsed.rows.size) { snap.rows = parsed.rows; snap.tree = parsed.tree; snap.ok = true; snap.source = "ps"; }
    }
  } else if (platform === "linux") {
    const F = rcFs();
    let names = [];
    try { names = await F.readdir("/proc"); } catch (e) { names = []; }
    const all = new Map();
    for (let i = 0; i < names.length && all.size < RC_TREE_MAX; i++) {
      if (!/^\d+$/.test(String(names[i]))) continue;
      let txt = null;
      try { txt = await F.readFile("/proc/" + names[i] + "/stat", "utf8"); } catch (e) { txt = null; }
      const row = txt ? rcParseProcStatRow(txt) : null;
      if (row) all.set(row.pid, row);
    }
    if (all.size) {
      snap.tree = rcTreeFromRows(all, rootPid);
      for (const pid of snap.tree) {
        const row = all.get(pid);
        let rssKB = null;
        try { rssKB = rcPlugParseStatusRss(await F.readFile("/proc/" + pid + "/status", "utf8")); } catch (e) { rssKB = null; }
        row.rssKB = rssKB === null ? 0 : rssKB;
        snap.rows.set(pid, row);
      }
      snap.ok = true; snap.source = "procfs";
    }
  } else {
    snap.source = "unsupported";
  }
  /* 合并 Electron 自身进程：不在进程表里的补一行；在的用 Electron 的精确累计 CPU / 工作集覆盖 */
  for (const [pid, e] of snap.electron) {
    snap.tree.add(pid);
    const row = snap.rows.get(pid) || { pid, ppid: rootPid, rssKB: 0, cpuSec: null, name: "", ident: "" };
    if (e.cum !== null) row.cpuSec = e.cum;
    if (e.wsKB > 0) row.rssKB = e.wsKB;
    row.name = row.name || e.service || e.type || "";
    row.electron = true;
    snap.rows.set(pid, row);
  }
  RC_EL.tree = snap;
  return snap;
}
/* 逐进程差分基线：Electron 进程键 = pid:creationTime，其余 = pid:可执行名 / starttime；只收树成员 */
function rcTreeCpuBase(snap) {
  const base = new Map();
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || typeof row.cpuSec !== "number") continue;
    const e = snap.electron.get(pid);
    const key = e ? e.key : pid + ":" + (row.ident || row.name);
    base.set(key, { pid, cpuSec: row.cpuSec, electron: !!e });
  }
  return base;
}
/* 逐进程差分：新键不计（本拍只建基线）、计数倒退视为新进程不计；返回 ΣΔ秒与每 pid 的归一化 CPU% */
function rcTreeCpuDelta(prevBase, curBase, monoMs, cores) {
  let totalSec = 0, counted = 0;
  const perPid = new Map();
  const dtSec = monoMs / 1000, n = cores || 1;
  for (const [key, cur] of curBase) {
    const before = prevBase ? prevBase.get(key) : null;
    if (!before) continue;
    const d = cur.cpuSec - before.cpuSec;
    if (!(d >= 0)) continue;   // 倒退：同一键下换了进程，本拍不计、下拍从新基线起
    totalSec += d;
    counted++;
    perPid.set(cur.pid, dtSec > 0 ? r2(d / (dtSec * n) * 100) : null);
  }
  return { totalSec, counted, perPid };
}
function rcTreeCoverage(snap) { return snap.ok ? "process-tree" : "electron-processes-only"; }
function rcTreeSource(snap) {
  if (!snap.ok) return "getAppMetrics";
  return snap.source === "procfs" ? "getAppMetrics+procfs" : "getAppMetrics+ps";
}
/* 磁盘 I/O 助手的解释器：注入缝 → config.json 的 python_path（与主桥 readCfg 同一条缺省规则：win32=python，其它=python3）。
 * 读配置走 fs.promises（2026-11-30 零同步 FS）：解析结果仍缓存在 RC_EL.pythonCmd，只在首次（或上次未缓存出
 * 默认值）读一次，在途去重防并发双读；config.json 不存在/损坏时按平台默认值缓存，语义与同步版逐字一致。 */
async function rcPythonCmd() {
  if (typeof RC_EL.python === "string" && RC_EL.python) return RC_EL.python;
  if (typeof RC_EL.pythonCmd === "string" && RC_EL.pythonCmd) return RC_EL.pythonCmd;
  if (RC_EL.pythonCmdPending) return RC_EL.pythonCmdPending;
  RC_EL.pythonCmdPending = (async () => {
    let cmd = "";
    try {
      const here = typeof RC_EL.here === "string" && RC_EL.here ? RC_EL.here : __dirname;
      const cfg = JSON.parse(await fsp.readFile(require("path").join(here, "config.json"), "utf8"));
      if (cfg && typeof cfg.python_path === "string" && cfg.python_path.trim()) cmd = cfg.python_path.trim();
    } catch (e) { cmd = ""; }
    if (!cmd) cmd = (RC_EL.platform || process.platform) === "win32" ? "python" : "python3";
    RC_EL.pythonCmd = cmd;
    RC_EL.pythonCmdPending = null;
    return cmd;
  })();
  return RC_EL.pythonCmdPending;
}
/* nettop -P -L 1 -x -J bytes_in,bytes_out：表头 `,bytes_in,bytes_out,`，每行 `名.pid,收,发,`（累计值）；没有表头回 null */
function rcParseNettop(out) {
  const lines = String(out || "").split("\n");
  if (!lines.some((l) => /^,bytes_in,bytes_out,?\s*$/.test(l.trim()))) return null;
  const rows = new Map();
  for (const line of lines) {
    const m = /^(.+)\.(\d+),(\d+),(\d+),?\s*$/.exec(line.trim());
    if (!m) continue;
    const pid = Number(m[2]);
    if (pid > 0) rows.set(pid, { rx: Number(m[3]), tx: Number(m[4]) });
  }
  return rows;
}
/* 助手输出：每行「pid 读字节 写字节」 */
function rcParseRusage(out) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m && Number(m[1]) > 0) rows.set(Number(m[1]), { read: Number(m[2]), write: Number(m[3]) });
  }
  return rows;
}
/* Windows 助手输出：每行「pid 创建时刻(epoch ms) 内核100ns 用户100ns 工作集字节 PrivateUsage字节
 * 读传输 写传输」共 8 列；列数不对 / 非 / 负数的行整行跳过（畸形输出按行丢弃，有效行照常采——
 * 与 rcPlugParsePs 的按行宽容一致；整份输出无有效行由调用方按 parse-failed 处理）。
 * 内核+用户 100ns 在此合成秒（÷1e7，浮点一次到位），CPU 差分直接用秒、不再有 CLK_TCK 换算。 */
function rcParseWinProbe(out) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length !== 8) continue;
    const pid = Number(t[0]);
    if (!(pid > 0)) continue;
    let ok = true;
    const n = [];
    for (let i = 1; i < 8; i++) { const v = Number(t[i]); if (!isFinite(v) || v < 0) { ok = false; break; } n.push(v); }
    if (!ok) continue;
    rows.set(pid, { bornMs: n[0], cpuSec: (n[1] + n[2]) / 1e7, wsBytes: n[3], privBytes: n[4], ioRead: n[5], ioWrite: n[6] });
  }
  return rows;
}
/* ioreg -r -c AGXDeviceUserClient：每个 GPU 上下文一个节点，IOUserClientCreator 带创建者 pid、AppUsage 里各 API 的
 * accumulatedGPUTime（纳秒）求和为该进程累计 GPU 时间。一个创建者都没有（没有输出 / 没有 GPU）回 null。 */
function rcParseGpuUsage(out) {
  const text = String(out || "");
  const starts = [];
  const re = /^[ \|]*\+-o /gm;
  let m;
  while ((m = re.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return null;
  const perPid = new Map();
  let creators = 0;   // 有创建者但没有累计时间的上下文不算「没有 GPU」：那种情况占比是 0，不是 unavailable
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined);
    const c = /"IOUserClientCreator" = "pid (\d+),/.exec(chunk);
    if (!c) continue;
    creators++;
    let sum = 0;
    const tr = /"accumulatedGPUTime"=(\d+)/g;
    let t;
    while ((t = tr.exec(chunk)) !== null) sum += Number(t[1]);
    if (sum > 0) perPid.set(Number(c[1]), (perPid.get(Number(c[1])) || 0) + sum);
  }
  return creators ? perPid : null;
}
/* 逐 pid 计数器差分：只结算前后两拍都在的 pid；任一计数倒退的 pid 本拍不计（换进程），其余照常 */
function rcPidCountersDiff(prev, cur, keys) {
  const out = { deltas: new Map() };
  let sum = {};
  for (const k of keys) sum[k] = 0;
  for (const [pid, c] of cur) {
    const p = prev ? prev.get(pid) : null;
    if (!p) continue;
    let ok = true;
    const d = {};
    for (const k of keys) { d[k] = c[k] - p[k]; if (!(d[k] >= 0)) ok = false; }
    if (!ok) continue;
    for (const k of keys) { sum[k] += d[k]; }
    out.deltas.set(pid, d);
  }
  out.sum = sum;
  return out;
}

/* ---------- Electron 采集器 ---------- */
async function rcSampleCpuElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "percent", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  /* 同一测量窗被重入复用（refreshNow/applyConfig 挤进 2s 同拍窗，review m-5）：getAppMetrics 未重开
     测量窗，ΣΔ恒 0——本拍回 loading 并仍推进基线，等下一个真实窗，绝不报 0% 冒充实测。 */
  const mAt = RC_EL.metrics && typeof RC_EL.metrics.at === "number" ? RC_EL.metrics.at : -1;
  const reusedWin = ctx.state.lastMetricsAt === mAt;
  ctx.state.lastMetricsAt = mAt;
  const snap = await rcTreeProbe(ctx.now);
  const cores = os.cpus().length || 1;
  const base = rcTreeCpuBase(snap);
  const prev = ctx.state.base;
  ctx.state.base = { clock: ctx.now, base };
  const values = { procs: snap.tree.size, electronProcs: snap.electron.size, treeProcs: Math.max(0, snap.tree.size - snap.electron.size), evP95Ms: null, evMaxMs: null, counted: 0 };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d || reusedWin) {
    const ev = rcEvReadMs();
    values.evP95Ms = ev.p95; values.evMaxMs = ev.max;
    return { state: "loading", unit: "percent", values, coverage: rcTreeCoverage(snap), reason: reusedWin && prev && d ? "metrics-window-reuse" : undefined };
  }
  const diff = rcTreeCpuDelta(prev.base, base, d, cores);
  const ev = rcEvReadMs();
  values.evP95Ms = ev.p95; values.evMaxMs = ev.max; values.counted = diff.counted;
  if (!diff.counted) return { state: "loading", unit: "percent", values, coverage: rcTreeCoverage(snap) };   // 没有任何进程有基线（全是新进程）：不报 0%
  const dtSec = d / 1000;
  const pct = dtSec > 0 ? diff.totalSec / (dtSec * cores) * 100 : null;   // 已按核数归一，绝不二次除核
  return { state: "ok", unit: "percent", value: pct === null ? null : r2(Math.max(0, pct)), values,
    coverage: rcTreeCoverage(snap), source: rcTreeSource(snap) };
}
async function rcSampleMemoryElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "bytes", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  let workingSet = 0, privateBytes = null, procs = 0;
  for (const p of metrics) {
    if (!p || typeof p !== "object" || !p.memory || typeof p.memory !== "object") continue;
    const ws = p.memory.workingSetSize;
    if (typeof ws === "number" && isFinite(ws) && ws > 0) { workingSet += ws * 1024; procs++; }   // KB → 字节
    const pb = p.memory.privateBytes;
    if (typeof pb === "number" && isFinite(pb) && pb > 0) privateBytes = (privateBytes || 0) + pb * 1024;   // 仅 Windows
  }
  /* ZCode 进程树的其余进程：常驻内存（ps rss / /proc VmRSS），工作集与 RSS 混合求和，共享内存可能重复计数 */
  const snap = await rcTreeProbe(ctx.now);
  let treeProcs = 0;
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || snap.electron.has(pid)) continue;
    if (typeof row.rssKB === "number" && isFinite(row.rssKB) && row.rssKB > 0) { workingSet += row.rssKB * 1024; procs++; treeProcs++; }
  }
  /* quality partial：工作集（Electron）与 RSS（进程表）混合求和，共享内存可能重复计数（与其它进程树样本同一口径） */
  return { state: "ok", quality: "partial", unit: "bytes", value: workingSet, values: { workingSet, privateBytes, procs, electronProcs: snap.electron.size, treeProcs },
    coverage: rcTreeCoverage(snap) === "process-tree" ? "process-tree" : "electron-processes-only", source: rcTreeSource(snap) };
}
async function rcSampleProcessesElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "count", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  const base = rcTreeCpuBase(snap);
  const prev = ctx.state.base;
  ctx.state.base = { at: snap.at, clock: ctx.now, base };
  const mono = prev && prev.at !== snap.at ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  const perPid = mono ? rcTreeCpuDelta(prev.base, base, mono, os.cpus().length || 1).perPid : new Map();
  const rows = [], seen = new Set();
  for (const p of metrics) {
    if (!p || typeof p !== "object" || !(p.pid > 0)) continue;
    seen.add(p.pid);
    rows.push({
      type: typeof p.type === "string" && p.type ? p.type : "Unknown",
      service: (typeof p.serviceName === "string" && p.serviceName) || (typeof p.name === "string" && p.name) || null,
      pid: p.pid,
      cpu: perPid.has(p.pid) ? perPid.get(p.pid) : null,   /* 与进程树其余行同一口径：本拍窗口差分的归一化 CPU%（没有新窗口时为 null，不拿 percentCPUUsage 混口径） */
      rss: p.memory && typeof p.memory.workingSetSize === "number" && isFinite(p.memory.workingSetSize) ? p.memory.workingSetSize * 1024 : null,
      ageSec: typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0 ? Math.max(0, Math.round((ctx.now.wallMs - p.creationTime) / 1000)) : null,
    });
  }
  /* ZCode 进程树的其余进程（Agent / MCP / 任务进程）：可执行名基名；全表 CPU 同为本拍窗口差分的归一化百分比 */
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || seen.has(pid)) continue;
    rows.push({ type: "Process", service: row.name || null, pid, cpu: perPid.has(pid) ? perPid.get(pid) : null,
      rss: typeof row.rssKB === "number" && isFinite(row.rssKB) && row.rssKB > 0 ? Math.round(row.rssKB * 1024) : null, ageSec: null });
  }
  rows.sort((a, b) => (b.cpu || 0) - (a.cpu || 0));
  const truncated = rows.length > RC_MAX_ROWS;
  const out = { state: "ok", unit: "count", value: rows.length, coverage: rcTreeCoverage(snap), source: rcTreeSource(snap) };
  if (ctx.details) { out.detail = { list: truncated ? rows.slice(0, RC_MAX_ROWS) : rows }; if (truncated) out.detail.truncated = true; }
  return out;
}
async function rcSampleUptimeElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "seconds", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  let browser = null;
  for (const p of metrics) {
    if (p && typeof p === "object" && p.type === "Browser" && typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0) { browser = p; break; }
  }
  if (!browser) return { state: "unavailable", unit: "seconds", reason: "no-browser-process" };
  return { state: "ok", unit: "seconds", value: Math.max(0, Math.round((ctx.now.wallMs - browser.creationTime) / 1000)),
    values: { startedAt: browser.creationTime }, source: "getAppMetrics" };
}
/* ---------- 受控目录扫描：异步、白名单根、父子去重、
 * lstat 不跟符号链接、hardlink (dev,ino) 去重、条目/深度/时限/并发上限、可取消、权限错误标 partial；
 * 输出逻辑字节，不与 statfs 使用量相加。绝不读任何文件内容（只 lstat/stat 取大小）。 */
async function rcScanDirs(roots, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const F = o.fs || rcFs();
  const maxEntries = typeof o.maxEntries === "number" && o.maxEntries > 0 ? o.maxEntries : RC_DIR_MAX_ENTRIES;
  const maxDepth = typeof o.maxDepth === "number" && o.maxDepth > 0 ? o.maxDepth : RC_DIR_MAX_DEPTH;
  const concurrency = Math.max(1, Math.min(8, o.concurrency || RC_DIR_CONCURRENCY));
  const timeoutMs = typeof o.timeoutMs === "number" && o.timeoutMs > 0 ? o.timeoutMs
    : (typeof RC_EL.scanTimeoutMs === "number" && RC_EL.scanTimeoutMs > 0 ? RC_EL.scanTimeoutMs : RC_DIR_TIMEOUT_MS);
  const signal = o.signal || null;
  const exclude = o.exclude && typeof o.exclude.has === "function" ? o.exclude : null;
  const startMono = o.now && typeof o.now.monoMs === "number" ? o.now.monoMs : rcClock().monoMs;
  const deadline = startMono + timeoutMs;
  const out = { total: 0, scanned: 0, partial: false, dirs: [] };
  if (!Array.isArray(roots) || !roots.length) return out;
  /* 根解析：lstat 不跟符号链接（符号链接根不计）；ENOENT 根跳过，其它错误标 partial */
  const resolved = [];
  for (const r of roots) {
    if (!r || typeof r.path !== "string" || !r.path || !r.id) continue;
    let st = null, errCode = "";
    try { st = await F.lstat(r.path); } catch (e) { errCode = (e && e.code) || ""; }
    if (!st) { if (errCode && errCode !== "ENOENT") out.partial = true; continue; }
    const isDir = typeof st.isDirectory === "function" ? st.isDirectory() : false;
    const isFile = typeof st.isFile === "function" ? st.isFile() : false;
    if (!isDir && !isFile) { out.partial = true; continue; }
    resolved.push({
      id: String(r.id), label: typeof r.label === "string" && r.label ? r.label : String(r.id), path: r.path, isFile,
      noDedup: r.noDedup === true,
      size: isFile && typeof st.size === "number" && st.size > 0 ? st.size : 0,
      dev: typeof st.dev === "number" ? st.dev : 0, ino: typeof st.ino === "number" ? st.ino : 0,
    });
  }
  /* 父子去重：短路径（祖先）优先保留，后代与重复路径剔除；noDedup 根（调用方已用 exclude
   * 保证祖先扫描不重复计，如插件备份子目录单列角色行）不参与后代剔除 */
  resolved.sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  const kept = [];
  for (const r of resolved) {
    if (kept.some((u) => u.path === r.path)) continue;
    if (!r.noDedup && kept.some((u) => r.path.length > u.path.length && r.path.indexOf(u.path) === 0
      && (r.path.charAt(u.path.length) === "/" || r.path.charAt(u.path.length) === "\\"))) continue;
    kept.push(r);
  }
  const roles = new Map();
  const roleOf = (id, label) => {
    let e = roles.get(id);
    if (!e) { e = { id, label, bytes: 0, bad: false }; roles.set(id, e); }
    return e;
  };
  const seenIno = new Set();
  let entries = 0;
  let stop = "";   // "" | "entries" | "deadline" | "aborted"
  const capped = () => stop !== "";
  /* 文件身份键（hardlink 只计一次）：Stats.ino 是 Number。NTFS 的文件引用号常超过 2^53，Number 存不下精确值，
   * 同批新建的相邻文件取整后会落到同一个键，被当成硬链接并掉——Windows 实测三个新文件里两个共用一个键，
   * 目录字节数少算。ino 不是安全整数时改用 bigint stat 取精确身份；取不到就宁可不去做重（硬链接多算
   * 也好过把不同文件并掉）。POSIX 上 ino 通常远小于 2^53，键与原先逐字节相同。 */
  const fileKey = async (st, p) => {
    if (!st.ino) return "";
    if (Number.isSafeInteger(st.ino)) return (st.dev || 0) + ":" + st.ino;
    try {
      const b = p ? await F.lstat(p, { bigint: true }) : null;
      if (b && typeof b.ino === "bigint") return b.dev + ":" + b.ino;
    } catch (e) { /* 精确身份取不到：不做去重 */ }
    return "";
  };
  const addFile = async (role, st, p) => {
    const key = await fileKey(st, p);
    if (key) { if (seenIno.has(key)) return; seenIno.add(key); }   // hardlink 只计一次
    if (typeof st.size === "number" && st.size > 0) { role.bytes += st.size; out.total += st.size; }
  };
  for (const r of kept) {   // 文件根：直接计大小
    if (!r.isFile) continue;
    entries++;
    if (entries > maxEntries) { stop = "entries"; break; }
    await addFile(roleOf(r.id, r.label), { size: r.size, dev: r.dev, ino: r.ino }, r.path);
  }
  const queue = [];
  for (const r of kept) if (!r.isFile) queue.push({ path: r.path, id: r.id, label: r.label, depth: 0 });
  const scanOne = async (task) => {
    const role = roleOf(task.id, task.label);
    let dirents = null, errCode = "";
    try { dirents = await F.readdir(task.path, { withFileTypes: true }); } catch (e) { errCode = (e && e.code) || ""; }
    if (!dirents) {
      if (errCode !== "ENOENT") { role.bad = true; out.partial = true; }   // EACCES/EPERM：该子树标 partial 继续
      return;
    }
    for (const d of dirents) {
      if (capped()) return;
      if (signal && signal.aborted) { stop = "aborted"; return; }
      const name = d && typeof d.name === "string" ? d.name : "";
      if (!name || name === "." || name === "..") continue;
      const full = rcPathJoin(task.path, name);
      if (exclude && exclude.has(full)) continue;
      if (typeof d.isSymbolicLink === "function" && d.isSymbolicLink()) { entries++; continue; }   // 符号链接/Junction：不计不递归
      if (typeof d.isDirectory === "function" && d.isDirectory()) {
        entries++;
        if (task.depth + 1 > maxDepth) { role.bad = true; out.partial = true; continue; }
        if (entries > maxEntries) { stop = "entries"; return; }
        queue.push({ path: full, id: task.id, label: task.label, depth: task.depth + 1 });
        continue;
      }
      entries++;
      if (entries > maxEntries) { stop = "entries"; return; }
      let st = null;
      try { st = await F.lstat(full); } catch (e) { role.bad = true; out.partial = true; continue; }
      if (st && typeof st.isDirectory === "function" && st.isDirectory()) {
        if (task.depth + 1 > maxDepth) { role.bad = true; out.partial = true; continue; }
        queue.push({ path: full, id: task.id, label: task.label, depth: task.depth + 1 });
        continue;
      }
      await addFile(role, st || {}, full);
    }
  };
  while (queue.length && !capped()) {
    if (signal && signal.aborted) { stop = "aborted"; break; }
    if (rcClock().monoMs > deadline) { stop = "deadline"; break; }
    const batch = queue.splice(0, concurrency);   // 并发 ≤ N，异步不阻塞主线程、不递归同步调用
    await Promise.all(batch.map(scanOne));
  }
  if (capped()) out.partial = true;
  out.scanned = entries;
  out.dirs = Array.from(roles.values()).map((e) => ({ id: e.id, label: e.label, bytes: e.bytes, quality: e.bad ? "partial" : "ok" }));
  return out;
}
async function rcSampleStorageElectron(ctx) {
  const app = rcElectronApp();
  if (!app) return { state: "unavailable", unit: "bytes", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  const getPath = (name) => { try { const p = app.getPath(name); return typeof p === "string" ? p : ""; } catch (e) { return ""; } };
  let missing = false;
  const roles = [];
  const add = (id, label, p) => { if (p) roles.push({ id, label, path: p }); else missing = true; };
  add("logs", "日志 / Logs", getPath("logs"));
  add("cache", "缓存 / Cache", getPath("cache"));
  add("temp", "临时文件 / Temp", getPath("temp"));
  add("crashDumps", "崩溃转储 / Crash dumps", getPath("crashDumps"));
  const ud = getPath("userData");
  for (const name of RC_USER_SUBDIRS) {
    if (!ud) { missing = true; continue; }
    roles.push({ id: "userData-" + name, label: RC_USER_LABELS[name] || name, path: rcPathJoin(ud, name) });
  }
  const res = await rcScanDirs(roles, { fs: RC_EL.scanFs || undefined, signal: ctx.signal });   // 代际/超时中止（review m-6）
  return { state: "ok", quality: "partial", unit: "bytes", value: res.total,
    values: { scanned: res.scanned, partial: res.partial || missing },
    coverage: "whitelisted-dirs", source: "getAppMetrics+fs",
    detail: ctx.details ? { dirs: res.dirs } : undefined };
}
/* ---------- 插件范围采集器 ---------- */
async function rcSampleCpuPlugin(ctx) {
  const probe = await rcPluginProbe(ctx.now);
  if (probe.failed) return { state: "error", reason: probe.helperReason || "ps-failed" };
  if (probe.helperState === "no-helper") return { state: "unavailable", unit: "percent", reason: "no-helper", retryMs: RC_RETRY_HELPER };
  const values = { procs: probe.procs.size };
  if (probe.platform === "linux") {
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.ticks === "number") cur.set(pid, raw.ticks);
    values.procs = cur.size;
    const prev = ctx.state.base;
    ctx.state.base = { clock: ctx.now, ticks: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "percent", values };
    const dtSec = d / 1000;
    let total = 0;
    const perPid = new Map();
    for (const [pid, ticks] of cur) {
      const before = prev.ticks.get(pid);
      if (typeof before !== "number" || ticks < before) continue;   // 新子进程 / 计数回退：本拍不计
      const pct = dtSec > 0 ? (ticks - before) / RC_LINUX_CLK_TCK / dtSec * 100 : 0;
      if (pct >= 0) { perPid.set(pid, r2(pct)); total += pct; }
    }
    return { state: "ok", quality: "partial", unit: "percent", value: r2(Math.max(0, total)), values,
      coverage: "attributable-processes", source: "procfs",
      detail: ctx.details ? { list: rcPlugRows(probe, perPid) } : undefined };
  }
  if (probe.platform === "win32") {
    /* GetProcessTimes 内核+用户 100ns 已在解析时合成秒：单核百分比（÷实际间隔，不按逻辑核数归一化，
     * 与 Linux 同口径）；首拍 / 时钟回拨 / 睡眠唤醒回 loading，单 pid 计数倒退只跳过该 pid。 */
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.cpuSec === "number") cur.set(pid, raw.cpuSec);
    values.procs = cur.size;
    const prev = ctx.state.base;
    ctx.state.base = { clock: ctx.now, sec: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "percent", values };
    const dtSec = d / 1000;
    let total = 0;
    const perPid = new Map();
    for (const [pid, sec] of cur) {
      const before = prev.sec.get(pid);
      if (typeof before !== "number" || sec < before) continue;   // 新子进程 / 计数回退：本拍不计
      const pct = dtSec > 0 ? (sec - before) / dtSec * 100 : 0;
      if (pct >= 0) { perPid.set(pid, r2(pct)); total += pct; }
    }
    return { state: "ok", quality: "partial", unit: "percent", value: r2(Math.max(0, total)), values,
      coverage: "attributable-processes", source: "winapi",
      detail: ctx.details ? { list: rcPlugRows(probe, perPid) } : undefined };
  }
  let total = 0;
  for (const [, raw] of probe.procs) if (raw && typeof raw.pcpu === "number") total += Math.max(0, raw.pcpu);
  return { state: "ok", quality: "partial", unit: "percent", value: r2(total), values,
    coverage: "attributable-processes", source: "ps",
    detail: ctx.details ? { list: rcPlugRows(probe, null) } : undefined };
}
async function rcSampleMemoryPlugin(ctx) {
  const probe = await rcPluginProbe(ctx.now);
  if (probe.failed) return { state: "error", reason: probe.helperReason || "ps-failed" };
  if (probe.helperState === "no-helper") return { state: "unavailable", unit: "bytes", reason: "no-helper", retryMs: RC_RETRY_HELPER };
  let total = 0, procs = 0, priv = null;
  for (const [, raw] of probe.procs) {
    if (raw && typeof raw.rssKB === "number") { total += raw.rssKB * 1024; procs++; }   // macOS / Linux：RSS
    else if (raw && typeof raw.wsBytes === "number" && raw.wsBytes > 0) {   // Windows：工作集；PrivateUsage 汇入 values
      total += raw.wsBytes; procs++;
      priv = (priv || 0) + (raw.privBytes > 0 ? raw.privBytes : 0);
    }
  }
  const values = { procs };
  if (priv !== null) values.privateBytes = priv;   // 与 memory:electron 同形（values.privateBytes 仅 Windows）
  return { state: "ok", quality: "partial", unit: "bytes", value: total, values,
    coverage: "attributable-processes", source: probe.platform === "linux" ? "procfs" : probe.platform === "win32" ? "winapi" : "ps" };
}
async function rcSampleProcessesPlugin(ctx) {
  /* 三平台同源：中继登记 + process.kill(pid,0) 存活校验即可计数，Windows 无需助手。 */
  const kids = rcPluginKids();
  return { state: "ok", quality: "partial", unit: "count", value: kids.length,
    coverage: "attributable-processes", source: "rcRelay" };
}
async function rcSampleUptimePlugin(ctx) {
  const relay = rcRelay();
  if (typeof relay.startedAt !== "number" || !(relay.startedAt > 0)) relay.startedAt = Date.now();
  return { state: "ok", unit: "seconds", value: Math.max(0, Math.round((ctx.now.wallMs - relay.startedAt) / 1000)),
    values: { startedAt: relay.startedAt }, source: "rcRelay" };
}
/* 插件缓存目录定位（plugin-storage 同级简化：env 覆盖 → HOME/.zcode，config storageKey 细级覆盖不追） */
function rcPluginCacheDir() {
  if (typeof RC_EL.pluginCache === "string") return RC_EL.pluginCache;
  let base = "";
  try {
    const env = process.env || {};
    base = typeof env.ZCODE_STORAGE_DIR === "string" && env.ZCODE_STORAGE_DIR ? env.ZCODE_STORAGE_DIR : rcPathJoin(os.homedir(), ".zcode");
  } catch (e) { return ""; }
  return base ? rcPathJoin(base, "cli", "plugins") : "";
}
/* 宿主用量库路径：宿主（inject-main）经 opts.hostDbFile 给出与统计链同源的解析结果（resolveHostDbDir 的四层
 * 宿主会话库镜像，tests/inject-db-dir.test.cjs 锁定）时直接用——这里不 import zusage，也不再抄第四份解析。
 * 独立运行（单测 / 其它嵌入方）没有这一来源，才走内置的 env → HOME 两级镜像，语义与 zusage.resolve_db_path
 * 第 1 级一致（2026-11-30 审查：此前「按键序取先」且不认 ~/ 与相对路径）：双别名按 env 键序取后，后到的是空值
 * 就弃用整个 env 来源；只采纳 ~ 展开（~/）与绝对路径，相对路径回落 HOME 默认库。取不到返回空串（该行不列） */
function rcHostDbPath() {
  const injected = RC_EL.hostDbFile;
  if (typeof injected === "function") {
    try { const v = injected(); if (typeof v === "string" && v) return v; } catch (e) { }
  }
  const env = process.env || {};
  let picked = "";
  for (const k of Object.keys(env)) {
    if (k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB") picked = String(env[k] == null ? "" : env[k]).trim();
  }
  let home = "";
  try { home = os.homedir(); } catch (e) { home = ""; }
  if (picked) {
    let cand = "";
    if (picked.startsWith("~/")) cand = home ? rcPathJoin(home, picked.slice(2)) : "";
    else if (picked.startsWith("/") || /^[a-z]:[\\/]/i.test(picked) || picked.startsWith("\\\\")) cand = picked;
    if (cand) return cand;
  }
  return home ? rcPathJoin(home, ".zcode", "cli", "db", "db.sqlite") : "";
}
async function rcSampleStoragePlugin(ctx) {
  const here = typeof RC_EL.here === "string" && RC_EL.here ? RC_EL.here : __dirname;
  let partial = false;
  const roots = [{ id: "runtime", label: "运行目录 / Runtime", path: here }];
  const exclude = new Set();
  /* 备份/临时文件（.pre-*、.tmp-*）归 backups 角色行：先列顶层把它们抠出 runtime 扫描（父子去重生效） */
  let topNames = null;
  try { topNames = await rcFs().readdir(here, { withFileTypes: true }); } catch (e) { topNames = null; }
  if (topNames) {
    for (const d of topNames) {
      const name = d && typeof d.name === "string" ? d.name : "";
      if (/^(\.pre-|\.tmp-)/.test(name)) {
        const full = rcPathJoin(here, name);
        exclude.add(full);
        roots.push({ id: "backups", label: "备份 / Backups", path: full, noDedup: true });   // 祖先 runtime 已排除该路径
      }
    }
  } else { partial = true; }
  const cacheDir = rcPluginCacheDir();
  if (cacheDir) {
    let st = null;
    try { st = await rcFs().lstat(cacheDir); } catch (e) { st = null; }
    if (st && typeof st.isDirectory === "function" && st.isDirectory()) roots.push({ id: "pluginCache", label: "插件缓存 / Plugin cache", path: cacheDir });
    else partial = true;   // 定位到路径但目录不存在/不可读 → 跳过并标 partial
  } else { partial = true; }
  const res = await rcScanDirs(roots, { fs: RC_EL.scanFs || undefined, exclude, signal: ctx.signal });   // 代际/超时中止（review m-6）
  partial = partial || res.partial;
  const dirs = res.dirs.slice();
  /* 宿主用量库：插件只读使用、非插件所有——只 stat 三个文件大小单列 shared 行，绝不扫描、绝不读内容
   * （quota-secrets.json 等运行目录文件同样只取大小，不读内容）。 */
  const dbPath = rcHostDbPath();
  if (dbPath) {
    let dbBytes = 0, dbSeen = false, dbBad = false;
    for (const suffix of ["", "-wal", "-shm"]) {
      let st = null;
      try { st = await rcFs().stat(dbPath + suffix); } catch (e) { st = null; if (e && e.code && e.code !== "ENOENT") dbBad = true; }
      if (st && typeof st.size === "number" && st.size > 0) { dbBytes += st.size; dbSeen = true; }
    }
    dirs.push({ id: "hostDb", label: "宿主用量库 / Host usage DB", bytes: dbBytes, quality: dbBad ? "partial" : "ok", shared: true });
    if (dbSeen) res.total += dbBytes;
  }
  return { state: "ok", unit: "bytes", value: res.total, values: { scanned: res.scanned, partial }, source: "fs",
    detail: ctx.details ? { dirs } : undefined };
}
async function rcSampleNetworkPlugin(ctx) {
  const relay = rcRelay();
  const prev = ctx.state.prev;
  const cur = { tx: relay.txBytes, rx: relay.rxBytes };
  ctx.state.prev = { clock: ctx.now, tx: cur.tx, rx: cur.rx };   // 基线一律重建
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values: { rxTotal: cur.rx, txTotal: cur.tx } };
  const dtSec = d / 1000;
  const rx = cur.rx - prev.rx, tx = cur.tx - prev.tx;
  if (rx < 0 || tx < 0) return { state: "loading", unit: "bytes/s",   // 计数回退：与 rcSysRateDiff 同款，本拍回 loading 不记 0（review m-1）
    values: { rxTotal: cur.rx, txTotal: cur.tx } };
  return { state: "ok", quality: "partial", unit: "bytes/s",
    values: { rx: Math.round(rx / dtSec), tx: Math.round(tx / dtSec),
      rxTotal: cur.rx, txTotal: cur.tx },
    coverage: "owned-request-layer", source: "owned-requests" };
}
async function rcSampleDiskIoPlugin(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform === "win32") {
    /* GetProcessIoCounters 的 Read/WriteTransferCount 含文件、命名管道、网络与设备 I/O，不等于
     * 物理磁盘——如实 partial + process-io-counters 呈现（Tooltip 插件页注明口径），绝不冒充磁盘读写。
     * 计数器与 CPU 同拍共享一个探针：首拍 loading、回拨 loading、新 pid 只建基线、倒退只跳过该 pid。 */
    const probe = await rcPluginProbe(ctx.now);
    if (probe.failed) return { state: "error", reason: probe.helperReason || "helper-failed" };
    if (probe.helperState === "no-helper") return { state: "unavailable", unit: "bytes/s", reason: "no-helper", retryMs: RC_RETRY_HELPER };
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.ioRead === "number") cur.set(pid, { read: raw.ioRead, write: raw.ioWrite });
    const prev = ctx.state.prev;
    ctx.state.prev = { clock: ctx.now, io: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "bytes/s" };
    const dtSec = d / 1000;
    let read = 0, write = 0;
    for (const [pid, io] of cur) {
      const before = prev.io.get(pid);
      if (!before) continue;   // 新子进程：本拍只建基线
      read += Math.max(0, io.read - before.read);
      write += Math.max(0, io.write - before.write);
    }
    return { state: "ok", quality: "partial", unit: "bytes/s",
      values: { read: Math.round(read / dtSec), write: Math.round(write / dtSec) },
      coverage: "process-io-counters", source: "GetProcessIoCounters" };
  }
  if (platform !== "linux") return { state: "unavailable", unit: "bytes/s", reason: "no-process-io", retryMs: RC_RETRY_STABLE };
  const kids = rcPluginKids();
  const F = rcFs();
  const cur = new Map();
  for (const kid of kids) {
    let txt = null;
    try { txt = await F.readFile("/proc/" + kid.pid + "/io", "utf8"); } catch (e) { txt = null; }   // 需权限，读不到跳过
    const io = txt ? rcPlugParseIoBytes(txt) : null;
    if (io) cur.set(kid.pid, io);
  }
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, io: cur };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s" };
  const dtSec = d / 1000;
  let read = 0, write = 0;
  for (const [pid, io] of cur) {
    const before = prev.io.get(pid);
    if (!before) continue;
    read += Math.max(0, io.read - before.read);
    write += Math.max(0, io.write - before.write);
  }
  return { state: "ok", quality: "partial", unit: "bytes/s",
    values: { read: Math.round(read / dtSec), write: Math.round(write / dtSec) },
    coverage: "attributable-processes", source: "procfs-io" };
}
/* ---------- ZCode 进程树的进程级网络 / 磁盘 I/O / GPU。
 * 三者都是「每进程累计计数器 → 逐 pid 差分 → 对树成员求和」；首拍只有基线回 loading，时钟回拨 / 睡眠唤醒回 loading，
 * 某 pid 计数倒退只跳过该 pid。取不到按平台如实 unavailable，不填 0。 ---------- */
async function rcSampleNetworkElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin") return { state: "unavailable", unit: "bytes/s", reason: "no-process-traffic", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "bytes/s", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  /* 单次调用固定约 5 秒出结果；常驻流式模式要 145% CPU，禁止。每次新起一个进程只取第一个样本。 */
  const res = await rcElRun("nettop", RC_NETTOP_ARGS, 8000);
  if (res.error) return { state: "error", reason: "nettop-failed" };
  const parsed = rcParseNettop(res.stdout);
  if (parsed === null) return { state: "error", reason: "parse-failed" };
  const cur = new Map();
  for (const [pid, r] of parsed) if (snap.tree.has(pid)) cur.set(pid, r);
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows: cur };
  let rxTotal = 0, txTotal = 0;
  for (const r of cur.values()) { rxTotal += r.rx; txTotal += r.tx; }
  const values = { rx: null, tx: null, rxTotal, txTotal, procs: cur.size };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values };
  const diff = rcPidCountersDiff(prev.rows, cur, ["rx", "tx"]);
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   // 有套接字的进程全是新出现的：没有任何基线，不拿 0 冒充「没流量」
  const dtSec = d / 1000;
  values.rx = Math.round(diff.sum.rx / dtSec);
  values.tx = Math.round(diff.sum.tx / dtSec);
  return { state: "ok", quality: "partial", unit: "bytes/s", values, coverage: "process-tree-nettop", source: "nettop" };
}
async function rcSampleDiskIoElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin" && platform !== "linux") return { state: "unavailable", unit: "bytes/s", reason: "no-process-io", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "bytes/s", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  const cur = new Map();
  let source = "procfs-io";
  if (platform === "darwin") {
    source = "proc_pid_rusage";
    /* 2026-11-30 起常驻助手优先：rcRusageRead 内部在 worker 缺席的
     * 退避窗回退本拍单次冷启动（下一行注释保留单次模式的错误分类契约）。 */
    const res = await rcRusageRead(Array.from(snap.tree).join(","));
    if (res.error) {
      const code = res.error && res.error.code;
      if (code === "ENOENT" || code === 3 || code === "3") return { state: "unavailable", unit: "bytes/s", reason: "no-helper", retryMs: RC_RETRY_HELPER };   // 起不来解释器 / 没有 libproc：不是瞬时错误
      if (code === 4 || code === "4") return { state: "unavailable", unit: "bytes/s", reason: "helper-mismatch", retryMs: RC_RETRY_HELPER };   // 结构体大小对不上 / 内核越界写：这台系统上不能用，停用而不是读坏值
      return { state: "error", reason: "helper-failed" };
    }
    for (const [pid, r] of rcParseRusage(res.stdout)) cur.set(pid, r);
  } else {
    const F = rcFs();
    for (const pid of snap.tree) {
      let txt = null;
      try { txt = await F.readFile("/proc/" + pid + "/io", "utf8"); } catch (e) { txt = null; }   // 需权限，读不到跳过
      const io = txt ? rcPlugParseIoBytes(txt) : null;
      if (io) cur.set(pid, io);
    }
  }
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows: cur };
  const values = { read: null, write: null, procs: cur.size };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values };
  const diff = rcPidCountersDiff(prev.rows, cur, ["read", "write"]);
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   // 被统计到的进程全是新出现的：没有任何基线
  const dtSec = d / 1000;
  values.read = Math.round(diff.sum.read / dtSec);
  values.write = Math.round(diff.sum.write / dtSec);
  return { state: "ok", quality: "partial", unit: "bytes/s", values, coverage: "process-tree", source };
}
async function rcSampleGpuElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin") return { state: "unavailable", unit: "percent", reason: "no-attribution", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "percent", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  /* 每进程 GPU 上下文是一条命令（IOAccelerator 加深度也拿不到 AppUsage）；设备级利用率与 gpu:system 同拍共用同一次读数
   * （rcGpuDevUtilRead，03 分片）——各读一次会得到两个相差很大的瞬时值，同一拍里「系统 40%、应用按 0 算」 */
  const res = await rcElRun("ioreg", ["-r", "-w", "0", "-c", "AGXDeviceUserClient"], 4000);
  if (res.error) return { state: "error", reason: "ioreg-failed" };
  const perPid = rcParseGpuUsage(res.stdout);
  if (perPid === null) return { state: "unavailable", reason: "no-gpu", retryMs: RC_SYS_RETRY_MS };
  const dev = await rcGpuDevUtilRead(ctx, () => rcElRun("ioreg", RC_GPU_DEV_ARGS, 4000));
  let deviceUtil = null;
  if (!dev.error) {
    const devices = rcParseIoregIoaccelerator(dev.stdout);
    for (const d of devices || []) if (d.util !== null && (deviceUtil === null || d.util > deviceUtil)) deviceUtil = d.util;
  }
  let treeGpu = 0, allGpu = 0, procs = 0;
  for (const [pid, ns] of perPid) { allGpu += ns; if (snap.tree.has(pid)) { treeGpu += ns; procs++; } }
  const rows = new Map();
  for (const [pid, ns] of perPid) rows.set(pid, { ns });
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows };
  const values = { treeGpuMs: r1(treeGpu / 1e6), allGpuMs: r1(allGpu / 1e6), deviceUtil, procs };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "percent", values };
  /* 逐 pid 差分（与进程级网络 / 磁盘 I/O 同一原语）：只结算前后两拍都在的进程；上下文重建（计数倒退）的进程只跳过它自己，
   * 退出的进程自然出表——都不整拍重置（总和相减会把「某个上下文退出」误判成计数回退）。 */
  const diff = rcPidCountersDiff(prev.rows, rows, ["ns"]);
  if (!diff.deltas.size) return { state: "loading", unit: "percent", values };   // 没有任何进程有基线：不拿 0 冒充「设备空闲」
  const dAll = diff.sum.ns;
  let dTree = 0;
  for (const [pid, x] of diff.deltas) if (snap.tree.has(pid)) dTree += x.ns;
  if (dAll === 0) return { state: "ok", quality: "partial", unit: "percent", value: 0, values, coverage: "gpu-time-share", source: "ioreg-userclient" };   // 设备空闲 / 没有归属到用户态上下文的占用
  if (deviceUtil === null) return { state: "error", reason: "ioreg-failed", values };
  return { state: "ok", quality: "partial", unit: "percent", value: r1(Math.min(100, Math.max(0, dTree / dAll * deviceUtil))), values,
    coverage: "gpu-time-share", source: "ioreg-userclient" };
}
/* ---------- 采集器登记（顶层只登记与声明，无其它副作用） ---------- */
rcRegisterCollectors([
  { key: "cpu:electron", group: "sys", timeoutMs: 4000, run: rcSampleCpuElectron },
  { key: "memory:electron", group: "sys", timeoutMs: 4000, run: rcSampleMemoryElectron },
  { key: "processes:electron", group: "sys", timeoutMs: 4000, run: rcSampleProcessesElectron },
  { key: "uptime:electron", group: "sys", timeoutMs: 4000, run: rcSampleUptimeElectron },
  { key: "cpu:plugin", group: "sys", timeoutMs: 4000, run: rcSampleCpuPlugin },
  { key: "memory:plugin", group: "sys", timeoutMs: 4000, run: rcSampleMemoryPlugin },
  { key: "processes:plugin", group: "sys", timeoutMs: 4000, run: rcSampleProcessesPlugin },
  { key: "uptime:plugin", group: "sys", timeoutMs: 4000, run: rcSampleUptimePlugin },
  { key: "storage:electron", group: "dirs", timeoutMs: 20000, run: rcSampleStorageElectron },
  { key: "storage:plugin", group: "dirs", timeoutMs: 20000, run: rcSampleStoragePlugin },
  { key: "network:plugin", group: "net", timeoutMs: 4000, run: rcSampleNetworkPlugin },
  { key: "diskIo:plugin", group: "io", timeoutMs: 4000, run: rcSampleDiskIoPlugin },
  /* ZCode 进程树的进程级指标：网络单次 nettop 约 5 秒，独立组 + 9 秒超时 */
  { key: "network:electron", group: "pnet", timeoutMs: 9000, run: rcSampleNetworkElectron },
  { key: "diskIo:electron", group: "io", timeoutMs: 6000, run: rcSampleDiskIoElectron },
  { key: "gpu:electron", group: "gpu", timeoutMs: 5000, run: rcSampleGpuElectron },
]);
/* 顶层唯一副作用：插件启动时刻（热换存活，模块重载不重置）与采集器/注入缝挂到跨热换中继上
 * （00 分片的 rcRelay 不感知本分片；单测经 globalThis.__zusageResmon.electron 注入替身）。
 * 热换时先把上一代 RC_EL 的常驻磁盘 I/O 助手关掉（关 stdin + SIGTERM），再换新代——旧模块的
 * 定时器/子进程不得越过代际存活（规则 21）。 */
(function () {
  const relay = rcRelay();
  try { if (relay.electron && typeof relay.electron.rusageRelease === "function") relay.electron.rusageRelease(); } catch (e) { }
  if (typeof relay.startedAt !== "number" || !(relay.startedAt > 0)) relay.startedAt = Date.now();
  RC_EL.collectors = RC_COLLECTORS;
  RC_EL.ev = RC_EV;   // 直方图状态供测试观测（启停由 05 分片调度器驱动，review M-1）
  RC_EL.rusageRelease = rcRusageRelease;   // 下一代热换 / 主控巡检用它收回本代助手
  relay.electron = RC_EL;
})();
