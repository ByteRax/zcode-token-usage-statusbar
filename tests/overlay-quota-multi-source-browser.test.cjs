const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skipReason } = require('./helpers/quota-model-usage-fixture.cjs');
const { fixtureUrl } = require('./helpers/quota-model-usage-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, ((os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2)));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());

/* issue 982 多来源额度监控——隔离浏览器夹具（系统 headless Chrome + CDP；范式同 overlay-quota-model-usage-browser）。
 * 页面＝tests/fixtures/quota-model-usage/actual.html：真实 overlay.js 走生产渲染路径、宿主主题变量与 composer 复刻。
 * 这里验证 VM 假 DOM 验不了的东西：真实解析出的子项结构、真实鼠标点子项 / ↻ 的精确刷新、真实键盘 Tab 进面板与
 * Esc 还焦、视口变宽变窄时组内折叠的单调与迟滞、浮窗与状态栏额度格的几何、排序卡「套餐额度」开关与行下供应商列表。
 * 来源模式不再存储（由排序卡开关＝显示位置的状态栏档＋供应商列表派生）：工具栏上的多来源组只在精简样式下可达
 * （状态条隐藏、组回到工具栏 chip），所以工具栏组用例都带 zusage3.theme=compact；浮窗恒为跟随当前的单卡。
 * 隔离浏览器不替代真实宿主验收（真机证据另见 05-EVIDENCE §5）。设 ZU_Q982_SHOTS=<目录> 时另存深浅色中英文截图。 */

const delay = ms => new Promise(r => setTimeout(r, ms));
const NOW = 1790000000000;
const win = pcts => Object.fromEntries(Object.entries(pcts).map(([k, percent]) => [k, { percent, resetsAt: NOW + 3600e3 }]));
const SRC = {
  bigmodel: { status: 'ok', label: 'GLM Coding Max', fetchedAt: NOW, stale: false, error: '', level: 'max', plan: { productName: 'GLM Coding Max' }, windows: win({ fiveHour: 26, weekly: 42 }), models: ['GLM-5.3-Flash'] },
  'deepseek:ds-a': { status: 'ok', label: 'DeepSeek', fetchedAt: NOW, stale: false, balance: { amount: 110, currency: 'CNY' } },
  'custom:relay-a': { status: 'ok', label: 'OpenCode Go', fetchedAt: NOW, stale: false, windows: win({ fiveHour: 92, weekly: 61, monthly: 30 }) },
  zai: { status: 'ok', label: 'Z.ai Coding Plan', fetchedAt: NOW, stale: false, windows: win({ fiveHour: 8, weekly: 12 }) },
};
const GLM = 'account:bigmodel-individual-coding-plan';
const frame = () => ({ remote_evidence: false, today: {}, not_local: [], provider_fallback: GLM,
  recent: [{ sid: 'sid_a', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: GLM, model: 'GLM-test' } }],
  quota: { active: 'bigmodel', byProvider: {}, sources: SRC } });

async function openMulti(b, prefs, { width = 1200, theme = 'dark', lang = 'zh', dsf = 1 } = {}) {
  await b.call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: dsf, mobile: false });
  const token = Math.random().toString(36).slice(2);
  /* 在文档脚本执行前写入偏好（省掉空白页导航），overlay 启动时即读到多来源配置 */
  await b.setInitPrefs(Object.assign({ 'zusage3.tipHoverMs': '0', 'zusage3.lang': lang }, prefs), fixtureUrl);
  await b.call('Page.navigate', { url: fixtureUrl + '?fixture=1&theme=' + theme + '&case=' + token });
  await b.waitFor('document.readyState === "complete" && document.title === "mu-ready"', 'fixture page not ready', 600);
  /* 新引导层能力标记 + 多来源帧 */
  await b.evaluate('window.__zusagePluginUpdate(Object.assign({}, window.__zusagePluginState || { quotaEnabled: true }, { quotaEnabled: true, quotaPinnedArray: true }))');
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame())})`);
  await b.evaluate(HOST_ROW);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame())})`);   // 布景就位后推一帧：在生产渲染路径上按新结构重新选级
  await b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
}
/* 夹具布景对齐真实宿主工具行（quota-chip-responsive.md 的 CDP 祖先链取证）：前导锚 [data-composer-leading-content] +
 * 可收缩行（overflow-hidden + min-w-0，右对齐）+ 不收缩的 inline-flex 包裹层（放不下时向左溢出）；卡片宽随视口变化，
 * 工具行可用宽度随之变化，宽度测量链才会真实选级。复刻页本身没有这套结构（不折叠、向左溢出），
 * 不补齐的话折叠用例是平凡通过的。 */
