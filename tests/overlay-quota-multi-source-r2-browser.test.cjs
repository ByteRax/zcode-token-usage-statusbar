const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { skipReason, delay } = require('./helpers/quota-model-usage-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, ((os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2)));
const pool = createBrowserPool({ virtualClock: true });
const startBrowser = (t, opts) => pool.acquire(t, opts);
test.after(() => pool.closeAll());

/* RaxBox Quota Monitor 1.1 R2——隔离浏览器夹具（系统 headless Chrome + CDP，范式同 overlay-quota-multi-source-browser）。
 * 页面＝tests/fixtures/quota-multi-source-r2/r2.html：真实 overlay.js + 复刻 ZCode 4.2.1 的 composer 结构（原生状态行、
 * 输入卡、工具行）。这里量 VM 假 DOM 量不了的东西：四种挂载（pill / row / full / toolbar）× 各档容器宽度的真实几何——
 * 直显顺序、+N 计数、各级可达、遮挡、换行（与关闭额度的同布局基线对照）、溢出像素、临界点往返、稳定快照零测量零替换。
 *
 * 观察值写成 trace.json（frames + actions），由工作包的 verify-r2.cjs 消费：设 ZU_QM11_R2=<包目录> 时用包内脚本校验，
 * 设 ZU_QM11_R2_TRACE=<路径> 时落盘。未设包目录时用文件内逐条等价的镜像断言（同一份断言两处同步维护）。
 * 探针（测量计数、结构替换计数）只在测试代码里，不进生产产物。隔离浏览器不替代真机验收。 */

const fixtureUrl = pathToFileURL(path.join(__dirname, 'fixtures', 'quota-multi-source-r2', 'r2.html')).href;
/* v830/v831 基线（排序卡「套餐额度」开关独立于「显示位置」，状态条格只显数值）：本文件的几何家族改在
 * 「排序卡开关开＋固定表选满 16 个＋provider 不映射」的夹具上跑——面上只有状态条格（面序＝固定表序），
 * 工具栏 chip（单当前，并存面）与浮窗不进画面，它们的表面由 overlay-quota-multi-source-browser 与
 * 单源 chip 套件覆盖。固定来源的动作/清单/别名契约原样；「当前排最前」的排序契约在 VM 与 multi-browser 套件。 */
const R2_REBASE = 'v830/v831 re-baselined: geometry family runs on the ordering-card baseline (see header)';
const PKG = process.env.ZU_QM11_R2 ? path.resolve(process.env.ZU_QM11_R2) : '';
const pkgVerify = PKG ? require(path.join(PKG, 'verify-r2.cjs')) : null;
const IDS = pkgVerify ? pkgVerify.ids
  : ['vendor:alpha', 'vendor:atlas'].concat(Array.from({ length: 15 }, (_, i) => 'other:' + i));
const SEL = IDS.slice(0, 16);   // v831 基线：固定表上限 16——几何家族在「无当前映射＋选满 16」的面上跑（面序＝固定表序）
const WIDTHS = [1100, 800, 641, 640, 639, 480, 360];   // 由宽到窄：收缩无迟滞，读数只取决于宽度
const LAYOUTS = ['pill', 'row', 'full', 'toolbar'];
const OUT_DIR = process.env.ZU_QM11_R2_TRACE ? path.dirname(process.env.ZU_QM11_R2_TRACE) : path.join(os.tmpdir(), 'qm11-r2-trace');

const NOW = 1790000000000;
const win = pcts => Object.fromEntries(Object.entries(pcts).map(([k, percent]) => [k, { percent, resetsAt: NOW + 3600e3 }]));
const plan = (label, fiveHour, extra) => Object.assign({ status: 'ok', label, fetchedAt: NOW, stale: false, error: '', level: 'max',
  plan: { productName: label }, windows: win({ fiveHour }), models: [] }, extra || {});
/* 合成来源：前两项同族同名（GLM）且实例前缀相同（a…）；其余带不同数值形态（窗口 / 真实零余额 / 长金额 / Key 剩余） */
const SOURCES = {};
IDS.forEach((id, i) => {
  if (i < 2) SOURCES[id] = plan('GLM', 32 + i * 44);
  else if (i === 2) SOURCES[id] = { status: 'ok', label: 'Zero', fetchedAt: NOW, balance: { amount: 0, currency: 'USD' } };
  else if (i === 3) SOURCES[id] = { status: 'ok', label: 'Long', fetchedAt: NOW, balance: { amount: 1234567.89, currency: 'CNY' } };
  else if (i === 4) SOURCES[id] = { status: 'ok', label: 'Key', fetchedAt: NOW, quotaSummary: { remaining: 8, used: 1, limit: 9, currency: 'USD' } };
  else SOURCES[id] = plan('Other', 5 + i);
});
/* 改全部来源的五时百分比（其余字段不动）：验证重新挂上的 chip 真的在跟新数据 */
const withPct = (sources, pct) => Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.windows ? Object.assign({}, s, { windows: Object.fromEntries(Object.entries(s.windows).map(([k, w]) => [k, Object.assign({}, w, { percent: pct })])) }) : s]));
const frameOf = (sources = SOURCES, { provider = 'none', byProvider = {} } = {}) => ({
  remote_evidence: false, today: {}, not_local: [], provider_fallback: provider,
  recent: [{ sid: 'sid_a', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: provider, model: 'GLM-test' } }],
  quota: { active: IDS[0], byProvider, sources } });
/* 来源模式不存储：显示位置＝状态栏（排序卡「套餐额度」开关开）＋非空供应商列表＝当前＋固定，其余跟随当前 */
const BASE_PREFS = { 'zusage3.lang': 'zh', 'zusage3.tipHoverMs': '0',
  'zusage3.quotaPinnedSources': JSON.stringify(SEL), 'zusage3.quotaLabelStyle': 'auto', 'zusage3.quotaMaxVisible': 'auto',
  'zusage3.quotaBarOn': '1' };   // 格在状态条（排序卡开关）、工具栏无 chip：v829 同款几何基线；要工具栏面的用例自己显式开 inline
const LAYOUT_PREFS = {
  pill: { 'zusage3.theme': 'pill', 'zusage3.csLayout': 'standalone' },
  row: { 'zusage3.theme': 'pill', 'zusage3.csLayout': 'auto' },
  full: { 'zusage3.theme': 'pill', 'zusage3.csLayout': 'auto', 'zusage3.csPillMode': 'full' },
  toolbar: { 'zusage3.theme': 'pill', 'zusage3.csLayout': 'native' },
};

/* ---------- 页面侧探针（只在测试代码里）---------- */
const ARM_PROBES = `(() => {
  if (window.__r2Armed) return 'armed';
  window.__r2Armed = true; window.__r2ProbeReads = 0; window.__r2ProbeWrites = 0; window.__r2Mut = 0;
  const gr = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () { if (this.classList && this.classList.contains('zu-qmeasure')) window.__r2ProbeReads++; return gr.apply(this, arguments); };
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(Element.prototype, 'innerHTML', { get: d.get, set: function (v) { if (this.classList && this.classList.contains('zu-qmeasure')) window.__r2ProbeWrites++; return d.set.call(this, v); }, configurable: true });
  new MutationObserver(function (list) { for (let i = 0; i < list.length; i++) if (list[i].type === 'childList') window.__r2Mut++; })
    .observe(document.getElementById('stage'), { childList: true, subtree: true, characterData: false, attributes: false });
  return 'armed';
})()`;
/* 值类表达式一律经 JSON 往返：页面侧的类对象 / DOM 引用不会被 CDP 按值序列化（会报 Object reference chain is too long） */
async function ev(b, expr) {
  const s = await b.evaluate(`(() => { let v; try { v = (${expr}); } catch (e) { return JSON.stringify({ __err: String((e && e.message) || e) }); }
    try { return JSON.stringify(v === undefined ? null : v); } catch (e) { return JSON.stringify({ __unserializable: Object.prototype.toString.call(v) }); } })()`);
  return JSON.parse(s);
}
const SURF = `(document.querySelector('.it.zu-qbar[data-zu-key="quota"]') || document.querySelector('.zu-quota.zu-quota-multi'))`;   // 带括号：后接 .querySelector 链时不能被 || 的优先级截断
const READ = `(() => {
  const rnd = n => Math.round(n * 10) / 10;
  const stage = document.getElementById('stage');
  const sr = stage.getBoundingClientRect(), scs = getComputedStyle(stage);
  const allowed = { left: sr.left + parseFloat(scs.paddingLeft), right: sr.right - parseFloat(scs.paddingRight) };
  const surf = ${SURF};
  const items = surf ? [...surf.querySelectorAll('.zu-qitem')] : [];
  const more = surf ? surf.querySelector('.zu-qmore') : null;
  const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return r.width > 0.5 && r.height > 0.5 ? r : null; };
  const visible = items.filter(el => box(el)).map(el => el.getAttribute('data-zusage-src'));
  const hidden = more && box(more) ? Number(more.textContent.slice(1)) : 0;
  const surfR = surf ? box(surf) : null;
  let overlap = false; const covered = [];
  for (const el of items) { const r = box(el); if (!r) continue; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(hit === el || el.contains(hit))) { overlap = true; covered.push(el.getAttribute('data-zusage-src')); } }
  const inter = (a, b) => a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const ctl = [...document.querySelectorAll('[data-status-capsule], [data-testid="chat-context-usage-trigger"], [data-testid="chat-model-select-trigger"], [data-testid="chat-send-button"], [data-composer-leading-content]')];
  if (surfR) for (const c of ctl) if (inter(surfR, c.getBoundingClientRect())) { overlap = true; covered.push(c.getAttribute('data-status-capsule') || c.getAttribute('data-testid')); }
  /* Q30：原生胶囊与原生控件的中心点命中自己（额度开 / 关都测，开额度后不得被盖、不得点不到） */
  const ctlHit = ctl.filter(c => box(c)).map(c => { const r = c.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!(h && (h === c || c.contains(h))); });
  let overflowPx = 0;
  for (const el of (surf ? [surf, ...surf.querySelectorAll('.zu-qitem, .zu-qmore')] : [])) { const r = box(el); if (!r) continue; overflowPx = Math.max(overflowPx, r.right - allowed.right, allowed.left - r.left); }
  const row = document.getElementById('hostRow');
  const rowKids = row ? [...row.children].filter(el => box(el)) : [];
  const lines = row ? new Set(rowKids.map(el => Math.round(el.getBoundingClientRect().top))).size : 0;
  const bar = document.querySelector('.zusage-root');
  const send = document.querySelector('[data-testid="chat-send-button"]').getBoundingClientRect();
  const ctx = document.querySelector('[data-testid="chat-context-usage-trigger"]').getBoundingClientRect();
  const lead = document.querySelector('[data-composer-leading-content]').getBoundingClientRect();
  const tb = [...document.querySelectorAll('.zc-toolbar .zc-btn')].map(box).filter(Boolean);
  const dbg = window.__zusageQuotaFns && window.__zusageQuotaFns.quotaBarDebug ? window.__zusageQuotaFns.quotaBarDebug() : null;
  const gdbg = window.__zusageQuotaFns && window.__zusageQuotaFns.quotaGrpDebug ? window.__zusageQuotaFns.quotaGrpDebug() : null;
  const style = items.some(el => box(el) && el.querySelector('.zu-qname')) ? 'name' : items.some(el => box(el)) ? 'icon' : 'none';
  return { visible, hidden, cellFolded: !surfR, overlap, covered, overflowPx: rnd(Math.max(0, overflowPx)), lines, style,
    rowH: row ? rnd(row.getBoundingClientRect().height) : 0, rowW: row ? row.clientWidth : 0, rowGap: row ? getComputedStyle(row).columnGap : '', rowWrap: row ? getComputedStyle(row).flexWrap : '',
    barH: bar ? rnd(bar.getBoundingClientRect().height) : null, barW: bar ? rnd(bar.getBoundingClientRect().width) : null,
    surf: surfR ? [rnd(surfR.left), rnd(surfR.right), rnd(surfR.width)] : null, send: [rnd(send.left), rnd(send.top), rnd(send.width), rnd(send.height)],
    ctx: [rnd(ctx.left), rnd(ctx.right)], lead: [rnd(lead.left), rnd(lead.right)], tbLines: new Set(tb.map(r => Math.round(r.top))).size, tbMaxRight: rnd(Math.max(...tb.map(r => r.right))),
    moreVisible: !!document.querySelector('.zu-more[data-zu-visible="1"]'),
    level: dbg ? dbg.level : (gdbg ? gdbg.level : null), mount: dbg ? dbg.mount : null, avail: dbg ? dbg.avail : (gdbg ? gdbg.avail : null),
    measureCalls: dbg ? dbg.measureCalls : null, writes: dbg ? dbg.writes : null, geoSig: dbg ? dbg.geoSig : null,
    ctlHit,
    probeReads: window.__r2ProbeReads || 0, probeWrites: window.__r2ProbeWrites || 0, mut: window.__r2Mut || 0,
    caps: [...document.querySelectorAll('[data-status-capsule]')].map(c => Math.round(c.getBoundingClientRect().width * 10) / 10),
    refresh: (window.__zusagePluginRequests || []).filter(r => r.action === 'quota-refresh').length, errors: window.__r2ConsoleErr || 0 };
})()`;
const sigOf = r => r.cellFolded ? 'folded' : r.visible.length + ':' + r.style + (r.hidden ? '+' + r.hidden : '');
const ACTIVE = `(() => { const ae = document.activeElement; return { tag: ae ? ae.tagName : null, cls: ae && typeof ae.className === 'string' ? ae.className : '', isMore: !!(ae && ae.matches('.zu-more')), isPlusN: !!(ae && ae.matches('.zu-qmore')), inQuota: !!(ae && (ae.matches('.zu-qmore, .zu-qitem, .it.zu-qbar, .zu-quota-multi, .zu-more') || (ae.closest && ae.closest('.it.zu-qbar, .zu-quota-multi')))), body: ae === document.body }; })()`;
/* 焦点跟随折叠的逐档探针：把焦点放在「下一个被折的东西」上——最后一个直显来源（没有直显来源时是 +N，再没有就是格本身） */
/* 返回 "none"＝这一步之前额度格整格是折起的（没有可聚焦的东西）；true＝焦点已放上；false＝有面却没聚焦上 */
const FOCUS_NEXT = `(() => { const s = ${SURF}; if (!s || !s.getBoundingClientRect().width) return 'none'; const its = s.querySelectorAll('.zu-qitem'); const el = its.length ? its[its.length - 1] : (s.querySelector('.zu-qmore') || s); if (!el.focus) return false; el.focus(); return document.activeElement === el; })()`;

