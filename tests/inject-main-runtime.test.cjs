"use strict";
/* 主进程业务域 × 内核接线（整份 vm 加载 inject-main.cjs）：经真实监督核装配真实的 domain-git.cjs，
 * 用内存文件系统模拟部署工具「写规范路径 → 原子发布 ready 清单」，驱动换代并核对：
 * 同一进程（同 runtimeInstanceId / PID）下业务行为真实变化、内核路由函数不变、旧代资源回收且不重复注册、
 * 候选被拒或回退时旧代照常、重启契约只认在用代字节、忙态/热更关闭/全隐藏时不换代、退出全释放，
 * 以及旧 loader（没有监督核）的降级形态。监督核自身的机制细节见 tests/main-supervisor.test.cjs。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const mainRuntime = require("./helpers/main-runtime-fixture.cjs");

const { harness, source, REAL, DOMAIN_FILES, sha, FX, HOST_URL, RT, RESMON_LOG_DIR, PORCELAIN_61, CAP_LINE, HEALTH_LINE, V2, TRANSIENT } = require("./helpers/kernel-fixture.cjs");

test("[H01/H03] boot: the kernel assembles the git domain through the supervisor and keeps its restart contract honest", (t) => {
  const h = harness(t);
  const g = h.git();
  assert.equal(g.state, "ACTIVE");
  assert.equal(g.generation, 1);
  assert.equal(g.source, "boot");
  assert.deepEqual(g.files, [{ name: "domain-git.cjs", sha256: sha(REAL), size: Buffer.byteLength(REAL) }]);
  assert.equal(h.ev().identity.pid, 4242);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "启动即持有域文件的真实摘要");
  assert.equal(h.api.hotModuleState().hashes["main-supervisor.cjs"], sha(mainRuntime.readRuntimeModule("main-supervisor.cjs")));
  assert.deepEqual({ ...h.api.parseGitPorcelain(PORCELAIN_61, true), files: undefined }, { ...h.api.parseGitPorcelain(PORCELAIN_61, true), files: undefined });
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60, "原行为：明细帽 60");
  assert.equal(h.repoWatches().length, 0, "启动不建 watcher：监听面随首轮 tick 建立");
  assert.equal(h.acks.length, 1, "内核启动时销账一次（先于更新器初始化）");
  assert.equal(h.acks[0]["domain-git.cjs"], sha(REAL), "启动销账带的是实际装配的域字节摘要");
});

test("[H16/H40] a deployed git domain swap takes effect in the same process: new behavior, same routes, old generation released", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const bootInstance = h.ev().runtimeInstanceId;
  const bootAcks = h.acks.length;
  const intervalsBefore = h.intervals.length;
  const firstWatch = h.repoWatches();
  assert.equal(firstWatch.length, 2, "工作区 + 仓库元数据目录各一个 watcher");
  assert.equal(firstWatch[0].opts.recursive, process.platform !== "linux", "工作区监听：macOS/Windows 递归，Linux 非递归（domain-git.cjs gitWatchOne 的平台门）");
  const pushCountBefore = wc.pushes.length;
  assert.ok(wc.pushes.some((js) => js.includes('"ahead":1')), "换代前：状态已推送");

  const manifest = h.deploy(V2);
  h.api.mainRuntimeTick();
  const after = await h.settle();

  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(after.lastOutcome.state, "ACTIVE");
  assert.equal(after.files[0].sha256, sha(V2));
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61, "换代后：业务行为真实变化（明细帽 61）");
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(V2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.ev().runtimeInstanceId, bootInstance, "同一引导实例：没有重启、没有重建监督核");
  assert.equal(h.intervals.length, intervalsBefore, "内核常驻节拍不重复注册");
  assert.equal(h.repoWatches().length, 4, "新代重建监听面（2 个），没有多建");
  assert.deepEqual(firstWatch.map((w) => w.closed), [1, 1], "旧代 watcher 随代释放");
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2, "在用 watcher 恰为新代那 2 个");
  assert.ok(wc.pushes.length > pushCountBefore, "换代后桥状态全量刷新：新代立即推了一帧");
  assert.deepEqual(after.resources, { timeouts: 0, intervals: 0, watchers: 2, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 });
  // 销账不早于提交：确认重启标记时带的是新代的摘要与热加载时间戳
  assert.equal(h.acks.length, bootAcks + 1, "换代成功后销账一次");
  const ack = h.acks[bootAcks];
  assert.equal(ack["domain-git.cjs"], sha(V2));
  assert.equal(Number.isInteger(ack._hotLoadedAt["domain-git.cjs"]), true);
  assert.equal(ack._tracked.includes("domain-git.cjs"), true);
  assert.equal(h.notedAcks(), 1);
  // 路由不变：渲染端的 git-refresh 请求经内核 gitTick 进到新代
  await h.api.gitTick(true, "req-after-swap", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after-swap"') && js.includes('"ok":true')));
  assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "git.json")), false, "清单已消费");
  const evidence = JSON.parse(h.files.get(path.join(RT, ".main-gen", "evidence.json")));
  assert.equal(evidence.groups.git.generation, 2);
  assert.equal(evidence.groups.git.digest, after.digest);
  assert.equal(JSON.stringify(evidence).includes(FX), false, "证据不含运行目录绝对路径");
});

test("[H23] a late result from the replaced generation is neither pushed nor turned into new watchers", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  h.state.holdStatus = 1;   // 旧代一次带刷新请求的 tick：status 子进程挂起，渲染端在等回执
  const oldTick = h.api.gitTick(true, "req-old", wc, "/fixture/repo");
  await h.flush();
  assert.equal(h.state.held.length, 1, "旧代有一个在途查询");
  h.deploy(V2);
  h.api.mainRuntimeTick();
  const after = await h.settle();
  assert.equal(after.generation, 2, "只读域登记为 fence：排水超时后在途子进程不阻塞换代");
  assert.equal(after.lastOutcome.durationMs >= 700, true, "确实等到了排水时限才放行");
  const replies = () => wc.pushes.filter((js) => js.includes('"id":"req-old"')).length;
  assert.equal(replies(), 1, "在途刷新请求随白名单状态交给新代，由新代回执一次");
  const pushesAfterSwap = wc.pushes.length;
  const watchesAfterSwap = h.repoWatches().length;
  h.releaseHeld("## old-late\x00M  late.py\x00");   // 旧代的子进程此刻才返回
  await oldTick;
  await h.flush();
  assert.equal(wc.pushes.length, pushesAfterSwap, "旧代迟到的结果不推送、不重复回执");
  assert.equal(wc.pushes.some((js) => js.includes("old-late") || js.includes("late.py")), false);
  assert.equal(replies(), 1);
  assert.equal(h.repoWatches().length, watchesAfterSwap, "旧代迟到回调不重建 watcher");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61, "在用代不受影响");

  const k = harness(t);   // 旧代在途期间又来一拍防抖：旧代记下「结束后补跑」
  const wc3 = k.addWindow(["/fixture/repo"]);
  k.state.holdStatus = 1;
  const pendingTick = k.api.gitTick(true, "req-pending", wc3, "/fixture/repo");
  await k.flush();
  await k.api.gitTick(false);
  k.deploy(V2);
  k.api.mainRuntimeTick();
  assert.equal((await k.settle()).generation, 2);
  const readsAfterSwap = wc3.pathsReads, pushesAfterSwap2 = wc3.pushes.length;
  k.releaseHeld("## main\x00");
  await pendingTick;
  await k.flush();
  assert.equal(wc3.pathsReads, readsAfterSwap, "旧代收尾时记下的补跑不再启动：排水后连渲染端的路径读取都不发生");
  assert.equal(wc3.pushes.length, pushesAfterSwap2, "也不多推一帧");
  assert.equal(wc3.pushes.filter((js) => js.includes('"id":"req-pending"')).length, 1, "刷新请求只回执一次");

  const g = harness(t);   // 旧代在途的是 watcher 建档前的元数据解析
  const wc2 = g.addWindow(["/fixture/repo"]);
  g.state.holdRevparse = 1;
  await g.api.gitTick(false);
  await g.flush();
  assert.equal(g.state.held.length, 1);
  assert.equal(g.repoWatches().length, 0, "元数据没解析完，watcher 尚未建立");
  g.deploy(V2);
  g.api.mainRuntimeTick();
  assert.equal((await g.settle()).generation, 2);
  const live = g.repoWatches().filter((w) => !w.closed).length;
  g.releaseHeld("/fixture/repo/.git\n/fixture/repo/.git\n");   // 旧代的解析此刻才返回
  await g.flush();
  assert.equal(g.repoWatches().filter((w) => !w.closed).length, live, "旧代迟到回调不重建 watcher");
  assert.equal(g.logs.some((l) => l.includes("fs.watch unavailable")), false, "旧代迟到回调不会把被丢弃的登记误报成监听不可用");
});

test("[H20] a candidate failing its health probe rolls back: the old generation keeps serving and rebuilds its watchers", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const bootAcks = h.acks.length;
  const sick = REAL.replace(HEALTH_LINE, "return { ok: false, detail: \"probe failed\" };").replace(CAP_LINE, "const GIT_FILES_CAP = 61;");
  h.deploy(sick);
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(st.files[0].sha256, sha(REAL));
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60, "回退后仍是旧行为");
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "没通过验证就不更新重启契约");
  assert.equal(h.acks.length, bootAcks, "回退不销账");
  assert.equal(h.notedAcks(), 0);
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2, "旧代恢复后监听面重建");
  await h.api.gitTick(true, "req-after-rollback", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after-rollback"') && js.includes('"ok":true')));
});

test("[H10/H18] a broken candidate is rejected before the old generation is touched", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const pushesBefore = wc.pushes.length, watchBefore = h.repoWatches();
  h.deploy(REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61; ("));
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.equal(st.generation, 1);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  h.deploy(REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61;").replace("function gitTick(", "function gitTick(", 1) + "\nrequire(\"fs\");\n");
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /禁用写法：require/);
  assert.equal(h.repoWatches().length, watchBefore.length, "旧代没被排水：watcher 原样");
  assert.ok(watchBefore.every((w) => !w.closed));
  await h.api.gitTick(false);
  assert.equal(wc.pushes.length, pushesBefore + 1, "旧代照常工作");
});

test("[H09/H46] a manual overwrite without a ready manifest is not loaded and cannot be acknowledged", async (t) => {
  const h = harness(t);
  h.state.domain = V2;   // 手工覆盖规范路径，没有发布清单
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "RESTART_REQUIRED");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "进程没持有被覆盖的字节，不许销账");
  assert.notEqual(st.deployedDigest, st.digest, "证据区分磁盘摘要与在用摘要");
  h.state.domain = REAL;
  h.api.mainRuntimeTick();
  assert.equal(h.git().pending, null);
});

test("[H26/H31] a busy updater defers the swap; it proceeds once the host is idle", async (t) => {
  const h = harness(t);
  h.deploy(V2);
  h.state.busy = true;
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  h.state.busy = false;
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 1, "退避拍");
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.generation, 2);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61);
});

test("[H37] hot_reload=false keeps deployments pending until a restart, before or during a swap", async (t) => {
  const h = harness(t);
  h.setConfig(JSON.stringify({ hot_reload: false }));
  h.deploy(V2);
  h.api.hotTickBody();   // 生产路径：热更节拍（关闭热更时不核对清单）
  await h.settle();
  assert.equal(h.git().generation, 1);
  assert.equal(h.ev().reload.allowed, false);
  assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "git.json")), true, "清单原样保留");
  const g = harness(t);
  g.state.holdStatus = 1;   // 旧代有一个在途查询：换代停在排水段
  const wc = g.addWindow(["/fixture/repo"]);
  const oldTick = g.api.gitTick(false);
  await g.flush();
  g.deploy(V2);
  g.api.mainRuntimeTick();   // 热更新还开着：事务已开始
  await g.flush();
  assert.equal(g.git().state, "DRAINING");
  g.setConfig(JSON.stringify({ hot_reload: false }));   // 排水期间热更新被关掉
  g.releaseHeld("## main\x00M  a.py\x00");
  await oldTick;
  const st = await g.settle();
  assert.equal(st.generation, 1, "不切换");
  assert.equal(st.pending.state, "DISABLED");
  assert.match(st.pending.reason, /热更关闭：文件已部署，重启后生效/);
  assert.equal(g.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  assert.equal(g.files.has(path.join(RT, ".main-gen", "ready", "git.json")), false, "这份清单不再重试：留给下次重启");
  assert.equal(g.acks.length, 1, "热更关闭不销账：仍只有启动那一次");
});

test("[H36] all windows hidden pauses domain ticks under the default policy but not in dev mode", async (t) => {
  const quiet = harness(t);
  quiet.addWindow(["/fixture/repo"]);
  quiet.state.hidden = true;
  quiet.deploy(V2);
  quiet.api.hotTickBody();
  await quiet.settle();
  assert.equal(quiet.git().generation, 1, "默认档：全部隐藏时不核对清单");
  assert.equal(quiet.api.perfState().mainPausedNow, true);
  quiet.state.hidden = false;
  quiet.api.hotTickBody();   // 恢复可见：节拍内对账后立即补一拍
  await quiet.settle();
  assert.equal(quiet.git().generation, 2, "恢复可见后换代");
  const dev = harness(t);
  dev.addWindow(["/fixture/repo"]);
  dev.state.hidden = true;
  dev.setConfig(JSON.stringify({ hot_reload: true }));
  dev.deploy(V2);
  dev.api.hotTickBody();
  await dev.settle();
  assert.equal(dev.git().generation, 2, "开发档（hot_reload=true）：隐藏也照常换代");
});

test("[H32] quit releases the domain with the kernel and the runtime goes terminal", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2);
  const instance = h.ev().runtimeInstanceId;
  const bootAcks = h.acks.length;
  h.api.disposePluginOnQuit();
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 0, "git watcher 随退出释放");
  assert.equal(h.git().state, "SHUTTING_DOWN");
  assert.equal(h.ev().runtimeInstanceId, instance);
  h.deploy(V2);
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 1, "终止态不再激活");
  assert.equal(h.acks.length, bootAcks, "终止态不销账");
  await assert.rejects(h.api.gitTick(true, "req-quit", wc, "/fixture/repo"), /正在退出/);
  assert.throws(() => h.api.parseGitPorcelain("## main"), /正在退出/);
});

test("[H22] a republished identical manifest is a no-op and a stale one is refused", async (t) => {
  const h = harness(t);
  const manifest = h.deploy(V2);
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 2);
  h.files.set(path.join(RT, ".main-gen", "ready", "git.json"), JSON.stringify(manifest));
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 2, "同一事务不重复加载");
  const again = h.deploy(V2, { epoch: manifest.epoch + 1 });
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.generation, 2, "相同摘要不重载");
  assert.equal(st.lastOutcome.state, "NO_CHANGE");
  assert.equal(st.epoch, again.epoch);
  h.deploy(V2, { epoch: 1 });
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /epoch 不大于/);
});

test("[H04] a domain that cannot be assembled at boot is disabled without holding a digest; a fixed deployment brings it up", async (t) => {
  const h = harness(t, { domain: REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61; ((") });
  const g = h.git();
  assert.equal(g.state, "DISABLED");
  assert.equal(g.generation, 0);
  assert.match(g.reason, /Unexpected/);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  assert.throws(() => h.api.parseGitPorcelain("## main"), /不可用：.*Unexpected/);
  assert.equal(h.intervals.length > 0, true, "宿主与内核其余部分照常启动");
  const wc = h.addWindow(["/fixture/repo"]);
  await assert.rejects(h.api.gitTick(true, "req-disabled", wc, "/fixture/repo"), /不可用/);
  h.deploy(V2);
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(V2));
  await h.api.gitTick(true, "req-enabled", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-enabled"') && js.includes('"ok":true')));
});

test("[H02] a kernel without the supervisor loads with domains disabled and keeps serving everything else", async (t) => {
  const h = harness(t, { noSupervisor: true });
  assert.equal(h.api.mainRuntimeEvidence(), null);
  assert.throws(() => h.api.parseGitPorcelain("## main"), /主进程监督核未加载：git\.parseGitPorcelain/);
  const wc = h.addWindow(["/fixture/repo"]);
  wc.requests.push({ action: "git-refresh", requestId: "req-legacy", path: "/fixture/repo" }, { action: "noop", requestId: "req-other" });
  await h.api.pollPluginRequests();   // 渲染端的 git-refresh 进到内核路由：拒绝的 Promise 被调用点接住，轮询不中断
  await h.flush();
  assert.equal(wc.requests.length, 0, "请求已取走");
  assert.ok(h.logs.some((l) => l.includes("main runtime unavailable")));
  assert.equal(h.intervals.length > 0, true, "内核常驻节拍照常注册");
  h.api.disposePluginOnQuit();   // 退出路径同样不依赖监督核
});

/* ---------- turn-text 域：确定性历史行的富文本旁路查询（只读、无跨请求状态） ---------- */
const TURN = mainRuntime.readRuntimeModule("domain-turn-text.cjs");
const TURN_TIMEOUT = "  }, 15000);";
assert.equal(TURN.split(TURN_TIMEOUT).length, 2, "夹具锚点：turn-text 看门狗时限");
const TURN2 = TURN.replace(TURN_TIMEOUT, "  }, 16000);");   // 业务改动：看门狗 15s → 16s（经沙箱定时器可观察）
const IDLE = { timeouts: 0, intervals: 0, watchers: 0, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 };
const turnRequest = (wc, sid, turnRef) => wc.requests.push({ action: "turn-text", sid, unitEpoch: "7:1", turnRef });

test("[turn-text] a renderer request reaches the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-turn-text.cjs"], sha(TURN), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 1, "一次查询 = 一个一次性子进程");
  assert.equal(h.spawned[0].args[0], path.join(RT, "token_rate.py"));
  assert.ok(h.spawned[0].args.includes("--current") && h.spawned[0].args.includes("sess_main1"));
  assert.equal([...h.timers.values()].some((x) => x.ms === 15000), true, "原行为：15s 看门狗");
  h.spawned[0].stdout.emit("data", Buffer.from("first line"));
  h.spawned[0].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 1);
  assert.ok(wc.turnText[0].includes('"first line"'));

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("turn-text");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.api.hotModuleState().hashes["domain-turn-text.cjs"], sha(TURN2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  turnRequest(wc, "sess_subagent_abc12", "msg_mwt9w9x9_9");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 16000), true, "换代后：业务行为真实变化（16s 看门狗）");
  assert.equal(h.spawned[1].args.includes("--turn-ref"), true, "路由不改：子代理窗格照旧按页面轮号定位");
  h.spawned[1].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 2);
  assert.deepEqual(h.group("turn-text").resources, IDLE, "查询结束即归零：不留定时器、不留子进程");
  const ack = h.acks[h.acks.length - 1];
  assert.equal(ack["domain-turn-text.cjs"], sha(TURN2), "换代提交后销账带新代摘要");
});

test("[turn-text] an in-flight query drains before the swap and is answered once by the old generation; the new generation serves the next request", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  const old = h.spawned[0];
  h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("turn-text").state, "DRAINING", "在途查询没回完：换代停在排水段，不打断");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", Buffer.from("answered by gen 1"));
  old.emit("close", 0);
  const after = await h.settleGroup("turn-text");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.equal(old.killed, 0, "正常回完的查询不被回收");
  assert.equal(wc.turnText.length, 1, "在途请求由旧代按原合同回执一次");
  assert.ok(wc.turnText[0].includes("answered by gen 1") && !wc.turnText[0].includes('"pyerr"'));
  assert.deepEqual(h.group("turn-text").resources, IDLE, "看门狗定时器随查询结束清掉");
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 2, "新代接手后续请求");
  h.spawned[1].stdout.emit("data", Buffer.from("served by gen 2"));
  h.spawned[1].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 2);
  assert.ok(wc.turnText[1].includes("served by gen 2") && !wc.turnText[1].includes('"pyerr"'));
  assert.deepEqual(after.resources, IDLE);
});

test("[turn-text] a query that outlives the drain deadline does not block the swap: it is reaped with its old generation and answered once as a failure", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  const stuck = h.spawned[0];
  h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("turn-text");
  assert.equal(after.generation, 2, "只读域登记为 fence：排水超时后在途子进程不阻塞换代");
  assert.equal(after.lastOutcome.durationMs >= 1400, true, "确实等到排水时限才放行");
  assert.equal(stuck.killed, 1, "旧代在途子进程随代回收");
  stuck.emit("close", null);   // 被杀的子进程此刻才关闭
  await h.flush();
  assert.equal(wc.turnText.length, 1, "在途请求按既有失败合同回执一次，渲染端限流重试");
  assert.ok(wc.turnText[0].includes('"pyerr"'));
  assert.deepEqual(h.group("turn-text").resources, IDLE, "旧代看门狗定时器随代清除");
});

test("[turn-text] a domain missing from the runtime directory is disabled: the router keeps polling and nothing is spawned", async (t) => {
  const h = harness(t, { domains: { "domain-turn-text.cjs": null } });
  assert.equal(h.group("turn-text").state, "DISABLED");
  assert.equal(h.api.hotModuleState().hashes["domain-turn-text.cjs"], undefined, "没有在用代就不持有摘要");
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 0);
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.ok(h.logs.some((l) => l.includes("turn text query unavailable")));
  assert.equal(h.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- release-notes 域：⚙ 更新日志（无定时器无子进程；依赖既有热主模块 plugin-release.cjs） ---------- */
const NOTES = mainRuntime.readRuntimeModule("domain-release-notes.cjs");
const NOTES_CUT = "req.version.slice(0, 32)";
assert.equal(NOTES.split(NOTES_CUT).length, 2, "夹具锚点：版本参数截断");
const NOTES2 = NOTES.replace(NOTES_CUT, "req.version.slice(0, 16)");   // 业务改动：截断 32 → 16（经回执可观察）
const noteReplies = (wc, id) => wc.pushes.filter((js) => js.includes('"id":"' + id + '"'));
const parseReply = (js) => JSON.parse(js.slice(js.indexOf("__zusagePluginResult(") + "__zusagePluginResult(".length, -1));   // 取掉外层的 window.__zusagePluginResult( … )

test("[theme] kernel routes requests and broadcasts only to trusted windows", async t => {
  /* v2 契约（specs/theme-on-demand.md §6.2/§8.1）：快照形状 { ok, snapshot }；apply 走完整候选校验 */
  const doc = { schemaVersion: 2, revision: 0, activeThemeId: "builtin.native", lock: null, previous: null, runtime: { quality: "adaptive" }, settings: {} };
  const h = harness(t, { themeStore: {
    get: () => ({ ok: true, doc }),
    apply: async (req) => ({ ok: true, changed: true, doc: { ...doc, revision: doc.revision + 1, runtime: req.candidate.runtime } }),
    commit: async () => ({ ok: false, error: "unavailable" }),
    rollback: async () => ({ ok: false, error: "no_previous" }),
    reset: async () => ({ ok: false, error: "unavailable" }),
    stats: async () => ({ ok: false, error: "unavailable" }),
  } });
  assert.equal(h.group("theme").state, "ACTIVE");
  const first = h.addWindow(), second = h.addWindow(), outside = h.addWindow(), embedded = h.addWindow(), gone = h.addWindow();
  outside.getURL = () => "https://example.invalid/";
  embedded.getType = () => "webview";
  gone.isDestroyed = () => true;
  first.requests.push({ action: "theme-get", protocol: 1, requestId: "theme-get" });
  first.requests.push({ action: "theme-apply", protocol: 1, requestId: "theme-set", expectedRevision: 0,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "eco" }, settings: {} } });
  await h.api.pollPluginRequests(); await h.flush();
  assert.equal(parseReply(noteReplies(first, "theme-get")[0]).snapshot.revision, 0, "snapshot 就是 v2 文档本身");
  assert.equal(parseReply(noteReplies(first, "theme-set")[0]).snapshot.revision, 1);
  assert.equal(first.themePushes.length, 1);
  assert.equal(second.themePushes.length, 1);
  assert.equal(outside.themePushes.length, 0);
  assert.equal(embedded.themePushes.length, 0);
  assert.equal(gone.themePushes.length, 0);
  const missing = harness(t, { domains: { "domain-theme.cjs": null } });
  const wc = missing.addWindow();
  wc.requests.push({ action: "theme-get", protocol: 1, requestId: "theme-missing" });
  await missing.api.pollPluginRequests(); await missing.flush();
  assert.equal(parseReply(noteReplies(wc, "theme-missing")[0]).error, "unavailable");
});