const HOST_ROW = `(() => {
  const btn = document.querySelector('[data-testid="chat-context-usage-trigger"]');
  const wrap = btn.parentElement;                       // span.inline-flex.shrink-0：不收缩
  if (!wrap.parentElement.classList.contains('zu-host-trailing')) {   // 首次：包一层可收缩的 trailing 行（chip 的 btn.parentElement 不变）
    const trailing = document.createElement('span');
    trailing.className = 'zu-host-trailing overflow-hidden min-w-0';
    wrap.parentElement.insertBefore(trailing, wrap);
    trailing.appendChild(wrap);
  }
  const trailing = wrap.parentElement;                  // overflow-hidden + min-w-0：宽度测量链认这一层
  const outer = trailing.parentElement;                 // 工具行：前导锚 + trailing 行
  let lead = outer.querySelector('[data-composer-leading-content]');
  if (!lead) { lead = document.createElement('span'); lead.setAttribute('data-composer-leading-content', ''); lead.textContent = '＋ 模式'; outer.insertBefore(lead, outer.firstChild); }
  const card = outer.closest('.card') || outer;
  const cardW = Math.max(420, Math.min(innerWidth - 500, 1100));   // 卡片宽随视口变化（920px 以上线性）→ 工具行可用宽度随之变化
  Object.assign(card.style, { width: cardW + 'px', maxWidth: 'none', minWidth: '0', boxSizing: 'border-box', marginLeft: '60px' });
  Object.assign(outer.style, { display: 'flex', alignItems: 'center', gap: '12px', width: '100%', maxWidth: 'none' });
  Object.assign(lead.style, { flex: '0 0 auto', width: '160px', display: 'inline-block' });
  Object.assign(trailing.style, { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flex: '1 1 auto', minWidth: '0', overflow: 'hidden' });
  Object.assign(wrap.style, { display: 'inline-flex', alignItems: 'center', flex: '0 0 auto', whiteSpace: 'nowrap' });
  /* 复刻页的上下文按钮是 300×170 的大块；真实宿主是 28px 圆环。插件对原生按钮的增强会改写它的 style，故带优先级约束 */
  [['width', '28px'], ['height', '28px'], ['min-width', '0'], ['max-width', '28px'], ['min-height', '0'], ['max-height', '28px'], ['padding', '0'], ['box-sizing', 'border-box'], ['overflow', 'hidden'], ['flex', '0 0 28px']]
    .forEach(([k, v]) => btn.style.setProperty(k, v, 'important'));
})()`;
const raf2 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const mouseClick = async (b, x, y) => {
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0, pointerType: 'mouse' });
  await delay(15);
  await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await raf2(b);
};
const center = (b, selector) => b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return r.width < 1 ? null : [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
const refreshReqs = b => b.evaluate(`(window.__zusagePluginRequests || []).filter(r => r.action === 'quota-refresh').map(r => [r.sourceId || '', r.exact === true])`);
const key = async (b, k, code, keyCode) => {
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: keyCode });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode });
  await raf2(b);
};
async function shot(b, name) {
  if (!process.env.ZU_Q982_SHOTS) return;
  fs.mkdirSync(process.env.ZU_Q982_SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.env.ZU_Q982_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
}

test.describe('issue 982 browser', { concurrency: CONCURRENCY }, () => {

test('issue 982 browser: mixed mode renders real per-source items in order; a real click on one item refreshes exactly that source', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await openMulti(b, { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]', 'zusage3.quotaMaxVisible': 'all' }, { width: 1400 });
  await b.waitFor(`document.querySelectorAll('.zu-quota.zu-quota-multi .zu-qitem').length === 2`, 'two source items did not mount');
  const geo = await b.evaluate(`(() => {
    const chip = document.querySelector('.zu-quota.zu-quota-multi');
    const cr = chip.getBoundingClientRect();
    const items = [...chip.querySelectorAll('.zu-qitem')].map(el => { const r = el.getBoundingClientRect(); return { src: el.getAttribute('data-zusage-src'), cur: el.hasAttribute('data-zusage-cur'), l: r.left, r: r.right, w: r.width, text: el.textContent }; });
    const btn = document.querySelector('[data-testid="chat-context-usage-trigger"]').getBoundingClientRect();
    const cs = getComputedStyle(chip);
    return { role: chip.getAttribute('role'), aria: chip.getAttribute('aria-label'), font: cs.fontSize, weight: cs.fontWeight, items, chip: [cr.left, cr.right, cr.width, cr.height], btnLeft: btn.left, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  })()`);
  assert.equal(geo.role, 'group');
  assert.deepEqual(geo.items.map(i => i.src), ['deepseek:ds-a', 'custom:relay-a'], 'checked order — real DOM (pinned-only)');
  assert.equal(geo.items.filter(i => i.cur).length, 0, 'the unchecked current plan is not on the face');
  assert.match(geo.items[0].text, /余额 ¥110\.00/, 'balance keeps currency');
  assert.match(geo.items[1].text, /5时 92%/);
  for (let i = 1; i < geo.items.length; i++) assert.ok(geo.items[i].l >= geo.items[i - 1].r, 'items do not overlap: ' + i);
  assert.ok(geo.items.every(i => i.l >= geo.chip[0] - 0.5 && i.r <= geo.chip[1] + 0.5), 'every item lies inside the chip box');
  assert.ok(geo.chip[1] <= geo.btnLeft + 0.5, 'the chip stays left of the native context button');
  assert.equal(geo.overflow, false, 'no document overflow');
  assert.match(geo.font, /^1[34]px$/, 'font size inherits the existing chip size');
  await shot(b, 'toolbar-mixed-dark-zh-1400');
  /* 真实指针停在第二个来源上：明细对准该来源（不是整组，也不是别的来源） */
  const p = await center(b, '.zu-quota .zu-qitem[data-zusage-src="deepseek:ds-a"] .zu-qval');
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1], buttons: 0, pointerType: 'mouse' });
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0] + 2, y: p[1] + 1, buttons: 0, pointerType: 'mouse' });
  await b.waitFor(`getComputedStyle(document.querySelector('.zusage-quota-tip')).display === 'block'`, 'hovering a source item did not open its detail');
  const hovered = await b.evaluate(`(() => { const t = document.querySelector('.zusage-quota-tip'); return { text: t.textContent, panel: !!t.querySelector('.zu-qt-group') }; })()`);
  assert.equal(hovered.panel, false, 'hovering one item shows that source\'s own detail, not the group list');
  assert.match(hovered.text, /DeepSeek/, 'the detail belongs to the hovered source');
  assert.match(hovered.text, /110\.00/, 'with its own balance');
  assert.doesNotMatch(hovered.text, /5时 26%/, 'and not another source\'s numbers as the headline');
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, buttons: 0, pointerType: 'mouse' });
  await b.waitFor(`getComputedStyle(document.querySelector('.zusage-quota-tip')).display === 'none'`, 'leaving the chip did not close the detail');
  /* 真实鼠标点第二个来源（DeepSeek） */
  assert.ok(p, 'item has a visible hit box');
  await mouseClick(b, p[0], p[1]);
  const reqs = await refreshReqs(b);
  assert.deepEqual(reqs, [['deepseek:ds-a', true]], 'one exact refresh for the clicked source only');
});

