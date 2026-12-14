const test = require('node:test');
const assert = require('node:assert/strict');
const { skipReason, startBrowser, open } = require('./helpers/quota-model-usage-fixture.cjs');
const delay = ms => new Promise(r => setTimeout(r, ms));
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
