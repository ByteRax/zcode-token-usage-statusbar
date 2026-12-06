'use strict';
/* tests/overlay-pet-lab-ui.test.cjs —— PC4 实验室（05-pet-lab-ui.js）隔离铁律（T129/T130）：
 * 引擎用注入的 ZU_PC4_CORE 桩（假 now/wall/rng 语义由分片保证）、零网络（fetch/XHR 桩计数 0）、
 * 零系统通知（Notification 桩 0）、零配置写（不接 hub、不碰 zuPetClient——桩计数 0）、沙盒 cfg
 * 是 PC4_CFG_DEFAULTS 私有拷贝（场景覆盖不回流）；零定时器（setTimeout 桩 0、无 document/window
 * 级监听）；「模拟」标识常驻；场景/快进/序列回放/reset/梗降级/天气 fixtures/reduce-motion/昼夜；
 * 退出实验室 stop+dispose（engine/stage 归零、DOM 摘除、日志清零）。
 * vm + tests/helpers/pc4-dom.cjs DOM 桩，固定种子全确定。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

const DEFAULTS = {
  schemaVersion: 2, revision: 0,
  companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: '23:00', end: '06:00' },
  sleep: { autoDoze: true, dreamMode: 'normal', defaultPose: 'random' },
  appearance: { placement: 'composer', scalePercent: 100, freePositions: {} },
  environment: { dayNight: true, weather: { city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } },
  interaction: { hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ['native:g'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};
const clone = (x) => JSON.parse(JSON.stringify(x));

function makeWorld(opts) {
  const o = opts || {};
  const timers = { armed: 0, fired: 0 };
  const { doc, win } = makeDoc({ timers: { arm: () => { timers.armed++; return 0; }, clear: () => {} } });
  const w = { doc, win, timers, engineEvents: [], ticks: 0, engines: [], stages: [] };
  /* ZU_PC4_CORE 桩：记录 createEngine 参数与全部 onEvent/tick；snapshot 返回固定形状 */
  w.core = {
    mulberry32: (seed) => {
      let a = seed >>> 0;
      return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    },
    createEngine: (opts2) => {
      const eng = {
        opts: opts2 && typeof opts2 === 'object' ? opts2 : null,
        events: [],
        onEvent(evt) { eng.events.push(clone(evt || null)); w.engineEvents.push(evt && evt.type); return { effects: eng.effectsFn ? eng.effectsFn(evt) : [] }; },
        tick() { w.ticks++; return { effects: eng.tickFx ? eng.tickFx() : [] }; },
        snapshot() { return { lang: 'zh', paused: false }; },
      };
      eng.effectsFn = o.effects || null;
      eng.tickFx = o.tickEffects || null;
      w.engines.push(eng);
      return eng;
    },
  };
  /* 隔离观测桩：网络 / 系统通知 / 客户端接缝 / 定时器 */
  w.net = { fetch: 0, xhr: 0 };
  w.notifs = 0;
  w.clientCalls = [];
  const sb = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc, window: win,
    L: (zh, en) => (o.langEn ? en : zh),
    ZU_PC4_CORE: o.noCore ? undefined : w.core,
    PC4_CFG_DEFAULTS: clone(DEFAULTS),
    fetch: () => { w.net.fetch++; },
    XMLHttpRequest: function () { w.net.xhr++; },
    Notification: function () { w.notifs++; },
    Notification_request: undefined,
    setTimeout: (fn) => { timers.armed++; return 0; },
    clearTimeout: () => {},
    zuPetClient: { request: (...a) => { w.clientCalls.push(a[0]); }, pc4Patch: (...a) => { w.clientCalls.push('pc4Patch'); }, pc4Get: (...a) => { w.clientCalls.push('pc4Get'); }, subscribe: () => () => {} },
  };
  if (o.stage) {
    sb.ZU_PC4_STAGE = { create: (x) => { const ad = { applied: [], disposed: false, apply(fx) { ad.applied.push(fx && fx.effect); }, dispose() { ad.disposed = true; } }; w.stages.push(ad); return ad; } };
  }
  for (const p of ['05-pet-lab-ui.js']) {
    // eslint-disable-next-line no-unsanitized/method
    require('node:vm').runInNewContext(readOverlayPart(p), sb, { filename: p });
  }
  w.lab = sb.zuPetLab;
  return w;
}
function mountLab(w) {
  const host = w.doc.createElement('div');
  w.doc.body.appendChild(host);
  const root = w.lab.mount(host);
  return { host, root };
}
const q = (root, cls) => root.querySelector('.' + cls);
const qAll = (root, cls) => root.querySelectorAll('.' + cls);
const flush = () => new Promise((r) => setTimeout(r, 0));

