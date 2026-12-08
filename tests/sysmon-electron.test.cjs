"use strict";
/* src/sysmon/04-sysmon-electron.cjs 单元回归：纯 Node 环境（无 Electron、不跑系统命令）。
 * 外部依赖全部收口在 globalThis.__zusageResmon.electron（04 分片顶层挂载的注入缝）：
 * 假 app（getAppMetrics/getPath）、假 fs（readdir/lstat/stat/readFile 替身）、假 ps 输出、
 * platform/here/pluginCache 覆盖。采集器经 createSysmonClient 的 collectors 注入缝按键过滤驱动，
 * 不触 03 分片系统采集器与 V1 真实采样（V1 三开关显式关）。 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const mod = require("../sysmon-client.cjs");
const relay = globalThis.__zusageResmon;
const EL = relay && relay.electron;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 进程树探针默认给「系统进程表取不到」的替身：既有用例据此只验证 Electron 自身进程那条路，不触真实 ps；
   进程树用例把 treeProbe 置回 null（走真实实现 + ps 替身）。 */
const NO_TREE = async () => null;
const EL_DEFAULT = {
  app: undefined, metrics: null, metricsGen: 0, probe: null, probeGen: 0,
  scanFs: null, ps: null, platform: null, here: null, pluginCache: null, scanTimeoutMs: null, hostDbFile: null,
  tree: null, treePending: null, treeErr: null, treeGen: 0, treeProbe: NO_TREE, rootPid: null, python: null, pythonCmd: null,
  pythonCmdPending: null, rusageWorker: null, rusageSpawn: null,   // 2026-11-30 常驻磁盘 I/O 助手（04 分片）的新缝：随用例归零防跨用例泄漏
};
function elReset() { Object.assign(EL, EL_DEFAULT); relay.children.clear(); }
elReset();   // 模块加载即归零：首个用例之前也要走「进程表取不到」替身，绝不触真实 ps

function collect(key) { return EL.collectors.filter((c) => c.key === key); }

async function runKeys(keys, opts) {
  const list = keys.flatMap((k) => collect(k));
  assert.equal(list.length, keys.length, "采集器未登记: " + keys.join(","));
  const client = mod.createSysmonClient(Object.assign({ onFrame: () => { }, log: () => { } }, opts, { collectors: list }));
  client.applyConfig({
    metrics: { cpu: false, mem: false, disk: false },   // V1 真实采样恒关：本文件绝不触系统命令
    rc: { proto: 2, metrics: Array.from(new Set(keys.map((k) => k.split(":")[0]))),
      scopes: ["system", "electron", "plugin"], intervals: {}, details: !(opts && opts.details === false) },
  });
  client.setSubscribed(true);
  return client;
}
/* 等某键落样（真实 I/O 与慢替身不能靠 setImmediate 空转等齐）；prevAt 给定时等「下一拍」的新样本 */
async function waitSample(client, key, prevAt, timeoutMs) {
  const end = Date.now() + (timeoutMs || 8000);
  for (;;) {
    const s = client.samples()[key];
    if (s && !(prevAt && s.sampledAt <= prevAt)) return s;
    if (Date.now() > end) return s || null;
    await new Promise((r) => setImmediate(r));
    await sleep(1);
  }
}

/* ---------- 假件 ---------- */
function proc(pid, type, creationTime, cum, pct, wsKB, extra) {
  return Object.assign({
    pid, type, creationTime, serviceName: type === "Utility" ? "Network Service" : undefined,
    cpu: { percentCPUUsage: pct || 0, cumulativeCPUUsage: cum },
    memory: { workingSetSize: wsKB }, sandboxed: false,
  }, extra || {});
}
function fakeApp(queue, paths) {
  let calls = 0;
  return {
    calls: () => calls,
    getAppMetrics: () => { calls++; return queue.length > 1 ? queue.shift() : queue[0]; },
    getPath: (name) => (paths && paths[name]) || "",
  };
}
/* 内存树 fs 替身：node = { dir, eacces, size, ino, entries: [{ name, dir, link }] }。
 * treeDir 会把 {name, dir:true} 登记进父目录的 entries（根用 parent=null）。 */
function fakeFs(tree) {
  const boom = (code) => { const e = new Error(code); e.code = code; throw e; };
  const meta = (n) => ({ isDirectory: () => !!n.dir, isFile: () => !n.dir && !n.link, isSymbolicLink: () => !!n.link,
    size: n.size || 0, dev: n.dev || 2, ino: n.ino || 0 });
  return {
    async lstat(p) { const n = tree.get(p) || null; if (!n) boom("ENOENT"); return meta(n); },
    async stat(p) { const n = tree.get(p) || null; if (!n) boom("ENOENT"); return meta(n); },
    async readdir(p) {
      const n = tree.get(p) || null;
      if (!n || !n.dir) boom("ENOENT");
      if (n.eacces) boom("EACCES");
      return (n.entries || []).map((e2) => ({ name: e2.name, isDirectory: () => !!e2.dir, isSymbolicLink: () => !!e2.link }));
    },
  };
}
function treeDir(tree, parent, name, props) {
  const p = parent ? parent + "/" + name : name;
  tree.set(p, Object.assign({ dir: true, entries: [] }, props || {}));
  if (parent) tree.get(parent).entries.push({ name, dir: true });
  return p;
}
function treeFile(tree, dir, name, size, props) {
  tree.get(dir).entries.push(Object.assign({ name }, props || {}));
  tree.set(dir + "/" + name, Object.assign({ size }, props || {}));
}

test("04 分片顶层把注入缝挂到 __zusageResmon.electron（含 startedAt 与采集器清单）", () => {
  assert.ok(EL, "缺失 __zusageResmon.electron——04 分片顶层副作用未执行");
  assert.ok(Array.isArray(EL.collectors) && EL.collectors.length >= 12, "采集器清单未登记");
  assert.ok(typeof relay.startedAt === "number" && relay.startedAt > 0, "startedAt 未写入");
  assert.ok(typeof relay.tx === "function" && typeof relay.track === "function", "中继形状被破坏");
});

