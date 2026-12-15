'use strict';
/* 去注释转换的独立裁判（/goal 构建安全 2.0 §9）：用 vendored acorn 从零解析原文与转换候选，
 * 做「语法可解析 + AST 等价 + Token 等价 + 注释域重构」四重核对。它不复用、也不信任
 * scripts/js_strip_comments.py 的任何实现细节——注释域来自 acorn，保留策略在此独立重述，
 * 两边策略漂移会直接 FAIL。stdin 收 {"jobs":[{label, original, stripped}]}，stdout 只出一个
 * JSON：{"results":[{label, ok, checks:{parseOriginal, parseStripped, astEqual, tokensEqual,
 * reconstruct}, error}]}。acorn 与 LICENSE 在 scripts/vendor/acorn/（仅开发/发布工具链用，
 * 不随插件或 Release 分发，不在运行时加载路径上）。 */
const crypto = require('crypto');
const path = require('path');
const acorn = require(path.join(__dirname, 'vendor', 'acorn', 'acorn.js'));

const ACORN_VERSION = '8.14.1';   // 与 scripts/vendor/acorn/README、THIRD_PARTY_NOTICES.md 同源；漂移即 FAIL
const PARSE_OPTS = { ecmaVersion: 'latest', allowHashBang: true, locations: false };
const LEDGER_LINE_RE = /^\s*var\s+VERSION\s*=\s*"[^"]*"\s*;\s*$/;
const LINE_TERMINATOR_RE = /[\n\r\u2028\u2029]/g;

/* 结构哈希：显式栈逐节点流式喂 SHA-256，不构造整棵 AST 的序列化大字符串（全量字符串化会把
 * overlay 一项撑到 ~2.8GiB 堆，撞 check_all 的 2048MB 进程看门狗）。类型标签进哈希，杜绝
 * BigInt(1n) 与字符串 "1n" 之类的跨类型同形碰撞。键序无关（排序后先键名后值）。 */
function hashValue(root) {
  const hash = crypto.createHash('sha256');
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    if (value === null) {
      hash.update('N;');
      continue;
    }
    switch (typeof value) {
      case 'number':
        hash.update('n' + value + ';');
        continue;
      case 'string':
        hash.update('s' + value.length + ':' + value);
        continue;
      case 'boolean':
        hash.update(value ? 'b1' : 'b0');
        continue;
      case 'bigint':
        hash.update('B' + value.toString() + ';');
        continue;
      case 'object':
        break;
      default:
        hash.update('u;');   // undefined
        continue;
    }
    if (Array.isArray(value)) {
      hash.update('a' + value.length + '[');
      for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      continue;
    }
    /* 位置元数据（start/end）不参与比较；raw/regex/template 值等语义字段全参与。
     * 不用 delete：对数百万 AST 节点 delete 会把对象全部打成字典模式，实测把峰值撑到 ~2.9GiB。 */
    let keys = Object.keys(value).sort();
    if (keys.length && keys[keys.length - 1] === 'start' || keys.indexOf('end') >= 0) {
      keys = keys.filter((k) => k !== 'start' && k !== 'end');
    }
    hash.update('o' + keys.length + '{');
    for (let i = keys.length - 1; i >= 0; i--) {
      stack.push(value[keys[i]]);
      stack.push(keys[i]);
    }
  }
  return hash.digest('hex');
}

function hashList(items) {
  const hash = crypto.createHash('sha256');
  hash.update('l' + items.length + '[');
  for (const item of items) hash.update('s' + item.length + ':' + item);
  return hash.digest('hex');
}

/* 与 js_strip_comments 的保留策略逐条对齐的独立重述：块注释 /*! / @license / @preserve 保留；
 * 行注释 //# 保留；VERSION 台账行（该行到注释为止形如 var VERSION = "...";）的行注释保留；
 * 其余块注释换成注释内等量的行终止符（无则一个空格），行注释整体删除。 */
