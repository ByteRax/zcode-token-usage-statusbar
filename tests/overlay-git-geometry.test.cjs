const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { withLiveWindowLock } = require('./helpers/live-window-lock.cjs');

/* v383 真实 ZCode CDP 几何验收（specs/git-chip-responsive.md §测试与验收）：
 * 证明 Git chip 响应式测量的宿主前提在真实 DOM 成立——
 *   1) 前导预算纯窗口驱动：leadA.width ≈ row.width − trail.width − gap（flex-1 min-w-0）；
 *   2) avail 公式与几何直测一致且与 chip 当前等级无关（反自指，无 v382 额度首版黑洞）；
 *   3) 各视口宽度下 chip 不与 CUA/尾随区重叠，等级属性可读。
 * 需要本机 ZCode 运行且 9229 调试端口在听；否则 skip（VM 测试覆盖纯函数/算术，不冒充几何）。 */
function cdpTargets() {
  try { return JSON.parse(execFileSync('curl', ['-s', '--max-time', '3', 'http://127.0.0.1:9229/json/list'], { encoding: 'utf8' })); }
  catch (e) { return []; }
}
const target = cdpTargets().find(t => t.type === 'page' && t.title === 'ZCode');
const HAS_CDP = !!target;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0; const pending = new Map();
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    ws.onerror = reject;
    ws.onopen = () => resolve({
      send(method, params) { return new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }); },
      close() { ws.close(); }
    });
  });
}

const GEO_EXPR = `(function () {
  var leadA = document.querySelector('[data-composer-leading-actions]');
  var row = leadA && leadA.parentElement && leadA.parentElement.closest('[class*="group/toolbar"]');
  if (!row) row = document.querySelector('[class*="group/toolbar"]');
  /* 同 pane 配对（review m3）：chip/cua/leadC/trail 一律从 leadA 所在行内取，防多分栏跨 pane 混测 */
  var chip = row ? row.querySelector('.zu-git') : document.querySelector('.zu-git');
  var leadC = row ? row.querySelector('[data-composer-leading-content]') : null;
  var trail = row ? row.querySelector('[data-composer-trailing-actions]') : null;
  var cua = row ? row.querySelector('[data-testid="v4-composer-cua-entry"]') : null;
  var plan = row ? row.querySelector('[data-composer-collapse-priority]') : null;
  function R(el) { if (!el) return null; var b = el.getBoundingClientRect();
    return { w: +b.width.toFixed(1), x: +b.x.toFixed(1), right: +b.right.toFixed(1) }; }
  var cs = leadA ? getComputedStyle(leadA) : null;
  var avail = null, availErr = null;
  try {
    var fns = window.__zusageGitFns && window.__zusageGitFns.all();
    if (fns && chip && leadC) {
      avail = fns.gitMeasureAvail({ wrap: leadC, btn: cua, after: cua }, chip);
    }
  } catch (e) { availErr = String(e && e.message || e); }
  var gap = 0;
  try { gap = parseFloat(getComputedStyle(row).columnGap) || 0; } catch (e) { }
  return JSON.stringify({
    innerW: innerWidth,
    chip: R(chip), glevel: chip ? chip.getAttribute('data-zusage-glevel') : null,
    leadA: R(leadA), leadAflex: cs && cs.flex, leadAminW: cs && cs.minWidth,
    leadC: R(leadC), trail: R(trail), row: R(row), cua: R(cua), gap: gap,
    avail: avail, availErr: availErr, seam: !!(window.__zusageGitFns && window.__zusageGitFns.all),
    /* 失败留证用的旁证：宿主 Plan 按钮宽（压缩后变窄）、页面上工具行的数量、页面可见性、页面心跳（见用例内） */
    planW: plan ? +plan.getBoundingClientRect().width.toFixed(1) : null,
    toolbars: document.querySelectorAll('[data-composer-leading-actions]').length,
    hidden: document.hidden, focus: document.hasFocus(), hb: window.__zuGeoHB || 0
  });
})()`;

