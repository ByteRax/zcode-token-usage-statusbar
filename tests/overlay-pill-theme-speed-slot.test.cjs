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
  choose,
  themes,
  compareSurface,
  ZU_SLOT_PX,
  ZU_SPEED_GAP_PX,
  speedSlotProbe,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');
const { createBarChain } = require('./helpers/pill-theme-bar-chain.cjs');

test('speed slot through the live data chain (isolated fixture)', { skip: skipReason, timeout: 180000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);

  /* 卡片宽度决定档位：1100px=宽裕；420px=窄档（v455 宽度随内容：标签收起、数值与单位保留）；
     药丸按卡片宽度走自己的档位。先等档位稳定再推数据。 */
  for (const [name, opts, paneWidth, tierReady] of [
    ['default-wide', { withKernel: true }, 1100, `!bar.classList.contains('zu-tight')`],
    ['right-aligned', { withKernel: true, ls: { 'zusage3.barJust': 'end' } }, 1100, `!bar.classList.contains('zu-tight')`],
    ['default-narrow', { withKernel: true }, 420, `bar.classList.contains('zu-narrow')`],
    ['pill', { withKernel: true, stored: 'pill' }, 1100, `true`],
  ]) {
    await t.test(`${name}: speed cell keeps one width across icon switches and value changes; neighbours stay put`, async () => {
      await reset(b, opts);
      await b.evaluate(`document.querySelector('#pane-a').style.width = '${paneWidth}px'`);
      await b.waitFor(`(() => { const c = window.__liveProbe.cell(); const bar = c && c.closest('.zusage-root'); return !!bar && (${tierReady}); })()`, `${name}: layout tier did not settle`, 400);
      const g = await runChain();
      assertStableSlot(g, name);
      /* v459 固定宽：速度格不随格面变宽变窄，整条与其余格全程不动——默认条的条矩形随卡片，药丸按内容定宽
       * （速度格恒宽后药丸总宽也恒定，居中见下）。邻格矩形（左、上、宽、高）逐面与思考态比较。 */
      for (const snap of [g.estimate, ...g.estimateTicks, g.naked, g.tool, g.estimate2, g.final]) {
        assert.deepEqual(snap.bar, g.think.bar, `${name}: bar box does not move with the face (${snap.label}|${snap.value})`);
        assert.deepEqual(snap.cells.filter(([k]) => k !== 'speed'), g.think.cells.filter(([k]) => k !== 'speed'), `${name}: neighbours stay put (${snap.label}|${snap.value})`);
      }
      assert.equal(g.think.tier, name === 'default-narrow' ? 'narrow' : name === 'pill' ? g.think.tier : 'wide', `${name}: expected tier`);
      if (name === 'right-aligned') {
        assert.match(g.think.barCls, /zu-just-end/, 'right alignment active');
        for (const snap of [g.estimate, ...g.estimateTicks, g.naked, g.tool, g.estimate2, g.final]) assert.equal(snap.scrollLeft, 0, `${name}: no horizontal shift`);
        const last = g.think.cells[g.think.cells.length - 1];
        for (const snap of [g.estimate, g.tool, g.final]) assert.deepEqual(snap.cells[snap.cells.length - 1], last, `${name}: right-most cell fixed`);
      }
      if (name === 'pill') {
        for (const snap of [g.think, g.estimate, ...g.estimateTicks, g.naked, g.tool, g.estimate2, g.final]) {
          assert.ok(Math.abs(snap.barCenter - snap.cardCenter) < 1, `${name}: pill stays centred (bar ${snap.barCenter} vs card ${snap.cardCenter})`);
        }
      }
    });
  }

  await t.test('tool error badge renders from the database snapshot without waiting for the speed coordinator', async () => {
    await reset(b, { withKernel: true });
    await bind();
    await face('思考');
    const t0 = Date.now();
    const withErrors = JSON.parse(JSON.stringify(payload));
    withErrors.recent = withErrors.recent.map(row => row.sid === 'sid_a' ? Object.assign(row, { tools: { total: 3, errors: 1, list: [] } }) : row);
    await b.evaluate(`(() => { window.__zusageUpdate(${JSON.stringify(withErrors)}); return true; })()`);
    await b.waitFor(`!!document.querySelector('#pane-a .it[data-zu-key="tools"] .eb')`, 'error badge did not render', 40);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 400, `error badge appears promptly (${elapsed}ms) while the speed cell is inside its 400ms minimum display`);
    const geo1 = await b.evaluate(`(${liveGeo.toString()})()`);
    assert.deepEqual(geo1.label, '思考', 'speed cell keeps its own cadence');
    /* 窄屏规格「工具错误不随精简隐藏」：逐级收窄卡片。窄档（zu-tight/zu-narrow）只藏次要数字，工具格还在条上时
     * 徽标必须可见；整格折进「···」是更后面的一层（按优先级折叠，非本次范围）。 */
    let sawNarrowWithTools = false;
    for (const width of [700, 620, 560, 500, 450]) {
      await b.evaluate(`document.querySelector('#pane-a').style.width = '${width}px'`);
      await delay(450);                       // 窄宽状态机 250ms 节流 + 迟滞
      const st = await b.evaluate(`(() => { const c = window.__liveProbe.cell(); const bar = c.closest('.zusage-root');
        const tools = bar.querySelector('.it[data-zu-key="tools"]'); const e = tools.querySelector('.eb');
        return { tier: bar.classList.contains('zu-narrow') ? 'narrow' : bar.classList.contains('zu-tight') ? 'tight' : 'wide',
          folded: tools.dataset.zuFolded === '1', visible: !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0 }; })()`);
      if (st.folded) continue;
      assert.ok(st.visible, `error badge visible at ${width}px (${st.tier})`);
      if (st.tier !== 'wide') sawNarrowWithTools = true;
    }
    assert.ok(sawNarrowWithTools, 'a compact tier with the tools cell still on the bar was exercised');
  });

});