async function open(b, layout, { width = 1100, prefs = {}, theme = 'dark', quotaOn = true } = {}) {
  const token = Math.random().toString(36).slice(2);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false });
  const all = Object.assign({}, BASE_PREFS, LAYOUT_PREFS[layout], prefs);
  await b.setInitPrefs(all, fixtureUrl);   // 在文档脚本执行前写入偏好（省掉空白页导航）
  await b.call('Page.navigate', { url: fixtureUrl + '?fixture=1&theme=' + theme + '&case=' + token });
  await b.waitFor('document.readyState === "complete" && document.title === "r2-ready"', 'r2 fixture page not ready', 600);
  await ev(b, ARM_PROBES);
  await setWidth(b, width);
  await b.evaluate(`(() => { document.querySelector('[data-testid="v4-model-config"]').setAttribute('data-provider', 'none'); return 1; })()`);
  const state = await ev(b, 'window.__zusagePluginState || {}');
  await ev(b, `window.__zusagePluginUpdate(Object.assign({}, ${JSON.stringify(state)}, { quotaEnabled: ${quotaOn ? 'true' : 'false'}, quotaPinnedArray: true }))`);
  await push(b);
  await settle(b);
}
const setWidth = (b, w) => b.evaluate(`(() => { document.getElementById('stage').style.width = '${w}px'; return 1; })()`);
const push = (b, frame = frameOf()) => b.evaluate(`(() => { window.__zusageUpdate(${JSON.stringify(frame)}); return 1; })()`);
const raf2 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const raf4 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))))');
async function settle(b, ms = 750) { await raf4(b); await b.advanceClock(ms); await raf2(b); await b.advanceClock(120); await raf2(b); }   // 先让 ResizeObserver/rAF（含工具行余量探测）完成折叠，再快进 250ms 限频窗 + 600ms 对账拍
const read = b => ev(b, READ);
const center = (b, jsEl) => ev(b, `(() => { const el = ${jsEl}; if (!el) return null; const r = el.getBoundingClientRect(); return r.width < 1 ? null : [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
async function mouseClick(b, p) {
  assert.ok(p, 'click target has a visible hit box');
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1], buttons: 0, pointerType: 'mouse' });
  await delay(15);
  await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: p[0], y: p[1], button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p[0], y: p[1], button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await delay(20);
  await raf2(b);
}
const refreshReqs = b => ev(b, `(window.__zusagePluginRequests || []).filter(r => r.action === 'quota-refresh').map(r => ({ sourceId: r.sourceId, exact: r.exact === true }))`);
const clearReqs = b => b.evaluate(`(() => { (window.__zusagePluginRequests || []).forEach(r => { if (r.action === 'quota-refresh') r.action = 'quota-refresh:consumed'; }); return 1; })()`);
const TIP_OPEN = `getComputedStyle(document.querySelector('.zusage-quota-tip')).display === 'block' && !!document.querySelector('.zusage-quota-tip .zu-qt-group')`;
const TIP_ANY = `getComputedStyle(document.querySelector('.zusage-quota-tip')).display === 'block'`;
async function closeTip(b) {   // 收面板：先移开指针、移走焦点；还开着就真点一下页面空白处（清单面板是可交互浮层：外点即关）
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, buttons: 0, pointerType: 'mouse' });
  await b.evaluate(`(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return 1; })()`);
  await b.advanceClock(60); await raf2(b);
  if (await ev(b, TIP_ANY)) await mouseClick(b, [5, 5]);
  await b.advanceClock(60); await raf2(b);
  assert.equal(await ev(b, TIP_ANY), false, 'the quota panel is closed again (an open panel would cover the native row / controls at the next width)');
}
/* 打开完整清单并读逻辑顺序：有 +N 点 +N；没有 +N（全部直显）点面上空白；整格被折进 ··· 则经 ··· 菜单的额度项 */
async function openList(b) {
  const r0 = await read(b);
  const via = r0.cellFolded ? 'more-menu' : r0.hidden ? 'plus-n' : 'cell';
  if (via === 'more-menu') {
    const pm = await center(b, `document.querySelector('.zu-more[data-zu-visible="1"]')`);
    if (!pm) return { order: [], rows: [], via };
    await mouseClick(b, pm);
    await b.waitFor(`!!document.querySelector('.zu-more-option[data-zu-key="quota"]')`, 'quota entry missing from the ··· menu', 100);
    const pq = await center(b, `document.querySelector('.zu-more-option[data-zu-key="quota"]')`);
    await mouseClick(b, pq);
  } else if (via === 'plus-n') {
    await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
  } else {
    const edge = await ev(b, `(() => { const s = ${SURF}; const r = s.getBoundingClientRect(); const kids = [...s.querySelectorAll('.zu-qitem')]; const last = kids[kids.length - 1].getBoundingClientRect(); return [Math.round((last.right + r.right) / 2), Math.round(r.top + r.height / 2)]; })()`);
    await mouseClick(b, edge);
  }
  await b.waitFor(TIP_OPEN, 'source list did not open via ' + via + ' sig=' + sigOf(r0), 160);
  const rows = await ev(b, `[...document.querySelectorAll('.zusage-quota-tip .zu-qt-gitem')].map(r => ({ id: r.querySelector('[data-zusage-detail]').getAttribute('data-zusage-detail'), hiddenMark: r.hasAttribute('data-zusage-first-hidden'), refreshDisabled: r.querySelector('[data-zusage-refresh]').disabled, name: r.querySelector('.zu-qt-gname').textContent, val: r.querySelector('.zu-qt-gval').textContent }))`);
  await closeTip(b);
  return { order: rows.map(x => x.id), rows, via };
}

/* ---------- 镜像断言：与工作包 verify-r2.cjs 的 verify() 逐条等价（未设包目录时用）---------- */
function mirrorVerify(t) {
  const keys = new Set(), names = new Map();
  for (const f of t.frames) {
    const key = f.layout + '/' + f.width;
    assert.ok(!keys.has(key), key); keys.add(key);
    assert.deepEqual(f.order, SEL);
    assert.deepEqual(f.visible, SEL.slice(0, f.visible.length));
    assert.equal(f.hidden, SEL.length - f.visible.length);
    assert.equal(f.reachable.length, SEL.length);
    assert.deepEqual([...f.reachable].sort(), [...SEL].sort());
    assert.equal(f.overlap, false); assert.equal(f.extraWrap, false); assert.equal(f.focusLost, false); assert.equal(f.oscillation, false);
    assert.ok(Number.isFinite(f.overflowPx) && f.overflowPx >= 0 && f.overflowPx <= 1);
    assert.ok(Number.isInteger(f.extraRequests) && f.extraRequests === 0);
    assert.ok(Number.isInteger(f.idleMeasures) && f.idleMeasures === 0);
    assert.ok(Number.isInteger(f.structureReplacements) && f.structureReplacements === 0);
    assert.equal(f.badges.length, SEL.length);
    for (const [i, bg] of f.badges.entries()) {
      assert.ok(typeof bg === 'string' && bg.trim());
      if (names.has(SEL[i])) assert.equal(bg, names.get(SEL[i]));
      names.set(SEL[i], bg);
    }
    assert.equal(new Set(f.badges.map(x => x.trim().toLowerCase())).size, SEL.length);
  }
  for (const l of ['pill', 'row', 'full', 'toolbar']) for (const w of [360, 639, 640, 641, 1100]) assert.ok(keys.has(l + '/' + w), l + '/' + w);
  for (const k of ['disabled', 'restart', 'removed', 'staleAccount', 'busy']) assert.deepEqual(t.actions[k], []);
  for (const k of ['mouse', 'keyboard', 'list']) assert.deepEqual(t.actions[k], [{ sourceId: IDS[1], exact: true }]);
  assert.deepEqual(t.actions.float, [], 'float: with no current mapping the single card disables its head refresh and sends nothing');
}
const slimOf = trace => ({ frames: trace.frames.map(f => ({ layout: f.layout, width: f.width, order: f.order, visible: f.visible, hidden: f.hidden, reachable: f.reachable,
  overlap: f.overlap, extraWrap: f.extraWrap, focusLost: f.focusLost, oscillation: f.oscillation, overflowPx: f.overflowPx, extraRequests: f.extraRequests,
  idleMeasures: f.idleMeasures, structureReplacements: f.structureReplacements, badges: f.badges })),
  actions: { disabled: trace.actions.disabled, restart: trace.actions.restart, removed: trace.actions.removed, staleAccount: trace.actions.staleAccount, busy: trace.actions.busy,
    mouse: trace.actions.mouse, keyboard: trace.actions.keyboard, list: trace.actions.list, float: trace.actions.float } });

const trace = { frames: [], actions: {}, notes: {}, widths: WIDTHS, ids: IDS };
const saveTrace = () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'trace.full.json'), JSON.stringify(trace, null, 1));
};

test.describe('R2 browser suite', { concurrency: CONCURRENCY }, () => {

/* ---------- 几何矩阵：layout × width ---------- */
for (const layout of LAYOUTS) {
  test(`R2 browser ${layout}: real geometry across widths — order, +N, reachability, no overlap, no extra wrap, no overflow, stable snapshots`, { skip: skipReason }, async (t) => {
    const b = await startBrowser(t);
    /* 基线：同一布局、关闭额度（从加载起就关），由宽到窄各档记行数 / 工具行行数 */
    const baseline = {}, baseTb = {};
    /* 宿主工具栏各按钮的宽（夹具的 .zc-btn；真机上由 tools/r2-electron.cjs 重新指向到宿主自己的按钮） */
    const TBB = `(() => [...document.querySelectorAll('.zc-toolbar .zc-btn')].map(el => Math.round(el.getBoundingClientRect().width * 10) / 10))()`;
    await open(b, layout, { width: WIDTHS[0], quotaOn: false });
    for (const width of WIDTHS) { await setWidth(b, width); await push(b); await settle(b, 450); baseline[width] = await read(b); baseTb[width] = await ev(b, TBB); }
    /* 额度开：由宽到窄（收缩无迟滞，读数只取决于宽度） */
    await open(b, layout, { width: WIDTHS[0] });
    /* 开额度后的稳定态（最宽处）：宿主胶囊不得被额度组挤小——与额度关的同宽度基线逐个比（±1px）。
       按被压扁的胶囊量预算的实现是双稳态的：初挂时多显示一项、把 goal/todo 挤小（256→222、98→54），之后经不同路径又会落到
       另一个稳态，所以必须在打开后立刻比，后面每档再比一次 */
    const opened0 = await read(b);
    assert.ok(opened0.caps.length === baseline[WIDTHS[0]].caps.length && opened0.caps.every((w, i) => Math.abs(w - baseline[WIDTHS[0]].caps[i]) <= 1),
      layout + ': right after quota is switched on at ' + WIDTHS[0] + 'px the host capsules keep their natural width: ' + JSON.stringify([opened0.caps, baseline[WIDTHS[0]].caps, opened0.level]));
    const openedWide = await openList(b);
    assert.deepEqual(openedWide.order, SEL, layout + ': the list shows every selected source in logical order');
    /* badges：生产别名表（同一个决定面上徽章的函数），名称取自清单面板 */
    const badges = await ev(b, `(() => { const f = window.__zusageQuotaFns.all(); const names = {}; ${JSON.stringify(openedWide.rows.map(r => [r.id, r.name]))}.forEach(([id, name]) => { names[id] = name; });
      const tab = f.zuQuotaAliasTable(${JSON.stringify(SEL)}, names); return ${JSON.stringify(SEL)}.map(id => tab.badge[id]); })()`);
    assert.equal(badges.length, SEL.length);
    assert.equal(new Set(badges.map(x => x.trim().toLowerCase())).size, SEL.length, layout + ' badges unique: ' + badges.join(','));

    let prevSettled = null;   // 上一档宽度稳定后的组内档位
    for (const width of WIDTHS) {
      /* 焦点跟随折叠（逐档实测 → frame.focusLost）：收窄前把焦点放在第一个会被折的东西上；首档没有上一步，改为同宽重推一帧 */
      const probe = await ev(b, FOCUS_NEXT), hadFocus = probe === true;
      await setWidth(b, width);
      await push(b);
      /* 一步到位：宽度变化后的头 800ms 内连采五次的组内档位，完整度不得一步步往下掉。
         按「被压扁的宿主胶囊」量预算的实现会逐拍级联（v1:name → v1:short → more），稳定后再读是发现不了的。
         允许往上走：邻居整格折叠有 250ms 限频，··· 出现后余量才放开，额度组可能晚一拍才展开 */
      const early = [];
      for (const d of [40, 100, 160, 220, 280]) { await b.advanceClock(d); await raf2(b); early.push(await ev(b, `(() => { const f = window.__zusageQuotaFns, d = f && f.quotaBarDebug ? f.quotaBarDebug() : null; return d ? d.level : 'none'; })()`)); }
      await settle(b);
      const act = await ev(b, ACTIVE), focusLost = !!(hadFocus && act.body);
      const focusAfter = act;
      if (hadFocus) assert.ok(act.isPlusN || act.isMore || act.inQuota, layout + '@' + width + ': focus stays on +N / the quota cell / ··· when the focused item folds: ' + JSON.stringify(act));
      assert.notEqual(probe, false, layout + '@' + width + ': the focus probe failed although the quota face is on stage');
      if (await ev(b, TIP_ANY)) await closeTip(b);
      const on = await read(b), off = baseline[width];
      /* 工具行形态：开额度后宿主前导内容与右侧各按钮不比额度关着时窄——插件自己的格先收，不靠把宿主挤成图标换空间
         （夹具复刻了宿主按钮的粘性收放；连 ··· 都放不下时插件盒整个让出工具行，宿主自然不被挤） */
      if (layout === 'toolbar') {
        const lw = r => Math.round((r.lead[1] - r.lead[0]) * 10) / 10, onTb = await ev(b, TBB);
        trace.notes['hostTb-' + width] = { off: [lw(off), baseTb[width]], on: [lw(on), onTb] };
        /* 「不更窄」而不是「相等」：额度开着时插件盒让出工具行（饿死回退）之类的路径会让宿主反而更宽，那不算挤 */
        assert.ok(baseTb[width].length >= 3 && lw(on) >= lw(off) - 0.5 && onTb.length === baseTb[width].length && onTb.every((w, i) => w >= baseTb[width][i] - 0.5),
          layout + '@' + width + ': with quota on the host leading content and every host toolbar button are never narrower than with quota off (the plugin never squeezes the host into compacting): ' + JSON.stringify({ off: [lw(off), baseTb[width]], on: [lw(on), onTb] }));
      }
      const settledSel = await ev(b, `(() => { const f = window.__zusageQuotaFns, d = f && f.quotaBarDebug ? f.quotaBarDebug() : null; return d ? d.level : 'none'; })()`);
      const rankOf = lv => { const m = /^v(\d+):(name|short|icon)$/.exec(String(lv)); return m ? Number(m[1]) * 10 + { name: 3, short: 2, icon: 1 }[m[2]] : 0; };
      if (!on.cellFolded) {
        /* 头几个采样可能还是上一档的旧档位（独立药丸的宽帽由几何段在下一两帧才更新）：从第一个「变了」的采样起比 */
        let k = early.findIndex(lv => lv !== prevSettled);
        if (k < 0) k = early.length - 1;
        for (let i = k + 1; i < early.length; i++) assert.ok(rankOf(early[i]) >= rankOf(early[i - 1]), layout + '@' + width + ': the in-group level never steps down across passes after one width change (' + early.join(' → ') + ')');
        assert.ok(rankOf(settledSel) >= rankOf(early[early.length - 1]), layout + '@' + width + ': the settled level is at least as complete as the early ones (' + early.join(' → ') + ' → ' + settledSel + ')');
        prevSettled = settledSel;
      } else prevSettled = null;
      /* 振荡：字体就绪 + 限频窗结束后连续采样，档位不变 */
      await b.evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => 1) : 1');
      const samples = [];
      for (let i = 0; i < 8; i++) { await b.advanceClock(110); await raf2(b); samples.push(sigOf(await read(b))); }
      const oscillation = new Set(samples).size !== 1;
      /* 稳定快照：100 份同形同值帧 → 零候选测量、零结构替换 */
      const before = await read(b);
      await b.evaluate(`(() => { const f = ${JSON.stringify(frameOf())}; for (let i = 0; i < 100; i++) window.__zusageUpdate(f); return 1; })()`);
      await settle(b, 700);
      const after = await read(b);
      const idleMeasures = (after.measureCalls != null && before.measureCalls != null ? after.measureCalls - before.measureCalls : 0) + (after.probeReads - before.probeReads) + (after.probeWrites - before.probeWrites);
      const structureReplacements = (after.writes != null && before.writes != null ? after.writes - before.writes : 0) + (after.mut - before.mut);
      const extraRequests = after.refresh - on.refresh;
      assert.equal(sigOf(after), sigOf(on), layout + '@' + width + ': identical snapshots do not change the level');
      const list = await openList(b);
      const reachable = [...new Set(on.visible.concat(list.order))];
      const frame = { layout, width, order: list.order, visible: on.visible, hidden: on.cellFolded ? SEL.length - on.visible.length : on.hidden,
        reachable, overlap: on.overlap, covered: on.covered, extraWrap: on.lines !== off.lines || on.tbLines !== off.tbLines || on.send[3] !== off.send[3], oscillation,
        overflowPx: on.overflowPx, extraRequests, idleMeasures, structureReplacements, badges, via: list.via,
        focusLost, focusProbed: probe !== false, focusHadTarget: !!hadFocus, focusAfter: hadFocus ? { isMore: focusAfter.isMore, isPlusN: focusAfter.isPlusN, inQuota: focusAfter.inQuota, body: focusAfter.body } : null,
        controlsHit: !!(on.ctlHit.length && on.ctlHit.every(Boolean)), controlsN: on.ctlHit.length, baselineControlsN: off.ctlHit.length,
        caps: on.caps, baselineCaps: off.caps,
        geometry: { surf: on.surf, lines: on.lines, baselineLines: off.lines, rowH: on.rowH, baselineRowH: off.rowH, rowW: on.rowW, rowGap: on.rowGap, rowWrap: on.rowWrap,
          tbLines: on.tbLines, baselineTbLines: off.tbLines, tbMaxRight: on.tbMaxRight, baselineTbMaxRight: off.tbMaxRight,
          send: on.send, baselineSend: off.send, ctx: on.ctx, lead: on.lead, barH: on.barH, baselineBarH: off.barH, level: on.level, mount: on.mount, avail: on.avail, sig: sigOf(on), samples,
          geoSig: on.geoSig, measureCalls: on.measureCalls, early, settledSel } };
      trace.frames.push(frame);
      t.diagnostic(layout + '@' + width + ' ' + sigOf(on) + ' surf=' + JSON.stringify(on.surf) + ' lines=' + on.lines + '/' + off.lines + ' ovf=' + on.overflowPx + ' via=' + list.via + ' idle=' + idleMeasures + '/' + structureReplacements);
      saveTrace();
    }
    const mine = trace.frames.filter(f => f.layout === layout);
    for (const f of mine) {
      assert.deepEqual(f.order, SEL, layout + '@' + f.width + ': full logical order');
      assert.deepEqual(f.visible, SEL.slice(0, f.visible.length), layout + '@' + f.width + ': visible sources are an ordered prefix');
      assert.equal(f.hidden, SEL.length - f.visible.length, layout + '@' + f.width + ': +N equals the hidden count');
      assert.equal(f.reachable.length, SEL.length, layout + '@' + f.width + ': every source reachable (' + f.via + ')');
      assert.equal(f.overlap, false, layout + '@' + f.width + ': no overlap ' + JSON.stringify(f.covered));
      assert.equal(f.extraWrap, false, layout + '@' + f.width + ': no extra wrap ' + JSON.stringify(f.geometry));
      assert.equal(f.oscillation, false, layout + '@' + f.width + ': no oscillation ' + JSON.stringify(f.geometry.samples));
      assert.ok(f.overflowPx <= 1, layout + '@' + f.width + ': no overflow beyond the container: ' + f.overflowPx);
      assert.equal(f.extraRequests, 0, layout + '@' + f.width + ': layout changes never query');
      assert.equal(f.idleMeasures, 0, layout + '@' + f.width + ': idle snapshots trigger no measurement');
      assert.equal(f.structureReplacements, 0, layout + '@' + f.width + ': idle snapshots replace no structure');
      assert.equal(f.focusLost, false, layout + '@' + f.width + ': focus is not lost to <body> when the focused item folds');
      assert.equal(f.focusProbed, true, layout + '@' + f.width + ': the focus probe takes focus whenever there is a quota face to focus');
      assert.equal(f.controlsHit, true, layout + '@' + f.width + ': every native capsule / control still hits itself with quota shown');
      assert.equal(f.controlsN, f.baselineControlsN, layout + '@' + f.width + ': the same native controls are on stage with and without quota');
    }
    /* D14：独立药丸与工具栏的几何签名随宽度可测——七档宽度七个签名，签名变了就重选一次（测量计数前进），不变不测 */
    if (layout === 'pill' || layout === 'toolbar') {
      assert.equal(new Set(mine.map(f => f.geometry.geoSig)).size, mine.length, layout + ': each width has its own geometry signature');
      let prevM = 0;
      for (const f of mine) { assert.ok(f.geometry.measureCalls > prevM, layout + '@' + f.width + ': a changed signature re-selects the level'); prevM = f.geometry.measureCalls; }
    }
    /* 响应宽度：最宽处比最窄处更完整——整格被折进 ··· 记为最紧凑一档（原生行 / 工具行有整格折叠；full 模式整格常显，
     * 靠组内档位变化体现：1100px 直显一项、360px 只剩 +N）；单调：变窄不变完整 */
    /* 额度组不靠压宿主胶囊换空间：最宽处（额度关时胶囊都在自然宽）开额度后每个胶囊宽度不变（±1px）。
       按被压扁的胶囊量预算的实现会多显示一项，把 goal/todo 挤小（隔离浏览器实录：256→222、98→54） */
    const roomy = mine.find(f => f.width === 1100);
    assert.ok(roomy.caps.length >= 1 && roomy.caps.every((w, i) => Math.abs(w - roomy.baselineCaps[i]) <= 1), layout + ': at 1100px the quota group leaves every host capsule at its natural width: ' + JSON.stringify([roomy.caps, roomy.baselineCaps]));
    const levelOf = f => f.geometry.sig === 'folded' ? -1 : f.visible.length * 10 + (f.geometry.style === 'name' ? 2 : 1);
    const wide = mine.find(f => f.width === 1100), narrow = mine.find(f => f.width === 360);
    assert.ok(levelOf(wide) > levelOf(narrow), layout + ': folding responds to width (' + wide.geometry.sig + ' @1100 vs ' + narrow.geometry.sig + ' @360)');
    let prev = Infinity, prevW = 0;
    for (const f of mine) {
      /* 宿主自己的断点不算回来：容器 ≤640px 时原生行列间距 8px→4px（ConversationStatusPanel 容器查询，真实宿主同款），
         641→640 这一步行反而变宽松——两段各自单调，跨界不比（临界宽度往返另有专项） */
      const hostBreak = prevW === 641 && f.width === 640;
      assert.ok(hostBreak || levelOf(f) <= prev, layout + ': narrowing never gets more complete at ' + f.width + ' (' + f.geometry.sig + ' after ' + prev + ')');
      prev = levelOf(f); prevW = f.width;
    }
    assert.equal(await ev(b, 'window.__r2ConsoleErr || 0'), 0, layout + ': no console errors');
  });
}

/* ---------- 临界点：折叠发生变化的那一级 ±1px 与往返（R14：639–641 与动态临界点）---------- */
for (const layout of ['row', 'pill', 'toolbar']) {
  test(`R2 browser ${layout}: critical widths 639/640/641 and the dynamic fold point are stable on round trips`, { skip: skipReason }, async (t) => {
    const b = await startBrowser(t);
    await open(b, layout, { width: 1100 });
    const at = async w => { await setWidth(b, w); await push(b); await settle(b, 520); return sigOf(await read(b)); };
    const s639 = await at(639), s640 = await at(640), s641 = await at(641);
    const again = [await at(641), await at(640), await at(639)];
    assert.deepEqual(again, [s641, s640, s639], layout + ': 639/640/641 readings are stable on the way back: ' + [s639, s640, s641].join(' | ') + ' vs ' + again.join(' | '));
    const gapAt = async w => { await setWidth(b, w); await b.advanceClock(260); await raf2(b); return ev(b, `getComputedStyle(document.getElementById('hostRow')).columnGap`); };
    const gap639 = await gapAt(639), gap641 = await gapAt(641);
    assert.deepEqual([gap639, gap641], ['4px', '8px'], layout + ': the host gap switches at the 640px container boundary (budget reads the real gap)');
    /* 动态临界点：二分找档位变化处，±1px 往返 10 次。组内档位带 20px 展开迟滞（规格 quota-multi-source：「展开迟滞只
     * 作用于回展（QUOTA_HYST 20px），收缩无迟滞」）：落在迟滞带里的宽度，从宽处来停在更完整的一档、从窄处来（或原地）
     * 停在更紧凑的一档，是设计。这里要求的是：同一来向的读数可复现；且从宽处来的读数不比从窄处来的更简。
     * （原断言「同宽读数唯一」与迟滞设计冲突，只在 macOS 上靠二分路径巧合成立：Windows 字体度量下二分点恰在带边
     * （pill 451px：0:none+17 / 1:icon+16），每日巡检 2026-12-21 WDA-380。） */
    const sLo = await at(360), sHi = await at(1100);
    let lo = 360, hi = 1100;
    if (sLo !== sHi) { while (hi - lo > 1) { const mid = (lo + hi) >> 1; if ((await at(mid)) === sLo) lo = mid; else hi = mid; } }
    const seen = {}, byDir = {};
    let prevW = null;
    for (let i = 0; i < 10; i++) for (const w of [hi - 1, hi, hi + 1]) {
      const s = w + '=' + await at(w);
      (seen[w] = seen[w] || new Set()).add(s);
      const dir = prevW === null || prevW === w ? 'same' : prevW < w ? 'fromNarrow' : 'fromWide';
      ((byDir[w] = byDir[w] || {})[dir] = byDir[w][dir] || new Set()).add(s);
      prevW = w;
    }
    const visibleOf = s => s === 'folded' ? -1 : parseInt(s, 10);
    const readingOf = s => s.slice(s.indexOf('=') + 1);
    for (const w of Object.keys(byDir)) {
      for (const [dir, set] of Object.entries(byDir[w])) assert.equal(set.size, 1, layout + ': stable reading at ' + w + 'px approached ' + dir + ' across round trips: ' + [...set].join(' / '));
      const narrow = [...(byDir[w].fromNarrow || []), ...(byDir[w].same || [])];
      for (const a of byDir[w].fromWide || []) for (const b of narrow) assert.ok(visibleOf(readingOf(a)) >= visibleOf(readingOf(b)), layout + ': at ' + w + 'px the reading approached from the wide side is never the simpler one (expansion hysteresis only holds the compact side back): ' + a + ' vs ' + b);
    }
    trace.notes['critical-' + layout] = { critical: hi, s639, s640, s641, gap639, gap641, seen: Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v]])),
      seenByDir: Object.fromEntries(Object.entries(byDir).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([d, s]) => [d, [...s]]))])) };
    saveTrace();
  });
}

/* ---------- 键盘折叠恢复：焦点在子项上时折叠，焦点回到 +N / ···，不丢 ---------- */
test('R2 browser: focus survives folding — a focused source item that folds hands focus to +N (or ··· when the whole cell folds)', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const result = {};
  /* 组内折叠：收窄到「额度格还在、来源子项被折进 +N」的宽度（各布局按自己的折叠点取：1100px 直显 ≥1 项，收窄后只剩 +N）。
     行态取 1000px：整格折叠不再借宿主胶囊的宽度之后（R2 真机取证修复），800px 时额度格自己也被折进 ···，1000px 才是「格在、只剩 +N」 */
  const KEEP = { pill: 360, row: 1000, full: 800, toolbar: 800 };
  for (const layout of LAYOUTS) {
    await open(b, layout, { width: 1100 });
    const n = await ev(b, `${SURF}.querySelectorAll('.zu-qitem').length`);
    assert.ok(n >= 1, layout + ': at least one source visible at 1100 to focus');
    await b.evaluate(`(() => { ${SURF}.querySelectorAll('.zu-qitem')[${n - 1}].focus(); return 1; })()`);
    await b.advanceClock(80); await raf2(b);
    assert.equal(await ev(b, `!!document.activeElement && document.activeElement.matches('.zu-qitem')`), true, layout + ': the source item takes focus');
    await setWidth(b, KEEP[layout]);
    await push(b); await settle(b, 900);
    const a = await ev(b, ACTIVE);
    result[layout] = a;
    assert.equal(a.body, false, layout + ': focus is not lost to <body> when the focused item folds: ' + JSON.stringify(a));
    assert.equal(a.isPlusN, true, layout + ': focus lands on +N after the in-group fold: ' + JSON.stringify(a));
    assert.equal(await ev(b, `getComputedStyle(document.querySelector('.zusage-quota-tip')).display`), 'none', layout + ': a layout change focuses quietly (the list does not pop open by itself)');
  }
  /* 整格折叠：有整格折叠的布局（原生行 / 工具行）在 641px 把额度格折进 ···，焦点交给 ··· 按钮 */
  for (const layout of ['row', 'toolbar']) {
    await open(b, layout, { width: 1100 });
    await b.evaluate(`(() => { ${SURF}.querySelector('.zu-qitem').focus(); return 1; })()`);
    await b.advanceClock(80); await raf2(b);
    assert.equal(await ev(b, `!!document.activeElement && document.activeElement.matches('.zu-qitem')`), true, layout + ': the source item takes focus');
    await setWidth(b, 641);
    await push(b); await settle(b, 900);
    assert.equal(await ev(b, `(() => { const c = document.querySelector('.it.zu-qbar[data-zu-key="quota"]'); return !!c && c.getAttribute('data-zu-folded') === '1'; })()`), true, layout + ': the whole quota cell folds into ··· at 641px');
    const a = await ev(b, ACTIVE);
    result[layout + ':cell'] = a;
    assert.equal(a.body, false, layout + ': focus is not lost to <body> when the whole cell folds: ' + JSON.stringify(a));
    assert.equal(a.isMore, true, layout + ': focus lands on the ··· button: ' + JSON.stringify(a));
    assert.equal(await ev(b, `getComputedStyle(document.querySelector('.zu-more')).display !== 'none'`), true, layout + ': the ··· button that received focus is visible');
  }
  trace.notes.focus = result;
  saveTrace();
});

/* ---------- 动作：mouse / keyboard / list / float 精确刷新；disabled / restart / removed / staleAccount / busy 零请求 ---------- */
test('R2 browser: actions send exactly one exact refresh for the second source and nothing for guarded targets', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const actions = {};
  const itemJs = i => `${SURF}.querySelectorAll('.zu-qitem')[${i}]`;
  const valJs = i => `${itemJs(i)}.querySelector('.zu-qval')`;
  /* 面上的动作都在独立药丸、宽容器下做（1100px 直显多项，第二来源可见）；原生行在该宽度只直显一项，走清单 / 整格菜单另测 */
  await open(b, 'pill', { width: 1100 });
  assert.ok(await ev(b, `${SURF}.querySelectorAll('.zu-qitem').length >= 2`), 'pill at 1100px shows at least two sources on the face');
  /* mouse：真实鼠标点可见的第二个来源 */
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  actions.mouse = await refreshReqs(b);
  /* keyboard：焦点在第二个来源上按 Enter */
  await clearReqs(b);
  await b.evaluate(`(() => { ${itemJs(1)}.focus(); return 1; })()`);
  await b.advanceClock(60); await raf2(b);
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await b.advanceClock(120); await raf2(b);
  actions.keyboard = await refreshReqs(b);
  /* Space 同样只触发一次（子项上抬起被截住，不再冒到格的开清单） */
  await clearReqs(b);
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await b.advanceClock(120); await raf2(b);
  actions.space = await refreshReqs(b);
  await b.evaluate(`(() => { document.activeElement && document.activeElement.blur(); return 1; })()`);
  /* list：最多直显 1 → +N → 清单第二行 ↻ */
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.quotaMaxVisible': '1' } });
  await b.waitFor(`!!${SURF}.querySelector('.zu-qmore')`, '+N did not appear with max-visible 1', 200);
  await clearReqs(b);
  await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
  await b.waitFor(TIP_OPEN, 'list did not open from +N', 160);
  await clearReqs(b);
  await mouseClick(b, await center(b, `document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]')`));
  actions.list = await refreshReqs(b);
  await closeTip(b);
  /* float：浮窗恒为跟随当前的单卡——所选的 16 个供应商既不出块也没有各自的 ↻；头部 ↻ 只刷当前来源 */
  await open(b, 'row', { width: 1100, prefs: { 'zusage3.quotaDisplay': 'floating' } });
  await b.waitFor(`!!document.querySelector('.zu-quota-float')`, 'floating panel did not mount', 200);
  assert.equal(await ev(b, `document.querySelectorAll('.zu-quota-float .zu-qfloat-item').length`), 0, 'no per-source blocks in the floating panel');
  assert.equal(await ev(b, `document.querySelector('.zu-quota-float').hasAttribute('data-zusage-qmulti')`), false);
  assert.equal(await ev(b, `document.querySelectorAll('.zu-quota-float [data-zusage-refresh]').length`), 0, 'the selected providers get no refresh entry of their own');
  await clearReqs(b);
  await mouseClick(b, await center(b, `document.querySelector('.zu-quota-float .zu-qfloat-head > .zu-qfloat-refresh')`));
  actions.float = await refreshReqs(b);
  assert.equal(await ev(b, `document.querySelector('.zu-quota-float .zu-qfloat-refresh').disabled`), true, 'float: no current mapping disables the head refresh');
  assert.deepEqual(actions.float, [], 'float: clicking it sends nothing');
  /* disabled：族 vendor 被 ⚙ 显式停用（条目缓存仍是 ok）→ 点第二项 */
  await open(b, 'pill', { width: 1100 });
  await ev(b, `window.__zusagePluginUpdate(Object.assign({}, window.__zusagePluginState, { quotaSources: [{ id: 'vendor', label: 'GLM', enabled: false, status: 'disabled' }] }))`);
  await push(b); await settle(b, 450);
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  actions.disabled = await refreshReqs(b);
  /* restart：旧引导层（无能力位）→ 第二项待重启 */
  await open(b, 'pill', { width: 1100 });
  await ev(b, `window.__zusagePluginUpdate(Object.assign({}, window.__zusagePluginState, { quotaPinnedArray: false }))`);
  await push(b); await settle(b, 450);
  assert.equal(await ev(b, `${itemJs(1)}.classList.contains('zu-qitem-restart')`), true, 'second source is marked restart-needed under the old bootstrap');
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  actions.restart = await refreshReqs(b);
  /* removed（刚移除）分两处看：
   *  ① 清单开着时取消固定第二项，同一任务里立刻点它那一行的 ↻——视图还是移除前的（下一拍才重画）；守卫按当下列表重查，
   *     不在列表里的 id 不发。随后面板重画，那一行消失。
   *  ② 面上：取消固定后点它原来的位置——现在占位的是别的来源，点的效果只会是「刷新现在占位的来源」，绝不会是已移除的那个。 */
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.quotaMaxVisible': '1' } });
  await b.waitFor(`!!${SURF}.querySelector('.zu-qmore')`, '+N did not appear', 200);
  await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
  await b.waitFor(TIP_OPEN, 'list did not open', 160);
  await clearReqs(b);
  const staleRemoved = await ev(b, `(() => { const btn = document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]');
    const p = JSON.parse(localStorage.getItem('zusage3.quotaPinnedSources')); localStorage.setItem('zusage3.quotaPinnedSources', JSON.stringify(p.filter(id => id !== ${JSON.stringify(IDS[1])})));
    window.dispatchEvent(new StorageEvent('storage', { key: 'zusage3.quotaPinnedSources' }));
    const connected = !!(btn && btn.isConnected); if (btn) btn.click(); return { connected, viewId: btn && btn.__zuQ ? (btn.__zuQ.id || null) : null }; })()`);
  const afterStale = await refreshReqs(b);
  actions.removed = afterStale.filter(r => r.sourceId === IDS[1]);
  actions.removedOther = afterStale.filter(r => r.sourceId !== IDS[1]);
  await push(b); await settle(b, 450);
  assert.equal(await ev(b, `!!document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]')`), false, 'the removed source is gone from the open list after the refresh');
  await closeTip(b);
  await open(b, 'pill', { width: 1100 });
  await b.evaluate(`(() => { const p = JSON.parse(localStorage.getItem('zusage3.quotaPinnedSources')); localStorage.setItem('zusage3.quotaPinnedSources', JSON.stringify(p.filter(id => id !== ${JSON.stringify(IDS[1])}))); window.dispatchEvent(new StorageEvent('storage', { key: 'zusage3.quotaPinnedSources' })); return 1; })()`);
  await push(b); await settle(b, 450);
  assert.equal(await ev(b, `${SURF}.querySelectorAll('.zu-qitem').length >= 2 && !${SURF}.querySelector('[data-zusage-src="${IDS[1]}"]')`), true, 'the removed source is gone from the face');
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  actions.removedOther = actions.removedOther.concat((await refreshReqs(b)).filter(r => r.sourceId !== IDS[1]));
  assert.deepEqual((await refreshReqs(b)).filter(r => r.sourceId === IDS[1]), [], 'clicking the old position never refreshes the removed id');
  trace.notes.actionsRemoved = staleRemoved;

  /* staleAccount（包内口径）：清单面板里第二项 ↻；账号代际改变后的首帧该来源正在重查（在途）→ 不发。
   * 面板视图带旧代际：先推一帧让第二项的视图是 acct-A，再开清单 */
  const genA = JSON.parse(JSON.stringify(SOURCES));
  genA[IDS[1]] = Object.assign({}, genA[IDS[1]], { modelUsage: { v: 1, generation: 'acct-A' } });
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.quotaMaxVisible': '1' } });
  await push(b, frameOf(genA)); await settle(b, 450);
  await b.waitFor(`!!${SURF}.querySelector('.zu-qmore')`, '+N did not appear', 200);
  await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
  await b.waitFor(TIP_OPEN, 'list did not open', 160);
  const switched = JSON.parse(JSON.stringify(genA));
  switched[IDS[1]] = Object.assign({}, switched[IDS[1]], { busy: true, modelUsage: { v: 1, generation: 'acct-B' } });
  await push(b, frameOf(switched)); await settle(b, 300);
  await clearReqs(b);
  await mouseClick(b, await center(b, `document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]')`));
  actions.staleAccount = await refreshReqs(b);
  await closeTip(b);
  /* 代际守卫单独一遍（独立审查 F12：上面的场景先撞上「在途」）。真实 DOM 里新帧一到面板就同步重画，拿不到「锚上还挂着
   * 旧代际视图」的瞬间——而守卫防的正是这个状态（组视图是渲染时的快照）。这里把切换前从锚上取下的真实视图对象挂回锚，
   * 再点 ↻：不发请求、面板按现状重画；再点一次才发，且只发一次 */
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.quotaMaxVisible': '1' } });
  await push(b, frameOf(genA)); await settle(b, 450);
  await b.waitFor(`!!${SURF}.querySelector('.zu-qmore')`, '+N did not appear', 200);
  await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
  await b.waitFor(TIP_OPEN, 'list did not open', 160);
  /* 面板的锚：点 +N 打开时锚是额度格本身（quotaActivate 把格传给 showQuotaTip），其次是工具栏 chip / 子项 */
  const GROUP_ANCHOR = `(() => { const c = [document.querySelector('.it.zu-qbar[data-zu-key="quota"]'), document.querySelector('.zu-quota.zu-quota-multi')].concat([...document.querySelectorAll('.zu-qmore')]); return c.find(x => x && x.__zuQ && x.__zuQ.mode && x.__zuQ.mode.kind === 'group' && x.getBoundingClientRect().width > 0) || null; })()`;
  const captured = await ev(b, `(() => { const n = ${GROUP_ANCHOR}; window.__r2OldView = n ? n.__zuQ : null; const row = n && n.__zuQ.group ? n.__zuQ.group.find(g => g.id === ${JSON.stringify(IDS[1])}) : null; return { anchored: !!n, gen: row ? row.view.gen : null }; })()`);
  assert.equal(captured.anchored, true, 'the open list is anchored on +N');
  assert.equal(captured.gen, 'acct-A', 'the panel view carries the old account generation');
  const genB = JSON.parse(JSON.stringify(SOURCES));
  genB[IDS[1]] = Object.assign({}, genB[IDS[1]], { modelUsage: { v: 1, generation: 'acct-B' } });
  await push(b, frameOf(genB)); await settle(b, 300);
  await clearReqs(b);
  const staleGen = await ev(b, `(() => { const n = ${GROUP_ANCHOR}; if (!n || !window.__r2OldView) return { ok: false }; n.__zuQ = window.__r2OldView;
    const btn = document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]'); const connected = !!btn; if (btn) btn.click(); return { ok: true, connected }; })()`);
  assert.deepEqual(staleGen, { ok: true, connected: true }, 'the pre-switch view is back on the anchor and its refresh button is clicked');
  await settle(b, 200);
  actions.genChanged = await refreshReqs(b);
  assert.equal(await ev(b, TIP_OPEN), true, 'the stale panel is redrawn on the spot instead of sending');
  await clearReqs(b);
  await mouseClick(b, await center(b, `document.querySelector('.zusage-quota-tip [data-zusage-refresh="${IDS[1]}"]')`));
  actions.genChangedAgain = await refreshReqs(b);
  trace.notes.staleGeneration = Object.assign({ captured }, staleGen);
  await closeTip(b);
  /* busy：面上第二项正在查询 */
  await open(b, 'pill', { width: 1100 });
  const busySrc = JSON.parse(JSON.stringify(SOURCES)); busySrc[IDS[1]] = Object.assign({}, busySrc[IDS[1]], { busy: true });
  await push(b, frameOf(busySrc)); await settle(b, 450);
  assert.equal(await ev(b, `${itemJs(1)}.getAttribute('aria-busy')`), 'true', 'the busy item carries aria-busy');
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  actions.busy = await refreshReqs(b);
  /* 点击打开偏好：点子项不刷新 */
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.tipClick': '1' } });
  await clearReqs(b);
  await mouseClick(b, await center(b, valJs(1)));
  await b.waitFor(TIP_ANY, 'click-to-open did not open the details', 160);
  actions.clickToOpen = await refreshReqs(b);
  trace.actions = actions;
  saveTrace();
  assert.deepEqual(actions.mouse, [{ sourceId: IDS[1], exact: true }], 'mouse');
  assert.deepEqual(actions.keyboard, [{ sourceId: IDS[1], exact: true }], 'keyboard');
  assert.deepEqual(actions.space, [{ sourceId: IDS[1], exact: true }], 'space activates exactly once');
  assert.deepEqual(actions.list, [{ sourceId: IDS[1], exact: true }], 'list');
  for (const k of ['disabled', 'restart', 'removed', 'staleAccount', 'busy', 'clickToOpen', 'genChanged']) assert.deepEqual(actions[k], [], k + ' sends nothing');
  assert.deepEqual(actions.genChangedAgain, [{ sourceId: IDS[1], exact: true }], 'after the stale view is redrawn the same button refreshes exactly once');
  for (const r of actions.removedOther) assert.notEqual(r.sourceId, IDS[1], 'the old position only ever refreshes a source that is still listed');
});

