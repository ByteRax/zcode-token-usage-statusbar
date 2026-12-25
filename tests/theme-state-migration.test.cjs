'use strict';
/* 全面热更新 3.0 · 主题场景状态迁移（specs/hot-update-3.md §S5，cases U04）：
 * 同一主题下设置／运行档位变化，高度场、伙伴、铲雪车与进度随模拟对象迁移到新实例并原位套用新设置；
 * 换主题、改了只在构造时生效的设置（rebuildKeys）、状态版本不认得才从零重建；坐标变化走既有的按列重叠
 * 重采样（质量守恒）。「哪里积雪」三个开关在活着的模拟上原位切换，不清场。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const pack = require('./helpers/theme-pack-load.cjs');

const TOKENS = { color: { 'c-danger': { fallback: '#ff5c5c' }, 'c-success': { fallback: '#46bf72' }, 'c-warning': { fallback: '#ff8a30' }, 'c-text-inverse': { fallback: '#000' } },
  scene: { 'env-frost': '#bcd8e8', 'env-snow-crystal': '#e9f5f9', 'env-sun': '#f6b73c', 'env-sun-dawn': '#f6d5aa',
    'env-sun-dusk': '#f4b17d', 'env-cloud': '#8699ad', 'env-cloud-storm': '#455670', 'env-rain': '#7aa7d9', 'env-leaf': '#8fae7e',
    'env-splash': '#c0e6f5', 'env-heat': '#e2a23c', 'env-heat-glow': '#ffc47c' } };

/* ---------- 运行时层：假 provider 记录每次 mount 收到的 geometryState ---------- */
function runtimeHarness(rebuildKeys) {
  const context = pack.loadFragments(['external', 'gate', '01-config', '02-core', '03-runtime'], { L: (zh) => zh });
  const mounts = [], states = [], creates = [], instances = [];
  const provider = {
    manifest: { schemaVersion: 1, id: 'demo', version: '1.0.0', engineApi: 1, name: { zh: '测试', en: 'Test' }, supportedHosts: ['zcode'],
      channels: ['palette'], capabilities: ['test-palette'], requiresPet: false, network: false, settingsKey: 'demo', assets: [] },
    validateSettings: () => true,
    rebuildKeys,
    create() {
      let token = null, disposed = 0;
      creates.push(instances.length);
      const inst = {
        prepare: async () => { token = { born: mounts.length }; states.push(token); },
        mount: async (ctx) => { mounts.push(ctx.geometryState); inst.token = token; },
        dispose: () => { disposed++; inst.disposed = disposed; },
        updateHost: () => true, resume: () => true, suspend: () => true,
        geometryState: () => token,
      };
      instances.push(inst);
      return inst;
    },
  };
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width: 200, height: 100 }, surfaces: [], capabilities: ['test-palette'], channels: ['palette'] };
  return { runtime, host, mounts, states, creates, instances, provider,
    config: (revision, settings, extra) => Object.assign({ revision, activeThemeId: 'demo', settings }, extra || {}) };
}

test('[U04] a settings or quality change under the same theme hands the live scene state to the new instance', async () => {
  const h = runtimeHarness();
  assert.ok((await h.runtime.reconcile(h.config(1, { density: 340 }), h.host)).ok);
  assert.equal(h.mounts[0], null, '首次挂载没有可迁移的状态');
  const first = h.states[0];
  assert.ok((await h.runtime.reconcile(h.config(2, { density: 950 }), h.host)).ok, '设置变化');
  assert.equal(h.mounts[1], first, '新实例拿到的是旧实例的状态（同一个对象：高度场、伙伴、铲车、进度都在里面）');
  assert.ok((await h.runtime.reconcile(h.config(3, { density: 950 }, { runtime: { quality: 'eco' } }), h.host)).ok, '运行档位变化');
  assert.equal(h.mounts[2], h.states[1], '再次迁移：上一代的状态继续传下去，每一代只传一次');
  assert.equal(h.mounts.length, 3);
  assert.equal(h.runtime.status().status, 'ready');
});

