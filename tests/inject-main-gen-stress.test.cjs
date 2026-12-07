"use strict";
/* 混合换代资源基线（验收矩阵「重复 20/100 次成功/失败混合代际切换」）：同一进程里反复换代，成功与失败
 * （语法坏、健康坏、文件缺失）混合。断言口径：
 * - 成功轮：代号恰等于成功次数、旧代资源账本归零；
 * - 失败轮：域保持 ACTIVE、代号单调不减（健康坏走回滚会消耗代号——回滚重建也是一代，这本身是账本的真话）；
 * - 进程级资源不漂移：定时器表、内核 interval 数、死代 watcher 全部关闭、子进程不积压、句柄与内存有界。
 * 夹具与判别口径与 tests/inject-main-runtime.test.cjs 同源（tests/helpers/kernel-fixture.cjs）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { harness, REAL, RT, CAP_LINE, HEALTH_LINE } = require("./helpers/kernel-fixture.cjs");
assert.equal(REAL.split(HEALTH_LINE).length, 2, "夹具锚点：git 健康探针行");
assert.equal((REAL.match(/const GIT_FILES_CAP = 60;/) || []).length, 1, "夹具锚点：明细帽 60");

const SYNTAX_SET = { "domain-git.cjs": REAL + "\n((" };                              // 静态守卫当场拒
const HEALTH_SET = { "domain-git.cjs": REAL.replace(HEALTH_LINE, "return false;") }; // 健康探针坏：装配后拒、走回滚
/* 「成功」样本每次都要真实变化：监督核对同字节部署去重（摘要相同不占新代号） */
const goodWith = (cap) => ({ "domain-git.cjs": REAL.replace(CAP_LINE, "const GIT_FILES_CAP = " + cap + ";") });

const ZERO_LEDGER = { timeouts: 0, intervals: 0, watchers: 0, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 };

function deployMissing(h, tag) {   // 清单在、规范路径读不到：装配失败、无快照可回退（比缺域文件更狠的一种坏）
  const manifest = { schema: 1, group: "git", transactionId: "git-missing-" + tag, epoch: Date.now() % 1e6,
    source: "dev", files: [{ name: "domain-git.cjs", sha256: "f".repeat(64) }] };
  h.files.set(path.join(RT, ".main-gen", "ready", "git.json"), JSON.stringify(manifest));
}

async function swapOnce(h, kind, cap, genBefore) {
  let isGood = false;
  if (kind === "good") {
    const texts = goodWith(cap);
    isGood = true;
    /* 夹具的 readFileSync 先查单域 state.domain 再查 domains 表：新字节两条都要写，否则被遮住 */
    h.state.domain = texts["domain-git.cjs"];
    h.deployGroup("git", texts);
  } else if (kind === "syntax") {
    h.state.domain = SYNTAX_SET["domain-git.cjs"];
    h.deployGroup("git", SYNTAX_SET);
  } else if (kind === "health") {
    h.state.domain = HEALTH_SET["domain-git.cjs"];
    h.deployGroup("git", HEALTH_SET);
  } else {
    deployMissing(h, genBefore);
  }
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("git");
  assert.equal(after.state, "ACTIVE", "混合换代后域回到 ACTIVE");
  if (isGood) {
    assert.equal(after.generation, genBefore + 1, "成功换代恰占一个新代号");
    assert.deepEqual(after.lastOutcome.oldResources, ZERO_LEDGER, "旧代释放后账本归零（无泄漏累积）");
  } else {
    assert.ok(after.generation >= genBefore, "失败轮代号单调不减（健康坏走回滚要耗两个：候选＋快照重建）");
  }
  return after;
}

function snapshot(h) {
  return {
    timers: h.timers.size,
    intervals: h.intervals.length,
    liveChildren: h.spawned.filter((p) => !p.killed && p.exitCode === undefined && p.closeCode === undefined).length,
    /* 只看 git 域的 watcher（/fixture/repo 前缀）：引导层另有三个进程级 watcher（pending zip、凭据目录、
     * db 目录），随进程存活、不随代释放，从基线起就是常数，不算泄漏面 */
    deadWatchers: h.watches.filter((w) => !w.closed && String(w.dir).startsWith("/fixture/repo")).length
      - h.group("git").resources.watchers,
    heap: process.memoryUsage().heapUsed,
    rss: process.memoryUsage().rss,
    handles: process._getActiveHandles().length,
  };
}

