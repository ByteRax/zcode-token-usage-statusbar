/* src/sysmon/03-sysmon-system.cjs —— 系统范围采集器：网络 / 磁盘 I/O / GPU / 温度 / 电池 / 进程数 / 运行时长（由 scripts/build_sysmon.py 拼接进根 sysmon-client.cjs） */
/* macOS 分支按真机实测口径（规格见 specs/resource-metrics.md）：
 * netstat -ibn 只取 <Link#N> 行且仅 ^en\d+$（lo/utun/awdl/llw/bridge/ap/anpi/nan 不进主值）、
 * ioreg IOBlockStorageDriver 排除磁盘镜像实例、IOAccelerator 逐设备分列不相加、AppleSmartBattery 的
 * 65535 是「未知/不适用」哨兵、ps -axo pid= 只计数。Windows 分支 2026-11-30 于 Windows 11 实机核验：
 * CIM 网络字节计数只有 *Persec 字段名（详见 RC_WIN_CIM 注释）、GPU 用 Formatted 类、电池 71582788 是
 * 实测未知哨兵、管道输出须首句钉 UTF-8（中文 Windows cp936 否则乱码）；Linux 分支为设计口径。
 * 命令一律 execFile 参数数组（复用 runCmd：超时 + 1MB maxBuffer）；差分过 rcDelta
 * 三道门、计数器回退按源粒度重置；不输出完整路径 / URL / 用户内容，系统进程只计数不列明细。 */
/* 命令与文件访问统一经 rcSysIo()：生产走 RC_SYS_CMD（runCmd / fs.promises）；单测以
 * mod._internals.rcSysCmd = { run, readText, listDir, platform? } 运行时覆盖（platform 字段仅供
 * 单测强制分支）。模块顶层除登记采集器外无副作用，不在顶层执行任何命令。 */
var RC_SYS_CMD = {
  run: runCmd,
  readText: function (p) { return fsp.readFile(p, "utf8"); },
  listDir: function (p) { return fsp.readdir(p); },
};
function rcSysIo() {
  try {
    const I = typeof module !== "undefined" && module.exports && module.exports._internals;
    if (I && I.rcSysCmd && typeof I.rcSysCmd === "object") return I.rcSysCmd;   // 单测注入缝（运行时读取，兼容 05 分片后于本分片导出）
  } catch (e) { }
  return RC_SYS_CMD;
}
const RC_SYS_RETRY_MS = 600000;   // 稳定结论（无传感器 / 无电池 / CIM 类不存在）的延长重探间隔
/* Windows CIM 慢车道：查询串是常量（不拼任何用户输入），只走英文类名的 CIM（Get-Counter 路径随系统
 * 语言变化，禁用）。类不存在（CIM 报 not found / InvalidClass）→ unavailable + retryMs；其余失败 →
 * error（调度器按连续失败指数退避）。 */
const RC_WIN_CIM = {
  /* 字段名以真实 CIM 类为准（2026-11-30 Windows 11 实测）：Tcpip_NetworkInterface 只有 *Persec 后缀的
   * 原始累计字节计数（BytesReceived/BytesSent 不存在，取到 $null 会经 Number("") 变假 0）；
   * PerfDisk_PhysicalDisk 同理是 DiskReadBytesPersec/DiskWriteBytesPersec。GPU 用 Formatted 类：
   * Raw 类的 UtilizationPercentage 是原始累计（实测 2.7e9 ≫ 100），Formatted 才是 0–100 的当拍百分比。 */
  network: "Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch '^Loopback|^isatap|^TAP|^vEthernet' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.BytesReceivedPersec, $_.BytesSentPersec }",
  diskIo: "Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne '_Total' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.DiskReadBytesPersec, $_.DiskWriteBytesPersec }",
  gpu: "Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -match 'engtype_3D' } | ForEach-Object { \"{0}|{1}\" -f $_.Name, $_.UtilizationPercentage }",
  battery: "Get-CimInstance Win32_Battery | ForEach-Object { \"{0}|{1}|{2}\" -f $_.EstimatedChargeRemaining, $_.BatteryStatus, $_.EstimatedRunTime }",
  os: "Get-CimInstance Win32_OperatingSystem | ForEach-Object { \"{0}\" -f $_.NumberOfProcesses }",
};
function rcRunCimWin(io, query) {
  /* 首句钉 UTF-8 输出：中文 Windows（cp936）管道默认按 OEM 代码页编码，网卡名等非 ASCII 文本
   * 到 Node 侧按 UTF-8 解码即乱码（实测 "以太网" → 替换符）；数字字段不受影响，但明细名可读。 */
  return io.run("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + query], 5000);
}
function rcCimFailure(res) {
  if (res && !res.error && !String(res.stderr || "").trim()) return null;   // 成功（含空结果 = 无实例，如无电池）
  const err = String((res && res.stderr) || "");
  if (/not found|InvalidClass|InvalidNamespace|InvalidOperation/i.test(err)) return { state: "unavailable", reason: "cim-unavailable", retryMs: RC_SYS_RETRY_MS };
  return { state: "error", reason: "cim-failed" };
}
function rcParseCimRows(txt, cols) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const parts = line.replace(/\r$/, "").split("|");
    if (parts.length < cols) continue;
    out.push(parts);
  }
  return out;
}

