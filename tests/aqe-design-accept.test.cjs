'use strict';
/* aqe_design_accept 的纯逻辑契约：几何硬断言、交互状态迁移断言、冻结哈希守卫、像素三分类。
 * 不起浏览器——真实渲染走 P6 试点批次（与本仓既有视觉测试同口径：单测只测纯函数）。 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const accept = require('../scripts/aqe_design_accept.cjs');
const ua = require('../scripts/ui_visual_accept.cjs');

const CONTRACT_PATH = path.join(ROOT, 'tests', 'fixtures', 'aqe-design', 'pilot-contract.json');
const contract = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));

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
  const os = require('node:os');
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
