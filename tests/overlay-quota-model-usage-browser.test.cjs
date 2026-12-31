const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { skipReason, open } = require('./helpers/quota-model-usage-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');
const delay = ms => new Promise(r => setTimeout(r, ms));
const raf2 = b => b.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const CONCURRENCY = Math.max(1, Math.min(4, ((os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2)));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());
/* 真实指针：CDP Input 事件（合成事件驱不动 hover 卡，tests.md §4） */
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
async function centerOf(b, selector) {
  const sel = JSON.stringify(selector);
  return b.evaluate(`(() => {
    const el = document.querySelector(${sel});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`);
}

/* v756 套餐消费周期联动（协议 §5）：隔离浏览器真机用例（协议 §5.2/§5.5 的真实指针与几何断言）。
 * 无 Chrome / 无 Node WebSocket 的机器显式 skip（沿用 pill-theme 夹具口径）。
 * 页面＝tests/fixtures/quota-model-usage/actual.html（真实 turn-stats.js + overlay.js 走生产渲染路径）。 */

const OPEN_AND_HOVER = 'async () => {' +
  '  const chip = document.querySelector(".zu-quota");' +
  '  if (!chip) throw new Error("chip missing");' +
  '  chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));' +
  '}';

async function hoverChipToTip(b) {
  /* 悬停门槛默认 0：真实 mouseenter（合成 DOM 事件驱不动 hover 卡，但本页是普通 DOM
   * tooltip（非 Electron hover 卡），页内 dispatch 事件即可进 chip 的 mouseenter 链；
   * pointer 类行为（真实指针位移、跨间隙保活、外点）仍用 CDP Input 真实鼠标。 */
  await b.evaluate(`(() => {
    const chip = document.querySelector('.zu-quota');
    chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
  })()`);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'mu tip did not open');
}

test.describe('quota-model-usage browser', { concurrency: CONCURRENCY }, () => {

test('geometry: width ≤450 / edges ≥8px / no doc overflow / 3 columns / nonzero rects / height stable on period switch', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'response numbers did not land', 100);
  const geo = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const r = tip.getBoundingClientRect();
    const cells = [...tip.querySelectorAll('.qt-mu-m')].map(e => { const c = e.getBoundingClientRect(); return [c.width, c.height]; });
    return {
      w: r.width, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
      cols: getComputedStyle(tip.querySelector('.qt-mu-metrics')).gridTemplateColumns.split(' ').length,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      cells, classList: tip.className, tabs: [...tip.querySelectorAll('.qt-mu-tab')].map(x => x.textContent),
      range: tip.querySelector('[data-qi-f="range"]').textContent,
      total: tip.querySelector('[data-qi-f="total"]').textContent,
      price: tip.querySelector('[data-qi-f="price"]').textContent,
      selectedRow: !!tip.querySelector('.qt-mu-win[data-selected=true]'),
      ariaSelected: tip.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period'),
    };
  })()`);
  assert.ok(geo.w <= 450.5, '宽 ≤450：' + geo.w);
  assert.ok(geo.left >= 8 && geo.right <= 462, '离视口两边 ≥8px');
  assert.equal(geo.docOverflow, false, '文档无横向溢出');
  assert.equal(geo.cols, 3, '常规宽六宫格 3 列');
  assert.equal(geo.cells.length, 6, '六个单元');
  for (const [w, h] of geo.cells) assert.ok(w > 0 && h > 0, '可见矩形非零');
  assert.equal(geo.ariaSelected, 'fiveHour');
  assert.equal(geo.selectedRow, true, 'confirmed 行选中态');
  assert.match(geo.range, /至今| 至 /, '范围行：已结束「至」、未结束「至今」');
  assert.match(geo.total, /万/);
  assert.match(geo.price, /≈ \$/);
  // 周期切换高度差 ≤2px（常规宽度）
  const h1 = await b.evaluate(`document.getElementById('card').getBoundingClientRect().height`);
  await b.evaluate(`window.__muFixture.select('weekly')`);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'weekly'`, 'weekly not selected');
  const h2 = await b.evaluate(`document.getElementById('card').getBoundingClientRect().height`);
  assert.ok(Math.abs(h2 - h1) <= 2, '周期切换高度差 ≤2px：' + h1 + ' → ' + h2);
});

test('interaction: pointerdown on window row selects tab; real mouse click tab highlights row; approximate gets neutral link only', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=unknown&theme=dark&period=recent5h');
  await hoverChipToTip(b);
  // 真实指针点击 Tab（CDP 鼠标）
  const tab = await centerOf(b, '.qt-mu-tab[data-qi-period="recent7d"]');
  await clickAt(b, tab[0], tab[1]);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'recent7d'`, 'tab click did not select');
  await delay(300);
  const state = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    if (!tip) return { missing: 'tip' };
    const win = tip.querySelector('.qt-mu-win[data-qi-period="recent5h"]');
    if (!win) return { missing: 'win', html: tip.innerHTML.slice(0, 200) };
    return { pressed: win.getAttribute('aria-pressed'), selected: win.getAttribute('data-selected'),
      linked: win.getAttribute('data-linked'), rowIsButton: win.tagName,
      range: tip.querySelector('[data-qi-f="range"]').textContent,
      label: win.querySelector('[data-qi-f="wlabel-fiveHour"]').textContent };
  })()`);
  assert.equal(state.rowIsButton, 'BUTTON', '可联动行是 button');
  assert.equal(state.pressed, 'false', '未选中行 aria-pressed=false');
  assert.equal(state.selected, 'false', '未选中行无选中态');
  assert.equal(state.linked, '', '未选中 approximate 行无描边标记');
  // 真实指针点 recent5h 窗口行（pointerdown 响应）→ Tab 反向联动 + approximate 中性内描边
  const row = await centerOf(b, '.qt-mu-win[data-qi-period="recent5h"]');
  await clickAt(b, row[0], row[1]);
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'recent5h'`, 'row click did not select tab', 100);
  const state2 = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const win = tip.querySelector('.qt-mu-win[data-qi-period="recent5h"]');
    return { pressed: win.getAttribute('aria-pressed'), selected: win.getAttribute('data-selected'), linked: win.getAttribute('data-linked'),
      note: tip.querySelector('[data-qi-f="note"]').textContent };
  })()`);
  assert.equal(state2.pressed, 'true', '选中后 approximate 行 aria-pressed=true');
  assert.equal(state2.selected, 'false', 'approximate 行不给完整选中态');
  assert.equal(state2.linked, 'approximate', 'approximate 行只给中性内描边');
  assert.match(state2.note, /不等于官方额度窗口/);
});

