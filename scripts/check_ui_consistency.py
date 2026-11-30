#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""UI 一致性静态棘轮检查器（specs/ui-design-system.md §7，Phase 1）。

零依赖、Python 3.8+ 标准库；只读扫描生产源，用基线阻止 UI 字面量净增长。

用法：
  python3 -B scripts/check_ui_consistency.py [--check]
      按 scripts/ui_consistency_baseline.json 判定当前树（默认仓库根；无参数等价 --check）。
      退出码 0=通过；1=有新违规 / 疑似重命名 / 基线 rules_version 不匹配；2=用法或环境错误
      （无基线、基线非法、参数错）。
  python3 -B scripts/check_ui_consistency.py --json [--no-time] [--root DIR]
      纯报告模式：把机器可读报告打到 stdout，不做判定、不读基线（退出码恒 0）。
      输出稳定性：键排序 + 命中排序确定；--no-time 把 generated_at 固定为空串，同一输入
      两次输出逐字节相同；不带 --no-time 时两次输出仅 generated_at 不同。
  python3 -B scripts/check_ui_consistency.py --report PATH [--no-time] …
      把与 --json 相同结构的报告写到 PATH（同目录临时文件 + os.replace 原子替换），其余同上。
  python3 -B scripts/check_ui_consistency.py --write-baseline --from-root DIR --base-sha SHA
      把 DIR 的扫描结果原样写成基线并记录 base_sha。这是唯一允许「增长」的入口：供首次
      生成（干净导出目录）或规则升级后按旧基线提交重新生成；脚本不判断 git 状态，增长
      与否取决于调用方传入的目录。若目标基线已存在且可解析，其 exceptions 清单原样继承
      （其余字段全部重算）。写入前先打印将写入的文件数与命中总数。
  python3 -B scripts/check_ui_consistency.py --update-baseline [--root DIR]
      以当前树更新基线，只允许收敛（每个指纹计数不增、无新指纹、无新文件命中），否则
      拒绝并退出 1。base_sha 与 exceptions 原样保留；基线里当前树已无命中的路径随之移除。

--baseline PATH 可把基线指到别处（默认 <本脚本仓库根>/scripts/ui_consistency_baseline.json）。

扫描面（相对 --root）：
  desktop    src/overlay/ 下 ^\\d\\d-[A-Za-z0-9_-]+\\.js$ 的分片
  extension  plugins/zcode-token-usage-statusbar/extension-view-*.js（内容是 HTML，不是 JS）
  workbuddy  wb-overlay.cjs
  mobile     src/mobile/*.js
生成物 overlay.js 与其插件副本不做扫描、不计数；两者字节不一致时输出漂移提示（不影响退出码）。

规则（RULES_VERSION = 2，规则名稳定；v2 新增例外 3「Token 声明值」，对既有基线计数无影响）：
  raw-color              值位置的颜色字面量：#rgb / #rgba(4 位) / #rrggbb / #rrggbbaa、
                         rgb() / rgba() / hsl() / hsla()。位于 var(--x, 回退值) 回退位置
                         （含嵌套 var）的字面量不计（按行内括号配对判定）。
  font-size-raw          font-size: 值含 px/pt 绝对长度，且未引用 var(--ui-font-size /
                         var(--text-ui- / var(--zu-ui-fs-。inherit 与 em/rem/% 相对单位不计。
  font-family-hardcoded  font-family: 值不以 var(--font-sans / var(--font-mono /
                         var(--zu-ui-ff- 开头（inherit 不计）。
  z-index-raw-high       z-index: / zIndex: / style.zIndex= 处 ≥1000 的裸数值；var( 形式不计。
  inline-svg             模板文本里每处 <svg 计一条。
  root-selector          CSS 选择器位置的独立 :root / html / body token（后随 , 或 {）。
                         extension 面（自有 HTML 文档）豁免本规则。

例外（精确限定，不做任何整文件白名单）：
  1) Token 注册表本体：src/overlay/00-ui-a-tokens-and-icons.js 内 var ZU_TOKENS = { … 配对 };
     区间（括号配对计数定位）对全部规则豁免。
  2) 基线 exceptions 清单：每项必须带非空 path / rule / fingerprint / reason / owner 五字段；
     命中 (path, rule, fingerprint) 与清单匹配时整条豁免（不计数、不参与判定）。字段缺失
     即非法基线（退出码 2）。
  3) Token 声明值（v2）：位于 --zu-ui-<name>: <值> 声明值区间内的颜色 / 字号 / 字族字面量不计——
     Token 的值是受控常量，不是散落写死（例如 WorkBuddy 没有宿主变量，其 Token 适配块直接写
     字面量）。<name> 必须是 00-ui-a 分片 ZU_TOKENS 注册表里登记过的名字，随手起的 --zu-ui-foo
     不豁免；读不到注册表时不豁免任何声明。只豁免值所在区间；同一文本出现在声明之外照常计数；
     z-index / inline-svg / root-selector 不受此例外影响。var(--zu-ui-x, …) 是「消费」不是「声明」
     （后面是逗号），不会命中本例外。

指纹：sha1(规则名 + "|" + 归一化命中文本)（whitespace 折叠），不含路径与行号。规格文字原写
「含相对路径」，但同一规格又要求重命名后可把基线路径键人工迁移、且迁移不得失配——含路径的
指纹在路径键迁移后永远对不上，迁移流程无法工作；故实现为不含路径：同文本跨文件同指纹，
这正是「疑似重命名」检测与「移到其他端不豁免」两条语义的基础。

判定（--check）：逐文件、逐规则、逐指纹比较候选计数与基线计数：
  - 候选计数 > 基线、基线没有的指纹、基线完全没条目的文件出现命中 → 新违规（失败）；
  - 候选计数 < 基线 → 已收敛（通过，提示可 --update-baseline）；
  - 基线路径当前树无任何命中 → 孤儿路径（仅提示）；若某候选路径含该路径的相同指纹 →
    疑似重命名（失败），人工把基线 files 路径键迁移过去后复检，迁移不带来新额度；
  - 基线 rules_version 与本脚本不一致 → 拒绝判定（退出码 1）：按规则升级流程在旧基线
    SHA 与候选树双跑并报告差值，经独立 review 后用 --write-baseline --from-root 重新生成。
  禁止任何跨文件、跨规则、跨指纹的抵消。

注释处理：JS 面先跨行剥离 /* */（替换为空格、保留换行与字符偏移），再整行置空去空白后以
//、/*、* 开头的行；HTML 面剥离 <!-- --> 与 /* */。刻意不做字符串感知的剥离（正则字面量里
的引号会让扫描器吞掉大段代码）。

