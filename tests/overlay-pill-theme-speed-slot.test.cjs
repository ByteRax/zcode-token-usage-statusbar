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
  SPEED_SLOT_PROBE_SRC,
  LIVE_GEO_SRC,
  ZU_FIT_ADV,
  zuCanonPx,
  zuFitAllow,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');

test('speed slot through the live data chain (isolated fixture)', { skip: skipReason, timeout: 180000 }, async t => {
  const b = await startBrowser(t);
  const H = (state, extra) => `P.header(${JSON.stringify(state)}, ${JSON.stringify(extra || {})})`;
  const T = text => `P.text(${JSON.stringify(text)})`;
  const TOOL = (status, extraSrc) => `P.tool(${JSON.stringify(status)}, ${extraSrc})`;
  const push = (seq, rows) => b.evaluate(`(() => { const P = window.__liveProbe; P.store.set(P.snap(${seq}, [${rows.join(', ')}])); return true; })()`);
  const geo = async () => {
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    return b.evaluate(LIVE_GEO_SRC);
  };
  const face = label => b.waitFor(`(() => {
    const c = window.__liveProbe.cell && window.__liveProbe.cell();
    const l = c && c.querySelector('.zu-sp-label'), v = c && c.querySelector('.zu-sp-val'), live = c && c.querySelector('.zu-live');
    return !!l && !!v && l.textContent === ${JSON.stringify(label)}${label ? '' : " && !/≈/.test(v.textContent) && !/zu-shimmer/.test(live.className)"};
  })()`, `speed face "${label}" did not appear`, 600);
  const bind = () => b.evaluate(`(() => { const P = window.__liveProbe; P.store = P.mkStore(P.snap(1, [P.header('running'), P.text('abc')]));
    P.sessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: P.store }); return true; })()`);

  /* 思考 → 生成 → 读取（工具）→ 生成 → 完成；生成态内再推三次正文让数值变化。返回各态上屏后的几何。 */
  async function runChain() {
    await bind();
    await face('思考');
    const g = { think: await geo() };
    await delay(500);
    await push(2, [H('running'), T('abcdef')]);
    await face('');   // v454 估算与完成态同为空标签面；完成态此刻尚未推送
    g.estimate = await geo();
    g.estimateTicks = [];
    for (const [i, text] of ['abcdefghi', 'abcdefghijkl', 'abcdefghijklmnopq'].entries()) {
      await delay(300);
      await push(3 + i, [H('running'), T(text)]);
      await delay(130);                       // 至少一拍 100ms 心跳
      g.estimateTicks.push(await geo());
    }
    await delay(500);
    await push(6, [H('running'), T('abcdefghijklmnopq'), TOOL('inputStreaming', '{}')]);   // v463：工具入参还在输出、没有 startedAt——无计时面
    await face('正在读取');
    g.naked = await geo();
    await delay(300);
    await push(7, [H('running'), T('abcdefghijklmnopq'), TOOL('running', '{ startedAt: Date.now() }')]);
    await face('读取');
    g.tool = await geo();
    await delay(500);
    await push(8, [H('running'), T('abcdefghijklmnopqrstuvwx'), TOOL('completed', '{ startedAt: Date.now() - 1500 }')]);
    await face('');   // v454 估算与完成态同为空标签面；完成态此刻尚未推送
    g.estimate2 = await geo();
    await push(9, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
    await face('');
    g.final = await geo();
    return g;
  }

  /* 四种布局共用（v459 固定宽）：逐面核对格宽 = 6.6em × 格字号（全部格面同宽）、图标贴左不变形、数值不越格；图标确实切换过 */
  function assertStableSlot(g, label) {
    const all = [g.think, g.estimate, ...g.estimateTicks, g.naked, g.tool, g.estimate2, g.final];
    assert.ok(all.every(Boolean), `${label}: speed cell present in every state`);
    assert.deepEqual(g.think.iconKind, 'think', `${label}: thinking shows the brain icon`);
    assert.deepEqual(g.tool.iconKind, 'tool', `${label}: tool shows the wrench icon`);
    assert.deepEqual(g.final.iconKind, 'bolt', `${label}: final shows the bolt icon`);
    for (const snap of [g.think, g.tool, g.final]) {
      assert.equal(snap.iconAriaHidden, 'true', `${label}: state icon is decorative (aria-hidden); the full text lives in aria-label`);
      assert.equal(snap.focusable, 0, `${label}: speed cell is keyboard reachable (tooltip on focus)`);
    }
    assert.match(g.think.value, /^\d/, `${label}: thinking shows an elapsed time`);
    assert.doesNotMatch(g.estimate.value, /≈/, `${label}: estimate value has no ≈ prefix (v452)`);
    assert.deepEqual(g.tool.label, '读取', `${label}: tool label`);
    assert.doesNotMatch(g.final.value, /≈/, `${label}: final shows the real speed without ≈`);
    assert.deepEqual(g.final.label, '', `${label}: final has no label`);
    /* v463 无计时面（用户「执行 → 正在执行」）：工具入参还在输出（宿主没写 startedAt）时数值位为空，标签换成四字说法；
     * 同一状态一出计时立即换回短状态词 + 数字；全称（aria）仍读 text「读取中」，不读格面标签 */
    assert.deepEqual([g.naked.label, g.naked.value, g.naked.iconKind], ['正在读取', '', 'tool'], `${label}: untimed tool face uses the four-character wording`);
    assert.equal(g.naked.aria, '生成速度 读取中', `${label}: full text is unchanged by the face wording`);
    if (g.naked.labelRect[2] > 0) assert.equal(g.naked.labelClipped, false, `${label}: the four-character label is shown in full`);
    for (const snap of all) assert.equal(snap.tier, g.think.tier, `${label}: layout tier unchanged across the sequence (${snap.label}|${snap.value})`);
    /* v459 全部格面固定宽（speed-chip-stable-slot.md（git 历史）「占位」）：思考/工具/估算/完成态同一宽度，
     * 图标盒不变形且贴左、数值不越格（v454 起估算与完成态/回退同为无标签面）。 */
    const rel = (snap) => [snap.icon[1], snap.icon[2], snap.icon[3], Math.round((snap.icon[0] - snap.cell[0]) * 100) / 100];   // 图标盒：高宽与相对格子左缘的位置
    for (const snap of all) {
      assert.ok(Math.abs(snap.cell[2] - ZU_SLOT_PX(snap.fontPx)) <= 0.5, `${label}: width ${snap.cell[2]}px is not the fixed 6.6em slot (${ZU_SLOT_PX(snap.fontPx)}px @ ${snap.fontPx}px font) (${snap.label}|${snap.value})`);
      assert.deepEqual(rel(snap), rel(g.think), `${label}: icon keeps its size and its place inside the cell (${snap.label}|${snap.value})`);
    }
    /* v462 左内边距 0（用户指示「左侧的 padding 也去掉」）：默认条里图标贴格左缘（= 状态条左缘）；药丸有底色与圆角，
     * 保留左内边距、图标离格左缘正好一个内边距。序列里不进仅图标档（那一档保留两侧内边距，外观不变）。 */
    for (const snap of all) {
      assert.equal(snap.iconOnly, false, `${label}: the sequence never collapses to icon-only (${snap.label}|${snap.value})`);
      const inset = Math.round((snap.icon[0] - snap.cell[0]) * 100) / 100;
      if (snap.pill) {
        assert.ok(snap.padL > 0, `${label}: pill keeps its left padding (${snap.padL}px)`);
        assert.ok(Math.abs(inset - snap.padL) <= 0.02, `${label}: pill icon sits one padding in from the cell edge (${inset}px vs ${snap.padL}px)`);
      } else {
        assert.equal(snap.padL, 0, `${label}: default bar has no left padding (${snap.padL}px)`);
        assert.equal(inset, 0, `${label}: icon is flush with the cell's left edge (${inset}px)`);
      }
    }
    assert.equal(g.final.unit, 't/s', `${label}: the final face carries its unit`);
    assert.ok(g.final.unitRect[2] > 0, `${label}: the final face shows t/s in this layout too (unit box ${g.final.unitRect[2]}px)`);
    /* 图标与文字贴近（v448）：标签可见时标签从文字盒左缘起排、数值紧跟标签（间距恒为 .zu-live 的 gap）；标签隐藏（最窄档）
     * 或为空（完成态）时数值从文字盒左缘起排，即紧跟图标。同一标签下数值左缘不随位数/小数位变化，位数变化只向右伸展；
     * 格内剩余空间全在右侧——数值与单位不越过速度格内容区。 */
    const left = rect => rect && Math.round(rect[0] * 100) / 100;
    const labelAnchor = rect => rect && [rect[0], rect[1], rect[3]];
    const afterLabel = snap => Math.round((snap.val[0] - snap.labelRect[0] - snap.labelRect[2]) * 100) / 100;
    const labelShown = g.think.labelRect[2] > 0;
    /* v460：间隔点去掉后，两字状态词 + 计时在固定宽 6.6em 里完整显示、不被省略（窄档标签本就隐藏，不核对）。
     * 此前带「 · 」时这两类面在 v456/v459 里都是「思…」「执…」 */
    if (labelShown) for (const [name, snap] of [['think', g.think], ['tool', g.tool]]) {
      assert.equal(snap.labelClipped, false, `${label}: the two-character label is shown in full (${name}: ${snap.label} ${snap.value})`);
    }
    if (labelShown) {
      const gap = afterLabel(g.think);
      assert.ok(gap > 0 && gap <= 8, `${label}: value sits right after the label (gap ${gap}px)`);
      for (const [name, snap] of [['tool', g.tool]]) {
        assert.equal(left(snap.labelRect), left(snap.live), `${label}: label starts at the text box's left edge (${name})`);
        assert.ok(Math.abs(afterLabel(snap) - gap) <= 0.02, `${label}: value follows the label (${name}, gap ${afterLabel(snap)})`);
      }
      for (const snap of [g.tool]) assert.deepEqual(labelAnchor(snap.labelRect), labelAnchor(g.think.labelRect), `${label}: label left edge fixed (${snap.label})`);
    }
    for (const snap of [g.estimate, ...g.estimateTicks, g.estimate2, g.final]) assert.equal(snap.labelRect[2], 0, `${label}: labelless faces have no label box (${snap.label})`);
    /* v477：空数值位不再占位（display:none），没有盒子可量——「数值紧跟图标」只对有数值的面成立 */
    for (const snap of labelShown ? [g.estimate, ...g.estimateTicks, g.estimate2, g.final] : all) {
      if (!snap.value) continue;
      assert.equal(left(snap.val), left(snap.live), `${label}: value starts right after the icon (${snap.label}|${snap.value})`);
    }
    /* v478：窄档只在数值非空时去标签——无数值状态词面（naked）保留标签且标签紧跟图标
     * （旧断言按「窄档全藏标签」的旧契约写，会让「正在读取」在窄档剩图标+全空） */
    if (!labelShown) {
      assert.ok(g.naked.labelRect[2] > 0, `${label}: valueless status faces keep their label in the narrow tier (v478)`);
      assert.equal(left(g.naked.labelRect), left(g.naked.live), `${label}: naked label starts right after the icon (v478)`);
    }
    for (const snap of [...g.estimateTicks, g.estimate2]) assert.equal(left(snap.val), left(g.estimate.val), `${label}: value left edge fixed for the same label (${snap.value})`);
    for (const snap of all) {
      const last = snap.unitRect && snap.unitRect[2] > 0 ? snap.unitRect : snap.val;
      /* 越界判据按基准度量补偿（fitTol，相对自身度量；见 pill-theme-fixture liveGeo 头注「环境字体补偿」）：
       * 跑测试机器的字体把数值/单位画宽多少就补偿多少，守卫语义=基准度量下数值不越格，跨环境判定一致（linux CI 实证） */
      assert.ok(left(last) + last[2] <= snap.cell[0] + snap.cell[2] + 0.01 + (snap.fitTol || 0), `${label}: value stays inside the cell (${snap.label}|${snap.value})`);
    }
    /* 无障碍：完整 aria-label、不在 live region（高频速度更新不触发重复播报）。
     * 两处全称来源不同：aria-label 跟格面（数值 = 格面此刻显示的值，随 600ms 节流）；
     * data-zu-full（「···」菜单用）跟真实视图——节流窗内领先于格面。 */
    for (const snap of all) {
      assert.match(snap.aria || '', /^生成速度 .+/, `${label}: full aria-label`);
      assert.ok(snap.full && snap.full.length > 0, `${label}: data-zu-full present`);
      assert.equal(snap.ariaLive, null, `${label}: speed cell is not a live region`);
    }
    for (const snap of [g.estimate, ...g.estimateTicks, g.estimate2, g.final]) {
      assert.ok(snap.aria.includes(String(snap.value).replace('≈', '') + ' ' + snap.unit), `${label}: aria-label carries the displayed value (${snap.aria} | ${snap.value})`);
    }
    assert.ok(g.estimateTicks.some(snap => snap.aria !== '生成速度 ' + snap.full), `${label}: inside the numeric throttle the menu text (real view) leads the aria-label (display view)`);
  }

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
    const geo1 = await b.evaluate(LIVE_GEO_SRC);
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

  /* 窄档真实空位（speed-chip-stable-slot.md（git 历史）「窄档按真实空位」）：v455 起宽度随内容，roomy 只管窄档下带状态词面的
   * 标签显示/隐藏——整条进了窄档但仍有大量空位时，带状态词的速度面显示状态词（条上 zu-sp-roomy，空位 = 容器宽 − 其它格
   * 未折叠时的窄面宽）；空位不够立即收成「图标 + 数值」；完成态（无状态词）始终无标签并带单位；回升要多出 FOLD_HYS（24px）
   * 空位（迟滞）。宽度在两种 roomy 状态下都落在下限/上限之间。 */
  await t.test('narrow bar with room to spare: tagged faces keep their label while there is room, collapse to icon + value without room, come back with hysteresis; the final face stays labelless with its unit', async () => {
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
    assert.ok(on.st.main - on.st.others >= ZU_SLOT_PX(on.st.font) + ZU_SPEED_GAP_PX + 24, `room is measured without the speed cell itself (${on.st.main} − ${on.st.others} ≥ 6.6em + 10px gap = ${ZU_SLOT_PX(on.st.font) + ZU_SPEED_GAP_PX}px + 24)`);
    await face('思考');
    const g1 = await geo();
    assert.equal(g1.roomy, true);
    assert.ok(g1.labelRect[2] > 0, 'a tagged face shows its label on a narrow bar that has room');
    assert.ok(Math.abs(g1.cell[2] - ZU_SLOT_PX(g1.fontPx)) <= 0.5, `tagged face keeps the fixed slot width on a narrow bar (${g1.cell[2]}px vs ${ZU_SLOT_PX(g1.fontPx)}px @ ${g1.fontPx}px)`);
    let off = null;
    const seen2 = [];
    for (const w of [on.w - 60, on.w - 120, on.w - 180, on.w - 240, 540, 470, 420]) { const st = await setWidth(w); seen2.push([w, st]); if (st && st.narrow && !st.roomy) { off = { w, st }; break; } }
    assert.ok(off, `a narrower width where the mid slot no longer fits was found — on ${JSON.stringify(on.st)} then ${JSON.stringify(seen2)}`);
    await delay(900);
    assert.equal((await state()).roomy, false, 'stays collapsed: the room is judged with the other cells unfolded, so folding them cannot bring the mid slot back');
    const g2 = await geo();
    assert.equal(g2.roomy, false);
    assert.equal(g2.labelRect[2], 0, 'without room the label is hidden again');
    assert.ok(Math.abs(g2.cell[2] - ZU_SLOT_PX(g2.fontPx)) <= 0.5, `collapsed to icon + value at the same fixed width (${g2.cell[2]}px vs ${ZU_SLOT_PX(g2.fontPx)}px @ ${g2.fontPx}px)`);
    assert.equal(g2.cell[2], g1.cell[2], 'showing or hiding the label does not change the slot width');
    /* 两次量的分栏宽度不同，位置本就会变；更窄时别的格可能按优先级折叠了：仍显示的格，宽高应与之前一致（窄档面没变） */
    const boxes = g => Object.fromEntries(g.cells.filter(([k]) => k !== 'speed').map(([k, r]) => [k, [r[2], r[3]]]));
    const b1 = boxes(g1), b2 = boxes(g2);
    for (const [k, box] of Object.entries(b2)) assert.deepEqual(box, b1[k], `cell ${k} keeps its narrow-face size in both states`);
    await push(10, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
    await face('');
    const g3 = await geo();
    assert.ok(g3.unitRect[2] > 0 && g3.unitRect[2] < 40, `the final face keeps its unit on a narrow bar without room (unit box ${g3.unitRect[2]}px)`);
    assert.ok(Math.abs(g3.cell[2] - ZU_SLOT_PX(g3.fontPx)) <= 0.5, `the final face keeps the same fixed width (${g3.cell[2]}px vs ${ZU_SLOT_PX(g3.fontPx)}px @ ${g3.fontPx}px)`);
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

  /* 探针报告的共用判据：同一档位全部格面同宽（6.6em × 格字号）、无越界（v459）。返回值是紧张档的
   * minFitSlack（基准度量余量，探针内按 Helvetica/Arial 前进距补偿本地字体宽出的部分）——「余量 ≥ −0.05px」
   * 的判定与跑测试机器的字体无关（linux CI 实证：raw 余量 −1.52px 全因回退字体更宽，补偿后与本机同判）。 */
  const RANGE = { '默认 宽裕': [160, 180], '默认 中等': [112, 132], '默认 紧张': [72, 88], '默认 极窄': [32, 40],
    '药丸 宽裕': [160, 180], '药丸 中等': [112, 132], '药丸 紧张': [72, 88] };
  function checkSlotReport(report, tag) {
    assert.equal(Object.keys(report).length, 21, `${tag}: 3 interface font sizes × 7 tiers`);
    for (const [tier, r] of Object.entries(report)) {
      const all = [...r.speedW, ...r.plainW];
      const fs = parseFloat(r.fs), iconOnly = tier.split(' ').pop() === '极窄';
      for (const w of all) {
        if (iconOnly) assert.ok(Math.abs(w - 2.75 * fs) <= 1.5, `${tag} ${tier}: icon-only slot ${w}px ≈ 2.75em×${fs}`);
        else assert.ok(Math.abs(w - ZU_SLOT_PX(fs)) <= 0.5, `${tag} ${tier}: width ${w}px is not the fixed 6.6em slot (${ZU_SLOT_PX(fs)}px @ ${r.fs})`);
      }
      assert.equal(new Set(all).size, 1, `${tag} ${tier}: one width for every face class (${[...new Set(all)]})`);
      assert.ok(r.turnL.length > 0, `${tag} ${tier}: neighbour cells present`);
      assert.deepEqual(r.overflow.filter(k => !['thinkDay', 'thinkHour', 'enThink'].includes(k)), [], `${tag} ${tier}: value crosses the cell edge (>1h timers thinkDay/thinkHour/enThink may clip their tail under the fixed slot)`);
      assert.equal(r.minLead, 0, `${tag} ${tier}: content starts at the cell's left edge (icon next to text)`);
    }
    return Object.fromEntries(Object.entries(report).filter(([k]) => /紧张/.test(k)).map(([k, r]) => [k, r.minFitSlack]));
  }

  await t.test('speed slot geometry is device-pixel-ratio independent (1.25×, 1.5×, 1.75×, 2×; high-DPI scaling)', async () => {
    for (const dsf of [1.25, 1.5, 1.75, 2]) {
      await reset(b, { dsf });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, `dsf ${dsf}: wide tier did not settle`);
      const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
      const slack = checkSlotReport(report, `dsf ${dsf}`);
      for (const [tier, v] of Object.entries(slack)) assert.ok(v >= -0.05, `dsf ${dsf} ${tier}: slack ${v}px`);
      t.diagnostic(`dsf ${dsf}: narrow-tier right margin (fit, canonical metrics) ${JSON.stringify(slack)}`);
    }
    await reset(b);   // 还原 1×
  });

  /* 鲁棒性自检（linux/windows CI 字体度量差异的修法证明，run 47631044419 第二轮回炉）分两层。
   * 纯函数直测：补偿函数 zuCanonPx/zuFitAllow 在 Node 侧喂三平台度量样本（mac=基准；linux 数字/拉丁偏宽
   * ~8%、缺中文字体时 CJK 按 tofu ~0.85em；windows 雅黑偏窄 ~8%），锁补偿的代数语义——宽字体方向逐项饱和
   * 抵消、判定与基准精确一致；窄字体方向只松不严；格宽被削的回归照样翻红。纯函数不依赖 runner 字体，三平台
   * 逐字节同判。DOM 冒烟：letter-spacing 0.15em 让文本真实加宽——布局真实响应（首轮的 scaleX 只放大矩形、
   * flex 不重新分配、也不动字距，与真实宽字体不等价，误红即由此来）；格宽 6.6em 不随字距变，补偿逐项饱和后
   * 守卫判定与 1× 环境一致：同宽/无越界/贴左全绿、fit 余量逐档不变、raw 余量确实被压低（负对照：删掉补偿
   * 只留绝对判据时，本冒烟与 linux/windows 的同型环境一起红）。 */
  await t.test('fit compensation is metric-invariant across platform font metrics (pure-function + DOM smoke self-check)', async () => {
    /* —— 纯函数直测（Node 侧，三平台度量样本；不进浏览器） —— */
    const FS = 12;
    const VAL = '23:59:59', LABEL = '思考';
    const CV = zuCanonPx(VAL, FS), CL = zuCanonPx(LABEL, FS);
    assert.ok(CV > 0 && CL > 0, 'canon table produces positive widths');
    /* 场景：icon/gap 常数 10px + 标签盒 + 数值，右缘对 budget；基准布局留 2px 结构余量 */
    const B = 10 + CL + CV + 2;
    const fitOf = (kv, kl, budget) => {
      const valW = CV * kv, labelW = CL * kl;
      const raw = budget - (10 + labelW + valW);
      return raw + zuFitAllow(valW, VAL, FS) + zuFitAllow(labelW, LABEL, FS);
    };
    const base = fitOf(1, 1, B);
    assert.ok(Math.abs(base - 2) <= 0.01, 'baseline scene keeps its 2px structural margin');
    /* 平台样本（kv/kl=本地渲染宽/基准宽）：宽方向（kv 或 kl ≥ 1 的项）逐项饱和抵消 → 与基准精确同判；
     * 窄方向补偿为 0 → 只可能更松（本地实际渲染更窄、确实没裁），不得比基准更严 */
    const samples = [['mac', 1, 1], ['linux wider latin/digits', 1.08, 1], ['linux tofu CJK label', 1.08, 0.85], ['windows narrower yahei', 0.92, 1]];
    for (const [name, kv, kl] of samples) {
      const got = fitOf(kv, kl, B);
      if (kv >= 1 && kl >= 1) assert.ok(Math.abs(got - base) <= 0.01, `${name}: wide-metric direction is exactly compensated (${got} vs ${base})`);
      else assert.ok(got >= base - 0.01, `${name}: narrow-metric direction stays on the lenient side (${got} vs ${base})`);
      assert.ok(got >= -0.05, `${name}: verdict green`);
    }
    /* letter-spacing 叠加后的样本（每字符 +0.15em， VAL 8 字符/LABEL 2 字符）：恒超基准 → 全饱和 → 与基准精确同判 */
    for (const [name, kv, kl] of [['mac+sim', 1.36, 1.15], ['linux+sim', 1.44, 1.15], ['windows+sim', 1.28, 1.15]]) {
      const got = fitOf(kv, kl, B);
      assert.ok(Math.abs(got - base) <= 0.01, `${name}: simulated wide metrics still exactly compensated (${got} vs ${base})`);
    }
    /* 守卫咬合：格宽被削（产品回归）→ 宽/基准方向样本照常翻红；窄方向样本在真实放得下时不误报，削穿实际余量后同样翻红 */
    for (const [name, kv, kl, cut] of [['mac', 1, 1, 4], ['linux', 1.08, 1, 4], ['linux tofu CJK label', 1.08, 0.85, 6], ['windows', 0.92, 1, 10]]) {
      assert.ok(fitOf(kv, kl, B - cut) < -0.05, `${name}: a real slot regression stays red`);
    }
    /* 表锁定：CJK 恒 1em、数字前进距按表（防表漂移改变基准语义） */
    assert.equal(zuCanonPx('思考', 12), 24);
    assert.equal(zuCanonPx('9999.9', 12), (5 * 556 + 278) * 12 / 1000);
    assert.ok(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].every(k => ZU_FIT_ADV[k] === 556), 'digit advances pinned');

    /* —— DOM 冒烟（letter-spacing 模拟，隔离浏览器） —— */
    const SIM = 'zu-fit-sim-ls';
    const inject = on => b.evaluate(`(() => {
      let s = document.getElementById('${SIM}');
      if (!${JSON.stringify(on)}) { if (s) s.remove(); return true; }
      if (!s) { s = document.createElement('style'); s.id = '${SIM}'; document.head.appendChild(s); }
      s.textContent = '.zusage-root .it.zu-speed>.zu-live>.zu-sp-label,.zusage-root .it.zu-speed>.zu-live>.zu-sp-val,.zusage-root .it.zu-speed>.zu-live>.zu-sp-unit{letter-spacing:0.15em !important}';
      return true;
    })()`);
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'wide tier did not settle');
    const baseReport = await b.evaluate(SPEED_SLOT_PROBE_SRC);
    await inject(true);
    try {
      const sim = await b.evaluate(SPEED_SLOT_PROBE_SRC);
      const fit = checkSlotReport(sim, 'sim letter-spacing');   // 内部含同宽/无越界/贴左等全部共用判据
      for (const [tier, v] of Object.entries(fit)) assert.ok(v >= -0.05, `sim ${tier}: fit slack ${v}px`);
      const tight = k => /紧张/.test(k);
      for (const k of Object.keys(sim).filter(tight)) {
        assert.ok(Math.abs(sim[k].minFitSlack - baseReport[k].minFitSlack) <= 1, `sim ${k}: fit slack is metric-invariant (sim ${sim[k].minFitSlack} vs base ${baseReport[k].minFitSlack})`);
        assert.ok(sim[k].minSlack < baseReport[k].minSlack - 1, `sim ${k}: the simulated wide metrics really squeeze the raw margin (sim ${sim[k].minSlack} vs base ${baseReport[k].minSlack})`);
      }
      t.diagnostic(`sim letter-spacing tight tiers raw->fit ${JSON.stringify(Object.fromEntries(Object.keys(sim).filter(tight).map(k => [k, [sim[k].minSlack, sim[k].minFitSlack]])))}`);
      /* liveGeo.fitTol 同语义（数据链断言的补偿来源）：药丸宽裕档完成态（250.0 t/s）在模拟环境下仍按相对语义过线。
       * 节奏对齐 runChain（思考面先落、呼吸间隔）：否则 face('') 会抢先匹配快照回退帧（payload last.tps=92），
       * 完成态计算面还没上屏 */
      await reset(b, { stored: 'pill', withKernel: true });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await inject(true);
      await bind();
      await face('思考');
      await delay(450);
      await push(2, [H('running'), T('abcdef')]);
      await face('');
      await delay(300);
      await push(9, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
      await b.waitFor(`(() => { const c = window.__liveProbe.cell(); const v = c && c.querySelector('.zu-sp-val'); return !!v && v.textContent === '250.0'; })()`, 'sim: completed face did not reach 250.0', 120);
      const snap = await geo();
      assert.equal(snap.value, '250.0', 'sim: final face value reached');
      const last = snap.unitRect && snap.unitRect[2] > 0 ? snap.unitRect : snap.val;
      assert.ok(snap.fitTol > 0, `sim: the allowance engages for the inflated metrics (fitTol ${snap.fitTol}px)`);
      const right = Math.round((last[0] + last[2]) * 100) / 100;
      assert.ok(right <= snap.cell[0] + snap.cell[2] + 0.01 + snap.fitTol, `sim: value stays inside the pill cell under relative semantics (right ${right} vs cell ${snap.cell[0] + snap.cell[2]} + tol ${snap.fitTol})`);
    } finally {
      await inject(false);
    }
  });

  await t.test('speed slot stays inside its tier box under alternative font stacks (font-metric robustness)', async () => {
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'wide tier did not settle');
    /* Windows 常见字体栈放在最前：本机没装的字体回落到系统默认，断言对「装了什么」不敏感，只保证不越界 */
    const stacks = [
      '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif',
      '"Helvetica Neue", Helvetica, Arial, sans-serif',
      'Verdana, Tahoma, sans-serif',
      '"PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif',
      '"Songti SC", "STSong", serif',
      'Menlo, Consolas, monospace',
    ];
    for (const stack of stacks) {
      await b.evaluate(`document.documentElement.style.setProperty('--font-sans', ${JSON.stringify(stack)})`);
      const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
      const slack = checkSlotReport(report, stack.slice(0, 28));
      t.diagnostic(`${stack.slice(0, 40)}: narrow-tier right margin ${JSON.stringify(slack)}`);
      await b.evaluate(`document.documentElement.style.removeProperty('--font-sans')`);
    }
  });

  /* 持续观察的页面侧采样器（tests/speed-slot-live-watch.js，供 tests/speed-slot-live-probe.py --watch 用）：同一条数据链在
   * 观察期内走一遍，样本必须落在同一个布局签名里、各态都采到；v459 起全部格面固定宽——同一布局（签名前 7 段）下宽度
   * 只能有一个值。负对照：把速度格改回随内容定宽，采样器必须看到同一布局下出现多个宽度（否则它看不出抖动）。
   * 判定（summarize）在 Python 侧，由 tests/test_speed_slot_live_probe.py 用构造样本锁定。 */
  await t.test('speed slot watch-mode sampler: one width across faces through live transitions, and it sees a resizing slot', async () => {
    const watchSrc = fs.readFileSync(path.join(__dirname, 'speed-slot-live-watch.js'), 'utf8');
    for (const [label, css, expectResize] of [
      ['live transitions', '', false],
      ['resizing slot (negative control)', '.zusage-root .zu-main>.it.zu-speed{width:auto !important;min-width:0 !important}', true],
    ]) {
      await reset(b, { withKernel: true });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await b.waitFor(`(() => { const c = window.__liveProbe.cell(); const bar = c && c.closest('.zusage-root'); return !!bar && !bar.classList.contains('zu-tight'); })()`, 'wide tier did not settle', 400);
      /* 负对照的样式在 finally 里摘掉：留给后面的用例会把它们的速度格也变成随内容定宽 */
      if (css) await b.evaluate(`(() => { const s = document.createElement('style'); s.id = 'zu-watch-negative'; s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s); return true; })()`);
      try {
      await b.evaluate(`(() => { window.__watch = (${watchSrc})({ seconds: 6, every: 50 }); return true; })()`);
      await runChain();
      const out = await b.evaluate('window.__watch');
      assert.equal(await b.evaluate(`typeof window.__zuSpeedWatchStop`), 'undefined', `${label}: sampler stops and cleans up when the watch ends`);
      /* 夹具有两个分栏、两条状态条，采样器全部观察；本用例只推了 #pane-a 的那条 */
      const paneBar = await b.evaluate(`[...document.querySelectorAll('.zusage-root')].findIndex(x => x.closest('#pane-a'))`);
      assert.ok(paneBar >= 0, `${label}: pane-a bar located`);
      const ok = out.samples.filter(s => !s.none && s.b === paneBar);
      assert.ok(ok.length >= 20, `${label}: enough measurable samples (${ok.length})`);
      const sigs = [...new Set(ok.map(s => out.sigs[s.s]))];
      /* 宽档的序列里有带状态词的面（tag）与完成态（plain），占位不同——布局签名带面类别，分成两个签名，其余 7 段相同 */
      assert.equal(sigs.length, 2, `${label}: one layout signature per face class: ${JSON.stringify(sigs)}`);
      assert.deepEqual(sigs.map(x => x.split('|').slice(0, 7)), [sigs[0].split('|').slice(0, 7), sigs[0].split('|').slice(0, 7)], `${label}: the two signatures differ only by face class`);
      assert.deepEqual(sigs.map(x => x.split('|')[7]).sort(), ['plain', 'tag'], `${label}: face class is the last signature field`);
      assert.equal(sigs[0].split('|')[4], String(out.meta.width), `${label}: signature carries the window width`);
      const widths = [...new Set(ok.map(s => s.w))];
      const faces = [...new Set(ok.map(s => s.f))];
      if (expectResize) {
        assert.ok(widths.length > 1, `${label}: with a content-sized slot the sampler must see several widths under one layout (${widths})`);
        continue;
      }
      assert.equal(widths.length, 1, `${label}: one width across every face (${widths})`);
      /* 同一（签名, 格面）组合内宽度必须唯一（样本数足够多的格面才判） */
      const byFace = {}, faceN = {};
      for (const s of ok) {
        const k = out.sigs[s.s] + ' ' + s.f;
        faceN[k] = (faceN[k] || 0) + 1;
        (byFace[k] = byFace[k] || new Set()).add(s.w);
      }
      const multi = Object.keys(byFace).filter(k => faceN[k] >= 4);   // 样本数足够多的格面才判（一闪而过的面无从谈恒定）
      assert.ok(multi.length >= 3, `${label}: several faces were sampled repeatedly (${Object.keys(byFace).length} faces tracked)`);
      for (const k of multi) assert.equal(byFace[k].size, 1, `${label}: one width per face under one signature (${k}: ${[...byFace[k]]})`);
      assert.ok(ok.every(s => !s.ov), `${label}: no overflow sampled`);
      for (const re of [/^think\|思考 /, /^bolt\|\d/, /^tool\|读取 /]) {
        assert.ok(faces.some(f => re.test(f)), `${label}: face ${re} sampled (${faces.join(' / ')})`);
      }
      } finally {
        if (css) await b.evaluate(`(() => { const s = document.getElementById('zu-watch-negative'); if (s) s.remove(); return true; })()`);
      }
    }
  });
});

