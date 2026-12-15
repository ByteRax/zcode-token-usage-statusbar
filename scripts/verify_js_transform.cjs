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
const REQUIRED_CHECK_KEYS = ["parseOriginal", "parseStripped", "astEqual", "tokensEqual",
  "lineNumbersEqual", "reconstruct"];
const LEDGER_LINE_RE = /^\s*var\s+VERSION\s*=\s*"[^"]*"\s*;\s*$/;
// 行终止「序列」（CRLF 记 1 单位）；与词法器共用同一契约：块注释按单位数换成等量 \n
const TERM_SEQ_RE = /\r\n|\r|\n|\u2028|\u2029/g;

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
   * - 行注释：#! 首行（acorn 把它当行注释上报且 text 不含 #! 前缀）；#/!/@license/@preserve/
   *   SPDX 行（F07 扩充）；「该行到注释为止」形如 var VERSION = "..."; 的台账行注释——行前缀按
   *   「已替换输出」计算（词法器的 line_prefix 看到的是替换后的文本），超 160 字符按哨兵不保留；
   * - 块注释：/*! 与含 @license/@preserve 的保留；其余按行终止「序列」单位数换成等量 \n
   *   （F06：直接拼接原字符会把被隔开的 \r 与 \n 合并成 CRLF，行号前移）；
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
      } else {
        // # 与 ! 只认紧跟 // 的指令形态（原文前缀）；@license/@preserve/SPDX 容忍空格（F07）
        const raw = comment.text;
        const body = raw.replace(/^[ \t]+/, '');
        const lineStart = expected.lastIndexOf('\n') + 1;
        const prefix = expected.slice(lineStart);
        keep = raw.startsWith('#') || raw.startsWith('!') || body.startsWith('@license') ||
          body.startsWith('@preserve') || body.toUpperCase().startsWith('SPDX-LICENSE-IDENTIFIER:') ||
          (prefix.length <= 160 && LEDGER_LINE_RE.test(prefix));
      }
    } else {
      keep = comment.text.startsWith('!') || comment.text.includes('@license') ||
        comment.text.includes('@preserve');
    }
    if (keep) {
      expected += source;
    } else if (comment.block) {
      const units = (source.match(TERM_SEQ_RE) || []).length;
      expected += units > 0 ? '\n'.repeat(units) : ' ';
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
  const tokenStarts = [];
  const ast = acorn.parse(input, {
    ...PARSE_OPTS,
    onComment: (block, text, start, end) => comments.push({ block, text, start, end }),
    onToken: (token) => {
      tokens.push(tokenKey(token));
      tokenStarts.push(token.start);
    },
  });
  comments.sort((a, b) => a.start - b.start);
  return { ast, comments, tokens, lineVector: lineVectorOf(input, tokenStarts) };
}

/* 独立于替换实现的行号契约（F06）：按 ECMAScript 行终止「序列」边界把每个有效 Token 的
 * 起始偏移映射成行号向量；转换前后向量必须一致（列号不要求）。 */
function lineVectorOf(input, starts) {
  const boundaries = [0];
  TERM_SEQ_RE.lastIndex = 0;
  let match;
  while ((match = TERM_SEQ_RE.exec(input)) !== null) {
    boundaries.push(match.index + match[0].length);
  }
  const vector = [];
  let line = 0;
  let cursor = 0;
  for (const start of starts) {
    while (cursor < boundaries.length && boundaries[cursor] <= start) {
      line = cursor;
      cursor += 1;
    }
    vector.push(line);
  }
  return vector;
}

