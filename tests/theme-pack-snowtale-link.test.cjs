'use strict';
/* A03「雪世界」W2·冬日联动消费侧（IF-v1.1 §A／§B.1／§C／§7）：
 * - ready 声明 caps={ai,events,diag,link,policy}（值＝协议版本 1）；
 * - link（rinkPhase）校验：信封＋载荷键集精确、source 白名单、phase 枚举、代际相等、seq 单调；
 *   旧代／重复／畸形分桶丢弃计数；trial 实例不收；dispose 后拒收；
 * - policy 校验同款纪律（mode/level/reason 枚举）；诊断行新增 policyLevel/policyReason/rinkPhase/linkDrops；
 * - 旧 data-zu-frostrink-frozen 属性读取保留为回退相位源；link 帧存在时 link 优先；
 * - 物理级：frozen 只收敛输入框（composer 檐面）冲突的雪与角色——檐面落雪停止落入、其它承载面照常、
 *   檐面上的伙伴让出；thawing/waiting 恢复自然雪况，不清雪堆；policy 门控表单调、static 停发射与自主位移。
 * 装载方式：桥级用例走真包工厂（helpers/theme-pack-load.cjs），物理级用例与 theme-snowfx-buddy-ladder
 * 同一固定种子夹具（分片直载）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');

const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: 'none' }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function makeHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const observers = [];
  const origMO = dom.win.MutationObserver;
  dom.win.MutationObserver = class extends origMO { constructor(fn) { super(fn); observers.push(this); } };
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  return { dom, exports, observers, sent, post: (m) => sent.push(m) };
}
const idA = '1'.repeat(32), nonceA = '2'.repeat(32);
function mountLive(h, n = 1) {
  const inst = pack.activatePack(h.exports, h.dom, { n, post: h.post });
  assert.equal(inst.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'hello' }), true);
  inst.handle(pack.packMount(inst, n, { layer: h.dom.makeLayer() }));
  return inst;
}
function linkFrame(n, seq, extra) {
  return Object.assign({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'link',
    version: 1, generation: n, seq, source: 'frostrink', kind: 'rinkPhase', phase: 'frozen' }, extra || {});
}
function policyFrame(n, seq, mode, level, reason, extra) {
  return Object.assign({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'policy',
    version: 1, generation: n, seq, mode, level, reason }, extra || {});
}

test('L-K1 ready 载荷声明 caps={ai,events,diag,link,policy}，hostApi/version 形状不变（IF-v1.1 §A）', () => {
  const h = makeHarness();
  const inst = pack.activatePack(h.exports, h.dom, { n: 1, post: h.post });
  assert.equal(inst.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'hello' }), true);
  const ready = h.sent.find((m) => m.type === 'ready');
  assert.ok(ready, 'ready 已回');
  assert.equal(ready.hostApi, 1);
  assert.equal(ready.version, pack.entryVersion());
  assert.deepEqual(Object.assign({}, ready.caps), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 });
});

test('L-K2 rinkPhase 校验：合法帧生效；重复/倒退计 seq、旧代计 stale、多余键/坏枚举/坏 source 计 shape（IF-v1.1 §B）', () => {
  const h = makeHarness();
  const inst = mountLive(h);
  const diag = () => h.dom.win.__raxThemeDiags[idA]();
  assert.equal(diag().rinkPhase, 'waiting', '初始相位 waiting');
  assert.equal(inst.handle(linkFrame(1, 1)), true);
  assert.equal(diag().rinkPhase, 'frozen', '合法帧生效');
  assert.equal(inst.handle(linkFrame(1, 1)), true, '类型认识＝true，但整帧丢弃');
  assert.equal(diag().rinkPhase, 'frozen');
  /* linkDrops 产自 vm 世界，拷到宿主侧再 deepEqual（strict 按原型判等）。 */
  assert.deepEqual(Object.assign({}, diag().linkDrops), { stale: 0, seq: 1, shape: 0 }, '重复计 seq');
  assert.equal(inst.handle(linkFrame(1, 0)), true, 'seq 倒退丢弃');
  assert.equal(diag().linkDrops.seq, 2);
  assert.equal(inst.handle(linkFrame(9, 3)), true, '旧代际丢弃');
  assert.equal(diag().rinkPhase, 'frozen', '旧代不改相位');
  assert.equal(diag().linkDrops.stale, 1);
  assert.equal(inst.handle(linkFrame(1, 3, { extra: 1 })), true, '多余键整帧丢弃');
  assert.equal(inst.handle(linkFrame(1, 3, { phase: 'melting' })), true, '坏枚举丢弃');
  assert.equal(inst.handle(linkFrame(1, 3, { source: 'obsidian' })), true, 'source 白名单外丢弃');
  assert.equal(diag().linkDrops.shape, 3);
  assert.equal(diag().rinkPhase, 'frozen', '丢弃帧不生效');
  assert.equal(inst.handle(linkFrame(1, 3)), true, '合法帧在丢弃之后照常前进');
  assert.equal(diag().rinkPhase, 'frozen');
  assert.equal(diag().linkDrops.seq, 2, '合法帧的 seq 接在最后有效值之后（3>1）');
  assert.equal(inst.handle(Object.assign(linkFrame(1, 4), { phase: 'thawing' })), true);
  assert.equal(diag().rinkPhase, 'thawing', 'thawing（恢复态）相位生效');
  assert.deepEqual(Object.assign({}, diag().linkDrops), { stale: 1, seq: 2, shape: 3 });
});