test('interaction: keyboard Home/End/Left/End roving + focus follows selection', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=weekly');
  await hoverChipToTip(b);
  await b.evaluate(`document.querySelector('.qt-mu-tab[aria-selected=true]').focus()`);
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'fiveHour'`, 'Home did not select first');
  const focusId = await b.evaluate(`document.activeElement && document.activeElement.id`);
  assert.equal(focusId, 'zu-mu-tab-fiveHour', '选择跟随焦点');
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'subscription'`, 'End did not select last');
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'weekly'`, 'ArrowLeft did not step back');
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await b.waitFor(`document.querySelector('.qt-mu-tab[aria-selected=true]')?.getAttribute('data-qi-period') === 'subscription'`, 'ArrowRight did not step forward');
});

test('keepalive: real pointer from anchor across the gap stays open; Esc closes and returns focus; outside pointerdown closes', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  // 真实指针悬停 chip（enter 链由真实 mousemove 触发）
  const chip = await centerOf(b, '.zu-quota');
  await moveMouse(b, chip[0], chip[1], 6);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'tip did not open on real hover');
  // 真实指针跨间隙移进浮层：不关（260ms 保活 + mouseenter 取消）
  const tip = await centerOf(b, '#card .qt-mu-h');
  await moveMouse(b, tip[0], tip[1], 12);
  await new Promise(r => setTimeout(r, 400));
  assert.ok(await b.evaluate(`!!document.querySelector('.zusage-quota-tip.zu-mu')`), '指针进浮层后被关（跨间隙保活失败）');
  // Esc 关闭并把焦点还给锚点（先聚焦一个 Tab）
  await b.evaluate(`document.querySelector('.qt-mu-tab[aria-selected=true]').focus()`);
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.waitFor(`!document.querySelector('.zusage-quota-tip.zu-mu') || document.querySelector('.zusage-quota-tip.zu-mu').style.display === 'none'`, 'Esc did not close');
  const refocused = await b.evaluate(`document.activeElement && document.activeElement.classList.contains('zu-quota')`);
  assert.equal(refocused, true, '焦点未还给锚点 chip');
  // 悬停重开（Esc 抑制窗过后：指针先离开再移回，才有新的 mouseenter）
  await moveMouse(b, 10, 300, 4);
  await delay(500);
  await moveMouse(b, chip[0], chip[1], 6);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'tip did not reopen', 200);
  // 外点关闭（真实 pointerdown 落在浮层外）
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t; })()`, 'tip did not reopen');
  await clickAt(b, 10, 600);
  await b.waitFor(`!document.querySelector('.zusage-quota-tip.zu-mu') || document.querySelector('.zusage-quota-tip.zu-mu').style.display === 'none'`, '外点未关闭');
});

