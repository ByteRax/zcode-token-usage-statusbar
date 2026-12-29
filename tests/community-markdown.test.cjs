'use strict';
/* tests/community-markdown.test.cjs —— T044 安全 Markdown 渲染器（src/community-view/46-markdown.js）的离线回归。
 * 夹具：直接 require tests/helpers/assets-view-dom.cjs 的 DOM 桩，在测试内用 vm 装载
 * 20-i18n / 25-util / 30-state / 40-api / 45-modules 五个既有分片 + 46-markdown 分片
 * （T063 起图片走 62-media 显式加载：默认带上 62-media 一起装载走 slot 路径，
 * 另用 withMedia:false 的变体保住「媒体分片缺席」的退化路径），
 * 走真实 zcEl / zcT / zcStrings / ZC.register，init 后经 ZC.markdown 调用（与 boot 同路径）。
 * 覆盖：块/行内语法、段落软换行恒插 br、原始 HTML 预处理（注释剥除／br→换行／白名单 img
 * 出占位／其余标签剥除保文本）、外链策略（形状合法 https 全可点）、代码块语言标注条＋复制钮、
 * #帖号按钮与 @mention 芯片、裸媒体 URL 直出占位、产物标签白名单、XSS 语料、openExternal
 * 点击、图片占位（slot 显式加载与 fallback 两态）、深嵌套与超长输入的有界性、线性时间
 * sanity、代码内容不解释、extractText、分片静态守卫、词条中英对齐、截断/节点上限提示、
 * API 形状。 */

const assert = require('node:assert/strict');
const test = require('node:test').test;
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { makeDocument } = require('./helpers/assets-view-dom.cjs');

const ROOT = path.join(__dirname, '..');
const FRAGMENT_PATH = path.join(ROOT, 'src', 'community-view', '46-markdown.js');
const MEDIA_PATH = path.join(ROOT, 'src', 'community-view', '62-media.js');
const CORE_PARTS = ['20-i18n.js', '25-util.js', '30-state.js', '40-api.js', '45-modules.js'];
const SOURCE = fs.readFileSync(FRAGMENT_PATH, 'utf8');
const MEDIA_SOURCE = fs.readFileSync(MEDIA_PATH, 'utf8');
const CORE = CORE_PARTS
  .map((name) => fs.readFileSync(path.join(ROOT, 'src', 'community-view', name), 'utf8'))
  .join('');

/* 仓库主站在分片里是运行期拼出来的（拼接文档守卫禁字面量），测试里同样拼 */
const GH = 'git' + 'hub' + '.com';
const HTTPS = 'https' + ':' + '//';
const REPO_URL = HTTPS + GH + '/ByteRax/zcode-token-usage-statusbar';

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'ul', 'ol', 'li', 'blockquote',
  'a', 'strong', 'em', 'del', 'hr', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span',
  'div', 'button'
]);

/* ---------- 夹具 ---------- */
/* 假时钟：复制钮的 1500ms 回滚等定时器可推进断言，零真实 sleep */
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms) {
      seq += 1;
      timers.set(seq, { at: now + Math.max(0, Number(ms) || 0), fn });
      return seq;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) { if (t.at <= target && (!next || t.at < next.t.at)) next = { id, t }; }
        if (!next) break;
        timers.delete(next.id);
        now = next.t.at;
        next.t.fn();
      }
      now = target;
    },
  };
}
function boot(opts = {}) {
  const doc = makeDocument();
  const opened = [];
  const window = { zcode: null };
  if (opts.bridge !== false) {
    window.zcode = {
      /* 真桥只认 { href }：传字符串记 null（见 harness 的 hostOpenExternal） */
      openExternal(input) {
        if (opts.bridgeThrows) throw new Error('bridge refused');
        opened.push(input && typeof input === 'object' && typeof input.href === 'string' ? input.href : null);
      },
    };
  }
  const clock = makeClock();
  const clipboard = opts.clipboard === undefined ? null : opts.clipboard;
  const sandbox = {
    window,
    document: doc,
    navigator: Object.assign({ language: 'zh-CN' }, clipboard ? { clipboard } : {}),
    console: { log() {}, warn() {}, error() {} },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Promise,
    JSON,
    Error,
    Object,
    Array,
    String,
  };
  vm.createContext(sandbox);
  vm.runInContext(CORE + SOURCE + (opts.withMedia === false ? '' : MEDIA_SOURCE), sandbox, { filename: 'community-markdown-fixtures.js' });
  const ZC = window.ZC;
  assert.ok(ZC, '装载后 window.ZC 必须存在');
  const entry = ZC.modules.find((m) => m.name === 'markdown');
  assert.ok(entry, 'markdown 模块已登记');
  entry.module.init({ zc: ZC });
  if (opts.withMedia !== false) {
    const mediaEntry = ZC.modules.find((m) => m.name === 'media');
    assert.ok(mediaEntry, 'media 模块已登记（62-media 与 46 同装）');
    mediaEntry.module.init({ zc: ZC });
  }
  return { doc, window, ZC, md: ZC.markdown, opened, clock, navigator: sandbox.navigator };
}

function walkElements(node, fn) {
  node.children.forEach((child) => {
    if (child.tag && child.tag.charAt(0) !== '#') {
      fn(child);
      walkElements(child, fn);
    }
  });
}
function tagsOf(frag) {
  const out = [];
  walkElements(frag, (el) => out.push(el.tag));   // stub 存小写，与白名单集合同口径
  return out;
}
function countNodes(node) {
  let n = 0;
  node.children.forEach((c) => { n += 1 + countNodes(c); });
  return n;
}
function allOf(frag, tag) {
  const out = [];
  walkElements(frag, (el) => { if (el.tag === tag) out.push(el); });
  return out;
}
function firstOf(frag, tag) {
  return allOf(frag, tag)[0] || null;
}
function now() {
  return Number(process.hrtime.bigint() / 1000000n);
}

/* ======================================================================
 * 块级语法
 * ====================================================================== */
test('ATX 标题 h1–h6 正确分级，7 个 # 落回段落文本', () => {
  const { md } = boot();
  const frag = md.render('# 一级\n## 二级\n### 三级\n#### 四级\n##### 五级\n###### 六级\n####### 七个不是');
  for (let n = 1; n <= 6; n += 1) {
    const h = firstOf(frag, 'h' + n);
    assert.ok(h, '存在 h' + n);
    assert.equal(h.textContent, ['一级', '二级', '三级', '四级', '五级', '六级'][n - 1]);
  }
  const p = firstOf(frag, 'p');
  assert.ok(p && p.textContent.includes('####### 七个不是'), '七个 # 按字面进段落');
});

