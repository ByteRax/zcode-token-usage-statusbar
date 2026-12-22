'use strict';
/* fitModelNames 读写分轮的真浏览器验收（DOM 性能批）：隔离无头 Chrome 里造 12 个固定宽度的 .zu-model-fit（混合中英文
 * 长名、分数字号），经测试缝调真实实现；对照是文内的原逐节点算法跑在同一份夹具的另一份拷贝上。
 * 断言：最终字号逐节点相同、矩形相同；强制布局（Performance.getMetrics 的 LayoutCount）与样式重算次数大幅低于原算法，
 * 且随轮数走（≤ 最大档数 + 常数），不随节点数×档数走。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skipReason, startBrowser, reset } = require('./helpers/pill-theme-fixture.cjs');

const NAMES = ['glm-4.6', 'GLM-4.7 深度思考', 'claude-sonnet-4-5-20250929', '通义千问 Max', 'qwen3-max-preview', 'deepseek-reasoner', 'o3-mini', 'Gemini 2.5 Pro 预览', 'kimi-k2-thinking', 'MiniMax-M2', 'gpt-5.1-codex-max', '文心一言 4.5 Turbo'];
/* 原逐节点算法（文内参考，真实几何下跑） */
const REF = `(function fitModelNamesRef(root) {
  if (!root || !root.querySelectorAll) return 0;
  const nodes = root.querySelectorAll('.zu-model-fit');
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!el.style || !el.clientWidth) continue;
    el.style.removeProperty('font-size');
    const initial = parseFloat(getComputedStyle(el).fontSize) || 14;
    el.style.setProperty('white-space', 'nowrap', 'important');
    for (let size = Math.floor(initial); el.scrollWidth > el.clientWidth + 1 && size > 10;)
      el.style.setProperty('font-size', (--size) + 'px', 'important');
  }
  return 1;
})`;
const LAB = (id, names, widths) => `(() => {
  if (!document.getElementById('fitlab-style')) { const st = document.createElement('style'); st.id = 'fitlab-style';
    st.textContent = '.zu-model-fit{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'; document.head.appendChild(st); }
  { const host = document.createElement('div'); host.id = ${JSON.stringify(id)};
    host.style.cssText = 'position:fixed;left:0;top:0;display:flex;gap:4px;font-size:14px;line-height:20px;visibility:hidden';
    for (let i = 0; i < ${names.length}; i++) { const cell = document.createElement('div'); cell.style.cssText = 'flex:0 0 ' + ${JSON.stringify(widths)}[i] + 'px;min-width:0;font-size:' + (i % 4 === 1 ? '13.5' : i % 4 === 2 ? '12.25' : '14') + 'px';
      const s = document.createElement('span'); s.className = 'zu-model-fit'; s.style.display = 'block'; s.textContent = ${JSON.stringify(names)}[i]; cell.appendChild(s); host.appendChild(cell); }
    document.body.appendChild(host); return host; } })()`;

