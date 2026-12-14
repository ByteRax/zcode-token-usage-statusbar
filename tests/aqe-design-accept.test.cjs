'use strict';
/* aqe_design_accept 的纯逻辑契约：几何硬断言、交互状态迁移断言、冻结哈希守卫、像素三分类，
 * 以及 VIS-02~06 的扩展面：三联 diff PNG / --before 回归对照、diff→场景映射、批准 mask 纪律、
 * 证据身份核验。除「真渲染三联」一条外不起浏览器——真实渲染走 P6 试点批次
 * （与本仓既有视觉测试同口径：单测只测纯函数；有 Chrome 时补一条端到端真渲染）。 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const accept = require('../scripts/aqe_design_accept.cjs');
const ua = require('../scripts/ui_visual_accept.cjs');

const CONTRACT_PATH = path.join(ROOT, 'tests', 'fixtures', 'aqe-design', 'pilot-contract.json');
const contract = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
const ALL_IDS = contract.scenarios.map((s) => s.id);

/* ---------- 基线（既有测试，保持不动） ---------- */

test('冻结合同与 target HTML 哈希一致：入库后没被漂移', () => {
  const targetBuf = fs.readFileSync(path.join(ROOT, contract.target));
  assert.equal(accept.sha256(targetBuf), contract.target_sha256,
    '合同固化的 target_sha256 必须等于仓库内 target 文件哈希（VIS-01 基准防篡改）');
  assert.equal(contract.schema, 'raxbox.aqe.visual-contract/1');
  assert.ok(contract.fixture_only, '夹具合同必须显式声明不是产品功能');
  assert.ok(Array.isArray(contract.approved_masks) && contract.approved_masks.length === 0,
    '冻结合同时不允许已有任何批准 mask');
});

test('geometryCheck：合同几何逐条硬断言，容差来自合同不来自实现', () => {
  const measure = {
    viewport: { width: 460, height: 340 },
    card: { width: 436, padding: 14, radius: 10 },
    rows: { 'row-weather': { height: 38 }, 'row-scope': { height: 38 }, 'row-refresh': { height: 38 } },
    horizontalOverflow: false, zeroRectCount: 0,
  };
  const checks = accept.geometryCheck(measure, contract);
  const byName = Object.fromEntries(checks.map((c) => [c.name, c]));
  assert.equal(checks.every((c) => c.ok), true, '满足合同的度量全绿：' + JSON.stringify(byName));
  for (const name of ['card_width', 'card_padding', 'card_radius', 'row:row-weather', 'row:row-scope',
    'row:row-refresh', 'row_count', 'no_h_overflow', 'visible_nonzero']) {
    assert.ok(name in byName, '缺断言：' + name);
  }
});

test('geometryCheck：删行/超高卡/横向溢出/零矩形都会红（VIS-04）', () => {
  const bad = {
    viewport: { width: 460, height: 340 },
    card: { width: 436, padding: 23, radius: 10 },   // 内边距漂移（工作包演示变异同款）
    rows: { 'row-weather': { height: 38 }, 'row-scope': { height: 38 } },   // 第三行被删
    horizontalOverflow: true, zeroRectCount: 2,
  };
  const byName = Object.fromEntries(accept.geometryCheck(bad, contract).map((c) => [c.name, c]));
  assert.equal(byName['card_padding'].ok, false);
  assert.equal(byName['row:row-refresh'].ok, false, '被删的必需行必须红');
  assert.equal(byName['row_count'].ok, false);
  assert.equal(byName['no_h_overflow'].ok, false);
  assert.equal(byName['visible_nonzero'].ok, false);
});

test('interactionCheck：initial/after/second_click 状态迁移逐键相等（VIS-02/QA-02）', () => {
  const spec = contract.interaction[0];
  const good = { initial: spec.initial, after: spec.after, second_click: spec.second_click };
  assert.equal(accept.interactionCheck(good, contract).every((c) => c.ok), true);
  const stale = { initial: spec.initial, after: { ...spec.after, 'aria-expanded': 'true' }, second_click: spec.second_click };
  const res = accept.interactionCheck(stale, contract);
  assert.equal(res.some((c) => c.name === 'interaction:after' && !c.ok), true, '切换后状态没变=交互缺陷，必须红');
});

test('像素三分类沿用 ui_visual_accept：EQUAL/NOISE/DIFF 阈值不另设', () => {
  const img = { width: 4, height: 4, data: Buffer.alloc(4 * 4 * 4, 120) };
  assert.equal(ua.classify(ua.diffImages(img, img)), 'EQUAL');
  const other = { width: 4, height: 4, data: Buffer.from(img.data) };
  other.data[0] = 122;   // 通道差 2 ≤ 噪声底
  assert.equal(ua.classify(ua.diffImages(img, other)), 'NOISE');
  other.data[0] = 250;
  assert.equal(ua.classify(ua.diffImages(img, other)), 'DIFF');
  assert.equal(ua.classify(ua.diffImages(img, { width: 3, height: 4, data: Buffer.alloc(3 * 4 * 4) })), 'DIFF',
    '尺寸不一致＝DIFF（不是 UNVERIFIED，由驱动器单列 PNG-UNVERIFIED）');
});

test('connect/sleep 从 ui_visual_accept 可复用（不另造 CDP 库的证据）', () => {
  assert.equal(typeof ua.connect, 'function');
  assert.equal(typeof ua.sleep, 'function');
  assert.equal(typeof accept.main, 'function');
});