test('段落聚合与硬换行：行尾双空格与反斜杠都产生 br', () => {
  const { md } = boot();
  const frag = md.render('第一行  \n第二行\\\n第三行');
  const p = firstOf(frag, 'p');
  assert.ok(p, '段落存在');
  assert.equal(p.textContent, '第一行第二行第三行');
  assert.equal(allOf(p, 'br').length, 2, '两个硬换行');
});

test('段落软换行：无标记的行与行之间恒插 br（对齐参考渲染器）', () => {
  const { md } = boot();
  const frag = md.render('foo\nbar\nbaz');
  const p = firstOf(frag, 'p');
  assert.ok(p, '段落存在');
  assert.equal(allOf(p, 'br').length, 2, '行间恒插 br');
  assert.equal(p.textContent, 'foobarbaz', '行文本不粘连也不补空格');
  /* 行内标记与行间 br 共存 */
  const mixed = md.render('**粗**行\n*斜*行');
  const p2 = firstOf(mixed, 'p');
  assert.equal(allOf(p2, 'br').length, 1, '标记行之间也有 br');
  assert.equal(firstOf(p2, 'strong').textContent, '粗');
  assert.equal(firstOf(p2, 'em').textContent, '斜');
  /* 段落之间（空行分隔）不插 br */
  const two = md.render('上段\n下段\n\n另一段');
  assert.equal(allOf(two, 'p').length, 2, '空行分段');
  assert.equal(allOf(two, 'br').length, 1, 'br 只在同段行间');
});

test('无序/有序/嵌套列表与任务列表（checkbox 恒为 disabled）', () => {
  const { md } = boot();
  const frag = md.render('- 顶层一\n- 顶层二\n  - 里层\n    1. 深层有序\n- [ ] 待办\n- [x] 已办');
  const ul = firstOf(frag, 'ul');
  assert.ok(ul, '外层 ul');
  const items = ul.children.filter((c) => c.tag === 'li');
  assert.equal(items.length, 4, '外层四个列表项');
  const nested = items[1].querySelector('ul');
  assert.ok(nested, '顶层二里有嵌套 ul');
  const ol = nested.querySelector('ol');
  assert.ok(ol && ol.querySelector('li'), '深层有序嵌在里层列表项内');
  assert.equal(ol.attrs.start, undefined, '从 1 起始不写 start');
  const innerLi = nested.children.filter((c) => c.tag === 'li');
  assert.equal(innerLi.length, 1, '里层只有一项');
  const boxes = allOf(frag, 'input');
  assert.equal(boxes.length, 2, '两个任务 checkbox');
  boxes.forEach((box) => {
    assert.equal(box.attrs.type, 'checkbox');
    assert.ok(box.attrs.disabled !== undefined, 'checkbox 必须 disabled');
  });
  assert.equal(boxes[0].attrs.checked, undefined, '待办未勾选');
  assert.ok(boxes[1].attrs.checked !== undefined, '已办已勾选');
  const firstItem = items[0];
  assert.ok(firstItem.textContent.includes('顶层一'));
});

test('引用块可嵌套，空引用行分隔两段', () => {
  const { md } = boot();
  const frag = md.render('> 外层第一段\n>\n> > 内层');
  const outer = firstOf(frag, 'blockquote');
  assert.ok(outer, '外层引用');
  assert.ok(outer.textContent.includes('外层第一段'));
  const inner = outer.querySelector('blockquote');
  assert.ok(inner && inner.textContent.includes('内层'), '嵌套引用');
  assert.equal(allOf(outer, 'p').length >= 2, true, '空引用行分出两段');
});

test('围栏代码块：内容原样、语言标签落到 class、未闭合也收尾', () => {
  const { md } = boot();
  const frag = md.render('```js\nconst a = "x";\n```');
  const pre = firstOf(frag, 'pre');
  assert.ok(pre, 'pre 存在');
  const code = pre.querySelector('code');
  assert.ok(code, 'pre > code');
  assert.equal(code.attrs.class, 'language-js');
  assert.equal(code.textContent, 'const a = "x";', '代码内容原样保留');
  const unclosed = md.render('```\n没有闭合');
  const code2 = unclosed.querySelector('code');
  assert.ok(code2 && code2.textContent.includes('没有闭合'), '未闭合围栏读到结尾');
});

test('代码块外包 codebox：头部行带语言名与复制钮；clipboard 缺席不出钮', () => {
  const { md } = boot();
  const frag = md.render('```Python\nprint(1)\n```');
  const box = firstOf(frag, 'div');
  assert.ok(box && box.attrs.class === 'zc-md-codebox', '代码块外包 codebox');
  const head = box.querySelector('.zc-md-code-head');
  assert.ok(head, '头部行在场');
  const lang = head.querySelector('.zc-md-code-lang');
  assert.ok(lang && lang.textContent === 'python', '语言名小写显示');
  const btn = head.querySelector('button');
  assert.equal(btn, null, 'clipboard 缺席（夹具默认）不渲染复制钮');
  const bare = md.render('```\n无语言\n```');
  const bareLang = firstOf(bare, 'div').querySelector('.zc-md-code-lang');
  assert.ok(bareLang && bareLang.textContent === 'code', '无语言显 code');
  assert.equal(firstOf(bare, 'div').querySelector('button'), null, '无语言同样无钮');
});

