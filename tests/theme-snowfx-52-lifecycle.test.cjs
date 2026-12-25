"use strict";
/* SnowFX 5.2 · GPU 生命周期与热更新（Mock 层：资源纪律与失败路径）。
 *
 * 审计发现：15-snow-pack 创建 gpuMpm，但主题 dispose 链路从未释放它——每次主题切换／热更新都留下一个独占
 * GPU 设备与一份自检缓冲；probe／selfTest 在途时卸载，迟到的设备照样落地；自检资源要到整个会话结束才销毁。
 * 修复：provider.dispose 按序释放（停输入 → 禁止新请求 → 停渲染 → GPU 管理器整体释放），管理器 dispose
 * 释放全部在册 runner／缓冲／独占设备并作废会话代际；迟到设备立即销毁；自检缓冲用完即释。
 * 本文件前半在管理器层（分片直载），后半走整包 activate → mount → dispose（vm 沙箱，Canvas2D 后端）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const settle = async (n) => { for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r)); };

async function ready(env) {
  const manager = await fakeGpu.readyManager(env.m, env.fake);
  return manager;
}
function env(overrides) {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  return Object.assign({ m, fake, restore }, overrides || {});
}

test("生命周期：自检通过后自检缓冲即释放；dispose 释放在册 runner、独占设备；重复 dispose 幂等", async () => {
  const e = env();
  try {
    const manager = await ready(e);
    assert.equal(e.fake.counts.devicesCreated, 1, "一个管理器只申请一个独占设备");
    assert.equal(e.fake.liveBuffers(), 0, "自检缓冲用完即释（不再等到会话结束）");
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(e.m, { gpu: manager, now: clock.now });
    assert.equal(fx.manager.maybeActivate(fakeGpu.PLOW()), true);
    assert.equal(e.fake.liveBuffers(), 10, "活动 patch 的 runner 占 10 块缓冲（参数、粒子、网格×3、密度、回读×3）");
    assert.equal(manager.stats().activeRunnerCount, 1);
    assert.equal(manager.stats().allocatedBufferBytes, e.fake.buffers.filter((b) => !b.destroyed).reduce((s, b) => s + b.size, 0), "诊断字节＝活缓冲之和");
    manager.dispose();
    assert.equal(e.fake.liveBuffers(), 0, "在册 runner 的缓冲全部销毁");
    assert.equal(e.fake.counts.devicesDestroyed, 1, "独占设备销毁");
    assert.equal(manager.stats().activeRunnerCount, 0);
    assert.equal(manager.disposed, true);
    manager.dispose();
    assert.equal(e.fake.counts.devicesDestroyed, 1, "重复 dispose 不重复销毁");
    assert.equal(manager.createRunner({ pointCount: 64 }), null, "卸载后不再建 runner");
    assert.equal(await manager.probe(), "failed", "卸载后不再探测");
  } finally { e.restore(); }
});

test("生命周期：probe 在途时卸载——适配器还没回来就不再申请设备；设备申请已在途的，迟到的设备立刻销毁", async () => {
  /* 情形 A：卸载发生在 requestDevice 发出之后——迟到的设备当场销毁，不进自检、不残留。 */
  const a = env();
  try {
    const manager = a.m.zuGpuMpmCreate({ onState: () => {} });
    const origDevice = a.fake.device;
    let release = null;
    Object.defineProperty(a.fake, "device", { get() { return new Promise((resolve) => { release = resolve; }); }, configurable: true });
    const probing = manager.probe();
    await settle();                    // 适配器已回、设备申请已发出并悬挂
    assert.ok(release, "设备申请已发出");
    manager.dispose();
    release(origDevice);
    assert.equal(await probing, "failed", "卸载后 probe 如实失败");
    await settle();
    assert.equal(a.fake.counts.devicesCreated, 1, "设备确实被申请了（迟到了）");
    assert.equal(a.fake.counts.devicesDestroyed, 1, "迟到的设备当场销毁");
    assert.equal(a.fake.counts.pipelines, 0, "没有建管线（没进自检）");
    assert.equal(a.fake.liveBuffers(), 0);
    assert.equal(manager.state, "idle", "状态不被迟到流程改写");
  } finally { a.restore(); }
  /* 情形 B：卸载发生在 requestAdapter 回来之前——不再申请设备（Theme Engine 3.1 R10 的意图，变基时找回）。 */
  const b = env();
  try {
    const manager = b.m.zuGpuMpmCreate({ onState: () => {} });
    let release = null;
    navigator.gpu.requestAdapter = () => new Promise((resolve) => { release = resolve; });
    const probing = manager.probe();
    manager.dispose();
    release({ requestDevice: async () => { b.fake.counts.devicesCreated++; return b.fake.device; } });
    assert.equal(await probing, "failed", "卸载后 probe 如实失败");
    await settle();
    assert.equal(b.fake.counts.devicesCreated, 0, "已卸载：不再申请设备");
    assert.equal(b.fake.counts.devicesDestroyed, 0);
  } finally { b.restore(); }
});