test("cpu:electron 首拍 loading、次拍归一化 CPU 不重复除核数；四个 electron 采集器共享一次 getAppMetrics", async () => {
  const t0 = Date.now() - 3600 * 1000;
  EL.app = fakeApp([
    [proc(10, "Browser", t0, 100, 0, 1000), proc(11, "Tab", t0, 50, 0, 2000), proc(12, "GPU", t0, 20, 0, 500)],
    [proc(10, "Browser", t0, 106, 0, 1000), proc(11, "Tab", t0, 54, 0, 2000), proc(12, "GPU", t0, 20, 0, 500)],
  ]);
  const client = await runKeys(["cpu:electron", "memory:electron", "processes:electron", "uptime:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.procs, 3);
    assert.equal(EL.app.calls(), 1, "同一拍四个采集器必须只调一次 getAppMetrics");
    const mem1 = client.samples()["memory:electron"];
    assert.ok(mem1 && mem1.state === "ok", "同拍采集器共享同一次 metrics");
    EL.metricsGen++;
    await sleep(300);   /* 窗口至少拉开到几百毫秒：测试只能拿打包时刻之差当 Δt，采集器内部用的是开拍时的单调钟，
                         * 40ms 窗口下几毫秒的错位就超出两成（负载下实测偏 21%） */
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:electron", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(EL.app.calls(), 2, "两拍共两次（同拍窗口内不重复调用）");
    assert.equal(s2.values.counted, 3, "三个进程都有基线、都进了差分");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    const cores = os.cpus().length || 1;
    const expected = 10 / (dtSec * cores) * 100;   // ΣΔcumulativeCPUUsage = 6+4+0 = 10 秒
    /* 这条断言守的是「除过一次核数」：漏除会高 cores 倍、重复除会低到 1/cores。两倍带宽足以把它们都挡在外面，
     * 又不被 Δt 的毫秒级错位误伤——不去卡两成精度，那不是这条用例能证明的东西 */
    const ratio = s2.value / expected;
    assert.ok(ratio >= 0.5 && ratio <= 2,
      "归一化 " + s2.value + " 应与 " + Math.round(expected) + " 同一量级（ΣΔ秒÷(Δt×核数)）；漏除核数会高 " + cores + " 倍、重复除会低到 1/" + cores);
    assert.equal(s2.values.procs, 3);
    assert.ok(s2.values.evP95Ms === null || (typeof s2.values.evP95Ms === "number" && isFinite(s2.values.evP95Ms)), "evP95Ms 有限数或 null");
    assert.ok(s2.values.evMaxMs === null || (typeof s2.values.evMaxMs === "number" && isFinite(s2.values.evMaxMs)), "evMaxMs 有限数或 null");
    const mem = client.samples()["memory:electron"];
    assert.equal(mem.value, (1000 + 2000 + 500) * 1024, "workingSetSize KB→字节");
    assert.equal(mem.quality, "partial", "工作集与 RSS 混合求和、共享内存可能重复计数 → partial（与其它进程树样本同口径）");
    assert.equal(mem.values.privateBytes, null, "非 Windows 无 privateBytes → null");
    const procs = client.samples()["processes:electron"];
    assert.equal(procs.value, 3, "行数=真实进程数");
    assert.equal(procs.detail.list.length, 3);
    for (const row of procs.detail.list) {
      assert.ok(typeof row.type === "string" && row.pid > 0 && typeof row.rss === "number" && typeof row.ageSec === "number");
    }
    const up = client.samples()["uptime:electron"];
    assert.equal(up.state, "ok");
    assert.equal(up.value, 3600);
    assert.equal(up.values.startedAt, t0);
  } finally { client.dispose(); elReset(); }
});

test("cpu:electron PID 复用（同 pid 不同 creationTime）→ 重置基线回 loading", async () => {
  const t0 = Date.now() - 1000 * 1000;
  EL.app = fakeApp([
    [proc(10, "Browser", t0, 100, 0, 100)],
    [proc(10, "Browser", t0 + 5000, 130, 0, 100)],
    [proc(10, "Browser", t0 + 5000, 140, 0, 100)],
  ]);
  const client = await runKeys(["cpu:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading");
    EL.metricsGen++; await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:electron", s1.sampledAt);
    assert.equal(s2.state, "loading", "身份集合变化（PID 复用）必须重置基线，不出假差分");
    EL.metricsGen++; await sleep(30);
    client.refreshNow();
    const s3 = await waitSample(client, "cpu:electron", s2.sampledAt);
    assert.equal(s3.state, "ok");
    assert.ok(s3.value > 0 && isFinite(s3.value), "新基线起步后有有效值: " + s3.value);
  } finally { client.dispose(); elReset(); }
});

test("processes:electron 行数=进程数、>40 截断标 truncated；details:false 不构建 detail", async () => {
  const t0 = Date.now() - 60 * 1000;
  const many = [];
  for (let i = 1; i <= 41; i++) many.push(proc(i, i % 2 ? "Tab" : "Utility", t0, i, i * 0.1, 100));
  EL.app = fakeApp([many]);
  const client = await runKeys(["processes:electron"]);
  try {
    const s = await waitSample(client, "processes:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.value, 41, "value=真实进程数（不被明细上限截断）");
    assert.equal(s.detail.list.length, 40, "明细 ≤40 行");
    assert.equal(s.detail.truncated, true, "截断必须标注");
    assert.equal(client.samples()["memory:electron"], undefined, "未订阅的键不出样本");
  } finally { client.dispose(); }
  EL.app = fakeApp([many]);
  const client2 = await runKeys(["processes:electron"], { details: false });
  try {
    const s2 = await waitSample(client2, "processes:electron");
    assert.equal(s2.value, 41);
    assert.equal(s2.detail, undefined, "details=false 不得构建 detail");
  } finally { client2.dispose(); elReset(); }
});

test("无 Electron（纯 Node）→ electron 采集器 unavailable no-electron，不抛", async () => {
  EL.app = null;   // 显式「已解析为无」——等价纯 Node require("electron") MODULE_NOT_FOUND 的缓存结果
  const client = await runKeys(["cpu:electron", "memory:electron", "processes:electron", "uptime:electron", "storage:electron"]);
  try {
    for (const key of ["cpu:electron", "memory:electron", "processes:electron", "uptime:electron", "storage:electron"]) {
      const s = await waitSample(client, key);
      assert.equal(s.state, "unavailable", key);
      assert.equal(s.reason, "no-electron", key);
      assert.equal(s.retryMs, 600000, key + " 稳定结论延长重探");
    }
  } finally { client.dispose(); elReset(); }
});

test("uptime:electron 取不到 Browser 进程 → unavailable", async () => {
  const t0 = Date.now() - 5000;
  EL.app = fakeApp([[proc(10, "Tab", t0, 1, 0, 100)]]);
  const client = await runKeys(["uptime:electron"]);
  try {
    const s = await waitSample(client, "uptime:electron");
    assert.equal(s.state, "unavailable");
    assert.equal(s.reason, "no-browser-process");
  } finally { client.dispose(); elReset(); }
});

const EL_PATHS = { logs: "/lg", cache: "/cch", temp: "/cch/sub", crashDumps: "/crash", userData: "/ud" };

test("storage:electron 受控扫描：父子去重、符号链接不计、权限错误 partial、行不带完整路径", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg"); treeFile(tree, "/lg", "a.log", 10);
  treeDir(tree, null, "/cch"); treeFile(tree, "/cch", "c.dat", 5);
  treeDir(tree, "/cch", "sub"); treeFile(tree, "/cch/sub", "b.dat", 20);   // temp 根是 cache 根的后代 → 去重剔除
  treeDir(tree, null, "/crash"); treeFile(tree, "/crash", "d.dmp", 3);
  treeDir(tree, null, "/ud");
  treeDir(tree, "/ud", "Cache"); treeFile(tree, "/ud/Cache", "f1", 5);
  tree.get("/ud/Cache").entries.push({ name: "lnk", link: true });          // 符号链接：不计大小不递归
  treeDir(tree, "/ud", "Code Cache");
  treeDir(tree, "/ud", "GPUCache", { eacces: true });                       // EACCES → 该角色 partial
  treeDir(tree, "/ud", "Session Storage"); treeFile(tree, "/ud/Session Storage", "s", 2);
  treeDir(tree, "/ud", "Local Storage");
  treeDir(tree, "/ud", "IndexedDB");
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  EL.scanFs = fakeFs(tree);
  const client = await runKeys(["storage:electron"]);
  try {
    const s = await waitSample(client, "storage:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.quality, "partial");
    assert.equal(s.coverage, "whitelisted-dirs");
    assert.equal(s.value, 45, "逻辑字节求和：10+25+3+5+2（链接 0、子根去重不重复计）");
    assert.equal(s.values.partial, true, "GPUCache EACCES → partial");
    const byId = {};
    for (const row of s.detail.dirs) { byId[row.id] = row; assert.ok(!String(row.id).includes("/"), "id 是角色键不是路径"); assert.ok(!String(row.label).includes("/ud"), "label 不输出完整路径"); }
    assert.equal(byId["cache"].bytes, 25, "cache 含被去重的 sub 内容且只计一次");
    assert.equal(byId["temp"], undefined, "后代根被父子去重剔除");
    assert.equal(byId["userData-Cache"].bytes, 5, "符号链接不计");
    assert.equal(byId["userData-GPUCache"].quality, "partial");
    assert.equal(byId["crashDumps"].bytes, 3);
  } finally { client.dispose(); elReset(); }
});

/* 文件身份键：Stats.ino 是 Number，NTFS 的文件引用号常超过 2^53（Windows 实测 146085512913584585），
 * Number() 之后相邻几个文件会落到同一个值。原先直接拿 (dev, ino) 当键，不同的文件被当成硬链接并掉。 */
test("storage:electron 文件身份键：ino 超过 2^53 的相邻文件不能被并成硬链接；真硬链接仍只计一次", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg");
  const base = 146085512913584585n;
  const asNumber = (big) => Number(big);   // base、base+1n、base+2n 的 Number() 是同一个值
  assert.equal(asNumber(base), asNumber(base + 1n), "前提：夹具的三个 ino 在 Number 口径下无法区分");
  treeFile(tree, "/lg", "a.log", 10, { ino: asNumber(base), inoBig: base });
  treeFile(tree, "/lg", "b.log", 7, { ino: asNumber(base + 1n), inoBig: base + 1n });
  treeFile(tree, "/lg", "hard.dat", 3, { ino: asNumber(base + 2n), inoBig: base + 1n });   // 与 b.log 同一个文件（硬链接）
  const plain = fakeFs(tree);
  EL.scanFs = Object.assign({}, plain, {
    async lstat(p, opts) {
      if (!(opts && opts.bigint)) return plain.lstat(p);
      const n = tree.get(p) || null;
      if (!n) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: BigInt(n.size), dev: 2n, ino: n.inoBig };
    },
  });
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  const client = await runKeys(["storage:electron"]);
  try {
    const s = await waitSample(client, "storage:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.value, 10 + 7, "a.log 与 b.log 是不同文件（各计一次）；hard.dat 与 b.log 是同一个文件（硬链接只计一次）");
    const byId = {};
    for (const row of s.detail.dirs) byId[row.id] = row;
    assert.equal(byId["logs"].bytes, 17);
  } finally { client.dispose(); elReset(); }
});

test("storage:electron 精确身份取不到时不做去重：ino 不是安全整数、又没有 bigint stat 可用 → 各文件都计", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg");
  const unsafe = 146085512913584580;   // 不安全整数；夹具 fs 不认 bigint 选项
  treeFile(tree, "/lg", "a.log", 10, { ino: unsafe });
  treeFile(tree, "/lg", "b.log", 7, { ino: unsafe });
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  EL.scanFs = fakeFs(tree);
  const client = await runKeys(["storage:electron"]);
  try {
    const s = await waitSample(client, "storage:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.value, 17, "分不清是不是同一个文件时宁可多算，不把可能不同的文件并掉");
  } finally { client.dispose(); elReset(); }
});

test("storage:electron 条目上限与深度上限 → partial", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg"); treeDir(tree, null, "/cch"); treeDir(tree, null, "/crash");
  treeDir(tree, null, "/ud");
  for (const name of ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"]) treeDir(tree, "/ud", name);
  for (let i = 0; i < 20005; i++) treeFile(tree, "/cch", "f" + i, 1);
  let deep = treeDir(tree, "/ud/Cache", "d1");                    // 深度链 d1..d9，文件在 d9 → 超深度 8
  for (let i = 2; i <= 9; i++) deep = treeDir(tree, deep, "d" + i);
  treeFile(tree, deep, "deep.txt", 1);
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  EL.scanFs = fakeFs(tree);
  const client = await runKeys(["storage:electron"]);
  try {
    const s = await waitSample(client, "storage:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.values.partial, true, "条目/深度超限 → partial");
    assert.ok(s.values.scanned >= 20000 && s.values.scanned <= 20100, "条目上限生效: " + s.values.scanned);
    assert.ok(s.value <= 20010, "超限后停止计数");
  } finally { client.dispose(); elReset(); }
});

test("storage:electron 单轮超时 → partial（不阻塞主线程）", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg"); treeDir(tree, null, "/crash");
  treeDir(tree, null, "/cch");
  for (let i = 1; i <= 12; i++) { treeDir(tree, "/cch", "s" + i); treeFile(tree, "/cch/s" + i, "x", 1); }
  treeDir(tree, null, "/ud");
  for (const name of ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"]) treeDir(tree, "/ud", name);
  const slow = fakeFs(tree);
  const rawReaddir = slow.readdir;
  slow.readdir = async (...a) => { await sleep(12); return rawReaddir(...a); };
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  EL.scanFs = slow;
  EL.scanTimeoutMs = 40;
  const client = await runKeys(["storage:electron"]);
  try {
    const s = await waitSample(client, "storage:electron");
    assert.equal(s.state, "ok");
    assert.equal(s.values.partial, true, "超时限 → partial（不冒充完整结果）");
  } finally { client.dispose(); elReset(); }
});

test("宿主用量库路径：宿主给了同源解析就用它；独立运行时双别名按 env 键序取后（后到的空值弃用整个 env 来源），只认 ~ 展开与绝对路径", async () => {
  const homeDb = path.join(os.homedir(), ".zcode", "cli", "db", "db.sqlite");
  const statted = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-hostdb-"));
  let extra = null;
    const run = async (viaOpts) => { extra = viaOpts || null;
    statted.length = 0;
    EL.scanFs = {   // 真实 fs 的只读替身：只 stat（记下路径）/ lstat / readdir，一律不读内容
      lstat: (...a) => fs.promises.lstat(...a),
      stat: async (p) => { statted.push(String(p)); return fs.promises.stat(p); },
      readdir: (...a) => fs.promises.readdir(...a),
      readFile: async () => { throw new Error("scan must not read file contents"); },
    };
    const client = await runKeys(["storage:plugin"], Object.assign({ details: true }, extra));
    try { await waitSample(client, "storage:plugin"); } finally { client.dispose(); }
    return statted.filter((p) => p.endsWith("db.sqlite"));
  };
  const setEnv = (pairs) => { delete process.env.ZCODE_SESSION_DB_PATH; delete process.env.ZCODE_SESSION_DB; for (const [k, v] of pairs) process.env[k] = v; };
  /* 内置镜像经 rcPathJoin（恒 "/" 连接）拼 HOME：Windows 上是混合分隔符，对 fs 调用等价——
   * 语义断言按 normalize 对齐，不锁分隔符 cosmetics。 */
  const normAll = (rows) => rows.map((p) => path.normalize(p));
  try {
    EL.here = dir; EL.pluginCache = path.join(dir, "missing-cache");
    // 1) 宿主来源优先：env 里另有一个值也不看
    setEnv([["ZCODE_SESSION_DB_PATH", "/env/should-not-win/db.sqlite"]]);
    // inject-main 经 createSysmonClient 的 opts 传入（05 分片接进 04 分片的缝），不是直接改缝
    assert.deepEqual(await run({ hostDbFile: () => "/host/resolved/db.sqlite" }), ["/host/resolved/db.sqlite"], "宿主给的路径只用它（-wal/-shm 不存在时只 stat 主文件）");
    EL.hostDbFile = () => "/stale/previous-instance/db.sqlite";
    assert.deepEqual(await run({ hostDbFile: () => "/host/resolved/db.sqlite" }), ["/host/resolved/db.sqlite"], "新建实例的来源覆盖缝上的旧值");
    assert.deepEqual(await run({ hostDbFile: () => "" }), ["/env/should-not-win/db.sqlite"], "宿主解析不出（空串）→ 回落内置镜像");
    // 2) 独立运行：键序在后的别名胜出。期望按运行时实际枚举序推导：Windows 的 process.env 按环境块
    //    序（OS 排序）枚举，POSIX 按插入序枚举——断言不能写死具体别名，只能锁定「枚举序靠后者胜出」。
    const lastAlias = () => Object.keys(process.env).filter((k) => k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB").pop();
    const LAST = lastAlias();
    const OTHER = LAST === "ZCODE_SESSION_DB" ? "ZCODE_SESSION_DB_PATH" : "ZCODE_SESSION_DB";
    setEnv([[OTHER, "/first/db.sqlite"], [LAST, "/second/db.sqlite"]]);
    assert.deepEqual(await run(), [process.env[lastAlias()]], "不传来源 → 内置镜像；枚举序靠后的别名胜出（与 zusage.resolve_db_path / resolveHostDbDir 同序）");
    setEnv([[LAST, "/second/db.sqlite"], [OTHER, "/first/db.sqlite"]]);
    assert.deepEqual(await run(), [process.env[lastAlias()]], "胜者始终是设置后的枚举序靠后者（POSIX=插入序、Windows=环境块排序序）");
    // 3) 后到的是空值 → 弃用整个 env 来源，回落 HOME 默认库
    setEnv([[OTHER, "/first/db.sqlite"], [LAST, ""]]);
    assert.deepEqual(normAll(await run()), [homeDb], "靠后别名是空值 → 弃用整个 env 来源（不是「取前一个非空的」）");
    setEnv([[OTHER, "/first/db.sqlite"], [LAST, "   "]]);
    assert.deepEqual(normAll(await run()), [homeDb], "纯空白等同空");
    // 4) 只认 ~ 展开与绝对路径
    setEnv([["ZCODE_SESSION_DB_PATH", "~/custom/db.sqlite"]]);
    assert.deepEqual(normAll(await run()), [path.join(os.homedir(), "custom", "db.sqlite")]);
    setEnv([["ZCODE_SESSION_DB_PATH", "relative/db.sqlite"]]);
    assert.deepEqual(normAll(await run()), [homeDb], "相对路径无法镜像 → 回落");
    setEnv([["ZCODE_SESSION_DB_PATH", "~/db.sqlite"], ["ZCODE_SESSION_DB", "relative/x.sqlite"]]);
    // 这里两别名的插入序与上面相反：期望同样按设置后的实际枚举序推导（LAST 是第 1 步之后算的）
    assert.deepEqual(normAll(await run()), lastAlias() === "ZCODE_SESSION_DB_PATH"
      ? [path.join(os.homedir(), "db.sqlite")]
      : [homeDb], "靠后别名是 ~ 则展开生效；是相对路径则弃用整个 env 来源回落 HOME");
  } finally {
    setEnv([]); elReset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("storage:plugin：用量库只 stat 不读、shared:true；.pre-/.tmp- 归 backups；真实临时目录", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-here-"));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-cache-"));
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-db-"));
  const dbPath = path.join(dbDir, "db.sqlite");
  let readTried = false;
  try {
    fs.writeFileSync(path.join(dir, "diag-1.json"), "1234567890");          // 10B
    fs.writeFileSync(path.join(dir, ".pre-backup-a"), "1234567");           // 7B → backups
    fs.mkdirSync(path.join(dir, ".tmp-x"));
    fs.writeFileSync(path.join(dir, ".tmp-x", "f"), "123");                 // 3B → backups
    fs.writeFileSync(path.join(cacheDir, "c"), "12345");                    // 5B
    fs.writeFileSync(dbPath, "x".repeat(100));
    process.env.ZCODE_SESSION_DB_PATH = dbPath;
    EL.here = dir;
    EL.pluginCache = cacheDir;
    EL.scanFs = {   // 真实 fs 的只读守卫：readFile 一律拒绝——扫描只允许 stat/lstat/readdir
      lstat: (...a) => fs.promises.lstat(...a),
      stat: (...a) => fs.promises.stat(...a),
      readdir: (...a) => fs.promises.readdir(...a),
      readFile: async () => { readTried = true; throw new Error("scan must not read file contents"); },
    };
    const client = await runKeys(["storage:plugin"]);
    const s = await waitSample(client, "storage:plugin");
    assert.equal(s.state, "ok");
    assert.equal(s.values.partial, false, "全部角色定位成功 → 非 partial");
    assert.equal(s.value, 125, "10+7+3+5+100");
    const byId = {};
    for (const row of s.detail.dirs) byId[row.id] = row;
    assert.equal(byId["runtime"].bytes, 10);
    assert.equal(byId["backups"].bytes, 10, ".pre-*/.tmp-* 单列 backups 角色行");
    assert.equal(byId["pluginCache"].bytes, 5);
    assert.equal(byId["hostDb"].bytes, 100);
    assert.equal(byId["hostDb"].shared, true, "宿主用量库行标 shared");
    assert.equal(readTried, false, "全程只取大小，绝不读文件内容");
    client.dispose();
    elReset();
    EL.here = dir;
    EL.pluginCache = path.join(dbDir, "missing-cache");   // 定位到路径但目录不存在 → partial
    const client2 = await runKeys(["storage:plugin"]);
    try {
      const s2 = await waitSample(client2, "storage:plugin");
      assert.equal(s2.values.partial, true, "插件缓存定位不到 → partial");
      assert.ok(!s2.detail.dirs.some((r) => r.id === "pluginCache"));
    } finally { client2.dispose(); }
  } finally {
    delete process.env.ZCODE_SESSION_DB_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
    elReset();
  }
});

test("插件子进程（macOS ps 口径）：pcpu/rss/行内容、消失即摘除、无子进程有效 0", async () => {
  EL.platform = "darwin";   // 钉住 ps 分支：省略时按 process.platform 走，Windows 上 probe 无 darwin/win32 实现会恒 unavailable
  EL.ps = async () => ({ error: null, stdout: process.pid + "  12.5  20480  00:01:00\n" });
  relay.children.set(999999998, { born: Date.now() - 5000 });              // 已退出的 pid（ESRCH）
  relay.children.set(process.pid, { born: Date.now() - 61000, id: "serve" });
  const client = await runKeys(["cpu:plugin", "memory:plugin", "processes:plugin"]);
  try {
    const cpu = await waitSample(client, "cpu:plugin");
    assert.equal(cpu.state, "ok");
    assert.equal(cpu.quality, "partial");
    assert.equal(cpu.coverage, "attributable-processes");
    assert.equal(cpu.value, 12.5, "ps pcpu 直接聚合（不除核数）");
    assert.equal(cpu.values.procs, 1);
    const row = cpu.detail.list[0];
    assert.equal(row.id, "serve");
    assert.equal(row.pid, process.pid);
    assert.equal(row.cpu, 12.5);
    assert.equal(row.rss, 20480 * 1024, "rss KB→字节");
    assert.ok(row.ageSec >= 55 && row.ageSec <= 70, "ageSec≈61: " + row.ageSec);
    assert.equal((await waitSample(client, "memory:plugin")).value, 20480 * 1024);
    assert.equal((await waitSample(client, "processes:plugin")).value, 1);
    assert.equal(relay.children.has(999999998), false, "查不到的子进程从 relay 摘除");
    assert.equal(relay.children.has(process.pid), true);
  } finally { client.dispose(); elReset(); }
  EL.platform = "darwin";   // 第二半段同样钉住 ps 分支（win32 下 cpu/processes:plugin 按规格 unavailable）
  const client2 = await runKeys(["cpu:plugin", "processes:plugin"]);
  try {
    const cpu2 = await waitSample(client2, "cpu:plugin");
    assert.equal(cpu2.state, "ok");
    assert.equal(cpu2.quality, "partial");
    assert.equal(cpu2.value, 0, "无可归属进程：有效 0");
    assert.equal(cpu2.values.procs, 0);
    assert.equal((await waitSample(client2, "processes:plugin")).value, 0);
  } finally { client2.dispose(); elReset(); }
});

test("cpu:plugin Linux /proc 差分与 diskIo:plugin io 差分（平台经注入缝强制）", async () => {
  EL.platform = "linux";
  relay.children.set(process.pid, { born: Date.now() - 60000, id: "serve" });
  const files = new Map();
  const statTxt = (ut, st) => process.pid + " (python3) S 1 1 1 0 -1 0 0 0 0 0 0 " + ut + " " + st + " 0 0 0 0 0 0";
  files.set("/proc/" + process.pid + "/stat", statTxt(60, 40));
  files.set("/proc/" + process.pid + "/status", "Name:\tpython3\nVmRSS:\t  2048 kB\n");
  files.set("/proc/" + process.pid + "/io", "read_bytes: 1000\nwrite_bytes: 200\nsyscr: 1\n");
  const seam = {
    readFile: async (p) => {
      if (!files.has(p)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return files.get(p);
    },
  };
  EL.scanFs = seam;
  const client = await runKeys(["cpu:plugin"]);
  try {
    const s1 = await waitSample(client, "cpu:plugin");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.procs, 1);
    files.set("/proc/" + process.pid + "/stat", statTxt(100, 60));   // Δticks = 50 → 0.5 CPU 秒
    EL.probeGen++;
    await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.source, "procfs");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    const expected = 0.5 / dtSec * 100;
    assert.ok(Math.abs(s2.value - expected) <= expected * 0.3, "tick 差分 " + s2.value + " ≈ " + Math.round(expected));
    assert.equal(s2.detail.list[0].rss, 2048 * 1024);
  } finally { client.dispose(); elReset(); }
  files.set("/proc/" + process.pid + "/io", "read_bytes: 2600\nwrite_bytes: 950\nsyscr: 2\n");
  relay.children.set(process.pid, { born: Date.now() - 60000, id: "serve" });
  EL.platform = "linux";
  EL.scanFs = seam;   // elReset 会清注入缝，client2 前重挂
  const client2 = await runKeys(["diskIo:plugin"]);
  try {
    const s1 = await waitSample(client2, "diskIo:plugin");
    assert.equal(s1.state, "loading");
    files.set("/proc/" + process.pid + "/io", "read_bytes: 3600\nwrite_bytes: 1950\nsyscr: 3\n");
    await sleep(30);
    client2.refreshNow();
    const s2 = await waitSample(client2, "diskIo:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.ok(s2.values.read > 0 && s2.values.write > 0, "io 差分出正速率: " + JSON.stringify(s2.values));
  } finally { client2.dispose(); elReset(); }
});

test("network:plugin 首拍 loading、字节差分速率、无流量有效 0", async () => {
  const before = { rx: relay.rxBytes, tx: relay.txBytes };
  const client = await runKeys(["network:plugin"]);
  try {
    const s1 = await waitSample(client, "network:plugin");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.txTotal, before.tx);
    relay.tx(500); relay.rx(200);
    await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "network:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.coverage, "owned-request-layer");
    assert.equal(s2.source, "owned-requests");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    assert.ok(Math.abs(s2.values.tx - 500 / dtSec) <= s2.values.tx * 0.3, "tx 速率 " + s2.values.tx + " ≈ " + Math.round(500 / dtSec));
    assert.ok(Math.abs(s2.values.rx - 200 / dtSec) <= s2.values.rx * 0.3, "rx 速率 " + s2.values.rx + " ≈ " + Math.round(200 / dtSec));
    assert.equal(s2.values.txTotal, before.tx + 500);
    assert.equal(s2.values.rxTotal, before.rx + 200);
    await sleep(30);
    client.refreshNow();
    const s3 = await waitSample(client, "network:plugin", s2.sampledAt);
    assert.equal(s3.state, "ok", "无流量是有效 0 不是 loading");
    assert.equal(s3.values.rx, 0);
    assert.equal(s3.values.tx, 0);
  } finally { client.dispose(); elReset(); }
});

test("uptime:plugin 取中继 startedAt（模块首次加载）", async () => {
  const client = await runKeys(["uptime:plugin"]);
  try {
    const s = await waitSample(client, "uptime:plugin");
    assert.equal(s.state, "ok");
    assert.equal(s.unit, "seconds");
    assert.equal(s.values.startedAt, relay.startedAt);
    assert.ok(s.value >= 0 && isFinite(s.value));
  } finally { client.dispose(); elReset(); }
});

test("Windows 平台：解释器缺席 → unavailable no-helper（60s 退避）；processes:plugin 三平台 ok；darwin diskIo:plugin 仍 no-process-io", async () => {
  EL.platform = "win32";
  EL.python = "python";   // 跳过 config.json 读取，直接钉解释器；命令出口仍走 EL.ps 替身，不触真实进程
  relay.children.set(process.pid, { born: Date.now(), id: "serve" });
  const calls = [];
  EL.ps = async (cmd, args, timeoutMs) => { calls.push({ cmd, args, timeoutMs }); return { error: { code: "ENOENT" }, stdout: "" }; };
  const client = await runKeys(["cpu:plugin", "memory:plugin", "processes:plugin", "diskIo:plugin"]);
  try {
    const cpu = await waitSample(client, "cpu:plugin");
    assert.equal(cpu.state, "unavailable");
    assert.equal(cpu.reason, "no-helper");
    assert.equal(cpu.retryMs, 60000, "助手缺席按 RC_RETRY_HELPER 延长重探，不是瞬时错误");
    assert.equal((await waitSample(client, "memory:plugin")).reason, "no-helper");
    const io = await waitSample(client, "diskIo:plugin");
    assert.equal(io.state, "unavailable");
    assert.equal(io.reason, "no-helper");
    const proc = await waitSample(client, "processes:plugin");
    assert.equal(proc.state, "ok", "进程数只需中继存活校验，Windows 无需助手");
    assert.equal(proc.value, 1);
    assert.equal(proc.source, "rcRelay");
    assert.equal(calls.length >= 1, true, "助手被调用");
    assert.equal(calls[0].cmd, "python");
    assert.deepEqual(calls[0].args.slice(0, 3), ["-B", "-I", "-c"], "助手源码经 -c 传入");
    assert.equal(calls[0].args[4], String(process.pid), "pid 列表作 argv[1]");
    assert.equal(calls[0].timeoutMs, 4000, "超时沿用既有 4000ms");
  } finally { client.dispose(); elReset(); }
  EL.platform = "darwin";   // macOS 插件磁盘 I/O 维持 unavailable（本批只补 Windows）
  const client2 = await runKeys(["diskIo:plugin"]);
  try {
    const io2 = await waitSample(client2, "diskIo:plugin");
    assert.equal(io2.state, "unavailable");
    assert.equal(io2.reason, "no-process-io");
    assert.equal(io2.retryMs, 600000);
  } finally { client2.dispose(); elReset(); }
});

test("win32 助手输出：8 列解析、CPU 100ns 计数差分（单核不除核数）、内存工作集+PrivateUsage、磁盘 I/O process-io-counters", async () => {
  EL.platform = "win32";
  EL.python = "python";
  const born = Date.now() - 60000;
  const row = (ker, usr, ioR, ioW) => process.pid + " " + born + " " + ker + " " + usr + " 20480000 10240000 " + ioR + " " + ioW + "\n";
  /* 三段各自单采集器跑（同组多采集器并发首拍会各自起一次探针，与 darwin/linux 同一行径）：
   * 相邻行 CPU +0.5s、I/O +1000/+750，无论探针消费到第几行，相邻两拍的差分都成立。 */
  const mk = (rows) => { let q = rows.slice(); return async () => ({ error: null, stdout: q.length > 1 ? q.shift() : q[0] }); };
  /* CPU：首拍 loading → 100ns 计数差分。 */
  relay.children.set(process.pid, { born, id: "serve" });
  EL.ps = mk([row(10000000, 20000000, 1000, 200), row(12500000, 22500000, 2000, 950)]);
  const client = await runKeys(["cpu:plugin"]);
  try {
    const s1 = await waitSample(client, "cpu:plugin");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.procs, 1);
    EL.probeGen++;
    await sleep(260);   // 窗口拉开 ≥250ms（tests 规则）：快拍下 sampledAt 与单调钟的毫秒级错动会吃掉 30% 容差
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.coverage, "attributable-processes");
    assert.equal(s2.source, "winapi");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    const expected = 0.5 / dtSec * 100;   // Δ0.5 CPU 秒 ÷ 实际间隔：单核百分比（不除核数）
    assert.ok(Math.abs(s2.value - expected) <= expected * 0.3, "100ns 计数差分 " + s2.value + " ≈ " + Math.round(expected));
    const row0 = s2.detail.list[0];
    assert.equal(row0.pid, process.pid);
    assert.equal(row0.rss, 20480000, "工作集已是字节，不再乘 1024");
    assert.ok(row0.ageSec >= 55 && row0.ageSec <= 70, "ageSec≈60: " + row0.ageSec);
  } finally { client.dispose(); elReset(); }
  /* 内存：工作集合计 + PrivateUsage。 */
  EL.platform = "win32";   // elReset 归零后必须重钉：否则回落 process.platform，非 Windows 平台走错解析器（2026-12-05 基线实证）
  EL.python = "python";   // 密闭性：避免 rcPythonCmd 读仓库根 config.json（断言不依赖它）
  relay.children.set(process.pid, { born, id: "serve" });
  EL.ps = mk([row(10000000, 20000000, 1000, 200)]);
  const client2 = await runKeys(["memory:plugin"]);
  try {
    const mem = await waitSample(client2, "memory:plugin");
    assert.equal(mem.state, "ok");
    assert.equal(mem.value, 20480000);
    assert.equal(mem.values.privateBytes, 10240000, "PrivateUsage 进 values（与 memory:electron 同形）");
    assert.equal(mem.source, "winapi");
  } finally { client2.dispose(); elReset(); }
  /* 磁盘 I/O：相邻行差分出正速率，coverage/source 如实标 process-io-counters。 */
  EL.platform = "win32";   // 同上：elReset 后重钉
  EL.python = "python";   // 密闭性：避免 rcPythonCmd 读仓库根 config.json
  relay.children.set(process.pid, { born, id: "serve" });
  EL.ps = mk([row(10000000, 20000000, 1000, 200), row(10000000, 20000000, 2600, 950)]);
  const client3 = await runKeys(["diskIo:plugin"]);
  try {
    const io1 = await waitSample(client3, "diskIo:plugin");
    assert.equal(io1.state, "loading");
    EL.probeGen++;
    await sleep(260);   // 同上：速率断言窗口拉开
    client3.refreshNow();
    const io2 = await waitSample(client3, "diskIo:plugin", io1.sampledAt);
    assert.equal(io2.state, "ok");
    assert.equal(io2.coverage, "process-io-counters");
    assert.equal(io2.source, "GetProcessIoCounters");
    assert.ok(io2.values.read > 0 && io2.values.write > 0, "I/O 计数差分出正速率: " + JSON.stringify(io2.values));
  } finally { client3.dispose(); elReset(); }
});