test('合同校验先行：缺冻结锚/零场景的合同在浏览器启动前拒绝（对抗审查 2026-12-08 修复钉）', async () => {
  const base = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
  base.target = path.join(ROOT, contract.target);   // 绝对路径（合同目录解析兜底也指向真文件）

  const noFrozen = JSON.parse(JSON.stringify(base));
  delete noFrozen.target_sha256;
  const p1 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-c-')), 'c.json');
  fs.writeFileSync(p1, JSON.stringify(noFrozen));
  const out1 = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-o-'));
  const code1 = await accept.main(['--contract', p1, '--out', out1]);
  assert.equal(code1, 1, '缺 target_sha256：FAIL 退出码 1');
  const r1 = JSON.parse(fs.readFileSync(path.join(out1, 'summary.json'), 'utf8'));
  assert.equal(r1.reason, 'contract_not_frozen');

  const empty = JSON.parse(JSON.stringify(base));
  empty.scenarios = [];
  const p2 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-c-')), 'c.json');
  fs.writeFileSync(p2, JSON.stringify(empty));
  const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-o-'));
  const code2 = await accept.main(['--contract', p2, '--out', out2]);
  assert.equal(code2, 1, '零场景：FAIL 退出码 1（零像素不得假过）');
  const r2 = JSON.parse(fs.readFileSync(path.join(out2, 'summary.json'), 'utf8'));
  assert.equal(r2.reason, 'contract_empty_scenarios');
});

/* ---------- VIS-01：冻结基准防篡改 ---------- */

test('VIS-01：候选改写合同里的 target_sha256（篡改基准）→ main 浏览器启动前拒绝', async () => {
  const base = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
  base.target = path.join(ROOT, contract.target);
  base.target_sha256 = 'f'.repeat(64);   // 伪造冻结锚
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-vis01-'));
  const p = path.join(dir, 'c.json');
  fs.writeFileSync(p, JSON.stringify(base));
  const out = path.join(dir, 'out');
  const code = await accept.main(['--contract', p, '--out', out]);
  assert.equal(code, 1, '篡改冻结锚必须 FAIL 退出码 1');
  const r = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(r.reason, 'frozen_target_mismatch');
  assert.equal(r.target_sha256, accept.sha256(fs.readFileSync(path.join(ROOT, contract.target))),
    '报告要记录真实文件哈希，证明拒绝是因为对不上伪造锚');
  assert.equal(fs.existsSync(path.join(out, 'shots')), false, '拒绝发生在一开始：不产任何截图证据');
});

/* ---------- VIS-02：三联 diff PNG 与 --before 回归对照（纯文件层） ---------- */

test('VIS-02：diffScenarioFiles 落 -diff.png / -regression-diff.png 且统计正确（stats.amp 不再丢弃）', () => {
  const mk = () => ({ width: 20, height: 10, data: Buffer.alloc(20 * 10 * 4, 100) });
  const A = mk();
  const B = mk();
  for (let y = 0; y < 4; y++) for (let x = 16; x < 20; x++) { const o = (y * 20 + x) * 4; B.data[o] = 200; B.data[o + 1] = 200; B.data[o + 2] = 200; }   // 右上角 4x4=16px
  const C = mk();
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const o = (y * 20 + x) * 4; C.data[o] = 10; C.data[o + 1] = 10; C.data[o + 2] = 10; }   // 左上角（旧版差异在另一角）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-vis02-'));
  const fA = path.join(dir, 'a.png'), fB = path.join(dir, 'b.png'), fC = path.join(dir, 'c.png');
  fs.writeFileSync(fA, ua.encodePng(A)); fs.writeFileSync(fB, ua.encodePng(B)); fs.writeFileSync(fC, ua.encodePng(C));
  const outDiff = path.join(dir, 's-diff.png'), outReg = path.join(dir, 's-regression-diff.png');
  const r = accept.diffScenarioFiles({ target: fA, actual: fB, before: fC, outDiff, outRegressionDiff: outReg });
  assert.equal(r.target_vs_actual.verdict, 'DIFF');
  assert.equal(r.target_vs_actual.px, 16);
  assert.equal(r.target_vs_actual.max, 100);
  assert.ok(fs.existsSync(outDiff), 'target_vs_actual 的 amp 必须落盘 -diff.png');
  assert.equal(r.before_vs_actual.px, 32, 'before(C) vs actual(B)：两角都不同，回归对照也要算');
  assert.ok(fs.existsSync(outReg), '-regression-diff.png 必须落盘');
  // 全同：EQUAL 且 diff png 仍写出（全黑差异图=「比对过且无差异」的凭据）
  const r2 = accept.diffScenarioFiles({ target: fA, actual: fA, outDiff: path.join(dir, 'eq-diff.png') });
  assert.equal(r2.target_vs_actual.verdict, 'EQUAL');
  assert.equal(r2.target_vs_actual.px, 0);
  assert.ok(fs.existsSync(path.join(dir, 'eq-diff.png')));
  assert.equal(r2.before_vs_actual, null, '没给 before 就没有回归对照字段');
});

/* ---------- VIS-03：diff → 场景映射 ---------- */

test('VIS-03：局部样式变化 → 只跑受影响场景（targeted，带原因）', () => {
  const r = accept.selectVisualScenarios(['src/overlay/07-light-theme.css'], contract);
  assert.equal(r.applicable, true);
  assert.equal(r.verdict, 'APPLICABLE');
  assert.equal(r.scope, 'targeted');
  assert.deepEqual(r.scenarios, ['AQE-PILOT-LIGHT']);
  assert.ok(r.reason.includes('AQE-PILOT-LIGHT'), '选择原因要落到场景：' + r.reason);
  assert.ok(r.reason.length > 10, 'reason 必须是显式原因');
});