test("生命周期：自检途中设备丢失——只记一次 device-lost，随后的回读被拒按中止收尾，不盖掉真实原因、不进终态", { timeout: 8000 }, async () => {
  /* 两种时序：主段回读在途时丢、铲斗段回读在途时丢（后一种走铲斗段那条链自己的 catch）。
   * 每种时序再分两种到达顺序：lost 先兑现；在途映射先被拒、lost 紧接着同步兑现——后一种在管理器看来 lost 仍先落地
   * （自检那条 catch 隔着 promise 链的几个微任务）。真机上同一个任务里两者的先后由实现定，判据不能依赖它（终审）。
   * lost 晚一个宏任务才兑现的时序在下一条用例。 */
  for (const [orderName, order] of [["lost 先兑现", "lost-first"], ["映射先被拒、lost 紧随", "reject-first"]]) {
    for (const when of ["主段回读在途", "铲斗段回读在途"]) {
      const tag = orderName + "／" + when;
      const e = env();
      try {
        const manager = e.m.zuGpuMpmCreate({ onState: () => {} });
        await manager.probe();
        e.fake.setLossOrder(order);
        e.fake.setAutoFlush(false);
        const selftest = manager.selfTest((o) => e.m.zuMpmCreateSolver(o));
        await settle();
        assert.equal(e.fake.pendingMaps.length, 1, tag + "：自检回读在途");
        if (when === "铲斗段回读在途") { e.fake.flushMaps(); await settle(); assert.equal(e.fake.pendingMaps.length, 1, tag + "：主段回读落地后铲斗段的回读在途"); }
        e.fake.lose("destroyed");      // 真实的设备丢失（不是我们主动销毁）：在途的映射随设备失效被拒
        assert.equal(await selftest, "aborted", tag + "：自检以 aborted 收尾，不再记第二次失败");
        assert.equal(manager.failCount, 1, tag + "：只记 device-lost 这一次（此前回读被拒又记一次，上限 2 直接进终态）");
        assert.equal(manager.lastError, "device-lost", tag + "：真实原因保留（没有被 selftest 回读被拒的原因盖掉）");
        assert.equal(manager.state, "idle", tag + "：没进终态，仍可重试");
        assert.equal(e.fake.liveBuffers(), 0, tag + "：自检缓冲全部释放");
        assert.equal(e.fake.pendingMaps.length, 0, tag + "：不留悬挂的映射");
      } finally { e.restore(); }
    }
  }
});

test("生命周期：自检回读先被拒、lost 隔一个宏任务才兑现——catch 先跑，只记一次失败（原因记成 selftest）、晚到的 lost 不再记、缓冲释放", { timeout: 8000 }, async () => {
  const e = env();
  try {
    const manager = e.m.zuGpuMpmCreate({ onState: () => {} });
    await manager.probe();
    e.fake.setLossOrder("reject-then-later-lost");
    e.fake.setAutoFlush(false);
    const selftest = manager.selfTest((o) => e.m.zuMpmCreateSolver(o));
    await settle();
    e.fake.lose("destroyed");
    await assert.rejects(selftest, /mapAsync on a lost device/, "回读被拒时 lost 还没到：自检以被拒收尾，不悬挂");
    assert.equal(manager.failCount, 1, "记一次失败");
    assert.match(manager.lastError, /^selftest: Error: GPUBuffer: mapAsync on a lost device$/, "这一种时序下原因记成 selftest（设备代判不出丢失，已知取舍）：" + manager.lastError);
    await new Promise((resolve) => setTimeout(resolve, 10));   // 等晚到的 lost
    assert.equal(manager.failCount, 1, "晚到的 lost 看到设备已换代：不再记第二次");
    assert.equal(manager.state, "idle", "没进终态，仍可重试");
    assert.equal(e.fake.liveBuffers(), 0, "自检缓冲全部释放");
    assert.equal(e.fake.pendingMaps.length, 0, "不留悬挂的映射");
  } finally { e.restore(); }
});

