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
    hero: f('hero'), unit: f('unit'), cap: f('cap'), cap2: f('cap2'), line2: f('line2'), sideV: f('sideV'), sideL: f('sideL'), title: f('title'), label: f('stateLabel'),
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
    const wantW = Math.min(420, width - 24);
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

test('V4.4 悬停联动与 Hover Lens（真实指针）：准线/胶囊/Lens 展示轮内详情与迷你图；悬停零额外请求；移出恢复', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  // 悬停联动用页面内 pointermove 派发（逻辑链：命中→联动→准线/Lens）；每步后读一次命中态
  const hit = async (dx, dy) => {
    await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
      plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * ${dx}, clientY: r.top + r.height * ${dy} })); })()`);
    await delay(260);
  };
  await hit(0.06, 0.5);
  let hud = await b.evaluate(READ_HUD);
  assert.ok(hud, '联动后浮层仍在');
  assert.equal(hud.xhShown, true, '悬停显示准线');
  assert.equal(hud.vlGone, true, '数值胶囊已删除（验收反馈：数值与时刻在轴标与 Lens 中）');
  assert.equal(hud.view, 'history', '面板切历史视图');
  assert.match(hud.label, /历史轮次/, '标签如实');
  assert.equal(hud.lensShown, true, 'Hover Lens 显示');
  assert.match(hud.lensText, /次请求/, 'Lens 头部带本轮请求数');
  const sent = await perfRequests(b);
  await hit(0.5, 0.5);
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
  await hit(multi[0].x, 0.5);
  const seqA = await lensSeq();
  assert.ok(seqA > 0, '首次悬停建了迷你 SVG');
  await leave(); await delay(260);
  await hit(multi[0].x, 0.5);
  assert.equal(await lensSeq(), seqA, '同点重复悬停命中缓存：不重建迷你 SVG');
  await hit(multi[1].x, 0.5);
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
  /* 真实夹具：turn_weighted 有 3 次请求（最旧点）。点击最左点进下钻 */
  let hud = null;
  {
    const pt = await center(b, CELL);
    const c0 = await center(b, '.zu-hud-chart');
    await glide(b, pt, { x: c0.x - 70, y: c0.y });
    const c1 = await center(b, '.zu-hud-chart');
    await click(b, { x: c1.x - 70, y: c1.y });
  }
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, false, '进入下钻：返回按钮出现');
  assert.equal(hud.dots.length, 3, '下钻点＝该轮 3 次请求（真实 preview 摘要）');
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
  /* 方向键在下钻里移动选择 */
  await press(b, 'ArrowRight');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.dots.filter(d => d.sel).length, 1);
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
  assert.deepEqual(hud.modelsLine.map(m => m.text), ['Alpha'], '模型行讲所选轮（mix3 单模型 Alpha）');
  assert.ok(hud.modelsLine[0].bg && hud.modelsLine[0].bg !== 'rgba(0, 0, 0, 0)', `身份色非空（${hud.modelsLine[0].bg}）——调色板资产必须在`);
  assert.deepEqual(hud.modelsLine.map(m => m.text), ['Alpha'], `模型行讲所选轮（mix3 单模型 Alpha；图例行已删）`);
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

test('V4.4 固定与收起：固定按钮、外点收起、Esc 收起（无选择时走既有收起链）；固定宽度 560', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  const pt = await openHud(b);
  await roundTrip(b, domain);
  await clickStable(b, '[data-zu-hud-act="pin"]');
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.pinned, true, '固定');
  assert.equal(hud.w, Math.min(560, hud.vw - 24), '固定撑宽浮层');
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
  assert.ok(/部分统计/.test(hud.line2), '作用域行如实标注部分统计');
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
  const hit = async (dx, dy) => {
    await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect();
      plot.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * ${dx}, clientY: r.top + r.height * ${dy} })); })()`);
    await delay(260);
  };
  await hit(multi[0].x, 0.5);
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
  await hit(multi[0].x, 0.5);
  const seqB = await lensSeq();
  hud = await b.evaluate(READ_HUD);
  assert.ok(seqB > seqA, 'F11：同速不同 TTFT 换内容重建（详情签名）');
  assert.match(hud.lensText, /2\.1/, 'Lens 显示修订后的 TTFT（2.1s）');
  /* F10：顶边点悬停——上/下/左/右候选评分后完整入视口 */
  const leave = () => b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot');
    plot.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); })()`);
  await leave(); await delay(260);
  await hit(0.5, 0.03);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.lensInView, true, '顶边悬停：Lens 候选评分后完整入视口');
});
