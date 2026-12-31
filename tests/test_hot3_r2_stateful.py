# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2 —— 固定随机种子的状态机测试＋独立参考模型对拍。

两条腿，走的是同一套动作集与同一个参考模型：
1. 轻量状态机（test_light_*）：20 个固定种子 × 每个种子 110 步。git 子进程读换成测试侧的内存实现
   （只把 deploy_hot 的 git I/O 函数换掉，产品代码不动）；文件读写、组合、事务、提交、清单都走真实实现。
2. 真实文件系统（test_real_git_*）：固定种子 × 110 步，真 git、真 worktree、不替换任何 git 调用。

参考模型（_Model）独立于被测实现：不调用 compose、rollback、_previous_revision、_older_revisions、_apply_commit、
_joint_target、_dependents，也不用实现的依赖解析。它自己维护每个任务的状态、修订（每版就是「对分叉点文件做了
哪些行级改动」）、激活历史、修订间的依赖声明、可信栈、幂等请求表；内容用自己的逐行三方合并算（两侧改了同一行
即冲突），据此推出每个动作之后应该有的活动向量、每个文件的内容、generation、每个任务的 rev／previous／history。

动作集：首次部署、同任务再发一版、回滚（含 --to）、停用、恢复、紧急回退、重复提交同一个 --request-id、
主干前进（移动分叉点）、删除工作树、引入依赖、去掉依赖、两步回收、恢复、注入外部字节。

