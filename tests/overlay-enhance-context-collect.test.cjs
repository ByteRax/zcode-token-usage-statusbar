'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v521 增强会话上下文采集（prompt-enhance.md（git 历史）「会话上下文」，issue #553）：
 * 05-enhance-context-collect.js 分片的归属证明链、一次有界读取与 finally 释放。
 * 本工作树不含 A04 的 05-enhance-context-core.js，zaEcBuild 以同名桩注入 ctx，
 * 记录收到的 snapshot/opts，从而独立验证采集层；桥 API 用 window 桩并计数。
 * 对应测试矩阵 A02（draft 零读取）/A04（各 unavailable 码）/A06（同 SID 异身份
 * 只认精确唯一 key）/A08（子代理禁 acquire）/A15（不触统计缓存与 editPresentation）。 */

const SRC = readOverlayPart('05-enhance-context-collect.js');

const SID = 'sess_synth_a';
const WS = '/synth/ws-a';
const OPTS = { requestedTurns: 3, maxChars: 12000, capacityTokens: 8192, fixedTokens: 100, draftText: 'SYNTH_DRAFT' };

/* readPaneScope 的返回对象形状（01 分片）：identity 已 trim、可为空串 */
function mkScope(o) {
  o = o || {};
  return {
    sid: o.sid || SID,
    identity: o.identity === undefined ? '' : o.identity,
    workspacePath: o.path || WS,
    remoteSessionId: o.remote || '',
  };
}
function expectedKeyFor(s) {
  return '__base__ ' + ((s.identity && s.identity.trim()) || s.workspacePath);
}
function diagEntry(key, topic) {
  return { key, topic: topic || 'conversation/' + SID, status: 'live', seq: 108 };
}
/* 合成快照（形态按 a02 夹具：rows.window 为 rowId 升序尾部窗口） */
function mkSnapshot(sid, o) {
  o = o || {};
  return {
    sessionId: sid,
    logEpoch: o.logEpoch === undefined ? 'epoch-synth-1' : o.logEpoch,
    seq: o.seq === undefined ? 108 : o.seq,
    control: { phase: 'idle' },
    rows: {
      totalCount: o.totalCount === undefined ? 3 : o.totalCount,
      firstRowId: o.firstRowId === undefined ? 1 : o.firstRowId,
      window: o.window || [
        { rowId: 1, turnId: 't1', kind: 'turnHeader', origin: 'userInput', executionKind: 'agent', state: 'completedSuccess' },
        { rowId: 2, turnId: 't1', kind: 'userInput', origin: 'realUser', text: 'SYNTH_U' },
        { rowId: 3, turnId: 't1', kind: 'assistantText', state: 'complete', text: 'SYNTH_A' },
      ],
    },
  };
}
/* 只读 store 桩：getState/off 计数；可选注入 getState 抛错、editPresentation 读守卫 */
function mkStore(o) {
  o = o || {};
  const store = { getStateCalls: 0, offCalls: 0 };
  const snap = o.snapshot === undefined ? mkSnapshot(SID) : o.snapshot;
  const state = o.state === undefined ? { status: 'live', loadingOlder: false, snapshot: snap } : o.state;
  if (o.guardEditPresentation) {
    Object.defineProperty(state, 'editPresentation', {
      get() { throw new Error('SYNTH_EP_READ_FORBIDDEN'); },
      enumerable: true, configurable: true,
    });
  }
  store.getState = function () {
    store.getStateCalls++;
    if (o.getStateThrows) throw new Error('SYNTH_GETSTATE_DOWN');
    return state;
  };
  store.off = function () { store.offCalls++; };
  return store;
}

