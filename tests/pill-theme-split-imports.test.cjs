const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixtureExports = require('./helpers/pill-theme-fixture.cjs');
const compactChainExports = require('./helpers/pill-theme-compact-chain.cjs');
const barChainExports = require('./helpers/pill-theme-bar-chain.cjs');

/* 拆分测试文件的导入守卫。把三个最慢的浏览器夹具测试机械拆成九个文件时，丢过一个 delay 导入是真实发生过的事：
 * node --check 不报，真跑又只在「需要等待」的时序下才走到那一行，负载下才红。这里做词法核对——文件里当自由变量用的
 * 夹具与链式工厂导出名，必须在文件里有解构或声明。pill-theme 一族的九个测试文件全部盯上，不需要浏览器。 */
const SPLIT_FILES = [
  'tests/overlay-pill-theme.test.cjs',
  'tests/overlay-pill-theme-review-safety.test.cjs',
  'tests/overlay-pill-theme-regressions-misc.test.cjs',
  'tests/overlay-pill-theme-compact-settle.test.cjs',
  'tests/overlay-pill-theme-compact-interactions.test.cjs',
  'tests/overlay-pill-theme-speed-slot-narrow.test.cjs',
  'tests/overlay-pill-theme-speed-slot-probes.test.cjs',
  'tests/overlay-pill-theme-compact-speed-slot.test.cjs',
  'tests/overlay-pill-theme-speed-slot.test.cjs',
];
const EXPORTED = new Set([
  ...Object.keys(fixtureExports), ...Object.keys(compactChainExports), ...Object.keys(barChainExports),
]);

// 把源码里「不算变量使用」的部分抹成空白：注释整段去掉，字符串只剩空壳，模板字面量只剩 ${…} 里的表达式
// （那里面是真代码）。逐字符扫描而不是一串正则：正则分不清 // 在注释里还是字符串里，还会把 `${delay(100)}`
// 整个抹掉。正则字面量按「前一个有意义字符」的惯例判断，判错了只影响它之后的同一行
function codeOnly(source) {
  const stack = [{ template: false, depth: 0 }];   // 模板的 ${} 里是代码，代码里又可以再有模板
  let out = '';
  let last = '';                                   // 最近写出的非空白字符，用来判断 / 是除号还是正则的开头
  for (let i = 0; i < source.length;) {
    const top = stack[stack.length - 1];
    const c = source[i];
    if (top.template) {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { stack.pop(); out += ' '; i += 1; continue; }
      if (c === '$' && source[i + 1] === '{') { stack.push({ template: false, depth: 0 }); out += '  '; last = '('; i += 2; continue; }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== c && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      out += '  ';
      i = j + 1;
      continue;
    }
    if (c === '`') { stack.push({ template: true, depth: 0 }); out += ' '; i += 1; continue; }
    if (c === '/' && regexAllowed(last, out)) {
      let j = i + 1;
      let inClass = false;
      for (; j < source.length && source[j] !== '\n'; j += 1) {
        if (source[j] === '\\') { j += 1; continue; }
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        else if (source[j] === '/' && !inClass) break;
      }
      j += 1;
      while (j < source.length && /[\w$]/.test(source[j])) j += 1;   // 旗标
      out += ' ';
      i = j;
      continue;
    }
    if (c === '{') top.depth += 1;
    else if (c === '}') {
      if (top.depth === 0 && stack.length > 1) { stack.pop(); out += '  '; last = ')'; i += 1; continue; }
      top.depth -= 1;
    }
    out += c;
    if (!/\s/.test(c)) last = c;
    i += 1;
  }
  return out;
}

function regexAllowed(last, out) {
  // 关键词前面不能是变量名的一部分（begin / 2 里的 in）或点（x.delete / 2 里的 delete 是属性名）
  return last === '' || '([{,;=:?!&|+-*%<>~^'.includes(last)
    || /(?<![\w$.])(?:return|case|typeof|delete|void|in|of|new|do|else|yield|await)\s*$/.test(out);
}

// 括号配对：code[start] 是 '('，返回配对的 ')' 的下标，找不到返回 -1。codeOnly 已把字符串、注释、正则抹成空白，
// 括号是平衡的
function closeParen(code, start) {
  let depth = 0;
  for (let i = start; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')' && (depth -= 1) === 0) return i;
  }
  return -1;
}

// 按最外层的逗号切分：默认值里的逗号（a = pick(1, 2)）、括号、花括号、方括号里的不算
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < text.length; i += 1) {
    if ('([{'.includes(text[i])) depth += 1;
    else if (')]}'.includes(text[i])) depth -= 1;
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(at, i));
      at = i + 1;
    }
  }
  parts.push(text.slice(at));
  return parts;
}

