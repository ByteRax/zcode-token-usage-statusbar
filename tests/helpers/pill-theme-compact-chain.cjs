/* tests/overlay-pill-theme-compact-*.test.cjs 共用的数据链前导。
 * 从原单文件 outer 用例的前导逐字拆出（hostToolbar/gitState/H..assertStableSlot），
 * 浏览器由各文件自己启动后作为 b 传入。
 * sharedBrowser：同一文件里的多个顶层用例共用一只无头浏览器（每个用例各自整页重建），
 * 收尾统一走文件级 after 钩子杀进程并清理临时目录，省去每用例约 2 秒的启动开销。 */
const { after } = require('node:test');
const assert = require('node:assert/strict');
const { startBrowser, overlay, turnStats, payload, delay, tsbGeo, fixtureHtml, liveProbeBoot } = require('./pill-theme-fixture.cjs');

function createCompactChipChain(b) {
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
  const setup = async (targetRoom, { ls = {} } = {}) => {   // ls：装载前要一并写进的本地偏好（如性能 HUD 开关）
    await b.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const token = Math.random().toString(36).slice(2);
    await b.call('Page.navigate', { url: b.url + '?case=' + token });
    await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`);
    await b.evaluate(`(() => {
      document.body.innerHTML = ${JSON.stringify(fixtureHtml)};
      localStorage.clear(); localStorage.setItem('zusage3.theme', 'compact');
      for (const [k, v] of Object.entries(${JSON.stringify(ls)})) localStorage.setItem(k, v);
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
  return { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot };
}

function sharedBrowser() {
  const cleanups = [];
  let promise = null;
  after(async () => {
    for (const fn of cleanups.splice(0)) { try { await fn(); } catch {} }
  });
  return async function getBrowser() {
    if (!promise) promise = startBrowser({ after: fn => { cleanups.push(fn); } });
    return promise;
  };
}

module.exports = { createCompactChipChain, sharedBrowser };