/* ---------- D08：限频窗口内的连续尺寸变化，停手后的最终尺寸一定被补测 ---------- */
for (const [layout, target] of [['row', 640], ['toolbar', 800]]) {
  test(`R2 browser ${layout}: a burst of width changes inside the 250ms fold window settles on the reading of a direct resize`, { skip: skipReason }, async (t) => {
    const b = await startBrowser(t);
    const direct = async () => { await open(b, layout, { width: 1100 }); await setWidth(b, target); await push(b); await settle(b, 520); const r = await read(b); const dbg = await ev(b, 'window.__zusageQuotaFns && window.__zusageQuotaFns.quotaBarDebug()'); return { sig: sigOf(r), vis: r.visible.length, bucket: dbg && typeof dbg.geoSig === 'string' ? dbg.geoSig.split('|')[0] : null }; };
    const once = await direct();
    /* 连续 8 次改宽、每次 30ms 后推一帧（都落在 250ms 限频窗内），最后停在目标宽度不再动 */
    await open(b, layout, { width: 1100 });
    const path = [1000, 700, 900, 640, target + 60, 500, target + 1, target];
    for (const w of path) { await setWidth(b, w); await push(b); await b.advanceClock(30); await raf2(b); }
    await settle(b, 1000);
    const burstRead = await read(b);
    const burst = sigOf(burstRead);
    if (layout === 'toolbar') {
      /* toolbar 的 800 恰落在展开迟滞带的刀刃上：直读是自宽处下走（收缩无迟滞）到 v1 档；突发自 500 上爬要 v1 需求宽
       * ＋QUOTA_HYST(20px) ≤ 余量（~110px）才回展，差几像素就停在更紧凑的 more 档——展开有迟滞是设计（QUOTA_HYST
       * 常量注记；下方宽处往返同口径「那是设计，不比」）。toolbar 变体只锁 D08 本体：停手后补测必须发生（选级时签名
       * 落在与直读相同的余量桶＝量的是 800 不是 500），且展开不得越过直读档。 */
      const dbgB = await ev(b, 'window.__zusageQuotaFns && window.__zusageQuotaFns.quotaBarDebug()');
      const bucket = dbgB && typeof dbgB.geoSig === 'string' ? dbgB.geoSig.split('|')[0] : null;
      assert.ok(bucket && bucket === once.bucket, 'toolbar: after a resize burst the final size is actually re-measured (pick sig at the direct bucket ' + once.bucket + ', got ' + bucket + ')');
      assert.ok(burstRead.visible.length <= once.vis, 'toolbar: a burst never unfolds wider than a direct resize (' + burstRead.visible.length + ' vs ' + once.vis + ')');
    } else {
      assert.equal(burst, once.sig, layout + ': after a resize burst the final size is re-measured (' + path.join('>') + ' → ' + target + ': ' + burst + ' vs direct ' + once.sig + ')');
    }
    /* 再回到宽处：整格折叠全部回展（额度组的组内档位带展开迟滞，往返后可能停在更紧凑的一档——那是设计，不比）；
     * 直接路径的对照＝从 1100 直接开到 360 再回 1100 并各推一帧 */
    const foldSig = r => (r.cellFolded ? 'cell-folded' : 'cell-visible') + '/' + (r.moreVisible ? 'more-shown' : 'more-hidden');
    await open(b, layout, { width: 1100 });
    await setWidth(b, 360); await push(b); await settle(b, 520);
    await setWidth(b, 1100); await push(b); await settle(b, 520);
    const wideDirect = foldSig(await read(b));
    await open(b, layout, { width: 1100 });
    for (const w of [700, 500, 360, 900, 1100]) { await setWidth(b, w); await push(b); await b.advanceClock(30); await raf2(b); }
    await settle(b, 1000);
    const wideBurst = foldSig(await read(b));
    assert.equal(wideBurst, wideDirect, layout + ': a widening burst unfolds every cell again like a direct resize (' + wideBurst + ' vs ' + wideDirect + ')');
    assert.equal(wideBurst, 'cell-visible/more-hidden', layout + ': back at 1100px nothing stays folded');
    trace.notes['burst-' + layout] = { target, path, burst, direct: once.sig, wideBurst, wideDirect };
    saveTrace();
  });
}

});