已知盲区（漏报方向为主；基线吸收既有值，棘轮只拦净增长）：
  - 行尾注释里的字面量（x(); // #fff）会被计数——注释豁免只认整行注释与块注释；
  - 出现在字符串 / 正则字面量里的 /* 会按块注释剥离（非字符串感知的既定代价）；
  - 跨行拼接的 CSS（前半行 font-size、后半行数值）与跨行的 var( 回退不会命中 / 豁免；
  - fontSize 驼峰键值对、SVG 的 font-size="12" 属性、style["zIndex"] 形式不在规则覆盖内；
  - 字符串里的示例色、业务色字典与普通声明无法区分，全部计数（应走 exceptions 登记豁免）；
  - JS 的 var html, body 声明行与 foo(html, …) 调用会误报 root-selector（选择器与代码共用
    token，不做语法分析无法区分），误报进基线即可，不影响棘轮方向。

逃逸防护：src/overlay 与 src/mobile 是排他目录（只应含被扫的分片）。目录里出现任何未被扫描的常规文件
（如 notes.txt、x.js.bak、子目录里的文件）时，--check、--update-baseline、--write-baseline 一律失败，
防止把违规挪进未扫文件逃避计数。extension 面所在目录不是排他目录（还装着其它插件文件）。

基线更新流程：首次在基线提交的干净导出目录上 --write-baseline --from-root <目录> --base-sha
<SHA>；日常收敛用 --update-baseline；新增规则或调整计数口径（RULES_VERSION 升位）时，在旧
基线提交与候选树上双跑并报告差值，经独立 review 后重新 --write-baseline。基线与本脚本的
每次变更都需独立 reviewer（specs/ui-design-system.md §7）。
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import sys
from pathlib import Path

RULES_VERSION = 2
SCHEMA_VERSION = 1
TOOL_NAME = "scripts/check_ui_consistency.py"
BASELINE_NAME = "ui_consistency_baseline.json"

RULE_NAMES = ("raw-color", "font-size-raw", "font-family-hardcoded",
              "z-index-raw-high", "inline-svg", "root-selector")

REPO_ROOT = Path(__file__).resolve().parents[1]

DESKTOP_PART_RE = re.compile(r"^\d\d-[A-Za-z0-9_-]+\.js$")
EXTENSION_PART_RE = re.compile(r"^extension-view-[A-Za-z0-9_-]*\.js$")
MOBILE_PART_RE = re.compile(r"^[A-Za-z0-9_-]+\.js$")

# (surface, kind, rel, 文件名正则, 源码种类, 是否排他目录)
# 排他目录 = 该目录只应含被扫描的分片；目录里出现任何未被扫描的常规文件（含子目录）即判失败，
# 否则把违规挪进 notes.txt / *.bak 之类的文件就能逃逸（specs/ui-design-system.md §7）。extension 面所在目录
# 还装着大量非本面文件，不是排他目录。
SURFACES = (
    ("desktop", "dir", "src/overlay", DESKTOP_PART_RE, "js", True),
    ("extension", "dir", "plugins/zcode-token-usage-statusbar", EXTENSION_PART_RE, "html", False),
    ("workbuddy", "file", "wb-overlay.cjs", None, "js", False),
    ("mobile", "dir", "src/mobile", MOBILE_PART_RE, "js", True),
)

TOKENS_ANCHOR = "var ZU_TOKENS = {"
TOKENS_ANCHOR_RELPATH = "src/overlay/00-ui-a-tokens-and-icons.js"

HEX_COLOR_RE = re.compile(
    r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])")
COLOR_FUNC_RE = re.compile(r"\b(?:rgba?|hsla?)\(")
FONT_SIZE_RE = re.compile(r"font-size\s*:\s*([^;}]{0,200})")
FONT_SIZE_ABS_RE = re.compile(r"\d\s*(?:px|pt)\b", re.I)
FONT_SIZE_EXEMPT = ("var(--ui-font-size", "var(--text-ui-", "var(--zu-ui-fs-")
FONT_FAMILY_RE = re.compile(r"font-family\s*:\s*([^;}]{0,200})")
FONT_FAMILY_EXEMPT = ("var(--font-sans", "var(--font-mono", "var(--zu-ui-ff-")
ZINDEX_RE = re.compile(r"(?<![-\w])(?:z-index\s*:|zIndex\s*[=:])\s*[\"']?(-?\d+)")
SVG_RE = re.compile(r"<svg\b")
ROOT_SEL_RE = re.compile(r"(?<![\w.$#-])(?::root|html|body)(?![\w-])(?=\s*[,{])")
# Token 声明：--zu-ui-<name>: <值>（值到分号或 JS 字符串引号为止）。Token 的值本身就是受控常量，
# 其中的颜色 / 字号 / 字族字面量是「Token 定义」而不是散落写死——精确豁免，且只豁免值所在区间。
TOKEN_DECL_RE = re.compile(r"(--zu-ui-[a-z0-9-]+)\s*:\s*[^;'\"']*")   # 捕获组 1 = Token 名


def fail(code, msg):
    sys.stderr.write(msg.rstrip() + "\n")
    raise SystemExit(code)


def _pin_utf8():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass


def _norm(text):
    text = re.sub(r"\s+", " ", text).strip()
    return text[:200]


def _spacify(span):
    return re.sub(r"[^\n]", " ", span)


def _strip_comments(text, kind):
    """剥离注释；只做替换、绝不缩短文本，保证偏移与行号稳定。不做字符串感知。"""
    if kind == "html":
        text = re.sub(r"<!--.*?-->", lambda m: _spacify(m.group(0)), text, flags=re.S)
        text = re.sub(r"/\*.*?\*/", lambda m: _spacify(m.group(0)), text, flags=re.S)
        return text
    out = list(text)
    n = len(text)
    i = 0
    while i < n:
        i = text.find("/*", i)
        if i < 0:
            break
        j = text.find("*/", i + 2)
        end = n if j < 0 else j + 2
        for k in range(i, end):
            if text[k] != "\n":
                out[k] = " "
        i = end
    lines = "".join(out).split("\n")
    for idx, line in enumerate(lines):
        s = line.lstrip()
        if s.startswith(("//", "/*", "*")):
            lines[idx] = " " * len(line)
    return "\n".join(lines)