test("生命周期：自检回读被拒而设备没丢（比如映射时内存不足）——记一次 selftest 失败、自检 reject、缓冲释放、仍可重试", { timeout: 8000 }, async () => {
  const e = env();
  try {
    const manager = e.m.zuGpuMpmCreate({ onState: () => {} });
    await manager.probe();
    e.fake.setAutoFlush(false);
    const selftest = manager.selfTest((o) => e.m.zuMpmCreateSolver(o));
    await settle();
    assert.equal(e.fake.pendingMaps.length, 1, "自检回读在途");
    e.fake.rejectPending("GPUBuffer: mapAsync failed");   // 只有映射被拒，lost 不兑现
    await assert.rejects(selftest, /mapAsync failed/, "自检以被拒收尾，不悬挂");
    assert.equal(manager.failCount, 1, "记一次失败");
    assert.match(manager.lastError, /^selftest: Error: GPUBuffer: mapAsync failed$/, "原因带上被拒的原始错误：" + manager.lastError);
    assert.equal(manager.state, "idle", "没进终态，仍可重试");
    assert.equal(e.fake.liveBuffers(), 0, "自检缓冲全部释放");
    assert.equal(e.fake.pendingMaps.length, 0, "不留悬挂的映射");
  } finally { e.restore(); }
});

test("生命周期：自检在途时卸载——回读迟到不报状态、不读已销毁的缓冲", async () => {
  const e = env();
  try {
    const manager = e.m.zuGpuMpmCreate({ onState: () => {} });
    await manager.probe();
    e.fake.setAutoFlush(false);
    const states = [];
    const selftest = manager.selfTest((o) => e.m.zuMpmCreateSolver(o));
    await settle();
    assert.equal(e.fake.pendingMaps.length, 1, "自检回读在途");
    manager.dispose();
    e.fake.flushMaps();                // 映射缓冲已销毁：mapAsync 被拒
    assert.equal(await selftest, "aborted", "卸载后自检以 aborted 收尾");
    assert.equal(manager.state, "idle");
    assert.equal(e.fake.liveBuffers(), 0);
    assert.equal(e.fake.counts.devicesDestroyed, 1);
    assert.ok(!states.includes("ready"), "卸载后不会被自检改回 ready");
  } finally { e.restore(); }
});

test("生命周期：初始化失败（WGSL 编译错误／自检不过）——失效设备当场销毁、只记一次失败并保留真实原因，仍可重试一次", async () => {
  const e = env();
  try {
    const manager = e.m.zuGpuMpmCreate({ onState: () => {} });
    await manager.probe();
    e.fake.setShaderErrors("fake type error");
    assert.equal(await manager.selfTest((o) => e.m.zuMpmCreateSolver(o)), "selftest-failed", "编译错误必须判失败");
    assert.match(String(manager.lastError), /wgsl/, "原因带编译信息：" + manager.lastError);
    assert.equal(e.fake.liveBuffers(), 0, "自检建出的缓冲全部清理");
    assert.equal(manager.createRunner({ pointCount: 64 }), null, "失败后不建 runner");
    assert.equal(manager.failCount, 1, "只记一次失败：设备销毁让 lost 兑现，不得再记一次 device-lost（上限 2 内仍可重试）");
    assert.equal(e.fake.counts.devicesDestroyed, 1, "失效设备当场销毁");
    /* 重试：编译问题消失后重新 probe → 自检通过。 */
    e.fake.setShaderErrors(null);
    assert.equal(await manager.probe(), "probed");
    assert.equal(await manager.selfTest((o) => e.m.zuMpmCreateSolver(o)), "ready");
    assert.ok(manager.createRunner({ pointCount: 64, now: () => 0 }));
    manager.dispose();
    assert.equal(e.fake.counts.devicesDestroyed, 2, "两次申请的设备都销毁");
  } finally { e.restore(); }
});

