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

  /* 窄档真实空位（speed-chip-stable-slot.md（git 历史）「窄档按真实空位」）：v455 起宽度随内容，roomy 只管窄档下带状态词面的
   * 标签显示/隐藏——整条进了窄档但仍有大量空位时，带状态词的速度面显示状态词（条上 zu-sp-roomy，空位 = 容器宽 − 其它格
   * 未折叠时的窄面宽）；空位不够立即收成「图标 + 数值」；完成态（无状态词）始终无标签并带单位；回升要多出 FOLD_HYS（24px）
   * 空位（迟滞）。宽度在两种 roomy 状态下都落在下限/上限之间。 */
test('narrow bar with room to spare: tagged faces keep their label while there is room, collapse to icon + value without room, come back with hysteresis; the final face stays labelless with its unit', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);
    await reset(b, { withKernel: true });
    await bind();
    const state = () => b.evaluate(`(() => { const c = window.__liveProbe.cell(); const bar = c && c.closest('.zusage-root'); if (!bar) return null; const main = c.closest('.zu-main');
      let others = 0; [...main.children].forEach(e => { if (e !== c && e.dataset.zuFolded !== '1') others += e.getBoundingClientRect().width; });
      return { narrow: bar.classList.contains('zu-narrow'), roomy: bar.classList.contains('zu-sp-roomy'), main: main.clientWidth, others: Math.round(others * 10) / 10,
        font: parseFloat(getComputedStyle(c).fontSize), w: Math.round(c.getBoundingClientRect().width * 100) / 100 }; })()`);
    const setWidth = async w => { await b.evaluate(`document.querySelector('#pane-a').style.width = '${w}px'`); await delay(700); return state(); };
    let on = null;
    const seen = [];
    for (const w of [1100, 1000, 900, 800, 700, 640, 600, 560, 520, 480]) { const st = await setWidth(w); seen.push([w, st]); if (st && st.narrow && st.roomy) { on = { w, st }; break; } }
    assert.ok(on, `a pane width where the bar is narrow yet has room for the mid slot was found — ${JSON.stringify(seen)}`);
    assert.ok(on.st.main - on.st.others >= ZU_SLOT_PX(on.st.font, 'narrow') + ZU_SPEED_GAP_PX + 24, `room is measured without the speed cell itself (${on.st.main} − ${on.st.others} ≥ 6.6em + 10px gap = ${ZU_SLOT_PX(on.st.font, 'narrow') + ZU_SPEED_GAP_PX}px + 24)`);
    await face('思考');
    const g1 = await geo();
    assert.equal(g1.roomy, true);
    assert.ok(g1.labelRect[2] > 0, 'a tagged face shows its label on a narrow bar that has room');
    assert.ok(Math.abs(g1.cell[2] - ZU_SLOT_PX(g1.fontPx, 'narrow')) <= 0.5, `tagged face keeps the fixed slot width on a narrow bar (${g1.cell[2]}px vs ${ZU_SLOT_PX(g1.fontPx, 'narrow')}px @ ${g1.fontPx}px)`);
    let off = null;
    const seen2 = [];
    for (const w of [on.w - 60, on.w - 120, on.w - 180, on.w - 240, 540, 470, 420]) { const st = await setWidth(w); seen2.push([w, st]); if (st && st.narrow && !st.roomy) { off = { w, st }; break; } }
    assert.ok(off, `a narrower width where the mid slot no longer fits was found — on ${JSON.stringify(on.st)} then ${JSON.stringify(seen2)}`);
    await delay(900);
    assert.equal((await state()).roomy, false, 'stays collapsed: the room is judged with the other cells unfolded, so folding them cannot bring the mid slot back');
    const g2 = await geo();
    assert.equal(g2.roomy, false);
    assert.equal(g2.labelRect[2], 0, 'without room the label is hidden again');
    assert.ok(Math.abs(g2.cell[2] - ZU_SLOT_PX(g2.fontPx, 'narrow')) <= 0.5, `collapsed to icon + value at the same fixed width (${g2.cell[2]}px vs ${ZU_SLOT_PX(g2.fontPx, 'narrow')}px @ ${g2.fontPx}px)`);
    assert.equal(g2.cell[2], g1.cell[2], 'showing or hiding the label does not change the slot width');
    /* 两次量的分栏宽度不同，位置本就会变；更窄时别的格可能按优先级折叠了：仍显示的格，宽高应与之前一致（窄档面没变） */
    const boxes = g => Object.fromEntries(g.cells.filter(([k]) => k !== 'speed').map(([k, r]) => [k, [r[2], r[3]]]));
    const b1 = boxes(g1), b2 = boxes(g2);
    for (const [k, box] of Object.entries(b2)) assert.deepEqual(box, b1[k], `cell ${k} keeps its narrow-face size in both states`);
    await push(10, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
    await face('');
    const g3 = await geo();
    assert.ok(g3.unitRect[2] > 0 && g3.unitRect[2] < 40, `the final face keeps its unit on a narrow bar without room (unit box ${g3.unitRect[2]}px)`);
    assert.ok(Math.abs(g3.cell[2] - ZU_SLOT_PX(g3.fontPx, 'narrow')) <= 0.5, `the final face keeps the same fixed width (${g3.cell[2]}px vs ${ZU_SLOT_PX(g3.fontPx, 'narrow')}px @ ${g3.fontPx}px)`);
    /* 迟滞：从收起状态一档档拉宽，记下回升的宽度；再从回升处一档档收窄，记下又收起的宽度。两个阈值不同（回升要多出
     * FOLD_HYS 的空位），所以回升宽度应当明显大于收起宽度。空位的口径在实现里是探针量的「其它格未折叠窄面宽」
     * （系统状态格按最宽面保守计），这里不自己算，只看行为。 */
    let backOn = null;
    for (let w = off.w + 10; w <= on.w; w += 10) { const st = await setWidth(w); if (st && st.narrow && st.roomy) { backOn = w; break; } }
    assert.notEqual(backOn, null, `widening brings the mid slot back (off at ${off.w}px, on at ${on.w}px)`);
    let offAgain = null;
    for (let w = backOn - 10; w >= off.w; w -= 10) { const st = await setWidth(w); if (st && st.narrow && !st.roomy) { offAgain = w; break; } }
    assert.notEqual(offAgain, null, 'narrowing again collapses it');
    assert.ok(backOn - offAgain >= 20, `hysteresis: it comes back only with extra room (on at ${backOn}px, off again at ${offAgain}px)`);
});
