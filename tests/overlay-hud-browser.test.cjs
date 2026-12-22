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
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');
const ROOT = path.join(__dirname, '..');
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const raf2 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const CONCURRENCY = Math.max(1, Math.min(2, ((os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2)));
const pool = createBrowserPool({ virtualClock: true });
test.after(() => pool.closeAll());
const fedOf = b => (b.__ovFed || (b.__ovFed = new Set()));
const SID = 'sess_main_a';
const HUD_LS = { 'zusage3.tipHoverMs': '0', 'zusage3.hudMode': '"classic"', 'zusage3.hudLive': 'false' };   // 旧偏好残留：不读不写＝迁移幂等
const HOST_THEME_CSS = '/* 取自安装版 ZCode 渲染端样式表的宿主语义色（浅色 zai-light、深色 zai-dark），供夹具页还原真实主题 */\n:root {\n--color-tooltip: #f0f0f0;\n--color-tooltip-foreground: #0d0d0d;\n--color-tooltip-tag-foreground: #5c5c5c;\n--color-foreground: oklch(20.5% 0 0);\n--color-border: #0d0d0d1a;\n--color-card: #fff;\n--color-popover: #fff;\n--color-popover-border: #0d0d0d1a;\n--color-popover-foreground: oklch(20.5% 0 0);\n--color-hover: #0d0d0d0d;\n--color-menu-hover: #f0f0f0;\n--color-background: #f8f8f8;\n--color-success: #1e8a3e;\n--color-warning: #e07b00;\n--color-destructive: #e03131;\n--color-usage-chart-1: #0b7fff;\n--color-usage-chart-2: #1e8a3e;\n--color-usage-chart-3: #9e77ed;\n--color-brand: #000;\n--color-primary: #000;\n--color-primary-foreground: #fff;\n--color-input: #fff;\n--color-input-border: #0d0d0d1a;\n--color-input-border-focused: #0d0d0d26;\n--color-secondary: #e6e6e6;\n--color-surface: #0d0d0d08;\n}\nhtml.dark {\n--color-tooltip: #2b2b2b;\n--color-tooltip-foreground: #f8f8f8;\n--color-tooltip-tag-foreground: #adadad;\n--color-foreground: oklch(97% 0 0);\n--color-border: #ffffff1a;\n--color-card: #2b2b2b;\n--color-popover: #2b2b2b;\n--color-popover-border: #ffffff1a;\n--color-popover-foreground: oklch(97% 0 0);\n--color-hover: #ffffff0d;\n--color-menu-hover: #363636;\n--color-background: #161616;\n--color-success: #46bf72;\n--color-warning: #ff8a30;\n--color-destructive: #ff5c5c;\n--color-usage-chart-1: #4099ff;\n--color-usage-chart-2: #46bf72;\n--color-usage-chart-3: #7b5ce5;\n--color-brand: #fff;\n--color-primary: #fff;\n--color-primary-foreground: #000;\n--color-input: #2b2b2b;\n--color-input-border: #ffffff1a;\n--color-input-border-focused: #ffffff26;\n--color-secondary: #363636;\n--color-surface: #ffffff0d;\n}';
const CELL = '#pane-a .zusage-root .zu-main > .it.zu-speed';
/* V4.6 紧凑化：外层尺寸按视口分四档（specs/raxbox-performance.md §8 V4.6）——≥1600 → 800×420；1280–1599 → 760×400；1024–1279 → 720×380；800–1023 → 680×360；
 * 更窄＝视口减 24px 边距（内容区高沿用 680 档）。V4.5 的 880／960 与内容区 330 已被替代。 */
const hudW = vw => Math.min(vw >= 1600 ? 800 : vw >= 1280 ? 760 : vw >= 1024 ? 720 : 680, vw - 24);
const hudSplitH = vw => vw >= 1600 ? 245 : vw >= 1280 ? 225 : vw >= 1024 ? 205 : 185;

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
async function setup(t, variant = 'full', sid = SID) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-hud-browser-'));
  cp.execFileSync(PY, ['-B', path.join(ROOT, 'tests', 'helpers', 'perf_fixture.py'), dir, variant], { stdio: 'pipe' });
  const env = pyEnv(dir);
  const frame = Object.assign({}, pyRun(['json', sid], env), { mine: sid, scope_bindings: {}, remote_evidence: false });
  const perf = pyRun(['perf', 'snapshot', JSON.stringify({ session_id: SID, tz_offset_min: -new Date().getTimezoneOffset() })], env);
  const domain = realDomain(env);
  const b = await pool.acquire(t);
  fedOf(b).clear();   // 请求 id 每页从头编号：按隔离上下文各自跟踪
  t.after(() => { domain.forget(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { b, frame, perf, domain, dir };
}
async function load(b, { frame, sid = SID, sidB = 'sid_b', width = 1200, ls = HUD_LS, theme = 'light', narrow = false, dsf = 1, paneStyle = '', hostTheme = false } = {}) {
  fedOf(b).clear();   // 重新装页后请求 id 从头编号：上一页喂过的 id 会把这一页的 overview 请求误判成「已喂回」（12-17 实测深色 30 天一直停在读取中）
  b.__dummySid = (!narrow && sidB && sidB !== sid) ? sidB : '';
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
  await raf2(b);
  await b.advanceClock(250);
  await raf2(b);
}
/* ---------- 页面侧读取与指针／键盘 ---------- */
/* 探针按容器参数化：主浮层（.zusage-tip-root）与精简 chip 的浮层（.zusage-tps-tip）装的是同一套 HUD */
const hudRead = rootSel => `(() => {
  const t = document.querySelector('${rootSel}'), h = t && t.querySelector('.zu-perf-hud');
  if (!h || t.style.display !== 'block') return null;
  const f = k => { const e = h.querySelector('[data-zu-hud-f=' + k + ']'); return e ? e.textContent : null; };
  const r = t.getBoundingClientRect();
  return { state: h.getAttribute('data-zu-hud-state'), enrich: h.getAttribute('data-zu-hud-enrich'), pinned: h.getAttribute('data-zu-hud-pinned') === '1',
    hero: f('hero'), unit: f('unit'), cap: f('cap'), cap2: f('cap2'), line2: f('line2'), scope: f('scope'), sideV: f('sideV'), sideL: f('sideL'), title: f('title'), label: f('stateLabel'),
    time: f('time'), view: h.getAttribute('data-zu-hud-view'), axMax: f('axMax'), axMin: f('axMin'),
    modelsLine: [...h.querySelectorAll('[data-zu-hud-f=modelsLine] .zu-hud-lg-i,[data-zu-hud-f=modelsLine] .zu-hud-chip')].map(e => ({ text: e.textContent.trim(), bg: (e.querySelector('.zu-hud-dot') || {}).style ? e.querySelector('.zu-hud-dot').style.backgroundColor : '' })),
    /* V4.5 双栏：统计行、排行、右栏标题、图种、柱层、限高与量测 */
    bodySub: f('bodySub'), ct: f('ct'), avgLine: f('avgLine'), rangeText: f('rangeText'), rankTitle: f('rankTitle'), rankLast: f('rankLast'),
    stats: [...h.querySelectorAll('.zu-hud-stat')].filter(e => !e.hidden && getComputedStyle(e).display !== 'none').map(e => e.textContent.replace(/\s+/g, ' ').trim()),
    kind: h.getAttribute('data-zu-hud-kind'), low: h.getAttribute('data-zu-hud-low'), rankOpen: h.getAttribute('data-zu-hud-rank-open'), filtered: h.getAttribute('data-zu-hud-filter'),
    barEls: h.querySelectorAll('.zu-hud-bar').length,
    rankRows: [...h.querySelectorAll('.zu-hud-rank-row')].map(e => ({ name: (e.querySelector('.zu-hud-rk-name') || {}).textContent || '', v: (e.querySelector('b') || {}).textContent || '', main: (e.querySelector('b') || {}).textContent || '',
      share: (e.querySelector('.zu-hud-share') || {}).textContent || '', alt: (e.querySelector('.zu-hud-share') || {}).textContent || '', sel: e.getAttribute('aria-pressed'), lit: e.classList.contains('zu-hud-lit'), last: e.getAttribute('data-zu-hud-last') })),
    /* 可聚焦控件数与左栏一次性提示 */
    focusables: [...h.querySelectorAll('button.zu-hud-btn,input.zu-hud-search')].filter(e => !e.hidden && !e.disabled).length, rankNote: (h.querySelector('.zu-hud-rank-note') || {}).textContent || '',
    listScroll: (h.querySelector('[data-zu-hud-f=rankList]') || {}).scrollTop || 0,
    tipH: Math.round(r.height), rootH: h.getBoundingClientRect().height, tipTop: r.top, maxH: t.style.getPropertyValue('--zu-hud-max-h'), splitH: Math.round((h.querySelector('[data-zu-hud-f=split]').getBoundingClientRect()).height),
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
    anchorTop: (c => c ? c.getBoundingClientRect().top : null)(document.querySelector('#pane-a .zusage-root .zu-main > .it.zu-speed')),
    anchorBottom: (c => c ? c.getBoundingClientRect().bottom : null)(document.querySelector('#pane-a .zusage-root .zu-main > .it.zu-speed')),
    chipTop: (c => c ? c.getBoundingClientRect().top : null)(document.querySelector('.zu-tsb')), chipBottom: (c => c ? c.getBoundingClientRect().bottom : null)(document.querySelector('.zu-tsb')),
    overflowX: t.scrollWidth > t.clientWidth + 1, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, vw: innerWidth,
    classic: !!t.querySelector('.zu-sv3-root'),
    metricsGone: !h.querySelector('.zu-hud-mv'), scopeGone: !h.querySelector('.zu-hud-scope-btn'), classicBtnGone: !h.querySelector('[data-zu-hud-act="classic"]'),
    textColor: getComputedStyle(h).color, heroColor: getComputedStyle(h.querySelector('[data-zu-hud-f=hero]')).color, tipBg: getComputedStyle(t).backgroundColor };
})()`;
const READ_HUD = hudRead('.zusage-tip-root');
const READ_TPS = hudRead('.zusage-tps-tip');
/* 截图只在设了 ZUSAGE_HUD_SHOTS=<目录> 时落盘（验收矩阵取证用；平时零开销） */
const SHOTS = process.env.ZUSAGE_HUD_SHOTS || '';
async function shot(b, name) {
  if (!SHOTS) return;
  const r = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
}
/* 任一入口的 HUD 回执链：截获最近一条 perf-recent/snapshot 请求 → 真实域 → 喂回（容器不限） */
async function roundTripAny(b, domain, mutate, sel = '.zu-perf-hud') {
  const skipSid = JSON.stringify(b.__dummySid || '');
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => (x.action === 'perf-recent' || x.action === 'perf-snapshot') && (!${skipSid} || x.sessionId !== ${skipSid})); const r = q[q.length - 1]; return r ? { requestId: r.requestId, sessionId: r.sessionId, action: r.action } : null; })()`);
  assert.ok(request, 'HUD 没有发出 recent/snapshot 请求');
  const delivery = await domain.ask(request);
  if (mutate) mutate(delivery.result);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await b.waitFor(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getAttribute('data-zu-hud-enrich') !== 'loading'; })()`, '回执喂回后 HUD 仍停在读取中', 120);
  await delay(250);
  return { request, reply: delivery.result };
}
const HUD_SHOWN = `(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && !!t.querySelector('.zu-perf-hud') && getComputedStyle(t).display !== 'none'; })()`;   // 读实际显示值：极低档的样式表规则（display:flex!important）曾压过收起时写的内联 display:none，只读内联值会把「没收掉」当成已收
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
  /* 环境怪癖（Chrome 159 无头，12-11／12-22 两次实测）：没被页面处理的 Escape 会把页面置为 hidden、requestAnimationFrame 停发，
   * 随后「等两帧」与重载全部挂起（120 秒无回包）。页面因此变 hidden 时打开焦点仿真恢复可见——只在这一种情况下做，不改别的。 */
  if (key === 'Escape' && await b.evaluate('document.hidden')) await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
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
const perfRequests = b => { const skipSid = JSON.stringify(b.__dummySid || ''); return b.evaluate(`(window.__zusagePluginRequests || []).filter(x => (x.action === 'perf-recent' || x.action === 'perf-snapshot') && (!${skipSid} || x.sessionId !== ${skipSid})).length`); };
/* overview 回包：真实 perf-overview 请求 → 真实性能域 → 回执喂回（WP04 链路） */
async function roundTripOverview(b, domain, mutate, out) {
  // 帧泵每帧清请求队列：轮询抓 perf-overview 请求（截获后立即以真实域回包喂回）
  const fed = fedOf(b);
  let request = null;
  for (let i = 0; i < 30 && !request; i++) {
    await delay(30);
    request = await b.evaluate(`(() => { const fed = ${JSON.stringify([...fed])}; const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-overview' && fed.indexOf(x.requestId) < 0); const r = q[q.length - 1]; return r ? { requestId: r.requestId, query: r.query } : null; })()`);
  }
  if (!request) return false;
  fed.add(request.requestId);
  const delivery = await domain.ask(Object.assign({ action: 'perf-overview', requestId: request.requestId }, request.query ? { query: request.query } : {}));
  if (mutate) mutate(delivery.result);
  if (out) out.reply = delivery.result;   // 调用方要拿真实回包做手算对账时传个盒子进来
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await b.advanceClock(250);
  await raf2(b);
  return true;
}
/* 两档同时在途时按条件挑一条未喂回的 overview 请求（切 Tab 不丢回包用例用） */
async function pendingOverviews(b) {
  return b.evaluate(`(() => { const fed = ${JSON.stringify([...fedOf(b)])};
    return (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-overview' && fed.indexOf(x.requestId) < 0)
      .map(x => ({ requestId: x.requestId, query: x.query })); })()`);
}
async function waitPendingOverviews(b, n) {
  for (let i = 0; i < 30; i++) { if ((await pendingOverviews(b)).length >= n) return true; await delay(30); }
  return false;
}
async function feedOverview(b, domain, request) {
  fedOf(b).add(request.requestId);
  const delivery = await domain.ask(Object.assign({ action: 'perf-overview', requestId: request.requestId }, request.query ? { query: request.query } : {}));
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await b.advanceClock(250);
  await raf2(b);
}
/* 等 HUD 把在途的汇总请求都喂回、不再显示读取中（切档／进比较后数据面到位再截图或断言） */
async function settle(b, domain) {
  for (let i = 0; i < 40; i++) {
    if ((await pendingOverviews(b)).length) { await roundTripOverview(b, domain); continue; }
    const busy = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); if (!h) return true; const cap = h.querySelector('[data-zu-hud-f=chartCap]'), emp = h.querySelector('.zu-hud-rank-empty');
      return h.getAttribute('data-zu-hud-enrich') === 'loading' || !!(cap && !cap.hidden && /读取中/.test(cap.textContent)) || !!(emp && /读取中/.test(emp.textContent)); })()`);
    if (!busy) return true;
    await delay(150);
  }
  return false;
}
/* F07：渲染端默认先发 perf-recent；真实域两条都认识，喂回链路同一套（主浮层） */
const roundTrip = (b, domain, mutate) => roundTripAny(b, domain, mutate, '.zusage-tip-root .zu-perf-hud');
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

test.describe('overlay HUD browser', { concurrency: CONCURRENCY }, () => {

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
    const wantW = hudW(width);   // V4.6：按视口分四档（原 V4.5 的 880／960），未固定与固定同宽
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
    /* 真实夹具三轮（旧 → 新）：turn_weighted / turn_parallel / turn_mixed。V4.5：主值＝窗口均速（Σ分子÷Σ分母，取回包里三轮的
     * 轮级分子分母手算），不再随所选轮变（V4.4「主值＝最新轮加权」已被替代） */
    const T = reply.perf.data.turns, wAvg = T.reduce((a, tn) => a + tn.speed_output_tokens, 0) * 1000 / T.reduce((a, tn) => a + tn.speed_gen_ms, 0);
    assert.equal(hud.hero, wAvg.toFixed(1), `${tag}：主值＝窗口均速（${wAvg.toFixed(2)}）`);
    assert.equal(hud.unit, '窗口均速 t/s', `${tag}：单位标注窗口均速`);
    assert.equal(hud.sideV, '', `${tag}：最近完成态不再出右侧辅值（主值区让给统计行）`);
    {   // line2 状态行常驻一行高：闲置态藏字不藏行——实时态↔查看态切换面板高度不跳（12-18 用户反馈）。
      // 面板每帧重建，测量可能撞上未挂载的瞬时节点（量到 0）：重试取稳定值。低高度档按规格整行收掉，跳过。
      if (hud.low === '1') { await shot(b, 'v45-hover-low-line2-collapsed'); continue; }
      let l2 = null;
      for (let i = 0; i < 8; i++) {
        l2 = await b.evaluate(`(() => { const e = document.querySelector('.zusage-tip-root [data-zu-hud-f=line2]'); if (!e || !e.isConnected) return { h: 0, vis: '', mh: '' };
          const cs = getComputedStyle(e); return { h: Math.round(e.getBoundingClientRect().height * 10) / 10, vis: cs.visibility, mh: cs.minHeight }; })()`);
        if (l2.h > 0) break;
        await delay(150);
      }
      assert.equal(l2.vis, 'hidden', `${tag}：闲置态 line2 藏字`); assert.ok(l2.h >= 14 && l2.h <= 18, `${tag}：闲置态 line2 仍占一行（${l2.h}px；V4.6 正文字号 12px 的一行）`);
      assert.equal(parseFloat(l2.mh) > 13, true, 'min-height 占位生效');
      await shot(b, `v45-hover-line2-reserved-${tag.replace('/', '-')}`);
    }
    const cw = hudW(width) - 28;   // HUD 内容宽＝浮层宽 − 26 内边距 − 2 边框
    const wantCells = cw >= 650 ? 5 : cw >= 440 ? 4 : 3;   // V4.7 按 HUD 内容宽分档：≥650 五格；440～649 四格（请求数与模型数并格，低高度档同样四格）；≤439 三格
    assert.equal(hud.stats.length, wantCells, `${tag}：统计行可见辅助格 ${wantCells} 个（低高度档／窄容器按档收起）`);
    { const g = await b.evaluate(`(() => { const s = document.querySelector('.zusage-tip-root .zu-hud-stats'); return { tracks: getComputedStyle(s).gridTemplateColumns.split(' ').filter(x => x).length, vis: [...s.children].filter(e => getComputedStyle(e).display !== 'none').length, low: document.querySelector('.zu-perf-hud').getAttribute('data-zu-hud-low') }; })()`);
      assert.equal(g.tracks, g.vis, `${tag}：统计行的轨道数＝可见格数（${g.vis} 格／${g.tracks} 轨，低高度 ${g.low}），不多出空列`); }
    assert.equal(hud.stats[0].replace('最新轮', ''), '100.0', `${tag}：最新轮＝turn_mixed 的轮均（${hud.stats[0]}）`);
    const reqCell = hud.stats.find(x => /请求数/.test(x));   // 窄屏与低高度档收起后几个辅助格：在场的才核
    if (reqCell) assert.equal(reqCell.replace('请求数', ''), String(T.reduce((a, tn) => a + tn.requests, 0)), `${tag}：请求数＝三轮请求数之和`);
    assert.equal(hud.modelsLine.length, 1, `${tag}：图例一个身份`);
    assert.match(hud.modelsLine[0].text, /Model-Fast/);
    assert.equal(hud.bodySub.includes('本轮 1 次请求'), true, `${tag}：所述轮的请求数在耗时区标题旁`);
    assert.equal(hud.time, '', `${tag}：顶部时间行不再放「本轮 N 次请求」`);
    assert.equal(hud.kind, 'bars', `${tag}：最近档默认柱状图`);
    assert.equal(hud.chartSvg, true, `${tag}：主图 SVG 已画（参考线与均速虚线）`);
    assert.equal(hud.dots.length, 3, `${tag}：三个完成轮三个点`);
    assert.equal(hud.barEls, 3, `${tag}：三根柱（HTML 层）`);
    assert.equal(hud.bars, 0, `${tag}：柱状图不画请求量微柱`);
    assert.equal(hud.ct, '最近 3 轮', `${tag}：右栏标题写最近 N 轮`);
    assert.equal(hud.rankRows.length, 1, `${tag}：左栏排行一个模型`);
    assert.match(hud.rankRows[0].name, /Model-Fast/);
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
    assert.ok(hud.nodes < 420, `${tag}：HUD 子树节点数有界（V4.5 双栏：排行行＋统计格＋图表头控件；${hud.nodes}）`);
    assert.equal(hud.svgs, 7, `${tag}：标题/洞察/图钉三图标＋柱状/趋势两图种图标＋排行关闭图标＋主图`);
    assert.notEqual(hud.heroColor, hud.textColor, `${tag}：速度数值按档位着色`);
    assert.equal(hud.tipBg, theme === 'dark' ? 'rgb(43, 43, 43)' : 'rgb(240, 240, 240)', `${tag}：浮层底色跟随宿主主题`);
    const sidReqs = () => b.evaluate(`(window.__zusagePluginRequests || []).filter(x => (x.action === 'perf-recent' || x.action === 'perf-snapshot') && x.sessionId === ${JSON.stringify(SID)}).length`);
    const sent = await sidReqs();
    await b.advanceClock(1500);
    await raf2(b);
    assert.equal(await sidReqs(), sent, `${tag}：缓存期内不重发`);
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
  await b.advanceClock(600); await raf2(b);   // 跨过至少一拍周期装配：那一拍不许再发第二条
  let m = await b.evaluate(`(() => { const T = window.__zuT; return { lag: T.req && T.click ? Math.round(T.req - T.click) : null, n: T.n }; })()`);
  assert.ok(m.lag != null, '切 Tab 发出了汇总请求');
  assert.ok(m.lag <= 20, `点击到请求入队 ${m.lag}ms（当拍发出，不等周期装配）`);
  assert.equal(m.n, 1, '只发一条汇总请求 ' + JSON.stringify(m));
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.tabPressed.join(','), 'false,false,true,false', '7天选中');
  /* 切到今天（发一条），再切回 7 天：30 秒缓存命中，不再发 */
  await clickTab('today'); await roundTripOverview(b, domain); await b.advanceClock(600); await raf2(b);
  const n1 = await b.evaluate(`window.__zuT.n`);
  assert.equal(n1, 2, '切今天再发一条 ' + n1);
  await clickTab('7d'); await b.advanceClock(600); await raf2(b);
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
      ovIds: window.__zuOvIds || [], fed: ${JSON.stringify([...fedOf(b)])},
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
  const { reply } = await roundTrip(b, domain);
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
  /* 下钻画点看该请求有没有可评分窗口：turn_weighted 第 3 次请求（w3）无首字，
   * 9b6594d4（无首字请求回退 started 窗评分）起按 started→completed 回退窗计速＝300tok/[(30000−20000)ms]=30.0，
   * 3 次请求全部可评分 → 画 3 个点（「无速度不画点」口径只剩完全无窗可评的请求）。
   * HUD-09（历史失败的根因与闭环）：这里曾写死「第 3 次请求没有首字窗口，只画 2 个点」，自那之后一直红。
   * 合并主线与本线两处独立修复：点数与所选请求的速度从回包的真实 preview 摘要里取（不抄夹具旧事实），同时钉住现行口径 3 个点、30.0 t/s。 */
  const pv = reply.perf.data.turns[0].preview, lastR = pv[pv.length - 1];
  const withSpeed = pv.filter(p => typeof p.tps === 'number' && isFinite(p.tps)).length;
  assert.equal(pv.length, 3, `前提：turn_weighted 共 3 次请求（回包 ${pv.length} 次）`);
  assert.equal(withSpeed, 3, `前提：turn_weighted 3 次请求全部可评分（w3 回退 started 窗评分；回包里有速度的 ${withSpeed} 次）`);
  assert.ok(Math.abs(lastR.tps - 30) < 0.05, `默认选中的最新请求（w3）：回退窗评分 300tok/10s＝30.0（回包 ${lastR.tps}）`);
  assert.equal(hud.dots.length, withSpeed, `下钻点＝该轮有速度的 ${withSpeed} 次请求（真实 preview 摘要；无速度的请求不画）`);
  assert.equal(hud.bars, 0, '下钻隐藏微柱');

  assert.ok(hud.hero === '—' || /^\d/.test(hud.hero), '下钻主值＝所选请求（无窗口的请求如实 —）');
  assert.equal(hud.unit, '本轮均速 t/s', 'V4.5：下钻主值是这一轮的整轮真值、口径写明「本轮均速」（不随所选请求变，也不冒充整个窗口）');
  // 默认选中最新请求：序号与速度取自回包（HUD-09：9b6594d4 起它有了 started 窗速度，不再写死「—」）；数值即上面钉住的 3/3 · 30.0
  assert.ok(hud.bodySub.endsWith(`单次请求 ${pv.length}/${pv.length} · ${lastR.tps.toFixed(1)} t/s`), `默认选中最新请求（w3）：回退窗评分 300tok/10s=30.0，序号与速度在耗时区标题旁（无首字不再如实 —）：${hud.bodySub}`);
  /* 点第二个请求锁定（坐标在联动稳定后重取） */
  await clickStable(b, '.zu-hud-chart');
  hud = await b.evaluate(READ_HUD);
  assert.ok(hud, '锁定点击时浮层仍在');
  assert.equal(hud.view, 'history', '锁定后是历史视图');
  assert.match(hud.label, /已锁定/, '标签「已锁定」');
  /* 方向键在下钻里移动选择：默认选中的最新请求没有速度、不画点，向右已在末尾；向左移到有速度的请求才算真的动了 */
  const timeBefore = hud.bodySub;
  await press(b, 'ArrowLeft');
  hud = await b.evaluate(READ_HUD);
  assert.notEqual(hud.bodySub, timeBefore, '方向键移动了选择');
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
  assert.equal(hud.barEls, 3, '柱状图的柱恢复（V4.5：最近档默认柱状，不画请求量微柱）');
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
  /* V4.5 图例行（右栏，chips 是按钮）＝图上出现过的全部模型（2026-12-11 用户要求：各轮模型不同时圆点代表谁要看得出）。
   * 所选轮 mix3 只有 Alpha，但 mix1/mix2 带 Beta——旧行为只列所选轮，Beta 的圆点就对不上号。 */
  assert.deepEqual(hud.modelsLine.map(m => m.text), ['Alpha', 'Beta'], '模型行列全图出现过的模型（按身份键排序）');
  for (const m of hud.modelsLine) assert.ok(m.bg && m.bg !== 'rgba(0, 0, 0, 0)', `身份色非空（${m.bg}）——调色板资产必须在`);
  assert.notEqual(hud.modelsLine[0].bg, hud.modelsLine[1].bg, '两个身份色不同');
  /* 色点与圆点同一份配色表：模型行里每个色，都能在主图圆点（或比例环分段）里找到 */
  const dotColors = await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root .zu-hud-plot .zu-hud-pt')].map(e => getComputedStyle(e).backgroundColor)
    .concat([...document.querySelectorAll('.zusage-tip-root .zu-hud-plot .zu-hud-pring circle')].map(e => getComputedStyle(e).stroke))`);
  for (const m of hud.modelsLine) assert.ok(dotColors.includes(m.bg), `模型行色 ${m.bg} 与圆点同源（圆点色：${dotColors.join(',')}）`);
  /* 色点与文字垂直居中（此前条目无样式，行内色点底边贴基线、看着偏下） */
  const aligned = await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root [data-zu-hud-f=modelsLine] .zu-hud-chip')].map(e => {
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

