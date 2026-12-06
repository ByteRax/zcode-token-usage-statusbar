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

test('control: with the chip pinned at the wide width the host does compact — so "never compacted" above is the chip yielding', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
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

test('widening the pane raises the tier back within a few seconds and then settles', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
    const pane = await setup(100);
    assert.equal((await geo()).tier, 'tight');
    await b.evaluate(`document.getElementById('pane-a').style.width = '${pane + 300}px'`);
    await b.waitFor(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return !!c && !c.classList.contains('zu-speed-mid') && !c.classList.contains('zu-speed-tight'); })()`, 'tier did not rise back to wide', 200);
    const seen = [];
    for (let i = 0; i < 6; i++) { const s = await geo(); seen.push([s.tier, s.hostCompact]); await delay(500); }
    assert.ok(seen.every(([x, c]) => x === 'wide' && !c), `stays wide with host controls expanded (${JSON.stringify(seen)})`);
});

  /* v469 起芯片按内容定宽：空位 130 远大于实际内容宽，宿主自己的按钮变宽后宿主根本不必压缩——比 v459 的
   * 「宿主压缩 → chip 让一档 → 宿主展开」更好；档位仍按上限判定降到中等（空位 130 < 宽裕上限 161.2），
   * 且静默期后不回升。 */
test('host compaction not caused by the chip: chip yields one tier, host never compacts, chip does not climb back (no tug-of-war)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
    await setup(170);   // 宽裕档 161.2 装得下
    const g0 = await geo();
    assert.equal(g0.tier, 'wide');
    assert.equal(g0.hostCompact, false, 'host controls not compacted before the widen step');
    /* 钉住 Git chip 的宽度（否则它也按自己的档位收缩，三方一起动就看不清「宿主 ↔ 速率 chip」这一条链）。
     * 变宽量动态换算（windows CI 回炉，142a831b 的修法）：Git chip 的实宽随平台字体变（mac 137px、
     * DirectWrite 雅黑下更宽），固定「+40px」在窄空位平台上会把空位压穿中等档上限（126.1）让 chip 一次
     * 跳到紧张档、waitFor(mid) 永远等不到。改为 pin-git 后实测空位（产品同款公式），把 Plan 加宽到空位
     * 恰好落在中等档带内（126.1 < 140 < 161.2，13px chip 字号）——任何字体下 chip 都是「让一档」。 */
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
test('settings gear in the speed card after clicking the chip first: the card survives the press and the settings panel opens (issue #474)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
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

test('every face fits its tier box under six font stacks; only capped long-label faces clip; label-only faces never go blank (v475); the 均 marker survives every tier (v476)', { skip: skipReason, timeout: 120000 }, async t => {
  const b = await getB();
  const { hostToolbar, hostCss, gitState, noQuota, H, T, TOOL, push, geo, face, settle, setup, bind, runChain, assertStableSlot } = createCompactChipChain(b);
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
