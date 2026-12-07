"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("vm");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");

/* sysmon 订阅接线单测（v358「采样器缺席自愈」；实现在 domain-sysmon.cjs，主进程业务域）：
 * sysmon-client.cjs 是热模块，运行目录缺文件（Windows 实测部署缺口）时首个 sysmon-sub
 * 拿到 ok:false——handler 必须仍把 want 记进 sysmonSubs 并留档 cfg/projectPath，
 * 热换重建实例后按现存订阅重放（setSubscribed(true) + 回放 meta），格自愈。
 * 状态表与采样器模块取值函数、Fastfetch 门面取值函数都经沙箱注入替身（域正文不含绑定行与状态声明）；
 * 域实例协议（换代交接、健康检查、销毁）由 tests/inject-main-runtime.test.cjs 的内核级用例守。 */
const source = getInjectSlice("sysmonDomain");
const CLEANUP_SLICE = getInjectSlice("sysmonCleanup");

function makeWc(id, pushes) {
  return {
    id,
    isDestroyed: () => false,
    executeJavaScript: async (js) => { pushes.push(js); return undefined; },
  };
}

/* sandbox 工厂：modError.error 非 null 时取采样器模块抛错（缺文件）；
 * 测试置 null 模拟热模块补上。clientFactory 记录 createSysmonClient 参数。 */