test('L-K3 trial 实例不收 link（stale 丢弃）；dispose 后拒收（IF §B：只在 caps.link && live 间传递）', () => {
  const h = makeHarness();
  const idB = '3'.repeat(32), nonceB = '4'.repeat(32);
  const live = mountLive(h);
  const trial = pack.activatePack(h.exports, h.dom, { n: 3, post: h.post });
  trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'hello' });
  trial.handle(pack.packMount(trial, 3, { mode: 'trial', layer: h.dom.makeLayer() }));
  assert.equal(trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'link',
    version: 1, generation: 3, seq: 1, source: 'frostrink', kind: 'rinkPhase', phase: 'frozen' }), true);
  assert.deepEqual(Object.assign({}, h.dom.win.__raxThemeDiags[idB]().linkDrops), { stale: 1, seq: 0, shape: 0 }, 'trial 收帧按 stale 丢弃');
  assert.equal(h.dom.win.__raxThemeDiags[idB]().rinkPhase, 'waiting', 'trial 相位不变');
  assert.equal(h.dom.win.__raxThemeDiags[idA]().rinkPhase, 'waiting', 'live 不受 trial 收帧影响');
  live.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'dispose' });
  assert.equal(live.handle(linkFrame(1, 1)), false, 'dispose 后 link 拒收');
});

test('L-K4 policy 校验：mode/level/reason 枚举与键数精确；诊断行新增 policyLevel/policyReason/rinkPhase（IF-v1.1 §C）', () => {
  const h = makeHarness();
  const inst = mountLive(h);
  const diag = () => h.dom.win.__raxThemeDiags[idA]();
  assert.equal(diag().policyLevel, 0, '诊断行有 policyLevel（初始 0）');
  assert.equal(diag().policyReason, null, '诊断行有 policyReason（初始 null）');
  assert.equal(diag().rinkPhase, 'waiting', '诊断行有 rinkPhase');
  assert.equal(inst.handle(policyFrame(1, 1, 'eco', 1, 'pressure')), true);
  assert.equal(inst.handle(policyFrame(1, 1, 'eco', 1, 'pressure')), true, '重复 seq 丢弃');
  assert.equal(diag().linkDrops.seq, 1);
  assert.equal(inst.handle(policyFrame(1, 2, 'turbo', 1, 'pressure')), true, '坏 mode 丢弃');
  assert.equal(inst.handle(policyFrame(1, 2, 'eco', 4, 'pressure')), true, 'level 越界丢弃');
  assert.equal(inst.handle(policyFrame(1, 2, 'eco', 1, 'whatever')), true, '坏 reason 丢弃');
  assert.equal(inst.handle(policyFrame(1, 2, 'eco', 1, 'pressure', { oops: 1 })), true, '多余键丢弃');
  assert.equal(diag().linkDrops.shape, 4);
  assert.equal(diag().policyReason, 'pressure', '合法 policy 已入诊断（目标原因）');
  assert.equal(diag().policyLevel, 0, '包内实到档由模拟固定步收敛（桥侧不跳变）');
});