// 找出代码里的绑定：声明出来的名字（declared），与方法定义所在的位置（methodAt）。
// 括号后面直接跟 => 或函数体的才是形参表，调用与 if / for / while / switch 的括号不算
function bindings(code) {
  const declared = new Set();
  const methodAt = new Set();
  const addParams = (text) => splitTop(text).forEach((part) => {
    const name = part.trim().match(/^(?:\.\.\.)?([\w$]+)/);   // 去掉剩余参数符号与默认值
    if (name) declared.add(name[1]);
  });
  const addDestructured = (text) => splitTop(text).forEach((part) => {
    const name = part.trim().split(':').pop().trim().match(/^([\w$]+)/);   // 别名解构 const { delay: sleep } 声明的是 sleep
    if (name) declared.add(name[1]);
  });
  for (const match of code.matchAll(/(?:const|let|var)\s*\{([^{}]*)\}/g)) addDestructured(match[1]);
  // 命名声明；生成器函数的星号前后都可有可无空白（function* delay、function *delay、function*delay）
  for (const match of code.matchAll(/(?:const|let|var|class)\s+([\w$]+)|function(?:\s*\*\s*|\s+)([\w$]+)/g)) {
    declared.add(match[1] || match[2]);
  }
  for (const match of code.matchAll(/([\w$]+)\s*=>/g)) declared.add(match[1]);   // 单个形参、不带括号的箭头函数
  for (let i = 0; i < code.length; i += 1) {
    if (code[i] !== '(') continue;
    const end = closeParen(code, i);
    if (end < 0) break;
    const after = code.slice(end + 1).match(/^\s*(=>|\{)/);
    const head = code.slice(0, i).trimEnd();
    const isStatementHead = /(?:\b(?:if|for|while|switch|with)|\bfor\s+await)$/.test(head);
    if (after && !isStatementHead) {
      if (after[1] === '{') {
        // 方法定义（含 get / set）与 catch：括号前紧挨着的标识符是方法名，不是变量使用
        const name = head.match(/([\w$]+)$/);
        if (name && name[1] !== 'function') methodAt.add(head.length - name[1].length);
      }
      const inner = code.slice(i + 1, end);
      if (/^\s*\{[^{}]*\}\s*$/.test(inner)) addDestructured(inner.trim().slice(1, -1));   // 解构形参 ({ a, b }) => …
      else addParams(inner);
    }
  }
  return { declared, methodAt };
}

// 夹具导出名当自由变量用。不算使用的五种：属性访问（obj.delay、obj?.delay；...delay 是展开，算使用）、
// 对象字面量的键（{ delay: 1 }）、方法定义的名字（reset() {}）、break / continue 的跳转标签
const usedAsVariable = (code, name, methodAt) => [...code.matchAll(new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'g'))].some((match) => {
  const head = code.slice(0, match.index).trimEnd();
  const isProperty = /(?<!\.)\.$/.test(head);
  const isKey = (head.endsWith('{') || head.endsWith(',')) && /^\s*:/.test(code.slice(match.index + name.length));
  // 跳转标签必须与 break / continue 同一行（中间只有空格或制表符）：不带分号的 break 换行之后才是自由变量
  const isJumpTarget = /\b(?:break|continue)[ \t]*$/.test(code.slice(0, match.index));
  return !isProperty && !isKey && !isJumpTarget && !methodAt.has(match.index);
});

const missingImports = (source) => {
  const code = codeOnly(source);
  const { declared, methodAt } = bindings(code);
  return [...EXPORTED].filter((name) => usedAsVariable(code, name, methodAt) && !declared.has(name));
};

test('split pill-theme test files import every fixture export they use', () => {
  const root = path.resolve(__dirname, '..');
  for (const rel of SPLIT_FILES) {
    const missing = missingImports(fs.readFileSync(path.join(root, rel), 'utf8'));
    assert.deepEqual(missing, [], `${rel} 用到了没有导入的夹具导出：${missing.join('、')}`);
  }
});

