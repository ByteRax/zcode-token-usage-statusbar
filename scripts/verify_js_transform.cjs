'use strict';
/* 去注释转换的独立裁判（/goal 构建安全 2.0 §9）：用 vendored acorn 从零解析原文与转换候选，
 * 做「双侧可解析＋AST 等价＋Token 等价＋注释域重构＋Token 行号向量」五重核对。它不复用、也不信任
 * scripts/js_strip_comments.py 的任何实现细节——注释域来自 acorn，保留策略在此独立重述，
 * 两边策略漂移会直接 FAIL。stdin 收 {"jobs":[{label, original, stripped}]}，stdout 只出一个
 * JSON：{"results":[{label, ok, checks:{parseOriginal, parseStripped, astEqual, tokensEqual,
 * reconstruct}, error}]}。acorn 与 LICENSE 在 scripts/vendor/acorn/（仅开发/发布工具链用，
 * 不随插件或 Release 分发，不在运行时加载路径上）。 */
const crypto = require('crypto');
const path = require('path');
const acorn = require(path.join(__dirname, 'vendor', 'acorn', 'acorn.js'));

const ACORN_VERSION = '8.14.1';   // 与 scripts/vendor/acorn/README、THIRD_PARTY_NOTICES.md 同源；漂移即 FAIL
/* 2.3-rt1 F-RT3：版本门提升到模块顶层——require 直调导出函数（绕过 stdin 路径）同样受门约束。 */
if (acorn.version !== ACORN_VERSION) {
  throw new Error(`vendored acorn version drifted: expect ${ACORN_VERSION} got ${acorn.version}`);
}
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
     * 不用 delete：对数百万 AST 节点 delete 会把对象全部打成字典模式，实测把峰值撑到 ~2.9GiB。
     * 2.3-F04b：无条件过滤——旧写法 `keys.length && last==='start' || indexOf('end')>=0`
     * 因 && 优先于 ||，只含 start 的对象（理论上）会把 start 泄入哈希；真实 acorn AST
     * 恒带 start+end 故当日等价，此处按意图显式化。 */
    let keys = Object.keys(value).sort().filter((k) => k !== 'start' && k !== 'end');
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
 * 其余块注释换成注释内等量的行终止符（无则一个空格），行注释整体删除。
 * 2.3-A8 流式版：不再物化整份 expected 大字符串（曾是裁判 CPU 首位 37.3%），逐段与 stripped
 * 直接比对（charCodeAt 循环零拷贝），错配时返回首处字节位与两侧 60 字节窗口供报错。 */