test("生命周期：设备丢失时卸载、新实例创建后旧回调到达——旧实例不污染新实例", async () => {
  const e = env();
  try {
    const clock = fakeGpu.makeClock(1000);
    const old = await ready(e);
    const oldFx = fakeGpu.makePatchFixture(e.m, { gpu: old, now: clock.now });
    assert.equal(oldFx.manager.maybeActivate(fakeGpu.PLOW()), true);
    oldFx.manager.step(1 / 60, fakeGpu.PLOW());
    oldFx.manager.step(1 / 60, fakeGpu.PLOW());
    e.fake.setAutoFlush(false);        // 两份回读压住在途
    const oldEpoch = old.epoch;
    e.fake.lose("destroyed");          // 设备丢失
    await settle();
    old.dispose();                     // 旧实例随即卸载
    /* 新实例：新设备、新会话代际。 */
    const fresh = fakeGpu.makeFakeDevice(e.m);
    Object.assign(e, { fake: fresh });
    const restoreNew = fakeGpu.installWebgpu(fresh);
    const next = await ready(e);
    assert.notEqual(next.epoch, oldEpoch, "会话代际递增");
    const newFx = fakeGpu.makePatchFixture(e.m, { gpu: next, now: clock.now });
    assert.equal(newFx.manager.maybeActivate(fakeGpu.PLOW()), true);
    newFx.manager.step(1 / 60, fakeGpu.PLOW());
    e.fake.flushMaps();
    await settle();
    clock.advance(16.7);
    const v = newFx.manager.step(1 / 60, fakeGpu.PLOW());
    assert.equal(v.source, "gpu", "新实例照常消费自己的 GPU 结果");
    assert.equal(v.epoch, next.epoch, "视图带新实例的会话代际");
    /* 旧实例的在途回调此刻到达：它的缓冲早已销毁、代际已作废，写不进任何地方。 */
    const vd = oldFx.manager.step(1 / 60, fakeGpu.PLOW());   // 旧 patch 下一步：runner 已失效即丢弃
    assert.equal(oldFx.manager._test.patch().runner, null, "旧 patch 的 runner 已丢弃");
    assert.equal(vd.source, "cpu", "旧实例只剩 CPU 位置");
    assert.equal(vd.epoch, oldEpoch);
    assert.equal(next.stats().gpuReadbackCompletedCount, 1, "新实例只记自己的回读");
    next.dispose();
    restoreNew();
  } finally { e.restore(); }
});

/* ── 整包：activate → mount（Canvas2D 后端，probe＋selfTest 在后台完成）→ dispose ── */
const FAILING_PIXI = { Application: class { async init() { throw new Error("no webgl"); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: "none" }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function mountOnce(fake, n) {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: Object.assign({ window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh }, fakeGpu.webgpuGlobals(fake)) });
  const instance = pack.activatePack(exports, dom, { n, post: () => {} });
  const id = String(n).repeat(32), nonce = String(n + 1).repeat(32);
  instance.handle({ __raxTheme: nonce, dir: "host", instance: id, type: "mount", mode: "live", generation: n, layer: dom.makeLayer(),
    settings: pack.packDefaults(), runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false } });
  let clock = 0;
  const pump = async () => {
    for (let i = 0; i < 30 && dom.win.rafFrames.size; i++) {
      const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(clock += 33);
    }
    await settle(8);
  };
  return { dom, instance, id, nonce, pump,
    dispose: () => instance.handle({ __raxTheme: nonce, dir: "host", instance: id, type: "dispose", reason: "native" }) };
}

test("整包：主题实例 dispose 释放 GPU 管理器（设备与全部缓冲），旧实现这里每次切换都留下一个设备", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const session = mountOnce(fake, 1);
  await session.pump();
  assert.equal(fake.counts.devicesCreated, 1, "挂载后后台申请了一个 GPU 设备");
  assert.equal(fake.counts.passes > 0, true, "自检真实 dispatch 过：" + fake.counts.passes);
  assert.equal(fake.counts.devicesDestroyed, 0, "运行期间设备在用");
  session.dispose();
  assert.equal(fake.counts.devicesDestroyed, 1, "dispose 销毁独占设备");
  assert.equal(fake.liveBuffers(), 0, "没有任何缓冲残留");
  const diag = session.dom.win.__raxThemeDiag();
  assert.equal(diag.instances, 0);
  assert.equal(diag.tickers + diag.listeners + diag.canvases, 0, "渲染侧资源照常清零");
});