test('issue 982 browser: max-visible folds the rest into +N; +N opens the list, ↻ refreshes one source, Tab reaches the panel, Esc closes and restores focus', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await openMulti(b, { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]', 'zusage3.quotaMaxVisible': '1' }, { width: 1400 });
  await b.waitFor(`document.querySelectorAll('.zu-quota.zu-quota-multi .zu-qitem').length === 1 && !!document.querySelector('.zu-quota .zu-qmore')`, 'folding did not apply the max-visible cap');
  const more = await b.evaluate(`(() => { const m = document.querySelector('.zu-quota .zu-qmore'); const r = m.getBoundingClientRect(); return { text: m.textContent, aria: m.getAttribute('aria-label'), w: r.width, h: r.height }; })()`);
  assert.equal(more.text, '+1', 'one source folded (pinned-only: two checked, one direct)');
  assert.match(more.aria, /还有 1 个额度源/);
  assert.ok(more.w > 8 && more.h > 8, '+N is a visible, clickable target');
  const pm = await center(b, '.zu-quota .zu-qmore');
  await mouseClick(b, pm[0], pm[1]);
  await b.waitFor(`!!document.querySelector('.zusage-quota-tip .zu-qt-group')`, 'source list panel did not open');
  const rows = await b.evaluate(`[...document.querySelectorAll('.zusage-quota-tip .zu-qt-gitem')].map(r => ({ name: r.querySelector('.zu-qt-gname').textContent, refresh: r.querySelector('.zu-qt-grefresh').getAttribute('data-zusage-refresh'), val: r.querySelector('.zu-qt-gval').textContent }))`);
  assert.equal(rows.length, 2, 'the panel lists every source, folded ones included');
  assert.deepEqual(rows.map(r => r.refresh), ['deepseek:ds-a', 'custom:relay-a']);
  assert.equal((await refreshReqs(b)).length, 0, 'opening the list refreshes nothing');
  await shot(b, 'toolbar-plus-n-panel-dark-zh-1400');
  /* 真实鼠标点第三行 ↻ */
  const rp = await center(b, '.zusage-quota-tip .zu-qt-gitem:nth-child(2) .zu-qt-grefresh');
  await mouseClick(b, rp[0], rp[1]);
  assert.deepEqual((await refreshReqs(b)).at(-1), ['custom:relay-a', true], 'the row refresh targets that source only');
  /* 键盘：焦点回到 +N → Enter 开面板 → Tab 进第一个控件 → Esc 关闭并还焦 */
  await b.evaluate(`document.activeElement && document.activeElement.blur(); document.querySelector('.zu-quota .zu-qmore').focus()`);
  await b.waitFor(`!!document.querySelector('.zusage-quota-tip .zu-qt-group')`, 'focus on +N did not open the panel');
  await key(b, 'Tab', 'Tab', 9);
  const inPanel = await b.evaluate(`!!document.activeElement && !!document.activeElement.closest('.zusage-quota-tip')`);
  assert.equal(inPanel, true, 'Tab from the group moves focus into the panel (it lives at the end of body)');
  await key(b, 'Escape', 'Escape', 27);
  await b.waitFor(`getComputedStyle(document.querySelector('.zusage-quota-tip')).display === 'none'`, 'Esc did not close the panel');
  const back = await b.evaluate(`document.activeElement && document.activeElement.className`);
  assert.match(String(back), /zu-qmore/, 'focus returns to the +N entry');
});

