'use strict';
/* 额度情绪运行时门面回归（smart-pet-quota-notify.md（git 历史） §2；PC4 Beta P7/X14 出口改版）：
 * 帧驱动（start/stop）、零新增定时器/轮询、睡眠禁自动泡/动画、多窗不重复、previewSet、
 * manualQuery（quota-refresh 复用 + 冷却解除一次）、切源丢弃、mascot 通道缺席不报错。
 * 出口契约（P7 后）：say 经 zuMascotPc4FactSay（mascot 最小事实气泡，V1 zuPetBhv.say 已删）、
 * anim 经 ZU_MASCOT_PC4_API.playAnim、配置读 zuPetClient.pc4View（balance + workMode off 静音）、
 * 睡眠自查经 ZU_MASCOT_PC4_API.getSleepState（manual × 非 awake）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CORE = readOverlayPart('05-pet-quota-core.js');
const RUNTIME = readOverlayPart('05-pet-quota-runtime.js');

const NOW = 1700000000000;

function makeHarness(opts) {
  opts = opts || {};
  const st = {
    requests: [], says: [], anims: [], timers: 0, intervals: 0,
    sleeping: opts.sleeping === true, started: false,
    now: opts.now === undefined ? null : opts.now,   // 传了就是假时钟（只用到 Date.now）
    actors: [{ petKey: 'native:g', visible: true, generation: 'G1' }],
    viewDoc: opts.cfg || null,   // pc4View 权威视图（V1 zuPetBhv.cfg 已删，X14）
  };
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date: st.now === null ? Date : { now: () => st.now }, Math, RegExp, Error, Promise, isNaN,
    pluginRequest: (action, extra, done) => { st.requests.push({ action, extra, done }); return 'r' + st.requests.length; },
    setTimeout: () => { st.timers++; return 0; },
    clearTimeout: () => { },
    setInterval: () => { st.intervals++; return 0; },
    clearInterval: () => { },
  };
  sandbox.isFinite = isFinite;
  sandbox.zuPetClient = { pc4View: () => st.viewDoc };
  if (opts.withBhv) {
    /* V2 表现通道桩（P7 后唯一出口；withBhv 语义改为「通道在场」） */
    sandbox.ZU_MASCOT_PC4_API = {
      listActors: () => st.actors,
      getSleepState: () => (st.sleeping ? { intent: 'manual', phase: 'loop' } : { intent: 'auto', phase: 'awake' }),
      playAnim: (petKey, reqId, animId) => { st.anims.push({ petKey, animId }); return true; },
    };
    sandbox.zuMascotPc4FactSay = (petKey, text, ttlMs) => { st.says.push({ petKey, text, ttlMs }); return true; };
  }
  if (opts.lang) sandbox.L = (zh, en) => (opts.lang === 'en' ? en : zh);
  vm.createContext(sandbox);
  vm.runInContext(CORE + '\n' + RUNTIME, sandbox, { filename: '05-pet-quota.js' });
  st.q = sandbox.zuPetQuota;
  st.sandbox = sandbox;
  st.onFrame = (quota, frame) => sandbox.zuPetQuota.onFrame(quota, frame);
  return st;
}

function quotaFrame(pct, opts) {
  opts = opts || {};
  return {
    active: opts.active || 'bigmodel',
    byProvider: { 'account:bigmodel-start-plan': 'zcode-start' },
    sources: Object.assign({
      bigmodel: { status: 'ok', stale: false, fetchedAt: NOW, windows: { fiveHour: { percent: pct, resetsAt: NOW + 3600000 } } },
    }, opts.sources || {}),
  };
}
const FRAME = { sourceId: 'bigmodel', provider: 'account:bigmodel' };
/* V2 事实通道（zuMascotPc4FactSay）无 kind：手动明细 ttl=10000（sayManual）、自动跨档 ttl=8000（emit）——
 * 按 TTL 区分两条出口（文案会按档位换词，不可作判别）。 */
const isManualDetail = (x) => x && x.ttlMs === 10000;
const manualSays = (s) => s.says.filter(isManualDetail).map((x) => x.text);
const autoSays = (s) => s.says.filter((x) => !isManualDetail(x));

