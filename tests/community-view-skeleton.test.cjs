'use strict';
/* tests/community-view-skeleton.test.cjs —— 社区视图页骨架（src/community-view/ 分片）的离线回归。
 * 夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 的 DOM 桩 + 假时钟
 * + 可编程的假 window.zcode.callTool）。不读也不写 plugins/ 顶层产物。
 * 覆盖：拼接与文档结构、九个挂载点顺序、四态（loading / empty / error＋重试 / ready）、
 * 代次丢弃（旧回包不覆盖新状态）、缺宿主桥的 unsupported、静态守卫（顶层只有声明、禁用接口、
 * 无参考仓库地址与帖号）、文案表中英对齐、语言切换与回退。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, assemble, extractScript, hangTool, callsOf } = H;

const { html: DOC, parts } = assemble();
const SCRIPT = extractScript(DOC);

/* 剥掉注释（保留换行），供静态守卫用；字符串与正则字面量原样保留（页面脚本不用正则字面量） */
function stripComments(src) {
  const out = [];
  let i = 0;
  let prev = '';   // 上一个有意义的字符：区分正则字面量的起点与除号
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
    } else if (c === '/' && '=([{,;:!?&|~^%<>*-+'.includes(prev)) {
      out.push(c);
      i += 1;
      let inClass = false;
      while (i < src.length && (inClass || src[i] !== '/')) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        if (src[i] === '[') inClass = true;
        if (src[i] === ']') inClass = false;
        out.push(src[i]);
        i += 1;
      }
      out.push('/');
      i += 1;
      prev = 'x';
    } else {
      out.push(c);
      i += 1;
      if (!/\s/.test(c)) prev = c;
    }
  }
  return out.join('');
}
const CODE = stripComments(SCRIPT);

const EMPTY_LIST = { ok: true, items: [] };
const LIST_ONE = { ok: true, items: [{ number: 1, title: 'demo' }] };
const TOOLS_OK = { community_list: EMPTY_LIST, community_ready: { ok: true } };
const MOUNT_IDS = ['zc-toolbar', 'zc-resilience', 'zc-banner', 'zc-filters', 'zc-ticker', 'zc-quick', 'zc-hub', 'zc-composer', 'zc-toast', 'zc-dialog'];
/* C22 起快捷建话题槽位（#zc-quick）的归属（顶层 vs 挪进左列）归 54-list：本套件对九个骨架
 * 槽位断言「过滤出 MOUNT_IDS 后的相对次序」，#zc-quick 在不在顶层都不影响本口径。 */
const mountIds = (view) => view.mountOrder().filter((id) => MOUNT_IDS.includes(id));

/* ======================================================================
 * 拼接与文档结构
 * ====================================================================== */
test('分片按文件名序拼接成完整 HTML 文档，style/script/body 恰好各一段', () => {
  assert.ok(parts[0] === '00-head.js', '00-head.js 必须排首位');
  for (const name of parts) assert.ok(H.PART_RE.test(name), '分片命名不匹配 NN-*.js: ' + name);
  for (const name of H.REQUIRED_PARTS) assert.ok(parts.includes(name), '缺分片 ' + name);
  assert.ok(DOC.startsWith('<!doctype html'), '产物以 <!doctype html 开头');
  assert.ok(DOC.trimEnd().endsWith('</html>'), '产物以 </html> 收尾');
  assert.equal((DOC.match(/<style>/g) || []).length, 1, '<style> 恰好一个');
  assert.equal((DOC.match(/<\/style>/g) || []).length, 1);
  assert.equal((DOC.match(/<script>/g) || []).length, 1, '<script> 恰好一个');
  assert.equal((DOC.match(/<\/script>/g) || []).length, 1);
  assert.equal((DOC.match(/<body>/g) || []).length, 1, '<body> 恰好一个');
  assert.equal((DOC.match(/<\/body>/g) || []).length, 1);
  assert.ok(DOC.includes('@container'), '响应式按容器宽度（container query）');
  assert.ok(!DOC.includes('prefers-reduced-motion'), '社区分片零「减少动态效果」判定（2026-12-18 站长裁定：所有动画忽略系统减少动态效果；2026-12-29 复刻审计把残留块全部摘除）');
});

