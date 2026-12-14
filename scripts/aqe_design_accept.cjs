#!/usr/bin/env node
'use strict';
/* aqe_design_accept.cjs — AQE 2.0 设计合同三向验收驱动器（spec 05「视觉三向验收」）。
 *
 * 对一份冻结的设计合同（tests/fixtures/aqe-design/pilot-contract.json 形状）在无头 Chrome 里做：
 *   1. design target：合同指向的冻结 HTML（sha256 必须与合同 target_sha256 一致——防基准漂移）按合同场景
 *      （视口/DPR/主题/初始态）确定性渲染；
 *   2. actual：候选 HTML（--actual，缺省=同一份冻结 HTML，作身份/环境健全性检查）同一输入渲染；
 *   3. before（--before，可选）：改动前 HTML 同一输入渲染——target_vs_actual 判设计合规，
 *      before_vs_actual 只做回归对照（有意设计变化允许不同，差异落盘 -regression-diff.png 供人审）；
 *   4. DOM 硬断言（VIS-04）：合同 geometry 段（卡宽公式/内边距/圆角/行高，统一 tolerance_css_px）、
 *      必需行文字完整且命中 fixed_inputs、无文字截断（scrollWidth vs clientWidth）、
 *      elementFromPoint 遮挡检查（必需行 + 交互目标）、#card 关键 computed style 存证；
 *   5. 交互合同（点按切换的状态迁移，真实 Input 事件）；像素三分类（EQUAL/NOISE/DIFF）复用
 *      ui_visual_accept 的解码/比对/分类——不另造 PNG/CDP 库。
 *
 * mask 纪律（VIS-05）：mask 只能来自冻结合同的 approved_masks；CLI --mask 点名合同外 mask＝FAIL
 * unapproved_mask_rejected；单 mask >30% 视口或压到必需交互元素＝FAIL mask_too_broad。
 * 身份纪律（VIS-06）：本驱动只渲染 file:// 夹具，拒绝自报 real_host；summary 记录 renderer_kind/
 * browser_version/renderer_generation/candidate_sha/dpr/fixed_inputs/is_real_host_evidence，
 * 配套导出 verifyVisualEvidence 做失败关闭的证据核验（夹具不能冒充 Electron）。
 *
 * 判定 fail-closed：几何/交互/文字/遮挡断言是硬断言；像素 DIFF、合同与 target 哈希不匹配、PNG 解不开＝
 * FAIL 或 UNVERIFIED（都不是通过）。没有 Chrome＝UNVERIFIED 退出码 2（与 ui_visual_accept 同口径）。
 * 这是夹具证据（fixture），不是真实 Electron 证据——真实宿主验收按 specs 04 另行走隔离实例或 BLOCKED_HOST。
 *
 * 用法:
 *   node scripts/aqe_design_accept.cjs --contract <json> [--actual <html>] [--before <html>]
 *     [--only <id1,id2>] [--mask x,y,w,h[:reason] ...] [--renderer-kind fixture|isolated_electron]
 *     [--candidate-sha <sha>] [--renderer-generation <gen>] [--out <目录>] [--calibrate]
 * 输出: <out>/summary.json + summary.md + shots/<scenario>-{target,actual,diff}[-before|-regression-diff].png
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ua = require('./ui_visual_accept.cjs');   // 复用：PNG 解码/编码/比对/分类、CDP connect、Chrome 探测

const MASK_MAX_AREA_RATIO = 0.30;   // VIS-05：单个批准 mask 覆盖视口面积上限

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/* ---------- VIS-04：页面侧一次性度量（几何 + 文字 + 遮挡 + computed style + 交互元素矩形） ---------- */
function buildMeasureExpr(requiredRowIds, interactionSelector) {
  /* 按合同参数化的一次 evaluate（杜绝多往返竞态）。requiredRowIds=合同必需行；interactionSelector=交互目标。 */
  const reqIds = JSON.stringify((requiredRowIds || []).map(String));
  const tSel = JSON.stringify(interactionSelector || '#toggle');
  return `(function () {
  var card = document.querySelector('#card') || document.body.firstElementChild;
  if (!card) return null;
  var cs = getComputedStyle(card), b = card.getBoundingClientRect();
  var REQ = ${reqIds}, TS = ${tSel};
  var rows = {}, rowTexts = {}, clipped = [], occlusions = [], rects = {};
  function clipCheck(e, tag) { if (e.scrollWidth > e.clientWidth + 1) clipped.push({ id: tag, scrollWidth: e.scrollWidth, clientWidth: e.clientWidth }); }
  function occ(e, tag) {
    var r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) { occlusions.push({ target: tag, hit: 'zero-rect' }); return; }
    var x = Math.min(Math.max(r.x + r.width / 2, 0), innerWidth - 1);
    var y = Math.min(Math.max(r.y + r.height / 2, 0), innerHeight - 1);
    var h = document.elementFromPoint(x, y);
    if (!h || !(h === e || e.contains(h))) occlusions.push({ target: tag, hit: h ? String(h.id || h.className || h.tagName).slice(0, 60) : 'none' });
  }
  card.querySelectorAll('.setting-row, [role="group"] > *').forEach(function (e) {
    var r = e.getBoundingClientRect();
    var k = e.id || String(e.className || '').split(' ')[0] || 'row';
    rows[k] = { id: e.id, height: Math.round(r.height * 100) / 100 };
    rects['#' + k] = { x: r.x, y: r.y, width: r.width, height: r.height };
    if (!REQ.length || REQ.indexOf(e.id) !== -1) {
      rowTexts[e.id || k] = String(e.textContent || '').replace(/\\s+/g, ' ').trim();
      clipCheck(e, e.id || k);
      e.querySelectorAll('.label').forEach(function (l) { clipCheck(l, (e.id || k) + ' .label'); });
      occ(e, e.id || k);
    }
  });
  var t = document.querySelector(TS);
  if (t) { var tr = t.getBoundingClientRect(); rects[TS] = { x: tr.x, y: tr.y, width: tr.width, height: tr.height }; occ(t, TS); }
  else { occlusions.push({ target: TS, hit: 'missing' }); }
  var zero = 0;
  card.querySelectorAll('*').forEach(function (e) {
    if (/^(STYLE|SCRIPT|TEMPLATE)$/.test(e.tagName)) return;   // A09a additive：非渲染标签（样式内嵌本浮层的既有约定）不计零矩形
    var r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) zero++; });
  return JSON.stringify({
    viewport: { width: innerWidth, height: innerHeight },
    card: { width: Math.round(b.width * 100) / 100, padding: parseFloat(cs.paddingTop), radius: parseFloat(cs.borderTopLeftRadius) },
    computedStyles: { color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize, borderRadius: cs.borderTopLeftRadius, paddingTop: cs.paddingTop },
    rows: rows, rowTexts: rowTexts, clipped: clipped, occlusions: occlusions, rects: rects,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    zeroRectCount: zero
  });
})()`;
}

