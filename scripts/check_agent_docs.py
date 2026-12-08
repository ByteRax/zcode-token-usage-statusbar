#!/usr/bin/env python3
"""代理面向文本的静态契约（AGENTS.md、.zcode/rules/、.zcode/skills/）。

这些文档会被加载进编码代理的上下文，对它们的要求与对代码相同：
    1. 体量有预算——常驻上下文按字节计费；
    2. 不写易变事实（版本号、issue/PR 号、提交哈希、日期、结构计数），这些由代码与 git 历史表达；
    3. 提到的路径、链接、锚头必须解析得到；
    4. 每份规则文件都能从 AGENTS.md 到达，同一句话不在两处重复；
    5. 技能 frontmatter 完整，描述有长度上限（描述进每次会话的技能清单）；
    6. 提到一键检查命令的行必须点名模式（`--dev` / `--gate` / `--full --fresh` …）：无参等于完整检查，裸命令不再作普通默认。

用法：
    python3 -B scripts/check_agent_docs.py              # 违规逐条打印；退出码 1 表示有新增违规
    python3 -B scripts/check_agent_docs.py --only size,volatile --report out.json
    python3 -B scripts/check_agent_docs.py --update-baseline   # 只收敛：把已回落的条数与上限写回基线
    python3 -B scripts/check_agent_docs.py --write-baseline    # 按现状重写基线（唯一允许增长或新增豁免的入口）

反引号里长得像仓库路径的记号（多段、首段在仓库根存在）必须存在。不属于仓库文件的路径写成检查认得出的样子，别指望它恰好不存在而漏检：
仓库里不存在的示例路径用尖括号占位（src/<模块>/）；外部仓库的路径带尖括号前缀（<镜像>/apps/…）；运行期文件（被 .gitignore 忽略的
状态文件、.git/ 下的内部目录）可以尚不存在；技能目录内的脚本经 ${ZCODE_SKILL_DIR}/… 引用；范围简写不是路径，写成通配。

棘轮：scripts/agent_docs_baseline.json = {"violations": {检查: {文件: 条数}}, "max_bytes": {文件: 字节上限}}。
违规逐 (检查, 文件) 对账、只降不升、不跨文件抵消，不在基线里的 (检查, 文件) 必须为零；体量逐文件钉住现长，
指令文本变长和新增违规同样是「新增」。STRICT_CHECKS（改起来便宜的违规）不得登记豁免。
只读、无第三方依赖，Python 3.8+。tests/test_agent_docs.py 用同一套函数做回归。
"""
import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
import unicodedata
import urllib.parse

# 目标预算：新文件的硬上限。既有文件另受基线 max_bytes 的逐文件上限约束（只降不升）；还在目标之上的文件
# 每次运行都以【超预算】行提示，直到它瘦下来——上限只钉住「不再变长」，不等于达标。
ROOT_BUDGET = 12000        # AGENTS.md：每个会话常驻
RULE_BUDGET = 20000        # .zcode/rules/*.md：按路径表按需读取
SKILL_BUDGET = 24000       # SKILL.md：调用时整体加载
SKILL_DESC_BUDGET = 250    # 技能 description：宿主在每次会话的技能清单里超过 250 字符即截断（后段触发条件等于没写）
DUP_ACROSS = 120           # 不同指令文件间最长公共片段（归一化字符数）上限
SHINGLE = 24               # 公共片段粗筛窗长
STRIDE = 8                 # 粗筛时较大一侧的抽样步长
MIN_SENT = 40              # 参与整句查重的最短归一化长度

BASELINE_RELPATH = os.path.join("scripts", "agent_docs_baseline.json")
BASELINE_NOTE = "check_agent_docs.py 的只降不升基线：逐 (检查, 文件) 记存量违规条数，逐文件记字节上限；日常用 --update-baseline 收紧，确需变长或新增豁免时用 --write-baseline 并在评审里说明"