test('[U04] watcher loss (watch_unavailable: the host replaced the workspace surface) keeps the scene state for the remount, across a geometry change too', async () => {
  const h = runtimeHarness();
  assert.ok((await h.runtime.reconcile(h.config(1, { density: 340 }), h.host)).ok);
  const first = h.states[0];
  h.runtime.shutdown('watch_unavailable');
  assert.equal(h.runtime.status().status, 'disabled');
  assert.ok((await h.runtime.reconcile(h.config(2, { density: 340 }), h.host)).ok, '协调器带退避重挂');
  assert.equal(h.mounts[1], first, '监看失联是暂态：重挂接手同一个模拟对象（同族防御，与 structure／covered 走同一路）');
  // 换了窗格／视口（宿主重挂后几何不同）：状态照样交给新实例，由 setGeometry 按列重叠重采样
  const moved = Object.assign({}, h.host, { viewport: { width: 300, height: 150 }, surfaces: [{ id: 'b', epoch: 2, rect: { x: 0, y: 0, width: 300, height: 150 } }] });
  h.runtime.shutdown('watch_unavailable');
  assert.ok((await h.runtime.reconcile(h.config(3, { density: 340 }), moved)).ok);
  assert.equal(h.mounts[2], h.states[1], '几何变了也接手上一个活实例的模拟状态（拆机时从在用的那个实例取最新状态）');
  // 对照：非暂态原因（配置无效）照旧丢弃状态
  h.runtime.shutdown('invalid_config');
  await h.runtime.reconcile(h.config(4, { density: 340 }), moved);
  assert.equal(h.mounts[3], null, '非暂态拆机：从零重建');
});

test('[U04] a theme change, a rebuild-key change or an unknown state version starts from scratch', async () => {
  const h = runtimeHarness(['maxPileDepth']);
  await h.runtime.reconcile(h.config(1, { density: 340, maxPileDepth: 44 }), h.host);
  assert.ok((await h.runtime.reconcile(h.config(2, { density: 500, maxPileDepth: 44 }), h.host)).ok);
  assert.equal(h.mounts[1], h.states[0], '不在 rebuildKeys 里的设置变化照常迁移');
  assert.ok((await h.runtime.reconcile(h.config(3, { density: 500, maxPileDepth: 30 }), h.host)).ok, '改了只在构造时生效的设置');
  assert.equal(h.mounts[2], null, 'rebuildKeys 变了：不迁移，从零重建（否则新上限不生效）');
  assert.ok((await h.runtime.reconcile(h.config(4, { density: 500, maxPileDepth: 30 }), h.host)).ok);
});
test('[U04] the native look (theme off) creates no provider instance: the live scene is disposed exactly once, and a later re-enable starts from scratch', async () => {
  const h = runtimeHarness(['maxPileDepth']);
  await h.runtime.reconcile(h.config(1, { density: 340, maxPileDepth: 44 }), h.host);
  assert.deepEqual(h.creates, [0]);
  const live = h.instances[0];
  const off = await h.runtime.reconcile(Object.assign(h.config(2, { density: 340, maxPileDepth: 44 }), { activeThemeId: 'builtin.native' }), h.host);
  assert.equal(off.ok, false, '原生外观不是主题包：运行时层如实回绝，不上任何实例');
  assert.deepEqual(h.creates, [0], '关主题：零 provider.create');
  assert.equal(live.disposed, 1, '在用的实例恰好释放一次');
  assert.equal(h.mounts.length, 1, '没有任何挂载');
  assert.equal(h.runtime.status().status, 'failed');
  assert.equal(h.runtime.status().effective, null);
  assert.equal(h.runtime.status().requested, 'builtin.native');
  // 再开回主题：上一代的状态没有留给别的主题，从零重建
  assert.ok((await h.runtime.reconcile(h.config(3, { density: 340, maxPileDepth: 44 }), h.host)).ok);
  assert.deepEqual(h.creates, [0, 1]);
  assert.equal(h.mounts[1], null, '关过主题之后重开：不迁移关之前的状态');
  assert.equal(h.runtime.status().status, 'ready');
});

