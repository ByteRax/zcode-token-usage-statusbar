#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""浮层测试的静态分片依赖分析（只读，供 scripts/check_impact.py 的 --changed 选测细化）。

背景：改动 src/overlay/<分片>.js 时，fam_overlay 规则会选中全部 Node 测试；其中只有
一部分真的读取 overlay.js 产物全文，另一部分只按锚点/分片名取用特定分片。本模块
静态扫描每个测试文件「怎么取浮层源码」，让选测器只保留依赖了被改分片的测试。

四种取用方式（specs/dev-loop-speed.md「按分片细化浮层族」）：
- 整份读取：readOverlaySource() / readOverlaySource('overlay.js')、文件里出现
  'overlay.js' 字面量、OVERLAY_PATH / SRC_DIR（目录级）使用、readdirSync 枚举分片。
- 按锚点切：sliceOverlay(a, b[, {file}]) / getNamedSlice('名')——锚点在产物里的
  区间覆盖哪些分片，就依赖哪些分片。
- 直接读分片：readOverlayPart('NN-…js')、readFileSync 路径里带 src/overlay/NN-x.js
  字面量、sliceOverlay 的 file 选项直接指向分片。
- 无痕迹：没有上述任何取用（含只取 inject-main.cjs 的测试）。

保守原则（拿不准一律 whole / unknown，绝不排除）：
- 参数不是字面量（变量、拼接、模板串）→ unknown。
- 取用函数被别名、作为值传递、以认不出的成员方式使用 → unknown。
- getNamedSlice 名字未知 / 锚点在产物里找不到 → whole。
- 产物缺失、产物与分片漂移、文件读不了 → unknown。
- 经 require('./helpers/…') 用到的辅助文件按同一规则递归并入；
  tests/helpers/overlay-extract.cjs 是已知库，整份读取是它的实现细节，自身不扫。