/* ---------- 差分基线（网络 / 磁盘 I/O 共用）：三道门 + 源粒度计数器回退。基线存 ctx.state.prev，
 * 门失败或无基线 → 存新基线回 loading（不填 0、不出负速率）；单源计数器回退只重置该源（本拍该源
 * 速率为 null），其余源照常结算。速率 = Δ字节 ÷ Δ单调毫秒 × 1000。 */
function rcSysRateDiff(ctx, items, keyA, keyB) {
  const cur = { clock: ctx.now, src: {} };
  for (const it of items) cur.src[it.id] = [it[keyA], it[keyB]];
  const prev = ctx.state.prev;
  ctx.state.prev = cur;
  if (!prev) return { loading: true };
  const mono = rcDelta(prev.clock, ctx.now, ctx.intervalMs);
  if (mono === null) return { loading: true };   // 时钟回拨 / 睡眠唤醒：基线已重建
  const sec = mono / 1000;
  let a = 0, b = 0;
  const rows = [];
  for (const it of items) {
    const p = prev.src[it.id];
    let da = null, db = null;
    if (p) {
      const x = it[keyA] - p[0], y = it[keyB] - p[1];
      if (x >= 0 && y >= 0) { da = Math.round(x / sec); db = Math.round(y / sec); a += da; b += db; }   // 回退：仅重置该源
    }
    rows.push({ row: it, da, db });
  }
  return { loading: false, a, b, rows };
}

/* ---------- network:system（组 net）。macOS netstat -ibn：行格式 Name Mtu Network Address Ipkts
 * Ierrs Ibytes Opkts Oerrs Obytes Coll，MAC 地址列可有可无 → 取行尾 7 个数字列；同接口每地址族
 * 重复一行，只取 <Link#N> 行并去重。Linux /proc/net/dev 单文件原子快照优先于逐接口 sysfs。 */
function rcParseNetstatIbn(txt) {
  const out = [], seen = new Set();
  for (const line of String(txt || "").split("\n")) {
    const m = line.match(/^(\S+)\s+\d+\s+<Link#\d+>/);
    if (!m) continue;
    const id = m[1];
    if (!/^en\d+$/.test(id) || seen.has(id)) continue;   // 物理接口聚合口径：只统计 en*（lo0/utun*/bridge*/awdl0 等不进主值）
    const t = line.slice(m[0].length).match(/\d+/g);
    if (!t || t.length < 7) continue;   // 尾 7 列 = Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
    seen.add(id);
    out.push({ id, rxTotal: Number(t[t.length - 5]), txTotal: Number(t[t.length - 2]) });
  }
  return out;
}
const RC_NET_DEV_EXCLUDE = /^(lo|veth.*|docker0|br-.*|virbr.*|tun.*|tap.*|wg.*|zt.*|vmnet.*|can.*)$/;
function rcParseProcNetDev(txt) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const id = line.slice(0, i).trim();
    if (RC_NET_DEV_EXCLUDE.test(id)) continue;
    const t = line.slice(i + 1).trim().split(/\s+/);
    if (t.length < 16) continue;   // rx_bytes=[0]、tx_bytes=[8]
    const rx = Number(t[0]), tx = Number(t[8]);
    if (!isFinite(rx) || !isFinite(tx) || rx < 0 || tx < 0) continue;
    out.push({ id, rxTotal: rx, txTotal: tx });
  }
  return out;
}
function rcParseCimNetwork(txt) {
  const out = [];
  for (const row of rcParseCimRows(txt, 3)) {
    if (/^(Loopback|isatap|TAP|vEthernet)/i.test(row[0])) continue;
    const rx = Number(row[1]), tx = Number(row[2]);
    if (!isFinite(rx) || !isFinite(tx) || rx < 0 || tx < 0) continue;
    out.push({ id: row[0].slice(0, 40), rxTotal: rx, txTotal: tx });
  }
  return out;
}
async function rcSampleNetworkSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let ifaces = null, source = "netstat-ibn";
  if (plat === "darwin") {
    const res = await io.run("netstat", ["-ibn"], 4000);
    if (res.error) return { state: "error", reason: "netstat-failed" };
    ifaces = rcParseNetstatIbn(res.stdout);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-net-dev";
    let out = "";
    try { out = await io.readText("/proc/net/dev"); } catch (e) { return { state: "error", reason: "read-failed" }; }
    ifaces = rcParseProcNetDev(out);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-network";
    const res = await rcRunCimWin(io, RC_WIN_CIM.network);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    ifaces = rcParseCimNetwork(res.stdout);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  }
  ifaces = ifaces.slice(0, 16);   // 明细有界（接口 ≤ 16）
  const diff = rcSysRateDiff(ctx, ifaces, "rxTotal", "txTotal");
  const out = {
    state: diff.loading ? "loading" : "ok", quality: "measured", unit: "bytes/s", source,
    coverage: "physical-interfaces",
    values: {
      rx: diff.loading ? null : diff.a, tx: diff.loading ? null : diff.b,
      rxTotal: ifaces.reduce((s, x) => s + x.rxTotal, 0), txTotal: ifaces.reduce((s, x) => s + x.txTotal, 0),
    },
  };
  if (ctx.details) {
    out.detail = { ifaces: diff.loading
      ? ifaces.map((x) => ({ id: x.id, rx: null, tx: null, rxTotal: x.rxTotal, txTotal: x.txTotal }))
      : diff.rows.map((r) => ({ id: r.row.id, rx: r.da, tx: r.db, rxTotal: r.row.rxTotal, txTotal: r.row.txTotal })) };
  }
  return out;
}