WALK_SKIP_DIRS = {".git", ".worktrees", "node_modules", "__pycache__", "dist", ".venv", "venv", ".pytest_cache", "build"}

VTAG = re.compile(r"(?<![A-Za-z0-9_$.:/])v\d{3}(?![0-9])")
# issue／PR 号不跨行匹配（「### … PR」后跟有序列表不算）；提交哈希不匹配 shell case 模式里的十六进制字符集（*[!0-9a-f]*）
ISSUE = re.compile(r"(?<![A-Za-z0-9_/#&])(?:issue|issues|PR|pull)[ \t]*#?[ \t]*\d{1,5}(?![0-9])", re.I)
HASH = re.compile(r"(?<![0-9A-Za-z#!\[])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}(?![0-9A-Za-z\]])")
DATE = re.compile(r"(?<![0-9])20\d\d-\d\d-\d\d(?![0-9])")
COUNT = re.compile(r"(?<![A-Za-z0-9])\d+\s*(?:个(?:模块|分片|用例|热模块|子模块)|例(?![子句证明题型]))")
URL = re.compile(r"https?://\S+")
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
TOKEN = re.compile(r"`([^`\n]+)`")
FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.S)
HOME_LAYOUT = (".zcode/cli", ".zcode/v2", ".zcode/plans", ".zcode/worktrees", ".zcode/memories")

VOLATILE_CHECKS = (("vtag", VTAG), ("issue_or_pr", ISSUE), ("commit_hash", HASH), ("date", DATE), ("struct_count", COUNT))


def read(root, rel):
    with open(os.path.join(root, rel), "rb") as fh:
        return fh.read()


def text_of(root, rel):
    return read(root, rel).decode("utf-8", "replace")


def line_of(text, pos):
    return text.count("\n", 0, pos) + 1


def tracked_files(root):
    """仓库文件清单（已跟踪＋未忽略的未跟踪）。不在 git 工作区里（源码包、git archive 导出）或 root 只是落在别的仓库
    内部时退回目录遍历：跳过版本库元数据与嵌套工作树，否则清单为空、每项检查都在零个文件上空转成假绿。"""
    try:
        top = subprocess.check_output(["git", "-C", root, "rev-parse", "--show-toplevel"],
                                       stderr=subprocess.DEVNULL).decode("utf-8").strip()
        if os.path.realpath(top) != os.path.realpath(root):
            raise subprocess.CalledProcessError(1, "git rev-parse")
        out = subprocess.check_output(["git", "-C", root, "ls-files", "-co", "--exclude-standard"],
                                       stderr=subprocess.DEVNULL).decode("utf-8")
        return [line for line in out.split("\n") if line]
    except (OSError, subprocess.CalledProcessError):
        pass
    found = []
    for base, dirs, names in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in WALK_SKIP_DIRS)
        for name in sorted(names):
            found.append(os.path.relpath(os.path.join(base, name), root).replace(os.sep, "/"))
    return found


def is_ignored(root, path):
    """路径是否被 .gitignore 忽略——那是运行期状态文件的写法；不在 git 工作区里一律视为未忽略。"""
    try:
        subprocess.check_output(["git", "-C", root, "check-ignore", "-q", "--", path], stderr=subprocess.DEVNULL)
    except (OSError, subprocess.CalledProcessError):
        return False
    return True


def instruction_files(root):
    """[(相对路径, kind)]，kind ∈ root|rule|skill|reference；顺序稳定。

    reference 是 `docs/rules/*.md`：规则精简后留下的判断类残句，不再挂在根文件的路由表上（不被根文件指向），
    所以不做可达性检查，其余检查（体量、易变事实、链接、路径、查重）照做。"""
    out = [("AGENTS.md", "root")] if os.path.exists(os.path.join(root, "AGENTS.md")) else []
    for rel in sorted(tracked_files(root)):
        # git ls-files 连「已跟踪但工作树里已删除」的路径也列出：删除尚待提交的文件不算指令文本
        if not os.path.isfile(os.path.join(root, rel)):
            continue
        if rel.startswith(".zcode/rules/") and rel.endswith(".md"):
            out.append((rel, "rule"))
        elif rel.startswith(".zcode/skills/") and rel.endswith(".md"):
            out.append((rel, "skill"))
        elif rel.startswith("docs/rules/") and rel.endswith(".md"):
            out.append((rel, "reference"))
    return out