test('issue 982 browser: narrowing folds monotonically, widening restores with hysteresis, and a round trip at a critical width does not oscillate', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await openMulti(b, { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a","zai"]' }, { width: 1400 });
  const read = () => b.evaluate(`(() => { const c = document.querySelector('.zu-quota'); if (!c) return 'hidden'; const n = c.querySelectorAll('.zu-qitem').length, m = c.querySelector('.zu-qmore'); const names = [...c.querySelectorAll('.zu-qname')].length, badges = [...c.querySelectorAll('.zu-qbadge')].length; (window.__qHeights = window.__qHeights || []).push(Math.round(c.getBoundingClientRect().height)); return n + ':' + (badges ? 'icon' : names ? 'name' : '?') + (m ? '+' + m.textContent.slice(1) : ''); })()`);
  const levelOf = s => { const [n, style] = s.split(':'); const plus = s.includes('+') ? Number(s.split('+')[1]) : 0; return Number(n) * 10 + (style === 'name' ? 2 : 1); };   // 越大越完整
  const series = [];
  const widths = [];
  for (let w = 1400; w >= 420; w -= 20) widths.push(w);
  for (let w = 440; w <= 1400; w += 20) widths.push(w);
  for (const w of widths) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
    await b.evaluate(HOST_ROW);
    await raf2(b);   // 等 ResizeObserver 与两拍 rAF 完成重选级（不靠 160ms 死等）
    series.push([w, await read()]);
  }
  const down = series.slice(0, widths.length / 2).map(s => s[1]);
  const up = series.slice(widths.length / 2).map(s => s[1]);
  for (let i = 1; i < down.length; i++) assert.ok(levelOf(down[i]) <= levelOf(down[i - 1]), 'narrowing must never get more complete: ' + JSON.stringify(series.slice(0, i + 1)));
  for (let i = 1; i < up.length; i++) assert.ok(levelOf(up[i]) >= levelOf(up[i - 1]), 'widening must never get less complete: ' + JSON.stringify(series.slice(widths.length / 2)));
  assert.ok(down.every(s => s !== 'hidden'), 'the group keeps an entry (+N) at every width down to 420');
  /* 非平凡：去程必须真的发生过折叠（直显数变少或样式降级），否则说明测量链没走通 */
  assert.notEqual(down[down.length - 1], down[0], 'the series must actually fold: ' + JSON.stringify(down));
  const folds = down.filter((s, i) => i && s !== down[i - 1]).length;
  assert.ok(folds >= 1, 'at least one fold step on the way down: ' + folds);
  assert.equal(down[down.length - 1].endsWith('+' + (3 - Number(down[down.length - 1].split(':')[0]))), true, 'the narrowest state folds the rest into +N');
  assert.equal(up[up.length - 1], down[0], 'widening back to the start restores the most complete state');
  t.diagnostic('fold series down: ' + down.join(' ') + ' | up: ' + up.join(' '));
  const heights = [...new Set(await b.evaluate('window.__qHeights'))];
  assert.equal(heights.length, 1, 'the chip stays on one line at every width (no new wrapping): heights ' + heights.join('/'));
  /* 临界宽度往返：在最完整度发生变化的那一级附近来回 10 次，同宽度读数必须稳定 */
  let critical = 0;
  for (let i = 1; i < down.length; i++) if (down[i] !== down[i - 1]) { critical = series[i][0]; break; }
  if (critical) {
    const seen = new Set();
    for (let i = 0; i < 10; i++) {
      for (const w of [critical + 20, critical]) {
        await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
        await raf2(b);
        seen.add(w + '=' + await read());
      }
    }
    const perWidth = {};
    for (const s of seen) { const [w, v] = s.split('='); (perWidth[w] = perWidth[w] || new Set()).add(v); }
    for (const w of Object.keys(perWidth)) assert.equal(perWidth[w].size, 1, 'stable reading at width ' + w + ': ' + [...perWidth[w]].join(' / '));
  }
});