test("[release-notes] a request reaches the domain through the kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.requests.push({ action: "release-notes", version: "x".repeat(40), requestId: "notes-1" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.notesBuilt(), 1, "启动装配一次更新日志服务");
  assert.equal(noteReplies(wc, "notes-1").length, 1);
  assert.equal(parseReply(noteReplies(wc, "notes-1")[0]).version.length, 32, "原行为：版本参数截断到 32");
  assert.equal(parseReply(noteReplies(wc, "notes-1")[0]).verified, true, "Release 渠道回执带 verified:true");
  const instance = h.ev().runtimeInstanceId;
  h.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("release-notes");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(h.notesBuilt(), 2, "新代重建服务（旧代句柄随旧代丢弃）");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.api.hotModuleState().hashes["domain-release-notes.cjs"], sha(NOTES2));
  wc.requests.push({ action: "release-notes", version: "y".repeat(40), requestId: "notes-2" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "notes-2")[0]).version.length, 16, "换代后：业务行为真实变化（截断到 16）");
  assert.deepEqual(after.resources, IDLE);
});

test("[release-notes] hot-swapping plugin-release.cjs re-initialises the service through the kernel route; a disabled domain does not break that accounting", async (t) => {
  const h = harness(t);
  h.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;   // 部署工具改了既有热主模块
  const acksBefore = h.acks.length;
  assert.equal(await h.api.hotReloadMainModules(), true);
  assert.equal(h.notesBuilt(), 2, "内核路由 initReleaseNotes 让在用代重建服务：拿到的是热换后的模块实例");
  assert.ok(h.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "更新器组热换成功");
  assert.equal(h.acks.length, acksBefore + 1, "热主模块销账照常一次");
  assert.equal(h.group("release-notes").generation, 1, "既有热主模块的热换不触发域换代");

  const d = harness(t, { domains: { "domain-release-notes.cjs": null } });   // 域停用：请求回 unsupported，更新器组热换不受牵连
  const wc = d.addWindow();
  wc.requests.push({ action: "release-notes", version: "1.0.0", requestId: "notes-off" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "notes-off")[0]), { ok: false, reason: "unsupported", id: "notes-off" }, "域停用：按原「服务不可用」形状回 unsupported");
  d.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;
  assert.equal(await d.api.hotReloadMainModules(), true);
  assert.equal(d.notesBuilt(), 0);
  assert.ok(d.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "域停用时热换成败只看模块本身能否加载");
});

test("[H47/H53] the trusted sync hook processes published domain manifests before the module pass and acknowledges once: a domain-only sync leaves no restart flag", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  const bootAcks = h.acks.length, bootNoted = h.notedAcks();
  const instance = h.ev().runtimeInstanceId;
  // 可信同步的形态：更新器写完规范路径并发布了就绪清单，随后（更新器已空闲）调用宿主钩子
  const manifest = h.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(h.group("release-notes").generation, 1, "发布清单本身不触发换代：等核对");
  assert.equal(await h.api.hotReloadMainModules({ domains: true }), true, "钩子报告有热加载发生");
  const after = h.group("release-notes");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.api.hotModuleState().hashes["domain-release-notes.cjs"], sha(NOTES2), "重启契约只认在用代持有的字节");
  assert.equal(h.acks.length, bootAcks + 1, "域换代提交后销账一次；没有模块可换时主模块一遍不再销账");
  assert.equal(h.acks[bootAcks]["domain-release-notes.cjs"], sha(NOTES2), "销账带的是新代持有的字节摘要");
  assert.equal(h.notedAcks(), bootNoted + 1, "更新器的红点同步撤下一次");
  assert.equal(h.notesBuilt(), 2, "新代重建服务");
  wc.requests.push({ action: "release-notes", version: "y".repeat(40), requestId: "notes-sync" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "notes-sync")[0]).version.length, 16, "钩子返回时新代已在服务");

  // 同一次同步既换了域又换了既有热主模块：域先换代销账，模块随后热换销账，各一次、次序固定
  const k = harness(t);
  k.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;
  k.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await k.api.hotReloadMainModules({ domains: true }), true);
  assert.equal(k.group("release-notes").generation, 2);
  assert.ok(k.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "模块一遍照常热换");
  const domainAt = k.logs.findIndex((l) => l.includes("域 release-notes 已热加载为第 2 代"));
  const moduleAt = k.logs.findIndex((l) => l.includes("hot reloaded main modules: plugin-release.cjs"));
  assert.ok(domainAt >= 0 && moduleAt > domainAt, "域换代（含销账）排在主模块热换之前");
  assert.equal(k.acks.length, 3, "启动一次 + 域换代一次 + 模块热换一次");

  // 热更节拍（不传 opts）不在这里核对清单：它自己 tick 过，同一拍不多扫一遍
  const b = harness(t);
  b.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await b.api.hotReloadMainModules(), false, "没有域换代也没有模块热换");
  assert.equal(b.group("release-notes").generation, 1);
  assert.equal(b.acks.length, 1);

  // 关闭热更：清单原样保留，钩子不动任何东西
  const off = harness(t);
  off.setConfig(JSON.stringify({ hot_reload: false }));
  off.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await off.api.hotReloadMainModules({ domains: true }), false);
  assert.equal(off.group("release-notes").generation, 1);
  assert.equal(off.files.has(path.join(RT, ".main-gen", "ready", "release-notes.json")), true);
});

/* ---------- usage-detail 域：统计详情中心的一次性只读查询（每窗在途表；排水等查询跑完，超时推迟） ---------- */
const UD = mainRuntime.readRuntimeModule("domain-usage-detail.cjs");
const UD_LIMITS = "const USAGE_DETAIL_LIMITS = [20, 50, 100];";
assert.equal(UD.split(UD_LIMITS).length, 2, "夹具锚点：分页上限白名单");
const UD2 = UD.replace(UD_LIMITS, "const USAGE_DETAIL_LIMITS = [20, 50];");   // 业务改动：limit=100 不再合法（经回执可观察）
const udRequest = (wc, requestId, limit) => wc.requests.push({ action: "usage-detail-overview", requestId, view: "overview", scope: { kind: "today" }, limit });
const udChildren = (h) => h.spawned.filter((p) => p.args.includes("usage-detail"));
const watchdogs = (h) => [...h.timers.values()].filter((x) => x.ms === 20000).length;
const GOOD = '{"v":1,"ok":true,"status":"ready","items":[],"nextCursor":null,"asOfMs":123}';

test("[usage-detail] a renderer request reaches the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-usage-detail.cjs"], sha(UD), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  udRequest(wc, "ud-1", 100);
  await h.api.pollPluginRequests();
  await h.flush();
  const first = udChildren(h);
  assert.equal(first.length, 1, "一次查询 = 一个一次性子进程");
  assert.deepEqual(Array.from(first[0].args).slice(0, 4), ["-B", "-m", "zusage", "usage-detail"], "模块方式启动内核（读部署时生成的字节码缓存）");
  assert.equal(first[0].opts.cwd, RT, "工作目录＝内核所在目录（兄弟模块靠它才找得到）");
  assert.deepEqual(JSON.parse(first[0].args[4]), { view: "overview", scope: { kind: "today" }, filters: {}, limit: 100 }, "单个 JSON 位置参数，无 shell");
  assert.equal(watchdogs(h), 1, "20s 看门狗已挂（操作定时器）");
  first[0].stdout.emit("data", Buffer.from(GOOD + "\n"));
  first[0].emit("close", 0);
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ud-1")[0]), { v: 1, ok: true, status: "ready", items: [], nextCursor: null, asOfMs: 123,
    requestId: "ud-1", scopeKey: "local:today:", id: "ud-1" }, "回执带主进程盖的 requestId / scopeKey");
  assert.equal(watchdogs(h), 0, "查询结束即清看门狗");
  assert.deepEqual(h.group("usage-detail").resources, IDLE);

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.api.hotModuleState().hashes["domain-usage-detail.cjs"], sha(UD2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  udRequest(wc, "ud-2", 100);
  udRequest(wc, "ud-3", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(udChildren(h).length, 2, "limit=100 在新代不合法：不 spawn");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-2")[0]), { ok: false, status: "bad_request", reason: "bad_request", id: "ud-2" }, "换代后：业务行为真实变化");
  assert.equal(JSON.parse(udChildren(h)[1].args[4]).limit, 50, "合法的 limit 照常查询");
  udChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.deepEqual(h.group("usage-detail").resources, IDLE);
  assert.equal(h.acks[h.acks.length - 1]["domain-usage-detail.cjs"], sha(UD2), "换代提交后销账带新代摘要");
});

test("[usage-detail] an in-flight query holds the swap in the drain stage and is answered once by the old generation; the new generation serves the next request", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  udRequest(wc, "ud-drain", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const old = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").state, "DRAINING", "在途查询没回完：换代停在排水段，不杀查询");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", Buffer.from(GOOD + "\n"));
  old.emit("close", 0);
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.equal(old.killed, 0, "正常回完的查询不被回收");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-drain")[0]), { v: 1, ok: true, status: "ready", items: [], nextCursor: null, asOfMs: 123,
    requestId: "ud-drain", scopeKey: "local:today:", id: "ud-drain" }, "已受理的查询由旧代按原合同回执一次");
  udRequest(wc, "ud-next", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(udChildren(h).length, 2, "新代接手后续请求");
  udChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.equal(noteReplies(wc, "ud-drain").length, 1);
  assert.deepEqual(h.group("usage-detail").resources, IDLE);
});

test("[usage-detail] a query that outlives the drain deadline defers the swap without being killed; the swap lands on a later tick", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  udRequest(wc, "ud-slow", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const slow = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("usage-detail");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 2900, true, "确实等到排水时限才放弃");
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(slow.killed, 0, "一次性只读查询不因换代被杀");
  assert.equal(h.api.hotModuleState().hashes["domain-usage-detail.cjs"], sha(UD), "没切换就不更新重启契约");
  assert.equal(watchdogs(h), 1, "看门狗仍在：在途查询照常受监管");
  slow.stdout.emit("data", Buffer.from(GOOD + "\n"));
  slow.emit("close", 0);
  await h.flush();
  assert.equal(noteReplies(wc, "ud-slow").length, 1, "旧代照常回执");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[usage-detail] window destroy reaches the old generation at once through the kernel hook, releasing the drain; the terminated query is never answered", async (t) => {
  const h = harness(t);
  h.setConfig(JSON.stringify({ resident: false }));   // 常驻查询泵不在本用例范围
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  h.emitApp("web-contents-created", {}, wc);   // 宿主窗口出现：内核挂钩（与生产同一条路径）
  udRequest(wc, "ud-gone", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const gone = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").state, "DRAINING");
  wc.isDestroyed = () => true;
  for (const fn of handlers.get("destroyed")) fn();
  assert.equal(gone.killed, 1, "窗口销毁：本窗在途查询立即终止（不等换代事务）");
  assert.equal(watchdogs(h), 0, "看门狗同步清掉");
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "在途清零：排水放行，换代完成");
  gone.emit("close", null);   // 被杀的子进程此刻才关闭
  await h.flush();
  assert.deepEqual(noteReplies(wc, "ud-gone"), [], "已销毁窗口不回包");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.deepEqual(h.group("usage-detail").resources, IDLE, "子进程关闭后账本归零");
});

test("[usage-detail] a missing domain file answers internal without breaking polling; quit kills an in-flight query and its watchdog", async (t) => {
  const d = harness(t, { domains: { "domain-usage-detail.cjs": null } });
  assert.equal(d.group("usage-detail").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes["domain-usage-detail.cjs"], undefined, "没有在用代就不持有摘要");
  const wc = d.addWindow();
  udRequest(wc, "ud-off", 50);
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.equal(udChildren(d).length, 0);
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-off")[0]), { ok: false, status: "error", reason: "internal", id: "ud-off" }, "域停用：按原处理器失败形状回执");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");

  const q = harness(t);
  q.setConfig(JSON.stringify({ resident: false }));
  const wc2 = q.addWindow();
  udRequest(wc2, "ud-quit", 50);
  await q.api.pollPluginRequests();
  await q.flush();
  assert.equal(watchdogs(q), 1);
  q.api.disposePluginOnQuit();
  assert.equal(udChildren(q)[0].killed, 1, "退出：在途查询随代际作用域回收");
  assert.equal(watchdogs(q), 0, "看门狗一并清除");
  assert.equal(q.group("usage-detail").state, "SHUTTING_DOWN");
});

/* ---------- project-icons 域：项目自定义图标（运行目录 project-icons.json 的条件写：串行队列 + 锁内读改写） ---------- */
const ICONS = mainRuntime.readRuntimeModule("domain-project-icons.cjs");
const ICONS_LIMIT = "const ZUPICO_LIMIT = { entries: 4096,";
assert.equal(ICONS.split(ICONS_LIMIT).length, 2, "夹具锚点：条目上限");
const ICONS2 = ICONS.replace(ICONS_LIMIT, "const ZUPICO_LIMIT = { entries: 1,");   // 业务改动：条目上限 4096 → 1（经回执可观察）
const ICONS_FILE = path.join(RT, "project-icons.json"), ICONS_LOCK = ICONS_FILE + ".lock";
const iconRequest = (wc, requestId, extra) => wc.requests.push(Object.assign({ action: "project-icon-set", requestId, host: "local", id: "p1", icon: "lucide:rocket", expectedRev: null }, extra));
/* 等锁的重试是操作定时器：夹具的定时器不自己到点，由用例按毫秒数触发（触发即出册，与真实定时器一致） */
const fireTimers = (h, ms) => { let n = 0; for (const [id, x] of [...h.timers]) if (x.ms === ms) { h.timers.delete(id); x.fn(); n++; } return n; };
const entry = (id) => ({ host: "local", id, icon: "lucide:rocket", rev: 1 });

test("[project-icons] renderer reads and writes reach the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-project-icons.cjs"], sha(ICONS), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  wc.requests.push({ action: "project-icons-read", requestId: "ico-read" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-read")[0]), { ok: true, protocol: 1, enabled: true, revision: 0, entries: [], state: "ok", id: "ico-read" }, "读：缺文件 = 空配置");
  assert.equal(h.files.has(ICONS_FILE), false, "读不落盘");
  iconRequest(wc, "ico-set");
  iconRequest(wc, "ico-set-2", { id: "p2" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-set")[0]), { ok: true, revision: 1, entry: entry("p1"), id: "ico-set" }, "写：串行队列里第一条");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-set-2")[0]), { ok: true, revision: 2, entry: { ...entry("p2"), rev: 2 }, id: "ico-set-2" }, "写：第二条接着落盘");
  assert.deepEqual(JSON.parse(h.files.get(ICONS_FILE)), { schemaVersion: 1, revision: 2, enabled: true, entries: [entry("p1"), { ...entry("p2"), rev: 2 }] });
  assert.equal(h.files.has(ICONS_LOCK), false, "写完锁已释放");
  assert.equal(h.fds.size, 0, "没有漏掉的文件描述符");
  assert.equal(wc.iconPushes.length, 2, "每次成功提交广播一帧");
  assert.deepEqual(h.group("project-icons").resources, IDLE);

  const instance = h.ev().runtimeInstanceId;
  h.deployGroup("project-icons", { "domain-project-icons.cjs": ICONS2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("project-icons");
  assert.equal(after.generation, 2);
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], sha(ICONS2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  iconRequest(wc, "ico-3", { id: "p3" });
  iconRequest(wc, "ico-upd", { expectedRev: 1 });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-3")[0]), { ok: false, error: "limit", id: "ico-3" }, "换代后：业务行为真实变化（上限 1，新增被拒）");
  assert.equal(parseReply(noteReplies(wc, "ico-upd")[0]).ok, true, "既有条目照常更新");
  assert.deepEqual(h.group("project-icons").resources, IDLE);
});

test("[project-icons] a write waiting for the lock holds the swap in the drain stage and finishes before the switch; the lock is never left behind", async (t) => {
  const h = harness(t);
  h.state.livePids.add(777);   // 别的进程持有一把新鲜锁
  h.files.set(ICONS_LOCK, JSON.stringify({ pid: 777, ts: Date.now() }));
  h.state.mtimes[ICONS_LOCK] = Date.now();
  const wc = h.addWindow();
  iconRequest(wc, "ico-lock");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(noteReplies(wc, "ico-lock").length, 0, "锁被别人持有：写在等");
  h.deployGroup("project-icons", { "domain-project-icons.cjs": ICONS2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("project-icons").state, "DRAINING", "在途的写没走完：换代停在排水段，不打断锁内读改写");
  assert.ok(fireTimers(h, 100) >= 1, "等锁的重试是操作定时器：排水期照常排上");
  assert.equal(h.group("project-icons").state, "DRAINING", "锁还在：继续等，不切换");
  assert.equal(h.files.has(ICONS_FILE), false, "拿不到锁不落盘");
  h.files.delete(ICONS_LOCK);   // 持有者放锁
  for (let i = 0; i < 40 && h.group("project-icons").state === "DRAINING"; i++) { fireTimers(h, 100); await h.flush(2); }
  const after = await h.settleGroup("project-icons");
  assert.equal(after.generation, 2, "写走完即切换");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-lock")[0]), { ok: true, revision: 1, entry: entry("p1"), id: "ico-lock" }, "等锁的写由旧代完成后才换代，回执一次");
  assert.equal(h.files.has(ICONS_LOCK), false, "旧代走完 finally：锁已释放（没有留给别的进程按残留接管）");
  assert.equal(h.files.has(ICONS_FILE), true, "等锁的写照常落盘");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], sha(ICONS2));
});

/* ---------- market-settings 域：行情设置主进程桥（配置写 + 运行目录监听 → 推帧） ---------- */
const MARKET = mainRuntime.readRuntimeModule("domain-market-settings.cjs");
const MARKET_WATCH = "const MARKET_WATCH_MS = 200;";
assert.equal(MARKET.split(MARKET_WATCH).length, 2, "夹具锚点：去抖窗口");
const MARKET2 = MARKET.replace(MARKET_WATCH, "const MARKET_WATCH_MS = 210;");   // 业务改动：去抖 200 → 210ms（经沙箱定时器可观察）
const MARKET_FILE = path.join(RT, "market-v4-config.json"), MARKET_LOCK = MARKET_FILE + ".lock";
const marketGet = (wc, requestId) => wc.requests.push({ action: "market-config-get", requestId });
const marketSet = (wc, requestId, patch) => wc.requests.push({ action: "market-config-set", requestId, patch });
/* 3.0 起引导层自己也在运行目录上挂了一只热资产监听（fs.watch(HERE)）；这里只数本域的监听面，按处理器身份排除它 */
const marketWatches = (h) => h.watches.filter((w) => w.dir === RT && w.fn !== h.api.hotWatch().handler);
const marketFrames = (wc) => wc.stateFrames.filter((f) => f.marketSettings);

test("[market-settings] the directory watcher is a generation resource: built at boot, rebuilt by the new generation, released with the old one and on quit", async (t) => {
  const h = harness(t);
  const first = marketWatches(h);
  assert.equal(first.length, 1, "启动：原顶层调用挪进 activate，监听面照常建立");
  const wc = h.addWindow();
  marketGet(wc, "mkt-read");
  marketSet(wc, "mkt-set", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  const read = parseReply(noteReplies(wc, "mkt-read")[0]);
  assert.equal(read.ok, true); assert.equal(read.exists, false, "缺文件：全默认"); assert.equal(read.config.market_enabled, false);
  const set = parseReply(noteReplies(wc, "mkt-set")[0]);
  assert.equal(set.ok, true); assert.equal(set.config.market_enabled, true, "写回执带归一后的配置"); assert.equal(set.id, "mkt-set");
  assert.equal(JSON.parse(h.files.get(MARKET_FILE)).market_enabled, true, "配置落盘");
  assert.equal(h.files.has(MARKET_LOCK), false, "写完锁已释放");
  assert.equal(h.fds.size, 0);
  assert.equal(marketFrames(wc).length, 1, "写路径主动推一帧");
  assert.equal(h.files.has(path.join(RT, ".main-gen", "evidence.json")), true);

  const instance = h.ev().runtimeInstanceId;
  const timersBefore = h.timers.size;
  first[0].fn("rename", "other.txt");   // 在用代（第 1 代）收到一次无关文件事件
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 200), false, "无关文件不排去抖");
  const manifest = h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("market-settings");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(first[0].closed, 1, "旧代 watcher 随代释放");
  const live = marketWatches(h).filter((w) => !w.closed);
  assert.equal(live.length, 1, "新代重建监听面，没有多建");
  assert.deepEqual(after.resources, { ...IDLE, watchers: 1, listeners: 1 }, "在用代只持有这一个 watcher 及其 error 监听");
  assert.equal(marketFrames(wc).length, 2, "新代接手补推一帧：排水窗口里漏掉的文件事件由此补齐");
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], sha(MARKET2), "重启契约只认在用代持有的字节");
  first[0].fn("rename", "market-v4-config.json");   // 旧代已关的 watcher 迟到的一次事件
  await h.flush();
  assert.equal(h.timers.size, timersBefore, "旧代 watcher 的事件不再触发任何工作");
  live[0].fn("rename", "market-v4-config.json");
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 210), true, "换代后：业务行为真实变化（去抖 210ms）");
  assert.ok(fireTimers(h, 210) >= 1);
  await h.flush();
  assert.equal(marketFrames(wc).length, 3, "去抖到点推一帧");
  marketGet(wc, "mkt-after");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "mkt-after")[0]).config.market_enabled, true, "路由不改：新代读到的是同一份文件");
  h.api.disposePluginOnQuit();   // 退出：原 disposePluginOnQuit 里的 zuMarketWatchStop() 由代际作用域代劳
  assert.equal(live[0].closed, 1, "退出时 watcher 释放");
  assert.equal(h.group("market-settings").state, "SHUTTING_DOWN");
});