test('fitModelNames in a real browser: same final font sizes and rects as the one-by-one algorithm, with far fewer forced layouts', { skip: skipReason, timeout: 180000 }, async (t) => {
  const b = await startBrowser(t);
  await reset(b);   // 装载整份浮层并推一帧（状态条挂出，实例闭包建立后测试缝才在）
  await b.waitFor(`document.querySelector('.zusage-root .zu-main') && document.querySelectorAll('.zusage-root .zu-main > .it').length >= 2`, 'fixture bar did not populate', 200);
  await b.waitFor('!!(window.__zusageQuotaFns && window.__zusageQuotaFns.fitModelNames)', 'fitModelNames is exposed through the test seam', 200);
  const names = NAMES.map((n) => n + ' ' + n);   // 每个名字都长到在 150px 里要降好几档
  const widths = names.map((_, i) => 120 + (i % 3) * 30);   // 120 / 150 / 180px：混合长短名落在不同档
  // 先各建一份夹具并让页面稳定（把建节点的布局开销排除在计数窗外）
  await b.evaluate(`(() => { window.__labA = ${LAB('fitlab-new', names, widths)}; window.__labB = ${LAB('fitlab-ref', names, widths)}; window.__ref = ${REF}; return 1; })()`);
  await b.call('Performance.enable');
  await new Promise((r) => setTimeout(r, 300));
  const read = (id) => b.evaluate(`(() => [...document.getElementById('${id}').querySelectorAll('.zu-model-fit')].map((el) => {
    const r = el.getBoundingClientRect(); return [getComputedStyle(el).fontSize, el.style.whiteSpace, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100, el.scrollWidth]; }))()`);
  const metrics = async (fn) => { const m0 = await b.call('Performance.getMetrics'); await fn(); const m1 = await b.call('Performance.getMetrics');
    const pick = (m) => Object.fromEntries(m.metrics.filter((x) => /^(LayoutCount|RecalcStyleCount|LayoutDuration|RecalcStyleDuration)$/.test(x.name)).map((x) => [x.name, x.value]));
    const a = pick(m0), c = pick(m1); return { layouts: c.LayoutCount - a.LayoutCount, styles: c.RecalcStyleCount - a.RecalcStyleCount, layoutMs: (c.LayoutDuration - a.LayoutDuration) * 1000, styleMs: (c.RecalcStyleDuration - a.RecalcStyleDuration) * 1000 }; };
  // 轮流各跑 3 次取中位，抵消一次性 JIT 噪声：每次跑前把字号清回自然
  const clearFit = (id) => b.evaluate(`(() => { document.getElementById('${id}').querySelectorAll('.zu-model-fit').forEach((el) => { el.style.removeProperty('font-size'); el.style.removeProperty('white-space'); }); return 1; })()`);
  const runs = { new: [], ref: [] };
  for (let i = 0; i < 3; i++) {
    await clearFit('fitlab-new'); runs.new.push(await metrics(() => b.evaluate('window.__zusageQuotaFns.fitModelNames(window.__labA)')));
    await clearFit('fitlab-ref'); runs.ref.push(await metrics(() => b.evaluate('window.__ref(window.__labB)')));
  }
  const med = (xs) => xs.slice().sort((p, q) => p - q)[Math.floor(xs.length / 2)];
  const A = await read('fitlab-new'), B = await read('fitlab-ref');
  assert.deepEqual(A, B, '最终字号 / nowrap / 矩形 / scrollWidth 逐节点相同');
  const steps = Math.max(...A.map((row) => 14 - parseFloat(row[0])));   // 最多的档数
  assert.ok(steps >= 4, '夹具：至少有一个名字降了 4 档以上 ' + steps);
  assert.ok(A.some((row) => row[0] === '10px'), '夹具：有名字一路降到 10px 地板');
  const nl = med(runs.new.map((r) => r.layouts)), rl = med(runs.ref.map((r) => r.layouts)), ns = med(runs.new.map((r) => r.styles)), rs = med(runs.ref.map((r) => r.styles));
  t.diagnostic(`12 nodes, max ${steps} steps: layouts new=${nl} ref=${rl}; style recalcs new=${ns} ref=${rs}; layout ms new=${med(runs.new.map((r) => r.layoutMs)).toFixed(2)} ref=${med(runs.ref.map((r) => r.layoutMs)).toFixed(2)}`);
  assert.ok(rl >= names.length * 2, '原算法的强制布局随节点数×档数走（实测 ' + rl + '）');
  assert.ok(nl <= steps + 3, `分轮后强制布局随轮数走：${nl} ≤ 最大档数 ${steps} + 3`);
  assert.ok(nl * 2 < rl, `强制布局至少减半：new=${nl} ref=${rl}`);
  assert.ok(ns <= rs, '样式重算次数不多于原算法');
});