function runJob(job) {
  const checks = { parseOriginal: false, parseStripped: false, astEqual: false,
    tokensEqual: false, reconstruct: false };
  try {
    const original = parseWithComments(job.original);
    checks.parseOriginal = true;
    const originalAstHash = hashValue(original.ast);
    const originalTokensHash = hashList(original.tokens);
    const originalLines = original.lineVector;
    original.ast = null;   // 哈希完即释放：峰值≈一棵 AST，而非两棵叠加
    original.tokens = null;
    const stripped = parseWithComments(job.stripped);
    checks.parseStripped = true;
    checks.astEqual = originalAstHash === hashValue(stripped.ast);
    checks.tokensEqual = originalTokensHash === hashList(stripped.tokens);
    checks.lineNumbersEqual = originalLines.join(',') === stripped.lineVector.join(',');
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
    for (const key of REQUIRED_CHECK_KEYS) checks[key] = false;   // 六键齐全：真实死因不被结构校验吞掉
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
/* 油猴内嵌验证（F04/§12.1）：用 acorn 定位真实的 OVERLAY_CODE 声明——`字面量子串存在`
 * 只证明出现过，不证明被消费。要求：声明恰好 1 处、初始值是字符串字面量、无重赋值、
 * 解码值与冻结 ZIP 里的 overlay.js 逐字符一致。 */
function runUserscriptJob(job) {
  /* 消费绑定（2.1 红队三轮 F1/二轮 F1）：声明全树唯一（含嵌套 let/const/var/函数/类），
   * 函数嵌套深度 ≤1（真实形态：顶层直接语句或单层 IIFE 体）；参数/函数/类/catch 同名遮蔽
   * 都算 otherBindings；声明后至少一处消费引用；重赋值为 0；解码值与冻结 ZIP 的 overlay.js
   * 逐字符一致。`字面量出现过`不构成任何一环；纯静态分析不判定死代码内的运行时消费。 */
  try {
    const ast = acorn.parse(job.code, PARSE_OPTS);
    let declarations = 0, declarationDepth = -1, otherBindings = 0, reassignments = 0, references = 0;
    let decoded = null, malformed = null;
    const stack = [[ast, 0]];
    while (stack.length) {
      const [node, fnDepth] = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (const item of node) stack.push([item, fnDepth]);
        continue;
      }
      const childDepth = (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression') ? fnDepth + 1 : fnDepth;
      if ((node.type === 'VariableDeclarator' || node.type === 'FunctionDeclaration' ||
           node.type === 'ClassDeclaration') && node.id && node.id.type === 'Identifier' &&
          node.id.name === 'OVERLAY_CODE') {
        declarations += 1;
        declarationDepth = childDepth;
        if (node.type === 'VariableDeclarator') {
          if (node.init && node.init.type === 'Literal' && typeof node.init.value === 'string') {
            decoded = node.init.value;
          } else {
            malformed = 'OVERLAY_CODE 初始值不是字符串字面量';
          }
        }
      }
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' ||
          node.type === 'ArrowFunctionExpression') {
        for (const param of node.params || []) {
          if (param.type === 'Identifier' && param.name === 'OVERLAY_CODE') otherBindings += 1;
        }
      }
      if (node.type === 'CatchClause' && node.param && node.param.type === 'Identifier' &&
          node.param.name === 'OVERLAY_CODE') {
        otherBindings += 1;
      }
      if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
        const target = node.type === 'AssignmentExpression' ? node.left : node.argument;
        if (target && target.type === 'Identifier' && target.name === 'OVERLAY_CODE') {
          reassignments += 1;
        }
      }
      if (node.type === 'Identifier' && node.name === 'OVERLAY_CODE') {
        references += 1;
      }
      for (const key of Object.keys(node)) {
        if (key === 'start' || key === 'end') continue;
        stack.push([node[key], childDepth]);
      }
    }
    const consumption = references - (declarations === 1 ? 1 : 0);   // 去掉声明 id 本身
    const decodedMatches = declarations === 1 && decoded !== null && decoded === job.expectedOverlay;
    const ok = declarations === 1 && declarationDepth >= 0 && declarationDepth <= 1 &&
      otherBindings === 0 && reassignments === 0 && malformed === null &&
      decodedMatches && consumption >= 1;
    return { label: job.label, ok, declarationCount: declarations,
      reassignmentCount: reassignments, decodedMatches,
      error: ok ? null : (malformed ||
        (declarations !== 1 ? `OVERLAY_CODE 声明数=${declarations}（期望恰好 1）` :
         declarations === 1 && declarationDepth > 1 ? `OVERLAY_CODE 函数嵌套深度=${declarationDepth}（期望 ≤1）` :
         otherBindings !== 0 ? `OVERLAY_CODE 存在 ${otherBindings} 处遮蔽绑定` :
         reassignments !== 0 ? `OVERLAY_CODE 存在 ${reassignments} 处重赋值` :
         consumption < 1 ? 'OVERLAY_CODE 无任何消费引用（声明后未被使用）' :
         'OVERLAY_CODE 解码值与冻结 ZIP 的 overlay.js 不一致')) };
  } catch (error) {
    return { label: job.label, ok: false, declarationCount: 0, reassignmentCount: 0,
      decodedMatches: false, error: String(error && error.message || error) };
  }
}

/* 合并产物的语法门（§7）：合并产物不是分片的转换结果，只要求可解析。 */
function runParseJob(job) {
  try {
    acorn.parse(job.code, PARSE_OPTS);
    return { label: job.label, ok: true, error: null };
  } catch (error) {
    return { label: job.label, ok: false, error: String(error && error.message || error) };
  }
}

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
  const userscriptResults = (payload.userscriptJobs || []).map(runUserscriptJob);
  const parseResults = (payload.parseJobs || []).map(runParseJob);
  process.stdout.write(JSON.stringify({ results, userscriptResults, parseResults }));
});
