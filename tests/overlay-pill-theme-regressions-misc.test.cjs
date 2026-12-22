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
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : 2));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());

test.describe('pill theme regressions misc (pooled)', { skip: skipReason, concurrency: CONCURRENCY }, () => {

test('bottom-docked gaps do not depend on the host padding or bottom inset', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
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

test('dynamic host padding and viewport changes keep both 8px gaps', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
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

test('an attachment error remains visible above the pill', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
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
    await b.waitFor(`(() => { const t = document.querySelector('.zusage-tps-tip'); return !!(t && t.style.display === 'block' && t.querySelector('.zu-perf-hud')); })()`,
      'tps tooltip did not show');   // V4.4 §23：chip 浮层内容是性能 HUD
    const content = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip');
      return { isHud: !!t.querySelector('.zu-perf-hud'), hasTitle: t.textContent.includes('生成性能'),
        hasTurn: t.textContent.includes('本轮'), hasTabs: !!t.querySelector('[data-zu-hud-act="range-recent"]') }; })()`);
    assert.equal(content.isHud, true, 'chip tooltip is the performance HUD (V4.4 §23)');
    assert.equal(content.hasTitle, true);
    assert.equal(content.hasTabs, true, '时间尺度 Tab 在场');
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

});

/* ---------- 速度格走真实数据链（目标 §1.2 / §4.2 / §6.2）：伪造会话 store → turn-stats.js →
   zuBarSpeedView → 展示协调器 → updateLive → 真实布局。生产阈值（防抖 180 / 最短显示 400 / 数值 600 /
   颜色 400 / 计时 1000）下按真实节奏推进：每个状态等它上屏后再量几何。断言（v455 内容自适应）：
   ①图标切换（脑/扳手/闪电）不改变图标盒与格内位置；②图标与文字相邻：标签从文字盒左缘起排、数值紧跟标签
   （完成态无标签时紧跟图标），同一标签下数值左缘不随位数/小数位变化（v448）；
   ③格宽恒在下限/上限之间、数值不越格（格面变化时伸缩合法，邻格允许移动）；④右对齐无水平位移；⑤药丸居中坐标不变；⑥工具错误徽标与速度格互不阻塞。 ---------- */

