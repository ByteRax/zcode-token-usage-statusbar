'use strict';
/* tests/overlay-pet-behavior-core.test.cjs —— Pet 3.0 行为纯逻辑层边界（specs/smart-pet-behavior.md §2/§3/§4/§5/§7/§8）。
 * 分片经 tests/helpers/overlay-extract.cjs 读取、node:vm 跑进手工 context（顶层零副作用，只取符号）。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadCore() {
  const src = readOverlayPart('05-pet-behavior-core.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInNewContext(src, sandbox, { filename: '05-pet-behavior-core.js' });
  return sandbox;
}
const C = loadCore();

/* ---------- 身份 ---------- */
test('petKey valid: native single letters and mini trio', () => {
  for (const k of ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2']) {
    assert.equal(C.zuPetBhvPetKeyValid(k), true, k);
  }
});
test('petKey valid: library prefixes', () => {
  for (const k of ['acp-a1', 'petdex-x.y_z-9', 'cxp-abc123', 'local-p1']) {
    assert.equal(C.zuPetBhvPetKeyValid(k), true, k);
  }
});
test('petKey invalid: wrong shapes are rejected', () => {
  for (const k of ['native:', 'native:G', 'native:m3', 'native:gg', 'acp-', 'acp-A1', 'unknown-x', '', null, undefined, 'native:g extra']) {
    assert.equal(C.zuPetBhvPetKeyValid(k), false, String(k));
  }
});
test('actorInstanceId joins gen|stage|pet with pipes', () => {
  assert.equal(C.zuPetBhvActorInstanceId('gen1', 'host-a', 'native:g'), 'gen1|host-a|native:g');
  assert.equal(C.zuPetBhvActorInstanceId(null, '', 'acp-x'), '||acp-x');
});

/* ---------- 相位基底 ---------- */
test('phaseBase: rawPhase wins (pendingApproval -> waiting)', () => {
  assert.equal(C.zuPetBhvPhaseBase('thinking', 'pendingApproval'), 'waiting');
});
test('phaseBase: completedInterrupted -> interrupted regardless of phase', () => {
  assert.equal(C.zuPetBhvPhaseBase('thinking', 'completedInterrupted'), 'interrupted');
  assert.equal(C.zuPetBhvPhaseBase('', 'completedInterrupted'), 'interrupted');
});
test('phaseBase: null/undefined phase -> idle (no data / mount only)', () => {
  assert.equal(C.zuPetBhvPhaseBase(null, ''), 'idle');
  assert.equal(C.zuPetBhvPhaseBase(undefined, ''), 'idle');
});
test('phaseBase: empty string phase without rawPhase -> unknown', () => {
  assert.equal(C.zuPetBhvPhaseBase('', ''), 'unknown');
});
test('phaseBase: known work phases and terminals pass through', () => {
  for (const p of ['thinking', 'typing', 'building', 'subagent', 'compacting', 'success', 'error', 'waiting']) {
    assert.equal(C.zuPetBhvPhaseBase(p, ''), p, p);
  }
});
test('phaseBase: garbage -> unknown', () => {
  assert.equal(C.zuPetBhvPhaseBase('dancing', ''), 'unknown');
  assert.equal(C.zuPetBhvPhaseBase(42, ''), 'unknown');
});

/* ---------- 终态策略（照 reference-logic 基线全边界） ---------- */
const goalEv = { sessionId: 's', turnId: 't', verified: true, phase: 'success', goal: { goalStatus: 'verifying' }, goalId: 'g1' };
test('terminal: goal middle turn success -> result', () => {
  assert.equal(C.zuPetBhvTerminalPolicy(goalEv), 'result');
});
test('terminal: goal verified -> success once', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, goal: { goalStatus: 'verified' } }), 'success');
});
test('terminal: goal failed and notSatisfied -> error', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, goal: { goalStatus: 'failed' } }), 'error');
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, goal: { goalStatus: 'notSatisfied' } }), 'error');
});
test('terminal: goal paused -> interrupted', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, goal: { goalStatus: 'paused' } }), 'interrupted');
});
test('terminal: goal error mid-run is error regardless of context', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, phase: 'error' }), 'error');
});
test('terminal: missing goalId in goal scope -> unknown (fail-closed)', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, goalId: null }), 'unknown');
});
test('terminal: missing session/turn identity -> unknown', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, sessionId: '' }), 'unknown');
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, turnId: '' }), 'unknown');
});
test('terminal: unverified -> unknown', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, verified: false }), 'unknown');
});
test('terminal: cancelled arrives as interrupted phase -> interrupted, no party', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ ...goalEv, phase: 'interrupted', rawPhase: 'completedInterrupted' }), 'interrupted');
});
test('terminal: ordinary turn passes phase through', () => {
  assert.equal(C.zuPetBhvTerminalPolicy({ sessionId: 's', turnId: 't', verified: true, phase: 'success', goal: null }), 'success');
  assert.equal(C.zuPetBhvTerminalPolicy({ sessionId: 's', turnId: 't', verified: true, phase: 'error', goal: null }), 'error');
});
test('terminal: null event -> unknown', () => {
  assert.equal(C.zuPetBhvTerminalPolicy(null), 'unknown');
});

