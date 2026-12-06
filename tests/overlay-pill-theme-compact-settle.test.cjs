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
const { createCompactChipChain, sharedBrowser } = require('./helpers/pill-theme-compact-chain.cjs');

const getB = sharedBrowser();

test('repeated layout changes (pane width, host button width) always settle: no flip-flop between host, git chip and rate chip', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
    const pane = await setup(275);
    const steps = [[pane - 140, false], [pane - 190, false], [pane - 250, true], [pane - 320, true], [pane - 200, true], [pane - 90, false], [pane, false]];
    for (const [width, wide] of steps) {
      await b.evaluate(`(() => { document.getElementById('pane-a').style.width = '${width}px';
        const p = document.querySelector('#pane-a .hplan'); p.classList.toggle('wide', ${wide}); if (${wide}) p.dataset.full = '150'; else delete p.dataset.full; return true; })()`);
      const seen = [];
      for (let i = 0; i < 12; i++) {
        await delay(250);
        /* 翻转过渡期里 chip 与 git chip 会被整行重建短暂卸载/换邻位（tsbGeo 对缺 git 邻位返 null、
         * 缺前导区 room 为 null；CI run 47648321645 linux :39 实证 reading '2' of null）——按本文件
         * 既有 waitFor 模式先等探针可读（chip 与 git 邻位、前导区都在场）再采样：采的是同一几何，
         * 12 拍与「后 6 拍一致」的断言原样，等不到照红。 */
        await b.waitFor(`(() => { const c = document.querySelector('#pane-a .zu-tsb');
          return !!c && !!c.nextElementSibling && c.nextElementSibling.classList.contains('zu-git')
            && !!c.closest('[data-composer-leading-actions]'); })()`,
          'chip/git chip pair did not stay mounted during the layout flip', 600);
        const g = await geo();
        seen.push([g.tier, g.hostCompact, Math.round(g.git[2]), Math.round(g.room), g.chip[2]]);
      }
      const tail = JSON.stringify(seen.slice(-6));
      assert.equal(new Set(seen.slice(-6).map(x => JSON.stringify(x))).size, 1, `width ${width}, host button ${wide ? 'wide' : 'normal'}: settled for the last 1.5s (${JSON.stringify(seen)})`);
      const [tier, compact, , room] = seen[seen.length - 1];
      /* v469：档位按上限判定（保守），实际 chip 只会比上限窄——未压缩时锁「实际宽度装得下、且不超过档位上限」 */
      if (!compact) {
        const chipW = seen[seen.length - 1][4], cap = { wide: 161.2, mid: 126.1, tight: 85.8 }[tier];
        assert.ok(chipW <= room + 0.5, `${tail}: content-sized chip fits the room it settled in`);
        assert.ok(chipW <= cap + 0.05, `${tail}: chip within the ${tier} cap`);
      }
      else assert.equal(tier, 'tight', `${tail}: the host only stays compacted once the chip cannot yield more`);
    }
});

test('the live width probe (tests/speed-slot-live-probe.js) measures the three compact chip tiers here and restores the chip', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
    await setup(275);
    const probeSrc = fs.readFileSync(path.join(__dirname, 'speed-slot-live-probe.js'), 'utf8');
    const before = await b.evaluate(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return [c.className, c.innerHTML]; })()`);
    const out = await b.evaluate(probeSrc);
    const rows = Object.entries(out.tiers).filter(([name]) => name.includes('精简'));
    assert.equal(rows.length, 9, `3 interface font sizes × 3 compact tiers (${Object.keys(out.tiers).join(', ')})`);
    /* v469：三档是上限——宽度随状态面变（不止一个值），每个面都不超过「档位 em × chip 字号」 */
    const TSB_CAP_EM = { 宽裕: 12.4, 中等: 9.7, 紧张: 6.6 };
    for (const [name, r] of rows) {
      const all = [...r.speedW, ...(r.plainW || [])], cap = TSB_CAP_EM[name.split(' ')[2]] * parseFloat(r.fs);
      assert.ok(all.length >= 2 && new Set(all).size >= 2, `${name}: chip width follows the face (${all})`);
      for (const w of all) assert.ok(w <= cap + 0.05, `${name}: ${w}px within the cap ${cap.toFixed(1)}px`);
      assert.deepEqual(r.overflow, [], `${name}: no value crosses the chip edge`);
    }
    /* 14px 界面字号（chip 13px）下的上限：161.2 / 126.1 / 85.8px——最宽的面不超过它；紧张档没有面顶到上限（按内容定宽） */
    for (const [tier, hi] of Object.entries({ 宽裕: 161.5, 中等: 126.4, 紧张: 86.1 })) {
      const r = out.tiers['14px 精简 ' + tier], w = Math.max(...r.speedW, ...(r.plainW || []));
      assert.ok(w <= hi, `14px 精简 ${tier}: widest face ${w}px over the cap ${hi}px`);
    }
    assert.ok(Math.max(...out.tiers['14px 精简 宽裕'].speedW) >= 160, '宽裕档有面顶到上限（长标签面被上限截住）');
    assert.deepEqual(await b.evaluate(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return [c.className, c.innerHTML]; })()`), before, 'chip restored after the probe');
});