test("win32 PID 复用守卫：创建时间与登记 born 相差超容差 → 跳过该 pid 并在 detail 标 reused", async () => {
  EL.platform = "win32";
  EL.python = "python";
  const born = Date.now();
  relay.children.set(process.pid, { born, id: "serve" });
  const rows = [
    process.pid + " " + (born - 3600000) + " 10000000 10000000 40960000 81920000 0 0\n",   // 创建时刻比登记早 1 小时：复用 pid
  ];
  EL.ps = async () => ({ error: null, stdout: rows[0] });
  const client = await runKeys(["cpu:plugin"]);
  try {
    const s1 = await waitSample(client, "cpu:plugin");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.procs, 0, "复用 pid 不进差分基线");
    EL.probeGen++;
    await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.value, 0, "无计时基线：有效 0，不把别的进程的 CPU 算进来");
    assert.equal(s2.detail.list[0].reused, true, "detail 标出 pid-reused");
    assert.equal(s2.detail.list[0].rss, null, "复用 pid 的工作集不同样计入");
  } finally { client.dispose(); elReset(); }
});

test("win32 助手异常：非零退出 → error helper-failed；退出 0 但解析不出行 → error parse-failed", async () => {
  EL.platform = "win32";
  EL.python = "python";
  relay.children.set(process.pid, { born: Date.now(), id: "serve" });
  EL.ps = async () => ({ error: { code: 1 }, stdout: "" });
  const client = await runKeys(["cpu:plugin"]);
  try {
    const s = await waitSample(client, "cpu:plugin");
    assert.equal(s.state, "error");
    assert.equal(s.reason, "helper-failed");
  } finally { client.dispose(); elReset(); }
  EL.platform = "win32";   // elReset 归零后必须重钉：第二段要在 win32 解析器下验 parse-failed（2026-12-05 基线实证）
  EL.python = "python";   // 密闭性：同上
  relay.children.set(process.pid, { born: Date.now(), id: "serve" });
  EL.ps = async () => ({ error: null, stdout: "not-a-number-row\n\n" });
  const client2 = await runKeys(["memory:plugin"]);
  try {
    const s2 = await waitSample(client2, "memory:plugin");
    assert.equal(s2.state, "error", "有存活子进程却一个 pid 都没读到：不冒充「无占用」");
    assert.equal(s2.reason, "parse-failed");
  } finally { client2.dispose(); elReset(); }
});

