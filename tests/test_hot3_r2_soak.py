# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：长时间稳定性（浸泡）——在隔离的临时环境里循环做操作，查资源泄漏与状态漂移。

每个用例是一个循环。轮数只在模块顶上定义一次：默认档整份文件单独跑不超过 8 分钟，ZU_HOT3_R2_STRESS=1 才跑满
/goal 要求的轮数。循环里按参考模型逐步核对运行内容，隔几轮核验简报第 3 节的不变量；循环之后一律过共用的
assertClean()：孤儿进程、残留锁与临时文件、永久未决、丢失或重复的事务日志、无效请求记录、损坏快照、
不可达对象增长、运行内容偏离权威清单、进程内存与文件句柄。
夹具沿用 tests/test_hot3.py（真实 Git 仓库与工作树、临时运行目录）；不连真实的 ZCode。
"""
import gc
import json
import os
import random
import shutil
import subprocess
import sys
import time
import tracemalloc
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import (DOMAIN_GIT, HARNESS, PY_BASE, Hot3Fixture, _write, deploy_hot, hot3,  # noqa: E402
                             real_node)
from tests.helpers.py_test_support import node_env  # noqa: E402

try:
    import resource
except ImportError:   # Windows 没有 resource：内存那一项跳过
    resource = None

STRESS = os.environ.get("ZU_HOT3_R2_STRESS") == "1"


def _rounds(default, stress):
    """默认档与压力档的轮数只在这里取一次。"""
    return stress if STRESS else default


UPDATES = _rounds(25, 100)             # 循环 1：连续任务更新
VECTOR_OPS = _rounds(30, 100)          # 循环 2：rollback／resume／suspend 混合
REPLAYS = _rounds(30, 100)             # 循环 3：相同 --request-id 重放
CONCURRENT = _rounds((5, 2), (10, 5))  # 循环 4：(worktree 数, 轮数)，真子进程并发
GC_ROUNDS = _rounds(15, 50)            # 循环 5：GC 与部署交错
RECOVERIES = _rounds(12, 50)           # 循环 6：失败恢复
DOMAIN_SWAPS = _rounds(20, 100)        # 循环 7：主进程业务域热替换（尽力）
PY_SWITCHES = _rounds(15, 50)          # 循环 8：常驻 Python 换新（尽力）
CHECK_EVERY = 5                        # 每隔几轮核验一次简报第 3 节的不变量
TRACED_GROWTH_LIMIT_MB = 16            # 进程内循环前后 Python 堆（tracemalloc）的增长上限（实测见 NOTES.md）
TRACED_TAIL_LIMIT_MB = 4                # 第一个检查点之后的 Python 堆增长上限（第一个检查点之前是一次性的预热）
RSS_GROWTH_LIMIT_MB = 64                # 进程内循环前后常驻内存的增长上限
FD_SLACK = 8                           # 进程内循环前后文件句柄数的容差
NODE_RSS_GROWTH_LIMIT_MB = 128         # 真监督核循环前后 RSS 的增长上限
NODE_FD_SLACK = 16                     # 真监督核循环前后句柄数的容差
RECEIPT_KEEP = 64                      # 监督核每组保留的回执数（main-supervisor.cjs 的 RECEIPT_KEEP）
BOOT_FILE = "inject" + "-main.cjs"     # 引导层文件（冷文件）

RACER = r"""
import importlib.util, pathlib, sys, time
run, tree, files, reason, wait = sys.argv[1:6]
node = sys.argv[6] if len(sys.argv) > 6 else None   # PATH 上没有 node 的机器：经 --node 指过去（每日巡检 2026-12-31）
path = pathlib.Path(tree) / "scripts" / "deploy_hot.py"
spec = importlib.util.spec_from_file_location("soak_racer", str(path))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
t0 = time.time()
code = tool.main(["--runtime", run, "--wait", wait, "--reason", reason, "--files", files, *(["--node", node] if node else [])],
                 run_dir=pathlib.Path(run),
                 check=lambda p, n, node="node": (True, ""),
                 evidence=lambda n, p: (False, "soak: no renderer channel"), pids=lambda: None)