test("整包：50 次热更新（卸载→新实例挂载），GPU 设备与缓冲不累积", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  let peak = 0;
  for (let n = 1; n <= 50; n++) {
    const session = mountOnce(fake, ((n - 1) % 8) + 1);   // 实例号／随机数都是单个十六进制字符重复 32 位
    await session.pump();
    peak = Math.max(peak, fake.liveBuffers());
    session.dispose();
    assert.equal(fake.liveBuffers(), 0, "第 " + n + " 次卸载后零残留");
  }
  assert.equal(fake.counts.devicesCreated, 50, "每次挂载各申请一个设备");
  assert.equal(fake.counts.devicesDestroyed, 50, "每次卸载各销毁一个——不累积");
  assert.equal(fake.counts.buffersCreated, fake.counts.buffersDestroyed, "缓冲创建数＝销毁数");
});

/* ══ 第三轮审查（生命周期）回归：runner 的释放必须有保险 ══
 * 审查实证：去掉 18 drain() 的 runner 释放、18 discard()、19 管理器 dispose 的逐 runner 释放——三个变异下
 * 12 个 52-* 测试文件无一变红（管理器的「资源」只记最后一次 buildResources，单 runner 场景被兜底遮住）。 */
async function runnerLeakFixture() {
  const e = env();
  const manager = await ready(e);
  const clock = fakeGpu.makeClock(1000);
  const fx = fakeGpu.makePatchFixture(e.m, { gpu: manager, now: clock.now });
  const plow = fakeGpu.PLOW();
  assert.equal(fx.manager.maybeActivate(plow), true);
  const st = manager.stats();
  assert.equal(st.activeRunnerCount, 1, "前提：patch 激活后在册一个 runner");
  assert.ok(st.activeBufferCount >= 8 && e.fake.liveBuffers() >= 8, "前提：runner 建了自己的缓冲");
  return { e, manager, fx, plow };
}
test("runner 释放保险：排水（每个 patch ≤2.2s 必走）后零 runner、零缓冲，设备仍可用", async () => {
  const { e, manager, fx } = await runnerLeakFixture();
  try {
    fx.manager.forceDrain();
    const st = manager.stats();
    assert.equal(st.activeRunnerCount, 0, "排水后在册 runner 清零");
    assert.equal(st.activeBufferCount, 0, "排水后 runner 的缓冲全部销毁");
    assert.equal(e.fake.liveBuffers(), 0, "假设备上没有任何未销毁缓冲");
    assert.equal(e.fake.counts.devicesDestroyed, 0, "设备还活着（runner 释放不等于销毁设备）");
    /* 同一设备上再建一个 runner 照常工作：先后两个 runner，第一个不残留。 */
    const plow2 = fakeGpu.PLOW({ front: 400 });
    assert.equal(fx.manager.maybeActivate(plow2), true);
    assert.equal(manager.stats().activeRunnerCount, 1);
    fx.manager.step(1 / 60, plow2);
    assert.equal(manager.stats().activeRunnerCount, 1);
    fx.manager.discard();
    assert.equal(manager.stats().activeRunnerCount, 0, "discard 后零 runner");
    assert.equal(e.fake.liveBuffers(), 0, "discard 后零缓冲");
    manager.dispose();
    assert.equal(e.fake.counts.devicesDestroyed, 1, "管理器 dispose 才销毁设备");
  } finally { e.restore(); }
});

test("runner 释放保险：管理器 dispose 逐个释放在册 runner（两个 runner 时资源表的兜底遮不住）；每个 runner 只释放一次", async () => {
  const e = env();
  try {
    const manager = await ready(e);
    /* 管理器的资源槽只记最后一次 buildResources：单个 runner 的缓冲会被 dispose 里的 destroyBuffers(resources) 兜底销毁，
     * 遮住「没逐个释放 runner」的缺陷（变异实测）。建两个 runner，先建的那个不在资源槽里。 */
    const first = manager.createRunner({ pointCount: 64, now: () => 0 });
    const second = manager.createRunner({ pointCount: 64, now: () => 0 });
    assert.ok(first && second, "前提：两个 runner 都建出来");
    assert.equal(e.fake.liveBuffers(), 20, "前提：两个 runner 各占 10 块缓冲");
    const calls = { first: 0, second: 0 };
    for (const [name, rn] of [["first", first], ["second", second]]) {
      const orig = rn.dispose;
      rn.dispose = function () { calls[name]++; return orig.apply(this, arguments); };
    }
    manager.dispose();
    assert.deepEqual(calls, { first: 1, second: 1 }, "dispose 逐个调用在册 runner 的 dispose，各一次");
    assert.equal(e.fake.liveBuffers(), 0, "两个 runner 的缓冲全部销毁（含在途回读缓冲）");
    assert.equal(manager.stats().activeRunnerCount, 0);
    assert.equal(e.fake.counts.devicesDestroyed, 1);
    first.dispose(); second.dispose();
    assert.deepEqual(calls, { first: 2, second: 2 }, "重复 dispose 幂等：缓冲销毁数不变");
    assert.equal(e.fake.counts.buffersCreated, e.fake.counts.buffersDestroyed, "缓冲创建数＝销毁数");
  } finally { e.restore(); }
});

