'use strict';
/* RaxBox Performance 2.0 · HUD V4.4 Turn Lens Compact 浏览器用例。
 * 隔离 Chromium + 真实 overlay.js；数据全部来自真实生产方：
 *  · 统计帧 = 真实 `zusage.py json` 读合成库（tests/helpers/perf_fixture.py）的输出；
 *  · 请求级明细 = 真实链路：页面里真实浮层排进 window.__zusagePluginRequests 的请求 → 真实
 *    domain-performance.cjs 正文（沙箱里只换绑定四件）→ 真实 `zusage.py perf snapshot` → 回执经
 *    window.__zusagePluginResult 喂回页面；合成信封用例在喂回前替换 reply 的 data（同一条真实通道）。
 *  · 实时状态 = 夹具的伪造会话 store（与既有速度格用例同一套链）。
 * 交互（悬停、下钻、锁定、键盘、Tab 切换、Hover Lens）只有在真实浏览器里才验得了；投影逻辑在
 * tests/overlay-hud-core.test.cjs。没有 Chromium 的机器上显式跳过。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const fx = require('./helpers/pill-theme-fixture.cjs');
const ROOT = path.join(__dirname, '..');
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const SID = 'sess_main_a';
const HUD_LS = { 'zusage3.tipHoverMs': '0', 'zusage3.hudMode': '"classic"', 'zusage3.hudLive': 'false' };   // 旧偏好残留：不读不写＝迁移幂等
const HOST_THEME_CSS = '/* 取自安装版 ZCode 渲染端样式表的宿主语义色（浅色 zai-light、深色 zai-dark），供夹具页还原真实主题 */\n:root {\n--color-tooltip: #f0f0f0;\n--color-tooltip-foreground: #0d0d0d;\n--color-tooltip-tag-foreground: #5c5c5c;\n--color-foreground: oklch(20.5% 0 0);\n--color-border: #0d0d0d1a;\n--color-card: #fff;\n--color-popover: #fff;\n--color-popover-border: #0d0d0d1a;\n--color-popover-foreground: oklch(20.5% 0 0);\n--color-hover: #0d0d0d0d;\n--color-menu-hover: #f0f0f0;\n--color-background: #f8f8f8;\n--color-success: #1e8a3e;\n--color-warning: #e07b00;\n--color-destructive: #e03131;\n--color-usage-chart-1: #0b7fff;\n--color-usage-chart-2: #1e8a3e;\n--color-usage-chart-3: #9e77ed;\n--color-brand: #000;\n--color-primary: #000;\n--color-primary-foreground: #fff;\n--color-input: #fff;\n--color-input-border: #0d0d0d1a;\n--color-input-border-focused: #0d0d0d26;\n--color-secondary: #e6e6e6;\n--color-surface: #0d0d0d08;\n}\nhtml.dark {\n--color-tooltip: #2b2b2b;\n--color-tooltip-foreground: #f8f8f8;\n--color-tooltip-tag-foreground: #adadad;\n--color-foreground: oklch(97% 0 0);\n--color-border: #ffffff1a;\n--color-card: #2b2b2b;\n--color-popover: #2b2b2b;\n--color-popover-border: #ffffff1a;\n--color-popover-foreground: oklch(97% 0 0);\n--color-hover: #ffffff0d;\n--color-menu-hover: #363636;\n--color-background: #161616;\n--color-success: #46bf72;\n--color-warning: #ff8a30;\n--color-destructive: #ff5c5c;\n--color-usage-chart-1: #4099ff;\n--color-usage-chart-2: #46bf72;\n--color-usage-chart-3: #7b5ce5;\n--color-brand: #fff;\n--color-primary: #fff;\n--color-primary-foreground: #000;\n--color-input: #2b2b2b;\n--color-input-border: #ffffff1a;\n--color-input-border-focused: #ffffff26;\n--color-secondary: #363636;\n--color-surface: #ffffff0d;\n}';
const CELL = '#pane-a .zusage-root .zu-main > .it.zu-speed';

function pyEnv(dir) { return { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ZCODE_SESSION_DB_PATH: path.join(dir, 'db.sqlite') }; }
function pyRun(args, env) {
  return JSON.parse(cp.execFileSync(PY, ['-B', path.join(ROOT, 'zusage.py'), ...args], { env, encoding: 'utf8' }));
}
function realDomain(env) {
  const src = fs.readFileSync(path.join(ROOT, 'domain-performance.cjs'), 'utf8');
  const bind = src.split('\n').find(line => line.includes('__zusageBind(module)'));
  assert.ok(bind, 'domain-performance.cjs 的绑定行漂移');
  const deliveries = [];
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array, setTimeout, clearTimeout,
    spawn: (exe, args, opts) => cp.spawn(exe, args, Object.assign({}, opts, { env })),
    pythonArgv: () => ({ exe: PY, pre: [], source: 'test', epoch: 0 }),
    ZUSAGE: path.join(ROOT, 'zusage.py'),
    REMOTE_IDENTITY_RE: /^remote:(?:ssh|wsl|docker|server):/,
    deliverPluginRequest: (wc, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(src.replace(bind + '\n', ''), sandbox, { filename: 'domain-performance.cjs' });
  const instance = sandbox.module.exports.create();
  instance.activate();
  return {
    async ask(req) {
      sandbox.handlePerfRequest(req, { id: 1, isDestroyed: () => false });
      for (const until = Date.now() + 20000; !deliveries.length;) {
        if (Date.now() > until) throw new Error('性能域没有回包');
        await delay(20);
      }
      return deliveries.shift();
    },
    forget: () => sandbox.forgetPerfWindow(1),
  };
}
async function setup(t) {
  OV_FED.clear();   // 请求 id 每页从头编号：跨用例共用会把本用例的 overview 请求误判成「已喂回」
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-hud-browser-'));
  cp.execFileSync(PY, ['-B', path.join(ROOT, 'tests', 'helpers', 'perf_fixture.py'), dir, 'full'], { stdio: 'pipe' });
  const env = pyEnv(dir);
  const frame = Object.assign({}, pyRun(['json', SID], env), { mine: SID, scope_bindings: {}, remote_evidence: false });
  const perf = pyRun(['perf', 'snapshot', JSON.stringify({ session_id: SID, tz_offset_min: -new Date().getTimezoneOffset() })], env);
  const domain = realDomain(env);
  const b = await fx.startBrowser(t);
  t.after(() => { domain.forget(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { b, frame, perf, domain, dir };
}
async function load(b, { frame, sid = SID, sidB = 'sid_b', width = 1200, ls = HUD_LS, theme = 'light', narrow = false, dsf = 1, paneStyle = '', hostTheme = false } = {}) {
  await b.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: dsf, mobile: false });
  const token = Math.random().toString(36).slice(2);
  await b.call('Page.navigate', { url: b.url + '?case=' + token });
  await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`, 'fixture page did not load');
  await b.evaluate(`(() => {
    document.body.innerHTML = ${JSON.stringify(fx.fixtureHtml.replace(/sid_a/g, sid).replace(/sid_b/g, sidB))};
    document.documentElement.classList.toggle('dark', ${theme === 'dark'});
    ${hostTheme ? `const st = document.createElement('style'); st.id = 'zusage-host-theme'; st.textContent = ${JSON.stringify(HOST_THEME_CSS)}; document.head.appendChild(st);` : ''}
    localStorage.clear();
    ${Object.entries(ls).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')}
    ${narrow ? `document.getElementById('pane-b').remove(); ` : ''}Object.assign(document.getElementById('pane-a').style, ${JSON.stringify({ left: narrow ? '10px' : '50px', width: narrow ? '300px' : '440px' })}, ${JSON.stringify(paneStyle)});
  })()`);
  await b.evaluate(`(${fx.liveProbeBoot.toString()})()`);
  await b.evaluate(fx.turnStats);
  await b.evaluate(fx.overlay);
  await b.waitFor(`document.querySelectorAll('.zusage-root').length === ${narrow ? 1 : 2}`, 'bars did not mount');
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(sid === SID ? frame : JSON.parse(JSON.stringify(frame).replace(/sess_main_a/g, sid)))})`);
  await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await delay(250);
}
/* ---------- 页面侧读取与指针／键盘 ---------- */
const READ_HUD = `(() => {
  const t = document.querySelector('.zusage-tip-root'), h = t && t.querySelector('.zu-perf-hud');
  if (!h || t.style.display !== 'block') return null;
  const f = k => { const e = h.querySelector('[data-zu-hud-f=' + k + ']'); return e ? e.textContent : null; };
  const r = t.getBoundingClientRect();
  return { state: h.getAttribute('data-zu-hud-state'), enrich: h.getAttribute('data-zu-hud-enrich'), pinned: h.getAttribute('data-zu-hud-pinned') === '1',
    hero: f('hero'), unit: f('unit'), cap: f('cap'), cap2: f('cap2'), line2: f('line2'), scope: f('scope'), sideV: f('sideV'), sideL: f('sideL'), title: f('title'), label: f('stateLabel'),
    time: f('time'), view: h.getAttribute('data-zu-hud-view'), axMax: f('axMax'), axMin: f('axMin'),
    modelsLine: [...h.querySelectorAll('[data-zu-hud-f=modelsLine] .zu-hud-lg-i')].map(e => ({ text: e.textContent.trim(), bg: (e.querySelector('.zu-hud-dot') || {}).style ? e.querySelector('.zu-hud-dot').style.backgroundColor : '' })),
    tabPressed: [...h.querySelectorAll('.zu-hud-tab')].map(e => e.getAttribute('aria-pressed')),
    tabCount: h.querySelectorAll('.zu-hud-tab').length,
    backHidden: h.querySelector('[data-zu-hud-f=back]').hidden,
    insightHidden: h.querySelector('[data-zu-hud-f=insight]').hidden,
    legendGone: !h.querySelector('[data-zu-hud-f=legend]'),   // V4.4 验收：底部图例行整体删除
    legend: [...h.querySelectorAll('.zu-hud-legend-seg > span')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
    flex: [...h.querySelectorAll('.zu-hud-seg > i')].map(e => e.style.flexGrow), wall: f('wall'), note: f('note'),
    chartSvg: !!h.querySelector('.zu-hud-chart svg'), chartCap: f('chartCap'),
    xhShown: !!(h.querySelector('.zu-hud-xh') && !h.querySelector('.zu-hud-xh').hidden),
    vlGone: !h.querySelector('.zu-hud-vlabel'),
    lensShown: (() => { const l = document.querySelector('body > .zu-hud-lens'); return !!l && !l.hidden; })(),
    lensText: (() => { const l = document.querySelector('body > .zu-hud-lens'); return l ? l.textContent.replace(/\s+/g, ' ').slice(0, 200) : ''; })(),
    lensMini: !!document.querySelector('body > .zu-hud-lens svg.zu-hud-lens-mini'),
    lensInView: (() => { const l = document.querySelector('body > .zu-hud-lens'); if (!l || l.hidden) return true; const r = l.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5; })(),
    prings: h.querySelectorAll('.zu-hud-pring').length,
    dots: [...h.querySelectorAll('.zu-hud-pt')].map(e => ({ left: e.style.left, sel: e.classList.contains('zu-hud-pt-sel'), w: Math.round(e.getBoundingClientRect().width) })),
    bars: h.querySelectorAll('svg rect[data-zu-hud-bar]').length,
    pinLabel: (h.querySelector('[data-zu-hud-act="pin"]') || {}).getAttribute ? h.querySelector('[data-zu-hud-act="pin"]').getAttribute('aria-label') : null,
    nodes: h.querySelectorAll('*').length, svgs: h.querySelectorAll('svg').length,
    w: Math.round(r.width), h: Math.round(r.height), left: r.left, top: r.top, right: r.right, bottom: r.bottom,
    overflowX: t.scrollWidth > t.clientWidth + 1, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, vw: innerWidth,
    classic: !!t.querySelector('.zu-sv3-root'),
    metricsGone: !h.querySelector('.zu-hud-mv'), scopeGone: !h.querySelector('.zu-hud-scope-btn'), classicBtnGone: !h.querySelector('[data-zu-hud-act="classic"]'),
    textColor: getComputedStyle(h).color, heroColor: getComputedStyle(h.querySelector('[data-zu-hud-f=hero]')).color, tipBg: getComputedStyle(t).backgroundColor };
})()`;
const HUD_SHOWN = `(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`;
async function center(b, sel) {
  return b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (b, type, pt, extra) => b.call('Input.dispatchMouseEvent', Object.assign({ type, x: Math.round(pt.x), y: Math.round(pt.y) }, extra || {}));
async function park(b) { await mouse(b, 'mouseMoved', { x: 2, y: 2 }); await delay(280); }
async function glide(b, from, to) {
  for (let i = 1; i <= 12; i++) { await mouse(b, 'mouseMoved', { x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }); await delay(35); }
  await delay(120);
}
async function click(b, pt) {
  await mouse(b, 'mousePressed', pt, { button: 'left', clickCount: 1 });
  await mouse(b, 'mouseReleased', pt, { button: 'left', clickCount: 1 });
  await delay(220);
}
/* 联动重定位感知的点击：先移到元素上等一拍（悬停联动/重定位收敛），再取新坐标点击 */
async function clickStable(b, sel, dx = 0) {
  let pt = await center(b, sel);
  await mouse(b, 'mouseMoved', pt);
  await delay(340);
  pt = await center(b, sel);
  await click(b, { x: pt.x + dx, y: pt.y });
}
const KEY_CODE = { Tab: 9, Escape: 27, ArrowLeft: 37, ArrowRight: 39 };
async function press(b, key, extra) {
  await b.call('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', key, code: key, windowsVirtualKeyCode: KEY_CODE[key], nativeVirtualKeyCode: KEY_CODE[key] }, extra || {}));
  await b.call('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp', key, code: key, windowsVirtualKeyCode: KEY_CODE[key], nativeVirtualKeyCode: KEY_CODE[key] }, extra || {}));
  await delay(180);
}
async function openHud(b) {
  await park(b);
  const pt = await center(b, CELL);
  assert.ok(pt, '速度格已挂载');
  await mouse(b, 'mouseMoved', pt);
  await b.waitFor(HUD_SHOWN, 'HUD 没有在悬停后打开', 200);
  await delay(150);
  return pt;
}
const perfRequests = b => b.evaluate(`(window.__zusagePluginRequests || []).filter(x => x.action === 'perf-recent' || x.action === 'perf-snapshot').length`);
/* overview 回包：真实 perf-overview 请求 → 真实性能域 → 回执喂回（WP04 链路） */
const OV_FED = new Set();   // 已喂回的 overview requestId（轮询跳过）
async function roundTripOverview(b, domain, mutate) {
  // 帧泵每帧清请求队列：轮询抓 perf-overview 请求（截获后立即以真实域回包喂回）
  let request = null;
  for (let i = 0; i < 30 && !request; i++) {
    await delay(30);
    request = await b.evaluate(`(() => { const fed = ${JSON.stringify([...OV_FED])}; const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-overview' && fed.indexOf(x.requestId) < 0); const r = q[q.length - 1]; return r ? { requestId: r.requestId, query: r.query } : null; })()`);
  }
  if (!request) return false;
  OV_FED.add(request.requestId);
  const delivery = await domain.ask(Object.assign({ action: 'perf-overview', requestId: request.requestId }, request.query ? { query: request.query } : {}));
  if (mutate) mutate(delivery.result);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await delay(250);
  return true;
}
/* 两档同时在途时按条件挑一条未喂回的 overview 请求（切 Tab 不丢回包用例用） */
async function pendingOverviews(b) {
  return b.evaluate(`(() => { const fed = ${JSON.stringify([...OV_FED])};
    return (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-overview' && fed.indexOf(x.requestId) < 0)
      .map(x => ({ requestId: x.requestId, query: x.query })); })()`);
}
async function waitPendingOverviews(b, n) {
  for (let i = 0; i < 30; i++) { if ((await pendingOverviews(b)).length >= n) return true; await delay(30); }
  return false;
}
async function feedOverview(b, domain, request) {
  OV_FED.add(request.requestId);
  const delivery = await domain.ask(Object.assign({ action: 'perf-overview', requestId: request.requestId }, request.query ? { query: request.query } : {}));
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await delay(250);
}
async function roundTrip(b, domain, mutate) {
  /* F07：渲染端默认先发 perf-recent；真实域两条都认识，喂回链路同一套 */
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-recent' || x.action === 'perf-snapshot'); const r = q[q.length - 1]; return r ? { requestId: r.requestId, sessionId: r.sessionId, action: r.action } : null; })()`);
  assert.ok(request, 'HUD 没有发出 recent/snapshot 请求');
  const delivery = await domain.ask(request);
  if (mutate) mutate(delivery.result);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') !== 'loading'`, '回执喂回后 HUD 仍停在读取中', 120);
  await delay(250);
  return { request, reply: delivery.result };
}
/* 合成信封：混合模型三轮（A→B→A）＋一个预览完整的下钻轮。走真实通道喂回。 */
function synthEnvelope(sid, now) {
  const prev = (id, at, tps, model) => ({ id, at, status: 'completed', provider_id: 'p', model_id: model, tps, ttft_ms: 900, gen_ms: 3000, output_tokens: 300 });
  return { session_id: sid, latest_request: { id: 'r9', status: 'completed', retry_count: 0 }, trend: null,
    turn: null, baseline: { window_days: 7, n: 40, ttft_ms: { p50: 1000, p90: 2000, n: 40 }, tps: { p50: 150, n: 40 } },
    tools: null, buckets: { hours: [], days: [], truncated: false }, session: { requests: 6, turns: 3 },
    requests: { limit: 10, n: 3, truncated: false, items: [] },
    turns: [
      { turn_id: 'mix1', started_at: now - 60000, completed_at: now - 50000, wall_ms: 10000, status: 'completed', requests: 2, retries: 0, tools: 0, tool_errors: 0,
        composition: { generation: 5000, waiting: 2000, tool: 0, other: 0, overlap: 0, unknown: 3000 },
        coverage: { eligible: 2, excluded_by_reason: {}, partial: false }, req_eligible: 2, speed_output_tokens: 600, speed_gen_ms: 6000,
        total_output_tokens: 600, weighted_tps: 100, min_tps: 80, max_tps: 120, ttft_p50: 900,
        models: [{ provider_id: 'p', model_id: 'Alpha', n: 1 }, { provider_id: 'p', model_id: 'Beta', n: 1 }], preview: [], preview_truncated: false },
      { turn_id: 'mix2', started_at: now - 40000, completed_at: now - 30000, wall_ms: 10000, status: 'completed', requests: 3, retries: 0, tools: 0, tool_errors: 0,
        composition: { generation: 9000, waiting: 0, tool: 0, other: 0, overlap: 0, unknown: 1000 },
        coverage: { eligible: 3, excluded_by_reason: {}, partial: false }, req_eligible: 3, speed_output_tokens: 900, speed_gen_ms: 9000,
        total_output_tokens: 900, weighted_tps: 100, min_tps: 80, max_tps: 130, ttft_p50: 900,
        models: [{ provider_id: 'p', model_id: 'Alpha', n: 2 }, { provider_id: 'p', model_id: 'Beta', n: 1 }],
        preview: [prev('x1', now - 40000, 80, 'Alpha'), prev('x2', now - 35000, 130, 'Alpha'), prev('x3', now - 30000, 90, 'Beta')], preview_truncated: false },
      { turn_id: 'mix3', started_at: now - 20000, completed_at: now - 10000, wall_ms: 10000, status: 'completed', requests: 1, retries: 0, tools: 0, tool_errors: 0,
        composition: { generation: 6000, waiting: 1000, tool: 0, other: 0, overlap: 0, unknown: 3000 },
        coverage: { eligible: 1, excluded_by_reason: {}, partial: false }, req_eligible: 1, speed_output_tokens: 400, speed_gen_ms: 4000,
        total_output_tokens: 400, weighted_tps: 100, min_tps: null, max_tps: null, ttft_p50: 900,
        models: [{ provider_id: 'p', model_id: 'Alpha', n: 1 }], preview: [], preview_truncated: false },
    ] };
}

