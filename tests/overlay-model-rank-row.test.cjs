'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v709 统计卡 Inspector 七批线归位（原 2026-12-07 v663/v665 回归锁；原 v660 三项
 * 随 v670 statModelRank 重构消解或 main 已有等价实现，旧体系用例退役）：
 * ①图表 loading 占位沿用前一视图高度（切 tab 不塌陷）；
 * ②切视图收缩后重锚（keepTop 期间卡体收缩 >32px 放弃保持）。 */

test('v663 图表 loading 占位沿用前一视图高度（切换不塌陷）', () => {
  const src = readOverlayPart('07-instance-render-and-tips.js');
  assert.match(src, /var statAnaPrevBodyH = 0;/, '模块高度记录变量在');
  assert.match(src, /statAnaPrefSave\(cardKind[^\n]*\n\s*var prevBody = tip && tip\.querySelector \? tip\.querySelector\("\.zu-ana-detail,\.zu-chart-section"\) : null;\n\s*statAnaPrevBodyH = prevBody && prevBody\.getBoundingClientRect \? prevBody\.getBoundingClientRect\(\)\.height : 0;/, '切视图动作前量取旧分析体高度');
  assert.match(src, /var loadMin = statAnaPrevBodyH > 40 \? ' style="min-height:' \+ Math\.max\(56, Math\.min\(Math\.round\(statAnaPrevBodyH\), 720\)\) \+ 'px"' : "";/, 'loading 占位 min-height 注入（56–720 钳制）');
  /* v711 §10.5：分析区收敛后 chart 视图只剩 trendpane（原 rankpane 分支随「明细|排行」
   * 子 Tab 退役）；loadMin 机制本身不变（上一断言钉住）。 */
  assert.match(src, /zu-chart-section zu-ana--trendpane"' \+ loadMin/, 'min-height 挂在 chart 分片根');
});

test('v665 切视图收缩后重锚：positionTip keepTop 期间卡体收缩 >32px 放弃保持', () => {
  const src = readOverlayPart('08-instance-bridge-and-subrate.js');
  assert.match(src, /if \(keepTop && top >= 8 && tip\.__zuLastH && tr\.height < tip\.__zuLastH - 32\) top = 0;/, '收缩超阈值放弃 keepTop 重新贴锚');
  assert.match(src, /tip\.__zuLastH = tr\.height;/, '每帧记录卡高');
});
