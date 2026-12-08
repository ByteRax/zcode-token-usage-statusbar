'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

/* issue #549 登记库：
 * - 分片数据卫生：key kebab 唯一、emoji 无控制符、tag/属性白名单、P0 必备键在库；
 * - 渲染端与主进程校验集逐键一致（D008：不复制漂移白名单，一致性测试锁定）；
 * - 查找/搜索/校验/字形构建行为（emoji textContent、lucide createElementNS、非法值 null）。 */

const SRC = readOverlayPart('05-project-icons-registry.js');
const INJECT = readOverlaySource('domain-project-icons.cjs');   // 主进程校验集随存储实现迁进了主进程业务域

function evalRegistry(sandboxExtra) {
  const sandbox = Object.assign({
    document: undefined,
    JSON, Math, Date, RegExp, Object, Array, String, Number, Boolean,
  }, sandboxExtra || {});
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: '05-project-icons-registry.js' });
  return sandbox;
}

/* —— 数据卫生（直读源码里的两份数据行，锁提交进仓库的常量本身） —— */
function dataOf() {
  const ml = SRC.match(/var ZU_PICO_LUCIDE = (\[.*?\]);/s);
  const me = SRC.match(/var ZU_PICO_EMOJI = (\[.*?\]);/s);
  assert.ok(ml && me, '登记库数据行必须在场');
  return { lucide: JSON.parse(ml[1]), emoji: JSON.parse(me[1]) };
}
const KEYS_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const TAGS = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse']);
const ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'fill']);
const REQUIRED = ['rocket', 'activity', 'code', 'terminal', 'git-branch', 'database', 'bot', 'brain', 'compass', 'palette', 'folder'];
const REQUIRED_EMOJI = ['🚀', '🎨', '🧭', '🧑‍💻', '🇨🇳', '1️⃣', '👍🏽', '❤️'];

test('registry data hygiene: kebab keys unique, P0 coverage, tags/attrs whitelisted', () => {
  const { lucide, emoji } = dataOf();
  assert.ok(lucide.length >= 150, `lucide 数量 ${lucide.length} 应 ≥150`);
  assert.ok(emoji.length >= 150, `emoji 数量 ${emoji.length} 应 ≥150`);
  const keys = new Set();
  for (const it of lucide) {
    assert.ok(KEYS_RE.test(it.k), `key 非 kebab: ${it.k}`);
    assert.ok(!keys.has(it.k), `key 重复: ${it.k}`);
    keys.add(it.k);
    assert.ok(Array.isArray(it.el) && it.el.length, `${it.k} 无几何`);
    for (const el of it.el) {
      assert.ok(TAGS.has(el.t), `${it.k} 非法 tag ${el.t}`);
      for (const ak of Object.keys(el)) {
        if (ak === 't') continue;
        assert.ok(ATTRS.has(ak), `${it.k} 非法属性 ${ak}`);
        assert.ok(!CTRL_RE.test(String(el[ak])), `${it.k} 属性值含控制符`);
      }
    }
  }
  for (const k of REQUIRED) assert.ok(keys.has(k), `缺 P0 必备 lucide: ${k}`);
  const vals = new Set();
  for (const it of emoji) {
    assert.ok(it.v && !CTRL_RE.test(it.v), `emoji 值异常: ${JSON.stringify(it.v)}`);
    assert.ok(!vals.has(it.v), `emoji 重复: ${it.v}`);
    vals.add(it.v);
  }
  for (const v of REQUIRED_EMOJI) assert.ok(vals.has(v), `缺必备 emoji: ${v}`);
  // 复杂序列类别在场：旗帜、keycap、ZWJ、肤色、VS16
  assert.ok(emoji.filter((i) => /\uD83C[\uDDEE-\uDFFF]/.test(i.v) && i.v.length >= 4).length >= 10, '旗帜序列不足');
  assert.ok(emoji.filter((i) => /[\u0023\u002a\u0030-\u0039]\uFE0F\u20E3/.test(i.v)).length >= 10, 'keycap 不足');
  assert.ok(emoji.filter((i) => i.v.indexOf('\u200D') >= 0).length >= 8, 'ZWJ 序列不足');
  assert.ok(emoji.filter((i) => /[\uDFFB-\uDFFF]/.test(i.v) && i.v.indexOf('\u200D') < 0).length >= 4, '肤色修饰不足');
  assert.ok(emoji.filter((i) => i.v.indexOf('\uFE0F') >= 0 && i.v.indexOf('\u20E3') < 0).length >= 20, 'VS16 序列不足');
});