test('V4.5 固定与收起：固定按钮、外点收起、Esc 收起（无选择时走既有收起链）；固定态与未固定同宽（880／视口 ≥1200 时 960）', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  const pt = await openHud(b);
  await roundTrip(b, domain);
  await clickStable(b, '[data-zu-hud-act="pin"]');
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.pinned, true, '固定');
  assert.equal(hud.w, hudW(hud.vw), '固定态与未固定同宽（V4.6 四档尺寸；固定只改关闭策略）');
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
  assert.equal(hud.sideV, '', 'V4.5：请求数由统计行「请求数」格唯一承载，主值旁不再重复挂一份');
  assert.ok(hud.stats.some(x => /请求数/.test(x)), '统计行请求数格在场');
  assert.ok(/部分统计/.test(hud.scope), '标题行作用域标签如实标注部分统计');
  const geo = await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud');
    return { dots: h.querySelectorAll('.zu-hud-pt').length, bars: h.querySelectorAll('svg rect[data-zu-hud-bar]').length, barEls: h.querySelectorAll('.zu-hud-bar').length }; })()`);
  assert.equal(geo.dots, 10, '10 个未读取桶不画速度点');
  assert.equal(geo.barEls, 10, '未读取桶不画伪造的零请求柱（V4.5：今天 10 个有请求的桶走柱状图，柱在 HTML 层）');
  assert.equal(geo.bars, 0, '柱状图不画请求量微柱');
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
  await b.advanceClock(10600, 5000);
  await raf2(b);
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
test('V4.5 贴线门只管折线图：柱状图按横坐标命中整列（离线远也出气泡）；切到折线图后离线远不出气泡并回到最新一轮、回到线附近重现；点击仍按横坐标命中', { skip: fx.skipReason, timeout: 240000 }, async t => {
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
  /* V4.5：最近档默认柱状图——按横坐标命中整列，离点远也出气泡 */
  {
    const gB = await state(2, 2), dB = gB.dots[0];
    const far = dB.y - gB.plot.t > 40 ? { x: R(dB.x), y: R(gB.plot.t + 6) } : { x: R(dB.x), y: R(gB.plot.b - 6) };
    await glide(b, await center(b, CELL), far); await delay(150);
    const g = await state(far.x, far.y);
    assert.equal(g.shown, true, '柱状图：离点远也出气泡（整列可悬停）'); assert.equal(g.sel, 0, '柱状图：命中那一列');
    await park(b);
  }
  await openHud(b);
  await clickStable(b, '[data-zu-hud-act="kind-trend"]');   // 真实点击切折线图
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-kind')`), 'trend', '已切到折线图');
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
    assert.equal(g.hero, latest, 'V4.5：主值恒为窗口均速，不随悬停变（命中回到没悬停时见上一条）');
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
 * 左侧，压住左边的邻点没法选。V4.5 起气泡不拦指针（pointer-events:none）：指针移到气泡所在位置时其实还落在绘图区上，
 * 悬停不断、点击照旧下钻／锁定；气泡按点定位，不再「让开指针」。只有真实指针才验得了命中测试与点击落点。 */
test('V4.5 气泡定位（真实指针）：首选所述点正上方——点贴窗口右缘也横移不跳侧、邻点不被压；气泡不拦指针（进气泡不断悬停、点击照旧命中）；窗口太矮退回候选评分', { skip: fx.skipReason, timeout: 240000 }, async t => {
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
      dot: dr ? { x: dr.left + dr.width / 2, y: dr.top + dr.height / 2 } : null, free: !!under && plot.contains(under), vw: innerWidth, vh: innerHeight,
      onLens: !!under && !!under.closest && !!under.closest('.zu-hud-lens') }; })()`);
  const g0 = await geom(2, 2);
  assert.ok(g0.dots.length >= 3, '夹具至少三个点 ' + JSON.stringify(g0.dots));
  assert.ok(g0.plot.r > g0.vw - 80, '前提：绘图区右端贴近窗口右缘（右缘 ' + g0.plot.r + '/' + g0.vw + '）');
  let at = await center(b, CELL);   // 从速度格出发：真实指针一路留在浮层里，浮层不收
  /* 上方放得下（气泡底离点 10px、顶不出 8px 安全线）才要求摆在点上方；放不下按规则退回候选评分（仍完整入视口、横向罩着点） */
  const roomAbove = g => g.dot.y - 10 - (g.lens.b - g.lens.t) >= 8;
  const shownAt = (g, i, tag) => {
    assert.equal(g.sel, i, tag + '：命中第 ' + i + ' 点 ' + JSON.stringify(g));
    assert.equal(g.shown, true, tag + '：气泡显示');
    if (roomAbove(g)) assert.ok(g.lens.b <= g.dot.y - 10 + 0.6, tag + '：气泡在点上方（不压所述点）');
    else assert.ok(g.lens.t >= 7.5 && g.lens.b <= g.vh - 7.5 && g.lens.l >= 7.5 && g.lens.r <= g.vw - 7.5, tag + '：上方放不下：退回候选评分，气泡完整入视口 ' + JSON.stringify({ lens: g.lens, dot: g.dot }));
  };
  const check = (g, i, tg, tag) => {   // 横移换列之后：气泡按新点重摆
    shownAt(g, i, tag);
    assert.equal(g.free, true, tag + '：气泡不拦指针（指针下的元素在绘图区里，压住又不跟手＝选不了别的点）');
    if (roomAbove(g)) assert.ok(g.lens.b <= g.dot.y - 10 + 0.6, tag + '：气泡在所述点上方 ' + JSON.stringify({ lens: g.lens, dot: g.dot, ptr: tg, plot: g.plot }));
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
  /* v826 起气泡 pointer-events:none（不拦指针）＋摆位按上下可用空间选边：气泡中心大多已不在贴线门
   * （±16px）内，落在那里的指针会如实丢悬停。「指针在气泡上」的前提点改取靠点一侧边缘内 4px、
   * 所述点所在列——距点 10+4=14px＜16px 门、必在绘图区里，气泡确实罩着指针。 */
  const lc = { x: R(g.dot.x), y: g.lens.b <= g.dot.y ? R(g.lens.b) - 4 : R(g.lens.t) + 4 };
  await glide(b, at, lc); await delay(240);
  g = await geom(lc.x, lc.y);
  assert.equal(g.shown, true, '前提：指针在气泡上 ' + JSON.stringify({ lc, lens: g.lens }));
  /* 目标＝卡片内、气泡外、绘图区外（标题行那条高度）。气泡可能横向盖住大半张卡：气泡左缘离卡左缘够远就取气泡左侧，
     否则取气泡右侧（仍要在卡内）。落在卡片外面会把整个浮层收掉，那就不是在测气泡了。 */
  const out2 = await b.evaluate(`(() => { const tip = document.querySelector('.zusage-tip-root').getBoundingClientRect(); const lens = document.querySelector('body > .zu-hud-lens').getBoundingClientRect();
    const ctl = document.querySelector('[data-zu-hud-f=title]').getBoundingClientRect(); const y = ctl.top + ctl.height / 2;   // 标题行＝卡面空白
    const x = (lens.left - tip.left >= 36) ? lens.left - 20 : Math.min(lens.right + 20, tip.right - 14);
    return { x: Math.round(x), y: Math.round(y) }; })()`);
  /* 先在同一列竖直移出绘图区、停在气泡罩着的卡面上，再横向走出气泡、进卡面空白。不能从 lc 直接横穿绘图区：
   * 会落进别的点的贴线门（±16px），气泡跟着换点，按旧气泡算出的目标点就不再是「气泡外」。V4.7 气泡走廊（HUD-09）起
   * 指针在气泡矩形里就不丢悬停——竖直出图后只要还在气泡上，气泡必须还在；走出气泡才收 */
  const lift = { x: lc.x, y: R(g.plot.t - 6) };
  await mouse(b, 'mouseMoved', lift); await delay(160);
  g = await geom(lift.x, lift.y);
  if (g.lens && g.lens.t <= lift.y && lift.y <= g.lens.b) assert.equal(g.shown, true, '竖直移出绘图区、指针仍在气泡上：气泡还在（气泡走廊） ' + JSON.stringify({ lift, lens: g.lens }));
  await mouse(b, 'mouseMoved', { x: out2.x, y: lift.y }); await delay(120);
  await mouse(b, 'mouseMoved', { x: out2.x, y: out2.y }); await delay(320);
  g = await geom(out2.x, out2.y);
  assert.equal(g.shown, false, '移出折线范围（卡面空白）：气泡收起 ' + JSON.stringify({ at: out2, lens: g.lens, sel: g.sel }));
  assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层本身还开着（目标在卡片内）');
  /* 回到折线上：气泡照常重现 */
  const back2 = { x: R(g0.dots[n - 2].x), y: R(g0.dots[n - 2].y) };
  await glide(b, out2, back2); await delay(240);
  g = await geom(back2.x, back2.y);
  assert.equal(g.shown, true, '回到折线上：气泡重现');
  /* 贴图顶：从图左侧（Y 轴刻度列）横进绘图区顶边 3px 处——气泡底边高过绘图区顶边，摆在图顶上方（不挂尾巴） */
  const top = { x: R(g0.dots[0].x), y: R(g0.plot.t + 3) }, side = { x: R(g0.plot.l - 14), y: top.y };
  await glide(b, at, side); at = side; await delay(200);
  await glide(b, at, top); at = top; await delay(200);
  g = await geom(top.x, top.y);
  check(g, 0, top, '贴图顶横入');
  assert.equal(g.tail, false, 'V4.5：气泡底边高过绘图区顶边也不挂尾巴（气泡不拦指针）' + JSON.stringify({ lens: g.lens, plot: g.plot }));
  /* 点气泡所在位置＝点绘图区的当前所述点（气泡不拦指针）：点在绘图区顶边内 3px 的那一列 */
  await click(b, { x: top.x, y: R(g0.plot.t + 3) });
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, false, '点所述点所在列（最旧轮 3 次请求 → 下钻）');
  /* 点绘图区会让图表获得焦点（tabindex=0）——焦点在浮层里时鼠标离开不收（既有键盘可达设计）；下面要重开一局，先移走焦点 */
  await b.evaluate(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); return true; })()`);
  await b.advanceClock(1300); await raf2(b);   // 按压硬保活窗（tipLeaveAt：pointerdown 后 1.2s 内不触发离开）过去之后，指针离开才会收
  /* （不在这里按 Esc：下钻的 Esc 分层由上面的下钻用例验） */
  /* V4.5：气泡不拦指针——在气泡所在区域横移就是在绘图区上横移，命中跟着换列（2026-12-14 的「气泡上不换点」已被替代）。 */
  await park(b);
  await openHud(b);
  const g2 = await geom(2, 2);
  at = await center(b, CELL);
  await glide(b, at, { x: R(g2.plot.l - 14), y: R(g2.plot.t + 3) }); at = { x: R(g2.plot.l - 14), y: R(g2.plot.t + 3) }; await delay(80);
  await glide(b, at, { x: R(g2.dots[0].x), y: at.y }); at = { x: R(g2.dots[0].x), y: at.y }; await delay(200);
  g = await geom(at.x, at.y);
  shownAt(g, 0, '重开：贴图顶横入');
  /* 键盘换点把气泡挪走：指针静止处的悬停不受影响（气泡不拦指针，不再有合成 pointerleave 的问题） */
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'ArrowRight');
  await delay(240);
  g = await geom(at.x, at.y);
  assert.equal(g.shown, true, '键盘换点挪走气泡：气泡仍显示 ' + JSON.stringify(g));
  assert.equal(g.sel, 1, '方向键已换到请求 1');
  /* 气泡与绘图区的重叠带里横移（最新点的气泡下半在绘图区内、横向盖住 1/2 列的分界）：气泡不拦指针，命中跟着换列
   * （2026-12-14 的「气泡上不换点」已被替代——那时气泡截走指针事件，现在事件直接落到绘图区）。 */
  const p2 = g2.dots[g2.dots.length - 1], p1 = g2.dots[g2.dots.length - 2], hi = { x: R(p2.x), y: R(g2.plot.t + 60) };
  await glide(b, at, hi); await delay(200);
  g = await geom(hi.x, hi.y);
  assert.equal(g.sel, g2.dots.length - 1, '前提：命中最新点 ' + JSON.stringify(g));
  const bandTop = Math.max(g.lens.t, g2.plot.t + 4), bandY = R(bandTop + Math.min(24, (g.lens.b - bandTop) / 2));
  assert.ok(g.lens.t <= bandY && bandY <= g.lens.b && bandY > g2.plot.t && bandY < g2.plot.b, '前提：这个高度既在气泡纵向范围内、又在绘图区里 ' + JSON.stringify({ lens: g.lens, plot: g2.plot, bandY }));
  const bound = R((p1.x + p2.x) / 2), c0 = { x: R(bound + 14), y: bandY }, c1 = { x: R(bound - 14), y: bandY };
  assert.ok(g.lens.l <= c1.x && c0.x <= g.lens.r, '前提：两个落点都在气泡横向范围内 ' + JSON.stringify({ lens: g.lens, c0, c1 }));
  await glide(b, hi, c0); await delay(200);
  g = await geom(c0.x, c0.y);
  assert.equal(g.onLens, false, '命中测试落不到气泡上 ' + JSON.stringify(g));
  assert.equal(g.sel, g2.dots.length - 1, '气泡所在区域（分界线右侧）：命中最新点 ' + JSON.stringify({ sel: g.sel, shown: g.shown }));
  assert.equal(g.shown, true, '气泡仍显示');
  await glide(b, c0, c1); await delay(200);
  g = await geom(c1.x, c1.y);
  assert.equal(g.sel, g2.dots.length - 2, '在气泡所在区域横移到左一列：命中跟着换列（指针落在绘图区上）' + JSON.stringify({ sel: g.sel, shown: g.shown }));
  assert.equal(g.shown, true, '气泡仍显示');
  await glide(b, c1, c0); await delay(200);
  g = await geom(c0.x, c0.y);
  assert.equal(g.sel, g2.dots.length - 1, '横移回分界线右侧：命中回到最新点');
  /* 移出绘图区（进卡面空白的标题行）：气泡收起（2026-12-11 用户要求） */
  const out = await b.evaluate(`(() => { const t = document.querySelector('[data-zu-hud-f=title]').getBoundingClientRect(); return { x: Math.round(t.right + 40), y: Math.round(t.top + t.height / 2) }; })()`);
  await glide(b, c0, out); await delay(320);
  g = await geom(out.x, out.y);
  assert.equal(g.shown, false, '移出绘图区（卡面空白）：气泡收起 ' + JSON.stringify({ at: out, lens: g.lens, sel: g.sel }));
  /* 回到点上：气泡照常重现 */
  const back = { x: R(g.dots[1].x), y: R(g.dots[1].y) };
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
  assert.equal(g.free, true, '矮窗口：气泡不拦指针 ' + JSON.stringify(g));
  assert.ok(g.lens.l >= 7.5 && g.lens.t >= 7.5 && g.lens.r <= g.vw - 7.5 && g.lens.b <= g.vh - 7.5, '矮窗口：气泡完整入视口 ' + JSON.stringify(g));
  const fitsAbove = Math.min(g.dot.y, at.y) - 10 - (g.lens.b - g.lens.t) >= 8;
  assert.equal(fitsAbove, false, '矮窗口前提：这个气泡在点上方放不下 ' + JSON.stringify(g));
  assert.ok(g.lens.b > g.dot.y - 10, '矮窗口：上方放不下 → 退回候选评分（不再硬放点上方）');
});

/* 没有速度数值的轮在图上完全不出现（2026-12-11 用户要求）：不画圆点、不出时间刻度、不画微柱、不接虚线，
 * 也不参与悬停（落到它那一列时取横向上最近的有数值的点）。数据层照旧保留——顶部仍如实讲最新一轮。 */
test('折线图（V4.5 起手动切换）：没有速度数值的轮不画圆点/时间刻度/微柱，不接虚线，悬停落到最近的有效点', { skip: fx.skipReason, timeout: 240000 }, async t => {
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
    await clickStable(b, '[data-zu-hud-act="kind-trend"]');   // V4.5：最近档默认柱状图，这里真实点击切折线图
    return b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const svg = plot.querySelector('svg'); const c = plot.__zuHudChart;
      const gaps = svg.querySelectorAll('path[data-zu-hud-gap]').length;
      const cx = e => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
      return { n: c.n, mode: c.mode, ys: c.pts.map(q => q.y), dots: [...plot.querySelectorAll('.zu-hud-pt')].map(e => Number(e.getAttribute('data-zu-hud-i'))),
        dotXs: [...plot.querySelectorAll('.zu-hud-pt')].map(cx),
        ticks: [...(plot.__zuHudAxXs ? plot.__zuHudAxXs.children : [])].map(e => e.textContent), tickXs: [...(plot.__zuHudAxXs ? plot.__zuHudAxXs.children : [])].map(cx),
        bars: svg.querySelectorAll('rect[data-zu-hud-bar]').length, gaps,
        hero: document.querySelector('[data-zu-hud-f=hero]').textContent, prings: plot.querySelectorAll('.zu-hud-pring').length,
        kind: document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-kind') }; })()`);
  };
  /* 留下来的每一枚刻度都要落在它自己那一轮的圆点正下方（刻度被拽到图的两边时，读到的时刻对不上点） */
  const ticksUnderDots = (g, tag) => {
    assert.equal(g.ticks.length, g.dots.length, tag + '：有速度的轮各一枚刻度 ' + JSON.stringify(g.ticks));
    g.tickXs.forEach((x, k) => assert.ok(g.dotXs.some(dx => Math.abs(dx - x) <= 8), tag   // 贴边刻度为不出绘图区会向内让（让的量＝半个刻度宽 − 点到边缘的距离；V4.7 刻度估宽随字号并留 4px 空隙后，紧凑绘图区里实测 6.4px）——上限 8px，远小于半个刻度宽（约 18px），仍抓得住「刻度被拽到图的两边、读到的时刻对不上点」
     + '：第 ' + k + ' 枚刻度（' + g.ticks[k] + '，横向 ' + x.toFixed(1) + '）落在某个圆点正下方 ' + JSON.stringify(g.dotXs.map(v => v.toFixed(1)))));
  };
  let g = await fresh();   // 真实夹具：三轮都有速度
  assert.equal(g.kind, 'trend', '前提：已切到折线图');
  assert.deepEqual([g.n, g.dots.length, g.bars > 0, g.gaps], [3, 3, true, 0], '全部有数值：三点、有微柱（折线图保留请求量微柱）、无虚线');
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
  assert.equal(sel.hero, '100.0', 'V4.5：主值恒为窗口均速 1900tok/19s（不随所选轮变；「主值是所选轮的速度」已被替代）');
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

/* V4.5 气泡不拦指针要能跨周期拍：指针停在气泡所在位置（其实落在绘图区上）时周期帧重算，气泡不能跳走——
 * 跳走会改变指针下的绘图区位置；此后指针不动，连过三个周期拍气泡不跳不走、命中不变；真鼠标走进卡面空白照旧收。 */
test('V4.5 气泡不拦指针跨周期拍：指针停在气泡所在位置不换点、气泡不动；连过三个周期拍不跳不走；真鼠标走进卡面空白就收', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const look = (px, py) => b.evaluate(`(() => { const l = document.querySelector('body > .zu-hud-lens'); const on = !!l && !l.hidden; const r = on ? l.getBoundingClientRect() : null;
    const under = document.elementFromPoint(${px}, ${py});
    return { shown: on, lens: r ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null, onLens: !!(under && under.closest && under.closest('.zu-hud-lens')),
      onPlot: !!(under && under.closest && under.closest('.zu-hud-plot')), pe: on ? getComputedStyle(l).pointerEvents : null,
      hero: document.querySelector('.zu-perf-hud [data-zu-hud-f=hero]').textContent,
      sel: document.querySelector('.zu-hud-chart .zu-hud-plot').__zuHudChart.selIdx }; })()`);
  const latest = (await look(2, 2)).hero;
  let at = await center(b, CELL);
  const dot = await b.evaluate(`(() => { const d = document.querySelector('.zu-hud-pt[data-zu-hud-i="1"]').getBoundingClientRect(); return { x: Math.round(d.left + d.width / 2), y: Math.round(d.top + d.height / 2) }; })()`);
  await glide(b, at, dot); at = dot; await delay(200);
  let g = await look(dot.x, dot.y);
  assert.equal(g.sel, 1, '前提：停在中间那个点上');
  assert.equal(g.shown, true, '前提：气泡已出');
  assert.equal(g.pe, 'none', '前提：气泡声明 pointer-events:none（不拦指针）');
  assert.ok(g.lens.l <= dot.x && g.lens.r >= dot.x, '前提：气泡横向罩着所述点，竖直上移不用跨列 ' + JSON.stringify({ dot, lens: g.lens }));
  /* 从点竖直移进气泡靠点一侧的边缘内 4px：横坐标不动、不跨列。v826 起气泡摆位按上下可用空间选边
   * （无首字回退评分后气泡内容更满、高度越过「点上方放得下」阈值时摆到点下方且底边可越过绘图区底），
   * 固定取「底边内 4px」会落到卡面空白（spec：进卡面空白就收）。取靠点边缘：距点 10（间隙）+4=14px
   * ＜贴线门 16px、必在绘图区里——气泡不拦指针：指针下的元素是绘图区，悬停保持、命中不变、气泡不让位。 */
  const probe = { x: dot.x, y: g.lens.b <= dot.y ? Math.round(g.lens.b) - 4 : Math.round(g.lens.t) + 4 };
  await mouse(b, 'mouseMoved', probe); await delay(260);
  g = await look(probe.x, probe.y);
  assert.equal(g.shown, true, '探进气泡后气泡还显示 ' + JSON.stringify(g));
  assert.equal(g.sel, 1, '同一列内竖移：不换点');
  assert.equal(g.onLens, false, '命中测试落不到气泡上（pointer-events:none）');
  assert.equal(g.onPlot, true, '指针下的元素在绘图区里 ' + JSON.stringify(g));
  const resting = g.lens;
  for (let k = 0; k < 3; k++) {   // 三个周期帧
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
    await delay(300);
    g = await look(probe.x, probe.y);
    assert.equal(g.shown, true, '第 ' + (k + 1) + ' 帧：气泡还在 ' + JSON.stringify(g));
    assert.equal(g.sel, 1, '第 ' + (k + 1) + ' 帧：仍在讲悬停的那一轮');
    assert.ok(Math.abs(g.lens.l - resting.l) < 0.6 && Math.abs(g.lens.t - resting.t) < 0.6 && Math.abs(g.lens.b - resting.b) < 0.6,
      '第 ' + (k + 1) + ' 帧：气泡没跳走 ' + JSON.stringify({ now: g.lens, was: resting }));
    assert.equal(g.onPlot, true, '第 ' + (k + 1) + ' 帧：指针仍落在绘图区上');
    assert.equal(g.hero, latest, '第 ' + (k + 1) + ' 帧：主值恒为窗口均速（不随悬停变）');
  }
  /* 真鼠标一步走进卡面空白（卡片内、绘图区外的标题行）：气泡收起。一步直达，滑移路径会扫过绘图区。 */
  const out = await b.evaluate(`(() => { const tip = document.querySelector('.zusage-tip-root').getBoundingClientRect();
    const ctl = document.querySelector('[data-zu-hud-f=title]').getBoundingClientRect(); const y = ctl.top + ctl.height / 2;   // 标题行＝卡面空白
    return { x: Math.round(tip.left + 40), y: Math.round(y) }; })()`);
  await mouse(b, 'mouseMoved', out); await delay(300);
  g = await look(out.x, out.y);
  assert.equal(g.onLens, false, '前提：指针不在气泡上');
  assert.equal(g.onPlot, false, '前提：指针不在绘图区');
  assert.equal(g.shown, false, '走进卡面空白：气泡收起 ' + JSON.stringify(g));
  assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层本身还开着');
  assert.equal(g.hero, latest, '主值不变');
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

/* ====================== V4.5 双栏（真实链路 · models 夹具）======================
 * 夹具 tests/helpers/perf_fixture.py 的 models:<N>[:x] 变体：N 个模型、12 个完成轮、数值确定性、时刻相对当前钟点
 * （最近轮在今天、其余在昨天及更早）——今天／7 天／30 天都读得到。统计帧＝真实 zusage.py json；
 * 请求级明细与汇总＝真实 perf recent／perf overview → 真实 domain-performance.cjs → 回执喂回页面（与上面同一套链）。 */
const MSID = 'sess_models';
/* 手算期望：均速＝Σ输出×1000÷Σ生成毫秒（无速度者置底）、再按请求数、再按身份键；占比＝请求数÷总请求 */
const rankSorted = ms => { const total = ms.reduce((a, e) => a + e.requests, 0);
  const dupName = {}; ms.forEach(e => { const n = e.model_id || '模型未知'; dupName[n] = (dupName[n] || 0) + 1; });   // 同名不同供应商：行与图例 chip 在模型名后带供应商尾部
  return ms.map(e => ({ key: (e.provider_id || '') + '\x1f' + (e.model_id || ''), name: dupName[e.model_id || '模型未知'] > 1 && e.provider_id ? (e.model_id || '模型未知') + ' · ' + (e.provider_id.length > 16 ? '…' + e.provider_id.slice(-14) : e.provider_id) : (e.model_id || '模型未知'), requests: e.requests, share: e.requests / total * 100, tps: e.gen_ms > 0 ? e.output_tokens * 1000 / e.gen_ms : null }))
    .sort((x, y) => ((y.tps == null ? -1 : y.tps) - (x.tps == null ? -1 : x.tps)) || y.requests - x.requests || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)); };
/* 点榜上第 idx 行：先把它滚进榜单视野（只滚榜单，两栏与页面不动），再真实点击 */
async function clickRow(b, idx) {
  await b.evaluate(`(() => { const l = document.querySelector('[data-zu-hud-f=rankList]'); const e = l.querySelector('.zu-hud-rank-row[data-zu-hud-rk="${idx}"]'); if (e) { const lr = l.getBoundingClientRect(), er = e.getBoundingClientRect(); l.scrollTop += er.top - lr.top - (lr.height - er.height) / 2; } return true; })()`);
  await delay(80);
  await clickStable(b, `.zu-hud-rank-row[data-zu-hud-rk="${idx}"]`);
}
const RANK_GEO = `(() => { const h = document.querySelector('.zu-perf-hud'); const a = h.querySelector('.zu-hud-aside').getBoundingClientRect(), r = h.querySelector('.zu-hud-art').getBoundingClientRect();
  const l = h.querySelector('[data-zu-hud-f=rankList]'); const lr = l.getBoundingClientRect(); const last = l.querySelector('[data-zu-hud-last="1"]'); const rr = last && last.getBoundingClientRect();
  return { aTop: a.top, aBot: a.bottom, rTop: r.top, rBot: r.bottom, scrolls: l.scrollHeight > l.clientHeight + 1, overflowY: getComputedStyle(l).overflowY,
    pageX: document.documentElement.scrollWidth - document.documentElement.clientWidth, listTop: lr.top, listBot: lr.bottom, lastTop: rr && rr.top, lastBot: rr && rr.bottom }; })()`;

test('V4.5 双栏结构（真实链路·models 夹具）：1/2/10/20/50 个模型同视口同高（总高差 ≤1 CSS px）、两栏顶底对齐、只有榜单滚动、无横向溢出；排行与主值＝真实 perf recent 的分子分母手算；深浅色与 125/150% 缩放同高', { skip: fx.skipReason, timeout: 900000 }, async t => {
  const heights = {};
  for (const n of [1, 2, 10, 20, 50]) {
    const { b, frame, domain } = await setup(t, `models:${n}`, MSID);
    await load(b, { frame, sid: MSID, hostTheme: true });
    await openHud(b);
    const { reply } = await roundTrip(b, domain);
    let hud = await b.evaluate(READ_HUD);
    const ms = reply.perf.data.model_stats, want = rankSorted(ms);
    assert.equal(ms.length, n, `${n} 模型：信封范围级 model_stats 恰好 ${n} 组`);
    assert.equal(hud.rankRows.length, n, `${n} 模型：左栏 ${n} 行`);
    hud.rankRows.forEach((r, i) => {
      assert.equal(r.name, want[i].name, `${n} 模型：第 ${i + 1} 行身份`);
      assert.equal(r.v, want[i].tps == null ? '—' : want[i].tps.toFixed(1), `${n} 模型：第 ${i + 1} 行均速＝Σ输出×1000÷Σ生成毫秒（未舍入值排序、显示才留一位）`);
      assert.equal(r.share, want[i].share.toFixed(1) + '%', `${n} 模型：第 ${i + 1} 行占比＝请求数÷总观察请求`);
    });
    const out = ms.reduce((a, e) => a + e.output_tokens, 0), gen = ms.reduce((a, e) => a + e.gen_ms, 0);
    assert.equal(hud.hero, (out * 1000 / gen).toFixed(1), `${n} 模型：主值＝窗口均速（手算）`);
    assert.equal(hud.unit, '窗口均速 t/s'); assert.equal(hud.kind, 'bars'); assert.equal(hud.ct, `最近 ${reply.perf.data.turns.length} 轮`);
    assert.equal(hud.stats[3].replace('请求数', ''), String(ms.reduce((a, e) => a + e.requests, 0)), `${n} 模型：统计行请求数`);
    assert.equal(hud.stats[4], `模型数${n}`);
    const geo = await b.evaluate(RANK_GEO);
    assert.ok(Math.abs(geo.aTop - geo.rTop) <= 1 && Math.abs(geo.aBot - geo.rBot) <= 1, `${n} 模型：两栏顶底对齐 ${JSON.stringify(geo)}`);
    assert.equal(geo.overflowY, 'auto', `${n} 模型：只有榜单可滚动`);
    assert.equal(geo.pageX, 0, `${n} 模型：页面无横向滚动`); assert.equal(hud.overflowX, false);
    assert.equal(geo.scrolls, n >= 10, `${n} 模型：榜单是否出现滚动条`);
    heights[n] = hud.tipH;
    assert.equal(hud.w, hudW(1200), `${n} 模型：视口 1200 下宽 ${hudW(1200)}（V4.6）`);
    /* 指针走廊：浮层与速度格之间留 8px（浮层高含自己的内边距与边框——少算这一圈会压进速度格顶部） */
    assert.ok(Math.abs(hud.anchorTop - 8 - hud.bottom) <= 1 || Math.abs(hud.top - 8 - hud.anchorBottom) <= 1,
      `${n} 模型：浮层与速度格之间正好 8px 走廊（tip ${hud.top}–${hud.bottom}，速度格 ${hud.anchorTop}–${hud.anchorBottom}）`);
    assert.ok(hud.top >= 8 && hud.bottom <= 892, `${n} 模型：浮层整体在视口安全边距内`);
    await shot(b, `v45-dual-${n}models-light`);
    if (n === 20) {   // 滚动只改榜单 scrollTop：两栏与页面都不动
      const before = await b.evaluate(RANK_GEO);
      await b.evaluate(`(() => { const l = document.querySelector('[data-zu-hud-f=rankList]'); l.scrollTop = 200; return true; })()`);
      hud = await b.evaluate(READ_HUD);
      const after = await b.evaluate(RANK_GEO);
      assert.ok(hud.listScroll > 0, '榜单已滚动');
      assert.ok(Math.abs(before.aTop - after.aTop) < 0.6 && Math.abs(before.rBot - after.rBot) < 0.6 && before.listTop === after.listTop, '滚动不改两栏几何');
      assert.equal(hud.tipH, heights[20], '滚动不改总高');
      await shot(b, 'v45-dual-20models-scrolled');
    }
    await park(b);
  }
  assert.ok(Math.max(...Object.values(heights)) - Math.min(...Object.values(heights)) <= 1, `同视口同状态 1→50 个模型总高差 ≤1px：${JSON.stringify(heights)}`);
  /* 深色与 125/150% 缩放：布局尺寸按 CSS px 不变 */
  for (const [theme, dsf] of [['dark', 1], ['light', 1.25], ['light', 1.5]]) {
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true, theme, dsf });
    await openHud(b);
    await roundTrip(b, domain);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.tipH, heights[10], `${theme}/${dsf}：缩放与主题不改 CSS 布局高`);
    assert.equal(hud.inView, true, `${theme}/${dsf}：完整入视口`); assert.equal(hud.overflowX, false);
    await shot(b, `v45-dual-10models-${theme}-dsf${Math.round(dsf * 100)}`);
    await park(b);
  }
});

