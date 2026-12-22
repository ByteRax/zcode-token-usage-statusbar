const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skipReason, open } = require('./helpers/quota-model-usage-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');
const delay = ms => new Promise(r => setTimeout(r, ms));
const CONCURRENCY = Math.max(1, Math.min(4, ((os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2)));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());
/* A09a P6 定向 CDP 断言（P6 视觉与黑盒验收 §3.3）：包内合同 geometry 键与 interaction_assertions 逐条
 * PASS/FAIL + 实测值，结果经 MU_CONTRACT_EVIDENCE 环境变量落 contract-assertions.json。
 * 页面 = tests/fixtures/quota-model-usage/actual.html（真实 turn-stats.js + overlay.js 生产渲染路径）；
 * 开门用页内 mouseenter 派发（本页是普通 DOM tooltip，与 tests/overlay-quota-model-usage-browser.test.cjs
 * hoverChipToTip 同款）；指针类行为用 CDP Input 真实鼠标。无 Chrome 显式 skip。 */
const CON = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'aqe-design', 'quota-model-usage-contract.json'), 'utf8'));
const RESULTS = [];
function rec(id, contractKey, scenario, expected, actual, pass) {
  RESULTS.push({ id, contract_key: contractKey, scenario, expected, actual, pass: !!pass });
}