function makeCtx(cfg) {
  cfg = cfg || {};
  const calls = { diag: 0, get: 0, acquire: 0 };
  const ctx = {};
  ctx.__calls = calls;
  ctx.__buildCalls = [];
  ctx.__getReqs = [];
  /* zuEcBuild 桩：A04 分片在本工作树缺席；断言分片没有覆盖这个名字（无顶层重名） */
  const buildStub = function (snap, opts) {
    ctx.__buildCalls.push({ snap, opts });
    if (typeof ctx.__buildImpl === 'function') return ctx.__buildImpl(snap, opts);
    return {
      state: 'used', requestedTurns: (opts && opts.requestedTurns) || 0, actualTurns: 1,
      messages: [{ role: 'user', content: 'SYNTH_U' }, { role: 'assistant', content: 'SYNTH_A' }],
      truncated: false, contextChars: 14, contextBytes: 14, scannedRows: 4,
    };
  };
  ctx.zuEcBuild = buildStub;
  ctx.__buildStub = buildStub;
  const win = {};
  ctx.window = win;
  win.__zusageConversationDiagnostics = function () {
    calls.diag++;
    if (cfg.diagThrows) throw new Error('SYNTH_DIAG_DOWN');
    return { keys: [], sessions: cfg.sessions || [] };
  };
  win.__zusageGetExistingConversationStore = function (req) {
    calls.get++;
    ctx.__getReqs.push(req);
    if (cfg.getThrows) throw new TypeError('invalid scope');
    return cfg.store || null;
  };
  /* A08 守卫：一旦被调用立即抛错并计数——采集层绝不该碰 acquire */
  win.__zusageAcquireConversationStore = function () {
    calls.acquire++;
    throw new Error('SYNTH_ACQUIRE_FORBIDDEN');
  };
  if (cfg.noBridge) {
    delete win.__zusageGetExistingConversationStore;
    delete win.__zusageConversationDiagnostics;
  }
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: '05-enhance-context-collect.js' });
  return ctx;
}

/* unavailable 结果的统一断言：状态、reason、messages 空、getState 至多 1 次 */
function assertUnavail(r, state, reason, ctx, store) {
  assert.equal(r.state, state);
  assert.equal(r.reason, reason);
  assert.equal(r.messages.length, 0);   // vm realm 的数组原型与宿主不同，不 deepEqual
  assert.equal(r.truncated, false);
  if (ctx) {
    assert.ok(ctx.__calls.get <= 1, 'getExisting 至多 1 次');
    if (store) assert.ok(store.getStateCalls <= 1, 'getState 至多 1 次');
  }
}

test('分片不重名：未覆盖注入的 zuEcBuild 桩，顶层只有 zuEc 前缀新名', () => {
  const ctx = makeCtx({});
  assert.strictEqual(ctx.zuEcBuild, ctx.__buildStub);
  assert.equal(typeof ctx.zuEcBridgePresent, 'function');
  assert.equal(typeof ctx.zuEcCollect, 'function');
});

test('A02 draft pane：有效 scope 直接 empty/draft_session，零桥调用零 store 读取', () => {
  const ctx = makeCtx({ sessions: [diagEntry(expectedKeyFor(mkScope()))] });
  const r = ctx.zuEcCollect(mkScope(), 'draft', OPTS);
  assert.equal(r.state, 'empty');
  assert.equal(r.reason, 'draft_session');
  assert.equal(r.messages.length, 0);
  assert.equal(r.actualTurns, 0);
  assert.equal(r.proof.readCount, 0);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.proof));
  assert.equal(ctx.__calls.diag, 0);
  assert.equal(ctx.__calls.get, 0);
  assert.equal(ctx.__calls.acquire, 0);
});

test('scope 缺失：unavailable/scope_unknown，零读取', () => {
  const ctx = makeCtx({ sessions: [diagEntry(expectedKeyFor(mkScope()))] });
  assertUnavail(ctx.zuEcCollect(null, SID, OPTS), 'unavailable', 'scope_unknown', ctx);
  assert.equal(ctx.__calls.diag, 0);
  assert.equal(ctx.__calls.get, 0);
});

