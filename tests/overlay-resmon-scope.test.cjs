/* 产物级作用域 lint（v500）：05-perf-* / 05-resmon-* 分片里调用的自由标识符，必须在 overlay.js 外层 IIFE
   的顶层有声明，或是 JS / 浏览器内建。

   为什么需要：分片单测都是 VM 切片 + 桩，依赖由测试自己补齐，会掩盖「引用了别的分片里嵌套函数内的局部名字」
   这类只在真机才暴露的 ReferenceError（2026-11-29 实证：设置分片引用了 00 分片 sysmonTipHtml 内的 sAttr，
   单测桩提供了同名替身所以全绿，部署后真机 diag 立刻出现 rcSetErr="sAttr is not defined"）。

   判定方法（无第三方解析器）：每个分片都是外层 IIFE（或 instance 闭包）里的一个片段，按括号深度找片段的顶层
   声明（见 productTopLevel）；全部 31 个分片处在同一个 IIFE 作用域，所以顶层名集合 = 各分片顶层声明之并集。
   扫描调用前先剥离注释、字符串与正则字面量，避免把注释文字和正则里的 `(name)(` 当成调用。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'overlay');
const product = fs.readFileSync(path.join(ROOT, 'overlay.js'), 'utf8');
const ALL_SHARDS = fs.readdirSync(SRC).filter((f) => /^\d\d-.*\.js$/.test(f)).sort();
const NEW_SHARDS = ALL_SHARDS.filter((f) => /^05-(perf|resmon)-/.test(f));

const BUILTIN = new Set(('Object Array JSON Math String Number Boolean Date RegExp Error TypeError RangeError Promise Map Set WeakMap WeakSet ' +
  'Symbol Proxy Reflect Float64Array isFinite isNaN parseInt parseFloat encodeURIComponent decodeURIComponent encodeURI decodeURI ' +
  'setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame requestIdleCallback ' +
  'cancelIdleCallback queueMicrotask structuredClone atob btoa TextEncoder TextDecoder AbortController URL URLSearchParams ' +
  'Blob File FileReader getComputedStyle matchMedia fetch alert confirm').split(/\s+/));
const BROWSER = new Set(('window document console navigator localStorage sessionStorage performance globalThis self top parent ' +
  'MutationObserver ResizeObserver PerformanceObserver IntersectionObserver DOMParser Image HTMLElement Element Node Event ' +
  'CustomEvent KeyboardEvent MouseEvent PointerEvent FocusEvent DataTransfer FileList getSelection visualViewport history ' +
  'location screen innerWidth innerHeight devicePixelRatio').split(/\s+/));
const KEYWORD_CALL = new Set('function if for while switch catch return typeof await new delete void do else yield throw'.split(' '));
const ID = '[A-Za-z_$][\\w$]*';
const ID_RE = new RegExp('^' + ID);

/* 剥离注释 / 字符串 / 模板串 / 正则字面量（保留换行，便于定位） */
function stripLiterals(src) {
  let out = '', i = 0, state = 'code', quote = '';
  let lastSig = '';   // 代码态上一个有效字符（用于区分除号与正则）
  const regexAllowed = () => { if (!lastSig) return true; if ('(,=:[!&|?{};+-*%<>~^'.indexOf(lastSig) >= 0) return true; const tail = out.slice(Math.max(0, out.length - 12)).trimEnd().split(/\s+/).pop() || ''; return /^(return|typeof|case|in|of|new|delete|void|do|else|instanceof|yield|await)$/.test(tail); };
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '"' || c === "'") { state = 'str'; quote = c; out += ' '; i++; continue; }
      if (c === '`') { state = 'tpl'; out += ' '; i++; continue; }
      if (c === '/' && regexAllowed()) { state = 're'; out += ' '; i++; continue; }
      if (!/\s/.test(c)) lastSig = c;
      out += c; i++; continue;
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += '\n'; } i++; continue; }
    if (state === 'block') { if (c === '*' && d === '/') { state = 'code'; i += 2; } else { if (c === '\n') out += '\n'; i++; } continue; }
    if (state === 'str' || state === 'tpl') {
      if (c === '\\') { i += 2; continue; }
      if (c === quote) { state = 'code'; out += ' '; lastSig = quote; i++; continue; }
      if (c === '\n') out += '\n';
      i++; continue;
    }
    if (state === 're') {
      if (c === '\\') { i += 2; continue; }
      if (c === '[') { state = 'reclass'; i++; continue; }
      if (c === '/') { state = 'code'; out += ' '; lastSig = '/'; i++; continue; }
      i++; continue;
    }
    if (state === 'reclass') { if (c === '\\') { i += 2; continue; } if (c === ']') state = 're'; i++; continue; }
  }
  return out;
}

/* 分片顶层声明：按括号深度判定，不看缩进。片段自己的顶层声明在「片段相对深度 0」；自包裹的分片
 * （(function () { … })() 模块写法）整体深一层；06 在末尾开出 instance 闭包、12 把它闭合。所以阈值取
 * max(片段的净括号深度, 片段里声明出现的最小深度)：闭包层的声明要算（07～11 分片都活在闭包里），
 * 函数体里的声明（深度 > 阈值）不算。
 * 为什么不再用缩进（2026-12-31 实证）：分片的顶层缩进并不统一——05-theme-client.js 多数声明缩进 1、却有一行
 * 顶格，按最小缩进取「基础缩进」会让整个分片的 25 个顶层名只剩 1 个；06/12 更是只收到 1/5 个（实际 72/149），
 * 新分片调用 zuThemeActiveIds 等真机可见的名字就被误报。反过来紧凑写法把函数体写在和顶层同一缩进上，缩进法
 * 把 05-theme-session.js 工厂函数里的 aiTps 等 23 个局部名当成了顶层名。一行多个声明、以 } 开头的行一并覆盖。 */