/* ---------- R2 实时帧节奏冒烟（顺序执行，避免并发标签争抢渲染线程导致单帧误报）---------- */
test.describe('R2 browser real-time bursts', { concurrency: 1 }, () => {

/* ---------- R2 真机取证的回归：拖拽式连续收窄（真实 Electron 4.2.1 隔离实例实录；夹具的工具栏同构）----------
 * 对账段 250ms 节流期间尺寸信号逐帧到：工具行形态的宽帽若等节流窗才更新，插件盒保持旧宽——先把工具栏前导区
 * （flex:1 min-width:0）挤成 0，再把模型选择与发送按钮推出输入框卡片外（真机 1405→1105px 连续 25 步：发送按钮
 * 右缘越出卡片 165px，停手约 190ms 后才自愈）。上面各套件都是「一步改宽再等稳定」，照不到这个窗口。
 * 这里逐步收窄、每步只让 track 帧跑过（不等稳定）：每一步之后发送按钮都还在工具行内、前导区没被挤没；停手后的读数
 * 与一步到位相同。 */
test('R2 browser toolbar: a drag-like burst of shrink steps keeps the send button inside the toolbar and never squeezes the leading controls away', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t, { virtualClock: false });
  await open(b, 'toolbar', { width: 1100 });
  const GEO = `(() => { const row = document.querySelector('.zc-toolbar'), lead = document.querySelector('.zc-leading'), leadContent = document.querySelector('[data-composer-leading-content]');
    const send = document.querySelector('[data-testid="chat-send-button"]'), box = document.querySelector('[data-zu-kind]');
    const f = window.__zusageQuotaFns, d = f && f.quotaBarDebug ? f.quotaBarDebug() : null;
    return { rowRight: row.getBoundingClientRect().right, sendRight: send.getBoundingClientRect().right, leadW: lead.getBoundingClientRect().width,
      leadContentW: leadContent.getBoundingClientRect().width, cap: box ? box.style.maxWidth : null, level: d ? d.level : null }; })()`;
  const samples = [];
  const widths = []; for (let w = 1100; w > 800; w -= 20) widths.push(w); widths.push(800);
  for (const w of widths) {
    /* 改宽、两拍 rAF 与读数合成同一次页面执行：消除两段 CDP 往返之间的帧相位抖动（恰好 2 帧） */
    samples.push(Object.assign({ width: w }, await b.evaluate(`new Promise(res => { document.getElementById('stage').style.width = '${w}px'; requestAnimationFrame(() => requestAnimationFrame(() => res(${GEO}))); })`)));
  }
  const maxSendBeyondRow = Math.max(...samples.map(s => s.sendRight - s.rowRight));
  const minLead = Math.min(...samples.map(s => s.leadW - s.leadContentW));
  trace.notes.dragToolbar = { steps: samples.length, maxSendBeyondRow: Math.round(maxSendBeyondRow * 10) / 10, minLeadingSlack: Math.round(minLead * 10) / 10, levels: [...new Set(samples.map(s => s.level))], caps: [...new Set(samples.map(s => s.cap))] };
  saveTrace();
  assert.ok(samples.length >= 10, 'the burst has enough steps to span the reconciliation window');
  assert.ok(samples.every(s => Number.isFinite(s.sendRight) && s.sendRight > 0), 'the send button is on stage at every step');
  assert.ok(maxSendBeyondRow <= 0.5, 'the send button never leaves the toolbar row while the window is dragged narrower: ' + JSON.stringify(samples.filter(s => s.sendRight - s.rowRight > 0.5).map(s => [s.width, Math.round(s.sendRight - s.rowRight), s.cap, s.level])));
  assert.ok(minLead >= -1, 'the leading controls are never squeezed below their content width: ' + JSON.stringify(samples.filter(s => s.leadW - s.leadContentW < -1).map(s => [s.width, Math.round(s.leadW), s.cap, s.level])));
  await settle(b, 520);
  const after = sigOf(await read(b));
  await open(b, 'toolbar', { width: 1100 }); await setWidth(b, 800); await push(b); await settle(b, 520);
  assert.equal(after, sigOf(await read(b)), 'the burst ends on the reading of a direct resize to the final width');
  trace.notes.dragToolbar.after = after;
  saveTrace();
});
/* 行态同款：原生行随窗口收窄时额度组当场收紧，宿主胶囊不被挤到比「额度关着」更窄，行内容不越出行内容盒。
   对照是同一宽度下额度关着的读数（宿主自己在窄宽度也会收胶囊标签，那不算额度挤的），所以先跑一遍额度关的逐档基线。 */