async function moveMouse(b, x, y, steps = 1) {
  for (let i = 1; i <= steps; i++) {
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0, pointerType: 'mouse' });
    await delay(20);
  }
}
async function clickAt(b, x, y) {
  await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await delay(60);
}
async function hoverChipToTip(b) {
  await b.evaluate(`(() => { const c = document.querySelector('.zu-quota'); if (!c) throw new Error('chip missing');
    c.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); })()`);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'mu tip did not open');
}
async function waitNumbers(b) {
  await b.waitFor(`document.querySelector('[data-qi-f="total"]') && document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'response numbers did not land', 200);
}

const GEO = CON.geometry;

test.describe('quota-model-usage contract', { concurrency: CONCURRENCY }, () => {

test('geometry keys: width/edges/columns/overflow/nonzero/tabs/tabular-nums/tab-weight (470 regular)', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const g = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const r = tip.getBoundingClientRect();
    const metrics = tip.querySelector('.qt-mu-metrics');
    const tabs = [...tip.querySelectorAll('.qt-mu-tab')];
    const rail = tip.querySelector('.qt-mu-tabs');
    const cells = [...tip.querySelectorAll('.qt-mu-m')].map(e => { const c = e.getBoundingClientRect(); return [c.width, c.height]; });
    const anyZeroVisible = [...tip.querySelectorAll('*')].filter(e => {
      if (e.closest('[hidden]')) return false;
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const cr = e.getBoundingClientRect();
      return !(cr.width > 0 && cr.height > 0);
    }).length;
    const tabWeight = [...new Set(tabs.map(x => getComputedStyle(x).fontWeight))];
    const num = tip.querySelector('.qt-mu-mv');
    return {
      w: Math.round(r.width * 100) / 100, left: Math.round(r.left * 100) / 100, right: Math.round(r.right * 100) / 100,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      cols: getComputedStyle(metrics).gridTemplateColumns.split(' ').length, cells,
      anyZeroVisible,
      tabsSingleRow: rail ? (rail.scrollHeight <= rail.clientHeight + 1 && tabs.every(x => x.getBoundingClientRect().top === tabs[0].getBoundingClientRect().top)) : null,
      tabsOverflowX: rail ? getComputedStyle(rail).overflowX : null,
      tabWeight, numFontNums: num ? getComputedStyle(num).fontVariantNumeric : null,
      selectedPeriod: (tip.querySelector('.qt-mu-tab[aria-selected="true"]') || {}).getAttribute ? tip.querySelector('.qt-mu-tab[aria-selected="true"]').getAttribute('data-qi-period') : null,
      selectedVisible: (() => { const s = tip.querySelector('.qt-mu-tab[aria-selected="true"]'); if (!s || !rail) return null; const a = s.getBoundingClientRect(), c = rail.getBoundingClientRect(); return a.left >= c.left - 1 && a.right <= c.right + 1; })(),
      reqs: (window.__zusagePluginRequests || []).length
    };
  })()`);
  rec('geo-width', 'max_card_width_css_px', 'glm-5h-dark', '<=450.5', g.w, g.w <= 450.5);
  rec('geo-edges', 'min_viewport_edge_css_px', 'glm-5h-dark', 'left>=8 && right<=vw-8', [g.left, g.right], g.left >= 8 && g.right <= 470 - 8);
  rec('geo-cols', 'normal_columns', 'glm-5h-dark', '3', g.cols, g.cols === 3);
  rec('geo-overflow', 'no_horizontal_overflow', 'glm-5h-dark', 'false', g.docOverflow, g.docOverflow === false);
  rec('geo-nonzero', 'visible_nonzero_rects_required', 'glm-5h-dark', '0', g.anyZeroVisible, g.anyZeroVisible === 0);
  rec('geo-tabs-row', 'tabs_single_row', 'glm-5h-dark', 'true', g.tabsSingleRow, g.tabsSingleRow === true);
  rec('geo-tabs-scroll', 'tabs_single_row(overflow-x)', 'glm-5h-dark', 'auto', g.tabsOverflowX, g.tabsOverflowX === 'auto');
  rec('geo-tab-weight', 'tab_font_weight_600', 'glm-5h-dark', "['600']", g.tabWeight, g.tabWeight.length === 1 && g.tabWeight[0] === '600');
  rec('geo-tabular-nums', 'numeric_tabular_nums', 'glm-5h-dark', 'contains tabular-nums', g.numFontNums, String(g.numFontNums || '').includes('tabular-nums'));
  rec('geo-selected-visible', 'selected_tab_visible', 'glm-5h-dark', 'true', g.selectedVisible, g.selectedVisible === true);
  rec('geo-cells', 'six_cells_nonzero', 'glm-5h-dark', '6 cells all nonzero', g.cells.length, g.cells.length === 6 && g.cells.every(([w, h]) => w > 0 && h > 0));
  assert.ok(g.w <= 450.5 && g.left >= 8 && g.right <= 462 && g.cols === 3 && !g.docOverflow && g.anyZeroVisible === 0);
  assert.ok(g.tabsSingleRow === true && g.tabWeight.join() === '600' && String(g.numFontNums).includes('tabular-nums'));
  assert.equal(g.selectedPeriod, 'fiveHour');

  // 常规宽度下切换周期高度差 ≤2（regular_width_height_delta_css_px_max）
  const h1 = await b.evaluate(`document.getElementById('card').getBoundingClientRect().height`);
  await b.evaluate(`window.__muFixture.select('weekly')`);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'weekly'`, 'weekly not selected');
  const h2 = await b.evaluate(`document.getElementById('card').getBoundingClientRect().height`);
  rec('geo-height-delta', 'regular_width_height_delta_css_px_max', 'glm-week-dark', '<=2', Math.round(Math.abs(h2 - h1) * 100) / 100, Math.abs(h2 - h1) <= 2);
  assert.ok(Math.abs(h2 - h1) <= 2, '高度差 ' + (h2 - h1));
});

test('geometry keys: narrow 320 → width <= vw-16, 2 columns, no overflow, tab strip scrolls', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=weekly');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const g = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const r = tip.getBoundingClientRect();
    return { w: Math.round(r.width * 100) / 100, left: Math.round(r.left * 100) / 100,
      cols: getComputedStyle(tip.querySelector('.qt-mu-metrics')).gridTemplateColumns.split(' ').length,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  })()`);
  rec('geo-width-narrow', 'max_card_width_css_px', 'narrow-dark', '<=304.5 (vw-16)', g.w, g.w <= 304.5);
  rec('geo-edges-narrow', 'min_viewport_edge_css_px', 'narrow-dark', 'left>=8', g.left, g.left >= 8);
  rec('geo-cols-narrow', 'narrow_columns', 'narrow-dark', '2', g.cols, g.cols === 2);
  rec('geo-overflow-narrow', 'no_horizontal_overflow', 'narrow-dark', 'false', g.docOverflow, g.docOverflow === false);
  assert.ok(g.w <= 304.5 && g.left >= 8 && g.cols === 2 && !g.docOverflow);
});