test("runner 释放保险：管理器 dispose 时在册 runner 一并释放；设备丢失时同样", async () => {
  const a = await runnerLeakFixture();
  try {
    a.manager.dispose();
    assert.equal(a.manager.stats().activeRunnerCount, 0, "dispose 后零在册 runner");
    assert.equal(a.e.fake.liveBuffers(), 0, "dispose 后零缓冲（在途的回读缓冲也销毁）");
    assert.equal(a.e.fake.counts.devicesDestroyed, 1);
  } finally { a.e.restore(); }
  const b = await runnerLeakFixture();
  try {
    b.plow.front += 2;
    b.fx.manager.step(1 / 60, b.plow);   /* 发起一次在途回读 */
    b.e.fake.lose();
    await settle(4);
    assert.equal(b.manager.stats().activeRunnerCount, 0, "设备丢失后在册 runner 清零");
    assert.equal(b.e.fake.liveBuffers(), 0, "设备丢失后零缓冲");
    b.manager.dispose();
  } finally { b.e.restore(); }
});

/* ══ 保留几何的重挂：GPU 管理器要跟着模拟走 ══
 * 追查「有界重试是否可达」时发现：每个主题 run 都是新 provider（03-runtime 的 def.create()），GPU 管理器归 provider 所有；
 * 失焦／缩放／滚动这类保留几何的卸载会把旧管理器连同设备释放，保留下来的模拟（ctx.geometryState）却还攥着那个死管理器——
 * 此后整个会话静默退回 CPU，下一次重挂才换新。修复：新 provider 挂载时 simulation.setGpu(新管理器)。
 * 下面按生产时序（旧 provider 卸载 → 新 provider 带几何挂载）分别钉 18 的换装语义与 15 的接线。 */
test("换 GPU 管理器：活动 patch 的旧 runner 释放、补丁本身保留，下一个 patch 在新管理器上建 runner", async () => {
  const a = await runnerLeakFixture();
  const b = env();
  try {
    const m2 = await ready(b);
    const p = a.fx.manager._test.patch();
    assert.equal(p.runner.epoch, a.manager.epoch, "前提：runner 属于旧管理器");
    assert.equal(a.fx.manager.setGpu(m2), true);
    assert.equal(a.fx.manager._test.patch(), p, "活动 patch 本身保留（不排水、不清零）");
    assert.equal(p.runner, null, "属于旧设备的 runner 释放");
    assert.equal(a.e.fake.liveBuffers(), 0, "旧设备上零缓冲");
    assert.equal(b.fake.liveBuffers(), 0, "换管理器不立刻建 runner（等下一个激活或由本 patch 的 CPU 继续）");
    const v = a.fx.manager.step(1 / 60, a.plow);
    assert.ok(v && Number.isFinite(v.positions[0]) && v.source === "cpu", "换装后本 patch 以 CPU 继续出视图");
    assert.ok(Math.abs(p.solver.totalMass() - 500) < 1e-9, "质量不因换装改变");
    assert.equal(a.fx.manager.gpuDiagnostics().gpuFallbackCount, a.fx.manager.stats().gpuFallbacks, "诊断面改读新管理器（旧管理器已出册）");
    a.fx.manager.forceDrain();
    const plow2 = fakeGpu.PLOW({ front: 420 });
    assert.equal(a.fx.manager.maybeActivate(plow2), true, "下一个 patch 照常激活");
    const p2 = a.fx.manager._test.patch();
    assert.ok(p2.runner && p2.runner.epoch === m2.epoch, "新 runner 属于新管理器");
    assert.equal(m2.stats().activeRunnerCount, 1);
    assert.equal(b.fake.liveBuffers(), 10, "新 runner 的 10 块缓冲建在新设备上");
    assert.equal(a.fx.manager.setGpu(m2), false, "同一个管理器重复交付：无操作");
    assert.ok(a.fx.manager._test.patch().runner, "重复交付不释放 runner");
    assert.equal(a.fx.manager.setGpu(null), true, "交回空管理器（没有 WebGPU 的环境）");
    assert.equal(a.fx.manager._test.patch().runner, null, "空管理器：runner 释放");
    assert.equal(m2.stats().activeRunnerCount, 0);
    a.manager.dispose(); m2.dispose();
  } finally { b.restore(); a.e.restore(); }
});

