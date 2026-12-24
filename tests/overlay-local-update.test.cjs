'use strict';
/* 全面热更新 3.0 · 渲染端就地更新入口（specs/hot-update-3.md §5.1；规格 S5「代码变更局部 prepare→恢复状态→挂载验证→切换→回收」
 * 里「颜色走变量」的那一类）。整份装载 00-ui-a 分片（Token／图标注册表与样式表生成，顶层零副作用），在假 document 上驱动
 * zuUiApplyLocal：
 * - 只差 Token／图标数据的发布：注册表原地换新（对象引用不变）、样式表重写、页面摘要换成目标、不碰任何实例；
 * - 起点摘要对不上、形状不对、图标内容不安全：拒绝且一字不改；
 * - 新样式文本解析不出预期条数：不切换；切换后读回不对：按前值回滚；临时样式表无论成败都摘掉；
 * - 仓库现有的注册表数据本身必须过得了形状校验（否则真实发布永远走不了就地更新）。
 * 页面里的结果对象出自另一个 realm：断言逐字段比，不用 deepEqual。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '00-ui-a-tokens-and-icons.js'), 'utf8');
const BASE = 'a'.repeat(64), TARGET = 'b'.repeat(64);
const DECL_RE = /--zu-ui-[A-Za-z0-9_-]+:/g;   // 样式表里声明的自定义属性

class Element {
  constructor() { this.className = ''; this.__t = ''; this.parentNode = null; }
  get textContent() { return this.__t; }
  set textContent(v) { this.__t = String(v); }
  setAttribute() { } getAttribute() { return null; } remove() { if (this.parentNode) this.parentNode.removeChild(this); }
}
/* 假样式引擎：style.length ＝ 该样式表文本里的声明条数（真浏览器里就是这个数）；用例可以让 window.__decl 改写它
 * （返回数字＝读到的条数，返回 null＝照默认算）。 */
function engine(h) {
  const decl = (el) => (el.__t.match(DECL_RE) || []).length;
  h.document.createElement = (tag) => {
    const el = new Element(); el.tag = tag;
    Object.defineProperty(el, 'sheet', { get: () => ({ cssRules: [{ style: { get length() { const d = h.window.__decl ? h.window.__decl(el) : null; return d == null ? decl(el) : d; } } }] }) });
    return el;
  };
}
function harness(withEngine = true) {
  const styles = [];   // document.head 里的节点，按挂载顺序
  const head = {
    appendChild(el) { el.parentNode = head; styles.push(el); return el; },
    removeChild(el) { const i = styles.indexOf(el); if (i >= 0) styles.splice(i, 1); el.parentNode = null; return el; },
  };
  const document = { head, documentElement: head, body: head,
    querySelector: (sel) => (sel === 'style.zu-ui-style' ? styles.find((s) => s.className === 'zu-ui-style') || null : null),
    querySelectorAll: (sel) => (sel === 'style.zu-ui-style' ? styles.filter((s) => s.className === 'zu-ui-style') : []),
    createElement: (tag) => { const el = new Element(); el.tag = tag; return el; } };
  const window = { __zusageDigest: BASE };
  if (withEngine) engine({ window, document });   // 样式引擎先于正式样式表存在：它的读回也要走得到
  const ctx = vm.createContext({ window, document, MY_GEN: 3 });
  vm.runInContext(source, ctx);                       // 顶层零副作用：只有声明
  vm.runInContext('zuUiEnsureStyle(document)', ctx);  // 与 12 分片首个实例创建时同款
  vm.runInContext('zuUiEnsureLocalEntry()', ctx);
  const run = (js) => vm.runInContext(js, ctx);
  /* 补丁对象在页面这一侧的 realm 里由 JSON 字面量创建——与主进程经 executeJavaScript 交来的同款 */
  const apply = (patch) => run('window.__zusageLocalUpdate(' + JSON.stringify(patch) + ')');
  return { window, document, styles, run, apply, entry: () => window.__zusageLocalUpdate,
    tokens: () => run('ZU_TOKENS'), icons: () => run('ZU_ICONS'), copy: (o) => JSON.parse(JSON.stringify(o)),
    firstKeyOf: (fam) => run('Object.keys(ZU_TOKENS[' + JSON.stringify(fam) + '])[0]'),
    sheet: () => styles.find((s) => s.className === 'zu-ui-style') };
}
const refused = (res, reason) => { assert.equal(res.ok, false, JSON.stringify(res)); assert.equal(res.reason, reason); };
const withKey = (obj, key, value) => { const o = JSON.parse(JSON.stringify(obj)); o[key] = value; return o; };
const declsIn = (h) => (h.sheet().textContent.match(DECL_RE) || []).length;

