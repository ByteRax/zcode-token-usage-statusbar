# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：真实多进程并发——真 Git worktree、真部署进程（各工作树自己的 scripts/deploy_hot.py 命令行入口）、
真文件锁、临时运行目录。

多个 AI Agent 在不同工作树里同时向同一个运行目录发布。这里的先后交错都不靠 sleep 碰运气：
- 「同时起步」：测试进程先拿着部署锁把所有进程起到一半（它们都卡在取锁上），放锁的一刻一起冲进去；
- 「停在某个步骤」：运行目录里的 hot3-fault-hook.json（一次只让一个进程带钩子；钩子文件等它过了停点才删）；
- 「钉死完成顺序」：上一步的事务已预留（在途）才起下一步——后来者在未决闸上等它到终态，再按新基线重算；
- 「已在锁外等别人」：一个只多写一个标记文件的启动器（它原样调用 deploy_hot.main，只在协调器进入锁外等待时落标记）。

基线加宽成「每个任务各有自己的行」：同一位置的两次插入按规格算冲突，往文件末尾各追加一行合不到一起。
子进程一律用没人监听的调试端口：渲染端取证判「不可达」，测试不连真实宿主、不看它的窗口。

保留了三个已知产品缺陷的失败用例（不为了转绿而削弱）：D1 提交后随手收走 × 无锁组合 ⇒ 无关的发布者报 CORRUPT（W01，
十路同时发布那一例也因此间歇失败）；D2 同一分片的三方合并结果没有入库 ⇒ 权威清单引用缺失对象（W02）；
D3 合入主干之后只因任务号先后而起的假 CONFLICT（W13）。复现步骤与怀疑位置见 NOTES.md。
"""
import contextlib
import hashlib
import itertools
import json
import os
import random
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path


def _write_vis(root, name, data):
    """_write＋fsync：字节与目录项都推到盘上再返回。D3 剧本是「改完工作树立即起真实部署子进程」——
    macOS（APFS）上实测：不带 fsync 的快速序列里，紧接着的子进程冻结工作树时间歇读到改动前的字节
    （部署如实按「相对分叉点没有增量」报 NO_CHANGE）；文件与目录 fsync 之后 15/15 稳定。普通测试
    的写与断言在同一进程，仍用 tests.test_hot3._write 即可。"""
    path = Path(root) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    if os.name != "nt":   # Windows 不能用 os.open 打开目录（PermissionError）；目录项 fsync 是 APFS 专用对策
        dfd = os.open(str(path.parent), os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    landed = path.read_bytes()   # 写后读回：确认这批字节对本机立即可见（见 docstring 的环境怪异）
    assert landed == data, "刚写入的字节读回不一致（%s）" % path
    return path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import (DOMAIN_GIT, DOMAIN_SETTINGS, PART_A, PART_B, PY_BASE, Hot3Fixture, _write, deploy_hot,  # noqa: E402
                             hot3, node_args)

STRESS = os.environ.get("ZU_HOT3_R2_STRESS") == "1"
ROWS = 16
HOOK = "hot3-fault-hook.json"
# 任何并发交错下都不该出现的结局：坏了、要人工恢复、被回滚、身份或验证类阻断、外部字节
NEVER = ("CORRUPT", "RECOVERY_REQUIRED", "ROLLED_BACK", "TARGET_MOVED", "DUPLICATE_UUID", "VERIFICATION_FAILED",
         "UNVERIFIABLE_PRODUCT", "STORE_FULL", "SNAPSHOT_UNSTABLE", "PROTECTED", "EXTERNAL_WRITE")
# 启动器：真进程、真的 deploy_hot.main，只在协调器进入「锁外等别人的在途事务」时写一个标记文件（给测试当屏障）
BARRIER_RUNNER = (
    "import importlib.util, os, pathlib, sys\n"
    "tree, run, marker = sys.argv[1:4]\n"
    "spec = importlib.util.spec_from_file_location('deploy_hot', os.path.join(tree, 'scripts', 'deploy_hot.py'))\n"
    "dh = importlib.util.module_from_spec(spec)\n"
    "sys.modules['deploy_hot'] = dh\n"
    "spec.loader.exec_module(dh)\n"
    "hot3 = dh._hot3_module()\n"
    "real = hot3.Coordinator._await_foreign\n"
    "def awaiting(self, store, manifest, deadline):\n"
    "    if manifest is not None and manifest['pending']:\n"
    "        pathlib.Path(marker).write_text('waiting', encoding='utf-8')\n"
    "    return real(self, store, manifest, deadline)\n"
    "hot3.Coordinator._await_foreign = awaiting\n"
    "sys.exit(dh.main(['--runtime', run, *sys.argv[4:]]))\n")


def _swap(base, old, new):
    """把基线里的某一行换成别的字节；找不到那一行是测试自己写错了。"""
    if old not in base:
        raise AssertionError("基线里找不到要改的那一行：%r" % old)
    return base.replace(old, new)


def _read_report(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _in_fresh_runtime(case_class, body):
    """同一用例里换一套全新的仓库与运行目录再跑一遍（body 拿到的是一套全新的夹具）。"""
    case = case_class("runTest")
    case.setUp()
    try:
        return body(case)
    finally:
        case.tearDown()
        case.doCleanups()


class Proc(object):
    """一个部署子进程；报告各写各的文件（并发写同一个报告文件会互相覆盖）。"""

    def __init__(self, proc, report, argv):
        self.proc, self.report_path, self.argv = proc, report, argv
        self.result = None

    def running(self):
        return self.proc.poll() is None

    def reap(self, timeout):
        """等到它退出；超时返回 False，不动它。"""
        if self.result is None:
            try:
                out = self.proc.communicate(timeout=timeout)[0]
            except subprocess.TimeoutExpired:
                return False
            self.result = (self.proc.returncode, _read_report(self.report_path), out)
        return True

    def done(self, timeout=120):
        if not self.reap(timeout):
            self.proc.kill()
            out = self.proc.communicate(timeout=10)[0]
            self.result = (self.proc.returncode, _read_report(self.report_path), out)
            raise AssertionError("子进程超过 %d 秒没有返回（已强杀）：%s\n%s" % (timeout, " ".join(self.argv), out[-800:]))
        return self.result


class Hot3MultiprocessFixture(Hot3Fixture):
    WAIT = 30      # 并发的发布各带等待窗：后来者等在途事务到终态后按新基线重算，而不是被 PENDING_TX 挡在门外
    PARK = 0.3     # 「停在门上」的静默判定：协议目录这么久没有新写入、进程还在

    def setUp(self):
        super().setUp()
        self.kids, self.gates = [], []
        self.reports = self.base / "reports"
        self.reports.mkdir()
        sock = socket.socket()   # 没人监听的调试端口
        sock.bind(("127.0.0.1", 0))
        self.port = sock.getsockname()[1]
        sock.close()
        self._widen()
        self.addCleanup(self.unhook)

    def _widen(self):
        """加宽基线：zusage.py、turn-stats.js 与两个分片各多 ROWS 行占位，让每个任务有自己的行可改。"""
        self.py = PY_BASE + b"".join(b"ROW%d = 0\n" % k for k in range(ROWS))
        self.ts = b"var TS = 1;\n" + b"".join(b"var ROW%d = 0;\n" % k for k in range(ROWS))
        self.part_a = PART_A + b"".join(b"var AROW%d = 0;\n" % k for k in range(ROWS))
        self.part_b = PART_B + b"".join(b"var BROW%d = 0;\n" % k for k in range(ROWS))
        for name, data in (("zusage.py", self.py), ("turn-stats.js", self.ts), ("src/overlay/01-part-a.js", self.part_a),
                           ("src/overlay/02-part-b.js", self.part_b)):
            _write(self.repo, name, data)
        overlay, _err = deploy_hot.assemble_bundle_from_tree(self.repo, "overlay.js")
        self.assertIsNotNone(overlay)
        _write(self.repo, "overlay.js", overlay)
        self._git(self.repo, "add", "--", "zusage.py", "turn-stats.js", "src/overlay", "overlay.js")
        self._git(self.repo, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "wide base")
        for name, data in (("overlay.js", overlay), ("zusage.py", self.py), ("turn-stats.js", self.ts)):
            _write(self.run, name, data)

    def tearDown(self):
        stuck = []
        try:
            for gate in self.gates:
                self.release(gate)
            deadline = time.time() + 20
            for kid in self.kids:
                if not kid.reap(max(0.1, deadline - time.time())):
                    kid.proc.kill()
                    kid.proc.communicate(timeout=10)
                    stuck.append(" ".join(kid.argv))
        finally:
            self.unhook()
        super().tearDown()
        self.assertEqual(stuck, [], "用例结束时还有子进程没退出（已强杀）：每一个起过的子进程都必须自己返回")

    # ---------- 改工作树 ----------
    def py_row(self, k, value):
        return _swap(self.py, b"ROW%d = 0\n" % k, b"ROW%d = %d\n" % (k, value))

    def ts_row(self, k, value):
        return _swap(self.ts, b"var ROW%d = 0;" % k, b"var ROW%d = %d;" % (k, value))

    def shard_a(self, k, value):
        return _swap(self.part_a, b"var AROW%d = 0;" % k, b"var AROW%d = %d;" % (k, value))

    def shard_b(self, k, value):
        return _swap(self.part_b, b"var BROW%d = 0;" % k, b"var BROW%d = %d;" % (k, value))

    def _commit(self, tree, message, *paths):
        self._git(tree, "add", "--", *paths)
        self._git(tree, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", message)

    def pair_by_task_id(self, prefix):
        """两棵工作树，按任务号从小到大返回：组合按任务号的稳定顺序逐个三方移植，谁排在前面会影响结果。"""
        trees = [self.wt(prefix + "-x"), self.wt(prefix + "-y")]
        return sorted(trees, key=lambda tree: hot3.task_identity(tree, create=True)["taskId"])

    def publish(self, wt, *argv):
        """准备步骤走进程内入口（并发部分才起真进程）。"""
        code, _report, out = self.run_json(wt, list(argv))
        self.assertIn(code, (0, 3), out)
        return self.store()

    # ---------- 起进程 ----------
    def spawn(self, wt, *argv, wait=None, runner=False):
        """真子进程跑 <wt>/scripts/deploy_hot.py：真锁、真语法检查、真取证；报告写到各自的文件。"""
        if wait is None:
            wait = self.WAIT
        report = self.reports / ("r%03d.json" % len(self.kids))
        # --node：PATH 上没有 node 的机器（Windows 开发机常常只有宿主自带的 ZCode.exe）不指过去，每个子进程都以
        # VERIFICATION_FAILED「node --check 没跑成」收场（同 tests/test_hot3.py 的 node_args，每日巡检 2026-12-31）。
        # 放进 tail：直接起 deploy_hot.py 与经 barrier-runner.py 转手的两条路径都要带上。
        tail = ["--wait", str(wait), "--port", str(self.port), *argv, "--report-json", str(report), *node_args()]
        if runner:
            script = self.base / "barrier-runner.py"
            if not script.exists():
                script.write_text(BARRIER_RUNNER, encoding="utf-8")
            command = [sys.executable, "-B", str(script), str(wt), str(self.run), str(self.base / "barrier.json"), *tail]
        else:
            command = [sys.executable, "-B", str(Path(wt) / "scripts" / "deploy_hot.py"), "--runtime", str(self.run), *tail]
        # 子进程钉 UTF-8 且宽松解码：按区域代码页写出的中文结局一旦解不出，stdout 变 None、本函数自己的报错拼接先炸，
        # 真实结局被 TypeError 掩盖（同 tests/test_hot3_r2_requests.py 的做法）。
        kid = Proc(subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
                                    env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1"), creationflags=deploy_hot._NO_WINDOW),
                   report, argv)
        self.kids.append(kid)
        return kid

    @contextlib.contextmanager
    def herd(self):
        """起跑屏障：测试进程先拿着部署锁，把所有进程起到一半（它们都卡在取锁上），放锁的一刻一起冲进去。"""
        with deploy_hot.deploy_lock(self.run, timeout=5.0):
            yield

    def hook(self, step, gate):
        """让接下来起的（带钩子的那一个）进程停在 step 上，直到运行目录里出现门文件 gate。"""
        self.gates.append(gate)
        (self.run / HOOK).write_text(json.dumps({step: {"kind": "wait", "file": gate, "timeout": 90}}), encoding="utf-8")

    def unhook(self):
        (self.run / HOOK).unlink(missing_ok=True)

    def release(self, gate):
        (self.run / gate).write_text("go", encoding="utf-8")

    def until(self, cond, message, timeout=20.0):
        deadline = time.time() + timeout
        while not cond():
            self.assertLess(time.time(), deadline, message)
            time.sleep(0.01)

    def parked(self, kid, cond, label):
        """等子进程停在门上：先等它走到停点之前的落盘痕迹，再确认协议目录静默了一阵而进程还在。"""
        started = time.time()
        self.until(cond, "%s 没有走到停点" % label)
        last, since = self._fingerprint(), time.time()
        while time.time() - since < self.PARK:
            self.assertLess(time.time() - started, 40.0, "%s 一直没有停下来" % label)
            if not kid.running():   # 不能在断言消息里顺手调 done()：那会在这里等它退出
                self.fail("%s 在停点之前就退出了：%s" % (label, kid.done()[2][-600:]))
            time.sleep(0.02)
            now = self._fingerprint()
            if now != last:
                last, since = now, time.time()

    def _fingerprint(self):
        root = self.run / ".main-gen" / "hot3"
        rows = []
        for path in root.rglob("*"):
            try:
                if path.is_file():
                    stat = path.stat()
                    rows.append((str(path.relative_to(root)), stat.st_mtime_ns, stat.st_size))
            except OSError:
                continue   # 别的进程正在原子替换：跳过这一条
        return tuple(sorted(rows))

    def ordered(self, steps):
        """钉死完成顺序：上一步的事务已预留（在途）或已结束，才起下一步。返回每一步的 (退出码, 报告, 输出)。"""
        kids = []
        for wt, argv in steps:
            seen = self.tx_files()
            kid = self.spawn(wt, *argv)
            kids.append(kid)
            self.until(lambda: bool(self.tx_files() - seen) or not kid.running(), "进程没有留下事务日志就结束了")
        return [kid.done() for kid in kids]

    # ---------- 读协议状态 ----------
    def tx_files(self):
        return {p.name for p in (self.run / ".main-gen" / "hot3" / "tx").glob("*.json")}

    def tx_rows(self):
        return [_read_report(p) for p in sorted((self.run / ".main-gen" / "hot3" / "tx").glob("*.json"))]

    def committed(self, kind=None):
        """已提交的事务日志，按提交时刻从早到晚。"""
        rows = [row for row in self.tx_rows() if row.get("outcome") == "COMMITTED" and (kind is None or row["kind"] == kind)]
        return sorted(rows, key=lambda row: [p["at"] for p in row["phases"] if p["phase"] == "COMMITTED"][0])

    def pending_rows(self):
        store = hot3.Store(self.run)
        return [store.read_tx(tx_id) for tx_id in self.store()["pending"]]

    def assert_whole(self):
        """收尾不变量：权威清单可解析、没有未决事务、活动向量合法、磁盘等于活动组合、活动对象齐全。"""
        manifest = self.store()
        self.assertEqual(manifest["pending"], [], "没有未决事务")
        vector = manifest["composition"]["tasks"]
        for task_id, row in manifest["tasks"].items():
            if row.get("state") == "active" and row.get("rev"):
                self.assertEqual(vector.get(task_id), row["rev"], "活动任务的修订等于组合里的修订")
            else:
                self.assertNotIn(task_id, vector, "非活动任务不在组合里")
        for name, entry in manifest["composition"]["files"].items():
            if not entry.get("deleted"):
                self.assertEqual(hot3.disk_digest(self.run / name), entry.get("sha"), "%s 的磁盘字节不等于活动组合" % name)
        store = hot3.Store(self.run)
        gone = [sha for sha in hot3.object_refs(manifest) if not store.has(sha)]
        self.assertEqual(gone, [], "活动组合引用的对象必须都在（分片表里缺的＝产品缺陷 D2，见 NOTES.md）")
        return manifest

    def assert_replays(self, manifest):
        """独立重新组合（只读冻结对象）的结果与当前运行内容一致。"""
        store = hot3.Store(self.run)
        revs = {t: store.read_rev(t, r) for t, r in manifest["composition"]["tasks"].items()}
        outcome = hot3.compose(store, deploy_hot, manifest["baseline"], hot3.ordered_revs(revs, deploy_hot, self.repo), tool_dir=self.repo,
                               registry={}, runtime_dir=None, check_syntax=False)
        self.assertTrue(outcome["ok"], outcome.get("conflicts"))
        self.assertEqual(outcome["composition"]["contentDigest"], manifest["composition"]["contentDigest"])

    def landed(self, result, label):
        """这一次发布落地了（已生效或待验证）。"""
        code, report, out = result
        hint = "（结局 CORRUPT：产品缺陷 D1，见 NOTES.md）" if report and report.get("outcome") == "CORRUPT" else ""
        self.assertIn(code, (0, 3), "%s 应当落地，退出码 %d%s\n%s" % (label, code, hint, out[-1200:]))
        return report

    def verify(self, wt):
        """真进程 --verify：对象没有缺失、磁盘投影与活动组合一致（没有活的监督核，结论最多是 UNVERIFIED）。"""
        code, report, out = self.spawn(wt, "--verify", wait=0).done()
        self.assertIn(code, (0, 3), out)
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)
        self.assertEqual(report["recovery"]["problems"], [], out)
        self.assertEqual(report["recovery"]["drift"], [], out)
        self.assertEqual(report["recovery"]["pending"], [], out)


class Hot3MultiprocessTests(Hot3MultiprocessFixture):

    # ---------- W01：同时发布互不相交的文件 ----------
    def test_w01_ten_worktrees_deploy_disjoint_files_at_once(self):
        """W01：10 棵工作树同时发布互不相交的文件（zusage.py 与 turn-stats.js 各自的行、两个分片、两个业务域）⇒ 全部落地，
        权威清单合法，--verify 没有缺失对象。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%02d" % k) for k in range(10)]
        files = {0: "zusage.py", 1: "zusage.py", 6: "overlay.js", 7: "overlay.js", 8: "domain-git.cjs", 9: "domain-settings.cjs"}
        plan = []
        for k, tree in enumerate(trees):
            if k < 2:
                _write(tree, "zusage.py", self.py_row(k, 10 + k))
            elif k < 6:
                _write(tree, "turn-stats.js", self.ts_row(k - 2, 10 + k))
            elif k == 6:
                _write(tree, "src/overlay/01-part-a.js", self.shard_a(0, 16))
            elif k == 7:
                _write(tree, "src/overlay/02-part-b.js", self.shard_b(0, 17))
            elif k == 8:
                _write(tree, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 18"))
            else:
                _write(tree, "domain-settings.cjs", DOMAIN_SETTINGS.replace(b"api: {}", b"api: { x: 19 }"))
            plan.append((tree, files.get(k, "turn-stats.js")))
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w01", "--files", name) for tree, name in plan]
        for k, kid in enumerate(kids):
            self.landed(kid.done(), "wt-%02d" % k)
        py = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ROW0 = 10", py)
        self.assertIn(b"ROW1 = 11", py)
        ts = (self.run / "turn-stats.js").read_bytes()
        for k in range(2, 6):
            self.assertIn(b"var ROW%d = %d;" % (k - 2, 10 + k), ts)
        overlay = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var AROW0 = 16;", overlay)
        self.assertIn(b"var BROW0 = 17;", overlay)
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT.replace(b"cap: 60", b"cap: 18"))
        self.assertEqual((self.run / "domain-settings.cjs").read_bytes(), DOMAIN_SETTINGS.replace(b"api: {}", b"api: { x: 19 }"))
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 10, "10 次发布各建一代")
        self.assertEqual(sorted(manifest["composition"]["tasks"]), sorted(self.task_id(tree) for tree in trees))
        self.assert_replays(manifest)
        self.verify(self.repo)

    @unittest.skipUnless(STRESS, "ZU_HOT3_R2_STRESS=1 才跑 20 棵工作树的压力场景")
    def test_w01_stress_twenty_worktrees_at_once(self):
        """W01（压力）：20 棵工作树同时发布各自的一行。"""
        self.adopt(self.repo)
        trees = [self.wt("stress-%02d" % k) for k in range(20)]
        for k, tree in enumerate(trees):
            if k < 8:
                _write(tree, "zusage.py", self.py_row(k, 30 + k))
            else:
                _write(tree, "turn-stats.js", self.ts_row(k - 4, 30 + k))
        with self.herd():
            # 8 个改 zusage.py 的发布各要在途约 5 秒（常驻 Python 取证）：等待窗得容得下整条队伍
            kids = [self.spawn(tree, "--reason", "stress", "--files", "zusage.py" if k < 8 else "turn-stats.js", wait=180)
                    for k, tree in enumerate(trees)]
        for k, kid in enumerate(kids):
            self.landed(kid.done(240), "stress-%02d" % k)
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 20)
        self.assert_replays(manifest)
        self.verify(self.repo)

    def test_w01_defect_commit_sweep_breaks_an_unrelated_lock_free_deploy(self):
        """W01／产品缺陷 D1（写作时稳定失败，已修）：P 提交后「随手收走」上一代的 overlay.js 产物时，另一个与 overlay 无关的发布者 Q 正在无锁组合里
        复用同一个对象（投影时定下它的摘要，随后才按摘要回读）⇒ 早先 Q 报 CORRUPT「对象缺失」。
        现在：刚被复用的产物有几秒宽限期不收；真被收走了也按「重读清单重算」恢复（这里把产物拨旧，逼出这条路径）。
        Q 只发布 turn-stats.js 与 zusage.py，不该因为别人的 overlay 提交而失败。"""
        self.adopt(self.repo)
        r, p, q = self.wt("wt-r"), self.wt("wt-p"), self.wt("wt-q")
        _write(r, "src/overlay/01-part-a.js", self.shard_a(0, 111))
        self.publish(r, "--reason", "r", "--files", "overlay.js")
        obj = hot3.Store(self.run).object_path(self.store()["composition"]["files"]["overlay.js"]["sha"])
        _write(p, "src/overlay/02-part-b.js", self.shard_b(0, 222))
        _write(q, "turn-stats.js", self.ts_row(0, 5))
        _write(q, "zusage.py", _swap(self.py, b"OMEGA = 1", b"OMEGA = 5"))
        self.gates += ["gate-p", "gate-q"]
        self.hook("commit:between", "gate-p")
        committer = self.spawn(p, "--reason", "p", "--files", "overlay.js", wait=0)
        self.parked(committer, lambda: any(row.get("outcome") == "COMMITTED" for row in self.pending_rows()), "P")
        (self.run / HOOK).write_text(json.dumps({"compose:projected": {"kind": "wait", "file": "gate-q", "timeout": 90}}),
                                     encoding="utf-8")   # P 已经过了组合：这道门只拦得住接下来起的 Q
        old = time.time() - 3600
        os.utime(str(obj), (old, old))   # 上一代产物早已没人复用：P 提交后会立刻收走它
        candidate = self.run / ".main-gen" / "hot3" / "candidates" / (hot3.task_identity(q, create=True)["taskId"] + ".json")
        peer = self.spawn(q, "--reason", "q", "--files", "turn-stats.js", "zusage.py", wait=0)
        self.parked(peer, candidate.exists, "投影刚做完、还没按摘要回读的 Q")
        self.release("gate-p")   # 此刻放行 P：它切换权威清单，并收走 Q 刚刚才复用过的那个对象
        self.landed(committer.done(), "P")
        self.assertFalse(obj.exists(), "P 收走了上一代产物")
        self.release("gate-q")   # Q 回读时对象已经不在：重读清单重算，不是 CORRUPT
        self.unhook()
        self.landed(peer.done(), "只发布 turn-stats.js 与 zusage.py 的 Q")
        self.assertIn(b"var ROW0 = 5;", (self.run / "turn-stats.js").read_bytes())
        self.assertIn(b"OMEGA = 5", (self.run / "zusage.py").read_bytes())
        self.assert_whole()

    # ---------- W02：overlay 的不同分片 ----------
    def test_w02_many_worktrees_change_different_overlay_shards_at_once(self):
        """W02：5 棵树同时改 overlay——两棵改 01-part-a.js（各自的行），三棵改 02-part-b.js（各自的行）⇒ 产物验证通过，
        运行目录的 overlay.js 含全部贡献，权威清单引用的对象都在（写作时是产品缺陷 D2：两个任务改同一个分片、三方合并出来的
        分片字节没入库，权威清单引用缺失对象；已修）。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%d" % k) for k in range(5)]
        shards = [("01-part-a.js", _swap(self.shard_a(0, 1), b"var A = 1;", b"var A = 11;")),   # 第一棵顺手改 var A 那一行
                  ("01-part-a.js", self.shard_a(1, 2)),
                  ("02-part-b.js", _swap(self.shard_b(0, 3), b"var B = 1;", b"var B = 22;")),   # 第三棵顺手改 var B 那一行
                  ("02-part-b.js", self.shard_b(1, 4)),
                  ("02-part-b.js", self.shard_b(2, 5))]
        for tree, (name, data) in zip(trees, shards):
            _write(tree, "src/overlay/" + name, data)
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w02", "--files", "overlay.js") for tree in trees]
        for k, kid in enumerate(kids):
            self.landed(kid.done(), "wt-%d" % k)
        merged = self.base / "merged"
        part_a = _swap(shards[0][1], b"var AROW1 = 0;", b"var AROW1 = 2;")
        part_b = _swap(_swap(shards[2][1], b"var BROW1 = 0;", b"var BROW1 = 4;"), b"var BROW2 = 0;", b"var BROW2 = 5;")
        _write(merged, "src/overlay/01-part-a.js", part_a)
        _write(merged, "src/overlay/02-part-b.js", part_b)
        expected, err = deploy_hot.assemble_bundle_from_tree(merged, "overlay.js")
        self.assertIsNotNone(expected, err)
        self.assertEqual((self.run / "overlay.js").read_bytes(), expected, "运行目录的产物＝可信构建器按合并后的分片重建的结果")
        manifest = self.assert_whole()
        self.assertEqual(sorted(manifest["composition"]["files"]["overlay.js"]["members"]),
                         sorted(self.task_id(tree) for tree in trees))
        self.assert_replays(manifest)

    # ---------- W03：同一文件的不同行，各种完成顺序 ----------
    def test_w03_three_tasks_edit_different_lines_of_one_file_in_every_order(self):
        """W03：三个任务改 turn-stats.js 的不同行（三方合并）；6 种完成顺序各跑一遍，产物逐字节相同（可重复构建）。"""
        expected = self.ts
        for k in range(3):
            expected = _swap(expected, b"var ROW%d = 0;" % k, b"var ROW%d = %d;" % (k, 10 + k))

        def run_order(case, order):
            case.adopt(case.repo)
            trees = {}
            for index, name in enumerate("abc"):
                trees[name] = case.wt("w03-" + name)
                _write(trees[name], "turn-stats.js", case.ts_row(index, 10 + index))
            results = case.ordered([(trees[name], ["--reason", "w03", "--files", "turn-stats.js"]) for name in order])
            stamps = []
            for name, result in zip(order, results):
                case.landed(result, name)
                stamps.append([p["at"] for p in hot3.Store(case.run).read_tx(result[1]["tx"]["txId"])["phases"]
                               if p["phase"] == "COMMITTED"][0])
            case.assertEqual(stamps, sorted(stamps), "三个事务按给定的先后提交：" + "".join(order))
            manifest = case.assert_whole()
            case.assert_replays(manifest)
            return (case.run / "turn-stats.js").read_bytes(), manifest["composition"]["contentDigest"], manifest["generation"]

        products = [_in_fresh_runtime(type(self), lambda case, order=order: run_order(case, order))
                    for order in itertools.permutations("abc")]
        self.assertEqual(products[0][0], expected)
        self.assertTrue(all(product[0] == products[0][0] for product in products), "6 种完成顺序的产物逐字节相同")
        self.assertEqual({product[1] for product in products}, {products[0][1]}, "内容摘要一致")
        self.assertEqual({product[2] for product in products}, {3}, "每种顺序都是三次发布建三代")

    # ---------- W04：同一行 ⇒ CONFLICT ----------
    def test_w04_two_worktrees_change_the_same_line_and_the_loser_gets_conflict(self):
        """W04：两棵树改 turn-stats.js 的同一行 ⇒ 一方提交、另一方明确的 CONFLICT（退出码 1），胜出方的内容保留、不被静默
        覆盖；另外两棵改别的行照常落地。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%d" % k) for k in range(4)]
        for k, tree in enumerate(trees):
            _write(tree, "turn-stats.js", self.ts_row(0 if k < 2 else k, k + 1))
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w04", "--files", "turn-stats.js") for tree in trees]
        results = [kid.done() for kid in kids]
        codes = [result[0] for result in results]
        self.assertEqual(sorted(codes[:2]), [1, 3], "同一行的两方：一方提交、一方冲突：%s" % [r[2][-300:] for r in results[:2]])
        winner, loser = (0, 1) if codes[0] == 3 else (1, 0)
        self.landed(results[winner], "胜出方")
        self.landed(results[2], "wt-2")
        self.landed(results[3], "wt-3")
        code, report, out = results[loser]
        self.assertEqual((code, report["outcome"]), (1, "CONFLICT"), out)
        row = report["detail"]["conflicts"][0]
        self.assertEqual((row["kind"], row["file"]), ("MODIFY_vs_MODIFY", "turn-stats.js"))
        # 冲突报告里 task 是被拒的候选、members 是这个文件此刻的归属成员：两者合起来必须把交战双方都点到
        self.assertLessEqual({self.task_id(trees[winner]), self.task_id(trees[loser])}, {row["task"], *row["members"]},
                             "冲突双方都点名")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = %d;" % (winner + 1), text, "胜出方的内容保留")
        self.assertNotIn(b"var ROW0 = %d;" % (loser + 1), text, "失败方没有写入")
        manifest = self.assert_whole()
        ids = {self.task_id(tree) for tree in trees}
        self.assertEqual(set(manifest["composition"]["tasks"]), ids - {self.task_id(trees[loser])})
        self.assertEqual(manifest["generation"], 3)
        self.assertEqual(len(self.committed("deploy")), 3, "失败方没有留下已提交的事务")

    # ---------- W05：不回读同伴的活树 ----------
    def test_w05_b_never_reads_a_s_unpublished_broken_edit(self):
        """W05：A 发布 A1 之后，A 的工作树里是语法错误的新代码；B 此时部署（A 自己也在试着发布那份坏代码）⇒ B 成功，
        运行目录里是 A 发布过的 A1 加 B 的改动，没有 A 的坏字节。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        a1 = _swap(self.py, b"ALPHA = 1", b"ALPHA = 111")
        _write(a, "zusage.py", a1)
        _write(a, "src/overlay/01-part-a.js", _swap(self.shard_a(0, 111), b"var A = 1;", b"var A = 111;"))
        self.publish(a, "--reason", "a1", "--files", "zusage.py", "overlay.js")
        broken_py, broken_shard = a1 + b"def broken(:\n", b"var A = ((( broken\n"
        _write(a, "zusage.py", broken_py)
        _write(a, "src/overlay/01-part-a.js", broken_shard)
        _write(b, "zusage.py", _swap(self.py, b"OMEGA = 1", b"OMEGA = 222"))
        _write(b, "src/overlay/02-part-b.js", _swap(self.shard_b(0, 222), b"var B = 1;", b"var B = 222;"))
        with self.herd():
            kids = [self.spawn(a, "--reason", "a2-broken", "--files", "zusage.py", "overlay.js"),
                    self.spawn(b, "--reason", "b1", "--files", "zusage.py", "overlay.js")]
        self.landed(kids[1].done(), "B")
        code, report, out = kids[0].done()
        self.assertEqual((code, report["outcome"]), (1, "VERIFICATION_FAILED"), "A 自己的坏代码发不出去：%s" % out[-600:])
        py = (self.run / "zusage.py").read_bytes()
        compile(py, "zusage.py", "exec")
        self.assertIn(b"ALPHA = 111", py, "组合里仍是 A 发布过的 A1")
        self.assertIn(b"OMEGA = 222", py)
        self.assertNotIn(b"broken", py, "A 未发布的活树改动没有被带入")
        overlay = (self.run / "overlay.js").read_bytes()
        self.assertIn(b"var A = 111;", overlay)
        self.assertIn(b"var B = 222;", overlay)
        self.assertNotIn(b"broken", overlay)
        self.assertEqual((a / "zusage.py").read_bytes(), broken_py, "没改任何工作树")
        self.assertEqual((a / "src" / "overlay" / "01-part-a.js").read_bytes(), broken_shard)
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 2, "A 的坏代码没有建代")

    # ---------- W06：强制完成顺序 ----------
    def test_w06_forced_completion_orders_give_one_content_digest(self):
        """W06：A、B、C 同时部署（turn-stats.js、overlay 分片、业务域文件各一项），用屏障钉死 3 种完成顺序 ⇒ 内容摘要一致。"""
        def run_order(case, order):
            case.adopt(case.repo)
            trees = {"a": case.wt("w06-a"), "b": case.wt("w06-b"), "c": case.wt("w06-c")}
            _write(trees["a"], "turn-stats.js", case.ts_row(0, 1))
            _write(trees["b"], "src/overlay/01-part-a.js", case.shard_a(0, 2))
            _write(trees["c"], "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 3"))
            files = {"a": "turn-stats.js", "b": "overlay.js", "c": "domain-git.cjs"}
            results = case.ordered([(trees[name], ["--reason", "w06-" + name, "--files", files[name]]) for name in order])
            for name, result in zip(order, results):
                case.landed(result, name)
            manifest = case.assert_whole()
            case.assert_replays(manifest)
            return manifest["composition"]["contentDigest"], manifest["generation"]

        products = [_in_fresh_runtime(type(self), lambda case, order=order: run_order(case, order))
                    for order in ("abc", "cba", "bca")]
        self.assertEqual({product[0] for product in products}, {products[0][0]}, "三种完成顺序的内容摘要一致")
        self.assertEqual({product[1] for product in products}, {3}, "每种顺序都是三次发布建三代")

    def test_w06_ten_worktrees_two_herds_give_one_content_digest(self):
        """W06（10 棵）：同一批 10 个互不相交的发布，在两套全新的运行目录里各让 10 个进程同时冲一次锁（完成顺序各自随机）
        ⇒ 终态逐字节相同。"""
        def run_herd(case, tag):
            case.adopt(case.repo)
            trees = [case.wt("%s-%02d" % (tag, k)) for k in range(10)]
            for k, tree in enumerate(trees):
                _write(tree, "turn-stats.js", case.ts_row(k, k + 1))
            with case.herd():
                kids = [case.spawn(tree, "--reason", "w06", "--files", "turn-stats.js") for tree in trees]
            for k, kid in enumerate(kids):
                case.landed(kid.done(), "%s-%02d" % (tag, k))
            manifest = case.assert_whole()
            case.assert_replays(manifest)
            return (case.run / "turn-stats.js").read_bytes(), manifest["composition"]["contentDigest"]

        first = _in_fresh_runtime(type(self), lambda case: run_herd(case, "first"))
        second = _in_fresh_runtime(type(self), lambda case: run_herd(case, "second"))
        expected = self.ts
        for k in range(10):
            expected = _swap(expected, b"var ROW%d = 0;" % k, b"var ROW%d = %d;" % (k, k + 1))
        self.assertEqual(first[0], expected)
        self.assertEqual(first, second, "两次并发发布的终态内容与摘要相同")

    # ---------- W07：回滚期间别的任务先提交 ----------
    def test_w07_b_commits_first_while_a_rollback_is_waiting_and_both_take_effect(self):
        """W07：A 的回滚已记下操作意图、正在锁外等 B 的在途事务；B 的新修订先提交 ⇒ B 的修订保留，A 的回滚照常生效
        （退回上一个修订）。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        for value in (11, 22):
            _write(a, "turn-stats.js", self.ts_row(0, value))
            self.publish(a, "--reason", "a%d" % value, "--files", "turn-stats.js")
        task_a = self.task_id(a)
        a1 = self.store()["tasks"][task_a]["history"][0]["rev"]
        _write(b, "turn-stats.js", self.ts_row(1, 5))
        self.hook("evidence:after", "gate-b")
        peer = self.spawn(b, "--reason", "b2", "--files", "turn-stats.js", wait=0)
        self.parked(peer, lambda: any("ACTIVATED" in [p["phase"] for p in row["phases"]] for row in self.pending_rows()), "B2")
        marker = self.base / "barrier.json"
        marker.unlink(missing_ok=True)
        rollback = self.spawn(a, "--rollback", "--reason", "rb-a", wait=20, runner=True)
        self.until(marker.exists, "A 的回滚没有进入锁外等待")
        self.release("gate-b")
        self.unhook()
        self.landed(peer.done(), "B2")
        self.landed(rollback.done(), "A 的回滚")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), _swap(self.ts_row(0, 11), b"var ROW1 = 0;", b"var ROW1 = 5;"))
        tasks = self.store()["tasks"]
        self.assertEqual(tasks[task_a]["rev"], a1, "A 退回上一个修订")
        self.assertEqual(tasks[self.task_id(b)]["state"], "active", "B 仍在活动")
        tail = self.committed()[-2:]
        self.assertEqual([row["reason"] for row in tail], ["b2", "rb-a"], "B 先提交、回滚后提交")
        self.assertEqual(tail[1]["base"]["generation"], tail[0]["base"]["generation"] + 1, "回滚是在 B 的新一代上重算后提交的")
        self.assert_whole()

    # ---------- W08：等过自己新修订的回滚必须 STALE ----------
    def test_w08_rollback_that_waited_for_its_own_new_revision_is_stale(self):
        """W08：A 的新修订 A3 的事务在途（所有者活着），此时发起 A 的回滚；A3 先提交 ⇒ 回滚等它到终态后必须 STALE、无写入。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        for value in (10, 20):
            _write(a, "turn-stats.js", self.ts_row(0, value))
            self.publish(a, "--reason", "a%d" % value, "--files", "turn-stats.js")
        _write(a, "turn-stats.js", self.ts_row(0, 30))
        self.hook("evidence:after", "gate-a3")
        fresh = self.spawn(a, "--reason", "a30", "--files", "turn-stats.js", wait=0)
        self.parked(fresh, lambda: len(self.pending_rows()) == 1, "A3")
        marker = self.base / "barrier.json"
        marker.unlink(missing_ok=True)
        rollback = self.spawn(a, "--rollback", "--reason", "rb", wait=20, runner=True)
        self.until(marker.exists, "回滚没有进入锁外等待")
        self.release("gate-a3")
        self.unhook()
        self.landed(fresh.done(), "A3")
        code, report, out = rollback.done()
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 30), "新修订 A3 保留")
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 3, "过期的回滚没有建代")
        self.assertEqual([row for row in self.tx_rows() if row["kind"] == "rollback"], [], "过期的回滚没有留下事务")
        self.assertEqual(manifest["tasks"][self.task_id(a)]["rev"], self.committed("deploy")[-1]["vectorChange"][self.task_id(a)]["rev"])

    # ---------- W09／W10：--request-id ----------
    def test_w09_same_request_id_from_many_processes_takes_effect_once(self):
        """W09：5 个进程从同一棵树同时提交完全相同的 --request-id（同一任务、同参数）⇒ 只生效一次：恰好一个事务提交，
        其余都是重放，generation 只前进一代。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", self.ts_row(0, 9))
        with self.herd():
            kids = [self.spawn(a, "--reason", "w09", "--request-id", "once", "--files", "turn-stats.js") for _ in range(5)]
        results = [kid.done() for kid in kids]
        fresh = [result for result in results if not result[1].get("replayed")]
        self.assertEqual(len(fresh), 1, "恰好一个进程真的执行：%s" % [(r[0], r[1].get("outcome"), r[1].get("replayed")) for r in results])
        self.landed(fresh[0], "生效的那一次")
        for code, report, out in results:
            if report.get("replayed"):
                self.assertEqual(code, 3, out)
                self.assertEqual(report["tx"]["txId"], fresh[0][1]["tx"]["txId"], "重放返回原始事务号")
        self.assertEqual(len(self.committed("deploy")), 1, "恰好一个事务提交")
        self.assertEqual(self.store()["generation"], 1, "generation 只前进该前进的步数")
        self.assertEqual(len(list((self.run / ".main-gen" / "hot3" / "requests").glob("*.json"))), 1, "只有一份请求声明")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 9))
        self.assert_whole()

    def test_w10_the_same_request_id_in_different_worktrees_are_independent(self):
        """W10：三棵工作树用同一个 --request-id 各自部署 ⇒ 各自独立完成，互不重放对方的结果。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%d" % k) for k in range(3)]
        for k, tree in enumerate(trees):
            _write(tree, "turn-stats.js", self.ts_row(k, k + 1))
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w10", "--request-id", "common", "--files", "turn-stats.js") for tree in trees]
        keys = set()
        for k, kid in enumerate(kids):
            report = self.landed(kid.done(), "wt-%d" % k)
            self.assertFalse(report["replayed"], "别的任务的请求没有被当成重复提交")
            self.assertEqual(report["task"]["taskId"], self.task_id(trees[k]))
            keys.add(report["request"]["requestKey"])
        self.assertEqual(len(keys), 3, "三棵树是三个请求身份")
        self.assertEqual(len(self.committed("deploy")), 3)
        self.assertEqual(self.store()["generation"], 3)
        text = (self.run / "turn-stats.js").read_bytes()
        for k in range(3):
            self.assertIn(b"var ROW%d = %d;" % (k, k + 1), text)
        self.assert_whole()

    # ---------- W11：同字节 ----------
    def test_w11_same_bytes_from_two_tasks_survive_suspending_one(self):
        """W11：A、B 发布的内容相同 ⇒ 一个提交、另一个等效；之后暂停 A，B 的贡献仍在、没有伪热更新。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        for tree in (a, b):
            _write(tree, "turn-stats.js", self.ts_row(0, 9))
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w11", "--files", "turn-stats.js") for tree in (a, b)]
        results = [kid.done() for kid in kids]
        self.assertEqual(sorted(result[0] for result in results), [0, 3], "一个提交、一个等效：%s" % [r[2][-200:] for r in results])
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 9))
        self.assertEqual(sorted(self.store()["composition"]["files"]["turn-stats.js"]["members"]),
                         sorted([self.task_id(a), self.task_id(b)]), "相同字节去重但保留双归属")
        before = (self.run / "turn-stats.js").stat().st_mtime_ns
        code, report, out = self.spawn(b, "--suspend", "wt-a", "--reason", "pause-a", wait=0).done()
        self.assertEqual((code, report["outcome"]), (0, "EQUIVALENT"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 9), "内容仍在")
        self.assertEqual((self.run / "turn-stats.js").stat().st_mtime_ns, before, "没有伪热更新")
        manifest = self.assert_whole()
        self.assertEqual(manifest["composition"]["files"]["turn-stats.js"]["members"], [self.task_id(b)])
        self.assertEqual(manifest["generation"], 1)

    # ---------- W12：工作树被删 ----------
    def test_w12_removed_worktree_keeps_its_last_frozen_snapshot_replayable(self):
        """W12：A 的工作树被 git worktree remove --force 之后 B 继续部署 ⇒ A 最后成功的冻结快照仍可重放（独立重组合一致）。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "turn-stats.js", self.ts_row(0, 7))
        _write(a, "src/overlay/03-from-a.js", b"var FROM_A = 1;\n")
        self.publish(a, "--reason", "a1", "--files", "turn-stats.js", "overlay.js")
        task_a = self.task_id(a)
        rev_a = self.store()["tasks"][task_a]["rev"]
        self._git(self.repo, "worktree", "remove", "--force", str(a))
        _write(b, "turn-stats.js", self.ts_row(1, 8))
        self.landed(self.spawn(b, "--reason", "b1", "--files", "turn-stats.js").done(), "B")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = 7;", text, "已删除工作树的贡献还在")
        self.assertIn(b"var ROW1 = 8;", text)
        self.assertIn(b"var FROM_A = 1;", (self.run / "overlay.js").read_bytes())
        row = self.store()["tasks"][task_a]
        self.assertEqual((row["state"], row["rev"]), ("active", rev_a), "已删除工作树的旧任务没被牵动")
        manifest = self.assert_whole()
        self.assert_replays(manifest)
        self.verify(b)

    # ---------- W13：合入主干 ----------
    def _merged_upstream(self, upstream_task_first):
        """A 的分支合进 main；B 从合入之后的主干出发、在 A 加过的那一行后面再加一行。upstream_task_first 决定谁的
        任务号排在前面（组合时先移植谁）。返回 (A, B, A 发布的内容)。"""
        low, high = self.pair_by_task_id("w13")
        a, b = (low, high) if upstream_task_first else (high, low)
        self._git(a, "checkout", "-q", "-b", "feature-a")
        full = _swap(self.py, b"OMEGA = 1", b"OMEGA = 7") + b"EXTRA = 1\n"
        _write(a, "zusage.py", full)
        self._commit(a, "a-full", "zusage.py")
        self.publish(a, "--reason", "a1", "--files", "zusage.py")
        self._git(self.repo, "merge", "--no-ff", "-q", "feature-a")
        self._git(b, "checkout", "-q", "--detach", "main")
        _write(b, "zusage.py", full + b"EXTRA2 = 1\n")
        return a, b, full

    def test_w13_merge_into_main_does_not_double_a_contribution(self):
        """W13：A 的分支合进 main 之后，B（从新主干拉出、全量发布）与 C 同时部署 ⇒ A 的贡献不重复叠加。"""
        self.adopt(self.repo)
        _a, b, full = self._merged_upstream(upstream_task_first=True)
        c = self.wt("wt-c")
        _write(c, "turn-stats.js", self.ts_row(0, 3))
        with self.herd():
            kids = [self.spawn(b, "--reason", "b1"), self.spawn(c, "--reason", "c1", "--files", "turn-stats.js")]
        self.landed(kids[0].done(), "B（全量发布）")
        self.landed(kids[1].done(), "C")
        py = (self.run / "zusage.py").read_bytes()
        self.assertEqual(py.count(b"EXTRA = 1"), 1, "A 的贡献只叠加一次")
        self.assertEqual(py, full + b"EXTRA2 = 1\n")
        self.assertIn(b"var ROW0 = 3;", (self.run / "turn-stats.js").read_bytes())
        manifest = self.assert_whole()
        self.assert_replays(manifest)

    def test_w13_defect_task_forked_after_a_peer_merged_upstream_is_blocked_by_task_order(self):
        """W13／产品缺陷 D3（写作时稳定失败，已修）：B 的分叉点（合入之后的主干）已经带着 A 的改动。组合按任务号排序逐个三方移植，
        B 排在 A 前面时，B 的增量先落到还没有 A 改动的组合上，随后 A 的增量与它撞在同一处 ⇒ 只因任务号先后而起的假 CONFLICT
        （任务号顺序相反时同样的两棵树能发布）。"""
        self.adopt(self.repo)
        _a, b, full = self._merged_upstream(upstream_task_first=False)
        result = self.spawn(b, "--reason", "b1").done()
        self.landed(result, "B（全量发布）")
        py = (self.run / "zusage.py").read_bytes()
        self.assertEqual(py.count(b"EXTRA = 1"), 1, "A 的贡献只叠加一次")
        self.assertEqual(py, full + b"EXTRA2 = 1\n")
        manifest = self.assert_whole()
        self.assert_replays(manifest)

    # ---------- W14：rebase／cherry-pick 之后 ----------
    def test_w14a_rebase_onto_an_unrelated_main_change_carries_the_residual_once(self):
        """W14（rebase，规格 §2.3「残差替换上一版」）：主干前进了一步无关改动，A rebase 上去再发布 ⇒ 等效、修订换成按新分叉点
        冻结的；贡献原样带过去一次，主干那步无关改动不随任务进来；同时发布的 B 照常落地。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        self._git(a, "checkout", "-q", "-b", "feature-a")
        full = _swap(self.py, b"OMEGA = 1", b"OMEGA = 7") + b"EXTRA = 1\n"
        _write(a, "zusage.py", full)
        self._commit(a, "a-full", "zusage.py")
        self.publish(a, "--reason", "a1", "--files", "zusage.py")
        task_a = self.task_id(a)
        old = self.store()["tasks"][task_a]["rev"]
        _write(self.repo, "turn-stats.js", _swap(self.ts, b"var ROW15 = 0;", b"var ROW15 = 99;"))
        self._commit(self.repo, "main moves on", "turn-stats.js")
        self._git(a, "rebase", "-q", "main")
        self.assertEqual((a / "zusage.py").read_bytes(), full)
        b = self.wt("wt-b")
        _write(b, "turn-stats.js", self.ts_row(1, 4))
        with self.herd():
            kids = [self.spawn(a, "--reason", "a2", "--files", "zusage.py"),
                    self.spawn(b, "--reason", "b1", "--files", "turn-stats.js")]
        code, report, out = kids[0].done()
        self.assertEqual((code, report["outcome"]), (0, "EQUIVALENT"), out)
        self.landed(kids[1].done(), "B")
        self.assertNotEqual(self.store()["tasks"][task_a]["rev"], old, "按新分叉点重新冻结的修订替换上一版")
        py = (self.run / "zusage.py").read_bytes()
        self.assertEqual(py.count(b"EXTRA = 1"), 1, "贡献不重复")
        self.assertEqual(py, full)
        ts = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW1 = 4;", ts, "B 的贡献保留")
        self.assertIn(b"var ROW15 = 0;", ts, "主干那步无关改动不随任务进来")
        manifest = self.assert_whole()
        self.assert_replays(manifest)

    def test_w14b_partial_cherry_pick_upstream_keeps_the_contribution_as_is(self):
        """W14（cherry-pick，规格 §2.3「证明不了 ⇒ FORK_MOVED」）：上游只摘走了 A 的一部分改动，A rebase 后再发布 ⇒ 贡献保持
        现状、没有写入；同时发布的 C 照常落地。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        self._git(a, "checkout", "-q", "-b", "feature-a")
        full = _swap(self.py, b"ALPHA = 1", b"ALPHA = 7") + b"EXTRA = 1\n"
        _write(a, "zusage.py", full)
        self._commit(a, "a-full", "zusage.py")
        self.publish(a, "--reason", "a1", "--files", "zusage.py")
        task_a = self.task_id(a)
        active = self.store()["tasks"][task_a]["rev"]
        _write(self.repo, "zusage.py", self.py + b"EXTRA = 1\n")   # 上游只摘走了 EXTRA 那一行
        self._commit(self.repo, "upstream picks part", "zusage.py")
        self._git(a, "rebase", "-q", "main")
        self.assertEqual((a / "zusage.py").read_bytes(), full)
        c = self.wt("wt-c")
        _write(c, "turn-stats.js", self.ts_row(2, 6))
        with self.herd():
            kids = [self.spawn(a, "--reason", "a2", "--files", "zusage.py"),
                    self.spawn(c, "--reason", "c1", "--files", "turn-stats.js")]
        code, report, out = kids[0].done()
        self.assertEqual((code, report["outcome"]), (1, "FORK_MOVED"), out)
        self.landed(kids[1].done(), "C")
        self.assertEqual(self.store()["tasks"][task_a]["rev"], active, "A 的活动修订没动")
        self.assertEqual((self.run / "zusage.py").read_bytes(), full, "上一版加过的 EXTRA 行没有被残差替换掉")
        self.assertIn(b"var ROW2 = 6;", (self.run / "turn-stats.js").read_bytes())
        manifest = self.assert_whole()
        self.assert_replays(manifest)

    # ---------- W15：相同候选内容 ----------
    def test_w15_identical_candidates_from_two_worktrees_dedupe_in_the_store(self):
        """W15：两棵树同时带来相同的内容（同一个新分片）⇒ 对象库里只有一份、不重复激活；后到者等效、不重写。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        same = b"var SAME = 1;\n"
        for tree in (a, b):
            _write(tree, "src/overlay/03-same.js", same)
        with self.herd():
            kids = [self.spawn(tree, "--reason", "w15", "--files", "overlay.js") for tree in (a, b)]
        results = [kid.done() for kid in kids]
        self.assertEqual(sorted(result[0] for result in results), [0, 3], "一个提交、一个等效：%s" % [r[2][-200:] for r in results])
        txs = self.committed("deploy")
        self.assertEqual([bool(tx["equivalent"]) for tx in txs], [False, True])
        self.assertEqual(txs[1]["writes"], [], "同字节不重写")
        store = hot3.Store(self.run)
        objects, stale_tmp, odd = hot3.list_objects(store)
        sha = hot3.bytes_digest(same)
        self.assertIn(sha, objects)
        self.assertEqual((objects[sha]["nlink"], objects[sha]["regular"]), (1, True), "分片对象只有一份、形状完好")
        product = self.store()["composition"]["files"]["overlay.js"]["sha"]
        self.assertEqual(objects[product]["nlink"], 1, "产物对象只有一份")
        self.assertEqual((stale_tmp, odd), ([], []), "对象库里没有残留的临时文件")
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 1, "不重复激活")
        self.assertEqual(sorted(manifest["composition"]["files"]["overlay.js"]["members"]),
                         sorted([self.task_id(a), self.task_id(b)]))

    # ---------- W16：工作树被改名／移动／同名重建 ----------
    def test_w16_moved_and_rebuilt_worktrees_are_never_mistaken_for_the_old_task(self):
        """W16：A 的工作树被 git worktree move 改了名，原路径上同名重建了一棵新树；两棵树同时部署 ⇒ 被移走的还是原来的任务
        （带着自己的历史），新树是另一个任务，不接管旧任务。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", self.ts_row(0, 11))
        self.publish(a, "--reason", "a1", "--files", "turn-stats.js")
        task_a = self.task_id(a)
        rev_a1 = self.store()["tasks"][task_a]["rev"]
        moved = self.base / "wt-a-moved"
        self._git(self.repo, "worktree", "move", str(a), str(moved))
        fresh = self.wt("wt-a")   # 同名重建：另一棵不相干的树
        _write(moved, "turn-stats.js", self.ts_row(0, 12))
        _write(fresh, "turn-stats.js", self.ts_row(1, 3))
        with self.herd():
            kids = [self.spawn(moved, "--reason", "a2", "--files", "turn-stats.js"),
                    self.spawn(fresh, "--reason", "f1", "--files", "turn-stats.js")]
        results = [kid.done() for kid in kids]
        self.landed(results[0], "被移走的树")
        self.landed(results[1], "同名重建的树")
        self.assertEqual(results[0][1]["task"]["taskId"], task_a, "被移走的那棵还是原来的任务")
        task_fresh = results[1][1]["task"]["taskId"]
        self.assertNotEqual(task_fresh, task_a, "同名重建是另一个任务，不被误接管")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = 12;", text)
        self.assertIn(b"var ROW1 = 3;", text)
        tasks = self.store()["tasks"]
        self.assertEqual([item["rev"] for item in tasks[task_a]["history"]], [rev_a1, results[0][1]["revision"]], "历史跟着被移走的树走")
        self.assertEqual([item["rev"] for item in tasks[task_fresh]["history"]], [results[1][1]["revision"]])
        code, report, out = self.spawn(fresh, "--status", wait=0).done()
        rows = report["recovery"]["tasks"]
        self.assertEqual([row["taskId"] for row in rows if row["label"] == "wt-a"], [task_fresh], "标签 wt-a 只指向目录还在的新树")
        self.assertEqual([row["taskId"] for row in rows if row["label"] == "wt-a-moved"], [task_a])
        self.landed(self.spawn(moved, "--rollback", "--reason", "rb", wait=0).done(), "被移走的树回滚")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = 11;", text, "回滚走的是它自己的历史")
        self.assertIn(b"var ROW1 = 3;", text, "新树没被牵动")
        self.assert_whole()

    # ---------- W17：手工改了运行目录 ----------
    def test_w17_hand_edit_in_the_runtime_dir_stays_protected_under_concurrency(self):
        """W17：有人手工改了运行目录里的 zusage.py；B、C 同时部署 ⇒ 都被 EXTERNAL_WRITE 挡下、谁都不写，未知字节原样保留；
        还原之后 B 才发得出去。"""
        self.adopt(self.repo)
        a, b, c = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-c")
        _write(a, "turn-stats.js", self.ts_row(0, 7))
        self.publish(a, "--reason", "a1", "--files", "turn-stats.js")
        hand = _swap(self.py, b"return 'base'", b"return 'hand edit'")
        _write(self.run, "zusage.py", hand)
        _write(b, "turn-stats.js", self.ts_row(1, 8))
        _write(c, "turn-stats.js", self.ts_row(2, 9))
        with self.herd():
            kids = [self.spawn(b, "--reason", "b1", "--files", "turn-stats.js"), self.spawn(c, "--reason", "c1", "--files", "turn-stats.js")]
        for kid in kids:
            code, report, out = kid.done()
            self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)
            self.assertEqual([d["name"] for d in report["detail"]["drift"]], ["zusage.py"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), hand, "未知字节原样保留")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 7), "谁都没有写")
        self.assertEqual(len(self.committed()), 1, "被挡下的发布没有留下已提交的事务")
        code, report, out = self.spawn(b, "--status", wait=0).done()
        self.assertEqual([d["name"] for d in report["recovery"]["drift"]], ["zusage.py"], out)
        _write(self.run, "zusage.py", self.py)   # 还原成活动组合
        self.landed(self.spawn(b, "--reason", "b1", "--files", "turn-stats.js").done(), "还原后的 B")
        self.assert_whole()

    # ---------- W18：发布途中强杀 ----------
    def test_w18_sigkill_during_publish_is_recovered_by_the_next_deploy(self):
        """W18：部署进程停在「全部文件已写完、就绪清单未发」时被 SIGKILL ⇒ 下一个发布接管它的未决事务（按前镜像补偿到终态）
        并继续发布自己的；之后再 --recover 无事可做，A 重新发布照常。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "turn-stats.js", self.ts_row(0, 41))
        _write(b, "turn-stats.js", self.ts_row(1, 42))
        self.hook("writes:after", "gate-a")
        victim = self.spawn(a, "--reason", "victim", "--files", "turn-stats.js", wait=0)

        def written():
            rows = self.pending_rows()
            return bool(rows) and bool(rows[0]["writes"]) and all(w["state"] == "ok" for w in rows[0]["writes"])
        self.parked(victim, written, "A")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), self.ts_row(0, 41), "文件已落盘、事务还没提交")
        victim.proc.kill()
        self.assertTrue(victim.reap(10))
        self.assertNotEqual(victim.result[0], 0)
        self.unhook()
        with deploy_hot.deploy_lock(self.run, timeout=2.0):   # 进程没了，内核放锁：没有永久死锁
            pass
        self.landed(self.spawn(b, "--reason", "b1", "--files", "turn-stats.js").done(), "接管后继续发布的 B")
        killed = [row for row in self.tx_rows() if row["reason"] == "victim"]
        self.assertEqual(len(killed), 1, "被杀的事务只留下这一份日志")
        self.assertEqual(killed[0]["outcome"], "ROLLED_BACK", "写到一半被杀的事务由接管者按前镜像补偿到终态")
        self.assertIn("TAKEOVER", [p["phase"] for p in killed[0]["phases"]], "接管记进了日志")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW1 = 42;", text)
        self.assertIn(b"var ROW0 = 0;", text, "被杀的那一代没有留在盘上")
        for _ in range(2):
            code, report, out = self.spawn(b, "--recover", wait=0).done()
            self.assertEqual((code, report["recovery"]["txs"], report["recovery"]["pending"]), (0, [], []), out)
        self.landed(self.spawn(a, "--reason", "again", "--files", "turn-stats.js").done(), "重新发布的 A")
        self.assertIn(b"var ROW0 = 41;", (self.run / "turn-stats.js").read_bytes())
        self.verify(b)

    # ---------- W19：固定种子的随机混合 ----------
    def test_w19_fixed_seed_mix_of_every_action_over_many_rounds(self):
        """W19：固定种子，每轮每棵工作树各做一个随机动作（发布／回滚／停用／恢复／紧急回退／verify／gc／recover）同时发起；
        每一轮之后权威清单可解析、没有未决事务、磁盘等于活动组合，从不出现 CORRUPT／RECOVERY_REQUIRED。"""
        trees, rounds = (5, 60) if STRESS else (3, 18)
        self.adopt(self.repo)
        work = [self.wt("mix-%d" % k) for k in range(trees)]
        rng = random.Random(20261224)
        actions = ["deploy"] * 5 + ["rollback", "suspend", "resume", "undo", "verify", "gc", "recover"]
        allowed = {"deploy": (0, 3), "rollback": (0, 1, 3), "suspend": (0, 1, 3), "resume": (0, 1, 3), "undo": (0, 1, 3),
                   "verify": (0, 1, 3), "gc": (0,), "recover": (0, 1)}
        argv = {"rollback": ["--rollback", "--reason", "mix"], "suspend": ["--suspend", "--reason", "mix"],
                "resume": ["--resume", "--reason", "mix"], "undo": ["--undo-last", "--reason", "mix"], "verify": ["--verify"],
                "gc": ["--gc", "--gc-apply", "--gc-grace", "30"], "recover": ["--recover"]}
        for round_no in range(rounds):
            plan = []
            for k, tree in enumerate(work):
                action = rng.choice(actions)
                if action == "deploy":
                    value = rng.choice([0, 1, rng.randrange(2, 500)])   # 0＝还原到分叉点（贡献退栈）
                    _write(tree, "turn-stats.js", self.ts_row(k, value))
                    plan.append((tree, action, ["--reason", "mix", "--files", "turn-stats.js"]))
                else:
                    plan.append((tree, action, argv[action]))
            with self.herd():
                kids = [(action, self.spawn(tree, *args)) for tree, action, args in plan]
            for action, kid in kids:
                code, report, out = kid.done()
                where = "第 %d 轮 %s：%s\n%s" % (round_no + 1, action, " ".join(kid.argv), out[-600:])
                self.assertIn(code, allowed[action], where)
                self.assertNotIn(report["outcome"], NEVER if action != "verify" else NEVER[:1], where)
            try:
                self.assert_whole()
            except AssertionError as exc:
                self.fail("第 %d 轮之后：%s" % (round_no + 1, exc))
        self.verify(work[0])
        for _ in range(2):
            code, report, out = self.spawn(work[0], "--recover", wait=0).done()
            self.assertEqual((code, report["recovery"]["txs"], report["recovery"]["pending"]), (0, [], []), out)
        self.assert_replays(self.store())

    # ---------- W20：抢锁 ----------
    def test_w20_many_processes_contend_for_the_locks_without_deadlock_or_leak(self):
        """W20：一个进程拿着部署锁停在「预留之后、写入之前」，8 个发布与 gc／recover／verify／status 一起来抢 ⇒ 没有死锁、
        饥饿、锁泄漏：每个都在有界时间内返回，结束后两把锁都能立即取得。"""
        self.adopt(self.repo)
        trees = [self.wt("lock-%d" % k) for k in range(8)]
        for k, tree in enumerate(trees):
            _write(tree, "turn-stats.js", self.ts_row(k + 1, k + 1))
        self.hook("reserve:after", "gate-x")
        holder = self.spawn(trees[0], "--reason", "holder", "--files", "turn-stats.js")
        self.parked(holder, lambda: len(self.pending_rows()) == 1, "拿锁的 X")
        self.unhook()
        with self.assertRaises(deploy_hot.FileLockBusy):
            with deploy_hot.deploy_lock(self.run, timeout=0.3):
                self.fail("X 正拿着部署锁")
        with deploy_hot.file_lock(self.run / "plugin-runtime.lock", timeout=0.5):
            pass   # 预留之后、写入之前它只占部署锁
        began = time.time()
        rest = [self.spawn(tree, "--reason", "w20", "--files", "turn-stats.js") for tree in trees[1:]]
        extras = [self.spawn(self.repo, "--gc", wait=0), self.spawn(self.repo, "--recover", wait=0),
                  self.spawn(self.repo, "--verify", wait=0), self.spawn(self.repo, "--status", wait=0)]
        time.sleep(0.5)
        self.assertTrue(all(kid.running() for kid in rest + extras[:2]), "X 拿着部署锁：后来的发布、gc、recover 都在等它")
        # verify 只读、不等锁：趁 X 还停在停点（在途事务还在）时收它的回执。原写法是放行之后才收，依赖
        # 「verify 子进程在放行前就已经起来并读过清单」——Windows 上进程启动更慢，读到的是 X 提交之后的清单
        # （每日巡检 2026-12-31 WDA-546）
        code, report, _out = extras[2].done(60)
        self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), "verify：它跑的时候还有在途事务，如实报需恢复")
        self.release("gate-x")
        for kid in [holder] + rest:
            self.landed(kid.done(60), " ".join(kid.argv[-3:]))
        self.assertEqual(extras[0].done(60)[0], 0, "gc")
        self.assertIn(extras[1].done(60)[0], (0, 1), "recover：有在途事务时如实报需恢复（退出码 1），不接管活着的所有者")
        self.assertEqual(extras[3].done(60)[0], 0, "status")
        self.assertLess(time.time() - began, 60.0, "总耗时有上限")
        with deploy_hot.deploy_lock(self.run, timeout=0.5):
            pass   # 部署锁（规范键与旧键两把）立即取得
        with deploy_hot.file_lock(self.run / "plugin-runtime.lock", timeout=0.5):
            pass   # 运行目录下的 plugin-runtime.lock 立即取得
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 8, "8 个发布都建了代（没有谁被饿死）")
        self.assert_replays(manifest)