def violation(check, rel, line, message):
    return {"check": check, "file": rel, "line": line, "message": message}


def hard_budget(kind):
    return {"root": ROOT_BUDGET, "rule": RULE_BUDGET, "skill": SKILL_BUDGET, "reference": RULE_BUDGET}[kind]


# ---------------------------------------------------------------- 1. 体量预算
def skill_description(rel, text):
    m = FRONTMATTER.match(text)
    if not m:
        return None
    dm = re.search(r"^description:[ \t]*(.*?)(?=^\w[\w-]*:|\Z)", m.group(1), re.S | re.M)
    if not dm:
        return ""
    return " ".join(dm.group(1).split()).strip("\"'").lstrip(">|").strip()


def check_size_budgets(root, ceilings=None):
    """超过上限即违规：上限是基线 max_bytes 里该文件的现长（只许降），没有登记的文件按目标预算。"""
    ceilings = ceilings or {}
    out = []
    for rel, kind in instruction_files(root):
        size = len(read(root, rel))
        ceiling = ceilings.get(rel, hard_budget(kind))
        if size > ceiling:
            out.append(violation("size_budget", rel, None, "%d bytes 超出上限 %d" % (size, ceiling)))
        if os.path.basename(rel) == "SKILL.md":
            desc = skill_description(rel, text_of(root, rel))
            if desc is not None and len(desc) > SKILL_DESC_BUDGET:
                out.append(violation("skill_description_budget", rel, 1,
                                     "description %d 字符，超出预算 %d" % (len(desc), SKILL_DESC_BUDGET)))
    return out


# ---------------------------------------------------------------- 2. 易变事实
def check_volatile_facts(root):
    out = []
    for rel, _ in instruction_files(root):
        text = text_of(root, rel)
        scanned = URL.sub(lambda m: " " * len(m.group(0)), text)
        for name, rx in VOLATILE_CHECKS:
            for m in rx.finditer(scanned):
                out.append(violation("volatile_fact", rel, line_of(text, m.start()),
                                     "%s：%s（易变事实不进指令层）" % (name, m.group(0))))
    return out


# ---------------------------------------------------------------- 3. 链接 / 锚头
def slug(title):
    t = title.strip().lower().replace("`", "")
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t)
    t = "".join(ch for ch in t if ch.isalnum() or ch in "-_ " or unicodedata.category(ch).startswith("L"))
    return t.replace(" ", "-")


def heading_slugs(text):
    out, seen, in_fence = set(), {}, False
    for line in text.split("\n"):
        if line.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not line.startswith("#"):
            continue
        s = slug(re.sub(r"^#+\s*", "", line))
        n = seen.get(s, 0)
        out.add(s if n == 0 else "%s-%d" % (s, n))
        seen[s] = n + 1
    return out


def check_links(root):
    out = []
    for rel, _ in instruction_files(root):
        text = text_of(root, rel)
        for m in LINK.finditer(text):
            target = m.group(1)
            if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("//"):
                continue
            path, _, frag = target.partition("#")
            resolved = os.path.normpath(os.path.join(os.path.dirname(rel), path)) if path else rel
            if not os.path.exists(os.path.join(root, resolved)):
                out.append(violation("link_target_missing", rel, line_of(text, m.start()), "链接目标不存在：%s" % target))
                continue
            if frag and resolved.endswith(".md"):
                want = urllib.parse.unquote(frag).lower()
                if want not in heading_slugs(text_of(root, resolved)):
                    out.append(violation("link_anchor_missing", rel, line_of(text, m.start()), "锚头不存在：%s" % target))
    return out


