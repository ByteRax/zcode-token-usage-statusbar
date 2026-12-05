"use strict";
/* sysmon-system 单元回归（resource-center-interfaces.md（git 历史） §A + phase0/03-system-capabilities.md）：
 * 全部走「mod._internals.rcSysCmd 注入命令/文件输出 → createSysmonClient 跑 03 分片真采集器 → 断言
 * 样本」这一条路，不执行任何真实系统命令。macOS fixture 裁剪自真机输出（Mac16,7 / macOS 27.0.1），
 * Linux / Windows fixture 按文档口径手写（两平台分支未实机验证，见分片头注释）。真实命令冒烟单独
 * skip 条件：ZUSAGE_SYSMON_REAL=1 才跑。 */
const test = require("node:test");
const assert = require("node:assert");
const mod = require("../sysmon-client.cjs");

const V2_ALL = ["network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime"];
const INTERVALS = { net: 2000, io: 5000, gpu: 5000, temp: 10000, batt: 30000, sys: 5000 };

function settle() {
  return new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(() => setImmediate(r)))));
}
/* mock timers 不走真实时间；差分速率需要真实单调窗，用 Atomics 阻塞主线程（不受 mock timers 影响）。 */
function sleepReal(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
/* 注入命令/文件访问缝；默认 stub 一律抛错，防止采集器在未备 fixture 的路径上触到真实命令。 */
function useIo(t, io) {
  mod._internals.rcSysCmd = Object.assign({
    run: async () => { throw new Error("unexpected command"); },
    readText: async (p) => { throw new Error("unexpected read: " + p); },
    listDir: async (p) => { throw new Error("unexpected list: " + p); },
  }, io);
  t.after(() => { delete mod._internals.rcSysCmd; });
  return mod._internals.rcSysCmd;
}
/* 起真采集器客户端：rc.metrics 只订阅所列指标（其余采集组不排程）。 */
async function startClient(t, frames, metrics, details) {
  const client = mod.createSysmonClient({
    onFrame: (f) => frames.push(f),
    memFn: async () => ({ state: "ok", total: 1024, used: 512, avail: 512, pct: 50 }),
    diskFn: async () => ({ state: "ok", vols: [] }),
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  client.applyConfig({ rc: { proto: 2, metrics, scopes: ["system"], intervals: INTERVALS, details: details === true } }, "");
  client.setSubscribed(true);
  await settle();
  return client;
}

/* ---------- fixtures（macOS 部分裁剪自真机输出） ---------- */
const NETSTAT_1 = `Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                      32258431     0 98901253949 32258431     0 98901253949     0
anpi1      1500  <Link#4>    5e:de:c5:e5:7b:f3        0     0          0        0     0          0     0
bridge0    1500  <Link#13>   36:47:1a:33:55:02        0     0          0        0     0          0     0
en1        1500  <Link#10>   36:47:1a:33:55:00        0     0          0        0     0          0     0
en0        1500  <Link#14>   a2:ba:08:e2:61:e2 165347966     0 126543265679 149120511     0 106646258746     0
awdl0      1500  <Link#16>   72:93:c8:93:c5:80   288240     0   34428732   319181     0   35158568     0
utun0      1280  <Link#18>                             0     0          0        0     0          0     0
en7        1500  <Link#28>   8c:15:22:20:d8:02      448     0     141406      700     0     210521     0
`;
const NETSTAT_2 = NETSTAT_1
  .replace("126543265679", "126543505679")     // en0 Ibytes +240000
  .replace("106646258746", "106646318746");    // en0 Obytes +60000
const NETSTAT_3 = NETSTAT_2
  .replace("126543505679", "126000000000");    // en0 计数器回退（驱动重载/接口重建形态）

const IOREG_BLOCK_1 = `+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x100000b1a, registered, matched, active, busy 0 (61 ms), retain 8>
  | {
  |   "IOClass" = "IOBlockStorageDriver"
  |   "Statistics" = {"Operations (Write)"=177509256,"Latency Time (Write)"=0,"Bytes (Read)"=13191109808128,"Errors (Write)"=0,"Total Time (Read)"=49222371989225,"Latency Time (Read)"=0,"Retries (Read)"=0,"Errors (Read)"=0,"Total Time (Write)"=8039926246460,"Bytes (Write)"=3608045506560,"Operations (Read)"=451300050,"Retries (Write)"=0}
  |   "IOPersonalityPublisher" = "com.apple.iokit.IOStorageFamily"
  | }
  | 
  +-o APPLE SSD AP1024Z Media  <class IOMedia, id 0x100000b1b, registered, matched, active, busy 0 (61 ms), retain 12>
    +-o IOMediaBSDClient  <class IOMediaBSDClient, id 0x100000b20, registered, matched, active, busy 0 (0 ms), retain 6>

+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x10000abb4, registered, matched, active, busy 0 (18 ms), retain 8>
    {
      "Statistics" = {"Bytes (Read)"=5242880,"Bytes (Write)"=1048576,"Operations (Read)"=64,"Operations (Write)"=32}
    }
    +-o Apple Disk Image Media  <class IOMedia, id 0x10000abb5, registered, matched, active, busy 0 (18 ms), retain 12>
`;
const IOREG_BLOCK_2 = IOREG_BLOCK_1
  .replace('"Bytes (Read)"=13191109808128', '"Bytes (Read)"=13191109922816')   // 真实盘 +114688
  .replace('"Bytes (Write)"=3608045506560', '"Bytes (Write)"=3608046182400'); // +675840

const IOREG_GPU_1 = `+-o AGXAcceleratorG16X  <class AGXAcceleratorG16X, id 0x10000059f, registered, matched, active, busy 0 (13285 ms), retain 129>
    {
      "SchedulerState" = {"Stamps"=(),"BusyWorkQueues"=()}
      "vendor-id" = <6b100000>
      "MetalPluginName" = "AGXMetalG16X"
      "PerformanceStatistics" = {"In use system memory (driver)"=1162854400,"Alloc system memory"=8493973504,"Tiler Utilization %"=8,"Renderer Utilization %"=17,"Device Utilization %"=18,"Allocated PB Size"=172752896,"In use system memory"=1162854400}
      "IOGLBundleName" = "AppleMetalOpenGLRenderer"
    }

+-o AGXAcceleratorG16Y  <class AGXAcceleratorG16Y, id 0x1000005a0, registered, matched, active, busy 0 (5 ms), retain 9>
    {
      "PerformanceStatistics" = {"In use system memory (driver)"=0,"Device Utilization %"=7}
    }
`;

const IOREG_BATT_1 = `+-o AppleSmartBattery  <class AppleSmartBattery, id 0x100000bd9, registered, matched, active, busy 0 (10 ms), retain 10>
  | {
  |   "TimeRemaining" = 65535
  |   "ExternalConnected" = Yes
  |   "Voltage" = 13061
  |   "ChargerData" = {"NotChargingReason"=4194305,"IsCharging"=0}
  |   "MaxCapacity" = 100
  |   "CurrentCapacity" = 100
  |   "CycleCount" = 16
  |   "BatteryData" = {"FullChargeCapacity"=8677,"IsCharging"=1}
  |   "InstantAmperage" = -1250
  |   "FullyCharged" = Yes
  |   "IsCharging" = No
  | }
`;
const IOREG_BATT_2 = IOREG_BATT_1
  .replace('"TimeRemaining" = 65535', '"TimeRemaining" = 42')
  .replace('"InstantAmperage" = -1250', '"InstantAmperage" = 2400')
  .replace('"IsCharging" = No', '"IsCharging" = Yes')
  .replace('"FullyCharged" = Yes', '"FullyCharged" = No');

const PROC_NET_DEV_1 = `Inter-|   Receive                                                  |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 55032147  183421    0    0    0     0          0         0 55032147  183421    0    0    0     0       0          0
veth8a2c1ba: 44231     550    0    0    0     0          0         0    52210     480    0    0    0     0       0          0
docker0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0
eth0: 126543265679 165347966    0    0    0     0          0         0 106646258746 149120511    0    0    0     0       0          0
wlan0: 5242880    8192    0    0    0     0          0         0  1048576    4096    0    0    0     0       0          0
`;
const PROC_NET_DEV_2 = PROC_NET_DEV_1.replace("eth0: 126543265679", "eth0: 126543365679");   // +100000

const DISKSTATS_1 = `   8       0 sda 451300050 12345 628453406 49222371 177509256 98765 7046963909 80399262 0 51234567 129621633
   8       1 sda1 4500 0 45000 12 3 0 3 8 0 20 32
 259       0 nvme0n1 1000 0 20000 10 500 0 8000 20 0 30 50
   7       0 loop0 500 0 10000 20 0 0 0 0 0 40 40
 253       0 dm-0 900 0 18000 15 400 0 7000 18 0 33 33
   1       0 ram0 100 0 2000 5 0 0 0 0 0 10 10
 230       0 zram0 50 0 1000 2 30 0 600 4 0 8 8
`;
const DISKSTATS_2 = DISKSTATS_1
  .replace("628453406", "628455406")   // sda 读扇区 +2000
  .replace("7046963909", "7046964909"); // sda 写扇区 +1000

const CIM_NET_1 = "Intel(R) Ethernet Connection I219|126543265679|106646258746\nWi-Fi 2|5242880|1048576\nLoopback Pseudo-Interface 1|1|1\nvEthernet (WSL (Hyper-V firewall))|99|99\nisatap.localdomain|7|7\nTAP-Windows Adapter V9|11|11\n";
const CIM_NET_2 = CIM_NET_1.replace("|126543265679|", "|126543365679|");   // Intel 口 +100000
const CIM_DISK_1 = "0 C: D:|321768143872|3608045521408\n1 E:|10240000|4096000\n_Total|321778383872|3608049617408\n";
const CIM_DISK_2 = CIM_DISK_1.replace("0 C: D:|321768143872", "0 C: D:|321768145872");   // +2000
const CIM_GPU = "pid_1234_luid_0x0_phys_0_eng_0_engtype_3D|51\nengtype_Copy|9\npid_5678_luid_0x0_phys_0_eng_1_engtype_3D|12\nengtype_VideoDecode|7\n";   // Formatted 类：0–100 当拍百分比
const CIM_BATT_AC = "76|2|4294967295\n";   // status 2 = AC，EstimatedRunTime 0xFFFFFFFF = 未知
const CIM_BATT_CHARGE = "45|6|90\n";       // status 6 = Charging，剩余 90 分钟
const CIM_OS = "1016\n";

/* Linux sysfs 路径表（readText / listDir 按前缀分发） */
function linuxIo(calls) {
  return {
    platform: "linux",
    readText: async (p) => {
      if (calls.net !== undefined && p === "/proc/net/dev") return calls.net++ === 0 ? PROC_NET_DEV_1 : PROC_NET_DEV_2;
      if (calls.disk !== undefined && p === "/proc/diskstats") return calls.disk++ === 0 ? DISKSTATS_1 : DISKSTATS_2;
      if (p === "/sys/class/hwmon/hwmon0/name") return "coretemp\n";
      if (p === "/sys/class/hwmon/hwmon0/temp1_label") return "Package id 0";
      if (p === "/sys/class/hwmon/hwmon0/temp1_input") return "45000";
      if (p === "/sys/class/hwmon/hwmon0/temp2_label") return "Core 0";
      if (p === "/sys/class/hwmon/hwmon0/temp2_input") return "44000";
      if (p === "/sys/class/hwmon/hwmon1/name") return "acpitz\n";
      if (p === "/sys/class/hwmon/hwmon1/temp1_input") return "40000";
      if (p === "/sys/class/drm/card0/device/gpu_busy_percent") return "17\n";
      if (p === "/sys/class/drm/card0/device/mem_info_vram_used") return "8589934592\n";
      if (p === "/sys/class/drm/card0/device/mem_info_vram_total") return "17179869184\n";
      if (p === "/sys/class/power_supply/BAT0/capacity") return "80\n";
      if (p === "/sys/class/power_supply/BAT0/status") return calls.charging ? "Charging\n" : "Discharging\n";
      if (p === "/sys/class/power_supply/BAT0/power_now") return calls.noPowerNow ? "" : "8500000\n";
      if (p === "/sys/class/power_supply/BAT0/voltage_now") return "13061000\n";
      if (p === "/sys/class/power_supply/BAT0/current_now") return "2400000\n";
      if (p === "/sys/class/power_supply/BAT0/cycle_count") return "163\n";
      if (p === "/sys/class/power_supply/AC0/online") return calls.acOff ? "0\n" : "1\n";
      throw new Error("enoent: " + p);
    },
    listDir: async (p) => {
      if (p === "/proc") return ["1", "42", "100", "acpi", "self"];
      if (p === "/sys/class/hwmon") return ["hwmon1", "hwmon0"];
      if (p === "/sys/class/hwmon/hwmon0") return ["temp2_label", "temp2_input", "temp1_input", "temp1_label", "name"];
      if (p === "/sys/class/hwmon/hwmon1") return ["name", "temp1_input"];
      if (p === "/sys/class/drm") return ["renderD128", "card1", "card0", "version"];
      if (p === "/sys/class/power_supply") return ["AC0", "BAT0"];
      throw new Error("enoent: " + p);
    },
  };
}
function darwinRun(calls) {
  return {
    platform: "darwin",   // 显式钉住：省略时模块按 process.platform 走，非 macOS 机器会误入 win32 CIM 分支
    run: async (cmd, args) => {
      const key = cmd + " " + args.join(" ");
      if (key === "netstat -ibn") return { error: null, stdout: [NETSTAT_1, NETSTAT_2, NETSTAT_3][calls.net++] ?? NETSTAT_3, stderr: "" };
      if (key === "ioreg -r -c IOBlockStorageDriver -w 0") return { error: null, stdout: calls.io++ === 0 ? IOREG_BLOCK_1 : IOREG_BLOCK_2, stderr: "" };
      if (key === "ioreg -r -d 1 -w 0 -c IOAccelerator") return { error: null, stdout: IOREG_GPU_1, stderr: "" };
      if (key === "ioreg -r -n AppleSmartBattery") return { error: null, stdout: calls.batt++ === 0 ? IOREG_BATT_1 : IOREG_BATT_2, stderr: "" };
      if (key === "ps -axo pid=") return { error: null, stdout: "      1\n     42\n    100\n   1016\n\n", stderr: "" };
      throw new Error("unexpected command: " + key);
    },
  };
}
function winRun(calls) {
  return {
    platform: "win32",
    run: async (cmd, args) => {
      assert.strictEqual(cmd, "powershell");
      assert.deepStrictEqual(args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);
      const q = args[5] || "";
      /* 2026-11-30 实测锁定：字段名必须是 CIM 真实属性——错误字段名在真机上经 Number("") 变假 0，
       * 桩只回行数据根本拦不住，必须在查询串上断言；输出编码首句同理（中文 Windows cp936 乱码）。 */
      assert.ok(q.indexOf("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ") === 0, "CIM 查询必须先钉 UTF-8 输出编码");
      if (q.indexOf("Tcpip_NetworkInterface") >= 0) {
        assert.ok(q.indexOf("$_.BytesReceivedPersec") >= 0 && q.indexOf("$_.BytesSentPersec") >= 0, "网络字段名必须是 BytesReceivedPersec/BytesSentPersec（BytesReceived 不存在，真机假 0）");
      } else if (q.indexOf("PerfDisk_PhysicalDisk") >= 0) {
        assert.ok(q.indexOf("$_.DiskReadBytesPersec") >= 0 && q.indexOf("$_.DiskWriteBytesPersec") >= 0, "磁盘字段名必须是 DiskReadBytesPersec/DiskWriteBytesPersec");
      } else if (q.indexOf("GPUEngine") >= 0) {
        assert.ok(q.indexOf("Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine") >= 0, "GPU 必须用 Formatted 类（Raw 类 UtilizationPercentage 是原始累计）");
      }
      if (calls.cimFail) return { error: new Error("exit 1"), stdout: "", stderr: "Get-CimInstance : The class 'X' not found in the specified namespace." };
      if (q.indexOf("Tcpip_NetworkInterface") >= 0) return { error: null, stdout: calls.net++ === 0 ? CIM_NET_1 : CIM_NET_2, stderr: "" };
      if (q.indexOf("PerfDisk_PhysicalDisk") >= 0) return { error: null, stdout: calls.disk++ === 0 ? CIM_DISK_1 : CIM_DISK_2, stderr: "" };
      if (q.indexOf("GPUEngine") >= 0) return { error: null, stdout: CIM_GPU, stderr: "" };
      if (q.indexOf("Win32_Battery") >= 0) return { error: null, stdout: calls.batt++ === 0 ? CIM_BATT_AC : CIM_BATT_CHARGE, stderr: "" };
      if (q.indexOf("Win32_OperatingSystem") >= 0) return { error: null, stdout: CIM_OS, stderr: "" };
      throw new Error("unexpected query: " + q);
    },
  };
}

/* ---------- network:system ---------- */
test("network:system darwin——首拍 loading、次拍速率与累计、只统计 en*、计数器回退按源重置", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["network"], true);
  try {
    let s = client.samples()["network:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.unit, "bytes/s");
    assert.strictEqual(s.source, "netstat-ibn");
    assert.strictEqual(s.coverage, "physical-interfaces");
    assert.strictEqual(s.values.rx, null);
    assert.strictEqual(s.values.rxTotal, 126543265679 + 141406);
    assert.strictEqual(s.values.txTotal, 106646258746 + 210521);
    assert.deepStrictEqual(s.detail.ifaces.map((x) => x.id).sort(), ["en0", "en1", "en7"]);   // lo0/anpi/bridge/awdl/utun 不进主值

    sleepReal(100);
    t.mock.timers.tick(2000);
    await settle();
    s = client.samples()["network:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.quality, undefined);   // measured 是缺省，mkSample 不落 quality 字段（仅 estimated/partial 落）
    assert.strictEqual(s.values.rxTotal, 126543505679 + 141406);
    assert.strictEqual(s.values.txTotal, 106646318746 + 210521);
    /* 速率下界容忍满载慢拍：差分 dt 取真实单调钟（mock 只挂 setTimeout），全量并行时拍间可达秒级 */
    assert.ok(s.values.rx >= 240000 / 5 && s.values.rx <= 240000 / 0.04, "rx 速率有界");
    assert.ok(s.values.tx >= 60000 / 5 && s.values.tx <= 60000 / 0.04, "tx 速率有界");
    let en0 = s.detail.ifaces.find((x) => x.id === "en0");
    assert.strictEqual(en0.rxTotal, 126543505679);
    assert.ok(en0.rx > 0);
    const en7 = s.detail.ifaces.find((x) => x.id === "en7");
    assert.strictEqual(en7.rx, 0);   // 计数未变：有效 0

    sleepReal(50);   // 拍间给真实单调钟留间隔：同毫秒内差分门会按 loading 重置
    t.mock.timers.tick(2000);
    await settle();
    s = client.samples()["network:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.values.rx, 0);   // en0 回退重置、en1/en7 无变化 → 全局有效 0
    assert.strictEqual(s.values.tx, 0);
    assert.strictEqual(s.values.rxTotal, 126000000000 + 141406);
    en0 = s.detail.ifaces.find((x) => x.id === "en0");
    assert.strictEqual(en0.rx, null);     // 该源本拍不结算（回退重置），其余源不受牵连
    assert.ok(frames.some((f) => f.v2 && f.v2.s["network:system"]));
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("network:system darwin——命令失败 error 短码、退避窗口内不重试", async (t) => {
  useIo(t, { platform: "darwin", run: async () => ({ error: new Error("boom"), stdout: "", stderr: "" }) });
  const frames = [];
  const client = await startClient(t, frames, ["network"]);
  try {
    const s = client.samples()["network:system"];
    assert.strictEqual(s.state, "error");
    assert.strictEqual(s.reason, "netstat-failed");
    const at = s.sampledAt;
    t.mock.timers.tick(2000);
    await settle();
    assert.strictEqual(client.samples()["network:system"].sampledAt, at);   // 调度器退避：本拍跳过
    assert.strictEqual(client.samples()["network:system"].state, "error");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("network:system linux——/proc/net/dev 排除 lo/veth*/docker0，速率正确", async (t) => {
  const calls = { net: 0 };
  useIo(t, linuxIo(calls));
  const frames = [];
  const client = await startClient(t, frames, ["network"], true);
  try {
    let s = client.samples()["network:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.source, "proc-net-dev");
    assert.deepStrictEqual(s.detail.ifaces.map((x) => x.id).sort(), ["eth0", "wlan0"]);
    assert.strictEqual(s.values.rxTotal, 126543265679 + 5242880);

    sleepReal(100);
    t.mock.timers.tick(2000);
    await settle();
    s = client.samples()["network:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.values.rxTotal, 126543365679 + 5242880);
    assert.ok(s.values.rx >= 100000 / 5 && s.values.rx <= 100000 / 0.04);
    assert.strictEqual(s.values.tx, 0);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("network:system win32——CIM 排除 Loopback/isatap/TAP/vEthernet；类不存在 → unavailable+retryMs", async (t) => {
  const calls = { net: 0 };
  useIo(t, winRun(calls));
  const frames = [];
  let client = await startClient(t, frames, ["network"], true);
  try {
    let s = client.samples()["network:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.source, "cim-network");
    assert.deepStrictEqual(s.detail.ifaces.map((x) => x.id).sort(), ["Intel(R) Ethernet Connection I219", "Wi-Fi 2"]);
    sleepReal(100);
    t.mock.timers.tick(2000);
    await settle();
    s = client.samples()["network:system"];
    assert.strictEqual(s.state, "ok");
    assert.ok(s.values.rx >= 100000 / 5 && s.values.rx <= 100000 / 0.04);
    assert.strictEqual(s.values.rxTotal, 126543365679 + 5242880);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  calls.cimFail = true;
  const frames2 = [];
  client = await startClient(t, frames2, ["network"]);
  try {
    const s = client.samples()["network:system"];
    assert.strictEqual(s.state, "unavailable");
    assert.strictEqual(s.reason, "cim-unavailable");
    assert.strictEqual(s.retryMs, 600000);
    assert.strictEqual(s.value, undefined);   // 不产 0
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- diskIo:system ---------- */
test("diskIo:system darwin——磁盘镜像实例不入主值，ioreg 差分速率", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["diskIo"], true);
  try {
    let s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.source, "ioreg-blockstorage");
    assert.strictEqual(s.values.readTotal, 13191109808128);   // 只有真实 NVMe；Apple Disk Image 被排除
    assert.strictEqual(s.values.writeTotal, 3608045506560);
    assert.deepStrictEqual(s.detail.devices, [{ id: "APPLE SSD AP1024Z Media", readTotal: 13191109808128, writeTotal: 3608045506560 }]);

    sleepReal(100);
    t.mock.timers.tick(5000);
    await settle();
    s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.values.readTotal, 13191109922816);
    assert.strictEqual(s.values.writeTotal, 3608046182400);
    assert.ok(s.values.read >= 114688 / 5 && s.values.read <= 114688 / 0.04);
    assert.ok(s.values.write >= 675840 / 5 && s.values.write <= 675840 / 0.04);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("diskIo:system linux——/proc/diskstats 只聚合顶层设备（跳过分区/loop/dm/zram）", async (t) => {
  const calls = { disk: 0 };
  useIo(t, linuxIo(calls));
  const frames = [];
  const client = await startClient(t, frames, ["diskIo"], true);
  try {
    let s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.source, "proc-diskstats");
    assert.strictEqual(s.values.readTotal, (628453406 + 20000) * 512);
    assert.strictEqual(s.values.writeTotal, (7046963909 + 8000) * 512);
    assert.deepStrictEqual(s.detail.devices, [
      { id: "sda", readTotal: 628453406 * 512, writeTotal: 7046963909 * 512 },
      { id: "nvme0n1", readTotal: 20000 * 512, writeTotal: 8000 * 512 },
    ]);
    sleepReal(100);
    t.mock.timers.tick(5000);
    await settle();
    s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.values.readTotal, (628455406 + 20000) * 512);
    assert.ok(s.values.read >= 2000 * 512 / 5 && s.values.read <= 2000 * 512 / 0.04);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("diskIo:system win32——_Total 实例不参与求和", async (t) => {
  const calls = { disk: 0 };
  useIo(t, winRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["diskIo"], true);
  try {
    let s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "loading");
    assert.strictEqual(s.source, "cim-physicaldisk");
    assert.strictEqual(s.values.readTotal, 321768143872 + 10240000);   // _Total 行被排除
    sleepReal(100);
    t.mock.timers.tick(5000);
    await settle();
    s = client.samples()["diskIo:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.values.readTotal, 321768145872 + 10240000);
    assert.ok(s.values.read >= 2000 / 5 && s.values.read <= 2000 / 0.04);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- gpu:system ---------- */
test("gpu:system darwin——IOAccelerator 逐设备分列不相加、partial、明细=values", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["gpu"], true);
  try {
    const s = client.samples()["gpu:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.quality, "partial");
    assert.strictEqual(s.unit, "percent");
    assert.strictEqual(s.value, 18);   // 两设备 max=18，不是 25
    assert.strictEqual(s.coverage, "device-utilization");
    assert.strictEqual(s.source, "ioreg-ioaccelerator");
    assert.strictEqual(s.values.devices.length, 2);
    assert.strictEqual(s.values.devices[0].id, "AGXAcceleratorG16X");
    assert.strictEqual(s.values.devices[0].util, 18);
    assert.strictEqual(s.values.devices[0].memUsed, 1162854400);
    assert.strictEqual(s.values.devices[0].memTotal, null);   // 统一内存无独立 VRAM
    assert.strictEqual(s.values.devices[1].util, 7);
    assert.deepStrictEqual(s.detail.devices, s.values.devices);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("gpu:system linux——card0 优先（cardN>0 跳过防双计），busy%+vram", async (t) => {
  useIo(t, linuxIo({}));
  const frames = [];
  const client = await startClient(t, frames, ["gpu"], true);
  try {
    const s = client.samples()["gpu:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.quality, "partial");
    assert.strictEqual(s.source, "sysfs-drm");
    assert.strictEqual(s.value, 17);
    assert.strictEqual(s.values.devices.length, 1);
    assert.deepStrictEqual(s.values.devices[0], { id: "card0", model: "drm", util: 17, memUsed: 8589934592, memTotal: 17179869184 });
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("gpu:system win32——只取 engtype_3D 实例且取最大不双计", async (t) => {
  useIo(t, winRun({}));
  const frames = [];
  const client = await startClient(t, frames, ["gpu"], true);
  try {
    const s = client.samples()["gpu:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.quality, "partial");
    assert.strictEqual(s.source, "cim-gpu-engine");
    assert.strictEqual(s.value, 51);   // engtype_Copy=9 不参与
    assert.strictEqual(s.values.devices.length, 1);
    assert.strictEqual(s.values.devices[0].id, "engtype_3D");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- temperature:system ---------- */
test("temperature:system darwin——未安装 Fastfetch 时 unavailable fastfetch-not-installed + retryMs，不产 0", { timeout: 10000 }, async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["temperature"]);
  try {
    const s = client.samples()["temperature:system"];
    assert.strictEqual(s.state, "unavailable");
    assert.strictEqual(s.reason, "fastfetch-not-installed");
    assert.strictEqual(s.source, "none");
    assert.strictEqual(s.retryMs, 600000);
    assert.strictEqual(s.value, undefined);
    assert.strictEqual(s.values, undefined);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("temperature:system darwin——已安装 Fastfetch 但无可读传感器时 unavailable no-sensor + coverage:none + retryMs", { timeout: 10000 }, async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  let noted = null;
  mod._internals.rcFastfetchFacade = {
    getRuntime: async () => ({ version: "2.72.0", source: "managed", mode: "full", identity: "0123456789abcdef" }),
    probe: async () => ({ ok: true, stdout: JSON.stringify([{ type: "CPU", result: { temperature: null } }, { type: "GPU", result: [] }]), durationMs: 18 }),
    noteSensor: (p) => { noted = p; },
  };
  t.after(() => { mod._internals.rcFastfetchFacade = undefined; });
  const frames = [];
  const client = await startClient(t, frames, ["temperature"]);
  try {
    const s = client.samples()["temperature:system"];
    assert.strictEqual(s.state, "unavailable");
    assert.strictEqual(s.reason, "no-sensor");
    assert.strictEqual(s.unit, "celsius");
    assert.strictEqual(s.source, "fastfetch");
    assert.strictEqual(s.coverage, "none");
    assert.strictEqual(s.retryMs, 600000);
    assert.strictEqual(s.value, undefined);
    assert.strictEqual(s.values, undefined);
    assert.strictEqual(noted && noted.sensorState, "unavailable");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("temperature:system linux——hwmon milli-℃ 换算、coretemp 的 Package 优先", async (t) => {
  useIo(t, linuxIo({}));
  const frames = [];
  const client = await startClient(t, frames, ["temperature"], true);
  try {
    const s = client.samples()["temperature:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.unit, "celsius");
    assert.strictEqual(s.source, "hwmon");
    assert.strictEqual(s.value, 45);   // Package id 0 优先于 Core 0 / acpitz
    assert.strictEqual(s.values.sensors.length, 3);
    assert.strictEqual(s.values.sensors[0].name, "Package id 0");
    assert.strictEqual(s.values.sensors[1].name, "Core 0");
    assert.strictEqual(s.values.sensors[1].c, 44);
    assert.strictEqual(s.values.sensors[2].name, "acpitz temp1");
    assert.strictEqual(s.values.sensors[2].c, 40);
    assert.deepStrictEqual(s.detail.sensors, s.values.sensors);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- battery:system ---------- */
test("battery:system darwin——65535 哨兵→null、嵌套同名键不盖顶层、功率换算；无节点→notApplicable", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  let client = await startClient(t, frames, ["battery"], true);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.unit, "percent");
    assert.strictEqual(s.value, 100);
    assert.strictEqual(s.source, "apple-smart-battery");
    assert.strictEqual(s.values.charging, false);   // 顶层 IsCharging=No（嵌套 ChargerData 的 0/1 不参与）
    assert.strictEqual(s.values.external, true);
    assert.strictEqual(s.values.fullyCharged, true);
    assert.strictEqual(s.values.timeRemainingMin, null);   // 65535 哨兵，绝不当 0 分钟
    assert.strictEqual(s.values.cycleCount, 16);
    assert.strictEqual(s.values.powerW, 16.3);   // |13061 × -1250| / 1e6
    assert.deepStrictEqual(s.detail, s.values);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.values.charging, true);
    assert.strictEqual(s.values.timeRemainingMin, 42);
    assert.strictEqual(s.values.powerW, 31.3);   // |13061 × 2400| / 1e6
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, { platform: "darwin", run: async () => ({ error: null, stdout: "", stderr: "" }) });   // 无 AppleSmartBattery 节点
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.state, "notApplicable");
    assert.strictEqual(s.reason, "no-battery");
    assert.strictEqual(s.retryMs, 600000);
    assert.strictEqual(s.value, undefined);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("battery:system linux——power_now 优先、voltage×current 回退、AC online", async (t) => {
  useIo(t, linuxIo({}));
  const frames = [];
  let client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.source, "power-supply");
    assert.strictEqual(s.value, 80);
    assert.strictEqual(s.values.charging, false);
    assert.strictEqual(s.values.external, true);
    assert.strictEqual(s.values.powerW, 8.5);   // 8500000 µW
    assert.strictEqual(s.values.cycleCount, 163);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, linuxIo({ charging: true, noPowerNow: true, acOff: true }));
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.values.charging, true);
    assert.strictEqual(s.values.external, false);
    assert.strictEqual(s.values.powerW, 31.3);   // 13061000 µV × 2400000 µA / 1e12
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("battery:system win32——BatteryStatus 枚举、EstimatedRunTime 0xFFFFFFFF→null、无实例→notApplicable", async (t) => {
  const calls = { batt: 0 };
  useIo(t, winRun(calls));
  const frames = [];
  let client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.source, "cim-battery");
    assert.strictEqual(s.value, 76);
    assert.strictEqual(s.values.charging, false);   // status 2 = AC
    assert.strictEqual(s.values.external, true);
    assert.strictEqual(s.values.timeRemainingMin, null);   // 0xFFFFFFFF = 未知
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.values.charging, true);   // status 6 = Charging
    assert.strictEqual(s.values.timeRemainingMin, 90);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, { platform: "win32", run: async () => ({ error: null, stdout: "76|2|71582788\n", stderr: "" }) });   // 2026-11-30 实测驱动哨兵
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.values.timeRemainingMin, null, "71582788（2^32/60）也是未知哨兵，放行会显示「剩余 136 年」");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, { platform: "win32", run: async () => ({ error: null, stdout: "", stderr: "" }) });
  client = await startClient(t, frames, ["battery"]);
  try {
    const s = client.samples()["battery:system"];
    assert.strictEqual(s.state, "notApplicable");
    assert.strictEqual(s.reason, "no-battery");
    assert.strictEqual(s.retryMs, 600000);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- processes:system / uptime:system ---------- */
test("processes:system——三平台只计数（ps -axo pid= / readdir /proc / CIM NumberOfProcesses）", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  let frames = [];
  let client = await startClient(t, frames, ["processes"]);
  try {
    const s = client.samples()["processes:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.unit, "count");
    assert.strictEqual(s.value, 4);
    assert.strictEqual(s.source, "ps-pid-list");
    assert.strictEqual(s.detail, undefined);
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, linuxIo({}));
  frames = [];
  client = await startClient(t, frames, ["processes"]);
  try {
    const s = client.samples()["processes:system"];
    assert.strictEqual(s.value, 3);
    assert.strictEqual(s.source, "proc-readdir");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
  useIo(t, winRun({}));
  frames = [];
  client = await startClient(t, frames, ["processes"]);
  try {
    const s = client.samples()["processes:system"];
    assert.strictEqual(s.value, 1016);
    assert.strictEqual(s.source, "cim-os");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("uptime:system——os.uptime 秒与 bootWallMs 反推", async (t) => {
  useIo(t, darwinRun({ net: 0, io: 0, batt: 0 }));
  const frames = [];
  const client = await startClient(t, frames, ["uptime"]);
  try {
    const s = client.samples()["uptime:system"];
    assert.strictEqual(s.state, "ok");
    assert.strictEqual(s.unit, "seconds");
    assert.ok(s.value > 0 && isFinite(s.value));
    assert.strictEqual(s.source, "os.uptime");
    const boot = s.values.bootWallMs;
    assert.ok(Math.abs(boot - (Date.now() - s.value * 1000)) < 1000);
    t.mock.timers.tick(600);   // 冲刷合并窗：sys 组的 markDirty 在 500ms 窗口内合并成一帧
    await settle();
    assert.ok(frames.some((f) => f.v2 && f.v2.s["uptime:system"]));
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- 明细开关与归一 ---------- */
test("ctx.details=false 时样本与帧都不带 detail", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, ["network", "gpu"], false);
  try {
    sleepReal(50);   // 拍间给真实单调钟留间隔：同毫秒内差分门会按 loading 重置
    t.mock.timers.tick(2000);
    await settle();
    const net = client.samples()["network:system"];
    assert.strictEqual(net.state, "ok");
    assert.strictEqual(net.detail, undefined);
    const gpu = client.samples()["gpu:system"];
    assert.strictEqual(gpu.detail, undefined);
    const f = frames.map((x) => x.v2).filter(Boolean).pop();
    assert.strictEqual(f.s["network:system"].detail, undefined);
    assert.strictEqual(f.s["gpu:system"].detail, undefined);
    assert.strictEqual(f.s["gpu:system"].values.devices.length, 2);   // values 不受 details 影响
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

test("全采集器样本经 mkSample 归一：state 枚举、无假 0、loading 值为 null", async (t) => {
  const calls = { net: 0, io: 0, batt: 0 };
  useIo(t, darwinRun(calls));
  const frames = [];
  const client = await startClient(t, frames, V2_ALL, true);
  try {
    const samples = client.samples();
    for (const key of V2_ALL.map((m) => m + ":system")) {
      assert.ok(samples[key], "缺样本: " + key);
      assert.ok(["loading", "ok", "error", "unavailable", "notApplicable"].indexOf(samples[key].state) >= 0, key + " state 非法");
      /* NaN 不入帧：value/values/detail 递归白名单，任何数值字段都必须有限（恒真探针 v===v 对 NaN 也过，已废） */
      const walk = (v) => {
        if (typeof v === "number") { assert.ok(Number.isFinite(v), key + " 样本出现非有限数 " + v); return; }
        if (v && typeof v === "object") for (const k2 of Object.keys(v)) walk(v[k2]);
      };
      walk(samples[key]);
      if (samples[key].state === "loading") {
        assert.ok(samples[key].value === undefined || samples[key].value === null, key + " loading 主值未结算，不得冒充数值");
      }
    }
    assert.strictEqual(samples["network:system"].state, "loading");
    assert.strictEqual(samples["network:system"].values.rx, null);
    assert.strictEqual(samples["diskIo:system"].state, "loading");
    assert.strictEqual(samples["gpu:system"].state, "ok");
    assert.strictEqual(samples["temperature:system"].state, "unavailable");
    assert.strictEqual(samples["battery:system"].state, "ok");
    assert.ok(samples["battery:system"].values.powerW > 0);
    assert.strictEqual(samples["processes:system"].state, "ok");
    assert.strictEqual(samples["uptime:system"].state, "ok");
    t.mock.timers.tick(600);   // 冲刷合并窗：窗口内的各组脏样本合并到同一帧再断言 caps
    await settle();
    const f = frames.map((x) => x.v2).filter(Boolean).pop();
    assert.ok(f.seq >= 1);
    assert.strictEqual(f.caps["temperature:system"], "unavailable");
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});

/* ---------- 真机冒烟（只在显式环境变量下运行，会执行真实系统命令，均为只读） ---------- */
test("真机冒烟：七采集器真实采样（ZUSAGE_SYSMON_REAL=1 才跑）", { skip: process.env.ZUSAGE_SYSMON_REAL !== "1" }, async (t) => {
  delete mod._internals.rcSysCmd;   // 走真实 runCmd / fs
  const frames = [];
  const client = await startClient(t, frames, V2_ALL, true);
  try {
    sleepReal(100);
    t.mock.timers.tick(5000);
    await settle();
    const samples = client.samples();
    for (const key of V2_ALL.map((m) => m + ":system")) {
      assert.ok(samples[key], key + " 无样本");
      assert.ok(["loading", "ok", "error", "unavailable", "notApplicable"].indexOf(samples[key].state) >= 0, key + ": " + samples[key].state);
    }
  } finally {
    client.dispose();
    t.mock.timers.reset();
  }
});
