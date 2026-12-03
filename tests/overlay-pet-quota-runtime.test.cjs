'use strict';
/* 额度情绪运行时门面回归（specs/smart-pet-quota-notify.md §2，interfaces §5/§8）：
 * 帧驱动（start/stop）、零新增定时器/轮询、睡眠禁自动泡/动画、多窗不重复、previewSet、
 * manualQuery（quota-refresh 复用 + 冷却解除一次）、切源丢弃、zuPetBhv 缺席不报错。 */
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
  };
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date, Math, RegExp, Error, Promise, isNaN,
    pluginRequest: (action, extra, done) => { st.requests.push({ action, extra, done }); return 'r' + st.requests.length; },
    setTimeout: () => { st.timers++; return 0; },
    clearTimeout: () => { },
    setInterval: () => { st.intervals++; return 0; },
    clearInterval: () => { },
  };
  sandbox.isFinite = isFinite;
  if (opts.withBhv) {
    sandbox.zuPetBhv = {
      cfg: opts.cfg ? () => opts.cfg : () => null,
      isManualAsleep: (rec) => st.sleeping === true,
      say: (rec, actor, kind, text, sayOpts) => { st.says.push({ kind, text, opts: sayOpts, rec: rec === undefined ? 'undef' : rec }); return {}; },
      requestAnim: (rec, petKey, animId, ttlMs) => { st.anims.push({ animId, ttlMs }); return { cancel() { } }; },
    };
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

test('runtime: 跨档事件经 zuPetBhv.say/requestAnim（animHint 非 idle 才 requestAnim）', () => {
  const st = makeHarness({ withBhv: true });
  st.q.start();
  st.onFrame(quotaFrame(50), FRAME);           // 基线档 2
  st.says.length = 0; st.anims.length = 0;
  st.onFrame(quotaFrame(85), FRAME);           // 2→4 跨档
  assert.equal(st.says.length, 1);
  assert.equal(st.says[0].kind, 'lowQuota');
  assert.equal(st.says[0].text, '袋空如洗');
  assert.equal(st.says[0].opts.windowKey, 'fiveHour');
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

test('runtime: zuPetBhv 缺席不报错；档位 idle 不发 requestAnim', () => {
  const st = makeHarness({});
  st.q.start();
  st.onFrame(quotaFrame(10), FRAME);   // 基线 0
  st.onFrame(quotaFrame(25), FRAME);   // 0→1 跨档：无 bhv，静默吞掉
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

test('runtime: 主显源 follow（frame.sourceId）→ active 兜底；fixed 模式读 zuPetBhv.cfg', () => {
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
  const st2 = makeHarness({ withBhv: true });
  st2.q.start();
  st2.onFrame(quotaFrame(50), FRAME);
  st2.onFrame(quotaFrame(85), FRAME);   // 事件#1
  st2.onFrame(quotaFrame(30), FRAME);   // 回落基线 1
  st2.onFrame(quotaFrame(85), FRAME);   // 冷却内自动抑制
  assert.equal(st2.says.length, 1);
  st2.q.manualQuery(null);
  assert.equal(st2.requests.length, 1);
  st2.onFrame(quotaFrame(85), FRAME);   // manual 标记被该帧消费
  assert.equal(st2.says.length, 2, '手动解除一次');
  st2.onFrame(quotaFrame(30), FRAME);
  st2.onFrame(quotaFrame(85), FRAME);   // manual 已消费 → 再次抑制
  assert.equal(st2.says.length, 2);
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