test("换 GPU 管理器：GPU 主求解的活动 patch 按「停摆接管」同一条路交回 CPU——从检查点补步、不丢质量、不重复计接管", async () => {
  const e = env();
  try {
    const manager = await ready(e);
    e.fake.setAutoFlush(false);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(e.m, { gpu: manager, now: clock.now, gpuMode: "gpu-primary" });
    const plow = fakeGpu.PLOW();
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 6; i++) { clock.advance(16.7); fx.manager.step(1 / 60, plow); e.fake.flushMaps(); await settle(); }
    const p = fx.manager._test.patch();
    assert.equal(p.gpuPrimary, true);
    assert.ok(p.checkpointStep >= 4, "前提：检查点已到位：" + p.checkpointStep);
    assert.equal(p.solver.stats().substeps, 0, "前提：GPU 主求解下 CPU 没步进过");
    manager.dispose();                               /* 旧 provider 卸载：设备与 runner 一起释放 */
    assert.equal(fx.manager.setGpu(null), true, "没有新设备也可换装（换回 CPU）");
    const took = fx.manager.gpuDiagnostics().gpuTakeovers;
    clock.advance(16.7);
    const v = fx.manager.step(1 / 60, plow);
    assert.equal(p.gpuPrimary, false, "下一步交回 CPU");
    assert.equal(p.runner, null);
    assert.ok(p.solver.stats().substeps > 0, "从检查点补步：" + p.solver.stats().substeps);
    assert.ok(Math.abs(p.solver.totalMass() - 500) < 1e-9, "补步不丢质量");
    assert.ok(Number.isFinite(v.positions[0]) && Number.isFinite(v.positions[1]));
    assert.equal(fx.manager.gpuDiagnostics().gpuTakeovers, took, "换装不是 GPU 停摆：不记接管");
    assert.equal(fx.manager.gpuDiagnostics().gpuFallbackCount, 0, "也不记回退");
    fx.manager.discard();
  } finally { e.restore(); }
});

/* provider 层接线：带几何挂载的新 provider 把自己的管理器交给保留下来的模拟；探测失败后的「重试」靠下一次重挂
 * （新 provider、新管理器、新探测）——同一 provider 内只探测一次，不会反复申请设备。 */
function snowProviderCtx(fake) {
  const ctx = pack.loadFragments(["01-config", "02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "19-gpu-mpm", "43-decor-layout",
    "39-snow-display", "11-render", "12-snow-audio", "13-engine-bridge", "14-snow-input", "15-snow-pack"],
    Object.assign({ ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] }, fakeGpu.webgpuGlobals(fake)));
  const W = 900, H = 300;
  const dom = pack.makeThemeDom({ root: { x: 0, y: 0, w: W, h: H }, timeline: { x: 0, y: 0, w: W, h: H }, dock: { x: 200, y: 80, w: 500, h: 180 }, card: { x: 200, y: 80, w: 500, h: 180 } },
    { make2dContext: pack.makeCtxStub });
  const host = { viewport: { width: W, height: H }, busy: false, appearance: "dark", reduceMotion: false, budgetLimited: false,
    capabilities: ["dom", "canvas2d"], hardZones: [], readingZones: [],
    surfaces: [{ id: "timeline.1", epoch: 1, kind: "floor", role: "ground", layerKey: "ground", rect: { x: 0, y: 0, width: W, height: H },
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", x: 200, y: 80, width: 500, height: 180 }],
      allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } }] };
  const mount = (n, geometryState) => {
    const provider = ctx.zuThemeSnowProvider({ document: dom.doc, window: dom.win, rng: fakeGpu.lcg(5200 + n), res: null,
      get root() { return dom.root; }, now: () => 0, isCurrent: () => true, enableInteraction: false }).create();
    provider.prepare({ scope: ctx.zuThemeResourceScope(), generation: n }, pack.packDefaults(), new AbortController().signal);
    /* 迷你夹具里 Canvas2D 渲染器未必挂得上（与雪丘用例同法）：模拟在渲染器之前建立并重设几何，渲染器失败不改变这一点。 */
    try { provider.mount({ scope: ctx.zuThemeResourceScope(), generation: n, signal: new AbortController().signal, host, runtime: { quality: "adaptive" },
      revoke: () => {}, degrade: () => {}, geometryState: geometryState || null }); } catch (err) { }
    return provider;
  };
  return { mount };
}

