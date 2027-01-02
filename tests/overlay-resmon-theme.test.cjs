'use strict';
/* v852 资源中心「主题」页签的数据面（05-resmon-theme 分片）：按需采样（进页签才发；无主题域／原生主题／会话已失败／
 * 代际过期零请求；搭 Tooltip 心跳节拍，单飞）、派生量（帧率按包内帧计数在相邻两拍间差分、场景耗时滑动平均、积雪上传速率；
 * 没有新帧＝派生量归未知「—」（Theme 2.1：只有帧计数前进的拍才算派生），换实例／计数回绕／时钟不动同归未知）、失败退避与样本保留、超时看门狗与迟到回执、离开页签即停、
 * 视图模型分态。分片单独装进 vm：依赖（主题域客户端／会话／Tooltip 刷新／代际判定）全桩，时钟与定时器可控。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-resmon-theme.js');
const INST = 'a'.repeat(32), INST2 = 'b'.repeat(32), T0 = 50000;   /* 隔离世界 performance.now()：与主世界同钟、独立于本夹具的 Date.now */
const snapOf = (activeThemeId = 'snowtale') => ({ schemaVersion: 3, revision: 3,
  activeThemeIds: activeThemeId === 'builtin.native' ? [] : [activeThemeId],
  locks: activeThemeId === 'builtin.native' ? {} : { [activeThemeId]: { themeId: activeThemeId, version: '1.3.2', digest: 'd-' + activeThemeId } },
  previousLocks: {},
  runtime: { quality: 'adaptive' }, settings: { snowtale: {} } });
/* 回执 diag 的形状＝domain-theme.cjs theme-diag 的白名单收敛结果（tests/theme-domain.test.cjs 锁主进程侧） */
const sample = (over = {}, scene = null, theme = null) => Object.assign({ t: T0, instance: INST,
  theme: Object.assign({ instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: 'running', scene: 'ready', sceneReason: null,
    appearance: 'dark', dropped: 0, generation: 7 }, theme || {}),
  scene: Object.assign({ frames: 600, costMs: 0.4, qualityTier: 0, qualityReason: 'policy_adaptive', backend: 'pixi-webgl2', flakePath: 'instanced',
    visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160 }, scene || {}), last: null }, over);
/* 回执桩两代形状（Theme 2.1，IF §3.2）：ok()＝批量（新主进程主线，diags 按实例键一行）；
 * okLegacy()＝旧单入口（result.diag）——「钩子被试用顶替」场景本质是旧主进程语义，保留走 acceptOne。 */
const ok = (diag) => ({ ok: true, t: typeof diag.t === 'number' ? diag.t : T0, diags: { [diag.instance || INST]: diag } });
const okLegacy = (diag) => ({ ok: true, diag });

/* A02-r2（A10 F3）最终行为：白名单只收 themeId 齐全的实例——主进程 theme-diag 批量请求条目是
 * { instance, themeId } 精确键集，缺 themeId 会被整单 invalid_request。会话桩一律带 themeId。 */
function load({ doc = snapOf(), sess = { state: 'ready', instances: [{ id: INST, mode: 'live', themeId: 'snowtale' }] }, client = true, stale = false, hidden = false } = {}) {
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
  return { ctx, sent, notes, timers, last,
    /* 推进一拍：时钟走 step 毫秒后心跳调用一次（单飞：在途时不会再发） */
    beat: (step = 1000) => { now += step; ctx.zuRcThemeTick(); },
    /* 走完「发请求 → 回执」一拍 */
    round: (result, step = 1000) => { const n = sent.length; now += step; ctx.zuRcThemeTick(); assert.equal(sent.length, n + 1, '这一拍应恰发一次'); last().done(result); },
    runTimer: (ms) => { for (const [id, t] of [...timers]) if (t.ms === ms) { timers.delete(id); t.fn(); } } };
}