function makeSandbox({ modError = { error: null }, clientFactory = null, webContentsList = [], gitPathOk = () => true, trust = {} } = {}) {
  const deliveries = [], log = [];
  const gate = Object.assign({ main: () => true, local: () => true }, trust);   // 帧的信任门（pushOnce 同款）：用例按需关掉一侧
  const sb = {
    sysmonSubs: new Map(),
    sysmonConfigs: new Map(),
    sysmonPaths: new Map(),
    sysmonRcProto: new Map(),
    sysmonAdmittedPaths: [],
    sysmonClient: null,
    sysmonSubMeta: null,
    loadedHashes: {},
    /* 域经绑定拿到的名字：统计链的库文件解析、Fastfetch 门面与隐藏档取值函数、采样器模块现取、热模块摘要表 */
    hostDbFile: () => "/home/u/custom/my.sqlite",
    fastfetchManagerNow: () => null,
    hiddenNow: () => false,
    sysmonClientModule: () => sb.require("./sysmon-client.cjs"),
    forgetModuleHash: (name) => { delete sb.loadedHashes[name]; },
    webContents: { getAllWebContents: () => webContentsList },
    isMainWindowState: gate.main,
    isLocalHostPage: gate.local,
    deliverPluginRequest: (wc, requestId, result) => deliveries.push({ requestId, result: { ...result } }),
    gitPathOk,
    path: { isAbsolute: value => gitPathOk(value) && (/^\//.test(value) || /^[A-Za-z]:[\\/]/.test(value)), join: (...parts) => parts.join("/") },
    LOG: (...a) => log.push(a.join(" ")),
    JSON, Date, Map, Array, Object, Promise, setTimeout, clearTimeout,
    require: (id) => {
      if (id !== "./sysmon-client.cjs") throw new Error("unexpected require: " + id);
      if (modError.error) { const e = new Error(modError.error); e.code = "MODULE_NOT_FOUND"; throw e; }
      return { createSysmonClient: (opts) => {
        const stub = {
          opts,
          applyConfigArgs: [],
          subscribed: null,
          setSubscribed(want) { this.subscribed = want; },
          applyConfig(cfg, projectPath) { this.applyConfigArgs.push([cfg, projectPath]); },
          onFrame(f) { opts.onFrame(f); },
        };
        if (clientFactory) clientFactory(stub);
        return stub;
      } };
    },
  };
  vm.runInNewContext(source, sb);
  return { sb, deliveries, log, modError };
}

const subOf = (sb, id) => sb.sysmonSubs.get(id);

test("the sampler receives the stats chain's own DB file (hostDbFile from the bootstrap layer: db_path override first, no fourth path mirror)", () => {
  const { sb } = makeSandbox();
  const client = sb.createSysmonClientInstance();
  assert.equal(typeof client.opts.hostDbFile, "function");
  assert.equal(client.opts.hostDbFile(), "/home/u/custom/my.sqlite", "原样用统计链解析出的库文件：含 db_path 覆盖与自定义文件名，不是宿主会话库镜像");
});

test("multiple windows keep the union of requested metrics", () => {
  const { sb } = makeSandbox();
  const first = makeWc(1, []), second = makeWc(2, []);
  sb.handleSysmonRequest({ want: true, cfg: { metrics: { cpu: true, mem: false, disk: false }, intervalMs: 5000 } }, first);
  sb.handleSysmonRequest({ want: true, cfg: { metrics: { cpu: false, mem: true, disk: false }, intervalMs: 2000 } }, second);
  let merged = sb.sysmonClient.applyConfigArgs.at(-1)[0];
  assert.equal(merged.metrics.cpu, true);
  assert.equal(merged.metrics.mem, true);
  assert.equal(merged.metrics.disk, false);
  assert.equal(merged.intervalMs, 2000);
  sb.handleSysmonRequest({ want: false }, second);
  merged = sb.sysmonClient.applyConfigArgs.at(-1)[0];
  assert.equal(merged.metrics.cpu, true);
  assert.equal(merged.metrics.mem, false);
  assert.equal(sb.sysmonClient.subscribed, true);
});

test("project paths aggregate per window and disappear on unsubscribe", () => {
  const { sb, deliveries } = makeSandbox({ clientFactory: stub => { stub.setProjectPaths = paths => { stub.paths = Array.from(paths); }; } });
  const first = makeWc(1, []), second = makeWc(2, []);
  sb.handleSysmonRequest({ want: true, projectPaths: ['/a', '/b'] }, first);
  sb.handleSysmonRequest({ want: true, projectPaths: ['/b', '/c'] }, second);
  assert.deepEqual(sb.sysmonClient.paths, ['/a', '/b', '/c']);
  sb.handleSysmonRequest({ want: false }, first);
  assert.deepEqual(sb.sysmonClient.paths, ['/b', '/c']);
  sb.handleSysmonRequest({ want: true, projectPaths: ['bad', 1] }, second);
  assert.equal(deliveries.at(-1).result.ok, false);
  assert.deepEqual(sb.sysmonClient.paths, ['/b', '/c']);
});

test("each window receives only its own project mappings", () => {
  const firstPushes = [], secondPushes = [], thirdPushes = [];
  const first = makeWc(1, firstPushes), second = makeWc(2, secondPushes), third = makeWc(3, thirdPushes);
  const list = [first, second];
  const { sb } = makeSandbox({ webContentsList: list, clientFactory: stub => { stub.setProjectPaths = () => {}; } });
  sb.handleSysmonRequest({ want: true, projectPaths: ['/a'] }, first);
  sb.handleSysmonRequest({ want: true, projectPaths: ['/b'] }, second);
  sb.sysmonClient.onFrame({ cpu: {}, mem: {}, disk: { projects: [{ path: '/a', mount: '/disk-a' }, { path: '/b', mount: '/disk-b' }], vols: [] } });
  assert.match(firstPushes.at(-1), /"path":"\/a"/);
  assert.doesNotMatch(firstPushes.at(-1), /"path":"\/b"/);
  assert.match(secondPushes.at(-1), /"path":"\/b"/);
  assert.doesNotMatch(secondPushes.at(-1), /"path":"\/a"/);
  /* 精确形状：只留本窗的卷。项目卷白名单有帽 32（各窗并集按字典序取前 32，每次同步都重算并下发给采样器）：
   * 进了白名单的卷交给采样器上报；进不了的由分发侧以 mount:null 补位（采样器没被交代过它们） */
  const projectsOf = (js) => JSON.parse(js.slice(js.indexOf("(") + 1, -1)).disk.projects;
  assert.deepEqual(projectsOf(firstPushes.at(-1)), [{ path: '/a', mount: '/disk-a' }]);
  assert.deepEqual(projectsOf(secondPushes.at(-1)), [{ path: '/b', mount: '/disk-b' }]);
  list.push(third);
  sb.handleSysmonRequest({ want: true, projectPaths: Array.from({ length: 32 }, (_, i) => '/p' + String(i).padStart(2, '0')) }, third);
  sb.sysmonClient.onFrame({ cpu: {}, mem: {}, disk: { projects: [{ path: '/a', mount: '/disk-a' }, { path: '/b', mount: '/disk-b' }], vols: [] } });
  assert.deepEqual(projectsOf(thirdPushes.at(-1)), [{ path: '/p30', mount: null }, { path: '/p31', mount: null }], "白名单 = /a、/b、/p00…/p29：帽外的两个卷由分发侧补位");
  assert.deepEqual(projectsOf(firstPushes.at(-1)), [{ path: '/a', mount: '/disk-a' }], "别的窗口的 32 个卷不漏进来");
});

test("frames never reach an untrusted window: a non-main, destroyed or external window gets nothing even while its subscription is on the books", () => {
  const frame = { v: 1, ts: 1, cpu: {}, mem: {}, disk: { vols: [] } };
  const run = (trust, before) => {
    const pushes = [];
    const wc = makeWc(1, pushes);
    const { sb } = makeSandbox({ webContentsList: [wc], trust });
    const client = sb.createSysmonClientInstance();
    sb.handleSysmonRequest({ want: true }, wc);
    if (before) before(wc);
    client.onFrame(frame);
    return pushes.length;
  };
  assert.equal(run({}, null), 1, "对照：可信窗口收一帧");
  assert.equal(run({ main: () => false }, null), 0, "非主窗口状态（最小化成托盘等）：不外发");
  assert.equal(run({ local: () => false }, null), 0, "外部页面：不外发（信任边界与 pushOnce / isLocalHostPage 同口径）");
  assert.equal(run({}, (wc) => { wc.isDestroyed = () => true; }), 0, "已销毁窗口：不外发");
});

test("sysmon-sub with sampler file missing still records the subscription and replies ok:false", () => {
  const { sb, deliveries } = makeSandbox({ modError: { error: "Cannot find module './sysmon-client.cjs'" } });
  const wc = makeWc(7, []);
  const cfgArg = { intervalMs: 4000 };
  sb.handleSysmonRequest({ want: true, cfg: cfgArg, projectPath: "D:\\proj" }, wc);
  assert.equal(subOf(sb, 7), true, "缺席也必须记账：热换重放路径靠 sysmonWantAny()");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].result.ok, false);
  assert.match(deliveries[0].result.error, /sysmon unavailable/);
  assert.equal(sb.sysmonSubMeta.cfg, cfgArg, "cfg 按引用留档");
  assert.equal(sb.sysmonSubMeta.hasProjectPath, true);   // 跨 VM 域对象逐字段断言（原型不同，deepStrictEqual 会拒绝同形对象）
  assert.equal(sb.sysmonSubMeta.projectPath, "D:\\proj");
});