test('L-K5 旧 data-zu-frostrink-frozen 属性保留为回退相位源；link 帧存在时 link 优先（兼容）', () => {
  const h = makeHarness();
  let frost = null;
  h.dom.doc.documentElement.getAttribute = (k) => (k === 'data-zu-frostrink-frozen' ? frost : null);
  const inst = mountLive(h);
  const diag = () => h.dom.win.__raxThemeDiags[idA]();
  assert.equal(diag().rinkPhase, 'waiting', '无属性无帧＝waiting');
  frost = '1';
  const attrObserver = h.observers.find((o) => o.observed.some(([node]) => node === h.dom.doc.documentElement));
  assert.ok(attrObserver, '挂在文档根上的属性观察已建');
  attrObserver.fn();
  assert.equal(diag().rinkPhase, 'frozen', '旧属性读取生效（回退相位源）');
  assert.equal(inst.handle(Object.assign(linkFrame(1, 1), { phase: 'waiting' })), true);
  assert.equal(diag().rinkPhase, 'waiting', 'link 帧优先于属性');
  assert.equal(inst.handle(Object.assign(linkFrame(1, 2), { phase: 'frozen' })), true);
  assert.equal(diag().rinkPhase, 'frozen', 'link 相位优先成立');
});

/* ---- 物理级：frozen 收敛与 policy 门控（固定种子夹具，与 theme-snowfx-buddy-ladder 同源） ---- */
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ['10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches', '24-mpm-auto-mode', '28-cornice',
  '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '43-decor-layout', '33-link-protocol'];
function loadPhys(exported) {
  const source = PHYS.map((name) => pack.fragmentSource(name)).join('\n');
  return new Function(source + '\nreturn {' + exported.join(',') + '};')();
}
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
const W = 1200, H = 800, LEDGE_Y = 640, FLOOR_Y = 800;
function world() {
  const R = 16, round = { tl: R, tr: R, br: R, bl: R };
  return [
    { id: 'L', epoch: 3, paneKey: 'P', kind: 'ledge', role: 'composer', layerKey: 'composer', x0: 220, x1: 980, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
      radii: round, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED },
    { id: 'G', epoch: 3, paneKey: 'P', kind: 'floor', role: 'ground', layerKey: 'ground', x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true,
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
      occluders: [{ role: 'composer', x: 220, y: LEDGE_Y, width: 760, height: FLOOR_Y - LEDGE_Y, radii: round }] }
  ];
}
function makeLinkSim({ seed = 963, penguins = 0 } = {}) {
  const { zuSnowCreateSimulation, zuSnowLinkBus } = loadPhys(['zuSnowCreateSimulation', 'zuSnowLinkBus']);
  const sim = zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, surfaces: world(), rng: lcg(seed), buddies: true,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height: H } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: 'edges', gifts: false }), true);
  /* 与 theme-snowfx-buddy-ladder 同键形：buddy<Kind>（访客 fox/rabbit 不进 schema 键）。 */
  sim.setBuddyCounts({ buddyPuppy: 0, buddyPenguin: penguins, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  return { sim, bus: zuSnowLinkBus() };
}
/* 确定性落雪：在 (x, y) 直接放一枚雪（绕开发射器与随机流），vy>0 竖直下落；质量取「丑」浮点值——
 * 发射器雪质量是连续随机量，绝不会与它精确相等，trace 行按 req 精确过滤就不受发射雪污染。 */
const FLAKE_MASS = 2.2345678;
function dropFlake(sim, x, y) {
  return sim.spawn({ x, y, vx: 0, vy: 120, mass: FLAKE_MASS, layer: 1, region: 0, automatic: false, radius: 1,
    rotation: 0.3, phase: 1.1, visualRadius: 2.6 });
}
function rowsWhere(sim, pred) { return sim.massTraceRows().filter(pred); }
const isMyDeposit = (r, pile) => r.src === 'pile:' + pile && r.dst === 'deposit' && Math.abs(r.req - FLAKE_MASS) < 1e-9;

test('L-K6 frozen 只收敛输入框承载面：檐面落雪停止落入、地面照常积雪、账本闭合；thaw 恢复且雪堆不清（IF-v1.1 §B.1）', () => {
  const { sim, bus } = makeLinkSim({ seed: 5 });
  sim.massTrace(true);
  const ledgeDeposit = () => rowsWhere(sim, (r) => isMyDeposit(r, 'L')).length;
  const floorDeposit = () => rowsWhere(sim, (r) => isMyDeposit(r, 'G')).length;
  /* waiting：檐面与地面都收雪（檐面落雪 85/15 分账——gap 列在卡片背后拒收时整额入檐面，req＝质量）。 */
  assert.equal(dropFlake(sim, 400, 600), true);
  assert.equal(dropFlake(sim, 100, 770), true);
  for (let t = 0; t < 60; t++) sim.advance(1 / 60);
  assert.equal(ledgeDeposit(), 1, 'waiting：檐面收雪');
  assert.equal(floorDeposit(), 1, 'waiting：地面收雪');
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, '账本闭合');
  /* frozen：檐面来雪按离场结算（不落入），地面照常；檐面既有雪堆不动。 */
  bus.setRinkPhase('frozen');
  sim.advance(1 / 60);   /* 相位在固定步入口轮询生效 */
  assert.equal(sim.rinkPhase(), 'frozen');
  const pileBefore = sim.ledger().pile, ld = ledgeDeposit(), fd = floorDeposit();
  assert.equal(dropFlake(sim, 400, 600), true);
  assert.equal(dropFlake(sim, 100, 770), true);
  for (let t = 0; t < 60; t++) sim.advance(1 / 60);
  const frozenRetired = rowsWhere(sim, (r) => r.reason === 'flake-rink-frozen');
  assert.ok(frozenRetired.length >= 1, 'frozen：檐面来雪按「停止落入」离场（含发射雪）');
  assert.ok(frozenRetired.some((r) => Math.abs(r.req - FLAKE_MASS) < 1e-9), '我这枚雪整枚离场');
  assert.equal(ledgeDeposit() - ld, 0, 'frozen：檐面没有新入账');
  assert.equal(floorDeposit() - fd, 1, 'frozen：地面承载面照常收雪');
  assert.ok(sim.ledger().pile > pileBefore, '檐面存量雪堆不清（总量只增不减）');
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, '账本闭合（收敛不产生无主质量）');
  /* thawing：檐面恢复收雪，存量雪堆不清。 */
  const pileAfterFrozen = sim.ledger().pile;
  bus.setRinkPhase('thawing');
  assert.equal(dropFlake(sim, 400, 600), true);
  for (let t = 0; t < 60; t++) sim.advance(1 / 60);
  assert.equal(ledgeDeposit() - ld, 1, 'thawing：檐面恢复收雪');
  assert.ok(sim.ledger().pile >= pileAfterFrozen, '恢复不清雪堆');
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
});