function evalCardWidthFormula(f, vpWidth) {
  /* 合同 card_width 公式：min(viewport.width,N)-M → min(vpWidth,N)-M；不匹配返回 null（不计该断言） */
  const m = /^min\(viewport\.width,(\d+)\)-(\d+)$/.exec(String(f).replace(/\s+/g, ''));
  return m ? Math.min(vpWidth || 0, Number(m[1])) - Number(m[2]) : null;
}
function geometryCheck(measure, contract) {
  /* 合同 geometry 段的硬断言。measure 来自页面侧一次 evaluate（杜绝多往返竞态）。
   * 返回断言清单 [{name, ok, detail}]；不抛异常——缺什么记什么。
   * 容差：tolerance_css_px（缺省 1）统一作用于 card_width/card_padding/card_radius/row_min_height。
   * 文字完整/截断/遮挡：真实渲染的度量（MEASURE_EXPR）必带 rowTexts/clipped/occlusions，>0 即红；
   * 极小单测夹具没带这些字段时优雅降级（记 not measured，不红）——真实链路不会被放过。 */
  const g = contract.geometry || {};
  const out = [];
  const tol = typeof g.tolerance_css_px === 'number' ? g.tolerance_css_px : 1;
  const card = measure.card || {};
  const vp = measure.viewport || {};
  // A09a additive：公式字符串真解析（原为 pilot 硬编码 min(460)-24）；min(viewport.width,N)-M 模式，pilot 公式同型等价
  const expectW = typeof g.card_width_css_px === 'string'
    ? evalCardWidthFormula(g.card_width_css_px, vp.width || 0)
    : g.card_width_css_px;
  if (expectW != null) {
    out.push({ name: 'card_width', ok: Math.abs((card.width || 0) - expectW) <= tol,
               detail: `card=${card.width} expect=${expectW} tol=${tol}` });
  }
  if (g.card_padding_css_px != null) {
    out.push({ name: 'card_padding', ok: Math.abs((card.padding || 0) - g.card_padding_css_px) <= tol,
               detail: `got=${card.padding} expect=${g.card_padding_css_px} tol=${tol}` });
  }
  if (g.card_border_radius_css_px != null) {
    out.push({ name: 'card_radius', ok: Math.abs((card.radius || 0) - g.card_border_radius_css_px) <= tol,
               detail: `got=${card.radius} expect=${g.card_border_radius_css_px} tol=${tol}` });
  }
  const rowTexts = measure.rowTexts || null;
  const clipped = measure.clipped || null;
  const occlusions = measure.occlusions || null;
  const fixed = contract.fixed_inputs || {};
  let missingText = 0, fixedMismatch = 0;
  for (const id of g.required_row_ids || []) {
    const row = (measure.rows || {})[id];
    out.push({ name: `row:${id}`, ok: !!row && row.height >= (g.row_min_height_css_px || 0) - tol,
               detail: row ? `h=${row.height} min=${g.row_min_height_css_px} tol=${tol}` : 'missing' });
    if (rowTexts) {
      const text = rowTexts[id];
      const nonEmpty = typeof text === 'string' && text.trim().length > 0;
      const want = fixed[String(id).replace(/^row-/, '')];
      const matchOk = want == null || (typeof text === 'string' && text.includes(want));
      if (!nonEmpty) missingText++;
      if (!matchOk) fixedMismatch++;
      out.push({ name: `text:${id}`, ok: nonEmpty && matchOk,
                 detail: `text="${String(text == null ? '' : text).slice(0, 40)}"` + (want != null ? ` expect~"${want}"` : '') });
    }
  }
  if (rowTexts) {
    out.push({ name: 'text_completeness', ok: missingText === 0 && fixedMismatch === 0,
               detail: `missingText=${missingText} fixedInputMismatch=${fixedMismatch}` });
  } else {
    out.push({ name: 'text_completeness', ok: true, detail: 'rowTexts not measured (unit-fixture compat)' });
  }
  if (clipped) {
    out.push({ name: 'text_clipping', ok: clipped.length === 0,
               detail: `clipped=${clipped.length} ${JSON.stringify(clipped).slice(0, 90)}` });
  } else {
    out.push({ name: 'text_clipping', ok: true, detail: 'clipped not measured (unit-fixture compat)' });
  }
  if (occlusions) {
    out.push({ name: 'occlusion_check', ok: occlusions.length === 0,
               detail: `occluded=${occlusions.length} ${JSON.stringify(occlusions).slice(0, 90)}` });
  } else {
    out.push({ name: 'occlusion_check', ok: true, detail: 'occlusions not measured (unit-fixture compat)' });
  }
  const gotRows = Object.keys(measure.rows || {}).length;
  if (typeof g.required_row_count === 'number') {
    out.push({ name: 'row_count', ok: gotRows === g.required_row_count, detail: `got=${gotRows}` });
  }
  if (g.no_horizontal_overflow) {
    out.push({ name: 'no_h_overflow', ok: measure.horizontalOverflow === false,
               detail: `overflow=${measure.horizontalOverflow}` });
  }
  if (g.visible_nonzero_rects) {
    out.push({ name: 'visible_nonzero', ok: measure.zeroRectCount === 0,
               detail: `zeroRects=${measure.zeroRectCount}` });
  }
  return out;
}

