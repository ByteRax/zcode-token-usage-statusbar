#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""VERSION 顺延检查：src/overlay/ 分片相对基线有**已提交**的代码改动时，浮层 VERSION 必须已经离开基线值。

python3 -B scripts/check_overlay_version.py [--base <ref>]

只读：只跑 git 的查询命令，不 fetch、不改工作树与引用。
基线与 check_all.py --changed 同一个（缺省 refs/remotes/fork/main），只看 HEAD 与 merge-base 之间的已提交改动；比较的粒度是分支末端，分支内部的各个提交不逐个要求涨号。
未提交的中间迭代不要求涨号。
代码改动的判定：逐个取两边文件内容，剥掉 JS 注释（字符串与模板字面量里的 //、/* 不是注释）、空白折叠后比较；
只改注释、只改 VERSION 台账、纯改名都不算。违规＝存在代码改动而 VERSION 与 merge-base 时相同或更低；从一条自己升过号、
尚未合并的功能分支上再开的子分支，带着那次升号自然通过。跳过＝不是 git 仓库、基线 ref 不存在、取不到 merge-base（浅克隆）。
基线滞后：缺省基线是远端跟踪引用，本地没 fetch 时它会比真正的合并目标旧——分支 rebase 到新主线之上后，主线自己的升号
会落在「基线..HEAD」里。所以原判定放行之后再看：第一父链上最新的主线合并点（GitHub 合并 PR 的提交）之后，本分支是否
还改了分片代码而 VERSION 没离开那个合并点的值；是就同样报违规（合并前先 git fetch，或用 --base 指向合并目标提交）。

退出码：0 通过或跳过（输出以 [通过]／[跳过] 开头，跳过不是通过）；1 违规；2 git 查询失败或 --base 无效。
"""
import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARD_DIR = "src/overlay/"
VERSION_HOME = "src/overlay/06-instance-dom-and-styles.js"
VERSION_RE = re.compile(r'^[ \t]*var VERSION[ \t]*=[ \t]*"(v[0-9]+(?:\.[0-9]+)*)"', re.M)
# 从左到右逐个取左端匹配：注释、三种字面量。字符串里的 // 与 /* 被字面量整体吃掉，不会当成注释；
# 正则字面量不单独识别——它里面的 // 被当成注释只会把一次代码改动漏成注释（不误报）。
TOKEN_RE = re.compile(
    r"(?s)//[^\n]*|/\*.*?\*/|'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"|`(?:\\.|[^`\\])*`")
TAG = "check_overlay_version: "

_impact = None


def _git_helpers():
    """借用 check_impact.py 的 git 执行与解析（禁交互提示、Windows 不开窗口、-z 流解析），不另起一套。"""
    global _impact
    if _impact is None:
        here = str(Path(__file__).resolve().parent)
        if here not in sys.path:
            sys.path.insert(0, here)
        import check_impact
        _impact = check_impact
    return _impact


def strip_js_comments(src):
    """把 // 与 /* */ 注释换成一个空格，字符串与模板字面量原样保留。"""
    def repl(m):
        return " " if m.group(0)[:2] in ("//", "/*") else m.group(0)
    return TOKEN_RE.sub(repl, src)


def normalize(src):
    """注释剥掉、空白折叠后的正文；None（那个提交里没有这个文件）保持为 None，与任何正文都不相等。"""
    if src is None:
        return None
    return re.sub(r"\s+", " ", strip_js_comments(src)).strip()


def version_of(src):
    m = VERSION_RE.search(src or "")
    return m.group(1) if m else None


def version_key(version):
    return tuple(int(part) for part in version[1:].split("."))


def _blob(helpers, root, sha, path):
    """某提交下该路径的文件内容；路径在那个提交里不存在返回 None。"""
    rc, out, _err = helpers._git_run(root, ["cat-file", "blob", "%s:%s" % (sha, path)])
    return out.decode("utf-8", errors="replace") if rc == 0 else None


def code_changes(helpers, root, base_sha, head_sha):
    """base..head 之间 src/overlay/ 下有代码改动的路径。只改注释、只改台账、纯改名都不算。"""
    rc, data, err = helpers._git_run(root, ["diff", "--name-status", "-z", "-M", base_sha, head_sha, "--", SHARD_DIR])
    if rc != 0:
        raise RuntimeError("git diff 失败：" + err.decode("utf-8", errors="replace").strip())
    entries, error = helpers._parse_name_status_z(data)
    if error:
        raise RuntimeError("git diff 输出无法解析：" + error)
    changed = []
    for status, path, old_path in entries:
        before = _blob(helpers, root, base_sha, old_path or path)
        after = _blob(helpers, root, head_sha, path)
        if normalize(before) != normalize(after):
            changed.append(path)
    return changed


# GitHub 合并 PR 的提交主题。头分支被删后主题只剩「Merge pull request #890」、没有「from …」——本仓主线第一父链上
# 约七分之一的合并提交是这种形态，所以「from / into」一律当可选后缀，不作为识别条件。
MAIN_LINE_MERGE_RE = re.compile(r"^Merge pull request #\d+\b")