test('themes & dpr & narrow & en/long: light theme renders, dpr2 nonzero, 320 narrow → 2 columns, en labels', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  // 浅色
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=light&period=fiveHour');
  await hoverChipToTip(b);
  const light = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const cs = getComputedStyle(tip);
    return { bg: cs.backgroundColor, fg: cs.color, cols: getComputedStyle(tip.querySelector('.qt-mu-metrics')).gridTemplateColumns.split(' ').length };
  })()`);
  assert.match(light.bg, /240, 240, 240/, '浅色 tooltip 底随宿主翻转');
  assert.equal(light.cols, 3);
  // DPR 2
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 2, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  const dpr2 = await b.evaluate(`(() => {
    const r = document.getElementById('card').getBoundingClientRect();
    return { w: Math.round(r.width), nonzero: r.width > 0 && r.height > 0 };
  })()`);
  assert.ok(dpr2.nonzero && dpr2.w <= 450, 'DPR2 渲染非零且宽不超帽');
  // 320 窄屏：六宫格 2 列（@container）
  await b.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=weekly');
  await hoverChipToTip(b);
  const narrow = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const r = tip.getBoundingClientRect();
    return { w: r.width, cols: getComputedStyle(tip.querySelector('.qt-mu-metrics')).gridTemplateColumns.split(' ').length,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      tabsScroll: (() => { const rail = tip.querySelector('.qt-mu-tabs'); return rail ? getComputedStyle(rail).overflowX : null; })() };
  })()`);
  assert.ok(narrow.w <= 304.5, '窄屏宽 ≤100vw-16：' + narrow.w);
  assert.equal(narrow.cols, 2, '窄档六宫格 2 列（@container）');
  assert.equal(narrow.docOverflow, false, '窄屏无横向溢出');
  assert.equal(narrow.tabsScroll, 'auto', 'Tab 条单行横滚');
  // 英文长名称大数字
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 820, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=long&theme=dark&period=fiveHour&lang=en');
  await hoverChipToTip(b);
  const en = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const labels = [...tip.querySelectorAll('.qt-mu-ml')].map(e => e.textContent);
    return { labels, range: tip.querySelector('[data-qi-f="range"]').textContent,
      foot: tip.querySelector('[data-qi-f="updated"]').textContent, w: tip.getBoundingClientRect().width };
  })()`);
  assert.ok(en.labels.includes('Total tokens'), '英文标签');
  assert.match(en.range, / — |now|—/, '英文连接符');
  assert.ok(en.w <= 450.5);
});

test('fixture hygiene: console errors zero; autoopen via real focus; __muReady; stage & calib', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  // autoopen=1：夹具走真实 focus 路径（chip focus 监听 → onQuotaEnter），无需手动悬停
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 900, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour&autoopen=1');
  await b.waitFor(`window.__muReady === true`, '__muReady not true (autoopen)', 200);
  assert.equal(await b.evaluate(`!!document.querySelector('.zusage-quota-tip.zu-mu')`), true, 'autoopen 浮层已开');
  // 舞台 + 校准：底色/居中定位/调色板生效
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour&autoopen=1&stage=1&calib=1');
  await b.waitFor(`window.__muReady === true`, '__muReady not true (stage)', 200);
  const st = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const calib = getComputedStyle(document.documentElement).getPropertyValue('--color-tooltip').trim();
    return { left: Math.round(tip.getBoundingClientRect().left), top: Math.round(tip.getBoundingClientRect().top),
      bodyBg, calib, hidden: (() => { const card = document.getElementById('card-a'); return card && getComputedStyle(card).visibility === 'hidden'; })(),
      connAnchor: !!document.querySelector('.zu-quota') && document.querySelector('.zu-quota').isConnected };
  })()`);
  assert.ok(Math.abs(st.left - 10) <= 2 && st.top === 8, '舞台定位：' + JSON.stringify({ left: st.left, top: st.top }));
  assert.equal(st.bodyBg, 'rgb(25, 25, 25)', '舞台底色 #191919');
  console.log('CALIB:', JSON.stringify(st));
  assert.equal(st.calib, '#262626', 'calib 调色板已注入');
  console.log('CALIB-OK');
  assert.equal(st.hidden, true, '浮层以外的宿主结构已隐藏');
  assert.equal(st.connAnchor, true, '锚点保持 isConnected');
  // console error 零计数（D-A09a-02）：跨两个场景的完整会话
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 900, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=partial&theme=light&period=fiveHour&autoopen=1');
  await b.waitFor(`window.__muReady === true`, '__muReady not true (partial)', 200);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); return t && t.style.display === 'block'; })()`, 'open', 100);
  await delay(400);
  const errs = await b.evaluate(`window.__muConsoleErr`);
  assert.equal(errs, 0, '夹具 console error 数为 0（favicon/网络桩消音后）：' + errs);
});

test('loading & error & statsUnavailable states render per contract', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  // 加载中（延迟 600s 回执）
  await open(b, 'scenario=loading&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await delay(400);
  const loading = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    return { scope: tip.querySelector('[data-qi-f="scope"]').textContent, total: tip.querySelector('[data-qi-f="total"]').textContent,
      detail: tip.querySelector('[data-qi-f="priceDetail"]').textContent, note: tip.querySelector('[data-qi-f="note"]').textContent };
  })()`);
  assert.equal(loading.scope, '本机 · 加载中');
  assert.equal(loading.total, '—');
  assert.equal(loading.detail, '正在聚合消费记录');
  assert.match(loading.note, /加载中/);
  // 整包失败 → error 态不停在加载中
  await open(b, 'scenario=error&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="scope"]')?.textContent === '本机消费暂不可用'`, 'error 态未落地');
  const err = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    return { note: tip.querySelector('[data-qi-f="note"]').textContent, total: tip.querySelector('[data-qi-f="total"]').textContent,
      wins: !!tip.querySelector('.qt-mu-win') };
  })()`);
  assert.match(err.note, /本机消费查询未完成 · 本机调用记录已关闭 · 官方额度不受影响/);
  assert.equal(err.total, '—');
  assert.equal(err.wins, true, '官方额度行照常');
});

/* ---- QUI-U-04：真浏览器面补两处锁（此前 foreign-anchor 守卫与 hideQuotaTip 清理只有 VM 用例能杀对应变异） ---- */
const MU_OPEN = `(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); return !!t && t.style.display === 'block'; })()`;
async function escCloses(b) {
  await b.evaluate(`document.querySelector('.qt-mu-tab[aria-selected=true]').focus()`);
  await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.waitFor(`!${MU_OPEN}`, 'Esc did not close');
}

test('QUI-U-04：真浏览器锁清理——可交互打开期间 document 级 pointerdown 监听在挂，Esc 关闭即摘回基线；两轮不累积', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  const pd = () => b.evaluate(`window.__muDocPd`);
  const base = await pd();
  for (let round = 1; round <= 2; round++) {
    // 合成 mouseenter 打开（指针事件留给外点用例；这里只验外点监听的挂/摘）
    await b.evaluate(`document.querySelector('.zu-quota').dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))`);
    await b.waitFor(MU_OPEN, 'tip did not open', 200);
    await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'numbers did not land', 100);
    const opened = await pd();
    assert.ok(opened - base >= 1, `第 ${round} 轮：打开期间外点监听在挂（${opened}，基线 ${base}）`);
    await escCloses(b);
    assert.equal(await pd(), base, `第 ${round} 轮：Esc 关闭即摘外点监听，回到基线`);
    await delay(450);   // 过 Esc 抑制窗再进下一轮
  }
});

