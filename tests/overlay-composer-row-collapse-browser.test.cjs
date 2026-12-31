const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { skipReason, delay } = require('./helpers/quota-model-usage-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const pool = createBrowserPool();
test.after(() => pool.closeAll());

/* v915 ZCode 4.2.4 适配——隔离浏览器夹具（系统 headless Chrome + CDP，范式同 overlay-quota-multi-source-r2-browser）。
 * 页面＝tests/fixtures/composer-row-collapse/row.html：真实 turn-stats.js + overlay.js + 复刻 ZCode 4.2.4 的 composer 结构——
 * 状态胶囊行装在折叠容器里（宿主工具类在 @layer utilities：h-0 + overflow-y-clip，:has([data-status-capsule]:not([inert]) 才 h-12）。
 * 这里量 VM 假 DOM 量不了的东西：层叠本身（插件样式表未分层，压过 utilities 里的 h-0）与裁切后的真实命中——
 * 新会话（没有原生胶囊）里插件行态胶囊必须把容器撑到 48px、格心 elementFromPoint 命中自己；盒摘走／极窄整组 off／
 * 条被内联 display:none 收起时容器回落宿主自己的 0。探针只在测试代码里，不进生产产物。隔离浏览器不替代真机验收。 */

const fixtureUrl = pathToFileURL(path.join(__dirname, 'fixtures', 'composer-row-collapse', 'row.html')).href;
const NOW = 1790000000000;
const PROVIDER = 'account:bigmodel-individual-coding-plan';
/* 合成一帧（与 pill-theme-fixture 同口径）：行态面上有速度／本轮／窗口等格可量 */
const FRAME = {
  remote_evidence: false, not_local: [], today: { total: 582500, input: 500000, output: 82500, requests: 9 },
  recent: [{ sid: 'sid_a', workspace_identity: '', total: 582500, input: 500000, output: 82500,
    cache_read: 250000, requests: 9, turns: 3, ctx: 63400, context_window: 200000, last_at: NOW, ctx_exc: 0,
    last_turn: { total: 125000, input: 100000, output: 25000, cache_read: 50000, requests: 3, duration_ms: 9000, avg_duration_ms: 3500, avg_ttft_ms: 700 },
    last: { tps: 92, duration_ms: 3500, ttft_ms: 700, provider_id: PROVIDER, model: 'GLM-test' },
    tools: { total: 3, errors: 0, list: [] } }],
  quota: { status: 'ok', providerId: PROVIDER, stale: false, error: '',
    windows: { fiveHour: { percent: 26, resetsAt: null, details: [] }, weekly: { percent: 12, resetsAt: null, details: [] } }, tools: { used: 48, total: 4000 } },
};
const ROW_PREFS = { 'zusage3.theme': 'pill', 'zusage3.csLayout': 'auto' };   // 药丸样式 + 并入状态胶囊行（csWanted）

/* 值类表达式一律经 JSON 往返：DOM 引用不会被 CDP 按值序列化 */
async function ev(b, expr) {
  const s = await b.evaluate(`(() => { let v; try { v = (${expr}); } catch (e) { return JSON.stringify({ __err: String((e && e.message) || e) }); }
    try { return JSON.stringify(v === undefined ? null : v); } catch (e) { return JSON.stringify({ __unserializable: Object.prototype.toString.call(v) }); } })()`);
  return JSON.parse(s);
}
const FOLD_H = `getComputedStyle(document.getElementById('fold')).height`;
const READ = `(() => {
  const fold = document.getElementById('fold'), row = document.getElementById('hostRow'), surf = document.querySelector('.chat-composer-input-surface');
  const fr = fold.getBoundingClientRect(), sr = surf.getBoundingClientRect();
  const box = document.querySelector('[data-raxbox-composer-status]');
  const bar = document.querySelector('.zusage-root');
  const probe = el => {
    const r = el.getBoundingClientRect();
    const hit = r.width > 0.5 && r.height > 0.5 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height,
      hitSelf: !!(hit && (hit === el || el.contains(hit))), hitTag: hit ? (hit.closest('.zusage-root') ? 'plugin' : hit.closest('[data-status-capsule]') ? 'host-capsule' : hit.tagName) : null };
  };
  const cells = [...document.querySelectorAll('[data-raxbox-composer-status] .zu-main > .it, [data-raxbox-composer-status] .zu-gear')]
    .map(el => Object.assign({ key: el.getAttribute('data-zu-key') || 'gear', folded: el.getAttribute('data-zu-folded') === '1' }, probe(el)));
  const cap = document.getElementById('zcCap');
  return { foldH: getComputedStyle(fold).height, foldOverflowY: getComputedStyle(fold).overflowY, foldTop: fr.top, foldBottom: fr.bottom,
    surfTop: sr.top, surfH: sr.height,
    box: !!box, boxInRow: !!box && box.parentElement === row, kind: box ? box.getAttribute('data-zu-kind') : null, off: box ? box.getAttribute('data-zu-off') : null,
    barDisplay: bar ? bar.style.display : null, barInRow: !!bar && !!bar.closest('#hostRow'),
    cells, cap: !cap ? null : Object.assign({ inert: cap.hasAttribute('inert') }, probe(cap)),
    errors: window.__zcConsoleErr || 0 };
})()`;
/* 有界等待：折叠容器高度连续 3 拍不变即返回（宿主 220ms 高度过渡、挂载对账都要走完），至多数秒 */
async function settledHeight(b, budgetMs = 4000) {
  let last = null, stable = 0;
  for (const t0 = Date.now(); Date.now() - t0 < budgetMs;) {
    const h = await b.evaluate(FOLD_H);
    if (h === last) { if (++stable >= 3) return h; } else stable = 0;
    last = h;
    await delay(40);
  }
  return last;
}
async function open(t, { prefs = {}, caps = 0 } = {}) {
  const b = await pool.acquire(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false });
  await b.setInitPrefs(Object.assign({ 'zusage3.lang': 'zh', 'zusage3.tipHoverMs': '0' }, prefs), fixtureUrl);
  await b.call('Page.navigate', { url: fixtureUrl + '?fixture=1&theme=dark&caps=' + caps + '&case=' + Math.random().toString(36).slice(2) });
  await b.waitFor('document.readyState === "complete" && document.title === "row-ready"', 'fixture page not ready', 600);
  await b.evaluate(`(() => { window.__zusageUpdate(${JSON.stringify(FRAME)}); return 1; })()`);
  return b;
}
const mountedInRow = b => b.waitFor(`(() => { const box = document.querySelector('[data-raxbox-composer-status]'); return !!(box && box.parentElement === document.getElementById('hostRow') &&
  document.querySelector('.zusage-root') && document.querySelector('.zusage-root').closest('#hostRow')); })()`, 'plugin box did not mount into the native status row', 400);