class Hot3D3IsolationScenarioTests(Hot3MultiprocessFixture):
    """R2-D3：隔离工作树并发演练（真实子进程、临时仓、临时运行目录；工作包 data.md「D3 隔离工作树并发」）。

    A 部署 → B 同域冲突受保护 → C 异域成功；来源账（.main-gen/deploy-origin.json）与代际逐条对上；
    A 的过期撤销迟到返回 STALE、不覆盖新成果；三棵树同时整包升级无混版。与 W 系的差别：W04 是同一时刻
    一起冲锁，这里是 D3 剧本的先后顺序，且来源账、事务代际、工作目录身份都作为一等断言核对。"""

    def _origin(self):
        return deploy_hot.read_origin(self.run)

    @staticmethod
    def _key(path):
        """来源账的键与 peers 都是 os.path.abspath 的字面值（macOS 上是 /private/var/…，不是 /var/…）：
        断言前按同一规范拼写。"""
        return os.path.realpath(path)

    def test_d3_script_a_deploys_b_conflicts_c_succeeds_and_the_ledger_tells_them_apart(self):
        """A 部署 → B 同域冲突（受保护、不覆盖、不入账）→ C 异域成功；来源账按工作目录区分三方，
        锁内代际复核（C 的事务记着自己在 A 的那一代之上重算）；A 迭代时 C 的贡献经 peers 合并保留。"""
        self.adopt(self.repo)
        a, b, c = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-c")
        # A：真实子进程部署第一行
        _write_vis(a, "turn-stats.js", self.ts_row(0, 11))
        self.landed(self.spawn(a, "--reason", "a1", "--files", "turn-stats.js").done(), "A1")
        # B：同一行改成别的值——明确的 CONFLICT，A 的字节与代际原样，B 不留事务、不入账
        _write_vis(b, "turn-stats.js", self.ts_row(0, 99))
        code, report, out = self.spawn(b, "--reason", "b1", "--files", "turn-stats.js").done()
        self.assertEqual((code, report["outcome"]), (1, "CONFLICT"), out)
        self.assertIn(b"var ROW0 = 11;", (self.run / "turn-stats.js").read_bytes(), "B 没有覆盖 A")
        self.assertEqual(self.store()["generation"], 1, "被拒的发布不建代")
        self.assertEqual(len(self.committed("deploy")), 1, "被拒的发布没有留下已提交的事务")
        # C：另一行——照常落地，A 的成果不丢
        _p = _write_vis(c, "turn-stats.js", self.ts_row(1, 22))
        print("SCRIPT after-write:", _p.read_bytes()[:36], flush=True)
        report_c = self.landed(self.spawn(c, "--reason", "c1", "--files", "turn-stats.js").done(), "C1")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = 11;", text)
        self.assertIn(b"var ROW1 = 22;", text, "C 的成果落地")
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 2)
        tx_c = self.committed("deploy")[-1]
        self.assertEqual(tx_c["txId"], report_c["tx"]["txId"])
        self.assertEqual(tx_c["base"]["generation"], 1, "C 的事务记着它在 A 那一代之上重算（锁内代际复核）")
        self.assertEqual(sorted(manifest["composition"]["tasks"]),
                         sorted([self.task_id(a), self.task_id(c)]), "被拒的 B 不在组合里")
        # 来源账：工作目录、提交后字节摘要与事务号逐条对上
        disk_sha = hashlib.sha256(text).hexdigest()
        origin = self._origin()
        row_c = origin[self._key(c)]["files"]["turn-stats.js"]
        self.assertEqual(row_c["sha256"], disk_sha, "C 的条目记着磁盘现行字节的摘要")
        self.assertEqual(row_c["transaction"], tx_c["txId"])
        self.assertEqual(row_c["peers"], [self._key(a)], "C 合并了 A 的贡献：A 记成对端")
        self.assertIn(self._key(a), origin, "A 的部署来源也入账")
        self.assertNotIn(self._key(b), origin, "被拒的发布不记来源")
        # A 迭代第 2 版：与 C 的活跃贡献三方合并，C 成果不丢
        _write_vis(a, "turn-stats.js", self.ts_row(0, 12))
        self.landed(self.spawn(a, "--reason", "a2", "--files", "turn-stats.js").done(), "A2")
        text = (self.run / "turn-stats.js").read_bytes()
        self.assertIn(b"var ROW0 = 12;", text)
        self.assertIn(b"var ROW1 = 22;", text, "A 迭代不覆盖 C 的成果")
        origin = self._origin()
        self.assertIn(self._key(c), origin[self._key(a)]["files"]["turn-stats.js"].get("peers", []),
                      "A 的新条目把 C 记成合并来源")
        self.assert_whole()

    def test_d3_late_undo_returns_stale_and_the_newer_generation_survives(self):
        """A 的 --undo-last 在锁外等 A2 的在途事务；A2 先提交 ⇒ 迟到的撤销返回 STALE、不建代、不覆盖；
        重发才按新清单回退到上一可信组合。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write_vis(a, "turn-stats.js", self.ts_row(0, 11))
        self.publish(a, "--reason", "a1", "--files", "turn-stats.js")
        _write_vis(a, "turn-stats.js", self.ts_row(0, 12))
        self.hook("evidence:after", "gate-a2")
        fresh = self.spawn(a, "--reason", "a2", "--files", "turn-stats.js", wait=0)
        self.parked(fresh, lambda: len(self.pending_rows()) == 1, "A2")
        marker = self.base / "barrier.json"
        marker.unlink(missing_ok=True)
        undo = self.spawn(a, "--undo-last", "--reason", "late", wait=20, runner=True)
        self.until(marker.exists, "撤销没有进入锁外等待")
        self.release("gate-a2")
        self.unhook()
        self.landed(fresh.done(), "A2")
        code, report, out = undo.done()
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertIn(b"var ROW0 = 12;", (self.run / "turn-stats.js").read_bytes(), "过期的撤销没有覆盖新修订")
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 2, "过期的撤销不建代")
        self.assertEqual(len(self.committed("deploy")), 2, "过期的撤销没有留下事务")
        # 重发：按新清单回到上一可信组合（A1 那一代）
        code, report, out = self.spawn(a, "--undo-last", "--reason", "late2").done()
        self.landed((code, report, out), "重发的撤销")
        self.assertIn(b"var ROW0 = 11;", (self.run / "turn-stats.js").read_bytes())
        self.assert_whole()

    def test_d3_whole_package_upgrades_in_parallel_never_mix_generations(self):
        """整包升级并发：三棵树各改一行、同时不带 --files 全量发布 ⇒ 逐代串行合并，磁盘始终等于活动组合
        （无混版），三行改动全部在线；独立重放得到同一内容摘要；来源账三个工作目录齐全。"""
        self.adopt(self.repo)
        trees = [self.wt("wt-%d" % k) for k in range(3)]
        for k, tree in enumerate(trees):
            _write_vis(tree, "turn-stats.js", self.ts_row(k, 100 + k))
        with self.herd():
            kids = [self.spawn(tree, "--reason", "whole-%d" % k) for k, tree in enumerate(trees)]
        for k, kid in enumerate(kids):
            self.landed(kid.done(), "wt-%d" % k)
        text = (self.run / "turn-stats.js").read_bytes()
        for k in range(3):
            self.assertIn(b"var ROW%d = %d;" % (k, 100 + k), text)
        manifest = self.assert_whole()
        self.assertEqual(manifest["generation"], 3, "三次整包发布各建一代，没有谁被吞掉")
        self.assertEqual(len(self.committed("deploy")), 3)
        self.assertEqual([row["base"]["generation"] for row in self.committed("deploy")], [0, 1, 2],
                         "并发整包发布按代串行推进，每代都建在前一代之上（无混版）")
        self.assert_replays(manifest)
        origin = self._origin()
        for k, tree in enumerate(trees):
            self.assertIn(self._key(tree), origin, "每个整包发布的工作目录都入账")


if __name__ == "__main__":
    unittest.main()