test('interaction: row click ↔ tab sync; approximate row neutral; no unrelated highlight', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=unknown&theme=dark&period=recent5h');
  await hoverChipToTip(b);
  await waitNumbers(b);
  // 点额度行 → 对应 Tab 选中
  const rowC = await b.evaluate(`(() => { const r = document.getElementById('card').querySelector('.qt-mu-win[data-qi-period="recent5h"]'); const b = r.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  await clickAt(b, rowC[0], rowC[1]);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'recent5h'`, 'row click did not select tab', 100);
  const afterRow = await b.evaluate(`(() => { const tip = document.getElementById('card');
    const win = tip.querySelector('.qt-mu-win[data-qi-period="recent5h"]');
    const win2 = tip.querySelector('.qt-mu-win[data-qi-period="recent7d"]');
    return { rowPressed: win.getAttribute('aria-pressed'), rowSelected: win.getAttribute('data-selected'), rowLinked: win.getAttribute('data-linked'),
      otherSelected: win2 ? win2.getAttribute('data-selected') : null, otherPressed: win2 ? win2.getAttribute('aria-pressed') : null,
      note: tip.querySelector('[data-qi-f="note"]').textContent, label: win.textContent }; })()`);
  rec('ia-row-click', 'click quota row selects matching tab', 'unknown-period-dark', 'recent5h selected', afterRow.rowPressed + '/' + afterRow.rowSelected, afterRow.rowPressed === 'true');
  rec('ia-approx-neutral', 'approximate window keeps neutral link (label retired 12-14)', 'unknown-period-dark', "linked='approximate'", afterRow.rowLinked, afterRow.rowLinked === 'approximate');
  rec('ia-approx-nofull', 'approximate row keeps neutral outline (no full selected style)', 'unknown-period-dark', "data-selected='false'", afterRow.rowSelected, afterRow.rowSelected === 'false');
  rec('ia-no-unrelated', 'no unrelated highlighted rows', 'unknown-period-dark', 'other row not selected', afterRow.otherSelected + '/' + afterRow.otherPressed, afterRow.otherSelected !== 'true');
  rec('ia-approx-note', 'non-official note text', 'unknown-period-dark', 'contains 不等于官方额度窗口', afterRow.note.slice(0, 30), afterRow.note.includes('不等于官方额度窗口'));
  assert.equal(afterRow.rowPressed, 'true');
  assert.equal(afterRow.rowLinked, 'approximate');

  // 点 Tab → confirmed 行高亮（glm：fiveHour/weekly 均为 confirmed，行 Tab 双向）；无关行不高亮
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const tabC = await b.evaluate(`(() => { const el = document.getElementById('card').querySelector('.qt-mu-tab[data-qi-period="weekly"]'); const b = el.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  await clickAt(b, tabC[0], tabC[1]);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'weekly'`, 'tab click did not select');
  const afterTab = await b.evaluate(`(() => { const tip = document.getElementById('card');
    const w5 = tip.querySelector('.qt-mu-win[data-qi-period="fiveHour"]');
    const w7 = tip.querySelector('.qt-mu-win[data-qi-period="weekly"]');
    return { w7pressed: w7.getAttribute('aria-pressed'), w7selected: w7.getAttribute('data-selected'),
      w5pressed: w5.getAttribute('aria-pressed'), w5selected: w5.getAttribute('data-selected') }; })()`);
  rec('ia-tab-click-row', 'click tab highlights matching confirmed quota row', 'glm-week-dark', 'weekly row pressed', afterTab.w7pressed, afterTab.w7pressed === 'true');
  rec('ia-no-unrelated-2', 'no unrelated highlighted rows', 'glm-week-dark', 'fiveHour not pressed after tab switch', afterTab.w5pressed, afterTab.w5pressed !== 'true');
  assert.equal(afterTab.w7pressed, 'true');
  assert.notEqual(afterTab.w5pressed, 'true');
});