test('V4.4 HUD 默认开：旧偏好残留（缺键/显式 classic/hudLive=false）也出 HUD，经典卡不再出现、零 localStorage 读写', { skip: fx.skipReason, timeout: 120000 }, async t => {
  const { b, frame } = await setup(t);
  for (const [label, ls] of [['旧 classic 偏好', HUD_LS], ['缺一切偏好', { 'zusage3.tipHoverMs': '0' }]]) {
    await load(b, { frame, ls, hostTheme: true });
    await openHud(b);
    const seen = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'); return { hud: !!t.querySelector('.zu-perf-hud'), classic: !!t.querySelector('.zu-sv3-root') }; })()`);
    assert.deepEqual(seen, { hud: true, classic: false }, `${label}：HUD 是唯一正式视图`);
    await park(b); await delay(300);
  }
});

test('V4.4 悬停打开走真实链路：轮次主图、模型行、耗时构成、结构钉（无 metrics/经典卡/scope；有 tabs/Lens/洞察）；深浅色×宽窄屏', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain, perf } = await setup(t);
  for (const [theme, width, narrow] of [['light', 1200, false], ['dark', 1200, false], ['light', 320, true]]) {
    const tag = `${theme}/${width}`;
    await load(b, { frame, width, narrow, theme, hostTheme: true });
    await openHud(b);
    const wantW = Math.min(560, width - 24);   // 未固定与固定同宽 560（2026-12-11 用户要求；此前未固定 420、固定才撑到 560）
    const before = await b.evaluate(READ_HUD);
    assert.equal(before.enrich, 'loading', `${tag}：主进程还没回包，如实显示读取中`);
    assert.equal(before.w, wantW, `${tag}：HUD 宽度`);
    assert.equal(before.overflowX, false, `${tag}：没有横向滚动`);
    assert.equal(before.classicBtnGone, true, `${tag}：经典速度卡按钮不存在`);
    assert.equal(before.metricsGone, true, `${tag}：常驻三列指标区不存在`);
    assert.equal(before.scopeGone, true, `${tag}：请求/轮次切换不存在`);
    assert.equal(before.tabCount, 4, `${tag}：四档时间尺度 Tab`);
    await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark = 1; true`);
    const { reply } = await roundTrip(b, domain);
    assert.equal(reply.ok, true); assert.equal(reply.perf.ok, true);
    const hud = await b.evaluate(READ_HUD);
    {   // 选中环是白色（2026-12-11 用户要求：看着是黑的，改成白的）；数值标签层显式压在曲线之上（主 SVG 每次重建都追加到末尾，光靠 DOM 顺序会时上时下）
      const look = await b.evaluate(`(() => { const ring = document.querySelector('.zu-perf-hud .zu-hud-pt.zu-hud-pt-sel'); const holder = document.querySelector('.zu-hud-dl-holder');
        return { ring: ring ? getComputedStyle(ring).boxShadow : null, zIndex: holder ? getComputedStyle(holder).zIndex : null }; })()`);
      assert.ok(look.ring && /rgb\(255, 255, 255\)/.test(look.ring), `${tag}：选中环是白色：${look.ring}`);
      assert.equal(look.zIndex, '1', `${tag}：数值标签层在曲线之上`);
    }
    assert.equal(hud.enrich, 'ready');
    assert.equal(hud.state, 'idle', tag);
    assert.equal(hud.title, '生成性能'); assert.equal(hud.label, '最近完成');
    /* 真实夹具三轮（旧 → 新）：turn_weighted(166.7) / turn_parallel(100) / turn_mixed(100)。主值＝最新轮加权 */
    assert.equal(hud.hero, '100.0', `${tag}：主值＝最新完成轮的加权速度`);
    assert.equal(hud.unit, '轮均 t/s', `${tag}：单位标注轮均`);
    assert.ok(hud.sideV === 'Model-Fast' || hud.sideV === '—', `${tag}：单模型轮右侧＝模型名（样本不足时基准建立中）`);
    assert.ok(hud.sideL === '单模型轮' || hud.sideL === '基准建立中', `${tag}：右侧说明如实（${hud.sideL}）`);
    assert.equal(hud.modelsLine.length, 1, `${tag}：模型行一个身份`);
    assert.match(hud.modelsLine[0].text, /Model-Fast/);
    assert.equal(hud.time.includes('本轮 1 次请求'), true, `${tag}：时间行带本轮请求数`);
    assert.equal(hud.chartSvg, true, `${tag}：轮次曲线已画`);
    assert.equal(hud.dots.length, 3, `${tag}：三个完成轮三个点`);
    assert.ok(hud.bars >= 1, `${tag}：内嵌微柱画在主图 SVG 里`);
    assert.equal(hud.chartCap, '', `${tag}：就绪后无图注`);
    /* X 轴标签：HUD 刚打开（图上还没移动过指针）也必须按真实宽度落位——不能停在「宽度为 0 的首次同步」
     * 结果上（那会把所有标签塌到左边并误丢中间标签）。 */
    const xl = await b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); const h = p && p.__zuHudAxXs;
      if (!p || !h) return null; return { w: p.clientWidth, sp: [...h.children].map(s => ({ text: s.textContent, left: parseFloat(s.style.left) || 0 })) }; })()`);
    assert.ok(xl && xl.sp.length >= 2, `${tag}：X 轴标签已渲染`);
    assert.ok(xl.sp[0].left > 0, `${tag}：首标签内移不贴 0（实际 ${xl.sp[0].left}）`);
    assert.ok(xl.sp[xl.sp.length - 1].left > xl.w / 2, `${tag}：尾标签靠右不塌到左边（实际 ${xl.sp[xl.sp.length - 1].left}/${xl.w}）`);
    /* 耗时构成＝最新轮（turn_mixed）：生成 5.0s／工具 4.0s／重叠 3.0s／其他与未知 3.0s，墙钟 15s */
    assert.ok(hud.wall === '15.0s', `${tag}：本轮耗时墙钟 ${hud.wall}`);
    assert.ok(hud.legend.some(l => l.includes('生成')), `${tag}：耗时图例有生成段`);
    assert.ok(hud.legend.some(l => l.includes('工具')), `${tag}：耗时图例有工具段`);
    assert.equal(hud.legendGone, true, `${tag}：底部图例行已按验收删除`);
    assert.equal(hud.insightHidden, false, `${tag}：洞察图标在场`);
    assert.equal(hud.backHidden, true, `${tag}：主图无返回按钮`);
    assert.equal(hud.w, wantW, `${tag}：回包后宽度不变`);
    assert.equal(hud.overflowX, false); assert.equal(hud.inView, true, `${tag}：高度增长后仍在视口内`);
    assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark`), 1, `${tag}：回包是就地刷新，根节点没被替换`);
    assert.ok(hud.nodes < 220, `${tag}：HUD 子树节点数有界（${hud.nodes}）`);
    assert.equal(hud.svgs, 4, `${tag}：标题/洞察/图钉三图标＋主图（图例行删除后微图元 SVG 不存在）`);
    assert.notEqual(hud.heroColor, hud.textColor, `${tag}：速度数值按档位着色`);
    assert.equal(hud.tipBg, theme === 'dark' ? 'rgb(43, 43, 43)' : 'rgb(240, 240, 240)', `${tag}：浮层底色跟随宿主主题`);
    const sent = await perfRequests(b);
    await delay(1500);
    assert.equal(await perfRequests(b), sent, `${tag}：缓存期内不重发`);
    await park(b); await delay(350);
  }
});

test('V4.4 时间尺度 Tab（真实点击）：今天/7天/30天切换桶模式、Tab 选中态、空范围如实；返回最近恢复轮次图', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const clickTab = async name => {
    const pt = await center(b, `[data-zu-hud-act="range-${name}"]`);
    await click(b, pt);
  };
  await clickTab('today');
  const ovFed = await roundTripOverview(b, domain);   // 真实 overview 查询（今天＝当前项目作用域）
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'false,true,false,false', '今天选中');
  assert.match(hud.chartCap, /今天还没有请求/, '合成库的行不在今天：如实说（不补零点）');
  await clickTab('30d');
  await roundTripOverview(b, domain);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'false,false,false,true', '30天选中');
  assert.match(hud.chartCap, /这个范围内还没有请求/);
  await clickTab('recent');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'true,false,false,false');
  assert.equal(hud.dots.length, 3, '回到最近：轮次图恢复');
  assert.equal(hud.legendGone, true, '图例行保持删除');
});

/* 切 Tab 的汇总请求当拍发出（2026-12-12）：请求在 zuHudPrepare 里发起，而它原本只在周期装配里被调；
   点击走的即时刷新不经过它，请求要等下一拍才发出（实测点击到请求入队 212–249ms）。 */
test('切 Tab：汇总请求当拍发出（点击到入队 ≤ 20ms）、只发一条；切回 30 秒内看过的档不发请求', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  /* 页面内计时：document 捕获阶段记下点中 range Tab 的 click 时刻；请求入队时记下时刻与条数 */
  await b.evaluate(`(() => { window.__zuT = { n: 0 }; const q = window.__zusagePluginRequests; const orig = q.push.bind(q);
    q.push = function () { for (const x of arguments) if (x && x.action === 'perf-overview') { window.__zuT.n++; if (!window.__zuT.req) window.__zuT.req = performance.now(); } return orig(...arguments); };
    document.addEventListener('click', e => { if (e.target && e.target.closest && e.target.closest('.zu-hud-tab')) window.__zuT.click = performance.now(); }, true); return true; })()`);
  const clickTab = async name => { const pt = await center(b, `[data-zu-hud-act="range-${name}"]`); await click(b, pt); };
  await clickTab('7d');
  await roundTripOverview(b, domain);
  await delay(600);   // 跨过至少一拍周期装配：那一拍不许再发第二条
  let m = await b.evaluate(`(() => { const T = window.__zuT; return { lag: T.req && T.click ? Math.round(T.req - T.click) : null, n: T.n }; })()`);
  assert.ok(m.lag != null, '切 Tab 发出了汇总请求');
  assert.ok(m.lag <= 20, `点击到请求入队 ${m.lag}ms（当拍发出，不等周期装配）`);
  assert.equal(m.n, 1, '只发一条汇总请求 ' + JSON.stringify(m));
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'false,false,true,false', '7天选中');
  /* 切到今天（发一条），再切回 7 天：30 秒缓存命中，不再发 */
  await clickTab('today'); await roundTripOverview(b, domain); await delay(600);
  const n1 = await b.evaluate(`window.__zuT.n`);
  assert.equal(n1, 2, '切今天再发一条 ' + n1);
  await clickTab('7d'); await delay(600);
  assert.equal(await b.evaluate(`window.__zuT.n`), 2, '切回 7 天：命中缓存，不发请求');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'false,false,true,false', '回到 7 天');
});
test('WP04 切 Tab 不丢回包：今天与 7 天同时在途时，先到的今天回包仍落到今天档（不永久停在读取中）', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  /* 记下此后每一条 overview 请求（帧泵会清空请求队列，事后读队列看不到历史） */
  await b.evaluate(`(() => { const q = window.__zusagePluginRequests; window.__zuOvIds = [];
    if (q && !q.__zuSpy) { q.__zuSpy = true; const push = q.push.bind(q); q.push = function (o) { if (o && o.action === 'perf-overview') window.__zuOvIds.push(o.requestId + ':' + (o.query && o.query.granularity)); return push(o); }; } })()`);
  const clickTab = async name => { await click(b, await center(b, `[data-zu-hud-act="range-${name}"]`)); };
  await clickTab('today');
  assert.equal(await waitPendingOverviews(b, 1), true, '今天档请求已发出');
  await clickTab('7d');
  assert.equal(await waitPendingOverviews(b, 2), true, '7 天档请求也发出（两档同时在途）');
  const pend = await pendingOverviews(b);
  const today = pend.find(r => r.query && r.query.granularity === 'hour');
  assert.ok(today, '今天档请求在场：' + JSON.stringify(pend));
  await feedOverview(b, domain, today);   // 只喂今天；7 天仍挂着
  await clickTab('today');
  await delay(400);
  const diag = await b.evaluate(`(() => { const root = document.querySelector('.zusage-tip-root .zu-perf-hud'); const p = document.querySelector('.zu-hud-chart .zu-hud-plot');
    const c = p && p.__zuHudChart; const tip = document.querySelector('.zusage-tip-root');
    return { cap: (root.querySelector('[data-zu-hud-f="chartCap"]') || {}).textContent || '',
      skel: !!root.querySelector('.zu-hud-chart-skeleton'), mode: c ? c.mode : null, n: c ? c.pts.length : -1,
      enrich: root.getAttribute('data-zu-hud-enrich'), tipShown: tip ? getComputedStyle(tip).display : null,
      ovIds: window.__zuOvIds || [], fed: ${JSON.stringify([...OV_FED])},
      tabs: [...root.querySelectorAll('[data-zu-hud-act^="range-"]')].map(x => x.getAttribute('aria-pressed')) }; })()`);
  const hud = await b.evaluate(READ_HUD);
  assert.match(hud.chartCap, /今天还没有请求/, '今天档回包已落地（合成库今天没有行：如实说） ' + JSON.stringify(diag));
  const skel = await b.evaluate(`!!document.querySelector('.zusage-tip-root .zu-hud-chart-skeleton')`);
  assert.equal(skel, false, '今天档不停在骨架');
});

/* 读取中骨架：切档读取中时图表进入骨架态，上一张图的圆点、比例环、时间刻度、数值标签、十字线与气泡都要摘净
 * （否则叠在「读取中…」骨架上）；骨架是一排 8 根灰白竖条，颜色走中性文字色 Token 而不是图表的绿色；回包之后
 * 数据面照常重建、竖条撤掉。v774 原先只落在本地 main，合进来时与 #906 的数值标签层在 zuHudPlotSync 的
 * 空档分支合成并集——这条用例钉的就是这个并集。 */
test('读取中骨架：切档后旧圆点/刻度/数值标签/十字线/气泡全部摘净，一排 8 根中性色竖条占位；回包后数据面重建、竖条撤掉', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  /* 用混合模型三轮的合成信封：其中一轮带比例环（真实夹具是单模型，不出环，那条断言会是恒真的） */
  await roundTrip(b, domain, reply => { reply.perf.data = synthEnvelope(reply.perf.data.session_id, Date.now()); });
  const face = () => b.evaluate(`(() => { const root = document.querySelector('.zusage-tip-root .zu-perf-hud'); const plot = root.querySelector('.zu-hud-chart .zu-hud-plot');
    const lens = document.querySelector('body > .zu-hud-lens'); const xh = plot.querySelector('.zu-hud-xh'); const bar = root.querySelector('.zu-hud-skel-bars > i');
    const rgba = c => {   // 浏览器把 color-mix 的结果报成 color(srgb r g b / a)（0～1 小数），普通颜色报成 rgb()/rgba()（0～255）：统一成 [r, g, b, a]
      c = String(c || ''); const a = c.indexOf('('), z = c.lastIndexOf(')'); if (a < 0 || z < a) return null;
      const p = c.slice(a + 1, z).split(/[ ,]+/).filter(Boolean).map(Number).filter(v => !isNaN(v));
      const q = c.indexOf('color(srgb') === 0 ? p.slice(0, 3).map(v => v * 255) : p.slice(0, 3);
      return q.concat(p.length > 3 ? [p[3]] : [1]); };
    return { skel: !!root.querySelector('.zu-hud-chart-skeleton'), dots: plot.querySelectorAll('.zu-hud-pt').length, prings: plot.querySelectorAll('.zu-hud-pring').length,
      ticks: plot.querySelectorAll('.zu-hud-ax-x').length, labels: plot.querySelectorAll('.zu-hud-dl').length, xhHidden: xh ? xh.hidden : null,
      lensShown: !!lens && !lens.hidden, bars: root.querySelectorAll('.zu-hud-skel-bars > i').length, barsNode: !!root.querySelector('.zu-hud-skel-bars'),
      text: root.querySelector('.zu-hud-chart-skeleton') ? getComputedStyle(root.querySelector('.zu-hud-chart-skeleton'), '::after').content : null,
      bar: rgba(bar ? getComputedStyle(bar).backgroundColor : null), neutral: rgba(lens ? getComputedStyle(lens).color : null), chart: rgba(getComputedStyle(plot).color) }; })()`);
  const before = await face();
  assert.equal(before.skel, false, '前提：最近档有数据，不在骨架');
  assert.ok(before.dots >= 3 && before.ticks >= 3 && before.labels >= 1, '前提：圆点、时间刻度、数值标签都在 ' + JSON.stringify(before));
  assert.ok(before.prings >= 1, '前提：有比例环（多模型的那一轮）' + before.prings);
  assert.equal(before.barsNode, false, '前提：页面上没有骨架竖条');
  /* 先悬停出一个十字线与气泡，再切档：它们也要一并摘掉 */
  const dot = await b.evaluate(`(() => { const d = document.querySelector('.zu-perf-hud .zu-hud-pt').getBoundingClientRect(); return { x: Math.round(d.left + d.width / 2), y: Math.round(d.top + d.height / 2) }; })()`);
  await glide(b, await center(b, CELL), dot); await delay(200);
  const hover = await face();
  assert.equal(hover.xhHidden, false, '前提：十字线显示');
  assert.equal(hover.lensShown, true, '前提：气泡显示');
  /* 切到 7 天档：回包先不喂，图表停在读取中骨架 */
  await click(b, await center(b, '[data-zu-hud-act="range-7d"]'));
  assert.equal(await waitPendingOverviews(b, 1), true, '7 天档请求已发出');
  await delay(300);
  const mid = await face();
  assert.equal(mid.skel, true, '切档后进入读取中骨架');
  assert.deepEqual([mid.dots, mid.prings, mid.ticks, mid.labels], [0, 0, 0, 0], '上一张图的圆点、比例环、时间刻度、数值标签全部摘净 ' + JSON.stringify(mid));
  assert.equal(mid.prings, 0, '比例环也摘掉');
  assert.equal(mid.xhHidden, true, '十字线藏起');
  assert.equal(mid.lensShown, false, '气泡收起');
  assert.equal(mid.bars, 8, '骨架是一排 8 根竖条');
  assert.equal(mid.barsNode, true, '竖条组挂在图上');
  assert.match(mid.text || '', /读取中/, '骨架自带居中提示 ' + mid.text);
  assert.ok(mid.bar && mid.neutral, '量得到竖条颜色与中性文字色 ' + JSON.stringify(mid));
  assert.ok(Math.abs(mid.bar[0] - mid.neutral[0]) <= 1 && Math.abs(mid.bar[1] - mid.neutral[1]) <= 1 && Math.abs(mid.bar[2] - mid.neutral[2]) <= 1, '竖条用的是中性文字色 Token（不是图表的绿色）' + JSON.stringify({ bar: mid.bar, neutral: mid.neutral, chart: mid.chart }));
  assert.ok(mid.bar[3] > 0.05 && mid.bar[3] < 0.3, '竖条是半透明的' + mid.bar[3]);
  /* 喂回带三个日桶的回包：数据面重建、竖条撤掉 */
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 9) - 8 * 3600000;
  assert.equal(await roundTripOverview(b, domain, r => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.buckets)) d.buckets = [0, 1, 2].map(i => ({ from_ms: T0 + (i - 2) * DAY, until_ms: T0 + (i - 1) * DAY, requests: 4 + i, eligible: 4 + i,
      output_tokens: (4 + i) * 1000, gen_ms: (4 + i) * 10000, weighted_tps: 100 + i * 10, cov: 'complete', models: [{ provider_id: 'p', model_id: 'M', n: 4 + i }] })); }), true, '回包已喂回');
  const after = await face();
  assert.equal(after.skel, false, '回包后离开骨架');
  assert.deepEqual([after.dots, after.ticks, after.bars], [3, 3, 0], '三个桶的圆点与时间刻度重建、骨架竖条撤掉 ' + JSON.stringify(after));
  assert.ok(after.labels >= 1, '数值标签重建 ' + after.labels);
  assert.equal(after.barsNode, false, '骨架竖条整组从页面里撤掉');
});

test('V4.4 悬停联动与 Hover Lens（真实指针）：准线/胶囊/Lens 展示轮内详情与迷你图；悬停零额外请求；移出恢复', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  // 悬停联动用页面内 pointermove 派发（逻辑链：命中→联动→准线/Lens）；每步后读一次命中态
  /* 悬停贴线门（2026-12-12）：离折线超过 16px 不算悬停——所以悬停一律落在离横坐标最近的那个点上，dy 是离点的纵向偏移像素 */
  const hit = async (dx, dy = 0) => {
    await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
      const dots = [...plot.querySelectorAll('.zu-hud-pt')];
      let best = dots[0]; for (const d of dots) if (Math.abs(parseFloat(d.style.left) / 100 - ${dx}) < Math.abs(parseFloat(best.style.left) / 100 - ${dx})) best = d;
      plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + parseFloat(best.style.left) / 100 * r.width, clientY: r.top + parseFloat(best.style.top) / 100 * r.height + ${dy} })); })()`);
    await delay(260);
  };
  await hit(0.06);
  let hud = await b.evaluate(READ_HUD);
  assert.ok(hud, '联动后浮层仍在');
  assert.equal(hud.xhShown, true, '悬停显示准线');
  assert.equal(hud.vlGone, true, '数值胶囊已删除（验收反馈：数值与时刻在轴标与 Lens 中）');
  assert.equal(hud.view, 'history', '面板切历史视图');
  assert.match(hud.label, /历史轮次/, '标签如实');
  assert.equal(hud.lensShown, true, 'Hover Lens 显示');
  assert.match(hud.lensText, /次请求/, 'Lens 头部带本轮请求数');
  const sent = await perfRequests(b);
  await hit(0.5);
  assert.equal(await perfRequests(b), sent, '悬停零额外请求（§25 预算）');
  hud = await b.evaluate(READ_HUD);
  if (hud.lensText.includes('2 次请求')) assert.equal(hud.lensMini, true, '多请求轮的 Lens 有轮内迷你图');
  await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot');
    plot.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); })()`);
  await delay(260);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.view, 'state', '移出回最新');
  assert.equal(hud.lensShown, false, 'Lens 收起');
  /* WP05 Lens 内容缓存：同点重复悬停命中缓存（迷你 SVG 不重建），换点才重建。
   * 先重开一局——本用例前面已悬停过这些点，缓存里已有条目，混在一起验不出「换点才重建」。 */
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const multi = await b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = p.__zuHudChart; if (!c) return [];
    return c.pts.map(q => ({ x: q.x, reqs: q.turn ? q.turn.reqs : 0, valid: q.turn ? q.turn.preview.filter(r => r.tps != null).length : 0 }))
      .filter(o => o.reqs > 1 && o.valid >= 2); })()`);
  assert.ok(multi.length >= 2, '夹具至少两个带轮内迷你图的点（缓存钉前提）');
  const lensSeq = () => b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); return p.__zuHudLensSeq | 0; })()`);
  const leave = () => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot');
    plot.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); })()`);
  await hit(multi[0].x);
  const seqA = await lensSeq();
  assert.ok(seqA > 0, '首次悬停建了迷你 SVG');
  await leave(); await delay(260);
  await hit(multi[0].x);
  assert.equal(await lensSeq(), seqA, '同点重复悬停命中缓存：不重建迷你 SVG');
  await hit(multi[1].x);
  const after = await b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = p.__zuHudChart;
    return { seq: p.__zuHudLensSeq | 0, sel: c ? c.selIdx : -1, mode: c ? c.mode : '', n: c ? c.pts.length : 0 }; })()`);
  assert.ok(after.seq > seqA, '换点才重建迷你 SVG ' + JSON.stringify({ multi: multi.slice(0, 4), seqA, after }));
});

test('V4.4 单槽图表的 X 轴标签按点的实际位置落位（只回一个桶时标签靠右，不贴左）', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const clickTab = async name => { await click(b, await center(b, `[data-zu-hud-act="range-${name}"]`)); };
  await clickTab('today');
  /* 只留一个槽并给它真实形状的数值（合成库今天没有行，空槽会被如实判成「今天还没有请求」而不进桶模式） */
  const fed = await roundTripOverview(b, domain, (r) => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.buckets) && d.buckets.length) {
      const last = d.buckets[d.buckets.length - 1];
      d.buckets = [Object.assign({}, last, { requests: 3, eligible: 3, output_tokens: 3000, gen_ms: 30000, weighted_tps: 100.0 })];
    } });
  assert.equal(fed, true, 'overview 回包已喂回');
  const st = await b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = p && p.__zuHudChart; const h = p && p.__zuHudAxXs;
    if (!p || !c || !h) return null; return { mode: c.mode, n: c.pts.length, w: p.clientWidth,
      sp: [...h.children].map(s => ({ text: s.textContent, left: parseFloat(s.style.left) || 0 })) }; })()`);
  assert.equal(st.mode, 'buckets', '桶模式');
  assert.equal(st.n, 1, '只画一个槽');
  assert.equal(st.sp.length, 1, '只有一个 X 轴标签');
  assert.ok(st.sp[0].left > st.w / 2, `单槽标签靠右不贴左（实际 ${st.sp[0].left}/${st.w}）`);
});

