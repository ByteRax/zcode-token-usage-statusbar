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

test('speed slot in the compact toolbar chip through the live data chain (isolated fixture)', { skip: skipReason, timeout: 180000 }, async t => {
  const b = await startBrowser(t);
  const hostToolbar = '<div class="group/toolbar htb"><div class="hla" data-composer-leading-actions><div class="hlc" data-composer-leading-content>' +
    '<button class="hplan" data-composer-collapse-priority="2">Plan</button><button class="hcua" data-testid="v4-composer-cua-entry">CUA</button></div></div>' +
    '<div class="hta" data-composer-trailing-actions><span><button data-testid="chat-context-usage-trigger" aria-label="上下文总量 200,000"><svg width="16" height="16"><circle></circle><circle></circle></svg></button></span></div></div>';
  const hostCss = '.htb{display:flex;align-items:center;gap:12px}.hla{display:flex;flex:1 1 0%;min-width:0;align-items:center}' +
    '.hlc{display:flex;flex:0 0 auto;align-items:center;gap:4px}.hplan{width:110px;height:24px}.hplan.wide{width:150px}.hplan[data-composer-compact]{width:36px}' +
    '.hcua{width:90px;height:24px}.hta{margin-left:auto;display:flex;flex:0 0 auto;align-items:center;justify-content:flex-end;gap:6px}';
  const gitState = { ok: true, ts: 0, branch: 'main', ins: 3, del: 1, staged: 0, unstaged: 2, untracked: 0, conflicts: 0, changed: 2,
    repoPath: '/repo/a', op: null, upstream: null, ahead: 1, behind: 0, detached: false, noCommits: false };
  const noQuota = Object.assign({}, payload, { quota: null });
  const H = (state, extra) => `P.header(${JSON.stringify(state)}, ${JSON.stringify(extra || {})})`;
  const T = text => `P.text(${JSON.stringify(text)})`;
  const TOOL = (status, extraSrc) => `P.tool(${JSON.stringify(status)}, ${extraSrc})`;
  const push = (seq, rows) => b.evaluate(`(() => { const P = window.__liveProbe; P.store.set(P.snap(${seq}, [${rows.join(', ')}])); return true; })()`);
  const geo = async () => {
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    return b.evaluate(`(${tsbGeo.toString()})()`);
  };
  const face = label => b.waitFor(`(() => {
    const c = document.querySelector('#pane-a .zu-tsb'); const l = c && c.querySelector('.zu-sp-label'), v = c && c.querySelector('.zu-sp-val'), live = c && c.querySelector('.zu-live');
    return !!l && !!v && l.textContent === ${JSON.stringify(label)}${label ? '' : " && !/≈/.test(v.textContent) && !/zu-shimmer/.test(live.className)"};
  })()`, `speed face "${label}" did not appear`, 600);
  /* 装载：精简主题 + 宿主同构工具行 + 实时数据链（桥接口 → turn-stats.js → overlay.js），分栏先开到 900px。等全部
   * chip 挂齐、宿主与 Git chip 的档位稳定后，targetRoom 给定时按实测空位换算分栏宽度（空位 = 前导区 − 同区其它内容，
   * 随分栏宽度线性变化）。最后把速率 chip 摘掉让它在最终布局里重新挂载——挂载当拍的档位判定才是被测对象。 */
  const settle = async (ms = 450) => {
    await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await delay(ms);
  };
  const setup = async targetRoom => {
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear(); localStorage.setItem('zusage3.theme', 'compact');
      const pane = document.getElementById('pane-a'); document.getElementById('pane-b').remove();
      pane.style.width = '900px';
      pane.querySelector('[class*="group/toolbar"]').outerHTML = ${JSON.stringify(hostToolbar)};
      const attrs = { 'data-zusage-scope-version': '1', 'data-zusage-pane-id': 'a', 'data-zusage-workspace-path': '/repo/a', 'data-zusage-workspace-identity': '', 'data-zusage-remote-session-id': '' };
      for (const [k, v] of Object.entries(attrs)) pane.setAttribute(k, v);
      const style = document.createElement('style'); style.textContent = ${JSON.stringify(hostCss)}; document.head.appendChild(style);
      window.__hostEverCompact = false;
      const root = pane.querySelector('.htb');
      const fit = () => {   // 宿主第一级压缩：从完整布局量（Plan 的完整宽度默认 110，用例可用 data-full 改）、状态粘滞
        const lead = root.querySelector('[data-composer-leading-actions]'), content = root.querySelector('[data-composer-leading-content]'), plan = root.querySelector('.hplan');
        if (content.getBoundingClientRect().width - plan.getBoundingClientRect().width + (Number(plan.dataset.full) || 110) > lead.getBoundingClientRect().width + 0.01) {
          plan.dataset.composerCompact = 'true'; window.__hostEverCompact = true;
        } else delete plan.dataset.composerCompact;
      };
      const ro = new ResizeObserver(fit);
      ro.observe(root);
      root.querySelectorAll('[data-composer-leading-actions],[data-composer-leading-content],[data-composer-trailing-actions]').forEach(e => ro.observe(e));
      new MutationObserver(fit).observe(root.querySelector('[data-composer-leading-content]'), { childList: true, subtree: true, characterData: true });
      fit();
    })()`);
    await b.evaluate(`(${liveProbeBoot.toString()})()`);
    await b.evaluate(turnStats);
    await b.evaluate(overlay);
    await b.waitFor(`document.querySelectorAll('.zusage-root').length === 1`, 'bar did not mount');
    await b.evaluate(`window.__zusageUpdate(${JSON.stringify(noQuota)})`);   // 不带额度数据：额度 chip 不挂载，尾随区定宽
    await b.waitFor(`document.querySelectorAll('.zu-tsb').length === 1`, 'rate chip did not mount');
    await b.evaluate(`window.__zusageGitState('/repo/a', Object.assign(${JSON.stringify(gitState)}, { ts: Date.now() }))`);   // ts 过期则不挂载
    await b.waitFor(`!!document.querySelector('#pane-a .zu-git')`, 'git chip did not mount beside the rate chip');
    await settle();
    let paneWidth = 900;
    if (targetRoom !== undefined) {
      const r0 = (await geo()).room;
      paneWidth = Math.round(900 - (r0 - targetRoom));
      await b.evaluate(`document.getElementById('pane-a').style.width = '${paneWidth}px'`);
      /* 收窄的过渡期：宿主先压缩、chip 每 250ms 让一档、最后宿主再展开，整个过渡在半秒内。等三方稳定
       * （连续 6 次读数相同，约 1.8 秒）再重挂 chip。 */
      let last = '', same = 0;
      for (let i = 0; i < 50 && same < 6; i++) {
        await delay(300);
        const s = await geo(), key = `${s.tier}|${s.hostCompact}|${Math.round(s.room)}`;
        same = key === last ? same + 1 : 0; last = key;
      }
      assert.equal(same, 6, `layout did not settle at target room ${targetRoom} (${last})`);
    }
    await b.evaluate(`(() => { window.__hostEverCompact = false; document.querySelector('#pane-a .zu-tsb').remove(); return true; })()`);
    await b.waitFor(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return !!c && c.nextElementSibling && c.nextElementSibling.classList.contains('zu-git'); })()`, 'rate chip did not remount immediately left of the git chip');
    await b.evaluate(`(() => { window.__tsbRef = document.querySelector('#pane-a .zu-tsb'); return true; })()`);
    return paneWidth;
  };
  const bind = () => b.evaluate(`(() => { const P = window.__liveProbe; P.store = P.mkStore(P.snap(1, [P.header('running'), P.text('abc')]));
    P.sessions.push({ key: '__base__ /repo/a', topic: 'conversation/sid_a', store: P.store }); return true; })()`);
  /* 思考 → 生成（数值换三次）→ 正在读取（无计时）→ 读取 → 生成 → 完成，返回各态上屏后的几何 */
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
      await delay(130);
      g.estimateTicks.push(await geo());
    }
    await delay(500);
    await push(6, [H('running'), T('abcdefghijklmnopq'), TOOL('inputStreaming', '{}')]);   // v475：工具入参还在输出、没有 startedAt——只有状态词的面
    await face('正在读取');
    g.untimed = await geo();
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
  function assertStableSlot(g, label, tier) {
    const all = [g.think, g.estimate, ...g.estimateTicks, g.untimed, g.tool, g.estimate2, g.final];
    assert.ok(all.every(Boolean), `${label}: rate chip present in every state`);
    assert.deepEqual([g.think.label, g.estimate.label, g.untimed.label, g.tool.label, g.final.label], ['思考', '', '正在读取', '读取', ''], `${label}: labels (estimate has no label since v454)`);
    assert.doesNotMatch(g.estimate.value, /≈/, `${label}: estimate value has no ≈ prefix (v452)`);
    assert.doesNotMatch(g.final.value, /≈/, `${label}: final shows the real speed without ≈`);
    for (const snap of all) {
      assert.equal(snap.tier, tier, `${label}: tier ${tier} throughout (${snap.label}|${snap.value})`);
      assert.ok(snap.sameNode, `${label}: chip node survives every state (tooltip anchor not recreated)`);
      assert.equal(snap.icon, false, `${label}: the compact chip carries no icon — state is conveyed by the label text and aria-label`);
      assert.equal(snap.focusable, 0, `${label}: chip is keyboard reachable (tooltip on focus)`);
      assert.match(snap.aria || '', /^生成速度 .+/, `${label}: full aria-label`);
      assert.ok(snap.slack >= -0.05, `${label}: value stays inside the chip (${snap.label}|${snap.value} slack ${snap.slack})`);
      assert.equal(snap.labelClipped, false, `${label}: short label not clipped (${snap.label})`);
      assert.equal(snap.unitShown, tier === 'wide' && !!snap.unit, `${label}: unit shown only in the wide tier, and only for faces that have one`);
      /* v475：状态词只在「紧张档且有数值」时隐藏——没有数值的面去掉状态词后 chip 只剩内边距（完成态无状态词，标签不占位） */
      assert.equal(snap.labelShown, !!snap.label && (tier !== 'tight' || !snap.value), `${label}: label hidden only in the tight tier and only when the face has a value (${snap.label}|${snap.value})`);
    }
    /* v475（用户实报截图「空间不够时速度 chip 被隐藏」）：无计时面只有状态词、没有数值，紧张档也必须留着状态词——chip 没有图标承载状态 */
    assert.deepEqual([g.untimed.label, g.untimed.value], ['正在读取', ''], `${label}: untimed tool face carries the status word only`);
    assert.equal(g.untimed.labelShown, true, `${label}: untimed face keeps its status word in the ${tier} tier (v475: never a blank chip)`);
    assert.ok(g.untimed.chip[2] > 24, `${label}: untimed face is not a bare-padding shell (${g.untimed.chip[2]}px)`);
    /* v469（用户截图裁定「现在的太宽了」）：三档是上限不是固定宽——chip 按内容定宽、不超过当前档位，
     * 状态切换时宽度随内容变（此前锁的「一个档位一种宽度」废除）。左邻宿主按钮不动；右邻 Git chip 跟随
     * chip 右缘（间距不变）。 */
    const CAP = { wide: 161.2, mid: 126.1, tight: 85.8 }, r2 = x => Math.round(x * 100) / 100;
    const gap0 = r2(g.think.git[0] - g.think.chip[0] - g.think.chip[2]);
    assert.ok(new Set(all.map(s => s.chip[2])).size > 1, `${label}: chip width follows the content (v469) — ${all.map(s => s.chip[2])}`);
    for (const snap of all) {
      /* 兜底断言：本数据链的面都不顶到上限（中等/紧张档删掉上限后这里不会红，靠 overlay-speed-slot 字面锁
       * 与下面的 live width probe 宽裕档用例守上限本身） */
      assert.ok(snap.chip[2] <= CAP[tier] + 0.05, `${label}: chip no wider than the ${tier} cap (${snap.chip[2]}; ${snap.label}|${snap.value})`);
      assert.ok(snap.slack <= 1.5, `${label}: no room reserved past the content (v469; slack ${snap.slack}; ${snap.label}|${snap.value})`);
      assert.deepEqual([snap.chip[0], snap.chip[1], snap.chip[3]], [g.think.chip[0], g.think.chip[1], g.think.chip[3]], `${label}: chip left edge and height unchanged across ${snap.label}|${snap.value}`);
      assert.equal(r2(snap.git[0] - snap.chip[0] - snap.chip[2]), gap0, `${label}: git chip follows the rate chip's right edge (${snap.label}|${snap.value})`);
      assert.equal(snap.git[2], g.think.git[2], `${label}: git chip width unchanged across ${snap.label}|${snap.value}`);
    }
    for (const key of ['cua', 'plan']) {
      for (const snap of all) assert.deepEqual(snap[key], g.think[key], `${label}: ${key} box unchanged across ${snap.label}|${snap.value}`);
    }
    /* 与条面同规则（v448）：标签可见时标签从 chip 内容区左缘起排、数值紧跟标签；标签隐藏（紧张档）或为空（完成态）时数值从
     * 内容区左缘起排。同一标签下数值左缘不随位数变化。 */
    const gapOf = snap => snap.labelLeft === null ? null : Math.round((snap.valLeft - snap.labelRight) * 100) / 100;
    for (const snap of all) {
      if (snap.labelLeft !== null) {
        assert.equal(snap.labelLeft, snap.contentLeft, `${label}: label starts at the chip's left edge (${snap.label})`);
        assert.ok(gapOf(snap) > 0 && gapOf(snap) <= 8, `${label}: value follows the label (${snap.label}, gap ${gapOf(snap)})`);
      } else assert.equal(snap.valLeft, snap.contentLeft, `${label}: value starts at the chip's left edge (${snap.label}|${snap.value})`);
    }
    for (const snap of [...g.estimateTicks, g.estimate2]) assert.equal(snap.valLeft, g.estimate.valLeft, `${label}: value left edge fixed for the same label (${snap.value})`);
    for (const snap of all) assert.equal(snap.hostCompact, g.think.hostCompact, `${label}: host compaction state unchanged across the chain`);
  }

  /* 宽裕 161.2 / 中等 126.1 / 紧张 85.8px（chip 字号 13px，v469 起是各档上限）：空位决定档位；挂载当拍就选对档，
   * chip 先让位，宿主按钮不被压缩 */
  for (const [name, room, tier] of [['wide tier', 275, 'wide'], ['mid tier', 140, 'mid'], ['tight tier', 100, 'tight'], ['narrower than the tight tier', 20, 'tight']]) {
    await t.test(`${name}: content-sized chip under the ${tier} cap through 思考 → 生成 → 正在读取 → 读取 → 生成 → 完成; left neighbour and host controls stay put`, async () => {
      await setup(room);
      const g0 = await geo();
      assert.equal(g0.tier, tier, `${name}: tier chosen at mount (room ${g0.room}px)`);
      const g = await runChain();
      assertStableSlot(g, name, tier);
      if (tier !== 'tight' || room >= 85.8) {
        assert.equal(g0.hostCompact, false, `${name}: host controls not compacted at mount`);
        assert.equal(g.final.everCompact, false, `${name}: host compaction never observed from remount to the end`);
      }
    });
  }

  await t.test('control: with the chip pinned at the wide width the host does compact — so "never compacted" above is the chip yielding', async () => {
    /* 行里争空间的有三方：宿主按钮、本插件速率 chip、同区的 Git chip。控制组只证「宿主确实会压缩」，所以另两方都钉住——
     * 速率 chip 钉到宽裕上限 161.2px（空位 140px，行溢出约 21px），Git chip 钉住当前宽度。Git chip 不钉时它与宿主赛跑：
     * 宿主的压缩由夹具的 ResizeObserver 在钉宽后的下一帧判定（Git chip 一改级，夹具的 MutationObserver 还会在同一任务末尾
     * 立即重判），而 Git chip 在插件的任一对账点（600ms 对账拍、Git 状态推送等都会重跑选级）发现自己放不下就先降级让出
     * 宽度，行不再溢出，宿主就不压缩（2026-11-29 诊断副本实测：
     * Git chip 134.8→78.4px，宿主 2.6s 内始终未压缩）。单跑时帧先到所以稳定通过；全量并行负载下帧被推迟，Git chip 的对账
     * 更容易先落进「已钉宽、宿主尚未判定」的窗口。
     * 判定仍等到条件成立：帧在负载下可能晚到，固定的 settle() 不够；超时才判失败。 */
    const waitHostCompact = async (want, label) => {
      for (const deadline = Date.now() + 8000; ; ) {
        if ((await geo()).hostCompact === want) return;
        if (Date.now() > deadline) { assert.equal((await geo()).hostCompact, want, label); return; }
        await delay(100);
      }
    };
    await setup(140);
    const g0 = await geo();
    assert.equal(g0.hostCompact, false);
    assert.equal(g0.tier, 'mid', `control starts from the mid tier (room ${g0.room}px)`);
    /* v469 起三档是 max-width：钉宽要同时压过上限，否则 161px 的 width 被 9.7em 的上限截掉、宿主照样放得下 */
    const pinCss = '.zu-tsb{width:12.4em!important;max-width:12.4em!important}#pane-a .zu-git{width:' + g0.git[2] + 'px!important;min-width:' + g0.git[2] + 'px!important}';
    await b.evaluate(`(() => { const s = document.createElement('style'); s.id = 'pin-wide'; s.textContent = ${JSON.stringify(pinCss)}; document.head.appendChild(s); return true; })()`);
    await settle();
    await waitHostCompact(true, 'host compacts its own controls when the chip does not yield');
    await b.evaluate(`document.getElementById('pin-wide').remove()`);
    await settle();
    await waitHostCompact(false, 'host expands again once the chip yields');
  });

  await t.test('widening the pane raises the tier back within a few seconds and then settles', async () => {
    const pane = await setup(100);
    assert.equal((await geo()).tier, 'tight');
    await b.evaluate(`document.getElementById('pane-a').style.width = '${pane + 300}px'`);
    await b.waitFor(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return !!c && !c.classList.contains('zu-speed-mid') && !c.classList.contains('zu-speed-tight'); })()`, 'tier did not rise back to wide', 200);
    const seen = [];
    for (let i = 0; i < 6; i++) { const s = await geo(); seen.push([s.tier, s.hostCompact]); await delay(500); }
    assert.ok(seen.every(([x, c]) => x === 'wide' && !c), `stays wide with host controls expanded (${JSON.stringify(seen)})`);
  });

  await t.test('repeated layout changes (pane width, host button width) always settle: no flip-flop between host, git chip and rate chip', async () => {
    const pane = await setup(275);
    const steps = [[pane - 140, false], [pane - 190, false], [pane - 250, true], [pane - 320, true], [pane - 200, true], [pane - 90, false], [pane, false]];
    for (const [width, wide] of steps) {
      await b.evaluate(`(() => { document.getElementById('pane-a').style.width = '${width}px';
        const p = document.querySelector('#pane-a .hplan'); p.classList.toggle('wide', ${wide}); if (${wide}) p.dataset.full = '150'; else delete p.dataset.full; return true; })()`);
      const seen = [];
      for (let i = 0; i < 12; i++) { await delay(250); const g = await geo(); seen.push([g.tier, g.hostCompact, Math.round(g.git[2]), Math.round(g.room), g.chip[2]]); }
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

  /* v469 起芯片按内容定宽：空位远大于实际内容宽时宿主自己的按钮变宽后宿主根本不必压缩——比 v459 的
   * 「宿主压缩 → chip 让一档 → 宿主展开」更好；档位仍按上限判定降到中等，且静默期后不回升。
   * 变宽量动态换算（windows CI 回炉）：Git chip 的实宽随平台字体变（mac 137px、雅黑下更宽），固定
   * 「+40px」在窄空位平台上会把空位压穿中等档上限（126.1）让 chip 一次跳到紧张档、waitFor(mid) 永远
   * 等不到。改为 pin-git 后实测空位，把 Plan 加宽到空位恰好落在中等档带内（126.1 < 140 < 161.2，
   * 13px chip 字号）——任何字体下 chip 都是「让一档」。 */
  await t.test('host compaction not caused by the chip: chip yields one tier, host never compacts, chip does not climb back (no tug-of-war)', async () => {
    await setup(170);   // 宽裕档 161.2 装得下
    const g0 = await geo();
    assert.equal(g0.tier, 'wide');
    assert.equal(g0.hostCompact, false, 'host controls not compacted before the widen step');
    /* 钉住 Git chip 的宽度（否则它也按自己的档位收缩，三方一起动就看不清「宿主 ↔ 速率 chip」这一条链） */
    await b.evaluate(`(() => {
      const s = document.createElement('style'); s.id = 'pin-git'; s.textContent = '#pane-a .zu-git{width:137px!important;min-width:137px!important}'; document.head.appendChild(s);
      return true;
    })()`);
    await settle();
    const planFull = await b.evaluate(`(() => {
      const c = document.querySelector('#pane-a .zu-tsb');
      const lead = c.closest('[data-composer-leading-actions]'), content = c.closest('[data-composer-leading-content]');
      const room = lead.getBoundingClientRect().width - (content.getBoundingClientRect().width - c.getBoundingClientRect().width);
      const plan = document.querySelector('#pane-a .hplan');
      const full = Math.max(110, Math.round(plan.getBoundingClientRect().width + room - 140));   // 变宽后空位=140（中等档带内）
      plan.dataset.full = String(full); plan.style.width = full + 'px';
      return full;
    })()`);
    assert.ok(planFull >= 110, `plan widen width computed from the live room (${planFull}px)`);
    await b.waitFor(`document.querySelector('#pane-a .zu-tsb').classList.contains('zu-speed-mid')`, 'chip did not yield to the mid tier', 80);
    assert.equal(await b.evaluate(`!!window.__hostEverCompact`), false, 'content-sized chip leaves the host room: host controls never compacted');
    const seen = [];
    for (let i = 0; i < 10; i++) { await delay(500); const s = await geo(); seen.push([s.tier, s.hostCompact]); }
    assert.ok(seen.every(([x, c]) => x === 'mid' && !c), `stays at mid with host controls expanded for 5s, past the 2s dwell (${JSON.stringify(seen)})`);
  });

  /* v469（issue #474 跟进，用户实报「点设置只关了速度卡」）：先点 chip（焦点落在 chip 上）再点卡里的设置图标——mousedown 把焦点
   * 移到图标，chip 的 blur 若在此时收卡，click 就落到页面内容上。blur 门读的是 tpsTip.matches(':hover')，VM 夹具只能塞桩、测不到
   * 读错信号，所以这里用真实 DOM + 真实指针事件：按下图标后卡仍在，松开后设置面板已打开。 */
  await t.test('settings gear in the speed card after clicking the chip first: the card survives the press and the settings panel opens (issue #474)', async () => {
    await setup(275);
    const now = Date.now(), HOUR = 3600000;
    const row = (at, out, ms) => ({ s: 0, t: at, b: at - 60000, out, ms, i: 2000, o: out, n: 1, msl: [[0, out, 2000, 1]] });
    const hist = { sid: 'sid_a', source: 'local', truncated: false, sids: ['sid_a'], snames: ['本会话'], pids: [['p', 'P']], mnames: ['M'], mkeys: ['prov\u0001m'],
      turns: [row(now - 2 * HOUR, 600, 6000), row(now - HOUR, 400, 4000)] };
    await b.evaluate(`(() => { window.__zusageUpdate(Object.assign({}, ${JSON.stringify(noQuota)}, { speed_history: ${JSON.stringify(hist)} })); return true; })()`);
    const center = sel => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect();
      return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
    const tipShown = `(() => { const t = document.querySelector('.zusage-tps-tip'); return !!t && getComputedStyle(t).display === 'block'; })()`;
    const mouse = (type, pt, extra) => b.call('Input.dispatchMouseEvent', Object.assign({ type, x: Math.round(pt.x), y: Math.round(pt.y) }, extra || {}));
    const glide = async (from, to) => { for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', { x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }); await delay(40); } };
    const chip = await center('#pane-a .zu-tsb');
    assert.ok(chip, 'rate chip mounted');
    await mouse('mouseMoved', chip); await mouse('mouseMoved', { x: chip.x + 1, y: chip.y + 1 });
    await b.waitFor(tipShown, 'speed card did not open on hover', 120);
    /* 用户动作一：先点一下 chip（焦点落在 chip 上） */
    await mouse('mousePressed', chip, { button: 'left', clickCount: 1 }); await delay(60); await mouse('mouseReleased', chip, { button: 'left', clickCount: 1 });
    await b.waitFor(`document.activeElement === document.querySelector('#pane-a .zu-tsb')`, 'clicking the chip did not focus it', 40);
    await b.waitFor(tipShown, 'speed card not shown after the chip click', 120);
    const gear = await center('.zusage-tps-tip .zu-sv-cfg');
    assert.ok(gear, 'settings gear present in the speed card (history-backed V3 card)');
    await glide(chip, gear); await delay(300);
    assert.ok(await b.evaluate(tipShown), 'card still shown with the pointer over the gear');
    /* 用户动作二：在齿轮上按下——焦点从 chip 移到齿轮，卡不得被 blur 收走 */
    await b.evaluate(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); window.__zuChipBlurs = 0; c.addEventListener('blur', () => { window.__zuChipBlurs++; }); return true; })()`);
    await mouse('mousePressed', gear, { button: 'left', clickCount: 1 }); await delay(120);
    assert.ok(await b.evaluate(tipShown), 'card survives the press (blur gate: pointer is over the card)');
    assert.ok(await b.evaluate('window.__zuChipBlurs >= 1'), 'the press did blur the chip — the card survives because of the blur gate, not because focus stayed');
    assert.equal(await b.evaluate(`!!document.querySelector('.zu-settings.open')`), false, 'panel not open before release (click-only, never pointerdown)');
    await mouse('mouseReleased', gear, { button: 'left', clickCount: 1 });
    await b.waitFor(`!!document.querySelector('.zu-settings.open')`, 'settings panel did not open on release', 80);
    await b.waitFor(`!${tipShown}`, 'speed card not hidden after opening the panel', 80);
  });

  await t.test('the live width probe (tests/speed-slot-live-probe.js) measures the three compact chip tiers here and restores the chip', async () => {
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
    /* 上限非空洞（windows CI 回炉）：161.2 按参考字体标定——最长面（长标签面）在参考字体下恰好顶到上限；
     * runner 字体更窄（雅黑拉丁）时顶不到 160 是环境差异不是回归。相对化判据：最宽测得宽 ≥ min(160,
     * 本地最长自然宽 − 1px)——要么有面顶到参考上限，要么如实呈现本地最长面（上限没有错误截断内容）；
     * 上限被砍小的回归在两种字体下都翻红。 */
    const wide14 = out.tiers['14px 精简 宽裕'];
    assert.ok(Math.max(...wide14.speedW) >= Math.min(160, (wide14.natSpeedMax || 0) - 1), `宽裕档有面顶到上限或如实呈现本地最长面（max ${Math.max(...wide14.speedW)} vs nat ${wide14.natSpeedMax}）`);
    assert.deepEqual(await b.evaluate(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return [c.className, c.innerHTML]; })()`), before, 'chip restored after the probe');
  });

  await t.test('every face fits its tier box under six font stacks; only capped long-label faces clip; label-only faces never go blank (v475); the 均 marker survives every tier (v476)', async () => {
    await setup(275);
    const F = (label, val, unit) => `<span class="zu-sp-label">${label}</span><span class="zu-sp-val">${val}</span>${unit ? `<span class="zu-sp-unit dim">${unit}</span>` : ''}`;
    const G = (label, val, unit) => `<span class="zu-sp-label zu-sp-glue">${label}</span><span class="zu-sp-val">${val}</span>${unit ? `<span class="zu-sp-unit dim zu-sp-unit-glue">${unit}</span>` : ''}`;   // v461+v485 子代理面：chip 按内容定宽恒带贴紧单位
    const faces = {
      '完成 92': F('', '92', 't/s'), '完成 250.0': F('', '250.0', 't/s'), '回退 201.4': F('', '201.4', 't/s'),
      '估算 128.6': F('', '128.6', 't/s'), '估算 9999.9': F('', '9999.9', 't/s'), '估算 12.9k': F('', '12.9k', 't/s'),
      '思考 0.5s': F('思考', '0.5s'), '思考 23:59:59': F('思考', '23:59:59'), '思考 1:05:00': F('思考', '1:05:00'), '思考 1天3时': F('思考', '1天3时'),
      '读取 01s': F('读取', '01s'), '查阅 03s': F('查阅', '03s'), '终端 12s': F('终端', '12s'), '技能 代码审查与修复 12s': F('代码审查与修复', '12s'),
      '子· 128.6': G('子·', '128.6', 't/s'), '子· 28.8': G('子·', '28.8', 't/s'), '子 1286.5': G('子', '1286.5', 't/s'),
      'en 201.4': F('', '201.4', 't/s'), 'en Gen 9999.9': F('Gen', '9999.9', 't/s'), 'en Think 23:59:59': F('Think', '23:59:59'),
      'en Ag· 128.6': G('Ag·', '128.6', 't/s'), 'en Ag· 28.8': G('Ag·', '28.8', 't/s'), 'en A 1286.5': G('A', '1286.5', 't/s'), 'en Scan 03s': F('Scan', '03s'),
      /* v475：只有状态词、没有数值的面（后台智能体合成的「正在派发」、未开始计时的「正在执行」等）——三档都不得是空壳；
       * 原始工具名的无计时面最长，在中等/紧张档顶到上限按省略号降级 */
      '无计时 正在派发': F('正在派发', ''), '无计时 正在执行': F('正在执行', ''), '无计时 更新待办': F('更新待办', ''), 'en Running': F('Running', ''),
      '无计时 AskUserQuestion': F('AskUserQuestion', ''),
      /* v476：会话均兜底面「均 X t/s」——「均」字挂 zu-sp-avg，三档都保留（紧张档显示「均X」，不冒充最后一轮真实速度） */
      '会话均兜底 均 85.5': '<span class="zu-sp-label zu-sp-avg">均</span><span class="zu-sp-val">85.5</span><span class="zu-sp-unit dim">t/s</span>',
      'en Avg 85.5': '<span class="zu-sp-label zu-sp-avg">Avg</span><span class="zu-sp-val">85.5</span><span class="zu-sp-unit dim">t/s</span>',
    };
    const stacks = ['', '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif', 'Verdana, Tahoma, sans-serif',
      '"PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif', '"Songti SC", "STSong", serif', 'Menlo, Consolas, monospace'];
    for (const stack of stacks) {
      await b.evaluate(stack ? `document.documentElement.style.setProperty('--font-sans', ${JSON.stringify(stack)})` : `document.documentElement.style.removeProperty('--font-sans')`);
      const bad = await b.evaluate(`(${tsbFaceProbe.toString()})(${JSON.stringify(faces)})`);
      assert.deepEqual(bad, [], `${stack.slice(0, 28) || 'default stack'}: clipped or overflowing faces`);
    }
  });
});

