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
  SPEED_SLOT_PROBE_SRC,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');

/* 90s 在 Apple Silicon / Windows 上是足量（后者实测 38s），但 macos-13 Intel runner 上 17 个子用例的
 * 固定 delay 与 CDP 往返累计 ~92s（CI run 47636354761 实证：顶满 90s 被掐断最后一个子用例
 * "an attachment error remains visible above the pill"），放宽到 4 分钟给 2.6 倍余量；
 * 真挂死仍然会红，只是等得久一点。 */
test('dual theme browser behaviour (isolated fixture)', { skip: skipReason, timeout: 240000 }, async t => {
  const b = await startBrowser(t);

  await t.test('theme change resets the main scroll offset (scrolled pill → default)', async () => {
    /* 速度格稳定占位后默认条的横向滚动不再可达：折叠回展触发器改按
       真实内容宽判富余（scrollWidth 以 clientWidth 为下限，旧判据从未成立、回展分支是死分支），默认条
       钳 .zu-main 会触发重算，把剩余格（含速度格）折进「···」吸收溢出。旧版本「默认条 220px 全折后钳
       48px 制造横滚再切药丸」的前置不再成立；改在药丸条（按内容定宽、原生横滚）上制造真实偏移，验证
       切档归零（setBarTheme 对任何主题变化都置 scrollLeft=0）。 */
    await reset(b, { stored: 'pill' });
    await b.evaluate(`Object.assign(document.querySelector('#pane-a').style, { left: '20px', width: '240px' })`);
    /* 药丸条挂 body 级（不在 #pane-a 子树内），按卡片顺序取第 0 个条（同下文 pill 跟随卡片的取法） */
    await b.waitFor(`(() => { const m = document.querySelectorAll('.zusage-root')[0].querySelector('.zu-main'); return m.scrollWidth > m.clientWidth + 1; })()`, 'narrow pill did not scroll');
    await b.evaluate(`(() => { const m = document.querySelectorAll('.zusage-root')[0].querySelector('.zu-main'); m.scrollLeft = m.scrollWidth; })()`);
    assert.ok(await b.evaluate(`document.querySelectorAll('.zusage-root')[0].querySelector('.zu-main').scrollLeft`) > 0, 'pill main is really scrolled');
    await b.evaluate(`window.__testMain = document.querySelectorAll('.zusage-root')[0].querySelector('.zu-main')`);
    await choose(b, 'default');
    assert.equal(await b.evaluate(`window.__testMain.scrollLeft`), 0);
  });

  await t.test('secondary counts use a compact step before hiding and restore', async () => {
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-narrow')`, 'wide bar did not restore');
    const dims = await b.evaluate(`(() => {
      const bar = document.querySelector('#pane-a .zusage-root'), main = bar.querySelector('.zu-main');
      const probe = bar.cloneNode(false), m = main.cloneNode(true);
      /* 与生产窄宽探针同口径（speed-chip-stable-slot.md（git 历史）「整条档位探针的保守口径」）：完成态的空标签填占位字，
       * 恒按带状态词的档位占位量——否则这里量出的 full/tight 比机器用的自然宽小约 76px，中点/回宽阈值全部错位 */
      const sl = m.querySelector('.it.zu-speed > .zu-live > .zu-sp-label');
      if (sl && !sl.textContent) sl.textContent = '占位';
      probe.classList.remove('zu-in', 'zu-narrow', 'zu-tight');
      probe.style.cssText = 'position:fixed;left:-10000px;visibility:hidden;width:max-content;min-width:0;max-width:none';
      m.style.cssText = 'width:max-content;min-width:max-content;flex:none;overflow:visible';
      probe.appendChild(m); bar.parentElement.appendChild(probe);
      const full = m.getBoundingClientRect().width;
      probe.classList.add('zu-tight'); const tight = m.getBoundingClientRect().width;
      probe.remove();
      return { full, tight, delta: document.querySelector('#pane-a').getBoundingClientRect().width - main.clientWidth,
        secondarySize: parseFloat(getComputedStyle(main.querySelector('.zu-secondary')).fontSize),
        primarySize: parseFloat(getComputedStyle(main.querySelector('.v')).fontSize) };
    })()`);
    assert.ok(dims.full > dims.tight + 4, JSON.stringify(dims));
    await b.evaluate(`document.querySelector('#pane-a').style.width = ${JSON.stringify((dims.full + dims.tight) / 2 + dims.delta)} + 'px'`);
    await b.waitFor(`document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'compact step did not activate');
    const tight = await b.evaluate(`(() => { const bar = document.querySelector('#pane-a .zusage-root'), m = bar.querySelector('.zu-main'), s = m.querySelector('.zu-secondary'); return { visible: getComputedStyle(s).visibility, size: parseFloat(getComputedStyle(s).fontSize), primary: parseFloat(getComputedStyle(m.querySelector('.v')).fontSize), overflow: m.scrollWidth > m.clientWidth + 1, tip: !!s.closest('.it').__tip }; })()`);
    assert.equal(tight.visible, 'visible'); assert.ok(tight.size < dims.secondarySize && tight.size >= 11);
    assert.ok(tight.primary < dims.primarySize && tight.primary >= 11); assert.equal(tight.overflow, false); assert.ok(tight.tip);
    await b.evaluate(`document.querySelector('#pane-a').style.width = ${JSON.stringify(dims.tight - 10 + dims.delta)} + 'px'`);
    await b.waitFor(`document.querySelector('#pane-a .zusage-root').classList.contains('zu-narrow')`, 'secondary counts did not hide');
    await b.evaluate(`document.querySelector('#pane-a').style.width = ${JSON.stringify(dims.tight + 30 + dims.delta)} + 'px'`);
    await b.waitFor(`(() => { const bar = document.querySelector('#pane-a .zusage-root'); return bar.classList.contains('zu-tight') && !bar.classList.contains('zu-narrow'); })()`, 'compact step did not return');
    await b.evaluate(`document.querySelector('#pane-a').style.width = ${JSON.stringify(dims.full + 30 + dims.delta)} + 'px'`);
    await b.waitFor(`(() => { const b = document.querySelector('#pane-a .zusage-root'); return !b.classList.contains('zu-tight') && !b.classList.contains('zu-narrow'); })()`, 'full counts did not return');
  });

  await t.test('default bar adapts counts, folds through the speed cell, and restores independently', async () => {
    /* 规则 19 信号驱动批起内嵌形态只按信号对账：直接钳 .zu-main 的内联宽没有
     * composer/卡片尺寸信号，不再是产品路径（钳了也不重算）。全程改沿真实信号路径——每次改窗格宽度都触发
     * composer/卡片的 ResizeObserver；目标 .zu-main 宽 = 窗格宽 − 卡片内边距 − 条面固定件（··· 与齿轮），
     * 两个差值从当前几何一次量得。相邻两次改宽间隔 ≥300ms（> TRACK_OV_MS 250ms）：上一步的对账已经落定，
     * 每一步都走「信号帧立即对账」，不进 250ms 节流补账链（补账链自身由 tests/overlay-track-geometry.test.cjs
     * 的假时钟用例锁；本文件「secondary counts」用例按原节奏连发改宽，覆盖的正是补账链）。 */
    const setWidth = async px => {
      await delay(300);
      await b.evaluate(`document.querySelector('#pane-a').style.width = '${px}px'`);
    };
    await reset(b);
    await setWidth(1100);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-narrow')`, 'wide bar did not restore');
    const full = await b.evaluate(`(() => { const bar = document.querySelector('#pane-a .zusage-root'); return [...bar.querySelectorAll('.zu-secondary')].map(x => x.textContent); })()`);
    assert.ok(full.length >= 3, 'secondary counts exist');
    await setWidth(420);
    await b.waitFor(`document.querySelector('#pane-a .zusage-root').classList.contains('zu-narrow')`, 'narrow bar did not compact');
    const compact = await b.evaluate(`(() => { const bar = document.querySelector('#pane-a .zusage-root'); return { counts: [...bar.querySelectorAll('.zu-secondary')].map(x => [x.textContent, getComputedStyle(x).visibility]), other: document.querySelector('#pane-b .zusage-root').classList.contains('zu-narrow') }; })()`);
    assert.deepEqual(compact.counts.map(x => x[0]), full);
    assert.ok(compact.counts.every(x => x[1] === 'hidden'));
    await setWidth(220);
    /* v357① 探针剥折叠态修复后，220px 是稳定终态：可折叠格全部折进「···」，残部
       （speed+⋯+齿轮）恰好装下——旧断言「此时必须溢出+渐隐」实际骑在折叠↔展开
       震荡的展开相上（探针把已折叠克隆量成全宽装下→shrink 回 0，约 2Hz）。 */
    await b.waitFor(`(() => {
      const bar = document.querySelector('#pane-a .zusage-root'), m = bar.querySelector('.zu-main');
      const folded = [...m.querySelectorAll(':scope > .it')].filter(e => (e.dataset.zuKey || 'system') !== 'speed');
      return bar.classList.contains('zu-narrow') && folded.length > 0 &&
        folded.every(e => e.dataset.zuFolded === '1') &&
        bar.querySelector('.zu-more').dataset.zuVisible === '1' &&
        m.scrollWidth <= m.clientWidth + 1 && !m.classList.contains('zu-clip');
    })()`, 'narrow bar did not settle fully folded');
    /* 速度格稳定占位：可用宽继续变小触发折叠重算（已折叠态的富余按真实
     * 内容宽计，失去富余即重算）。速度格是最后候选——先降「极窄」（data-zu-speed-min，仅图标，装得下且富余
     * ≥FOLD_HYS 就停），再窄才折进「···」；变宽按同一序列回展。 */
    const chrome = await b.evaluate(`(() => {
      const bar = document.querySelector('#pane-a .zusage-root'), main = bar.querySelector('.zu-main');
      return bar.clientWidth - main.clientWidth + document.querySelector('#pane-a').getBoundingClientRect().width - bar.getBoundingClientRect().width;
    })()`);
    const mainWidth = () => b.evaluate(`document.querySelector('#pane-a .zu-main').clientWidth`);
    const squeeze = async (target, message, ready) => {
      await setWidth(Math.round(target + chrome));
      await b.waitFor(ready, message);
      const got = await mainWidth();
      assert.ok(Math.abs(got - target) <= 3, `squeeze premise: .zu-main is ${got}px, expected ≈${target}px`);
    };
    const speedStays = `(() => {
      const bar = document.querySelector('#pane-a .zusage-root'), m = bar.querySelector('.zu-main');
      const speed = m.querySelector('.it[data-zu-key="speed"]');
      return bar.classList.contains('zu-narrow') && !!speed && speed.dataset.zuSpeedMin === '1' && speed.dataset.zuFolded === '0' &&
        [...m.querySelectorAll(':scope > .it')].filter(e => e !== speed).every(e => e.dataset.zuFolded === '1') &&
        m.scrollWidth <= m.clientWidth + 1 && !m.classList.contains('zu-clip');
    })()`;
    await squeeze(64, 'speed cell did not degrade to icon-only before folding', speedStays);
    assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('#pane-a .zu-main > .it')].filter(e => e.dataset.zuFolded !== '1').map(e => e.dataset.zuKey)`), ['speed'], 'only the speed cell stays on the bar, icon-only');
    /* 仅图标速度格（2.75em，窄档 12px 字号 ≈ 33px）装进 48px 仍有 15px 富余，但不足 FOLD_HYS（24px）：
     * 迟滞回展环把它折回——「连仅图标都留不出迟滞富余」这一步由 33 < 48 < 33+24 保证 */
    await squeeze(48, 'speed cell did not fold when even icon-only leaves no hysteresis slack', `(() => { const m = document.querySelector('#pane-a .zu-main'); return [...m.querySelectorAll(':scope > .it')].every(e => e.dataset.zuFolded === '1') && m.scrollWidth <= m.clientWidth + 1; })()`);
    assert.equal(await b.evaluate(`document.querySelector('#pane-a .zu-more').dataset.zuVisible`), '1', 'everything is reachable from the ⋯ menu');
    await squeeze(220 - chrome, 'speed cell did not restore after widening', `(() => {
      const bar = document.querySelector('#pane-a .zusage-root'), m = bar.querySelector('.zu-main');
      const speed = m.querySelector('.it[data-zu-key="speed"]');
      const folded = [...m.querySelectorAll(':scope > .it')].filter(e => (e.dataset.zuKey || 'system') !== 'speed');
      return bar.classList.contains('zu-narrow') && !!speed && speed.dataset.zuSpeedMin !== '1' && speed.dataset.zuFolded === '0' &&
        folded.every(e => e.dataset.zuFolded === '1') && m.scrollWidth <= m.clientWidth + 1;
    })()`);
    await setWidth(1100);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-narrow')`, 'wide bar did not restore after folding');
    const restored = await b.evaluate(`(() => { const bar = document.querySelector('#pane-a .zusage-root'); return [...bar.querySelectorAll('.zu-secondary')].map(x => getComputedStyle(x).visibility); })()`);
    assert.ok(restored.every(x => x === 'visible'));
    assert.equal(await b.evaluate(`[...document.querySelectorAll('#pane-a .zu-main > .it')].every(e => e.dataset.zuFolded !== '1')`), true, 'no cell stays folded on the wide bar');
  });

  /* 速度格稳定占位核心不变量的真实布局证据：同一布局档位里，状态
     面怎么变速度格宽度都恒定、邻格 left 不动；数值右缘不得越过速度格内容区（亚像素判据）；三种界面
     字号覆盖 em 随字号缩放与图标定宽的交互；药丸紧张档与默认条紧张档同宽。 */
  await t.test('speed cell keeps one fixed width across all state faces (v459); neighbours stay put and no value crosses the cell edge', async () => {
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'wide bar did not restore');
    const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
    assert.ok(!report.error, report.error);
    assert.equal(Object.keys(report).length, 21, '3 interface font sizes × 7 tiers');
    /* v459：全部格面固定宽 6.6em（随格字号缩放），极窄档恒 2.75em；同一档位只有一个宽度，邻格 left 不随格面动。
     * 硬判据：同宽、出界、数值越界、内容贴左 */
    for (const [tier, r] of Object.entries(report)) {
      const all = [...r.speedW, ...r.plainW];
      const fs = parseFloat(r.fs), iconOnly = tier.split(' ').pop() === '极窄';
      assert.ok(all.length > 0, `${tier}: no widths measured`);
      for (const w of all) {
        if (iconOnly) assert.ok(Math.abs(w - 2.75 * fs) <= 1.5, `${tier}: icon-only slot ${w}px ≈ 2.75em×${fs}`);
        else assert.ok(Math.abs(w - ZU_SLOT_PX(fs)) <= 0.5, `${tier}: width ${w}px is not the fixed 6.6em slot (${ZU_SLOT_PX(fs)}px @ ${r.fs})`);
      }
      assert.equal(new Set(all).size, 1, `${tier}: one width for every face class (${[...new Set(all)]})`);
      assert.ok(r.turnL.length > 0, `${tier}: neighbour cells present`);
      assert.deepEqual([...new Set(r.turnL)], [...new Set(r.plainTurnL)], `${tier}: neighbour cell does not move between labelled and labelless faces`);
      /* v459 固定宽下 >1h 长计时（thinkDay 23:59:59 / thinkHour 1:05:00 / enThink）数值尾可能被裁（14px 系统字体 ≤2px；11px 界面字号 + 宽字体最多约 11px），其余面数值必须完整。
       * 探针的文本度量已桩化（见 pill-theme-fixture 头注「探针子树的文本度量桩化」）：overflow/nakedClip 是
       * 桩化度量下的确定性读数，与跑测试机器的字体无关——守卫咬的是产品 CSS 回归（削格宽/加内边距/破 flex） */
      assert.deepEqual(r.overflow.filter(k => !['thinkDay', 'thinkHour', 'enThink'].includes(k)), [], `${tier}: value crosses the cell edge`);
      assert.equal(r.minLead, 0, `${tier}: content starts at the cell's left edge (icon next to text)`);
      assert.deepEqual(r.nakedClip, [], `${tier}: untimed four-character labels are never clipped`);
      assert.deepEqual(r.glueVis, [], `${tier}: subagent glued unit visible on default bar, hidden on all pill tiers (v485)`);
      /* v462 左内边距 0 只作用于默认条的非仅图标档：图标贴格左缘；药丸（底色圆角）与默认条仅图标档保留左内边距 */
      if (tier.includes('药丸') || iconOnly) {
        assert.ok(r.padL > 0, `${tier}: left padding is kept (${r.padL}px)`);
        assert.ok(Math.abs(r.iconInset - r.padL) <= 0.02, `${tier}: icon sits one padding in from the cell edge (${r.iconInset}px vs ${r.padL}px)`);
      } else {
        assert.equal(r.padL, 0, `${tier}: no left padding`);
        assert.equal(r.iconInset, 0, `${tier}: icon is flush with the cell's left edge`);
      }
    }
    /* 常见面紧贴内容（实测空白 ≤ ~10px），内容比下限窄时落在下限上 */
    const wide = report['default 默认 宽裕'];
    assert.ok(Math.max(...wide.plainW) < 110, `wide-tier labelless faces stay near their content (${[...new Set(wide.plainW)]})`);
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('#pane-a .zusage-root')).display !== 'none' && !!document.querySelector('#pane-a .it.zu-speed .zu-live') && !document.documentElement.style.getPropertyValue('--ui-font-size')`), true, 'bar and font variable restored after the probe');
  });

  await t.test('default and invalid values fall back; pill restores on boot', async () => {
    for (const [stored, expected] of [[undefined, 'default'], ['', 'default'], ['invalid', 'default'], ['PILL', 'default'], ['default', 'default'], ['pill', 'pill']]) {
      await reset(b, { stored });
      assert.deepEqual(await themes(b), [expected, expected], `stored theme ${String(stored)}`);
      /* 面板关闭态不在文档：逐片经公开路径打开后读选中项 */
      const checked = `[...document.querySelectorAll('.zu-settings .zu-theme-choice')].filter(x => x.checked).map(x => x.value)`;
      assert.deepEqual([await readSettings(b, 0, checked), await readSettings(b, 1, checked)], [[expected], [expected]]);
    }
  });

  await t.test('theme writes are independent, synchronized across panes, and reversible', async () => {
    await reset(b);
    const clickCnNum = () => withSettings(b, 0, () => b.evaluate(`document.querySelector('.zu-cn-num').click()`));
    await clickCnNum();
    const ordinaryWrites = await b.evaluate('window.__testWrites');
    assert.ok(ordinaryWrites.length > 0, 'ordinary settings must persist');
    assert.ok(!ordinaryWrites.some(([k]) => k === 'zusage3.theme'), 'ordinary persist must not write theme');
    await b.evaluate('window.__testWrites.length = 0');
    await choose(b, 'pill');
    assert.deepEqual(await themes(b), ['pill', 'pill']);
    assert.deepEqual(await b.evaluate('window.__testWrites'), [['zusage3.theme', 'pill']]);
    assert.deepEqual([await readSettings(b, 0, `document.querySelector('.zu-settings .zu-theme-choice[value="pill"]').checked`),
      await readSettings(b, 1, `document.querySelector('.zu-settings .zu-theme-choice[value="pill"]').checked`)], [true, true]);
    await clickCnNum();
    assert.equal(await b.evaluate(`localStorage.getItem('zusage3.theme')`), 'pill', 'ordinary persistence must not reset an existing theme');
    await reset(b, { stored: 'pill' });
    assert.deepEqual(await themes(b), ['pill', 'pill'], 'stored preference restores in a new document');
    await b.evaluate('window.__testWrites.length = 0');
    await choose(b, 'default', 1);
    assert.deepEqual(await themes(b), ['default', 'default']);
    assert.deepEqual(await b.evaluate('window.__testWrites'), [['zusage3.theme', 'default']]);
  });

  await t.test('storage exceptions do not prevent rendering or switching', async () => {
    await reset(b, { stored: 'pill', brokenRead: true });
    assert.deepEqual(await themes(b), ['default', 'default']);
    await choose(b, 'pill');
    assert.deepEqual(await themes(b), ['pill', 'pill']);
    await reset(b, { brokenWrite: true });
    await choose(b, 'pill');
    assert.deepEqual(await themes(b), ['pill', 'pill']);
    await choose(b, 'default', 1);
    assert.deepEqual(await themes(b), ['default', 'default']);
  });

  await t.test('all six cells off auto-switches to compact and restores the source theme (v226)', async () => {
    const uncheckSix = `(() => {
      const panel = document.querySelector('.zu-settings');
      for (const k of ['turn', 'win', 'proj', 'tools', 'today', 'sub']) {
        const cb = panel.querySelector('input[type=checkbox][data-k="' + k + '"]');
        if (!cb.checked) throw new Error(k + ' should start checked');
        cb.click();
      }
    })()`;
    const recheckTurn = `document.querySelector('.zu-settings input[type=checkbox][data-k="turn"]').click()`;

    /* 显示项开关在面板里：整段在打开的面板上操作（面板开着期间档位切换照常生效；compact 切档不关闭设置中心），
     * 面板内的对齐块读数也在打开态取——关闭态面板不在文档，量不到 */
    await reset(b);
    await withSettings(b, 0, async () => {
      await b.evaluate(uncheckSix);
      assert.deepEqual(await themes(b), ['compact', 'compact']);
      assert.equal(await b.evaluate(`localStorage.getItem('zusage3.theme')`), 'compact');
      assert.equal(await b.evaluate(`localStorage.getItem('zusage3.autoCompact')`), 'default');
      assert.ok(await b.evaluate(`[...document.querySelectorAll('.zusage-root')].every(x => getComputedStyle(x).display === 'none')`), '条随精简档隐藏');
      assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('.zu-settings .zu-just-block')).display`), 'none', '对齐设置块随档隐藏');
      await b.evaluate(recheckTurn);
      assert.deepEqual(await themes(b), ['default', 'default']);
      assert.equal(await b.evaluate(`localStorage.getItem('zusage3.autoCompact')`), '', '恢复后标记清除');
    });

    await reset(b);
    await choose(b, 'pill');
    await withSettings(b, 0, async () => {
      await b.evaluate(uncheckSix);
      assert.deepEqual(await themes(b), ['compact', 'compact']);
      assert.equal(await b.evaluate(`localStorage.getItem('zusage3.autoCompact')`), 'pill', '药丸来源被记录');
      await b.evaluate(recheckTurn);
      assert.deepEqual(await themes(b), ['pill', 'pill'], '重开格子恢复药丸');
    });
  });

  await t.test('horizontal alignment: three choices, default-theme-only, right packs via first-child auto margin (v226)', async () => {
    await reset(b);
    const pickJust = value => withSettings(b, 0, () => b.evaluate(`document.querySelector('.zu-settings .zu-just-choice[value="${value}"]').click()`));
    const firstMargin = `getComputedStyle(document.querySelector('.zusage-root .zu-main').firstElementChild).marginLeft`;
    const betweenMargin = await b.evaluate(firstMargin);
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('.zusage-root .zu-main')).justifyContent`), 'space-between', '缺省均分');
    await pickJust('start');
    assert.equal(await b.evaluate(`localStorage.getItem('zusage3.barJust')`), 'start');
    // Chrome 158（本机系统 Chrome 158.0.8127.37）起 getComputedStyle 把 justify-content: flex-start 序列化成
    // 'flow-start'（CSS Box 演进后的同义别名，语义相同）：两种写法都接受，不再锁死一种序列化。
    const justifyStart = await b.evaluate(`getComputedStyle(document.querySelector('.zusage-root .zu-main')).justifyContent`);
    assert.ok(['flex-start', 'flow-start'].includes(justifyStart), `justify-content: ${justifyStart}`);
    /* 对齐设置块在面板里：打开后读它在当前档位下的显隐 */
    const justBlockShown = () => readSettings(b, 0, `getComputedStyle(document.querySelector('.zu-settings .zu-just-block')).display !== 'none'`);
    await choose(b, 'pill');
    assert.equal(await justBlockShown(), false, '药丸档隐藏设置块');
    await choose(b, 'default');
    assert.equal(await justBlockShown(), true, '切回默认设置块重现');
    await pickJust('end');
    /* 夹具默认载荷下条面可能超宽（无自由空间时 auto margin 按规范归 0，溢出态三种对齐视觉等价——
     * 这正是居右不用字面 flex-end 要保的溢出方向正确性）；flex-basis 强制 2000px 制造自由空间，
     * 摆脱字体度量差异做确定性断言（width 会被 flex:1 1 auto 收缩吃掉，必须动 flex） */
    await b.evaluate(`document.querySelector('.zusage-root .zu-main').style.flex = '0 0 2000px'`);
    const endMargin = await b.evaluate(firstMargin);
    await b.evaluate(`document.querySelector('.zusage-root .zu-main').style.flex = ''`);
    assert.notEqual(endMargin, betweenMargin, '居右=首格 margin-left:auto 右聚拢');
    await pickJust('between');
    assert.equal(await b.evaluate(firstMargin), betweenMargin, '回均分后恢复原分布');
    assert.equal(await b.evaluate(`localStorage.getItem('zusage3.barJust')`), 'between');
  });

  await t.test('pill follows each card, fits the viewport, and leaves settings clickable', async () => {
    await reset(b, { stored: 'pill' });
    // Give content enough room to grow instead of immediately saturating card max-width.
    await b.evaluate(`Object.assign(document.querySelector('#pane-a').style, { left: '20px', width: '570px' });
      Object.assign(document.querySelector('#pane-b').style, { left: '610px', width: '570px' });`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const geometry = await b.evaluate(`(() => {
      const bars = [...document.querySelectorAll('.zusage-root')];
      const cards = [document.querySelector('#card-a'), document.querySelector('#card-b')];
      if (bars.length !== 2 || cards.some(c => !c)) throw new Error('fixture: bars=' + bars.length + ' cardsNull=' + cards.filter(c => !c).length + ' roots=' + bars.map(x => (x.textContent || '').slice(0, 30)).join('##'));
      return bars.map((bar, i) => {
        const r = bar.getBoundingClientRect(), c = cards[i] && cards[i].getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, top: r.top, cardBottom: c ? c.bottom : 'no-card',
          center: (r.left + r.right) / 2, cardCenter: c ? (c.left + c.right) / 2 : 'no-card', cardTag: cards[i] ? cards[i].tagName : 'NONE', position: getComputedStyle(bar).position };
      });
    })()`);
    for (const g of geometry) {
      assert.equal(g.position, 'fixed');
      assert.ok(g.top >= g.cardBottom - 1, JSON.stringify(g));
      assert.ok(Math.abs(g.center - g.cardCenter) <= 2, JSON.stringify(g));
      assert.ok(g.left >= 0 && g.right <= 1200 && g.width > 0, JSON.stringify(g));
    }
    const largerPayload = JSON.parse(JSON.stringify(payload));
    for (const entry of largerPayload.recent) {
      entry.last.tps = 1000;
      entry.last_turn.total = 999999999999;
      entry.total = 999999999999;
    }
    largerPayload.today.total = 999999999999;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(largerPayload)})`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const resized = await b.evaluate(`(() => {
      const cards = [document.querySelector('#card-a'), document.querySelector('#card-b')];
      return [...document.querySelectorAll('.zusage-root')].slice(0, 2).map((bar, i) => {
        const c = cards[i];
        const r = bar.getBoundingClientRect(), cr = c ? c.getBoundingClientRect() : null;
        return { width: r.width, center: (r.left + r.right) / 2, cardCenter: cr ? (cr.left + cr.right) / 2 : 'no-card', cardFound: !!c, rootTag: bar.tagName };
      });
    })()`);
    assert.ok(resized.some((g, i) => Math.abs(g.width - geometry[i].width) > 1), 'payload must actually change bar width');
    for (const g of resized) assert.ok(Math.abs(g.center - g.cardCenter) <= 2, JSON.stringify(g));
    await reset(b, { stored: 'pill', width: 500, narrow: true });
    const target = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), r = bar.getBoundingClientRect();
      const gear = bar.querySelector('.zu-gear'), g = gear.getBoundingClientRect();
      const x = (g.left + g.right) / 2, y = (g.top + g.bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return { left: r.left, right: r.right, width: r.width, x, y, gearHit: !!hit && (hit === gear || gear.contains(hit)) };
    })()`);
    assert.ok(target.left >= 0 && target.right <= 500 && target.width > 0, JSON.stringify(target));
    assert.equal(target.gearHit, true, 'gear must remain hit-testable');
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    assert.equal(await b.evaluate(`document.querySelector('.zu-settings').classList.contains('open')`), true);
    await b.evaluate(`document.querySelector('.zu-settings .zu-settings-close').click()`);
    const scrolled = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), main = bar.querySelector('.zu-main');
      const items = [...main.querySelectorAll('.it')], sub = main.querySelector('.zu-sub');
      const overflow = main.scrollWidth > main.clientWidth;
      main.scrollLeft = main.scrollWidth;
      const r = sub.getBoundingClientRect();
      /* v177：无头 Chrome 回退字体行盒偏高时单元格内容（图标/文字）顶置，盒子垂直中心
       * 可能落在内容下方的空白里（探针实测 ±11px 全条带命中 .zu-main 容器）。契约是
       * 「子代理控件可见且可点」，逐点格子扫描找内容命中点，点击也用该点。 */
      let hitPt = null;
      for (let py = r.top + 2; py <= r.bottom - 2 && !hitPt; py += 2) {
        for (let px = r.left + 2; px <= r.right - 2 && !hitPt; px += 3) {
          const h = document.elementFromPoint(px, py);
          if (h && (h === sub || sub.contains(h))) hitPt = { x: px, y: py };
        }
      }
      const gear = bar.querySelector('.zu-gear'), g = gear.getBoundingClientRect();
      const gearHit = document.elementFromPoint((g.left + g.right) / 2, (g.top + g.bottom) / 2);
      return { count: items.length, overflow, scrollLeft: main.scrollLeft,
        sub: hitPt ? { ...hitPt, hit: true } : { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, hit: false },
        gearHit: !!gearHit && (gearHit === gear || gear.contains(gearHit)) };
    })()`);
    assert.ok(scrolled.count >= 6, 'compact data items must remain present');
    assert.ok(scrolled.overflow && scrolled.scrollLeft > 0, 'clipped items must be horizontally scrollable');
    assert.equal(scrolled.sub.hit, true, JSON.stringify(scrolled));
    assert.equal(scrolled.gearHit, true, 'gear must remain hit-testable after scrolling');
    const sub = { x: scrolled.sub.x, y: scrolled.sub.y };
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...sub });
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...sub, button: 'left', clickCount: 1 });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...sub, button: 'left', clickCount: 1 });
    assert.equal(await b.evaluate(`document.querySelector('.zu-sub-pop').classList.contains('open')`), true, 'sub-agent control must remain clickable');
    // Real Tab navigation should scroll the off-screen button back into view.
    await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), main = bar.querySelector('.zu-main');
      document.querySelector('.zu-sub-pop').classList.remove('open');
      main.scrollLeft = 0;
      const items = main.querySelectorAll('.it');
      items[items.length - 2].focus();
    })()`);
    await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const keyboard = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), main = bar.querySelector('.zu-main'), sub = main.querySelector('.zu-sub');
      const r = sub.getBoundingClientRect(), mr = main.getBoundingClientRect();
      /* v177：与上方同款环境敏感性——回退字体行盒偏高时中心点落在内容外，格子扫描判定可点性 */
      let hit = false;
      for (let py = r.top + 2; py <= r.bottom - 2 && !hit; py += 2) {
        for (let px = r.left + 2; px <= r.right - 2 && !hit; px += 3) {
          const h = document.elementFromPoint(px, py);
          if (h && (h === sub || sub.contains(h))) hit = true;
        }
      }
      return { focused: document.activeElement === sub, scrollLeft: main.scrollLeft,
        within: r.left >= mr.left - 1 && r.right <= mr.right + 1, hit };
    })()`);
    assert.equal(keyboard.focused, true, 'Tab should reach the sub-agent button');
    assert.ok(keyboard.scrollLeft > 0, 'keyboard focus should scroll to the off-screen entry');
    assert.equal(keyboard.within, true, 'focused control must be fully visible');
    assert.equal(keyboard.hit, true, 'focused control must not be covered by the gear');
  });

  await t.test('default fallback retains its 2px viewport-bottom gap', async () => {
    await reset(b);
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end' });
      document.querySelector('#card-a').querySelector('[data-testid="chat-context-usage-trigger"]').closest('[class="group/toolbar"]').remove();
    })()`);
    await b.waitFor(`getComputedStyle(document.querySelector('.zusage-root')).position === 'fixed'`, 'default bar did not fall back below the card');
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const gap = await b.evaluate(`innerHeight - document.querySelector('.zusage-root').getBoundingClientRect().bottom`);
    assert.ok(Math.abs(gap - 2) <= 1, `default fallback bottom gap: ${gap}px`);
  });

  await t.test('bottom-docked cards leave 8px above and below the pill', async () => {
    await reset(b, { stored: 'pill' });
    // Unlike an absolutely-positioned pane, a bottom flex dock moves up as the
    // card's margin grows, reproducing the host's available-space constraint
    // (host dock carries pb-4 = 16px below the card margin).
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '16px' });
    })()`);
    await delay(700);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const measure = async () => b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), bar = document.querySelector('.zusage-root');
      const c = card.getBoundingClientRect(), r = bar.getBoundingClientRect();
      return { cardBottom: c.bottom, barTop: r.top, barBottom: r.bottom, barHeight: r.height,
        margin: parseFloat(getComputedStyle(card).marginBottom), viewportBottom: innerHeight,
        visibility: getComputedStyle(bar).visibility };
    })()`);
    const expectedMargin = m => Math.ceil(m.barHeight);
    const normal = await measure();
    assert.ok(normal.barHeight > 0, JSON.stringify(normal));
    const assertGaps = m => {
      assert.ok(Math.abs(m.barTop - m.cardBottom - 8) <= 1, JSON.stringify(m));
      assert.ok(Math.abs(m.viewportBottom - m.barBottom - 8) <= 1, JSON.stringify(m));
      assert.ok(Math.abs(m.margin - expectedMargin(m)) <= 1, JSON.stringify(m));
      // A hidden bar keeps its layout rect, so the gap assertions above pass
      // even when pillUnsafe wrongly hides the pill — lock actual visibility.
      assert.equal(m.visibility, 'visible', JSON.stringify(m));
    };
    assertGaps(normal);
    // Larger UI fonts change the bar height and the spacer follows it.
    await b.evaluate(`document.documentElement.style.setProperty('--ui-font-size', '24px')`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await delay(100);
    const larger = await measure();
    assert.ok(larger.barHeight > normal.barHeight, JSON.stringify({ normal, larger }));
    assertGaps(larger);
    await choose(b, 'default');
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await b.evaluate(`document.querySelector('#card-a').style.marginBottom`), '', 'returning to in-card default restores the original margin');
    await choose(b, 'pill');
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const restored = await measure();
    assertGaps(restored);
    await b.evaluate('window.__zusageDispose()');
    assert.equal(await b.evaluate(`document.querySelector('#card-a').style.marginBottom`), '', 'disposing pill restores the original margin');
  });

  await t.test('bottom-docked gaps do not depend on the host padding or bottom inset', async () => {
    for (const [padding, inset] of [[0, 0], [12, 0], [16, 4]]) {
      await reset(b, { stored: 'pill' });
      await b.evaluate(`(() => {
        document.querySelector('#pane-b').remove();
        const pane = document.querySelector('#pane-a');
        pane.setAttribute('data-v4-composer-dock-content', 'true');
        Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '${inset}px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '${padding}px' });
      })()`);
      await delay(700);
      const m = await b.evaluate(`(() => {
        const card = document.querySelector('#card-a').getBoundingClientRect();
        const bar = document.querySelector('.zusage-root').getBoundingClientRect();
        return { gapAbove: bar.top - card.bottom, gapBelow: innerHeight - bar.bottom };
      })()`);
      assert.ok(Math.abs(m.gapAbove - 8) <= 1, `padding=${padding}, inset=${inset}: ${JSON.stringify(m)}`);
      if (padding + inset <= 16) assert.ok(Math.abs(m.gapBelow - 8) <= 1, `padding=${padding}, inset=${inset}: ${JSON.stringify(m)}`);
      else assert.ok(m.gapBelow >= 7, `padding=${padding}, inset=${inset}: ${JSON.stringify(m)}`);
    }
  });

  await t.test('extra host padding does not overlap a bottom-docked pill', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '40px' });
    })()`);
    await delay(700);
    const m = await b.evaluate(`(() => {
      const card = document.querySelector('#card-a').getBoundingClientRect();
      const bar = document.querySelector('.zusage-root').getBoundingClientRect();
      return { gapAbove: bar.top - card.bottom, gapBelow: innerHeight - bar.bottom };
    })()`);
    assert.ok(Math.abs(m.gapAbove - 8) <= 1, JSON.stringify(m));
    assert.ok(m.gapBelow >= 7, JSON.stringify(m));
  });

  await t.test('dynamic host padding and viewport changes keep both 8px gaps', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '0px' });
    })()`);
    const gaps = async () => b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), c = card.getBoundingClientRect();
      const r = document.querySelector('.zusage-root').getBoundingClientRect();
      const pane = document.querySelector('#pane-a').getBoundingClientRect();
      return { above: r.top - c.bottom, below: innerHeight - r.bottom, cardHeight: c.height,
        barHeight: r.height, dockHeight: pane.height, originalMargin: card.dataset.zuCardPad };
    })()`);
    for (const pad of [0, 16]) {
      await b.evaluate(`document.querySelector('#pane-a').style.paddingBottom = '${pad}px'`);
      await delay(700);
      const m = await gaps();
      assert.ok(m.originalMargin === '' || parseFloat(m.originalMargin) === 0, `host margin must start at zero: ${JSON.stringify({ pad, ...m })}`);
      assert.ok(m.dockHeight >= m.cardHeight + m.barHeight + Math.max(16, pad), `fixture must have room for both gaps: ${JSON.stringify({ pad, ...m })}`);
      assert.ok(Math.abs(m.above - 8) <= 1, `gap above after padding=${pad}: ${JSON.stringify(m)}`);
      assert.ok(Math.abs(m.below - 8) <= 1, `gap below after padding=${pad}: ${JSON.stringify(m)}`);
    }
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
    await delay(700);
    const resized = await gaps();
    assert.ok(Math.abs(resized.above - 8) <= 1 && Math.abs(resized.below - 8) <= 1, JSON.stringify(resized));
  });

  await t.test('preserves host margin changes made while pill mode is active', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`document.querySelector('#card-a').style.marginBottom = '11px'`);
    await delay(700);
    await choose(b, 'default');
    const margin = await b.evaluate(`document.querySelector('#card-a').style.marginBottom`);
    assert.equal(margin, '11px', 'switching themes must restore the host-updated inline margin');
  });

  await t.test('an attachment error remains visible above the pill', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a'), card = document.querySelector('#card-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '16px' });
      const shell = document.createElement('div'), form = document.createElement('form');
      shell.className = 'chat-composer-input-surface';
      card.parentElement.insertBefore(shell, card);
      shell.appendChild(form);
      form.appendChild(card);
      const error = document.createElement('p');
      error.textContent = 'Unable to attach a file';
      error.style.cssText = 'margin:0;padding:12px;line-height:20px';
      shell.appendChild(error);
      window.__attachmentError = error;
    })()`);
    await delay(1400);
    const measure = async () => b.evaluate(`(() => {
      const error = window.__attachmentError.getBoundingClientRect();
      const bar = document.querySelector('.zusage-root').getBoundingClientRect();
      return { errorBottom: error.bottom, barTop: bar.top, barBottom: bar.bottom, viewportBottom: innerHeight };
    })()`);
    const oneLine = await measure();
    assert.ok(oneLine.barTop >= oneLine.errorBottom + 7, JSON.stringify(oneLine));
    assert.ok(Math.abs(oneLine.viewportBottom - oneLine.barBottom - 8) <= 1, JSON.stringify(oneLine));
    await b.evaluate(`window.__attachmentError.textContent = 'Unable to attach a file '.repeat(30)`);
    await delay(800);
    const wrapped = await measure();
    assert.ok(wrapped.barTop >= wrapped.errorBottom + 7, JSON.stringify(wrapped));
    assert.ok(Math.abs(wrapped.viewportBottom - wrapped.barBottom - 8) <= 1, JSON.stringify(wrapped));
    await b.evaluate(`window.__attachmentError.remove()`);
    await delay(800);
    const closed = await measure();
    assert.ok(Math.abs(closed.viewportBottom - closed.barBottom - 8) <= 1, JSON.stringify(closed));
    const cardGap = await b.evaluate(`(() => {
      const card = document.querySelector('#card-a').getBoundingClientRect();
      const bar = document.querySelector('.zusage-root').getBoundingClientRect();
      return bar.top - card.bottom;
    })()`);
    assert.ok(Math.abs(cardGap - 8) <= 1, `card gap after error removal: ${cardGap}px`);
  });

  await t.test('replacing an attachment error with a new node retains its position above the pill', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`(() => {
      document.querySelector('#pane-b').remove();
      const pane = document.querySelector('#pane-a'), card = document.querySelector('#card-a');
      pane.setAttribute('data-v4-composer-dock-content', 'true');
      Object.assign(pane.style, { position: 'fixed', top: 'auto', bottom: '0px', height: '230px', display: 'flex', flexDirection: 'column', justifyContent: 'end', paddingBottom: '16px' });
      const shell = document.createElement('div'), form = document.createElement('form');
      shell.className = 'chat-composer-input-surface';
      card.parentElement.insertBefore(shell, card); shell.appendChild(form); form.appendChild(card);
      window.__errorShell = shell;
    })()`);
    await delay(800);
    const initial = await b.evaluate(`(() => {
      const card = document.querySelector('#card-a').getBoundingClientRect();
      const bar = document.querySelector('.zusage-root').getBoundingClientRect();
      return bar.top - card.bottom;
    })()`);
    assert.ok(Math.abs(initial - 8) <= 1, `initial gap: ${initial}px`);
    await b.evaluate(`(() => {
      const error = document.createElement('p'); error.textContent = 'A new attachment error';
      error.style.cssText = 'margin:0;padding:12px;line-height:20px'; window.__errorShell.appendChild(error);
      window.__newAttachmentError = error;
    })()`);
    await delay(800);
    const m = await b.evaluate(`(() => {
      const error = window.__newAttachmentError.getBoundingClientRect();
      const bar = document.querySelector('.zusage-root').getBoundingClientRect();
      return { above: bar.top - error.bottom, below: innerHeight - bar.bottom };
    })()`);
    assert.ok(m.above >= 7 && m.below >= 7, JSON.stringify(m));
  });

  await t.test('switching back to default resets the compact bar scroll position', async () => {
    await reset(b, { stored: 'pill', width: 500, narrow: true });
    const before = await b.evaluate(`(() => {
      const main = document.querySelector('.zusage-root .zu-main');
      main.scrollLeft = main.scrollWidth;
      return { left: main.scrollLeft, overflow: main.scrollWidth > main.clientWidth };
    })()`);
    assert.ok(before.overflow && before.left > 0, 'fixture must start with a scrolled compact bar');
    await choose(b, 'default');
    const after = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), main = bar.querySelector('.zu-main');
      const first = main.querySelector('.it'), r = first.getBoundingClientRect(), mr = main.getBoundingClientRect();
      return { theme: bar.getAttribute('data-zusage-theme'), left: main.scrollLeft, firstLeft: r.left, mainLeft: mr.left };
    })()`);
    assert.equal(after.theme, 'default');
    assert.equal(after.left, 0, 'default mode must reset pill scrollLeft synchronously');
    assert.ok(after.firstLeft >= after.mainLeft - 1, JSON.stringify(after));
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await b.evaluate(`document.querySelector('.zusage-root .zu-main').scrollLeft`), 0, 'later frames must not restore the old offset');
  });

  await t.test('the left pane settings panel centers in the application viewport independent of its card width', async () => {
    await reset(b, { stored: 'pill' });
    const initial = await b.evaluate(`(() => {
      const gear = document.querySelector('.zusage-root .zu-gear'), r = gear.getBoundingClientRect();
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    })()`);
    await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...initial });
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...initial, button: 'left', clickCount: 1 });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...initial, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 180));
    const geometry = await b.evaluate(`(() => {
      const panel = document.querySelectorAll('.zu-settings')[0], card = document.querySelector('#card-a');
      const p = panel.getBoundingClientRect(), c = card.getBoundingClientRect();
      const expectedW = Math.min(920, Math.max(0, innerWidth - (innerWidth >= 720 ? 48 : 24)));
      return {
        open: panel.classList.contains('open'),
        openPanels: document.querySelectorAll('.zu-settings.open').length,
        openBackdrops: document.querySelectorAll('.zu-settings-backdrop.open').length,
        panelLeft: p.left, panelRight: p.right, panelWidth: p.width,
        cardWidth: c.width, viewportWidth: innerWidth, expectedW
      };
    })()`);
    assert.equal(geometry.open, true, 'first pane settings should open');
    assert.equal(geometry.openPanels, 1, 'only one active settings window across panes');
    assert.equal(geometry.openBackdrops, 1, 'only one active modal backdrop across panes');
    assert.ok(Math.abs(geometry.panelWidth - geometry.expectedW) <= 2, JSON.stringify(geometry));
    assert.ok(geometry.panelWidth > geometry.cardWidth, 'centered settings center is no longer cramped by the left pane card width');
    assert.ok(Math.abs(geometry.panelLeft - (geometry.viewportWidth - geometry.panelRight)) <= 2, JSON.stringify(geometry));
  });

  await t.test('moving a surface out of an animating ancestor stops the sampling timer', async () => {
    await reset(b, { stored: 'pill' });
    const result = await b.evaluate(`(async () => {
      const card = document.querySelector('#card-a'), parent = card.parentElement;
      const inner = document.createElement('div'), outer = document.createElement('div');
      parent.insertBefore(outer, card);
      outer.appendChild(inner);
      inner.appendChild(card);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const originalSetInterval = window.setInterval, originalClearInterval = window.clearInterval;
      const active = new Set();
      window.setInterval = function(fn, ms) {
        const id = originalSetInterval(fn, ms);
        if (ms === 80) active.add(id);
        return id;
      };
      window.clearInterval = function(id) { active.delete(id); return originalClearInterval(id); };
      outer.dispatchEvent(new TransitionEvent('transitionrun', { bubbles: true, propertyName: 'border-color' }));
      const started = active.size;
      parent.appendChild(inner);
      await new Promise(resolve => setTimeout(resolve, 250));
      const remaining = active.size;
      window.setInterval = originalSetInterval;
      window.clearInterval = originalClearInterval;
      return { started, remaining, inputConnected: card.querySelector('textarea').isConnected };
    })()`);
    assert.equal(result.started, 1, 'fixture must start the 80ms sampler');
    assert.equal(result.remaining, 0, 'moving the composer out of the animated ancestor must stop it');
    assert.equal(result.inputConnected, true);
  });

  await t.test('pill inherits its own surface in light, dark, focus and highspeed phase changes', async () => {
    await reset(b, { stored: 'pill' });
    const check = async (i, selector) => {
      const pair = await compareSurface(b, i, selector);
      assert.deepEqual(pair.bar, pair.surface, selector);
      return pair;
    };
    const light = await check(0, '#card-a');
    const highNormal = await check(1, '#highspeed');
    assert.notDeepEqual(light.surface, highNormal.surface, 'each pane must actually have a different surface');
    await b.evaluate(`document.documentElement.classList.add('dark')`);
    await delay(100);
    const dark = await check(0, '#card-a');
    assert.notDeepEqual(dark.surface, light.surface, 'host theme must actually change the fixture');
    await check(1, '#highspeed');
    await b.evaluate(`document.querySelector('#card-a textarea').focus()`);
    await delay(100);
    const focused = await check(0, '#card-a');
    assert.notDeepEqual(focused.surface, dark.surface, 'ordinary focus must actually change the fixture');
    await b.evaluate(`document.querySelector('#card-b textarea').focus()`);
    await delay(100);
    const highFocus = await check(1, '#highspeed');
    /* 宿主真实行为：Highspeed 聚焦不改变边框（transparent/idle），失焦后稳定态紫色保持——
     * 聚焦/失焦只断言药丸持续与表面一致；表面真实变化由阶段切换与末尾主题翻转覆盖。 */
    await b.evaluate(`document.querySelector('#highspeed [data-phase]').dataset.phase = 'stable'`);
    await delay(100);
    const highStable = await check(1, '#highspeed');
    assert.notDeepEqual(highStable.surface, highNormal.surface, 'highspeed phase must actually change the fixture');
    await b.evaluate('document.activeElement.blur()');
    await delay(100);
    const highBlur = await check(1, '#highspeed');
    assert.deepEqual(highBlur.surface, highStable.surface, 'stable purple persists across blur in the real host');
    await b.evaluate(`document.documentElement.classList.remove('dark')`);
    await delay(100);
    await check(0, '#card-a');
    const highLight = await check(1, '#highspeed');
    assert.notDeepEqual(highLight.surface, highBlur.surface, 'final theme flip must actually change the fixture');
  });

  await t.test('focus changing an inner wrapper background does not change the owning card', async () => {
    await reset(b, { stored: 'pill' });
    await b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), input = card.querySelector('textarea');
      const wrapper = document.createElement('div');
      wrapper.id = 'focus-wrapper';
      wrapper.style.cssText = 'margin-left:34px;margin-right:6px';
      card.insertBefore(wrapper, input);
      wrapper.appendChild(input);
      const style = document.createElement('style');
      style.textContent = '#focus-wrapper:focus-within{background:rgb(250,100,50);border:3px solid rgb(200,40,20)}';
      document.head.appendChild(style);
      window.__wrapperInput = input;
    })()`);
    await delay(700);
    const inspect = async () => b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), wrap = document.querySelector('#focus-wrapper');
      const bar = document.querySelectorAll('.zusage-root')[0];
      const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      return { same: wrap.querySelector('textarea') === window.__wrapperInput && window.__wrapperInput.isConnected,
        cardBackground: getComputedStyle(card).backgroundColor, wrapBackground: getComputedStyle(wrap).backgroundColor,
        barBackground: getComputedStyle(bar).backgroundColor, cardMargin: card.style.marginBottom, wrapperMargin: wrap.style.marginBottom,
        barCenter: (r.left + r.right) / 2, cardCenter: (c.left + c.right) / 2, wrapCenter: (w.left + w.right) / 2,
        barTop: r.top, cardBottom: c.bottom };
    })()`);
    const before = await inspect();
    assert.equal(before.wrapBackground, 'rgba(0, 0, 0, 0)', 'fixture wrapper starts transparent');
    assert.ok(Math.abs(before.cardCenter - before.wrapCenter) > 5, 'wrapper and card centers must differ');
    await b.evaluate(`window.__wrapperInput.focus()`);
    await delay(700); // Check even after the next heavy reconciliation.
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const focused = await inspect();
    assert.equal(focused.same, true);
    assert.notEqual(focused.wrapBackground, before.wrapBackground, 'focus must really change the wrapper background');
    assert.notEqual(focused.wrapBackground, focused.cardBackground, 'fixture distinguishes wrapper from owning card');
    assert.equal(focused.barBackground, focused.cardBackground, JSON.stringify(focused));
    assert.ok(Math.abs(focused.barCenter - focused.cardCenter) <= 2, JSON.stringify(focused));
    assert.ok(focused.barTop >= focused.cardBottom - 1, JSON.stringify(focused));
    assert.ok(parseFloat(focused.cardMargin) > 0, JSON.stringify(focused));
    assert.equal(focused.wrapperMargin, '', 'transparent wrapper must never receive the spacer');
  });

  await t.test('an existing composer follows in-place highspeed activation and removal', async () => {
    await reset(b, { stored: 'pill' });
    // Insert the stable wrapper before the observations. The input, card and wrapper
    // then remain connected and identical while only the highspeed attributes change.
    await b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), parent = card.parentElement;
      const outer = document.createElement('div');
      outer.id = 'switch-surface';
      parent.insertBefore(outer, card);
      outer.appendChild(card);
      window.__sameComposer = card.querySelector('textarea');
      window.__sameCard = card;
      window.__sameSurface = outer;
    })()`);
    await delay(750); // One coordinator/heavy reconciliation period.
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const inspect = async () => b.evaluate(`(() => {
      const bar = document.querySelectorAll('.zusage-root')[0];
      const card = document.querySelector('#card-a'), outer = document.querySelector('#switch-surface');
      const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect(), o = outer.getBoundingClientRect();
      const props = ['backgroundColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRadius'];
      const style = el => { const s = getComputedStyle(el); return Object.fromEntries(props.map(k => [k, s[k]])); };
      return { same: window.__sameComposer === card.querySelector('textarea') && window.__sameCard === card &&
          window.__sameSurface === outer && window.__sameComposer.isConnected && card.isConnected && outer.isConnected,
        bar: style(bar), card: style(card), outer: style(outer), cardMargin: card.style.marginBottom,
        outerMargin: outer.style.marginBottom, barHeight: r.height, barCenter: (r.left + r.right) / 2, barTop: r.top,
        cardCenter: (c.left + c.right) / 2, cardBottom: c.bottom,
        outerCenter: (o.left + o.right) / 2, outerBottom: o.bottom };
    })()`);
    const ordinary = await inspect();
    assert.equal(ordinary.same, true);
    assert.deepEqual(ordinary.bar, ordinary.card);
    assert.ok(Math.abs(ordinary.barCenter - ordinary.cardCenter) <= 2, JSON.stringify(ordinary));
    assert.ok(ordinary.barTop >= ordinary.cardBottom - 1, JSON.stringify(ordinary));
    assert.ok(Math.abs(parseFloat(ordinary.cardMargin) - Math.ceil(ordinary.barHeight)) <= 1, 'pill spacer reserves the 8px gaps around the pill');
    assert.equal(ordinary.outerMargin, '', 'unmarked wrapper must not own the spacer');

    await b.evaluate(`document.querySelector('#switch-surface').classList.add('highspeed-composer-surface');
      document.querySelector('#switch-surface').setAttribute('data-highspeed-composer', 'true');`);
    await delay(750);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const active = await inspect();
    assert.equal(active.same, true, 'activating highspeed must not replace the composer');
    assert.notDeepEqual(active.outer, ordinary.card, 'fixture must provide distinct highspeed colors');
    assert.ok(Math.abs(active.outerCenter - active.cardCenter) > 10, 'fixture must distinguish outer and inner geometry');
    assert.deepEqual(active.bar, active.outer, 'pill must adopt the highspeed surface');
    assert.ok(Math.abs(active.barCenter - active.outerCenter) <= 2, JSON.stringify(active));
    assert.ok(active.barTop >= active.outerBottom - 1, JSON.stringify(active));
    assert.equal(active.cardMargin, '', 'old card spacer must be restored');
    assert.ok(Math.abs(parseFloat(active.outerMargin) - Math.ceil(active.barHeight)) <= 1, 'highspeed surface reserves the 8px gaps');

    await b.evaluate(`document.querySelector('#switch-surface').classList.remove('highspeed-composer-surface');
      document.querySelector('#switch-surface').removeAttribute('data-highspeed-composer');`);
    await delay(750);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const restored = await inspect();
    assert.equal(restored.same, true, 'deactivating highspeed must not replace the composer');
    assert.deepEqual(restored.bar, restored.card, 'pill must return to the ordinary card');
    assert.ok(Math.abs(restored.barCenter - restored.cardCenter) <= 2, JSON.stringify(restored));
    assert.ok(restored.barTop >= restored.cardBottom - 1, JSON.stringify(restored));
    assert.ok(Math.abs(parseFloat(restored.cardMargin) - Math.ceil(restored.barHeight)) <= 1, 'ordinary card keeps the 8px-gap spacer');
    assert.equal(restored.outerMargin, '', 'highspeed surface spacer must be restored');
  });

  await t.test('in-place highspeed marker is discovered without a 600ms reconciliation', async () => {
    await reset(b, { stored: 'pill', freeze600: true });
    // Reuse an ancestor that was already present when the overlay mounted.
    // The input remains connected and in the same place throughout the test.
    await b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), outer = card.parentElement;
      outer.id = 'switch-surface';
      outer.style.left = '50px';
      window.__fastInput = card.querySelector('textarea');
    })()`);
    await delay(100);
    await b.evaluate('window.__freeze600 = true');
    const result = await b.evaluate(`(async () => {
      const card = document.querySelector('#card-a'), outer = document.querySelector('#switch-surface');
      const bar = document.querySelectorAll('.zusage-root')[0], started = performance.now(), ran = window.__ran600;
      outer.classList.add('highspeed-composer-surface');
      outer.setAttribute('data-highspeed-composer', 'true');
      while (performance.now() - started < 500) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const r = bar.getBoundingClientRect(), o = outer.getBoundingClientRect();
        const matches = getComputedStyle(bar).backgroundColor === getComputedStyle(outer).backgroundColor &&
          Math.abs((r.left + r.right - o.left - o.right) / 2) <= 2 && r.top >= o.bottom - 1 &&
          parseFloat(outer.style.marginBottom) > 0 && card.style.marginBottom === '';
        if (matches) return { matched: true, elapsed: performance.now() - started,
          sameInput: card.querySelector('textarea') === window.__fastInput && window.__fastInput.isConnected,
          heavyRan: window.__ran600 - ran, blocked: window.__blocked600 };
      }
      const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect(), o = outer.getBoundingClientRect();
      return { matched: false, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran, blocked: window.__blocked600,
        barBg: getComputedStyle(bar).backgroundColor, cardBg: getComputedStyle(card).backgroundColor,
        outerBg: getComputedStyle(outer).backgroundColor, bar: [r.left, r.top, r.width, r.height],
        card: [c.left, c.top, c.width, c.height], outer: [o.left, o.top, o.width, o.height],
        cardMargin: card.style.marginBottom, outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(result.heavyRan, 0, '600ms periodic callbacks must not run during observation');
    assert.equal(result.matched, true, JSON.stringify(result));
    assert.equal(result.sameInput, true, 'existing composer must remain connected');
    assert.ok(result.elapsed < 500, JSON.stringify(result));
    const removed = await b.evaluate(`(async () => {
      const card = document.querySelector('#card-a'), outer = document.querySelector('#switch-surface');
      const bar = document.querySelectorAll('.zusage-root')[0], started = performance.now(), ran = window.__ran600;
      outer.classList.remove('highspeed-composer-surface');
      outer.removeAttribute('data-highspeed-composer');
      while (performance.now() - started < 500) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect();
        const matches = getComputedStyle(bar).backgroundColor === getComputedStyle(card).backgroundColor &&
          Math.abs((r.left + r.right - c.left - c.right) / 2) <= 2 && r.top >= c.bottom - 1 &&
          Math.abs(parseFloat(card.style.marginBottom) - Math.ceil(r.height)) <= 1 && outer.style.marginBottom === '';
        if (matches) return { matched: true, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran,
          sameInput: card.querySelector('textarea') === window.__fastInput && window.__fastInput.isConnected };
      }
      return { matched: false, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran,
        cardMargin: card.style.marginBottom, outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(removed.heavyRan, 0, 'marker removal must not rely on the 600ms timer');
    assert.equal(removed.matched, true, JSON.stringify(removed));
    assert.equal(removed.sameInput, true);
    assert.ok(removed.elapsed < 500, JSON.stringify(removed));
  });

  await t.test('a newly inserted ancestor is observed before its highspeed marker changes', async () => {
    await reset(b, { stored: 'pill', freeze600: true });
    await b.evaluate(`(() => {
      const card = document.querySelector('#card-a'), outer = document.createElement('div');
      window.__fastInput = card.querySelector('textarea');
      window.__fastCard = card;
      window.__fastOuter = outer;
      window.__freeze600 = true;
      outer.id = 'switch-surface';
      card.parentElement.insertBefore(outer, card);
      outer.appendChild(card);
    })()`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    const result = await b.evaluate(`(async () => {
      const card = window.__fastCard, outer = window.__fastOuter;
      const bar = document.querySelectorAll('.zusage-root')[0], started = performance.now(), ran = window.__ran600;
      outer.classList.add('highspeed-composer-surface');
      outer.setAttribute('data-highspeed-composer', 'true');
      while (performance.now() - started < 500) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const r = bar.getBoundingClientRect(), o = outer.getBoundingClientRect();
        const matches = getComputedStyle(bar).backgroundColor === getComputedStyle(outer).backgroundColor &&
          Math.abs((r.left + r.right - o.left - o.right) / 2) <= 2 && r.top >= o.bottom - 1 &&
          Math.abs(parseFloat(outer.style.marginBottom) - Math.ceil(r.height)) <= 1 && card.style.marginBottom === '';
        if (matches) return { matched: true, elapsed: performance.now() - started,
          sameInput: card.querySelector('textarea') === window.__fastInput && window.__fastInput.isConnected,
          heavyRan: window.__ran600 - ran };
      }
      const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect(), o = outer.getBoundingClientRect();
      return { matched: false, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran,
        barBg: getComputedStyle(bar).backgroundColor, outerBg: getComputedStyle(outer).backgroundColor,
        bar: [r.left, r.top, r.width, r.height], card: [c.left, c.top, c.width, c.height],
        outer: [o.left, o.top, o.width, o.height], cardMargin: card.style.marginBottom, outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(result.heavyRan, 0, 'new ancestor must be tracked without the 600ms timer');
    assert.equal(result.matched, true, JSON.stringify(result));
    assert.equal(result.sameInput, true, 'same composer must remain connected during the marker change');
    assert.ok(result.elapsed < 500, JSON.stringify(result));
  });

  await t.test('highspeed exit restores a card whose outer surface has no chat-composer class', async () => {
    await reset(b, { stored: 'pill', freeze600: true });
    // #highspeed exists before injection and intentionally has only the highspeed
    // class. Keep the same connected input while disabling that outer surface.
    const before = await b.evaluate(`(() => {
      const outer = document.querySelector('#highspeed'), card = document.querySelector('#card-b');
      const bar = document.querySelectorAll('.zusage-root')[1];
      window.__unmarkedInput = card.querySelector('textarea');
      window.__freeze600 = true;
      const r = bar.getBoundingClientRect(), o = outer.getBoundingClientRect();
      return { hasChatClass: outer.classList.contains('chat-composer-input-surface'),
        bg: getComputedStyle(bar).backgroundColor, outerBg: getComputedStyle(outer).backgroundColor,
        centerDelta: Math.abs((r.left + r.right - o.left - o.right) / 2), outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(before.hasChatClass, false, 'fixture outer must not have the host chat-composer class');
    assert.equal(before.bg, before.outerBg);
    assert.ok(before.centerDelta <= 2 && parseFloat(before.outerMargin) > 0, JSON.stringify(before));
    const after = await b.evaluate(`(async () => {
      const outer = document.querySelector('#highspeed'), card = document.querySelector('#card-b');
      const bar = document.querySelectorAll('.zusage-root')[1], started = performance.now(), ran = window.__ran600;
      outer.classList.remove('highspeed-composer-surface');
      outer.removeAttribute('data-highspeed-composer');
      while (performance.now() - started < 500) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect();
        const same = card.querySelector('textarea') === window.__unmarkedInput && window.__unmarkedInput.isConnected;
        const matches = getComputedStyle(bar).backgroundColor === getComputedStyle(card).backgroundColor &&
          Math.abs((r.left + r.right - c.left - c.right) / 2) <= 2 && r.top >= c.bottom - 1 &&
          Math.abs(parseFloat(card.style.marginBottom) - Math.ceil(r.height)) <= 1 && outer.style.marginBottom === '';
        if (matches) return { matched: true, same, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran };
      }
      const r = bar.getBoundingClientRect(), c = card.getBoundingClientRect();
      return { matched: false, elapsed: performance.now() - started, heavyRan: window.__ran600 - ran,
        barBg: getComputedStyle(bar).backgroundColor, cardBg: getComputedStyle(card).backgroundColor,
        bar: [r.left, r.top, r.width, r.height], card: [c.left, c.top, c.width, c.height],
        cardMargin: card.style.marginBottom, outerMargin: outer.style.marginBottom };
    })()`);
    assert.equal(after.heavyRan, 0, 'restoration must not depend on the 600ms timer');
    assert.equal(after.matched, true, JSON.stringify(after));
    assert.equal(after.same, true, 'the original input must remain connected');
    assert.ok(after.elapsed < 500, JSON.stringify(after));
  });

  await t.test('pill tooltips explicitly show zero cache hit rate when input is positive', async () => {
    await reset(b, { stored: 'pill' });
    const zeroCache = JSON.parse(JSON.stringify(payload));
    for (const entry of zeroCache.recent) {
      entry.cache_read = 0;
      entry.last_turn.cache_read = 0;
    }
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(zeroCache)})`);
    const tips = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), items = [...bar.querySelectorAll('.zu-main .it')];
      const turn = items.find(el => el.textContent.includes('12.5万'));
      const session = items.find(el => el.textContent.includes('58.25万'));
      if (!turn || !session) throw new Error('turn or session item missing');
      const readTip = el => { el.focus(); const tip = document.getElementById(el.getAttribute('aria-describedby'));
        return tip && tip.textContent; };
      return { turn: readTip(turn), session: readTip(session) };
    })()`);
    assert.match(tips.turn, /输入/);
    assert.match(String(tips.turn), /缓存\s*0%/, 'positive turn input and zero cached tokens must show 0% (v299.1 turn label)');
    assert.match(String(tips.session), /输入/);
    assert.match(String(tips.session), /缓存\s*0%/, 'positive session input and zero cached tokens must show 0% (v300 session label)');
  });

  await t.test('focused turn tooltip refreshes hidden values without replacing its unchanged item', async () => {
    await reset(b, { stored: 'pill' });
    const initial = await b.evaluate(`(() => {
      const main = document.querySelector('.zusage-root .zu-main');
      const item = [...main.querySelectorAll('.it')].find(el => el.textContent.includes('12.5万'));
      if (!item) throw new Error('turn item missing');
      item.focus();
      window.__unchangedMain = main;
      window.__unchangedItem = item;
      const id = item.getAttribute('aria-describedby'), tip = id && document.getElementById(id);
      return { focused: document.activeElement === item, id, visible: !!tip && getComputedStyle(tip).display !== 'none',
        tip: tip && tip.textContent, html: main.innerHTML };
    })()`);
    assert.ok(initial.focused && initial.id && initial.visible, JSON.stringify(initial));
    assert.match(initial.tip, /平均耗时\s*3\.5s/);
    assert.match(initial.tip, /本轮[\s\S]*?3\s*次请求/);
    const inspect = async () => b.evaluate(`(() => {
      const main = document.querySelector('.zusage-root .zu-main'), item = window.__unchangedItem;
      const id = item.getAttribute('aria-describedby'), tip = id && document.getElementById(id);
      return { sameMain: main === window.__unchangedMain, sameItem: item.isConnected && main.contains(item),
        focused: document.activeElement === item, id, visible: !!tip && getComputedStyle(tip).display !== 'none',
        tip: tip && tip.textContent, html: main.innerHTML };
    })()`);
    const duration = JSON.parse(JSON.stringify(payload));
    duration.recent[0].last_turn.avg_duration_ms = 8100;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(duration)})`);
    const afterDuration = await inspect();
    assert.ok(afterDuration.sameMain && afterDuration.sameItem && afterDuration.focused, JSON.stringify(afterDuration));
    assert.equal(afterDuration.html, initial.html, 'hidden duration must not rebuild or change the pill surface');
    assert.equal(afterDuration.id, initial.id, 'tooltip relationship must stay on the focused element');
    assert.equal(afterDuration.visible, true);
    assert.match(afterDuration.tip, /平均耗时\s*8\.1s/);
    assert.doesNotMatch(afterDuration.tip, /平均耗时\s*3\.5s/);
    const requests = JSON.parse(JSON.stringify(duration));
    requests.recent[0].last_turn.requests = 7;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(requests)})`);
    const afterRequests = await inspect();
    assert.ok(afterRequests.sameMain && afterRequests.sameItem && afterRequests.focused, JSON.stringify(afterRequests));
    assert.equal(afterRequests.html, initial.html, 'hidden request count must not rebuild or change the pill surface');
    assert.equal(afterRequests.id, initial.id);
    assert.equal(afterRequests.visible, true);
    assert.match(afterRequests.tip, /本轮[\s\S]*?7\s*次请求/);
    assert.match(afterRequests.tip, /平均耗时\s*8\.1s/);
    assert.doesNotMatch(afterRequests.tip, /本轮[\s\S]*?3\s*次请求/);
  });

  await t.test('focused item replacement retains focus and its updated tooltip relationship', async () => {
    await reset(b, { stored: 'pill' });
    const before = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root');
      const item = [...bar.querySelectorAll('.zu-main .it')].find(el => el.textContent.includes('12.5万'));
      if (!item) throw new Error('turn item missing');
      item.focus();
      window.__oldFocusedItem = item;
      const id = item.getAttribute('aria-describedby'), tip = document.getElementById(id);
      return { focused: document.activeElement === item, id, tip: tip && tip.textContent,
        visible: tip && getComputedStyle(tip).display !== 'none' };
    })()`);
    assert.equal(before.focused, true);
    assert.ok(before.id && before.visible, JSON.stringify(before));
    assert.match(before.tip, /12\.5万|10万/);
    const updated = JSON.parse(JSON.stringify(payload));
    updated.recent[0].last_turn.total = 230000;
    updated.recent[0].last_turn.input = 200000;
    updated.recent[0].last_turn.cache_read = 50000;
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(updated)})`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const after = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root');
      const item = [...bar.querySelectorAll('.zu-main .it')].find(el => el.textContent.includes('23万'));
      const id = item && item.getAttribute('aria-describedby'), tip = id && document.getElementById(id);
      return { replaced: !!item && item !== window.__oldFocusedItem && !window.__oldFocusedItem.isConnected,
        focused: document.activeElement === item, id, tip: tip && tip.textContent,
        visible: !!tip && getComputedStyle(tip).display !== 'none' };
    })()`);
    assert.equal(after.replaced, true, 'fixture must actually rebuild the focused item');
    assert.equal(after.focused, true, 'focus should follow the replacement item');
    assert.ok(after.id && after.visible, JSON.stringify(after));
    assert.match(after.tip, /20万/, 'replacement tooltip must reflect the updated input');
    assert.match(after.tip, /缓存\s*25%/, 'replacement tooltip must reflect updated cache ratio (v299.1 turn label)');
  });

  await t.test('compact display keeps values, detail tooltip, units and quota across round trip', async () => {
    await reset(b);
    // Remove width-based shrink hysteresis from this content-only comparison.
    await b.evaluate(`document.querySelectorAll('.zusage-root .zu-main').forEach(el => {
      Object.defineProperty(el, 'clientWidth', { value: 10000, configurable: true });
      Object.defineProperty(el, 'scrollWidth', { value: 0, configurable: true });
    })`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const inspect = async () => b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root');
      const items = [...bar.querySelectorAll('.zu-main .it')];
      const turn = items.find(el => el.textContent.includes('12.5万'));
      const session = items.find(el => el.textContent.includes('58.25万'));
      if (!turn || !session) throw new Error('turn or session item missing');
      const readTip = el => {
        el.focus();
        const tip = document.getElementById(el.getAttribute('aria-describedby'));
        return tip && tip.textContent;
      };
      return { visible: turn.textContent, tip: readTip(turn), session: session.textContent, sessionTip: readTip(session),
        quota: document.querySelector('.zu-quota').textContent, total: bar.textContent, itemCount: items.length };
    })()`);
    const normal = await inspect();
    assert.match(normal.visible, /12\.5万/);
    assert.match(normal.tip, /本轮/);
    assert.match(normal.tip, /平均首字延迟/);   // v534：本轮卡耗时行改名
    assert.match(normal.quota, /26%/);
    assert.match(normal.total, /58\.25万/);
    await choose(b, 'pill');
    const pill = await inspect();
    assert.match(pill.visible, /12\.5万/);
    assert.equal(pill.tip, normal.tip, 'compact mode must retain the full turn tooltip');
    assert.equal(pill.sessionTip, normal.sessionTip, 'compact mode must retain the full session tooltip');
    assert.equal(pill.itemCount, normal.itemCount, 'compact mode must retain each interactive item');
    assert.equal(pill.quota, normal.quota, 'quota text must not depend on bar theme');
    assert.match(pill.total, /58\.25万/);
    assert.ok(pill.visible.length < normal.visible.length, 'pill should omit secondary turn fields');
    assert.ok(pill.session.length < normal.session.length, 'pill should omit secondary session fields');
    await choose(b, 'default', 1);
    const restored = await inspect();
    assert.equal(restored.visible, normal.visible);
    assert.equal(restored.session, normal.session);
    assert.equal(restored.tip, normal.tip);
    assert.equal(restored.sessionTip, normal.sessionTip);
    assert.equal(restored.quota, normal.quota);
  });

  await t.test('reinjection removes the previous generation and leaves no duplicate handlers', async () => {
    await reset(b, { stored: 'pill' });
    /* 旧代两片面板的引用只能在打开时接住（关闭态不在文档）；第 0 片接着保持打开去重注入——
     * 「重注入摘掉旧代打开着的面板」才量得出来；新代各自的齿轮打开的必须是两个互不相同的新节点 */
    await b.evaluate('window.__oldPanels = []; window.__newPanels = []');
    const grabPanel = () => b.evaluate(`window.__oldPanels.unshift(document.querySelector('.zu-settings'))`);
    await withSettings(b, 1, grabPanel);
    await openSettingsPanel(b, 0);
    await grabPanel();
    await b.evaluate(`window.__oldBars = [...document.querySelectorAll('.zusage-root')]; window.__oldGeneration = window.__zusageGen; window.__zusageOverlay = false;`);
    await b.evaluate(overlay);
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2 && [...document.querySelectorAll('.zusage-root')].every(b => getComputedStyle(b).display !== 'none')`);
    const clean = await b.evaluate(`({ generation: window.__zusageGen, previous: window.__oldGeneration,
      oldConnected: window.__oldBars.map(b => b.isConnected), oldPanelsConnected: window.__oldPanels.map(p => p.isConnected) })`);
    assert.ok(clean.generation > clean.previous);
    assert.deepEqual(clean.oldConnected, [false, false]);
    assert.deepEqual(clean.oldPanelsConnected, [false, false], 'the old generation leaves no panel behind, not even the open one');
    for (const i of [0, 1]) await withSettings(b, i, () => b.evaluate(`window.__newPanels.push(document.querySelector('.zu-settings'))`));
    assert.deepEqual(await b.evaluate(`({ two: window.__newPanels.length === 2 && window.__newPanels[0] !== window.__newPanels[1],
      noneOld: window.__newPanels.every(p => !window.__oldPanels.includes(p)) })`), { two: true, noneOld: true });
    assert.deepEqual(await themes(b), ['pill', 'pill']);
    await b.evaluate('window.__testWrites.length = 0');
    await choose(b, 'default');
    assert.deepEqual(await themes(b), ['default', 'default']);
    assert.deepEqual(await b.evaluate('window.__testWrites'), [['zusage3.theme', 'default']]);
    /* 关闭态面板本就不在文档：开着面板释放，才量得出 dispose 把它（连同遮罩）摘干净 */
    await openSettingsPanel(b, 0);
    await b.evaluate('window.__zusageDispose()');
    assert.equal(await b.evaluate(`document.querySelectorAll('.zusage-root, .zu-settings, .zu-settings-backdrop').length`), 0);
  });
});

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
      const el = tip.querySelector('.rt-models .rt-row span') || tip.querySelector('.zu-stat-v') || tip.querySelector('.zu-stat-time span');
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

// issue #517: the pill bar floats over the message timeline (ZCode 4.0 mounts
// the composer as sticky inside the scrollable timeline), so content scrolls
// behind the bar. The bar must clip the timeline below itself instead.
test('injected stylesheets are brace-balanced (isolated fixture)', { skip: skipReason, timeout: 45000 }, async t => {
  // 2026-12-03 智能伙伴 3.0 集成期实证：06 分片一条新样式行漏了收尾 `}`，浏览器把同一 <style> 里其后
  // 682 条规则（全部 tooltip / 药丸样式）当成未闭合块丢弃；VM 切片测试与静态棘轮都不解析 CSS，
  // 只有上面的真实几何用例变红、还被误判成时序抖动。这里直接对「实际注入的样式文本」做花括号配平：
  // CSS 字符串与注释之外，深度不为负、收尾为 0。
  const b = await startBrowser(t);
  await reset(b, { stored: 'default' });
  await b.waitFor(`!!document.querySelector('.zusage-root .zu-main .it')`, 'bar cells missing');
  const report = await b.evaluate(`(() => [...document.querySelectorAll('style')].map((el, index) => {
    const text = el.textContent || '';
    let depth = 0, min = 0, at = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 1; continue; }
      if (c === '"' || c === "'") { i++; while (i < text.length && text[i] !== c) { if (text[i] === '\\\\') i++; i++; } continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth < 0 && at < 0) at = i; }
      if (depth < min) min = depth;
    }
    let parsed = -1;
    try { parsed = el.sheet ? el.sheet.cssRules.length : -1; } catch (e) { parsed = -2; }
    return { index, chars: text.length, depth, min, at, parsed, opens: (text.match(/\\{/g) || []).length,
      tail: depth !== 0 || min < 0 ? text.slice(Math.max(0, (at >= 0 ? at : text.length) - 240), (at >= 0 ? at : text.length) + 40) : '' };
  }))()`);
  assert.ok(report.some((r) => r.opens > 300), 'expected at least one large injected stylesheet; got ' + JSON.stringify(report.map((r) => [r.index, r.chars, r.opens])));
  const bad = report.filter((r) => r.chars > 0 && (r.depth !== 0 || r.min < 0));
  assert.deepEqual(bad, [], 'unbalanced injected <style> (the browser silently drops every rule after the unclosed one)');
  // 配平的前提下浏览器不得丢规则：顶层规则数 × 2 ≥ 文本里的 `{` 数只对「无嵌套」成立；这里锁更严的下界——
  // 每张样式表解析出的规则数不少于「配平文本里可解析出的顶层块数」（逐块扫描，允许 @media 等嵌套）。
  // r.parsed 是 CSSOM 顶层规则数；文本顶层块数由页面侧再数一遍
  const tops = await b.evaluate(`(() => [...document.querySelectorAll('style')].map((el) => {
    const text = el.textContent || ''; let depth = 0, top = 0, seen = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 1; continue; }
      if (c === '"' || c === "'") { i++; while (i < text.length && text[i] !== c) { if (text[i] === '\\\\') i++; i++; } continue; }
      if (c === '{') { if (depth === 0) top++; depth++; }
      else if (c === '}') depth--;
    }
    return top;
  }))()`);
  const dropped = report.filter((r, k) => r.chars > 0 && r.parsed >= 0 && r.parsed < tops[k])
    .map((r, k) => ({ index: r.index, parsed: r.parsed, topLevelBlocksInText: tops[k] }));
  assert.deepEqual(dropped, [], 'browser parsed fewer top-level rules than the balanced text contains');
});

test('pill bar clips timeline content below the floating bar (isolated fixture)', { skip: skipReason, timeout: 60000 }, async t => {
  const b = await startBrowser(t);

  // Build a ZCode-4.0-style pane: a scrollable [data-testid="v4-timeline"]
  // with the composer card sticky inside it (as on the real host), content
  // extending past the floating card and bar top.
  async function buildTimeline(withShell = true) {
    await b.evaluate(`(() => {
      const pane = document.querySelector('#pane-a');
      ${withShell ? `pane.setAttribute('data-testid', 'v4-pane-shell-a');` : 'pane.removeAttribute("data-testid");'}
      pane.style.height = '300px';
      const tl = document.createElement('div');
      tl.setAttribute('data-testid', 'v4-timeline');
      tl.style.cssText = 'position:absolute;left:0;right:0;top:0;height:300px;overflow-y:auto';
      tl.innerHTML = '<div style="height:2000px"></div>';
      pane.insertBefore(tl, pane.firstChild);
      const card = document.querySelector('#card-a');
      Object.assign(card.style, { position: 'sticky', left: '8px', right: '8px', bottom: '80px' });
      tl.appendChild(card);   // real 4.0 mounts the composer as sticky inside the timeline
    })()`);
  }
  const measure = `(() => {
    const tl = document.querySelector('[data-testid="v4-timeline"]');
    const bar = document.querySelector('.zusage-root');
    const card = document.querySelector('#card-a');
    const tr = tl.getBoundingClientRect(), br = bar.getBoundingClientRect(), cr = card.getBoundingClientRect();
    return { clip: tl.style.clipPath, barTop: Math.round(br.top), barBottom: Math.round(br.bottom),
      cardBottom: Math.round(cr.bottom), tlBottom: Math.round(tr.bottom), barDisplay: getComputedStyle(bar).display };
  })()`;

  // 接力式夹具：下面 1–6 号子用例共享 1 号自建的 pill+timeline 现场（node:test 的 name
  // pattern 过滤会整块跳过父测试，子用例不可单选复跑）；7 号起各自 reset 自建现场。
  await t.test('pill: timeline gets a clip-path ending at the card bottom', async () => {
    await reset(b, { stored: 'pill', narrow: true });
    await buildTimeline();
    await b.waitFor(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'timeline was not clipped in pill theme');
    const m = await b.evaluate(measure);
    assert.match(m.clip, /^inset\(0px 0px (\d+)px( 0px)?\)$/, JSON.stringify(m));   // Chrome 序列化省略末段 0
    const cut = Number(m.clip.match(/^inset\(0px 0px (\d+)px(?: 0px)?\)$/)[1]);
    assert.ok(Math.abs(cut - Math.round(m.tlBottom - Math.min(m.barTop, m.cardBottom))) <= 2, JSON.stringify(m));
    assert.ok(m.barTop >= m.cardBottom - 1, `bar must stay below the card: ${JSON.stringify(m)}`);
  });

  await t.test('the card stays inside the clipped timeline and survives clipping', async () => {
    const card = await b.evaluate(`(() => {
      const tl = document.querySelector('[data-testid="v4-timeline"]'), card = document.querySelector('#card-a');
      const cr = card.getBoundingClientRect(), tr = tl.getBoundingClientRect();
      return { inTimeline: tl.contains(card), cardBottomInside: cr.bottom <= tr.bottom + 1, cardVisible: cr.height > 40 };
    })()`);
    assert.deepEqual(card, { inTimeline: true, cardBottomInside: true, cardVisible: true }, JSON.stringify(card));
  });

  await t.test('a host-side style rewrite self-heals on the next track frame', async () => {
    await b.evaluate(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath = ''`);
    await b.waitFor(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'clip was not rewritten after the host cleared the style');
  });

  await t.test('switching to default (bar inside card) removes the clip', async () => {
    await choose(b, 'default', 0);
    await b.waitFor(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath === ''`, 'clip survived the theme switch');
    const after = await b.evaluate(`(() => {
      const bar = document.querySelector('.zusage-root'), card = document.querySelector('#card-a');
      return { inCard: card.contains(bar), clip: document.querySelector('[data-testid="v4-timeline"]').style.clipPath };
    })()`);
    assert.equal(after.inCard, true, JSON.stringify(after));
  });

  await t.test('switching to compact (bar hidden) removes the clip too', async () => {
    await choose(b, 'compact', 0);
    await b.waitFor(`getComputedStyle(document.querySelector('.zusage-root')).display === 'none'`, 'bar did not hide in compact');
    assert.equal(await b.evaluate(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath`), '', 'clip must be cleared in compact theme');
  });

  await t.test('hiding the bar (host modal) removes the clip; both return with the bar', async () => {
    await choose(b, 'pill', 0);
    await b.waitFor(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'clip did not return in pill theme');
    await b.evaluate(`(() => {
      const backdrop = document.createElement('div');
      backdrop.id = 'host-modal-backdrop-517';
      backdrop.style.cssText = 'position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.45)';
      document.body.appendChild(backdrop);
      const dialog = document.createElement('div');
      dialog.id = 'host-alertdialog-517';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-label', 'Host confirmation');
      dialog.style.cssText = 'position:fixed;left:20px;top:80px;width:200px;height:120px;z-index:101;background:white';
      document.body.appendChild(dialog);
    })()`);
    await b.waitFor(`getComputedStyle(document.querySelector('.zusage-root')).display === 'none'`, 'bar did not hide under host modal');
    assert.equal(await b.evaluate(`document.querySelector('[data-testid="v4-timeline"]').style.clipPath`), '', 'clip must be cleared while the bar is hidden');
    await b.evaluate(`document.querySelector('#host-alertdialog-517').remove(); document.querySelector('#host-modal-backdrop-517').remove();`);
    await b.waitFor(`getComputedStyle(document.querySelector('.zusage-root')).display !== 'none' && document.querySelector('[data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'bar/clip did not return after modal closed');
  });

  await t.test('document-level fallback (no pane shell) refuses a foreign timeline', async () => {
    await reset(b, { stored: 'pill', narrow: true });
    await b.evaluate(`(() => {
      const foreign = document.createElement('div');
      foreign.setAttribute('data-testid', 'v4-timeline');
      // 视口底部 200px：几何上与裁线重叠，去掉归属校验的变异会直接写 inset（可观察）
      foreign.style.cssText = 'position:fixed;left:0;bottom:0;width:100px;height:200px';
      document.body.insertBefore(foreign, document.body.firstChild);
    })()`);
    await buildTimeline(false);   // no pane shell → document-level fallback
    await delay(250);   // the fallback resolves the DOM-first timeline; ownership check must refuse it
    const m = await b.evaluate(`(() => ({
      foreign: document.body.firstChild.style.clipPath,
      own: document.querySelector('#pane-a [data-testid="v4-timeline"]').style.clipPath
    }))()`);
    assert.equal(m.foreign, '', `foreign timeline must not be clipped: ${JSON.stringify(m)}`);
    assert.equal(m.own, '', 'fallback must fail closed when the DOM-first timeline does not contain the composer');
  });

  await t.test('scope hit trusts the pane shell even when the composer sits outside the timeline', async () => {
    await reset(b, { stored: 'pill', narrow: true });
    await b.evaluate(`(() => {
      const pane = document.querySelector('#pane-a');
      pane.setAttribute('data-testid', 'v4-pane-shell-a');
      pane.style.height = '300px';
      const tl = document.createElement('div');
      tl.setAttribute('data-testid', 'v4-timeline');
      tl.style.cssText = 'position:absolute;left:0;right:0;top:0;height:300px;overflow-y:auto';
      tl.innerHTML = '<div style="height:2000px"></div>';
      pane.insertBefore(tl, pane.firstChild);
      const card = document.querySelector('#card-a');
      Object.assign(card.style, { position: 'absolute', left: '8px', right: '8px', bottom: '80px' });   // 卡留在 timeline 外（pane 内兄弟）
    })()`);
    // scope（pane-shell）命中即信任归属：不要求 composer 是 timeline 后代（真机 4.0 才是 sticky 后代）。
    // 把 10 分片兜底校验误改成「scope 命中也做 contains」的变异会在这里拒绝裁剪 → 本用例红。
    await b.waitFor(`document.querySelector('#pane-a [data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'timeline was not clipped although the pane shell scopes ownership');
  });

  await t.test('a replaced timeline node takes the clip over (isConnected re-resolve)', async () => {
    await b.evaluate(`document.querySelector('#pane-a').setAttribute('data-testid', 'v4-pane-shell-a')`);   // 恢复上一用例摘掉的 shell：scope 命中，不经兜底
    // 先等旧节点被裁：让 clipTarget 活在旧节点上（否则本用例走 null→兜底→直接采纳 fresh 的路径，变异不可观察）
    await b.waitFor(`document.querySelector('#pane-a [data-testid="v4-timeline"]').style.clipPath.indexOf('inset') === 0`, 'old timeline was not clipped before the replace');
    await b.evaluate(`(() => {
      const old = document.querySelector('#pane-a [data-testid="v4-timeline"]');
      const fresh = document.createElement('div');
      fresh.setAttribute('data-testid', 'v4-timeline');
      fresh.style.cssText = 'position:absolute;left:0;right:0;top:0;height:300px;overflow-y:auto';   // 常量，不带旧节点的内联 clip
      fresh.innerHTML = '<div style="height:2000px"></div>';
      fresh.appendChild(document.querySelector('#card-a'));
      old.replaceWith(fresh);
    })()`);
    let freshClip = '';
    for (let i = 0; i < 60; i++) {
      await delay(100);
      freshClip = await b.evaluate(`(() => { const t = document.querySelector('#pane-a [data-testid="v4-timeline"]'); return t && t.style.clipPath || ''; })()`);
      if (freshClip.indexOf('inset') === 0) return;
    }
    assert.fail('fresh timeline did not take over the clip: ' + freshClip);
  });
});