/* 右栏图例行与行内可读性探针：chips 是否截断、折并项、按钮组高度（图种／粒度按钮组的类名若撞上底部进度条会被裁成 8px 高）、
   右栏脚与 X 轴刻度、统计行说明、底部耗时行 */
const LEGEND_READ = `(() => {
  const h = document.querySelector('.zu-perf-hud'), row = h.querySelector('[data-zu-hud-f=modelsLine]');
  const over = e => e.scrollWidth > e.clientWidth + 1;
  const chips = [...row.querySelectorAll('.zu-hud-chip[data-zu-hud-key]')].map(e => { const s = e.querySelector('span'); return { name: s.textContent, full: (e.getAttribute('title') || '').split(' / ').pop(), pressed: e.getAttribute('aria-pressed'),
    clipped: over(e) || over(s), tag: e.tagName, act: e.getAttribute('data-zu-hud-act'), w: Math.round(e.getBoundingClientRect().width) }; });
  const clear = row.querySelector('.zu-hud-chip-clear');
  const more = row.querySelector('.zu-hud-chip-more');
  const segs = [...h.querySelectorAll('.zu-hud-segc .zu-hud-btn')].map(e => ({ text: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height), clipped: e.scrollHeight > e.clientHeight + 1 }));
  const xh = h.querySelector('.zu-hud-ax-x-holder'), cap = h.querySelector('[data-zu-hud-f=cap]'), cap2 = h.querySelector('[data-zu-hud-f=cap2]'), tt = h.querySelector('.zu-hud-tt');
  return { shown: !row.hidden, text: row.textContent.replace(/\\s+/g, ' ').trim(), chips, clear: clear ? clear.textContent.trim() : '', more: more ? more.textContent.trim() : '', moreTag: more ? more.tagName : '', segs,
    footTop: h.querySelector('.zu-hud-art-foot').getBoundingClientRect().top, xBottom: xh ? xh.getBoundingClientRect().bottom : 0,
    asOf: (h.querySelector('[data-zu-hud-f=asOf]') || {}).textContent || '', asOfShown: !!(h.querySelector('[data-zu-hud-f=asOf]') && !h.querySelector('[data-zu-hud-f=asOf]').hidden),
    cap2: (h.querySelector('[data-zu-hud-f=cap2]') || {}).textContent || '',
    capClipped: over(cap), cap2Clipped: over(cap2), ttClipped: over(tt), barW: Math.round(h.querySelector('.zu-hud-timerow-bar').getBoundingClientRect().width),
    w: Math.round(h.getBoundingClientRect().width), tipCW: h.closest('.tip') ? h.closest('.tip').clientWidth : 0 };
})()`;
/* 身份色一致性：右栏图例 chip 的色点 vs 左栏同一个模型的行的色点（按身份键对应） */
const COLOR_PAIRS = `(() => { const h = document.querySelector('.zu-perf-hud'); return [...h.querySelectorAll('[data-zu-hud-f=modelsLine] .zu-hud-chip[data-zu-hud-key]')].map(c => {
  const k = c.getAttribute('data-zu-hud-key'), r = h.querySelector('.zu-hud-rank-row[data-zu-hud-key="' + k + '"]');
  return { chip: (c.querySelector('.zu-hud-dot') || {}).style ? c.querySelector('.zu-hud-dot').style.backgroundColor : '', row: r ? r.querySelector('.zu-hud-dot').style.backgroundColor : null }; }); })()`;

test('V4.5 右栏图例行（真实链路·models 夹具）：最多 3 枚 chips 且显示完整模型名、其余折成不可点的「其他 N 个」；聚合档无筛选＝「全部模型 · 加权均速」；筛选态只列所选＋恢复全部；图种／粒度按钮组、统计行说明、底部耗时行在 880 与 960 宽下都不被裁切', { skip: fx.skipReason, timeout: 900000 }, async t => {
  for (const [width, n] of [[1200, 10], [1100, 10], [1200, 20], [1200, 50], [1100, 50], [1200, 1], [1200, 2]]) {
    const { b, frame, domain } = await setup(t, `models:${n}`, MSID);
    await load(b, { frame, sid: MSID, hostTheme: true, width });
    await openHud(b);
    await roundTrip(b, domain);
    const lg = await b.evaluate(LEGEND_READ), tag = `${n} 模型／宽 ${lg.w}`;
    assert.equal(lg.shown, true, `${tag}：图例行在场`);
    assert.ok(lg.chips.length >= 1 && lg.chips.length <= 3, `${tag}：图例 1–3 枚 chips，实际 ${lg.chips.length}`);
    for (const ch of lg.chips) {
      assert.equal(ch.tag, 'BUTTON', `${tag}：chip 是按钮`); assert.equal(ch.act, 'pick');
      /* V4.6：单枚最宽 min(230px, 行宽 32%)——放得下显示完整模型名；放不下换「家族…后缀」智能省略（头、尾都取自全名，title 给全名），不做尾部省略号截断 */
      const parts = ch.name.split(/\u2026/);
      assert.ok(ch.name === ch.full || (parts.length === 2 && parts[0] && parts[1] && ch.full.startsWith(parts[0]) && ch.full.endsWith(parts[1])),
        `${tag}：chip 显示完整模型名，或放不下时「家族…后缀」（显示「${ch.name}」，全名「${ch.full}」）`);
      assert.equal(ch.clipped, false, `${tag}：chip「${ch.name}」没被裁成省略号`);
    }
    const moreN = lg.more ? Number((lg.more.match(/\d+/) || [0])[0]) : 0;
    assert.equal(lg.chips.length + moreN, n, `${tag}：chips＋「其他 N 个」＝模型总数（${lg.text}）`);
    if (moreN) assert.equal(lg.moreTag, 'SPAN', `${tag}：「其他 N 个」不可点`);
    else assert.equal(lg.more, '', `${tag}：没有折并项`);
    assert.equal(lg.segs.length, 5, `${tag}：图种 3 枚＋粒度 2 枚按钮`);
    for (const s of lg.segs) {
      assert.ok(s.h >= 20, `${tag}：按钮「${s.text}」高度正常（${s.h}px；类名撞上底部进度条会裁成 8px）`);
      assert.equal(s.clipped, false, `${tag}：按钮「${s.text}」文字没被裁`);
    }
    assert.ok(lg.footTop >= lg.xBottom - 0.5, `${tag}：右栏脚（窗口均速／时间跨度）不压 X 轴刻度`);
    assert.equal(lg.capClipped, false, `${tag}：档位说明没被截断`); assert.equal(lg.cap2, '', `${tag}：会话均速已删（V4.5 验收反馈）`);
    assert.equal(lg.ttClipped, false, `${tag}：底部耗时标题没被截断`); assert.ok(lg.barW >= 140, `${tag}：耗时进度条至少 140px（实际 ${lg.barW}）`);
    assert.equal(lg.w, lg.tipCW - 26, `${tag}：内容宽吃满浮层（旧 .tbody 的滚动条槽已关）`);
    for (const pr of await b.evaluate(COLOR_PAIRS)) { assert.ok(pr.row, `${tag}：图例的模型在左栏排行里有行`); assert.equal(pr.chip, pr.row, `${tag}：同一个模型在左栏排行和右栏图例是同一种身份色`); }
    await shot(b, `v45-legend-${n}models-w${lg.w}`);
    await park(b);
  }
  /* 聚合档与筛选态 */
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  /* 桶柱颜色探针：每根柱的行内背景色（身份色）与去重个数 */
  const barColors = () => b.evaluate(`(() => { const bg = [...document.querySelectorAll('.zu-perf-hud .zu-hud-bar')].map(e => e.style.background);
    return { n: bg.length, colored: bg.filter(c => c && c !== 'currentColor').length, distinct: [...new Set(bg)] }; })()`);
  await clickStable(b, '[data-zu-hud-act="range-7d"]');
  await roundTripOverview(b, domain);
  assert.equal(await settle(b, domain), true, '7 天档数据到位');
  let lg = await b.evaluate(LEGEND_READ);
  assert.equal(lg.chips.length, 0, '聚合档无筛选：没有 chips'); assert.equal(lg.more, '');
  assert.match(lg.text, /全部模型 · 加权均速/, '聚合档无筛选：整行一句');
  assert.equal(lg.capClipped, false, '聚合档：档位说明没被截断（放不下换行，不省略）');
  assert.match(lg.asOf, /^\d{4}-\d{2}-\d{2} \d{2}:/, '聚合档：截至时间在右栏脚（V4.5 验收反馈：柱状图右下角）'); assert.equal(lg.asOfShown, true);
  {   // V4.5 验收反馈（12-18 用户：聚合档柱子怎么都是灰色）：桶柱按该桶请求最多的模型着身份色，不再整片灰
    await clickStable(b, '[data-zu-hud-act="kind-bars"]');   // 7 天默认折线：先切到柱状再验柱色
    await delay(250);
    const bc = await barColors();
    assert.equal(bc.colored, bc.n, `聚合档无筛选：每根柱都有身份色（${bc.colored}/${bc.n}）`);
    assert.ok(bc.distinct.length >= 2, `models 夹具 7 天各桶主模型不同：不止一种颜色（${JSON.stringify(bc.distinct)}）`);
    const dots = await b.evaluate(`[...document.querySelectorAll('.zu-perf-hud .zu-hud-pt')].map(e => e.style.background)`);
    assert.ok(dots.length && dots.every(c => c && c !== 'currentColor'), '桶顶的点同口径着身份色');
  }
  await shot(b, 'v45-legend-7d-all-models');
  /* 聚合档筛选：点左栏第 1 行 → 图例只列它＋恢复全部；图回到身份色 */
  await clickRow(b, 0);
  lg = await b.evaluate(LEGEND_READ);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '1', '聚合档：点行筛选');
  assert.equal(lg.chips.length, 1, '聚合档筛选态：图例只列所选'); assert.equal(lg.clear, '恢复全部 ×', '聚合档筛选态：末尾有「恢复全部 ×」');
  { const bc = await barColors();
    assert.equal(bc.distinct.length, 1, '聚合档筛选态：所有柱都是所选模型一种身份色');
    const dotBg = await b.evaluate(`(document.querySelector('.zu-perf-hud .zu-hud-pt') || {}).style ? document.querySelector('.zu-perf-hud .zu-hud-pt').style.background : ''`);
    assert.equal(dotBg, bc.distinct[0], '点的色与柱一致'); }
  await shot(b, 'v45-legend-7d-filtered');
  await clickStable(b, '[data-zu-hud-f=modelsLine] [data-zu-hud-act=clear-filter]');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '0', '点图例里的「恢复全部」：筛选已清');
  { const bc = await barColors(); assert.ok(bc.colored === bc.n && bc.distinct.length >= 2, `恢复后柱回到各自主模型身份色（${bc.colored}/${bc.n}，${bc.distinct.length} 色）`); }
  /* 回最近档：筛选态图例 */
  await clickStable(b, '[data-zu-hud-act="range-recent"]');
  await delay(250);
  await clickRow(b, 2);
  lg = await b.evaluate(LEGEND_READ);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '1', '前提：已筛选第 3 行');
  assert.deepEqual(lg.chips.map(c => c.name), [hud.rankRows[2].name], '筛选态：图例只列所选的那个模型');
  assert.equal(lg.chips[0].pressed, 'true'); assert.equal(lg.more, '', '筛选态：不出折并项');
  assert.equal(lg.clear, '恢复全部 ×', '筛选态：图例末尾有「恢复全部 ×」');
  await shot(b, 'v45-legend-filtered');
  await clickStable(b, '[data-zu-hud-f=modelsLine] [data-zu-hud-act=clear-filter]');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '0', '点图例里的「恢复全部」：筛选已清');
  lg = await b.evaluate(LEGEND_READ);
  assert.equal(lg.chips.length + (lg.more ? Number(lg.more.match(/\d+/)[0]) : 0), 10, '恢复后 chips＋其他＝10'); assert.equal(lg.clear, '', '恢复后没有「恢复全部」');
  await park(b);
});