function interactionCheck(steps, contract) {
  /* 合同 interaction[0]：initial → after → second_click 的状态迁移硬断言。 */
  const spec = (contract.interaction || [])[0] || null;
  if (!spec) return [{ name: 'interaction', ok: true, detail: 'contract has none' }];
  const seq = [['initial', spec.initial], ['after', spec.after], ['second_click', spec.second_click]].filter(([, e]) => e);
  return seq.map(([phase, expect]) => {
    const got = steps[phase] || {};
    const ok = Object.entries(expect).every(([k, v]) => String(got[k]) === String(v));
    return { name: `interaction:${phase}`, ok, detail: `got=${JSON.stringify(got)} expect=${JSON.stringify(expect)}` };
  });
}

/* ---------- VIS-05：批准 mask（合同是唯一授权来源） ---------- */
function parseMaskArg(s) {
  /* 'x,y,w,h' 或 'x,y,w,h:reason' → {x,y,width,height,reason}；非法返回 null。 */
  const parts = String(s).split(':');
  const nums = parts[0].split(',').map((v) => Number(v));
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const [x, y, width, height] = nums;
  return { x, y, width, height, reason: parts.slice(1).join(':') || 'unspecified' };
}
function maskKey(m) { return [m.x, m.y, m.width, m.height].join(','); }

function resolveApprovedMasks(contractMasks, cliMaskArgs) {
  /* 冻结合同的 approved_masks 是唯一 mask 授权来源；CLI --mask 只能点名合同里已有的 mask，
   * 点名合同外 mask＝unapproved_mask_rejected（整跑 FAIL，不静默丢弃）。 */
  const approved = (contractMasks || []).slice();
  const violations = [];
  for (const arg of cliMaskArgs || []) {
    const m = parseMaskArg(arg);
    if (!m) { violations.push({ code: 'unapproved_mask_rejected', detail: `mask 参数非法: ${arg}（应为 x,y,w,h[:reason]）` }); continue; }
    if (!approved.some((a) => maskKey(a) === maskKey(m))) {
      violations.push({ code: 'unapproved_mask_rejected', detail: `CLI mask (${maskKey(m)}) 不在冻结合同 approved_masks 里——合同外 mask 一律拒绝` });
    }
  }
  return { masks: approved, violations };
}

function validateMasks(masks, viewport, interactiveRects) {
  /* 结构性拒绝：单 mask 覆盖 >30% 视口、多块累计覆盖 >30% 视口（Q03 m3），或与必需交互元素重叠。 */
  const violations = [];
  const vw = (viewport || [])[0] || 0, vh = (viewport || [])[1] || 0;
  const area = vw * vh;
  let totalArea = 0;
  for (const m of masks || []) {
    const label = `mask(${maskKey(m)}:${m.reason || ''})`;
    const mArea = Math.max(0, m.width) * Math.max(0, m.height);
    totalArea += mArea;
    if (area > 0 && mArea > MASK_MAX_AREA_RATIO * area) {
      violations.push({ code: 'mask_too_broad', detail: `${label} 覆盖 ${(100 * mArea / area).toFixed(1)}% 视口 > 上限 ${MASK_MAX_AREA_RATIO * 100}%` });
    }
    for (const r of interactiveRects || []) {
      if (!r || !(r.width > 0 && r.height > 0)) continue;
      const overlap = m.x < r.x + r.width && r.x < m.x + m.width && m.y < r.y + r.height && r.y < m.y + m.height;
      if (overlap) violations.push({ code: 'mask_too_broad', detail: `${label} 与必需交互元素 ${r.id || '?'} 重叠——mask 不得遮挡关键内容/交互目标` });
    }
  }
  if (area > 0 && (masks || []).length > 1 && totalArea > MASK_MAX_AREA_RATIO * area) {
    violations.push({ code: 'mask_too_broad', detail: `累计 ${(masks || []).length} 块 mask 面积达 ${(100 * totalArea / area).toFixed(1)}% 视口 > 上限 ${MASK_MAX_AREA_RATIO * 100}%` });
  }
  return { ok: violations.length === 0, violations };
}

function diffImagesWithMasks(a, b, masks) {
  /* 在 ua.diffImages 的逐像素口径上叠加批准 mask：严格落在 mask 内的像素豁免（不计 px/max/ge8），
   * mask 外像素照旧严格比对。amp 差异图里 mask 区画成暗蓝（审查可见「这里被豁免」），
   * 未豁免差异仍画红。sizeMismatch 原样透传。 */
  if (!masks || !masks.length) return ua.diffImages(a, b);
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true, px: -1, max: 255, ge8: -1, bbox: null, amp: null };
  const out = Buffer.alloc(a.width * a.height * 4);
  let px = 0, max = 0, ge8 = 0, maskedPx = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < a.data.length; i += 4) {
    const k = i / 4, x = k % a.width, y = (k / a.width) | 0;
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    const masked = masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
    if (masked) { maskedPx++; out[i] = 0; out[i + 1] = 0; out[i + 2] = 96; out[i + 3] = 255; continue; }
    if (d) { px++; if (d > max) max = d; if (d >= 8) ge8++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const v = Math.min(255, d * 8); out[i] = v; out[i + 1] = d ? 40 : 0; out[i + 2] = d ? 40 : 0; out[i + 3] = 255;
  }
  return { sizeMismatch: false, px, max, ge8, maskedPx, bbox: px ? [x0, y0, x1 + 1, y1 + 1] : null, amp: { width: a.width, height: a.height, data: out } };
}

/* ---------- VIS-02：target/actual(/before) 三联比对 + diff PNG 落盘（纯文件操作，可单测） ---------- */
function statsRecord(stats, pngName) {
  if (stats.sizeMismatch) return { error: 'SIZE-MISMATCH' };
  return { verdict: ua.classify(stats), px: stats.px, max: stats.max, ge8: stats.ge8, bbox: stats.bbox || null,
           masked_px: stats.maskedPx || 0, png: pngName || null };
}
function diffScenarioFiles(files) {
  /* files: { target, actual, before?, outDiff, outRegressionDiff?, masks? }
   * stats.amp 存在就写 -diff.png（全同也写，全黑差异图=「比对过且无差异」的凭据）；
   * before 存在时再算 before_vs_actual（回归对照）并写 -regression-diff.png。 */
  const read = (f) => ua.decodePng(fs.readFileSync(f));
  const imgA = read(files.target), imgB = read(files.actual);
  const stats = diffImagesWithMasks(imgA, imgB, files.masks);
  if (stats.amp && files.outDiff) fs.writeFileSync(files.outDiff, ua.encodePng(stats.amp));
  const target_vs_actual = statsRecord(stats, files.outDiff ? path.basename(files.outDiff) : null);
  let before_vs_actual = null;
  if (files.before) {
    const imgC = read(files.before);
    const rs = diffImagesWithMasks(imgC, imgB, files.masks);
    if (rs.amp && files.outRegressionDiff) fs.writeFileSync(files.outRegressionDiff, ua.encodePng(rs.amp));
    before_vs_actual = statsRecord(rs, files.outRegressionDiff ? path.basename(files.outRegressionDiff) : null);
  }
  return { target_vs_actual, before_vs_actual };
}