test('v146 compact theme browser behaviour (isolated fixture)', { skip: skipReason, timeout: 90000 }, async t => {
  const b = await startBrowser(t);
  // 精简模式装载（reset() 的可见等待不适用：条本就 display:none）
  await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
  const token = Math.random().toString(36).slice(2);
  await b.call('Page.navigate', { url: b.url + '?case=' + token });
  await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
  await b.evaluate(`(() => {
    document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
    localStorage.clear(); localStorage.setItem('zusage3.theme', 'compact');
    // v147：给工具行补前导区（真实宿主有 data-composer-leading-content + cua 入口，速率 chip 挂 git chip 左侧）
    document.querySelectorAll('[class*="group/toolbar"]').forEach(row => {
      const lead = document.createElement('span');
      lead.setAttribute('data-composer-leading-content', 'true');
      lead.style.display = 'flex';
      lead.style.alignItems = 'center';
      lead.style.gap = '4px';
      lead.style.whiteSpace = 'nowrap';
      const cua = document.createElement('button');
      cua.setAttribute('data-testid', 'v4-composer-cua-entry');
      lead.appendChild(cua);
      row.insertBefore(lead, row.firstChild);
    });
    // v149：补 renderer 桥同款 scope 属性（readPaneScope 依赖；缺了 git chip 永不挂载）
    [['a', '/repo/a'], ['b', '/repo/b']].forEach(([pid, path]) => {
      const pane = document.getElementById('pane-' + pid);
      pane.setAttribute('data-zusage-scope-version', '1');
      pane.setAttribute('data-zusage-pane-id', pid);
      pane.setAttribute('data-zusage-workspace-path', path);
      pane.setAttribute('data-zusage-workspace-identity', '');
      pane.setAttribute('data-zusage-remote-session-id', '');
    });
  })()`);
  await b.evaluate(overlay);
  await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2`, 'bars did not mount');
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
  await b.waitFor(`document.querySelectorAll('.zu-tsb').length === 2`, 'tps chips did not mount');

  await t.test('bar is hidden but alive on body; rate chip lives in the toolbar', async () => {
    const st = await b.evaluate(`(() => {
      const bar = document.querySelector('#zusage-bar');
      const chip = document.querySelector('.zu-tsb');
      const lead = chip && chip.closest('[data-composer-leading-content]');
      const cua = lead && lead.querySelector('[data-testid="v4-composer-cua-entry"]');
      const cs = getComputedStyle(bar);
      return { display: cs.display, visibility: cs.visibility, parent: bar.parentElement === document.body,
        theme: bar.getAttribute('data-zusage-theme'),
        chipText: chip.textContent, chipWeight: getComputedStyle(chip).fontWeight,
        inLead: !!lead, afterCua: !!(cua && cua.nextElementSibling === chip) };
    })()`);
    assert.equal(st.display, 'none', JSON.stringify(st));
    assert.equal(st.visibility, 'visible', 'hidden via display, not visibility');
    assert.equal(st.parent, true, 'bar is detached from the card onto body');
    assert.equal(st.theme, 'compact');
    assert.match(st.chipText, /92/);
    assert.equal(st.chipWeight, '700', 'explicit bold spec (quota-chip parity)');
    assert.equal(st.inLead, true, 'chip is inside the leading content group (git chip home)');
    assert.equal(st.afterCua, true, 'git absent -> chip takes the git anchor slot after the cua button');
  });

  await t.test('tooltip shows summaries + settings entry; button opens the panel', async () => {
    await b.evaluate(`(() => {
      const chip = document.querySelector('.zu-tsb');
      chip.dispatchEvent(new Event('mouseenter'));
    })()`);
    await b.waitFor(`(() => { const t = document.querySelector('.zusage-tps-tip'); return t && t.style.display === 'block' && t.textContent.includes('状态条摘要'); })()`,
      'tps tooltip did not show');
    const content = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip');
      return { hasLegend: t.textContent.includes('颜色对照'), hasSettings: !!t.querySelector('.tps-cfg'),
        hasTurn: t.textContent.includes('本轮'), hasToday: t.textContent.includes('今日合计') }; })()`);
    assert.equal(content.hasLegend, true);
    assert.equal(content.hasTurn, true);
    assert.equal(content.hasToday, true);
    await b.evaluate(`document.querySelector('.zusage-tps-tip .tps-cfg').click()`);
    await b.waitFor(`[...document.querySelectorAll('.zu-settings')].some(p => p.classList.contains('open'))`,
      'settings panel did not open from the tooltip button');
    const theme = await themes(b);
    assert.deepEqual(theme, ['compact', 'compact']);
  });

  await t.test('real git chip coexists with the rate chip: mounts after it and holds position across frames', async () => {
    await b.evaluate(`(() => {
      const st = path => ({ ok: true, ts: Date.now(), branch: 'main', ins: 3, del: 1, staged: 0, unstaged: 2,
        untracked: 0, conflicts: 0, changed: 2, repoPath: path, op: null, upstream: null, ahead: 1, behind: 0,
        detached: false, noCommits: false });
      window.__zusageGitState('/repo/a', st('/repo/a'));
      window.__zusageGitState('/repo/b', st('/repo/b'));
    })()`);
    await b.waitFor(`document.querySelectorAll('.zu-git').length === 2`, 'git chips did not mount beside the rate chips');
    // v149 修正：chips 在工具行（条外），从 .zu-tsb 本体读相邻关系，而非 .zusage-root 内部
    const geo = await b.evaluate(`(() => {
      const read = () => [...document.querySelectorAll('.zu-tsb')].map(t => {
        const g = t.nextElementSibling;
        if (!g || !g.classList.contains('zu-git')) return null;
        const r1 = t.getBoundingClientRect(), r2 = g.getBoundingClientRect();
        const pane = t.closest('.pane');
        return { pane: pane ? pane.id : '?', tr: r1.left, tw: r1.width, gr: r2.left, gw: r2.width,
          doc: !!(t.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING) };
      }).filter(Boolean);
      read(); return new Promise(res => { let n = 0; const step = () => { n++; const snap = read();
        if (n >= 12) res(snap); else requestAnimationFrame(step); }; requestAnimationFrame(step); });
    })()`);
    assert.equal(geo.length, 2, 'both rate chips sit immediately before a git chip across frames');
    for (const [i, m] of geo.entries()) {
      assert.ok(m.tr < m.gr, `pair ${i}: rate is left of git (${JSON.stringify(m)})`);
      console.log('PAIR:', JSON.stringify(m));
    }
  });

  await t.test('v156: an empty shell bar (hot-reload placeholder era) refills in compact and never survives the switch', async () => {
    // 模拟热更占位/清子树后未填过的条面：compact 期 render 短路会让空壳一直存活
    await b.evaluate(`(() => { const m = document.querySelector('#zusage-bar .zu-main'); m.innerHTML = ''; })()`);
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(payload)})`);
    await b.waitFor(`document.querySelector('#zusage-bar .zu-main').childElementCount > 0`,
      'compact render did not refill an empty shell bar');
    await choose(b, 'default', 0);
    await b.waitFor(`(() => { const m = document.querySelector('#zusage-bar .zu-main');
      return m.childElementCount > 0 && getComputedStyle(document.querySelector('#zusage-bar')).display === 'flex'; })()`,
      'empty shell survived the switch to default');
    await choose(b, 'compact', 0);
    await b.waitFor(`getComputedStyle(document.querySelector('#zusage-bar')).display === 'none'`,
      'round-trip back to compact failed');
  });

  await t.test('switching back to default restores the bar and removes the chips', async () => {
    await choose(b, 'default', 0);
    await b.waitFor(`(() => { const bar = document.querySelector('#zusage-bar');
      return getComputedStyle(bar).display === 'flex' && !document.querySelector('.zu-tsb'); })()`,
      'bar did not come back / chip did not leave');
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 2`, 'bar count drifted');
    await choose(b, 'compact', 0);
    await b.waitFor(`(() => { const bar = document.querySelector('#zusage-bar');
      return getComputedStyle(bar).display === 'none' && document.querySelectorAll('.zu-tsb').length === 2; })()`,
      'compact round-trip failed');
  });
});

/* ---------- 速度格走真实数据链（目标 §1.2 / §4.2 / §6.2）：伪造会话 store → turn-stats.js →
   zuBarSpeedView → 展示协调器 → updateLive → 真实布局。生产阈值（防抖 180 / 最短显示 400 / 数值 600 /
   颜色 400 / 计时 1000）下按真实节奏推进：每个状态等它上屏后再量几何。断言（v455 内容自适应）：
   ①图标切换（脑/扳手/闪电）不改变图标盒与格内位置；②图标与文字相邻：标签从文字盒左缘起排、数值紧跟标签
   （完成态无标签时紧跟图标），同一标签下数值左缘不随位数/小数位变化（v448）；
   ③格宽恒在下限/上限之间、数值不越格（格面变化时伸缩合法，邻格允许移动）；④右对齐无水平位移；⑤药丸居中坐标不变；⑥工具错误徽标与速度格互不阻塞。 ---------- */