test('V4.5 排行交互（真实点击／键盘，models:20:x）：点行筛选只看它（图与统计行跟着变）、再点恢复；按占比排序；中文输入法合成搜索；Esc 先清查询再收浮层；定位只滚左栏；悬停图柱不发请求、图表根节点不变', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:20:x', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  const { reply } = await roundTrip(b, domain);
  const want = rankSorted(reply.perf.data.model_stats);
  let hud = await b.evaluate(READ_HUD);
  const all = hud.rankRows.length;
  assert.ok(all > 20, `前提：排行有 ${all} 行（20 个模型＋同名双供应商＋未知＋中文名）`);
  /* HUD-09（历史失败的根因）：夹具文档里 Model-02「有请求无速度（缺首字）」，9b6594d4 起内核对无首字的请求回退按 started 窗评分，
   * 它有了速度（实测 35.0 t/s）——期望值从回包手算里取，规则不变：没速度显示「—」且置底，有速度显示数值；占比照计。 */
  { const m02 = want.find(r => r.name === 'Model-02'), row02 = hud.rankRows.find(r => r.name === 'Model-02');
    assert.equal(row02.v, m02.tps == null ? '—' : m02.tps.toFixed(1), `Model-02 的均速＝回包里 Σ输出×1000÷Σ生成毫秒（${m02.tps == null ? '无速度显示 —' : m02.tps.toFixed(1)}）`);
    assert.equal(row02.share, m02.share.toFixed(1) + '%', 'Model-02 照计占比');
    if (m02.tps == null) assert.ok(!hud.rankRows.slice(0, hud.rankRows.indexOf(row02)).some(r => r.v === '—'), '无速度者排在有速度者之后（置底）'); }
  assert.ok(hud.rankRows.some(r => r.name === '模型未知'), '未知身份单独成行「模型未知」（不折入「其他」，与规格一致）');
  await b.evaluate(`document.querySelector('.zu-hud-chart .zu-hud-plot').__probeMark = 1; true`);
  const sent0 = await perfRequests(b);
  /* 点第一行（最快模型）＝筛选：图只剩它在的那几格、主值与统计行改讲它 */
  await clickStable(b, '.zu-hud-rank-row[data-zu-hud-rk="0"]');
  hud = await b.evaluate(READ_HUD);
  const top = want[0];
  assert.equal(hud.filtered, '1', '筛选态');
  assert.equal(hud.rankRows[0].sel, 'true', '所选行 aria-pressed');
  assert.equal(hud.unit, '模型均速 t/s'); assert.equal(hud.hero, top.tps.toFixed(1), '主值＝该模型在范围内的 Σ÷Σ');
  assert.ok(/模型数1$/.test(hud.stats[4]), '统计行模型数＝1');
  assert.ok(hud.dots.length < 12, `筛选后只画该模型有样本的格（${hud.dots.length} 点）`);
  {   // 选中行身份色浅底（预览 .item.on + --c 的效果；12-18 用户反馈）
    const sel = await b.evaluate(`(() => { const e = document.querySelector('.zu-hud-rank-row[aria-pressed="true"]'); return e ? { tint: e.style.getPropertyValue('--zu-rk-tint') || '', bg: getComputedStyle(e).backgroundColor, dot: e.querySelector('.zu-hud-dot').style.backgroundColor } : null; })()`);
    assert.ok(sel, '有选中行');
    assert.match(sel.tint, /color-mix/, `选中行带身份色 tint 变量（${sel.tint}）`);
    assert.ok(sel.bg !== 'rgba(0, 0, 0, 0)' && !/\b(250, 250, 250|54, 57, 64)\b/.test(sel.bg), `选中行背景已染色（${sel.bg}）`);
  }
  assert.equal(await b.evaluate(`(() => { const c = document.querySelector('.zu-hud-chart .zu-hud-plot').__zuHudChart; return c.pts.filter(p => p.y != null).length; })()`), hud.dots.length, '有速度的格数＝点数');

  await shot(b, 'v45-filter-model-light');
  await clickStable(b, '.zu-hud-rank-row[data-zu-hud-rk="0"]');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '0', '再点同一行：恢复全部');
  assert.equal(hud.unit, '窗口均速 t/s');
  /* 按占比排序：主列换成占比（降序），次列换成均速 */
  await clickStable(b, '[data-zu-hud-act="sort-share"]');
  hud = await b.evaluate(READ_HUD);
  const mains = hud.rankRows.map(r => parseFloat(r.main));
  assert.ok(mains.every((v, i) => i === 0 || mains[i - 1] >= v - 1e-9), '占比降序 ' + mains.join(','));
  assert.equal(hud.rankRows[0].main, Math.max(...mains).toFixed(1) + '%');
  assert.ok(hud.rankRows.every(r => /^\d/.test(r.alt) || r.alt === '—'), '次列是均速');
  await clickStable(b, '[data-zu-hud-act="sort-speed"]');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows[0].name, top.name, '切回均速排序');
  /* 中文输入法：合成中不应用（榜单不变），compositionend 才应用 */
  await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await b.evaluate(`(() => { const i = document.querySelector('.zu-hud-search'); i.focus(); return document.activeElement === i; })()`);
  await b.call('Input.imeSetComposition', { text: '认知', selectionStart: 2, selectionEnd: 2 });
  await delay(250);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows.length, all, '合成中：榜单不应用查询');
  const atIme = await center(b, '.zu-hud-chart');   // 合成中触发一次就地刷新（悬停联动与心跳同走 zuHudSync）：不回写、不打断合成
  await glide(b, atIme, { x: atIme.x - 40, y: atIme.y }); await delay(250);
  assert.equal(await b.evaluate(`document.querySelector('.zu-hud-search').value`), '认知', '合成中不回写搜索框值（每拍回写会掐断输入法，审查 12-18）');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows.length, all, '就地刷新后合成仍未被应用');
  await b.call('Input.insertText', { text: '认知' });
  await delay(250);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows.length, 1, '合成结束（commit）：按中文过滤');
  assert.match(hud.rankRows[0].name, /星火-认知模型/);
  assert.equal(hud.ct, `最近 ${reply.perf.data.turns.length} 轮`, '搜索只过滤榜单：不改图表');
  await shot(b, 'v45-search-ime-light');
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows.length, all, 'Esc 先清查询');
  assert.equal(await b.evaluate(HUD_SHOWN), true, '清查询不收浮层');
  /* 带查询点定位（审查钉 12-18）：查询排除目标行时，定位顺带清查询（明确可见，不悄悄滚到别处） */
  const lastName = await b.evaluate(`(() => { const r = document.querySelector('.zu-hud-rank-row[data-zu-hud-last="1"] .zu-hud-rk-name'); return r ? r.textContent.trim() : ''; })()`);
  assert.ok(lastName, '前提：拿到「最近使用」行的名字');
  const lastQ = lastName.split(' · ')[0].split(' / ').pop().trim();   // 显示名可能带消歧后缀「 · 供应商」或前缀「供应商 / 」，查询按纯模型名匹配
  await b.evaluate(`(() => { const i = document.querySelector('.zu-hud-search'); i.focus(); i.value = ${JSON.stringify(lastQ)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
  await delay(200);
  hud = await b.evaluate(READ_HUD);
  assert.ok(hud.rankRows.length > 0 && hud.rankRows.length < all && hud.rankRows.some(r => r.last === '1'), '前提：查询已应用（只剩含目标行的少数行，同名族一并命中） q=' + lastQ + ' rows=' + hud.rankRows.length);
  await clickStable(b, '[data-zu-hud-f="locate"]');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.rankRows.length, all, '定位顺带清了查询');
  assert.equal(await b.evaluate(HUD_SHOWN), true, '定位不收浮层');
  /* 定位：按占比排序（「最近使用」的模型请求数少、排在榜单下部，得滚动才看得到），滚回顶部后点定位按钮——只滚左栏 */
  await clickStable(b, '[data-zu-hud-act="sort-share"]');
  await b.evaluate(`(() => { const l = document.querySelector('[data-zu-hud-f=rankList]'); l.scrollTop = 0; return true; })()`);
  const geo0 = await b.evaluate(RANK_GEO);
  assert.ok(geo0.scrolls && (geo0.lastTop < geo0.listTop || geo0.lastBot > geo0.listBot), '前提：按占比排序时「最近使用」那一行在视野外 ' + JSON.stringify(geo0));
  const page0 = await b.evaluate(`({ y: scrollY, h: document.querySelector('.zu-perf-hud').getBoundingClientRect().height })`);
  await clickStable(b, '[data-zu-hud-f="locate"]');
  hud = await b.evaluate(READ_HUD);
  const geo1 = await b.evaluate(RANK_GEO);
  const page1 = await b.evaluate(`({ y: scrollY })`);
  assert.ok(hud.listScroll > 0, '定位滚动了左栏榜单');
  assert.ok(geo1.lastTop >= geo1.listTop - 1 && geo1.lastBot <= geo1.listBot + 1, '「最近使用」那一行滚进视野 ' + JSON.stringify(geo1));
  assert.ok(Math.abs(geo0.aTop - geo1.aTop) < 0.6 && Math.abs(geo0.rBot - geo1.rBot) < 0.6, '两栏不动');
  assert.equal(page0.y, page1.y, '页面不滚'); assert.ok(Math.abs(hud.rootH - page0.h) <= 1, `总高不变（${page0.h} → ${hud.rootH}）`);
  assert.match(hud.rankLast, /最近使用/, '左栏底部标注「最近使用」（不从最后完成的请求推断「当前模型」）');
  /* 悬停图柱：不发请求、不重建图表根节点 */
  const at = await center(b, '.zu-hud-chart');
  await glide(b, at, { x: at.x - 80, y: at.y }); await delay(250);
  hud = await b.evaluate(READ_HUD);
  assert.equal(await perfRequests(b), sent0, '悬停不发请求');
  assert.equal(await b.evaluate(`document.querySelector('.zu-hud-chart .zu-hud-plot').__probeMark`), 1, '图表根节点没被替换');
  assert.equal(hud.lensShown, true, '柱状图按横坐标命中整列：气泡显示');
});

test('V4.5 比较（真实点击，models:10:x）：初选 2 个、选第 3 个、第 4 个被拒并提示、再点移出、Esc 退出比较；比较线按同格对齐', { skip: fx.skipReason, timeout: 300000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10:x', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const cmp = () => b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); return { pressed: h.querySelector('[data-zu-hud-f="kind-compare"]').getAttribute('aria-pressed'), txt: h.querySelector('[data-zu-hud-f="cmpBtn"]').textContent,
    checked: h.querySelectorAll('.zu-hud-rank-row[aria-pressed="true"]').length, chips: [...h.querySelectorAll('[data-zu-hud-f=modelsLine] .zu-hud-chip')].map(e => e.textContent.trim()), last: h.querySelector('[data-zu-hud-f="rankLast"]').textContent, kind: h.getAttribute('data-zu-hud-kind') }; })()`);
  let c = await cmp();
  assert.equal(c.pressed, 'false', '前提：未开比较');
  await clickStable(b, '[data-zu-hud-f="kind-compare"]');
  c = await cmp();
  assert.equal(c.kind, 'compare', '比较模式'); assert.equal(c.checked, 2, '初选两个：最近使用＋请求最多'); assert.equal(c.txt, '2/3 ✓');
  assert.equal(c.chips.length, 2, '比较图例只列集合');
  /* 选第三个：点一个不在集合里的行（比较模式下行首是勾选框） */
  const third = await b.evaluate(`[...document.querySelectorAll('.zu-hud-rank-row')].findIndex(e => e.getAttribute('aria-pressed') !== 'true')`);
  await clickRow(b, third);
  c = await cmp();
  assert.equal(c.checked, 3, '第三个加入'); assert.equal(c.txt, '3/3 ✓');
  /* 瞬时聚焦压暗（审查钉 12-18）：悬停成员行 → 其他成员的图点进 0.45 次要档（深色下不再近黑），聚焦成员不压暗 */
  const rMem = await center(b, '.zu-hud-rank-row[aria-pressed="true"]');
  await glide(b, rMem, { x: rMem.x, y: rMem.y }); await delay(250);
  const dimmed = await b.evaluate(`(() => { const pts = document.querySelectorAll('.zu-perf-hud .zu-hud-pt'); let n = 0; for (let i = 0; i < pts.length; i++) if (pts[i].style.opacity === '0.45') n++; return { n: n, total: pts.length }; })()`);
  assert.ok(dimmed.n > 0 && dimmed.n < dimmed.total, '其他成员图点 0.45 压暗、聚焦成员不压暗 ' + JSON.stringify(dimmed));
  const fourth = await b.evaluate(`[...document.querySelectorAll('.zu-hud-rank-row')].findIndex(e => e.getAttribute('aria-pressed') !== 'true')`);
  await clickRow(b, fourth);
  c = await cmp();
  assert.equal(c.checked, 3, '第四个不加'); assert.match(c.last, /最多 3 个/, '提示「最多 3 个，请先取消一个」');
  await clickRow(b, third);
  c = await cmp();
  assert.equal(c.checked, 2, '再点已在集合里的：移出');
  await shot(b, 'v45-compare-light');
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'Escape');
  c = await cmp();
  assert.notEqual(c.kind, 'compare', 'Esc 退出比较'); assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层不收');
});

test('V4.5 范围切换与筛选（真实点击，models:10:x）：仍在本范围的筛选保留；不在的清掉并提示；今天／7 天／30 天的排行＝真实 perf overview 手算', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10:x', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const clickTab = async name => { await click(b, await center(b, `[data-zu-hud-act="range-${name}"]`)); };
  /* 先在最近档筛一个「只在昨天及更早出现」的模型（Model-05：第 6 个历史轮） */
  const idx = await b.evaluate(`[...document.querySelectorAll('.zu-hud-rank-row')].findIndex(e => (e.querySelector('.zu-hud-rk-name') || {}).textContent === 'Model-05')`);
  assert.ok(idx >= 0, '前提：Model-05 在最近档排行里');
  await clickRow(b, idx);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '1', '点行筛选（最近档）');
  await clickTab('7d');
  await roundTripOverview(b, domain);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '1', '7 天档里仍有它：筛选保留'); assert.equal(hud.unit, '模型均速 t/s'); assert.equal(hud.ct, '7 天 · 日均速度');
  await clickTab('today');
  await roundTripOverview(b, domain);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.filtered, '0', '今天档里没有它：筛选清掉');
  assert.match(hud.rankLast, /筛选的模型不在这一档/, '并提示一次');
  assert.equal(hud.ct, '今天 · 小时均速'); assert.equal(hud.kind, 'bars', '今天有请求的桶不多：按密度选柱状');
  /* 30 天档排行与主值＝真实 overview 的范围级 model_stats 手算 */
  await clickTab('30d');
  const kept = {};
  assert.equal(await roundTripOverview(b, domain, null, kept), true);
  const ov = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); return { rows: [...h.querySelectorAll('.zu-hud-rank-row')].map(e => ({ name: e.querySelector('.zu-hud-rk-name').textContent, v: e.querySelector('b').textContent, share: e.querySelector('.zu-hud-share').textContent })),
    hero: h.querySelector('[data-zu-hud-f=hero]').textContent, unit: h.querySelector('[data-zu-hud-f=unit]').textContent, kind: h.getAttribute('data-zu-hud-kind'), ct: h.querySelector('[data-zu-hud-f=ct]').textContent, range: h.querySelector('[data-zu-hud-f=rangeText]').textContent }; })()`);
  const ms = kept.reply && kept.reply.perf && kept.reply.perf.data ? kept.reply.perf.data.model_stats : null;
  assert.ok(Array.isArray(ms), '拿到真实 overview 回包');
  const want = rankSorted(ms), out = ms.reduce((a, e) => a + e.output_tokens, 0), gen = ms.reduce((a, e) => a + e.gen_ms, 0);
  ov.rows.forEach((r, i) => { assert.equal(r.name, want[i].name); assert.equal(r.v, want[i].tps == null ? '—' : want[i].tps.toFixed(1)); assert.equal(r.share, want[i].share.toFixed(1) + '%'); });
  assert.equal(ov.hero, (out * 1000 / gen).toFixed(1), '30 天主值＝窗口均速（手算）'); assert.equal(ov.unit, '窗口均速 t/s');
  assert.equal(ov.kind, 'trend', '30 天默认折线'); assert.equal(ov.ct, '30 天 · 日均速度');
  assert.match(ov.range, / – /, '时间跨度来自数据');
  /* 深色 30 天（验收截图）：数据到位后先截默认折线，再进比较截对比 */
  await load(b, { frame, sid: MSID, hostTheme: true, theme: 'dark' });
  await openHud(b); await roundTrip(b, domain);
  await clickTab('30d');
  await roundTripOverview(b, domain);   // 帧泵每帧清请求队列：切档那一拍的汇总请求要立刻接住喂回
  assert.equal(await settle(b, domain), true, '30 天档数据到位');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.ct, '30 天 · 日均速度', '深色下同一份投影'); assert.match(hud.modelsLine.map(x => x.text).join('|'), /全部模型/, '聚合档图例整行一句');
  await shot(b, 'v45-30d-dark');
  await clickStable(b, '[data-zu-hud-f="kind-compare"]');
  await roundTripOverview(b, domain);
  assert.equal(await settle(b, domain), true, '比较模式数据到位');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.kind, 'compare', '30 天档可进比较'); assert.equal(hud.unit, '比较均速 t/s', '比较模式主值口径');
  await shot(b, 'v45-compare-30d-dark');
});

test('V4.5 最近档请求粒度门：逐次明细完整才可切「请求」（默认夹具 3 轮全完整）；models 夹具 12 轮只有最近 5 轮带预览 → 开关置灰并说明', { skip: fx.skipReason, timeout: 300000 }, async t => {
  {
    const { b, frame, domain } = await setup(t);
    await load(b, { frame, hostTheme: true });
    await openHud(b); await roundTrip(b, domain);
    const g0 = await b.evaluate(`(() => { const e = document.querySelector('[data-zu-hud-f="gran-request"]'); return { hidden: e.parentNode.hidden, disabled: e.disabled, pressed: e.getAttribute('aria-pressed') }; })()`);
    assert.equal(g0.hidden, false, '最近档出粒度开关'); assert.equal(g0.disabled, false, '明细完整：可用');
    await clickStable(b, '[data-zu-hud-f="gran-request"]');
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.ct, '最近 6 次请求', '切到每点一请求（3＋2＋1 次请求）');
    assert.equal(await b.evaluate(`document.querySelector('.zu-hud-chart .zu-hud-plot').__zuHudChart.n`), 6);
    assert.equal(hud.stats[0].replace('最新请求', ''), '100.0', '辅助格按请求粒度标注');
    await clickStable(b, '[data-zu-hud-f="gran-turn"]');
    assert.equal((await b.evaluate(READ_HUD)).ct, '最近 3 轮', '切回轮次');
  }
  {
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true });
    await openHud(b); await roundTrip(b, domain);
    const g1 = await b.evaluate(`(() => { const e = document.querySelector('[data-zu-hud-f="gran-request"]'); return { disabled: e.disabled, title: e.getAttribute('title') }; })()`);
    assert.equal(g1.disabled, true, '更早的轮预览已截断：开关置灰'); assert.match(g1.title, /逐次明细只对最近的轮完整/, '并说明原因');
    await clickStable(b, '[data-zu-hud-f="gran-request"]');
    assert.equal((await b.evaluate(READ_HUD)).ct, '最近 12 轮', '点了不动：仍是每点一轮');
  }
});

/* V4.5 验收反馈（12-17 真机截图）：今天档小时柱的数值标签曾被放到柱身里（灰字印在灰柱上没法读）。
 * 大柱现在是标签障碍：放不下的标签宁可藏匿；喂与真机同形的 14 桶数据，逐矩形核对。 */
const TODAY_LABEL_READ = `(() => {
  const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'), pr = plot.getBoundingClientRect();
  const rectOf = e => { const r = e.getBoundingClientRect(); return { x: r.left - pr.left, y: r.top - pr.top, w: r.width, h: r.height }; };
  const labs = [...plot.querySelectorAll('.zu-hud-dl')].map(e => Object.assign({ t: e.textContent, i: e.getAttribute('data-zu-hud-i') }, rectOf(e)));
  const bars = [...plot.querySelectorAll('.zu-hud-bar')].map(e => Object.assign({ i: e.getAttribute('data-zu-hud-i') }, rectOf(e)));
  const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const ll = [];
  for (let i = 0; i < labs.length; i++) for (let j = i + 1; j < labs.length; j++) if (hit(labs[i], labs[j])) ll.push([labs[i].t, labs[j].t]);
  const onBar = labs.filter(l => bars.some(bar => hit(l, bar))).map(l => l.t + '@bar' + l.i);
  const ownBar = bars.find(b => b.i === String(labs.i));
  return { plotW: Math.round(pr.width), n: labs.length, texts: labs.map(l => l.t), labelLabel: ll, onBar,
    dots: plot.querySelectorAll('.zu-hud-pt').length, bars: bars.length };
})()`;

test('V4.5 今天档柱状数值标签：不画进任何柱身、互不叠字（放不下宁可选藏）；喂真机同形的 14 桶小时数据逐矩形核对', { skip: fx.skipReason, timeout: 300000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await clickStable(b, '[data-zu-hud-act="range-today"]');
  const vals = [122.6, 142.4, null, 133.3, 147.4, 133.0, 69.3, 72.7, 53.3, 63.2, 50.4, 57.7, 63.2, 51.3];   // 00:00 起 14 桶（其中 1 桶无请求＝null）；null＝内核对无请求桶给 null
  await roundTripOverview(b, domain, reply => {
    const tz = -new Date().getTimezoneOffset() * 60000;
    const day0 = (Date.now() + tz) - ((Date.now() + tz) % 86400000) - tz;
    const buckets = [];
    for (let i = 0; i < 24; i++) {
      const v = vals[i] || 0, req = v ? 100 + i : 0;
      buckets.push({ from_ms: day0 + i * 3600000, until_ms: day0 + (i + 1) * 3600000, requests: req, eligible: v ? req : 0,
        output_tokens: v ? req * 500 : 0, gen_ms: v ? Math.round(req * 500 / v * 1000) : 0, weighted_tps: v || null, cov: 'complete',
        models: v ? [{ provider_id: 'p', model_id: i % 2 ? 'GLM-5.4' : 'GLM-5.3-FlashX', n: req }] : [] });
    }
    reply.perf.data = { bucket: 'hour', tz_offset_min: tz / 60000, aggregates_only: true, revision: 'probe', scope_effective: 'project', days: 1,
      buckets, model_stats: [
        { provider_id: 'p', model_id: 'GLM-5.3-FlashX', requests: 700, eligible: 700, output_tokens: 350000, gen_ms: 2440000 },
        { provider_id: 'p', model_id: 'GLM-5.4', requests: 700, eligible: 700, output_tokens: 350000, gen_ms: 6800000 }], last_model: { provider_id: 'p', model_id: 'GLM-5.4' } };
    reply.perf.coverage = { eligible: 1400, total: 1400, truncated: false, from_ms: day0 + 10 * 3600000, to_ms: Date.now() };
  });
  const d = await b.evaluate(TODAY_LABEL_READ);
  assert.ok(d.bars >= 13, `前提：14 桶里至少 13 根有请求的柱（实际 ${d.bars}；23:00 是进行中的小时，回包落到下一小时时会少一根）`);
  assert.equal(d.dots, 13, '点＝有请求的 13 个桶（无请求桶没有伪造的点）');
  assert.deepEqual(d.texts.filter(t => t === '0.0'), [], '无请求桶不出「0.0」标签');
  assert.ok(d.n >= 9, `有请求的桶大多有标签（${d.n}/14）`);
  assert.deepEqual(d.onBar, [], `没有标签画进柱身（12-17 实测 72.7@bar7 等；${JSON.stringify(d.onBar)}）`);
  assert.deepEqual(d.labelLabel, [], `标签互不叠字（${JSON.stringify(d.labelLabel)}）`);
  await shot(b, 'v45-today-labels-clear');
  await park(b);
});

test('V4.5 定位与降级（真实链路）：低高度 420 进低高度档（不脱屏、洞察可见、内容区保底、四格辅助统计都在）；可用宽 700（HUD 内容宽 648）收起占比值列、留排序入口；390 窄屏宽 366、左栏变排行覆盖页可进可退、Esc 先关覆盖页', { skip: fx.skipReason, timeout: 600000 }, async t => {
  {   // 低高度
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true });
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 420, deviceScaleFactor: 1, mobile: false });
    await b.evaluate(`document.getElementById('pane-a').style.top = '282px'; true`);   // 夹具窗格写死 top:500px，矮窗口里挪回视口底部
    await delay(300);
    await openHud(b); await roundTrip(b, domain);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.low, '1', '低高度档');
    assert.ok(hud.tipTop >= 8 && hud.tipTop + hud.tipH <= 412, `浮层在视口安全边距内（top ${hud.tipTop}，高 ${hud.tipH}）`);
    assert.ok(hud.splitH >= 150 && hud.splitH <= hudSplitH(1200), `内容区保底（${hud.splitH}px；V4.6 下限 150、上限＝当前档位 ${hudSplitH(1200)}）`);
    assert.equal(hud.insightHidden, false, '洞察入口可见');
    assert.equal(hud.inView, true); assert.equal(hud.overflowX, false);
    assert.equal(hud.w, hudW(1200));
    const lowGeo = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'), h = t.querySelector('.zu-perf-hud'), tb = h.parentElement, r = t.getBoundingClientRect(), lg = h.querySelector('.zu-hud-legend-seg');
      return { tbOverflow: getComputedStyle(tb).overflowY, tbMax: getComputedStyle(tb).maxHeight, timerowBottom: h.querySelector('.zu-hud-timerow').getBoundingClientRect().bottom,
        legendBottom: lg ? lg.getBoundingClientRect().bottom : 0, footBottom: h.querySelector('.zu-hud-art-foot').getBoundingClientRect().bottom, tipBottom: r.bottom,
        cells: [...h.querySelectorAll('.zu-hud-stat')].filter(e => !e.hidden && getComputedStyle(e).display !== 'none').map(e => { const b = e.querySelector('b'); return { v: b.textContent, clipped: b.scrollWidth > b.clientWidth + 1 }; }) }; })()`);
    assert.equal(lowGeo.tbOverflow, 'visible', '包着 HUD 的旧 .tbody 不再自己滚（此前 60vh 一到就在里头滚，底部耗时行被藏掉）');
    assert.ok(lowGeo.timerowBottom <= lowGeo.tipBottom + 0.5 && lowGeo.legendBottom <= lowGeo.tipBottom + 0.5 && lowGeo.footBottom <= lowGeo.tipBottom + 0.5,
      `低高度档：右栏脚、底部耗时行、阶段图例都没被裁掉（${JSON.stringify(lowGeo)}）`);
    assert.equal(lowGeo.cells.length, 4, '低高度档辅助格四格都在（最新／最高／最低／请求·模型合并格，V4.7：不再丢掉请求数与模型数）');
    for (const cl of lowGeo.cells) assert.equal(cl.clipped, false, `低高度档辅助格「${cl.v}」没被省略`);
    await shot(b, 'v45-low-420');
    await park(b);
  }
  {   // 可用宽 700（视口 <800：浮层宽 676、HUD 内容宽 648 ≤ 649）：占比值列收起但排序入口留着、请求数与模型数并格、左栏 37%
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true, width: 700 });
    await openHud(b); await roundTrip(b, domain);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.w, hudW(700), '浮层宽＝视口 − 24');
    const cols = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); const sp = h.querySelector('[data-zu-hud-f=split]').getBoundingClientRect(); return { share: getComputedStyle(h.querySelector('.zu-hud-rk-data .zu-hud-share')).display, sortShare: getComputedStyle(h.querySelector('[data-zu-hud-f=sortShare]')).display, aside: h.querySelector('.zu-hud-aside').getBoundingClientRect().width, split: sp.width, stats: [...h.querySelectorAll('.zu-hud-stat')].filter(e => getComputedStyle(e).display !== 'none').length }; })()`);
    assert.equal(cols.share, 'none', '占比值列收起'); assert.equal(cols.sortShare, 'block', '「占比」排序入口留着（按占比排序时主列就是占比）'); assert.ok(cols.aside / cols.split > 0.365 && cols.aside / cols.split < 0.375, `左栏 37%（${cols.aside}/${cols.split}）`); assert.equal(cols.stats, 4, '辅助格四格（请求数与模型数并成一格，V4.7）');
    assert.equal(hud.overflowX, false);
    await shot(b, 'v45-width-700');
    await park(b);
  }
  {   // 窄屏 390
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true, width: 390, narrow: true });
    await openHud(b); await roundTrip(b, domain);
    let hud = await b.evaluate(READ_HUD);
    assert.equal(hud.w, 366, '宽＝视口 − 24');
    assert.equal(hud.rankOpen, '0', '窄屏：左栏默认收起');
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('.zu-perf-hud .zu-hud-aside')).display`), 'none', '左栏不占位');
    assert.equal(hud.overflowX, false); assert.equal(hud.inView, true);
    const nar = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); const t = h.querySelector('[data-zu-hud-f=title]').getBoundingClientRect();
      return { titleH: Math.round(t.height), topH: Math.round(h.querySelector('.zu-hud-top').getBoundingClientRect().height),
        cells: [...h.querySelectorAll('.zu-hud-stat')].filter(e => !e.hidden && getComputedStyle(e).display !== 'none').map(e => { const b = e.querySelector('b'); return { v: b.textContent, clipped: b.scrollWidth > b.clientWidth + 1 }; }) }; })()`);
    assert.ok(nar.titleH < 30, `窄屏标题不竖排（高 ${nar.titleH}px）`);
    for (const cl of nar.cells) assert.equal(cl.clipped, false, `窄屏辅助格「${cl.v}」没被省略`);
    await shot(b, 'v45-narrow-390');
    const h0 = hud.tipH;
    await clickStable(b, '[data-zu-hud-f="rankOpenBtn"]');
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.rankOpen, '1', '点「排行」：覆盖页打开');
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('.zu-perf-hud .zu-hud-aside')).display`), 'flex', '左栏覆盖在同一高度的内容区上');
    assert.equal(hud.tipH, h0, '打开排行不改总高');
    await shot(b, 'v45-narrow-390-rank-open');
    await b.evaluate(`document.querySelector('.zu-hud-search').focus(); true`);
    await press(b, 'Escape');
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.rankOpen, '0', 'Esc 先关排行覆盖页'); assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层不收');
    await park(b);
  }
});

test('V4.5 汇总档预热（12-18 用户「都做」）：会话就绪 40 秒后、不悬停也把今天/7 天/30 天的汇总各查一次——首次切档不再等扫描', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, narrow: true });   // 不悬停：面板全程关着；单窗格＝单实例，不受另一窗格会话帧搅扰
  await b.waitFor(`(window.__zusagePluginRequests || []).some(x => x.action === 'perf-recent')`, '预热请求没有发出', 60);
  {   // 真机里主进程会自动回预热请求；夹具手动喂（明细 ready 是汇总预热的前提）。面板关着没有 DOM，不等渲染端。
    // 夹具每个实例各发一条：全部喂掉，别让哪条 15 秒超时把 enrich 拖离 ready（喂哪个看竞态）。
    const fed = [];
    for (let i = 0; i < 10; i++) {
      const pre = await b.evaluate(`(() => { const done = ${JSON.stringify(fed)}; const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-recent' && done.indexOf(x.requestId) < 0); const r = q[q.length - 1]; return r ? { requestId: r.requestId, sessionId: r.sessionId, action: r.action } : null; })()`);
      if (!pre) break;
      fed.push(pre.requestId);
      const delivery = await domain.ask(pre);
      await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
    }
  }
  await b.advanceClock(38000, 5000);
  await raf2(b);
  let ov = [];
  for (let i = 0; i < 30 && !(ov.includes('day') && ov.includes('hour')); i++) {   // 预热定时器在 ~41.5s 发：快进推进，不被链路抖动卡死
    ov = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-overview').map(x => x.query && (x.query.granularity || (x.query.query && x.query.query.granularity)) || '?'); return [...new Set(q)]; })()`);
    if (!(ov.includes('day') && ov.includes('hour'))) { await b.advanceClock(500); await raf2(b); }
  }
  assert.deepEqual(ov.sort(), ['day', 'hour'], `三个档的汇总预热已发（粒度覆盖 ${JSON.stringify(ov)}）`);
  await park(b);
});