test('D008 consistency: renderer registry sets equal main-process validation sets', () => {
  const { lucide, emoji } = dataOf();
  const mk = INJECT.match(/const ZUPICO_ICON_KEYS = new Set\((\[.*?\])\);/s);
  const mv = INJECT.match(/const ZUPICO_EMOJI_VALUES = new Set\((\[.*?\])\);/s);
  assert.ok(mk && mv, '主进程校验集行必须在场（生成段勿手改）');
  const mainKeys = new Set(JSON.parse(mk[1]));
  const mainVals = new Set(JSON.parse(mv[1]));
  const shardKeys = new Set(lucide.map((i) => i.k));
  const shardVals = new Set(emoji.map((i) => i.v));
  assert.equal(mainKeys.size, shardKeys.size, 'lucide 键集大小不一致（漂移）');
  assert.equal(mainVals.size, shardVals.size, 'emoji 值集大小不一致（漂移）');
  for (const k of shardKeys) assert.ok(mainKeys.has(k), `主进程缺 lucide key: ${k}`);
  for (const v of shardVals) assert.ok(mainVals.has(v), `主进程缺 emoji 值: ${JSON.stringify(v)}`);
  // 主进程集合里也不允许多出登记库没有的键（双向锁定）
  for (const k of mainKeys) assert.ok(shardKeys.has(k), `主进程多出 lucide key: ${k}`);
  for (const v of mainVals) assert.ok(shardVals.has(v), `主进程多出 emoji 值: ${JSON.stringify(v)}`);
});

test('zuPicoParseValue/ValidateValue: whitelist exact match, prefix and junk rejected', () => {
  const sb = evalRegistry();
  assert.equal(sb.zuPicoValidateValue('lucide:rocket'), true);
  assert.equal(sb.zuPicoValidateValue('lucide:activity'), true);
  assert.equal(sb.zuPicoValidateValue('lucide:ROCKET'), false, '大写拒绝');
  assert.equal(sb.zuPicoValidateValue('lucide:'), false);
  assert.equal(sb.zuPicoValidateValue('lucide:not-in-registry'), false);
  assert.equal(sb.zuPicoValidateValue('lucide:rocket-x'), false, '未登记键拒绝');
  assert.equal(sb.zuPicoValidateValue('<svg onload=1>'), false, 'HTML 拒绝');
  assert.equal(sb.zuPicoValidateValue('javascript:alert(1)'), false);
  assert.equal(sb.zuPicoValidateValue('lucide:__proto__'), false, '污染键拒绝');
  assert.equal(sb.zuPicoValidateValue('lucide:constructor'), false, 'constructor 拒绝');
  assert.equal(sb.zuPicoValidateValue(''), false);
  assert.equal(sb.zuPicoValidateValue(null), false);
  assert.equal(sb.zuPicoValidateValue('x'.repeat(257)), false, '超长拒绝');
  assert.equal(sb.zuPicoValidateValue('🚀'), true, '登记内 emoji 接受');
  assert.equal(sb.zuPicoValidateValue('🧑‍💻'), true, 'ZWJ 序列接受');
  assert.equal(sb.zuPicoValidateValue('a🚀'), false, '混入普通文字拒绝');
  assert.equal(sb.zuPicoValidateValue('🚀\u0000'), false, '控制符拒绝');
  const parsed = sb.zuPicoParseValue('lucide:rocket');
  assert.equal(parsed.kind, 'lucide');
  assert.ok(parsed.entry && parsed.entry.k === 'rocket');
  assert.equal(sb.zuPicoParseValue('🚀').kind, 'emoji');
});