def _tokens_interval(relpath, text):
    """ZU_TOKENS 注册表区间（含起始锚与收尾 };）；仅限登记文件。"""
    if relpath != TOKENS_ANCHOR_RELPATH:
        return None
    start = text.find(TOKENS_ANCHOR)
    if start < 0:
        return None
    depth = 0
    k = start + len(TOKENS_ANCHOR) - 1  # 锚点自带的 '{'
    n = len(text)
    while k < n:
        c = text[k]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return (start, k + 2) if text[k + 1:k + 2] == ";" else (start, k + 1)
        k += 1
    return (start, n)


def _fallback_spans(line):
    """行内处于 var(--x, 回退…) 位置的字符区间列表（含嵌套 var 的回退）。"""
    spans = []
    stack = []  # [is_var, comma_seen]
    in_fb = False
    start = 0
    n = len(line)
    for i, ch in enumerate(line):
        if ch == "(":
            j = i
            while j > 0 and line[j - 1] in " \t":
                j -= 1
            is_var = False
            if j >= 3 and line[j - 3:j] == "var":
                if j == 3 or not (line[j - 4].isalnum() or line[j - 4] in "_$"):
                    is_var = True
            stack.append([is_var, False])
        elif ch == ")":
            if stack:
                stack.pop()
        elif ch == "," and stack:
            stack[-1][1] = True
        cur = any(g[0] and g[1] for g in stack)
        if cur and not in_fb:
            start = i
            in_fb = True
        elif not cur and in_fb:
            spans.append((start, i))
            in_fb = False
    if in_fb:
        spans.append((start, n))
    return spans


def _balanced_paren_end(line, open_idx, maxlen=160):
    depth = 0
    limit = min(len(line), open_idx + maxlen)
    for k in range(open_idx, limit):
        c = line[k]
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth <= 0:
                return k + 1
    return limit