test('interaction: keyboard Home/End/Left/Right roving with focus follows selection', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=weekly');
  await hoverChipToTip(b);
  await waitNumbers(b);
  await b.evaluate(`document.querySelector('.qt-mu-tab[aria-selected=true]').focus()`);
  const seq = [['Home', 'fiveHour'], ['End', 'subscription'], ['ArrowLeft', 'weekly'], ['ArrowRight', 'subscription']];
  const got = [];
  for (const [key, want] of seq) {
    await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : key === 'End' ? 35 : key === 'ArrowLeft' ? 37 : 39 });
    await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === '${want}'`, key + ' did not select ' + want, 100);
    const focusId = await b.evaluate(`document.activeElement && document.activeElement.id`);
    got.push([key, want, focusId === 'zu-mu-tab-' + want]);
    rec('ia-kbd-' + key, 'keyboard Home/End/Arrow navigation', 'glm-week-dark', want + ' + focus follows', focusId, focusId === 'zu-mu-tab-' + want);
  }
  assert.ok(got.every(([, , ok]) => ok));
});

test('interaction: single period hides tab strip; scope/period reset on fresh open', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=scnet&theme=light&period=month');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const single = await b.evaluate(`(() => { const tip = document.getElementById('card'); const rail = tip.querySelector('.qt-mu-tabs');
    const tabs = [...tip.querySelectorAll('.qt-mu-tab')].filter(function (x) { return x.getBoundingClientRect().width > 0; });
    return { railPresent: !!rail, railHidden: rail ? !!rail.hidden : null, visibleTabs: tabs.length,
      railVisible: rail ? rail.getBoundingClientRect().width > 0 : false }; })()`);
  const stripGone = !single.railVisible || single.railHidden === true || single.railPresent === false;
  rec('ia-single-hidden', 'single period hides tab strip', 'scnet-single-light', 'rail absent/hidden', JSON.stringify(single), stripGone && single.visibleTabs === 0);
  assert.ok(stripGone && single.visibleTabs === 0, '单周期 Tab 条未隐藏：' + JSON.stringify(single));
  // 换源重开（新页面 = 新选择记忆）：默认选中回到 defaultId（周期重置正确）
  await open(b, 'scenario=sub2api&theme=light&period=monthly');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const reset = await b.evaluate(`window.__muFixture.period()`);
  rec('ia-reset', 'scope switch and period reset correct', 'sub2api-month-light', 'daily (defaultId)', reset, reset === 'daily');
  assert.equal(reset, 'daily');
});

test('interaction: real pointer anchor → gap → tip stays open; Esc refocuses chip; outside pointerdown closes', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  const chip = await b.evaluate(`(() => { const c = document.querySelector('.zu-quota'); const b = c.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  await moveMouse(b, chip[0], chip[1], 6);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'tip did not open on real hover');
  const tipC = await b.evaluate(`(() => { const t = document.getElementById('card').querySelector('.qt-mu-h'); const b = t.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  await moveMouse(b, tipC[0], tipC[1], 12);   // 逐步跨间隙移入浮层
  await delay(400);
  const kept = await b.evaluate(`!!document.querySelector('.zusage-quota-tip.zu-mu') && (() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); return t.getBoundingClientRect().width > 0; })()`);
  rec('ia-keepalive', 'real pointer from anchor to portal stays open', 'glm-5h-dark', 'stays open', kept, kept === true);
  assert.ok(kept, '跨间隙保活失败');
  await b.evaluate(`document.querySelector('.qt-mu-tab[aria-selected=true]').focus()`);
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.waitFor(`!document.querySelector('.zusage-quota-tip.zu-mu') || document.querySelector('.zusage-quota-tip.zu-mu').style.display === 'none'`, 'Esc did not close');
  const refocused = await b.evaluate(`document.activeElement && document.activeElement.classList.contains('zu-quota')`);
  rec('ia-esc', 'Esc closes and returns focus to anchor', 'glm-5h-dark', 'chip refocused', refocused, refocused === true);
  assert.equal(refocused, true);
  await b.evaluate(`(() => { const c = document.querySelector('.zu-quota'); c.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); })()`);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'tip did not reopen', 200);
  await clickAt(b, 10, 600);
  await b.waitFor(`!document.querySelector('.zusage-quota-tip.zu-mu') || document.querySelector('.zusage-quota-tip.zu-mu').style.display === 'none'`, 'outside pointerdown did not close');
  rec('ia-outside', 'outside pointerdown closes', 'glm-5h-dark', 'closed', true, true);
});

test('interaction: loading keeps geometry; error state; cached period click performs zero extra requests', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=loading&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await delay(300);
  const loading = await b.evaluate(`(() => { const tip = document.getElementById('card'); const r = tip.getBoundingClientRect();
    return { w: Math.round(r.width * 100) / 100, total: tip.querySelector('[data-qi-f="total"]').textContent, scope: tip.querySelector('[data-qi-f="scope"]').textContent }; })()`);
  rec('ia-loading', 'loading and async updates preserve focus and geometry', 'loading-dark', 'width stable ≤450, total —', loading.w + '/' + loading.total, loading.w <= 450.5 && loading.total === '—');
  assert.ok(loading.w <= 450.5 && loading.total === '—');

  await open(b, 'scenario=error&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="scope"]')?.textContent === '本机消费暂不可用'`, 'error state missing');
  const errNote = await b.evaluate(`document.querySelector('[data-qi-f="note"]').textContent`);
  rec('ia-error-note', 'reason 文案映射（local_disabled）', 'error(dark)', 'contains 本机调用记录已关闭', errNote.slice(0, 40), errNote.includes('本机调用记录已关闭'));
  assert.match(errNote, /本机调用记录已关闭/);

  // 缓存命中的周期点击零新增请求/零新增资源条目
  await open(b, 'scenario=glm&theme=dark&period=weekly');
  await hoverChipToTip(b);
  await waitNumbers(b);
  const before = await b.evaluate(`({ reqs: (window.__zusagePluginRequests || []).length, res: performance.getEntriesByType('resource').length })`);
  await b.evaluate(`window.__muFixture.select('fiveHour')`);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'fiveHour'`, 'fiveHour not selected');
  await delay(200);
  await b.evaluate(`window.__muFixture.select('weekly')`);
  await delay(200);
  const after = await b.evaluate(`({ reqs: (window.__zusagePluginRequests || []).length, res: performance.getEntriesByType('resource').length })`);
  rec('ia-cached-zero', 'cached period click performs no extra network/DB/spawn', 'glm-week-dark', 'delta 0/0', (after.reqs - before.reqs) + '/' + (after.res - before.res), after.reqs === before.reqs && after.res === before.res);
  assert.equal(after.reqs, before.reqs, '缓存命中不应新增 pluginRequest');
});

test('matrix: dark/light × dpr1/2 × en/long/big numbers', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  for (const [theme, dpr, q, tag] of [
    ['light', 1, 'scenario=glm&theme=light&period=fiveHour', 'glm-plan-light-light'],
    ['dark', 2, 'scenario=glm&theme=dark&period=fiveHour', 'glm-5h-dpr2'],
    ['dark', 1, 'scenario=long&theme=dark&period=fiveHour&lang=en', 'long-narrow-light-en'],
  ]) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: dpr, mobile: false });
    await open(b, q);
    await hoverChipToTip(b);
    await waitNumbers(b);
    const g = await b.evaluate(`(() => { const tip = document.getElementById('card'); const r = tip.getBoundingClientRect();
      return { w: Math.round(r.width * 100) / 100, nonzero: r.width > 0 && r.height > 0,
        cols: getComputedStyle(tip.querySelector('.qt-mu-metrics')).gridTemplateColumns.split(' ').length,
        en: [...tip.querySelectorAll('.qt-mu-ml')].map(e => e.textContent) }; })()`);
    rec('mx-' + tag, 'dpr/theme/en matrix', tag, 'w<=450.5, nonzero, cols=3', g.w + '/' + g.nonzero + '/' + g.cols, g.w <= 450.5 && g.nonzero && g.cols === 3);
    assert.ok(g.w <= 450.5 && g.nonzero && g.cols === 3, tag + ' geometry');
    if (tag === 'glm-plan-light-light') rec('mx-light-cols', 'normal_columns(light)', tag, '3', g.cols, g.cols === 3);
    if (tag === 'long-narrow-light-en') rec('mx-en-labels', 'en labels', tag, "includes 'Total tokens'", g.en.join(','), g.en.some(s => s === 'Total tokens'));
  }
});

});

test.after(() => {
  const out = process.env.MU_CONTRACT_EVIDENCE;
  if (!out) return;
  const dir = path.dirname(out);
  fs.mkdirSync(dir, { recursive: true });
  const pass = RESULTS.filter(r => r.pass).length;
  fs.writeFileSync(out, JSON.stringify({
    at: new Date().toISOString(), contract: 'tests/fixtures/aqe-design/quota-model-usage-contract.json',
    contract_sha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'fixtures', 'aqe-design', 'quota-model-usage-contract.json'))).digest('hex'),
    summary: { total: RESULTS.length, pass, fail: RESULTS.length - pass },
    assertions: RESULTS,
  }, null, 1) + '\n');
});