/* ---------- 事件归约 ---------- */
function mkStore() { return C.zuPetBhvNewStore(); }
test('reduce: basic projection returns base/policy/waiting', () => {
  const st = mkStore();
  const r = C.zuPetBhvReduce(st, { sessionId: 's1', turnId: 't1', phase: 'thinking', seq: 1, verified: true });
  assert.equal(r.dropped, false);
  assert.equal(r.base, 'thinking');
  assert.equal(r.waiting, false);
  assert.equal(st.sessions.s1.base, 'thinking');
});
test('reduce: missing sessionId dropped entirely', () => {
  const st = mkStore();
  const r = C.zuPetBhvReduce(st, { sessionId: '', turnId: 't', phase: 'idle', seq: 1 });
  assert.equal(r.dropped, true);
});
test('reduce: late seq dropped (out of order)', () => {
  const st = mkStore();
  assert.equal(C.zuPetBhvReduce(st, { sessionId: 's', phase: 'thinking', seq: 5, verified: true }).dropped, false);
  assert.equal(C.zuPetBhvReduce(st, { sessionId: 's', phase: 'typing', seq: 2, verified: true }).dropped, true);
  assert.equal(st.sessions.s.base, 'thinking');   // 迟到事件不改状态
});
test('reduce: duplicate seq dropped', () => {
  const st = mkStore();
  C.zuPetBhvReduce(st, { sessionId: 's', phase: 'thinking', seq: 3, verified: true });
  assert.equal(C.zuPetBhvReduce(st, { sessionId: 's', phase: 'typing', seq: 3, verified: true }).dropped, true);
});
test('reduce: generation change rebuilds session without replaying terminal', () => {
  const st = mkStore();
  const e1 = { sessionId: 's', turnId: 't1', phase: 'success', seq: 1, generation: 'g1', verified: true };
  const r1 = C.zuPetBhvReduce(st, e1);
  assert.equal(r1.celebrate, true);
  // 同键重放（同代，seq 更大）不庆祝
  const r2 = C.zuPetBhvReduce(st, { ...e1, seq: 2 });
  assert.equal(r2.celebrate, false);
  // 换代重建：seq 序列随之重置，但重放同键终态仍不庆祝（termSeen 全局保留）
  const r3 = C.zuPetBhvReduce(st, { sessionId: 's', turnId: 't1', phase: 'success', seq: 1, generation: 'g2', verified: true });
  assert.equal(r3.celebrate, false);
  assert.equal(r3.base, 'success');
});
test('reduce: missing ordering evidence -> verified forced false -> unknown policy', () => {
  const st = mkStore();
  const r = C.zuPetBhvReduce(st, { sessionId: 's', turnId: 't1', phase: 'success', verified: true });
  assert.equal(r.policy, 'unknown');
  assert.equal(r.celebrate, false);
});
test('reduce: error celebrates once per sid:turnId', () => {
  const st = mkStore();
  const e = { sessionId: 's', turnId: 't9', phase: 'error', seq: 1, verified: true };
  assert.equal(C.zuPetBhvReduce(st, e).celebrate, true);
  assert.equal(C.zuPetBhvReduce(st, { ...e, seq: 2 }).celebrate, false);
});
test('reduce: termSeen LRU bounded at 256 and evicts oldest', () => {
  const st = mkStore();
  for (let i = 0; i < 300; i++) {
    C.zuPetBhvReduce(st, { sessionId: 's', turnId: 'turn-' + i, phase: 'success', seq: i + 1, verified: true });
  }
  assert.equal(st.termKeys.length, C.ZU_PET_BHV_TERM_MAX);
  // 最旧的 turn-0..43 已被逐出：重放 turn-0 会再次庆祝（有界语义）
  const again = C.zuPetBhvReduce(st, { sessionId: 's', turnId: 'turn-0', phase: 'success', seq: 999, verified: true });
  assert.equal(again.celebrate, true);
});
test('reduce: session LRU bounded at 32', () => {
  const st = mkStore();
  for (let i = 0; i < 40; i++) {
    C.zuPetBhvReduce(st, { sessionId: 'sid-' + i, phase: 'idle', seq: 1, verified: true });
  }
  assert.ok(st.sessionKeys.length <= C.ZU_PET_BHV_SESSION_MAX, 'sessions bounded, got ' + st.sessionKeys.length);
  assert.equal(st.sessions['sid-0'], undefined);   // 最旧被逐出
  assert.ok(st.sessions['sid-39']);
});