def _scan_line(line, surface, token_names=None):
    """返回 [(rule, 列偏移, 归一化命中文本)]。token_names：已注册的 Token 名集合（None = 不豁免任何声明）。"""
    found = []
    fb = _fallback_spans(line)
    td = [(m.start(), m.end()) for m in TOKEN_DECL_RE.finditer(line)
          if token_names and m.group(1) in token_names]

    def exempt(pos):
        for s, e in fb:
            if s <= pos < e:
                return True
        for s, e in td:
            if s <= pos < e:
                return True
        return False

    for m in HEX_COLOR_RE.finditer(line):
        if exempt(m.start()):
            continue
        found.append(("raw-color", m.start(), m.group(0)))
    for m in COLOR_FUNC_RE.finditer(line):
        if exempt(m.start()):
            continue
        end = _balanced_paren_end(line, m.end() - 1)
        found.append(("raw-color", m.start(), line[m.start():end]))
    for m in FONT_SIZE_RE.finditer(line):
        val = m.group(1)
        if FONT_SIZE_ABS_RE.search(val) and not any(p in val for p in FONT_SIZE_EXEMPT):
            found.append(("font-size-raw", m.start(), m.group(0)))
    for m in FONT_FAMILY_RE.finditer(line):
        val = m.group(1).strip()
        if val and val.lower() != "inherit" and not any(val.startswith(p) for p in FONT_FAMILY_EXEMPT):
            found.append(("font-family-hardcoded", m.start(), m.group(0)))
    for m in ZINDEX_RE.finditer(line):
        try:
            value = int(m.group(1))
        except ValueError:
            continue
        if value >= 1000:
            found.append(("z-index-raw-high", m.start(), m.group(0)))
    for m in SVG_RE.finditer(line):
        found.append(("inline-svg", m.start(), m.group(0)))
    if surface != "extension":
        for m in ROOT_SEL_RE.finditer(line):
            found.append(("root-selector", m.start(), m.group(0)))
    return [(rule, pos, _norm(text)) for rule, pos, text in found]


def scan_file(root, relpath, source_kind, surface, token_names=None):
    path = root / relpath
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        fail(2, "无法读取扫描目标 %s: %s" % (path, exc))
    stripped = _strip_comments(text, source_kind)
    interval = _tokens_interval(relpath, stripped)
    hits = []
    offset = 0
    for line_no, line in enumerate(stripped.split("\n"), 1):
        for rule, pos, ntext in _scan_line(line, surface, token_names):
            if interval and interval[0] <= offset + pos < interval[1]:
                continue
            fp = hashlib.sha1((rule + "|" + ntext).encode("utf-8")).hexdigest()
            hits.append({"rule": rule, "line": line_no, "text": ntext, "fingerprint": fp})
        offset += len(line) + 1
    return hits


def surface_files(root):
    result = []
    for sname, kind, rel, rx, srckind, _exclusive in SURFACES:
        rels = []
        base = root / rel
        if kind == "dir":
            if base.is_dir():
                for p in sorted(base.iterdir()):
                    if p.is_file() and rx.match(p.name):
                        rels.append(rel + "/" + p.name)
        elif base.is_file():
            rels.append(rel)
        result.append((sname, srckind, rels))
    return result


def registered_token_names(root):
    """从 00-ui-a 分片的 ZU_TOKENS 注册表提取合法 Token 名（--zu-ui-<key>）。
    Token 声明值豁免只认这些名字——随手起一个 --zu-ui-foo 不能逃过计数。读不到注册表时返回 None。"""
    path = root / TOKENS_ANCHOR_RELPATH
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    stripped = _strip_comments(text, "js")
    interval = _tokens_interval(TOKENS_ANCHOR_RELPATH, stripped)
    if not interval:
        return None
    body = stripped[interval[0]:interval[1]]
    return set("--zu-ui-" + k for k in re.findall(r'"([a-z0-9-]+)"\s*:', body))


def stray_files(root):
    """排他目录里未被扫描的常规文件（递归，含子目录；以 "." 开头的隐藏文件不算）。非空即按新违规处理。"""
    out = []
    for _sname, kind, rel, rx, _srckind, exclusive in SURFACES:
        if kind != "dir" or not exclusive:
            continue
        base = root / rel
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file() or p.name.startswith("."):
                continue
            if p.parent == base and rx.match(p.name):
                continue
            out.append(rel + "/" + p.relative_to(base).as_posix())
    return out


def scan_root(root):
    scanned = {}
    files_scanned = 0
    token_names = registered_token_names(root)
    for sname, srckind, rels in surface_files(root):
        fdict = {}
        for relp in rels:
            fdict[relp] = scan_file(root, relp, srckind, sname, token_names)
            files_scanned += 1
        scanned[sname] = fdict
    return scanned, files_scanned


def analyze(scanned, exc_set):
    """按 (path, rule, fingerprint) 聚合；豁免命中整条剔除。"""
    counts = {}
    hits_index = {}
    total = 0
    files_with_hits = set()
    exc_applied = 0
    for sname, _, _, _, _, _ in SURFACES:
        for relp in sorted(scanned.get(sname, {})):
            kept = []
            for h in scanned[sname][relp]:
                if (relp, h["rule"], h["fingerprint"]) in exc_set:
                    exc_applied += 1
                else:
                    kept.append(h)
            if not kept:
                continue
            files_with_hits.add(relp)
            kept.sort(key=lambda x: (x["line"], x["text"], x["fingerprint"]))
            for h in kept:
                m = counts.setdefault(relp, {}).setdefault(h["rule"], {})
                m[h["fingerprint"]] = m.get(h["fingerprint"], 0) + 1
                hits_index.setdefault(relp, {}).setdefault(h["rule"], []).append(h)
                total += 1
    return counts, hits_index, total, files_with_hits, exc_applied