/* ---------- VIS-03：diff → 场景映射 ---------- */
const DEFAULT_MAPPING_RULES = {
  // 共享/全局：命中即扩大到合同全部场景（spec 05：共享 Token、布局容器、全局 CSS、构建变化扩大影响闭包）
  expanded: [/src\/overlay\/06-/, /(^|\/)tokens?(\/|\.|-|$)/, /(^|\/)ui-design(\/|$)/, /(^|\/)build_overlay\.py$/,
             /pilot-target\.html$/, /pilot-contract\.json$/],
  // 纯非 UI：全路径都落在这里才判 NOT_APPLICABLE
  nonUi: [/(^|\/)docs\//, /\.md$/, /(^|\/)scripts\//, /(^|\/)tests\/test_[^/]*\.py$/],
  // 局部变化：按合同场景属性（theme / 视口宽）挑受影响子集；也支持 { match, scenarios: [id...] }
  targeted: [
    { match: /light/i, theme: 'light' },
    { match: /dark/i, theme: 'dark' },
    { match: /(narrow|320)/i, maxWidth: 400 },
  ],
};
function pathMatches(pattern, p) {
  if (pattern instanceof RegExp) return pattern.test(p);
  return String(p).includes(String(pattern));
}
function selectVisualScenarios(changedPaths, contract, mappingRules) {
  /* 按 diff 路径映射要跑的视觉场景。优先级：expanded(共享→全部) > nonUi(纯非 UI→NOT_APPLICABLE)
   * > targeted(局部→受影响子集) > unknown(未映射→保守扩大到全部)。自定义 mappingRules 按桶覆盖默认。 */
  const rules = mappingRules ? { ...DEFAULT_MAPPING_RULES, ...mappingRules } : DEFAULT_MAPPING_RULES;
  const all = (contract.scenarios || []).map((s) => s.id);
  const paths = (changedPaths || []).map(String);
  const na = (reason) => ({ applicable: false, verdict: 'NOT_APPLICABLE', scope: null, scenarios: [], reason, matched: [] });
  if (!paths.length) return na('no_changed_paths');
  if (!all.length) return na('contract_has_no_scenarios');
  const cls = paths.map((p) => {
    for (const bucket of ['expanded', 'nonUi', 'targeted']) {
      for (const rule of rules[bucket] || []) {
        const pat = (rule && typeof rule === 'object' && !(rule instanceof RegExp)) ? rule.match : rule;
        if (pathMatches(pat, p)) return { path: p, bucket, rule };
      }
    }
    return { path: p, bucket: 'unknown', rule: null };
  });
  const exp = cls.find((c) => c.bucket === 'expanded');
  if (exp) return { applicable: true, verdict: 'APPLICABLE', scope: 'expanded_all', scenarios: all.slice(),
                    reason: `共享/全局变化（${exp.path}）→ 扩大到合同全部 ${all.length} 个场景`, matched: cls };
  const uiPaths = cls.filter((c) => c.bucket !== 'nonUi');
  if (!uiPaths.length) return na('no_ui_paths_changed');
  const unk = cls.find((c) => c.bucket === 'unknown');
  if (unk) return { applicable: true, verdict: 'APPLICABLE', scope: 'conservative_all', scenarios: all.slice(),
                    reason: `未映射路径（${unk.path}）→ 保守扩大到全部 ${all.length} 个场景`, matched: cls };
  const sel = [], why = [];
  for (const c of cls) {
    const rule = c.rule || {};
    const picked = all.filter((id) => {
      const sc = (contract.scenarios || []).find((s) => s.id === id);
      if (Array.isArray(rule.scenarios)) return rule.scenarios.includes(id);
      if (rule.theme != null && sc && sc.theme === rule.theme) return true;
      if (rule.maxWidth != null && sc && Array.isArray(sc.viewport) && sc.viewport[0] <= rule.maxWidth) return true;
      return false;
    });
    for (const id of picked) if (!sel.includes(id)) sel.push(id);
    why.push(`${c.path} → [${picked.join(',')}]`);
  }
  if (!sel.length) return { applicable: true, verdict: 'APPLICABLE', scope: 'conservative_all', scenarios: all.slice(),
                            reason: 'targeted 规则命中但没选中任何场景 → 保守扩大到全部', matched: cls };
  return { applicable: true, verdict: 'APPLICABLE', scope: 'targeted', scenarios: sel,
           reason: `局部变化 → 只跑受影响场景：${why.join('; ')}`, matched: cls };
}

/* ---------- VIS-06：证据身份核验（失败关闭；夹具不能冒充 Electron） ---------- */
function verifyVisualEvidence(report, expected) {
  /* expected: { requireRealHost?, candidateSha?, contractSha?, requireVisionReview?, rendererGeneration? }
   * 返回 { ok, verdict: PASS|FAIL|UNVERIFIED, failures: [{code, verdict, detail}] }。
   * FAIL（硬不符）> UNVERIFIED（证据缺失，无法核验）> PASS。 */
  const failures = [];
  if (expected.requireRealHost && (report.renderer_kind || 'fixture') === 'fixture') {
    failures.push({ code: 'FIXTURE_NOT_REAL_HOST', verdict: 'FAIL',
                    detail: `renderer_kind=${report.renderer_kind || '(缺省=fixture)'}：夹具截图不能冒充 Electron 真实宿主证据` });
  }
  if (expected.candidateSha != null) {
    if (!report.candidate_sha) {
      failures.push({ code: 'STALE_VISUAL_IDENTITY', verdict: 'UNVERIFIED', detail: '报告缺 candidate_sha：无法证明截图属于当前候选（按旧证据处理）' });
    } else if (report.candidate_sha !== expected.candidateSha) {
      failures.push({ code: 'STALE_VISUAL_IDENTITY', verdict: 'FAIL',
                      detail: `candidate_sha=${String(report.candidate_sha).slice(0, 12)} ≠ 期望 ${String(expected.candidateSha).slice(0, 12)}：旧截图/旧构建证据` });
    }
  }
  if (expected.actualSha != null) {
    if (!report.actual_sha256) {
      failures.push({ code: 'STALE_VISUAL_IDENTITY', verdict: 'UNVERIFIED', detail: '报告缺 actual_sha256：无法核验被测页面内容指纹' });
    } else if (report.actual_sha256 !== expected.actualSha) {
      failures.push({ code: 'STALE_VISUAL_IDENTITY', verdict: 'FAIL',
                      detail: `actual_sha256=${String(report.actual_sha256).slice(0, 12)} ≠ 期望 ${String(expected.actualSha).slice(0, 12)}` });
    }
  }
  if (expected.contractSha != null) {
    if (!report.contract_sha256) {
      failures.push({ code: 'CONTRACT_SHA_MISMATCH', verdict: 'UNVERIFIED', detail: '报告缺 contract_sha256：无法核验验收依据的合同版本' });
    } else if (report.contract_sha256 !== expected.contractSha) {
      failures.push({ code: 'CONTRACT_SHA_MISMATCH', verdict: 'FAIL',
                      detail: `contract_sha256=${String(report.contract_sha256).slice(0, 12)} ≠ 期望 ${String(expected.contractSha).slice(0, 12)}：合同版本不符` });
    }
  }
  if (expected.requireVisionReview && (!report.vision_review || report.vision_review.verdict !== 'PASS')) {
    failures.push({ code: 'VISION_UNVERIFIED', verdict: 'UNVERIFIED',
                    detail: '缺独立视觉审查 PASS（待确认不算通过）' });
  }
  if (expected.rendererGeneration != null) {
    if (report.renderer_generation == null) {
      failures.push({ code: 'RENDERER_GENERATION_MISMATCH', verdict: 'UNVERIFIED', detail: '报告缺 renderer_generation：无法核验渲染代次' });
    } else if (String(report.renderer_generation) !== String(expected.rendererGeneration)) {
      failures.push({ code: 'RENDERER_GENERATION_MISMATCH', verdict: 'FAIL',
                      detail: `renderer_generation=${report.renderer_generation} ≠ 期望 ${expected.rendererGeneration}` });
    }
  }
  const verdict = failures.some((f) => f.verdict === 'FAIL') ? 'FAIL' : failures.length ? 'UNVERIFIED' : 'PASS';
  return { ok: verdict === 'PASS', verdict, failures };
}

/* ---------- 渲染 / 交互 / Chrome ---------- */
async function waitReady(expr, timeoutMs, intervalMs, opt) {
  /* ready 钩子的纯轮询逻辑（A09a 续做 additive）：evalFn/时钟/睡眠可注入，单测不起浏览器。
   * expr 在页面内求值，真值=稳态；求值抛错按 false（fail-closed）。到 timeout_ms 仍假 → ready:false。
   * 返回 { ready, waited_ms, expr }；无 nowFn 时 waited_ms 按轮数×interval 计（确定性）。 */
  const o = opt || {};
  const evalFn = o.evalFn || ((e) => { throw new Error('no evalFn'); });
  const sleepFn = o.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const nowFn = o.nowFn;
  const t0 = nowFn ? nowFn() : 0;
  let waited = 0;
  for (;;) {
    let ok = false;
    try { ok = !!(await evalFn(expr)); } catch (e) { ok = false; }
    waited = nowFn ? (nowFn() - t0) : waited + intervalMs;
    if (ok) return { ready: true, waited_ms: waited, expr: String(expr) };
    if (waited >= timeoutMs) return { ready: false, waited_ms: waited, expr: String(expr) };
    await sleepFn(intervalMs);
  }
}
async function renderScenario(c, scenario, htmlUrl, shotFile, measureExpr, ready) {
  /* 按合同场景加载页面并采集（几何 + 截图）。同一场景输入（视口/DPR/主题/初始态）对 target/actual/before 完全一致。 */
  const width = scenario.viewport[0], height = scenario.viewport[1];
  await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scenario.dpr || 1, mobile: false });
  await c.send('Page.enable');
  /* additive（A09a P6）：合同场景带 url_query 时把这些参数原样并进页面 URL（target/actual/before 收同一组输入）；
   * 没有 url_query 的场景（含 pilot 合同）URL 与原行为逐字节一致。 */
  const uq = scenario.url_query && typeof scenario.url_query === 'object' && !Array.isArray(scenario.url_query)
    ? Object.entries(scenario.url_query).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v))).join('&')
    : '';
  const url = htmlUrl + '?theme=' + encodeURIComponent(scenario.theme) + '&open=' + (scenario.open === false ? 'false' : 'true') + (uq ? '&' + uq : '');
  await c.send('Page.navigate', { url });
  await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
  /* ready 钩子（A09a 续做 additive）：合同带 ready 时轮询稳态表达式，缺省行为逐字节不变。 */
  let readyRes = null;
  if (ready && ready.expr) {
    readyRes = await waitReady(ready.expr,
      typeof ready.timeout_ms === 'number' ? ready.timeout_ms : 5000,
      typeof ready.interval_ms === 'number' ? ready.interval_ms : 50,
      { evalFn: (e) => c.evalIn(e) });
  }
  const raw = await c.evalIn(measureExpr || buildMeasureExpr([], null));
  const measure = raw ? JSON.parse(raw) : null;
  if (shotFile) {
    const shot = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  }
  return { measure, ready: readyRes };
}