test('real ZCode toolbar: leading budget is window-driven and git chip avail matches geometry', { skip: HAS_CDP ? false : 'ZCode CDP 9229 未运行' }, async (t) => withLiveWindowLock(async () => {
  const c = await connect(target.webSocketDebuggerUrl);
  try {
    const probe = await c.send('Runtime.evaluate', { expression: '!!document.querySelector(\'[data-composer-leading-content]\')', returnByValue: true });
    if (!probe.result.result.value) {
      t.skip('当前 ZCode 窗口无输入框工具行（无 leading-content），无法量测；真机几何待会话恢复后重跑');
      return;
    }
    /* 等几何稳定，而不是等固定时长：视口变化后宿主要收缩 CUA 按钮、插件要按 avail 重新定档（heavy 对账拍 600ms）。
     * 套件之间已由 live-window-lock 串行，但前一个套件刚把视口从 320px 放回原尺寸时这一过程更慢——固定 450ms
     * 曾在 quota 套件之后读到过渡态（2026-11-29 实证 342.6 > 291）。规则：先等原来的 450ms，之后每 150ms 采样，
     * 总时长满 1000ms 且连续三次 chip / CUA / 前导区右缘不变才算稳定；最多等到 4 秒，仍未稳定就取最后一份。 */
    const rows = [];
    /* 失败留证。①页面心跳：往真机页面放一个 100ms 一跳的计数器（结束时清掉），每次采样记下它的值——页面主线程被
     * 饿死或被节流时心跳会明显落后于墙钟，用来区分「页面没在跑」与「对账逻辑没生效」。②每次采样的 CDP 往返耗时。
     * ③每档宽度逐次采样 [耗时ms, CDP往返ms, innerW, chip右缘, 等级, CUA右缘, Plan宽, 前导区右缘, 前导内容右缘,
     * 尾随区宽, 心跳, 是否隐藏, 工具行数]，未稳定或断言失败时附在信息里（2026-11-29 全量里 640px 档稳定越界、
     * 单跑复现不了，当时只留下一个「567.4 > 304」）。只加诊断，不改等待时长与断言。 */
    await c.send('Runtime.evaluate', { expression: 'window.__zuGeoHB = 0; window.__zuGeoHBTimer = setInterval(function () { window.__zuGeoHB++; }, 100); true', returnByValue: true });
    const sample = async () => {
      const s = Date.now();
      const v = JSON.parse((await c.send('Runtime.evaluate', { expression: GEO_EXPR, returnByValue: true })).result.result.value);
      v.lat = Date.now() - s;
      return v;
    };
    const settleKey = r => JSON.stringify([r.innerW, r.chip && r.chip.right, r.cua && r.cua.right, r.leadA && r.leadA.right]);
    const traceOf = r => !r.trace ? '' : ' trace[t,lat,innerW,chipRight,glevel,cuaRight,planW,leadARight,leadCRight,trailW,hb,hidden,toolbars]:' +
      JSON.stringify(r.trace.slice(0, 60)) + (r.settled ? '' : ' (not settled within 4s)');
    for (const w of [1200, 900, 640]) {
      await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 2, mobile: false });
      const t0 = Date.now();
      await new Promise(r => setTimeout(r, 450));
      let row = await sample(), run = 0, hiddenDuring = !!row.hidden;
      const trace = [], mark = () => {
        const key = settleKey(row) + '|' + [row.glevel, row.hb, row.planW, row.toolbars, row.hidden].join(',');
        if (key === mark.key) return;
        mark.key = key;
        trace.push([Date.now() - t0, row.lat, row.innerW, row.chip && row.chip.right, row.glevel || null, row.cua && row.cua.right, row.planW,
          row.leadA && row.leadA.right, row.leadC && row.leadC.right, row.trail && row.trail.w, row.hb, row.hidden, row.toolbars]);
      };
      mark();
      for (const deadline = t0 + 4000; Date.now() < deadline;) {
        await new Promise(r => setTimeout(r, 150));
        const next = await sample();
        hiddenDuring = hiddenDuring || !!next.hidden;
        run = settleKey(next) === settleKey(row) ? run + 1 : 0;
        row = next;
        mark();
        if (Date.now() - t0 >= 1000 && run >= 2) break;
      }
      row.trace = trace; row.settled = run >= 2; row.hiddenDuring = hiddenDuring;
      rows.push(row);
    }
    if (process.env.ZUSAGE_GEO_TRACE) for (const r of rows) t.diagnostic(`${r.innerW}px trace${traceOf(r)}`);   // 排查用：成功时也留轨迹
    /* 前提：量测期间页面必须可见。页面隐藏（窗口被完全遮挡、最小化、显示器休眠）时 Chromium 不出渲染帧，宿主的按钮压缩
     * 不会发生，插件对账按规则 21 暂停——几何不会收敛，量到的不是产品行为（2026-11-29 实证：最小化时 plan 保持 112、
     * CUA 保持宽态、心跳半秒 1 跳；全量里两次「稳定越界」与此签名一致）。此时显式跳过并说明，而不是误报成几何缺陷。 */
    const hiddenAt = rows.filter(r => r.hiddenDuring);
    if (hiddenAt.length) {
      t.skip('ZCode 页面在量测期间处于隐藏状态（' + hiddenAt.map(r => r.innerW + 'px').join('/') + '）：窗口被遮挡、最小化或显示器休眠时几何不会收敛，本次不作数');
      return;
    }
    const full = rows[0];
    /* 标定结构前提：前导预算容器存在且可收缩（flex-1 min-w-0）——多级收缩只在此结构启用 */
    if (!full.leadA) {
      t.skip('宿主无 [data-composer-leading-actions]（旧版结构未标定）——多级收缩本就不启用，无几何可验');
      return;
    }
    assert.equal(full.leadAminW, '0px', 'leading-actions is shrinkable (min-width:0)');
    assert.ok(/1\b/.test(String(full.leadAflex)), 'leading-actions flex-grow=1 (window-driven budget), got ' + full.leadAflex);
    if (!full.seam) {
      t.skip('运行目录尚未部署 v383（window.__zusageGitFns 缝缺席）——结构/恒等式断言已过；avail/等级/重叠断言待部署后重跑');
    }
    /* 恒等式：leadA.width ≈ row.width − trail.width − gap（前导预算与 chip 内容无关，反自指前提） */
    const expect = +(full.row.w - full.trail.w - full.gap).toFixed(1);
    assert.ok(Math.abs(full.leadA.w - expect) <= 1.5,
      'leadA.width (' + full.leadA.w + ') ≈ row − trail − gap (' + expect + ') at ' + full.innerW + 'px');
    if (!full.seam) return;   // 缝缺席（旧版运行目录）：以下依赖 v383 行为，已显式 skip
    /* avail 公式 == 几何直测：avail ≈ leadA.width − (leadC.width − chipW)，且 == leadA.right − chip.right + chipW */
    const chipW = full.chip ? full.chip.w : 0;
    const formula = +(full.leadA.w - (full.leadC.w - chipW)).toFixed(1);
    const geometric = +(full.leadA.right - full.chip.right + chipW).toFixed(1);
    assert.ok(Math.abs(formula - geometric) <= 1.5,
      'avail formula (' + formula + ') == geometric measure (' + geometric + ') — no self-reference');
    assert.ok(full.avail != null && Math.abs(full.avail - formula) <= 2,
      'seam gitMeasureAvail (' + full.avail + ') matches formula (' + formula + ')');
    /* 各视口宽度：chip 可读等级、不与 CUA 重叠、不越过前导预算右缘 */
    for (const r of rows) {
      if (!r.chip) continue;   // 非 git 仓库/远端 pane 环境下 chip 不挂载（其余断言仍覆盖结构前提）
      if (!r.settled) t.diagnostic(`${r.innerW}px: geometry did not settle within 4s${traceOf(r)}`);
      assert.ok(r.glevel && r.glevel !== 'hidden', 'chip level readable at ' + r.innerW + 'px: ' + r.glevel + traceOf(r));
      assert.ok(r.chip.x >= r.cua.right - 1, 'chip does not overlap the CUA button at ' + r.innerW + 'px (' + r.chip.x + ' < ' + r.cua.right + ')' + traceOf(r));
      assert.ok(r.chip.right <= r.leadA.right + 1, 'chip stays inside the leading budget at ' + r.innerW + 'px (' + r.chip.right + ' > ' + r.leadA.right + ')' + traceOf(r));
    }
    /* 各宽度实测值留档：leadA 随窗口伸缩（值不强求单调，取决于宿主分栏停靠状态） */
    assert.ok(rows.every(r => typeof r.leadA.w === 'number' && r.leadA.w >= 0),
      'leadA width measurable at every viewport: ' + rows.map(r => r.innerW + '→' + r.leadA.w).join(', '));
  } finally {
    try { await c.send('Runtime.evaluate', { expression: 'clearInterval(window.__zuGeoHBTimer); delete window.__zuGeoHBTimer; delete window.__zuGeoHB; true', returnByValue: true }); } catch (e) { }
    try { await c.send('Emulation.clearDeviceMetricsOverride', {}); } catch (e) { }
    c.close();
  }
}));
