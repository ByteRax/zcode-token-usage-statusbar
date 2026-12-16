#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""零依赖的 JS/CJS 注释剥离器：供 scripts/build_*.py 在拼接产物时去掉注释（纯标准库）。

只删注释本身，其余字节原样保留：
- 不动任何空白：行尾空白、空行、缩进、多行模板字面量的内容逐字节不变，行号与分片保持固定偏移
  （渲染进程栈帧里的行号仍能对回分片）。
- 块注释：含换行的换成等量的换行符（自动分号插入把「含换行的块注释」当作行终止符，换行数不变则
  语义不变）；不含换行的换成一个空格（`a/* */b` 必须仍是两个记号）。
- 字符串、模板字面量（含嵌套的 ${} 以及其中的正则与注释）、正则字面量原样保留。
- 四类注释带功能，保留：文件首行的 #!；`//#` 源映射指令；`/*!` 或含 @license / @preserve 的
  法律注释；`var VERSION = "..."` 同一行的台账注释（发版前的代际检查按它读台账）。

这是按词法规则工作的扫描器，不是语法分析器：正则字面量与除号的区分只看前一个记号——右括号
只在其配对的左括号属于 if/while/for/with 的条件头时才允许后接正则（属性调用 obj.if() 的
if 不是控制关键字；「for await (」的控制头穿过 await 继续待配对）。正则/除号在纯词法层面不可
完全判定，已知误判族（都在 `}`/上下文关键字之后的除号被当正则起点）：`{} / 2`、表达式位置的
`function(){} / 2`、`class{} / 2`、其后字符串里的注释状内容被当真注释删掉，或行注释漏删；
星面标识符（U+10000 以上，落在 _IDENT_RE 之外）后接除号同族。误判本身是字节中性的（原样吐出），
字节差只出现在「注释处理分歧」上——而那正是独立裁判逐字节核对的量：本转换器的一切产物在
sync_plugin --check 与发版 preflight 都要过 scripts/verify_js_transform.py（vendored acorn，
语法/AST/Token/注释域重构），验证失败或验证环境缺失即拒绝发布（fail-closed 误杀，不静默放行）。
改本文件必须同步补 tests/test_js_strip_comments.py 的用例；任何情况下不得在这里做「顺手压缩
空白」之类的改写。
"""
import re

LINE_TERMINATORS = "\n\r\u2028\u2029"
# 行终止「序列」（CRLF 记 1 个单位）；块注释替换按单位数换成等量 \n——直接拼接原字符会把
# 被普通字符隔开的 \r 与 \n 合并成 CRLF（2 单位变 1），后续代码行号整体前移（2026-12-15 三轮 F06）。
_TERM_SEQ_RE = re.compile(r"\r\n|\r|\n|\u2028|\u2029")
_LEADING_WS_RE = re.compile(r"^[ \t]+")
_WS_RE = re.compile(r"[\s\ufeff]+")
_IDENT_RE = re.compile(r"[A-Za-z_$\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*")
_NUM_RE = re.compile(r"0[xXoObB][0-9a-fA-F]+n?|\d[\d]*(?:\.[\d]*)?(?:[eE][+-]?\d+)?n?|\.\d[\d]*(?:[eE][+-]?\d+)?")
_OTHER_RE = re.compile(r"[^\s'\"`/(){}\[\]\w$.\\\ufeff\u0080-\uffff]+")
_TPL_RUN_RE = re.compile(r"[^`\\$]+")
_LINE_END_RE = re.compile(r"[\n\r\u2028\u2029]")
# 右括号后的斜杠只有这些关键字的条件头才可能是正则
_CONTROL_KEYWORDS = frozenset({"if", "while", "for", "with"})
# 这些关键字之后的斜杠是正则（运算数位置）
_KEYWORD_BEFORE_REGEX = frozenset({
    "case", "delete", "do", "else", "in", "instanceof", "new", "of", "return", "throw", "typeof", "void",
    "yield", "await",
})
# 台账行：只有这一行代码后面的行尾注释是功能性的（与 release 检查、check_overlay_version 的读法同源）
_LEDGER_LINE_RE = re.compile(r'^\s*var\s+VERSION\s*=\s*"[^"]*"\s*;\s*$')
_LEDGER_LINE_MAX = 160


def strip_js_comments(text):
    """返回去掉注释后的文本；输入里没有注释时输出与输入逐字节相同。"""
    out = []
    line_prefix = ""          # 当前行到此为止的输出，只用来认 VERSION 台账行
    i, n = 0, len(text)
    regex_allowed = True      # 下一个 / 是正则字面量还是除号
    paren_control = []        # 每个 ( 是否属于 if/while/for/with 的条件头
    brace_depth = 0
    template_resume = []      # 每个打开的模板字面量在 ${ 处记下的花括号深度
    last_word = ""            # 上一个标识符记号（遇到标点清空）
    prev_dot = False          # 上一个有效字符是否为属性访问的 .
    last_ident_property = False  # 上一个标识符是不是属性访问（obj.if() 的 if 不是控制关键字）
    control_head = ""           # 刚出现、等待 ( 的控制关键字；「for await (」允许中间隔一个 await

    def emit(chunk):
        nonlocal line_prefix
        out.append(chunk)
        if "\n" in chunk:
            line_prefix = chunk[chunk.rfind("\n") + 1:]
        else:
            line_prefix += chunk
        if len(line_prefix) > _LEDGER_LINE_MAX:
            line_prefix = "\0"      # 超长的行不可能是台账行

    def scan_template(pos):
        """pos 指向模板文本起点；返回 (新位置, 是否以反引号结束)。未闭合时原样吐到文件尾。"""
        while pos < n:
            c = text[pos]
            if c == "\\":
                emit(text[pos:pos + 2])
                pos += 2
                continue
            if c == "`":
                emit("`")
                return pos + 1, True
            if c == "$" and text.startswith("${", pos):
                emit("${")
                template_resume.append(brace_depth)     # 与配对的 } 相认后回到模板正文
                return pos + 2, False
            run = _TPL_RUN_RE.match(text, pos)
            if run:
                emit(run.group(0))
                pos = run.end()
            else:
                emit(c)
                pos += 1
        return pos, True

    shebang_at = 1 if text.startswith("\ufeff") else 0   # 2.3-A1 g03：BOM 前缀不破坏 shebang 识别
    # 注意：BOM+#! 组合词法器保留，但 acorn allowHashBang 只认 offset 0——独立裁判对该组合必红
    # （fail-closed 方向，现网产物无 BOM；2.3-③MINOR2 定案，不改行为）
    if text.startswith("#!", shebang_at):
        end = _LINE_END_RE.search(text, shebang_at + 2)
        j = end.start() if end else n
        emit(text[:j])
        i = j

    while i < n:
        ch = text[i]
        ws = _WS_RE.match(text, i)
        if ws:
            emit(ws.group(0))
            i = ws.end()
            continue
        if ch == "/":
            if text.startswith("//", i):
                end = _LINE_END_RE.search(text, i + 2)
                j = end.start() if end else n
                comment = text[i:j]
                raw = comment[2:]
                body = _LEADING_WS_RE.sub("", raw)   # 只容忍空格/制表（与裁判同一字符类；Unicode 空白分歧会误红）
                if raw[:1] in ("#", "!") or body.startswith("@license") or \
                        body.startswith("@preserve") or body.upper().startswith("SPDX-LICENSE-IDENTIFIER:") or \
                        _LEDGER_LINE_RE.match(line_prefix):
                    # 功能性行注释：# 与 ! 只认紧跟 // 的指令形态（//# sourceMappingURL/sourceURL、
                    # //! 法律）——容忍空格会把 `// #236：…` 这类 issue 编号注释误留（2026-12-15 实测）；
                    # @license/@preserve/SPDX 行按惯例容忍空格（F07）；再加 VERSION 台账行
                    emit(comment)
                i = j
                continue
            if text.startswith("/*", i):
                close = text.find("*/", i + 2)
                j = n if close == -1 else close + 2
                comment = text[i:j]
                if comment.startswith("/*!") or "@license" in comment or "@preserve" in comment:
                    emit(comment)
                else:
                    units = len(_TERM_SEQ_RE.findall(comment))
                    emit("\n" * units if units else " ")
                i = j
                continue
            if regex_allowed:
                j, in_class, closed = i + 1, False, False
                while j < n:
                    c = text[j]
                    if c == "\\":
                        j += 2
                        continue
                    if c == "[":
                        in_class = True
                    elif c == "]":
                        in_class = False
                    elif c == "/" and not in_class:
                        j += 1
                        closed = True
                        break
                    elif c in LINE_TERMINATORS:
                        break
                    j += 1
                if closed:
                    while j < n and text[j] in "dgimsuvy":
                        j += 1
                    emit(text[i:j])
                    i, regex_allowed, last_word, prev_dot = j, False, "", False
                    control_head = ""
                    continue
            emit("/")
            i, regex_allowed, last_word, prev_dot = i + 1, True, "", False
            control_head = ""
            continue
        if ch in "'\"":
            j = i + 1
            while j < n:
                c = text[j]
                if c == "\\":
                    j += 2
                    continue
                if c == ch:
                    j += 1
                    break
                j += 1
            j = min(j, n)
            emit(text[i:j])
            i, regex_allowed, last_word, prev_dot = j, False, "", False
            control_head = ""
            continue
        if ch == "`":
            emit("`")
            i, ended = scan_template(i + 1)
            regex_allowed, last_word, prev_dot = not ended, "", False
            control_head = ""
            continue
        if ch == "(":
            # 属性调用的 obj.if() 不是控制关键字（独立审查 2026-12-15 复现的静默改码）；
            # 「for await (」的 await 只是 for 的修饰词，控制头穿过它继续待配对
            paren_control.append(bool(control_head) or
                                 (last_word in _CONTROL_KEYWORDS and not last_ident_property))
            control_head = ""
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, True, "", False
            continue
        if ch == ")":
            control = paren_control.pop() if paren_control else False
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, control, "", False
            control_head = ""
            continue
        if ch == "[" or ch == "{":
            if ch == "{":
                brace_depth += 1
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, True, "", False
            control_head = ""
            continue
        if ch == "]":
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, False, "", False
            control_head = ""
            continue
        if ch == "}":
            emit(ch)
            i += 1
            control_head = ""
            if template_resume and template_resume[-1] == brace_depth:
                template_resume.pop()
                i, ended = scan_template(i)
                regex_allowed, last_word, prev_dot = not ended, "", False
                continue
            brace_depth = max(brace_depth - 1, 0)
            regex_allowed, last_word, prev_dot = True, "", False
            continue
        ident = _IDENT_RE.match(text, i)
        if ident:
            word = ident.group(0)
            emit(word)
            is_property = prev_dot
            regex_allowed = not is_property and word in _KEYWORD_BEFORE_REGEX
            if control_head:
                # 控制头与 ( 之间只允许「for await」这一个词；其余任何标识符都解除待定
                if not (control_head == "for" and word == "await" and not is_property):
                    control_head = ""
            elif word in _CONTROL_KEYWORDS and not is_property:
                control_head = word
            last_word, prev_dot, last_ident_property = word, False, is_property
            i = ident.end()
            continue
        num = _NUM_RE.match(text, i)
        if num:
            emit(num.group(0))
            i, regex_allowed, last_word, prev_dot = num.end(), False, "", False
            control_head = ""
            continue
        if ch == ".":
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, False, "", True
            control_head = ""
            continue
        if (ch == "+" or ch == "-") and text.startswith(ch * 2, i):
            emit(ch * 2)
            i, regex_allowed, last_word, prev_dot = i + 2, False, "", False
            control_head = ""
            continue
        if ch == "#":
            # 2.3-A1 f02/f03：私有名前缀是属性位——#if/#of 不得落入控制关键字/上下文关键字表
            emit(ch)
            i, regex_allowed, last_word, prev_dot = i + 1, False, "", True
            control_head = ""
            continue
        other = _OTHER_RE.match(text, i)
        if other:
            emit(other.group(0))
            i, regex_allowed, last_word, prev_dot = other.end(), True, "", False
            control_head = ""
            continue
        emit(ch)
        i, regex_allowed, last_word, prev_dot = i + 1, True, "", False
        control_head = ""
    return "".join(out)