test('zuPicoSearch: zh/en/keyword/value, case-insensitive, empty = all', () => {
  const sb = evalRegistry();
  const all = sb.zuPicoSearch('lucide', '');
  const allE = sb.zuPicoSearch('emoji', '');
  assert.equal(all.length, dataOf().lucide.length);
  assert.equal(allE.length, dataOf().emoji.length);
  assert.ok(sb.zuPicoSearch('lucide', 'rocket').some((i) => i.k === 'rocket'));
  assert.ok(sb.zuPicoSearch('lucide', 'ROCKET').some((i) => i.k === 'rocket'), '大小写不敏感');
  assert.ok(sb.zuPicoSearch('lucide', '发射').length >= 0); // 关键词不强制存在，只验证不抛错
  assert.ok(sb.zuPicoSearch('emoji', '🚀').some((i) => i.v === '🚀'), '原串可搜');
  assert.equal(sb.zuPicoSearch('emoji', '  ').length, allE.length, '空白查询=全部');
  assert.equal(sb.zuPicoSearch('lucide', 'zzzznotfound').length, 0);
});

test('registry completeness: every registered lucide key renders a glyph and validates', () => {
  const created = [];
  function makeNode(ns, tag) {
    const node = { ns: ns || null, tag, attrs: {}, children: [], textContent: '' };
    created.push(node);
    node.setAttribute = (k, v) => { node.attrs[k] = String(v); };
    node.appendChild = (c) => node.children.push(c);
    return node;
  }
  const sb = evalRegistry({
    document: {
      createElement: () => makeNode(null, 'span'),
      createElementNS: (ns, tag) => makeNode(ns, tag),
    },
  });
  const { lucide } = dataOf();
  let rendered = 0;
  for (const it of lucide) {
    const g = sb.zuPicoGlyphEl('lucide:' + it.k);
    assert.ok(g, `登记库图标必须可渲染: ${it.k}（属性白名单或数据被改坏时在此暴露）`);
    rendered++;
  }
  assert.equal(rendered, lucide.length);
  assert.equal(sb.zuPicoValidateValue('lucide:' + lucide[0].k), true);
});

test('zuPicoGlyphEl: emoji textContent, lucide createElementNS safe attrs, invalid null', () => {
  const created = [];
  function makeNode(ns, tag) {
    const node = { ns: ns || null, tag, attrs: {}, children: [], textContent: '' };
    created.push(node);
    node.setAttribute = (k, v) => { node.attrs[k] = String(v); };
    node.appendChild = (c) => node.children.push(c);
    return node;
  }
  const sb = evalRegistry({
    document: {
      createElement: () => makeNode(null, 'span'),
      createElementNS: (ns, tag) => makeNode(ns, tag),
    },
  });
  const emoji = sb.zuPicoGlyphEl('🚀');
  assert.ok(emoji);
  assert.equal(emoji.textContent, '🚀', 'emoji 必须 textContent');
  assert.equal(emoji.attrs['aria-hidden'], 'true');
  const svg = sb.zuPicoGlyphEl('lucide:rocket');
  assert.ok(svg);
  assert.equal(svg.attrs.viewBox, '0 0 24 24');
  assert.equal(svg.attrs.stroke, 'currentColor');
  assert.ok(svg.children.length > 0, 'lucide path 必须在场');
  assert.equal(svg.children[0].ns, 'http://www.w3.org/2000/svg');
  // 登记库出现未知属性名 → 整个字形拒绝（数据被改坏时的防线）
  const bad = JSON.parse(JSON.stringify(dataOf().lucide.find((i) => i.k === 'rocket')));
  bad.el.push({ t: 'path', d: 'M0 0', onpointerover: 'x' });
  sb.ZU_PICO_LUCIDE.push(bad);
  sb.zuPicoLucideMap = null;   // 失效缓存重建
  assert.equal(sb.zuPicoGlyphEl('lucide:rocket'), null, '未知属性名拒绝整个字形');
  assert.equal(sb.zuPicoGlyphEl('not-a-value'), null);
});