test('VIS-03：共享 token / 构建脚本 / golden target 变化 → 扩大到合同全部场景（expanded_all）', () => {
  for (const p of ['src/overlay/06-tokens.css', 'design/tokens.css', 'scripts/build_overlay.py',
                   'tests/fixtures/aqe-design/pilot-target.html']) {
    const r = accept.selectVisualScenarios([p], contract);
    assert.equal(r.applicable, true, p);
    assert.equal(r.scope, 'expanded_all', p);
    assert.deepEqual(r.scenarios, ALL_IDS, p);
    assert.ok(r.reason.length > 10, p + '：' + r.reason);
  }
});

test('VIS-03：纯后端/文档/测试路径 → NOT_APPLICABLE（no_ui_paths_changed）', () => {
  for (const p of ['scripts/check_runtime.py', 'docs/guide.md', 'tests/test_overlay.py']) {
    const r = accept.selectVisualScenarios([p], contract);
    assert.equal(r.applicable, false, p);
    assert.equal(r.verdict, 'NOT_APPLICABLE', p);
    assert.deepEqual(r.scenarios, [], p);
    assert.equal(r.reason, 'no_ui_paths_changed', p);
  }
});

test('VIS-03：未知/未映射路径 → 保守扩大到全部（conservative_all）', () => {
  const r = accept.selectVisualScenarios(['src/overlay/99-mystery.css'], contract);
  assert.equal(r.applicable, true);
  assert.equal(r.scope, 'conservative_all');
  assert.deepEqual(r.scenarios, ALL_IDS);
  assert.ok(r.reason.includes('99-mystery.css'), '原因要点名未知路径：' + r.reason);
});

test('VIS-03：混合 diff 按 UI 影响取并集口径（文档+共享token=扩大；纯文档=不适用）', () => {
  const r = accept.selectVisualScenarios(['docs/guide.md', 'src/overlay/06-tokens.css'], contract);
  assert.equal(r.scope, 'expanded_all', '共享变化压过纯文档');
  const r2 = accept.selectVisualScenarios(['docs/guide.md', 'scripts/check_runtime.py'], contract);
  assert.equal(r2.verdict, 'NOT_APPLICABLE', '全部是非 UI 路径才判不适用');
  const r3 = accept.selectVisualScenarios([], contract);
  assert.equal(r3.applicable, false, '空 diff 没有视觉义务');
});

test('VIS-03：自定义 mappingRules 覆盖默认桶（显式 scenario 列表）', () => {
  const r = accept.selectVisualScenarios(['src/overlay/07-weather-row.css'], contract,
    { targeted: [{ match: 'weather', scenarios: ['AQE-PILOT-DARK', 'AQE-PILOT-NARROW'] }] });
  assert.equal(r.scope, 'targeted');
  assert.deepEqual(r.scenarios, ['AQE-PILOT-DARK', 'AQE-PILOT-NARROW']);
  const r2 = accept.selectVisualScenarios(['src/overlay/07-weather-row.css'], contract,
    { targeted: [{ match: 'weather', scenarios: ['NO-SUCH-ID'] }] });
  assert.equal(r2.scope, 'conservative_all', 'targeted 规则选中 0 个场景时保守扩大，绝不静默跑空');
});

/* ---------- VIS-04：几何容差 / 文字完整 / 截断 / 遮挡 ---------- */

const GOOD_ROWS = { 'row-weather': { height: 38 }, 'row-scope': { height: 38 }, 'row-refresh': { height: 38 } };
const GOOD_CARD = { width: 436, padding: 14, radius: 10 };
const GOOD_TEXTS = { 'row-weather': '天气类型 小雨', 'row-scope': '作用范围 局部', 'row-refresh': '刷新方式 手动' };
const baseMeasure = () => ({ viewport: { width: 460, height: 340 }, card: { ...GOOD_CARD }, rows: JSON.parse(JSON.stringify(GOOD_ROWS)),
  horizontalOverflow: false, zeroRectCount: 0 });

test('VIS-04：tolerance_css_px 统一作用于宽/内边距/圆角/行高', () => {
  const okM = baseMeasure();
  okM.card = { width: 436.9, padding: 14.8, radius: 10.9 };   // 全部在 ±1 容差内
  okM.rows['row-weather'] = { height: 37.2 };                 // 行高允许贴着 min-tol
  const ok = Object.fromEntries(accept.geometryCheck(okM, contract).map((c) => [c.name, c]));
  for (const n of ['card_width', 'card_padding', 'card_radius', 'row:row-weather']) {
    assert.equal(ok[n].ok, true, n + ' 在容差内应绿：' + JSON.stringify(ok[n]));
  }
  const badM = baseMeasure();
  badM.card = { width: 438.5, padding: 16, radius: 12 };      // 全部超容差
  badM.rows['row-weather'] = { height: 35 };
  const bad = Object.fromEntries(accept.geometryCheck(badM, contract).map((c) => [c.name, c]));
  for (const n of ['card_width', 'card_padding', 'card_radius', 'row:row-weather']) {
    assert.equal(bad[n].ok, false, n + ' 超容差必须红：' + JSON.stringify(bad[n]));
  }
});

