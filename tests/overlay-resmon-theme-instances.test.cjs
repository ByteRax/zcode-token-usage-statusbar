"use strict";
/* Theme Engine 2.1 W1（IF-v1 §3.3）：资源页签按实例采样。钉住：
 * - 每拍按活跃实例白名单（session.status().instances 里 mode ∈ live|trial，live 的 themeId 须在 activeSet 内）
 *   发 theme-diag { instances: [{ instance, themeId }, …] }，≤8 项；live 越出 activeSet 的实例不进白名单。
 * - 回执 diags 每实例一行：视图模型 zuRcThemeView() 旧字段（kind／snap／sess／s／live／instance）语义不变，
 *   新增 rows（每实例一行 { instance, themeId, mode, source, fps, cost, upRate, upBytes, err }）。
 * - 连续样本只在同实例同代求差；首样／缺样／计数回绕／暂停 → 该行派生量为 null（IF §3.3 一律「—」）；
 *   两拍贴得太近沿用旧规则（差分是假象，派生量沿用上一拍）。
 * - 旧单入口回执 { ok, diag } 兼容：样本按 diag.instance 归行，原始样本照常落地到 legacy 字段。
 * - 零请求门沿用：页签关（leave）、文档隐藏、原生主题、会话失败都不发。
 * 分片单独装进 vm：依赖全桩，时钟与定时器可控（夹具法与 tests/overlay-resmon-theme.test.cjs 相同）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-resmon-theme.js');
const S = '1'.repeat(32), F = '2'.repeat(32), O = '3'.repeat(32), X = '4'.repeat(32), S2 = '5'.repeat(32);
const T0 = 50000;

const docOf = (active) => ({ schemaVersion: 3, revision: 3,
  activeThemeIds: active === 'builtin.native' ? [] : active,
  locks: active === 'builtin.native' ? {} : Object.fromEntries(active.map((id) => [id, { themeId: id, version: '1.3.2', digest: 'd-' + id }])),
  previousLocks: {}, runtime: { quality: 'adaptive' }, settings: {} });

/* 回执 diags 行：扁平形状（IF §3.1 按实例行）；source 由主进程标注（instance|theme|legacy） */
const rowOf = (id, themeId, over = {}) => Object.assign({ instance: id, themeId, version: '1.5.17', mode: 'live', t: T0, source: 'instance',
  tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: 'running', scene: 'ready', sceneReason: null, dropped: 0,
  frames: 600, costMs: 0.4, pileUploads: 12, pileUploadBytes: 348160 }, over);
/* 旧单入口回执（旧主进程仍热换前的形状）：theme／scene 嵌套 */
const legacySample = (over = {}, scene = null) => Object.assign({ t: T0, instance: S,
  theme: { instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: 'running', scene: 'ready', sceneReason: null, appearance: 'dark', dropped: 0, generation: 7 },
  scene: Object.assign({ frames: 600, costMs: 0.4, qualityTier: 0, qualityReason: 'policy_adaptive', backend: 'pixi-webgl2', flakePath: 'instanced',
    visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160 }, scene || {}), last: null }, over);
const rowsOf = (v) => JSON.parse(JSON.stringify(v.rows));
const batch = (diags, errors) => Object.assign({ ok: true, t: T0, diags }, errors ? { errors } : {});
const sessOf = (instances) => ({ state: 'ready', instances, lastFault: null });

function load({ doc = docOf(['snowtale']), sess = sessOf([{ id: S, mode: 'live', themeId: 'snowtale' }]), client = true, stale = false, hidden = false } = {}) {
  let now = 1000000, tid = 0;
  const timers = new Map(), sent = [], notes = [];
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => { timers.set(++tid, { fn, ms }); return tid; },
    clearTimeout: (id) => { timers.delete(id); },
    stale: () => stale,
    zuRcTipRefresh: () => { notes.push(1); },
  });
  if (client) ctx.zuThemeClient = { snapshot: () => doc, request: (action, payload, done) => { sent.push({ action, payload, done }); return 'r' + sent.length; } };
  if (sess) ctx.zuThemeSession = { status: () => sess };
  vm.runInContext(SRC, ctx);
  const last = () => sent[sent.length - 1];
  return { ctx, sent, notes, timers, last, sess, doc,
    beat: (step = 1000) => { now += step; ctx.zuRcThemeTick(); },
    round: (result, step = 1000) => { const n = sent.length; now += step; ctx.zuRcThemeTick(); assert.equal(sent.length, n + 1, '这一拍应恰发一次'); last().done(result); },
    runTimer: (ms) => { for (const [id, t] of [...timers]) if (t.ms === ms) { timers.delete(id); t.fn(); } } };
}