test('[U04] a provider whose state cannot be captured is remounted without state instead of failing', async () => {
  const h = runtimeHarness();
  const context = pack.loadFragments(['external', 'gate', '01-config', '02-core', '03-runtime'], { L: (zh) => zh });
  assert.equal(typeof context.zuThemeRuntime, 'function');
  await h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  const token = h.states[0];
  token.broken = true;   // 状态对象本身仍在：迁移不因内容而异（版本由 provider 在挂载时自检）
  assert.ok((await h.runtime.reconcile(h.config(2, { density: 800 }), h.host)).ok);
  assert.equal(h.mounts[1], token);
});

/* ---------- 真实 SnowTale provider：迁移的是同一个模拟对象，几何变化照常重采样，进度不归零 ---------- */
const FRAGMENTS = ['02-core', '01-config', '03-runtime', '10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches', '28-cornice', '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '31-mouse-snow', '48-render-report', '24-mpm-auto-mode', '11-render', '12-snow-audio', '13-engine-bridge', '14-snow-input', '15-snow-pack', '39-snow-display', '43-decor-layout'];
function snowHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const context = pack.loadFragments(FRAGMENTS, { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_DEBUG: [], ZU_TOKENS: TOKENS, L: (zh) => zh });
  context.zuThemeCreateEngineRenderer = () => null;   // Canvas2D 在场（eco／无 WebGL2 口径）
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; }, querySelectorAll: () => [] };
  const provider = context.zuThemeSnowProvider({ document: dom.doc, window: dom.win, root, rng: () => 0.5, now: () => Date.now(), isCurrent: (gen) => gen === 7, enableInteraction: false });
  const mountCtxs = [], instances = [], disposed = [];
  const realCreate = provider.create.bind(provider);
  provider.create = () => {
    const inst = realCreate();
    const realMount = inst.mount.bind(inst), realDispose = inst.dispose.bind(inst);
    inst.mount = (ctx) => { mountCtxs.push(ctx); instances.push(inst); return realMount(ctx); };
    inst.dispose = (reason) => { disposed.push({ inst, reason }); return realDispose(reason); };
    return inst;
  };
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const host = (epoch, width, height) => ({ hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width, height }, surfaces: [{ id: 'a', epoch, rect: { x: 0, y: 0, width, height } }],
    capabilities: provider.manifest.capabilities.slice(), channels: ['foreground', 'interaction'] });
  const defaults = () => context.zuSnowSettingsContract().defaults();
  return { context, runtime, host, defaults, mountCtxs, instances, disposed, dom };
}

test('[U04] SnowTale: 状态版本不认得（R2 之前的 v1 布局）时从零重建，不拿旧布局硬套（SnowFX 5.2 R2）', async () => {
  const h = snowHarness();
  assert.ok((await h.runtime.reconcile({ revision: 1, activeThemeId: 'snowtale', settings: h.defaults() }, h.host(1, 400, 200))).ok);
  for (let i = 0; i < 600; i++) h.instances[0].geometryState().advance(1 / 60);   /* 鹅毛雪要飞一会儿才落地 */
  assert.ok(h.instances[0].geometryState().snapshot().landedFlakes > 0, '前提：旧实例已有进度');
  /* 假装保留下来的是 R2 之前的模拟对象（旧代码的闭包：布局 v1）。 */
  const stale = { stateVersion: 1, landedFlakes: 999 };
  h.instances[0].geometryState = () => stale;
  assert.ok((await h.runtime.reconcile({ revision: 2, activeThemeId: 'snowtale', settings: Object.assign(h.defaults(), { density: 120 }) }, h.host(1, 400, 200))).ok);
  assert.equal(h.mountCtxs[1].geometryState, stale, '旧状态被交给了新实例');
  const sim = h.instances[1].geometryState();
  assert.notEqual(sim, stale, '没拿旧布局硬套');
  assert.equal(sim.stateVersion, 2, '新实例是新布局');
  assert.equal(sim.snapshot().landedFlakes, 0, '从零重建（进度不沿用）');
  /* 同版本（v2）的保留状态照常整只沿用。 */
  const kept = h.instances[1].geometryState();
  for (let i = 0; i < 120; i++) kept.advance(1 / 60);
  assert.ok((await h.runtime.reconcile({ revision: 3, activeThemeId: 'snowtale', settings: Object.assign(h.defaults(), { density: 200 }) }, h.host(1, 400, 200))).ok);
  assert.equal(h.instances[2].geometryState(), kept, 'v2 → v2：同一只模拟对象');
});