任何一步失败：种子、到该步为止的动作序列、参考模型期望状态、实际状态、清单差异写进 <临时目录>/repro-<种子>.json，
断言消息里带这个路径。ZU_HOT3_R2_STRESS=1 把种子加到 40、步数加到 300。
"""
import difflib
import hashlib
import json
import os
import random
import shutil
import sys
import tempfile
import time
import traceback
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import PY_BASE, TS_BASE, Hot3Fixture, _write, deploy_hot, hot3  # noqa: E402

STRESS = os.environ.get("ZU_HOT3_R2_STRESS") == "1"
SEEDS = 40 if STRESS else 20            # 轻量腿：固定种子的个数
STEPS = 300 if STRESS else 110          # 每个种子走多少步
REAL_SEEDS = 6 if STRESS else 2         # 真实 git 腿的种子个数
SLOTS = 5                               # zusage.py 里任务可以改的行槽位（各占一行、彼此隔开，任务各改各行互不冲突）
TREES = 7                               # 工作树池
HISTORY_KEEP = 64                       # 激活历史深 64（规格 §2.4）：截断时永远留下最老的一条
TRUSTED_DEPTH = 8                       # 可信组合栈深 8（规格 §1）
RARE = ("update_baseline", "remove_worktree", "gc", "recover", "inject_failure", "update_baseline")
COMMITTED = ("ACTIVE", "EQUIVALENT", "STAGED_OFFLINE", "UNVERIFIED", "RESTART_REQUIRED")
WALK_LOG = os.environ.get("ZU_HOT3_R2_WALK_LOG")   # 设了就把每个种子的走查指纹追加成一行（核对多次运行是否一致）
# Windows 也要给一个显式的根：下面每个种子都会把 tempfile.tempdir 补丁进上一个安静目录，dir=None 时目录层层嵌套
# （五个种子五层），加上对象库自身的层级就超过 MAX_PATH 260（实测 267 字符 → WinError 3，每日巡检 2026-12-31）。
_QUIET_ROOT = "/tmp" if os.name == "posix" and os.access("/tmp", os.W_OK) else tempfile.gettempdir()
PY_FILES = ("zusage.py", "turn-stats.js")


def _slot_file(upstream, slots):
    """带行槽位的 zusage.py：第 0 行 ALPHA、第 1 行上游行 U（主干前进时改它）、空一行之后每个 T<n> 槽位占一行、
    槽位之间也隔一个空行。slots[i] 是任务给槽位 i 的值，0 表示与分叉点相同。只做「替换某一行」，行数与行序永远
    不变；可改的行之间都留空行，是为了让任何两处改动永远不挨着（挨着的改动 git 会并成一块：真 git 合并直接报冲突，
    组合里的先后顺序还会影响能不能合——那种 ORDER_AMBIGUOUS 不在参考模型能精确推出的范围里，见 NOTES）。"""
    lines = [b"ALPHA = 1", b"U = %d" % upstream, b""]
    for i in range(SLOTS):
        lines += [b"T%d = %d" % (i, slots.get(i, 0)), b""]
    lines += [b"", b"", b"def mid():", b"    return 'base'", b"", b"", b"OMEGA = 1"]
    return b"\n".join(lines) + b"\n"


def _merge3(base, ours, theirs):
    """参考模型自己的逐行三方合并：以基线行坐标对齐两侧改动，不重叠就都采纳；两侧改了同一行
    （含同一位置的两次插入）即冲突，返回 None。"""
    b, o, t = base.split(b"\n"), ours.split(b"\n"), theirs.split(b"\n")
    edits = lambda other: [(i1, i2, other[j1:j2]) for tag, i1, i2, j1, j2
                           in difflib.SequenceMatcher(None, b, other, autojunk=False).get_opcodes() if tag != "equal"]
    mine, yours, out, pos, i, j = edits(o), edits(t), [], 0, 0, 0
    while i < len(mine) or j < len(yours):
        if j >= len(yours) or (i < len(mine) and mine[i][1] <= yours[j][0]):
            pick, i = mine[i], i + 1
        elif i >= len(mine) or (yours[j][1] <= mine[i][0]):
            pick, j = yours[j], j + 1
        elif mine[i] == yours[j]:
            pick, i, j = mine[i], i + 1, j + 1
        else:
            return None
        out.extend(b[pos:pick[0]])
        out.extend(pick[2])
        pos = pick[1]
    out.extend(b[pos:])
    return b"\n".join(out)


def _added_lines(base, new):
    """base → new 新增的行（去首尾空白、去空行）：一版修订「往里加了什么」。"""
    lines = (new or b"").splitlines()
    out = []
    for tag, _i1, _i2, j1, j2 in difflib.SequenceMatcher(None, (base or b"").splitlines(), lines, autojunk=False).get_opcodes():
        if tag in ("insert", "replace"):
            out.extend(line.strip().decode("utf-8", "replace") for line in lines[j1:j2])
    return [line for line in out if line]


def _sha(data):
    return None if data is None else hashlib.sha256(data).hexdigest()


class _Rev:
    """参考模型里的一版修订：对分叉点文件做了哪些改动（逐文件：操作、分叉点字节、本版字节）＋它声明的依赖。"""

    def __init__(self, task, fork, delta, depends, key):
        self.task, self.fork, self.delta, self.depends, self.key = task, fork, delta, depends, key
        self.rev_id = None   # 实现给出的修订号，最近一次生效时绑定的那个（点名 --to／--expect-revision 时用）
        self.aliases = set()  # 这份增量在实现那里拿到过的全部修订号


class _Model:
    """独立参考模型：不调用被测实现的组合、撤销、历史、依赖解析。自己维护每个任务的状态、修订、激活历史、
    依赖声明、可信栈；内容用自己的逐行三方合并算。"""

    def __init__(self, base):
        self.base = dict(base)
        self.tasks = {}                 # 任务号 → {"state", "rev", "previous", "history", "version"}
        self.trusted = []               # [{"generation", "tasks": {任务号: _Rev}}]
        self.generation = 0
        self.vector = {}                # 活动向量：任务号 → 修订
        self.content = dict(base)       # 每个文件在组合里的内容；None＝组合里已删除（基线文件留盘）
        self.disk = dict(base)          # 运行目录盘上的字节
        self.symbols, self.by_id = {}, {}

    def rev(self, task, fork, delta, depends, main=None):
        """同一份增量（任务、分叉点、逐文件改动、依赖）是同一版修订——规格口径（§1）：修订号是内容身份，不含冻结那一刻
        的主干顶。实现曾经把 fork.main 也算进修订号，主干前进后同一份增量会得到另一个号；现已改回规格口径，main 不进 key。"""
        key = (task, fork, tuple(sorted(delta.items())), tuple(sorted((d, r.key) for d, r in depends.items())))
        if key not in self.symbols:
            self.symbols[key] = _Rev(task, fork, delta, depends, key)
        return self.symbols[key]

    def show(self, sym):
        return None if sym is None else (sym.rev_id or "未绑定:" + str(sym.key)[:96])

    @staticmethod
    def matches(sym, rev_id):
        return rev_id is None if sym is None else rev_id in sym.aliases

    def same_series(self, symbols, rev_ids):
        return len(symbols) == len(rev_ids) and all(self.matches(sym, rev_id) for sym, rev_id in zip(symbols, rev_ids))

    def bind(self, sym, rev_id):
        """一份增量生效时绑定实现给出的修订号；不同内容不能共用一个号。"""
        other = self.by_id.get(rev_id)
        if other is not None and other is not sym:
            raise AssertionError("两个不同的修订内容拿到了同一个修订号 %s" % rev_id)
        sym.rev_id, self.by_id[rev_id] = rev_id, sym
        sym.aliases.add(rev_id)

    def compose(self, vector):
        """基线＋任务向量 → 每个文件的内容；任何冲突（两边改了同一行、删除对修改、同名新增）返回 None。
        逐行规则对两侧对称，结论与任务先后无关。"""
        files, deleted = dict(self.base), set()
        for task_id in sorted(vector):
            for name, (_op, base, new) in sorted(vector[task_id].delta.items()):
                if name in deleted:
                    if new is not None:
                        return None
                    continue
                cur = files[name]
                if new is None:
                    if cur == base:
                        deleted.add(name)
                    else:
                        return None
                elif cur == new:
                    continue
                elif cur == base:
                    files[name] = new
                elif base is None:
                    return None
                else:
                    merged = _merge3(base, cur, new)
                    if merged is None:
                        return None
                    files[name] = merged
        return {name: (None if name in deleted else data) for name, data in files.items()}

    def check(self, kind, change):
        """这次提交在模型里成不成立：依赖不满足、内容冲突时返回结局码（什么都不改）。"""
        new = dict(self.vector)
        for task_id, row in change.items():
            if row["state"] == "suspended" or row["rev"] is None:
                new.pop(task_id, None)
            else:
                new[task_id] = row["rev"]
        for task_id, sym in new.items():
            for dep, want in sym.depends.items():
                if new.get(dep) is not want:
                    return "BLOCKED_DEPENDENCY"
        return None if self.compose(new) is not None else "CONFLICT"

    def apply(self, kind, change):
        """把一次已提交的事务落到模型上（规格 §2.4、§3）：内容变了才进代；发布／停用／恢复换下的那一代进可信栈，
        撤销换下的不进；紧急回退在同一件事里弹栈。任务条目的 previous 是「刚离开的那一版」，激活历史按生效先后记。"""
        blocked = self.check(kind, change)
        if blocked:
            raise AssertionError("模型认为这次提交不成立（%s），实现却提交了" % blocked)
        before = self.vector
        new = dict(before)
        for task_id, row in change.items():
            if row["state"] == "suspended" or row["rev"] is None:
                new.pop(task_id, None)
            else:
                new[task_id] = row["rev"]
        content = self.compose(new)
        content_changed, vector_changed = content != self.content, new != before
        if content_changed:
            if kind not in ("rollback", "undo"):
                self.trusted = self.trusted + [{"generation": self.generation, "tasks": dict(before)}]
                self.trusted = self.trusted[-TRUSTED_DEPTH:]
            self.generation += 1
        if kind == "undo" and (content_changed or vector_changed):
            self.trusted.pop()
        for name, data in content.items():
            if data is not None:
                self.disk[name] = data
        self.vector, self.content = new, content
        for task_id, row in change.items():
            task = self.tasks.setdefault(task_id, {"state": "active", "rev": None, "previous": None, "history": [], "version": 0})
            was, was_state = task["rev"], task["state"]
            task.update(state=row["state"], rev=row["rev"], previous=row["previous"])
            if (task["rev"], task["state"]) != (was, was_state):
                task["version"] += 1
            if row["state"] == "active" and row["rev"] is not None and row["rev"] is not was:
                task["history"].append(row["rev"])
                if len(task["history"]) > HISTORY_KEEP:
                    task["history"] = [task["history"][0], *task["history"][1:][-(HISTORY_KEEP - 1):]]

    @staticmethod
    def older(task):
        """比活动修订更老的、生效过的修订，按第一次生效的先后从近到远：连续回滚一步一步往回走（r3 → r2 → r1），
        要去更新的修订得点名 --to。活动修订不在留下的历史里时，能证明比它更老的只有留下来的最老那条。"""
        history, first = task["history"], {}
        for sym in history:
            first.setdefault(sym.key, len(first))
        active = task["rev"]
        if active is not None and active.key in first:
            return sorted({first[sym.key]: sym for sym in history if first[sym.key] < first[active.key]}.values(),
                          key=lambda sym: -first[sym.key])
        return [history[0]] if history and active is not history[0] else []

    def dependents(self, task_id, rev):
        """依赖 task@rev 的活动任务及其传递闭包（最小阻断链）：同层按任务号先后。"""
        if rev is None:          # 没有活动修订的任务（贡献已退栈）拦不住任何人
            return []
        chain, frontier, seen = [], [(task_id, rev)], set()
        while frontier:
            dep_id, dep_rev = frontier.pop(0)
            for other in sorted(self.tasks):
                row = self.tasks[other]
                if other in seen or row["state"] != "active" or row["rev"] is None:
                    continue
                if row["rev"].depends.get(dep_id) is dep_rev:
                    seen.add(other)
                    chain.append(other)
                    frontier.append((other, row["rev"]))
        return chain

    def joint_target(self, task_id, change):
        """联合撤销里依赖方回到哪：它自己生效过的、更老的修订里最近的一个，而且它声明的依赖在联合结果里都成立
        （依赖的修订得是这次联合回退给对方选的那个；排在它前面的依赖方同理）。找不到返回 None。"""
        def provides(dep):
            if dep in change:
                return change[dep]["rev"] if change[dep]["state"] == "active" else None
            target = self.tasks.get(dep)
            return target["rev"] if target and target["state"] == "active" else None
        for cand in self.older(self.tasks[task_id]):
            if all(provides(dep) is want for dep, want in cand.depends.items()):
                return cand
        return None

    def snapshot(self):
        """留证用：模型此刻的完整状态（修订按实现给的修订号显示，未绑定的注明）。"""
        return {"generation": self.generation,
                "tasks": {t: {"state": r["state"], "rev": self.show(r["rev"]), "previous": self.show(r["previous"]),
                              "history": [self.show(s) for s in r["history"]], "version": r["version"]}
                          for t, r in self.tasks.items()},
                "vector": {t: self.show(s) for t, s in self.vector.items()},
                "revisionAliases": sum(1 for sym in self.symbols.values() if len(sym.aliases) > 1),
                "trusted": [{"generation": e["generation"], "tasks": {t: self.show(s) for t, s in e["tasks"].items()}}
                            for e in self.trusted],
                "content": {n: _sha(d) for n, d in self.content.items()},
                "disk": {n: _sha(d) for n, d in self.disk.items()}}


class _MemGit:
    """测试侧的内存 git，只答 hot3 向 deploy_hot 要的四类只读信息：HEAD 与主干、merge-base、某提交里的文件字节、
    某提交下的分片目录。只在轻量腿装到 deploy_hot 上；产品代码一个字不动。"""

    def __init__(self, tree, head):
        self.trees, self.parents, self.heads = {head: dict(tree)}, {head: []}, {}
        self.main = head

    @staticmethod
    def _key(repo):
        return os.path.realpath(str(repo))

    def commit(self, tree, parents):
        body = json.dumps([[[k, _sha(v)] for k, v in sorted(tree.items())], parents]).encode("utf-8")
        sha = hashlib.sha256(body).hexdigest()[:40]
        self.trees[sha], self.parents[sha] = dict(tree), list(parents)
        return sha

    def merge_base(self, a, b):
        """a、b 的最近公共祖先：公共祖先里不是别的公共祖先的祖先的那一个（合入主干后分叉点就是主干顶）。"""
        def ancestors(sha):
            seen, frontier = set(), [sha]
            while frontier:
                cur = frontier.pop()
                if cur not in seen:
                    seen.add(cur)
                    frontier.extend(self.parents.get(cur) or [])
            return seen
        common = ancestors(a) & ancestors(b)
        best = [sha for sha in common if not any(sha in ancestors(other) and sha != other for other in common)]
        return sorted(best)[0] if best else None

    def _tree(self, repo, rev):
        sha = self.heads.get(self._key(repo)) if rev == "HEAD" else rev
        return self.trees.get(sha)

    def git_fork_base(self, repo):
        head = self.heads.get(self._key(repo))
        return self.merge_base(self.main, head) or head if head else None

    def git_remote_main(self, repo):
        return self.main

    def git_show_blob(self, repo, rev, rel_path):
        tree = self._tree(repo, rev)
        return None if tree is None else tree.get(rel_path)

    def git_blobs(self, repo, rev, rel_paths):
        """产品代码一次取齐同一提交里的一批文件（冻结阶段读基线字节）；提交里没有的路径是 None。"""
        tree = self._tree(repo, rev) or {}
        return {rel: tree.get(rel) for rel in rel_paths}

    def git_tree_parts(self, repo, rev, src_rel):
        tree, prefix = self._tree(repo, rev) or {}, src_rel.strip("/") + "/"
        return {k[len(prefix):]: v for k, v in tree.items() if k.startswith(prefix)}

    def _git_stdout(self, repo, *args):
        """兜底：产品代码若绕过上面四个函数直接起 git，也由内存实现答（同样不再起进程）。"""
        if args[:2] == ("rev-parse", "--verify"):
            sha = self.heads.get(self._key(repo)) if args[-1] == "HEAD" else (self.main if args[-1] == "refs/heads/main" else None)
            return (sha + "\n").encode("utf-8") if sha else None
        if args[0] == "merge-base":
            sha = self.merge_base(args[1], args[2])
            return (sha + "\n").encode("utf-8") if sha else None
        if args[0] == "show":
            rev, _sep, path = args[1].partition(":")
            return self.git_show_blob(repo, rev, path)
        return None


def _logical(op):
    """动作的逻辑参数（去掉带随机任务号、修订号与临时路径的命令行）：同一种子每次运行都该得到同一串。"""
    row = {k: v for k, v in op.items() if k not in ("argv", "tool")}   # 命令行里带随机任务短号与修订号
    if "inner" in row:
        row["inner"] = _logical(row["inner"])
    return row


class _Clock:
    """只把 time.time() 拨快的替身，其余属性原样转交：回收宽限期缺省 600 秒，测试不想真等。"""

    def __init__(self, real, offset):
        self._real, self._offset = real, offset

    def time(self):
        return self._real.time() + self._offset

    def __getattr__(self, name):
        return getattr(self._real, name)


class Hot3R2StatefulTests(Hot3Fixture):
    """固定种子状态机：每一步之后跑不变量（简报 §3 的 1–11，第 12 条每 10 步一次）并与参考模型对拍。"""

    # ---------- 夹具准备 ----------
    def setUp(self):
        """夹具的临时目录挪到一处安静的父目录（/tmp 下自己建的一层）。系统临时目录在开发机上可能有几万个条目，
        canonical_path 逐级列父目录会让每一步白等零点几秒；这只决定测试自己的临时文件落在哪里。"""
        self._keep = None
        self._quiet = tempfile.mkdtemp(prefix="hot3-r2-stateful-", dir=_QUIET_ROOT)
        self.addCleanup(self._drop_quiet, self._quiet)   # 一次用例里可能 setUp 多次（每个种子一次）：各删各的
        patcher = mock.patch.object(tempfile, "tempdir", self._quiet)
        patcher.start()
        self.addCleanup(patcher.stop)
        super().setUp()

    def _drop_quiet(self, quiet):
        if self._keep is not quiet:
            shutil.rmtree(quiet, ignore_errors=True)

    def _prepare(self, light):
        """把夹具的 zusage.py 换成带行槽位的版本并提交（主干与运行目录同内容）；建工作树池；轻量腿换上内存 git。"""
        self.seed, self.step, self.drift, self._want_commit = None, 0, None, False
        self.maxDiff = None
        self.upstream = 0
        self.main_py = _slot_file(0, {})
        _write(self.repo, "zusage.py", self.main_py)
        self._git(self.repo, "add", "zusage.py")
        self._git(self.repo, "commit", "-q", "-m", "slot baseline")
        _write(self.run, "zusage.py", self.main_py)
        head = self._git(self.repo, "rev-parse", "HEAD")
        self.committed_requests, self.outcomes = [], []
        if light:
            tree = {}
            for name in deploy_hot.HOT_FILES + deploy_hot.DOMAIN_FILES:
                rel = deploy_hot.source_rel(name)
                if (self.repo / rel).is_file():
                    tree[rel] = (self.repo / rel).read_bytes()
            for path in sorted((self.repo / "src" / "overlay").iterdir()):
                tree["src/overlay/" + path.name] = path.read_bytes()
            self.mem = _MemGit(tree, head)
            self.mem.heads[self.mem._key(self.repo)] = head   # 主仓库自己也得答得出 HEAD（采纳时从这里取基线提交）
            for name in ("_git_stdout", "git_show_blob", "git_blobs", "git_tree_parts", "git_fork_base", "git_remote_main"):
                patch = mock.patch.object(deploy_hot, name, getattr(self.mem, name))
                patch.start()
                self.addCleanup(patch.stop)
        self.trees = []
        for index in range(TREES):
            path = self.wt("t%02d" % index)
            self.trees.append({"name": path.name, "path": path, "live": True, "task": None, "slots": {}, "ts": TS_BASE,
                               "fork_sha": head, "fork_py": self.main_py, "fork_ts": TS_BASE, "py": self.main_py})
            if light:
                self.mem.heads[self.mem._key(path)] = head
        for tree in self.trees:
            tree["task"] = hot3.task_identity(tree["path"], create=True)["taskId"]   # 任务 UUID 落在私有 gitdir 里
        self.adopt(self.repo)

    def _set_worktree(self, tree, slots, ts):
        """按「分叉点内容＋任务的行槽位改动」写工作树文件；ts 为 None 表示任务删除了基线文件 turn-stats.js。"""
        lines = tree["fork_py"].split(b"\n")
        for i, value in slots.items():
            lines[3 + 2 * i] = b"T%d = %d" % (i, value)
        tree.update(slots=dict(slots), ts=ts, py=b"\n".join(lines))
        _write(tree["path"], "zusage.py", tree["py"])
        if ts is None:
            (tree["path"] / "turn-stats.js").unlink(missing_ok=True)
        else:
            _write(tree["path"], "turn-stats.js", ts)

    def _live(self):
        return [tree for tree in self.trees if tree["live"]]

    def _tool(self, rng):
        """跑协议入口用的工具树：只要有活着的工作树就用它（按种子挑一棵），都删光了退回主仓库。"""
        live = self._live()
        return rng.choice(live)["path"] if live else self.repo

    @staticmethod
    def _label(tree):
        """点名任务用的引用：工作树还在用目录名（标签），删掉了用任务短号。"""
        return tree["name"] if tree["live"] else tree["task"][:8]

    def _ref(self, rng, tree):
        """任务引用的三种写法：self（从它自己的工作树里跑）、标签、任务短号。返回 (引用, 工具树)。"""
        roll = rng.random()
        if tree["live"] and roll < 0.3:
            return "self", tree["path"]
        if tree["live"] and roll < 0.6:
            return tree["name"], self._tool(rng)
        return tree["task"][:8], self._tool(rng)

    # ---------- 走查主循环 ----------
    def _walk(self, seed, steps, light):
        self._prepare(light)
        self.m = _Model({"zusage.py": self.main_py, "turn-stats.js": TS_BASE})
        self.seed = seed
        rng = random.Random(seed)
        self._rng = rng
        ops, counts = [], {}
        for step in range(steps):
            self.step = step
            op = self._next_action(rng, step)
            ops.append(op)
            counts[op["op"]] = counts.get(op["op"], 0) + 1
            try:
                getattr(self, "_op_" + op["op"])(op, rng, step, light)
                self._bind()
                diff = self._diff(self.m)
                self.assertEqual(diff, [], "第 %d 步 %s 之后：权威清单与运行目录应该等于参考模型推出来的状态" % (step, op["op"]))
                self._check_objects()
                if step % 10 == 9 or step == steps - 1:
                    self._check_recompose()
            except (Exception, SystemExit) as exc:   # 用法错误走 sys.exit(2)，同样要留证
                path = self._repro(seed, ops, self.m, exc)
                self._keep_scene()      # 失败时留下这个种子的现场（仓库、运行目录、复现文件），不随用例结束被清掉
                raise self.failureException("种子 %d 第 %d 步（%s）失败；复现文件：%s\n%s"
                                            % (seed, step, op["op"], path, exc)) from exc
        fingerprint = hashlib.sha256(json.dumps([[_logical(op) for op in ops], self.outcomes, self.m.generation,
                                                 _sha(self.m.content["zusage.py"])], sort_keys=True, default=str)
                                     .encode("utf-8")).hexdigest()[:16]
        if WALK_LOG:
            with open(WALK_LOG, "a", encoding="utf-8") as handle:
                outcomes = {}
                for outcome in self.outcomes:
                    outcomes[outcome] = outcomes.get(outcome, 0) + 1
                handle.write(json.dumps({"seed": seed, "light": light, "steps": steps, "fingerprint": fingerprint,
                                         "counts": counts, "outcomes": outcomes, "generation": self.m.generation}) + "\n")
        return counts

    def _keep_scene(self):
        """失败现场不随用例结束被清掉：摘掉这个临时目录的退出清理与解释器退出时的兜底回收。"""
        self._keep = self._quiet
        finalizer = getattr(self._tmp, "_finalizer", None)
        if finalizer is not None:
            finalizer.detach()
        if hasattr(self, "_cleanups"):
            self._cleanups[:] = [row for row in self._cleanups if getattr(row[0], "__self__", None) is not self._tmp]

    def _bind(self):
        """一版修订第一次生效、实现给出修订号的那一刻绑定（修订号是内容身份）：之后同一份增量再冻结必须还是这个号。"""
        manifest = self.store()
        for task_id, task in self.m.tasks.items():
            row = manifest["tasks"].get(task_id)
            if row and task["rev"] is not None and row.get("rev"):
                self.m.bind(task["rev"], row["rev"])

    def _next_action(self, rng, step):
        """每 13 步安排一个低频动作（轮转，保证每个种子都覆盖到）；其余在常见动作里按权重挑。"""
        if step % 13 == 5:
            return {"op": RARE[(step // 13) % len(RARE)]}
        return self._common_action(rng) or {"op": "recover"}

    def _common_action(self, rng):
        m = self.m
        choices = []
        if self._live():
            choices += ["deploy"] * 5 + ["undo"] * (2 if m.trusted else 0)
        if any(tree["task"] in m.tasks for tree in self.trees):
            choices += ["rollback"] * 3 + ["suspend"] * 2 + ["resume"] * 2
        if self._replayable():
            choices += ["duplicate"] * 2
        return {"op": rng.choice(choices)} if choices else None

    def _replayable(self):
        """还能原样重放的已提交请求：请求身份里有调用方任务，跑它的那棵工具树还在才行。"""
        names = {tree["name"] for tree in self._live()} | {self.repo.name}
        return [request for request in self.committed_requests if request["tree"] in names]

    # ---------- 结局核对 ----------
    def _write_op(self, op, tool, argv):
        """带 --request-id 跑一条写命令；真提交了的请求记下来，供「重复提交」重放。"""
        request_id = "s%d-%d" % (self.seed, self.step)
        op.update(tool=tool.name, argv=argv + ["--request-id", request_id])
        code, report, out = self.run_json(tool, op["argv"])
        self.outcomes.append(report.get("outcome"))
        if report.get("outcome") in COMMITTED and report.get("tx"):
            self.committed_requests.append({"tool": str(tool), "tree": tool.name, "argv": op["argv"], "outcome": report["outcome"],
                                            "operation": {"deploy": "deploy", "rollback": "rollback", "suspend": "suspend",
                                                          "resume": "resume", "undo": "undo"}[op["op"]],
                                            "tx": report["tx"]["txId"]})
        return code, report, out

    def _settle(self, op, plan, code, report, out):
        """按参考模型的计划核对这一步的结局。计划是「会提交」且实现也提交了，才把这次提交落到模型上；
        运行目录里有外部字节时，凡是会走到事务的写操作都应该 EXTERNAL_WRITE、无写入（不变量 3、10）。"""
        if plan[0] != "commit":
            self.assertEqual((code, report.get("outcome")), (0 if plan[0] == "ok" else 1, plan[1]),
                             "%s 应该以 %s 结束：%s" % (op["op"], plan[1], out))
            return
        blocked = self.m.check(plan[1], plan[2])
        if blocked:
            self.assertEqual((code, report.get("outcome")), (1, blocked), "%s 应该被挡下（%s），无写入：%s" % (op["op"], blocked, out))
            return
        if self.drift:
            self.assertEqual((code, report.get("outcome")), (1, "EXTERNAL_WRITE"),
                             "运行目录里有外部字节（%s）时 %s 应该 EXTERNAL_WRITE、无写入：%s" % (self.drift, op["op"], out))
            return
        self.assertIn(code, (0, 3), out)
        self.assertIn(report.get("outcome"), COMMITTED, "%s 应该提交：%s" % (op["op"], out))
        self.m.apply(plan[1], plan[2])

    def _diff(self, m):
        """参考模型 vs 权威清单与运行目录，返回差异清单（空＝一致）。覆盖不变量 1、2、3、4、5、6、7。"""
        try:
            manifest = hot3.Store(self.run).load()
        except Exception as exc:   # noqa: BLE001 - 任何解析失败都是不变量 1 被破坏
            return ["权威清单解析失败：%r" % (exc,)]
        if manifest is None:
            return ["权威清单不存在"]
        out = []
        if manifest["generation"] != m.generation:
            out.append("generation：模型 %d，实际 %d" % (m.generation, manifest["generation"]))
        if set(manifest["tasks"]) != set(m.tasks):
            out.append("任务表：模型 %s，实际 %s" % (sorted(t[:8] for t in m.tasks), sorted(t[:8] for t in manifest["tasks"])))
        for task_id, task in m.tasks.items():
            row = manifest["tasks"].get(task_id)
            if row is None:
                continue
            if not (row["state"] == task["state"] and m.matches(task["rev"], row.get("rev"))
                    and m.matches(task["previous"], row.get("previous"))):
                out.append("任务 %s：模型 %s，实际 %s" % (task_id[:8], {"state": task["state"], "rev": m.show(task["rev"]),
                                                                  "previous": m.show(task["previous"])},
                                                      {"state": row["state"], "rev": row.get("rev"), "previous": row.get("previous")}))
            history = [h["rev"] for h in row.get("history") or []]
            if not m.same_series(task["history"], history):
                out.append("任务 %s 的激活历史：模型 %s，实际 %s" % (task_id[:8], [m.show(s) for s in task["history"]], history))
            if int(row.get("version") or 0) != task["version"]:
                out.append("任务 %s 的变更序号：模型 %d，实际 %s" % (task_id[:8], task["version"], row.get("version")))
        vector = manifest["composition"]["tasks"]
        if set(vector) != set(m.vector) or not all(m.matches(m.vector[t], r) for t, r in vector.items()):
            out.append("活动向量：模型 %s，实际 %s" % ({t: m.show(s) for t, s in m.vector.items()}, vector))
        have_trusted = manifest.get("trusted") or []
        trusted_ok = len(have_trusted) == len(m.trusted) and all(
            have["generation"] == want["generation"] and set(have["tasks"]) == set(want["tasks"])
            and all(m.matches(want["tasks"][t], r) for t, r in have["tasks"].items())
            for have, want in zip(have_trusted, m.trusted))
        if not trusted_ok:
            out.append("可信栈：模型 %s，实际 %s" % (
                [(e["generation"], {t: m.show(s) for t, s in e["tasks"].items()}) for e in m.trusted],
                [(e["generation"], dict(e["tasks"])) for e in have_trusted]))
        store = hot3.Store(self.run)
        files = manifest["composition"]["files"]
        for name in sorted(set(files) | set(m.content)):
            entry = files.get(name) or {}
            disk = hot3.disk_digest(self.run / name)
            if name not in m.content:
                if not entry.get("deleted") and disk != entry.get("sha"):
                    out.append("%s：运行目录字节 %s 不等于活动组合 %s" % (name, disk, entry.get("sha")))
            elif m.content[name] is None:
                if not entry.get("deleted"):
                    out.append("%s：模型认为组合里已删除，组合里却不是" % name)
                elif disk != _sha(m.disk.get(name)) or disk != (manifest.get("kept") or {}).get(name):
                    out.append("%s：被任务删除的基线文件应该原样留盘并记进留盘表；盘上 %s，留盘表 %s，模型 %s"
                               % (name, disk, (manifest.get("kept") or {}).get(name), _sha(m.disk.get(name))))
            else:
                if entry.get("sha") != _sha(m.content[name]):
                    out.append("%s：组合摘要 %s 不等于模型内容 %s" % (name, entry.get("sha"), _sha(m.content[name])))
                if disk != entry.get("sha"):
                    out.append("%s：运行目录字节 %s 不等于活动组合 %s" % (name, disk, entry.get("sha")))
        for task_id, rev in manifest["composition"]["tasks"].items():
            for dep, want_rev in (store.read_rev(task_id, rev).get("depends") or {}).items():
                if manifest["composition"]["tasks"].get(dep) != want_rev:
                    out.append("依赖不满足：%s 要 %s@%s，对方此刻的活动修订是 %s"
                               % (task_id[:8], dep[:8], want_rev, manifest["composition"]["tasks"].get(dep)))
        return out

    def _check_objects(self):
        """不变量 9：活动对象可达；每个任务回滚链上的修订清单都读得出。"""
        store, manifest = hot3.Store(self.run), self.store()
        missing = sorted(sha for sha in hot3.object_refs(manifest) if not store.has(sha))
        self.assertEqual(missing, [], "权威清单引用的对象都应该在对象库里")
        for task_id, row in manifest["tasks"].items():
            for rev in [row.get("rev"), row.get("previous")] + [h["rev"] for h in row.get("history") or []]:
                if rev:
                    store.read_rev(task_id, rev)

    def _check_recompose(self):
        """不变量 12：独立重新组合的结果与当前运行内容一致。"""
        store, manifest = hot3.Store(self.run), self.store()
        revs = {t: store.read_rev(t, r) for t, r in manifest["composition"]["tasks"].items()}
        outcome = hot3.compose(store, deploy_hot, manifest["baseline"], hot3.ordered_revs(revs, deploy_hot, self.repo),
                               tool_dir=self._tool(self._rng), registry={}, runtime_dir=None, check_syntax=False)
        self.assertTrue(outcome["ok"], "独立重新组合应该成立：%s" % (outcome.get("conflicts") or outcome.get("error"),))
        self.assertEqual(outcome["composition"]["contentDigest"], manifest["composition"]["contentDigest"],
                         "独立重新组合的内容摘要应该等于权威清单里的")

    def _protocol_state(self):
        """重放前后必须一字不差的持久状态：权威清单、事务日志、请求记录、修订、候选、对象清单、运行目录文件字节。"""
        root = self.run / ".main-gen" / "hot3"
        rows = {str(p.relative_to(root)): p.read_bytes() for folder in ("tx", "requests", "revs", "candidates")
                if (root / folder).is_dir() for p in sorted((root / folder).rglob("*")) if p.is_file()}
        rows["store.json"] = (root / "store.json").read_bytes()
        objects = sorted(str(p.relative_to(root / "objects")) for p in (root / "objects").rglob("*") if p.is_file()) \
            if (root / "objects").is_dir() else []
        files = {p.name: p.read_bytes() for p in sorted(self.run.iterdir()) if p.is_file()}
        return rows, objects, files

    def _root_refs(self):
        """回收口径的根集：权威清单＋盘上全部修订＋未决事务引用的对象摘要（终态日志与请求记录不钉住对象）。"""
        store, manifest = hot3.Store(self.run), self.store()
        refs = hot3.object_refs(manifest)
        for path in sorted((store.root / "revs").rglob("*.json")):
            refs |= hot3.object_refs(store.read_json(path) or {})
        for tx_id in manifest.get("pending") or []:
            refs |= hot3.object_refs(store.read_tx(tx_id) or {})
        return refs

    def _repro(self, seed, ops, m, exc):
        path = self.base / ("repro-%d.json" % seed)
        try:
            actual = self.store()
        except Exception as inner:   # noqa: BLE001 - 留证：清单读不出也要把错误记下来
            actual = {"error": repr(inner)}
        doc = {"seed": seed, "failedStep": self.step, "steps": ops, "error": traceback.format_exc(),
               "expected": m.snapshot(), "actual": actual, "manifestDiff": self._diff(m),
               "runtimeFiles": {p.name: _sha(p.read_bytes()) for p in sorted(self.run.iterdir()) if p.is_file()}}
        path.write_text(json.dumps(doc, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
        return path

    # ---------- 动作 ----------
    def _plan_deploy(self, op, rng):
        """给一次发布抽参数（工作树、行槽位改动、turn-stats.js 的删改、依赖、--expect-revision），按新内容写出工作树文件；
        返回参考模型的计划与命令行。"""
        m = self.m
        live = self._live()
        fresh = [tree for tree in live if tree["task"] not in m.tasks]
        tree = rng.choice(fresh) if fresh and rng.random() < 0.4 else rng.choice(live)
        slots = dict(tree["slots"])
        for i in range(SLOTS):
            roll = rng.random()
            if roll < 0.2:
                slots.pop(i, None)
            elif roll < 0.5:
                slots[i] = rng.randrange(1, 40)
        ts = tree["ts"]
        roll = rng.random()
        if roll < 0.04:
            ts = None if ts is not None else TS_BASE
        elif roll < 0.07:
            ts = b"var TS = %d;\n" % rng.randrange(2, 80)
        self._set_worktree(tree, slots, ts)
        dep = None
        registered = [other for other in self.trees if other["task"] in m.tasks and other is not tree]
        if registered and rng.random() < 0.15:
            dep = rng.choice(registered)
        op.update(tree=tree["name"], slots=dict(slots), ts=(ts.decode("utf-8") if ts is not None else None),
                  depends=dep["name"] if dep else None)
        task = m.tasks.get(tree["task"])
        cur = task["rev"] if task else None
        dep_sym = m.tasks[dep["task"]]["rev"] if dep else None
        delta = {}
        if tree["py"] != tree["fork_py"]:
            delta["zusage.py"] = ("modify", tree["fork_py"], tree["py"])
        if tree["ts"] != tree["fork_ts"]:
            delta["turn-stats.js"] = ("delete", tree["fork_ts"], None) if ts is None else ("modify", tree["fork_ts"], ts)
        sym = m.rev(tree["task"], tree["fork_sha"], delta, {dep["task"]: dep_sym} if dep and dep_sym else {}, self.upstream) \
            if delta else None
        expect = None
        if rng.random() < 0.08:
            expect = m.show(cur) if cur is not None and rng.random() < 0.5 else "r" + "0" * 16
        op["expectRevision"] = None if expect is None else ("bogus" if expect == "r" + "0" * 16 else "current")
        if dep and dep_sym is None:
            plan = ("block", "BLOCKED_DEPENDENCY")
        elif expect is not None and expect != m.show(cur):
            plan = ("block", "STALE")
        elif task and task["state"] == "active" and cur is not None and (sym.fork if sym else tree["fork_sha"]) != cur.fork \
                and self._fork_moved(cur, tree["task"], sym):
            plan = ("block", "FORK_MOVED")
        elif sym is None and cur is None:
            plan = ("ok", "NO_CHANGE")
        else:
            plan = ("commit", "deploy", {tree["task"]: {"rev": sym, "previous": cur, "state": "active"}})
        argv = ["--reason", "w"]
        if dep:
            argv += ["--depends", self._label(dep)]
        if expect is not None:
            argv += ["--expect-revision", expect]
        return plan, tree, argv

    def _op_deploy(self, op, rng, step, light):
        """发布（首次部署／同任务再发一版／引入或去掉依赖／还原到分叉点即贡献退栈）。注入外部字节那一步带着
        self._want_commit：最多重抽 4 次，尽量挑一次模型认为会走到事务的发布，外部字节才会真正被读到集拦下。"""
        for attempt in range(4 if self._want_commit else 1):
            plan, tree, argv = self._plan_deploy(op, rng)
            if plan[0] == "commit" and self.m.check(plan[1], plan[2]) is None:
                break
        op["draws"] = attempt + 1
        code, report, out = self._write_op(op, tree["path"], argv)
        self._settle(op, plan, code, report, out)

    def _fork_moved(self, prior, task_id, sym):
        """规格 §2.3：分叉点移动后，只有证明「上一版加过的每一行，候选组合里都还在」才按新候选走；证明不了
        （FORK_MOVED）本任务的贡献保持现状、没有写入。候选本身合不成则返回 False，让正常路径去报它的冲突。"""
        candidate = dict(self.m.vector)
        if sym is None:
            candidate.pop(task_id, None)
        else:
            candidate[task_id] = sym
        content = self.m.compose(candidate)
        if content is None:
            return False
        for name, (_op, base, new) in prior.delta.items():
            data = content.get(name)
            have = set() if data is None else {line.strip().decode("utf-8", "replace") for line in data.splitlines()}
            if _op != "delete" and any(line not in have for line in _added_lines(base, new)):
                return True
        return False

    def _vector_plan(self, kind, tree, to, with_dependents):
        """回滚／停用／恢复的参考模型计划。返回 (plan, to 参数)。"""
        m = self.m
        task_id = tree["task"]
        task = m.tasks[task_id]
        ref = self._label(tree)
        if kind == "rollback":
            if task["state"] != "active":
                return ("block", "ABORTED"), to
            target = None
            if to in (None, "older"):     # 不点名 --to：退到激活历史里更老的最近一个
                older = m.older(task)
                if not older:
                    return ("block", "NO_PREVIOUS"), None
                target = older[0]
            elif to == "bogus":
                return ("block", "CORRUPT"), "r" + "0" * 16
            elif to is not None:
                target = m.by_id.get(to)
                if target is None or target.task != task_id:
                    return ("block", "CORRUPT"), to
            if target is task["rev"]:
                return ("ok", "EQUIVALENT"), to
            change = {task_id: {"rev": target, "previous": task["rev"], "state": "active"}}
            chain = m.dependents(task_id, task["rev"])
            if chain and not with_dependents:
                return ("block", "BLOCKED_DEPENDENCY"), to
            for other in chain:
                back = m.joint_target(other, change)
                if back is None:
                    return ("block", "BLOCKED_DEPENDENCY"), to
                change[other] = {"rev": back, "previous": m.tasks[other]["rev"], "state": "active"}
            return ("commit", "rollback", change), to if to not in (None, "older") else None
        if kind == "suspend":
            if task["state"] != "active":
                return ("ok", "EQUIVALENT"), None
            change = {task_id: {"rev": task["rev"], "previous": task["previous"], "state": "suspended"}}
            chain = m.dependents(task_id, task["rev"]) if task["rev"] else []
            if chain and not with_dependents:
                return ("block", "BLOCKED_DEPENDENCY"), None
            for other in chain:
                row = m.tasks[other]
                change[other] = {"rev": row["rev"], "previous": row["previous"], "state": "suspended"}
            return ("commit", "suspend", change), None
        if task["state"] == "active":
            return ("ok", "EQUIVALENT"), None
        return ("commit", "resume", {task_id: {"rev": task["rev"], "previous": task["previous"], "state": "active"}}), None

    def _op_vector(self, op, rng, step, light, kind):
        m = self.m
        registered = [tree for tree in self.trees if tree["task"] in m.tasks]
        if kind == "rollback" and rng.random() < 0.06:
            fresh = [tree for tree in self._live() if tree["task"] not in m.tasks]
            if fresh:
                tree = rng.choice(fresh)
                op.update(tree=tree["name"], unregistered=True)
                code, report, out = self._write_op(op, tree["path"], ["--rollback", "self", "--reason", "w"])
                self._settle(op, ("block", "UNREGISTERED"), code, report, out)
                return
        tree = rng.choice(registered)
        ref, tool = self._ref(rng, tree)
        to = None
        if kind == "rollback":
            task = m.tasks[tree["task"]]
            roll = rng.random()
            if roll < 0.15:
                to = "older"
            elif roll < 0.2:
                to = "bogus"
            elif roll < 0.3 and task["history"]:
                to = rng.choice(task["history"]).rev_id
        with_dependents = rng.random() < 0.3
        plan, to_arg = self._vector_plan(kind, tree, to, with_dependents)
        op.update(tree=tree["name"], refKind="self" if ref == "self" else ("label" if ref == tree["name"] else "short"),
                  to=("rev" if to not in (None, "older", "bogus") else to), withDependents=with_dependents)
        argv = ["--" + kind, ref, "--reason", "w"]
        if to_arg is not None:
            argv += ["--to", to_arg]
        if with_dependents and kind != "resume":   # --with-dependents 只配撤销／停用
            argv += ["--with-dependents"]
        code, report, out = self._write_op(op, tool, argv)
        self._settle(op, plan, code, report, out)

    def _op_rollback(self, op, rng, step, light):
        self._op_vector(op, rng, step, light, "rollback")

    def _op_suspend(self, op, rng, step, light):
        self._op_vector(op, rng, step, light, "suspend")

    def _op_resume(self, op, rng, step, light):
        self._op_vector(op, rng, step, light, "resume")

    def _op_undo(self, op, rng, step, light):
        """紧急回到上一可信组合：按「当前任务 ∪ 可信组合里的任务」重算整个向量。"""
        m = self.m
        if not m.trusted:
            plan = ("block", "NO_PREVIOUS")
        else:
            good = m.trusted[-1]
            change = {}
            for task_id in sorted(set(m.tasks) | set(good["tasks"])):
                row = m.tasks[task_id]
                if task_id in good["tasks"]:
                    change[task_id] = {"rev": good["tasks"][task_id], "previous": row["rev"], "state": "active"}
                elif row["state"] == "active":
                    change[task_id] = {"rev": row["rev"], "previous": row["previous"], "state": "suspended"}
            plan = ("commit", "undo", change)
        op.update(generation=m.trusted[-1]["generation"] if m.trusted else None)
        code, report, out = self._write_op(op, self._tool(rng), ["--undo-last", "--reason", "w"])
        self._settle(op, plan, code, report, out)

    def _op_duplicate(self, op, rng, step, light):
        """重复提交同一个 --request-id：已提交的请求重放原始结果，持久状态一字不差（不变量 8）；
        同一号换了业务参数（--with-dependents）是另一个请求：REQUEST_ID_CONFLICT、无写入。"""
        request = rng.choice(self._replayable())
        argv = list(request["argv"])
        conflict = request["operation"] in ("rollback", "suspend") and rng.random() < 0.25
        if conflict:
            argv = (argv + ["--with-dependents"]) if "--with-dependents" not in argv \
                else [arg for arg in argv if arg != "--with-dependents"]
        op.update(conflict=conflict, request=argv[-1])
        before = self._protocol_state()
        code, report, out = self.run_json(request["tool"], argv)
        self.outcomes.append(report.get("outcome"))
        if conflict:
            self.assertEqual((code, report.get("outcome")), (1, "REQUEST_ID_CONFLICT"),
                             "同一个 --request-id 换了参数应该是 REQUEST_ID_CONFLICT：%s" % out)
        else:
            # 紧急回退自己弹掉了最后一层可信栈也没关系：重放判定先于「可信栈空不空」的前置条件（写作时它先判栈空，
            # 同号重试得到 NO_PREVIOUS；test_undo_last_replay_* 盯着这条）
            self.assertTrue(report.get("replayed"), "重复的 --request-id 应该重放原始结果：%s" % out)
            self.assertEqual(report.get("outcome"), request["outcome"], out)
            self.assertEqual((report.get("tx") or {}).get("txId"), request["tx"], "应该返回原始事务号")
        self.assertEqual(self._protocol_state(), before,
                         "重复请求不改 generation、向量摘要、head、历史、可信栈、有效修订、运行文件与请求记录")

    def _op_update_baseline(self, op, rng, step, light):
        """主干前进（只改上游行 U），再让 0–2 棵活着的工作树合入主干：分叉点移动（规格 §2.3）。"""
        self.upstream += 1
        new_main = _slot_file(self.upstream, {})
        if light:
            tree = dict(self.mem.trees[self.mem.main])
            tree["zusage.py"] = new_main
            self.mem.main = self.mem.commit(tree, [self.mem.main])
        else:
            _write(self.repo, "zusage.py", new_main)
            self._git(self.repo, "add", "zusage.py")
            self._git(self.repo, "commit", "-q", "-m", "upstream %d" % self.upstream)
        self.main_py = new_main
        live = self._live()
        rng.shuffle(live)
        moved = []
        for tree in live[:rng.choice((0, 1, 1, 2))]:
            self._move_fork(tree, new_main, light)
            moved.append(tree["name"])
        op.update(upstream=self.upstream, moved=moved)

    def _move_fork(self, tree, new_main, light):
        """把工作树的分叉点挪到主干顶：先提交工作树里的改动再合入主干。合并结果必须等于模型的逐行合并。"""
        expected = _merge3(tree["fork_py"], tree["py"], new_main)
        self.assertIsNotNone(expected, "测试侧：主干只改上游行，工作树的改动应该合得进去")
        if light:
            old = self.mem.heads[self.mem._key(tree["path"])]
            files = dict(self.mem.trees[old], **{"zusage.py": expected})
            if tree["ts"] is None:
                files.pop("turn-stats.js", None)
            self.mem.heads[self.mem._key(tree["path"])] = self.mem.commit(files, [old, self.mem.main])
            fork = self.mem.main
        else:
            who = ("-c", "user.email=t@example.com", "-c", "user.name=T")
            self._git(tree["path"], "add", "-A", "--", *PY_FILES)
            self._git(tree["path"], *who, "commit", "-q", "--allow-empty", "-m", "task")
            self._git(tree["path"], *who, "merge", "-q", "--no-edit", "main")
            self.assertEqual((tree["path"] / "zusage.py").read_bytes(), expected, "测试侧：真 git 的合并结果应该等于模型的逐行合并")
            fork = self._git(tree["path"], "merge-base", "main", "HEAD")
        tree.update(fork_sha=fork, fork_py=new_main)
        self._set_worktree(tree, tree["slots"], tree["ts"])

    def _op_remove_worktree(self, op, rng, step, light):
        """删除工作树：已发布的组合不受影响；之后点名这个任务用任务短号。"""
        live = self._live()
        if len(live) <= 2:
            op["skipped"] = "只剩两棵工作树"
            return
        registered = [tree for tree in live if tree["task"] in self.m.tasks]
        tree = rng.choice(registered or live)
        self._git(self.repo, "worktree", "remove", "--force", str(tree["path"]))
        tree["live"] = False
        op["tree"] = tree["name"]

    def _op_gc(self, op, rng, step, light):
        """两步回收：--gc 写计划；把时钟拨过宽限期再 --gc --gc-apply。回收不改变活动组合，只删根集之外的对象。"""
        code, report, out = self.run_json(self._tool(rng), ["--gc"])
        self.outcomes.append(report.get("outcome"))
        self.assertEqual((code, report.get("outcome")), (0, "NO_CHANGE"), "--gc 只写回收计划：%s" % out)
        self.assertEqual(self._diff(self.m), [], "写回收计划不该动权威清单与运行目录")
        with mock.patch.object(hot3, "time", _Clock(time, hot3.DEFAULT_GC_GRACE_S + 60)):
            code, report, out = self.run_json(self._tool(rng), ["--gc", "--gc-apply"])
        self.outcomes.append(report.get("outcome"))
        self.assertEqual(code, 0, out)
        self.assertIn(report.get("outcome"), ("ACTIVE", "NO_CHANGE"), out)
        deleted = [row["sha"] for row in report["recovery"]["deleted"]]
        op["deleted"] = len(deleted)
        self.assertFalse(set(deleted) & self._root_refs(), "回收不该删掉权威清单、修订或未决事务还引用的对象")

    def _op_recover(self, op, rng, step, light):
        """不变量 11：没有未决事务时 --recover 无事可做；连跑两次结果一致、持久状态一字不差。"""
        before = self._protocol_state()
        for _ in range(2):
            code, report, out = self.run_json(self._tool(rng), ["--recover"])
            self.outcomes.append(report.get("outcome"))
            self.assertEqual((code, report.get("outcome")), (0, "ACTIVE"), "没有未决事务时 --recover 应该无事可做：%s" % out)
        self.assertEqual(self._protocol_state(), before, "--recover 重复执行不该改任何持久状态")

    def _op_inject_failure(self, op, rng, step, light):
        """运行目录里放外部字节：下一次部署应该 EXTERNAL_WRITE、无写入；还原后一切照旧。"""
        m = self.m
        name = rng.choice([n for n in PY_FILES if m.content[n] is not None])
        foreign = PY_BASE if name == "zusage.py" else b"var TS = 999;\n"
        keep = (self.run / name).read_bytes()
        _write(self.run, name, foreign)
        self.drift = name
        op["file"] = name
        try:
            if self._live():
                inner = {"op": "deploy"}   # 下一次部署
                op["inner"] = inner
                self._want_commit = True
                try:
                    self._op_deploy(inner, rng, step, light)
                finally:
                    self._want_commit = False
        finally:
            _write(self.run, name, keep)
            self.drift = None

    # ---------- 用例 ----------
    def _light(self, seeds):
        for seed in seeds:
            self.setUp()
            self._walk(seed, STEPS, light=True)

    def test_light_state_machine_seeds_0_to_4(self):
        self._light(range(0, SEEDS, 4))

    def test_light_state_machine_seeds_1_to_5(self):
        self._light(range(1, SEEDS, 4))

    def test_light_state_machine_seeds_2_to_6(self):
        self._light(range(2, SEEDS, 4))

    def test_light_state_machine_seeds_3_to_7(self):
        self._light(range(3, SEEDS, 4))

    def test_revision_identity_survives_an_unrelated_move_of_main(self):
        """规格 §1：修订号是内容身份——同一内容重复冻结得到同一个修订；冻结时刻与冻结序号不进身份。主干上别人提交了
        一个与本任务无关的改动之后，本树相对分叉点的增量一个字节都没变，再发同一份内容应该还是同一个修订号、
        激活历史不多出一条。"""
        self.adopt(self.repo)
        a = self.wt("id-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 41"))
        code, _report, out = self.run_json(a, ["--reason", "first", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        first = self.store()["tasks"][self.task_id(a)]["rev"]
        _write(self.repo, "turn-stats.js", b"var TS = 77;\n")   # 主干前进：与本任务无关
        self._git(self.repo, "add", "turn-stats.js")
        self._git(self.repo, "commit", "-q", "-m", "unrelated")
        code, _report, out = self.run_json(a, ["--reason", "again", "--files", "zusage.py"])
        self.assertEqual(code, 0, out)
        row = self.store()["tasks"][self.task_id(a)]
        self.assertEqual(row["rev"], first, "同一份增量再冻结：主干前进不改变任务相对分叉点的内容，修订号不该变")
        self.assertEqual([h["rev"] for h in row["history"]], [first], "内容没变：激活历史不该多出一条同内容的修订")

    def test_undo_last_replays_its_committed_request_even_when_the_trusted_stack_is_now_empty(self):
        """规格 §3.0／§3 第 3 步：带 --request-id 的请求在锁内先做权威判定，已经提交过就带着原始结果返回（replayed），
        不重新执行、不改任何持久状态。一次紧急回退会把可信栈的最后一层弹掉；之后客户端因为没收到回执而重发同一个
        --request-id，应该拿回那次已提交的结果，而不是被告知「还没有可退回的可信组合」。"""
        self.adopt(self.repo)
        a = self.wt("undo-a")
        _write(a, "zusage.py", PY_BASE.replace(b"OMEGA = 1", b"OMEGA = 43"))
        code, _report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        code, first, out = self.run_json(a, ["--undo-last", "--reason", "u", "--request-id", "undo-once"])
        self.assertEqual(code, 3, out)
        self.assertFalse(first["replayed"])
        self.assertEqual(self.store()["trusted"], [], "这次紧急回退弹掉了仅有的一层")
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        code, again, out = self.run_json(a, ["--undo-last", "--reason", "u", "--request-id", "undo-once"])
        self.assertTrue(again.get("replayed"), "同一个 --request-id 的紧急回退已提交过：应该重放原始结果，而不是 NO_PREVIOUS：%s" % out)
        self.assertEqual(again.get("outcome"), first["outcome"], out)
        self.assertEqual(again["tx"]["txId"], first["tx"]["txId"], "应该返回原始事务号")
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE, "重放不再次执行")

    def test_real_git_state_machine_seed_0(self):
        self._walk(0, STEPS, light=False)

    def test_real_git_state_machine_seed_1(self):
        self._walk(1, STEPS, light=False)

    def test_real_git_state_machine_more_seeds(self):
        for seed in range(2, REAL_SEEDS):   # 缺省不跑；ZU_HOT3_R2_STRESS=1 时补到 6 个种子
            self.setUp()
            self._walk(seed, STEPS, light=False)


if __name__ == "__main__":
    unittest.main()