const trioSess = () => sessOf([
  { id: S, mode: 'live', themeId: 'snowtale' },
  { id: F, mode: 'live', themeId: 'frostrink' },
  { id: O, mode: 'trial', themeId: 'obsidian' },
]);

test('白名单请求形状：mode ∈ live|trial 且 live 的 themeId 在 activeSet 内；payload 是 { instances: [...] }，≤8 项', () => {
  const h = load({ doc: docOf(['frostrink', 'snowtale']), sess: sessOf([
    { id: S, mode: 'live', themeId: 'snowtale' },
    { id: F, mode: 'live', themeId: 'frostrink' },
    { id: X, mode: 'live', themeId: 'obsidian' },   // live 但 themeId 不在 activeSet：排除
    { id: O, mode: 'trial', themeId: 'obsidian' },  // trial 始终准入
  ]) });
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 1, '进页签立即发第一拍');
  assert.equal(h.sent[0].action, 'theme-diag');
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent[0].payload)), { instances: [
    { instance: S, themeId: 'snowtale' },
    { instance: F, themeId: 'frostrink' },
    { instance: O, themeId: 'obsidian' },
  ] }, '白名单顺序跟随 instances，越出 activeSet 的 live 不在内');
  /* 10 个实例只取前 8 个（IF §3.2 条目上限） */
  const many = sessOf(Array.from({ length: 10 }, (_, i) => ({ id: (i + 1).toString().repeat(32), mode: 'live', themeId: 'snowtale' })));
  const m = load({ sess: many });
  m.ctx.zuRcThemeEnter();
  assert.equal(m.sent[0].payload.instances.length, 8);
});

test('三包各一行：batch 回执落 rows（视图旧字段语义不变，s.diag 取 live 行原始样本）', () => {
  const h = load({ doc: docOf(['frostrink', 'snowtale']), sess: trioSess() });
  h.ctx.zuRcThemeEnter();
  h.last().done(batch({
    [S]: rowOf(S, 'snowtale'),
    [F]: rowOf(F, 'frostrink', { scene: 'hockey', frames: 120, costMs: 1.2 }),
    [O]: rowOf(O, 'obsidian', { mode: 'trial' }),
  }));
  const v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok');
  assert.equal(v.live, S, '旧字段 live 仍是实载实例 id');
  assert.equal(v.s.diag.instance, S, '旧字段 s.diag 是 live 行的原始样本');
  assert.equal(v.instance && v.instance.id, S, '旧字段 instance 解析不变');
  assert.ok(Array.isArray(v.rows) && v.rows.length === 3, '三包各一行');
  assert.deepEqual(rowsOf(v).map((r) => [r.instance, r.themeId, r.mode, r.source]), [
    [S, 'snowtale', 'live', 'instance'],
    [F, 'frostrink', 'live', 'instance'],
    [O, 'obsidian', 'trial', 'instance'],
  ]);
  assert.deepEqual(rowsOf(v).map((r) => [r.fps, r.cost, r.upRate, r.upBytes, r.err]),
    [[null, null, null, null, null], [null, null, null, null, null], [null, null, null, null, null]], '首样：派生量全是未知');
});