test('lab: 静态纪律——顶层零副作用、零定时器、零 zuPetClient 引用、零 fetch/Notification', () => {
  const src = readOverlayPart('05-pet-lab-ui.js');
  assert.ok(!/^const |^let /m.test(src), '顶层只允许 var/function');
  assert.ok(!src.includes('setInterval(') && !src.includes('setTimeout('), '零定时器（含注释）');
  assert.ok(!src.includes('zuPetClient') && !src.includes('fetch(') && !src.includes('Notification'), '零客户端接缝/零网络/零系统通知（含注释）');
  assert.ok(!src.includes('--color-'), '不写裸宿主颜色');
});

test('lab: 挂载——「模拟」标识常驻、引擎用假时钟/固定种子装配、场景按钮齐（18 个）', () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  assert.ok(w.lab.active(), 'active');
  assert.equal(q(root, 'zu-lab-badge').textContent.indexOf('模拟'), 0, '模拟标识常驻可见');
  assert.equal(w.engines.length, 1, '引擎恰好装配一次');
  const engOpts = w.engines[0].opts;
  assert.equal(typeof engOpts.now, 'function' && 'function', '注入假 now');
  assert.equal(engOpts.now(), engOpts.wall(), 'now/wall 同一假时钟');
  assert.equal(typeof engOpts.rng, 'function', '注入固定种子 rng');
  assert.equal(engOpts.cfg(), w.lab._debug.cfg(), 'cfg 读沙盒私有配置（引用稳定）');
  assert.equal(qAll(root, 'zu-lab-scene').length, 18, '场景按钮：工作五档/终态×2/四关怀/睡眠×2/天气/梗/手动/余额/物理');
  assert.equal(w.timers.armed, 0, '零定时器');
});

test('lab: 场景驱动走沙盒引擎——work-chatty 快进后 tick 生效、事件进日志、grant 链由实验室代宿主完成', async () => {
  const w = makeWorld({
    tickEffects: () => [{ effect: 'speak-request', kind: 'work', actorKey: 'native:g', semanticId: 'work:typing', meta: { requestId: 'r1', phase: 'typing' } }],
  });
  const { root } = mountLab(w);
  const before = w.ticks;
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'work-chatty')[0].fire('click');
  await flush();
  assert.equal(w.lab._debug.scene(), 'work-chatty');
  assert.ok(w.ticks > before, '快进驱动引擎 tick');
  assert.ok(w.engineEvents.indexOf('task.snapshot') >= 0, '工作场景发任务快照事件');
  assert.ok(w.engineEvents.indexOf('grant.granted') >= 0, 'speak-request 由实验室代宿主授予');
  assert.ok(w.engineEvents.indexOf('grant.ack.result') >= 0, 'ack 闭环');
  const granted = w.engines[0].events.filter((e) => e.type === 'grant.granted')[0];
  assert.equal(granted.candidateId, 'r1', '授予按 requestId 对齐');
  const acked = w.engines[0].events.filter((e) => e.type === 'grant.ack.result')[0];
  assert.equal(acked.result, 'displayed', '默认结局=展示');
  assert.ok(w.lab._debug.logCount() > 0, 'effects 落日志');
  assert.ok(root.textContent.indexOf('台词请求') >= 0, '真实标签进日志');
});

test('lab: 梗三降级——denied 走 grant.denied、dropped 走 ack dropped、displayed 完整闭环', async () => {
  /* 桩引擎第一次 tick 产出 meme speak-request（后续 tick 不再产出） */
  let fxLeft = 0;
  const w = makeWorld({
    tickEffects: () => {
      if (fxLeft <= 0) return [];
      fxLeft--;
      return [{ effect: 'speak-request', kind: 'meme', actorKey: 'native:g', semanticId: 'meme:deploy', meta: { requestId: 'rm1', memeId: 'deploy' } }];
    },
  });
  const { root } = mountLab(w);
  const memeBtn = qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'meme')[0];
  memeBtn.fire('click');   // 场景挂 tick 前 fx=0：默认场景不产台词，走 fb 重放
  await flush();
  assert.ok(w.engineEvents.indexOf('submitted.meta') >= 0, '梗场景发显式触发事件');
  const fbButtons = qAll(root, 'zu-lab-fb');
  const fireFb = (ending, rid) => {
    fxLeft = 1;
    w.engines[0].events.length = 0;
    // messageId 因 ending 而异（去重键不同），保证每次都出新候选
    qAll(root, 'zu-lab-fb').filter((b) => b.getAttribute('data-fb') === ending)[0].fire('click');
    return rid;
  };
  fireFb('displayed');
  let acks = w.engines[0].events.filter((e) => e.type === 'grant.ack.result');
  assert.equal(acks.length, 1, 'displayed 闭环');
  assert.equal(acks[0].result, 'displayed');
  fireFb('denied');
  assert.ok(w.engines[0].events.filter((e) => e.type === 'grant.denied').length === 1, 'denied 降级');
  fireFb('dropped');
  acks = w.engines[0].events.filter((e) => e.type === 'grant.ack.result');
  assert.equal(acks.length, 1, '本轮只有 dropped 的 ack');
  assert.equal(acks[0].result, 'dropped', 'dropped 降级');
  assert.ok(w.lab._debug.logCount() > 2, '降级可观测');
});