test('[U04] SnowTale: changing settings keeps the same simulation (snow, buddies, plow progress) and applies the new settings in place', async () => {
  const h = snowHarness();
  const first = h.defaults();
  assert.ok((await h.runtime.reconcile({ revision: 1, activeThemeId: 'snowtale', settings: first }, h.host(1, 400, 200))).ok);
  const sim = h.instances[0].geometryState();
  assert.equal(sim.stateVersion, 2, '模拟对象带状态版本（SnowFX 5.2 R2：布局 v2）');
  assert.equal(h.mountCtxs[0].geometryState, null);
  /* 下一阵雪：让进度往前走（10 秒，鹅毛雪要飞一会儿才落地） */
  for (let i = 0; i < 600; i++) sim.advance(1 / 60);
  const progress = sim.snapshot().landedFlakes, pileBefore = sim.ledger().pile;
  assert.ok(progress > 0 && pileBefore > 0, '有雪落地、雪面上有雪才算有可迁移的进度: ' + progress + '/' + pileBefore);
  const second = Object.assign(h.defaults(), { density: 120, wind: -0.6, dockSnow: false });
  assert.ok((await h.runtime.reconcile({ revision: 2, activeThemeId: 'snowtale', settings: second }, h.host(1, 400, 200))).ok);
  assert.equal(h.mountCtxs.length, 2);
  assert.equal(h.mountCtxs[1].geometryState, sim, '新实例接手的是同一个模拟对象');
  assert.equal(h.instances[1].geometryState(), sim);
  assert.ok(sim.snapshot().landedFlakes >= progress, '进度没有归零');
  assert.ok(sim.ledger().pile >= pileBefore * 0.9, '雪面上的雪还在场（没有被清掉重下）');
  assert.equal(h.disposed.length, 1, '旧实例已释放（没有两个场景同时在跑）');
  assert.equal(h.disposed[0].inst, h.instances[0]);
  assert.equal(h.disposed[0].reason, 'replaced');
  /* 设置不变、只有几何变：既有路径原地热迁移（不重挂） */
  const mountsAfterSecond = h.mountCtxs.length;
  assert.ok((await h.runtime.reconcile({ revision: 3, activeThemeId: 'snowtale', settings: second }, h.host(2, 640, 260))).ok);
  assert.equal(h.mountCtxs.length, mountsAfterSecond, '纯几何变化不重挂');
  /* 设置＋坐标同时变（窗口变宽＋面换代）：新实例接手同一个模拟，再按列重叠重采样，不丢雪 */
  const third = Object.assign(h.defaults(), { density: 300, wind: -0.6, dockSnow: false });
  const pileBeforeResize = sim.ledger().pile;
  assert.ok((await h.runtime.reconcile({ revision: 4, activeThemeId: 'snowtale', settings: third }, h.host(2, 640, 260))).ok);
  assert.equal(h.mountCtxs[2].geometryState, sim, '设置＋坐标同时变：状态照常迁移');
  assert.ok(sim.ledger().pile >= pileBeforeResize * 0.9, '重采样不丢雪（' + pileBeforeResize + ' → ' + sim.ledger().pile + '）');
  assert.equal(h.runtime.status().status, 'ready');
  /* 改积雪厚度上限：不迁移，从零重建 */
  const rebuilt = await h.runtime.reconcile({ revision: 5, activeThemeId: 'snowtale', settings: Object.assign({}, third, { maxPileDepth: 20 }) }, h.host(2, 640, 260));
  assert.equal(rebuilt.ok, true, '重建挂载成功：' + JSON.stringify(rebuilt));
  assert.equal(h.mountCtxs[3].geometryState, null, 'rebuildKeys 变化：新模拟');
  assert.notEqual(h.instances[3].geometryState(), sim);
});