/* ---------- 气泡仲裁 ---------- */
const mkCand = (kind, expiresAt) => ({ kind, expiresAt });
test('pickBubble: priority waiting>error>success>manual>weather>lowQuota>work>whisper>click', () => {
  const now = 1000;
  const cands = ['click', 'whisper', 'work', 'lowQuota', 'weather', 'manual', 'success', 'error', 'waiting'].map(k => mkCand(k, null));
  const st = { hidden: false, disposed: false, chatOpen: false, sleep: 'awake' };
  assert.equal(C.zuPetBhvPickBubble(st, cands, now).kind, 'waiting');
});
test('pickBubble: expired candidates skipped', () => {
  const st = { sleep: 'awake' };
  const cands = [mkCand('error', 900), mkCand('work', null)];
  assert.equal(C.zuPetBhvPickBubble(st, cands, 1000).kind, 'work');
});
test('pickBubble: infinite/NaN expiresAt treated expired', () => {
  const st = { sleep: 'awake' };
  assert.equal(C.zuPetBhvPickBubble(st, [mkCand('error', Infinity)], 1000), null);
});
test('pickBubble: sleep accepts only dream/wake', () => {
  const st = { sleep: 'loop' };
  const cands = [mkCand('waiting', null), mkCand('dream', 5000), mkCand('wake', 5000)];
  assert.equal(C.zuPetBhvPickBubble(st, cands, 0).kind, 'dream');   // dream rank 0 优先于 wake
});
test('pickBubble: sleep without dream -> null', () => {
  const st = { sleep: 'loop' };
  assert.equal(C.zuPetBhvPickBubble(st, [mkCand('waiting', null)], 0), null);
});
test('pickBubble: dream/wake excluded when awake', () => {
  const st = { sleep: 'awake' };
  assert.equal(C.zuPetBhvPickBubble(st, [mkCand('dream', 5000), mkCand('click', 5000)], 0).kind, 'click');
});
test('pickBubble: hidden/disposed/chatOpen -> null', () => {
  const cands = [mkCand('waiting', null)];
  assert.equal(C.zuPetBhvPickBubble({ hidden: true, sleep: 'awake' }, cands, 0), null);
  assert.equal(C.zuPetBhvPickBubble({ disposed: true, sleep: 'awake' }, cands, 0), null);
  assert.equal(C.zuPetBhvPickBubble({ chatOpen: true, sleep: 'awake' }, cands, 0), null);
});
test('pickBubble: unknown kinds ignored, empty -> null', () => {
  const st = { sleep: 'awake' };
  assert.equal(C.zuPetBhvPickBubble(st, [mkCand('banana', null), null], 0), null);
});
test('pickBubble: tie keeps first candidate (stable)', () => {
  const st = { sleep: 'awake' };
  const cands = [mkCand('error', null), mkCand('error', null)];
  assert.ok(C.zuPetBhvPickBubble(st, cands, 0) === cands[0]);
});

/* ---------- 主伙伴 ---------- */
test('primary: preferred awake wins', () => {
  const roster = [{ key: 'a', enabled: true, sleeping: false }, { key: 'b', enabled: true, sleeping: false }];
  assert.equal(C.zuPetBhvPrimaryPet('b', roster), 'b');
});
test('primary: preferred sleeping yields to first awake fallback', () => {
  const roster = [{ key: 'a', enabled: true, sleeping: true }, { key: 'b', enabled: true, sleeping: false }];
  assert.equal(C.zuPetBhvPrimaryPet('a', roster), 'b');
});
test('primary: preferred missing -> first ready', () => {
  const roster = [{ key: 'a', enabled: true, sleeping: false }];
  assert.equal(C.zuPetBhvPrimaryPet('zz', roster), 'a');
});
test('primary: disabled skipped', () => {
  const roster = [{ key: 'a', enabled: false, sleeping: false }, { key: 'b', enabled: true, sleeping: false }];
  assert.equal(C.zuPetBhvPrimaryPet('a', roster), 'b');
});
test('primary: all asleep or empty -> null', () => {
  assert.equal(C.zuPetBhvPrimaryPet('a', [{ key: 'a', enabled: true, sleeping: true }]), null);
  assert.equal(C.zuPetBhvPrimaryPet(null, []), null);
});