# ---------------------------------------------------------------- 4. 路径记号
def check_path_tokens(root):
    files = tracked_files(root)
    out = []
    for rel, _ in instruction_files(root):
        text = text_of(root, rel)
        for m in TOKEN.finditer(text):
            tok = m.group(1).strip()
            if not tok or tok[0] in "-~/$" or re.match(r"^[a-z][a-z0-9+.-]*:", tok, re.I):
                continue
            if re.search(r"[\s<>{}|;=$@\\^%!\"']", tok):
                continue
            path = re.split(r"[#:]", tok, maxsplit=1)[0].rstrip(".,)").strip("`")
            if not path or ("/" not in path and "*" not in path):
                continue  # 单段记号：标识符、运行期文件名或产物名，不按仓库路径核对
            doc_relative = path.startswith("./") or path.startswith("../")
            if not doc_relative and not os.path.lexists(os.path.join(root, path.split("/")[0])):
                continue  # 域名、家目录布局、外部仓库路径
            if path.startswith(HOME_LAYOUT) and not os.path.exists(os.path.join(root, path.rstrip("/"))):
                continue  # `~/.zcode/<段>/…` 写法省略了家目录前缀：是用户机器上的布局，不在仓库里
            def norm(p):
                p = p.rstrip("/")
                out = os.path.normpath(os.path.join(os.path.dirname(rel), p)) if doc_relative else os.path.normpath(p)
                # Windows 的 normpath 产出反斜杠，而消费方都是 posix 形态：fnmatch 对比的 tracked_files 清单、
                # is_ignored 的 git check-ignore 参数与既有调用方约定全是 `/`。不归一回 `/` 的话 Windows runner
                # 上存在的仓库路径会被误报 path_glob_empty / path_token_missing。
                return out.replace(os.sep, "/")
            if "*" in path or "?" in path:
                pat = norm(path)
                if not (fnmatch.filter(files, pat) or fnmatch.filter(files, pat + "/*")):
                    out.append(violation("path_glob_empty", rel, line_of(text, m.start()), "通配路径匹配不到文件：%s" % tok))
                continue
            missing = not os.path.exists(os.path.join(root, norm(path)))
            if missing and path.split("/")[0] == ".git":
                continue  # git 运行期目录（worktree 里是文件、主仓库里不被跟踪），不是仓库里的文件
            if missing and is_ignored(root, norm(path)):
                continue  # 被 .gitignore 忽略＝运行期状态文件，可以尚不存在
            if missing:
                out.append(violation("path_token_missing", rel, line_of(text, m.start()), "路径不存在：%s" % tok))
    return out


# ---------------------------------------------------------------- 5. 可达性
def mentions(text, rel):
    return re.search(r"(?<![A-Za-z0-9_-])" + re.escape(os.path.basename(rel)), text) is not None


def check_reachability(root):
    files = instruction_files(root)
    texts = {rel: text_of(root, rel) for rel, _ in files}
    seen, queue = set(), ["AGENTS.md"] if "AGENTS.md" in texts else []
    while queue:
        cur = queue.pop()
        if cur in seen:
            continue
        seen.add(cur)
        queue.extend(rel for rel, _ in files if rel not in seen and rel != cur and mentions(texts[cur], rel))
    out = [violation("rule_unreachable", rel, 1, "从 AGENTS.md 出发不可达：没有任何指令文件提到它")
           for rel, kind in files if kind == "rule" and rel not in seen]
    skills = {}
    for rel, kind in files:
        if kind == "skill":
            skills.setdefault(rel.split("/")[2], []).append(rel)
    for members in skills.values():
        for rel in members:
            if not rel.endswith("/SKILL.md") and not any(mentions(texts[o], rel) for o in members if o != rel):
                out.append(violation("skill_file_unreferenced", rel, 1, "技能目录内没有任何文件提到它"))
    return out