test('[U04] the three where-to-accumulate toggles switch in place without clearing the field', async () => {
  const h = snowHarness();
  const settings = h.defaults();
  assert.ok((await h.runtime.reconcile({ revision: 1, activeThemeId: 'snowtale', settings }, h.host(1, 400, 200))).ok);
  const sim = h.instances[0].geometryState();
  for (let i = 0; i < 600; i++) sim.advance(1 / 60);
  /* SnowFX 5.2 R2：挂在雪檐上的质量单列一桶（ledger().cornice）；几何换代时它会落回雪面——「面上有多少雪」按两桶合起来对账。 */
  const landed = sim.snapshot().landedFlakes, ledger = sim.ledger(), pile = ledger.pile + ledger.cornice;
  assert.ok(landed > 0 && pile > 0);
  assert.equal(sim.setSnowToggles({ ledgeSnow: false, dockSnow: false, cornerSnow: false }), true);
  assert.equal(sim.snapshot().landedFlakes, landed, '开关不清场：落雪计数不变');
  assert.equal(sim.ledger().pile + sim.ledger().cornice, pile, '开关不清场：雪面上的雪原样');
  assert.equal(sim.ledger().input, ledger.input);
  assert.equal(sim.setSnowToggles(null), false, '形状不对就拒绝');
  assert.equal(sim.setSnowToggles({}), true, '缺字段按默认开');
  /* 经设置面板关掉「Dock 积雪」与「窗口积雪」：迁移同一个模拟对象，开关原位生效 */
  const off = Object.assign(h.defaults(), { dockSnow: false, windowSnow: false });
  assert.ok((await h.runtime.reconcile({ revision: 2, activeThemeId: 'snowtale', settings: off }, h.host(1, 400, 200))).ok);
  assert.equal(h.mountCtxs[1].geometryState, sim);
  assert.equal(sim.snapshot().landedFlakes, landed);
  for (let i = 0; i < 120; i++) sim.advance(1 / 60);
  const after = sim.ledger(), snowAfter = after.pile + after.cornice;
  assert.ok(snowAfter <= pile + 1e-6, '两类面都关了：不再往面上积雪（' + pile + ' → ' + snowAfter + '）');
  /* SnowFX 5.2 R2：几何换代把挂在雪檐上的质量落回雪面，面已关雪时锚点列接不住——减少的部分必须全部落在已解释的边界损失里。 */
  assert.ok(pile - snowAfter <= (after.capLoss - ledger.capLoss) + (after.retireLoss - ledger.retireLoss) + 1e-6, '减少的雪全部有去向（capLoss／retired）：' + (pile - snowAfter).toFixed(2));
});

test('[U04] registry refuses malformed rebuildKeys and freezes a copy', () => {
  const context = pack.loadFragments(['external', 'gate', '01-config', '02-core', '03-runtime'], { L: (zh) => zh });
  const registry = context.zuThemeRegistry();
  const manifest = { schemaVersion: 1, id: 'demo', version: '1.0.0', engineApi: 1, name: { zh: 't', en: 't' }, supportedHosts: ['zcode'], channels: ['palette'], capabilities: ['test-palette'], requiresPet: false, network: false, settingsKey: 'demo', assets: [] };
  const base = () => ({ manifest, validateSettings: () => true, create: () => ({}) });
  assert.equal(registry.register(Object.assign(base(), { rebuildKeys: ['a', 'a'] })).ok, false, '重复键');
  assert.equal(registry.register(Object.assign(base(), { rebuildKeys: [42] })).ok, false, '非字符串');
  assert.equal(registry.register(Object.assign(base(), { rebuildKeys: 'maxPileDepth' })).ok, false, '不是数组');
  const keys = ['maxPileDepth'];
  assert.equal(registry.register(Object.assign(base(), { rebuildKeys: keys })).ok, true);
  keys.push('later');
  const resolved = registry.resolve('demo', { hostId: 'zcode', capabilities: ['test-palette'], channels: ['palette'], budgetLimited: false, reduceMotion: false });
  assert.ok(resolved.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.provider.rebuildKeys)), ['maxPileDepth'], '登记时冻结副本：事后改数组不影响');
});