test("20 rounds of mixed good/broken generation switches keep every ledger at zero and the process flat", async (t) => {
  const h = harness(t);
  assert.equal(h.group("git").state, "ACTIVE");
  const baseline = snapshot(h);
  const pattern = ["good", "syntax", "good", "health", "good", "missing", "good", "syntax"];
  let gen = h.group("git").generation, cap = 60, goodRounds = 0;
  for (let round = 0; round < 20; round++) {
    const kind = pattern[round % pattern.length];
    if (kind === "good") { cap += 1; goodRounds += 1; }
    const after = await swapOnce(h, kind, cap, gen);
    gen = after.generation;
  }
  const end = snapshot(h);
  assert.equal(h.group("git").generation, gen);
  assert.ok(goodRounds >= 7, "20 轮里成功换代至少 7 次（模式 8 中取 20 个）：" + goodRounds);
  assert.equal(end.timers, baseline.timers, "20 轮后内核定时器表不增长（门控定时器随代清理）");
  assert.equal(end.intervals, baseline.intervals, "内核常驻 interval 不重复注册");
  assert.ok(end.heap - baseline.heap < 48 * 1024 * 1024,
    "堆增量 " + Math.round((end.heap - baseline.heap) / 1048576) + "MB < 48MB");
  console.log("[gen-stress] 20 轮混合换代基线：" + JSON.stringify({
    rounds: 20, generations: h.group("git").generation, timers: end.timers, intervals: end.intervals,
    deadWatchers: end.deadWatchers, liveChildren: end.liveChildren,
    heapDeltaMB: Math.round((end.heap - baseline.heap) / 1048576 * 10) / 10,
    handles: baseline.handles + "→" + end.handles, rssMB: Math.round(end.rss / 1048576),
  }));
});

test("100 rounds of mixed generation switches: the ledger stays at zero, nothing accumulates, the domain keeps serving", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  const baseline = snapshot(h);
  const pattern = ["good", "syntax", "good", "missing", "good", "health", "good", "syntax"];
  let gen = h.group("git").generation, cap = 60;
  for (let round = 0; round < 100; round++) {
    const kind = pattern[round % pattern.length];
    if (kind === "good") { cap += 1; }
    const after = await swapOnce(h, kind, cap, gen);
    gen = after.generation;
    if (round % 10 === 0) {
      // 换代间隙真实服务一轮：git tick 经在用代出数、回执到达（换代间隙服务不中断）
      wc.pushes.length = 0;
      h.api.gitTick(true, "tick-" + round, wc, "/fixture/repo").catch(() => { });
      await h.flush(3);
      assert.ok(wc.pushes.some((js) => js.includes("tick-" + round)),
        "第 " + (round + 1) + " 轮间隙：git tick 照常回执");
    }
  }
  const end = snapshot(h);
  assert.equal(h.group("git").state, "ACTIVE");
  assert.equal(end.timers, baseline.timers, "100 轮后内核定时器表不增长");
  assert.equal(end.intervals, baseline.intervals, "内核常驻 interval 不重复注册");
  assert.equal(end.liveChildren, baseline.liveChildren, "没有子进程积压");
  assert.ok(end.deadWatchers <= 0, "死代 watcher 全部关闭（泄漏即为正数）: " + end.deadWatchers);
  assert.ok(end.heap - baseline.heap < 64 * 1024 * 1024,
    "堆增量 " + Math.round((end.heap - baseline.heap) / 1048576) + "MB < 64MB");
  assert.ok(end.handles - baseline.handles <= 8,
    "活跃句柄增量有界：" + baseline.handles + " → " + end.handles);
  console.log("[gen-stress] 100 轮混合换代基线：" + JSON.stringify({
    rounds: 100, generations: gen, timers: end.timers, intervals: end.intervals,
    deadWatchers: end.deadWatchers, liveChildren: end.liveChildren,
    heapDeltaMB: Math.round((end.heap - baseline.heap) / 1048576 * 10) / 10,
    handles: baseline.handles + "→" + end.handles, rssMB: Math.round(end.rss / 1048576),
  }));
});