test("win32 解释器是 Store 存根：退出码 9009（数值 / 字符串两形）→ unavailable no-helper（环境里没有解释器，60s 退避），不是 helper-failed", async () => {
  for (const code of [9009, "9009"]) {
    EL.platform = "win32";
    EL.python = "python";
    relay.children.set(process.pid, { born: Date.now(), id: "serve" });
    EL.ps = async () => ({ error: { code }, stdout: "" });
    const client = await runKeys(["cpu:plugin"]);
    try {
      const s = await waitSample(client, "cpu:plugin");
      assert.equal(s.state, "unavailable", "code " + JSON.stringify(code) + "：存根不是瞬时故障");
      assert.equal(s.reason, "no-helper", "code " + JSON.stringify(code));
    } finally { client.dispose(); elReset(); }
  }
});

test("win32 真跑：真实 Python 助手 + 忙循环子进程（仅 Windows，非 win32 显式跳过）", { skip: process.platform !== "win32" && "非 Windows：真跑用例按平台跳过" }, async () => {
  const { spawn } = require("node:child_process");
  EL.platform = "win32";
  EL.python = "python";   // 与产品缺省一致（win32 平台默认 python）
  const child = spawn("python", ["-c", "x = 0\nfor i in range(120 * 1000 * 1000):\n    x += i"], { stdio: "ignore" });
  child.on("error", () => { });   // spawn 失败是异步 error 事件（tests 规则）：不让它成为未捕获异常
  relay.children.set(child.pid, { born: Date.now() - 30, id: "busy-loop" });
  const client = await runKeys(["cpu:plugin", "memory:plugin", "diskIo:plugin"]);
  try {
    await sleep(400);   // 让忙循环积累可差的 CPU 时间
    const s1 = await waitSample(client, "cpu:plugin");
    assert.equal(s1.state, "loading");
    assert.equal(s1.values.procs, 1, "真实助手读到登记的子进程");
    EL.probeGen++;
    await sleep(300);
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok", "真跑差分成立: " + JSON.stringify(s2));
    assert.ok(s2.value >= 0, "CPU ≥ 0: " + s2.value);
    assert.ok(s2.values.procs === 1, "创建时间与登记 born 对得上（未被复用守卫剔除）");
    const mem = await waitSample(client, "memory:plugin");
    assert.equal(mem.state, "ok");
    assert.ok(mem.value > 0, "工作集 > 0: " + mem.value);
    assert.equal(mem.values.procs, 1);
    EL.probeGen++;
    await sleep(30);
    client.refreshNow();
    const io1 = await waitSample(client, "diskIo:plugin");
    EL.probeGen++;
    await sleep(200);
    client.refreshNow();
    const io2 = await waitSample(client, "diskIo:plugin", io1.sampledAt);
    assert.equal(io2.state, "ok", "磁盘 I/O 计数差分成立: " + JSON.stringify(io2));
  } finally {
    client.dispose();
    try { child.kill(); } catch (e) { }
    relay.children.delete(child.pid);
    elReset();
  }
});

/* ---------- review 01（主进程采集器审查）修复回归 ---------- */

test("review m-4：evP95Ms 首拍无直方图样本回 null，不出假 0", async () => {
  const ev = EL.ev;
  assert.ok(ev, "RC_EV 未挂到注入缝");
  const stub = { count: 0, percentile: () => 5000000, max: 8000000, enable() { }, disable() { }, reset() { this.count = 0; } };
  const prev = { h: ev.h, enabled: ev.enabled };
  ev.h = stub; ev.enabled = false;
  const t0 = Date.now() - 1000 * 1000;
  EL.app = fakeApp([
    [proc(10, "Browser", t0, 100, 0, 100)],
    [proc(10, "Browser", t0, 106, 0, 100)],
  ]);
  const client = await runKeys(["cpu:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.values.evP95Ms, null, "首拍 count=0 → null（不发假 0）");
    assert.equal(s1.values.evMaxMs, null);
    stub.count = 12;   // 下一拍已有真实样本
    EL.metricsGen++;
    await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "cpu:electron", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.equal(s2.values.evP95Ms, 5, "纳秒→毫秒");
    assert.equal(s2.values.evMaxMs, 8);
  } finally { client.dispose(); ev.h = prev.h; ev.enabled = prev.enabled; elReset(); }
});

test("review m-5：getAppMetrics 同拍窗内重入复用 → cpu:electron 回 loading 不报 0%", async () => {
  const t0 = Date.now() - 1000 * 1000;
  EL.app = fakeApp([
    [proc(10, "Browser", t0, 100, 0, 100)],
    [proc(10, "Browser", t0, 130, 0, 100)],   // 计数推进，但测量窗未重开
  ]);
  const client = await runKeys(["cpu:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading");
    await sleep(30);
    client.refreshNow();   // 2s 窗内且未推进 metricsGen：metrics 复用同一次调用
    const s2 = await waitSample(client, "cpu:electron", s1.sampledAt);
    assert.equal(s2.state, "loading", "同窗复用 Δ=0 不得报 0%");
    assert.equal(s2.reason, "metrics-window-reuse");
    EL.metricsGen++;
    await sleep(30);
    client.refreshNow();
    const s3 = await waitSample(client, "cpu:electron", s2.sampledAt);
    assert.equal(s3.state, "ok", "真实新窗恢复实测");
    assert.ok(s3.value > 0, "有效差分值: " + s3.value);
  } finally { client.dispose(); elReset(); }
});

test("review m-1：network:plugin 计数回退回 loading 重建基线，不记 0", async () => {
  const client = await runKeys(["network:plugin"]);
  try {
    const s1 = await waitSample(client, "network:plugin");
    assert.equal(s1.state, "loading");
    relay.tx(500); relay.rx(200);
    await sleep(30);
    client.refreshNow();
    const s2 = await waitSample(client, "network:plugin", s1.sampledAt);
    assert.equal(s2.state, "ok");
    assert.ok(s2.values.tx > 0 && s2.values.rx > 0);
    relay.txBytes = Math.max(0, relay.txBytes - 10000);   // 进程重启式计数回退
    relay.rxBytes = Math.max(0, relay.rxBytes - 10000);
    await sleep(30);
    client.refreshNow();
    const s3 = await waitSample(client, "network:plugin", s2.sampledAt);
    assert.equal(s3.state, "loading", "计数回退本拍回 loading（不记 0 当真实值）");
    assert.equal(s3.values.txTotal, relay.txBytes, "基线已重建为回退后的累计值");
    relay.tx(300); relay.rx(100);
    await sleep(30);
    client.refreshNow();
    const s4 = await waitSample(client, "network:plugin", s3.sampledAt);
    assert.equal(s4.state, "ok", "下一拍恢复实测");
    assert.ok(s4.values.tx > 0 && s4.values.rx > 0);
  } finally { client.dispose(); elReset(); }
});

test("review m-6：目录扫描尊重 ctx.signal——中止后不再继续扫描", async () => {
  const tree = new Map();
  treeDir(tree, null, "/lg");
  for (let i = 0; i < 50; i++) treeFile(tree, "/lg", "f" + i, 1);
  treeDir(tree, null, "/cch"); treeFile(tree, "/cch", "c.dat", 5);
  treeDir(tree, null, "/crash"); treeFile(tree, "/crash", "d.dmp", 3);
  treeDir(tree, null, "/ud");
  for (const name of ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"]) { treeDir(tree, "/ud", name); treeFile(tree, "/ud/" + name, "x", 1); }
  EL.app = fakeApp([[proc(1, "Browser", Date.now() - 1000, 0, 0, 1)]], EL_PATHS);
  EL.scanFs = fakeFs(tree);
  const c = collect("storage:electron")[0];
  const now = { monoMs: Date.now(), wallMs: Date.now() };
  const ac1 = new AbortController();
  ac1.abort();
  const aborted = await c.run({ state: {}, now, details: true, intervalMs: 5000, signal: ac1.signal });
  assert.equal(aborted.state, "ok");
  assert.equal(aborted.values.scanned, 0, "已中止：不再扫描任何条目");
  assert.equal(aborted.values.partial, true, "中止标 partial（结果不冒充完整）");
  const ac2 = new AbortController();
  const live = await c.run({ state: {}, now, details: true, intervalMs: 5000, signal: ac2.signal });
  assert.ok(live.values.scanned >= 50, "未中止：正常扫描 " + live.values.scanned);
  assert.equal(live.values.partial, false);
  elReset();
});

test("review m-6：采集超时把 AbortController abort 到在途工作（ctx.signal 接线）", async () => {
  let captured = null;
  const stubs = [{ key: "storage:plugin", group: "dirs", timeoutMs: 30, run: (ctx) => { captured = ctx; return new Promise(() => { }); } }];
  const client = mod.createSysmonClient({ onFrame: () => { }, log: () => { }, collectors: stubs });
  try {
    client.applyConfig({ metrics: { cpu: false, mem: false, disk: false }, rc: { proto: 2, metrics: ["storage"], scopes: ["plugin"], intervals: { dirs: 60000 }, details: false } });
    client.setSubscribed(true);
    await sleep(150);
    assert.ok(captured, "ctx 已下发");
    assert.ok(captured.signal && typeof captured.signal.aborted === "boolean", "ctx.signal 是 AbortSignal");
    assert.equal(captured.signal.aborted, true, "超时即中止在途采集（不留悬挂异步工作）");
  } finally { client.dispose(); }
});

/* ======================= ZCode 进程树（app-scope-process-tree.md（git 历史），2026-11-30）=======================
 * 进程表 / nettop / Python 助手 / ioreg 全部经 EL.ps 替身注入（同一签名 (cmd,args,timeoutMs) => {error,stdout}），
 * 进程树走真实实现（treeProbe 置 null）；平台经 EL.platform 强制。绝不触真实系统命令——除了最后一条真跑
 * 内嵌 Python 助手的用例（只读本测试进程自己的计数器，没有 python3 就跳过）。 */
const I = mod._internals;
function elTree(platform) { elReset(); EL.treeProbe = null; EL.platform = platform || "darwin"; }   // treeProbe 置 null = 走真实进程树实现
/* e = 无关进程 900 的累计 CPU：T2 里让它变（+30 秒）——差分若不按树过滤，CPU 总量会被它带偏，数值断言直接变红 */
const LSTART = "Sat Nov 28 23:46:43 2026";   // ps lstart 列：进程创建时刻（PID 复用防护键）
const PS_HEAD = (a, b, c, d, e) => [
  "    1     0     100   0:10.00 " + LSTART + " launchd",
  "  100     1   50000   " + a + " " + LSTART + " ZCode",
  "  101   100   20000   " + b + " " + LSTART + " /Applications/ZCode.app/Contents/Frameworks/ZCode Helper.app/Contents/MacOS/ZCode Helper",
  "  102   101   30000   " + c + " " + LSTART + " zcode-cli",
  "  200   100   10000   " + d + " " + LSTART + " task-node",
  "  900     1   10000   " + (e || "0:50.00") + " " + LSTART + " unrelated",
].join("\n") + "\n";
const PS_T1 = PS_HEAD("1:00.00", "0:30.00", "0:12.50", "0:05.00");
const PS_T2 = PS_HEAD("1:01.00", "0:31.00", "0:14.50", "0:06.00", "1:20.00");
function psQueue(tables) {   // 每次调用取下一张表（最后一张重复给），并记下调用
  const calls = [];
  const fn = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "ps") return { error: null, stdout: tables.length > 1 ? tables.shift() : tables[0], stderr: "" };
    return { error: new Error("unexpected " + cmd), stdout: "", stderr: "" };
  };
  fn.calls = calls;
  return fn;
}
async function nextTick(client, key, prev) {
  EL.metricsGen++; EL.treeGen++;
  await sleep(30);
  client.refreshNow();
  return waitSample(client, key, prev.sampledAt);
}