test('VIS-04：必需行文字缺失 / 与 fixed_inputs 不符 / 文字截断是硬断言', () => {
  const good = accept.geometryCheck({ ...baseMeasure(), rowTexts: GOOD_TEXTS, clipped: [], occlusions: [] }, contract);
  assert.equal(good.every((c) => c.ok), true, '完整文字全绿：' + JSON.stringify(good.filter((c) => !c.ok)));
  assert.ok(good.find((c) => c.name === 'text_completeness'), '必须有 text_completeness 断言');

  const empty = accept.geometryCheck({ ...baseMeasure(), rowTexts: { ...GOOD_TEXTS, 'row-scope': '   ' }, clipped: [], occlusions: [] }, contract);
  assert.equal(empty.find((c) => c.name === 'text_completeness').ok, false, '空白文字=缺失，必须红');

  const wrong = accept.geometryCheck({ ...baseMeasure(), rowTexts: { ...GOOD_TEXTS, 'row-weather': '天气类型 晴天' }, clipped: [], occlusions: [] }, contract);
  assert.equal(wrong.find((c) => c.name === 'text:row-weather').ok, false, 'fixed_inputs 值不符必须红');
  assert.equal(wrong.find((c) => c.name === 'text_completeness').ok, false);

  const clipped = accept.geometryCheck({ ...baseMeasure(), rowTexts: GOOD_TEXTS,
    clipped: [{ id: 'row-scope', scrollWidth: 120, clientWidth: 80 }], occlusions: [] }, contract);
  assert.equal(clipped.find((c) => c.name === 'text_clipping').ok, false, 'scrollWidth > clientWidth+1 = 截断，必须红');
});

test('VIS-04：遮挡（elementFromPoint 命中不是目标自身/内部）是硬断言', () => {
  const occ = accept.geometryCheck({ ...baseMeasure(), rowTexts: GOOD_TEXTS, clipped: [],
    occlusions: [{ target: 'row-scope', hit: 'div.mask-overlay' }] }, contract);
  const check = occ.find((c) => c.name === 'occlusion_check');
  assert.equal(check.ok, false, 'occluded > 0 必须红');
  assert.ok(check.detail.includes('mask-overlay'), 'detail 要定位遮挡者');
  const clean = accept.geometryCheck({ ...baseMeasure(), rowTexts: GOOD_TEXTS, clipped: [], occlusions: [] }, contract);
  assert.equal(clean.find((c) => c.name === 'occlusion_check').ok, true, 'occluded = 0 绿');
});

test('VIS-04：极小单测夹具缺 rowTexts/clipped/occlusions 时优雅降级（真实链路必带，不被放过）', () => {
  const minimal = baseMeasure();   // 没有 rowTexts/clipped/occlusions 字段
  const checks = accept.geometryCheck(minimal, contract);
  assert.equal(checks.every((c) => c.ok), true, '缺字段不误伤既有最小夹具');
  for (const n of ['text_completeness', 'text_clipping', 'occlusion_check']) {
    const c = checks.find((x) => x.name === n);
    assert.ok(c, '断言仍要在场：' + n);
    assert.ok(/not measured/.test(c.detail), n + ' 降级必须显式标注 not measured：' + c.detail);
  }
});

/* ---------- VIS-05：批准 mask 纪律 ---------- */

test('VIS-05：批准 mask 内像素豁免，mask 外照旧严格比对（复用 ua.classify 阈值）', () => {
  const mk = () => ({ width: 40, height: 20, data: Buffer.alloc(40 * 20 * 4, 100) });
  const A = mk();
  const B = mk();   // 差异只在 mask 区内（5..8 × 5..8，共 16px）
  for (let y = 5; y < 9; y++) for (let x = 5; x < 9; x++) { const o = (y * 40 + x) * 4; B.data[o] = 250; B.data[o + 1] = 250; B.data[o + 2] = 250; }
  const masks = [{ x: 0, y: 0, width: 10, height: 10, reason: 'unit-dynamic' }];
  const masked = accept.diffImagesWithMasks(A, B, masks);
  assert.equal(masked.px, 0, 'mask 内差异不计入 px');
  assert.equal(masked.maskedPx, 100, '被豁免的像素数要如实记录');
  assert.equal(ua.classify(masked), 'EQUAL', '豁免后无差异=EQUAL（阈值仍来自 ua.classify）');
  const raw = ua.diffImages(A, B);
  assert.equal(raw.px, 16, '对照组：无 mask 时同一差异被抓');
  // mask 外差异必须被抓
  const C = mk();
  { const o = (15 * 40 + 30) * 4; C.data[o] = 250; C.data[o + 1] = 0; C.data[o + 2] = 0; }
  const m2 = accept.diffImagesWithMasks(A, C, masks);
  assert.equal(m2.px, 1);
  assert.equal(m2.max, 150);
  assert.equal(ua.classify(m2), 'DIFF', 'mask 外差异照旧 DIFF');
  assert.ok(m2.amp, 'amp 差异图仍要产出（供 -diff.png 落盘）');
});

test('VIS-05：parseMaskArg / resolveApprovedMasks（合同是唯一授权来源）', () => {
  const m = accept.parseMaskArg('4,8,20,10:clock');
  assert.deepEqual({ x: m.x, y: m.y, width: m.width, height: m.height }, { x: 4, y: 8, width: 20, height: 10 });
  assert.equal(m.reason, 'clock');
  assert.equal(accept.parseMaskArg('bad,input'), null, '非法参数要被识别');

  const v = accept.resolveApprovedMasks(contract.approved_masks, ['4,4,4,4:clock']);   // 冻结合同 approved_masks=[]
  assert.equal(v.masks.length, 0);
  assert.ok(v.violations.some((x) => x.code === 'unapproved_mask_rejected'), '合同外 mask 必须被点名拒绝');

  const ok = accept.resolveApprovedMasks([{ x: 0, y: 0, width: 4, height: 4, reason: 'ok' }], ['0,0,4,4:ok']);
  assert.equal(ok.violations.length, 0, '点名合同内 mask 放行');
  assert.equal(ok.masks.length, 1);
});