test('R2 browser row: a drag-like burst of shrink steps tightens the quota group on the spot — host capsules are never squeezed below their quota-off width', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t, { virtualClock: false });
  const CAPS = `(() => { const row = document.getElementById('hostRow'); const caps = [...document.querySelectorAll('[data-status-capsule]')].map(c => c.getBoundingClientRect().width);
    const rr = row.getBoundingClientRect(), rcs = getComputedStyle(row); const right = rr.right - parseFloat(rcs.paddingRight);
    /* 行里真正的 flex 项＝宿主胶囊＋插件的格 / ··· / ⚙：插件盒是 display:contents，row.children 看不到插件的格，只看胶囊量不到「插件越出行」 */
    const kids = [...row.querySelectorAll(':scope > *, .zusage-root .zu-main > .it, .zu-more, .zu-gear')].filter(el => el.getBoundingClientRect().width > 0); const maxRight = Math.max(...kids.map(el => el.getBoundingClientRect().right));
    const f = window.__zusageQuotaFns, d = f && f.quotaBarDebug ? f.quotaBarDebug() : null;
    return { caps, beyond: Math.round((maxRight - right) * 10) / 10, level: d ? d.level : null, chips: document.querySelectorAll('.zu-quota').length }; })()`;
  const widths = []; for (let w = 1100; w > 800; w -= 20) widths.push(w); widths.push(800);
  const burst = async (quotaOn) => {
    await open(b, 'row', { width: 1100, quotaOn });
    const out = [];
    for (const w of widths) {
      /* 改宽、两拍 rAF 与读数合成同一次页面执行：消除两段 CDP 往返之间的帧相位抖动（恰好 2 帧） */
      out.push(Object.assign({ width: w }, await b.evaluate(`new Promise(res => { document.getElementById('stage').style.width = '${w}px'; requestAnimationFrame(() => requestAnimationFrame(() => res(${CAPS}))); })`)));
    }
    await settle(b, 520);
    return out;
  };
  const off = await burst(false), on = await burst(true);
  const squeeze = on.map((s, i) => ({ width: s.width, level: s.level, beyond: s.beyond, d: s.caps.map((w, k) => Math.round((off[i].caps[k] - w) * 10) / 10) }));
  const worstCaps = Math.max(...squeeze.map(s => Math.max(...s.d)));
  const worstBeyond = Math.max(...squeeze.map(s => s.beyond));
  trace.notes.dragRow = { steps: on.length, worstCaps, worstBeyond, squeeze };
  saveTrace();
  assert.ok(on.every(s => s.chips === 0), 'quota lives in the status row, not in a leftover chip: ' + JSON.stringify(on.filter(s => s.chips)));
  assert.ok(worstCaps <= 1, 'no host capsule is squeezed below its quota-off width at any step of the burst: ' + JSON.stringify(squeeze.filter(s => Math.max(...s.d) > 1)));
  assert.ok(on.every(s => isFinite(s.beyond)), 'the overflow of the row is measurable at every step (at least one capsule or plugin cell is in the row): ' + JSON.stringify(on.filter(s => !isFinite(s.beyond)).map(s => s.width)));
  assert.ok(worstBeyond <= 1, 'the row never overflows its content box while the window is dragged narrower: ' + JSON.stringify(squeeze.filter(s => s.beyond > 1)));
});
/* 独立药丸同款（真实 Electron 4.2.1 隔离实例实录）：药丸条自己逐帧跟着输入框变窄，但条里额度组的选级原先只在低频对账里做——
   拖拽时额度面越出条右缘最多 180px、被条裁掉约 250ms。要求：每一步之后额度面都在条盒之内。 */
