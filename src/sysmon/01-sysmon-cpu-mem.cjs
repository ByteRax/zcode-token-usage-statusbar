/* src/sysmon/01-sysmon-cpu-mem.cjs —— 系统 CPU tick 差分与三平台内存口径（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- CPU：整机 tick 差分。首帧只有计数没有窗口 → loading；绝不把累计 tick 当百分比。 */
function cpuUsageFromTicks(prev, cur) {
  if (!Array.isArray(prev) || !Array.isArray(cur)) return null;
  let total = 0, idle = 0;
  const n = Math.min(prev.length, cur.length);
  for (let i = 0; i < n; i++) {
    const t = cur[i], p = prev[i];
    if (!t || !p) continue;
    const dt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.idle - p.idle) + (t.irq - p.irq);
    const di = t.idle - p.idle;
    if (dt > 0) { total += dt; idle += di; }
  }
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, r1((total - idle) / total * 100)));
}
function loadavgOr(work) {
  if (work === null) return null;                     // 平台无负载（win32）
  if (!isFinite(work[0]) || !isFinite(work[1]) || !isFinite(work[2])) return null;
  return [r2(work[0]), r2(work[1]), r2(work[2])];
}
function cpuSnapshot(prevTicks) {
  const cur = os.cpus();
  const cores = cur.length;
  const load = process.platform === "win32" ? null : loadavgOr(os.loadavg());
  const pct = cpuUsageFromTicks(prevTicks, cur.map((c) => c.times));
  if (pct === null) return { state: "loading", pct: null, cores, load, nextTicks: cur.map((c) => c.times) };
  return { state: "ok", pct, cores, load, nextTicks: cur.map((c) => c.times) };
}

/* ---------- 内存：三平台口径分立，缺字段显式 null（渲染端整行隐藏），不伪造。 */
function parseMemInfo(txt) {
  const kb = (k) => {
    const m = new RegExp("^" + k + ":\\s+(\\d+) kB", "m").exec(txt);
    return m ? parseInt(m[1], 10) * 1024 : null;
  };
  const total = kb("MemTotal");
  if (!total) return null;
  let avail = kb("MemAvailable");
  if (avail === null) {   // 旧内核无 MemAvailable：MemFree + Buffers + Cached + SReclaimable 近似
    avail = (kb("MemFree") || 0) + (kb("Buffers") || 0) + (kb("Cached") || 0) + (kb("SReclaimable") || 0);
  }
  const used = Math.max(0, total - avail);
  const st = kb("SwapTotal"), sf = kb("SwapFree");
  return {
    total, used, avail, pct: r1(used / total * 100), wired: null,
    swap_total: st || null,
    swap_used: st ? Math.max(0, st - (sf === null ? st : sf)) : null,
  };
}
function parseSwapusage(out) {
  /* "total = 3072.00M used = 2101.25M free = 970.75M"（M/G 档） */
  const unit = { K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024, T: 1024 * 1024 * 1024 * 1024 };
  const pick = (k) => {
    const m = new RegExp(k + " = ([\\d.]+)([KMGT])").exec(out);
    return m ? Math.round(parseFloat(m[1]) * unit[m[2]]) : null;
  };
  const total = pick("total"), used = pick("used");
  if (total === null || used === null) return null;
  return { total, used: Math.min(total, used) };
}
function parseVmStat(out) {
  /* 页计数解析：行形如 "Pages active: 123456."（尾点属 macOS 输出格式，只取数字段）。
   * 页大小解析失败返回 0（不猜默认——arm 16384 / Intel 4096 差 4 倍），由调用方降 error。 */
  const page = (name) => {
    const m = new RegExp(name + ":\\s+(\\d+)").exec(out);
    return m ? parseInt(m[1], 10) : 0;
  };
  const ps = /page size of (\d+) bytes/.exec(out);
  return {
    pageSize: ps ? parseInt(ps[1], 10) : 0,
    active: page("Pages active"),
    wired: page("Pages wired down"),
    compressor: page("Pages occupied by compressor"),
  };
}
/* macOS 内存口径（纯函数，便于单测）：已用对齐活动监视器主口径 = active + wired + compressor（页 × 页大小），
 * 钳到物理总量（vm_stat 的页数在采样瞬间可能比 totalmem 多算：压缩 / 交接中的页），可用 = 总量 − 已用
 * （spec 的 avail=free+inactive+speculative 为另一等价面，展示层不混用）。 */
function memFromVmStat(v, swap) {
  const total = os.totalmem();
  const used = Math.min(total, (v.active + v.wired + v.compressor) * v.pageSize);
  return { state: "ok", total, used, avail: Math.max(0, total - used), pct: r1(used / total * 100), wired: v.wired * v.pageSize, swap_total: swap ? swap.total : null, swap_used: swap ? swap.used : null };
}
let swapCacheAt = 0, swapCacheValue;   // undefined = 尚无缓存（与「缓存了 null」区分）
/* 规则 29：swap 读数走 60s 缓存；force（tooltip 打开时的按需刷新）绕过缓存至多刷新一次。
 * 子进程失败不缓存——下一拍照常重试，不会把一次抖动放大成一分钟的空值。 */
async function readSwap(force) {
  if (!force && swapCacheValue !== undefined && Date.now() - swapCacheAt < SWAP_CACHE_MS) return swapCacheValue;
  const sw = await runCmd("sysctl", ["-n", "vm.swapusage"], 2000);
  if (sw.error) return null;
  swapCacheAt = Date.now();
  swapCacheValue = parseSwapusage(sw.stdout);
  return swapCacheValue;
}
async function sampleMem(opts) {
  /* opts.forceSwap（规则 29）：系统状态 tooltip 打开时的按需刷新，绕过 60s swap 缓存刷新一次 */
  const forceSwap = !!(opts && opts.forceSwap);
  try {
    if (process.platform === "linux") {
      const info = parseMemInfo(fs.readFileSync("/proc/meminfo", "utf8"));
      return info ? Object.assign({ state: "ok" }, info) : { state: "error", err: "meminfo parse" };
    }
    if (process.platform === "darwin") {
      const [vm, swap] = await Promise.all([runCmd("vm_stat", [], 3000), readSwap(forceSwap)]);
      if (vm.error || !vm.stdout) return { state: "error", err: "vm_stat unavailable" };
      const v = parseVmStat(vm.stdout);
      /* 页大小解析失败不猜（arm 16384 / Intel 4096，猜错即 4 倍失真）；页计数全零是解析
       * 成功形状假象（输出格式变体），一并降 error 不产假零（review m4）。 */
      if (!v.pageSize) return { state: "error", err: "vm_stat page size unparsed" };
      if (!(v.active + v.wired + v.compressor > 0)) return { state: "error", err: "vm_stat pages empty" };
      return memFromVmStat(v, swap);
    }
    if (process.platform === "win32") {
      const total = os.totalmem(), avail = os.freemem();   // GlobalMemoryStatusEx：dwAvailPhys 即可用物理内存
      const used = Math.max(0, total - avail);
      return { state: "ok", total, used, avail, pct: r1(used / total * 100), wired: null, swap_total: null, swap_used: null };
    }
  } catch (e) {
    return { state: "error", err: String((e && e.message) || e) };
  }
  return { state: "unavailable" };
}