test('A06 远端 scope：remote_unsupported，零桥调用零 store 读取', () => {
  const ctx = makeCtx({ sessions: [diagEntry('remote-1 /synth/ws-a')] });
  assertUnavail(ctx.zuEcCollect(mkScope({ remote: 'remote-1' }), SID, OPTS), 'unavailable', 'remote_unsupported', ctx);
  assert.equal(ctx.__calls.diag, 0);
  assert.equal(ctx.__calls.get, 0);
  assert.equal(ctx.__calls.acquire, 0);
});

test('A08 子代理窗格：subagent_unsupported，acquire 未被调用（在桥判定之前拦截）', () => {
  const ctx = makeCtx({ sessions: [diagEntry(expectedKeyFor(mkScope()), 'conversation/sess_subagent_x')] });
  assertUnavail(ctx.zuEcCollect(mkScope({ sid: 'sess_subagent_x' }), 'sess_subagent_x', OPTS),
    'unavailable', 'subagent_unsupported', ctx);
  assert.equal(ctx.__calls.acquire, 0);
  assert.equal(ctx.__calls.diag, 0);
  assert.equal(ctx.__calls.get, 0);
});

test('A04 桥缺失：bridge_missing，diagnostics/get 均未调用', () => {
  const ctx = makeCtx({ noBridge: true, sessions: [diagEntry(expectedKeyFor(mkScope()))] });
  assertUnavail(ctx.zuEcCollect(mkScope(), SID, OPTS), 'unavailable', 'bridge_missing', ctx);
  assert.equal(ctx.__calls.diag, 0);
  assert.equal(ctx.__calls.get, 0);
});

test('A04 归属 0 个（异 workspace / 异 remote key / diag 抛错返回空）→ owner_ambiguous，零 store 读取', () => {
  for (const sessions of [
    [diagEntry('__base__ /synth/ws-b')],                 // 同 topic、异 workspace key
    [diagEntry('remote-1 /synth/ws-a')],                 // 同 topic、远端 key（≠ __base__ 前缀）
    [diagEntry('__base__ ' + WS, 'conversation/sess_other')], // 同 key、异 topic
    [],                                                  // registry 空
  ]) {
    const ctx = makeCtx({ sessions });
    assertUnavail(ctx.zuEcCollect(mkScope(), SID, OPTS), 'unavailable', 'owner_ambiguous', ctx);
    assert.equal(ctx.__calls.get, 0);
  }
});

test('A04 归属 2 个（重复登记）→ owner_ambiguous，零 store 读取', () => {
  const key = expectedKeyFor(mkScope());
  const ctx = makeCtx({ sessions: [diagEntry(key), diagEntry(key)] });
  assertUnavail(ctx.zuEcCollect(mkScope(), SID, OPTS), 'unavailable', 'owner_ambiguous', ctx);
  assert.equal(ctx.__calls.get, 0);
});

test('A04 diagnostics 抛错 → store_missing（异常文本不进返回值），零 store 读取', () => {
  const ctx = makeCtx({ diagThrows: true });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assertUnavail(r, 'unavailable', 'store_missing', ctx);
  assert.ok(!JSON.stringify(r).includes('SYNTH_DIAG_DOWN'));
  assert.equal(ctx.__calls.get, 0);
});

test('A04 getExisting 抛 TypeError → store_missing；返回 null → store_missing', () => {
  const key = expectedKeyFor(mkScope());
  const c1 = makeCtx({ sessions: [diagEntry(key)], getThrows: true });
  assertUnavail(c1.zuEcCollect(mkScope(), SID, OPTS), 'unavailable', 'store_missing', c1);
  assert.equal(c1.__calls.get, 1);

  const c2 = makeCtx({ sessions: [diagEntry(key)] });   // 默认 store 为 null
  assertUnavail(c2.zuEcCollect(mkScope(), SID, OPTS), 'unavailable', 'store_missing', c2);
  assert.equal(c2.__calls.get, 1);
});