test('v915 4.2.4 fold: a new session with no native capsule — the plugin row opens the collapsed wrapper to 48px and every capsule is inside it and hit-testable', { skip: skipReason }, async (t) => {
  const b = await open(t, { prefs: ROW_PREFS });
  await mountedInRow(b);
  const h = await settledHeight(b);
  const r = await ev(b, READ);
  assert.equal(h, '48px', 'the wrapper is opened to the host height (unlayered plugin rule beats the utilities h-0)');
  assert.ok(r.boxInRow && r.kind === 'row' && r.barInRow, `plugin box mounted in row mode: ${JSON.stringify({ boxInRow: r.boxInRow, kind: r.kind, barInRow: r.barInRow })}`);
  assert.equal(r.foldOverflowY, 'clip', 'fixture keeps the host clip');
  const shown = r.cells.filter(c => !c.folded && c.w > 0.5);
  assert.ok(shown.length >= 2, `several capsules rendered: ${JSON.stringify(r.cells.map(c => [c.key, c.w, c.folded]))}`);
  for (const c of shown) {
    assert.ok(c.top >= r.foldTop - 0.5 && c.bottom <= r.foldBottom + 0.5, `${c.key} lies inside the wrapper box (top ${c.top}..${c.bottom} vs fold ${r.foldTop}..${r.foldBottom})`);
    assert.ok(c.hitSelf, `${c.key} center hit-tests to the plugin (got ${c.hitTag}) — not clipped, not covered by the input surface`);
  }
  assert.ok(Math.abs(r.surfTop - r.foldBottom) < 0.5, `the input surface sits directly below the opened wrapper (surfTop ${r.surfTop}, foldBottom ${r.foldBottom})`);
  assert.equal(r.cap, null, 'new session: no native capsule in the row');
  assert.equal(r.errors, 0, 'no console errors');
});

