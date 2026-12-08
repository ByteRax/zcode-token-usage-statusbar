const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  skipReason,
  overlay,
  turnStats,
  delay,
  getJson,
  startBrowser,
  fixtureHtml,
  payload,
  reset,
  liveProbeBoot,
  liveGeo,
  openSettingsPanel,
  withSettings,
  readSettings,
  choose,
  themes,
  compareSurface,
  ZU_SLOT_PX,
  ZU_SPEED_GAP_PX,
  speedSlotProbe,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');

// Regression cases for split-pane stability, tooltips and highspeed transitions.
test('pill review browser regressions (isolated fixture)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);

  await t.test('vertical split keeps both pill instances when the upper composer moves across 45%', async () => {
    // Lay out the upper dock before boot; the pill spacer must move the actual input.
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    const before = await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear();
      localStorage.setItem('zusage3.theme', 'pill');
      const upper = document.querySelector('#pane-a'), lower = document.querySelector('#pane-b');
      Object.assign(upper.style, { position: 'fixed', top: '0px', bottom: 'auto', left: '50px',
        height: '530px', display: 'flex', flexDirection: 'column', justifyContent: 'end' });
      Object.assign(lower.style, { position: 'fixed', top: '600px', bottom: 'auto', left: '50px' });
      const input = upper.querySelector('textarea');
      input.setAttribute('data-testid', 'v4-composer-input');
      upper.style.height = (upper.getBoundingClientRect().height + 420 - input.getBoundingClientRect().top) + 'px';
      window.__splitInput = input;
      window.__splitEvents = [];
      window.__splitObserver = new MutationObserver(records => {
        for (const record of records) for (const [kind, nodes] of [['added', record.addedNodes], ['removed', record.removedNodes]]) {
          for (const node of nodes) if (node.nodeType === 1 && node.classList.contains('zusage-root')) {
            window.__splitEvents.push({ kind, id: node.id, at: Math.round(performance.now()) });
          }
        }
      });
      window.__splitObserver.observe(document.body, { childList: true, subtree: true });
      return { top: input.getBoundingClientRect().top, threshold: innerHeight * 0.45,
        upperBottom: upper.getBoundingClientRect().bottom, lowerTop: lower.getBoundingClientRect().top };
    })()`);
    assert.ok(Math.abs(before.top - 420) <= 1 && before.top > before.threshold, JSON.stringify(before));
    assert.ok(before.upperBottom < before.lowerTop, JSON.stringify(before));
    await b.evaluate(overlay);
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2 &&
      document.querySelector('#pane-a textarea').getBoundingClientRect().top < innerHeight * 0.45`,
      'pill did not move the upper composer across the threshold');
    const mounted = await b.evaluate(`(() => {
      const bars = [...document.querySelectorAll('.zusage-root')];
      window.__firstSplitBars = bars;
      return { top: window.__splitInput.getBoundingClientRect().top,
        barTops: bars.map(bar => bar.getBoundingClientRect().top) };
    })()`);
    assert.ok(mounted.top < before.threshold && mounted.top > 350, JSON.stringify(mounted));
    assert.ok(mounted.barTops[0] < mounted.barTops[1], JSON.stringify(mounted));
    const observed = await b.evaluate(`(async () => {
      const samples = [], end = performance.now() + 2100;
      while (performance.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 100));
        samples.push({ top: window.__splitInput.getBoundingClientRect().top,
          bars: document.querySelectorAll('.zusage-root').length,
          connected: window.__firstSplitBars.map(bar => bar.isConnected),
          visible: [...document.querySelectorAll('.zusage-root')].filter(bar => getComputedStyle(bar).display !== 'none').length });
      }
      window.__splitObserver.disconnect();
      return { samples, events: window.__splitEvents, sameInput: window.__splitInput.isConnected };
    })()`);
    assert.equal(observed.sameInput, true, JSON.stringify(observed));
    assert.deepEqual(observed.events.map(event => event.kind), ['added', 'added'], JSON.stringify(observed));
    assert.ok(observed.samples.every(sample => sample.bars === 2 && sample.visible === 2 && sample.connected.every(Boolean)), JSON.stringify(observed));
  });

  for (const change of [
    { name: 'duration', path: 'last_turn', key: 'avg_duration_ms', value: 8100, old: /平均耗时\s*3\.5s/, updated: /平均耗时\s*8\.1s/ },
    { name: 'request count', path: 'last_turn', key: 'requests', value: 7, old: /本轮[\s\S]*?3\s*次请求/, updated: /本轮[\s\S]*?7\s*次请求/ },
  ]) {
    await t.test(`hovered turn tooltip refreshes hidden ${change.name} without pointer movement`, async () => {
      await reset(b, { stored: 'pill' });
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
      await delay(200); // The renderer throttles real pointer moves to 150ms.
      const point = await b.evaluate(`(() => {
        const main = document.querySelector('.zusage-root .zu-main');
        const item = [...main.querySelectorAll('.it')].find(el => el.textContent.includes('12.5万'));
        if (!item) throw new Error('turn item missing');
        const r = item.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        window.__hoverMain = main;
        window.__hoverItem = item;
        return { x, y, hit: !!hit && (hit === item || item.contains(hit)) };
      })()`);
      assert.equal(point.hit, true, JSON.stringify(point));
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await b.waitFor(`window.__hoverItem.getAttribute('aria-describedby')`, 'real hover did not open turn tooltip');
      const inspect = async () => b.evaluate(`(() => {
        const main = document.querySelector('.zusage-root .zu-main'), item = window.__hoverItem;
        const id = item.getAttribute('aria-describedby'), tip = id && document.getElementById(id);
        return { sameMain: main === window.__hoverMain, sameItem: item.isConnected && main.contains(item),
          hovered: item.matches(':hover'), focused: document.activeElement === item, html: main.innerHTML,
          id, visible: !!tip && getComputedStyle(tip).display !== 'none', tip: tip && tip.textContent };
      })()`);
      const initial = await inspect();
      assert.ok(initial.hovered && !initial.focused && initial.visible, JSON.stringify(initial));
      assert.match(initial.tip, change.old);
      const updated = JSON.parse(JSON.stringify(payload));
      updated.recent[0][change.path][change.key] = change.value;
      await b.evaluate(`window.__zusageUpdate(${JSON.stringify(updated)})`);
      await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const after = await inspect();
      assert.ok(after.sameMain && after.sameItem && after.hovered && !after.focused && after.visible, JSON.stringify(after));
      assert.equal(after.html, initial.html, 'hidden values must not rebuild or change the visible pill item');
      assert.equal(after.id, initial.id);
      assert.match(after.tip, change.updated, JSON.stringify(after));
      assert.doesNotMatch(after.tip, change.old);
    });
  }

  await t.test('Escape keeps a focused turn tooltip closed across a data rebuild', async () => {
    await reset(b, { stored: 'pill' });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    const setup = await b.evaluate(`(() => {
      const main = document.querySelector('.zusage-root .zu-main');
      const items = [...main.querySelectorAll('.it')];
      const index = items.findIndex(item => item.textContent.includes('12.5万'));
      if (index < 1) throw new Error('turn item or previous keyboard stop missing');
      items[index - 1].focus();
      window.__escapeOldItem = items[index];
      window.__escapeTip = document.querySelector('.zusage-tip-root');
      return { previousFocused: document.activeElement === items[index - 1], index };
    })()`);
    assert.equal(setup.previousFocused, true, JSON.stringify(setup));
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    const focused = await b.evaluate(`({ focused: document.activeElement === window.__escapeOldItem,
      described: window.__escapeOldItem.getAttribute('aria-describedby'),
      visible: getComputedStyle(window.__escapeTip).display !== 'none' })`);
    assert.ok(focused.focused && focused.described && focused.visible, JSON.stringify(focused));
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    const closed = await b.evaluate(`({ focused: document.activeElement === window.__escapeOldItem,
      described: window.__escapeOldItem.getAttribute('aria-describedby'),
      visible: getComputedStyle(window.__escapeTip).display !== 'none' })`);
    assert.ok(closed.focused && !closed.described && !closed.visible, JSON.stringify(closed));
    const updated = JSON.parse(JSON.stringify(payload));
    updated.recent[0].last_turn.total = 230000;
    updated.recent[0].last_turn.input = 200000;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(updated)})`);
    await delay(750);
    const after = await b.evaluate(`(() => {
      const item = [...document.querySelector('.zusage-root .zu-main').querySelectorAll('.it')]
        .find(el => el.textContent.includes('23万'));
      return { replaced: !!item && item !== window.__escapeOldItem && !window.__escapeOldItem.isConnected,
        focused: document.activeElement === item, described: item && item.getAttribute('aria-describedby'),
        visible: getComputedStyle(window.__escapeTip).display !== 'none', tip: window.__escapeTip.textContent };
    })()`);
    assert.ok(after.replaced && after.focused, JSON.stringify(after));
    assert.ok(!after.visible && !after.described, `Escape must survive a rebuild: ${JSON.stringify(after)}`);
    // Returning via real keyboard navigation is a new request to open the tooltip.
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    const reopened = await b.evaluate(`({ focused: document.activeElement.textContent.includes('23万'),
      described: document.activeElement.getAttribute('aria-describedby'),
      visible: getComputedStyle(window.__escapeTip).display !== 'none' })`);
    assert.ok(reopened.focused && reopened.described && reopened.visible, JSON.stringify(reopened));
  });

  await t.test('hover remains associated across repeated bar rebuilds and preserves text selection', async () => {
    await reset(b, { stored: 'pill' });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    await delay(200);
    const point = await b.evaluate(`(() => {
      const item = [...document.querySelector('.zusage-root .zu-main').querySelectorAll('.it')].find(el => el.textContent.includes('12.5万'));
      const r = item.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await b.waitFor(`document.querySelector('.zusage-tip-root').style.display === 'block'`, 'hover tooltip did not open');
    for (const total of [230000, 330000]) {
      const next = JSON.parse(JSON.stringify(payload));
      next.recent[0].last_turn.total = total;
      next.recent[0].last_turn.input = total - 30000;
      await b.evaluate(`window.__zusageUpdate(${JSON.stringify(next)})`);
      const text = await b.evaluate(`document.querySelector('.zusage-tip-root').textContent`);
      assert.match(text, total === 230000 ? /20万/ : /30万/);
    }
    const selected = await b.evaluate(`(() => {
      const tip = document.querySelector('.zusage-tip-root');
      /* v711 §10.3：目标四卡 .zu-stat-time 页脚退出——选区锚改 Inspector 键值/右侧完整时间节点 */
      const el = tip.querySelector('.rt-models .rt-row span') || tip.querySelector('.zu-ins-v') || tip.querySelector('.zu-ins-range-time');
      const range = document.createRange(); range.selectNodeContents(el);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    })()`);
    assert.ok(selected);
    const changed = JSON.parse(JSON.stringify(payload));
    changed.recent[0].last_turn.total = 330000;
    changed.recent[0].last_turn.input = 400000;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(changed)})`);
    assert.equal(await b.evaluate(`getSelection().toString()`), selected);
    await b.evaluate(`getSelection().removeAllRanges()`);
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(changed)})`);
    assert.match(await b.evaluate(`document.querySelector('.zusage-tip-root').textContent`), /40万/);
  });

  await t.test('focused and hovered items keep independent tooltips during a rebuild', async () => {
    await reset(b, { stored: 'pill' });
    const point = await b.evaluate(`(() => {
      const items = document.querySelectorAll('.zusage-root .zu-main .it');
      const focused = items[1], hovered = items[2];
      focused.focus(); focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.__focusIndex = 1; window.__hoverIndex = 2;
      const r = hovered.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    await delay(200);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await b.waitFor(`document.querySelectorAll('.zusage-root .zu-main .it')[2].hasAttribute('aria-describedby')`);
    const changed = JSON.parse(JSON.stringify(payload));
    changed.recent[0].last_turn.total = 230000;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(changed)})`);
    const state = await b.evaluate(`(() => {
      const items = document.querySelectorAll('.zusage-root .zu-main .it');
      return { focused: document.activeElement === items[1], described: items[2].getAttribute('aria-describedby'), text: document.querySelector('.zusage-tip-root').textContent };
    })()`);
    assert.ok(state.focused && state.described, JSON.stringify(state));
    assert.match(state.text, /会话累计/);
  });

  await t.test('default bar returns to the input card after an initially active highspeed exits', async () => {
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear();
      localStorage.setItem('zusage3.theme', 'pill');
      // In the active host surface the inner card is visually transparent and borderless.
      const style = document.createElement('style');
      style.textContent = '.highspeed-composer-surface #card-b{border:0;background:transparent}';
      document.head.appendChild(style);
      window.__highspeedInput = document.querySelector('#card-b textarea');
      window.__highspeedInput.setAttribute('data-testid', 'v4-composer-input');
      window.__highspeedCard = document.querySelector('#card-b');
      window.__highspeedCard.setAttribute('data-composer-layout', 'stacked');
      window.__highspeedOuter = document.querySelector('#highspeed');
      window.__highspeedOuter.classList.add('chat-composer-input-surface');
    })()`);
    await b.evaluate(overlay);
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2 &&
      [...document.querySelectorAll('.zusage-root')].every(bar => getComputedStyle(bar).display !== 'none')`);
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const initial = await b.evaluate(`(() => {
      const bar = document.querySelectorAll('.zusage-root')[1], card = window.__highspeedCard, outer = window.__highspeedOuter;
      window.__highspeedBar = bar;
      return { theme: bar.dataset.zusageTheme, cardBg: getComputedStyle(card).backgroundColor,
        cardBorder: getComputedStyle(card).borderTopWidth, barBg: getComputedStyle(bar).backgroundColor,
        outerBg: getComputedStyle(outer).backgroundColor, outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(initial.theme, 'pill');
    assert.equal(initial.cardBg, 'rgba(0, 0, 0, 0)', JSON.stringify(initial));
    assert.equal(initial.cardBorder, '0px', JSON.stringify(initial));
    assert.equal(initial.barBg, initial.outerBg, JSON.stringify(initial));
    const click = async expression => {
      const point = await b.evaluate(`(() => {
        const el = ${expression};
        if (!el) throw new Error('click target missing: ' + ${JSON.stringify(expression)});
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = el.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hit: !!hit && (hit === el || el.contains(hit)) };
      })()`);
      assert.equal(point.hit, true, JSON.stringify(point));
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    await click(`window.__highspeedBar.querySelector('.zu-gear')`);
    /* 打开的面板是文档里唯一在档的一片（关闭态不在文档）：在档面板按「那一片」取，不按实例序下标；
     * 后面对 __highspeedBar 的主题断言证明开的是 highspeed 这一片 */
    await b.waitFor(`document.querySelectorAll('.zu-settings.open').length === 1`, 'highspeed settings did not open');
    await click(`document.querySelector('.zu-settings').querySelector('.zu-navitem[data-sec="display"]')`);
    await click(`document.querySelector('.zu-settings').querySelector('.zu-theme-choice[value="default"]')`);
    await b.waitFor(`window.__highspeedBar.dataset.zusageTheme === 'default'`, 'real theme selection did not switch to default');
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await b.evaluate(`window.__highspeedOuter.classList.remove('highspeed-composer-surface');
      window.__highspeedOuter.removeAttribute('data-highspeed-composer');`);
    await delay(1400); // More than two coordinator ticks; all host nodes stay in place.
    const after = await b.evaluate(`(() => {
      const card = window.__highspeedCard, outer = window.__highspeedOuter, bar = window.__highspeedBar;
      return { sameInput: card.querySelector('textarea') === window.__highspeedInput && window.__highspeedInput.isConnected,
        sameCard: card.isConnected && outer.contains(card), sameBar: bar.isConnected,
        theme: bar.dataset.zusageTheme, insideCard: bar.parentElement === card,
        inCardClass: bar.classList.contains('zu-in'), position: getComputedStyle(bar).position,
        cardBg: getComputedStyle(card).backgroundColor, outerMargin: outer.style.marginBottom,
        cardMargin: card.style.marginBottom };
    })()`);
    assert.ok(after.sameInput && after.sameCard && after.sameBar, JSON.stringify(after));
    assert.equal(after.theme, 'default');
    assert.notEqual(after.cardBg, 'rgba(0, 0, 0, 0)', JSON.stringify(after));
    assert.ok(after.insideCard && after.inCardClass, `default bar must mount inside the restored card: ${JSON.stringify(after)}`);
    assert.equal(after.outerMargin, '', JSON.stringify(after));
    assert.equal(after.cardMargin, '', JSON.stringify(after));
  });

  await t.test('host alertdialog and backdrop hide the bar even while plugin settings are open', async () => {
    const modalBrowser = await startBrowser(t);
    await reset(modalBrowser, { stored: 'pill' });
    const gear = await modalBrowser.evaluate(`(() => {
      const el = document.querySelector('.zusage-root .zu-gear'), r = el.getBoundingClientRect();
      const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, hit = document.elementFromPoint(x, y);
      return { x, y, hit: !!hit && (hit === el || el.contains(hit)) };
    })()`);
    assert.equal(gear.hit, true, JSON.stringify(gear));
    await modalBrowser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gear.x, y: gear.y });
    await modalBrowser.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: gear.x, y: gear.y, button: 'left', clickCount: 1 });
    await modalBrowser.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gear.x, y: gear.y, button: 'left', clickCount: 1 });
    await modalBrowser.waitFor(`document.querySelector('.zu-settings').classList.contains('open')`, 'real click did not open plugin settings');
    const fixture = await modalBrowser.evaluate(`(() => {
      window.__modalBars = [...document.querySelectorAll('.zusage-root')];
      /* 打开态面板的引用：宿主模态出现后面板被关闭并整树脱离文档，
       * 关闭态只能凭引用判——document.querySelector 此时查不到 */
      window.__modalPanel = document.querySelector('.zu-settings');
      const backdrop = document.createElement('div');
      backdrop.id = 'host-modal-backdrop';
      backdrop.style.cssText = 'position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.45)';
      document.body.appendChild(backdrop);
      const dialog = document.createElement('div');
      dialog.id = 'host-alertdialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', 'Host confirmation');
      dialog.style.cssText = 'position:fixed;left:500px;top:80px;width:200px;height:120px;z-index:101;background:white';
      document.body.appendChild(dialog);
      const r = backdrop.getBoundingClientRect(), dr = dialog.getBoundingClientRect();
      return { settingsOpen: window.__modalPanel.classList.contains('open'),
        settingsRole: window.__modalPanel.getAttribute('role'),
        dialogRole: dialog.getAttribute('role'), dialogVisible: dr.width > 0 && dr.height > 0,
        backdropWidth: r.width, backdropHeight: r.height, viewportWidth: innerWidth, viewportHeight: innerHeight,
        backdropOpacity: getComputedStyle(backdrop).backgroundColor };
    })()`);
    assert.ok(fixture.settingsOpen && fixture.settingsRole === 'dialog' && fixture.dialogRole === 'alertdialog' && fixture.dialogVisible, JSON.stringify(fixture));
    assert.equal(fixture.backdropWidth, fixture.viewportWidth);
    assert.equal(fixture.backdropHeight, fixture.viewportHeight);
    await modalBrowser.waitFor(`window.__modalBars.every(bar => getComputedStyle(bar).display === 'none')`, 'host alertdialog did not hide all bars');
    const hidden = await modalBrowser.evaluate(`({ visible: window.__modalBars.map(bar => getComputedStyle(bar).display !== 'none'),
      settingsOpen: window.__modalPanel.classList.contains('open'), settingsInDoc: window.__modalPanel.isConnected,
      hostOpen: !!document.querySelector('#host-alertdialog'), backdrop: !!document.querySelector('#host-modal-backdrop') })`);
    assert.ok(hidden.hostOpen && hidden.backdrop, JSON.stringify(hidden));
    assert.deepEqual(hidden.visible, [false, false], `host alertdialog must hide both bars: ${JSON.stringify(hidden)}`);
    assert.equal(hidden.settingsOpen, false, 'hidden bar must close its plugin settings panel');
    assert.equal(hidden.settingsInDoc, false, 'a closed settings panel is detached from the document');
    await modalBrowser.evaluate(`document.querySelector('#host-alertdialog').remove(); document.querySelector('#host-modal-backdrop').remove();`);
    await modalBrowser.waitFor(`window.__modalBars.every(bar => bar.isConnected && getComputedStyle(bar).display !== 'none')`, 'bars did not return after host alertdialog closed');
  });
});

// Exercise the full renderer in Chromium. Hiding the pill is a safe fallback
// when an immovable card leaves no space for it below the composer.
test('pill layout safety browser regressions (isolated fixture)', { skip: skipReason, timeout: 45000 }, async t => {
  const b = await startBrowser(t);

  await t.test('absolute bottom card does not accumulate margin or cover controls', async () => {
    await reset(b, { stored: 'default' });
    const before = await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a'), card = document.querySelector('#card-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px' });
      Object.assign(card.style, { position: 'absolute', top: '124px', left: '0px', right: '0px' });
      const toolbar = card.querySelector('[class="group/toolbar"]');
      toolbar.style.justifyContent = 'center';
      window.__fixedClicks = { tool: 0, send: 0 };
      for (const name of ['tool', 'send']) {
        const button = document.createElement('button');
        button.id = 'fixed-' + name; button.textContent = name;
        button.style.cssText = 'width:120px;height:26px';
        button.addEventListener('click', () => window.__fixedClicks[name]++);
        toolbar.appendChild(button);
      }
      window.__fixedCardTop = card.getBoundingClientRect().top;
      return { cardTop: window.__fixedCardTop, margin: parseFloat(getComputedStyle(card).marginBottom),
        position: getComputedStyle(card).position, paneBottom: pane.getBoundingClientRect().bottom };
    })()`);
    assert.equal(before.position, 'absolute', JSON.stringify(before));
    assert.equal(before.margin, 0, JSON.stringify(before));
    assert.equal(before.paneBottom, 900, JSON.stringify(before));
    await choose(b, 'pill');
    await delay(60);
    const observed = await b.evaluate(`(async () => {
      const card = document.querySelector('#card-a');
      const controls = [card.querySelector('textarea'), card.querySelector('[data-testid="chat-context-usage-trigger"]'),
        document.querySelector('#fixed-tool'), document.querySelector('#fixed-send')];
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
      const samples = [], start = performance.now();
      while (performance.now() - start < 1300) {
        const bar = document.querySelector('#zusage-bar');
        const style = bar && getComputedStyle(bar), r = bar && rect(bar), c = rect(card);
        const visible = !!bar && bar.isConnected && style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && r.right > r.left && r.bottom > r.top;
        samples.push({ at: Math.round(performance.now() - start), margin: parseFloat(getComputedStyle(card).marginBottom),
          card: c, bar: r, visible, visibility: style.visibility, display: style.display,
          gapAbove: visible ? r.top - c.bottom : null,
          gapBelow: visible ? innerHeight - r.bottom : null,
          covered: controls.filter(el => visible && overlap(r, rect(el))).map(el => el.id || el.tagName),
          barHits: controls.map(el => { const r = rect(el), hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            return visible && !!hit && (hit === bar || bar.contains(hit)); }) });
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { samples, elapsed: performance.now() - start, fixedTop: window.__fixedCardTop,
        points: ['tool', 'send'].map(name => { const r = rect(document.querySelector('#fixed-' + name));
          return { name, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; }) };
    })()`);
    for (const point of observed.points) {
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    }
    const clicks = await b.evaluate('window.__fixedClicks');
    const samples = observed.samples, middle = samples[Math.floor(samples.length / 2)], last = samples[samples.length - 1];
    const problems = [], recent = samples.slice(-4).map(s => s.margin);
    if (observed.elapsed < 1000 || samples.length < 10) problems.push('observation shorter than 1s');
    if (samples.some(s => Math.abs(s.card.top - observed.fixedTop) > 1)) problems.push('absolute card moved despite fixed top');
    if (last.margin > middle.margin + 1 || Math.max(...recent) - Math.min(...recent) > 1) problems.push('margin-bottom continues to grow');
    if (samples.some(s => s.covered.length || s.barHits.some(Boolean))) problems.push('pill covers an input or toolbar control');
    if (samples.some(s => s.visible && (s.bar.top < 0 || s.bar.bottom > 900))) problems.push('visible pill leaves the viewport');
    if (clicks.tool !== 1 || clicks.send !== 1) problems.push('real pointer click did not reach both controls');
    assert.deepEqual(problems, [], JSON.stringify({ before, problems, clicks, ...observed }));
    // Unsafe layouts must degrade to the designed "safe hide" (visibility,
    // element stays mounted and can come back), not display:none disappearance.
    const lastBar = await b.evaluate(`(() => { const bar = document.querySelector('#zusage-bar');
      return { connected: !!bar && bar.isConnected, display: bar && getComputedStyle(bar).display,
        visibility: bar && getComputedStyle(bar).visibility }; })()`);
    assert.ok(lastBar.connected && lastBar.display !== 'none', JSON.stringify(lastBar));
    assert.equal(lastBar.visibility, 'hidden', JSON.stringify(lastBar));
    // Switching back to the default theme must fully restore the bar even after
    // pillUnsafe hid it (visibility is a pill-only state; regression used to
    // leave the bar permanently invisible).
    await choose(b, 'default');
    await b.waitFor(`(() => { const bar = document.querySelector('#zusage-bar'); const s = bar && getComputedStyle(bar);
      return bar && bar.isConnected && s.display !== 'none' && s.visibility === 'visible'; })()`,
      'bar did not become visible again after leaving pill theme');
  });

  await t.test('stacked pane shells contain each pill and leave the lower controls clickable', async () => {
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    const before = await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear(); localStorage.setItem('zusage3.theme', 'pill');
      const upper = document.querySelector('#pane-a'), lower = document.querySelector('#pane-b');
      upper.setAttribute('data-testid', 'v4-pane-shell-top');
      Object.assign(upper.style, { position: 'fixed', top: '0px', bottom: 'auto', left: '50px', height: '450px',
        display: 'flex', flexDirection: 'column', justifyContent: 'end' });
      Object.assign(lower.style, { position: 'fixed', top: '450px', bottom: 'auto', left: '50px', height: '450px',
        display: 'flex', flexDirection: 'column', justifyContent: 'end' });
      upper.querySelector('textarea').setAttribute('data-testid', 'v4-composer-input');
      const action = document.createElement('button');
      action.id = 'lower-action'; action.textContent = 'Lower pane action';
      action.style.cssText = 'position:absolute;top:2px;left:120px;width:200px;height:30px';
      window.__lowerClicks = 0; action.addEventListener('click', () => window.__lowerClicks++);
      lower.appendChild(action);
      const a = upper.getBoundingClientRect(), z = lower.getBoundingClientRect();
      return { upperId: upper.getAttribute('data-pane-id'), upperTestid: upper.getAttribute('data-testid'),
        lowerId: lower.getAttribute('data-pane-id'), upper: [a.left, a.top, a.right, a.bottom],
        lower: [z.left, z.top, z.right, z.bottom] };
    })()`);
    assert.equal(before.upperId, 'a', JSON.stringify(before));
    assert.equal(before.upperTestid, 'v4-pane-shell-top', JSON.stringify(before));
    assert.equal(before.lowerId, 'b', JSON.stringify(before));
    assert.equal(before.upper[3], before.lower[1], JSON.stringify(before));
    await b.evaluate(overlay);
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2`, 'both stacked panes must mount');
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
    await delay(100);
    const observed = await b.evaluate(`(async () => {
      const upper = document.querySelector('#pane-a'), lower = document.querySelector('#pane-b');
      const action = document.querySelector('#lower-action');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
      const samples = [], start = performance.now();
      while (performance.now() - start < 1300) {
        const bars = [...document.querySelectorAll('.zusage-root')], actionRect = rect(action);
        const mapped = [document.querySelector('#zusage-bar'), bars.find(bar => bar.id !== 'zusage-bar')].map((bar, i) => {
          if (!bar) return { missing: true };
          const style = getComputedStyle(bar), r = rect(bar), pane = rect(i === 0 ? upper : lower);
          const visible = bar.isConnected && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0;
          return { visible, rect: r, pane, outside: visible && (r.left < pane.left - 1 || r.right > pane.right + 1 ||
            r.top < pane.top - 1 || r.bottom > pane.bottom + 1), coversLowerAction: visible && overlaps(r, actionRect) };
        });
        const x = (actionRect.left + actionRect.right) / 2, y = (actionRect.top + actionRect.bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        samples.push({ at: Math.round(performance.now() - start), bars: mapped,
          lowerHit: !!hit && (hit === action || action.contains(hit)) });
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const r = rect(action);
      return { samples, elapsed: performance.now() - start, point: { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...observed.point });
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...observed.point, button: 'left', clickCount: 1 });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...observed.point, button: 'left', clickCount: 1 });
    const clicks = await b.evaluate('window.__lowerClicks');
    const problems = [];
    if (observed.elapsed < 1000) problems.push('observation shorter than 1s');
    if (observed.samples.some(s => s.bars.some(bar => bar.missing))) problems.push('a pane instance disappeared');
    if (observed.samples.some(s => s.bars.some(bar => bar.outside))) problems.push('visible pill exceeds its pane shell');
    if (observed.samples.some(s => !s.lowerHit || s.bars.some(bar => bar.coversLowerAction))) problems.push('pill covers lower pane action');
    if (clicks !== 1) problems.push('real pointer click did not reach lower pane action');
    assert.deepEqual(problems, [], JSON.stringify({ before, problems, clicks, ...observed }));
  });

  for (const startTop of [360, 420]) {
    await t.test(`plain upper textarea ${startTop < 405 ? 'starts above' : 'crosses'} the 45% threshold`, async () => {
      await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
      const token = Math.random().toString(36).slice(2);
      await b.call('Page.navigate', { url: b.url + '?case=' + token });
      await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
      const before = await b.evaluate(`(() => {
        document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
        localStorage.clear(); localStorage.setItem('zusage3.theme', 'pill');
        const upper = document.querySelector('#pane-a'), lower = document.querySelector('#pane-b');
        upper.setAttribute('data-testid', 'v4-pane-shell-top');
        Object.assign(upper.style, { position: 'fixed', top: '0px', bottom: 'auto', left: '50px', height: '530px',
          display: 'flex', flexDirection: 'column', justifyContent: 'end' });
        Object.assign(lower.style, { position: 'fixed', top: '580px', bottom: 'auto', left: '50px', height: '320px',
          display: 'flex', flexDirection: 'column', justifyContent: 'end' });
        const input = upper.querySelector('textarea');
        upper.style.height = (upper.getBoundingClientRect().height + ${startTop} - input.getBoundingClientRect().top) + 'px';
        window.__plainInput = input; window.__plainEvents = [];
        window.__plainObserver = new MutationObserver(records => {
          for (const record of records) for (const [kind, nodes] of [['added', record.addedNodes], ['removed', record.removedNodes]]) {
            for (const node of nodes) if (node.nodeType === 1 && node.classList.contains('zusage-root'))
              window.__plainEvents.push({ kind, id: node.id, at: Math.round(performance.now()) });
          }
        });
        window.__plainObserver.observe(document.body, { childList: true, subtree: true });
        return { top: input.getBoundingClientRect().top, threshold: innerHeight * 0.45,
          testid: input.getAttribute('data-testid'), upperId: upper.getAttribute('data-pane-id'),
          upperBottom: upper.getBoundingClientRect().bottom, lowerTop: lower.getBoundingClientRect().top };
      })()`);
      assert.equal(before.testid, null, JSON.stringify(before));
      assert.equal(before.upperId, 'a', JSON.stringify(before));
      assert.ok(Math.abs(before.top - startTop) <= 1 && before.upperBottom < before.lowerTop, JSON.stringify(before));
      await b.evaluate(overlay);
      const observed = await b.evaluate(`(async () => {
        const samples = [], start = performance.now(); let firstBars = null;
        while (performance.now() - start < 2100) {
          const bars = [...document.querySelectorAll('.zusage-root')];
          if (!firstBars && bars.length === 2 && bars.every(bar => getComputedStyle(bar).display !== 'none')) firstBars = bars;
          samples.push({ top: window.__plainInput.getBoundingClientRect().top, count: bars.length,
            positions: bars.map(bar => ({ top: bar.getBoundingClientRect().top, visible: getComputedStyle(bar).display !== 'none' })),
            connected: firstBars && firstBars.map(bar => bar.isConnected) });
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        window.__plainObserver.disconnect();
        return { elapsed: performance.now() - start, samples, events: window.__plainEvents, sameInput: window.__plainInput.isConnected };
      })()`);
      const last = observed.samples[observed.samples.length - 1];
      assert.ok(observed.elapsed >= 2000 && observed.sameInput, JSON.stringify({ before, ...observed }));
      if (startTop > before.threshold) assert.ok(observed.samples.some(s => s.top < before.threshold), `input did not cross 45%: ${JSON.stringify({ before, ...observed })}`);
      assert.equal(last.count, 2, `both panes need an instance: ${JSON.stringify({ before, ...observed })}`);
      assert.ok(last.positions.some(p => p.visible && p.top < before.lowerTop), `upper pane needs a visible pill: ${JSON.stringify({ before, ...observed })}`);
      assert.deepEqual(observed.events.map(event => event.kind), ['added', 'added'], JSON.stringify({ before, ...observed }));
      assert.ok(observed.samples.filter(s => s.connected).length > 0 && observed.samples.filter(s => s.connected)
        .every(s => s.count === 2 && s.connected.every(Boolean) && s.positions.every(p => p.visible)), JSON.stringify({ before, ...observed }));
    });
  }

  await t.test('ghosted upper composer (inert/opacity-0) is not promoted to an instance', async () => {
    // v143 added a candidate pre-filter (opacity:0/inert composers are not
    // promoted) to stop mount/unmount flapping; lock it with a real fixture —
    // without it a composer hidden by the host ghost shell spawns a bar anyway.
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    const fixture = await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear(); localStorage.setItem('zusage3.theme', 'pill');
      const upper = document.querySelector('#pane-a');
      upper.setAttribute('data-testid', 'v4-pane-shell-top');
      Object.assign(upper.style, { position: 'fixed', top: '0px', bottom: 'auto', left: '50px', height: '530px',
        display: 'flex', flexDirection: 'column', justifyContent: 'end' });
      const input = upper.querySelector('textarea');
      input.setAttribute('inert', '');
      input.style.opacity = '0';
      window.__ghostEvents = [];
      window.__ghostObserver = new MutationObserver(records => {
        for (const record of records) for (const [kind, nodes] of [['added', record.addedNodes], ['removed', record.removedNodes]]) {
          for (const node of nodes) if (node.nodeType === 1 && node.classList.contains('zusage-root'))
            window.__ghostEvents.push({ kind, id: node.id, at: Math.round(performance.now()) });
        }
      });
      window.__ghostObserver.observe(document.body, { childList: true, subtree: true });
      return { upperInert: input.inert, upperOpacity: getComputedStyle(input).opacity };
    })()`);
    assert.equal(fixture.upperInert, true, JSON.stringify(fixture));
    assert.equal(fixture.upperOpacity, '0', JSON.stringify(fixture));
    await b.evaluate(overlay);
    await delay(1600);
    const observed = await b.evaluate(`({ events: window.__ghostEvents,
      bars: [...document.querySelectorAll('.zusage-root')].map(bar => ({ id: bar.id, display: getComputedStyle(bar).display })) })`);
    // Only the lower (visible) pane may be promoted; the ghosted composer must
    // not spawn an instance at any point (no add/remove flapping either).
    assert.equal(observed.bars.length, 1, JSON.stringify(observed));
    assert.deepEqual(observed.events.map(event => event.kind), ['added'], JSON.stringify(observed));
  });

  await t.test('zero-margin bottom dock keeps both 8px gaps after padding changes from 0 to 16', async () => {
    await reset(b, { stored: 'default' });
    const before = await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a'), card = document.querySelector('#card-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px',
        display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '0px' });
      return { margin: parseFloat(getComputedStyle(card).marginBottom), padding: parseFloat(getComputedStyle(pane).paddingBottom) };
    })()`);
    assert.equal(before.margin, 0, JSON.stringify(before));
    assert.equal(before.padding, 0, JSON.stringify(before));
    await choose(b, 'pill');
    const measure = async () => b.evaluate(`(() => {
      const pane = document.querySelector('#pane-a'), card = document.querySelector('#card-a'), bar = document.querySelector('#zusage-bar');
      const p = pane.getBoundingClientRect(), c = card.getBoundingClientRect(), r = bar.getBoundingClientRect();
      return { padding: parseFloat(getComputedStyle(pane).paddingBottom), dockHeight: p.height,
        cardHeight: c.height, barHeight: r.height, visible: getComputedStyle(bar).display !== 'none',
        above: r.top - c.bottom, below: innerHeight - r.bottom, margin: parseFloat(getComputedStyle(card).marginBottom) };
    })()`);
    await delay(1200);
    const zero = await measure();
    await b.evaluate(`document.querySelector('#pane-a').style.paddingBottom = '16px'`);
    await delay(1200);
    const sixteen = await measure();
    for (const m of [zero, sixteen]) {
      assert.ok(m.visible && m.barHeight > 0, JSON.stringify({ before, zero, sixteen }));
      assert.ok(m.dockHeight >= m.cardHeight + m.barHeight + 16, `fixture has insufficient space: ${JSON.stringify({ before, zero, sixteen })}`);
      assert.ok(Math.abs(m.above - 8) <= 1, `gap above at padding ${m.padding}: ${JSON.stringify({ before, zero, sixteen })}`);
      assert.ok(Math.abs(m.below - 8) <= 1, `gap below at padding ${m.padding}: ${JSON.stringify({ before, zero, sixteen })}`);
    }
    assert.equal(zero.padding, 0, JSON.stringify({ before, zero, sixteen }));
    assert.equal(sixteen.padding, 16, JSON.stringify({ before, zero, sixteen }));
  });

  // v232 速度柱状图：真实鼠标悬停柱体切换信息卡/cur、离开回落最新段；键盘聚焦切卡
  // 且悬停/推送期间焦点不被整卡重建销毁（事件链此前零覆盖，删除全链测试仍绿的教训）。
  await t.test('v232 speed chart: real-mouse bar hover swaps the card and focus survives rebuilds', async () => {
    await reset(b, {});
    await b.evaluate(`(() => {
      const p = ${JSON.stringify(payload)};
      const row = (p.recent || [])[0];
      const t0 = new Date(2026, 10, 3, 13, 40).getTime();
      row.avg_tps = 130.3;
      row.speed_segs = Array.from({ length: 10 }, (_, i) => ({ v: 100 + i * 2, t: t0 + i * 60000 }));
      window.__zusageUpdate(p);
    })()`);
    await b.waitFor(`!!document.querySelector('.zusage-root .zu-main .it')`, 'bar cells missing');
    const cell = await b.evaluate(`(() => {
      const r = document.querySelector('.zusage-root .zu-main .it').getBoundingClientRect();
      return { x: r.x + r.width * 0.4, y: r.y + r.height * 0.6 };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cell.x, y: cell.y });
    await b.waitFor(`document.getElementById('zusage-tip') && getComputedStyle(document.getElementById('zusage-tip')).display === 'block'`, 'speed tip did not open');
    await b.waitFor(`!!document.querySelector('#zusage-tip .zu-sc-col')`, 'chart missing in speed tip');
    // v240/v242 基本面:柱数=10、默认无卡无 cur、表头文案;相邻读数/时间标签不重叠(真实 DOM 几何)
    assert.equal(await b.evaluate(`document.querySelectorAll('#zusage-tip .zu-sc-col').length`), 10, 'must render exactly 10 bars');
    assert.equal(await b.evaluate(`document.querySelector('#zusage-tip .zu-sc-card') === null && document.querySelector('#zusage-tip .zu-sc-col.cur') === null`), true, 'default state must have no info card and no cur');
    assert.equal(await b.evaluate(`document.querySelector('#zusage-tip .zu-sc-title').textContent`), '最近 10 轮');
    const noOverlap = await b.evaluate(`(() => {
      const cols = [...document.querySelectorAll('#zusage-tip .zu-sc-col')];
      const groups = [cols.map(c => c.querySelector('.zu-sc-val')),
        cols.map(c => c.querySelectorAll('.zu-sc-x b')[0]),
        cols.map(c => c.querySelectorAll('.zu-sc-x b')[1])];
      for (const g of groups) {
        const rs = g.filter(Boolean).map(el => el.getBoundingClientRect());
        rs.sort((p, q) => p.left - q.left);
        for (let i = 1; i < rs.length; i++) if (rs[i].left < rs[i - 1].right - 0.5) return false;
      }
      return true;
    })()`);
    assert.equal(noOverlap, true, 'adjacent readings/time labels must not overlap');
    const bar = await b.evaluate(`(() => {
      const r = document.querySelectorAll('#zusage-tip .zu-sc-col')[2].getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height * 0.5 };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x, y: bar.y });
    await b.waitFor(`document.querySelector('#zusage-tip .zu-sc-card-k').textContent.indexOf('第 3 轮') === 0`, 'info card did not switch to seg 3');
    const curAt = await b.evaluate(`[...document.querySelectorAll('#zusage-tip .zu-sc-col')].findIndex(c => c.classList.contains('cur'))`);
    assert.equal(curAt, 2, 'cur must move to the hovered bar');
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cell.x, y: cell.y });
    await b.waitFor(`!document.querySelector('#zusage-tip .zu-sc-card')`, 'v240: info card must disappear when leaving the chart');
    // 键盘聚焦第 5 根：信息卡切换，焦点保持在柱上
    await b.evaluate(`document.querySelectorAll('#zusage-tip .zu-sc-col')[4].focus()`);
    await b.waitFor(`document.querySelector('#zusage-tip .zu-sc-card-k').textContent.indexOf('第 5 轮') === 0`, 'focus did not switch the info card');
    const focusKept = await b.evaluate(`document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-i')`);
    assert.equal(focusKept, '4', 'focused bar must keep focus');
    // 聚焦期间新快照推送（render 接管 speedFollow 焦点守卫）：整卡不重建、焦点不丢
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
    await delay(150);
    const focusKept2 = await b.evaluate(`document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-i')`);
    assert.equal(focusKept2, '4', 'snapshot push while focused must not destroy focus');
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  });
});