test('VIS-05：过宽 mask（>30% 视口）与遮交互元素的 mask 一律 mask_too_broad', () => {
  const broad = accept.validateMasks([{ x: 0, y: 0, width: 300, height: 300, reason: 'too-big' }], [460, 340], []);
  assert.equal(broad.ok, false);
  assert.ok(broad.violations.some((x) => x.code === 'mask_too_broad' && /视口/.test(x.detail)));
  const onToggle = accept.validateMasks([{ x: 300, y: 250, width: 40, height: 40, reason: 'covers-toggle' }],
    [460, 340], [{ id: '#toggle', x: 310, y: 260, width: 20, height: 20 }]);
  assert.equal(onToggle.ok, false, '压到交互目标的 mask 必须拒');
  assert.ok(onToggle.violations.every((x) => x.code === 'mask_too_broad'));
  assert.ok(onToggle.violations[0].detail.includes('#toggle'), 'detail 要点名被遮的交互元素');
  const fine = accept.validateMasks([{ x: 0, y: 0, width: 8, height: 8, reason: 'corner' }],
    [460, 340], [{ id: '#toggle', x: 310, y: 260, width: 20, height: 20 }]);
  assert.equal(fine.ok, true, '小角落 mask 合法');
});

test('VIS-05：CLI 注入合同外 mask → main 浏览器启动前 FAIL unapproved_mask_rejected', async () => {
  const base = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
  base.target = path.join(ROOT, contract.target);   // 合同本身合法，问题只在 mask
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-vis05-'));
  const p = path.join(dir, 'c.json');
  fs.writeFileSync(p, JSON.stringify(base));
  const out = path.join(dir, 'out');
  const code = await accept.main(['--contract', p, '--out', out, '--mask', '0,0,50,20:clock']);
  assert.equal(code, 1, '合同外 mask 必须 FAIL');
  const r = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(r.reason, 'unapproved_mask_rejected');
  assert.ok(Array.isArray(r.violations) && r.violations.length >= 1);
  assert.equal(fs.existsSync(path.join(out, 'shots')), false, '拒绝发生在一开始：不产任何截图证据');
});

/* ---------- VIS-06：证据身份核验 ---------- */

const GOOD_REPORT = { renderer_kind: 'isolated_electron', candidate_sha: 'cafe01', contract_sha256: 'contract01',
  renderer_generation: 'g7', vision_review: { verdict: 'PASS', reviewer: 'vision-agent' }, result: 'PASS' };

test('VIS-06：夹具截图不能冒充 Electron（FIXTURE_NOT_REAL_HOST，fail-closed）', () => {
  const r = accept.verifyVisualEvidence({ ...GOOD_REPORT, renderer_kind: 'fixture' }, { requireRealHost: true });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, 'FAIL');
  assert.ok(r.failures.some((f) => f.code === 'FIXTURE_NOT_REAL_HOST'));
  // renderer_kind 缺失也按 fixture 处理（fail-closed）
  const r2 = accept.verifyVisualEvidence({}, { requireRealHost: true });
  assert.ok(r2.failures.some((f) => f.code === 'FIXTURE_NOT_REAL_HOST'));
});

test('VIS-06：旧截图 / 旧构建（candidate_sha 不符或缺失）→ STALE_VISUAL_IDENTITY', () => {
  const stale = accept.verifyVisualEvidence({ ...GOOD_REPORT }, { candidateSha: 'deadbeef' });
  assert.equal(stale.verdict, 'FAIL');
  assert.ok(stale.failures.some((f) => f.code === 'STALE_VISUAL_IDENTITY'));
  const missing = accept.verifyVisualEvidence({ ...GOOD_REPORT, candidate_sha: null }, { candidateSha: 'cafe01' });
  assert.equal(missing.verdict, 'UNVERIFIED', '身份缺失=无法核验，也不是通过');
  assert.ok(missing.failures.some((f) => f.code === 'STALE_VISUAL_IDENTITY'));
  const match = accept.verifyVisualEvidence({ ...GOOD_REPORT }, { candidateSha: 'cafe01' });
  assert.equal(match.verdict, 'PASS');
});

test('VIS-06：合同版本不符 / 渲染代次不符 / 缺视觉审查 → 全部拒绝', () => {
  const wrongContract = accept.verifyVisualEvidence({ ...GOOD_REPORT }, { contractSha: 'other-contract' });
  assert.equal(wrongContract.verdict, 'FAIL');
  assert.ok(wrongContract.failures.some((f) => f.code === 'CONTRACT_SHA_MISMATCH'));

  const wrongGen = accept.verifyVisualEvidence({ ...GOOD_REPORT }, { rendererGeneration: 'g8' });
  assert.equal(wrongGen.verdict, 'FAIL');
  assert.ok(wrongGen.failures.some((f) => f.code === 'RENDERER_GENERATION_MISMATCH'));
  const missingGen = accept.verifyVisualEvidence({ ...GOOD_REPORT, renderer_generation: null }, { rendererGeneration: 'g7' });
  assert.equal(missingGen.verdict, 'UNVERIFIED');

  const noVision = accept.verifyVisualEvidence({ ...GOOD_REPORT, vision_review: null }, { requireVisionReview: true });
  assert.equal(noVision.verdict, 'UNVERIFIED');
  assert.ok(noVision.failures.some((f) => f.code === 'VISION_UNVERIFIED'));
  const badVision = accept.verifyVisualEvidence({ ...GOOD_REPORT, vision_review: { verdict: 'FAIL' } }, { requireVisionReview: true });
  assert.equal(badVision.verdict, 'UNVERIFIED', '审查 FAIL≠PASS，不签');
  const pendingVision = accept.verifyVisualEvidence({ ...GOOD_REPORT, vision_review: { verdict: 'PENDING' } }, { requireVisionReview: true });
  assert.equal(pendingVision.verdict, 'UNVERIFIED', '待确认不算通过');
});