test('[S5] the shipped token and icon registries pass the shape check, so real token-only releases can update in place', () => {
  const h = harness();
  assert.equal(h.run('zuUiLocalShape(ZU_TOKENS, ZU_ICONS)'), null);
  assert.equal(h.run('zuUiLocalShape(' + JSON.stringify(h.copy(h.tokens())) + ', ' + JSON.stringify(h.copy(h.icons())) + ')'), null, 'JSON 往返之后同样通过');
});

test('[S5] a token-only patch swaps the registry in place and rewrites the stylesheet; no instance is touched', () => {
  const h = harness();
  const tokens = h.tokens(), key = h.firstKeyOf('fs'), declBefore = h.run('zuUiLocalDeclCount(ZU_TOKENS)');
  const changed = withKey(h.copy(tokens), 'fs', withKey(h.copy(tokens).fs, key, '99px'));
  const res = h.apply({ base: BASE, target: TARGET, tokens: changed, icons: null });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.tokens, true); assert.equal(res.icons, false);
  assert.equal(res.gen, 3, '结果带本代代号');
  assert.equal(h.tokens(), tokens, 'ZU_TOKENS 还是同一个对象：各处缓存的引用照旧有效');
  assert.equal(h.tokens().fs[key], '99px', '值已换新');
  assert.equal(res.decls, declBefore);
  assert.equal(declsIn(h), declBefore, '样式表声明的条数不变（同一个键换了值）');
  assert.ok(h.sheet().textContent.includes(':99px'), '样式表写的是新值');
  assert.equal(h.styles.length, 1, '临时样式表已摘掉：文档里只有那一份正式的');
  assert.equal(h.window.__zusageDigest, TARGET, '页面摘要换成目标：取证按 overlay.js 的新摘要核对');
  assert.equal(h.window.__zusageLocalRev, 1, '就地更新计数');
  /* 链式：以它为起点再来一次 */
  const zkey = h.firstKeyOf('z');
  const next = withKey(h.copy(h.tokens()), 'z', withKey(h.copy(h.tokens()).z, zkey, '77'));
  assert.equal(h.apply({ base: TARGET, target: BASE, tokens: next }).ok, true, '第二次以第一次的目标为起点');
  assert.equal(h.window.__zusageDigest, BASE); assert.equal(h.window.__zusageLocalRev, 2);
});

test('[S5] an icon-only patch replaces icon bodies in place; a new token key adds one declaration, a removed key drops one', () => {
  const h = harness();
  const icons = h.icons();
  const res = h.apply({ base: BASE, target: TARGET, tokens: null,
    icons: withKey(withKey(h.copy(icons), 'dot', '<path d="M5 20V11m7 9V4m7 16v-6"/>'), 'brandNew', '<rect width="4" height="4"/>') });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(h.icons(), icons, 'ZU_ICONS 还是同一个对象');
  assert.equal(h.run('zuIconBody("dot")'), '<path d="M5 20V11m7 9V4m7 16v-6"/>', '之后渲染的 dot 图标用新片段');
  assert.equal(h.run('zuIconBody("brandNew")'), '<rect width="4" height="4"/>');
  assert.equal(h.run('zuIconBody("missing")'), '<path d="M5 20V11m7 9V4m7 16v-6"/>', '缺失名回退 dot（仍是既有规则）');
  assert.equal(h.window.__zusageDigest, TARGET);
  const n = h.run('zuUiLocalDeclCount(ZU_TOKENS)');
  const grown = withKey(h.copy(h.tokens()), 'fs', withKey(h.copy(h.tokens()).fs, 'scale-new', '1.25'));
  const res2 = h.apply({ base: TARGET, target: BASE, tokens: grown });
  assert.equal(res2.decls, n + 1, '新增一个 Token 键：多一条声明');
  assert.equal(declsIn(h), n + 1);
  assert.ok(h.sheet().textContent.includes('--zu-ui-scale-new:1.25'));
  assert.equal(h.apply({ base: BASE, target: TARGET, tokens: {}, icons: {} }).reason, 'empty', '空对象等于没有可应用的内容');
  assert.equal(h.apply({ base: BASE, target: TARGET, tokens: h.copy(h.tokens()) }).ok, true, '同一份注册表再应用一次也无害（幂等）');
  delete grown.fs['scale-new'];
  assert.equal(h.apply({ base: TARGET, target: BASE, tokens: grown }).decls, n, '删掉的键：少一条声明（起点是上一次的目标）');
  assert.equal(declsIn(h), n);
});