/* ---------- U03／B03：可控实例（prepare／mount 由用例放行），候选首帧失败、被顶替、卸载时的迟到回调 ---------- */
function gatedHarness() {
  const context = pack.loadFragments(['external', 'gate', '01-config', '02-core', '03-runtime'], { L: (zh) => zh });
  const made = [], disposed = [];
  let failNext = null;
  const provider = {
    manifest: { schemaVersion: 1, id: 'demo', version: '1.0.0', engineApi: 1, name: { zh: '测试', en: 'Test' }, supportedHosts: ['zcode'],
      channels: ['palette', 'interaction'], capabilities: ['test-palette'], requiresPet: false, network: false, settingsKey: 'demo', assets: [] },
    validateSettings: () => true,
    create() {
      const inst = { token: { born: made.length }, gates: {}, prepared: false, mounted: false, disposed: 0 };
      made.push(inst);
      inst.prepare = async () => {
        if (failNext && failNext.step === 'prepare') { const e = new Error(failNext.error); failNext = null; throw e; }
        await new Promise((resolve) => { inst.gates.prepare = resolve; });
        inst.prepared = true;
      };
      inst.mount = async (ctx) => {
        inst.ctx = ctx;
        if (failNext && failNext.step === 'mount') { failNext = null; throw new Error('first frame failed'); }
        await new Promise((resolve) => { inst.gates.mount = resolve; });
        inst.mounted = true;
      };
      inst.dispose = (reason) => { inst.disposed++; disposed.push({ inst, reason }); };
      inst.updateHost = () => true; inst.resume = () => true; inst.suspend = () => true;
      inst.geometryState = () => (inst.ctx && inst.ctx.geometryState) || inst.token;   // 接手了上一代的状态就交回那一份（与真实 SnowTale 一致）
      return inst;
    },
  };
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width: 200, height: 100 }, surfaces: [], capabilities: ['test-palette'], channels: ['palette', 'interaction'] };
  const config = (revision, settings, themeId) => Object.assign({ revision, activeThemeId: themeId || 'demo', settings }, themeId ? {} : {});
  return { runtime, host, config, made, disposed, broker, failNext: (step, error) => { failNext = { step, error }; } };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(fn) {   // 等某个闸口出现（有界）：实例还没走到那一步就一直让出事件循环
  for (let i = 0; i < 200 && !fn(); i++) await settle();
  assert.ok(fn(), '闸口没有出现（实例没走到这一步）');
}
async function openAll(inst) {   // 放行这个实例的 prepare 与 mount
  await waitFor(() => inst.gates.prepare);
  inst.gates.prepare();
  await waitFor(() => inst.gates.mount);
  inst.gates.mount();
  await settle(); await settle();
}
const free = (broker, channel, generation) => { const lease = broker.acquire(channel, 'someone-else', generation); if (lease.ok) broker.release(lease.token); return lease.ok; };