test('L-K7 frozen 檐面上的企鹅让出输入框承载面；waiting 对照组不让出（IF-v1.1 §B.1）', () => {
  /* 对照组：同种子 waiting，3.5 秒内企鹅仍站在檐面（自然散步到端部需要十几秒）。 */
  const control = makeLinkSim({ seed: 23, penguins: 1 });
  for (let t = 0; t < 60 * 3.5; t++) control.sim.advance(1 / 60);
  const cb = control.sim.snapshot().buddies[0];
  assert.ok(cb && cb.region === 0 && !cb.falling, '对照组：waiting 时企鹅仍站在檐面');
  /* 冻结组：frozen 生效后企鹅在 3 秒内让出檐面（限每 2 秒一次的主动跳离）。 */
  const { sim, bus } = makeLinkSim({ seed: 23, penguins: 1 });
  sim.advance(1 / 60);
  bus.setRinkPhase('frozen');
  let left = null;
  for (let t = 0; t < 60 * 3 && !left; t++) {
    sim.advance(1 / 60);
    const b = sim.snapshot().buddies[0];
    if (b && b.region !== 0 && !b.falling) left = b;
  }
  assert.ok(left, '冻结后企鹅让出檐面（落到卡片旁侧区）');
  assert.equal(left.region, 1, '落在地面承载面');
  bus.setRinkPhase('waiting');
  sim.advance(1 / 60);
  assert.equal(sim.rinkPhase(), 'waiting', '恢复后相位回 waiting');
});