拼接边界与 scripts/build_overlay.py 同源：src/overlay/ 下匹配
[0-9][0-9]-[A-Za-z0-9_-]+.js 的分片按字典序直接拼接、无分隔符，06 分片的
VERSION 台账多行注释折叠为同行；改拼接规则时两处必须同步。
"""
import posixpath
import re
import sys
from pathlib import Path

# 与 scripts/build_overlay.py 的 PART_RE 一致
PART_NAME_RE = re.compile(r"^[0-9]{2}-[A-Za-z0-9_-]+\.js$")
HELPER_REL = "tests/helpers/overlay-extract.cjs"
KNOWN_HELPER_BASENAME = "overlay-extract.cjs"

# VERSION 台账折叠：与 build_overlay.py 的 _LEDGER_BLOCK_RE / _fold_version_ledger 同源
_LEDGER_BLOCK_RE = re.compile(
    r"[ \t]*/\* VERSION 台账[^\n]*\r?\n((?:[ \t]*\* [^\n]*\r?\n)+)[ \t]*\*/\r?\n([ \t]*var VERSION = \"[^\"]+\";)"
)

FN_NAMES = (
    "readOverlaySource",
    "readInjectSource",
    "sliceOverlay",
    "sliceInject",
    "getNamedSlice",
    "getInjectSlice",
    "readOverlayPart",
)
_FN_ALT = "|".join(FN_NAMES)
_CALL_RE = re.compile(r"(?:(\w+)\s*\.\s*)?\b(" + _FN_ALT + r")\s*\(")
_FN_WORD_RE = re.compile(r"\b(" + _FN_ALT + r")\b")
_REQUIRE_OPEN_RE = re.compile(r"\brequire\s*\(")
_DECL_HEAD_RE = re.compile(
    r"(?:const|let|var)\s*(\{[^{}]*\}|[A-Za-z_$][\w$]*)\s*=\s*$"
)
_LITERAL_RE = re.compile(r"^(['\"])(.*)\1$", re.S)
_OVERLAY_JS_LIT_RE = re.compile(r"['\"]overlay\.js['\"]")
_READDIR_RE = re.compile(r"\breaddirSync\b")
_SRC_OVERLAY_DIR_RE = re.compile(r"src/overlay|'src'\s*,\s*'overlay'|\"src\"\s*,\s*\"overlay\"")
_LOCAL_SRC_DIR_DEF_RE = re.compile(
    r"(?:const|let|var)\s+SRC_DIR\s*=[^;\n]*(?:src/overlay|'src'\s*,\s*'overlay'|\"src\"\s*,\s*\"overlay\")"
)
# readFileSync( 窗口内的字面量分片路径：斜杠与逗号（path.join 参数）两种形态
_PART_IN_PATH_RE = re.compile(
    r"src/overlay/([0-9]{2}-[A-Za-z0-9_-]+\.js)"
    r"|'src'\s*,\s*'overlay'\s*,\s*['\"]([0-9]{2}-[A-Za-z0-9_-]+\.js)['\"]"
)
_FILE_OPT_RE = re.compile(r"\bfile\s*:\s*(?:(['\"])([^'\"]+)\1|(?!['\"])[^\s,}][^,}]*)")
_INCLUDE_END_RE = re.compile(r"\bincludeEnd\s*:\s*true\b")
# helper 导出里需要按保守规则处理的其它标识符
_IDENTIFIER_RULES = {
    "OVERLAY_PATH": "whole",
    "SRC_DIR": "whole",
    "INJECT_PATH": "inject",
    "NAMED_SLICES": "unknown",
    "INJECT_SLICES": "unknown",
}
_IDENTIFIER_RE = re.compile(
    r"\b(" + "|".join(sorted(_IDENTIFIER_RULES, key=len, reverse=True)) + r")\b"
)
_NAMED_SLICES_HEAD_RE = re.compile(r"\bconst\s+NAMED_SLICES\s*=\s*\{")
_NAMED_ENTRY_RE = re.compile(
    r"(\w+)\s*:\s*\[\s*"
    r"('(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\")\s*,\s*"
    r"('(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\")\s*"
    r"(?:,\s*(\{[^{}]*\})\s*)?\]"
)

SIMPLE_ESCAPES = {
    "n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v",
    "0": "\0", "\\": "\\", "'": "'", '"': '"', "`": "`", "/": "/",
}


def _unescape_js(body):
    # type: (str) -> object
    """JS 字符串字面量内容 → 实际文本；遇到解析不了的转义返回 None（按动态处理）。"""
    out = []
    i = 0
    n = len(body)
    while i < n:
        c = body[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        if i + 1 >= n:
            return None
        e = body[i + 1]
        if e in SIMPLE_ESCAPES:
            out.append(SIMPLE_ESCAPES[e])
            i += 2
            continue
        if e == "x" and i + 3 < n:
            try:
                out.append(chr(int(body[i + 2:i + 4], 16)))
                i += 4
                continue
            except ValueError:
                return None
        if e == "u":
            if i + 2 < n and body[i + 2] == "{":
                close = body.find("}", i + 3)
                if close < 0:
                    return None
                try:
                    out.append(chr(int(body[i + 3:close], 16)))
                    i = close + 1
                    continue
                except (ValueError, OverflowError):
                    return None
            if i + 5 < n:
                try:
                    out.append(chr(int(body[i + 2:i + 6], 16)))
                    i += 6
                    continue
                except ValueError:
                    return None
            return None
        if e == "\n":  # 行接续
            i += 2
            continue
        # 未知转义按 JS 语义去反斜杠（'\q' === 'q'）
        out.append(e)
        i += 2
    return "".join(out)


def _skip_string(text, i):
    # type: (str, int) -> int
    """text[i] 是引号；返回字符串结束后的下标，解析失败返回 -1。模板串整段跳过。"""
    quote = text[i]
    j = i + 1
    n = len(text)
    while j < n:
        c = text[j]
        if c == "\\":
            j += 2
            continue
        if c == quote:
            return j + 1
        j += 1
    return -1


def _match_paren(text, open_idx):
    # type: (str, int) -> int
    """text[open_idx] 是 '('；返回配对 ')' 下标（字符串感知），失败返回 -1。"""
    depth = 0
    i = open_idx
    n = len(text)
    while i < n:
        c = text[i]
        if c in "'\"`":
            i = _skip_string(text, i)
            if i < 0:
                return -1
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _split_top_args(arg_text):
    # type: (str) -> list
    """按顶层逗号切参数（括号/括号块/字符串感知）。解析失败返回 []。"""
    args = []
    depth = 0
    start = 0
    i = 0
    n = len(arg_text)
    while i < n:
        c = arg_text[i]
        if c in "'\"`":
            i = _skip_string(arg_text, i)
            if i < 0:
                return []
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == "," and depth == 0:
            args.append(arg_text[start:i])
            start = i + 1
        i += 1
    if depth != 0:
        return []
    args.append(arg_text[start:])
    return args


def _literal_arg(arg_text):
    # type: (str) -> object
    """字符串字面量实参 → 解析后的文本；空参数 → ""；其它（变量/模板/表达式）→ None。"""
    s = arg_text.strip()
    if not s:
        return ""
    m = _LITERAL_RE.match(s)
    if not m:
        return None
    return _unescape_js(m.group(2))


class _Ev(object):
    """单文件的取用证据。whole / unknown / parts / inject。"""

    __slots__ = ("whole", "unknown", "parts", "inject")

    def __init__(self):
        # type: () -> None
        self.whole = False
        self.unknown = False
        self.parts = set()
        self.inject = False

    def merge(self, other):
        # type: (_Ev) -> None
        self.whole = self.whole or other.whole
        self.unknown = self.unknown or other.unknown
        self.parts |= other.parts
        self.inject = self.inject or other.inject

    def mode(self):
        # type: () -> str
        if self.whole:
            return "whole"
        if self.unknown:
            return "unknown"
        if self.parts:
            return "parts"
        return "none"


def _masked(text, spans):
    # type: (str, list) -> object
    """返回一个过滤器：与 spans 任一区间相交的 [start, end) 视为被遮蔽。"""
    spans = sorted(spans)

    def hidden(start, end):
        # type: (int, int) -> bool
        for s, e in spans:
            if s < end and start < e:
                return True
            if s >= end:
                break
        return False

    return hidden


def _fold_version_ledger(text):
    # type: (str) -> str
    def _repl(match):
        items = [re.sub(r"^[ \t]*\* ", "", line.rstrip("\r")) for line in match.group(1).splitlines()]
        return match.group(2) + "   //" + " ".join(items)

    return _LEDGER_BLOCK_RE.sub(_repl, text, count=1)


class _Context(object):
    """产物文本、分片边界与具名切片表。构建失败返回 None（全部按 unknown 保守）。"""

    __slots__ = ("text", "bounds", "by_name", "named")

    def __init__(self, text, bounds, by_name, named):
        # type: (str, list, dict, dict) -> None
        self.text = text
        self.bounds = bounds  # [(name, start, end)]
        self.by_name = by_name  # {name: 折叠后的分片文本}
        self.named = named  # {slice名: (start锚点, end锚点, includeEnd)}


def build_context(root):
    # type: (object) -> object
    root = Path(root)
    overlay_path = root / "overlay.js"
    src_dir = root / "src" / "overlay"
    if not overlay_path.is_file() or not src_dir.is_dir():
        return None
    try:
        text = overlay_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    names = sorted(p.name for p in src_dir.iterdir() if p.is_file() and PART_NAME_RE.match(p.name))
    if not names:
        return None
    bounds = []
    by_name = {}
    offset = 0
    for name in names:
        try:
            raw = (src_dir / name).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None
        folded = _fold_version_ledger(raw)
        by_name[name] = folded
        bounds.append((name, offset, offset + len(folded)))
        offset += len(folded)
    if "".join(by_name[n] for n in names) != text:
        return None  # 产物与分片漂移（手改产物、未同步）：不提供边界，全部按 unknown
    return _Context(text, bounds, by_name, _parse_named_slices(root / HELPER_REL))


def _parse_named_slices(helper_path):
    # type: (object) -> dict
    """从 overlay-extract.cjs 文本提取 NAMED_SLICES 条目；解析失败的条目直接省略
    （getNamedSlice('该名') 会按「名字未知 → whole」保守处理）。"""
    try:
        text = Path(helper_path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return {}
    head = _NAMED_SLICES_HEAD_RE.search(text)
    if not head:
        return {}
    close = _match_paren(text, head.end() - 1)
    if close < 0:
        return {}
    seg = text[head.end():close]
    named = {}
    for m in _NAMED_ENTRY_RE.finditer(seg):
        sa = _unescape_js(m.group(2)[1:-1])
        sb = _unescape_js(m.group(3)[1:-1])
        if sa is None or sb is None:
            continue
        inc = bool(m.group(4) and _INCLUDE_END_RE.search(m.group(4)))
        named[m.group(1)] = (sa, sb, inc)
    return named


def _parts_covering(ctx, start, end):
    # type: (_Context, int, int) -> list
    return [name for (name, s, e) in ctx.bounds if s < end and e > start]


def _locate_region(ctx, start_anchor, end_anchor, include_end):
    # type: (_Context, str, str, bool) -> object
    """在产物上定位锚点区间 → 覆盖的分片列表；锚点缺失返回 None（调用方按 whole）。"""
    a = ctx.text.find(start_anchor)
    if a < 0:
        return None
    b = ctx.text.find(end_anchor, a + len(start_anchor))
    if b < 0:
        return None
    end = b + len(end_anchor) if include_end else b
    return _parts_covering(ctx, a, max(end, a + 1))


def _locate_region_in_text(haystack, start_anchor, end_anchor, include_end):
    # type: (str, str, str, bool) -> bool
    a = haystack.find(start_anchor)
    if a < 0:
        return False
    b = haystack.find(end_anchor, a + len(start_anchor))
    return b >= 0


def _resolve_helper_spec(file_rel, spec):
    # type: (str, str) -> object
    """require 相对说明符 → tests/helpers/ 下的仓库相对路径；不是相对 helpers 引用返回 None。"""
    if not (spec.startswith("./") or spec.startswith("../")):
        return None
    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(file_rel), spec))
    if resolved.startswith("tests/helpers/"):
        return resolved
    return None


def _extract_requires(file_rel, text):
    # type: (str, str) -> tuple
    """扫描 require 调用。返回 (遮蔽区间, helper 对象名集合, helper 相对路径列表, 动态标记)。

    - require 参数非字面量 → 动态（unknown）。
    - 字面量指向 tests/helpers/ 但文件不存在 → 动态（解析不到，unknown）。
    - 解构重命名（{ sliceOverlay: so }）→ 动态（别名，unknown）。
    - 整对象导入（const h = require(...)）→ 记对象名，h.fn(...) 仍按可识别调用处理。
    """
    spans = []
    obj_names = set()
    helper_rels = []
    dynamic = False
    n = len(text)
    for m in _REQUIRE_OPEN_RE.finditer(text):
        open_idx = m.end() - 1
        close = _match_paren(text, open_idx)
        if close < 0:
            dynamic = True
            continue
        arg = text[open_idx + 1:close].strip()
        head = _DECL_HEAD_RE.search(text[:m.start()])
        stmt_start = head.start() if head else m.start()
        is_helper = False
        lit = _literal_arg(arg) if arg else None
        if arg and lit is not None:
            target = _resolve_helper_spec(file_rel, lit)
            if target is not None:
                is_helper = True
                helper_rels.append(target)
        else:
            dynamic = True  # 参数非字面量或缺失：解析不了，按 unknown
        if is_helper and head:
            decl = head.group(1)
            if decl.startswith("{"):
                # 正名导入（含 FN 名与 OVERLAY_PATH 等标识符）由后续扫描按正常规则处理；
                # 解构重命名（{ sliceOverlay: so }）是别名，扫描器跟不住 → 保守 unknown
                for item in decl[1:-1].split(","):
                    if item.strip() and ":" in item:
                        dynamic = True
                        break
            else:
                obj_names.add(decl)
        if is_helper:
            spans.append((stmt_start, close + 1))
    return spans, obj_names, helper_rels, dynamic


def _apply_call(ev, ctx, fn, args_text):
    # type: (_Ev, object, str, str) -> None
    args = _split_top_args(args_text)
    if not args:
        ev.unknown = True
        return
    first = _literal_arg(args[0]) if len(args) > 0 else None
    if fn == "readInjectSource":
        ev.inject = True
        return
    if fn == "getInjectSlice":
        name = _literal_arg(args[0])
        if name is None:
            ev.unknown = True
        else:
            ev.inject = True
        return
    if fn == "readOverlaySource":
        if first is None:
            ev.unknown = True
        elif first == "" or first == "overlay.js":
            ev.whole = True
        elif first == "inject-main.cjs":
            ev.inject = True
        elif first.startswith("src/overlay/") and PART_NAME_RE.match(first[len("src/overlay/"):]):
            ev.parts.add(first[len("src/overlay/"):])
        # 其它字面量（读别的文件）不构成浮层依赖
        return
    if fn == "readOverlayPart":
        if first is None:
            ev.whole = True  # 非字面量分片名（规格明示）：保守按整份
        elif PART_NAME_RE.match(first):
            ev.parts.add(first)
        else:
            ev.whole = True  # 字面量但不是有效分片名：运行时会炸，保守按整份
        return
    if fn in ("sliceOverlay", "sliceInject"):
        if len(args) < 2:
            ev.unknown = True
            return
        start_a = _literal_arg(args[0])
        end_a = _literal_arg(args[1])
        if start_a is None or end_a is None:
            ev.unknown = True
            return
        include_end = False
        if fn == "sliceOverlay":
            target = "overlay.js"
            if len(args) >= 3:
                opts = args[2].strip()
                if opts.startswith("{") and opts.endswith("}"):
                    fm = _FILE_OPT_RE.search(opts)
                    if fm and fm.group(2) is not None:
                        target = fm.group(2)
                    elif fm:
                        ev.unknown = True  # file 选项非字面量
                        return
                    if _INCLUDE_END_RE.search(opts):
                        include_end = True
                else:
                    ev.unknown = True  # opts 是变量
                    return
        else:
            target = "inject-main.cjs"
        if target == "inject-main.cjs":
            ev.inject = True
            return
        if target == "overlay.js":
            if ctx is None:
                ev.unknown = True
                return
            got = _locate_region(ctx, start_a, end_a, include_end)
            if got is None:
                ev.whole = True
            else:
                ev.parts.update(got)
            return
        if target.startswith("src/overlay/") and PART_NAME_RE.match(target[len("src/overlay/"):]):
            part_name = target[len("src/overlay/"):]
            if ctx is not None and part_name in ctx.by_name:
                if _locate_region_in_text(ctx.by_name[part_name], start_a, end_a, include_end):
                    ev.parts.add(part_name)
                else:
                    ev.whole = True
            else:
                ev.whole = True
            return
        # 其它字面量目标（别的文件）不构成浮层依赖
        return
    if fn == "getNamedSlice":
        name = _literal_arg(args[0])
        if name is None:
            ev.unknown = True
            return
        include_end = False
        if len(args) >= 2:
            opts = args[1].strip()
            if opts.startswith("{") and opts.endswith("}"):
                if _INCLUDE_END_RE.search(opts):
                    include_end = True
            elif opts:
                ev.unknown = True
                return
        if ctx is None or name not in ctx.named:
            ev.whole = True  # 名字未知或没有产物边界：最保守
            return
        sa, sb, inc = ctx.named[name]
        got = _locate_region(ctx, sa, sb, inc or include_end)
        if got is None:
            ev.whole = True
        else:
            ev.parts.update(got)
        return
    ev.unknown = True


def _scan_source(file_rel, text, ctx, scanner, visiting):
    # type: (str, str, object, object, set) -> _Ev
    ev = _Ev()
    spans, obj_names, helper_rels, dynamic = _extract_requires(file_rel, text)
    if dynamic:
        ev.unknown = True
    hidden = _masked(text, spans)

    # helpers 递归并入（访问集防环；overlay-extract.cjs 是已知库，不扫）
    for helper_rel in helper_rels:
        if helper_rel.endswith(KNOWN_HELPER_BASENAME):
            continue
        sub = scanner.scan(helper_rel, visiting)
        ev.merge(sub)

    # 可识别调用
    call_spans = []
    for m in _CALL_RE.finditer(text):
        if hidden(m.start(), m.end()):
            continue
        prefix = m.group(1)
        fn = m.group(2)
        if prefix is not None and prefix not in obj_names:
            ev.unknown = True  # 认不出的对象前缀
            call_spans.append((m.start(), m.end()))
            continue
        open_idx = m.end() - 1
        close = _match_paren(text, open_idx)
        if close < 0:
            ev.unknown = True
            call_spans.append((m.start(), m.end()))
            continue
        _apply_call(ev, ctx, fn, text[open_idx + 1:close])
        call_spans.append((m.start(), close + 1))

    def covered(s, e):
        # type: (int, int) -> bool
        for cs, ce in call_spans:
            if cs <= s and e <= ce:
                return True
        return False

    # 剩余的取用函数名出现（别名、传值、无括号引用）→ unknown
    for m in _FN_WORD_RE.finditer(text):
        if hidden(m.start(), m.end()) or covered(m.start(), m.end()):
            continue
        ev.unknown = True

    # helper 整对象变量的非调用使用（h.other() / h 作为值）→ unknown；
    # h.fn(...) 形式的 h 已落在可识别调用的 span 里，不重复计
    for name in obj_names:
        member_re = re.compile(r"\b" + re.escape(name) + r"\s*\.\s*(\w+)\s*\(")
        bare_re = re.compile(r"\b" + re.escape(name) + r"\b")
        for m in member_re.finditer(text):
            if hidden(m.start(), m.end()):
                continue
            if m.group(1) not in FN_NAMES:
                ev.unknown = True
        for m in bare_re.finditer(text):
            if hidden(m.start(), m.end()) or covered(m.start(), m.end()):
                continue
            ev.unknown = True  # 对象本身被当值传递或以认不出的方式使用

    # helper 导出的路径/目录标识符（OVERLAY_PATH、SRC_DIR…）非导入使用 → 按保守规则
    for m in _IDENTIFIER_RE.finditer(text):
        if hidden(m.start(), m.end()):
            continue
        rule = _IDENTIFIER_RULES[m.group(1)]
        if rule == "whole":
            ev.whole = True
        elif rule == "inject":
            ev.inject = True
        else:
            ev.unknown = True

    # 本地 SRC_DIR 定义（目录级直读分片）→ whole
    if _LOCAL_SRC_DIR_DEF_RE.search(text):
        ev.whole = True

    # overlay.js 字面量（直读产物）→ whole
    if _OVERLAY_JS_LIT_RE.search(text):
        ev.whole = True

    # readdirSync 枚举分片目录 → whole
    if _READDIR_RE.search(text) and _SRC_OVERLAY_DIR_RE.search(text):
        ev.whole = True

    # readFileSync 直读分片：窗口内能提出字面量分片名 → parts；提不出 → whole
    if "readFileSync" in text:
        for m in re.finditer(r"readFileSync\s*\(", text):
            window = text[m.end():m.end() + 200]
            pm = _PART_IN_PATH_RE.search(window)
            if pm:
                ev.parts.add(pm.group(1) or pm.group(2))
            elif _SRC_OVERLAY_DIR_RE.search(window):
                ev.whole = True
    return ev


class _Scanner(object):
    def __init__(self, root, ctx):
        # type: (object, object) -> None
        self.root = Path(root)
        self.ctx = ctx
        self._cache = {}

    def scan(self, rel, visiting):
        # type: (str, set) -> _Ev
        if rel in self._cache:
            return self._cache[rel]
        if rel in visiting:
            return _Ev()  # 环：不再展开（该文件自身的结论由首次扫描给出）
        visiting.add(rel)
        try:
            text = (self.root / rel).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            ev = _Ev()
            ev.unknown = True
        else:
            try:
                ev = _scan_source(rel, text, self.ctx, self, visiting)
            except Exception:
                ev = _Ev()
                ev.unknown = True
        visiting.discard(rel)
        self._cache[rel] = ev
        return ev


def overlay_part_usage(root, test_files):
    # type: (object, object) -> dict
    """对一批测试文件做静态浮层取用归类。

    返回 {仓库相对路径: {"mode": "whole"|"parts"|"none"|"unknown", "parts": [分片名,…]}}。
    任何拿不准的情形都归 whole / unknown，绝不给出可排除的 parts 结论。
    """
    root_path = Path(root)
    files = sorted(set(test_files))
    ctx = build_context(root_path)
    scanner = _Scanner(root_path, ctx)
    result = {}
    for rel in files:
        ev = scanner.scan(rel, set())
        result[rel] = {"mode": ev.mode(), "parts": sorted(ev.parts)}
    return result


def refine_overlay_tests(root, selected_node_files, changed_parts):
    # type: (object, object, object) -> tuple
    """按改动分片细化浮层族选中的 Node 测试。

    只排除 mode == "parts" 且其分片集合与 changed_parts 没有交集的文件；
    whole / none / unknown 一律保留。返回 (保留列表, 排除列表)，均按仓库相对路径排序。
    """
    files = sorted(set(selected_node_files))
    changed = set(changed_parts or ())
    if not changed:
        return files, []
    try:
        usage = overlay_part_usage(root, files)
    except Exception:
        return files, []
    kept = []
    out = []
    for rel in files:
        info = usage.get(rel) or {"mode": "unknown", "parts": []}
        if info.get("mode") == "parts" and not (set(info.get("parts") or ()) & changed):
            out.append(rel)
        else:
            kept.append(rel)
    return kept, out


def main(argv=None):
    # type: (object) -> int
    """只读诊断入口：python3 scripts/check_deps.py [测试文件…]——打印归类分布。"""
    argv = list(sys.argv[1:]) if argv is None else list(argv)
    root = Path(__file__).resolve().parents[1]
    files = argv
    usage = overlay_part_usage(root, files)
    counts = {}
    for rel in files:
        counts[usage[rel]["mode"]] = counts.get(usage[rel]["mode"], 0) + 1
    for rel in files:
        print("{}\t{}\t{}".format(usage[rel]["mode"], ",".join(usage[rel]["parts"]), rel))
    print("分布: " + " ".join("{}={}".format(k, v) for k, v in sorted(counts.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