test('V4.4 下钻与锁定（真实点击/键盘）：点多请求轮进下钻（返回按钮、请求点、隐藏微柱）、点请求锁定、Esc 分层、方向键', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  /* 真实夹具：turn_weighted 有 3 次请求（最旧点）。点击最左点进下钻。
   * 坐标取最左点的真实横坐标（悬停/点击只看横坐标）。旧写法「图心左移 70px」实际落在 0/1 两列分界右侧；
   * 气泡上不换点（2026-12-14），取真实点坐标与该口径无关、最稳。 */
  let hud = null;
  {
    const pt = await center(b, CELL);
    const leftmost = () => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
      const d = plot.querySelector('.zu-hud-pt'); return { x: r.left + parseFloat(d.style.left) / 100 * r.width, y: r.top + r.height / 2 }; })()`);
    await glide(b, pt, await leftmost());
    await click(b, await leftmost());
  }
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, false, '进入下钻：返回按钮出现');
  // 2026-12-14 起下钻里没有速度的「—」请求不画点（悬停整列保留、数据层在）：turn_weighted 的第 3 次请求没有首字窗口，
  // 3 次请求只画 2 个点
  assert.equal(hud.dots.length, 2, '下钻点＝该轮有速度的 2 次请求（真实 preview 摘要；无速度的请求不画）');
  assert.equal(hud.bars, 0, '下钻隐藏微柱');

  assert.ok(hud.hero === '—' || /^\d/.test(hud.hero), '下钻主值＝所选请求（无窗口的请求如实 —）');
  assert.ok(hud.unit === '' || hud.unit === ' t/s', '有实测才有 t/s 单位');
  assert.match(hud.time, /请求 3\/3/, '默认选中最新请求');
  /* 点第二个请求锁定（坐标在联动稳定后重取） */
  await clickStable(b, '.zu-hud-chart');
  hud = await b.evaluate(READ_HUD);
  assert.ok(hud, '锁定点击时浮层仍在');
  assert.equal(hud.view, 'history', '锁定后是历史视图');
  assert.match(hud.label, /已锁定/, '标签「已锁定」');
  /* 方向键在下钻里移动选择：默认选中的最新请求没有速度、不画点，向右已在末尾；向左移到有速度的请求才算真的动了 */
  const timeBefore = hud.time;
  await press(b, 'ArrowLeft');
  hud = await b.evaluate(READ_HUD);
  assert.notEqual(hud.time, timeBefore, '方向键移动了选择');
  assert.equal(hud.dots.filter(d => d.sel).length, 1, '移动后有且只有一个点被选中');
  /* Esc：先解锁 */
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.doesNotMatch(hud.label, /已锁定/, 'Esc 先解锁');
  assert.equal(hud.backHidden, false, '还在下钻');
  /* 再 Esc：退回主图 */
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, true, 'Esc 退出下钻');
  assert.equal(hud.dots.length, 3, '主图三轮');
  assert.equal(hud.bars >= 1, true, '微柱恢复');
  /* 单请求轮锁定走键盘（End 到最新轮 + Enter；turn_mixed 1 次请求——单请求轮点击/回车＝锁定） */
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'End');
  await press(b, 'Enter');
  hud = await b.evaluate(READ_HUD);
  assert.match(hud.label, /已锁定/, '单请求轮：Enter 锁定（不下钻）');
  assert.equal(hud.backHidden, true, '不进入下钻');
  await press(b, 'Escape');
});

test('V4.4 混合模型（合成信封走真实通道）：模型行多身份、混合轮比例环、单模型实心点、Lens 模型行', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  const now = Date.now();
  await roundTrip(b, domain, reply => {
    reply.perf.data = synthEnvelope(reply.perf.data.session_id, now);
  });
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.dots.length, 3);
  assert.ok(hud.prings >= 2, `混合轮画比例环（${hud.prings} 个环）`);
  /* 模型行＝图上出现过的全部模型（2026-12-11 用户要求：各轮模型不同时圆点代表谁要看得出）。
   * 所选轮 mix3 只有 Alpha，但 mix1/mix2 带 Beta——旧行为只列所选轮，Beta 的圆点就对不上号。 */
  assert.deepEqual(hud.modelsLine.map(m => m.text), ['Alpha', 'Beta'], '模型行列全图出现过的模型（按身份键排序）');
  for (const m of hud.modelsLine) assert.ok(m.bg && m.bg !== 'rgba(0, 0, 0, 0)', `身份色非空（${m.bg}）——调色板资产必须在`);
  assert.notEqual(hud.modelsLine[0].bg, hud.modelsLine[1].bg, '两个身份色不同');
  /* 色点与圆点同一份配色表：模型行里每个色，都能在主图圆点（或比例环分段）里找到 */
  const dotColors = await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root .zu-hud-plot .zu-hud-pt')].map(e => getComputedStyle(e).backgroundColor)
    .concat([...document.querySelectorAll('.zusage-tip-root .zu-hud-plot .zu-hud-pring circle')].map(e => getComputedStyle(e).stroke))`);
  for (const m of hud.modelsLine) assert.ok(dotColors.includes(m.bg), `模型行色 ${m.bg} 与圆点同源（圆点色：${dotColors.join(',')}）`);
  /* 色点与文字垂直居中（此前条目无样式，行内色点底边贴基线、看着偏下） */
  const aligned = await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root [data-zu-hud-f=modelsLine] .zu-hud-lg-i')].map(e => {
    const c = e.getBoundingClientRect(), d = e.querySelector('.zu-hud-dot').getBoundingClientRect();
    return { display: getComputedStyle(e).display, off: Math.abs((d.top + d.height / 2) - (c.top + c.height / 2)), text: e.textContent.trim() }; })`);
  for (const a of aligned) assert.ok(a.display === 'inline-flex' || a.display === 'flex', `模型条目横向排列（${a.display}）`);
  for (const a of aligned) assert.ok(a.off <= 1.5, `色点与文字垂直居中：${a.text} 偏差 ${a.off.toFixed(2)}px`);
  assert.equal(hud.prings >= 2, true, 'mix1/mix2 混合轮画比例环');
  /* 悬停多请求混合轮（mix2，3 请求）：Lens 展示轮内模型行与迷你图 */
  let chart = await center(b, '.zu-hud-chart');
  await mouse(b, 'mouseMoved', { x: chart.x, y: chart.y });
  await delay(350);
  chart = await center(b, '.zu-hud-chart');
  await mouse(b, 'mouseMoved', { x: chart.x - 60, y: chart.y });
  await delay(300);
  hud = await b.evaluate(READ_HUD);
  assert.ok(hud, 'Lens 悬停时浮层仍在');
  assert.match(hud.lensText, /次请求/, 'Lens 头部带本轮请求数');
  assert.equal(hud.lensMini, true, '轮内迷你图');
  await park(b);
});



test('V4.4 空态与旧信封回退：无轮如实说；旧主进程信封（无 turns）趋势空但不报错、耗时区如实', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain, reply => {
    const d = reply.perf.data;
    reply.perf.data = Object.assign({}, d, { turns: [], turn: null, buckets: { hours: [], days: [], truncated: false }, session: { requests: 0, turns: 0 } });
  });
  const hud = await b.evaluate(READ_HUD);
  assert.equal(hud.chartSvg, false, '无完成轮：不画图');
  assert.match(hud.chartCap, /暂无已完成的轮次/);
  assert.match(hud.hero, /—/, '主值 —');
  /* V4.1 信封（无 turns 数组、只有顶层 turn）：回退画 1 个真实轮点（R2-P2 兼容修复的正向钉） */
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain, reply => {
    const d = reply.perf.data;
    const legacy = Object.assign({}, d);
    delete legacy.turns; delete legacy.buckets;
    reply.perf.data = legacy;
  });
  const legacy = await b.evaluate(READ_HUD);
  assert.equal(legacy.enrich, 'ready');
  assert.equal(legacy.chartSvg, true, 'V4.1 信封：顶层 turn 回退成 1 个轮点');
  assert.equal(legacy.dots.length, 1, '单轮单点');
  assert.match(legacy.hero, /\d/, '主值＝该轮加权速度');
  /* 真·旧主进程（连 turn 都没有）：趋势空但耗时构成仍在（耗时区读同一回退） */
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain, reply => {
    const d = reply.perf.data;
    const bare = Object.assign({}, d);
    delete bare.turns; delete bare.buckets; bare.turn = null;
    reply.perf.data = bare;
  });
  const bare = await b.evaluate(READ_HUD);
  assert.equal(bare.chartSvg, false, '无任何轮数据：趋势如实为空');
  assert.match(bare.chartCap, /暂无已完成的轮次/);
  assert.equal(bare.overflowX, false);
});

test('V4.4 固定与收起：固定按钮、外点收起、Esc 收起（无选择时走既有收起链）；固定态宽度 560（与未固定同宽）', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  const pt = await openHud(b);
  await roundTrip(b, domain);
  await clickStable(b, '[data-zu-hud-act="pin"]');
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.pinned, true, '固定');
  assert.equal(hud.w, Math.min(560, hud.vw - 24), '固定态宽度 560（固定不再撑宽：未固定已是 560）');
  await clickStable(b, '[data-zu-hud-act="pin"]');   // 撑宽后按钮挪位，重取再点
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.pinned, false, '再点解除');
  await press(b, 'Escape');
  assert.equal(await b.evaluate(HUD_SHOWN), false, 'Esc 收起（无选择时走既有收起链）');
});

test('V4.4 精简主题：速率 chip 的悬停浮层也是 V4.4 HUD；洞察图标在场（与主浮层同一实现）', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true, theme: 'light' });
  /* 精简链的 chip：夹具的窗格 b 有 zu-speed chip 的精简形态（tps chip）——用 pane-a 的主链覆盖主场景，
   * 精简 chip 用例与旧版同一夹具（createCompactChipChain 的接线在旧用例里靠 CSS 类切换）——这里以主链为准。 */
  await openHud(b);
  await roundTrip(b, domain);
  const hud = await b.evaluate(READ_HUD);
  assert.equal(hud.insightHidden, false, '洞察图标在场（nativeContext 默认可用）');
  assert.equal(hud.tabCount, 4);
});

test('V4.4 热重载等价（真实二次注入 overlay.js）：新一代里方向键一步一格、点一下只下一次、Esc 只清一次——监听不随代际累积', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const gen1 = await b.evaluate('window.__zusageGen');
  // 与线上同序（inject-main.cjs 的热重载清理表达式原文）：先释放上一代、复位单例守卫，再整包重注入
  await b.evaluate(`(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup()}window.__zusageOverlay=false;})();`);
  await b.evaluate(fx.overlay);
  await b.waitFor(`window.__zusageGen === ${gen1 + 1} && document.querySelectorAll('.zusage-root').length === 2`, '新一代没有挂载', 400);
  await delay(300);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
  await delay(250);
  await openHud(b);
  await roundTrip(b, domain);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.dots.length, 3, '新一代照常画 3 个轮点');
  assert.equal(await b.evaluate(`document.querySelectorAll('.zusage-tip-root').length + ':' + document.querySelectorAll('.zusage-tip-root .zu-perf-hud').length`),
    (await b.evaluate(`document.querySelectorAll('.zusage-root').length`)) + ':1', '浮层根与条面数相同（上一代的在清理里移除），HUD 只有一份');
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'ArrowLeft');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.view, 'history', '方向键一步进历史（监听若挂两份会跳两步）');
  const sel1 = (await b.evaluate(READ_HUD)).dots.findIndex(d => d.sel);
  await press(b, 'ArrowLeft');
  const sel2 = (await b.evaluate(READ_HUD)).dots.findIndex(d => d.sel);
  assert.equal(sel2, sel1 - 1, '再按一步恰动一格');
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.view, 'state', 'Esc 只清一次选择（挂两份会清两次直接收浮层）');
  assert.equal(await b.evaluate(HUD_SHOWN), true, 'Esc 清选择不收浮层');
});

test('F01/F08 聚合档：触顶截断→样本均速/已统计/部分统计＋未读取桶不画点柱；overview 读取中底部仍画最近完成轮', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await click(b, await center(b, '[data-zu-hud-act="range-today"]'));
  /* 注入带覆盖状态的今天桶：0–13 时 uncovered（无行），14–23 时有真实数据（14 时 partial） */
  const fed = await roundTripOverview(b, domain, (r) => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.buckets) && d.buckets.length) {
      r.perf.coverage = { eligible: 30, total: 20000, truncated: true };
      const base = d.buckets[0].from_ms;
      d.buckets = Array.from({ length: 24 }, (_, i) => ({
        from_ms: base + i * 3600000, until_ms: base + (i + 1) * 3600000,
        requests: i < 14 ? 0 : 3, eligible: i < 14 ? 0 : 3,
        output_tokens: i < 14 ? 0 : 3000, gen_ms: i < 14 ? 0 : 30000,
        weighted_tps: i < 14 ? null : 100.0, ongoing: i === 23,
        cov: i < 14 ? 'uncovered' : (i === 14 ? 'partial' : 'complete') }));
    } });
  assert.equal(fed, true, 'overview 回包已喂回');
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.unit, '样本均速 t/s', '触顶截断：不把部分扫描冒充全窗口均速');
  assert.equal(hud.sideL, '已统计请求');
  assert.ok(/部分统计/.test(hud.scope), '标题行作用域标签如实标注部分统计');
  const geo = await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud');
    return { dots: h.querySelectorAll('.zu-hud-pt').length, bars: h.querySelectorAll('svg rect[data-zu-hud-bar]').length }; })()`);
  assert.equal(geo.dots, 10, '10 个未读取桶不画速度点');
  assert.equal(geo.bars, 10, '未读取桶不画伪造的零请求微柱');
  /* F08：overview 拉掉（loading）后底部仍画最近完成轮——完成轮数据独立于图表 */
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await click(b, await center(b, '[data-zu-hud-act="range-today"]'));
  await delay(500);
  hud = await b.evaluate(READ_HUD);
  assert.notEqual(hud.wall, '—', 'overview 读取中：最近完成轮耗时仍在（F08）');
  const emptyText = await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud');
    const e = h.querySelector('[data-zu-hud-f=body] .zu-hud-legend-seg span'); return e ? e.textContent : ''; })()`);
  assert.doesNotMatch(emptyText, /还没有已完成的轮次/, '有完成轮时不误报「还没有」');
});

test('F11/F12/F10 Lens：同速不同 TTFT 必换内容（详情签名缓存）；头部与迷你图首尾秒级时刻；顶边悬停完整入视口', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  /* 先喂一份 ttft_p50=900ms 的信封（tps 全部相同：主图几何签名不变） */
  await roundTrip(b, domain, (r) => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.turns)) for (const tn of d.turns) if (tn.ttft_p50 != null) tn.ttft_p50 = 900; });
  const multi = await b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = p.__zuHudChart; if (!c) return [];
    return c.pts.map(q => ({ x: q.x, reqs: q.turn ? q.turn.reqs : 0 })).filter(o => o.reqs > 1); })()`);
  assert.ok(multi.length >= 1, '夹具有多请求轮');
  const lensSeq = () => b.evaluate(`(() => { const p = document.querySelector('.zu-hud-chart .zu-hud-plot'); return p.__zuHudLensSeq | 0; })()`);
  /* 悬停贴线门（2026-12-12）：离折线超过 16px 不算悬停——所以悬停一律落在离横坐标最近的那个点上，dy 是离点的纵向偏移像素 */
  const hit = async (dx, dy = 0) => {
    await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
      const dots = [...plot.querySelectorAll('.zu-hud-pt')];
      let best = dots[0]; for (const d of dots) if (Math.abs(parseFloat(d.style.left) / 100 - ${dx}) < Math.abs(parseFloat(best.style.left) / 100 - ${dx})) best = d;
      plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + parseFloat(best.style.left) / 100 * r.width, clientY: r.top + parseFloat(best.style.top) / 100 * r.height + ${dy} })); })()`);
    await delay(260);
  };
  await hit(multi[0].x);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.lensShown, true);
  const seqA = await lensSeq();
  assert.ok(seqA > 0, 'Lens 已建');
  assert.match(hud.lensText, /\d{1,2}:\d{2}:\d{2}/, 'F12：Lens 头部是秒级时刻');
  assert.ok(/0\.9/.test(hud.lensText), 'TTFT 900ms 显示 0.9s；lensText=' + hud.lensText);
  /* 等 enrich TTL（10s）过期，帧泵自动刷新；喂「同速不同 TTFT」的新信封——
   * 主图几何签名完全不变，只有详情修订：旧（几何签名）缓存键会命中陈旧内容（F11 的 bug）。 */
  await delay(10600);
  await roundTrip(b, domain, (r) => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.turns)) for (const tn of d.turns) if (tn.ttft_p50 != null) tn.ttft_p50 = 2100; });
  await hit(multi[0].x);
  const seqB = await lensSeq();
  hud = await b.evaluate(READ_HUD);
  assert.ok(seqB > seqA, 'F11：同速不同 TTFT 换内容重建（详情签名）');
  assert.match(hud.lensText, /2\.1/, 'Lens 显示修订后的 TTFT（2.1s）');
  /* F10：指针贴着点上方（贴线门内）悬停——气泡完整入视口 */
  const leave = () => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot');
    plot.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); })()`);
  await leave(); await delay(260);
  await hit(0.5, -12);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.lensInView, true, '顶边悬停：Lens 候选评分后完整入视口');
});