test('L-K8 policy 门控表单调（先减环境装饰再减闲置负载）、预算不回升；static 停发射、停自主位移、天气不点火（IF-v1.1 §C）', () => {
  const { zuLinkPolicyGates } = loadPhys(['zuLinkPolicyGates']);
  const levels = [0, 1, 2, 3].map((l) => zuLinkPolicyGates(l, false));
  const KEYS = ['autoBurst', 'autoMeteors', 'autoVisitors', 'autoSleigh', 'aiBurst', 'autoPlow', 'aiWind', 'buddyGames', 'buddyMotion'];
  for (let l = 1; l < levels.length; l++) {
    for (const key of KEYS) if (!levels[l - 1][key]) assert.equal(levels[l][key], false, 'level ' + l + ' 不回升门控 ' + key);
    assert.ok(levels[l].emissionScale <= levels[l - 1].emissionScale, '发射配额单调不升：' + l);
  }
  assert.deepEqual([levels[0].autoBurst, levels[1].autoBurst, levels[2].autoBurst], [true, false, false], '环境装饰先减（L1 起）');
  assert.deepEqual([levels[1].buddyGames, levels[2].buddyGames], [true, false], '闲置负载后减（L2 起）');
  assert.equal(levels[3].emissionScale, 0, 'L3 不再补雪');
  const st = zuLinkPolicyGates(1, true);
  assert.equal(st.buddyMotion, false, 'static 停自主位移');
  assert.equal(st.emissionScale, 0, 'static 停发射');
  assert.equal(st.autoBurst || st.autoSleigh || st.autoPlow || st.autoMeteors || st.autoVisitors, false, 'static 全部自动动画关');
  /* 模拟级行为：static（一次只改一级，逐秒收敛）下暴雪点火无效、发射停止、伙伴不位移。 */
  const { sim, bus } = makeLinkSim({ seed: 31, penguins: 1 });
  for (let t = 0; t < 60; t++) sim.advance(1 / 60);
  const baseline = sim.snapshot().flakes.length;
  assert.ok(baseline > 40, 'static 之前发射正常（场景有雪）');
  bus.setPolicy({ mode: 'static', level: 3, reason: 'focus' });
  for (let t = 0; t < 60 * 4; t++) sim.advance(1 / 60);
  const applied = sim.linkPolicy();
  assert.equal(applied.level, 3, '逐秒收敛到目标档 3（一次只改一级）');
  assert.equal(applied.static, true, 'static 模式已生效');
  assert.equal(applied.reason, 'focus', 'policy reason 透传到包内观测面');
  /* A10 r2 N6 收紧：static＝「只按失效重绘」——模拟侧零自主动画：无外部输入再走 120 步，
   * 雪花停在空中（不积分、不落地）、账本零进出。渲染层的零 rAF 由 11-render／13-engine-bridge 的
   * wants-frames 门消费 linkPolicy().static／renderSnapshot().weather.static（A04 W4 接线点）——
   * 画面内容已冻结，渲染层没有需要出帧的变化。 */
  const held = sim.snapshot();
  const ledgerHeld = sim.ledger();
  for (let t = 0; t < 60 * 2; t++) sim.advance(1 / 60);
  const still = sim.snapshot();
  const ledgerStill = sim.ledger();
  assert.equal(still.flakes.length, held.flakes.length, 'static 补发为零（存量停在空中，不清屏）');
  assert.deepEqual(still.flakes.map((f) => [Math.round(f.x * 1e6), Math.round(f.y * 1e6)]),
    held.flakes.map((f) => [Math.round(f.x * 1e6), Math.round(f.y * 1e6)]), 'static 雪花逐帧冻结（零自主动画）');
  assert.equal(ledgerStill.input, ledgerHeld.input, 'static 期间账本零入账（无补雪）');
  assert.equal(ledgerStill.retired, ledgerHeld.retired, 'static 期间账本零出账（不落地、不融化）');
  sim.triggerBlizzard();
  sim.advance(1 / 60);
  assert.equal(sim.renderSnapshot().weather.blizzard, false, 'static 不因天气点火开启动画');
  const p0 = sim.snapshot().buddies.map((b) => [b.x, b.y]);
  assert.ok(p0.length >= 1, '场景里有伙伴');
  for (let t = 0; t < 60 * 2; t++) sim.advance(1 / 60);
  const p1 = sim.snapshot().buddies.map((b) => [b.x, b.y]);
  assert.deepEqual(p1.map((p) => p[0]), p0.map((p) => p[0]), 'static 伙伴自主位移停止（x 不动）');
  for (let i = 0; i < p1.length; i++) assert.ok(Math.abs(p1[i][1] - p0[i][1]) < 1e-6, 'y 只随雪面松弛微沉（无自主位移）');
});
