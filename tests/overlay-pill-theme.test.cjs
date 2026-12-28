const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  skipReason,
  overlay,
  turnStats,
  delay,
  getJson,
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
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : 2));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());

/* 90s 在 Apple Silicon / Windows 上是足量（后者实测 38s），但 macos-13 Intel runner 上 17 个子用例的
 * 固定 delay 与 CDP 往返累计 ~92s（CI run 47636354761 实证：顶满 90s 被掐断最后一个子用例
 * "an attachment error remains visible above the pill"），放宽到 4 分钟给 2.6 倍余量；
 * 真挂死仍然会红，只是等得久一点。 */
test.describe('dual theme browser behaviour (isolated fixture)', { skip: skipReason, concurrency: CONCURRENCY }, () => {

  test('通用设置：阈值和独立压缩模型分卡，关阈值不隐藏模型，窄窗不裁控件', async t => {
    const b = await startBrowser(t);
    for (const [width, stored, lang, size] of [[1200, 'default', 'zh', 14], [390, 'pill', 'en', 20], [360, 'default', 'zh', 17]]) {
      await reset(b, { width, stored, narrow: width < 500, ls: { 'zusage3.sec': 'general', 'zusage3.lang': lang } });
      await b.evaluate(`window.__zusagePluginUpdate({enginePatch: {enabled:false, state:'off', summaryModelSupported:true,
        summaryModel:{providerId:'demo', modelId:'long-model-'.repeat(12)}}})`);
      await withSettings(b, 0, async () => {
        if (width === 360) await b.evaluate(`document.querySelector('.zu-theme-choice[value="compact"]').click()`);
        const result = await b.evaluate(`(() => {
          const panel = document.querySelector('.zu-settings.open');
          panel.style.setProperty('--ui-font-size', '${size}px');
          panel.classList.toggle('zu-light', ${width !== 390});
          const q = s => panel.querySelector(s), model = q('.zu-cm-model'), fetch = q('.zu-cm-fetch');
          const ac = q('.zu-ac-enable').closest('.zu-settings-card'), cm = model.closest('.zu-settings-card');
          const fits = el => el.offsetWidth > 0 && el.scrollWidth <= el.clientWidth + 1;
          const bounds = cm.getBoundingClientRect(), btn = fetch.getBoundingClientRect();
          const heading = fetch.parentElement.querySelector('strong')?.getBoundingClientRect();
          const inside = el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= bounds.left && r.right <= bounds.right &&
              r.top >= bounds.top && r.bottom <= bounds.bottom && getComputedStyle(el).visibility === 'visible';
          };
          return {
            siblings: ac !== cm && ac.nextElementSibling === cm && cm.parentElement.dataset.sec === 'general',
            status: ac.contains(q('.zu-ac-status')) && !q('.zu-ac-value').offsetWidth,
            controls: cm.contains(fetch) && cm.contains(q('.zu-cm-level')) && !fetch.disabled && !model.disabled,
            fits: fits(ac) && fits(cm) && fits(fetch) && [fetch, model, q('.zu-cm-level')].every(inside),
            heading: !!heading && (innerWidth < 500 || (heading.right <= btn.left && heading.bottom > btn.top && heading.top < btn.bottom)),
            fullName: model.title.includes('long-model-'.repeat(12))
          };
        })()`);
        assert.deepEqual(result, { siblings: true, status: true, controls: true, fits: true, heading: true, fullName: true }, `${width}px ${lang}`);
        await b.evaluate(`window.__zusagePluginUpdate({enginePatch: {enabled:true, state:'applied', summaryModelSupported:false}})`);
        await b.waitFor(`document.querySelector('.zu-ac-value').offsetWidth && !document.querySelector('.zu-cm-wrap').offsetWidth`, 'threshold only');
        assert.equal(await b.evaluate(`(() => {
          const pair = document.querySelector('.zu-ac-pair'), card = pair.closest('.zu-settings-card');
          return pair.scrollWidth <= pair.clientWidth + 1 && card.scrollWidth <= card.clientWidth + 1;
        })()`), true, `threshold layout ${width}px`);
      });
    }
  });

  test('theme change resets the main scroll offset (scrolled pill → default)', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('secondary counts use a compact step before hiding and restore', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('default bar adapts counts, folds through the speed cell, and restores independently', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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
  test('speed cell keeps one fixed width across all state faces (v459); neighbours stay put and no value crosses the cell edge', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'wide bar did not restore');
    const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
    assert.ok(!report.error, report.error);
    assert.equal(Object.keys(report).length, 21, '3 interface font sizes × 7 tiers');
    /* v459：全部格面固定宽（v746：默认条非窄档 7.6em，窄档与药丸 6.6em；随格字号缩放），极窄档恒 2.75em；同一档位只有一个宽度，邻格 left 不随格面动。
     * 硬判据：同宽、出界、数值越界、内容贴左 */
    for (const [tier, r] of Object.entries(report)) {
      const all = [...r.speedW, ...r.plainW];
      const fs = parseFloat(r.fs), iconOnly = tier.split(' ').pop() === '极窄';
      assert.ok(all.length > 0, `${tier}: no widths measured`);
      for (const w of all) {
        if (iconOnly) assert.ok(Math.abs(w - 2.75 * fs) <= 1.5, `${tier}: icon-only slot ${w}px ≈ 2.75em×${fs}`);
        else assert.ok(Math.abs(w - ZU_SLOT_PX(fs, tier)) <= 0.5, `${tier}: width ${w}px is not the fixed slot (${ZU_SLOT_PX(fs, tier)}px @ ${r.fs})`);
      }
      assert.equal(new Set(all).size, 1, `${tier}: one width for every face class (${[...new Set(all)]})`);
      assert.ok(r.turnL.length > 0, `${tier}: neighbour cells present`);
      assert.deepEqual([...new Set(r.turnL)], [...new Set(r.plainTurnL)], `${tier}: neighbour cell does not move between labelled and labelless faces`);
      /* v459 固定宽下 >1h 长计时（thinkDay 23:59:59 / thinkHour 1:05:00 / enThink）数值尾可能被裁（14px 系统字体 ≤2px；11px 界面字号 + 宽字体最多约 11px），其余面数值必须完整。
       * 探针的文本度量已桩化（见 pill-theme-fixture 头注「探针子树的文本度量桩化」）：overflow/nakedClip 是
       * 桩化度量下的确定性读数，与跑测试机器的字体无关——守卫咬的是产品 CSS 回归（削格宽/加内边距/破 flex） */
      assert.deepEqual(r.overflow.filter(k => !['thinkDay', 'thinkHour', 'enThink'].includes(k)), [], `${tier}: value crosses the cell edge`);
      assert.equal(r.minLead, 0, `${tier}: content starts at the cell's left edge (icon next to text)`);
      /* v746：数量面的 xN 计数在任何档位都不得被省略 */
      assert.deepEqual(r.cntClip, [], `${tier}: xN count on a counted face is never clipped (${r.cntClip})`);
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

  test('default and invalid values fall back; pill restores on boot', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
    for (const [stored, expected] of [[undefined, 'default'], ['', 'default'], ['invalid', 'default'], ['PILL', 'default'], ['default', 'default'], ['pill', 'pill']]) {
      await reset(b, { stored });
      assert.deepEqual(await themes(b), [expected, expected], `stored theme ${String(stored)}`);
      /* 面板关闭态不在文档：逐片经公开路径打开后读选中项 */
      const checked = `[...document.querySelectorAll('.zu-settings .zu-theme-choice')].filter(x => x.checked).map(x => x.value)`;
      assert.deepEqual([await readSettings(b, 0, checked), await readSettings(b, 1, checked)], [[expected], [expected]]);
    }
  });

  test('theme writes are independent, synchronized across panes, and reversible', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('storage exceptions do not prevent rendering or switching', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('all six cells off auto-switches to compact and restores the source theme (v226)', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('horizontal alignment: three choices, default-theme-only, right packs via first-child auto margin (v226)', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('pill follows each card, fits the viewport, and leaves settings clickable', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('default fallback retains its 2px viewport-bottom gap', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('bottom-docked cards leave 8px above and below the pill', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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


  test('extra host padding does not overlap a bottom-docked pill', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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


  test('preserves host margin changes made while pill mode is active', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
    await reset(b, { stored: 'pill' });
    await b.evaluate(`document.querySelector('#card-a').style.marginBottom = '11px'`);
    await delay(700);
    await choose(b, 'default');
    const margin = await b.evaluate(`document.querySelector('#card-a').style.marginBottom`);
    assert.equal(margin, '11px', 'switching themes must restore the host-updated inline margin');
  });


  test('replacing an attachment error with a new node retains its position above the pill', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('switching back to default resets the compact bar scroll position', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('the left pane settings panel centers in the application viewport independent of its card width', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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
      const expectedW = Math.min(1104, Math.max(0, innerWidth - (innerWidth >= 720 ? 48 : 24)));   // 面板宽上限 920→1104（12-05 用户要求放大，specs/settings-center-v2.md §2.1）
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

  test('moving a surface out of an animating ancestor stops the sampling timer', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('pill inherits its own surface in light, dark, focus and highspeed phase changes', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
    await reset(b, { stored: 'pill' });
    const check = async (i, selector) => {
      /* 主题翻转换的是 html（documentElement）上的类，不在观察器祖先链（到 body 为止）里，bar 面只能靠
         transitionrun → rAF 同步 + 80ms 采样跟随。慢 runner 上固定 delay(100) 内同步可能没落地（CI
         run 47642421475 macos-x64：final flip 后 bar 仍持暗色快照）。先等 bar 与表面五键一致再断言：
         等的是产品「继承」真实落地，断言本身不弱化（deepEqual 原样，等不到照红）。 */
      await b.waitFor(`(() => {
        const bar = document.querySelectorAll('.zusage-root')[${i}];
        const surface = document.querySelector(${JSON.stringify(selector)});
        if (!bar || !surface) return false;
        const keys = ['backgroundColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRadius'];
        const read = el => { const s = getComputedStyle(el); return JSON.stringify(keys.map(k => s[k])); };
        return read(bar) === read(surface);
      })()`, 'pill surface did not follow the theme flip in time');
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

  test('focus changing an inner wrapper background does not change the owning card', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('an existing composer follows in-place highspeed activation and removal', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('in-place highspeed marker is discovered without a 600ms reconciliation', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('a newly inserted ancestor is observed before its highspeed marker changes', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('highspeed exit restores a card whose outer surface has no chat-composer class', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('pill tooltips explicitly show zero cache hit rate when input is positive', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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
    assert.match(String(tips.turn), /缓存命中率\s*0%/, 'positive turn input and zero cached tokens must show 0% in Tile #1 (v711 §10.2)');
    assert.match(String(tips.session), /输入/);
    assert.match(String(tips.session), /缓存命中率\s*0%/, 'positive session input and zero cached tokens must show 0% in Tile #1 (v711 §10.2)');
  });

  test('focused turn tooltip refreshes hidden values without replacing its unchanged item', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('focused item keeps focus and its updated tooltip relationship across a content change', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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
      return { kept: !!item && item === window.__oldFocusedItem && window.__oldFocusedItem.isConnected,
        focused: document.activeElement === item, id, tip: tip && tip.textContent,
        visible: !!tip && getComputedStyle(tip).display !== 'none' };
    })()`);
    /* v757（specs/perf-lag-reduction.md 规则 35）：条面内容变化走树同步，聚焦的格还是原来那个节点——此前每次内容变化都
     * innerHTML 整条重建，聚焦节点被换掉、再由 render 把焦点搬到同位的新节点上。节点不换，焦点与 aria-describedby
     * 都留在原地；tooltip 内容照旧随数据刷新。节点确实被摘除时（下一例）才走搬焦点那条路。 */
    assert.equal(after.kept, true, 'content change must keep the focused item node (tree sync, not a rebuild)');
    assert.equal(after.focused, true, 'focus stays on the item');
    assert.ok(after.id && after.visible, JSON.stringify(after));
    assert.match(after.tip, /20万/, 'tooltip must reflect the updated input');
    assert.match(after.tip, /缓存命中率\s*25%/, 'tooltip must reflect updated cache ratio in Tile #1 (v711 §10.2)');
  });

  test('focused item removed by a data change hands focus to the item now at that position', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
    await reset(b, { stored: 'pill' });
    // 夹具里有两个窗格、两条条：只看第一条（聚焦的那条）
    const before = await b.evaluate(`(() => {
      const items = [...document.querySelector('.zusage-root .zu-main').querySelectorAll(':scope > .it')];
      const item = items.find(el => el.classList.contains('zu-speed'));
      if (!item) throw new Error('speed item missing');
      item.focus();
      window.__goneItem = item;
      return { index: items.indexOf(item), count: items.length, focused: document.activeElement === item };
    })()`);
    assert.equal(before.focused, true, JSON.stringify(before));
    assert.ok(before.count >= 2, JSON.stringify(before));
    const updated = JSON.parse(JSON.stringify(payload));
    for (const row of updated.recent) { row.last.tps = 0; delete row.avg_tps; }   // 没有任何可用速度 → 速度格整格不渲染
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(updated)})`);
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const after = await b.evaluate(`(() => {
      const items = [...document.querySelector('.zusage-root .zu-main').querySelectorAll(':scope > .it')];
      const active = document.activeElement;
      return { gone: !window.__goneItem.isConnected, speedGone: !items.some(el => el.classList.contains('zu-speed')),
        count: items.length, focusIndex: items.indexOf(active), active: active && (active.className || active.tagName) };
    })()`);
    assert.ok(after.gone && after.speedGone, 'the focused item must actually be removed: ' + JSON.stringify(after));
    assert.equal(after.count, before.count - 1, JSON.stringify(after));
    /* 聚焦的格被摘除时节点留不住：render 把焦点搬到同一位置的格（同位数不够就没有可搬的，焦点回落 body）。 */
    if (before.index < after.count) {
      assert.equal(after.focusIndex, before.index, 'focus should move to the item now at the same position: ' + JSON.stringify(after));
      assert.notEqual(after.focusIndex, -1);
    } else {
      assert.equal(after.focusIndex, -1, 'no item at that position: nothing to restore to: ' + JSON.stringify(after));
      assert.equal(after.active, 'BODY', JSON.stringify(after));
    }
  });

  test('compact display keeps values, detail tooltip, units and quota across round trip', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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

  test('reinjection removes the previous generation and leaves no duplicate handlers', { timeout: 60000 }, async t => {
    const b = await startBrowser(t);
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