test('[S5] wrong base, bad shape or unsafe icons are refused with nothing changed', () => {
  const h = harness();
  const snapshot = JSON.stringify(h.tokens()), css = h.sheet().textContent;
  refused(h.apply({ base: 'c'.repeat(64), target: TARGET, tokens: h.copy(h.tokens()) }), 'base');   // 页面跑的不是补丁的起点
  refused(h.apply({ base: BASE, target: 'not-a-sha', tokens: h.copy(h.tokens()) }), 'target');
  refused(h.apply(null), 'shape');
  refused(h.apply([1, 2]), 'shape');
  refused(h.apply({ base: BASE, target: TARGET }), 'empty');
  refused(h.apply({ base: BASE, target: TARGET, tokens: {}, icons: {} }), 'empty');
  const T = (tokens) => h.apply({ base: BASE, target: TARGET, tokens }).reason;
  const t = h.copy(h.tokens());
  assert.equal(T(withKey(t, 'constructor', { x: '1px' })), 'tokens', '原型链名字');
  assert.equal(T(withKey(t, 'fs', '12px')), 'tokens', '族不是对象');
  assert.equal(T(withKey(t, 'fs', { 'bad key; color:red': '1px' })), 'tokens', '键名不合法');
  assert.equal(T(withKey(t, 'fs', { x: '12px; } body { display:none' })), 'tokens', '值能截断声明');
  assert.equal(T(withKey(t, 'fs', { x: 'url(https://example.invalid/x)' })), 'tokens', '值引入外部资源');
  assert.equal(T(withKey(t, 'fs', { x: '<script>' })), 'tokens', '值里有尖括号');
  assert.equal(T(withKey(t, 'fs', { x: { light: '1px', dark: '2px' } })), 'tokens', '进声明的族不接受对象值');
  const shapeOnly = (tokens) => h.run('zuUiLocalShape(' + JSON.stringify(tokens) + ', null)');   // 只问形状，不真的应用（下面的「一字未改」要成立）
  assert.equal(shapeOnly(withKey(t, 'cache', { k: { light: '1px', dark: '2px' } })), null, '不进声明的族可以按主题分档');
  assert.equal(shapeOnly(withKey(t, 'cache', { k: { 'bad key': '1px' } })), 'tokens', '分档的档名也要合法');
  assert.equal(T(withKey(t, 'color', { c: { host: '--color-x);color:red', fallback: '#000' } })), 'tokens', '宿主变量名不合法');
  assert.equal(T(withKey(t, 'color', { c: { host: '--color-x', fallback: '#000', extra: 1 } })), 'tokens', '颜色项多出字段');
  assert.equal(T(withKey(t, 'color', { c: '#000' })), 'tokens', '颜色项必须是 {host, fallback}');
  const I = (icons) => h.apply({ base: BASE, target: TARGET, tokens: null, icons }).reason;
  const badIcons = ['<script>alert(1)</script>', '<image href="https://example.invalid/x"/>', '<circle onload="alert(1)"/>', '<a href="javascript:alert(1)"><path d="M0 0"/></a>',
    '<use xlink:href="#x"/>', '<animate attributeName="x" to="1"/>', '<circle style="fill:red"/>', '', 'x'.repeat(5000)];
  for (const svg of badIcons) assert.equal(I(withKey(h.copy(h.icons()), 'evil', svg)), 'icons', svg.slice(0, 40));
  assert.equal(I(withKey(h.copy(h.icons()), 'Bad-Name', '<path/>')), 'icons', '图标名不合法');
  assert.equal(JSON.stringify(h.tokens()), snapshot, '注册表一字未改');
  assert.equal(h.sheet().textContent, css, '样式表一字未改');
  assert.equal(h.window.__zusageDigest, BASE, '页面摘要没变');
  assert.equal(h.styles.length, 1, '没有留下临时样式表');
});