test('无主题域：进页签也不发请求，视图 unavailable；有域但配置未落地 → loading', () => {
  const h = load({ client: false });
  h.ctx.zuRcThemeEnter();
  h.beat(); h.beat();
  assert.equal(h.sent.length, 0);
  assert.equal(h.timers.size, 0, "没有在途请求就不该留看门狗");
  assert.equal(h.ctx.zuRcThemeView().kind, 'unavailable');
  const g = load({ doc: null });
  g.ctx.zuRcThemeEnter();
  g.beat();
  assert.equal(g.sent.length, 0, '配置没落地：不知道有没有主题，不发');
  assert.equal(g.ctx.zuRcThemeView().kind, 'loading');
});

test('原生主题与已失败的会话：零请求（原生用户全程零读取）；视图分别 native / failed', () => {
  const n = load({ doc: snapOf('builtin.native'), sess: { state: 'idle', instances: [], lastFault: null } });
  n.ctx.zuRcThemeEnter();
  n.beat(); n.beat(5000);
  assert.equal(n.sent.length, 0);
  assert.equal(n.ctx.zuRcThemeView().kind, 'native');
  const f = load({ sess: { state: 'failed', instances: [], lastFault: { themeId: 'snowtale', code: 'mount_failed' } } });
  f.ctx.zuRcThemeEnter();
  f.beat(); f.beat(5000);
  assert.equal(f.sent.length, 0, '包已不在跑：隔离世界里没东西可读');
  const v = f.ctx.zuRcThemeView();
  assert.equal(v.kind, 'failed');
  assert.equal(v.sess.lastFault.code, 'mount_failed');
  assert.equal(f.ctx.zuRcThemeView().kind, 'failed');
});

test('采样搭心跳节拍：进页签立即发第一拍；在途不叠发；回执后 1 秒内再拍不重发；代际过期停采', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 1, '进页签即发');
  assert.equal(h.sent[0].action, 'theme-diag');
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent[0].payload)),
    { instances: [{ instance: INST, themeId: 'snowtale' }] }, '请求带活跃实例白名单，条目恒 { instance, themeId } 两键（A10 F3：主进程精确键集，缺 themeId 的实例不进白名单）');
  assert.equal(h.timers.size, 1, '在途请求挂一个 8 秒看门狗');
  h.beat(200); h.beat(300);
  assert.equal(h.sent.length, 1, '单飞：上一拍还没回来不叠发');
  h.last().done(ok(sample()));
  assert.equal(h.timers.size, 0, '回执到达即清看门狗');
  assert.deepEqual(h.notes, [1], '样本落地通知 Tooltip 刷新一次');
  h.beat(400);
  assert.equal(h.sent.length, 1, '节拍门：距上一拍发出不足 1 秒不发（节拍按发出时刻算，不按回执时刻）');
  h.beat(100);
  assert.equal(h.sent.length, 2, '满 1 秒发下一拍');
  assert.equal(h.ctx.zuRcThemeView().kind, 'ok');
  assert.equal(h.ctx.zuRcThemeView().live, INST, '实载实例 id 交给渲染端（试用实例会顶掉钩子）');
  h.last().done(ok(sample()));
  /* 代际过期（热重载中）：不再采样 */
  const s = load({ stale: true });
  s.ctx.zuRcThemeEnter();
  s.beat();
  assert.equal(s.sent.length, 0, '过期代际不发请求');
});

test('themeId 缺席的实例不进白名单（A10 F3：主进程 {instance,themeId} 精确键集，单键条目会整单 invalid_request）', () => {
  const h = load({ sess: { state: 'ready', instances: [{ id: INST, mode: 'live' }, { id: INST2, mode: 'trial' }] } });
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.last().payload)), { instances: [] },
    '两个实例都缺 themeId：谁也不进白名单（发空名单，绝不发单键条目）');
  const h2 = load({ sess: { state: 'ready', instances: [{ id: INST, mode: 'live' }, { id: INST2, mode: 'trial', themeId: 'snowtale' }] } });
  h2.ctx.zuRcThemeEnter();
  assert.deepEqual(JSON.parse(JSON.stringify(h2.last().payload)),
    { instances: [{ instance: INST2, themeId: 'snowtale' }] }, '只有 themeId 齐全的实例进名单');
});