test('同实例求差：连续两拍同实例才有派生量；另一实例首样仍是 null', () => {
  const h = load({ doc: docOf(['frostrink', 'snowtale']), sess: trioSess() });
  h.ctx.zuRcThemeEnter();
  h.last().done(batch({
    [S]: rowOf(S, 'snowtale'),
    [F]: rowOf(F, 'frostrink', { frames: 120 }),
    [O]: rowOf(O, 'obsidian', { mode: 'trial' }),
  }));
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 1000, frames: 660, costMs: 0.6, pileUploads: 13, pileUploadBytes: 450560 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 1000, frames: 180, costMs: 1.2, scene: 'hockey' }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 1000, mode: 'trial', frames: 660 }),
  }));
  const v = h.ctx.zuRcThemeView();
  const byId = Object.fromEntries(rowsOf(v).map((r) => [r.instance, r]));
  assert.equal(byId[S].fps, 60, '同实例同代：1 秒 +60 帧');
  assert.equal(byId[S].upRate, 1);
  assert.equal(byId[S].upBytes, 102400);
  assert.equal(byId[S].cost, 0.6, '耗时基线取第一个「有新帧」的当拍');
  assert.equal(byId[F].fps, 60, 'F 行独立求差');
  assert.equal(byId[O].fps, 60, 'trial 行同样按实例求差');
  /* 暂停（帧计数不动）→ 该行派生量归未知（IF §3.3 显示「—」）；别的行不受牵连 */
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 2000, frames: 660, costMs: 0.6 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 2000, frames: 240, scene: 'hockey' }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 2000, mode: 'trial', frames: 60 }),
  }));
  const v2 = h.ctx.zuRcThemeView();
  const byId2 = Object.fromEntries(rowsOf(v2).map((r) => [r.instance, r]));
  assert.equal(byId2[S].fps, null, '暂停：派生量按未知');
  assert.equal(byId2[S].upRate, null);
  assert.equal(byId2[S].cost, null, '没有新帧：上一次的耗时不代表现状');
  assert.equal(byId2[F].fps, 60, 'F 行照常派生');
  /* 计数回绕 → 该行归未知；下一拍重建基线后才恢复 */
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 3000, frames: 6 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 3000, frames: 300, scene: 'hockey' }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 3000, mode: 'trial', frames: 120 }),
  }));
  const v3 = h.ctx.zuRcThemeView();
  const byId3 = Object.fromEntries(rowsOf(v3).map((r) => [r.instance, r]));
  assert.equal(byId3[S].fps, null, '帧计数回绕：按未知');
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 4000, frames: 66 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 4000, frames: 360, scene: 'hockey' }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 4000, mode: 'trial', frames: 180 }),
  }));
  assert.equal(Object.fromEntries(rowsOf(h.ctx.zuRcThemeView()).map((r) => [r.instance, r]))[S].fps, 60, '回绕后的下一拍是基线，再下一拍才求差');
});

test('缺样／该实例读取失败：该行派生量归未知并挂 err，其它行不受影响；恢复后重建基线', () => {
  const h = load({ doc: docOf(['frostrink', 'snowtale']), sess: trioSess() });
  h.ctx.zuRcThemeEnter();
  h.last().done(batch({
    [S]: rowOf(S, 'snowtale'),
    [F]: rowOf(F, 'frostrink', { frames: 120 }),
    [O]: rowOf(O, 'obsidian', { mode: 'trial' }),
  }));
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 1000, frames: 660 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 1000, frames: 180 }),
  }, { [O]: 'unavailable' }));
  let v = h.ctx.zuRcThemeView();
  let byId = Object.fromEntries(rowsOf(v).map((r) => [r.instance, r]));
  assert.equal(byId[O].err, 'unavailable');
  assert.equal(byId[O].fps, null, '缺样行派生量归未知');
  assert.equal(byId[S].fps, 60, '别的行不受牵连');
  /* diags 里整个键缺席等价缺样 */
  h.round(batch({ [S]: rowOf(S, 'snowtale', { t: T0 + 2000, frames: 720 }) }, { [F]: 'invalid', [O]: 'unavailable' }));
  byId = Object.fromEntries(rowsOf(h.ctx.zuRcThemeView()).map((r) => [r.instance, r]));
  assert.equal(byId[F].err, 'invalid');
  assert.equal(byId[F].fps, null);
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 3000, frames: 780 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 3000, frames: 240 }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 3000, mode: 'trial' }),
  }));
  byId = Object.fromEntries(rowsOf(h.ctx.zuRcThemeView()).map((r) => [r.instance, r]));
  assert.equal(byId[F].err, null, '恢复后清错误');
  assert.equal(byId[F].fps, null, '缺样跨掉的两拍不跨差：恢复拍重建基线');
  h.round(batch({
    [S]: rowOf(S, 'snowtale', { t: T0 + 4000, frames: 840 }),
    [F]: rowOf(F, 'frostrink', { t: T0 + 4000, frames: 300 }),
    [O]: rowOf(O, 'obsidian', { t: T0 + 4000, mode: 'trial' }),
  }));
  assert.equal(Object.fromEntries(rowsOf(h.ctx.zuRcThemeView()).map((r) => [r.instance, r]))[F].fps, 60, '基线之后恢复派生');
});