/* ---------- diskIo:system（组 io）。macOS ioreg IOBlockStorageDriver：Statistics 的
 * "Bytes (Read)"/"Bytes (Write)" 是 64 位累计字节；实例块内第一个 <class IOMedia> 子节点名用于排除
 * 磁盘镜像（Apple Disk Image / Apple UDIF），APFS 合成卷不是该类实例、天然无双重计数。
 * Linux /proc/diskstats 只聚合顶层设备（扇区 ×512，绝大多数设备如此）。 */
function rcParseIoregBlockStorage(txt) {
  const text = String(txt || "");
  const re = /^[\s|+]*\+-o IOBlockStorageDriver.*$/gm;
  const starts = [];
  let m;
  while ((m = re.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return [];
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined);
    const rd = chunk.match(/"Bytes \(Read\)"=(-?\d+)/), wr = chunk.match(/"Bytes \(Write\)"=(-?\d+)/);
    if (!rd || !wr) continue;
    const media = chunk.match(/\+-o\s+(.+?)\s+<class IOMedia/);   // 块内首个 IOMedia 子节点 = 整盘介质名
    const name = media ? media[1] : "unknown";
    if (/^Apple Disk Image Media|^Apple UDIF/.test(name)) continue;   // 镜像实例不入主值
    out.push({ id: name.slice(0, 40), readTotal: Number(rd[1]), writeTotal: Number(wr[1]) });
  }
  return out;
}
const RC_DISKSTATS_DEV = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;   // 顶层设备；分区 pN、loop*/ram*/dm-*/zram/md 均不匹配
function rcParseProcDiskstats(txt) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length < 10 || !RC_DISKSTATS_DEV.test(t[2])) continue;
    const rs = Number(t[5]), ws = Number(t[9]);   // [5]=读扇区、[9]=写扇区
    if (!isFinite(rs) || !isFinite(ws) || rs < 0 || ws < 0) continue;
    out.push({ id: t[2], readTotal: rs * 512, writeTotal: ws * 512 });
  }
  return out;
}
function rcParseCimPhysicalDisk(txt) {
  const out = [];
  for (const row of rcParseCimRows(txt, 3)) {
    if (row[0] === "_Total") continue;   // 聚合实例与每物理盘并存，求和只取物理盘
    const rd = Number(row[1]), wr = Number(row[2]);
    if (!isFinite(rd) || !isFinite(wr) || rd < 0 || wr < 0) continue;
    out.push({ id: row[0].slice(0, 40), readTotal: rd, writeTotal: wr });
  }
  return out;
}
async function rcSampleDiskIoSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let devices = null, source = "ioreg-blockstorage";
  if (plat === "darwin") {
    const res = await io.run("ioreg", ["-r", "-c", "IOBlockStorageDriver", "-w", "0"], 4000);
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    devices = rcParseIoregBlockStorage(res.stdout);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-diskstats";
    let out = "";
    try { out = await io.readText("/proc/diskstats"); } catch (e) { return { state: "error", reason: "read-failed" }; }
    devices = rcParseProcDiskstats(out);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-physicaldisk";
    const res = await rcRunCimWin(io, RC_WIN_CIM.diskIo);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    devices = rcParseCimPhysicalDisk(res.stdout);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  }
  devices = devices.slice(0, 16);   // 设备 ≤ 16
  const diff = rcSysRateDiff(ctx, devices, "readTotal", "writeTotal");
  const out = {
    state: diff.loading ? "loading" : "ok", quality: "measured", unit: "bytes/s", source,
    values: {
      read: diff.loading ? null : diff.a, write: diff.loading ? null : diff.b,
      readTotal: devices.reduce((s, d) => s + d.readTotal, 0), writeTotal: devices.reduce((s, d) => s + d.writeTotal, 0),
    },
  };
  if (ctx.details) out.detail = { devices: devices.map((d) => ({ id: d.id, readTotal: d.readTotal, writeTotal: d.writeTotal })) };
  return out;
}

/* ---------- gpu:system（组 gpu）。macOS ioreg IOAccelerator（-d 1 只取实例自身）：PerformanceStatistics
 * 里 "Device Utilization %"（键名含括号需转义）与 "In use system memory (driver)"（统一内存下空闲为
 * 0，无独立 VRAM）。逐设备分列不相加；质量 partial（空闲机未在负载下验证数值正确性）。
 * Windows GPUEngine 用 Formatted 类的当拍 UtilizationPercentage（Raw 类是原始累计，实测 2.7e9 ≫ 100，
 * 2026-11-30 实机核验）；多引擎/多进程求和会双计 → 取 engtype_3D 实例最大值，partial 兜底。 */