test('A04 getState 返回 null / sessionId 不符 → session_mismatch，finally off 恰 1 次', () => {
  const key = expectedKeyFor(mkScope());
  const nullStore = mkStore({ state: null });
  const c1 = makeCtx({ sessions: [diagEntry(key)], store: nullStore });
  const r1 = c1.zuEcCollect(mkScope(), SID, OPTS);
  assertUnavail(r1, 'unavailable', 'session_mismatch', c1, nullStore);
  assert.equal(nullStore.getStateCalls, 1);
  assert.equal(nullStore.offCalls, 1);
  assert.equal(r1.proof.readCount, 1);

  const otherStore = mkStore({ snapshot: mkSnapshot('sess_synth_b') });
  const c2 = makeCtx({ sessions: [diagEntry(key)], store: otherStore });
  const r2 = c2.zuEcCollect(mkScope(), SID, OPTS);
  assertUnavail(r2, 'unavailable', 'session_mismatch', c2, otherStore);
  assert.equal(otherStore.offCalls, 1);
  assert.equal(r2.proof.readCount, 1);
});

test('A04 getState 抛错 → read_failed（吞异常文本），finally off 仍恰 1 次', () => {
  const key = expectedKeyFor(mkScope());
  const store = mkStore({ getStateThrows: true });
  const ctx = makeCtx({ sessions: [diagEntry(key)], store });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assertUnavail(r, 'unavailable', 'read_failed', ctx, store);
  assert.ok(!JSON.stringify(r).includes('SYNTH_GETSTATE_DOWN'));
  assert.equal(store.getStateCalls, 1);
  assert.equal(store.offCalls, 1);
  assert.equal(r.proof.readCount, 1);
});

test('成功路径：getState 恰 1 次、off 恰 1 次、build 收到的就是 store snapshot、proof 正确', () => {
  const key = expectedKeyFor(mkScope());
  const snap = mkSnapshot(SID, { seq: 4321, logEpoch: 'epoch-synth-9' });
  const store = mkStore({ snapshot: snap });
  const ctx = makeCtx({ sessions: [diagEntry(key)], store });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assert.equal(ctx.__calls.diag, 1);
  assert.equal(ctx.__calls.get, 1);
  assert.equal(ctx.__buildCalls.length, 1);
  assert.strictEqual(ctx.__buildCalls[0].snap, snap);       // 同一对象，无二次拷贝
  // 预算参数原样透传，另注入 zuEcBuild 必填的 sid（入参 sid 即会话身份：调用方不自报；A09 整链审查 B-01）
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.__buildCalls[0].opts)), Object.assign({}, OPTS, { sid: SID }));   // 跨 realm：按 JSON 序列化比较
  assert.deepEqual(OPTS, { requestedTurns: 3, maxChars: 12000, capacityTokens: 8192, fixedTokens: 100, draftText: 'SYNTH_DRAFT' });   // 入参对象未被就地改写
  assert.equal(store.getStateCalls, 1);
  assert.equal(store.offCalls, 1);
  assert.equal(r.state, 'used');                             // 桩结果原样带回
  assert.equal(r.messages.length, 2);                        // vm realm 对象逐字段断言
  assert.equal(r.messages[0].role, 'user');
  assert.equal(r.messages[0].content, 'SYNTH_U');
  assert.equal(r.messages[1].role, 'assistant');
  assert.equal(r.messages[1].content, 'SYNTH_A');
  assert.deepEqual(Object.assign({}, r.proof),
    { seq: 4321, logEpoch: 'epoch-synth-9', rowCount: 3, hasOlderRows: false, readCount: 1 });
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.proof));
  assert.deepEqual(Object.keys(r).sort(),
    ['actualTurns', 'contextBytes', 'contextChars', 'messages', 'proof',
      'requestedTurns', 'scannedRows', 'state', 'truncated']);
});