test('脚本段可解析，启动调用恰好一处且在最后', () => {
  assert.doesNotThrow(() => new vm.Script(SCRIPT, { filename: 'community-view-skeleton.js' }));
  assert.equal(CODE.split('zcBoot();').length - 1, 1, 'zcBoot(); 恰好一处');
  const tail = CODE.slice(CODE.indexOf('zcBoot();'));
  assert.ok(/^zcBoot\(\);\n {2}\}\)\(\);\n$/.test(tail), '启动调用之后只剩 IIFE 收尾');
  const body = CODE.replace(/\n {2}\}\)\(\);\s*$/, '\n');
  assert.ok(body.length < CODE.length, '找到最外层 IIFE 的收尾');
  assert.ok(!/\)\s*\(\s*\)\s*[;,}]/.test(body), '分片里不出现立即执行的函数调用');
});

/* ======================================================================
 * 骨架与四态
 * ====================================================================== */
test('启动后九个挂载点按规格顺序建在 body 下，hub 内是列表与详情', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.deepEqual(mountIds(view), MOUNT_IDS);
  const hub = view.el('zc-hub');
  assert.deepEqual(hub.children.map((node) => node.id), ['zc-list', 'zc-detail']);
  assert.ok(view.el('zc-toolbar').textContent.includes('社区讨论'), '工具栏带标题');
  assert.equal(view.doc.documentElement.getAttribute('data-theme'), 'dark', '缺省深色');
  const light = await H.boot(TOOLS_OK, { theme: 'light' });
  assert.equal(light.doc.documentElement.getAttribute('data-theme'), 'light');
  const styled = await H.boot(TOOLS_OK, { styles: { '--color-primary': '#ff0000' } });
  assert.equal(styled.doc.documentElement.style.getPropertyValue('--color-primary'), '#ff0000', '宿主样式变量落到根元素');
});

test('初始落在 loading 态：骨架屏在场，先通知就绪再取列表（首屏不带 refresh＝先缓存后同步）', async () => {
  const hang = hangTool();
  const view = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(view.phase(), 'loading');
  assert.ok(view.qa('.zc-skeleton-row').length >= 1, '骨架屏行存在');
  assert.ok(view.qa('.zc-skel-lines.is-list .zc-skeleton-row').length >= 1, '骨架容器带 is-list 修饰类（列表卡宽度族 88/74/62 挂容器）');
  assert.ok(view.text().includes('正在连接 GitHub 同步全仓库 Issues 与 PRs...'), 'loading 标题照参考口径');
  assert.ok(view.text().includes('正在拉取 ByteRax/zcode-token-usage-statusbar 最新动态'), 'loading 副行带仓库 slug');
  const ready = callsOf(view, 'community_ready');
  assert.equal(ready.length, 1);
  assert.deepEqual(ready[0].input, { ready: true });
  const list = callsOf(view, 'community_list');
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].input, {}, '首屏取数不带 refresh（缓存秒开，cache 命中后才补发）');
});

test('空列表 → empty 态：文案与刷新按钮，点刷新重新取数', async () => {
  const view = await H.boot(TOOLS_OK);
  assert.equal(view.phase(), 'empty');
  assert.ok(view.text().includes('还没有话题'));
  const refresh = view.el('zc-refresh');
  assert.ok(refresh, '刷新按钮存在');
  assert.equal(refresh.textContent, '刷新');
  view.click('#zc-refresh');
  assert.equal(view.phase(), 'loading');
  assert.equal(callsOf(view, 'community_list').length, 2);
  await flush();
  assert.equal(view.phase(), 'empty', '再取仍为空则回到 empty');
});

test('非空列表 → ready 态：骨架退场、占位提示在场，骨架不崩', async () => {
  const view = await H.boot({ community_list: LIST_ONE, community_ready: { ok: true } });
  assert.equal(view.phase(), 'ready');
  assert.equal(view.qa('.zc-skeleton-row').length, 0);
  assert.ok(view.text().includes('列表已就绪'));
  assert.ok(view.el('zc-list'));
  assert.deepEqual(mountIds(view), MOUNT_IDS, 'ready 态挂载点原样保留');
});