function rcParseIoregIoaccelerator(txt) {
  const text = String(txt || "");
  const re = /^[\s|+]*\+-o (\S+)\s+<class \S+/gm;
  const starts = [];
  let m;
  while ((m = re.exec(text)) !== null) starts.push({ idx: m.index, name: m[1] });
  if (!starts.length) return null;
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i].idx, i + 1 < starts.length ? starts[i + 1].idx : undefined);
    const u = chunk.match(/"Device Utilization %"=(-?\d+)/);
    if (!u) continue;
    let util = Number(u[1]);
    if (!isFinite(util)) continue;
    util = Math.min(100, Math.max(0, util));
    const mm = chunk.match(/"In use system memory \(driver\)"=(-?\d+)/);
    const name = starts[i].name.slice(0, 40);
    out.push({ id: name, model: name, util, memUsed: mm ? Number(mm[1]) : null, memTotal: null });
  }
  return out;
}
async function rcGpuDevicesLinux(io) {
  let cards;
  try { cards = (await io.listDir("/sys/class/drm")).filter((c) => /^card\d+$/.test(c)).sort(); } catch (e) { return null; }
  if (!cards.length) return null;
  const pick = cards.indexOf("card0") >= 0 ? ["card0"] : cards;   // cardN>0 是同卡渲染节点：跳过防双计
  const out = [];
  for (const c of pick) {
    const base = "/sys/class/drm/" + c + "/device/";
    let busy = NaN, memUsed = NaN, memTotal = NaN;
    try { busy = parseInt(await io.readText(base + "gpu_busy_percent"), 10); } catch (e) { }   // AMD 原生；Intel/NVIDIA 无标准 sysfs
    if (!isFinite(busy)) continue;
    try { memUsed = parseInt(await io.readText(base + "mem_info_vram_used"), 10); } catch (e) { }
    try { memTotal = parseInt(await io.readText(base + "mem_info_vram_total"), 10); } catch (e) { }
    out.push({ id: c, model: "drm", util: Math.min(100, Math.max(0, busy)), memUsed: isFinite(memUsed) ? memUsed : null, memTotal: isFinite(memTotal) ? memTotal : null });
  }
  return out;
}
/* 设备级 GPU 利用率的同拍共享（gpu 组：gpu:system 与 gpu:electron 同拍并发启动）。这个读数是瞬时采样、噪声很大——
 * 2026-11-30 真机七拍里有三拍是「同一拍 20ms 内一次 0、一次 30~40」，两个范围各自读一次时 Tooltip 自相矛盾。
 * 同一拍只读一次：键 = 调度器给 ctx 的拍号（不用时间窗：测试里相邻两拍只隔几十毫秒，会互相复用），在途共享；
 * runner 缺省走 rcSysIo().run，04 分片传自己的命令出口（单测替身）。拿不到拍号就各自读。 */
const RC_GPU_DEV_ARGS = ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"];
let rcGpuDevTick = null;   // { id, promise }
function rcGpuDevUtilRead(ctx, runner) {
  const run = () => Promise.resolve()
    .then(() => (runner ? runner() : rcSysIo().run("ioreg", RC_GPU_DEV_ARGS, 4000)))
    .catch((e) => ({ error: e, stdout: "", stderr: "" }));
  const id = ctx && ctx.tick;
  if (id === undefined || id === null) return run();
  if (rcGpuDevTick && rcGpuDevTick.id === id && rcGpuDevTick.promise) return rcGpuDevTick.promise;
  rcGpuDevTick = { id, promise: run() };
  return rcGpuDevTick.promise;
}
async function rcSampleGpuSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let devices = null, source = "ioreg-ioaccelerator";
  if (plat === "darwin") {
    const res = await rcGpuDevUtilRead(ctx);   // 与 gpu:electron 同拍共用同一次读数
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    devices = rcParseIoregIoaccelerator(res.stdout);
    if (devices === null) return { state: "unavailable", reason: "no-gpu", retryMs: RC_SYS_RETRY_MS };
    if (!devices.length) return { state: "error", reason: "parse-failed" };   // 有实例但无利用率键：输出变形
  } else if (plat === "linux") {
    source = "sysfs-drm";
    devices = await rcGpuDevicesLinux(io);
    if (devices === null || !devices.length) return { state: "unavailable", reason: "no-gpu-sysfs", retryMs: RC_SYS_RETRY_MS };
  } else {
    source = "cim-gpu-engine";
    const res = await rcRunCimWin(io, RC_WIN_CIM.gpu);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    let util = null;   // 多引擎/多进程求和会双计 → 取 engtype_3D 实例当拍百分比最大者（Formatted 类 0–100，2026-11-30 实机核验）
    for (const row of rcParseCimRows(res.stdout, 2)) {
      if (row[0].indexOf("engtype_3D") < 0) continue;   // 仅 3D 引擎实例（查询与解析双保险）
      const v = Number(row[1]);
      if (isFinite(v) && v >= 0 && (util === null || v > util)) util = v;
    }
    if (util === null) return { state: "error", reason: "parse-failed" };
    devices = [{ id: "engtype_3D", model: "engtype_3D", util, memUsed: null, memTotal: null }];
  }
  devices = devices.slice(0, 16);
  let top = null;
  for (const d of devices) if (d.util !== null && (top === null || d.util > top)) top = d.util;
  if (top === null) return { state: "error", reason: "parse-failed" };
  const out = { state: "ok", quality: "partial", unit: "percent", value: top, values: { devices }, coverage: "device-utilization", source };
  if (ctx.details) out.detail = { devices };
  return out;
}