def drift_hints(root):
    hints = []
    a = root / "overlay.js"
    b = root / "plugins/zcode-token-usage-statusbar/overlay.js"
    try:
        if a.is_file() and b.is_file() and a.read_bytes() != b.read_bytes():
            hints.append("根 overlay.js 与插件副本 plugins/zcode-token-usage-statusbar/overlay.js "
                         "字节不一致（漂移提示，不计违规；用 python3 sync_plugin.py 处理）")
    except OSError:
        pass
    return hints


def _dumps(obj):
    return json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True)


def atomic_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / ("%s.tmp-%d" % (path.name, os.getpid()))
    with open(str(tmp), "wb") as f:
        f.write(data)
    os.replace(str(tmp), str(path))


def validate_baseline(data, where):
    if not isinstance(data, dict):
        fail(2, "非法基线 %s：顶层必须是对象" % where)
    if data.get("schema") != SCHEMA_VERSION:
        fail(2, "非法基线 %s：schema=%r，本工具只认 schema=%d" % (where, data.get("schema"), SCHEMA_VERSION))
    files = data.get("files")
    if not isinstance(files, dict):
        fail(2, "非法基线 %s：files 必须是对象" % where)
    for p, rules in files.items():
        if not isinstance(rules, dict):
            fail(2, "非法基线 %s：files[%r] 必须是对象" % (where, p))
        for rule, m in rules.items():
            if not isinstance(m, dict):
                fail(2, "非法基线 %s：files[%r][%r] 必须是对象" % (where, p, rule))
            for fp, cnt in m.items():
                if not isinstance(cnt, int) or isinstance(cnt, bool) or cnt < 0:
                    fail(2, "非法基线 %s：files[%r][%r][%r] 计数必须是非负整数" % (where, p, rule, fp))
    excs = data.get("exceptions", [])
    if not isinstance(excs, list):
        fail(2, "非法基线 %s：exceptions 必须是数组" % where)
    for idx, e in enumerate(excs):
        if not isinstance(e, dict):
            fail(2, "非法基线 %s：exceptions[%d] 必须是对象" % (where, idx))
        for key in ("path", "rule", "fingerprint", "reason", "owner"):
            v = e.get(key)
            if not isinstance(v, str) or not v.strip():
                fail(2, "非法基线 %s：exceptions[%d] 缺少非空字段 %s（path/rule/fingerprint/reason/owner 五字段都必须非空）"
                     % (where, idx, key))
    return excs


def load_baseline(path, require=True):
    if not path.is_file():
        if require:
            fail(2, "无基线：未找到 %s；首次请用 --write-baseline --from-root <干净导出目录> "
                    "--base-sha <SHA> 生成，或用 --baseline 指定路径" % path)
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        fail(2, "基线读取/解析失败 %s: %s" % (path, exc))
    validate_baseline(data, str(path))
    return data


def check_rules_version(baseline, where):
    rv = baseline.get("rules_version")
    if rv != RULES_VERSION:
        fail(1, "基线 rules_version=%r 与检查器 RULES_VERSION=%d 不一致（%s）：按规则升级流程处理——"
                "在旧基线提交与候选树上双跑并报告差值，经独立 review 后用 --write-baseline "
                "--from-root 重新生成基线" % (rv, RULES_VERSION, where))


def exception_tuples(excs):
    return set((e.get("path"), e.get("rule"), e.get("fingerprint")) for e in excs)


def exception_set(baseline):
    return set((e["path"], e["rule"], e["fingerprint"]) for e in baseline.get("exceptions", []))


def compare_with_baseline(baseline, counts, hits_index, exc_set=None):
    base_files = baseline.get("files", {})
    exc_set = exc_set or set()
    new_viol = []
    converged = []
    renames = []
    orphans = []
    cand_paths = sorted(counts.keys())
    for path in cand_paths:
        base_f = base_files.get(path) or {}
        known = bool(base_f)
        for rule in sorted(counts[path]):
            base_rule = base_f.get(rule, {})
            for fp in sorted(counts[path][rule]):
                cnt = counts[path][rule][fp]
                b = base_rule.get(fp, 0)
                if cnt > b:
                    for h in hits_index[path][rule]:
                        if h["fingerprint"] == fp:
                            new_viol.append({"path": path, "line": h["line"], "rule": rule,
                                             "text": h["text"], "fingerprint": fp,
                                             "baseline": b, "candidate": cnt, "known_file": known})
                elif cnt < b:
                    converged.append({"path": path, "rule": rule, "fingerprint": fp,
                                      "baseline": b, "candidate": cnt})
        if base_f:
            for rule in sorted(base_f):
                cand_rule = counts[path].get(rule, {})
                for fp in sorted(base_f[rule]):
                    if (path, rule, fp) in exc_set:
                        continue
                    if fp not in cand_rule:
                        converged.append({"path": path, "rule": rule, "fingerprint": fp,
                                          "baseline": base_f[rule][fp], "candidate": 0})
    for path in sorted(base_files.keys()):
        if path in counts:
            continue
        base_fps = set()
        for rule, m in base_files[path].items():
            base_fps.update(fp for fp in m.keys() if (path, rule, fp) not in exc_set)
        if not base_fps:
            continue
        target = None
        for q in cand_paths:
            q_fps = set()
            for rule, m in counts[q].items():
                q_fps.update(m.keys())
            inter = sorted(base_fps & q_fps)
            if inter:
                target = (q, inter)
                break
        if target:
            renames.append({"baseline_path": path, "candidate_path": target[0],
                            "fingerprints": target[1]})
        else:
            orphans.append(path)
    return {"ok": not new_viol and not renames, "new_violations": new_viol,
            "converged": converged, "renames": renames, "orphans": orphans}