test('代码块复制钮：点击写 clipboard 原文、文案变「已复制」1500ms 后回滚；失败静默', async () => {
  const writes = [];
  let rejectNext = false;
  const clipboard = {
    writeText(text) {
      writes.push(text);
      if (rejectNext) return Promise.reject(new Error('denied'));
      return Promise.resolve();
    },
  };
  const { md, clock } = boot({ clipboard });
  const frag = md.render('```js\nvar x = 1;\n```');
  const btn = firstOf(frag, 'div').querySelector('button');
  assert.ok(btn, 'clipboard 在场时复制钮渲染');
  const label = btn.children[0];
  assert.equal(label.textContent, '复制代码', '初始文案');
  btn.fire('click', {});
  assert.deepEqual(writes, ['var x = 1;'], '写的是代码原文（不含语言行）');
  await new Promise((r) => setImmediate(r));   /* 等 writeText 的 promise 微任务走完，零真实 sleep */
  assert.equal(label.textContent, '已复制', '成功后文案变已复制');
  clock.advance(1499);
  assert.equal(label.textContent, '已复制', '1500ms 内不回滚');
  clock.advance(1);
  assert.equal(label.textContent, '复制代码', '1500ms 后回滚');
  /* 拒绝路径：写失败静默，文案不变 */
  rejectNext = true;
  btn.fire('click', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(label.textContent, '复制代码', '写失败文案不动');
  clock.advance(2000);
  assert.deepEqual(writes, ['var x = 1;', 'var x = 1;'], '拒绝也调了 writeText（由 promise 结果决定文案）');
});

test('分隔线与 GFM 表格（thead/tbody/th/td）', () => {
  const { md } = boot();
  const frag = md.render('---\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
  assert.ok(firstOf(frag, 'hr'), '分隔线');
  const table = firstOf(frag, 'table');
  assert.ok(table, '表格存在');
  const th = allOf(table, 'th');
  assert.deepEqual(th.map((x) => x.textContent), ['A', 'B']);
  assert.equal(table.children[0].tag, 'thead');
  const tbody = table.children[1];
  assert.equal(tbody.tag, 'tbody');
  const rows = tbody.children.filter((c) => c.tag === 'tr');
  assert.equal(rows.length, 2, '表体两行');
  assert.equal(rows[0].textContent, '12');
  assert.equal(allOf(table, 'td').length, 4, '四格 td');
});

test('行内语法：粗体/斜体/删除线/行内代码/转义', () => {
  const { md } = boot();
  const frag = md.render('前 **粗** 中 *斜* 与 ~~删~~ 及 `码` 尾');
  const p = firstOf(frag, 'p');
  assert.equal(firstOf(p, 'strong').textContent, '粗');
  assert.equal(firstOf(p, 'em').textContent, '斜');
  assert.equal(firstOf(p, 'del').textContent, '删');
  assert.equal(firstOf(p, 'code').textContent, '码');
  const esc = md.render('\\*不是强调\\* 与 \\`不是代码\\`');
  assert.equal(esc.textContent.trim(), '*不是强调* 与 `不是代码`');
});

test('HTML 实体按 CommonMark 解码，未知实体原样保留', () => {
  const { md } = boot();
  const frag = md.render('&lt;b&gt; &amp; &#65; &#x42; &copy; &notanent; &#0;');
  const text = frag.textContent;
  assert.ok(text.includes('<b> & A B'), '命名与十/十六进制实体解码');
  assert.ok(text.includes('\u00a9'), '版权符解码');
  assert.ok(text.includes('&notanent;'), '未知实体原样');
  assert.ok(text.includes('\ufffd'), '数字 0 解码成替换符');
});

/* ======================================================================
 * 白名单与 XSS
 * ====================================================================== */
test('产物标签白名单：kitchen-sink 渲染后所有元素都在允许集合内', () => {
  const { md } = boot();
  const doc = [
    '# 标题', '', '段落 **粗** *斜* ~~删~~ `码` [链](' + REPO_URL + ') 自动的 ' + HTTPS + GH,
    '', '- 项', '- [x] 任务', '', '> 引用', '', '```js', 'var x = "<i>";', '```', '',
    '| A | B |', '| --- | --- |', '| 1 | 2 |', '', '---', '',
  ].join('\n');
  const frag = md.render(doc);
  const tags = tagsOf(frag);
  assert.ok(tags.length > 15, '样例足够丰富: ' + tags.length);
  const bad = tags.filter((t) => !ALLOWED_TAGS.has(t));
  assert.deepEqual(bad, [], '出现白名单以外的标签');
  allOf(frag, 'input').forEach((box) => {
    assert.equal(box.attrs.type, 'checkbox');
    assert.ok(box.attrs.disabled !== undefined);
  });
});

test('XSS 语料：无危险元素、无可点链接；标签剥除后内文按口径保留或整体丢弃', () => {
  const { md } = boot();
  const corpus = [
    /* 标签剥除、标签内文本保留（C35 口径：删除而非显示） */
    ['<script>alert(1)</script>', 'alert(1)'],
    ['<b onmouseover=alert(1)>加</b>', '加'],
    /* src 不合规的 img 整体丢弃，载荷不留痕 */
    ['<img src=x onerror=alert(1)>', null],
    ['<svg onload=alert(1)>', null],
    ['<iframe src="' + HTTPS + 'evil.example"></iframe>', null],
    ['<a href="javascript:alert(1)">坏链接</a>', '坏链接'],
    /* 链接语法危险目标：整段按字面保留（渲染器不生成链接元素） */
    ['[x](javascript:alert(1))', 'javascript:alert(1)'],
    ['[x](JaVaScRiPt:alert(1))', 'JaVaScRiPt:alert(1)'],
    ['[x](&#106;avascript:alert(1))', '&#106;avascript:alert(1)'],
    ['[x](jav&#x09;ascript:alert(1))', 'jav&#x09;ascript:alert(1)'],
    ['[x](data:text/html,<script>)', 'data:text/html'],
    ['[x](file:///etc/passwd)', 'file:///etc/passwd'],
    ['[x](vbscript:x)', 'vbscript:x'],
    ['[x](//evil.example)', '//evil.example'],
    ['[x]( ' + HTTPS + GH + ')', '( ' + HTTPS + GH + ')'],
  ];
  const dangerous = ['script', 'img', 'svg', 'iframe', 'style'];
  for (const [payload, literal] of corpus) {
    const frag = md.render(payload);
    const tags = tagsOf(frag);
    const hits = tags.filter((t) => dangerous.includes(t));
    assert.deepEqual(hits, [], '不得生成危险元素: ' + payload);
    assert.equal(allOf(frag, 'a').length, 0, '不得生成任何链接元素: ' + payload);
    if (literal === null) {
      assert.ok(!frag.textContent.includes('alert(1)'), '载荷整体丢弃不留痕: ' + payload);
      assert.ok(!frag.textContent.includes('onerror') && !frag.textContent.includes('onload'), '事件属性不留痕: ' + payload);
    } else {
      assert.ok(frag.textContent.includes(literal), '保留文本可见: ' + payload);
    }
  }
});

test('原始 HTML 预处理：注释剥除、br 换行、标签剥除保文本、孤立 < 按字面', () => {
  const { md } = boot();
  /* 注释整个消失（含内容），其余标签剥除保文本 */
  const frag = md.render('前 <b>粗体</b> 中 <!-- 注释内容 --> 后 尾');
  const tags = tagsOf(frag);
  assert.deepEqual(tags.filter((t) => t !== 'p'), [], '只有段落壳');
  assert.ok(frag.textContent.includes('前 粗体 中'), '标签剥除、内文保留');
  assert.ok(!frag.textContent.includes('注释内容'), 'HTML 注释连内容一起剥除');
  assert.ok(frag.textContent.includes('后 尾'), '正文文本保留');
  /* <br> 与 <br/> 与 <br class=x> 都变换行（块级解析里即分段软换行） */
  const brs = md.render('一<br>二<br/>三<br CLASS="x">四');
  const brPs = allOf(brs, 'p');
  assert.ok(brPs.length >= 1, 'br 段落存在');
  assert.ok(!brs.textContent.includes('<br'), 'br 标签不留字面');
  assert.ok(brs.textContent.includes('一') && brs.textContent.includes('四'), 'br 前后文本保留');
  /* 孤立 < 与无法配对的片段按字面保留 */
  const lone = md.render('比较 1 < 2 与 a < b > c');
  assert.ok(lone.textContent.includes('1 < 2'), '孤立 < 按字面');
  assert.ok(lone.textContent.includes('a < b > c'), '无法配对的片段按字面');
  /* 实体编码的标签仍按 CommonMark 解码成字面文本（不进 HTML 预处理） */
  const ent = md.render('&lt;em&gt;尾');
  assert.ok(ent.textContent.includes('<em>'), '实体编码标签解码成字面文本');
});

test('原始 HTML img：白名单 src 改写为媒体占位（走 ZC.media.slot），非白名单整个丢弃', () => {
  const { md, ZC } = boot();
  const OK_ASSET = 'https://github.com/user-attachments/assets/0aa2ffbe-1111-4d16-a0e1-4a8c6a188f99';
  /* 白名单内：出显式加载占位（slot 路径，与 md 图片语法同款） */
  const ok = md.render('前文 <img src="' + OK_ASSET + '" alt="界面截图"> 后文');
  assert.equal(allOf(ok, 'img').length, 0, '渲染期零 img');
  const slot = ok.querySelector('.zc-media');
  assert.ok(slot, '白名单 src 出媒体占位');
  assert.equal(slot.getAttribute('data-zc-media'), 'idle', '占位待装载');
  assert.ok(slot.textContent.includes('界面截图'), '占位用 img 的 alt');
  assert.ok(ok.textContent.includes('前文') && ok.textContent.includes('后文'), 'img 前后文本保留');
  assert.equal(ZC.media.state().slots, 1, '占位记入 slot 记录');
  /* 主站非 user-attachments 路径与域外 src：整个 img 丢弃、零占位 */
  const off = md.render('<img src="' + HTTPS + GH + '/ByteRax/i.png" alt="x"> 与 <img src="' + HTTPS + 'evil.example/a.png" alt="y">');
  assert.equal(allOf(off, 'img').length, 0, '零 img');
  assert.ok(off.querySelector('.zc-media') === null, '非白名单 src 零占位');
  assert.ok(!off.textContent.includes('x') && !off.textContent.includes('y'), 'alt 也不可见（整体丢弃）');
  assert.equal(ZC.media.state().slots, 1, '丢弃不新增记录');
  /* alt 缺省给空 alt 占位；恶意属性不进占位 */
  const noAlt = md.render('<img src="' + OK_ASSET + '">');
  const noAltSlot = noAlt.querySelector('.zc-media');
  assert.ok(noAltSlot, '无 alt 也出占位');
  const hostile = md.render('<img src="' + OK_ASSET + '" alt="x" onerror="alert(1)" width="999">');
  assert.equal(allOf(hostile, 'input').length, 0, '不产生任何属性元素');
  assert.ok(hostile.textContent.indexOf('onerror') < 0, 'onerror 不进文本');
});


test('代码内容不被解释：围栏与行内代码里的链接与强调语法都是文本', () => {
  const { md } = boot();
  const frag = md.render('```\n[x](javascript:alert(1))\n**不强调** 与 ![图](' + HTTPS + 'x.example/a.png)\n```');
  const code = firstOf(frag, 'code');
  assert.ok(code.textContent.includes('[x](javascript:alert(1))'), '链接语法按字面');
  assert.ok(code.textContent.includes('**不强调**'), '强调语法按字面');
  assert.ok(code.textContent.includes('![图]('), '图片语法按字面');
  assert.equal(allOf(frag, 'a').length, 0);
  const inline = md.render('行内 `**不强调**` 与 `[x](javascript:x)`');
  const codeEl = firstOf(inline, 'code');
  assert.equal(codeEl.textContent, '**不强调**');
  assert.equal(firstOf(inline, 'strong'), null, '行内代码里不解析强调');
  assert.equal(allOf(inline, 'img').length, 0, 'img 永不存在');
});

test('代码围栏内不豁免 HTML 预处理：标签在预处理阶段剥除（对齐参考先净化后分块）', () => {
  const { md } = boot();
  const frag = md.render('```\n前 <b>粗</b> 后\n```');
  const code = firstOf(frag, 'code');
  assert.ok(code, '围栏仍在');
  assert.ok(code.textContent.includes('前 粗 后'), '标签剥除、内文保留（不再按字面显示标签）');
  assert.ok(!code.textContent.includes('<b>'), '标签壳不出现');
  const br = md.render('```\n一<br>二\n```');
  const brCode = firstOf(br, 'code');
  assert.ok(brCode && !brCode.textContent.includes('<br'), 'br 同样在预处理时改写');
  assert.ok(brCode.textContent.includes('一') && brCode.textContent.includes('二'), '文本保留');
});

/* ======================================================================
 * 链接策略
 * ====================================================================== */
test('链接策略矩阵：形状合法的任意 https 都可点、危险与畸形一律不可点', () => {
  const { md } = boot();
  const mk = (url) => '[t](' + url + ')';
  const clickable = (url) => {
    const frag = md.render(mk(url));
    const a = firstOf(frag, 'a');
    assert.ok(a, '应当可点: ' + url);
    assert.equal(a.attrs.href, url);
    assert.equal(a.attrs.rel, 'noopener noreferrer');
    assert.equal(a.attrs.target, '_blank');
    assert.equal(a.textContent, 't');
    return a;
  };
  const notClickable = (url) => {
    const frag = md.render(mk(url));
    assert.equal(allOf(frag, 'a').length, 0, '不得可点: ' + url);
  };
  /* 域内与域外一视同仁：只看形状（C34 口径，对齐参考 allowAnyHttps） */
  clickable(REPO_URL + '/issues');
  clickable(HTTPS + 'gist.' + GH + '/u/abc');
  clickable(HTTPS + 'www.' + GH + '/ByteRax');
  clickable(HTTPS + 'user.' + GH + '/x');   // 子域
  clickable(HTTPS + 'docs.' + GH + '/whatever');
  clickable(HTTPS + 'evil.example/x');
  clickable(HTTPS + 'a.b.example.deep/x/y?z=1#w');
  const upper = clickable('HTTPS://' + GH.toUpperCase() + '/X');
  assert.equal(upper.attrs.href, 'HTTPS://' + GH.toUpperCase() + '/X', 'href 保留原样');

  /* 拒绝面不变：userinfo、端口、非 https、超长 */
  notClickable(HTTPS + 'user:pass@' + GH + '/x');
  assert.ok(md.render(mk(HTTPS + 'user:pass@' + GH + '/x')).textContent.includes('user:pass@'));
  notClickable(HTTPS + GH + ':8443/x');
  notClickable('http://' + GH + '/x');
  notClickable('ftp://' + GH + '/x');
  notClickable('//evil.example/x');
  const longUrl = HTTPS + GH + '/x/' + 'a'.repeat(2100);
  notClickable(longUrl);
  assert.ok(md.render(mk(longUrl)).textContent.includes('a'.repeat(50)), '超长 URL 字面保留');
});

test('外链点击走 openExternal：域外 https 与域内同通道，preventDefault 后交桥', () => {
  const ctx = boot();
  const url = HTTPS + 'evil.example/page';
  const a = firstOf(ctx.md.render('[外](' + url + ')'), 'a');
  assert.ok(a, '域外 https 可点');
  a.fire('click', {});
  assert.deepEqual(ctx.opened, [url], '域外点击同样交 openExternal');
});

test('裸地址自动链接：https 与 www 形状合法即成链（含域外）', () => {
  const { md } = boot();
  const frag = md.render('见 ' + REPO_URL + ' 即可');
  const a = firstOf(frag, 'a');
  assert.ok(a, '裸 https 域内地址成链');
  assert.equal(a.attrs.href, REPO_URL);
  assert.equal(a.textContent, REPO_URL);
  const www = md.render('看 www.' + GH + '/ByteRax 就懂');
  const a2 = firstOf(www, 'a');
  assert.ok(a2, 'www 裸地址成链');
  assert.equal(a2.attrs.href, HTTPS + 'www.' + GH + '/ByteRax');
  assert.equal(a2.textContent, 'www.' + GH + '/ByteRax');
  const off = md.render('去 ' + HTTPS + 'evil.example/x 看看');
  const a3 = firstOf(off, 'a');
  assert.ok(a3, '域外裸地址同样成链（C34）');
  assert.equal(a3.attrs.href, HTTPS + 'evil.example/x');
  /* 畸形仍按文本 */
  const bad = md.render('坏 ' + HTTPS + 'user:pass@' + GH + '/x 尾');
  assert.equal(allOf(bad, 'a').length, 0, 'userinfo 裸地址不成链');
  assert.ok(bad.textContent.includes(HTTPS + 'user:pass@' + GH + '/x'), '仍按文本可见');
});

test('裸媒体 URL 直出媒体占位（对齐参考 BARE_MEDIA_URL_RE），不走链接', () => {
  const { md, ZC } = boot();
  /* 主站 user-attachments/assets：占位待装载 */
  const asset = md.render('看这张 ' + HTTPS + GH + '/user-attachments/assets/0aa2ffbe-1111-4d16-a0e1-4a8c6a188f99 就懂');
  assert.equal(allOf(asset, 'a').length, 0, '不再渲染成链接');
  const slot = asset.querySelector('.zc-media');
  assert.ok(slot, '主站 assets 裸地址出占位');
  assert.equal(slot.getAttribute('data-zc-media'), 'idle', '白名单内待装载');
  /* GitHub 图片主机族（camo）任意路径：占位 */
  const camo = md.render('图 ' + HTTPS + 'camo.githubusercontent.com/abc/def%20image.png?v=2 中');
  assert.equal(allOf(camo, 'a').length, 0, 'camo 裸地址不成链');
  assert.ok(camo.querySelector('.zc-media'), 'camo 裸地址出占位');
  /* 带图片扩展名的任意 https 地址：命中裸媒体形态；白名单外由 slot 给只读拒绝占位 */
  const ext = md.render('外链图 ' + HTTPS + 'img.example.net/pic.PNG?x=1 尾');
  assert.equal(allOf(ext, 'a').length, 0, '带图片扩展名的裸地址不成链');
  const extSlot = ext.querySelector('.zc-media');
  assert.ok(extSlot, '出占位（slot 内部按白名单定 idle/off）');
  assert.equal(extSlot.getAttribute('data-zc-media'), 'off', '白名单外只读占位');
  assert.ok(extSlot.textContent.includes('img.example.net'), '占位带来源域名');
  /* 非媒体裸地址维持链接口径 */
  const plain = md.render('文档 ' + REPO_URL + '/blob/main/README.md 在这');
  assert.ok(firstOf(plain, 'a'), '非媒体裸地址仍是链接');
  assert.ok(plain.querySelector('.zc-media') === null, '不误伤普通地址');
  /* 扩展名边界：.png 前缀不算（.pngx 不命中） */
  const near = md.render('看 ' + HTTPS + 'img.example.net/pic.pngx 尾');
  assert.ok(firstOf(near, 'a'), '.pngx 不是图片扩展名');
  /* 占位计入单次渲染图片上限（与 md 图片语法同池） */
  const many = md.render(Array.from({ length: 13 }, (_, i) => HTTPS + 'camo.githubusercontent.com/x' + i + '.png').join('\n'));
  const slots = allOf(many, 'span').filter((el) => String(el.attrs.class).indexOf('zc-media') >= 0 && el.attrs['data-zc-media'] !== undefined);
  const omitted = allOf(many, 'span').filter((el) => String(el.attrs.class).indexOf('zc-md-img-off') >= 0);
  assert.equal(slots.length, 12, '上限内占位恰 12 个');
  assert.equal(omitted.length, 1, '超出部分省略提示');
  assert.equal(ZC.media.state().slots >= 12, true, '占位记入记录');
});

test('#帖号渲染成按钮：点击交 ZC.detail.locate 定位该帖；锚定与形状对齐参考', () => {
  const ctx = boot();
  const seen = [];
  ctx.ZC.detail = { locate: (payload) => seen.push(payload) };
  const frag = ctx.md.render('见 #123 与 #4567。');
  const btns = allOf(frag, 'button');
  assert.equal(btns.length, 2, '两个帖号按钮');
  assert.equal(btns[0].attrs.class, 'zc-md-issue-ref', '按钮类名');
  assert.equal(btns[0].attrs.type, 'button', 'type=button');
  assert.equal(btns[0].textContent, '#123', '按钮文本');
  btns[0].fire('click', {});
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [{ key: 'topic:123', kind: 'topic', number: 123 }], '点击载荷对齐 zcDetailOnLocate');
  btns[1].fire('click', {});
  assert.equal(seen[1].number, 4567, '第二个按钮同通道');
  /* 锚定：行首／空白／括号后命中；词中间与紧贴词尾不命中 */
  assert.equal(allOf(ctx.md.render('x#123'), 'button').length, 0, '词中间 # 不命中');
});

test('#帖号锚定细则：括号锚定命中、词尾紧跟不命中、7 位数字不命中', () => {
  const ctx = boot();
  const seen = [];
  ctx.ZC.detail = { locate: (payload) => seen.push(payload) };
  const paren = ctx.md.render('前 (#123) 后');
  const parenBtns = allOf(paren, 'button');
  assert.equal(parenBtns.length, 1, '左括号后锚定命中');
  parenBtns[0].fire('click', {});
  assert.equal(seen[0] && seen[0].number, 123, '括号锚定按钮可点');
  assert.equal(allOf(ctx.md.render('见#123帖'), 'button').length, 0, '紧贴汉字不命中（无锚定）');
  assert.equal(allOf(ctx.md.render('#123abc'), 'button').length, 0, '数字后跟字母不命中');
  assert.equal(allOf(ctx.md.render('#1234567'), 'button').length, 0, '7 位数字不命中');
  const six = ctx.md.render('#123456');
  assert.equal(allOf(six, 'button').length, 1, '恰 6 位命中');
  assert.equal(allOf(ctx.md.render('问题#12'), 'button').length, 0, '汉字后直接跟不命中');
  /* 全角括号锚定（参考 tokenRe 同款） */
  const fw = ctx.md.render('（#99）');
  assert.equal(allOf(fw, 'button').length, 1, '全角左括号后锚定命中');
  /* locate 缺席时点击不抛 */
  const bare = boot();
  const b = allOf(bare.md.render('#55'), 'button')[0];
  assert.doesNotThrow(() => b.fire('click', {}), 'ZC.detail 缺席点击不抛');
});

test('@登录名渲染成 mention 芯片：GitHub 字符集与边界对齐参考', () => {
  const { md } = boot();
  const frag = md.render('问 @octocat 和 @a-b-c 与 @1');
  const chips = allOf(frag, 'span').filter((el) => el.attrs.class === 'zc-md-mention');
  assert.deepEqual(chips.map((c) => c.textContent), ['@octocat', '@a-b-c', '@1'], '三个芯片文本');
  /* 边界：词中间不命中；结尾连字符截掉；邮箱形不命中；39 上限 */
  const mid = md.render('mail me at bob@example.com ok');
  assert.equal(mid.querySelectorAll('.zc-md-mention').length, 0, '邮箱不命中');
  const tail = md.render('ping @abc- 后续');
  const tailChip = tail.querySelector('.zc-md-mention');
  assert.ok(tailChip && tailChip.textContent === '@abc', '结尾连字符截掉');
  const long = md.render('@' + 'a'.repeat(40));
  assert.equal(long.querySelectorAll('.zc-md-mention').length, 0, '40 字不命中');
  const ok39 = md.render('@' + 'a'.repeat(39));
  assert.equal(ok39.querySelectorAll('.zc-md-mention').length, 1, '39 字命中');
  const hy39 = md.render('@' + 'a'.repeat(38) + '-x');
  const hyChip = hy39.querySelector('.zc-md-mention');
  assert.ok(hyChip && hyChip.textContent === '@' + 'a'.repeat(38), '窗口内截尾命中');
  /* 代码与行内码内不处理 */
  const code = md.render('`@user` 与\n\n```\n@user\n```\n');
  assert.equal(code.querySelectorAll('.zc-md-mention').length, 0, '行内码与围栏内不处理');
  /* 转义的 \@ 不处理 */
  const esc = md.render('\\@user');
  assert.equal(esc.querySelectorAll('.zc-md-mention').length, 0, '转义后不处理');
  assert.ok(esc.textContent.includes('@user'), '转义按字面出文本');
});


test('点击域内链接：preventDefault 后恰好一次 openExternal(校验后的 URL)', () => {
  const ctx = boot();
  const url = REPO_URL + '/issues/1';
  const a = firstOf(ctx.md.render('[题](' + url + ')'), 'a');
  a.fire('click', {});
  assert.deepEqual(ctx.opened, [url], '恰好一次且参数为校验后的 URL');
  a.fire('click', {});
  assert.equal(ctx.opened.length, 2, '再次点击仍交给桥（页面自己不跳转）');

  const noBridge = boot({ bridge: false });
  const a2 = firstOf(noBridge.md.render('[题](' + url + ')'), 'a');
  assert.doesNotThrow(() => a2.fire('click', {}), '桥缺席不抛');
  assert.equal(noBridge.opened.length, 0);

  const deny = boot({ bridgeThrows: true });
  const a3 = firstOf(deny.md.render('[题](' + url + ')'), 'a');
  assert.doesNotThrow(() => a3.fire('click', {}), '桥拒绝也不抛');
});

/* ======================================================================
 * 图片占位（T063 起两态：62-media 在场走显式加载 slot；缺席退化纯文本占位）
 * ====================================================================== */
test('图片渲染期零 img 零 src：白名单内给「点击加载」占位、白名单外给只读拒绝占位', () => {
  const { md, ZC } = boot();
  const ok = md.render('![界面截图](' + REPO_URL + ')');   // 主站但非 user-attachments 路径 → path 拒绝
  const okSlot = firstOf(ok, 'span');
  assert.equal(allOf(ok, 'img').length, 0, '渲染期绝不生成 img');
  assert.ok(okSlot.attrs.class.indexOf('zc-md-img') >= 0, '占位保留 zc-md-img 类');
  assert.ok(okSlot.attrs['data-zc-media'] === 'off', '主站非 user-attachments 路径被拒');
  assert.ok(okSlot.textContent.includes('图片：'), '占位带 alt 前缀');

  const allowed = md.render('![界面截图](https://github.com/user-attachments/assets/0aa2ffbe-1111-4d16-a0e1-4a8c6a188f99)');
  assert.equal(allOf(allowed, 'img').length, 0, '渲染期零 img（显式加载前）');
  const allowedSlot = firstOf(allowed, 'span');
  assert.ok(allowedSlot.attrs['data-zc-media'] === 'idle', '白名单内占位待装载');
  assert.ok(allowedSlot.textContent.includes('界面截图'), '占位带 alt');
  assert.ok(allowedSlot.textContent.includes('github.com'), '占位带来源域名');
  assert.ok(allowedSlot.textContent.includes('点击加载'), '占位带显式加载提示');
  assert.equal(ZC.media.state().slots, 2, '两张图各占一个 slot 记录');

  const evil = md.render('![界面截图](' + HTTPS + 'evil.example/x.png)');
  assert.equal(allOf(evil, 'img').length, 0, '绝不生成 img');
  const evilSlot = firstOf(evil, 'span');
  assert.ok(evilSlot.attrs['data-zc-media'] === 'off', '域外来源被拒');
  assert.ok(evilSlot.textContent.includes('图片：界面截图'), '拒绝占位仍带 alt');
  assert.ok(evilSlot.textContent.includes('evil.example'), '拒绝占位带域名');
  assert.ok(evilSlot.textContent.includes('不在允许列表'), '拒绝占位带原因');
  const long = md.render('![' + '长'.repeat(400) + '](' + HTTPS + 'x.example/y)');
  assert.ok(firstOf(long, 'span').textContent.length < 260, 'alt 超长被截断');
  const bad = md.render('![alt](javascript:x)');
  assert.equal(allOf(bad, 'img').length, 0, '危险地址同样只给占位');
});

test('单次渲染超出图片上限：只出上限内占位，超出部分给文字提示', () => {
  const { md } = boot();
  const one = '![图](' + HTTPS + 'camo.githubusercontent.com/x.png)\n';
  const frag = md.render(one.repeat(13));
  const slots = allOf(frag, 'span').filter((el) => String(el.attrs.class).indexOf('zc-media') >= 0 && el.attrs['data-zc-media'] !== undefined);
  assert.equal(slots.length, 12, '上限内占位恰 12 个');
  const omitted = allOf(frag, 'span').filter((el) => String(el.attrs.class).indexOf('zc-md-img-off') >= 0);
  assert.equal(omitted.length, 1, '超出部分一个省略提示');
  assert.ok(omitted[0].textContent.includes('图片已省略'), '提示文案在场');
  assert.ok(omitted[0].textContent.includes('12'), '提示带上限数值');
});

test('媒体分片缺席时退化纯文本占位（旧口径不变）', () => {
  const { md } = boot({ withMedia: false });
  const frag = md.render('![界面截图](' + HTTPS + 'evil.example/x.png)');
  assert.equal(allOf(frag, 'img').length, 0, '绝不生成 img');
  const holder = firstOf(frag, 'span');
  assert.ok(holder && holder.attrs.class === 'zc-md-img');
  assert.ok(holder.textContent.includes('图片：界面截图'), '占位文案带 alt');
  assert.ok(holder.textContent.includes('显式加载'), '退化路径说明能力缺席');
  const bad = md.render('![alt](javascript:x)');
  assert.equal(allOf(bad, 'img').length, 0, '危险地址同样只给占位');
});

/* ======================================================================
 * 资源上限与线性时间
 * ====================================================================== */
test('深嵌套反例：万层引用/列表符号/方括号都有界完成，不爆栈', () => {
  const { md } = boot();
  let t0 = now();
  const q = md.render('>'.repeat(10000) + ' deep');
  assert.ok(now() - t0 < 2000, '万层引用限时完成');
  assert.ok(q.textContent.includes('deep'));
  let depth = 0;
  (function measure(node, d) { walkElements(node, (el) => { depth = Math.max(depth, d + 1); measure(el, d + 1); }); })(q, 0);
  assert.ok(depth <= 25, '引用嵌套深度有界: ' + depth);

  t0 = now();
  const list = md.render('- '.repeat(10000) + 'x');
  assert.ok(now() - t0 < 2000, '万层列表限时完成');
  assert.ok(list.textContent.includes('x'));

  t0 = now();
  const brackets = md.render('['.repeat(10000));
  assert.ok(now() - t0 < 2000, '万层方括号限时完成');
  assert.equal(allOf(brackets, 'a').length, 0);
});

test('超长输入：1MB 在 2 秒内完成且节点数有界', () => {
  const { md } = boot();
  const big = ('# 标题行\n\n正文段落，包含 **加粗**、*斜体*、`代码` 与普通中文文本填充。\n\n').repeat(26000);
  assert.ok(big.length > 1000000, '构造超过 1MB: ' + big.length);
  const t0 = now();
  const frag = md.render(big);
  const elapsed = now() - t0;
  assert.ok(elapsed < 2000, '限时完成: ' + elapsed + 'ms');
  const nodes = countNodes(frag);
  assert.ok(nodes <= 20010, '节点数有界: ' + nodes);
  const note = allOf(frag, 'p').find((el) => String(el.attrs.class).indexOf('zc-md-note') >= 0);
  assert.ok(note, '超限提示在场');
});

test('输入超 200000 字符截断并加提示；节点超 20000 停渲并加提示', () => {
  const { md } = boot();
  const trunc = md.render('x'.repeat(200001));
  assert.ok(trunc.textContent.includes('内容已截断'), '截断提示');
  const nodes = countNodes(trunc);
  assert.ok(nodes <= 20010, '截断后节点仍有界');
  const many = md.render('- x\n'.repeat(28000));
  assert.ok(many.textContent.includes('内容过长，已停止渲染'), '节点上限提示');
  assert.ok(countNodes(many) <= 20010, '停渲后节点有界');
});

test('线性时间 sanity：同等构成的 90KB 与 180KB 输入耗时比 < 4', () => {
  const { md } = boot();
  const unit = '这是一段用于线性时间基准测试的普通中文文本内容，没有任何标记结构。\n';
  const build = (bytes) => {
    const lines = Math.ceil(bytes / unit.length);
    return unit.repeat(lines);
  };
  const small = build(90000);
  const large = build(180000);
  md.render(small);
  md.render(large);   // 预热
  const time = (src) => {
    let best = Infinity;
    for (let i = 0; i < 3; i += 1) {
      const t0 = now();
      md.render(src);
      best = Math.min(best, now() - t0);
    }
    return best;
  };
  const t1 = time(small);
  const t2 = time(large);
  assert.ok(t1 > 0, '小输入可测: ' + t1 + 'ms');
  assert.ok(t2 < t1 * 4, '线性: ' + t1 + 'ms vs ' + t2 + 'ms, ratio=' + (t2 / t1).toFixed(2));
});

/* ======================================================================
 * extractText 与 API
 * ====================================================================== */
test('extractText 去标记成纯文本：无控制字符、有长度上限', () => {
  const { md } = boot();
  const text = md.extractText('# 标题\n\n段落 **粗** 与 [文](' + REPO_URL + ')\n\n- 列表项\n\n> 引用\n\n```js\nvar x = 1;\n```');
  assert.ok(text.includes('标题') && text.includes('段落') && text.includes('粗'));
  assert.ok(text.includes('文') && text.includes('列表项') && text.includes('引用'));
  assert.ok(text.includes('var x = 1;'), '代码文本保留');
  assert.ok(!text.includes('#') && !text.includes('**') && !text.includes('['), '标记不出现');
  assert.ok(!/[#*`>\[\]]/.test(text), '标记字符不出现');
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    assert.ok(code >= 32 && code !== 127, '不含控制字符');
  }
  assert.ok(!text.includes(HTTPS), 'URL 不进纯文本');
  assert.ok(md.extractText('x'.repeat(300000)).length <= 4000, '长度有上限');
});

test('renderInline 输出到调用方父节点；render 产物可挂载', () => {
  const { md, doc } = boot();
  const div = doc.createElement('div');
  const ret = md.renderInline('**粗** 与 [文](' + REPO_URL + ')', div);
  assert.equal(ret, div, '返回父节点');
  assert.equal(firstOf(div, 'strong').textContent, '粗');
  assert.equal(firstOf(div, 'a').attrs.href, REPO_URL);
  const frag = md.render('段落');
  const host = doc.createElement('div');
  host.appendChild(frag);
  assert.equal(host.textContent, '段落', 'fragment 可直接挂载');
});

test('ZC.markdown 在 init 后存在且三个函数齐全，init 可重复调用', () => {
  const ctx = boot();
  assert.deepEqual(Object.keys(ctx.ZC.markdown).sort(), ['extractText', 'render', 'renderInline']);
  const entry = ctx.ZC.modules.find((m) => m.name === 'markdown');
  assert.doesNotThrow(() => entry.module.init({ zc: ctx.ZC }));
  assert.equal(typeof ctx.ZC.markdown.render('x'), 'object');
});

test('词条：markdown.* 中英键集一致、占位符一致、代码引用的键都存在', () => {
  const ctx = boot();
  const table = ctx.ZC.strings();
  const zh = Object.keys(table.zh).filter((k) => k.indexOf('markdown.') === 0).sort();
  const en = Object.keys(table.en).filter((k) => k.indexOf('markdown.') === 0).sort();
  assert.ok(zh.length >= 4, '词条已合并: ' + zh.join(','));
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key));
  const used = [];
  const re = /mdT\("([a-zA-Z0-9]+)"/g;
  let m;
  while ((m = re.exec(SOURCE))) used.push(m[1]);
  const reNote = /mdNote\(ctx, "([a-zA-Z0-9]+)"\)/g;
  while ((m = reNote.exec(SOURCE))) used.push(m[1]);
  assert.ok(used.length >= 4, '收集到词条引用: ' + used.join(','));
  used.forEach((key) => {
    assert.ok(table.zh['markdown.' + key] !== undefined, 'zh 缺 markdown.' + key);
    assert.ok(table.en['markdown.' + key] !== undefined, 'en 缺 markdown.' + key);
  });
});

/* ======================================================================
 * 分片静态守卫（与骨架守卫同口径）
 * ====================================================================== */
/* 剥注释（保留换行），字符串与正则字面量保留；口径同 tests/community-view-skeleton.test.cjs */
function stripComments(src) {
  const out = [];
  let i = 0;
  let prev = '';
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out.push('\n');
        i += 1;
      }
      i += 2;
      out.push(' ');
    } else if (c === '\'' || c === '"' || c === '`') {
      const quote = c;
      out.push(c);
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        out.push(src[i]);
        i += 1;
      }
      out.push(quote);
      i += 1;
      prev = quote;
    } else {
      out.push(c);
      i += 1;
      if (!/\s/.test(c)) prev = c;
    }
  }
  return out.join('');
}