test('QUI-U-01 真浏览器：A 实例浮层开着时，另一实例的 chip（B）划过并离开不误关；B 的浮层归属 chip B', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 1100, deviceScaleFactor: 1, mobile: false });   // 双窗格布局见夹具 CSS
  await open(b, 'scenario=glm&theme=dark&period=fiveHour&twopane=1');
  await b.waitFor(`document.querySelectorAll('.zu-quota').length === 2`, 'two chips not mounted', 300);
  // A 的浮层经真实指针打开，指针停进浮层（跨隙保活）
  const a = await centerOf(b, '#pane .zu-quota');
  await moveMouse(b, a[0], a[1], 6);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-quota-tip.zu-mu'); if (t && !t.id) t.id = 'card'; return !!t && t.style.display === 'block'; })()`, 'A tip did not open on real hover');
  const head = await centerOf(b, '#card .qt-mu-h');
  await moveMouse(b, head[0], head[1], 12);
  await delay(400);
  assert.equal(await b.evaluate(MU_OPEN), true, '指针进浮层后保持打开');
  // 划过 B（进入即离开，没到悬停门槛）：B 的 mouseleave 不得关掉属于 A 的浮层
  await b.evaluate(`(() => { const el = document.querySelector('#pane-b .zu-quota'); el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false })); })()`);
  await delay(450);   // 超过 260ms 延迟关窗口
  assert.equal(await b.evaluate(MU_OPEN), true, 'QUI-U-01：另一实例 chip 的离开不误关本实例浮层');
  // A 收起后，B 的浮层经真实指针打开且归属 chip B（多窗格各绑各的）
  await escCloses(b);
  await moveMouse(b, 10, 300, 4);
  await delay(500);
  const bb = await centerOf(b, '#pane-b .zu-quota');
  await moveMouse(b, bb[0], bb[1], 6);
  await b.waitFor(MU_OPEN, 'B tip did not open', 400);
  // 归属：浮层视图的锚点是 chip B（同一供应商的本机统计走同一缓存键，B 打开通常零新请求，故不拿请求 sid 判归属）
  const ownerOk = await b.evaluate(`(() => { const v = window.__zuMuTest && window.__zuMuTest.cur(); return !!(v && v.el && v.el === document.querySelector('#pane-b .zu-quota')); })()`);
  assert.equal(ownerOk, true, 'B 的浮层归属 chip B（多窗格不串 owner）');
});