test("late-arriving sampler hot-loads, replays recorded meta and starts sampling for the waiting window", () => {
  const pushes = [];
  const wc = makeWc(7, pushes);
  const { sb, deliveries, modError } = makeSandbox({ modError: { error: "ENOENT" }, webContentsList: [wc] });
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 4000 }, projectPath: "D:\\proj" }, wc);
  assert.equal(deliveries[0].result.ok, false);   // 首次缺席：ok:false

  // 模拟热换块（inject-main.cjs hotReloadMainModulesOnce 的 sysmon 分支）：重建 → sysmonWantAny → sync
  modError.error = null;   // sysmon-client.cjs 热补到位
  const client = sb.createSysmonClientInstance();
  assert.ok(client);
  assert.deepEqual(client.applyConfigArgs, [[{ intervalMs: 4000 }, "D:\\proj"]], "热换重建必须回放缺席期留档的 cfg/projectPath");
  assert.equal(sb.sysmonWantAny(), true);
  sb.sysmonSyncSubscribed();
  assert.equal(client.subscribed, true, "按现存订阅重放：自动开始采样");

  // 帧只推给已订阅窗口：走 pushSysmonTo 信任门落到 executeJavaScript
  client.onFrame({ v: 1, ts: 1, cpu: { state: "ok", pct: 1 }, mem: { state: "ok" }, disk: { state: "ok", vols: [] } });
  assert.equal(pushes.length, 1);
  assert.match(pushes[0], /^window\.__zusageSysmon && window\.__zusageSysmon\(/);
});

test("want=false unsubscribes even while the sampler is unavailable", () => {
  const { sb, deliveries } = makeSandbox({ modError: { error: "ENOENT" } });
  const wc = makeWc(9, []);
  sb.handleSysmonRequest({ want: true, projectPath: "D:\\proj" }, wc);
  const metaBefore = sb.sysmonSubMeta;   // 变异守卫：meta 只随 want:true 更新，摘订阅不得覆盖留档
  sb.handleSysmonRequest({ want: false }, wc);
  assert.equal(sb.sysmonSubMeta, metaBefore, "want=false 不得覆盖最近 want 留档");
  assert.equal(subOf(sb, 9), false);
  assert.equal(deliveries[1].result.ok, true, "摘订阅不依赖采样器可用性");
});