function expectedFromOriginal(original, comments) {
  /* 与 js_strip_comments 逐条对齐的保留策略（独立重述，两边漂移即 FAIL）：
   * - 行注释：#! 首行（acorn 把它当行注释上报且 text 不含 #! 前缀）、//# 指令、
   *   「该行到注释为止」形如 var VERSION = "..."; 的台账行注释——行前缀按「已替换输出」
   *   计算（词法器的 line_prefix 看到的是替换后的文本），超 160 字符按词法器的哨兵不保留；
   * - 块注释：/*! 与含 @license/@preserve 的保留；其余换成注释内等量行终止符（无则一个空格）；
   * - 不保留的行注释整体删除。 */
  let expected = '';
  let pos = 0;
  for (const comment of comments) {
    if (comment.start < pos) throw new Error('overlapping comment spans from acorn');
    expected += original.slice(pos, comment.start);
    const source = original.slice(comment.start, comment.end);
    let keep = false;
    if (!comment.block) {
      if (comment.start === 0 && original.startsWith('#!')) {
        keep = true;
      } else if (comment.text.startsWith('#')) {
        keep = true;
      } else {
        const lineStart = expected.lastIndexOf('\n') + 1;
        const prefix = expected.slice(lineStart);
        keep = prefix.length <= 160 && LEDGER_LINE_RE.test(prefix);
      }
    } else {
      keep = comment.text.startsWith('!') || comment.text.includes('@license') ||
        comment.text.includes('@preserve');
    }
    if (keep) {
      expected += source;
    } else if (comment.block) {
      const terminators = (source.match(LINE_TERMINATOR_RE) || []).join('');
      expected += terminators.length > 0 ? terminators : ' ';
    }
    pos = comment.end;
  }
  expected += original.slice(pos);
  return expected;
}

function tokenKey(token) {
  const value = token.value;
  return token.type.label + '\u0000' +
    (value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
}

/* Token 流必须在 parse 时经 onToken 收集：acorn 的独立 tokenizer 没有语法上下文，
 * `obj.if() / 2` 的除号会被它误判成正则起点（与被审词法器同款病），而 parse 里的
 * 词法判定有解析器状态兜着，两边的 token 才可比。 */
function parseWithComments(input) {
  const comments = [];
  const tokens = [];
  const ast = acorn.parse(input, {
    ...PARSE_OPTS,
    onComment: (block, text, start, end) => comments.push({ block, text, start, end }),
    onToken: (token) => tokens.push(tokenKey(token)),
  });
  comments.sort((a, b) => a.start - b.start);
  return { ast, comments, tokens };
}

function runJob(job) {
  const checks = { parseOriginal: false, parseStripped: false, astEqual: false,
    tokensEqual: false, reconstruct: false };
  try {
    const original = parseWithComments(job.original);
    checks.parseOriginal = true;
    const originalAstHash = hashValue(original.ast);
    const originalTokensHash = hashList(original.tokens);
    original.ast = null;   // 哈希完即释放：峰值≈一棵 AST，而非两棵叠加
    original.tokens = null;
    const stripped = parseWithComments(job.stripped);
    checks.parseStripped = true;
    checks.astEqual = originalAstHash === hashValue(stripped.ast);
    checks.tokensEqual = originalTokensHash === hashList(stripped.tokens);
    const expected = expectedFromOriginal(job.original, original.comments);
    checks.reconstruct = expected === job.stripped;
    if (!checks.reconstruct) {
      const a = expected, b = job.stripped;
      let at = 0;
      while (at < a.length && at < b.length && a[at] === b[at]) at++;
      return { label: job.label, ok: false, checks,
        error: `reconstruct mismatch at byte ${at}: expected ${JSON.stringify(a.slice(at, at + 60))} ` +
          `got ${JSON.stringify(b.slice(at, at + 60))}` };
    }
    const failed = Object.keys(checks).filter((key) => !checks[key]);
    return failed.length === 0
      ? { label: job.label, ok: true, checks }
      : { label: job.label, ok: false, checks, error: 'failed checks: ' + failed.join(', ') };
  } catch (error) {
    return { label: job.label, ok: false, checks, error: String(error && error.message || error) };
  }
}

const chunks = [];
process.stdin.on('readable', () => {
  for (;;) {
    const chunk = process.stdin.read();
    if (chunk === null) break;
    chunks.push(chunk);
  }
});
process.stdin.on('end', () => {
  let payload;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    process.stdout.write(JSON.stringify({ results: [], fatal: 'bad input: ' + error.message }));
    process.exit(0);
  }
  if (acorn.version !== ACORN_VERSION) {
    process.stdout.write(JSON.stringify({ results: [], fatal:
      `vendored acorn version drifted: expect ${ACORN_VERSION} got ${acorn.version}` }));
    process.exit(0);
  }
  const results = (payload.jobs || []).map(runJob);
  process.stdout.write(JSON.stringify({ results }));
});