/* ---------- v793 倒计时：真浏览器行为（真实指针/真实计时，夹具页扩展了 noreset/expires/staleq/under60/dueq 场景） ---------- */
test('v793 真浏览器：重置区几何——倒计时在左、绝对时间在右同行；窄屏降级到同年 MM-DD；点击倒计时区继承窗口行行为', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'numbers did not land', 100);
  const measure = `(() => {
    const tip = document.getElementById('card');
    const row = tip.querySelector('.qt-mu-rst');
    const cd = tip.querySelector('[data-qi-f="wcd-fiveHour"]');
    const rtF = tip.querySelector('[data-qi-f="wrtf-fiveHour"]');
    const rtS = tip.querySelector('[data-qi-f="wrts-fiveHour"]');
    const rtT = tip.querySelector('[data-qi-f="wrtt-fiveHour"]');
    const rr = row.getBoundingClientRect(), cr = cd.getBoundingClientRect(), fr = rtF.getBoundingClientRect(), sr = rtS.getBoundingClientRect(), tr2 = rtT.getBoundingClientRect();
    const vis = (n, r) => r.width > 0 && getComputedStyle(n).visibility !== 'hidden' && getComputedStyle(n).display !== 'none';
    return { cdText: cd.textContent, cdLeft: cr.left, cdTop: cr.top, rtText: rtF.textContent, rtLeft: fr.left, rtTop: fr.top,
      fullVisible: vis(rtF, fr), shortVisible: vis(rtS, sr), shortText: rtS.textContent,
      todayVisible: vis(rtT, tr2), todayText: rtT.textContent,
      overflow: tip.scrollWidth > tip.clientWidth + 1, title: tip.querySelector('.qt-mu-rt').getAttribute('title') };
  })()`;
  const wide = await b.evaluate(measure);
  assert.ok(wide.cdText.length > 0, '倒计时文本在场：' + wide.cdText);
  assert.equal(wide.fullVisible, true, '正常宽度显示完整绝对时间');
  assert.equal(wide.shortVisible, false, '正常宽度不显示短格式');
  assert.ok(wide.cdLeft < wide.rtLeft, '倒计时在左、绝对时间在右');
  assert.ok(Math.abs(wide.cdTop - wide.rtTop) < 8, '同一行（实测纵向差 ' + Math.abs(wide.cdTop - wide.rtTop) + '）');
  assert.equal(wide.overflow, false, '无横向溢出');
  assert.match(wide.title, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '完整绝对时间进 title');
  /* 窄屏：完整时间退到同年 MM-DD HH:mm:ss，倒计时保持可见 */
  await b.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await raf2(b);
  const narrow = await b.evaluate(measure);
  assert.equal(narrow.fullVisible, false, '窄屏隐藏完整格式');
  assert.equal(narrow.shortVisible, true, '窄屏显示同年短格式');
  assert.match(narrow.shortText, /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '短格式形态：' + narrow.shortText);
  assert.ok(narrow.cdText.length > 0, '窄屏倒计时仍完整可见');
  assert.equal(narrow.overflow, false, '窄屏无横向溢出');
  /* ≤260 档：同年短格式退场，「今日」档（夹具重置日非今日 → 同形态 MM-DD HH:mm:ss）登场（审查 MINOR-2 覆盖缺口） */
  await b.call('Emulation.setDeviceMetricsOverride', { width: 280, height: 800, deviceScaleFactor: 1, mobile: false });
  await raf2(b);
  const n260 = await b.evaluate(measure);
  assert.equal(n260.shortVisible, false, '≤260 档同年短格式退场');
  assert.equal(n260.todayVisible, true, '≤260 档「今日」档登场');
  assert.match(n260.todayText, /^(今日 |Today )\d{2}:\d{2}:\d{2}$/, '≤260 档形态（夹具重置日=冻结今日）：' + n260.todayText);
  /* ≤230 末档：可见绝对时间全部退场，完整时间只留 title（降级链第 4 档，审查 MINOR-2） */
  await b.call('Emulation.setDeviceMetricsOverride', { width: 240, height: 800, deviceScaleFactor: 1, mobile: false });
  await raf2(b);
  const n230 = await b.evaluate(measure);
  assert.equal(n230.todayVisible, false, '≤230 档可见绝对时间全部退场');
  assert.match(n230.title, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'title 仍带完整时间');
  assert.equal(n230.overflow, false, '≤230 档无横向溢出');
  /* 点击倒计时区：继承所属窗口行行为（选中 weekly），不新增统计请求 */
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await raf2(b);
  /* 到点翻转后重摆（审查 MINOR-1）：时钟推过重置时刻 → 文案转中性、行高变化，位置必须按摆放算法重算 */
  const flip = await b.evaluate(`(() => {
    const T = window.__zuMuTest; if (!T || !T.setNow) return { cdText: null };
    const tip = document.getElementById('card');
    const topBefore = tip.style.top;
    T.setNow(Date.now() + 24 * 3600e3);
    T.cdArm();
    const cd = tip.querySelector('[data-qi-f="wcd-fiveHour"]');
    const ar = T.cur().el.getBoundingClientRect();
    const th = tip.offsetHeight, vh = window.innerHeight;
    const t1 = ar.top - th - 8;   // 与 01 分片 zuTipPlace 同式：优先 chip 上方，放不下钳到视口内
    const expectTop = Math.round(t1 < 8 ? Math.min(ar.bottom + 8, vh - th - 8) : t1);
    return { cdText: cd.textContent, soft: cd.classList.contains('qt-mu-cd-soft'),
      topBefore: topBefore, styleTop: tip.style.top, expectTop: expectTop + 'px' };
  })()`);
  assert.equal(flip.cdText, '等待额度刷新', '翻转后文案转中性');
  assert.equal(flip.soft, true, '翻转后转次级样式');
  assert.equal(flip.styleTop, flip.expectTop, '翻转行高变化后按摆放算法重摆（' + flip.topBefore + ' → ' + flip.styleTop + '）');
  const reqsBefore = await b.evaluate(`(window.__zusagePluginRequests || []).filter(r => r.action === 'quota-detail-usage').length`);
  const cdW = await centerOf(b, '[data-qi-f="wcd-weekly"]');
  await clickAt(b, cdW[0], cdW[1]);
  await delay(200);
  const sel = await b.evaluate(`(() => { const tip = document.getElementById('card');
    return { tab: tip.querySelector('.qt-mu-tab[data-qi-period="weekly"]').getAttribute('aria-selected'),
      row: tip.querySelector('.qt-mu-win[data-qi-period="weekly"]').getAttribute('data-selected'),
      reqs: (window.__zusagePluginRequests || []).filter(r => r.action === 'quota-detail-usage').length }; })()`);
  assert.equal(sel.tab, 'true', '点击倒计时区 → Tab 联动到 weekly');
  assert.equal(sel.row, 'true', '窗口行选中态跟随');
  assert.equal(sel.reqs, reqsBefore, '点击倒计时区不新增统计请求');
});

test('v793 真浏览器：倒计时推进只改文本——节点不重建、焦点不丢、滚动不动、零新增请求', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'numbers did not land', 100);
  const before = await b.evaluate(`(() => {
    const tip = document.getElementById('card');
    const cd = tip.querySelector('[data-qi-f="wcd-fiveHour"]');
    cd.__probe = 'keep';
    const tab = tip.querySelector('.qt-mu-tab[aria-selected="true"]');
    if (tab) tab.focus();
    tip.scrollTop = 0;
    return { text: cd.textContent, reqs: (window.__zusagePluginRequests || []).filter(r => r.action === 'quota-detail-usage').length,
      focused: document.activeElement ? document.activeElement.className : '', tabs: tip.querySelectorAll('.qt-mu-tab').length };
  })()`);
  const after = await b.evaluate(`(() => {
    const T = window.__zuMuTest;
    T.setNow(Date.now() + 61000);   // 时钟前进（等价于休眠唤醒/系统时间调整后的下一次调度）
    T.cdArm();
    const tip = document.getElementById('card');
    const cd = tip.querySelector('[data-qi-f="wcd-fiveHour"]');
    return { text: cd.textContent, probe: cd.__probe, reqs: (window.__zusagePluginRequests || []).filter(r => r.action === 'quota-detail-usage').length,
      focused: document.activeElement ? document.activeElement.className : '', scrollTop: tip.scrollTop, tabs: tip.querySelectorAll('.qt-mu-tab').length };
  })()`);
  assert.equal(after.probe, 'keep', '倒计时节点未重建（同一 DOM 节点）');
  assert.notEqual(after.text, before.text, '倒计时文本按真实时间推进：' + before.text + ' → ' + after.text);
  assert.equal(after.reqs, before.reqs, '推进零新增统计请求');
  assert.equal(after.focused, before.focused, '焦点未丢');
  assert.equal(after.scrollTop, 0, '滚动位置未动');
  assert.equal(after.tabs, before.tabs, 'Tab 未重建');
  /* 关闭后调度器停表 */
  await escCloses(b);
  assert.equal(await b.evaluate(`window.__zuMuTest.cdTimer()`), 0, '关闭后倒计时定时器已清');
});