test('v915 4.2.4 fold: the wrapper follows the plugin\'s own visibility — inline display:none (hideBar), data-zu-off and box removal hand height back to the host (0)', { skip: skipReason }, async (t) => {
  const b = await open(t, { prefs: ROW_PREFS });
  await mountedInRow(b);
  assert.equal(await settledHeight(b), '48px', 'opened while the plugin row is shown');
  /* 以下三步都要「改完同步读数」：宿主 220ms 高度过渡会读到过渡态，夹具的 zc-no-anim 关掉它（只关过渡，不动层叠） */
  await b.evaluate('(() => { document.documentElement.classList.add("zc-no-anim"); return 1; })()');
  const hidden = await b.evaluate(`(() => { const bar = document.querySelector('.zusage-root'); if (bar.style.display !== 'contents') throw new Error('precondition: row-mode bar is display:contents, got ' + bar.style.display);
    bar.style.display = 'none'; return ${FOLD_H}; })()`);   // hideBar 的写点形态：行态盒留在行里、条内联收起
  assert.equal(hidden, '0px', 'bar hidden by inline display:none → wrapper collapses (no empty 48px band under a modal)');
  const shown = await b.evaluate(`(() => { document.querySelector('.zusage-root').style.display = 'contents'; return ${FOLD_H}; })()`);
  assert.equal(shown, '48px', 'bar shown again → wrapper reopens');
  const off = await b.evaluate(`(() => { document.querySelector('[data-raxbox-composer-status]').setAttribute('data-zu-off', '1'); return ${FOLD_H}; })()`);   // 极窄整组让位
  assert.equal(off, '0px', 'whole group off → wrapper collapses');
  await b.evaluate(`(() => { document.querySelector('[data-raxbox-composer-status]').removeAttribute('data-zu-off'); return 1; })()`);
  assert.equal(await b.evaluate(FOLD_H), '48px', 'group back → wrapper reopens');
  const gone = await b.evaluate(`(() => { document.querySelector('[data-raxbox-composer-status]').remove(); return ${FOLD_H}; })()`);   // 切形态/精简档：盒摘走
  assert.equal(gone, '0px', 'box removed → the host h-0 is back on its own');
});

test('v915 4.2.4 fold (host baseline, plugin not in the row): the wrapper obeys only the host rule — 0 on a new session, 48 with a non-inert native capsule, 0 again while it is inert', { skip: skipReason }, async (t) => {
  const b = await open(t, { prefs: { 'zusage3.theme': 'default' } });
  await b.waitFor(`!!document.querySelector('.zusage-root') && !document.querySelector('[data-raxbox-composer-status]')`, 'default theme mounts the bar outside the status row', 400);
  assert.equal(await settledHeight(b), '0px', 'new session without the plugin row: wrapper stays collapsed');
  await b.evaluate('(() => { document.documentElement.classList.add("zc-no-anim"); return 1; })()');
  assert.equal(await b.evaluate(`(() => { window.__zcCap(true); return ${FOLD_H}; })()`), '48px', 'host capsule present → host rule opens the wrapper');
  assert.equal(await b.evaluate(`(() => { document.getElementById('zcCap').setAttribute('inert', ''); return ${FOLD_H}; })()`), '0px', 'inert capsule does not count');
  assert.equal(await b.evaluate(`(() => { document.getElementById('zcCap').removeAttribute('inert'); return ${FOLD_H}; })()`), '48px', 'interactive again → open');
  assert.equal(await b.evaluate(`(() => { window.__zcCap(false); return ${FOLD_H}; })()`), '0px', 'capsule gone (all todos done / diff committed) → collapsed again');
});

test('v915 4.2.4 fold: with a native capsule present the plugin shares the opened row — host capsule and plugin cells are all hit-testable and do not overlap', { skip: skipReason }, async (t) => {
  const b = await open(t, { prefs: ROW_PREFS, caps: 1 });
  await mountedInRow(b);
  assert.equal(await settledHeight(b), '48px');
  const r = await ev(b, READ);
  assert.ok(r.cap && !r.cap.inert, 'host capsule is in the row and interactive');
  assert.ok(r.cap.hitSelf && r.cap.hitTag === 'host-capsule', `host capsule center hit-tests to the host capsule (got ${r.cap.hitTag})`);
  const shown = r.cells.filter(c => !c.folded && c.w > 0.5);
  assert.ok(shown.length >= 2, `plugin capsules rendered beside the host capsule: ${JSON.stringify(r.cells.map(c => [c.key, c.w]))}`);
  for (const c of shown) {
    assert.ok(c.hitSelf, `${c.key} center hit-tests to the plugin (got ${c.hitTag})`);
    assert.ok(c.right <= r.cap.left + 0.5 || r.cap.right <= c.left + 0.5, `${c.key} does not overlap the host capsule`);
  }
  assert.equal(r.errors, 0, 'no console errors');
});