test('分片顶层只有声明与一行 ZC.register(，无禁用接口，无敏感字面量', () => {
  const CODE = stripComments(SOURCE);
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\()/;
  const offenders = [];
  CODE.split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, [], '顶层出现声明以外的语句');
  assert.equal((CODE.match(/ZC\.register\(/g) || []).length, 1, 'ZC.register 恰好一行');
  const forbidden = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/\bouterHTML\b/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write\s*\(/, 'document.write'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'], [/\bsetInterval\b/, 'setInterval'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, '伪协议字面量'],
    /* setTimeout 已放行：代码复制钮的「已复制」1500ms 回滚需要它（2026-12-29 C36 口径，
       渲染本身仍保持同步零异步，定时器只用于文案回滚）。 */
  ];
  const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口: ' + hits.join('、'));
  assert.ok(!/github\.com/i.test(SOURCE), '分片源码不出现完整仓库域名字面量');
  assert.ok(!/https?:\/\//.test(SOURCE), '分片源码不出现完整协议串字面量');
  assert.ok(!/(?<!\w)161(?!\w)/.test(SOURCE), '分片源码不出现孤立帖号');
  assert.ok(!/#161\b/.test(SOURCE), '分片源码不出现帖号引用');
});

/* 至少一例锁定「分片必须同时通过既有骨架守卫」的联动：装载全部分片后跑骨架式的结构断言 */
test('与既有骨架联动：装载后 ZC 命名空间、模块登记与原文档结构不受影响', () => {
  const H = require('./helpers/community-view-harness.cjs');
  const { html, parts } = H.assemble();
  assert.ok(parts.includes('46-markdown.js'), '分片参与拼接');
  assert.ok((html.match(/<script>/g) || []).length === 1, '仍是单 script 文档');
  const script = H.extractScript(html);
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'community-markdown-assembled.js' }), '拼接脚本可解析');
  assert.ok(!/github\.com/i.test(html) && !/https?:\/\//.test(html), '拼接文档无敏感字面量');
});