# ---------------------------------------------------------------- 6. 查重
def normalize(text):
    text = text.replace("`", "")
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    return "".join(ch for ch in text if ch.isalnum())


def _grams(text, size, stride):
    return [text[i:i + size] for i in range(0, len(text) - size + 1, stride)]


def longest_common(a, b, floor):
    """a 与 b 存在长度不小于 floor 的公共子串时返回 (长度, 样例)，否则 None。

    先用 a 的全部 SHINGLE 元组做粗筛（b 侧按 STRIDE 抽样：长度 ≥ SHINGLE+STRIDE 的公共片段必含一个
    抽样窗），命中的那一对再从 floor 长度的窗口向两侧延伸——避免对大文件做 O(n·m) 的逐对比对。
    """
    if len(a) < floor or len(b) < floor:
        return None
    small, big = (a, b) if len(a) <= len(b) else (b, a)
    index = {}
    for i, g in enumerate(_grams(small, SHINGLE, 1)):
        index.setdefault(g, i)
    if not any(g in index for g in _grams(big, SHINGLE, STRIDE)):
        return None
    at = {}
    for i, g in enumerate(_grams(small, floor, 1)):
        at.setdefault(g, i)
    for i, g in enumerate(_grams(big, floor, 1)):
        j = at.get(g)
        if j is None:
            continue
        left = 0
        while j - left - 1 >= 0 and i - left - 1 >= 0 and small[j - left - 1] == big[i - left - 1]:
            left += 1
        right = 0
        while j + floor + right < len(small) and i + floor + right < len(big) and small[j + floor + right] == big[i + floor + right]:
            right += 1
        return floor + left + right, big[i - left:i + floor + right]
    return None


def check_duplicates(root):
    files = instruction_files(root)
    texts = {rel: text_of(root, rel) for rel, _ in files}
    out, owner = [], {}
    for rel, text in texts.items():
        for raw in re.split(r"[\n。；;]", text):
            key = normalize(raw)[:200]
            if len(key) < MIN_SENT:
                continue
            prev = owner.get(key)
            if prev is not None and prev != rel:
                out.append(violation("duplicate_sentence", rel, None, "与 %s 整句重复：%s…" % (prev, raw.strip()[:36])))
            owner.setdefault(key, rel)
    norm = {rel: normalize(t) for rel, t in texts.items()}
    rels = sorted(norm)
    for i, a in enumerate(rels):
        for b in rels[i + 1:]:
            hit = longest_common(norm[a], norm[b], DUP_ACROSS)
            if hit:
                out.append(violation("duplicate_block", a, None, "与 %s 有 %d 字公共片段：%s…" % (b, hit[0], hit[1][:28])))
    return out


# ---------------------------------------------------------------- 7. 技能 frontmatter
def check_skill_frontmatter(root):
    out = []
    for rel, _ in instruction_files(root):
        if not rel.endswith("/SKILL.md"):
            continue
        m = FRONTMATTER.match(text_of(root, rel))
        if not m:
            out.append(violation("skill_frontmatter", rel, 1, "缺 YAML frontmatter（--- … ---）"))
            continue
        name = re.search(r"^name:[ \t]*(\S+)[ \t]*$", m.group(1), re.M)
        if not name or name.group(1) != rel.split("/")[2]:
            out.append(violation("skill_frontmatter", rel, 1, "name 必须等于目录名 %s" % rel.split("/")[2]))
        desc = skill_description(rel, text_of(root, rel))
        if not desc:
            out.append(violation("skill_frontmatter", rel, 1, "缺非空 description"))
    return out