function reconstructMatches(original, comments, stripped) {
  let pos = 0;       // original 游标
  let out = 0;       // stripped（== 期望输出）游标
  let lineText = ''; // 当前输出行的已产出内容（截尾保留末 200 字符，供台账行前缀判定）
  const mismatch = (at, expectedWindow) => ({
    matches: false, at,
    expectedWindow, gotWindow: stripped.slice(at, at + 60),
  });

  function expectFromOriginal(a, b) {
    /* stripped[out..] 必须逐字符等于 original[a..b) */
    const length = b - a;
    if (out + length > stripped.length) {
      return mismatch(out, original.slice(a, Math.min(a + 60, b)));
    }
    for (let i = 0; i < length; i++) {
      if (stripped.charCodeAt(out + i) !== original.charCodeAt(a + i)) {
        return mismatch(out + i, original.slice(a + i, a + i + 60));
      }
    }
    const piece = original.slice(Math.max(a, b - 200), b);
    lineText = (lineText + piece).slice(-200);
    if (piece.includes('\n')) lineText = piece.slice(piece.lastIndexOf('\n') + 1);
    out += length;
    return null;
  }

  function expectLiteral(text) {
    if (stripped.startsWith(text, out)) {
      /* 2.3-rt3 P1：替身串含换行（块注释的单位换行）时与 expectFromOriginal 同规则重置
       * 当前行前缀——否则换行前的旧行尾会留在 lineText 里被误判成台账行前缀（false-FAIL）。 */
      if (text.includes('\n')) lineText = text.slice(text.lastIndexOf('\n') + 1);
      else lineText = (lineText + text).slice(-200);
      out += text.length;
      return null;
    }
    return mismatch(out, text.slice(0, 60));
  }

  for (const comment of comments) {
    if (comment.start < pos) throw new Error('overlapping comment spans from acorn');
    let bad = expectFromOriginal(pos, comment.start);
    if (bad) return bad;
    const source = original.slice(comment.start, comment.end);
    let keep = false;
    if (!comment.block) {
      if (comment.start === 0 && original.startsWith('#!')) {
        keep = true;
      } else {
        // # 与 ! 只认紧跟 // 的指令形态（原文前缀）；@license/@preserve/SPDX 容忍空格（F07）
        const raw = comment.text;
        const body = raw.replace(/^[ \t]+/, '');
        keep = raw.startsWith('#') || raw.startsWith('!') || body.startsWith('@license') ||
          body.startsWith('@preserve') || body.toUpperCase().startsWith('SPDX-LICENSE-IDENTIFIER:') ||
          (lineText.length <= 160 && LEDGER_LINE_RE.test(lineText));
      }
    } else {
      keep = comment.text.startsWith('!') || comment.text.includes('@license') ||
        comment.text.includes('@preserve');
    }
    if (keep) {
      bad = expectFromOriginal(comment.start, comment.end);
    } else if (comment.block) {
      const units = (source.match(TERM_SEQ_RE) || []).length;
      bad = expectLiteral(units > 0 ? '\n'.repeat(units) : ' ');
    }
    if (bad) return bad;
    pos = comment.end;
  }
  const bad = expectFromOriginal(pos, original.length);
  if (bad) return bad;
  if (out !== stripped.length) {
    return mismatch(out, '<end of expected output>');
  }
  return { matches: true, at: -1, expectedWindow: '', gotWindow: '' };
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
    tokensEqual: false, lineNumbersEqual: false, reconstruct: false };   // 2.3-F04a：六键齐初始化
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
    const originalVector = originalLines, strippedVector = stripped.lineVector;
    checks.lineNumbersEqual = originalVector.length === strippedVector.length &&
      originalVector.every((line, index) => line === strippedVector[index]);   // 2.3-A8：逐项比较，免 2×6MB join
    stripped.ast = null;
    stripped.tokens = null;   // 2.3-A8：重构比对前释放第二棵 AST，峰值只留一棵
    const mismatch = reconstructMatches(job.original, original.comments, job.stripped);
    checks.reconstruct = mismatch.matches;
    if (!mismatch.matches) {
      return { label: job.label, ok: false, checks,
        error: `reconstruct mismatch at byte ${mismatch.at}: expected ${JSON.stringify(mismatch.expectedWindow)} ` +
          `got ${JSON.stringify(mismatch.gotWindow)}` };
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
if (require.main === module) {   // 2.3-F04b：逻辑可被测试 require（hashValue/reconstructMatches 导出），接线仅主入口
  process.stdin.on('readable', () => {
    for (;;) {
      const chunk = process.stdin.read();
      if (chunk === null) break;
      chunks.push(chunk);
    }
  });   // 'end' → runStdinBody 的注册在文件尾的 require.main 守卫里，只挂一次
}

/* 油猴内嵌验证（F04/§12.1；2.2 R05 收紧为模板形态契约）：构建器只生成
 * `var OVERLAY_CODE = "字面量";`（单层 IIFE 内）＋ `script.textContent = OVERLAY_CODE`
 * 一处注入消费，验证器按该形态断言，形态外的同名绑定一律 fail-closed：
 * - 声明：恰好 1 处、必须 var、初始值为字符串字面量、函数嵌套深度 ≤1、声明必须可达
 *   （死代码里的声明不执行；var 提升后注入读到的是 undefined）；
 * - 绑定：全树不得再出现同名绑定形态——函数参数（含解构/默认值）、catch 参数（含解构）、
 *   函数/类表达式名、解构声明、解构赋值目标、for-in/of 左侧目标、重赋值与自增自减，
 *   命中即 FAIL；
 * - 消费：非属性 Key/非成员属性/非标签位置、可达且不先于声明的 Identifier 引用 ≥1；
 *   return/throw/break/continue 之后的同层语句、恒假字面量分支（if/while/for）里的语句
 *   按死代码处理，不计消费。启发式局限：不折叠非常量条件、不判 try/finally 与无限循环
 *   之后的代码、函数体视为独立可达域（提升的函数声明在死代码里仍可被先于 return 的代码
 *   调用）——死消费只可能被多计、不会被漏报成红，宁松勿错杀真实形态；
 * - 解码值与冻结 ZIP 的 overlay.js 逐字符一致。 */
function alwaysTerminates(stmt) {
  /* 语句级「必然终止」结构判定：仅供同层语句序列的死代码标记，不追求完备。 */
  if (!stmt || typeof stmt !== 'object' || Array.isArray(stmt) || !stmt.type) return false;
  switch (stmt.type) {
    case 'ReturnStatement': case 'ThrowStatement':
    case 'BreakStatement': case 'ContinueStatement':
      return true;
    case 'BlockStatement':
      return (stmt.body || []).some(alwaysTerminates);
    case 'LabeledStatement':
      return alwaysTerminates(stmt.body);
    case 'IfStatement':
      return !!stmt.alternate && alwaysTerminates(stmt.consequent) && alwaysTerminates(stmt.alternate);
    default:
      return false;
  }
}

function runUserscriptJob(job) {
  const TARGET = 'OVERLAY_CODE';
  const DEAD_DECL = 'OVERLAY_CODE 声明位于不可达代码（死代码不构成真实初始化）';
  /* role：'code'=可执行路径（引用计数）；'dead'=死代码（不计引用，绑定与重赋值仍查）；
   * 'pattern'=绑定模式位置（目标名即遮蔽绑定，缺口一/三）；'name'=非引用名字（属性 Key、
   * 非计算成员属性、标签、声明 id，缺口二）。函数体是独立可达域。 */
  try {
    const ast = acorn.parse(job.code, PARSE_OPTS);
    let declarations = 0, declarationDepth = -1, declarationStart = -1;
    let otherBindings = 0, reassignments = 0, malformed = null, decoded = null;
    const referenceStarts = [];
    const stack = [[ast, 0, 'code']];
    while (stack.length) {
      const [node, fnDepth, role] = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'Identifier') {
        if (node.name === TARGET) {
          if (role === 'code') referenceStarts.push(node.start);
          else if (role === 'pattern') otherBindings += 1;
        }
        continue;
      }
      if (node.type === 'Literal') continue;
      if (Array.isArray(node)) {
        let dead = role === 'dead';
        for (const item of node) {
          stack.push([item, fnDepth, dead ? 'dead' : role]);
          if (!dead && alwaysTerminates(item)) dead = true;
        }
        continue;
      }
      switch (node.type) {
        case 'VariableDeclaration': {
          let declaresTarget = false;
          for (const decl of node.declarations) {
            // 2.3-rt2-P2/③MAJOR：别名读取（var e = eval / var e = globalThis.eval）为动态求值
            // 预备通道，出现即 fail-closed
            const aliasEval = decl.init && ((decl.init.type === 'Identifier' &&
              (decl.init.name === 'eval' || decl.init.name === 'Function')) ||
              (decl.init.type === 'MemberExpression' && decl.init.property &&
               ((!decl.init.computed && decl.init.property.type === 'Identifier' &&
                 (decl.init.property.name === 'eval' || decl.init.property.name === 'Function')) ||
                (decl.init.computed && decl.init.property.type === 'Literal' &&
                 (decl.init.property.value === 'eval' || decl.init.property.value === 'Function')))));
            if (aliasEval) {
              malformed = malformed || 'OVERLAY_CODE 契约禁止把 eval/Function 存入变量（别名动态求值通道）';
            }
            if (decl.id && decl.id.type === 'Identifier' && decl.id.name === TARGET) {
              declaresTarget = true;
              declarations += 1;
              declarationDepth = fnDepth;
              declarationStart = decl.start;
              if (role === 'dead') malformed = DEAD_DECL;
              else if (node.kind !== 'var') malformed = `OVERLAY_CODE 须以 var 声明（模板形态），实为 ${node.kind}`;
              else if (decl.init && decl.init.type === 'Literal' && typeof decl.init.value === 'string') decoded = decl.init.value;
              else malformed = 'OVERLAY_CODE 初始值不是字符串字面量';
            }
            stack.push([decl.id, fnDepth, decl.id && decl.id.type === 'Identifier' ? 'name' : 'pattern']);
            stack.push([decl.init, fnDepth, role]);
          }
          if (declaresTarget && node.declarations.length > 1) {
            malformed = malformed || 'OVERLAY_CODE 必须独占一条 var 声明（模板形态），不接受逗号声明（2.3-A6 P3）';
          }
          continue;
        }
        case 'FunctionDeclaration': case 'FunctionExpression':
        case 'ClassDeclaration': case 'ClassExpression': {
          const namedTarget = node.id && node.id.type === 'Identifier' && node.id.name === TARGET;
          if (namedTarget) {
            if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
              declarations += 1;
              declarationDepth = fnDepth;
              malformed = role === 'dead' ? DEAD_DECL :
                `OVERLAY_CODE 以${node.type === 'ClassDeclaration' ? '类' : '函数'}声明而非 var 字面量形态出现`;
            } else {
              otherBindings += 1;   // 表达式名是其体内的遮蔽绑定（缺口五）
            }
          }
          if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') {
            for (const param of node.params || []) stack.push([param, fnDepth + 1, 'pattern']);
            stack.push([node.body, fnDepth + 1, 'code']);   // 函数体内深度 +1（模板深度契约）
            continue;
          }
          for (const key of Object.keys(node)) {   // 类体走通用下推（方法 Key/值、静态块）
            if (key === 'start' || key === 'end' || key === 'id') continue;
            stack.push([node[key], fnDepth, role]);
          }
          continue;
        }
        case 'MethodDefinition': case 'PropertyDefinition':
          stack.push([node.value, fnDepth, role]);
          stack.push([node.key, fnDepth, node.computed ? role : 'name']);
          continue;
        case 'Property':
          stack.push([node.value, fnDepth, role]);
          stack.push([node.key, fnDepth, node.computed ? (role === 'pattern' ? 'code' : role) : 'name']);
          continue;
        case 'CatchClause':
          if (node.param) {
            if (node.param.type === 'Identifier') {
              if (node.param.name === TARGET) otherBindings += 1;
            } else {
              stack.push([node.param, fnDepth, 'pattern']);   // catch 解构绑定（缺口三）
            }
          }
          stack.push([node.body, fnDepth, 'code']);
          continue;
        case 'AssignmentExpression': {
          const left = node.left;
          if (left.type === 'Identifier') {
            if (left.name === TARGET) reassignments += 1;
          } else if (left.type === 'MemberExpression') {
            // 2.3-A6 P1：成员写入（globalThis.OVERLAY_CODE=… / globalThis["OVERLAY_CODE"]=…）同样改写绑定
            if (!left.computed && left.property && left.property.type === 'Identifier' && left.property.name === TARGET) {
              reassignments += 1;
            } else if (left.computed && left.property && left.property.type === 'Literal' && left.property.value === TARGET) {
              reassignments += 1;
            }
            stack.push([left.object, fnDepth, role]);
            stack.push([left.property, fnDepth, left.computed ? role : 'name']);
          } else {
            stack.push([left, fnDepth, 'pattern']);   // 解构赋值改写绑定（缺口一）
          }
          // 2.3-③MAJOR：赋值别名（e = eval / e = globalThis.eval）与别名读取同判
          if (node.right && ((node.right.type === 'Identifier' &&
              (node.right.name === 'eval' || node.right.name === 'Function')) ||
              (node.right.type === 'MemberExpression' && node.right.property &&
               ((!node.right.computed && node.right.property.type === 'Identifier' &&
                 (node.right.property.name === 'eval' || node.right.property.name === 'Function')) ||
                (node.right.computed && node.right.property.type === 'Literal' &&
                 (node.right.property.value === 'eval' || node.right.property.value === 'Function')))))) {
            malformed = malformed || 'OVERLAY_CODE 契约禁止把 eval/Function 存入变量（别名动态求值通道）';
          }
          stack.push([node.right, fnDepth, role]);
          continue;
        }
        case 'UpdateExpression': {
          const arg = node.argument;
          if (arg.type === 'Identifier') {
            if (arg.name === TARGET) reassignments += 1;
          } else if (arg.type === 'MemberExpression') {
            if (!arg.computed && arg.property && arg.property.type === 'Identifier' && arg.property.name === TARGET) {
              reassignments += 1;   // 2.3-A6 P1：globalThis.OVERLAY_CODE++ 也改写绑定
            }
            stack.push([arg.object, fnDepth, role]);
            stack.push([arg.property, fnDepth, arg.computed ? role : 'name']);
          } else {
            stack.push([arg, fnDepth, 'pattern']);
          }
          continue;
        }
        case 'TaggedTemplateExpression': {
          // 2.3-③MAJOR：标签模板 eval`…` 是真实调用，可改写绑定——tag 为 eval/Function 即 fail-closed
          if (node.tag && node.tag.type === 'Identifier' &&
              (node.tag.name === 'eval' || node.tag.name === 'Function')) {
            malformed = malformed || 'OVERLAY_CODE 契约禁止动态求值（标签模板 eval`…` 可改写绑定）';
          }
          for (const key of Object.keys(node)) {
            if (key === 'start' || key === 'end') continue;
            stack.push([node[key], fnDepth, role]);
          }
          continue;
        }
        case 'CallExpression': case 'NewExpression': {
          // 2.3-A6 P0/rt2-P2：eval / new Function 可动态改写绑定，模板不用它们——出现即 fail-closed。
          // 覆盖形态：直接调用、(0,eval) 序列 callee、new Function、成员 callee（globalThis.eval /
          // window["Function"]），别名读取（var e=eval）在 VariableDeclaration 分支拦。
          const callee = node.callee;
          const lastOfSequence = callee && callee.type === 'SequenceExpression' &&
            Array.isArray(callee.expressions) && callee.expressions.length > 0
            ? callee.expressions[callee.expressions.length - 1] : null;
          const dynamicName = (candidate) => candidate && candidate.type === 'Identifier' &&
            (candidate.name === 'eval' || candidate.name === 'Function');
          const dynamicMember = callee && callee.type === 'MemberExpression' && callee.property &&
            ((!callee.computed && callee.property.type === 'Identifier' &&
              (callee.property.name === 'eval' || callee.property.name === 'Function')) ||
             (callee.computed && callee.property.type === 'Literal' &&
              (callee.property.value === 'eval' || callee.property.value === 'Function')));
          if (dynamicName(callee) || dynamicName(lastOfSequence) || dynamicMember) {
            malformed = malformed || 'OVERLAY_CODE 契约禁止动态求值（eval/Function 可改写绑定，无法静态核对）';
          }
          for (const key of Object.keys(node)) {
            if (key === 'start' || key === 'end') continue;
            stack.push([node[key], fnDepth, role]);
          }
          continue;
        }
        case 'WithStatement':
          malformed = malformed || 'OVERLAY_CODE 契约禁止 with（对象遮蔽无法静态核对）（2.3-A6 P1）';
          stack.push([node.object, fnDepth, role]);
          stack.push([node.body, fnDepth, role]);
          continue;
        case 'ArrowFunctionExpression':
          for (const param of node.params || []) stack.push([param, fnDepth + 1, 'pattern']);
          stack.push([node.body, fnDepth + 1, role]);   // 2.3-A6 P2：箭头函数体计层，与普通函数同契约
          continue;
        case 'StaticBlock':
          for (const stmt of node.body || []) stack.push([stmt, fnDepth + 1, role]);   // 2.3-A6 P2：静态块计层
          continue;
        case 'ForInStatement': case 'ForOfStatement': {
          const left = node.left;
          if (left.type === 'VariableDeclaration' || left.type === 'MemberExpression') {
            stack.push([left, fnDepth, role]);
          } else if (left.type === 'Identifier') {
            if (left.name === TARGET) reassignments += 1;   // for-in/of 左侧改写（缺口四）
          } else {
            stack.push([left, fnDepth, 'pattern']);
          }
          stack.push([node.right, fnDepth, role]);
          stack.push([node.body, fnDepth, role]);
          continue;
        }
        case 'MemberExpression':
          stack.push([node.object, fnDepth, role]);
          stack.push([node.property, fnDepth, node.computed ? role : 'name']);
          continue;
        case 'LabeledStatement':
          stack.push([node.body, fnDepth, role]);
          continue;
        case 'BreakStatement': case 'ContinueStatement':
          continue;   // 标签不是变量引用
        case 'AssignmentPattern':   // 模式里的默认值是可执行读取，不是绑定
          stack.push([node.right, fnDepth, role === 'pattern' ? 'code' : role]);
          stack.push([node.left, fnDepth, 'pattern']);
          continue;
        case 'RestElement':
          stack.push([node.argument, fnDepth, 'pattern']);
          continue;
        case 'ArrayPattern':
          for (const item of node.elements) stack.push([item, fnDepth, 'pattern']);
          continue;
        case 'IfStatement': {
          const test = node.test;
          let consequentRole = role, alternateRole = role;
          if (test && test.type === 'Literal') {
            if (test.value) alternateRole = 'dead';
            else consequentRole = 'dead';
          }
          stack.push([node.consequent, fnDepth, consequentRole]);
          stack.push([node.alternate, fnDepth, alternateRole]);
          stack.push([node.test, fnDepth, role]);
          continue;
        }
        case 'WhileStatement': case 'ForStatement': {
          const test = node.test;
          const bodyRole = test && test.type === 'Literal' && !test.value ? 'dead' : role;
          stack.push([node.body, fnDepth, bodyRole]);
          if (node.type === 'ForStatement') {
            if (test) stack.push([test, fnDepth, role]);
            stack.push([node.update, fnDepth, role]);
            stack.push([node.init, fnDepth, role]);
          } else {
            stack.push([test, fnDepth, role]);
          }
          continue;
        }
        default:
          for (const key of Object.keys(node)) {
            if (key === 'start' || key === 'end') continue;
            stack.push([node[key], fnDepth, role]);
          }
          continue;
      }
    }
    /* 缺口六/七：死代码与先于声明的引用不构成真实消费（var 只提升绑定，赋值不提升）。 */
    const liveReferences = declarationStart < 0
      ? 0
      : referenceStarts.filter((start) => start > declarationStart).length;
    const decodedMatches = declarations === 1 && decoded !== null && decoded === job.expectedOverlay;
    const ok = declarations === 1 && declarationDepth >= 0 && declarationDepth <= 1 &&
      otherBindings === 0 && reassignments === 0 && malformed === null &&
      decodedMatches && liveReferences >= 1;
    return { label: job.label, ok, declarationCount: declarations,
      reassignmentCount: reassignments, decodedMatches,
      error: ok ? null : (malformed ||
        (declarations !== 1 ? `OVERLAY_CODE 声明数=${declarations}（期望恰好 1）` :
         declarationDepth > 1 ? `OVERLAY_CODE 函数嵌套深度=${declarationDepth}（期望 ≤1）` :
         otherBindings !== 0 ? `OVERLAY_CODE 存在 ${otherBindings} 处遮蔽绑定` :
         reassignments !== 0 ? `OVERLAY_CODE 存在 ${reassignments} 处重赋值/绑定改写` :
         liveReferences < 1 ? (referenceStarts.length
           ? 'OVERLAY_CODE 的引用全部先于声明或位于死代码（读取到的是 undefined）'
           : 'OVERLAY_CODE 无任何可达消费引用（声明后未被真实使用）') :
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

function runStdinBody() {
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
}

/* 2.3-F04b：导出纯函数供行为级回归（hashValue 优先级反例、流式重构比对）；主入口才接 stdin。 */
module.exports = { hashValue, reconstructMatches, runJob, runUserscriptJob, runParseJob };

if (require.main === module) {
  process.stdin.on('end', runStdinBody);
}