test('runtime: 未 start 不消费帧；start 后 view 就绪；stop 停止', () => {
  const st = makeHarness({});
  st.onFrame(quotaFrame(50), FRAME);
  assert.equal(st.q.view(), null, '未 start：帧被忽略');
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);
  assert.equal(st.q.view().kind, 'windows');
  assert.equal(st.q.view().windows[0].usedPct, 50);
  st.q.stop();
  st.onFrame(quotaFrame(90), FRAME);
  assert.equal(st.q.view().windows[0].usedPct, 50, 'stop 后不再消费');
  st.q.start();   // 幂等
  st.q.start();
  st.onFrame(quotaFrame(90), FRAME);
  assert.equal(st.q.view().windows[0].usedPct, 90);
});

test('runtime: 零新增定时器/轮询（无 setTimeout/setInterval 调用）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  for (let i = 0; i <= 100; i += 20) st.onFrame(quotaFrame(i), FRAME);
  assert.equal(st.timers, 0);
  assert.equal(st.intervals, 0);
});

test('runtime: 跨档事件经事实气泡/playAnim（事实通道独立于 V2 冷却；animHint 非 idle 才 playAnim）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);           // 基线档 2
  st.says.length = 0; st.anims.length = 0;
  st.onFrame(quotaFrame(85), FRAME);           // 2→4 跨档
  assert.equal(st.says.length, 1);
  assert.equal(st.says[0].text, '袋空如洗');
  assert.equal(st.says[0].petKey, 'native:g', '事实气泡出在在场主伙伴头上');
  assert.equal(st.anims.length, 1);
  assert.equal(st.anims[0].animId, 'waiting');
  // 4→5 耗尽：say 文案「分文不剩」+ failed
  st.says.length = 0; st.anims.length = 0;
  st.onFrame(quotaFrame(100), FRAME);
  assert.equal(st.says[0].text, '分文不剩');
  assert.equal(st.anims[0].animId, 'failed');
  // 同帧重放不重复
  st.says.length = 0;
  st.onFrame(quotaFrame(100), FRAME);
  assert.deepEqual(st.says, []);
});

test('runtime: mascot 通道缺席不报错；档位 idle 不发 playAnim', () => {
  const st = makeHarness({});
  st.q.start();
  st.onFrame(quotaFrame(10), FRAME);   // 基线 0
  st.onFrame(quotaFrame(25), FRAME);   // 0→1 跨档：无 mascot 通道，静默吞掉
  assert.equal(st.q.view().windows[0].usedPct, 25);
  const st2 = makeHarness({ withBhv: true, lang: 'en' });
  st2.q.start();
  st2.onFrame(quotaFrame(50), FRAME);
  st2.says.length = 0; st2.anims.length = 0;
  st2.onFrame(quotaFrame(45), FRAME);   // 回落：无事件
  st2.onFrame(quotaFrame(62), FRAME);   // 2→3：normal 档 anim=idle
  assert.equal(st2.says.length, 1);
  assert.equal(st2.says[0].text, 'Frowning at coins');
  assert.deepEqual(st2.anims, [], 'anim=idle 不发 requestAnim');
});

test('runtime: 睡眠禁自动泡/动画（isManualAsleep → 不 say 不 requestAnim）', () => {
  const st = makeHarness({ withBhv: true, sleeping: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);
  st.onFrame(quotaFrame(85), FRAME);
  assert.deepEqual(st.says, []);
  assert.deepEqual(st.anims, []);
});

test('runtime: 主显源 follow（frame.sourceId）→ active 兜底；fixed 模式读 pc4View.balance', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(50), { sourceId: '', provider: '' });
  assert.equal(st.q.view().sourceKey, 'bigmodel', 'frame.sourceId 空 → quota.active');
  // fixed 模式：fixedSourceKey 指向另一源
  const st2 = makeHarness({ withBhv: true, cfg: { balance: { sourceMode: 'fixed', fixedSourceKey: 'zai', cooldownMin: 30, lowThreshold: 20 } } });
  st2.q.start();
  st2.onFrame(quotaFrame(50, { sources: { zai: { status: 'ok', windows: { weekly: { percent: 12, resetsAt: 1 } } } } }), FRAME);
  assert.equal(st2.q.view().sourceKey, 'zai');
  // 固定源缺席 → 回退 follow，不自选其它源
  const st3 = makeHarness({ withBhv: true, cfg: { balance: { sourceMode: 'fixed', fixedSourceKey: 'gone' } } });
  st3.q.start();
  st3.onFrame(quotaFrame(50), FRAME);
  assert.equal(st3.q.view().sourceKey, 'bigmodel');
});