test('换实例重置：同一主题换了新实例（旧行移除），新实例首样派生量未知', () => {
  const h = load({ doc: docOf(['snowtale']), sess: sessOf([{ id: S, mode: 'live', themeId: 'snowtale' }]) });
  h.ctx.zuRcThemeEnter();
  h.last().done(batch({ [S]: rowOf(S, 'snowtale') }));
  h.round(batch({ [S]: rowOf(S, 'snowtale', { t: T0 + 1000, frames: 660 }) }));
  assert.equal(Object.fromEntries(rowsOf(h.ctx.zuRcThemeView()).map((r) => [r.instance, r]))[S].fps, 60);
  /* 重载换代：instances 换成新实例 id */
  h.sess.instances = [{ id: S2, mode: 'live', themeId: 'snowtale' }];
  h.round(batch({ [S2]: rowOf(S2, 'snowtale', { t: T0 + 2000, frames: 900 }) }));
  const v = h.ctx.zuRcThemeView();
  assert.deepEqual(rowsOf(v).map((r) => r.instance), [S2], '旧行随白名单移除');
  assert.equal(rowsOf(v)[0].fps, null, '新实例首样：不跨实例做差');
  assert.equal(v.s.diag.instance, S2, 'legacy 字段跟到新实例');
  h.round(batch({ [S2]: rowOf(S2, 'snowtale', { t: T0 + 3000, frames: 960 }) }));
  assert.equal(rowsOf(h.ctx.zuRcThemeView())[0].fps, 60, '同实例下一拍恢复派生');
});

test('零请求门：离开页签／原生主题／会话失败都不发；白名单为空（会话还没挂实例）只随节拍空过', () => {
  const n = load({ doc: docOf('builtin.native'), sess: sessOf([]) });
  n.ctx.zuRcThemeEnter();
  n.beat(); n.beat(5000);
  assert.equal(n.sent.length, 0, '原生主题零请求');
  const f = load({ sess: { state: 'failed', instances: [], lastFault: { themeId: 'snowtale', code: 'mount_failed' } } });
  f.ctx.zuRcThemeEnter();
  f.beat(); f.beat(5000);
  assert.equal(f.sent.length, 0, '会话失败零请求');
  const e = load({ sess: sessOf([]) });
  e.ctx.zuRcThemeEnter();
  assert.equal(e.sent.length, 1, '配置有主题但实例未挂：白名单为空也照常走管道（回来没有行，视图停在读取中）');
  e.last().done(batch({}));
  assert.equal(e.ctx.zuRcThemeView().kind, 'loading');
  assert.deepEqual(rowsOf(e.ctx.zuRcThemeView()), []);
  const h = load();
  h.ctx.zuRcThemeEnter();
  const n0 = h.sent.length;
  h.ctx.zuRcThemeLeave();
  h.beat(); h.beat(5000);
  assert.equal(h.sent.length, n0, '离开页签：心跳再拍也不发');
});

test('旧单入口回执兼容：{ ok, diag } 按diag.instance 归行；无实例归属（单入口无钩子）落主行保住 idle 语义', () => {
  const h = load({ doc: docOf(['frostrink', 'snowtale']), sess: trioSess() });
  h.ctx.zuRcThemeEnter();
  h.last().done({ ok: true, diag: legacySample() });
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok');
  assert.deepEqual(rowsOf(v).map((r) => [r.instance, r.source]), [[S, 'legacy'], [F, null], [O, null]], '归到 S 行并标 legacy 来源；未采样行是 null 占位');
  h.round({ ok: true, diag: legacySample({ t: T0 + 1000, instance: F }, { frames: 660 }) });
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.diag.instance, F, '原始样本照常落地（旧语义：单入口最后激活者）');
  assert.equal(v.s.fps, null, '换实例不跨行做差');
  const idle = load({ sess: trioSess() });
  idle.ctx.zuRcThemeEnter();
  idle.last().done({ ok: true, diag: { t: T0, instance: null, theme: null, scene: null, last: null } });
  assert.equal(idle.ctx.zuRcThemeView().kind, 'idle', '单入口零资源快照（无 theme／scene）仍是 idle');
});