# ---------------------------------------------------------------- 8. 测试入口
# 提到一键检查命令（scripts/check_all.py）的行必须点名模式：无参调用等于完整检查，把它写成要跑的命令就是
# 「改一点就全量」的旧默认。说明性引用不拦——同一行点名了任何一个模式即可。
ENTRY_COMMAND = re.compile(r"check_all\.py")
ENTRY_MODES = ("--dev", "--gate", "--full", "--quick", "--changed", "--plan", "--phase", "--list", "--guard")


def agent_definition_files(root):
    """`.zcode/agents/*.md`（子代理定义）的相对路径，顺序稳定；只有测试入口检查扫它们。"""
    return [rel for rel in sorted(tracked_files(root))
            if rel.startswith(".zcode/agents/") and rel.endswith(".md") and os.path.isfile(os.path.join(root, rel))]


def check_test_entry(root):
    out = []
    for rel in [rel for rel, _ in instruction_files(root)] + agent_definition_files(root):
        for n, line in enumerate(text_of(root, rel).split("\n"), 1):
            if ENTRY_COMMAND.search(line) and not any(mode in line for mode in ENTRY_MODES):
                out.append(violation("bare_test_entry", rel, n,
                                     "提到一键检查却没有点名模式：迭代写 `check_all.py --dev`、收口 `--gate`、"
                                     "发版与夜间 `--full --fresh`"))
    return out


GROUPS = {
    "size": check_size_budgets,
    "volatile": check_volatile_facts,
    "links": check_links,
    "paths": check_path_tokens,
    "reach": check_reachability,
    "dup": check_duplicates,
    "frontmatter": check_skill_frontmatter,
    "entry": check_test_entry,
}
# 每个检查组会报出的违规名；--only 只扫选中的组，没扫到的组在基线里的条目原样保留、不参与对账
GROUP_CHECKS = {
    "size": ("size_budget", "skill_description_budget"),
    "volatile": ("volatile_fact",),
    "links": ("link_target_missing", "link_anchor_missing"),
    "paths": ("path_token_missing", "path_glob_empty"),
    "reach": ("rule_unreachable", "skill_file_unreferenced"),
    "dup": ("duplicate_sentence", "duplicate_block"),
    "frontmatter": ("skill_frontmatter",),
    "entry": ("bare_test_entry",),
}
ALL_CHECKS = tuple(c for names in GROUP_CHECKS.values() for c in names)
# 基线不得豁免的检查：这些违规改起来便宜（修一个路径、一句描述、一处引用），没有「存量太大」的理由
# （size_budget 只约束 --update-baseline；--write-baseline 可以显式放宽某个文件的上限并留痕）
STRICT_CHECKS = ("size_budget", "link_target_missing", "link_anchor_missing", "path_token_missing", "path_glob_empty",
                 "rule_unreachable", "skill_file_unreferenced", "skill_frontmatter", "skill_description_budget",
                 "bare_test_entry")


# ---------------------------------------------------------------- 棘轮：基线只降不升
def load_baseline(path):
    """{"violations": {检查: {文件: 条数}}, "max_bytes": {文件: 字节上限}}；基线文件不存在即空基线（全部必须为零）。"""
    if not os.path.exists(path):
        return {"violations": {}, "max_bytes": {}}
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("基线必须是 JSON 对象")
    viol, sizes = data.get("violations", {}), data.get("max_bytes", {})
    if not isinstance(viol, dict) or not isinstance(sizes, dict):
        raise ValueError("基线的 violations 与 max_bytes 必须是对象")
    positive = lambda n: isinstance(n, int) and not isinstance(n, bool) and n > 0   # noqa: E731
    for check, per_file in viol.items():
        if check not in ALL_CHECKS:
            raise ValueError("基线登记了未知检查：%s" % check)
        if check in STRICT_CHECKS:
            raise ValueError("基线不得豁免检查 %s：改起来便宜的违规必须清零" % check)
        if not isinstance(per_file, dict) or not all(positive(n) for n in per_file.values()):
            raise ValueError("基线 %s 的条数必须是正整数" % check)
    if not all(positive(n) for n in sizes.values()):
        raise ValueError("基线 max_bytes 必须是正整数")
    return {"violations": viol, "max_bytes": sizes}