test('issue 982 browser: the floating panel stays a single current card even with a selected list; the status bar shows the group as one item', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await openMulti(b, { 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]' }, { width: 1200 });
  await b.waitFor(`!!document.querySelector('.zu-quota-float')`, 'floating panel did not mount');
  const fl = await b.evaluate(`(() => { const el = document.querySelector('.zu-quota-float'); const head = el.querySelector('.zu-qfloat-head > .zu-qfloat-refresh'); return { multi: el.getAttribute('data-zusage-qmulti'), blocks: el.querySelectorAll('.zu-qfloat-item').length, headHidden: head.hidden, legend: !!el.querySelector('.zu-qfloat-legend'), meters: [...el.querySelectorAll('[role=meter]')].map(m => m.getAttribute('aria-valuenow')) }; })()`);
  assert.equal(fl.multi, null, 'no multi-source block layout in the floating panel');
  assert.equal(fl.blocks, 0, 'no per-source blocks: the selected providers stay out of the floating panel');
  assert.equal(fl.headHidden, false, 'the single card keeps its head refresh');
  assert.equal(fl.legend, true, 'the battery style still labels remaining quota');
  assert.deepEqual(fl.meters, ['74', '58'], 'only the current plan windows are drawn');
  await shot(b, 'floating-single-dark-zh-1200');

  /* 状态栏：先记条的高度，再经真实 storage 事件打开排序卡「套餐额度」开关（跨窗同步链；与浮窗并存） */
  const h0 = await b.evaluate(`document.querySelector('.zusage-root').getBoundingClientRect().height`);
  await b.evaluate(`(() => { localStorage.setItem('zusage3.quotaBarOn', '1'); window.dispatchEvent(new StorageEvent('storage', { key: 'zusage3.quotaBarOn' })); })()`);
  await b.waitFor(`!!document.querySelector('.zu-main > .it.zu-qbar[data-zu-key="quota"]')`, 'status bar quota item did not appear');
  const bar = await b.evaluate(`(() => { const it = document.querySelector('.zu-main > .it.zu-qbar'); const r = it.getBoundingClientRect(); return { srcs: [...it.querySelectorAll('.zu-qitem')].map(x => x.getAttribute('data-zusage-src')), role: it.getAttribute('role'), w: r.width, h: r.height, barH: document.querySelector('.zusage-root').getBoundingClientRect().height, quotaCount: document.querySelectorAll('.it[data-zu-key="quota"]').length, chip: !!document.querySelector('.zu-quota:not(.zu-quota-float)'), floats: document.querySelectorAll('.zu-quota-float').length, last: [...document.querySelectorAll('.zu-main > .it')].at(-1) === it }; })()`);
  assert.deepEqual(bar.srcs, ['deepseek:ds-a', 'custom:relay-a', 'zai'].slice(0, bar.srcs.length), 'visible sources are an ordered prefix of the list (the rest fold into +N as the bar allows)');
  assert.equal(bar.role, 'group');
  assert.equal(bar.quotaCount, 1, 'the whole group is exactly one slot');
  assert.equal(bar.chip, false, 'placement = floating keeps the toolbar chip away');
  assert.equal(bar.floats, 1, 'the floating card stays: the switch is independent of Placement, they coexist');
  assert.ok(bar.h <= h0 + 1, 'status bar does not grow taller for the quota item: ' + bar.h + ' vs ' + h0);
  assert.equal(bar.last, true, 'appended after the existing items');
  const fit = () => b.evaluate(`(() => { const it = document.querySelector('.zu-main > .it.zu-qbar'); const main = document.querySelector('.zu-main'); const r = it.getBoundingClientRect(), m = main.getBoundingClientRect(); return { itLeft: r.left, itRight: r.right, mainLeft: m.left, mainRight: m.right, items: it.querySelectorAll('.zu-qitem').length, more: (it.querySelector('.zu-qmore') || {}).textContent || '', scroll: main.scrollWidth, client: main.clientWidth }; })()`);
  const wide = await fit();
  const dbg = await b.evaluate('window.__zusageQuotaFns.quotaBarDebug()');
  assert.ok(wide.itRight <= wide.mainRight + 0.5 && wide.itLeft >= wide.mainLeft - 0.5, 'the quota item stays inside the bar: ' + JSON.stringify([wide, dbg]));
  assert.ok(wide.scroll <= wide.client + 1, 'the bar itself does not overflow');
  await shot(b, 'statusbar-multi-dark-zh-1200');
  /* 条面变窄：额度格按余量在组内折叠（其余格不动），仍留在条面内；变宽后恢复 */
  await b.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame())})`);
  await raf2(b);
  await delay(60);
  await raf2(b);
  const narrow = await fit();
  /* 折叠行为由窄化测试专项覆盖（3 勾选单调折叠＋迟滞）；此处 2 个短项在窄条可能仍放得下，不强制折叠 */
  assert.ok(narrow.itRight <= narrow.mainRight + 0.5 && narrow.itLeft >= narrow.mainLeft - 0.5, 'and still stays inside the bar: ' + JSON.stringify(narrow));
  assert.ok(narrow.scroll <= narrow.client + 1, 'the bar does not overflow when narrow');
  await shot(b, 'statusbar-multi-dark-zh-320');
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame())})`);
  await raf2(b);
  await delay(60);
  await raf2(b);
  const back = await fit();
  assert.equal(back.items, wide.items, 'widening restores the items');
});

