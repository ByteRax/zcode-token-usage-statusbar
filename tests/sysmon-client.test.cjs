"use strict";
/* sysmon-client.cjs 单元回归：纯函数注入文本/计数，不触真实系统采样（tests.md：依赖本机
 * 环境的测试不算守卫）。真实 Electron 实机验收走 tests/speed-tooltip-host 的 SYS 链。 */
const test = require("node:test");
const assert = require("node:assert");
const mod = require("../sysmon-client.cjs");
const I = mod._internals;

function makeCtx() { return {}; }

test("normalizeSysmonConfig 缺省值", () => {
  const c = mod.normalizeSysmonConfig(null);
  assert.deepStrictEqual(c.metrics, { cpu: true, mem: true, disk: true });
  assert.strictEqual(c.format, "auto");
  assert.strictEqual(c.intervalMs, 5000);
  assert.strictEqual(c.diskIntervalMs, 60000);
  assert.strictEqual(c.warnColors, true);
  assert.strictEqual(c.projectVol, true);
  assert.strictEqual(c.systemVol, true);
  assert.deepStrictEqual(c.thresholds, { cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10 });
});

test("normalizeSysmonConfig clamp 与非法值回退", () => {
  const c = mod.normalizeSysmonConfig({
    metrics: { cpu: 0, mem: false, disk: "yes" },
    format: "wide",
    intervalMs: 1,
    diskIntervalMs: 99999999,
    warnColors: 0,
    projectVol: "x",
    systemVol: 0,
    thresholds: { cpuWarn: 0, cpuCrit: 101, memWarn: -5, memCrit: "x", diskFreeWarn: 200, diskFreeCrit: 3 },
  });
  assert.deepStrictEqual(c.metrics, { cpu: false, mem: false, disk: true });   // "yes" 非布尔字面量 → 缺省开
  assert.strictEqual(c.format, "auto");
  assert.strictEqual(c.intervalMs, I.LIMITS.CPU_MIN_MS);
  assert.strictEqual(c.diskIntervalMs, I.LIMITS.DISK_MAX_MS);
  assert.strictEqual(c.warnColors, false);
  assert.strictEqual(c.projectVol, true);   // 非布尔字面量不当作显式关闭
  assert.strictEqual(c.systemVol, false);
  assert.deepStrictEqual(c.thresholds, { cpuWarn: 1, cpuCrit: 100, memWarn: 1, memCrit: 90, diskFreeWarn: 100, diskFreeCrit: 3 });
});

test("cpuUsageFromTicks 差分数学与边界", () => {
  const prev = [{ user: 100, nice: 0, sys: 50, idle: 850, irq: 0 }];
  const cur25 = [{ user: 350, nice: 0, sys: 150, idle: 1000, irq: 0 }];
  // Δtotal=500（user+250、sys+100、idle+150），Δidle=150 → 70%
  assert.strictEqual(I.cpuUsageFromTicks(prev, cur25), 70);
  assert.strictEqual(I.cpuUsageFromTicks(null, cur25), null);
  assert.strictEqual(I.cpuUsageFromTicks(prev, prev), null);   // 零窗口不冒充 0%
  const multiPrev = [{ user: 0, nice: 0, sys: 0, idle: 50, irq: 0 }, { user: 100, nice: 0, sys: 0, idle: 0, irq: 0 }];
  const multiCur = [{ user: 25, nice: 0, sys: 0, idle: 75, irq: 0 }, { user: 100, nice: 0, sys: 0, idle: 0, irq: 0 }];
  // 核 1 Δtotal=50（user+25、idle+25）、Δidle=25 → 50%；核 2 零窗口跳过 → 综合 50%
  assert.strictEqual(I.cpuUsageFromTicks(multiPrev, multiCur), 50);
  // 异常负 idle 差钳到 100%
  assert.strictEqual(I.cpuUsageFromTicks([{ user: 0, nice: 0, sys: 0, idle: 10, irq: 0 }], [{ user: 100, nice: 0, sys: 0, idle: 0, irq: 0 }]), 100);
});

test("loadavgOr 平台与非法值", () => {
  assert.strictEqual(I.loadavgOr(null), null);
  assert.strictEqual(I.loadavgOr([NaN, 1, 2]), null);
  assert.deepStrictEqual(I.loadavgOr([1.234, 1.111, 0.98]), [1.23, 1.11, 0.98]);
});

const MEMINFO = `MemTotal:       16384000 kB
MemFree:         1024000 kB
MemAvailable:    6078000 kB
Buffers:          512000 kB
Cached:          2048000 kB
SwapCached:            0 kB
SwapTotal:       1048576 kB
SwapFree:         409600 kB
`;

test("parseMemInfo Linux 口径（MemAvailable 优先、Swap 换算）", () => {
  const m = I.parseMemInfo(MEMINFO);
  assert.strictEqual(m.total, 16384000 * 1024);
  assert.strictEqual(m.avail, 6078000 * 1024);
  assert.strictEqual(m.used, (16384000 - 6078000) * 1024);
  assert.strictEqual(m.wired, null);
  assert.strictEqual(m.swap_total, 1048576 * 1024);
  assert.strictEqual(m.swap_used, (1048576 - 409600) * 1024);
  assert.strictEqual(m.state, undefined);   // 纯解析函数不带 state
});

test("parseMemInfo 旧内核无 MemAvailable 走近似回退", () => {
  const txt = "MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 150 kB\nSReclaimable: 100 kB\n";
  const m = I.parseMemInfo(txt);
  assert.strictEqual(m.avail, 400 * 1024);
  assert.strictEqual(m.used, 600 * 1024);
});

test("parseMemInfo 缺 MemTotal 返回 null（不伪造）", () => {
  assert.strictEqual(I.parseMemInfo("Cached: 1 kB\n"), null);
  assert.strictEqual(I.parseMemInfo(""), null);
});

test("parseSwapusage macOS sysctl 文案", () => {
  const s = I.parseSwapusage("total = 3072.00M used = 2101.25M free = 970.75M\n");
  assert.strictEqual(s.total, Math.round(3072.0 * 1024 * 1024));
  assert.strictEqual(s.used, Math.round(2101.25 * 1024 * 1024));
  assert.strictEqual(I.parseSwapusage("encryptionType = AES-XTS\n"), null);
  assert.strictEqual(I.parseSwapusage(""), null);
});

const VMSTAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               944503
Pages active:                            1234567
Pages inactive:                          2345678
Pages speculative:                        345678
Pages wired down:                         456789.
Pages occupied by compressor:             123456.
`;

test("parseVmStat 页计数与页大小", () => {
  const v = I.parseVmStat(VMSTAT);
  assert.strictEqual(v.pageSize, 16384);
  assert.strictEqual(v.active, 1234567);
  assert.strictEqual(v.wired, 456789);       // 尾点行
  assert.strictEqual(v.compressor, 123456);
});

test("parseProcMounts 白名单过滤与同设备去重（留最短挂载点）", () => {
  const txt = `/dev/nvme0n1p2 / ext4 rw 0 0
tmpfs /tmp tmpfs rw 0 0
/dev/nvme0n1p2 /mnt/bind ext4 rw 0 0
overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0
/dev/sda1 /mnt/data btrfs rw 0 0
/dev/loop0 /snap/core20/1 squashfs ro 0 0
proc /proc proc rw 0 0
`;
  const rows = I.parseProcMounts(txt);
  assert.deepStrictEqual(rows.map((r) => r.mount), ["/", "/mnt/data"]);   // tmpfs/overlay/squashfs/proc 剔除；bind 同设备并入 /
});

test("parseDfLocal 跳过 devfs/map 且同设备去重", () => {
  const out = `Filesystem   512-blocks      Used Available Capacity  Mounted on