/* ---------- temperature:system（组 temp）。Linux hwmon 原样：milli-℃ ÷1000，优先 coretemp/
 * k10temp/zenpower 的 Tctl/Tdie/Package。其它平台经可选组件 Fastfetch 采集 CPU/GPU 温度
 * （specs/fastfetch-sensor-enhancement.md §10）：进程执行、凭据与单飞全部归 fastfetch-manager.cjs
 * （A05），本分片只做纯解析（rcFastfetchParse，导出进 _internals 供 manager 的 test() 复用）与
 * 样本构造；无 facade / 无运行时一律纯内存返回（不扫磁盘、不 spawn）。 */
async function rcHwmonSensors(io) {
  let dirs;
  try { dirs = (await io.listDir("/sys/class/hwmon")).filter((d) => /^hwmon\d+$/.test(d)).sort(); } catch (e) { return []; }
  const out = [];
  for (const dir of dirs) {
    const base = "/sys/class/hwmon/" + dir + "/";
    let chip = "";
    try { chip = String(await io.readText(base + "name")).trim(); } catch (e) { continue; }
    let files;
    try { files = await io.listDir("/sys/class/hwmon/" + dir); } catch (e) { continue; }
    const cpu = chip === "coretemp" || chip === "k10temp" || chip === "zenpower";
    for (const f of files.filter((x) => /^temp\d+_input$/.test(x)).sort()) {
      let raw = "";
      try { raw = String(await io.readText(base + f)).trim(); } catch (e) { continue; }
      const c = Number(raw) / 1000;   // milli-℃
      if (!isFinite(c)) continue;
      const n = f.match(/^temp(\d+)_input$/)[1];
      let label = "";
      try { label = String(await io.readText(base + "temp" + n + "_label")).trim(); } catch (e) { }
      out.push({
        name: (label || chip + " temp" + n).slice(0, 40), c: r1(c),
        cpu: cpu && (!label || /Tctl|Tdie|Package/i.test(label)) ? true : undefined,
      });
      if (out.length >= 16) return out;   // 传感器 ≤ 16
    }
  }
  return out;
}
/* ---------- Fastfetch 解析层（specs/fastfetch-sensor-enhancement.md §10，冻结签名）。 ---------- */
const RC_FF_PROBE_TIMEOUT_MS = 3000;   // 严格小于 temp 组外层 4000ms：预留 ≥1s 终止与收尾余量（规格 §8）

/* facade 解析：单测注入缝（_internals.rcFastfetchFacade，默认 undefined）→ 实例选项（runOne 经
 * ctx.fastfetch 传入，inject-main 以动态 getter 提供，热换后经 invalidateGroup 触发新采样）→ null。
 * 本模块绝不 require("./fastfetch-manager.cjs")。 */
function rcFfUnwrap(v) {
  if (typeof v === "function") {
    try { v = v(); } catch (e) { return null; }
  }
  return v && typeof v === "object" ? v : null;
}
function rcFfFacadeOf(ctx) {
  try {
    const I = typeof module !== "undefined" && module.exports && module.exports._internals;
    if (I && I.rcFastfetchFacade !== undefined && I.rcFastfetchFacade !== null) {
      const f = rcFfUnwrap(I.rcFastfetchFacade);
      if (f) return f;
    }
  } catch (e) { }
  return rcFfUnwrap(ctx && ctx.fastfetch);
}