test('issue 982 browser: light theme and English render the same structures (screenshot matrix)', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  for (const [theme, lang] of [['light', 'zh'], ['light', 'en'], ['dark', 'en']]) {
    await openMulti(b, { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]' }, { width: 1500, theme, lang });   // 宽度充裕：名称档
    await b.waitFor(`document.querySelectorAll('.zu-quota.zu-quota-multi .zu-qitem').length === 2`, 'items did not mount for ' + theme + '/' + lang);
    const c = await b.evaluate(`(() => { const n = document.querySelector('.zu-qitem .zu-qname'); if (!n) return null; const cs = getComputedStyle(n); return [cs.color, cs.fontWeight]; })()`);
    assert.ok(c, 'source names are shown at this width (name style, not badges)');
    assert.equal(c[1], '600', 'source name weight is theme independent');
    assert.notEqual(c[0], 'rgba(0, 0, 0, 0)', 'source name colour resolves in ' + theme);
    await shot(b, 'toolbar-mixed-' + theme + '-' + lang + '-1200');
  }
});

test('issue 982 browser: the three floating styles keep one single current card; scale factors 100/125/150% keep the compact-fallback toolbar structure', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  const prefs = { 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]' };
  for (const style of ['battery', 'bar', 'segments']) {
    await openMulti(b, Object.assign({ 'zusage3.quotaFloatStyle': style }, prefs), { width: 1200 });
    await b.waitFor(`!!document.querySelector('.zu-quota-float')`, 'floating panel did not mount for ' + style);
    const fl = await b.evaluate(`(() => { const el = document.querySelector('.zu-quota-float'); return { style: el.getAttribute('data-zusage-qstyle'), blocks: el.querySelectorAll('.zu-qfloat-item').length, meters: el.querySelectorAll('[role=meter]').length, refresh: el.querySelectorAll('.zu-qfloat-irefresh').length }; })()`);
    assert.deepEqual(fl, { style, blocks: 0, meters: 2, refresh: 0 }, 'a single current card in every style');
    await shot(b, 'floating-' + style + '-dark-zh-1200');
  }
  for (const dsf of [1, 1.25, 1.5]) {
    await openMulti(b, { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact', 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' }, { width: 1200, dsf });
    await b.waitFor(`document.querySelectorAll('.zu-quota.zu-quota-multi .zu-qitem').length === 1`, 'items did not mount at scale ' + dsf);
    const g = await b.evaluate(`(() => { const c = document.querySelector('.zu-quota'); const r = c.getBoundingClientRect(); const btn = document.querySelector('[data-testid="chat-context-usage-trigger"]').getBoundingClientRect(); return { items: c.querySelectorAll('.zu-qitem').length, h: r.height, right: r.right, btnLeft: btn.left, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })()`);
    assert.equal(g.items, 1, 'scale ' + dsf);
    assert.ok(g.h <= 29, 'single line at scale ' + dsf + ': ' + g.h);
    assert.ok(g.right <= g.btnLeft + 0.5, 'stays left of the context button at scale ' + dsf);
    assert.equal(g.overflow, false, 'no document overflow at scale ' + dsf);
    await shot(b, 'toolbar-mixed-dark-zh-1200-scale-' + Math.round(dsf * 100));
  }
});