def build_report(root_str, scanned, hits_index, total_hits, files_with_hits, exc_applied,
                 drift, ts, verdict=None, strays=None):
    surfaces_out = {}
    by_surface = {}
    by_rule = dict((r, 0) for r in RULE_NAMES)
    for sname, _, _, _, _, _ in SURFACES:
        fdict = scanned.get(sname, {})
        files_out = {}
        s_hits = 0
        for relp in sorted(fdict):
            rules_out = {}
            for rule in sorted((hits_index.get(relp) or {}).keys()):
                lst = hits_index[relp][rule]
                by_rule[rule] = by_rule.get(rule, 0) + len(lst)
                s_hits += len(lst)
                rules_out[rule] = {"count": len(lst), "hits": [
                    {"line": h["line"], "text": h["text"], "fingerprint": h["fingerprint"]}
                    for h in lst]}
            files_out[relp] = rules_out
        surfaces_out[sname] = {"files": files_out}
        by_surface[sname] = {"files": len(fdict),
                             "files_with_hits": sum(1 for v in files_out.values() if v),
                             "hits": s_hits}
    report = {
        "tool": TOOL_NAME,
        "rules_version": RULES_VERSION,
        "root": root_str,
        "generated_at": ts,
        "surfaces": surfaces_out,
        "summary": {
            "files_scanned": sum(len(scanned.get(s, {})) for s, _, _, _, _, _ in SURFACES),
            "files_with_hits": len(files_with_hits),
            "hits_total": total_hits,
            "exceptions_applied": exc_applied,
            "by_surface": by_surface,
            "by_rule": by_rule,
        },
        "drift_hints": list(drift),
        "unscanned_files_in_exclusive_dirs": list(strays or []),
    }
    if verdict is not None:
        report["verdict"] = {
            "ok": verdict["ok"],
            "new_violation_count": len(verdict["new_violations"]),
            "converged_count": len(verdict["converged"]),
            "rename_count": len(verdict["renames"]),
            "orphan_paths": list(verdict["orphans"]),
        }
    return report


def _print_human(baseline_path, baseline, root, scanned, total_hits, exc_applied,
                 verdict, drift, note):
    out = []
    out.append("== UI 一致性静态棘轮（rules_version=%d）==" % RULES_VERSION)
    out.append("根: %s" % root)
    out.append("基线: %s（base_sha=%s）" % (baseline_path, baseline.get("base_sha", "")))
    parts = ["%s=%d" % (sname, len(scanned.get(sname, {}))) for sname, _, _, _, _, _ in SURFACES]
    out.append("扫描面: %s；命中 %d 条%s" % (" ".join(parts), total_hits,
                                           ("；另豁免 exceptions %d 条" % exc_applied) if exc_applied else ""))
    shown = verdict["new_violations"][:200]
    for v in shown:
        out.append('[新违规] %s:%d %s "%s"（指纹 %s，基线 %s → 候选 %d）' % (
            v["path"], v["line"], v["rule"], v["text"], v["fingerprint"],
            "无条目" if not v["known_file"] else v["baseline"], v["candidate"]))
    if len(verdict["new_violations"]) > len(shown):
        out.append("… 其余 %d 条新违规省略" % (len(verdict["new_violations"]) - len(shown)))
    for c in verdict["converged"][:50]:
        out.append("[已收敛] %s %s（指纹 %s，基线 %d → 候选 %d）→ 可用 --update-baseline 收紧基线" % (
            c["path"], c["rule"], c["fingerprint"], c["baseline"], c["candidate"]))
    for r in verdict["renames"]:
        out.append('[疑似重命名] 基线 "%s" 的 %d 个指纹出现在候选 "%s"：请人工把基线 files 键 '
                   '"%s" 迁移为 "%s"（迁移不带来新额度）后复检' % (
                       r["baseline_path"], len(r["fingerprints"]), r["candidate_path"],
                       r["baseline_path"], r["candidate_path"]))
    for p in verdict["orphans"]:
        out.append("[孤儿路径] %s：基线有记录、当前树无任何命中（确认删除/改名后迁移基线，"
                   "或 --update-baseline 收敛）" % p)
    for h in drift:
        out.append("[漂移提示] %s" % h)
    for sp in verdict.get("strays", []):
        out.append('[未扫文件] %s：排他目录里出现未被扫描的文件，违规挪进来等于逃逸；请删除或改回被扫的分片名' % sp)
    if note:
        out.append(note)
    if verdict["ok"]:
        out.append("结论: 通过（新违规 0；已收敛 %d；孤儿路径 %d）"
                   % (len(verdict["converged"]), len(verdict["orphans"])))
    else:
        out.append("结论: 失败：新违规 %d 处、疑似重命名 %d 处、未扫文件 %d 处（已收敛 %d；孤儿路径 %d）" % (
            len(verdict["new_violations"]), len(verdict["renames"]), len(verdict.get("strays", [])),
            len(verdict["converged"]), len(verdict["orphans"])))
    sys.stdout.write("\n".join(out) + "\n")