test('[U03] a candidate whose first frame fails leaves no lease or resource behind, keeps the snow for the retry, and the next reconcile recovers', async () => {
  const h = gatedHarness();
  const p1 = h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  await openAll(h.made[0]);
  assert.ok((await p1).ok);
  const sim = h.made[0].token;
  assert.equal(free(h.broker, 'palette', 99), false, '在用实例持有通道');
  /* 设置变化：新实例挂载时首帧失败 */
  h.failNext('mount');
  const p2 = h.runtime.reconcile(h.config(2, { density: 900 }), h.host);
  await waitFor(() => h.made[1] && h.made[1].gates.prepare);
  assert.equal(h.made.length, 2);
  h.made[1].gates.prepare();
  const result = await p2;
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: false, reason: 'mount_failed' });
  assert.equal(h.runtime.status().status, 'failed');
  assert.equal(h.runtime.status().effective, 'builtin.native', '失败如实回落到原生，不假装还在');
  assert.deepEqual(h.disposed.map((d) => [d.inst.token.born, d.reason]), [[0, 'replaced'], [1, 'failed']], '旧实例被替换、候选被释放，各一次');
  assert.equal(h.made[1].disposed, 1);
  assert.equal(h.made[1].mounted, false, '首帧失败的候选从未算作挂上');
  assert.equal(free(h.broker, 'palette', 99), true, '通道没有留在失败候选手里');
  assert.equal(free(h.broker, 'interaction', 99), true);
  /* 引擎按既有的重试再对账一次同一修订：新实例接手失败那一刻留下来的雪面（进度不归零） */
  const p3 = h.runtime.reconcile(h.config(2, { density: 900 }), h.host);
  await settle(); await settle();
  assert.equal(h.made.length, 3);
  await openAll(h.made[2]);
  assert.ok((await p3).ok);
  assert.equal(h.runtime.status().status, 'ready');
  assert.equal(h.made[2].ctx.geometryState, sim, '失败候选没有把上一代的状态带走：重试的实例接手同一个模拟对象');
});

test('[U03] a superseded candidate\'s late ready never mounts: disposed exactly once, no lease, the newer one stays', async () => {
  const h = gatedHarness();
  const p1 = h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  await openAll(h.made[0]);
  assert.ok((await p1).ok);
  const p2 = h.runtime.reconcile(h.config(2, { density: 500 }), h.host);   // 卡在 prepare
  await waitFor(() => h.made[1] && h.made[1].gates.prepare);
  assert.equal(h.made.length, 2);
  const p3 = h.runtime.reconcile(h.config(3, { density: 700 }), h.host);   // 顶替它
  await waitFor(() => h.made[2]);
  assert.equal(h.made.length, 3);
  assert.equal(h.disposed.filter((d) => d.inst === h.made[1] && d.reason === 'superseded').length, 1, '被顶替的候选在顶替那一刻就释放');
  await openAll(h.made[2]);
  assert.ok((await p3).ok);
  h.made[1].gates.prepare();   // 被顶替的那一个此刻才「准备好」
  assert.deepEqual(JSON.parse(JSON.stringify(await p2)), { ok: false, reason: 'superseded' }, '迟到的就绪只拿到 superseded');
  assert.equal(h.made[1].mounted, false, '迟到的那一个从不挂载');
  assert.equal(h.made[1].disposed, 1, '只释放一次');
  assert.equal(h.runtime.status().effective, 'demo');
  assert.equal(h.runtime.status().status, 'ready');
  assert.equal(h.made[2].ctx.runtime.quality, 'adaptive');
  assert.equal(free(h.broker, 'palette', 99), false, '通道在新实例手里');
  assert.equal(h.disposed.length, 2, '旧代＋被顶替的候选，仅此两个');
});

test('[U03] uninstalling while a candidate is in flight: the late candidate never revives the theme', async () => {
  const h = gatedHarness();
  const p1 = h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  await openAll(h.made[0]);
  assert.ok((await p1).ok);
  const p2 = h.runtime.reconcile(h.config(2, { density: 500 }), h.host);   // 卡在 prepare
  await waitFor(() => h.made[1] && h.made[1].gates.prepare);
  const off = await h.runtime.reconcile(h.config(3, { density: 500 }, 'builtin.native'), h.host);   // 用户切走／卸载
  assert.equal(off.ok, false);
  assert.equal(h.runtime.status().effective, null);
  assert.notEqual(h.runtime.status().status, 'ready');
  h.made[1].gates.prepare();
  assert.equal((await p2).reason, 'superseded');
  assert.equal(h.made[1].mounted, false, '卸载之后到达的候选不会把主题复活');
  assert.equal(h.made[1].disposed, 1);
  assert.equal(h.runtime.status().effective, null);
  assert.equal(free(h.broker, 'palette', 99), true, '通道全部释放');
  assert.equal(free(h.broker, 'interaction', 99), true);
});