test('主进程代际守卫沿用：样本实例已不在白名单（越出 activeSet 的 live）不落地', () => {
  const doc = docOf(['snowtale']);
  const sess = sessOf([{ id: S, mode: 'live', themeId: 'snowtale' }]);
  const h = load({ doc, sess });
  h.ctx.zuRcThemeEnter();
  h.beat();   // 在途
  doc.activeThemeIds = ['frostrink']; doc.locks = { frostrink: { themeId: 'frostrink', version: '1.3.2', digest: 'd-frostrink' } };
  sess.instances = [{ id: F, mode: 'live', themeId: 'frostrink' }];
  h.last().done(batch({ [S]: rowOf(S, 'snowtale') }));
  assert.equal(h.ctx.zuRcThemeView().kind, 'loading', '代际已换：旧回执按身份丢弃');
  h.round(batch({ [F]: rowOf(F, 'frostrink') }));
  assert.deepEqual(rowsOf(h.ctx.zuRcThemeView()).map((r) => r.instance), [F]);
});

/* ── W2-A02-02（A10 复审 F3／F7 修复用例）── */

test('A10 F3：themeId 缺席的实例不进白名单——主进程 {instance,themeId} 精确键集，请求条目恒两键', () => {
  /* domain-theme diagInstancesReq 用 xk(it, ["instance","themeId"])+tidOk 精确校验：单键条目或缺 themeId
   * 会被整单 invalid_request——渲染端保证发出去的每个条目两键齐全（themeId 缺席的实例不进白名单）。 */
  const h = load({ sess: sessOf([
    { id: S, mode: 'live' },                        // themeId 缺席：不进白名单
    { id: F, mode: 'live', themeId: undefined },    // 显式 undefined 同上
    { id: O, mode: 'trial', themeId: 'obsidian' },  // themeId 齐全：照进
  ]) });
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 1);
  const payload = JSON.parse(JSON.stringify(h.sent[0].payload));
  assert.deepEqual(payload, { instances: [{ instance: O, themeId: 'obsidian' }] }, '只发 themeId 齐全的实例');
  for (const it of payload.instances) assert.deepEqual(Object.keys(it).sort(), ['instance', 'themeId'], '条目恰好两键，绝无单键条目');
});

test('A10 F7：会话状态不可用（zuThemeSession 缺席）回退旧形状 {} 请求，legacy 回执走单入口路径照常派生', () => {
  const h = load({ sess: null, doc: docOf(['snowtale']) });   // 不注入 zuThemeSession → status() 走到 null
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 1, '文档有活动主题：sess 不可用也照常采样');
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent[0].payload)), {}, '回退旧形状 {}（发白名单空的 instances:[] 会让页签退化 loading）');
  h.last().done({ ok: true, diag: legacySample() });
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok', '单入口样本落地，页签不再退化 loading');
  assert.equal(v.s.diag.instance, S);
  assert.deepEqual(rowsOf(v), [], '白名单空：rows 为空，单入口数据由 legacy 字段承载');
  assert.equal(v.s.fps, null, '首样派生量未知');
  h.round({ ok: true, diag: legacySample({ t: T0 + 1000 }, { frames: 660 }) });
  v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok');
  assert.equal(v.s.fps, 60, '同实例相邻两拍照常求差（临时行差分工作）');
  assert.equal(v.s.cost, 0.4, '耗时基线取第一个「有新帧」的当拍');
  /* 单入口零资源快照（无 theme／scene）：idle 语义保住 */
  const idle = load({ sess: null });
  idle.ctx.zuRcThemeEnter();
  idle.last().done({ ok: true, diag: { t: T0, instance: null, theme: null, scene: null, last: null } });
  assert.equal(idle.ctx.zuRcThemeView().kind, 'idle');
});