test('getExisting 请求形状：identity 空只传 workspacePath；identity 非空带 workspaceIdentity', () => {
  const ident = mkScope({ identity: 'wsa-ident' });
  const c1 = makeCtx({ sessions: [diagEntry('__base__ wsa-ident')], store: mkStore({}) });
  c1.zuEcCollect(ident, SID, OPTS);
  assert.deepEqual(Object.assign({}, c1.__getReqs[0]), { sessionId: SID, workspacePath: WS, workspaceIdentity: 'wsa-ident' });

  const c2 = makeCtx({ sessions: [diagEntry('__base__ ' + WS)], store: mkStore({}) });
  c2.zuEcCollect(mkScope(), SID, OPTS);
  assert.deepEqual(Object.assign({}, c2.__getReqs[0]), { sessionId: SID, workspacePath: WS });
  assert.equal('workspaceIdentity' in c2.__getReqs[0], false);
});

test('A06 同 SID 多登记：只有与 expectedKey 精确唯一匹配才读（异 key 并存仍成功）', () => {
  const sessions = [
    diagEntry('__base__ /synth/ws-b', 'conversation/' + SID),   // 同 sid 的另一 workspace
    diagEntry('remote-1 /synth/ws-a', 'conversation/' + SID),   // 同 sid 的远端登记
    diagEntry('__base__ ' + WS),                                 // 本 pane 精确匹配（恰 1 个）
    diagEntry('__base__ ' + WS, 'conversation/sess_synth_z'),    // 同 key 异 topic
  ];
  const store = mkStore({});
  const ctx = makeCtx({ sessions, store });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assert.equal(r.state, 'used');
  assert.equal(ctx.__calls.get, 1);
  assert.equal(store.getStateCalls, 1);
});

test('proof.hasOlderRows：窗口顶 ≠ firstRowId 为真，行数取窗口长度', () => {
  const snap = mkSnapshot(SID, {
    firstRowId: 20, totalCount: 47,
    window: [
      { rowId: 40, turnId: 't9', kind: 'turnHeader', origin: 'userInput', state: 'completedSuccess' },
      { rowId: 41, turnId: 't9', kind: 'userInput', origin: 'realUser', text: 'SYNTH_U9' },
      { rowId: 42, turnId: 't9', kind: 'assistantText', state: 'complete', text: 'SYNTH_A9' },
    ],
  });
  const key = expectedKeyFor(mkScope());
  const ctx = makeCtx({ sessions: [diagEntry(key)], store: mkStore({ snapshot: snap }) });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assert.equal(r.proof.hasOlderRows, true);
  assert.equal(r.proof.rowCount, 3);
});

test('A15：无 handleSnapshot 缓存、editPresentation 带读守卫也能工作（均未被触碰）', () => {
  const key = expectedKeyFor(mkScope());
  const store = mkStore({ guardEditPresentation: true });
  const ctx = makeCtx({ sessions: [diagEntry(key)], store });
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assert.equal(r.state, 'used');                             // 守卫 getter 未触发即未读 editPresentation
  assert.equal(ctx.__calls.acquire, 0);
  assert.equal(ctx.window.__handleSnapshot, undefined);
  assert.equal(ctx.__handleSnapshot, undefined);
});

test('finally 语义：zuEcBuild 抛错时 off 仍恰 1 次，结果 read_failed 且 messages 空', () => {
  const key = expectedKeyFor(mkScope());
  const store = mkStore({});
  const ctx = makeCtx({ sessions: [diagEntry(key)], store });
  ctx.__buildImpl = function () { throw new Error('SYNTH_BUILD_DOWN'); };
  const r = ctx.zuEcCollect(mkScope(), SID, OPTS);
  assertUnavail(r, 'unavailable', 'read_failed', ctx, store);
  assert.ok(!JSON.stringify(r).includes('SYNTH_BUILD_DOWN'));
  assert.equal(store.offCalls, 1);
  assert.equal(store.getStateCalls, 1);
});