test('v793 真浏览器：多窗口独立倒计时、无重置时间不渲染、过期不显精确倒计时、expires 文案、不足 60 秒与等待刷新', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  const read = `(() => {
    const tip = document.getElementById('card'); if (!tip) return null;
    const g = (k) => { const n = tip.querySelector('[data-qi-f="' + k + '"]'); return n ? n.textContent : null; };
    const cdNode = tip.querySelector('[data-qi-f="wcd-fiveHour"]');
    return { five: g('wcd-fiveHour'), fiveL: g('wcdl-fiveHour'), week: g('wcd-weekly'), weekL: g('wcdl-weekly'),
      rst: tip.querySelectorAll('.qt-mu-rst').length,
      soft: !!(cdNode && cdNode.classList.contains('qt-mu-cd-soft')) };
  })()`;
  const openAnd = async (q) => {
    await open(b, q);
    await hoverChipToTip(b);
    await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, q + ' numbers did not land', 100);
    return b.evaluate(read);
  };
  let s = await openAnd('scenario=glm&theme=dark&period=fiveHour');
  assert.equal(s.rst, 2, '两个窗口各有一个重置区');
  assert.equal(s.fiveL, '距重置');
  assert.equal(s.soft, false, '倒计时态用强调样式（非次级）');
  s = await openAnd('scenario=multiwin&theme=dark&period=fiveHour');   // 两窗口重置时刻不同
  assert.equal(s.five, '1小时30分', '5 小时窗口用自身 resetsAt');
  assert.equal(s.week, '5天', '周额度用自身 resetsAt（互不串用）');
  s = await openAnd('scenario=noreset&theme=dark&period=fiveHour');
  assert.equal(s.rst, 0, '无重置时间 → 不渲染重置区');
  s = await openAnd('scenario=expires&theme=dark&period=fiveHour');
  assert.equal(s.weekL, '距到期', 'expires 窗口写「距到期」');
  assert.equal(s.fiveL, '距重置');
  s = await openAnd('scenario=staleq&theme=dark&period=fiveHour');
  assert.equal(s.five, '', '过期快照不给精确倒计时');
  assert.equal(s.fiveL, '上次查询', '过期快照标来源');
  assert.equal(s.soft, true, '过期快照用次级样式');
  s = await openAnd('scenario=under60&theme=dark&period=fiveHour');
  assert.match(s.five, /^\d+秒$/, '不足 60 秒按秒显示：' + s.five);
  s = await openAnd('scenario=dueq&theme=dark&period=fiveHour');
  assert.equal(s.five, '等待额度刷新', '到点给中性文案');
  assert.equal(s.soft, true, '到点转次级样式（不再强调）');
});