test("[market-settings] a write waiting for the config lock holds the swap in the drain stage; it finishes before the switch", async (t) => {
  const h = harness(t);
  h.state.livePids.add(777);   // 行情扩展（别的进程）持有一把新鲜锁
  h.files.set(MARKET_LOCK, JSON.stringify({ pid: 777, token: "ext", createdAt: Date.now() }));
  h.state.mtimes[MARKET_LOCK] = Date.now();
  const wc = h.addWindow();
  marketSet(wc, "mkt-lock", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(noteReplies(wc, "mkt-lock").length, 0, "锁被别人持有：写在等");
  h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("market-settings").state, "DRAINING", "在途的写没走完：换代停在排水段");
  assert.equal(marketWatches(h)[0].closed, 1, "排水一开始就收监听面");
  assert.ok(fireTimers(h, 25) >= 1, "等锁的重试是操作定时器：排水期照常排上");
  h.files.delete(MARKET_LOCK);   // 持有者放锁
  for (let i = 0; i < 40 && h.group("market-settings").state === "DRAINING"; i++) { fireTimers(h, 25); await h.flush(2); }
  const after = await h.settleGroup("market-settings");
  assert.equal(after.generation, 2, "写走完即切换");
  assert.equal(parseReply(noteReplies(wc, "mkt-lock")[0]).ok, true, "等锁的写由旧代完成后才换代，回执一次");
  assert.equal(JSON.parse(h.files.get(MARKET_FILE)).market_enabled, true, "等锁的写照常落盘");
  assert.equal(h.files.has(MARKET_LOCK), false, "旧代走完 finally：只放自己那把锁，没有残留");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(marketWatches(h).filter((w) => !w.closed).length, 1, "新代重建监听面");
});

test("[market-settings] a candidate failing its health probe rolls back: the old generation resumes with its watcher rebuilt and a catch-up frame", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  marketGet(wc, "mkt-1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(marketFrames(wc).length, 0);
  const first = marketWatches(h)[0];
  const PROBE = 'typeof fs.readFileSync === "function" ? { ok: true }';
  assert.equal(MARKET.split(PROBE).length, 2, "夹具锚点：健康探针");
  h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET.replace(PROBE, 'typeof fs.readFileSync === "function" ? { ok: false, detail: "probe failed" }') });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("market-settings");
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(first.closed, 1, "排水时旧代收掉了监听面");
  const live = marketWatches(h).filter((w) => !w.closed);
  assert.equal(live.length, 1, "旧代 resume：监听面重建，没有多建");
  assert.equal(marketFrames(wc).length, 1, "resume 补推一帧：排水窗口里漏掉的文件事件由此补齐");
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], sha(MARKET), "回退不更新重启契约");
  live[0].fn("rename", "market-v4-status.json");
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 200), true, "回退后仍是旧代在工作（去抖 200ms）");
  marketSet(wc, "mkt-2", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "mkt-2")[0]).ok, true, "旧代照常服务");
});

test("[project-icons/market-settings] a missing domain file answers with the original failure shape and never breaks polling", async (t) => {
  const h = harness(t, { domains: { "domain-project-icons.cjs": null, "domain-market-settings.cjs": null } });
  assert.deepEqual([h.group("project-icons").state, h.group("market-settings").state], ["DISABLED", "DISABLED"]);
  assert.equal(marketWatches(h).length, 0, "域停用：不建监听");
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], undefined);
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], undefined);
  const wc = h.addWindow();
  iconRequest(wc, "ico-off");
  marketSet(wc, "mkt-off", { market_enabled: true });
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-off")[0]), { ok: false, error: "io_error", id: "ico-off" }, "图标：原处理器失败形状");
  assert.deepEqual(parseReply(noteReplies(wc, "mkt-off")[0]), { ok: false, error: "market settings action failed", id: "mkt-off" }, "行情：原分发处失败形状");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(h.files.has(ICONS_FILE) || h.files.has(MARKET_FILE), false, "不落盘");
  assert.equal(h.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- 常驻查询泵不在用时的降级形态 ---------- */
test("[stats-pump] dead-window pruning does not depend on the pump: a disabled or missing pump domain still sweeps on the kernel's own tick", async (t) => {
  const forms = [
    { noSupervisor: true },   // 旧 loader：没有监督核，各域停用
    { domains: { "domain-stats-pump.cjs": null } },   // 运行目录缺泵域文件：该域 DISABLED
    { domains: { "domain-stats-pump.cjs": "(((" } },   // 泵域文件损坏：装配失败、没有可用快照，该域 DISABLED
    {},   // 泵在用：由它在每轮查询前回调（原 maybeSpawn 中段的位置）
  ];
  for (const opts of forms) {
    const h = harness(t, opts);
    const maps = h.api.ipcState();
    const live = h.addWindow(), dead = h.addWindow();
    maps.activeSid.set(live.id, "sid_live"); maps.activeSid.set(dead.id, "sid_dead");
    maps.windowWorkspaces.set(live.id, [{ kind: "remote", identity: "ssh://live" }]); maps.windowWorkspaces.set(dead.id, [{ kind: "remote", identity: "ssh://dead" }]);
    maps.scopeBindings.set(dead.id, { "workspace-main": "ssh://dead" }); maps.remoteEvidence.set(dead.id, true); maps.remoteEvidence.set(live.id, false);
    dead.isDestroyed = () => true;   // destroyed 回调漏注册：只剩兜底扫描这一条路
    assert.equal(h.api.maybeSpawn(), undefined, "转发函数恒回 undefined（域内状态不经返回值外露）");
    assert.deepEqual([...maps.activeSid.keys()], [live.id], JSON.stringify(opts) + "：死窗口的会话映射被扫掉");
    assert.equal(maps.windowWorkspaces.has(dead.id), false);
    assert.deepEqual(maps.windowWorkspaces.get(live.id), [{ kind: "remote", identity: "ssh://live" }], "存活窗口的映射不动");
    assert.equal(maps.scopeBindings.has(dead.id), false);
    assert.equal(maps.remoteEvidence.has(dead.id), false);
    assert.equal(maps.remoteEvidence.get(live.id), false, "存活窗口的事实不动");
  }
});

/* ---------- stats-pump 域：常驻查询泵（会话库查询、补推基线、按修订下发缓存、db 目录监听） ---------- */
const PUMP = mainRuntime.readRuntimeModule("domain-stats-pump.cjs");
const PUMP_IDLE = "const RESIDENT_IDLE_MS = 120000;";
const PUMP_HEALTH = '? { ok: true } : { ok: false, detail: "stats pump wiring missing" };';
assert.equal(PUMP.split(PUMP_IDLE).length, 2, "夹具锚点：常驻空闲回收阈值");
assert.equal(PUMP.split(PUMP_HEALTH).length, 2, "夹具锚点：健康探针");
const PUMP2 = PUMP.replace(PUMP_IDLE, "const RESIDENT_IDLE_MS = 120001;");   // 业务改动：空闲回收阈值 +1ms（经状态接缝可观察）
const PUMP_SICK = PUMP.replace(PUMP_HEALTH, '? { ok: false, detail: "probe failed" } : { ok: false, detail: "stats pump wiring missing" };');
const PUMP_FILE = "domain-stats-pump.cjs";
const DB_FILE = path.join(FX, "home", ".zcode", "cli", "db", "db.sqlite");
const ASK = { sids: ["sid_a"], scopes: [] };
const STATS_HEAD = "window.__zusageUpdate && window.__zusageUpdate(";
const frames = (wc) => wc.statsPushes.filter((js) => js.startsWith(STATS_HEAD)).map((js) => JSON.parse(js.slice(STATS_HEAD.length, js.lastIndexOf(")"))));
const residents = (h) => h.spawned.filter((p) => p.args.includes("serve"));
const dbWatches = (h) => h.watches.filter((w) => w.dir === path.dirname(DB_FILE));
const pumpLine = (today) => Buffer.from(JSON.stringify({ recent: [{ sid: "sid_a" }], today: { requests: today },
  speed_history: { turns: ["t1"], source: "x", truncated: false }, speed_history_rev: "R1" }) + "\n");
const lastRequest = (p) => JSON.parse(p.lines[p.lines.length - 1]);
const owedDb = (h) => { const s = h.api.statsState(); return [s.pending.db, s.timers.db !== 0]; };   // [欠着 db 节流, 手里有句柄]
const listenersOf = (emitter) => emitter.eventNames().sort().map((n) => [n, emitter.listenerCount(n)]);
const fireTimer = (h, id) => { const x = h.timers.get(id); h.timers.delete(id); x.fn(); };   // 夹具的定时器不自己到点：按登记号触发
/* 让泵发起一帧：窗口报上会话需求，泵经页面求值拿到后向常驻进程写请求行。走渲染端切回可见用的 stats-wake
 * （越过「请求集未变」短路与限频）。上一帧实耗是夹具里的真实毫秒数，先归零越过慢帧冷却门。 */
async function pumpAsk(h, wc) {
  wc.wantSids = ASK.sids;
  h.api.statsSet({ lastQueryMs: 0 });
  assert.equal(h.api.requestStatsWake(), true);
  await h.flush();
}
const settlePump = async (h) => {   // 泵域排水时限 5 秒：等事务走到终态（最多 15 秒），再多让几拍收尾
  const deadline = Date.now() + 15000;
  while (TRANSIENT.includes(h.group("stats-pump").state) && Date.now() < deadline) await h.flush(1, 5);
  await h.flush(6);
  return h.group("stats-pump");
};

test("[stats-pump] an in-flight query drains before the swap and is answered once by the old generation; state hands over and the new generation serves the next frame in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0][PUMP_FILE], sha(PUMP), "启动销账带的是实际装配的泵域字节摘要");
  assert.equal(dbWatches(h).length, 1, "db 目录监听是代际资源：启动即建");
  const wc = h.addWindow();
  await pumpAsk(h, wc);
  const old = residents(h)[0];
  assert.deepEqual(lastRequest(old), ASK, "首帧：请求集不带 since");
  const instance = h.ev().runtimeInstanceId;
  const intervalsBefore = h.intervals.length, ipcBefore = listenersOf(h.ipcMain);
  h.deployGroup("stats-pump", { [PUMP_FILE]: PUMP2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("stats-pump").state, "DRAINING", "在途查询没回完：换代停在排水段，不打断");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", pumpLine(3));
  const after = await h.settleGroup("stats-pump");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3], "在途请求由旧代回执一次");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启、没有重建监督核");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  // 旧代全回收：常驻进程只 kill 一次，定时器 / 监听 / 子进程账本归零；新代重建监听面，没有多建
  assert.equal(old.killed, 1, "旧代常驻进程随代回收，只 kill 一次");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.deepEqual(dbWatches(h).map((w) => w.closed), [1, 0], "db 目录监听随代重建：旧的关一次，在用的恰为新代那一个");
  assert.equal(h.intervals.length, intervalsBefore, "内核常驻节拍不重复注册");
  assert.deepEqual(listenersOf(h.ipcMain), ipcBefore, "窗口事实的 IPC 监听归引导层：不随代际增减");
  assert.equal(h.api.hotModuleState().hashes[PUMP_FILE], sha(PUMP2), "重启契约只认在用代持有的字节");
  assert.equal(h.acks[h.acks.length - 1][PUMP_FILE], sha(PUMP2), "换代提交后销账带新代摘要");
  // 跨代交接：补推基线、去重键、按修订缓存、推送计数原样交给新代；业务行为随新文件变化
  const s = h.api.statsState();
  assert.deepEqual([s.pushCount, s.lastWants, s.residentIdleMs], [1, JSON.stringify(ASK), 120001], "换代后：业务行为真实变化（空闲阈值）");
  assert.deepEqual(JSON.parse(JSON.stringify(s.lastGoodPayload.today)), { requests: 3 }, "补推基线交接");   // 载荷生在 vm realm：JSON 往返归一再比
  assert.deepEqual(Object.keys(s.revCache.blocks), ["speed_history"], "按修订下发缓存交接");
  assert.equal(residents(h).length, 2, "新代 replay 重新预热常驻进程（旧代的已随代回收）");
  assert.deepEqual([s.pending.retry, s.draining, s.disposed], [true, false, false], "新代补拍一帧：旧代排水期欠下的对账由它顶上");
  // 新代服务下一帧：路由不改，缓存交接后首帧照旧带 since
  h.state.mtimes[DB_FILE] = 5;   // db 有新写入
  await pumpAsk(h, wc);
  const cur = residents(h)[1];
  assert.equal(h.spawned.length, 2, "帧走新代预热的常驻进程：不另起进程");
  assert.deepEqual(lastRequest(cur), { ...ASK, since: { speed_history: "R1" } }, "新代首帧带 since");
  cur.stdout.emit("data", pumpLine(4));
  await h.flush();
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3, 4]);
  // 新代的补拍到点：请求集与 db 戳都没变，照旧短路，不多起进程
  fireTimer(h, s.timers.retry);
  await h.flush();
  assert.deepEqual([h.api.statsState().pending.retry, h.spawned.length], [false, 2], "补拍按去重短路");
  assert.deepEqual(h.group("stats-pump").resources, { timeouts: 0, intervals: 0, watchers: 1, children: 1, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 },
    "有可见窗口的在用代只剩 db 监听 + 常驻进程，不再挂 120s 空闲回收定时器");
  // 旧代进程迟到的输出不推送；全量补推走新代的基线
  old.stdout.emit("data", pumpLine(99));
  old.emit("close", 0);
  await h.flush();
  assert.equal(h.api.pushLastGoodFull(wc), true);
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3, 4, 4], "旧代迟到的输出不推送；补推是新代的基线");
});

test("[stats-pump] a candidate failing its health probe rolls back: the old generation keeps its resident and re-arms the db throttle it owed when the drain began", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  await pumpAsk(h, wc);
  const old = residents(h)[0];
  old.stdout.emit("data", pumpLine(3));
  await h.flush();
  await pumpAsk(h, wc);                       // 第二帧在途
  assert.equal(h.api.statsState().busy, true);
  h.sandbox.onDbEvent("change", "db.sqlite");   // db 有新写入：节流 300ms 后对账
  assert.deepEqual(owedDb(h), [true, true]);
  h.deployGroup("stats-pump", { [PUMP_FILE]: PUMP_SICK });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("stats-pump").state, "DRAINING");
  assert.deepEqual(owedDb(h), [true, false], "排水开始：欠着的定时器收进欠账（清句柄、留到期时刻）");
  h.sandbox.scheduleRetry(1000);   // 排水期里旧代自己排的新工作（在途请求收尾时的远端补拉就是这条路）
  { const x = h.api.statsState(); assert.deepEqual([x.pending.retry, x.timers.retry], [true, 0], "排水中新排的只记账，不挂句柄"); }
  old.stdout.emit("data", pumpLine(4));
  /* 同一个同步段里：在途查询刚结算、排水承诺还没兑现——旧代已空闲但仍在排水，这时来一拍不得再开新查询 */
  h.api.maybeSpawn();
  { const x = h.api.statsState(); assert.deepEqual([x.pending.retry, x.timers.retry, x.collectingWants], [true, 0, false], "排水期不再开新查询：只记一笔欠账"); }
  const st = await h.settleGroup("stats-pump");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(old.killed, 0, "回退：旧代常驻进程不动");
  assert.equal(h.api.statsState().residentIdleMs, 120000, "仍是旧行为");
  assert.equal(h.api.hotModuleState().hashes[PUMP_FILE], sha(PUMP), "没通过验证就不更新重启契约");
  assert.equal(h.acks.length, 1, "回退不销账");
  assert.deepEqual(owedDb(h), [true, true], "恢复：欠账按剩余延时补排");
  assert.notEqual(h.api.statsState().timers.retry, 0, "排水中记下的补拉同样补排");
  h.state.mtimes[DB_FILE] = 5;
  fireTimer(h, h.api.statsState().timers.db);   // 补排的 db 节流到点：旧代的对账照常执行
  await h.flush();
  assert.deepEqual(owedDb(h), [false, false], "到点的节流已执行");
  assert.equal(h.api.statsState().pending.retry, true, "距上一帧不足限频间隔：对账记为补拉（旧代照常工作）");
  await pumpAsk(h, wc);                         // 渲染端切回可见：立即补一帧
  assert.equal(residents(h).length, 1, "仍是旧代的同一个常驻进程在服务");
  assert.deepEqual(lastRequest(old), { ...ASK, since: { speed_history: "R1" } });
  old.stdout.emit("data", pumpLine(6));
  await h.flush();
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3, 4, 6]);
});

test("[stats-pump/PUMP-10] hidden db work survives a hot swap and resumes once without another write", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  await pumpAsk(h, wc);
  residents(h)[0].stdout.emit("data", pumpLine(3));
  await h.flush();
  h.api.statsSet({ lastQueryMs: 0, lastDoneAt: 0 });
  h.state.hidden = true;
  h.setConfig(JSON.stringify({ hot_reload: true }));
  h.api.hotTickBody();
  h.sandbox.onDbEvent("change", "db.sqlite-wal");
  assert.equal(h.api.statsState().desktopDirty, true, "fixture anchor: hidden DB work is owed");
  fireTimer(h, h.api.statsState().timers.db);
  await h.flush();
  assert.equal(residents(h)[0].lines.length, 1);
  h.deployGroup("stats-pump", { [PUMP_FILE]: PUMP2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("stats-pump");
  assert.equal(after.generation, 2);
  assert.equal(h.api.statsState().pending.retry, false, "hidden replay preserves the debt without polling");
  h.state.hidden = false;
  h.api.hotTickBody();
  await h.flush();
  assert.ok(h.api.statsState().lastWants, "restoration consumes the pre-swap dirty reconciliation");
  assert.equal(h.api.statsState().desktopDirty, false);
  residents(h)[1].stdout.emit("data", pumpLine(4));
  await h.flush();
});

test("[stats-pump/PUMP-10] a due remote retry survives hidden cancellation and resumes after show", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  await pumpAsk(h, wc);
  const proc = residents(h)[0];
  proc.stdout.emit("data", pumpLine(3));
  await h.flush();
  h.api.statsSet({ lastHadRemote: true, lastQueryMs: 0, lastDoneAt: 0 });
  wc.wants = JSON.stringify({ s: ["sid_a"], w: {}, p: {} });
  h.api.statsState().pendingSids.set(JSON.stringify(["sid_a", ""]), Date.now() - 1);
  h.sandbox.scheduleRetry(1000);
  assert.equal(h.api.statsState().pending.retry, true);
  h.state.hidden = true;
  h.api.syncMainCadence();
  assert.equal(h.api.statsState().pending.retry, false);
  h.state.hidden = false;
  h.api.syncMainCadence();
  await h.flush();
  assert.equal(proc.lines.length, 2, "no DB write is needed to restore a remote retry");
  proc.stdout.emit("data", pumpLine(4));
  await h.flush();
});

test("[stats-pump] a query that outlives the drain deadline defers the swap without being killed: the old generation keeps serving and the swap lands on a later tick", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  await pumpAsk(h, wc);
  const slow = residents(h)[0];
  h.deployGroup("stats-pump", { [PUMP_FILE]: PUMP2 });
  h.api.mainRuntimeTick();
  const st = await settlePump(h);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 4900, true, "确实等到排水时限才放弃");
  assert.equal(slow.killed, 0, "在途查询不因换代被杀");
  assert.deepEqual(owedDb(h), [false, false], "推迟：旧代已恢复（排水中记的欠账不再挂着）");
  assert.equal(h.api.statsState().residentIdleMs, 120000, "仍是旧行为");
  assert.equal(h.api.hotModuleState().hashes[PUMP_FILE], sha(PUMP), "没切换就不更新重启契约");
  slow.stdout.emit("data", pumpLine(3));
  await h.flush();
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3], "旧代照常回执");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("stats-pump").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("stats-pump");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.equal(slow.killed, 1, "旧代常驻进程随代回收");
  assert.equal(residents(h).length, 2);
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[stats-pump] quit reclaims an in-flight one-shot query without announcing it and stops the resident exactly once", async (t) => {
  const q = harness(t);
  q.setConfig(JSON.stringify({ resident: false }));   // 一次性查询回退路径
  const wc = q.addWindow();
  await pumpAsk(q, wc);
  const one = q.spawned[0];
  /* 内核一律以模块方式、带 -B 启动：python -B -m zusage（脚本方式对主脚本从不用字节码缓存；-B 不让解释器自己写缓存）。
     前缀与工作目录都锁住：缺了 cwd，按模块名找不到内核；缺了 -B，会写出按时间戳校验的缓存。 */
  assert.deepEqual([...one.args], ["-B", "-m", "zusage", "json", JSON.stringify(ASK)], "一次性查询：请求行直接作为参数、无 shell");   // args 生在 vm realm：展开再比
  assert.equal(one.opts && one.opts.cwd, RT, "工作目录＝内核所在目录");
  assert.equal(q.api.statsState().busy, true);
  assert.equal([...q.timers.values()].some((x) => x.ms === 15000), true, "在途查询受看门狗监管");
  q.api.disposePluginOnQuit();
  assert.equal(one.killed, 1, "退出：在途一次性查询随代回收，只 kill 一次");
  assert.equal(q.api.statsState(), undefined, "退出后内核转发一律回 undefined");
  assert.equal([...q.timers.values()].some((x) => x.ms === 15000), false, "看门狗一并清除");
  one.emit("close", 0);
  await q.flush();
  assert.deepEqual(frames(wc), [], "被回收的查询不通告：没有统计帧，也没有 stats_error");
  assert.equal(q.group("stats-pump").state, "SHUTTING_DOWN");

  const r = harness(t);
  const relay = { tracked: [], untracked: [] };   // 资源中心的中继替身：常驻进程起即登记、收尾即注销
  r.sandbox.__zusageResmon = { track: (proc, meta) => relay.tracked.push([proc.pid, meta.id]), untrack: (pid) => relay.untracked.push(pid) };
  const wc2 = r.addWindow();
  await pumpAsk(r, wc2);
  const res = residents(r)[0];
  assert.deepEqual(relay.tracked, [[res.pid, "serve"]], "常驻进程起即登记进资源中心");
  res.stdout.emit("data", pumpLine(3));
  await r.flush();
  r.api.disposePluginOnQuit();
  assert.equal(res.killed, 1, "退出：常驻进程只 kill 一次");
  assert.deepEqual(relay.untracked, [res.pid], "经 stopResident 收尾：资源中心的登记同步注销（不只是被作用域兜底 kill）");
  assert.deepEqual(dbWatches(r).map((w) => w.closed), [1], "db 目录监听随代关闭");
  assert.equal([...r.timers.values()].some((x) => x.ms === 120000), false, "空闲回收定时器随代清除");
  res.emit("close", 0);
  await r.flush();
  assert.deepEqual(frames(wc2).map((f) => f.today.requests), [3], "退出路径不起任何通告");
  assert.equal(r.spawned.length, 1, "退出后不排重启");
  assert.equal(r.group("stats-pump").resources, null, "代已释放：证据里不再挂账本（归零在换代路径的 oldResources 上验）");
});