/dev/disk3s1s1 4943844712 348966092 4049426780    8%     /
devfs                 199       199         0   100%     /dev
map auto_home           0         0         0   100%     /System/Volumes/Data/home
/dev/disk3s1   4943844712 348966092 4049426780    8%     /System/Volumes/Data
`;
  const rows = I.parseDfLocal(out);
  assert.deepStrictEqual(rows.map((r) => r.mount), ["/", "/System/Volumes/Data"]);
});

test("longestMountPrefix 项目卷取最长前缀（POSIX 分隔语义）", { skip: process.platform === "win32" }, () => {
  /* longestMountPrefix 按真实 process.platform 选拼接分隔符（pickProjectMount 的 win32 早退
   * 依赖它）：POSIX 形状的候选在 Windows 主机上量不出结果，改在 win32 专属用例里验证。 */
  const mounts = [{ device: "d3", mount: "/" }, { device: "d3", mount: "/System/Volumes/Data" }, { device: "d9", mount: "/Volumes/Work" }];
  assert.strictEqual(I.longestMountPrefix(mounts, "/System/Volumes/Data/Users/x").mount, "/System/Volumes/Data");
  assert.strictEqual(I.longestMountPrefix(mounts, "/Volumes/Work/proj").mount, "/Volumes/Work");
  assert.strictEqual(I.longestMountPrefix(mounts, "/etc"), mounts[0]);
  assert.strictEqual(I.longestMountPrefix(mounts, ""), null);
});

test("longestMountPrefix win32 盘符/子目录前缀（反斜杠拼接语义）", { skip: process.platform !== "win32" }, () => {
  const mounts = [{ device: "d1", mount: "C:\\" }, { device: "d2", mount: "D:\\proj" }];
  assert.strictEqual(I.longestMountPrefix(mounts, "D:\\proj\\sub").mount, "D:\\proj");
  assert.strictEqual(I.longestMountPrefix(mounts, "C:\\Users\\x").mount, "C:\\");
  assert.strictEqual(I.longestMountPrefix(mounts, "D:\\proj"), mounts[1]);   // 精确等于挂载点
  assert.strictEqual(I.longestMountPrefix(mounts, "D:\\project"), null);   // 同名前缀但非路径边界不误配
  assert.strictEqual(I.longestMountPrefix(mounts, "E:\\elsewhere"), null);
});

test("Windows 挂载路径大小写不影响归卷", () => {
  const mounts = [{ mount: 'C:\\' }, { mount: 'D:\\Work' }];
  assert.equal(I.longestMountPrefix(mounts, 'd:\\work\\project', 'win32'), mounts[1]);
  assert.equal(I.longestMountPrefix(mounts, 'D:\\workspace', 'win32'), null);
  /* 正斜杠形态（宿主 workspacePath 可能上报）：斜杠归一后同样命中（本用例直接传平台参数，macOS 也会执行） */
  assert.equal(I.longestMountPrefix(mounts, 'd:/work/project', 'win32'), mounts[1], "正斜杠项目路径归一（变异 M3）");
  const slashMounts = [{ mount: 'D:/Work' }];
  assert.equal(I.longestMountPrefix(slashMounts, 'd:\\work\\project', 'win32'), slashMounts[0], "正斜杠挂载点归一");
  assert.equal(I.longestMountPrefix([{ mount: 'D:\\Other' }], 'd:/work/project', 'win32'), null, "不误配其它盘");
});

test("pickProjectMount st_dev 精确归卷（macOS firmlink：/Users 实落 Data 卷）", { skip: process.platform !== "darwin" }, async () => {
  const fs = require("node:fs");
  const mounts = [{ device: "d3", mount: "/", roles: [] }, { device: "d3", mount: "/System/Volumes/Data", roles: [] }];
  const hit = await I.pickProjectMount(mounts, "/Users");   // 2026-11-30 起 async（stat 走 statWithTimeout，主进程零同步 FS）
  assert.ok(hit, "应能归卷");
  const wantDev = fs.statSync("/Users").dev;
  const hitDev = fs.statSync(hit.mount).dev;
  assert.strictEqual(hitDev, wantDev, "命中卷设备号必须与项目路径一致");
  // stat 失败的路径回退最长前缀
  assert.strictEqual(await I.pickProjectMount(mounts, "/definitely/not/exist"), mounts[0]);   // stat 失败回退最长路径前缀（归根卷）
});

test("volNameOf 与 pathDriveMount 平台语义", () => {
  assert.strictEqual(I.volNameOf("/"), "");
  assert.strictEqual(I.volNameOf("/Volumes/Backups"), "Backups");
  assert.strictEqual(I.volNameOf("/System/Volumes/Data"), "Data");
  assert.strictEqual(I.volNameOf("C:\\"), "C:");   // Windows 盘符即卷名
  assert.strictEqual(I.pathDriveMount("D:\\work\\proj"), "D:\\");
  assert.strictEqual(I.pathDriveMount("/Users/x"), null);
});

test("statfsWithTimeout 真实根挂载可读且带 free_pct 形状（macOS/Linux 实盘一次）", { skip: process.platform === "win32" }, async () => {
  const st = await I.statfsWithTimeout("/", 2000);
  assert.ok(st && st.blocks > 0 && st.bsize > 0, "statfs(/) 应返回真实块数");
  assert.ok(typeof st.bavail === "number");
});

test("createSysmonClient 未订阅不启定时器、dispose 幂等", () => {
  const client = mod.createSysmonClient({ onFrame: () => { throw new Error("should not emit"); }, log: () => { } });
  assert.strictEqual(client.view(), null);
  client.refreshNow();   // 未订阅时 no-op：绝不采样
  client.setSubscribed(false);
  client.dispose();
  client.dispose();
  assert.strictEqual(client.view(), null);
});

test("normalizeSysmonConfig 与渲染端默认阈值一致（spec 契约）", () => {
  const c = mod.normalizeSysmonConfig(undefined);
  assert.strictEqual(c.thresholds.cpuWarn, 80);
  assert.strictEqual(c.thresholds.cpuCrit, 90);
  assert.strictEqual(c.thresholds.memWarn, 85);
  assert.strictEqual(c.thresholds.memCrit, 90);
  assert.strictEqual(c.thresholds.diskFreeWarn, 15);
  assert.strictEqual(c.thresholds.diskFreeCrit, 10);
});

/* ---------- review 2026-11-16 修复回归：编排核心 / 订阅启停 / 探测复用 ---------- */

function vol(mount, roles) { return { device: mount, mount, roles: roles ? roles.slice() : [] }; }

test("darwinVolAllowed：系统内部卷剔除、用户卷保留", () => {
  assert.ok(I.darwinVolAllowed("/"));
  assert.ok(I.darwinVolAllowed("/System/Volumes/Data"));
  assert.ok(I.darwinVolAllowed("/Volumes/Backups"));
  assert.ok(!I.darwinVolAllowed("/System/Volumes/VM"));
  assert.ok(!I.darwinVolAllowed("/System/Volumes/Preboot"));
  assert.ok(!I.darwinVolAllowed("/System/Volumes/xarts"));
  assert.ok(!I.darwinVolAllowed("/Volumes/Recovery"));   // 误伤面接受：Recovery 512KB 噪声
});

test("pickVolumes 角色集合：同卷 system+project 关其一不消失、全关才剔除", async () => {
  const cands = [vol("/")];
  const picked = await I.pickVolumes(cands, "linux", "/home/u/proj", { systemVol: true, projectVol: false });
  assert.strictEqual(picked.length, 1, "单卷系统关项目卷：系统盘保留（review M1）");
  const off = await I.pickVolumes([vol("/")], "linux", "", { systemVol: false, projectVol: false });
  assert.strictEqual(off.length, 0, "系统卷开关关闭即剔除");
  const bothOff = await I.pickVolumes([vol("/")], "linux", "/home/x", { systemVol: false, projectVol: false });
  assert.strictEqual(bothOff.length, 0, "同卷双角色全关才剔除");
});

test("pickVolumes 去重/排序/裁剪", async () => {
  // Windows 盘符大小写变体去重（review m5）
  const win = await I.pickVolumes([vol("C:\\", ["system"]), vol("c:\\", ["project"])], "win32", "C:\\work", { systemVol: true, projectVol: true });
  assert.strictEqual(win.length, 1, "大小写不敏感去重（review m5）");
  // 排序：系统→项目→其余；MAX_VOLS 裁剪保系统+项目
  const many = [vol("/x1"), vol("/"), vol("/x2"), vol("/x3"), vol("/x4"), vol("/x5"), vol("/x6"), vol("/x7"), vol("/x8"), vol("/x9")];
  const picked = await I.pickVolumes(many, "linux", "/x2", { systemVol: true, projectVol: true });
  assert.strictEqual(picked[0].mount, "/");
  assert.strictEqual(picked[1].mount, "/x2");
  assert.strictEqual(picked.length, I.LIMITS.MAX_VOLS, "裁到上限");
});

/* Node 26 mock timers 兼容：runAllAsync/tickAsync 不可用时退 tick() 同步版 + setImmediate 排空微任务 */
async function advanceTimers(t, ms) {
  const tm = t.mock.timers;
  if (ms != null && typeof tm.tickAsync === "function") { await tm.tickAsync(ms); return; }
  if (ms == null && typeof tm.runAllAsync === "function") { await tm.runAllAsync(); return; }
  if (ms != null) tm.tick(ms); else tm.runAll();
  for (let i = 0; i < 64; i++) await new Promise((r) => setImmediate(r));
}

test("订阅启停：want 开启即采样并按周期续采、want 关闭停表（mock timers）", async (t) => {
  let frames = 0, memCalls = 0, diskCalls = 0;
  const client = mod.createSysmonClient({
    onFrame: () => { frames++; },
    memFn: async () => { memCalls++; return { state: "ok", total: 1, used: 0, avail: 1, pct: 0 }; },
    diskFn: async () => { diskCalls++; return { state: "ok", vols: [] }; },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    client.setSubscribed(true);
    await advanceTimers(t);   // kick 首采 + 排程
    const firstFrames = frames;
    assert.ok(firstFrames >= 1, "订阅即出帧");
    assert.strictEqual(memCalls, 1);
    assert.strictEqual(diskCalls, 1);
    await advanceTimers(t, 5000);   // 一个 CPU/内存周期
    await advanceTimers(t);
    assert.ok(frames > firstFrames, "按周期续采");
    client.setSubscribed(false);   // want=0 停表（spec 验收项）
    const stoppedAt = frames;
    await advanceTimers(t, 60000);
    await advanceTimers(t);
    assert.strictEqual(frames, stoppedAt, "停表后不再采样");
  } finally {
    client.dispose();
  }
});

test("applyConfig 运行时改间隔立即按新配置重采；纯 want 抖动不重置", async (t) => {
  let memCalls = 0;
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => { memCalls++; return { state: "ok", total: 1, used: 0, avail: 1, pct: 0 }; },
    diskFn: async () => ({ state: "ok", vols: [] }),
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    client.setSubscribed(true);
    await advanceTimers(t);
    const base = memCalls;
    client.applyConfig({ intervalMs: 2000 }, undefined);   // 只改间隔：立即重采
    await advanceTimers(t);
    assert.ok(memCalls > base, "配置变化立即重采");
    const afterCfg = memCalls;
    client.setSubscribed(false);
    client.setSubscribed(true);   // want 抖动关再开：cfg 缺省不重置（applyConfig 未调用）
    await advanceTimers(t);
    assert.ok(memCalls >= afterCfg, "抖动后恢复采样");
  } finally {
    client.dispose();
  }
});

test("项目切换丢弃旧磁盘结果并重新采样", async () => {
  const pending = [];
  const frames = [];
  const client = mod.createSysmonClient({
    onFrame: (frame) => frames.push(frame),
    memFn: async () => ({ state: "ok" }),
    diskFn: (projectPath) => new Promise((resolve) => pending.push({ projectPath, resolve })),
  });
  try {
    client.applyConfig(null, "/a");
    client.setSubscribed(true);
    client.applyConfig(null, "/b");
    pending[0].resolve({ state: "ok", vols: [{ id: "/a" }] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pending[1].projectPath, "/b");
    assert.ok(frames.every((frame) => !frame.disk.vols.some((vol) => vol.id === "/a")));
    pending[1].resolve({ state: "ok", vols: [{ id: "/b" }] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(client.view().disk.vols[0].id, "/b");
  } finally { client.dispose(); }
});

test("项目路径集合切换丢弃旧结果并去重", async () => {
  const pending = [], frames = [];
  const client = mod.createSysmonClient({
    onFrame: frame => frames.push(frame),
    memFn: async () => ({ state: "ok" }),
    diskFn: (path, cfg, paths) => new Promise(resolve => pending.push({ paths, resolve })),
  });
  try {
    client.setProjectPaths(['/a', '/b', '/a']);
    client.setSubscribed(true);
    assert.deepEqual(pending[0].paths, ['/a', '/b']);
    client.setProjectPaths(['/b', '/c']);
    pending[0].resolve({ state: 'ok', vols: [{ id: '/a' }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(pending[1].paths, ['/b', '/c']);
    pending[1].resolve({ state: 'ok', vols: [{ id: '/c' }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(frames.every(frame => !frame.disk.vols.some(vol => vol.id === '/a')));
    assert.equal(client.view().disk.vols[0].id, '/c');
  } finally { client.dispose(); }
});

test("重新订阅后忽略上一代迟到内存结果", async () => {
  const pending = [], frames = [];
  const client = mod.createSysmonClient({
    onFrame: frame => frames.push(frame),
    memFn: () => new Promise(resolve => pending.push(resolve)),
    diskFn: async () => ({ state: 'ok', vols: [] }),
  });
  try {
    client.setSubscribed(true);
    client.setSubscribed(false);
    client.setSubscribed(true);
    pending[0]({ state: 'ok', total: 10, used: 9, pct: 90 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending.length, 2);
    assert.ok(frames.every(frame => frame.mem.pct !== 90));
    pending[1]({ state: 'ok', total: 10, used: 2, pct: 20 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(client.view().mem.pct, 20);
  } finally { client.dispose(); }
});

test("stat 探测：窗口内复用、超时释放槽位、连续超时拉黑", async () => {
  /* 注意：/stuck-sysmon-a 用例结束后在模块级 statState 黑名单挂 5 分钟，勿在其他用例复用该路径 */
  const fs = require("node:fs");
  const original = fs.promises.stat;
  let calls = 0;
  const pendingUnderlying = [];
  fs.promises.stat = () => { calls++; return new Promise((resolve) => pendingUnderlying.push(resolve)); };
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    /* 窗口内并发复用：两个调用共享同一次底层 stat */
    const p1 = I.statWithTimeout("/reuse-sysmon-test", 50);
    const p2 = I.statWithTimeout("/reuse-sysmon-test", 50);
    assert.equal(calls, 1, "在途复用不重发 uv 工作项");
    pendingUnderlying.pop()({ dev: 7 });
    assert.equal((await p1).dev, 7);
    assert.equal((await p2).dev, 7, "共享 pending 的并发调用同享结果");
    /* 超时即结算：槽位释放、重试允许新一轮底层调用。旧实现 pending 挂在底层 stat 上，
     * 永不结算的挂死目标会把 MAX_VOLS 名额耗尽（review 2026-11-28 收口，契约已改）。 */
    assert.equal(await I.statWithTimeout("/stuck-sysmon-a", 5), null);
    assert.equal(await I.statWithTimeout("/stuck-sysmon-a", 5), null);
    assert.equal(calls, 3, "首次超时后槽位已释放：重试发出第二次底层调用");
    assert.equal(await I.statWithTimeout("/stuck-sysmon-a", 50), null, "连续 2 次超时进黑名单");
    const before = calls;
    assert.equal(await I.statWithTimeout("/stuck-sysmon-a", 50), null, "黑名单内短路返回 null");
    assert.equal(calls, before, "黑名单拦截不新增 uv 工作项");
  } finally {
    clearTimeout(keepAlive);
    fs.promises.stat = original;
  }
});

test("逐指标 sampledAt：cpu/mem/disk 采样完成均携带毫秒时间戳（渲染端过期判定前提）", async () => {
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok", total: 1, used: 0, avail: 1, pct: 0 }),
    diskFn: async () => ({ state: "ok", vols: [{ id: "/a" }] }),
  });
  try {
    client.setSubscribed(true);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const view = client.view();
    assert.equal(typeof view.cpu.sampledAt, "number", "cpu sampledAt 缺失会废掉渲染端逐指标过期（变异 S3）");
    assert.equal(typeof view.mem.sampledAt, "number", "mem sampledAt 缺失同上");
    assert.equal(typeof view.disk.sampledAt, "number", "disk sampledAt 缺失同上");
  } finally { client.dispose(); }
});

test("已完成帧存在时切换项目：中间帧不得再带旧项目卷（lastDisk 立即失效）", async () => {
  const pending = [], frames = [];
  const client = mod.createSysmonClient({
    onFrame: (frame) => frames.push(frame),
    memFn: async () => ({ state: "ok" }),
    diskFn: (projectPath) => new Promise((resolve) => pending.push({ projectPath, resolve })),
  });
  try {
    client.applyConfig(null, "/a");
    client.setSubscribed(true);
    pending[0].resolve({ state: "ok", vols: [{ id: "/a" }] });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(client.view().disk.vols[0].id, "/a");
    client.applyConfig(null, "/b");   // 磁盘重采在途（pending[1] 未落）
    client.refreshNow();              // CPU 拍触发中间帧：disk 必须已是 loading 而非旧 /a 帧
    await new Promise((r) => setImmediate(r));
    const mid = frames.at(-1);
    assert.ok(!mid.disk.vols.some((v) => v.id === "/a"), "切项目即弃旧卷（变异 S2：lastDisk=null 不可省）");
    assert.equal(mid.disk.state, "loading");
    pending[1].resolve({ state: "ok", vols: [{ id: "/b" }] });
    await new Promise((r) => setImmediate(r));
    assert.equal(client.view().disk.vols[0].id, "/b");
  } finally { client.dispose(); }
});

test("setProjectPaths 超量截断为 32 条（与主进程入口上限对称）", async () => {
  const pending = [];
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok" }),
    diskFn: (path, cfg, paths) => new Promise((resolve) => pending.push({ paths, resolve })),
  });
  try {
    client.setProjectPaths(Array.from({ length: 40 }, (_, i) => "/p" + String(i + 1).padStart(2, "0")));
    client.setSubscribed(true);
    assert.equal(pending[0].paths.length, 32, "客户端侧仍钳 32（变异 S5）");
    assert.deepEqual(pending[0].paths.slice(0, 2), ["/p01", "/p02"], "截断保排序头部");
  } finally { client.dispose(); }
});

test("空闲态路径变更立即重采（不等下一拍）", async () => {
  const pending = [];
  const client = mod.createSysmonClient({
    onFrame: () => { },
    memFn: async () => ({ state: "ok" }),
    diskFn: (path, cfg, paths) => new Promise((resolve) => pending.push({ paths, resolve })),
  });
  try {
    client.setProjectPaths(["/a"]);
    client.setSubscribed(true);
    pending[0].resolve({ state: "ok", vols: [{ id: "/a" }] });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(pending.length, 1);
    client.setProjectPaths(["/b"]);
    assert.equal(pending.length, 2, "无在途采样时路径变更同步触发重采（变异 S9）");
    assert.deepEqual(pending[1].paths, ["/b"]);
  } finally { client.dispose(); }
});

test("已完成帧存在时经 setProjectPaths 切换：中间帧不得再带旧项目卷", async () => {
  const pending = [], frames = [];
  const client = mod.createSysmonClient({
    onFrame: (frame) => frames.push(frame),
    memFn: async () => ({ state: "ok" }),
    diskFn: (path, cfg, paths) => new Promise((resolve) => pending.push({ paths, resolve })),
  });
  try {
    client.setProjectPaths(["/a"]);
    client.setSubscribed(true);
    pending[0].resolve({ state: "ok", vols: [{ id: "/a" }] });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(client.view().disk.vols[0].id, "/a");
    client.setProjectPaths(["/b"]);   // 磁盘重采在途
    client.refreshNow();              // CPU 拍触发中间帧：disk 必须已是 loading 而非旧 /a 帧
    await new Promise((r) => setImmediate(r));
    const mid = frames.at(-1);
    assert.ok(!mid.disk.vols.some((v) => v.id === "/a"), "setProjectPaths 同样立即弃旧卷（变异 M9a）");
    assert.equal(mid.disk.state, "loading");
    pending[1].resolve({ state: "ok", vols: [{ id: "/b" }] });
    await new Promise((r) => setImmediate(r));
    assert.equal(client.view().disk.vols[0].id, "/b");
  } finally { client.dispose(); }
});

test("pickVolumes 上限随项目数扩容（多项目单例帧装下全部映射卷）", async () => {
  const many = Array.from({ length: 20 }, (_, i) => vol("/v" + String(i).padStart(2, "0")));
  const expanded = await I.pickVolumes(many, "linux", "", { systemVol: true, projectVol: false }, null, 15);
  assert.strictEqual(expanded.length, 15, "maxVolumes 参数生效（变异 S10）");
  const capped = await I.pickVolumes(many, "linux", "", { systemVol: true, projectVol: false });
  assert.strictEqual(capped.length, I.LIMITS.MAX_VOLS, "缺省仍钳 MAX_VOLS");
});

test("同设备多个挂载点优先选择项目路径所属的挂载点", { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs'), original = fs.promises.stat;
  const mounts = [{ mount: '/mnt/data' }, { mount: '/var/lib/longer-mount' }];
  fs.promises.stat = async () => ({ dev: 42 });
  try {
    assert.equal(await I.resolveProjectMount(mounts, '/mnt/data/project'), mounts[0]);
    assert.equal(await I.resolveProjectMount(mounts, '/ambiguous/project'), null);
  } finally { fs.promises.stat = original; }
});

test("仅启用 CPU 时不调用内存与磁盘采样", async () => {
  let memCalls = 0, diskCalls = 0;
  const client = mod.createSysmonClient({
    memFn: async () => { memCalls++; return { state: "ok" }; },
    diskFn: async () => { diskCalls++; return { state: "ok", vols: [] }; },
  });
  try {
    client.applyConfig({ metrics: { cpu: true, mem: false, disk: false } });
    client.setSubscribed(true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(memCalls, 0);
    assert.equal(diskCalls, 0);
  } finally { client.dispose(); }
});

test("仅改变展示配置不会重新采样", async () => {
  let calls = 0;
  const client = mod.createSysmonClient({
    memFn: async () => { calls++; return { state: "ok" }; },
    diskFn: async () => ({ state: "ok", vols: [] }),
  });
  try {
    client.setSubscribed(true);
    await new Promise((resolve) => setImmediate(resolve));
    client.applyConfig({ format: "minimal", warnColors: false }, "");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
  } finally { client.dispose(); }
});

test("切换磁盘采样需求不重采 CPU 或内存", async () => {
  let memCalls = 0, diskCalls = 0;
  const client = mod.createSysmonClient({
    memFn: async () => { memCalls++; return { state: 'ok' }; },
    diskFn: async () => { diskCalls++; return { state: 'ok', vols: [] }; },
  });
  try {
    client.applyConfig({ metrics: { cpu: true, mem: true, disk: false } });
    client.setSubscribed(true);
    await new Promise(resolve => setImmediate(resolve));
    client.applyConfig({ metrics: { cpu: true, mem: true, disk: true } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(memCalls, 1);
    assert.equal(diskCalls, 1);
  } finally { client.dispose(); }
});

test("仅启用 CPU 不重采已启用的内存", async () => {
  let memCalls = 0;
  const client = mod.createSysmonClient({ memFn: async () => { memCalls++; return { state: 'ok' }; }, diskFn: async () => ({ state: 'ok', vols: [] }) });
  try {
    client.applyConfig({ metrics: { cpu: false, mem: true, disk: false } });
    client.setSubscribed(true);
    await new Promise(resolve => setImmediate(resolve));
    client.applyConfig({ metrics: { cpu: true, mem: true, disk: false } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(memCalls, 1);
  } finally { client.dispose(); }
});

test("apfsContainerOf/markDarwinContainer：同 diskN 前缀标共享、容量相同不作为判据（v362）", () => {
  const { apfsContainerOf, markDarwinContainer } = mod._internals;
  assert.equal(apfsContainerOf("/dev/disk3s1s1"), "disk3");
  assert.equal(apfsContainerOf("/dev/disk3s5"), "disk3");
  assert.equal(apfsContainerOf("/dev/disk12s2"), "disk12");
  assert.equal(apfsContainerOf("/dev/disk3"), null);   // 无 slice 后缀不判（非卷设备）
  assert.equal(apfsContainerOf(""), null);
  // / + Data 同容器 → 双双标注（firmlink 双卷共享容器空间，statfs 同源）
  const a = [{ mount: "/", dev: "/dev/disk3s1s1" }, { mount: "/System/Volumes/Data", dev: "/dev/disk3s5" }];
  markDarwinContainer(a);
  assert.equal(a[0].container, "disk3");
  assert.equal(a[1].container, "disk3");
  // 设备不同容器（外置独立盘与系统盘容量巧合相同）→ 不标（容量相同不作为判据）
  const b = [{ mount: "/", dev: "/dev/disk3s1s1" }, { mount: "/System/Volumes/Data", dev: "/dev/disk5s1" }];
  markDarwinContainer(b);
  assert.equal(b[0].container, undefined);
  assert.equal(b[1].container, undefined);
  // 缺 Data 卷（systemVol 关）→ 不标
  const c1 = [{ mount: "/", dev: "/dev/disk3s1s1" }];
  markDarwinContainer(c1);
  assert.equal(c1[0].container, undefined);
  // 设备名无 diskN 模式（未来形态/非常规）→ 保守不标（前端保留两行真实容量）
  const d = [{ mount: "/", dev: "weirdfs://root" }, { mount: "/System/Volumes/Data", dev: "weirdfs://data" }];
  markDarwinContainer(d);
  assert.ok(!("container" in d[0]), "无 diskN 模式不标（strict：null 冒充 undefined 也算标了）");
  assert.ok(!("container" in d[1]));
  // dev 缺失/null 健壮性（statfs 枚举源异常）
  const e2 = [{ mount: "/", dev: null }, { mount: "/System/Volumes/Data", dev: null }];
  markDarwinContainer(e2);
  assert.ok(!("container" in e2[0]));
  // 设备名无 slice 后缀（整盘/RAM disk 挂载）→ 正则要求 s → 不标
  const f = [{ mount: "/", dev: "/dev/disk3" }, { mount: "/System/Volumes/Data", dev: "/dev/disk3" }];
  markDarwinContainer(f);
  assert.ok(!("container" in f[0]));
});

/* ---------- F-01 规则 29（specs/perf-lag-reduction.md）：隐藏档、swap 缓存、隔拍 ---------- */
const settleMicrotasks = () => new Promise((r) => setImmediate(r));
const memStub = (counter) => async () => { counter.n++; return { state: "ok", total: 1, used: 0, avail: 1, pct: 0 }; };

test("rule 29：全部窗口隐藏时 CPU/内存链放宽到 max(intervalMs, 30000)，恢复可见立即补采一拍", async (t) => {
  const a = { n: 0 }, b = { n: 0 };
  const client = mod.createSysmonClient({ onFrame: () => { }, memFn: memStub(a), diskFn: async () => ({ state: "ok", vols: [] }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    client.applyConfig({ intervalMs: 5000 });
    client.setSubscribed(true);
    await advanceTimers(t);
    assert.strictEqual(a.n, 1, "订阅首采");
    client.setHidden(true);
    await advanceTimers(t, 29999); await settleMicrotasks();
    assert.strictEqual(a.n, 1, "隐藏档：30s 内不重采（可见档本应 5s 一拍）");
    await advanceTimers(t, 1); await settleMicrotasks();
    assert.strictEqual(a.n, 2, "隐藏档：恰 max(5000, 30000) 一拍");
    client.applyConfig({ intervalMs: 60000 });          // 改间隔立即重采一次，之后仍按 60s（隐藏档只抬下限）
    await settleMicrotasks();
    assert.strictEqual(a.n, 3);
    await advanceTimers(t, 59999); await settleMicrotasks();
    assert.strictEqual(a.n, 3, "intervalMs > 30000 时隐藏档保持 60000");
    await advanceTimers(t, 1); await settleMicrotasks();
    assert.strictEqual(a.n, 4);
    client.setHidden(false);                             // 恢复可见：不等下一拍
    await settleMicrotasks();
    assert.strictEqual(a.n, 5, "恢复可见立即补采一拍");
    await advanceTimers(t, 59999); await settleMicrotasks();
    assert.strictEqual(a.n, 5, "之后回到可见档 cfg.intervalMs（60000）");
    await advanceTimers(t, 1); await settleMicrotasks();
    assert.strictEqual(a.n, 6);
    /* 隐藏态下才订阅的采样器直接进隐藏档 */
    const late = mod.createSysmonClient({ onFrame: () => { }, memFn: memStub(b), diskFn: async () => ({ state: "ok", vols: [] }) });
    try {
      late.applyConfig({ intervalMs: 5000 });
      late.setHidden(true);
      late.setSubscribed(true);
      await advanceTimers(t); await settleMicrotasks();
      assert.strictEqual(b.n, 1);
      await advanceTimers(t, 29999); await settleMicrotasks();
      assert.strictEqual(b.n, 1, "隐藏态订阅：首采之后 30s 内不重采");
      await advanceTimers(t, 1); await settleMicrotasks();
      assert.strictEqual(b.n, 2);
    } finally { late.dispose(); }
    assert.strictEqual(I.LIMITS.HIDDEN_MIN_MS, 30000);
  } finally {
    client.dispose();
  }
});

test("rule 29：子进程派生的内存指标隔拍计算，os.* 廉价指标（CPU）每拍照旧；tooltip 按需刷新立即真采", async (t) => {
  const counter = { n: 0 };
  let cpuCalls = 0, lastMemArg = "unset";
  const os = require("node:os");
  const realCpus = os.cpus;
  os.cpus = () => { cpuCalls++; return realCpus(); };
  let client;
  try {
    client = mod.createSysmonClient({
      onFrame: () => { }, memTickDivisor: 2,   // 显式隔拍（缺省档位：注入替身的测试为 1，生产按平台）
      memFn: async (arg) => { counter.n++; lastMemArg = arg; return { state: "ok", total: 1, used: 0, avail: 1, pct: 0 }; },
      diskFn: async () => ({ state: "ok", vols: [] }),
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    client.applyConfig({ intervalMs: 5000 });
    client.setSubscribed(true);
    await advanceTimers(t); await settleMicrotasks();
    assert.strictEqual(counter.n, 1, "首拍真采");
    const cpu0 = cpuCalls;
    await advanceTimers(t, 5000); await settleMicrotasks();
    assert.strictEqual(counter.n, 1, "第 2 拍：隔拍，沿用 lastMem");
    assert.strictEqual(cpuCalls, cpu0 + 1, "CPU（os.cpus）每拍都算");
    await advanceTimers(t, 5000); await settleMicrotasks();
    assert.strictEqual(counter.n, 2, "第 3 拍：真采");
    assert.strictEqual(cpuCalls, cpu0 + 2);
    assert.strictEqual(lastMemArg, undefined, "常规采样不带按需刷新参数");
    client.refreshNow(); await settleMicrotasks();
    assert.strictEqual(counter.n, 3, "tooltip 打开：立即真采");
    assert.deepStrictEqual(lastMemArg, { forceSwap: true }, "并绕过 swap 缓存一次");
    assert.strictEqual(I.LIMITS.SWAP_CACHE_MS, 60000);
  } finally {
    os.cpus = realCpus;
    if (client) client.dispose();
  }
});

test("rule 29：macOS swap 读数 60s 内不重复派生子进程；按需刷新绕过一次；失败不缓存", async (t) => {
  const cp = require("child_process");
  const realExec = cp.execFile;
  const modPath = require.resolve("../sysmon-client.cjs");
  const saved = require.cache[modPath];
  const calls = [];
  let reply = "total = 3072.00M used = 2101.25M free = 970.75M", fail = false;
  /* 模块在加载期解构捕获 execFile：行为开关必须做在同一个替身里，不能事后换函数 */
  cp.execFile = (cmd, args, opts, cb) => {
    calls.push(cmd + " " + args.join(" "));
    if (fail) cb(new Error("boom"), "", "");
    else cb(null, cmd === "sysctl" ? reply : "", "");
  };
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  try {
    delete require.cache[modPath];                       // execFile 在模块加载期被解构捕获：换一份新实例吃替身
    const fresh = require("../sysmon-client.cjs");
    const readSwap = fresh._internals.readSwap;
    const first = await readSwap();
    assert.deepStrictEqual(first, { total: 3072 * 1024 * 1024, used: Math.round(2101.25 * 1024 * 1024) });
    await readSwap(); await readSwap();
    assert.deepStrictEqual(calls, ["sysctl -n vm.swapusage"], "60s 内三次读取只派生一次 sysctl");
    t.mock.timers.tick(59999);
    await readSwap();
    assert.strictEqual(calls.length, 1, "59.999s 仍命中缓存");
    t.mock.timers.tick(1);
    assert.deepStrictEqual(await readSwap(), first);
    assert.strictEqual(calls.length, 2, "满 60s 重新派生");
    await readSwap(true);
    assert.strictEqual(calls.length, 3, "tooltip 按需刷新绕过缓存");
    reply = "";                                          // 无 error 但解析不出：缓存 null
    t.mock.timers.tick(60000);                           // 按需刷新刷新过缓存戳：此刻已满 60s
    assert.strictEqual(await readSwap(), null);
    assert.strictEqual(calls.length, 4, "过期后重新派生一次");
    await readSwap();
    assert.strictEqual(calls.length, 4, "解析失败的 null 同样缓存到 60s");
    fail = true;                                         // 子进程失败：按无值降级，且不缓存
    t.mock.timers.tick(60000);
    assert.strictEqual(await readSwap(), null, "子进程失败按无值降级");
    const n = calls.length;
    await readSwap();
    assert.strictEqual(calls.length, n + 1, "失败不缓存：下一次照常重试");
  } finally {
    cp.execFile = realExec;
    delete require.cache[modPath];
    if (saved) require.cache[modPath] = saved;
  }
});

/* ---------- review 01（主进程采集器审查）修复回归 ---------- */

const RC_RELAY = globalThis.__zusageResmon;
const RC_EL_SEAM = RC_RELAY && RC_RELAY.electron;
const rcSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function evStub() {
  return {
    count: 0, percentile: () => 5000000, max: 8000000, enables: 0, disables: 0,
    enable() { this.enables++; }, disable() { this.disables++; }, reset() { this.count = 0; },
  };
}
function evSeize(stub) {
  const ev = RC_EL_SEAM && RC_EL_SEAM.ev;
  assert.ok(ev, "RC_EV 未挂到 __zusageResmon.electron.ev 注入缝");
  const prev = { h: ev.h, enabled: ev.enabled };
  ev.h = stub; ev.enabled = false;
  return () => { ev.h = prev.h; ev.enabled = prev.enabled; };
}
function rcClient(collectors, onFrame, extra) {
  return mod.createSysmonClient(Object.assign({
    onFrame, log: () => { },
    memFn: async () => ({ state: "ok", total: 16, used: 8, avail: 8, pct: 50 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
    collectors,
  }, extra || {}));
}
const RC_CFG_MIN = { metrics: { cpu: false, mem: false, disk: false } };
function rcRc(metrics, scopes, intervals, details) {
  return { proto: 2, metrics, scopes, intervals: intervals || {}, details: details === true };
}
/* mock 定时器与 runOne 的微任务链不共享事件循环节拍：先排空微任务让采集落样并重排组定时器，
 * 再按组间隔步进 tick——同步大步 sweep 会在采集器微任务解析前触发其超时定时器（假 timeout）。 */
async function rcDrain(n) {
  for (let i = 0; i < (n || 32); i++) await new Promise((r) => setImmediate(r));
}
async function rcAdvance(t, totalMs, stepMs) {
  const step = stepMs || 2000;
  for (let gone = 0; gone < totalMs; gone += step) {
    t.mock.timers.tick(step);
    await rcDrain(8);
  }
}

test("review M-1：直方图随订阅闸启停——订阅 enable、重复订阅不重复 enable、退订 disable、采集拍只读", async () => {
  const stub = evStub();
  const restore = evSeize(stub);
  let runs = 0;
  const collectors = [{ key: "cpu:electron", group: "sys", timeoutMs: 1000, run: async () => { runs++; return { state: "ok", unit: "percent", value: 1 }; } }];
  const client = rcClient(collectors, () => { });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["cpu"], ["electron"]) }));
    client.setSubscribed(true);
    assert.equal(RC_EL_SEAM.ev.enabled, true, "订阅且需要 cpu:electron → enable");
    assert.equal(stub.enables, 1, "只 enable 一次");
    client.setSubscribed(true);   // 重复订阅 no-op
    assert.equal(stub.enables, 1, "重复订阅不重复 enable");
    for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
    assert.ok(runs >= 1, "采集拍正常运行");
    assert.equal(stub.enables, 1, "采集拍只读，不重复 enable");
    client.setSubscribed(false);
    assert.equal(RC_EL_SEAM.ev.enabled, false, "退订必须 disable（不能靠采集拍惰性停用）");
    assert.equal(stub.disables, 1, "disable 恰好一次");
  } finally { client.dispose(); restore(); }
});

test("review M-1：dispose 即停直方图、热换旧实例不残留 enabled 直方图", () => {
  const stub = evStub();
  const restore = evSeize(stub);
  const mk = () => rcClient([{ key: "cpu:electron", group: "sys", timeoutMs: 1000, run: async () => ({ state: "ok", unit: "percent", value: 1 }) }], () => { });
  try {
    const a = mk();
    a.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["cpu"], ["electron"]) }));
    a.setSubscribed(true);
    assert.equal(RC_EL_SEAM.ev.enabled, true, "旧实例订阅期间 enable");
    a.dispose();   // 热换等价面：旧实例销毁
    assert.equal(RC_EL_SEAM.ev.enabled, false, "dispose 后不残留 enabled 直方图（uv 句柄须释放）");
    assert.equal(stub.disables, 1);
    const b = mk();
    b.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["cpu"], ["electron"]) }));
    b.setSubscribed(true);
    assert.equal(RC_EL_SEAM.ev.enabled, true, "新实例按需重新 enable");
    assert.equal(stub.enables, 2, "跨实例恰好两次 enable");
    b.dispose();
    assert.equal(RC_EL_SEAM.ev.enabled, false);
  } finally { restore(); }
});

test("review m-2：memory:system source 按实际采集路径标注（平台分支）", async () => {
  const prevPlatform = RC_EL_SEAM.platform;
  try {
    for (const [plat, want] of [["linux", "procfs"], ["win32", "os.totalmem"], ["darwin", "vm_stat"]]) {
      RC_EL_SEAM.platform = plat;
      const client = rcClient([], () => { });
      try {
        client.applyConfig({ metrics: { cpu: false, mem: true, disk: false }, rc: rcRc(["memory"], ["system"]) });
        client.setSubscribed(true);
        for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
        const s = client.samples()["memory:system"];
        assert.ok(s && s.state === "ok", plat + ": 样本应存在");
        assert.equal(s.source, want, plat + ": source 如实标注采集路径");
      } finally { client.dispose(); }
    }
    RC_EL_SEAM.platform = "sunos";
    const client = rcClient([], () => { });
    try {
      client.applyConfig({ metrics: { cpu: false, mem: true, disk: false }, rc: rcRc(["memory"], ["system"]) });
      client.setSubscribed(true);
      for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
      const s = client.samples()["memory:system"];
      assert.equal(s.source, undefined, "未知平台不写来源（不冒充）");
    } finally { client.dispose(); }
  } finally { RC_EL_SEAM.platform = prevPlatform; }
});

test("review m-3：capabilities() 不消耗帧 seq", async () => {
  const frames = [];
  const collectors = [{ key: "network:plugin", group: "net", timeoutMs: 1000, run: async () => ({ state: "ok", quality: "partial", unit: "bytes/s", value: 1 }) }];
  const client = rcClient(collectors, (f) => frames.push(f));
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["network"], ["plugin"]) }));
    client.setSubscribed(true);
    for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
    const seq1 = frames.at(-1).v2.seq;
    assert.ok(seq1 >= 1, "正式帧推进 seq");
    const caps = client.capabilities();
    assert.ok(caps && caps["network:plugin"], "能力表返回");
    client.capabilities();
    client.refreshNow();
    let seq2 = seq1;
    for (let i = 0; i < 200 && seq2 <= seq1; i++) {   // 合并冲刷窗口（≤500ms）内等下一正式帧
      await rcSleep(5);
      seq2 = frames.at(-1).v2.seq;
    }
    assert.equal(seq2, seq1 + 1, "两次诊断读取后下一帧 seq 只前进 1（诊断不得消耗 seq）");
  } finally { client.dispose(); }
});

test("review G1：退订后 V2 采集组停采、不再发帧；重订阅同步起采", async () => {
  let calls = 0;
  const frames = [];
  const collectors = [{ key: "network:plugin", group: "net", timeoutMs: 1000, run: async () => { calls++; return { state: "ok", quality: "partial", unit: "bytes/s", value: 1 }; } }];
  const client = rcClient(collectors, (f) => frames.push(f));
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["network"], ["plugin"], { net: 2000 }) }));
    client.setSubscribed(true);
    for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
    assert.ok(calls >= 1, "订阅即起采");
    const baseCalls = calls, baseFrames = frames.length;
    client.setSubscribed(false);
    client.setSubscribed(true);   // 立即重订阅：不得因残留组定时器推迟首采
    for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
    assert.ok(calls >= baseCalls + 1, "重订阅立即恢复首采（残留定时器会让 syncExtras 误判组仍在跑）");
    client.setSubscribed(false);
    const quietCalls = calls, quietFrames = frames.length;
    await rcSleep(2400);   // 跨一个组周期
    assert.equal(calls, quietCalls, "退订后跨组周期不再调用采集器");
    assert.equal(frames.length, quietFrames, "退订后不再发帧");
  } finally { client.dispose(); }
});

test("review G2：unavailable 的 retryMs 延长重探按给定间隔排定；error 走退避重试", async (t) => {
  let callsA = 0, callsB = 0;
  const collectors = [
    { key: "network:plugin", group: "net", timeoutMs: 36000000, run: async () => { callsA++; return { state: "unavailable", reason: "gone", retryMs: 600000 }; } },
    { key: "diskIo:plugin", group: "net", timeoutMs: 36000000, run: async () => { callsB++; return { state: "error", reason: "boom" }; } },
  ];
  const client = rcClient(collectors, () => { });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["network", "diskIo"], ["plugin"], { net: 2000 }) }));
    client.setSubscribed(true);
    await rcDrain();   // 首拍落样并重排组定时器（不 sweep：不触发在途超时定时器）
    assert.equal(callsA, 1, "首拍各采一次");
    assert.equal(callsB, 1, "首拍各采一次");
    await rcAdvance(t, 6000);
    assert.equal(callsA, 1, "retryMs=600s：600s 内跳过重探（删 nextAt 赋值会每拍重跑）");
    assert.equal(callsB, 2, "error 无 retryMs：4s 退避后恰好重试一次");
    await rcAdvance(t, 600000);
    assert.equal(callsA, 2, "retryMs 到期恢复重探");
  } finally { client.dispose(); }
});

test("review G3：连续失败退避封顶 300000ms（小间隔组指数封 128s、大间隔组被 cap 压到 5 分钟）", async (t) => {
  let netCalls = 0, battCalls = 0;
  const collectors = [
    { key: "network:plugin", group: "net", timeoutMs: 36000000, run: async () => { netCalls++; return { state: "error", reason: "boom" }; } },
    { key: "battery:system", group: "batt", timeoutMs: 36000000, run: async () => { battCalls++; return { state: "error", reason: "boom" }; } },
  ];
  const client = rcClient(collectors, () => { });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["network", "battery"], ["plugin", "system"], { net: 2000, batt: 600000 }) }));
    client.setSubscribed(true);
    await rcDrain();   // 首拍落样（timeoutMs 特大：同步 sweep 不会抢先触发超时定时器）
    await rcAdvance(t, 3600000);
    assert.ok(netCalls >= 20 && netCalls <= 60, "net 组退避指数封 128s：1h 内 " + netCalls + " 次（cap 缩到 3s 会 ~1200 次）");
    assert.ok(battCalls >= 6 && battCalls <= 12, "batt 组 600s 间隔被 300s cap 压制：1h 内 " + battCalls + " 次（去 cap 只有 ~3 次）");
  } finally { client.dispose(); }
});

test("pnet 组（specs/app-scope-process-tree.md）：应用范围的进程级网络独立成组，10 秒一拍，不拖慢 net 组；多窗并集取最小", async (t) => {
  let net = 0, pnet = 0;
  const collectors = [
    { key: "network:system", group: "net", timeoutMs: 1000, run: async () => { net++; return { state: "ok", unit: "bytes/s", values: { rx: 1, tx: 1 } }; } },
    { key: "network:electron", group: "pnet", timeoutMs: 9000, run: async () => { pnet++; return { state: "ok", quality: "partial", unit: "bytes/s", values: { rx: 1, tx: 1 } }; } },
  ];
  assert.deepEqual(I.RC_GROUPS.pnet, [10000, 60000, 10000]);
  assert.ok(I.RC_EXTRA_GROUPS.includes("pnet"), "独立组：nettop 单次约 5 秒，放进 net 组会把 2 秒一拍的系统网络拖成 7 秒");
  assert.equal(mod.normalizeRc({ proto: 2, metrics: ["network"], scopes: ["electron"], intervals: { pnet: 1000 } }).intervals.pnet, 10000, "下限 10 秒");
  assert.equal(mod.normalizeRc({ proto: 2, metrics: ["network"], scopes: ["electron"], intervals: { pnet: 999999 } }).intervals.pnet, 60000, "上限 60 秒");
  assert.deepEqual(mod.unionRc([
    { proto: 2, metrics: ["network"], scopes: ["electron"], intervals: { pnet: 20000 } },
    { proto: 2, metrics: ["network"], scopes: ["electron"], intervals: { pnet: 10000 } },
  ]).intervals, { pnet: 10000 }, "多窗取最小");
  const client = rcClient(collectors, () => { });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["network"], ["system", "electron"], { net: 2000 }) }));
    client.setSubscribed(true);
    await rcDrain();
    assert.equal(net, 1, "首拍各采一次");
    assert.equal(pnet, 1, "首拍各采一次");
    assert.equal(client.samples()["network:electron"].sampleIntervalMs, 10000, "样本如实标注自己的周期");
    assert.equal(client.samples()["network:system"].sampleIntervalMs, 2000);
    await rcAdvance(t, 20000);
    assert.equal(net, 11, "net 组照常 2 秒一拍（首拍 + 20 秒内 10 拍），不受 pnet 组影响");
    assert.ok(pnet >= 2 && pnet <= 3, "pnet 组约 10 秒一拍：" + pnet + "（并进 net 组会是 11）");
    client.setSubscribed(false);
    const quietNet = net, quietPnet = pnet;
    await rcAdvance(t, 20000);
    assert.equal(net, quietNet, "退订后两组都停");
    assert.equal(pnet, quietPnet, "退订后两组都停");
  } finally { client.dispose(); }
});

test("review G4：cfg.rc 缺席时帧不带 v2 键（旧渲染端兼容前提）", async () => {
  const frames = [];
  const client = rcClient([], (f) => frames.push(f));
  try {
    client.applyConfig({ metrics: { cpu: false, mem: true, disk: false } });   // 无 rc 块 → 纯 V1
    client.setSubscribed(true);
    for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r));
    assert.ok(frames.length >= 1, "V1 链照常出帧");
    for (const f of frames) {
      assert.ok(!("v2" in f), "rc 缺席帧不得带 v2");
      assert.deepEqual(Object.keys(f).sort(), ["cpu", "disk", "mem", "ts", "v"], "V1 信封形状不变");
    }
  } finally { client.dispose(); }
});

/* ---------- rcDelta 双时钟差分门（D02/D09）：伪 clock 序列纯函数注入，不碰真实系统时钟。
 * 返回值即速率分母（单调毫秒）；任何异常一律 null，调用方重建基线记 loading——不填 0、
 * 不出负数、不产假尖峰（规格见 specs/resource-metrics.md）。 ---------- */
test("rcDelta 双时钟差分门：正常差分、缺基线、零窗、单调倒退与 NaN 时钟", () => {
  const clk = (mono, wall) => ({ monoMs: mono, wallMs: wall });
  /* 正常：两钟同步前进 → 返回单调差分本身 */
  assert.strictEqual(I.rcDelta(clk(1000, 1000), clk(6000, 6000), 5000), 5000);
  /* 墙钟小幅漂移（0.5 倍容差内）不拦截，仍按单调差分结算 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(5000, 4800), 5000), 5000);
  /* 缺 prev / 缺 cur → null（首拍由调用方建基线） */
  assert.strictEqual(I.rcDelta(null, clk(6000, 6000), 5000), null);
  assert.strictEqual(I.rcDelta(clk(1000, 1000), null, 5000), null);
  /* 同拍（单调差 0）与单调钟倒退 → null：零窗不冒充 0 速率 */
  assert.strictEqual(I.rcDelta(clk(1000, 1000), clk(1000, 1000), 5000), null);
  assert.strictEqual(I.rcDelta(clk(6000, 6000), clk(1000, 1000), 5000), null);
  /* 时钟字段 NaN → 差分 NaN，!(NaN>0) → null */
  assert.strictEqual(I.rcDelta(clk(NaN, 1000), clk(6000, 6000), 5000), null);
});

test("rcDelta 双时钟差分门：墙钟回拨、墙钟停走、睡眠唤醒与 intervalMs 兜底", () => {
  const clk = (mono, wall) => ({ monoMs: mono, wallMs: wall });
  /* 墙钟回拨（wall 差为负）→ null */
  assert.strictEqual(I.rcDelta(clk(1000, 10000), clk(6000, 5000), 5000), null);
  /* 墙钟停走（wall 前进 < 0.5×mono，如墙钟冻结）→ null：两钟不一致不冒充正常窗口 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(10000, 1000), 5000), null);
  /* 睡眠唤醒：墙钟大幅前进而单调钟几乎没走（wall > 3×interval 且 wall > 2×mono+1000）→ null，
   * 调用方重建基线——睡眠期计数器没涨，按墙钟差分会算出假尖峰 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(2000, 30 * 60000), 5000), null);
  /* 声明更大 interval（wall 恰为 3×interval，不大于）→ 不判睡眠，按真实单调窗结算 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(2000, 3 * 60000), 60000), 2000);
  /* intervalMs 为 0 / 负数 / NaN → 兜底 5000，与缺省同判 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(2000, 30 * 60000), 0), null);
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(2000, 30 * 60000), -1), null);
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(2000, 30 * 60000), NaN), null);
  /* 边界：wall 恰为 3×interval（不大于）不判睡眠；真实长停顿（两钟同步走满）返回真实单调差分，
   * 速率按真实窗口摊薄，不产尖峰假值 */
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(15000, 15000), 5000), 15000);
  assert.strictEqual(I.rcDelta(clk(0, 0), clk(8000, 8200), 5000), 8000);
});

test("mkSample / rcClean：NaN 与 Infinity 清洗为 null 不入帧", () => {
  const s = I.mkSample("cpu", "system", { state: "ok", value: NaN, values: { a: NaN, b: Infinity, c: 3 }, detail: { d: -Infinity } });
  assert.strictEqual(s.value, null);
  assert.strictEqual(s.values.a, null);
  assert.strictEqual(s.values.b, null);
  assert.strictEqual(s.values.c, 3);
  assert.strictEqual(s.detail.d, null);
});

/* ---------- 首轮审查漏网变异补强 ---------- */
test("normalizeRc：每个采集组的间隔上下限都钳制（不只进程网络一组）", () => {
  for (const g of Object.keys(I.RC_GROUPS)) {
    const lo = I.RC_GROUPS[g][0], hi = I.RC_GROUPS[g][1], dflt = I.RC_GROUPS[g][2];
    const norm = (v) => mod.normalizeRc({ proto: 2, metrics: ["cpu"], scopes: ["system"], intervals: { [g]: v } }).intervals[g];
    assert.equal(norm(1), lo, g + " 下限");
    assert.equal(norm(1e12), hi, g + " 上限");
    assert.equal(norm(dflt + 1), dflt + 1, g + " 窗内原样");
    assert.equal(norm(0), undefined, g + " 非正数不采纳");
  }
});

test("mkSample：retryMs 封顶 1 小时；数组每层至多 64 项、字符串截 128、深度 ≤ 4", () => {
  const s = I.mkSample("cpu", "system", { state: "unavailable", reason: "x", retryMs: 1e12,
    values: { a: Array.from({ length: 100 }, (_, i) => i), s: "q".repeat(300), nested: { b: Array.from({ length: 70 }, () => 1) } },
    detail: { d: Array.from({ length: 70 }, () => 1) } });
  assert.equal(s.retryMs, 3600000, "retryMs 封顶 3600000");
  assert.equal(s.values.a.length, 64);
  assert.equal(s.values.nested.b.length, 64, "嵌套层同样封顶");
  assert.equal(s.values.s.length, 128);
  assert.equal(s.detail.d.length, 64);
  assert.deepEqual(I.rcClean([[[[[1]]]]], 0), [[[[null]]]], "第 4 层以下不再下钻");
  assert.equal(I.mkSample("cpu", "system", { state: "ok", retryMs: 60000 }).retryMs, 60000, "窗内原样");
});

test("statfsWithTimeout：同一挂载连续 2 次超时进 5 分钟黑名单，期内不再发底层调用", async () => {
  const fsp = require("fs").promises;
  const real = fsp.statfs;
  let calls = 0;
  fsp.statfs = () => { calls++; return new Promise(() => { }); };   // 永不结算（断连网络盘）
  const mount = "/stuck-statfs-" + process.pid;
  try {
    assert.equal(await I.statfsWithTimeout(mount, 5), null);
    assert.equal(await I.statfsWithTimeout(mount, 5), null);
    assert.equal(calls, 2);
    assert.equal(await I.statfsWithTimeout(mount, 50), null);
    assert.equal(calls, 2, "黑名单内短路返回 null：不再排 uv 工作项");
    const other = "/stuck-statfs-other-" + process.pid;
    assert.equal(await I.statfsWithTimeout(other, 5), null);
    assert.equal(calls, 3, "黑名单按挂载点隔离，不连累别的卷");
  } finally { fsp.statfs = real; }
});

test("macOS 内存口径：active+wired+compressor 超过物理总量时已用钳到总量（不报 >100%）", () => {
  const total = require("os").totalmem(), page = 16384;
  const half = Math.ceil(total / page);   // 两倍于物理内存的页数
  const swap = { total: 4 * 1024 * 1024 * 1024, used: 1024 * 1024 * 1024 };
  const over = I.memFromVmStat({ pageSize: page, active: half, wired: 100, compressor: 0 }, swap);
  assert.equal(over.state, "ok");
  assert.equal(over.used, total, "钳到物理总量");
  assert.equal(over.avail, 0);
  assert.equal(over.pct, 100);
  assert.equal(over.wired, 100 * page);
  assert.equal(over.swap_total, swap.total);
  const normal = I.memFromVmStat({ pageSize: page, active: 1000, wired: 100, compressor: 50 }, null);
  assert.equal(normal.used, 1150 * page, "窗内原样：active + wired + compressor");
  assert.equal(normal.avail, total - 1150 * page);
  assert.equal(normal.swap_total, null, "无 swap 读数 → null，不是 0");
});

test("caps 不随订阅收窄（2026-11-30 复审，specs §4.2）：收窄范围后静态声明与已采样本的能力恒全量进帧", async () => {
  const collected = [];
  const collectors = [
    { key: "cpu:system", group: "sys", timeoutMs: 1000, run: async () => ({ state: "ok", quality: "partial", unit: "percent", value: 12 }) },
  ];
  const client = rcClient(collectors, (f) => collected.push(f));
  try {
    // 先三范围全量采一拍；再收窄到 system，caps 不得丢键
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["cpu"], ["system", "electron", "plugin"]) }));
    client.setSubscribed(true);
    await rcDrain(16);
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["cpu"], ["system"]) }));
    await rcDrain(16);
    const frame = collected.at(-1);
    assert.ok(frame && frame.v2, "V2 帧在场");
    assert.deepEqual(Object.keys(frame.v2.s).filter((k) => k.indexOf(":electron") >= 0 || k.indexOf(":plugin") >= 0), [],
      "收窄范围：陈旧样本不下发");
    assert.equal(frame.v2.caps["cpu:system"], "partial", "已采样本能力照带（quality partial → partial）");
    assert.equal(frame.v2.caps["gpu:electron"], "unavailable", "静态声明（gpu:electron）恒在场");
    assert.equal(frame.v2.caps["temperature:plugin"], "notApplicable", "静态声明（temperature:plugin）恒在场");
    assert.equal(frame.v2.caps["battery:electron"], "notApplicable", "静态声明（battery:electron）恒在场");
  } finally {
    client.dispose();
  }
});

/* ---------- Fastfetch 传感器接入契约：_internals 导出、opts.fastfetch 透传与 invalidateGroup ---------- */
test("_internals 导出 rcFastfetchParse 与 rcFastfetchFacade（默认 undefined），实例暴露 invalidateGroup", () => {
  assert.strictEqual(typeof I.rcFastfetchParse, "function");
  assert.ok(Object.prototype.hasOwnProperty.call(I, "rcFastfetchFacade"));
  assert.strictEqual(I.rcFastfetchFacade, undefined);
  const client = rcClient([], () => { });
  try {
    assert.strictEqual(typeof client.invalidateGroup, "function");
  } finally {
    client.dispose();
  }
});

test("invalidateGroup：定向绕过 600s retryMs、不牵连其它组、支持 clearSample:false 与白名单过滤", { timeout: 10000 }, async (t) => {
  let tempCalls = 0, netCalls = 0, tempMode = "absent";
  const seenFastfetch = [];
  const facade = { id: "facade-instance" };
  const collectors = [
    {
      key: "temperature:system", group: "temp", timeoutMs: 36000000,
      run: async (ctx) => {
        tempCalls++;
        seenFastfetch.push(ctx.fastfetch);
        if (tempMode === "absent") return { state: "unavailable", reason: "fastfetch-not-installed", unit: "celsius", source: "none", retryMs: 600000 };
        return { state: "ok", unit: "celsius", source: "fastfetch", value: 58.2, coverage: "cpu-only", quality: "partial", values: { primaryKind: "cpu", sensorKind: "smc", sensors: [{ name: "CPU", c: 58.2, cpu: true, kind: "cpu" }] } };
      },
    },
    {
      key: "network:plugin", group: "net", timeoutMs: 36000000,
      run: async () => { netCalls++; return { state: "ok", quality: "partial", unit: "bytes/s", value: 1 }; },
    },
  ];
  const client = rcClient(collectors, () => { }, { fastfetch: facade });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["temperature", "network"], ["system", "plugin"], { temp: 10000, net: 2000 }) }));
    client.setSubscribed(true);
    await rcDrain();
    assert.strictEqual(tempCalls, 1);
    assert.strictEqual(netCalls, 1);
    assert.strictEqual(seenFastfetch[0], facade, "opts.fastfetch 透传到 ctx.fastfetch");
    assert.strictEqual(client.samples()["temperature:system"].reason, "fastfetch-not-installed");

    // 600s 内常规拍跳过 temp；net 组照常按自己节奏续采（对照组）
    await rcAdvance(t, 20000, 10000);
    assert.strictEqual(tempCalls, 1, "600s retry 内 temp 跳过重采");
    assert.ok(netCalls >= 2, "net 组不受 temp 的 retryMs 影响、照常续采");

    // 非法组名 no-op
    client.invalidateGroup("cpu");
    client.invalidateGroup("disk");
    client.invalidateGroup("unknown");
    client.invalidateGroup(null);
    await rcDrain();
    assert.strictEqual(tempCalls, 1);
    const netAtInvalidate = netCalls;

    // 定向失效 temp：立刻重采，net 零额外调用
    tempMode = "ready";
    client.invalidateGroup("temp", { clearSample: true });
    await rcDrain();
    assert.strictEqual(tempCalls, 2, "invalidateGroup('temp') 立刻绕过 600s retry 重采");
    assert.strictEqual(netCalls, netAtInvalidate, "其它组（net）不受牵连");
    assert.strictEqual(client.samples()["temperature:system"].state, "ok");
    assert.strictEqual(client.samples()["temperature:system"].value, 58.2);

    // clearSample:false 在无订阅时保留旧样本，且零启动
    client.setSubscribed(false);
    client.invalidateGroup("temp", { clearSample: false });
    await rcDrain();
    assert.strictEqual(tempCalls, 2, "无订阅时不触发采样");
    assert.strictEqual(client.samples()["temperature:system"].value, 58.2, "clearSample:false 保留原样本");

    // clearSample:true（默认）在无订阅时清除样本，仍零启动
    client.invalidateGroup("temp");
    await rcDrain();
    assert.strictEqual(tempCalls, 2, "无订阅时仍不触发采样");
    assert.strictEqual(client.samples()["temperature:system"], undefined, "clearSample 默认 true 清除原样本");
  } finally {
    client.dispose();
  }
});

test("invalidateGroup：在途旧代被中止并丢弃结果，随后新一代接棒写入", { timeout: 10000 }, async () => {
  const pending = [];
  const signals = [];
  let seq = 0;
  const collectors = [{
    key: "temperature:system", group: "temp", timeoutMs: 36000000,
    run: (ctx) => new Promise((resolve) => {
      const id = ++seq;
      signals.push(ctx.signal);
      pending.push({ id, resolve });
    }),
  }];
  const client = rcClient(collectors, () => { });
  try {
    client.applyConfig(Object.assign({}, RC_CFG_MIN, { rc: rcRc(["temperature"], ["system"], { temp: 10000 }) }));
    client.setSubscribed(true);
    await rcDrain(8);
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(signals[0].aborted, false);

    // 在途期间触发 invalidateGroup：旧代 signal 被立即 abort，且旧代稍后 resolve 的值被丢弃
    client.invalidateGroup("temp", { clearSample: true });
    assert.strictEqual(signals[0].aborted, true, "invalidateGroup 立即中止在途旧代 signal");
    pending[0].resolve({ state: "ok", unit: "celsius", source: "fastfetch", value: 99.9 });
    await rcDrain(16);

    assert.strictEqual(pending.length, 2, "旧代结束后新一代自动接棒");
    assert.strictEqual(client.samples()["temperature:system"], undefined, "旧代 99.9 被丢弃未落地");

    pending[1].resolve({ state: "ok", unit: "celsius", source: "fastfetch", value: 51.4 });
    await rcDrain(16);
    assert.strictEqual(client.samples()["temperature:system"].value, 51.4, "新一代结果正常落地");
  } finally {
    client.dispose();
  }
});