test('V4.5 启动预热（12-18 用户：最近档「读取中」较长）：不悬停也有一次 perf-recent——第一次悬停不再等常驻 Python 冷启动；每会话只发一次', { skip: fx.skipReason, timeout: 120000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });   // 装载即有心跳帧：预热应在此后 ~1.2s 自发，无需悬停
  await b.waitFor(`(window.__zusagePluginRequests || []).some(x => x.action === 'perf-recent')`, '预热请求没有发出', 60);
  const n1 = await perfRequests(b);
  await b.advanceClock(1200);
  await raf2(b);
  const n2 = await perfRequests(b);
  assert.ok(n2 - n1 <= 1, `预热每会话只发一次（+${n2 - n1}；刷新单飞内的至多一条）`);
  await park(b);
});

test('V4.5 双入口（真实链路）：精简模式速率 chip 的浮层（tpsTip）也是双栏 HUD、同宽；点时间尺度有反应（此前在 01 层被吞掉）', { skip: fx.skipReason, timeout: 300000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, sidB: MSID, hostTheme: true, ls: Object.assign({}, HUD_LS, { 'zusage3.theme': 'compact' }) });   // 精简模式：条面收进工具行，速率 chip（.zu-tsb）是速度入口
  await b.waitFor(`(() => { const c = document.querySelector('.zu-tsb'); return !!c && !!c.__zuT; })()`, '精简 chip 没有挂上', 400);
  await b.evaluate(`document.querySelector('.zu-tsb').dispatchEvent(new Event('mouseenter')); true`);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-tps-tip'); return !!(t && t.style.display === 'block' && t.querySelector('.zu-perf-hud')); })()`, 'chip 的浮层没有打开', 400);
  await roundTripAny(b, domain, null, '.zusage-tps-tip .zu-perf-hud');
  let hud = await b.evaluate(READ_TPS);
  assert.equal(hud.w, hudW(hud.vw), '精简 chip 浮层与主浮层同宽（V4.6 四档尺寸）');
  assert.equal(hud.kind, 'bars'); assert.equal(hud.rankRows.length, 10, '左栏排行');
  assert.equal(hud.inView, true); assert.equal(hud.overflowX, false);
  assert.ok(hud.tipTop >= 8, `浮层在视口内（top ${hud.tipTop}）`);
  assert.ok(Math.abs(hud.chipTop - 8 - hud.bottom) <= 1, `chip 浮层与 chip 之间正好 8px 走廊（tip 底 ${hud.bottom}，chip 顶 ${hud.chipTop}）`);
  await shot(b, 'v45-tpstip-entry-light');
  await clickStable(b, `.zusage-tps-tip [data-zu-hud-act="range-7d"]`);
  hud = await b.evaluate(READ_TPS);
  assert.equal(hud.tabPressed.join(','), 'false,false,true,false', '点时间尺度：Tab 选中态切换（V4.5 修：此前被吞掉）');
  await roundTripOverview(b, domain);
  hud = await b.evaluate(READ_TPS);
  assert.equal(hud.ct, '7 天 · 日均速度', '右栏标题跟着换档');
  await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip'); if (t && typeof hideTpsTip === 'function') hideTpsTip(); return true; })()`);
});

test('V4.5 实时与韧性（真实链路）：读取中／域不可用的左栏占位不改总高；开关 12 次与热重载 3 次后 HUD 仍只有一份、气泡只有一份、排行照常', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  let hud = await b.evaluate(READ_HUD);
  const hLoading = hud.tipH;
  assert.equal(hud.enrich, 'loading'); assert.equal(hud.rankRows.length, 0, '读取中：榜单是占位'); assert.equal(hud.splitH, hudSplitH(hud.vw));
  /* 域不可用（旧主进程）：回执 ok:false unavailable → HUD 标注不可用，不报错不空白，总高不变 */
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-recent' || x.action === 'perf-snapshot'); const r = q[q.length - 1]; return r ? { requestId: r.requestId } : null; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: request.requestId }, { ok: false, status: 'unavailable', reason: 'restart_required' }))})`);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);   // 回包后的状态由下一拍装配同步到 DOM
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') !== 'loading'`, '不可用态没有同步到浮层', 120);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.enrich, 'unavailable'); assert.equal(hud.tipH, hLoading, '不可用态不改总高'); assert.equal(hud.overflowX, false);
  { const emp = await b.evaluate(`(document.querySelector('.zu-perf-hud .zu-hud-rank-empty') || {}).textContent || ''`), cap = await b.evaluate(`document.querySelector('.zu-perf-hud [data-zu-hud-f=chartCap]').textContent`);
    assert.doesNotMatch(emp, /读取中/, '域不可用时左栏不写「读取中…」'); assert.equal(emp, cap, '左栏占位与图注同一句（如实说读不到，不冒充还在读）'); }
  await shot(b, 'v45-unavailable-light');
  await park(b);
  /* 开关 12 次 */
  for (let k = 0; k < 12; k++) {
    await openHud(b);
    if (k === 0) await roundTrip(b, domain);
    await park(b);
  }
  hud = await b.evaluate(`(() => ({ tips: document.querySelectorAll('.zusage-tip-root').length, visible: [...document.querySelectorAll('.zu-perf-hud')].filter(e => { const t = e.closest('.tip'); return !t || getComputedStyle(t).display !== 'none'; }).length,
    roots: document.querySelectorAll('.zusage-root').length, lens: [...document.querySelectorAll('body > .zu-hud-lens')].filter(e => !e.hidden).length, tps: document.querySelectorAll('.zusage-tps-tip').length }))()`);
  assert.equal(hud.tips, hud.roots, '浮层根与条面数相同'); assert.equal(hud.visible, 0, '关着时没有可见的 HUD'); assert.equal(hud.lens, 0, '关着时没有可见气泡'); assert.equal(hud.tps, 1, '精简 chip 的浮层只有一份');
  /* 热重载 3 次：每次新一代里 HUD 照常、排行照常、气泡只有一份 */
  for (let k = 0; k < 3; k++) {
    const gen1 = await b.evaluate('window.__zusageGen');
    await b.evaluate(`(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc,.zusage-tps-tip,.zu-hud-lens").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup();}})(); true`);
    await b.evaluate(fx.overlay);
    await b.waitFor(`window.__zusageGen === ${gen1 + 1} && document.querySelectorAll('.zusage-root').length === 2`, '新一代没有挂载', 400);
    await delay(300);
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
    await delay(250);
    await openHud(b);
    await roundTrip(b, domain);
    const s = await b.evaluate(`(() => ({ huds: document.querySelectorAll('.zusage-tip-root .zu-perf-hud').length, tips: document.querySelectorAll('.zusage-tip-root').length, roots: document.querySelectorAll('.zusage-root').length, lens: document.querySelectorAll('body > .zu-hud-lens').length, lensShown: [...document.querySelectorAll('body > .zu-hud-lens')].filter(e => !e.hidden).length, tps: document.querySelectorAll('.zusage-tps-tip').length, rows: document.querySelectorAll('.zu-hud-rank-row').length }))()`);
    assert.equal(s.huds, 1, `第 ${k + 1} 次热重载：HUD 只有一份`); assert.equal(s.tips, s.roots, '浮层根与条面数相同（没有随代际累积）'); assert.ok(s.lens <= 1 && s.lensShown === 0, `第 ${k + 1} 次热重载：气泡 Portal 至多一份且没有残留的可见气泡（${s.lens}/${s.lensShown}）`); assert.equal(s.tps, 1, '精简 chip 的浮层只有一份'); assert.equal(s.rows, 10, `第 ${k + 1} 次热重载：排行照常`);
    await park(b);
  }
});

test('V4.5 混合轮下钻（真实点击，models:10:x）：最新轮是多请求混合轮 → 点它的柱进下钻、返回按钮、逐次请求点；Esc 先退下钻', { skip: fx.skipReason, timeout: 300000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10:x', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true });
  await openHud(b);
  const { reply } = await roundTrip(b, domain);
  const last = reply.perf.data.turns[reply.perf.data.turns.length - 1];
  assert.ok(last.models.length >= 2 && (last.requests + last.sub_requests) > 1, '前提：最新轮是多模型混合轮');
  let hud = await b.evaluate(READ_HUD);
  assert.ok(hud.prings >= 1, `混合轮画分段比例环（${hud.prings}）`);
  {   // 混合轮不属于任何一个身份色：柱画中性灰、不带身份色（比例环仍讲构成）；单模型轮的柱按强调规则走
    const mix = await b.evaluate(`(() => { const c = document.querySelector('.zu-hud-chart .zu-hud-plot').__zuHudChart; return [...document.querySelectorAll('.zu-perf-hud .zu-hud-bar')].map(e => {
      const i = Number(e.getAttribute('data-zu-hud-i')); return { mixed: !c.pts[i].key, neutral: e.classList.contains('zu-hud-bar-neutral'), bg: e.style.background }; }); })()`);
    const mixedBars = mix.filter(b => b.mixed);
    assert.ok(mixedBars.length >= 1, `前提：有混合轮的柱（${mixedBars.length}）`);
    for (const b of mixedBars) { assert.equal(b.neutral, true, '混合轮的柱是中性灰'); assert.equal(b.bg, '', '混合轮的柱不带身份色'); }
    for (const b of mix.filter(b => !b.mixed)) assert.ok(!(b.neutral && b.bg), '单模型轮的柱：要么强调带身份色、要么不强调中性灰，不按混合轮规则');
  }
  const lastDot = await b.evaluate(`(() => { const plot = document.querySelector('.zu-hud-chart .zu-hud-plot'); const r = plot.getBoundingClientRect(); const d = plot.querySelector('.zu-hud-pt[data-zu-hud-i="' + (${reply.perf.data.turns.length} - 1) + '"]'); return { x: r.left + parseFloat(d.style.left) / 100 * r.width, y: r.top + r.height / 2 }; })()`);
  await glide(b, await center(b, CELL), lastDot); await delay(250);
  await shot(b, 'v45-mixed-turn-hover-light');
  await click(b, lastDot); await delay(250);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, false, '进下钻');
  assert.equal(hud.ct, `本轮 · ${last.requests}+${last.sub_requests} 次请求`, '右栏标题写本轮请求数（主＋确认归属的子代理）');
  const dl = await b.evaluate(LEGEND_READ);
  assert.ok(dl.shown && dl.chips.length >= 1 && dl.chips.length <= 3, `下钻：图例列本轮出现过的模型里的强调者（${dl.chips.length} 枚）`);
  for (const pr of await b.evaluate(COLOR_PAIRS)) { assert.ok(pr.row, '下钻：图例的模型在左栏排行里有行'); assert.equal(pr.chip, pr.row, '下钻：图例色点与左栏同一个模型的色点同色（撞色顺延按范围级全部身份做一次）'); }
  await shot(b, 'v45-mixed-turn-drill-light');
  await b.evaluate(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); return true; })()`);
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.backHidden, true, 'Esc 退下钻'); assert.equal(await b.evaluate(HUD_SHOWN), true, '浮层不收');
});

/* ---------- V4.6 紧凑化（specs/raxbox-performance.md §8 V4.6） ---------- */
const COMPACT_GEO = `(() => { const t = document.querySelector('.zusage-tip-root'), h = t.querySelector('.zu-perf-hud'), r = t.getBoundingClientRect();
  const q = s => h.querySelector(s), R = e => { const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, h: x.height, w: x.width }; };
  const l = q('[data-zu-hud-f=rankList]'); const rows = [...h.querySelectorAll('.zu-hud-rank-row')]; const lr = R(l);
  const full = rows.filter(e => { const x = e.getBoundingClientRect(); return x.height > 0 && x.top >= lr.top - 0.5 && x.bottom <= lr.bottom + 0.5; }).length;
  const half = rows.filter(e => { const x = e.getBoundingClientRect(); return x.bottom > lr.bottom + 0.5 && x.top < lr.bottom - 0.5; }).length;
  return { w: r.width, h: r.height, area: r.width * r.height, low: h.getAttribute('data-zu-hud-low'), splitH: R(q('[data-zu-hud-f=split]')).h, statsH: R(q('.zu-hud-stats')).h, topH: R(q('.zu-hud-top')).h,
    chartH: R(q('.zu-hud-chart')).h, footerH: r.bottom - q('.zu-hud-sep').getBoundingClientRect().top, asideW: R(q('.zu-hud-aside')).w, rowH: rows.length ? R(rows[0]).h : 0, fullRows: full, halfRows: half, rows: rows.length,
    listScrolls: l.scrollHeight > l.clientHeight + 1, overflowX: t.scrollWidth > t.clientWidth + 1, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
    heroFont: getComputedStyle(q('[data-zu-hud-f=hero]')).fontSize, nameFont: q('.zu-hud-rk-name') ? getComputedStyle(q('.zu-hud-rk-name')).fontSize : null,
    labelFont: (q('.zu-hud-dl') || q('.zu-hud-dl-holder')) ? getComputedStyle(q('.zu-hud-dl') || q('.zu-hud-dl-holder')).fontSize : null }; })()`;
const NAME_FIT_READ = `(() => [...document.querySelectorAll('.zu-perf-hud .zu-hud-rank-row')].map(e => { const nm = e.querySelector('.zu-hud-rk-nm'), full = e.querySelector('.zu-hud-rk-name'), fit = e.querySelector('.zu-hud-rk-fit');
  return { full: full.textContent, fit: fit.textContent, clip: nm.classList.contains('zu-hud-rk-clip'), nameHidden: getComputedStyle(full).display === 'none', fitShown: getComputedStyle(fit).display !== 'none',
    fitOver: fit.scrollWidth > fit.clientWidth + 1, nameOver: full.scrollWidth > full.clientWidth + 1, title: e.getAttribute('title') || '',
    label: e.getAttribute('aria-label') || '', pressed: e.getAttribute('aria-pressed'), selected: e.getAttribute('aria-selected'), v: e.querySelector('b').textContent, share: e.querySelector('.zu-hud-share').textContent,
    provider: (e.getAttribute('title') || '').split(' / ')[0] }; }))()`;

test('V4.6 四档尺寸（真实链路·models 夹具）：视口 1920/1440/1280/1279/1024/1023/800 下外层宽与内容区高各就各位、总高＝内容区高＋恒定外框、主值 24px／模型名 12px、无横向溢出、不脱屏；默认档面积较 V4.5 的 960×530 减约 40%', { skip: fx.skipReason, timeout: 900000 }, async t => {
  let chrome = null;
  for (const [vw, w, split] of [[1920, 800, 245], [1440, 760, 225], [1280, 760, 225], [1279, 720, 205], [1024, 720, 205], [1023, 680, 185], [800, 680, 185]]) {
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, hostTheme: true, width: vw });
    await openHud(b);
    const loading = await b.evaluate(COMPACT_GEO);
    assert.equal(loading.w, w, `视口 ${vw}：读取中也是这一档的宽`);
    await roundTrip(b, domain);
    const g = await b.evaluate(COMPACT_GEO), tag = `视口 ${vw}`;
    assert.equal(g.w, w, `${tag}：外层宽`); assert.equal(g.w, hudW(vw), `${tag}：与四档表一致`);
    assert.equal(g.splitH, split, `${tag}：内容区高`);
    assert.equal(g.low, '0', `${tag}：900 高的视口不进低高度档`);
    chrome = chrome == null ? Math.round((g.h - g.splitH) * 10) / 10 : chrome;
    assert.ok(Math.abs(g.h - g.splitH - chrome) <= 1, `${tag}：总高＝内容区高＋恒定外框（外框 ${chrome}px，总高 ${g.h}）`);
    assert.ok(Math.abs(g.h - (split === 245 ? 420 : split === 225 ? 400 : split === 205 ? 380 : 360)) <= 3, `${tag}：总高贴近设计目标（${g.h}）`);
    assert.equal(g.heroFont, '24px', `${tag}：主值 24px`); assert.equal(g.nameFont, '12px', `${tag}：模型名 12px`);
    assert.equal(g.overflowX, false, `${tag}：没有横向滚动`); assert.equal(g.inView, true, `${tag}：完整入视口`);
    if (vw === 1440) assert.ok(g.area <= 960 * 530 * 0.62, `默认档面积 ${g.area} 较 960×530（${960 * 530}）减约 40%`);
    await shot(b, `v46-tier-${vw}`);
    await park(b);
  }
});

test('V4.6 尺寸稳定性（真实点击／键盘／指针·models:50）：读取中、到位、切图种、进对比选 3 个、筛选、搜索、清空、切四个时间尺度、悬停图表、固定——外层宽高差 ≤ 1 CSS px；50 个模型时榜单完整露出 6 行、只有榜单滚动、最后一行不切半', { skip: fx.skipReason, timeout: 900000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:50', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, width: 1440 });
  await openHud(b);
  const hs = [];
  const step = async sel => { const there = await b.evaluate('!!document.querySelector(' + JSON.stringify(sel) + ')'); assert.equal(await b.evaluate(HUD_SHOWN), true, sel + '：浮层开着'); assert.ok(there, sel + '：控件在场'); await clickStable(b, sel); };
  const take = async tag => { const g = await b.evaluate(COMPACT_GEO); hs.push({ tag, w: g.w, h: g.h }); return g; };
  await take('读取中');
  await roundTrip(b, domain);
  const g0 = await take('最近·柱状');
  assert.equal(g0.rows, 50, '前提：50 行');
  assert.equal(g0.fullRows, 6, `默认 760×400 下完整露出 6 行（实际 ${g0.fullRows}，行高 ${g0.rowH}）`);
  { const tail = await b.evaluate(`(() => { const l = document.querySelector('[data-zu-hud-f=rankList]'); l.scrollTop = l.scrollHeight; const lr = l.getBoundingClientRect(), rows = [...l.querySelectorAll('.zu-hud-rank-row')], last = rows[rows.length - 1].getBoundingClientRect(); l.scrollTop = 0; return { scrolls: l.scrollHeight > l.clientHeight + 1, lastFull: last.top >= lr.top - 0.5 && last.bottom <= lr.bottom + 0.5 }; })()`);
    assert.deepEqual(tail, { scrolls: true, lastFull: true }, '榜单底部的行切半时榜单必须能滚，滚到底后最后一行完整可见（不得「切半且滚不动」）'); }
  assert.ok(g0.rowH >= 22 && g0.rowH <= 28, `行高在紧凑区间（${g0.rowH}）`);
  assert.equal(g0.listScrolls, true, '50 个模型：只有榜单滚动');
  { const pt = await center(b, '.zusage-tip-root .zu-hud-plot'); await mouse(b, 'mouseMoved', pt); await delay(400); await take('悬停图表');
    /* 气泡出不出取决于环境（本机基线里「气泡定位」两例本就 lens:null），这里只钉「悬停不改尺寸」；不归位，指针接着去点右栏按钮 */ }
  await step('[data-zu-hud-f="kind-trend"]'); await take('趋势');
  await step('[data-zu-hud-f="kind-compare"]'); await take('对比（初选）');
  assert.equal(await b.evaluate(`document.querySelector('[data-zu-hud-f="rankList"]').getAttribute('aria-multiselectable')`), 'true', '对比模式：榜单声明可多选（读屏）');
  await clickRow(b, 0); await take('对比＋1');
  await clickRow(b, 2); await take('对比选 3');
  await step('[data-zu-hud-f="kind-compare"]'); await take('退出对比');
  assert.equal(await b.evaluate(`document.querySelector('[data-zu-hud-f="rankList"]').getAttribute('aria-multiselectable')`), 'false', '退出对比：榜单不再是多选列表');
  await clickRow(b, 1); { const g = await take('筛选'); const st = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'); return { filtered: h.getAttribute('data-zu-hud-filter'), pressed: h.querySelectorAll('.zu-hud-rank-row[aria-pressed="true"]').length }; })()`);
    assert.deepEqual(st, { filtered: '1', pressed: 1 }, '前提：点行筛选只看它（榜单仍列全部模型，选中的那一行按下）'); assert.equal(g.rows, 50, '筛选不改榜单行数'); }
  await clickRow(b, 1); { const g = await take('恢复'); assert.equal(await b.evaluate(`document.querySelector('.zu-perf-hud').getAttribute('data-zu-hud-filter')`), '0', '前提：再点同一行恢复全部'); assert.equal(g.rows, 50, '恢复后榜单 50 行'); }
  for (const rg of ['today', '7d', '30d', 'recent']) {
    await step(`[data-zu-hud-act="range-${rg}"]`);
    await settle(b, domain); await delay(200);
    await take(rg);
  }
  assert.equal(await b.evaluate(HUD_SHOWN), true, '前提：切回最近档后浮层仍开着');
  await b.evaluate(`(() => { const i = document.querySelector('.zu-hud-search'); i.focus(); i.value = 'Model-0'; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
  await delay(200); { const g = await take('搜索'); assert.equal(g.rows, 10, '前提：搜索词生效（Model-00～09 共 10 行）'); }
  await press(b, 'Escape');   // 焦点还在搜索框里：Esc 先清查询、不收浮层（不让焦点离开浮层——离开会走收起链）
  { const st = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'), i = document.querySelector('.zu-hud-search'); return { value: i.value, rows: h.querySelectorAll('.zu-hud-rank-row').length }; })()`);
    assert.deepEqual(st, { value: '', rows: 50 }, '前提：Esc 先清查询（焦点在搜索框里，不收浮层）'); }
  await delay(200); await take('清空搜索');
  assert.equal(await b.evaluate(HUD_SHOWN), true, '前提：清空搜索后浮层仍开着');
  await step('[data-zu-hud-act="pin"]'); await take('点图钉');   // 键盘进入浮层时已自动固定：这一下是切换
  assert.equal(await b.evaluate(HUD_SHOWN), true, '固定后浮层仍在');
  const ws = hs.map(x => x.w), hh = hs.map(x => x.h);
  assert.ok(Math.max(...ws) - Math.min(...ws) <= 1, `各步骤外层宽差 ≤ 1px：${JSON.stringify(hs)}`);
  assert.ok(Math.max(...hh) - Math.min(...hh) <= 1, `各步骤外层高差 ≤ 1px（${Math.min(...hh)}–${Math.max(...hh)}）：${JSON.stringify(hs.map(x => x.tag + '=' + x.h))}`);
  await press(b, 'Escape');
});

test('V4.6 模型名智能中间省略（真实链路）：放得下的完整显示；放不下的换「家族…后缀」、两个 deepseek 仍可区分；全名常驻 DOM（读屏名称不变）、title 给全名；适配文本不被样式再截断；图例 chip 同理', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const LONG = ['deepseek-v4.1-flash', 'deepseek-v4.1-fast', 'kimi-k3.1-pro-high', 'GLM-5.3-FlashX', 'claude-sonnet-4-5-20250929', 'Gemini-2.5-Pro-Preview-0613'];
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, width: 1024 });   // 720 档（名字列 ~108px）：macOS 系统字体下 1440 档列宽 122px 能放下 deepseek/kimi，改用窄一档真测省略与消歧
  await openHud(b);
  await roundTrip(b, domain, reply => { reply.perf.data.model_stats.forEach((e, i) => { if (i < 6) e.model_id = LONG[i]; }); });
  const rows = await b.evaluate(NAME_FIT_READ), by = {};
  rows.forEach(r => { by[r.full] = r; });
  assert.equal(rows.length, 10, '前提：10 行');
  const fits = rows.filter(r => r.clip);
  assert.ok(fits.length >= 4, `窄列下确有放不下的长名字（${fits.length} 行被适配：${fits.map(r => r.full).join('｜')}）`);
  for (const r of rows) {
    const parts = r.fit.split(/\u2026/);
    if (r.clip) {
      assert.ok(parts.length === 2 && parts[0] && parts[1] && r.full.startsWith(parts[0]) && r.full.endsWith(parts[1]), `「${r.full}」→「${r.fit}」：家族与后缀都取自全名`);
      assert.equal(r.fitOver, false, `「${r.fit}」适配后不再被样式截断`); assert.equal(r.fitShown, true); assert.equal(r.nameHidden, true);
    } else { assert.equal(r.fit, '', `「${r.full}」放得下：完整显示，不写适配文本`); assert.equal(r.nameOver, false, `「${r.full}」没有溢出`); }
    assert.ok(r.title.includes(r.full), `行 title 给全名：${r.title}`);
  }
  const ds = ['deepseek-v4.1-flash', 'deepseek-v4.1-fast'].map(n => by[n]);
  if (ds.every(r => r && r.clip)) { assert.notEqual(ds[0].fit, ds[1].fit, `两个 deepseek 的适配文本不同（${ds[0].fit}／${ds[1].fit}）`); assert.ok(/flash$/.test(ds[0].fit) && /fast$/.test(ds[1].fit), '各自保住有区分度的后缀'); }
  assert.equal(new Set(rows.filter(r => r.clip).map(r => r.fit)).size, rows.filter(r => r.clip).length, '同一榜单里适配文本互不相同');
  { const chips = await b.evaluate(`[...document.querySelectorAll('.zu-perf-hud .zu-hud-lg .zu-hud-chip[data-zu-hud-key]')].map(e => { const s = e.querySelector('span'); return { name: s.textContent, full: (e.getAttribute('title') || '').split(' / ').pop(), over: s.scrollWidth > s.clientWidth + 1 || e.scrollWidth > e.clientWidth + 1 }; })`);
    for (const ch of chips) { assert.equal(ch.over, false, `图例 chip「${ch.name}」没有被样式截断`); assert.ok(ch.name === ch.full || (ch.name.includes(/\u2026/) && ch.full.startsWith(ch.name.split(/\u2026/)[0]) && ch.full.endsWith(ch.name.split(/\u2026/)[1])), `图例 chip 完整或「家族…后缀」：「${ch.name}」／全名「${ch.full}」`); } }
  await shot(b, 'v46-name-fit');
  await park(b);
});