def run_check(args, root, baseline_path, ts):
    baseline = load_baseline(baseline_path, require=True)
    check_rules_version(baseline, str(baseline_path))
    scanned, _files_scanned = scan_root(root)
    counts, hits_index, total_hits, files_with_hits, exc_applied = analyze(
        scanned, exception_set(baseline))
    verdict = compare_with_baseline(baseline, counts, hits_index, exception_set(baseline))
    verdict["strays"] = stray_files(root)
    verdict["ok"] = verdict["ok"] and not verdict["strays"]
    drift = drift_hints(root)
    report = build_report(str(root), scanned, hits_index, total_hits, files_with_hits,
                          exc_applied, drift, ts, verdict, verdict["strays"])
    note = None
    if args.report:
        atomic_write(args.report, (_dumps(report) + "\n").encode("utf-8"))
        note = "报告已写入 %s" % args.report
    if args.json:
        sys.stdout.write(_dumps(report) + "\n")
    else:
        _print_human(baseline_path, baseline, root, scanned, total_hits, exc_applied,
                     verdict, drift, note)
    return 0 if verdict["ok"] else 1


def run_report(args, root, ts):
    scanned, _files_scanned = scan_root(root)
    counts, hits_index, total_hits, files_with_hits, exc_applied = analyze(scanned, set())
    drift = drift_hints(root)
    report = build_report(str(root), scanned, hits_index, total_hits, files_with_hits,
                          exc_applied, drift, ts, None, stray_files(root))
    if args.report:
        atomic_write(args.report, (_dumps(report) + "\n").encode("utf-8"))
        sys.stderr.write("报告已写入 %s\n" % args.report)
    if args.json:
        sys.stdout.write(_dumps(report) + "\n")
    return 0


def run_write_baseline(args, root, baseline_path, ts):
    if not args.from_root or not args.base_sha:
        fail(2, "--write-baseline 需要 --from-root <目录> 与 --base-sha <sha>")
    from_root = Path(args.from_root)
    if not from_root.is_dir():
        fail(2, "--from-root 目录不存在: %s" % from_root)
    from_root = from_root.resolve()
    if args.json:
        fail(2, "--json 不能与 --write-baseline/--update-baseline 同用")
    if args.report:
        fail(2, "--report 不能与 --write-baseline/--update-baseline 同用")
    strays = stray_files(from_root)
    if strays:
        sys.stderr.write("拒绝 --write-baseline：来源目录的排他目录里有 %d 个未被扫描的文件：\n%s\n"
                         % (len(strays), "\n".join("  " + x for x in strays[:50])))
        raise SystemExit(1)
    scanned, _files_scanned = scan_root(from_root)
    excs = []
    if baseline_path.is_file():
        try:
            old = json.loads(baseline_path.read_text(encoding="utf-8"))
            excs = validate_baseline(old, str(baseline_path))
            sys.stderr.write("提示：目标基线已存在，计数全部重算，exceptions 清单（%d 项）原样继承\n"
                             % len(excs))
        except SystemExit:
            raise
        except (OSError, ValueError) as exc:
            sys.stderr.write("提示：既有基线不可解析（%s），exceptions 清单不继承\n" % exc)
            excs = []
    # 被例外豁免的命中不写进 files：否则 --check 时候选侧已剔除、基线侧还在，会被误判成孤儿或疑似重命名
    counts, _hits_index, total_hits, _fwh, _exc = analyze(scanned, exception_tuples(excs))
    baseline = {
        "schema": SCHEMA_VERSION,
        "rules_version": RULES_VERSION,
        "base_sha": args.base_sha,
        "generated_at": ts,
        "tool": TOOL_NAME,
        "files": counts,
        "exceptions": excs,
    }
    sys.stdout.write("将写入基线 %s：来源 %s（base_sha=%s），文件 %d 个、命中 %d 条\n"
                     % (baseline_path, from_root, args.base_sha, len(counts), total_hits))
    atomic_write(baseline_path, (_dumps(baseline) + "\n").encode("utf-8"))
    sys.stdout.write("基线已写入。\n")
    return 0


