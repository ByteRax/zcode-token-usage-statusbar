/* src/overlay/00-ui-b-primitives.js —— 行式 tooltip 原语（specs/ui-design-system.md §11.1，Phase 2 W1b）。
 * 职责：行式 tooltip 行（zuRtRow）、行式行的 CSS 文本（zuRtCss）、额度分段轨道的分段
 * （zuQuotaSegHtml）三份纯字符串拼接原语。加载位置：文件名字典序在 00-ui-a-tokens-and-icons.js
 * 与 00-ui-c-formatters.js 之间、01-git-and-doc-tooltips.js 之前，位于外层 IIFE 内部；三个原语
 * 互不依赖、也不依赖其它分片，跨分片调用只发生在函数体内。
 * 约定：label / valueHtml 一律视为【已转义的 HTML】——原语不做转义、不做 i18n，转义语义留在
 * 调用方（rate 原样、quota 局部 esc、子代理走 ttEsc/ttAtomHtml）。zuRtCss 的 rootCls 收【含前导
 * 点】的完整根选择器（如 ".zusage-quota-tip"）；dense=false 是 rate 变体，true 是额度 / 子代理
 * 变体（两变体逐字节复刻 01 rateTipHTML / quotaTipHTML 与 08 subRowTipHTML 的既有 CSS 文本）。
 * zuRtRow 的 cls 为空（undefined/null/""）时输出 class="rt-row"，非空时输出 class="rt-row <cls>"；
 * zuQuotaSegHtml 的 pct 收已按 remain 口径取整后的显示数值，bandCls 收完整档位类名（允许空串，
 * 空串时保留 class="zu-qseg " 的尾随空格——与被替换的内联拼接逐字节一致）。
 * 纯函数约束：被 updateLive（100ms）/ track（每帧）/ store 通知回调调用时必须零 DOM 查询、
 * 零布局读、无定时器与监听器；本分片顶层零副作用（只有 var 与 function 声明）。
 * 迁移批次：第一批（本期，逐字节等价迁移）＝01 quotaTipHTML 的 row 与 CSS、08 subRowTipHTML 的
 * CSS 段（行构造仍走 07 的 ttRow）、11 quotaCandidates.segHtml；第二批＝01 rateTipHTML 的行与
 * CSS（本期不迁，zuRtCss(…, false) 的输出已与其现有 CSS 文本逐字节对齐，见
 * tests/overlay-ui-primitives.test.cjs）。 */
function zuRtRow(label, valueHtml, cls) {
  return '<div class="rt-row' + (cls ? " " + cls : "") + '"><b>' + label + "</b><span>" + valueHtml + "</span></div>";
}
function zuRtCss(rootCls, dense) {
  if (dense) {
    return rootCls + " .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}" +
      rootCls + " .rt-row b{flex:0 0 86px;min-width:0;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}" +
      rootCls + " .rt-row span{min-width:0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}";
  }
  return rootCls + " .rt-row{display:flex;gap:10px;margin:3px 0}" +
    rootCls + " .rt-row b{flex:0 0 auto;min-width:78px;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:600}" +
    rootCls + " .rt-row span{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}";
}
function zuQuotaSegHtml(label, pct, bandCls) {
  return '<span class="zu-qseg ' + bandCls + '"><span class="zu-qlabel">' +
    label + "</span> " + pct + "%</span>";
}