test('R2 browser pill: a drag-like burst of shrink steps keeps the quota surface inside the pill bar at every step', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t, { virtualClock: false });
  await open(b, 'pill', { width: 1100 });
  const GEO = `(() => { const bar = document.querySelector('.zusage-root.zu-pill'); const s = ${SURF}; const f = window.__zusageQuotaFns, d = f && f.quotaBarDebug ? f.quotaBarDebug() : null;
    return bar && s ? { barRight: bar.getBoundingClientRect().right, surfRight: s.getBoundingClientRect().right, surfW: s.getBoundingClientRect().width, cap: bar.style.maxWidth, level: d ? d.level : null } : null; })()`;
  const samples = [];
  for (let w = 1100; w > 800; w -= 20) {
    /* 同上：改宽、两拍 rAF 与读数合成单次页面执行 */
    samples.push(Object.assign({ width: w }, await b.evaluate(`new Promise(res => { document.getElementById('stage').style.width = '${w}px'; requestAnimationFrame(() => requestAnimationFrame(() => res(${GEO}))); })`)));
  }
  const worst = Math.max(...samples.map(s => s.surfRight - s.barRight));
  trace.notes.dragPill = { steps: samples.length, worstSurfBeyondBar: Math.round(worst * 10) / 10, levels: [...new Set(samples.map(s => s.level))], caps: [...new Set(samples.map(s => s.cap))] };
  saveTrace();
  assert.ok(samples.every(s => s && Number.isFinite(s.surfRight) && s.surfW > 0), 'the quota surface is on stage at every step');
  assert.ok(worst <= 1, 'the quota surface never extends beyond the pill bar while the window is dragged narrower: ' + JSON.stringify(samples.filter(s => s.surfRight - s.barRight > 1).map(s => [s.width, Math.round(s.surfRight - s.barRight), s.cap, s.level])));
});

});

test.describe('R2 browser remaining', { concurrency: CONCURRENCY }, () => {

/* 工具行形态：宿主自己的按钮不得被插件盒挤成图标（真实 Electron 4.2.1 隔离实例实录）。宿主的模式、模型选择按钮带粘性收放——
   被插件盒的旧宽度挤过就收成图标（真机：前导内容 158→60px、右侧按钮组 297→164px），余量回来才再展开；量余量时若照收拢后的占位算，
   宽帽就偏大（524px，按自然宽应是 294px），宿主从此展不回去、只剩图标。这一幕在插件没跑帧的时候发生（热更新换实例的间隙、页面
   不可见期间改了尺寸）：夹具里把插件的帧循环停 120ms、期间一步收窄，让宿主收成图标并粘住，再放插件回来。夹具用长标签变体
   （偏好 zcWideLabels）复刻这套收放（r2.html 的 data-zc-compact）。要求：插件回来之后宿主各项回到自然宽，宽帽等于额度关着时的余量。 */
test('R2 browser toolbar: the host\'s own toolbar items are never left squeezed into icons — after the plugin resumes, they regain their natural width and the box cap matches it', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const HOST = `(() => { const box = document.querySelector('[data-zu-kind]'); const trail = document.querySelector('.zc-trailing'); const r = el => Math.round(el.getBoundingClientRect().width * 10) / 10;
    /* host＝宿主自己的子项（插件挂进工具行的增强 chip 带 zu- 类名，不算） */
    return { lead: r(document.querySelector('.zc-leading-content')), host: [...trail.children].filter(el => el !== box && !el.closest('.zusage-root') && !/(^|\s)zu-/.test(String(el.className))).map(r), cap: box ? box.style.maxWidth : null,
      compact: document.querySelector('.zc-toolbar').getAttribute('data-zc-compact') === '1', flips: window.__zcCompact ? window.__zcCompact.flips : null }; })()`;
  const STALL_ON = `(() => { window.__r2Raf = window.__r2Raf || window.requestAnimationFrame; window.__r2Stalled = []; window.requestAnimationFrame = cb => { window.__r2Stalled.push(cb); return 0; }; return 1; })()`;
  const STALL_OFF = `(() => { window.requestAnimationFrame = window.__r2Raf; const q = window.__r2Stalled || []; window.__r2Stalled = []; q.forEach(cb => { try { cb(performance.now()); } catch (e) { } }); return q.length; })()`;
  /* 对照基线＝挂载后 1100px 稳态下宿主各项的宽度（插件对宿主按钮的增强已落位、宿主没被挤） */
  const WIDE = { zcWideLabels: '1' };
  await open(b, 'toolbar', { width: 1100, prefs: WIDE }); await push(b); await settle(b, 520);
  const natural = await ev(b, HOST);
  assert.ok(natural && natural.host.length >= 3 && !natural.compact, 'baseline at 1100px: the host toolbar is measurable and not compact: ' + JSON.stringify(natural));
  const out = { natural };
  for (const target of [900, 800, 700]) {
    for (const quotaOn of [false, true]) {
      await open(b, 'toolbar', { width: 1100, quotaOn, prefs: WIDE }); await push(b); await settle(b, 520);
      await ev(b, STALL_ON);
      await delay(60);   // 已经在排的那一帧先跑掉：之后插件的新帧才真的排进停滞队列（视口改宽时那一帧会先把宽帽跟上，真机上是这么露出破绽的）
      await setWidth(b, target);
      await delay(120);   // 期间只有宿主的收放脚本在跑（ResizeObserver，不靠 rAF）
      const squeezed = await ev(b, HOST);
      const resumed = await ev(b, STALL_OFF);
      await settle(b, 620);
      out[target + (quotaOn ? ':on' : ':off')] = { squeezed, resumed, after: await ev(b, HOST) };
    }
  }
  trace.notes.hostToolbar = out;
  saveTrace();
  assert.ok(out['900:on'].squeezed.compact || out['800:on'].squeezed.compact || out['700:on'].squeezed.compact, 'the scenario really squeezes the host: with the plugin stalled, the one-step narrowing drives the host toolbar into its compact (icon-only) state: ' + JSON.stringify([out['900:on'].squeezed, out['800:on'].squeezed, out['700:on'].squeezed]));
  for (const key of Object.keys(out)) {
    if (key === 'natural') continue;
    const s = out[key];
    assert.ok(s.resumed >= 1, key + ': the plugin resumed (its frame callback was delivered)');
    assert.ok(!s.after.compact, key + ': after the plugin resumed the host toolbar is back out of its compact (icon-only) state: ' + JSON.stringify(s));
    assert.ok(s.after.lead === natural.lead && s.after.host.every((w, i) => w === natural.host[i]), key + ': every host toolbar item regained its natural width: ' + JSON.stringify({ natural, after: s.after }));
  }
  for (const target of [900, 800]) assert.equal(out[target + ':on'].after.cap, out[target + ':off'].after.cap, target + 'px: the box cap with quota on equals the room with quota off');
});

/* 工具行形态的安全入口（规格「工具行形态」第三档）：连 ··· 都放不下时不得整组消失——要么改挂原生行，要么至少留 ···，17 个来源都可达。
   夹具的宿主按钮会自己收（见上一条用例），收完之后工具行放得下 ···；这里关掉它的收放（偏好 zcNoCompact），让工具行真的放不下。
   真机上宿主的按钮同样会自己收，所以「改挂原生行」只在不收的夹具上断言，真机上断言的是「不消失、都可达」。 */
test('R2 browser toolbar: when the toolbar has no room for even ··· the plugin never just disappears — it moves to the native row (or keeps the ··· entry) and every selected source stays reachable', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const TBB0 = `(() => [...document.querySelectorAll('.zc-toolbar .zc-btn')].map(el => Math.round(el.getBoundingClientRect().width * 10) / 10))()`;
  const STATE = `(() => { const box = document.querySelector('[data-zu-kind]'); const row = document.getElementById('hostRow'); return { kind: box ? box.getAttribute('data-zu-kind') : null, off: box ? box.getAttribute('data-zu-off') : null, min: box ? box.getAttribute('data-zu-min') : null,
    inRow: !!(box && row && row.contains(box)), moreVisible: !!document.querySelector('.zu-more[data-zu-visible="1"]') }; })()`;
  await open(b, 'toolbar', { width: 1100, prefs: { zcNoCompact: '1' } }); await push(b); await settle(b, 520);
  const naturalBtns = await ev(b, TBB0);
  const at = {};
  for (const w of [360, 300]) {
    await setWidth(b, w); await push(b); await settle(b, 620);
    const list = await openList(b);
    at[w] = Object.assign({ via: list.via, order: list.order.length }, await ev(b, STATE));
  }
  await setWidth(b, 1100); await push(b); await settle(b, 620);
  at.back = Object.assign({ via: (await openList(b)).via }, await ev(b, STATE));
  trace.notes.starve = at;
  saveTrace();
  for (const w of [360, 300]) {
    assert.ok(at[w].off !== '1', w + 'px: the plugin box is not hidden as a whole (the quota would be unreachable): ' + JSON.stringify(at[w]));
    assert.ok(at[w].kind === 'row' || at[w].moreVisible, w + 'px: the plugin either moved to the native status row or keeps at least the ··· entry: ' + JSON.stringify(at[w]));
    assert.equal(at[w].order, SEL.length, w + 'px: every selected source is reachable');
  }
  assert.ok(at[360].kind === 'row' && at[360].inRow, 'in the fixture (host buttons do not yield) the plugin is mounted in the native status row at 360px: ' + JSON.stringify(at[360]));
  assert.equal(at.back.kind, 'toolbar', 'back at 1100px the plugin returns to the toolbar: ' + JSON.stringify(at.back));
  assert.deepEqual(await ev(b, TBB0), naturalBtns, 'back at 1100px the host buttons have their natural widths');
});

/* 饿死之后不立刻回挂（真实 Electron 4.2.1 复核）：480px 工具行形态下插件饿死改挂原生行之后，头几拍的挂回判据量到的是「刚被挤过、
   还收着」的宿主——余量偏大，按它挂回工具行，宿主的模型选择就留在被收窄的状态（额度关着时 264.7px，开着 222.7px）。
   挂回要等饿死后至少 400ms（宿主按「盒不在」回稳）再判。夹具里把工具行直接置成紧凑态约 350ms 来模拟宿主迟到的收放。 */
test('R2 browser toolbar: after starving out of the toolbar the plugin does not jump back on a transiently compacted host — it returns only once the host has had time to settle', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const STATE = `(() => { const box = document.querySelector('[data-zu-kind]'); const row = document.getElementById('hostRow'); return { kind: box ? box.getAttribute('data-zu-kind') : null, inRow: !!(box && row && row.contains(box)), compact: document.querySelector('.zc-toolbar').getAttribute('data-zc-compact') === '1' }; })()`;
  await open(b, 'toolbar', { width: 1100, prefs: { zcNoCompact: '1' } }); await push(b); await settle(b, 520);   // 宿主按钮不让位：420px 才真的放不下
  await setWidth(b, 420); await push(b);   // 自然占位下余量约 37px：连 ··· 都放不下 → 饿死，改挂原生行
  let starved = null;
  for (let i = 0; i < 60; i++) { await delay(10); const s = await ev(b, STATE); if (s.kind === 'row' && s.inRow) { starved = s; break; } }
  assert.ok(starved, 'the plugin starves out of the toolbar at 420px: ' + JSON.stringify(await ev(b, STATE)));
  /* 宿主刚被挤过、还收着的样子：直接把夹具工具行置成紧凑态（样式照常生效；收放脚本已关、前导组此刻也很宽，没人会改它），约 350ms 后放开；
     这期间有一拍对账（限频窗 250ms 之后的补账）会跑挂回判据 */
  await ev(b, `(() => { document.querySelector('.zc-toolbar').setAttribute('data-zc-compact', '1'); return 1; })()`);
  const during = [];
  await ev(b, `window.__zuClockFreeze ? (window.__zuClockFreeze(true), 1) : 0`);
  try {
    for (const d of [10, 100, 100, 100]) { await b.advanceClock(d); await raf2(b); await push(b); during.push(await ev(b, STATE)); }
  } finally {
    await ev(b, `window.__zuClockFreeze ? (window.__zuClockFreeze(false), 1) : 0`);
  }
  await ev(b, `(() => { document.querySelector('.zc-toolbar').removeAttribute('data-zc-compact'); return 1; })()`);
  trace.notes.starveReturn = { starved, during, after: null, back: null };
  saveTrace();
  assert.ok(during.every(s => s.kind === 'row' && s.inRow), 'while the host is still in its transient compact state the plugin stays in the native row (a room measured on a compacted host is not a reason to go back): ' + JSON.stringify(during));
  await push(b); await settle(b, 700);
  const after = await ev(b, STATE);
  trace.notes.starveReturn.after = after; saveTrace();
  assert.ok(after.kind === 'row' && after.inRow && !after.compact, 'after the host settled (room about 37px, below the 96px return line) the plugin is still in the native row: ' + JSON.stringify(after));
  await setWidth(b, 1100); await push(b); await settle(b, 700);
  const back = await ev(b, STATE);
  trace.notes.starveReturn.back = back; saveTrace();
  assert.ok(back.kind === 'toolbar' && !back.inRow, 'back at 1100px the plugin returns to the toolbar: ' + JSON.stringify(back));
});

/* ---------- R2 复审补测（合并前第 1 轮多路审查的发现） ---------- */
/* 让帧回场：余量探测让本盒离场两帧等宿主回稳，回场时内联样式要原样恢复——原先没有用例断言「回场后盒真的画得出来」
   （去掉恢复 opacity 的那一行，几何、命中、点击全不变，套件 0 红）。首挂必经一次让帧；这里再让宿主占位变小一次，走第二遍。 */