test('帧率／场景耗时／上传速率按相邻两拍差分派生；首拍只有原始样本（派生量未知）', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok');
  assert.equal(v.s.fps, null, '首拍没有上一拍可比');
  assert.equal(v.s.cost, null);
  /* 隔离世界时钟走 1 秒、帧计数 +60、上传 +1 次 / +102400 字节；耗时从第一个「有新帧」的拍起算 */
  h.round(ok(sample({ t: T0 + 1000 }, { frames: 660, costMs: 0.6, pileUploads: 13, pileUploadBytes: 450560 })));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, 60);
  assert.equal(v.s.cost, 0.6, '首帧基线取当拍抽样');
  assert.equal(v.s.upRate, 1);
  assert.equal(v.s.upBytes, 102400);
  assert.equal(v.s.fails, 0);
  assert.equal(v.s.err, null);
  h.round(ok(sample({ t: T0 + 1500 }, { frames: 690, costMs: 0.2 })));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, 60);
  assert.ok(Math.abs(v.s.cost - 0.46) < 1e-9, '耗时滑动平均：0.6 + (0.2 − 0.6) × 0.35');
  /* 帧率封顶 240（时钟抖动 / 计数异常不画出离谱值） */
  h.round(ok(sample({ t: T0 + 2000 }, { frames: 900 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 240, '0.5 秒 +210 帧＝420fps → 封顶 240');
});

test('两拍贴得太近（定时器被节流后连发）：差分是假象——只留原始样本，派生量沿用上一拍', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  h.round(ok(sample({ t: T0 + 1000 }, { frames: 660, costMs: 0.6, pileUploads: 13, pileUploadBytes: 450560 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60);
  /* 7 毫秒后又来一拍、帧计数没来得及动：不能判成「已暂停」、耗时也不该被清 */
  h.round(ok(sample({ t: T0 + 1007 }, { frames: 660, costMs: 0.6 })));
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, 60, '帧率沿用上一拍');
  assert.equal(v.s.cost, 0.6, '耗时沿用上一拍');
  assert.equal(v.s.upRate, 1, '速率沿用上一拍');
  assert.equal(v.s.diag.t, T0 + 1007, '原始样本照常换成最新一拍（下一拍与它比）');
  /* 249 毫秒仍在门槛内；满 250 毫秒才重新做差 */
  h.round(ok(sample({ t: T0 + 1256 }, { frames: 672 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60);
  h.round(ok(sample({ t: T0 + 1506 }, { frames: 684 })));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, 48, '250 毫秒 +12 帧＝48fps：与最新一拍（1506）比');
  assert.equal(v.s.upRate, 0);
});

test('没有新帧＝派生量归未知「—」（帧率不再报 0）；换实例／帧计数回绕／时钟不动 → 同归未知', () => {
  const h = load({ sess: { state: 'ready', instances: [{ id: INST, mode: 'live', themeId: 'snowtale' }, { id: INST2, mode: 'trial', themeId: 'snowtale' }] } });
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  h.round(ok(sample({ t: T0 + 1000 }, { frames: 660, costMs: 0.4 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60);
  assert.equal(h.ctx.zuRcThemeView().s.cost, 0.4);
  assert.equal(h.ctx.zuRcThemeView().rows[0].paused, false, '帧计数前进＝不暂停（A02-r2：行上 paused 标志）');
  /* 两拍之间一帧没画（被盖住 / 窗口隐藏）：派生量一律归未知「—」（Theme 2.1 IF §3.3：只有帧计数前进的拍才算派生） */
  h.round(ok(sample({ t: T0 + 2000 }, { frames: 660, costMs: 0.4 })));
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, null, '没有新帧：帧率归未知（不再报 0）');
  assert.equal(v.s.cost, null);
  assert.equal(v.s.upRate, null, '没有新帧：速率归未知');
  assert.equal(v.rows[0].paused, true, '没有新帧＝paused 置位，页签据此显示「已暂停」（A02-r2）');
  /* 钩子换到了别的实例（试用顶替）：不能跨实例做差——哪怕新实例的帧计数更大、时间也在走
   * （旧主进程单入口回执：样本按 diag.instance 归行，行内只与自己比） */
  h.round(okLegacy(sample({ t: T0 + 3000, instance: INST2 }, { frames: 900 })));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.fps, null, '跨实例：帧计数不可比');
  assert.equal(v.s.upBytes, null);
  assert.equal(v.s.cost, null, '跨实例：耗时基线也重置');
  assert.equal(v.s.diag.instance, INST2, '原始样本照常落地（渲染端据此标「试用实例」）');
  h.round(okLegacy(sample({ t: T0 + 4000, instance: INST2 }, { frames: 960 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60, '同一实例的相邻两拍才做差');
  /* 帧计数回绕（重挂）与时钟不动：都按未知 */
  h.round(okLegacy(sample({ t: T0 + 4000, instance: INST2 }, { frames: 990 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, null, '时钟不动：间隔为 0 不做除');
  h.round(okLegacy(sample({ t: T0 + 5000, instance: INST2 }, { frames: 12 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, null, '帧计数回绕：按未知');
});

test('单飞：上一拍在途超过一个节拍也不叠发（主进程慢时不堆请求），回执后下一拍才发', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  h.beat(1500); h.beat(3000);
  assert.equal(h.sent.length, 1, '在途 4.5 秒：节拍门早已放过，仍不叠发');
  assert.equal(h.timers.size, 1, '只有一个在途请求的看门狗');
  h.last().done(ok(sample()));
  h.beat();
  assert.equal(h.sent.length, 2, '回执之后下一拍照常发');
});

test('失败：第一次失败 1 秒后重试、连续两次后退到 5 秒节拍；失败不清上一样本，err 记原因，恢复后清零', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  h.last().done({ ok: false, error: 'invalid_request' });
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'error', '一次都没读到：错误态');
  assert.equal(v.s.err, 'invalid_request');
  assert.equal(v.s.fails, 1);
  h.beat(400);
  assert.equal(h.sent.length, 1);
  h.beat(600);
  assert.equal(h.sent.length, 2, '第一次失败后仍按 1 秒节拍重试');
  h.last().done({ ok: false, error: 'invalid_request' });
  assert.equal(h.ctx.zuRcThemeView().s.fails, 2);
  h.beat(1000); h.beat(1000); h.beat(1000);
  assert.equal(h.sent.length, 2, '连续失败两次：5 秒内不重发（主进程没热换到认 theme-diag 的那代时不每秒空打）');
  h.beat(2000);
  assert.equal(h.sent.length, 3, '满 5 秒重试');
  h.last().done(ok(sample()));
  h.round({ ok: false, error: 'timeout' }, 1000);
  v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok', '失败不清上一样本：页签继续显示它');
  assert.equal(v.s.err, 'timeout');
  assert.equal(v.s.diag.scene.frames, 600);
  assert.equal(v.s.fps, null, '失败拍不做差分');
  h.round(ok(sample({ t: T0 + 1000 }, { frames: 660 })));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.s.err, null, '恢复后清错误');
  assert.equal(v.s.fails, 0);
  assert.equal(v.s.fps, 60, '恢复拍与失败前的上一样本做差');
});

test('超时看门狗：8 秒无回执按 timeout 计失败，之后才到的回执丢弃；回执正常到达则看门狗清掉', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  const late = h.last().done, before = h.notes.length;
  h.runTimer(8000);
  assert.equal(h.timers.size, 0);
  assert.equal(h.ctx.zuRcThemeView().s.err, 'timeout');
  assert.equal(h.notes.length, before + 1, '超时也要通知刷新（页签不能一直停在读取中）');
  late(ok(sample()));
  assert.equal(h.ctx.zuRcThemeView().kind, 'error', '迟到回执不落地');
  assert.equal(h.notes.length, before + 1);
  h.beat();
  assert.equal(h.sent.length, 2, '超时后在途已清，下一拍照常重发');
  const n = h.sent.length;
  h.last().done(ok(sample()));
  h.runTimer(8000);
  assert.equal(h.ctx.zuRcThemeView().s.err, null, '已清掉的看门狗不会再触发');
  assert.equal(h.timers.size, 0);
  assert.equal(h.sent.length, n);
});

test('离开页签：看门狗清掉、在途回执按身份丢弃且不通知；重进页签从头采样', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  const late = h.last().done;
  h.ctx.zuRcThemeLeave();
  assert.equal(h.timers.size, 0, '看门狗随页签离开清掉');
  late(ok(sample()));
  assert.deepEqual(h.notes, [], '离开后的回执不再触发刷新');
  h.beat();
  assert.equal(h.sent.length, 1, '离开后心跳再拍也不发');
  assert.equal(h.ctx.zuRcThemeView().kind, 'loading', '没有采样会话：按读取中画（页签已不在前台，本就不会渲染）');
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 2, '重进页签立即发');
  h.last().done(ok(sample()));
  assert.equal(h.ctx.zuRcThemeView().kind, 'ok');
  assert.equal(h.ctx.zuRcThemeView().s.fps, null, '重进页签派生量从头算，不沿用离开前的样本');
});

test('request 同步抛错：按 unavailable 计失败且不留看门狗；request 不回调（把对象当回执返回）则请求留在途等看门狗', () => {
  const h = load();
  h.ctx.zuThemeClient.request = () => { throw new Error('bridge gone'); };
  h.ctx.zuRcThemeEnter();
  assert.equal(h.timers.size, 0, '同步抛错后看门狗已清');
  assert.equal(h.ctx.zuRcThemeView().kind, 'error');
  assert.equal(h.ctx.zuRcThemeView().s.err, 'unavailable');
  assert.deepEqual(h.notes, [1], '同步失败也通知刷新');
  h.ctx.zuThemeClient.request = () => ({ ok: false, error: 'unavailable' });   /* 不经 done 回调：等价于回执永不到 */
  h.beat();
  assert.equal(h.timers.size, 1, '请求在途：看门狗挂着');
  h.runTimer(8000);
  assert.equal(h.ctx.zuRcThemeView().s.err, 'timeout', '等不到回执由看门狗收场');
});

test('视图模型分态：配置说有主题但隔离世界里没有包钩子 → idle；包没提供场景统计只有资源计数 → 仍是 ok', () => {
  const h = load();
  h.ctx.zuRcThemeEnter();
  h.last().done(ok({ t: T0, instance: null, theme: null, scene: null, last: null }));
  let v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'idle');
  assert.deepEqual([...v.snap.activeThemeIds], ['snowtale']);
  h.round(ok({ t: T0 + 1000, instance: INST, theme: { instances: 1, tickers: 0, listeners: 2, textures: 0, canvases: 1, audioContexts: 0, phase: 'running', scene: 'hockey', sceneReason: 'idle', appearance: 'dark', dropped: 0, generation: 7 }, scene: null, last: null }));
  v = h.ctx.zuRcThemeView();
  assert.equal(v.kind, 'ok', 'frostrink 这类不带 __raxSceneStats 的包：只有资源计数也照常显示');
  assert.equal(v.s.diag.scene, null);
  assert.equal(v.s.fps, null);
  assert.equal(v.live, INST);
});

test('源码契约：不带周期定时器、不翻调试开关、请求只经主题域客户端', () => {
  assert.equal(/setInterval\s*\(/.test(SRC), false, '采样搭 Tooltip 心跳，不新增 interval');
  assert.equal(/__raxSnowDebug\s*=[^=]/.test(SRC), false, '纯读：不写主题包的调试开关');
  assert.equal(/pluginRequest\s*\(/.test(SRC), false, 'theme-diag 走 zuThemeClient.request（能力门与回执看门狗在客户端里）');
  /* A02-r2（A10 F7）：会话状态不可用时回退旧形状 {} 单入口请求，否则带活跃实例白名单（Theme 2.1 IF §3.2／§3.3） */
  assert.ok(/zuThemeClient\.request\("theme-diag", legacyReq \? \{\} : \{ instances: wl\.map\(function \(w\) \{ return \{ instance: w\.instance, themeId: w\.themeId \}; \}\)/.test(SRC), '请求形状：legacy ? {} : { instances: [{ instance, themeId }] }');
});

test('实载实例按 mode 找、不按顺序：试用实例排在前面时 live 仍是实载那一个（渲染端据它标「试用实例」并读它的画布）', () => {
  const TRIAL = 'c'.repeat(32);
  const h = load({ sess: { state: 'ready', instances: [{ id: TRIAL, mode: 'trial', themeId: 'snowtale' }, { id: INST, mode: 'live', themeId: 'snowtale' }], lastFault: null } });
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  assert.equal(h.ctx.zuRcThemeView().live, INST, '不取 instances[0]，取 mode === "live" 的那个');
  const none = load({ sess: { state: 'ready', instances: [{ id: TRIAL, mode: 'trial', themeId: 'snowtale' }], lastFault: null } });
  none.ctx.zuRcThemeEnter();
  none.last().done(ok(sample({ instance: TRIAL })));
  assert.equal(none.ctx.zuRcThemeView().live, null, '没有实载实例就是 null（渲染端不读画布）');
});

test('切换主题拒绝旧回执，长间隔后重新建立差分基线', () => {
  const doc = snapOf();
  const sess = { state: 'ready', instances: [{ id: INST, mode: 'live', themeId: 'snowtale' }] };
  const h = load({ doc, sess });
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  h.beat();
  doc.activeThemeIds = ['frostrink']; doc.locks = { frostrink: { themeId: 'frostrink', version: '1.3.2', digest: 'd-frostrink' } };
  sess.instances = [{ id: INST2, mode: 'live', themeId: 'frostrink' }];
  h.last().done(ok(sample({ t: T0 + 1000 }, { frames: 660 })));
  assert.equal(h.ctx.zuRcThemeView().kind, 'loading');
  h.round(ok(sample({ t: T0 + 2000, instance: INST2 }, { frames: 120 })));
  h.round(ok(sample({ t: T0 + 62000, instance: INST2 }, { frames: 180 })), 60000);
  assert.equal(h.ctx.zuRcThemeView().s.fps, null);
  assert.equal(h.ctx.zuRcThemeView().s.cost, null);
  h.round(ok(sample({ t: T0 + 63000, instance: INST2 }, { frames: 240 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60);
});

test('短暂隐藏也作废在途回执与差分基线，离开页签移除监听', () => {
  const h = load();
  let hidden = false;
  const events = new Map();
  h.ctx.zuRcTipDocHidden = () => hidden;
  h.ctx.document = {
    addEventListener: (type, fn) => events.set(type, fn),
    removeEventListener: (type, fn) => { if (events.get(type) === fn) events.delete(type); },
  };
  h.ctx.zuRcThemeEnter();
  h.last().done(ok(sample()));
  h.beat();
  const old = h.last();
  hidden = true;
  events.get('visibilitychange')();
  hidden = false;
  h.beat();
  old.done(ok(sample({ t: T0 + 1000 }, { frames: 660 })));
  assert.equal(h.ctx.zuRcThemeView().kind, 'loading');
  h.last().done(ok(sample({ t: T0 + 2000 }, { frames: 700 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, null);
  h.round(ok(sample({ t: T0 + 3000 }, { frames: 760 })));
  assert.equal(h.ctx.zuRcThemeView().s.fps, 60);
  h.ctx.zuRcThemeLeave();
  assert.equal(events.size, 0);
});

test('文档隐藏时经 API 进页签也不发首拍（规则 21）：可见后由心跳续上', () => {
  let hidden = true;
  const h = load();
  h.ctx.zuRcTipDocHidden = () => hidden;
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 0, '隐藏期进页签：首拍不发');
  assert.equal(h.timers.size, 0, '没有在途请求就不留看门狗');
  h.beat(5000);
  assert.equal(h.sent.length, 0, '隐藏期心跳拍也不发');
  hidden = false;
  h.beat(400);
  assert.equal(h.sent.length, 1, '切回可见：首拍立即发（隐藏期的拍不留节拍痕迹，不被节拍门再顺延一秒）');
});

/* ===== R2 W1-A05：隐藏硬停自持性（IF-R2.0 §5）——05-resmon-theme 不依赖兄弟分片的 zuRcTipDocHidden
 * 也必须读「本窗口文档」自门（多窗口语义：每个隐藏窗口各自停，恢复各自续采）。 ===== */

/* 自持夹具：不注入 zuRcTipDocHidden（兄弟分片缺席／旧代同窗），document 带 hidden／visibilityState；
 * setHidden 只翻文档状态（事件驱动的在途作废已由上方用例钉住，此处钉状态门本身）。 */
function loadStandalone({ hidden = false } = {}) {
  const h = load();
  const docListeners = new Map();
  h.ctx.document = {
    visibilityState: hidden ? 'hidden' : 'visible',
    hidden: hidden === true,
    addEventListener: (type, fn) => docListeners.set(type, fn),
    removeEventListener: (type, fn) => { if (docListeners.get(type) === fn) docListeners.delete(type); },
    emit: (type) => { const fn = docListeners.get(type); if (fn) fn({ type }); return !!fn; },
  };
  h.setHidden = (v) => { h.ctx.document.hidden = v === true; h.ctx.document.visibilityState = v ? 'hidden' : 'visible'; return h.ctx.document.emit('visibilitychange'); };
  return h;
}

test('自持隐藏门：兄弟分片助手缺席时 tick 读自身文档——隐藏零请求零看门狗；可见后下一拍续采', () => {
  const h = loadStandalone({ hidden: true });
  h.ctx.zuRcThemeEnter();
  assert.equal(h.sent.length, 0, '隐藏期进页签零请求（自持门，不依赖 zuRcTipDocHidden）');
  h.beat(5000);
  assert.equal(h.sent.length, 0, '隐藏期心跳拍零请求');
  assert.equal(h.timers.size, 0, '零在途即零看门狗');
  h.setHidden(false);
  h.beat(400);
  assert.equal(h.sent.length, 1, '恢复可见：下一拍立即续采');
  h.last().done(ok(sample()));
  assert.equal(h.ctx.zuRcThemeView().kind, 'ok');
  h.ctx.zuRcThemeLeave();
});

test('多窗口各自停：窗口 A 隐藏停采不影响窗口 B 可见采样（各读各的文档，恢复各自续采）', () => {
  const a = loadStandalone();
  const b = loadStandalone();
  a.ctx.zuRcThemeEnter(); b.ctx.zuRcThemeEnter();
  assert.equal(a.sent.length, 1, 'A 可见首拍照发');
  assert.equal(b.sent.length, 1, 'B 可见首拍照发');
  a.last().done(ok(sample()));   /* A 空闲（不在途），隐藏断言才有意义 */
  b.last().done(ok(sample()));
  a.setHidden(true);
  a.beat(5000);
  assert.equal(a.sent.length, 1, 'A 隐藏：停采');
  b.beat(2000);
  assert.equal(b.sent.length, 2, 'B 仍可见：照常采样（最后一个后台实例不承担他窗的周期同步）');
  b.last().done(ok(sample()));
  a.setHidden(false);
  a.beat(400);
  assert.equal(a.sent.length, 2, 'A 恢复：续采');
  a.ctx.zuRcThemeLeave(); b.ctx.zuRcThemeLeave();
});