def file_sizes(root):
    """{文件: 现字节数}——全部指令文件。"""
    return {rel: len(read(root, rel)) for rel, _ in instruction_files(root)}


def count_by_check_file(found):
    now = {}
    for v in found:
        per_file = now.setdefault(v["check"], {})
        per_file[v["file"]] = per_file.get(v["file"], 0) + 1
    return now


def scanned_checks(groups):
    """--only 选中的检查组对应的违规名。"""
    return tuple(c for group in groups for c in GROUP_CHECKS[group])


def ratchet(found, baseline, scanned=ALL_CHECKS):
    """逐 (检查, 文件) 对基线：现条数高于基线即「新增」，低于即「已收敛」。返回 (新增, 已收敛)，各按检查、文件排序。"""
    now = count_by_check_file(found)
    regressions, converged = [], []
    for check in ALL_CHECKS:
        if check not in scanned:
            continue
        allowed = baseline["violations"].get(check, {})
        for rel, n in sorted(now.get(check, {}).items()):
            was = allowed.get(rel, 0)
            if n > was:
                regressions.append({"check": check, "file": rel, "baseline": was, "now": n})
            elif n < was:
                converged.append({"check": check, "file": rel, "baseline": was, "now": n})
        for rel, was in sorted(allowed.items()):
            if rel not in now.get(check, {}):
                converged.append({"check": check, "file": rel, "baseline": was, "now": 0})
    return regressions, converged


def write_baseline(path, baseline, found, root, scanned, unconditional, regressions):
    """--update-baseline（只收敛）与 --write-baseline（按现状重写）共用；返回退出码。"""
    sizes, kinds = file_sizes(root), dict(instruction_files(root))
    growth = [g for g in regressions if g["check"] != "size_budget"]   # 体量增长统一按「上限 → 现长」报
    for rel, size in sorted(sizes.items()):      # 没登记过的文件以目标预算为旧上限
        was = baseline["max_bytes"].get(rel, hard_budget(kinds[rel]))
        if size > was:
            growth.append({"check": "size_budget", "file": rel, "baseline": was, "now": size})
    if growth and not unconditional:
        sys.stderr.write("拒绝 --update-baseline：只允许收敛，发现 %d 处增长：\n%s" % (
            len(growth), "".join("  %s\t%s\t基线 %d → 现 %d\n" % (g["check"], g["file"], g["baseline"], g["now"]) for g in growth)))
        return 2
    strict = sorted({g["check"] for g in regressions if g["check"] in STRICT_CHECKS and g["check"] != "size_budget"})
    if strict:                                    # 文件体量靠放宽上限留痕；其余改起来便宜的违规没有「登记豁免」这条路
        sys.stderr.write("拒绝 --write-baseline：基线不得豁免 %s\n" % ", ".join(strict))
        return 2
    now = count_by_check_file(found)
    new = {"note": BASELINE_NOTE, "violations": {}, "max_bytes": dict(sorted(sizes.items()))}
    for check in ALL_CHECKS:
        if check in STRICT_CHECKS:
            continue                               # 体量违规只体现在上限里，不进 violations（写进去基线自己都读不回来）
        if check in scanned:
            kept = {rel: n for rel, n in now.get(check, {}).items() if n > 0}
        else:
            kept = baseline["violations"].get(check, {})
        if kept:
            new["violations"][check] = kept
    for g in growth:
        sys.stdout.write("[增长] %s\t%s\t基线 %d → 现 %d\n" % (g["check"], g["file"], g["baseline"], g["now"]))
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(new, fh, ensure_ascii=False, indent=1, sort_keys=True)
        fh.write("\n")
    sys.stdout.write("agent-docs: 基线已写入 %s（存量违规 %d 条、字节上限 %d 个文件）\n" % (
        path, sum(sum(p.values()) for p in new["violations"].values()), len(new["max_bytes"])))
    return 0