def main_line_anchor(helpers, root, base_sha, head_sha):
    """基线末端之后、HEAD 第一父链上最新的一处主线合并点（GitHub 合并 PR 的提交）；没有就返回 None。

    缺省基线是远端跟踪引用，本地没 fetch 时它会落后于真正的合并目标：分支 rebase 到新主线之上后，
    「基线..HEAD」里混着主线自己的提交，主线升过的号会被算成本分支的。第一父链上的 PR 合并提交
    把两段分开——它是「已经进主线的内容」的末尾，其后直到 HEAD 的分片改动才是本分支自己的。
    HEAD 自己是合并提交时不算（它并入的改动要由更早的合并点来判）。
    不在此口径内的三种形态，守卫保持沉默、退回原判定：分支自己把主线并进来（合并提交的第一父是分支）、
    主线上的单亲直提也升了号（它不是 PR 合并提交）、squash / rebase 式合并在第一父链上不留合并提交。
    根治靠刷新基线（fetch），或 --base 直接指向合并目标提交。叠放在也收 PR 的侧枝上时锚点仍在，但提示里
    「先 git fetch」的药方不对症——换 --base 指向那条侧枝。"""
    rc, out, err = helpers._git_run(
        root, ["log", "--first-parent", "--format=%H%x1f%s", "%s..%s" % (base_sha, head_sha)])
    if rc != 0:
        raise RuntimeError("git log 失败：" + err.decode("utf-8", errors="replace").strip())
    for line in out.decode("utf-8", errors="replace").splitlines():
        sha, _, subject = line.partition("\x1f")
        if sha and sha != head_sha and MAIN_LINE_MERGE_RE.match(subject.strip()):
            return sha
    return None


def check(root=None, base_ref=None):
    """返回 (退出码, 输出行)。root 缺省为脚本所在仓库。"""
    helpers = _git_helpers()
    root = Path(root) if root is not None else ROOT
    info = helpers.resolve_base(root, base_ref)
    if not info["ok"]:
        reason = info["error"] or "unknown"
        if base_ref is not None or reason.startswith("invalid_base_ref"):
            return 2, ["[错误] 基线 %s 不可用：%s" % (info["base_ref"], reason)]
        return 0, ["[跳过] 取不到基线，未检查（%s；--base 可指定）" % reason]
    base_sha, head_sha = info["merge_base"], info["head_sha"]
    try:
        changed = code_changes(helpers, root, base_sha, head_sha)
    except RuntimeError as exc:
        return 2, ["[错误] " + str(exc)]
    fork = "（HEAD 与 %s 的 merge-base %s 之间）" % (info["base_ref"], base_sha[:12])
    if not changed:
        return 0, ["[通过] 没有已提交的分片改动" + fork]
    old_version = version_of(_blob(helpers, root, base_sha, VERSION_HOME))
    new_version = version_of(_blob(helpers, root, head_sha, VERSION_HOME))
    if new_version is None:
        return 1, ["[违规] %s 里找不到 VERSION 声明，分片却有已提交的代码改动：%s" % (VERSION_HOME, "、".join(changed))]
    if old_version is None:
        return 0, ["[跳过] merge-base 的 %s 里没有 VERSION 声明，无从比较" % VERSION_HOME]
    if new_version == old_version or version_key(new_version) < version_key(old_version):
        return 1, [
            "[违规] 分片有已提交的代码改动，VERSION 仍是 %s（基线也是 %s，没有递增）：%s"
            % (new_version, old_version, "、".join(changed)),
            "        修法：升 %s 的 VERSION 并补台账末条，运行 python3 -B sync_plugin.py 重建，版本锁用例会点名其余要同步的地方" % VERSION_HOME,
        ]
    # 原判定放行之后，再核一次这次升号是不是主线自己的（缺省基线滞后时的盲区，见 main_line_anchor）
    try:
        anchor = main_line_anchor(helpers, root, base_sha, head_sha)
        if anchor is not None:
            anchor_version = version_of(_blob(helpers, root, anchor, VERSION_HOME))
            if anchor_version is not None and version_key(anchor_version) > version_key(old_version) \
                    and version_key(new_version) <= version_key(anchor_version):
                own = code_changes(helpers, root, anchor, head_sha)
                if own:
                    # 缺省基线是远端跟踪引用，刷新它要 fetch；显式 --base（多是提交号）不会因 fetch 移动，只能换基线
                    remedy = ("先 git fetch 刷新基线再查，或 --base <合并目标提交>" if base_ref is None
                              else "--base 换成真正的合并目标提交")
                    return 1, [
                        "[违规] 分片有已提交的代码改动，VERSION 仍是 %s（没离开主线合并点 %s 的 %s）：%s"
                        % (new_version, anchor[:12], anchor_version, "、".join(own)),
                        "        基线 %s 停在 %s（%s），比合并目标旧：主线自己的升号被算到了本分支头上；%s"
                        % (info["base_ref"], base_sha[:12], old_version, remedy),
                        "        修法：升 %s 的 VERSION 并补台账末条，运行 python3 -B sync_plugin.py 重建，版本锁用例会点名其余要同步的地方" % VERSION_HOME,
                    ]
    except RuntimeError as exc:
        return 2, ["[错误] " + str(exc)]
    return 0, ["[通过] 分片代码改动 %d 个，VERSION %s → %s：%s"
               % (len(changed), old_version, new_version, "、".join(changed))]


def main(argv=None):
    ap = argparse.ArgumentParser(description="浮层 VERSION 顺延检查（分片有已提交的代码改动时 VERSION 必须离开基线值）")
    ap.add_argument("--base", default=None, help="基线 ref（缺省 refs/remotes/fork/main，不自动 fetch）")
    args = ap.parse_args(argv)
    code, lines = check(base_ref=args.base)
    for index, line in enumerate(lines):
        print((TAG if index == 0 else " " * len(TAG)) + line.strip())
    return code


if __name__ == "__main__":
    raise SystemExit(main())