test("进程树：ps 累计 CPU 时间格式、可执行名取基名、按父进程号求后代（孤儿 / 无关进程不算、有界防环）", () => {
  assert.equal(I.rcParsePsCpuSec("6:09.33"), 369.33);
  assert.equal(I.rcParsePsCpuSec("73:50.59"), 4430.59);
  assert.equal(I.rcParsePsCpuSec("1:02:03.45"), 3723.45);
  assert.equal(I.rcParsePsCpuSec("2-03:04:05.67"), 183845.67);
  assert.equal(I.rcParsePsCpuSec("-"), null);
  assert.equal(I.rcParsePsCpuSec("abc"), null);
  assert.equal(I.rcBaseName("/Applications/ZCode.app/Contents/Frameworks/ZCode Helper (Renderer).app/Contents/MacOS/ZCode Helper (Renderer)"), "ZCode Helper (Renderer)");
  assert.equal(I.rcBaseName("C:\\\\Tools\\\\node.exe"), "node.exe");
  assert.equal(I.rcBaseName("zcode-cli"), "zcode-cli");
  const rows = new Map([[1, { pid: 1, ppid: 0 }], [100, { pid: 100, ppid: 1 }], [101, { pid: 101, ppid: 100 }],
    [102, { pid: 102, ppid: 101 }], [200, { pid: 200, ppid: 100 }], [900, { pid: 900, ppid: 1 }], [901, { pid: 901, ppid: 1 }]]);
  assert.deepEqual([...I.rcTreeFromRows(rows, 100)].sort(), [100, 101, 102, 200], "后代全体；父进程是 1 的孤儿与无关进程不算");
  assert.deepEqual([...I.rcTreeFromRows(rows, 999)], [999], "根不在进程表里：只有根自己");
  const cyc = new Map([[5, { pid: 5, ppid: 6 }], [6, { pid: 6, ppid: 5 }], [7, { pid: 7, ppid: 7 }]]);
  assert.deepEqual([...I.rcTreeFromRows(cyc, 5)], [5, 6], "互相为父 / 自指：不空转");
  const parsed = I.rcParsePsTree(PS_T1, 100);
  assert.equal(parsed.rows.size, 6);
  assert.deepEqual([...parsed.tree].sort(), [100, 101, 102, 200]);
  assert.equal(parsed.rows.get(101).name, "ZCode Helper", "可执行名含空格且是完整路径：取基名");
  assert.equal(parsed.rows.get(101).cpuSec, 30);
  assert.equal(parsed.rows.get(100).ppid, 1);
  assert.equal(parsed.rows.get(102).rssKB, 30000);
  assert.equal(I.rcParsePsTree("", 100).rows.size, 0);
  assert.equal(parsed.rows.get(101).ident, LSTART, "lstart 列作 PID 复用防护键");
  assert.equal(parsed.rows.get(100).ident, LSTART);
});

test("进程树：ps lstart 列按年字段切分（英文 5 字段 / 中文区域 4 字段 / 个位数日 / 12 小时制 / 横线 / 旧格式行），comm 含空格不受影响", () => {
  const L = "Mon Nov 30 01:23:45 2026";
  const p1 = I.rcParsePsTree("  4242   100   1234   0:01.50 " + L + " /Applications/ZCode.app/Contents/Frameworks/ZCode Helper (Renderer).app/Contents/MacOS/ZCode Helper (Renderer)\n", 100);
  assert.equal(p1.rows.get(4242).ident, L);
  assert.equal(p1.rows.get(4242).name, "ZCode Helper (Renderer)", "lstart 之后的 comm 整体保留（含空格）再取基名");
  const zh = "六 11月/28 23:46:43 2026";   // 中文区域下 ps 的 lstart：同样是 5 个空白分隔字段
  const p2 = I.rcParsePsTree("  4242   100   1234   0:01.50 " + zh + " /usr/bin/python3.12\n", 100);
  assert.equal(p2.rows.get(4242).ident, zh, "中文区域只有 4 个字段：按年字段切，不按字段数、不按英文月名");
  assert.equal(p2.rows.get(4242).name, "python3.12");
  const p3 = I.rcParsePsTree("    7     1     100   0:00.01 Sun Nov  1 00:00:00 2026 /sbin/launchd\n", 1);   // 个位数日：Nov 与 1 之间两个空格
  assert.equal(p3.rows.get(7).ident, "Sun Nov  1 00:00:00 2026");
  assert.equal(p3.rows.get(7).name, "launchd");
  const p4 = I.rcParsePsTree("    8     1     100   0:00.01 - /usr/libexec/kextd\n", 1);   // 取不到创建时刻（横线）
  assert.equal(p4.rows.get(8).ident, "");
  assert.equal(p4.rows.get(8).name, "kextd");
  const p4b = I.rcParsePsTree("    9     1     100   0:00.01 - kextd\n", 1);
  assert.equal(p4b.rows.get(9).ident, "");
  assert.equal(p4b.rows.get(9).name, "kextd", "横线不混进可执行名");
  const pAm = I.rcParsePsTree("    9     1     100   0:00.01 Mon Nov 30 11:23:45 PM 2026 /Applications/X.app/Contents/MacOS/X\n", 1);   // 12 小时制：多一个字段
  assert.equal(pAm.rows.get(9).ident, "Mon Nov 30 11:23:45 PM 2026");
  assert.equal(pAm.rows.get(9).name, "X");
  const pYmd = I.rcParsePsTree("   10     1     100   0:00.01 一 28/11/2026 23:46:43 /sbin/launchd\n", 1);   // 年在月日里：仍认得出
  assert.equal(pYmd.rows.get(10).ident, "一 28/11/2026 23:46:43");
  assert.equal(pYmd.rows.get(10).name, "launchd");
  const p5 = I.rcParsePsTree("  300   200   1234   0:01.00 new-kid\n", 100);   // 不带 lstart 的旧格式行
  assert.equal(p5.rows.get(300).ident, "");
  assert.equal(p5.rows.get(300).name, "new-kid");
});

test("进程树：同名进程复用同一 pid（创建时刻不同）不拿旧进程的累计当基线——即使计数没有倒退", async () => {
  elTree("darwin");
  const t0 = Date.now() - 3600 * 1000;
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", t0, 10, 0, 1000)]]);
  const T1 = PS_HEAD("1:00.00", "0:30.00", "0:12.50", "0:05.00");
  const OLD_ROW = "  200   100   10000   0:09.00 " + LSTART + " task-node";
  const NEW_ROW = "  200   100   10000   0:09.00 Sun Nov 29 10:00:00 2026 task-node";   // 同 pid 同名、另一个创建时刻，累计比旧进程还多
  const T2 = PS_HEAD("1:00.04", "0:30.00", "0:12.50", "0:09.00").replace(OLD_ROW, NEW_ROW);
  assert.notEqual(T2, PS_HEAD("1:00.04", "0:30.00", "0:12.50", "0:09.00"), "harness sanity: 替换命中");
  const T3 = T2.replace("0:09.00 Sun Nov 29", "0:10.00 Sun Nov 29");
  EL.ps = psQueue([T1, T2, T3]);
  const client = await runKeys(["cpu:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading");
    const s2 = await nextTick(client, "cpu:electron", s1);
    assert.equal(s2.state, "ok");
    assert.equal(s2.values.procs, 4);
    assert.equal(s2.values.counted, 3, "200 是换了创建时刻的新进程：本拍只建基线（只按 pid+可执行名当键会把 +4 秒算进来）");
    const s3 = await nextTick(client, "cpu:electron", s2);
    assert.equal(s3.state, "ok");
    assert.equal(s3.values.counted, 4, "下一拍从新基线起计");
  } finally { client.dispose(); elReset(); }
});

test("进程树：/proc/<pid>/stat 行解析（comm 含空格括号；ppid、tick、starttime）", () => {
  const row = I.rcParseProcStatRow(" 73920 (zcode node (x)) S 73877 73920 73877 0 -1 4194560 12345 0 0 0 100 20 0 0 20 0 3 0 987654 4096\n");
  assert.equal(row.pid, 73920);
  assert.equal(row.ppid, 73877);
  assert.equal(row.name, "zcode node (x)");
  assert.equal(row.cpuSec, 1.2);   // (100+20)/100
  assert.equal(row.ident, "987654");
  assert.equal(I.rcParseProcStatRow("garbage"), null);
});

test("进程树：逐 pid 差分——新键本拍不计、计数倒退跳过、Electron 键用 pid:creationTime", () => {
  const snap = { tree: new Set([10, 11, 12, 13]), electron: new Map([[10, { key: "10:1000" }]]),
    rows: new Map([[10, { cpuSec: 5 }], [11, { cpuSec: 5, name: "a" }], [12, { cpuSec: 2, name: "b", ident: "77" }], [13, { cpuSec: 9, name: "new" }]]) };
  const base = I.rcTreeCpuBase(snap);
  assert.deepEqual([...base.keys()], ["10:1000", "11:a", "12:77", "13:new"]);
  const prev = new Map([["10:1000", { pid: 10, cpuSec: 3 }], ["11:a", { pid: 11, cpuSec: 6 }], ["12:77", { pid: 12, cpuSec: 1 }]]);
  const d = I.rcTreeCpuDelta(prev, base, 2000, 4);   // 2 秒窗口、4 核
  assert.equal(d.counted, 2, "有基线且不倒退的才算：10 与 12（11 倒退、13 是新键）");
  assert.equal(d.totalSec, 3);   // 10：5−3=2；12：2−1=1
  assert.equal(d.perPid.get(10), 25);   // 2 秒 ÷ (2 秒 × 4 核) × 100
  assert.equal(d.perPid.has(11), false);
  assert.equal(I.rcTreeCpuDelta(null, base, 2000, 4).counted, 0, "没有基线：一个都不计（调用方回 loading）");
});

test("进程树：nettop / 助手 / ioreg 输出解析与逐 pid 计数差分", () => {
  const nt = I.rcParseNettop(",bytes_in,bytes_out,\nZCode Helper.73862,62259,245841,\nzcode-cli.73920,9634495,88148,\n\n");
  assert.equal(nt.get(73862).rx, 62259);
  assert.equal(nt.get(73920).tx, 88148);
  assert.equal(I.rcParseNettop("ZCode.1,2,3,\n"), null, "没有表头：不算解析成功");
  const ru = I.rcParseRusage("73846 540889088 114700288\n73920 427601920 2179543040\npids 2 elapsed_ms 0.1\n");
  assert.equal(ru.size, 2);
  assert.equal(ru.get(73920).write, 2179543040);
  const gpu = I.rcParseGpuUsage([
    "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1, !registered, !matched, active, busy 0, retain 5>",
    "    {",
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=1000000000},{"API"="Metal","lastSubmittedTime"=2,"accumulatedGPUTime"=500000000})',
    '      "IOUserClientCreator" = "pid 73861, ZCode Helper"',
    "    }",
    "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x2, !registered, !matched, active, busy 0, retain 5>",
    "    {",
    '      "AppUsage" = ()',
    '      "IOUserClientCreator" = "pid 73846, ZCode"',
    "    }",
    "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3, !registered, !matched, active, busy 0, retain 5>",
    "    {",
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=3,"accumulatedGPUTime"=3000000})',
    '      "IOUserClientCreator" = "pid 73861, ZCode Helper"',
    "    }",
  ].join("\n"));
  assert.equal(gpu.get(73861), 1503000000, "同一进程多个上下文求和（两个节点也合并）");
  assert.equal(gpu.has(73846), false, "没有 GPU 时间的上下文不列");
  assert.equal(I.rcParseGpuUsage(""), null);
  assert.equal(I.rcParseGpuUsage("  +-o IOObject  <class IOObject>\n"), null, "一个创建者都没有 → null");
  const diff = I.rcPidCountersDiff(new Map([[1, { rx: 10, tx: 5 }], [2, { rx: 100, tx: 50 }]]), new Map([[1, { rx: 30, tx: 8 }], [2, { rx: 110, tx: 40 }], [3, { rx: 9, tx: 9 }]]), ["rx", "tx"]);
  assert.equal(diff.sum.rx, 20, "2 的 tx 倒退 → 整个 pid 跳过；3 是新 pid 不计");
  assert.equal(diff.sum.tx, 3);
  assert.equal(diff.deltas.size, 1);
});

test("cpu / memory / processes:electron 按 ZCode 进程树统计：Electron 取精确累计、其余取 ps 差分；coverage process-tree", async () => {
  elTree("darwin");
  const t0 = Date.now() - 3600 * 1000;
  EL.rootPid = 100;
  EL.app = fakeApp([
    [proc(100, "Browser", t0, 10, 0, 1000), proc(101, "GPU", t0, 5, 0, 2000)],
    [proc(100, "Browser", t0, 16, 0, 1000), proc(101, "GPU", t0, 8, 0, 2000)],
  ]);
  EL.ps = psQueue([PS_T1, PS_T2]);
  const client = await runKeys(["cpu:electron", "memory:electron", "processes:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading", "首拍只有基线");
    assert.equal(s1.coverage, "process-tree");
    assert.equal(s1.values.procs, 4, "主进程 + Helper + Agent + 任务进程；无关进程 900 不算");
    assert.equal(s1.values.electronProcs, 2);
    assert.equal(s1.values.treeProcs, 2);
    assert.equal(EL.ps.calls.filter((c) => c[0] === "ps").length, 1, "同拍三个采集器只探一次进程表");
    assert.equal(EL.treeErr, null, "探测自身不得抛错（抛了会静默退回空快照）");
    const mem1 = client.samples()["memory:electron"];
    assert.equal(mem1.value, (1000 + 2000 + 30000 + 10000) * 1024, "Electron 工作集 + 其余树进程 RSS");
    assert.equal(mem1.values.procs, 4);
    assert.equal(mem1.values.treeProcs, 2);
    assert.equal(mem1.coverage, "process-tree");
    await sleep(1000);   /* 各采集器并行启动、各自取 now：测试只能拿打包时刻（sampledAt）之差当窗口，采集器内部用的却是开拍时的单调钟。
                         * 负载下两者差几十毫秒，窗口越短相对误差越大（250ms 窗口实测让下面 5% 那一档偶发翻车）。
                         * 窗口拉到 1 秒，5% 那一档改卡同一拍内两行的比值——各行共用同一个内部窗口，不依赖外部时钟 */
    const s2 = await nextTick(client, "cpu:electron", s1);
    assert.equal(s2.state, "ok");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000, cores = os.cpus().length || 1;
    const expected = 12 / (dtSec * cores) * 100;   // Electron 6+3（精确累计覆盖 ps 的 1 秒分辨率）+ ps 2.0 + 1.0
    assert.ok(Math.abs(s2.value - expected) <= expected * 0.2, "ΣΔ秒=12：" + s2.value + " 应≈" + Math.round(expected));
    assert.equal(s2.source, "getAppMetrics+ps");
    assert.equal(s2.values.counted, 4);
    const procs = client.samples()["processes:electron"];
    assert.equal(procs.value, 4);
    const byPid = new Map(procs.detail.list.map((r) => [r.pid, r]));
    assert.equal(byPid.get(100).type, "Browser", "Electron 行保留类型");
    assert.equal(byPid.get(102).type, "Process");
    assert.equal(byPid.get(102).service, "zcode-cli");
    assert.equal(byPid.get(101).service, null, "Electron 行没有服务名就是 null（不被 ps 的名字覆盖）");
    assert.equal(byPid.get(102).rss, 30000 * 1024);
    assert.equal(byPid.get(102).ageSec, null, "非 Electron 行没有创建时刻");
    /* 非 Electron 行（ps 差分 2.0 秒）与 Electron 行（累计差 6 秒）同一拍、同一个内部窗口：比值恒为 1:3，
     * 不拿 sampledAt 重建的窗口去卡绝对值（窗口对不上时比值仍然成立；窗口对得上时它等价于原来的 5% 绝对断言） */
    assert.ok(Math.abs(byPid.get(102).cpu * 3 - byPid.get(100).cpu) <= 0.05 * byPid.get(100).cpu,
      "非 Electron 行与 Electron 行的 CPU 同窗口归一化，ps 2 秒对累计 6 秒应为 1:3：" + byPid.get(102).cpu + " vs " + byPid.get(100).cpu);
    /* Electron 行与进程树其余行同一口径：都是本拍窗口差分（累计 10→16 = 6 秒），不拿 percentCPUUsage（夹具里是 0）混口径 */
    const eCpu = 6 / (dtSec * cores) * 100;
    assert.ok(Math.abs(byPid.get(100).cpu - eCpu) <= 0.1 * eCpu, "Electron 行的 CPU 也是窗口差分：" + byPid.get(100).cpu + " 应≈" + Math.round(eCpu));
  } finally { client.dispose(); elReset(); }
});