def run_all(root, baseline=None):
    if baseline is None:
        baseline = load_baseline(os.path.join(root, BASELINE_RELPATH))
    out = []
    for name, fn in GROUPS.items():
        out.extend(fn(root) if name != "size" else fn(root, baseline["max_bytes"]))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="代理面向文本的静态契约检查")
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    ap.add_argument("--only", default="", help="逗号分隔的检查组：%s" % ",".join(GROUPS))
    ap.add_argument("--baseline", default="", help="基线路径，缺省 <root>/scripts/agent_docs_baseline.json")
    ap.add_argument("--report", default="", help="把违规写成 JSON 数组（含 over_baseline 标记）")
    ap.add_argument("--update-baseline", action="store_true", help="只收敛：把已回落的条数与上限写回基线，有新增即拒绝")
    ap.add_argument("--write-baseline", action="store_true", help="按现状重写基线（唯一允许增长或新增豁免的入口）")
    args = ap.parse_args(argv)
    groups = [n for n in args.only.split(",") if n] or list(GROUPS)
    bad = [n for n in groups if n not in GROUPS]
    if bad:
        ap.error("未知检查组：%s" % ",".join(bad))
    if args.update_baseline and args.write_baseline:
        ap.error("--update-baseline 与 --write-baseline 不能同用")
    if (args.update_baseline or args.write_baseline) and args.report:
        ap.error("--report 不能与 --update-baseline/--write-baseline 同用")
    baseline_path = args.baseline or os.path.join(args.root, BASELINE_RELPATH)
    try:
        baseline = load_baseline(baseline_path)
    except (ValueError, OSError) as exc:
        sys.stderr.write("agent-docs: 基线不可用：%s（%s）\n" % (baseline_path, exc))
        return 2
    scanned = scanned_checks(groups)
    found = []
    for name in groups:
        found.extend(GROUPS[name](args.root) if name != "size" else GROUPS[name](args.root, baseline["max_bytes"]))
    regressions, converged = ratchet(found, baseline, scanned)
    if args.update_baseline or args.write_baseline:
        return write_baseline(baseline_path, baseline, found, args.root, scanned, args.write_baseline, regressions)
    # 同一 (检查, 文件) 组里基线内的前 was 条算存量、其余算新增；标成新增的条数与汇总行的「新增 N 条」恒相等
    seen = {}
    for v in found:
        key = (v["check"], v["file"])
        seen[key] = k = seen.get(key, 0) + 1
        v["over_baseline"] = k > baseline["violations"].get(v["check"], {}).get(v["file"], 0)
        print("%s\t%s:%s\t%s%s" % (v["check"], v["file"], v["line"] or "-", "【新增】" if v["over_baseline"] else "", v["message"]))
    for c in converged:
        print("[已收敛] %s\t%s\t基线 %d → 现 %d（可用 --update-baseline 收紧基线）" % (c["check"], c["file"], c["baseline"], c["now"]))
    sizes, kinds = file_sizes(args.root), dict(instruction_files(args.root))
    for rel, size in sorted(sizes.items()):      # 还在目标预算之上的文件每次都点名：上限只钉住「不再变长」，不等于达标
        if size > hard_budget(kinds[rel]):
            print("[超预算] %s\t现长 %d / 目标 %d" % (rel, size, hard_budget(kinds[rel])))
    if args.report:
        with open(args.report, "w", encoding="utf-8") as fh:
            json.dump(found, fh, ensure_ascii=False, indent=1)
    new_count = sum(r["now"] - r["baseline"] for r in regressions)
    print("agent-docs: 新增 %d 条，基线内 %d 条，已收敛 %d 处" % (new_count, len(found) - new_count, len(converged)))
    return 1 if regressions else 0


if __name__ == "__main__":
    sys.exit(main())