/* 挨着折线才显示（2026-12-12 用户要求）：指针离折线上下超过约 16px 就不出气泡——气泡、竖准线、顶部大数字都回到最新一轮；
 * 回到线附近照常显示。点击与方向键不受影响，照旧按横坐标命中。 */
test('挨着折线才显示：离线远不出气泡并回到最新一轮；回到线附近重现；点击仍按横坐标命中', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const state = (px, py) => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect(); const c = plot.__zuHudChart;
    const l = document.querySelector('body > .zu-hud-lens');
    return { sel: c ? c.selIdx : -1, mode: c ? c.mode : '', shown: !!l && !l.hidden, selDot: !!plot.querySelector('.zu-hud-pt.zu-hud-pt-sel'),
      plot: { l: r.left, t: r.top, b: r.bottom },
      dots: [...plot.querySelectorAll('.zu-hud-pt')].map(e => ({ i: Number(e.getAttribute('data-zu-hud-i')), x: r.left + parseFloat(e.style.left) / 100 * r.width, y: r.top + parseFloat(e.style.top) / 100 * r.height })),
      hero: (h => h ? h.textContent : null)(document.querySelector('.zu-perf-hud [data-zu-hud-f=hero]')) }; })()`);
  const R = v => Math.round(v);
  const g0 = await state(2, 2);
  assert.ok(g0.dots.length >= 3, '夹具至少三个点 ' + JSON.stringify(g0.dots));
  const latest = g0.hero, H = g0.plot.b - g0.plot.t;
  /* 每个点：在线下方够远处（图太高就改成上方够远处）停一次 */
  let at = await center(b, CELL);
  for (const d of g0.dots) {
    const far = d.y - g0.plot.t > H / 2 + 20 ? { x: R(d.x), y: R(g0.plot.t + 8) } : { x: R(d.x), y: R(g0.plot.b - 8) };
    assert.ok(Math.abs(far.y - d.y) > 30, '前提：落点离折线超过 30px ' + JSON.stringify({ far, d }));
    await glide(b, at, far); at = far; await delay(150);
    let g = await state(far.x, far.y);
    assert.equal(g.shown, false, '离线远：不出气泡 ' + JSON.stringify({ far, d }));
    assert.equal(g.selDot, g0.selDot, '离线远：选中态回到没悬停时 ' + JSON.stringify({ sel: g.sel, sel0: g0.sel }));
    assert.equal(g.sel, g0.sel, '离线远：命中回到没悬停时');
    assert.equal(g.hero, latest, '离线远：顶部大数字回到最新一轮');
    const below = far.y > d.y, off = below ? -12 : 12;   // 回到线的另一侧 12px（带内）；那一侧出绘图区就回到远落点这一侧
    const near = { x: R(d.x), y: R(d.y + (d.y + off >= g0.plot.t + 2 && d.y + off <= g0.plot.b - 2 ? off : -off)) };
    await glide(b, at, near); at = near; await delay(150);
    g = await state(near.x, near.y);
    assert.equal(g.shown, true, '回到线附近：气泡重现 ' + JSON.stringify({ near, d }));
    assert.equal(g.sel, d.i, '回到线附近：命中所述点');
  }
  /* 两点之间：按线段上的高度算远近（不是只看点的高度）。取高度差最大的一段，在线段中点上停一次 */
  let seg = null;
  for (let k = 1; k < g0.dots.length; k++) if (g0.dots[k].x > g0.dots[k - 1].x + 4 && Math.abs(g0.dots[k].y - g0.dots[k - 1].y) > 40 && (!seg || Math.abs(g0.dots[k].y - g0.dots[k - 1].y) > Math.abs(seg[1].y - seg[0].y))) seg = [g0.dots[k - 1], g0.dots[k]];
  if (!seg) t.diagnostic('夹具没有高度差超过 40px 的一段，线段中点检查跳过 ' + JSON.stringify(g0.dots));
  else {
    const midY = (seg[0].y + seg[1].y) / 2, mid = { x: R((seg[0].x + seg[1].x) / 2), y: R(midY) };
    assert.ok(Math.abs(midY - seg[0].y) > 16 && Math.abs(midY - seg[1].y) > 16, '前提：线段中点离两个端点都超过 16px');
    await glide(b, at, mid); at = mid; await delay(150);
    const gs = await state(mid.x, mid.y);
    assert.equal(gs.shown, true, '线段中点上：贴着线，出气泡 ' + JSON.stringify({ mid, seg }));
    const away = { x: mid.x, y: R(midY + 30 <= g0.plot.b - 2 ? midY + 30 : midY - 30) };
    assert.ok(Math.abs(away.y - midY) > 16, '前提：偏离点离线段超过 16px');
    await glide(b, at, away); at = away; await delay(150);
    const ga = await state(away.x, away.y);
    assert.equal(ga.shown, false, '线段中点下方 30px：离线远，不出气泡 ' + JSON.stringify({ away, mid }));
  }
  /* 点击不看离线远近：照旧按横坐标命中那一列（单请求轮＝锁定它，多请求轮＝下钻） */
  const d = g0.dots[0], far = { x: R(d.x), y: R(d.y - g0.plot.t > H / 2 + 20 ? g0.plot.t + 8 : g0.plot.b - 8) };
  await glide(b, at, far); await delay(150);
  await click(b, far); await delay(200);
  const g = await state(far.x, far.y);
  assert.ok(g.mode === 'drill' || g.sel === d.i, '离线远点击：仍按横坐标命中那一列 ' + JSON.stringify({ mode: g.mode, sel: g.sel, want: d.i }));
});

/* 气泡定位（真实指针）：首选所述点正上方。2026-12-11 用户反馈——点贴着窗口右缘时，旧候选评分把气泡放到点的
 * 左侧，压住左边的邻点没法选。两件事只有真实指针才验得了：气泡永不压在指针上（压住＝绘图区收不到 pointermove、
 * 悬停冻住）；指针从绘图区上移进气泡不断悬停、可点（v761 可停留可点击）。 */
test('气泡定位（真实指针）：首选所述点正上方——点贴窗口右缘也横移不跳侧、邻点不被压；指针永不被气泡压住；上移进气泡不断悬停可点；窗口太矮退回候选评分', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  /* 单窗格挪到视口右侧：绘图区右端贴近窗口右缘——正是用户截图里的场景（气泡居中放必出界） */
  await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const geom = (px, py) => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect(); const c = plot.__zuHudChart;
    const l = document.querySelector('body > .zu-hud-lens'); const on = !!l && !l.hidden; const lr = on ? l.getBoundingClientRect() : null;
    const under = document.elementFromPoint(${px}, ${py}); const selDot = plot.querySelector('.zu-hud-pt.zu-hud-pt-sel'); const dr = selDot ? selDot.getBoundingClientRect() : null;
    return { sel: c ? c.selIdx : -1, plot: { l: r.left, t: r.top, r: r.right, b: r.bottom },
      dots: [...plot.querySelectorAll('.zu-hud-pt')].map(e => ({ i: Number(e.getAttribute('data-zu-hud-i')), x: r.left + parseFloat(e.style.left) / 100 * r.width, y: r.top + parseFloat(e.style.top) / 100 * r.height })),
      shown: on, tail: on ? l.classList.contains('zu-hud-lens-tail') : false, lens: lr ? { l: lr.left, t: lr.top, r: lr.right, b: lr.bottom } : null,
      dot: dr ? { x: dr.left + dr.width / 2, y: dr.top + dr.height / 2 } : null, free: !!under && plot.contains(under), vw: innerWidth, vh: innerHeight }; })()`);
  const g0 = await geom(2, 2);
  assert.ok(g0.dots.length >= 3, '夹具至少三个点 ' + JSON.stringify(g0.dots));
  assert.ok(g0.plot.r > g0.vw - 80, '前提：绘图区右端贴近窗口右缘（右缘 ' + g0.plot.r + '/' + g0.vw + '）');
  let at = await center(b, CELL);   // 从速度格出发：真实指针一路留在浮层里，浮层不收
  const shownAt = (g, i, tag) => {
    assert.equal(g.sel, i, tag + '：命中第 ' + i + ' 点 ' + JSON.stringify(g));
    assert.equal(g.shown, true, tag + '：气泡显示');
    assert.ok(g.lens.b <= g.dot.y - 10 + 0.6, tag + '：气泡在点上方（不压所述点）');
  };
  const check = (g, i, tg, tag) => {   // 横移换列之后：气泡按新点重摆
    shownAt(g, i, tag);
    assert.equal(g.free, true, tag + '：气泡让开指针（压住又不跟手＝选不了别的点）');
    assert.ok(g.lens.b <= Math.min(g.dot.y, tg.y) - 10 + 0.6, tag + '：气泡在点与指针里较高者的上方 ' + JSON.stringify({ lens: g.lens, dot: g.dot, ptr: tg, plot: g.plot, tail: g.tail }));
    assert.ok(g.lens.l <= g.dot.x && g.lens.r >= g.dot.x, tag + '：气泡横向罩着所述点');
    assert.ok(g.lens.l >= 7.5 && g.lens.t >= 7.5 && g.lens.r <= g.vw - 7.5 && g.lens.b <= g.vh - 7.5, tag + '：气泡完整入视口');
    const covered = g.dots.filter(d => d.i !== i && d.x > g.lens.l && d.x < g.lens.r && d.y > g.lens.t && d.y < g.lens.b).map(d => d.i);
    assert.deepEqual(covered, [], tag + '：别的点没被气泡压住');
  };
  /* 最右点贴着窗口右缘（用户截图场景）。指针贴着线走（悬停贴线门内）：最右 → 右二 → 最左 → 最右，
   * 每个点在线上方 12px、下方 12px 各停一次。命中必须跟着换，气泡跟着走、让开指针、不压别的点
   * （用户报的「左边的点被压住选不了」）。 */
  const R = v => Math.round(v);   // 真实指针坐标一律取整（mouse 辅助同款），期望值与派发值同口径
  const n = g0.dots.length;
  for (const dy of [-12, 12]) {
    for (const i of [n - 1, n - 2, 0, n - 1]) {
      const tg = { x: R(g0.dots[i].x), y: R(g0.dots[i].y + dy) };
      if (tg.y < g0.plot.t + 2 || tg.y > g0.plot.b - 2) continue;   // 最左的点贴着图顶：上方 12px 已出绘图区，那不是悬停
      await glide(b, at, tg); at = tg; await delay(200);
      check(await geom(tg.x, tg.y), i, tg, `点 ${i} ${dy < 0 ? '上' : '下'}方 12px`);
    }
  }
  /* 移出折线范围：指针在气泡上时向上离开气泡、进卡面空白（不在绘图区也不在气泡上）→ 气泡收起（2026-12-11 用户要求） */
  let g = await geom(at.x, at.y);
  const lc = { x: R((g.lens.l + g.lens.r) / 2), y: R((g.lens.t + g.lens.b) / 2) };
  await glide(b, at, lc); await delay(240);
  g = await geom(lc.x, lc.y);
  assert.equal(g.shown, true, '前提：指针在气泡上 ' + JSON.stringify({ lc, lens: g.lens }));
  /* 目标＝卡片内、气泡外、绘图区外（标题行那条高度）。气泡可能横向盖住大半张卡：气泡左缘离卡左缘够远就取气泡左侧，
     否则取气泡右侧（仍要在卡内）。落在卡片外面会把整个浮层收掉，那就不是在测气泡了。 */
  const out2 = await b.evaluate(`(() => { const tip = document.querySelector('.zusage-tip-root').getBoundingClientRect(); const lens = document.querySelector('body > .zu-hud-lens').getBoundingClientRect();
    const ctl = document.querySelector('[data-zu-hud-f=ctlsTitle]').getBoundingClientRect(); const y = ctl.top + ctl.height / 2;
    const x = (lens.left - tip.left >= 36) ? lens.left - 20 : Math.min(lens.right + 20, tip.right - 14);
    return { x: Math.round(x), y: Math.round(y) }; })()`);
  /* 一步跳出气泡左缘（2026-12-14 起气泡不跟手换列，出气泡更容易；仍一步直达目标避免滑移路径扫过绘图区） */
  await mouse(b, 'mouseMoved', { x: out2.x, y: lc.y }); await delay(120);
  await mouse(b, 'mouseMoved', { x: out2.x, y: out2.y }); await delay(320);
  g = await geom(out2.x, out2.y);
  assert.equal(g.shown, false, '移出折线范围（卡面空白）：气泡收起 ' + JSON.stringify({ at: out2, lens: g.lens, sel: g.sel }));
  assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层本身还开着（目标在卡片内）');
  /* 回到折线上：气泡照常重现 */
  const back2 = { x: R(g0.dots[n - 2].x), y: R(g0.dots[n - 2].y) };
  await glide(b, out2, back2); await delay(240);
  g = await geom(back2.x, back2.y);
  assert.equal(g.shown, true, '回到折线上：气泡重现');
  /* 贴图顶：从图左侧（Y 轴刻度列）横进绘图区顶边 3px 处——气泡底边高过绘图区顶边，挂 10px 透明尾巴把两者接上；
   * 指针一路上移穿尾巴进气泡，悬停不断，点气泡＝点当前所述点 */
  const top = { x: R(g0.dots[0].x), y: R(g0.plot.t + 3) }, side = { x: R(g0.plot.l - 14), y: top.y };
  await glide(b, at, side); at = side; await delay(200);
  await glide(b, at, top); at = top; await delay(200);
  g = await geom(top.x, top.y);
  check(g, 0, top, '贴图顶横入');
  assert.equal(g.tail, true, '气泡底边高过绘图区顶边 → 挂透明尾巴 ' + JSON.stringify({ lens: g.lens, plot: g.plot }));
  const into = { x: R((g.lens.l + g.lens.r) / 2), y: R((g.lens.t + g.lens.b) / 2) };
  for (let k = 1; k <= 40; k++) { await mouse(b, 'mouseMoved', { x: top.x + (into.x - top.x) * k / 40, y: top.y + (into.y - top.y) * k / 40 }); await delay(25); }
  await delay(150);
  g = await geom(into.x, into.y);
  assert.equal(g.shown, true, '指针移进气泡：悬停保持、气泡不收 ' + JSON.stringify(g));
  assert.equal(g.sel, 0, '移进气泡后仍是刚才那个点');
  await click(b, into);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, false, '点气泡＝点当前所述点（最旧轮 3 次请求 → 下钻）');
  /* （不在这里按 Esc：点气泡不夺焦点，图表没聚焦时 Esc 走全局关浮层，是既有行为；下钻的 Esc 分层由上面的下钻用例验） */
  /* 气泡上横移不再换点（2026-12-14 用户定：气泡下面的折线不跟着动）。斜着去够点仍从下方进气泡，
   * 悬停保持；换点只由绘图区 pointermove 与键盘驱动。 */
  await park(b);
  await openHud(b);
  const g2 = await geom(2, 2);
  at = await center(b, CELL);
  await glide(b, at, { x: R(g2.plot.l - 14), y: R(g2.plot.t + 3) }); at = { x: R(g2.plot.l - 14), y: R(g2.plot.t + 3) }; await delay(80);
  await glide(b, at, { x: R(g2.dots[0].x), y: at.y }); at = { x: R(g2.dots[0].x), y: at.y }; await delay(200);
  g = await geom(at.x, at.y);
  shownAt(g, 0, '重开：贴图顶横入');
  const onLens = { x: R((g.lens.l + g.lens.r) / 2), y: R((g.lens.t + g.lens.b) / 2) };
  for (let k = 1; k <= 40; k++) { await mouse(b, 'mouseMoved', { x: at.x + (onLens.x - at.x) * k / 40, y: at.y + (onLens.y - at.y) * k / 40 }); await delay(25); }
  await delay(150);
  shownAt(await geom(onLens.x, onLens.y), 0, '压上气泡');
  /* 键盘换点把气泡从静止指针下挪走：补发的 pointerleave 不收（600ms 内有键盘操作，v761 语义） */
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'ArrowRight');
  await delay(240);
  g = await geom(onLens.x, onLens.y);
  assert.equal(g.shown, true, '键盘换点挪走气泡：静止指针处的合成 pointerleave 不收气泡 ' + JSON.stringify(g));
  assert.equal(g.sel, 1, '方向键已换到请求 1');
  /* 在气泡上横移到「点 0 的列」（分界线左侧、仍在气泡内）：命中不变（气泡上不换点）。
   * 旧实现（气泡上跟手换点）会在这里换到点 0——本断言就是锁这个差异的。
   * 基准用「当前气泡」的中心——ArrowRight 后气泡已挪到点 1 上方，旧中心可能已在气泡外。 */
  const lensNow = { x: R((g.lens.l + g.lens.r) / 2), y: R((g.lens.t + g.lens.b) / 2) };
  const bound = R((g2.dots[0].x + g2.dots[1].x) / 2), cross = { x: R(Math.max(g.lens.l + 8, bound - 12)), y: lensNow.y };
  assert.ok(cross.x < bound, '前提：落点在 0/1 分界左侧（' + cross.x + ' < ' + bound + '），旧实现会换到点 0');
  assert.ok(g.lens.l <= cross.x && cross.x <= g.lens.r, '前提：落点在气泡横向范围内（' + cross.x + ' ∈ [' + g.lens.l + ',' + g.lens.r + ']）');
  await glide(b, lensNow, cross); await delay(200);
  g = await geom(cross.x, cross.y);
  assert.equal(g.sel, 1, '在气泡上横移到点 0 列：命中不变（不跟随指针换点）' + JSON.stringify({ sel: g.sel, shown: g.shown }));
  assert.equal(g.shown, true, '气泡仍显示');
  await glide(b, cross, lensNow); await delay(200);
  g = await geom(lensNow.x, lensNow.y);
  assert.equal(g.sel, 1, '在气泡上横移回中心：命中仍不变');
  /* 移出折线范围（从气泡上缘进卡面空白，不在绘图区也不在气泡上）：气泡收起（2026-12-11 用户要求） */
  const out = { x: cross.x, y: R(g.lens.t - 24) };
  await glide(b, cross, out); await delay(320);
  g = await geom(out.x, out.y);
  assert.equal(g.shown, false, '移出折线范围（卡面空白）：气泡收起 ' + JSON.stringify({ at: out, lens: g.lens, sel: g.sel }));
  /* 回到折线上：气泡照常重现 */
  const back = { x: R(g.dots[1].x), y: R(g.dots[1].y) };   // 落在点上：离折线远的落点按新规则不出气泡
  await glide(b, out, back); await delay(240);
  g = await geom(back.x, back.y);
  assert.equal(g.shown, true, '回到折线上：气泡重现');
  /* 窗口太矮：上方放不下 → 退回候选评分（下/左/右），气泡仍完整入视口、仍不压指针 */
  await park(b);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 430, deviceScaleFactor: 1, mobile: false });
  await b.evaluate(`document.getElementById('pane-a').style.top = '282px'; true`);   // 夹具窗格写死 top:500px，矮窗口里先挪回视口底部
  await delay(300);
  await openHud(b);
  const g1 = await geom(2, 2);
  assert.ok(g1.dots.length >= 3, '矮窗口里图已画 ' + JSON.stringify(g1.plot));
  /* 悬停带迷你图的最左点（气泡最高）：先斜着到达，再同高度横移到右二、横移回来 */
  /* 两点高度差不大就取中间高度（同一高度横移，验气泡跟手不跳侧）；差得多就各落在各的点上——离折线远的落点按规则不出气泡 */
  const y2 = R(Math.abs(g1.dots[0].y - g1.dots[1].y) <= 20 ? (g1.dots[0].y + g1.dots[1].y) / 2 : g1.dots[0].y);
  at = await center(b, CELL);
  for (const i of [0, 1, 0]) {
    const tg = { x: R(g1.dots[i].x), y: Math.abs(g1.dots[0].y - g1.dots[1].y) <= 20 ? y2 : R(g1.dots[i].y) };
    await glide(b, at, tg); at = tg; await delay(200);
    g = await geom(tg.x, tg.y);
    assert.equal(g.sel, i, '矮窗口：命中'); assert.equal(g.shown, true, '矮窗口：气泡显示');
  }
  assert.equal(g.free, true, '矮窗口：气泡没压在指针上 ' + JSON.stringify(g));
  assert.ok(g.lens.l >= 7.5 && g.lens.t >= 7.5 && g.lens.r <= g.vw - 7.5 && g.lens.b <= g.vh - 7.5, '矮窗口：气泡完整入视口 ' + JSON.stringify(g));
  const fitsAbove = Math.min(g.dot.y, at.y) - 10 - (g.lens.b - g.lens.t) >= 8;
  assert.equal(fitsAbove, false, '矮窗口前提：这个气泡在点上方放不下 ' + JSON.stringify(g));
  assert.ok(g.lens.b > g.dot.y - 10, '矮窗口：上方放不下 → 退回候选评分（不再硬放点上方）');
});

