'use strict';
/* tests/community-icons.test.cjs —— 内联图标工具（src/community-view/25-util.js 的 zcIcon／ZC_ICON_PATHS）
 * 离线回归。夹具：vm 只装 25-util 分片，配两种假 document——带 createElementNS 的（浏览器路径）和不带的
 * （既有整页夹具的口径）。覆盖：浏览器路径建出的 svg／path 结构与固定表现属性、形状表逐名可解析
 * （命令白名单、每个子形状以 M 起、无空段）、必备名字在场、字形回退（无 createElementNS／名字不在
 * 表里／不传字形）、静态守卫（分片零连续协议字面量与零 svg 起始标签）。断言全部对实际值。 */

const assert = require('node:assert/strict');
const test = require('node:test').test;
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'community-view', '25-util.js'), 'utf8');

/* ---------- 夹具 ---------- */
class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.textContent = ''; this.className = ''; }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'class') this.className = String(value); }
  appendChild(child) { this.children.push(child); return child; }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; }
  get firstChild() { return this.children[0] || null; }
}
function makeDoc(withNs) {
  const doc = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => { const n = new Node('#text'); n.textContent = String(text); return n; }
  };
  if (withNs) doc.createElementNS = (namespace, tag) => { const n = new Node(tag); n.namespaceURI = namespace; return n; };
  return doc;
}
function load(doc) {
  const window = {};
  const sandbox = { window, document: doc, console: { log() {}, warn() {}, error() {} } };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'community-icons-fixtures.js' });
  return { zcIcon: sandbox.zcIcon, paths: sandbox.ZC_ICON_PATHS, ns: sandbox.ZC_SVG_NS };
}

/* 顶栏、公告、状态视图与搜索要用的名字：缺席即图标退成空字形，这里钉住。
 * 2026-12-29 跨路契约 12 补缺（IMP-B）：bubbles／chevron-up／copy／spark／pin／smile-plus／
 * comment／back／detach 为对照参考 CL L1674–1778 后本表真缺的形状（路径数据照参考抄录）；
 * 契约名单的其余名字已由现表键覆盖：external／chevron-down／quote／play／pause／check／
 * alert／help／plus／layers＝同名在表，issueOpen／issueClosed／prOpen／prMerged／dotRing＝
 * issue-open／issue-closed／pr-open／pr-merged／dot-ring（键名随本表小写连字符惯例），
 * x＝close（参考的 x 为填充变体，本表统一描边）。 */
const REQUIRED = ['plus', 'search', 'refresh', 'settings', 'star', 'mine', 'info', 'external', 'close',
  'inbox', 'alert', 'clock', 'chevron-down', 'arrow-left', 'bubble', 'send', 'pause', 'play', 'eye', 'trash', 'user', 'link', 'check',
  'bubbles', 'chevron-up', 'copy', 'spark', 'pin', 'smile-plus', 'comment', 'back', 'detach'];
const PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.\s,-]+$/;

test('浏览器路径：建 svg／path，固定表现属性齐备，调用方类名与 zc-icon 并列，aria-hidden', () => {
  const { zcIcon, ns } = load(makeDoc(true));
  const svg = zcIcon('star', 'zc-chrome-ico', '★');
  assert.equal(svg.tag, 'svg');
  assert.equal(svg.namespaceURI, ns);
  assert.equal(svg.attrs['viewBox'], '0 0 24 24');
  assert.equal(svg.attrs.fill, 'none');
  assert.equal(svg.attrs.stroke, 'currentColor');
  assert.equal(svg.attrs['stroke-width'], '1.7');
  assert.equal(svg.attrs['stroke-linecap'], 'round');
  assert.equal(svg.attrs['stroke-linejoin'], 'round');
  assert.equal(svg.attrs['aria-hidden'], 'true');
  assert.equal(svg.attrs.focusable, 'false');
  assert.match(svg.attrs.width, /^[\d.]+em$/);
  assert.match(svg.attrs.height, /^[\d.]+em$/);
  assert.equal(svg.className, 'zc-icon zc-chrome-ico');
  assert.equal(svg.children.length, 1);
  assert.equal(svg.children[0].tag, 'path');
  assert.equal(svg.children[0].namespaceURI, ns);
  assert.equal(svg.children[0].attrs.d, 'M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.9z');
  assert.equal(svg.textContent, '', '图标节点不带文字');
});

test('不传附加类名时类名只有 zc-icon；多子形状按 | 拆成等量的 path', () => {
  const { zcIcon, paths } = load(makeDoc(true));
  const plain = zcIcon('plus');
  assert.equal(plain.className, 'zc-icon');
  const multi = zcIcon('settings', 'x');
  assert.equal(multi.children.length, paths.settings.split('|').length);
  assert.deepEqual(multi.children.map((p) => p.attrs.d), paths.settings.split('|'));
});

test('形状表逐名可解析：必备名字在场、命令白名单、每个子形状以 M 起、无空段', () => {
  const { zcIcon, paths } = load(makeDoc(true));
  const names = Object.keys(paths);
  for (const name of REQUIRED) assert.ok(names.includes(name), '必备图标在场：' + name);
  for (const name of names) {
    assert.match(name, /^[a-z][a-z0-9-]*$/, '名字是小写连字符：' + name);
    const svg = zcIcon(name, 'probe');
    assert.equal(svg.tag, 'svg', name + ' 走浏览器路径');
    const parts = paths[name].split('|');
    assert.equal(svg.children.length, parts.length, name + ' 子形状数');
    for (const d of parts) {
      assert.ok(d.length > 0, name + ' 无空段');
      assert.ok(PATH_RE.test(d), name + ' 只用命令白名单：' + d);
      assert.ok(/^M/.test(d), name + ' 每个子形状以 M 起：' + d);
      assert.ok(!/NaN|Infinity/.test(d), name + ' 无非有限数');
    }
  }
});

test('字形回退：无 createElementNS、名字不在表里、名字为空——都返回带字形文字的 aria-hidden 跨度', () => {
  const noNs = load(makeDoc(false));
  const a = noNs.zcIcon('star', 'zc-chrome-ico', '★');
  assert.equal(a.tag, 'span');
  assert.equal(a.className, 'zc-icon zc-chrome-ico zc-icon-glyph');
  assert.equal(a.attrs['aria-hidden'], 'true');
  assert.equal(a.textContent, '★');

  const withNs = load(makeDoc(true));
  const b = withNs.zcIcon('no-such-icon', 'k', '?');
  assert.equal(b.tag, 'span');
  assert.equal(b.textContent, '?');
  const c = withNs.zcIcon(undefined, null, '◎');
  assert.equal(c.tag, 'span');
  assert.equal(c.className, 'zc-icon zc-icon-glyph');
  assert.equal(c.textContent, '◎');
  const d = withNs.zcIcon('star', 'k');
  assert.equal(d.tag, 'svg', '名字在表里且不传字形仍走浏览器路径');
});

test('静态守卫：分片零连续协议字面量、零 svg 起始标签、零 innerHTML，命名空间运行期拼装', () => {
  assert.ok(!SRC.includes('http://'), '无 http:// 字面量');
  assert.ok(!SRC.includes('https://'), '无 https:// 字面量');
  assert.ok(!/<svg/i.test(SRC), '无 svg 起始标签字面量');
  assert.ok(!/\.innerHTML\s*=/.test(SRC), '不走 innerHTML');
  assert.ok(SRC.includes('"http" + "://" + "www.w3.org/2000/svg"'), '命名空间运行期拼装');
  const { ns } = load(makeDoc(true));
  assert.equal(ns, 'http' + '://' + 'www.w3.org/2000/svg');
});
