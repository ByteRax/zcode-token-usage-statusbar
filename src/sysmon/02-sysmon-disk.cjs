/* src/sysmon/02-sysmon-disk.cjs —— 磁盘卷枚举、statfs 容量与 APFS 共享容器标注（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- 磁盘：卷枚举（平台分立）+ fs.statfs 实测容量。禁递归扫描；同名设备去重。 */
const LINUX_REAL_FS = ["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "ntfs", "ntfs3", "exfat", "apfs", "ufs"];
function parseProcMounts(txt) {
  /* /proc/self/mounts：device mount type opts…。真实文件系统白名单；同设备留最短挂载点。 */
  const rows = [];
  for (const line of String(txt || "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    if (LINUX_REAL_FS.indexOf(parts[2]) < 0) continue;
    rows.push({ device: parts[0], mount: parts[1] });
  }
  rows.sort((a, b) => a.mount.length - b.mount.length);
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (seen.has(r.device)) continue;
    seen.add(r.device);
    out.push(r);
  }
  return out;
}
function parseDfLocal(out) {
  /* df -klP：仅本地卷。跳过 devfs/map 自动挂载；同设备留最短挂载点。 */
  const rows = [];
  for (const line of String(out || "").split("\n").slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const dev = parts[0], mount = parts.slice(5).join(" ");
    if (/^(devfs|map|fdesc)/.test(dev)) continue;
    rows.push({ device: dev, mount });
  }
  rows.sort((a, b) => a.mount.length - b.mount.length);
  const seen = new Set(), outRows = [];
  for (const r of rows) {
    if (seen.has(r.device)) continue;
    seen.add(r.device);
    outRows.push(r);
  }
  return outRows;
}
function volNameOf(mount) {
  if (!mount || mount === "/" || mount === "\\") return "";
  const base = String(mount).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return base || "";   // Windows 盘符挂载 "C:\" → "C:"（盘符即卷名，平台语义如此）
}
/* 项目卷解析：路径前缀粗定位后，POSIX 用 st_dev 精确归卷——macOS firmlink 下 /Users 实际
 * 落在 /System/Volumes/Data（Data 卷），纯路径前缀会错判到系统快照卷。2026-11-30 起改走
 * statWithTimeout（异步、带三层防御）：主进程事件循环零同步 stat；取不到（stat 失败/超时/黑名单）
 * 逐项跳过、整体回退最长路径前缀，降级语义与同步版逐字一致。 */
async function pickProjectMount(cands, projectPath) {
  const prefix = longestMountPrefix(cands, projectPath);
  if (process.platform === "win32") return prefix;
  const pst = await statWithTimeout(projectPath, 1000);
  if (!pst) return prefix;
  let best = null;
  for (const c of cands) {
    const st = await statWithTimeout(c.mount, 1000);
    if (st && st.dev === pst.dev && (!best || c.mount.length > best.mount.length)) best = c;
  }
  return best || prefix;
}
function longestMountPrefix(mounts, p, platform) {
  let best = null;
  const windows = (platform || process.platform) === "win32";
  const project = windows ? String(p).replace(/\//g, "\\").toUpperCase() : p;   // 宿主可能上报正斜杠形态，比较前归一反斜杠
  for (const m of mounts) {
    const mount = m.mount || m;
    const prefix = windows ? String(mount).replace(/\//g, "\\").toUpperCase() : mount;
    if (project === prefix || project.startsWith(prefix.endsWith("/") || prefix.endsWith("\\") ? prefix : prefix + (windows ? "\\" : "/"))) {
      if (!best || mount.length > (best.mount || best).length) best = m;
    }
  }
  return best;
}
/* macOS 卷白名单（review M2）：df -klP 会列出 VM/Preboot/Update/Recovery/CoreSimulator
 * 等系统内部卷（实测 12 候选），只留根卷、Data 卷与 /Volumes/* 用户卷，防噪声挤占
 * MAX_VOLS 名额。 */
function darwinVolAllowed(mount) {
  const m = String(mount || "");
  return m === "/" || m === "/System/Volumes/Data" ||
    (m.startsWith("/Volumes/") && m !== "/Volumes/Recovery");   // Recovery 为系统噪声卷（若被挂载）
}
/* 编排核心（纯函数，供单测注入候选；sampleDisk 枚举后调用；2026-11-30 起 async——内部补解析走
 * 异步 pickProjectMount，事件循环零同步 stat）：系统/项目角色标注 → 目标过滤
 * （other 恒过；带角色的卷任一角色开关开着即保留——同卷双角色只关其一时不消失，review M1）
 * → 同挂载去重（Windows 盘符大小写不敏感，review m5）→ 系统卷→项目卷→其余排序 → 上限裁剪。 */
async function pickVolumes(cands, platform, projectPath, cfg, resolvedProject, maxVolumes) {
  const useSystem = cfg.systemVol !== false, useProject = cfg.projectVol !== false;
  if (platform !== "win32") {
    const root = cands.find((c) => c.mount === "/");
    if (root && root.roles.indexOf("system") < 0) root.roles.push("system");
  }
  let projectMount = null;
  if (projectPath && typeof projectPath === "string") {
    const hit = resolvedProject === undefined ? await pickProjectMount(cands, projectPath) : resolvedProject;
    if (hit) projectMount = hit;
  }
  if (projectMount && projectMount.roles.indexOf("project") < 0) projectMount.roles.push("project");
  else if (projectMount === null && projectPath && typeof projectPath === "string" && useProject) {
    const probe = platform === "win32" ? pathDriveMount(projectPath) : projectPath;
    if (probe) cands.push({ device: probe, mount: probe, roles: ["project"] });
  }
  let picked = cands.filter((c) => {
    if (c.roles.indexOf("system") < 0 && c.roles.indexOf("project") < 0) return true;
    return (c.roles.indexOf("system") >= 0 && useSystem) || (c.roles.indexOf("project") >= 0 && useProject);
  });
  const seenMount = new Set();
  picked = picked.filter((c) => {
    const key = platform === "win32" ? c.mount.toUpperCase() : c.mount;
    if (seenMount.has(key)) return false;
    seenMount.add(key);
    return true;
  });
  const roleRank = (c) => (c.roles.indexOf("system") >= 0 ? 0 : c.roles.indexOf("project") >= 0 ? 1 : 2);
  picked.sort((a, b) => roleRank(a) - roleRank(b));
  if (picked.length > (maxVolumes || MAX_VOLS)) picked = picked.slice(0, maxVolumes || MAX_VOLS);
  return picked;
}
/* APFS 共享容器标注（v362）：macOS firmlink 下 /（系统快照卷）与 /System/Volumes/Data
 * 共享同一 APFS 容器空间，fs.statfs 对两者返回相同容量——前端两行重复数值会误导
 * 「磁盘容量翻倍」。仅当两卷同时入选且设备名同 diskN 前缀（/dev/disk3s1s1 与
 * /dev/disk3s5 → disk3）才标 container；容量相同不作为判据（不同盘可能巧合相等），
 * 外置卷之间无法与「非 APFS 多分区盘」区分，保守不标（保留真实容量，前端不合并）。 */
function apfsContainerOf(dev) {
  const m = /^\/dev\/disk(\d+)s/.exec(String(dev || ""));
  return m ? "disk" + m[1] : null;
}
function markDarwinContainer(vols) {
  const root = vols.find((v) => v.mount === "/");
  const data = vols.find((v) => v.mount === "/System/Volumes/Data");
  if (!root || !data) return;
  const c = apfsContainerOf(root.dev);
  if (c && c === apfsContainerOf(data.dev)) { root.container = c; data.container = c; }
}
/* statfs 探测复用表（B1，review 2026-11-16）：fs.promises.statfs 底层 uv_fs_statfs 跑在
 * 共享 libuv 线程池上，Promise.race 超时只放弃 await 不取消底层调用——Windows 断连 SMB
 * 盘符挂死时逐 tick 重发会把线程池（默认 4 线程）堆满，拖停宿主进程全部异步 fs。
 * 三层防御：在途复用（同 mount 未返回前不再发）→ 连续超时计数 → 2 次超时进 5 分钟黑名单。
 * 模块级 Map：热换 purge 后随新模块实例自然清零。 */
const probeState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
const PROBE_BLOCK_MS = 5 * 60 * 1000, PROBE_TIMEOUT_LIMIT = 2;
/* 项目卷 dev 归属的 stat 探测与 statfs 同款三层防御（在途复用 → 连续超时计数 → 2 次超时
 * 进 5 分钟黑名单）。pending 存的是 race 本身：超时即结算释放槽位——旧实现 pending 挂在
 * 底层 stat 上，不可中断 NFS/断连 UNC 永不结算会把 MAX_VOLS 个名额耗尽、项目卷定位整体
 * 降级；黑名单再拦住对同一慢目标的逐 tick 重发（底层迟到的成功会清零计数——黑名单只对
 * 永不结算目标累积，与 statfs 同款）。模块级 Map：热换 purge 后自然清零。 */
const statState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
function statWithTimeout(target, timeoutMs) {
  const blocked = statState.blockedUntil.get(target) || 0;
  if (blocked > Date.now()) return Promise.resolve(null);   // 黑名单内：跳过底层调用
  const inflight = statState.pending.get(target);
  if (inflight) return inflight;   // 在途复用：不重发 uv 工作项
  if (statState.pending.size >= MAX_VOLS) return Promise.resolve(null);
  let timer = null, timedOut = false;
  const p = Promise.race([
    fsp.stat(target).then(
      (st) => { statState.timeouts.delete(target); return st; },
      () => null),
    new Promise((resolve) => {
      timer = setTimeout(() => { timedOut = true; resolve(null); }, timeoutMs || 1000);
      if (timer && typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    statState.pending.delete(target);
    if (timedOut) {
      const n = (statState.timeouts.get(target) || 0) + 1;
      statState.timeouts.set(target, n);
      if (n >= PROBE_TIMEOUT_LIMIT) {
        statState.blockedUntil.set(target, Date.now() + PROBE_BLOCK_MS);
        statState.timeouts.delete(target);
      }
    }
  });
  p.catch(() => { });
  statState.pending.set(target, p);
  return p;
}
async function resolveProjectMount(cands, projectPath) {
  if (!projectPath) return null;
  if (process.platform === "win32") return longestMountPrefix(cands, projectPath);
  const project = await statWithTimeout(projectPath, 1000);
  if (!project) return null;
  const matches = [];
  for (let start = 0; start < cands.length; start += MAX_VOLS) {
    const batch = cands.slice(start, start + MAX_VOLS);
    const stats = await Promise.all(batch.map((candidate) => statWithTimeout(candidate.mount, 1000)));
    batch.forEach((candidate, index) => {
      if (stats[index] && stats[index].dev === project.dev) matches.push(candidate);
    });
  }
  return longestMountPrefix(matches, projectPath) || (matches.length === 1 ? matches[0] : null);
}
function statfsWithTimeout(mount, timeoutMs) {
  const blocked = probeState.blockedUntil.get(mount) || 0;
  if (blocked > Date.now()) return Promise.resolve(null);   // 黑名单内：跳过底层调用
  const inflight = probeState.pending.get(mount);
  if (inflight) return inflight;   // 在途复用：不重发 uv 工作项
  let timer = null, timedOut = false;
  const p = Promise.race([
    fsp.statfs(mount).then(
      (st) => { probeState.timeouts.delete(mount); return st; },
      () => null),
    new Promise((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(null); }, timeoutMs || STATFS_TIMEOUT_MS); }),
  ]).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    if (timer && typeof timer.unref === "function") timer.unref();
    probeState.pending.delete(mount);
    if (timedOut) {
      const n = (probeState.timeouts.get(mount) || 0) + 1;
      probeState.timeouts.set(mount, n);
      if (n >= PROBE_TIMEOUT_LIMIT) probeState.blockedUntil.set(mount, Date.now() + PROBE_BLOCK_MS);
    }
  });
  p.catch(() => { });
  probeState.pending.set(mount, p);
  return p;
}
async function sampleDisk(projectPath, cfg, projectPaths) {
  try {
    if (typeof fsp.statfs !== "function") return { state: "unavailable", vols: [] };
    let cands = [];   // [{device, mount, roles:[...]}]
    if (process.platform === "linux") {
      cands = parseProcMounts(fs.readFileSync("/proc/self/mounts", "utf8")).map((r) => ({ device: r.device, mount: r.mount, roles: [] }));
    } else if (process.platform === "darwin") {
      const df = await runCmd("df", ["-klP"], 4000);
      if (df.error) return { state: "error", err: "df unavailable", vols: [] };
      /* macOS 白名单（review M2）：df -klP 会列出 VM/Preboot/Update/Recovery/CoreSimulator
       * 等系统内部卷（实测 12 候选），只留根卷、Data 卷与 /Volumes/* 用户卷，防噪声挤占
       * MAX_VOLS 名额。 */
      cands = parseDfLocal(df.stdout)
        .filter((r) => darwinVolAllowed(r.mount))
        .map((r) => ({ device: r.device, mount: r.mount, roles: [] }));
    } else if (process.platform === "win32") {
      const sysDrive = String(process.env.SystemDrive || "C:").replace(/:$/, "").toUpperCase();
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        const mount = letter + ":\\";
        const st = await statfsWithTimeout(mount, 900);
        if (st && st.blocks) cands.push({ device: letter + ":", mount, roles: letter === sysDrive ? ["system"] : [] });
      }
      if (!cands.length) return { state: "error", err: "no volumes", vols: [] };
    } else {
      return { state: "unavailable", vols: [] };
    }
    /* 角色/过滤/去重/排序/裁剪全部在 pickVolumes 纯编排核心（可单测注入候选）。 */
    const paths = Array.isArray(projectPaths) ? projectPaths : (projectPath ? [projectPath] : []);
    const projects = [];
    for (const project of paths) {
      const mount = await resolveProjectMount(cands, project);
      if (mount && !mount.roles.includes("project")) mount.roles.push("project");
      projects.push({ path: project, mount: mount ? mount.mount : null });
    }
    const picked = await pickVolumes(cands, process.platform, "", cfg, null, Math.max(MAX_VOLS, Math.min(33, projects.length + 1)));
    const vols = [];
    for (const c of picked) {
      const st = await statfsWithTimeout(c.mount, STATFS_TIMEOUT_MS);
      if (!st || !st.blocks || !(st.bsize > 0)) continue;
      const total = st.blocks * st.bsize;
      const avail = st.bavail * st.bsize;   // bavail=非特权可用（df Avail 同源）
      vols.push({
        id: c.mount, name: volNameOf(c.mount), mount: c.mount,
        role: c.roles.indexOf("project") >= 0 && cfg.projectVol !== false ? "project" : c.roles.indexOf("system") >= 0 && cfg.systemVol !== false ? "system" : "other",
        roles: c.roles.slice(),
        total, used: Math.max(0, (st.blocks - st.bfree) * st.bsize), avail,
        free_pct: total > 0 ? r1(avail / total * 100) : null,
        dev: c.device || null,
      });
    }
    if (process.platform === "darwin") markDarwinContainer(vols);   // v362：仅 macOS 系统卷对判 APFS 共享容器
    if (!vols.length) return { state: "error", err: "statfs failed", vols: [] };
    return { state: "ok", vols, projects };
  } catch (e) {
    return { state: "error", err: String((e && e.message) || e), vols: [] };
  }
}
function pathDriveMount(p) {
  const m = /^([a-zA-Z]):[\\/]/.exec(String(p));
  return m ? m[1].toUpperCase() + ":\\" : null;
}