test("happy path unchanged: existing client gets req cfg/projectPath applied and replies ok:true", () => {
  const wc = makeWc(3, []);
  let created = 0;
  const { sb, deliveries } = makeSandbox({ clientFactory: () => { created++; }, webContentsList: [wc] });
  const existing = sb.createSysmonClientInstance();   // 冷启动已建好实例
  created = 0;   // 后续断言只看 handleSysmonRequest 是否重复建实例
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 2000 }, projectPath: "D:\\proj" }, wc);
  assert.deepEqual(existing.applyConfigArgs[0], [null, "D:\\proj"]);
  assert.equal(existing.applyConfigArgs.at(-1)[0].intervalMs, 2000);
  assert.equal(created, 0, "已有实例不得重复建");
  assert.equal(subOf(sb, 3), true);
  assert.equal(existing.subscribed, true);
  assert.equal(deliveries[0].result.ok, true);
});

test("request without projectPath keeps previous projectPath on replay (hasProjectPath guard)", () => {
  const wc = makeWc(5, []);
  const { sb, modError } = makeSandbox({ modError: { error: "ENOENT" }, webContentsList: [wc] });
  sb.handleSysmonRequest({ want: true, cfg: null, projectPath: "D:\\first" }, wc);
  sb.handleSysmonRequest({ want: true }, wc);   // 无 projectPath 字段（兼容老渲染端形状）
  assert.equal(sb.sysmonSubMeta.cfg, null);
  assert.equal(sb.sysmonSubMeta.hasProjectPath, false);   // 跨 VM 域对象逐字段断言（原型不同，deepStrictEqual 会拒绝同形对象）
  assert.equal(sb.sysmonSubMeta.projectPath, "");
  modError.error = null;
  const client = sb.createSysmonClientInstance();
  assert.deepEqual(client.applyConfigArgs, [[null, undefined]], "回放时不得把空串当路径清掉项目卷标注");
});

test("invalid projectPath guard precedes accounting: nothing recorded, reply ok:false", () => {
  const { sb, deliveries } = makeSandbox({ modError: { error: "ENOENT" }, gitPathOk: () => false });
  const wc = makeWc(11, []);
  sb.handleSysmonRequest({ want: true, projectPath: "bad<path" }, wc);
  assert.equal(subOf(sb, 11), undefined);
  assert.equal(sb.sysmonSubMeta, null);
  assert.equal(deliveries[0].result.ok, false);
  assert.match(deliveries[0].result.error, /invalid project path/);
});

test("onFrame pushes only to windows with want=true recorded", () => {
  const pushes1 = [], pushes2 = [];
  const subbed = makeWc(1, pushes1), other = makeWc(2, pushes2);
  const { sb } = makeSandbox({ webContentsList: [subbed, other] });
  const client = sb.createSysmonClientInstance();
  sb.handleSysmonRequest({ want: true }, subbed);   // 只订阅 wc1
  client.onFrame({ v: 1, ts: 2, cpu: { state: "loading" }, mem: { state: "loading" }, disk: { state: "loading", vols: [] } });
  assert.equal(pushes1.length, 1, "已订阅窗口收帧");
  assert.equal(pushes2.length, 0, "未订阅窗口不收帧");
});

test("frames stop after the sole subscriber unsubscribes (want map drives delivery)", () => {
  const pushes = [];
  const wc = makeWc(4, pushes);
  const { sb } = makeSandbox({ webContentsList: [wc] });
  const client = sb.createSysmonClientInstance();
  sb.handleSysmonRequest({ want: true }, wc);
  sb.handleSysmonRequest({ want: false }, wc);
  client.onFrame({ v: 1, ts: 3, cpu: { state: "loading" }, mem: { state: "loading" }, disk: { state: "loading", vols: [] } });
  assert.equal(pushes.length, 0, "摘订阅后 onFrame 不再外发");
});

test("control characters in project path(s) are rejected before accounting", () => {
  const { sb, deliveries } = makeSandbox({ modError: { error: "ENOENT" } });
  const wc = makeWc(21, []);
  sb.handleSysmonRequest({ want: true, projectPath: "/a\nb" }, wc);
  assert.equal(deliveries[0].result.ok, false, "换行符路径被拒（变异 S4：控制字符检查不可删）");
  assert.match(deliveries[0].result.error, /invalid project path/);
  assert.equal(subOf(sb, 21), undefined);
  sb.handleSysmonRequest({ want: true, projectPaths: ["/ok", "/a\u0000b"] }, wc);
  assert.equal(deliveries[1].result.ok, false, "集合内单条含控制字符整体拒绝");
  assert.match(deliveries[1].result.error, /invalid project paths/);
  assert.equal(sb.sysmonPaths.size, 0);
});