test('issue 982 browser: the ordering-card switch is independent of Placement; the provider list opens right under the quota row and its checks feed the status bar', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await openMulti(b, {}, { width: 1200 });
  const gp = await center(b, '.zu-gear');
  await mouseClick(b, gp[0], gp[1]);
  await b.waitFor(`!!document.querySelector('.zu-settings.open') && !!document.querySelector('.zu-layout-row[data-zu-layout-key="quota"] .zu-layout-quota')`, 'the ordering card has no switch on the quota row', 600);
  const read = () => b.evaluate(`(() => {
    const row = document.querySelector('.zu-layout-row[data-zu-layout-key="quota"]');
    const cb = row.querySelector('.zu-layout-quota');
    const wrap = row.nextElementSibling;
    const rr = row.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
    return { checked: cb.checked, dataK: cb.getAttribute('data-k'), label: row.querySelector('.zu-layout-name b').textContent,
      wrapIsNext: wrap.classList.contains('zu-quota-pinned-wrap'), wrapHidden: wrap.hidden, wrapDisplay: getComputedStyle(wrap).display,
      row: [rr.left, rr.right, rr.bottom].map(Math.round), wrap: [wr.left, wr.right, wr.top, wr.bottom].map(Math.round),
      cap: wrap.querySelector('.zu-quota-pinned-cap').textContent,
      rows: [...wrap.querySelectorAll('.zu-pin-row')].map(r => ({ id: r.getAttribute('data-zu-pin'), checked: r.querySelector('.zu-pin-check').checked })),
      srcMode: !!document.querySelector('.zu-quota-src-mode'), goto: !!document.querySelector('[data-zu-layout-goto]'),
      display: document.querySelector('.zu-quota-display').value, pinned: localStorage.getItem('zusage3.quotaPinnedSources'),
      modeKey: localStorage.getItem('zusage3.quotaSourceMode'), show: localStorage.getItem('zusage3.show') };
  })()`);
  let s = await read();
  assert.equal(s.checked, false, 'off by default');
  assert.equal(s.dataK, null, 'the switch is not a state.show toggle');
  assert.equal(s.label, '套餐额度');
  assert.equal(s.wrapIsNext, true, 'the provider list is the next sibling of its row');
  assert.equal(s.wrapHidden, true, 'and stays folded while the switch is off');
  assert.equal(s.display, 'inline');
  assert.equal(s.srcMode, false, 'the three-way source dropdown is gone');
  assert.equal(s.goto, false, 'no jump badge any more');
  await b.evaluate(`document.querySelector('.zu-layout-row[data-zu-layout-key="quota"]').scrollIntoView({ block: 'center' })`);
  await raf2(b);
  await shot(b, 'ordering-card-quota-switch-off');
  /* 真实鼠标点开关 */
  const cb = await center(b, '.zu-layout-quota');
  await mouseClick(b, cb[0], cb[1]);
  await b.waitFor(`document.querySelector('.zu-layout-quota').checked === true && !document.querySelector('.zu-quota-pinned-wrap').hidden`, 'the switch did not open the provider list');
  s = await read();
  assert.equal(s.display, 'inline', 'Placement is untouched by the switch');
  assert.equal(s.wrapDisplay, 'block');
  assert.ok(s.wrap[1] <= s.row[1] + 1 && s.wrap[0] >= s.row[0] + 20, 'the list sits inside the card, indented under the row: ' + JSON.stringify([s.row, s.wrap]));
  assert.ok(s.wrap[2] >= s.row[2] - 1 && s.wrap[2] - s.row[2] <= 12, 'directly below the quota row: ' + JSON.stringify([s.row, s.wrap]));
  assert.ok(s.rows.length >= 4, 'the candidates are the discovered sources: ' + JSON.stringify(s.rows));
  assert.ok(s.rows.every(r => r.checked === false), 'nothing is selected yet');
  assert.match(s.cap, /要显示的供应商/);
  assert.equal(s.modeKey, null, 'no source-mode key is written');
  /* 真实鼠标勾选 DeepSeek：落到偏好、排到列表最前 */
  const chk = await center(b, '.zu-pin-row[data-zu-pin="deepseek:ds-a"] .zu-pin-check');
  await mouseClick(b, chk[0], chk[1]);
  await b.waitFor(`(JSON.parse(localStorage.getItem('zusage3.quotaPinnedSources') || '[]')).includes('deepseek:ds-a')`, 'checking a provider did not persist');
  s = await read();
  assert.deepEqual(s.rows[0], { id: 'deepseek:ds-a', checked: true }, 'the checked provider leads the list');
  assert.equal(s.rows.filter(r => r.checked).length, 1);
  assert.doesNotMatch(String(s.show), /quota/, 'the six-cell show table is untouched');
  await shot(b, 'ordering-card-quota-switch-on');
  /* 关面板：状态栏格出现（当前在前、所选跟后），工具栏 chip 也在——两者并存 */
  const close = await center(b, '.zu-settings-close');
  await mouseClick(b, close[0], close[1]);
  await b.waitFor(`!document.querySelector('.zu-settings.open') && !!document.querySelector('.zu-main > .it.zu-qbar[data-zu-key="quota"]')`, 'the status-bar quota item did not appear after turning the switch on');
  const srcs = await b.evaluate(`(() => ({ cell: [...document.querySelectorAll('.zu-main > .it.zu-qbar[data-zu-key="quota"] .zu-qitem')].map(x => x.getAttribute('data-zusage-src')),
    chip: (document.querySelector('.zu-quota:not(.zu-quota-float)') || { textContent: '' }).textContent }))()`);
  assert.deepEqual(srcs.cell, ['deepseek:ds-a'], 'only the checked provider — real DOM (pinned-only)');
  assert.match(srcs.chip, /26%/, 'the toolbar chip is still there beside the cell (Placement = toolbar)');
  await shot(b, 'statusbar-after-switch-on');
});

});