test("[stats-pump] a domain missing or broken in the runtime directory is disabled without touching the rest; a fixed deployment brings the pump up in the same process", async (t) => {
  const d = harness(t, { domains: { [PUMP_FILE]: null } });
  assert.equal(d.group("stats-pump").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[PUMP_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  assert.equal(d.api.statsState(), undefined);
  assert.equal(dbWatches(d).length, 0, "域停用：不监听 db 目录");
  const wc = d.addWindow();
  wc.wantSids = ASK.sids;
  d.api.maybeSpawn();
  d.api.handlePayload({ recent: [], today: { requests: 9 } });
  d.api.onDbEvent("change", "db.sqlite");
  await d.flush();
  assert.equal(d.spawned.length, 0, "不起进程");
  assert.deepEqual(frames(wc), [], "不推统计帧");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = harness(t, { domains: { [PUMP_FILE]: PUMP + "\n((" } });
  assert.equal(b.group("stats-pump").state, "DISABLED");
  assert.match(b.group("stats-pump").reason, /未通过静态守卫/);
  assert.equal(b.api.statsState(), undefined, "装配失败的泵同样停用：内核转发不抛");
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("stats-pump", { [PUMP_FILE]: PUMP });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("stats-pump");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  assert.equal(dbWatches(d).length, 1, "域上线即建监听");
  await pumpAsk(d, wc);
  assert.equal(residents(d).length, 1);
  residents(d)[0].stdout.emit("data", pumpLine(3));
  await d.flush();
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [3], "补上域文件后泵在原进程里开始服务");
  assert.equal(d.acks[d.acks.length - 1][PUMP_FILE], sha(PUMP), "上线提交后销账带域字节摘要");
});

/* ---------- resmon 域：资源中心诊断（日志 / 报告 / lagfix 检测 / Windows 探针；请求经内核稳定路由，排水超时推迟） ---------- */
const RM = mainRuntime.readRuntimeModule("domain-resmon.cjs");
const RM_BUDGETS = "const RESMON_LOG_BUDGETS = [20, 50, 100, 200];";
assert.equal(RM.split(RM_BUDGETS).length, 2, "夹具锚点：日志预算白名单");
const RM2 = RM.replace(RM_BUDGETS, "const RESMON_LOG_BUDGETS = [20, 50, 100];");   // 业务改动：预算档 200 不再合法（经回执可观察）
const RM_NAME_RE = "const m = /^resmon-(\\d{8})\\.jsonl(\\.\\d+)?$/.exec(name);";
assert.equal(RM.split(RM_NAME_RE).length, 2, "夹具锚点：日志文件名白名单");
const RM_BAD_NAMES = RM.replace(RM_NAME_RE, "const m = /^never-(\\d{8})\\.jsonl(\\.\\d+)?$/.exec(name);");   // 坏候选：白名单解析器认不得合法文件名（清理与状态统计都会失明）
const RM_FILE = "domain-resmon.cjs";
const rmRequest = (wc, requestId, req) => wc.requests.push(Object.assign({ requestId }, req));
const rmReply = (wc, id) => parseReply(noteReplies(wc, id)[0]);
const rmLogFiles = (h) => [...h.files.keys()].filter((k) => k.startsWith(RESMON_LOG_DIR + path.sep));
const firePowershell = (h, i, err, stdout) => { const x = h.state.powershell[i]; x.cb(err, stdout || "", ""); x.child.emit("close", 0); };   // 回调 + 进程退出（作用域据此出册）
const RM_BUSY = Object.assign({}, IDLE, { children: 1, operations: 1 });

test("[resmon] renderer requests reach the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process and the log configuration carries over", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0][RM_FILE], sha(RM), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  rmRequest(wc, "rm-1", { action: "resmon-log-config", enabled: true, budgetMB: 200, retentionDays: 14 });
  rmRequest(wc, "rm-2", { action: "resmon-log-append", lines: ["step done", "visit https://example.com", "path /Users/alice/x"] });
  rmRequest(wc, "rm-3", { action: "resmon-log-status" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-1"), { ok: true, log: { enabled: true, bytes: 0, files: 0, dropped: 0, budgetMB: 200, retentionDays: 14 }, id: "rm-1" });
  assert.deepEqual(rmReply(wc, "rm-2"), { ok: true, written: 2, dropped: 1, id: "rm-2" }, "带 URL 的整行丢弃，其余两行落盘");
  const body = "step done\npath <path>\n";
  assert.equal(rmLogFiles(h).length, 1, "只写运行目录 resmon-log/ 下唯一的白名单文件");
  assert.equal(h.files.get(rmLogFiles(h)[0]), body, "绝对路径落盘前替换成占位符（内核的 resmonScrubPaths 经依赖交给域，两边同一份实现）");
  assert.deepEqual(rmReply(wc, "rm-3"), { ok: true, enabled: true, bytes: Buffer.byteLength(body), files: 1, dropped: 1, budgetMB: 200, retentionDays: 14, id: "rm-3" });
  assert.deepEqual(h.group("resmon").resources, IDLE, "同步请求：不留定时器、子进程与监听");

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("resmon", { [RM_FILE]: RM2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("resmon");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes[RM_FILE], sha(RM2), "重启契约只认在用代持有的字节");
  rmRequest(wc, "rm-4", { action: "resmon-log-status" });
  rmRequest(wc, "rm-5", { action: "resmon-log-config", enabled: true, budgetMB: 200, retentionDays: 14 });
  rmRequest(wc, "rm-6", { action: "resmon-log-config", enabled: true, budgetMB: 50, retentionDays: 14 });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-4"), { ok: true, enabled: true, bytes: Buffer.byteLength(body), files: 1, dropped: 1, budgetMB: 200, retentionDays: 14, id: "rm-4" },
    "日志配置随代交接：换代不把用户开的诊断日志关掉，也不清计数");
  assert.deepEqual(rmReply(wc, "rm-5"), { ok: false, error: "invalid resmon log config", id: "rm-5" }, "预算档 200 在新代不合法：业务行为真实变化");
  assert.deepEqual(rmReply(wc, "rm-6"), { ok: true, log: { enabled: true, bytes: Buffer.byteLength(body), files: 1, dropped: 1, budgetMB: 50, retentionDays: 14 }, id: "rm-6" });
  assert.equal(h.acks[h.acks.length - 1][RM_FILE], sha(RM2), "换代提交后销账带新代摘要");
});

test("[resmon] an in-flight probe holds the swap; past the drain deadline the swap is deferred without killing the probe and lands once it returns", async (t) => {
  const h = harness(t);
  h.state.platform = "win32"; h.state.hwnd = 305419896;
  const wc = h.addWindow();
  rmRequest(wc, "rm-probe", { action: "resmon-probe", timeoutMs: 100 });
  const polling = h.api.pollPluginRequests();   // 路由在等探针回执，不 await
  await h.flush();
  assert.equal(h.state.powershell.length, 1, "探针 = 一个 powershell 子进程");
  assert.match(h.state.powershell[0].args.join(" "), /SendMessageTimeout\(\[IntPtr\]305419896,0,/, "句柄取自发起窗口的原生句柄");
  assert.deepEqual(h.group("resmon").resources, RM_BUSY, "探针子进程经作用域跟踪，路由调用记为在途操作");
  h.deployGroup("resmon", { [RM_FILE]: RM2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("resmon").state, "DRAINING", "探针没回完：换代停在排水段");
  assert.equal(h.state.powershell[0].child.killed, 0, "排水不杀探针");
  const st = await h.settleGroup("resmon");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 2900, true, "确实等到排水时限才放弃");
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(h.api.hotModuleState().hashes[RM_FILE], sha(RM), "没切换就不更新重启契约");
  firePowershell(h, 0, null, "1,2,3,4,5,6,7,8,9,10,11,12");
  await polling;
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-probe"), { ok: true, p50Ms: 6, maxMs: 12, samples: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], id: "rm-probe" }, "在途请求由旧代回执一次");
  assert.equal(noteReplies(wc, "rm-probe").length, 1);
  assert.equal(h.state.powershell[0].child.killed, 0, "正常回完的探针不被回收");
  assert.deepEqual(h.group("resmon").resources, IDLE, "探针退出、请求回执后账本归零");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("resmon").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("resmon");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[resmon] quit reclaims an in-flight probe exactly once and settles it as cancelled", async (t) => {
  const h = harness(t);
  h.state.platform = "win32"; h.state.hwnd = 7;
  const wc = h.addWindow();
  rmRequest(wc, "rm-q", { action: "resmon-probe", timeoutMs: 50 });
  const polling = h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.state.powershell.length, 1);
  h.api.disposePluginOnQuit();
  await polling;
  await h.flush();
  assert.equal(h.state.powershell[0].child.killed, 1, "在途探针被 kill 一次：域自己收尾后出册，作用域不再重复");
  assert.deepEqual(rmReply(wc, "rm-q"), { ok: false, error: "cancelled", id: "rm-q" }, "在途请求按取消结算，只回一次");
  assert.equal(h.group("resmon").state, "SHUTTING_DOWN");
});

test("[resmon] a cancelled probe is settled once and leaves the generation's ledger: the swap that follows neither waits nor kills it again", async (t) => {
  const h = harness(t);
  h.state.platform = "win32"; h.state.hwnd = 7;
  const wc = h.addWindow();
  rmRequest(wc, "rm-c1", { action: "resmon-probe", timeoutMs: 100 });
  await h.api.pollPluginRequests();   // 路由只分发不等待：轮询立刻返回，取消请求可以在下一拍进来
  await h.flush();
  assert.deepEqual(h.group("resmon").resources, RM_BUSY);
  rmRequest(wc, "rm-c2", { action: "resmon-probe-cancel" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-c1"), { ok: false, error: "cancelled", id: "rm-c1" }, "被取消的探针：只回执一次");
  assert.deepEqual(rmReply(wc, "rm-c2"), { ok: true, cancelled: true, id: "rm-c2" });
  assert.equal(h.state.powershell[0].child.killed, 1, "取消：探针被 kill 一次");
  assert.deepEqual(h.group("resmon").resources, IDLE, "域自己收尾的子进程随即出册：账本归零，不等进程真的退出");
  h.deployGroup("resmon", { [RM_FILE]: RM2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("resmon");
  assert.equal(after.generation, 2);
  assert.equal(after.lastOutcome.durationMs < 2900, true, "没有在途工作：换代不等排水时限");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.state.powershell[0].child.killed, 1, "旧代释放时不重复 kill 已出册的探针");
  h.state.powershell[0].cb(null, "1,2,3", "");   // 被杀的子进程此刻才回调
  await h.flush();
  assert.equal(noteReplies(wc, "rm-c1").length, 1, "迟到回调不二次结算");
});

test("[resmon] a missing or broken domain file answers with the unavailable shape without touching the rest; a fixed deployment brings it up in the same process", async (t) => {
  const d = harness(t, { domains: { [RM_FILE]: null } });
  assert.equal(d.group("resmon").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[RM_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  rmRequest(wc, "rm-off", { action: "resmon-log-status" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "rm-off"), { ok: false, error: "resmon unavailable", id: "rm-off" });
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = harness(t, { domains: { [RM_FILE]: RM + "\n((" } });
  assert.equal(b.group("resmon").state, "DISABLED");
  assert.match(b.group("resmon").reason, /未通过静态守卫/);
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("resmon", { [RM_FILE]: RM });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("resmon");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  rmRequest(wc, "rm-on", { action: "resmon-log-status" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.equal(rmReply(wc, "rm-on").ok, true, "补上域文件后资源中心诊断在原进程里开始服务");
  assert.equal(d.acks[d.acks.length - 1][RM_FILE], sha(RM), "上线提交后销账带域字节摘要");
});

test("[resmon] a candidate whose log name whitelist is broken fails the health probe and rolls back: the old generation keeps serving with its configuration intact", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  rmRequest(wc, "rm-h1", { action: "resmon-log-config", enabled: true, budgetMB: 50, retentionDays: 7 });
  await h.api.pollPluginRequests();
  await h.flush();
  h.deployGroup("resmon", { [RM_FILE]: RM_BAD_NAMES });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("resmon");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.lastOutcome.state, "ROLLED_BACK");
  assert.equal(after.lastOutcome.restoredBy, "resume");
  assert.equal(after.generation, 1, "没切换：坏候选没上线");
  assert.equal(h.api.hotModuleState().hashes[RM_FILE], sha(RM), "回退不更新重启契约");
  assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "resmon.json")), false, "清单已消费");
  rmRequest(wc, "rm-h2", { action: "resmon-log-status" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-h2"), { ok: true, enabled: true, bytes: 0, files: 0, dropped: 0, budgetMB: 50, retentionDays: 7, id: "rm-h2" }, "旧代继续服务，配置原样");
  assert.equal(h.acks.length, 1, "回退不销账：仍只有启动那一次");
});

test("[resmon] when the kernel's path scrubber stops scrubbing, the domain refuses to come up instead of writing unsanitised logs", async (t) => {
  const SCRUB = "function resmonScrubPaths(line) {";
  assert.equal(source.split(SCRUB).length, 2, "夹具锚点：内核的路径脱敏函数");
  const h = harness(t, { kernelPatch: [SCRUB, SCRUB + " return String(line);"] });
  assert.equal(h.group("resmon").state, "DISABLED");
  assert.match(h.group("resmon").reason, /健康检查未通过：path scrubbing out of order/);
  assert.equal(h.group("git").state, "ACTIVE", "其它域照常");
  const wc = h.addWindow();
  rmRequest(wc, "rm-x", { action: "resmon-log-config", enabled: true, budgetMB: 50, retentionDays: 14 });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "rm-x"), { ok: false, error: "resmon unavailable", id: "rm-x" }, "宁可不可用：脱敏器坏了的时候不接日志配置");
  assert.equal(rmLogFiles(h).length, 0);
});

test("[resmon] the kernel route keeps the trust gate and hands fastfetch actions to the kernel handler even when the domain is disabled", async (t) => {
  const d = harness(t, { domains: { [RM_FILE]: null } });
  const outside = d.addWindow(); outside.getURL = () => "https://example.invalid/";
  const gone = d.addWindow(); gone.isDestroyed = () => true;
  const wc = d.addWindow();
  await d.api.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "f1" }, outside);
  await d.api.handleResmonRequest({ action: "resmon-log-status", requestId: "f2" }, gone);
  await d.flush();
  assert.equal(noteReplies(outside, "f1").length, 0, "外部页面：不回执");
  assert.equal(noteReplies(gone, "f2").length, 0, "已销毁窗口：不回执");
  await d.api.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "f3" }, wc);
  await d.flush();
  assert.deepEqual(rmReply(wc, "f3"), { ok: false, errorCode: "dependency-unavailable", id: "f3" }, "Fastfetch 动作照旧同步进内核处理器（域停用不牵连），不是 resmon unavailable");
});

test("every domain file the kernel assembles is part of the loader's restart contract, and the contract names no stranger", (t) => {
  const m = /^const LOADER_TRACKED = (\[[^\n]*\]);$/m.exec(source);
  const tracked = JSON.parse(m[1]);
  const assembled = Object.values(harness(t).ev().groups).flatMap((g) => g.files.map((f) => f.name)).sort();
  const inContract = tracked.filter((n) => /^domain-/.test(n)).sort();
  assert.deepEqual(assembled.length > 0, true, "夹具锚点：内核装配了业务域");
  assert.deepEqual([...assembled].filter((n) => !tracked.includes(n)), [], "装配的域文件没进重启契约：启动销账不带它的摘要，换掉它的部署会被误判成无需重启");
  assert.deepEqual(inContract.filter((n) => !assembled.includes(n)), [], "重启契约里的域文件内核已不再装配：契约里的死名字会让重启标记永远销不掉");
});

/* ---------- enhance 域：模型拉取分发与增强提示词（请求经内核稳定路由；在途工作拖住排水；增强历史随代交接） ---------- */
const ENH = mainRuntime.readRuntimeModule("domain-enhance.cjs");
const ENH_TEXT_OK = 'function enhanceRequestTextOk(v) {\n  return typeof v === "string" && v.trim().length > 0 && v.length <= 20000;';
assert.equal(ENH.split(ENH_TEXT_OK).length, 2, "夹具锚点：草稿长度上限");
const ENH2 = ENH.replace(ENH_TEXT_OK, 'function enhanceRequestTextOk(v) {\n  return typeof v === "string" && v.trim().length > 0 && v.length <= 5;');   // 业务改动：草稿上限 20000 → 5（经回执可观察）
const ENH_RISK = '    return u.protocol === "http:" || h === "localhost"';
const ENH_URL = "!!u.hostname && !u.username && !u.password";
assert.equal(ENH.split(ENH_RISK).length, 2, "夹具锚点：风险目标判定");
assert.equal(ENH.split(ENH_URL).length, 2, "夹具锚点：URL 白名单");
const ENH_NO_HTTP = ENH.replace(ENH_RISK, '    return h === "localhost"');   // 坏候选：HTTP 目标不再算风险（原生确认框会被跳过）
const ENH_CRED_URL = ENH.replace(ENH_URL, "!!u.hostname && !u.password");   // 坏候选：带用户名密码的地址也放行
const ENH_FILE = "domain-enhance.cjs";
const PROVIDER_FILE = path.join(RT, "enhance-provider.json");
const enhRequest = rmRequest;
const makePuller = (pending) => ({   // 模型拉取器替身：改写缺省挂住（由用例放行），其余入口给最小可用形状
  enhanceProviderVersion: 1, contextCapability: 1,
  listProviders: () => ({ ok: true, providers: [] }), listEnhanceHosts: () => [], resolveEnhanceHost: () => null,
  fetchModels: () => { throw new Error("synthetic synchronous failure"); }, probeModel: () => Promise.reject(new Error("synthetic network failure")),
  enhanceContextRoutes: () => ({ ok: true, account: "plan:p1", protocol: "anthropic-messages", routes: [{ base: "https://api.example.invalid", url: "https://api.example.invalid/v1/messages", route: "primary" }], capacityTokens: 100000 }),
  enhanceText: (providerId, model, text, o) => new Promise((resolve) => { pending.push({ providerId, model, text, signal: o.signal, resolve }); }),
});
const PULLER_MODULE = { enhanceContextCheck: () => ({ ok: true, budget: { limitTokens: 1000, historyTokens: 10 } }), enhanceContextFixedTokens: () => 321 };
const enhHarness = (t, extra = {}) => {   // 带拉取器替身的夹具：pending 里是挂住的改写请求
  const pending = [];
  const h = harness(t, Object.assign({ modelPuller: makePuller(pending), pullerModule: PULLER_MODULE }, extra));
  return Object.assign(h, { pending });
};
const wireEvents = (wc) => {   // 给宿主窗口替身装上事件面：在途请求在它上面挂 destroyed 监听
  const em = new EventEmitter();
  wc.once = em.once.bind(em); wc.removeListener = em.removeListener.bind(em);
  return em;
};