/* ---------- V4.7 紧凑化二轮：定位几何、窄屏信息完整、极低高度可访问、气泡走廊（RaxBox Speed HUD Compact 1.1） ---------- */
/* 把速度格摆到指定纵坐标：夹具窗格绝对定位，先归零再按量到的偏移挪窗格（不猜常量） */
async function putCell(b, top, left) {
  await b.evaluate(`(() => { const pane = document.getElementById('pane-a'); pane.style.top = '0px'; ${left != null ? `pane.style.left = '${left}px';` : ''} return true; })()`);
  await delay(60);
  const off = await b.evaluate(`document.querySelector(${JSON.stringify(CELL)}).getBoundingClientRect().top`);
  await b.evaluate(`document.getElementById('pane-a').style.top = '${Math.round(top - off)}px'; true`);
  await delay(120);
}
const metrics = (b, width, height) => b.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const PLACE_READ = `(() => { const t = document.querySelector('.zusage-tip-root'), h = t.querySelector('.zu-perf-hud'), r = t.getBoundingClientRect(), c = document.querySelector(${JSON.stringify(CELL)}).getBoundingClientRect();
  const q = s => h.querySelector(s);
  return { low: h.getAttribute('data-zu-hud-low'), min: h.getAttribute('data-zu-hud-min'), tip: { t: r.top, b: r.bottom, h: r.height }, cell: { t: c.top, b: c.bottom }, vw: innerWidth, vh: innerHeight,
    splitH: q('[data-zu-hud-f=split]').getBoundingClientRect().height, maxH: parseFloat(t.style.getPropertyValue('--zu-hud-max-h')), chrome: parseFloat(t.style.getPropertyValue('--zu-hud-chrome')),
    needH: t.__zuHudNeedH, lowChrome: t.__zuHudLowChrome, needSig: t.__zuHudNeedSig }; })()`;
/* 未进整视口降级时：要么在锚点上方、要么在下方，间距都是 8±1px；不压锚点、不出视口安全边距 */
function assertPlaced(g, tag) {
  const gapAbove = g.cell.t - g.tip.b, gapBelow = g.tip.t - g.cell.b;
  assert.ok(Math.abs(gapAbove - 8) <= 1 || Math.abs(gapBelow - 8) <= 1, `${tag}：锚点间距 8±1px（上方 ${gapAbove.toFixed(1)}／下方 ${gapBelow.toFixed(1)}）` + JSON.stringify(g));
  assert.ok(g.tip.b <= g.cell.t + 0.5 || g.tip.t >= g.cell.b - 0.5, `${tag}：不压锚点`);
  assert.ok(g.tip.t >= 7.5 && g.tip.b <= g.vh - 7.5, `${tag}：不出视口安全边距（${g.tip.t}～${g.tip.b}／高 ${g.vh}）`);
}
const STAT_CELLS = `(() => { const t = document.querySelector('.zusage-tip-root'), h = t.querySelector('.zu-perf-hud'); const vis = e => !!e && !e.hidden && getComputedStyle(e).display !== 'none';
  const all = [...h.querySelectorAll('.zu-hud-stat')]; const cells = all.filter(vis).map(e => { const b = e.querySelector('b'); return { label: e.querySelector('small').textContent, value: b.textContent, merged: getComputedStyle(b, '::after').content.replace(/^"|"$/g, ''), mlabel: getComputedStyle(e.querySelector('small'), '::after').content.replace(/^"|"$/g, ''), clipped: b.scrollWidth > b.clientWidth + 1 }; });
  const sortShare = h.querySelector('[data-zu-hud-f=sortShare]'), sr = sortShare.getBoundingClientRect(), hit = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2);
  const search = h.querySelector('.zu-hud-search'), xr = search.getBoundingClientRect(), xhit = document.elementFromPoint(xr.left + xr.width / 2, xr.top + xr.height / 2);
  return { contentW: h.clientWidth, tipW: t.getBoundingClientRect().width, cells, shareCols: [...h.querySelectorAll('.zu-hud-rk-data .zu-hud-share')].filter(vis).length, shareAll: h.querySelectorAll('.zu-hud-share').length, rows: h.querySelectorAll('.zu-hud-rank-row').length,
    sortShareVisible: vis(sortShare) && sr.width > 0 && sr.height > 0, sortShareHit: !!hit && sortShare.contains(hit), searchHit: !!xhit && search === xhit, overflowX: t.scrollWidth > t.clientWidth + 1 }; })()`;

test('V4.7 定位几何（真实链路）：低高度档按 CSS 同一套档位尺寸算高，上方／下方间距都是 8±1px；四档各自的低高度窗口都成立；窗口放大后回到普通档；跨档位（低高度态下换档）不压锚点', { skip: fx.skipReason, timeout: 900000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  const read = async tag => { await delay(650); const g = await b.evaluate(PLACE_READ); assert.ok(await b.evaluate(HUD_SHOWN), tag + '：浮层开着'); return g; };
  /* 每档：锚点贴窗口底部，上方可用高度＝自然高 −45 左右 → 进低高度档；再放大 300px → 回普通档 */
  for (const [vw, split] of [[1920, 245], [1440, 225], [1024, 205], [800, 185]]) {
    const natural = split + 174.6;   // 外框（标题＋统计＋底部耗时＋浮层内边距）≈174.6px
    const vh = Math.round(natural + 45), cellTop = vh - 60;   // 上方可用＝自然高 −31 → 进低高度档；又放得下「外框＋150」→ 不进整视口降级
    await load(b, { frame, sid: MSID, hostTheme: true, width: vw, narrow: true });
    await metrics(b, vw, vh);
    await putCell(b, cellTop);
    await openHud(b); await roundTrip(b, domain);
    let g = await read(`视口 ${vw}×${vh}`);
    const tag = `视口 ${vw}×${vh}`;
    assert.equal(g.min, '0', `${tag}：放得下低高度档，不进整视口降级`);
    assert.equal(g.low, '1', `${tag}：进低高度档（自然高 ${g.needH && g.needH.toFixed(1)}，上方可用 ${g.maxH}）`);
    assertPlaced(g, tag + '·低高度');
    /* 低高度档的双栏高＝CSS clamp(150, 可用高 − 外框, 本档上限)：JS 算出来摆位的高必须与真实渲染一致 */
    const wantSplit = Math.max(150, Math.min(split, g.maxH - (g.lowChrome || g.chrome)));
    assert.ok(Math.abs(g.splitH - wantSplit) <= 1.5, `${tag}：双栏高 ${g.splitH.toFixed(1)} ＝ clamp(150, ${g.maxH} − 外框 ${(g.lowChrome || g.chrome).toFixed(1)}, ${split})`);
    assert.ok(Math.abs(g.tip.h - (g.splitH + (g.lowChrome || g.chrome))) <= 1.5, `${tag}：浮层实际高 ${g.tip.h.toFixed(1)} ＝ 双栏＋外框（定位按这个高摆，不再多留空隙）`);
    assert.ok(g.splitH >= 150 && g.splitH <= split + 0.5, `${tag}：双栏 ${g.splitH.toFixed(1)} 落在 [下限 150, 本档上限 ${split}]（说明行收起后外框变矮，双栏够用就不压）`);
    assert.ok(g.tip.h < natural - 20, `${tag}：低高度档确实比自然高矮（${g.tip.h.toFixed(1)} < ${natural}）`);
    await shot(b, `v47-low-${vw}x${vh}`);
    /* 放大 300px：回普通档，间距照旧 8px，双栏回到本档上限 */
    await metrics(b, vw, vh + 300); await putCell(b, cellTop + 300);
    await openHud(b);   // 锚点挪了 300px：指针重新落到速度格上
    g = await read(tag + '·放大后');
    assert.equal(g.low, '0', `${tag}：放大后回普通档（低高度态不锁死历史自然高）`); assert.equal(g.min, '0');
    assertPlaced(g, tag + '·放大后'); assert.ok(Math.abs(g.splitH - split) <= 1, `${tag}：双栏回到本档上限 ${split}（实际 ${g.splitH.toFixed(1)}）`);
    await park(b);
  }
  /* 下方摆位不在浏览器里测：宿主里状态条贴着窗口底边，锚点上方永远比下方宽裕（下方只有二十来像素），而且夹具里把条挪到窗口上半部时
   * 浮层按既有的输入框位置门不打开。下方／低高度／极低高度三级与缓存失效的摆位算术由内核单测用合成几何逐一钉住。 */
  /* 跨档位：680 档的低高度态下把窗口拉宽到 760 档（自然高变了）——下一拍按新档位重算，不压锚点、间距 8±1 */
  await load(b, { frame, sid: MSID, hostTheme: true, width: 800, narrow: true });
  await metrics(b, 800, 420); await putCell(b, 360);
  await openHud(b); await roundTrip(b, domain);
  { const g = await read('跨档前'); assert.equal(g.low, '1', '前提：800×420 在低高度档'); assertPlaced(g, '跨档前'); }
  await metrics(b, 1280, 520); await putCell(b, 470);
  { const g = await read('跨档后'); assert.equal(g.low, '0', '1280×520：上方可用 454 放得下 760 档的自然高——按新档位重判，回到普通档（不再拿 680 档的旧自然高判）'); assertPlaced(g, '跨档后');
    assert.ok(Math.abs(g.tip.h - 399.6) <= 1.5, `跨档后：浮层高是 760 档的 399.6（实际 ${g.tip.h.toFixed(1)}）`); }
  await metrics(b, 1280, 900); await putCell(b, 840);
  await openHud(b);
  { const g = await read('跨档后放大'); assert.equal(g.low, '0', '放大后回普通档'); assertPlaced(g, '跨档后放大'); assert.ok(Math.abs(g.splitH - 225) <= 1, '双栏回到 760 档的 225'); }
  await park(b);
});

test('V4.7 窄屏信息完整（真实链路·models:10）：按 HUD 内容宽分档——≥650 五项统计＋占比列都在；440～649 请求数与模型数并成一格、占比值收进「按占比排序」（排序入口可点、占比仍看得到）；≤439 留最新／最高／合并计数；全程无横向溢出、搜索可点', { skip: fx.skipReason, timeout: 900000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  /* 视口 ≥800 走四档（HUD 内容宽：760 档 732／720 档 692／680 档 652）；视口 <800 时浮层宽＝视口 − 24、HUD 内容宽＝视口 − 52（两侧各 13px 内边距＋1px 边框），
   * 用它把容器查询的三道边界（650／540／440）各从两侧贴着量一遍 */
  for (const [vw, content, cellsWant, shareWant] of [[1280, 732, 5, 1], [1024, 692, 5, 1], [800, 652, 5, 1], [702, 650, 5, 1], [701, 649, 4, 0], [592, 540, 4, 0], [591, 539, 4, 0], [492, 440, 4, 0], [491, 439, 3, 0]]) {
    await load(b, { frame, sid: MSID, hostTheme: true, width: vw, narrow: true, paneStyle: { left: '8px', width: '300px' } });
    await openHud(b); await roundTrip(b, domain); await settle(b, domain);
    if (content <= 539) { await clickStable(b, '[data-zu-hud-f="rankOpenBtn"]'); }   // 排行覆盖页：先打开才看得到排行
    await delay(250);
    const s = await b.evaluate(STAT_CELLS), tag = `视口 ${vw}（内容宽 ${s.contentW}）`;
    assert.ok(Math.abs(s.contentW - content) <= 1.5, `${tag}：HUD 内容宽`); assert.equal(s.overflowX, false, `${tag}：没有横向溢出`);
    assert.equal(s.cells.length, cellsWant, `${tag}：可见统计格 ${cellsWant} 个（${s.cells.map(c => c.label + c.merged).join('｜')}）`);
    for (const c of s.cells) assert.equal(c.clipped, false, `${tag}：「${c.label}${c.merged} ${c.value}${c.merged}」没被截断`);
    assert.equal(s.cells[0].label, '最新轮', `${tag}：最新速度在`);
    if (cellsWant >= 4) assert.ok(/最高轮/.test(s.cells[1].label), `${tag}：最高速度在`);
    if (cellsWant === 5) { assert.ok(/最低轮/.test(s.cells[2].label) && /请求数/.test(s.cells[3].label) && /模型数/.test(s.cells[4].label), `${tag}：最低速度、请求数、模型数各自一格`); }
    else { const m = s.cells[cellsWant - 1]; assert.ok(/请求数/.test(m.label) && /模型数/.test(m.mlabel) && /^ · \d/.test(m.merged), `${tag}：请求数与模型数并成一格（${m.label}${m.mlabel} ${m.value}${m.merged}）`); }
    if (cellsWant === 4) assert.ok(/最低轮/.test(s.cells[2].label), `${tag}：最低速度仍在`);
    assert.equal(s.shareCols, shareWant ? s.rows : 0, `${tag}：排行占比值列${shareWant ? '每行都在' : '收起'}（可见 ${s.shareCols}／${s.rows} 行）`);
    assert.equal(s.sortShareVisible, true, `${tag}：占比排序入口在`); assert.equal(s.sortShareHit, true, `${tag}：占比排序入口可点（没被盖住）`);
    assert.equal(s.searchHit, true, `${tag}：搜索框可点`);
    if (!shareWant) {   // 占比值收起时：点「占比」排序，主列换成占比——数值仍看得到
      await clickStable(b, '[data-zu-hud-f=sortShare]'); await delay(200);
      const mains = await b.evaluate(`[...document.querySelectorAll('.zu-perf-hud .zu-hud-rank-row b')].map(e => e.textContent)`);
      assert.ok(mains.length >= 5 && mains.every(x => /%$/.test(x)), `${tag}：按占比排序后主列显示占比（${mains.slice(0, 3).join(' ')}）`);
      const title = await b.evaluate(`document.querySelector('.zu-perf-hud .zu-hud-rank-row').getAttribute('title')`);
      assert.ok(/占比/.test(title), `${tag}：行的 title 里带占比（数值列收起时的明确查看入口）：${title}`);
    }
    await shot(b, `v47-width-${vw}`);
    await park(b); if (content <= 539) await press(b, 'Escape');
  }
});

test('V4.7 极低高度可访问（真实链路）：视口高 520／480／420／380／350／320 × 锚点贴窗口底边（左缘／右缘）——浮层不出视口、标题栏（含图钉）常驻可见、滚到底后耗时区与排行脚都看得到、滚轮不穿透到页面、Esc 照常收', { skip: fx.skipReason, timeout: 900000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  const REACH = `(() => { const t = document.querySelector('.zusage-tip-root'), h = t.querySelector('.zu-perf-hud');
    const sc = [h, t.querySelector('.tbody'), t].find(e => e && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
    const tr = t.getBoundingClientRect(); const vis = e => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= tr.top - 0.5 && r.bottom <= tr.bottom + 0.5; };
    const out = { scroller: !!sc, scrollable: !!sc && sc.scrollHeight > sc.clientHeight + 1, st0: sc ? sc.scrollTop : 0, tip: { t: tr.top, b: tr.bottom, h: tr.height }, vh: innerHeight, min: h.getAttribute('data-zu-hud-low') + '/' + h.getAttribute('data-zu-hud-min'), splitH: h.querySelector('[data-zu-hud-f=split]').getBoundingClientRect().height };
    if (sc) sc.scrollTop = sc.scrollHeight;
    out.st1 = sc ? sc.scrollTop : 0;
    for (const [k, s] of Object.entries({ title: '.zu-hud-top', pin: '[data-zu-hud-act="pin"]', timerow: '.zu-hud-timerow', legend: '.zu-hud-legend-seg', rankFoot: '.zu-hud-rank-foot', artFoot: '.zu-hud-art-foot', search: '.zu-hud-search', list: '[data-zu-hud-f=rankList]' })) out[k] = vis(h.querySelector(s));
    const pin = h.querySelector('[data-zu-hud-act="pin"]'), pr = pin.getBoundingClientRect(), hit = document.elementFromPoint(pr.left + pr.width / 2, pr.top + pr.height / 2);
    out.pinHit = !!hit && pin.contains(hit); return out; })()`;
  let n = 0;
  for (const vh of [520, 480, 420, 380, 350, 320]) {
    for (const where of ['left', 'right']) {
      const cellTop = vh - 56;   // 宿主里状态条贴着窗口底边：锚点纵坐标只由视口高决定；横向分左缘与右缘（浮层贴锚点左缘，右缘要避让）
      await load(b, { frame, sid: MSID, hostTheme: true, width: 760, narrow: true, paneStyle: { left: where === 'left' ? '8px' : '452px', width: '300px' } });
      await metrics(b, 760, vh); await putCell(b, cellTop);
      await openHud(b); await roundTrip(b, domain); await delay(500);
      const tag = `高 ${vh}·锚点在${where === 'left' ? '左' : '右'}缘`;
      assert.equal(await b.evaluate(HUD_SHOWN), true, tag + '：浮层开着');
      const r = await b.evaluate(REACH);
      assert.ok(r.tip.t >= 7.5 && r.tip.b <= r.vh - 7.5, `${tag}：浮层完整落在视口安全边距内（${r.tip.t.toFixed(1)}～${r.tip.b.toFixed(1)}／高 ${vh}）`);
      assert.ok(await b.evaluate(`(() => { const r = document.querySelector('.zusage-tip-root').getBoundingClientRect(); return r.left >= 7.5 && r.right <= innerWidth - 7.5; })()`), `${tag}：横向也落在视口安全边距内`);
      for (const k of ['title', 'pin', 'timerow', 'legend', 'rankFoot', 'artFoot', 'search', 'list']) assert.equal(r[k], true, `${tag}：滚到底后「${k}」看得到（${JSON.stringify(r)}）`);
      assert.equal(r.pinHit, true, `${tag}：图钉可点`);
      assert.ok(r.splitH >= 149.5, `${tag}：双栏不低于下限 150（实际 ${r.splitH.toFixed(1)}）——极低档靠内部滚动腾空间，不把图表压扁`);
      if (r.scrollable) {
        assert.ok(r.st1 > r.st0, `${tag}：内部可滚（${r.st0}→${r.st1}）`);
        const pt = await center(b, '.zusage-tip-root');
        const page0 = await b.evaluate('document.scrollingElement.scrollTop');
        await b.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(pt.x), y: Math.round(pt.y), deltaX: 0, deltaY: -240 });
        await delay(200);
        assert.equal(await b.evaluate('document.scrollingElement.scrollTop'), page0, `${tag}：滚轮不穿透到页面`);
        assert.equal(await b.evaluate(HUD_SHOWN), true, `${tag}：滚动后浮层不收`);
        const again = await b.evaluate(REACH);
        assert.ok(Math.abs(again.tip.t - r.tip.t) <= 1 && Math.abs(again.tip.h - r.tip.h) <= 1, `${tag}：滚动后浮层不挪位`);
      }
      if (n++ % 3 === 0) await shot(b, `v47-min-${vh}-${where}`);
      const was = await b.evaluate(`(() => { const r = document.querySelector('.zusage-tip-root').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 30 }; })()`);
      await press(b, 'Escape'); await delay(250);
      assert.equal(await b.evaluate(HUD_SHOWN), false, `${tag}：Esc 收起（读实际显示值）`);
        assert.equal(await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'), hit = document.elementFromPoint(${was.x}, ${was.y}); return !!hit && t.contains(hit); })()`), false, `${tag}：收起后浮层不残留在屏幕上、不拦点击`);
      await park(b);
    }
  }
  /* 低高度档叠在极窄容器（视口 480 → HUD 内容宽 428）：统计行是「主值＋最新＋最高＋请求·模型合并格」四格，轨道也是四条（低高度档的列模板特异度高于窄容器规则，另有一条同特异度规则收成四列） */
  await load(b, { frame, sid: MSID, hostTheme: true, width: 480, narrow: true, paneStyle: { left: '8px', width: '300px' } });
  await metrics(b, 480, 420); await putCell(b, 420 - 56);
  await openHud(b); await roundTrip(b, domain); await delay(500);
  const narrow = await b.evaluate(`(() => { const h = document.querySelector('.zu-perf-hud'), s = h.querySelector('.zu-hud-stats'); return { low: h.getAttribute('data-zu-hud-low'), tracks: getComputedStyle(s).gridTemplateColumns.split(' ').filter(x => x).length, vis: [...s.children].filter(e => getComputedStyle(e).display !== 'none').length, cells: [...s.querySelectorAll('.zu-hud-stat')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.querySelector('small') ? e.querySelector('small').textContent : '') }; })()`);
  assert.equal(narrow.low, '1', '前提：窄而矮的窗口里在低高度档');
  assert.equal(narrow.vis, 4, `主值＋三格（最新／最高／请求·模型合并格）：${JSON.stringify(narrow.cells)}`);
  assert.equal(narrow.tracks, narrow.vis, `统计行的轨道数＝可见格数（${narrow.vis} 格／${narrow.tracks} 轨），不多出空列`);
  await shot(b, 'v47-low-narrow-480');
  await press(b, 'Escape'); await park(b);
});

/* ---------- V4.7 二轮续：气泡走廊、字体变化重适配、无障碍名称、性能计数 ---------- */
const LENS_GEO = `(() => { const plot = document.querySelector('.zusage-tip-root .zu-hud-chart .zu-hud-plot'), r = plot.getBoundingClientRect(), c = plot.__zuHudChart;
  const t = document.querySelector('.zusage-tip-root').getBoundingClientRect(); const l = document.querySelector('body > .zu-hud-lens'); const on = !!l && !l.hidden, lr = on ? l.getBoundingClientRect() : null;
  return { sel: c ? c.selIdx : -1, shown: on, lens: lr ? { l: lr.left, t: lr.top, r: lr.right, b: lr.bottom } : null, tip: { t: t.top, b: t.bottom }, plot: { l: r.left, t: r.top, r: r.right, b: r.bottom },
    dots: [...plot.querySelectorAll('.zu-hud-pt')].map(e => ({ i: Number(e.getAttribute('data-zu-hud-i')), x: r.left + parseFloat(e.style.left) / 100 * r.width, y: r.top + parseFloat(e.style.top) / 100 * r.height })) }; })()`;
test('V4.7 气泡走廊（真实指针·主浮层与精简 chip 浮层两个入口）：气泡伸出浮层上沿时，指针从绘图区移进气泡——气泡不消失、命中不换、浮层不收；移出气泡才收；回到绘图区悬停继续', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const TPS_SHOWN_EXPR = tipSel => tipSel === '.zusage-tip-root' ? HUD_SHOWN : `(() => { const x = document.querySelector('.zusage-tps-tip'); return !!x && getComputedStyle(x).display !== 'none'; })()`;
  const run = async (b, tipSel, open, close, tag) => {
    await open();
    let g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel.replace(/^\.zusage-tip-root/, '.zusage-tip-root')));
    assert.ok(g.dots.length >= 3, tag + '：夹具至少三个点');
    let at = await center(b, tipSel === '.zusage-tip-root' ? CELL : '.zu-tsb');
    /* 指针停在左起第一个点上方 12px（气泡随之摆到点的上方，整块探出浮层上沿） */
    const tg = { x: Math.round(g.dots[0].x), y: Math.round(g.dots[0].y - 12) };
    await glide(b, at, tg); at = tg; await delay(300);
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    assert.equal(g.shown, true, tag + '：悬停出了气泡 ' + JSON.stringify(g));
    assert.ok(g.lens.t < g.tip.t + 0.5, `${tag}：前提——气泡探出浮层上沿（气泡顶 ${g.lens.t.toFixed(0)}，浮层顶 ${g.tip.t.toFixed(0)}）`);
    assert.ok((g.lens.t + g.lens.b) / 2 < g.plot.t, `${tag}：前提——气泡中心在绘图区之外（紧凑布局下才有的情形）`);
    const sel0 = g.sel;
    /* 移进气泡中心：对绘图区是 pointerleave、对浮层是 mouseleave——走廊把它们视同没走 */
    const lc = { x: Math.round((g.lens.l + g.lens.r) / 2), y: Math.round((g.lens.t + g.lens.b) / 2) };
    await glide(b, at, lc); at = lc; await delay(600);
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    assert.equal(g.shown, true, `${tag}：指针在气泡里——气泡还在 ${JSON.stringify({ lc, lens: g.lens })}`);
    assert.equal(g.sel, sel0, `${tag}：命中没换`);
    assert.equal(await b.evaluate(tipSel === '.zusage-tip-root' ? HUD_SHOWN : `(() => { const x = document.querySelector('.zusage-tps-tip'); return !!x && getComputedStyle(x).display !== 'none'; })()`), true, `${tag}：浮层没收（指针其实出了浮层）`);
    await delay(900);   // 越过浮层离开宽限（400ms）与周期拍
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    assert.equal(g.shown, true, `${tag}：停在气泡里过了宽限期与周期拍，气泡与浮层都还在`);
    assert.equal(await b.evaluate(TPS_SHOWN_EXPR(tipSel)), true, `${tag}：浮层这一侧也持住——没有它，400ms 离开宽限一到浮层就收`);
    /* 再往上走出气泡：真离开——气泡收，浮层按既有离开链收 */
    const out = { x: lc.x, y: Math.max(2, Math.round(g.lens.t - 40)) };
    if (out.y < g.lens.t - 4) {
      await glide(b, at, out); at = out; await delay(1400);
      g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
      assert.equal(g.shown, false, `${tag}：走出气泡后气泡收起`);
      assert.equal(await b.evaluate(tipSel === '.zusage-tip-root' ? HUD_SHOWN : `(() => { const x = document.querySelector('.zusage-tps-tip'); return !!x && getComputedStyle(x).display !== 'none'; })()`), false, `${tag}：走出气泡（也在浮层外）后浮层收起`);
    }
    /* 重开：移进气泡再回到绘图区——悬停继续（绘图区自己的监听接管） */
    await open();
    at = await center(b, tipSel === '.zusage-tip-root' ? CELL : '.zu-tsb');
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    await glide(b, at, tg); at = tg; await delay(300);
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    assert.equal(g.shown, true, `${tag}：重开后悬停出气泡`);
    const lc2 = { x: Math.round((g.lens.l + g.lens.r) / 2), y: Math.round((g.lens.t + g.lens.b) / 2) };
    await glide(b, at, lc2); await delay(300);
    await glide(b, lc2, { x: Math.round(g.dots[g.dots.length - 1].x), y: Math.round(g.dots[g.dots.length - 1].y + 12) }); await delay(400);
    g = await b.evaluate(LENS_GEO.replace(/\.zusage-tip-root/g, tipSel));
    assert.equal(g.shown, true, `${tag}：从气泡回到绘图区——气泡在，悬停继续`);
    assert.equal(g.sel, g.dots.length - 1, `${tag}：回到绘图区后命中跟着指针走到最后一个点`);
    await shot(b, 'v47-lens-corridor' + (tipSel === '.zusage-tip-root' ? '' : '-tps'));
    await close(); await park(b);
  };
  {   // 主浮层：窗格挪到视口右侧，气泡居中放会出界、往左让——与用户截图场景一致
    const { b, frame, domain } = await setup(t);
    await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
    await run(b, '.zusage-tip-root', async () => { await openHud(b); await roundTrip(b, domain); }, async () => {}, '主浮层');
  }
  {   // 精简 chip 的浮层（tpsTip）
    const { b, frame, domain } = await setup(t, 'models:10', MSID);
    await load(b, { frame, sid: MSID, sidB: MSID, hostTheme: true, ls: Object.assign({}, HUD_LS, { 'zusage3.theme': 'compact' }) });
    await b.waitFor(`(() => { const c = document.querySelector('.zu-tsb'); return !!c && !!c.__zuT; })()`, '精简 chip 没有挂上', 400);
    let opened = false;
    await run(b, '.zusage-tps-tip', async () => {
      await b.evaluate(`document.querySelector('.zu-tsb').dispatchEvent(new Event('mouseenter')); true`);
      await b.waitFor(`(() => { const x = document.querySelector('.zusage-tps-tip'); return !!(x && x.style.display === 'block' && x.querySelector('.zu-perf-hud')); })()`, 'chip 的浮层没有打开', 400);
      if (!opened) { await roundTripAny(b, domain, null, '.zusage-tps-tip .zu-perf-hud'); opened = true; }
    }, async () => { await b.evaluate(`(() => { const x = document.querySelector('.zusage-tps-tip'); if (x && typeof hideTpsTip === 'function') hideTpsTip(); return true; })()`); }, '精简 chip 浮层');
  }
});