/* 没有速度数值的轮在图上完全不出现（2026-12-11 用户要求）：不画圆点、不出时间刻度、不画微柱、不接虚线，
 * 也不参与悬停（落到它那一列时取横向上最近的有数值的点）。数据层照旧保留——顶部仍如实讲最新一轮。 */
test('趋势图：没有速度数值的轮不画圆点/时间刻度/微柱，不接虚线，悬停落到最近的有效点', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  /* 每个场景重开一局：回包之后 HUD 有一段缓存期，同一局里再改写的回包不会生效 */
  const fresh = async (nullIds, speeds) => {
    await load(b, { frame, hostTheme: true });
    await openHud(b);
    await roundTrip(b, domain, nullIds || speeds ? reply => {
      reply.perf.data = synthEnvelope(reply.perf.data.session_id, Date.now());
      for (const tn of reply.perf.data.turns) if (nullIds && nullIds.includes(tn.turn_id)) { tn.weighted_tps = null; tn.min_tps = null; tn.max_tps = null; }
      /* speeds 按轮序给速度；给 null 的那一轮当作没有速度 */
      if (speeds) reply.perf.data.turns.forEach((tn, i) => {
        if (speeds[i] === null) { tn.weighted_tps = null; tn.min_tps = null; tn.max_tps = null; }
        else if (speeds[i] != null) { tn.weighted_tps = speeds[i]; tn.min_tps = speeds[i]; tn.max_tps = speeds[i]; }
      });
    } : undefined);
    return b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const svg = plot.querySelector('svg'); const c = plot.__zuHudChart;
      const gaps = svg.querySelectorAll('path[data-zu-hud-gap]').length;
      const cx = e => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
      return { n: c.n, mode: c.mode, ys: c.pts.map(q => q.y), dots: [...plot.querySelectorAll('.zu-hud-pt')].map(e => Number(e.getAttribute('data-zu-hud-i'))),
        dotXs: [...plot.querySelectorAll('.zu-hud-pt')].map(cx),
        ticks: [...(plot.__zuHudAxXs ? plot.__zuHudAxXs.children : [])].map(e => e.textContent), tickXs: [...(plot.__zuHudAxXs ? plot.__zuHudAxXs.children : [])].map(cx),
        bars: svg.querySelectorAll('rect[data-zu-hud-bar]').length, gaps,
        hero: document.querySelector('[data-zu-hud-f=hero]').textContent, prings: plot.querySelectorAll('.zu-hud-pring').length }; })()`);
  };
  /* 留下来的每一枚刻度都要落在它自己那一轮的圆点正下方（刻度被拽到图的两边时，读到的时刻对不上点） */
  const ticksUnderDots = (g, tag) => {
    assert.equal(g.ticks.length, g.dots.length, tag + '：有速度的轮各一枚刻度 ' + JSON.stringify(g.ticks));
    g.tickXs.forEach((x, k) => assert.ok(g.dotXs.some(dx => Math.abs(dx - x) <= 3), tag + '：第 ' + k + ' 枚刻度（' + g.ticks[k] + '，横向 ' + x.toFixed(1) + '）落在某个圆点正下方 ' + JSON.stringify(g.dotXs.map(v => v.toFixed(1)))));
  };
  let g = await fresh();   // 真实夹具：三轮都有速度
  assert.deepEqual([g.n, g.dots.length, g.bars > 0, g.gaps], [3, 3, true, 0], '全部有数值：三点、有微柱、无虚线');
  assert.equal(g.ticks.length, 3, '三个时间刻度');
  /* 最旧一轮（mix1，3 次请求）没有速度：图上只剩后两轮 */
  g = await fresh(['mix1']);
  assert.equal(g.n, 3, '数据层仍保留三轮');
  assert.deepEqual(g.ys[0], null, '前提：第一轮没有速度');
  assert.deepEqual(g.dots, [1, 2], '没有数值的轮不画圆点（只画第 2、3 轮）');
  assert.deepEqual(g.ticks.length, 2, '没有数值的轮不出时间刻度 ' + JSON.stringify(g.ticks));
  ticksUnderDots(g, '最旧一轮没有数值');
  assert.equal(g.bars, 2, '没有数值的轮不画微柱');
  assert.equal(g.gaps, 0, '不接虚线');
  assert.equal(g.prings, 1, '比例环同样只画有数值的轮（mix1 是混合轮、它的环不画；mix2 的环照画）');
  /* 三轮速度各不相同、最旧一轮没有数值（按轮序 — / 40 / 200）：
   * 真实指针停在那段线的最左端、贴着真实线的高度。命中取最近的有效点（第 2 轮），气泡照出——
   * 没数值的点不算线上的点（它没有高度）：若把它也当成线上的点，它会被摆到图的正中，这里离那条假想的线约 29px，就永远出不了气泡 */
  g = await fresh(['mix1'], [null, 40, 200]);
  assert.deepEqual(g.ys, [null, 40, 200], '前提：第一轮没有速度，后两轮一低一高 ' + JSON.stringify(g.ys));
  const tg = await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
    const d = plot.querySelector('.zu-hud-pt[data-zu-hud-i="1"]').getBoundingClientRect(); const dy = d.top + d.height / 2;
    return { x: Math.round(r.left + 1), y: Math.round(dy), mid: r.top + 0.5 * r.height }; })()`);
  assert.ok(Math.abs(tg.mid - tg.y) > 20, '前提：有效点离图正中超过 20px（带宽 16px 之外）' + JSON.stringify(tg));
  await glide(b, await center(b, CELL), tg); await delay(200);
  const sel = await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = plot.__zuHudChart;
    return { sel: c.selIdx, shown: !document.querySelector('body > .zu-hud-lens').hidden, selDots: plot.querySelectorAll('.zu-hud-pt.zu-hud-pt-sel').length, hero: document.querySelector('[data-zu-hud-f=hero]').textContent }; })()`);
  assert.equal(sel.sel, 1, '停在那段线最左端：命中第 2 轮（最近的有效点）' + JSON.stringify(sel));
  assert.equal(sel.shown, true, '挨着有效点：气泡照出 ' + JSON.stringify(sel));
  assert.equal(sel.selDots, 1, '选中的是一个真实画出来的圆点');
  assert.equal(sel.hero, '40.0', '主值是所选轮的速度');
  /* 方向键与鼠标同一口径：迈过没有速度的轮（图上什么都没画），不停在看不见的点上 */
  const selIdx = () => b.evaluate(`[...document.querySelectorAll('.zu-perf-hud .zu-hud-pt.zu-hud-pt-sel')].map(e => Number(e.getAttribute('data-zu-hud-i')))`);
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'Home'); await delay(200);
  assert.deepEqual(await selIdx(), [1], 'Home：最旧一轮没有速度 → 停在第一个有速度的轮');
  await press(b, 'ArrowLeft'); await delay(200);
  assert.deepEqual(await selIdx(), [1], '再往左没有有速度的轮：不动');
  await press(b, 'End'); await delay(200);
  assert.deepEqual(await selIdx(), [2], 'End：最新一轮');
  /* 最新一轮没有速度：留下的尾枚刻度落在它自己那一轮的圆点下方，不再被拽到图的右缘 */
  g = await fresh(null, [50, 80, null]);
  assert.deepEqual(g.ys, [50, 80, null], '前提：最新一轮没有速度 ' + JSON.stringify(g.ys));
  assert.deepEqual(g.dots, [0, 1], '只画前两轮');
  ticksUnderDots(g, '最新一轮没有速度');
  assert.ok(Math.abs(g.tickXs[1] - g.dotXs[1]) <= 3, '尾枚刻度在中间那轮的圆点下方，不在图的右缘（' + g.tickXs[1].toFixed(1) + ' vs 圆点 ' + g.dotXs[1].toFixed(1) + '）');
});

/* 可停留要能跨周期拍（2026-12-13 第一轮审查）：指针不动时周期帧重算，气泡不能跳走——跳走会随即被当成「移出折线
 * 范围」收起，「可停留」就只能停一个周期。2026-12-14 起气泡上移动的语义是「不换点、只让开」：真鼠标探进气泡的
 * 路径上，气泡被抬到指针上方 10px、指针落回绘图区，「指针停在气泡上」不再是稳定态（点贴图顶挂了透明尾巴、或键盘
 * 换点把气泡铺到静止指针下时，指针仍能停在气泡上——那是别的形态，不在这条用例里）。所以这里钉的是让开之后的静止：
 * 同一列内竖直探进气泡不换点、气泡让开不压指针；此后指针不动，连过三个周期拍气泡不跳不走；
 * 真鼠标走进卡面空白照旧收。600ms 守卫（只挡换点的键引出的合成离开、与换点无关的键不该武装）用真鼠标探入
 * 够不着，由 tests/overlay-hud-core.test.cjs 的守卫用例覆盖。 */
test('气泡可停留跨周期拍：竖直探进气泡不换点、气泡让开不压指针；指针不动连过三个周期拍不跳不走；真鼠标走进卡面空白就收', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const look = (px, py) => b.evaluate(`(() => { const l = document.querySelector('body > .zu-hud-lens'); const on = !!l && !l.hidden; const r = on ? l.getBoundingClientRect() : null;
    const under = document.elementFromPoint(${px}, ${py});
    return { shown: on, lens: r ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null, onLens: !!(under && under.closest && under.closest('.zu-hud-lens')),
      onPlot: !!(under && under.closest && under.closest('.zu-hud-plot')),
      hero: document.querySelector('.zu-perf-hud [data-zu-hud-f=hero]').textContent,
      sel: document.querySelector('.zu-hud-chart .zu-hud-plot').__zuHudChart.selIdx }; })()`);
  const latest = (await look(2, 2)).hero;
  let at = await center(b, CELL);
  const dot = await b.evaluate(`(() => { const d = document.querySelector('.zu-hud-pt[data-zu-hud-i="1"]').getBoundingClientRect(); return { x: Math.round(d.left + d.width / 2), y: Math.round(d.top + d.height / 2) }; })()`);
  await glide(b, at, dot); at = dot; await delay(200);
  let g = await look(dot.x, dot.y);
  assert.equal(g.sel, 1, '前提：停在中间那个点上');
  assert.equal(g.shown, true, '前提：气泡已出');
  assert.ok(g.lens.l <= dot.x && g.lens.r >= dot.x, '前提：气泡横向罩着所述点，竖直上移不用跨列 ' + JSON.stringify({ dot, lens: g.lens }));
  /* 夹具的几何前提：下面的「让开 10px」只在气泡底边落在绘图区内、且上方放得下一个气泡时成立——点贴图顶时
   * 气泡挂透明尾巴、被钳住不动；上方放不下会改走候选评分。那两种形态下让开量不是 10px，本用例测不了。 */
  const plotTop = await b.evaluate(`document.querySelector('.zu-hud-chart .zu-hud-plot').getBoundingClientRect().top`);
  assert.ok(g.lens.b >= plotTop + 0.6, '夹具几何前提：气泡底边在绘图区内，没挂透明尾巴 ' + JSON.stringify({ lens: g.lens, plotTop }));
  assert.ok(g.lens.t - 14 >= 8, '夹具几何前提：让开 14px 之后气泡顶端还在视口安全边距内 ' + JSON.stringify({ lens: g.lens }));
  /* 从点竖直上移、探进气泡底边内 4px：横坐标不动，不跨列；气泡上的 pointermove 让气泡抬到指针上方，指针落回绘图区。
   * 旧写法斜着滑向气泡中心，会先横着跨进下一列。 */
  const probe = { x: dot.x, y: Math.round(g.lens.b) - 4 };
  await mouse(b, 'mouseMoved', probe); await delay(260);   // 让开之后的 300ms 内不重锚，等它过去
  g = await look(probe.x, probe.y);
  assert.equal(g.shown, true, '探进气泡后气泡还显示 ' + JSON.stringify(g));
  assert.equal(g.sel, 1, '气泡上移动不换点');
  assert.equal(g.onPlot, true, '气泡让开：指针落回绘图区，没被气泡压住 ' + JSON.stringify(g));
  assert.ok(g.lens.b <= probe.y - 10 + 0.6, '气泡底边抬到指针上方 10px ' + JSON.stringify({ lens: g.lens, probe }));
  const resting = g.lens;
  for (let k = 0; k < 3; k++) {   // 三个周期帧
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
    await delay(300);
    g = await look(probe.x, probe.y);
    assert.equal(g.shown, true, '第 ' + (k + 1) + ' 帧：气泡还在 ' + JSON.stringify(g));
    assert.equal(g.sel, 1, '第 ' + (k + 1) + ' 帧：仍在讲悬停的那一轮');
    assert.ok(Math.abs(g.lens.l - resting.l) < 0.6 && Math.abs(g.lens.t - resting.t) < 0.6 && Math.abs(g.lens.b - resting.b) < 0.6,
      '第 ' + (k + 1) + ' 帧：气泡没跳走 ' + JSON.stringify({ now: g.lens, was: resting }));
    assert.equal(g.onPlot, true, '第 ' + (k + 1) + ' 帧：气泡没回来压住指针');
    assert.equal(g.hero, '100.0', '第 ' + (k + 1) + ' 帧：顶部大数字仍是悬停的那一轮');
  }
  /* 真鼠标一步走进卡面空白（卡片内、气泡外、绘图区外）：气泡收起。一步直达，滑移路径会扫过绘图区。 */
  const out = await b.evaluate(`(() => { const tip = document.querySelector('.zusage-tip-root').getBoundingClientRect(); const lens = document.querySelector('body > .zu-hud-lens').getBoundingClientRect();
    const ctl = document.querySelector('[data-zu-hud-f=ctlsTitle]').getBoundingClientRect(); const y = ctl.top + ctl.height / 2;
    const x = (lens.left - tip.left >= 36) ? lens.left - 20 : Math.min(lens.right + 20, tip.right - 14);   // 卡片内、气泡外
    return { x: Math.round(x), y: Math.round(y) }; })()`);
  await mouse(b, 'mouseMoved', out); await delay(300);
  g = await look(out.x, out.y);
  assert.equal(g.onLens, false, '前提：指针已不在气泡上');
  assert.equal(g.onPlot, false, '前提：指针已不在绘图区');
  assert.equal(g.shown, false, '从气泡旁边走进卡面空白：气泡收起 ' + JSON.stringify(g));
  assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层本身还开着');
  assert.equal(g.hero, latest, '顶部大数字回到最新一轮');
  assert.equal(g.sel, 2, '命中回到最新一轮');
});

/* 三种气泡同一套规则（2026-12-11 用户要求）：头部时间统一全格式；汇总气泡也带模型行与迷你折线图
 * （内核随桶带 models 与桶内细分速度序列 samples）。回包经真实域通道喂回，内容为合成桶（手算）。 */
test('汇总气泡：头部全格式时间、模型行、桶内细分迷你图；旧信封（无 models/samples）不出这两块；单次请求气泡头部也是全格式', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await click(b, await center(b, '[data-zu-hud-act="range-7d"]'));
  /* 三个日桶：0＝单模型带 4 个小时点；1＝双模型带 3 个点（含一个 5 位速度，验证不截断）；2＝有速度但无细分（旧内核形态） */
  const DAY = 86400000, T0 = Date.UTC(2026, 11, 9) - 8 * 3600000;   // 本地 2026-12-09 00:00（东八区）
  let fed = await roundTripOverview(b, domain, r => { const d = r && r.perf && r.perf.data;
    if (d && Array.isArray(d.buckets) && d.buckets.length) {
      d.buckets = [
        { from_ms: T0, until_ms: T0 + DAY, requests: 40, eligible: 40, output_tokens: 40000, gen_ms: 400000, weighted_tps: 100.0, cov: 'complete',
          models: [{ provider_id: 'p', model_id: 'Solo', n: 40 }],
          samples: [{ from_ms: T0 + 2 * 3600000, weighted_tps: 90.5 }, { from_ms: T0 + 5 * 3600000, weighted_tps: 120.0 }, { from_ms: T0 + 9 * 3600000, weighted_tps: 12345.6 }, { from_ms: T0 + 20 * 3600000, weighted_tps: 80.0 }] },
        { from_ms: T0 + DAY, until_ms: T0 + 2 * DAY, requests: 30, eligible: 30, output_tokens: 45000, gen_ms: 300000, weighted_tps: 150.0, cov: 'complete',
          models: [{ provider_id: 'p', model_id: 'Alpha', n: 20 }, { provider_id: 'p', model_id: 'Beta', n: 8 }], models_other_n: 2,
          samples: [{ from_ms: T0 + DAY, weighted_tps: 140.0 }, { from_ms: T0 + DAY + 6 * 3600000, weighted_tps: 160.0 }, { from_ms: T0 + DAY + 18 * 3600000, weighted_tps: 150.0 }] },
        { from_ms: T0 + 2 * DAY, until_ms: T0 + 3 * DAY, requests: 5, eligible: 5, output_tokens: 5000, gen_ms: 50000, weighted_tps: 100.0, cov: 'complete' }];
    } });
  assert.equal(fed, true, 'overview 回包已喂回');
  await delay(200);
  const lensAt = async i => {
    await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const c = plot.__zuHudChart; const r = plot.getBoundingClientRect();
      const d = plot.querySelector('.zu-hud-pt[data-zu-hud-i="${i}"]');   // 贴线门内：压在点上
    plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + parseFloat(d.style.left) / 100 * r.width, clientY: r.top + parseFloat(d.style.top) / 100 * r.height })); })()`);
    await delay(260);
    return b.evaluate(`(() => { const l = document.querySelector('body > .zu-hud-lens'); if (!l || l.hidden) return null;
      return { head: l.querySelector('.zu-hud-lens-h').textContent, models: [...l.querySelectorAll('.zu-hud-lens-models .zu-hud-lg-i')].map(e => e.textContent.trim() + '|' + e.querySelector('.zu-hud-dot').style.backgroundColor),
        extra: [...l.querySelectorAll('.zu-hud-lens-models > span:not(.zu-hud-lg-i)')].map(e => e.textContent.trim()),
        mini: !!l.querySelector('svg.zu-hud-lens-mini'), pts: [...l.querySelectorAll('.zu-hud-lens-mini circle')].map(c => Math.round(parseFloat(c.getAttribute('cx')))),
        labels: [...l.querySelectorAll('.zu-hud-lens-mini text.zu-hud-mini-data-label')].map(e => e.textContent), range: [...l.querySelectorAll('.zu-hud-lens-range span')].map(e => e.textContent),
        rows: [...l.querySelectorAll('.zu-hud-lens-row')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()) }; })()`);
  };
  const FULL = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?=$|[日小单])/;   // 头部＝全格式时间＋「日汇总/小时汇总/单次请求」
  let L = await lensAt(1);   // 双模型桶
  assert.ok(L, '汇总气泡显示');
  assert.match(L.head, FULL, '头部时间是全格式 ' + L.head);
  assert.match(L.head, /日汇总/);
  assert.deepEqual(L.models.map(m => m.split('|')[0]), ['Alpha', 'Beta'], '汇总气泡有模型行');
  assert.ok(L.models.every(m => /rgb\(a?/.test(m) || /oklch/.test(m)), '模型色点有颜色（与主图配色同源）' + JSON.stringify(L.models));
  assert.deepEqual(L.extra, ['+2'], '超出 top 的其余模型数如实带出');
  assert.equal(L.mini, true, '汇总气泡有迷你折线图');
  assert.equal(L.pts.length, 3, '迷你图点数＝桶内细分序列长度');
  assert.ok(L.pts[0] < L.pts[1] && L.pts[1] < L.pts[2], '迷你图点按时间先后从左到右 ' + JSON.stringify(L.pts));
  assert.ok(L.range.length === 2 && L.range[0] !== L.range[1], '迷你图首尾时刻 ' + JSON.stringify(L.range));
  assert.ok(L.rows.some(r => r.startsWith('加权均速')), '明细行照旧 ' + JSON.stringify(L.rows));
  L = await lensAt(0);   // 单模型桶：模型行也要有
  assert.deepEqual(L.models.map(m => m.split('|')[0]), ['Solo'], '单模型时段也显示模型行');
  assert.equal(L.pts.length, 4);
  assert.ok(L.labels.includes('12345.6') || L.labels.some(x => parseFloat(x) > 9000), '五位速度照标不截断 ' + JSON.stringify(L.labels));
  L = await lensAt(2);   // 旧内核形态：无 models/samples
  assert.match(L.head, FULL, '旧信封：头部同样是全格式');
  assert.deepEqual(L.models, [], '旧信封没有模型字段：不出模型行');
  assert.equal(L.mini, false, '旧信封没有细分序列：不出迷你图');
  assert.ok(L.rows.length >= 3, '明细行照旧 ' + JSON.stringify(L.rows));
  /* 最近→下钻：单次请求气泡头部也是全格式（夹具请求有完成时间） */
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await glide(b, await center(b, CELL), await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
    return { x: r.left + 14, y: r.top + r.height / 2 }; })()`));
  await click(b, await center(b, '.zu-hud-chart'));
  await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
    plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5 })); })()`);
  await delay(260);
  const head = await b.evaluate(`(() => { const l = document.querySelector('body > .zu-hud-lens'); return l && !l.hidden ? l.querySelector('.zu-hud-lens-h').textContent : ''; })()`);
  assert.match(head, FULL, '单次请求气泡头部是全格式 ' + JSON.stringify(head));
});