test('R2 browser toolbar: after the room probe has let the host settle the box is back in the flow and fully paintable', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const BOX = `(() => { const box = document.querySelector('[data-zu-kind]'); if (!box) return null; const cs = getComputedStyle(box);
    return { w: Math.round(box.getBoundingClientRect().width), inlinePos: box.style.position, left: box.style.left, top: box.style.top, opacity: cs.opacity, pe: cs.pointerEvents }; })()`;
  const out = {};
  await open(b, 'toolbar', { width: 1100, prefs: { zcWideLabels: '1' } }); await push(b); await settle(b, 520);
  out.first = await ev(b, BOX);
  await setWidth(b, 800); await push(b); await settle(b, 620);   // 宿主占位变小（按钮收成图标）→ 余量探测再让一轮帧
  out.afterShrink = await ev(b, BOX);
  await setWidth(b, 1100); await push(b); await settle(b, 620);
  out.back = await ev(b, BOX);
  trace.notes.boxRestored = out; saveTrace();
  for (const key of Object.keys(out)) {
    const s = out[key];
    assert.ok(s && s.w > 0, key + ': the box is on stage');
    assert.equal(s.inlinePos, '', key + ': no inline position is left behind');
    assert.equal(s.opacity, '1', key + ': opacity is back to 1 (a box left at opacity 0 is invisible while geometry and hit tests stay unchanged)');
    assert.notEqual(s.pe, 'none', key + ': the box takes pointer input again');
  }
});

/* 可收缩宿主项的自然宽（真实几何下的单元断言）：裁剪盒排在第 31 个后代也要量到（原先只扫前 24 个后代）；绝对定位的裁剪盒
   （读屏专用文本）不是被压出来的，不计；自然宽不超过该项自己的 px 上限 */
test('R2 browser: quotaLeafNatural measures a clipped box anywhere below a shrinkable host item, skips absolutely positioned clip boxes and never exceeds the item’s own px max-width', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await open(b, 'row', { width: 1100 });
  const r = await ev(b, `(() => { const f = window.__zusageQuotaFns; if (!f || typeof f.quotaLeafNatural !== 'function') return { __err: 'quotaLeafNatural is not exposed' };
    const run = (n, css, max) => { const el = document.createElement('div'); el.style.cssText = 'flex-shrink:1;width:80px;' + (max ? 'max-width:' + max + 'px;' : '');
      for (let i = 0; i < n; i++) { const s = document.createElement('span'); s.style.display = 'inline-block'; s.textContent = 'plain'; el.appendChild(s); }   // 占位后代：各自成盒、能换行，容器自己不溢出
      const lab = document.createElement('span'); lab.style.cssText = css; lab.textContent = 'x'.repeat(100); el.appendChild(lab); document.body.appendChild(el);
      const out = { natural: f.quotaLeafNatural(el, getComputedStyle(el), 80), clip: lab.scrollWidth - lab.clientWidth }; el.remove(); return out; };
    const clipCss = 'display:block;width:40px;overflow:hidden;';
    return { shallow: run(0, clipCss), deep: run(30, clipCss), deepMax: run(30, clipCss, 100), absolute: run(0, 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);') }; })()`);
  assert.equal(r.__err, undefined, 'the helper is exposed through the test seam: ' + JSON.stringify(r));
  assert.ok(r.shallow.clip > 0, 'the clipped label really is clipped: ' + JSON.stringify(r));
  assert.equal(r.shallow.natural, 80 + r.shallow.clip, 'the width plus what the inner clip box lost');
  assert.equal(r.deep.natural, r.shallow.natural, 'a clip box that is the 31st descendant is measured too (the scan used to stop at 24): ' + JSON.stringify(r));
  assert.equal(r.deepMax.natural, 100, 'never above the item’s own px max-width');
  assert.equal(r.absolute.natural, 80, 'an absolutely positioned clip box (screen-reader-only text) is not a squeeze');
});

/* 触顶路径零后代查询（DOM 性能批）：自身缺口已把自然宽顶到该项的 px 上限时，不必再枚举后代——原来 querySelectorAll("*")
   先于循环内的短路执行，每次白扫一遍子树；返回值逐分支保持（含「w 已超过上限、自身缺口为零」原样返回 w 的分支） */
test('R2 browser: quotaLeafNatural skips the descendant scan once the item’s own deficit already reaches its px max-width, and returns exactly what it used to', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await open(b, 'row', { width: 1100 });
  const r = await ev(b, `(() => { const f = window.__zusageQuotaFns;
    // run(css, max, w, withLab)：w 是调用方传入的「外宽」（含左右外边距）——max-width 只钳内容盒，外边距能把 w 顶过上限
    const run = (css, max, w, withLab, kids) => { const el = document.createElement('div'); el.style.cssText = 'flex-shrink:1;width:80px;' + (max ? 'max-width:' + max + 'px;' : '') + css;
      for (let i = 0; i < (kids == null ? 12 : kids); i++) { const s = document.createElement('span'); s.style.display = 'inline-block'; s.textContent = kids == null ? 'plain' : 'ab'; el.appendChild(s); }
      if (withLab) { const lab = document.createElement('span'); lab.style.cssText = 'display:block;width:40px;overflow:hidden;'; lab.textContent = 'x'.repeat(100); el.appendChild(lab); }
      document.body.appendChild(el);
      let scans = 0; const qsa = el.querySelectorAll.bind(el); el.querySelectorAll = function (sel) { if (sel === '*') scans++; return qsa(sel); };
      const natural = f.quotaLeafNatural(el, getComputedStyle(el), w); const own = el.scrollWidth - el.clientWidth; el.remove(); return { natural, scans, own }; };
    return {
      // ① w（含外边距）已超过上限、自身缺口为零、没有会裁剪的后代：原样返回 w，且不该扫后代
      overNoDeficit: run('display:block;white-space:nowrap;margin:0 20px;', 60, 100, false, 1),
      // ② 自身就是裁剪盒（overflow hidden、内容超宽）：自身缺口 > 0，w + 缺口 ≥ 上限 → 钳在上限，后代里有裁剪盒也不必扫
      overOwnDeficit: run('display:block;white-space:nowrap;overflow:hidden;', 120, 80, true),
      // ③ 未触顶：后代照常全量扫（裁剪盒排在第 13 个后代也要量到）
      under: run('display:block;', 600, 80, true) }; })()`);
  assert.equal(r.__err, undefined, JSON.stringify(r));
  assert.equal(r.overNoDeficit.own, 0, '夹具：自身没有缺口');
  assert.equal(r.overNoDeficit.natural, 100, 'w 已超过上限且自身缺口为零：原样返回 w（与旧实现一致，不钳到 60）');
  assert.equal(r.overNoDeficit.scans, 0, '触顶：零后代查询（原实现先 querySelectorAll("*") 再在循环第一轮跳出）');
  assert.ok(r.overOwnDeficit.own > 0, '夹具：自身确实是裁剪盒 ' + r.overOwnDeficit.own);
  assert.equal(r.overOwnDeficit.natural, 120, '自身缺口把自然宽顶过上限：钳在上限');
  assert.equal(r.overOwnDeficit.scans, 0, '触顶：零后代查询');
  assert.ok(r.under.natural > 80, '未触顶：量到后代的裁剪缺口 ' + r.under.natural);
  assert.equal(r.under.scans, 1, '未触顶：后代恰扫一次');
});

/* 行态夹具里植入读屏专用文本（偏好 zcSrOnly）：额度组的选级必须与没有它时逐档相同——假缺口计入的话预算凭空变小、组白收一截 */
test('R2 browser row: screen-reader-only text inside a host capsule never changes the quota level (it is not a squeeze)', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const levels = {};
  for (const sr of [false, true]) {
    await open(b, 'row', { width: 1100, prefs: sr ? { zcSrOnly: '1' } : {} }); await push(b); await settle(b, 520);
    levels[sr ? 'with' : 'without'] = {};
    for (const w of [1100, 900, 800, 700, 660]) { await setWidth(b, w); await push(b); await settle(b, 620); levels[sr ? 'with' : 'without'][w] = (await read(b)).level; }
  }
  trace.notes.srOnly = levels; saveTrace();
  assert.ok(new Set(Object.values(levels.without)).size >= 2, 'the widths really span more than one level: ' + JSON.stringify(levels.without));
  assert.deepEqual(levels.with, levels.without, 'the level is the same with and without screen-reader-only text inside the goal capsule');
});

/* 饿死改挂／挂回要摘盒重挂：原先盒内的焦点随旧节点一起没了、甩回 body（键盘用户拖窗口可复现）。挂完交给新挂载里的 +N／··· */
test('R2 browser toolbar: starving out of the toolbar and coming back does not throw keyboard focus out of the plugin', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const STATE = `(() => { const box = document.querySelector('[data-zu-kind]'); const row = document.getElementById('hostRow'); const ae = document.activeElement;
    return { kind: box ? box.getAttribute('data-zu-kind') : null, inRow: !!(box && row && row.contains(box)), body: ae === document.body,
      inBar: !!(ae && ae.closest && ae.closest('.zusage-root')), what: ae && ae.className ? String(ae.className).slice(0, 40) : null }; })()`;
  const out = {};
  await open(b, 'toolbar', { width: 1100, prefs: { zcNoCompact: '1' } }); await push(b); await settle(b, 520);
  assert.equal(await ev(b, FOCUS_NEXT), true, 'focus placed on a visible source item in the toolbar box');
  await setWidth(b, 420); await push(b);   // 连 ··· 都放不下 → 饿死改挂原生行（盒被摘掉重挂）
  let starved = null;
  for (let i = 0; i < 80; i++) { await delay(10); const s = await ev(b, STATE); if (s.kind === 'row' && s.inRow) { starved = s; break; } }
  assert.ok(starved, 'the plugin starves out of the toolbar at 420px');
  await settle(b, 1000); out.starved = await ev(b, STATE);   // 改挂时记下的那笔「欠焦」只盯约 800ms：等它过期，挂回这一段就得靠挂回时自己记的那一笔
  await setWidth(b, 1100); await push(b); await settle(b, 700); out.back = await ev(b, STATE);
  trace.notes.focusStarve = out; saveTrace();
  for (const key of Object.keys(out)) {
    assert.equal(out[key].body, false, key + ': focus is not thrown to <body> by the remount: ' + JSON.stringify(out[key]));
    assert.equal(out[key].inBar, true, key + ': focus stays inside the plugin bar: ' + JSON.stringify(out[key]));
  }
});

/* 单来源从 +N 档回展成直显（工具行形态 700px 只放得下 +N，放宽后直显）：原先聚焦的 +N 节点被重写替换，又没有画得出来的
   +N／··· 可接——焦点仍要留在额度面上（原先这条路径不动作、焦点落 body） */
test('R2 browser toolbar: when +N gives way to the directly shown source, a focused +N hands focus to the quota face', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const ST = `(() => { const ae = document.activeElement; const s = ${SURF}; const d = window.__zusageQuotaFns && window.__zusageQuotaFns.quotaBarDebug ? window.__zusageQuotaFns.quotaBarDebug() : null;
    return { body: ae === document.body, inCell: !!(ae && s && s.contains(ae)), what: ae && ae.className ? String(ae.className).slice(0, 30) : null, plus: !!(s && s.querySelector('.zu-qmore')), items: s ? s.querySelectorAll('.zu-qitem').length : 0, level: d ? d.level : null }; })()`;
  await open(b, 'toolbar', { width: 700, prefs: { 'zusage3.quotaPinnedSources': '["vendor:alpha"]' } }); await push(b); await settle(b, 520);   // 开关开、单一已选来源＝面上一个来源
  const before = await ev(b, ST);
  assert.ok(before.plus && !before.items, 'at 700px only +N is shown: ' + JSON.stringify(before));
  assert.equal(await ev(b, `(() => { const m = ${SURF}.querySelector('.zu-qmore'); if (!m) return false; m.focus(); return document.activeElement === m; })()`), true, 'focus placed on +N');
  await setWidth(b, 1100); await push(b); await settle(b, 620);
  const after = await ev(b, ST);
  trace.notes.focusPlusToItem = { before, after }; saveTrace();
  assert.ok(after.items === 1 && !after.plus, 'at 1100px the single source is shown directly and +N is gone: ' + JSON.stringify(after));
  assert.equal(after.body, false, 'focus is not thrown to <body> when the focused +N node is replaced: ' + JSON.stringify(after));
  assert.equal(after.inCell, true, 'focus stays on the quota face: ' + JSON.stringify(after));
});

/* ··· 收起时焦点若在它上面（全部回展时 ··· 消失）：原先直接甩回 body——现在交给盒里还画得出来的东西（额度 +N 优先） */
test('R2 browser toolbar: when ··· goes away while it holds focus, focus stays inside the plugin', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const ST = `(() => { const ae = document.activeElement; const box = document.querySelector('[data-zu-kind]'); const more = document.querySelector('.zu-more');
    return { body: ae === document.body, inBar: !!(ae && ae.closest && ae.closest('.zusage-root')), isMore: !!(ae && ae.matches('.zu-more')), what: ae && ae.className ? String(ae.className).slice(0, 30) : null,
      moreShown: !!(more && more.getAttribute('data-zu-visible') === '1'), folded: document.querySelectorAll('.it[data-zu-folded="1"]').length, kind: box ? box.getAttribute('data-zu-kind') : null }; })()`;
  await open(b, 'toolbar', { width: 700 }); await push(b); await settle(b, 520);
  const before = await ev(b, ST);
  assert.ok(before.moreShown && before.folded > 0, 'at 700px cells are folded and ··· is shown: ' + JSON.stringify(before));
  assert.equal(await ev(b, `(() => { const m = document.querySelector('.zu-more'); if (!m || !m.getBoundingClientRect().width) return false; m.focus(); return document.activeElement === m; })()`), true, 'focus placed on ···');
  await setWidth(b, 1100); await push(b); await settle(b, 700);
  const after = await ev(b, ST);
  trace.notes.focusMoreHidden = { before, after }; saveTrace();
  assert.ok(!after.moreShown && after.folded === 0, 'at 1100px every cell is back and ··· is gone: ' + JSON.stringify(after));
  assert.equal(after.body, false, 'focus is not thrown to <body> when ··· disappears under it: ' + JSON.stringify(after));
  assert.equal(after.inBar, true, 'focus stays inside the plugin: ' + JSON.stringify(after));
});