/* 名称清洗：剥控制字符（\x00-\x1f 与 \x7f）、合并空白、截 40 字；HTML 转义归渲染端 zuRcEsc，解析层不做 */
function rcFfCleanName(raw) {
  return String(raw === undefined || raw === null ? "" : raw)
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/* 温度严格门：仅接受有限数字且开区间 (-50, 150)；绝不 Number()/parseFloat()，显式数值 0 是有效读数 */
function rcFfValidTemp(v) {
  return typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150;
}
function rcFfR1(n) {
  const v = r1(n);
  return v === 0 ? 0 : v;   // 避免 -0.01 经 r1 产出 -0
}

/* Fastfetch --format json 输出 → ParsedTemps：
 * {ok, cpu:number|null, gpus:[{name,c}], reason:null|"parse-failed"|"empty", sensorState:"available"|"partial"|"unavailable"|"error"}。
 * 根必须为数组；上游配置错误时把根替换为 {"error":…} 单对象且退出码仍 0（A01 §2a 实测）→ parse-failed。
 * 模块 type 大小写不敏感；带 error 或 result 类型不符（CPU 非对象、GPU 非数组）的模块跳过、不牵连另一模块。
 * GPU 剔除 temperature 无效的条目（含 Rosetta 幽灵条目），按 (index 有限否则 Infinity, 归一化名, 原始位置)
 * 稳定排序，同名第 2 个起加 " #2"（总长仍 ≤40）；绝不输出 deviceId。platform 入参属冻结签名（当前各平台规则一致）。 */
function rcFastfetchParse(stdout, platform) {
  const fail = () => ({ ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" });
  if (typeof stdout !== "string") return fail();
  let root;
  try { root = JSON.parse(stdout); } catch (e) { return fail(); }
  if (!Array.isArray(root)) return fail();
  let cpu = null;
  const gpus = [];
  for (const entry of root) {
    if (!entry || typeof entry !== "object") continue;
    const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
    if (type !== "cpu" && type !== "gpu") continue;
    if (entry.error !== undefined && entry.error !== null) continue;   // 模块级 error：跳过该模块
    const r = entry.result;
    if (type === "cpu") {
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;   // result 类型不符：跳过
      if (cpu === null && rcFfValidTemp(r.temperature)) cpu = rcFfR1(r.temperature);
    } else {
      if (!Array.isArray(r)) continue;
      for (const g of r) {
        if (!g || typeof g !== "object" || !rcFfValidTemp(g.temperature)) continue;   // 无读数条目（含幽灵）剔除
        if (gpus.length >= 64) break;   // 解析层防御上界（异常超大输出）；样本层恒再裁 ≤16
        gpus.push({
          name: rcFfCleanName(typeof g.name === "string" ? g.name : "") || "GPU",
          c: rcFfR1(g.temperature),
          index: typeof g.index === "number" && Number.isFinite(g.index) ? g.index : Infinity,
          pos: gpus.length,
        });
      }
    }
  }
  gpus.sort((a, b) => {
    if (a.index !== b.index) return a.index < b.index ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.pos - b.pos;
  });
  const seen = {};
  const out = [];
  for (const g of gpus) {
    const nth = seen[g.name] || 0;
    seen[g.name] = nth + 1;
    const suffix = nth ? " #" + (nth + 1) : "";
    const name = suffix ? (g.name.slice(0, 40 - suffix.length).replace(/\s+$/, "") + suffix) : g.name;
    out.push({ name, c: g.c });
    if (out.length >= 16) break;   // 传感器 ≤ 16（与 hwmon 一致）
  }
  return {
    ok: true,
    cpu,
    gpus: out,
    reason: cpu === null && !out.length ? "empty" : null,
    sensorState: cpu !== null ? (out.length ? "available" : "partial") : (out.length ? "partial" : "unavailable"),
  };
}

function rcFfUnavailable(reason) {
  return { state: "unavailable", reason, unit: "celsius", source: "none", retryMs: RC_SYS_RETRY_MS };
}
function rcFfError(reason) {
  return { state: "error", reason, unit: "celsius", source: "fastfetch" };
}

/* 非 Linux 温度采集（specs §10 样本表）：全程纯内存判断 + facade 的受控 probe（单飞、AbortSignal、
 * 3s 预算都在 manager 侧）。无运行时不调用 probe：纯内存查 status().error 区分「完整性失败」与
 * 「未安装」；有运行时调 probe({signal, timeoutMs:3000})，并发竞态下 probe 若回 integrity-failed /
 * no-runtime 同样按 unavailable 归一，其余错误按 timeout/aborted/busy/cmd-failed 归一。 */
async function rcSampleTemperatureFastfetch(ctx, plat) {
  const ff = rcFfFacadeOf(ctx);
  if (!ff) return rcFfUnavailable("fastfetch-not-installed");
  let rt = null;
  try { rt = typeof ff.getRuntime === "function" ? await ff.getRuntime() : null; } catch (e) { rt = null; }
  if (!rt || typeof rt !== "object") {
    let st = null;
    try { st = typeof ff.status === "function" ? ff.status() : null; } catch (e) { st = null; }
    if (st && typeof st === "object") {
      if (st.operation && typeof st.operation === "object") return rcFfError("busy");
      if (st.component === "uninstalling" || st.component === "authorizing") return rcFfError("busy");
      if (st.error === "integrity-failed") return rcFfUnavailable("integrity-failed");
      // 带着 source 的 null 是瞬态（读取跨越了提交/卸载栅栏，或实例正在销毁）：按 busy 短退避，不能落 600s 的「未安装」
      if (st.source || st.component === "ready") return rcFfError("busy");
    }
    return rcFfUnavailable("fastfetch-not-installed");
  }
  if (typeof ff.probe !== "function") return rcFfUnavailable("fastfetch-not-installed");
  let pr = null;
  try { pr = await ff.probe({ signal: ctx.signal, timeoutMs: RC_FF_PROBE_TIMEOUT_MS }); } catch (e) { pr = { ok: false, errorCode: "spawn-failed" }; }
  if (!pr || typeof pr !== "object" || pr.ok !== true) {
    const code = pr && typeof pr === "object" ? pr.errorCode : null;
    if (code === "integrity-failed") return rcFfUnavailable("integrity-failed");
    if (code === "no-runtime") return rcFfUnavailable("fastfetch-not-installed");
    return rcFfError(code === "timeout" || code === "aborted" || code === "busy" ? code : "cmd-failed");
  }
  const parsed = rcFastfetchParse(pr.stdout, plat);
  try { if (typeof ff.noteSensor === "function") ff.noteSensor(parsed); } catch (e) { }
  if (!parsed.ok) return rcFfError("parse-failed");
  if (parsed.sensorState === "unavailable") {
    return { state: "unavailable", reason: "no-sensor", unit: "celsius", source: "fastfetch", coverage: "none", retryMs: RC_SYS_RETRY_MS };
  }
  /* sensorKind：提权 GPU-only 运行时专用标注；win32 CPU 读数可能是 ACPI 温区（不断言封装/核心）；
   * darwin 是 SMC 聚合读数（非逐核心）。新元数据一律放 values（mkSample/packV2 顶层白名单不收）。 */
  const sensorKind = rt.mode === "gpu-only" ? "elevated-gpu-only" : (plat === "darwin" ? "smc" : "acpi-or-unknown");
  const sensors = [];
  if (parsed.cpu !== null) sensors.push({ name: "CPU", c: parsed.cpu, cpu: true, kind: "cpu" });
  for (const g of parsed.gpus.slice(0, parsed.cpu !== null ? 15 : 16)) {
    sensors.push({ name: g.name, c: g.c, cpu: false, kind: "gpu" });
  }
  const hasCpu = parsed.cpu !== null;
  const coverage = hasCpu ? (parsed.gpus.length ? "cpu+gpu" : "cpu-only") : "gpu-only";
  const out = {
    state: "ok", unit: "celsius", source: "fastfetch", coverage,
    value: hasCpu ? parsed.cpu : sensors[0].c,   // 仅 GPU 时主值 = 首个稳定排序的 GPU（标签必须是 GPU 温度）
    values: { sensors, primaryKind: hasCpu ? "cpu" : "gpu", sensorKind },
  };
  const quality = coverage === "cpu+gpu" ? (plat === "win32" ? "partial" : "") : "partial";   // CPU+GPU 在 win32 下来源未确认 → partial；darwin 省略
  if (quality) out.quality = quality;
  if (ctx.details) out.detail = { sensors };
  return out;
}

async function rcSampleTemperatureSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  if (plat === "linux") {   // Linux 恒 hwmon 原样：零回归，绝不触发 Fastfetch
    const sensors = await rcHwmonSensors(io);
    if (!sensors.length) return { state: "unavailable", reason: "no-sensor", unit: "celsius", retryMs: RC_SYS_RETRY_MS };
    const pick = sensors.find((s) => s.cpu === true) || sensors[0];   // CPU 传感器优先（无则首个）
    const out = { state: "ok", quality: "measured", unit: "celsius", value: pick.c, values: { sensors }, source: "hwmon" };
    if (ctx.details) out.detail = { sensors };
    return out;
  }
  return rcSampleTemperatureFastfetch(ctx, plat);
}

/* ---------- battery:system（组 batt）。macOS AppleSmartBattery：只取行首顶层键，避免嵌套 dict 里的
 * 同名键（ChargerData.IsCharging=0）盖掉顶层值；TimeRemaining=65535 是「未知/不适用」哨兵 → null；
 * 功率 W = |Voltage(mV) × InstantAmperage(mA)| / 1e6。无节点或缺 CurrentCapacity → notApplicable
 * （比按机型名猜测稳）。Linux /sys/class/power_supply/BAT*，power_now(µW) 优先于 voltage_now(µV) ×
 * current_now(µA)。Windows Win32_Battery：BatteryStatus 6–9 = Charging*（文档枚举；2026-11-30 实机
 * UPS 实例 status=2/AC、外接供电判定与枚举一致），EstimatedRunTime 0xFFFFFFFF 与 71582788（2^32/60，
 * 驱动侧实测未知哨兵）→ null。 */
function rcIoregTopKeys(txt) {
  const keys = {};
  for (const line of String(txt || "").split("\n")) {
    const m = line.match(/^[\s|+]*"([^"]+)"\s*=\s*(\S.*)$/);
    if (m && keys[m[1]] === undefined) keys[m[1]] = m[2].trim();
  }
  return keys;
}
function rcParseAppleSmartBattery(txt) {
  const k = rcIoregTopKeys(txt);
  if (k.CurrentCapacity === undefined) return null;   // 无电池节点 / 无电量键
  const num = (s) => { s = String(s === undefined || s === null ? "" : s).trim(); if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };
  const yes = (s) => /^(Yes|1)$/i.test(String(s || "").trim());
  const level = num(k.CurrentCapacity);
  let tr = num(k.TimeRemaining);
  if (tr === null || tr === 65535 || tr < 0) tr = null;
  const voltage = num(k.Voltage), amp = num(k.InstantAmperage);
  return {
    level: level === null ? null : Math.min(100, Math.max(0, level)),
    charging: k.IsCharging === undefined ? null : yes(k.IsCharging),
    external: k.ExternalConnected === undefined ? null : yes(k.ExternalConnected),
    fullyCharged: k.FullyCharged === undefined ? null : yes(k.FullyCharged),
    timeRemainingMin: tr,
    cycleCount: num(k.CycleCount),
    powerW: voltage !== null && amp !== null ? r1(Math.abs(voltage * amp) / 1e6) : null,
  };
}
async function rcBatteryInfoLinux(io) {
  let dirs;
  try { dirs = (await io.listDir("/sys/class/power_supply")).sort(); } catch (e) { return null; }
  const bat = dirs.find((d) => /^BAT/.test(d));
  if (!bat) return null;   // 无 BAT* → notApplicable
  const root = "/sys/class/power_supply/" + bat + "/";
  const read = async (f) => { try { return String(await io.readText(root + f)).trim(); } catch (e) { return ""; } };
  const num = (s) => { if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };   // 空读 = 键缺失 → null（不冒充 0）
  const status = await read("status");
  let powerW = num(await read("power_now"));   // µW 优先
  if (powerW !== null) powerW = r1(powerW / 1e6);
  else {
    const v = num(await read("voltage_now")), a = num(await read("current_now"));   // µV × µA
    powerW = v !== null && a !== null ? r1(Math.abs(v * a) / 1e12) : null;
  }
  let external = null;   // AC 线 A*/online（phase0 §10）
  for (const d of dirs) {
    if (!/^A/.test(d) || /^BAT/.test(d)) continue;
    try {
      const v = String(await io.readText("/sys/class/power_supply/" + d + "/online")).trim();
      if (v === "1") external = true;
      else if (v === "0") external = false;
    } catch (e) { }
  }
  const level = num(await read("capacity"));
  return {
    level: level === null ? null : Math.min(100, Math.max(0, level)),
    charging: status === "Charging" ? true : status === "Discharging" || status === "Not charging" || status === "Full" ? false : null,
    external,
    fullyCharged: status === "Full" ? true : null,
    timeRemainingMin: null,
    cycleCount: num(await read("cycle_count")),
    powerW,
  };
}
async function rcSampleBatterySystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let info = null, source = "apple-smart-battery";
  if (plat === "darwin") {
    const res = await io.run("ioreg", ["-r", "-n", "AppleSmartBattery"], 4000);   // 实测：-w 0 与 -n 同用会输出空，故按 phase0 原样不带 -w（管道输出本就不折行）
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    info = rcParseAppleSmartBattery(res.stdout);
    if (info === null) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
  } else if (plat === "linux") {
    source = "power-supply";
    info = await rcBatteryInfoLinux(io);
    if (info === null) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
  } else {
    source = "cim-battery";
    const res = await rcRunCimWin(io, RC_WIN_CIM.battery);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    const rows = rcParseCimRows(res.stdout, 3);
    if (!rows.length) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
    const level = Number(rows[0][0]), status = Number(rows[0][1]);
    let tr = Number(rows[0][2]);
    /* 0xFFFFFFFF 是文档未知哨兵；71582788 = 2^32/60 向下取整，是驱动侧「未知/满电」的实测哨兵
     * （2026-11-30 台式机 UPS 实例返回该值，若放行会显示「剩余 136 年」） */
    if (!isFinite(tr) || tr === 4294967295 || tr === 71582788 || tr < 0) tr = null;
    info = {
      level: isFinite(level) ? Math.min(100, Math.max(0, level)) : null,
      charging: isFinite(status) ? status >= 6 && status <= 9 : null,
      external: isFinite(status) ? status >= 2 && status <= 11 : null,
      fullyCharged: isFinite(status) ? status === 3 : null,
      timeRemainingMin: tr, cycleCount: null, powerW: null,
    };
  }
  const out = { state: "ok", quality: "measured", unit: "percent", value: info.level, values: info, source };
  if (ctx.details) out.detail = Object.assign({}, info);
  return out;
}