test('runtime: 切源丢弃旧基线（新源首次静默）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(85), FRAME);   // bigmodel 基线 4（静默）
  st.onFrame(quotaFrame(85, { sources: { other: { status: 'ok', windows: { daily: { percent: 60, resetsAt: 1 } } } } }),
    { sourceId: 'other', provider: '' });
  assert.equal(st.q.view().sourceKey, 'other');
  st.says.length = 0;
  st.onFrame(quotaFrame(85, { sources: { other: { status: 'ok', windows: { daily: { percent: 95, resetsAt: 1 } } } } }),
    { sourceId: 'other', provider: '' });
  assert.equal(st.says.length, 1, '新源后续跨档照常');
});

test('runtime: 多窗/多帧不重复（同数据重复帧零事件；不同实例互不串）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);
  st.says.length = 0;
  for (let i = 0; i < 5; i++) st.onFrame(quotaFrame(85), FRAME);
  assert.equal(st.says.length, 1, '同一跨档只发一次');
  const stB = makeHarness({ withBhv: true });   // 另一窗的另一实例
  stB.q.start();
  stB.onFrame(quotaFrame(50), FRAME);
  stB.onFrame(quotaFrame(85), FRAME);
  assert.equal(stB.says.length, 1, '实例间状态独立');
});

test('runtime: previewSet 合成预览视图优先直至清除；真实帧事件照常外发', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);   // 真实基线档 2
  st.q.previewSet(92);
  let v = st.q.view();
  assert.equal(v.kind, 'windows');
  assert.equal(v.windows[0].key, 'preview');
  assert.equal(v.windows[0].usedPct, 92);
  assert.equal(v.windows[0].remainingPct, 8);
  st.onFrame(quotaFrame(85), FRAME);   // 真实跨档事件照常（真实舞台），view() 仍是预览
  assert.equal(st.says.length, 1);
  assert.equal(st.q.view().windows[0].key, 'preview', '预览优先直至清除');
  st.q.previewSet(null);
  assert.equal(st.q.view().windows[0].key, 'fiveHour');
  st.q.previewSet(NaN);   // 非法值按清除处理
  assert.equal(st.q.view().windows[0].key, 'fiveHour');
});

test('runtime: manualQuery 无额度来源时回 false 且不发请求', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();                      // 从未收到额度帧：没有来源
  assert.equal(st.q.manualQuery(null), false, '无来源：false（菜单给「还没有可查看的套餐额度来源」）');
  assert.deepEqual(st.requests, []);
});

test('runtime: manualQuery 睡眠禁用；醒着经 quota-refresh 复用既有链并解除一次冷却', () => {
  const st = makeHarness({ withBhv: true, sleeping: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);
  assert.equal(st.q.manualQuery(null), false, '睡眠中手动查询禁用（回执 false，菜单据此给中性提示）');
  assert.deepEqual(st.requests, [], '睡眠中手动查询禁用');
  st.sleeping = false;
  assert.equal(st.q.manualQuery(null), true, '醒着发出刷新（回执 true）');
  assert.equal(st.requests.length, 1);
  assert.equal(st.requests[0].action, 'quota-refresh');
  assert.equal(st.requests[0].extra.sourceId, 'bigmodel');
  // 冷却解除一次：50→85（档4 事件）→30（回落）→85（冷却内自动抑制 / manual 放行）
  //（v600 起 manualQuery 自己会出一条明细泡，这里只数自动跨档事件）
  const st2 = makeHarness({ withBhv: true });
  st2.q.start();
  st2.onFrame(quotaFrame(50), FRAME);
  st2.onFrame(quotaFrame(85), FRAME);   // 事件#1
  st2.onFrame(quotaFrame(30), FRAME);   // 回落基线 1
  st2.onFrame(quotaFrame(85), FRAME);   // 冷却内自动抑制
  assert.equal(autoSays(st2).length, 1);
  st2.q.manualQuery(null);
  assert.equal(st2.requests.length, 1);
  st2.onFrame(quotaFrame(85), FRAME);   // manual 标记被该帧消费
  assert.equal(autoSays(st2).length, 2, '手动解除一次');
  st2.onFrame(quotaFrame(30), FRAME);
  st2.onFrame(quotaFrame(85), FRAME);   // manual 已消费 → 再次抑制
  assert.equal(autoSays(st2).length, 2);
});

test('runtime: manualQuery（v600）缓存可用 → 立刻出明细泡（manual 类，带点击的舞台与宠物）并照发刷新；后续帧不重复出', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(23), FRAME);
  const rec = { id: 'stage-1' }, actor = { key: 'native:g' };
  assert.equal(st.says.length, 0);
  assert.equal(st.q.manualQuery(rec, actor), true);
  assert.equal(st.requests.length, 1, '刷新照发');
  assert.equal(st.requests[0].action, 'quota-refresh');
  assert.equal(st.says.length, 1, '点了就要看得到');
  assert.equal(st.says[0].text, '金袋叮当：5 小时窗已用 23%。');
  assert.equal(st.says[0].petKey, 'native:g', '事实气泡出在在场宠物头上（V2 petKey 锚定）');
  st.onFrame(quotaFrame(25), FRAME);
  assert.equal(st.says.length, 1, '刷新后的帧不重复出明细（tier 没变也不出自动泡）');
});