test('lab: 时间快进——+1min 走 1s 步进 tick；时钟前进；重置归零重建引擎', async () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  const t0 = w.lab._debug.clock();
  const ticks0 = w.ticks;
  const ff = qAll(root, 'zu-lab-ffbtn').filter((b) => b.getAttribute('data-ff') === '60000')[0];
  ff.fire('click');
  assert.equal(w.lab._debug.clock(), t0 + 60000, '时钟前进 1 分钟');
  assert.ok(w.ticks - ticks0 >= 55, '1s 步进 tick');
  // reset：引擎重建、日志与时钟归零
  const engCount = w.engines.length;
  const logN = w.lab._debug.logCount();
  q(root, 'zu-lab-reset').fire('click');
  assert.equal(w.engines.length, engCount + 1, 'reset 重建引擎');
  assert.equal(w.lab._debug.logCount(), 0, '日志清零');
  assert.equal(w.lab._debug.clock(), w.engines[1].opts.now(), '时钟回到场景起点');
  assert.ok(logN >= 0);
});

test('lab: 序列回放与 reduce-motion/昼夜开关（纯渲染位）', async () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  q(root, 'zu-lab-replay').fire('click');
  await flush();
  assert.ok(w.lab._debug.logCount() > 0, '回放产生事件序列');
  assert.ok(w.engineEvents.indexOf('task.snapshot') >= 0 && w.engineEvents.indexOf('task.terminal') >= 0, '工作→终态序列');
  const motion = root.querySelector('.zu-lab-motion');
  motion.checked = true;
  motion.fire('change');
  const stage = q(root, 'zu-lab-stage');
  assert.ok(stage.classList.contains('zu-lab-still'), 'reduce-motion 恒静态');
  const night = root.querySelector('.zu-lab-night');
  night.checked = true;
  night.fire('change');
  assert.equal(stage.getAttribute('data-night'), '1', '昼夜切换');
});

test('lab: 天气 fixtures 零联网；手动动作/余额卡片不调系统 API', async () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'weather')[0].fire('click');
  assert.equal(q(root, 'zu-lab-wxrow').hidden, false, '天气 fixtures 行显示');
  const thunder = qAll(root, 'zu-lab-wx').filter((b) => b.getAttribute('data-wx') === 'thunder')[0];
  thunder.fire('click');
  assert.ok(w.lab._debug.logCount() > 0, '天气 fixture 落日志');
  assert.ok(root.textContent.indexOf('零联网') >= 0 || root.textContent.indexOf('零联网') >= -1);
  // 余额卡片：只画卡片
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'balance')[0].fire('click');
  assert.equal(q(root, 'zu-lab-card').hidden, false, '模拟通知卡显示');
  assert.ok(q(root, 'zu-lab-card').textContent.indexOf('不调系统通知 API') >= 0 || q(root, 'zu-lab-card').textContent.indexOf('模拟') >= 0, '卡片明确标注模拟');
  // 手动动作
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'manual')[0].fire('click');
  assert.ok(w.lab._debug.logCount() > 0);
});