test('VIS-06：身份全对 → PASS；FAIL 优先于 UNVERIFIED；驱动器拒绝自报 real_host', async () => {
  const good = accept.verifyVisualEvidence({ ...GOOD_REPORT },
    { candidateSha: 'cafe01', contractSha: 'contract01', rendererGeneration: 'g7', requireVisionReview: true });
  assert.equal(good.verdict, 'PASS');
  assert.deepEqual(good.failures, []);
  const both = accept.verifyVisualEvidence({ ...GOOD_REPORT, renderer_kind: 'fixture', vision_review: null }, { requireRealHost: true, requireVisionReview: true });
  assert.equal(both.verdict, 'FAIL', '硬不符压过证据缺失');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-vis06-'));
  const out = path.join(dir, 'out');
  const code = await accept.main(['--contract', CONTRACT_PATH, '--out', out, '--renderer-kind', 'real_host']);
  assert.equal(code, 1, '本驱动只渲染 file:// 夹具，自报 real_host＝冒充，必须拒绝');
  const r = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(r.reason, 'real_host_not_supported_by_fixture_driver');
});

/* ---------- VIS-02/04/06 端到端（有本机 Chrome 才跑；只渲染冻结夹具到临时目录） ---------- */

const CHROME = ua.defaultChrome();
test('VIS-02/04/06：真渲染三联 + --before 回归 + --only + 身份元数据 + 批准 mask', { skip: fs.existsSync(CHROME) ? false : '本机无 Chrome' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-live-'));
  // 旧版（before）= 冻结 target 的有意设计变化（徽章换色），用于验证回归对照被记录而不判红
  const targetHtml = fs.readFileSync(path.join(ROOT, contract.target), 'utf8');
  const variantHtml = targetHtml.replace('.badge{color:var(--accent)', '.badge{color:#c0392b');
  assert.notEqual(variantHtml, targetHtml, '变异必须生效');
  const variantPath = path.join(dir, 'variant.html');
  fs.writeFileSync(variantPath, variantHtml);
  // 合同副本：批准一个 8x8 角落 mask（冻结合同本身不动）
  const liveContract = JSON.parse(JSON.stringify(contract));
  liveContract.target = path.join(ROOT, contract.target);
  liveContract.approved_masks = [{ x: 0, y: 0, width: 8, height: 8, reason: 'unit-test-corner' }];
  const contractPath = path.join(dir, 'live-contract.json');
  fs.writeFileSync(contractPath, JSON.stringify(liveContract));
  const out = path.join(dir, 'out');
  const code = await accept.main(['--contract', contractPath, '--out', out,
    '--only', 'AQE-PILOT-DARK', '--before', variantPath,
    '--mask', '0,0,8,8:unit-test-corner',
    '--renderer-kind', 'fixture', '--candidate-sha', 'deadbeefcafe1234', '--renderer-generation', 'g-42']);
  assert.equal(code, 0, '冻结基准自检（actual=target）应 PASS：退出码 ' + code + '，summary=' +
    (() => { try { return fs.readFileSync(path.join(out, 'summary.json'), 'utf8').slice(0, 600); } catch (e) { return '(无)'; } })());
  const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  // 三联 + 回归产物齐全
  const shot = (n) => path.join(out, 'shots', 'AQE-PILOT-DARK-' + n + '.png');
  for (const n of ['target', 'actual', 'diff', 'before', 'regression-diff']) {
    assert.ok(fs.existsSync(shot(n)) && fs.statSync(shot(n)).size > 0, '缺产物：' + n);
  }
  // VIS-02：target/actual 与 before/actual 明确分列；同版自检像素不判 DIFF；回归差异只记录不判红
  const sc = summary.scenarios[0];
  assert.notEqual(sc.target_vs_actual.verdict, 'DIFF');
  assert.ok(sc.target_vs_actual.png && /-diff\.png$/.test(sc.target_vs_actual.png));
  assert.equal(sc.before_vs_actual.verdict, 'DIFF', '旧版徽章换色 → 回归对照应看到差异');
  assert.ok(sc.before_vs_actual.px > 0);
  assert.ok(/-regression-diff\.png$/.test(sc.before_vs_actual.png));
  assert.equal(summary.result, 'PASS', '回归对照 DIFF 不判红（有意设计变化允许不同）');
  assert.ok(fs.readFileSync(path.join(out, 'summary.md'), 'utf8').includes('target_vs_actual'));
  assert.ok(fs.readFileSync(path.join(out, 'summary.md'), 'utf8').includes('before_vs_actual'));
  // VIS-04：真实 DOM 度量下文字/遮挡/截断/几何全绿，computed style 存证
  assert.equal(summary.geometry.every((g) => g.ok), true, '几何+文字+遮挡全绿：' +
    JSON.stringify(summary.geometry.filter((g) => !g.ok)));
  assert.ok(sc.computed_styles && sc.computed_styles.fontSize && sc.computed_styles.backgroundColor,
    '#card 关键 computed style 要存证');
  assert.equal(sc.mask_violations.length, 0);
  // VIS-05：批准 mask 生效记录
  assert.equal(summary.approved_masks.length, 1);
  assert.equal(summary.approved_masks[0].reason, 'unit-test-corner');
  // VIS-06：身份元数据 + verifyVisualEvidence 闭环
  assert.equal(summary.renderer_kind, 'fixture');
  assert.equal(summary.is_real_host_evidence, false);
  assert.ok(typeof summary.browser_version === 'string' && summary.browser_version.length > 0, 'browser_version 来自 /json/version');
  assert.equal(summary.candidate_sha, 'deadbeefcafe1234');
  assert.equal(summary.candidate_sha_source, 'cli');
  assert.equal(summary.renderer_generation, 'g-42');
  assert.equal(summary.dpr, 1);
  assert.deepEqual(summary.fixed_inputs, contract.fixed_inputs);
  assert.deepEqual(summary.selected_scenarios, ['AQE-PILOT-DARK']);
  const contractSha = accept.sha256(fs.readFileSync(contractPath));
  const good = accept.verifyVisualEvidence(summary, { candidateSha: 'deadbeefcafe1234', contractSha, rendererGeneration: 'g-42' });
  assert.equal(good.verdict, 'PASS', JSON.stringify(good.failures));
  const stale = accept.verifyVisualEvidence(summary, { candidateSha: 'old-shot' });
  assert.equal(stale.verdict, 'FAIL');
  assert.ok(stale.failures.some((f) => f.code === 'STALE_VISUAL_IDENTITY'));
  const notHost = accept.verifyVisualEvidence(summary, { requireRealHost: true });
  assert.ok(notHost.failures.some((f) => f.code === 'FIXTURE_NOT_REAL_HOST'), '夹具证据换 real host 口径必须被拒');
  const badActual = accept.verifyVisualEvidence(summary, { actualSha: '0'.repeat(64) });
  assert.equal(badActual.verdict, 'FAIL', 'actualSha 不匹配必须被拒（Q03 m2）');
});

