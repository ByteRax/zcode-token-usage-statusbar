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
  choose,
  themes,
  compareSurface,
  ZU_SLOT_PX,
  ZU_SPEED_GAP_PX,
  SPEED_SLOT_PROBE_SRC,
  SPEED_SLOT_ROOMY_CNT_SRC,
  ZU_FIT_ADV,
  zuCanonPx,
  tsbGeo,
  tsbFaceProbe,
} = require('./helpers/pill-theme-fixture.cjs');
const { createBarChain, checkSlotReport } = require('./helpers/pill-theme-bar-chain.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : 2));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());

test.describe('speed slot probes (pooled)', { skip: skipReason, concurrency: CONCURRENCY }, () => {

test('speed slot geometry is device-pixel-ratio independent (1.25×, 1.5×, 1.75×, 2×; high-DPI scaling)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  const { H, T, TOOL, push, geo, face, bind, runChain, assertStableSlot } = createBarChain(b);
    for (const dsf of [1.25, 1.5, 1.75, 2]) {
      await reset(b, { dsf });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, `dsf ${dsf}: wide tier did not settle`);
      const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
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
      const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
      const slack = checkSlotReport(report, stack.slice(0, 28));
      t.diagnostic(`${stack.slice(0, 40)}: narrow-tier right margin ${JSON.stringify(slack)}`);
      await b.evaluate(`document.documentElement.style.removeProperty('--font-sans')`);
    }
});

test('narrow bar with room to spare: a counted sub-agent face keeps its xN count and value and drops the unit (v746)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await startBrowser(t);
  await reset(b, { withKernel: true });
  await b.waitFor(`!!document.querySelector('#pane-a .zusage-root .it.zu-speed .zu-live')`, 'speed cell did not mount', 400);
  const report = await b.evaluate(SPEED_SLOT_ROOMY_CNT_SRC);
  assert.equal(Object.keys(report).length, 3, `three interface font sizes: ${Object.keys(report)}`);
  for (const [ui, row] of Object.entries(report)) {
    assert.ok(row.roomy, `${ui}: narrow-with-room state applied`);
    assert.ok(Math.abs(row.cellW - 6.6 * parseFloat(row.fs)) <= 0.5, `${ui}: the narrow slot stays 6.6em (${row.cellW}px @ ${row.fs})`);
    assert.deepEqual(Object.keys(row.faces), ['cntUnit', 'cntNoUnit', 'plainUnit']);
    for (const [key, f] of Object.entries(row.faces)) {
      assert.equal(f.liveShown, true, `${ui} ${key}: the face is visible in the narrow-with-room state`);
      assert.equal(f.value, '435.9', `${ui} ${key}: the value is rendered`);
      assert.ok(f.valBox + 0.25 >= f.valNat, `${ui} ${key}: the value is never clipped (box ${f.valBox}px < natural ${f.valNat}px)`);
      if (key === 'plainUnit') {
        /* 反向对照：隐藏规则只许作用于数量面——完成态（无状态词）面的单位在窄档有余量时必须还在 */
        assert.equal(f.counted, false, `${ui} ${key}: the control face carries no xN count`);
        assert.equal(f.unitShown, true, `${ui} ${key}: a label-less face keeps its unit in the narrow-with-room state`);
        continue;
      }
      assert.equal(f.counted, true, `${ui} ${key}: the face carries an xN count`);
      assert.equal(f.label, 'x2', `${ui} ${key}: the count label carries xN`);
      assert.equal(f.labelShown, true, `${ui} ${key}: the count label is shown`);
      assert.ok(f.labBox + 0.25 >= f.labNat, `${ui} ${key}: the xN count is never clipped (box ${f.labBox}px < natural ${f.labNat}px)`);
      assert.equal(f.unitShown, false, `${ui} ${key}: the unit is dropped on a counted face here (the slot is still 6.6em)`);
    }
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

  /* 鲁棒性自检（探针文本度量桩化的生效证明，windows DirectWrite 回炉 run 47634723060 第三轮终极方案）：
   * 探针读数不再依赖 runner 字体（真实字体的前进距差异不进入任何判据）。锁两件事：
   * ① 桩表锁定（Node 侧纯函数，不进浏览器）：数字/拉丁/标点前进距按表、CJK 恒 1em——桩宽是纯函数，
   *    三平台逐字节同判；
   * ② 桩化生效（隔离浏览器）：探针输出对环境字体完全不敏感——切四种字体栈（sans/serif/mono）再叠
   *    letter-spacing 0.15em，桩化字段（每档 speedW/plainW/overflow/nakedClip/minSlack/minLead/fs/
   *    padL/iconInset）必须与默认运行逐字节一致；真实布局字段（turnL/邻格/bar）有意不桩（它们只做
   *    同环境内的相对比较），不进比对。桩化一旦失效，本用例在字体度量有差异的平台（windows
   *    DirectWrite 雅黑）上即红。 */
  t.test('probe readings are stubbed deterministic: invariant across font stacks and letter-spacing (self-check)', async () => {
    const b = await startBrowser(t);
    const { H, T, push, geo, face, bind } = createBarChain(b);
    /* —— 桩表锁定（Node 侧纯函数，不进浏览器） —— */
    assert.equal(zuCanonPx('思考', 12), 24);                                   // CJK 恒 1em
    assert.equal(zuCanonPx('9999.9', 12), (5 * 556 + 278) * 12 / 1000);       // 数字/点按表
    assert.equal(zuCanonPx('23:59:59', 14), (6 * 556 + 2 * 278) * 14 / 1000); // 冒号按表
    assert.equal(zuCanonPx('1天3时', 12), (2 * 556 + 2 * 1000) * 12 / 1000);  // 混排：数字按表 + CJK 恒 1em
    assert.ok(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].every(k => ZU_FIT_ADV[k] === 556), 'digit advances pinned');

    /* —— 桩化生效（隔离浏览器） —— */
    const pick = report => JSON.stringify(Object.entries(report).map(([k, r]) =>
      [k, r.fs, r.speedW, r.plainW, r.overflow, r.nakedClip, r.minSlack, r.minLead, r.padL, r.iconInset]));
    const stacks = [
      ['', 'default stack'],
      ['"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif', 'Segoe/YaHei stack'],
      ['Verdana, Tahoma, sans-serif', 'Verdana stack'],
      ['"Songti SC", "STSong", serif', 'Songti serif stack'],
      ['Menlo, Consolas, monospace', 'Menlo mono stack'],
    ];
    await reset(b);
    await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
    await b.waitFor(`!document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'wide tier did not settle');
    const gold = pick(await b.evaluate(SPEED_SLOT_PROBE_SRC));
    const SIM = 'zu-fit-stub-check';
    const inject = on => b.evaluate(`(() => {
      let s = document.getElementById('${SIM}');
      if (!${JSON.stringify(on)}) { if (s) s.remove(); return true; }
      if (!s) { s = document.createElement('style'); s.id = '${SIM}'; document.head.appendChild(s); }
      s.textContent = '.zusage-root .it.zu-speed>.zu-live>*{letter-spacing:0.15em !important}';
      return true;
    })()`);
    const setStack = stack => b.evaluate(stack ? `document.documentElement.style.setProperty('--font-sans', ${JSON.stringify(stack)})` : `document.documentElement.style.removeProperty('--font-sans')`);
    try {
      await inject(true);
      for (const [stack, tag] of stacks) {
        await setStack(stack);
        const report = await b.evaluate(SPEED_SLOT_PROBE_SRC);
        assert.equal(pick(report), gold, `${tag} + letter-spacing: stubbed probe readings are byte-identical to the default run`);
      }
      /* liveGeo 快照同语义（数据链断言的读数来源）：桩化字段子集（label/val/unit 盒与 icon/cell/live/padL）
       * 逐字节一致。节奏对齐 runChain：否则 face('') 会抢先匹配快照回退帧（payload last.tps=92） */
      await reset(b, { withKernel: true });
      await b.evaluate(`document.querySelector('#pane-a').style.width = '1100px'`);
      await bind();
      await face('思考');
      await delay(450);
      await push(2, [H('running'), T('abcdef')]);
      await face('');
      await delay(300);
      await push(9, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
      await b.waitFor(`(() => { const c = window.__liveProbe.cell(); const v = c && c.querySelector('.zu-sp-val'); return !!v && v.textContent === '250.0'; })()`, 'stub check: completed face did not reach 250.0', 120);
      const snapPick = s => JSON.stringify([s.labelRect, s.val, s.unitRect, s.cell, s.live, s.icon, s.padL, s.tier, s.label, s.value, s.unit]);
      await setStack('');
      await inject(false);
      const snapBase = await geo();
      await inject(true);
      await setStack(stacks[1][0]);
      const snapWide = await geo();
      assert.equal(snapPick(snapWide), snapPick(snapBase), 'stubbed liveGeo snapshot is font-invariant (Segoe/YaHei stack + letter-spacing vs default)');
    } finally {
      await inject(false);
      await setStack('');
    }
  });
});

});