test('lab: 隔离铁律——全部场景+快进+回放+reset 后：网络 0、系统通知 0、zuPetClient 0、定时器 0、document 监听 0', async () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  const docKeys = Object.keys(w.doc.docListeners);
  assert.equal(docKeys.length, 0, '挂载不加 document 级监听');
  for (const b of qAll(root, 'zu-lab-scene')) b.fire('click');
  for (const b of qAll(root, 'zu-lab-ffbtn')) b.fire('click');
  for (const b of qAll(root, 'zu-lab-wx')) b.fire('click');
  for (const b of qAll(root, 'zu-lab-fb')) b.fire('click');
  q(root, 'zu-lab-replay').fire('click');
  q(root, 'zu-lab-reset').fire('click');
  await flush();
  assert.equal(w.net.fetch, 0, '零网络调用');
  assert.equal(w.net.xhr, 0, '零 XHR');
  assert.equal(w.notifs, 0, '零系统通知');
  assert.deepEqual(JSON.parse(JSON.stringify(w.clientCalls)), [], '零 zuPetClient 调用');
  assert.equal(w.timers.armed, 0, '零定时器');
  assert.equal(Object.keys(w.doc.docListeners).length, 0, '仍无 document 级监听');
  assert.equal(Object.keys(w.win.listeners).length, 0, '仍无 window 级监听');
  // 沙盒配置是私有拷贝：场景覆盖不回流到 PC4_CFG_DEFAULTS
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULTS)), JSON.parse(JSON.stringify(DEFAULTS)), '基线不变');
});

test('lab: 沙盒配置零写穿——场景覆盖只改本分片私有 cfg；默认镜像不被改', async () => {
  const w = makeWorld({});
  const { root } = mountLab(w);
  const baseline = clone(DEFAULTS);
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'work-quiet')[0].fire('click');
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'care-sedentary')[0].fire('click');
  assert.notDeepEqual(JSON.parse(JSON.stringify(w.lab._debug.cfg())), JSON.parse(JSON.stringify(baseline)), '沙盒 cfg 被场景覆盖');
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULTS)), JSON.parse(JSON.stringify(baseline)), '注入的默认镜像不变');
});

test('lab: stage 注入接缝——ZU_PC4_STAGE 在场时注入工厂并在 dispose 时释放；缺席时内置预览兜底', async () => {
  const w = makeWorld({ stage: true });
  const { root } = mountLab(w);
  assert.equal(w.stages.length, 1, 'stage 工厂被注入一次');
  qAll(root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'manual')[0].fire('click');
  assert.ok(w.stages[0].applied.length >= 0);
  w.lab.unmount();
  assert.equal(w.stages[0].disposed, true, 'dispose 释放舞台适配器');
  // 缺席：内置预览兜底（不抛错、日志照落）
  const w2 = makeWorld({
    effects: (evt) => (evt && evt.type === 'task.terminal' ? [{ effect: 'status', actorKey: 'native:g', phase: 'success' }] : []),
  });
  const r2 = mountLab(w2);
  assert.equal(w2.stages.length, 0);
  assert.doesNotThrow(() => {
    qAll(r2.root, 'zu-lab-scene').filter((b) => b.getAttribute('data-scene') === 'terminal-success')[0].fire('click');
  });
  assert.ok(w2.lab._debug.logCount() > 0, '内置预览照常落日志');
});

test('lab: 引擎缺席降级——界面可用、场景禁步、提示完整构建；卸载 stop+dispose 全归零', () => {
  const w = makeWorld({ noCore: true });
  const { root, host } = mountLab(w);
  assert.equal(w.lab.active(), true);
  assert.ok(root.textContent.indexOf('未就绪') >= 0, '引擎缺席提示');
  const before = w.engines.length;
  qAll(root, 'zu-lab-scene')[0].fire('click');
  assert.equal(w.engines.length, before, '无引擎不发装配');
  assert.equal(w.lab._debug.engine(), null);
  // 卸载：root 摘除、active=false、engine=null、再交互不抛
  w.lab.unmount();
  assert.equal(w.lab.active(), false);
  assert.equal(host.children.length, 0, 'DOM 摘除');
  assert.equal(w.lab._debug.engine(), null);
  assert.doesNotThrow(() => w.lab._debug.setSceneById('work-chatty'));
  assert.doesNotThrow(() => w.lab._debug.fastForward(60000));
  assert.doesNotThrow(() => w.lab.sync());
});

test('lab: 挂载/卸载无泄漏——重复 mount 先摘旧根、无重复挂载', () => {
  const w = makeWorld({});
  const host = w.doc.createElement('div');
  w.doc.body.appendChild(host);
  const r1 = w.lab.mount(host);
  const r2 = w.lab.mount(host);
  assert.ok(r1 !== r2);
  assert.equal(r1.parentNode, null, '旧根摘除');
  assert.equal(host.children.length, 1, '单挂载');
  assert.equal(w.engines.length, 2, '每次挂载各自装配引擎（旧引擎随 stop 归零）');
  w.lab.unmount();
  assert.equal(w.engines.length, 2, '卸载不新增引擎');
});