function productTopLevel() {
  const names = new Set();
  /* 粘性匹配：只在当前位置试一次（不带 y 的 g 正则从 lastIndex 向后搜，整文件逐位调用是 O(n²)） */
  const decl = new RegExp('(?:^|[^\\w$.])(?:function\\*?\\s+(' + ID + ')|(?:var|let|const)\\s+(' + ID + '))', 'gy');
  for (const shard of ALL_SHARDS) {
    const src = stripLiterals(fs.readFileSync(path.join(SRC, shard), 'utf8'));
    let net = 0;
    for (let i = 0; i < src.length; i++) { if (src[i] === '{') net++; else if (src[i] === '}') net--; }
    const found = [];   /* [名字, 所在深度] */
    let depth = 0;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (ch === '{') { depth++; continue; }
      if (ch === '}') { depth--; continue; }
      if ('fvlc'.indexOf(src[i + 1]) < 0) continue;   /* 声明关键字的首字母：其余位置不必试匹配 */
      decl.lastIndex = i;
      const m = decl.exec(src);
      if (m) { found.push([m[1] || m[2], depth]); i = decl.lastIndex - 1; }
    }
    const minDecl = found.length ? Math.min(...found.map((row) => row[1])) : 0;
    const threshold = Math.max(net, minDecl);
    for (const row of found) if (row[1] <= threshold) names.add(row[0]);
  }
  return names;
}
function localNames(src) {
  const names = new Set();
  const params = (list) => { for (const piece of list.split(',')) { const id = piece.trim().replace(/^\.\.\./, '').split('=')[0].trim().match(ID_RE); if (id) names.add(id[0]); } };
  for (const m of src.matchAll(new RegExp('\\bfunction\\*?\\s+(' + ID + ')', 'g'))) names.add(m[1]);
  for (const m of src.matchAll(/\b(?:var|let|const)\s+([^\n;]+)/g)) {
    /* 逗号分隔的多个声明符：只在括号深度 0 处切分（初始化式里的逗号不算） */
    let depth = 0, expectName = true, buf = '';
    const flush = () => { const id = buf.trim().match(ID_RE); if (id && expectName) names.add(id[0]); buf = ''; };
    for (const ch of m[1]) {
      if ('([{'.indexOf(ch) >= 0) depth++;
      else if (')]}'.indexOf(ch) >= 0) depth--;
      if (ch === ',' && depth === 0) { flush(); expectName = true; continue; }
      if (ch === '=' && depth === 0) { flush(); expectName = false; continue; }
      if (expectName) buf += ch;
    }
    flush();
  }
  for (const m of src.matchAll(/\(([^()]*)\)\s*=>/g)) params(m[1]);
  for (const m of src.matchAll(/function\s*\*?\s*[\w$]*\s*\(([^()]*)\)/g)) params(m[1]);
  for (const m of src.matchAll(new RegExp('catch\\s*\\(\\s*(' + ID + ')\\s*\\)', 'g'))) names.add(m[1]);
  return names;
}

test('top-level scan: process-level names are visible, nested helpers are not', () => {
  const top = productTopLevel();
  for (const name of ['zuRcOnFrame', 'zuPatchSync', 'zuPerfMark', 'zuPatchWrapSignals', 'ZU_RC_METRICS', 'state', 'instances', 'L', 'stale']) {
    assert.ok(top.has(name), name + ' 应是产品顶层声明');
  }
  assert.equal(top.has('sAttr'), false, 'sAttr 是 00 分片嵌套函数内的局部名');
});

test('new shards only call names declared at product top level or builtins', () => {
  assert.equal(NEW_SHARDS.length, 19, '资源中心分片数（10 个 05-perf-*：P1 的 05-perf-hud-core／05-perf-hud-ui＋P2 engine 的 05-perf-metrics／05-perf-projection-core／05-perf-projection-wire＋P3 固定面板的 05-perf-trace-panel-core／05-perf-trace-panel-ui；9 个 05-resmon-*，含 05-resmon-fastfetch 与 v852 主题页签数据面 05-resmon-theme）');
  const top = productTopLevel();
  const offenders = [];
  const CALL = new RegExp('(?<![.\\w$])(' + ID + ')\\s*\\(', 'g');
  for (const shard of NEW_SHARDS) {
    const raw = fs.readFileSync(path.join(SRC, shard), 'utf8');
    const src = stripLiterals(raw);
    const local = localNames(src);
    for (const m of src.matchAll(CALL)) {
      const name = m[1];
      if (KEYWORD_CALL.has(name) || local.has(name) || BUILTIN.has(name) || BROWSER.has(name) || top.has(name)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      offenders.push(shard + ':' + line + ' → ' + name);
    }
  }
  assert.deepEqual(offenders, [], '以下名字被调用但没有产品顶层声明（VM 测试桩会掩盖，真机必 ReferenceError）：\n' + offenders.join('\n'));
});