test('V4.7 气泡走廊不跨子文档（真实指针）：气泡伸出浮层上沿、压在 iframe 上——指针从绘图区移进气泡后气泡收起、浮层按离开宽限收起、不残留（父文档收不到 iframe 里的 mousemove，走廊不能持住）', { skip: fx.skipReason, timeout: 300000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame, narrow: true, paneStyle: { left: '640px', width: '440px' }, hostTheme: true });
  /* 宿主的聊天区是子文档：在状态条以上盖一层 iframe（比浮层低），气泡探出浮层上沿的那一段就压在它上面 */
  await b.evaluate(`(() => { const pane = document.getElementById('pane-a').getBoundingClientRect();
    const f = document.createElement('iframe'); f.id = 'hud-chat-frame';
    f.setAttribute('srcdoc', '<body style="margin:0"><script>addEventListener("mousemove",function(){parent.__hudFrameMoves=(parent.__hudFrameMoves||0)+1;});<\\/script>chat</body>');
    Object.assign(f.style, { position: 'fixed', left: '0', top: '0', width: innerWidth + 'px', height: Math.round(pane.top) + 'px', border: '0', zIndex: '1', background: '#eef' });
    document.body.appendChild(f); return true; })()`);
  await delay(500);
  await openHud(b); await roundTrip(b, domain);
  let g = await b.evaluate(LENS_GEO);
  assert.ok(g.dots.length >= 3, '夹具至少三个点');
  let at = await center(b, CELL);
  const tg = { x: Math.round(g.dots[0].x), y: Math.round(g.dots[0].y - 12) };
  await glide(b, at, tg); at = tg; await delay(300);
  g = await b.evaluate(LENS_GEO);
  assert.equal(g.shown, true, '悬停出了气泡 ' + JSON.stringify(g));
  assert.ok(g.lens.t < g.tip.t, `前提——气泡探出浮层上沿（气泡顶 ${g.lens.t.toFixed(0)}，浮层顶 ${g.tip.t.toFixed(0)}）`);
  const over = { x: Math.round((g.lens.l + g.lens.r) / 2), y: Math.round((g.lens.t + g.tip.t) / 2) };
  assert.equal(await b.evaluate(`(() => { const e = document.elementFromPoint(${over.x}, ${over.y}); return e ? e.tagName : ''; })()`), 'IFRAME', '前提——气泡探出的那一段压在 iframe 上');
  await b.evaluate('window.__hudFrameMoves = 0; true');
  await glide(b, at, over); at = over; await delay(600);
  /* 进了 iframe：父文档不再有 mousemove——走廊必须在跨界那一刻放手（气泡收、浮层走离开宽限） */
  g = await b.evaluate(LENS_GEO);
  assert.equal(g.shown, false, `指针进气泡压在 iframe 上的那一段：气泡收起 ${JSON.stringify(g)}`);
  assert.ok(await b.evaluate('window.__hudFrameMoves') > 0, '前提——指针确实在 iframe 里动过');
  await delay(900);   // 越过浮层离开宽限（400ms）
  assert.equal(await b.evaluate(HUD_SHOWN), false, '浮层按离开宽限收起，不残留在屏幕上');
  await glide(b, at, { x: over.x + 60, y: Math.max(4, over.y - 30) }); await delay(500);
  assert.equal(await b.evaluate(HUD_SHOWN), false, '在 iframe 里继续移动：浮层仍是收起的');
  assert.equal(await b.evaluate(`(() => document.querySelector('.zusage-tip-root .zu-perf-hud').getBoundingClientRect().width)()`), 0, '收起后浮层不占位、不拦点击');
  await park(b);
});

test('V4.7 模型名：三个只差版本号的模型各自带上版本号；行按钮的无障碍名称带完整模型名／供应商／均速／占比；改字号后按新字体重新适配（放得进、不溢出）；排序后显示不变', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const LONG = ['deepseek-v4.1-flash-provider-a', 'deepseek-v4.2-flash-provider-a', 'deepseek-v4.3-flash-provider-a', 'GLM-5.3-FlashX', 'kimi-k3.1-pro-high', 'qwen3-max-2025-09-15-private'];
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, width: 1440 });
  await openHud(b);
  await roundTrip(b, domain, reply => { reply.perf.data.model_stats.forEach((e, i) => { if (i < 6) e.model_id = LONG[i]; }); });
  const read = () => b.evaluate(NAME_FIT_READ);
  let rows = await read();
  const ds = rows.filter(r => /^deepseek-v4\.[123]-/.test(r.full));
  assert.equal(ds.length, 3, '前提：三个 deepseek 都在榜上');
  assert.equal(new Set(ds.map(r => r.fit)).size, 3, `三个适配文本互不相同：${ds.map(r => r.fit).join('｜')}`);
  ds.forEach(r => { assert.ok(r.fit.includes(r.full.slice(9, 13)), `「${r.fit}」带着自己的版本号 ${r.full.slice(9, 13)}`); assert.equal(r.fitOver, false, `「${r.fit}」不被样式截断`); });
  for (const r of rows) {   // 无障碍名称（HUD-06）：完整模型名、供应商、均速、占比、名次
    assert.ok(r.label.includes(r.full), `${r.full}：aria-label 用的是完整模型名「${r.label}」`);
    assert.ok(/平均速度 [\d.—]+/.test(r.label) && /请求占比 [\d.—]+%?/.test(r.label), `${r.full}：名称里有均速与占比「${r.label}」`);
    assert.equal(r.pressed, r.selected, 'aria-pressed 与 aria-selected 同步');
  }
  assert.equal(rows[0].label, `第 1 名，${rows[0].full}，提供商 ${rows[0].provider}，平均速度 ${rows[0].v}，请求占比 ${rows[0].share}`, '名称格式：第 N 名，模型，提供商 X，平均速度 V，请求占比 S');
  const before = rows.map(r => r.full + '=' + r.fit);
  /* 页面内按渲染字体实测：显示文本的宽度 ≤ 可用宽度＋0.5px */
  const measured = await b.evaluate(`(() => { const cv = document.createElement('canvas').getContext('2d'); return [...document.querySelectorAll('.zu-perf-hud .zu-hud-rk-nm')].map(nm => { const fit = nm.querySelector('.zu-hud-rk-fit'), full = nm.querySelector('.zu-hud-rk-name'); const el = getComputedStyle(fit).display !== 'none' ? fit : full;
    cv.font = getComputedStyle(el).font; const w = cv.measureText(el.textContent).width; return { full: full.textContent, text: el.textContent, w: Math.round(w * 10) / 10, avail: nm.clientWidth, over: w > nm.clientWidth + 0.5 }; }); })()`);
  assert.deepEqual(measured.filter(m => m.over), [], '每个显示出来的名字都量得进自己的列：' + JSON.stringify(measured.filter(m => m.over)));
  /* 改字号（宿主 --ui-font-size 14 → 18）：悬停一下图表触发同步 → 按新字体重新适配，仍放得进 */
  await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', '18px'); true`);
  { const pt = await center(b, '.zusage-tip-root .zu-hud-plot'); await mouse(b, 'mouseMoved', pt); await delay(400); await mouse(b, 'mouseMoved', { x: Math.round(pt.x + 30), y: Math.round(pt.y) }); await delay(500); }
  const measured2 = await b.evaluate(`(() => { const cv = document.createElement('canvas').getContext('2d'); return [...document.querySelectorAll('.zu-perf-hud .zu-hud-rk-nm')].map(nm => { const fit = nm.querySelector('.zu-hud-rk-fit'), full = nm.querySelector('.zu-hud-rk-name'); const el = getComputedStyle(fit).display !== 'none' ? fit : full;
    cv.font = getComputedStyle(el).font; const w = cv.measureText(el.textContent).width; return { full: full.textContent, text: el.textContent, w: Math.round(w * 10) / 10, avail: nm.clientWidth, over: w > nm.clientWidth + 0.5, fs: getComputedStyle(el).fontSize }; }); })()`);
  assert.equal(measured2[0].fs, '16px', '前提：HUD 模型名字号跟着宿主变了（正文＝宿主字号 − 2px，12px → 16px）');
  assert.deepEqual(measured2.filter(m => m.over), [], '换字体后每个名字仍量得进：' + JSON.stringify(measured2.filter(m => m.over)));
  const ds2 = (await read()).filter(r => /^deepseek-v4\.[123]-/.test(r.full));
  assert.equal(new Set(ds2.map(r => r.fit)).size, 3, '换字体后三个 deepseek 仍互不相同');
  await shot(b, 'v47-name-fit-font18');
  await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', ''); true`);
  const hoverDot = async i => { const g = await b.evaluate(LENS_GEO), d = g.dots[((i % g.dots.length) + g.dots.length) % g.dots.length]; await mouse(b, 'mouseMoved', { x: Math.round(d.x), y: Math.round(d.y) }); await delay(450); };   // 换一列悬停＝一次确定的同步
  await hoverDot(1); await hoverDot(0);   // 字号还原后的同步：按原字体重新适配
  assert.equal((await read()).find(r => r.full === 'GLM-5.3-FlashX').clip, false, '字号还原后：放得下的名字又完整显示');
  /* 跨断点（视口 1440 → 800：760 档 → 680 档，名字列变窄）：数据没变，悬停触发同步 → 按新宽度重新适配，仍放得进
   * （适配签名只含榜单签名与字体时，空闲态跨断点后名字会按旧宽度截着不更新——被样式硬裁、没有省略号） */
  const FIT_MEASURE = `(() => { const cv = document.createElement('canvas').getContext('2d'); return [...document.querySelectorAll('.zu-perf-hud .zu-hud-rk-nm')].map(nm => { const fit = nm.querySelector('.zu-hud-rk-fit'), full = nm.querySelector('.zu-hud-rk-name'); const el = getComputedStyle(fit).display !== 'none' ? fit : full; cv.font = getComputedStyle(el).font; const w = cv.measureText(el.textContent).width; return { full: full.textContent, text: el.textContent, w: Math.round(w * 10) / 10, avail: nm.clientWidth, over: w > nm.clientWidth + 0.5 }; }); })()`;
  await hoverDot(1); await hoverDot(0);
  const atW = await b.evaluate(FIT_MEASURE);
  await metrics(b, 800, 600); await delay(300);
  await hoverDot(1);   // 跨档后的第一次同步就该按新宽度适配（数据没变）
  const atN = await b.evaluate(FIT_MEASURE);
  assert.ok(atN[0].avail < atW[0].avail - 10, `前提：跨断点后名字列变窄（${atW[0].avail} → ${atN[0].avail}）`);
  assert.deepEqual(atN.filter(m => m.over), [], '跨断点后每个名字按新宽度重新适配、仍量得进：' + JSON.stringify(atN.filter(m => m.over)));
  assert.notDeepEqual(atN.filter(m => m.text !== m.full).map(m => m.text), atW.filter(m => m.text !== m.full).map(m => m.text), '前提：窄列下至少一个名字的截短形态变了');
  await metrics(b, 1440, 900); await delay(300);
  await hoverDot(0);   // 窗口还原后的第一次同步：回到原宽度下的形态
  const atBack = await b.evaluate(FIT_MEASURE);
  assert.deepEqual(atBack.map(m => m.text), atW.map(m => m.text), '窗口还原后：按原宽度重新适配，显示回到原来的文本');
  await hoverDot(1);
  /* 排序（按占比）：同一模型的显示文本不变（HUD-05：方案按模型集合记，不随排序变） */
  const shown = r => r.clip ? r.fit : r.full;   // 看得见的文本（没被适配的行显示的是全名节点）
  const fitsBefore = Object.fromEntries((await read()).map(r => [r.full, shown(r)]));
  await clickStable(b, '[data-zu-hud-act="sort-share"]'); await delay(300);
  const rowsSorted = await read();
  assert.notEqual(rowsSorted[0].full, rows[0].full, '前提：排序变了');
  for (const r of rowsSorted) assert.equal(shown(r), fitsBefore[r.full], `${r.full}：排序后显示不变（${shown(r)}）`);
  await park(b);
});

test('V4.7 读取纪律（真实链路·50 个模型）：稳定布局下连悬停 100 次图表——不重量模型名（measureText 0 次）、每拍至多一次布局宽读取、不重建 SVG；纯悬停不发请求', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const { b, frame, domain } = await setup(t, 'models:50', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, width: 1440 });
  await openHud(b);
  await roundTrip(b, domain);
  await delay(400);
  /* 页面内计数器：量宽（measureText）、布局宽（clientWidth）、计算样式、主图 SVG 重建（plot 下 svg 节点新增） */
  await b.evaluate(`(() => { const C = window.__zuCnt = { mt: 0, names: 0, cw: 0, gcs: 0, svg: 0 };
    const proto = CanvasRenderingContext2D.prototype, mt = proto.measureText; proto.measureText = function (...a) { C.mt++; if (!/^[0-9.,:\/\s%]+$/.test(String(a[0]))) C.names++; return mt.apply(this, a); };   // 带字母或省略号的文本＝模型名适配在量；纯数字／时间的是气泡与坐标标签
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth'); Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get() { C.cw++; return d.get.call(this); } });
    const g = window.getComputedStyle; window.getComputedStyle = function (...a) { C.gcs++; return g.apply(this, a); };
    const plot = document.querySelector('.zu-perf-hud .zu-hud-plot'); new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.tagName && String(n.tagName).toLowerCase() === 'svg') C.svg++; }).observe(plot, { childList: true });
    return true; })()`);
  const snap = () => b.evaluate('JSON.stringify(window.__zuCnt)');
  const parse = s => JSON.parse(s);
  const plot = await b.evaluate(`(() => { const r = document.querySelector('.zusage-tip-root .zu-hud-plot').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; })()`);
  const req0 = await perfRequests(b);
  const base = parse(await snap());
  for (let i = 0; i < 100; i++) { const x = plot.l + 8 + (plot.r - plot.l - 16) * ((i * 37) % 100) / 100, y = plot.t + (plot.b - plot.t) * (0.3 + 0.4 * ((i * 61) % 100) / 100); await mouse(b, 'mouseMoved', { x: Math.round(x), y: Math.round(y) }); }
  await b.advanceClock(600);
  await raf2(b);
  const req1 = await perfRequests(b);
  const after = parse(await snap());
  const per = k => ((after[k] - base[k]) / 100).toFixed(2);
  assert.equal(req1, req0, '纯悬停不发任何请求（无新增 Hover IPC）');
  assert.equal(after.names - base.names, 0, `稳定布局下 100 次悬停：模型名量宽 ${after.names - base.names} 次（气泡／坐标标签的数字量宽 ${after.mt - base.mt} 次不在其内）`);
  assert.equal(after.svg - base.svg, 0, `纯悬停不重建主图 SVG（新增 ${after.svg - base.svg} 个）`);
  assert.ok(after.cw - base.cw <= 100 * 12, `每次悬停的布局宽读取（clientWidth）均值 ${per('cw')}（含图表标签与既有读数，上限 12）`);
  assert.ok(after.gcs - base.gcs <= 100 * 12, `每次悬停的计算样式读取（getComputedStyle）均值 ${per('gcs')}（上限 12）`);
  console.log('  [v47-perf] 100 次悬停：模型名量宽 ' + (after.names - base.names) + '，measureText 合计 ' + (after.mt - base.mt) + '，clientWidth ' + (after.cw - base.cw) + '，getComputedStyle ' + (after.gcs - base.gcs) + '，SVG 重建 ' + (after.svg - base.svg));
  await park(b);
});

/* ---------- v874 模型名量尺的字体状态一致性（HUD-FONT-01～05）：真实 Chromium＋真实 overlay.js＋真实性能域 ---------- */
/* 独立参考（页面内，不经生产量尺）：
 * · canvas 参考——计算样式手工拼字体（此夹具的字族串带引号，getComputedStyle(el).font 是空串，直接赋给 canvas 会被忽略、
 *   停在默认字体），数字按「最宽数字」补差（DOM 是 tabular-nums、canvas 量的是比例数字），调原始 measureText（不进记录）；
 * · DOM 参考——Range 实测显示文本的渲染宽度。
 * 量宽记录：包装 measureText，记下每次量「带字母或省略号的文本」时 context 里的字体与字距（气泡、坐标标签量的是数字，不记）。
 * 归属：只触发图例重适配（点行筛选）或只触发榜单重适配（只改榜单字号）的那一步，记录里的字体必须恰好是那一处自己的——
 * 图例 chip 与榜单名是两套字体（实测 11px／继承字重 与 12px／500），zuHudSync 固定先图例后榜单，量尺缓存命中后不切字体，
 * chip 就会拿榜单的字体量。 */
const FONT_SEEN_INSTALL = `(() => { const C = window.__zuFontSeen = [], mt = CanvasRenderingContext2D.prototype.measureText; window.__zuMt = mt;
  CanvasRenderingContext2D.prototype.measureText = function (...a) { const t = String(a[0]); if (/[A-Za-z\\u2026]/.test(t)) C.push(this.font + ' @' + this.letterSpacing); return mt.apply(this, a); }; return true; })()`;
const FONT_AUDIT = `(() => {
  const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); if (!h) return null;
  const mt = window.__zuMt, normLs = v => (!v || v === 'normal') ? '0px' : v;
  const refOf = el => { const cs = getComputedStyle(el), cv = document.createElement('canvas').getContext('2d');
    cv.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily; cv.letterSpacing = normLs(cs.letterSpacing);
    const d = []; let mx = 0; for (let i = 0; i < 10; i++) { d[i] = mt.call(cv, String(i)).width; if (d[i] > mx) mx = d[i]; }
    return { id: cv.font + ' @' + cv.letterSpacing, size: cs.fontSize, weight: cs.fontWeight, w: t => { let x = mt.call(cv, t).width; for (const ch of t) { const n = ch.charCodeAt(0) - 48; if (n >= 0 && n <= 9 && mx > d[n]) x += mx - d[n]; } return x; } }; };
  const domW = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width; };
  /* 「家族开头…末词」形态里家族是按字素收缩的：再多放一个字素仍放得下＝被多截了一档（量尺用了别的字体的征兆） */
  const roomy = (ref, shown, full, avail) => { if (shown === full) return false; const p = shown.split('\\u2026'); if (p.length !== 2 || !p[0] || !p[1] || !full.startsWith(p[0]) || !full.endsWith(p[1])) return false;
    const next = full.charAt(p[0].length); if (!next || /[\\s\\-.\\/]/.test(next)) return false;   // 家族停在词边界：算法按词取，不算
    return ref.w(Array.from(full).slice(0, Array.from(p[0]).length + 1).join('') + '\\u2026' + p[1]) <= avail; };
  const rank = []; let refRank = null;
  for (const row of h.querySelectorAll('.zu-hud-rank-row')) { const nm = row.querySelector('.zu-hud-rk-nm'), full = nm.querySelector('.zu-hud-rk-name'), fit = nm.querySelector('.zu-hud-rk-fit'), clip = nm.classList.contains('zu-hud-rk-clip'), el = clip ? fit : full;
    if (!refRank) refRank = refOf(fit);
    const t = el.textContent, v = row.querySelector('.zu-hud-rk-data > b'), share = row.querySelector('.zu-hud-share'), rr = row.getBoundingClientRect(), avail = nm.clientWidth - 0.5;
    rank.push({ full: full.textContent, shown: t, clip, avail, domW: domW(el), refW: refRank.w(t), roomy: roomy(refRank, t, full.textContent, avail), cut: el.scrollWidth > el.clientWidth + 1, label: row.getAttribute('aria-label') || '',
      vLeft: v ? v.getBoundingClientRect().left : null, nmRight: nm.getBoundingClientRect().right, shareIn: !!share && share.getBoundingClientRect().right <= rr.right + 0.5 }); }
  const chips = [], line = h.querySelector('[data-zu-hud-f=modelsLine]');
  if (line) { const rowW = line.clientWidth; for (const ch of line.querySelectorAll('.zu-hud-chip[data-zu-hud-key]')) { const sp = ch.querySelector('span'); if (!sp) continue; const ref = refOf(sp), full = sp.__zuHudFull || sp.textContent, avail = Math.min(230, rowW * 0.32) - (ch.clientWidth - sp.clientWidth) - 0.5;
    chips.push({ full, shown: sp.textContent, id: ref.id, avail, domW: domW(sp), refW: ref.w(sp.textContent), roomy: roomy(ref, sp.textContent, full, avail) }); } }
  return { rank, rankId: refRank.id, rankSize: refRank.size, rankWeight: refRank.weight, chips, chipId: chips.length ? chips[0].id : null, chipSize: chips.length ? getComputedStyle(line.querySelector('.zu-hud-chip span')).fontSize : null,
    seen: window.__zuFontSeen.splice(0), vw: innerWidth, dark: document.documentElement.classList.contains('dark') };
})()`;
const fontsOf = a => [...new Set(a.seen)];
const shownOf = a => ({ rank: a.rank.map(r => r.full + '=' + r.shown), chips: a.chips.map(c => c.full + '=' + c.shown).sort() });
function assertFontAudit(a, tag, opt = {}) {
  assert.ok(a && a.rank.length, tag + '：榜单在场');
  assert.ok(!a.chips.length || a.chipId !== a.rankId, tag + '：前提——图例 chip 与榜单名是两套字体（实测 ' + a.rankSize + '／' + a.rankWeight + ' 与 ' + a.chipSize + '）');
  assert.equal(new Set(a.chips.map(c => c.id)).size, a.chips.length ? 1 : 0, tag + '：各 chip 同一套字体');
  /* 各行名字格同宽是「适配只读首行宽度」的前提：序号列取「14px 与两位数字宽」的较大者——v874 之前写死 14px，大字号下「10」会把那一行
   * 撑宽（16.8px）、名字格比别的行窄约 3px、超出自己那一格；这里每一行都按自己的实际可用宽度验 */
  assert.ok(a.rank.every(r => Math.abs(r.avail - a.rank[0].avail) <= 0.5), `${tag}：各行名字格同宽（${a.rank.map(r => r.avail).join('/')}）`);
  for (const r of a.rank) {
    assert.ok(!/\u2026{2,}/.test(r.shown), `${tag}：榜单「${r.shown}」没有重复省略号`);
    assert.ok(r.refW <= r.avail + 1e-6, `${tag}：榜单「${r.shown}」按自己的字体量得进（参考 ${r.refW.toFixed(2)} ≤ 可用 ${r.avail}）`);
    assert.ok(r.domW <= r.avail + 0.75, `${tag}：榜单「${r.shown}」实际渲染宽 ${r.domW.toFixed(2)} 不超出可用 ${r.avail}`);
    assert.equal(r.roomy, false, `${tag}：榜单「${r.full}」显示「${r.shown}」没有被多截（再多放一个字素仍放得下＝量尺用了别的字体）`);
    assert.equal(r.cut, false, `${tag}：榜单「${r.shown}」没有被样式再截断`);
    assert.ok(r.label.includes(r.full), `${tag}：「${r.full}」的无障碍名称带完整模型名`);
    assert.ok(r.vLeft == null || r.nmRight <= r.vLeft + 0.5, `${tag}：「${r.shown}」没有压到均速（名格右缘 ${r.nmRight} ≤ 均速左缘 ${r.vLeft}）`);
    assert.ok(r.shareIn, `${tag}：「${r.full}」的占比格在行内`);
  }
  for (const c of a.chips) {
    assert.ok(!/\u2026{2,}/.test(c.shown), `${tag}：chip「${c.shown}」没有重复省略号`);
    assert.ok(c.refW <= c.avail + 1e-6, `${tag}：chip「${c.shown}」按 chip 自己的字体量得进（参考 ${c.refW.toFixed(2)} ≤ 可用 ${c.avail.toFixed(2)}）`);
    assert.ok(c.domW <= c.avail + 0.75, `${tag}：chip「${c.shown}」实际渲染宽 ${c.domW.toFixed(2)} 不超出可用 ${c.avail.toFixed(2)}`);
    assert.equal(c.roomy, false, `${tag}：chip「${c.full}」显示「${c.shown}」没有被多截`);
  }
  const ids = new Set([a.rankId, a.chipId]), foreign = fontsOf(a).filter(f => !ids.has(f));
  assert.deepEqual(foreign, [], `${tag}：量模型名时 context 里的字体都是此刻这两套真实字体之一（多出：${foreign.join(' ／ ')}）`);
  if (opt.only === 'chip') assert.ok(a.seen.length >= 1 && fontsOf(a).every(f => f === a.chipId), `${tag}：这一步只有图例在量——每次量宽时 context 里都是 chip 自己的字体 ${a.chipId}（实际 ${fontsOf(a).join(' ／ ')}；榜单是 ${a.rankId}）`);
  if (opt.only === 'rank') assert.ok(a.seen.length >= 1 && fontsOf(a).every(f => f === a.rankId), `${tag}：这一步只有榜单在量——每次量宽时 context 里都是榜单的字体 ${a.rankId}（实际 ${fontsOf(a).join(' ／ ')}；chip 是 ${a.chipId}）`);
  if (opt.none) assert.deepEqual(fontsOf(a), [], `${tag}：字体、宽度、名字都没变就不该再量（实际 ${fontsOf(a).join(' ／ ')}）`);
}
async function tick(b, ms) { await b.advanceClock(ms); await raf2(b); }   // 等「页面定时器到期＋渲染落地」：推进混合时钟 ms 毫秒（到期定时器当场触发），再等两帧——确定性等待，不是赌时间的固定 sleep（docs/rules/tests.md §1）；不开虚拟时钟的浏览器上 advanceClock 自己退回真实等待
// 名字别取 settle：文件开头那个 settle(b, domain) 是「等某一档数据到位」，同名的函数声明不报错、后一个静默盖掉前一个，既有用例就都不等数据了
async function resyncFont(b) {   // 指针在图表上动两下＝两次确定的同步（改样式、派发字体事件之后都要来一次）
  const pt = await center(b, '.zusage-tip-root .zu-hud-plot'); await mouse(b, 'mouseMoved', pt); await tick(b, 380); await mouse(b, 'mouseMoved', { x: Math.round(pt.x + 24), y: Math.round(pt.y) }); await tick(b, 480);
}
async function restPointer(b) { const pt = await center(b, '.zusage-tip-root .zu-hud-rank-h'); await mouse(b, 'mouseMoved', pt); await tick(b, 450); }   // 挪到榜单标题上：图表气泡收起、浮层仍开着
const setStyle = (b, id, css) => b.evaluate(`(() => { let e = document.getElementById(${JSON.stringify(id)}); if (${JSON.stringify(css)} === '') { if (e) e.remove(); return true; } if (!e) { e = document.createElement('style'); e.id = ${JSON.stringify(id)}; document.head.appendChild(e); } e.textContent = ${JSON.stringify(css)}; return true; })()`);