test('工具回错误码 → error 态映射文案＋重试；超时走假时钟且定时器清零', async () => {
  const view = await H.boot({ community_list: { ok: false, error: 'host-unavailable' }, community_ready: { ok: true } });
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastError, 'host-unavailable');
  assert.ok(view.text().includes('社区服务暂时不可用'), '错误码映射成文案');
  const retry = view.el('zc-retry');
  assert.ok(retry, '重试按钮存在');
  assert.equal(retry.textContent, '重新同步');
  const openRepo = view.el('zc-open-repo');
  assert.ok(openRepo, '错误卡带「前往仓库查看」外跳钮');
  view.click('#zc-retry');
  assert.equal(view.phase(), 'loading', '重试先回到 loading');
  await flush();
  assert.equal(view.phase(), 'error', '仍失败则回错误态');
  assert.equal(callsOf(view, 'community_list').length, 2);

  const hang = hangTool();
  const slow = await H.boot({ community_list: hang, community_ready: { ok: true } });
  assert.equal(slow.clock.pending(), 1, '取数期间恰一个定时器');
  slow.advance(60000);   /* community_index load 的超时兜底 60s（首建索引逐页取数；其余工具仍 15s） */
  await flush();   // settle 的 resolve 要等一个微任务才落到状态里
  assert.equal(slow.phase(), 'error');
  assert.equal(slow.state().lastError, 'timeout');
  assert.ok(slow.text().includes('请求超时'));
  assert.equal(slow.clock.pending(), 1, '结算后 API 超时定时器清空（finally 语义）；余 1 枚是自动同步节拍');
  slow.zc.fgSync.stop();   /* 隔离：本用例只验 API 超时语义——停掉自动同步在错误态的自动重试（它会再发一笔挂起的取数） */
  slow.click('#zc-retry');
  assert.equal(slow.clock.pending(), 1, '重试再起一个定时器');
  slow.advance(60000);
  await flush();
  assert.equal(slow.phase(), 'error');
  assert.equal(slow.clock.pending(), 0);
});

test('挂起期间重试：代次递增，旧代次的迟到回包被丢弃', async () => {
  const hangs = [];
  const tool = () => { const h = hangTool(); hangs.push(h); return h; };
  const view = await H.boot({ community_list: tool, community_ready: { ok: true } });
  assert.equal(view.phase(), 'loading');
  assert.equal(view.state().generation, 1);
  view.click('#zc-retry');   // loading 视图里保留重试，兜住慢请求
  assert.equal(view.state().generation, 2, '重试使代次递增');
  assert.equal(callsOf(view, 'community_list').length, 2);
  hangs[0].resolve(EMPTY_LIST);   // 旧代次的回包此刻才到
  await flush();
  assert.equal(view.phase(), 'loading', '旧代次结果不得覆盖新状态');
  assert.equal(view.state().generation, 2);
  hangs[1].resolve(LIST_ONE);   // 当前代次回包
  await flush();
  assert.equal(view.phase(), 'ready', '当前代次结果生效');
});

test('window.zcode 缺席 → unsupported 错误态，不抛未捕获异常', async () => {
  const view = await H.boot({ community_list: LIST_ONE }, { bridge: false });
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastError, 'unsupported');
  assert.ok(view.text().includes('当前宿主不支持'));
  assert.equal(view.calls.length, 0, '缺桥时一次工具调用都不发');
  view.click('#zc-retry');   // 缺桥时重试也不得抛
  await flush();
  assert.equal(view.phase(), 'error');
  assert.equal(view.state().lastError, 'unsupported');
});

/* ======================================================================
 * 静态守卫
 * ====================================================================== */
test('分片顶层只有声明与命名空间定义，初始化表达式只能是字面量', () => {
  // 唯一的例外：window.ZC = ZC（命名空间定义）与最后一条 zcBoot();（上一条用例钉了它恰一处、在最后）
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const offenders = [];
  CODE.split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, []);
});

test('禁用的接口一个都不出现：不执行字符串、不联网、不碰存储', () => {
  const forbidden = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/\bouterHTML\b/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write\s*\(/, 'document.write'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'], [/\bimportScripts\b/, 'importScripts'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'], [/\bsetInterval\b/, 'setInterval'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, 'javascript: 伪协议'],
  ];
  const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口：' + hits.join('、'));
});