test("进程树：新进程本拍不计下拍计、进程消失出表、PID 复用（计数倒退）不计——都不整拍回 loading", async () => {
  elTree("darwin");
  const t0 = Date.now() - 3600 * 1000;
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", t0, 10, 0, 1000)]]);
  const T1 = PS_HEAD("1:00.00", "0:30.00", "0:12.50", "0:05.00");
  const T2 = PS_HEAD("1:00.04", "0:30.00", "0:12.50", "0:05.00") + "  300   200    1234   0:01.00 new-kid\n";   // 300 出现
  const T3 = PS_HEAD("1:00.08", "0:30.00", "0:00.01", "0:05.00") + "  300   200    1234   0:03.00 new-kid\n";   // 102 计数倒退（换了进程）
  const T4 = PS_HEAD("1:00.12", "0:30.00", "0:00.02", "0:05.00") + "  300   200    1234   0:05.00 new-kid\n";
  EL.ps = psQueue([T1, T2, T3, T4]);
  const client = await runKeys(["cpu:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.state, "loading");
    const s2 = await nextTick(client, "cpu:electron", s1);
    assert.equal(s2.state, "ok", "新进程 300 出现：其余进程照常结算，不回 loading");
    assert.equal(s2.values.procs, 5);
    assert.equal(s2.values.counted, 4, "300 本拍不计（只建基线）");
    const s3 = await nextTick(client, "cpu:electron", s2);
    assert.equal(s3.state, "ok");
    assert.equal(s3.values.counted, 4, "102 计数倒退视为新进程不计；300 开始计");
    const s4 = await nextTick(client, "cpu:electron", s3);
    assert.equal(s4.state, "ok");
    assert.equal(s4.values.counted, 5, "102 从新基线起重新计");
  } finally { client.dispose(); elReset(); }
});

test("进程树：进程表取不到时当拍退回「仅 Electron 自身进程」并标 coverage，不整拍作废", async () => {
  elTree("darwin");
  const t0 = Date.now() - 3600 * 1000;
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", t0, 10, 0, 1000), proc(101, "Utility", t0, 5, 0, 2000)],
    [proc(100, "Browser", t0, 16, 0, 1000), proc(101, "Utility", t0, 8, 0, 2000)]]);
  EL.ps = async () => ({ error: new Error("ps: boom"), stdout: "", stderr: "" });
  const client = await runKeys(["cpu:electron", "memory:electron"]);
  try {
    const s1 = await waitSample(client, "cpu:electron");
    assert.equal(s1.coverage, "electron-processes-only");
    assert.equal(s1.values.procs, 2);
    assert.equal(s1.values.treeProcs, 0);
    const s2 = await nextTick(client, "cpu:electron", s1);
    assert.equal(s2.state, "ok", "进程表失败：Electron 自身进程的差分照常出数");
    assert.equal(s2.source, "getAppMetrics");
    assert.equal(s2.coverage, "electron-processes-only");
    assert.equal(client.samples()["memory:electron"].value, (1000 + 2000) * 1024);
  } finally { client.dispose(); elReset(); }
  // ps 调用成功但一行都解析不出来（空输出 / 输出变形）：同样退回仅 Electron 自身进程，不能标成「进程树可用」（变异 T10）
  for (const stdout of ["", "garbage line without numbers\n  abc def ghi jkl mno\n"]) {
    elTree("darwin"); EL.rootPid = 100;
    EL.app = fakeApp([[proc(100, "Browser", t0, 10, 0, 1000), proc(101, "Utility", t0, 5, 0, 2000)],
      [proc(100, "Browser", t0, 16, 0, 1000), proc(101, "Utility", t0, 8, 0, 2000)]]);
    EL.ps = async () => ({ error: null, stdout, stderr: "" });
    const c = await runKeys(["cpu:electron", "memory:electron"]);
    try {
      const a = await waitSample(c, "cpu:electron");
      assert.equal(a.coverage, "electron-processes-only", "输出：" + JSON.stringify(stdout));
      assert.equal(a.values.treeProcs, 0);
      const b = await nextTick(c, "cpu:electron", a);
      assert.equal(b.state, "ok");
      assert.equal(b.source, "getAppMetrics");
      assert.equal(b.coverage, "electron-processes-only");
      assert.equal(c.samples()["memory:electron"].values.treeProcs, 0);
    } finally { c.dispose(); elReset(); }
  }
  // win32：没有轻量进程表接口 → 同样退回仅 Electron 自身进程
  elTree("win32");
  EL.app = fakeApp([[proc(100, "Browser", t0, 10, 0, 1000)], [proc(100, "Browser", t0, 16, 0, 1000)]]);
  EL.ps = async () => ({ error: new Error("must not run"), stdout: "", stderr: "" });
  const client2 = await runKeys(["cpu:electron"]);
  try {
    const a = await waitSample(client2, "cpu:electron");
    const b = await nextTick(client2, "cpu:electron", a);
    assert.equal(b.state, "ok");
    assert.equal(b.coverage, "electron-processes-only");
  } finally { client2.dispose(); elReset(); }
});

test("network:electron：macOS 走 nettop（独立组 pnet），逐 pid 差分、倒退的 pid 跳过；首拍只有累计", async () => {
  elTree("darwin");
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", Date.now() - 1000, 1, 0, 10)]]);
  const csv = (rows) => ",bytes_in,bytes_out,\n" + rows.map((r) => r.join(",") + ",\n").join("");
  let n = 0;
  EL.ps = async (cmd, args) => {
    if (cmd === "ps") return { error: null, stdout: PS_T1, stderr: "" };
    if (cmd === "nettop") {
      n++;
      assert.deepEqual(args, ["-P", "-L", "1", "-x", "-J", "bytes_in,bytes_out"], "单次采样、CSV、只要累计字节；绝不带 -L 0（常驻流式 145% CPU）");
      const FR = [
        [["ZCode.100", 1000, 500], ["zcode-cli.102", 2000, 800], ["other.900", 9999, 9999]],
        [["ZCode.100", 1100, 550], ["zcode-cli.102", 2600, 700], ["other.900", 19999, 19999]],
        [["task.200", 10, 10]],          // 有套接字的只剩一个新出现的树成员：没有任何基线
        [["task.200", 110, 60]],
      ];
      return { error: null, stdout: csv(FR[Math.min(n, FR.length) - 1]), stderr: "" };
    }
    return { error: new Error("unexpected " + cmd), stdout: "", stderr: "" };
  };
  const c = collect("network:electron")[0];
  assert.equal(c.group, "pnet", "独立组：nettop 的 5 秒不拖慢 net 组");
  assert.equal(c.timeoutMs, 9000);
  assert.equal(I.RC_GROUPS.pnet[0], 10000, "下限 10 秒：nettop 单次固定约 5 秒，更密没有意义");
  assert.ok(I.RC_EXTRA_GROUPS.includes("pnet"));
  assert.deepEqual(mod.normalizeRc({ proto: 2, metrics: ["network"], scopes: ["electron"], intervals: { pnet: 1000 } }).intervals, { pnet: 10000 });
  const client = await runKeys(["network:electron"]);
  try {
    const s1 = await waitSample(client, "network:electron");
    assert.equal(s1.state, "loading");
    assert.equal(s1.sampleIntervalMs, 10000);
    assert.deepEqual(s1.values, { rx: null, tx: null, rxTotal: 3000, txTotal: 1300, procs: 2 }, "累计只算树成员（900 不算）");
    const s2 = await nextTick(client, "network:electron", s1);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.coverage, "process-tree-nettop");
    assert.equal(s2.source, "nettop");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    assert.ok(Math.abs(s2.values.rx - 100 / dtSec) <= 0.15 * (100 / dtSec), "102 的 tx 倒退 → 整个 pid 跳过，只剩 100 的 +100：" + s2.values.rx);
    assert.ok(Math.abs(s2.values.tx - 50 / dtSec) <= 0.15 * (50 / dtSec), "tx：" + s2.values.tx);
    assert.equal(s2.values.rxTotal, 3700);
    assert.equal(s2.values.procs, 2);
    assert.equal(client.capabilities()["network:electron"], "partial");
    const s3 = await nextTick(client, "network:electron", s2);
    assert.equal(s3.state, "loading", "全新 pid 的一拍没有任何基线：回 loading，不报 0");
    assert.equal(s3.values.rx, null);
    const s4 = await nextTick(client, "network:electron", s3);
    assert.equal(s4.state, "ok");
    const dt4 = (s4.sampledAt - s3.sampledAt) / 1000;
    assert.ok(Math.abs(s4.values.rx - 100 / dt4) <= 0.15 * (100 / dt4) && Math.abs(s4.values.tx - 50 / dt4) <= 0.15 * (50 / dt4), "下一拍有基线了才出数：" + s4.values.rx + "/" + s4.values.tx);
    assert.equal(s4.values.procs, 1);
  } finally { client.dispose(); elReset(); }
});

test("network:electron：非 macOS unavailable no-process-traffic；nettop 失败 / 输出变形是 error 不是 0", async () => {
  elTree("linux");
  EL.ps = async () => ({ error: new Error("must not run"), stdout: "", stderr: "" });
  const c1 = await runKeys(["network:electron"]);
  try {
    const s = await waitSample(c1, "network:electron");
    assert.equal(s.state, "unavailable");
    assert.equal(s.reason, "no-process-traffic");
    assert.equal(s.retryMs, 600000);
    assert.equal(clientCaps(c1)["network:electron"], "unavailable");
  } finally { c1.dispose(); elReset(); }
  for (const [out, err, reason] of [[null, new Error("killed"), "nettop-failed"], ["ZCode.100,1,2,\n", null, "parse-failed"]]) {
    elTree("darwin");
    EL.rootPid = 100;
    EL.ps = async (cmd) => (cmd === "ps" ? { error: null, stdout: PS_T1, stderr: "" } : { error: err, stdout: out || "", stderr: "" });
    const c2 = await runKeys(["network:electron"]);
    try {
      const s = await waitSample(c2, "network:electron");
      assert.equal(s.state, "error");
      assert.equal(s.reason, reason);
    } finally { c2.dispose(); elReset(); }
  }
});