async function runInteraction(c, htmlUrl, spec, viewport) {
  /* 交互合同：初始态采集 → 真实坐标点击（Input.dispatchMouseEvent，非 JS 直改内部状态）→ 采集 → 再点击 → 采集。 */
  const width = (viewport || [460, 340])[0];
  const state = {};
  const read = () => c.evalIn(`(function () {
    var t = document.querySelector(${JSON.stringify((spec || {}).selector || '#toggle')});
    var p = document.querySelector('#preview') || (t && document.querySelector(t.getAttribute('aria-controls')));
    var vis = p ? !p.hidden && getComputedStyle(p).display !== 'none' : null;
    return JSON.stringify({ 'aria-expanded': t ? t.getAttribute('aria-expanded') : null, preview_visible: vis });
  })()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width, height: (viewport || [460, 340])[1], deviceScaleFactor: 1, mobile: false });
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: htmlUrl + '?open=true' });
  await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
  state.initial = JSON.parse((await read()) || '{}');
  const centerExpr = `(function(){ var t = document.querySelector(${JSON.stringify((spec || {}).selector || '#toggle')});
    if (!t) return null; var b = t.getBoundingClientRect(); return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]); })()`;
  for (const phase of ['after', 'second_click']) {
    // 每次点击前重新定位：切换会改变布局（预览行收起后按钮上移），真实用户点到的是「现在的」按钮
    const center = await c.evalIn(centerExpr);
    if (!center) throw new Error('toggle not found');
    const [cx, cy] = JSON.parse(center);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
    await new Promise((r) => setTimeout(r, 40));
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 80));
    state[phase] = JSON.parse((await read()) || '{}');
  }
  return state;
}

async function launchChrome(chromePath, port, profile) {
  const child = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--window-size=520,420', 'about:blank'],
    { stdio: 'ignore' });
  return child;
}

async function waitForEndpoint(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list.length) return true;
    } catch (e) { /* 还没起来 */ }
    await ua.sleep(250);
  }
  return false;
}

function writeFailure(outDir, reason, extra) {
  /* 合同层拒绝的统一落盘（浏览器未启动也要留机器可读证据）。 */
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({ result: 'FAIL', reason, ...(extra || {}) }, null, 1));
  } catch (e) { /* 目录不可写时以退出码为准 */ }
}

async function main(argv) {
  const opt = { out: path.join(os.tmpdir(), 'aqe-design-' + Date.now()), masks: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--contract') opt.contract = argv[++i];
    else if (argv[i] === '--actual') opt.actual = argv[++i];
    else if (argv[i] === '--before') opt.before = argv[++i];
    else if (argv[i] === '--out') opt.out = argv[++i];
    else if (argv[i] === '--only') opt.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === '--mask') opt.masks.push(argv[++i]);
    else if (argv[i] === '--calibrate') opt.calibrate = true;
    else if (argv[i] === '--renderer-kind') opt.rendererKind = argv[++i];
    else if (argv[i] === '--candidate-sha') opt.candidateSha = argv[++i];
    else if (argv[i] === '--renderer-generation') opt.rendererGeneration = argv[++i];
    else { console.error('未知参数：' + argv[i]); return 2; }
  }
  if (!opt.contract) {
    console.error('用法: --contract <json> [--actual <html>] [--before <html>] [--only id,id] [--mask x,y,w,h[:reason]] [--renderer-kind fixture|isolated_electron] [--candidate-sha <sha>] [--renderer-generation <gen>] [--out <目录>] [--calibrate]');
    return 2;
  }
  // 合同校验先行（fail-fast，不启动任何浏览器）：缺冻结锚/空场景的合同一律拒绝（对抗审查 2026-12-08）
  const contract = JSON.parse(fs.readFileSync(opt.contract, 'utf8'));
  if (!contract.target_sha256) {
    console.log('CONTRACT-NOT-FROZEN 合同缺 target_sha256：没有防漂移锚，拒绝验收（先冻结合同再验收）');
    writeFailure(opt.out, 'contract_not_frozen');
    return 1;
  }
  if (!(contract.scenarios || []).length) {
    console.log('CONTRACT-EMPTY-SCENARIOS 合同没有任何场景：零像素也能「通过」是合同弱化——拒绝验收');
    writeFailure(opt.out, 'contract_empty_scenarios');
    return 1;
  }
  // VIS-06 身份纪律（对抗审查 Q03 M1）：本驱动永远只渲染 file:// 夹具，既不允许自报 real_host，
  // 也不允许自报 isolated_electron（防止无头 Chrome 夹具冒充 Electron 隔离宿主证据）
  const RENDERER_KINDS = ['fixture', 'isolated_electron', 'real_host'];
  opt.rendererKind = opt.rendererKind || 'fixture';
  if (!RENDERER_KINDS.includes(opt.rendererKind)) { console.error('renderer-kind 非法：' + opt.rendererKind + '（可用 ' + RENDERER_KINDS.join('|') + '）'); return 2; }
  if (opt.rendererKind !== 'fixture') {
    console.log(`REAL-HOST-REJECTED 本驱动只渲染 file:// 夹具，自报 ${opt.rendererKind}＝夹具冒充 Electron——拒绝（真实/隔离宿主证据须走 Electron 运行器）`);
    writeFailure(opt.out, 'real_host_not_supported_by_fixture_driver', { rejected_renderer_kind: opt.rendererKind });
    return 1;
  }
  // target 解析 + 冻结哈希核验（VIS-01，浏览器启动前 fail-closed）
  const repoRoot = path.resolve(__dirname, '..');
  const fromRepo = path.resolve(repoRoot, contract.target);
  const fromContract = path.resolve(path.dirname(path.resolve(opt.contract)), contract.target);
  const targetAbs = fs.existsSync(fromRepo) ? fromRepo : fromContract;
  const targetSha = sha256(fs.readFileSync(targetAbs));
  const frozen = contract.target_sha256;
  if (targetSha !== frozen) {
    console.log(`FROZEN-TARGET-MISMATCH 目标 HTML 与合同固化哈希不一致（${targetSha.slice(0, 12)} ≠ ${frozen.slice(0, 12)}）：拒绝验收，先走合同新版本流程`);
    writeFailure(opt.out, 'frozen_target_mismatch', { contract: opt.contract, frozen_target_sha256: frozen, target_sha256: targetSha });
    return 1;
  }
  const actualAbs = opt.actual ? path.resolve(opt.actual) : targetAbs;
  const actualSha = sha256(fs.readFileSync(actualAbs));
  const beforeAbs = opt.before ? path.resolve(opt.before) : null;
  if (opt.before && !fs.existsSync(beforeAbs)) { console.error('--before 文件不存在：' + opt.before); return 2; }
  const beforeSha = beforeAbs ? sha256(fs.readFileSync(beforeAbs)) : null;
  // VIS-05 mask 授权：合同是唯一来源；CLI 只能点名合同内 mask；面积上限按各选中场景视口预检
  const maskRes = resolveApprovedMasks(contract.approved_masks, opt.masks);
  if (maskRes.violations.length) {
    console.log('UNAPPROVED-MASK ' + JSON.stringify(maskRes.violations));
    writeFailure(opt.out, 'unapproved_mask_rejected', { violations: maskRes.violations });
    return 1;
  }
  const masks = maskRes.masks;
  // 场景选择：--only 子集（VIS-03 的输出换算成 ids 传进来即可做定向复验）
  const allIds = contract.scenarios.map((s) => s.id);
  if (opt.only) {
    const unknown = opt.only.filter((id) => !allIds.includes(id));
    if (!opt.only.length || unknown.length) { console.error('--only 里有合同外场景：' + unknown.join(',')); return 2; }
  }
  const selected = opt.only ? contract.scenarios.filter((s) => opt.only.includes(s.id)) : contract.scenarios;
  const areaViolations = [];
  for (const sc of selected) {
    const v = validateMasks(masks, sc.viewport, []);
    areaViolations.push(...v.violations.map((x) => ({ ...x, scenario: sc.id })));
  }
  if (areaViolations.length) {
    console.log('MASK-TOO-BROAD ' + JSON.stringify(areaViolations));
    writeFailure(opt.out, 'mask_too_broad', { violations: areaViolations });
    return 1;
  }
  fs.mkdirSync(opt.out, { recursive: true });
  fs.mkdirSync(path.join(opt.out, 'shots'), { recursive: true });

  const chromePath = ua.defaultChrome();
  if (!fs.existsSync(chromePath)) {
    console.log('NO_CHROME 视觉验收未验证（不是通过）：' + chromePath);
    fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify({ result: 'UNVERIFIED', reason: 'NO_CHROME' }, null, 1));
    return 2;
  }
  const port = 9400 + (process.pid % 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-design-profile-'));
  const chrome = await launchChrome(chromePath, port, profile);
  const report = {
    contract: opt.contract, contract_sha256: sha256(fs.readFileSync(opt.contract)),
    target: targetAbs, target_sha256: targetSha, actual: actualAbs, actual_sha256: actualSha,
    before: beforeAbs ? { path: beforeAbs, sha256: beforeSha } : null,
    frozen_target_sha256: frozen,
    mode: opt.calibrate ? 'calibrate(同版两遍)' : (beforeAbs ? 'target/actual/before(三联+回归对照)' : 'target/actual'),
    // VIS-06 身份元数据
    renderer_kind: opt.rendererKind, renderer_generation: opt.rendererGeneration == null ? null : opt.rendererGeneration,
    candidate_sha: opt.candidateSha || actualSha, candidate_sha_source: opt.candidateSha ? 'cli' : 'actual_content_sha256',
    browser_version: null, dpr: (selected[0] || {}).dpr == null ? null : (selected[0]).dpr,
    fixed_inputs: contract.fixed_inputs || {}, approved_masks: masks, mask_max_area_ratio: MASK_MAX_AREA_RATIO,
    is_real_host_evidence: opt.rendererKind !== 'fixture', vision_review: null,
    selected_scenarios: opt.only || null,
    scenarios: [], geometry: [], interaction: [], mask_violations: [], errors: 0,
  };
  let exit = 0;
  try {
    const ok = await waitForEndpoint(port);
    if (!ok) throw new Error('chrome devtools endpoint not reachable');
    try { report.browser_version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser || null; } catch (e) { report.browser_version = null; }
    const measureExpr = buildMeasureExpr((contract.geometry || {}).required_row_ids, ((contract.interaction || [])[0] || {}).selector);
    const readySpec = contract.ready || null;   // A09a 续做 additive：合同声明的稳态等待钩子（缺省 null=不轮询）
    for (const scenario of selected) {
      const c = await ua.connect(port);
      let errCount = 0;
      c.on((m) => { if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errCount++; });
      try { await c.send('Log.enable'); } catch (e) { /* 旧内核可省 */ }
      try {
        const base = path.join(opt.out, 'shots', scenario.id);
        const targetShot = base + '-target.png';
        await renderScenario(c, scenario, 'file://' + targetAbs, targetShot, measureExpr, readySpec);
        const actualShot = base + '-actual.png';
        const a = await renderScenario(c, scenario, 'file://' + actualAbs, actualShot, measureExpr, readySpec);
        let beforeShot = null;
        if (beforeAbs) { beforeShot = base + '-before.png'; await renderScenario(c, scenario, 'file://' + beforeAbs, beforeShot, measureExpr, readySpec); }
        // VIS-02：三联比对 + diff PNG 落盘（stats.amp 存在就写，不再丢弃）
        let comparison;
        try {
          comparison = diffScenarioFiles({ target: targetShot, actual: actualShot, before: beforeShot,
            outDiff: base + '-diff.png', outRegressionDiff: beforeShot ? base + '-regression-diff.png' : null, masks });
        } catch (e) {
          const err = { error: 'PNG-UNVERIFIED', detail: String(e.message || e).slice(0, 120) };
          comparison = { target_vs_actual: { ...err }, before_vs_actual: beforeShot ? { ...err } : null };
        }
        // VIS-05：mask × 必需交互元素重叠（需要 DOM rects，逐场景判）
        const mv = validateMasks(masks, scenario.viewport,
          Object.entries((a.measure || {}).rects || {}).map(([id, r]) => ({ id, ...r })));
        const geo = geometryCheck(a.measure, contract);
        /* ready 硬断言（A09a 续做 additive，fail-closed）：actual 渲染未到稳态即 FAIL，detail 记等待毫秒与表达式 */
        const rr = a.ready || null;
        if (readySpec && readySpec.expr) {   // 仅声明了 ready 的合同加此硬断言；无 ready 合同行为逐字节不变
          geo.push({ name: 'ready', ok: !!(rr && rr.ready === true),
                     detail: (rr && rr.ready === true ? 'ready' : 'NOT READY') + ' waited=' + (rr ? rr.waited_ms : 'n/a')
                       + 'ms expr=' + (rr ? rr.expr : String(readySpec.expr)) });
        }
        report.scenarios.push({ id: scenario.id, theme: scenario.theme, viewport: scenario.viewport, dpr: scenario.dpr || 1,
                                target_vs_actual: comparison.target_vs_actual,
                                before_vs_actual: comparison.before_vs_actual || undefined,
                                computed_styles: (a.measure || {}).computedStyles || null,
                                mask_violations: mv.violations, geometry: geo, errorsConsole: errCount });
        report.geometry.push(...geo.map((g) => ({ ...g, scenario: scenario.id })));
        report.mask_violations.push(...mv.violations.map((v) => ({ ...v, scenario: scenario.id })));
        report.errors += errCount;
        if (comparison.target_vs_actual.error === 'PNG-UNVERIFIED') exit = Math.max(exit, 2);
      } finally { c.close(); }
    }
    const spec = (contract.interaction || [])[0];
    if (spec) {
      const c = await ua.connect(port);
      try {
        const steps = await runInteraction(c, 'file://' + actualAbs, spec, (selected[0] || {}).viewport);
        report.interaction.push(...interactionCheck(steps, contract));
      } finally { c.close(); }
    }
    const geoFail = report.geometry.some((g) => !g.ok);
    const interFail = report.interaction.some((g) => !g.ok);
    const maskFail = report.mask_violations.length > 0;
    const pixFail = report.scenarios.some((s) => s.target_vs_actual.error === 'PNG-UNVERIFIED' || s.target_vs_actual.error === 'SIZE-MISMATCH'
      || s.target_vs_actual.verdict === 'DIFF');
    const pixUnverifiable = report.scenarios.some((s) => s.target_vs_actual.error);
    // before_vs_actual 是回归对照（spec 05：新增设计不要求与旧版相同），差异只记录供人审，不判红
    report.result = (geoFail || interFail || maskFail || pixFail || report.errors > 0) ? 'FAIL'
      : (pixUnverifiable ? 'UNVERIFIED' : 'PASS');
    exit = report.result === 'PASS' ? 0 : (report.result === 'UNVERIFIED' ? 2 : 1);
    fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify(report, null, 1));
    const cell = (v) => !v ? '-' : v.error ? v.error + (v.detail ? '(' + v.detail + ')' : '') : `${v.verdict} px=${v.px} max=${v.max}`;
    const md = ['# AQE 设计合同验收（' + report.mode + '）', '',
      '- 合同：' + opt.contract + '（sha ' + report.contract_sha256.slice(0, 12) + '）',
      '- target：' + targetAbs + '（sha ' + targetSha.slice(0, 12) + '，与合同固化哈希' + (targetSha === frozen ? '一致' : '不一致') + '）',
      '- actual：' + actualAbs + '（sha ' + actualSha.slice(0, 12) + '）',
      '- before：' + (beforeAbs ? beforeAbs + '（sha ' + beforeSha.slice(0, 12) + '）' : '未提供（无回归对照）'),
      '- 渲染身份：kind=' + report.renderer_kind + ' · browser=' + (report.browser_version || '?') + ' · generation='
        + (report.renderer_generation == null ? '-' : report.renderer_generation) + ' · candidate=' + String(report.candidate_sha).slice(0, 12)
        + (report.is_real_host_evidence ? ' · 真实宿主证据' : ' · 夹具证据（非 Electron）'),
      '- 批准 mask：' + (masks.length ? JSON.stringify(masks) : '无') + '（上限：单 mask ≤ ' + (MASK_MAX_AREA_RATIO * 100) + '% 视口、不得遮交互元素）',
      '- 三向口径：target_vs_actual=设计合规（冻结基准 vs 候选）；before_vs_actual=回归对照（旧版 vs 候选，有意设计变化允许不同，只记录不判红）',
      '- 结论：**' + report.result + '**（几何断言 ' + report.geometry.filter((g) => g.ok).length + '/' + report.geometry.length
        + ' · 交互 ' + report.interaction.filter((g) => g.ok).length + '/' + report.interaction.length
        + ' · 场景 ' + report.scenarios.length + ' · console 错误 ' + report.errors
        + ' · mask 违规 ' + report.mask_violations.length + '）', '',
      '| 场景 | 主题 | 视口 | target_vs_actual | before_vs_actual | mask豁免px | 几何失败 | console |', '|---|---|---|---|---|---|---|---|'];
    for (const s of report.scenarios) {
      const geoBad = s.geometry.filter((g) => !g.ok).map((g) => g.name).join('、') || '-';
      md.push(`| ${s.id} | ${s.theme} | ${s.viewport.join('x')} | ${cell(s.target_vs_actual)} | ${cell(s.before_vs_actual)} | ${s.target_vs_actual.masked_px || 0} | ${geoBad} | ${s.errorsConsole} |`);
    }
    fs.writeFileSync(path.join(opt.out, 'summary.md'), md.join('\n') + '\n');
    console.log('RESULT', report.result, 'geometry', report.geometry.filter((g) => g.ok).length + '/' + report.geometry.length,
      'interaction', report.interaction.filter((g) => g.ok).length + '/' + report.interaction.length,
      'regression', report.scenarios.filter((s) => s.before_vs_actual && !s.before_vs_actual.error && s.before_vs_actual.px > 0).length + ' 场景有回归差异(已记录)',
      '->', opt.out);
  } finally {
    chrome.kill('SIGTERM');
    await ua.sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome 可能重建过 */ }
  }
  return exit;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e && e.stack || e); process.exit(2); });
module.exports = { sha256, geometryCheck, interactionCheck, main, writeFailure,
                   buildMeasureExpr, diffScenarioFiles, diffImagesWithMasks,
                   parseMaskArg, resolveApprovedMasks, validateMasks, MASK_MAX_AREA_RATIO,
                   selectVisualScenarios, DEFAULT_MAPPING_RULES, verifyVisualEvidence, renderScenario, waitReady, evalCardWidthFormula };