/* 让帧的结算量不到时，之前采信的读数要作废（csRoomMemo 清空）：下一帧重新走完整的让帧，而不是拿旧读数直接放行。
   页面侧逐帧采样（在插件的帧回调之后跑）：第一次看到盒离场就把整条工具行藏起来（这一轮让帧的结算量不到）并让宿主回到自然占位；
   盒回场后的下一帧放回工具行，之后数「回场之后又离场的帧数」——作废了就会再让两帧，没作废就是 0 */
test('R2 browser toolbar: when the measurement at the end of a settle fails the earlier reading is discarded — the next reading goes through a full settle again', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t, { virtualClock: false });
  const SAMPLER = `(() => { const S = window.__r2Settle = { hid: false, restored: false, oofBefore: 0, oofAfter: 0 }; const tb = document.querySelector('.zc-toolbar');
    const tick = () => { const box = document.querySelector('[data-zu-kind]'); const out = !!(box && box.style.position === 'absolute');
      if (out) { if (S.restored) S.oofAfter++; else S.oofBefore++; if (!S.hid) { S.hid = true; tb.style.display = 'none'; tb.removeAttribute('data-zc-compact'); } }
      else if (S.hid && !S.restored) { S.restored = true; tb.style.display = ''; }
      window.requestAnimationFrame(tick); };
    window.requestAnimationFrame(tick); return 1; })()`;
  await open(b, 'toolbar', { width: 1100, prefs: { zcNoCompact: '1' } }); await push(b); await settle(b, 520);
  await ev(b, SAMPLER);
  await ev(b, `(() => { document.querySelector('.zc-toolbar').setAttribute('data-zc-compact', '1'); return 1; })()`);   // 宿主占位变小 → 余量探测让一轮帧
  await push(b); await settle(b, 900);
  const S = await ev(b, 'window.__r2Settle');
  const after = await ev(b, `(() => { const box = document.querySelector('[data-zu-kind]'); return { kind: box ? box.getAttribute('data-zu-kind') : null, cap: box ? box.style.maxWidth : null, pos: box ? box.style.position : null, tb: document.querySelector('.zc-toolbar').style.display }; })()`);
  trace.notes.settleFail = { S, after }; saveTrace();
  assert.ok(S.hid && S.restored && S.oofBefore >= 1, 'the scenario ran: the settle frames were seen, the toolbar was hidden for the settling measurement and restored: ' + JSON.stringify(S));
  assert.ok(S.oofAfter >= 2, 'after the failed measurement the next reading goes through a full settle again (the stale reading was discarded): ' + JSON.stringify(S));
  assert.equal(after.pos, '', 'the box ends back in the flow'); assert.equal(after.tb, '', 'the toolbar is visible again');
  assert.equal(after.kind, 'toolbar', 'still mounted in the toolbar');
});

/* 行态折叠前先把 ··· 同步出来再量（··· 首次出现要预留它的真实宽度）：折点宽度上，尺寸信号帧当拍行里就不得有横滚溢出——
   原先的用例都等稳定后才断言，抓不到「首拍少折一格、下一拍自愈」 */
test('R2 browser row: at a fold width the row has no horizontal overflow on the very beat the resize is handled', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const OV = `(() => { const row = document.getElementById('hostRow'); const more = document.querySelector('.zu-more'); const folded = document.querySelectorAll('.it[data-zu-folded="1"]').length;
    return { ov: row ? row.scrollWidth - row.clientWidth : null, more: !!(more && more.getAttribute('data-zu-visible') === '1'), folded, count: more && more.querySelector('.zu-more-count') ? more.querySelector('.zu-more-count').textContent : null }; })()`;
  const raf4 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))))');
  const out = {};
  await open(b, 'row', { width: 1100 }); await push(b); await settle(b, 520);
  for (const w of [700, 660, 641]) {
    await setWidth(b, 1100); await push(b); await settle(b, 620);   // 从宽处出发：··· 还没显示
    await setWidth(b, w); await push(b); await raf4(b);   // 尺寸信号帧当拍（远在 250ms 对账窗之前）
    const beat = await ev(b, OV);
    await settle(b, 620);
    out[w] = { beat, settled: await ev(b, OV) };
  }
  trace.notes.foldBeat = out; saveTrace();
  for (const w of Object.keys(out)) {
    assert.ok(out[w].settled.folded > 0, w + 'px: the scenario really folds cells: ' + JSON.stringify(out[w]));
    assert.ok(out[w].beat.ov <= 1, w + 'px: no horizontal overflow on the beat the resize was handled (the ··· button is accounted for before cells are folded): ' + JSON.stringify(out[w]));
    if (out[w].beat.more) assert.equal(out[w].beat.count, String(out[w].beat.folded), w + 'px: the ··· count matches the folded cells on the beat');
  }
});

/* ---------- Q31 宿主重建：每个可用输入框只挂一次、与宿主原生 Banner 共存、无重影 ---------- */
test('Q31 host rebuilds of the composer: the quota mount comes back exactly once, is live again (follows new data), never duplicates, and leaves the host-native quota banner untouched', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await open(b, 'pill', { width: 1100, prefs: { 'zusage3.quotaDisplay': 'inline' } });
  /* Q31 专测工具栏 chip：给这个夹具映射一个当前供应商（基线其余部分无当前映射） */
  await b.evaluate(`(() => { document.querySelector('[data-testid="v4-model-config"]').setAttribute('data-provider', 'alpha'); return 1; })()`);
  await push(b, frameOf(SOURCES, { provider: 'alpha', byProvider: { alpha: IDS[0] } }));
  await b.waitFor(`(() => { const c = document.querySelector('#pane .zu-quota'); return !!c && !!c.__zuQ; })()`, 'live quota chip did not mount in the composer', 300);
  /* 宿主自己的原生额度 Banner（只读路径的那一块）：插件不得动它 */
  await b.evaluate(`(() => { const bn = document.createElement('div'); bn.id = 'zcNativeBanner'; bn.setAttribute('role', 'alert'); bn.textContent = 'HOST-NATIVE-BANNER'; document.getElementById('pane').insertBefore(bn, document.getElementById('pane').firstChild); return 1; })()`);
  const STATE = `(() => { const panes = document.querySelectorAll('[data-testid^="v4-session-pane-"]').length, all = cls => document.querySelectorAll(cls).length;
    const chip = document.querySelector('#pane .zu-quota'), bn = document.querySelector('#zcNativeBanner');
    return { panes, chips: all('.zu-quota'), chipLive: !!(chip && chip.__zuQ), chipText: chip ? (chip.textContent || '').replace(/\\s+/g, ' ').slice(0, 60) : null,
      bars: all('.zusage-root'), banner: bn ? bn.textContent + '/' + bn.getAttribute('role') + '/' + (bn.closest('[data-testid^="v4-session-pane-"]') ? 'in-pane' : 'orphan') : 'missing' }; })()`;
  const expect = [1, 1, true, 1, 'HOST-NATIVE-BANNER/alert/in-pane'];
  const shape = st => [st.panes, st.chips, st.chipLive, st.bars, st.banner];
  const s0 = await ev(b, STATE);
  assert.deepEqual(shape(s0), expect, 'one pane, one live chip, one bar, banner in place: ' + JSON.stringify(s0));
  /* 宿主重建（React 把整个输入框子树换掉）连做 5 次：每次稳定后仍是恰好一个 chip、一条状态条，chip 重新是活的（推新数据它会跟着变） */
  for (let i = 0; i < 5; i++) {
    await b.evaluate(`(() => { const p = document.getElementById('pane'); p.replaceWith(p.cloneNode(true)); return 1; })()`);
    await push(b, frameOf(withPct(SOURCES, 33 + i), { provider: 'alpha', byProvider: { alpha: IDS[0] } }));
    await b.waitFor(`(() => { const c = document.querySelector('#pane .zu-quota'); return !!c && !!c.__zuQ && document.querySelectorAll('.zusage-root').length === 1 && document.querySelectorAll('.zu-quota').length === 1; })()`, 'after rebuild #' + (i + 1) + ' exactly one live chip and one bar again', 600);
    await b.waitFor(`(() => { const c = document.querySelector('#pane .zu-quota'); return !!c && (c.textContent || '').includes('${33 + i}%'); })()`, 'the re-mounted chip follows new data after rebuild #' + (i + 1), 300);
    await settle(b, 400);
    const st = await ev(b, STATE);
    assert.deepEqual(shape(st), expect, 'rebuild #' + (i + 1) + ': ' + JSON.stringify(st));
  }
  /* 输入框整个离场：chip 与状态条跟着走；回来后重新且只挂一个 */
  await b.evaluate(`(() => { window.__paneTpl = document.getElementById('pane').cloneNode(true); document.getElementById('pane').remove(); return 1; })()`);
  await push(b); await settle(b, 600);
  const gone = await ev(b, `(() => ({ chips: document.querySelectorAll('.zu-quota').length, barsShown: [...document.querySelectorAll('.zusage-root')].filter(x => x.getBoundingClientRect().width > 0).length }))()`);
  /* 排序卡开关开着时状态条格独立于输入框：chip 必须消失，状态条带着格留在原地是正确行为 */
  assert.equal(gone.chips, 0, 'with no composer on stage the chip is gone (the status-bar cell is composer-independent): ' + JSON.stringify(gone));
  await b.evaluate(`(() => { document.body.appendChild(window.__paneTpl); return 1; })()`);
  await push(b, frameOf(withPct(SOURCES, 44), { provider: 'alpha', byProvider: { alpha: IDS[0] } }));
  await b.waitFor(`(() => { const c = document.querySelector('#pane .zu-quota'); return !!c && !!c.__zuQ && (c.textContent || '').includes('44%') && document.querySelectorAll('.zu-quota').length === 1; })()`, 'the composer is back with exactly one live chip', 600);
  await settle(b, 400);
  const back = await ev(b, STATE);
  assert.deepEqual(shape(back), expect, 'back on stage: ' + JSON.stringify(back));
  assert.equal(await ev(b, 'window.__r2ConsoleErr || 0'), 0, 'no console errors across the rebuilds');
  trace.notes.q31 = { initial: s0, gone, back, rebuilds: 5 };
  saveTrace();
});

/* ---------- D17：浅 / 深色截图与可交互区域对照（隔离浏览器里对生产产物实拍；真机截图另记） ---------- */
test('R2 screenshots: dark / light × four layouts — face and open list, every interactive region hit-tested', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const dir = path.join(OUT_DIR, 'shots');
  fs.mkdirSync(dir, { recursive: true });
  const shots = {};
  const HIT = sel => `(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})]; return els.map(el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null;
    const g = document.querySelector('.zusage-quota-tip .zu-qt-group'), pr = g ? g.getBoundingClientRect() : null; const inPanel = !el.closest('.zusage-quota-tip') || !!(pr && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1);   // 清单区限高内滚：只对滚入可视区的行做命中
    const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { what: el.getAttribute('data-zusage-src') || el.getAttribute('data-zusage-refresh') || el.getAttribute('data-zusage-detail') || el.getAttribute('data-status-capsule') || el.getAttribute('data-testid') || 'more', rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], inPanel, hit: !!(h && (h === el || el.contains(h))) }; }).filter(Boolean); })()`;
  for (const theme of ['dark', 'light']) for (const layout of LAYOUTS) {
    await open(b, layout, { width: 1100, theme });
    const shot = async name => { const res = await b.call('Page.captureScreenshot', { format: 'png' }); const file = theme + '-' + layout + '-' + name + '.png'; fs.writeFileSync(path.join(dir, file), Buffer.from(res.data, 'base64')); return file; };
    const faceFile = await shot('face');
    const face = await ev(b, HIT('.it.zu-qbar .zu-qitem, .it.zu-qbar .zu-qmore, [data-status-capsule], [data-testid="chat-context-usage-trigger"], [data-testid="chat-model-select-trigger"], [data-testid="chat-send-button"]'));
    /* 打开完整清单（有 +N 点 +N；全部直显时点面上空白），拍面板，逐行 ↻ / 名称按钮做命中 */
    const r0 = await read(b);
    assert.ok(r0.hidden > 0, layout + ' at 1100px still has hidden sources behind +N');
    await mouseClick(b, await center(b, `${SURF}.querySelector('.zu-qmore')`));
    await b.waitFor(TIP_OPEN, 'list did not open for the screenshot', 160);
    const listFile = await shot('list');
    const list = await ev(b, HIT('.zusage-quota-tip [data-zusage-refresh], .zusage-quota-tip [data-zusage-detail]'));
    await closeTip(b);
    const faceMiss = face.filter(x => !x.hit), listMiss = list.filter(x => x.inPanel && !x.hit);
    shots[theme + '/' + layout] = { face: faceFile, list: listFile, faceRegions: face, listRegions: list.length, listInPanel: list.filter(x => x.inPanel).length };
    assert.deepEqual(faceMiss, [], theme + '/' + layout + ': every visible source item, +N and native control hits itself: ' + JSON.stringify(faceMiss));
    assert.deepEqual(listMiss, [], theme + '/' + layout + ': every refresh / name button inside the visible part of the list hits itself: ' + JSON.stringify(listMiss));
    assert.ok(list.some(x => x.inPanel), theme + '/' + layout + ': the list shows rows');
  }
  trace.notes.shots = Object.fromEntries(Object.entries(shots).map(([k, v]) => [k, { face: v.face, list: v.list, faceRegions: v.faceRegions.length, listRegions: v.listRegions, listInPanel: v.listInPanel }]));
  saveTrace();
});

});

/* ---------- 汇总：整份 trace 过工作包的 verify（或镜像断言）---------- */
test('R2 browser: the full trace passes the package verifier (verify-r2.cjs) or its in-file mirror', { skip: skipReason }, async (t) => {
  if (!trace.frames.length) { t.skip('geometry matrix did not run in this process'); return; }
  const slim = JSON.parse(JSON.stringify(slimOf(trace)));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'trace.json'), JSON.stringify(slim, null, 1));
  /* 包内 verify-r2.cjs 的 float 一项按旧的「多来源浮窗」口径写（期望刷第二块）；浮窗已恒为单源，那一项不再适用，以文件内镜像为准 */
  if (pkgVerify) pkgVerify.verify(JSON.parse(JSON.stringify(slim)));
  mirrorVerify(JSON.parse(JSON.stringify(slim)));
});