test('整份文档不出现参考仓库地址、帖号 161、外链 URL', () => {
  assert.ok(!/elvisc06\/antigravity-context-viewer\/(?:issues|pulls)/i.test(DOC), '参考仓库 issues/pulls 地址');
  assert.ok(!/github\.com/i.test(DOC), '不出现任何 GitHub 仓库地址');
  assert.ok(!/https?:\/\//.test(DOC), '文档不出现任何外链 URL');
  assert.ok(!/#161\b/.test(DOC), '#161');
  assert.ok(!/ISSUE_NUMBER\s*=\s*161\b/.test(DOC), 'ISSUE_NUMBER = 161');
  assert.ok(!/(?<!\w)161(?!\w)/.test(DOC), '孤立的帖号 161');
  assert.ok(!/\beval\s*\(/.test(DOC) && !/new\s+Function\s*\(/.test(DOC), '文档不出现 eval / new Function');
});

test('font-size 值含 px/pt 绝对长度时必须引用字号 Token（对齐 check_ui_consistency 的 font-size-raw 棘轮）', () => {
  // 同口径：scripts/check_ui_consistency.py FONT_SIZE_EXEMPT——值里出现 px/pt 且不含豁免 Token 即违规；
  // em/rem/% 等相对单位与 inherit 不计（相对单位挂在 body 的 Token 字号上，不属散落写死）。
  const re = /font-size\s*:\s*([^;}]{0,200})/g;
  const exempt = ['var(--ui-font-size', 'var(--text-ui-', 'var(--zu-ui-fs-'];
  const hits = [];
  let m;
  while ((m = re.exec(DOC))) {
    if (/\d\s*(?:px|pt)\b/i.test(m[1]) && !exempt.some((p) => m[1].includes(p))) {
      hits.push(m[0].replace(/\s+/g, ' ').trim().slice(0, 80));
    }
  }
  assert.deepEqual(hits, [], 'font-size 出现未走字号 Token 的绝对长度：' + hits.join(' | '));
});

/* ======================================================================
 * 文案
 * ====================================================================== */
test('文案表：中英键集一致、占位符一致、代码引用键与错误码键都存在', () => {
  const tableMatch = SCRIPT.match(/var ZC_I18N = (\{[\s\S]*?\n    \});\n/);
  assert.ok(tableMatch, '找到文案表 ZC_I18N');
  const table = vm.runInNewContext('(' + tableMatch[1] + ')');
  const zh = Object.keys(table.zh).sort();
  const en = Object.keys(table.en).sort();
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 的占位符中英不一致');
  });
  const used = new Set();
  const re = /(?:zcT|ZC\.t)\(\s*"([a-z0-9][a-zA-Z0-9]*(?:\.[A-Za-z0-9]+)+)"/g;
  let hit;
  while ((hit = re.exec(CODE))) used.add(hit[1]);
  assert.ok(used.size >= 5, '实际收集到的键数量合理');
  const missing = [...used].filter((key) => !Object.prototype.hasOwnProperty.call(table.zh, key)).sort();
  assert.deepEqual(missing, [], '代码引用了不存在的文案键');
  const codesMatch = SCRIPT.match(/var ZC_ERROR_CODES = (\{[^\n]*\});/);
  assert.ok(codesMatch, '找到错误码表 ZC_ERROR_CODES');
  const codes = vm.runInNewContext('(' + codesMatch[1] + ')');
  Object.keys(codes).forEach((code) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, 'error.' + code), 'zh 缺 error.' + code);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, 'error.' + code), 'en 缺 error.' + code);
  });
});

test('语言切换：zh 缺省、en 识别、缺键回退、占位符替换', () => {
  const view = H.loadView({ noBoot: true });
  const ZC = view.zc;
  assert.equal(ZC.state.lang, 'zh', 'zh 缺省');
  assert.equal(ZC.t('state.empty.title'), '还没有话题');
  ZC.setLang('en-US');
  assert.equal(ZC.state.lang, 'en');
  assert.equal(ZC.t('state.empty.title'), 'No topics yet');
  assert.equal(view.doc.title, 'Community Hub', '标题跟语言走（C49 起 en 为 Community Hub）');
  assert.equal(view.doc.documentElement.getAttribute('lang'), 'en');
  const table = ZC.strings();
  const saved = table.en['app.title'];
  delete table.en['app.title'];
  assert.equal(ZC.t('app.title'), '社区讨论', '当前语言缺键回退另一语言');
  table.en['app.title'] = saved;
  ZC.strings({ zh: { 'test.hello': '你好，{name}' }, en: { 'test.hello': 'Hi, {name}' } });
  assert.equal(ZC.t('test.hello', { name: 'zc' }), 'Hi, zc', '词条合并与占位符替换');
  ZC.setLang('zh-CN');
  assert.equal(ZC.t('test.hello', { name: 'zc' }), '你好，zc');
  assert.equal(ZC.t('missing.key'), 'missing.key', '缺键回退键名不抛错');
});

test('宿主上下文定语言：locale 缺席时落 navigator.language，再缺省 zh', async () => {
  const en = await H.boot(TOOLS_OK, { locale: 'en-GB' });
  assert.equal(en.zc.state.lang, 'en');
  assert.ok(en.text().includes('No topics yet'));
  const nav = await H.boot(TOOLS_OK, { locale: null });   // hostContext 无 locale → navigator.language 兜底
  assert.equal(nav.zc.state.lang, 'zh');
});