test('Q03 对抗修复锁回归：夹具驱动拒 isolated_electron、累计 mask 面积超 30% 拒', async () => {
  const os = require('node:os');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-q03-'));
  const code = await accept.main(['--contract', CONTRACT_PATH, '--renderer-kind', 'isolated_electron', '--out', out]);
  assert.equal(code, 1, '夹具驱动自报 isolated_electron 必须 FAIL（Q03 M1）');
  const rep = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(rep.reason, 'real_host_not_supported_by_fixture_driver');
  assert.equal(rep.rejected_renderer_kind, 'isolated_electron');
  // 多块各 20% 视口的 mask 累计 40% > 30% 上限 → mask_too_broad（Q03 m3）
  const multi = accept.validateMasks([
    { x: 0, y: 0, width: 100, height: 20, reason: 'm1' },
    { x: 0, y: 30, width: 100, height: 20, reason: 'm2' },
  ], [100, 100], []);
  assert.equal(multi.ok, false, '多块累计超 30% 必须拒绝');
  assert.ok(multi.violations.some((v) => v.code === 'mask_too_broad'));
});

/* ---------- A09a P6 additive：renderScenario 把合同场景 url_query 并进页面 URL（纯逻辑，不起浏览器） ---------- */

test('renderScenario url_query：无该字段时 URL 与缺省行为逐字节一致，有该字段时参数原样并入', async () => {
  const seen = [];
  const fakeC = {
    send: async (method, params) => { if (method === 'Page.navigate') seen.push(params.url); return {}; },
    evalIn: async () => JSON.stringify({ viewport: { width: 470, height: 660 }, card: {}, rows: {}, rowTexts: {}, clipped: [], occlusions: [], rects: {}, horizontalOverflow: false, zeroRectCount: 0 }),
  };
  const measure = accept.buildMeasureExpr([], null);
  const plain = { id: 's1', viewport: [470, 660], dpr: 1, theme: 'dark' };
  await accept.renderScenario(fakeC, plain, 'file:///t.html', null, measure);
  assert.equal(seen[0], 'file:///t.html?theme=dark&open=true', '缺省 URL 逐字节不变');
  const withQ = { id: 's2', viewport: [470, 660], dpr: 1, theme: 'dark',
                  url_query: { fixture: '1', scenario: 'glm', theme: 'dark', period: 'fiveHour' } };
  await accept.renderScenario(fakeC, withQ, 'file:///t.html', null, measure);
  assert.equal(seen[1], 'file:///t.html?theme=dark&open=true&fixture=1&scenario=glm&theme=dark&period=fiveHour',
    'url_query 参数按序并入（target/actual/before 收同一组输入）');
  const encoded = { id: 's3', viewport: [470, 660], dpr: 1, theme: 'light', url_query: { ov: 'file:///a b/open-mu.js', calib: '1' } };
  await accept.renderScenario(fakeC, encoded, 'file:///t.html', null, measure);
  assert.equal(seen[2], 'file:///t.html?theme=light&open=true&ov=file%3A%2F%2F%2Fa%20b%2Fopen-mu.js&calib=1',
    '值经 encodeURIComponent，空格/冒号不破坏 URL');
  const openFalse = { id: 's4', viewport: [470, 660], dpr: 1, theme: 'dark', open: false };
  await accept.renderScenario(fakeC, openFalse, 'file:///t.html', null, measure);
  assert.equal(seen[3], 'file:///t.html?theme=dark&open=false', 'open=false 语义保持');
});

/* ---------- A09a 续做 additive：ready 稳态等待钩子（纯逻辑，evalFn/时钟/睡眠可注入） ---------- */