test("diskIo:electron：macOS 经内嵌 Python 助手（proc_pid_rusage）逐 pid 差分；Linux 走 /proc；其余 unavailable", async () => {
  elTree("darwin");
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", Date.now() - 1000, 1, 0, 10)]]);
  EL.python = "fakepython";
  const seen = [];
  let n = 0;
  EL.ps = async (cmd, args) => {
    if (cmd === "ps") return { error: null, stdout: PS_T1, stderr: "" };
    assert.equal(cmd, "fakepython", "解释器取注入缝");
    seen.push(args);
    n++;
    return { error: null, stdout: ["100 1000 500\n102 2000 300\n", "100 3000 1500\n102 2500 300\n200 10 20\n", "101 5 5\n", "101 25 15\n"][Math.min(n, 4) - 1], stderr: "" };
  };
  const client = await runKeys(["diskIo:electron"]);
  try {
    const s1 = await waitSample(client, "diskIo:electron");
    assert.equal(s1.state, "loading");
    assert.deepEqual(seen[0].slice(0, 3), ["-B", "-I", "-c"]);
    assert.equal(seen[0][3], I.RC_PY_RUSAGE, "助手源码内嵌在分片里经 -c 传入（不新增分发文件）");
    assert.deepEqual(seen[0][4].split(",").map(Number).sort(), [100, 101, 102, 200], "只问树成员");
    const s2 = await nextTick(client, "diskIo:electron", s1);
    assert.equal(s2.state, "ok");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.coverage, "process-tree");
    assert.equal(s2.source, "proc_pid_rusage");
    const dtSec = (s2.sampledAt - s1.sampledAt) / 1000;
    assert.ok(Math.abs(s2.values.read - 2500 / dtSec) <= 0.15 * (2500 / dtSec), "read：(2000+500)÷Δt，200 是新 pid 不计：" + s2.values.read);
    assert.ok(Math.abs(s2.values.write - 1000 / dtSec) <= 0.15 * (1000 / dtSec), "write：" + s2.values.write);
    assert.equal(s2.values.procs, 3);
    const s3 = await nextTick(client, "diskIo:electron", s2);
    assert.equal(s3.state, "loading", "被统计到的进程全是新出现的：回 loading，不报 0");
    assert.equal(s3.values.read, null);
    const s4 = await nextTick(client, "diskIo:electron", s3);
    assert.equal(s4.state, "ok");
    const dt4 = (s4.sampledAt - s3.sampledAt) / 1000;
    assert.ok(Math.abs(s4.values.read - 20 / dt4) <= 0.15 * (20 / dt4) && Math.abs(s4.values.write - 10 / dt4) <= 0.15 * (10 / dt4), "下一拍有基线了才出数：" + s4.values.read + "/" + s4.values.write);
  } finally { client.dispose(); elReset(); }
  // 解释器起不来 / 没有 libproc → unavailable no-helper（不是瞬时错误）；其它失败是 error
  // 退出码 4 = 结构体大小对不上 / 内核越界写：这台系统上不能用 → unavailable helper-mismatch（停用，不读坏值）
  for (const [err, state, reason] of [[Object.assign(new Error("enoent"), { code: "ENOENT" }), "unavailable", "no-helper"],
    [Object.assign(new Error("exit 3"), { code: 3 }), "unavailable", "no-helper"], [Object.assign(new Error("exit 4"), { code: 4 }), "unavailable", "helper-mismatch"],
    [Object.assign(new Error("segv"), { signal: "SIGSEGV" }), "error", "helper-failed"], [Object.assign(new Error("exit 1"), { code: 1 }), "error", "helper-failed"]]) {
    elTree("darwin"); EL.rootPid = 100; EL.python = "fakepython";
    EL.ps = async (cmd) => (cmd === "ps" ? { error: null, stdout: PS_T1, stderr: "" } : { error: err, stdout: "no-libproc\n", stderr: "" });
    const c = await runKeys(["diskIo:electron"]);
    try {
      const s = await waitSample(c, "diskIo:electron");
      assert.equal(s.state, state); assert.equal(s.reason, reason);
      if (state === "unavailable") assert.equal(s.retryMs, 60000);
    } finally { c.dispose(); elReset(); }
  }
  // Linux：/proc/<pid>/io（进程树用替身给，免扫 /proc）
  elTree("linux"); EL.rootPid = 100;
  EL.treeProbe = async () => ({ rows: new Map([[100, { pid: 100, ppid: 1, rssKB: 1, cpuSec: 0, name: "a" }], [102, { pid: 102, ppid: 100, rssKB: 1, cpuSec: 0, name: "b" }]]), tree: new Set([100, 102]), source: "override" });
  let k = 0;
  EL.scanFs = { readFile: async (p) => { if (p === "/proc/102/io") return ++k === 1 ? "read_bytes: 100\nwrite_bytes: 10\n" : "read_bytes: 300\nwrite_bytes: 15\n"; throw Object.assign(new Error("EACCES"), { code: "EACCES" }); } };
  const cl = await runKeys(["diskIo:electron"]);
  try {
    const a = await waitSample(cl, "diskIo:electron");
    assert.equal(a.state, "loading");
    const b = await nextTick(cl, "diskIo:electron", a);
    assert.equal(b.state, "ok");
    assert.equal(b.source, "procfs-io");
    assert.equal(b.values.procs, 1, "100 的 /proc 读不到就跳过，不填 0");
  } finally { cl.dispose(); elReset(); }
  elTree("win32");
  EL.ps = async () => ({ error: new Error("must not run"), stdout: "", stderr: "" });
  const cw = await runKeys(["diskIo:electron"]);
  try {
    const s = await waitSample(cw, "diskIo:electron");
    assert.equal(s.state, "unavailable"); assert.equal(s.reason, "no-process-io");
  } finally { cw.dispose(); elReset(); }
});

test("gpu:electron：GPU 时间占比 = Δ树 ÷ Δ全部 × 设备利用率；设备空闲为 0；设备级取不到是 error", async () => {
  elTree("darwin");
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", Date.now() - 1000, 1, 0, 10)]]);
  const uc = (a100, a900) => [
    "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1, !registered, !matched, active, busy 0, retain 5>",
    "    {",
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=' + a100 + '})',
    '      "IOUserClientCreator" = "pid 100, ZCode"',
    "    }",
    "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3, !registered, !matched, active, busy 0, retain 5>",
    "    {",
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=3,"accumulatedGPUTime"=' + a900 + '})',
    '      "IOUserClientCreator" = "pid 900, Other"',
    "    }",
  ].join("\n");
  const DEV = "  +-o AGXAcceleratorG16X  <class AGXAcceleratorG16X, id 0x1, registered, matched, active, busy 0 (1104 ms), retain 107>\n    {\n      \"PerformanceStatistics\" = {\"In use system memory (driver)\"=0,\"Tiler Utilization %=4,\"Device Utilization %\"=40,\n    }\n";
  const node = (pid, a) => "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1, !registered, !matched, active, busy 0, retain 5>\n    {\n" +
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=' + a + '})\n' +
    '      "IOUserClientCreator" = "pid ' + pid + ', ZCode"\n    }';
  // 每拍 [pid 100 的累计纳秒, pid 900 的累计纳秒 | null = 该上下文不在了]
  const frames = [[1500000000, 3000000000], [2000000000, 3200000000], [2000000000, 3200000000], [2600000000, null], [2600000000, null], [1000000, 5000000], [1300000, 9000000]];
  EL.ps = async (cmd, args) => {
    if (cmd === "ps") return { error: null, stdout: PS_T1, stderr: "" };
    assert.equal(cmd, "ioreg");
    if (args.join(" ").indexOf("AGXDeviceUserClient") >= 0) {
      const o = frames.length > 1 ? frames.shift() : frames[0];
      return { error: null, stdout: [node(100, o[0])].concat(o[1] === null ? [] : [node(900, o[1])]).join("\n"), stderr: "" };
    }
    return { error: null, stdout: DEV, stderr: "" };
  };
  const client = await runKeys(["gpu:electron"]);
  try {
    const s1 = await waitSample(client, "gpu:electron");
    assert.equal(s1.state, "loading");
    assert.deepEqual(s1.values, { treeGpuMs: 1500, allGpuMs: 4500, deviceUtil: 40, procs: 1 }, "累计 GPU 时间（毫秒）；900 不在树里");
    const s2 = await nextTick(client, "gpu:electron", s1);
    assert.equal(s2.state, "ok");
    assert.equal(s2.value, 28.6, "(2.0−1.5)÷(3.2+2.0−4.5)×40");
    assert.equal(s2.quality, "partial");
    assert.equal(s2.coverage, "gpu-time-share");
    assert.equal(s2.values.procs, 1);
    const s3 = await nextTick(client, "gpu:electron", s2);
    assert.equal(s3.state, "ok");
    assert.equal(s3.value, 0, "这一拍没有任何进程用 GPU：有效 0");
    const s4 = await nextTick(client, "gpu:electron", s3);
    assert.equal(s4.state, "ok", "900 的上下文退出、100 继续用：退出的自然出表，不整拍重置");
    assert.equal(s4.value, 40, "0.6 ÷ 0.6 × 40");
    assert.deepEqual(s4.values, { treeGpuMs: 2600, allGpuMs: 2600, deviceUtil: 40, procs: 1 });
    const s5 = await nextTick(client, "gpu:electron", s4);
    assert.equal(s5.state, "ok");
    assert.equal(s5.value, 0, "计数没动：有效 0");
    const s6 = await nextTick(client, "gpu:electron", s5);
    assert.equal(s6.state, "loading", "100 的计数倒退（上下文重建）只跳过它自己、900 是新的 → 没有任何进程有基线：回 loading，不报 0");
    const s7 = await nextTick(client, "gpu:electron", s6);
    assert.equal(s7.state, "ok");
    assert.equal(s7.value, 2.8, "100 +0.3（树内）、900 +4.0：0.3 ÷ 4.3 × 40");
  } finally { client.dispose(); elReset(); }
  // 设备级利用率取不到但有进程在用：算不出占比 → error，不硬给数
  elTree("darwin"); EL.rootPid = 100;
  const g = [[1500000000, 3000000000], [2000000000, 3200000000]];   // 计数推进，设备级那条命令却失败
  EL.ps = async (cmd, args) => (cmd === "ps" ? { error: null, stdout: PS_T1, stderr: "" }
    : (args.join(" ").indexOf("AGXDeviceUserClient") >= 0 ? { error: null, stdout: uc.apply(null, g.length > 1 ? g.shift() : g[0]), stderr: "" } : { error: new Error("ioreg failed"), stdout: "", stderr: "" }));
  const c2 = await runKeys(["gpu:electron"]);
  try {
    const a = await waitSample(c2, "gpu:electron");
    const b = await nextTick(c2, "gpu:electron", a);
    assert.equal(b.state, "error");
    assert.equal(b.reason, "ioreg-failed");
  } finally { c2.dispose(); elReset(); }
  // 没有 GPU 上下文 / 非 macOS
  for (const [plat, out, state, reason] of [["darwin", "", "unavailable", "no-gpu"], ["linux", "", "unavailable", "no-attribution"], ["win32", "", "unavailable", "no-attribution"]]) {
    elTree(plat); EL.rootPid = 100;
    EL.ps = async (cmd) => (cmd === "ps" ? { error: null, stdout: PS_T1, stderr: "" } : { error: null, stdout: out, stderr: "" });
    const c = await runKeys(["gpu:electron"]);
    try {
      const s = await waitSample(c, "gpu:electron");
      assert.equal(s.state, state); assert.equal(s.reason, reason);
    } finally { c.dispose(); elReset(); }
  }
});

test("GPU 设备利用率同拍共享：gpu:system 与 gpu:electron 一拍只读一次 IOAccelerator，两个范围用同一个数；下一拍重新读", async () => {
  /* 2026-11-30 真机：同一拍里两个范围各读一次，20ms 内一次 0、一次 30~40，Tooltip 自相矛盾 */
  elTree("darwin");
  EL.rootPid = 100;
  EL.app = fakeApp([[proc(100, "Browser", Date.now() - 1000, 1, 0, 10)]]);
  const node = (pid, a) => "  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1, !registered, !matched, active, busy 0, retain 5>\n    {\n" +
    '      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=' + a + '})\n' +
    '      "IOUserClientCreator" = "pid ' + pid + ', ZCode"\n    }';
  let agx = 0, dev = 0;
  EL.ps = async (cmd, args) => {
    if (cmd === "ps") return { error: null, stdout: PS_T1, stderr: "" };
    const a = args.join(" ");
    if (a.indexOf("AGXDeviceUserClient") >= 0) { agx++; return { error: null, stdout: [node(100, agx === 1 ? 1500000000 : 2000000000), node(900, 3000000000)].join("\n"), stderr: "" }; }
    assert.equal(a, "-r -d 1 -w 0 -c IOAccelerator", "设备级利用率仍是同一条命令");
    dev++;
    return { error: null, stdout: '  +-o AGXAcceleratorG16X  <class AGXAcceleratorG16X, id 0x1, registered, matched, active, busy 0 (1104 ms), retain 107>\n    {\n      "PerformanceStatistics" = {"Device Utilization %"=' + (dev === 1 ? 40 : 70) + ',\n    }\n', stderr: "" };   // 两拍给不同的值，证明第二拍确实重新读了
  };
  /* gpu:system 走 03 分片的命令出口（rcSysIo），gpu:electron 走 04 分片的 RC_EL.ps：两个出口装同一个替身，
   * 谁先调用共享读数都不会碰真实 ioreg */
  const hadCmd = "rcSysCmd" in I, prevCmd = I.rcSysCmd;
  const fsp = require("fs").promises;
  I.rcSysCmd = { platform: "darwin", run: (cmd, args) => EL.ps(cmd, args, 0), readText: (q) => fsp.readFile(q, "utf8"), listDir: (q) => fsp.readdir(q) };   // platform 钉住：03 分片 gpu:system 否则按 process.platform 走 CIM 分支
  const client = await runKeys(["gpu:system", "gpu:electron"]);
  try {
    const s1 = await waitSample(client, "gpu:electron");
    const g1 = client.samples()["gpu:system"];
    assert.equal(g1.state, "ok");
    assert.equal(g1.values.devices[0].util, 40);
    assert.equal(s1.values.deviceUtil, 40, "两个范围同一拍用同一个设备利用率");
    assert.equal(dev, 1, "一拍只读一次 IOAccelerator");
    assert.equal(agx, 1, "每进程 GPU 时间一拍只读一次");
    const s2 = await nextTick(client, "gpu:electron", s1);
    assert.equal(client.samples()["gpu:system"].values.devices[0].util, 70);
    assert.equal(s2.values.deviceUtil, 70, "下一拍重新读，不沿用上一拍的读数");
    assert.equal(dev, 2);
    assert.equal(s2.state, "ok");
    assert.equal(s2.value, 70, "(2.0−1.5)÷(5.0−4.5)×70");
  } finally { client.dispose(); elReset(); if (hadCmd) I.rcSysCmd = prevCmd; else delete I.rcSysCmd; }
});
test("内嵌 Python 助手：请求的 flavor 与声明结构体同为 v2（静态契约）+ 多个真实 pid 真跑 + 哨兵自检（只读；没有 python3 或不是 macOS 就跳过真跑）", async (t) => {
  /* 2026-11-30 真机事故：请求 6 却只声明到 v3 的字段 → 内核按 v6 写满、越界写坏栈、助手段错误。
   * 旧用例只传 1 个 pid 碰巧不崩，所以一直是绿的。这里三道锁：静态契约（版本与字段数）、真跑传多个真实 pid、
   * 哨兵用「多写 8 字节的替身」确定性地触发。 */
  const src = I.RC_PY_RUSAGE;
  const fm = /^F = \[(.*)\]$/m.exec(src);
  assert.ok(fm, "有字段表");
  assert.equal(fm[1].split(", ").length, 19, "uuid + 18 个 uint64 = rusage_info_v2：" + fm[1]);
  assert.equal(fm[1].slice(-47), "'ri_diskio_bytesread', 'ri_diskio_byteswritten'", "磁盘计数是 v2 的最后两个字段（v0 / v1 没有）");
  assert.match(src, /^FLAVOR = 2$/m, "请求的也是 v2");
  assert.doesNotMatch(src, /ri_cpu_time_qos|ri_billed_system_time|ri_logical_writes/, "不声明 v3 及以后的字段");
  assert.match(src, /^if SIZE != 16 \+ 18 \* 8:$/m, "运行期先核对结构体大小");
  assert.match(src, /^TAIL = b'\\xa5' \* 64$/m, "结构体后面放哨兵");
  assert.match(src, /^        if ctypes\.string_at\(ctypes\.addressof\(buf\) \+ SIZE, len\(TAIL\)\) != TAIL:$/m, "内核写得比声明的多就停用");
  if (process.platform !== "darwin") { t.skip("真跑只在 macOS 有 libproc"); return; }
  const CP = require("child_process");
  const run = (code, pids) => new Promise((resolve) => CP.execFile("python3", ["-B", "-I", "-c", code, pids], { timeout: 10000 },
    (err, stdout) => resolve({ err, stdout: String(stdout || "") })));
  /* 真跑：自己、父进程、一个刚拉起的子进程、一个不存在的 pid */
  const child = CP.spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { stdio: "ignore" });
  let r;
  try { r = await run(src, [process.pid, process.ppid, child.pid, 999999].join(",")); } finally { child.kill(); }
  if (r.err && r.err.code === "ENOENT") { t.skip("python3 不可用"); return; }
  assert.equal(r.err, null, "退出码 0：" + JSON.stringify(r.stdout) + " / " + (r.err && (r.err.code || r.err.signal)));
  const lines = r.stdout.split("\n").filter(Boolean);
  const pids = lines.map((l) => Number(l.split(" ")[0]));
  assert.ok([process.pid, process.ppid, child.pid].every((p) => pids.includes(p)), "三个真实 pid 各一行：" + JSON.stringify(r.stdout));
  assert.equal(pids.includes(999999), false, "不存在的 pid 不出行");
  for (const l of lines) assert.match(l, /^\d+ \d+ \d+$/, "每行「pid 读字节 写字节」：" + l);
  /* 哨兵自检：把系统调用换成「往结构体后面多写 8 字节」的替身（只写进我们自己的缓冲区尾部，不碰别的内存）
   * → 必须报 overflow、以 4 退出、不出任何数值行 */
  const fake = src.replace("    fn = lib.proc_pid_rusage",
    "    def fn(pid, fl, p):\n        ctypes.memset(ctypes.cast(p, ctypes.c_void_p).value + SIZE, 0x5A, 8)\n        return 0");
  assert.notEqual(fake, src, "替身注入点存在");
  const f = await run(fake, String(process.pid));
  assert.equal(f.err && f.err.code, 4, "哨兵被改写 → 以 4 退出：" + JSON.stringify(f.stdout));
  assert.equal(f.stdout, "overflow\n", "不出任何数值行");
});
function clientCaps(c) { return c.capabilities(); }