test('the import guard itself notices a dropped import', () => {
  // 自证：把 speed-slot 的 delay 导入拿掉，守卫必须报出来；原样则什么都不报
  const fixed = "const { skipReason, delay } = require('./helpers/pill-theme-fixture.cjs');\nt(async () => { await delay(100); });\n";
  assert.deepEqual(missingImports(fixed), []);
  assert.deepEqual(missingImports(fixed.replace(', delay }', ' }')), ['delay']);
  // 调用的实参不是形参：run(delay) 里的 delay 仍是自由变量
  assert.deepEqual(missingImports("t(async () => { await run(delay); });\n"), ['delay']);
  assert.deepEqual(missingImports("t('waits', async function (delay) { await run(delay); });\n"), []);
  // 声明的几种写法都认：形参、catch、剩余参数、解构形参、别名解构
  assert.deepEqual(missingImports("const { delay: sleep } = require('./helpers/pill-theme-fixture.cjs');\n"
    + "t(async (delay) => { try { await sleep(delay); } catch (payload) { console.log(payload); } });\n"), []);
  assert.deepEqual(missingImports("function pick(...reset) { return reset; }\nt(({ themes }) => pick(themes));\n"), []);
  // 模板字面量里的表达式是真代码；字面文字、注释（整行与行尾）、字符串、正则字面量、对象字面量的键、
  // 属性访问都不是变量使用。夹具导出里有 payload、reset 这类日常用词，这些边界判错就是假红
  const [first, second] = [...EXPORTED];
  const all = [...EXPORTED];
  assert.deepEqual(missingImports(`t(async () => { await log(\`\${${first}(100)}\`); });\n`), [first]);
  assert.deepEqual(missingImports(`t(() => log(\`\${${first}}\`));\n`), [first], '模板里只有一个裸标识符时不能被当成形参');
  assert.deepEqual(missingImports(`t(() => log(\`${all.join(' ')}\`));\n`), [], '字面文字不算');
  assert.deepEqual(missingImports(`t(() => { const re = /['"]${first}/; return ${second}(); });\n`), [second], '正则里的引号不能把后面的代码带偏');
  assert.deepEqual(missingImports(`const opts = { ${all.map((name) => `${name}: 1`).join(', ')} };\nt(() => opts);\n`), []);
  assert.deepEqual(missingImports(`const probe = 1;   // ${all.join(' ')}\n/* ${all.join(', ')} */\nt(() => probe);\n`), []);
  assert.deepEqual(missingImports(`const text = '${first} // ${second}';\nt(() => text);\n`), []);
  assert.deepEqual(missingImports(`const fixtures = require('./helpers/pill-theme-fixture.cjs');\nt(() => fixtures.${first}());\n`), []);
  assert.deepEqual(missingImports(`const { ${second}: ${first} } = require('./helpers/pill-theme-fixture.cjs');\nt(() => ${first}());\n`), [],
    '别名解构声明的是冒号右边那个名字');
  // 方法定义的名字不是变量使用（reset、delay 是常用方法名）；同名方法与自由变量并存时，自由变量那一处照报
  assert.deepEqual(missingImports('class Fake {\n  reset() { return 1; }\n  get delay() { return 2; }\n  set delay(value) {}\n}\n'
    + 't(() => { const o = { choose() {} }; return new Fake(); });\n'), []);
  assert.deepEqual(missingImports('t(() => { const o = { reset() {} }; return o.reset() + reset; });\n'), ['reset']);
  // ...delay 是展开，不是属性访问；if / for / while 的括号不是形参表；默认值里带逗号或括号的形参照样认
  assert.deepEqual(missingImports('t(() => ({ ...delay }));\n'), ['delay']);
  assert.deepEqual(missingImports('t(() => { if (reset) { for (const item of reset) { run(item); } } while (payload) {} });\n'),
    ['payload', 'reset']);
  assert.deepEqual(missingImports('t((a = pick(1, 2), delay = { x: 1 }) => delay + a);\n'), []);
  assert.deepEqual(missingImports('t((a = pick(1, 2)) => run(delay));\n'), ['delay']);
  assert.deepEqual(missingImports('t(delay => run(delay));\n'), [], '不带括号的单个形参');
  // 文件里自己声明了一个与导出同名的变量，不算漏导入
  assert.deepEqual(missingImports('const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));\nt(async () => { await delay(10); });\n'), []);
  // 标识符以关键字结尾时后面的 / 是除号；break / continue 的跳转标签不是变量使用；
  // 生成器函数的星号前后有没有空白都认得
  assert.deepEqual(missingImports('const h = begin / 2 + delay(1);\nt(() => h);\n'), ['delay']);
  assert.deepEqual(missingImports('t(() => { delay: for (;;) { break delay; } });\n'), []);
  assert.deepEqual(missingImports('function* delay(ms) { yield ms; }\nt(() => delay(1));\n'), []);
  // 属性名与关键字同名时后面的 / 仍是除号；不带分号的 break 换行之后不是跳转标签
  assert.deepEqual(missingImports('const h = x.delete / 2 + delay(1);\nt(() => h);\n'), ['delay']);
  assert.deepEqual(missingImports('t(() => { for (;;) break\ndelay(1); });\n'), ['delay']);
});