test('waitReady：首轮即真/第 N 轮才真/超时为假/抛错按假/无 ready 不轮询', async () => {
  const noopSleep = async () => {};
  // 首轮即真
  const r1 = await accept.waitReady('1', 5000, 50, { evalFn: async () => 1, sleepFn: noopSleep });
  assert.equal(r1.ready, true);
  assert.equal(r1.waited_ms, 50);
  // 第 N 轮才真（第 3 轮）
  const seq = [false, false, 7];
  let i = 0;
  const r2 = await accept.waitReady('x', 5000, 50, { evalFn: async () => seq[i++], sleepFn: noopSleep });
  assert.equal(r2.ready, true);
  assert.equal(r2.waited_ms, 150);
  // 超时为假（fail-closed）
  const r3 = await accept.waitReady('x', 100, 50, { evalFn: async () => false, sleepFn: noopSleep });
  assert.equal(r3.ready, false);
  assert.equal(r3.waited_ms, 100);
  // 表达式抛错按假
  const r4 = await accept.waitReady('x', 100, 50, { evalFn: async () => { throw new Error('page gone'); }, sleepFn: noopSleep });
  assert.equal(r4.ready, false);
  // 可注入时钟：waited_ms 来自 nowFn
  let t = 0;
  const r5 = await accept.waitReady('x', 1000, 50, { evalFn: async () => t >= 120, sleepFn: async (ms) => { t += ms; }, nowFn: () => t });
  assert.equal(r5.ready, true);
  assert.equal(r5.waited_ms, 150);
  // 无 ready 字段：renderScenario 不轮询（fake 连接计数 Page.navigate 后的 evalIn 次数恒为 1）
  const seen = [];
  const fakeC = {
    send: async (m, p2) => { if (m === 'Page.navigate') seen.push(p2.url); return {}; },
    evalIn: async (e) => { seen.push('eval'); return JSON.stringify({ viewport: {}, card: {}, rows: {}, rowTexts: {}, clipped: [], occlusions: [], rects: {}, horizontalOverflow: false, zeroRectCount: 0 }); },
  };
  await accept.renderScenario(fakeC, { id: 's5', viewport: [470, 660], dpr: 1, theme: 'dark' }, 'file:///t.html', null, accept.buildMeasureExpr([], null), undefined);
  assert.equal(seen.filter((x) => x === 'eval').length, 2, '无 ready 字段不轮询（仅 load 等待+度量各 1 次，行为逐字节不变）');
  // 有 ready：load 后按 interval 轮询表达式
  let n = 0;
  const fakeC2 = { send: fakeC.send, evalIn: async (e) => { seen.push('eval'); if (e === 'READY_EXPR') return ++n >= 2 ? 'ok' : ''; return JSON.stringify({}); } };
  const out = await accept.renderScenario(fakeC2, { id: 's6', viewport: [470, 660], dpr: 1, theme: 'dark' }, 'file:///t.html', null, accept.buildMeasureExpr([], null), { expr: 'READY_EXPR', timeout_ms: 100, interval_ms: 10 });
  assert.equal(out.ready.ready, true, 'ready 钩子返回真');
  assert.ok(seen.filter((x) => x === 'eval').length >= 4, 'ready 轮询发生');
});

/* ---------- A09a 第三处 additive：zeroRect 跳过非渲染标签 + card_width 公式真解析 ---------- */

test('buildMeasureExpr：STYLE 不计零矩形、真正零尺寸 DIV 仍计（vm 桩执行真实表达式）', async () => {
  const vm = require('node:vm');
  const expr = accept.buildMeasureExpr([], null);
  const mkRect = (w, h) => ({ x: 0, y: 0, width: w, height: h, left: 0, top: 0, right: w, bottom: h });
  const mk = (tag, w, h, cls) => ({
    tagName: tag, id: cls || '', className: cls || '',
    getBoundingClientRect: () => mkRect(w, h),
    scrollWidth: Math.max(w, 1), clientWidth: Math.max(w, 1),
    textContent: 'x', querySelectorAll: () => [],
    contains: () => true,
  });
  const card = {
    getBoundingClientRect: () => mkRect(450, 500),
    id: 'card', className: 'tip',
    paddingTop: '14', borderTopLeftRadius: '10',
    querySelector: () => null,   // 无交互目标 → occlusions 记 missing（本用例不判遮挡）
    querySelectorAll: (sel) => sel === '*' ? [mk('STYLE', 0, 0, ''), mk('DIV', 0, 0, 'qt-zero'), mk('DIV', 10, 10, 'qt-ok')] : [],
    style: '',
  };
  const sandbox = {
    document: {
      querySelector: (s) => s === '#card' ? card : null,
      documentElement: { scrollWidth: 470, clientWidth: 470 },
      elementFromPoint: () => card,
    },
    getComputedStyle: () => ({ paddingTop: '14', borderTopLeftRadius: '10', color: '', backgroundColor: '', fontSize: '', display: 'block' }),
    innerWidth: 470, innerHeight: 660, JSON,
  };
  const measure = JSON.parse(vm.runInNewContext(expr, sandbox));
  assert.equal(measure.zeroRectCount, 1, 'STYLE 跳过、零尺寸 DIV 计 1');
  const bad = { viewport: { width: 470, height: 660 }, card: {}, rows: {}, horizontalOverflow: false, zeroRectCount: 2 };
  const byName = Object.fromEntries(accept.geometryCheck(bad, { geometry: { visible_nonzero_rects: true } }).map((c) => [c.name, c]));
  assert.equal(byName['visible_nonzero'].ok, false, '零矩形>0 仍红（口径只豁免非渲染标签）');
});

test('evalCardWidthFormula：min(viewport.width,N)-M 真解析（pilot 同型等价、quota 466-16）', () => {
  assert.equal(accept.evalCardWidthFormula('min(viewport.width,460)-24', 470), 436, 'pilot 公式与原硬编码等价');
  assert.equal(accept.evalCardWidthFormula('min(viewport.width,466)-16', 470), 450, '470 视口 → 450');
  assert.equal(accept.evalCardWidthFormula('min(viewport.width,466)-16', 320), 304, '320 视口 → 304（vw−2×8）');
  assert.equal(accept.evalCardWidthFormula('min( viewport.width, 466 ) - 16', 320), 304, '容忍空格');
  assert.equal(accept.evalCardWidthFormula('garbage', 470), null, '不匹配返回 null');
});