print("SOAK_SPAN %.3f %.3f" % (t0, time.time()), flush=True)
print("SOAK_EXIT %d" % code, flush=True)
sys.exit(code)
"""

# 常驻 Python 的替身内核：起进程即写自己的 ready 记录（实例 nonce、入口加载摘要），清掉进程已不在的旧记录，
# 读标准输入直到被关（常驻泵换新时关标准输入即请求退出），退出时摘掉自己的记录。
TOY_RESIDENT = b'''"""soak: toy resident kernel standing in for `zusage.py serve`."""
import hashlib
import json
import os
import secrets
import sys
import time

VERSION = 0
ENTRY = "zusage.py"


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    folder = os.path.join(here, ".main-gen", "py-ready")
    os.makedirs(folder, exist_ok=True)
    for name in sorted(os.listdir(folder)):
        if not name.endswith(".json"):
            continue
        try:
            pid = int(name.split("-")[0])
        except ValueError:
            continue
        if pid != os.getpid() and not _alive(pid):
            try:
                os.unlink(os.path.join(folder, name))
            except OSError:
                pass
    nonce = secrets.token_hex(8)
    with open(os.path.join(here, ENTRY), "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    mine = os.path.join(folder, "%d-%s.json" % (os.getpid(), nonce))
    with open(mine, "w", encoding="utf-8") as handle:
        json.dump({"schema": 1, "proto": 1, "pid": os.getpid(), "nonce": nonce, "entry": ENTRY, "at": time.time(),
                   "files": {ENTRY: digest}, "perf": False}, handle)
    try:
        for _line in sys.stdin:
            pass
    finally:
        try:
            os.unlink(mine)
        except OSError:
            pass


main()
'''


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


def _junk(k):
    """能通过语法检查、但没有任何记录引用的「垃圾」字节。"""
    return ("var G%d = 1;\n" % k).encode() * 64


class SoakCase(Hot3Fixture):
    """浸泡用例的公共部分：子进程登记与回收、简报第 3 节的不变量、循环前后的足迹、共用的 assertClean()。"""

    def setUp(self):
        super().setUp()
        self.procs = []
        self.expect = {}   # 运行目录里应当逐字节等于这些内容的文件（各用例的参考模型给出）
        self._traced = []  # 每个检查点之后 Python 堆的大小：一路单调上涨就是泄漏

    # ---- 子进程：登记、回收 ----
    def _spawn(self, args, **kw):
        kw.setdefault("stdin", subprocess.DEVNULL)
        kw.setdefault("stdout", subprocess.PIPE)
        kw.setdefault("stderr", subprocess.STDOUT)
        kw.setdefault("encoding", "utf-8")
        kw.setdefault("errors", "replace")
        proc = subprocess.Popen(args, creationflags=deploy_hot._NO_WINDOW, **kw)
        self.procs.append(proc)
        return proc

    def _reap(self):
        """本用例起过的子进程全部回收：还活着的先 kill 再 wait，退出前不留孤儿。"""
        for proc in self.procs:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=20)
            for stream in (proc.stdin, proc.stdout, proc.stderr):   # 管道读端不关就是测试进程自己的句柄泄漏
                if stream is not None and not stream.closed:
                    stream.close()
        self.procs = []

    def _gather(self, procs, timeout=180):
        outs = []
        try:
            for proc in procs:
                outs.append(proc.communicate(timeout=timeout)[0])
        finally:
            for proc in procs:
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()
        return outs

    # ---- 足迹 ----
    @staticmethod
    def _rss():
        """此刻的常驻内存（字节）。峰值（ru_maxrss）只升不降，早先某次的尖峰会盖住之后的增长，所以先取此刻的值：
        Linux 读 /proc/self/statm，macOS 问 ps；都取不到才退回峰值（macOS 的 ru_maxrss 是字节，Linux 是 KB）。"""
        try:
            with open("/proc/self/statm", "rb") as handle:
                return int(handle.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
        except (OSError, ValueError, IndexError):
            pass
        if sys.platform == "darwin":
            proc = subprocess.run(["ps", "-o", "rss=", "-p", str(os.getpid())], capture_output=True, encoding="utf-8",
                                  errors="replace", timeout=20, creationflags=deploy_hot._NO_WINDOW)
            try:
                return int(proc.stdout.strip()) * 1024
            except ValueError:
                pass
        if resource is None:
            return None
        peak = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        return peak * 1024 if sys.platform == "linux" else peak

    @staticmethod
    def _fds():
        return len(os.listdir("/dev/fd")) if os.path.isdir("/dev/fd") else None

    def _top_names(self):
        return {p.name for p in self.run.iterdir() if not p.name.startswith(".pre-")}

    def _mark(self):
        """循环开始前的足迹：常驻内存、Python 堆（tracemalloc）、文件句柄、运行目录顶层文件名。"""
        gc.collect()
        tracemalloc.start()
        return {"rss": self._rss(), "fds": self._fds(), "top": self._top_names(), "traced": tracemalloc.get_traced_memory()[0]}

    def _json(self, argv, **kw):
        return self.run_json(self.repo, argv, **kw)

    @staticmethod
    def _tid(tree):
        """任务号：首次发布之前私有 gitdir 里还没有 UUID，先登记（与首次部署同一把原子创建）再取。"""
        return hot3.task_identity(tree, create=True)["taskId"]

    def _task_states(self):
        return {t: (row.get("state"), row.get("rev")) for t, row in self.store()["tasks"].items()}

    def _others_unchanged(self, before, subject, where):
        after = self._task_states()
        for task_id, state in before.items():
            if task_id != subject:
                self.assertEqual(after.get(task_id), state, "第 %s 步：没被点名的任务 %s 不该变" % (where, task_id[:8]))

    def _age_for_gc(self, age=7200):
        """把回收计划与全部对象的修改时刻拨旧（等价于「计划写完、宽限期已过」）。macOS 的 /var 是 /private/var 的
        符号链接：统一经 realpath 取真路径再改，两种拼写改的是同一个文件。"""
        root = os.path.realpath(str(self.run / ".main-gen" / "hot3"))
        old = time.time() - age
        plan_path = Path(root) / hot3.GC_PLAN
        plan = json.loads(plan_path.read_text(encoding="utf-8"))
        plan["objects"] = {sha: old for sha in (plan.get("objects") or {})}
        plan_path.write_text(json.dumps(plan), encoding="utf-8")
        for path in Path(root, "objects").rglob("*"):
            if path.is_file():
                os.utime(str(path), (old, old))

    # ---- 简报第 3 节的不变量 ----
    def _assert_invariants(self, where):
        store = hot3.Store(self.run)
        manifest = store.load()   # 1 权威清单可解析
        self.assertIsNotNone(manifest, where)
        comp = manifest["composition"]
        for task_id, row in manifest["tasks"].items():   # 2 活动向量合法
            if row.get("state") == "active" and row.get("rev"):
                self.assertEqual(comp["tasks"].get(task_id), row["rev"], "%s：活动任务的修订应等于组合里的修订（%s）" % (where, task_id[:8]))
            elif row.get("state") != "active":
                self.assertNotIn(task_id, comp["tasks"], "%s：非活动任务不该在组合里（%s）" % (where, task_id[:8]))
        for name, entry in comp["files"].items():   # 3 文件摘要一致（被任务删除的基线文件留盘，另算）
            if entry.get("deleted"):
                continue
            self.assertEqual(hot3.disk_digest(self.run / name), entry.get("sha"), "%s：%s 的磁盘字节应等于活动组合" % (where, name))
        for name, data in self.expect.items():   # 4 任务贡献不丢失：与参考模型逐字节一致
            self.assertEqual((self.run / name).read_bytes(), data, "%s：%s 应等于参考模型" % (where, name))
        for task_id, rev in comp["tasks"].items():   # 6 依赖关系满足
            for dep_task, dep_rev in (store.read_rev(task_id, rev).get("depends") or {}).items():
                self.assertEqual(comp["tasks"].get(dep_task), dep_rev, "%s：%s 依赖的 %s 活动修订应是它要的那个" % (where, task_id[:8], dep_task[:8]))
        for sha in hot3.object_refs(manifest):   # 9 活动对象可达
            self.assertTrue(store.has(sha), "%s：清单引用的对象 %s 应在对象库" % (where, sha[:12]))
        revs = {t: store.read_rev(t, r) for t, r in comp["tasks"].items()}
        outcome = hot3.compose(store, deploy_hot, manifest["baseline"], hot3.ordered_revs(revs, deploy_hot, self.repo), tool_dir=self.repo,
                               registry={}, runtime_dir=None, check_syntax=False)   # 12 独立重新组合
        self.assertTrue(outcome["ok"], "%s：独立重新组合应成立：%s" % (where, outcome.get("conflicts")))
        self.assertEqual(outcome["composition"]["contentDigest"], comp["contentDigest"], "%s：独立重新组合的内容摘要应等于清单里的" % where)
        self.assertEqual(outcome["composition"]["vectorDigest"], comp["vectorDigest"], "%s：独立重新组合的向量摘要应等于清单里的" % where)
        gc.collect()
        self._traced.append(tracemalloc.get_traced_memory()[0])

    def _locks_free(self, where):
        for path in (deploy_hot.deploy_lock_path(self.run), deploy_hot._legacy_deploy_lock_path(self.run),
                     self.run / "plugin-runtime.lock"):
            try:
                with deploy_hot.file_lock(path, timeout=0.5):
                    pass
            except deploy_hot.FileLockBusy as exc:
                self.fail("%s：锁应能立即取得（没有残留的持有者）：%s" % (where, exc))

    # ---- 每个循环结束后的统一检查 ----
    def assertClean(self, label, mark):
        where = "「%s」循环之后" % label
        gc.collect()   # 内存与句柄先量：后面的检查自己也要分配
        foot = {"rss": self._rss(), "fds": self._fds(), "traced": tracemalloc.get_traced_memory()[0]}
        tracemalloc.stop()
        alive = [proc.pid for proc in self.procs if proc.poll() is None]   # 孤儿进程
        self.assertEqual(alive, [], where + "本用例起过的子进程应全部退出，还活着：" + str(alive))
        self._locks_free(where)   # 残留锁
        tmp = sorted(str(p.relative_to(self.run)) for p in self.run.rglob("*") if p.is_file() and p.name.endswith(".tmp"))
        strays = sorted(p.name for p in self.run.iterdir() if p.name.startswith(".") and not p.name.startswith(".pre-")
                        and p.name not in (".main-gen", ".DS_Store"))
        self.assertEqual((tmp, strays), ([], []), where + "运行目录里不应残留临时文件")
        new_files = sorted(self._top_names() - mark["top"] - {"plugin-runtime.lock"})
        self.assertEqual(new_files, [], where + "运行目录顶层不应多出文件")
        store = hot3.Store(self.run)
        root = store.root
        manifest = self.store()
        self.assertEqual(manifest["pending"], [], where + "不应有未决事务")   # 永久 pending
        code, report, out = self._json(["--recover", "--dry-run"])
        self.assertEqual((code, report["recovery"]), (0, {"txs": [], "pending": []}), out)
        ids = []   # 丢失或重复的事务日志
        for path in sorted((root / "tx").glob("*.json")):
            row = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(row.get("txId"), path.stem, where + "事务日志的内容与文件名应是同一个事务号")
            ids.append(row["txId"])
        self.assertEqual(len(ids), len(set(ids)), where + "事务日志里的事务号应互不重复")
        self.assertLessEqual(len(ids), hot3.TX_KEEP + hot3.TX_PRUNE_SLACK, where + "终态事务日志的份数应有界")
        if manifest.get("head"):
            self.assertIsNotNone(store.read_tx(manifest["head"]), where + "head 指向的事务日志应存在")
        for path in sorted((root / "requests").glob("*.json")):   # 无效请求记录
            row = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(row.get("requestKey"), path.stem, where + "请求记录的 requestKey 应与文件名一致")
        code, report, out = self._json(["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], where + "快照不应损坏：" + out)
        self.assertEqual([d for d in report["recovery"]["drift"] if not d.get("orphan")], [], where + "运行内容不应偏离权威清单")
        code, _report, out = self._json(["--gc"])   # 完整回收一次：写计划 → 拨旧 → 执行 → 再看
        self.assertEqual(code, 0, out)
        self._age_for_gc()
        code, _report, out = self._json(["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        code, report, out = self._json(["--gc", "--dry-run"])
        view = report["recovery"]
        self.assertLessEqual(view["garbageBytes"], view["totalBytes"] // 100,
                             where + "完整回收之后不可达对象应回落到接近 0：不可达 %d 个／%d 字节，对象库共 %d 字节" % (
                                 view["garbage"], view["garbageBytes"], view["totalBytes"]))
        code, report, out = self._json(["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], where + "完整回收之后可达对象仍应齐：" + out)
        self.assertLessEqual(len(list((root / "requests").glob("*.json"))), hot3.REQUEST_KEEP + 16, where + "请求记录的份数应有界")
        grown = (foot["traced"] - mark["traced"]) / 1048576.0
        self.assertLessEqual(grown, TRACED_GROWTH_LIMIT_MB, where + "Python 堆不应随循环增长：循环前 %.2f MiB → 循环后 %.2f MiB（增长 %.2f MiB，上限 %d MiB）"
                             % (mark["traced"] / 1048576.0, foot["traced"] / 1048576.0, grown, TRACED_GROWTH_LIMIT_MB))
        if len(self._traced) >= 4:   # 各检查点：预热之后不该一路单调上涨
            tail = (self._traced[-1] - self._traced[1]) / 1048576.0
            self.assertLessEqual(tail, TRACED_TAIL_LIMIT_MB, where + "Python 堆不应单调上涨：各检查点 %s MiB，第 2 个到最后一个涨了 %.2f MiB（上限 %d MiB）" % (
                " → ".join("%.2f" % (row / 1048576.0) for row in self._traced), tail, TRACED_TAIL_LIMIT_MB))
        if mark["rss"] is not None:   # 常驻内存
            grown = (foot["rss"] - mark["rss"]) / 1048576.0
            self.assertLessEqual(grown, RSS_GROWTH_LIMIT_MB, where + "常驻内存不应涨到离谱：循环前 %.1f MiB → 循环后 %.1f MiB（增长 %.1f MiB，上限 %d MiB）"
                                 % (mark["rss"] / 1048576.0, foot["rss"] / 1048576.0, grown, RSS_GROWTH_LIMIT_MB))
        if mark["fds"] is not None:   # 文件句柄
            self.assertLessEqual(foot["fds"], mark["fds"] + FD_SLACK, where + "文件句柄不应增长：循环前 %d → 循环后 %d" % (mark["fds"], foot["fds"]))


class Hot3SoakUpdateTests(SoakCase):
    def test_repeated_task_updates_keep_every_invariant(self):
        """循环 1 连续任务更新（默认 25 轮／压力 100 轮）：A 每轮给自己的任务发布一个新修订，B 隔轮交替发布。
        每一轮运行内容等于参考模型、没被点名的任务一字不动、代次只前进一代，每 5 轮核验简报第 3 节的不变量；
        循环之后修订链还走得通（点名回到第一版、再退就没有更老的），权威清单的体积不随轮数无限涨。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        task_a, task_b = self._tid(a), self._tid(b)
        mark = self._mark()
        omega, publishes, first_rev, sizes = 1, 0, None, {}
        for i in range(UPDATES):
            alpha = i + 2
            _write(a, "zusage.py", _alpha(alpha))
            before = self._task_states()
            code, report, out = self.run_json(a, ["--reason", "a%d" % i, "--files", "zusage.py"])
            self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
            publishes += 1
            self._others_unchanged(before, task_a, i)
            first_rev = first_rev or report["revision"]
            if i % 2 == 1:   # B：隔轮交替发布
                omega = i + 2
                _write(b, "zusage.py", _om(omega))
                before = self._task_states()
                code, report, out = self.run_json(b, ["--reason", "b%d" % i, "--files", "zusage.py"])
                self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
                publishes += 1
                self._others_unchanged(before, task_b, i)
            self.expect["zusage.py"] = _alpha(alpha).replace(b"OMEGA = 1", b"OMEGA = %d" % omega)
            self.assertEqual((self.run / "zusage.py").read_bytes(), self.expect["zusage.py"], "第 %d 轮：运行内容应等于参考模型" % i)
            self.assertEqual(self.store()["generation"], publishes, "第 %d 轮：每次发布只前进一代" % i)
            if (i + 1) % CHECK_EVERY == 0 or i + 1 == UPDATES // 2:
                sizes[i + 1] = (self.run / ".main-gen" / "hot3" / "store.json").stat().st_size
                self._assert_invariants("第 %d 轮" % (i + 1))
        row = self.store()["tasks"][task_a]
        self.assertLessEqual(len(row.get("history") or []), hot3.HISTORY_KEEP, "激活历史应有界")
        half, last = UPDATES // 2, UPDATES
        self.assertLessEqual(sizes[last] - sizes[half], max(8192, sizes[half] // 2),
                             "权威清单的体积不应随轮数无限涨：第 %d 轮 %d 字节 → 第 %d 轮 %d 字节" % (half, sizes[half], last, sizes[last]))
        code, report, out = self.run_json(a, ["--rollback", "--to", first_rev, "--reason", "to-first"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"ALPHA = 2", (self.run / "zusage.py").read_bytes(), "点名回到第一版：修订链上最早的那版字节还在")
        self.assertIn(("OMEGA = %d" % omega).encode(), (self.run / "zusage.py").read_bytes(), "B 的贡献不受影响")
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])
        self.assertEqual((code, report["outcome"]), (1, "NO_PREVIOUS"), out)
        self.assertIn(b"ALPHA = 2", (self.run / "zusage.py").read_bytes(), "没有更老的：无写入")
        self.assertClean("连续任务更新", mark)


