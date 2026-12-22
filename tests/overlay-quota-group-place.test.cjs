'use strict';
/* 多来源清单面板摆放 quotaGroupPlace（01 分片）：清单限高三轮实测的头尾不变（至多三轮、72px 下限、按锚上下空间选边、
 * 左右钳边）；循环退出到定位写入之间没有任何写入，尺寸复用最后一轮的实测——总读数恰等于循环轮数（原先再多读一遍）。 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

const SRC = sliceOverlay('  function quotaGroupPlace(el) {', '  function quotaTipRestoreFocus(keep) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
function run({ vh, vw, anchor, heights }) {   // heights：按读出顺序给出的面板高度（每轮写完限高后读到的高度）
  const reads = { h: 0, w: 0 };
  let hi = 0;
  const grp = { style: {} };
  const quotaTip = { style: {}, querySelector: (sel) => (sel === '.zu-qt-group' ? grp : null),
    get offsetHeight() { reads.h++; return heights[Math.min(hi++, heights.length - 1)]; }, get offsetWidth() { reads.w++; return 300; } };
  const el = { getBoundingClientRect: () => anchor };
  const ctx = vm.createContext({ quotaTip, window: { innerWidth: vw, innerHeight: vh } });
  vm.runInContext(SRC + '\nthis.place = quotaGroupPlace;', ctx, { filename: 'quota-group-place-slice.js' });
  ctx.place(el);
  return { reads, style: quotaTip.style, maxHeights: grp.style.maxHeight };
}

test('quotaGroupPlace：上方放得下——一轮实测即停，尺寸只读一次，定位按实测值', () => {
  const r = run({ vh: 800, vw: 1200, anchor: { top: 500, bottom: 532, left: 900 }, heights: [200] });
  assert.deepEqual(r.reads, { h: 1, w: 1 }, '循环一轮后不再重复读尺寸');
  assert.equal(r.style.maxHeight, undefined, '上方够：不钳高');
  assert.equal(r.style.left, Math.round(Math.max(8, Math.min(900, 1200 - 300 - 8))) + 'px');
  assert.equal(r.style.top, Math.round(500 - 200 - 8) + 'px', '上方 8px 锚定');
});

test('quotaGroupPlace：清单长、锚在窗口下部——选空间大的一侧并按实测逐轮收紧，实测能放下即停；最后一轮的尺寸直接用于定位', () => {
  // 锚在 y=600..632：上方 584、下方 152 → 选上方；首轮限高 488px 读到 700 → 再收 116；次轮限高 372px 读到 520，放得下即停
  const r = run({ vh: 800, vw: 1200, anchor: { top: 600, bottom: 632, left: 20 }, heights: [700, 520, 400] });
  assert.deepEqual(r.reads, { h: 2, w: 2 }, '两轮各读一次尺寸，退出后不再读');
  assert.equal(r.maxHeights, '372px', '最后一轮限高 = 488 − (700 − 584)');
  assert.equal(r.style.top, Math.round(600 - 520 - 8) + 'px', '定位用第二轮读到的高度 520');
  assert.equal(r.style.left, '20px');
  // 第三轮才放下：三轮各读一次，定位用第三轮的实测
  const x = run({ vh: 800, vw: 1200, anchor: { top: 600, bottom: 632, left: 20 }, heights: [700, 600, 560] });
  assert.deepEqual(x.reads, { h: 3, w: 3 }, '至多三轮');
  assert.equal(x.maxHeights, '356px');
  assert.equal(x.style.top, Math.round(600 - 560 - 8) + 'px', '定位用第三轮读到的高度 560');
});

test('quotaGroupPlace：窄窗口里钳到 72px 下限即停；左缘钳 8px、顶缘钳 8px 视口边距', () => {
  // vh=400、锚在 y=190..222：上方 174、下方 162 → 选上方；首轮限高 78px 读到 300 → cap 变负；次轮钳 72px 读到 250 即 break（cap <= 72）
  const r = run({ vh: 400, vw: 1200, anchor: { top: 190, bottom: 222, left: -50 }, heights: [300, 250] });
  assert.deepEqual(r.reads, { h: 2, w: 2 }, '至多三轮，这里两轮');
  assert.equal(r.maxHeights, '72px', '72px 下限');
  assert.equal(r.style.left, '8px', '左缘钳到 8px');
  assert.equal(r.style.top, '8px', '上方放不下整体（190 − 250 − 8 < 0）→ 顶缘钳到 8px');
});