/* ---------- 间隔表 ---------- */
const MIN = 60000;
/* 间隔函数返回 vm 域数组：跨 realm 断言先展开（tests.md §2 VM 坑）。 */
test('whisper interval: quiet off, normal 8-15, lively 3-7', () => {
  assert.equal(C.zuPetBhvWhisperInterval({ mode: 'quiet' }), null);
  const n = C.zuPetBhvWhisperInterval({ mode: 'normal' });
  assert.deepEqual([...n], [8 * MIN, 15 * MIN]);
  const l = C.zuPetBhvWhisperInterval({ mode: 'lively' });
  assert.deepEqual([...l], [3 * MIN, 7 * MIN]);
});
test('whisper interval: custom clamps >=2min, range [n, n+3]', () => {
  assert.deepEqual([...C.zuPetBhvWhisperInterval({ mode: 'custom', customMin: 5 })], [5 * MIN, 8 * MIN]);
  assert.deepEqual([...C.zuPetBhvWhisperInterval({ mode: 'custom', customMin: 0 })], [2 * MIN, 5 * MIN]);
  assert.deepEqual([...C.zuPetBhvWhisperInterval({ mode: 'custom', customMin: 120 })], [120 * MIN, 123 * MIN]);
});
test('whisper interval: missing/invalid mode falls back to normal', () => {
  assert.deepEqual([...C.zuPetBhvWhisperInterval(null)], [8 * MIN, 15 * MIN]);
  assert.deepEqual([...C.zuPetBhvWhisperInterval({ mode: 'walrus' })], [8 * MIN, 15 * MIN]);
});
test('dream interval: disabled -> null; defaults 15-30; clamps and max<=min fixup', () => {
  assert.equal(C.zuPetBhvDreamInterval({ dreamEnabled: false }), null);
  assert.equal(C.zuPetBhvDreamInterval(null), null);
  assert.deepEqual([...C.zuPetBhvDreamInterval({ dreamEnabled: true, dreamMin: 15, dreamMax: 30 })], [15 * MIN, 30 * MIN]);
  assert.deepEqual([...C.zuPetBhvDreamInterval({ dreamEnabled: true, dreamMin: 1, dreamMax: 500 })], [5 * MIN, 180 * MIN]);
  assert.deepEqual([...C.zuPetBhvDreamInterval({ dreamEnabled: true, dreamMin: 30, dreamMax: 30 })], [30 * MIN, 35 * MIN]);
});

/* ---------- 意图合并 ---------- */
test('mergeIntent: distinct fields kept, same field latest wins', () => {
  const out = C.zuPetBhvMergeIntent({ 'work.bubble': false, 'physics.preset': 'steady' }, { 'physics.preset': 'bouncy' });
  assert.equal(out['work.bubble'], false);
  assert.equal(out['physics.preset'], 'bouncy');
});
test('mergeIntent: __proto__ key rejected (JSON.parse trick)', () => {
  assert.throws(() => C.zuPetBhvMergeIntent({}, JSON.parse('{"__proto__": {}}')));
});
test('mergeIntent: constructor/prototype and nested bad segments rejected', () => {
  assert.throws(() => C.zuPetBhvMergeIntent({ constructor: 1 }, {}));
  assert.throws(() => C.zuPetBhvMergeIntent({ 'pets.x.prototype': 1 }, {}));
  assert.throws(() => C.zuPetBhvMergeIntent({}, { 'a.__proto__.b': 1 }));
});
test('mergeIntent: no pollution of Object.prototype', () => {
  try { C.zuPetBhvMergeIntent({}, JSON.parse('{"__proto__": {"polluted": 1}}')); } catch (e) { }
  assert.equal({}.polluted, undefined);
});
test('mergeIntent: empty/null groups yield empty object', () => {
  assert.equal(Object.keys(C.zuPetBhvMergeIntent(null, null)).length, 0);   // 跨 realm 不比原型
});