class Hot3SoakVectorTests(SoakCase):
    """参考模型：每个任务生效过的修订按第一次生效的先后排成一列（hist），pos 指着此刻的活动修订。
    发布在列尾追加；回滚退到比它更老的最近一个（pos-1），点名 --to 就是它；停用把贡献移出组合、恢复放回来。"""

    def test_mixed_rollback_resume_suspend_follow_the_reference_model(self):
        """循环 2 rollback／resume／suspend 混合（默认 30 步／压力 100 步，固定种子）：A、B 各改 zusage.py 的一行，
        C 改 turn-stats.js，各自先发两版。每步按参考模型给出应得的结局、回滚目标、运行内容与任务向量，
        没被点名的任务一字不动；每 5 步核验简报第 3 节的不变量。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        trees = {k: self.wt("wt-%s" % k.lower()) for k in "ABC"}
        tasks = {k: self._tid(t) for k, t in trees.items()}
        mark = self._mark()
        hist = {k: [] for k in "ABC"}
        pos = {k: 0 for k in "ABC"}
        active = {k: True for k in "ABC"}
        counter = [10]   # 值从 11 起：与基线里的 1 区分开，每次发布都是新内容

        def content(k, value):
            if k == "A":
                return _alpha(value)
            if k == "B":
                return _om(value)
            return b"var TS = %d;\n" % value

        def name(k):
            return "turn-stats.js" if k == "C" else "zusage.py"

        def expected():
            alpha = hist["A"][pos["A"]][1] if active["A"] else 1
            omega = hist["B"][pos["B"]][1] if active["B"] else 1
            ts = hist["C"][pos["C"]][1] if active["C"] else 1
            return {"zusage.py": _alpha(alpha).replace(b"OMEGA = 1", b"OMEGA = %d" % omega), "turn-stats.js": b"var TS = %d;\n" % ts}

        def publish(k, step):
            counter[0] += 1
            _write(trees[k], name(k), content(k, counter[0]))
            code, report, out = self.run_json(trees[k], ["--reason", "p%d" % counter[0], "--files", name(k)])
            self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), "第 %d 步：%s 发布" % (step, k) + out)
            hist[k].append((report["revision"], counter[0]))
            pos[k], active[k] = len(hist[k]) - 1, True

        def vector(k, argv, step):
            before = self._task_states()
            code, report, out = self.run_json(trees[k], argv)
            self._others_unchanged(before, tasks[k], "%d（%s %s）" % (step, k, argv[0]))
            return code, report, out

        for k in "ABC":   # 各自先发两版
            publish(k, -2)
            publish(k, -1)
        rng = random.Random(20261224)
        done = 0
        while done < VECTOR_OPS:
            step = done
            k, op = rng.choice("ABC"), rng.choice(("publish", "rollback", "rollback_to", "suspend", "resume", "publish"))
            if op == "publish":
                publish(k, step)
            elif op == "rollback":
                code, report, out = vector(k, ["--rollback", "--reason", "rb"], step)
                if not active[k]:
                    self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)
                elif pos[k] == 0:
                    self.assertEqual((code, report["outcome"]), (1, "NO_PREVIOUS"), out)
                else:
                    self.assertEqual(code, 3, out)
                    pos[k] -= 1
                    self.assertEqual(report["revision"], hist[k][pos[k]][0], "第 %d 步：回滚目标应是激活历史里更老的最近一个" % step)
            elif op == "rollback_to":
                choices = [j for j in range(len(hist[k])) if j != pos[k]]
                if not choices or not active[k]:
                    continue   # 无处可点：这一步不计入步数
                j = rng.choice(choices)
                code, report, out = vector(k, ["--rollback", "--to", hist[k][j][0], "--reason", "to"], step)
                self.assertEqual(code, 3, out)
                pos[k] = j
                self.assertEqual(report["revision"], hist[k][j][0], "第 %d 步：点名 --to 就退到它" % step)
            elif op == "suspend":
                code, report, out = vector(k, ["--suspend", "--reason", "s"], step)
                self.assertEqual(code, 3 if active[k] else 0, out)
                active[k] = False
            else:
                code, report, out = vector(k, ["--resume", "--reason", "r"], step)
                self.assertEqual(code, 0 if active[k] else 3, out)
                active[k] = True
            self.expect = expected()
            for fname, data in self.expect.items():
                self.assertEqual((self.run / fname).read_bytes(), data, "第 %d 步（%s %s）：%s 应等于参考模型" % (step, k, op, fname))
            manifest = self.store()
            want = {tasks[k2]: hist[k2][pos[k2]][0] for k2 in "ABC" if active[k2]}
            self.assertEqual(manifest["composition"]["tasks"], want, "第 %d 步（%s %s）：任务向量应与模型一致" % (step, k, op))
            for k2 in "ABC":
                self.assertEqual(manifest["tasks"][tasks[k2]]["state"], "active" if active[k2] else "suspended")
            done += 1
            if done % CHECK_EVERY == 0:
                self._assert_invariants("第 %d 步" % done)
        self.assertClean("rollback／resume／suspend 混合", mark)


def _args(request_id):
    """重放某个请求号时必须带的业务参数：与原始请求完全一致（--reason、--report-json 不进指纹）。"""
    return {"dep-1": ["--files", "zusage.py"], "rb-1": ["--rollback"], "susp-1": ["--suspend"], "res-1": ["--resume"]}[request_id]


class Hot3SoakReplayTests(SoakCase):
    def _protocol_state(self):
        """重放前后必须一字不差的持久状态：权威清单、事务日志、请求记录、运行目录文件（字节与修改时刻）、备份名。"""
        root = self.run / ".main-gen" / "hot3"
        rows = {str(p.relative_to(root)): p.read_bytes() for folder in ("tx", "requests", "revs", "candidates")
                for p in sorted((root / folder).rglob("*")) if p.is_file()}
        files = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in sorted(self.run.iterdir()) if p.is_file()}
        return (root / "store.json").read_bytes(), rows, files

    def test_replaying_the_same_request_id_never_moves_the_state(self):
        """循环 3 相同 --request-id 重放（默认 30 次／压力 100 次）：部署、撤销、停用、恢复各带一个请求号先各执行一次，
        然后轮着重放这四个请求号（每 5 次有 1 次走真子进程），期间把工作树改成别的字节。
        每次都是重放：返回原始事务号，代次、head、事务日志份数、请求记录、运行文件字节与修改时刻、备份名都不变。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        a = self.wt("wt-a")
        mark = self._mark()
        _write(a, "zusage.py", _alpha(10))
        code, report, out = self.run_json(a, ["--reason", "dep", "--request-id", "dep-1", "--files", "zusage.py"])
        self.assertEqual((code, report["replayed"]), (3, False), out)
        original = {"dep-1": report}
        _write(a, "zusage.py", _alpha(20))
        self.run_json(a, ["--reason", "dep2", "--files", "zusage.py"])
        for rid, argv in (("rb-1", ["--rollback", "--reason", "rb"]), ("susp-1", ["--suspend", "--reason", "s"]),
                          ("res-1", ["--resume", "--reason", "r"])):
            code, report, out = self.run_json(a, [*argv, "--request-id", rid])
            self.assertEqual(code, 3, out)
            original[rid] = report
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())
        head, generation = self.store()["head"], self.store()["generation"]
        _write(a, "zusage.py", _alpha(99))   # 工作树此后变了：重放不重新读工作树
        order = ("dep-1", "rb-1", "susp-1", "res-1")
        for i in range(REPLAYS):
            rid = order[i % len(order)]
            before = self._protocol_state()
            if i % CHECK_EVERY == CHECK_EVERY - 1:   # 真子进程：跨进程也认得出同一个请求
                path = self.base / "replay.json"
                code, out = self.cli(a, "--reason", "replay-%d" % i, "--request-id", rid, "--report-json", str(path), *_args(rid))
                self.assertEqual(code, 3, "第 %d 次（%s，真子进程）：%s" % (i, rid, out))
                report = json.loads(path.read_text(encoding="utf-8"))
            else:
                code, report, out = self.run_json(a, ["--reason", "replay-%d" % i, "--request-id", rid, *_args(rid)])
                self.assertEqual(code, 3, "第 %d 次（%s）：%s" % (i, rid, out))
            self.assertTrue(report["replayed"], "第 %d 次（%s）应是重放：%s" % (i, rid, report["message"]))
            self.assertEqual((report["tx"]["txId"], report["outcome"]), (original[rid]["tx"]["txId"], original[rid]["outcome"]), "第 %d 次（%s）应返回原始结果" % (i, rid))
            after = self._protocol_state()
            self.assertEqual(after[0], before[0], "第 %d 次（%s）：权威清单一个字节都不该变" % (i, rid))
            self.assertEqual(after[1], before[1], "第 %d 次（%s）：事务日志、请求记录、修订都不该变" % (i, rid))
            self.assertEqual(after[2], before[2], "第 %d 次（%s）：运行文件字节与修改时刻都不该变" % (i, rid))
            self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())
            self.assertNotIn(b"ALPHA = 99", (self.run / "zusage.py").read_bytes(), "重放没有执行第二次")
        manifest = self.store()
        self.assertEqual((manifest["generation"], manifest["head"]), (generation, head), "重放不改代次与 head")
        self.assertEqual(len(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json"))), 5, "事务日志还是那 5 份：一份都没多")
        self.assertClean("相同 --request-id 重放", mark)


class Hot3SoakConcurrentTests(SoakCase):
    LINES = 10
    TS = b"".join(b"var T%d = 0;\n" % k for k in range(10))

    def test_concurrent_deploys_from_many_worktrees_land_every_round(self):
        """循环 4 多 worktree 并发部署多轮（默认 5 个 worktree × 2 轮／压力 10 × 5，真子进程）：每个 worktree 只改
        turn-stats.js 里自己那一行，一轮里全部同时起步抢同一把部署锁。每轮结束全部贡献都在、代次正好前进
        worktree 那么多代、没有未决事务，清单过简报第 3 节的不变量。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        worktrees, rounds = CONCURRENT
        self.assertLessEqual(worktrees, 12, "并发进程数不超过 12")
        trees = [self.wt("wt-%02d" % k) for k in range(worktrees)]
        ids = [self._tid(t) for t in trees]
        script = _write(self.base, "racer.py", RACER.encode("utf-8"))
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        mark = self._mark()
        for r in range(rounds):
            for k, tree in enumerate(trees):
                _write(tree, "turn-stats.js", b"".join(b"var T%d = %d;\n" % (j, r * 100 + k + 1 if j == k else 0) for j in range(self.LINES)))
            generation = self.store()["generation"]
            procs = [self._spawn([sys.executable, "-B", str(script), str(self.run), str(tree), "turn-stats.js", "soak-r%d" % r, "30",
                                  *([real_node()] if real_node() else [])],
                                 cwd=str(tree), env=env) for tree in trees]
            outs = self._gather(procs)
            spans = [[float(v) for v in line.split()[1:]] for out in outs for line in out.splitlines() if line.startswith("SOAK_SPAN ")]
            self.assertEqual(len(spans), worktrees, "第 %d 轮：每一路都应报出起止时刻\n%s" % (r, "\n".join(outs)))
            self.assertLess(max(s[0] for s in spans), min(s[1] for s in spans), "第 %d 轮：%d 路应同时在跑（最后一路起步时最先的一路还没结束）" % (r, worktrees))
            codes = [proc.returncode for proc in procs]
            self.assertTrue(all(code in (0, 3) for code in codes), "第 %d 轮：每一路都应落地，退出码 %s\n%s" % (r, codes, "\n".join(outs)))
            self.assertNotIn("PENDING_TX", "".join(outs), "第 %d 轮：后到者应等到先到者，而不是被挡在门外" % r)
            self.expect["turn-stats.js"] = b"".join(b"var T%d = %d;\n" % (j, r * 100 + j + 1) for j in range(worktrees)) + \
                b"".join(b"var T%d = 0;\n" % j for j in range(worktrees, self.LINES))
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.expect["turn-stats.js"], "第 %d 轮：全部贡献都应在" % r)
            manifest = self.store()
            self.assertEqual(manifest["generation"], generation + worktrees, "第 %d 轮：每一路各建一代" % r)
            self.assertEqual(sorted(manifest["composition"]["tasks"]), sorted(ids), "第 %d 轮：任务向量应正好是这些 worktree" % r)
            self.assertEqual(manifest["pending"], [], "第 %d 轮：不应留下未决事务" % r)
            self._assert_invariants("第 %d 轮" % r)
        self.assertClean("多 worktree 并发部署", mark)


class Hot3SoakGcTests(SoakCase):
    def test_gc_interleaved_with_deploys_never_takes_a_live_object(self):
        """循环 5 GC 与部署交错（默认 15 轮／压力 50 轮）：每轮 A 发布一个新修订，往对象库放一个没人引用的对象，
        --gc 写计划、把计划与对象修改时刻拨旧、--gc --gc-apply 执行；每 3 轮在写计划与执行之间再插一次 B 的发布。
        被删的只有垃圾（删前先算根集：删掉的没有一个在根集里）；每轮回滚一步再点名回来、停用再恢复，修订链都完好。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        store = hot3.Store(self.run)
        mark = self._mark()
        newest = None
        for n in range(1, GC_ROUNDS + 1):
            value = 100 + n
            _write(a, "zusage.py", _om(value))
            code, report, out = self.run_json(a, ["--reason", "g%d" % n, "--files", "zusage.py"])
            self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
            newest = report["revision"]
            junk = store.put(_junk(n))
            code, report, out = self._json(["--gc"])
            self.assertEqual((code, report["outcome"]), (0, "NO_CHANGE"), out)
            self.assertIn(junk, report["recovery"]["candidates"], "第 %d 轮：没人引用的对象应进回收计划" % n)
            if n % 3 == 0:
                _write(b, "turn-stats.js", b"var TS = %d;\n" % n)
                code, report, out = self.run_json(b, ["--reason", "ts%d" % n, "--files", "turn-stats.js"])
                self.assertEqual(code, 3, out)
                self.expect["turn-stats.js"] = b"var TS = %d;\n" % n
            self.expect["zusage.py"] = _om(value)
            self._age_for_gc()
            roots = hot3.reachable_objects(store, self.store())   # 删之前的根集：已生效与回滚要用的对象都在里面
            self.assertNotIn(junk, roots, "第 %d 轮：没人引用的对象不在根集里" % n)
            code, report, out = self._json(["--gc", "--gc-apply"])
            self.assertEqual(code, 0, out)
            deleted = [d["sha"] for d in report["recovery"]["deleted"]]
            self.assertIn(junk, deleted, "第 %d 轮：过了宽限期的垃圾应被收走" % n)
            self.assertEqual(sorted(set(deleted) & roots), [], "第 %d 轮：已生效与回滚要用的对象一个都不能删" % n)
            code, report, out = self._json(["--verify"])
            self.assertEqual(report["recovery"]["problems"], [], "第 %d 轮：回收之后 --verify 不应报问题：%s" % (n, out))
            if n > 1:   # 回滚一步：上一版的字节还在
                code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])
                self.assertEqual(code, 3, out)
                self.assertEqual((self.run / "zusage.py").read_bytes(), _om(value - 1), "第 %d 轮：回滚到上一版" % n)
                code, report, out = self.run_json(a, ["--rollback", "--to", newest, "--reason", "fwd"])
                self.assertEqual(code, 3, out)
                self.assertEqual((self.run / "zusage.py").read_bytes(), _om(value), "第 %d 轮：点名回到最新一版" % n)
            code, report, out = self.run_json(a, ["--suspend", "--reason", "s"])
            self.assertEqual((code, (self.run / "zusage.py").read_bytes().count(b"OMEGA = 1\n")), (3, 1), "第 %d 轮：停用" % n)
            code, report, out = self.run_json(a, ["--resume", "--reason", "r"])
            self.assertEqual((code, (self.run / "zusage.py").read_bytes()), (3, _om(value)), "第 %d 轮：恢复" % n)
            if n % CHECK_EVERY == 0:
                self._assert_invariants("第 %d 轮" % n)
        self.assertClean("GC 与部署交错", mark)