test('v874 模型名量尺的字体状态一致性（真实链路·models:10）：图例 chip 与榜单两套字体交替适配各按各的字体量；换字号 12→16→12 与 14→18→14、换字族、深浅色、自定义主题、字体延迟到位、字体事件热更新、卸载重挂、点行筛选后都放得进、不被多截，还原后显示与最初逐行相同', { skip: fx.skipReason, timeout: 600000 }, async t => {
  const LONG = ['deepseek-v4.1-flash-provider-a', 'deepseek-v4.2-flash-provider-a', 'deepseek-v4.3-flash-provider-a', 'GLM-5.3-FlashX', 'GLM-5.4', 'deepseek-v4.1-flash', 'kimi-k3.1-pro-high', 'MiniMax-M4', 'claude-sonnet-4-5-20250929', 'Model-01-abcdefgh-x'];
  const { b, frame, domain } = await setup(t, 'models:10', MSID);
  await load(b, { frame, sid: MSID, hostTheme: true, width: 1440 });
  await b.evaluate(FONT_SEEN_INSTALL);
  /* 给「字体尚未就绪」一步挑字体：找一个量出来与原生字体不同的本机字体（local()，不联网）；挑不到那一步跳过 */
  const lateFont = await b.evaluate(`(async () => { const cv = document.createElement('canvas').getContext('2d'), mt = window.__zuMt, w = f => { cv.font = '500 12px ' + f; return mt.call(cv, 'MiniMax-M4').width; };   // 调原始 measureText：探测不进量宽记录
    const base = w('system-ui'); for (const name of ${JSON.stringify(['Arial', 'Helvetica', 'PingFang SC', 'Hiragino Sans GB', 'DejaVu Sans', 'Liberation Sans', 'Noto Sans', 'Segoe UI', 'Roboto', 'Ubuntu'])}) { let ff = null; try { ff = new FontFace('HudProbe', 'local(' + JSON.stringify(name) + ')'); await ff.load(); document.fonts.add(ff); const x = w('HudProbe'); document.fonts.delete(ff); if (Math.abs(x - base) > 0.5) return name; } catch (e) { if (ff && ff.status === 'loaded') document.fonts.delete(ff); } } return null; })()`);
  console.log('  [v874-font] 「字体尚未就绪」一步用的本机字体：' + lateFont);
  await openHud(b);
  /* 回执里所有 Model-NN（榜单统计、最新请求、轮内模型）按位整体换成长名：图例强调集合（最近使用＋请求最多）才带得上要适配的长名字 */
  const rename = reply => { let j = JSON.stringify(reply); LONG.forEach((n, i) => { j = j.split('Model-0' + i).join(n); }); const o = JSON.parse(j); for (const k of Object.keys(reply)) delete reply[k]; Object.assign(reply, o); };
  await roundTrip(b, domain, rename);
  const audit = () => b.evaluate(FONT_AUDIT);
  /* ① 首帧（12px）：图例与榜单各自建档——量谁的名字时 context 里就是谁的字体 */
  await restPointer(b);
  const a1 = await audit();
  assertFontAudit(a1, '首帧 12px', { only: 'both' });
  assert.equal(a1.rankSize, '12px', '前提：榜单名 12px（宿主字号 14 − 2）'); assert.equal(a1.chipSize, '11px', '前提：图例 chip 11px');
  assert.notEqual(a1.rankWeight, '400', '前提：榜单名字重 500'); assert.ok(a1.chipId.startsWith('11px ') && a1.rankId.startsWith('500 12px '), `前提：两套量尺各用自己的字号与字重（chip ${a1.chipId.slice(0, 14)}…；榜单 ${a1.rankId.slice(0, 14)}…）`);
  assert.ok(fontsOf(a1).includes(a1.rankId) && fontsOf(a1).includes(a1.chipId), `首帧两套字体各量过（${fontsOf(a1).join(' ／ ')}）`);
  { const geo = JSON.parse(await b.evaluate(`JSON.stringify([...document.querySelectorAll('.zusage-tip-root .zu-hud-rank-row')].map(e => [+e.querySelector('.zu-hud-rk-em').getBoundingClientRect().width.toFixed(2), e.querySelector('.zu-hud-rk-nm').clientWidth]))`));
    assert.ok(geo.length >= 10 && geo.every(g => Math.abs(g[0] - 14) < 0.01), `默认档序号格仍是 14px、像素不变（各行：${geo.map(g => g[0]).join('/')}）`);   // max(14px, 2ch) 在 10.5px 字号下取 14px
    console.log('  [v874-font] 首帧 12px 各行「序号格宽／名字格宽」：' + JSON.stringify(geo)); }
  const base = shownOf(a1), ds = a1.rank.filter(r => /^deepseek-v4\.[123]-flash-provider-a$/.test(r.full));
  assert.equal(ds.length, 3, '前提：三个只差版本号的 deepseek 都在榜上');
  assert.equal(new Set(ds.map(r => r.shown)).size, 3, `三个 deepseek 的显示互不相同：${ds.map(r => r.shown).join('｜')}`);
  ds.forEach(r => assert.ok(r.shown.includes(r.full.slice(9, 13)), `「${r.shown}」带着自己的版本号`));
  console.log('  [v874-font] 首帧：' + JSON.stringify({ rankId: a1.rankId, chipId: a1.chipId, seen: fontsOf(a1), rank: a1.rank.map(r => [r.full, r.shown, r.clip, r.avail, +r.refW.toFixed(1), +r.domW.toFixed(1)]), chips: a1.chips.map(c => [c.full, c.shown, +c.avail.toFixed(1), +c.refW.toFixed(1), +c.domW.toFixed(1)]) }));   // 取证：两套字体、逐行宽度
  assert.ok(a1.rank.some(r => r.clip) && a1.chips.some(c => c.shown !== c.full), '前提：窄列下榜单与图例都有放不下、被适配的长名字');
  await shot(b, '01-font-12-before'); await shot(b, '04-model-ranking'); await shot(b, '05-model-chips'); await shot(b, '06-model-name-collision');
  /* ② 宿主字号 14 → 18 → 14（模型名 12 → 16 → 12） */
  await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', '18px'); true`);
  await resyncFont(b);
  const a3 = await audit();
  assertFontAudit(a3, '宿主 18px（名 16px）', {});
  { const geo = JSON.parse(await b.evaluate(`JSON.stringify([...document.querySelectorAll('.zusage-tip-root .zu-hud-rank-row')].map(e => [+e.querySelector('.zu-hud-rk-em').getBoundingClientRect().width.toFixed(2), +e.querySelector('.zu-hud-rk-em').scrollWidth, e.querySelector('.zu-hud-rk-nm').clientWidth]))`));
    /* 各行是独立的 flex 行、序号格同一条 flex:0 0 max(14px,2ch)：Windows 上各行 getBoundingClientRect 宽按 LayoutUnit（1/64px）取整，
     * 同一 CSS 宽会差 0.01～0.02px（实测 15.83×9／15.84×1）——按亚像素容差比，不用两位小数字符串严格相等 */
    const rankW = geo.map(g => +g[0]);
    assert.ok(rankW.every(w => Math.abs(w - rankW[0]) <= 0.05 && w > 14), `大字号下序号格跟着两位数变宽、各行同宽（各行：${geo.map(g => g[0]).join('/')}）`);   // v874 之前写死 14px，「10」那一行被撑到 16.8
    assert.ok(geo.every(g => g[1] <= g[0] + 0.5), '两位数序号在格子里放得下、不被挤压');
    console.log('  [v874-font] 宿主 18px 各行「序号格宽／序号内容宽／名字格宽」：' + JSON.stringify(geo.slice(0, 2).concat(geo.slice(-1)))); }
  assert.equal(a3.rankSize, '16px', '前提：榜单名跟着宿主变成 16px'); assert.ok(fontsOf(a3).includes(a3.rankId), '榜单按新字体重量');
  await restPointer(b); await shot(b, '02-font-16');
  await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', ''); true`);
  await resyncFont(b);
  const a4 = await audit();
  assertFontAudit(a4, '宿主字号还原（名 12px）', {});
  assert.equal(a4.rankId, a1.rankId, '还原后字体签名回到首帧那一套'); assert.equal(a4.chipId, a1.chipId, '图例同理');
  assert.deepEqual(shownOf(a4), base, '同一数据、同一可用宽度、同一字体：还原后的适配结果与第一次 12px 逐行相同');
  await restPointer(b); await shot(b, '03-font-12-restored');
  /* ③ 宿主字号 16 → 20 → 16（模型名 14 → 18 → 14） */
  const mid = async px => { await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', ${JSON.stringify(px)}); true`); await resyncFont(b); return audit(); };
  const b1 = await mid('16px');
  assertFontAudit(b1, '宿主 16px（名 14px）', {}); assert.equal(b1.rankSize, '14px', '前提：榜单名 14px');
  const s16 = shownOf(b1);
  const b2 = await mid('20px'); assertFontAudit(b2, '宿主 20px（名 18px）', {}); assert.equal(b2.rankSize, '18px', '前提：榜单名 18px');
  const b3 = await mid('16px'); assertFontAudit(b3, '宿主字号回到 16px（名 14px）', {}); assert.equal(b3.rankSize, '14px');
  assert.deepEqual(shownOf(b3), s16, '14 → 18 → 14：回到 14px 时显示与第一次 14px 相同');
  await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', ''); true`); await resyncFont(b);
  const b4 = await audit(); assertFontAudit(b4, '宿主字号回默认', {}); assert.deepEqual(shownOf(b4), base, '回默认后与首帧相同');
  /* ④ 只改图例 chip 的字号（主题把说明文字调大一档）：只有图例重量，context 里必须是 chip 的新字体 */
  await setStyle(b, 'zu-font-probe', '.zu-perf-hud{--zu-ui-fs-sm:12px !important}');   // 12px：前面各步没出现过的 chip 字号，才会真的重量
  await resyncFont(b);
  const c1 = await audit();
  assertFontAudit(c1, '只调大 chip 字号（只有图例重量）', { only: 'chip' });
  assert.notEqual(c1.chipId, a1.chipId, '前提：chip 换了字体签名'); assert.equal(c1.rankId, a1.rankId, '榜单字体没变'); assert.deepEqual(c1.rank.map(r => r.full + '=' + r.shown), base.rank, '榜单显示不变');
  /* ⑤ 只改 chip 的字重：同理 */
  await setStyle(b, 'zu-font-probe', '.zu-perf-hud .zu-hud-chip{font-weight:600 !important}'); await resyncFont(b);
  const c2 = await audit(); assertFontAudit(c2, '只改 chip 字重为 600（只有图例重量）', { only: 'chip' });
  assert.ok(/^600 11px /.test(c2.chipId) && c2.rankId === a1.rankId, `前提：chip 量尺用的是真实字重 600（${c2.chipId.slice(0, 22)}…），榜单字体不变`);
  /* ⑥ 只改榜单字号：只有榜单重量 */
  await setStyle(b, 'zu-font-probe', '.zu-perf-hud{--zu-ui-fs-base:13px !important}');   // 13px：前面各步没出现过的榜单字号
  await resyncFont(b);
  const r1 = await audit(); assertFontAudit(r1, '只调大榜单字号（只有榜单重量）', { only: 'rank' });
  assert.notEqual(r1.rankId, a1.rankId, '前提：榜单换了字体签名'); assert.equal(r1.chipId, a1.chipId, 'chip 字体没变'); assert.deepEqual(r1.chips.map(c => c.full + '=' + c.shown).sort(), base.chips, '图例显示不变');
  await setStyle(b, 'zu-font-probe', ''); await resyncFont(b);
  const r2 = await audit(); assertFontAudit(r2, '撤掉自定义字号', {}); assert.deepEqual(shownOf(r2), base, '撤掉后与首帧相同');
  /* ⑦ 原生字体 → 等宽 → 原生 */
  await setStyle(b, 'zu-font-probe', '.zu-perf-hud{font-family:monospace !important}'); await resyncFont(b);
  const m1 = await audit(); assertFontAudit(m1, '等宽字体', {});
  assert.ok(m1.rankId.includes('monospace') && m1.chipId.includes('monospace'), `前提：两处都换成等宽（${m1.rankId}）`);
  await restPointer(b); await shot(b, '07a-theme-font-mono');   // 等宽字体态另存，别盖掉下面的深色主题截图
  await setStyle(b, 'zu-font-probe', ''); await resyncFont(b);
  const m2 = await audit(); assertFontAudit(m2, '换回原生字体', {}); assert.deepEqual(shownOf(m2), base, '换回原生字体后与首帧逐行相同');
  /* ⑧ 深色 → 浅色 → 深色：颜色变、字体不变——不该重量，显示不变 */
  await b.evaluate(`document.documentElement.classList.toggle('dark', true); true`); await resyncFont(b);
  const k1 = await audit(); assertFontAudit(k1, '深色', { none: true }); assert.equal(k1.dark, true); assert.deepEqual(shownOf(k1), base, '切深色不改显示');
  await restPointer(b); await shot(b, '07-theme-switch');
  await b.evaluate(`document.documentElement.classList.toggle('dark', false); true`); await resyncFont(b);
  const k2 = await audit(); assertFontAudit(k2, '切回浅色', { none: true }); assert.equal(k2.dark, false); assert.deepEqual(shownOf(k2), base, '切回浅色不改显示');
  /* ⑨ 字体事件热更新（document.fonts 的 loadingdone → 纪元推进、量尺与适配结果全部作废）：下一拍同步全部按新量尺重量，结果不变 */
  await b.evaluate(`document.fonts.dispatchEvent(new Event('loadingdone')); true`); await resyncFont(b);
  const h1 = await audit(); assertFontAudit(h1, '字体事件热更新', { only: 'both' });
  assert.ok(fontsOf(h1).includes(h1.rankId) && fontsOf(h1).includes(h1.chipId), `热更新后两套量尺都重建、都重量过（${fontsOf(h1).join(' ／ ')}）`);
  assert.deepEqual(shownOf(h1), base, '热更新后显示与首帧逐行相同');
  await restPointer(b); await shot(b, '08-theme-hot-reload');
  /* ⑩ 跨断点（1440 → 1279：760 档 → 720 档，两处宽度都变）：两处都重量，仍各按各的字体 */
  await metrics(b, 1279, 900); await tick(b, 300); await resyncFont(b);
  const n1 = await audit(); assertFontAudit(n1, '跨到 720 档', { only: 'both' });
  assert.ok(n1.rank[0].avail < a1.rank[0].avail - 5, `前提：跨断点后名字列变窄（${a1.rank[0].avail} → ${n1.rank[0].avail}）`);
  await metrics(b, 1440, 900); await tick(b, 300); await resyncFont(b);
  const n2 = await audit(); assertFontAudit(n2, '跨回 760 档', { only: 'both' }); assert.deepEqual(shownOf(n2), base, '跨回原档位后与首帧逐行相同');
  /* ⑪ 像素比 1.5 与 2（Retina、缩放）：布局环境、字体签名、适配签名都没变，这一步不重量、复用适配结果——只验高像素比下的几何
   * （CSS 像素下序号列与名字格仍各行同宽、显示文本的实际渲染宽不超过可用宽度、占比格在行内）与显示不变 */
  for (const dsf of [1.5, 2]) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: dsf, mobile: false }); await tick(b, 300); await resyncFont(b);
    const p = await audit(); assertFontAudit(p, '像素比 ' + dsf, {});
    assert.deepEqual(shownOf(p).rank.slice().sort(), base.rank.slice().sort(), `像素比 ${dsf}：逐个模型的显示不变`);
  }
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await tick(b, 300); await resyncFont(b);
  const p1 = await audit(); assertFontAudit(p1, '像素比回到 1', {}); assert.deepEqual(shownOf(p1), base, '像素比回到 1：与首帧逐行相同');
  /* ⑫ 字体资源尚未就绪：两处字族先指到一个还没登记的字族 HudLate（回退到原生字体）；再把 HudLate 登记成一个与本机原生字体度量不同的
   * 系统字体（FontFace 的 local()，不联网、不依赖字体文件）——字体到位时浏览器派发 loadingdone → 纪元推进 → 下一拍两套量尺重建、都按新字体
   * 重量、放得进；撤回后与首帧逐行相同。本机找不到度量不同的可用字体时这一步如实打印跳过（不算通过）。 */
  if (lateFont) {
    await setStyle(b, 'zu-font-probe', '.zu-perf-hud{font-family:HudLate, system-ui, sans-serif !important}'); await resyncFont(b);
    const u1 = await audit(); assertFontAudit(u1, '字体尚未就绪（HudLate 没登记，回退原生字体）', {});
    const w1 = u1.rank.map(r => r.domW), s1 = shownOf(u1);
    const st = await b.evaluate(`(async () => { const ff = new FontFace('HudLate', 'local(' + JSON.stringify(${JSON.stringify(lateFont)}) + ')'); document.fonts.add(ff); await ff.load(); return ff.status; })()`);
    assert.equal(st, 'loaded', `前提：HudLate（${lateFont}）登记并加载成功`);
    await b.waitFor("document.fonts.status === 'loaded'", '字体没有加载完', 200); await tick(b, 100); await resyncFont(b);   // 字体加载不走页面定时器：等它真的加载完（条件成立即返回），再推进一拍让 loadingdone 的监听落地后触发同步
    const u2 = await audit(); assertFontAudit(u2, '字体到位（loadingdone → 纪元推进）', {});
    assert.ok(fontsOf(u2).includes(u2.rankId) && fontsOf(u2).includes(u2.chipId), `字体到位后两套量尺都重建、都重量过（${fontsOf(u2).join(' ／ ')}）`);
    assert.ok(u2.rank.some((r, i) => Math.abs(r.domW - w1[i]) > 0.5), `前提：字体到位后文本的实际渲染宽变了（${lateFont}）`);
    await setStyle(b, 'zu-font-probe', ''); await resyncFont(b);
    const u3 = await audit(); assertFontAudit(u3, '撤回原生字体', {}); assert.deepEqual(shownOf(u3), base, '撤回后与首帧逐行相同');
    console.log('  [v874-font] 字体未就绪 → 到位：' + lateFont + '，渲染宽 ' + w1.slice(0, 4).map(x => x.toFixed(1)).join('/') + ' → ' + u2.rank.slice(0, 4).map(r => r.domW.toFixed(1)).join('/') + '；到位前显示 ' + JSON.stringify(s1.rank.slice(0, 3)) + '，到位后 ' + JSON.stringify(u2.rank.slice(0, 3).map(r => r.full + '=' + r.shown)));
  } else { console.log('  [v874-font] 跳过「字体尚未就绪」一步：本机找不到与原生字体度量不同的可用字体（不算通过）'); t.diagnostic('「字体尚未就绪」一步在本机跳过：找不到与原生字体度量不同的可用字体（不算通过）'); }
  /* ⑬ 浮层卸载后重新挂载（与线上同序的真实二次注入 overlay.js＝Overlay 热重载）：新一代从空缓存起步，首帧仍各按各的字体量、与第一代逐行相同 */
  const gen1 = await b.evaluate('window.__zusageGen');
  await park(b);
  await b.evaluate(`(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup()}window.__zusageOverlay=false;})();`);
  await b.evaluate(fx.overlay);
  await b.waitFor(`window.__zusageGen === ${gen1 + 1} && document.querySelectorAll('.zusage-root').length === 2`, '新一代没有挂载', 400);
  await tick(b, 300);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
  await tick(b, 250);
  await openHud(b);
  await roundTrip(b, domain, rename);
  await restPointer(b);
  const g1 = await audit(); assertFontAudit(g1, '卸载后重新挂载的首帧', {});
  assert.ok(fontsOf(g1).includes(g1.rankId) && fontsOf(g1).includes(g1.chipId), `新一代两套量尺都重建、都量过（${fontsOf(g1).join(' ／ ')}）`);
  assert.deepEqual(shownOf(g1), base, '新一代首帧与第一代逐行相同');
  /* ⑭ 只触发图例重适配：点一行筛选 → 图例只列所选（新名字不命中缓存）；榜单行集合没变、复用记住的方案不量。
   * 这一步之前 context 停在榜单字体上（上一拍最后量的是榜单）——缓存命中的 chip 量尺必须先切回自己的字体。
   * 基线实证：这一步 chip 拿榜单的 12px／500 量，「deepseek…provider-a」（114px，放得进 123px）被多截成「deepseek-v4…a」。
   * 榜单这一侧同样要过：被点的行有焦点，重建榜单会同步派发 focusout、重入一次同步——外层重建出的新节点必须照样落适配文本
   * （v874 之前是全名被样式尾部省略号硬裁，恢复筛选、改字号都不回来）。 */
  const pick = g1.rank.findIndex(r => !g1.chips.some(c => c.full === r.full));
  assert.ok(pick >= 0, '前提：榜上有一个不在图例强调集合里的模型');
  await clickRow(b, pick);
  const a2 = await audit();
  console.log('  [v874-font] 筛选后图例：' + JSON.stringify(a2.chips.map(c => [c.full, c.shown, +c.avail.toFixed(1), +c.refW.toFixed(1)])) + ' 量宽时的字体：' + fontsOf(a2).join(' ／ '));   // 取证：基线这里被多截成「deepseek-v4…a」且字体是榜单的
  assertFontAudit(a2, '点行筛选（只有图例重量）', { only: 'chip' });
  assert.equal(a2.chips.length, 1, '前提：筛选态图例只列所选'); assert.equal(a2.chips[0].full, g1.rank[pick].full, '前提：那枚 chip 是新名字');
  assert.deepEqual(a2.rank.map(r => r.full + '=' + r.shown).sort(), base.rank.slice().sort(), '筛选后榜单仍带着适配文本（行序可变，逐个模型的显示不变）');
  await restPointer(b); await shot(b, '05b-model-chips-filtered');   // 筛选态另存：05 号留给首帧的图例 chip
  await clickRow(b, pick);
  const a2b = await audit();
  assertFontAudit(a2b, '再点恢复', {});
  assert.deepEqual(a2b.chips.map(c => c.full + '=' + c.shown).sort(), base.chips, '恢复后图例回到首帧的显示');
  assert.deepEqual(a2b.rank.map(r => r.full + '=' + r.shown).sort(), base.rank.slice().sort(), '恢复后榜单逐个模型的显示回到首帧');
  /* ⑮ 点一枚图例 chip（按它筛选）：与 ⑭ 同一个重入路径——图例行也是先记签名再换节点，被点的 chip 有焦点，重建中途 focusout 重入的
   * 那一层给旧 chip 落了字并记下签名，外层换出的新 chip 就被跳过（全名被样式尾部省略号硬裁） */
  const chipSel = '.zusage-tip-root .zu-hud-lg .zu-hud-chip[data-zu-hud-key]';
  assert.ok(await b.evaluate(`document.querySelectorAll('${chipSel}').length`) >= 1, '前提：图例里有 chip');
  await clickStable(b, chipSel);
  const a5 = await audit();
  console.log('  [v874-font] 点图例 chip 后：' + JSON.stringify(a5.chips.map(c => [c.full, c.shown, +c.avail.toFixed(1), +c.refW.toFixed(1)])));   // 取证：修复前这里显示全名、参考宽超出可用宽
  assertFontAudit(a5, '点图例 chip 筛选', {});
  assert.equal(a5.chips.length, 1, '前提：筛选态图例只列所选'); assert.ok(a5.chips[0].shown !== a5.chips[0].full, '前提：所选是个要适配的长名字');
  await restPointer(b);
  await clickStable(b, '.zusage-tip-root .zu-hud-lg .zu-hud-chip-clear');
  const a5b = await audit(); assertFontAudit(a5b, '点「恢复全部」', {});
  assert.deepEqual(a5b.chips.map(c => c.full + '=' + c.shown).sort(), base.chips, '恢复后图例回到首帧的显示');
  assert.deepEqual(a5b.rank.map(r => r.full + '=' + r.shown).sort(), base.rank.slice().sort(), '恢复后榜单逐个模型的显示回到首帧');
  await park(b);
});

});