/* ---------- 2026-11-30 常驻磁盘 I/O 助手 worker---------- */
/* 假 child：mode="rows" 时按 stdin 写入的 pid 行回「pid 读 写」行 + END 哨兵；mode=数字时进程以该码退出。
 * 生命周期用例经 RC_EL.rusageSpawn 注入，绝不触真实进程；真跑用例（macOS）经透传 seam 记录真实 child。 */
function fakeWorkerChild(mode) {
  const child = {
    exitCode: null, killed: false, _exit: null, _data: null, _err: null,
    stdin: {
      writes: [], ended: false,
      write(s) { this.writes.push(String(s)); this.ended = false; queueMicrotask(() => child._respond(String(s))); },
      end() { this.ended = true; },
    },
    stdout: { on(ev, fn) { if (ev === "data") child._data = fn; } },
    stderr: { subs: 0, on(ev) { if (ev === "data") this.subs++; } },   // 订阅计数：排空断言用
    on(ev, fn) { if (ev === "exit") child._exit = fn; if (ev === "error") child._err = fn; },
    kill() { child.killed = true; if (mode !== "manual" && child._exit) { const f = child._exit; child._exit = null; f(null); } },
    /* manual：kill 不发 exit（由用例择机 _emitExit 制造「迟到 exit」）；_respond 不应答（在途请求靠 kill 结算） */
    _emitExit(code) { if (child._exit) { const f = child._exit; child._exit = null; f(code); } },
    _emitData(text) { if (child._data) child._data(text); },
    _respond(line) {
      if (mode === "manual") return;
      if (typeof mode === "number") { if (child._exit) { const f = child._exit; child._exit = null; f(mode); } return; }
      const rows = line.trim().split(",").filter((x) => x).map((p) => p.trim() + " 1 2").join("\n");
      if (child._data) child._data((rows ? rows + "\n" : "") + "END\n");
    },
  };
  return child;
}
test("常驻助手生命周期：worker 应答后常驻；异常退出（码 3）带码结算 + 回退单次模式；退订（stopExtras）即收", async () => {
  const sent = [];
  EL.rusageSpawn = () => { sent.push(1); return fakeWorkerChild(3); };
  EL.python = "missingpython-fallback";   // 退避窗内的单次模式走 rcElRun(rcPythonCmd(), …)：真实 execFile 必 ENOENT
  try {
    const r1 = await I.rcRusageRead("100,102");
    assert.equal(r1.error && r1.error.code, 3, "启动期 no-libproc 退出码原样带给调用方（分类 no-helper 不变）");
    assert.equal(sent.length, 1);
    assert.ok(I.rcRusageWorkerAlive() === false, "退出后不在册");
    const r2 = await I.rcRusageRead("100,102");
    assert.equal(r2.error && r2.error.code, "ENOENT", "退避窗内回退单次模式（rcPythonCmd → rcElRun），不再起 worker");
    assert.equal(sent.length, 1, "指数退避：本轮不重启 worker");
    /* 正常应答形态 + 退订钩子：换一个能应答的假 child，先等退避到期前手动清退避（单测直接重置状态） */
    EL.rusageWorker = null;
    EL.python = null;
    EL.rusageSpawn = () => fakeWorkerChild("rows");
    const r3 = await I.rcRusageRead("100");
    assert.equal(r3.error, null);
    assert.deepEqual([...I.rcParseRusage(r3.stdout).entries()], [[100, { read: 1, write: 2 }]], "行格式与单次版一致");
    assert.equal(I.rcRusageWorkerAlive(), true, "应答成功：worker 常驻复用");
    const c = mod.createSysmonClient({ onFrame: () => { }, log: () => { }, collectors: [] });
    c.setSubscribed(true);
    c.setSubscribed(false);   // 退订 → stopExtras → rcRusageRelease
    assert.equal(I.rcRusageWorkerAlive(), false, "退订即收（关 stdin + kill），不留孤儿");
  } finally {
    try { I.rcRusageRelease(); } catch (e) { }
    elReset();
  }
});
test("常驻助手真跑（macOS）：真实 python3 起一个 worker、多 pid 逐行应答；release 后进程退出", { skip: process.platform !== "darwin" }, async () => {
  let realChild = null;
  EL.rusageSpawn = (cmd, args, opts) => {
    const { spawn } = require("node:child_process");
    realChild = spawn(cmd, args, opts);   // 透传真实 spawn，只为拿到 child 句柄验退出
    return realChild;
  };
  EL.python = "python3";
  try {
    const pidLine = [process.pid, 1].join(",");
    const r1 = await I.rcRusageRead(pidLine);
    assert.equal(r1.error, null, "worker 真跑应答无错：" + JSON.stringify(r1.error || ""));
    const rows1 = I.rcParseRusage(r1.stdout);
    assert.ok(rows1.has(process.pid), "真实 pid 有读数行");
    const r2 = await I.rcRusageRead(pidLine);
    assert.equal(r2.error, null);
    assert.ok(I.rcRusageWorkerAlive(), "第二拍复用同一 worker");
    I.rcRusageRelease();
    const end = Date.now() + 3000;
    while (Date.now() < end && (realChild.exitCode === null && realChild.signalCode === null)) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(realChild.exitCode !== null || realChild.signalCode !== null, "release 后子进程退出（关 stdin + SIGTERM），无残留");
  } finally {
    try { I.rcRusageRelease(); } catch (e) { }
    /* 收尾不依赖产品实现（变异验证时 release 被改坏也绝不把真实子进程泄漏给测试运行器） */
    try { if (realChild && realChild.exitCode === null && typeof realChild.kill === "function") realChild.kill(); } catch (e) { }
    elReset();
  }
});
test("rcPythonCmd 异步解析：config.json 的 python_path 只读一次并缓存；无配置回平台默认（主进程零同步读）", async () => {
  const fs = require("node:fs"), ppath = require("node:path"), osp = require("node:os");
  const dir = fs.mkdtempSync(ppath.join(osp.tmpdir(), "zusage-pycmd-"));
  fs.writeFileSync(ppath.join(dir, "config.json"), JSON.stringify({ python_path: " pypycmd " }));
  EL.python = null; EL.pythonCmd = null; EL.pythonCmdPending = null; EL.here = dir; EL.platform = "win32";
  try {
    assert.equal(await I.rcPythonCmd(), "pypycmd", "读 config.json 的 python_path（trim 后采用）");
    fs.unlinkSync(ppath.join(dir, "config.json"));
    assert.equal(await I.rcPythonCmd(), "pypycmd", "缓存生效：配置删掉也不重读");
    const both = await Promise.all([rcPythonCmdFresh(dir), rcPythonCmdFresh(dir)]);
    assert.deepEqual(both, ["python", "python"], "无配置回平台默认；并发解析去重不双读（同值收敛）");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    elReset();
  }
});
async function rcPythonCmdFresh(dir) {
  EL.pythonCmd = null; EL.pythonCmdPending = null; EL.here = dir; EL.platform = "win32";
  return I.rcPythonCmd();
}

/* ---------- 主控审查修复（2026-11-30 第二轮）：spawn 失败的异步 error 事件、旧 child 迟到事件越代、stderr 排空 ---------- */
test("常驻助手：spawn 失败走异步 error 事件——带码结算 + 采样器落 unavailable/no-helper，绝不成为主进程未捕获异常", async () => {
  let uncaught = 0, spawned = 0;
  const onUncaught = () => { uncaught++; };
  process.on("uncaughtException", onUncaught);   // 变异（去掉 error 监听）时兜住进程并让本用例红
  EL.python = "brokenpython";   // 退避窗内回退的单次模式走 rcElRun(rcPythonCmd())：真实 execFile 必 ENOENT，路径确定性
  EL.rusageSpawn = () => {
    spawned++;
    const c = fakeWorkerChild("rows");
    queueMicrotask(() => { if (c._err) c._err(Object.assign(new Error("spawn brokenpython ENOENT"), { code: "ENOENT" })); });
    return c;
  };
  try {
    const r = await I.rcRusageRead("100");
    assert.equal(r.error && r.error.code, "ENOENT", "异步 error 事件带原始 code 结算在途请求（调用方分类不变）");
    /* 采样器契约：diskIo:electron 对 ENOENT 落 unavailable/no-helper + retryMs（与单次模式同款降级） */
    elTree("darwin");
    EL.python = "brokenpython";   // elTree 内部 elReset 会清掉顶部钉的解释器替身，重钉保持路径确定性
    EL.treeProbe = async () => ({ rows: new Map([[100, {}]]), tree: new Set([100]), source: "ps" });   // 替身契约：只给「系统进程表」半边（rows+tree），Electron 合并照常走
    EL.rootPid = 100;
    EL.app = fakeApp([[proc(100, "Browser", Date.now() - 1000, 1, 0, 10)]]);
    EL.rusageWorker = null;   // 清退避：让采样器这条链也走「起 worker → error」的真实路径
    EL.rusageSpawn = () => {
      spawned++;
      const c = fakeWorkerChild("rows");
      queueMicrotask(() => { if (c._err) c._err(Object.assign(new Error("spawn brokenpython ENOENT"), { code: "ENOENT" })); });
      return c;
    };
    const client = await runKeys(["diskIo:electron"]);
    try {
      const s = await waitSample(client, "diskIo:electron");
      assert.equal(s.state, "unavailable");
      assert.equal(s.reason, "no-helper");
      assert.equal(s.retryMs, 60000);
    } finally { client.dispose(); }
    await new Promise((r2) => setImmediate(r2));
    assert.equal(uncaught, 0, "error 事件已挂监听：全程零 uncaughtException");
  } finally {
    process.removeListener("uncaughtException", onUncaught);
    try { I.rcRusageRelease(); } catch (e) { }
    elReset();
  }
});
test("常驻助手：被 kill 的旧 child 迟到 exit / 迟到数据不越代——新 worker 的在途与后续应答不受污染", async () => {
  let A = null, B = null;
  EL.rusageSpawn = () => (A = fakeWorkerChild("manual"));
  const p1 = I.rcRusageRead("100");   // A 静默：请求在途
  await new Promise((r) => setImmediate(r));
  I.rcRusageRelease();                 // kill：在途请求立即结算
  const r1 = await p1;
  assert.equal(r1.error && r1.error.code, "helper-failed", "kill 立即结算在途请求（不等 3s 应答超时）");
  EL.rusageWorker.failures = 0; EL.rusageWorker.nextSpawnAt = 0;   // 清退避：让新一代立即可 spawn
  EL.rusageSpawn = () => (B = fakeWorkerChild("rows"));
  const r2 = await I.rcRusageRead("100");
  assert.equal(r2.error, null);
  assert.deepEqual([...I.rcParseRusage(r2.stdout).entries()], [[100, { read: 1, write: 2 }]], "新 worker 正常应答");
  A._emitData("999 7 7\nEND\n");       // 旧 child 迟到数据（若越代会留在新代缓冲、污染下一次应答）
  A._emitExit(0);                       // 旧 child 迟到 exit（若越代会把新 worker 记为已退/误结算在途）
  await new Promise((r) => setImmediate(r));
  assert.equal(I.rcRusageWorkerAlive(), true, "迟到 exit 不得清掉新一代 worker");
  const r3 = await I.rcRusageRead("100");
  assert.equal(r3.error, null);
  assert.deepEqual([...I.rcParseRusage(r3.stdout).entries()], [[100, { read: 1, write: 2 }]], "迟到数据不进新代缓冲（无 999 行）");
  try { I.rcRusageRelease(); } catch (e) { }
  elReset();
});
test("常驻助手：stderr 挂排空监听（Python traceback 写满 64KB 管道不会卡死 worker）", async () => {
  let last = null;
  EL.rusageSpawn = () => { last = fakeWorkerChild("rows"); return last; };
  try {
    const r = await I.rcRusageRead("100");
    assert.equal(r.error, null);
    assert.ok(last.stderr.subs >= 1, "spawn 时给 stderr 接了 data 排空监听");
  } finally {
    try { I.rcRusageRelease(); } catch (e) { }
    elReset();
  }
});