/* ---------- processes:system（组 sys）。macOS ps -axo pid=（17ms@5s，占空比 ≈0.34% 单核）只计数；
 * Linux readdir("/proc") 数值目录（毫秒级，免 spawn）；Windows 随 CIM Win32_OperatingSystem。
 * 只计数，不列系统进程明细（无 detail）。 */
async function rcSampleProcessesSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let count = 0, source = "ps-pid-list";
  if (plat === "darwin") {
    const res = await io.run("ps", ["-axo", "pid="], 4000);
    if (res.error) return { state: "error", reason: "ps-failed" };
    count = res.stdout.split("\n").filter((l) => l.trim()).length;
    if (!count) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-readdir";
    try { count = (await io.listDir("/proc")).filter((d) => /^\d+$/.test(d)).length; } catch (e) { return { state: "error", reason: "read-failed" }; }
    if (!count) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-os";
    const res = await rcRunCimWin(io, RC_WIN_CIM.os);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    const rows = rcParseCimRows(res.stdout, 1);
    count = rows.length ? Number(rows[0][0]) : NaN;
    if (!isFinite(count) || count <= 0) return { state: "error", reason: "parse-failed" };
  }
  return { state: "ok", quality: "measured", unit: "count", value: count, source };
}

/* ---------- uptime:system（组 sys）。os.uptime()（boottime 语义、含睡眠，Linux 同 /proc/uptime 口径）；
 * bootWallMs = 现在墙钟 − 开机秒数，供展示「自 HH:MM 起」。Windows 也走 os.uptime（LastBootUpTime
 * 交叉核对省略，避免双查询）。 */
function rcSampleUptimeSystem(ctx) {
  const up = os.uptime();
  if (!isFinite(up) || up <= 0) return { state: "error", reason: "os-uptime" };
  return {
    state: "ok", quality: "measured", unit: "seconds", value: r1(up),
    values: { bootWallMs: Date.now() - up * 1000 },
    source: "os.uptime",
  };
}

rcRegisterCollectors([
  { key: "network:system", group: "net", timeoutMs: 6000, run: rcSampleNetworkSystem },
  { key: "diskIo:system", group: "io", timeoutMs: 6000, run: rcSampleDiskIoSystem },
  { key: "gpu:system", group: "gpu", timeoutMs: 6000, run: rcSampleGpuSystem },
  { key: "temperature:system", group: "temp", timeoutMs: 4000, run: rcSampleTemperatureSystem },
  { key: "battery:system", group: "batt", timeoutMs: 6000, run: rcSampleBatterySystem },
  { key: "processes:system", group: "sys", timeoutMs: 6000, run: rcSampleProcessesSystem },
  { key: "uptime:system", group: "sys", timeoutMs: 4000, run: rcSampleUptimeSystem },
]);
