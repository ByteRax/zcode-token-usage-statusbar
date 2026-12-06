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
const { createBarChain, checkSlotReport } = require('./helpers/pill-theme-bar-chain.cjs');

test('speed slot geometry is device-pixel-ratio independent (1.25×, 1.5×, 1.75×, 2×; high-DPI scaling)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);
    for (const dsf of [1.25, 1.5, 1.75, 2]) {
      await reset(b, { dsf });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, `dsf ${dsf}: wide tier did not settle`);
      const report = await b.evaluate(`(${speedSlotProbe.toString()})()`);
      const slack = checkSlotReport(report, `dsf ${dsf}`);
      for (const [tier, v] of Object.entries(slack)) assert.ok(v >= -0.05, `dsf ${dsf} ${tier}: slack ${v}px`);
      t.diagnostic(`dsf ${dsf}: narrow-tier right margin ${JSON.stringify(slack)}`);
    }
    await reset(b);   // 还原 1×
});

test('speed slot stays inside its tier box under alternative font stacks (font-metric robustness)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);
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
      const report = await b.evaluate(`(${speedSlotProbe.toString()})()`);
      const slack = checkSlotReport(report, stack.slice(0, 28));
      t.diagnostic(`${stack.slice(0, 40)}: narrow-tier right margin ${JSON.stringify(slack)}`);
      await b.evaluate(`document.documentElement.style.removeProperty('--font-sans')`);
    }
});

  /* 持续观察的页面侧采样器（tests/speed-slot-live-watch.js，供 tests/speed-slot-live-probe.py --watch 用）：同一条数据链在
   * 观察期内走一遍，样本必须落在同一个布局签名里、各态都采到；v459 起全部格面固定宽——同一布局（签名前 7 段）下宽度
   * 只能有一个值。负对照：把速度格改回随内容定宽，采样器必须看到同一布局下出现多个宽度（否则它看不出抖动）。
   * 判定（summarize）在 Python 侧，由 tests/test_speed_slot_live_probe.py 用构造样本锁定。 */
test('speed slot watch-mode sampler: one width across faces through live transitions, and it sees a resizing slot', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);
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