/* ---------- 一次性动画 ---------- */
test('animUsable: expired dropped', () => {
  const req = { kind: 'click', animId: 'wave', createdAt: 0, expiresAt: 1000, terminal: false };
  assert.equal(C.zuPetBhvAnimUsable(req, {}, 1001), false);
  assert.equal(C.zuPetBhvAnimUsable(req, {}, 1000), true);
});
test('animUsable: hidden/sleeping dropped', () => {
  const req = { kind: 'click', animId: 'wave', createdAt: 0, expiresAt: 10000, terminal: false };
  assert.equal(C.zuPetBhvAnimUsable(req, { hidden: true }, 1), false);
  assert.equal(C.zuPetBhvAnimUsable(req, { sleeping: true }, 1), false);
});
test('animUsable: terminal must match current turn and <=10s recovery window', () => {
  const req = { kind: 'success', animId: 'review', createdAt: 0, expiresAt: 900000, terminal: true, turnKey: 's:t1' };
  assert.equal(C.zuPetBhvAnimUsable(req, { turnKey: 's:t2' }, 1), false);
  assert.equal(C.zuPetBhvAnimUsable(req, { turnKey: 's:t1' }, C.ZU_PET_BHV_TERMINAL_REPLAY_MS), true);
  assert.equal(C.zuPetBhvAnimUsable(req, { turnKey: 's:t1' }, C.ZU_PET_BHV_TERMINAL_REPLAY_MS + 1), false);
});
test('animUsable: non-terminal ignores turnKey and recovery window beyond ttl', () => {
  const req = { kind: 'click', animId: 'poke', createdAt: 0, expiresAt: 3000, terminal: false, turnKey: 's:t1' };
  assert.equal(C.zuPetBhvAnimUsable(req, { turnKey: 's:t9' }, 2000), true);
});
test('animPick: priority error > success > waiting > manual > click > lowQuota, tie newest wins', () => {
  const now = 5000;
  const reqs = [
    { kind: 'click', animId: 'c', createdAt: 1, expiresAt: now + 9999, terminal: false },
    { kind: 'lowQuota', animId: 'l', createdAt: 2, expiresAt: now + 9999, terminal: false },
    { kind: 'error', animId: 'e', createdAt: 3, expiresAt: now + 9999, terminal: true }
  ];
  assert.equal(C.zuPetBhvAnimPick(reqs, { turnKey: 's:t' }, now), 'e');
  const ties = [
    { kind: 'click', animId: 'old', createdAt: 1, expiresAt: now + 9999, terminal: false },
    { kind: 'click', animId: 'new', createdAt: 2, expiresAt: now + 9999, terminal: false }
  ];
  assert.equal(C.zuPetBhvAnimPick(ties, {}, now), 'new');
  assert.equal(C.zuPetBhvAnimPick([], {}, now), null);
});

/* ---------- 台词库（原创性抽检：zh/en 条数与禁词） ---------- */
test('lines: idle/dream/click have >=3 zh and >=3 en lines', () => {
  for (const cat of ['idle', 'dream', 'click']) {
    const p = C.ZU_PET_BHV_LINES[cat];
    assert.ok(p.zh.length >= 3, cat + ' zh count');
    assert.ok(p.en.length >= 3, cat + ' en count');
  }
});
test('lines: all six work phases have >=2 zh and >=2 en lines', () => {
  const phases = ['thinking', 'typing', 'building', 'subagent', 'compacting', 'waiting'];
  for (const ph of phases) {
    const w = C.ZU_PET_BHV_LINES.work[ph];
    assert.ok(w && w.zh.length >= 2 && w.en.length >= 2, ph);
  }
});
test('lines: no marketing / payment-nagging vocabulary in zh or en', () => {
  const banned = ['购买', '付费', '升级套餐', '优惠', '开通会员', 'buy now', 'subscribe', 'upgrade your plan', 'premium'];
  const all = [];
  for (const cat of ['idle', 'dream', 'click']) {
    all.push(...C.ZU_PET_BHV_LINES[cat].zh, ...C.ZU_PET_BHV_LINES[cat].en);
  }
  for (const ph of Object.keys(C.ZU_PET_BHV_LINES.work)) {
    const w = C.ZU_PET_BHV_LINES.work[ph];
    all.push(...w.zh, ...w.en);
  }
  for (const line of all) {
    for (const b of banned) assert.equal(line.toLowerCase().includes(b), false, line + ' contains ' + b);
  }
});
test('linePick: stable modulo pick, empty pool null, negative salt safe (abs then mod)', () => {
  const pool = ['a', 'b', 'c'];
  assert.equal(C.zuPetBhvLinePick(pool, 0), 'a');
  assert.equal(C.zuPetBhvLinePick(pool, 4), 'b');
  assert.equal(C.zuPetBhvLinePick(pool, -1), 'b');
  assert.equal(C.zuPetBhvLinePick(pool, -4), 'b');
  assert.equal(C.zuPetBhvLinePick([], 1), null);
  assert.equal(C.zuPetBhvLinePick(null, 1), null);
});