test('runtime: manualQuery（v600）缓存不可用 → 立刻说「暂时查不到」并挂 pending；刷新后的新帧（fetchedAt ≥ 点击）可用才再出一次明细；旧帧不消费；只消费一次', () => {
  const T0 = 1800000000000;
  const st = makeHarness({ withBhv: true, now: T0 });
  st.q.start();
  const src = (status, fetchedAt, pct) => ({ status, stale: status !== 'ok', fetchedAt, windows: { fiveHour: { percent: pct, resetsAt: T0 + 3600000 } } });
  st.onFrame(quotaFrame(50, { sources: { bigmodel: src('network_error', T0 - 60000, 50) } }), FRAME);
  assert.equal(st.q.manualQuery({ id: 's' }, null), true);
  assert.equal(st.requests.length, 1);
  assert.equal(st.says.length, 1);
  assert.equal(st.says[0].text, '额度暂时查不到，稍后再试。');
  st.onFrame(quotaFrame(50, { sources: { bigmodel: src('ok', T0 - 5000, 50) } }), FRAME);   // 刷新前的旧帧（哪怕可用）
  assert.equal(st.says.length, 1, 'fetchedAt 早于点击的帧不消费 pending');
  st.onFrame(quotaFrame(23, { sources: { bigmodel: src('ok', T0 + 800, 23) } }), FRAME);     // 刷新成功的那一帧
  assert.equal(st.says.length, 2, '刷新成功后补一次明细');
  assert.equal(st.says[1].text, '金袋叮当：5 小时窗已用 23%。');
  st.onFrame(quotaFrame(24, { sources: { bigmodel: src('ok', T0 + 2000, 24) } }), FRAME);
  assert.equal(st.says.length, 2, 'pending 只消费一次');
});

