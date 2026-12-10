/* tests/overlay-pill-theme-speed-slot*.test.cjs 共用的数据链前导。
 * 从原单文件 outer 用例的前导逐字拆出（H..assertStableSlot 与 RANGE/checkSlotReport），
 * 浏览器由各文件自己启动后作为 b 传入。 */
const assert = require('node:assert/strict');
const { delay, LIVE_GEO_SRC, ZU_SLOT_PX, ZU_SPEED_GAP_PX } = require('./pill-theme-fixture.cjs');

function createBarChain(b) {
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

  /* 四种布局共用（v459 固定宽）：逐面核对格宽 = 档位固定宽 × 格字号（全部格面同宽）、图标贴左不变形、数值不越格；图标确实切换过 */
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
      const slotPx = ZU_SLOT_PX(snap.fontPx, /zu-pill/.test(snap.barCls || '') ? 'pill' : snap.tier);
      assert.ok(Math.abs(snap.cell[2] - slotPx) <= 0.5, `${label}: width ${snap.cell[2]}px is not the fixed slot (${slotPx}px @ ${snap.fontPx}px font, tier ${snap.tier}) (${snap.label}|${snap.value})`);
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
    /* v460：间隔点去掉后，两字状态词 + 计时在固定宽里完整显示、不被省略（窄档标签本就隐藏，不核对）。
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
      assert.ok(left(last) + last[2] <= snap.cell[0] + snap.cell[2] + 0.01, `${label}: value stays inside the cell (${snap.label}|${snap.value})`);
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
  return { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot };
}

/* 探针报告的共用判据：同一档位全部格面同宽（档位固定宽 × 格字号）、无越界（v459） */
const RANGE = { '默认 宽裕': [160, 180], '默认 中等': [112, 132], '默认 紧张': [72, 88], '默认 极窄': [32, 40],
  '药丸 宽裕': [160, 180], '药丸 中等': [112, 132], '药丸 紧张': [72, 88] };
function checkSlotReport(report, tag) {
  assert.equal(Object.keys(report).length, 21, `${tag}: 3 interface font sizes × 7 tiers`);
  for (const [tier, r] of Object.entries(report)) {
    const all = [...r.speedW, ...r.plainW];
    const fs = parseFloat(r.fs), iconOnly = tier.split(' ').pop() === '极窄';
    for (const w of all) {
      if (iconOnly) assert.ok(Math.abs(w - 2.75 * fs) <= 1.5, `${tag} ${tier}: icon-only slot ${w}px ≈ 2.75em×${fs}`);
      else assert.ok(Math.abs(w - ZU_SLOT_PX(fs, tier)) <= 0.5, `${tag} ${tier}: width ${w}px is not the fixed slot (${ZU_SLOT_PX(fs, tier)}px @ ${r.fs})`);
    }
    assert.equal(new Set(all).size, 1, `${tag} ${tier}: one width for every face class (${[...new Set(all)]})`);
    assert.ok(r.turnL.length > 0, `${tag} ${tier}: neighbour cells present`);
    assert.deepEqual(r.overflow.filter(k => !['thinkDay', 'thinkHour', 'enThink'].includes(k)), [], `${tag} ${tier}: value crosses the cell edge (>1h timers thinkDay/thinkHour/enThink may clip their tail under the fixed slot)`);
    assert.equal(r.minLead, 0, `${tag} ${tier}: content starts at the cell's left edge (icon next to text)`);
    /* v746：数量面的 xN 计数在任何档位都不得被省略 */
    assert.deepEqual(r.cntClip, [], `${tag} ${tier}: xN count on a counted face is never clipped (${r.cntClip})`);
  }
  return Object.fromEntries(Object.entries(report).filter(([k]) => /紧张/.test(k)).map(([k, r]) => [k, r.minSlack]));
}

module.exports = { createBarChain, RANGE, checkSlotReport };