test("[enhance] renderer requests reach the domain through the unchanged kernel routes; a deployed swap changes behaviour in the same process and the in-memory history carries over", async (t) => {
  const h = enhHarness(t);
  assert.equal(h.group("enhance").state, "ACTIVE");
  assert.equal(h.acks[0][ENH_FILE], sha(ENH), "启动销账带的是实际装配的域字节摘要");
  h.files.set(PROVIDER_FILE, JSON.stringify({ version: 1, revision: 2, mode: "default", saveHistory: false }));   // 历史只留内存：换代后还在的记录只可能来自交接
  const wc = h.addWindow();
  enhRequest(wc, "eh-1", { action: "enhance-history-add", record: { id: "h-1", source: "chat", originalText: "o", enhancedText: "e" } });
  enhRequest(wc, "eh-2", { action: "enhance-history-list" });
  enhRequest(wc, "eh-3", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft text" });
  enhRequest(wc, "eh-3b", { action: "model-pull-probe", providerId: "p1", model: "m1" });
  enhRequest(wc, "eh-3c", { action: "model-pull-fetch", providerId: "p1" });
  await h.api.pollPluginRequests();
  await h.flush();
  const added = rmReply(wc, "eh-1");
  assert.deepEqual([added.ok, added.record.id, added.record.source, typeof added.record.createdAt], [true, "h-1", "chat", "string"]);
  assert.deepEqual([rmReply(wc, "eh-2").total, rmReply(wc, "eh-2").saveHistory, rmReply(wc, "eh-2").records[0].id], [1, false, "h-1"]);
  assert.equal(h.files.has(path.join(RT, "enhance-history.json")), false, "saveHistory 关闭：不落盘");
  assert.deepEqual([h.pending.length, h.pending[0].providerId, h.pending[0].model, h.pending[0].text], [1, "p1", "m1", "draft text"], "改写请求到达拉取器；路由只分发不等待");
  assert.equal(h.pending[0].signal.aborted, false);
  assert.deepEqual(rmReply(wc, "eh-3b"), { ok: false, kind: "network", error: "probe failed", id: "eh-3b" }, "探测被拒：按原有的失败形状回执一次");
  assert.deepEqual(rmReply(wc, "eh-3c"), { ok: false, error: "model puller unavailable; fully restart ZCode to load it", id: "eh-3c" }, "域内同步抛错：稳定路由按不可用形状回执，异常不出路由");
  h.pending[0].resolve({ ok: true, text: "enhanced" });
  await h.flush();
  assert.deepEqual(rmReply(wc, "eh-3"), { ok: true, text: "enhanced", id: "eh-3" }, "在途改写回执一次");
  assert.deepEqual(h.group("enhance").resources, IDLE, "同步请求与已结算的改写：不留定时器、子进程与监听");

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("enhance", { [ENH_FILE]: ENH2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("enhance");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes[ENH_FILE], sha(ENH2), "重启契约只认在用代持有的字节");
  enhRequest(wc, "eh-4", { action: "enhance-history-list" });
  enhRequest(wc, "eh-5", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft text" });
  enhRequest(wc, "eh-6", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "ok" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual([rmReply(wc, "eh-4").total, rmReply(wc, "eh-4").saveHistory], [1, false], "只留内存的增强历史随代交接：换代不是重启");
  assert.deepEqual(rmReply(wc, "eh-5"), { ok: false, kind: "invalid_input", error: "draft length out of range", id: "eh-5" }, "草稿上限 5 在新代生效：业务行为真实变化");
  assert.equal(h.pending.length, 2, "短草稿照常进拉取器");
  h.pending[1].resolve({ ok: true, text: "enhanced" });
  await h.flush();
  assert.deepEqual(rmReply(wc, "eh-6"), { ok: true, text: "enhanced", id: "eh-6" });
  assert.equal(h.acks[h.acks.length - 1][ENH_FILE], sha(ENH2), "换代提交后销账带新代摘要");
});

test("[enhance] an in-flight rewrite holds the swap; past the drain deadline the swap is deferred without aborting it and lands once it returns", async (t) => {
  const h = enhHarness(t);
  const wc = h.addWindow();
  enhRequest(wc, "eh-slow", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.pending.length, 1);
  h.deployGroup("enhance", { [ENH_FILE]: ENH2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("enhance").state, "DRAINING", "改写没回完：换代停在排水段（发完即返回的在途工作登记在域的结算表里）");
  const st = await h.settleGroup("enhance");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 4900, true, "确实等到排水时限才放弃");
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(h.pending[0].signal.aborted, false, "排水与推迟都不中止在途改写");
  assert.equal(h.api.hotModuleState().hashes[ENH_FILE], sha(ENH), "没切换就不更新重启契约");
  h.pending[0].resolve({ ok: true, text: "enhanced" });
  await h.flush();
  assert.deepEqual(rmReply(wc, "eh-slow"), { ok: true, text: "enhanced", id: "eh-slow" }, "在途改写由旧代回执一次");
  assert.equal(noteReplies(wc, "eh-slow").length, 1);
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("enhance").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("enhance");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[enhance] a provider save in progress holds the swap as a tracked child; it is neither killed nor interrupted and reports once", async (t) => {
  const h = enhHarness(t);
  const wc = h.addWindow();
  const changes = { baseUrl: "https://relay.example.invalid/v1", protocol: "openai-chat-completions", apiKey: "synthetic-key", model: "m1" };
  enhRequest(wc, "eh-save", { action: "enhance-provider-save", revision: 0, changes });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.state.saves.length, 1, "保存 = 一个 runtime_lock --update-enhance-provider 子进程");
  assert.deepEqual(JSON.parse(h.state.saves[0].child.lines[0]), { revision: 0, changes }, "入参经 stdin 交给 python 事务");
  assert.deepEqual(h.group("enhance").resources, Object.assign({}, IDLE, { children: 1, operations: 1 }), "子进程经作用域跟踪；覆盖整个保存事务的 Promise 交给路由，记为在途操作");
  h.deployGroup("enhance", { [ENH_FILE]: ENH2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("enhance").state, "DRAINING", "保存没回完：换代停在排水段");
  const st = await h.settleGroup("enhance");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(h.state.saves[0].child.killed, 0, "排水超时只推迟换代：写盘事务不被回收");
  assert.equal(noteReplies(wc, "eh-save").length, 0, "事务没结束不回执");
  h.state.saves[0].cb(null, "", "");
  h.state.saves[0].child.emit("close", 0);
  await h.flush();
  const reply = rmReply(wc, "eh-save");
  assert.deepEqual([reply.ok, reply.provider.saveHistory, reply.provider.available], [true, true, true], "保存事务回执一次，带新的供应商视图");
  assert.equal(noteReplies(wc, "eh-save").length, 1);
  assert.deepEqual(h.group("enhance").resources, IDLE, "子进程退出、事务回执后账本归零");
  h.api.mainRuntimeTick();
  await h.flush();
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("enhance");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
});

test("[enhance] cancel reaches the in-use generation at once, even mid-drain; quit aborts what is still in flight and removes the window listeners", async (t) => {
  const h = enhHarness(t);
  const wc = h.addWindow();
  const em = wireEvents(wc);
  enhRequest(wc, "eh-a", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft" });
  enhRequest(wc, "eh-b", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.pending.length, 2);
  assert.equal(em.listenerCount("destroyed"), 2, "每个在途请求在自己的窗口上挂一个 destroyed 监听");
  const first = h.pending[0];
  first.signal.addEventListener("abort", () => first.resolve({ ok: false, kind: "cancelled", error: "cancelled" }));   // 真实 puller：中止后以 cancelled 收口
  h.deployGroup("enhance", { [ENH_FILE]: ENH2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("enhance").state, "DRAINING", "两个改写在途：换代停在排水段");
  enhRequest(wc, "eh-c", { action: "prompt-enhance-cancel", requestId: "eh-a" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(first.signal.aborted, true, "排水期的取消立即到达在用代：清理类路由不等换代事务");
  assert.equal(em.listenerCount("destroyed"), 1, "取消的请求摘掉自己的监听");
  assert.deepEqual(noteReplies(wc, "eh-a"), [], "已取消的请求不再回执");
  assert.equal(h.group("enhance").state, "DRAINING", "另一个改写仍在途");
  h.api.disposePluginOnQuit();
  await h.flush();
  assert.equal(h.pending[1].signal.aborted, true, "退出：在途改写被中止");
  assert.equal(em.listenerCount("destroyed"), 0, "退出：窗口上的监听全部摘掉");
  assert.equal(h.group("enhance").state, "SHUTTING_DOWN");
});

test("[enhance] a context policy write goes through the kernel's config transaction, invalidates the kernel's config cache even when the file mtime does not move, and shows in the reply and the next state frame", async (t) => {
  const h = enhHarness(t, { frozenConfigMtime: true });   // mtime 判变失效：新策略能不能立即生效只靠域写后显式失效内核的配置缓存
  const wc = h.addWindow();
  enhRequest(wc, "cx-1", { action: "enhance-context-save", policy: { enabled: true, turns: 5 } });
  await h.api.pollPluginRequests();
  await h.flush();
  const reply = rmReply(wc, "cx-1");
  assert.equal(reply.ok, true);
  assert.deepEqual([reply.context.enabled, reply.context.turns, reply.context.readable], [true, 5, true], "写后立即按新策略回执：内核的配置缓存已失效、重读");
  assert.match(reply.context.revision, /^[0-9a-f]{16}$/);
  assert.deepEqual(JSON.parse(h.state.config).enhance_context, { enabled: true, turns: 5, maxChars: 12000, allowFallback: false, grants: {} }, "经 plugin-updater 的 updateConfig 整键替换");
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.deepEqual([frame.enhanceContext.enabled, frame.enhanceContext.turns, frame.enhanceContext.capability], [true, 5, 1], "状态帧的同步视图取自域的在用代");
  assert.deepEqual([frame.enhanceProvider.unreadable, frame.enhanceProvider.available], [false, true]);
});

test("[enhance] a missing domain answers every action with its original unavailable shape, state frames show the unavailable views, polling keeps working, and a fixed deployment brings it up", async (t) => {
  const d = harness(t, { domains: { [ENH_FILE]: null }, modelPuller: makePuller([]), pullerModule: PULLER_MODULE });
  assert.equal(d.group("enhance").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[ENH_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  enhRequest(wc, "u-1", { action: "model-pull-list" });
  enhRequest(wc, "u-2", { action: "prompt-enhance", providerId: "p1", modelId: "m1", text: "draft" });
  enhRequest(wc, "u-3", { action: "enhance-history-list" });
  enhRequest(wc, "u-4", { action: "enhance-provider-list" });
  enhRequest(wc, "u-5", { action: "enhance-context-targets", providerId: "p1" });
  enhRequest(wc, "u-6", { action: "enhance", enabled: false });
  enhRequest(wc, "u-7", { action: "suggest", enabled: false });
  enhRequest(wc, "u-8", { action: "prompt-enhance-cancel", requestId: "u-2" });
  enhRequest(wc, "u-9", { action: "rate-line", enabled: false });   // 与域无关的开关：照样生效并广播状态帧
  await d.api.pollPluginRequests();
  await d.api.pollPluginRequests();   // 一批最多取 8 条：第 9 条下一拍取走
  await d.flush();
  assert.deepEqual(rmReply(wc, "u-1"), { ok: false, error: "model puller unavailable; fully restart ZCode to load it", id: "u-1" });
  assert.deepEqual(rmReply(wc, "u-2"), { ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it", id: "u-2" });
  assert.deepEqual(rmReply(wc, "u-3"), { ok: false, error: "enhance history unavailable", id: "u-3" });
  assert.deepEqual(rmReply(wc, "u-4"), { ok: false, error: "restart required", id: "u-4" });
  assert.deepEqual(rmReply(wc, "u-5"), { ok: false, error: "restart required", id: "u-5" });
  assert.deepEqual(rmReply(wc, "u-6"), { ok: false, error: "enhance settings unavailable", id: "u-6" });
  assert.deepEqual(rmReply(wc, "u-7"), { ok: false, error: "suggest settings unavailable", id: "u-7" });
  assert.equal(noteReplies(wc, "u-8").length, 0, "取消不回执");
  assert.equal(parseReply(noteReplies(wc, "u-9")[0]).ok, true, "轮询不中断：后续请求照常回执");
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.deepEqual([frame.enhanceProvider.unreadable, frame.enhanceProvider.available], [true, false], "状态帧：供应商设置按「读不到」");
  assert.deepEqual([frame.enhanceContext.readable, frame.enhanceContext.enabled, frame.enhanceContext.capability], [false, false, 0], "状态帧：上下文策略不可读且不开启");
  assert.equal(JSON.parse(d.state.config).answer_rate_line, false, "别的开关不受牵动");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = harness(t, { domains: { [ENH_FILE]: ENH + "\n((" }, modelPuller: makePuller([]), pullerModule: PULLER_MODULE });
  assert.equal(b.group("enhance").state, "DISABLED");
  assert.match(b.group("enhance").reason, /未通过静态守卫/);
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("enhance", { [ENH_FILE]: ENH });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("enhance");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  enhRequest(wc, "u-10", { action: "enhance-history-list" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "u-10"), { ok: true, records: [], total: 0, saveHistory: true, id: "u-10" }, "补上域文件后增强历史在原进程里开始服务");
  assert.equal(d.acks[d.acks.length - 1][ENH_FILE], sha(ENH), "上线提交后销账带域字节摘要");
});

test("[enhance] candidates that stop treating HTTP targets or credentialed URLs as risky fail the health probe and roll back; at boot the domain refuses to come up", async (t) => {
  const h = enhHarness(t);
  const wc = h.addWindow();
  enhRequest(wc, "hh-1", { action: "enhance-history-add", record: { id: "h-1", source: "chat", originalText: "o", enhancedText: "e" } });
  await h.api.pollPluginRequests();
  await h.flush();
  for (const [name, bad] of [["HTTP 目标", ENH_NO_HTTP], ["带凭据的地址", ENH_CRED_URL]]) {
    h.deployGroup("enhance", { [ENH_FILE]: bad });
    h.api.mainRuntimeTick();
    const after = await h.settleGroup("enhance");
    assert.equal(after.lastOutcome.state, "ROLLED_BACK", name);
    assert.equal(after.lastOutcome.restoredBy, "resume");
    assert.equal(after.generation, 1, "坏候选没上线：" + name);
    assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "enhance.json")), false, "清单已消费");
  }
  assert.equal(h.api.hotModuleState().hashes[ENH_FILE], sha(ENH), "回退不更新重启契约");
  enhRequest(wc, "hh-2", { action: "enhance-history-list" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(rmReply(wc, "hh-2").total, 1, "旧代继续服务，历史原样");
  assert.equal(h.acks.length, 1, "回退不销账：仍只有启动那一次");
  const b = harness(t, { domains: { [ENH_FILE]: ENH_NO_HTTP }, modelPuller: makePuller([]), pullerModule: PULLER_MODULE });
  assert.equal(b.group("enhance").state, "DISABLED");
  assert.match(b.group("enhance").reason, /健康检查未通过：target risk out of order/);
  assert.equal(b.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- quota-detail 域：套餐额度消耗明细（本机只读查询 + 偏好事务 + 与扩展进程的文件握手，与 usage-detail 同构） ---------- */
const QD = mainRuntime.readRuntimeModule("domain-quota-detail.cjs");
const QD_KEYS = 'const QUOTA_DETAIL_LOCAL_KEYS = ["kind", "view",';
assert.equal(QD.split(QD_KEYS).length, 2, "夹具锚点：本机查询的键白名单");
const QD2 = QD.replace(QD_KEYS, 'const QUOTA_DETAIL_LOCAL_KEYS = ["kind",');   // 业务改动：view 不再进 Python 参数（经 spawn 参数可观察）
const QD_SID = "const QUOTA_DETAIL_SESSION_ID_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;";
assert.equal(QD.split(QD_SID).length, 2, "夹具锚点：会话 id 形状");
const QD_BAD_SID = QD.replace(QD_SID, "const QUOTA_DETAIL_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;");   // 坏候选：定位会话不再要求 sess_ 前缀（任意串会写进发给扩展进程的打开请求）
const QD_KEYS_LINE = QD.match(/^const QUOTA_DETAIL_LOCAL_KEYS = \[.*\];$/m)[0];
const QD_BAD_KEYS = QD.replace(QD_KEYS_LINE, "const QUOTA_DETAIL_LOCAL_KEYS = [];");   // 坏候选：白名单空了（每条查询都退化成无参数）
const QD_CAPS = "      if (st.openSession === true) return { locate: true, locateReason: null, grantSupported, sessionsGranted };";
assert.equal(QD.split(QD_CAPS).length, 2, "夹具锚点：能力标记的定位分支");
const QD_BAD_CAPS = QD.replace(QD_CAPS, '      if (st.openSession === true) return { locate: "yes", locateReason: null, grantSupported, sessionsGranted };');   // 坏候选：能力标记的类型坏了（状态帧每帧读它）
const QD_FILE = "domain-quota-detail.cjs";
const STATUS_FILE = path.join(RT, "ext-status.json"), OPEN_FILE = path.join(RT, "ext-open-request.json"), ACK_FILE = path.join(RT, "ext-open-ack.json");
const qdRequest = rmRequest;
const qdReply = rmReply;
const qdChildren = (h) => h.spawned.filter((p) => p.args.includes("tool-usage"));
const qdTimers = (h, ms) => [...h.timers.values()].filter((x) => x.ms === ms).length;
const QD_GOOD = '{"v":1,"ok":true,"status":"ready","data":{"rows":[]}}';
const QD_ACTIONS = ["quota-detail-local", "quota-detail-prefs", "quota-detail-locate", "quota-detail-grant", "quota-detail-caps", "quota-detail-summary"];
const makeQuotaClient = () => ({   // 内核持有的额度客户端替身：服务端类动作回显、账号代际恒 7；内核会在启动与窗口出现时碰其余入口
  detailRequest: async (req) => ({ ok: true, echoed: req.action, epoch: 7, caps: {} }), detailEpoch: () => 7,
  setProviders() {}, tick() {}, view: () => ({}), sourcesConfig: () => [], dispose() {} });
const qdHarness = (t, extra = {}) => harness(t, Object.assign({ quotaClient: makeQuotaClient() }, extra));
const extStatus = (h, extra) => { h.files.set(STATUS_FILE, JSON.stringify(Object.assign({ v: 1, openSession: true, grantRequest: true, sessionsGranted: false, ts: Date.now() }, extra))); };

test("[quota-detail] renderer requests reach the domain through the registered prefix route; a deployed swap changes behaviour in the same process and the boot time carries over", async (t) => {
  const h = qdHarness(t);
  assert.equal(h.group("quota-detail").state, "ACTIVE");
  assert.equal(h.acks[0][QD_FILE], sha(QD), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  const watchdogs0 = qdTimers(h, 20000);
  /* 启动时刻随代交接的可观察证据：扩展状态文件的时间戳落在「原启动前 60 秒内」——交接后仍算新鲜。
   * 新代若按自己的启动时刻算，这份文件要到换代那一刻才满 60 秒：先等一小会儿，把两个时刻拉开 */
  const status = { v: 1, openSession: true, grantRequest: true, sessionsGranted: false };
  h.files.set(STATUS_FILE, JSON.stringify(Object.assign({ ts: Date.now() - 59985 }, status)));
  await new Promise((r) => setTimeout(r, 40));
  qdRequest(wc, "qd-1", { action: "quota-detail-local", kind: "tool", view: "summary", limit: 50 });
  qdRequest(wc, "qd-2", { action: "quota-detail-caps" });
  qdRequest(wc, "qd-look", { action: "no-quota-detail-caps" });   // 包含但不以登记前缀开头：不算命中（变异防守：前缀匹配放宽成「包含」曾在这里存活）
  await h.api.pollPluginRequests();
  await h.flush();
  const first = qdChildren(h);
  assert.equal(first.length, 1, "服务端类动作不起 Python：只有本机查询起一次性子进程");
  assert.deepEqual(Array.from(first[0].args).slice(0, 4), ["-B", "-m", "zusage", "tool-usage"], "模块方式启动内核");
  assert.equal(first[0].opts.cwd, RT, "工作目录＝内核所在目录");
  assert.deepEqual(JSON.parse(first[0].args[4]), { v: 1, kind: "tool", view: "summary", limit: 50 }, "只挑白名单键、单个 JSON 位置参数，无 shell");
  assert.equal(qdTimers(h, 20000), watchdogs0 + 1, "20s 看门狗已挂（操作定时器）");
  first[0].stdout.emit("data", Buffer.from(QD_GOOD + "\n"));
  first[0].emit("close", 0);
  await h.flush();
  assert.deepEqual(qdReply(wc, "qd-1"), { v: 1, ok: true, status: "ready", data: { rows: [] }, epoch: 7, id: "qd-1" }, "回执带内核额度客户端盖的账号代际");
  assert.deepEqual(qdReply(wc, "qd-2"), { ok: true, echoed: "quota-detail-caps", epoch: 7, caps: { locate: true, locateReason: null, grantSupported: true, sessionsGranted: false }, id: "qd-2" }, "服务端类动作转交内核持有的额度客户端，能力标记由域补上");
  assert.deepEqual(qdReply(wc, "qd-look"), { ok: false, error: "unknown action: no-quota-detail-caps", id: "qd-look" }, "包含但不以登记前缀开头的动作不算命中：走 unknown action 兜底，不进域");
  assert.equal(qdTimers(h, 20000), watchdogs0, "查询结束即清看门狗");
  assert.deepEqual(h.group("quota-detail").resources, IDLE);

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes[QD_FILE], sha(QD2), "重启契约只认在用代持有的字节");
  qdRequest(wc, "qd-3", { action: "quota-detail-local", kind: "tool", view: "summary", limit: 50 });
  qdRequest(wc, "qd-4", { action: "quota-detail-caps" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(JSON.parse(qdChildren(h)[1].args[4]), { v: 1, kind: "tool", limit: 50 }, "换代后：view 不再进 Python 参数（业务行为真实变化）");
  assert.deepEqual(qdReply(wc, "qd-4").caps, { locate: true, locateReason: null, grantSupported: true, sessionsGranted: false }, "启动时刻随代交接：换代前写入的扩展状态文件在新代眼里仍算新鲜（新代若按自己的启动时刻算，它已过期）");
  qdChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.deepEqual(h.group("quota-detail").resources, IDLE);
  assert.equal(h.acks[h.acks.length - 1][QD_FILE], sha(QD2), "换代提交后销账带新代摘要");
});

test("[quota-detail] an in-flight local query holds the swap in the drain stage and is answered once by the old generation; the new generation serves the next request", async (t) => {
  const h = qdHarness(t);
  const wc = h.addWindow();
  qdRequest(wc, "qd-drain", { action: "quota-detail-local", kind: "tool", view: "summary" });
  await h.api.pollPluginRequests();
  await h.flush();
  const old = qdChildren(h)[0];
  h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("quota-detail").state, "DRAINING", "在途查询没回完：换代停在排水段，不杀查询");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", Buffer.from(QD_GOOD + "\n"));
  old.emit("close", 0);
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.equal(old.killed, 0, "正常回完的查询不被回收");
  assert.deepEqual(qdReply(wc, "qd-drain"), { v: 1, ok: true, status: "ready", data: { rows: [] }, epoch: 7, id: "qd-drain" }, "已受理的查询由旧代按原合同回执一次");
  qdRequest(wc, "qd-next", { action: "quota-detail-local", kind: "tool", view: "trend" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(qdChildren(h).length, 2, "新代接手后续请求");
  assert.deepEqual(JSON.parse(qdChildren(h)[1].args[4]), { v: 1, kind: "tool" }, "新代的白名单已生效（view 不进参数）");
  qdChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.equal(noteReplies(wc, "qd-drain").length, 1);
  assert.deepEqual(h.group("quota-detail").resources, IDLE);
});

test("[quota-detail] the handshake's poll timer keeps running through the drain: an ack landing mid-drain finishes the handshake and the swap completes without deferral", async (t) => {
  const h = qdHarness(t);
  const wc = h.addWindow();
  extStatus(h);
  qdRequest(wc, "qd-locate", { action: "quota-detail-locate", sessionId: "sess_abc-123" });
  await h.api.pollPluginRequests();
  await h.flush();
  const open = JSON.parse(h.files.get(OPEN_FILE));
  assert.deepEqual([open.viewId, open.sessionId], ["session", "sess_abc-123"], "定位请求已写给扩展进程");
  h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("quota-detail").state, "DRAINING", "握手在途：换代停在排水段");
  h.files.set(ACK_FILE, JSON.stringify({ id: open.id, ok: true }));
  fireTimers(h, 50);   // 排水期触发一次轮询：操作定时器不受代际门控
  await h.flush();
  assert.deepEqual(qdReply(wc, "qd-locate"), { ok: true, sessionId: "sess_abc-123", id: "qd-locate" }, "握手在排水期照常回执一次");
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.generation, 2, "握手结束：排水放行，换代完成");
  assert.notEqual(after.lastOutcome.state, "DEFERRED_BUSY", "排水时限内结束的握手不触发推迟");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
});

test("[quota-detail] an extension handshake in progress holds the swap; past the drain deadline the swap is deferred without abandoning the handshake and lands once the ack arrives", async (t) => {
  const h = qdHarness(t);
  const wc = h.addWindow();
  extStatus(h);
  qdRequest(wc, "qd-grant", { action: "quota-detail-grant" });
  await h.api.pollPluginRequests();
  await h.flush();
  const open = JSON.parse(h.files.get(OPEN_FILE));
  assert.deepEqual([open.viewId, typeof open.id], ["grant", "string"], "授权请求已写给扩展进程，握手在等回执");
  assert.equal(qdTimers(h, 50), 1, "握手的 50ms 轮询挂着（操作定时器）");
  h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("quota-detail");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 2900, true, "确实等到排水时限才放弃");
  assert.equal(qdTimers(h, 50), 1, "推迟换代不打断握手：轮询仍在");
  assert.equal(noteReplies(wc, "qd-grant").length, 0, "握手没结束不回执");
  h.files.set(ACK_FILE, JSON.stringify({ id: open.id, ok: true, granted: true }));
  fireTimers(h, 50);   // 夹具的定时器不自己到点：触发一次轮询
  await h.flush();
  assert.deepEqual(qdReply(wc, "qd-grant"), { ok: true, granted: true, id: "qd-grant" }, "握手由旧代按原合同回执一次");
  assert.equal(qdTimers(h, 50), 0, "握手结束即清轮询");
  assert.equal(noteReplies(wc, "qd-grant").length, 1);
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.deepEqual([frame.quotaDetail.locate, frame.quotaDetail.grantSupported, frame.quotaDetail.sessionsGranted], [true, true, false], "握手落定后广播的状态帧：能力标记取自在用代的同步视图");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("quota-detail").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[quota-detail] a preference write waiting on the config transaction holds the swap in the drain stage and finishes before the switch; the kernel's config cache is invalidated by the write", async (t) => {
  const h = qdHarness(t, { holdConfig: true, frozenConfigMtime: true });   // 配置事务按需放行；写后 mtime 不动——新偏好能不能立即生效只靠域写后显式失效内核的配置缓存
  const wc = h.addWindow();
  qdRequest(wc, "qd-prefs", { action: "quota-detail-prefs", local: false, retentionDays: 30 });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.state.configHeld.length, 1, "偏好写交给内核的配置事务");
  assert.deepEqual({ ...h.state.configHeld[0].changes }, { quota_detail_local: false, quota_detail_retention_days: 30 }, "只合并传入的键");
  assert.equal(noteReplies(wc, "qd-prefs").length, 0, "事务没结束不回执");
  h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("quota-detail").state, "DRAINING", "配置事务在途：换代停在排水段，不在写盘中途切换");
  h.state.configHeld[0].finish();   // 配置事务落盘
  await h.flush();
  const reply = qdReply(wc, "qd-prefs");
  assert.deepEqual([reply.ok, reply.prefs.local, reply.prefs.retentionDays, reply.prefs.tool], [true, false, 30, true], "事务回执一次，带的是重读后的偏好真值（mtime 不动也要立即生效）");
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.generation, 2, "事务结束即切换");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(noteReplies(wc, "qd-prefs").length, 1);
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.deepEqual([frame.quotaDetail.local, frame.quotaDetail.retentionDays, frame.quotaDetail.supported], [false, 30, true], "状态帧的偏好同步视图取自内核重读后的配置");
  qdRequest(wc, "qd-local", { action: "quota-detail-local", kind: "tool", view: "summary" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(qdReply(wc, "qd-local"), { ok: true, status: "disabled", reason: "local_disabled", id: "qd-local" }, "新代按新偏好：本机统计已关，不查库");
  assert.equal(qdChildren(h).length, 0);
});

test("[quota-detail] window destroy reaches the in-use generation at once through the kernel hook, releasing the drain; the terminated query is killed exactly once and never answered", async (t) => {
  const h = qdHarness(t);
  h.setConfig(JSON.stringify({ resident: false }));   // 常驻查询泵不在本用例范围
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  h.emitApp("web-contents-created", {}, wc);   // 宿主窗口出现：内核挂钩（与生产同一条路径）
  qdRequest(wc, "qd-gone", { action: "quota-detail-local", kind: "tool", view: "summary" });
  await h.api.pollPluginRequests();
  await h.flush();
  const gone = qdChildren(h)[0];
  h.deployGroup("quota-detail", { [QD_FILE]: QD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("quota-detail").state, "DRAINING");
  wc.isDestroyed = () => true;
  for (const fn of handlers.get("destroyed")) fn();
  assert.equal(gone.killed, 1, "窗口销毁：本窗在途查询立即终止（不等换代事务）");
  const after = await h.settleGroup("quota-detail");
  assert.equal(after.generation, 2, "在途清零：排水放行，换代完成");
  assert.equal(gone.killed, 1, "旧代释放时不对已终止的子进程重复 kill（域终止它时已出册）");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  gone.emit("close", null);   // 被杀的子进程此刻才关闭
  await h.flush();
  assert.deepEqual(noteReplies(wc, "qd-gone"), [], "已销毁窗口不回包");
  assert.deepEqual(h.group("quota-detail").resources, IDLE);
});

test("[quota-detail] quit reclaims an in-flight query and its watchdog, killing it once; a late close after quit is neither answered nor counted", async (t) => {
  const q = qdHarness(t);
  q.setConfig(JSON.stringify({ resident: false }));
  const wc = q.addWindow();
  qdRequest(wc, "qd-quit", { action: "quota-detail-local", kind: "tool", view: "summary" });
  await q.api.pollPluginRequests();
  await q.flush();
  const child = qdChildren(q)[0];
  assert.equal(qdTimers(q, 20000), 1);
  q.api.disposePluginOnQuit();
  assert.equal(child.killed, 1, "退出：在途查询随代际作用域回收");
  assert.equal(qdTimers(q, 20000), 0, "看门狗一并清除");
  assert.equal(q.group("quota-detail").state, "SHUTTING_DOWN");
  child.stdout.emit("data", Buffer.from(QD_GOOD + "\n"));
  child.emit("close", 0);
  await q.flush();
  assert.deepEqual(noteReplies(wc, "qd-quit"), [], "退出后迟到的回包不投递");
});

test("[quota-detail] a missing domain answers every action with the original unavailable shape, state frames keep the extension marked unavailable, polling keeps working; a fixed deployment brings it up in the same process", async (t) => {
  const d = qdHarness(t, { domains: { [QD_FILE]: null } });
  assert.equal(d.group("quota-detail").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[QD_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  extStatus(d);   // 扩展其实在：域不在用时能力标记仍如实回「不可用」，不自动放开定位与授权
  for (const action of QD_ACTIONS) qdRequest(wc, "u-" + action, { action, sessionId: "sess_abc" });
  wc.requests.push({ action: "rate-line", enabled: false, requestId: "u-after" });   // 与域无关的开关：照样生效并广播状态帧
  await d.api.pollPluginRequests();
  await d.flush();
  for (const action of QD_ACTIONS) assert.deepEqual(qdReply(wc, "u-" + action), { ok: false, status: "unavailable", reason: "restart_required", id: "u-" + action }, action);
  assert.equal(qdChildren(d).length, 0, "域不在用：不起 Python");
  assert.equal(d.files.has(OPEN_FILE), false, "域不在用：不写握手文件");
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(d.state.config), "quota_detail_local"), false, "域不在用：不碰配置");
  assert.equal(parseReply(noteReplies(wc, "u-after")[0]).ok, true, "轮询不中断：后续请求照常回执");
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.deepEqual([frame.quotaDetail.supported, frame.quotaDetail.local, frame.quotaDetail.locate, frame.quotaDetail.locateReason, frame.quotaDetail.grantSupported, frame.quotaDetail.sessionsGranted],
    [true, true, false, "extension_unavailable", false, null], "状态帧：偏好照常下发，能力标记按「扩展不可用」（不自动放开）");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = qdHarness(t, { domains: { [QD_FILE]: QD + "\n((" } });
  assert.equal(b.group("quota-detail").state, "DISABLED");
  assert.match(b.group("quota-detail").reason, /未通过静态守卫/);
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("quota-detail", { [QD_FILE]: QD });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("quota-detail");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  qdRequest(wc, "u-live", { action: "quota-detail-caps" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(qdReply(wc, "u-live").caps, { locate: true, locateReason: null, grantSupported: true, sessionsGranted: false }, "补上域文件后能力标记在原进程里开始反映扩展的真实状态");
  assert.equal(d.acks[d.acks.length - 1][QD_FILE], sha(QD), "上线提交后销账带域字节摘要");
});

test("[quota-detail] candidates with a loosened session id shape, an empty query whitelist or a mis-shaped capability flag fail the health probe and roll back; at boot the domain refuses to come up", async (t) => {
  const h = qdHarness(t);
  const wc = h.addWindow();
  extStatus(h);   // 能力标记的「可定位」分支只在扩展状态新鲜时才走得到：把这条分支摆到健康检查面前
  for (const [name, bad] of [["会话 id 形状", QD_BAD_SID], ["查询白名单", QD_BAD_KEYS], ["能力标记", QD_BAD_CAPS]]) {
    h.deployGroup("quota-detail", { [QD_FILE]: bad });
    h.api.mainRuntimeTick();
    const after = await h.settleGroup("quota-detail");
    assert.equal(after.lastOutcome.state, "ROLLED_BACK", name);
    assert.equal(after.lastOutcome.restoredBy, "resume");
    assert.equal(after.generation, 1, "坏候选没上线：" + name);
    assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "quota-detail.json")), false, "清单已消费");
  }
  assert.equal(h.api.hotModuleState().hashes[QD_FILE], sha(QD), "回退不更新重启契约");
  assert.equal(h.acks.length, 1, "回退不销账：仍只有启动那一次");
  qdRequest(wc, "qh-1", { action: "quota-detail-local", kind: "tool", view: "summary" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(JSON.parse(qdChildren(h)[0].args[4]), { v: 1, kind: "tool", view: "summary" }, "旧代继续服务：白名单原样");
  qdChildren(h)[0].emit("close", 0);
  await h.flush();
  const b = qdHarness(t, { domains: { [QD_FILE]: QD_BAD_SID } });
  assert.equal(b.group("quota-detail").state, "DISABLED");
  assert.match(b.group("quota-detail").reason, /健康检查未通过：session id shape out of order/);
  assert.equal(b.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- settings 域：⚙ 面板的纯配置开关（无状态：写配置 → 失效缓存 → 广播 →（可选）额度客户端重评 → 回执） ---------- */
const ST = mainRuntime.readRuntimeModule("domain-settings.cjs");
const ST_COOLDOWN = "  cooldown_min: [1, 300], high_water_poll_sec: [30, 600],";
assert.equal(ST.split(ST_COOLDOWN).length, 2, "夹具锚点：自动重置卡偏好白名单");
const ST2 = ST.replace(ST_COOLDOWN, "  cooldown_min: [2, 300], high_water_poll_sec: [30, 600],");   // 业务改动：冷却下限 1 → 2 分钟（经回执可观察）
const ST_ENABLED = '  enabled: "bool",\n';
const ST_FLOOR = "  min_used_percent: [50, 100], max_card_expire_min: [1, 43200],";
assert.equal(ST.split(ST_ENABLED).length, 2, "夹具锚点：白名单 enabled 行");
assert.equal(ST.split(ST_FLOOR).length, 2, "夹具锚点：白名单门槛行");
const ST_BAD_KEYS = ST.replace(ST_ENABLED, '  enabled: "bool", rogue: "bool",\n');   // 坏候选：白名单多出一个键（渲染端补丁多一个写入口）
const ST_BAD_FLOOR = ST.replace(ST_FLOOR, "  min_used_percent: [1, 100], max_card_expire_min: [1, 43200],");   // 坏候选：已用额度门槛下限 50 → 1（卡会在已用个位数时被烧掉）
const ST_FILE = "domain-settings.cjs";
const ST_ACTIONS = [
  { action: "rate-line", enabled: false, key: "answer_rate_line" },
  { action: "restart-notice", enabled: false, key: "restart_notice" },
  { action: "quota-reset", enabled: false, key: "reset_badge_enabled" },
  { action: "auto-reset-card", patch: { enabled: true, min_used_percent: 80 }, key: "auto_reset_card" },
  { action: "session-assets", enabled: false, key: "session_assets_enabled" },
  { action: "insights-entry", enabled: false, key: "insights_entry_enabled" },
];
const stRequest = (wc, prefix, a) => wc.requests.push(Object.assign({ action: a.action, requestId: prefix + a.action }, a.patch ? { patch: a.patch } : { enabled: a.enabled }));
const UNAVAILABLE_SETTINGS = { ok: false, error: "settings unavailable; fully restart ZCode to load them" };

test("[settings] the six panel toggles reach the domain through the unchanged kernel routes: each writes its key, invalidates the config cache, shows in the state frame and replies once; a deployed swap changes behaviour", async (t) => {
  const client = makeQuotaClient();
  let ticks = 0;
  client.tick = () => { ticks++; };
  const h = harness(t, { quotaClient: client, frozenConfigMtime: true });   // 写后 mtime 不动：新开关能不能立即生效只靠域写后显式失效内核的配置缓存
  assert.equal(h.group("settings").state, "ACTIVE");
  assert.equal(h.acks[0][ST_FILE], sha(ST), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  /* 一拍一个开关：每个开关写完后的那一帧必须已经反映它自己——写后显式失效内核的配置缓存才做得到（mtime 不动）。
   * 同一拍连发会被后面开关各自的失效掩盖（变异首轮实测：去掉第一个开关的失效没有用例变红） */
  const FRAME_FIELD = { "rate-line": (f) => f.rateLine, "restart-notice": (f) => f.restartNotice, "quota-reset": (f) => f.resetBadgeEnabled,
    "session-assets": (f) => f.sessionAssets.enabled, "insights-entry": (f) => f.insightsEntryEnabled };
  for (const a of ST_ACTIONS) {
    const before = wc.stateFrames.length;
    stRequest(wc, "st-", a);
    await h.api.pollPluginRequests();
    await h.flush();
    assert.equal(noteReplies(wc, "st-" + a.action).length, 1, a.action + " 回执一次");
    if (FRAME_FIELD[a.action]) {
      assert.equal(wc.stateFrames.length, before + 1, a.action + " 写后广播一帧");
      assert.equal(FRAME_FIELD[a.action](wc.stateFrames[wc.stateFrames.length - 1]), false, a.action + "：这一帧已反映新开关（内核的配置缓存被显式失效）");
    }
  }
  const cfg = JSON.parse(h.state.config);
  assert.deepEqual([cfg.answer_rate_line, cfg.restart_notice, cfg.reset_badge_enabled, cfg.session_assets_enabled, cfg.insights_entry_enabled], [false, false, false, false, false], "五个布尔开关各写各的键");
  assert.deepEqual(cfg.auto_reset_card, { enabled: true, min_used_percent: 80 }, "自动重置卡偏好整键替换");
  assert.equal(ticks, 1, "自动重置卡偏好写后让额度客户端立即重评一次；徽标开关拨向关闭不重评（原处理器只在拨开时 tick）");
  assert.deepEqual(h.group("settings").resources, IDLE, "配置写不留定时器、子进程与监听");

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("settings", { [ST_FILE]: ST2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("settings");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes[ST_FILE], sha(ST2), "重启契约只认在用代持有的字节");
  wc.requests.push({ action: "auto-reset-card", patch: { cooldown_min: 1 }, requestId: "st-cool-1" });
  wc.requests.push({ action: "auto-reset-card", patch: { cooldown_min: 2 }, requestId: "st-cool-2" });
  wc.requests.push({ action: "auto-reset-card", patch: { constructor: 5 }, requestId: "st-proto" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "st-cool-1")[0]), { ok: false, error: "bad cooldown_min", id: "st-cool-1" }, "换代后：冷却下限 2 分钟在新代生效（业务行为真实变化）");
  assert.deepEqual({ ...parseReply(noteReplies(wc, "st-cool-2")[0]).applied }, { enabled: true, min_used_percent: 80, cooldown_min: 2 }, "合法的冷却值照常保存并合入原有偏好");
  assert.match(parseReply(noteReplies(wc, "st-proto")[0]).error, /^no valid keys$/, "原型链上的名字从来不是白名单键");
  assert.equal(h.acks[h.acks.length - 1][ST_FILE], sha(ST2), "换代提交后销账带新代摘要");
  wc.requests.push({ action: "quota-reset", enabled: true, requestId: "st-badge-on" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(ticks, 3, "徽标开关拨开：让额度客户端立即重评（拨向关闭不重评，见上；换块后那次合法的冷却保存已计一次）");
  assert.equal(JSON.parse(h.state.config).reset_badge_enabled, true);
});

test("[settings] a toggle write waiting on the config transaction holds the swap in the drain stage and finishes before the switch", async (t) => {
  const h = harness(t, { holdConfig: true });
  const wc = h.addWindow();
  wc.requests.push({ action: "rate-line", enabled: false, requestId: "st-held" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.state.configHeld.length, 1, "开关写交给内核的配置事务");
  assert.deepEqual({ ...h.state.configHeld[0].changes }, { answer_rate_line: false });
  h.deployGroup("settings", { [ST_FILE]: ST2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("settings").state, "DRAINING", "配置事务在途：换代停在排水段，不在写盘中途切换");
  assert.equal(noteReplies(wc, "st-held").length, 0, "事务没结束不回执");
  h.state.configHeld[0].finish();   // 配置事务落盘
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "st-held")[0]), { ok: true, id: "st-held" }, "事务回执一次");
  const after = await h.settleGroup("settings");
  assert.equal(after.generation, 2, "事务结束即切换");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(JSON.parse(h.state.config).answer_rate_line, false, "写在中途没有被换代打断");
});

test("[settings] a toggle write that outlives the drain deadline defers the swap without being interrupted; the swap lands once the write has finished", async (t) => {
  const h = harness(t, { holdConfig: true });
  const wc = h.addWindow();
  wc.requests.push({ action: "insights-entry", enabled: false, requestId: "st-slow" });
  await h.api.pollPluginRequests();
  await h.flush();
  h.deployGroup("settings", { [ST_FILE]: ST2 });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("settings");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换：写盘事务不会被换代越过");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 2900, true, "确实等到排水时限才放弃");
  assert.equal(h.state.configHeld.length, 1, "写盘事务仍在途，没被打断");
  assert.equal(noteReplies(wc, "st-slow").length, 0, "事务没结束不回执");
  h.state.configHeld[0].finish();   // 配置事务落盘
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "st-slow")[0]), { ok: true, id: "st-slow" }, "事务由旧代回执一次");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("settings").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("settings");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[settings] a missing domain answers every toggle with the unavailable shape and touches no config; polling keeps working; a broken file is disabled; a fixed deployment brings it up in the same process", async (t) => {
  const d = harness(t, { domains: { [ST_FILE]: null } });
  assert.equal(d.group("settings").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[ST_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  for (const a of ST_ACTIONS) stRequest(wc, "u-", a);
  wc.requests.push({ action: "noop", requestId: "u-after" });
  await d.api.pollPluginRequests();
  await d.flush();
  for (const a of ST_ACTIONS) assert.deepEqual(parseReply(noteReplies(wc, "u-" + a.action)[0]), Object.assign({}, UNAVAILABLE_SETTINGS, { id: "u-" + a.action }), a.action);
  assert.equal(d.state.config, "{}", "域不在用：不碰配置");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"u-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = harness(t, { domains: { [ST_FILE]: ST + "\n((" } });
  assert.equal(b.group("settings").state, "DISABLED");
  assert.match(b.group("settings").reason, /未通过静态守卫/);
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("settings", { [ST_FILE]: ST });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("settings");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  wc.requests.push({ action: "insights-entry", enabled: false, requestId: "u-live" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.equal(JSON.parse(d.state.config).insights_entry_enabled, false, "补上域文件后开关在原进程里开始写配置");
  assert.equal(d.acks[d.acks.length - 1][ST_FILE], sha(ST), "上线提交后销账带域字节摘要");
});

test("[settings] candidates that widen the auto-reset whitelist or drop the used-quota floor fail the health probe and roll back; at boot the domain refuses to come up", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  for (const [name, bad] of [["白名单多出键", ST_BAD_KEYS], ["门槛下限 50 → 1", ST_BAD_FLOOR]]) {
    h.deployGroup("settings", { [ST_FILE]: bad });
    h.api.mainRuntimeTick();
    const after = await h.settleGroup("settings");
    assert.equal(after.lastOutcome.state, "ROLLED_BACK", name);
    assert.equal(after.lastOutcome.restoredBy, "resume");
    assert.equal(after.generation, 1, "坏候选没上线：" + name);
    assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "settings.json")), false, "清单已消费");
  }
  assert.equal(h.api.hotModuleState().hashes[ST_FILE], sha(ST), "回退不更新重启契约");
  assert.equal(h.acks.length, 1, "回退不销账：仍只有启动那一次");
  wc.requests.push({ action: "auto-reset-card", patch: { min_used_percent: 49 }, requestId: "sh-1" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "sh-1")[0]), { ok: false, error: "bad min_used_percent", id: "sh-1" }, "旧代继续服务：门槛下限仍是 50");
  const b = harness(t, { domains: { [ST_FILE]: ST_BAD_FLOOR } });
  assert.equal(b.group("settings").state, "DISABLED");
  assert.match(b.group("settings").reason, /健康检查未通过：auto-reset thresholds out of order/);
  assert.equal(b.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- sysmon 域：系统状态采样（订阅簿记、多窗合并、按窗协商、采样器实例随代重建） ---------- */
const SY = mainRuntime.readRuntimeModule("domain-sysmon.cjs");
const SY_METRICS = "      merged.metrics = { cpu: false, mem: false, disk: false };";
const SY_GUARD = "const sysmonValidPath = (value) => typeof value === \"string\" && value.length <= 4096 && value.length > 0 && !/[\\x00-\\x1f\\x7f]/.test(value) && path.isAbsolute(value);";
assert.equal(SY.split(SY_METRICS).length, 2, "夹具锚点：多窗合并的指标初值");
assert.equal(SY.split(SY_GUARD).length, 2, "夹具锚点：项目路径校验器");
const SY2 = SY.replace(SY_METRICS, "      merged.metrics = { cpu: false, mem: false, disk: true };");   // 业务改动：合并配置恒带磁盘指标（经采样器的 applyConfig 可观察）
const SY_BAD_CTRL = SY.replace(SY_GUARD, "const sysmonValidPath = (value) => typeof value === \"string\" && value.length <= 4096 && value.length > 0 && path.isAbsolute(value);");   // 坏候选：控制字符检查没了
const SY_BAD_REL = SY.replace(SY_GUARD, "const sysmonValidPath = (value) => typeof value === \"string\" && value.length <= 4096 && value.length > 0 && !/[\\x00-\\x1f\\x7f]/.test(value);");   // 坏候选：相对路径放行
const SY_BAD_NONE = SY.replace(SY_GUARD, "const sysmonValidPath = () => false;");   // 坏候选：一切项目路径都被拒（合法订阅永远拿不到项目卷）
/* 内核登记里 sysmon 域的依赖，两种坏法：登记里拿掉（绑定白名单当场拒绝）与登记了但值坏了（健康检查的接线项拒绝）。
 * 每项 [内核原文, 替换文, 停用原因的形状] */
const SY_UNREGISTERED = (dep) => new RegExp("未登记的依赖：" + dep + "$");
const SY_WIRING = /健康检查未通过：sampler wiring missing$/;
const SY_KERNEL_DEPS = [
  ["hostDbFile: () => dbFile(),\n", "", SY_UNREGISTERED("hostDbFile")],
  ["fastfetchManagerNow: () => fastfetchManager, ", "", SY_UNREGISTERED("fastfetchManagerNow")],
  ["hiddenNow: () => mainPausedNow,\n", "", SY_UNREGISTERED("hiddenNow")],
  ["sysmonClientModule: () => require(\"./sysmon-client.cjs\"), ", "", SY_UNREGISTERED("sysmonClientModule")],
  [", forgetModuleHash: (name) => { delete loadedHashes[name]; }", "", SY_UNREGISTERED("forgetModuleHash")],
  ["hiddenNow: () => mainPausedNow,", "hiddenNow: null,", SY_WIRING],
  ["hostDbFile: () => dbFile(),", "hostDbFile: 0,", SY_WIRING],
  ["webContents, hostDbFile: () => dbFile(),", "webContents: null, hostDbFile: () => dbFile(),", SY_WIRING],
];
const SY_FILE = "domain-sysmon.cjs";
const SYSMON_MODULE = path.join(RT, "sysmon-client.cjs");
const UNAVAILABLE_SYSMON = { ok: false, error: "sysmon unavailable; fully restart ZCode to load it" };
const makeSysmonModule = () => {   // 采样器模块替身：每个实例记下配置 / 订阅 / 隐藏 / 刷新 / 失效调用，用例可经 emit 推一帧
  const clients = [];
  return { clients, createSysmonClient: (o) => {
    const c = { seq: clients.length + 1, opts: o, calls: [], disposed: 0,
      applyConfig: (cfg, p) => { c.calls.push(["applyConfig", cfg, p]); },
      setProjectPaths: (paths) => { c.calls.push(["setProjectPaths", Array.from(paths)]); },
      setSubscribed: (want) => { c.calls.push(["setSubscribed", want]); },
      setHidden: (want) => { c.calls.push(["setHidden", want]); },
      refreshNow: () => { c.calls.push(["refreshNow"]); },
      invalidateGroup: (group, x) => { c.calls.push(["invalidateGroup", group, x]); },
      capabilities: () => ({ "cpu:system": "available" }),
      dispose: () => { c.disposed++; },
      emit: (frame) => o.onFrame(frame) };
    clients.push(c);
    return c;
  } };
};
const sysmonCalls = (client, name) => client.calls.filter((c) => c[0] === name);
const sysmonSub = (wc, requestId, extra) => wc.requests.push(Object.assign({ action: "sysmon-sub", requestId }, extra === undefined ? { want: true } : extra));
const sysmonFrame = (gen) => ({ v: 1, ts: gen, cpu: { state: "ok", pct: gen }, mem: { state: "ok" }, disk: { state: "ok", vols: [], projects: [{ path: "/a", mount: "/da" }, { path: "/b", mount: "/db" }] },
  v2: { v: 2, gen, seq: 1, ts: gen, s: {} } });
const projectPathsOf = (frame) => frame.disk.projects.map((x) => x.path);

test("[sysmon] sysmon-sub reaches the domain through the unchanged kernel route; a deployed swap rebuilds the sampler in the same process with subscriptions, configs, project volumes, the last want and negotiation handed over; frames keep their per-window shape", async (t) => {
  const mod = makeSysmonModule();
  const h = harness(t, { sysmonModule: mod });
  assert.equal(h.group("sysmon").state, "ACTIVE");
  assert.equal(h.acks[0][SY_FILE], sha(SY), "启动销账带的是实际装配的域字节摘要");
  assert.equal(mod.clients.length, 0, "启动不建采样器：首次需要时才建");
  const w1 = h.addWindow(), w2 = h.addWindow();
  sysmonSub(w1, "s-1", { want: true, cfg: { metrics: { cpu: true, mem: false, disk: false }, intervalMs: 5000, rc: { proto: 2 } }, projectPaths: ["/a"] });
  sysmonSub(w2, "s-2", { want: true, cfg: { metrics: { cpu: false, mem: true, disk: false }, intervalMs: 2000 }, projectPath: "/b" });
  w2.requests.push({ action: "sysmon-refresh", requestId: "s-3" });
  w2.requests.push({ action: "resmon-caps", requestId: "s-4" });
  await h.api.pollPluginRequests();
  await h.flush();
  const first = mod.clients[0];
  assert.equal(mod.clients.length, 1, "已有实例不重复建");
  assert.equal(h.api.fastfetchState().sysmon, first, "测试接缝读到的就是域持有的采样器实例");
  assert.deepEqual(parseReply(noteReplies(w1, "s-1")[0]), { ok: true, id: "s-1" });
  assert.deepEqual(parseReply(noteReplies(w2, "s-2")[0]), { ok: true, id: "s-2" });
  assert.deepEqual(parseReply(noteReplies(w2, "s-3")[0]), { ok: true, pending: true, id: "s-3" }, "手动刷新经内核的同步视图到达采样器");
  assert.equal(sysmonCalls(first, "refreshNow").length, 1);
  const caps = parseReply(noteReplies(w2, "s-4")[0]);
  assert.equal(caps.ok, true);
  assert.deepEqual(caps.caps, { "cpu:system": "available" }, "资源中心诊断经同步视图读同一个采样器实例的能力表");
  const merged = sysmonCalls(first, "applyConfig").at(-1)[1];
  assert.deepEqual([merged.metrics.cpu, merged.metrics.mem, merged.metrics.disk, merged.intervalMs], [true, true, false, 2000], "多窗合并：指标取并集、间隔取最小");
  assert.deepEqual(sysmonCalls(first, "setProjectPaths").at(-1)[1], ["/a", "/b"], "项目卷取各窗并集");
  assert.deepEqual([...new Set(sysmonCalls(first, "setSubscribed").map((c) => c[1]))], [true], "任一订阅即开采样");
  first.emit(sysmonFrame(1));
  assert.deepEqual([w1.sysmonFrames.length, w2.sysmonFrames.length], [1, 1], "帧只推订阅窗口");
  assert.equal(w1.sysmonFrames[0].v2.gen, 1, "协商 proto:2 的窗口收完整帧");
  assert.equal(w2.sysmonFrames[0].v2, undefined, "未协商窗口收剥掉 v2 的 V1 信封");
  assert.deepEqual([projectPathsOf(w1.sysmonFrames[0]), projectPathsOf(w2.sysmonFrames[0])], [["/a"], ["/b"]], "每窗只收自己的项目卷");

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("sysmon", { [SY_FILE]: SY2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("sysmon");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes[SY_FILE], sha(SY2), "重启契约只认在用代持有的字节");
  assert.equal(first.disposed, 1, "旧代采样器恰好停表一次");
  assert.equal(mod.clients.length, 2, "新代立即重建采样器（渲染端不会重发订阅）");
  const second = mod.clients[1];
  assert.equal(h.api.fastfetchState().sysmon, second, "接缝读到的是新代的实例");
  assert.deepEqual(sysmonCalls(second, "setSubscribed").map((c) => c[1]), [true], "订阅随代交接：新实例直接开始采样");
  assert.deepEqual(sysmonCalls(second, "applyConfig")[0].slice(1), [{ metrics: { cpu: false, mem: true, disk: false }, intervalMs: 2000 }, "/b"], "最近一次 want 的留档随代交接：重建时先回放它的配置与项目卷");
  const merged2 = sysmonCalls(second, "applyConfig").at(-1)[1];
  assert.deepEqual([merged2.metrics.cpu, merged2.metrics.mem, merged2.metrics.disk, merged2.intervalMs], [true, true, true, 2000], "业务行为真实变化：合并配置恒带磁盘指标");
  assert.deepEqual(sysmonCalls(second, "setProjectPaths")[0][1], ["/a", "/b"], "项目卷随代交接");
  second.emit(sysmonFrame(2));
  assert.deepEqual([w1.sysmonFrames.length, w2.sysmonFrames.length], [2, 2], "换代后帧照常推给原订阅窗口");
  assert.deepEqual([w1.sysmonFrames[1].v2.gen, w2.sysmonFrames[1].v2], [2, undefined], "按窗协商随代交接");
  assert.deepEqual([projectPathsOf(w1.sysmonFrames[1]), projectPathsOf(w2.sysmonFrames[1])], [["/a"], ["/b"]], "按窗项目卷随代交接");
  first.emit(sysmonFrame(9));
  assert.deepEqual([w1.sysmonFrames.length, w2.sysmonFrames.length], [2, 2], "旧代采样器的迟到回调被存活检查拦下，不外发");
  sysmonSub(w1, "s-5", { want: false });
  w1.requests.push({ action: "sysmon-refresh", requestId: "s-6" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(w1, "s-5")[0]), { ok: true, id: "s-5" }, "退订照常回执");
  assert.deepEqual(parseReply(noteReplies(w1, "s-6")[0]), { ok: true, pending: true, id: "s-6" }, "手动刷新看的是有没有订阅者（原语义：任一窗口在订阅即生效）");
  assert.equal(sysmonCalls(second, "refreshNow").length, 1, "刷新到达新代采样器");
  second.emit(sysmonFrame(3));
  assert.deepEqual([w1.sysmonFrames.length, w2.sysmonFrames.length], [2, 3], "退订的窗口不再收帧");
  sysmonSub(w2, "s-7", { want: false });
  w2.requests.push({ action: "sysmon-refresh", requestId: "s-8" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(w2, "s-8")[0]), { ok: false, error: "sysmon not subscribed", id: "s-8" }, "没有订阅者时手动刷新如实回绝");
  assert.equal(sysmonCalls(second, "refreshNow").length, 1, "回绝的刷新没到采样器");
  assert.deepEqual(sysmonCalls(second, "setSubscribed").map((c) => c[1]), [true, true, false], "末个订阅者退订：采样停");
  assert.equal(h.acks[h.acks.length - 1][SY_FILE], sha(SY2), "换代提交后销账带新代摘要");
});

test("[sysmon] window teardown and the dead-window sweep reach the in-use generation; sampling stops once the last subscriber is gone and resumes for a later one", async (t) => {
  const mod = makeSysmonModule();
  const h = harness(t, { sysmonModule: mod });
  const live = h.addWindow(), gone = h.addWindow();
  const handlers = new Map();
  gone.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  gone.isLoading = () => true;
  h.emitApp("web-contents-created", {}, gone);   // 宿主窗口出现：内核挂钩（与生产同一条路径）
  sysmonSub(gone, "s-gone", { want: true, cfg: { intervalMs: 4000 }, projectPath: "/gone" });
  await h.api.pollPluginRequests();
  await h.flush();
  const client = mod.clients[0];
  assert.deepEqual(sysmonCalls(client, "setSubscribed").map((c) => c[1]), [true]);
  gone.isDestroyed = () => true;
  for (const fn of handlers.get("destroyed")) fn();
  assert.deepEqual(sysmonCalls(client, "setSubscribed").map((c) => c[1]), [true, false], "窗口销毁：摘订阅后立即补一次同步，末窗关闭即停采样");
  const late = h.addWindow();   // destroyed 回调漏注册的窗口：只剩兜底清扫这一条路
  sysmonSub(late, "s-late", { want: true, projectPath: "/late" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(sysmonCalls(client, "setSubscribed").map((c) => c[1]), [true, false, true], "新订阅者出现：采样恢复");
  assert.deepEqual(sysmonCalls(client, "setProjectPaths").at(-1)[1], ["/late"], "前一个窗口的项目卷已随窗摘掉");
  late.isDestroyed = () => true;
  assert.equal(h.api.maybeSpawn(), undefined);
  assert.deepEqual(sysmonCalls(client, "setSubscribed").map((c) => c[1]), [true, false, true, false], "兜底清扫摘掉死窗口的订阅：采样停");
  assert.equal(mod.clients.length, 1, "同一实例贯穿始终：没有重复建");
  assert.equal(client.disposed, 0);
});

test("[sysmon] a missing domain answers sysmon-sub with the sampler-absent shape and builds no sampler, sysmon-refresh with not-subscribed, resmon-caps with sampler unavailable; a broken file is disabled; a fixed deployment brings it up in the same process", async (t) => {
  const mod = makeSysmonModule();
  const d = harness(t, { domains: { [SY_FILE]: null }, sysmonModule: mod });
  assert.equal(d.group("sysmon").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[SY_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  sysmonSub(wc, "u-sub", { want: true, cfg: { intervalMs: 4000 }, projectPath: "/ok" });
  wc.requests.push({ action: "sysmon-refresh", requestId: "u-refresh" });
  wc.requests.push({ action: "resmon-caps", requestId: "u-caps" });
  wc.requests.push({ action: "noop", requestId: "u-after" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "u-sub")[0]), Object.assign({}, UNAVAILABLE_SYSMON, { id: "u-sub" }), "按原处理器「采样器缺席」的形状回执");
  assert.deepEqual(parseReply(noteReplies(wc, "u-refresh")[0]), { ok: false, error: "sysmon not subscribed", id: "u-refresh" });
  assert.deepEqual(parseReply(noteReplies(wc, "u-caps")[0]), { ok: false, error: "sysmon unavailable; fully restart ZCode to load it", id: "u-caps" }, "资源中心诊断 fail-closed");
  assert.equal(mod.clients.length, 0, "域不在用：不建采样器");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"u-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(d.group("resmon").state, "ACTIVE", "其它域照常");
  assert.equal(d.api.ensureSysmonClient(), undefined, "接缝如实回「没有采样器」");
  assert.equal(d.api.fastfetchState().sysmon, null);
  d.state.hidden = true;
  d.api.syncMainCadence(true);   // 规则 29 的隐藏档通知
  d.api.maybeSpawn();            // 兜底清扫
  assert.deepEqual(d.logs.filter((line) => /is not defined|不可用/.test(line)), [], "域不在用时各同步视图静默按「采样器缺席」处理");
  d.state.hidden = false;   // 全部隐藏期间内核不轮询请求通道：补上域之前先把窗口恢复可见
  const b = harness(t, { domains: { [SY_FILE]: SY + "\n((" } });
  assert.equal(b.group("sysmon").state, "DISABLED");
  assert.match(b.group("sysmon").reason, /未通过静态守卫/);
  assert.equal(b.group("git").state, "ACTIVE");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("sysmon", { [SY_FILE]: SY });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("sysmon");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  assert.equal(mod.clients.length, 0, "补上域文件后采样器仍按需建立：没有订阅就不建");
  sysmonSub(wc, "u-live", { want: true });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "u-live")[0]), { ok: true, id: "u-live" }, "补上域文件后订阅在原进程里生效");
  assert.equal(mod.clients.length, 1);
  assert.equal(d.acks[d.acks.length - 1][SY_FILE], sha(SY), "上线提交后销账带域字节摘要");
});

test("[sysmon] candidates whose project-path guard drops the control-character check, lets relative paths through or rejects every path fail the health probe and roll back without touching the running sampler; at boot the domain refuses to come up", async (t) => {
  const mod = makeSysmonModule();
  const h = harness(t, { sysmonModule: mod });
  const wc = h.addWindow();
  sysmonSub(wc, "h-1", { want: true, projectPath: "/ok" });
  await h.api.pollPluginRequests();
  await h.flush();
  const running = mod.clients[0];
  for (const [name, bad] of [["控制字符检查没了", SY_BAD_CTRL], ["相对路径放行", SY_BAD_REL], ["一切路径都被拒", SY_BAD_NONE]]) {
    h.deployGroup("sysmon", { [SY_FILE]: bad });
    h.api.mainRuntimeTick();
    const after = await h.settleGroup("sysmon");
    assert.equal(after.lastOutcome.state, "ROLLED_BACK", name);
    assert.equal(after.lastOutcome.restoredBy, "resume");
    assert.equal(after.generation, 1, "坏候选没上线：" + name);
    assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "sysmon.json")), false, "清单已消费");
  }
  assert.equal(h.api.hotModuleState().hashes[SY_FILE], sha(SY), "回退不更新重启契约");
  assert.equal(h.acks.length, 1, "回退不销账：仍只有启动那一次");
  assert.equal(running.disposed, 0, "回退：在用的采样器没被动过");
  assert.deepEqual(mod.clients.slice(1).map((c) => c.disposed), [1, 1, 1], "坏候选各自建过的采样器随候选释放");
  sysmonSub(wc, "h-4", { want: true, projectPath: "/still-ok" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "h-4")[0]), { ok: true, id: "h-4" }, "旧代继续服务：合法路径照常放行");
  sysmonSub(wc, "h-2", { want: true, projectPath: "/a\nb" });
  sysmonSub(wc, "h-3", { want: true, projectPath: "relative/path" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "h-2")[0]), { ok: false, error: "invalid project path", id: "h-2" }, "旧代继续服务：控制字符仍被拒");
  assert.deepEqual(parseReply(noteReplies(wc, "h-3")[0]), { ok: false, error: "invalid project path", id: "h-3" }, "旧代继续服务：相对路径仍被拒");
  const b = harness(t, { domains: { [SY_FILE]: SY_BAD_REL } });
  assert.equal(b.group("sysmon").state, "DISABLED");
  assert.match(b.group("sysmon").reason, /健康检查未通过：project path guard out of order/);
  assert.equal(b.group("git").state, "ACTIVE", "其它域照常");
  const c = harness(t, { domains: { [SY_FILE]: SY_BAD_NONE } });
  assert.equal(c.group("sysmon").state, "DISABLED", "拒绝一切路径的候选在启动时就上不了线");
  assert.match(c.group("sysmon").reason, /健康检查未通过：project path guard out of order/);
});

test("[sysmon] a kernel registration that drops one of the sampler's dependencies, or hands in a broken one, leaves the domain disabled at boot: the bind whitelist rejects the former, the health probe's wiring check the latter", (t) => {
  for (const [before, after, reason] of SY_KERNEL_DEPS) {
    const w = harness(t, { sysmonModule: makeSysmonModule(), kernelPatch: [before, after] });
    assert.equal(w.group("sysmon").state, "DISABLED", before.trim() + " → " + after.trim());
    assert.match(w.group("sysmon").reason, reason, before.trim() + " → " + after.trim());
    assert.equal(w.group("resmon").state, "ACTIVE", "别的域不受牵连：" + before.trim());
  }
});

test("[sysmon] a swapped sysmon-client.cjs reaches the in-use generation: the old sampler is disposed, the new module's instance is built and the existing subscription is replayed; a missing module keeps the subscription for the retry; with the domain out of use the swap is judged by the module alone", async (t) => {
  const mod = makeSysmonModule();
  const h = harness(t, { sysmonModule: mod });
  const wc = h.addWindow();
  sysmonSub(wc, "m-1", { want: true, cfg: { intervalMs: 3000 } });
  await h.api.pollPluginRequests();
  await h.flush();
  const first = mod.clients[0];
  const acksAtBoot = h.acks.length;
  h.state.mtimes[SYSMON_MODULE] = 2000;   // 部署工具换入了新版 sysmon-client.cjs
  const mod2 = makeSysmonModule();
  h.state.sysmonModule = mod2;
  assert.equal(await h.api.hotReloadMainModules(), true);
  assert.equal(first.disposed, 1, "旧采样器停表一次");
  assert.equal(mod2.clients.length, 1, "新模块的实例已建");
  assert.deepEqual(sysmonCalls(mod2.clients[0], "setSubscribed").map((c) => c[1]), [true], "按现存订阅重放");
  assert.deepEqual(sysmonCalls(mod2.clients[0], "applyConfig").at(-1)[1].intervalMs, 3000, "各窗配置照旧合并下发");
  assert.equal(h.api.hotModuleState().mtimes["sysmon-client.cjs"], 2000, "换入成功：mtime 销账");
  assert.ok(h.acks.length > acksAtBoot, "换入成功后销账");

  const f = harness(t, { sysmonModule: mod });
  const fw = f.addWindow();
  sysmonSub(fw, "m-2", { want: true, cfg: { intervalMs: 6000 } });
  await f.api.pollPluginRequests();
  await f.flush();
  const running = f.api.fastfetchState().sysmon;
  f.state.mtimes[SYSMON_MODULE] = 2000;
  f.state.sysmonModule = null;   // 新版模块加载不起来
  assert.equal(await f.api.hotReloadMainModules(), false, "换入失败");
  assert.equal(running.disposed, 1, "旧实例已停表（与抽取前同一条路径）");
  assert.equal(f.api.fastfetchState().sysmon, null);
  assert.equal(f.api.hotModuleState().mtimes["sysmon-client.cjs"], 1, "失败不销 mtime：下一轮重试");
  assert.equal(f.api.hotModuleState().hashes["sysmon-client.cjs"], undefined, "域清掉了自己记下的模块摘要");
  f.state.sysmonModule = makeSysmonModule();
  assert.equal(await f.api.hotReloadMainModules(), true, "模块补上后重试成功");
  assert.deepEqual(sysmonCalls(f.api.fastfetchState().sysmon, "setSubscribed").map((c) => c[1]), [true], "采样器缺席自愈（v358）：订阅一直记着，模块到位即恢复采样");
  assert.deepEqual(sysmonCalls(f.api.fastfetchState().sysmon, "applyConfig").at(-1)[1].intervalMs, 6000);

  const mod3 = makeSysmonModule();
  const d = harness(t, { domains: { [SY_FILE]: null }, sysmonModule: mod3 });
  d.state.mtimes[SYSMON_MODULE] = 2000;
  assert.equal(await d.api.hotReloadMainModules(), true, "域停用：换入成败只看模块本身能否加载，不牵连销账");
  assert.equal(d.api.hotModuleState().mtimes["sysmon-client.cjs"], 2000);
  assert.equal(mod3.clients.length, 0, "域停用时没有任何实例被建");
});

test("[sysmon] the visibility sync (rule 29) reaches the sampler through the sync view, a rebuilt sampler inherits the hidden state, and quit disposes the sampler exactly once with nothing rebuilt afterwards", async (t) => {
  const mod = makeSysmonModule();
  const h = harness(t, { sysmonModule: mod });
  const wc = h.addWindow();
  sysmonSub(wc, "v-1", { want: true });
  await h.api.pollPluginRequests();
  await h.flush();
  const first = mod.clients[0];
  h.state.hidden = true;
  h.api.syncMainCadence(true);   // 窗口事件对账：全部窗口隐藏
  assert.deepEqual(sysmonCalls(first, "setHidden").map((c) => c[1]), [true], "隐藏档经内核同步视图到达采样器");
  h.state.hidden = false;
  h.api.syncMainCadence(true);
  assert.deepEqual([...new Set(sysmonCalls(first, "setHidden").map((c) => c[1]))], [true, false], "恢复可见：回到原间隔（窗口事件与热更节拍各对账一遍，每遍都如实下发）");
  assert.equal(sysmonCalls(first, "setHidden").at(-1)[1], false);
  h.state.hidden = true;
  h.api.syncMainCadence(false);
  h.deployGroup("sysmon", { [SY_FILE]: SY2 });   // 全部隐藏期间换代
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("sysmon");
  assert.equal(after.generation, 2);
  const second = mod.clients[1];
  assert.deepEqual(sysmonCalls(second, "setHidden").map((c) => c[1]), [true], "重建的采样器对齐当前隐藏档");
  h.api.disposePluginOnQuit();
  assert.deepEqual([first.disposed, second.disposed], [1, 1], "退出：采样器停表一次（换代释放一次、退出一次，各归各的实例）");
  assert.equal(h.api.fastfetchState().sysmon, null);
  const acksAtQuit = h.acks.length;
  h.api.disposePluginOnQuit();
  h.api.mainRuntimeTick();
  assert.equal(second.disposed, 1, "重复退出、退出后的核对拍：不重复停表、不重建");
  assert.equal(h.acks.length, acksAtQuit);
});

/* ---------- 域文件不得借用内核作用域里的名字 ----------
 * 域模块由内核在其所在 realm 用 new Function 求值（要看到同一个 process / globalThis），所以域里没绑定、也没自己声明的
 * 自由名字不会报错，而是静默落到内核 inject-main.cjs 的脚本级声明上（抽常驻查询泵时实测：域里漏搬
 * killResidentForUpgrade，调用经内核的同名转发函数绕回域自己，栈溢出；remoteDisabled 同理被按内核全局误用）。 */
test("a real domain never leans on a kernel-scope name it did not bind", () => {
  const { stripForScan } = require("../main-supervisor.cjs");
  const kernelNames = new Set();
  for (const line of source.split("\n")) {
    const m = /^(?:async function|function|const|let)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) kernelNames.add(m[1]);
  }
  assert.ok(kernelNames.has("pushOnce") && kernelNames.has("readCfgCached"), "夹具锚点：内核脚本级声明");
  const files = ["domain-git.cjs", ...DOMAIN_FILES];
  assert.equal(files.length, new Set(files).size);
  assert.ok(files.includes("domain-stats-pump.cjs"), "夹具锚点：常驻查询泵域在列");
  for (const name of files) {
    const stripped = stripForScan(mainRuntime.readRuntimeModule(name));
    const bound = new Set();
    const bind = /^[ \t]*(?:const|let|var)[ \t]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}[ \t]*=[ \t]*__zusageBind[ \t]*\([ \t]*module[ \t]*\)[ \t]*;/m.exec(stripped);
    assert.ok(bind, name + "：找不到绑定语句");
    for (const token of bind[1].match(/[A-Za-z_$][\w$]*\s*:?/g) || []) if (!token.endsWith(":")) bound.add(token.trim());
    for (const line of stripped.split("\n")) {
      const d = /^(?:async function|function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (d) bound.add(d[1]);
    }
    const leaked = new Set();
    for (const m of stripped.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$:])/g)) {   // 排除属性键（后面跟冒号）；调用与简写属性都算引用
      if (kernelNames.has(m[1]) && !bound.has(m[1])) leaked.add(m[1]);
    }
    assert.deepEqual([...leaked], [], name + "：用到内核作用域里的名字却没在绑定行登记");
  }
});

/* ---------- 内核不得按全局名引用只在域里声明的函数 ----------
 * 与上一条相反方向的同一类事故：实现搬进域，内核还留着一处按名字用。抽常驻查询泵时实测：initMobileRelay 把
 * remotePollMs 交给手机中继，而它已随泵进了域——ReferenceError 被初始化自带的 try/catch 吞成一行
 * 「mobile relay unavailable」，真机上手机中继从此静默不可用，测试却全绿。静态扫描与下一条运行时用例一起守。 */
test("the kernel never references a function that only a domain declares", () => {
  const { stripForScan } = require("../main-supervisor.cjs");
  const kernel = stripForScan(source);
  const visible = new Set();   // 内核里某处声明过的名字（脚本级、函数体内、形参、解构）：宁漏报不误报
  const params = (list) => { for (const part of list.split(",")) { const id = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(part); if (id) visible.add(id[1]); } };
  for (const m of kernel.matchAll(/(?:async\s+)?function\b\s*([A-Za-z_$][\w$]*)?\s*\(([^()]*)\)/g)) { if (m[1]) visible.add(m[1]); params(m[2]); }
  for (const m of kernel.matchAll(/(?<![\w$.])(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) visible.add(m[1]);
  for (const m of kernel.matchAll(/(?<![\w$.])(?:const|let|var)\s*[{[]([^=]*?)[}\]]\s*=/g)) for (const id of m[1].match(/[A-Za-z_$][\w$]*/g) || []) visible.add(id);
  for (const m of kernel.matchAll(/\(([^()]*)\)\s*=>/g)) params(m[1]);
  for (const m of kernel.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) visible.add(m[1]);
  for (const m of kernel.matchAll(/catch\s*\(([^()]*)\)/g)) params(m[1]);
  assert.ok(visible.has("remotePollMs") && visible.has("pushOnce"), "夹具锚点：内核脚本级声明");
  const leaks = [];
  const ref = (fn) => new RegExp("(?<![\\w$.])" + fn.replace(/\$/g, "\\$") + "(?![\\w$])(?!\\s*:)");   // 整名引用且不是属性键：调用、简写属性、裸引用都算
  for (const name of ["domain-git.cjs", ...DOMAIN_FILES]) {
    for (const d of stripForScan(mainRuntime.readRuntimeModule(name)).matchAll(/^(?:async function|function)\s+([A-Za-z_$][\w$]*)/gm)) {
      const fn = d[1];
      if (visible.has(fn)) continue;
      // 排除属性键（测试接缝与路由表里同名键后面跟冒号）；调用、简写属性、裸引用都算
      if (ref(fn).test(kernel)) leaks.push(name + ":" + fn);
    }
  }
  assert.deepEqual(leaks, [], "内核按全局名引用了只在域里声明的函数：运行时才抛 ReferenceError，常被业务自带的 try/catch 吞掉");
  // 判定要求整名：域函数 quotaDetailLocate 与内核的同步视图 quotaDetailLocateCaps 同前缀，后者不是对前者的引用（H3b-2c 实测的误报）
  assert.deepEqual([ref("quotaDetailLocate").test("quotaDetailLocate(req, wc)"), ref("quotaDetailLocate").test("api: { quotaDetailLocate }"), ref("quotaDetailLocate").test("quotaDetailLocateCaps()"),
    ref("quotaDetailLocate").test("quotaDetailLocate : 1"), ref("quotaDetailLocate").test("mainRuntime.callSync(quotaDetailLocateCaps")], [true, true, false, false, false], "守卫自检：调用 / 简写属性算引用，同前缀的更长名字与属性键不算");
});

/* 远端轮询间隔（config.remote.poll_ms，下限 1s）是手机中继与常驻查询泵共用的配置口径：函数留在引导层，泵经依赖取用。
 * 中继建不起来时别处不报错、只留一行日志，所以这条用例要真的把它建起来，并让泵走一遍远端续查的排程。 */
test("[stats-pump] the mobile relay and the pump read the same remote poll interval; boot leaves no ReferenceError in the log", async (t) => {
  const h = harness(t, { mobileRelay: true });
  assert.deepEqual(h.logs.filter((line) => /is not defined/.test(line)), [], "启动日志里没有 ReferenceError");
  assert.equal(h.relays.length, 1, "引导层建起了手机中继");
  const relay = h.relays[0];
  assert.equal(typeof relay.options.getRemotePollMs, "function");
  assert.equal(relay.options.getRemotePollMs(), 3000, "缺省 3 秒");
  const ID = "remote:ssh:host:/project", key = JSON.stringify(["sid_a", ID]);
  const wc = h.addWindow();
  h.ipcMain.emit("zcode:sync-web-remote-control-workspaces", { sender: wc }, [{ kind: "remote", workspacePath: "/project", workspaceIdentity: ID }]);
  wc.wantSids = ASK.sids; wc.wantIdents = { sid_a: [ID] };
  await pumpAsk(h, wc);
  assert.deepEqual(lastRequest(residents(h)[0]), { sids: [], scopes: [{ sid: "sid_a", workspaceIdentity: ID }] }, "远端会话按 workspaceIdentity 进请求集");
  let before = Date.now();
  residents(h)[0].stdout.emit("data", pumpLine(1));
  await h.flush();
  const first = h.api.statsState().pendingSids.get(key);
  assert.ok(first >= before + 3000 && first <= Date.now() + 3000, "泵给远端会话排的续查间隔是缺省 3 秒，实际 " + (first - before) + "ms");
  h.setConfig(JSON.stringify({ remote: { poll_ms: 1500 } }));
  assert.equal(relay.options.getRemotePollMs(), 1500, "中继读配置");
  h.state.mtimes[DB_FILE] = 5;   // db 有新写入：下一帧不被「请求集未变」短路
  await pumpAsk(h, wc);
  before = Date.now();
  residents(h)[0].stdout.emit("data", pumpLine(2));
  await h.flush();
  const second = h.api.statsState().pendingSids.get(key);
  assert.ok(second >= before + 1500 && second <= Date.now() + 1500, "泵读同一份配置，实际 " + (second - before) + "ms");
  assert.deepEqual(frames(wc).map((f) => f.today.requests), [1, 2]);
});

/* ---------- supporters 域：鸣谢与支持名单（固定 action supporters-get；内核级只验路由、登记形状、
 * 状态帧能力标记与换代动作，域内校验/缓存/网络语义在 tests/domain-supporters.test.cjs 的切片沙箱里验。
 * 网络行为用桩域代演：kernel-fixture 的 httpsLib 只许装配、不许发请求） ---------- */
const SUP_FILE = "domain-supporters.cjs";
const SUP_STUB = [
  '"use strict";',
  'const { scope, deps: { deliverPluginRequest } } = __zusageBind(module);',
  'const seen = [];',
  'module.exports = { id: "supporters", abi: 1, dependencies: [], stateVersion: 1,',
  '  create() { return { activate() { }, health() { return { ok: true }; }, quiesce() { return scope.idle(); },',
  '    api: { handleRequest(req, wc) { seen.push(req && req.requestId); deliverPluginRequest(wc, req.requestId, { ok: true, action: req.action, force: req.force === true }); } } }; } };',
].join("\n");

test("[supporters] a supporters-get request reaches the domain through the registered prefix route; prefix siblings and unknown actions keep their fallback shapes; the state frame carries the capability flag", async (t) => {
  const h = harness(t, { domains: { [SUP_FILE]: SUP_STUB } });
  assert.equal(h.group("supporters").state, "ACTIVE");
  assert.equal(h.acks[0][SUP_FILE], sha(SUP_STUB), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  rmRequest(wc, "sp-1", { action: "supporters-get" });
  rmRequest(wc, "sp-force", { action: "supporters-get", force: true });
  rmRequest(wc, "sp-sib", { action: "supporters-peek" });   // 前缀命中但非固定 action：进域裁决，不走 unknown 兜底
  rmRequest(wc, "sp-unknown", { action: "no-such-action" });
  wc.requests.push({ action: "rate-line", enabled: false, requestId: "sp-frame" });   // 顺手拨一个无关开关：驱动一帧状态广播
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "sp-1"), { ok: true, action: "supporters-get", force: false, id: "sp-1" });
  assert.deepEqual(rmReply(wc, "sp-force"), { ok: true, action: "supporters-get", force: true, id: "sp-force" });
  assert.deepEqual(rmReply(wc, "sp-sib"), { ok: true, action: "supporters-peek", force: false, id: "sp-sib" }, "supporters- 前缀都进域：由域按白名单裁决");
  assert.deepEqual(rmReply(wc, "sp-unknown"), { ok: false, error: "unknown action: no-such-action", id: "sp-unknown" }, "未知动作兜底不受新前缀影响");
  const frame = wc.stateFrames[wc.stateFrames.length - 1];
  assert.equal(frame.supporters, true, "状态帧带能力标记：渲染端据此发现名单请求");
});

test("[supporters] a missing or broken domain file answers with the registered unavailable shape without touching the rest; a fixed deployment brings it up in the same process", async (t) => {
  const d = harness(t, { domains: { [SUP_FILE]: null } });
  assert.equal(d.group("supporters").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[SUP_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  rmRequest(wc, "sp-off", { action: "supporters-get" });
  wc.requests.push({ action: "rate-line", enabled: false, requestId: "sp-after" });   // 与域无关的开关照常
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "sp-off"), { ok: false, status: "unavailable", reason: "restart_required", id: "sp-off" });
  assert.equal(parseReply(noteReplies(wc, "sp-after")[0]).ok, true, "轮询不中断：后续请求照常回执");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const b = harness(t, { domains: { [SUP_FILE]: SUP_STUB + "\n((" } });
  assert.equal(b.group("supporters").state, "DISABLED");
  assert.equal(b.group("git").state, "ACTIVE", "坏文件只拖垮本组");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("supporters", { [SUP_FILE]: SUP_STUB });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("supporters");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  rmRequest(wc, "sp-live", { action: "supporters-get", force: true });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "sp-live"), { ok: true, action: "supporters-get", force: true, id: "sp-live" }, "补上域文件后原进程内开始受理");
  assert.equal(d.acks[d.acks.length - 1][SUP_FILE], sha(SUP_STUB), "上线提交后销账带域字节摘要");
});

/* ---------- performance 域：HUD 性能快照（固定前缀 perf-；内核级只验路由、登记形状与换代动作，
 * 域内校验/子进程契约/回执形状在 tests/domain-performance.test.cjs 的切片沙箱与端到端里验。
 * 网络与子进程行为用桩域代演：kernel-fixture 的 spawn 只许装配、不真拉解释器） ---------- */
const PERF_FILE = "domain-performance.cjs";
const PERF_STUB = [
  '"use strict";',
  'const { scope, deps: { deliverPluginRequest } } = __zusageBind(module);',
  'module.exports = { id: "performance", abi: 1, dependencies: [], stateVersion: 1,',
  '  create() { return { activate() { }, health() { return { ok: true }; }, quiesce() { return scope.idle(); },',
  '    api: { handleRequest(req, wc) { deliverPluginRequest(wc, req.requestId, { ok: true, action: req.action }); } } }; } };',
].join("\n");
const PERF_THROW = PERF_STUB.replace(
  "deliverPluginRequest(wc, req.requestId, { ok: true, action: req.action })",
  "(() => { throw new Error(\"perf handler exploded\"); })()");

test("[performance] a perf- action reaches the domain through the registered prefix route; prefix siblings are adjudicated in-domain; unknown actions keep their fallback; both registered failure shapes hold", async (t) => {
  const h = harness(t, { domains: { [PERF_FILE]: PERF_STUB } });
  assert.equal(h.group("performance").state, "ACTIVE");
  assert.equal(h.acks[0][PERF_FILE], sha(PERF_STUB), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  rmRequest(wc, "pf-1", { action: "perf-snapshot", sessionId: "sess_abc" });
  rmRequest(wc, "pf-sib", { action: "perf-nope" });   // 前缀命中但非已知子动作：进域裁决，不走 unknown 兜底
  rmRequest(wc, "pf-unknown", { action: "no-such-action" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(rmReply(wc, "pf-1"), { ok: true, action: "perf-snapshot", id: "pf-1" });
  assert.deepEqual(rmReply(wc, "pf-sib"), { ok: true, action: "perf-nope", id: "pf-sib" }, "perf- 前缀都进域：子动作由域裁决");
  assert.deepEqual(rmReply(wc, "pf-unknown"), { ok: false, error: "unknown action: no-such-action", id: "pf-unknown" }, "未知动作兜底不受新前缀影响");
  // 处理器抛错：按登记形状回 unavailable/internal（域在用、ready 为真 → 取 entry[3]）
  const b = harness(t, { domains: { [PERF_FILE]: PERF_THROW } });
  assert.equal(b.group("performance").state, "ACTIVE", "抛错桩照常装配（健康检查是桩的）");
  const wc2 = b.addWindow();
  rmRequest(wc2, "pf-throw", { action: "perf-snapshot" });
  await b.api.pollPluginRequests();
  await b.flush();
  assert.deepEqual(rmReply(wc2, "pf-throw"), { ok: false, status: "unavailable", reason: "internal", id: "pf-throw" }, "处理器抛错按登记形状回 internal");
});

test("[performance] a missing or broken domain file answers with the registered unavailable shape without touching the rest; a fixed deployment brings it up in the same process", async (t) => {
  const d = harness(t, { domains: { [PERF_FILE]: null } });
  assert.equal(d.group("performance").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes[PERF_FILE], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  const wc = d.addWindow();
  rmRequest(wc, "pf-off", { action: "perf-snapshot" });
  wc.requests.push({ action: "rate-line", enabled: false, requestId: "pf-after" });   // 与域无关的开关照常
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "pf-off"), { ok: false, status: "unavailable", reason: "restart_required", id: "pf-off" });
  assert.equal(parseReply(noteReplies(wc, "pf-after")[0]).ok, true, "轮询不中断：后续请求照常回执");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");
  const br = harness(t, { domains: { [PERF_FILE]: PERF_STUB + "\n((" } });
  assert.equal(br.group("performance").state, "DISABLED");
  assert.equal(br.group("git").state, "ACTIVE", "坏文件只拖垮本组");

  const instance = d.ev().runtimeInstanceId;
  d.deployGroup("performance", { [PERF_FILE]: PERF_STUB });
  d.api.mainRuntimeTick();
  const after = await d.settleGroup("performance");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 1);
  assert.equal(d.ev().runtimeInstanceId, instance, "同一引导实例");
  rmRequest(wc, "pf-live", { action: "perf-snapshot" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(rmReply(wc, "pf-live"), { ok: true, action: "perf-snapshot", id: "pf-live" }, "补上域文件后原进程内开始受理");
  assert.equal(d.acks[d.acks.length - 1][PERF_FILE], sha(PERF_STUB), "上线提交后销账带域字节摘要");
});

/* 健康检查拿真逻辑说话（specs/main-process-domains.md §9）：只查「函数还在不在」的探针变异成恒过也不会
 * 有测试变红。拿真域文件把会话门改宽（认得一切身份）做候选：health 的「必须拒掉带:的身份」自检必须拦下
 * 它——组保持 DISABLED、其它域照常，宁可不提供快照也不把会话内容发给任意身份。 */
const PERF_GATE_LINE = 'const PERF_SESSION_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;';
const PERF_WIDE = mainRuntime.readRuntimeModule(PERF_FILE).replace(PERF_GATE_LINE, "const PERF_SESSION_RE = /[\\s\\S]*/;");
test("[performance] the real domain refuses to come up when its session gate is widened (health checks real logic)", async (t) => {
  assert.equal(mainRuntime.readRuntimeModule(PERF_FILE).split(PERF_GATE_LINE).length, 2, "夹具锚点：会话门正则行");
  const h = harness(t, { domains: { [PERF_FILE]: PERF_WIDE } });
  assert.equal(h.group("performance").state, "DISABLED", "会话门被改宽的候选在健康检查处拒绝上线");
  assert.equal(h.group("git").state, "ACTIVE", "健康失败只停用本组");
});

/* ---------- issue #926 T3：同一文档不重复传输 overlay ----------
 * dom-ready 与 did-finish-load 都会调 injectOverlay；第二次的 6.4MB 脚本执行到开头就返回。
 * 主进程按 wc.id 记账：本文档的注入在途或已成功 → 非热更时只补推、不再传脚本。
 * 窗口替身装上事件面并跳过挂钩时的首注入（isLoading），事件由用例手动触发；脚本传输按 sourceURL 尾标计数。 */
const overlayWindow = (h, { failFirst = false } = {}) => {
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  const transfers = [], base = wc.executeJavaScript;
  let failNext = failFirst;
  wc.executeJavaScript = async (js) => {
    const text = String(js);
    /* 记录注入事务：核心串（sourceURL 标记）；按需主题交付后不再有任何独立引擎串，
     * 旧指纹（window.RaxThemeEngine = {）保留在匹配里用于断言它不再出现。 */
    if (text.includes("//# sourceURL=zusage-overlay.js") || text.includes("window.RaxThemeEngine = {")) {
      transfers.push(text);
      if (failNext) { failNext = false; throw new Error("injection failed"); }
    }
    return base(text);
  };
  h.emitApp("web-contents-created", {}, wc);
  const fire = (ev) => { for (const fn of handlers.get(ev) || []) fn(); };
  return { wc, fire, transfers };
};

test("[overlay] dom-ready and did-finish-load back to back transfer the script once, and both still push plugin state", async (t) => {
  const h = harness(t);
  const w = overlayWindow(h);
  w.fire("dom-ready"); w.fire("did-finish-load");   // 连发：第二个事件到达时第一次注入还在途
  await h.flush();
  assert.equal(w.transfers.length, 1, "同一文档只传一次脚本");
  assert.equal(w.wc.stateFrames.length, 2, "跳过的第二次仍补推插件状态（.then() 里的推送保住）");
});

test("[overlay] a failed injection clears the record so the next load event transfers again", async (t) => {
  const h = harness(t);
  const w = overlayWindow(h, { failFirst: true });
  w.fire("dom-ready"); await h.flush();
  assert.equal(w.transfers.length, 1);
  w.fire("did-finish-load"); await h.flush();
  assert.equal(w.transfers.length, 2, "第一次失败后第二次照常传输");
});

test("[overlay] a main-frame navigation re-injects into the new document", async (t) => {
  const h = harness(t);
  const w = overlayWindow(h);
  w.fire("dom-ready"); await h.flush();
  assert.equal(w.transfers.length, 1);
  w.fire("did-navigate"); w.fire("dom-ready"); await h.flush();
  assert.equal(w.transfers.length, 2, "新文档重新注入");
});

test("[overlay] a hot reload (reload=true) always transfers, even for a document already injected", async (t) => {
  const h = harness(t);
  const w = overlayWindow(h);
  w.fire("dom-ready"); await h.flush();
  assert.equal(w.transfers.length, 1);
  /* 全面热更新 3.0：字节没变只变 mtime（touch／同字节重写）不再重载；要触发热更得真的换了内容 */
  h.state.mtimes[path.join(RT, "overlay.js")] = 9;
  h.api.hotTickBody(); await h.flush();
  assert.equal(w.transfers.length, 1, "字节没变只变 mtime：不重注入");
  h.state.overlay = mainRuntime.readRuntimeModule("overlay.js") + "\nwindow.__zuHotReloadProbe = 2;\n";
  h.state.mtimes[path.join(RT, "overlay.js")] = 10;   // 资产换了新内容：热更节拍重注入
  h.api.hotTickBody(); await h.flush();
  assert.equal(w.transfers.length, 2, "热更路径照旧传输");
  assert.ok(w.transfers[1].includes("__zusageDispose"), "热更带清理前缀");
  assert.ok(w.transfers[1].includes("window.__zuHotReloadProbe = 2;"), "传的是新内容");
});

test("[theme] 按需交付：能力标记 protocol 2／hostApi 1／channel 真值，native 冷启动零主题执行，域缺席不下发标记", async (t) => {
  const overlay = mainRuntime.readRuntimeModule("overlay.js");
  const h = harness(t);
  assert.equal(h.group("theme").state, "ACTIVE", "主题域在未配置信任根下照常装配（通道未配置≠域停用）");
  const w = overlayWindow(h);
  w.fire("dom-ready"); await h.flush();
  /* native（缺省配置）：核心串只有一串，任何主题包／旧引擎串都不再由冷层交付。 */
  assert.equal(w.transfers.length, 1, "native 冷启动只有核心一串");
  assert.ok(w.transfers[0].includes(overlay), "核心串含 overlay.js 全文");
  assert.ok(!w.transfers[0].includes("window.RaxThemeEngine = {"), "旧引擎串不再出现");
  assert.deepEqual(w.wc.stateFrames[w.wc.stateFrames.length - 1].themeEngine, { protocol: 2, hostApi: 1, channel: false },
    "夹具缺省信任根是未配置态：能力标记下发但 channel=false（specs §8.6）");
  /* 信任文件就绪（形状完整、非占位非 test）：channel 翻真。 */
  const trusting = harness(t, { themeTrustModule: { schema: 1, channel: "stable",
    sources: [{ id: "github", redirectHosts: ["objects.githubusercontent.com"],
      catalog: "https://github.com/example/raxbox-themes/releases/download/themes-catalog/<channel>.json",
      objects: "https://github.com/example/raxbox-themes/releases/download/themes-objects/<assetName>" }], test: false } });
  assert.equal(trusting.group("theme").state, "ACTIVE");
  const tw = overlayWindow(trusting);
  tw.fire("dom-ready"); await trusting.flush();
  assert.deepEqual(tw.wc.stateFrames[tw.wc.stateFrames.length - 1].themeEngine, { protocol: 2, hostApi: 1, channel: true },
    "信任文件就绪：channel=true");
  /* 形状齐全但带占位／test 标记的信任根：一律按通道未配置处理（specs §4.3）。上面两条分别只钉了「形状残缺的占位根」
   * 与「生产根」，判定条件被删掉时都不会红（2026-12-17 PR #976 变异复核）。 */
  const shaped = { schema: 1, channel: "stable", test: false,
    sources: [{ id: "github", redirectHosts: ["objects.githubusercontent.com"],
      catalog: "https://github.com/example/raxbox-themes/releases/download/themes-catalog/<channel>.json",
      objects: "https://github.com/example/raxbox-themes/releases/download/themes-objects/<assetName>" }] };
  for (const flag of ["placeholder", "test"]) {
    const flagged = harness(t, { themeTrustModule: Object.assign({}, shaped, { [flag]: true }) });
    const fw = overlayWindow(flagged);
    fw.fire("dom-ready"); await flagged.flush();
    assert.deepEqual(fw.wc.stateFrames[fw.wc.stateFrames.length - 1].themeEngine, { protocol: 2, hostApi: 1, channel: false },
      flag + ": true 的信任根：channel=false");
  }
  /* 形状齐全但源是 http（非 https）：冷层形状检查即拒，通道不开——这条防线独立于域内 pUrl 的兜底过滤。 */
  const insecure = harness(t, { themeTrustModule: { schema: 1, channel: "stable", test: false,
    sources: [{ id: "github", redirectHosts: [],
      catalog: "http://github.com/example/raxbox-themes/releases/download/themes-catalog/<channel>.json",
      objects: "http://github.com/example/raxbox-themes/releases/download/themes-objects/<assetName>" }] } });
  const iw = overlayWindow(insecure);
  iw.fire("dom-ready"); await insecure.flush();
  assert.deepEqual(iw.wc.stateFrames[iw.wc.stateFrames.length - 1].themeEngine, { protocol: 2, hostApi: 1, channel: false },
    "http 源的信任根：channel=false（形状层拒绝）");
  /* 仓库里的信任根是生产值（2026-12-17 配置，发布源见 docs/theme-packages.md §4）：同一套形状规则下通道打开——
   * 它退回占位／test 态时这条断言红。只核对能力标记，不发任何请求（下载链由 tests/theme-assets-*.test.cjs 用注入通道验）。 */
  const live = harness(t, { themeTrustModule: require(path.join(mainRuntime.ROOT, "theme-trust.cjs")) });
  const lw = overlayWindow(live);
  lw.fire("dom-ready"); await live.flush();
  assert.deepEqual(lw.wc.stateFrames[lw.wc.stateFrames.length - 1].themeEngine, { protocol: 2, hostApi: 1, channel: true },
    "仓库信任根（生产值）：channel=true");
  /* 主题域缺席：不广告能力，浮层保持零动作。 */
  const missing = harness(t, { domains: { "domain-theme.cjs": null } });
  const m = overlayWindow(missing);
  m.fire("dom-ready"); await missing.flush();
  assert.equal(m.wc.stateFrames[m.wc.stateFrames.length - 1].themeEngine, undefined, "主题域缺席：不下发能力标记");
});