test('runtime: manualQuery（v600）pending 的作废——刷新后仍不可用不再叠泡；换源作废；超过 60 秒作废；stop 清掉；来源消失后回 false', () => {
  const T0 = 1800000000000;
  const src = (status, fetchedAt, pct) => ({ status, stale: status !== 'ok', fetchedAt, windows: { fiveHour: { percent: pct, resetsAt: T0 + 3600000 } } });
  const bad = () => quotaFrame(50, { sources: { bigmodel: src('network_error', T0 - 60000, 50) } });
  const freshOk = (t) => quotaFrame(23, { sources: { bigmodel: src('ok', t, 23) } });
  // 刷新后仍不可用：不再叠第二条
  let st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(bad(), FRAME); st.q.manualQuery(null);
  st.onFrame(quotaFrame(50, { sources: { bigmodel: src('auth_failed', T0 + 900, 50) } }), FRAME);
  assert.deepEqual(manualSays(st), ['额度暂时查不到，稍后再试。'], '刷新后仍不可用不叠泡，但 pending 已清');
  st.onFrame(freshOk(T0 + 5000), FRAME);
  assert.equal(manualSays(st).length, 1, 'pending 清了之后迟到的可用帧不再补泡');
  // 换源作废
  st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(bad(), FRAME); st.q.manualQuery(null);
  st.onFrame(quotaFrame(60, { sources: { bigmodel: src('ok', T0 + 900, 60), 'zcode-start': src('ok', T0 + 900, 60) } }), { sourceId: 'zcode-start', provider: 'account:bigmodel-start-plan' });
  st.onFrame(freshOk(T0 + 5000), FRAME);
  assert.equal(manualSays(st).length, 1, '换源后 pending 作废');
  // 连点两次：第一次缓存不可用（挂 pending）→ 来了一帧可用但没刷新到的旧帧 → 第二次点击时缓存已可用：
  // 出明细并清掉 pending，刷新后的那一帧不再叠一条
  st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(bad(), FRAME); st.q.manualQuery(null);
  st.onFrame(quotaFrame(50, { sources: { bigmodel: src('ok', T0 - 5000, 50) } }), FRAME);
  st.q.manualQuery(null);
  assert.deepEqual(manualSays(st), ['额度暂时查不到，稍后再试。', '钱袋如常：5 小时窗已用 50%。'], '第二次点击直接出缓存明细');
  st.onFrame(freshOk(T0 + 900), FRAME);
  assert.equal(manualSays(st).length, 2, '第二次点击已清 pending，刷新后的帧不再叠一条');
  // 超过 60 秒作废
  st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(bad(), FRAME); st.q.manualQuery(null);
  st.now = T0 + 61000;
  st.onFrame(freshOk(T0 + 61000), FRAME);
  assert.equal(manualSays(st).length, 1, '60 秒后来的帧不补泡');
  // 边界（独立审查 R3 MINOR-1 / MINOR-2）：fetchedAt 恰好等于点击时刻算「刷新之后」；点击后恰好 60 秒仍补泡，60001 毫秒才作废
  const clickOnBad = () => { const x = makeHarness({ withBhv: true, now: T0 }); x.q.start(); x.onFrame(bad(), FRAME); x.q.manualQuery(null); return x; };
  st = clickOnBad();
  st.onFrame(freshOk(T0), FRAME);
  assert.equal(manualSays(st).length, 2, 'fetchedAt 恰好等于点击时刻：补明细（规格是 ≥）');
  st = clickOnBad();
  st.now = T0 + 60000;
  st.onFrame(freshOk(T0 + 60000), FRAME);
  assert.equal(manualSays(st).length, 2, '点击后恰好 60 秒：仍补明细（规格是「超过 60 秒」才作废）');
  st = clickOnBad();
  st.now = T0 + 60001;
  st.onFrame(freshOk(T0 + 60001), FRAME);
  assert.equal(manualSays(st).length, 1, '点击后 60001 毫秒：作废');
  // stop 清掉
  st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(bad(), FRAME); st.q.manualQuery(null);
  st.q.stop(); st.q.start();
  st.onFrame(freshOk(T0 + 900), FRAME);
  assert.equal(manualSays(st).length, 1, 'stop 后 pending 不再生效');
  // 来源消失：sourceKey 清空 → 回 false（菜单给「还没有可查看的套餐额度来源」），不发刷新
  st = makeHarness({ withBhv: true, now: T0 });
  st.q.start(); st.onFrame(quotaFrame(50), FRAME);
  st.onFrame({ active: '', byProvider: {}, sources: {} }, { sourceId: 'nope', provider: '' });   // 来源整个没了
  assert.equal(st.q.manualQuery(null), false);
  assert.deepEqual(st.requests, [], '来源没了就不发刷新');
  // 早退的另一条路径：快照里没有 sources / sources 坏形状，同样清主显源（独立审查 R3 中断前的发现：这条没有用例）。
  // 整帧为 null 走的是更前面的守卫（不碰任何状态），不在此列。
  for (const bad of [{}, { sources: [] }]) {
    st = makeHarness({ withBhv: true, now: T0 });
    st.q.start(); st.onFrame(quotaFrame(50), FRAME);
    assert.equal(st.q.manualQuery(null), true, '对照：来源在的时候回 true');
    st.requests.length = 0;
    st.onFrame(bad, FRAME);
    assert.equal(st.q.manualQuery(null), false, '帧 ' + JSON.stringify(bad) + '：主显源一并清掉');
    assert.deepEqual(st.requests, []);
  }
});

test('runtime: manualQuery（v600）英文界面出英文明细；zuPetBhv 缺席时不炸、仍回 true', () => {
  let st = makeHarness({ withBhv: true, lang: 'en' });
  st.q.start(); st.onFrame(quotaFrame(23), FRAME);
  assert.equal(st.q.manualQuery(null), true);
  assert.equal(st.says[0].text, 'Coins jingling: 5-hour 23% used.');
  st = makeHarness({});
  st.q.start(); st.onFrame(quotaFrame(23), FRAME);
  assert.equal(st.q.manualQuery(null), true);
  assert.equal(st.requests.length, 1);
});

test('runtime: 额度帧缺席/坏形状不炸（sources 缺失 → view=null）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(null, FRAME);
  assert.equal(st.q.view(), null);
  st.onFrame({}, FRAME);
  assert.equal(st.q.view(), null);
  st.onFrame({ sources: [] }, FRAME);   // 非对象 sources
  assert.equal(st.q.view(), null);
  st.onFrame({ active: 'zz', sources: quotaFrame(50).sources }, { sourceId: 'nope', provider: '' });   // 主显源与 active 都不在 sources
  assert.equal(st.q.view(), null);
});
