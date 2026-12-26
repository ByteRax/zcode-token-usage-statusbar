'use strict';
/* RaxBox Performance 2.0 · P3 固定任务面板（trace）浏览器用例（p3/interface-freeze.md §4）。
 * 隔离无头 Chromium + 真实 overlay.js（夹具注入序同线上）；perf-trace 的域回执全部打桩
 * （域未激活不影响本用例：冻结 §4「用例全部打桩域回执」），实时链路是真实生产方——夹具伪造
 * 的会话 store 经 08 分片 bridgeTick 的真实 bind 路径登记，面板开/关走 08/11/01 的真实 pin
 * 接线（真点 HUD 的图钉一次），ZUsagePerfProjectionWire 的挂载/退订用前后差值断言。
 * 交互只在真实浏览器里验：真点入口、Esc 关闭还焦、外点关闭、滚动暂停跟随、reduced motion。
 * 隔离实例，绝不连用户正在运行的 ZCode 的 9229。无 Chromium 的机器显式跳过。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/pill-theme-fixture.cjs');
const delay = fx.delay;

const CELL = '#pane-a .zusage-root .zu-main > .it.zu-speed';
const PANEL = `(() => document.querySelector('body > .zu-trace-panel'))()`;
const PANEL_READ = `(() => {
  const p = document.querySelector('body > .zu-trace-panel');
  if (!p) return null;
  const r = p.getBoundingClientRect();
  const q = s => [...p.querySelectorAll(s)];
  return { w: Math.round(r.width), h: Math.round(r.height), inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
    state: (p.querySelector('[data-zu-trace-f=state]') || {}).textContent,
    follow: (p.querySelector('[data-zu-trace-f=follow]') || {}).textContent,
    followShown: !!p.querySelector('[data-zu-trace-f=follow]') && !p.querySelector('[data-zu-trace-f=follow]').hidden,
    segs: q('.zu-trace-seg > i').map(e => e.style.width),
    legend: q('.zu-trace-klegend > span').map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
    nums: (p.querySelector('.zu-trace-knums') || {}).textContent,
    path: (p.querySelector('.zu-trace-path') || {}).textContent,
    rows: q('.zu-trace-list > .zu-trace-row').map(e => ({ id: e.getAttribute('data-zu-tr-id'), pad: e.style.paddingLeft, sel: e.classList.contains('sel'),
      bar: e.querySelector('.zu-trace-bar') ? e.querySelector('.zu-trace-bar').style.left + '/' + e.querySelector('.zu-trace-bar').style.width : null })),
    hasLive: q('.zu-trace-lead strong').some(e => e.textContent === '实时活动'),
    notices: q('.zu-trace-notice').map(e => e.textContent.trim()),
    detail: q('.zu-trace-detail em').map(e => e.textContent),
    detailVals: q('.zu-trace-detail span').map(e => e.textContent),
    more: q('[data-zu-tr-act=more]').map(e => ({ text: e.textContent, disabled: e.disabled })),
    extBtn: (() => { const b = p.querySelector('[data-zu-tr-act=ext]'); return b ? { disabled: b.disabled, title: b.title, text: b.textContent } : null; })(),
    scrollEl: !!p.querySelector('[data-zu-trace-f=scroll]'),
    motion: (() => { const b = p.querySelector('.zu-trace-btn'); const cs = b ? getComputedStyle(b) : null; return cs ? { dur: cs.transitionDuration, name: cs.animationName } : null; })() };
})()`;
const TRACE_REQ = `(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-trace'); const r = q[q.length - 1]; return r ? { requestId: r.requestId, sessionId: r.sessionId, query: r.query } : null; })()`;
const push = (seq, rows) => b.evaluate(`(() => { const P = window.__liveProbe; P.perfStore.state = { snapshot: P.snap(${seq}, [${rows.join(', ')}]) }; ` +
  `for (const fn of [...P.perfSubs]) fn(); return true; })()`);

let b;   // 用例内启动，after 里由夹具收尾

const H = s => `P.header(${JSON.stringify(s)})`;
const T = x => `P.text(${JSON.stringify(x)})`;
const TOOL = (s, extra) => `P.tool(${JSON.stringify(s)}, ${extra || '{}'})`;

async function center(b2, sel) {
  return b2.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (b2, type, pt, extra) => b2.call('Input.dispatchMouseEvent', Object.assign({ type, x: Math.round(pt.x), y: Math.round(pt.y) }, extra || {}));
async function park(b2) { await mouse(b2, 'mouseMoved', { x: 2, y: 2 }); await delay(280); }
async function clickAt(b2, pt) {
  await mouse(b2, 'mousePressed', pt, { button: 'left', clickCount: 1 });
  await mouse(b2, 'mouseReleased', pt, { button: 'left', clickCount: 1 });
  await delay(220);
}
const KEY_CODE = { Escape: 27 };
async function pressEsc(b2) {
  await b2.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await b2.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await delay(220);
}
/* 悬停速度格等 HUD 打开，真点图钉（入口类控件必须真点），等面板挂上。 */
async function openByPin(b2) {
  await park(b2);
  const pt = await center(b2, CELL);
  assert.ok(pt, '速度格已挂载');
  await mouse(b2, 'mouseMoved', pt);
  await b2.waitFor(`(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`, 'HUD 没有在悬停后打开', 200);
  await delay(150);
  const pinPt = await center(b2, '.zusage-tip-root [data-zu-hud-act="pin"]');
  assert.ok(pinPt, 'HUD 图钉按钮在场');
  await clickAt(b2, pinPt);
  await b2.waitFor(`!!document.querySelector('body > .zu-trace-panel')`, '点图钉后面板没有打开', 200);
  await delay(150);
}
/* 打桩域回执：形状按 p3/interface-freeze.md §2（kpi 六桶嵌套、path 两态、spans 树、游标）。 */
function traceStub(spans, kpi, path, extra) {
  return { ok: true, sessionId: 'sid_a',
    perf: Object.assign({ v: 1, ok: true, op: 'trace', source_key: 'k', as_of_ms: 1766000000000,
      data: { scope: { kind: 'turn', turn_id: 'pt1' }, window: { since_ms: 1000, until_ms: 16000 }, revision: 'r1',
        root: { session_id: 'sid_a', turn_id: 'pt1' }, spans, coverage: { eligible: spans.length, total: spans.length, excluded_by_reason: {}, partial: false },
        kpi, path }, next_cursor: '' }, extra || {}) };
}
async function feedTrace(stub) {
  const req = await b.evaluate(TRACE_REQ);
  assert.ok(req, '面板没有发出 perf-trace 请求');
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: req.requestId, requestId: req.requestId }, stub))})`);
  await delay(120);
  return req;
}
const SPANS = [
  { id: 'turn:pt1', parent_id: null, kind: 'turn', category: 'turn', leaf: false, session_id: 'sid_a', turn_id: 'pt1', status: 'running', start: 1000, end: 16000, clipped: false, tool_class: null },
  { id: 'req:1:waiting', parent_id: 'turn:pt1', kind: 'request', category: 'waiting', leaf: true, session_id: 'sid_a', turn_id: 'pt1', status: 'completed', start: 1000, end: 2000, clipped: false, tool_class: null },
  { id: 'req:1:generation', parent_id: 'turn:pt1', kind: 'request', category: 'generation', leaf: true, session_id: 'sid_a', turn_id: 'pt1', status: 'completed', start: 2000, end: 9000, clipped: false, tool_class: null, request: { accuracy: 'derived', method: 'derived_token_window', tps: 122.0 } },
  { id: 'tool:5', parent_id: 'turn:pt1', kind: 'tool', category: 'tool', leaf: true, session_id: 'sid_a', turn_id: 'pt1', status: 'completed', start: 5000, end: 8000, clipped: false, tool_class: 'terminal' },
];
const KPI = { wall_ms: 15000, working_ms: 11000, active_ms: 8000, buckets: { gen_ms: 7000, wait_ms: 1000, tool_ms: 3000, other_ms: 0, overlap_ms: 3000, unknown_ms: 1000 }, peak: 2, coverage: 'complete' };
const PATH_BAD = { status: 'degraded', reason: 'dangling', nodes: [], edges: [], slow_branch_turn_id: 'turn_slow', blocking_ms: null };

test('固定任务面板：真点 pin 入口 → 打桩回执 → 树/瀑布/KPI/详情/游标；Esc 还焦、外点关闭、暂停跟随、reduced motion', { skip: fx.skipReason, timeout: 240000 }, async t => {
  b = await fx.startBrowser(t);
  await fx.reset(b, { withKernel: true, ls: { 'zusage3.hudMode': '"v4"', 'zusage3.tipHoverMs': '0' } });
  // 真实形态的会话 store（桥接口按 topic+key 查找）+ 首帧（轮运行中），08 的 bridgeTick 会真实 bind
  await b.evaluate(`(() => {
    const P = window.__liveProbe;
    const subs = new Set();
    const store = { off() {}, getState() { return store.state; }, subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
    P.perfStore = store; P.perfSubs = subs;
    P.sessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
    store.state = { snapshot: P.snap(1, [P.header('running'), P.text('abcd')]) };
    return true;
  })()`);
  await b.waitFor(`window.ZUsagePerfProjectionWire && window.ZUsagePerfProjectionWire.stats().bound >= 1`, '08 分片没有把会话 store 登记进投影 wire', 240);
  await push(2, [H('running'), T('abcdefghij'), TOOL('running')]);
  await delay(150);
  const wireBefore = await b.evaluate(`window.ZUsagePerfProjectionWire.stats()`);

  /* 入口：真点 HUD 图钉（click/pin 级）；pin 态与面板同拍成立 */
  await openByPin(b);
  const pinState = await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); return { pinned: h && h.getAttribute('data-zu-hud-pinned') === '1', stats: window.ZUsagePerfTracePanel.stats() }; })()`);
  assert.equal(pinState.pinned, true, '真点图钉后 HUD 固定态在场');
  assert.equal(pinState.stats.on, true, '面板已打开');
  assert.equal(pinState.stats.sid, 'sid_a', '面板带当前会话');
  assert.equal(pinState.stats.turnKey, 'pt1', '面板带当前轮键');
  assert.equal(pinState.stats.acquired, true, '面板 acquire 了投影 wire');
  const wireOpen = await b.evaluate(`window.ZUsagePerfProjectionWire.stats()`);
  assert.equal(wireOpen.mounted, wireBefore.mounted + 1, 'acquire 恰好多挂载一条投影');
  assert.equal(wireOpen.refs, wireBefore.refs + 1, '引用计数 0→1');

  /* 骨架与宽度：560–680、视口内、降级文案如实（域还没回包） */
  let p = await b.evaluate(PANEL_READ);
  assert.ok(p, '面板根在 body 下');
  assert.ok(p.w >= Math.min(560, 1200 - 24) && p.w <= 680, '宽度在 560–680（' + p.w + '）');
  assert.equal(p.inView, true, '整张面板在视口内');
  assert.equal(p.state.includes('读取'), true, '回包前如实显示读取中');
  assert.equal(p.extBtn.disabled, false, 'A06 就位：按钮可用（nativeContext 门缺省开）');
  assert.ok(p.extBtn.title.includes('performance'), '按钮 title 指向 performance 视图');
  /* 「在扩展中打开」：真点发 open-ext-view viewId=performance（既有壳 requestHostAction） */
  await clickAt(b, await center(b, `.zu-trace-panel [data-zu-tr-act="ext"]`));
  await delay(150);
  const extReq = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'open-ext-view'); const r = q[q.length - 1]; return r ? { viewId: r.viewId } : null; })()`);
  assert.deepEqual(extReq, { viewId: 'performance' }, '点击发出 open-ext-view viewId=performance');

  /* 请求形状：sessionId 在信封、query 走轮 scope 且 include_kpi=true */
  for (let i = 0; i < 20 && !(await b.evaluate(TRACE_REQ)); i++) await delay(50);
  for (let i = 0; i < 20 && !(await b.evaluate(TRACE_REQ)); i++) await delay(50);
  const req1 = await b.evaluate(TRACE_REQ);
  assert.equal(req1.sessionId, 'sid_a');
  assert.equal(req1.query.include_kpi, true);
  assert.equal(req1.query.scope.kind, 'turn');
  assert.equal(req1.query.scope.turn_id, 'pt1');

  /* 打桩回执（degraded 路径 + 游标）：树、瀑布真实时间尺度、KPI 六桶、详情、加载更多 */
  const stub1 = traceStub(SPANS, KPI, PATH_BAD);
  stub1.perf.next_cursor = 'cur-2';
  await feedTrace(stub1);
  p = await b.evaluate(PANEL_READ);
  const HIST1 = ['turn:pt1', 'req:1:waiting', 'req:1:generation', 'tool:5'];
  assert.equal(HIST1.filter(id => p.rows.some(r => r.id === id)).length, 4, '四行跨度都画了');
  assert.equal(p.rows[0].id, 'turn:pt1');
  assert.ok(p.rows[0].pad && p.rows[2].pad !== p.rows[0].pad, '树状缩进：容器与子行不同');
  assert.equal(p.rows[2].bar, '6.67%/46.67%', '瀑布横条是真实时间尺度（(2000-1000)/15000 与 7000/15000）');
  assert.deepEqual(p.segs.map(s => parseFloat(s)), [46.67, 6.67, 20, 20, 6.67], 'KPI 段宽＝六桶占和的比例（零值桶不画）');
  assert.equal(p.legend.length, 5, '零值桶不进图例');
  assert.ok(p.legend[0].includes('生成'), '图例文字在场');
  assert.ok(p.nums.includes('峰值并行') && p.nums.includes('2'), '峰值并行在数字行');
  assert.ok(p.path.includes('悬空') || p.path.includes('dangling'), 'degraded 路径给了原因');
  assert.ok(p.path.includes('最后完成：turn_slow'), 'slow_branch 只说「最后完成」');
  assert.equal(p.path.includes('阻塞'), false, 'degraded 不写「阻塞」');
  assert.ok(p.notices.join().includes('折叠') === false, '未折叠时没有折叠提示');

  /* 详情：真点一行打开详情（类别/时长/口径），再点收起 */
  const rowPt = await center(b, `.zu-trace-panel [data-zu-tr-id="req:1:generation"]`);
  await clickAt(b, rowPt);
  await b.waitFor(`!!document.querySelector('.zu-trace-panel .zu-trace-detail')`, '点行后详情没开', 120);
  p = await b.evaluate(PANEL_READ);
  assert.ok(p.detail.includes('类别') && p.detail.includes('时长'), '详情字段在场');
  assert.ok(p.detailVals.join().includes('7.0s'), '详情时长 7.0s');
  assert.ok(p.detailVals.join().includes('derived'), '详情带口径 accuracy');
  assert.equal(p.rows[2].sel, true, '所选行高亮');

  /* 游标翻页：真点「加载更多」→ 第二页合并去重 */
  await clickAt(b, await center(b, `.zu-trace-panel [data-zu-tr-act="more"]`));
  const req2 = await b.evaluate(TRACE_REQ);
  assert.equal(req2.query.cursor, 'cur-2', '翻页请求带游标');
  const stub2 = traceStub([
    { id: 'tool:9', parent_id: 'turn:pt1', kind: 'tool', category: 'tool', leaf: true, session_id: 'sid_a', turn_id: 'pt1', status: 'completed', start: 9500, end: 12000, clipped: false, tool_class: 'file' },
  ], KPI, PATH_BAD);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: req2.requestId, requestId: req2.requestId }, stub2))})`);
  await delay(120);
  p = await b.evaluate(PANEL_READ);
  const HIST2 = HIST1.concat(['tool:9']);
  assert.equal(HIST2.filter(id => p.rows.some(r => r.id === id)).length, 5, '第二页新跨度已合并（重复的 turn 容器不重复）');
  assert.equal(p.more.length, 0, '游标用尽后按钮消失');

  /* 实时跟随：详情点看会暂停跟随，先点按恢复，再推帧 → 实时活动条出现 */
  assert.equal(await b.evaluate(`window.ZUsagePerfTracePanel.stats().follow`), false, '详情点看已暂停跟随');
  await clickAt(b, await center(b, `.zu-trace-panel [data-zu-tr-act="follow"]`));
  await delay(120);
  assert.equal(await b.evaluate(`window.ZUsagePerfTracePanel.stats().follow`), true, '点按恢复了跟随');
  await push(3, [H('running'), T('abcdefghijklmnop'), TOOL('running')]);
  await delay(250);
  p = await b.evaluate(PANEL_READ);
  assert.equal(p.hasLive, true, '跟随中：实时活动条在场');
  assert.equal(p.follow, '跟随中');
  const liveCount = p.rows.length - HIST2.length;   // 实时条与历史瀑布同用 .zu-trace-list 行
  assert.ok(liveCount >= 1, '实时活动行在场');

  /* 滚动即暂停跟随（零 scroll 监听）：设 scrollTop 后到来的下一帧在重画拍里对比 scrollTop
   * → 暂停且本帧不消费（实时条冻结在暂停前那一拍）；之后的帧因 follow=false 不再排。 */
  /* 夹具前提：滚动容器要真的能滚。实时跨度只有工具与生成两条时内容装得下（scrollHeight＝clientHeight），
   * scrollTop 设不进去——把它的最大高度压到两行以内，并断言设进去了，别靠多出来的行凑滚动条。 */
  assert.equal(await b.evaluate(`(() => { const s = document.querySelector('.zu-trace-panel [data-zu-trace-f=scroll]'); s.style.maxHeight = '48px'; s.scrollTop = 40; return s.scrollTop; })()`),
    40, '夹具前提：滚动容器可滚，scrollTop 设得进去');
  await push(4, [H('running'), T('abcdefghijklmnopqrstuvwx'), TOOL('running')]);
  await delay(250);
  p = await b.evaluate(PANEL_READ);
  assert.equal(p.follow, '已暂停 · 点按恢复', '滚动后暂停跟随（下一帧重画拍检测）');
  assert.equal(p.rows.length - HIST2.length, liveCount, '触发暂停的那一帧不消费（实时条冻结在暂停前）');
  await push(5, [H('running'), T('abcdefghijklmnopqrstuvwxyz012345'), TOOL('completed')]);
  await delay(200);
  const frozen = await b.evaluate(PANEL_READ);
  assert.equal(frozen.rows.length - HIST2.length, liveCount, '暂停时视图冻结（新帧不重画实时条）');
  assert.equal((await b.evaluate(`window.ZUsagePerfTracePanel.stats().follow`)), false);

  /* Esc：关闭面板、还焦速度格、退订投影（wire 回到打开前的计数） */
  await pressEsc(b);
  assert.equal(await b.evaluate(`!!document.querySelector('body > .zu-trace-panel')`), false, 'Esc 后面板不在文档');
  const focusSid = await b.evaluate(`(() => { const a = document.activeElement; return a && a.closest ? (a.closest('.it.zu-speed') ? 'speed-cell' : a.className || a.tagName) : String(a && a.tagName); })()`);
  assert.equal(focusSid, 'speed-cell', '焦点回到速度格');
  /* 悬停链会在光标停留的格子上把未固定的 tip 正常重开（产品行为）：先把鼠标停到远处再断言收起 */
  await park(b);
  assert.equal(await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block'; })()`), false, 'Esc 后 HUD 照常收起（移开光标后）');
  const wireAfterEsc = await b.evaluate(`window.ZUsagePerfProjectionWire.stats()`);
  assert.equal(wireAfterEsc.mounted, wireBefore.mounted, '关闭后投影退订（mounted 回基线）');
  assert.equal(wireAfterEsc.refs, wireBefore.refs, '引用计数归 0');

  /* 外点关闭：再点 pin 重开，点空白处整链收起（tip 外点 → 解除固定 → 面板解除） */
  await openByPin(b);
  assert.equal(await b.evaluate(`!!document.querySelector('body > .zu-trace-panel')`), true, '第二次 pin 重开面板');
  await park(b);   // 光标先离开条面与浮层，外点点在空白处（不落在任何格子上）
  await clickAt(b, { x: 2, y: 2 });
  await b.waitFor(`!document.querySelector('body > .zu-trace-panel')`, '外点后面板没有随收起链关闭', 200);
  await delay(400);   // 悬停链的重开窗（tipHover/grace）过去之后再断言
  assert.equal(await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block'; })()`), false, '外点后 HUD 照常收起');

  /* reduced motion：媒体查询下面板内动画/过渡全部关断 */
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await openByPin(b);
  await delay(150);
  p = await b.evaluate(PANEL_READ);
  assert.equal(p.motion.dur, '0s', 'reduced motion 下过渡时长为 0');
  assert.equal(p.motion.name, 'none', 'reduced motion 下无动画');
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
  /* 点面板内部不算外点：外点豁免登记的对称断言（点面板再点面板外才收） */
  await clickAt(b, await center(b, `.zu-trace-panel .zu-trace-title`));
  await delay(150);
  assert.equal(await b.evaluate(`!!document.querySelector('body > .zu-trace-panel')`), true, '点面板内部不联动收起');
});