test('issue 1117 真浏览器：周窗配速线——刻度槽放开 overflow、竖线按已过时间落在槽内并探出槽外、时钟推进只补 left 不重建、近似周窗不画、剩余口径线在 100−已过', { skip: skipReason }, async (t) => {
  const b = await startBrowser(t);
  await b.call('Emulation.setDeviceMetricsOverride', { width: 470, height: 660, deviceScaleFactor: 1, mobile: false });
  /* 量测：周行槽 / 竖线 / ::before 刻度 的几何与计算样式 */
  const read = `(() => {
    const tip = document.getElementById('card');
    const row = tip.querySelector('.qt-mu-win[data-qi-period="weekly"]');
    const track = row.querySelector('.qt-mu-track');
    const line = track.querySelector('.qt-mu-pace');
    const five = tip.querySelector('.qt-mu-win[data-qi-period="fiveHour"]');
    const r = (n) => n.getBoundingClientRect();
    const tr = r(track), lr = line ? r(line) : null;
    const cs = getComputedStyle(track), bs = getComputedStyle(track, '::before');
    return { paceCls: track.classList.contains('qt-mu-track-pace'), overflow: cs.overflow, position: cs.position,
      beforeContent: bs.content, beforeTop: bs.top, beforeBottom: bs.bottom, beforeLeft: bs.left, beforeRight: bs.right, beforeBg: bs.backgroundImage.slice(0, 40),
      lineCount: tip.querySelectorAll('.qt-mu-pace').length, left: line ? line.style.left : null,
      lineX: lr ? lr.left + lr.width / 2 : null, trackL: tr.left, trackW: tr.width, trackH: tr.height, trackTop: tr.top, trackBottom: tr.bottom,
      lineH: lr ? lr.height : null, lineW: lr ? lr.width : null, lineTop: lr ? lr.top : null, lineBottom: lr ? lr.bottom : null,
      fivePace: five.querySelector('.qt-mu-track').classList.contains('qt-mu-track-pace'),
      fillW: track.querySelector('.qt-mu-fill').style.width,
      title: track.getAttribute('title'), ttl: track.getAttribute('data-qi-ttl'),
      ariaHidden: line ? line.getAttribute('aria-hidden') : null, pointerEvents: line ? getComputedStyle(line).pointerEvents : null,
      rowH: r(row).height, fiveRowH: r(five).height,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      tipOverflow: tip.scrollWidth > tip.clientWidth + 1 };
  })()`;
  /* 冻结时钟到页面加载后 60 分钟并重画（夹具周窗 = [−155min, +160min] → 已过 215/315 = 68.254%）；线节点打探针验证不重建 */
  const freeze = `(() => {
    const tip = document.getElementById('card');
    const line = tip.querySelector('.qt-mu-pace');
    if (line) line.__probe = 'keep';
    const T = window.__zuMuTest;
    T.setNow(T.cur().winByKey.weekly.link.endAtMs - 160 * 60000 + 60 * 60000);
    window.__zusageUpdate(framePayload(SCENARIOS.glm));
    const l2 = tip.querySelector('.qt-mu-pace');
    return { probe: l2 ? l2.__probe : null, expect: T.cur().paces.weekly };
  })()`;
  const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, msg + '：' + a + ' vs ' + b);

  await open(b, 'scenario=glm&theme=dark&period=fiveHour');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'numbers did not land', 100);
  let g = await b.evaluate(read);
  assert.equal(g.paceCls, true, '周行槽带配速类');
  assert.equal(g.fivePace, false, '5 小时行槽不带配速类');
  assert.equal(g.lineCount, 1, '线元素恰 1 个');
  assert.equal(g.overflow, 'visible', '配速槽放开 overflow（刻度探出槽外）');
  assert.equal(g.position, 'relative', '配速槽是定位基准');
  assert.equal(g.beforeContent, '""', '刻度走 ::before');
  assert.equal(g.beforeTop, '-3px', '刻度向上探出 3px');
  assert.equal(g.beforeBottom, '-3px', '刻度向下探出 3px');
  assert.match(g.beforeBg, /^linear-gradient\(90deg/, '刻度是等分分隔线渐变');
  assert.equal(g.beforeLeft, '0px', '刻度层左缘贴槽左（分隔线落在 k/7 处）');
  assert.equal(g.beforeRight, '0px', '刻度层右缘贴槽右');
  assert.equal(g.pointerEvents, 'none', '线不吃指针');
  assert.equal(g.ariaHidden, 'true', '线对读屏隐藏');
  assert.equal(g.ttl, 'pace-weekly', '悬停说明挂槽的 title 补丁键');
  assert.match(g.title, /^竖线＝当前时间位置：第 \d\/7 天，窗口已过 \d+% · 已用 42%，(比匀速快|比匀速慢|与匀速持平)$/, 'title：位置＋快慢');
  assert.ok(g.lineX > g.trackL && g.lineX < g.trackL + g.trackW, '线落在槽内');
  near(g.lineX, g.trackL + 155 / 315 * g.trackW, 2, '初始渲染（真实时钟）线位≈已过 155/315');
  near(g.lineH, g.trackH + 6, 0.6, '线高＝槽高＋上下各 3px');
  near(g.lineW, 2, 0.1, '线宽 2px');
  near(g.lineTop, g.trackTop - 3, 0.6, '线上沿探出槽顶 3px');
  near(g.lineBottom, g.trackBottom + 3, 0.6, '线下沿探出槽底 3px');
  near(g.rowH, g.fiveRowH, 1, '周行高度与 5 小时行一致（刻度与线不占文档流）');
  assert.equal(g.docOverflow, false, '文档无横向溢出');
  assert.equal(g.tipOverflow, false, '浮层无横向溢出');
  /* 冻结时钟重画：结构不变 → 同一节点只改 left/title；位置＝已过 68.254% */
  let f = await b.evaluate(freeze);
  assert.equal(f.probe, 'keep', '线节点未重建（同一 DOM 节点）');
  assert.equal(f.expect, '68.3%', '视图模型线位置');
  g = await b.evaluate(read);
  assert.equal(g.left, '68.3%', '补丁写入 left');
  near(g.lineX, g.trackL + 215 / 315 * g.trackW, 0.5, '线中心 x＝槽左＋已过占比×槽宽（容差 0.5px：线以 margin-left:-1px 居中在占比点上）');
  assert.equal(g.fillW, '42%', '已用口径：填充宽＝已用 42%');
  assert.match(g.title, /^竖线＝当前时间位置：第 5\/7 天，窗口已过 68% · 已用 42%，比匀速慢$/, 'title 跟随时钟补丁（215/315 → 第 5 段）');
  /* 时钟推进经倒计时 tick（不推帧）：同一节点只改 left／title，位置＝已过 275/315＝87.3% */
  const tick = await b.evaluate(`(() => {
    const T = window.__zuMuTest;
    T.setNow(T.cur().winByKey.weekly.link.endAtMs - 160 * 60000 + 120 * 60000);
    T.cdArm();
    const tip = document.getElementById('card');
    const line = tip.querySelector('.qt-mu-pace');
    const track = tip.querySelector('.qt-mu-win[data-qi-period="weekly"] .qt-mu-track');
    return { probe: line.__probe, left: line.style.left, expect: T.cur().paces.weekly, title: track.getAttribute('title'),
      reqs: (window.__zusagePluginRequests || []).filter(r => r.action === 'quota-detail-usage').length };
  })()`);
  assert.equal(tick.probe, 'keep', 'tick 不重建线节点');
  assert.equal(tick.expect, '87.3%', '视图模型按 tick 时刻重算线位置');
  assert.equal(tick.left, '87.3%', 'tick 把新位置写进 left');
  assert.match(tick.title, /^竖线＝当前时间位置：第 7\/7 天，窗口已过 87% · 已用 42%，比匀速慢$/, 'tick 同步 title');
  g = await b.evaluate(read);
  near(g.lineX, g.trackL + 275 / 315 * g.trackW, 0.5, 'tick 后线中心 x');
  /* 倒计时文本不变、只有线位置跨 0.1% 周界的拍：changed 必须由配速写回驱动，否则 DOM 不刷。
   * 推一帧换成 7 天周窗 [−33h20m, +134h40m]：已过 19.8%，剩 134h40m 显「5天14小时」；推进 20 分钟 → 20%，文本仍是「5天14小时」。
   * 夹具页 Date.now() 是虚拟时钟（不随真实时间走）：页内不许用 Date 判超时；重画是同步的，无须等待 */
  const fine = await b.evaluate(`(() => {
    const now = Date.now(), end = now + (134 * 60 + 40) * 60000, start = end - 7 * 86400e3;
    const f = framePayload(SCENARIOS.glm), src = f.quota.sources.bigmodel;
    src.windows.weekly = { percent: 42, resetsAt: end, details: [] };
    src.windows.fiveHour = { percent: 73, resetsAt: now + (29 * 60 + 40) * 60000, details: [] };   // 5 小时行倒计时也拨到 >1 天（小时粒度），这一拍任何倒计时文本都不变
    const wk = src.modelUsage.periods.find((p) => p.id === 'weekly');
    Object.assign(wk, { startAtMs: start, endAtMs: end, resetAtMs: end, instanceId: 'weekly:' + start + '-' + end });
    const T = window.__zuMuTest;
    T.setNow(now);   // 先把渲染端时钟钉回「此刻」（上一步冻结在 +120min），首帧线位才是确定值
    window.__zusageUpdate(f);
    const tip = document.getElementById('card');
    const line = tip.querySelector('.qt-mu-pace');
    line.__probe = 'keep2';
    const cdBefore = tip.querySelector('[data-qi-f="wcd-weekly"]').textContent;
    const leftBefore = line.style.left;
    T.setNow(now + 20 * 60000);
    T.cdArm();
    const l2 = tip.querySelector('.qt-mu-pace');
    return { probe: l2.__probe, leftBefore, left: l2.style.left, cdBefore, cdAfter: tip.querySelector('[data-qi-f="wcd-weekly"]').textContent, expect: T.cur().paces.weekly };
  })()`);
  assert.equal(fine.leftBefore, '19.8%', '前提：7 天周窗首帧线位（时钟钉在此刻）');
  assert.equal(fine.cdBefore, '5天14小时', '前提：初始倒计时');
  assert.equal(fine.cdAfter, '5天14小时', '前提：推进 20 分钟后倒计时文本未变');
  assert.equal(fine.expect, '20%', '视图模型在这一拍推进');
  assert.equal(fine.left, '20%', '文本未变的一拍，新位置仍写进 DOM（changed 由配速写回驱动）');
  assert.equal(fine.probe, 'keep2', '不重建线节点');
  /* 近似周窗：推一帧把周周期换成 recent7d 回退 → 结构变 → 重建后无线、槽回到 overflow:hidden */
  const approx = await b.evaluate(`(() => {
    const f = framePayload(SCENARIOS.glm), mu = f.quota.sources.bigmodel.modelUsage;
    mu.periods = [mu.periods[0], Object.assign({}, mu.periods[1], { id: 'recent7d', instanceId: 'recent7d:1', link: 'approximate', kind: 'localRange', exactness: 'approximate' }), mu.periods[2]];
    window.__zusageUpdate(f);
    const tip = document.getElementById('card');
    const track = tip.querySelector('.qt-mu-win[data-qi-period="recent7d"] .qt-mu-track');
    return { lineCount: tip.querySelectorAll('.qt-mu-pace').length, paceCls: track.classList.contains('qt-mu-track-pace'),
      overflow: getComputedStyle(track).overflow, ttl: track.getAttribute('data-qi-ttl') };
  })()`);
  assert.equal(approx.lineCount, 0, '近似周窗无线');
  assert.equal(approx.paceCls, false, '近似周窗槽无配速类');
  assert.equal(approx.overflow, 'hidden', '普通槽保持 overflow:hidden');
  assert.equal(approx.ttl, null, '普通槽无 title 补丁键');
  /* 剩余口径：线标「匀速应有的剩余」＝100−68.254＝31.7%；填充＝剩余 58% */
  await open(b, 'scenario=glm&theme=dark&period=fiveHour&remain=1');
  await hoverChipToTip(b);
  await b.waitFor(`document.querySelector('[data-qi-f="total"]').textContent !== '—'`, 'numbers did not land', 100);
  f = await b.evaluate(freeze);
  assert.equal(f.expect, '31.7%', '剩余口径：100−已过');
  g = await b.evaluate(read);
  assert.equal(g.left, '31.7%');
  near(g.lineX, g.trackL + 100 / 315 * g.trackW, 0.5, '线中心 x＝槽左＋(100−215)/315×槽宽');
  assert.equal(g.fillW, '58%', '剩余口径：填充宽＝剩余 58%');
  assert.match(g.title, /已用 42%，比匀速慢$/, '快慢仍按原始已用判');
  /* 剩余口径下 tick 同样推进：已过 275/315＝87.3% → 线在 100−87.3＝12.7% */
  const tick2 = await b.evaluate(`(() => {
    const T = window.__zuMuTest;
    T.setNow(T.cur().winByKey.weekly.link.endAtMs - 160 * 60000 + 120 * 60000);
    T.cdArm();
    const line = document.getElementById('card').querySelector('.qt-mu-pace');
    return { left: line.style.left, expect: T.cur().paces.weekly };
  })()`);
  assert.equal(tick2.expect, '12.7%', '剩余口径：tick 重算为 100−87.3');
  assert.equal(tick2.left, '12.7%', '剩余口径：tick 写入 left');
});

});