def run_update_baseline(args, root, baseline_path, ts):
    if args.json:
        fail(2, "--json 不能与 --write-baseline/--update-baseline 同用")
    if args.report:
        fail(2, "--report 不能与 --write-baseline/--update-baseline 同用")
    baseline = load_baseline(baseline_path, require=True)
    check_rules_version(baseline, str(baseline_path))
    strays = stray_files(root)
    if strays:
        sys.stderr.write("拒绝 --update-baseline：排他目录里有 %d 个未被扫描的文件（违规挪进去等于逃逸）：\n%s\n"
                         % (len(strays), "\n".join("  " + x for x in strays[:50])))
        raise SystemExit(1)
    scanned, _files_scanned = scan_root(root)
    counts, _hits_index, total_hits, _fwh, _exc = analyze(scanned, exception_set(baseline))
    base_files = baseline.get("files", {})
    growth = []
    for path in sorted(counts.keys()):
        base_f = base_files.get(path) or {}
        for rule in sorted(counts[path]):
            base_rule = base_f.get(rule, {})
            for fp in sorted(counts[path][rule]):
                cnt = counts[path][rule][fp]
                b = base_rule.get(fp, 0)
                if cnt > b:
                    growth.append("%s %s %s（基线 %d → 候选 %d）" % (path, rule, fp[:12], b, cnt))
    if growth:
        sys.stderr.write("拒绝 --update-baseline：只允许收敛，发现 %d 处增长：\n%s\n"
                         % (len(growth), "\n".join("  " + g for g in growth[:50])))
        raise SystemExit(1)
    dropped = sorted(p for p in base_files.keys() if p not in counts)
    baseline = {
        "schema": SCHEMA_VERSION,
        "rules_version": RULES_VERSION,
        "base_sha": baseline.get("base_sha", ""),
        "generated_at": ts,
        "tool": TOOL_NAME,
        "files": counts,
        "exceptions": baseline.get("exceptions", []),
    }
    sys.stdout.write("将写入基线 %s：以当前树收敛更新，文件 %d 个、命中 %d 条%s\n"
                     % (baseline_path, len(counts), total_hits,
                        ("；移除无命中的基线路径 %d 个" % len(dropped)) if dropped else ""))
    atomic_write(baseline_path, (_dumps(baseline) + "\n").encode("utf-8"))
    sys.stdout.write("基线已写入。\n")
    return 0


def parse_args(argv):
    ap = argparse.ArgumentParser(
        prog="check_ui_consistency.py",
        description="UI 一致性静态棘轮检查器（specs/ui-design-system.md §7；默认等价 --check）")
    ap.add_argument("--root", metavar="DIR", help="被扫描的树（默认：本脚本所在仓库根）")
    ap.add_argument("--check", action="store_true", help="按基线判定（默认行为）")
    ap.add_argument("--json", action="store_true",
                    help="机器可读报告打到 stdout；不带 --check 时为纯报告模式，不要求基线")
    ap.add_argument("--no-time", action="store_true",
                    help="generated_at 固定为空串，保证同一输入输出逐字节相同")
    ap.add_argument("--report", metavar="PATH", help="把与 --json 相同结构的报告写入 PATH")
    ap.add_argument("--write-baseline", action="store_true",
                    help="把 --from-root 目录的扫描结果写成基线（唯一允许增长的入口）")
    ap.add_argument("--from-root", metavar="DIR", help="--write-baseline 的扫描来源目录")
    ap.add_argument("--base-sha", metavar="SHA", help="--write-baseline 记录的基线 SHA")
    ap.add_argument("--update-baseline", action="store_true",
                    help="以当前树收敛更新基线")
    ap.add_argument("--baseline", metavar="PATH",
                    help="基线文件路径（默认 scripts/ui_consistency_baseline.json）")
    return ap.parse_args(argv)


def main(argv=None):
    _pin_utf8()
    args = parse_args(argv)
    if args.write_baseline and args.update_baseline:
        fail(2, "--write-baseline 与 --update-baseline 不能同用")
    if not args.write_baseline and (args.from_root or args.base_sha):
        fail(2, "--from-root / --base-sha 只能随 --write-baseline 使用")
    if args.update_baseline and args.from_root:
        fail(2, "--update-baseline 不接受 --from-root")
    root = Path(args.root).resolve() if args.root else REPO_ROOT
    if not root.is_dir():
        fail(2, "--root 目录不存在: %s" % root)
    baseline_path = Path(args.baseline).resolve() if args.baseline \
        else REPO_ROOT / "scripts" / BASELINE_NAME
    ts = "" if args.no_time else datetime.datetime.now().isoformat(timespec="seconds")
    if args.write_baseline:
        return run_write_baseline(args, root, baseline_path, ts)
    if args.update_baseline:
        return run_update_baseline(args, root, baseline_path, ts)
    if (args.json or args.report) and not args.check:
        return run_report(args, root, ts)
    return run_check(args, root, baseline_path, ts)


if __name__ == "__main__":
    sys.exit(main())