test('[S5] the new stylesheet text is parsed on a scratch sheet first; a mismatch means no switch, a bad read-back means a rollback', () => {
  /* 解析出的声明条数对不上：不切换 */
  const a = harness();
  const snapA = JSON.stringify(a.tokens()), cssA = a.sheet().textContent, keyA = a.firstKeyOf('fs');
  const probeText = [];
  a.window.__decl = (el) => { if (el.className !== 'zu-ui-style') { probeText.push(el.textContent); return 3; } return null; };   // 临时样式表只解析出 3 条
  refused(a.apply({ base: BASE, target: TARGET, tokens: withKey(a.copy(a.tokens()), 'fs', withKey(a.copy(a.tokens()).fs, keyA, '99px')), icons: null }), 'css');
  assert.equal(probeText.length, 1); assert.ok(probeText[0].includes(':99px'), '新文本确实先放到了临时样式表上');
  assert.equal(JSON.stringify(a.tokens()), snapA, '登记过的新 Token 已还原');
  assert.equal(a.sheet().textContent, cssA, '正式样式表没动');
  assert.equal(a.styles.length, 1, '临时样式表摘掉了');
  /* 切换后读回对不上：按前值回滚（Token、图标、样式表文本） */
  const b = harness();
  const tokensB = b.tokens(), iconsB = b.icons(), copyB = b.copy(tokensB), copyIcons = b.copy(iconsB), cssB = b.sheet().textContent, keyB = b.firstKeyOf('fs');
  let switched = false;
  const live = b.sheet();
  Object.defineProperty(live, 'textContent', { get: () => live.__t, set(v) { live.__t = String(v); if (live.__t !== cssB) switched = true; } });
  b.window.__decl = (el) => (el.className === 'zu-ui-style' && switched ? 1 : null);   // 切换之后读回只认到 1 条
  refused(b.apply({ base: BASE, target: TARGET, tokens: withKey(copyB, 'fs', withKey(copyB.fs, keyB, '99px')), icons: withKey(copyIcons, 'dot', '<path d="M1 1"/>') }), 'verify');
  assert.equal(switched, true, '确实切换过');
  assert.equal(JSON.stringify(b.tokens()), JSON.stringify(tokensB), 'Token 回滚');
  assert.equal(JSON.stringify(b.icons()), JSON.stringify(iconsB), '图标回滚');
  assert.equal(b.tokens(), tokensB); assert.equal(b.icons(), iconsB, '回滚也是原地：对象引用不变');
  assert.equal(b.sheet().textContent, cssB, '样式表文本回滚');
  assert.equal(b.window.__zusageDigest, BASE, '页面摘要没换');
  /* 没有样式引擎可读（读不到 CSSOM）：验证跳过，不以「读不到」当失败 */
  const c = harness(false);   // 没有样式引擎
  const resC = c.apply({ base: BASE, target: TARGET, tokens: withKey(c.copy(c.tokens()), 'fs', withKey(c.copy(c.tokens()).fs, c.firstKeyOf('fs'), '99px')) });
  assert.equal(resC.ok, true, JSON.stringify(resC));
  assert.ok(c.sheet().textContent.includes(':99px'));
  assert.equal(c.styles.length, 1);
});

test('[S5] the entry is mounted once per document and per generation; an exception inside comes back as a refusal', () => {
  const h = harness();
  const entry = h.entry();
  assert.equal(typeof entry, 'function'); assert.equal(entry._zuGen, 3, '入口带本代代号（整代卸载时只摘本代的）');
  h.run('zuUiEnsureLocalEntry()');
  assert.equal(h.entry(), entry, '幂等');
  /* 没有 document 可挂样式表：prepare 阶段就过不去，如实拒绝 */
  const k = harness(false);
  k.document.head = null; k.document.documentElement = null; k.document.body = null;
  refused(k.apply({ base: BASE, target: TARGET, tokens: k.copy(k.tokens()) }), 'dom');
  /* 起点摘要不是页面那一份：连形状都不看 */
  const j = harness();
  refused(j.apply({ base: 'x', target: TARGET, tokens: { constructor: 1 } }), 'base');
});