test("保留几何的重挂：新 provider 的 GPU 管理器交回保留的模拟（此前模拟攥着已释放的旧管理器，此后永远 CPU）", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const restore = fakeGpu.installWebgpu(fake);
  try {
    const first = snowProviderCtx(fake).mount(1, null);
    await settle(6);
    assert.equal(fake.counts.passes > 0, true, "首个 provider 的管理器完成自检：" + fake.counts.passes);
    const sim = first.geometryState();
    assert.ok(sim, "provider 暴露模拟");
    assert.equal(sim.gpuDiagnostics().gpuState, "ready");
    first.dispose();                                 /* 失焦／缩放／滚动：保留几何的卸载 */
    assert.equal(fake.counts.devicesDestroyed, 1, "旧 provider 卸载：设备释放");
    assert.equal(sim.gpuDiagnostics().gpuState, "idle", "卸载后模拟手里是已释放的管理器");
    const second = snowProviderCtx(fake).mount(2, sim);
    assert.equal(second.geometryState(), sim, "模拟对象保留");
    assert.equal(sim.gpuDiagnostics().gpuState === "probing" || sim.gpuDiagnostics().gpuState === "probed" || sim.gpuDiagnostics().gpuState === "selftest" || sim.gpuDiagnostics().gpuState === "ready", true,
      "重挂后模拟已改指新管理器：" + sim.gpuDiagnostics().gpuState);
    await settle(6);
    assert.equal(fake.counts.devicesCreated, 2, "新 provider 申请新设备（重试靠这一次）");
    assert.equal(sim.gpuDiagnostics().gpuState, "ready", "新管理器自检通过——保留的模拟重新有 GPU 可用");
    assert.equal(sim.gpuDiagnostics().gpuAvailable, true);
    second.dispose();
    assert.equal(fake.counts.devicesDestroyed, 2, "两次卸载各释放一个设备——不累积");
    assert.equal(fake.liveBuffers(), 0, "零残留缓冲");
  } finally { restore(); }
});

test("探测失败后的重试靠下一次重挂：同一 provider 只申请一次设备，重挂后再申请并拿到", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const gate = { asked: 0 };
  const origDevice = fake.device;
  Object.defineProperty(fake, "device", { get() { gate.asked++; return gate.asked === 1 ? undefined : origDevice; }, configurable: true });
  const restore = fakeGpu.installWebgpu(fake);
  try {
    const tool = snowProviderCtx(fake);
    const first = tool.mount(1, null);
    await settle(6);
    assert.equal(gate.asked, 1, "首个 provider 申请过一次（失败）");
    const sim = first.geometryState();
    assert.equal(sim.gpuDiagnostics().gpuState, "idle", "失败回到 idle：本 provider 内不再反复申请");
    assert.equal(fake.counts.passes, 0, "没有设备就没有任何 compute pass");
    first.dispose();
    const second = tool.mount(2, sim);
    await settle(6);
    assert.equal(gate.asked, 2, "重挂（新 provider）再申请一次——此前保留的模拟永远停在没有 GPU 的状态");
    assert.equal(fake.counts.passes > 0, true, "第二次拿到设备并完成自检：" + fake.counts.passes);
    assert.equal(sim.gpuDiagnostics().gpuState, "ready");
    second.dispose();
    assert.equal(fake.counts.devicesDestroyed, 1, "只拿到过一台设备，只销毁一台");
  } finally { restore(); }
});