class Hot3SoakRecoveryTests(SoakCase):
    def _change(self, tree, n):
        kind = n % 3
        if kind == 1:
            _write(tree, "zusage.py", _om(100 + n))
            return ["zusage.py"], {"zusage.py": _om(100 + n)}
        if kind == 2:
            _write(tree, "turn-stats.js", b"var TS = %d;\n" % n)
            return ["turn-stats.js"], {"turn-stats.js": b"var TS = %d;\n" % n}
        _write(tree, "zusage.py", _om(100 + n))
        _write(tree, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % n))
        return ["zusage.py", "domain-git.cjs"], {"zusage.py": _om(100 + n), "domain-git.cjs": DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % n)}

    def test_crash_then_recover_leaves_no_pending_tx_or_lock(self):
        """循环 6 失败恢复（默认 12 轮／压力 50 轮）：真子进程部署停在 activate:after 被杀（退出码 70），再 --recover；
        轮换只改 Python、只改渲染端文件、带业务域文件三种形态，恢复者轮换两棵树。每轮之后：未决事务被推进到已提交、
        盘上是新那一代、部署锁与运行目录同步锁都能立即取得、再 --recover 一次无事可做且代次不动。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        # 子进程里没有监督核替身：放一份「监督核在运行」的证据（PID 是本测试进程），业务域发布那一步才真的走到
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-soak", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {g: {"state": "ACTIVE", "generation": 1,
                                              "files": [{"name": "domain-%s.cjs" % g, "sha256": ""}]} for g in ("git",)}}).encode("utf-8"))
        mark = self._mark()
        for n in range(1, RECOVERIES + 1):
            files, expect = self._change(a, n)
            code, out = self.cli(a, "--reason", "crash%d" % n, "--files", *files, fault={"activate:after": {"kind": "crash", "code": 70}})
            self.assertEqual(code, 70, out)
            manifest = self.store()
            self.assertEqual(len(manifest["pending"]), 1, "第 %d 轮：被杀的部署应留下一个未决事务" % n)
            tx_id = manifest["pending"][0]
            code, report, out = self.run_json(a if n % 2 else b, ["--recover", "--reason", "re%d" % n])
            self.assertEqual((code, report["recovery"]), (0, {"txs": [{"tx": tx_id, "action": "takeover", "outcome": "COMMITTED"}], "pending": []}),
                             "第 %d 轮：--recover 应把被杀的事务按日志推进到已提交：%s" % (n, out))
            self.expect.update(expect)
            for fname, data in expect.items():
                self.assertEqual((self.run / fname).read_bytes(), data, "第 %d 轮：盘上应是被杀前已写完的新那一代（%s）" % (n, fname))
            self.assertEqual(self.store()["generation"], n, "第 %d 轮：接管提交建一代" % n)
            self._locks_free("第 %d 轮" % n)
            code, report, out = self._json(["--recover", "--reason", "again"])
            self.assertEqual((code, report["recovery"]), (0, {"txs": [], "pending": []}), "第 %d 轮：再 --recover 一次应无事可做" % n)
            self.assertEqual(self.store()["generation"], n, "第 %d 轮：重复恢复不建代" % n)
            if n % 3 == 0:
                code, report, out = self._json(["--verify"])
                self.assertEqual(report["recovery"]["problems"], [], "第 %d 轮：%s" % (n, out))
            if n % 4 == 0:
                self._assert_invariants("第 %d 轮" % n)
        self.assertEqual(len(list((self.run / ".main-gen" / "hot3" / "tx").glob("*.json"))), RECOVERIES, "每轮一份事务日志，没有丢失也没有多余")
        self.assertClean("失败恢复", mark)


@unittest.skipUnless(real_node(), "需要 node")
class Hot3SoakDomainSwapTests(SoakCase):
    def setUp(self):
        super().setUp()
        script = _write(self.base, "supervisor-harness.cjs", HARNESS.encode("utf-8"))
        # 用解析到的 node（这台机器上可能只有宿主自带的 ZCode.exe：PATH 上没有字面量 node，带 ELECTRON_RUN_AS_NODE=1 才是 node）
        self.supervisor = self._spawn([real_node(), str(script), str(ROOT / "main-supervisor.cjs"), str(self.run)],
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=node_env())
        self.addCleanup(self._stop_supervisor)
        self.evidence_path = self.run / ".main-gen" / "evidence.json"
        deadline = time.time() + 20
        while not self.evidence_path.is_file() and time.time() < deadline and self.supervisor.poll() is None:
            time.sleep(0.05)
        self.assertTrue(self.evidence_path.is_file(), "监督核没有落盘证据：" + self._stderr())
        _write(self.run, BOOT_FILE, ('const MAIN_DOMAINS = [\n  { id: "git", files: ["domain-git.cjs"], services: ["LOG"], deps: {} },\n];\n').encode("utf-8"))
        self.adopt(self.repo)
        self.a = self.wt("wt-a")

    def _stop_supervisor(self):
        proc = self.supervisor
        if proc.poll() is None:
            _write(self.run, "stop", b"")
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
        (self.run / "stop").unlink(missing_ok=True)

    def _stderr(self):
        return "" if self.supervisor.poll() is None else (self.supervisor.stderr.read() or "")

    def _evidence_at(self, generation):
        """监督核落证据与写回执不是同一个文件：CLI 拿到回执时证据文件可能还没跟上，等它到这一代再读。"""
        deadline = time.time() + 5
        while True:
            evidence = json.loads(self.evidence_path.read_text(encoding="utf-8"))
            if evidence["groups"]["git"]["generation"] >= generation or time.time() >= deadline:
                return evidence
            time.sleep(0.02)

    def _supervisor_rss(self):
        proc = subprocess.run(["ps", "-o", "rss=", "-p", str(self.supervisor.pid)], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=20, creationflags=deploy_hot._NO_WINDOW)
        return int(proc.stdout.strip() or 0) * 1024

    def _supervisor_fds(self):
        if not shutil.which("lsof"):
            return None
        try:
            proc = subprocess.run(["lsof", "-p", str(self.supervisor.pid), "-Fn"], capture_output=True, encoding="utf-8",
                                  errors="replace", timeout=30, creationflags=deploy_hot._NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            return None
        return sum(1 for line in proc.stdout.splitlines() if line.startswith("f"))

    def _side_files(self):
        gen = self.run / ".main-gen"
        receipts = gen / "receipts"
        rows = [p for p in gen.rglob("*") if p.is_file() and "hot3" not in p.relative_to(gen).parts]
        return len([p for p in rows if receipts in p.parents]), len([p for p in rows if receipts not in p.parents])

    def test_domain_hot_swaps_in_a_row_each_swap_exactly_once(self):
        """循环 7 主进程业务域热替换（尽力；默认 20 轮／压力 100 轮）：node 起真 main-supervisor.cjs，循环部署 domain-git.cjs。
        每次都是已生效、第 n+2 代（没有重复换代）、回执属于本事务、监督核始终是同一个进程；每 10 轮真子进程 --verify 为 PASS；
        回执与快照有界，监督核的内存与句柄不涨。"""
        self.addCleanup(self._reap)
        mark = self._mark()
        rss0, fds0 = self._supervisor_rss(), self._supervisor_fds()
        for n in range(1, DOMAIN_SWAPS + 1):
            _write(self.a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % (60 + n)))
            path = self.base / "swap.json"
            code, out = self.cli(self.a, "--reason", "swap%d" % n, "--wait", "10", "--files", "domain-git.cjs", "--report-json", str(path))
            self.assertEqual(code, 0, "第 %d 轮：%s" % (n, out))
            report = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual((report["outcome"], report["evidence"]["domains"]["git"]["result"]), ("ACTIVE", "HOT_LOADED"), "第 %d 轮" % n)
            evidence = self._evidence_at(n + 1)
            self.assertEqual((evidence["identity"]["pid"], evidence["groups"]["git"]["generation"]), (self.supervisor.pid, n + 1),
                             "第 %d 轮：应是同一个监督核进程、正好第 n+1 代（没有重复换代）" % n)
            receipt = json.loads((self.run / ".main-gen" / "receipts" / (report["tx"]["txId"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual((receipt["state"], receipt["generation"], receipt["group"]), ("ACTIVE", n + 1, "git"), "第 %d 轮：回执属于本事务" % n)
            self.assertIsNone(self.supervisor.poll(), "第 %d 轮：监督核进程不应退出" % n)
            if n % 10 == 0:
                code, out = self.cli(self.a, "--verify")
                self.assertEqual(code, 0, out)
                self.assertIn("PASS", out)
            if n % CHECK_EVERY == 0 or n == DOMAIN_SWAPS:
                self._assert_invariants("第 %d 轮" % n)
        receipts, others = self._side_files()
        self.assertLessEqual(receipts, RECEIPT_KEEP + 8, "回执应有界：每组只留最新 %d 份" % RECEIPT_KEEP)
        self.assertLessEqual(others, 12, "回执之外的监督核落盘文件不应随换代次数增长：%d 个" % others)
        rss1, fds1 = self._supervisor_rss(), self._supervisor_fds()
        self.assertLessEqual(rss1 - rss0, NODE_RSS_GROWTH_LIMIT_MB * 1048576, "监督核内存不应涨到离谱：循环前 %.1f MiB → 循环后 %.1f MiB（上限 %d MiB）" % (rss0 / 1048576.0, rss1 / 1048576.0, NODE_RSS_GROWTH_LIMIT_MB))
        if fds0 is not None and fds1 is not None:
            self.assertLessEqual(fds1, fds0 + NODE_FD_SLACK, "监督核句柄不应增长：循环前 %d → 循环后 %d" % (fds0, fds1))
        self._stop_supervisor()
        self.assertClean("业务域热替换", mark)


class Hot3SoakPythonSwitchTests(SoakCase):
    def _ready_records(self):
        folder = self.run / ".main-gen" / "py-ready"
        return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(folder.glob("*.json"))] if folder.is_dir() else []

    def _resident_pids(self):
        return {proc.pid for proc in self.procs if proc.poll() is None}

    def _restart_resident(self):
        """常驻泵替身（串行换新）：关旧实例的标准输入等它退出，再起新实例，等它落 ready 记录。"""
        old = getattr(self, "resident", None)
        if old is not None:
            old.stdin.close()
            try:
                old.wait(timeout=10)
            except subprocess.TimeoutExpired:
                old.kill()
                old.wait(timeout=10)
            self.assertEqual(old.returncode, 0, "旧实例应正常退出：" + (old.stdout.read() or ""))
            old.stdout.close()
        new = self._spawn([sys.executable, "-B", "zusage.py"], cwd=str(self.run), stdin=subprocess.PIPE)
        self.resident = new
        deadline = time.time() + 20
        while time.time() < deadline:
            if new.poll() is not None:
                self.fail("常驻替身起不来（退出码 %s）：%s" % (new.returncode, new.stdout.read()))
            if any(row.get("pid") == new.pid for row in self._ready_records()):
                return
            time.sleep(0.01)
        self.fail("常驻替身 20 秒内没有落 ready 记录")

    def test_resident_python_switches_in_a_row_stay_verified(self):
        """循环 8 常驻 Python 换新（尽力；默认 15 轮／压力 50 轮）：常驻服务是替身内核（真进程、真 ready 记录，不是真 zusage serve）。
        每轮 zusage.py 一落盘，常驻泵就停旧起新；部署取到强证据（记录里的进程此刻还在、加载摘要等于组合）才是已生效。
        每轮之后只有一个常驻实例、一份 ready 记录；循环之后回滚也换得回去。"""
        self.addCleanup(self._reap)
        self.adopt(self.repo)
        a = self.wt("wt-a")
        real_install = deploy_hot.install_file

        def switch_on_landing(step, *args, **kw):
            out = real_install(step, *args, **kw)
            if step.get("name") == "zusage.py":
                self._restart_resident()
            return out
        mark = self._mark()
        with mock.patch.object(deploy_hot, "install_file", switch_on_landing):
            for n in range(1, PY_SWITCHES + 1):
                data = TOY_RESIDENT.replace(b"VERSION = 0", b"VERSION = %d" % n)
                _write(a, "zusage.py", data)
                code, report, out = self.run_json(a, ["--reason", "py%d" % n, "--files", "zusage.py"], pids=self._resident_pids)
                self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), "第 %d 轮：%s" % (n, out))
                self.assertEqual(report["evidence"]["python"]["state"], "VERIFIED", "第 %d 轮" % n)
                self.assertEqual(report["evidence"]["python"]["pid"], self.resident.pid, "第 %d 轮：证据点名的是新实例" % n)
                self.expect["zusage.py"] = data
                self.assertEqual((self.run / "zusage.py").read_bytes(), data)
                records = self._ready_records()
                self.assertEqual([row["pid"] for row in records], [self.resident.pid], "第 %d 轮：只有一个常驻实例、一份 ready 记录" % n)
                self.assertEqual(records[0]["files"], {"zusage.py": hot3.bytes_digest(data)}, "第 %d 轮：记录里的加载摘要等于组合" % n)
                self.assertEqual(json.loads((self.run / ".main-gen" / "py-closure.json").read_text(encoding="utf-8"))["files"], ["zusage.py"])
                self.assertEqual(len(self._resident_pids()), 1, "第 %d 轮：旧实例应已退出" % n)
                if n % CHECK_EVERY == 0:
                    self._assert_invariants("第 %d 轮" % n)
            code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"], pids=self._resident_pids)
            self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
            self.assertEqual((self.run / "zusage.py").read_bytes(), TOY_RESIDENT.replace(b"VERSION = 0", b"VERSION = %d" % (PY_SWITCHES - 1)),
                             "回滚：常驻实例跟着换回上一版")
        self._stop_resident()
        self.assertEqual(self._ready_records(), [], "实例退出后 ready 记录应自清")
        self.assertClean("常驻 Python 换新", mark)

    def _stop_resident(self):
        proc = getattr(self, "resident", None)
        if proc is not None and proc.poll() is None:
            proc.stdin.close()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
        if proc is not None:
            for stream in (proc.stdout, proc.stderr):
                if stream is not None and not stream.closed:
                    stream.close()


if __name__ == "__main__":
    unittest.main()