test("projectPaths over 32 entries rejected; exactly 32 accepted", () => {
  const { sb, deliveries } = makeSandbox();
  const wc = makeWc(22, []);
  sb.handleSysmonRequest({ want: true, projectPaths: Array.from({ length: 33 }, (_, i) => "/p" + i) }, wc);
  assert.equal(deliveries[0].result.ok, false, "33 条拒绝（变异 S5：入口上限不可放宽）");
  assert.match(deliveries[0].result.error, /invalid project paths/);
  sb.handleSysmonRequest({ want: true, projectPaths: Array.from({ length: 32 }, (_, i) => "/q" + i) }, wc);
  assert.equal(deliveries[1].result.ok, true, "边界 32 条放行");
  assert.equal(sb.sysmonPaths.get(22).length, 32);
});

test("want=false with invalid path fields still unsubscribes and cleans up", () => {
  const { sb, deliveries } = makeSandbox({ modError: { error: "ENOENT" } });
  const wc = makeWc(31, []);
  sb.handleSysmonRequest({ want: true, projectPath: "/ok" }, wc);
  assert.equal(subOf(sb, 31), true);
  sb.handleSysmonRequest({ want: false, projectPath: "bad\npath" }, wc);
  assert.equal(deliveries.at(-1).result.ok, true, "取消订阅不被无关的非法字段否决");
  assert.equal(subOf(sb, 31), false);
  assert.equal(sb.sysmonConfigs.has(31), false, "退订先于校验摘账（review 2026-11-28）");
  assert.equal(sb.sysmonPaths.has(31), false);
});

test("dead-window sweep drops dead windows from every sysmon map, resyncs once, and leaves live windows alone", () => {
  const sb = {
    sysmonSubs: new Map([[1, true], [2, true]]),
    sysmonConfigs: new Map([[1, { intervalMs: 5000 }], [2, {}]]),
    sysmonPaths: new Map([[1, ["/a"]], [2, ["/b"]]]),
    sysmonRcProto: new Map([[1, 2], [2, 1]]),
    sysmonSyncSubscribed: () => { sb.synced = (sb.synced || 0) + 1; },
  };
  vm.runInNewContext(CLEANUP_SLICE, sb);
  sb.pruneSysmonWindows(new Set([2]));
  assert.equal(sb.sysmonSubs.has(1), false);
  assert.equal(sb.sysmonConfigs.has(1), false, "兜底清扫须清 sysmonConfigs（变异 S6）");
  assert.equal(sb.sysmonPaths.has(1), false, "兜底清扫须清 sysmonPaths（变异 S6）");
  assert.equal(sb.sysmonRcProto.has(1), false, "兜底清扫须清协商记录");
  assert.equal(sb.sysmonSubs.get(2), true, "存活窗口不动");
  assert.equal(sb.sysmonRcProto.get(2), 1, "存活窗口的协商记录保留");
  assert.equal(sb.synced, 1, "删过订阅要补一次同步（泄漏订阅会让采样停不下来）");
  sb.pruneSysmonWindows(new Set([2]));
  assert.equal(sb.synced, 1, "没有死窗口时不重复同步");
});

test("window teardown drops the window from every sysmon map and resyncs only when it was subscribed", () => {
  const sb = {
    sysmonSubs: new Map([[3, true]]),
    sysmonConfigs: new Map([[3, {}]]),
    sysmonPaths: new Map([[3, ["/x"]]]),
    sysmonRcProto: new Map([[3, 2]]),
    sysmonSyncSubscribed: () => { sb.synced = (sb.synced || 0) + 1; },
  };
  vm.runInNewContext(CLEANUP_SLICE, sb);
  sb.forgetSysmonWindow(3);
  assert.equal(sb.sysmonSubs.has(3), false);
  assert.equal(sb.sysmonConfigs.has(3), false, "窗口销毁须清 sysmonConfigs（变异 S6）");
  assert.equal(sb.sysmonPaths.has(3), false, "窗口销毁须清 sysmonPaths（变异 S6）");
  assert.equal(sb.sysmonRcProto.has(3), false, "协商记录随窗清理");
  assert.equal(sb.synced, 1, "摘掉的是订阅中的窗口：补一次同步（末窗关闭即停采样）");
  sb.forgetSysmonWindow(3);
  assert.equal(sb.synced, 1, "重复清理幂等：没有摘掉订阅就不重复同步");
});