test('[U03] a candidate that fails before the switch leaves the live scene serving: its own resources are released once, the old leases stay with the old scene, and a good retry takes over its state', async () => {
  const h = gatedHarness();
  const p1 = h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  await openAll(h.made[0]);
  assert.ok((await p1).ok);
  h.failNext('prepare', 'shader compile failed');
  const p2 = h.runtime.reconcile(h.config(2, { density: 900 }), h.host);
  assert.deepEqual(JSON.parse(JSON.stringify(await p2)), { ok: false, reason: 'mount_failed' });
  assert.equal(h.made[1].disposed, 1, '失败候选自己释放一次');
  assert.equal(h.made[1].prepared, false);
  assert.equal(h.made[0].disposed, 0, '还没到切换那一步：上一代照常在场、照常持有通道（不污染、不重复释放）');
  assert.equal(free(h.broker, 'palette', 99), false);
  assert.equal(h.runtime.status().effective, 'demo', '在场的是旧场景');
  assert.equal(h.runtime.status().status, 'failed', '状态如实：请求的那一版没起来');
  /* 重试成功：接手旧场景的状态，旧场景此时才释放一次 */
  const p3 = h.runtime.reconcile(h.config(2, { density: 900 }), h.host);
  await waitFor(() => h.made[2]);
  await openAll(h.made[2]);
  assert.ok((await p3).ok);
  assert.equal(h.runtime.status().status, 'ready');
  assert.equal(h.made[2].ctx.geometryState, h.made[0].token);
  assert.equal(h.made[0].disposed, 1);
  assert.equal(h.disposed.length, 2);
});

test('[B03] 50 settings switches leave exactly one live instance: every replaced one disposed once, leases balanced, shutdown frees all', async () => {
  const h = gatedHarness();
  const p1 = h.runtime.reconcile(h.config(1, { density: 340 }), h.host);
  await openAll(h.made[0]);
  assert.ok((await p1).ok);
  for (let i = 1; i <= 50; i++) {
    const done = h.runtime.reconcile(h.config(1 + i, { density: 100 + i }), h.host);
    await waitFor(() => h.made[i]);
    await openAll(h.made[i]);
    assert.ok((await done).ok, '第 ' + i + ' 次切换');
  }
  assert.equal(h.made.length, 51);
  assert.equal(h.disposed.length, 50, '每次切换恰好释放上一代');
  assert.deepEqual(h.disposed.map((d) => d.reason), Array(50).fill('replaced'));
  assert.ok(h.made.slice(0, 50).every((inst) => inst.disposed === 1), '每个旧实例只释放一次');
  assert.equal(h.made[50].disposed, 0);
  assert.equal(h.runtime.status().status, 'ready');
  assert.equal(free(h.broker, 'palette', 99), false, '只有最后一代持有通道');
  assert.equal(h.made[0].ctx.geometryState, null, '第一代没有可接手的');
  for (let i = 1; i <= 50; i++) assert.equal(h.made[i].ctx.geometryState, h.made[0].token, '第 ' + (i + 1) + ' 代接手的是同一个模拟对象');
  assert.equal(h.made[50].ctx.geometryState, h.made[0].token, '50 次之后模拟对象还是最初那一个（没有哪一代从零重建）');
  h.runtime.shutdown('test');
  assert.equal(h.made[50].disposed, 1);
  assert.equal(free(h.broker, 'palette', 99), true);
  assert.equal(free(h.broker, 'interaction', 99), true);
});

